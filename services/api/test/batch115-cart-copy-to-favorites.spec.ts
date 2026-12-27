import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 115: نسخ سلة العميل كلها إلى المفضلة —
 * اختصار متغيرات وموجود بلقطته وغير متاح وحد
 * 200 وعزل وأدوار وجسم صارم وعدم تكرار وتزامن
 * وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', driver: '770000005',
};
describe('Cart copy to favorites (batch 115)', () => {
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
  async function createProduct(priceYer = 10000, variants?: object[]) {
    seq++;
    const sku = `B115-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج سلة ${seq}`,
        nameEn: `Cart Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: variants ?? [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 5, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const userOf = (role: string) => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  const addCart = (product: any, variant: any, role = 'customer') =>
    http().post('/cart/items').set(as(role)).send({
      productId: product.id, variantId: variant.id, quantity: 2,
    });
  const copy = (body: object = {}, role = 'customer') =>
    http().post('/customer/cart/copy-to-favorites')
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'cart_copied_to_favorites' },
  });
  const favoriteRows = async (role = 'customer') => {
    const user = await userOf(role);
    return prisma.customerFavorite.findMany({
      where: { customerId: user.id }, orderBy: { seq: 'asc' },
    });
  };
  const cartRows = async (role = 'customer') => {
    const user = await userOf(role);
    return prisma.cartItem.findMany({
      where: { customerId: user.id }, orderBy: { seq: 'asc' },
    });
  };

  it('copies per product, duplicate variants collapse, resend safe', async () => {
    const p1 = await createProduct(10000, [
      { sku: `B115A-${seq}`, nameAr: 'كبيرة', nameEn: 'Large',
        priceDeltaYer: 2000, stock: 5, attributes: {} },
      { sku: `B115B-${seq}`, nameAr: 'صغيرة', nameEn: 'Small',
        priceDeltaYer: -3000, stock: 5, attributes: {} },
    ]);
    const p2 = await createProduct(5000);
    const p3 = await createProduct(7000);
    const user = await userOf('customer');
    await prisma.customerFavorite.create({
      data: {
        customerId: user.id, productId: p3.id,
        nameSnapshotAr: 'لقطة قديمة', priceSnapshotYer: 1111,
      },
    });
    await addCart(p1, p1.variants[0]).expect(201);
    await addCart(p1, p1.variants[1]).expect(201);
    await addCart(p2, p2.variants[0]).expect(201);
    await addCart(p3, p3.variants[0]).expect(201);

    const res = await copy({ idempotencyKey: 'b115-copy-key-1' })
      .expect(200);
    expect(res.body.data).toMatchObject({
      cartLineCount: 4, addedCount: 2,
      alreadyFavoriteCount: 1, skippedCount: 1,
      favoriteCountAfter: 3, alreadyApplied: false,
    });
    expect(res.body.data.items.map((i: any) => i.outcome)).toEqual([
      'added', 'duplicate_in_cart', 'added', 'already_favorite',
    ]);
    const favs = await favoriteRows();
    expect(favs).toHaveLength(3);
    expect(favs.find((f) => f.productId === p1.id))
      .toMatchObject({ priceSnapshotYer: 7000 });
    expect(favs.find((f) => f.productId === p3.id))
      .toMatchObject({
        nameSnapshotAr: 'لقطة قديمة', priceSnapshotYer: 1111,
      });
    // السلة باقية بأسطرها وكمياتها.
    const cart = await cartRows();
    expect(cart).toHaveLength(4);
    expect(cart.every((c) => c.quantity === 2)).toBe(true);
    expect(await audits()).toBe(1);

    const again = await copy({ idempotencyKey: 'b115-copy-key-1' })
      .expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await favoriteRows()).toHaveLength(3);
    expect(await audits()).toBe(1);
    // مفتاح نفسه لعملية مختلفة (نسخ قائمة) 409.
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'أخرى' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/copy-to-favorites`)
      .set(as('customer')).send({ idempotencyKey: 'b115-copy-key-1' })
      .expect(409);
    const second = await copy().expect(200);
    expect(second.body.data).toMatchObject({
      addedCount: 0, alreadyFavoriteCount: 3,
    });
  });

  it('unavailable skipped without price leak, limit 200 enforced', async () => {
    const p1 = await createProduct(9000);
    const p2 = await createProduct(8000);
    await addCart(p1, p1.variants[0]).expect(201);
    await addCart(p2, p2.variants[0]).expect(201);
    await prisma.product.update({
      where: { id: p1.id },
      data: { status: 'draft', priceYer: 424242 },
    });
    const res = await copy().expect(200);
    expect(res.body.data.items.map((i: any) => i.outcome)).toEqual([
      'skipped_unavailable', 'added',
    ]);
    expect(JSON.stringify(res.body.data.items)).not.toContain('424242');
    expect(await favoriteRows()).toHaveLength(1);

    const user = await userOf('customer');
    const seedProduct = await prisma.product.findFirstOrThrow({
      select: { categoryId: true, sellerId: true },
    });
    const dummyIds = Array.from({ length: 198 }, () => randomUUID());
    await prisma.product.createMany({
      data: dummyIds.map((id, i) => ({
        id, sku: `B115-DUMMY-${i}`,
        categoryId: seedProduct.categoryId,
        sellerId: seedProduct.sellerId,
        nameAr: 'منتج تجريبي للحد', nameEn: 'Limit demo product',
        descriptionAr: 'وصف تجريبي', descriptionEn: 'Demo',
        priceYer: 1000, status: 'draft', isDemo: true,
      })),
    });
    await prisma.customerFavorite.createMany({
      data: dummyIds.map((productId) => ({
        customerId: user.id, productId,
        nameSnapshotAr: 'منتج تجريبي للحد', priceSnapshotYer: 1000,
      })),
    });
    expect(await favoriteRows()).toHaveLength(199);
    const p3 = await createProduct(6000);
    const p4 = await createProduct(6000);
    await addCart(p3, p3.variants[0]).expect(201);
    await addCart(p4, p4.variants[0]).expect(201);
    const limited = await copy().expect(200);
    expect(limited.body.data.items.map((i: any) => i.outcome)).toEqual([
      'skipped_unavailable', 'already_favorite',
      'added', 'skipped_favorites_limit',
    ]);
    expect(limited.body.data.favoriteCountAfter).toBe(200);
    expect(await favoriteRows()).toHaveLength(200);
  });

  it('isolation, roles, strict body and empty cart', async () => {
    const p1 = await createProduct();
    await addCart(p1, p1.variants[0]).expect(201);
    // سلة غيري فارغة: نسخها لا يمسّ سلتي ولا مفضلتي.
    const theirs = await copy({}, 'customer2').expect(200);
    expect(theirs.body.data).toMatchObject({
      cartLineCount: 0, addedCount: 0,
    });
    expect(await favoriteRows('customer2')).toHaveLength(0);
    for (const role of ['seller', 'admin', 'driver']) {
      await copy({}, role).expect(403);
    }
    await http().post('/customer/cart/copy-to-favorites')
      .send({}).expect(401);
    await copy({ hacker: true }).expect(400);
    await copy({ idempotencyKey: 'x' }).expect(400);
    expect(await favoriteRows()).toHaveLength(0);
    expect(await cartRows()).toHaveLength(1);
  });

  it('concurrent copies add once; failure rolls back', async () => {
    const p1 = await createProduct();
    await addCart(p1, p1.variants[0]).expect(201);
    const [a, b] = await Promise.all([
      copy({ idempotencyKey: 'b115-race-key-1' }),
      copy({ idempotencyKey: 'b115-race-key-1' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.alreadyApplied, b.body.data.alreadyApplied].sort(),
    ).toEqual([false, true]);
    expect(await favoriteRows()).toHaveLength(1);
    expect(await audits()).toBe(1);

    const p2 = await createProduct();
    await addCart(p2, p2.variants[0]).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b115_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b115 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b115_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW
      WHEN (NEW.action = 'cart_copied_to_favorites')
      EXECUTE FUNCTION b115_fail()`);
    await copy().expect(500);
    expect(await favoriteRows()).toHaveLength(1);
    expect(await audits()).toBe(1);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b115_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b115_fail()');
    const res = await copy().expect(200);
    expect(res.body.data.addedCount).toBe(1);
    expect(await favoriteRows()).toHaveLength(2);
    expect(await audits()).toBe(2);
  });
});
