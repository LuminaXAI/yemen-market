import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 83: كتم إشعارات متجر متابَع دون إلغاء المتابعة —
 * يوقف إشعاري منتج جديد وإعلان متجر لهذا العميل وحده مع
 * بقاء المتابعة والعدد، بلا أثر رجعي عند إلغاء الكتم،
 * وسباق كتم/نشر حتمي بقفل المتابعة، وحقن فشل rollback —
 * على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004',
};
const SELLER = 'seller-alnoor-demo';
describe('Store follow notifications mute (batch 83)', () => {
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

  const follow = (role = 'customer') =>
    http().post('/customer/store-follows').set(as(role))
      .send({ sellerId: SELLER });
  const mute = (muted: unknown, role = 'customer') =>
    http().patch(`/customer/store-follows/${SELLER}`).set(as(role))
      .send({ notificationsMuted: muted });
  let seq = 0;
  async function publishProduct() {
    seq++;
    const sku = `B83-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج كتم ${seq}`,
        nameEn: `Mute Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
        priceYer: 7000, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 10, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const productEvents = (productId: string) => prisma.outboxEvent.findMany({
    where: { aggregateId: productId, eventType: 'store_new_product' },
  });
  const auditCount = (action: string) =>
    prisma.customerStoreFollowAuditLog.count({ where: { action } });

  it('mute and unmute idempotent, exposed in list/status, isolation', async () => {
    await follow().expect(201);
    const res = await mute(true).expect(200);
    expect(res.body.data).toMatchObject({
      sellerId: SELLER, following: true, notificationsMuted: true,
      alreadyApplied: false, followerCount: 1,
    });
    const again = await mute(true).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await auditCount('store_follow_muted')).toBe(1);

    const list = await http().get('/customer/store-follows')
      .set(as('customer')).expect(200);
    expect(list.body.data.items[0].notificationsMuted).toBe(true);
    expect(list.body.data.items[0].followerCount).toBe(1);
    const status = await http().get(`/customer/store-follows/${SELLER}`)
      .set(as('customer')).expect(200);
    expect(status.body.data).toMatchObject({
      following: true, notificationsMuted: true, followerCount: 1,
    });

    // عميل آخر لا يتابع: 404؛ أدوار خاطئة وبلا دخول وجسم صارم.
    await mute(true, 'customer2').expect(404);
    await mute(true, 'seller').expect(403);
    await http().patch(`/customer/store-follows/${SELLER}`)
      .send({ notificationsMuted: true }).expect(401);
    await mute('yes').expect(400);
    await http().patch(`/customer/store-follows/${SELLER}`)
      .set(as('customer')).send({ muted: true }).expect(400);

    const un = await mute(false).expect(200);
    expect(un.body.data).toMatchObject({
      notificationsMuted: false, alreadyApplied: false,
    });
    expect(await auditCount('store_follow_unmuted')).toBe(1);
    const row = await prisma.customerStoreFollow.findFirstOrThrow();
    expect(row.notificationsMutedAt).toBeNull();
  });

  it('muted follower gets no product or announcement notice; count stays', async () => {
    await follow('customer').expect(201);
    await follow('customer2').expect(201);
    await mute(true, 'customer').expect(200);

    const product = await publishProduct();
    const events = await productEvents(product.id);
    expect(events.map((e) => e.recipientUserId)).toEqual([
      'user-demo-customer-2',
    ]);

    const ann = await http().post('/seller/announcements')
      .set(as('seller')).send({
        titleAr: 'وصل جديد', titleEn: 'New arrival',
        bodyAr: 'وصلت دفعة جديدة إلى متجرنا',
        bodyEn: 'A new batch arrived', durationDays: 7,
      }).expect(201);
    expect(ann.body.data.announcement.followerCount).toBe(2);
    expect(ann.body.data.announcement.notifiedCount).toBe(1);
    const annEvents = await prisma.outboxEvent.findMany({
      where: { eventType: 'store_announcement' },
    });
    expect(annEvents.map((e) => e.recipientUserId)).toEqual([
      'user-demo-customer-2',
    ]);

    // إلغاء الكتم بلا أثر رجعي، والمنتج التالي يُشعَر به.
    await mute(false, 'customer').expect(200);
    expect(await productEvents(product.id)).toHaveLength(1);
    const product2 = await publishProduct();
    expect((await productEvents(product2.id))
      .map((e) => e.recipientUserId).sort()).toEqual([
      'user-demo-customer', 'user-demo-customer-2',
    ]);
  });

  it('scheduled announcement activation respects mute at activation', async () => {
    await follow('customer').expect(201);
    await follow('customer2').expect(201);
    const ann = await http().post('/seller/announcements')
      .set(as('seller')).send({
        titleAr: 'إعلان مجدول', titleEn: 'Scheduled announcement',
        bodyAr: 'يبدأ قريباً في متجرنا', bodyEn: 'Starting soon',
        durationDays: 7,
        startsAt: new Date(Date.now() + 3600_000).toISOString(),
      }).expect(201);
    // كتم بعد الجدولة وقبل التفعيل يحكم لحظة التفعيل.
    await mute(true, 'customer').expect(200);
    await prisma.sellerAnnouncement.update({
      where: { id: ann.body.data.announcement.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await http()
      .post('/admin/scheduler/jobs/seller_announcements_due/run')
      .set(as('admin'))
      .send({ reason: 'تفعيل إعلان مجدول مع كتم متابع' }).expect(200);
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann.body.data.announcement.id },
    });
    expect(row.followerCount).toBe(2);
    expect(row.notifiedCount).toBe(1);
    const events = await prisma.outboxEvent.findMany({
      where: { eventType: 'store_announcement' },
    });
    expect(events.map((e) => e.recipientUserId)).toEqual([
      'user-demo-customer-2',
    ]);
  });

  it('concurrent mutes one audit; mute racing publish one outcome', async () => {
    await follow('customer').expect(201);
    const results = await Promise.all([
      mute(true), mute(true), mute(true),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.filter(
      (r) => r.body.data.alreadyApplied === false)).toHaveLength(1);
    expect(await auditCount('store_follow_muted')).toBe(1);

    await mute(false).expect(200);
    const [muteRes, product] = await Promise.all([
      mute(true),
      publishProduct(),
    ]);
    expect(muteRes.status).toBe(200);
    const events = await productEvents(product.id);
    // إما التزم الكتم أولاً فلا إشعار، أو النشر أولاً
    // فإشعار واحد — لا تكرار في أي حال.
    expect(events.length).toBeLessThanOrEqual(1);
    const row = await prisma.customerStoreFollow.findFirstOrThrow();
    expect(row.notificationsMuted).toBe(true);
  });

  it('mid-transaction failure rolls back mute and audit', async () => {
    await follow('customer').expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b83_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b83 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b83_fail_trigger
      BEFORE INSERT ON customer_store_follow_audit_log
      FOR EACH ROW WHEN (NEW.action = 'store_follow_muted')
      EXECUTE FUNCTION b83_fail()`);
    await mute(true).expect(500);
    const row = await prisma.customerStoreFollow.findFirstOrThrow();
    expect(row.notificationsMuted).toBe(false);
    expect(await auditCount('store_follow_muted')).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b83_fail_trigger ON customer_store_follow_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b83_fail()');
    await mute(true).expect(200);
    expect(await auditCount('store_follow_muted')).toBe(1);
  });
});
