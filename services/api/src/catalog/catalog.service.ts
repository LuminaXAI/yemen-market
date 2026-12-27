import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  CATALOG_REPOSITORY,
  CatalogRepository,
  StockChangeResult,
} from './catalog.repository';
import { normalizeText } from './catalog.search';

export { normalizeText };
import {
  Category,
  Product,
  ProductSort,
  ProductVariantResult,
  SearchProductsParams,
  SearchProductsResult,
  Seller,
  StockReference,
} from './catalog.types';

/**
 * خطأ HTTP بجسم ثنائي اللغة {code, messageAr, messageEn} — نفس نمط regions.
 * مُصدَّر ليستخدمه المتحكم في أخطاء تحليل query params.
 */
export function catalogError(
  status: HttpStatus,
  code: string,
  messageAr: string,
  messageEn: string,
): HttpException {
  return new HttpException({ code, messageAr, messageEn }, status);
}

function badRequest(code: string, messageAr: string, messageEn: string): HttpException {
  return catalogError(HttpStatus.BAD_REQUEST, code, messageAr, messageEn);
}

const VALID_SORTS: readonly ProductSort[] = ['relevance', 'price_asc', 'price_desc', 'name', 'rating_desc', 'newest'];
const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

@Injectable()
export class CatalogService {
  constructor(
    @Inject(CATALOG_REPOSITORY)
    private readonly repository: CatalogRepository,
  ) {}

  async listCategories(): Promise<Category[]> {
    return this.repository.listCategories();
  }

  /** صفحة تصنيف منشور SEO؛ مسودة/مؤرشف 404 كغير الموجود. */
  async getCategoryPage(slug: string) {
    const page = await this.repository.getCategoryPage(slug);
    if (!page) {
      throw catalogError(HttpStatus.NOT_FOUND, 'CATEGORY_NOT_FOUND',
        'التصنيف غير موجود', 'Category not found');
    }
    return page;
  }

  async listSellers(): Promise<Seller[]> {
    return this.repository.listSellers();
  }

  /**
   * بحث وفلاتر وترتيب وتصفح صفحات.
   * فلترا السعر والترتيب بالسعر يعملان على أقل سعر وحدة فعلي للمنتج.
   * categoryId/sellerId غير المعروفين يعيدان قائمة فارغة لا خطأ.
   */
  async searchProducts(
    params: SearchProductsParams = {},
  ): Promise<SearchProductsResult> {
    const { page, pageSize, sort } = this.validateSearchParams(params);
    return this.repository.searchProducts({
      normalizedQuery: params.q ? normalizeText(params.q) : '',
      rawQuery: params.q?.trim() ?? '',
      dataScope: params.dataScope ?? 'all',
      categoryId: params.categoryId,
      sellerId: params.sellerId,
      governorateCode: params.governorateCode,
      districtCode: params.districtCode,
      neighborhoodId: params.neighborhoodId,
      minRating: params.minRating,
      minPriceYer: params.minPriceYer,
      maxPriceYer: params.maxPriceYer,
      inStockOnly: params.inStockOnly,
      sort,
      page,
      pageSize,
    });
  }

  async getProduct(id: string): Promise<Product> {
    const product = await this.repository.findProductById(id, { imageAudience: 'public' });
    // متجر موقوف (الدفعة 9): منتجه غير موجود في العام كغير المنشور.
    const sellerActive =
      product &&
      (await this.repository.getSellerStatus(product.sellerId)) === 'active';
    if (!product || product.status !== 'published' || product.deletedAt || !sellerActive) {
      throw catalogError(
        HttpStatus.NOT_FOUND,
        'PRODUCT_NOT_FOUND',
        'المنتج غير موجود',
        'Product not found',
      );
    }
    // إثراء صفحة المنتج: بائع وتصنيف عامان فقط (بلا بيانات تواصل).
    const [sellers, categories] = await Promise.all([
      this.repository.listSellers(),
      this.repository.listCategories(),
    ]);
    const seller = sellers.find((x) => x.id === product.sellerId);
    return {
      ...product,
      sellerClosure: seller?.closure ?? null,
      seller,
      category: categories.find((x) => x.id === product.categoryId),
    } as Product;
  }

