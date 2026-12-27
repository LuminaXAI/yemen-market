import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { maskPhone } from '../auth/security-shared';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { csvCell } from '../inventory/csv';
import {
  REFERRAL_RULES_ID,
  ReferralRulesRow,
  RiskSignal,
  auditReferral,
  earnReferralForOrder,
  ensureReferralCode,
  ensureReferralRules,
  expireDueReferrals,
  generateReferralCode,
  presentReferralRules,
  referralScopeApplies,
  reverseReferral,
} from './referral-ledger';

/**
 * الدفعة 45: خدمة إحالات — قواعد معطّلة/تجريبية افتراضياً،
 * رمز فريد ومشاركة، حالة مجملة للمُحيل بلا بيانات المُحال،
 * وإدارة بقواعد وحالات ومراجعة بشرية وتصدير آمن. التفعيل
 * الحقيقي للمالك وحده بتأكيد صريح وسبب موثق (قرار شهاب).
 */

type Tx = Prisma.TransactionClient;
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };
const STATUSES = ['pending', 'earned', 'reversed', 'expired'];
const REVIEW_STATUSES = ['none', 'needs_review', 'reviewed', 'dismissed'];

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

const STATUS_LABELS: Record<string, { ar: string; en: string }> = {
  pending: { ar: 'بانتظار أول طلب مؤهل مكتمل', en: 'Pending first qualifying completed order' },
  earned: { ar: 'مستحقة', en: 'Earned' },
  reversed: { ar: 'معكوسة بقيود عكسية', en: 'Reversed with reversing entries' },
  expired: { ar: 'منتهية بلا طلب مؤهل', en: 'Expired without a qualifying order' },
};

function signalsOf(value: unknown): RiskSignal[] {
  return Array.isArray(value) ? (value as RiskSignal[]) : [];
}

