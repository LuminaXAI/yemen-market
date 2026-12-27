import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 108: إضافة شاهدته مؤخراً كله إلى السلة —
 * أرخص متغير ودمج وعدم تكرار وعزل وأدوار وجسم
 * صارم وتخطي غير متاح/نافد وحدود سلة وتزامن
 * وحقن فشل rollback والمشاهدات لا تُمسّ —
 * PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Recently viewed add to cart (batch 108)', () => {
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
  async function createProduct(priceYer = 10000, twoVariants = false, stock = 50) {
    seq++;
    const sku = `B108-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const variants = [{
      sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
      priceDeltaYer: 0, stock, attributes: {},
    }];
    if (twoVariants) {
      variants.push({
        sku: `${sku}-V2`, nameAr: 'عبوة صغيرة', nameEn: 'Small pack',
        priceDeltaYer: -3000, stock, attributes: {},
      });
    }
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مشاهدة ${seq}`,
        nameEn: `Favorite Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants, tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const addFavorite = (productId: string, role = 'customer') =>
    http().post('/customer/recently-viewed').set(as(role)).send({ productId });
  const addAll = (body: object = {}, role = 'customer') =>
    http().post('/customer/recently-viewed/add-to-cart')
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'recently_viewed_added_to_cart' },
  });
  const viewedIds = async (role = 'customer') => {
    const user = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
    });
    return (await prisma.customerRecentlyViewed.findMany({
      where: { customerId: user.id },
      orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
      select: { productId: true },
    })).map((r) => r.productId);
  };

  it('adds cheapest variant with merge, recently viewed untouched, replay safe', async () => {
    const p1 = await createProduct(10000, true);
    const p2 = await createProduct(20000);
    await addFavorite(p1.id).expect(200);
    await addFavorite(p2.id).expect(200);
    const cheapest = p1.variants.find(
      (v: { priceDeltaYer: number }) => v.priceDeltaYer === -3000);
    await http().post('/cart/items').set(as('customer')).send({
      productId: p1.id, variantId: cheapest.id, quantity: 4,
    }).expect(201);

    const res = await addAll({ idempotencyKey: 'b108-add-key-1' }).expect(200);
    expect(res.body.data).toMatchObject({
      recentlyViewedCount: 2, addedLines: 1, mergedLines: 1,
      skippedLines: 0, alreadyApplied: false,
    });
    expect(res.body.data.items).toEqual([
      expect.objectContaining({
        productId: p2.id, outcome: 'added', quantityAfter: 1,
        unitPriceYer: 20000,
      }),
      expect.objectContaining({
        productId: p1.id, variantId: cheapest.id,
        outcome: 'merged', quantityAfter: 5, unitPriceYer: 7000,
      }),
    ]);
    const line = await prisma.cartItem.findFirstOrThrow({
      where: { productId: p2.id },
    });
    expect(line.unitPriceAtAddYer).toBe(20000);
    expect(await viewedIds()).toEqual([p2.id, p1.id]);
    expect(await audits()).toBe(1);

    const replay = await addAll({ idempotencyKey: 'b108-add-key-1' })
      .expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(replay.body.data.items).toEqual(res.body.data.items);
    const merged = await prisma.cartItem.findFirstOrThrow({
      where: { productId: p1.id },
    });
    expect(merged.quantity).toBe(5);
    expect(await audits()).toBe(1);
    // مفتاح مستخدم لعملية قائمة مختلفة يتعارض.
    await http().post('/customer/compare/add-to-cart')
      .set(as('customer'))
      .send({ idempotencyKey: 'b108-add-key-1' }).expect(409);
  });

  it('unavailable and out-of-stock skipped explicitly; empty recently viewed', async () => {
    const p1 = await createProduct(15000);
    const p2 = await createProduct(12000);
    await prisma.productVariant.updateMany({
      where: { productId: p2.id }, data: { stock: 0 },
    });
    const p3 = await createProduct(9000);
    await addFavorite(p1.id).expect(200);
    await addFavorite(p2.id).expect(200);
    await addFavorite(p3.id).expect(200);
    await http().post(`/seller/products/${p1.id}/unpublish`)
      .set(as('seller')).expect(200);
    const res = await addAll({}).expect(200);
    expect(res.body.data).toMatchObject({
      recentlyViewedCount: 3, addedLines: 1, skippedLines: 2,
    });
    expect(res.body.data.items[0]).toMatchObject({
      productId: p3.id, outcome: 'added',
    });
    expect(res.body.data.items[1]).toMatchObject({
      productId: p2.id, outcome: 'skipped_out_of_stock',
    });
    expect(res.body.data.items[2]).toMatchObject({
      productId: p1.id, variantId: null,
      outcome: 'skipped_unavailable', unitPriceYer: null,
    });
    expect(JSON.stringify(res.body.data.items[2])).not.toContain('15000');
    expect(await viewedIds()).toEqual([p3.id, p2.id, p1.id]);

    const empty = await addAll({}, 'customer2').expect(200);
    expect(empty.body.data).toMatchObject({
      recentlyViewedCount: 0, addedLines: 0, mergedLines: 0,
      skippedLines: 0, items: [],
    });
  });

  it('isolation, roles and strict body', async () => {
    const p1 = await createProduct();
    await addFavorite(p1.id).expect(200);
    const other = await addAll({}, 'customer2').expect(200);
    expect(other.body.data.recentlyViewedCount).toBe(0);
    expect(await prisma.cartItem.count()).toBe(0);
    for (const role of ['seller', 'admin', 'driver']) {
      await addAll({}, role).expect(403);
    }
    await http().post('/customer/recently-viewed/add-to-cart')
      .send({}).expect(401);
    await addAll({ hacker: true }).expect(400);
    await addAll({ idempotencyKey: 'x' }).expect(400);
    expect(await prisma.cartItem.count()).toBe(0);
    expect(await audits()).toBe(1);
    expect(await viewedIds()).toEqual([p1.id]);
  });

  it('cart quantity limit skips explicitly; concurrent same key once', async () => {
    const p1 = await createProduct();
    const p2 = await createProduct();
    await addFavorite(p1.id).expect(200);
    await addFavorite(p2.id).expect(200);
    const customer = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES.customer } },
    });
    const sellerId = (await prisma.product.findUniqueOrThrow({
      where: { id: p1.id }, select: { sellerId: true },
    })).sellerId;
    await prisma.cart.upsert({
      where: { customerId: customer.id },
      create: { customerId: customer.id }, update: {},
    });
    await prisma.cartItem.create({
      data: {
        customerId: customer.id, productId: p1.id,
        variantId: p1.variants[0].id, sellerId,
        quantity: 20, unitPriceAtAddYer: 10000,
      },
    });
    const res = await addAll({}).expect(200);
    expect(res.body.data.items).toEqual([
      expect.objectContaining({ outcome: 'added', quantityAfter: 1 }),
      expect.objectContaining({
        outcome: 'skipped_cart_quantity_limit', quantityAfter: 20,
      }),
    ]);
    expect(await viewedIds()).toHaveLength(2);

    await prisma.cartItem.deleteMany({ where: { customerId: customer.id } });
    const [a, b] = await Promise.all([
      addAll({ idempotencyKey: 'b108-race-key-1' }),
      addAll({ idempotencyKey: 'b108-race-key-1' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    const lines = await prisma.cartItem.findMany({
      where: { customerId: customer.id }, orderBy: { seq: 'asc' },
    });
    expect(lines.map((l) => l.quantity)).toEqual([1, 1]);
  });

  it('mid-transaction failure rolls back cart and audit', async () => {
    const p1 = await createProduct();
    await addFavorite(p1.id).expect(200);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b108_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b108 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b108_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW WHEN (NEW.action = 'recently_viewed_added_to_cart')
      EXECUTE FUNCTION b108_fail()`);
    await addAll({}).expect(500);
    expect(await prisma.cartItem.count()).toBe(0);
    expect(await audits()).toBe(0);
    expect(await viewedIds()).toEqual([p1.id]);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b108_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b108_fail()');
    const res = await addAll({}).expect(200);
    expect(res.body.data.addedLines).toBe(1);
    expect(await audits()).toBe(1);
  });
});
