import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 80: إشعار انتهاء إعلان متجر نشط للبائع داخلياً
 * مرة واحدة بمطالبة ذرية وجدولة، بلا إشعار لملغي/مخفي/
 * منهى/منتهٍ قبل التفعيل، وتدقيق نظام وحقن فشل rollback
 * — على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  seller2: '770000006', admin: '770000004',
};
const HOUR = 3600_000;
describe('Store announcement expiry notice (batch 80)', () => {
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

  const publish = (role: string, body: object) =>
    http().post('/seller/announcements').set(as(role)).send(body);
  const valid = {
    titleAr: 'عرض الأسبوع', titleEn: 'Weekly offer',
    bodyAr: 'عرضنا هذا الأسبوع في المتجر',
    bodyEn: 'Our offer this week', durationDays: 2,
  };
  const runDue = () => http()
    .post('/admin/scheduler/jobs/seller_announcements_due/run')
    .set(as('admin'))
    .send({ reason: 'تفعيل وانتهاء إعلانات للاختبار' });
  const expiryNotices = () => prisma.outboxEvent.findMany({
    where: { eventType: 'seller_announcement_expired' },
  });
  const expiryAudits = () => prisma.sellerAnnouncementAuditLog.count({
    where: { action: 'seller_announcement_expired' },
  });
  async function expire(id: string) {
    await prisma.sellerAnnouncement.update({
      where: { id },
      data: {
        startsAt: new Date(Date.now() - 2 * HOUR),
        endsAt: new Date(Date.now() - HOUR),
      },
    });
  }

  it('active announcement expiry notifies seller once, rescan none, can publish again', async () => {
    const res = await publish('seller', valid).expect(201);
    const id = res.body.data.announcement.id as string;
    expect(res.body.data.announcement.expiryNotifiedAt).toBeNull();
    // قبل الانتهاء: لا إشعار.
    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(0);

    await expire(id);
    const run = await runDue().expect(200);
    expect(run.body.data.result.expired).toBe(1);
    const notices = await expiryNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0].recipientUserId).toBe('user-demo-seller');
    expect(notices[0].recipientRole).toBe('seller');
    expect(JSON.stringify(notices)).not.toContain('770000003');
    const audits = await prisma.sellerAnnouncementAuditLog.findMany({
      where: { action: 'seller_announcement_expired' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorUserId).toBe('system-scheduler');
    expect(audits[0].actorRole).toBe('system/scheduler');
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id },
    });
    expect(row.expiryNotifiedAt).not.toBeNull();

    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(1);
    expect(await expiryAudits()).toBe(1);
    // مكان الإعلان الواحد حر بعد الانتهاء.
    await publish('seller', valid).expect(201);
  });

  it('scheduled activated then expired notifies; expired before activation never', async () => {
    const startsAt = new Date(Date.now() + HOUR).toISOString();
    const res = await publish('seller', { ...valid, startsAt })
      .expect(201);
    const id = res.body.data.announcement.id as string;
    // انتهى قبل أي تفعيل: لا إشعار انتهاء ولا تفعيل رجعي.
    await expire(id);
    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(0);
    expect(await expiryAudits()).toBe(0);
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id },
    });
    expect(row.notifiedAt).toBeNull();
    expect(row.expiryNotifiedAt).toBeNull();

    // مجدول آخر يُفعَّل عند بدئه ثم ينتهي: إشعار واحد.
    const res2 = await publish('seller', {
      ...valid,
      startsAt: new Date(Date.now() + HOUR).toISOString(),
    }).expect(201);
    const id2 = res2.body.data.announcement.id as string;
    await prisma.sellerAnnouncement.update({
      where: { id: id2 },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(0);
    await expire(id2);
    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(1);
    expect(await expiryAudits()).toBe(1);
  });

  it('cancelled, hidden and seller-ended announcements get no expiry notice', async () => {
    // ملغي قبل البدء ثم مرّت نافذته.
    const cancelled = await publish('seller', {
      ...valid,
      startsAt: new Date(Date.now() + HOUR).toISOString(),
    }).expect(201);
    const cancelledId = cancelled.body.data.announcement.id as string;
    await http().post(`/seller/announcements/${cancelledId}/cancel`)
      .set(as('seller'))
      .send({ expectedVersion: cancelled.body.data.announcement.version })
      .expect(200);
    await expire(cancelledId);

    // نشط أخفته الإدارة ثم مرّت نافذته.
    const hidden = await publish('seller', valid).expect(201);
    const hiddenId = hidden.body.data.announcement.id as string;
    await http().post(`/admin/seller-announcements/${hiddenId}/hide`)
      .set(as('admin'))
      .send({ reason: 'إخفاء إداري موثق للاختبار' }).expect(200);
    await expire(hiddenId);

    // نشط أنهاه بائعه (بائع ثانٍ) ثم مرّت نافذته.
    const ended = await publish('seller2', valid).expect(201);
    const endedId = ended.body.data.announcement.id as string;
    await http().post(`/seller/announcements/${endedId}/end`)
      .set(as('seller2')).send({}).expect(200);
    await expire(endedId);

    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(0);
    expect(await expiryAudits()).toBe(0);
  });

  it('mid-transaction failure rolls back claim, notice and audit', async () => {
    const res = await publish('seller', valid).expect(201);
    const id = res.body.data.announcement.id as string;
    await expire(id);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b80_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b80 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b80_fail_trigger
      BEFORE INSERT ON seller_announcement_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'seller_announcement_expired')
      EXECUTE FUNCTION b80_fail()`);
    const failed = await runDue().expect(200);
    expect(failed.body.data.status).toBe('failed');
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id },
    });
    expect(row.expiryNotifiedAt).toBeNull();
    expect(await expiryNotices()).toHaveLength(0);
    expect(await expiryAudits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b80_fail_trigger ON seller_announcement_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b80_fail()');
    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(1);
    expect(await expiryAudits()).toBe(1);
  });

  it('concurrent checks notify once; wrong roles cannot run the job', async () => {
    const res = await publish('seller', valid).expect(201);
    const id = res.body.data.announcement.id as string;
    await expire(id);
    await http()
      .post('/admin/scheduler/jobs/seller_announcements_due/run')
      .set(as('customer'))
      .send({ reason: 'محاولة عميل' }).expect(403);
    await http()
      .post('/admin/scheduler/jobs/seller_announcements_due/run')
      .send({ reason: 'بلا دخول' }).expect(401);
    const results = await Promise.all([runDue(), runDue(), runDue()]);
    expect(results.some((r) => r.status === 200)).toBe(true);
    for (let i = 0;
      i < 20 && (await expiryNotices()).length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
    }
    await runDue().expect(200);
    expect(await expiryNotices()).toHaveLength(1);
    expect(await expiryAudits()).toBe(1);
  });
});
