import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { hasPermission, isStaffRole } from '../auth/permissions';
import {
  RISK_RULES,
  RiskEntityType,
  RiskHit,
  RiskStatus,
  makeHit,
  riskLevelFor,
  riskScoreOf,
} from './risk-rules';

/**
 * الدفعة 35 — كشف احتيال ومخاطر تشغيلية دفاعية.
 *
 * إشارات شفافة بقواعد معلنة (risk-rules.ts) من بيانات PostgreSQL
 * الفعلية لطلبات وحسابات وبائعين وسائقين وتحصيل وإرجاع وكوبونات.
 * الدرجة إشارة مراجعة بشرية فقط: لا حظر ولا تجميد مالي ولا إلغاء
 * تلقائي بناء عليها في أي مسار — القرار الموثق (تأكيد/رفض/إيجابي
 * كاذب/إغلاق) سجل مراجعة لا ينفذ إجراءً مؤثراً بذاته، وأي إجراء
 * مؤثر لاحق يمر بمساراته القائمة وصلاحياتها وقرار بشري مستقل.
 *
 * منع الازدواج: قيد فريد (entity_type, entity_id) + قفل استشاري
 * معاملي يسلسل التقييمات المتزامنة، فإعادة التقييم تحدّث الحالة
 * نفسها. الخصوصية: لا هاتف ولا عنوان ولا رموز في الحالة أو
 * التدقيق أو التنبيه — مرجع مقروء آمن وأعداد ونسب فقط.
 */

type Tx = Prisma.TransactionClient;
type Scope = 'all' | 'demo' | 'real';

const ENTITY_TYPES: readonly RiskEntityType[] = [
  'order', 'account', 'seller', 'driver', 'collection', 'return', 'coupon',
];
const STATUSES: readonly RiskStatus[] = [
  'open', 'under_review', 'confirmed_risk', 'dismissed',
  'false_positive', 'appealed', 'closed',
];
const LEVELS = ['low', 'medium', 'high', 'critical'] as const;
const DECISIONS = ['confirmed_risk', 'dismissed', 'false_positive', 'closed'] as const;
const DECIDED: readonly RiskStatus[] = [
  'confirmed_risk', 'dismissed', 'false_positive', 'closed',
];

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound() {
  return bilingualError(
    HttpStatus.NOT_FOUND, 'RISK_CASE_NOT_FOUND',
    'حالة المخاطر غير موجودة', 'Risk case not found',
  );
}
function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}
function requiredReason(dto: Record<string, unknown>): string {
  const value = dto.reason;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 500) {
    throw bad(
      'REASON_REQUIRED',
      'سبب موثق مطلوب (حتى 500 حرف) ويُحفظ في التدقيق',
      'A documented reason (up to 500 chars) is required and audited',
    );
  }
  return value.trim();
}
function parseScope(value: unknown): Scope {
  if (value === undefined || value === null || value === 'all') return 'all';
  if (value === 'demo' || value === 'real') return value;
  throw bad('INVALID_SCOPE', 'نطاق البيانات: all أو demo أو real', 'Scope must be all, demo or real');
}
function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}
function fingerprintOf(hits: readonly RiskHit[]): string {
  if (!hits.length) return 'none';
  const raw = hits.map((h) => `${h.ruleCode}:${h.observed}`).sort().join('|');
  return createHash('sha256').update(raw).digest('hex').slice(0, 32);
}
function phoneDigits(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.startsWith('967') ? digits.slice(3) : digits.replace(/^0/, '');
}

interface Candidate {
  entityType: RiskEntityType;
  entityId: string;
  entityRef: string | null;
  isDemo: boolean;
  hits: RiskHit[];
}

@Injectable()
export class RiskService {
  constructor(private readonly prisma: PrismaService) {}

  rules() {
    return {
      rules: RISK_RULES,
      levels: [
        { level: 'low', minScore: 0, maxScore: 29, labelAr: 'منخفض', labelEn: 'Low' },
        { level: 'medium', minScore: 30, maxScore: 59, labelAr: 'متوسط', labelEn: 'Medium' },
        { level: 'high', minScore: 60, maxScore: 84, labelAr: 'عالٍ', labelEn: 'High' },
        { level: 'critical', minScore: 85, maxScore: 100, labelAr: 'حرج', labelEn: 'Critical' },
      ],
      automaticAction: 'none',
      noteAr:
        'قواعد معلنة بنقاط ثابتة وحدود صريحة من بيانات قاعدة البيانات الفعلية، ' +
        'لا نموذج غامض. الدرجة إشارة مراجعة بشرية فقط: لا حظر ولا تجميد مالي ' +
        'ولا إلغاء تلقائي بناء عليها، وأي إجراء مؤثر يحتاج قراراً بشرياً موثقاً ' +
        'في مساره وصلاحيته. التجريبي موسوم ولا يُحتسب حقيقياً.',
      noteEn:
        'Declared rules with fixed points and explicit thresholds over real ' +
        'database data, no opaque model. The score is a human-review signal ' +
        'only: no automatic ban, financial freeze or cancellation.',
    };
  }

