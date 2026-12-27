import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', seller2: '770000006',
};
describe('Scheduled store announcements (batch 74)', () => {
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

  const SELLER_ID = 'seller-alnoor-demo';
  const publish = (role: string, body: object) =>
    http().post('/seller/announcements').set(as(role)).send(body);
  const valid = {
    titleAr: 'عرض مجدول', titleEn: 'Scheduled offer',
    bodyAr: 'يبدأ عرضنا قريباً في المتجر',
    bodyEn: 'Our offer starts soon',
    durationDays: 3,
  };
  const follow = (role: string) => http()
    .post('/customer/store-follows').set(as(role))
    .send({ sellerId: SELLER_ID }).expect(201);
  const runDue = () => http()
    .post('/admin/scheduler/jobs/seller_announcements_due/run')
    .set(as('admin'))
    .send({ reason: 'تفعيل إعلانات مجدولة مستحقة للاختبار' })
    .expect(200);
  const outboxCount = (id: string) => prisma.outboxEvent.count({
    where: { aggregateId: id, eventType: 'store_announcement' },
  });

  it('scheduled announcement hides until start, then notifies once', async () => {
    await follow('customer');
    const startsAt = new Date(Date.now() + 3600_000).toISOString();
    const res = await publish('seller', { ...valid, startsAt })
      .expect(201);
    const ann = res.body.data.announcement;
    expect(ann.status).toBe('scheduled');
    expect(ann.notifiedAt).toBeNull();
    expect(ann.followerCount).toBe(0);
    expect(await outboxCount(ann.id)).toBe(0);

    // لا يظهر عاماً قبل بدئه، ولا إعلان ثانٍ معه.
    const pub = await http()
      .get(`/catalog/sellers/${SELLER_ID}/announcement`).expect(200);
    expect(pub.body.data.announcement).toBeNull();
    await publish('seller', valid).expect(409);
    await publish('seller', {
      ...valid,
      startsAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
    }).expect(409);

    // قائمة إدارة بفلتر مجدول.
    const adminList = await http()
      .get('/admin/seller-announcements?status=scheduled')
      .set(as('admin')).expect(200);
    expect(adminList.body.data.counts.scheduled).toBe(1);
    expect(adminList.body.data.items).toHaveLength(1);

    // تشغيل التفعيل قبل البدء: لا شيء.
    await runDue();
    expect(await outboxCount(ann.id)).toBe(0);

    // متابع ينضم قبل البدء يصله الإشعار؛ من يلغي قبل البدء لا.
    await follow('customer2');
    // محاكاة مرور وقت البدء.
    await prisma.sellerAnnouncement.update({
      where: { id: ann.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    const pub2 = await http()
      .get(`/catalog/sellers/${SELLER_ID}/announcement`).expect(200);
    expect(pub2.body.data.announcement.titleAr).toBe('عرض مجدول');

    await runDue();
    expect(await outboxCount(ann.id)).toBe(2);
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann.id },
    });
    expect(row.notifiedAt).not.toBeNull();
    expect(row.followerCount).toBe(2);
    expect(row.notifiedCount).toBe(2);

    // إعادة التفعيل لا تكرار.
    await runDue();
    expect(await outboxCount(ann.id)).toBe(2);
    const audits = await prisma.sellerAnnouncementAuditLog.findMany({
      where: { announcementId: ann.id }, orderBy: { seq: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'seller_announcement_scheduled',
      'seller_announcement_activated',
    ]);
    expect(audits[1].actorUserId).toBe('system-scheduler');
  });

  it('strict startsAt, end scheduled, expired-before-start never notifies', async () => {
    await publish('seller', {
      ...valid, startsAt: new Date(Date.now() - 1000).toISOString(),
    }).expect(400);
    await publish('seller', {
      ...valid,
      startsAt: new Date(Date.now() + 15 * 24 * 3600_000).toISOString(),
    }).expect(400);
    await publish('seller', { ...valid, startsAt: 'not-a-date' })
      .expect(400);
    await publish('seller', { ...valid, startsAt: 123 }).expect(400);

    await follow('customer');
    const res = await publish('seller', {
      ...valid,
      startsAt: new Date(Date.now() + 3600_000).toISOString(),
    }).expect(201);
    const ann = res.body.data.announcement;
    // إنهاء مجدول قبل بدئه بعدم تكرار ولا إشعار.
    const ended = await http()
      .post(`/seller/announcements/${ann.id}/end`).set(as('seller'))
      .send({ expectedVersion: ann.version }).expect(200);
    expect(ended.body.data.alreadyApplied).toBe(false);
    await prisma.sellerAnnouncement.update({
      where: { id: ann.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await runDue();
    expect(await outboxCount(ann.id)).toBe(0);

    // إعلان انتهى قبل تفعيله (توقف جدولة) لا إشعار رجعي.
    const res2 = await publish('seller', {
      ...valid,
      startsAt: new Date(Date.now() + 3600_000).toISOString(),
    }).expect(201);
    const ann2 = res2.body.data.announcement;
    await prisma.sellerAnnouncement.update({
      where: { id: ann2.id },
      data: {
        startsAt: new Date(Date.now() - 2 * 3600_000),
        endsAt: new Date(Date.now() - 3600_000),
      },
    });
    await runDue();
    expect(await outboxCount(ann2.id)).toBe(0);
    const mine = await http().get('/seller/announcements')
      .set(as('seller')).expect(200);
    expect(mine.body.data.items[0].status).toBe('expired');
  });

  it('concurrent activation notifies once; failure rolls back claim', async () => {
    await follow('customer');
    const res = await publish('seller', {
      ...valid,
      startsAt: new Date(Date.now() + 3600_000).toISOString(),
    }).expect(201);
    const ann = res.body.data.announcement;
    await prisma.sellerAnnouncement.update({
      where: { id: ann.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });

    // حقن فشل على تدقيق التفعيل: المطالبة والإشعار يتراجعان.
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b74_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'seller_announcement_activated' THEN
          RAISE EXCEPTION 'b74 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b74_fail_trigger BEFORE INSERT
      ON seller_announcement_audit_log
      FOR EACH ROW EXECUTE FUNCTION b74_fail()`);
    try {
      const failed = await http()
        .post('/admin/scheduler/jobs/seller_announcements_due/run')
        .set(as('admin'))
        .send({ reason: 'تفعيل مع حقن فشل للاختبار' });
      // تشغيل الجدولة يسجل الفشل ولا ينجح صامتاً.
      expect([200, 500]).toContain(failed.status);
      const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
        where: { id: ann.id },
      });
      expect(row.notifiedAt).toBeNull();
      expect(await outboxCount(ann.id)).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b74_fail_trigger ON seller_announcement_audit_log');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b74_fail()');
    }

    const runs = await Promise.all([runDue(), runDue(), runDue()]);
    for (const r of runs) expect(r.status).toBe(200);
    expect(await outboxCount(ann.id)).toBe(1);
    expect(await prisma.sellerAnnouncementAuditLog.count({
      where: {
        announcementId: ann.id,
        action: 'seller_announcement_activated',
      },
    })).toBe(1);
  });
});
