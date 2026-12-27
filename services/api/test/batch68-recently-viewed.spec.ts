import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 68: «شاهدته مؤخراً» لعميل مسجل ضد PostgreSQL
 * معزول — تسجيل منتج عام وترتيب وإعادة مشاهدة بلا صف ثانٍ،
 * عزل مالك وأدوار، إيقاف/استئناف تسجيل ومسح وحذف عنصر
 * بعدم تكرار، حد 50 بقصّ الأقدم، غير متاح بلقطة اسم فقط،
 * تزامن تسجيل، وحقن فشل منتصف معاملة وrollback.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};

describe('Recently viewed with privacy controls (batch 68)', () => {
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
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(options: {
    status?: 'draft' | 'published';
    nameAr?: string;
    stock?: number;
  } = {}) {
    seq++;
    const sku = `B68-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller')).send({
      sku,
      categoryId: 'cat-coffee-honey',
      nameAr: options.nameAr ?? `منتج مشاهدة ${seq}`,
      nameEn: `Viewed Product ${seq}`,
      descriptionAr: 'وصف تجريبي موسوم',
      priceYer: 5000,
      status: options.status ?? 'published',
      lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة', nameEn: 'Pack',
        priceDeltaYer: 0, stock: options.stock ?? 5, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }
  const record = (productId: string, role = 'customer') =>
    http().post('/customer/recently-viewed').set(as(role))
      .send({ productId });
  const list = (role = 'customer') =>
    http().get('/customer/recently-viewed').set(as(role));

  it('records public products, orders latest first, re-view moves up', async () => {
    expect(await prisma.customerRecentlyViewed.count()).toBe(0);
    const a = await createProduct({ nameAr: 'قهوة أ' });
    const b = await createProduct({ nameAr: 'عسل ب' });
    const draft = await createProduct({ status: 'draft' });
    await record(a.id).expect(200);
    await record(b.slug ?? b.id).expect(200);
    let res = await list().expect(200);
    expect(res.body.data.max).toBe(50);
    expect(res.body.data.isPaused).toBe(false);
    expect(res.body.data.items.map((i: { productId: string }) => i.productId))
      .toEqual([b.id, a.id]);
    expect(res.body.data.items[0]).toMatchObject({
      available: true, minPriceYer: 5000, inStock: true, viewCount: 1,
    });
    // إعادة مشاهدة: صف واحد، للأمام، عدّاد 2.
    const again = await record(a.id).expect(200);
    expect(again.body.data).toMatchObject({
      recorded: true, productId: a.id, viewCount: 2,
    });
    res = await list().expect(200);
    expect(res.body.data.items.map((i: { productId: string }) => i.productId))
      .toEqual([a.id, b.id]);
    expect(await prisma.customerRecentlyViewed.count()).toBe(2);
    // مسودة/غير موجود/جسم غريب مرفوضة بلا كتابة.
    await record(draft.id).expect(404);
    await record('missing-product').expect(404);
    await http().post('/customer/recently-viewed').set(as('customer'))
      .send({ productId: a.id, extra: 1 }).expect(400);
    await http().post('/customer/recently-viewed').set(as('customer'))
      .send({}).expect(400);
    expect(await prisma.customerRecentlyViewed.count()).toBe(2);
  });

  it('owner isolation and role guards', async () => {
    const a = await createProduct();
    await record(a.id).expect(200);
    const other = await list('customer2').expect(200);
    expect(other.body.data.items).toHaveLength(0);
    // حذف عميل آخر لا يمس قائمة المالك.
    const del = await http()
      .delete(`/customer/recently-viewed/${a.id}`)
      .set(as('customer2')).expect(200);
    expect(del.body.data).toMatchObject({ removed: false });
    expect((await list().expect(200)).body.data.items).toHaveLength(1);
    await http().get('/customer/recently-viewed').expect(401);
    await record(a.id, 'seller').expect(403);
    await list('admin').expect(403);
    await list('driver').expect(403);
  });

  it('pause blocks recording, resume restores, clear is idempotent and audited', async () => {
    const a = await createProduct();
    const b = await createProduct();
    await record(a.id).expect(200);
    const paused = await http().patch('/customer/recently-viewed/preference')
      .set(as('customer')).send({ isPaused: true }).expect(200);
    expect(paused.body.data).toMatchObject({
      isPaused: true, alreadyApplied: false,
    });
    const again = await http().patch('/customer/recently-viewed/preference')
      .set(as('customer')).send({ isPaused: true }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    await http().patch('/customer/recently-viewed/preference')
      .set(as('customer')).send({ isPaused: 'yes' }).expect(400);
    const blocked = await record(b.id).expect(200);
    expect(blocked.body.data).toMatchObject({
      recorded: false, paused: true,
    });
    expect((await list().expect(200)).body.data.items).toHaveLength(1);
    await http().patch('/customer/recently-viewed/preference')
      .set(as('customer')).send({ isPaused: false }).expect(200);
    await record(b.id).expect(200);
    expect((await list().expect(200)).body.data.items).toHaveLength(2);
    const cleared = await http().delete('/customer/recently-viewed')
      .set(as('customer')).expect(200);
    expect(cleared.body.data).toMatchObject({
      cleared: 2, alreadyEmpty: false,
    });
    const reclear = await http().delete('/customer/recently-viewed')
      .set(as('customer')).expect(200);
    expect(reclear.body.data).toMatchObject({
      cleared: 0, alreadyEmpty: true,
    });
    const audits = await prisma.customerRecentlyViewedAuditLog.findMany({
      orderBy: { seq: 'asc' },
    });
    expect(audits.map((x) => x.action)).toEqual([
      'recently_viewed_paused',
      'recently_viewed_resumed',
      'recently_viewed_cleared',
    ]);
    expect(audits[2].itemCount).toBe(2);
    // تدقيق موحد بمصدر recently_viewed وبلا معرّف منتج.
    const unified = await http().get('/admin/audit?source=recently_viewed&pageSize=100')
      .set(as('admin')).expect(200);
    const mine = unified.body.data;
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(mine)).not.toContain(a.id);
  });

  it('unavailable product shows name snapshot only, remove is idempotent', async () => {
    const a = await createProduct({ nameAr: 'منتج سيُخفى' });
    await record(a.id).expect(200);
    await http().post(`/seller/products/${a.id}/unpublish`)
      .set(as('seller')).expect(200);
    const res = await list().expect(200);
    const item = res.body.data.items[0];
    expect(item).toMatchObject({
      available: false, productId: a.id, nameAr: 'منتج سيُخفى',
    });
    expect(item.minPriceYer).toBeUndefined();
    expect(item.seller).toBeUndefined();
    expect(item.totalStock).toBeUndefined();
    const removed = await http()
      .delete(`/customer/recently-viewed/${a.id}`)
      .set(as('customer')).expect(200);
    expect(removed.body.data).toMatchObject({ removed: true });
    const again = await http()
      .delete(`/customer/recently-viewed/${a.id}`)
      .set(as('customer')).expect(200);
    expect(again.body.data).toMatchObject({
      removed: false, alreadyRemoved: true,
    });
  });

  it('caps at 50 pruning oldest and concurrent records stay unique', async () => {
    const products = [];
    for (let i = 0; i < 52; i++) {
      products.push(await createProduct());
    }
    for (const p of products) {
      await record(p.id).expect(200);
    }
    const res = await list().expect(200);
    expect(res.body.data.items).toHaveLength(50);
    const ids = res.body.data.items.map(
      (i: { productId: string }) => i.productId);
    expect(ids).not.toContain(products[0].id);
    expect(ids).not.toContain(products[1].id);
    expect(ids[0]).toBe(products[51].id);
    // تزامن تسجيل المنتج نفسه: صف واحد وعدّاد مجموع.
    const target = products[51];
    const before = await prisma.customerRecentlyViewed.findFirstOrThrow({
      where: { productId: target.id },
    });
    const results = await Promise.all([
      record(target.id), record(target.id), record(target.id),
    ]);
    for (const r of results) expect(r.status).toBe(200);
    const rows = await prisma.customerRecentlyViewed.findMany({
      where: { productId: target.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].viewCount).toBe(before.viewCount + 3);
  });

  it('mid-transaction failure rolls back recording and pruning', async () => {
    const a = await createProduct();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b68_fail_view() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b68 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b68_fail_view_trigger
      BEFORE INSERT ON customer_recently_viewed
      FOR EACH ROW EXECUTE FUNCTION b68_fail_view()`);
    try {
      const failed = await record(a.id);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.customerRecentlyViewed.count()).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b68_fail_view_trigger ON customer_recently_viewed');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b68_fail_view()');
    }
    await record(a.id).expect(200);
    expect(await prisma.customerRecentlyViewed.count()).toBe(1);
  });
});
