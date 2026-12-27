import { Controller, Get, HttpStatus, Param, Query } from '@nestjs/common';
import { CatalogService, catalogError } from './catalog.service';
import {
  Category,
  Product,
  ProductSort,
  SearchProductsResult,
  SearchSuggestion,
  Seller,
  SellerStorefront,
} from './catalog.types';

/** يحوّل query param رقمياً؛ القيم غير الرقمية تصبح NaN فترفضها الخدمة بـ400. */
function parseNumberParam(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  return value.trim() === '' ? Number.NaN : Number(value);
}

function parseBooleanParam(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw catalogError(
    HttpStatus.BAD_REQUEST,
    'INVALID_IN_STOCK_ONLY',
    'قيمة inStockOnly يجب أن تكون true أو false',
    'inStockOnly must be true or false',
  );
}

@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get('categories')
  async listCategories(): Promise<{ data: Category[]; meta: { count: number } }> {
    const data = await this.catalogService.listCategories();
    return { data, meta: { count: data.length } };
  }

  /** صفحة تصنيف منشور برابط نظيف وSEO (الدفعة 38). */
  @Get('categories/:slug')
  async getCategory(@Param('slug') slug: string) {
    return { data: await this.catalogService.getCategoryPage(slug) };
  }

  @Get('sellers')
  async listSellers(): Promise<{ data: Seller[]; meta: { count: number } }> {
    const data = await this.catalogService.listSellers();
    return { data, meta: { count: data.length } };
  }

  /** صفحة متجر بائع قابلة للمشاركة بالرابط النظيف (الدفعة 17). */
  @Get('sellers/:slug')
  async getSellerStorefront(
    @Param('slug') slug: string,
  ): Promise<{ data: SellerStorefront }> {
    return { data: await this.catalogService.getSellerStorefront(slug) };
  }

  /** اقتراحات بحث عربي مطبّع أثناء الكتابة (الدفعة 17). */
  @Get('suggest')
  async suggest(
    @Query('q') q?: string,
    @Query('limit') limit?: string,
  ): Promise<{ data: SearchSuggestion[] }> {
    return { data: await this.catalogService.suggest(q, parseNumberParam(limit)) };
  }

  @Get('products')
  async searchProducts(
    @Query('q') q?: string,
    @Query('categoryId') categoryId?: string,
    @Query('sellerId') sellerId?: string,
    @Query('governorateCode') governorateCode?: string,
    @Query('districtCode') districtCode?: string,
    @Query('neighborhoodId') neighborhoodId?: string,
    @Query('minRating') minRating?: string,
    @Query('minPriceYer') minPriceYer?: string,
    @Query('maxPriceYer') maxPriceYer?: string,
    @Query('inStockOnly') inStockOnly?: string,
    @Query('dataScope') dataScope?: string,
    @Query('sort') sort?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ): Promise<SearchProductsResult> {
    return this.catalogService.searchProducts({
      q,
      categoryId,
      sellerId,
      governorateCode,
      districtCode,
      neighborhoodId,
      minRating: parseNumberParam(minRating),
      minPriceYer: parseNumberParam(minPriceYer),
      maxPriceYer: parseNumberParam(maxPriceYer),
      inStockOnly: parseBooleanParam(inStockOnly),
      dataScope: dataScope as 'all' | 'demo' | 'real' | undefined,
      // التحقق من صلاحية sort داخل الخدمة (400 ثنائي اللغة).
      sort: sort as ProductSort | undefined,
      page: parseNumberParam(page),
      pageSize: parseNumberParam(pageSize),
    });
  }

  @Get('products/:id')
  async getProduct(@Param('id') id: string): Promise<{ data: Product }> {
    return { data: await this.catalogService.getProduct(id) };
  }

  @Get('products/:id/related')
  async relatedProducts(
    @Param('id') id: string,
  ): Promise<{ data: Product[] }> {
    return { data: await this.catalogService.relatedProducts(id) };
  }
}