  async getSellerStorefront(slugOrId: string) {
    const storefront = await this.repository.getSellerStorefront(slugOrId);
    if (!storefront) {
      throw catalogError(HttpStatus.NOT_FOUND, 'SELLER_NOT_FOUND',
        'المتجر غير موجود', 'Store not found');
    }
    return storefront;
  }

  async suggest(q: string | undefined, limitRaw?: number) {
    const normalized = q ? normalizeText(q) : '';
    if (normalized.length < 2) return [];
    const limit = limitRaw === undefined ? 8 : limitRaw;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
      throw badRequest('INVALID_LIMIT', 'حد الاقتراحات بين 1 و10',
        'Suggestion limit must be between 1 and 10');
    }
    return this.repository.suggest(normalized.slice(0, 100), limit);
  }

  async relatedProducts(id: string): Promise<Product[]> {
    const product = await this.getProduct(id);
    return this.repository.relatedProducts(product, 4);
  }

  /** عقد وحدة الطلبات: المتغير مع سعر وحدته الفعلي بالريال اليمني. */
  async getVariant(
    productId: string,
    variantId: string,
  ): Promise<ProductVariantResult> {
    const product = await this.getProduct(productId);
    const variant = product.variants.find((v) => v.id === variantId);
    if (!variant || variant.isActive === false) {
      throw catalogError(
        HttpStatus.NOT_FOUND,
        'VARIANT_NOT_FOUND',
        'متغير المنتج غير موجود',
        'Product variant not found',
      );
    }
    return { product, variant, unitPriceYer: product.priceYer + variant.priceDeltaYer };
  }

  /**
   * يحجز qty من مخزون المتغير (ينقصه) عند إنشاء طلب.
   * 409 ثنائي اللغة عند عدم كفاية المخزون، دون أي تعديل.
   */
  async reserveStock(
    productId: string,
    variantId: string,
    qty: number,
    reference?: StockReference,
  ): Promise<ProductVariantResult> {
    this.validateQty(qty);
    const result = await this.repository.reserveStock(
      productId,
      variantId,
      qty,
      reference,
    );
    return this.toVariantResult(result);
  }

  /** يعيد qty إلى المخزون عند إلغاء طلب أو فشل الدفع، مرة واحدة بالمرجع. */
  async releaseStock(
    productId: string,
    variantId: string,
    qty: number,
    reference?: StockReference,
  ): Promise<ProductVariantResult> {
    this.validateQty(qty);
    const result = await this.repository.releaseStock(
      productId,
      variantId,
      qty,
      reference,
    );
    return this.toVariantResult(result);
  }

  private toVariantResult(result: StockChangeResult): ProductVariantResult {
    if (result.status === 'product_not_found') {
      throw catalogError(
        HttpStatus.NOT_FOUND,
        'PRODUCT_NOT_FOUND',
        'المنتج غير موجود',
        'Product not found',
      );
    }
    if (result.status === 'variant_not_found') {
      throw catalogError(
        HttpStatus.NOT_FOUND,
        'VARIANT_NOT_FOUND',
        'متغير المنتج غير موجود',
        'Product variant not found',
      );
    }
    if (result.status === 'insufficient_stock') {
      throw catalogError(
        HttpStatus.CONFLICT,
        'INSUFFICIENT_STOCK',
        'المخزون غير كافٍ لهذا المنتج',
        'Insufficient stock for this product',
      );
    }
    if (result.status === 'reference_conflict') {
      throw catalogError(
        HttpStatus.CONFLICT,
        'STOCK_REFERENCE_CONFLICT',
        'مرجع عملية المخزون متعارض مع عملية سابقة',
        'Stock operation reference conflicts with a previous operation',
      );
    }
    return {
      product: result.product,
      variant: result.variant,
      unitPriceYer: result.product.priceYer + result.variant.priceDeltaYer,
      reservationReference: result.reservationReference,
      ...(result.alreadyApplied ? { alreadyApplied: true } : {}),
    };
  }

  private validateQty(qty: number): void {
    if (!Number.isInteger(qty) || qty < 1) {
      throw badRequest(
        'INVALID_QUANTITY',
        'الكمية يجب أن تكون عدداً صحيحاً أكبر من صفر',
        'Quantity must be a positive integer',
      );
    }
  }

  private validateSearchParams(params: SearchProductsParams): {
    page: number;
    pageSize: number;
    sort: ProductSort;
  } {
    const page = params.page ?? DEFAULT_PAGE;
    if (!Number.isInteger(page) || page < 1) {
      throw badRequest(
        'INVALID_PAGE',
        'رقم الصفحة يجب أن يكون عدداً صحيحاً يبدأ من 1',
        'Page must be an integer starting from 1',
      );
    }
    const pageSize = params.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      throw badRequest(
        'INVALID_PAGE_SIZE',
        `حجم الصفحة يجب أن يكون عدداً صحيحاً بين 1 و${MAX_PAGE_SIZE}`,
        `Page size must be an integer between 1 and ${MAX_PAGE_SIZE}`,
      );
    }
    for (const [value, code, messageAr, messageEn] of [
      [
        params.minPriceYer,
        'INVALID_MIN_PRICE',
        'الحد الأدنى للسعر يجب أن يكون عدداً صحيحاً غير سالب',
        'Minimum price must be a non-negative integer',
      ],
      [
        params.maxPriceYer,
        'INVALID_MAX_PRICE',
        'الحد الأقصى للسعر يجب أن يكون عدداً صحيحاً غير سالب',
        'Maximum price must be a non-negative integer',
      ],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
        throw badRequest(code, messageAr, messageEn);
      }
    }
    if (
      params.minPriceYer !== undefined &&
      params.maxPriceYer !== undefined &&
      params.minPriceYer > params.maxPriceYer
    ) {
      throw badRequest(
        'INVALID_PRICE_RANGE',
        'الحد الأدنى للسعر أكبر من الحد الأقصى',
        'Minimum price is greater than maximum price',
      );
    }
    if (params.q !== undefined && params.q.length > 100) {
      throw badRequest('QUERY_TOO_LONG', 'نص البحث طويل جداً',
        'Search query is too long');
    }
    for (const [value, code, ar, en] of [
      [params.governorateCode, 'INVALID_GOVERNORATE', 'رمز المحافظة غير صالح', 'Invalid governorate code'],
      [params.districtCode, 'INVALID_DISTRICT', 'رمز المديرية غير صالح', 'Invalid district code'],
    ] as const) {
      if (value !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
        throw badRequest(code, ar, en);
      }
    }
    if (params.minRating !== undefined
      && (!Number.isFinite(params.minRating) || params.minRating < 1 || params.minRating > 5)) {
      throw badRequest('INVALID_MIN_RATING',
        'أقل تقييم يجب أن يكون بين 1 و5', 'Minimum rating must be between 1 and 5');
    }
    if (params.dataScope !== undefined
      && !['all', 'demo', 'real'].includes(params.dataScope)) {
      throw badRequest('INVALID_DATA_SCOPE',
        'نطاق البيانات يجب أن يكون all أو demo أو real',
        'Data scope must be all, demo, or real');
    }
    const sort = params.sort ?? (params.q?.trim() ? 'relevance' : 'name');
    if (!VALID_SORTS.includes(sort)) {
      throw badRequest(
        'INVALID_SORT',
        'طريقة الترتيب غير صالحة',
        'Invalid sort option',
      );
    }
    return { page, pageSize, sort };
  }
}
