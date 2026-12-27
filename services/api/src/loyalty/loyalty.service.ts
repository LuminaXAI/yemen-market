import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  LOYALTY_RULES_ID,
  LoyaltyReject,
  LoyaltyRulesRow,
  appendLoyaltyEntry,
  ensureLoyaltyRules,
  evaluateRedeem,
  expireDueLoyaltyPoints,
  lockLoyaltyAccount,
  loyaltyBalances,
  loyaltyLots,
  loyaltyScopeIsDemo,
  maxRedeemPoints,
  scopeAppliesToCustomer,
} from './loyalty-ledger';

/**
 * الدفعة 39: خدمة ولاء ونقاط ومحفظة مكافآت.
 * القواعد معطّلة افتراضياً بنطاق تجريبي موسوم؛ تفعيل النطاق
 * الحقيقي للمالك وحده بتأكيد صريح وسبب موثق (قرار شهاب).
 * الرصيد مشتق من الدفتر الإلحاقي مفصولاً تجريبي/حقيقي،
 * والنقاط ليست مالاً حقيقياً ما دامت تجريبية أو معطّلة.
 */

type Tx = Prisma.TransactionClient;
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };
const ENTRY_TYPES = ['earn', 'redeem', 'expire', 'reversal', 'admin_adjust'];
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function forbidden(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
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
function reqReason(dto: Record<string, unknown>, min = 3): string {
  const value = dto.reason;
  if (typeof value !== 'string' || value.trim().length < min
    || value.trim().length > 500) {
    throw bad(
      'REASON_REQUIRED',
      `سبب موثق مطلوب (${min}–500 حرف)`,
      `A documented reason is required (${min}-500 chars)`,
    );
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
    throw bad(
      'INVALID_NUMBER',
      `حقل ${key} عدد صحيح بين ${min} و${max}`,
      `${key} must be an integer between ${min} and ${max}`,
    );
  }
  return value as number;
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
  throw bad(
    'INVALID_SCOPE_FILTER',
    'نطاق الفلتر: all أو demo أو real فقط',
    'Scope filter must be all, demo, or real',
  );
}

export function presentLoyaltyRules(rules: LoyaltyRulesRow) {
  return {
    isEnabled: rules.isEnabled,
    scope: rules.scope,
    isDemo: loyaltyScopeIsDemo(rules.scope),
    earnPerYer: rules.earnPerYer,
    redeemYerPerPoint: rules.redeemYerPerPoint,
    minRedeemPoints: rules.minRedeemPoints,
    redeemStepPoints: rules.redeemStepPoints,
    maxRedeemPercent: rules.maxRedeemPercent,
    maxEarnPointsPerOrder: rules.maxEarnPointsPerOrder,
    expiryDays: rules.expiryDays,
    earnOnCod: rules.earnOnCod,
    earnOnManualTransfer: rules.earnOnManualTransfer,
    version: rules.version,
    updatedByUserId: rules.updatedByUserId,
    updatedReason: rules.updatedReason,
    updatedAt: rules.updatedAt.toISOString(),
    roundingAr:
      'الكسب: نقطة لكل مبلغ معلن من قيمة العناصر المدفوعة بعد خصمي الكوبون والنقاط، تقريب للأسفل وبلا رسم توصيل. الاستبدال: قيمة معلنة للنقطة وبمضاعفات خطوة معلنة وبسقف نسبة من العناصر بعد الكوبون.',
    roundingEn:
      'Earn: one point per declared amount of paid items after coupon and points discounts, floored, excluding delivery fee. Redeem: declared YER per point, in declared steps, capped by percent of items after coupon.',
    disclaimerAr: !rules.isEnabled
      ? 'برنامج النقاط معطّل حالياً: لا كسب ولا استبدال، والنقاط ليست مالاً حقيقياً'
      : rules.scope === 'demo'
        ? 'نطاق تجريبي موسوم: النقاط تجريبية لحسابات تجريبية فقط وليست مالاً حقيقياً ولا تُصرف نقداً'
        : 'نقاط ولاء حقيقية مفعّلة بقرار موثق: خصم عند الإتمام فقط ولا تُصرف نقداً',
    disclaimerEn: !rules.isEnabled
      ? 'The points program is disabled: no earning or redeeming, and points are not real money'
      : rules.scope === 'demo'
        ? 'Labeled demo scope: demo points for demo accounts only, not real money and never cashable'
        : 'Real loyalty points enabled by documented decision: checkout discount only, never cashable',
  };
}

const ENTRY_LABELS: Record<string, { ar: string; en: string }> = {
  earn: { ar: 'كسب من طلب', en: 'Earned from order' },
  redeem: { ar: 'استبدال خصماً', en: 'Redeemed as discount' },
  expire: { ar: 'انتهاء صلاحية', en: 'Expired' },
  reversal: { ar: 'عكس/إعادة', en: 'Reversal/restore' },
  admin_adjust: { ar: 'تعديل إدارة بسبب موثق', en: 'Admin adjustment with reason' },
};

function presentEntry(row: {
  id: string; entryType: string; points: number; isDemo: boolean;
  orderId: string | null; orderNumber: string | null;
  refundId: string | null; discountYer: number | null;
  earnBaseYer: number | null; expiresAt: Date | null;
  actorRole: string | null; reason: string | null; createdAt: Date;
  customerId?: string; actorUserId?: string | null;
}, admin = false) {
  return {
    id: row.id,
    entryType: row.entryType,
    labelAr: ENTRY_LABELS[row.entryType]?.ar ?? row.entryType,
    labelEn: ENTRY_LABELS[row.entryType]?.en ?? row.entryType,
    points: row.points,
    isDemo: row.isDemo,
    scope: row.isDemo ? 'demo' : 'real',
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    refundId: row.refundId,
    discountYer: row.discountYer,
    earnBaseYer: row.earnBaseYer,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    actorRole: row.actorRole,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
    ...(admin
      ? { customerId: row.customerId, actorUserId: row.actorUserId ?? null }
      : {}),
  };
}

async function auditLoyalty(
  tx: Tx,
  input: {
    entityType: string; entityId: string; action: string;
    actor: { userId: string; role: string };
    reason?: string | null;
    before?: unknown; after?: unknown;
    metadata?: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  await tx.loyaltyAuditLog.create({
    data: {
      id: randomUUID(),
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      reason: input.reason ?? null,
      before: (input.before ?? null) as Prisma.InputJsonValue,
      after: (input.after ?? null) as Prisma.InputJsonValue,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      at: input.now,
    },
  });
}

@Injectable()
export class LoyaltyService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- عميل ----------

  async customerWallet(actor: AuthPrincipal) {
    return this.prisma.$transaction(async (tx) => {
      const rules = await ensureLoyaltyRules(tx);
      const balances = await loyaltyBalances(tx, actor.userId);
      const activeIsDemo = loyaltyScopeIsDemo(rules.scope);
      const lots = await loyaltyLots(tx, actor.userId, activeIsDemo);
      const soon = Date.now() + 30 * 86_400_000;
      const expiringSoonPoints = lots
        .filter((lot) => lot.expiresAt && lot.expiresAt.getTime() <= soon)
        .reduce((sum, lot) => sum + lot.remaining, 0);
      return {
        rules: presentLoyaltyRules(rules),
        appliesToYou: rules.isEnabled
          && scopeAppliesToCustomer(rules.scope, actor.isDemo),
        customerIsDemo: actor.isDemo,
        balanceDemoPoints: balances.demo,
        balanceRealPoints: balances.real,
        balancePoints: activeIsDemo ? balances.demo : balances.real,
        expiringSoonPoints,
        nextExpiryAt: lots.find((lot) => lot.expiresAt)?.expiresAt
          ?.toISOString() ?? null,
        lots: lots.slice(0, 50).map((lot) => ({
          points: lot.remaining,
          expiresAt: lot.expiresAt?.toISOString() ?? null,
          isDemo: activeIsDemo,
        })),
        noteAr:
          'الرصيد مشتق من دفتر حركات إلحاقي لا يُعدَّل، والتجريبي منفصل عن الحقيقي، والنقاط خصم عند الإتمام فقط لا مال يُصرف',
        noteEn:
          'Balance is derived from an append-only ledger, demo is separate from real, and points are a checkout discount only, never cash',
      };
    });
  }

  async customerEntries(
    actor: AuthPrincipal,
    query: Record<string, unknown>,
  ) {
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const type = query.type === undefined || query.type === ''
      ? undefined : String(query.type);
    if (type && !ENTRY_TYPES.includes(type)) {
      throw bad(
        'INVALID_ENTRY_TYPE_FILTER',
        'نوع الحركة غير صالح',
        'Invalid entry type filter',
      );
    }
    // عزل خادمي: حركات صاحب الحساب وحده مهما أُرسل في الفلاتر.
    const where: Prisma.LoyaltyLedgerEntryWhereInput = {
      customerId: actor.userId,
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
      ...(type ? { entryType: type } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.loyaltyLedgerEntry.count({ where }),
      this.prisma.loyaltyLedgerEntry.findMany({
        where,
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      entries: rows.map((row) => presentEntry(row)),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /** معاينة استبدال بلا استهلاك: أقصى نقاط وخصمها لقيمة عناصر معلنة. */
  async customerPreview(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, ['itemsAfterCouponYer', 'requestedPoints']);
    const itemsAfterCouponYer = optInt(dto, 'itemsAfterCouponYer', 0, 1_000_000_000);
    if (itemsAfterCouponYer === undefined) {
      throw bad(
        'ITEMS_AMOUNT_REQUIRED',
        'قيمة العناصر بعد الكوبون مطلوبة للمعاينة',
        'Items amount after coupon is required for preview',
      );
    }
    const requestedPoints = optInt(dto, 'requestedPoints', 0, 1_000_000_000);
    return this.prisma.$transaction(async (tx) => {
      const rules = await ensureLoyaltyRules(tx);
      const balances = await loyaltyBalances(tx, actor.userId);
      const isDemo = loyaltyScopeIsDemo(rules.scope);
      const balance = isDemo ? balances.demo : balances.real;
      const applies = rules.isEnabled
        && scopeAppliesToCustomer(rules.scope, actor.isDemo);
      const maxPoints = applies
        ? maxRedeemPoints(rules, itemsAfterCouponYer, balance)
        : 0;
      let requested: { points: number; discountYer: number } | null = null;
      let rejection: { code: string; messageAr: string; messageEn: string } | null = null;
      if (requestedPoints && requestedPoints > 0) {
        try {
          const evaluated = evaluateRedeem({
            rules,
            customerIsDemo: actor.isDemo,
            requestedPoints,
            itemsAfterCouponYer,
            balance,
          });
          requested = {
            points: evaluated.points,
            discountYer: evaluated.discountYer,
          };
        } catch (error) {
          if (error instanceof LoyaltyReject) {
            rejection = {
              code: error.code,
              messageAr: error.messageAr,
              messageEn: error.messageEn,
            };
          } else throw error;
        }
      }
      return {
        rules: presentLoyaltyRules(rules),
        appliesToYou: applies,
        balancePoints: balance,
        balanceDemoPoints: balances.demo,
        balanceRealPoints: balances.real,
        itemsAfterCouponYer,
        maxPoints,
        maxDiscountYer: maxPoints * rules.redeemYerPerPoint,
        requested,
        rejection,
      };
    });
  }

  // ---------- إدارة ----------

  async adminRules() {
    const rules = await this.prisma.$transaction(
      (tx) => ensureLoyaltyRules(tx),
    );
    return presentLoyaltyRules(rules);
  }

  async updateRules(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, [
      'isEnabled', 'scope', 'earnPerYer', 'redeemYerPerPoint',
      'minRedeemPoints', 'redeemStepPoints', 'maxRedeemPercent',
      'maxEarnPointsPerOrder', 'expiryDays', 'earnOnCod',
      'earnOnManualTransfer', 'version', 'reason',
      'confirmRealActivation',
    ]);
    const reason = reqReason(dto);
    const version = optInt(dto, 'version', 0, 1_000_000_000);
    if (version === undefined) {
      throw bad(
        'VERSION_REQUIRED',
        'إصدار القواعد مطلوب لمنع الكتابة فوق تعديل متزامن',
        'Rules version is required',
      );
    }
    const scope = dto.scope === undefined ? undefined : String(dto.scope);
    if (scope !== undefined && scope !== 'demo' && scope !== 'real') {
      throw bad('INVALID_LOYALTY_SCOPE', 'النطاق: demo أو real', 'Scope must be demo or real');
    }
    const patch = {
      isEnabled: optBool(dto, 'isEnabled'),
      scope,
      earnPerYer: optInt(dto, 'earnPerYer', 1, 1_000_000),
      redeemYerPerPoint: optInt(dto, 'redeemYerPerPoint', 1, 100_000),
      minRedeemPoints: optInt(dto, 'minRedeemPoints', 1, 1_000_000),
      redeemStepPoints: optInt(dto, 'redeemStepPoints', 1, 100_000),
      maxRedeemPercent: optInt(dto, 'maxRedeemPercent', 1, 100),
      maxEarnPointsPerOrder: optInt(dto, 'maxEarnPointsPerOrder', 1, 1_000_000),
      expiryDays: optInt(dto, 'expiryDays', 1, 3650),
      earnOnCod: optBool(dto, 'earnOnCod'),
      earnOnManualTransfer: optBool(dto, 'earnOnManualTransfer'),
    };
    const confirmReal = optBool(dto, 'confirmRealActivation') === true;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "loyalty_rules" ("id") VALUES (${LOYALTY_RULES_ID})
        ON CONFLICT ("id") DO NOTHING`;
      await tx.$queryRaw`
        SELECT "id" FROM "loyalty_rules"
        WHERE "id" = ${LOYALTY_RULES_ID} FOR UPDATE`;
      const current = await tx.loyaltyRules.findUniqueOrThrow({
        where: { id: LOYALTY_RULES_ID },
      }) as LoyaltyRulesRow;
      if (current.version !== version) {
        throw conflict(
          'LOYALTY_RULES_CHANGED',
          'تغيّرت قواعد الولاء أثناء التعديل؛ حدّث الصفحة وأعد المحاولة',
          'Loyalty rules changed concurrently; refresh and retry',
        );
      }
      const next = {
        isEnabled: patch.isEnabled ?? current.isEnabled,
        scope: patch.scope ?? current.scope,
        earnPerYer: patch.earnPerYer ?? current.earnPerYer,
        redeemYerPerPoint:
          patch.redeemYerPerPoint ?? current.redeemYerPerPoint,
        minRedeemPoints: patch.minRedeemPoints ?? current.minRedeemPoints,
        redeemStepPoints: patch.redeemStepPoints ?? current.redeemStepPoints,
        maxRedeemPercent: patch.maxRedeemPercent ?? current.maxRedeemPercent,
        maxEarnPointsPerOrder:
          patch.maxEarnPointsPerOrder ?? current.maxEarnPointsPerOrder,
        expiryDays: patch.expiryDays ?? current.expiryDays,
        earnOnCod: patch.earnOnCod ?? current.earnOnCod,
        earnOnManualTransfer:
          patch.earnOnManualTransfer ?? current.earnOnManualTransfer,
      };
      if (next.minRedeemPoints % next.redeemStepPoints !== 0) {
        throw bad(
          'LOYALTY_MIN_STEP_MISMATCH',
          'الحد الأدنى للاستبدال يجب أن يكون من مضاعفات خطوة الاستبدال',
          'Minimum redemption must be a multiple of the redemption step',
        );
      }
      const activatingReal = next.isEnabled && next.scope === 'real'
        && !(current.isEnabled && current.scope === 'real');
      const changingRealValues = current.isEnabled && current.scope === 'real'
        && JSON.stringify(next) !== JSON.stringify({
          isEnabled: current.isEnabled, scope: current.scope,
          earnPerYer: current.earnPerYer,
          redeemYerPerPoint: current.redeemYerPerPoint,
          minRedeemPoints: current.minRedeemPoints,
          redeemStepPoints: current.redeemStepPoints,
          maxRedeemPercent: current.maxRedeemPercent,
          maxEarnPointsPerOrder: current.maxEarnPointsPerOrder,
          expiryDays: current.expiryDays,
          earnOnCod: current.earnOnCod,
          earnOnManualTransfer: current.earnOnManualTransfer,
        });
      if ((activatingReal || changingRealValues)
        && actor.adminRole !== 'owner') {
        throw forbidden(
          'LOYALTY_REAL_OWNER_ONLY',
          'تفعيل نقاط الولاء الحقيقية أو تغيير قيمها قرار مالك موثق فقط',
          'Activating or changing real loyalty points is an owner-only documented decision',
        );
      }
      if (activatingReal && !confirmReal) {
        throw bad(
          'LOYALTY_REAL_CONFIRMATION_REQUIRED',
          'تفعيل النطاق الحقيقي يحتاج تأكيداً صريحاً confirmRealActivation مع سبب موثق بقرار شهاب',
          'Real scope activation requires explicit confirmRealActivation with a documented owner decision reason',
        );
      }
      const updated = await tx.loyaltyRules.update({
        where: { id: LOYALTY_RULES_ID },
        data: {
          ...next,
          version: { increment: 1 },
          updatedByUserId: actor.userId,
          updatedReason: reason,
          updatedAt: now,
        },
      }) as LoyaltyRulesRow;
      await auditLoyalty(tx, {
        entityType: 'loyalty_rules',
        entityId: LOYALTY_RULES_ID,
        action: activatingReal
          ? 'loyalty_real_activated' : 'loyalty_rules_updated',
        actor: { userId: actor.userId, role: actor.adminRole ?? actor.role },
        reason,
        before: presentLoyaltyRules(current),
        after: presentLoyaltyRules(updated),
        metadata: { activatingReal },
        now,
      });
      return presentLoyaltyRules(updated);
    }, TX_OPTIONS);
  }

  async adminReport(query: Record<string, unknown>) {
    const scope = scopeFilter(query.scope);
    const isDemoFilter = scope === 'all' ? undefined : scope === 'demo';
    const [rules, grouped, balances, expiring, platformCost, orders] =
      await Promise.all([
        this.prisma.$transaction((tx) => ensureLoyaltyRules(tx)),
        this.prisma.loyaltyLedgerEntry.groupBy({
          by: ['isDemo', 'entryType'],
          where: isDemoFilter === undefined ? {} : { isDemo: isDemoFilter },
          _sum: { points: true, discountYer: true },
          _count: { _all: true },
        }),
        this.prisma.loyaltyLedgerEntry.groupBy({
          by: ['isDemo'],
          _sum: { points: true },
        }),
        this.prisma.$queryRaw<{ points: number; lots: number }[]>`
          SELECT COALESCE(SUM(remaining), 0)::int AS points,
            COUNT(*)::int AS lots FROM (
            SELECT e."points" - COALESCE(SUM(c."points"), 0) AS remaining
            FROM "loyalty_ledger_entries" e
            LEFT JOIN "loyalty_lot_consumptions" c
              ON c."lot_entry_id" = e."id"
            WHERE e."points" > 0 AND e."expires_at" IS NOT NULL
              AND e."expires_at" <= now() + interval '30 days'
              AND (${scope} = 'all'
                OR (${scope} = 'demo' AND e."is_demo" = true)
                OR (${scope} = 'real' AND e."is_demo" = false))
            GROUP BY e."id", e."points"
            HAVING e."points" - COALESCE(SUM(c."points"), 0) > 0
          ) lots`,
        this.prisma.financialLedgerEntry.aggregate({
          where: { entryType: 'platform_loyalty_discount' },
          _sum: { amountYer: true },
          _count: { _all: true },
        }),
        this.prisma.order.aggregate({
          where: { loyaltyPointsRedeemed: { gt: 0 } },
          _count: { _all: true },
          _sum: { loyaltyPointsRedeemed: true, loyaltyDiscountYer: true },
        }),
      ]);
    return {
      rules: presentLoyaltyRules(rules),
      scope,
      outstandingDemoPoints:
        balances.find((b) => b.isDemo)?._sum.points ?? 0,
      outstandingRealPoints:
        balances.find((b) => !b.isDemo)?._sum.points ?? 0,
      byType: grouped.map((row) => ({
        scope: row.isDemo ? 'demo' : 'real',
        isDemo: row.isDemo,
        entryType: row.entryType,
        entries: row._count._all,
        points: row._sum.points ?? 0,
        discountYer: row._sum.discountYer ?? 0,
      })),
      expiringWithin30Days: {
        lots: Number(expiring[0]?.lots ?? 0),
        points: Number(expiring[0]?.points ?? 0),
      },
      platformLoyaltyDiscountCostYer:
        -(platformCost._sum.amountYer ?? 0),
      platformLoyaltyDiscountEntries: platformCost._count._all,
      ordersWithRedemption: orders._count._all,
      pointsRedeemedOnOrders: orders._sum.loyaltyPointsRedeemed ?? 0,
      loyaltyDiscountOnOrdersYer: orders._sum.loyaltyDiscountYer ?? 0,
      noteAr:
        'التجريبي منفصل عن الحقيقي في كل رقم، وخصم النقاط كلفة منصة لا ينقص مستحق بائع، والعمولة 0% افتراض صريح',
      noteEn:
        'Demo is separate from real in every figure; points discount is a platform cost and never reduces seller payables; commission stays an explicit 0% assumption',
    };
  }

  async adminAccounts(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const search = typeof query.search === 'string'
      ? query.search.trim().slice(0, 100) : '';
    const rows = await this.prisma.$queryRaw<{
      customer_id: string; name_ar: string | null; phone: string;
      is_demo: boolean; demo_points: number; real_points: number;
      entries: number; last_at: Date | null;
    }[]>`
      SELECT u."id" AS customer_id, u."name_ar", u."phone", u."is_demo",
        COALESCE(SUM(e."points") FILTER (WHERE e."is_demo"), 0)::int
          AS demo_points,
        COALESCE(SUM(e."points") FILTER (WHERE NOT e."is_demo"), 0)::int
          AS real_points,
        COUNT(e."id")::int AS entries, MAX(e."created_at") AS last_at
      FROM "users" u
      LEFT JOIN "loyalty_ledger_entries" e ON e."customer_id" = u."id"
      WHERE u."role" = 'customer'
        AND (${search} = '' OR u."phone" LIKE ${`%${search}%`}
          OR u."name_ar" ILIKE ${`%${search}%`} OR u."id" = ${search})
      GROUP BY u."id", u."name_ar", u."phone", u."is_demo"
      ORDER BY MAX(e."created_at") DESC NULLS LAST, u."created_at" ASC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
    const totalRows = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT COUNT(*)::int AS total FROM "users" u
      WHERE u."role" = 'customer'
        AND (${search} = '' OR u."phone" LIKE ${`%${search}%`}
          OR u."name_ar" ILIKE ${`%${search}%`} OR u."id" = ${search})`;
    return {
      accounts: rows.map((row) => ({
        customerId: row.customer_id,
        nameAr: row.name_ar,
        phoneMasked: row.phone.replace(/(\+9677)\d{4}(\d{2})$/, '$1••••$2'),
        isDemo: row.is_demo,
        balanceDemoPoints: Number(row.demo_points),
        balanceRealPoints: Number(row.real_points),
        entries: Number(row.entries),
        lastEntryAt: row.last_at?.toISOString() ?? null,
      })),
      page, pageSize,
      total: Number(totalRows[0]?.total ?? 0),
    };
  }

  async adminAccount(customerId: string, query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const user = await this.prisma.user.findFirst({
      where: { id: customerId, role: 'customer' },
      select: { id: true, nameAr: true, phone: true, isDemo: true },
    });
    if (!user) {
      throw notFound(
        'LOYALTY_ACCOUNT_NOT_FOUND',
        'حساب العميل غير موجود',
        'Customer account not found',
      );
    }
    const where: Prisma.LoyaltyLedgerEntryWhereInput = {
      customerId,
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
    };
    const [balances, total, rows] = await Promise.all([
      this.prisma.$transaction((tx) => loyaltyBalances(tx, customerId)),
      this.prisma.loyaltyLedgerEntry.count({ where }),
      this.prisma.loyaltyLedgerEntry.findMany({
        where, orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
    ]);
    return {
      customerId: user.id,
      nameAr: user.nameAr,
      phoneMasked: user.phone.replace(/(\+9677)\d{4}(\d{2})$/, '$1••••$2'),
      isDemo: user.isDemo,
      balanceDemoPoints: balances.demo,
      balanceRealPoints: balances.real,
      entries: rows.map((row) => presentEntry(row, true)),
      page, pageSize, total,
    };
  }

  async adminAdjust(
    actor: AuthPrincipal,
    customerId: string,
    input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['points', 'scope', 'reason', 'idempotencyKey']);
    const reason = reqReason(dto);
    const points = dto.points;
    if (!Number.isInteger(points) || points === 0
      || Math.abs(points as number) > 100_000) {
      throw bad(
        'LOYALTY_ADJUST_POINTS_INVALID',
        'نقاط التعديل عدد صحيح غير صفري بحد 100000',
        'Adjustment points must be a nonzero integer within 100000',
      );
    }
    const scope = String(dto.scope ?? '');
    if (scope !== 'demo' && scope !== 'real') {
      throw bad('INVALID_LOYALTY_SCOPE', 'النطاق: demo أو real', 'Scope must be demo or real');
    }
    const key = typeof dto.idempotencyKey === 'string'
      ? dto.idempotencyKey.trim() : '';
    if (!IDEMPOTENCY_PATTERN.test(key)) {
      throw bad(
        'IDEMPOTENCY_KEY_REQUIRED',
        'مفتاح عدم تكرار صالح مطلوب لتعديل النقاط (8–128 حرفاً)',
        'A valid idempotency key is required for points adjustment',
      );
    }
    const now = new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.findFirst({
          where: { id: customerId, role: 'customer' },
          select: { id: true, isDemo: true },
        });
        if (!user) {
          throw notFound(
            'LOYALTY_ACCOUNT_NOT_FOUND',
            'حساب العميل غير موجود',
            'Customer account not found',
          );
        }
        const rules = await ensureLoyaltyRules(tx);
        if (scope === 'real') {
          if (actor.adminRole !== 'owner') {
            throw forbidden(
              'LOYALTY_REAL_OWNER_ONLY',
              'تعديل نقاط حقيقية للمالك وحده بسبب موثق',
              'Adjusting real points is owner-only with a documented reason',
            );
          }
          if (!rules.isEnabled || rules.scope !== 'real' || user.isDemo) {
            throw conflict(
              'LOYALTY_REAL_NOT_ACTIVE',
              'النقاط الحقيقية غير مفعّلة لهذا الحساب؛ لا تعديل حقيقي قبل تفعيل موثق لحساب غير تجريبي',
              'Real points are not active for this account',
            );
          }
        } else if (rules.scope !== 'demo' || !user.isDemo) {
          throw conflict(
            'LOYALTY_DEMO_SCOPE_MISMATCH',
            'تعديل تجريبي موسوم لحساب تجريبي وفي نطاق تجريبي فقط',
            'Demo adjustment is only for demo accounts in demo scope',
          );
        }
        await lockLoyaltyAccount(tx, customerId);
        const { entryId, created } = await appendLoyaltyEntry(tx, {
          customerId,
          entryType: 'admin_adjust',
          points: points as number,
          isDemo: scope === 'demo',
          expiresAt: (points as number) > 0
            ? new Date(now.getTime() + rules.expiryDays * 86_400_000)
            : null,
          actorUserId: actor.userId,
          actorRole: actor.adminRole ?? actor.role,
          reason,
          idempotencyKey: `loyalty:admin-adjust:${key}`,
          metadata: { scope },
          now,
        });
        if (created) {
          await auditLoyalty(tx, {
            entityType: 'loyalty_account',
            entityId: customerId,
            action: 'loyalty_admin_adjust',
            actor: { userId: actor.userId, role: actor.adminRole ?? actor.role },
            reason,
            metadata: { points, scope, entryId },
            now,
          });
        }
        const balances = await loyaltyBalances(tx, customerId);
        return {
          entryId,
          created,
          idempotentReplay: !created,
          points,
          scope,
          isDemo: scope === 'demo',
          balanceDemoPoints: balances.demo,
          balanceRealPoints: balances.real,
        };
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof LoyaltyReject) {
        throw bilingualError(
          error.status as HttpStatus, error.code,
          error.messageAr, error.messageEn,
        );
      }
      throw error;
    }
  }

  /** فحص انتهاء بطلب مشرف صريح (والجدولة تستدعي المنطق نفسه). */
  async adminExpireDue(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, ['scope', 'reason']);
    const scope = scopeFilter(dto.scope);
    const reason = typeof dto.reason === 'string' && dto.reason.trim()
      ? dto.reason.trim().slice(0, 500)
      : 'فحص انتهاء نقاط بطلب مشرف';
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const result = await expireDueLoyaltyPoints(tx, {
        now,
        scope,
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
      });
      await auditLoyalty(tx, {
        entityType: 'loyalty_rules',
        entityId: LOYALTY_RULES_ID,
        action: 'loyalty_expiry_run',
        actor: { userId: actor.userId, role: actor.adminRole ?? actor.role },
        reason,
        metadata: { scope, ...result },
        now,
      });
      return { scope, ...result };
    }, TX_OPTIONS);
  }

  /** انتهاء مجدول بفاعل نظام (الدفعة 37) — بلا مال تلقائي. */
  async scheduledExpireDue(scope: 'all' | 'demo' | 'real') {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const result = await expireDueLoyaltyPoints(tx, {
        now,
        scope,
        actorUserId: 'system-scheduler',
        actorRole: 'system/scheduler',
      });
      await auditLoyalty(tx, {
        entityType: 'loyalty_rules',
        entityId: LOYALTY_RULES_ID,
        action: 'loyalty_expiry_scheduled',
        actor: { userId: 'system-scheduler', role: 'system/scheduler' },
        reason: 'انتهاء نقاط مجدول عبر كتالوج الدفعة 37 (معطّل افتراضياً)',
        metadata: { scope, ...result },
        now,
      });
      return result;
    }, TX_OPTIONS);
  }

  async adminAudit(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const [total, rows] = await Promise.all([
      this.prisma.loyaltyAuditLog.count(),
      this.prisma.loyaltyAuditLog.findMany({
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      entries: rows.map((row) => ({
        id: row.id,
        entityType: row.entityType,
        entityId: row.entityId,
        action: row.action,
        actorUserId: row.actorUserId,
        actorRole: row.actorRole,
        reason: row.reason,
        metadata: row.metadata,
        at: row.at.toISOString(),
      })),
      page, pageSize, total,
    };
  }
}
