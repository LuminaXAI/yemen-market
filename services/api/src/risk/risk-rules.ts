/**
 * الدفعة 35 — قواعد مخاطر معلنة شفافة (لا نموذج غامض).
 *
 * كل قاعدة: كيان ونافذة وحد ونقاط ثابتة وشرح عربي/إنجليزي. الدرجة
 * مجموع نقاط القواعد المنطبقة بسقف 100، والمستوى من حدود معلنة.
 * الدرجة إشارة لمراجعة بشرية فقط: لا حظر ولا تجميد مالي ولا إلغاء
 * تلقائي بناء عليها في أي مسار. تغيير حد أو نقاط قرار تشغيلي
 * موثق هنا وفي DECISIONS، ويظهر للمشرف في GET /admin/risk/rules.
 */

export type RiskEntityType =
  | 'order' | 'account' | 'seller' | 'driver'
  | 'collection' | 'return' | 'coupon';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type RiskStatus =
  | 'open' | 'under_review' | 'confirmed_risk' | 'dismissed'
  | 'false_positive' | 'appealed' | 'closed';

export interface RiskRule {
  code: string;
  entityType: RiskEntityType;
  windowDays: number;
  points: number;
  titleAr: string;
  titleEn: string;
  /** وصف الحد المعلن كما يراه المشرف. */
  thresholdAr: string;
  thresholdEn: string;
}

export interface RiskHit {
  ruleCode: string;
  points: number;
  /** القيمة الملاحظة من قاعدة البيانات الفعلية (عدد/نسبة/مبلغ). */
  observed: number;
  observedUnit: 'count' | 'percent' | 'yer';
  windowDays: number;
  explanationAr: string;
  explanationEn: string;
}

