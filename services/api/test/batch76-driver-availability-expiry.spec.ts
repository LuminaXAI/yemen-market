import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = {
  admin: '770000004', driver: '770000005', driver2: '770000007',
};
describe('Driver unavailability expiry notice (batch 76)', () => {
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

  const setAvail = (role: string, body: object) =>
    http().put('/driver/availability').set(as(role)).send(body);
  const runExpiry = () => http()
    .post('/admin/scheduler/jobs/driver_availability_expiry_check/run')
    .set(as('admin'))
    .send({ reason: 'فحص انتهاء عدم إتاحة سائق للاختبار' });
  const expiredCount = () => prisma.outboxEvent.count({
    where: { eventType: 'driver_availability_expired' },
  });
  const expiredAudit = () => prisma.driverAvailabilityAuditLog.count({
    where: { action: 'driver_availability_expired' },
  });
  async function expireDriver(role: string, driverId: string) {
    const until = new Date(Date.now() + 3600_000);
    await setAvail(role, {
      status: 'unavailable', unavailableUntil: until.toISOString(),
    }).expect(200);
    await prisma.driverAvailability.update({
      where: { driverUserId: driverId },
      data: { unavailableUntil: new Date(Date.now() - 60_000) },
    });
  }

  it('expiry notifies driver and delivery admins once, rescan none', async () => {
    await prisma.user.createMany({
      data: [
        {
          id: 'user-b76-support', phone: '+967770000761',
          nameAr: 'دعم اختبار', role: 'admin', adminRole: 'support',
          adminStatus: 'active', isDemo: true,
        },
        {
          id: 'user-b76-ops', phone: '+967770000762',
          nameAr: 'عمليات اختبار', role: 'admin',
          adminRole: 'operations', adminStatus: 'active', isDemo: true,
        },
      ],
    });
    // عمل الجدولة موجود بفاصل 5 دقائق ضمن 14 عملاً (79).
    const jobs = await http().get('/admin/scheduler/jobs')
      .set(as('admin')).expect(200);
    expect(jobs.body.data.jobs).toHaveLength(14);
    const job = jobs.body.data.jobs.find(
      (j: { key: string }) => j.key === 'driver_availability_expiry_check');
    expect(job.intervalMinutes).toBe(5);

    await expireDriver('driver', 'user-demo-driver');
    await runExpiry().expect(200);
    // سائق + مالك + عمليات نشط، لا دعم بلا delivery:read.
    expect(await expiredCount()).toBe(3);
    const rows = await prisma.outboxEvent.findMany({
      where: { eventType: 'driver_availability_expired' },
    });
    expect(rows.map((r) => r.recipientUserId))
      .not.toContain('user-b76-support');
    expect(rows.map((r) => r.recipientRole).sort())
      .toEqual(['admin', 'admin', 'driver']);
    expect(JSON.stringify(rows)).not.toContain('770000005');
    const audit = await prisma.driverAvailabilityAuditLog.findMany({
      where: { action: 'driver_availability_expired' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].actorUserId).toBe('system-scheduler');
    expect(audit[0].actorRole).toBe('system/scheduler');
    expect(audit[0].status).toBe('available');
    const row = await prisma.driverAvailability.findUniqueOrThrow({
      where: { driverUserId: 'user-demo-driver' },
    });
    expect(row.expiryNotifiedKey).toContain(`v${row.version}|`);
    expect(row.expiryNotifiedAt).not.toBeNull();

    // إعادة فحص: لا تكرار.
    await runExpiry().expect(200);
    expect(await expiredCount()).toBe(3);
    expect(await expiredAudit()).toBe(1);

    // تمديد بمدة جديدة ثم انتهاؤها: إشعار جديد.
    await expireDriver('driver', 'user-demo-driver');
    await runExpiry().expect(200);
    expect(await expiredCount()).toBe(6);
    expect(await expiredAudit()).toBe(2);
  });

  it('no notice when changed before check, future, or no end', async () => {
    // غيّر حالته لمتاح قبل الفحص.
    await expireDriver('driver', 'user-demo-driver');
    await setAvail('driver', { status: 'available' }).expect(200);
    // نهاية مستقبلية.
    await setAvail('driver2', {
      status: 'unavailable',
      unavailableUntil: new Date(Date.now() + 3600_000).toISOString(),
    }).expect(200);
    await runExpiry().expect(200);
    expect(await expiredCount()).toBe(0);
    expect(await expiredAudit()).toBe(0);
    // بلا نهاية.
    await setAvail('driver2', { status: 'unavailable' }).expect(200);
    await runExpiry().expect(200);
    expect(await expiredCount()).toBe(0);
    expect(await expiredAudit()).toBe(0);
  });

  it('mid-transaction failure rolls back claim, notice and audit', async () => {
    await expireDriver('driver', 'user-demo-driver');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b76_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b76 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b76_fail_trigger
      BEFORE INSERT ON driver_availability_audit_log
      FOR EACH ROW WHEN (NEW.action = 'driver_availability_expired')
      EXECUTE FUNCTION b76_fail()`);
    const failed = await runExpiry().expect(200);
    // فشل المعالج يُسجَّل في حالة التشغيل لا نجاحاً صامتاً.
    expect(failed.body.data.status).toBe('failed');
    const row = await prisma.driverAvailability.findUniqueOrThrow({
      where: { driverUserId: 'user-demo-driver' },
    });
    expect(row.expiryNotifiedKey).toBeNull();
    expect(row.expiryNotifiedAt).toBeNull();
    expect(await expiredCount()).toBe(0);
    expect(await expiredAudit()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b76_fail_trigger ON driver_availability_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b76_fail()');
    // بعد إزالة الفشل ينجح الفحص مرة واحدة.
    await runExpiry().expect(200);
    expect(await expiredCount()).toBe(2);
    expect(await expiredAudit()).toBe(1);
  });

  it('expiry with database microsecond precision still claims', async () => {
    await expireDriver('driver', 'user-demo-driver');
    await prisma.$executeRawUnsafe(
      "UPDATE driver_availability SET unavailable_until = "
      + "now() - interval '1 minute' WHERE driver_user_id = "
      + "'user-demo-driver'");
    await runExpiry().expect(200);
    expect(await expiredCount()).toBe(2);
    expect(await expiredAudit()).toBe(1);
  });

  it('concurrent checks notify once', async () => {
    await expireDriver('driver', 'user-demo-driver');
    const results = await Promise.all([
      runExpiry(), runExpiry(), runExpiry(),
    ]);
    // تشغيلات جدولة متزامنة قد تُرفض/تُتخطى بقفل العمل؛
    // الثابت إشعار وتدقيق واحد مهما كانت النتائج.
    expect(results.some((r) => r.status === 200)).toBe(true);
    // من أعاد التشغيل النشط ينتظر اكتماله؛ ثم فحص أخير بلا تكرار.
    for (let i = 0; i < 20 && (await expiredCount()) === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
    }
    await runExpiry().expect(200);
    expect(await expiredCount()).toBe(2);
    expect(await expiredAudit()).toBe(1);
  });
});
