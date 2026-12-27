import { Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  appendLoyaltyEntry,
  lockLoyaltyAccount,
  loyaltyBalances,
  loyaltyDebtOutstanding,
} from '../loyalty/loyalty-ledger';

/**
 * الدفعة 45: نواة إحالات معاملية.
 *
 * البرنامج معطّل افتراضياً بنطاق تجريبي موسوم (مثل الولاء):
 * لا نسب ولا استحقاق وهو معطّل، والتفعيل الحقيقي قرار مالك
 * موثق. المكافأة نقاط ولاء داخل النظام فقط (دفتر الولاء
 * الإلحاقي القائم) — لا نقد ولا صرف ولا تحويل بنكي أبداً،
 * ودفتر إحالات إلحاقي مستقل يثبت النسب والاستحقاق والعكس
 * والانتهاء بلقطة قواعد وقت الاستحقاق، لأن ربطها بحركة كسب
 * طلب الولاء كان سيلوّث حساب كسب الطلب وعكسه التناسبي؛
 * حركة الولاء تحمل مرجع الإحالة في metadata وبلا order_id.
 *
 * الاستحقاق فقط بعد طلب مؤهل مكتمل فعلياً: مسلّم ودفع COD
 * محصّل كاملاً أو تحويل يدوي معتمد، وقيمة عناصره بعد خصمي
 * الكوبون والنقاط (بلا رسم توصيل) لا تقل عن الحد المعلن.
 * إلغاء/إرجاع/استرداد يهبط بالصافي تحت الحد يعكس بقيود
 * عكسية لا حذف، ولا استحقاق مكرر لنفس الطلب تحت إعادة
 * إرسال/تزامن (قفل صف الإحالة + مفاتيح حتمية + unique طلب).
 * إشارات المخاطر مراجعة بشرية فقط: لا حظر ولا إلغاء تلقائي.
 */

export type Tx = Prisma.TransactionClient;
export const REFERRAL_RULES_ID = 'default';
export type ReferralScope = 'demo' | 'real';

