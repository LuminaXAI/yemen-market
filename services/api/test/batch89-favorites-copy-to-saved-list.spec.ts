import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 89: نسخ مفضلة العميل كلها إلى قائمة محفوظة
 * يملكها — أرخص متغير نشط، نتيجة لكل منتج، غير متاح
 * يُتخطى بلا تسريب، حدود أسطر/كمية، عدم تكرار وسباق
 * وحقن فشل rollback — على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', driver: '770000005',
};
describe('Favorites copy to saved list (batch 89)', () => {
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
    const sku = `B89-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مفضلة ${seq}`,
        nameEn: `Favorite Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: variants ?? [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 500, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const createList = (name: string, role = 'customer') =>
    http().post('/customer/saved-lists').set(as(role)).send({ name });
  const favorite = (productId: string, role = 'customer') =>
    http().post('/customer/favorites').set(as(role)).send({ productId });
  const copy = (body: object, role = 'customer') =>
    http().post('/customer/favorites/copy-to-saved-list')
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'favorites_copied_to_list' },
  });
  const detail = async (listId: string) => (await http()
    .get(`/customer/saved-lists/${listId}`).set(as('customer'))
    .expect(200)).body.data;

  it('copies all favorites cheapest variant, merges, resend safe', async () => {
    const p1 = await createProduct(10000, [
      { sku: `B89A-${seq}`, nameAr: 'كبيرة', nameEn: 'Large',
        priceDeltaYer: 2000, stock: 5, attributes: {} },
      { sku: `B89B-${seq}`, nameAr: 'صغيرة', nameEn: 'Small',
        priceDeltaYer: -3000, stock: 0, attributes: {} },
    ]);
    const p2 = await createProduct(5000);
    await favorite(p1.id).expect(201);
    await favorite(p2.id).expect(201);
    const target = (await createList('من المفضلة').expect(201)).body.data;
    // سطر موجود بالمتغير الأرخص نفسه يُدمج +1.
    const cheap = p1.variants.find((v: any) => v.priceDeltaYer === -3000);
    await prisma.customerSavedListItem.create({
      data: {
        listId: target.id, customerId: 'user-demo-customer',
        productId: p1.id, variantId: cheap.id,
        sellerId: p1.sellerId, quantity: 4, unitPriceAtAddYer: 6500,
        productNameAr: p1.nameAr, variantNameAr: 'صغيرة',
      },
    });
    const res = await copy({
      targetListId: target.id, idempotencyKey: 'b89-copy-key-1',
    }).expect(200);
    expect(res.body.data).toMatchObject({
      targetListId: target.id, favoriteCount: 2,
      addedLines: 1, mergedLines: 1, skippedLines: 0,
      alreadyApplied: false,
    });
    const items = res.body.data.list.items;
    expect(items.find((i: any) => i.productId === p1.id))
      .toMatchObject({ variantId: cheap.id, quantity: 5,
        unitPriceAtAddYer: 6500, status: 'out_of_stock' });
    expect(items.find((i: any) => i.productId === p2.id))
      .toMatchObject({ quantity: 1, unitPriceAtAddYer: 5000 });
    // المفضلة نفسها باقية.
    const favs = (await http().get('/customer/favorites')
      .set(as('customer')).expect(200)).body.data;
    expect(favs.items).toHaveLength(2);
    expect(await audits()).toBe(1);

    const again = await copy({
      targetListId: target.id, idempotencyKey: 'b89-copy-key-1',
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect((await detail(target.id)).items
      .find((i: any) => i.productId === p1.id).quantity).toBe(5);
    expect(await audits()).toBe(1);
    const other = (await createList('هدف آخر').expect(201)).body.data;
    await copy({ targetListId: other.id, idempotencyKey: 'b89-copy-key-1' })
      .expect(409);
  });

  it('isolation, roles and strict body', async () => {
    const p1 = await createProduct();
    await favorite(p1.id).expect(201);
    const mine = (await createList('قائمتي').expect(201)).body.data;
    const theirs = (await createList('قائمة غيري', 'customer2')
      .expect(201)).body.data;
    await copy({ targetListId: theirs.id }).expect(404);
    await copy({ targetListId: mine.id }, 'seller').expect(403);
    await copy({ targetListId: mine.id }, 'admin').expect(403);
    await copy({ targetListId: mine.id }, 'driver').expect(403);
    await http().post('/customer/favorites/copy-to-saved-list')
      .send({ targetListId: mine.id }).expect(401);
    await copy({ targetListId: mine.id, hacker: true }).expect(400);
    await copy({}).expect(400);
    await copy({ targetListId: mine.id, idempotencyKey: 'x' }).expect(400);
    expect((await detail(mine.id)).items).toHaveLength(0);
    expect(await audits()).toBe(0);
    // عميل بلا مفضلة: نسخ فارغ صريح بلا خطأ.
    const empty = await copy({ targetListId: theirs.id }, 'customer2')
      .expect(200);
    expect(empty.body.data).toMatchObject({
      favoriteCount: 0, addedLines: 0, skippedLines: 0,
    });
  });

  it('unavailable and no-variant favorites skipped without leak', async () => {
    const p1 = await createProduct(7000);
    const p2 = await createProduct(8000);
    const p3 = await createProduct(9000);
    await favorite(p1.id).expect(201);
    await favorite(p2.id).expect(201);
    await favorite(p3.id).expect(201);
    // p2 يُخفى بعد الحفظ وp3 بلا متغير نشط.
    await prisma.product.update({
      where: { id: p2.id }, data: { status: 'draft' },
    });
    await prisma.productVariant.updateMany({
      where: { productId: p3.id }, data: { isActive: false },
    });
    const target = (await createList('هدف التخطي').expect(201)).body.data;
    const res = await copy({ targetListId: target.id }).expect(200);
    expect(res.body.data).toMatchObject({
      favoriteCount: 3, addedLines: 1, skippedLines: 2,
    });
    const byId = new Map<string, any>(res.body.data.items.map(
      (i: any) => [i.productId, i]));
    expect(byId.get(p2.id).outcome).toBe('skipped_unavailable');
    expect(byId.get(p3.id).outcome).toBe('skipped_no_variant');
    expect(JSON.stringify(res.body.data.items)).not.toContain('8000');
    expect((await detail(target.id)).items).toHaveLength(1);
  });

  it('line and quantity limits skip explicitly; concurrent same key once', async () => {
    const p1 = await createProduct();
    const p2 = await createProduct();
    await favorite(p1.id).expect(201);
    await favorite(p2.id).expect(201);
    const target = (await createList('هدف الحدود').expect(201)).body.data;
    // سطر p1 عند حد الكمية 99.
    await prisma.customerSavedListItem.create({
      data: {
        listId: target.id, customerId: 'user-demo-customer',
        productId: p1.id, variantId: p1.variants[0].id,
        sellerId: p1.sellerId, quantity: 99, unitPriceAtAddYer: 10000,
        productNameAr: p1.nameAr, variantNameAr: 'عبوة واحدة',
      },
    });
    const [a, b] = await Promise.all([
      copy({ targetListId: target.id, idempotencyKey: 'b89-race-key-1' }),
      copy({ targetListId: target.id, idempotencyKey: 'b89-race-key-1' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    const winner = a.body.data.alreadyApplied ? b : a;
    const byId = new Map<string, any>(winner.body.data.items.map(
      (i: any) => [i.productId, i]));
    expect(byId.get(p1.id).outcome).toBe('skipped_quantity_limit');
    expect(byId.get(p2.id).outcome).toBe('added');
    expect(await audits()).toBe(1);
    expect((await detail(target.id)).items
      .find((i: any) => i.productId === p2.id).quantity).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    const p1 = await createProduct();
    await favorite(p1.id).expect(201);
    const target = (await createList('هدف الفشل').expect(201)).body.data;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b89_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b89 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b89_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW WHEN (NEW.action = 'favorites_copied_to_list')
      EXECUTE FUNCTION b89_fail()`);
    await copy({ targetListId: target.id }).expect(500);
    expect((await detail(target.id)).items).toHaveLength(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b89_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b89_fail()');
    const ok = await copy({ targetListId: target.id }).expect(200);
    expect(ok.body.data.addedLines).toBe(1);
    expect(await audits()).toBe(1);
  });
});
