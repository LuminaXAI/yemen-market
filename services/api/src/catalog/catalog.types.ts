/**
 * أنواع نواة الكتالوج.
 *
 * قواعد ثابتة:
 * - كل الأسعار بالريال اليمني (YER) وأعداد صحيحة، لا كسور ولا float:
 *   priceYer سعر المنتج الأساسي، وpriceDeltaYer فرق سعر المتغير عنه،
 *   وسعر الوحدة الفعلي = priceYer + priceDeltaYer.
 * - stock عدد صحيح (وحدات قابلة للبيع).
 * - كل البيانات الحالية تجريبية، لذا isDemo: true على كل منتج وبائع
 *   (وتصنيف) حتى لا تُعرض بيانات وهمية على أنها حقيقية.
 */

import type { PublicSellerClosure } from '../seller-closure/closure-shared';

export type { PublicSellerClosure };
export type CategoryStatus = 'published' | 'draft' | 'archived';

export interface Category {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  isDemo: boolean;
  /** الدفعة 38: شجرة وحالة ووصف وSEO وقابلية اختيار بائع. */
  parentId?: string | null;
  status?: CategoryStatus;
  descriptionAr?: string;
  descriptionEn?: string;
  seoTitleAr?: string;
  seoDescriptionAr?: string;
  sellerSelectable?: boolean;
  sortOrder?: number;
  version?: number;
  /** عمق الشجرة (0 = جذر) ومسار الأسلاف للعرض وفتات الخبز. */
  depth?: number;
  pathAr?: string[];
  pathEn?: string[];
  pathSlugs?: string[];
  childCount?: number;
  /** منتجات منشورة في التصنيف وأحفاده (عام فقط). */
  productCount?: number;
  updatedAt?: string;
}

/** صفحة تصنيف عامة SEO (الدفعة 38): منشور فقط. */
export interface CategoryPage {
  category: Category;
  ancestors: Category[];
  children: Category[];
  productCount: number;
  seo: {
    titleAr: string;
    descriptionAr: string;
    /** مشتق من nameEn/descriptionEn الفعليين؛ غيابه fallback عربي. */
    titleEn?: string;
    descriptionEn?: string;
    canonicalPath: string;
  };
}

export interface Seller {
  id: string;
  /** اسم المتجر، مثال: «متجر النور التجريبي» (تجريبي موسوم isDemo). */
  nameAr: string;
  nameEn: string;
  /** رابط المتجر الفريد من طلب الانضمام المعتمد (الدفعة 9). */
  slug?: string;
  /** active | suspended — الموقوف مخفي من الكتالوج العام ولا ينشر. */
  status?: 'active' | 'suspended';
  /** كود المحافظة من وحدة regions، مثال: sanaa-city | aden | taiz. */
  governorateCode: string;
  /** مديرية المتجر إن عُرفت (من طلب الانضمام؛ التجريبي عيّنة موسومة). */
  districtCode?: string;
  neighborhoodId?: string;
  descriptionAr?: string;
  descriptionEn?: string;
  categoryId?: string;
  cityAr: string;
  cityEn: string;
  isDemo: boolean;
  /** الدفعة 55: إغلاق مؤقت نشط/مجدول أو null؛ المنتجات تبقى ظاهرة. */
  closure?: PublicSellerClosure | null;
}

export interface ProductVariant {
  id: string;
  /** متغير معطّل لا يُشترى ولا يجعل المنتج قابلاً للنشر. الافتراضي true. */
  isActive?: boolean;
  sku: string;
  nameAr: string;
  nameEn: string;
  /** فرق السعر عن priceYer بالريال اليمني، عدد صحيح (قد يكون صفراً). */
  priceDeltaYer: number;
  /** المخزون الحالي، عدد صحيح >= 0. صفر يعني نافداً. */
  stock: number;
  /** حد تنبيه خاص بالمتغير (الدفعة 21)؛ null/غياب = وراثة حد المنتج. */
  lowStockThreshold?: number | null;
  /** خصائص المتغير: حجم/لون/وزن/سعة... مثال: { size: 'L', color: 'أسود' }. */
  attributes: Record<string, string>;
}

export type ProductStatus = 'draft' | 'published' | 'suspended';

