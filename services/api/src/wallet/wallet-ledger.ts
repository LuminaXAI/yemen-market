import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * الدفعة 46: نواة دفتر محفظة العميل النقدية الداخلية المعاملية.
 *
 * كل الدوال تعمل داخل معاملة PostgreSQL القائمة للعملية نفسها
 * (شحن معتمد/إنشاء طلب/تسليم/إلغاء/انتهاء دفع/تنفيذ استرداد)
 * فلا حركة مال بلا أثرها ولا أثر بلا حركة. الدفتر إلحاقي لا
 * يُعدَّل ولا يُحذف: credit شحن معتمد، hold حجز عند إنشاء
 * الطلب، release تحرير حجز (إلغاء/انتهاء أو خطوة التقاط)،
 * debit إنفاق ملتقط عند التسليم، reversal عكس استرداد يعيد
 * للمحفظة. amount_yer أثر موقّع على الرصيد المتاح و
 * held_delta_yer أثره على المحجوز؛ الرصيدان مجموعان مشتقان
 * مفصولان تجريبي/حقيقي، وقفل صف حساب العميل يسلسل الإنفاق
 * والشحن والعكس فلا رصيد سالب ولا ازدواج (مفاتيح حتمية فوق
 * القفل). القواعد معطّلة افتراضياً بنطاق تجريبي موسوم، ولا
 * سحب نقدي ولا تحويل بين عملاء في هذه الدفعة.
 */

export type Tx = Prisma.TransactionClient;

export const WALLET_RULES_ID = 'default';

export type WalletScope = 'demo' | 'real';

