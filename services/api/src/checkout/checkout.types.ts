/**
 * أنواع سلة العميل وعناوينه وكوبون أول طلب وإتمام COD. كل المبالغ
 * أعداد صحيحة بالريال اليمني (YER). السلة والعناوين والكوبون وعدم
 * التكرار والطلبات في PostgreSQL وحده (DB-7)، والإتمام معاملة واحدة.
 */

import type { PublicSellerClosure } from '../seller-closure/closure-shared';

export type { PublicSellerClosure };

/** حدود موثقة لمنع الإساءة في الإطلاق التجريبي (تُضبط لاحقاً من الإدارة). */
export const MAX_QTY_PER_LINE = 20;
export const MAX_CART_LINES = 50;
export const MAX_CART_TOTAL_QTY = 100;
export const MAX_ADDRESSES_PER_CUSTOMER = 10;

/**
 * قاعدة كوبون من صف coupons في القاعدة (الدفعة 19: نسبة/ثابت/
 * توصيل مجاني، نطاق، حدود استخدام، تحمّل، خاص/عام). FIRST10
 * المزروع: 10% بسقف 5000 وحد أدنى 10000 وأول طلب ومرة لكل عميل
 * وتحمّل منصة، موسوم تجريبياً.
 */
export interface CouponRule {
  code: string;
  titleAr?: string | null;
  titleEn?: string | null;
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
  isActive?: boolean;
  validFrom: string;
  validUntil: string;
}

/**
 * مهلات موثقة: صفوف claimed/processing الانتقالية القديمة تنتهي بعد
 * 15 دقيقة فتُستبدل داخل معاملة الإتمام بدل أن تعلق للأبد، ومفتاح
 * مكتمل ينتهي بعد 24 ساعة فيُعاد استخدامه بعدها. الاستخدام
 * المستهلَك (redeemed) لا ينتهي، وإلغاء الطلب لا يحرّره.
 */
export const IDEMPOTENCY_COMPLETED_TTL_MS = 24 * 60 * 60 * 1000;

/** كود كوبون أول طلب؛ قيمته تُقرأ من صف coupons في القاعدة فقط. */
export const FIRST_ORDER_COUPON_CODE = 'FIRST10';

export interface CartItem {
  productId: string;
  variantId: string;
  quantity: number;
  /** لقطة أسماء وقت الإضافة حتى يظهر السطر حتى لو أُخفي المنتج لاحقاً. */
  productNameAr?: string;
  productNameEn?: string;
  variantNameAr?: string;
  variantNameEn?: string;
  sellerId?: string;
  /** سعر الوحدة لحظة أول إضافة — لتنبيه العميل عند تغيّر السعر. */
  unitPriceAtAddYer: number;
  addedAt: string;
  updatedAt: string;
}

export interface Cart {
  customerId: string;
  items: CartItem[];
  updatedAt: string;
}

export type CartLineStatus =
  | 'available'
  | 'out_of_stock'
  | 'insufficient_stock'
  | 'unavailable';

export interface BilingualWarning {
  code: string;
  messageAr: string;
  messageEn: string;
}

export interface CartLineView {
  productId: string;
  variantId: string;
  sellerId?: string;
  sellerNameAr?: string;
  sellerNameEn?: string;
  /** الدفعة 55: إغلاق متجر السطر المؤقت (نشط يمنع الإتمام). */
  sellerClosure?: PublicSellerClosure | null;
  productNameAr?: string;
  productNameEn?: string;
  variantNameAr?: string;
  variantNameEn?: string;
  quantity: number;
  unitPriceAtAddYer: number;
  /** null عند عدم توفر المنتج/المتغير حالياً (إخفاء/إيقاف/حذف/تعطيل). */
  currentUnitPriceYer: number | null;
  priceChanged: boolean;
  availableStock: number | null;
  status: CartLineStatus;
  /** صفر للسطور غير القابلة للشراء — لا تدخل في المجموع. */
  lineTotalYer: number;
  warnings: BilingualWarning[];
}

export interface CouponEvaluation {
  code: string;
  titleAr?: string | null;
  titleEn?: string | null;
  discountType: string;
  percentOff: number;
  fixedDiscountYer: number;
  maxDiscountYer: number | null;
  minSubtotalYer: number;
  eligibleSubtotalYer: number;
  discountYer: number;
  freeDelivery: boolean;
  discountBearer: string;
  isDemo: boolean;
}

