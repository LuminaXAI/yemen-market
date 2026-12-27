import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 60: متابعة متجر البائع وإشعارات المنتجات الجديدة داخلياً
 * ضد PostgreSQL معزول — متابعة/إلغاء/قائمة/حالة/عدد مجمل وعزل،
 * إشعار Outbox واحد لكل متابع عند أول نشر فعلي وحده (لا مسودة/
 * تعديل/إعادة نشر/نسخ غير منشور/استيراد مسودة)، تفضيلات كتم
 * وهدوء، عدم تكرار تزامن وإعادة معالجة، حقن فشل نشر، بائع
 * موقوف. لا SMS/FCM ولا قائمة متابعين لأي دور.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};
const SELLER = 'seller-alnoor-demo';
const SELLER2 = 'seller-aden-demo';
const CSV_HEADER =
  'product_sku,product_name_ar,product_name_en,category_id,description_ar,price_yer,status,low_stock_threshold,tags,variant_sku,variant_name_ar,variant_name_en,price_delta_yer,stock,variant_low_stock_threshold,is_active,attributes';

describe('Store follows and new-product notifications (batch 60)', () => {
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
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(
    role = 'seller', status: 'draft' | 'published' = 'draft',
  ) {
    seq++;
    const sku = `B60-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج جديد ${seq}`,
      nameEn: `New Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: 7000, status, lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
        priceDeltaYer: 0, stock: 10, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }
  const follow = (sellerId: string, role = 'customer') =>
    http().post('/customer/store-follows').set(as(role)).send({ sellerId });
  const unfollow = (sellerId: string, role = 'customer') =>
    http().delete(`/customer/store-follows/${sellerId}`).set(as(role));
  const publish = (id: string, role = 'seller') =>
    http().post(`/seller/products/${id}/publish`).set(as(role));
  const unpublish = (id: string, role = 'seller') =>
    http().post(`/seller/products/${id}/unpublish`).set(as(role));
  const eventsOf = (productId: string) => prisma.outboxEvent.findMany({
    where: { aggregateId: productId, eventType: 'store_new_product' },
    orderBy: { seq: 'asc' },
  });
  const notesOf = () => prisma.notification.findMany({
    where: { type: 'store_new_product' }, orderBy: { seq: 'asc' },
  });
  async function processOutbox() {
    const repo = new PrismaDeliveryRepository(app.get(PrismaService));
    await repo.processOutbox({ limit: 100, workerId: 'b60', nowMs: Date.now() });
  }

  it('follows, lists, status and aggregate counts only; duplicate is safe', async () => {
    expect(await prisma.customerStoreFollow.count()).toBe(0); // Seed بلا متابعات
    const empty = await http().get('/customer/store-follows')
      .set(as('customer')).expect(200);
    expect(empty.body.data).toEqual({ items: [], max: 200 });

    const first = await follow(SELLER).expect(201);
    expect(first.body.data).toMatchObject({
      sellerId: SELLER, following: true, alreadyFollowing: false,
      followerCount: 1, max: 200,
    });
    const dup = await follow('alnoor-demo').expect(201);
    expect(dup.body.data).toMatchObject({
      sellerId: SELLER, following: true, alreadyFollowing: true,
      followerCount: 1,
    });
    expect(await prisma.customerStoreFollow.count()).toBe(1);
    expect(await prisma.customerStoreFollowAuditLog.count({
      where: { action: 'store_followed' },
    })).toBe(1);

    await follow(SELLER, 'customer2').expect(201);
    const status = await http().get(`/customer/store-follows/${SELLER}`)
      .set(as('customer')).expect(200);
    expect(status.body.data).toMatchObject({
      following: true, followerCount: 2,
    });
    const list = await http().get('/customer/store-follows')
      .set(as('customer')).expect(200);
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.items[0]).toMatchObject({
      available: true, sellerId: SELLER, followerCount: 2,
    });
    // لا هويات متابعين ولا هواتف في أي عرض مجمل.
    const serialized = JSON.stringify(list.body.data);
    expect(serialized).not.toContain('770000001');
    expect(serialized).not.toContain('user-demo-customer');

    const storefront = await http().get('/catalog/sellers/alnoor-demo')
      .expect(200);
    expect(storefront.body.data.followerCount).toBe(2);
    const sellerReport = await http().get('/seller/reports')
      .set(as('seller')).expect(200);
    expect(sellerReport.body.data.followerCount).toBe(2);
    expect(JSON.stringify(sellerReport.body.data)).not.toContain('770000001');
    const adminReport = await http().get('/admin/reports/sellers')
      .set(as('admin')).expect(200);
    const row = adminReport.body.data.sellers
      .find((s: any) => s.sellerId === SELLER);
    expect(row.followerCount).toBe(2);
  });

  it('unfollow is idempotent with explicit result; refollow works; audit unified', async () => {
    await follow(SELLER).expect(201);
    const removed = await unfollow(SELLER).expect(200);
    expect(removed.body.data).toMatchObject({
      following: false, alreadyUnfollowed: false, followerCount: 0,
    });
    const again = await unfollow(SELLER).expect(200);
    expect(again.body.data).toMatchObject({
      following: false, alreadyUnfollowed: true, followerCount: 0,
    });
    expect(await prisma.customerStoreFollowAuditLog.count()).toBe(2);
    const audit = await http()
      .get('/admin/audit?source=store_follow&pageSize=100')
      .set(as('admin')).expect(200);
    expect(audit.body.data.map((i: any) => i.action).sort())
      .toEqual(['store_followed', 'store_unfollowed']);
    await follow(SELLER).expect(201);
    expect(await prisma.customerStoreFollow.count()).toBe(1);
  });

  it('isolation, roles, strict body, suspended and missing seller 404', async () => {
    await http().get('/customer/store-follows').expect(401);
    for (const role of ['seller', 'admin', 'driver']) {
      await http().get('/customer/store-follows').set(as(role)).expect(403);
      await follow(SELLER, role).expect(403);
    }
    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER, extra: 1 }).expect(400);
    await http().post('/customer/store-follows').set(as('customer'))
      .send({}).expect(400);
    await follow('seller-does-not-exist').expect(404);
    await http().get('/customer/store-follows/seller-does-not-exist')
      .set(as('customer')).expect(404);
    await unfollow('seller-does-not-exist').expect(404);

    await follow(SELLER).expect(201);
    // عميل آخر لا يرى متابعة غيره ولا يلغيها.
    const other = await http().get('/customer/store-follows')
      .set(as('customer2')).expect(200);
    expect(other.body.data.items).toEqual([]);
    const otherUnfollow = await unfollow(SELLER, 'customer2').expect(200);
    expect(otherUnfollow.body.data.alreadyUnfollowed).toBe(true);
    expect(await prisma.customerStoreFollow.count()).toBe(1);

    // بائع أُوقف بعد المتابعة: قائمة غير متاحة بلقطة، حالة 404،
    // متابعة جديدة 404، وإلغاء القائمة يبقى ممكناً.
    await prisma.seller.update({
      where: { id: SELLER }, data: { status: 'suspended' },
    });
    const list = await http().get('/customer/store-follows')
      .set(as('customer')).expect(200);
    expect(list.body.data.items[0]).toMatchObject({
      available: false, sellerId: SELLER, followerCount: null,
    });
    expect(list.body.data.items[0].nameAr).toContain('النور');
    expect(list.body.data.items[0]).not.toHaveProperty('cityAr');
    await http().get(`/customer/store-follows/${SELLER}`)
      .set(as('customer')).expect(404);
    await follow(SELLER, 'customer2').expect(404);
    const removed = await unfollow(SELLER).expect(200);
    expect(removed.body.data).toMatchObject({
      following: false, alreadyUnfollowed: false, followerCount: null,
    });
  });

  it('enforces the declared 200 store-follow limit', async () => {
    const customer = await prisma.user.findUniqueOrThrow({
      where: { phone: '+967770000001' }, select: { id: true },
    });
    const sellers = Array.from({ length: 200 }, (_, i) => ({
      id: `seller-b60-limit-${i}`, nameAr: `متجر حد ${i}`,
      nameEn: `Limit Store ${i}`, governorateCode: 'sanaa-city',
      cityAr: 'صنعاء', cityEn: 'Sanaa', isDemo: true,
    }));
    await prisma.seller.createMany({ data: sellers });
    await prisma.customerStoreFollow.createMany({
      data: sellers.map((s) => ({
        customerId: customer.id, sellerId: s.id,
        sellerNameAr: s.nameAr, sellerNameEn: s.nameEn,
      })),
    });
    const res = await follow(SELLER).expect(409);
    expect(res.body.code).toBe('STORE_FOLLOWS_FULL');
    // متابعة قائمة عند الحد تبقى عدم تكرار آمناً لا خطأ.
    const dup = await follow(sellers[0].id).expect(201);
    expect(dup.body.data.alreadyFollowing).toBe(true);
  });

  it('first publish notifies each follower once; edit and republish do not', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER, 'customer2').expect(201);
    const draft = await createProduct('seller', 'draft');
    expect(await eventsOf(draft.id)).toHaveLength(0);

    await publish(draft.id).expect(200);
    const events = await eventsOf(draft.id);
    expect(events).toHaveLength(2);
    expect(new Set(events.map((e) => e.recipientUserId)).size).toBe(2);
    await processOutbox();
    await processOutbox(); // إعادة معالجة بلا ازدواج
    const notes = await notesOf();
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatchObject({
      category: 'seller', priority: 'normal', channel: 'in_app',
      fcmStatus: 'not_configured', deliveryState: 'delivered',
      entityType: 'product', entityId: draft.id,
    });
    expect(notes[0].titleAr).toContain('منتج جديد');
    expect(notes[0].titleEn).toContain('New product');
    expect(notes[0].linkPath).toMatch(/^\/products\/[a-z0-9-]+$/);

    // نشر مكرر وتعديل منشور وإخفاء وإعادة نشر: لا «جديد» ثانٍ.
    await publish(draft.id).expect(200);
    await http().patch(`/seller/products/${draft.id}`).set(as('seller'))
      .send({ nameAr: 'منتج جديد معدّل' }).expect(200);
    await unpublish(draft.id).expect(200);
    await publish(draft.id).expect(200);
    await processOutbox();
    expect(await eventsOf(draft.id)).toHaveLength(2);
    expect(await notesOf()).toHaveLength(2);
  });

  it('create-published notifies; draft and unpublished duplicate do not', async () => {
    await follow(SELLER).expect(201);
    const published = await createProduct('seller', 'published');
    expect(await eventsOf(published.id)).toHaveLength(1);

    const draft = await createProduct('seller', 'draft');
    expect(await eventsOf(draft.id)).toHaveLength(0);
    const copy = await http()
      .post(`/seller/products/${published.id}/duplicate`)
      .set(as('seller')).send({ copyStock: true }).expect(201);
    expect(copy.body.data.status).toBe('draft');
    expect(await eventsOf(copy.body.data.id)).toHaveLength(0);
    // نشر النسخة أول نشر لها كمنتج جديد فعلياً فيُشعَر مرة واحدة.
    await publish(copy.body.data.id).expect(200);
    expect(await eventsOf(copy.body.data.id)).toHaveLength(1);
  });

  it('unfollowed before publish and followed after publish get nothing', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER2, 'customer2').expect(201); // متجر آخر
    const draft = await createProduct('seller', 'draft');
    await unfollow(SELLER).expect(200);
    await publish(draft.id).expect(200);
    expect(await eventsOf(draft.id)).toHaveLength(0);
    await follow(SELLER).expect(201); // بعد النشر: لا أثر رجعي
    await processOutbox();
    expect(await eventsOf(draft.id)).toHaveLength(0);
    expect(await notesOf()).toHaveLength(0);
  });

  it('respects muted category and quiet hours preferences', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER, 'customer2').expect(201);
    await http().put('/notifications/preferences').set(as('customer'))
      .send({ mutedCategories: ['seller'] }).expect(200);
    const adenMinute = (new Date().getUTCHours() * 60
      + new Date().getUTCMinutes() + 180) % 1440;
    await http().put('/notifications/preferences').set(as('customer2'))
      .send({
        quietEnabled: true,
        quietStartMinute: (adenMinute + 1430) % 1440,
        quietEndMinute: (adenMinute + 60) % 1440,
      }).expect(200);
    const draft = await createProduct('seller', 'draft');
    await publish(draft.id).expect(200);
    await processOutbox();
    const notes = await notesOf();
    expect(notes).toHaveLength(2);
    const byUser = new Map(notes.map((n) => [n.userId, n.deliveryState]));
    expect(byUser.get('user-demo-customer')).toBe('suppressed');
    expect(byUser.get('user-demo-customer-2')).toBe('quiet_held');
  });

  it('CSV import: published new and draft-to-published notify once; draft and replay do not', async () => {
    await follow(SELLER).expect(201);
    const row = (sku: string, status: string) =>
      `${sku},منتج استيراد ${sku},Import ${sku},cat-food,وصف تجريبي موسوم,6000,${status},5,,${sku}-V1,عبوة واحدة,One pack,0,8,,true,`;
    const csv = [CSV_HEADER, row('B60-IMP-PUB', 'published'),
      row('B60-IMP-DRAFT', 'draft')].join('\n');
    await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: 'b60-import-001' }).expect(200);
    const pub = await prisma.product.findFirstOrThrow({
      where: { sku: 'B60-IMP-PUB' },
    });
    const draft = await prisma.product.findFirstOrThrow({
      where: { sku: 'B60-IMP-DRAFT' },
    });
    expect(await eventsOf(pub.id)).toHaveLength(1);
    expect(await eventsOf(draft.id)).toHaveLength(0);
    // إعادة الاستيراد بنفس المفتاح لا تكرر.
    const replay = await http().post('/seller/catalog/import')
      .set(as('seller'))
      .send({ csv, idempotencyKey: 'b60-import-001' }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(await eventsOf(pub.id)).toHaveLength(1);
    // استيراد يحوّل المسودة لمنشورة: أول نشر يُشعَر مرة واحدة.
    const csv2 = [CSV_HEADER, row('B60-IMP-DRAFT', 'published')].join('\n');
    await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv: csv2, idempotencyKey: 'b60-import-002' }).expect(200);
    expect(await eventsOf(draft.id)).toHaveLength(1);
    // استيراد منشور يبقى منشوراً: لا ثانٍ.
    const csv3 = [CSV_HEADER, row('B60-IMP-DRAFT', 'published')].join('\n');
    await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv: csv3, idempotencyKey: 'b60-import-003' }).expect(200);
    expect(await eventsOf(draft.id)).toHaveLength(1);
  });

  it('concurrent publish and concurrent follow produce exactly one each', async () => {
    const [a, b] = await Promise.all([follow(SELLER), follow(SELLER)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await prisma.customerStoreFollow.count()).toBe(1);
    expect(await prisma.customerStoreFollowAuditLog.count()).toBe(1);
    const draft = await createProduct('seller', 'draft');
    const [p1, p2] = await Promise.all([
      publish(draft.id), publish(draft.id),
    ]);
    expect([p1.status, p2.status]).not.toContain(500);
    expect(await eventsOf(draft.id)).toHaveLength(1);
    await processOutbox();
    expect(await notesOf()).toHaveLength(1);
  });

  it('concurrent follow/unfollow racing publish never duplicates', async () => {
    await follow(SELLER).expect(201);
    const draft = await createProduct('seller', 'draft');
    await Promise.all([unfollow(SELLER), publish(draft.id)]);
    // سباق متزامن: صفر أو واحد بحسب التسلسل، أبداً اثنان.
    expect((await eventsOf(draft.id)).length).toBeLessThanOrEqual(1);
    const draft2 = await createProduct('seller', 'draft');
    await Promise.all([follow(SELLER, 'customer2'), publish(draft2.id)]);
    const events = await eventsOf(draft2.id);
    expect(events.length).toBeLessThanOrEqual(1);
    expect(new Set(events.map((e) => e.recipientUserId)).size)
      .toBe(events.length);
  });

  it('mid-publish failure rolls back product, claim and events together', async () => {
    await follow(SELLER).expect(201);
    const draft = await createProduct('seller', 'draft');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b60_fail_outbox() RETURNS trigger AS $$
      BEGIN
        IF NEW.event_type = 'store_new_product' THEN
          RAISE EXCEPTION 'b60 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b60_fail_outbox_trg BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION b60_fail_outbox()`);
    try {
      const res = await publish(draft.id);
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b60_fail_outbox_trg ON outbox_events');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b60_fail_outbox()');
    }
    const row = await prisma.product.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(row.status).toBe('draft');
    expect(row.newProductAlertClaimedAt).toBeNull();
    expect(await eventsOf(draft.id)).toHaveLength(0);
    await publish(draft.id).expect(200);
    expect(await eventsOf(draft.id)).toHaveLength(1);
  });

  it('suspended seller cannot publish and followers get nothing', async () => {
    await follow(SELLER).expect(201);
    const draft = await createProduct('seller', 'draft');
    await prisma.seller.update({
      where: { id: SELLER }, data: { status: 'suspended' },
    });
    await publish(draft.id).expect(403);
    expect(await eventsOf(draft.id)).toHaveLength(0);
    const row = await prisma.product.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(row.status).toBe('draft');
    expect(row.newProductAlertClaimedAt).toBeNull();
  });
});
