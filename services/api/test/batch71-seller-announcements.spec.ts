import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { requiredPermission } from '../src/auth/permissions';
import { resetTestDatabase } from './reset-test-db';

const PHONES = { customer: '770000001', customer2: '770000002', seller: '770000003', admin: '770000004', driver: '770000005', seller2: '770000006' };
describe('Seller announcements (batch 71)', () => {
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
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }) });
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const SELLER_ID = 'seller-alnoor-demo';
  const publish = (role: string, body: object) =>
    http().post('/seller/announcements').set(as(role)).send(body);
  const valid = {
    titleAr: 'وصل جديد', titleEn: 'New arrival',
    bodyAr: 'وصلت دفعة جديدة إلى متجرنا', bodyEn: 'A new batch arrived',
    durationDays: 7,
  };

  it('publishes to current followers once, public view, end idempotent', async () => {
    expect(requiredPermission('GET', '/admin/seller-announcements'))
      .toEqual({ permission: 'sellers:read', shared: false });
    expect(requiredPermission(
      'POST', '/admin/seller-announcements/x/hide'))
      .toEqual({ permission: 'sellers:write', shared: false });

    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER_ID }).expect(201);
    const res = await publish('seller', valid).expect(201);
    const ann = res.body.data.announcement;
    expect(ann.status).toBe('active');
    expect(ann.followerCount).toBe(1);
    expect(ann.notifiedCount).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: ann.id, eventType: 'store_announcement' },
    })).toBe(1);

    // متابع لاحق لا أثر رجعي له.
    await http().post('/customer/store-follows').set(as('customer2'))
      .send({ sellerId: SELLER_ID }).expect(201);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: ann.id, eventType: 'store_announcement' },
    })).toBe(1);

    // نشط واحد فقط.
    await publish('seller', valid).expect(409);

    // عرض عام بلا عدّادات، ومتجر آخر بلا إعلان.
    const pub = await http()
      .get(`/catalog/sellers/${SELLER_ID}/announcement`).expect(200);
    expect(pub.body.data.announcement.titleAr).toBe('وصل جديد');
    expect(pub.body.data.announcement.followerCount).toBeUndefined();
    const none = await http()
      .get('/catalog/sellers/seller-aden-demo/announcement').expect(200);
    expect(none.body.data.announcement).toBeNull();
    await http().get('/catalog/sellers/nope/announcement').expect(404);

    // إنهاء بعدم تكرار وعزل بائع آخر.
    await http().post(`/seller/announcements/${ann.id}/end`)
      .set(as('seller2')).send({}).expect(404);
    const ended = await http().post(`/seller/announcements/${ann.id}/end`)
      .set(as('seller')).send({ expectedVersion: ann.version }).expect(200);
    expect(ended.body.data.alreadyApplied).toBe(false);
    const again = await http().post(`/seller/announcements/${ann.id}/end`)
      .set(as('seller')).send({}).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await prisma.sellerAnnouncementAuditLog.count({
      where: { announcementId: ann.id },
    })).toBe(2);
    const after = await http()
      .get(`/catalog/sellers/${SELLER_ID}/announcement`).expect(200);
    expect(after.body.data.announcement).toBeNull();
  });

  it('strict text, roles, rate limit and admin hide with reason', async () => {
    await publish('seller', { ...valid, bodyAr: 'اتصل 771234567' })
      .expect(400);
    await publish('seller', { ...valid, bodyAr: 'زر https://example.com' })
      .expect(400);
    await publish('seller', { ...valid, durationDays: 15 }).expect(400);
    await publish('seller', { ...valid, extra: 1 }).expect(400);
    await publish('seller', { bodyAr: 'نص بلا عنوان' }).expect(400);
    await publish('customer', valid).expect(403);
    await http().post('/seller/announcements').send(valid).expect(401);

    const res = await publish('seller', valid).expect(201);
    const ann = res.body.data.announcement;
    const list = await http().get('/admin/seller-announcements')
      .set(as('admin')).expect(200);
    expect(list.body.data.counts.active).toBe(1);
    await http().get('/admin/seller-announcements?status=bogus')
      .set(as('admin')).expect(400);
    await http().get('/admin/seller-announcements')
      .set(as('seller')).expect(403);

    await http().post(`/admin/seller-announcements/${ann.id}/hide`)
      .set(as('admin')).send({}).expect(400);
    const hidden = await http()
      .post(`/admin/seller-announcements/${ann.id}/hide`)
      .set(as('admin'))
      .send({ reason: 'محتوى مخالف موثق', expectedVersion: ann.version })
      .expect(200);
    expect(hidden.body.data.announcement.status).toBe('hidden');
    const again = await http()
      .post(`/admin/seller-announcements/${ann.id}/hide`)
      .set(as('admin')).send({ reason: 'سبب آخر موثق' }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await prisma.outboxEvent.count({
      where: {
        aggregateId: ann.id, eventType: 'seller_announcement_hidden',
      },
    })).toBe(1);
    const unified = await http()
      .get('/admin/audit?source=seller_announcement&pageSize=50')
      .set(as('admin')).expect(200);
    expect(JSON.stringify(unified.body)).toContain('محتوى مخالف موثق');
  });

  it('concurrent publishes create one active announcement and one notice set', async () => {
    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER_ID }).expect(201);
    const results = await Promise.all([
      publish('seller', valid),
      publish('seller', { ...valid, titleAr: 'إعلان ثانٍ' }),
      publish('seller', { ...valid, titleAr: 'إعلان ثالث' }),
    ]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await prisma.sellerAnnouncement.count()).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'store_announcement' },
    })).toBe(1);
  });

  it('mid-transaction failure rolls back announcement and notices', async () => {
    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER_ID }).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b71_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b71 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b71_fail_trigger BEFORE INSERT
      ON seller_announcement_audit_log
      FOR EACH ROW EXECUTE FUNCTION b71_fail()`);
    try {
      const failed = await publish('seller', valid);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.sellerAnnouncement.count()).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'store_announcement' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b71_fail_trigger ON seller_announcement_audit_log');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b71_fail()');
    }
    await publish('seller', valid).expect(201);
    expect(await prisma.sellerAnnouncement.count()).toBe(1);
  });
});
