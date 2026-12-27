import { dataListText, dataText, formatDateTime, formatYer, localizedLabels, tt, type Language } from './i18n';
/** منطق لوحة البائع القابل للاختبار — أنواع مطابقة لعقود API الحالية. */

export interface Category {
  id: string;
  slug: string;
  nameAr: string; 
  nameEn: string;
  isDemo: boolean;
  parentId?: string | null;
  status?: string;
  sellerSelectable?: boolean;
  depth?: number;
  pathAr?: string[];
  pathEn?: string[];
  productCount?: number;
}

/** الدفعة 38: البائع يختار من المنشور القابل للاختيار فقط ويقترح غيره. */
export const selectableCategories = (categories: Category[]): Category[] =>
  categories.filter((c) => c.sellerSelectable !== false);
export const categoryOptionLabel = (c: Category): string =>
  `${'↳ '.repeat(c.depth ?? 0)}${(c.pathAr || c.pathEn) ? dataListText(c.pathAr, c.pathEn) : dataText(c.nameAr, c.nameEn)}${c.isDemo ? tt('seller.content.demo') : ''}`;
export interface CategoryProposal {
  id: string; nameAr: string; nameEn: string; parentId: string | null;
  reason: string; status: string; decisionReason?: string;
  createdCategoryId?: string; version: number; createdAt: string;
}
/** الدفعة 55: إغلاق متجر مؤقت — عقد API وحالة مشتقة خادمياً. */
export interface StoreClosure {
  id: string; sellerId: string;
  state: 'scheduled' | 'active' | 'ended' | 'cancelled';
  startsAt: string; endsAt: string; effectiveEndsAt: string;
  messageAr: string | null; messageEn: string | null;
  cancelledAt: string | null; endedAt: string | null;
  startedNotifiedAt?: string | null; endedNotifiedAt?: string | null;
  version: number; createdAt: string; updatedAt: string;
  replayed?: boolean;
}
export interface StoreClosureView {
  seller?: { id: string; nameAr: string; nameEn: string; status: string; isDemo: boolean };
  serverNow: string; timezone: string;
  limits?: { minMinutes: number; maxDays: number; maxAdvanceDays: number; messageMaxLength: number };
  current: StoreClosure | null;
  closures: StoreClosure[];
  closure?: StoreClosure;
  noteAr?: string; noteEn?: string;
}
export const CLOSURE_STATE_LABEL: Record<string, string> = localizedLabels({
  scheduled: 'seller.storeSettings.state.scheduled',
  active: 'seller.storeSettings.state.active',
  ended: 'seller.storeSettings.state.ended',
  cancelled: 'seller.storeSettings.state.cancelled',
});
/**
 * حقل datetime-local يُفسَّر بتوقيت عدن (UTC+3 بلا توقيت صيفي)
 * لا بتوقيت جهاز البائع، حتى يطابق ما يراه العميل والخادم.
 */
export function adenLocalInputToIso(value: string): string | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  return new Date(utc - 3 * 60 * 60_000).toISOString();
}
export function isoToAdenLocalInput(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + 3 * 60 * 60_000);
  return shifted.toISOString().slice(0, 16);
}
export const PROPOSAL_STATUS_LABEL: Record<string, string> = localizedLabels({
  pending: 'seller.labels.waiting-for-admin-decision', approved: 'seller.labels.approved-category-created',
  rejected: 'seller.labels.rejected',
});

export interface User {
  id: string;
  phone: string;
  nameAr?: string; nameEn?: string | null;
  role: string;
  sellerId?: string;
  isDemo?: boolean;
}

export type ProductStatus = 'draft' | 'published' | 'suspended';

export interface ProductVariant {
  id: string;
  isActive?: boolean;
  sku: string;
  nameAr: string; 
  nameEn: string;
  priceDeltaYer: number;
  stock: number;
  attributes: Record<string, string>;
}

export interface ProductImage {
  id?: string;
  url?: string;
  variants?: { thumb: string; medium: string; large: string };
  storageKey?: string;
  altAr?: string;
  altEn?: string;
  status?: string;
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  sortOrder?: number;
  isDemo: boolean;
}

/** رابط عرض صورة موقّع من API يمر عبر BFF البوابة؛ الخارجي كما هو. */
export function imageSrc(url?: string): string | undefined {
  if (!url) return undefined;
  return url.startsWith('/product-images/') ? `/api${url}` : url;
}
export function productImageSrc(
  image: ProductImage,
  variant: 'thumb' | 'medium' | 'large' | 'original' = 'medium',
): string | undefined {
  return imageSrc(variant === 'original' ? image.url : image.variants?.[variant] ?? image.url);
}
export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_PRODUCT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export function validateImageFile(file: { type: string; size: number }): string | null {
  if (!ALLOWED_PRODUCT_IMAGE_TYPES.includes(file.type)) {
    return tt('seller.labels.image-type-not-supported-only-jpeg-png');
  }
  if (file.size < 1 || file.size > MAX_PRODUCT_IMAGE_BYTES) {
    return tt('seller.labels.image-size-must-be-up-to-5');
  }
  return null;
}

export interface StockSummary {
  totalStock: number;
  purchasableVariantCount: number;
  lowStock: boolean;
  lowStockVariantIds: string[];
  outOfStockVariantIds: string[];
}

export interface ManagedProduct {
  id: string;
  sku: string;
  categoryId: string;
  sellerId: string;
  nameAr: string; 
  nameEn: string;
  descriptionAr: string; 
  descriptionEn?: string;
  priceYer: number;
  variants: ProductVariant[];
  tags: string[];
  images: ProductImage[];
  lowStockThreshold: number;
  status: ProductStatus;
  suspendedBy?: 'seller' | 'admin';
  suspensionReasonAr?: string; 
  suspensionReasonEn?: string;
  stockSummary: StockSummary;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
  isDemo: boolean;
}

export type OrderStatus =
  | 'pending_confirmation'
  | 'confirmed'
  | 'preparing'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export interface SellerOrderItem {
  productId: string;
  variantId: string;
  productNameAr?: string; productNameEn?: string | null;
  variantNameAr?: string; variantNameEn?: string | null;
  quantity: number;
  unitPriceYer: number;
  lineTotalYer: number;
  sellerId?: string;
}

export interface SellerOrder {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  governorateCode: string;
  districtCode: string;
  items: SellerOrderItem[];
  sellerSubtotalYer: number;
  currency: string;
  createdAt: string;
  updatedAt: string;
  shipmentStatus: string | null;
  /** طريقة وحالة الدفع فقط؛ لا إيصال ولا بيانات حساب ولا عميل للبائع. */
  paymentMethod?: PaymentMethod;
  paymentStatus?: PaymentStatus | null;
  /** لقطة رسم توصيل الطلب وسياسة تحمّلها؛ بلا بيانات عميل. */
  deliveryFee?: {
    chargedFeeYer: number;
    baseFeeYer: number;
    freeThresholdYer: number | null;
    isFree: boolean;
    scope: string;
    isDemo: boolean;
    returnFeeBearerSellerFault: string | null;
    noteAr: string; noteEn?: string | null;
  } | null;
}

export interface NotificationItem {
  id: string;
  type: string;
  titleAr: string; 
  titleEn?: string;
  orderId?: string;
  orderNumber?: string;
  readAt?: string;
  createdAt: string;
}

export const PRODUCT_STATUS_LABEL: Record<ProductStatus, string> = localizedLabels({
  draft: 'seller.app.draft',
  published: 'seller.app.published',
  suspended: 'seller.app.suspended',
});

