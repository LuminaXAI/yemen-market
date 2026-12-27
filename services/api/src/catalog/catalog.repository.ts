import { HttpStatus } from '@nestjs/common';
import { bilingualError } from '../common/errors';
import { CatalogSearchQuery } from './catalog.search';
import {
  Category,
  CategoryPage,
  Product,
  ProductAuditEntry,
  ProductVariant,
  SearchProductsResult,
  SearchSuggestion,
  Seller,
  SellerStorefront,
  StockReference,
} from './catalog.types';

/**
 * حدّ بيانات الكتالوج: التنفيذ الوحيد PostgreSQL/Prisma (DB-7).
 * حجز/تحرير المخزون عمليتان ذرّيتان (تحديث شرطي ودفتر حركات داخل
 * معاملة) حتى لا يحدث بيع زائد ولا حجز/تحرير مكرر.
 */
export const CATALOG_REPOSITORY = Symbol('CATALOG_REPOSITORY');

export type StockChangeResult =
  | {
      status: 'ok';
      product: Product;
      variant: ProductVariant;
      reservationReference: StockReference;
      alreadyApplied?: boolean;
    }
  | { status: 'product_not_found' }
  | { status: 'variant_not_found' }
  | { status: 'insufficient_stock'; availableStock: number }
  | { status: 'reference_conflict' };

/** حفظ منتج بإصدار قديم (تغيّر منذ القراءة). */
export function productChangedError() {
  return bilingualError(
    HttpStatus.CONFLICT,
    'PRODUCT_CHANGED',
    'تغيّر المنتج منذ فتحه، حدّث الصفحة وحاول مجدداً',
    'Product changed since it was loaded; refresh and try again',
  );
}

export function duplicateProductSkuError() {
  return bilingualError(
    HttpStatus.CONFLICT,
    'DUPLICATE_PRODUCT_SKU',
    'رمز SKU للمنتج مستخدم عندك في منتج آخر',
    'Product SKU is already used by another of your products',
  );
}

export function duplicateVariantSkuError(sku: string) {
  return bilingualError(
    HttpStatus.CONFLICT,
    'DUPLICATE_VARIANT_SKU',
    `رمز SKU للمتغير مستخدم عندك في منتج آخر: ${sku}`,
    `Variant SKU is already used by another of your products: ${sku}`,
  );
}

export interface CatalogRepository {
  /** تصنيفات منشورة فقط بشجرة ومسار وعدّ منتجات (الدفعة 38). */
  listCategories(): Promise<Category[]>;
  /** صفحة تصنيف منشور بالرابط النظيف؛ مسودة/مؤرشف/مفقود null. */
  getCategoryPage(slug: string): Promise<CategoryPage | null>;
  /** البائعون النشطون فقط للكتالوج العام (الموقوف مخفي — الدفعة 9). */
  listSellers(): Promise<Seller[]>;
  /** حالة متجر بائع: active | suspended، وnull إن لم يوجد. */
  getSellerStatus(sellerId: string): Promise<'active' | 'suspended' | null>;
  listProducts(opts?: { imageAudience?: 'public' | 'preview' }): Promise<Product[]>;
  /** بحث الكتالوج العام (منشور فقط) بفلاتر وترتيب وصفحات — DB-1. */
  searchProducts(query: CatalogSearchQuery): Promise<SearchProductsResult>;
  findProductById(
    id: string,
    opts?: { imageAudience?: 'public' | 'preview' },
  ): Promise<Product | null>;
  /** صفحة متجر عامة بالرابط النظيف أو المعرّف؛ الموقوف/المفقود null. */
  getSellerStorefront(slugOrId: string): Promise<SellerStorefront | null>;
  /** اقتراحات بحث مطبّعة: منتجات منشورة وتصنيفات وبائعون نشطون فقط. */
  suggest(normalizedQuery: string, limit: number): Promise<SearchSuggestion[]>;
  /** منتجات ذات صلة منشورة من نفس التصنيف (بلا المنتج نفسه). */
  relatedProducts(product: Product, limit: number): Promise<Product[]>;
  /**
   * إنشاء منتج جديد (إدارة بائع) مع تدقيقه بعملية ذرية واحدة.
   * SKU مكرر داخل البائع (بلا حساسية حالة) = 409 حتى عند التزامن.
   */
  createProduct(
    product: Product,
    auditEntries?: ProductAuditEntry[],
  ): Promise<Product>;
  /**
   * حفظ منتج معدّل كاملاً (تعديل/حالة/حذف منطقي) مع تدقيقه ذرياً.
   * product.version هو الإصدار المتوقع: تغيّر منذ القراءة = 409.
   */
  saveProduct(
    product: Product,
    auditEntries?: ProductAuditEntry[],
  ): Promise<Product>;
  appendProductAudit(entry: ProductAuditEntry): Promise<void>;
  listProductAudit(productId?: string): Promise<ProductAuditEntry[]>;
  /**
   * ينقص المخزون ذرّياً إن كفى لمنتج منشور ومتغير نشط، دون أي تعديل
   * عند عدم الكفاية. مرجع صريح يجعل إعادة الحجز به بلا أثر ثانٍ.
   */
  reserveStock(
    productId: string,
    variantId: string,
    qty: number,
    reference?: StockReference,
  ): Promise<StockChangeResult>;
  /**
   * يعيد qty إلى مخزون المتغير. بمرجع حجز سابق يحرّر مرة واحدة فقط،
   * وإعادة التحرير بنفس المرجع بلا أثر ثانٍ.
   */
  releaseStock(
    productId: string,
    variantId: string,
    qty: number,
    reference?: StockReference,
  ): Promise<StockChangeResult>;
}