export interface ReferralRulesRow {
  id: string;
  isEnabled: boolean;
  scope: string;
  referrerRewardPoints: number;
  refereeRewardPoints: number;
  minQualifyingOrderYer: number;
  attributionExpiryDays: number;
  rewardExpiryDays: number;
  version: number;
  updatedByUserId: string | null;
  updatedReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RiskSignal {
  code: string;
  labelAr: string;
  labelEn: string;
}

/** حد إحالات سريعة معلن: إشارة مراجعة بشرية فقط لا حظر. */
export const RAPID_REFERRAL_LIMIT_24H = 5;

export function referralScopeIsDemo(scope: string): boolean {
  return scope === 'demo';
}

/**
 * نطاق ينطبق على طرفي الإحالة؟
 * - demo: نقاط تجريبية موسومة فقط، يقبل أي حسابين عميلين
 *   (المكافأة تجريبية لا قيمة حقيقية لها ولا تُستبدل إلا
 *   بنطاق ولاء تجريبي لحساب تجريبي كما في الدفعة 39).
 * - real: حسابان غير تجريبيين فقط، وتفعيله قرار مالك.
 */
export function referralScopeApplies(
  scope: string,
  referrerIsDemo: boolean,
  refereeIsDemo: boolean,
): boolean {
  if (scope === 'demo') return true;
  return !referrerIsDemo && !refereeIsDemo;
}

export async function ensureReferralRules(tx: Tx): Promise<ReferralRulesRow> {
  await tx.$executeRaw`
    INSERT INTO "referral_rules" ("id") VALUES (${REFERRAL_RULES_ID})
    ON CONFLICT ("id") DO NOTHING`;
  const row = await tx.referralRules.findUniqueOrThrow({
    where: { id: REFERRAL_RULES_ID },
  });
  return row as ReferralRulesRow;
}

async function lockReferralRulesShare(tx: Tx): Promise<ReferralRulesRow> {
  await tx.$executeRaw`
    INSERT INTO "referral_rules" ("id") VALUES (${REFERRAL_RULES_ID})
    ON CONFLICT ("id") DO NOTHING`;
  const rows = await tx.$queryRaw<ReferralRulesRow[]>`
    SELECT "id", "is_enabled" AS "isEnabled", "scope",
      "referrer_reward_points" AS "referrerRewardPoints",
      "referee_reward_points" AS "refereeRewardPoints",
      "min_qualifying_order_yer" AS "minQualifyingOrderYer",
      "attribution_expiry_days" AS "attributionExpiryDays",
      "reward_expiry_days" AS "rewardExpiryDays",
      "version", "updated_by_user_id" AS "updatedByUserId",
      "updated_reason" AS "updatedReason",
      "created_at" AS "createdAt", "updated_at" AS "updatedAt"
    FROM "referral_rules" WHERE "id" = ${REFERRAL_RULES_ID} FOR SHARE`;
  return rows[0];
}

export function presentReferralRules(rules: ReferralRulesRow) {
  const isDemo = referralScopeIsDemo(rules.scope);
  return {
    isEnabled: rules.isEnabled,
    scope: rules.scope,
    isDemo,
    referrerRewardPoints: rules.referrerRewardPoints,
    refereeRewardPoints: rules.refereeRewardPoints,
    minQualifyingOrderYer: rules.minQualifyingOrderYer,
    attributionExpiryDays: rules.attributionExpiryDays,
    rewardExpiryDays: rules.rewardExpiryDays,
    version: rules.version,
    updatedByUserId: rules.updatedByUserId,
    updatedReason: rules.updatedReason,
    updatedAt: rules.updatedAt.toISOString(),
    defaultsNoteAr:
      'القيم افتراضيات معلنة موسومة تجريبية لا أرقام تجارية مقررة؛ لا مكافأة حقيقية دون قرار شهاب الصريح',
    defaultsNoteEn:
      'Values are declared labeled demo defaults, not approved commercial figures; no real reward without the owner explicit decision',
    qualifyingNoteAr:
      'الاستحقاق بعد أول طلب مؤهل مكتمل فعلياً للمُحال: مسلّم ودفع COD محصّل كاملاً أو تحويل يدوي معتمد، وقيمة عناصره بعد خصمي الكوبون والنقاط بلا رسم توصيل لا تقل عن الحد المعلن، وخلال مهلة النسب',
    qualifyingNoteEn:
      'Reward only after the referee first qualifying completed order: delivered and COD fully collected or manual transfer approved, items after coupon/points discounts excluding delivery fee at or above the declared minimum, within the attribution window',
    disclaimerAr: !rules.isEnabled
      ? 'برنامج الإحالات معطّل حالياً: لا نسب ولا مكافأة، والمكافأة عند تفعيلها نقاط داخل النظام فقط ليست مالاً حقيقياً'
      : isDemo
        ? 'نطاق تجريبي موسوم: مكافأة الإحالة نقاط تجريبية داخل النظام فقط، ليست مالاً حقيقياً ولا تُصرف نقداً ولا تُحوَّل بنكياً'
        : 'إحالات حقيقية مفعّلة بقرار موثق: المكافأة نقاط ولاء داخل النظام فقط، لا نقد ولا صرف ولا تحويل بنكي',
    disclaimerEn: !rules.isEnabled
      ? 'Referral program is disabled: no attribution and no reward; when enabled the reward is in-system points only, not real money'
      : isDemo
        ? 'Labeled demo scope: referral reward is demo in-system points only, not real money, never cashable or bank-transferable'
        : 'Real referrals enabled by documented decision: reward is in-system loyalty points only, never cash or bank transfer',
  };
}

export async function auditReferral(
  tx: Tx,
  input: {
    entityType: string;
    entityId: string;
    action: string;
    actorUserId?: string | null;
    actorRole?: string | null;
    reason?: string | null;
    before?: unknown;
    after?: unknown;
    metadata?: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  await tx.referralAuditLog.create({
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
      at: input.now,
    },
  });
}

async function notifyReferral(
  tx: Tx,
  input: {
    userId: string;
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
      aggregateType: 'referral',
      aggregateId: input.userId,
      eventType: input.type,
      recipientUserId: input.userId,
      recipientRole: 'customer',
      dedupeKey: input.dedupeKey,
      payload: {
        id: randomUUID(),
        userId: input.userId,
        role: 'customer',
        type: input.type,
        titleAr: input.titleAr,
        titleEn: input.titleEn,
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
 * رمز إحالة آمن: 10 أحرف من أبجدية بلا ملتبسات (0/O/1/I/L)
 * بعشوائية تشفيرية، ببادئة YM- لتمييزه. لا هاتف ولا معرّف
 * حساس فيه، والتفرد يفرضه قيد قاعدة مع إعادة توليد عند تصادم.
 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function generateReferralCode(): string {
  const bytes = randomBytes(10);
  let body = '';
  for (const byte of bytes) body += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return `YM-${body}`;
}

export function normalizeReferralCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toUpperCase();
  return /^YM-[A-Z2-9]{10}$/.test(clean) ? clean : null;
}

/** رمز العميل النشط؛ يُنشأ عند أول طلب بقفل صف المستخدم. */
export async function ensureReferralCode(
  tx: Tx,
  customerId: string,
  now: Date,
): Promise<{ id: string; code: string; createdAt: Date }> {
  await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${customerId} FOR UPDATE`;
  const existing = await tx.referralCode.findFirst({
    where: { customerId, status: 'active' },
  });
  if (existing) return existing;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      return await tx.referralCode.create({
        data: {
          id: randomUUID(), customerId,
          code: generateReferralCode(), status: 'active', createdAt: now,
        },
      });
    } catch (error) {
      // تصادم رمز نادر أو سباق إنشاء: أعد قراءة النشط أو جرّب رمزاً آخر.
      const raced = await tx.referralCode.findFirst({
        where: { customerId, status: 'active' },
      });
      if (raced) return raced;
      if (attempt === 7) throw error;
    }
  }
  throw new Error('referral code generation failed');
}

export type AttributionResult =
  | { status: 'attributed'; referralId: string; isDemo: boolean; expiresAt: string }
  | { status: 'rejected'; code: string; messageAr: string; messageEn: string };

function rejected(code: string, messageAr: string, messageEn: string): AttributionResult {
  return { status: 'rejected', code, messageAr, messageEn };
}

/**
 * نسب إحالة عند تسجيل عميل جديد فقط. الرفض صريح بسبب معلن ولا
 * يكسر التسجيل الأساسي (قرار موثق): رمز غير صالح/منتهٍ/ملغى،
 * إحالة ذات، حساب قائم، برنامج معطّل، أو نطاق لا ينطبق — كلها
 * تُعاد في استجابة التسجيل ولا تُنشئ نسباً. النسب مرة واحدة:
 * قفل صف المُحال + unique referee في القاعدة.
 */
export async function attributeReferralOnRegistration(
  tx: Tx,
  input: {
    refereeId: string;
    refereeIsDemo: boolean;
    isNewUser: boolean;
    referralCode: unknown;
    device?: {
      deviceType: string; browser: string; os: string;
      ipPrefix: string | null;
    } | null;
    now: Date;
  },
): Promise<AttributionResult> {
  const code = normalizeReferralCode(input.referralCode);
  if (!code) {
    return rejected(
      'REFERRAL_CODE_INVALID',
      'رمز الإحالة غير صالح الصيغة؛ اكتمل تسجيلك بلا نسب إحالة',
      'Referral code format is invalid; registration completed without referral attribution',
    );
  }
  const codeRow = await tx.referralCode.findUnique({
    where: { code },
    include: { customer: { select: { id: true, role: true, isDemo: true, accountStatus: true } } },
  });
  if (!codeRow || codeRow.status !== 'active' || codeRow.customer.role !== 'customer'
    || codeRow.customer.accountStatus !== 'active') {
    return rejected(
      'REFERRAL_CODE_INVALID_OR_EXPIRED',
      'رمز الإحالة غير صالح أو منتهٍ/ملغى؛ اكتمل تسجيلك بلا نسب إحالة',
      'Referral code is invalid or expired/revoked; registration completed without referral attribution',
    );
  }
  if (codeRow.customerId === input.refereeId) {
    await auditReferral(tx, {
      entityType: 'referral_code', entityId: codeRow.id,
      action: 'referral_self_rejected',
      actorUserId: input.refereeId, actorRole: 'customer',
      reason: 'محاولة إحالة ذات رُفضت صراحة بلا نسب',
      metadata: { code },
      now: input.now,
    });
    return rejected(
      'REFERRAL_SELF_NOT_ALLOWED',
      'لا يمكنك إحالة نفسك؛ اكتمل دخولك بلا نسب إحالة',
      'You cannot refer yourself; sign-in completed without referral attribution',
    );
  }
  if (!input.isNewUser) {
    return rejected(
      'REFERRAL_EXISTING_ACCOUNT',
      'النسب لعميل جديد عند تسجيله فقط؛ حسابك قائم فلا إعادة نسب',
      'Attribution is only for a new customer at registration; your account already exists',
    );
  }
  const rules = await lockReferralRulesShare(tx);
  if (!rules.isEnabled) {
    return rejected(
      'REFERRAL_DISABLED',
      'برنامج الإحالات معطّل حالياً؛ اكتمل تسجيلك بلا نسب ولا مكافأة',
      'Referral program is disabled; registration completed without attribution or reward',
    );
  }
  if (!referralScopeApplies(rules.scope, codeRow.customer.isDemo, input.refereeIsDemo)) {
    return rejected(
      'REFERRAL_SCOPE_MISMATCH',
      'نطاق الإحالات الحالي لا ينطبق على هذا الحساب؛ اكتمل تسجيلك بلا نسب',
      'Current referral scope does not apply to this account; registration completed without attribution',
    );
  }
  // قفل صف المُحال يسلسل تسجيلين متزامنين بنفس الحساب/الرمز.
  await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${input.refereeId} FOR UPDATE`;
  const already = await tx.referral.findUnique({
    where: { refereeId: input.refereeId },
    select: { id: true },
  });
  if (already) {
    return rejected(
      'REFERRAL_ALREADY_ATTRIBUTED',
      'هذا الحساب منسوب لإحالة سابقة؛ النسب مرة واحدة فقط',
      'This account is already attributed; attribution happens once only',
    );
  }

  const signals: RiskSignal[] = [];
  const since = new Date(input.now.getTime() - 24 * 3600_000);
  const recentCount = await tx.referral.count({
    where: { referrerId: codeRow.customerId, attributedAt: { gte: since } },
  });
  if (recentCount + 1 >= RAPID_REFERRAL_LIMIT_24H) {
    signals.push({
      code: 'rapid_referrals',
      labelAr: `إحالات سريعة: ${recentCount + 1} نسباً خلال 24 ساعة (حد الإشارة ${RAPID_REFERRAL_LIMIT_24H}) — مراجعة بشرية فقط بلا حظر تلقائي`,
      labelEn: `Rapid referrals: ${recentCount + 1} attributions in 24h (signal threshold ${RAPID_REFERRAL_LIMIT_24H}) — human review only, no automatic block`,
    });
  }
  if (input.device && input.device.ipPrefix) {
    // وصف جهاز تقريبي مشروع قائم في الجلسات (نوع/متصفح/نظام
    // وبادئة شبكة مقنّعة) — إشارة فقط، لا بصمة حساسة ولا IP كامل.
    const sameDevice = await tx.refreshSession.findFirst({
      where: {
        userId: codeRow.customerId,
        deviceType: input.device.deviceType,
        browser: input.device.browser,
        os: input.device.os,
        ipPrefix: input.device.ipPrefix,
      },
      select: { id: true },
    });
    if (sameDevice) {
      signals.push({
        code: 'same_device_network',
        labelAr: 'وصف جهاز وشبكة مقنّعة يطابق جلسة للمُحيل — إشارة مراجعة بشرية فقط بلا حظر أو إلغاء تلقائي',
        labelEn: 'Coarse device/network descriptor matches a referrer session — human-review signal only, no automatic block or cancellation',
      });
    }
  }

  const isDemo = referralScopeIsDemo(rules.scope);
  const expiresAt = new Date(
    input.now.getTime() + rules.attributionExpiryDays * 86_400_000,
  );
  const referral = await tx.referral.create({
    data: {
      id: randomUUID(),
      referrerId: codeRow.customerId,
      refereeId: input.refereeId,
      referralCodeId: codeRow.id,
      codeSnapshot: code,
      status: 'pending',
      scope: rules.scope,
      isDemo,
      attributedAt: input.now,
      expiresAt,
      riskSignals: signals as unknown as Prisma.InputJsonValue,
      reviewStatus: signals.length > 0 ? 'needs_review' : 'none',
      createdAt: input.now,
      updatedAt: input.now,
    },
  });
  await tx.referralLedgerEntry.create({
    data: {
      id: randomUUID(),
      referralId: referral.id,
      customerId: input.refereeId,
      party: 'referee',
      entryType: 'pending',
      points: 0,
      creditedPoints: 0,
      isDemo,
      actorUserId: input.refereeId,
      actorRole: 'customer',
      reason: isDemo
        ? 'نسب إحالة تجريبي موسوم بانتظار أول طلب مؤهل مكتمل'
        : 'نسب إحالة بانتظار أول طلب مؤهل مكتمل',
      idempotencyKey: `referral:pending:${referral.id}`,
      metadata: {
        code, scope: rules.scope,
        riskSignalCodes: signals.map((s) => s.code),
        expiresAt: expiresAt.toISOString(),
      },
      createdAt: input.now,
    },
  });
  await auditReferral(tx, {
    entityType: 'referral', entityId: referral.id,
    action: 'referral_attributed',
    actorUserId: input.refereeId, actorRole: 'customer',
    reason: isDemo ? 'نسب إحالة تجريبي موسوم عند تسجيل عميل جديد' : 'نسب إحالة عند تسجيل عميل جديد',
    metadata: {
      code, scope: rules.scope, isDemo,
      riskSignalCodes: signals.map((s) => s.code),
    },
    now: input.now,
  });
  return {
    status: 'attributed',
    referralId: referral.id,
    isDemo,
    expiresAt: expiresAt.toISOString(),
  };
}

interface QualifyingOrder {
  id: string;
  orderNumber: string;
  customerId: string;
  status: string;
  paymentMethod: string;
  subtotalYer: number;
  discountYer: number;
  loyaltyDiscountYer: number;
  totalYer: number;
  itemsPayableYer: number;
  delivered: boolean;
  paidInFull: boolean;
  paymentStatus: string | null;
  codCollectedYer: number;
}

async function loadQualifyingOrder(
  tx: Tx,
  orderId: string,
): Promise<QualifyingOrder | null> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, orderNumber: true, customerId: true, status: true,
      paymentMethod: true, subtotalYer: true, discountYer: true,
      loyaltyDiscountYer: true, totalYer: true, walletPaidYer: true,
      payment: { select: { status: true, amountYer: true } },
    },
  });
  if (!order) return null;
  const shipment = await tx.shipment.findFirst({
    where: { orderId: order.id },
    orderBy: { seq: 'desc' },
    select: { status: true, codCollectedYer: true, codDueYer: true },
  });
  const delivered = order.status === 'delivered'
    || shipment?.status === 'delivered';
  const codCollectedYer = shipment?.codCollectedYer ?? 0;
  const paidInFull = order.paymentMethod === 'manual_transfer'
    ? order.payment?.status === 'APPROVED'
    : codCollectedYer + order.walletPaidYer >= order.totalYer;
  return {
    ...order,
    itemsPayableYer: Math.max(
      0, order.subtotalYer - order.discountYer - order.loyaltyDiscountYer,
    ),
    delivered,
    paidInFull,
    paymentStatus: order.payment?.status ?? null,
    codCollectedYer,
  };
}

