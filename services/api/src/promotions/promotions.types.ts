/**
 * الدفعة 19 — عروض وكوبونات متقدمة تديرها الإدارة أو البائع.
 *
 * قواعد ثابتة موثقة:
 * - الخصم على مجموع العناصر المؤهلة داخل النطاق فقط، والحد الأدنى
 *   على المؤهل لا على كل السلة. لا خصم سالب ولا تجاوز المؤهل.
 * - ترتيب التوصيل: خصم العناصر أولاً، ثم حد التوصيل المجاني على
 *   (المجموع − الخصم)، ثم كوبون التوصيل المجاني يعفي الرسم
 *   المحصّل المتبقي فقط (إن كان مجانياً بالحد فلا إعفاء إضافي).
 * - البائع لا يتحمل خصماً إلا في عرض أنشأه بنفسه على متجره؛
 *   الإدارة لا تفرض تحمّل بائع، والبائع لا يفرض تحمّل منصة.
 * - الخاص مستهدف لعميل واحد: لغيره يبدو غير موجود تماماً في كل
 *   قائمة ومعاينة ورسالة خطأ.
 * - إلغاء الطلب أو انتهاء الدفع يحرر الاستخدام مرة واحدة فلا
 *   يُحتسب في الحدود (تغيير مقصود عن سلوك ما قبل الدفعة 19).
 */

export type DiscountType = 'percent' | 'fixed' | 'free_delivery';
export type DiscountBearer = 'platform' | 'seller';
export type CouponVisibility = 'public' | 'private';
export type CouponOwnerType = 'admin' | 'seller';

export const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,31}$/;

