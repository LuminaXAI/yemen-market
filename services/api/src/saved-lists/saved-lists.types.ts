/**
 * الدفعة 59 — قوائم تسوق العميل المحفوظة والحفظ لاحقاً: قوائم
 * خاصة مسماة لعميل مسجل (لا مشاركة عامة ولا رابط عام)، سطر
 * بمتغير وكمية مرغوبة ولقطة سعر عند الإضافة، والعرض والإضافة
 * للسلة بالسعر/المخزون/حالة النشر/إغلاق البائع الحاليين وحدهم.
 * لا حجز مخزون ولا إنشاء طلب/دفع ولا نقل كوبون/ولاء/محفظة.
 */
import type { PublicSellerClosure } from '../seller-closure/closure-shared';
import type { BilingualWarning, CartSummary } from '../checkout/checkout.types';

/** حدود تشغيلية معلنة لمنع الإساءة، ليست أرقاماً تجارية. */
export const MAX_SAVED_LISTS_PER_CUSTOMER = 20;
export const MAX_SAVED_LIST_LINES = 100;
export const MAX_SAVED_LIST_QTY_PER_LINE = 99;
/** حد المفضلة نفسه في الاكتشاف (MAX_FAVORITES). */
export const MAX_FAVORITES_PER_CUSTOMER = 200;
/** حد المقارنة نفسه في الاكتشاف (MAX_COMPARE). */
export const MAX_COMPARE_PER_CUSTOMER = 4;
export const SAVED_LIST_NAME_MIN = 1;
export const SAVED_LIST_NAME_MAX = 60;
/** اسم القائمة الافتراضية المخزن؛ الواجهة تعرضه مترجماً. */
export const DEFAULT_SAVED_LIST_NAME = 'الحفظ لاحقاً';

export type SavedListLineStatus = 'available' | 'out_of_stock' | 'unavailable';

export type SavedListUnavailableReason =
  | 'product_unpublished'
  | 'product_archived'
  | 'product_deleted'
  | 'variant_inactive'
  | 'variant_deleted'
  | 'seller_suspended';

export type SavedListAddToCartReason =
  | SavedListUnavailableReason
  | 'out_of_stock'
  | 'insufficient_stock'
  | 'cart_quantity_limit'
  | 'cart_line_limit'
  | 'cart_total_limit';

export interface SavedListSummary {
  id: string;
  name: string;
  isDefault: boolean;
  lineCount: number;
  totalQuantity: number;
  createdAt: string;
  updatedAt: string;
}

export interface SavedListLineView {
  productId: string;
  variantId: string;
  sellerId: string | null;
  productNameAr: string | null;
  productNameEn: string | null;
  variantNameAr: string | null;
  variantNameEn: string | null;
  sellerNameAr: string | null;
  sellerNameEn: string | null;
  /** الكمية المرغوبة المحفوظة (لا حجز مخزون). */
  quantity: number;
  /** لقطة سعر الوحدة عند أول إضافة لهذا السطر. */
  unitPriceAtAddYer: number;
  /** السعر الحالي وحده المعتمد؛ null عند عدم التوفر (بلا تسريب). */
  currentUnitPriceYer: number | null;
  priceChanged: boolean;
  /** مخزون لحظة العرض؛ null عند عدم التوفر. */
  availableStock: number | null;
  status: SavedListLineStatus;
  reason: SavedListUnavailableReason | 'out_of_stock' | null;
  canAddToCart: boolean;
  sellerClosure: PublicSellerClosure | null;
  warnings: BilingualWarning[];
  addedAt: string;
  updatedAt: string;
}

export interface SavedListDetail extends SavedListSummary {
  items: SavedListLineView[];
}

export interface SavedListsOverview {
  lists: SavedListSummary[];
  limits: {
    maxLists: number;
    maxLinesPerList: number;
    maxQuantityPerLine: number;
    nameMaxLength: number;
  };
}

export interface SavedListAddToCartItemResult {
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
  addedQuantity: number;
  cartQuantityAfter: number;
  status: 'added' | 'partial' | 'skipped';
  reason: SavedListAddToCartReason | null;
  reasons: SavedListAddToCartReason[];
  /** لقطة سعر الإضافة للقائمة. */
  previousUnitPriceYer: number;
  currentUnitPriceYer: number | null;
  priceChanged: boolean;
  availableStock: number | null;
  sellerClosure: PublicSellerClosure | null;
  warnings: BilingualWarning[];
  /** في وضع النقل الصريح: حُذف/خُفّض السطر بمقدار ما أُضيف كاملاً. */
  removedFromListQuantity: number;
}

