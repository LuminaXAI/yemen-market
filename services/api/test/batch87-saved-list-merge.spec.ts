import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 87: دمج قائمة تسوق محفوظة كاملة في قائمة أخرى
 * يملكها العميل — جمع كميات المشترك ونسخ الجديد
 * بلقطاته بما فيه غير المتاح، كل-أو-لا-شيء عند الحدود،
 * حذف مصدر اختياري محمي للافتراضية، عدم تكرار وسباق
 * وحقن فشل rollback — على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004',
};
describe('Saved list merge (batch 87)', () => {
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
    const sku = `B87-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج دمج ${seq}`,
        nameEn: `Merge Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 500, attributes: {},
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
  const merge = (listId: string, body: object, role = 'customer') =>
    http().post(`/customer/saved-lists/${listId}/merge`)
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'list_merged' },
  });
  const detail = async (listId: string) => (await http()
    .get(`/customer/saved-lists/${listId}`).set(as('customer'))
    .expect(200)).body.data;

  it('merges shared quantities and new lines, resend safe, source kept', async () => {
    const p1 = await createProduct(10000);
    const p2 = await createProduct(5000);
    const source = (await createList('مصدر').expect(201)).body.data;
    const target = (await createList('هدف').expect(201)).body.data;
    await addItem(source.id, p1, 3).expect(201);
    await addItem(source.id, p2, 2).expect(201);
    await addItem(target.id, p1, 4).expect(201);

    const res = await merge(source.id, {
      targetListId: target.id, idempotencyKey: 'b87-merge-key-1',
    }).expect(201);
    expect(res.body.data).toMatchObject({
      sourceListId: source.id, targetListId: target.id,
      mergedLines: 1, addedLines: 1, sourceLineCount: 2,
      sourceDeleted: false, alreadyApplied: false,
    });
    const items = res.body.data.list.items;
    expect(items).toHaveLength(2);
    expect(items.find((i: any) => i.productId === p1.id))
      .toMatchObject({ quantity: 7, unitPriceAtAddYer: 10000 });
    expect(items.find((i: any) => i.productId === p2.id))
      .toMatchObject({ quantity: 2, unitPriceAtAddYer: 5000 });
    // المصدر باقٍ بأسطره افتراضياً.
    expect((await detail(source.id)).items).toHaveLength(2);
    expect(await audits()).toBe(1);

    // إعادة إرسال بالمفتاح نفسه: بلا كمية ثانية.
    const again = await merge(source.id, {
      targetListId: target.id, idempotencyKey: 'b87-merge-key-1',
    }).expect(201);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect((await detail(target.id)).items
      .find((i: any) => i.productId === p1.id).quantity).toBe(7);
    expect(await audits()).toBe(1);
    // مفتاح نفسه لطلب مختلف: 409.
    await merge(source.id, {
      targetListId: target.id, deleteSource: true,
      idempotencyKey: 'b87-merge-key-1',
    }).expect(409);
  });

  it('deleteSource removes source and share links; default protected', async () => {
    const p1 = await createProduct();
    const source = (await createList('سيُحذف').expect(201)).body.data;
    const target = (await createList('هدف الحذف').expect(201)).body.data;
    await addItem(source.id, p1, 1).expect(201);
    await http().post(`/customer/saved-lists/${source.id}/share-links`)
      .set(as('customer')).send({}).expect(201);
    const res = await merge(source.id, {
      targetListId: target.id, deleteSource: true,
      idempotencyKey: 'b87-delete-key-1',
    }).expect(201);
    expect(res.body.data.sourceDeleted).toBe(true);
    await http().get(`/customer/saved-lists/${source.id}`)
      .set(as('customer')).expect(404);
    expect(await prisma.customerSavedListShareLink.count({
      where: { listId: source.id },
    })).toBe(0);
    // إعادة إرسال بعد حذف المصدر تعيد النتيجة نفسها.
    const again = await merge(source.id, {
      targetListId: target.id, deleteSource: true,
      idempotencyKey: 'b87-delete-key-1',
    }).expect(201);
    expect(again.body.data.alreadyApplied).toBe(true);

    // الافتراضية مصدراً مع حذف: محمية 409، وبلا حذف تندمج.
    const overview = (await http().get('/customer/saved-lists')
      .set(as('customer')).expect(200)).body.data;
    let def = overview.lists.find((l: any) => l.isDefault);
    if (!def) {
      // تُنشأ الافتراضية كسولاً عند الحفظ لاحقاً؛ أنشئها مباشرة.
      const created = await prisma.customerSavedList.create({
        data: {
          id: randomUUID(), customerId: 'user-demo-customer',
          name: 'الحفظ لاحقاً', isDefault: true,
        },
      });
      def = { id: created.id, isDefault: true };
    }
    await merge(def.id, {
      targetListId: target.id, deleteSource: true,
    }).expect(409);
    const ok = await merge(def.id, {
      targetListId: target.id,
    }).expect(201);
    expect(ok.body.data.sourceDeleted).toBe(false);
  });

  it('isolation, roles, strict body, self merge and unavailable lines', async () => {
    const p1 = await createProduct(8000);
    const source = (await createList('مصدر عزل').expect(201)).body.data;
    const target = (await createList('هدف عزل').expect(201)).body.data;
    await addItem(source.id, p1, 2).expect(201);
    const other = (await createList('قائمة غيري', 'customer2')
      .expect(201)).body.data;
    await merge(source.id, { targetListId: other.id }).expect(404);
    await merge(other.id, { targetListId: target.id }).expect(404);
    await merge(source.id, { targetListId: target.id }, 'customer2')
      .expect(404);
    await merge(source.id, { targetListId: target.id }, 'seller')
      .expect(403);
    await http().post(`/customer/saved-lists/${source.id}/merge`)
      .send({ targetListId: target.id }).expect(401);
    await merge(source.id, {
      targetListId: target.id, hacker: true,
    }).expect(400);
    await merge(source.id, {
      targetListId: target.id, deleteSource: 'yes',
    }).expect(400);
    await merge(source.id, { targetListId: source.id }).expect(400);
    await merge(source.id, {}).expect(400);
    expect(await audits()).toBe(0);

    // سطر غير متاح بعد أرشفة يندمج بلقطته.
    await prisma.product.update({
      where: { id: p1.id },
      data: { archivedAt: new Date(), status: 'draft' },
    });
    const res = await merge(source.id, {
      targetListId: target.id,
    }).expect(201);
    expect(res.body.data.list.items[0]).toMatchObject({
      productId: p1.id, quantity: 2, unitPriceAtAddYer: 8000,
      status: 'unavailable', currentUnitPriceYer: null,
    });
  });

  it('quantity limit rejects whole merge; concurrent merges serialize', async () => {
    const p1 = await createProduct();
    const p2 = await createProduct();
    const source = (await createList('مصدر حد').expect(201)).body.data;
    const target = (await createList('هدف حد').expect(201)).body.data;
    await addItem(source.id, p1, 60).expect(201);
    await addItem(source.id, p2, 1).expect(201);
    await addItem(target.id, p1, 50).expect(201);
    // 60+50 فوق حد 99: رفض كامل بلا نصف دمج (p2 لا يدخل).
    await merge(source.id, { targetListId: target.id }).expect(409);
    const after = await detail(target.id);
    expect(after.items).toHaveLength(1);
    expect(after.items[0].quantity).toBe(50);
    expect(await audits()).toBe(0);

    // دمج متزامن بالمفتاح نفسه: أثر واحد.
    const s2 = (await createList('مصدر سباق').expect(201)).body.data;
    const t2 = (await createList('هدف سباق').expect(201)).body.data;
    await addItem(s2.id, p2, 5).expect(201);
    const [a, b] = await Promise.all([
      merge(s2.id, {
        targetListId: t2.id, idempotencyKey: 'b87-race-key-1',
      }),
      merge(s2.id, {
        targetListId: t2.id, idempotencyKey: 'b87-race-key-1',
      }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await detail(t2.id)).items[0].quantity).toBe(5);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back merge and audit', async () => {
    const p1 = await createProduct();
    const source = (await createList('مصدر رجوع').expect(201)).body.data;
    const target = (await createList('هدف رجوع').expect(201)).body.data;
    await addItem(source.id, p1, 3).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b87_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b87 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b87_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW WHEN (NEW.action = 'list_merged')
      EXECUTE FUNCTION b87_fail()`);
    await merge(source.id, {
      targetListId: target.id, deleteSource: true,
      idempotencyKey: 'b87-rollback-key-1',
    }).expect(500);
    expect((await detail(target.id)).items).toHaveLength(0);
    expect((await detail(source.id)).items).toHaveLength(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b87_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b87_fail()');
    const ok = await merge(source.id, {
      targetListId: target.id, deleteSource: true,
      idempotencyKey: 'b87-rollback-key-1',
    }).expect(201);
    expect(ok.body.data.sourceDeleted).toBe(true);
    expect(await audits()).toBe(1);
  });
});