async function creditReferralPoints(
  tx: Tx,
  input: {
    referralId: string;
    customerId: string;
    party: 'referrer' | 'referee';
    grossPoints: number;
    isDemo: boolean;
    scope: string;
    orderNumber: string;
    rewardExpiryDays: number;
    actorUserId?: string | null;
    actorRole?: string | null;
    now: Date;
  },
): Promise<{ creditedPoints: number; loyaltyEntryId: string }> {
  await lockLoyaltyAccount(tx, input.customerId);
  const debt = await loyaltyDebtOutstanding(tx, input.customerId, input.isDemo);
  const debtOffset = Math.min(input.grossPoints, debt);
  const netPoints = input.grossPoints - debtOffset;
  const { entryId } = await appendLoyaltyEntry(tx, {
    customerId: input.customerId,
    entryType: 'earn',
    points: netPoints,
    isDemo: input.isDemo,
    // بلا order_id عمداً: كسب طلب الولاء وعكسه التناسبي يحسبان
    // حركات earn المرتبطة بالطلب، ومكافأة الإحالة ليست كسب طلب.
    orderId: null,
    orderNumber: input.orderNumber,
    expiresAt: new Date(
      input.now.getTime() + input.rewardExpiryDays * 86_400_000,
    ),
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: input.isDemo
      ? 'مكافأة إحالة تجريبية موسومة (نقاط داخل النظام فقط، ليست مالاً)'
      : 'مكافأة إحالة (نقاط ولاء داخل النظام فقط، لا نقد ولا تحويل)',
    idempotencyKey: `referral:loyalty-earn:${input.referralId}:${input.party}`,
    metadata: {
      kind: 'referral_reward',
      referralId: input.referralId,
      party: input.party,
      grossPoints: input.grossPoints,
      debtOffset,
      scope: input.scope,
    },
    now: input.now,
  });
  return { creditedPoints: netPoints, loyaltyEntryId: entryId };
}