export interface SavedListAddToCartStoredResult {
  listId: string;
  mode: 'keep' | 'move';
  items: SavedListAddToCartItemResult[];
  summary: {
    requestedLines: number;
    addedLines: number;
    partialLines: number;
    skippedLines: number;
    requestedUnits: number;
    addedUnits: number;
  };
}

export interface SavedListAddToCartResult
  extends SavedListAddToCartStoredResult {
  replayed: boolean;
  cart: CartSummary;
  list: SavedListDetail;
}

export interface SavedListDuplicateStoredResult {
  sourceListId: string;
  listId: string;
  name: string;
  lineCount: number;
}

export interface SavedListDuplicateResult
  extends SavedListDuplicateStoredResult {
  alreadyApplied: boolean;
  list: SavedListDetail;
}

export interface SavedListMergeStoredResult {
  sourceListId: string;
  targetListId: string;
  /** أسطر مصدر وُجدت في الهدف فجُمعت كمياتها. */
  mergedLines: number;
  /** أسطر مصدر جديدة أُضيفت إلى الهدف بلقطاتها. */
  addedLines: number;
  sourceLineCount: number;
  sourceDeleted: boolean;
}

export interface SavedListMergeResult
  extends SavedListMergeStoredResult {
  alreadyApplied: boolean;
  list: SavedListDetail;
}

export type SavedListFavoritesCopyOutcome =
  | 'added' | 'merged' | 'skipped_unavailable'
  | 'skipped_no_variant' | 'skipped_line_limit'
  | 'skipped_quantity_limit';

export interface SavedListFavoritesCopyItemResult {
  productId: string;
  variantId: string | null;
  outcome: SavedListFavoritesCopyOutcome;
  quantityAfter: number | null;
}

export interface SavedListFavoritesCopyStoredResult {
  targetListId: string;
  favoriteCount: number;
  addedLines: number;
  mergedLines: number;
  skippedLines: number;
  items: SavedListFavoritesCopyItemResult[];
}

export interface SavedListFavoritesCopyResult
  extends SavedListFavoritesCopyStoredResult {
  alreadyApplied: boolean;
  list: SavedListDetail;
}

/** الدفعة 114: نسخ قائمة محفوظة كاملة إلى المفضلة. */
export type SavedListToFavoritesOutcome =
  | 'added' | 'already_favorite' | 'duplicate_in_list'
  | 'skipped_unavailable' | 'skipped_favorites_limit';

export interface SavedListToFavoritesItemResult {
  productId: string;
  variantId: string;
  outcome: SavedListToFavoritesOutcome;
}

export interface SavedListToFavoritesStoredResult {
  sourceListId: string;
  lineCount: number;
  addedCount: number;
  alreadyFavoriteCount: number;
  skippedCount: number;
  favoriteCountAfter: number;
  items: SavedListToFavoritesItemResult[];
}

export interface SavedListToFavoritesResult
  extends SavedListToFavoritesStoredResult {
  alreadyApplied: boolean;
  list: SavedListDetail;
}

/** الدفعة 115: نسخ سلة العميل كلها إلى المفضلة. */
export type CartToFavoritesOutcome =
  | 'added' | 'already_favorite' | 'duplicate_in_cart'
  | 'skipped_unavailable' | 'skipped_favorites_limit';

export interface CartToFavoritesItemResult {
  productId: string;
  variantId: string;
  outcome: CartToFavoritesOutcome;
}

export interface CartToFavoritesStoredResult {
  cartLineCount: number;
  addedCount: number;
  alreadyFavoriteCount: number;
  skippedCount: number;
  favoriteCountAfter: number;
  items: CartToFavoritesItemResult[];
}

export interface CartToFavoritesResult
  extends CartToFavoritesStoredResult {
  alreadyApplied: boolean;
}

/** الدفعة 119: نسخ مقارنة العميل كلها إلى المفضلة. */
export type CompareToFavoritesOutcome =
  | 'added' | 'already_favorite'
  | 'skipped_unavailable' | 'skipped_favorites_limit';

export interface CompareToFavoritesItemResult {
  productId: string;
  outcome: CompareToFavoritesOutcome;
}

export interface CompareToFavoritesStoredResult {
  compareCount: number;
  addedCount: number;
  alreadyFavoriteCount: number;
  skippedCount: number;
  favoriteCountAfter: number;
  items: CompareToFavoritesItemResult[];
}

export interface CompareToFavoritesResult
  extends CompareToFavoritesStoredResult {
  alreadyApplied: boolean;
}

/** الدفعة 120: نسخ «شاهدته مؤخراً» كله إلى المفضلة. */
export type RecentlyViewedToFavoritesOutcome =
  CompareToFavoritesOutcome;

