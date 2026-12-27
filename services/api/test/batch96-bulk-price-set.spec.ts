import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 96: تعيين أسعار منتجات البائع جماعياً بقيمة
 * مطلقة — عزل وكل-أو-لا-شيء وتخطي مؤرشف/مطابق
 * وتدقيق وتنبيه مفضلة/قوائم وعدم تكرار وتزامن وحقن
 * فشل rollback — على PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Bulk price set (batch 96)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  let seq = 0;
  async function createProduct(
    priceYer = 10000, role = 'seller', priceDeltaYer = 0,
  ) {
    seq++;
    const sku = `B96-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج سعر مطلق ${seq}`,
        nameEn: `Absolute Price Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer, stock: 50, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const setPrices = (body: object, role = 'seller') =>
    http().post('/seller/products/bulk-price-set')
      .set(as(role)).send(body);
  const audits = () => prisma.productAuditLog.count({
    where: { action: 'bulk_price_set' },
  });
  const priceOf = async (id: string) => (await prisma.product
    .findUniqueOrThrow({ where: { id } })).priceYer;

  it('sets absolute prices with audit, alerts, resend safe', async () => {
    const p1 = await createProduct(10000);
    const p2 = await createProduct(20000);
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: p1.id }).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمة سعر مطلق' }).expect(201))
      .body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: p1.id, variantId: p1.variants[0].id, quantity: 1,
      }).expect(201);
    const body = {
      items: [
        { productId: p1.id, priceYer: 8000 },
        { productId: p2.id, priceYer: 25000 },
      ],
      reasonAr: 'تسعير جديد تجريبي',
      idempotencyKey: 'b96-set-key-1',
    };
    const res = await setPrices(body).expect(200);
    expect(res.body.data).toMatchObject({
      action: 'price_set_absolute', doneCount: 2,
      skippedCount: 0, alreadyApplied: false,
    });
    expect(await priceOf(p1.id)).toBe(8000);
    expect(await priceOf(p2.id)).toBe(25000);
    expect(await audits()).toBe(2);
    const favNotices = await prisma.outboxEvent.findMany({
      where: { aggregateId: p1.id, eventType: 'favorite_price_changed' },
    });
    expect(favNotices).toHaveLength(1);
    expect(JSON.stringify(favNotices)).not.toContain('770000001');
    const dropNotices = await prisma.outboxEvent.findMany({
      where: { aggregateId: p1.id, eventType: 'saved_list_price_drop' },
    });
    expect(dropNotices).toHaveLength(1);

    const again = await setPrices(body).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await priceOf(p1.id)).toBe(8000);
    expect(await audits()).toBe(2);
    await setPrices({
      items: [{ productId: p1.id, priceYer: 7000 }],
      reasonAr: 'طلب مختلف بالمفتاح نفسه',
      idempotencyKey: 'b96-set-key-1',
    }).expect(409);
    expect(await priceOf(p1.id)).toBe(8000);
  });

  it('isolation, roles, strict body and bounds stop all', async () => {
    const mine = await createProduct(10000);
    const theirs = await createProduct(10000, 'seller2');
    await setPrices({
      items: [
        { productId: mine.id, priceYer: 9000 },
        { productId: theirs.id, priceYer: 9000 },
      ],
      reasonAr: 'محاولة عزل مرفوضة',
    }).expect(404);
    expect(await priceOf(mine.id)).toBe(10000);
    for (const role of ['customer', 'admin', 'driver']) {
      await setPrices({
        items: [{ productId: mine.id, priceYer: 9000 }],
        reasonAr: 'دور خاطئ مرفوض',
      }, role).expect(403);
    }
    await http().post('/seller/products/bulk-price-set')
      .send({ items: [], reasonAr: 'بلا دخول' }).expect(401);
    await setPrices({
      items: [{ productId: mine.id, priceYer: 0 }],
      reasonAr: 'سعر صفر مرفوض',
    }).expect(400);
    await setPrices({
      items: [{ productId: mine.id, priceYer: 1000000001 }],
      reasonAr: 'سعر فوق مليار',
    }).expect(400);
    await setPrices({
      items: [
        { productId: mine.id, priceYer: 9000 },
        { productId: mine.id, priceYer: 8000 },
      ],
      reasonAr: 'منتج مكرر مرفوض',
    }).expect(400);
    await setPrices({
      items: [{ productId: mine.id, priceYer: 9000, hacker: true }],
      reasonAr: 'حقل غير معروف',
    }).expect(400);
    await setPrices({
      items: [{ productId: mine.id, priceYer: 9000 }],
    }).expect(400);
    expect(await priceOf(mine.id)).toBe(10000);
    expect(await audits()).toBe(0);
  });

  it('skips archived and unchanged; non-positive variant rejects all', async () => {
    const p1 = await createProduct(10000);
    const archived = await createProduct(10000);
    await http().post(`/seller/products/${archived.id}/archive`)
      .set(as('seller')).send({ reasonAr: 'أرشفة تجريبية' }).expect(200);
    const res = await setPrices({
      items: [
        { productId: p1.id, priceYer: 10000 },
        { productId: archived.id, priceYer: 5000 },
      ],
      reasonAr: 'تخطي صريح تجريبي',
    }).expect(200);
    expect(res.body.data).toMatchObject({
      doneCount: 0, skippedCount: 2,
    });
    expect(res.body.data.items.map((i: { outcome: string }) => i.outcome))
      .toEqual(['skipped_unchanged', 'skipped_archived']);
    expect(await audits()).toBe(0);

    // متغير بفرق سالب: سعر مطلق صغير يجعل الفعّال غير موجب.
    const discounted = await createProduct(10000, 'seller', -9000);
    await setPrices({
      items: [
        { productId: p1.id, priceYer: 12000 },
        { productId: discounted.id, priceYer: 9000 },
      ],
      reasonAr: 'رفض كامل تجريبي',
    }).expect(409);
    expect(await priceOf(p1.id)).toBe(10000);
    expect(await priceOf(discounted.id)).toBe(10000);
    expect(await audits()).toBe(0);
  });

  it('concurrent same key applies once', async () => {
    const p1 = await createProduct(10000);
    const body = {
      items: [{ productId: p1.id, priceYer: 8000 }],
      reasonAr: 'تزامن سعر مطلق',
      idempotencyKey: 'b96-race-key-1',
    };
    const [a, b] = await Promise.all([setPrices(body), setPrices(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(await priceOf(p1.id)).toBe(8000);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back prices and audit', async () => {
    const p1 = await createProduct(10000);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b96_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b96 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b96_fail_trigger
      BEFORE INSERT ON product_audit_log
      FOR EACH ROW WHEN (NEW.action = 'bulk_price_set')
      EXECUTE FUNCTION b96_fail()`);
    await setPrices({
      items: [{ productId: p1.id, priceYer: 8000 }],
      reasonAr: 'حقن فشل تجريبي',
    }).expect(500);
    expect(await priceOf(p1.id)).toBe(10000);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b96_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b96_fail()');
    const res = await setPrices({
      items: [{ productId: p1.id, priceYer: 8000 }],
      reasonAr: 'نجاح بعد الفشل',
    }).expect(200);
    expect(res.body.data.doneCount).toBe(1);
    expect(await priceOf(p1.id)).toBe(8000);
    expect(await audits()).toBe(1);
  });
});