export const PRODUCT_STATUSES: readonly ProductStatus[] = [
  'draft',
  'published',
  'suspended',
] as const;

/** صورة منتج: مرفوعة حقيقية برابط موقّع (الدفعة 10) أو رابط/مفتاح قديم موسوم. */
export interface ProductImage {
  id?: string;
  /** للمرفوعة الحقيقية: رابط عرض موقّع قصير العمر، لا مسار تخزين. */
  url?: string;
  variants?: { thumb: string; medium: string; large: string };
  /** للمفاتيح القديمة الموسومة فقط؛ مفتاح المرفوعة لا يُكشف. */
  storageKey?: string;
  altAr?: string;
  altEn?: string;
  status?: 'pending' | 'ready' | 'deleted';
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  sortOrder?: number;
  /** true = صورة تجريبية موسومة لا تُعرض على أنها حقيقية. */
  isDemo: boolean;
}

export interface Product {
  id: string;
  /** رابط نظيف فريد قابل للمشاركة (الدفعة 17)؛ ثابت لا يتغير بالاسم. */
  slug?: string;
  status: ProductStatus;
  /** من أوقف المنتج إن كان موقوفاً: البائع نفسه أو الإدارة. */
  suspendedBy?: 'seller' | 'admin';
  suspensionReasonAr?: string;
  suspensionReasonEn?: string;
  images: ProductImage[];
  /** حد تنبيه المخزون المنخفض لكل متغير نشط. الافتراضي 5. */
  lowStockThreshold: number;
  /** تزامن متفائل (DB-3): يزيد مع كل كتابة/حجز/تحرير؛ حفظ قديم يُرفض 409. */
  version?: number;
  createdAt: string;
  updatedAt: string;
  /** حذف منطقي: يختفي من الكتالوج والإدارة وتبقى لقطات الطلبات السابقة. */
  deletedAt?: string | null;
  /** أرشفة قابلة للاستعادة (الدفعة 21)؛ المؤرشف مسودة مخفية. */
  archivedAt?: string | null;
  sku: string;
  categoryId: string;
  sellerId: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
  /** السعر الأساسي بالريال اليمني، عدد صحيح. */
  priceYer: number;
  variants: ProductVariant[];
  /** متوسط تقييم المراجعات المنشورة فقط (الدفعة 13)، null بلا مراجعات. */
  ratingAverage?: number | null;
  ratingCount?: number;
  /** كلمات بحث إضافية عربية/إنجليزية. */
  tags: string[];
  /** true للبيانات التجريبية المزروعة، false لمنتجات بائع حقيقي مسجّل. */
  isDemo: boolean;
  /** الدفعة 55: إغلاق متجر البائع المؤقت لبطاقة/صفحة المنتج. */
  sellerClosure?: PublicSellerClosure | null;
  /** إثراء صفحة المنتج العامة فقط (الدفعة 17): بلا بيانات تواصل. */
  seller?: Seller;
  category?: Category;
}

/** ترتيب نتائج البحث المدعوم. */
export type ProductSort = 'relevance' | 'price_asc' | 'price_desc' | 'name' | 'rating_desc' | 'newest';

export interface SearchProductsParams {
  /** نص بحث عربي أو إنجليزي (اختياري). */
  q?: string;
  categoryId?: string;
  sellerId?: string;
  /** فلترا موقع البائع (الدفعة 17): محافظة ومديرية متجره. */
  governorateCode?: string;
  districtCode?: string;
  neighborhoodId?: string;
  /** أقل متوسط تقييم مراجعات منشورة (1..5)؛ بلا مراجعات يُستبعد. */
  minRating?: number;
  /** فصل تجريبي/حقيقي (الدفعة 38): all افتراضياً موسوماً، أو demo/real فقط. */
  dataScope?: 'all' | 'demo' | 'real';
  /** حدّا السعر بالريال اليمني (أعداد صحيحة غير سالبة) على سعر الوحدة الأدنى. */
  minPriceYer?: number;
  maxPriceYer?: number;
  /** true = المنتجات التي لديها متغير واحد على الأقل بمخزون > 0 فقط. */
  inStockOnly?: boolean;
  sort?: ProductSort;
  /** رقم الصفحة، يبدأ من 1. الافتراضي 1. */
  page?: number;
  /** حجم الصفحة 1..50. الافتراضي 20. */
  pageSize?: number;
}