export interface RecentlyViewedToFavoritesItemResult {
  productId: string;
  outcome: RecentlyViewedToFavoritesOutcome;
}

export interface RecentlyViewedToFavoritesStoredResult {
  recentlyViewedCount: number;
  addedCount: number;
  alreadyFavoriteCount: number;
  skippedCount: number;
  favoriteCountAfter: number;
  items: RecentlyViewedToFavoritesItemResult[];
}

export interface RecentlyViewedToFavoritesResult
  extends RecentlyViewedToFavoritesStoredResult {
  alreadyApplied: boolean;
}

/** الدفعة 121: نسخ مفضلة العميل كلها إلى المقارنة. */
export type FavoritesToCompareOutcome =
  | 'added' | 'already_in_compare'
  | 'skipped_unavailable' | 'skipped_compare_limit';

export interface FavoritesToCompareItemResult {
  productId: string;
  outcome: FavoritesToCompareOutcome;
}

export interface FavoritesToCompareStoredResult {
  favoriteCount: number;
  addedCount: number;
  alreadyInCompareCount: number;
  skippedCount: number;
  compareCountAfter: number;
  items: FavoritesToCompareItemResult[];
}

export interface FavoritesToCompareResult
  extends FavoritesToCompareStoredResult {
  alreadyApplied: boolean;
}

/** الدفعة 124: نسخ سلة العميل كلها إلى المقارنة. */
export type CartToCompareOutcome =
  | 'added' | 'already_in_compare' | 'duplicate_in_cart'
  | 'skipped_unavailable' | 'skipped_compare_limit';

export interface CartToCompareItemResult {
  productId: string;
  variantId: string;
  outcome: CartToCompareOutcome;
}

export interface CartToCompareStoredResult {
  cartLineCount: number;
  addedCount: number;
  alreadyInCompareCount: number;
  skippedCount: number;
  compareCountAfter: number;
  items: CartToCompareItemResult[];
}

export interface CartToCompareResult
  extends CartToCompareStoredResult {
  alreadyApplied: boolean;
}

/** الدفعة 127: نسخ «شاهدته مؤخراً» كله إلى المقارنة. */
export type RecentlyViewedToCompareOutcome = FavoritesToCompareOutcome;
export interface RecentlyViewedToCompareItemResult { productId: string; outcome: RecentlyViewedToCompareOutcome; }
export interface RecentlyViewedToCompareStoredResult { recentlyViewedCount: number; addedCount: number; alreadyInCompareCount: number; skippedCount: number; compareCountAfter: number; items: RecentlyViewedToCompareItemResult[]; }
export interface RecentlyViewedToCompareResult extends RecentlyViewedToCompareStoredResult { alreadyApplied: boolean; }

/** الدفعة 128: نسخ قائمة محفوظة كاملة إلى المقارنة. */
export type SavedListToCompareOutcome = 'added' | 'already_in_compare' | 'duplicate_in_list' | 'skipped_unavailable' | 'skipped_compare_limit';
export interface SavedListToCompareItemResult { productId: string; variantId: string; outcome: SavedListToCompareOutcome; }
export interface SavedListToCompareStoredResult { sourceListId: string; lineCount: number; addedCount: number; alreadyInCompareCount: number; skippedCount: number; compareCountAfter: number; items: SavedListToCompareItemResult[]; }
export interface SavedListToCompareResult extends SavedListToCompareStoredResult { alreadyApplied: boolean; list: SavedListDetail; }

export type SavedListCompareCopyOutcome =
  SavedListFavoritesCopyOutcome;

export interface SavedListCompareCopyItemResult {
  productId: string;
  variantId: string | null;
  outcome: SavedListCompareCopyOutcome;
  quantityAfter: number | null;
}

export interface SavedListCompareCopyStoredResult {
  targetListId: string;
  listName: string;
  isDefault: boolean;
  compareCount: number;
  addedLines: number;
  mergedLines: number;
  skippedLines: number;
  items: SavedListCompareCopyItemResult[];
}

export interface SavedListCompareCopyResult
  extends SavedListCompareCopyStoredResult {
  alreadyApplied: boolean;
  list: SavedListDetail;
}

/** الدفعة 109: نسخ «شاهدته مؤخراً» كله إلى قائمة محفوظة. */
export type SavedListRecentlyViewedCopyOutcome =
  SavedListFavoritesCopyOutcome;

export interface SavedListRecentlyViewedCopyItemResult {
  productId: string;
  variantId: string | null;
  outcome: SavedListRecentlyViewedCopyOutcome;
  quantityAfter: number | null;
}

