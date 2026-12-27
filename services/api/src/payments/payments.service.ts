import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  DELIVERY_REPOSITORY,
  DeliveryRepository,
} from '../delivery/delivery.repository';
import {
  ALLOWED_IMAGE_MIME,
  MAX_IMAGE_BYTES,
  processProductImage,
} from '../product-images/image-processing';
import { STORAGE_ADAPTER, StorageAdapter } from '../product-images/storage.adapter';
import { PaymentSigningService } from './payment-signing';
import { releaseCouponForOrder } from '../promotions/coupon-release';
import { reverseLoyaltyForCancelledOrder } from '../loyalty/loyalty-ledger';
import {
  earnReferralForOrder,
  reverseReferralForCancelledOrder,
} from '../referrals/referral-ledger';
import { applyStockAlertTransitions } from '../inventory/stock-alerts';
import {
  captureFavoriteStockBefore,
  enqueueFavoriteBackInStockTransitions,
} from '../discovery/favorite-alerts';
import { releaseWalletHoldForOrder } from '../wallet/wallet-ledger';
import {
  adminAndSellerRecipients,
  applyRefundPending,
  enqueuePaymentNotifications,
} from './payment-ledger';

/**
 * دفع التحويل اليدوي بإيصال واعتماد إدارة (الدفعة 11) بجانب COD.
 * دورة صارمة: PENDING_PAYMENT ← RECEIPT_SUBMITTED ← UNDER_REVIEW
 * ← APPROVED / REJECTED (إعادة تقديم) / EXPIRED، وAPPROVED ←
 * REFUND_PENDING ← REFUNDED. رفع الإيصال لا يعني مدفوعاً أبداً؛
 * الاعتماد إدارة مخولة بعد مراجعة ومطابقة مبلغ وعملة وطلب، ولا
 * تحويل بنكي آلي ولا تحقق تلقائي من البنك. كل انتقال معاملة
 * PostgreSQL واحدة مع تدقيق وOutbox ودفتر عند الحاجة.
 */

export const RECEIPT_STORAGE_ADAPTER = Symbol('RECEIPT_STORAGE_ADAPTER');
export const MAX_RECEIPT_ATTEMPTS = 5;
const MAX_PENDING_INTENTS = 3;
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };
type Tx = Prisma.TransactionClient;

type PaymentRow = Prisma.OrderPaymentGetPayload<{
  include: {
    order: {
      select: {
        id: true; orderNumber: true; customerId: true; status: true;
        paymentMethod: true; totalYer: true; customerName: true; phone: true;
      };
    };
    receipts: true;
    auditLogs: true;
  };
}>;
type ReceiptRow = Prisma.PaymentReceiptGetPayload<Record<string, never>>;
type AccountRow = Prisma.ManualTransferAccountGetPayload<Record<string, never>>;

const paymentInclude = {
  order: {
    select: {
      id: true, orderNumber: true, customerId: true, status: true,
      paymentMethod: true, totalYer: true, customerName: true, phone: true,
    },
  },
  receipts: { orderBy: { seq: 'asc' } },
  auditLogs: { orderBy: { seq: 'asc' } },
} satisfies Prisma.OrderPaymentInclude;

function bad(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bad(code, ar, en, HttpStatus.CONFLICT);
}
function notFound(code = 'PAYMENT_NOT_FOUND') {
  return bad(code, 'الدفع غير موجود', 'Payment not found', HttpStatus.NOT_FOUND);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function rejectUnknown(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function requiredText(v: unknown, min: number, max: number, code: string, ar: string, en: string): string {
  const text = typeof v === 'string' ? v.trim() : '';
  if (text.length < min || text.length > max) throw bad(code, ar, en);
  return text;
}
function optionalText(v: unknown, max: number, code: string, ar: string, en: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v.trim().length > max) throw bad(code, ar, en);
  return v.trim() || undefined;
}
function reasonOf(body: Record<string, unknown>): string {
  return requiredText(body.reason, 3, 500, 'REASON_REQUIRED',
    'السبب مطلوب ويجب أن يكون واضحاً', 'A clear reason is required');
}
function idempotencyOf(body: Record<string, unknown>, header?: string): string | undefined {
  const raw = header ?? body.idempotencyKey;
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(raw.trim())) {
    throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار غير صالح', 'Invalid idempotency key');
  }
  return raw.trim();
}

export interface PaymentTxTestHooks {
  afterPaymentUpdated?: () => void | Promise<void>;
  afterLedgerWritten?: () => void | Promise<void>;
}

