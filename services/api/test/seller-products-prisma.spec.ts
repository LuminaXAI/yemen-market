import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import {
  CATALOG_REPOSITORY,
  CatalogRepository,
} from '../src/catalog/catalog.repository';
import { PrismaService } from '../src/database/prisma.service';

/**
 * DB-3: كتابة منتجات البائع وإشراف الإدارة والمخزون في PostgreSQL.
 * تعمل ضد قاعدة PostgreSQL اختبار معزولة مُرحَّلة ومزروعة
 * (test/global-setup.js + setup-test-db.js) — DB-7.
 */

const PHONES = {
  customer: '770000001',
  seller: '770000003',
  admin: '770000004',
  driver: '770000005',
  seller2: '770000006',
};
const RUN = randomUUID().slice(0, 8).toUpperCase();

describe('Seller products write in PostgreSQL (DB-3)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: CatalogRepository;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
  let customerToken: string;
  const createdIds: string[] = [];

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  function productBody(sku: string, overrides: Record<string, unknown> = {}) {
    return {
      sku,
      categoryId: 'cat-coffee-honey',
      nameAr: 'عسل قاعدة بيانات',
      nameEn: 'Database Honey',
      descriptionAr: 'منتج اختبار DB-3',
      priceYer: 20000,
      status: 'published',
      variants: [
        {
          sku: `${sku}-A`,
          nameAr: 'برطمان',
          nameEn: 'Jar',
          priceDeltaYer: 0,
          stock: 5,
          attributes: { weight: '500g' },
        },
      ],
      tags: ['عسل', 'قاعدة'],
      images: [{ storageKey: 'products/db3/honey.jpg', altAr: 'عسل' }],
      ...overrides,
    };
  }

  async function createViaApi(sku: string, overrides: Record<string, unknown> = {}) {
    const res = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(productBody(sku, overrides))
      .expect(201);
    createdIds.push(res.body.data.id);
    return res.body.data;
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
    repository = moduleRef.get(CATALOG_REPOSITORY);
    // تنظيف تحديات OTP للتجريبيين حتى لا تصطدم إعادة التشغيل بالتهدئة.
    await prisma.otpChallenge.deleteMany({
      where: {
        phone: {
          in: Object.values(PHONES).map((p) => `+967${p}`),
        },
      },
    });
    sellerToken = await login(PHONES.seller);
    seller2Token = await login(PHONES.seller2);
    adminToken = await login(PHONES.admin);
    customerToken = await login(PHONES.customer);
  });

  afterAll(async () => {
    for (const id of createdIds) {
      await prisma.stockMovement.deleteMany({ where: { productId: id } });
      await prisma.productImageAuditLog.deleteMany({ where: { productId: id } });
      await prisma.productImage.deleteMany({ where: { productId: id } });
      await prisma.product.deleteMany({ where: { id } });
    }
    await app.close();
  });

  it('seller write appears in public catalog; update/suspend/delete reflect in DB', async () => {
    const p = await createViaApi(`DB3-${RUN}-MAIN`);
    expect(p.version).toBe(0);

    const pub = await http().get(`/catalog/products/${p.id}`).expect(200);
    expect(pub.body.data.nameAr).toBe('عسل قاعدة بيانات');
    expect(pub.body.data.images[0].storageKey).toBe('products/db3/honey.jpg');
    expect(pub.body.data.tags).toContain('قاعدة');

    const audit = await prisma.productAuditLog.findMany({
      where: { productId: p.id },
      orderBy: { seq: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual(['created', 'published']);
    const initialMovements = await prisma.stockMovement.findMany({
      where: { productId: p.id, type: 'adjust' },
    });
    expect(initialMovements).toHaveLength(1);
    expect(initialMovements[0].quantityDelta).toBe(5);

    // تعديل سعر ومخزون واسم ينعكس فوراً على القراءة العامة
    const variantId = p.variants[0].id;
    const updated = await http()
      .patch(`/seller/products/${p.id}`)
      .set(bearer(sellerToken))
      .send({
        nameAr: 'عسل قاعدة محدّث',
        priceYer: 21000,
        variants: [
          {
            id: variantId,
            sku: p.variants[0].sku,
            nameAr: 'برطمان',
            priceDeltaYer: 0,
            stock: 8,
          },
        ],
      })
      .expect(200);
    expect(updated.body.data.version).toBe(1);
    const pub2 = await http().get(`/catalog/products/${p.id}`).expect(200);
    expect(pub2.body.data.nameAr).toBe('عسل قاعدة محدّث');
    expect(pub2.body.data.priceYer).toBe(21000);
    expect(pub2.body.data.variants[0].stock).toBe(8);
    const adjust = await prisma.stockMovement.findMany({
      where: { productId: p.id, type: 'adjust' },
      orderBy: { seq: 'asc' },
    });
    expect(adjust.map((m) => m.quantityDelta)).toEqual([5, 3]);

    // إيقاف إدارة يخفيه ويمنع البائع من النشر حتى الرفع
    await http()
      .post(`/admin/products/${p.id}/suspend`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'مراجعة جودة' })
      .expect(200);
    await http().get(`/catalog/products/${p.id}`).expect(404);
    const republish = await http()
      .post(`/seller/products/${p.id}/publish`)
      .set(bearer(sellerToken))
      .expect(409);
    expect(republish.body.code).toBe('PRODUCT_SUSPENDED_BY_ADMIN');

    await http()
      .post(`/admin/products/${p.id}/unsuspend`)
      .set(bearer(adminToken))
      .expect(200);
    await http().get(`/catalog/products/${p.id}`).expect(404); // مسودة
    await http()
      .post(`/seller/products/${p.id}/publish`)
      .set(bearer(sellerToken))
      .expect(200);
    await http().get(`/catalog/products/${p.id}`).expect(200);

    const audit2 = await http()
      .get(`/seller/products/${p.id}/audit`)
      .set(bearer(sellerToken))
      .expect(200);
    expect(audit2.body.data.map((a: { action: string }) => a.action)).toEqual([
      'created',
      'published',
      'updated',
      'suspended',
      'unsuspended',
      'published',
    ]);

    // حذف منطقي يحرّر SKU لإعادة الاستخدام
    await http()
      .delete(`/seller/products/${p.id}`)
      .set(bearer(sellerToken))
      .expect(200);
    await http().get(`/catalog/products/${p.id}`).expect(404);
    const recreated = await createViaApi(`DB3-${RUN}-MAIN`);
    expect(recreated.id).not.toBe(p.id);
    await http().get(`/catalog/products/${recreated.id}`).expect(200);
  });

  it('seller isolation and role guards hold on DB-backed writes', async () => {
    const p = await createViaApi(`DB3-${RUN}-ISO`);
    await http()
      .get(`/seller/products/${p.id}`)
      .set(bearer(seller2Token))
      .expect(404);
    await http()
      .patch(`/seller/products/${p.id}`)
      .set(bearer(seller2Token))
      .send({ priceYer: 1 })
      .expect(404);
    await http()
      .delete(`/seller/products/${p.id}`)
      .set(bearer(seller2Token))
      .expect(404);
    await http()
      .post('/seller/products')
      .set(bearer(customerToken))
      .send(productBody(`DB3-${RUN}-CUST`))
      .expect(403);
    const adminList = await http()
      .get(`/admin/products?q=DB3-${RUN}-ISO`)
      .set(bearer(adminToken))
      .expect(200);
    expect(adminList.body.data.some((x: { id: string }) => x.id === p.id)).toBe(true);
  });

  it('concurrent create with same SKU (case-insensitive): one wins, one 409', async () => {
    const sku = `DB3-${RUN}-RACE`;
    const [a, b] = await Promise.all([
      http().post('/seller/products').set(bearer(sellerToken)).send(productBody(sku)),
      http()
        .post('/seller/products')
        .set(bearer(sellerToken))
        .send(productBody(sku.toLowerCase())),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('DUPLICATE_PRODUCT_SKU');
    const winner = a.status === 201 ? a : b;
    createdIds.push(winner.body.data.id);
    const rows = await prisma.product.count({
      where: { sellerId: 'seller-alnoor-demo', sku: { equals: sku, mode: 'insensitive' } },
    });
    expect(rows).toBe(1);
  });

  it('concurrent create with same variant SKU: one wins, one 409', async () => {
    const variantSku = `DB3-${RUN}-VSHARED`;
    const mk = (sku: string) =>
      productBody(sku, {
        variants: [
          {
            sku: variantSku,
            nameAr: 'برطمان',
            priceDeltaYer: 0,
            stock: 2,
          },
        ],
      });
    const [a, b] = await Promise.all([
      http().post('/seller/products').set(bearer(sellerToken)).send(mk(`DB3-${RUN}-VA`)),
      http().post('/seller/products').set(bearer(sellerToken)).send(mk(`DB3-${RUN}-VB`)),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('DUPLICATE_VARIANT_SKU');
    const winner = a.status === 201 ? a : b;
    createdIds.push(winner.body.data.id);
  });

  it('concurrent stale saves: one wins, other gets PRODUCT_CHANGED', async () => {
    const p = await createViaApi(`DB3-${RUN}-VER`);
    const current = await repository.findProductById(p.id);
    expect(current).not.toBeNull();
    const results = await Promise.allSettled([
      repository.saveProduct({ ...current!, nameAr: 'اسم أول' }),
      repository.saveProduct({ ...current!, nameAr: 'اسم ثانٍ' }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    const reason = (failed[0] as PromiseRejectedResult).reason;
    expect(reason.getResponse().code).toBe('PRODUCT_CHANGED');
    const after = await repository.findProductById(p.id);
    expect(after!.version).toBe((current!.version ?? 0) + 1);
  });

  it('concurrent publish vs admin suspend never 500s and stays consistent', async () => {
    const p = await createViaApi(`DB3-${RUN}-PUB`, { status: 'draft' });
    const [publish, suspend] = await Promise.all([
      http().post(`/seller/products/${p.id}/publish`).set(bearer(sellerToken)),
      http()
        .post(`/admin/products/${p.id}/suspend`)
        .set(bearer(adminToken))
        .send({ reasonAr: 'فحص' }),
    ]);
    expect([publish.status, suspend.status]).not.toContain(500);
    expect([publish.status, suspend.status].some((s) => s === 200)).toBe(true);
    const row = await prisma.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(['published', 'suspended']).toContain(row.status);
    if (row.status === 'suspended') expect(row.suspendedBy).toBe('admin');
    const pub = await http().get(`/catalog/products/${p.id}`);
    expect(pub.status).toBe(row.status === 'published' ? 200 : 404);
  });

  it('stock reserve concurrency: no oversell, idempotent reserve/release by reference', async () => {
    const p = await createViaApi(`DB3-${RUN}-STOCK`);
    const variantId = p.variants[0].id; // مخزون 5

    const attempts = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        repository.reserveStock(p.id, variantId, 1, {
          type: 'db3-test-order',
          id: `${RUN}-${i}`,
        }),
      ),
    );
    expect(attempts.filter((r) => r.status === 'ok')).toHaveLength(5);
    expect(attempts.filter((r) => r.status === 'insufficient_stock')).toHaveLength(5);
    let row = await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId },
    });
    expect(row.stock).toBe(0);
    expect(
      await prisma.stockMovement.count({
        where: { productId: p.id, type: 'reserve' },
      }),
    ).toBe(5);

    // نفس مرجع الحجز مرتين بالتوازي بعد تحرير واحد: حجز واحد فقط
    const winnerRef = { type: 'db3-test-order', id: `${RUN}-0` };
    // المرجع 0 قد يكون خاسراً؛ اختر مرجعاً ناجحاً فعلياً من الدفتر
    const aReserve = await prisma.stockMovement.findFirstOrThrow({
      where: { productId: p.id, type: 'reserve' },
      orderBy: { seq: 'asc' },
    });
    const ref = { type: aReserve.referenceType, id: aReserve.referenceId };
    void winnerRef;

    const releases = await Promise.all([
      repository.releaseStock(p.id, variantId, 1, ref),
      repository.releaseStock(p.id, variantId, 1, ref),
    ]);
    expect(releases.every((r) => r.status === 'ok')).toBe(true);
    expect(
      releases.filter((r) => r.status === 'ok' && r.alreadyApplied),
    ).toHaveLength(1);
    row = await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } });
    expect(row.stock).toBe(1);
    expect(
      await prisma.stockMovement.count({
        where: { productId: p.id, type: 'release' },
      }),
    ).toBe(1);

    // إعادة حجز بنفس المرجع المحرَّر: بلا أثر ثانٍ (الحجز الأصلي مسجل)
    const reReserve = await repository.reserveStock(p.id, variantId, 1, ref);
    expect(reReserve.status).toBe('ok');
    if (reReserve.status === 'ok') expect(reReserve.alreadyApplied).toBe(true);
    row = await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } });
    expect(row.stock).toBe(1);

    // مرجع مجهول للتحرير وكمية مختلفة تعارضان
    expect(
      (
        await repository.releaseStock(p.id, variantId, 1, {
          type: 'db3-test-order',
          id: `${RUN}-unknown`,
        })
      ).status,
    ).toBe('reference_conflict');
    expect(
      (await repository.reserveStock(p.id, variantId, 2, ref)).status,
    ).toBe('reference_conflict');
  });

  it('reserve rejects draft/suspended products and inactive variants', async () => {
    const draft = await createViaApi(`DB3-${RUN}-DRAFT`, { status: 'draft' });
    expect(
      (await repository.reserveStock(draft.id, draft.variants[0].id, 1)).status,
    ).toBe('product_not_found');

    const p = await createViaApi(`DB3-${RUN}-SUSP`);
    await http()
      .post(`/seller/products/${p.id}/suspend`)
      .set(bearer(sellerToken))
      .expect(200);
    expect(
      (await repository.reserveStock(p.id, p.variants[0].id, 1)).status,
    ).toBe('product_not_found');
  });

  it('DB constraints reject duplicate variant SKU, bad movement sign, bad audit action', async () => {
    const p = await createViaApi(`DB3-${RUN}-CONS`);
    await expect(
      prisma.productVariant.create({
        data: {
          id: `var-db3-cons-${RUN}`,
          productId: p.id,
          sellerId: 'seller-alnoor-demo',
          sku: p.variants[0].sku.toLowerCase(),
          nameAr: 'مكرر',
          nameEn: 'Duplicate',
          priceDeltaYer: 0,
          stock: 1,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.stockMovement.create({
        data: {
          id: `smov-db3-bad-${RUN}`,
          productId: p.id,
          variantId: p.variants[0].id,
          sellerId: 'seller-alnoor-demo',
          type: 'reserve',
          quantityDelta: 1, // إشارة خاطئة للحجز
          stockAfter: 6,
          referenceType: 'db3-test',
          referenceId: `${RUN}-bad-sign`,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.productAuditLog.create({
        data: {
          id: `paudit-db3-bad-${RUN}`,
          productId: p.id,
          sellerId: 'seller-alnoor-demo',
          action: 'exploded',
          actorUserId: 'user-demo-seller',
          actorRole: 'seller',
        },
      }),
    ).rejects.toThrow();
  });
});