export interface SavedListRecentlyViewedCopyStoredResult {
  targetListId: string;
  listName: string;
  isDefault: boolean;
  recentlyViewedCount: number;
  addedLines: number;
  mergedLines: number;
  skippedLines: number;
  items: SavedListRecentlyViewedCopyItemResult[];
}

export interface SavedListRecentlyViewedCopyResult
  extends SavedListRecentlyViewedCopyStoredResult {
  alreadyApplied: boolean;
  list: SavedListDetail;
}

export type CompareAddToCartOutcome =
  | 'added' | 'merged' | 'skipped_unavailable'
  | 'skipped_no_variant' | 'skipped_out_of_stock'
  | 'skipped_insufficient_stock' | 'skipped_cart_line_limit'
  | 'skipped_cart_quantity_limit' | 'skipped_cart_total_limit';

export interface CompareAddToCartItemResult {
  productId: string;
  variantId: string | null;
  outcome: CompareAddToCartOutcome;
  quantityAfter: number | null;
  unitPriceYer: number | null;
}

export interface CompareAddToCartStoredResult {
  compareCount: number;
  addedLines: number;
  mergedLines: number;
  skippedLines: number;
  items: CompareAddToCartItemResult[];
}

export interface CompareAddToCartResult
  extends CompareAddToCartStoredResult {
  alreadyApplied: boolean;
}

/** الدفعة 103: إضافة المفضلة كلها إلى السلة (نفس نتائج 100). */
export type FavoritesAddToCartOutcome = CompareAddToCartOutcome;

export interface FavoritesAddToCartItemResult {
  productId: string;
  variantId: string | null;
  outcome: FavoritesAddToCartOutcome;
  quantityAfter: number | null;
  unitPriceYer: number | null;
}

export interface FavoritesAddToCartStoredResult {
  favoriteCount: number;
  addedLines: number;
  mergedLines: number;
  skippedLines: number;
  items: FavoritesAddToCartItemResult[];
}

export interface FavoritesAddToCartResult
  extends FavoritesAddToCartStoredResult {
  alreadyApplied: boolean;
}

/** الدفعة 108: إضافة «شاهدته مؤخراً» كله إلى السلة (نفس نتائج 100). */
export type RecentlyViewedAddToCartOutcome = CompareAddToCartOutcome;

export interface RecentlyViewedAddToCartItemResult {
  productId: string;
  variantId: string | null;
  outcome: RecentlyViewedAddToCartOutcome;
  quantityAfter: number | null;
  unitPriceYer: number | null;
}

export interface RecentlyViewedAddToCartStoredResult {
  recentlyViewedCount: number;
  addedLines: number;
  mergedLines: number;
  skippedLines: number;
  items: RecentlyViewedAddToCartItemResult[];
}

export interface RecentlyViewedAddToCartResult
  extends RecentlyViewedAddToCartStoredResult {
  alreadyApplied: boolean;
}

export type SavedListCartCopyOutcome =
  | 'added' | 'merged'
  | 'skipped_line_limit' | 'skipped_quantity_limit';

export interface SavedListCartCopyItemResult {
  productId: string;
  variantId: string;
  outcome: SavedListCartCopyOutcome;
  /** كمية سطر السلة المنسوخة (أو المتخطاة عند حد). */
  quantity: number;
  quantityAfter: number | null;
  /** غير المتاح يُنسخ بلقطات السلة كما الحفظ لاحقاً. */
  available: boolean;
}

export interface SavedListCartCopyStoredResult {
  targetListId: string;
  listName: string;
  isDefault: boolean;
  cartLineCount: number;
  addedLines: number;
  mergedLines: number;
  skippedLines: number;
  items: SavedListCartCopyItemResult[];
}

export interface SavedListCartCopyResult
  extends SavedListCartCopyStoredResult {
  alreadyApplied: boolean;
  list: SavedListDetail;
}

export interface SaveForLaterStoredResult {
  listId: string;
  listName: string;
  isDefault: boolean;
  productId: string;
  variantId: string;
  movedQuantity: number;
  listQuantityAfter: number;
  merged: boolean;
}

export interface SaveForLaterResult extends SaveForLaterStoredResult {
  replayed: boolean;
  cart: CartSummary;
  list: SavedListDetail;
}

/**
 * الدفعة 63 — مشاركة خاصة برابط منتهٍ قابل للإلغاء والتدوير:
 * الرابط الخام يظهر مرة واحدة عند الإنشاء/التدوير فقط، والقاعدة
 * تحفظ بصمته وحدها. حدود تشغيلية معلنة ليست أرقاماً تجارية:
 * انتهاء 1–30 يوماً (افتراضي 7) و5 روابط نشطة لكل قائمة.
 */
