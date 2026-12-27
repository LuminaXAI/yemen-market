import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { maskPhone } from '../auth/security-shared';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { csvCell } from '../inventory/csv';
import {
  ALLOWED_IMAGE_MIME,
  MAX_IMAGE_BYTES,
  processProductImage,
} from '../product-images/image-processing';
import { StorageAdapter } from '../product-images/storage.adapter';
import { PaymentSigningService } from '../payments/payment-signing';
import { RECEIPT_STORAGE_ADAPTER } from '../payments/payments.service';
import {
  WALLET_RULES_ID,
  WalletRulesRow,
  appendWalletEntry,
  auditWallet,
  ensureWalletRules,
  lockWalletAccount,
  lockWalletRulesShare,
  walletBalances,
  walletScopeApplies,
  walletScopeIsDemo,
} from './wallet-ledger';

/**
 * الدفعة 46: خدمة محفظة عميل نقدية داخلية معطّلة افتراضياً
 * بنطاق تجريبي موسوم. شحن فقط بتحويل يدوي وإيصال خاص واعتماد
 * إدارة مالية بشري بمبلغ مطابق، وإنفاق جزئي/كامل عند الإتمام
 * بحجز ذري (في مستودع الطلبات). لا بوابة دفع ولا حسابات وهمية
 * ولا سحب نقدي ولا تحويل بين عملاء؛ التفعيل الحقيقي للمالك
 * وحده بتأكيد صريح وسبب موثق (قرار شهاب وحساباته الحقيقية).
 */

type Tx = Prisma.TransactionClient;
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };
const MAX_RECEIPT_ATTEMPTS = 5;
const MAX_PENDING_INTENTS = 3;
const TOPUP_STATUSES = [
  'PENDING_RECEIPT', 'RECEIPT_SUBMITTED', 'UNDER_REVIEW',
  'APPROVED', 'REJECTED', 'EXPIRED',
];
const ENTRY_TYPES = ['credit', 'debit', 'hold', 'release', 'reversal'];

function bad(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bad(code, ar, en, HttpStatus.CONFLICT);
}
function forbidden(code: string, ar: string, en: string) {
  return bad(code, ar, en, HttpStatus.FORBIDDEN);
}
function notFound(code: string, ar: string, en: string) {
  return bad(code, ar, en, HttpStatus.NOT_FOUND);
}
function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}
function rejectUnknown(dto: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(dto)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function reqReason(dto: Record<string, unknown>): string {
  const value = dto.reason;
  if (typeof value !== 'string' || value.trim().length < 3
    || value.trim().length > 500) {
    throw bad('REASON_REQUIRED', 'سبب موثق مطلوب (3–500 حرف)',
      'A documented reason is required (3-500 chars)');
  }
  return value.trim();
}
function optBool(dto: Record<string, unknown>, key: string): boolean | undefined {
  if (!(key in dto) || dto[key] === undefined) return undefined;
  if (typeof dto[key] !== 'boolean') {
    throw bad('INVALID_BOOLEAN', `حقل ${key} يجب أن يكون منطقياً`, `${key} must be boolean`);
  }
  return dto[key] as boolean;
}
function optInt(
  dto: Record<string, unknown>, key: string, min: number, max: number,
): number | undefined {
  if (!(key in dto) || dto[key] === undefined) return undefined;
  const value = dto[key];
  if (!Number.isInteger(value) || (value as number) < min
    || (value as number) > max) {
    throw bad('INVALID_NUMBER',
      `حقل ${key} عدد صحيح بين ${min} و${max}`,
      `${key} must be an integer between ${min} and ${max}`);
  }
  return value as number;
}
function optText(
  dto: Record<string, unknown>, key: string, max: number,
): string | undefined {
  const value = dto[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim().length > max) {
    throw bad('INVALID_TEXT', `حقل ${key} غير صالح`, `${key} is invalid`);
  }
  return value.trim() || undefined;
}
function idempotencyOf(
  dto: Record<string, unknown>, header?: string,
): string | undefined {
  const raw = header ?? dto.idempotencyKey;
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(raw.trim())) {
    throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار غير صالح',
      'Invalid idempotency key');
  }
  return raw.trim();
}
function pageParams(query: Record<string, unknown>) {
  const page = Number(query.page ?? 1);
  const pageSize = Number(query.pageSize ?? 20);
  if (!Number.isInteger(page) || page < 1 || page > 100_000
    || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw bad('INVALID_PAGINATION', 'ترقيم الصفحات غير صالح', 'Invalid pagination');
  }
  return { page, pageSize };
}
function scopeFilter(value: unknown): 'all' | 'demo' | 'real' {
  if (value === undefined || value === '' || value === 'all') return 'all';
  if (value === 'demo' || value === 'real') return value;
  throw bad('INVALID_SCOPE_FILTER', 'نطاق الفلتر: all أو demo أو real فقط',
    'Scope filter must be all, demo, or real');
}
function statusFilter(value: unknown, allowed: string[], code: string) {
  if (value === undefined || value === '' || value === 'all') return undefined;
  const status = String(value);
  if (!allowed.includes(status)) {
    throw bad(code, `فلتر حالة غير صالح: ${allowed.join(' أو ')} فقط`,
      `Invalid status filter: ${allowed.join(' or ')} only`);
  }
  return status;
}

const ENTRY_LABELS: Record<string, { ar: string; en: string }> = {
  credit: { ar: 'شحن معتمد', en: 'Approved top-up' },
  debit: { ar: 'إنفاق ملتقط عند التسليم', en: 'Spend captured on delivery' },
  hold: { ar: 'حجز لطلب', en: 'Hold for an order' },
  release: { ar: 'تحرير حجز', en: 'Hold release' },
  reversal: { ar: 'عكس استرداد للمحفظة', en: 'Refund reversal to wallet' },
};
const TOPUP_LABELS: Record<string, { ar: string; en: string }> = {
  PENDING_RECEIPT: { ar: 'بانتظار رفع الإيصال', en: 'Awaiting receipt upload' },
  RECEIPT_SUBMITTED: { ar: 'إيصال مقدّم بانتظار المراجعة', en: 'Receipt submitted, awaiting review' },
  UNDER_REVIEW: { ar: 'قيد مراجعة الإدارة', en: 'Under admin review' },
  APPROVED: { ar: 'معتمد ومضاف للرصيد', en: 'Approved and credited' },
  REJECTED: { ar: 'مرفوض بسبب موثق', en: 'Rejected with a documented reason' },
  EXPIRED: { ar: 'منتهي المهلة بلا اعتماد', en: 'Expired without approval' },
};

export function presentWalletRules(rules: WalletRulesRow) {
  const isDemo = walletScopeIsDemo(rules.scope);
  return {
    id: rules.id,
    isEnabled: rules.isEnabled,
    scope: rules.scope,
    isDemo,
    minTopupYer: rules.minTopupYer,
    maxTopupYer: rules.maxTopupYer,
    maxBalanceYer: rules.maxBalanceYer,
    maxSpendPerOrderYer: rules.maxSpendPerOrderYer,
    topupDeadlineHours: rules.topupDeadlineHours,
    version: rules.version,
    updatedByUserId: rules.updatedByUserId,
    updatedReason: rules.updatedReason,
    updatedAt: rules.updatedAt.toISOString(),
    defaultsNoteAr: 'الحدود افتراضيات معلنة ليست أرقاماً تجارية مقررة؛ يقرّها شهاب قبل أي تفعيل حقيقي',
    defaultsNoteEn: 'Limits are declared defaults, not decided commercial figures; Shahab approves them before any real activation',
    disclaimerAr: !rules.isEnabled
      ? 'المحفظة النقدية معطّلة افتراضياً بنطاق تجريبي موسوم: لا شحن ولا دفع ولا مال حقيقي دون قرار شهاب وحسابات تحويل حقيقية'
      : isDemo
        ? 'محفظة تجريبية موسومة لحسابات تجريبية وحساب تحويل تجريبي فقط، ليست مالاً حقيقياً ولا تُسحب نقداً'
        : 'محفظة حقيقية مفعّلة بقرار المالك: شحن بتحويل يدوي واعتماد بشري، ولا سحب نقدي ولا تحويل بين عملاء',
    disclaimerEn: !rules.isEnabled
      ? 'Cash wallet disabled by default in labeled demo scope: no top-up, spending, or real money without Shahab decision and real transfer accounts'
      : isDemo
        ? 'Labeled demo wallet for demo accounts and a demo transfer account only; not real money, no cash-out'
        : 'Real wallet enabled by owner decision: manual-transfer top-up with human approval; no cash-out or customer transfers',
    cashoutAvailable: false,
    customerTransfersAvailable: false,
  };
}

