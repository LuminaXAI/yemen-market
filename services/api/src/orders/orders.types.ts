/**
 * أنواع نواة الطلب: دفع عند الاستلام (COD) أو تحويل يدوي بإيصال
 * واعتماد إدارة (الدفعة 11)، وحالة الدفع منفصلة عن حالة الطلب.
 * هذه الأشكال هي عقد الـ API الحالي، وتسكن منذ DB-5 جداول
 * orders / order_items / order_audit_log في PostgreSQL دون تغيير العقد.
 */

export type OrderStatus =
  | 'pending_confirmation'
  | 'confirmed'
  | 'preparing'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export const ORDER_STATUSES: readonly OrderStatus[] = [
  'pending_confirmation',
  'confirmed',
  'preparing',
  'out_for_delivery',
  'delivered',
  'cancelled',
] as const;

/** طرق الدفع: عند الاستلام، أو تحويل يدوي بإيصال واعتماد إدارة. */
export type PaymentMethod = 'cod' | 'manual_transfer';

/** حالات دفع التحويل اليدوي الصارمة (الدفعة 11). */
export type ManualPaymentStatus =
  | 'PENDING_PAYMENT'
  | 'RECEIPT_SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'REFUND_PENDING'
  | 'REFUNDED';

export interface OrderItem {
  /** معرّف عنصر الطلب (الدفعة 13: إرجاع عنصر محدد). */
  id?: string;
  productId: string;
  variantId: string;
  /** لقطة بائع المنتج وقت الطلب، لصلاحيات البائع على طلباته. */
  sellerId?: string;
  /** لقطة اسم وقت الطلب (إن توفرت من الكتالوج) حتى لا يتغير الطلب بتغيّر الكتالوج. */
  productNameAr?: string;
  productNameEn?: string;
  variantNameAr?: string;
  variantNameEn?: string;
  quantity: number;
  /** سعر الوحدة بالريال اليمني وقت إنشاء الطلب. */
  unitPriceYer: number;
  lineTotalYer: number;
}

export type AuditAction = 'created' | 'status_changed' | 'cancelled';

export interface AuditEntry {
  action: AuditAction;
  /** من نفّذ الحدث (هوية المستخدم ودوره)، إن عُرف. */
  actorUserId?: string;
  actorRole?: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  /** وقت الحدث بصيغة ISO 8601. */
  at: string;
}

/** لقطة عنوان التوصيل وقت إتمام الطلب — لا تتغير بتعديل العنوان المحفوظ لاحقاً. */
export interface OrderAddressSnapshot {
  addressId?: string;
  recipientName: string;
  phone: string;
  governorateCode: string;
  districtCode: string;
  deliveryZoneId?: string;
  neighborhood?: string;
  neighborhoodId?: string;
  governorateNameAr?: string;
  governorateNameEn?: string;
  districtNameAr?: string;
  districtNameEn?: string;
  neighborhoodCode?: string;
  neighborhoodNameAr?: string;
  neighborhoodNameEn?: string;
  street: string;
  landmark?: string;
  notes?: string;
}

/** لقطة رسم التوصيل وسياسة تحمّله عند الإرجاع وقت إنشاء الطلب. */
export interface OrderDeliveryFeeSnapshot {
  ruleId: string;
  scope: string;
  priorityTier: number | null;
  baseFeeYer: number;
  chargedFeeYer: number;
  freeThresholdYer: number | null;
  isFree: boolean;
  isDemo: boolean;
  governorateCode: string | null;
  districtCode: string | null;
  neighborhoodId: string | null;
  zoneId: string | null;
  zoneCode: string | null;
  zoneNameAr: string | null;
  /** لقطة تاريخية بلا عمود إنجليزي: غيابه fallback عربي صريح (دفعة 51). */
  zoneNameEn?: string | null;
  sellerId: string | null;
  categoryId: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  explanationAr: string | null;
  explanationEn: string | null;
  returnPolicy: {
    version: number | null;
    customerFaultBearer: string | null;
    sellerFaultBearer: string | null;
    platformFaultBearer: string | null;
    defaultBearer: string | null;
  };
}

