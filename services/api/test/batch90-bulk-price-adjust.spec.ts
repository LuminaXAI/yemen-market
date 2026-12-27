import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 90: تعديل أسعار منتجات البائع جماعياً بنسبة
 * بنقاط أساس — عزل وكل-أو-لا-شيء وتقريب وتخطي
 * مؤرشف/موقوف وتدقيق وتنبيه مفضلة/قوائم وعدم تكرار
 * وتزامن وحقن فشل rollback — على PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Bulk price adjust (batch 90)', () => {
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
  async function createProduct(priceYer = 10000, role = 'seller') {
    seq++;
    const sku = `B90-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج سعر ${seq}`,
        nameEn: `Price Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 500, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const adjust = (body: object, role = 'seller') =>
    http().post('/seller/products/bulk-price-adjust')
      .set(as(role)).send(body);
  const audits = () => prisma.productAuditLog.count({
    where: { action: 'bulk_price_adjusted' },
  });
  const priceOf = async (id: string) => (await prisma.product
    .findUniqueOrThrow({ where: { id } })).priceYer;

  it('adjusts percent with rounding, audit, alerts, resend safe', async () => {
    const p1 = await createProduct(10000);
    const p2 = await createProduct(3333);
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: p1.id }).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمة سعر' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: p1.id, variantId: p1.variants[0].id, quantity: 1,
      }).expect(201);
    const res = await adjust({
      productIds: [p1.id, p2.id], percentBps: -1000,
      reasonAr: 'تخفيض موسمي تجريبي',
      idempotencyKey: 'b90-adjust-key-1',
    }).expect(200);
    expect(res.body.data).toMatchObject({
      action: 'price_adjust_percent', percentBps: -1000,
      doneCount: 2, skippedCount: 0, alreadyApplied: false,
    });
    expect(await priceOf(p1.id)).toBe(9000);
    expect(await priceOf(p2.id)).toBe(3000); // 3333*0.9=2999.7 -> 3000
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

    const again = await adjust({
      productIds: [p1.id, p2.id], percentBps: -1000,
      reasonAr: 'تخفيض موسمي تجريبي',
      idempotencyKey: 'b90-adjust-key-1',
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await priceOf(p1.id)).toBe(9000);
    expect(await audits()).toBe(2);
    await adjust({
      productIds: [p1.id], percentBps: -1000,
      reasonAr: 'طلب مختلف بالمفتاح نفسه',
      idempotencyKey: 'b90-adjust-key-1',
    }).expect(409);
  });

  it('isolation, roles and bounds; other seller product stops all', async () => {
    const mine = await createProduct(10000);
    const theirs = await createProduct(10000, 'seller2');
    await adjust({
      productIds: [mine.id, theirs.id], percentBps: 500,
      reasonAr: 'محاولة عزل مرفوضة',
    }).expect(404);
    expect(await priceOf(mine.id)).toBe(10000);
    await adjust({
      productIds: [mine.id], percentBps: 500, reasonAr: 'دور خاطئ',
    }, 'customer').expect(403);
    await adjust({
      productIds: [mine.id], percentBps: 500, reasonAr: 'دور خاطئ',
    }, 'admin').expect(403);
    await adjust({
      productIds: [mine.id], percentBps: 500, reasonAr: 'دور خاطئ',
    }, 'driver').expect(403);
    await http().post('/seller/products/bulk-price-adjust')
      .send({ productIds: [mine.id], percentBps: 500, reasonAr: 'بلا دخول' })
      .expect(401);
    await adjust({ productIds: [mine.id], percentBps: 0,
      reasonAr: 'نسبة صفر مرفوضة' }).expect(400);
    await adjust({ productIds: [mine.id], percentBps: -9001,
      reasonAr: 'نسبة خارج الحد' }).expect(400);
    await adjust({ productIds: [mine.id], percentBps: 20001,
      reasonAr: 'نسبة خارج الحد' }).expect(400);
    await adjust({ productIds: [], percentBps: 500,
      reasonAr: 'قائمة فارغة مرفوضة' }).expect(400);
    await adjust({ productIds: [mine.id], percentBps: 500 }).expect(400);
    await adjust({ productIds: [mine.id], percentBps: 500,
      reasonAr: 'سبب صحيح', hacker: true }).expect(400);
    expect(await priceOf(mine.id)).toBe(10000);
    expect(await audits()).toBe(0);
  });

  it('archived and rounding-unchanged skipped; out-of-range rejects all', async () => {
    const p1 = await createProduct(10000);
    const tiny = await createProduct(10);
    const archived = await createProduct(10000);
    await prisma.product.update({
      where: { id: archived.id }, data: { archivedAt: new Date() },
    });
    const res = await adjust({
      productIds: [p1.id, tiny.id, archived.id], percentBps: 100,
      reasonAr: 'رفع واحد بالمئة',
    }).expect(200);
    const byId = new Map<string, any>(res.body.data.items.map(
      (i: any) => [i.id, i]));
    expect(byId.get(p1.id)).toMatchObject({
      outcome: 'adjusted', newPriceYer: 10100 });
    expect(byId.get(tiny.id).outcome).toBe('skipped_unchanged_rounding');
    expect(byId.get(archived.id).outcome).toBe('skipped_archived');
    expect(await priceOf(tiny.id)).toBe(10);
    expect(await priceOf(archived.id)).toBe(10000);

    // سعر فعّال غير موجب بعد خفض كبير: رفض كامل بلا تعديل رفيقه.
    const neg = await createProduct(1000);
    await prisma.productVariant.updateMany({
      where: { productId: neg.id }, data: { priceDeltaYer: -500 },
    });
    await adjust({
      productIds: [p1.id, neg.id], percentBps: -9000,
      reasonAr: 'خفض خارج النطاق',
    }).expect(409);
    expect(await priceOf(p1.id)).toBe(10100);
    expect(await priceOf(neg.id)).toBe(1000);
  });

  it('concurrent same key applies percent once', async () => {
    const p1 = await createProduct(10000);
    const body = {
      productIds: [p1.id], percentBps: 1000,
      reasonAr: 'رفع متزامن واحد',
      idempotencyKey: 'b90-race-key-1',
    };
    const [a, b] = await Promise.all([adjust(body), adjust(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(await priceOf(p1.id)).toBe(11000);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back prices, audit and alerts', async () => {
    const p1 = await createProduct(10000);
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: p1.id }).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b90_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b90 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b90_fail_trigger
      BEFORE INSERT ON product_audit_log
      FOR EACH ROW WHEN (NEW.action = 'bulk_price_adjusted')
      EXECUTE FUNCTION b90_fail()`);
    await adjust({
      productIds: [p1.id], percentBps: -1000,
      reasonAr: 'خفض سيفشل منتصف المعاملة',
    }).expect(500);
    expect(await priceOf(p1.id)).toBe(10000);
    expect(await audits()).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: p1.id, eventType: 'favorite_price_changed' },
    })).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b90_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b90_fail()');
    await adjust({
      productIds: [p1.id], percentBps: -1000,
      reasonAr: 'خفض سيفشل منتصف المعاملة',
    }).expect(200);
    expect(await priceOf(p1.id)).toBe(9000);
    expect(await audits()).toBe(1);
  });
});