/**
 * تقييم استحقاق إحالة من طلب مكتمل، داخل معاملة الحدث نفسه
 * (تسليم/تحصيل/اعتماد تحويل) أو تقييم إدارة صريح. إعادة
 * الإرسال والتزامن بلا ازدواج: قفل صف الإحالة وحالة earned
 * تعيد النتيجة نفسها، وunique على الطلب المؤهل في القاعدة.
 */
export async function earnReferralForOrder(
  tx: Tx,
  input: {
    orderId: string;
    now: Date;
    actorUserId?: string | null;
    actorRole?: string | null;
  },
): Promise<{
  status: 'earned' | 'already_earned' | 'not_eligible' | 'no_referral' | 'expired';
  reason?: string;
  referralId?: string;
  referrerPoints?: number;
  refereePoints?: number;
}> {
  const order = await loadQualifyingOrder(tx, input.orderId);
  if (!order) return { status: 'no_referral', reason: 'order_not_found' };
  const referralRef = await tx.referral.findUnique({
    where: { refereeId: order.customerId },
    select: { id: true },
  });
  if (!referralRef) return { status: 'no_referral', reason: 'customer_not_referred' };
  await tx.$queryRaw`SELECT "id" FROM "referrals" WHERE "id" = ${referralRef.id} FOR UPDATE`;
  const referral = await tx.referral.findUniqueOrThrow({
    where: { id: referralRef.id },
  });
  if (referral.status === 'earned') {
    return {
      status: referral.qualifyingOrderId === order.id
        ? 'already_earned' : 'not_eligible',
      reason: referral.qualifyingOrderId === order.id
        ? 'already_earned_for_this_order' : 'already_earned_for_another_order',
      referralId: referral.id,
      referrerPoints: referral.snapshotReferrerPoints ?? undefined,
      refereePoints: referral.snapshotRefereePoints ?? undefined,
    };
  }
  if (referral.status !== 'pending') {
    return { status: 'not_eligible', reason: `referral_${referral.status}`, referralId: referral.id };
  }
  if (input.now.getTime() > referral.expiresAt.getTime()) {
    await expireReferral(tx, referral, input);
    return { status: 'expired', reason: 'attribution_window_expired', referralId: referral.id };
  }
  if (order.status === 'cancelled') {
    return { status: 'not_eligible', reason: 'order_cancelled', referralId: referral.id };
  }
  if (!order.delivered) {
    return { status: 'not_eligible', reason: 'not_delivered', referralId: referral.id };
  }
  if (!order.paidInFull) {
    return {
      status: 'not_eligible',
      reason: order.paymentMethod === 'manual_transfer'
        ? 'transfer_not_approved' : 'cod_not_fully_collected',
      referralId: referral.id,
    };
  }
  const rules = await lockReferralRulesShare(tx);
  if (!rules.isEnabled) {
    return { status: 'not_eligible', reason: 'referral_disabled', referralId: referral.id };
  }
  if (rules.scope !== referral.scope) {
    return { status: 'not_eligible', reason: 'referral_scope_changed', referralId: referral.id };
  }
  if (order.itemsPayableYer < rules.minQualifyingOrderYer) {
    return {
      status: 'not_eligible',
      reason: 'below_min_qualifying_order',
      referralId: referral.id,
    };
  }

  // لقطة قواعد وقت الاستحقاق: تعديل لاحق لا يغيّر مكافأة مستحقة.
  const snapshot = {
    referrerPoints: rules.referrerRewardPoints,
    refereePoints: rules.refereeRewardPoints,
    minOrderYer: rules.minQualifyingOrderYer,
    rewardExpiryDays: rules.rewardExpiryDays,
    rulesVersion: rules.version,
  };
  const parties = [
    { party: 'referrer' as const, customerId: referral.referrerId, points: snapshot.referrerPoints },
    { party: 'referee' as const, customerId: referral.refereeId, points: snapshot.refereePoints },
  ];
  // ترتيب قفل حسابي الولاء بمعرّف العميل حتى لا جمود تزامن.
  for (const party of [...parties].sort((a, b) => a.customerId.localeCompare(b.customerId))) {
    await lockLoyaltyAccount(tx, party.customerId);
  }
  for (const party of parties) {
    const credited = await creditReferralPoints(tx, {
      referralId: referral.id,
      customerId: party.customerId,
      party: party.party,
      grossPoints: party.points,
      isDemo: referral.isDemo,
      scope: referral.scope,
      orderNumber: order.orderNumber,
      rewardExpiryDays: snapshot.rewardExpiryDays,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      now: input.now,
    });
    await tx.referralLedgerEntry.create({
      data: {
        id: randomUUID(),
        referralId: referral.id,
        customerId: party.customerId,
        party: party.party,
        entryType: 'earned',
        points: party.points,
        creditedPoints: credited.creditedPoints,
        isDemo: referral.isDemo,
        orderId: order.id,
        orderNumber: order.orderNumber,
        loyaltyEntryId: credited.loyaltyEntryId,
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole ?? null,
        reason: referral.isDemo
          ? 'استحقاق مكافأة إحالة تجريبية موسومة بعد طلب مؤهل مكتمل'
          : 'استحقاق مكافأة إحالة بعد طلب مؤهل مكتمل',
        idempotencyKey: `referral:earned:${referral.id}:${party.party}`,
        metadata: {
          scope: referral.scope,
          itemsPayableYer: order.itemsPayableYer,
          paymentMethod: order.paymentMethod,
          snapshot,
        },
        createdAt: input.now,
      },
    });
    await notifyReferral(tx, {
      userId: party.customerId,
      type: 'referral_reward_earned',
      titleAr: referral.isDemo
        ? `كسبت ${credited.creditedPoints} نقطة إحالة تجريبية موسومة (ليست مالاً حقيقياً)`
        : `كسبت ${credited.creditedPoints} نقطة إحالة من طلب مؤهل مكتمل`,
      titleEn: `You earned ${credited.creditedPoints} referral points`,
      dedupeKey: `outbox:referral-earned:${referral.id}:${party.party}`,
      now: input.now,
    });
  }
  await tx.referral.update({
    where: { id: referral.id },
    data: {
      status: 'earned',
      qualifyingOrderId: order.id,
      qualifyingOrderNumber: order.orderNumber,
      earnedAt: input.now,
      snapshotReferrerPoints: snapshot.referrerPoints,
      snapshotRefereePoints: snapshot.refereePoints,
      snapshotMinOrderYer: snapshot.minOrderYer,
      snapshotRewardExpiryDays: snapshot.rewardExpiryDays,
      snapshotRulesVersion: snapshot.rulesVersion,
      updatedAt: input.now,
    },
  });
  await auditReferral(tx, {
    entityType: 'referral', entityId: referral.id,
    action: 'referral_earned',
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: referral.isDemo
      ? 'استحقاق إحالة تجريبي موسوم بعد طلب مؤهل مكتمل فعلياً'
      : 'استحقاق إحالة بعد طلب مؤهل مكتمل فعلياً',
    metadata: {
      orderId: order.id, orderNumber: order.orderNumber,
      itemsPayableYer: order.itemsPayableYer, snapshot,
      isDemo: referral.isDemo,
    },
    now: input.now,
  });
  return {
    status: 'earned',
    referralId: referral.id,
    referrerPoints: snapshot.referrerPoints,
    refereePoints: snapshot.refereePoints,
  };
}