export interface CartSummary {
  customerId: string;
  items: CartLineView[];
  itemCount: number;
  totalQuantity: number;
  /** مجموع السطور القابلة للشراء بالأسعار الحالية. */
  subtotalYer: number;
  discountYer: number;
  /** إعفاء رسم توصيل بكوبون توصيل مجاني بعد حد التوصيل المجاني. */
  couponDeliveryDiscountYer: number;
  coupon?: CouponEvaluation;
  /** خصم نقاط ولاء مطلوب في المعاينة (الدفعة 39)؛ صفر بلا طلب. */
  loyaltyDiscountYer: number;
  loyalty?: {
    isEnabled: boolean;
    scope: string;
    isDemo: boolean;
    appliesToYou: boolean;
    balancePoints: number;
    balanceDemoPoints: number;
    balanceRealPoints: number;
    maxPoints: number;
    maxDiscountYer: number;
    requestedPoints: number;
    discountYer: number;
    minRedeemPoints: number;
    redeemStepPoints: number;
    redeemYerPerPoint: number;
    maxRedeemPercent: number;
    disclaimerAr: string;
    disclaimerEn: string;
  };
  /** تقديري حسب العنوان المختار/الافتراضي؛ null بلا عنوان أو بلا قاعدة مطابقة. */
  deliveryFeeEstimateYer: number | null;
  /** تفاصيل قاعدة الرسم المطبقة وسببها (الدفعة 15)؛ null عند غيابها. */
  deliveryFee: {
    ruleId: string;
    scope: string;
    baseFeeYer: number;
    chargedFeeYer: number;
    freeThresholdYer: number | null;
    isFree: boolean;
    isDemo: boolean;
    zoneId: string | null;
    zoneNameAr: string | null;
    zoneNameEn: string | null;
    explanationAr: string;
    explanationEn: string;
  } | null;
  deliveryAddressId?: string;
  /** الدفعة 75: نافذة توصيل مفضلة معروضة في المعاينة؛ null بلا اختيار. */
  deliveryWindow?: {
    date: string; code: string;
    labelAr: string; labelEn: string;
    noteAr: string; noteEn: string;
  } | null;
  totalEstimateYer: number;
  /** محفظة نقدية (الدفعة 46): رصيد مفصول وحد إنفاق ومبلغ مطلوب وباقٍ. */
  wallet?: {
    isEnabled: boolean;
    scope: string;
    isDemo: boolean;
    appliesToYou: boolean;
    availableYer: number;
    availableDemoYer: number;
    availableRealYer: number;
    heldDemoYer: number;
    heldRealYer: number;
    maxSpendPerOrderYer: number;
    maxWalletYer: number;
    requestedYer: number;
    amountDueEstimateYer: number;
    disclaimerAr: string;
    disclaimerEn: string;
  };
  /** الدفعة 55: بائعون مغلقون نشطاً في السلة (حاجب إتمام صريح). */
  closedSellers?: Array<{
    sellerId: string;
    sellerNameAr?: string;
    sellerNameEn?: string;
    closure: PublicSellerClosure;
  }>;
  currency: 'YER';
  canCheckout: boolean;
  checkoutBlockers: BilingualWarning[];
  updatedAt: string;
}

export interface CustomerAddress {
  id: string;
  customerId: string;
  label?: string;
  recipientName: string;
  /** هاتف يمني مطبّع +9677xxxxxxxx */
  phone: string;
  governorateCode: string;
  districtCode: string;
  /** منطقة توصيل مختارة صراحة لهذا العنوان (اختيارية). */
  deliveryZoneId?: string;
  neighborhood?: string;
  /** حي مرجعي مختار متسلسلاً (الدفعة 25)؛ النص الحر يبقى للتوافق. */
  neighborhoodId?: string;
  street: string;
  landmark?: string;
  notes?: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CouponRedemption {
  id: string;
  customerId: string;
  code: string;
  /** claimed: صف انتقالي قديم؛ redeemed: مربوط بطلب ناجح بـFK. */
  status: 'claimed' | 'redeemed' | 'released';
  operationId: string;
  /** orderId مفتاح أجنبي حقيقي إلى orders. */
  orderId?: string;
  orderNumber?: string;
  discountYer: number;
  at: string;
  claimExpiresAt: string;
}

export type CouponAuditAction =
  | 'coupon_applied' | 'coupon_rejected' | 'coupon_released';

export interface CouponAuditEntry {
  id: string;
  action: CouponAuditAction;
  customerId: string;
  code: string;
  orderId?: string;
  discountYer?: number;
  /** كود سبب الرفض عند الرفض. */
  reasonCode?: string;
  source: 'preview' | 'checkout' | 'order_cancel' | 'payment_expire';
  at: string;
}

export interface FirstOrderCouponStatus {
  code: string;
  percentOff: number;
  maxDiscountYer: number | null;
  minSubtotalYer: number;
  validUntil: string;
  eligible: boolean;
  alreadyUsed: boolean;
  hasPreviousOrders: boolean;
  messageAr: string;
  messageEn: string;
}
