import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 98: نسخ المقارنة كلها إلى قائمة محفوظة —
 * أرخص متغير ودمج وعدم تكرار وعزل وأدوار وجسم
 * صارم وافتراضية كسولة وتخطي غير متاح وحدود
 * وتزامن وحقن فشل rollback والمقارنة لا تُمسّ —
 * PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Compare copy to saved list (batch 98)', () => {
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
  async function createProduct(priceYer = 10000, twoVariants = false) {
    seq++;
    const sku = `B98-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const variants = [{
      sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
      priceDeltaYer: 0, stock: 50, attributes: {},
    }];
    if (twoVariants) {
      variants.push({
        sku: `${sku}-V2`, nameAr: 'عبوة صغيرة', nameEn: 'Small pack',
        priceDeltaYer: -3000, stock: 50, attributes: {},
      });
    }
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مقارنة ${seq}`,
        nameEn: `Compare Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants, tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const addCompare = (productId: string, role = 'customer') =>
    http().post('/customer/compare').set(as(role)).send({ productId });
  const copy = (body: object = {}, role = 'customer') =>
    http().post('/customer/compare/copy-to-saved-list')
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'compare_copied_to_list' },
  });
  const compareIds = async () => (await prisma.customerComparisonItem
    .findMany({ orderBy: { seq: 'asc' }, select: { productId: true } }))
    .map((r) => r.productId);

  it('copies cheapest variant with merge, compare untouched, replay safe', async () => {
    const p1 = await createProduct(10000, true);
    const p2 = await createProduct(20000);
    await addCompare(p1.id).expect(201);
    await addCompare(p2.id).expect(201);
    const cheapest = p1.variants.find(
      (v: { priceDeltaYer: number }) => v.priceDeltaYer === -3000);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'هدف المقارنة' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: p1.id, variantId: cheapest.id, quantity: 4,
      }).expect(201);

    const res = await copy({
      targetListId: list.id, idempotencyKey: 'b98-copy-key-1',
    }).expect(200);
    expect(res.body.data).toMatchObject({
      targetListId: list.id, compareCount: 2,
      addedLines: 1, mergedLines: 1, skippedLines: 0,
      alreadyApplied: false,
    });
    expect(res.body.data.items).toEqual([
      expect.objectContaining({
        productId: p1.id, variantId: cheapest.id,
        outcome: 'merged', quantityAfter: 5,
      }),
      expect.objectContaining({
        productId: p2.id, outcome: 'added', quantityAfter: 1,
      }),
    ]);
    const line = await prisma.customerSavedListItem.findFirstOrThrow({
      where: { listId: list.id, productId: p2.id },
    });
    expect(line.unitPriceAtAddYer).toBe(20000);
    expect(await compareIds()).toEqual([p1.id, p2.id]);
    expect(await audits()).toBe(1);

    const replay = await copy({
      targetListId: list.id, idempotencyKey: 'b98-copy-key-1',
    }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(replay.body.data.items).toEqual(res.body.data.items);
    const merged = await prisma.customerSavedListItem.findFirstOrThrow({
      where: { listId: list.id, productId: p1.id },
    });
    expect(merged.quantity).toBe(5);
    expect(await audits()).toBe(1);

    const other = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'هدف آخر' }).expect(201)).body.data;
    await copy({
      targetListId: other.id, idempotencyKey: 'b98-copy-key-1',
    }).expect(409);
  });

  it('default list lazy, unavailable skipped explicitly, empty compare', async () => {
    const p1 = await createProduct(15000);
    const p2 = await createProduct(12000);
    await addCompare(p1.id).expect(201);
    await addCompare(p2.id).expect(201);
    await http().post(`/seller/products/${p1.id}/unpublish`)
      .set(as('seller')).expect(200);
    const res = await copy({}).expect(200);
    expect(res.body.data).toMatchObject({
      isDefault: true, compareCount: 2,
      addedLines: 1, skippedLines: 1,
    });
    expect(res.body.data.items[0]).toMatchObject({
      productId: p1.id, variantId: null,
      outcome: 'skipped_unavailable', quantityAfter: null,
    });
    expect(JSON.stringify(res.body.data.items[0])).not.toContain('15000');
    expect(await compareIds()).toEqual([p1.id, p2.id]);

    const empty = await copy({}, 'customer2').expect(200);
    expect(empty.body.data).toMatchObject({
      compareCount: 0, addedLines: 0, mergedLines: 0,
      skippedLines: 0, items: [],
    });
  });

  it('isolation, roles and strict body', async () => {
    const p1 = await createProduct();
    await addCompare(p1.id).expect(201);
    const mine = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمتي' }).expect(201)).body.data;
    await copy({ targetListId: mine.id }, 'customer2').expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await copy({ targetListId: mine.id }, role).expect(403);
    }
    await http().post('/customer/compare/copy-to-saved-list')
      .send({}).expect(401);
    await copy({ targetListId: mine.id, hacker: true }).expect(400);
    await copy({ idempotencyKey: 'x' }).expect(400);
    await copy({ targetListId: 42 }).expect(400);
    expect(await prisma.customerSavedListItem.count()).toBe(0);
    expect(await audits()).toBe(0);
    expect(await compareIds()).toEqual([p1.id]);
  });

  it('quantity and line limits skip explicitly; concurrent same key once', async () => {
    const p1 = await createProduct();
    const p2 = await createProduct();
    await addCompare(p1.id).expect(201);
    await addCompare(p2.id).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'ممتلئة' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: p1.id, variantId: p1.variants[0].id, quantity: 99,
      }).expect(201);
    const customer = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES.customer } },
    });
    const sellerId = (await prisma.product.findUniqueOrThrow({
      where: { id: p1.id }, select: { sellerId: true },
    })).sellerId;
    for (let i = 0; i < 99; i++) {
      const vid = `b98-var-${i}-${randomUUID().slice(0, 8)}`;
      await prisma.productVariant.create({
        data: {
          id: vid, productId: p1.id, sellerId,
          sku: `B98-FILL-${i}`, nameAr: 'حشو', nameEn: 'Fill',
          isActive: false,
        },
      });
      await prisma.customerSavedListItem.create({
        data: {
          listId: list.id, customerId: customer.id,
          productId: p1.id, variantId: vid, sellerId,
          quantity: 1, unitPriceAtAddYer: 10000,
        },
      });
    }
    const res = await copy({ targetListId: list.id }).expect(200);
    expect(res.body.data.items).toEqual([
      expect.objectContaining({ outcome: 'skipped_quantity_limit' }),
      expect.objectContaining({ outcome: 'skipped_line_limit' }),
    ]);
    expect(res.body.data.skippedLines).toBe(2);
    expect(await compareIds()).toHaveLength(2);

    const fresh = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'تزامن' }).expect(201)).body.data;
    const [a, b] = await Promise.all([
      copy({ targetListId: fresh.id, idempotencyKey: 'b98-race-key-1' }),
      copy({ targetListId: fresh.id, idempotencyKey: 'b98-race-key-1' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    const lines = await prisma.customerSavedListItem.findMany({
      where: { listId: fresh.id }, orderBy: { seq: 'asc' },
    });
    expect(lines.map((l) => l.quantity)).toEqual([1, 1]);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    const p1 = await createProduct();
    await addCompare(p1.id).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'فشل' }).expect(201)).body.data;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b98_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b98 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b98_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW WHEN (NEW.action = 'compare_copied_to_list')
      EXECUTE FUNCTION b98_fail()`);
    await copy({ targetListId: list.id }).expect(500);
    expect(await prisma.customerSavedListItem.count({
      where: { listId: list.id },
    })).toBe(0);
    expect(await audits()).toBe(0);
    expect(await compareIds()).toEqual([p1.id]);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b98_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b98_fail()');
    const res = await copy({ targetListId: list.id }).expect(200);
    expect(res.body.data.addedLines).toBe(1);
    expect(await audits()).toBe(1);
  });
});