async function expireReferral(
  tx: Tx,
  referral: { id: string; refereeId: string; isDemo: boolean; scope: string },
  input: { now: Date; actorUserId?: string | null; actorRole?: string | null },
): Promise<void> {
  const updated = await tx.referral.updateMany({
    where: { id: referral.id, status: 'pending' },
    data: { status: 'expired', updatedAt: input.now },
  });
  if (updated.count === 0) return;
  await tx.referralLedgerEntry.create({
    data: {
      id: randomUUID(),
      referralId: referral.id,
      customerId: referral.refereeId,
      party: 'referee',
      entryType: 'expired',
      points: 0,
      creditedPoints: 0,
      isDemo: referral.isDemo,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      reason: 'انتهت مهلة النسب بلا طلب مؤهل مكتمل فلا مكافأة',
      idempotencyKey: `referral:expired:${referral.id}`,
      metadata: { scope: referral.scope },
      createdAt: input.now,
    },
  });
  await auditReferral(tx, {
    entityType: 'referral', entityId: referral.id,
    action: 'referral_expired',
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: 'انتهت مهلة النسب بلا طلب مؤهل مكتمل',
    metadata: { scope: referral.scope, isDemo: referral.isDemo },
    now: input.now,
  });
}

/** فحص انتهاء نسب معلّقة مستحقة (مشرف صريح، لا مال يتحرك). */
export async function expireDueReferrals(
  tx: Tx,
  input: {
    now: Date;
    limit?: number;
    actorUserId?: string | null;
    actorRole?: string | null;
  },
): Promise<{ scanned: number; expired: number }> {
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 1000);
  const due = await tx.referral.findMany({
    where: { status: 'pending', expiresAt: { lte: input.now } },
    orderBy: { seq: 'asc' },
    take: limit,
    select: { id: true, refereeId: true, isDemo: true, scope: true },
  });
  let expired = 0;
  for (const referral of due) {
    await tx.$queryRaw`SELECT "id" FROM "referrals" WHERE "id" = ${referral.id} FOR UPDATE`;
    const fresh = await tx.referral.findUniqueOrThrow({ where: { id: referral.id } });
    if (fresh.status !== 'pending' || fresh.expiresAt.getTime() > input.now.getTime()) continue;
    await expireReferral(tx, fresh, input);
    expired += 1;
  }
  return { scanned: due.length, expired };
}