export const ORDER_LABEL: Record<OrderStatus, string> = localizedLabels({
  pending_confirmation: 'seller.labels.pending-confirmation',
  confirmed: 'seller.labels.confirmed',
  preparing: 'seller.app.preparing',
  out_for_delivery: 'seller.labels.out-for-delivery',
  delivered: 'seller.labels.delivered',
  cancelled: 'seller.labels.cancelled',
});

export const SHIPMENT_LABEL: Record<string, string> = localizedLabels({
  assigned: 'seller.labels.courier-assigned',
  picked_up: 'seller.labels.courier-picked-it-up',
  on_the_way: 'seller.labels.on-the-way',
  arrived: 'seller.labels.courier-arrived',
  delivered: 'seller.labels.delivered',
  delivery_failed: 'seller.labels.delivery-failed',
  returned: 'seller.labels.shipment-returned',
});

/** مبلغ ريال بتنسيق لغة العرض (الدفعة 48) دون تغيير القيمة. */
export const yer = (n: number, language?: Language) => formatYer(n, language);

/** تاريخ ووقت عدن بتنسيق لغة العرض (الدفعة 48) دون تغيير القيمة. */
export const dateTime = (iso: string, language?: Language) =>
  formatDateTime(iso, language);

export const variantPrice = (
  product: Pick<ManagedProduct, 'priceYer'>,
  variant: Pick<ProductVariant, 'priceDeltaYer'>,
) => product.priceYer + variant.priceDeltaYer;

/** أدنى سعر وحدة بين المتغيرات النشطة؛ بلا متغيرات نشطة يرجع السعر الأساسي. */
export function minPrice(product: ManagedProduct): number {
  const prices = product.variants
    .filter((v) => v.isActive !== false)
    .map((v) => variantPrice(product, v))
    .filter((p) => p > 0);
  return prices.length ? Math.min(...prices) : product.priceYer;
}

export function totalStock(product: ManagedProduct): number {
  if (product.stockSummary && Number.isFinite(product.stockSummary.totalStock)) {
    return product.stockSummary.totalStock;
  }
  return product.variants
    .filter((v) => v.isActive !== false)
    .reduce((sum, v) => sum + Math.max(0, v.stock), 0);
}

export const isAdminSuspended = (p: ManagedProduct) =>
  p.status === 'suspended' && p.suspendedBy === 'admin';

export const isLowStock = (p: ManagedProduct) =>
  p.stockSummary
    ? p.stockSummary.lowStock
    : p.variants.some((v) => v.isActive !== false && v.stock <= p.lowStockThreshold);

export interface OverviewStats {
  totalProducts: number;
  publishedCount: number;
  draftCount: number;
  suspendedCount: number;
  lowStockCount: number;
  totalOrders: number;
  newOrdersCount: number;
  preparingOrdersCount: number;
  /** مجموع عناصر البائع في طلبات غير ملغاة، قبل أي عمولة أو رسوم توصيل. */
  codSalesYer: number;
}

export function overviewStats(
  products: ManagedProduct[],
  orders: SellerOrder[],
): OverviewStats {
  return {
    totalProducts: products.length,
    publishedCount: products.filter((p) => p.status === 'published').length,
    draftCount: products.filter((p) => p.status === 'draft').length,
    suspendedCount: products.filter((p) => p.status === 'suspended').length,
    lowStockCount: products.filter(isLowStock).length,
    totalOrders: orders.length,
    newOrdersCount: orders.filter((o) => o.status === 'pending_confirmation').length,
    preparingOrdersCount: orders.filter((o) => o.status === 'preparing').length,
    codSalesYer: orders
      .filter((o) => o.status !== 'cancelled')
      .reduce((sum, o) => sum + (o.sellerSubtotalYer || 0), 0),
  };
}

/** انتقالات البائع الوحيدة في الـAPI: تأكيد ثم بدء تجهيز. غيرها null. */
export function canTransitionSellerOrder(status: OrderStatus): OrderStatus | null {
  if (status === 'pending_confirmation') return 'confirmed';
  if (status === 'confirmed') return 'preparing';
  return null;
}

export const productShareUrl = (id: string, storeOrigin: string) =>
  `${storeOrigin.replace(/\/+$/, '')}/products/${encodeURIComponent(id)}`;

export function whatsAppShareUrl(product: ManagedProduct, storeOrigin: string): string {
  const text = `${dataText(product.nameAr, product.nameEn)} — ${yer(minPrice(product))}\n${productShareUrl(product.id, storeOrigin)}`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function apiErrorMessage(
  body: unknown,
  fallback = tt('seller.labels.an-unexpected-error-occurred-please-try-again'),
): string {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    const inner = (
      b.message && typeof b.message === 'object' ? b.message : b
    ) as Record<string, unknown>;
    if (typeof inner.messageAr === 'string') return inner.messageAr;
    if (typeof b.messageAr === 'string') return b.messageAr;
    if (typeof b.message === 'string') return b.message;
  }
  return fallback;
}

/**
 * دفاع خصوصية في BFF البائع:
 * - رمز تسليم العميل وبصمته لا يصلان البائع أبداً، في أي استجابة.
 * - بيانات العميل الخاصة (هاتف/عنوان/معرّف) تُحذف من استجابات طلبات
 *   البائع، ومن استجابة تغيير حالة الطلب أيضاً لأنها تعيد الطلب كاملاً.
 * - رموز الجلسة لا تخرج في جسم أي استجابة (مكانها كوكيز httpOnly).
 */
const ALWAYS_STRIPPED = new Set([
  'deliveryOtp',
  'deliveryOtpHash',
  'deliveryOtpPlainForCustomer',
  'pickupCode',
  'codeHash',
  'codeCipher',
  'accessToken',
  'refreshToken',
]);
const ORDER_PRIVATE = new Set([
  'phone',
  'address',
  'addressSnapshot',
  'customerId',
  'customerName',
  'recipientName',
  'street',
  'landmark',
  'notes',
  'neighborhood',
  // دفع التحويل اليدوي: البائع يرى الحالة فقط، لا إيصال/حساب/مرجع.
  'instructions',
  'receipts',
  'currentReceiptId',
  'accountNumberDisplay',
  'accountHolderName',
  'transferReference',
  'senderName',
  'declaredAmountYer',
  'customerPhone',
  'storageKey',
  'rejectionReason',
  'refundReference',
]);

export function guardSellerPrivacy<T>(value: T, path: string): T {
  const isOrderPath =
    path === 'seller/orders' ||
    path.startsWith('seller/orders/') ||
    path.startsWith('seller/disputes') ||
    path.startsWith('seller/returns') ||
    path.startsWith('seller/reviews') ||
    path.startsWith('seller/product-questions') ||
    path.startsWith('seller/support') ||
    /^orders\/[^/]+\/status$/.test(path);
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (ALWAYS_STRIPPED.has(k)) continue;
        if (isOrderPath && ORDER_PRIVATE.has(k)) continue;
        out[k] = strip(val);
      }
      return out;
    }
    return v;
  };
  return strip(value) as T;
}

export function buildSellerProductsQuery(f: {
  q?: string;
  status?: string;
  categoryId?: string;
  lowStockOnly?: boolean;
}): string {
  const p = new URLSearchParams();
  if (f.q?.trim()) p.set('q', f.q.trim());
  if (f.status) p.set('status', f.status);
  if (f.categoryId) p.set('categoryId', f.categoryId);
  if (f.lowStockOnly) p.set('lowStockOnly', 'true');
  const s = p.toString();
  return s ? `?${s}` : '';
}

// ---------- نموذج المنتج ----------

export interface VariantFormInput {
  id?: string;
  sku: string;
  nameAr: string; 
  nameEn?: string;
  priceDeltaYer: number | string;
  stock: number | string;
  isActive?: boolean;
  attributes?: Record<string, string>;
}