const topupInclude = {
  receipts: { orderBy: { seq: 'asc' } },
  customer: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
} satisfies Prisma.WalletTopupRequestInclude;
type TopupRow = Prisma.WalletTopupRequestGetPayload<{
  include: typeof topupInclude;
}>;

@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(RECEIPT_STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly signing: PaymentSigningService,
  ) {}

  // ---------- عرض مشترك ----------

  private presentEntry(row: {
    id: string; customerId: string; entryType: string; amountYer: number;
    heldDeltaYer: number; isDemo: boolean; orderId: string | null;
    orderNumber: string | null; topupId: string | null;
    refundId: string | null; reason: string | null; createdAt: Date;
  }) {
    return {
      id: row.id,
      customerId: row.customerId,
      entryType: row.entryType,
      entryTypeLabelAr: ENTRY_LABELS[row.entryType]?.ar ?? row.entryType,
      entryTypeLabelEn: ENTRY_LABELS[row.entryType]?.en ?? row.entryType,
      amountYer: row.amountYer,
      heldDeltaYer: row.heldDeltaYer,
      isDemo: row.isDemo,
      scope: row.isDemo ? 'demo' : 'real',
      orderId: row.orderId,
      orderNumber: row.orderNumber,
      topupId: row.topupId,
      refundId: row.refundId,
      reason: row.reason,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private presentReceipt(
    row: TopupRow['receipts'][number],
    audience: 'customer' | 'admin',
  ) {
    const uploaded = ['uploaded', 'rejected', 'superseded'].includes(row.status);
    return {
      id: row.id, attemptNumber: row.attemptNumber, status: row.status,
      declaredAmountYer: row.declaredAmountYer,
      ...(row.senderName ? { senderName: row.senderName } : {}),
      ...(row.transferReference
        ? { transferReference: row.transferReference } : {}),
      ...(row.mimeType ? { mimeType: row.mimeType } : {}),
      ...(row.sizeBytes !== null ? { sizeBytes: row.sizeBytes } : {}),
      ...(uploaded
        ? {
            url: this.signing.walletViewUrl({
              receiptId: row.id, topupId: row.topupId,
              customerId: row.customerId, audience,
            }),
          }
        : {}),
      ...(row.uploadedAt ? { uploadedAt: row.uploadedAt.toISOString() } : {}),
      ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {}),
      createdAt: row.createdAt.toISOString(),
    };
  }

  private presentTopup(row: TopupRow, audience: 'customer' | 'admin') {
    const attemptsUsed = row.receipts.filter((r) =>
      ['uploaded', 'rejected', 'superseded'].includes(r.status)).length;
    return {
      id: row.id,
      ...(audience === 'admin'
        ? {
            customerId: row.customerId,
            customerName: row.customer.nameAr,
            customerPhoneMasked: maskPhone(row.customer.phone),
            customerIsDemo: row.customer.isDemo,
          }
        : {}),
      amountYer: row.amountYer,
      currency: row.currency,
      scope: row.scope,
      isDemo: row.isDemo,
      status: row.status,
      statusLabelAr: TOPUP_LABELS[row.status]?.ar ?? row.status,
      statusLabelEn: TOPUP_LABELS[row.status]?.en ?? row.status,
      declaredAmountYer: row.declaredAmountYer,
      amountMatches: row.declaredAmountYer === null
        ? null : row.declaredAmountYer === row.amountYer,
      ...(row.senderName ? { senderName: row.senderName } : {}),
      ...(row.transferReference
        ? { transferReference: row.transferReference } : {}),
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
        ...(row.snapshotIsDemo
          ? {
              warningAr: 'حساب تحويل تجريبي موسوم: لا تحوّل إليه مالاً حقيقياً أبداً',
              warningEn: 'Labeled demo transfer account: never send real money to it',
            }
          : {}),
      },
      currentReceiptId: row.currentReceiptId,
      receipts: row.receipts.map((r) => this.presentReceipt(r, audience)),
      attemptsUsed,
      maxAttempts: MAX_RECEIPT_ATTEMPTS,
      canSubmitReceipt:
        ['PENDING_RECEIPT', 'REJECTED'].includes(row.status)
        && attemptsUsed < MAX_RECEIPT_ATTEMPTS
        && row.expiresAt.getTime() > Date.now(),
      expiresAt: row.expiresAt.toISOString(),
      ...(row.submittedAt ? { submittedAt: row.submittedAt.toISOString() } : {}),
      ...(row.reviewStartedByUserId && audience === 'admin'
        ? { reviewStartedByUserId: row.reviewStartedByUserId } : {}),
      ...(row.reviewedAt ? { reviewedAt: row.reviewedAt.toISOString() } : {}),
      ...(row.approvalNote ? { approvalNote: row.approvalNote } : {}),
      ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      noteAr: 'رفع الإيصال لا يعني الشحن؛ الاعتماد مراجعة إدارة بشرية بمبلغ مطابق بالضبط، ولا تحويل بنكي آلي',
      noteEn: 'Uploading a receipt is not a top-up; approval is human admin review with an exactly matching amount, no automatic bank verification',
    };
  }

  private async notifyWallet(
    tx: Tx,
    input: {
      topupId: string;
      customerId: string;
      type: string;
      titleAr: string;
      titleEn: string;
      dedupeSuffix: string;
      now: Date;
      includeAdmins?: boolean;
    },
  ): Promise<void> {
    const recipients = new Map<string, string>([
      [input.customerId, 'customer'],
    ]);
    if (input.includeAdmins) {
      const admins = await tx.user.findMany({
        where: { role: 'admin' }, select: { id: true },
      });
      for (const admin of admins) recipients.set(admin.id, 'admin');
    }
    await tx.outboxEvent.createMany({
      data: [...recipients.entries()].map(([userId, role]) => {
        const dedupeKey =
          `outbox:wallet:${input.topupId}:${userId}:${input.dedupeSuffix}`;
        return {
          id: randomUUID(),
          aggregateType: 'wallet_topup',
          aggregateId: input.topupId,
          eventType: input.type,
          recipientUserId: userId,
          recipientRole: role,
          dedupeKey,
          payload: {
            id: randomUUID(), userId, role, type: input.type,
            titleAr: input.titleAr, titleEn: input.titleEn,
            channel: 'in_app', fcmStatus: 'not_configured',
            dedupeKey, createdAt: input.now.toISOString(),
          },
          status: 'pending', attempts: 0,
          availableAt: input.now, createdAt: input.now, updatedAt: input.now,
        };
      }),
      skipDuplicates: true,
    });
  }

  private async processOutboxInline(): Promise<void> {
    // معالجة Outbox الفورية تتم عبر عامل الإشعارات القائم؛ هنا
    // لا نكرر منطقها، والأحداث محفوظة معاملتياً بلا فقدان.
  }

  // ---------- عميل ----------

  async customerWallet(user: AuthPrincipal) {
    return this.prisma.$transaction(async (tx) => {
      const rules = await ensureWalletRules(tx);
      const balances = await walletBalances(tx, user.userId);
      const isDemo = walletScopeIsDemo(rules.scope);
      const applies = rules.isEnabled
        && walletScopeApplies(rules.scope, user.isDemo);
      const accounts = applies
        ? await tx.manualTransferAccount.findMany({
            where: { isActive: true, isDemo },
            orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
          })
        : [];
      const entries = await tx.walletLedgerEntry.findMany({
        where: { customerId: user.userId },
        orderBy: { seq: 'desc' }, take: 20,
      });
      const topups = await tx.walletTopupRequest.findMany({
        where: { customerId: user.userId },
        include: topupInclude, orderBy: { seq: 'desc' }, take: 10,
      });
      return {
        rules: presentWalletRules(rules),
        appliesToYou: applies,
        balances: {
          demo: balances.demo,
          real: balances.real,
          availableYer: isDemo
            ? balances.demo.availableYer : balances.real.availableYer,
          heldYer: isDemo ? balances.demo.heldYer : balances.real.heldYer,
          currency: 'YER' as const,
        },
        transferAccounts: accounts.map((a) => ({
          id: a.id, code: a.code,
          providerNameAr: a.providerNameAr, providerNameEn: a.providerNameEn,
          accountHolderName: a.accountHolderName,
          accountNumberDisplay: a.accountNumberDisplay,
          instructionsAr: a.instructionsAr, instructionsEn: a.instructionsEn,
          isDemo: a.isDemo,
          ...(a.isDemo
            ? {
                warningAr: 'حساب تحويل تجريبي موسوم: لا تحوّل إليه مالاً حقيقياً أبداً',
                warningEn: 'Labeled demo transfer account: never send real money to it',
              }
            : {}),
        })),
        topupAvailable: applies && accounts.length > 0,
        topupUnavailableReasonAr: !rules.isEnabled
          ? 'المحفظة معطّلة حالياً بقرار الإدارة؛ لا شحن ولا دفع منها'
          : !walletScopeApplies(rules.scope, user.isDemo)
            ? (isDemo
              ? 'المحفظة في نطاق تجريبي موسوم لحسابات تجريبية فقط'
              : 'المحفظة في نطاق حقيقي لحسابات غير تجريبية فقط')
            : accounts.length === 0
              ? (isDemo
                ? 'لا حساب تحويل تجريبي نشط للشحن حالياً'
                : 'لا حساب تحويل حقيقي نشط: الشحن الحقيقي مستحيل حتى يضيف شهاب حسابه الحقيقي صراحة')
              : null,
        entries: entries.map((e) => this.presentEntry(e)),
        topups: topups.map((t) => this.presentTopup(t, 'customer')),
        cashoutAvailable: false,
        customerTransfersAvailable: false,
        noteAr: 'لا سحب نقدي ولا تحويل بين عملاء في هذه الدفعة؛ قرار مالك وقانوني قبل أي منهما',
        noteEn: 'No cash-out or customer-to-customer transfers in this batch; an owner/legal decision precedes either',
      };
    }, TX_OPTIONS);
  }

  async customerEntries(user: AuthPrincipal, query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const entryType = statusFilter(query.entryType, ENTRY_TYPES, 'INVALID_ENTRY_TYPE');
    const where: Prisma.WalletLedgerEntryWhereInput = {
      customerId: user.userId,
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
      ...(entryType ? { entryType } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.walletLedgerEntry.findMany({
        where, orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.walletLedgerEntry.count({ where }),
    ]);
    return {
      entries: rows.map((e) => this.presentEntry(e)),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async createTopup(
    user: AuthPrincipal, input: unknown, headerKey?: string,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['amountYer', 'transferAccountId', 'idempotencyKey']);
    const amountYer = optInt(dto, 'amountYer', 1, 1_000_000_000);
    if (amountYer === undefined) {
      throw bad('WALLET_TOPUP_AMOUNT_REQUIRED', 'مبلغ الشحن مطلوب بالريال',
        'Top-up amount in YER is required');
    }
    const transferAccountId = optText(dto, 'transferAccountId', 100);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const rules = await lockWalletRulesShare(tx);
      if (key) {
        const existing = await tx.walletTopupRequest.findUnique({
          where: {
            customerId_createIdempotencyKey: {
              customerId: user.userId, createIdempotencyKey: key,
            },
          },
          include: topupInclude,
        });
        if (existing) {
          if (existing.amountYer !== amountYer
            || (transferAccountId
              && existing.transferAccountId !== transferAccountId)) {
            throw conflict('IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لطلب شحن مختلف',
              'Idempotency-Key was already used for a different top-up');
          }
          return existing;
        }
      }
      if (!rules.isEnabled) {
        throw conflict('WALLET_DISABLED',
          'المحفظة النقدية معطّلة حالياً ولا يمكن الشحن إليها',
          'The cash wallet is currently disabled; top-up is unavailable');
      }
      if (!walletScopeApplies(rules.scope, user.isDemo)) {
        throw conflict('WALLET_SCOPE_MISMATCH',
          rules.scope === 'demo'
            ? 'المحفظة في نطاق تجريبي موسوم لحسابات تجريبية فقط، لا مال حقيقي فيها'
            : 'المحفظة في نطاق حقيقي لحسابات غير تجريبية فقط',
          rules.scope === 'demo'
            ? 'The wallet is in labeled demo scope for demo accounts only'
            : 'The wallet is in real scope for non-demo accounts only');
      }
      if (amountYer < rules.minTopupYer || amountYer > rules.maxTopupYer) {
        throw bad('WALLET_TOPUP_LIMIT',
          `مبلغ الشحن بين ${rules.minTopupYer} و${rules.maxTopupYer} ريال (افتراضيات معلنة)`,
          `Top-up amount must be between ${rules.minTopupYer} and ${rules.maxTopupYer} YER (declared defaults)`);
      }
      await lockWalletAccount(tx, user.userId);
      const balances = await walletBalances(tx, user.userId);
      const balance = walletScopeIsDemo(rules.scope)
        ? balances.demo : balances.real;
      if (balance.totalYer + amountYer > rules.maxBalanceYer) {
        throw conflict('WALLET_BALANCE_LIMIT',
          `رصيدك الحالي ${balance.totalYer} ريال والشحن يتجاوز حد الرصيد ${rules.maxBalanceYer} ريال (افتراضي معلن)`,
          `Current balance ${balance.totalYer} YER plus this top-up exceeds the ${rules.maxBalanceYer} YER balance limit (declared default)`);
      }
      const isDemo = walletScopeIsDemo(rules.scope);
      const account = transferAccountId
        ? await tx.manualTransferAccount.findFirst({
            where: { id: transferAccountId, isActive: true, isDemo },
          })
        : await tx.manualTransferAccount.findFirst({
            where: { isActive: true, isDemo },
            orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
          });
      if (!account) {
        throw conflict('TRANSFER_ACCOUNT_UNAVAILABLE',
          isDemo
            ? 'لا حساب تحويل تجريبي نشط للشحن حالياً'
            : 'لا حساب تحويل حقيقي نشط: الشحن الحقيقي مستحيل حتى يضيف شهاب حسابه الحقيقي صراحة، ولا حسابات وهمية',
          isDemo
            ? 'No active demo transfer account for top-up'
            : 'No active real transfer account: real top-up is impossible until Shahab adds his real account explicitly; no fake accounts');
      }
      const created = await tx.walletTopupRequest.create({
        data: {
          id: `wtop-${randomUUID()}`,
          customerId: user.userId,
          amountYer, currency: 'YER',
          scope: rules.scope, isDemo,
          status: 'PENDING_RECEIPT',
          transferAccountId: account.id,
          snapshotAccountCode: account.code,
          snapshotProviderNameAr: account.providerNameAr,
          snapshotProviderNameEn: account.providerNameEn,
          snapshotAccountHolderName: account.accountHolderName,
          snapshotAccountNumberDisplay: account.accountNumberDisplay,
          snapshotInstructionsAr: account.instructionsAr,
          snapshotInstructionsEn: account.instructionsEn,
          snapshotIsDemo: account.isDemo,
          expiresAt: new Date(
            now.getTime() + rules.topupDeadlineHours * 3600_000),
          createIdempotencyKey: key ?? null,
          createdAt: now, updatedAt: now,
        },
        include: topupInclude,
      });
      await auditWallet(tx, {
        entityType: 'wallet_topup', entityId: created.id,
        action: 'wallet_topup_created',
        actorUserId: user.userId, actorRole: user.role,
        metadata: { amountYer, scope: rules.scope, accountCode: account.code },
        now,
      });
      return created;
    }, TX_OPTIONS);
    return this.presentTopup(saved, 'customer');
  }

  async customerTopups(user: AuthPrincipal, query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const status = statusFilter(query.status, TOPUP_STATUSES, 'INVALID_TOPUP_STATUS');
    const where: Prisma.WalletTopupRequestWhereInput = {
      customerId: user.userId, ...(status ? { status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.walletTopupRequest.findMany({
        where, include: topupInclude, orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.walletTopupRequest.count({ where }),
    ]);
    return {
      topups: rows.map((t) => this.presentTopup(t, 'customer')),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async customerTopup(user: AuthPrincipal, id: string) {
    const row = await this.prisma.walletTopupRequest.findFirst({
      where: { id, customerId: user.userId }, include: topupInclude,
    });
    if (!row) {
      throw notFound('WALLET_TOPUP_NOT_FOUND', 'طلب الشحن غير موجود',
        'Wallet top-up not found');
    }
    return this.presentTopup(row, 'customer');
  }

  // ---------- إيصال الشحن ----------

  private async lockTopup(tx: Tx, id: string) {
    const rows = await tx.$queryRaw<{
      id: string; customer_id: string; status: string; amount_yer: number;
      expires_at: Date; snapshot_account_code: string;
    }[]>`SELECT "id", "customer_id", "status", "amount_yer", "expires_at",
        "snapshot_account_code"
      FROM "wallet_topup_requests" WHERE "id" = ${id} FOR UPDATE`;
    return rows[0] ?? null;
  }

  async createReceiptIntent(
    user: AuthPrincipal, topupId: string, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, [
      'declaredSizeBytes', 'declaredMimeType', 'declaredAmountYer',
      'senderName', 'transferReference',
    ]);
    const declaredSizeBytes = dto.declaredSizeBytes;
    const declaredMimeType = dto.declaredMimeType;
    const declaredAmountYer = dto.declaredAmountYer;
    if (!Number.isInteger(declaredSizeBytes)
      || (declaredSizeBytes as number) < 1
      || (declaredSizeBytes as number) > MAX_IMAGE_BYTES) {
      throw bad('RECEIPT_TOO_LARGE',
        `حجم الإيصال يجب أن يكون بين 1 و${MAX_IMAGE_BYTES} بايت`,
        `Receipt size must be between 1 and ${MAX_IMAGE_BYTES} bytes`,
        HttpStatus.PAYLOAD_TOO_LARGE);
    }
    if (typeof declaredMimeType !== 'string'
      || !(ALLOWED_IMAGE_MIME as readonly string[]).includes(declaredMimeType)) {
      throw bad('UNSUPPORTED_RECEIPT_TYPE',
        'نوع الإيصال غير مدعوم؛ المسموح JPEG وPNG وWebP فقط',
        'Unsupported receipt type; only JPEG, PNG and WebP are allowed');
    }
    if (!Number.isInteger(declaredAmountYer)
      || (declaredAmountYer as number) <= 0) {
      throw bad('INVALID_DECLARED_AMOUNT',
        'المبلغ المحوَّل المعلن يجب أن يكون عدداً صحيحاً موجباً بالريال',
        'Declared transferred amount must be a positive integer in YER');
    }
    const senderName = optText(dto, 'senderName', 120);
    const transferReference = optText(dto, 'transferReference', 80);
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      const topup = await this.lockTopup(tx, topupId);
      if (!topup || topup.customer_id !== user.userId) {
        throw notFound('WALLET_TOPUP_NOT_FOUND', 'طلب الشحن غير موجود',
          'Wallet top-up not found');
      }
      if (!['PENDING_RECEIPT', 'REJECTED'].includes(topup.status)) {
        throw conflict('RECEIPT_SUBMISSION_NOT_ALLOWED',
          'لا يُقدَّم إيصال في حالة طلب الشحن الحالية',
          'Receipt cannot be submitted in the current top-up status');
      }
      if (topup.expires_at.getTime() <= now.getTime()) {
        throw conflict('WALLET_TOPUP_EXPIRED', 'انتهت مهلة طلب الشحن هذا',
          'This top-up deadline has expired');
      }
      await tx.walletTopupReceipt.updateMany({
        where: { topupId, status: 'pending_upload', expiresAt: { lt: now } },
        data: { status: 'expired_intent', updatedAt: now },
      });
      const submitted = await tx.walletTopupReceipt.count({
        where: {
          topupId,
          status: { in: ['uploaded', 'rejected', 'superseded'] },
        },
      });
      if (submitted >= MAX_RECEIPT_ATTEMPTS) {
        throw conflict('RECEIPT_ATTEMPTS_EXHAUSTED',
          `بلغت الحد الأقصى ${MAX_RECEIPT_ATTEMPTS} محاولات إيصال، تواصل مع الإدارة`,
          `Maximum ${MAX_RECEIPT_ATTEMPTS} receipt attempts reached; contact admin`);
      }
      const pending = await tx.walletTopupReceipt.count({
        where: { topupId, status: 'pending_upload' },
      });
      if (pending >= MAX_PENDING_INTENTS) {
        throw conflict('TOO_MANY_PENDING_RECEIPTS',
          'لديك روابط رفع إيصال معلقة كثيرة، أكمل واحداً أو انتظر انتهاءها',
          'Too many pending receipt upload links');
      }
      const last = await tx.walletTopupReceipt.findFirst({
        where: { topupId }, orderBy: { attemptNumber: 'desc' },
        select: { attemptNumber: true },
      });
      const receiptId = `wrcpt-${randomUUID()}`;
      const { token, expiresAt } = this.signing.signWalletUpload({
        receiptId, topupId, customerId: user.userId,
        declaredSizeBytes: declaredSizeBytes as number,
        declaredMimeType,
      });
      const receipt = await tx.walletTopupReceipt.create({
        data: {
          id: receiptId, topupId, customerId: user.userId,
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
      await auditWallet(tx, {
        entityType: 'wallet_topup', entityId: topupId,
        action: 'wallet_receipt_upload_intent',
        actorUserId: user.userId, actorRole: user.role,
        metadata: {
          receiptId, attemptNumber: receipt.attemptNumber,
          declaredAmountYer,
        },
        now,
      });
      return { receipt, token, expiresAt };
    }, TX_OPTIONS);
    return {
      receipt: this.presentReceipt(
        created.receipt as TopupRow['receipts'][number], 'customer'),
      uploadUrl: `/wallet-topup-receipts/upload/${created.token}`,
      uploadToken: created.token,
      expiresAt: created.expiresAt.toISOString(),
      maxBytes: MAX_IMAGE_BYTES,
      allowedMimeTypes: [...ALLOWED_IMAGE_MIME],
      policyAr: `إعادة التقديم بعد الرفض مسموحة حتى ${MAX_RECEIPT_ATTEMPTS} محاولات مقدَّمة، وكل محاولة ملف جديد غير مكرر؛ رفع الإيصال لا يعني اعتماد الشحن.`,
      policyEn: `Resubmission after rejection is allowed up to ${MAX_RECEIPT_ATTEMPTS} submitted attempts, each a new non-duplicate file; uploading a receipt does not mean the top-up is approved.`,
    };
  }

  async completeReceiptUpload(
    token: string, buffer: Buffer, claimedContentType?: string,
  ) {
    const payload = this.signing.verifyWalletUpload(token);
    const receipt = await this.prisma.walletTopupReceipt.findUnique({
      where: { id: payload.receiptId },
    });
    if (!receipt || receipt.topupId !== payload.topupId
      || receipt.customerId !== payload.customerId) {
      throw notFound('RECEIPT_NOT_FOUND', 'الإيصال غير موجود',
        'Receipt not found');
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
    if (claimedContentType
      && claimedContentType !== 'application/octet-stream'
      && claimedContentType.split(';')[0].trim() !== payload.declaredMimeType) {
      throw bad('RECEIPT_MIME_MISMATCH',
        'نوع الإيصال المعلن لا يطابق محتواه',
        'Declared receipt type does not match its content');
    }
    const originalSha256 = createHash('sha256').update(buffer).digest('hex');
    const duplicate = await this.prisma.walletTopupReceipt.findFirst({
      where: { originalSha256, id: { not: receipt.id } },
      select: { id: true },
    }) ?? await this.prisma.paymentReceipt.findFirst({
      where: { originalSha256 }, select: { id: true },
    });
    const actor = { userId: payload.customerId, role: 'customer' };
    if (duplicate) {
      await this.markScanRejected(receipt.id, payload.topupId, actor,
        'إيصال مكرر ببصمة ملف مستخدمة من قبل');
      throw conflict('DUPLICATE_RECEIPT',
        'هذا الإيصال مستخدم من قبل ولا يمكن تقديمه لشحن أو طلب آخر',
        'This receipt file was already used and cannot be submitted for another top-up or order');
    }
    const quarantineKey = `quarantine/${randomUUID()}.bin`;
    await this.storage.put(quarantineKey, buffer);
    let processed;
    try {
      processed = await processProductImage(buffer, payload.declaredMimeType);
    } catch (error) {
      await this.storage.delete(quarantineKey).catch(() => undefined);
      await this.markScanRejected(receipt.id, payload.topupId, actor,
        'رُفض محتوى الإيصال عند الفحص');
      throw error;
    }
    const storageKey = `receipts/${randomUUID()}.${processed.extension}`;
    const now = new Date();
    try {
      await this.storage.put(storageKey, processed.original);
      await this.storage.delete(quarantineKey);
      const saved = await this.prisma.$transaction(async (tx) => {
        const topup = await this.lockTopup(tx, payload.topupId);
        if (!topup || topup.customer_id !== payload.customerId) {
          throw notFound('WALLET_TOPUP_NOT_FOUND', 'طلب الشحن غير موجود',
            'Wallet top-up not found');
        }
        const locked = await tx.$queryRaw<{ status: string }[]>`
          SELECT "status" FROM "wallet_topup_receipts"
          WHERE "id" = ${receipt.id} FOR UPDATE`;
        if (locked.length === 0 || locked[0].status !== 'pending_upload') {
          throw conflict('RECEIPT_ALREADY_SUBMITTED',
            'هذا الإيصال قُدِّم من قبل', 'This receipt was already submitted');
        }
        if (!['PENDING_RECEIPT', 'REJECTED'].includes(topup.status)) {
          throw conflict('RECEIPT_SUBMISSION_NOT_ALLOWED',
            'قُدِّم إيصال آخر لطلب الشحن وهو قيد المعالجة',
            'Another receipt for this top-up is already being processed');
        }
        if (topup.expires_at.getTime() <= now.getTime()) {
          throw conflict('WALLET_TOPUP_EXPIRED',
            'انتهت مهلة طلب الشحن قبل تقديم الإيصال',
            'Top-up deadline expired before receipt submission');
        }
        if (receipt.transferReference) {
          const sameWallet = await tx.walletTopupReceipt.findFirst({
            where: {
              transferReference: receipt.transferReference,
              status: { in: ['uploaded', 'rejected', 'superseded'] },
              topupId: { not: payload.topupId },
              topup: { snapshotAccountCode: topup.snapshot_account_code },
            },
            select: { id: true },
          });
          const sameOrder = sameWallet ? null
            : await tx.paymentReceipt.findFirst({
                where: {
                  transferReference: receipt.transferReference,
                  status: { in: ['uploaded', 'rejected', 'superseded'] },
                  payment: {
                    snapshotAccountCode: topup.snapshot_account_code,
                  },
                },
                select: { id: true },
              });
          if (sameWallet || sameOrder) {
            throw conflict('DUPLICATE_TRANSFER_REFERENCE',
              'مرجع التحويل هذا مستخدم لشحن أو طلب آخر',
              'This transfer reference was already used for another top-up or order');
          }
        }
        const updatedReceipt = await tx.walletTopupReceipt.update({
          where: { id: receipt.id },
          data: {
            status: 'uploaded', storageKey, mimeType: processed.mimeType,
            sizeBytes: processed.original.length,
            width: processed.width, height: processed.height,
            originalSha256, sha256: processed.sha256,
            uploadedAt: now, updatedAt: now,
          },
        });
        await tx.walletTopupRequest.update({
          where: { id: payload.topupId },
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
        await auditWallet(tx, {
          entityType: 'wallet_topup', entityId: payload.topupId,
          action: 'wallet_receipt_submitted',
          actorUserId: actor.userId, actorRole: actor.role,
          metadata: {
            receiptId: receipt.id,
            attemptNumber: receipt.attemptNumber,
            declaredAmountYer: receipt.declaredAmountYer,
            amountMatches: receipt.declaredAmountYer === topup.amount_yer,
          },
          now,
        });
        await this.notifyWallet(tx, {
          topupId: payload.topupId, customerId: payload.customerId,
          type: 'wallet_topup_receipt_submitted',
          titleAr: 'قُدِّم إيصال شحن محفظة بانتظار مراجعة الإدارة',
          titleEn: 'A wallet top-up receipt was submitted for admin review',
          dedupeSuffix: receipt.id, now, includeAdmins: true,
        });
        return updatedReceipt;
      }, TX_OPTIONS);
      const topup = await this.prisma.walletTopupRequest.findUniqueOrThrow({
        where: { id: payload.topupId }, include: topupInclude,
      });
      return {
        receipt: this.presentReceipt(
          saved as TopupRow['receipts'][number], 'customer'),
        topup: this.presentTopup(topup, 'customer'),
      };
    } catch (error) {
      await Promise.allSettled([
        this.storage.delete(storageKey),
        this.storage.delete(quarantineKey),
      ]);
      if (error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002') {
        await this.markScanRejected(receipt.id, payload.topupId, actor,
          'إيصال مكرر ببصمة ملف مستخدمة من قبل').catch(() => undefined);
        throw conflict('DUPLICATE_RECEIPT',
          'هذا الإيصال مستخدم من قبل ولا يمكن تقديمه مرة ثانية',
          'This receipt file was already used');
      }
      throw error;
    }
  }

  private async markScanRejected(
    receiptId: string,
    topupId: string,
    actor: { userId: string; role: string },
    reason: string,
  ): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.walletTopupReceipt.updateMany({
        where: { id: receiptId, status: 'pending_upload' },
        data: { status: 'scan_rejected', updatedAt: now },
      });
      if (updated.count !== 1) return;
      await auditWallet(tx, {
        entityType: 'wallet_topup', entityId: topupId,
        action: 'wallet_receipt_scan_rejected',
        actorUserId: actor.userId, actorRole: actor.role, reason,
        metadata: { receiptId }, now,
      });
    }, TX_OPTIONS);
  }

  async getReceiptContent(receiptId: string, token: string) {
    const payload = this.signing.verifyWalletView(token);
    if (payload.receiptId !== receiptId) {
      throw bad('INVALID_RECEIPT_TOKEN', 'رابط الإيصال غير صالح',
        'Receipt link is invalid', HttpStatus.FORBIDDEN);
    }
    const row = await this.prisma.walletTopupReceipt.findUnique({
      where: { id: receiptId },
    });
    if (!row || row.topupId !== payload.topupId
      || row.customerId !== payload.customerId
      || !['uploaded', 'rejected', 'superseded'].includes(row.status)
      || !row.storageKey || !row.mimeType) {
      throw notFound('RECEIPT_NOT_FOUND', 'الإيصال غير موجود',
        'Receipt not found');
    }
    let buffer: Buffer;
    try {
      buffer = await this.storage.get(row.storageKey);
    } catch {
      throw notFound('RECEIPT_NOT_FOUND', 'الإيصال غير موجود',
        'Receipt not found');
    }
    return { buffer, mimeType: row.mimeType };
  }

  // ---------- إدارة ----------

  async adminRules() {
    const rules = await this.prisma.$transaction(
      (tx) => ensureWalletRules(tx), TX_OPTIONS);
    return presentWalletRules(rules);
  }

  async updateRules(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, [
      'isEnabled', 'scope', 'minTopupYer', 'maxTopupYer', 'maxBalanceYer',
      'maxSpendPerOrderYer', 'topupDeadlineHours',
      'version', 'reason', 'confirmRealActivation',
    ]);
    const reason = reqReason(dto);
    const version = optInt(dto, 'version', 0, 1_000_000_000);
    if (version === undefined) {
      throw bad('VERSION_REQUIRED',
        'إصدار القواعد مطلوب لمنع الكتابة فوق تعديل متزامن',
        'Rules version is required');
    }
    const scope = dto.scope === undefined ? undefined : String(dto.scope);
    if (scope !== undefined && scope !== 'demo' && scope !== 'real') {
      throw bad('INVALID_WALLET_SCOPE', 'النطاق: demo أو real',
        'Scope must be demo or real');
    }
    const patch = {
      isEnabled: optBool(dto, 'isEnabled'),
      scope,
      minTopupYer: optInt(dto, 'minTopupYer', 1, 1_000_000_000),
      maxTopupYer: optInt(dto, 'maxTopupYer', 1, 1_000_000_000),
      maxBalanceYer: optInt(dto, 'maxBalanceYer', 1, 1_000_000_000),
      maxSpendPerOrderYer: optInt(dto, 'maxSpendPerOrderYer', 1, 1_000_000_000),
      topupDeadlineHours: optInt(dto, 'topupDeadlineHours', 1, 720),
    };
    const confirmReal = optBool(dto, 'confirmRealActivation') === true;
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "wallet_rules" ("id") VALUES (${WALLET_RULES_ID})
        ON CONFLICT ("id") DO NOTHING`;
      await tx.$queryRaw`
        SELECT "id" FROM "wallet_rules"
        WHERE "id" = ${WALLET_RULES_ID} FOR UPDATE`;
      const current = await tx.walletRules.findUniqueOrThrow({
        where: { id: WALLET_RULES_ID },
      }) as WalletRulesRow;
      if (current.version !== version) {
        throw conflict('WALLET_RULES_CHANGED',
          'تغيّرت قواعد المحفظة أثناء التعديل؛ حدّث الصفحة وأعد المحاولة',
          'Wallet rules changed concurrently; refresh and retry');
      }
      const next = {
        isEnabled: patch.isEnabled ?? current.isEnabled,
        scope: patch.scope ?? current.scope,
        minTopupYer: patch.minTopupYer ?? current.minTopupYer,
        maxTopupYer: patch.maxTopupYer ?? current.maxTopupYer,
        maxBalanceYer: patch.maxBalanceYer ?? current.maxBalanceYer,
        maxSpendPerOrderYer:
          patch.maxSpendPerOrderYer ?? current.maxSpendPerOrderYer,
        topupDeadlineHours:
          patch.topupDeadlineHours ?? current.topupDeadlineHours,
      };
      if (next.maxTopupYer < next.minTopupYer
        || next.maxBalanceYer < next.maxTopupYer) {
        throw bad('WALLET_LIMITS_INVALID',
          'الحدود غير متسقة: حد الشحن الأقصى لا يقل عن الأدنى، وحد الرصيد لا يقل عن حد الشحن الأقصى',
          'Inconsistent limits: max top-up must be at least min top-up, and max balance at least max top-up');
      }
      const activatingReal = next.isEnabled && next.scope === 'real'
        && !(current.isEnabled && current.scope === 'real');
      const changingRealValues = current.isEnabled && current.scope === 'real'
        && JSON.stringify(next) !== JSON.stringify({
          isEnabled: current.isEnabled, scope: current.scope,
          minTopupYer: current.minTopupYer,
          maxTopupYer: current.maxTopupYer,
          maxBalanceYer: current.maxBalanceYer,
          maxSpendPerOrderYer: current.maxSpendPerOrderYer,
          topupDeadlineHours: current.topupDeadlineHours,
        });
      if (activatingReal || changingRealValues) {
        if (actor.adminRole !== 'owner') {
          throw forbidden('WALLET_REAL_OWNER_ONLY',
            'تفعيل المحفظة الحقيقية أو تغيير قيمها المفعّلة للمالك وحده بقراره الصريح',
            'Real wallet activation or changing its enabled values is owner-only by explicit decision');
        }
        if (!confirmReal) {
          throw bad('WALLET_REAL_CONFIRMATION_REQUIRED',
            'تأكيد صريح confirmRealActivation=true مطلوب لتفعيل مال حقيقي في المحفظة',
            'Explicit confirmRealActivation=true is required to enable real wallet money');
        }
      }
      const updated = await tx.walletRules.update({
        where: { id: WALLET_RULES_ID },
        data: {
          ...next,
          version: { increment: 1 },
          updatedByUserId: actor.userId,
          updatedReason: reason,
          updatedAt: now,
        },
      }) as WalletRulesRow;
      await auditWallet(tx, {
        entityType: 'wallet_rules', entityId: WALLET_RULES_ID,
        action: activatingReal
          ? 'wallet_rules_real_activated' : 'wallet_rules_updated',
        actorUserId: actor.userId, actorRole: actor.role, reason,
        before: {
          isEnabled: current.isEnabled, scope: current.scope,
          minTopupYer: current.minTopupYer,
          maxTopupYer: current.maxTopupYer,
          maxBalanceYer: current.maxBalanceYer,
          maxSpendPerOrderYer: current.maxSpendPerOrderYer,
          version: current.version,
        },
        after: { ...next, version: updated.version },
        now,
      });
      return updated;
    }, TX_OPTIONS);
    return presentWalletRules(saved);
  }

  async adminReport(query: Record<string, unknown>) {
    const scope = scopeFilter(query.scope);
    const isDemoWhere = scope === 'all' ? {} : { isDemo: scope === 'demo' };
    const [rules, entries, topups] = await Promise.all([
      this.prisma.$transaction((tx) => ensureWalletRules(tx), TX_OPTIONS),
      this.prisma.walletLedgerEntry.findMany({ where: isDemoWhere }),
      this.prisma.walletTopupRequest.findMany({ where: isDemoWhere }),
    ]);
    const summarize = (isDemo: boolean) => {
      const rows = entries.filter((e) => e.isDemo === isDemo);
      const sumType = (type: string) => rows
        .filter((e) => e.entryType === type)
        .reduce((a, e) => a + e.amountYer, 0);
      const availableYer = rows.reduce((a, e) => a + e.amountYer, 0);
      const heldYer = rows.reduce((a, e) => a + e.heldDeltaYer, 0);
      const topupRows = topups.filter((t) => t.isDemo === isDemo);
      return {
        isDemo,
        scope: isDemo ? 'demo' : 'real',
        customers: new Set(rows.map((e) => e.customerId)).size,
        entries: rows.length,
        availableYer,
        heldYer,
        totalYer: availableYer + heldYer,
        creditedYer: sumType('credit'),
        capturedYer: -sumType('debit'),
        refundedToWalletYer: sumType('reversal'),
        topupsByStatus: Object.fromEntries(TOPUP_STATUSES.map((status) => [
          status, topupRows.filter((t) => t.status === status).length,
        ])),
        topupsApprovedYer: topupRows
          .filter((t) => t.status === 'APPROVED')
          .reduce((a, t) => a + t.amountYer, 0),
        reconciliation: {
          // مجموع الالتزام = شحن معتمد − ملتقط + معاد باسترداد.
          liabilityMatchesLedger:
            availableYer + heldYer
            === sumType('credit') + sumType('debit') + sumType('reversal'),
          approvedTopupsMatchCredits:
            topupRows.filter((t) => t.status === 'APPROVED')
              .reduce((a, t) => a + t.amountYer, 0) === sumType('credit'),
          noNegativeAvailableOrHeld: availableYer >= 0 && heldYer >= 0,
        },
      };
    };
    return {
      rules: presentWalletRules(rules),
      demo: summarize(true),
      real: summarize(false),
      currency: 'YER' as const,
      noteAr: 'التجريبي والحقيقي مفصولان تماماً؛ التجريبي موسوم بلا قيمة حقيقية، ولا سحب نقدي ولا تحويل بين عملاء',
      noteEn: 'Demo and real are fully separated; demo is labeled with no real value, and there is no cash-out or customer transfers',
    };
  }

  async adminAccounts(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const search = typeof query.search === 'string'
      ? query.search.trim() : '';
    const grouped = await this.prisma.walletLedgerEntry.groupBy({
      by: ['customerId', 'isDemo'],
      where: scope === 'all' ? {} : { isDemo: scope === 'demo' },
      _sum: { amountYer: true, heldDeltaYer: true },
      _count: { _all: true },
    });
    const customerIds = [...new Set(grouped.map((g) => g.customerId))];
    const users = customerIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, nameAr: true, phone: true, isDemo: true },
        })
      : [];
    const userById = new Map(users.map((u) => [u.id, u]));
    let accounts = customerIds.map((customerId) => {
      const demo = grouped.find(
        (g) => g.customerId === customerId && g.isDemo);
      const real = grouped.find(
        (g) => g.customerId === customerId && !g.isDemo);
      const balanceOf = (row: typeof demo) => ({
        availableYer: row?._sum.amountYer ?? 0,
        heldYer: row?._sum.heldDeltaYer ?? 0,
        totalYer: (row?._sum.amountYer ?? 0) + (row?._sum.heldDeltaYer ?? 0),
        entries: row?._count._all ?? 0,
      });
      const user = userById.get(customerId);
      return {
        customerId,
        customerName: user?.nameAr ?? null,
        customerPhoneMasked: user ? maskPhone(user.phone) : null,
        customerIsDemo: user?.isDemo ?? null,
        demo: balanceOf(demo),
        real: balanceOf(real),
      };
    });
    if (search) {
      accounts = accounts.filter((a) =>
        a.customerId.includes(search)
        || (a.customerName ?? '').includes(search));
    }
    accounts.sort((a, b) =>
      (b.demo.totalYer + b.real.totalYer)
      - (a.demo.totalYer + a.real.totalYer));
    const total = accounts.length;
    return {
      accounts: accounts.slice((page - 1) * pageSize, page * pageSize),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async adminAccount(customerId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: customerId },
      select: { id: true, nameAr: true, phone: true, isDemo: true, role: true },
    });
    if (!user || user.role !== 'customer') {
      throw notFound('WALLET_ACCOUNT_NOT_FOUND', 'حساب المحفظة غير موجود',
        'Wallet account not found');
    }
    return this.prisma.$transaction(async (tx) => {
      const balances = await walletBalances(tx, customerId);
      const entries = await tx.walletLedgerEntry.findMany({
        where: { customerId }, orderBy: { seq: 'desc' }, take: 50,
      });
      const topups = await tx.walletTopupRequest.findMany({
        where: { customerId }, include: topupInclude,
        orderBy: { seq: 'desc' }, take: 20,
      });
      return {
        customerId,
        customerName: user.nameAr,
        customerPhoneMasked: maskPhone(user.phone),
        customerIsDemo: user.isDemo,
        balances: { demo: balances.demo, real: balances.real },
        entries: entries.map((e) => this.presentEntry(e)),
        topups: topups.map((t) => this.presentTopup(t, 'admin')),
      };
    }, TX_OPTIONS);
  }

  async adminEntries(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const entryType = statusFilter(query.entryType, ENTRY_TYPES, 'INVALID_ENTRY_TYPE');
    const customerId = typeof query.customerId === 'string' && query.customerId
      ? query.customerId : undefined;
    const where: Prisma.WalletLedgerEntryWhereInput = {
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
      ...(entryType ? { entryType } : {}),
      ...(customerId ? { customerId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.walletLedgerEntry.findMany({
        where, orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.walletLedgerEntry.count({ where }),
    ]);
    return {
      entries: rows.map((e) => this.presentEntry(e)),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async adminTopups(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const status = statusFilter(query.status, TOPUP_STATUSES, 'INVALID_TOPUP_STATUS');
    const where: Prisma.WalletTopupRequestWhereInput = {
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
      ...(status ? { status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.walletTopupRequest.findMany({
        where, include: topupInclude, orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.walletTopupRequest.count({ where }),
    ]);
    return {
      topups: rows.map((t) => this.presentTopup(t, 'admin')),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async adminTopup(id: string) {
    const row = await this.prisma.walletTopupRequest.findUnique({
      where: { id }, include: topupInclude,
    });
    if (!row) {
      throw notFound('WALLET_TOPUP_NOT_FOUND', 'طلب الشحن غير موجود',
        'Wallet top-up not found');
    }
    const audit = await this.prisma.walletAuditLog.findMany({
      where: { entityType: 'wallet_topup', entityId: id },
      orderBy: { seq: 'asc' },
    });
    return {
      ...this.presentTopup(row, 'admin'),
      auditLog: audit.map((a) => ({
        id: a.id, action: a.action, actorUserId: a.actorUserId,
        actorRole: a.actorRole, reason: a.reason, at: a.at.toISOString(),
      })),
    };
  }

  private async idempotentReplay(
    tx: Tx, key: string | undefined, topupId: string, action: string,
  ): Promise<boolean> {
    if (!key) return false;
    const existing = await tx.walletAuditLog.findUnique({
      where: { idempotencyKey: key },
      select: { entityId: true, action: true },
    });
    if (!existing) return false;
    if (existing.entityId !== topupId || existing.action !== action) {
      throw conflict('IDEMPOTENCY_KEY_REUSED',
        'مفتاح عدم التكرار مستخدم لعملية مختلفة',
        'Idempotency-Key was already used for a different operation');
    }
    return true;
  }

  private assertReviewer(
    topup: { status: string; reviewStartedByUserId: string | null },
    actor: AuthPrincipal,
  ): void {
    if (topup.status !== 'UNDER_REVIEW') {
      throw conflict('WALLET_TOPUP_NOT_UNDER_REVIEW',
        'ابدأ مراجعة طلب الشحن أولاً قبل الاعتماد أو الرفض',
        'Start reviewing the top-up before approving or rejecting it');
    }
    if (topup.reviewStartedByUserId !== actor.userId) {
      throw forbidden('WALLET_TOPUP_OTHER_REVIEWER',
        'طلب الشحن قيد مراجعة موظف آخر؛ هو وحده يعتمده أو يرفضه',
        'This top-up is under review by another staff member; only they can approve or reject it');
    }
  }

  async startReview(
    actor: AuthPrincipal, id: string, input: unknown, headerKey?: string,
  ) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, ['idempotencyKey']);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await this.lockTopup(tx, id);
      const row = await tx.walletTopupRequest.findUnique({
        where: { id }, include: topupInclude,
      });
      if (!row) {
        throw notFound('WALLET_TOPUP_NOT_FOUND', 'طلب الشحن غير موجود',
          'Wallet top-up not found');
      }
      if (await this.idempotentReplay(tx, key, id, 'wallet_topup_review_started')) {
        return row;
      }
      if (row.status === 'UNDER_REVIEW'
        && row.reviewStartedByUserId === actor.userId) {
        return row;
      }
      if (row.status !== 'RECEIPT_SUBMITTED') {
        throw conflict('WALLET_TOPUP_NOT_SUBMITTED',
          'لا مراجعة إلا لطلب شحن قُدّم إيصاله',
          'Only a top-up with a submitted receipt can be reviewed');
      }
      const updated = await tx.walletTopupRequest.update({
        where: { id },
        data: {
          status: 'UNDER_REVIEW',
          reviewStartedByUserId: actor.userId, reviewStartedAt: now,
          version: { increment: 1 }, updatedAt: now,
        },
        include: topupInclude,
      });
      await auditWallet(tx, {
        entityType: 'wallet_topup', entityId: id,
        action: 'wallet_topup_review_started',
        actorUserId: actor.userId, actorRole: actor.role,
        idempotencyKey: key ?? null, now,
      });
      return updated;
    }, TX_OPTIONS);
    return this.presentTopup(saved, 'admin');
  }

  async approveTopup(
    actor: AuthPrincipal, id: string, input: unknown, headerKey?: string,
    testHooks?: { afterLedgerWritten?: () => void | Promise<void> },
  ) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, ['note', 'idempotencyKey']);
    const note = optText(dto, 'note', 500);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await this.lockTopup(tx, id);
      const row = await tx.walletTopupRequest.findUnique({
        where: { id }, include: topupInclude,
      });
      if (!row) {
        throw notFound('WALLET_TOPUP_NOT_FOUND', 'طلب الشحن غير موجود',
          'Wallet top-up not found');
      }
      if (await this.idempotentReplay(tx, key, id, 'wallet_topup_approved')) {
        return row;
      }
      this.assertReviewer(row, actor);
      if (row.declaredAmountYer !== row.amountYer) {
        throw conflict('WALLET_TOPUP_AMOUNT_MISMATCH',
          `المبلغ المعلن ${row.declaredAmountYer ?? 0} لا يطابق مبلغ الشحن المطلوب ${row.amountYer} ريال؛ ارفض بسبب أو اطلب تصحيحاً`,
          `Declared amount ${row.declaredAmountYer ?? 0} does not match requested top-up ${row.amountYer} YER; reject with a reason`);
      }
      const receipt = row.currentReceiptId
        ? row.receipts.find((r) => r.id === row.currentReceiptId)
        : undefined;
      if (!receipt || receipt.status !== 'uploaded') {
        throw conflict('RECEIPT_NOT_SUBMITTED',
          'لا إيصال صالح مرتبط بطلب الشحن هذا',
          'No valid receipt is linked to this top-up');
      }
      const rules = await lockWalletRulesShare(tx);
      await lockWalletAccount(tx, row.customerId);
      const balances = await walletBalances(tx, row.customerId);
      const balance = row.isDemo ? balances.demo : balances.real;
      if (balance.totalYer + row.amountYer > rules.maxBalanceYer) {
        throw conflict('WALLET_BALANCE_LIMIT',
          `اعتماد الشحن يتجاوز حد الرصيد ${rules.maxBalanceYer} ريال (افتراضي معلن)؛ ارفض بسبب موثق`,
          `Approving this top-up exceeds the ${rules.maxBalanceYer} YER balance limit (declared default); reject with a documented reason`);
      }
      const updated = await tx.walletTopupRequest.update({
        where: { id },
        data: {
          status: 'APPROVED',
          reviewedByUserId: actor.userId, reviewedAt: now,
          approvalNote: note ?? null, rejectionReason: null,
          version: { increment: 1 }, updatedAt: now,
        },
        include: topupInclude,
      });
      await tx.walletTopupReceipt.update({
        where: { id: receipt.id },
        data: { reviewedByUserId: actor.userId, reviewedAt: now, updatedAt: now },
      });
      // قيد الشحن مرة واحدة بمفتاح حتمي فوق قفلَي الطلب والحساب:
      // اعتمادان متزامنان أو إعادة إرسال لا يضيفان الرصيد مرتين.
      await appendWalletEntry(tx, {
        customerId: row.customerId,
        entryType: 'credit',
        amountYer: row.amountYer,
        isDemo: row.isDemo,
        topupId: id,
        actorUserId: actor.userId, actorRole: actor.role,
        reason: row.isDemo
          ? 'شحن محفظة تجريبي موسوم باعتماد إدارة بشري وإيصال مطابق'
          : 'شحن محفظة باعتماد إدارة بشري وإيصال تحويل مطابق',
        idempotencyKey: `wallet:topup-credit:${id}`,
        metadata: {
          scope: row.scope, receiptId: receipt.id,
          accountCode: row.snapshotAccountCode,
        },
        now,
      });
      await tx.financialLedgerEntry.createMany({
        data: [{
          id: randomUUID(),
          entryType: 'wallet_topup_received',
          partyType: 'platform', partyId: 'platform',
          customerId: row.customerId,
          amountYer: row.amountYer, currency: 'YER',
          idempotencyKey: `financial:wallet-topup:${id}:received`,
          metadata: {
            topupId: id, receiptId: receipt.id, isDemo: row.isDemo,
            scope: row.scope, accountCode: row.snapshotAccountCode,
          },
          createdAt: now,
        }],
        skipDuplicates: true,
      });
      await testHooks?.afterLedgerWritten?.();
      await auditWallet(tx, {
        entityType: 'wallet_topup', entityId: id,
        action: 'wallet_topup_approved',
        actorUserId: actor.userId, actorRole: actor.role,
        reason: note ?? null,
        metadata: { amountYer: row.amountYer, isDemo: row.isDemo },
        idempotencyKey: key ?? null, now,
      });
      await this.notifyWallet(tx, {
        topupId: id, customerId: row.customerId,
        type: 'wallet_topup_approved',
        titleAr: row.isDemo
          ? 'اعتُمد شحن محفظتك التجريبية الموسومة وأُضيف لرصيدك التجريبي'
          : 'اعتُمد شحن محفظتك وأُضيف المبلغ لرصيدك',
        titleEn: row.isDemo
          ? 'Your labeled demo wallet top-up was approved and credited to your demo balance'
          : 'Your wallet top-up was approved and credited',
        dedupeSuffix: 'approved', now,
      });
      return updated;
    }, TX_OPTIONS);
    return this.presentTopup(saved, 'admin');
  }

  async rejectTopup(
    actor: AuthPrincipal, id: string, input: unknown, headerKey?: string,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reqReason(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await this.lockTopup(tx, id);
      const row = await tx.walletTopupRequest.findUnique({
        where: { id }, include: topupInclude,
      });
      if (!row) {
        throw notFound('WALLET_TOPUP_NOT_FOUND', 'طلب الشحن غير موجود',
          'Wallet top-up not found');
      }
      if (await this.idempotentReplay(tx, key, id, 'wallet_topup_rejected')) {
        return row;
      }
      this.assertReviewer(row, actor);
      const attempts = row.receipts.filter((r) =>
        ['uploaded', 'rejected', 'superseded'].includes(r.status)).length;
      const expiresAt = attempts < MAX_RECEIPT_ATTEMPTS
        ? new Date(Math.max(
            row.expiresAt.getTime(), now.getTime() + 24 * 3600_000))
        : row.expiresAt;
      if (row.currentReceiptId) {
        await tx.walletTopupReceipt.update({
          where: { id: row.currentReceiptId },
          data: {
            status: 'rejected', reviewedByUserId: actor.userId,
            reviewedAt: now, rejectionReason: reason, updatedAt: now,
          },
        });
      }
      const updated = await tx.walletTopupRequest.update({
        where: { id },
        data: {
          status: 'REJECTED',
          reviewedByUserId: actor.userId, reviewedAt: now,
          rejectionReason: reason,
          reviewStartedByUserId: null, reviewStartedAt: null,
          expiresAt,
          version: { increment: 1 }, updatedAt: now,
        },
        include: topupInclude,
      });
      await auditWallet(tx, {
        entityType: 'wallet_topup', entityId: id,
        action: 'wallet_topup_rejected',
        actorUserId: actor.userId, actorRole: actor.role, reason,
        metadata: { amountYer: row.amountYer, attempts },
        idempotencyKey: key ?? null, now,
      });
      await this.notifyWallet(tx, {
        topupId: id, customerId: row.customerId,
        type: 'wallet_topup_rejected',
        titleAr: 'رُفض إيصال شحن محفظتك بسبب موثق؛ يمكنك إعادة التقديم بملف جديد',
        titleEn: 'Your wallet top-up receipt was rejected with a documented reason; you may resubmit a new file',
        dedupeSuffix: `rejected:${row.currentReceiptId ?? now.getTime()}`,
        now,
      });
      return updated;
    }, TX_OPTIONS);
    return this.presentTopup(saved, 'admin');
  }

  async expireDueTopups(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, ['reason']);
    const now = new Date();
    const candidates = await this.prisma.walletTopupRequest.findMany({
      where: {
        status: { in: ['PENDING_RECEIPT', 'REJECTED'] },
        expiresAt: { lte: now },
      },
      select: { id: true }, orderBy: { seq: 'asc' }, take: 100,
    });
    const expiredIds: string[] = [];
    for (const candidate of candidates) {
      const done = await this.prisma.$transaction(async (tx) => {
        const locked = await this.lockTopup(tx, candidate.id);
        if (!locked
          || !['PENDING_RECEIPT', 'REJECTED'].includes(locked.status)
          || locked.expires_at.getTime() > now.getTime()) {
          return false;
        }
        await tx.walletTopupRequest.update({
          where: { id: candidate.id },
          data: {
            status: 'EXPIRED', expiredAt: now,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await auditWallet(tx, {
          entityType: 'wallet_topup', entityId: candidate.id,
          action: 'wallet_topup_expired',
          actorUserId: actor.userId, actorRole: actor.role,
          reason: 'انتهت مهلة طلب الشحن دون اعتماد',
          now,
        });
        await this.notifyWallet(tx, {
          topupId: candidate.id, customerId: locked.customer_id,
          type: 'wallet_topup_expired',
          titleAr: 'انتهت مهلة طلب شحن محفظتك دون اعتماد',
          titleEn: 'Your wallet top-up deadline expired without approval',
          dedupeSuffix: 'expired', now,
        });
        return true;
      }, TX_OPTIONS);
      if (done) expiredIds.push(candidate.id);
    }
    return { expired: expiredIds.length, topupIds: expiredIds };
  }

  async adminExport(actor: AuthPrincipal, query: Record<string, unknown>) {
    const format = String(query.format ?? 'csv');
    if (format !== 'csv' && format !== 'json') {
      throw bad('INVALID_EXPORT_FORMAT', 'صيغة التصدير: csv أو json فقط',
        'Export format must be csv or json');
    }
    const scope = scopeFilter(query.scope);
    const entryType = statusFilter(query.entryType, ENTRY_TYPES, 'INVALID_ENTRY_TYPE');
    const rows = await this.prisma.walletLedgerEntry.findMany({
      where: {
        ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
        ...(entryType ? { entryType } : {}),
      },
      orderBy: { seq: 'asc' }, take: 5000,
    });
    const users = rows.length
      ? await this.prisma.user.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.customerId))] } },
          select: { id: true, phone: true },
        })
      : [];
    const phoneById = new Map(users.map((u) => [u.id, maskPhone(u.phone)]));
    const exported = rows.map((e) => ({
      ...this.presentEntry(e),
      customerPhoneMasked: phoneById.get(e.customerId) ?? null,
    }));
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await auditWallet(tx, {
        entityType: 'wallet_account', entityId: 'export',
        action: 'wallet_exported',
        actorUserId: actor.userId, actorRole: actor.role,
        metadata: { format, scope, entryType: entryType ?? 'all', rows: rows.length },
        now,
      });
    }, TX_OPTIONS);
    if (format === 'json') {
      return {
        filename: 'wallet-entries.json',
        contentType: 'application/json; charset=utf-8',
        content: JSON.stringify({
          exportedAt: now.toISOString(), scope, entries: exported,
        }, null, 2),
      };
    }
    const header = [
      'id', 'customerId', 'customerPhoneMasked', 'entryType', 'amountYer',
      'heldDeltaYer', 'scope', 'orderNumber', 'topupId', 'refundId',
      'reason', 'createdAt',
    ];
    const lines = [header.join(',')];
    for (const e of exported) {
      lines.push([
        e.id, e.customerId, e.customerPhoneMasked ?? '', e.entryType,
        e.amountYer, e.heldDeltaYer, e.scope, e.orderNumber ?? '',
        e.topupId ?? '', e.refundId ?? '', e.reason ?? '', e.createdAt,
      ].map((v) => csvCell(v)).join(','));
    }
    return {
      filename: 'wallet-entries.csv',
      contentType: 'text/csv; charset=utf-8',
      content: `\uFEFF${lines.join('\n')}\n`,
    };
  }

  async adminAudit(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const [rows, total] = await Promise.all([
      this.prisma.walletAuditLog.findMany({
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.walletAuditLog.count(),
    ]);
    return {
      entries: rows.map((a) => ({
        id: a.id, entityType: a.entityType, entityId: a.entityId,
        action: a.action, actorUserId: a.actorUserId,
        actorRole: a.actorRole, reason: a.reason,
        at: a.at.toISOString(),
      })),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }
}