export interface WalletRulesRow {
  id: string;
  isEnabled: boolean;
  scope: string;
  minTopupYer: number;
  maxTopupYer: number;
  maxBalanceYer: number;
  maxSpendPerOrderYer: number;
  topupDeadlineHours: number;
  version: number;
  updatedByUserId: string | null;
  updatedReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** رفض محفظة متوقع بكود ثابت تترجمه الخدمات لأخطاء API ثنائية. */
export class WalletReject extends Error {
  constructor(
    readonly code: string,
    readonly messageAr: string,
    readonly messageEn: string,
    readonly status = 409,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export function walletScopeIsDemo(scope: string): boolean {
  return scope === 'demo';
}

/** نطاق القواعد ينطبق على حساب العميل؟ تجريبي↔تجريبي، حقيقي↔غير تجريبي. */
export function walletScopeApplies(
  scope: string,
  customerIsDemo: boolean,
): boolean {
  return walletScopeIsDemo(scope) === customerIsDemo;
}

/** صف القواعد الوحيد؛ غيابه يُنشئ الافتراضي المعطّل التجريبي الموسوم. */
export async function ensureWalletRules(tx: Tx): Promise<WalletRulesRow> {
  await tx.$executeRaw`
    INSERT INTO "wallet_rules" ("id") VALUES (${WALLET_RULES_ID})
    ON CONFLICT ("id") DO NOTHING`;
  const row = await tx.walletRules.findUniqueOrThrow({
    where: { id: WALLET_RULES_ID },
  });
  return row as WalletRulesRow;
}

/** قفل مشاركة على القواعد أثناء إتمام/شحن: تعديل إدارة لا يغيّر منتصف معاملة. */
export async function lockWalletRulesShare(tx: Tx): Promise<WalletRulesRow> {
  await tx.$executeRaw`
    INSERT INTO "wallet_rules" ("id") VALUES (${WALLET_RULES_ID})
    ON CONFLICT ("id") DO NOTHING`;
  const rows = await tx.$queryRaw<WalletRulesRow[]>`
    SELECT "id", "is_enabled" AS "isEnabled", "scope",
      "min_topup_yer" AS "minTopupYer",
      "max_topup_yer" AS "maxTopupYer",
      "max_balance_yer" AS "maxBalanceYer",
      "max_spend_per_order_yer" AS "maxSpendPerOrderYer",
      "topup_deadline_hours" AS "topupDeadlineHours",
      "version", "updated_by_user_id" AS "updatedByUserId",
      "updated_reason" AS "updatedReason",
      "created_at" AS "createdAt", "updated_at" AS "updatedAt"
    FROM "wallet_rules" WHERE "id" = ${WALLET_RULES_ID} FOR SHARE`;
  return rows[0];
}

/**
 * قفل حساب محفظة العميل داخل المعاملة (يُنشأ عند أول حاجة).
 * كل حركة مال تمر بهذا القفل أولاً فيتسلسل التزامن على العميل:
 * إنفاقان على آخر رصيد لا ينجح منهما إلا واحد.
 */
export async function lockWalletAccount(
  tx: Tx,
  customerId: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "wallet_accounts" ("customer_id") VALUES (${customerId})
    ON CONFLICT ("customer_id") DO NOTHING`;
  await tx.$queryRaw`
    SELECT "customer_id" FROM "wallet_accounts"
    WHERE "customer_id" = ${customerId} FOR UPDATE`;
}

export interface WalletBalance {
  availableYer: number;
  heldYer: number;
  totalYer: number;
}

/** رصيدان مشتقان من الدفتر مفصولين تجريبي/حقيقي — لا رقم ثابت أبداً. */
export async function walletBalances(
  tx: Tx,
  customerId: string,
): Promise<{ demo: WalletBalance; real: WalletBalance }> {
  const rows = await tx.walletLedgerEntry.groupBy({
    by: ['isDemo'],
    where: { customerId },
    _sum: { amountYer: true, heldDeltaYer: true },
  });
  const of = (isDemo: boolean): WalletBalance => {
    const row = rows.find((r) => r.isDemo === isDemo);
    const availableYer = row?._sum.amountYer ?? 0;
    const heldYer = row?._sum.heldDeltaYer ?? 0;
    return { availableYer, heldYer, totalYer: availableYer + heldYer };
  };
  return { demo: of(true), real: of(false) };
}

interface AppendInput {
  customerId: string;
  entryType: 'credit' | 'debit' | 'hold' | 'release' | 'reversal';
  /** أثر موقّع على الرصيد المتاح كما سيُحفظ. */
  amountYer: number;
  /** أثر على المحجوز: hold موجب وrelease سالب وغيرهما صفر. */
  heldDeltaYer?: number;
  isDemo: boolean;
  orderId?: string | null;
  orderNumber?: string | null;
  topupId?: string | null;
  refundId?: string | null;
  reversalOfId?: string | null;
  actorUserId?: string | null;
  actorRole?: string | null;
  reason?: string | null;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
  now: Date;
}

/**
 * إلحاق حركة واحدة. يشترط قفل حساب العميل من المستدعي. يرفض
 * صراحة قبل أي كتابة إن صار المتاح أو المحجوز سالباً. مفتاح
 * عدم التكرار القائم يرجع الحركة الأصلية بلا تكرار.
 */
export async function appendWalletEntry(
  tx: Tx,
  input: AppendInput,
): Promise<{ entryId: string; created: boolean }> {
  const existing = await tx.walletLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    select: { id: true },
  });
  if (existing) return { entryId: existing.id, created: false };
  const balances = await walletBalances(tx, input.customerId);
  const balance = input.isDemo ? balances.demo : balances.real;
  const heldDeltaYer = input.heldDeltaYer ?? 0;
  if (balance.availableYer + input.amountYer < 0) {
    throw new WalletReject(
      'WALLET_INSUFFICIENT_BALANCE',
      `رصيد محفظتك المتاح ${balance.availableYer} ريال لا يكفي`,
      `Your available wallet balance (${balance.availableYer} YER) is insufficient`,
      409,
      { availableYer: balance.availableYer },
    );
  }
  if (balance.heldYer + heldDeltaYer < 0) {
    throw new WalletReject(
      'WALLET_HELD_UNDERFLOW',
      'المبلغ المحجوز في المحفظة لا يكفي لهذا التحرير/الالتقاط',
      'Held wallet amount is insufficient for this release/capture',
    );
  }
  const entry = await tx.walletLedgerEntry.create({
    data: {
      id: randomUUID(),
      customerId: input.customerId,
      entryType: input.entryType,
      amountYer: input.amountYer,
      heldDeltaYer,
      isDemo: input.isDemo,
      orderId: input.orderId ?? null,
      orderNumber: input.orderNumber ?? null,
      topupId: input.topupId ?? null,
      refundId: input.refundId ?? null,
      reversalOfId: input.reversalOfId ?? null,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      reason: input.reason ?? null,
      idempotencyKey: input.idempotencyKey,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      createdAt: input.now,
    },
  });
  return { entryId: entry.id, created: true };
}

/** تدقيق محفظة إلحاقي داخل معاملة العملية نفسها. */
export async function auditWallet(
  tx: Tx,
  input: {
    entityType: 'wallet_rules' | 'wallet_topup' | 'wallet_account';
    entityId: string;
    action: string;
    actorUserId?: string | null;
    actorRole?: string | null;
    reason?: string | null;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
    idempotencyKey?: string | null;
    now: Date;
  },
): Promise<void> {
  await tx.walletAuditLog.create({
    data: {
      id: randomUUID(),
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      reason: input.reason ?? null,
      before: (input.before ?? null) as Prisma.InputJsonValue,
      after: (input.after ?? null) as Prisma.InputJsonValue,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      idempotencyKey: input.idempotencyKey ?? null,
      at: input.now,
    },
  });
}

export interface WalletSpendEvaluation {
  amountYer: number;
  isDemo: boolean;
  scope: string;
  rulesVersion: number;
}

/**
 * تقييم إنفاق محفظة صريح عند الإتمام: معطّل/نطاق/تجاوز إجمالي/
 * حد إنفاق/رصيد — رفض معلن بكود ثابت لا تعديل صامت للمبلغ.
 */
export function evaluateWalletSpend(input: {
  rules: WalletRulesRow;
  customerIsDemo: boolean;
  requestedYer: number;
  totalYer: number;
  availableYer: number;
}): WalletSpendEvaluation {
  const { rules, requestedYer } = input;
  if (!rules.isEnabled) {
    throw new WalletReject(
      'WALLET_DISABLED',
      'المحفظة النقدية معطّلة حالياً ولا يمكن الدفع منها',
      'The cash wallet is currently disabled and cannot be spent from',
    );
  }
  if (!walletScopeApplies(rules.scope, input.customerIsDemo)) {
    throw new WalletReject(
      'WALLET_SCOPE_MISMATCH',
      rules.scope === 'demo'
        ? 'المحفظة في نطاق تجريبي موسوم لحسابات تجريبية فقط، لا مال حقيقي فيها'
        : 'المحفظة في نطاق حقيقي لحسابات غير تجريبية فقط',
      rules.scope === 'demo'
        ? 'The wallet is in labeled demo scope for demo accounts only; it holds no real money'
        : 'The wallet is in real scope for non-demo accounts only',
    );
  }
  if (requestedYer > input.totalYer) {
    throw new WalletReject(
      'WALLET_EXCEEDS_TOTAL',
      `مبلغ المحفظة ${requestedYer} ريال يتجاوز إجمالي الطلب ${input.totalYer} ريال`,
      `Wallet amount ${requestedYer} YER exceeds the order total ${input.totalYer} YER`,
      400,
      { totalYer: input.totalYer },
    );
  }
  if (requestedYer > rules.maxSpendPerOrderYer) {
    throw new WalletReject(
      'WALLET_SPEND_LIMIT',
      `حد إنفاق المحفظة للطلب الواحد ${rules.maxSpendPerOrderYer} ريال (افتراضي معلن)`,
      `Wallet spend limit per order is ${rules.maxSpendPerOrderYer} YER (declared default)`,
      409,
      { maxSpendPerOrderYer: rules.maxSpendPerOrderYer },
    );
  }
  if (requestedYer > input.availableYer) {
    throw new WalletReject(
      'WALLET_INSUFFICIENT_BALANCE',
      `رصيد محفظتك المتاح ${input.availableYer} ريال لا يكفي مبلغ ${requestedYer} ريال`,
      `Your available wallet balance (${input.availableYer} YER) does not cover ${requestedYer} YER`,
      409,
      { availableYer: input.availableYer },
    );
  }
  return {
    amountYer: requestedYer,
    isDemo: walletScopeIsDemo(rules.scope),
    scope: rules.scope,
    rulesVersion: rules.version,
  };
}

/** حجز مبلغ محفظة لطلب داخل معاملة إنشائه نفسها (مرة واحدة بمفتاح حتمي). */
export async function holdWalletForOrder(
  tx: Tx,
  input: {
    customerId: string;
    orderId: string;
    orderNumber: string;
    amountYer: number;
    isDemo: boolean;
    actorUserId: string;
    actorRole: string;
    now: Date;
  },
): Promise<void> {
  if (input.amountYer <= 0) return;
  await lockWalletAccount(tx, input.customerId);
  await appendWalletEntry(tx, {
    customerId: input.customerId,
    entryType: 'hold',
    amountYer: -input.amountYer,
    heldDeltaYer: input.amountYer,
    isDemo: input.isDemo,
    orderId: input.orderId,
    orderNumber: input.orderNumber,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    reason: input.isDemo
      ? 'حجز مبلغ محفظة تجريبي موسوم لطلب عند الإتمام'
      : 'حجز مبلغ محفظة لطلب عند الإتمام',
    idempotencyKey: `wallet:hold:${input.orderId}`,
    metadata: { scope: input.isDemo ? 'demo' : 'real' },
    now: input.now,
  });
}

async function orderWalletState(tx: Tx, orderId: string) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, orderNumber: true, customerId: true,
      walletPaidYer: true, walletIsDemo: true, totalYer: true,
    },
  });
  if (!order || order.walletPaidYer <= 0) return null;
  const entries = await tx.walletLedgerEntry.findMany({
    where: { orderId },
    orderBy: { seq: 'asc' },
    select: {
      id: true, entryType: true, amountYer: true, heldDeltaYer: true,
    },
  });
  const heldYer = entries.reduce((a, e) => a + e.heldDeltaYer, 0);
  const capturedYer = entries
    .filter((e) => e.entryType === 'debit')
    .reduce((a, e) => a - e.amountYer, 0);
  const refundedYer = entries
    .filter((e) => e.entryType === 'reversal')
    .reduce((a, e) => a + e.amountYer, 0);
  const hold = entries.find((e) => e.entryType === 'hold');
  const debit = entries.find((e) => e.entryType === 'debit');
  return { order, entries, heldYer, capturedYer, refundedYer, hold, debit };
}

/** مبلغ محفظة ملتقط فعلياً لطلب (debit عند التسليم) — أساس المدفوع فعلياً. */
export async function walletCapturedYer(
  tx: Tx,
  orderId: string,
): Promise<number> {
  const state = await orderWalletState(tx, orderId);
  return state?.capturedYer ?? 0;
}

/**
 * التقاط حجز المحفظة عند تسليم الطلب داخل معاملة التسليم
 * نفسها: release للمحجوز ثم debit للإنفاق، صافي المتاح صفر
 * والمحجوز ينقص بالمبلغ، مرة واحدة بمفاتيح حتمية. لا التقاط
 * لطلب ملغي أو بلا حجز قائم.
 */
export async function captureWalletForOrder(
  tx: Tx,
  input: {
    orderId: string;
    actorUserId?: string | null;
    actorRole?: string | null;
    now: Date;
  },
): Promise<{ capturedYer: number }> {
  const state = await orderWalletState(tx, input.orderId);
  if (!state || state.heldYer <= 0 || state.capturedYer > 0) {
    return { capturedYer: state?.capturedYer ?? 0 };
  }
  const { order } = state;
  const amountYer = Math.min(state.heldYer, order.walletPaidYer);
  const isDemo = order.walletIsDemo ?? false;
  await lockWalletAccount(tx, order.customerId);
  await appendWalletEntry(tx, {
    customerId: order.customerId,
    entryType: 'release',
    amountYer,
    heldDeltaYer: -amountYer,
    isDemo,
    orderId: order.id,
    orderNumber: order.orderNumber,
    reversalOfId: state.hold?.id ?? null,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: 'تحرير حجز المحفظة لالتقاطه عند تسليم الطلب',
    idempotencyKey: `wallet:capture-release:${order.id}`,
    metadata: { capture: true },
    now: input.now,
  });
  await appendWalletEntry(tx, {
    customerId: order.customerId,
    entryType: 'debit',
    amountYer: -amountYer,
    isDemo,
    orderId: order.id,
    orderNumber: order.orderNumber,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: isDemo
      ? 'إنفاق محفظة تجريبي موسوم ملتقط عند تسليم الطلب'
      : 'إنفاق محفظة ملتقط عند تسليم الطلب',
    idempotencyKey: `wallet:capture-debit:${order.id}`,
    metadata: { holdEntryId: state.hold?.id ?? null },
    now: input.now,
  });
  // الدفتر المالي العام: التزام المحفظة تجاه العميل يُحرَّر
  // بالالتقاط (النقد استُلم عند الشحن المعتمد لا عند التسليم).
  await tx.financialLedgerEntry.createMany({
    data: [{
      id: randomUUID(),
      entryType: 'wallet_liability_released',
      partyType: 'platform',
      partyId: 'platform',
      customerId: order.customerId,
      orderId: order.id,
      amountYer: -amountYer,
      currency: 'YER',
      idempotencyKey: `financial:wallet-capture:${order.id}`,
      metadata: {
        orderNumber: order.orderNumber, isDemo,
        scope: isDemo ? 'demo' : 'real',
      },
      createdAt: input.now,
    }],
    skipDuplicates: true,
  });
  return { capturedYer: amountYer };
}

/**
 * تحرير حجز محفظة طلب عند إلغائه أو انتهاء مهلة دفع باقيه،
 * مرة واحدة بمفتاح حتمي واحد مهما تكرر السبب، وداخل معاملة
 * الإلغاء/الانتهاء نفسها. الملتقط لا يُحرَّر (يُعكس باسترداد).
 */
export async function releaseWalletHoldForOrder(
  tx: Tx,
  input: {
    orderId: string;
    actorUserId?: string | null;
    actorRole?: string | null;
    reason: string;
    now: Date;
  },
): Promise<{ releasedYer: number }> {
  const state = await orderWalletState(tx, input.orderId);
  if (!state || state.heldYer <= 0) return { releasedYer: 0 };
  const { order } = state;
  const amountYer = state.heldYer;
  const isDemo = order.walletIsDemo ?? false;
  await lockWalletAccount(tx, order.customerId);
  const { created } = await appendWalletEntry(tx, {
    customerId: order.customerId,
    entryType: 'release',
    amountYer,
    heldDeltaYer: -amountYer,
    isDemo,
    orderId: order.id,
    orderNumber: order.orderNumber,
    reversalOfId: state.hold?.id ?? null,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: input.reason,
    idempotencyKey: `wallet:release:${order.id}`,
    metadata: { scope: isDemo ? 'demo' : 'real' },
    now: input.now,
  });
  return { releasedYer: created ? amountYer : 0 };
}

/**
 * حصة محفظة لاسترداد جديد: هدف تراكمي تناسبي مع حصة المحفظة
 * من إجمالي الطلب، بلا تجاوز المدفوع منها أبداً، والدلتا عن
 * حصص استردادات معتمدة/منفذة سابقة حتى لا ينحرف التقريب.
 */
export function walletRefundShare(input: {
  walletPaidYer: number;
  totalYer: number;
  priorApprovedRefundYer: number;
  priorWalletShareYer: number;
  refundAmountYer: number;
}): number {
  if (input.walletPaidYer <= 0 || input.totalYer <= 0) return 0;
  const cumulative = Math.min(
    input.totalYer,
    input.priorApprovedRefundYer + input.refundAmountYer,
  );
  const target = Math.floor(
    (input.walletPaidYer * cumulative) / input.totalYer,
  );
  return Math.max(
    0,
    Math.min(input.refundAmountYer, target - input.priorWalletShareYer),
  );
}

/**
 * إعادة حصة استرداد منفذ إلى المحفظة بقيد reversal مرتبط
 * بقيد الالتقاط، مرة واحدة لكل استرداد وبسقف المدفوع من
 * المحفظة تراكمياً، داخل معاملة تنفيذ الاسترداد نفسها.
 */
export async function creditWalletRefund(
  tx: Tx,
  input: {
    orderId: string;
    refundId: string;
    walletAmountYer: number;
    actorUserId?: string | null;
    actorRole?: string | null;
    now: Date;
  },
): Promise<{ creditedYer: number }> {
  if (input.walletAmountYer <= 0) return { creditedYer: 0 };
  const state = await orderWalletState(tx, input.orderId);
  if (!state) return { creditedYer: 0 };
  const { order } = state;
  const amountYer = Math.min(
    input.walletAmountYer,
    Math.max(0, order.walletPaidYer - state.refundedYer),
  );
  if (amountYer <= 0) return { creditedYer: 0 };
  const isDemo = order.walletIsDemo ?? false;
  await lockWalletAccount(tx, order.customerId);
  const { created } = await appendWalletEntry(tx, {
    customerId: order.customerId,
    entryType: 'reversal',
    amountYer,
    isDemo,
    orderId: order.id,
    orderNumber: order.orderNumber,
    refundId: input.refundId,
    reversalOfId: state.debit?.id ?? state.hold?.id ?? null,
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: isDemo
      ? 'إعادة حصة استرداد إلى محفظة تجريبية موسومة بقيد عكسي'
      : 'إعادة حصة استرداد إلى المحفظة بقيد عكسي',
    idempotencyKey: `wallet:refund-reversal:${input.refundId}`,
    metadata: { scope: isDemo ? 'demo' : 'real' },
    now: input.now,
  });
  if (created) {
    await tx.financialLedgerEntry.createMany({
      data: [{
        id: randomUUID(),
        entryType: 'wallet_refund_credited',
        partyType: 'platform',
        partyId: 'platform',
        customerId: order.customerId,
        orderId: order.id,
        refundId: input.refundId,
        reversalOfId: null,
        amountYer,
        currency: 'YER',
        idempotencyKey: `financial:wallet-refund-credit:${input.refundId}`,
        metadata: {
          orderNumber: order.orderNumber, isDemo,
          scope: isDemo ? 'demo' : 'real',
        },
        createdAt: input.now,
      }],
      skipDuplicates: true,
    });
  }
  return { creditedYer: created ? amountYer : 0 };
}