export interface ProductFormInput {
  sku: string;
  categoryId: string;
  nameAr: string; 
  nameEn?: string;
  descriptionAr?: string; descriptionEn?: string | null;
  priceYer: number | string;
  lowStockThreshold?: number | string;
  tags?: string | string[];
  images?: string | string[];
  variants: VariantFormInput[];
  /** عند الإنشاء/النشر: published يفرض متغيراً قابلاً للشراء. */
  status?: 'draft' | 'published';
}

const ARABIC = /[\u0600-\u06FF]/;
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
const STORAGE_KEY_PATTERN = /^products\/[A-Za-z0-9._/-]+$/;

export const parseTags = (tags?: string | string[]): string[] =>
  (Array.isArray(tags) ? tags : (tags ?? '').split(/[,،]/))
    .map((t) => t.trim())
    .filter(Boolean);

export const parseImageLines = (images?: string | string[]): string[] =>
  (Array.isArray(images) ? images : (images ?? '').split(/\r?\n/))
    .map((t) => t.trim())
    .filter(Boolean);

/** يحوّل سطور الصور إلى عقد الـAPI: رابط خارجي أو مفتاح تخزين موسوم، بلا رفع. */
export function imageLinesToPayload(images?: string | string[]): ProductImage[] {
  return parseImageLines(images).map((line) =>
    /^https?:\/\//.test(line)
      ? { url: line, isDemo: false }
      : { storageKey: line, isDemo: false },
  );
}