@Injectable()
export class PaymentsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(RECEIPT_STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly signing: PaymentSigningService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly deliveryRepository: DeliveryRepository,
  ) {}

  onModuleInit(): void {
    if (process.env.MANUAL_PAYMENT_EXPIRY_ENABLED === 'false') return;
    const interval = Math.max(
      10_000,
      Number(process.env.MANUAL_PAYMENT_EXPIRY_INTERVAL_MS ?? 60_000) || 60_000,
    );
    this.timer = setInterval(() => {
      void this.expireDuePayments({ userId: 'system', role: 'system' }).catch(
        (error) => this.logger.warn(`payment expiry failed: ${String(error)}`),
      );
    }, interval);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- عرض ----------

  presentAccount(row: AccountRow) {
    return {
      id: row.id, code: row.code,
      providerNameAr: row.providerNameAr, providerNameEn: row.providerNameEn,
      accountHolderName: row.accountHolderName,
      accountNumberDisplay: row.accountNumberDisplay,
      instructionsAr: row.instructionsAr, instructionsEn: row.instructionsEn,
      isActive: row.isActive, isDemo: row.isDemo, sortOrder: row.sortOrder,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private presentReceipt(row: ReceiptRow, audience: 'customer' | 'admin') {
    const uploaded = ['uploaded', 'rejected', 'superseded'].includes(row.status);
    return {
      id: row.id, attemptNumber: row.attemptNumber, status: row.status,
      declaredAmountYer: row.declaredAmountYer,
      ...(row.senderName ? { senderName: row.senderName } : {}),
      ...(row.transferReference ? { transferReference: row.transferReference } : {}),
      ...(row.mimeType ? { mimeType: row.mimeType } : {}),
      ...(row.sizeBytes !== null ? { sizeBytes: row.sizeBytes } : {}),
      ...(row.width !== null ? { width: row.width, height: row.height } : {}),
      ...(uploaded
        ? {
            url: this.signing.viewUrl({
              receiptId: row.id, paymentId: row.paymentId,
              orderId: row.orderId, customerId: row.customerId, audience,
            }),
          }
        : {}),
      ...(row.uploadedAt ? { uploadedAt: row.uploadedAt.toISOString() } : {}),
      ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {}),
      createdAt: row.createdAt.toISOString(),
    };
  }

  presentPayment(row: PaymentRow, audience: 'customer' | 'admin' | 'seller') {
    if (audience === 'seller') {
      // البائع يرى حالة الدفع فقط: لا إيصال ولا حساب ولا بيانات عميل.
      return {
        id: row.id, orderId: row.orderId, orderNumber: row.order.orderNumber,
        method: row.method, status: row.status, currency: row.currency,
        updatedAt: row.updatedAt.toISOString(),
      };
    }
    const attemptsUsed = row.receipts.filter((r) =>
      ['uploaded', 'rejected', 'superseded'].includes(r.status),
    ).length;
    return {
      id: row.id, orderId: row.orderId, orderNumber: row.order.orderNumber,
      orderStatus: row.order.status,
      ...(audience === 'admin'
        ? {
            customerId: row.customerId,
            customerName: row.order.customerName,
            customerPhone: row.order.phone,
          }
        : {}),
      method: row.method, status: row.status,
      amountYer: row.amountYer, currency: row.currency,
      declaredAmountYer: row.declaredAmountYer,
      amountMatches:
        row.declaredAmountYer === null
          ? null
          : row.declaredAmountYer === row.amountYer,
      ...(row.senderName ? { senderName: row.senderName } : {}),
      ...(row.transferReference ? { transferReference: row.transferReference } : {}),
      instructions: {
        accountId: row.transferAccountId,
        code: row.snapshotAccountCode,
        providerNameAr: row.snapshotProviderNameAr,
        providerNameEn: row.snapshotProviderNameEn,
        accountHolderName: row.snapshotAccountHolderName,
        accountNumberDisplay: row.snapshotAccountNumberDisplay,
        instructionsAr: row.snapshotInstructionsAr,
        instructionsEn: row.snapshotInstructionsEn,
        isDemo: row.snapshotIsDemo,
      },
      currentReceiptId: row.currentReceiptId,
      receipts: row.receipts.map((r) => this.presentReceipt(r, audience)),
      attemptsUsed, maxAttempts: MAX_RECEIPT_ATTEMPTS,
      canSubmitReceipt:
        ['PENDING_PAYMENT', 'REJECTED'].includes(row.status) &&
        attemptsUsed < MAX_RECEIPT_ATTEMPTS &&
        row.expiresAt.getTime() > Date.now() &&
        row.order.status !== 'cancelled',
      expiresAt: row.expiresAt.toISOString(),
      ...(row.submittedAt ? { submittedAt: row.submittedAt.toISOString() } : {}),
      ...(row.reviewStartedByUserId
        ? { reviewStartedByUserId: row.reviewStartedByUserId }
        : {}),
      ...(row.reviewedByUserId ? { reviewedByUserId: row.reviewedByUserId } : {}),
      ...(row.reviewedAt ? { reviewedAt: row.reviewedAt.toISOString() } : {}),
      ...(row.approvalNote ? { approvalNote: row.approvalNote } : {}),
      ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {}),
      ...(row.refundReason ? { refundReason: row.refundReason } : {}),
      ...(row.refundDueAt ? { refundDueAt: row.refundDueAt.toISOString() } : {}),
      ...(row.refundedAt ? { refundedAt: row.refundedAt.toISOString() } : {}),
      ...(row.refundReference ? { refundReference: row.refundReference } : {}),
      auditLog: row.auditLogs.map((e) => ({
        id: e.id, action: e.action, actorUserId: e.actorUserId,
        actorRole: e.actorRole, fromStatus: e.fromStatus, toStatus: e.toStatus,
        ...(e.reason ? { reason: e.reason } : {}),
        at: e.at.toISOString(),
      })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async loadPayment(
    client: Tx | PrismaService,
    where: Prisma.OrderPaymentWhereUniqueInput,
  ): Promise<PaymentRow | null> {
    return client.orderPayment.findUnique({ where, include: paymentInclude });
  }

  /** قفل بترتيب ثابت: عميل استشاري ← طلب ← دفع (كبقية الوحدات). */
  private async lockOrderPayment(
    tx: Tx,
    orderId: string,
  ): Promise<{
    order: { id: string; customer_id: string; status: string; payment_method: string; order_number: string; total_yer: number };
    payment: { id: string; status: string; amount_yer: number; customer_id: string; expires_at: Date; current_receipt_id: string | null; declared_amount_yer: number | null; review_started_by_user_id: string | null } | null;
  }> {
    const ref = await tx.order.findUnique({
      where: { id: orderId },
      select: { customerId: true },
    });
    if (!ref) throw notFound('ORDER_NOT_FOUND');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`orders:customer:${ref.customerId}`}))`;
    const orders = await tx.$queryRaw<
      { id: string; customer_id: string; status: string; payment_method: string; order_number: string; total_yer: number }[]
    >`SELECT "id", "customer_id", "status", "payment_method", "order_number", "total_yer"
      FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    if (orders.length === 0) throw notFound('ORDER_NOT_FOUND');
    const payments = await tx.$queryRaw<
      { id: string; status: string; amount_yer: number; customer_id: string; expires_at: Date; current_receipt_id: string | null; declared_amount_yer: number | null; review_started_by_user_id: string | null }[]
    >`SELECT "id", "status", "amount_yer", "customer_id", "expires_at",
        "current_receipt_id", "declared_amount_yer", "review_started_by_user_id"
      FROM "order_payments" WHERE "order_id" = ${orderId} FOR UPDATE`;
    return { order: orders[0], payment: payments[0] ?? null };
  }

  private async audit(
    tx: Tx,
    input: {
      paymentId: string; orderId: string; receiptId?: string | null;
      action: string; actor: { userId: string; role: string };
      fromStatus: string | null; toStatus: string; reason?: string;
      idempotencyKey?: string; metadata?: Record<string, unknown>; now: Date;
    },
  ): Promise<void> {
    await tx.paymentAuditLog.create({
      data: {
        id: randomUUID(),
        paymentId: input.paymentId,
        orderId: input.orderId,
        receiptId: input.receiptId ?? null,
        action: input.action,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        fromStatus: input.fromStatus,
        toStatus: input.toStatus,
        reason: input.reason ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        at: input.now,
      },
    });
  }

  /** إعادة إرسال بنفس مفتاح عدم التكرار ترجع الأصل بلا أثر ثانٍ. */
  private async idempotentReplay(
    tx: Tx,
    key: string | undefined,
    paymentId: string,
    action: string,
  ): Promise<boolean> {
    if (!key) return false;
    const existing = await tx.paymentAuditLog.findUnique({
      where: { idempotencyKey: key },
      select: { paymentId: true, action: true },
    });
    if (!existing) return false;
    if (existing.paymentId !== paymentId || existing.action !== action) {
      throw conflict('IDEMPOTENCY_KEY_REUSED',
        'مفتاح عدم التكرار مستخدم لعملية مختلفة',
        'Idempotency key was used for a different operation');
    }
    return true;
  }

  private async processOutboxInline(): Promise<void> {
    // عامل Outbox في وحدة التوصيل يعالج دورياً وعند الإقلاع؛ هنا
    // محاولة فورية اختيارية عبر نفس الجدول بلا اعتماد دائري.
    if (process.env.OUTBOX_INLINE_PROCESSING === 'false') return;
    try {
      await this.deliveryRepository.processOutbox({
        limit: 50,
        workerId: `payments-outbox-${randomUUID()}`,
        nowMs: Date.now(),
      });
    } catch (error) {
      this.logger.warn(`payment outbox inline deferred: ${String(error)}`);
    }
  }

  // ---------- حسابات التحويل (إدارة تضيف، لا افتراضي مزروع) ----------

  async listActiveAccounts() {
    const rows = await this.prisma.manualTransferAccount.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((r) => this.presentAccount(r));
  }

  async listAdminAccounts() {
    const rows = await this.prisma.manualTransferAccount.findMany({
      orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((r) => this.presentAccount(r));
  }

  private validateAccountBody(body: unknown, partial: boolean) {
    if (!isRecord(body)) throw bad('INVALID_BODY', 'بيانات الحساب غير صالحة', 'Invalid account data');
    rejectUnknown(body, [
      'code', 'providerNameAr', 'providerNameEn', 'accountHolderName',
      'accountNumberDisplay', 'instructionsAr', 'instructionsEn',
      'isActive', 'isDemo', 'sortOrder',
    ]);
    const out: Record<string, unknown> = {};
    const text = (key: string, min: number, max: number) => {
      if (partial && body[key] === undefined) return;
      out[key] = requiredText(body[key], min, max, 'INVALID_TRANSFER_ACCOUNT',
        'بيانات حساب التحويل غير صالحة', 'Invalid transfer account data');
    };
    text('providerNameAr', 2, 120);
    text('providerNameEn', 2, 120);
    text('accountHolderName', 2, 120);
    text('accountNumberDisplay', 3, 80);
    text('instructionsAr', 5, 1000);
    text('instructionsEn', 5, 1000);
    if (!partial || body.code !== undefined) {
      const code = requiredText(body.code, 2, 64, 'INVALID_TRANSFER_ACCOUNT',
        'رمز حساب التحويل غير صالح', 'Invalid transfer account code');
      if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(code)) {
        throw bad('INVALID_TRANSFER_ACCOUNT',
          'رمز الحساب حروف إنجليزية صغيرة وأرقام وشرطات فقط',
          'Account code must be lowercase letters, digits and dashes');
      }
      out.code = code;
    }
    for (const key of ['isActive', 'isDemo'] as const) {
      if (body[key] !== undefined) {
        if (typeof body[key] !== 'boolean') {
          throw bad('INVALID_TRANSFER_ACCOUNT', 'قيمة منطقية غير صالحة', 'Invalid boolean value');
        }
        out[key] = body[key];
      }
    }
    if (body.sortOrder !== undefined) {
      if (!Number.isInteger(body.sortOrder) || (body.sortOrder as number) < 0 || (body.sortOrder as number) > 10000) {
        throw bad('INVALID_TRANSFER_ACCOUNT', 'ترتيب الحساب غير صالح', 'Invalid account sort order');
      }
      out.sortOrder = body.sortOrder;
    }
    return out;
  }

  async createAccount(user: AuthPrincipal, body: unknown) {
    const data = this.validateAccountBody(body, false);
    try {
      const row = await this.prisma.manualTransferAccount.create({
        data: {
          id: `tacct-${randomUUID()}`,
          code: data.code as string,
          providerNameAr: data.providerNameAr as string,
          providerNameEn: data.providerNameEn as string,
          accountHolderName: data.accountHolderName as string,
          accountNumberDisplay: data.accountNumberDisplay as string,
          instructionsAr: data.instructionsAr as string,
          instructionsEn: data.instructionsEn as string,
          isActive: (data.isActive as boolean | undefined) ?? true,
          isDemo: (data.isDemo as boolean | undefined) ?? false,
          sortOrder: (data.sortOrder as number | undefined) ?? 0,
          createdByUserId: user.userId,
          updatedByUserId: user.userId,
        },
      });
      return this.presentAccount(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict('TRANSFER_ACCOUNT_CODE_EXISTS',
          'رمز حساب التحويل مستخدم من قبل', 'Transfer account code already exists');
      }
      throw error;
    }
  }

  async updateAccount(user: AuthPrincipal, id: string, body: unknown) {
    const data = this.validateAccountBody(body, true);
    const existing = await this.prisma.manualTransferAccount.findUnique({ where: { id } });
    if (!existing) {
      throw bad('TRANSFER_ACCOUNT_NOT_FOUND', 'حساب التحويل غير موجود',
        'Transfer account not found', HttpStatus.NOT_FOUND);
    }
    try {
      const row = await this.prisma.manualTransferAccount.update({
        where: { id },
        data: { ...data, updatedByUserId: user.userId },
      });
      return this.presentAccount(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw conflict('TRANSFER_ACCOUNT_CODE_EXISTS',
          'رمز حساب التحويل مستخدم من قبل', 'Transfer account code already exists');
      }
      throw error;
    }
  }

  // ---------- قراءة الدفع وتغيير الحساب ----------

  async getPaymentForOrder(user: AuthPrincipal, orderId: string) {
    const row = await this.loadPayment(this.prisma, { orderId });
    if (!row) throw notFound();
    if (user.role === 'admin') return this.presentPayment(row, 'admin');
    if (user.role === 'customer' && row.customerId === user.userId) {
      return this.presentPayment(row, 'customer');
    }
    if (user.role === 'seller' && user.sellerId) {
      const item = await this.prisma.orderItem.findFirst({
        where: { orderId, sellerId: user.sellerId },
        select: { id: true },
      });
      if (item) return this.presentPayment(row, 'seller');
    }
    throw notFound();
  }

  async changeAccount(user: AuthPrincipal, orderId: string, body: unknown) {
    if (!isRecord(body)) throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
    rejectUnknown(body, ['transferAccountId']);
    const accountId = requiredText(body.transferAccountId, 1, 100,
      'INVALID_TRANSFER_ACCOUNT', 'اختر حساب تحويل', 'Choose a transfer account');
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const { order, payment } = await this.lockOrderPayment(tx, orderId);
      if (!payment || payment.customer_id !== user.userId) throw notFound();
      if (order.status === 'cancelled') {
        throw conflict('ORDER_CANCELLED', 'هذا الطلب ملغي', 'This order is cancelled');
      }
      if (!['PENDING_PAYMENT', 'REJECTED'].includes(payment.status)) {
        throw conflict('PAYMENT_ACCOUNT_LOCKED',
          'لا يُغيَّر حساب التحويل بعد تقديم الإيصال أو اعتماد الدفع',
          'Transfer account cannot change after receipt submission or approval');
      }
      if (payment.expires_at.getTime() <= now.getTime()) {
        throw conflict('PAYMENT_EXPIRED', 'انتهت مهلة دفع هذا الطلب', 'Payment deadline has expired');
      }
      const account = await tx.manualTransferAccount.findFirst({
        where: { id: accountId, isActive: true },
      });
      if (!account) {
        throw conflict('TRANSFER_ACCOUNT_UNAVAILABLE',
          'حساب التحويل المختار غير متاح', 'Selected transfer account is unavailable');
      }
      await tx.orderPayment.update({
        where: { id: payment.id },
        data: {
          transferAccountId: account.id,
          snapshotAccountCode: account.code,
          snapshotProviderNameAr: account.providerNameAr,
          snapshotProviderNameEn: account.providerNameEn,
          snapshotAccountHolderName: account.accountHolderName,
          snapshotAccountNumberDisplay: account.accountNumberDisplay,
          snapshotInstructionsAr: account.instructionsAr,
          snapshotInstructionsEn: account.instructionsEn,
          snapshotIsDemo: account.isDemo,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await this.audit(tx, {
        paymentId: payment.id, orderId, action: 'account_changed',
        actor: user, fromStatus: payment.status, toStatus: payment.status,
        metadata: { accountCode: account.code, isDemo: account.isDemo }, now,
      });
      return this.loadPayment(tx, { id: payment.id });
    }, TX_OPTIONS);
    return this.presentPayment(saved as PaymentRow, 'customer');
  }

  // ---------- رفع الإيصال ----------

  async createReceiptIntent(user: AuthPrincipal, orderId: string, body: unknown) {
    if (!isRecord(body)) throw bad('INVALID_BODY', 'بيانات الإيصال غير صالحة', 'Invalid receipt data');
    rejectUnknown(body, [
      'declaredSizeBytes', 'declaredMimeType', 'declaredAmountYer',
      'senderName', 'transferReference',
    ]);
    const declaredSizeBytes = body.declaredSizeBytes;
    const declaredMimeType = body.declaredMimeType;
    const declaredAmountYer = body.declaredAmountYer;
    if (!Number.isInteger(declaredSizeBytes) || (declaredSizeBytes as number) < 1 || (declaredSizeBytes as number) > MAX_IMAGE_BYTES) {
      throw bad('RECEIPT_TOO_LARGE',
        `حجم الإيصال يجب أن يكون بين 1 و${MAX_IMAGE_BYTES} بايت`,
        `Receipt size must be between 1 and ${MAX_IMAGE_BYTES} bytes`,
        HttpStatus.PAYLOAD_TOO_LARGE);
    }
    if (typeof declaredMimeType !== 'string' || !(ALLOWED_IMAGE_MIME as readonly string[]).includes(declaredMimeType)) {
      throw bad('UNSUPPORTED_RECEIPT_TYPE',
        'نوع الإيصال غير مدعوم؛ المسموح JPEG وPNG وWebP فقط',
        'Unsupported receipt type; only JPEG, PNG and WebP are allowed');
    }
    if (!Number.isInteger(declaredAmountYer) || (declaredAmountYer as number) <= 0) {
      throw bad('INVALID_DECLARED_AMOUNT',
        'المبلغ المحوَّل المعلن يجب أن يكون عدداً صحيحاً موجباً بالريال',
        'Declared transferred amount must be a positive integer in YER');
    }
    const senderName = optionalText(body.senderName, 120, 'INVALID_SENDER_NAME',
      'اسم المحوِّل غير صالح', 'Invalid sender name');
    const transferReference = optionalText(body.transferReference, 80,
      'INVALID_TRANSFER_REFERENCE', 'مرجع التحويل غير صالح', 'Invalid transfer reference');
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      const { order, payment } = await this.lockOrderPayment(tx, orderId);
      if (!payment || payment.customer_id !== user.userId) throw notFound();
      if (order.status === 'cancelled') {
        throw conflict('ORDER_CANCELLED', 'هذا الطلب ملغي', 'This order is cancelled');
      }
      if (!['PENDING_PAYMENT', 'REJECTED'].includes(payment.status)) {
        throw conflict('RECEIPT_SUBMISSION_NOT_ALLOWED',
          'لا يُقدَّم إيصال في حالة الدفع الحالية',
          'Receipt cannot be submitted in the current payment status');
      }
      if (payment.expires_at.getTime() <= now.getTime()) {
        throw conflict('PAYMENT_EXPIRED', 'انتهت مهلة دفع هذا الطلب', 'Payment deadline has expired');
      }
      // نوايا منتهية تُغلق، والمحاولات المقدَّمة محدودة بسياسة واضحة.
      await tx.paymentReceipt.updateMany({
        where: { paymentId: payment.id, status: 'pending_upload', expiresAt: { lt: now } },
        data: { status: 'expired_intent', updatedAt: now },
      });
      const submitted = await tx.paymentReceipt.count({
        where: {
          paymentId: payment.id,
          status: { in: ['uploaded', 'rejected', 'superseded'] },
        },
      });
      if (submitted >= MAX_RECEIPT_ATTEMPTS) {
        throw conflict('RECEIPT_ATTEMPTS_EXHAUSTED',
          `بلغت الحد الأقصى ${MAX_RECEIPT_ATTEMPTS} محاولات إيصال، تواصل مع الإدارة`,
          `Maximum ${MAX_RECEIPT_ATTEMPTS} receipt attempts reached; contact admin`);
      }
      const pending = await tx.paymentReceipt.count({
        where: { paymentId: payment.id, status: 'pending_upload' },
      });
      if (pending >= MAX_PENDING_INTENTS) {
        throw conflict('TOO_MANY_PENDING_RECEIPTS',
          'لديك روابط رفع إيصال معلقة كثيرة، أكمل واحداً أو انتظر انتهاءها',
          'Too many pending receipt upload links');
      }
      const last = await tx.paymentReceipt.findFirst({
        where: { paymentId: payment.id },
        orderBy: { attemptNumber: 'desc' },
        select: { attemptNumber: true },
      });
      const receiptId = `rcpt-${randomUUID()}`;
      const { token, expiresAt } = this.signing.signUpload({
        receiptId, paymentId: payment.id, orderId, customerId: user.userId,
        declaredSizeBytes: declaredSizeBytes as number,
        declaredMimeType,
      });
      const receipt = await tx.paymentReceipt.create({
        data: {
          id: receiptId, paymentId: payment.id, orderId, customerId: user.userId,
          attemptNumber: (last?.attemptNumber ?? 0) + 1,
          status: 'pending_upload',
          declaredSizeBytes: declaredSizeBytes as number,
          declaredMimeType,
          declaredAmountYer: declaredAmountYer as number,
          senderName: senderName ?? null,
          transferReference: transferReference ?? null,
          expiresAt, createdAt: now, updatedAt: now,
        },
      });
      await this.audit(tx, {
        paymentId: payment.id, orderId, receiptId, action: 'receipt_upload_intent',
        actor: user, fromStatus: payment.status, toStatus: payment.status,
        metadata: { attemptNumber: receipt.attemptNumber, declaredAmountYer }, now,
      });
      return { receipt, token, expiresAt, paymentStatus: payment.status };
    }, TX_OPTIONS);
    return {
      receipt: this.presentReceipt(created.receipt, 'customer'),
      uploadUrl: `/payment-receipts/upload/${created.token}`,
      uploadToken: created.token,
      expiresAt: created.expiresAt.toISOString(),
      maxBytes: MAX_IMAGE_BYTES,
      allowedMimeTypes: [...ALLOWED_IMAGE_MIME],
      policyAr: `إعادة التقديم بعد الرفض مسموحة حتى ${MAX_RECEIPT_ATTEMPTS} محاولات مقدَّمة، وكل محاولة ملف جديد غير مكرر؛ رفع الإيصال لا يعني اعتماد الدفع.`,
      policyEn: `Resubmission after rejection is allowed up to ${MAX_RECEIPT_ATTEMPTS} submitted attempts, each a new non-duplicate file; uploading a receipt does not mean payment is approved.`,
    };
  }

  async completeReceiptUpload(
    token: string,
    buffer: Buffer,
    claimedContentType?: string,
  ) {
    const payload = this.signing.verifyUpload(token);
    const receipt = await this.prisma.paymentReceipt.findUnique({
      where: { id: payload.receiptId },
    });
    if (
      !receipt || receipt.paymentId !== payload.paymentId ||
      receipt.orderId !== payload.orderId ||
      receipt.customerId !== payload.customerId
    ) {
      throw notFound('RECEIPT_NOT_FOUND');
    }
    if (receipt.status !== 'pending_upload') {
      throw conflict('RECEIPT_ALREADY_SUBMITTED',
        'هذا الإيصال قُدِّم من قبل ولا يمكن استبداله دون تدقيق',
        'This receipt was already submitted and cannot be replaced silently');
    }
    if (buffer.length !== payload.declaredSizeBytes) {
      throw bad('RECEIPT_SIZE_MISMATCH',
        'حجم الملف المرفوع لا يطابق الحجم المعلن في رابط الرفع',
        'Uploaded file size does not match the declared upload size');
    }
    if (
      claimedContentType &&
      claimedContentType !== 'application/octet-stream' &&
      claimedContentType.split(';')[0].trim() !== payload.declaredMimeType
    ) {
      throw bad('RECEIPT_MIME_MISMATCH',
        'نوع الإيصال المعلن لا يطابق محتواه',
        'Declared receipt type does not match its content');
    }
    const originalSha256 = createHash('sha256').update(buffer).digest('hex');
    const duplicate = await this.prisma.paymentReceipt.findFirst({
      where: { originalSha256, id: { not: receipt.id } },
      select: { id: true },
    }) ?? await this.prisma.walletTopupReceipt.findFirst({
      where: { originalSha256 },
      select: { id: true },
    });
    const actor = { userId: payload.customerId, role: 'customer' };
    if (duplicate) {
      await this.markScanRejected(receipt, actor,
        'إيصال مكرر ببصمة ملف مستخدمة من قبل');
      throw conflict('DUPLICATE_RECEIPT',
        'هذا الإيصال مستخدم من قبل ولا يمكن تقديمه لطلب آخر أو مرة ثانية',
        'This receipt file was already used and cannot be submitted again or for another order');
    }
    const quarantineKey = `quarantine/${randomUUID()}.bin`;
    await this.storage.put(quarantineKey, buffer);
    let processed;
    try {
      processed = await processProductImage(buffer, payload.declaredMimeType);
    } catch (error) {
      await this.storage.delete(quarantineKey).catch(() => undefined);
      await this.markScanRejected(receipt, actor,
        'رُفض محتوى الإيصال عند الفحص');
      throw error;
    }
    const storageKey = `receipts/${randomUUID()}.${processed.extension}`;
    const now = new Date();
    try {
      await this.storage.put(storageKey, processed.original);
      await this.storage.delete(quarantineKey);
      const saved = await this.prisma.$transaction(async (tx) => {
        const { order, payment } = await this.lockOrderPayment(tx, payload.orderId);
        if (!payment || payment.id !== payload.paymentId || payment.customer_id !== payload.customerId) {
          throw notFound();
        }
        const lockedReceipts = await tx.$queryRaw<{ status: string }[]>`
          SELECT "status" FROM "payment_receipts"
          WHERE "id" = ${receipt.id} FOR UPDATE`;
        if (lockedReceipts.length === 0 || lockedReceipts[0].status !== 'pending_upload') {
          throw conflict('RECEIPT_ALREADY_SUBMITTED',
            'هذا الإيصال قُدِّم من قبل', 'This receipt was already submitted');
        }
        if (order.status === 'cancelled') {
          throw conflict('ORDER_CANCELLED', 'هذا الطلب ملغي', 'This order is cancelled');
        }
        if (!['PENDING_PAYMENT', 'REJECTED'].includes(payment.status)) {
          throw conflict('RECEIPT_SUBMISSION_NOT_ALLOWED',
            'قُدِّم إيصال آخر لهذا الطلب وهو قيد المعالجة',
            'Another receipt for this order is already being processed');
        }
        if (payment.expires_at.getTime() <= now.getTime()) {
          throw conflict('PAYMENT_EXPIRED',
            'انتهت مهلة دفع هذا الطلب قبل تقديم الإيصال',
            'Payment deadline expired before receipt submission');
        }
        // مرجع تحويل مكرر لطلب آخر على الحساب نفسه: لا اعتماد
        // تلقائي ولا تقديم ثانٍ؛ إعادة التقديم للطلب نفسه مسموحة.
        if (receipt.transferReference) {
          const paymentRow = await tx.orderPayment.findUniqueOrThrow({
            where: { id: payment.id },
            select: { snapshotAccountCode: true },
          });
          const sameReference = await tx.paymentReceipt.findFirst({
            where: {
              transferReference: receipt.transferReference,
              status: { in: ['uploaded', 'rejected', 'superseded'] },
              paymentId: { not: payment.id },
              payment: { snapshotAccountCode: paymentRow.snapshotAccountCode },
            },
            select: { id: true },
          });
          // الدفعة 46: المرجع نفسه لا يُعاد لشحن محفظة على
          // الحساب نفسه أيضاً، والعكس في خدمة المحفظة.
          const walletReference = sameReference ? null
            : await tx.walletTopupReceipt.findFirst({
                where: {
                  transferReference: receipt.transferReference,
                  status: { in: ['uploaded', 'rejected', 'superseded'] },
                  topup: {
                    snapshotAccountCode: paymentRow.snapshotAccountCode,
                  },
                },
                select: { id: true },
              });
          if (sameReference || walletReference) {
            throw conflict('DUPLICATE_TRANSFER_REFERENCE',
              'مرجع التحويل هذا مستخدم لطلب أو شحن محفظة آخر',
              'This transfer reference was already used for another order or wallet top-up');
          }
        }
        const updatedReceipt = await tx.paymentReceipt.update({
          where: { id: receipt.id },
          data: {
            status: 'uploaded', storageKey, mimeType: processed.mimeType,
            sizeBytes: processed.original.length,
            width: processed.width, height: processed.height,
            originalSha256, sha256: processed.sha256,
            uploadedAt: now, updatedAt: now,
          },
        });
        await tx.orderPayment.update({
          where: { id: payment.id },
          data: {
            status: 'RECEIPT_SUBMITTED',
            declaredAmountYer: receipt.declaredAmountYer,
            senderName: receipt.senderName,
            transferReference: receipt.transferReference,
            currentReceiptId: receipt.id,
            submittedAt: now,
            reviewStartedByUserId: null, reviewStartedAt: null,
            rejectionReason: null,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await this.audit(tx, {
          paymentId: payment.id, orderId: payload.orderId, receiptId: receipt.id,
          action: 'receipt_submitted', actor,
          fromStatus: payment.status, toStatus: 'RECEIPT_SUBMITTED',
          metadata: {
            attemptNumber: receipt.attemptNumber,
            declaredAmountYer: receipt.declaredAmountYer,
            amountMatches: receipt.declaredAmountYer === payment.amount_yer,
          },
          now,
        });
        const recipients = await adminAndSellerRecipients(tx, payload.orderId, false);
        await enqueuePaymentNotifications(tx, {
          paymentId: payment.id, orderId: payload.orderId,
          orderNumber: order.order_number, type: 'payment_receipt_submitted',
          titleAr: 'قُدِّم إيصال تحويل بانتظار مراجعة الإدارة',
          titleEn: 'A transfer receipt was submitted for admin review',
          recipients, now, dedupeSuffix: receipt.id,
        });
        return updatedReceipt;
      }, TX_OPTIONS);
      await this.processOutboxInline();
      const payment = await this.loadPayment(this.prisma, { id: payload.paymentId });
      return {
        receipt: this.presentReceipt(saved, 'customer'),
        payment: this.presentPayment(payment as PaymentRow, 'customer'),
      };
    } catch (error) {
      await Promise.allSettled([
        this.storage.delete(storageKey),
        this.storage.delete(quarantineKey),
      ]);
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        await this.markScanRejected(receipt, actor,
          'إيصال مكرر ببصمة ملف مستخدمة من قبل').catch(() => undefined);
        throw conflict('DUPLICATE_RECEIPT',
          'هذا الإيصال مستخدم من قبل ولا يمكن تقديمه مرة ثانية',
          'This receipt file was already used');
      }
      throw error;
    }
  }

  private async markScanRejected(
    receipt: ReceiptRow,
    actor: { userId: string; role: string },
    reason: string,
  ): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.paymentReceipt.updateMany({
        where: { id: receipt.id, status: 'pending_upload' },
        data: { status: 'scan_rejected', updatedAt: now },
      });
      if (updated.count !== 1) return;
      const payment = await tx.orderPayment.findUnique({
        where: { id: receipt.paymentId },
        select: { status: true },
      });
      await this.audit(tx, {
        paymentId: receipt.paymentId, orderId: receipt.orderId,
        receiptId: receipt.id, action: 'receipt_scan_rejected', actor,
        fromStatus: payment?.status ?? 'PENDING_PAYMENT',
        toStatus: payment?.status ?? 'PENDING_PAYMENT',
        reason, metadata: { attemptNumber: receipt.attemptNumber }, now,
      });
    }, TX_OPTIONS);
  }

  async getReceiptContent(receiptId: string, token: string) {
    const payload = this.signing.verifyView(token);
    if (payload.receiptId !== receiptId) {
      throw bad('INVALID_RECEIPT_TOKEN', 'رابط الإيصال غير صالح',
        'Receipt link is invalid', HttpStatus.FORBIDDEN);
    }
    const row = await this.prisma.paymentReceipt.findUnique({
      where: { id: receiptId },
    });
    if (
      !row || row.paymentId !== payload.paymentId ||
      row.orderId !== payload.orderId ||
      row.customerId !== payload.customerId ||
      !['uploaded', 'rejected', 'superseded'].includes(row.status) ||
      !row.storageKey || !row.mimeType
    ) {
      throw bad('RECEIPT_NOT_FOUND', 'الإيصال غير موجود', 'Receipt not found',
        HttpStatus.NOT_FOUND);
    }
    let buffer: Buffer;
    try {
      buffer = await this.storage.get(row.storageKey);
    } catch {
      throw bad('RECEIPT_NOT_FOUND', 'الإيصال غير موجود', 'Receipt not found',
        HttpStatus.NOT_FOUND);
    }
    const ext = row.mimeType === 'image/jpeg' ? 'jpg' : row.mimeType.split('/')[1];
    return { buffer, mimeType: row.mimeType, filename: `${row.id}.${ext}` };
  }

  // ---------- مراجعة الإدارة ----------

  async listAdminPayments(query: { status?: string }) {
    const statuses = [
      'PENDING_PAYMENT', 'RECEIPT_SUBMITTED', 'UNDER_REVIEW', 'APPROVED',
      'REJECTED', 'EXPIRED', 'REFUND_PENDING', 'REFUNDED',
    ];
    if (query.status && !statuses.includes(query.status)) {
      throw bad('INVALID_PAYMENT_STATUS', 'حالة دفع غير صالحة', 'Invalid payment status');
    }
    const rows = await this.prisma.orderPayment.findMany({
      where: query.status ? { status: query.status } : {},
      include: paymentInclude,
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      take: 200,
    });
    return rows.map((r) => this.presentPayment(r, 'admin'));
  }

  async getAdminPayment(id: string) {
    const row = await this.loadPayment(this.prisma, { id });
    if (!row) throw notFound();
    return this.presentPayment(row, 'admin');
  }

  private async paymentOrderId(id: string): Promise<string> {
    const row = await this.prisma.orderPayment.findUnique({
      where: { id }, select: { orderId: true },
    });
    if (!row) throw notFound();
    return row.orderId;
  }

  async startReview(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body ?? {}) ? (body as Record<string, unknown>) : {};
    rejectUnknown(dto, ['idempotencyKey']);
    const key = idempotencyOf(dto, headerKey);
    const orderId = await this.paymentOrderId(id);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const { order, payment } = await this.lockOrderPayment(tx, orderId);
      if (!payment || payment.id !== id) throw notFound();
      if (await this.idempotentReplay(tx, key, id, 'review_started')) {
        return this.loadPayment(tx, { id });
      }
      if (payment.status === 'UNDER_REVIEW') {
        if (payment.review_started_by_user_id === user.userId) {
          return this.loadPayment(tx, { id });
        }
        throw conflict('REVIEW_IN_PROGRESS',
          'إدارة أخرى تراجع هذا الإيصال الآن',
          'Another admin is already reviewing this receipt');
      }
      if (payment.status !== 'RECEIPT_SUBMITTED') {
        throw conflict('PAYMENT_NOT_SUBMITTED',
          'لا إيصال مقدَّماً بانتظار المراجعة لهذا الدفع',
          'No submitted receipt awaits review for this payment');
      }
      await tx.orderPayment.update({
        where: { id },
        data: {
          status: 'UNDER_REVIEW',
          reviewStartedByUserId: user.userId, reviewStartedAt: now,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await this.audit(tx, {
        paymentId: id, orderId, receiptId: payment.current_receipt_id,
        action: 'review_started', actor: user,
        fromStatus: 'RECEIPT_SUBMITTED', toStatus: 'UNDER_REVIEW',
        idempotencyKey: key, now,
      });
      await enqueuePaymentNotifications(tx, {
        paymentId: id, orderId, orderNumber: order.order_number,
        type: 'payment_under_review',
        titleAr: 'إيصال تحويلك قيد مراجعة الإدارة',
        titleEn: 'Your transfer receipt is under admin review',
        recipients: new Map([[payment.customer_id, 'customer']]),
        now, dedupeSuffix: payment.current_receipt_id ?? id,
      });
      return this.loadPayment(tx, { id });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentPayment(saved as PaymentRow, 'admin');
  }

  private assertReviewer(
    payment: { status: string; review_started_by_user_id: string | null },
    user: AuthPrincipal,
  ): void {
    if (payment.status === 'APPROVED') {
      throw conflict('PAYMENT_ALREADY_APPROVED',
        'هذا الدفع معتمد من قبل ولا يُعتمد مرتين',
        'This payment is already approved and cannot be approved twice');
    }
    if (payment.status !== 'UNDER_REVIEW') {
      throw conflict('PAYMENT_NOT_UNDER_REVIEW',
        'ابدأ مراجعة الإيصال أولاً قبل الاعتماد أو الرفض',
        'Start receipt review before approving or rejecting');
    }
    if (payment.review_started_by_user_id !== user.userId) {
      throw conflict('REVIEW_IN_PROGRESS',
        'إدارة أخرى تراجع هذا الإيصال؛ هي من تعتمد أو ترفض',
        'Another admin is reviewing this receipt and must decide');
    }
  }

  async approve(
    user: AuthPrincipal, id: string, body: unknown, headerKey?: string,
    testHooks?: PaymentTxTestHooks,
  ) {
    const dto = isRecord(body ?? {}) ? (body as Record<string, unknown>) : {};
    rejectUnknown(dto, ['note', 'idempotencyKey']);
    const note = optionalText(dto.note, 500, 'INVALID_NOTE',
      'ملاحظة الاعتماد غير صالحة', 'Invalid approval note');
    const key = idempotencyOf(dto, headerKey);
    const orderId = await this.paymentOrderId(id);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const { order, payment } = await this.lockOrderPayment(tx, orderId);
      if (!payment || payment.id !== id) throw notFound();
      if (await this.idempotentReplay(tx, key, id, 'approved')) {
        return this.loadPayment(tx, { id });
      }
      this.assertReviewer(payment, user);
      if (order.status === 'cancelled') {
        throw conflict('ORDER_CANCELLED', 'هذا الطلب ملغي', 'This order is cancelled');
      }
      // مطابقة مبلغ وعملة وطلب: الناقص والزائد لا يُعتمدان تلقائياً.
      if (payment.declared_amount_yer !== payment.amount_yer) {
        throw conflict('PAYMENT_AMOUNT_MISMATCH',
          `المبلغ المعلن ${payment.declared_amount_yer ?? 0} لا يطابق المطلوب ${payment.amount_yer} ريال؛ ارفض بسبب أو اطلب تصحيحاً`,
          `Declared amount ${payment.declared_amount_yer ?? 0} does not match required ${payment.amount_yer} YER; reject with a reason`);
      }
      const receipt = payment.current_receipt_id
        ? await tx.paymentReceipt.findUnique({
            where: { id: payment.current_receipt_id },
          })
        : null;
      if (!receipt || receipt.status !== 'uploaded' || receipt.paymentId !== id || receipt.orderId !== orderId) {
        throw conflict('RECEIPT_NOT_SUBMITTED',
          'لا إيصال صالح مرتبط بهذا الدفع', 'No valid receipt is linked to this payment');
      }
      await tx.orderPayment.update({
        where: { id },
        data: {
          status: 'APPROVED',
          reviewedByUserId: user.userId, reviewedAt: now,
          approvalNote: note ?? null, rejectionReason: null,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await tx.paymentReceipt.update({
        where: { id: receipt.id },
        data: { reviewedByUserId: user.userId, reviewedAt: now, updatedAt: now },
      });
      await testHooks?.afterPaymentUpdated?.();
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: 'manual_transfer_received',
          partyType: 'platform', partyId: 'platform',
          customerId: payment.customer_id, orderId, paymentId: id,
          amountYer: payment.amount_yer, currency: 'YER',
          idempotencyKey: `financial:manual-transfer:${id}:received`,
          metadata: {
            orderNumber: order.order_number, receiptId: receipt.id,
            reviewedByUserId: user.userId,
          },
          createdAt: now,
        },
      });
      await testHooks?.afterLedgerWritten?.();
      // استحقاق إحالة إن كان الطلب مسلّماً قبل اعتماد التحويل
      // (الدفعة 45) داخل معاملة الاعتماد نفسها، مرة واحدة.
      await earnReferralForOrder(tx, {
        orderId, now,
        actorUserId: user.userId, actorRole: user.role,
      });
      await this.audit(tx, {
        paymentId: id, orderId, receiptId: receipt.id, action: 'approved',
        actor: user, fromStatus: 'UNDER_REVIEW', toStatus: 'APPROVED',
        reason: note, idempotencyKey: key,
        metadata: { amountYer: payment.amount_yer }, now,
      });
      const recipients = await adminAndSellerRecipients(tx, orderId, true);
      recipients.set(payment.customer_id, 'customer');
      await enqueuePaymentNotifications(tx, {
        paymentId: id, orderId, orderNumber: order.order_number,
        type: 'payment_approved',
        titleAr: 'اعتُمد دفع تحويلك، سيُجهَّز طلبك',
        titleEn: 'Your transfer payment was approved; your order will be prepared',
        recipients, now, dedupeSuffix: 'approved',
      });
      return this.loadPayment(tx, { id });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentPayment(saved as PaymentRow, 'admin');
  }

  async reject(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const orderId = await this.paymentOrderId(id);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const { order, payment } = await this.lockOrderPayment(tx, orderId);
      if (!payment || payment.id !== id) throw notFound();
      if (await this.idempotentReplay(tx, key, id, 'rejected')) {
        return this.loadPayment(tx, { id });
      }
      this.assertReviewer(payment, user);
      const attempts = await tx.paymentReceipt.count({
        where: {
          paymentId: id,
          status: { in: ['uploaded', 'rejected', 'superseded'] },
        },
      });
      // سياسة إعادة التقديم: مهلة 24 ساعة إضافية ما دامت محاولات باقية.
      const expiresAt =
        attempts < MAX_RECEIPT_ATTEMPTS
          ? new Date(Math.max(payment.expires_at.getTime(), now.getTime() + 24 * 3600_000))
          : payment.expires_at;
      await tx.orderPayment.update({
        where: { id },
        data: {
          status: 'REJECTED',
          reviewedByUserId: user.userId, reviewedAt: now,
          rejectionReason: reason, expiresAt,
          reviewStartedByUserId: null, reviewStartedAt: null,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      if (payment.current_receipt_id) {
        await tx.paymentReceipt.update({
          where: { id: payment.current_receipt_id },
          data: {
            status: 'rejected', rejectionReason: reason,
            reviewedByUserId: user.userId, reviewedAt: now, updatedAt: now,
          },
        });
      }
      await this.audit(tx, {
        paymentId: id, orderId, receiptId: payment.current_receipt_id,
        action: 'rejected', actor: user,
        fromStatus: 'UNDER_REVIEW', toStatus: 'REJECTED',
        reason, idempotencyKey: key,
        metadata: { attemptsUsed: attempts }, now,
      });
      await enqueuePaymentNotifications(tx, {
        paymentId: id, orderId, orderNumber: order.order_number,
        type: 'payment_rejected',
        titleAr: 'رُفض إيصال تحويلك، راجع السبب وأعد التقديم',
        titleEn: 'Your transfer receipt was rejected; see the reason and resubmit',
        recipients: new Map([[payment.customer_id, 'customer']]),
        now, dedupeSuffix: payment.current_receipt_id ?? id,
      });
      return this.loadPayment(tx, { id });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentPayment(saved as PaymentRow, 'admin');
  }

  async refundPending(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const orderId = await this.paymentOrderId(id);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const { order, payment } = await this.lockOrderPayment(tx, orderId);
      if (!payment || payment.id !== id) throw notFound();
      if (await this.idempotentReplay(tx, key, id, 'refund_pending')) {
        return this.loadPayment(tx, { id });
      }
      if (payment.status !== 'APPROVED') {
        throw conflict('PAYMENT_NOT_APPROVED',
          'لا ردّ إلا لدفع تحويل معتمد', 'Only an approved transfer payment can be refunded');
      }
      const activeRefund = await tx.refund.findFirst({
        where: {
          paymentId: id,
          status: { in: ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED'] },
        },
        select: { id: true },
      });
      if (activeRefund) {
        throw conflict('AFTER_SALES_REFUND_ACTIVE',
          'يوجد استرداد ما بعد بيع نشط لهذا الدفع؛ أكمله من مسار الاستردادات لا الرد الكامل',
          'An after-sales refund is active for this payment; complete it there, not via full refund');
      }
      await applyRefundPending(tx, {
        payment: {
          id, orderId, customerId: payment.customer_id,
          amountYer: payment.amount_yer, status: payment.status,
        },
        orderNumber: order.order_number,
        actor: user, reason, now, idempotencyKey: key,
        reverseSellerFinancials: true,
      });
      return this.loadPayment(tx, { id });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentPayment(saved as PaymentRow, 'admin');
  }

  async refundPaid(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'refundReference', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const refundReference = requiredText(dto.refundReference, 3, 120,
      'REFUND_REFERENCE_REQUIRED',
      'مرجع تنفيذ الردّ مطلوب', 'Refund execution reference is required');
    const key = idempotencyOf(dto, headerKey);
    const orderId = await this.paymentOrderId(id);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const { order, payment } = await this.lockOrderPayment(tx, orderId);
      if (!payment || payment.id !== id) throw notFound();
      if (await this.idempotentReplay(tx, key, id, 'refunded')) {
        return this.loadPayment(tx, { id });
      }
      if (payment.status !== 'REFUND_PENDING') {
        throw conflict('REFUND_NOT_PENDING',
          'هذا الدفع ليس بانتظار تنفيذ الردّ', 'This payment is not pending refund execution');
      }
      const activeRefund = await tx.refund.findFirst({
        where: {
          paymentId: id,
          status: { in: ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED'] },
        },
        select: { id: true },
      });
      if (activeRefund) {
        throw conflict('AFTER_SALES_REFUND_ACTIVE',
          'تنفيذ هذا الرد من مسار استردادات ما بعد البيع بمرجعه، لا من الرد الكامل',
          'Execute this refund from after-sales refunds with its reference, not the full-refund path');
      }
      // الدفعة 18 فصل مهام: من جعل الردّ مستحقاً لا يؤكد تنفيذه
      // بنفسه متى وُجد موظف مالية/مالك نشط آخر مؤهل.
      const pendingAudit = await tx.paymentAuditLog.findFirst({
        where: { paymentId: id, action: 'refund_pending' },
        orderBy: { seq: 'desc' },
        select: { actorUserId: true },
      });
      if (pendingAudit?.actorUserId === user.userId) {
        const eligibleOthers = await tx.user.count({
          where: {
            role: 'admin', adminStatus: 'active',
            adminRole: { in: ['owner', 'finance'] },
            id: { not: user.userId },
          },
        });
        if (eligibleOthers > 0) {
          throw conflict('REFUND_SEPARATION_REQUIRED',
            'من جعل الردّ مستحقاً لا يؤكد تنفيذه بنفسه متى وُجدت إدارة مالية أخرى',
            'Whoever marked the refund due cannot confirm its execution when another finance staff exists');
        }
      }
      const refundDue = await tx.financialLedgerEntry.findFirst({
        where: { paymentId: id, entryType: 'customer_refund_due' },
        orderBy: { seq: 'asc' },
      });
      if (!refundDue) throw new Error('Refund due ledger entry missing');
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: 'manual_transfer_refund_paid',
          partyType: 'customer', partyId: payment.customer_id,
          customerId: payment.customer_id, orderId, paymentId: id,
          reversalOfId: refundDue.id,
          amountYer: -payment.amount_yer, currency: 'YER',
          idempotencyKey: `financial:manual-transfer:${id}:refund-paid`,
          metadata: { orderNumber: order.order_number, refundReference },
          createdAt: now,
        },
      });
      await tx.orderPayment.update({
        where: { id },
        data: {
          status: 'REFUNDED',
          refundedByUserId: user.userId, refundedAt: now,
          refundReference, version: { increment: 1 }, updatedAt: now,
        },
      });
      await this.audit(tx, {
        paymentId: id, orderId, action: 'refunded', actor: user,
        fromStatus: 'REFUND_PENDING', toStatus: 'REFUNDED',
        reason, idempotencyKey: key,
        metadata: { amountYer: payment.amount_yer, refundReference }, now,
      });
      const recipients = await adminAndSellerRecipients(tx, orderId, false);
      recipients.set(payment.customer_id, 'customer');
      await enqueuePaymentNotifications(tx, {
        paymentId: id, orderId, orderNumber: order.order_number,
        type: 'payment_refunded',
        titleAr: 'نُفِّذ ردّ مبلغ تحويلك',
        titleEn: 'Your transfer refund was executed',
        recipients, now, dedupeSuffix: 'refunded',
      });
      return this.loadPayment(tx, { id });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentPayment(saved as PaymentRow, 'admin');
  }

  // ---------- انتهاء المهلة والتنظيف والتقرير ----------

  /**
   * انتهاء مهلة دفع غير معتمد: الدفع EXPIRED والطلب يُلغى ويُحرَّر
   * مخزونه مرة واحدة داخل المعاملة نفسها. إيصال مقدَّم قبل المهلة
   * (RECEIPT_SUBMITTED/UNDER_REVIEW) لا ينتهي أثناء المراجعة.
   */
  async expireDuePayments(
    actor: { userId: string; role: string },
    nowMs = Date.now(),
  ) {
    const now = new Date(nowMs);
    const candidates = await this.prisma.orderPayment.findMany({
      where: {
        status: { in: ['PENDING_PAYMENT', 'REJECTED'] },
        expiresAt: { lte: now },
      },
      select: { id: true, orderId: true },
      orderBy: { seq: 'asc' },
      take: 100,
    });
    const expiredIds: string[] = [];
    for (const candidate of candidates) {
      const done = await this.prisma.$transaction(async (tx) => {
        const { order, payment } = await this.lockOrderPayment(tx, candidate.orderId);
        if (!payment || payment.id !== candidate.id) return false;
        if (!['PENDING_PAYMENT', 'REJECTED'].includes(payment.status)) return false;
        if (payment.expires_at.getTime() > nowMs) return false;
        await tx.orderPayment.update({
          where: { id: payment.id },
          data: {
            status: 'EXPIRED', expiredAt: now,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await this.audit(tx, {
          paymentId: payment.id, orderId: candidate.orderId, action: 'expired',
          actor, fromStatus: payment.status, toStatus: 'EXPIRED',
          reason: 'انتهت مهلة دفع التحويل اليدوي دون اعتماد',
          metadata: { amountYer: payment.amount_yer }, now,
        });
        if (order.status === 'pending_confirmation') {
          await tx.order.update({
            where: { id: candidate.orderId },
            data: { status: 'cancelled', updatedAt: now },
          });
          // انتهاء الدفع يحرر استخدام الكوبون مرة واحدة (الدفعة 19).
          await releaseCouponForOrder(tx, {
            orderId: candidate.orderId,
            source: 'payment_expire',
            reason: 'انتهت مهلة الدفع فحُرّر استخدام الكوبون مرة واحدة',
            now,
          });
          await reverseLoyaltyForCancelledOrder(tx, {
            orderId: candidate.orderId,
            now,
            actorUserId: actor.userId,
            actorRole: actor.role,
            reason: 'انتهت مهلة الدفع فعادت النقاط المستبدلة مرة واحدة',
          });
          await reverseReferralForCancelledOrder(tx, {
            orderId: candidate.orderId,
            now,
            actorUserId: actor.userId,
            actorRole: actor.role,
            reason: 'انتهت مهلة دفع الطلب المؤهل فعُكست مكافأة الإحالة بقيود عكسية',
          });
          // حجز محفظة الطلب المنتهي دفعه يعود متاحاً مرة واحدة
          // داخل معاملة الانتهاء نفسها (الدفعة 46).
          await releaseWalletHoldForOrder(tx, {
            orderId: candidate.orderId,
            actorUserId: actor.userId,
            actorRole: actor.role,
            reason: 'انتهت مهلة دفع باقي الطلب فحُرّر حجز المحفظة وعاد الرصيد متاحاً',
            now,
          });
          const items = await tx.orderItem.findMany({
            where: { orderId: candidate.orderId },
            orderBy: { seq: 'asc' },
          });
          // دفعة 53: لقطة قبل تحرير مخزون انتهاء الدفع.
          const favoriteBefore = await captureFavoriteStockBefore(
            tx, items.map((i) => i.productId));
          for (const item of items) {
            const release = await tx.stockMovement.findUnique({
              where: {
                type_referenceType_referenceId_variantId: {
                  type: 'release', referenceType: 'order',
                  referenceId: candidate.orderId, variantId: item.variantId,
                },
              },
            });
            if (release) continue;
            const variant = await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: { increment: item.quantity } },
              select: { stock: true, sellerId: true },
            });
            await tx.stockMovement.create({
              data: {
                id: `smov-${randomUUID()}`,
                productId: item.productId, variantId: item.variantId,
                sellerId: variant.sellerId, type: 'release',
                quantityDelta: item.quantity,
                stockBefore: variant.stock - item.quantity,
                stockAfter: variant.stock,
                referenceType: 'order', referenceId: candidate.orderId,
                reasonAr: 'تحرير حجز طلب انتهت مهلة دفعه',
                actorUserId: actor.userId, actorRole: actor.role,
              },
            });
            await tx.product.update({
              where: { id: item.productId },
              data: { version: { increment: 1 } },
            });
          }
          await applyStockAlertTransitions(
            tx, items.map((i) => i.variantId),
            `payment-expire-release:${candidate.orderId}`);
          // تنبيه مفضلة عند عودة منتج نافد كلياً بانتهاء الدفع (53)؛
          // معرّف عملية الإلغاء نفسه فيُحرس التكرار عبر المسارين.
          await enqueueFavoriteBackInStockTransitions(
            tx, favoriteBefore, `order-release:${candidate.orderId}`);
          await tx.orderAuditLog.create({
            data: {
              id: randomUUID(), orderId: candidate.orderId, action: 'cancelled',
              actorUserId: actor.userId, actorRole: actor.role,
              fromStatus: 'pending_confirmation', toStatus: 'cancelled', at: now,
            },
          });
        }
        const recipients = await adminAndSellerRecipients(tx, candidate.orderId, true);
        recipients.set(payment.customer_id, 'customer');
        await enqueuePaymentNotifications(tx, {
          paymentId: payment.id, orderId: candidate.orderId,
          orderNumber: order.order_number, type: 'payment_expired',
          titleAr: 'انتهت مهلة دفع طلبك وأُلغي وحُرِّر مخزونه',
          titleEn: 'Your payment deadline expired; the order was cancelled and stock released',
          recipients, now, dedupeSuffix: 'expired',
        });
        return true;
      }, TX_OPTIONS);
      if (done) expiredIds.push(candidate.id);
    }
    if (expiredIds.length > 0) await this.processOutboxInline();
    return { expired: expiredIds.length, paymentIds: expiredIds };
  }

  async cleanupReceipts(actor: { userId: string; role: string }) {
    const now = new Date();
    const expiredIntents = await this.prisma.paymentReceipt.updateMany({
      where: { status: 'pending_upload', expiresAt: { lt: now } },
      data: { status: 'expired_intent', updatedAt: now },
    });
    const quarantine = await this.storage.listDetailed('quarantine');
    let cleanedQuarantine = 0;
    for (const item of quarantine) {
      if (item.modifiedAtMs < Date.now() - 3600_000) {
        await this.storage.delete(item.key).catch(() => undefined);
        cleanedQuarantine++;
      }
    }
    const uploaded = await this.prisma.paymentReceipt.findMany({
      where: { status: { in: ['uploaded', 'rejected', 'superseded'] } },
      select: { id: true, storageKey: true },
      take: 1000,
    });
    let missingReceiptFiles = 0;
    for (const row of uploaded) {
      if (row.storageKey && !(await this.storage.exists(row.storageKey))) {
        missingReceiptFiles++;
      }
    }
    void actor;
    return {
      expiredIntents: expiredIntents.count,
      cleanedQuarantine,
      missingReceiptFiles,
    };
  }

  async manualTransferReport() {
    const [payments, ledger, receipts, refunds] = await Promise.all([
      this.prisma.orderPayment.findMany({ orderBy: { seq: 'asc' } }),
      this.prisma.financialLedgerEntry.findMany({
        where: {
          entryType: {
            in: [
              'manual_transfer_received', 'manual_transfer_refund_paid',
              'customer_refund_due', 'reversal',
            ],
          },
        },
        orderBy: { seq: 'asc' },
      }),
      this.prisma.paymentReceipt.groupBy({
        by: ['status'], _count: { _all: true },
      }),
      this.prisma.refund.findMany({
        where: { paymentMethod: 'manual_transfer' },
      }),
    ]);
    const byStatus: Record<string, { count: number; amountYer: number }> = {};
    for (const p of payments) {
      byStatus[p.status] ??= { count: 0, amountYer: 0 };
      byStatus[p.status].count++;
      byStatus[p.status].amountYer += p.amountYer;
    }
    const sum = (statuses: string[]) =>
      payments
        .filter((p) => statuses.includes(p.status))
        .reduce((acc, p) => acc + p.amountYer, 0);
    const receivedYer = ledger
      .filter((e) => e.entryType === 'manual_transfer_received')
      .reduce((acc, e) => acc + e.amountYer, 0);
    const reversedReceivedYer = ledger
      .filter(
        (e) =>
          e.entryType === 'reversal' &&
          (e.metadata as Record<string, unknown>)?.originalEntryType ===
            'manual_transfer_received',
      )
      .reduce((acc, e) => acc - e.amountYer, 0);
    const refundDueYer = ledger
      .filter((e) => e.entryType === 'customer_refund_due' && e.paymentId)
      .reduce((acc, e) => acc + e.amountYer, 0);
    const refundPaidYer = ledger
      .filter((e) => e.entryType === 'manual_transfer_refund_paid')
      .reduce((acc, e) => acc - e.amountYer, 0);
    const approvedOrBeyondYer = sum(['APPROVED', 'REFUND_PENDING', 'REFUNDED']);
    const refundPendingYer = sum(['REFUND_PENDING']);
    const refundedYer = sum(['REFUNDED']);
    const afterSalesApprovedYer = refunds
      .filter((r) => ['APPROVED', 'EXECUTED'].includes(r.status))
      .reduce((a, r) => a + r.amountYer, 0);
    const afterSalesExecutedYer = refunds
      .filter((r) => r.status === 'EXECUTED')
      .reduce((a, r) => a + r.amountYer, 0);
    const legacyDueYer = ledger
      .filter((e) => e.entryType === 'customer_refund_due' && e.paymentId && !e.refundId)
      .reduce((acc, e) => acc + e.amountYer, 0);
    const legacyPaidYer = ledger
      .filter((e) => e.entryType === 'manual_transfer_refund_paid' && !e.refundId)
      .reduce((acc, e) => acc - e.amountYer, 0);
    return {
      byStatus,
      receiptsByStatus: Object.fromEntries(
        receipts.map((r) => [r.status, r._count._all]),
      ),
      totals: {
        receivedYer,
        reversedReceivedYer,
        heldYer: receivedYer - reversedReceivedYer,
        refundDueYer,
        refundPaidYer,
        refundOutstandingYer: refundDueYer - refundPaidYer,
        approvedOrBeyondYer,
        refundPendingYer,
        refundedYer,
        afterSalesApprovedYer,
        afterSalesExecutedYer,
        currency: 'YER',
      },
      reconciliation: {
        receivedMatchesApprovedPayments: receivedYer === approvedOrBeyondYer,
        // مستحق الرد = رد كامل قديم + استردادات ما بعد بيع معتمدة.
        refundDueMatchesPendingAndRefunded:
          refundDueYer === legacyDueYer + afterSalesApprovedYer,
        refundPaidMatchesRefunded:
          refundPaidYer === legacyPaidYer + afterSalesExecutedYer,
        refundOutstandingMatchesPending:
          refundDueYer - refundPaidYer
            === (legacyDueYer - legacyPaidYer)
              + (afterSalesApprovedYer - afterSalesExecutedYer),
        heldMatchesApprovedOnly:
          receivedYer - reversedReceivedYer
            === sum(['APPROVED']) - refunds
              .filter((r) => ['APPROVED', 'EXECUTED'].includes(r.status)
                && payments.find((p) => p.id === r.paymentId)?.status === 'APPROVED')
              .reduce((a, r) => a + r.amountYer, 0),
      },
      noteAr:
        'لا تحويل بنكي آلي ولا تحقق تلقائي من البنك؛ الاعتماد مراجعة إدارة موثقة، والدفتر لا يُعدَّل بل يُعكس.',
      noteEn:
        'No automated bank transfer or automatic bank verification; approval is a documented admin review and the ledger is reversed, never edited.',
    };
  }
}
