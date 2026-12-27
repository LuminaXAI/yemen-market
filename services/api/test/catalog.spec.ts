import { HttpException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CatalogModule } from '../src/catalog/catalog.module';
import { CatalogService } from '../src/catalog/catalog.service';
import { Product } from '../src/catalog/catalog.types';
import { resetTestDatabase } from './reset-test-db';

function minUnitPriceYer(product: Product): number {
  return Math.min(...product.variants.map((v) => product.priceYer + v.priceDeltaYer));
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected HttpException ${status} ${code}, but it succeeded`);
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    const httpError = error as HttpException;
    expect(httpError.getStatus()).toBe(status);
    const body = httpError.getResponse() as {
      code: string;
      messageAr: string;
      messageEn: string;
    };
    expect(body.code).toBe(code);
    expect(body.messageAr).toBeTruthy();
    expect(body.messageEn).toBeTruthy();
  }
}

describe('Catalog API — categories, sellers, products', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CatalogModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /catalog/categories returns 6 demo categories', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/categories')
      .expect(200);
    expect(res.body.meta.count).toBe(6);
    expect(res.body.data).toHaveLength(6);
    const namesAr = res.body.data.map((c: { nameAr: string }) => c.nameAr);
    expect(namesAr).toEqual(
      expect.arrayContaining([
        'مواد غذائية',
        'إلكترونيات',
        'ملابس',
        'عطور وبخور',
        'قهوة وعسل يمني',
        'أدوات منزلية',
      ]),
    );
    for (const category of res.body.data) {
      expect(category.isDemo).toBe(true);
      expect(category.nameEn).toBeTruthy();
    }
  });

  it('GET /catalog/sellers returns 5 clearly-demo Yemeni sellers', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/sellers')
      .expect(200);
    expect(res.body.meta.count).toBe(5);
    expect(res.body.data).toHaveLength(5);
    const governorates = new Set(
      res.body.data.map((s: { governorateCode: string }) => s.governorateCode),
    );
    expect(governorates).toEqual(new Set(['sanaa-city', 'aden', 'taiz']));
    for (const seller of res.body.data) {
      expect(seller.isDemo).toBe(true);
      expect(seller.nameAr).toContain('تجريبي');
      expect(seller.nameEn).toContain('Demo');
    }
  });

  it('GET /catalog/products returns all 18 demo products with integer YER prices and stock', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ pageSize: 50 })
      .expect(200);
    expect(res.body.meta).toEqual(expect.objectContaining({ total: 18, page: 1, pageSize: 50, totalPages: 1 }));
    // الدفعة 17: عدّادات فلاتر مرفقة بلا كسر عقد الصفحات.
    expect(res.body.meta.facets.categories.length).toBeGreaterThan(0);
    expect(res.body.meta.facets.sellers.length).toBe(5);
    expect(res.body.data).toHaveLength(18);
    for (const product of res.body.data as Product[]) {
      expect(product.isDemo).toBe(true);
      expect(Number.isInteger(product.priceYer)).toBe(true);
      expect(product.priceYer).toBeGreaterThan(0);
      expect(product.variants.length).toBeGreaterThan(0);
      for (const variant of product.variants) {
        expect(Number.isInteger(variant.priceDeltaYer)).toBe(true);
        expect(Number.isInteger(variant.stock)).toBe(true);
        expect(variant.stock).toBeGreaterThanOrEqual(0);
      }
    }
    // يوجد نفاد كامل وجزئي لاختبار حالات المخزون.
    const fullyOut = (res.body.data as Product[]).filter((p) =>
      p.variants.every((v) => v.stock === 0),
    );
    expect(fullyOut.map((p) => p.id)).toEqual(['prod-coffee-qishr']);
  });

  it('searches in Arabic, with diacritics and ة/ه normalization', async () => {
    const honey = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ q: 'عَسَل' })
      .expect(200);
    expect(honey.body.meta.total).toBe(1);
    expect(honey.body.data[0].id).toBe('prod-sidr-honey');

    const coffee = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ q: 'قهوه' })
      .expect(200);
    expect(coffee.body.meta.total).toBe(2);
    expect(coffee.body.data.map((p: Product) => p.id).sort()).toEqual([
      'prod-coffee-qishr',
      'prod-yemeni-coffee',
    ]);
  });

  it('searches in English case-insensitively', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ q: 'HONEY' })
      .expect(200);
    expect(res.body.meta.total).toBe(1);
    expect(res.body.data[0].id).toBe('prod-sidr-honey');
  });

  it('filters by category and by seller', async () => {
    const byCategory = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ categoryId: 'cat-food' })
      .expect(200);
    expect(byCategory.body.meta.total).toBe(3);
    for (const product of byCategory.body.data) {
      expect(product.categoryId).toBe('cat-food');
    }

    const bySeller = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ sellerId: 'seller-farm-demo' })
      .expect(200);
    expect(bySeller.body.meta.total).toBe(3);
    for (const product of bySeller.body.data) {
      expect(product.sellerId).toBe('seller-farm-demo');
    }

    const unknown = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ categoryId: 'cat-unknown' })
      .expect(200);
    expect(unknown.body.meta.total).toBe(0);
    expect(unknown.body.data).toEqual([]);
  });

  it('filters by price range on the minimum unit price', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ minPriceYer: 10000, maxPriceYer: 20000, pageSize: 50 })
      .expect(200);
    expect(res.body.meta.total).toBe(6);
    for (const product of res.body.data as Product[]) {
      expect(minUnitPriceYer(product)).toBeGreaterThanOrEqual(10000);
      expect(minUnitPriceYer(product)).toBeLessThanOrEqual(20000);
    }
  });

  it('inStockOnly excludes the fully out-of-stock product', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ inStockOnly: 'true', pageSize: 50 })
      .expect(200);
    expect(res.body.meta.total).toBe(17);
    expect(res.body.data.map((p: Product) => p.id)).not.toContain('prod-coffee-qishr');

    const combined = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ categoryId: 'cat-coffee-honey', inStockOnly: 'true' })
      .expect(200);
    expect(combined.body.meta.total).toBe(2);
  });

  it('sorts by price ascending and descending', async () => {
    const asc = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ sort: 'price_asc', pageSize: 50 })
      .expect(200);
    const ascPrices = (asc.body.data as Product[]).map(minUnitPriceYer);
    expect(ascPrices).toEqual([...ascPrices].sort((a, b) => a - b));
    expect(asc.body.data[0].id).toBe('prod-coffee-qishr');
    expect(asc.body.data[asc.body.data.length - 1].id).toBe('prod-smartphone');

    const desc = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ sort: 'price_desc', pageSize: 50 })
      .expect(200);
    const descPrices = (desc.body.data as Product[]).map(minUnitPriceYer);
    expect(descPrices).toEqual([...descPrices].sort((a, b) => b - a));
    expect(desc.body.data[0].id).toBe('prod-smartphone');
  });

  it('sorts by Arabic name', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ sort: 'name', pageSize: 50 })
      .expect(200);
    const names = (res.body.data as Product[]).map((p) => p.nameAr);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'ar')));
  });

  it('paginates with meta and returns empty data beyond the last page', async () => {
    const page2 = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ page: 2, pageSize: 5 })
      .expect(200);
    expect(page2.body.meta).toEqual(expect.objectContaining({ total: 18, page: 2, pageSize: 5, totalPages: 4 }));
    expect(page2.body.data).toHaveLength(5);

    const lastPage = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ page: 4, pageSize: 5 })
      .expect(200);
    expect(lastPage.body.data).toHaveLength(3);

    const beyond = await request(app.getHttpServer())
      .get('/catalog/products')
      .query({ page: 99, pageSize: 5 })
      .expect(200);
    expect(beyond.body.meta).toEqual(expect.objectContaining({ total: 18, page: 99, pageSize: 5, totalPages: 4 }));
    expect(beyond.body.data).toEqual([]);
  });

  it('GET /catalog/products/:id returns product details with variants', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products/prod-sidr-honey')
      .expect(200);
    expect(res.body.data.nameAr).toBe('عسل سدر يمني');
    expect(res.body.data.priceYer).toBe(28500);
    expect(res.body.data.isDemo).toBe(true);
    expect(res.body.data.variants).toHaveLength(2);
    expect(res.body.data.variants[1]).toMatchObject({
      id: 'var-honey-1kg',
      priceDeltaYer: 26000,
      stock: 6,
    });
  });

  it('unknown product returns bilingual 404', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products/prod-unknown')
      .expect(404);
    expect(res.body.code).toBe('PRODUCT_NOT_FOUND');
    expect(res.body.messageAr).toBe('المنتج غير موجود');
    expect(res.body.messageEn).toBe('Product not found');
  });

  it.each([
    [{ page: 0 }, 'INVALID_PAGE'],
    [{ page: 'abc' }, 'INVALID_PAGE'],
    [{ page: 1.5 }, 'INVALID_PAGE'],
    [{ pageSize: 0 }, 'INVALID_PAGE_SIZE'],
    [{ pageSize: 51 }, 'INVALID_PAGE_SIZE'],
    [{ minPriceYer: -1 }, 'INVALID_MIN_PRICE'],
    [{ maxPriceYer: -100 }, 'INVALID_MAX_PRICE'],
    [{ minPriceYer: 20000, maxPriceYer: 10000 }, 'INVALID_PRICE_RANGE'],
    [{ sort: 'banana' }, 'INVALID_SORT'],
    [{ inStockOnly: 'yes' }, 'INVALID_IN_STOCK_ONLY'],
  ])('invalid query %o returns bilingual 400 %s', async (query, code) => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products')
      .query(query)
      .expect(400);
    expect(res.body.code).toBe(code);
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });
});

describe('CatalogService — variant pricing and stock reservation', () => {
  let service: CatalogService;
  let moduleRef: import('@nestjs/testing').TestingModule;

  beforeEach(async () => {
    await resetTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [CatalogModule],
    }).compile();
    service = moduleRef.get(CatalogService);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  it('getVariant returns product, variant and unit price in YER', async () => {
    const result = await service.getVariant('prod-basmati-rice', 'var-rice-10kg');
    expect(result.product.id).toBe('prod-basmati-rice');
    expect(result.variant.id).toBe('var-rice-10kg');
    expect(result.unitPriceYer).toBe(9500 + 9000);
  });

  it('getVariant returns bilingual 404 for unknown product or variant', async () => {
    await expectHttpError(
      service.getVariant('prod-unknown', 'var-rice-10kg'),
      404,
      'PRODUCT_NOT_FOUND',
    );
    await expectHttpError(
      service.getVariant('prod-basmati-rice', 'var-unknown'),
      404,
      'VARIANT_NOT_FOUND',
    );
  });

  it('reserveStock decrements stock and releaseStock restores it', async () => {
    const before = await service.getVariant('prod-basmati-rice', 'var-rice-5kg');
    expect(before.variant.stock).toBe(40);

    const reserved = await service.reserveStock('prod-basmati-rice', 'var-rice-5kg', 3);
    expect(reserved.variant.stock).toBe(37);
    expect(reserved.unitPriceYer).toBe(9500);

    const afterReserve = await service.getVariant('prod-basmati-rice', 'var-rice-5kg');
    expect(afterReserve.variant.stock).toBe(37);

    const released = await service.releaseStock('prod-basmati-rice', 'var-rice-5kg', 3);
    expect(released.variant.stock).toBe(40);
  });

  it('reserveStock throws bilingual 409 when stock is insufficient, without changes', async () => {
    await expectHttpError(
      service.reserveStock('prod-wireless-earbuds', 'var-earbuds-white', 36),
      409,
      'INSUFFICIENT_STOCK',
    );
    const after = await service.getVariant('prod-wireless-earbuds', 'var-earbuds-white');
    expect(after.variant.stock).toBe(35);
  });

  it('reserveStock throws 409 for an out-of-stock variant', async () => {
    await expectHttpError(
      service.reserveStock('prod-wireless-earbuds', 'var-earbuds-black', 1),
      409,
      'INSUFFICIENT_STOCK',
    );
  });

  it('reserve/release validate quantity and unknown ids', async () => {
    await expectHttpError(
      service.reserveStock('prod-basmati-rice', 'var-rice-5kg', 0),
      400,
      'INVALID_QUANTITY',
    );
    await expectHttpError(
      service.releaseStock('prod-basmati-rice', 'var-rice-5kg', 1.5),
      400,
      'INVALID_QUANTITY',
    );
    await expectHttpError(
      service.reserveStock('prod-unknown', 'var-rice-5kg', 1),
      404,
      'PRODUCT_NOT_FOUND',
    );
    await expectHttpError(
      service.releaseStock('prod-basmati-rice', 'var-unknown', 1),
      404,
      'VARIANT_NOT_FOUND',
    );
  });
});
