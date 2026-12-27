import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 97: تعيين مخزون متغيرات البائع جماعياً بقيمة
 * مطلقة — عزل وكل-أو-لا-شيء وتخطي مطابق وحدود
 * وحركات وتدقيق وتنبيه عودة مخزون وعدم تكرار
 * وتزامن وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Bulk stock set (batch 97)', () => {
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
    const sku = `B97-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج تعيين ${seq}`,
        nameEn: `Stock Set Product ${seq}`,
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
  const set = (body: object, role = 'seller') =>
    http().post('/seller/inventory/bulk-set').set(as(role)).send(body);
  const audits = () => prisma.productAuditLog.count({
    where: { action: 'bulk_stock_set' },
  });
  const movements = () => prisma.stockMovement.count({
    where: { referenceType: 'bulk_stock_set' },
  });
  const stockOf = async (variantId: string) => (await prisma.productVariant
    .findUniqueOrThrow({ where: { id: variantId } })).stock;

  it('sets absolute values, skips unchanged, alerts, resend safe', async () => {
    const empty = await createProduct(1);
    await prisma.productVariant.update({
      where: { id: empty.variants[0].id }, data: { stock: 0 },
    });
    const same = await createProduct(10);
    const down = await createProduct(10);
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: empty.id }).expect(201);
    const body = {
      items: [
        { variantId: empty.variants[0].id, stock: 7 },
        { variantId: same.variants[0].id, stock: 10 },
        { variantId: down.variants[0].id, stock: 0 },
      ],
      reasonAr: 'جرد مطلق تجريبي',
      idempotencyKey: 'b97-set-key-1',
    };
    const res = await set(body).expect(200);
    expect(res.body.data).toMatchObject({
      action: 'stock_set_absolute', doneCount: 2,
      skippedCount: 1, alreadyApplied: false,
    });
    expect(res.body.data.items.map((i: { outcome: string }) => i.outcome))
      .toEqual(['adjusted', 'skipped_unchanged', 'adjusted']);
    expect(await stockOf(empty.variants[0].id)).toBe(7);
    expect(await stockOf(same.variants[0].id)).toBe(10);
    expect(await stockOf(down.variants[0].id)).toBe(0);
    expect(await audits()).toBe(2);
    expect(await movements()).toBe(2);
    const moves = await prisma.stockMovement.findMany({
      where: { referenceType: 'bulk_stock_set' },
      orderBy: { stockAfter: 'asc' },
    });
    expect(moves.map((m) => m.quantityDelta)).toEqual([-10, 7]);
    const notices = await prisma.outboxEvent.findMany({
      where: { aggregateId: empty.id, eventType: 'favorite_back_in_stock' },
    });
    expect(notices).toHaveLength(1);
    expect(JSON.stringify(notices)).not.toContain('770000001');

    const again = await set(body).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await audits()).toBe(2);
    expect(await movements()).toBe(2);
    await set({
      items: [{ variantId: empty.variants[0].id, stock: 7 }],
      reasonAr: 'طلب مختلف بالمفتاح نفسه',
      idempotencyKey: 'b97-set-key-1',
    }).expect(409);
  });

  it('isolation, roles and bounds; other seller variant stops all', async () => {
    const mine = await createProduct(10);
    const theirs = await createProduct(10, 'seller2');
    await set({
      items: [
        { variantId: mine.variants[0].id, stock: 3 },
        { variantId: theirs.variants[0].id, stock: 3 },
      ],
      reasonAr: 'محاولة عزل مرفوضة',
    }).expect(404);
    expect(await stockOf(mine.variants[0].id)).toBe(10);
    for (const role of ['customer', 'admin', 'driver']) {
      await set({
        items: [{ variantId: mine.variants[0].id, stock: 3 }],
        reasonAr: 'دور خاطئ مرفوض',
      }, role).expect(403);
    }
    await http().post('/seller/inventory/bulk-set')
      .send({
        items: [{ variantId: mine.variants[0].id, stock: 3 }],
        reasonAr: 'بلا دخول مرفوض',
      }).expect(401);
    await set({ items: [], reasonAr: 'قائمة فارغة مرفوضة' }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, stock: -1 }],
      reasonAr: 'سالب مرفوض تماماً',
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, stock: 1000001 }],
      reasonAr: 'فوق مليون مرفوض',
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, stock: 1.5 }],
      reasonAr: 'كسري مرفوض تماماً',
    }).expect(400);
    await set({
      items: [
        { variantId: mine.variants[0].id, stock: 1 },
        { variantId: mine.variants[0].id, stock: 2 },
      ],
      reasonAr: 'متغير مكرر مرفوض',
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, stock: 1 }],
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, stock: 1 }],
      reasonAr: 'سبب صحيح تماماً', hacker: true,
    }).expect(400);
    await set({
      items: [{ variantId: mine.variants[0].id, stock: 1, delta: 1 }],
      reasonAr: 'حقل عنصر زائد',
    }).expect(400);
    expect(await stockOf(mine.variants[0].id)).toBe(10);
    expect(await audits()).toBe(0);
  });

  it('concurrent same key once; concurrent sets serialize', async () => {
    const p1 = await createProduct(10);
    const body = {
      items: [{ variantId: p1.variants[0].id, stock: 4 }],
      reasonAr: 'تعيين متزامن واحد',
      idempotencyKey: 'b97-race-key-1',
    };
    const [a, b] = await Promise.all([set(body), set(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(await stockOf(p1.variants[0].id)).toBe(4);
    expect(await audits()).toBe(1);

    const race = (stock: number, key: string) => set({
      items: [{ variantId: p1.variants[0].id, stock }],
      reasonAr: 'تعيين متنافس متزامن',
      idempotencyKey: key,
    });
    const [c, d] = await Promise.all([
      race(8, 'b97-race-set-1'), race(9, 'b97-race-set-2'),
    ]);
    expect([c.status, d.status]).toEqual([200, 200]);
    expect([8, 9]).toContain(await stockOf(p1.variants[0].id));
    expect(await audits()).toBe(3);
    expect(await movements()).toBe(3);
  });

  it('mid-transaction failure rolls back stock, movements, audit, alerts', async () => {
    const empty = await createProduct(1);
    await prisma.productVariant.update({
      where: { id: empty.variants[0].id }, data: { stock: 0 },
    });
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: empty.id }).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b97_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b97 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b97_fail_trigger
      BEFORE INSERT ON product_audit_log
      FOR EACH ROW WHEN (NEW.action = 'bulk_stock_set')
      EXECUTE FUNCTION b97_fail()`);
    const body = {
      items: [{ variantId: empty.variants[0].id, stock: 5 }],
      reasonAr: 'تعيين سيفشل منتصف المعاملة',
    };
    await set(body).expect(500);
    expect(await stockOf(empty.variants[0].id)).toBe(0);
    expect(await audits()).toBe(0);
    expect(await movements()).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: empty.id, eventType: 'favorite_back_in_stock' },
    })).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b97_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b97_fail()');
    await set(body).expect(200);
    expect(await stockOf(empty.variants[0].id)).toBe(5);
    expect(await audits()).toBe(1);
  });
});