/**
 * عكس استحقاق إحالة بقيود عكسية لا حذف: نقاط الولاء تُعكس بحد
 * الرصيد والفائض دين موثق يغطيه كسب لاحق (كما عكس كسب الولاء).
 * إعادة العكس آمنة: حالة reversed تعيد بلا قيود ثانية.
 */
export async function reverseReferral(
  tx: Tx,
  input: {
    referralId: string;
    reason: string;
    source: string;
    now: Date;
    actorUserId?: string | null;
    actorRole?: string | null;
  },
): Promise<{ status: 'reversed' | 'already_reversed' | 'not_earned'; referralId: string }> {
  await tx.$queryRaw`SELECT "id" FROM "referrals" WHERE "id" = ${input.referralId} FOR UPDATE`;
  const referral = await tx.referral.findUniqueOrThrow({
    where: { id: input.referralId },
  });
  if (referral.status === 'reversed') {
    return { status: 'already_reversed', referralId: referral.id };
  }
  if (referral.status !== 'earned') {
    return { status: 'not_earned', referralId: referral.id };
  }
  const earnedEntries = await tx.referralLedgerEntry.findMany({
    where: { referralId: referral.id, entryType: 'earned' },
    orderBy: { seq: 'asc' },
  });
  for (const entry of [...earnedEntries].sort(
    (a, b) => a.customerId.localeCompare(b.customerId),
  )) {
    await lockLoyaltyAccount(tx, entry.customerId);
    const balances = await loyaltyBalances(tx, entry.customerId);
    const balance = entry.isDemo ? balances.demo : balances.real;
    const target = entry.creditedPoints;
    const actual = Math.min(target, Math.max(0, balance));
    const unrecovered = target - actual;
    let loyaltyEntryId: string | null = null;
    if (actual > 0) {
      const appended = await appendLoyaltyEntry(tx, {
        customerId: entry.customerId,
        entryType: 'reversal',
        points: -actual,
        isDemo: entry.isDemo,
        orderId: null,
        orderNumber: referral.qualifyingOrderNumber,
        reason: input.reason,
        idempotencyKey: `referral:loyalty-reversal:${referral.id}:${entry.party}`,
        metadata: {
          kind: 'referral_reward_reversal',
          referralId: referral.id,
          party: entry.party,
          clawbackTargetPoints: target,
          unrecoveredPoints: unrecovered,
          scope: referral.scope,
          source: input.source,
        },
        now: input.now,
      });
      loyaltyEntryId = appended.entryId;
    } else if (unrecovered > 0) {
      // رصيد صفر: حركة كسب صفرية تحمل الدين الموثق كما في الولاء.
      const appended = await appendLoyaltyEntry(tx, {
        customerId: entry.customerId,
        entryType: 'earn',
        points: 0,
        isDemo: entry.isDemo,
        orderId: null,
        orderNumber: referral.qualifyingOrderNumber,
        earnBaseYer: 0,
        expiresAt: new Date(input.now.getTime() + 86_400_000),
        reason: input.reason,
        idempotencyKey: `referral:loyalty-reversal:${referral.id}:${entry.party}`,
        metadata: {
          kind: 'referral_reward_reversal_debt_only',
          referralId: referral.id,
          party: entry.party,
          clawbackTargetPoints: target,
          unrecoveredPoints: unrecovered,
          grossPoints: 0,
          scope: referral.scope,
          source: input.source,
        },
        now: input.now,
      });
      loyaltyEntryId = appended.entryId;
    }
    await tx.referralLedgerEntry.create({
      data: {
        id: randomUUID(),
        referralId: referral.id,
        customerId: entry.customerId,
        party: entry.party,
        entryType: 'reversed',
        points: -entry.points,
        creditedPoints: -actual,
        isDemo: entry.isDemo,
        orderId: referral.qualifyingOrderId,
        orderNumber: referral.qualifyingOrderNumber,
        loyaltyEntryId,
        reversalOfId: entry.id,
        actorUserId: input.actorUserId ?? null,
        actorRole: input.actorRole ?? null,
        reason: input.reason,
        idempotencyKey: `referral:reversed:${referral.id}:${entry.party}`,
        metadata: {
          scope: referral.scope,
          source: input.source,
          unrecoveredPoints: unrecovered,
        },
        createdAt: input.now,
      },
    });
    await notifyReferral(tx, {
      userId: entry.customerId,
      type: 'referral_reward_reversed',
      titleAr: 'عُكست نقاط مكافأة إحالة لأن الطلب المؤهل لم يعد مؤهلاً',
      titleEn: 'Referral reward points were reversed because the qualifying order no longer qualifies',
      dedupeKey: `outbox:referral-reversed:${referral.id}:${entry.party}`,
      now: input.now,
    });
  }
  await tx.referral.update({
    where: { id: referral.id },
    data: {
      status: 'reversed',
      reversedAt: input.now,
      reversalReason: input.reason,
      updatedAt: input.now,
    },
  });
  await auditReferral(tx, {
    entityType: 'referral', entityId: referral.id,
    action: 'referral_reversed',
    actorUserId: input.actorUserId ?? null,
    actorRole: input.actorRole ?? null,
    reason: input.reason,
    metadata: {
      source: input.source,
      orderId: referral.qualifyingOrderId,
      isDemo: referral.isDemo,
    },
    now: input.now,
  });
  return { status: 'reversed', referralId: referral.id };
}

