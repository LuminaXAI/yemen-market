import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 66: تصدير قائمة محفوظة CSV/طباعة للمالك وحده ضد
 * PostgreSQL حقيقي معزول — لقطة حالية للمتاح/النافد، غير
 * المتاح بأسماء وحالة فقط، CSV آمن من حقن الصيغ وHTML
 * مهربّ، عزل/أدوار/صيغة ولغة صارمة، تدقيق، وفشل منتصف
 * معاملة لا يترك تدقيقاً ولا يغيّر القائمة.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};

describe('Saved-list CSV/print export (batch 66)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(nameAr: string, priceYer: number, stock: number) {
    seq++;
    const sku = `B66-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    return (await http().post('/seller/products').set(as('seller')).send({
      sku, categoryId: 'cat-food', nameAr,
      nameEn: `Export Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer, status: 'published', lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة', nameEn: 'Pack',
        priceDeltaYer: 0, stock, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201)).body.data;
  }
  async function listWithLines() {
    const available = await createProduct('منتج متاح للتصدير', 10000, 7);
    const out = await createProduct('منتج نافد للتصدير', 5000, 4);
    const gone = await createProduct('=منتج سيختفي', 3000, 5);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمة <تصدير> & اختبار' })
      .expect(201)).body.data;
    for (const [product, quantity] of [
      [available, 2], [out, 3], [gone, 1],
    ] as const) {
      await http().post(`/customer/saved-lists/${list.id}/items`)
        .set(as('customer')).send({
          productId: product.id, variantId: product.variants[0].id, quantity,
        }).expect(201);
    }
    // نفاد الثاني وإخفاء الثالث بعد الحفظ (الإضافة المباشرة
    // تشترط مخزوناً موجباً لحظة الحفظ).
    await prisma.productVariant.update({
      where: { id: out.variants[0].id }, data: { stock: 0 },
    });
    await prisma.product.update({
      where: { id: gone.id }, data: { status: 'draft' },
    });
    return { available, out, gone, list };
  }
  const exportList = (listId: string, query: string, role = 'customer') =>
    http().get(`/customer/saved-lists/${listId}/export?${query}`).set(as(role));

  it('CSV snapshot: current for available/out, names-only for unavailable, formula-safe', async () => {
    const { list } = await listWithLines();
    const res = await exportList(list.id, 'format=csv').expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition'])
      .toContain('attachment; filename="saved-list-export.csv"');
    expect(res.headers['cache-control']).toContain('no-store');
    const csv = res.text;
    expect(csv.charCodeAt(0)).toBe(0xFEFF);
    expect(csv).toContain('منتج متاح للتصدير');
    expect(csv).toContain('"Available"');
    expect(csv).toContain('"out_of_stock"');
    expect(csv).toContain('"Unavailable"');
    // إجمالي المتاح الحالي: 10000×2 + 5000×3 = 35000 (النافد بسعره).
    expect(csv).toContain('"available_total_yer","35000"');
    // غير المتاح: اسم لقطة بحقن صيغة محيّد، بلا سعر/مخزون حالي في سطره.
    expect(csv).toContain(`"'=منتج سيختفي"`);
    const goneLine = csv.split('\r\n')
      .find((l) => l.includes('منتج سيختفي'))!;
    expect(goneLine).toContain('"Unavailable"');
    expect(goneLine).not.toContain('"3000","5"');
    expect(csv).toContain('لا حجز مخزون ولا طلب ولا دفع');
    // تدقيق تصدير واحد بلا محتوى قائمة في النتيجة.
    const ops = await prisma.customerSavedListOperation.findMany({
      where: { action: 'list_exported' },
    });
    expect(ops).toHaveLength(1);
    expect(JSON.stringify(ops[0].result)).not.toContain('منتج متاح');
  });

  it('print HTML escaped in Arabic RTL and English LTR', async () => {
    const { list } = await listWithLines();
    const ar = await exportList(list.id, 'format=print&lang=ar').expect(200);
    expect(ar.headers['content-type']).toContain('text/html');
    expect(ar.text).toContain('lang="ar" dir="rtl"');
    expect(ar.text).toContain('قائمة &lt;تصدير&gt; &amp; اختبار');
    expect(ar.text).not.toContain('<تصدير>');
    expect(ar.text).toContain('window.print()');
    expect(ar.text).toContain('35000');
    const en = await exportList(list.id, 'format=print&lang=en').expect(200);
    expect(en.text).toContain('lang="en" dir="ltr"');
    expect(en.text).toContain('Current available total');
    expect(en.text).toContain('no stock reserved');
  });

  it('owner-only isolation, roles, guest, strict format/lang, empty list', async () => {
    const { list } = await listWithLines();
    await exportList(list.id, 'format=csv', 'customer2').expect(404);
    await exportList(list.id, 'format=csv', 'seller').expect(403);
    await exportList(list.id, 'format=csv', 'admin').expect(403);
    await exportList(list.id, 'format=csv', 'driver').expect(403);
    await http().get(`/customer/saved-lists/${list.id}/export?format=csv`)
      .expect(401);
    await exportList(list.id, 'format=pdf').expect(400);
    await exportList(list.id, 'format=print&lang=fr').expect(400);
    await exportList('list-missing', 'format=csv').expect(404);

    const empty = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'فارغة' }).expect(201)).body.data;
    const res = await exportList(empty.id, 'format=csv').expect(200);
    expect(res.text).toContain('"available_total_yer","0"');
    const print = await exportList(empty.id, 'format=print').expect(200);
    expect(print.text).toContain('فارغة');
  });

  it('concurrent exports each audit once and never mutate the list', async () => {
    const { list } = await listWithLines();
    const before = await prisma.customerSavedListItem.findMany({
      where: { listId: list.id }, orderBy: { seq: 'asc' },
    });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => exportList(list.id, 'format=csv')),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(await prisma.customerSavedListOperation.count({
      where: { action: 'list_exported' },
    })).toBe(6);
    const after = await prisma.customerSavedListItem.findMany({
      where: { listId: list.id }, orderBy: { seq: 'asc' },
    });
    expect(after.map((i) => [i.productId, i.quantity]))
      .toEqual(before.map((i) => [i.productId, i.quantity]));
  });

  it('mid-transaction failure leaves no audit; retry exports once', async () => {
    const { list } = await listWithLines();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b66_fail_op() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'list_exported' THEN
          RAISE EXCEPTION 'b66 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b66_fail_op_trg BEFORE INSERT
      ON customer_saved_list_operations
      FOR EACH ROW EXECUTE FUNCTION b66_fail_op()`);
    try {
      const failed = await exportList(list.id, 'format=csv');
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.customerSavedListOperation.count({
        where: { action: 'list_exported' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b66_fail_op_trg ON customer_saved_list_operations',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b66_fail_op()');
    }
    await exportList(list.id, 'format=csv').expect(200);
    expect(await prisma.customerSavedListOperation.count({
      where: { action: 'list_exported' },
    })).toBe(1);
  });
});
