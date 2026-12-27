import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 84: نسخ قائمة تسوق محفوظة كاملة يملكها العميل —
 * كل الأسطر بكمياتها ولقطاتها بما فيها غير المتاح، بلا
 * روابط مشاركة، وبعدم تكرار وحد قوائم وسباق نسخ وحقن
 * فشل rollback — على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004',
};
describe('Saved list duplicate (batch 84)', () => {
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
    const sku = `B84-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج نسخ ${seq}`,
        nameEn: `Duplicate Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 20, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const createList = (name: string, role = 'customer') =>
    http().post('/customer/saved-lists').set(as(role)).send({ name });
  const addItem = (listId: string, product: any, quantity = 1) =>
    http().post(`/customer/saved-lists/${listId}/items`)
      .set(as('customer')).send({
        productId: product.id, variantId: product.variants[0].id,
        quantity,
      });
  const duplicate = (listId: string, body: object = {}, role = 'customer') =>
    http().post(`/customer/saved-lists/${listId}/duplicate`)
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'list_duplicated' },
  });

  it('duplicates whole list with snapshots, no share links, resend safe', async () => {
    const p1 = await createProduct(10000);
    const p2 = await createProduct(5000);
    const list = (await createList('مشتريات البيت').expect(201)).body.data;
    await addItem(list.id, p1, 3).expect(201);
    await addItem(list.id, p2, 2).expect(201);
    // رابط مشاركة على المصدر لا يُنسخ أبداً.
    await http().post(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('customer')).send({}).expect(201);

    const res = await duplicate(list.id, {
      idempotencyKey: 'b84-duplicate-key-1',
    }).expect(201);
    expect(res.body.data.alreadyApplied).toBe(false);
    expect(res.body.data.sourceListId).toBe(list.id);
    expect(res.body.data.name).toBe('مشتريات البيت — نسخة');
    expect(res.body.data.lineCount).toBe(2);
    expect(res.body.data.list.isDefault).toBe(false);
    expect(res.body.data.list.items).toHaveLength(2);
    expect(res.body.data.list.items[0]).toMatchObject({
      productId: p1.id, quantity: 3, unitPriceAtAddYer: 10000,
    });
    expect(res.body.data.list.items[1]).toMatchObject({
      productId: p2.id, quantity: 2, unitPriceAtAddYer: 5000,
    });
    const copyId = res.body.data.listId as string;
    expect(await prisma.customerSavedListShareLink.count({
      where: { listId: copyId },
    })).toBe(0);
    expect(await audits()).toBe(1);

    // إعادة إرسال بالمفتاح نفسه: النسخة نفسها بلا ثانية.
    const again = await duplicate(list.id, {
      idempotencyKey: 'b84-duplicate-key-1',
    }).expect(201);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(again.body.data.listId).toBe(copyId);
    expect(await prisma.customerSavedList.count({
      where: { customerId: 'user-demo-customer' },
    })).toBe(2);
    expect(await audits()).toBe(1);
    // مفتاح نفسه لطلب مختلف: تعارض صريح.
    await duplicate(list.id, {
      name: 'اسم آخر', idempotencyKey: 'b84-duplicate-key-1',
    }).expect(409);

    // اسم صريح ونسخ فارغة وعزل وأدوار وجسم صارم.
    const named = await duplicate(list.id, { name: 'نسخة الشهر' })
      .expect(201);
    expect(named.body.data.name).toBe('نسخة الشهر');
    const empty = (await createList('فارغة').expect(201)).body.data;
    const emptyCopy = await duplicate(empty.id).expect(201);
    expect(emptyCopy.body.data.lineCount).toBe(0);
    await duplicate(list.id, {}, 'customer2').expect(404);
    await duplicate(list.id, {}, 'seller').expect(403);
    await http().post(`/customer/saved-lists/${list.id}/duplicate`)
      .send({}).expect(401);
    await duplicate(list.id, { hacker: true }).expect(400);
    await duplicate(list.id, { name: 'x'.repeat(61) }).expect(400);
  });

  it('unavailable lines copy with snapshots; source edits do not leak', async () => {
    const product = await createProduct(8000);
    const list = (await createList('قائمة أرشفة').expect(201)).body.data;
    await addItem(list.id, product, 4).expect(201);
    // أرشفة المنتج بعد الحفظ: السطر غير متاح بلقطته.
    await prisma.product.update({
      where: { id: product.id },
      data: { archivedAt: new Date(), status: 'draft' },
    });
    const res = await duplicate(list.id).expect(201);
    expect(res.body.data.list.items).toHaveLength(1);
    expect(res.body.data.list.items[0]).toMatchObject({
      productId: product.id, quantity: 4, unitPriceAtAddYer: 8000,
      status: 'unavailable', currentUnitPriceYer: null,
    });
    // حذف سطر المصدر لا يمس النسخة.
    await http().delete(
      `/customer/saved-lists/${list.id}/items/${product.id}/${product.variants[0].id}`,
    ).set(as('customer')).expect(200);
    const copy = await http()
      .get(`/customer/saved-lists/${res.body.data.listId}`)
      .set(as('customer')).expect(200);
    expect(copy.body.data.items).toHaveLength(1);
  });

  it('list limit refuses, replay at limit still returns the copy', async () => {
    const list = (await createList('أصلية').expect(201)).body.data;
    const first = await duplicate(list.id, {
      idempotencyKey: 'b84-limit-key-1',
    }).expect(201);
    // املأ حتى حد 20 قائمة.
    for (let i = 0; i < 18; i++) {
      await createList(`قائمة ${i}`).expect(201);
    }
    expect(await prisma.customerSavedList.count({
      where: { customerId: 'user-demo-customer' },
    })).toBe(20);
    await duplicate(list.id).expect(409);
    const replay = await duplicate(list.id, {
      idempotencyKey: 'b84-limit-key-1',
    }).expect(201);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(replay.body.data.listId).toBe(first.body.data.listId);
  });

  it('concurrent duplicates: same key one copy, limit race one winner', async () => {
    const product = await createProduct();
    const list = (await createList('سباق').expect(201)).body.data;
    await addItem(list.id, product, 1).expect(201);
    const [a, b] = await Promise.all([
      duplicate(list.id, { idempotencyKey: 'b84-race-key-1' }),
      duplicate(list.id, { idempotencyKey: 'b84-race-key-1' }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.data.listId).toBe(b.body.data.listId);
    expect(await audits()).toBe(1);

    // عند 19 قائمة: نسخان بمفتاحين مختلفين، واحد يفوز.
    for (let i = 0; i < 17; i++) {
      await createList(`حشو ${i}`).expect(201);
    }
    const [c, d] = await Promise.all([
      duplicate(list.id, { idempotencyKey: 'b84-race-key-2' }),
      duplicate(list.id, { idempotencyKey: 'b84-race-key-3' }),
    ]);
    expect([c.status, d.status].sort()).toEqual([201, 409]);
    expect(await prisma.customerSavedList.count({
      where: { customerId: 'user-demo-customer' },
    })).toBe(20);
  });

  it('mid-transaction failure rolls back copy, lines and audit', async () => {
    const product = await createProduct();
    const list = (await createList('رجوع').expect(201)).body.data;
    await addItem(list.id, product, 2).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b84_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b84 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b84_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW WHEN (NEW.action = 'list_duplicated')
      EXECUTE FUNCTION b84_fail()`);
    await duplicate(list.id, {
      idempotencyKey: 'b84-rollback-key-1',
    }).expect(500);
    expect(await prisma.customerSavedList.count({
      where: { customerId: 'user-demo-customer' },
    })).toBe(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b84_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b84_fail()');
    const ok = await duplicate(list.id, {
      idempotencyKey: 'b84-rollback-key-1',
    }).expect(201);
    expect(ok.body.data.lineCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
