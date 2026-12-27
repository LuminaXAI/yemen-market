import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 95: نسخ السلة كلها إلى قائمة محفوظة —
 * دمج وعدم تكرار وعزل وأدوار وجسم صارم وافتراضية
 * كسولة وغير متاح بلقطة وحدود وتزامن وحقن فشل
 * rollback والسلة لا تُمسّ — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Cart copy to saved list (batch 95)', () => {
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
  async function createProduct(priceYer = 10000) {
    seq++;
    const sku = `B95-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج نسخ سلة ${seq}`,
        nameEn: `Cart Copy Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 50, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const addCart = (p: { id: string; variants: { id: string }[] },
    quantity: number, role = 'customer') =>
    http().post('/cart/items').set(as(role)).send({
      productId: p.id, variantId: p.variants[0].id, quantity,
    });
  const copy = (body: object = {}, role = 'customer') =>
    http().post('/customer/cart/copy-to-saved-list')
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'cart_copied_to_list' },
  });
  const cartQty = async () => {
    const rows = await prisma.cartItem.findMany({
      orderBy: { seq: 'asc' },
      select: { productId: true, quantity: true },
    });
    return rows;
  };

  it('copies exact lines with merge, cart untouched, replay safe', async () => {
    const p1 = await createProduct(10000);
    const p2 = await createProduct(20000);
    await addCart(p1, 2).expect(201);
    await addCart(p2, 3).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'هدف النسخ' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: p1.id, variantId: p1.variants[0].id, quantity: 4,
      }).expect(201);

    const res = await copy({
      targetListId: list.id, idempotencyKey: 'b95-copy-key-1',
    }).expect(200);
    expect(res.body.data).toMatchObject({
      targetListId: list.id, cartLineCount: 2,
      addedLines: 1, mergedLines: 1, skippedLines: 0,
      alreadyApplied: false,
    });
    expect(res.body.data.items).toEqual([
      expect.objectContaining({
        productId: p1.id, outcome: 'merged', quantity: 2,
        quantityAfter: 6, available: true,
      }),
      expect.objectContaining({
        productId: p2.id, outcome: 'added', quantity: 3,
        quantityAfter: 3, available: true,
      }),
    ]);
    // السلة باقية كما هي تماماً.
    expect(await cartQty()).toEqual([
      { productId: p1.id, quantity: 2 },
      { productId: p2.id, quantity: 3 },
    ]);
    expect(await audits()).toBe(1);

    const replay = await copy({
      targetListId: list.id, idempotencyKey: 'b95-copy-key-1',
    }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(replay.body.data.items).toEqual(res.body.data.items);
    const line = await prisma.customerSavedListItem.findFirstOrThrow({
      where: { listId: list.id, productId: p1.id },
    });
    expect(line.quantity).toBe(6);
    expect(await audits()).toBe(1);

    // مفتاح نفسه لهدف مختلف 409.
    const other = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'هدف آخر' }).expect(201)).body.data;
    await copy({
      targetListId: other.id, idempotencyKey: 'b95-copy-key-1',
    }).expect(409);
  });

  it('default list lazy, unavailable copied with cart snapshot, empty cart', async () => {
    const p1 = await createProduct(15000);
    await addCart(p1, 2).expect(201);
    await http().post(`/seller/products/${p1.id}/unpublish`)
      .set(as('seller')).expect(200);
    const res = await copy({}).expect(200);
    expect(res.body.data).toMatchObject({
      isDefault: true, cartLineCount: 1, addedLines: 1,
    });
    expect(res.body.data.items[0]).toMatchObject({
      outcome: 'added', available: false, quantityAfter: 2,
    });
    const line = await prisma.customerSavedListItem.findFirstOrThrow({
      where: { listId: res.body.data.targetListId },
    });
    expect(line.unitPriceAtAddYer).toBe(15000);
    expect(await cartQty()).toHaveLength(1);

    // سلة فارغة لعميل آخر: نتيجة صفر صريحة.
    const empty = await copy({}, 'customer2').expect(200);
    expect(empty.body.data).toMatchObject({
      cartLineCount: 0, addedLines: 0, mergedLines: 0,
      skippedLines: 0, items: [],
    });
  });

  it('isolation, roles and strict body', async () => {
    const p1 = await createProduct();
    await addCart(p1, 1).expect(201);
    const mine = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمتي' }).expect(201)).body.data;
    await copy({ targetListId: mine.id }, 'customer2').expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await copy({ targetListId: mine.id }, role).expect(403);
    }
    await http().post('/customer/cart/copy-to-saved-list')
      .send({}).expect(401);
    await copy({ targetListId: mine.id, hacker: true }).expect(400);
    await copy({ idempotencyKey: 'x' }).expect(400);
    await copy({ targetListId: 42 }).expect(400);
    expect(await prisma.customerSavedListItem.count()).toBe(0);
    expect(await audits()).toBe(0);
  });

  it('quantity and line limits skip explicitly; concurrent same key once', async () => {
    const p1 = await createProduct();
    const p2 = await createProduct();
    await addCart(p1, 1).expect(201);
    await addCart(p2, 1).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'ممتلئة' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: p1.id, variantId: p1.variants[0].id, quantity: 99,
      }).expect(201);
    // املأ القائمة إلى 100 سطر بمتغيرات مباشرة.
    const customer = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES.customer } },
    });
    const sellerId = (await prisma.product.findUniqueOrThrow({
      where: { id: p1.id }, select: { sellerId: true },
    })).sellerId;
    for (let i = 0; i < 99; i++) {
      const vid = `b95-var-${i}-${randomUUID().slice(0, 8)}`;
      await prisma.productVariant.create({
        data: {
          id: vid, productId: p1.id, sellerId,
          sku: `B95-FILL-${i}`, nameAr: 'حشو', nameEn: 'Fill',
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
    expect(await cartQty()).toHaveLength(2);

    // تزامن بمفتاح واحد إلى قائمة جديدة: أثر واحد.
    const fresh = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'تزامن' }).expect(201)).body.data;
    const [a, b] = await Promise.all([
      copy({ targetListId: fresh.id, idempotencyKey: 'b95-race-key-1' }),
      copy({ targetListId: fresh.id, idempotencyKey: 'b95-race-key-1' }),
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
    await addCart(p1, 2).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'فشل' }).expect(201)).body.data;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b95_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b95 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b95_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW WHEN (NEW.action = 'cart_copied_to_list')
      EXECUTE FUNCTION b95_fail()`);
    await copy({ targetListId: list.id }).expect(500);
    expect(await prisma.customerSavedListItem.count({
      where: { listId: list.id },
    })).toBe(0);
    expect(await audits()).toBe(0);
    expect(await cartQty()).toHaveLength(1);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b95_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b95_fail()');
    const res = await copy({ targetListId: list.id }).expect(200);
    expect(res.body.data.addedLines).toBe(1);
    expect(await audits()).toBe(1);
  });
});
