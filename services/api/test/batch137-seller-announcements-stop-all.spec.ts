import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 137: إيقاف كل إعلانات البائع —
 * نشط ومجدول ومخفي ومنتهٍ وعزل بائع آخر
 * وأدوار وسبب وجسم صارم وتدقيق وعدم
 * تكرار وتزامن وحقن فشل — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
const DAY = 86_400_000;
describe('Seller stop all announcements (batch 137)', () => {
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

  async function seed(kind: string, sellerId = 'seller-alnoor-demo') {
    const now = Date.now();
    const base = {
      id: randomUUID(), sellerId,
      titleAr: 'إعلان اختبار', bodyAr: 'نص إعلان اختبار',
    };
    const data = kind === 'active'
      ? { ...base, status: 'published',
        startsAt: new Date(now - DAY), endsAt: new Date(now + DAY),
        notifiedAt: new Date(now - DAY) }
      : kind === 'scheduled'
        ? { ...base, status: 'published',
          startsAt: new Date(now + DAY), endsAt: new Date(now + 2 * DAY) }
        : kind === 'hidden'
          ? { ...base, status: 'hidden',
            startsAt: new Date(now - DAY), endsAt: new Date(now + DAY),
            hiddenReason: 'إخفاء اختبار', endedAt: new Date(now) }
          : { ...base, status: 'published',
            startsAt: new Date(now - 2 * DAY),
            endsAt: new Date(now - DAY),
            notifiedAt: new Date(now - 2 * DAY) };
    return prisma.sellerAnnouncement.create({ data });
  }
  const stopAll = (body: object = { reason: 'إيقاف اختبار' },
    role = 'seller') =>
    http().post('/seller/announcements/stop-all')
      .set(as(role)).send(body);
  const audits = () => prisma.sellerAnnouncementAuditLog.count({
    where: { action: 'seller_announcement_stopped_all' },
  });
  const statusOf = async (id: string) =>
    (await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id },
    })).status;

  it('ends active, cancels scheduled, skips hidden/expired/other', async () => {
    const active = await seed('active');
    const scheduled = await seed('scheduled');
    const hidden = await seed('hidden');
    const expired = await seed('expired');
    const otherSeller = await prisma.seller.findFirstOrThrow({
      where: { id: { not: 'seller-alnoor-demo' } },
    });
    const other = await seed('active', otherSeller.id);
    const res = await stopAll().expect(200);
    expect(res.body.data).toMatchObject({
      stoppedCount: 2, endedCount: 1, cancelledCount: 1,
      skippedCount: 2, alreadyApplied: false,
    });
    expect(await statusOf(active.id)).toBe('ended');
    expect(await statusOf(scheduled.id)).toBe('cancelled');
    expect(await statusOf(hidden.id)).toBe('hidden');
    expect(await statusOf(expired.id)).toBe('published');
    expect(await statusOf(other.id)).toBe('published');
    expect(await audits()).toBe(2);
    const audit = await prisma.sellerAnnouncementAuditLog
      .findFirstOrThrow({
        where: { action: 'seller_announcement_stopped_all' },
      });
    expect(audit.reason).toBe('إيقاف اختبار');
    const again = await stopAll().expect(200);
    expect(again.body.data).toMatchObject({
      stoppedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
  });

  it('roles, reason, strict body and empty no-op', async () => {
    const empty = await stopAll().expect(200);
    expect(empty.body.data.alreadyApplied).toBe(true);
    const active = await seed('active');
    await stopAll({ reason: 'إيقاف اختبار' }, 'customer').expect(403);
    await stopAll({ reason: 'إيقاف اختبار' }, 'admin').expect(403);
    await stopAll({ reason: 'إيقاف اختبار' }, 'driver').expect(403);
    await http().post('/seller/announcements/stop-all')
      .send({ reason: 'إيقاف اختبار' }).expect(401);
    await stopAll({}).expect(400);
    await stopAll({ reason: 'x' }).expect(400);
    await stopAll({ reason: 'إيقاف اختبار', hacker: true }).expect(400);
    expect(await statusOf(active.id)).toBe('published');
    expect(await audits()).toBe(0);
    const other = await stopAll(
      { reason: 'إيقاف اختبار' }, 'seller2').expect(200);
    expect(other.body.data.stoppedCount).toBe(0);
    expect(await statusOf(active.id)).toBe('published');
  });

  it('concurrent stops affect once with one audit set', async () => {
    await seed('active');
    await seed('scheduled');
    const [a, b] = await Promise.all([stopAll(), stopAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.stoppedCount, b.body.data.stoppedCount].sort())
      .toEqual([0, 2]);
    expect(await audits()).toBe(2);
  });

  it('mid-transaction failure rolls back stops and audits', async () => {
    const active = await seed('active');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b137_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b137 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b137_fail_trigger
      BEFORE INSERT ON seller_announcement_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'seller_announcement_stopped_all')
      EXECUTE FUNCTION b137_fail()`);
    await stopAll().expect(500);
    expect(await statusOf(active.id)).toBe('published');
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b137_fail_trigger ON seller_announcement_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b137_fail()');
    const res = await stopAll().expect(200);
    expect(res.body.data.stoppedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
