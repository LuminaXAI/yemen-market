import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * الدفعة 39: نواة دفتر نقاط الولاء المعاملية.
 *
 * كل الدوال تعمل داخل معاملة PostgreSQL القائمة للعملية نفسها
 * (إتمام/تسليم/تحصيل/إلغاء/استرداد/انتهاء) فلا حركة نقاط بلا
 * أثرها ولا أثر بلا حركة. الدفتر إلحاقي لا يُعدَّل: الرصيد مجموع
 * الحركات مفصولاً تجريبي/حقيقي، والدفعات الموجبة تُستهلك FIFO
 * عبر loyalty_lot_consumptions، وقفل صف حساب العميل يسلسل
 * الاستبدال والكسب والعكس فلا رصيد سالب ولا استبدال مزدوج ولا
 * كسب مكرر (مفاتيح عدم تكرار حتمية فوق القفل).
 *
 * القواعد معطّلة افتراضياً بنطاق تجريبي موسوم: لا كسب ولا
 * استبدال وهي معطّلة، والتجريبي لحساب تجريبي موسوم فقط
 * والحقيقي لحساب غير تجريبي فقط. النقاط ليست مالاً: خصم منصة
 * عند الإتمام فقط ولا تنقص مستحق بائع.
 */

export type Tx = Prisma.TransactionClient;

export const LOYALTY_RULES_ID = 'default';

export type LoyaltyScope = 'demo' | 'real';