@Injectable()
export class ReferralsService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- عميل ----------

  /**
   * قسم إحالات العميل: رمزه ورابط مشاركة وحالة مجملة وعدد فقط.
   * خصوصية صارمة: المُحيل لا يرى هاتف/عنوان/طلبات المُحال أبداً.
   */
  async customerReferrals(actor: AuthPrincipal) {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rules = await ensureReferralRules(tx);
      const code = await ensureReferralCode(tx, actor.userId, now);
      const [made, received, earnedEntries] = await Promise.all([
        tx.referral.groupBy({
          by: ['status', 'isDemo'],
          where: { referrerId: actor.userId },
          _count: { _all: true },
        }),
        tx.referral.findUnique({
          where: { refereeId: actor.userId },
          select: {
            status: true, isDemo: true, scope: true,
            attributedAt: true, expiresAt: true, earnedAt: true,
            snapshotRefereePoints: true,
          },
        }),
        tx.referralLedgerEntry.aggregate({
          where: {
            customerId: actor.userId, entryType: 'earned',
          },
          _sum: { creditedPoints: true },
          _count: { _all: true },
        }),
      ]);
      const counts = { pending: 0, earned: 0, reversed: 0, expired: 0 };
      let demoCount = 0;
      let realCount = 0;
      for (const row of made) {
        counts[row.status as keyof typeof counts] += row._count._all;
        if (row.isDemo) demoCount += row._count._all;
        else realCount += row._count._all;
      }
      const total = counts.pending + counts.earned
        + counts.reversed + counts.expired;
      return {
        rules: presentReferralRules(rules),
        appliesToYou: rules.isEnabled
          && referralScopeApplies(rules.scope, actor.isDemo, actor.isDemo),
        customerIsDemo: actor.isDemo,
        code: code.code,
        codeCreatedAt: code.createdAt.toISOString(),
        sharePath: `/?ref=${encodeURIComponent(code.code)}`,
        shareTextAr: rules.isEnabled
          ? `انضم إلى متجر اليمن برمز إحالتي ${code.code} عند التسجيل برقم هاتفك${rules.scope === 'demo' ? ' (برنامج تجريبي موسوم، المكافأة نقاط داخل النظام فقط ليست مالاً)' : ''}`
          : `رمز إحالتي في متجر اليمن ${code.code} (برنامج الإحالات معطّل حالياً فلا مكافأة بعد)`,
        counts: { ...counts, total, demo: demoCount, real: realCount },
        earnedRewardEntries: earnedEntries._count._all,
        earnedCreditedPoints: earnedEntries._sum.creditedPoints ?? 0,
        receivedReferral: received
          ? {
              status: received.status,
              statusLabelAr: STATUS_LABELS[received.status]?.ar,
              statusLabelEn: STATUS_LABELS[received.status]?.en,
              isDemo: received.isDemo,
              scope: received.scope,
              attributedAt: received.attributedAt.toISOString(),
              expiresAt: received.expiresAt.toISOString(),
              earnedAt: received.earnedAt?.toISOString() ?? null,
              rewardPoints: received.snapshotRefereePoints,
            }
          : null,
        privacyNoteAr:
          'ترى عدد إحالاتك وحالتها المجملة فقط؛ لا هاتف ولا عنوان ولا طلبات من أحلتهم تظهر لك أبداً',
        privacyNoteEn:
          'You see only counts and aggregate status of your referrals; referees phone, address, and orders are never shown to you',
      };
    }, TX_OPTIONS);
  }

  /** إعادة توليد الرمز: القديم يُلغى فوراً فلا يُنسب به بعدها. */
  async regenerateCode(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, ['reason']);
    const reason = typeof dto.reason === 'string' && dto.reason.trim()
      ? dto.reason.trim().slice(0, 500)
      : 'إعادة توليد رمز إحالة بطلب العميل';
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${actor.userId} FOR UPDATE`;
      const active = await tx.referralCode.findFirst({
        where: { customerId: actor.userId, status: 'active' },
      });
      if (active) {
        await tx.referralCode.update({
          where: { id: active.id },
          data: { status: 'revoked', revokedAt: now },
        });
      }
      let created: { id: string; code: string; createdAt: Date } | null = null;
      for (let attempt = 0; attempt < 8 && !created; attempt += 1) {
        try {
          created = await tx.referralCode.create({
            data: {
              id: randomUUID(), customerId: actor.userId,
              code: generateReferralCode(), status: 'active', createdAt: now,
            },
          });
        } catch (error) {
          if (attempt === 7) throw error;
        }
      }
      await auditReferral(tx, {
        entityType: 'referral_code', entityId: created!.id,
        action: 'referral_code_regenerated',
        actorUserId: actor.userId, actorRole: actor.role,
        reason,
        metadata: { revokedCodeId: active?.id ?? null },
        now,
      });
      return {
        code: created!.code,
        sharePath: `/?ref=${encodeURIComponent(created!.code)}`,
        noteAr: 'الرمز القديم أُلغي فوراً ولن يُنسب به أي تسجيل جديد',
        noteEn: 'The old code was revoked immediately and cannot attribute new registrations',
      };
    }, TX_OPTIONS);
  }

  // ---------- إدارة ----------

  async adminRules() {
    const rules = await this.prisma.$transaction(
      (tx) => ensureReferralRules(tx),
    );
    return presentReferralRules(rules);
  }

  async updateRules(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, [
      'isEnabled', 'scope', 'referrerRewardPoints', 'refereeRewardPoints',
      'minQualifyingOrderYer', 'attributionExpiryDays', 'rewardExpiryDays',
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
      throw bad('INVALID_REFERRAL_SCOPE', 'النطاق: demo أو real',
        'Scope must be demo or real');
    }
    const patch = {
      isEnabled: optBool(dto, 'isEnabled'),
      scope,
      referrerRewardPoints: optInt(dto, 'referrerRewardPoints', 1, 1_000_000),
      refereeRewardPoints: optInt(dto, 'refereeRewardPoints', 1, 1_000_000),
      minQualifyingOrderYer: optInt(dto, 'minQualifyingOrderYer', 0, 1_000_000_000),
      attributionExpiryDays: optInt(dto, 'attributionExpiryDays', 1, 3650),
      rewardExpiryDays: optInt(dto, 'rewardExpiryDays', 1, 3650),
    };
    const confirmReal = optBool(dto, 'confirmRealActivation') === true;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "referral_rules" ("id") VALUES (${REFERRAL_RULES_ID})
        ON CONFLICT ("id") DO NOTHING`;
      await tx.$queryRaw`
        SELECT "id" FROM "referral_rules"
        WHERE "id" = ${REFERRAL_RULES_ID} FOR UPDATE`;
      const current = await tx.referralRules.findUniqueOrThrow({
        where: { id: REFERRAL_RULES_ID },
      }) as ReferralRulesRow;
      if (current.version !== version) {
        throw conflict('REFERRAL_RULES_CHANGED',
          'تغيّرت قواعد الإحالات أثناء التعديل؛ حدّث الصفحة وأعد المحاولة',
          'Referral rules changed concurrently; refresh and retry');
      }
      const next = {
        isEnabled: patch.isEnabled ?? current.isEnabled,
        scope: patch.scope ?? current.scope,
        referrerRewardPoints:
          patch.referrerRewardPoints ?? current.referrerRewardPoints,
        refereeRewardPoints:
          patch.refereeRewardPoints ?? current.refereeRewardPoints,
        minQualifyingOrderYer:
          patch.minQualifyingOrderYer ?? current.minQualifyingOrderYer,
        attributionExpiryDays:
          patch.attributionExpiryDays ?? current.attributionExpiryDays,
        rewardExpiryDays: patch.rewardExpiryDays ?? current.rewardExpiryDays,
      };
      const activatingReal = next.isEnabled && next.scope === 'real'
        && !(current.isEnabled && current.scope === 'real');
      const changingRealValues = current.isEnabled && current.scope === 'real'
        && JSON.stringify(next) !== JSON.stringify({
          isEnabled: current.isEnabled, scope: current.scope,
          referrerRewardPoints: current.referrerRewardPoints,
          refereeRewardPoints: current.refereeRewardPoints,
          minQualifyingOrderYer: current.minQualifyingOrderYer,
          attributionExpiryDays: current.attributionExpiryDays,
          rewardExpiryDays: current.rewardExpiryDays,
        });
      if ((activatingReal || changingRealValues)
        && actor.adminRole !== 'owner') {
        throw forbidden('REFERRAL_REAL_OWNER_ONLY',
          'تفعيل الإحالات الحقيقية أو تغيير قيمها قرار مالك موثق فقط (قرار شهاب)',
          'Activating or changing real referrals is an owner-only documented decision');
      }
      if (activatingReal && !confirmReal) {
        throw bad('REFERRAL_REAL_CONFIRMATION_REQUIRED',
          'تفعيل النطاق الحقيقي يحتاج تأكيداً صريحاً confirmRealActivation مع سبب موثق بقرار شهاب',
          'Real scope activation requires explicit confirmRealActivation with a documented owner decision reason');
      }
      const updated = await tx.referralRules.update({
        where: { id: REFERRAL_RULES_ID },
        data: {
          ...next,
          version: { increment: 1 },
          updatedByUserId: actor.userId,
          updatedReason: reason,
          updatedAt: now,
        },
      }) as ReferralRulesRow;
      await auditReferral(tx, {
        entityType: 'referral_rules', entityId: REFERRAL_RULES_ID,
        action: activatingReal
          ? 'referral_real_activated' : 'referral_rules_updated',
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
        reason,
        before: presentReferralRules(current),
        after: presentReferralRules(updated),
        metadata: { activatingReal },
        now,
      });
      return presentReferralRules(updated);
    }, TX_OPTIONS);
  }

  private adminReferralWhere(query: Record<string, unknown>) {
    const scope = scopeFilter(query.scope);
    const status = statusFilter(query.status, STATUSES, 'INVALID_REFERRAL_STATUS_FILTER');
    const reviewStatus = statusFilter(
      query.reviewStatus, REVIEW_STATUSES, 'INVALID_REVIEW_STATUS_FILTER',
    );
    const search = typeof query.search === 'string'
      ? query.search.trim().slice(0, 100) : '';
    const where: Prisma.ReferralWhereInput = {
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
      ...(status ? { status } : {}),
      ...(reviewStatus ? { reviewStatus } : {}),
      ...(search
        ? {
            OR: [
              { codeSnapshot: { contains: search, mode: 'insensitive' } },
              { qualifyingOrderNumber: { contains: search, mode: 'insensitive' } },
              { referrer: { phone: { contains: search } } },
              { referee: { phone: { contains: search } } },
              { referrer: { nameAr: { contains: search, mode: 'insensitive' } } },
              { referee: { nameAr: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    return { where, scope, status, reviewStatus, search };
  }

  private presentAdminReferral(row: {
    id: string; status: string; scope: string; isDemo: boolean;
    codeSnapshot: string; attributedAt: Date; expiresAt: Date;
    qualifyingOrderId: string | null; qualifyingOrderNumber: string | null;
    earnedAt: Date | null; reversedAt: Date | null;
    reversalReason: string | null;
    snapshotReferrerPoints: number | null;
    snapshotRefereePoints: number | null;
    snapshotMinOrderYer: number | null;
    snapshotRulesVersion: number | null;
    riskSignals: unknown; reviewStatus: string;
    reviewedByUserId: string | null; reviewedAt: Date | null;
    reviewReason: string | null;
    referrer: { id: string; nameAr: string | null; phone: string; isDemo: boolean };
    referee: { id: string; nameAr: string | null; phone: string; isDemo: boolean };
  }) {
    return {
      id: row.id,
      status: row.status,
      statusLabelAr: STATUS_LABELS[row.status]?.ar,
      statusLabelEn: STATUS_LABELS[row.status]?.en,
      scope: row.scope,
      isDemo: row.isDemo,
      demoLabelAr: row.isDemo ? 'إحالة تجريبية موسومة — نقاط داخل النظام فقط ليست مالاً' : null,
      code: row.codeSnapshot,
      referrer: {
        customerId: row.referrer.id,
        nameAr: row.referrer.nameAr,
        phoneMasked: maskPhone(row.referrer.phone),
        isDemo: row.referrer.isDemo,
      },
      referee: {
        customerId: row.referee.id,
        nameAr: row.referee.nameAr,
        phoneMasked: maskPhone(row.referee.phone),
        isDemo: row.referee.isDemo,
      },
      attributedAt: row.attributedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      qualifyingOrderId: row.qualifyingOrderId,
      qualifyingOrderNumber: row.qualifyingOrderNumber,
      earnedAt: row.earnedAt?.toISOString() ?? null,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversalReason: row.reversalReason,
      snapshot: row.snapshotReferrerPoints === null ? null : {
        referrerPoints: row.snapshotReferrerPoints,
        refereePoints: row.snapshotRefereePoints,
        minQualifyingOrderYer: row.snapshotMinOrderYer,
        rulesVersion: row.snapshotRulesVersion,
      },
      riskSignals: signalsOf(row.riskSignals),
      reviewStatus: row.reviewStatus,
      reviewedByUserId: row.reviewedByUserId,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      reviewReason: row.reviewReason,
    };
  }

  async adminReferrals(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const { where } = this.adminReferralWhere(query);
    const [total, rows] = await Promise.all([
      this.prisma.referral.count({ where }),
      this.prisma.referral.findMany({
        where,
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          referrer: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
          referee: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
        },
      }),
    ]);
    return {
      referrals: rows.map((row) => this.presentAdminReferral(row)),
      page, pageSize, total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async adminReport(query: Record<string, unknown>) {
    const scope = scopeFilter(query.scope);
    const isDemoFilter = scope === 'all' ? undefined : scope === 'demo';
    const [rules, byStatus, ledger, needsReview] = await Promise.all([
      this.prisma.$transaction((tx) => ensureReferralRules(tx)),
      this.prisma.referral.groupBy({
        by: ['isDemo', 'status'],
        where: isDemoFilter === undefined ? {} : { isDemo: isDemoFilter },
        _count: { _all: true },
      }),
      this.prisma.referralLedgerEntry.groupBy({
        by: ['isDemo', 'entryType'],
        where: isDemoFilter === undefined ? {} : { isDemo: isDemoFilter },
        _sum: { points: true, creditedPoints: true },
        _count: { _all: true },
      }),
      this.prisma.referral.count({
        where: {
          reviewStatus: 'needs_review',
          ...(isDemoFilter === undefined ? {} : { isDemo: isDemoFilter }),
        },
      }),
    ]);
    return {
      rules: presentReferralRules(rules),
      scope,
      byStatus: byStatus.map((row) => ({
        scope: row.isDemo ? 'demo' : 'real',
        isDemo: row.isDemo,
        status: row.status,
        referrals: row._count._all,
      })),
      ledgerByType: ledger.map((row) => ({
        scope: row.isDemo ? 'demo' : 'real',
        isDemo: row.isDemo,
        entryType: row.entryType,
        entries: row._count._all,
        points: row._sum.points ?? 0,
        creditedPoints: row._sum.creditedPoints ?? 0,
      })),
      needsReview,
      noteAr:
        'التجريبي منفصل عن الحقيقي في كل رقم، والمكافأة نقاط ولاء داخل النظام فقط لا نقد ولا صرف، وإشارات المخاطر مراجعة بشرية بلا حظر تلقائي، والعمولة 0% افتراض صريح',
      noteEn:
        'Demo is separate from real in every figure; reward is in-system loyalty points only, never cash; risk signals are human review only with no automatic block; commission stays an explicit 0% assumption',
    };
  }

  /** مراجعة بشرية لإشارة مخاطر: توثيق فقط، لا حظر ولا إلغاء تلقائي. */
  async adminReview(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['decision', 'reason']);
    const decision = String(dto.decision ?? '');
    if (decision !== 'reviewed' && decision !== 'dismissed') {
      throw bad('REVIEW_DECISION_INVALID',
        'قرار المراجعة: reviewed أو dismissed فقط',
        'Review decision must be reviewed or dismissed');
    }
    const reason = reqReason(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "referrals" WHERE "id" = ${id} FOR UPDATE`;
      const referral = await tx.referral.findUnique({
        where: { id },
        include: {
          referrer: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
          referee: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
        },
      });
      if (!referral) {
        throw notFound('REFERRAL_NOT_FOUND', 'الإحالة غير موجودة', 'Referral not found');
      }
      const updated = await tx.referral.update({
        where: { id },
        data: {
          reviewStatus: decision,
          reviewedByUserId: actor.userId,
          reviewedAt: now,
          reviewReason: reason,
          updatedAt: now,
        },
        include: {
          referrer: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
          referee: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
        },
      });
      await auditReferral(tx, {
        entityType: 'referral', entityId: id,
        action: `referral_review_${decision}`,
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
        reason,
        metadata: {
          riskSignalCodes: signalsOf(referral.riskSignals).map((s) => s.code),
          status: referral.status,
        },
        now,
      });
      return this.presentAdminReferral(updated);
    }, TX_OPTIONS);
  }

  /** عكس إدارة موثق بسبب (قرار بشري) بقيود عكسية، إعادة آمنة. */
  async adminReverse(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['reason']);
    const reason = reqReason(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const referral = await tx.referral.findUnique({
        where: { id }, select: { id: true, status: true },
      });
      if (!referral) {
        throw notFound('REFERRAL_NOT_FOUND', 'الإحالة غير موجودة', 'Referral not found');
      }
      const result = await reverseReferral(tx, {
        referralId: id,
        reason: `عكس إدارة موثق: ${reason}`,
        source: 'admin_manual',
        now,
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
      });
      if (result.status === 'not_earned') {
        throw conflict('REFERRAL_NOT_EARNED',
          'لا عكس إلا لاستحقاق قائم؛ هذه الإحالة ليست مستحقة',
          'Only an earned referral can be reversed');
      }
      const updated = await tx.referral.findUniqueOrThrow({
        where: { id },
        include: {
          referrer: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
          referee: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
        },
      });
      return {
        ...this.presentAdminReferral(updated),
        replayed: result.status === 'already_reversed',
      };
    }, TX_OPTIONS);
  }

  /** تقييم استحقاق طلب صريح (استرداد/تحقق) — إعادة آمنة بلا ازدواج. */
  async adminEvaluateOrder(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['orderId']);
    const orderId = typeof dto.orderId === 'string' ? dto.orderId.trim() : '';
    if (!orderId) {
      throw bad('ORDER_ID_REQUIRED', 'معرّف الطلب مطلوب', 'Order id is required');
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: { id: true, orderNumber: true },
      });
      if (!order) {
        throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      }
      const result = await earnReferralForOrder(tx, {
        orderId,
        now,
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
      });
      return { orderId, orderNumber: order.orderNumber, ...result };
    }, TX_OPTIONS);
  }

  async adminExpireDue(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, ['limit']);
    const limit = optInt(dto, 'limit', 1, 1000);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const result = await expireDueReferrals(tx, {
        now,
        limit,
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
      });
      await auditReferral(tx, {
        entityType: 'referral_rules', entityId: REFERRAL_RULES_ID,
        action: 'referral_expire_due_checked',
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
        reason: 'فحص مشرف لانتهاء نسب معلّقة مستحقة',
        metadata: { ...result },
        now,
      });
      return result;
    }, TX_OPTIONS);
  }

  async adminAudit(query: Record<string, unknown>) {
    const { page, pageSize } = pageParams(query);
    const [total, rows] = await Promise.all([
      this.prisma.referralAuditLog.count(),
      this.prisma.referralAuditLog.findMany({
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
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  /** تصدير إدارة CSV/JSON آمن: هواتف مقنّعة وحقن صيغ محمي وتدقيق. */
  async adminExport(
    actor: AuthPrincipal,
    query: Record<string, unknown>,
  ): Promise<{ content: string; contentType: string; filename: string }> {
    const format = typeof query.format === 'string' ? query.format : 'json';
    if (format !== 'json' && format !== 'csv') {
      throw bad('EXPORT_FORMAT_INVALID',
        'صيغة التصدير json أو csv فقط',
        'Export format must be json or csv');
    }
    const { where, scope, status, reviewStatus } = this.adminReferralWhere(query);
    const rows = await this.prisma.referral.findMany({
      where,
      orderBy: { seq: 'desc' },
      take: 1000,
      include: {
        referrer: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
        referee: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
      },
    });
    const presented = rows.map((row) => this.presentAdminReferral(row));
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await auditReferral(tx, {
        entityType: 'referral_rules', entityId: REFERRAL_RULES_ID,
        action: 'referrals_exported',
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
        reason: 'تصدير إحالات إدارة بهواتف مقنّعة',
        metadata: { format, scope, status: status ?? 'all', reviewStatus: reviewStatus ?? 'all', rows: presented.length },
        now,
      });
    });
    if (format === 'json') {
      return {
        content: JSON.stringify({
          exportedAt: now.toISOString(),
          noteAr: 'إحالات بهواتف مقنّعة؛ التجريبي موسوم والمكافأة نقاط داخل النظام فقط ليست مالاً',
          referrals: presented,
        }, null, 2),
        contentType: 'application/json; charset=utf-8',
        filename: 'referrals-export.json',
      };
    }
    const headers = [
      'referral_id', 'status', 'scope', 'is_demo', 'demo_label_ar',
      'code', 'referrer_name_ar', 'referrer_phone_masked',
      'referee_name_ar', 'referee_phone_masked',
      'attributed_at', 'expires_at', 'qualifying_order_number',
      'earned_at', 'reversed_at', 'reversal_reason',
      'snapshot_referrer_points', 'snapshot_referee_points',
      'snapshot_min_order_yer', 'risk_signal_codes', 'review_status',
    ];
    const csvRows = presented.map((r) => ({
      referral_id: r.id,
      status: r.status,
      scope: r.scope,
      is_demo: r.isDemo,
      demo_label_ar: r.demoLabelAr ?? '',
      code: r.code,
      referrer_name_ar: r.referrer.nameAr ?? '',
      referrer_phone_masked: r.referrer.phoneMasked,
      referee_name_ar: r.referee.nameAr ?? '',
      referee_phone_masked: r.referee.phoneMasked,
      attributed_at: r.attributedAt,
      expires_at: r.expiresAt,
      qualifying_order_number: r.qualifyingOrderNumber ?? '',
      earned_at: r.earnedAt ?? '',
      reversed_at: r.reversedAt ?? '',
      reversal_reason: r.reversalReason ?? '',
      snapshot_referrer_points: r.snapshot?.referrerPoints ?? '',
      snapshot_referee_points: r.snapshot?.refereePoints ?? '',
      snapshot_min_order_yer: r.snapshot?.minQualifyingOrderYer ?? '',
      risk_signal_codes: r.riskSignals.map((s) => s.code).join(';'),
      review_status: r.reviewStatus,
    }));
    const lines = [
      headers.map(csvCell).join(','),
      ...csvRows.map((r) => headers.map(
        (h) => csvCell(r[h as keyof typeof r]),
      ).join(',')),
    ];
    return {
      content: `\uFEFF${lines.join('\r\n')}\r\n`,
      contentType: 'text/csv; charset=utf-8',
      filename: 'referrals-export.csv',
    };
  }
}
