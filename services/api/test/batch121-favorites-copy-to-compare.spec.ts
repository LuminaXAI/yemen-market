import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 121: نسخ المفضلة كلها إلى المقارنة —
 * موجود بلقطته وغير متاح وحد 4 وعزل وأدوار
 * وجسم صارم وعدم تكرار وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', driver: '770000005',
};
describe('Favorites copy to compare (batch 121)', () => {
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
  async function createProduct(priceYer = 10000, stock = 5) {
    seq++;
    const sku = `B121-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مفضلة ${seq}`,
        nameEn: `Favorite Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const userOf = (role: string) => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  const addFavorite = (productId: string, role = 'customer') =>
    http().post('/customer/favorites').set(as(role))
      .send({ productId });
  const copy = (body: object = {}, role = 'customer') =>
    http().post('/customer/favorites/copy-to-compare')
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'favorites_copied_to_compare' },
  });
  const compareRows = async (role = 'customer') => {
    const user = await userOf(role);
    return prisma.customerComparisonItem.findMany({
      where: { customerId: user.id }, orderBy: { seq: 'asc' },
    });
  };
  const favoriteRows = async (role = 'customer') => {
    const user = await userOf(role);
    return prisma.customerFavorite.findMany({
      where: { customerId: user.id }, orderBy: { seq: 'asc' },
    });
  };

  it('copies newest first, existing keeps snapshot, resend safe', async () => {
    const p1 = await createProduct(10000);
    await prisma.productVariant.updateMany({
      where: { productId: p1.id }, data: { stock: 0 },
    }); // نافد يُضاف للمقارنة
    const p2 = await createProduct(5000);
    const p3 = await createProduct(7000);
    const user = await userOf('customer');
    await prisma.customerComparisonItem.create({
      data: {
        customerId: user.id, productId: p3.id,
        nameSnapshotAr: 'لقطة مقارنة قديمة',
      },
    });
    await addFavorite(p1.id).expect(201);
    await addFavorite(p2.id).expect(201);
    await addFavorite(p3.id).expect(201);

    const res = await copy({ idempotencyKey: 'b121-copy-key-1' })
      .expect(200);
    expect(res.body.data).toMatchObject({
      favoriteCount: 3, addedCount: 2,
      alreadyInCompareCount: 1, skippedCount: 0,
      compareCountAfter: 3, alreadyApplied: false,
    });
    // الأحدث حفظاً أولاً.
    expect(res.body.data.items.map((i: any) => i.productId))
      .toEqual([p3.id, p2.id, p1.id]);
    expect(res.body.data.items.map((i: any) => i.outcome)).toEqual([
      'already_in_compare', 'added', 'added',
    ]);
    const rows = await compareRows();
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.productId === p3.id))
      .toMatchObject({ nameSnapshotAr: 'لقطة مقارنة قديمة' });
    expect(await favoriteRows()).toHaveLength(3);
    expect(await audits()).toBe(1);

    const again = await copy({ idempotencyKey: 'b121-copy-key-1' })
      .expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await compareRows()).toHaveLength(3);
    expect(await audits()).toBe(1);
    // مفتاح نفسه لعملية مختلفة (نسخ المقارنة للمفضلة) 409.
    await http().post('/customer/compare/copy-to-favorites')
      .set(as('customer')).send({ idempotencyKey: 'b121-copy-key-1' })
      .expect(409);
    const second = await copy().expect(200);
    expect(second.body.data).toMatchObject({
      addedCount: 0, alreadyInCompareCount: 3,
    });
  });

  it('unavailable skipped without price leak, limit 4 enforced', async () => {
    const p1 = await createProduct(9000);
    const p2 = await createProduct(8000);
    await addFavorite(p1.id).expect(201);
    await addFavorite(p2.id).expect(201);
    await prisma.product.update({
      where: { id: p1.id },
      data: { status: 'draft', priceYer: 424242 },
    });
    const res = await copy().expect(200);
    expect(res.body.data.items.map((i: any) => i.outcome)).toEqual([
      'added', 'skipped_unavailable',
    ]);
    expect(JSON.stringify(res.body.data.items)).not.toContain('424242');
    expect(await compareRows()).toHaveLength(1);

    // املأ المقارنة إلى 3 ثم مفضلة جديدة: واحد يدخل والثاني حد 4.
    const p3 = await createProduct(6000);
    const p4 = await createProduct(6000);
    await http().post('/customer/compare').set(as('customer'))
      .send({ productId: p3.id }).expect(201);
    await http().post('/customer/compare').set(as('customer'))
      .send({ productId: p4.id }).expect(201);
    expect(await compareRows()).toHaveLength(3);
    const p5 = await createProduct(6000);
    const p6 = await createProduct(6000);
    await addFavorite(p5.id).expect(201);
    await addFavorite(p6.id).expect(201);
    const limited = await copy().expect(200);
    expect(limited.body.data.items.map((i: any) => i.outcome)).toEqual([
      'added', 'skipped_compare_limit',
      'already_in_compare', 'skipped_unavailable',
    ]);
    expect(limited.body.data.compareCountAfter).toBe(4);
    expect(await compareRows()).toHaveLength(4);
  });

  it('isolation, roles, strict body and empty favorites', async () => {
    const p1 = await createProduct();
    await addFavorite(p1.id).expect(201);
    const theirs = await copy({}, 'customer2').expect(200);
    expect(theirs.body.data).toMatchObject({
      favoriteCount: 0, addedCount: 0,
    });
    expect(await compareRows('customer2')).toHaveLength(0);
    for (const role of ['seller', 'admin', 'driver']) {
      await copy({}, role).expect(403);
    }
    await http().post('/customer/favorites/copy-to-compare')
      .send({}).expect(401);
    await copy({ hacker: true }).expect(400);
    await copy({ idempotencyKey: 'x' }).expect(400);
    expect(await compareRows()).toHaveLength(0);
    expect(await favoriteRows()).toHaveLength(1);
  });

  it('concurrent copies add once; failure rolls back', async () => {
    const p1 = await createProduct();
    await addFavorite(p1.id).expect(201);
    const [a, b] = await Promise.all([
      copy({ idempotencyKey: 'b121-race-key-1' }),
      copy({ idempotencyKey: 'b121-race-key-1' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.alreadyApplied, b.body.data.alreadyApplied].sort(),
    ).toEqual([false, true]);
    expect(await compareRows()).toHaveLength(1);
    expect(await audits()).toBe(1);

    const p2 = await createProduct();
    await addFavorite(p2.id).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b121_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b121 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b121_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW
      WHEN (NEW.action = 'favorites_copied_to_compare')
      EXECUTE FUNCTION b121_fail()`);
    await copy().expect(500);
    expect(await compareRows()).toHaveLength(1);
    expect(await audits()).toBe(1);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b121_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b121_fail()');
    const res = await copy().expect(200);
    expect(res.body.data.addedCount).toBe(1);
    expect(await compareRows()).toHaveLength(2);
    expect(await audits()).toBe(2);
  });
});