export interface LoyaltyRulesRow {
  id: string;
  isEnabled: boolean;
  scope: string;
  earnPerYer: number;
  redeemYerPerPoint: number;
  minRedeemPoints: number;
  redeemStepPoints: number;
  maxRedeemPercent: number;
  maxEarnPointsPerOrder: number;
  expiryDays: number;
  earnOnCod: boolean;
  earnOnManualTransfer: boolean;
  version: number;
  updatedByUserId: string | null;
  updatedReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** رفض ولاء متوقع بكود ثابت تترجمه الخدمات لأخطاء API ثنائية. */
export class LoyaltyReject extends Error {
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

export function loyaltyScopeIsDemo(scope: string): boolean {
  return scope === 'demo';
}

/** نطاق القواعد ينطبق على حساب العميل؟ تجريبي↔تجريبي، حقيقي↔غير تجريبي. */
export function scopeAppliesToCustomer(
  scope: string,
  customerIsDemo: boolean,
): boolean {
  return loyaltyScopeIsDemo(scope) === customerIsDemo;
}

/** صف القواعد الوحيد؛ غيابه يُنشئ الافتراضي المعطّل التجريبي الموسوم. */
export async function ensureLoyaltyRules(
  tx: Tx,
): Promise<LoyaltyRulesRow> {
  await tx.$executeRaw`
    INSERT INTO "loyalty_rules" ("id") VALUES (${LOYALTY_RULES_ID})
    ON CONFLICT ("id") DO NOTHING`;
  const row = await tx.loyaltyRules.findUniqueOrThrow({
    where: { id: LOYALTY_RULES_ID },
  });
  return row as LoyaltyRulesRow;
}

/** قفل مشاركة على القواعد أثناء إتمام: تعديل إدارة لا يغيّر منتصف معاملة. */
export async function lockLoyaltyRulesShare(
  tx: Tx,
): Promise<LoyaltyRulesRow> {
  await tx.$executeRaw`
    INSERT INTO "loyalty_rules" ("id") VALUES (${LOYALTY_RULES_ID})
    ON CONFLICT ("id") DO NOTHING`;
  const rows = await tx.$queryRaw<LoyaltyRulesRow[]>`
    SELECT "id", "is_enabled" AS "isEnabled", "scope",
      "earn_per_yer" AS "earnPerYer",
      "redeem_yer_per_point" AS "redeemYerPerPoint",
      "min_redeem_points" AS "minRedeemPoints",
      "redeem_step_points" AS "redeemStepPoints",
      "max_redeem_percent" AS "maxRedeemPercent",
      "max_earn_points_per_order" AS "maxEarnPointsPerOrder",
      "expiry_days" AS "expiryDays",
      "earn_on_cod" AS "earnOnCod",
      "earn_on_manual_transfer" AS "earnOnManualTransfer",
      "version", "updated_by_user_id" AS "updatedByUserId",
      "updated_reason" AS "updatedReason",
      "created_at" AS "createdAt", "updated_at" AS "updatedAt"
    FROM "loyalty_rules" WHERE "id" = ${LOYALTY_RULES_ID} FOR SHARE`;
  return rows[0];
}

/**
 * قفل حساب ولاء العميل داخل المعاملة (يُنشأ عند أول حاجة).
 * كل حركة نقاط تمر بهذا القفل أولاً فيتسلسل التزامن على العميل.
 */
export async function lockLoyaltyAccount(
  tx: Tx,
  customerId: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "loyalty_accounts" ("customer_id") VALUES (${customerId})
    ON CONFLICT ("customer_id") DO NOTHING`;
  await tx.$queryRaw`
    SELECT "customer_id" FROM "loyalty_accounts"
    WHERE "customer_id" = ${customerId} FOR UPDATE`;
}

/** رصيد مشتق من الدفتر مفصولاً تجريبي/حقيقي — لا رقم ثابت أبداً. */
export async function loyaltyBalances(
  tx: Tx,
  customerId: string,
): Promise<{ demo: number; real: number }> {
  const rows = await tx.loyaltyLedgerEntry.groupBy({
    by: ['isDemo'],
    where: { customerId },
    _sum: { points: true },
  });
  return {
    demo: rows.find((r) => r.isDemo)?._sum.points ?? 0,
    real: rows.find((r) => !r.isDemo)?._sum.points ?? 0,
  };
}

export interface LoyaltyLot {
  id: string;
  remaining: number;
  expiresAt: Date | null;
  seq: number;
}

/** دفعات موجبة بمتبقٍّ، الأقرب انتهاء أولاً (FIFO بالانتهاء ثم التسلسل). */
export async function loyaltyLots(
  tx: Tx,
  customerId: string,
  isDemo: boolean,
): Promise<LoyaltyLot[]> {
  const rows = await tx.$queryRaw<
    { id: string; remaining: number; expires_at: Date | null; seq: number }[]
  >`
    SELECT e."id",
      (e."points" - COALESCE(SUM(c."points"), 0))::int AS remaining,
      e."expires_at", e."seq"
    FROM "loyalty_ledger_entries" e
    LEFT JOIN "loyalty_lot_consumptions" c ON c."lot_entry_id" = e."id"
    WHERE e."customer_id" = ${customerId}
      AND e."is_demo" = ${isDemo} AND e."points" > 0
    GROUP BY e."id", e."points", e."expires_at", e."seq"
    HAVING e."points" - COALESCE(SUM(c."points"), 0) > 0
    ORDER BY e."expires_at" ASC NULLS LAST, e."seq" ASC`;
  return rows.map((r) => ({
    id: r.id,
    remaining: Number(r.remaining),
    expiresAt: r.expires_at,
    seq: Number(r.seq),
  }));
}

interface AppendInput {
  customerId: string;
  entryType: 'earn' | 'redeem' | 'expire' | 'reversal' | 'admin_adjust';
  /** موقّعة كما ستُحفظ. */
  points: number;
  isDemo: boolean;
  orderId?: string | null;
  orderNumber?: string | null;
  refundId?: string | null;
  reversalOfId?: string | null;
  discountYer?: number | null;
  earnBaseYer?: number | null;
  expiresAt?: Date | null;
  actorUserId?: string | null;
  actorRole?: string | null;
  reason?: string | null;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
  /** استهلاك دفعة محددة فقط (انتهاء صلاحية دفعة بعينها). */
  consumeLotId?: string;
  now: Date;
}

/**
 * إلحاق حركة واحدة. السالبة تستهلك دفعات FIFO بنفس النطاق ويجب
 * أن يكفي المتبقي كله وإلا رفض صريح قبل أي كتابة. الموجبة دفعة
 * جديدة بانتهاء إلزامي. مفتاح عدم التكرار القائم يرجع الحركة
 * الأصلية بلا تكرار (إعادة إرسال آمنة).
 */
export async function appendLoyaltyEntry(
  tx: Tx,
  input: AppendInput,
): Promise<{ entryId: string; created: boolean }> {
  const existing = await tx.loyaltyLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    select: { id: true },
  });
  if (existing) return { entryId: existing.id, created: false };

  let lots: LoyaltyLot[] = [];
  if (input.points < 0) {
    lots = (await loyaltyLots(tx, input.customerId, input.isDemo))
      .filter((lot) => !input.consumeLotId || lot.id === input.consumeLotId);
    const available = lots.reduce((sum, lot) => sum + lot.remaining, 0);
    if (available < -input.points) {
      throw new LoyaltyReject(
        'LOYALTY_INSUFFICIENT_POINTS',
        `رصيد نقاطك المتاح ${available} نقطة لا يكفي`,
        `Your available points balance (${available}) is insufficient`,
        409,
        { availablePoints: available },
      );
    }
  }
  const entry = await tx.loyaltyLedgerEntry.create({
    data: {
      id: randomUUID(),
      customerId: input.customerId,
      entryType: input.entryType,
      points: input.points,
      isDemo: input.isDemo,
      orderId: input.orderId ?? null,
      orderNumber: input.orderNumber ?? null,
      refundId: input.refundId ?? null,
      reversalOfId: input.reversalOfId ?? null,
      discountYer: input.discountYer ?? null,
      earnBaseYer: input.earnBaseYer ?? null,
      expiresAt: input.expiresAt ?? null,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      reason: input.reason ?? null,
      idempotencyKey: input.idempotencyKey,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      createdAt: input.now,
    },
  });
  if (input.points < 0) {
    let remaining = -input.points;
    const consumptions: {
      id: string; entryId: string; lotEntryId: string;
      points: number; createdAt: Date;
    }[] = [];
    for (const lot of lots) {
      if (remaining <= 0) break;
      const take = Math.min(lot.remaining, remaining);
      consumptions.push({
        id: randomUUID(),
        entryId: entry.id,
        lotEntryId: lot.id,
        points: take,
        createdAt: input.now,
      });
      remaining -= take;
    }
    await tx.loyaltyLotConsumption.createMany({ data: consumptions });
  }
  return { entryId: entry.id, created: true };
}

/** دين عكس كسب لم يُغطَّ بعد (عكس فاق الرصيد فحُدّ بالرصيد وسُجّل). */
export async function loyaltyDebtOutstanding(
  tx: Tx,
  customerId: string,
  isDemo: boolean,
): Promise<number> {
  const rows = await tx.$queryRaw<{ debt: number }[]>`
    SELECT COALESCE(SUM(
      COALESCE((metadata->>'unrecoveredPoints')::int, 0)
      - COALESCE((metadata->>'debtOffset')::int, 0)), 0)::int AS debt
    FROM "loyalty_ledger_entries"
    WHERE "customer_id" = ${customerId} AND "is_demo" = ${isDemo}`;
  return Math.max(0, Number(rows[0]?.debt ?? 0));
}

/** أقصى نقاط قابلة للاستبدال الآن بقواعد معلنة (سقف وخطوة وحد أدنى). */
export function maxRedeemPoints(
  rules: Pick<
    LoyaltyRulesRow,
    'redeemYerPerPoint' | 'minRedeemPoints' | 'redeemStepPoints'
    | 'maxRedeemPercent'
  >,
  itemsAfterCouponYer: number,
  balance: number,
): number {
  const capYer = Math.floor(
    (Math.max(0, itemsAfterCouponYer) * rules.maxRedeemPercent) / 100,
  );
  const capPoints = Math.floor(capYer / rules.redeemYerPerPoint);
  const stepped =
    Math.floor(Math.min(balance, capPoints) / rules.redeemStepPoints)
    * rules.redeemStepPoints;
  return stepped >= rules.minRedeemPoints ? stepped : 0;
}

export interface RedeemEvaluation {
  points: number;
  discountYer: number;
  maxPoints: number;
  balance: number;
}

/**
 * تقييم طلب استبدال صريح: رفض معلن لا تعديل صامت. القواعد
 * المعطّلة أو نطاق لا ينطبق على الحساب يرفضان أي استبدال.
 */
export function evaluateRedeem(input: {
  rules: LoyaltyRulesRow;
  customerIsDemo: boolean;
  requestedPoints: number;
  itemsAfterCouponYer: number;
  balance: number;
}): RedeemEvaluation {
  const { rules } = input;
  if (!rules.isEnabled) {
    throw new LoyaltyReject(
      'LOYALTY_DISABLED',
      'برنامج نقاط الولاء معطّل حالياً بقرار الإدارة؛ لا استبدال ولا كسب',
      'The loyalty points program is currently disabled; no earning or redeeming',
    );
  }
  if (!scopeAppliesToCustomer(rules.scope, input.customerIsDemo)) {
    throw new LoyaltyReject(
      'LOYALTY_SCOPE_MISMATCH',
      rules.scope === 'demo'
        ? 'نقاط الولاء في نطاق تجريبي موسوم لحسابات تجريبية فقط حالياً'
        : 'نقاط الولاء الحقيقية لحسابات حقيقية فقط، وحسابك تجريبي موسوم',
      rules.scope === 'demo'
        ? 'Loyalty points are in a labeled demo scope for demo accounts only'
        : 'Real loyalty points are for real accounts only; yours is a labeled demo account',
    );
  }
  const points = input.requestedPoints;
  if (!Number.isInteger(points) || points <= 0) {
    throw new LoyaltyReject(
      'LOYALTY_POINTS_INVALID',
      'عدد النقاط المطلوب استبدالها غير صالح',
      'Requested points to redeem are invalid',
      400,
    );
  }
  const maxPoints = maxRedeemPoints(
    rules, input.itemsAfterCouponYer, input.balance,
  );
  if (points < rules.minRedeemPoints) {
    throw new LoyaltyReject(
      'LOYALTY_BELOW_MINIMUM',
      `الحد الأدنى للاستبدال ${rules.minRedeemPoints} نقطة`,
      `Minimum redemption is ${rules.minRedeemPoints} points`,
      400,
      { minRedeemPoints: rules.minRedeemPoints, maxPoints },
    );
  }
  if (points % rules.redeemStepPoints !== 0) {
    throw new LoyaltyReject(
      'LOYALTY_STEP_INVALID',
      `الاستبدال بمضاعفات ${rules.redeemStepPoints} نقطة`,
      `Redemption must be in steps of ${rules.redeemStepPoints} points`,
      400,
      { redeemStepPoints: rules.redeemStepPoints, maxPoints },
    );
  }
  if (points > input.balance) {
    throw new LoyaltyReject(
      'LOYALTY_INSUFFICIENT_POINTS',
      `رصيد نقاطك المتاح ${input.balance} نقطة لا يكفي لاستبدال ${points}`,
      `Your available balance (${input.balance}) cannot redeem ${points} points`,
      409,
      { availablePoints: input.balance, maxPoints },
    );
  }
  const discountYer = points * rules.redeemYerPerPoint;
  const capYer = Math.floor(
    (Math.max(0, input.itemsAfterCouponYer) * rules.maxRedeemPercent) / 100,
  );
  if (discountYer > capYer || discountYer > input.itemsAfterCouponYer) {
    throw new LoyaltyReject(
      'LOYALTY_REDEEM_CAP_EXCEEDED',
      `سقف خصم النقاط ${rules.maxRedeemPercent}% من قيمة العناصر بعد الكوبون؛ أقصى نقاط لهذا الطلب ${maxPoints}`,
      `Points discount is capped at ${rules.maxRedeemPercent}% of items after coupon; max for this order is ${maxPoints} points`,
      409,
      { maxPoints, maxRedeemPercent: rules.maxRedeemPercent },
    );
  }
  return { points, discountYer, maxPoints, balance: input.balance };
}

/** لقطة قواعد تُلتقط في الطلب وقت الإتمام (كسب لاحق بها لا بقواعد جديدة). */
export function loyaltySnapshotOf(rules: LoyaltyRulesRow) {
  return {
    loyaltyScope: rules.scope,
    loyaltyIsDemo: loyaltyScopeIsDemo(rules.scope),
    loyaltyEarnPerYer: rules.earnPerYer,
    loyaltyRedeemYerPerPoint: rules.redeemYerPerPoint,
    loyaltyExpiryDays: rules.expiryDays,
    loyaltyMaxEarnPoints: rules.maxEarnPointsPerOrder,
    loyaltyRulesVersion: rules.version,
    loyaltyEarnOnCod: rules.earnOnCod,
    loyaltyEarnOnManualTransfer: rules.earnOnManualTransfer,
  };
}

async function notifyLoyalty(
  tx: Tx,
  input: {
    customerId: string;
    orderId: string | null;
    orderNumber: string | null;
    type: string;
    titleAr: string;
    titleEn: string;
    dedupeKey: string;
    now: Date;
  },
): Promise<void> {
  await tx.outboxEvent.createMany({
    data: [{
      id: randomUUID(),
      aggregateType: 'loyalty',
      aggregateId: input.orderId ?? input.customerId,
      eventType: input.type,
      recipientUserId: input.customerId,
      recipientRole: 'customer',
      orderId: input.orderId,
      dedupeKey: input.dedupeKey,
      payload: {
        id: randomUUID(),
        userId: input.customerId,
        role: 'customer',
        type: input.type,
        titleAr: input.titleAr,
        titleEn: input.titleEn,
        orderId: input.orderId,
        orderNumber: input.orderNumber,
        channel: 'in_app',
        fcmStatus: 'not_configured',
        dedupeKey: input.dedupeKey,
        createdAt: input.now.toISOString(),
      },
      status: 'pending',
      attempts: 0,
      availableAt: input.now,
      createdAt: input.now,
      updatedAt: input.now,
    }],
    skipDuplicates: true,
  });
}

/**
 * كسب نقاط طلب مكتمل الدفع فعلياً، بهدف تراكمي لا يتكرر:
 * - تحويل يدوي: لا كسب قبل اعتماد الإدارة للإيصال.
 * - COD: كسب تناسبي مع المحصّل فعلياً، والباقي عند اكتمال
 *   التحصيل لاحقاً (استدعاء من معاملة التحصيل نفسها).
 * الأساس قيمة العناصر بعد خصمي الكوبون والنقاط، بلا رسم توصيل،
 * تقريب للأسفل وسقف لكل طلب من لقطة الطلب. دين عكس سابق يُغطى
 * من الكسب الجديد أولاً فلا رصيد سالب أبداً.
 */
export async function earnLoyaltyForOrder(
  tx: Tx,
  input: {
    orderId: string;
    now: Date;
    actorUserId?: string | null;
    actorRole?: string | null;
  },
): Promise<{ earnedPoints: number; grossPoints: number; reason?: string }> {
  const order = await tx.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true, orderNumber: true, customerId: true, status: true,
      paymentMethod: true, subtotalYer: true, discountYer: true,
      loyaltyDiscountYer: true, totalYer: true, walletPaidYer: true, loyaltyScope: true,
      loyaltyIsDemo: true, loyaltyEarnPerYer: true,
      loyaltyExpiryDays: true, loyaltyMaxEarnPoints: true,
      loyaltyEarnOnCod: true, loyaltyEarnOnManualTransfer: true,
      payment: { select: { status: true, amountYer: true } },
    },
  });
  if (!order || !order.loyaltyScope || !order.loyaltyEarnPerYer) {
    return { earnedPoints: 0, grossPoints: 0, reason: 'no_loyalty_snapshot' };
  }
  if (order.status === 'cancelled') {
    return { earnedPoints: 0, grossPoints: 0, reason: 'order_cancelled' };
  }
  const isDemo = order.loyaltyIsDemo ?? loyaltyScopeIsDemo(order.loyaltyScope);
  let paidYer = 0;
  if (order.paymentMethod === 'manual_transfer') {
    if (order.loyaltyEarnOnManualTransfer === false) {
      return { earnedPoints: 0, grossPoints: 0, reason: 'earn_disabled_for_manual_transfer' };
    }
    if (!order.payment || order.payment.status !== 'APPROVED') {
      return { earnedPoints: 0, grossPoints: 0, reason: 'transfer_not_approved' };
    }
    paidYer = order.totalYer;
  } else {
    if (order.loyaltyEarnOnCod === false) {
      return { earnedPoints: 0, grossPoints: 0, reason: 'earn_disabled_for_cod' };
    }
    const shipment = await tx.shipment.findFirst({
      where: { orderId: order.id },
      orderBy: { seq: 'desc' },
      select: { codCollectedYer: true, codDueYer: true, status: true },
    });
    if (!shipment || shipment.status !== 'delivered') {
      return { earnedPoints: 0, grossPoints: 0, reason: 'not_delivered' };
    }
    // المدفوع فعلياً = تحصيل COD للباقي + مبلغ محفظة ملتقط عند التسليم.
    paidYer = Math.min(
      shipment.codCollectedYer + order.walletPaidYer, order.totalYer);
  }
  const earnBaseYer = Math.max(
    0, order.subtotalYer - order.discountYer - order.loyaltyDiscountYer,
  );
  const paidItemsYer = order.totalYer > 0
    ? Math.floor((earnBaseYer * Math.min(paidYer, order.totalYer)) / order.totalYer)
    : earnBaseYer;
  const targetGross = Math.min(
    order.loyaltyMaxEarnPoints ?? Number.MAX_SAFE_INTEGER,
    Math.floor(paidItemsYer / order.loyaltyEarnPerYer),
  );
  if (targetGross <= 0) {
    return { earnedPoints: 0, grossPoints: 0, reason: 'below_earn_threshold' };
  }
  await lockLoyaltyAccount(tx, order.customerId);
  const alreadyRows = await tx.$queryRaw<{ gross: number }[]>`
    SELECT COALESCE(SUM(
      COALESCE((metadata->>'grossPoints')::int, "points")), 0)::int AS gross
    FROM "loyalty_ledger_entries"
    WHERE "order_id" = ${order.id} AND "entry_type" = 'earn'`;
  const alreadyGross = Number(alreadyRows[0]?.gross ?? 0);
  const deltaGross = targetGross - alreadyGross;
  if (deltaGross <= 0) {
    return { earnedPoints: 0, grossPoints: 0, reason: 'already_earned' };
  }
  const debt = await loyaltyDebtOutstanding(tx, order.customerId, isDemo);
  const debtOffset = Math.min(deltaGross, debt);
  const netPoints = deltaGross - debtOffset;
  const expiryDays = order.loyaltyExpiryDays ?? 365;
  const { created } = await appendLoyaltyEntry(tx, {
    customerId: order.customerId,
    entryType: 'earn',
    points: netPoints,
    isDemo,
    orderId: order.id,
    orderNumber: order.orderNumber,
    earnBaseYer,
    expiresAt: new Date(input.now.getTime() + expiryDays * 86_400_000),
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: isDemo
      ? 'كسب نقاط تجريبي موسوم من طلب مكتمل الدفع'
      : 'كسب نقاط من طلب مكتمل الدفع',
    idempotencyKey: `loyalty:earn:${order.id}:${targetGross}`,
    metadata: {
      grossPoints: deltaGross,
      debtOffset,
      paidYer,
      paymentMethod: order.paymentMethod,
      earnPerYer: order.loyaltyEarnPerYer,
      scope: order.loyaltyScope,
    },
    now: input.now,
  });
  if (created && netPoints > 0) {
    await notifyLoyalty(tx, {
      customerId: order.customerId,
      orderId: order.id,
      orderNumber: order.orderNumber,
      type: 'loyalty_points_earned',
      titleAr: isDemo
        ? `كسبت ${netPoints} نقطة ولاء تجريبية موسومة (ليست مالاً حقيقياً)`
        : `كسبت ${netPoints} نقطة ولاء من طلبك`,
      titleEn: `You earned ${netPoints} loyalty points from your order`,
      dedupeKey: `outbox:loyalty-earned:${order.id}:${targetGross}:${order.customerId}`,
      now: input.now,
    });
  }
  return { earnedPoints: created ? netPoints : 0, grossPoints: deltaGross };
}

/**
 * عكس ولاء طلب أُلغي (أو انتهت مهلة دفعه) داخل معاملة الإلغاء:
 * النقاط المستبدلة تعود كاملة مرة واحدة، وأي كسب سابق يُعكس
 * بحد الرصيد مع تسجيل غير المسترد ديناً يغطيه كسب لاحق.
 */
export async function reverseLoyaltyForCancelledOrder(
  tx: Tx,
  input: {
    orderId: string;
    now: Date;
    actorUserId?: string | null;
    actorRole?: string | null;
    reason: string;
  },
): Promise<{ restoredPoints: number; clawedPoints: number }> {
  const order = await tx.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true, orderNumber: true, customerId: true,
      loyaltyPointsRedeemed: true, loyaltyDiscountYer: true,
      loyaltyScope: true, loyaltyIsDemo: true, loyaltyExpiryDays: true,
    },
  });
  if (!order || !order.loyaltyScope) {
    return { restoredPoints: 0, clawedPoints: 0 };
  }
  const isDemo = order.loyaltyIsDemo ?? loyaltyScopeIsDemo(order.loyaltyScope);
  await lockLoyaltyAccount(tx, order.customerId);
  let restoredPoints = 0;
  let clawedPoints = 0;
  if (order.loyaltyPointsRedeemed > 0) {
    const redeemEntry = await tx.loyaltyLedgerEntry.findFirst({
      where: { orderId: order.id, entryType: 'redeem' },
      select: { id: true },
    });
    const expiryDays = order.loyaltyExpiryDays ?? 365;
    const { created } = await appendLoyaltyEntry(tx, {
      customerId: order.customerId,
      entryType: 'reversal',
      points: order.loyaltyPointsRedeemed,
      isDemo,
      orderId: order.id,
      orderNumber: order.orderNumber,
      reversalOfId: redeemEntry?.id ?? null,
      discountYer: order.loyaltyDiscountYer,
      expiresAt: new Date(input.now.getTime() + expiryDays * 86_400_000),
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      reason: input.reason,
      idempotencyKey: `loyalty:redeem-reversal:cancel:${order.id}`,
      metadata: { kind: 'redeem_restored_on_cancel', scope: order.loyaltyScope },
      now: input.now,
    });
    if (created) restoredPoints = order.loyaltyPointsRedeemed;
  }
  clawedPoints = await clawbackEarnedPoints(tx, {
    orderId: order.id,
    orderNumber: order.orderNumber,
    customerId: order.customerId,
    isDemo,
    scope: order.loyaltyScope,
    targetClawback: Number.MAX_SAFE_INTEGER,
    idempotencyKey: `loyalty:earn-clawback:cancel:${order.id}`,
    reason: input.reason,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    now: input.now,
  });
  return { restoredPoints, clawedPoints };
}

/**
 * عكس كسب تراكمي بهدف: يُعكس الفرق بين الهدف وما عُكس سابقاً
 * لهذا الطلب، بحد الرصيد الحالي؛ الفائض دين موثق في metadata.
 */
async function clawbackEarnedPoints(
  tx: Tx,
  input: {
    orderId: string;
    orderNumber: string;
    customerId: string;
    isDemo: boolean;
    scope: string;
    targetClawback: number;
    idempotencyKey: string;
    reason: string;
    refundId?: string;
    actorUserId?: string | null;
    actorRole?: string | null;
    now: Date;
  },
): Promise<number> {
  const earnedRows = await tx.$queryRaw<{ gross: number }[]>`
    SELECT COALESCE(SUM(
      COALESCE((metadata->>'grossPoints')::int, "points")), 0)::int AS gross
    FROM "loyalty_ledger_entries"
    WHERE "order_id" = ${input.orderId} AND "entry_type" = 'earn'`;
  const earnedGross = Number(earnedRows[0]?.gross ?? 0);
  const target = Math.min(input.targetClawback, earnedGross);
  if (target <= 0) return 0;
  const clawedRows = await tx.$queryRaw<{ clawed: number }[]>`
    SELECT COALESCE(SUM(
      COALESCE((metadata->>'clawbackTargetPoints')::int, 0)), 0)::int AS clawed
    FROM "loyalty_ledger_entries"
    WHERE "order_id" = ${input.orderId} AND "entry_type" = 'reversal'
      AND metadata->>'kind' IN ('earn_clawback', 'earn_clawback_debt_only')`;
  const alreadyTarget = Number(clawedRows[0]?.clawed ?? 0);
  const deltaTarget = target - alreadyTarget;
  if (deltaTarget <= 0) return 0;
  const balances = await loyaltyBalances(tx, input.customerId);
  const balance = input.isDemo ? balances.demo : balances.real;
  const actual = Math.min(deltaTarget, Math.max(0, balance));
  const unrecovered = deltaTarget - actual;
  if (actual === 0 && unrecovered === 0) return 0;
  // حركة بصفر لا تُقبل إلا كسباً؛ عند عجز كامل نسجل الدين بحركة
  // عكس سالبة بقدر الرصيد أو نتخطى إن كان الرصيد صفراً مع بقاء
  // الهدف غير مسجل — لذا نسجل دائماً ولو بنقطة واحدة مستردة من
  // رصيد موجب، وإن صفر الرصيد نكتب حركة تعديل صفرية غير ممكنة.
  // الحل المعلن: حركة عكس بنقاط فعلية، وإن صفرت فحركة كسب صفرية
  // تحمل الدين في metadata بمفتاح الهدف نفسه فلا يتكرر.
  if (actual > 0) {
    const { created } = await appendLoyaltyEntry(tx, {
      customerId: input.customerId,
      entryType: 'reversal',
      points: -actual,
      isDemo: input.isDemo,
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      refundId: input.refundId ?? null,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
      metadata: {
        kind: 'earn_clawback',
        clawbackTargetPoints: deltaTarget,
        unrecoveredPoints: unrecovered,
        scope: input.scope,
      },
      now: input.now,
    });
    return created ? actual : 0;
  }
  const { created } = await appendLoyaltyEntry(tx, {
    customerId: input.customerId,
    entryType: 'earn',
    points: 0,
    isDemo: input.isDemo,
    orderId: input.orderId,
    orderNumber: input.orderNumber,
    refundId: input.refundId ?? null,
    earnBaseYer: 0,
    expiresAt: new Date(input.now.getTime() + 86_400_000),
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    metadata: {
      kind: 'earn_clawback_debt_only',
      clawbackTargetPoints: deltaTarget,
      unrecoveredPoints: unrecovered,
      grossPoints: 0,
      scope: input.scope,
    },
    now: input.now,
  });
  return created ? 0 : 0;
}

/**
 * تعديل ولاء عند تنفيذ استرداد (جزئي أو كامل) داخل معاملته:
 * - كسب الطلب يُعكس تناسبياً مع قيمة العناصر المستردة تراكمياً.
 * - النقاط المستبدلة تُعاد تناسبياً تراكمياً، والكامل يعيد الباقي.
 * أهداف تراكمية بمفاتيح حتمية فلا تكرار ولا انحراف تقريب.
 */
export async function adjustLoyaltyForRefund(
  tx: Tx,
  input: {
    orderId: string;
    refundId: string;
    /** قيمة عناصر هذا الاسترداد المنفذ الآن بالريال. */
    refundItemsYer: number;
    now: Date;
    actorUserId?: string | null;
    actorRole?: string | null;
    reason: string;
  },
): Promise<{ restoredPoints: number; clawedPoints: number }> {
  const order = await tx.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true, orderNumber: true, customerId: true, status: true,
      subtotalYer: true, discountYer: true, loyaltyDiscountYer: true,
      loyaltyPointsRedeemed: true, loyaltyScope: true,
      loyaltyIsDemo: true, loyaltyExpiryDays: true,
    },
  });
  if (!order || !order.loyaltyScope || order.status === 'cancelled') {
    return { restoredPoints: 0, clawedPoints: 0 };
  }
  const isDemo = order.loyaltyIsDemo ?? loyaltyScopeIsDemo(order.loyaltyScope);
  const itemsPayableYer = Math.max(
    0, order.subtotalYer - order.discountYer - order.loyaltyDiscountYer,
  );
  if (itemsPayableYer <= 0) return { restoredPoints: 0, clawedPoints: 0 };
  await lockLoyaltyAccount(tx, order.customerId);
  // تراكمي المنفذ شاملاً الحالي (حالة الحالي قد لا تكون EXECUTED بعد
  // داخل المعاملة بحسب موضع الاستدعاء، فيُضاف صراحة مرة واحدة).
  const executed = await tx.refund.findMany({
    where: { orderId: order.id, status: 'EXECUTED', id: { not: input.refundId } },
    select: { itemsAmountYer: true, amountYer: true, deliveryFeeAmountYer: true },
  });
  const cumulativeItemsYer = Math.min(
    itemsPayableYer,
    executed.reduce(
      (sum, r) => sum + (r.itemsAmountYer
        ?? Math.max(0, r.amountYer - r.deliveryFeeAmountYer)),
      0,
    ) + Math.max(0, input.refundItemsYer),
  );
  const fraction = cumulativeItemsYer / itemsPayableYer;

  let restoredPoints = 0;
  if (order.loyaltyPointsRedeemed > 0) {
    const targetRestore = fraction >= 1
      ? order.loyaltyPointsRedeemed
      : Math.floor(order.loyaltyPointsRedeemed * fraction);
    const restoredRows = await tx.$queryRaw<{ restored: number }[]>`
      SELECT COALESCE(SUM("points"), 0)::int AS restored
      FROM "loyalty_ledger_entries"
      WHERE "order_id" = ${order.id} AND "entry_type" = 'reversal'
        AND metadata->>'kind' = 'redeem_restored_on_refund'`;
    const alreadyRestored = Number(restoredRows[0]?.restored ?? 0);
    const delta = targetRestore - alreadyRestored;
    if (delta > 0) {
      const expiryDays = order.loyaltyExpiryDays ?? 365;
      const { created } = await appendLoyaltyEntry(tx, {
        customerId: order.customerId,
        entryType: 'reversal',
        points: delta,
        isDemo,
        orderId: order.id,
        orderNumber: order.orderNumber,
        refundId: input.refundId,
        expiresAt: new Date(input.now.getTime() + expiryDays * 86_400_000),
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole ?? null,
        reason: input.reason,
        idempotencyKey:
          `loyalty:redeem-restore:refund:${order.id}:${targetRestore}`,
        metadata: {
          kind: 'redeem_restored_on_refund',
          cumulativeRefundItemsYer: cumulativeItemsYer,
          scope: order.loyaltyScope,
        },
        now: input.now,
      });
      if (created) restoredPoints = delta;
    }
  }

  const earnedRows = await tx.$queryRaw<{ gross: number }[]>`
    SELECT COALESCE(SUM(
      COALESCE((metadata->>'grossPoints')::int, "points")), 0)::int AS gross
    FROM "loyalty_ledger_entries"
    WHERE "order_id" = ${order.id} AND "entry_type" = 'earn'`;
  const earnedGross = Number(earnedRows[0]?.gross ?? 0);
  const targetClawback = fraction >= 1
    ? earnedGross
    : Math.floor(earnedGross * fraction);
  const clawedPoints = await clawbackEarnedPoints(tx, {
    orderId: order.id,
    orderNumber: order.orderNumber,
    customerId: order.customerId,
    isDemo,
    scope: order.loyaltyScope,
    targetClawback,
    idempotencyKey:
      `loyalty:earn-clawback:refund:${order.id}:${targetClawback}`,
    reason: input.reason,
    refundId: input.refundId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    now: input.now,
  });
  return { restoredPoints, clawedPoints };
}

/**
 * انتهاء دفعات نقاط مستحقة: لكل دفعة منتهية بمتبقٍّ حركة انتهاء
 * واحدة بمفتاح حتمي، بقفل حساب العميل، وبنطاق اختياري. لا مال
 * يتحرك؛ نقاط منتهية فقط. يعيد عدّادات للجدولة/المشرف.
 */
export async function expireDueLoyaltyPoints(
  tx: Tx,
  input: {
    now: Date;
    scope?: 'all' | 'demo' | 'real';
    limit?: number;
    actorUserId?: string | null;
    actorRole?: string | null;
  },
): Promise<{ scannedLots: number; expiredLots: number; expiredPoints: number }> {
  const scope = input.scope ?? 'all';
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 1000);
  const candidates = await tx.$queryRaw<
    { id: string; customer_id: string; is_demo: boolean }[]
  >`
    SELECT e."id", e."customer_id", e."is_demo"
    FROM "loyalty_ledger_entries" e
    LEFT JOIN "loyalty_lot_consumptions" c ON c."lot_entry_id" = e."id"
    WHERE e."points" > 0 AND e."expires_at" IS NOT NULL
      AND e."expires_at" <= ${input.now}
      AND (${scope} = 'all'
        OR (${scope} = 'demo' AND e."is_demo" = true)
        OR (${scope} = 'real' AND e."is_demo" = false))
    GROUP BY e."id", e."customer_id", e."is_demo", e."points", e."expires_at"
    HAVING e."points" - COALESCE(SUM(c."points"), 0) > 0
    ORDER BY e."expires_at" ASC
    LIMIT ${limit}`;
  let expiredLots = 0;
  let expiredPoints = 0;
  const customers = [...new Set(candidates.map((c) => c.customer_id))].sort();
  for (const customerId of customers) {
    await lockLoyaltyAccount(tx, customerId);
    for (const candidate of candidates.filter(
      (c) => c.customer_id === customerId,
    )) {
      const lots = await loyaltyLots(tx, customerId, candidate.is_demo);
      const lot = lots.find((l) => l.id === candidate.id);
      if (!lot || lot.remaining <= 0) continue;
      if (!lot.expiresAt || lot.expiresAt.getTime() > input.now.getTime()) {
        continue;
      }
      const { created } = await appendLoyaltyEntry(tx, {
        customerId,
        entryType: 'expire',
        points: -lot.remaining,
        isDemo: candidate.is_demo,
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole ?? null,
        reason: candidate.is_demo
          ? 'انتهاء صلاحية نقاط تجريبية موسومة'
          : 'انتهاء صلاحية نقاط ولاء',
        idempotencyKey: `loyalty:expire:${lot.id}`,
        consumeLotId: lot.id,
        metadata: {
          kind: 'lot_expiry',
          lotEntryId: lot.id,
          lotExpiresAt: lot.expiresAt.toISOString(),
          scope: candidate.is_demo ? 'demo' : 'real',
        },
        now: input.now,
      });
      if (created) {
        expiredLots += 1;
        expiredPoints += lot.remaining;
        await notifyLoyalty(tx, {
          customerId,
          orderId: null,
          orderNumber: null,
          type: 'loyalty_points_expired',
          titleAr: candidate.is_demo
            ? `انتهت صلاحية ${lot.remaining} نقطة ولاء تجريبية موسومة`
            : `انتهت صلاحية ${lot.remaining} نقطة ولاء`,
          titleEn: `${lot.remaining} loyalty points expired`,
          dedupeKey: `outbox:loyalty-expired:${lot.id}:${customerId}`,
          now: input.now,
        });
      }
    }
  }
  return { scannedLots: candidates.length, expiredLots, expiredPoints };
}
