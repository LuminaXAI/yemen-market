import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  DELIVERY_REPOSITORY,
  DeliveryRepository,
} from '../delivery/delivery.repository';
import {
  auditFinance,
  enqueueFinanceNotifications,
  payableRemainingYer,
  payableStatusOf,
  sellerAndAdminRecipients,
} from './seller-finance-ledger';

/**
 * تسويات البائعين ومستحقاتهم (الدفعة 12) على PostgreSQL.
 * مستحق لكل طلب مسلّم (COD بعد تحصيل كامل، تحويل معتمد) بلقطة
 * إجمالي/عمولة/صافي؛ دورة تسوية DRAFT ← PENDING_APPROVAL ←
 * APPROVED ← PROCESSING ← PAID، مع REJECTED/CANCELLED قبل الصرف
 * وREVERSED بعده بحركات عكسية. الاعتماد لا يعني تحويلاً بنكياً
 * تم: الصرف تسجيل إدارة بمرجع وتاريخ ومبلغ وعملة موثقة فقط،
 * ولا تحويل مالي حقيقي بلا حسابات وصلاحيات خارجية صريحة.
 * العمولة 0% افتراض صريح حتى يقرّ صاحب المشروع نسبة في قواعد
 * العمولة؛ تغييرها لا يمس لقطات قديمة. فصل إعداد/اعتماد/صرف
 * بالأشخاص متى وُجدت إدارة أخرى، ومسؤول كل خطوة مدقّق.
 */
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };
type Tx = Prisma.TransactionClient;

const settlementInclude = {
  seller: { select: { id: true, nameAr: true, nameEn: true, isDemo: true } },
  items: {
    orderBy: { seq: 'asc' },
    include: {
      payable: {
        include: {
          order: { select: { id: true, orderNumber: true, status: true } },
        },
      },
    },
  },
  auditLogs: { orderBy: { seq: 'asc' } },
} satisfies Prisma.SellerSettlementInclude;
type SettlementRow = Prisma.SellerSettlementGetPayload<{
  include: typeof settlementInclude;
}>;

const payableInclude = {
  seller: { select: { id: true, nameAr: true, nameEn: true, isDemo: true } },
  order: {
    select: {
      id: true, orderNumber: true, status: true,
      subtotalYer: true, discountYer: true, deliveryFeeYer: true, totalYer: true,
    },
  },
  auditLogs: { orderBy: { seq: 'asc' } },
} satisfies Prisma.SellerPayableInclude;
type PayableRow = Prisma.SellerPayableGetPayload<{
  include: typeof payableInclude;
}>;