/** لقطة كوبون كاملة وقت الطلب وتوزيع خصمه على البائعين (الدفعة 19). */
export interface OrderCouponSnapshot {
  code: string;
  titleAr: string | null;
  titleEn: string | null;
  discountType: string | null;
  percentOff: number | null;
  fixedDiscountYer: number | null;
  maxDiscountYer: number | null;
  minSubtotalYer: number | null;
  eligibleSubtotalYer: number | null;
  bearer: string | null;
  freeDelivery: boolean;
  deliveryDiscountYer: number;
  scopeSellerId: string | null;
  scopeCategoryId: string | null;
  scopeProductId: string | null;
  ownerType: string | null;
  ownerSellerId: string | null;
  firstOrderOnly: boolean | null;
  usageLimitTotal: number | null;
  usageLimitPerCustomer: number | null;
  isDemo: boolean | null;
  validFrom: string | null;
  validUntil: string | null;
  allocations: {
    sellerId: string;
    lineGrossYer: number;
    eligibleGrossYer: number;
    discountShareYer: number;
    deliveryDiscountShareYer: number;
    bearer: string;
  }[];
}

/** لقطة ولاء وقت الطلب (الدفعة 39): نقاط مستبدلة وخصمها وقواعد الكسب. */
export interface OrderLoyaltySnapshot {
  pointsRedeemed: number;
  discountYer: number;
  scope: string | null;
  isDemo: boolean | null;
  earnPerYer: number | null;
  redeemYerPerPoint: number | null;
  expiryDays: number | null;
  maxEarnPoints: number | null;
  rulesVersion: number | null;
  earnOnCod: boolean | null;
  earnOnManualTransfer: boolean | null;
}

/** لقطة محفظة وقت الطلب (الدفعة 46): مبلغ محجوز ونطاقه وإصدار قواعده. */
export interface OrderWalletSnapshot {
  paidYer: number;
  scope: string | null;
  isDemo: boolean | null;
  rulesVersion: number | null;
}

export interface OrderConsentSnapshot {
  termsVersionId: string | null;
  termsVersion: number | null;
  privacyVersionId: string | null;
  privacyVersion: number | null;
  marketingConsented: boolean | null;
  marketingVersion: number | null;
}

export interface OrderDeliveryWindow {
  date: string;
  code: 'morning' | 'afternoon' | 'evening' | 'any';
  labelAr: string;
  labelEn: string;
  noteAr: string;
  noteEn: string;
}

