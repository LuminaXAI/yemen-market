import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 102: تعيين حد تنبيه متغيرات البائع جماعياً
 * — عزل وكل-أو-لا-شيء وتخطي مطابق ووراثة null
 * وحدود وتدقيق وعدم تكرار وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Bulk threshold set (batch 102)', () => {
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
    const sku = `B102-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج حد ${seq}`,
        nameEn: `Threshold Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer: 10000, status: 'published', lowStockThreshold: 3,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const set = (body: object, role = 'seller') =>
    http().post('/seller/inventory/bulk-threshold').set(as(role)).send(body);
  const audits = () => prisma.productAuditLog.count({
    where: { action: 'bulk_variant_threshold_set' },
  });
  const thresholdOf = async (variantId: string) =>
    (await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId },
    })).lowStockThreshold;

  it('sets thresholds incl inherit null, skips unchanged, resend safe', async () => {
    const p1 = await createProduct(10);
    const p2 = await createProduct(10);
    const p3 = await createProduct(10);
    await prisma.productVariant.update({
      where: { id: p2.variants[0].id }, data: { lowStockThreshold: 5 },
    });
    const body = {
      items: [
        { variantId: p1.variants[0].id, lowStockThreshold: 5 },
        { variantId: p2.variants[0].id, lowStockThreshold: 5 },
        { variantId: p3.variants[0].id, lowStockThreshold: null },
      ],
      reasonAr: 'ضبط حدود تجريبي',
      idempotencyKey: 'b102-set-key-1',
    };
    const res = await set(body).expect(200);
    expect(res.body.data).toMatchObject({
      action: 'threshold_set_bulk', doneCount: 1,
      skippedCount: 2, alreadyApplied: false,
    });
    expect(res.body.data.items.map((i: { outcome: string }) => i.outcome))
      .toEqual(['adjusted', 'skipped_unchanged', 'skipped_unchanged']);
    expect(await thresholdOf(p1.variants[0].id)).toBe(5);
    expect(await thresholdOf(p2.variants[0].id)).toBe(5);
    expect(await thresholdOf(p3.variants[0].id)).toBeNull();
    expect(await audits()).toBe(1);
    expect(await prisma.stockMovement.count({
      where: { referenceType: 'bulk_threshold_set' },
    })).toBe(0);

    const inherit = await set({
      items: [{ variantId: p1.variants[0].id, lowStockThreshold: null }],
      reasonAr: 'عودة لوراثة حد المنتج',
    }).expect(200);
    expect(inherit.body.data.items[0]).toMatchObject({
      thresholdBefore: 5, thresholdAfter: null, outcome: 'adjusted',
    });
    expect(await thresholdOf(p1.variants[0].id)).toBeNull();
    expect(await audits()).toBe(2);

    const again = await set(body).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await thresholdOf(p1.variants[0].id)).toBeNull();
    expect(await audits()).toBe(2);
    await set({
      items: [{ variantId: p1.variants[0].id, lowStockThreshold: 5 }],
      reasonAr: 'طلب مختلف بالمفتاح نفسه',
      idempotencyKey: 'b102-set-key-1',
    }).expect(409);
  });

  it('isolation, roles and bounds; other seller variant stops all', async () => {
    const mine = await createProduct(10);
    const theirs = await createProduct(10, 'seller2');
    await set({
      items: [
        { variantId: mine.variants[0].id, lowStockThreshold: 2 },
        { variantId: theirs.variants[0].id, lowStockThreshold: 2 },
      ],
      reasonAr: 'محاولة عزل مرفوضة',
    }).expect(404);
    expect(await thresholdOf(mine.variants[0].id)).toBeNull();
    for (const role of ['customer', 'admin', 'driver']) {
      await set({
        items: [{ variantId: mine.variants[0].id, lowStockThreshold: 2 }],
        reasonAr: 'دور خاطئ مرفوض',
      }, role).expect(403);
    }
    await http().post('/seller/inventory/bulk-threshold')
      .send({
        items: [{ variantId: mine.variants[0].id, lowStockThreshold: 2 }],
        reasonAr: 'بلا دخول مرفوض',
      }).expect(401);
    await set({ items: [], reasonAr: 'قائمة فارغة مرفوضة' }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, lowStockThreshold: -1 }],
      reasonAr: 'سالب مرفوض تماماً',
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, lowStockThreshold: 100001 }],
      reasonAr: 'فوق الحد مرفوض',
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, lowStockThreshold: 1.5 }],
      reasonAr: 'كسري مرفوض تماماً',
    }).expect(400);
    await set({
      items: [
        { variantId: mine.variants[0].id, lowStockThreshold: 1 },
        { variantId: mine.variants[0].id, lowStockThreshold: 2 },
      ],
      reasonAr: 'متغير مكرر مرفوض',
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, lowStockThreshold: 1 }],
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, lowStockThreshold: 1 }],
      reasonAr: 'سبب صحيح تماماً', hacker: true,
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, stock: 1 }],
      reasonAr: 'حقل عنصر زائد',
    }).expect(400);
    expect(await thresholdOf(mine.variants[0].id)).toBeNull();
    expect(await audits()).toBe(0);
  });

  it('concurrent same key once; concurrent sets serialize', async () => {
    const p1 = await createProduct(10);
    const body = {
      items: [{ variantId: p1.variants[0].id, lowStockThreshold: 4 }],
      reasonAr: 'تعيين متزامن واحد',
      idempotencyKey: 'b102-race-key-1',
    };
    const [a, b] = await Promise.all([set(body), set(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(await thresholdOf(p1.variants[0].id)).toBe(4);
    expect(await audits()).toBe(1);

    const race = (value: number, key: string) => set({
      items: [{ variantId: p1.variants[0].id, lowStockThreshold: value }],
      reasonAr: 'تعيين متنافس متزامن',
      idempotencyKey: key,
    });
    const [c, d] = await Promise.all([
      race(8, 'b102-race-set-1'), race(9, 'b102-race-set-2'),
    ]);
    expect([c.status, d.status]).toEqual([200, 200]);
    expect([8, 9]).toContain(await thresholdOf(p1.variants[0].id));
    expect(await audits()).toBe(3);
  });

  it('mid-transaction failure rolls back threshold and audit', async () => {
    const p1 = await createProduct(10);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b102_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b102 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b102_fail_trigger
      BEFORE INSERT ON product_audit_log
      FOR EACH ROW WHEN (NEW.action = 'bulk_variant_threshold_set')
      EXECUTE FUNCTION b102_fail()`);
    const body = {
      items: [{ variantId: p1.variants[0].id, lowStockThreshold: 6 }],
      reasonAr: 'تعيين سيفشل منتصف المعاملة',
    };
    await set(body).expect(500);
    expect(await thresholdOf(p1.variants[0].id)).toBeNull();
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b102_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b102_fail()');
    await set(body).expect(200);
    expect(await thresholdOf(p1.variants[0].id)).toBe(6);
    expect(await audits()).toBe(1);
  });
});