export interface PaginationMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface SearchFacet { id: string; count: number }
export interface AppliedSynonym { termAr: string; expansionAr: string }

export interface SearchProductsResult {
  data: Product[];
  meta: PaginationMeta & {
    /** عدّادات فلاتر (الدفعة 17): كل بُعد بلا فلتره هو، وبقية الفلاتر مطبقة. */
    facets?: {
      categories: SearchFacet[];
      sellers: SearchFacet[];
      governorates: SearchFacet[];
      districts?: SearchFacet[];
    };
    /** شفافية بحث (الدفعة 38): مرادفات مطبقة وتصحيح ومعايير ترتيب معلنة. */
    search?: {
      query: string;
      normalizedQuery: string;
      dataScope: 'all' | 'demo' | 'real';
      appliedSynonyms: AppliedSynonym[];
      correctedQuery?: string;
      ranking: { sort: ProductSort; criteriaAr: string[] };
      zeroResult?: {
        messageAr: string;
        correctedQuery?: string;
        suggestions: SearchSuggestion[];
        categories: Category[];
      };
    };
  };
}

/** ملخص متجر عام قابل للمشاركة — بلا هاتف/اسم تواصل البائع أبداً. */
export interface SellerStorefront {
  seller: Seller;
  productCount: number;
  /** الدفعة 60: عدد متابعين عام مجمل فقط بلا هويات. */
  followerCount: number;
  ratingAverage: number | null;
  ratingCount: number;
  categoryIds: string[];
}

export interface SearchSuggestion {
  type: 'product' | 'category' | 'seller';
  id: string;
  slug?: string;
  nameAr: string;
  nameEn?: string;
  minPriceYer?: number | null;
  isDemo: boolean;
  /** الدفعة 55: إغلاق مؤقت لمتجر الاقتراح (منتج/بائع). */
  closure?: PublicSellerClosure | null;
  /** كيف طابق الاقتراح: مباشر/مرادف/تصحيح إملائي (الدفعة 38). */
  matchedVia?: 'direct' | 'synonym' | 'correction';
  matchedTermAr?: string;
}

/** نتيجة جلب متغير محدد مع سعره الفعلي — عقد تعتمد عليه وحدة الطلبات. */
export interface ProductVariantResult {
  product: Product;
  variant: ProductVariant;
  /** priceYer + priceDeltaYer، عدد صحيح بالريال اليمني. */
  unitPriceYer: number;
  /** مرجع عملية الحجز/التحرير (DB-3) — به يُحرَّر الحجز مرة واحدة. */
  reservationReference?: StockReference;
  /** true إذا كان الحجز/التحرير مطبقاً أصلاً بنفس المرجع (لا تكرار). */
  alreadyApplied?: boolean;
}

/**
 * مرجع عملية مخزون (DB-3): يربط الحجز بسببه — طلب في DB-5
 * ({type:'order', id:orderId}) أو عملية مولّدة عند غياب مرجع صريح.
 * نفس المرجع لا يحجز مرتين ولا يحرّر مرتين.
 */
export interface StockReference {
  type: string;
  id: string;
}

/** سجل تدقيق إدارة المنتجات — بلا أسرار، ومتاح للإدارة وصاحب المنتج. */
export type ProductAuditAction =
  | 'created'
  | 'updated'
  | 'published'
  | 'unpublished'
  | 'suspended'
  | 'unsuspended'
  | 'deleted'
  | 'duplicated'
  | 'archived'
  | 'restored'
  | 'bulk_hidden'
  | 'bulk_price_adjusted'
  | 'variant_threshold_updated';

export interface ProductAuditEntry {
  id: string;
  productId: string;
  sellerId: string;
  action: ProductAuditAction;
  actorUserId: string;
  actorRole: string;
  reasonAr?: string;
  reasonEn?: string;
  at: string;
}

/** ملخص مخزون يُرفق باستجابات إدارة البائع والإدارة. */
export interface ProductStockSummary {
  totalStock: number;
  purchasableVariantCount: number;
  lowStock: boolean;
  lowStockVariantIds: string[];
  outOfStockVariantIds: string[];
}

export type ManagedProduct = Product & { stockSummary: ProductStockSummary };
