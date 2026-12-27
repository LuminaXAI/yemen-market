import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CatalogModule } from '../src/catalog/catalog.module';
import {
  CATALOG_REPOSITORY,
  CatalogRepository,
} from '../src/catalog/catalog.repository';
import { CatalogService } from '../src/catalog/catalog.service';
import { Product } from '../src/catalog/catalog.types';
import { PrismaService } from '../src/database/prisma.service';

/**
 * DB-1 قراءة الكتالوج + DB-3 كتابته من PostgreSQL الحقيقية.
 * تعمل ضد قاعدة PostgreSQL اختبار معزولة مُرحَّلة ومزروعة
 * (test/global-setup.js + setup-test-db.js) — DB-7.
 */

describe('Catalog read from PostgreSQL (DB-1)', () => {
  let app: INestApplication;
  let service: CatalogService;
  let repository: CatalogRepository;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CatalogModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    service = moduleRef.get(CatalogService);
    repository = moduleRef.get(CATALOG_REPOSITORY);
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('categories and sellers come from the database, demo-marked', async () => {
    const categories = await request(app.getHttpServer())
      .get('/catalog/categories')
      .expect(200);
    expect(categories.body.meta.count).toBe(6);
    expect(categories.body.data.every((c: { isDemo: boolean }) => c.isDemo)).toBe(true);

    const sellers = await request(app.getHttpServer())
      .get('/catalog/sellers')
      .expect(200);
    expect(sellers.body.meta.count).toBe(5);
    expect(sellers.body.data.every((s: { isDemo: boolean }) => s.isDemo)).toBe(true);
  });

  it('search filters, sort and pagination run in PostgreSQL', async () => {
    const all = await service.searchProducts({ pageSize: 50 });
    expect(all.meta.total).toBe(18);
    expect(all.data).toHaveLength(18);
    expect(all.data.every((p) => p.status === 'published' && p.isDemo)).toBe(true);

    const coffee = await service.searchProducts({ q: 'قهوه', pageSize: 50 });
    expect(coffee.meta.total).toBeGreaterThan(0);
    expect(coffee.data.map((p) => p.id)).toContain('prod-yemeni-coffee');

    const honey = await service.searchProducts({ q: 'HONEY' });
    expect(honey.data.map((p) => p.id)).toContain('prod-sidr-honey');

    const food = await service.searchProducts({
      categoryId: 'cat-food',
      pageSize: 50,
    });
    expect(food.meta.total).toBeGreaterThan(0);
    expect(food.data.every((p) => p.categoryId === 'cat-food')).toBe(true);

    const farm = await service.searchProducts({
      sellerId: 'seller-farm-demo',
      pageSize: 50,
    });
    expect(farm.meta.total).toBeGreaterThan(0);
    expect(farm.data.every((p) => p.sellerId === 'seller-farm-demo')).toBe(true);

    const minUnit = (p: Product) =>
      Math.min(...p.variants.map((v) => p.priceYer + v.priceDeltaYer));
    const ranged = await service.searchProducts({
      minPriceYer: 10000,
      maxPriceYer: 20000,
      pageSize: 50,
    });
    expect(
      ranged.data.every((p) => minUnit(p) >= 10000 && minUnit(p) <= 20000),
    ).toBe(true);

    const inStock = await service.searchProducts({
      inStockOnly: true,
      pageSize: 50,
    });
    expect(
      inStock.data.every((p) => p.variants.some((v) => v.stock > 0)),
    ).toBe(true);
    expect(inStock.meta.total).toBeLessThan(all.meta.total);

    const asc = await service.searchProducts({ sort: 'price_asc', pageSize: 50 });
    const ascPrices = asc.data.map(minUnit);
    expect(ascPrices).toEqual([...ascPrices].sort((a, b) => a - b));
    const desc = await service.searchProducts({
      sort: 'price_desc',
      pageSize: 50,
    });
    const descPrices = desc.data.map(minUnit);
    expect(descPrices).toEqual([...descPrices].sort((a, b) => b - a));

    const page1 = await service.searchProducts({ page: 1, pageSize: 5 });
    const page2 = await service.searchProducts({ page: 2, pageSize: 5 });
    expect(page2.data).toHaveLength(5);
    expect(
      page2.data.some((p) => page1.data.some((q) => q.id === p.id)),
    ).toBe(false);

    const unknown = await service.searchProducts({ categoryId: 'cat-unknown' });
    expect(unknown.meta.total).toBe(0);
  });

  it('product detail from DB, unknown id is bilingual 404', async () => {
    const res = await request(app.getHttpServer())
      .get('/catalog/products/prod-sidr-honey')
      .expect(200);
    expect(res.body.data.nameAr).toBe('عسل سدر يمني');
    expect(res.body.data.variants).toHaveLength(2);
    expect(res.body.data.tags).toContain('سدر');

    const missing = await request(app.getHttpServer())
      .get('/catalog/products/prod-nope')
      .expect(404);
    expect(missing.body.code).toBe('PRODUCT_NOT_FOUND');
    expect(missing.body.messageAr).toBeTruthy();
  });

  it('draft and suspended products in DB stay hidden from public read', async () => {
    const base = {
      sku: 'DB1-TEST-001',
      categoryId: 'cat-food',
      sellerId: 'seller-alnoor-demo',
      nameAr: 'منتج اختبار قاعدة',
      nameEn: 'DB Test Product',
      descriptionAr: 'اختبار',
      descriptionEn: 'test',
      priceYer: 1000,
      isDemo: true,
      sortOrder: 999,
    };
    await prisma.product.create({
      data: { id: 'prod-db1-draft-test', status: 'draft', ...base },
    });
    await prisma.product.create({
      data: {
        id: 'prod-db1-suspended-test',
        status: 'suspended',
        suspendedBy: 'admin',
        ...base,
        sku: 'DB1-TEST-002',
      },
    });
    try {
      const search = await service.searchProducts({ q: 'اختبار قاعدة' });
      expect(search.meta.total).toBe(0);
      await request(app.getHttpServer())
        .get('/catalog/products/prod-db1-draft-test')
        .expect(404);
      await request(app.getHttpServer())
        .get('/catalog/products/prod-db1-suspended-test')
        .expect(404);
    } finally {
      await prisma.productImage.deleteMany({
        where: { productId: { in: ['prod-db1-draft-test', 'prod-db1-suspended-test'] } },
      });
      await prisma.product.deleteMany({
        where: { id: { in: ['prod-db1-draft-test', 'prod-db1-suspended-test'] } },
      });
    }
  });

  it('DB constraints reject negative stock and duplicate active seller SKU', async () => {
    await expect(
      prisma.productVariant.update({
        where: { id: 'var-rice-5kg' },
        data: { stock: -1 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.product.create({
        data: {
          id: 'prod-db1-duplicate-sku',
          sku: 'DEMO-FOOD-001',
          categoryId: 'cat-food',
          sellerId: 'seller-alnoor-demo',
          nameAr: 'مكرر',
          nameEn: 'Duplicate',
          descriptionAr: 'اختبار',
          descriptionEn: 'test',
          priceYer: 1000,
          status: 'published',
          isDemo: true,
        },
      }),
    ).rejects.toThrow();
  });

  it('DB-3: repository write is visible in public DB read immediately', async () => {
    const product: Product = {
      id: 'prod-db3-write-visible',
      status: 'published',
      images: [],
      lowStockThreshold: 5,
      version: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
      sku: 'DB3-WRITE-001',
      categoryId: 'cat-food',
      sellerId: 'seller-alnoor-demo',
      nameAr: 'منتج كتابة قاعدة',
      nameEn: 'DB Write Product',
      descriptionAr: 'DB-3',
      descriptionEn: 'DB-3',
      priceYer: 1000,
      variants: [
        {
          id: 'var-db3-write',
          isActive: true,
          sku: 'DB3-WRITE-001-A',
          nameAr: 'افتراضي',
          nameEn: 'Default',
          priceDeltaYer: 0,
          stock: 3,
          attributes: {},
        },
      ],
      tags: ['كتابة'],
      isDemo: true,
    };
    try {
      const saved = await repository.createProduct(product);
      expect(saved.version).toBe(0);
      const search = await service.searchProducts({ q: 'كتابة قاعدة' });
      expect(search.meta.total).toBe(1);
      expect(search.data[0].id).toBe(product.id);
      expect(
        await prisma.product.findUnique({ where: { id: product.id } }),
      ).not.toBeNull();
      const movements = await prisma.stockMovement.findMany({
        where: { productId: product.id },
      });
      expect(movements).toHaveLength(1);
      expect(movements[0].type).toBe('adjust');
      expect(movements[0].quantityDelta).toBe(3);
    } finally {
      await prisma.stockMovement.deleteMany({ where: { productId: product.id } });
      await prisma.productImage.deleteMany({ where: { productId: product.id } });
      await prisma.product.deleteMany({ where: { id: product.id } });
    }
  });
});
