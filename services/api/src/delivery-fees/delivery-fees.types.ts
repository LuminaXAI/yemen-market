/**
 * الدفعة 15: جدول رسوم توصيل تديره الإدارة في PostgreSQL.
 * الأولوية الحتمية عند تعارض النطاقات (الأعلى أولاً):
 *  1 بائع+فئة+مديرية   2 بائع+فئة+منطقة   3 بائع+مديرية
 *  4 بائع+منطقة       5 بائع+فئة          6 بائع
 *  7 فئة+مديرية       8 فئة+منطقة         9 فئة
 * 10 مديرية          11 منطقة/نطاق مسافة 12 محافظة   13 عامة
 * وداخل الدرجة نفسها: محافظة محددة تتغلب على العامة، ومديرية+منطقة
 * معاً تتغلب على مديرية وحدها. الدفعة 25: قاعدة حي (neighborhood)
 * أخصّ جغرافياً من مديرية/منطقة داخل الدرجة نفسها وتتطلب حياً
 * مرجعياً مختاراً في العنوان. قاعدة بائع لا تنطبق إلا إذا كان كل
 * عناصر الطلب لذلك البائع، وقاعدة فئة إلا إذا كان كل العناصر من
 * تلك الفئة — طلب متعدد البائعين/الفئات يقع على قاعدة مديرية/
 * منطقة/محافظة/عامة، لا رقم صامت ولا رسم خاص يتسرب لغيره.
 * المنطقة تُحسم باختيار صريح في العنوان/الطلب أولاً ثم ربط
 * المديرية؛ حدود كم تضبطها الإدارة ولا تُحسب مسافة من خرائط خارجية.
 * الحد المجاني على مجموع العناصر بعد خصم الكوبون؛ غيابه = لا مجاني.
 * بلا قاعدة نشطة مطابقة يفشل الإتمام صراحة، لا رقم افتراضي صامت.
 */

export type DeliveryFeeBearer = 'customer' | 'seller' | 'platform';

export interface DeliveryFeeContext {
  governorateCode: string;
  districtCode: string;
  /** منطقة مختارة صراحة (عنوان/طلب)؛ وإلا ربط المديرية. */
  explicitZoneId?: string | null;
  /** حي مرجعي مختار في العنوان (الدفعة 25). */
  neighborhoodId?: string | null;
  /** بائعو عناصر الطلب (فريدون) وفئاتهم. */
  sellerIds: string[];
  categoryIds: string[];
  /** مجموع العناصر بعد خصم الكوبون — أساس الحد المجاني. */
  subtotalAfterDiscountYer: number;
  now: Date;
}

export interface ResolvedDeliveryZone {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  governorateCode: string;
  minDistanceM: number | null;
  maxDistanceM: number | null;
  isDemo: boolean;
  /** explicit: اختيار عنوان/طلب؛ district: ربط مديرية. */
  source: 'explicit' | 'district';
}

export interface ResolvedDeliveryFee {
  ruleId: string;
  /** وصف نطاق القاعدة المطبقة، مثال seller+district. */
  scope: string;
  priorityTier: number;
  governorateCode: string | null;
  districtCode: string | null;
  neighborhoodId: string | null;
  zoneId: string | null;
  sellerId: string | null;
  categoryId: string | null;
  baseFeeYer: number;
  freeThresholdYer: number | null;
  chargedFeeYer: number;
  isFree: boolean;
  isDemo: boolean;
  effectiveFrom: string;
  effectiveUntil: string | null;
  zone: ResolvedDeliveryZone | null;
  explanationAr: string;
  explanationEn: string;
}

export interface ReturnFeePolicySnapshot {
  version: number;
  customerFaultBearer: DeliveryFeeBearer;
  sellerFaultBearer: DeliveryFeeBearer;
  platformFaultBearer: DeliveryFeeBearer;
  defaultBearer: DeliveryFeeBearer;
}

/** فئة سبب إرجاع → من يتحمل الرسم بحسب لقطة سياسة الطلب. */
export function bearerForReturnReason(
  policy: ReturnFeePolicySnapshot,
  reasonCategory: string,
): DeliveryFeeBearer {
  switch (reasonCategory) {
    case 'changed_mind':
      return policy.customerFaultBearer;
    case 'damaged':
    case 'not_as_described':
    case 'missing_item':
    case 'wrong_item':
      return policy.sellerFaultBearer;
    default:
      return policy.defaultBearer;
  }
}