/** صف كوبون كما يُقرأ من PostgreSQL (حقول التقييم والعرض). */
export interface CouponRow {
  code: string;
  titleAr: string | null;
  titleEn: string | null;
  discountType: string;
  percentOff: number;
  fixedDiscountYer: number;
  maxDiscountYer: number | null;
  minSubtotalYer: number;
  firstOrderOnly: boolean;
  freeDelivery: boolean;
  discountBearer: string;
  visibility: string;
  targetCustomerId: string | null;
  ownerType: string;
  ownerSellerId: string | null;
  scopeSellerId: string | null;
  scopeCategoryId: string | null;
  scopeProductId: string | null;
  usageLimitTotal: number | null;
  usageLimitPerCustomer: number | null;
  isDemo: boolean;
  isActive: boolean;
  validFrom: Date;
  validUntil: Date;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CouponLine {
  productId: string;
  categoryId: string;
  sellerId: string;
  lineTotalYer: number;
}

export interface CouponAllocation {
  sellerId: string;
  lineGrossYer: number;
  eligibleGrossYer: number;
  discountShareYer: number;
  /** تُملأ بعد حلّ رسم التوصيل عند الإتمام/المعاينة. */
  deliveryDiscountShareYer: number;
  bearer: DiscountBearer;
}

export type CouponRejectReason =
  | 'COUPON_NOT_FOUND'
  | 'COUPON_NOT_ACTIVE'
  | 'COUPON_EXPIRED'
  | 'COUPON_ALREADY_USED'
  | 'COUPON_CUSTOMER_LIMIT_REACHED'
  | 'COUPON_USAGE_LIMIT_REACHED'
  | 'COUPON_FIRST_ORDER_ONLY'
  | 'COUPON_SCOPE_MISMATCH'
  | 'COUPON_MIN_SUBTOTAL';

export type CouponEvaluationResult =
  | {
      ok: true;
      eligibleSubtotalYer: number;
      discountYer: number;
      allocations: CouponAllocation[];
    }
  | {
      ok: false;
      reasonCode: CouponRejectReason;
      minSubtotalYer?: number;
      eligibleSubtotalYer?: number;
    };

export interface CouponEvalContext {
  customerId: string;
  nowMs: number;
  /** استخدامات redeemed غير المحررة لهذا العميل. */
  customerRedeemedCount: number;
  /** استخدامات redeemed غير المحررة لكل العملاء. */
  totalRedeemedCount: number;
  previousActiveOrders: number;
}

function isEligible(coupon: CouponRow, line: CouponLine): boolean {
  if (coupon.scopeSellerId && line.sellerId !== coupon.scopeSellerId) return false;
  if (coupon.scopeCategoryId && line.categoryId !== coupon.scopeCategoryId) {
    return false;
  }
  if (coupon.scopeProductId && line.productId !== coupon.scopeProductId) {
    return false;
  }
  return true;
}

/**
 * تقييم واحد يشاركه المعاينة ومعاملة الإتمام حتى لا يختلفا.
 * ترتيب الرفض: غير موجود/خاص لغير المستهدف، غير مفعّل/لم يبدأ،
 * منتهٍ، حد العميل، حد كلي، أول طلب، نطاق، حد أدنى.
 */
export function evaluateCoupon(
  coupon: CouponRow | null,
  lines: CouponLine[],
  ctx: CouponEvalContext,
): CouponEvaluationResult {
  if (
    !coupon
    || (coupon.visibility === 'private'
      && coupon.targetCustomerId !== ctx.customerId)
  ) {
    return { ok: false, reasonCode: 'COUPON_NOT_FOUND' };
  }
  if (!coupon.isActive || ctx.nowMs < coupon.validFrom.getTime()) {
    return { ok: false, reasonCode: 'COUPON_NOT_ACTIVE' };
  }
  if (ctx.nowMs > coupon.validUntil.getTime()) {
    return { ok: false, reasonCode: 'COUPON_EXPIRED' };
  }
  if (
    coupon.usageLimitPerCustomer !== null
    && ctx.customerRedeemedCount >= coupon.usageLimitPerCustomer
  ) {
    return {
      ok: false,
      reasonCode: coupon.usageLimitPerCustomer === 1
        ? 'COUPON_ALREADY_USED'
        : 'COUPON_CUSTOMER_LIMIT_REACHED',
    };
  }
  if (
    coupon.usageLimitTotal !== null
    && ctx.totalRedeemedCount >= coupon.usageLimitTotal
  ) {
    return { ok: false, reasonCode: 'COUPON_USAGE_LIMIT_REACHED' };
  }
  if (coupon.firstOrderOnly && ctx.previousActiveOrders > 0) {
    return { ok: false, reasonCode: 'COUPON_FIRST_ORDER_ONLY' };
  }
  const eligibleLines = lines.filter((l) => isEligible(coupon, l));
  const eligibleSubtotalYer = eligibleLines.reduce(
    (sum, l) => sum + l.lineTotalYer, 0,
  );
  const hasScope = Boolean(
    coupon.scopeSellerId || coupon.scopeCategoryId || coupon.scopeProductId,
  );
  if (hasScope && eligibleSubtotalYer <= 0) {
    return { ok: false, reasonCode: 'COUPON_SCOPE_MISMATCH' };
  }
  if (eligibleSubtotalYer < coupon.minSubtotalYer) {
    return {
      ok: false,
      reasonCode: 'COUPON_MIN_SUBTOTAL',
      minSubtotalYer: coupon.minSubtotalYer,
      eligibleSubtotalYer,
    };
  }
  let discountYer = 0;
  if (coupon.discountType === 'percent') {
    discountYer = Math.floor((eligibleSubtotalYer * coupon.percentOff) / 100);
  } else if (coupon.discountType === 'fixed') {
    discountYer = coupon.fixedDiscountYer;
  }
  if (coupon.maxDiscountYer !== null) {
    discountYer = Math.min(discountYer, coupon.maxDiscountYer);
  }
  discountYer = Math.max(0, Math.min(discountYer, eligibleSubtotalYer));

  // توزيع على البائعين بتناسب تراكمي دقيق: مجموع الحصص = الخصم
  // بالضبط ولا حصة تتجاوز مؤهل بائعها.
  const bySeller = new Map<string, { line: number; eligible: number }>();
  for (const line of lines) {
    const row = bySeller.get(line.sellerId) ?? { line: 0, eligible: 0 };
    row.line += line.lineTotalYer;
    if (isEligible(coupon, line)) row.eligible += line.lineTotalYer;
    bySeller.set(line.sellerId, row);
  }
  const bearer = coupon.discountBearer as DiscountBearer;
  const allocations: CouponAllocation[] = [];
  let allocatedEligible = 0;
  let allocatedDiscount = 0;
  for (const sellerId of [...bySeller.keys()].sort()) {
    const row = bySeller.get(sellerId)!;
    allocatedEligible += row.eligible;
    const cumulative = eligibleSubtotalYer > 0
      ? Math.floor((allocatedEligible * discountYer) / eligibleSubtotalYer)
      : 0;
    const share = cumulative - allocatedDiscount;
    allocatedDiscount = cumulative;
    allocations.push({
      sellerId,
      lineGrossYer: row.line,
      eligibleGrossYer: row.eligible,
      discountShareYer: share,
      deliveryDiscountShareYer: 0,
      bearer,
    });
  }
  return { ok: true, eligibleSubtotalYer, discountYer, allocations };
}

/**
 * توزيع إعفاء رسم التوصيل على التوزيعات: تحمّل بائع يقع كله على
 * بائع العرض؛ تحمّل منصة يوزع تناسبياً على المؤهل للمطابقة.
 */
export function allocateDeliveryDiscount(
  coupon: CouponRow,
  allocations: CouponAllocation[],
  deliveryDiscountYer: number,
): CouponAllocation[] {
  if (deliveryDiscountYer <= 0) return allocations;
  if (coupon.discountBearer === 'seller') {
    return allocations.map((a) => ({
      ...a,
      deliveryDiscountShareYer: a.sellerId === coupon.ownerSellerId
        ? deliveryDiscountYer
        : 0,
    }));
  }
  const eligibleTotal = allocations.reduce(
    (sum, a) => sum + a.eligibleGrossYer, 0,
  );
  let allocatedEligible = 0;
  let allocated = 0;
  return allocations.map((a) => {
    allocatedEligible += a.eligibleGrossYer;
    const cumulative = eligibleTotal > 0
      ? Math.floor((allocatedEligible * deliveryDiscountYer) / eligibleTotal)
      : 0;
    const share = cumulative - allocated;
    allocated = cumulative;
    return { ...a, deliveryDiscountShareYer: share };
  });
}

/** رسائل رفض واضحة للمؤهل؛ الخاص لغير المستهدف = غير موجود. */
export function couponRejectMessage(
  reasonCode: string,
  extra: { minSubtotalYer?: number; eligibleSubtotalYer?: number } = {},
): { status: number; code: string; messageAr: string; messageEn: string } {
  switch (reasonCode) {
    case 'COUPON_NOT_ACTIVE':
      return { status: 400, code: reasonCode, messageAr: 'الكوبون لم يبدأ بعد أو معطّل', messageEn: 'Coupon is not active yet or is disabled' };
    case 'COUPON_EXPIRED':
      return { status: 400, code: reasonCode, messageAr: 'انتهت صلاحية الكوبون', messageEn: 'Coupon has expired' };
    case 'COUPON_ALREADY_USED':
      return { status: 409, code: reasonCode, messageAr: 'استخدمت هذا الكوبون من قبل', messageEn: 'You already used this coupon' };
    case 'COUPON_CUSTOMER_LIMIT_REACHED':
      return { status: 409, code: reasonCode, messageAr: 'بلغت حد استخدامك لهذا الكوبون', messageEn: 'You reached your usage limit for this coupon' };
    case 'COUPON_USAGE_LIMIT_REACHED':
      return { status: 409, code: reasonCode, messageAr: 'استُنفدت استخدامات هذا الكوبون', messageEn: 'This coupon usage limit is exhausted' };
    case 'COUPON_FIRST_ORDER_ONLY':
      return { status: 409, code: reasonCode, messageAr: 'هذا الكوبون لأول طلب فقط ولديك طلبات سابقة', messageEn: 'This coupon is for the first order only and you have previous orders' };
    case 'COUPON_SCOPE_MISMATCH':
      return { status: 400, code: reasonCode, messageAr: 'الكوبون لا ينطبق على عناصر سلتك (نطاق بائع/تصنيف/منتج محدد)', messageEn: 'Coupon does not apply to your cart items (seller/category/product scope)' };
    case 'COUPON_MIN_SUBTOTAL':
      return {
        status: 400, code: reasonCode,
        messageAr: `الكوبون يعمل عند مجموع عناصر مؤهلة ${extra.minSubtotalYer} ريال فأكثر (مجموعك المؤهل ${extra.eligibleSubtotalYer})`,
        messageEn: `Coupon needs eligible items of at least ${extra.minSubtotalYer} YER (yours is ${extra.eligibleSubtotalYer})`,
      };
    default:
      return { status: 404, code: 'COUPON_NOT_FOUND', messageAr: 'الكوبون غير موجود', messageEn: 'Coupon not found' };
  }
}