export interface Order {
  id: string;
  /** مالك الطلب (حساب العميل المنشئ) — أساس عزل الطلبات. */
  customerId: string;
  /** رقم طلب مقروء للعميل، مثال: YM-20261218-0001 */
  orderNumber: string;
  customerName: string;
  /** رقم هاتف يمني مطبّع بصيغة +9677xxxxxxxx */
  phone: string;
  governorateCode: string;
  districtCode: string;
  address: string;
  notes?: string;
  /** آخر تعديل عميل لملاحظة التوصيل قبل الإرسال (154). */
  deliveryNoteUpdatedAt?: string | null;
  /** تفضيل إعادة محاولة بعد تعذر التسليم (158)؛ تفضيل لا وعد. */
  deliveryRetryPreference?: string | null;
  deliveryRetryNote?: string | null;
  deliveryRetryUpdatedAt?: string | null;
  meetingPointNote?: string | null;
  meetingPointUpdatedAt?: string | null;
  customerReady?: boolean;
  customerReadyAt?: string | null;
  waitRequestMinutes?: number | null;
  waitRequestNote?: string | null;
  waitRequestUpdatedAt?: string | null;
  addressCorrectionCount?: number;
  addressCorrectionUpdatedAt?: string | null;
  addressCorrectionLandmark?: string | null;
  receiptCondition?: string | null;
  receiptConditionNote?: string | null;
  receiptConditionAt?: string | null;
  receiptConditionTaskId?: string | null;
  codTenderedYer?: number | null;
  codChangeYer?: number | null;
  codAmountDueSnapshotYer?: number | null;
  codChangeRequestedAt?: string | null;
  giftMessage?: string | null;
  giftHidePrices?: boolean;
  giftMessageUpdatedAt?: string | null;
  substitutionPreference?: string | null;
  substitutionPreferenceUpdatedAt?: string | null;
  contactChannelPreference?: string | null;
  contactChannelPreferenceUpdatedAt?: string | null;
  preparationDelays?: Array<{
    suborderId: string; suborderNumber: string; sellerId: string;
    minutes: number; reasonCode: string; count: number;
    updatedAt: string | null;
  }>;
  parcelDimensions?: Array<{
    suborderId: string; suborderNumber: string; sellerId: string;
    weightGrams: number; lengthCm: number; widthCm: number;
    heightCm: number; updatedAt: string | null;
  }>;
  parcelSeals?: Array<{
    suborderId: string; suborderNumber: string; sellerId: string;
    sealCode: string; updatedAt: string | null;
  }>;
  handlingInstructions?: Array<{
    suborderId: string; suborderNumber: string; sellerId: string;
    codes: string[]; note: string | null; updatedAt: string | null;
  }>;
  /** نافذة توصيل مفضلة بلقطة طلب (الدفعة 72)؛ تفضيل لا وعد. */
  deliveryWindow?: OrderDeliveryWindow;
  items: OrderItem[];
  paymentMethod: PaymentMethod;
  /** حالة دفع التحويل اليدوي إن وجدت؛ غائبة في COD. */
  paymentStatus?: ManualPaymentStatus;
  paymentId?: string;
  status: OrderStatus;
  subtotalYer: number;
  /** خصم الكوبون بالريال (0 عند عدم وجود كوبون). لا يتجاوز subtotalYer أبداً. */
  discountYer: number;
  couponCode?: string;
  coupon?: OrderCouponSnapshot;
  /** خصم نقاط الولاء بالريال (0 بلا استبدال) — تتحمله المنصة. */
  loyaltyDiscountYer: number;
  loyaltyPointsRedeemed: number;
  loyalty?: OrderLoyaltySnapshot;
  /** مبلغ محجوز/مدفوع من محفظة العميل (الدفعة 46)؛ يُخفى عن البائع. */
  walletPaidYer: number;
  wallet?: OrderWalletSnapshot;
  /** الباقي المستحق COD/تحويلاً: totalYer − walletPaidYer. */
  amountDueYer: number;
  addressSnapshot?: OrderAddressSnapshot;
  deliveryFeeYer: number;
  /** لقطة قاعدة رسم التوصيل المطبقة (الدفعة 15)؛ غائبة لطلبات ما قبلها. */
  deliveryFee?: OrderDeliveryFeeSnapshot;
  /** لقطة موافقات سياسات وقت الطلب (الدفعة 29). */
  consents?: OrderConsentSnapshot;
  totalYer: number;
  currency: 'YER';
  auditLog: AuditEntry[];
  createdAt: string;
  updatedAt: string;
}

/** مدخلات إنشاء طلب كما تصل من العميل (تُتحقق يدوياً في الخدمة). */
export interface CreateOrderItemInput {
  productId: string;
  variantId: string;
  quantity: number;
}

export interface CreateOrderInput {
  customerName: string;
  phone: string;
  governorateCode: string;
  districtCode: string;
  address: string;
  notes?: string;
  items: CreateOrderItemInput[];
  paymentMethod: PaymentMethod;
  transferAccountId?: string;
  /** منطقة توصيل مختارة صراحة (اختيارية؛ وإلا ربط المديرية). */
  deliveryZoneId?: string;
  neighborhoodId?: string;
  /** نقاط ولاء يطلب العميل استبدالها خصماً (تُتحقق خادمياً بالكامل). */
  loyaltyPointsToRedeem?: number;
  /** مبلغ يطلب العميل دفعه من محفظته جزئياً/كاملاً (الدفعة 46). */
  walletAmountYer?: number;
  /** نافذة توصيل مفضلة اختيارية (الدفعة 72). */
  deliveryWindow?: { date: string; code: string };
}

export interface ListOrdersFilter {
  status?: OrderStatus;
  phone?: string;
  customerId?: string;
  sellerId?: string;
}

/**
 * رسم التوصيل منذ الدفعة 15 من جدول إدارة في PostgreSQL
 * (delivery_fee_rules) بأولوية بائع/فئة/مديرية/منطقة/محافظة وحد
 * مجاني قابل للضبط ولقطة في الطلب — لا قاعدة تجريبية في الكود
 * ولا رقم صامت عند غياب قاعدة مطابقة. انظر delivery-fees.
 */