export const MAX_ACTIVE_SHARE_LINKS_PER_LIST = 5;
export const SHARE_LINK_MIN_EXPIRES_DAYS = 1;
export const SHARE_LINK_MAX_EXPIRES_DAYS = 30;
export const SHARE_LINK_DEFAULT_EXPIRES_DAYS = 7;

export type SavedListShareLinkStatus = 'active' | 'revoked' | 'expired';

export interface SavedListShareLinkView {
  id: string;
  status: SavedListShareLinkStatus;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  /**
   * الدفعة 64: عدّادات مجملة بلا هوية زائر/ناسخ. المعاينة كل
   * فتح ناجح للرابط (ليست زواراً فريدين) والنسخ كل عملية نسخ
   * ملتزمة؛ التدوير يصفّرها لأن الرابط الخام تغيّر.
   */
  previewCount: number;
  copyCount: number;
  lastPreviewedAt: string | null;
  lastCopiedAt: string | null;
}

/** إحصاءات مجملة لكل روابط القائمة، للمالك وحده وبلا هويات. */
export interface SavedListShareStats {
  totalPreviews: number;
  totalCopies: number;
  lastPreviewedAt: string | null;
  lastCopiedAt: string | null;
}

export interface SavedListShareLinksOverview {
  listId: string;
  links: SavedListShareLinkView[];
  activeCount: number;
  stats: SavedListShareStats;
  limits: {
    maxActiveLinks: number;
    minExpiresInDays: number;
    maxExpiresInDays: number;
    defaultExpiresInDays: number;
  };
}

/** إنشاء/تدوير: الرابط الخام ومساره يظهران هنا مرة واحدة فقط. */
export interface SavedListShareLinkIssued {
  link: SavedListShareLinkView;
  token: string;
  sharePath: string;
  links: SavedListShareLinksOverview;
}

export interface SharedSavedListPreviewLine {
  productId: string;
  variantId: string;
  productNameAr: string | null;
  productNameEn: string | null;
  variantNameAr: string | null;
  variantNameEn: string | null;
  sellerNameAr: string | null;
  sellerNameEn: string | null;
  /** الكمية المرغوبة للمتاح/النافد؛ null لغير المتاح (أسماء وحالة فقط). */
  quantity: number | null;
  status: SavedListLineStatus;
  reason: SavedListUnavailableReason | 'out_of_stock' | null;
  /** سعر/مخزون حاليان للآمن فقط؛ null لغير المتاح بلا تسريب. */
  currentUnitPriceYer: number | null;
  availableStock: number | null;
  productSlug: string | null;
  image: {
    url: string;
    altAr: string | null;
    altEn: string | null;
    isDemo: boolean;
  } | null;
}

/** معاينة رابط: اسم القائمة وأسطرها الآمنة فقط، بلا مالك/هاتف/معرّفات مالك. */
export interface SharedSavedListPreview {
  name: string;
  isDefault: boolean;
  lineCount: number;
  totalQuantity: number;
  expiresAt: string;
  items: SharedSavedListPreviewLine[];
}

export type SharedListCopyReason =
  | SavedListUnavailableReason
  | 'quantity_limit'
  | 'line_limit';

export interface SharedListCopyItemResult {
  productId: string;
  variantId: string;
  productNameAr: string | null;
  productNameEn: string | null;
  variantNameAr: string | null;
  variantNameEn: string | null;
  sellerNameAr: string | null;
  sellerNameEn: string | null;
  requestedQuantity: number;
  addedQuantity: number;
  targetQuantityAfter: number;
  status: 'added' | 'partial' | 'skipped';
  reason: SharedListCopyReason | null;
  reasons: SharedListCopyReason[];
  /** السعر الحالي للمتاح/النافد؛ null لغير المتاح المتخطى صراحة. */
  currentUnitPriceYer: number | null;
  /** لقطة سعر السطر الهدف بعد النسخ (الحالي لسطر جديد، الأولى لمدمج). */
  snapshotUnitPriceYer: number | null;
  availableStock: number | null;
}

export interface SharedListCopyStoredResult {
  targetListId: string;
  targetListName: string;
  createdNewList: boolean;
  items: SharedListCopyItemResult[];
  summary: {
    requestedLines: number;
    addedLines: number;
    partialLines: number;
    skippedLines: number;
    requestedUnits: number;
    addedUnits: number;
  };
}

export interface SharedListCopyResult extends SharedListCopyStoredResult {
  replayed: boolean;
  targetList: SavedListDetail;
}