function bad(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bad(code, ar, en, HttpStatus.CONFLICT);
}
function notFound(code = 'SETTLEMENT_NOT_FOUND') {
  return bad(code, 'التسوية غير موجودة', 'Settlement not found', HttpStatus.NOT_FOUND);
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
function intOf(v: unknown, code: string, ar: string, en: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw bad(code, ar, en);
  return v;
}

export interface SettlementTxTestHooks {
  afterSettlementWritten?: () => void | Promise<void>;
  afterLedgerWritten?: () => void | Promise<void>;
}

@Injectable()
export class SellerFinanceService {
  private readonly logger = new Logger(SellerFinanceService.name);
  /** خطافات اختبار فقط داخل المعاملة؛ الخدمة لا تمرّرها من API. */
  testHooks?: SettlementTxTestHooks;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly deliveryRepository: DeliveryRepository,
  ) {}

  private async processOutboxInline(): Promise<void> {
    if (process.env.OUTBOX_INLINE_PROCESSING === 'false') return;
    try {
      await this.deliveryRepository.processOutbox({
        limit: 50,
        workerId: `seller-finance-outbox-${randomUUID()}`,
        nowMs: Date.now(),
      });
    } catch (error) {
      this.logger.warn(`seller finance outbox inline deferred: ${String(error)}`);
    }
  }

  // ---------- عرض ----------

  private presentPayable(row: PayableRow) {
    const remainingYer = row.status === 'REVERSED' ? 0 : payableRemainingYer(row);
    return {
      id: row.id,
      sellerId: row.sellerId,
      sellerNameAr: row.seller.nameAr,
      sellerNameEn: row.seller.nameEn,
      sellerIsDemo: row.seller.isDemo,
      orderId: row.orderId,
      orderNumber: row.order.orderNumber,
      orderStatus: row.order.status,
      shipmentId: row.shipmentId,
      paymentMethod: row.paymentMethod,
      grossYer: row.grossYer,
      commissionYer: row.commissionYer,
      netYer: row.netYer,
      paidYer: row.paidYer,
      heldYer: row.heldYer,
      frozenYer: row.frozenYer,
      refundedYer: row.refundedYer,
      refundedGrossYer: row.refundedGrossYer,
      refundedCommissionYer: row.refundedCommissionYer,
      deliveryFeeChargeYer: row.deliveryFeeChargeYer,
      couponDiscountYer: row.couponDiscountYer,
      platformCouponDiscountYer: row.platformCouponDiscountYer,
      couponDeliveryChargeYer: row.couponDeliveryChargeYer,
      remainingYer,
      currency: 'YER' as const,
      commissionRuleId: row.commissionRuleId,
      commissionPercentBps: row.commissionPercentBps,
      commissionFixedYer: row.commissionFixedYer,
      status: row.status,
      deliveredAt: row.deliveredAt.toISOString(),
      ...(row.reversedAt ? { reversedAt: row.reversedAt.toISOString() } : {}),
      ...(row.reversalReason ? { reversalReason: row.reversalReason } : {}),
      orderComponents: {
        subtotalYer: row.order.subtotalYer,
        discountYer: row.order.discountYer,
        deliveryFeeYer: row.order.deliveryFeeYer,
        totalYer: row.order.totalYer,
      },
      auditLog: row.auditLogs.map((a) => ({
        id: a.id, action: a.action, actorUserId: a.actorUserId,
        actorRole: a.actorRole, fromStatus: a.fromStatus,
        toStatus: a.toStatus, ...(a.reason ? { reason: a.reason } : {}),
        at: a.at.toISOString(),
      })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private presentSettlement(row: SettlementRow) {
    return {
      id: row.id,
      sellerId: row.sellerId,
      sellerNameAr: row.seller.nameAr,
      sellerNameEn: row.seller.nameEn,
      sellerIsDemo: row.seller.isDemo,
      status: row.status,
      grossYer: row.grossYer,
      commissionYer: row.commissionYer,
      netYer: row.netYer,
      currency: 'YER' as const,
      periodFrom: row.periodFrom?.toISOString() ?? null,
      periodTo: row.periodTo?.toISOString() ?? null,
      createdByUserId: row.createdByUserId,
      submittedByUserId: row.submittedByUserId,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      approvedByUserId: row.approvedByUserId,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      approvalNote: row.approvalNote,
      rejectedByUserId: row.rejectedByUserId,
      rejectedAt: row.rejectedAt?.toISOString() ?? null,
      rejectionReason: row.rejectionReason,
      processingByUserId: row.processingByUserId,
      processingAt: row.processingAt?.toISOString() ?? null,
      paidByUserId: row.paidByUserId,
      paidAt: row.paidAt?.toISOString() ?? null,
      payoutReference: row.payoutReference,
      payoutReason: row.payoutReason,
      cancelledByUserId: row.cancelledByUserId,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
      reversedByUserId: row.reversedByUserId,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversalReason: row.reversalReason,
      items: row.items.map((item) => ({
        id: item.id,
        payableId: item.payableId,
        orderId: item.payable.orderId,
        orderNumber: item.payable.order.orderNumber,
        paymentMethod: item.payable.paymentMethod,
        payableStatus: item.payable.status,
        grossYer: item.grossYer,
        commissionYer: item.commissionYer,
        netYer: item.netYer,
        amountYer: item.amountYer,
        grossShareYer: item.grossShareYer,
        commissionShareYer: item.commissionShareYer,
        currency: 'YER' as const,
        status: item.status,
      })),
      auditLog: row.auditLogs.map((a) => ({
        id: a.id, action: a.action, actorUserId: a.actorUserId,
        actorRole: a.actorRole, fromStatus: a.fromStatus,
        toStatus: a.toStatus, ...(a.reason ? { reason: a.reason } : {}),
        at: a.at.toISOString(),
      })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async loadSettlement(client: Tx | PrismaService, id: string) {
    return client.sellerSettlement.findUnique({
      where: { id },
      include: settlementInclude,
    });
  }

  // ---------- مستحقات: قراءة معزولة ----------

  async listPayables(
    user: AuthPrincipal,
    query: Record<string, string | undefined>,
  ) {
    const where: Prisma.SellerPayableWhereInput = {};
    if (user.role === 'seller') {
      if (!user.sellerId) return [];
      where.sellerId = user.sellerId;
    } else if (query.sellerId) {
      where.sellerId = query.sellerId;
    }
    if (query.status) {
      if (!['PENDING', 'AVAILABLE', 'HELD', 'FROZEN', 'PAID', 'REVERSED'].includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة مستحق غير صالحة', 'Invalid payable status');
      }
      where.status = query.status;
    }
    if (query.paymentMethod) {
      if (!['cod', 'manual_transfer'].includes(query.paymentMethod)) {
        throw bad('INVALID_PAYMENT_METHOD', 'طريقة دفع غير صالحة', 'Invalid payment method');
      }
      where.paymentMethod = query.paymentMethod;
    }
    const rows = await this.prisma.sellerPayable.findMany({
      where,
      include: payableInclude,
      orderBy: [{ deliveredAt: 'desc' }, { seq: 'desc' }],
      take: 500,
    });
    return rows.map((r) => this.presentPayable(r));
  }

  async getPayable(user: AuthPrincipal, id: string) {
    const row = await this.prisma.sellerPayable.findUnique({
      where: { id },
      include: payableInclude,
    });
    if (!row || (user.role === 'seller' && row.sellerId !== user.sellerId)) {
      throw notFound('PAYABLE_NOT_FOUND');
    }
    return this.presentPayable(row);
  }

  async listSettlements(
    user: AuthPrincipal,
    query: Record<string, string | undefined>,
  ) {
    const where: Prisma.SellerSettlementWhereInput = {};
    if (user.role === 'seller') {
      if (!user.sellerId) return [];
      where.sellerId = user.sellerId;
    } else if (query.sellerId) {
      where.sellerId = query.sellerId;
    }
    if (query.status) {
      const valid = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING',
        'PAID', 'REJECTED', 'CANCELLED', 'REVERSED'];
      if (!valid.includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة تسوية غير صالحة', 'Invalid settlement status');
      }
      where.status = query.status;
    }
    const rows = await this.prisma.sellerSettlement.findMany({
      where,
      include: settlementInclude,
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      take: 500,
    });
    return rows.map((r) => this.presentSettlement(r));
  }

  async getSettlement(user: AuthPrincipal, id: string) {
    const row = await this.loadSettlement(this.prisma, id);
    if (!row || (user.role === 'seller' && row.sellerId !== user.sellerId)) {
      throw notFound();
    }
    return this.presentSettlement(row);
  }

  // ---------- تجميع تسوية ----------

  async createSettlement(user: AuthPrincipal, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['sellerId', 'items', 'periodFrom', 'periodTo', 'idempotencyKey']);
    const sellerId = requiredText(dto.sellerId, 1, 128, 'SELLER_REQUIRED',
      'البائع مطلوب', 'Seller is required');
    const key = idempotencyOf(dto, headerKey);
    let periodFrom: Date | undefined;
    let periodTo: Date | undefined;
    if (dto.periodFrom !== undefined || dto.periodTo !== undefined) {
      periodFrom = new Date(String(dto.periodFrom ?? ''));
      periodTo = new Date(String(dto.periodTo ?? ''));
      if (Number.isNaN(periodFrom.getTime()) || Number.isNaN(periodTo.getTime())
        || periodTo <= periodFrom) {
        throw bad('INVALID_PERIOD', 'فترة التسوية غير صالحة', 'Invalid settlement period');
      }
    }
    const rawItems = dto.items;
    let requested: { payableId: string; amountYer?: number }[] | undefined;
    if (rawItems !== undefined) {
      if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 200) {
        throw bad('INVALID_ITEMS', 'بنود التسوية غير صالحة', 'Invalid settlement items');
      }
      requested = rawItems.map((raw) => {
        if (!isRecord(raw)) throw bad('INVALID_ITEMS', 'بند تسوية غير صالح', 'Invalid settlement item');
        rejectUnknown(raw, ['payableId', 'amountYer']);
        const payableId = requiredText(raw.payableId, 1, 128, 'PAYABLE_REQUIRED',
          'المستحق مطلوب', 'Payable is required');
        const amountYer = raw.amountYer === undefined
          ? undefined
          : intOf(raw.amountYer, 'INVALID_AMOUNT', 'مبلغ البند غير صالح', 'Invalid item amount');
        if (amountYer !== undefined && amountYer <= 0) {
          throw bad('INVALID_AMOUNT', 'مبلغ البند يجب أن يكون موجباً', 'Item amount must be positive');
        }
        return { payableId, amountYer };
      });
      if (new Set(requested.map((r) => r.payableId)).size !== requested.length) {
        throw bad('DUPLICATE_PAYABLE', 'المستحق مكرر في البنود', 'Payable is duplicated in items');
      }
    } else if (!periodFrom) {
      throw bad('ITEMS_OR_PERIOD_REQUIRED',
        'حدّد بنوداً أو فترة لتجميع التسوية',
        'Specify items or a period to build the settlement');
    }
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      if (key) {
        const existing = await tx.sellerSettlement.findUnique({
          where: { createIdempotencyKey: key },
          select: { id: true, sellerId: true, createdByUserId: true },
        });
        if (existing) {
          if (existing.sellerId !== sellerId || existing.createdByUserId !== user.userId) {
            throw conflict('IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لعملية مختلفة',
              'Idempotency key was used for a different operation');
          }
          return this.loadSettlement(tx, existing.id);
        }
      }
      const seller = await tx.seller.findUnique({
        where: { id: sellerId },
        select: { id: true },
      });
      if (!seller) {
        throw bad('SELLER_NOT_FOUND', 'البائع غير موجود', 'Seller not found', HttpStatus.NOT_FOUND);
      }
      let payableIds: string[];
      if (requested) {
        payableIds = requested.map((r) => r.payableId).sort();
      } else {
        const rows = await tx.sellerPayable.findMany({
          where: {
            sellerId,
            status: { in: ['AVAILABLE', 'HELD', 'FROZEN'] },
            deliveredAt: { gte: periodFrom, lt: periodTo },
          },
          select: { id: true, netYer: true, paidYer: true, heldYer: true, frozenYer: true, refundedYer: true, deliveryFeeChargeYer: true, couponDeliveryChargeYer: true },
          orderBy: { id: 'asc' },
        });
        payableIds = rows
          .filter((r) => payableRemainingYer(r) > 0)
          .map((r) => r.id);
        if (payableIds.length === 0) {
          throw conflict('NO_AVAILABLE_PAYABLES',
            'لا مستحقات متاحة لهذا البائع في الفترة',
            'No available payables for this seller in the period');
        }
      }
      const locked = await tx.$queryRaw<
        {
          id: string; seller_id: string; status: string;
          gross_yer: number; commission_yer: number; net_yer: number;
          paid_yer: number; held_yer: number; frozen_yer: number; refunded_yer: number;
          delivery_fee_charge_yer: number; coupon_delivery_charge_yer: number;
        }[]
      >`SELECT "id", "seller_id", "status", "gross_yer", "commission_yer",
          "net_yer", "paid_yer", "held_yer", "frozen_yer", "refunded_yer",
          "delivery_fee_charge_yer", "coupon_delivery_charge_yer"
        FROM "seller_payables"
        WHERE "id" IN (${Prisma.join(payableIds)})
        ORDER BY "id" ASC FOR UPDATE`;
      if (locked.length !== payableIds.length) {
        throw bad('PAYABLE_NOT_FOUND', 'مستحق غير موجود', 'Payable not found', HttpStatus.NOT_FOUND);
      }
      const amountById = new Map(
        (requested ?? []).map((r) => [r.payableId, r.amountYer]),
      );
      const settlementId = randomUUID();
      const items: {
        payableId: string; grossYer: number; commissionYer: number;
        netYer: number; amountYer: number; grossShareYer: number;
        commissionShareYer: number;
      }[] = [];
      for (const payable of locked) {
        if (payable.seller_id !== sellerId) {
          throw conflict('PAYABLE_SELLER_MISMATCH',
            'مستحق لا يخص هذا البائع', 'Payable does not belong to this seller');
        }
        const remaining = payableRemainingYer({
          netYer: payable.net_yer, paidYer: payable.paid_yer, heldYer: payable.held_yer,
          frozenYer: payable.frozen_yer, refundedYer: payable.refunded_yer,
          deliveryFeeChargeYer: payable.delivery_fee_charge_yer,
          couponDeliveryChargeYer: payable.coupon_delivery_charge_yer,
        });
        if (!['AVAILABLE', 'HELD', 'FROZEN'].includes(payable.status) || remaining <= 0) {
          throw conflict('PAYABLE_NOT_AVAILABLE',
            'مستحق غير متاح للتسوية (معلق أو مدفوع أو معكوس أو محتجز كاملاً)',
            'Payable is not available for settlement');
        }
        const amountYer = amountById.get(payable.id) ?? remaining;
        if (amountYer > remaining) {
          throw conflict('SETTLEMENT_AMOUNT_EXCEEDS_REMAINING',
            'مبلغ البند يتجاوز الرصيد المتبقي للمستحق',
            'Item amount exceeds the payable remaining balance');
        }
        // حصة عمولة تراكمية: دقيقة عند اكتمال التسوية على دفعات.
        const before = payable.paid_yer + payable.held_yer + payable.refunded_yer;
        const commissionShareYer = payable.net_yer > 0
          ? Math.floor(((before + amountYer) * payable.commission_yer) / payable.net_yer)
            - Math.floor((before * payable.commission_yer) / payable.net_yer)
          : 0;
        items.push({
          payableId: payable.id,
          grossYer: payable.gross_yer,
          commissionYer: payable.commission_yer,
          netYer: payable.net_yer,
          amountYer,
          grossShareYer: amountYer + commissionShareYer,
          commissionShareYer,
        });
      }
      const totals = items.reduce(
        (acc, i) => ({
          grossYer: acc.grossYer + i.grossShareYer,
          commissionYer: acc.commissionYer + i.commissionShareYer,
          netYer: acc.netYer + i.amountYer,
        }),
        { grossYer: 0, commissionYer: 0, netYer: 0 },
      );
      await tx.sellerSettlement.create({
        data: {
          id: settlementId,
          sellerId,
          status: 'DRAFT',
          ...totals,
          currency: 'YER',
          periodFrom: periodFrom ?? null,
          periodTo: periodTo ?? null,
          createdByUserId: user.userId,
          createIdempotencyKey: key ?? null,
          createdAt: now,
          updatedAt: now,
        },
      });
      await tx.sellerSettlementItem.createMany({
        data: items.map((item) => ({
          id: randomUUID(),
          settlementId,
          ...item,
          currency: 'YER',
          status: 'included',
          createdAt: now,
          updatedAt: now,
        })),
      });
      for (const item of items) {
        const payable = locked.find((p) => p.id === item.payableId)!;
        const heldYer = payable.held_yer + item.amountYer;
        await tx.sellerPayable.update({
          where: { id: item.payableId },
          data: {
            heldYer,
            status: payableStatusOf({
              netYer: payable.net_yer, paidYer: payable.paid_yer,
              heldYer, frozenYer: payable.frozen_yer,
              refundedYer: payable.refunded_yer,
              deliveryFeeChargeYer: payable.delivery_fee_charge_yer,
          couponDeliveryChargeYer: payable.coupon_delivery_charge_yer,
              collected: true,
            }),
            version: { increment: 1 },
            updatedAt: now,
          },
        });
        await auditFinance(tx, {
          payableId: item.payableId,
          settlementId,
          action: 'payable_held',
          actor: user,
          fromStatus: payable.status,
          toStatus: 'HELD',
          metadata: { amountYer: item.amountYer, remainingYer: payableRemainingYer({
            netYer: payable.net_yer, paidYer: payable.paid_yer, heldYer,
            frozenYer: payable.frozen_yer, refundedYer: payable.refunded_yer,
            deliveryFeeChargeYer: payable.delivery_fee_charge_yer,
            couponDeliveryChargeYer: payable.coupon_delivery_charge_yer }) },
          now,
        });
      }
      await auditFinance(tx, {
        settlementId,
        action: 'settlement_created',
        actor: user,
        toStatus: 'DRAFT',
        idempotencyKey: key,
        metadata: { ...totals, items: items.length },
        now,
      });
      await this.testHooks?.afterSettlementWritten?.();
      return this.loadSettlement(tx, settlementId);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  // ---------- انتقالات التسوية ----------

  private async lockSettlement(tx: Tx, id: string) {
    const rows = await tx.$queryRaw<
      {
        id: string; seller_id: string; status: string;
        gross_yer: number; commission_yer: number; net_yer: number;
        created_by_user_id: string; approved_by_user_id: string | null;
      }[]
    >`SELECT "id", "seller_id", "status", "gross_yer", "commission_yer",
        "net_yer", "created_by_user_id", "approved_by_user_id"
      FROM "seller_settlements" WHERE "id" = ${id} FOR UPDATE`;
    if (rows.length === 0) throw notFound();
    return rows[0];
  }

  /** إعادة مطابقة مجاميع التسوية مع بنودها النشطة على الصفوف المقفلة. */
  private async assertSettlementTotals(tx: Tx, settlementId: string, netYer: number) {
    const items = await tx.sellerSettlementItem.findMany({
      where: { settlementId, status: 'included' },
      select: { amountYer: true },
    });
    const sum = items.reduce((acc, i) => acc + i.amountYer, 0);
    if (items.length === 0 || sum !== netYer) {
      throw conflict('SETTLEMENT_CHANGED',
        'تغيّرت بنود التسوية أو مجاميعها، راجعها قبل المتابعة',
        'Settlement items or totals changed; review before continuing');
    }
  }

  private async assertSeparation(
    tx: Tx,
    actor: AuthPrincipal,
    otherUserId: string | null,
    code: string,
    ar: string,
    en: string,
  ): Promise<void> {
    if (!otherUserId || otherUserId !== actor.userId) return;
    // الدفعة 18: الفصل يُفرض متى وُجد موظف مالية/مالك نشط آخر مؤهل
    // للاعتماد/الصرف؛ موظف مجال آخر أو معلّق لا يُحتسب بديلاً.
    const eligibleOthers = await tx.user.count({
      where: {
        role: 'admin', adminStatus: 'active',
        adminRole: { in: ['owner', 'finance'] },
        id: { not: actor.userId },
      },
    });
    if (eligibleOthers > 0) throw conflict(code, ar, en);
    // مؤهل واحد فقط: الفصل غير ممكن، يُسمح ويبقى المسؤول مدقّقاً.
  }

  private async idempotentReplay(
    tx: Tx,
    key: string | undefined,
    settlementId: string,
    action: string,
  ): Promise<boolean> {
    if (!key) return false;
    const existing = await tx.sellerFinanceAuditLog.findUnique({
      where: { idempotencyKey: key },
      select: { settlementId: true, action: true },
    });
    if (!existing) return false;
    if (existing.settlementId !== settlementId || existing.action !== action) {
      throw conflict('IDEMPOTENCY_KEY_REUSED',
        'مفتاح عدم التكرار مستخدم لعملية مختلفة',
        'Idempotency key was used for a different operation');
    }
    return true;
  }

  private async notifySettlement(
    tx: Tx,
    settlement: { id: string; seller_id: string },
    type: string,
    titleAr: string,
    titleEn: string,
    now: Date,
    includeAdmins = true,
  ): Promise<void> {
    const recipients = await sellerAndAdminRecipients(
      tx, settlement.seller_id, includeAdmins,
    );
    await enqueueFinanceNotifications(tx, {
      aggregateType: 'seller_settlement',
      aggregateId: settlement.id,
      type,
      titleAr,
      titleEn,
      recipients,
      dedupeSuffix: type,
      now,
    });
  }

  /** تحرير بنود تسوية رُفضت/أُلغيت قبل الصرف وإعادة مستحقاتها متاحة. */
  private async releaseItems(tx: Tx, settlementId: string, now: Date, actor: AuthPrincipal, action: string) {
    const items = await tx.sellerSettlementItem.findMany({
      where: { settlementId, status: 'included' },
      orderBy: { seq: 'asc' },
    });
    const payableIds = items.map((i) => i.payableId).sort();
    if (payableIds.length > 0) {
      await tx.$queryRaw`
        SELECT "id" FROM "seller_payables"
        WHERE "id" IN (${Prisma.join(payableIds)})
        ORDER BY "id" ASC FOR UPDATE`;
    }
    for (const item of items) {
      await tx.sellerSettlementItem.update({
        where: { id: item.id },
        data: { status: 'released', updatedAt: now },
      });
      const payable = await tx.sellerPayable.findUniqueOrThrow({
        where: { id: item.payableId },
      });
      if (payable.status === 'REVERSED') continue;
      const heldYer = Math.max(0, payable.heldYer - item.amountYer);
      const status = payableStatusOf({
        netYer: payable.netYer, paidYer: payable.paidYer,
        heldYer, frozenYer: payable.frozenYer,
        refundedYer: payable.refundedYer,
        deliveryFeeChargeYer: payable.deliveryFeeChargeYer,
        couponDeliveryChargeYer: payable.couponDeliveryChargeYer,
        collected: payable.status !== 'PENDING',
      });
      await tx.sellerPayable.update({
        where: { id: payable.id },
        data: { heldYer, status, version: { increment: 1 }, updatedAt: now },
      });
      await auditFinance(tx, {
        payableId: payable.id,
        settlementId,
        action,
        actor,
        fromStatus: payable.status,
        toStatus: status,
        metadata: { amountYer: item.amountYer },
        now,
      });
    }
  }

  async submitSettlement(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['idempotencyKey']);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const settlement = await this.lockSettlement(tx, id);
      if (await this.idempotentReplay(tx, key, id, 'settlement_submitted')) {
        return this.loadSettlement(tx, id);
      }
      if (settlement.status !== 'DRAFT') {
        throw conflict('SETTLEMENT_NOT_DRAFT',
          'لا تُقدَّم للاعتماد إلا تسوية مسودة',
          'Only a draft settlement can be submitted for approval');
      }
      await this.assertSettlementTotals(tx, id, settlement.net_yer);
      await tx.sellerSettlement.update({
        where: { id },
        data: {
          status: 'PENDING_APPROVAL',
          submittedByUserId: user.userId,
          submittedAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditFinance(tx, {
        settlementId: id, action: 'settlement_submitted', actor: user,
        fromStatus: 'DRAFT', toStatus: 'PENDING_APPROVAL',
        idempotencyKey: key, metadata: { netYer: settlement.net_yer }, now,
      });
      await this.notifySettlement(tx, settlement, 'seller_settlement_submitted',
        'قُدّمت تسوية بائع للاعتماد', 'A seller settlement was submitted for approval', now);
      return this.loadSettlement(tx, id);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  async approveSettlement(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['note', 'idempotencyKey']);
    const note = optionalText(dto.note, 500, 'INVALID_NOTE', 'ملاحظة غير صالحة', 'Invalid note');
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const settlement = await this.lockSettlement(tx, id);
      if (await this.idempotentReplay(tx, key, id, 'settlement_approved')) {
        return this.loadSettlement(tx, id);
      }
      if (settlement.status !== 'PENDING_APPROVAL') {
        throw conflict('SETTLEMENT_NOT_PENDING_APPROVAL',
          'لا تُعتمد إلا تسوية بانتظار الاعتماد',
          'Only a settlement pending approval can be approved');
      }
      await this.assertSeparation(tx, user, settlement.created_by_user_id,
        'SETTLEMENT_SEPARATION_REQUIRED',
        'مُعدّ التسوية لا يعتمدها بنفسه متى وُجدت إدارة أخرى',
        'The settlement preparer cannot approve it when another admin exists');
      await this.assertSettlementTotals(tx, id, settlement.net_yer);
      await tx.sellerSettlement.update({
        where: { id },
        data: {
          status: 'APPROVED',
          approvedByUserId: user.userId,
          approvedAt: now,
          approvalNote: note ?? null,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditFinance(tx, {
        settlementId: id, action: 'settlement_approved', actor: user,
        fromStatus: 'PENDING_APPROVAL', toStatus: 'APPROVED',
        reason: note, idempotencyKey: key,
        metadata: { netYer: settlement.net_yer, grossYer: settlement.gross_yer, commissionYer: settlement.commission_yer },
        now,
      });
      await this.testHooks?.afterSettlementWritten?.();
      await this.notifySettlement(tx, settlement, 'seller_settlement_approved',
        'اعتُمدت تسويتك، والصرف خطوة منفصلة بمرجع موثق',
        'Your settlement was approved; payout is a separate documented step', now);
      return this.loadSettlement(tx, id);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  async rejectSettlement(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const settlement = await this.lockSettlement(tx, id);
      if (await this.idempotentReplay(tx, key, id, 'settlement_rejected')) {
        return this.loadSettlement(tx, id);
      }
      if (settlement.status !== 'PENDING_APPROVAL') {
        throw conflict('SETTLEMENT_NOT_PENDING_APPROVAL',
          'لا تُرفض إلا تسوية بانتظار الاعتماد',
          'Only a settlement pending approval can be rejected');
      }
      await this.assertSeparation(tx, user, settlement.created_by_user_id,
        'SETTLEMENT_SEPARATION_REQUIRED',
        'مُعدّ التسوية لا يرفضها بنفسه متى وُجدت إدارة أخرى',
        'The settlement preparer cannot reject it when another admin exists');
      await this.releaseItems(tx, id, now, user, 'payable_released');
      await tx.sellerSettlement.update({
        where: { id },
        data: {
          status: 'REJECTED',
          rejectedByUserId: user.userId,
          rejectedAt: now,
          rejectionReason: reason,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditFinance(tx, {
        settlementId: id, action: 'settlement_rejected', actor: user,
        fromStatus: 'PENDING_APPROVAL', toStatus: 'REJECTED',
        reason, idempotencyKey: key,
        metadata: { netYer: settlement.net_yer }, now,
      });
      await this.notifySettlement(tx, settlement, 'seller_settlement_rejected',
        'رُفضت تسوية وعادت مستحقاتها متاحة', 'A settlement was rejected; its payables are available again', now);
      return this.loadSettlement(tx, id);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  async processSettlement(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['idempotencyKey']);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const settlement = await this.lockSettlement(tx, id);
      if (await this.idempotentReplay(tx, key, id, 'settlement_processing')) {
        return this.loadSettlement(tx, id);
      }
      if (settlement.status !== 'APPROVED') {
        throw conflict('SETTLEMENT_NOT_APPROVED',
          'لا يبدأ الصرف إلا لتسوية معتمدة',
          'Payout processing requires an approved settlement');
      }
      await this.assertSettlementTotals(tx, id, settlement.net_yer);
      await tx.sellerSettlement.update({
        where: { id },
        data: {
          status: 'PROCESSING',
          processingByUserId: user.userId,
          processingAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditFinance(tx, {
        settlementId: id, action: 'settlement_processing', actor: user,
        fromStatus: 'APPROVED', toStatus: 'PROCESSING',
        idempotencyKey: key, metadata: { netYer: settlement.net_yer }, now,
      });
      await this.notifySettlement(tx, settlement, 'seller_settlement_processing',
        'تسويتك قيد الصرف', 'Your settlement is being paid out', now, false);
      return this.loadSettlement(tx, id);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  async paySettlement(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['payoutReference', 'reason', 'amountYer', 'currency', 'paidAt', 'idempotencyKey']);
    const payoutReference = requiredText(dto.payoutReference, 3, 120,
      'PAYOUT_REFERENCE_REQUIRED', 'مرجع الصرف مطلوب', 'Payout reference is required');
    const reason = reasonOf(dto);
    const amountYer = intOf(dto.amountYer, 'PAYOUT_AMOUNT_REQUIRED',
      'مبلغ الصرف مطلوب', 'Payout amount is required');
    const currency = requiredText(dto.currency, 3, 3, 'PAYOUT_CURRENCY_REQUIRED',
      'عملة الصرف مطلوبة', 'Payout currency is required');
    let paidAt = new Date();
    if (dto.paidAt !== undefined) {
      paidAt = new Date(String(dto.paidAt));
      if (Number.isNaN(paidAt.getTime()) || paidAt.getTime() > Date.now() + 86_400_000) {
        throw bad('INVALID_PAID_AT', 'تاريخ الصرف غير صالح', 'Invalid payout date');
      }
    }
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const settlement = await this.lockSettlement(tx, id);
      if (await this.idempotentReplay(tx, key, id, 'settlement_paid')) {
        return this.loadSettlement(tx, id);
      }
      if (!['APPROVED', 'PROCESSING'].includes(settlement.status)) {
        throw conflict('SETTLEMENT_NOT_PAYABLE',
          'لا تُصرف إلا تسوية معتمدة أو قيد الصرف؛ الاعتماد وحده لا يعني دفعاً',
          'Only an approved or processing settlement can be paid');
      }
      if (currency !== 'YER') {
        throw conflict('PAYOUT_CURRENCY_MISMATCH',
          'عملة الصرف يجب أن تطابق عملة التسوية YER',
          'Payout currency must match the settlement currency YER');
      }
      if (amountYer !== settlement.net_yer) {
        throw conflict('PAYOUT_AMOUNT_MISMATCH',
          'مبلغ الصرف يجب أن يساوي صافي التسوية بالضبط',
          'Payout amount must equal the settlement net exactly');
      }
      await this.assertSeparation(tx, user, settlement.approved_by_user_id,
        'SETTLEMENT_SEPARATION_REQUIRED',
        'معتمِد التسوية لا يصرفها بنفسه متى وُجدت إدارة أخرى',
        'The settlement approver cannot pay it when another admin exists');
      await this.assertSeparation(tx, user, settlement.created_by_user_id,
        'SETTLEMENT_SEPARATION_REQUIRED',
        'مُعدّ التسوية لا يصرفها بنفسه متى وُجدت إدارة أخرى',
        'The settlement preparer cannot pay it when another admin exists');
      await this.assertSettlementTotals(tx, id, settlement.net_yer);
      const items = await tx.sellerSettlementItem.findMany({
        where: { settlementId: id, status: 'included' },
        include: { payable: true },
        orderBy: { seq: 'asc' },
      });
      const payableIds = items.map((i) => i.payableId).sort();
      await tx.$queryRaw`
        SELECT "id" FROM "seller_payables"
        WHERE "id" IN (${Prisma.join(payableIds)})
        ORDER BY "id" ASC FOR UPDATE`;
      for (const item of items) {
        const payable = await tx.sellerPayable.findUniqueOrThrow({
          where: { id: item.payableId },
        });
        if (payable.status === 'REVERSED' || payable.heldYer < item.amountYer) {
          throw conflict('SETTLEMENT_CHANGED',
            'تغيّر مستحق داخل التسوية، راجعها قبل الصرف',
            'A payable inside the settlement changed; review before payout');
        }
        const netEntry = await tx.financialLedgerEntry.findFirst({
          where: {
            orderId: payable.orderId,
            sellerId: payable.sellerId,
            entryType: 'seller_net_payable',
          },
          orderBy: { seq: 'asc' },
        });
        if (!netEntry && payable.netYer > 0) {
          throw new Error('Seller net payable ledger entry missing');
        }
        if (item.amountYer > 0 && netEntry) {
          await tx.financialLedgerEntry.create({
            data: {
              id: randomUUID(),
              entryType: 'seller_payout_paid',
              partyType: 'seller',
              partyId: payable.sellerId,
              sellerId: payable.sellerId,
              orderId: payable.orderId,
              shipmentId: payable.shipmentId,
              sellerPayableId: payable.id,
              sellerSettlementId: id,
              reversalOfId: netEntry.id,
              amountYer: -item.amountYer,
              currency: 'YER',
              idempotencyKey: `financial:seller-payout:${item.id}`,
              metadata: {
                payoutReference, reason,
                settlementId: id, itemId: item.id,
              },
              createdAt: paidAt,
            },
          });
        }
        const paidYer = payable.paidYer + item.amountYer;
        const heldYer = payable.heldYer - item.amountYer;
        const status = payableStatusOf({
          netYer: payable.netYer, paidYer, heldYer,
          frozenYer: payable.frozenYer, refundedYer: payable.refundedYer,
          deliveryFeeChargeYer: payable.deliveryFeeChargeYer,
        couponDeliveryChargeYer: payable.couponDeliveryChargeYer,
          collected: true,
        });
        await tx.sellerPayable.update({
          where: { id: payable.id },
          data: { paidYer, heldYer, status, version: { increment: 1 }, updatedAt: now },
        });
        await auditFinance(tx, {
          payableId: payable.id,
          settlementId: id,
          action: 'payable_paid',
          actor: user,
          fromStatus: payable.status,
          toStatus: status,
          reason,
          metadata: {
            amountYer: item.amountYer, payoutReference,
            remainingYer: payableRemainingYer({
              netYer: payable.netYer, paidYer, heldYer,
              frozenYer: payable.frozenYer, refundedYer: payable.refundedYer,
              deliveryFeeChargeYer: payable.deliveryFeeChargeYer }),
          },
          now,
        });
      }
      await this.testHooks?.afterLedgerWritten?.();
      await tx.sellerSettlement.update({
        where: { id },
        data: {
          status: 'PAID',
          paidByUserId: user.userId,
          paidAt,
          payoutReference,
          payoutReason: reason,
          payoutIdempotencyKey: key ?? null,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditFinance(tx, {
        settlementId: id, action: 'settlement_paid', actor: user,
        fromStatus: settlement.status, toStatus: 'PAID',
        reason, idempotencyKey: key,
        metadata: {
          netYer: settlement.net_yer, grossYer: settlement.gross_yer,
          commissionYer: settlement.commission_yer,
          payoutReference, currency, paidAt: paidAt.toISOString(),
        },
        now,
      });
      await this.notifySettlement(tx, settlement, 'seller_settlement_paid',
        'صُرفت تسويتك بمرجع موثق', 'Your settlement was paid with a documented reference', now);
      return this.loadSettlement(tx, id);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  async cancelSettlement(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const settlement = await this.lockSettlement(tx, id);
      if (await this.idempotentReplay(tx, key, id, 'settlement_cancelled')) {
        return this.loadSettlement(tx, id);
      }
      if (!['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING'].includes(settlement.status)) {
        throw conflict('SETTLEMENT_NOT_CANCELLABLE',
          'لا تُلغى تسوية مصروفة أو مرفوضة أو ملغاة؛ المصروفة تُعكس بحركات عكسية',
          'A paid, rejected or cancelled settlement cannot be cancelled; paid ones are reversed');
      }
      await this.releaseItems(tx, id, now, user, 'payable_released');
      await tx.sellerSettlement.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          approvedByUserId: null, approvedAt: null, approvalNote: null,
          cancelledByUserId: user.userId,
          cancelledAt: now,
          cancelReason: reason,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditFinance(tx, {
        settlementId: id, action: 'settlement_cancelled', actor: user,
        fromStatus: settlement.status, toStatus: 'CANCELLED',
        reason, idempotencyKey: key,
        metadata: { netYer: settlement.net_yer }, now,
      });
      await this.notifySettlement(tx, settlement, 'seller_settlement_cancelled',
        'أُلغيت تسوية وعادت مستحقاتها متاحة', 'A settlement was cancelled; its payables are available again', now);
      return this.loadSettlement(tx, id);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  /** عكس تسوية مصروفة: حركات عكسية للصرف ودين بائع، بلا تعديل أصل. */
  async reverseSettlement(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const settlement = await this.lockSettlement(tx, id);
      if (await this.idempotentReplay(tx, key, id, 'settlement_reversed')) {
        return this.loadSettlement(tx, id);
      }
      if (settlement.status !== 'PAID') {
        throw conflict('SETTLEMENT_NOT_PAID',
          'لا تُعكس إلا تسوية مصروفة',
          'Only a paid settlement can be reversed');
      }
      const items = await tx.sellerSettlementItem.findMany({
        where: { settlementId: id, status: 'included' },
        orderBy: { seq: 'asc' },
      });
      const payableIds = items.map((i) => i.payableId).sort();
      if (payableIds.length > 0) {
        await tx.$queryRaw`
          SELECT "id" FROM "seller_payables"
          WHERE "id" IN (${Prisma.join(payableIds)})
          ORDER BY "id" ASC FOR UPDATE`;
      }
      for (const item of items) {
        const payout = await tx.financialLedgerEntry.findUnique({
          where: { idempotencyKey: `financial:seller-payout:${item.id}` },
        });
        if (payout) {
          const done = await tx.financialLedgerEntry.findFirst({
            where: { reversalOfId: payout.id, entryType: 'reversal' },
            select: { id: true },
          });
          if (!done) {
            await tx.financialLedgerEntry.create({
              data: {
                id: randomUUID(),
                entryType: 'reversal',
                partyType: 'seller',
                partyId: settlement.seller_id,
                sellerId: settlement.seller_id,
                orderId: payout.orderId,
                shipmentId: payout.shipmentId,
                sellerPayableId: item.payableId,
                sellerSettlementId: id,
                reversalOfId: payout.id,
                amountYer: -payout.amountYer,
                currency: 'YER',
                idempotencyKey: `financial:reversal:${payout.id}:settlement-reversed`,
                metadata: { originalEntryType: 'seller_payout_paid', reason },
                createdAt: now,
              },
            });
          }
        }
        await tx.sellerSettlementItem.update({
          where: { id: item.id },
          data: { status: 'reversed', updatedAt: now },
        });
        const payable = await tx.sellerPayable.findUniqueOrThrow({
          where: { id: item.payableId },
        });
        if (payable.status !== 'REVERSED') {
          const paidYer = Math.max(0, payable.paidYer - item.amountYer);
          const status = payableStatusOf({
            netYer: payable.netYer, paidYer,
            heldYer: payable.heldYer, frozenYer: payable.frozenYer,
            refundedYer: payable.refundedYer,
            deliveryFeeChargeYer: payable.deliveryFeeChargeYer,
        couponDeliveryChargeYer: payable.couponDeliveryChargeYer, collected: true,
          });
          await tx.sellerPayable.update({
            where: { id: payable.id },
            data: { paidYer, status, version: { increment: 1 }, updatedAt: now },
          });
          await auditFinance(tx, {
            payableId: payable.id,
            settlementId: id,
            action: 'payable_payout_reversed',
            actor: user,
            fromStatus: payable.status,
            toStatus: status,
            reason,
            metadata: { amountYer: item.amountYer },
            now,
          });
        }
      }
      await this.testHooks?.afterLedgerWritten?.();
      await tx.sellerSettlement.update({
        where: { id },
        data: {
          status: 'REVERSED',
          reversedByUserId: user.userId,
          reversedAt: now,
          reversalReason: reason,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditFinance(tx, {
        settlementId: id, action: 'settlement_reversed', actor: user,
        fromStatus: 'PAID', toStatus: 'REVERSED',
        reason, idempotencyKey: key,
        metadata: { netYer: settlement.net_yer }, now,
      });
      await this.notifySettlement(tx, settlement, 'seller_settlement_reversed',
        'عُكست تسوية مصروفة بحركات عكسية موثقة',
        'A paid settlement was reversed with documented reversing entries', now);
      return this.loadSettlement(tx, id);
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentSettlement(saved as SettlementRow);
  }

  /** سداد دين بائع (استرداد بعد صرف) بمرجع وسبب، حركة مرتبطة بالأصل. */
  async repaySellerDebit(user: AuthPrincipal, payableId: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reference', 'reason', 'amountYer', 'currency', 'idempotencyKey']);
    const reference = requiredText(dto.reference, 3, 120,
      'DEBIT_REPAYMENT_REFERENCE_REQUIRED', 'مرجع سداد الدين مطلوب', 'Debit repayment reference is required');
    const reason = reasonOf(dto);
    const amountYer = intOf(dto.amountYer, 'DEBIT_REPAYMENT_AMOUNT_REQUIRED',
      'مبلغ سداد الدين مطلوب', 'Debit repayment amount is required');
    const currency = requiredText(dto.currency, 3, 3, 'DEBIT_REPAYMENT_CURRENCY_REQUIRED',
      'عملة سداد الدين مطلوبة', 'Debit repayment currency is required');
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { id: string; seller_id: string; order_id: string; shipment_id: string | null }[]
      >`SELECT "id", "seller_id", "order_id", "shipment_id"
        FROM "seller_payables" WHERE "id" = ${payableId} FOR UPDATE`;
      if (locked.length === 0) throw notFound('PAYABLE_NOT_FOUND');
      const payable = locked[0];
      if (key) {
        const existing = await tx.sellerFinanceAuditLog.findUnique({
          where: { idempotencyKey: key },
          select: { payableId: true, action: true },
        });
        if (existing) {
          if (existing.payableId !== payableId || existing.action !== 'seller_debit_repaid') {
            throw conflict('IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لعملية مختلفة',
              'Idempotency key was used for a different operation');
          }
          return tx.sellerPayable.findUnique({
            where: { id: payableId }, include: payableInclude,
          });
        }
      }
      if (currency !== 'YER') {
        throw conflict('DEBIT_CURRENCY_MISMATCH',
          'عملة السداد يجب أن تطابق YER', 'Repayment currency must match YER');
      }
      const debits = await tx.financialLedgerEntry.findMany({
        where: { sellerPayableId: payableId, entryType: 'seller_debit_due' },
        orderBy: { seq: 'asc' },
      });
      if (debits.length === 0) {
        throw conflict('NO_SELLER_DEBIT',
          'لا دين مستحق على هذا المستحق', 'No debit is due on this payable');
      }
      const repaid = await tx.financialLedgerEntry.aggregate({
        where: {
          entryType: 'seller_debit_repaid',
          reversalOfId: { in: debits.map((d) => d.id) },
        },
        _sum: { amountYer: true },
      });
      const debitTotal = debits.reduce((a, d) => a + d.amountYer, 0);
      const outstanding = debitTotal + (repaid._sum.amountYer ?? 0);
      const debit = debits[0];
      if (amountYer <= 0 || amountYer > outstanding) {
        throw conflict('DEBIT_REPAYMENT_AMOUNT_MISMATCH',
          'مبلغ السداد يجب أن يكون موجباً ولا يتجاوز الدين المتبقي',
          'Repayment must be positive and not exceed the outstanding debit');
      }
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: 'seller_debit_repaid',
          partyType: 'seller',
          partyId: payable.seller_id,
          sellerId: payable.seller_id,
          orderId: payable.order_id,
          shipmentId: payable.shipment_id,
          sellerPayableId: payableId,
          reversalOfId: debit.id,
          amountYer: -amountYer,
          currency: 'YER',
          idempotencyKey: key
            ? `financial:seller-debit-repaid:${key}`
            : `financial:seller-debit-repaid:${randomUUID()}`,
          metadata: { reference, reason },
          createdAt: now,
        },
      });
      await auditFinance(tx, {
        payableId,
        action: 'seller_debit_repaid',
        actor: user,
        reason,
        idempotencyKey: key,
        metadata: { amountYer, reference, outstandingAfterYer: outstanding - amountYer },
        now,
      });
      const recipients = await sellerAndAdminRecipients(tx, payable.seller_id, true);
      await enqueueFinanceNotifications(tx, {
        aggregateType: 'seller_payable',
        aggregateId: payableId,
        type: 'seller_debit_repaid',
        titleAr: 'سُجّل سداد دين بائع بمرجع موثق',
        titleEn: 'A seller debit repayment was recorded with a documented reference',
        recipients,
        orderId: payable.order_id,
        dedupeSuffix: key ?? `repaid-${now.getTime()}`,
        now,
      });
      return tx.sellerPayable.findUnique({
        where: { id: payableId }, include: payableInclude,
      });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentPayable(saved as PayableRow);
  }

  // ---------- قواعد العمولة (إدارة، 0% افتراضياً) ----------

  async listCommissionRules() {
    const rows = await this.prisma.commissionRule.findMany({
      orderBy: [{ sellerId: 'asc' }, { effectiveFrom: 'desc' }, { seq: 'desc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      sellerId: r.sellerId,
      percentBps: r.percentBps,
      percent: r.percentBps / 100,
      fixedYer: r.fixedYer,
      isActive: r.isActive,
      effectiveFrom: r.effectiveFrom.toISOString(),
      effectiveUntil: r.effectiveUntil?.toISOString() ?? null,
      assumptionNote: r.assumptionNote,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async createCommissionRule(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['sellerId', 'percentBps', 'fixedYer', 'effectiveFrom', 'reason']);
    const reason = reasonOf(dto);
    const percentBps = intOf(dto.percentBps, 'INVALID_COMMISSION',
      'نسبة العمولة بنقاط الأساس مطلوبة', 'Commission percentBps is required');
    const fixedYer = dto.fixedYer === undefined
      ? 0
      : intOf(dto.fixedYer, 'INVALID_COMMISSION', 'العمولة الثابتة غير صالحة', 'Invalid fixed commission');
    if (percentBps < 0 || percentBps > 10_000 || fixedYer < 0) {
      throw bad('INVALID_COMMISSION',
        'العمولة بين 0% و100% والثابت غير سالب',
        'Commission must be between 0% and 100% with non-negative fixed amount');
    }
    const sellerId = dto.sellerId === undefined || dto.sellerId === null
      ? null
      : requiredText(dto.sellerId, 1, 128, 'SELLER_REQUIRED', 'البائع مطلوب', 'Seller is required');
    const effectiveFrom = dto.effectiveFrom === undefined
      ? new Date()
      : new Date(String(dto.effectiveFrom));
    if (Number.isNaN(effectiveFrom.getTime())) {
      throw bad('INVALID_EFFECTIVE_FROM', 'تاريخ سريان العمولة غير صالح', 'Invalid commission effective date');
    }
    const now = new Date();
    const rule = await this.prisma.$transaction(async (tx) => {
      if (sellerId) {
        const seller = await tx.seller.findUnique({
          where: { id: sellerId }, select: { id: true },
        });
        if (!seller) {
          throw bad('SELLER_NOT_FOUND', 'البائع غير موجود', 'Seller not found', HttpStatus.NOT_FOUND);
        }
      }
      // قاعدة جديدة تلغي سريان القديمة من تاريخها دون تعديل لقطات سابقة.
      await tx.commissionRule.updateMany({
        where: { sellerId, isActive: true, effectiveUntil: null },
        data: { effectiveUntil: effectiveFrom, updatedAt: now },
      });
      return tx.commissionRule.create({
        data: {
          id: `commission-${randomUUID()}`,
          sellerId,
          percentBps,
          fixedYer,
          isActive: true,
          effectiveFrom,
          assumptionNote: `${reason} — بقرار إدارة ${user.userId}، لا يغيّر لقطات مستحقات سابقة`,
          createdAt: now,
          updatedAt: now,
        },
      });
    }, TX_OPTIONS);
    return {
      id: rule.id,
      sellerId: rule.sellerId,
      percentBps: rule.percentBps,
      percent: rule.percentBps / 100,
      fixedYer: rule.fixedYer,
      isActive: rule.isActive,
      effectiveFrom: rule.effectiveFrom.toISOString(),
      effectiveUntil: rule.effectiveUntil?.toISOString() ?? null,
      assumptionNote: rule.assumptionNote,
    };
  }

  // ---------- كشف بائع وتقرير مطابقة إدارة ----------

  private async financeSummary(sellerId?: string) {
    const payableWhere: Prisma.SellerPayableWhereInput = sellerId ? { sellerId } : {};
    const [payables, settlements, ledger, collections, payments, refunds] = await Promise.all([
      this.prisma.sellerPayable.findMany({ where: payableWhere }),
      this.prisma.sellerSettlement.findMany({
        where: sellerId ? { sellerId } : {},
        include: { items: true },
      }),
      this.prisma.financialLedgerEntry.findMany({
        where: sellerId
          ? { OR: [{ sellerId }, { partyId: sellerId }] }
          : {},
        orderBy: { seq: 'asc' },
      }),
      this.prisma.codCollection.findMany({}),
      this.prisma.orderPayment.findMany({}),
      this.prisma.refund.findMany({
        where: { status: { in: ['APPROVED', 'EXECUTED'] } },
      }),
    ]);
    const sellers = await this.prisma.seller.findMany({
      where: sellerId ? { id: sellerId } : {},
      select: { id: true, nameAr: true, nameEn: true, isDemo: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const originalType = new Map<string, string>();
    for (const e of ledger) {
      if (e.entryType !== 'reversal') originalType.set(e.id, e.entryType);
    }
    // حركات عكس قديمة قد لا تحمل sellerId؛ تُنسب بأصلها عند الإجمالي فقط.
    const allLedger = sellerId
      ? await this.prisma.financialLedgerEntry.findMany({ orderBy: { seq: 'asc' } })
      : ledger;
    for (const e of allLedger) {
      if (e.entryType !== 'reversal') originalType.set(e.id, e.entryType);
    }
    const sumLedger = (type: string, sid?: string) =>
      allLedger
        .filter((e) => {
          const effective = e.entryType === 'reversal' && e.reversalOfId
            ? originalType.get(e.reversalOfId)
            : e.entryType;
          if (effective !== type) return false;
          if (sid) {
            const original = e.reversalOfId
              ? allLedger.find((o) => o.id === e.reversalOfId)
              : e;
            return (e.sellerId ?? original?.sellerId) === sid;
          }
          return true;
        })
        .reduce((acc, e) => acc + e.amountYer, 0);

    const buildRow = (sid?: string) => {
      const rows = sid ? payables.filter((p) => p.sellerId === sid) : payables;
      const live = rows.filter((p) => p.status !== 'REVERSED');
      const byMethod = (method: string) => {
        const m = live.filter((p) => p.paymentMethod === method);
        return {
          count: m.length,
          grossYer: m.reduce((a, p) => a + p.grossYer - p.refundedGrossYer, 0),
          commissionYer: m.reduce((a, p) => a + p.commissionYer - p.refundedCommissionYer, 0),
          netYer: m.reduce((a, p) => a + p.netYer - p.refundedYer, 0),
          paidYer: m.reduce((a, p) => a + p.paidYer, 0),
          frozenYer: m.reduce((a, p) => a + p.frozenYer, 0),
          refundedYer: m.reduce((a, p) => a + p.refundedYer, 0),
        };
      };
      const debitDueYer = sumLedger('seller_debit_due', sid);
      const debitRepaidYer = -sumLedger('seller_debit_repaid', sid);
      return {
        ...(sid ? { sellerId: sid } : {}),
        payables: rows.length,
        // الإجمالي الفعّال بعد الاستردادات الجزئية، مطابق للدفتر المعكوس جزئياً.
        grossSalesYer: live.reduce((a, p) => a + p.grossYer - p.refundedGrossYer, 0),
        commissionYer: live.reduce((a, p) => a + p.commissionYer - p.refundedCommissionYer, 0),
        netPayableYer: live.reduce((a, p) => a + p.netYer - p.refundedYer, 0),
        pendingYer: live.filter((p) => p.status === 'PENDING')
          .reduce((a, p) => a + payableRemainingYer(p), 0),
        availableYer: live.filter((p) => p.status !== 'PENDING')
          .reduce((a, p) => a + payableRemainingYer(p), 0),
        heldYer: live.reduce((a, p) => a + p.heldYer, 0),
        frozenYer: live.reduce((a, p) => a + p.frozenYer, 0),
        refundedYer: live.reduce((a, p) => a + p.refundedYer, 0),
        paidYer: live.reduce((a, p) => a + p.paidYer, 0),
        // مصروف تجاوز الصافي الفعّال بعد رد جزئي = دين قائم من الرد.
        liveDebtPortionYer: live.reduce(
          (a, p) => a + Math.max(0, p.paidYer - (p.netYer - p.refundedYer)), 0),
        reversedGrossYer: rows.filter((p) => p.status === 'REVERSED')
          .reduce((a, p) => a + p.grossYer, 0),
        reversedNetYer: rows.filter((p) => p.status === 'REVERSED')
          .reduce((a, p) => a + p.netYer, 0),
        debitDueYer,
        debitRepaidYer,
        debitOutstandingYer: debitDueYer - debitRepaidYer,
        byMethod: { cod: byMethod('cod'), manualTransfer: byMethod('manual_transfer') },
        currency: 'YER' as const,
      };
    };

    const totals = buildRow(sellerId);
    const perSeller = sellers.map((seller) => ({
      sellerId: seller.id,
      sellerNameAr: seller.nameAr,
      sellerNameEn: seller.nameEn,
      sellerIsDemo: seller.isDemo,
      ...buildRow(seller.id),
    })).filter((r) => sellerId || r.payables > 0 || r.debitOutstandingYer !== 0);

    const heldItemsYer = settlements
      .filter((s) => ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING'].includes(s.status))
      .flatMap((s) => s.items.filter((i) => i.status === 'included'))
      .reduce((a, i) => a + i.amountYer, 0);
    const paidItemsYer = settlements
      .filter((s) => s.status === 'PAID')
      .flatMap((s) => s.items.filter((i) => i.status === 'included'))
      .reduce((a, i) => a + i.amountYer, 0);
    const ledgerGrossYer = sumLedger('seller_gross_sale', sellerId);
    const ledgerCommissionYer = sumLedger('platform_commission', sellerId);
    const ledgerNetYer = sumLedger('seller_net_payable', sellerId);
    const ledgerPayoutYer = -sumLedger('seller_payout_paid', sellerId);
    const codCollectedYer = collections.reduce((a, c) => a + c.amountYer, 0);
    const transferReceivedYer = allLedger
      .filter((e) => e.entryType === 'manual_transfer_received')
      .reduce((a, e) => a + e.amountYer, 0)
      + allLedger
        .filter((e) => e.entryType === 'reversal' && e.reversalOfId
          && originalType.get(e.reversalOfId) === 'manual_transfer_received')
        .reduce((a, e) => a + e.amountYer, 0);
    const refundApprovedByPayment = new Map<string, number>();
    for (const r of refunds) {
      if (r.paymentId) {
        refundApprovedByPayment.set(
          r.paymentId, (refundApprovedByPayment.get(r.paymentId) ?? 0) + r.amountYer);
      }
    }
    const approvedPaymentsYer = payments
      .filter((p) => p.status === 'APPROVED'
        || (p.status === 'REFUND_PENDING' && (refundApprovedByPayment.get(p.id) ?? 0) > 0))
      .reduce((a, p) => a + p.amountYer - (refundApprovedByPayment.get(p.id) ?? 0), 0);
    const reversedPayableIds = new Set(
      payables.filter((p) => p.status === 'REVERSED').map((p) => p.id));
    const debitFromReversedYer = allLedger
      .filter((e) => e.entryType === 'seller_debit_due'
        && e.sellerPayableId && reversedPayableIds.has(e.sellerPayableId)
        && (!sellerId || e.sellerId === sellerId))
      .reduce((a, e) => a + e.amountYer, 0);

    return {
      totals,
      perSeller,
      settlementsByStatus: Object.fromEntries(
        ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PROCESSING', 'PAID',
          'REJECTED', 'CANCELLED', 'REVERSED'].map((status) => {
          const rows = settlements.filter((s) => s.status === status);
          return [status, {
            count: rows.length,
            netYer: rows.reduce((a, s) => a + s.netYer, 0),
          }];
        }),
      ),
      platform: {
        commissionYer: totals.commissionYer,
        codCollectedYer,
        transferReceivedYer,
        approvedPaymentsYer,
        noteAr: 'أموال المنصة (عمولة وتحصيلات) منفصلة محاسبياً عن التزامات البائعين؛ لا خلط بين تحصيل السائق وتسوية نقده ومستحق البائع',
      },
      reconciliation: {
        ledgerGrossMatchesPayables: ledgerGrossYer === totals.grossSalesYer,
        ledgerCommissionMatchesPayables: ledgerCommissionYer === totals.commissionYer,
        ledgerNetMatchesPayables: ledgerNetYer === totals.netPayableYer,
        netEqualsGrossMinusCommission:
          totals.netPayableYer === totals.grossSalesYer - totals.commissionYer,
        balancesSumToNet:
          totals.pendingYer + totals.availableYer + totals.heldYer
            + totals.frozenYer + totals.paidYer - totals.liveDebtPortionYer
            === totals.netPayableYer,
        heldMatchesUnpaidSettlementItems: heldItemsYer === totals.heldYer,
        paidMatchesPaidSettlementItems:
          paidItemsYer === totals.paidYer + debitFromReversedYer,
        ledgerPayoutMatchesPaid:
          ledgerPayoutYer === totals.paidYer + debitFromReversedYer,
        transferReceivedMatchesApproved: transferReceivedYer === approvedPaymentsYer,
        debitOutstandingNonNegative: totals.debitOutstandingYer >= 0,
      },
      commissionAssumption:
        'Commission is 0% and 0 YER by explicit default until the owner approves a commercial rate in commission_rules; each payable snapshots its rule at recognition and later changes never rewrite old payables. Seller gross is item line totals; coupon discount and delivery fee are order-level and are not allocated into seller gross or the commission base.',
      noteAr:
        'الاعتماد لا يعني تحويلاً بنكياً تم؛ الصرف تسجيل إدارة بمرجع وتاريخ ومبلغ وعملة موثقة، ولا تحويل مالي حقيقي بلا حسابات وصلاحيات خارجية صريحة',
    };
  }

  async sellerStatement(user: AuthPrincipal) {
    if (!user.sellerId) {
      throw bad('SELLER_NOT_LINKED', 'حسابك غير مربوط بمتجر', 'Your account is not linked to a store', HttpStatus.NOT_FOUND);
    }
    const [summary, payables, settlements] = await Promise.all([
      this.financeSummary(user.sellerId),
      this.listPayables(user, {}),
      this.listSettlements(user, {}),
    ]);
    return { ...summary, payables, settlements };
  }

  async adminReport(query: Record<string, string | undefined>) {
    return this.financeSummary(query.sellerId);
  }
}