/**
 * عكس عند إلغاء الطلب المؤهل نفسه داخل معاملة الإلغاء.
 * طلب مسلّم نهائي في آلة الحالات الحالية فلا إلغاء بعد استحقاق
 * عبر API، والخطاف دفاعي لأي مسار إلغاء مستقبلي/انتهاء دفع.
 */
export async function reverseReferralForCancelledOrder(
  tx: Tx,
  input: {
    orderId: string;
    now: Date;
    actorUserId?: string | null;
    actorRole?: string | null;
    reason: string;
  },
): Promise<void> {
  const referral = await tx.referral.findUnique({
    where: { qualifyingOrderId: input.orderId },
    select: { id: true, status: true },
  });
  if (!referral || referral.status !== 'earned') return;
  await reverseReferral(tx, {
    referralId: referral.id,
    reason: input.reason,
    source: 'order_cancelled',
    now: input.now,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });
}

/**
 * عكس عند تنفيذ استرداد (اكتمال الإرجاع مالياً) يهبط بصافي
 * عناصر الطلب المؤهل تحت حد اللقطة، داخل معاملة التنفيذ نفسها.
 * استرداد جزئي يبقي الصافي فوق الحد لا يعكس — قرار معلن موثق.
 */
export async function reverseReferralForRefund(
  tx: Tx,
  input: {
    orderId: string;
    refundId: string;
    now: Date;
    actorUserId?: string | null;
    actorRole?: string | null;
  },
): Promise<void> {
  const referral = await tx.referral.findUnique({
    where: { qualifyingOrderId: input.orderId },
  });
  if (!referral || referral.status !== 'earned') return;
  const order = await loadQualifyingOrder(tx, input.orderId);
  if (!order) return;
  const executed = await tx.refund.findMany({
    where: { orderId: input.orderId, status: 'EXECUTED' },
    select: { itemsAmountYer: true, amountYer: true, deliveryFeeAmountYer: true },
  });
  const refundedItemsYer = executed.reduce(
    (sum, r) => sum + (r.itemsAmountYer
      ?? Math.max(0, r.amountYer - r.deliveryFeeAmountYer)),
    0,
  );
  const netItemsYer = order.itemsPayableYer - refundedItemsYer;
  if (netItemsYer >= (referral.snapshotMinOrderYer ?? 0)) return;
  await reverseReferral(tx, {
    referralId: referral.id,
    reason: 'نُفّذ استرداد/إرجاع هبط بصافي الطلب المؤهل تحت حد الاستحقاق فعُكست مكافأة الإحالة بقيود عكسية',
    source: `refund_executed:${input.refundId}`,
    now: input.now,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
  });
}
