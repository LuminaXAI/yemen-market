/**
 * الدفعة 57 — إعادة الطلب (Buy again): إضافة عناصر طلب سابق
 * يملكه العميل إلى سلته الحالية بالأسعار الحالية وحدها، بلا
 * إنشاء طلب وبلا حجز مخزون وبلا دفع وبلا كوبون/ولاء/محفظة/
 * رسوم من الطلب السابق. لكل عنصر نتيجة صريحة، وإغلاق البائع
 * المؤقت تحذير لا يمنع الإضافة (يمنع الإتمام كما في الدفعة 55).
 */
import type { PublicSellerClosure } from '../seller-closure/closure-shared';
import type { BilingualWarning, CartSummary } from './checkout.types';

export type ReorderItemStatus = 'added' | 'partial' | 'skipped';

export type ReorderSkipReason =
  | 'product_unpublished'
  | 'product_archived'
  | 'product_deleted'
  | 'variant_inactive'
  | 'variant_deleted'
  | 'seller_suspended'
  | 'out_of_stock'
  | 'insufficient_stock'
  | 'cart_quantity_limit'
  | 'cart_line_limit'
  | 'cart_total_limit';

export interface ReorderItemResult {
  productId: string;
  variantId: string;
  productNameAr: string | null;
  productNameEn: string | null;
  variantNameAr: string | null;
  variantNameEn: string | null;
  sellerId: string | null;
  sellerNameAr: string | null;
  sellerNameEn: string | null;
  requestedQuantity: number;
  /** ما أُضيف فعلاً إلى السلة في هذه العملية (صفر عند التخطي). */
  addedQuantity: number;
  /** كمية السطر في السلة بعد العملية (الموجود سابقاً عند التخطي). */
  cartQuantityAfter: number;
  status: ReorderItemStatus;
  /** السبب الرئيس عند جزئي/تخطٍّ، وnull عند الإضافة الكاملة. */
  reason: ReorderSkipReason | null;
  /** كل القيود الملزمة عند الجزئي (مخزون وحدود سلة معاً مثلاً). */
  reasons: ReorderSkipReason[];
  /** لقطة سعر وحدة الطلب السابق. */
  previousUnitPriceYer: number;
  /** السعر الحالي وحده يدخل السلة؛ null إن تعذّر معرفته. */
  currentUnitPriceYer: number | null;
  priceChanged: boolean;
  /** مخزون لحظة العملية؛ null عند عدم توفر المنتج/المتغير. */
  availableStock: number | null;
  /** إغلاق مؤقت نشط/مجدول: تحذير فقط، الإضافة مسموحة. */
  sellerClosure: PublicSellerClosure | null;
  warnings: BilingualWarning[];
}

export interface ReorderSummary {
  requestedLines: number;
  addedLines: number;
  partialLines: number;
  skippedLines: number;
  requestedUnits: number;
  addedUnits: number;
}

/** النتيجة المخزنة لسجل العملية (بلا سلة: السلة تُقرأ حية). */
export interface ReorderStoredResult {
  orderId: string;
  orderNumber: string;
  items: ReorderItemResult[];
  summary: ReorderSummary;
}

export interface ReorderResult extends ReorderStoredResult {
  /** true عند إعادة إرسال بنفس المفتاح والطلب: لا كمية ثانية. */
  replayed: boolean;
  /** ملخص السلة الحالي بعد العملية (حي حتى عند replay). */
  cart: CartSummary;
}