  /** حساب المرشحين من بيانات القاعدة الفعلية (قراءة فقط). */
  private async computeCandidates(now: Date): Promise<Candidate[]> {
    const day = 24 * 60 * 60 * 1000;
    const since90 = new Date(now.getTime() - 90 * day);
    const since30 = new Date(now.getTime() - 30 * day);
    const since1 = new Date(now.getTime() - day);
    const since7 = new Date(now.getTime() - 7 * day);

    const [users, sellers, orders, collections, returns, disputes,
      redemptions, shipments, reviewReports] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: { in: ['customer', 'driver'] } },
        select: { id: true, role: true, isDemo: true, createdAt: true },
      }),
      this.prisma.seller.findMany({
        select: { id: true, nameAr: true, isDemo: true },
      }),
      this.prisma.order.findMany({
        where: { createdAt: { gte: since90 } },
        select: {
          id: true, orderNumber: true, customerId: true, phone: true,
          status: true, subtotalYer: true, discountYer: true, totalYer: true,
          createdAt: true,
          customer: { select: { isDemo: true, phone: true, createdAt: true } },
          items: { select: { sellerId: true } },
        },
      }),
      this.prisma.codCollection.findMany({
        where: { createdAt: { gte: since90 } },
        select: {
          shipmentId: true, driverUserId: true, outcome: true,
          amountYer: true, createdAt: true,
          order: { select: { customerId: true } },
        },
      }),
      this.prisma.returnRequest.findMany({
        where: { createdAt: { gte: since90 } },
        select: {
          id: true, customerId: true, sellerId: true, orderId: true,
          createdAt: true,
          customer: { select: { isDemo: true } },
          seller: { select: { isDemo: true } },
          order: { select: { orderNumber: true, totalYer: true } },
          items: { select: { damagedQuantity: true, missingQuantity: true } },
        },
      }),
      this.prisma.dispute.findMany({
        where: { createdAt: { gte: since90 } },
        select: { customerId: true, sellerId: true },
      }),
      this.prisma.couponRedemption.findMany({
        where: { createdAt: { gte: since30 } },
        select: {
          couponCode: true, customerId: true, status: true,
          redeemedAt: true, createdAt: true,
          coupon: { select: { isDemo: true } },
        },
      }),
      this.prisma.shipment.findMany({
        where: { createdAt: { gte: since90 } },
        select: {
          id: true, orderNumber: true, driverUserId: true, status: true,
          codDueYer: true, codCollectedYer: true, codSettledYer: true,
          codShortfallReason: true, deliveryOtpAttempts: true, createdAt: true,
          driver: { select: { isDemo: true } },
          order: { select: { customer: { select: { isDemo: true } } } },
        },
      }),
      this.prisma.reviewReport.findMany({
        where: { createdAt: { gte: since90 } },
        select: { review: { select: { sellerId: true } } },
      }),
    ]);
    const refunds = await this.prisma.refund.findMany({
      where: { returnId: { in: returns.map((r) => r.id) } },
      select: { returnId: true, amountYer: true },
    });

    const candidates = new Map<string, Candidate>();
    const add = (c: Candidate) => {
      if (!c.hits.length) return;
      candidates.set(`${c.entityType}:${c.entityId}`, c);
    };
    const countBy = <T,>(rows: T[], key: (row: T) => string) => {
      const map = new Map<string, number>();
      for (const row of rows) map.set(key(row), (map.get(key(row)) ?? 0) + 1);
      return map;
    };

    // ---- حسابات عملاء ----
    const ordersByCustomer = new Map<string, typeof orders>();
    for (const order of orders) {
      const list = ordersByCustomer.get(order.customerId) ?? [];
      list.push(order);
      ordersByCustomer.set(order.customerId, list);
    }
    const refusalsByCustomer = countBy(
      collections.filter((c) => c.outcome === 'refused'),
      (c) => c.order.customerId,
    );
    const returnsByCustomer = countBy(returns, (r) => r.customerId);
    const disputesByCustomer = countBy(disputes, (d) => d.customerId);
    const releasesByCustomer = countBy(
      redemptions.filter((r) => r.status === 'released'),
      (r) => r.customerId,
    );
    for (const user of users.filter((u) => u.role === 'customer')) {
      const hits: RiskHit[] = [];
      const mine = ordersByCustomer.get(user.id) ?? [];
      const cancelled = mine.filter((o) => o.status === 'cancelled').length;
      if (mine.length >= 4 && pct(cancelled, mine.length) >= 50) {
        hits.push(makeHit('account_cancel_rate', pct(cancelled, mine.length), 'percent',
          `${cancelled} ملغياً من ${mine.length} طلباً في 90 يوماً`,
          `${cancelled} cancelled of ${mine.length} orders in 90 days`));
      }
      const refusals = refusalsByCustomer.get(user.id) ?? 0;
      if (refusals >= 2) {
        hits.push(makeHit('account_cod_refusals', refusals, 'count',
          `${refusals} رفض تحصيل COD في 90 يوماً`,
          `${refusals} refused COD collections in 90 days`));
      }
      const myReturns = returnsByCustomer.get(user.id) ?? 0;
      if (myReturns >= 3) {
        hits.push(makeHit('account_return_rate', myReturns, 'count',
          `${myReturns} إرجاعات في 90 يوماً`, `${myReturns} returns in 90 days`));
      }
      const myDisputes = disputesByCustomer.get(user.id) ?? 0;
      if (myDisputes >= 3) {
        hits.push(makeHit('account_disputes', myDisputes, 'count',
          `${myDisputes} منازعات في 90 يوماً`, `${myDisputes} disputes in 90 days`));
      }
      const releases = releasesByCustomer.get(user.id) ?? 0;
      if (releases >= 3) {
        hits.push(makeHit('account_coupon_releases', releases, 'count',
          `${releases} استخدامات كوبون محررة في 30 يوماً`,
          `${releases} released coupon uses in 30 days`));
      }
      add({
        entityType: 'account', entityId: user.id, entityRef: null,
        isDemo: user.isDemo, hits,
      });
    }

    // ---- طلبات ----
    const cancelledByPhone = new Map<string, typeof orders>();
    for (const order of orders.filter((o) => o.status === 'cancelled')) {
      const key = phoneDigits(order.phone);
      const list = cancelledByPhone.get(key) ?? [];
      list.push(order);
      cancelledByPhone.set(key, list);
    }
    for (const order of orders) {
      const hits: RiskHit[] = [];
      const accountAgeDays =
        (order.createdAt.getTime() - order.customer.createdAt.getTime()) / day;
      if (order.totalYer >= 150_000 && accountAgeDays < 7) {
        hits.push(makeHit('order_high_value_new_account', order.totalYer, 'yer',
          `إجمالي ${order.totalYer} ريال وحساب عمره ${Math.max(0, Math.floor(accountAgeDays))} أيام وقت الطلب`,
          `Total ${order.totalYer} YER with account age ${Math.max(0, Math.floor(accountAgeDays))} days at order time`));
      }
      if (order.subtotalYer > 0 && pct(order.discountYer, order.subtotalYer) >= 40) {
        hits.push(makeHit('order_coupon_share', pct(order.discountYer, order.subtotalYer), 'percent',
          `خصم ${order.discountYer} من مجموع عناصر ${order.subtotalYer} ريال`,
          `Discount ${order.discountYer} of ${order.subtotalYer} YER subtotal`));
      }
      if (phoneDigits(order.phone) !== phoneDigits(order.customer.phone)) {
        hits.push(makeHit('order_phone_differs', 1, 'count',
          'هاتف الطلب لا يطابق هاتف الحساب', 'Order phone does not match account phone'));
      }
      const earlierCancelled = (cancelledByPhone.get(phoneDigits(order.phone)) ?? [])
        .filter((o) => o.id !== order.id
          && o.createdAt < order.createdAt
          && o.createdAt.getTime() >= order.createdAt.getTime() - 30 * day).length;
      if (earlierCancelled >= 3) {
        hits.push(makeHit('order_repeat_cancelled_phone', earlierCancelled, 'count',
          `${earlierCancelled} طلبات ملغاة سابقة بنفس الهاتف في 30 يوماً`,
          `${earlierCancelled} earlier cancelled orders with the same phone in 30 days`));
      }
      add({
        entityType: 'order', entityId: order.id, entityRef: order.orderNumber,
        isDemo: order.customer.isDemo, hits,
      });
    }

    // ---- بائعون ----
    const disputesBySeller = countBy(disputes, (d) => d.sellerId);
    const returnsBySeller = countBy(returns, (r) => r.sellerId);
    const reportsBySeller = countBy(reviewReports, (r) => r.review.sellerId);
    const sellerOrders = new Map<string, { total: number; cancelled: number }>();
    for (const order of orders) {
      for (const sellerId of new Set(order.items.map((i) => i.sellerId).filter(Boolean))) {
        const entry = sellerOrders.get(sellerId as string) ?? { total: 0, cancelled: 0 };
        entry.total += 1;
        if (order.status === 'cancelled') entry.cancelled += 1;
        sellerOrders.set(sellerId as string, entry);
      }
    }
    for (const seller of sellers) {
      const hits: RiskHit[] = [];
      const d = disputesBySeller.get(seller.id) ?? 0;
      if (d >= 3) {
        hits.push(makeHit('seller_dispute_rate', d, 'count',
          `${d} منازعات في 90 يوماً`, `${d} disputes in 90 days`));
      }
      const r = returnsBySeller.get(seller.id) ?? 0;
      if (r >= 3) {
        hits.push(makeHit('seller_return_rate', r, 'count',
          `${r} إرجاعات في 90 يوماً`, `${r} returns in 90 days`));
      }
      const so = sellerOrders.get(seller.id);
      if (so && so.total >= 5 && pct(so.cancelled, so.total) >= 40) {
        hits.push(makeHit('seller_cancel_rate', pct(so.cancelled, so.total), 'percent',
          `${so.cancelled} ملغياً من ${so.total} طلباً فيه منتجاته في 90 يوماً`,
          `${so.cancelled} cancelled of ${so.total} orders with seller items in 90 days`));
      }
      const reports = reportsBySeller.get(seller.id) ?? 0;
      if (reports >= 3) {
        hits.push(makeHit('seller_review_reports', reports, 'count',
          `${reports} بلاغات مراجعات في 90 يوماً`,
          `${reports} review reports in 90 days`));
      }
      add({
        entityType: 'seller', entityId: seller.id, entityRef: seller.nameAr,
        isDemo: seller.isDemo, hits,
      });
    }

    // ---- سائقون وتحصيل ----
    const collectionsByShipment = new Map<string, typeof collections>();
    for (const c of collections) {
      const list = collectionsByShipment.get(c.shipmentId) ?? [];
      list.push(c);
      collectionsByShipment.set(c.shipmentId, list);
    }
    for (const driver of users.filter((u) => u.role === 'driver')) {
      const hits: RiskHit[] = [];
      const mine = shipments.filter((s) => s.driverUserId === driver.id);
      const unsettled = mine.reduce(
        (sum, s) => sum + Math.max(0, s.codCollectedYer - s.codSettledYer), 0);
      const oldestUnsettled = collections
        .filter((c) => c.driverUserId === driver.id && c.outcome !== 'refused')
        .filter((c) => {
          const shipment = mine.find((s) => s.id === c.shipmentId);
          return shipment && shipment.codCollectedYer > shipment.codSettledYer;
        })
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
      if (unsettled > 0 && oldestUnsettled && oldestUnsettled.createdAt <= since7) {
        hits.push(makeHit('driver_unsettled_cod_old', unsettled, 'yer',
          `${unsettled} ريال محصّل غير مسوّى وأقدم تحصيل قبل 7 أيام فأكثر`,
          `${unsettled} YER collected unsettled, oldest at least 7 days old`));
      }
      const shortfalls = mine.filter((s) => s.codShortfallReason).length;
      if (shortfalls >= 2) {
        hits.push(makeHit('driver_shortfall_reasons', shortfalls, 'count',
          `${shortfalls} شحنات بسبب نقص تحصيل موثق في 90 يوماً`,
          `${shortfalls} shipments with documented shortfall reasons in 90 days`));
      }
      const failures = mine.filter(
        (s) => s.status === 'delivery_failed' || s.status === 'returned').length;
      if (failures >= 3) {
        hits.push(makeHit('driver_delivery_failures', failures, 'count',
          `${failures} شحنات تعذر تسليم/مرتجعة في 90 يوماً`,
          `${failures} failed/returned shipments in 90 days`));
      }
      const otpShipments = mine.filter((s) => s.deliveryOtpAttempts >= 3).length;
      if (otpShipments >= 2) {
        hits.push(makeHit('driver_otp_attempts', otpShipments, 'count',
          `${otpShipments} شحنات بثلاث محاولات رمز خاطئة فأكثر في 90 يوماً`,
          `${otpShipments} shipments with at least 3 wrong code attempts in 90 days`));
      }
      add({
        entityType: 'driver', entityId: driver.id, entityRef: null,
        isDemo: driver.isDemo, hits,
      });
    }
    for (const shipment of shipments) {
      const hits: RiskHit[] = [];
      const mine = collectionsByShipment.get(shipment.id) ?? [];
      const refused = mine.filter((c) => c.outcome === 'refused').length;
      if (refused >= 1) {
        hits.push(makeHit('collection_refused', refused, 'count',
          `${refused} رفض تحصيل لهذه الشحنة`, `${refused} refused collection on this shipment`));
      }
      const hasPartial = mine.some((c) => c.outcome === 'partial');
      if (hasPartial && shipment.codDueYer > 0
        && pct(shipment.codCollectedYer, shipment.codDueYer) < 70) {
        hits.push(makeHit('collection_partial_shortfall',
          pct(shipment.codCollectedYer, shipment.codDueYer), 'percent',
          `محصّل ${shipment.codCollectedYer} من مستحق ${shipment.codDueYer} ريال`,
          `Collected ${shipment.codCollectedYer} of ${shipment.codDueYer} YER due`));
      }
      add({
        entityType: 'collection', entityId: shipment.id,
        entityRef: shipment.orderNumber,
        isDemo: shipment.driver.isDemo || shipment.order.customer.isDemo,
        hits,
      });
    }

    // ---- إرجاعات ----
    const refundByReturn = new Map<string, number>();
    for (const refund of refunds) {
      if (refund.returnId) {
        refundByReturn.set(
          refund.returnId, (refundByReturn.get(refund.returnId) ?? 0) + refund.amountYer);
      }
    }
    for (const ret of returns) {
      const hits: RiskHit[] = [];
      const series = returnsByCustomer.get(ret.customerId) ?? 0;
      if (series >= 3) {
        hits.push(makeHit('return_repeat_customer', series, 'count',
          `للعميل ${series} إرجاعات في 90 يوماً`,
          `Customer has ${series} returns in 90 days`));
      }
      const mismatch = ret.items.reduce(
        (sum, i) => sum + i.damagedQuantity + i.missingQuantity, 0);
      if (mismatch >= 1) {
        hits.push(makeHit('return_inspection_mismatch', mismatch, 'count',
          `${mismatch} وحدات فُحصت تالفة/ناقصة`,
          `${mismatch} units inspected damaged/missing`));
      }
      const refundTotal = refundByReturn.get(ret.id) ?? 0;
      if (ret.order.totalYer > 0 && pct(refundTotal, ret.order.totalYer) >= 80) {
        hits.push(makeHit('return_high_refund_share',
          pct(refundTotal, ret.order.totalYer), 'percent',
          `استرداد ${refundTotal} من إجمالي طلب ${ret.order.totalYer} ريال`,
          `Refund ${refundTotal} of ${ret.order.totalYer} YER order total`));
      }
      add({
        entityType: 'return', entityId: ret.id, entityRef: ret.order.orderNumber,
        isDemo: ret.customer.isDemo || ret.seller.isDemo, hits,
      });
    }

    // ---- كوبونات ----
    const byCoupon = new Map<string, typeof redemptions>();
    for (const r of redemptions) {
      const list = byCoupon.get(r.couponCode) ?? [];
      list.push(r);
      byCoupon.set(r.couponCode, list);
    }
    for (const [code, rows] of byCoupon) {
      const hits: RiskHit[] = [];
      const redeemed = rows.filter((r) => r.status === 'redeemed');
      const velocity = redeemed.filter(
        (r) => (r.redeemedAt ?? r.createdAt) >= since1).length;
      if (velocity >= 20) {
        hits.push(makeHit('coupon_velocity', velocity, 'count',
          `${velocity} استخداماً مسترداً في 24 ساعة`,
          `${velocity} redeemed uses in 24 hours`));
      }
      const released = rows.filter((r) => r.status === 'released').length;
      if (rows.length >= 5 && pct(released, rows.length) >= 50) {
        hits.push(makeHit('coupon_release_rate', pct(released, rows.length), 'percent',
          `${released} محرراً من ${rows.length} استخداماً في 30 يوماً`,
          `${released} released of ${rows.length} uses in 30 days`));
      }
      if (redeemed.length >= 5) {
        const perCustomer = countBy(redeemed, (r) => r.customerId);
        const top = Math.max(...perCustomer.values());
        if (pct(top, redeemed.length) >= 60) {
          hits.push(makeHit('coupon_single_customer_share',
            pct(top, redeemed.length), 'percent',
            `عميل واحد ${top} من ${redeemed.length} استخداماً مسترداً في 30 يوماً`,
            `One customer ${top} of ${redeemed.length} redeemed uses in 30 days`));
        }
      }
      add({
        entityType: 'coupon', entityId: code, entityRef: code,
        isDemo: rows[0]?.coupon.isDemo ?? false, hits,
      });
    }

    return [...candidates.values()];
  }

  private async audit(
    tx: Tx,
    input: {
      caseId: string; action: string; actor: AuthPrincipal | null;
      fromStatus: string | null; toStatus: string; reason?: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await tx.riskAuditLog.create({
      data: {
        id: randomUUID(),
        caseId: input.caseId,
        action: input.action,
        actorUserId: input.actor?.userId ?? null,
        actorRole: input.actor
          ? (input.actor.userId === SYSTEM_SCHEDULER_USER_ID
              ? SYSTEM_SCHEDULER_ACTOR_ROLE
              : (input.actor.adminRole ?? input.actor.role))
          : 'system_evaluation',
        fromStatus: input.fromStatus,
        toStatus: input.toStatus,
        reason: input.reason ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      },
    });
  }

  /** تنبيه داخلي لمشرفين بصلاحية risk:read عند حالة عالية/حرجة. */
  private async notifyAdmins(
    tx: Tx,
    input: { caseId: string; entityType: string; entityRef: string | null;
      level: string; score: number; fingerprint: string; isDemo: boolean },
  ): Promise<number> {
    const admins = await tx.user.findMany({
      where: { role: 'admin', adminStatus: 'active' },
      select: { id: true, adminRole: true },
    });
    const recipients = admins.filter(
      (a) => isStaffRole(a.adminRole) && hasPermission(a.adminRole, 'risk:read'));
    if (!recipients.length) return 0;
    const demoTag = input.isDemo ? ' (تجريبي موسوم)' : '';
    const created = await tx.notification.createMany({
      data: recipients.map((admin) => ({
        id: randomUUID(),
        userId: admin.id,
        role: 'admin',
        type: 'risk_case_alert',
        titleAr: `حالة مخاطر ${input.level === 'critical' ? 'حرجة' : 'عالية'} للمراجعة${demoTag}`,
        titleEn: `${input.level} risk case for human review${input.isDemo ? ' (demo)' : ''}`,
        bodyAr:
          `كيان ${input.entityType}${input.entityRef ? ` ${input.entityRef}` : ''} ` +
          `بدرجة ${input.score}. إشارة مراجعة بشرية فقط، لا إجراء تلقائي.`,
        bodyEn:
          `${input.entityType} entity scored ${input.score}. ` +
          'Human-review signal only, no automatic action.',
        channel: 'in_app',
        fcmStatus: 'not_configured',
        category: 'security',
        priority: 'critical',
        linkPath: '/risk',
        entityType: 'risk_case',
        entityId: input.caseId,
        deliveryState: 'delivered',
        dedupeKey: `risk:${input.caseId}:${input.level}:${input.fingerprint}:${admin.id}`,
      })),
      skipDuplicates: true,
    });
    return created.count;
  }

  /**
   * تقييم شامل أو بنطاق: يحدّث حالة واحدة لكل كيان بلا ازدواج.
   * حالة محسومة بشرياً لا تُفتح من جديد إلا بقاعدة جديدة أو قفزة
   * درجة 20+، ويُدقَّق الفتح. إشارة زالت تُغلق الحالة المفتوحة
   * (إغلاق غير مؤذٍ) وتُدقَّق. لا إجراء مؤثر تلقائياً أبداً.
   */
  async evaluate(actor: AuthPrincipal, body: unknown) {
    const dto = body === undefined || body === null ? {} : asObject(body);
    const unknown = Object.keys(dto).filter((k) => k !== 'scope');
    if (unknown.length) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${unknown[0]}`, `Unknown field: ${unknown[0]}`);
    }
    const scope = parseScope(dto.scope);
    const now = new Date();
    const all = await this.computeCandidates(now);
    const candidates = all.filter(
      (c) => scope === 'all' || (scope === 'demo') === c.isDemo);
    const seen = new Set(candidates.map((c) => `${c.entityType}:${c.entityId}`));

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('risk-evaluate'))`;
      let created = 0;
      let updated = 0;
      let reopened = 0;
      let cleared = 0;
      let alerts = 0;

      for (const candidate of candidates) {
        const score = riskScoreOf(candidate.hits);
        const level = riskLevelFor(score);
        const fingerprint = fingerprintOf(candidate.hits);
        const existing = await tx.riskCase.findUnique({
          where: {
            entityType_entityId: {
              entityType: candidate.entityType, entityId: candidate.entityId,
            },
          },
        });
        if (!existing) {
          const row = await tx.riskCase.create({
            data: {
              id: randomUUID(),
              entityType: candidate.entityType,
              entityId: candidate.entityId,
              entityRef: candidate.entityRef,
              isDemo: candidate.isDemo,
              score, level, status: 'open',
              hits: candidate.hits as unknown as Prisma.InputJsonValue,
              fingerprint,
              firstSeenAt: now, lastEvaluatedAt: now,
            },
          });
          created += 1;
          await this.audit(tx, {
            caseId: row.id, action: 'case_opened', actor,
            fromStatus: null, toStatus: 'open',
            metadata: { score, level, rules: candidate.hits.map((h) => h.ruleCode),
              isDemo: candidate.isDemo, automaticAction: 'none' },
          });
          if (level === 'high' || level === 'critical') {
            alerts += await this.notifyAdmins(tx, {
              caseId: row.id, entityType: candidate.entityType,
              entityRef: candidate.entityRef, level, score, fingerprint,
              isDemo: candidate.isDemo,
            });
          }
          continue;
        }

        const oldHits = (existing.hits as unknown as RiskHit[]) ?? [];
        const oldCodes = new Set(oldHits.map((h) => h.ruleCode));
        const hasNewRule = candidate.hits.some((h) => !oldCodes.has(h.ruleCode));
        const decided = (DECIDED as readonly string[]).includes(existing.status);
        const shouldReopen = decided && score > 0
          && (hasNewRule || score >= existing.score + 20);
        const nextStatus = shouldReopen ? 'open' : existing.status;
        const changed = existing.score !== score
          || existing.fingerprint !== fingerprint
          || existing.isDemo !== candidate.isDemo;
        await tx.riskCase.update({
          where: { id: existing.id },
          data: {
            entityRef: candidate.entityRef,
            isDemo: candidate.isDemo,
            score, level,
            status: nextStatus,
            hits: candidate.hits as unknown as Prisma.InputJsonValue,
            fingerprint,
            evaluationCount: { increment: 1 },
            lastEvaluatedAt: now,
            version: { increment: 1 },
            ...(shouldReopen
              ? { assignedToUserId: null, decidedByUserId: null, decidedAt: null }
              : {}),
          },
        });
        updated += 1;
        if (shouldReopen) {
          reopened += 1;
          await this.audit(tx, {
            caseId: existing.id, action: 'reopened_by_reevaluation', actor,
            fromStatus: existing.status, toStatus: 'open',
            reason: hasNewRule
              ? 'قاعدة مخاطر جديدة انطبقت بعد قرار بشري سابق'
              : 'قفزة درجة 20 فأكثر بعد قرار بشري سابق',
            metadata: { score, previousScore: existing.score, level,
              rules: candidate.hits.map((h) => h.ruleCode), automaticAction: 'none' },
          });
          if (level === 'high' || level === 'critical') {
            alerts += await this.notifyAdmins(tx, {
              caseId: existing.id, entityType: candidate.entityType,
              entityRef: candidate.entityRef, level, score, fingerprint,
              isDemo: candidate.isDemo,
            });
          }
        } else if (changed) {
          await this.audit(tx, {
            caseId: existing.id, action: 'reevaluated', actor,
            fromStatus: existing.status, toStatus: existing.status,
            metadata: { score, previousScore: existing.score, level,
              rules: candidate.hits.map((h) => h.ruleCode), automaticAction: 'none' },
          });
          const escalated = (level === 'high' || level === 'critical')
            && existing.level !== level;
          if (escalated && !decided) {
            alerts += await this.notifyAdmins(tx, {
              caseId: existing.id, entityType: candidate.entityType,
              entityRef: candidate.entityRef, level, score, fingerprint,
              isDemo: candidate.isDemo,
            });
          }
        }
      }

      // إشارات زالت ضمن النطاق المقيَّم: إغلاق غير مؤذٍ للفتوحة فقط.
      const stale = await tx.riskCase.findMany({
        where: {
          ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
          score: { gt: 0 },
        },
        select: { id: true, entityType: true, entityId: true, status: true, score: true },
      });
      for (const row of stale) {
        if (seen.has(`${row.entityType}:${row.entityId}`)) continue;
        const closeIt = row.status === 'open' || row.status === 'under_review';
        await tx.riskCase.update({
          where: { id: row.id },
          data: {
            score: 0, level: 'low', hits: [] as unknown as Prisma.InputJsonValue,
            fingerprint: 'none',
            status: closeIt ? 'closed' : row.status,
            evaluationCount: { increment: 1 },
            lastEvaluatedAt: now, version: { increment: 1 },
          },
        });
        cleared += 1;
        await this.audit(tx, {
          caseId: row.id, action: 'signals_cleared', actor,
          fromStatus: row.status, toStatus: closeIt ? 'closed' : row.status,
          reason: 'لم تعد أي قاعدة معلنة منطبقة عند إعادة التقييم',
          metadata: { previousScore: row.score, automaticAction: 'none' },
        });
      }

      return { created, updated, reopened, cleared, alerts };
    });

    return {
      scope,
      evaluatedAt: now.toISOString(),
      candidates: candidates.length,
      ...result,
      automaticAction: 'none',
      noteAr:
        'التقييم ينشئ/يحدّث إشارات مراجعة فقط بلا ازدواج؛ لا حظر ولا تجميد ' +
        'ولا إلغاء تلقائي. الحالات المحسومة لا تُفتح إلا بقاعدة جديدة أو قفزة درجة.',
    };
  }

  private publicCase(row: {
    id: string; entityType: string; entityId: string; entityRef: string | null;
    isDemo: boolean; score: number; level: string; status: string;
    hits: unknown; evaluationCount: number; assignedToUserId: string | null;
    decisionReason: string | null; decidedByUserId: string | null;
    decidedAt: Date | null; version: number;
    firstSeenAt: Date; lastEvaluatedAt: Date; createdAt: Date; updatedAt: Date;
  }) {
    return {
      id: row.id,
      entityType: row.entityType,
      entityId: row.entityId,
      entityRef: row.entityRef,
      isDemo: row.isDemo,
      dataScope: row.isDemo ? 'demo_or_mixed' : 'real',
      score: row.score,
      level: row.level,
      status: row.status,
      hits: row.hits,
      evaluationCount: row.evaluationCount,
      assignedToUserId: row.assignedToUserId,
      decisionReason: row.decisionReason,
      decidedByUserId: row.decidedByUserId,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      version: row.version,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastEvaluatedAt: row.lastEvaluatedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      automaticAction: 'none',
    };
  }

  async list(query: Record<string, string | undefined>) {
    const allowed = ['entityType', 'status', 'level', 'scope', 'minScore', 'q', 'page', 'pageSize'];
    const unknown = Object.keys(query).filter((k) => !allowed.includes(k));
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    const scope = parseScope(query.scope);
    const where: Prisma.RiskCaseWhereInput = {};
    if (scope !== 'all') where.isDemo = scope === 'demo';
    if (query.entityType !== undefined) {
      if (!(ENTITY_TYPES as readonly string[]).includes(query.entityType)) {
        throw bad('INVALID_ENTITY_TYPE', 'نوع كيان غير صالح', 'Invalid entity type');
      }
      where.entityType = query.entityType;
    }
    if (query.status !== undefined) {
      if (!(STATUSES as readonly string[]).includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة مراجعة غير صالحة', 'Invalid review status');
      }
      where.status = query.status;
    }
    if (query.level !== undefined) {
      if (!(LEVELS as readonly string[]).includes(query.level)) {
        throw bad('INVALID_LEVEL', 'مستوى مخاطر غير صالح', 'Invalid risk level');
      }
      where.level = query.level;
    }
    if (query.minScore !== undefined) {
      const min = Number(query.minScore);
      if (!Number.isInteger(min) || min < 0 || min > 100) {
        throw bad('INVALID_MIN_SCORE', 'أدنى درجة بين 0 و100', 'minScore must be 0-100');
      }
      where.score = { gte: min };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { entityRef: { contains: q, mode: 'insensitive' } },
        { entityId: { contains: q, mode: 'insensitive' } },
      ];
    }
    const page = Math.max(1, Math.min(10000, Number(query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Number(query.pageSize) || 20));
    const [rows, total] = await Promise.all([
      this.prisma.riskCase.findMany({
        where,
        orderBy: [{ score: 'desc' }, { lastEvaluatedAt: 'desc' }, { seq: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.riskCase.count({ where }),
    ]);
    return {
      data: rows.map((row) => this.publicCase(row)),
      meta: {
        page, pageSize, total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        scope,
        noteAr: 'إشارات مراجعة بشرية فقط بلا هاتف أو عنوان أو رموز؛ التجريبي موسوم.',
      },
    };
  }

  async summary(query: Record<string, string | undefined>) {
    const unknown = Object.keys(query).filter((k) => k !== 'scope');
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    const scope = parseScope(query.scope);
    const where: Prisma.RiskCaseWhereInput =
      scope === 'all' ? {} : { isDemo: scope === 'demo' };
    const [byStatus, byLevel, byEntity, openUrgent, total] = await Promise.all([
      this.prisma.riskCase.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.riskCase.groupBy({ by: ['level'], where, _count: { _all: true } }),
      this.prisma.riskCase.groupBy({ by: ['entityType'], where, _count: { _all: true } }),
      this.prisma.riskCase.count({
        where: {
          ...where,
          status: { in: ['open', 'under_review', 'appealed'] },
          level: { in: ['high', 'critical'] },
        },
      }),
      this.prisma.riskCase.count({ where }),
    ]);
    const toMap = (rows: Array<Record<string, unknown>>, key: string) =>
      Object.fromEntries(rows.map((r) => [
        String(r[key]),
        (r._count as { _all: number })._all,
      ]));
    return {
      scope, total, openUrgent,
      byStatus: toMap(byStatus as never, 'status'),
      byLevel: toMap(byLevel as never, 'level'),
      byEntityType: toMap(byEntity as never, 'entityType'),
      automaticAction: 'none',
      noteAr: 'عدّادات من حالات المخاطر الفعلية في القاعدة، مفصولة تجريبي/حقيقي بالنطاق.',
    };
  }

  async get(id: string) {
    const row = await this.prisma.riskCase.findUnique({ where: { id } });
    if (!row) throw notFound();
    return this.publicCase(row);
  }

  async auditTrail(id: string, query: Record<string, string | undefined>) {
    const unknown = Object.keys(query).filter((k) => !['page', 'pageSize'].includes(k));
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    const exists = await this.prisma.riskCase.findUnique({
      where: { id }, select: { id: true },
    });
    if (!exists) throw notFound();
    const page = Math.max(1, Math.min(10000, Number(query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Number(query.pageSize) || 50));
    const [rows, total] = await Promise.all([
      this.prisma.riskAuditLog.findMany({
        where: { caseId: id },
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.riskAuditLog.count({ where: { caseId: id } }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id, action: row.action,
        actorUserId: row.actorUserId, actorRole: row.actorRole,
        fromStatus: row.fromStatus, toStatus: row.toStatus,
        reason: row.reason, metadata: row.metadata,
        at: row.at.toISOString(),
      })),
      meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    };
  }

  /** انتقال حالة بشرط الحالة الحالية والإصدار — تزامن آمن بلا كتابة فوق قرار. */
  private async transition(
    actor: AuthPrincipal,
    id: string,
    input: {
      from: readonly RiskStatus[];
      to: RiskStatus;
      action: string;
      reason: string | null;
      assignSelf?: boolean;
      recordDecision?: boolean;
      expectedVersion?: unknown;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.riskCase.findUnique({ where: { id } });
      if (!existing) throw notFound();
      if (input.expectedVersion !== undefined
        && input.expectedVersion !== existing.version) {
        throw conflict(
          'RISK_VERSION_CONFLICT',
          'تغيّرت الحالة منذ قراءتها؛ حدّث الصفحة وراجع القرار الحالي',
          'The case changed since it was read; refresh and review the current decision',
        );
      }
      if (!(input.from as readonly string[]).includes(existing.status)) {
        throw conflict(
          'RISK_INVALID_TRANSITION',
          `لا يمكن تنفيذ هذا الإجراء من حالة ${existing.status}`,
          `This action is not allowed from status ${existing.status}`,
        );
      }
      const updated = await tx.riskCase.updateMany({
        where: { id, status: existing.status, version: existing.version },
        data: {
          status: input.to,
          version: { increment: 1 },
          ...(input.assignSelf ? { assignedToUserId: actor.userId } : {}),
          ...(input.recordDecision
            ? {
                decisionReason: input.reason,
                decidedByUserId: actor.userId,
                decidedAt: new Date(),
              }
            : {}),
        },
      });
      if (updated.count !== 1) {
        throw conflict(
          'RISK_VERSION_CONFLICT',
          'تغيّرت الحالة بتزامن؛ حدّث الصفحة وراجع القرار الحالي',
          'The case changed concurrently; refresh and review the current decision',
        );
      }
      await this.audit(tx, {
        caseId: id, action: input.action, actor,
        fromStatus: existing.status, toStatus: input.to,
        reason: input.reason,
        metadata: { score: existing.score, level: existing.level,
          isDemo: existing.isDemo, automaticAction: 'none' },
      });
      const row = await tx.riskCase.findUniqueOrThrow({ where: { id } });
      return {
        ...this.publicCase(row),
        noteAr:
          'قرار مراجعة موثق فقط: لم يُنفذ حظر أو تجميد مالي أو إلغاء تلقائياً. ' +
          'أي إجراء مؤثر يحتاج قراراً بشرياً مستقلاً في مساره وصلاحيته.',
      };
    });
  }

  async startReview(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = body === undefined || body === null ? {} : asObject(body);
    return this.transition(actor, id, {
      from: ['open', 'appealed'], to: 'under_review',
      action: 'review_started', reason: null, assignSelf: true,
      expectedVersion: dto.expectedVersion,
    });
  }

  async decide(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    const decision = dto.decision;
    if (typeof decision !== 'string'
      || !(DECISIONS as readonly string[]).includes(decision)) {
      throw bad(
        'INVALID_DECISION',
        'القرار: confirmed_risk أو dismissed أو false_positive أو closed',
        'Decision must be confirmed_risk, dismissed, false_positive or closed',
      );
    }
    return this.transition(actor, id, {
      from: ['open', 'under_review', 'appealed'],
      to: decision as RiskStatus,
      action: `decision_${decision}`,
      reason: requiredReason(dto),
      recordDecision: true,
      expectedVersion: dto.expectedVersion,
    });
  }

  /** اعتراض يسجّله المشرف عن الطرف المتأثر أو يصله عبر الدعم. */
  async appeal(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    return this.transition(actor, id, {
      from: DECIDED, to: 'appealed',
      action: 'appeal_recorded',
      reason: requiredReason(dto),
      expectedVersion: dto.expectedVersion,
    });
  }

  async reopen(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    return this.transition(actor, id, {
      from: [...DECIDED, 'appealed'], to: 'open',
      action: 'reopened_by_admin',
      reason: requiredReason(dto),
      expectedVersion: dto.expectedVersion,
    });
  }
}
