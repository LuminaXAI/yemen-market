import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 91: تعديل مخزون متغيرات البائع جماعياً بدلتا —
 * عزل وكل-أو-لا-شيء وحدود سالب/مليون وحركات وتدقيق
 * وتنبيه عودة مخزون مفضلة وعدم تكرار وتزامن وحقن
 * فشل rollback — على PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Bulk stock adjust (batch 91)', () => {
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
  async function createProduct(stock = 10, role = 'seller') {
    seq++;
    const sku = `B91-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مخزون ${seq}`,
        nameEn: `Stock Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer: 10000, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const adjust = (body: object, role = 'seller') =>
    http().post('/seller/inventory/bulk-adjust')
      .set(as(role)).send(body);
  const audits = () => prisma.productAuditLog.count({
    where: { action: 'bulk_stock_adjusted' },
  });
  const movements = () => prisma.stockMovement.count({
    where: { referenceType: 'bulk_stock_adjust' },
  });
  const stockOf = async (variantId: string) => (await prisma.productVariant
    .findUniqueOrThrow({ where: { id: variantId } })).stock;

  it('adjusts deltas with movements, audit, back-in-stock alert, resend safe', async () => {
    const empty = await createProduct(1);
    await prisma.productVariant.update({
      where: { id: empty.variants[0].id }, data: { stock: 0 },
    });
    const other = await createProduct(10);
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: empty.id }).expect(201);
    const body = {
      items: [
        { variantId: empty.variants[0].id, delta: 5 },
        { variantId: other.variants[0].id, delta: -3 },
      ],
      reasonAr: 'جرد أسبوعي تجريبي',
      idempotencyKey: 'b91-adjust-key-1',
    };
    const res = await adjust(body).expect(200);
    expect(res.body.data).toMatchObject({
      action: 'stock_adjust_bulk', doneCount: 2,
      skippedCount: 0, alreadyApplied: false,
    });
    expect(await stockOf(empty.variants[0].id)).toBe(5);
    expect(await stockOf(other.variants[0].id)).toBe(7);
    expect(await audits()).toBe(2);
    expect(await movements()).toBe(2);
    const notices = await prisma.outboxEvent.findMany({
      where: { aggregateId: empty.id, eventType: 'favorite_back_in_stock' },
    });
    expect(notices).toHaveLength(1);
    expect(JSON.stringify(notices)).not.toContain('770000001');

    const again = await adjust(body).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await stockOf(empty.variants[0].id)).toBe(5);
    expect(await audits()).toBe(2);
    expect(await movements()).toBe(2);
    await adjust({
      items: [{ variantId: empty.variants[0].id, delta: 5 }],
      reasonAr: 'طلب مختلف بالمفتاح نفسه',
      idempotencyKey: 'b91-adjust-key-1',
    }).expect(409);
  });

  it('isolation, roles and bounds; other seller variant stops all', async () => {
    const mine = await createProduct(10);
    const theirs = await createProduct(10, 'seller2');
    await adjust({
      items: [
        { variantId: mine.variants[0].id, delta: 1 },
        { variantId: theirs.variants[0].id, delta: 1 },
      ],
      reasonAr: 'محاولة عزل مرفوضة',
    }).expect(404);
    expect(await stockOf(mine.variants[0].id)).toBe(10);
    for (const role of ['customer', 'admin', 'driver']) {
      await adjust({
        items: [{ variantId: mine.variants[0].id, delta: 1 }],
        reasonAr: 'دور خاطئ مرفوض',
      }, role).expect(403);
    }
    await http().post('/seller/inventory/bulk-adjust')
      .send({
        items: [{ variantId: mine.variants[0].id, delta: 1 }],
        reasonAr: 'بلا دخول مرفوض',
      }).expect(401);
    await adjust({ items: [], reasonAr: 'قائمة فارغة مرفوضة' }).expect(400);
    await adjust({
      items: [{ variantId: mine.variants[0].id, delta: 0 }],
      reasonAr: 'دلتا صفر مرفوضة',
    }).expect(400);
    await adjust({
      items: [{ variantId: mine.variants[0].id, delta: 1000001 }],
      reasonAr: 'دلتا خارج الحد',
    }).expect(400);
    await adjust({
      items: [
        { variantId: mine.variants[0].id, delta: 1 },
        { variantId: mine.variants[0].id, delta: 2 },
      ],
      reasonAr: 'متغير مكرر مرفوض',
    }).expect(400);
    await adjust({
      items: [{ variantId: mine.variants[0].id, delta: 1 }],
    }).expect(400);
    await adjust({
      items: [{ variantId: mine.variants[0].id, delta: 1 }],
      reasonAr: 'سبب صحيح تماماً', hacker: true,
    }).expect(400);
    await adjust({
      items: [{ variantId: mine.variants[0].id, delta: 1, extra: 1 }],
      reasonAr: 'حقل عنصر زائد',
    }).expect(400);
    expect(await stockOf(mine.variants[0].id)).toBe(10);
    expect(await audits()).toBe(0);
  });

  it('negative or over-cap result rejects whole operation', async () => {
    const p1 = await createProduct(10);
    const p2 = await createProduct(2);
    await adjust({
      items: [
        { variantId: p1.variants[0].id, delta: 5 },
        { variantId: p2.variants[0].id, delta: -3 },
      ],
      reasonAr: 'سالب يرفض الكل',
    }).expect(409);
    expect(await stockOf(p1.variants[0].id)).toBe(10);
    expect(await stockOf(p2.variants[0].id)).toBe(2);
    await prisma.productVariant.update({
      where: { id: p2.variants[0].id }, data: { stock: 999999 },
    });
    await adjust({
      items: [
        { variantId: p1.variants[0].id, delta: 5 },
        { variantId: p2.variants[0].id, delta: 2 },
      ],
      reasonAr: 'تجاوز مليون يرفض الكل',
    }).expect(409);
    expect(await stockOf(p1.variants[0].id)).toBe(10);
    expect(await audits()).toBe(0);
    expect(await movements()).toBe(0);
  });

  it('concurrent same key once; concurrent decrements cannot go negative', async () => {
    const p1 = await createProduct(10);
    const body = {
      items: [{ variantId: p1.variants[0].id, delta: 4 }],
      reasonAr: 'رفع متزامن واحد',
      idempotencyKey: 'b91-race-key-1',
    };
    const [a, b] = await Promise.all([adjust(body), adjust(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(await stockOf(p1.variants[0].id)).toBe(14);
    expect(await audits()).toBe(1);

    const scarce = await createProduct(5);
    const dec = (key: string) => adjust({
      items: [{ variantId: scarce.variants[0].id, delta: -3 }],
      reasonAr: 'إنقاص متزامن متنافس',
      idempotencyKey: key,
    });
    const [c, d] = await Promise.all([dec('b91-race-dec-1'), dec('b91-race-dec-2')]);
    expect([c.status, d.status].sort()).toEqual([200, 409]);
    expect(await stockOf(scarce.variants[0].id)).toBe(2);
  });

  it('mid-transaction failure rolls back stock, movements, audit, alerts', async () => {
    const empty = await createProduct(1);
    await prisma.productVariant.update({
      where: { id: empty.variants[0].id }, data: { stock: 0 },
    });
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: empty.id }).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b91_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b91 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b91_fail_trigger
      BEFORE INSERT ON product_audit_log
      FOR EACH ROW WHEN (NEW.action = 'bulk_stock_adjusted')
      EXECUTE FUNCTION b91_fail()`);
    const body = {
      items: [{ variantId: empty.variants[0].id, delta: 5 }],
      reasonAr: 'رفع سيفشل منتصف المعاملة',
    };
    await adjust(body).expect(500);
    expect(await stockOf(empty.variants[0].id)).toBe(0);
    expect(await audits()).toBe(0);
    expect(await movements()).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: empty.id, eventType: 'favorite_back_in_stock' },
    })).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b91_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b91_fail()');
    await adjust(body).expect(200);
    expect(await stockOf(empty.variants[0].id)).toBe(5);
    expect(await audits()).toBe(1);
  });
});
