import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 143: نسخ البائع إعلانه المنتهي أو
 * الملغي مجدولاً مستقبلياً — بلا إشعار قبل
 * البدء وعزل وأدوار وجسم صارم وحدود
 * وتزامن وحقن فشل rollback
 * — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Seller announcement duplicate (batch 143)', () => {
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

  const publish = (role = 'seller', extra: object = {}) =>
    http().post('/seller/announcements').set(as(role)).send({
      titleAr: 'عرض موسمي', titleEn: 'Seasonal offer',
      bodyAr: 'خصومات الموسم في متجرنا', bodyEn: 'Season discounts',
      durationDays: 5, ...extra,
    });
  const duplicate = (id: string, body: object, role = 'seller') =>
    http().post(`/seller/announcements/${id}/duplicate`)
      .set(as(role)).send(body);
  const future = (days: number) =>
    new Date(Date.now() + days * 86400_000).toISOString();
  const audits = () => prisma.sellerAnnouncementAuditLog.count({
    where: { action: 'seller_announcement_duplicated' },
  });
  async function endedSource(): Promise<string> {
    const res = await publish().expect(201);
    const id = res.body.data.announcement.id as string;
    await http().post(`/seller/announcements/${id}/end`)
      .set(as('seller')).send({}).expect(200);
    return id;
  }

  it('duplicates ended announcement as scheduled, no notice yet, resend 409', async () => {
    const sourceId = await endedSource();
    const startsAt = future(2);
    const res = await duplicate(sourceId, {
      startsAt, reason: 'تجديد إعلان موسمي',
    }).expect(201);
    const copy = res.body.data.announcement;
    expect(copy).toMatchObject({
      titleAr: 'عرض موسمي', titleEn: 'Seasonal offer',
      bodyAr: 'خصومات الموسم في متجرنا', status: 'scheduled',
      followerCount: 0, notifiedCount: 0,
    });
    expect(copy.id).not.toBe(sourceId);
    expect(copy.startsAt).toBe(startsAt);
    // مدة المصدر 5 أيام تُنسخ افتراضياً.
    expect(Date.parse(copy.endsAt) - Date.parse(copy.startsAt))
      .toBe(5 * 86400_000);
    expect(res.body.data.sourceId).toBe(sourceId);
    // لا إشعار للنسخة قبل بدئها.
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: copy.id },
    })).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.sellerAnnouncementAuditLog
      .findFirstOrThrow({
        where: { action: 'seller_announcement_duplicated' },
      });
    expect(audit.announcementId).toBe(copy.id);
    expect(JSON.stringify(audit)).not.toContain('خصومات الموسم');
    // إعادة الإرسال: مجدول قائم 409 بلا نسخة أو تدقيق ثانٍ.
    await duplicate(sourceId, { startsAt: future(3) }).expect(409);
    expect(await prisma.sellerAnnouncement.count({
      where: { titleAr: 'عرض موسمي' },
    })).toBe(2);
    expect(await audits()).toBe(1);
  });

  it('isolation, roles, strict body, bounds, active/hidden source 409', async () => {
    const sourceId = await endedSource();
    await duplicate(sourceId, { startsAt: future(1) }, 'seller2')
      .expect(404);
    await duplicate('ann-nope', { startsAt: future(1) }).expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await duplicate(sourceId, { startsAt: future(1) }, role)
        .expect(403);
    }
    await http().post(`/seller/announcements/${sourceId}/duplicate`)
      .send({ startsAt: future(1) }).expect(401);
    await duplicate(sourceId, {}).expect(400);
    await duplicate(sourceId, { startsAt: future(-1) }).expect(400);
    await duplicate(sourceId, { startsAt: future(15) }).expect(400);
    await duplicate(sourceId, { startsAt: 'not-a-date' }).expect(400);
    await duplicate(sourceId, {
      startsAt: future(1), durationDays: 0,
    }).expect(400);
    await duplicate(sourceId, {
      startsAt: future(1), durationDays: 15,
    }).expect(400);
    await duplicate(sourceId, {
      startsAt: future(1), reason: 'x',
    }).expect(400);
    await duplicate(sourceId, {
      startsAt: future(1), hacker: true,
    }).expect(400);
    expect(await audits()).toBe(0);
    // مصدر نشط لا يُنسخ، وبعد إخفاء إدارة لا يُنسخ صوناً للإشراف.
    const active = await publish().expect(201);
    const activeId = active.body.data.announcement.id as string;
    await duplicate(activeId, { startsAt: future(1) }).expect(409);
    await http().post(`/admin/seller-announcements/${activeId}/hide`)
      .set(as('admin')).send({ reason: 'مخالفة سياسة الإعلانات' })
      .expect(200);
    await duplicate(activeId, { startsAt: future(1) }).expect(409);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const sourceId = await endedSource();
    const [a, b] = await Promise.all([
      duplicate(sourceId, { startsAt: future(2) }),
      duplicate(sourceId, { startsAt: future(2) }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.sellerAnnouncement.count({
      where: { status: 'published', startsAt: { gt: new Date() } },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    const sourceId = await endedSource();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b143_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b143 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b143_fail_trigger
      BEFORE INSERT ON seller_announcement_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'seller_announcement_duplicated')
      EXECUTE FUNCTION b143_fail()`);
    await duplicate(sourceId, { startsAt: future(2) }).expect(500);
    expect(await prisma.sellerAnnouncement.count({
      where: { status: 'published', startsAt: { gt: new Date() } },
    })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b143_fail_trigger ON seller_announcement_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b143_fail()');
    await duplicate(sourceId, { startsAt: future(2) }).expect(201);
    expect(await audits()).toBe(1);
  });
});