function toInt(value: number | string | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

/** تحقق عربي قبل الإرسال، مطابق لقواعد الـAPI. يرجع قائمة أخطاء (فارغة = صالح). */
export function validateProductForm(form: ProductFormInput): string[] {
  const errors: string[] = [];

  if (!SKU_PATTERN.test(form.sku?.trim() ?? '')) {
    errors.push(tt('seller.labels.product-sku-must-be-latin-letters-or'));
  }
  if (!form.categoryId?.trim()) errors.push(tt('seller.labels.choose-the-product-category'));
  const nameAr = form.nameAr?.trim() ?? '';
  if (nameAr.length < 2 || !ARABIC.test(nameAr)) {
    errors.push(tt('seller.labels.arabic-name-is-required-and-must-contain'));
  }
  const price = toInt(form.priceYer);
  if (price === null || price <= 0) {
    errors.push(tt('seller.labels.base-price-must-be-a-positive-integer'));
  }
  if (form.lowStockThreshold !== undefined && form.lowStockThreshold !== '') {
    const threshold = toInt(form.lowStockThreshold);
    if (threshold === null || threshold < 0) {
      errors.push(tt('seller.labels.low-stock-alert-threshold-must-be-a'));
    }
  }
  const tags = parseTags(form.tags);
  if (tags.length > 20 || tags.some((t) => t.length > 40)) {
    errors.push(tt('seller.labels.keywords-maximum-20-each-at-most-40'));
  }
  const images = parseImageLines(form.images);
  if (images.length > 10) errors.push(tt('seller.labels.images-maximum-10'));
  for (const line of images) {
    if (!/^https?:\/\/[^\s]+$/.test(line) && !STORAGE_KEY_PATTERN.test(line)) {
      errors.push(tt('seller.labels.invalid-image-write-an-http-link-or', { v0: String(line) }));
    }
  }

  const variants = form.variants ?? [];
  if (variants.length > 50) errors.push(tt('seller.labels.variants-maximum-50'));
  const seenSkus = new Set<string>();
  let purchasable = 0;
  variants.forEach((v, i) => {
    const label = tt('seller.labels.variant', { v0: String(i + 1) });
    const sku = v.sku?.trim() ?? '';
    if (!SKU_PATTERN.test(sku)) {
      errors.push(tt('seller.labels.sku-must-be-latin-letters-or-numbers', { v0: String(label) }));
    } else if (seenSkus.has(sku.toLowerCase())) {
      errors.push(tt('seller.labels.duplicate-sku-among-variants', { v0: String(sku) }));
    } else {
      seenSkus.add(sku.toLowerCase());
    }
    const vName = v.nameAr?.trim() ?? '';
    if (vName.length < 2 || !ARABIC.test(vName)) {
      errors.push(tt('seller.labels.arabic-name-is-required-and-must-contain-2', { v0: String(label) }));
    }
    const delta = toInt(v.priceDeltaYer === '' ? 0 : v.priceDeltaYer);
    if (delta === null) errors.push(tt('seller.labels.price-difference-must-be-an-integer', { v0: String(label) }));
    const stock = toInt(v.stock);
    if (stock === null || stock < 0) {
      errors.push(tt('seller.labels.stock-must-be-a-non-negative-integer', { v0: String(label) }));
    }
    if (price !== null && delta !== null && price + delta <= 0) {
      errors.push(tt('seller.labels.unit-price-base-difference-must-be-positive', { v0: String(label) }));
    }
    if (
      v.isActive !== false &&
      stock !== null &&
      stock > 0 &&
      price !== null &&
      delta !== null &&
      price + delta > 0
    ) {
      purchasable += 1;
    }
  });

  if (form.status === 'published' && purchasable === 0) {
    errors.push(tt('seller.labels.publishing-requires-at-least-one-active-variant'));
  }
  return errors;
}

/** الدفعة 11: حالة دفع التحويل اليدوي كما يراها البائع (حالة فقط). */
export type PaymentMethod = 'cod' | 'manual_transfer';
export type PaymentStatus =
  | 'PENDING_PAYMENT'
  | 'RECEIPT_SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'REFUND_PENDING'
  | 'REFUNDED';
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = localizedLabels({
  cod: 'seller.labels.cash-on-delivery',
  manual_transfer: 'seller.labels.manual-transfer-with-receipt',
});
export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = localizedLabels({
  PENDING_PAYMENT: 'seller.labels.waiting-for-customer-transfer-and-receipt-upload',
  RECEIPT_SUBMITTED: 'seller.labels.customer-uploaded-the-receipt-awaiting-admin-review',
  UNDER_REVIEW: 'seller.labels.admin-is-reviewing-the-receipt',
  APPROVED: 'seller.labels.payment-approved-prepare-the-order',
  REJECTED: 'seller.labels.receipt-rejected-awaiting-customer-resubmission',
  EXPIRED: 'seller.labels.payment-deadline-expired',
  REFUND_PENDING: 'seller.labels.refund-due-to-the-customer',
  REFUNDED: 'seller.labels.amount-refunded-to-the-customer',
});
/** لا تأكيد ولا تجهيز لطلب تحويل قبل اعتماد الإدارة (الخادم يفرضه أيضاً). */
export function paymentBlocksSellerTransition(
  order: Pick<SellerOrder, 'paymentMethod' | 'paymentStatus'>,
): boolean {
  return order.paymentMethod === 'manual_transfer' && order.paymentStatus !== 'APPROVED';
}
export function sellerPaymentHint(
  order: Pick<SellerOrder, 'paymentMethod' | 'paymentStatus'>,
): string | null {
  if (order.paymentMethod !== 'manual_transfer') return null;
  if (order.paymentStatus === 'APPROVED')
    return tt('seller.labels.manual-transfer-payment-approved-by-admin-prepare');
  return tt('seller.labels.manual-transfer-order-whose-payment-admin-has');
}

/** الدفعة 12: مستحقات البائع وتسوياته كما يراها صاحبها فقط. */
export type PayableStatus = 'PENDING' | 'AVAILABLE' | 'HELD' | 'FROZEN' | 'PAID' | 'REVERSED';
export const PAYABLE_STATUS_LABEL: Record<PayableStatus, string> = localizedLabels({
  PENDING: 'seller.labels.pending-awaiting-collection-completion',
  AVAILABLE: 'seller.app.available-for-settlement',
  HELD: 'seller.labels.held-in-a-settlement',
  FROZEN: 'seller.labels.frozen-for-a-dispute-not-settled',
  PAID: 'seller.app.paid',
  REVERSED: 'seller.labels.reversed',
});
export type SettlementStatus =
  | 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'PROCESSING'
  | 'PAID' | 'REJECTED' | 'CANCELLED' | 'REVERSED';
export const SETTLEMENT_STATUS_LABEL: Record<SettlementStatus, string> = localizedLabels({
  DRAFT: 'seller.labels.draft-with-admin',
  PENDING_APPROVAL: 'seller.labels.pending-admin-approval',
  APPROVED: 'seller.labels.approved-payout-is-a-separate-step',
  PROCESSING: 'seller.labels.payout-in-progress',
  PAID: 'seller.labels.paid-out-with-a-documented-reference',
  REJECTED: 'seller.labels.rejected-2',
  CANCELLED: 'seller.labels.cancelled-2',
  REVERSED: 'seller.labels.reversed-after-payout',
});
export interface SellerPayable {
  id: string; orderNumber: string; paymentMethod: PaymentMethod;
  grossYer: number; commissionYer: number; netYer: number;
  paidYer: number; heldYer: number; remainingYer: number;
  commissionPercentBps: number; status: PayableStatus;
  deliveredAt: string; reversalReason?: string;
}
export interface SellerSettlement {
  id: string; status: SettlementStatus;
  grossYer: number; commissionYer: number; netYer: number;
  paidAt: string | null; payoutReference: string | null;
  rejectionReason: string | null; cancelReason: string | null;
  reversalReason: string | null;
  items: { id: string; orderNumber: string; amountYer: number; status: string }[];
  createdAt: string;
}
export interface SellerStatement {
  totals: {
    grossSalesYer: number; commissionYer: number; netPayableYer: number;
    pendingYer: number; availableYer: number; heldYer: number;
    paidYer: number; reversedNetYer: number; debitOutstandingYer: number;
    byMethod: {
      cod: { netYer: number; paidYer: number };
      manualTransfer: { netYer: number; paidYer: number };
    };
  };
  payables: SellerPayable[];
  settlements: SellerSettlement[];
  noteAr: string; noteEn?: string | null;
}

/** الدفعة 13: ما بعد البيع للبائع — بلا بيانات عميل حساسة. */
export interface SellerReview{id:string;version?:number;sellerReply?:{text:string;repliedAt:string|null;editedCount:number}|null;productId:string;productNameAr?:string; productNameEn?: string | null;rating:number;comment?:string|null;status:string;createdAt:string}
export interface CaseMessage{id:string;authorRole:string;kind:string;body:string;createdAt:string}
export interface EvidenceItem{id:string;uploaderRole:string;mimeType?:string;url?:string;uploadedAt?:string;fileName?:string;status?:string;viewUrl?:string}
export interface SellerDispute{id:string;orderNumber:string;category:string;reason:string;description:string;claimedAmountYer?:number|null;status:string;frozenYer:number;responseDueAt?:string;responseOverdue?:boolean;items:{productId:string;productNameAr?:string; productNameEn?: string | null;quantity:number;lineTotalYer:number}[];messages?:CaseMessage[];evidence?:EvidenceItem[];createdAt:string;updatedAt?:string}
export interface SellerReturn{id:string;orderNumber:string;reasonCategory:string;description:string;status:string;totalYer:number;items:{id:string;productId:string;productNameAr?:string; productNameEn?: string | null;quantity:number;lineAmountYer:number;inspectionStatus?:string|null}[];evidence?:EvidenceItem[];createdAt:string}
export interface SellerRefund{id:string;orderNumber:string;amountYer:number;status:string;paymentMethod:string;createdAt:string}
export const DISPUTE_STATUS_LABEL:Record<string,string>=localizedLabels({OPEN:'seller.labels.open',WAITING_CUSTOMER:'seller.labels.waiting-for-the-customer-s-reply',WAITING_SELLER:'seller.labels.waiting-for-your-reply',UNDER_REVIEW:'seller.labels.under-admin-review',RESOLVED:'seller.labels.resolved',REJECTED:'seller.labels.rejected-2',CLOSED:'seller.labels.closed'});
export const DISPUTE_CATEGORY_LABEL:Record<string,string>=localizedLabels({damaged:'seller.labels.damaged-product',not_as_described:'seller.labels.not-as-described',missing_item:'seller.labels.missing-item',not_delivered:'seller.labels.not-delivered',payment:'seller.labels.payment-problem',delivery:'seller.labels.delivery-problem'});
export const RETURN_STATUS_LABEL:Record<string,string>=localizedLabels({REQUESTED:'seller.labels.requested-awaiting-your-decision',APPROVED:'seller.labels.accepted',REJECTED:'seller.labels.rejected',PICKUP_PENDING:'seller.labels.waiting-for-driver-pickup',PICKED_UP:'seller.labels.driver-collected-it-from-the-customer',RECEIVED:'seller.labels.arrived-for-inspection',INSPECTED:'seller.labels.inspected',COMPLETED:'seller.onboarding.completed',CANCELLED:'seller.labels.cancelled'});
export const REFUND_STATUS_LABEL:Record<string,string>=localizedLabels({PENDING_APPROVAL:'seller.labels.pending-admin-approval',APPROVED:'seller.labels.approved-pending-refund-execution',EXECUTED:'seller.labels.refund-executed',REJECTED:'seller.labels.rejected',CANCELLED:'seller.labels.cancelled'});
export const stars=(rating:number)=>'★'.repeat(Math.max(0,Math.min(5,rating)))+'☆'.repeat(5-Math.max(0,Math.min(5,rating)));

/** الدفعة 15: من يتحمل رسم التوصيل عند إرجاع بخطأ بائع بحسب لقطة الطلب. */
export const deliveryFeeBearerLabel = (bearer: string | null | undefined): string =>
  bearer === 'seller' ? tt('seller.app.seller') : bearer === 'platform' ? tt('seller.app.the-platform') : bearer === 'customer' ? tt('seller.app.customer') : tt('seller.labels.not-specified-in-an-old-snapshot');

/** الدفعة 19: عروض البائع على متجره ومنتجاته بتحمّله هو فقط. */
export interface SellerCouponOffer{code:string;titleAr:string|null; titleEn:string|null;discountType:'percent'|'fixed'|'free_delivery';percentOff:number;fixedDiscountYer:number;maxDiscountYer:number|null;minSubtotalYer:number;firstOrderOnly:boolean;freeDelivery:boolean;discountBearer:'platform'|'seller';visibility:'public'|'private';hasTargetCustomer:boolean;scopeCategoryId:string|null;scopeProductId:string|null;usageLimitTotal:number|null;usageLimitPerCustomer:number|null;redeemedCount:number;isDemo:boolean;isActive:boolean;validFrom:string;validUntil:string}
export const COUPON_TYPE_LABEL:Record<string,string>=localizedLabels({percent:'seller.promotions.percentage',fixed:'seller.promotions.fixed-amount',free_delivery:'seller.labels.free-delivery'});
export function couponValueLabel(c:Pick<SellerCouponOffer,'discountType'|'percentOff'|'fixedDiscountYer'|'freeDelivery'>):string{
 const base=c.discountType==='percent'?`${c.percentOff}%`:c.discountType==='fixed'?yer(c.fixedDiscountYer):tt('seller.labels.free-delivery');
 return c.freeDelivery&&c.discountType!=='free_delivery'?tt('seller.labels.free-delivery-2', { v0: String(base) }):base;
}
export interface SellerCouponForm{code:string;titleAr:string; titleEn:string;discountType:string;percentOff:string;fixedDiscountYer:string;maxDiscountYer:string;minSubtotalYer:string;freeDelivery:boolean;firstOrderOnly:boolean;visibility:string;targetCustomerPhone:string;scopeCategoryId:string;scopeProductId:string;usageLimitTotal:string;usageLimitPerCustomer:string;validFrom:string;validUntil:string;reason:string}
export const emptySellerCouponForm=():SellerCouponForm=>({code:'',titleAr:'',titleEn:'',discountType:'percent',percentOff:'10',fixedDiscountYer:'',maxDiscountYer:'',minSubtotalYer:'0',freeDelivery:false,firstOrderOnly:false,visibility:'public',targetCustomerPhone:'',scopeCategoryId:'',scopeProductId:'',usageLimitTotal:'',usageLimitPerCustomer:'',validFrom:'',validUntil:'',reason:''});
const optNum=(v:string)=>v.trim()===''?null:Number(v);
/** جسم عرض بائع: لا حقل تحمّل أصلاً — الخادم يفرض تحمّل البائع ونطاق متجره. */
export function buildSellerCouponBody(f:SellerCouponForm,editing:boolean):Record<string,unknown>{
 const body:Record<string,unknown>={
  titleAr:f.titleAr.trim(),titleEn:f.titleEn.trim(),discountType:f.discountType,
  percentOff:f.discountType==='percent'?Number(f.percentOff||0):0,
  fixedDiscountYer:f.discountType==='fixed'?Number(f.fixedDiscountYer||0):0,
  maxDiscountYer:optNum(f.maxDiscountYer),minSubtotalYer:Number(f.minSubtotalYer||0),
  freeDelivery:f.discountType==='free_delivery'?true:f.freeDelivery,
  firstOrderOnly:f.firstOrderOnly,visibility:f.visibility,
  scopeCategoryId:f.scopeCategoryId.trim()||null,
  scopeProductId:f.scopeProductId.trim()||null,
  usageLimitTotal:optNum(f.usageLimitTotal),
  usageLimitPerCustomer:optNum(f.usageLimitPerCustomer),
 };
 if(!editing)body.code=f.code.trim().toUpperCase();
 if(f.visibility==='private'&&f.targetCustomerPhone.trim())body.targetCustomerPhone=f.targetCustomerPhone.trim();
 if(f.validFrom)body.validFrom=new Date(f.validFrom).toISOString();
 if(f.validUntil)body.validUntil=new Date(f.validUntil).toISOString();
 if(f.reason.trim())body.reason=f.reason.trim();
 return body;
}
export function sellerCouponFormFromOffer(c:SellerCouponOffer):SellerCouponForm{
 const local=(iso:string)=>{const d=new Date(iso);const pad=(n:number)=>String(n).padStart(2,'0');return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`};
 return {code:c.code,titleAr:c.titleAr??'',titleEn:c.titleEn??'',discountType:c.discountType,percentOff:String(c.percentOff),fixedDiscountYer:String(c.fixedDiscountYer||''),maxDiscountYer:c.maxDiscountYer===null?'':String(c.maxDiscountYer),minSubtotalYer:String(c.minSubtotalYer),freeDelivery:c.freeDelivery,firstOrderOnly:c.firstOrderOnly,visibility:c.visibility,targetCustomerPhone:'',scopeCategoryId:c.scopeCategoryId??'',scopeProductId:c.scopeProductId??'',usageLimitTotal:c.usageLimitTotal===null?'':String(c.usageLimitTotal),usageLimitPerCustomer:c.usageLimitPerCustomer===null?'':String(c.usageLimitPerCustomer),validFrom:local(c.validFrom),validUntil:local(c.validUntil),reason:''};
}

/** استلام ميداني وفحص بائع (الدفعة 20) — بلا أي بيانات عميل حساسة. */
export interface SellerReturnPickup {
  id: string; status: string; attemptNumber: number;
  scheduledFrom: string; scheduledTo: string;
  handoverType?: string | null;
  externalCondition?: Array<{
    returnItemId: string; quantityCollected: number;
    externalCondition: string; note?: string;
  }> | null;
  items: Array<{ id: string; quantity: number; productNameAr?: string; productNameEn?: string | null }>;
  evidence: Array<{ id: string; uploaderRole?: string; url?: string }>;
}
export interface SellerReturnDetail extends SellerReturn {
  items: Array<SellerReturn['items'][number] & {
    receivedQuantity?: number | null;
    restockableQuantity?: number; damagedQuantity?: number;
    missingQuantity?: number; needsInspectionQuantity?: number;
    inspectedByRole?: string | null;
  }>;
  pickup?: SellerReturnPickup | null;
  pickupFee?: {
    amountYer: number; bearer: string | null; settlementMethod: string | null;
    settlementStatus: string; collectedYer: number; remainingYer: number;
  } | null;
  frozenYer?: number;
  paidAtRiskYer?: number;
  updatedAt?: string;
}
export const PICKUP_STATUS_LABEL: Record<string, string> = localizedLabels({
  assigned: 'seller.labels.driver-assigned-waiting-for-acceptance',
  accepted: 'seller.labels.driver-accepted-the-task',
  rejected: 'seller.labels.driver-rejected-awaiting-reassignment',
  on_the_way: 'seller.labels.driver-is-on-the-way-to-the',
  arrived: 'seller.labels.driver-is-at-the-customer',
  pickup_failed: 'seller.labels.pickup-failed-awaiting-rescheduling',
  collected: 'seller.labels.driver-collected-from-the-customer',
  delivered_to_inspection: 'seller.labels.delivered-to-the-inspection-side',
  cancelled: 'seller.labels.assignment-cancelled',
});
export const EXTERNAL_CONDITION_LABEL: Record<string, string> = localizedLabels({
  sealed: 'seller.labels.sealed-as-is', opened: 'seller.labels.open-2',
  damaged_packaging: 'seller.labels.visible-packaging-damage',
  missing_parts_visible: 'seller.labels.visible-missing-parts', other: 'seller.labels.other-condition',
});
export type InspectionOutcome =
  | 'restockable' | 'damaged' | 'missing' | 'needs_further_inspection';
export const INSPECTION_OUTCOME_LABEL: Record<InspectionOutcome, string> = localizedLabels({
  restockable: 'seller.labels.restockable-returns-to-stock',
  damaged: 'seller.labels.damaged-does-not-return-to-stock',
  missing: 'seller.labels.missing-did-not-arrive',
  needs_further_inspection: 'seller.labels.further-inspection',
});
export interface InspectionLine { quantity: string; outcome: InspectionOutcome; note: string }
export function openInspectionQuantity(item: {
  quantity: number; restockableQuantity?: number; damagedQuantity?: number;
  missingQuantity?: number; needsInspectionQuantity?: number;
}): number {
  return item.quantity
    - (item.restockableQuantity ?? 0) - (item.damagedQuantity ?? 0)
    - (item.missingQuantity ?? 0);
}
export function validateInspection(
  r: SellerReturnDetail,
  lines: Record<string, InspectionLine[]>,
  reason: string,
  evidenceReady: number,
): string | null {
  if (r.status !== 'RECEIVED') return tt('seller.labels.inspection-only-after-the-return-arrives-for');
  if (reason.trim().length < 3) return tt('seller.labels.inspection-reason-note-is-required');
  if (evidenceReady < 1) return tt('seller.labels.upload-at-least-one-inspection-evidence-photo');
  let any = false;
  for (const item of r.items) {
    const open = openInspectionQuantity(item);
    if (open <= 0) continue;
    const itemLines = (lines[item.id] ?? []).filter((l) => Number(l.quantity) > 0);
    const sum = itemLines.reduce((a, l) => a + Number(l.quantity), 0);
    if (sum > open) return tt('seller.labels.inspection-quantity-exceeds-the-open-quantity', { v0: String(dataText(item.productNameAr, item.productNameEn) || item.productId), v1: String(open) });
    for (const l of itemLines) {
      any = true;
      if (!Number.isInteger(Number(l.quantity))) return tt('seller.labels.inspection-quantities-must-be-integers');
      if ((l.outcome === 'damaged' || l.outcome === 'missing') && l.note.trim().length < 3) {
        return tt('seller.labels.a-note-is-required-for-every-damaged');
      }
    }
  }
  if (!any) return tt('seller.labels.enter-at-least-one-inspection-quantity');
  return null;
}
export function inspectionPayload(
  r: SellerReturnDetail,
  lines: Record<string, InspectionLine[]>,
  reason: string,
) {
  return {
    reason: reason.trim(),
    items: r.items.flatMap((item) =>
      (lines[item.id] ?? [])
        .filter((l) => Number(l.quantity) > 0)
        .map((l) => ({
          returnItemId: item.id,
          quantity: Number(l.quantity),
          outcome: l.outcome,
          ...(l.note.trim() ? { note: l.note.trim() } : {}),
        }))),
  };
}

/** الدفعة 21: عمليات مخزون البائع. */
export const STOCK_LEVEL_LABEL: Record<string, string> = localizedLabels({
  ok: 'seller.labels.healthy-stock', low: 'seller.app.low-stock', out: 'seller.labels.out-of-stock',
});
export const STOCK_MOVEMENT_LABEL: Record<string, string> = localizedLabels({
  reserve: 'seller.labels.order-reservation', release: 'seller.labels.hold-release', adjust: 'seller.app.edit',
  manual_adjust: 'seller.labels.audited-manual-adjustment', return_restock: 'seller.labels.restockable-return-back',
  stock_count_adjust: 'seller.stockCount.movementLabel',
});
export const BULK_ACTION_LABEL: Record<string, string> = localizedLabels({
  hide: 'seller.labels.bulk-hide-draft', archive: 'seller.labels.bulk-archive',
  restore: 'seller.labels.bulk-restore-from-archive',
});
export function stockLevelOf(stock: number, threshold: number): 'ok' | 'low' | 'out' {
  if (stock <= 0) return 'out';
  if (stock <= threshold) return 'low';
  return 'ok';
}
/** تحقق تعديل مخزون قبل الإرسال؛ الخادم يفرض منع السالب نهائياً. */
export function validateStockAdjust(
  mode: 'delta' | 'setTo', value: string, reasonAr: string, currentStock: number,
): string | null {
  const n = Number(value);
  if (!Number.isInteger(n)) return tt('seller.labels.quantity-must-be-an-integer');
  if (mode === 'delta' && n === 0) return tt('seller.labels.adjustment-cannot-be-zero');
  if (mode === 'setTo' && n < 0) return tt('seller.labels.stock-cannot-be-negative');
  if (mode === 'delta' && currentStock + n < 0) {
    return tt('seller.labels.current-stock-is-not-enough-to-decrease', { v0: String(currentStock), v1: String(-n) });
  }
  if (reasonAr.trim().length < 3) return tt('seller.labels.adjustment-reason-in-arabic-is-required-and');
  return null;
}
export interface ImportRowError { line: number; field: string; messageAr: string }
export function importPreviewSummary(p: {
  valid: boolean; rowCount: number; createCount: number;
  updateCount: number; errors: ImportRowError[];
}): string {
  return p.valid
    ? tt('seller.labels.valid-preview-rows-create-and-update-nothing', { v0: String(p.rowCount), v1: String(p.createCount), v2: String(p.updateCount) })
    : tt('seller.labels.import-rejected-row-errors-nothing-will-be', { v0: String(p.errors.length) });
}

/** الدفعة 22: دعم ومحادثات طلب (الفرض والخصوصية خادمياً). */
export const SUPPORT_STATUS_LABEL:Record<string,string>=localizedLabels({
  OPEN:'seller.labels.open-2',WAITING_CUSTOMER:'seller.labels.waiting-for-customer',WAITING_ADMIN:'seller.labels.waiting-for-admin',
  WAITING_SELLER:'seller.labels.waiting-for-seller',RESOLVED:'seller.labels.resolved-2',CLOSED:'seller.labels.closed-2',
});
export const SUPPORT_CATEGORY_LABEL:Record<string,string>=localizedLabels({
  general:'seller.promotions.general',order:'seller.labels.order',payment:'seller.labels.payment',delivery:'seller.labels.delivery',
  product:'seller.labels.product',account:'seller.labels.account',other:'seller.labels.other',
});
export interface SupportAttachment{id:string;mimeType:string|null;sizeBytes:number|null;width:number|null;height:number|null;url:string;uploadedAt:string|null}
export interface SupportMessage{id:string;seq:number;authorRole:string;authorLabelAr:string;kind:string;body:string|null;hidden:boolean;hiddenAt:string|null;hiddenReason?:string|null;templateTitleAr?:string|null;attachments:SupportAttachment[];readBy:{role:string;readAt:string}[];createdAt:string}
export interface SupportConversation{
  id:string;subject:string;category:string;status:string;priority:string;
  orderId:string|null;orderNumber:string|null;
  order:{id:string;orderNumber:string;status:string;paymentMethod:string;totalYer?:number;currency:string;items:{orderItemId:string;productNameAr:string|null; productNameEn?: string | null;variantNameAr:string|null; variantNameEn?: string | null;sellerNameAr:string|null; sellerNameEn?: string | null;quantity:number;unitPriceYer:number;lineTotalYer:number}[]}|null;
  customer:{id?:string;nameAr?:string|null; nameEn?: string | null;phone?:string;isDemo?:boolean;labelAr?:string; labelEn?: string | null};
  invitedSeller:{id:string;nameAr:string; nameEn:string;status:string;isDemo:boolean}|null;
  assignedAdmin?:{id:string;nameAr:string|null; nameEn?: string | null;adminRole:string|null}|null;
  awaitingRole:string|null;responseDueAt:string|null;responseOverdue:boolean;
  escalated:boolean;escalatedAt?:string|null;escalationLevel?:number;
  lastMessageAt:string|null;lastMessageByRole:string|null;unreadCount:number;
  reopenedCount:number;resolvedAt:string|null;closedAt:string|null;
  createdAt:string;updatedAt:string;
  messages?:SupportMessage[];hasMoreMessages?:boolean;
  audit?:{id:string;action:string;actorRole:string;fromStatus:string|null;toStatus:string|null;reason:string|null;at:string}[];
}
export interface SupportTemplate{id:string;titleAr:string; titleEn?: string | null;bodyAr:string; bodyEn?: string | null;category:string|null;isActive:boolean;isDemo:boolean;sortOrder:number;version:number}
export interface SupportPolicy{adminResponseHours:number;customerResponseHours:number;sellerResponseHours:number;reopenWindowDays:number;maxOpenPerCustomer:number;messagesPerMinute:number;maxAttachmentsPerMessage:number;maxAttachmentsPerConversation:number;maxMessageChars:number;version:number}
export function buildSupportConversationsQuery(f:{status?:string;category?:string;q?:string;orderId?:string;sellerId?:string;escalated?:boolean;page?:number;pageSize?:number}):string{
  const p=new URLSearchParams();
  if(f.status)p.set('status',f.status);
  if(f.category)p.set('category',f.category);
  if(f.q?.trim())p.set('q',f.q.trim());
  if(f.orderId)p.set('orderId',f.orderId);
  if(f.sellerId)p.set('sellerId',f.sellerId);
  if(f.escalated)p.set('escalated','true');
  p.set('page',String(f.page??1));p.set('pageSize',String(f.pageSize??20));
  return p.toString();
}
export function supportWaitingLabel(c:Pick<SupportConversation,'status'|'responseOverdue'|'escalated'>):string{
  const base=SUPPORT_STATUS_LABEL[c.status]??c.status;
  if(c.escalated)return tt('seller.labels.escalated-internally-for-exceeding-the-response-deadline', { v0: String(base) });
  if(c.responseOverdue)return tt('seller.labels.exceeded-the-response-deadline', { v0: String(base) });
  return base;
}
export function validateSupportImage(file:{size:number;type:string}):string|null{
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))return tt('seller.labels.allowed-images-are-jpeg-png-and-webp');
  if(file.size<=0)return tt('seller.labels.the-image-file-is-empty');
  if(file.size>5*1024*1024)return tt('seller.labels.image-size-exceeds-5-mb');
  return null;
}

/** الدفعة 23: «جلستي وأماني» — جلسات وجهاز تقريبي وحالة حساب. */
export interface SessionFamily{familyId:string;deviceType:string;browser:string;os:string;ipPrefix:string|null;createdAt:string;lastSeenAt:string;idleExpiresAt:string;absoluteExpiresAt:string;isCurrent:boolean}
export interface SecurityOverview{accountStatus:string;phoneMasked:string;role:string;isDemo:boolean;deletionScheduledAt:string|null;deletionGraceDays:number;activeSessionFamilies:number;pendingPhoneChange:{id:string;newPhoneMasked:string;expiresAt:string}|null;exports:DataExportItem[];securityAlerts:{id:string;type:string;titleAr:string; titleEn?: string | null;readAt:string|null;createdAt:string}[];otpNoteAr:string}
export interface DataExportItem{id:string;format:string;status:string;sha256:string|null;sizeBytes:number|null;downloadCount:number;expiresAt:string;createdAt:string;storageNoteAr:string}
export const ACCOUNT_STATUS_LABEL:Record<string,string>=localizedLabels({active:'seller.labels.active',deactivated:'seller.promotions.disabled',deletion_pending:'seller.labels.pending-deletion',deleted:'seller.labels.deleted'});
export const DEVICE_TYPE_LABEL:Record<string,string>=localizedLabels({mobile:'seller.labels.mobile',tablet:'seller.labels.tablet',desktop:'seller.labels.desktop',unknown:'seller.labels.unknown-device'});
export const sessionDeviceLabel=(s:SessionFamily):string=>`${DEVICE_TYPE_LABEL[s.deviceType]??s.deviceType} · ${s.browser} · ${s.os}${s.ipPrefix?tt('seller.labels.network', { v0: String(s.ipPrefix) }):''}`;
export const isValidOtpCode=(code:string):boolean=>/^\d{6}$/.test(code.trim());
export const exportStatusLabel=(status:string):string=>({ready:tt('seller.labels.ready-to-download'),expired:tt('seller.labels.expired'),pending:tt('seller.app.preparing'),failed:tt('seller.labels.failed')}[status]??status);

/** الدفعة 24: مركز إشعارات وتفضيلات داخلية فقط (لا SMS/FCM). */
export const NOTIFICATION_CATEGORY_LABEL: Record<string, string> = localizedLabels({
  order: 'seller.reports.orders-2', payment: 'seller.labels.payment-money', delivery: 'seller.labels.delivery',
  seller: 'seller.labels.seller-store', support: 'seller.labels.support', security: 'seller.labels.security',
  inventory: 'seller.labels.inventory',
});
export interface NotificationCenterItem {
  id: string; type: string; category: string; categoryLabelAr: string; categoryLabelEn?: string | null;
  priority: string; titleAr: string; titleEn: string; bodyAr?: string; bodyEn?: string | null;
  orderId?: string; orderNumber?: string; shipmentId?: string;
  linkPath: string | null; archivedAt: string | null;
  readAt?: string; createdAt: string;
}
export interface NotificationPreferences {
  mutedCategories: string[]; quietEnabled: boolean;
  quietStartMinute: number; quietEndMinute: number;
  quietStart: string; quietEnd: string; timezone: string;
  digestMode: string; digestHour: number;
  categories: { key: string; labelAr: string; labelEn?: string | null; mutable: boolean; muted: boolean }[];
  criticalNoteAr: string; channelNoteAr: string;
}
export function buildNotificationsQuery(input: {
  q?: string; category?: string; unreadOnly?: boolean;
  archived?: boolean; page?: number; pageSize?: number;
}): string {
  const params = new URLSearchParams();
  if (input.q?.trim()) params.set('q', input.q.trim());
  if (input.category) params.set('category', input.category);
  if (input.unreadOnly) params.set('unreadOnly', 'true');
  if (input.archived) params.set('archived', 'true');
  params.set('page', String(input.page ?? 1));
  params.set('pageSize', String(input.pageSize ?? 30));
  return params.toString();
}
/** الأمان لا يُكتم في الواجهة أيضاً؛ الفرض الحاسم خادمي. */
export function toggleMutedCategory(
  muted: string[], category: string,
): string[] {
  if (category === 'security') return muted;
  return muted.includes(category)
    ? muted.filter((c) => c !== category)
    : [...muted, category];
}
export function minuteToTime(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
export function timeToMinute(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

/** الدفعة 28: فلاتر تقارير بائع/سائق/إدارة — فترة عدن ونطاق تجريبي/حقيقي. */
export interface ReportFilter { from: string; to: string; scope: 'all' | 'real' | 'demo' }
export function reportQuery(f: ReportFilter, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (f.from) params.set('from', f.from);
  if (f.to) params.set('to', f.to);
  if (f.scope !== 'all') params.set('scope', f.scope);
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  const q = params.toString();
  return q ? `?${q}` : '';
}
/** نسبة عمود رسم بسيط 0..100، صفر عند غياب قيم موجبة. */
export function barPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.min(100, Math.round((value / max) * 100));
}
export const REPORT_SCOPE_LABEL: Record<ReportFilter['scope'], string> = localizedLabels({
  all: 'seller.labels.all-demo-real-separated', real: 'seller.labels.real-only', demo: 'seller.labels.demo-mixed-only',
});

/** الدفعة 29: محتوى عربي مُدار وموافقات سياسات (الفرض خادمي). */
export interface PublicContent{slug:string;kind:string;consentType:string|null;audience:string;placement:string;sortOrder:number;isDemo:boolean;versionId:string;version:number;titleAr:string; titleEn:string|null;bodyHtmlAr:string;bodyTextAr:string;excerptAr:string|null;seo:{titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;canonicalPath:string};linkUrl:string|null;linkLabelAr:string|null;legalReviewRequired:boolean;publishedAt:string|null;updatedAt:string}
export interface ConsentState{type:'terms'|'privacy'|'marketing';slug:string;requiredForCheckout:boolean;legalReviewPending:boolean;currentVersionId:string|null;currentVersion:number|null;titleAr:string|null; titleEn?: string | null;granted:boolean;grantedAt:string|null}
export const CONTENT_KIND_LABEL:Record<string,string>=localizedLabels({page:'seller.labels.page',banner:'seller.labels.banner',faq:'seller.labels.faq',policy:'seller.labels.policy'});
export const CONSENT_LABEL:Record<string,string>=localizedLabels({terms:'seller.content.terms-conditions',privacy:'seller.content.privacy-policy',marketing:'seller.labels.marketing-consent-optional'});
export const contentPath=(slug:string)=>`/content/${encodeURIComponent(slug)}`;
export function missingRequiredConsents(consents:ConsentState[]):ConsentState[]{return consents.filter(c=>c.requiredForCheckout&&!c.granted)}
export function isSafeContentLink(url:string|null|undefined):boolean{
  if(!url)return false;
  if(/[\u0000-\u0020\u007f]/.test(url)||url.startsWith('//'))return false;
  if(/^(javascript|data|vbscript|file|blob):/i.test(url))return false;
  return /^https?:\/\/[^\s<>"']+$/i.test(url)||/^(mailto|tel):[^\s<>"']+$/i.test(url)||/^\/[^\s<>"']*$/.test(url)||/^#[A-Za-z0-9_-]*$/.test(url);
}
export function consentStatusLabel(c:ConsentState):string{
  if(c.legalReviewPending)return tt('seller.labels.draft-needing-legal-review-unpublished-and-does');
  if(c.granted)return tt('seller.labels.you-agreed-to-version', { v0: String(c.currentVersion) });
  if(c.requiredForCheckout)return tt('seller.labels.your-agreement-to-version-is-required-before', { v0: String(c.currentVersion) });
  return tt('seller.labels.you-have-not-agreed-yet-optional');
}

/** الدفعة 40: تهيئة وتدريب تشغيلي — مستندات وصفية فقط وشهادة داخلية. */
export interface OnboardingDocumentView{requirementId:string;code:string;titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;isRequired:boolean;isDemo:boolean;status:string;statusLabelAr:string; statusLabelEn?: string | null;submission:{id:string;description:string;externalRef:string|null;submittedAt:string;submissionCount:number;rejectionReason:string|null;version:number}|null}
export interface OnboardingLessonView{id:string;sortOrder:number;titleAr:string; titleEn?: string | null;bodyAr:string; bodyEn?: string | null;isDemo:boolean;completed:boolean;completedAt:string|null}
export interface OnboardingQuestionView{id:string;sortOrder:number;questionAr:string;options:string[];isDemo:boolean}
export interface OnboardingDetail{
  track:{id:string;role:string;titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;passScorePercent:number;maxQuizAttempts:number;certificateValidityDays:number|null;isActive:boolean;isDemo:boolean;version:number;disclaimerAr:string; disclaimerEn?: string | null};
  status:string;statusLabelAr:string; statusLabelEn?: string | null;
  enrollment:{id:string;role:string;sellerNameAr:string|null; sellerNameEn?: string | null;status:string;isDemo:boolean;version:number;submissionCount:number;decisionReason:string|null;submittedAt:string|null;approvedAt:string|null;completedAt:string|null}|null;
  steps:{id:string;kind:string;sortOrder:number;titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;status:string;completedAt:string|null}[];
  documents:OnboardingDocumentView[];
  lessons:OnboardingLessonView[];
  quiz:{passScorePercent:number;maxAttempts:number;attemptsUsed:number;attemptsRemaining:number;passed:boolean;bestScorePercent:number|null;lastScorePercent:number|null;questions:OnboardingQuestionView[];attempts:{id:string;attemptNumber:number;scorePercent:number;passed:boolean;createdAt:string}[]};
  certificate:{id:string;code:string;isDemo:boolean;issuedAt:string;expiresAt:string|null;noteAr:string; noteEn?: string | null}|null;
  readiness:{documentsReady:boolean;documentsApproved:boolean;lessonsReady:boolean;quizPassed:boolean;canSubmit:boolean;blockersAr:string[]};
  attempt?:{attemptNumber:number;scorePercent:number;passed:boolean};
}
export const ONBOARDING_STATUS_LABEL:Record<string,string>=localizedLabels({not_started:'seller.labels.not-started-yet',in_progress:'seller.labels.in-progress',submitted:'seller.labels.submitted-awaiting-admin-review',approved:'seller.labels.approved-complete-to-issue-the-certificate',resubmission_required:'seller.labels.resubmission-required',completed:'seller.labels.completed-with-an-internal-certificate'});
export const ONBOARDING_STEP_STATUS_LABEL:Record<string,string>=localizedLabels({not_started:'seller.labels.not-started',in_progress:'seller.labels.in-progress-2',completed:'seller.labels.completed'});
export const onboardingScopeLabel=(isDemo:boolean)=>isDemo?tt('seller.labels.labelled-demo'):tt('seller.reports.real');
export function onboardingProgressPercent(d:OnboardingDetail):number{
  if(!d.steps.length)return 0;
  const done=d.steps.filter(s=>s.status==='completed').length;
  return Math.round((done*100)/d.steps.length);
}
/** جسم إرسال اختبار: كل سؤال مجاب مرة واحدة، بلا إجابات صحيحة من العميل. */
export function buildQuizAnswersBody(
  questions:OnboardingQuestionView[],
  chosen:Record<string,number>,
  idempotencyKey:string,
):{answers:{questionId:string;optionIndex:number}[];idempotencyKey:string}|null{
  const answers:{questionId:string;optionIndex:number}[]=[];
  for(const q of questions){
    const optionIndex=chosen[q.id];
    if(!Number.isInteger(optionIndex)||optionIndex<0||optionIndex>=q.options.length)return null;
    answers.push({questionId:q.id,optionIndex});
  }
  return{answers,idempotencyKey};
}
export const onboardingEditable=(status:string)=>['not_started','in_progress','resubmission_required'].includes(status);

/** الدفعة 56: سؤال منتج قبل الشراء — اسم عرض آمن بلا بيانات عميل. */
export interface ProductQuestion{id:string;productId:string;product:{id:string;slug?:string;nameAr:string;nameEn:string;isDemo:boolean;status?:string;archived?:boolean;deleted?:boolean};sellerId:string;seller:{id:string;slug?:string;nameAr:string;nameEn:string;isDemo:boolean;status?:string};customerDisplayName:string|null;questionText:string;status:'pending'|'answered'|'hidden'|'deleted';answerText:string|null;answeredAt:string|null;answerEditedCount:number;answerDeletedCount?:number;answerLastDeletedAt?:string|null;questionEditedCount:number;hiddenReason?:string|null;version:number;createdAt:string;updatedAt:string;replayed?:boolean}
export function questionStatusLabel(status:ProductQuestion['status']):string{
  return tt(status==='pending'?'seller.questions.statusPending':status==='answered'?'seller.questions.statusAnswered':'seller.questions.statusHidden');
}

/** الدفعة 58: جرد مخزون البائع — تسميات حالة وعدّ فعلي (الفرض خادمي). */
export const STOCK_COUNT_STATUS_LABEL: Record<string, string> = localizedLabels({
  draft: 'seller.stockCount.statusDraft',
  counting: 'seller.stockCount.statusCounting',
  ready: 'seller.stockCount.statusReady',
  applied: 'seller.stockCount.statusApplied',
  cancelled: 'seller.stockCount.statusCancelled',
});
export function stockCountStatusLabel(status: string): string {
  return STOCK_COUNT_STATUS_LABEL[status] ?? status;
}
/** عدّ مدخل صالح: فارغ = لم يُدخل بعد، غيره عدد صحيح 0..مليون. */
export function parseCountedQuantity(value: string): number | null | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n <= 1_000_000 ? n : null;
}
export function buildCountLinesBody(
  inputs: Record<string, string>,
  expectedVersion: number,
): { lines: Array<{ lineId: string; countedQuantity: number }>; expectedVersion: number } | null {
  const lines: Array<{ lineId: string; countedQuantity: number }> = [];
  for (const [lineId, value] of Object.entries(inputs)) {
    const parsed = parseCountedQuantity(value);
    if (parsed === null) return null;
    if (parsed !== undefined) lines.push({ lineId, countedQuantity: parsed });
  }
  return lines.length > 0 ? { lines, expectedVersion } : null;
}
