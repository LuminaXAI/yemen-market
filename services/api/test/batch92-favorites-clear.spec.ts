import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 92: مسح مفضلة العميل كلها — عزل وأدوار وجسم
 * صارم وعدم تكرار فارغ وتدقيق بعدّاد ولا مساس بقوائم
 * محفوظة/سلة وتزامن وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Favorites clear (batch 92)', () => {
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
  async function createProduct() {
    seq++;
    const sku = `B92-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مسح ${seq}`,
        nameEn: `Clear Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer: 10000, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 10, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const clear = (role = 'customer', body?: object) => {
    const req = http().delete('/customer/favorites').set(as(role));
    return body === undefined ? req : req.send(body);
  };
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'favorites_cleared' },
  });
  const favoriteCount = async (role = 'customer') => {
    const res = await http().get('/customer/favorites')
      .set(as(role)).expect(200);
    return res.body.data.items.length as number;
  };

  it('clears all with audit counter; empty re-clear is no-op', async () => {
    const p1 = await createProduct();
    const p2 = await createProduct();
    for (const p of [p1, p2]) {
      await http().post('/customer/favorites').set(as('customer'))
        .send({ productId: p.id }).expect(201);
    }
    // قائمة محفوظة وسلة يجب ألا تُمسّا بالمسح.
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمة باقية' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: p1.id, variantId: p1.variants[0].id, quantity: 2,
      }).expect(201);
    await http().post('/cart/items').set(as('customer'))
      .send({ productId: p1.id, variantId: p1.variants[0].id, quantity: 1 })
      .expect(201);

    const res = await clear().expect(200);
    expect(res.body.data).toMatchObject({
      clearedCount: 2, alreadyApplied: false, items: [],
    });
    expect(await favoriteCount()).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.customerSavedListOperation.findFirstOrThrow({
      where: { action: 'favorites_cleared' },
    });
    expect(audit.result).toMatchObject({ clearedCount: 2 });
    expect(await prisma.customerSavedListItem.count({
      where: { listId: list.id },
    })).toBe(1);
    const cart = await http().get('/cart')
      .set(as('customer')).expect(200);
    expect(JSON.stringify(cart.body.data)).toContain(p1.id);

    const again = await clear().expect(200);
    expect(again.body.data).toMatchObject({
      clearedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(1);
  });

  it('isolation, roles and strict body', async () => {
    const p1 = await createProduct();
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: p1.id }).expect(201);
    await http().post('/customer/favorites').set(as('customer2'))
      .send({ productId: p1.id }).expect(201);
    for (const role of ['seller', 'admin', 'driver']) {
      await clear(role).expect(403);
    }
    await http().delete('/customer/favorites').expect(401);
    await clear('customer', { hacker: true }).expect(400);
    await clear('customer', { productId: p1.id }).expect(400);
    expect(await favoriteCount()).toBe(1);
    // مسح عميل لا يمسّ مفضلة عميل آخر.
    await clear('customer2').expect(200);
    expect(await favoriteCount('customer2')).toBe(0);
    expect(await favoriteCount()).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('concurrent clears apply once with one audit', async () => {
    const p1 = await createProduct();
    const p2 = await createProduct();
    for (const p of [p1, p2]) {
      await http().post('/customer/favorites').set(as('customer'))
        .send({ productId: p.id }).expect(201);
    }
    const [a, b] = await Promise.all([clear(), clear()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(a.body.data.clearedCount + b.body.data.clearedCount).toBe(2);
    expect(await favoriteCount()).toBe(0);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back clear and audit', async () => {
    const p1 = await createProduct();
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: p1.id }).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b92_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b92 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b92_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW WHEN (NEW.action = 'favorites_cleared')
      EXECUTE FUNCTION b92_fail()`);
    await clear().expect(500);
    expect(await favoriteCount()).toBe(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b92_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b92_fail()');
    const res = await clear().expect(200);
    expect(res.body.data.clearedCount).toBe(1);
    expect(await favoriteCount()).toBe(0);
    expect(await audits()).toBe(1);
  });
});