export const RISK_RULES: readonly RiskRule[] = [
  // حساب عميل
  { code: 'account_cancel_rate', entityType: 'account', windowDays: 90, points: 30,
    titleAr: 'نسبة إلغاء طلبات مرتفعة', titleEn: 'High order cancellation rate',
    thresholdAr: '4 طلبات فأكثر في 90 يوماً ونسبة الملغي 50% فأكثر',
    thresholdEn: 'At least 4 orders in 90 days with at least 50% cancelled' },
  { code: 'account_cod_refusals', entityType: 'account', windowDays: 90, points: 30,
    titleAr: 'رفض دفع عند الاستلام متكرر', titleEn: 'Repeated COD refusals',
    thresholdAr: 'رفضان فأكثر لتحصيل COD في 90 يوماً',
    thresholdEn: 'At least 2 refused COD collections in 90 days' },
  { code: 'account_return_rate', entityType: 'account', windowDays: 90, points: 25,
    titleAr: 'إرجاعات متكررة', titleEn: 'Frequent returns',
    thresholdAr: '3 إرجاعات فأكثر في 90 يوماً',
    thresholdEn: 'At least 3 return requests in 90 days' },
  { code: 'account_disputes', entityType: 'account', windowDays: 90, points: 20,
    titleAr: 'منازعات متكررة', titleEn: 'Frequent disputes',
    thresholdAr: '3 منازعات فأكثر في 90 يوماً',
    thresholdEn: 'At least 3 disputes in 90 days' },
  { code: 'account_coupon_releases', entityType: 'account', windowDays: 30, points: 15,
    titleAr: 'تحرير كوبونات متكرر بعد إلغاء/انتهاء', titleEn: 'Repeated coupon releases',
    thresholdAr: '3 استخدامات كوبون محررة فأكثر في 30 يوماً',
    thresholdEn: 'At least 3 released coupon redemptions in 30 days' },
  // طلب
  { code: 'order_high_value_new_account', entityType: 'order', windowDays: 7, points: 25,
    titleAr: 'طلب عالي القيمة من حساب حديث', titleEn: 'High-value order from a new account',
    thresholdAr: 'إجمالي 150000 ريال فأكثر وحساب عمره أقل من 7 أيام وقت الطلب',
    thresholdEn: 'Total at least 150000 YER and account younger than 7 days at order time' },
  { code: 'order_coupon_share', entityType: 'order', windowDays: 0, points: 20,
    titleAr: 'خصم كوبون يغطي حصة كبيرة من الطلب', titleEn: 'Coupon covers a large share of the order',
    thresholdAr: 'خصم الكوبون 40% فأكثر من مجموع العناصر',
    thresholdEn: 'Coupon discount at least 40% of items subtotal' },
  { code: 'order_phone_differs', entityType: 'order', windowDays: 0, points: 15,
    titleAr: 'هاتف الطلب يختلف عن هاتف الحساب', titleEn: 'Order phone differs from account phone',
    thresholdAr: 'رقم هاتف الطلب لا يطابق رقم حساب العميل (فحص تطابق فقط، لا يعرض الرقم)',
    thresholdEn: 'Order phone does not match the account phone (match check only, number never shown)' },
  { code: 'order_repeat_cancelled_phone', entityType: 'order', windowDays: 30, points: 20,
    titleAr: 'طلبات ملغاة سابقة بنفس هاتف الطلب', titleEn: 'Earlier cancelled orders with the same order phone',
    thresholdAr: '3 طلبات ملغاة فأكثر بنفس الهاتف في 30 يوماً قبل هذا الطلب',
    thresholdEn: 'At least 3 earlier cancelled orders with the same phone in 30 days' },
  // بائع
  { code: 'seller_dispute_rate', entityType: 'seller', windowDays: 90, points: 25,
    titleAr: 'منازعات بائع متكررة', titleEn: 'Frequent seller disputes',
    thresholdAr: '3 منازعات فأكثر على البائع في 90 يوماً',
    thresholdEn: 'At least 3 disputes against the seller in 90 days' },
  { code: 'seller_return_rate', entityType: 'seller', windowDays: 90, points: 25,
    titleAr: 'إرجاعات بائع متكررة', titleEn: 'Frequent seller returns',
    thresholdAr: '3 إرجاعات فأكثر على منتجات البائع في 90 يوماً',
    thresholdEn: 'At least 3 returns on the seller products in 90 days' },
  { code: 'seller_cancel_rate', entityType: 'seller', windowDays: 90, points: 20,
    titleAr: 'نسبة إلغاء طلبات بائع مرتفعة', titleEn: 'High seller order cancellation rate',
    thresholdAr: '5 طلبات فأكثر فيها منتجات البائع في 90 يوماً ونسبة الملغي 40% فأكثر',
    thresholdEn: 'At least 5 orders containing seller items in 90 days with at least 40% cancelled' },
  { code: 'seller_review_reports', entityType: 'seller', windowDays: 90, points: 15,
    titleAr: 'بلاغات مراجعات متكررة', titleEn: 'Frequent review reports',
    thresholdAr: '3 بلاغات مراجعات فأكثر على منتجات البائع في 90 يوماً',
    thresholdEn: 'At least 3 review reports on the seller products in 90 days' },
  // سائق
  { code: 'driver_unsettled_cod_old', entityType: 'driver', windowDays: 7, points: 30,
    titleAr: 'نقد COD محصّل غير مسوّى قديم', titleEn: 'Old unsettled collected COD cash',
    thresholdAr: 'مبلغ محصّل غير مسوّى أكبر من صفر وأقدم تحصيل غير مسوّى قبل 7 أيام فأكثر',
    thresholdEn: 'Unsettled collected amount above zero with oldest unsettled collection at least 7 days old' },
  { code: 'driver_shortfall_reasons', entityType: 'driver', windowDays: 90, points: 25,
    titleAr: 'أسباب نقص تحصيل متكررة', titleEn: 'Repeated COD shortfall reasons',
    thresholdAr: 'شحنتان فأكثر بسبب نقص تحصيل موثق في 90 يوماً',
    thresholdEn: 'At least 2 shipments with a documented COD shortfall reason in 90 days' },
  { code: 'driver_delivery_failures', entityType: 'driver', windowDays: 90, points: 20,
    titleAr: 'تعذر تسليم متكرر', titleEn: 'Repeated delivery failures',
    thresholdAr: '3 شحنات فأكثر بحالة تعذر تسليم/مرتجعة في 90 يوماً',
    thresholdEn: 'At least 3 failed or returned shipments in 90 days' },
  { code: 'driver_otp_attempts', entityType: 'driver', windowDays: 90, points: 20,
    titleAr: 'محاولات رمز تسليم خاطئة متكررة', titleEn: 'Repeated wrong delivery-code attempts',
    thresholdAr: 'شحنتان فأكثر بثلاث محاولات رمز خاطئة فأكثر في 90 يوماً (الرمز نفسه لا يُعرض أبداً)',
    thresholdEn: 'At least 2 shipments with at least 3 wrong delivery-code attempts in 90 days (code never shown)' },
  // تحصيل (شحنة)
  { code: 'collection_refused', entityType: 'collection', windowDays: 0, points: 35,
    titleAr: 'رفض تحصيل COD', titleEn: 'COD collection refused',
    thresholdAr: 'تحصيل واحد على الأقل بنتيجة رفض لهذه الشحنة',
    thresholdEn: 'At least one refused collection outcome on this shipment' },
  { code: 'collection_partial_shortfall', entityType: 'collection', windowDays: 0, points: 25,
    titleAr: 'تحصيل جزئي بنقص كبير', titleEn: 'Partial collection with large shortfall',
    thresholdAr: 'المحصّل أقل من 70% من المستحق مع تحصيل جزئي موثق',
    thresholdEn: 'Collected below 70% of due with a documented partial collection' },
  // إرجاع
  { code: 'return_repeat_customer', entityType: 'return', windowDays: 90, points: 20,
    titleAr: 'إرجاع ضمن سلسلة إرجاعات عميل', titleEn: 'Return within a customer return series',
    thresholdAr: 'للعميل 3 إرجاعات فأكثر في 90 يوماً وهذا أحدها',
    thresholdEn: 'Customer has at least 3 returns in 90 days and this is one of them' },
  { code: 'return_inspection_mismatch', entityType: 'return', windowDays: 0, points: 25,
    titleAr: 'فحص إرجاع تالف/ناقص', titleEn: 'Return inspection damaged or missing',
    thresholdAr: 'عنصر مرتجع واحد على الأقل فُحص تالفاً أو ناقصاً',
    thresholdEn: 'At least one returned item inspected as damaged or missing' },
  { code: 'return_high_refund_share', entityType: 'return', windowDays: 0, points: 15,
    titleAr: 'استرداد يغطي حصة كبيرة من الطلب', titleEn: 'Refund covers a large share of the order',
    thresholdAr: 'مجموع استردادات الإرجاع 80% فأكثر من إجمالي الطلب',
    thresholdEn: 'Return refunds total at least 80% of the order total' },
  // كوبون
  { code: 'coupon_velocity', entityType: 'coupon', windowDays: 1, points: 25,
    titleAr: 'سرعة استخدام كوبون غير معتادة', titleEn: 'Unusual coupon redemption velocity',
    thresholdAr: '20 استخداماً مسترداً فأكثر في 24 ساعة',
    thresholdEn: 'At least 20 redeemed uses in 24 hours' },
  { code: 'coupon_release_rate', entityType: 'coupon', windowDays: 30, points: 20,
    titleAr: 'نسبة تحرير كوبون مرتفعة', titleEn: 'High coupon release rate',
    thresholdAr: '5 استخدامات فأكثر في 30 يوماً ونسبة المحرر 50% فأكثر',
    thresholdEn: 'At least 5 uses in 30 days with at least 50% released' },
  { code: 'coupon_single_customer_share', entityType: 'coupon', windowDays: 30, points: 15,
    titleAr: 'تركز استخدام كوبون عند عميل واحد', titleEn: 'Coupon use concentrated in one customer',
    thresholdAr: '5 استخدامات مستردة فأكثر في 30 يوماً وعميل واحد 60% فأكثر منها',
    thresholdEn: 'At least 5 redeemed uses in 30 days with one customer at least 60%' },
] as const;

export const RISK_RULE_BY_CODE: ReadonlyMap<string, RiskRule> = new Map(
  RISK_RULES.map((rule) => [rule.code, rule]),
);

/** حدود المستويات المعلنة: منخفض <30، متوسط 30-59، عالٍ 60-84، حرج 85+. */
export function riskLevelFor(score: number): RiskLevel {
  if (score >= 85) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

export function riskScoreOf(hits: readonly RiskHit[]): number {
  return Math.min(100, hits.reduce((sum, hit) => sum + hit.points, 0));
}

export function makeHit(
  code: string,
  observed: number,
  observedUnit: RiskHit['observedUnit'],
  detailAr: string,
  detailEn: string,
): RiskHit {
  const rule = RISK_RULE_BY_CODE.get(code);
  if (!rule) throw new Error(`Unknown risk rule: ${code}`);
  return {
    ruleCode: code,
    points: rule.points,
    observed,
    observedUnit,
    windowDays: rule.windowDays,
    explanationAr: `${rule.titleAr}: ${detailAr} (الحد: ${rule.thresholdAr})`,
    explanationEn: `${rule.titleEn}: ${detailEn} (threshold: ${rule.thresholdEn})`,
  };
}
