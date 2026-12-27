import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 138: حذف الإشعارات المؤرشفة —
 * فئة اختيارية ومحتجَز وغير مؤرشف وعزل
 * حساب وأدوار وجسم صارم وتدقيق بعدّاد
 * وعدم تكرار وتزامن وحقن فشل rollback
 * — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Delete archived notifications (batch 138)', () => {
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

  async function seed(opts: {
    userId?: string; category?: string; archived?: boolean;
    held?: boolean;
  } = {}) {
    return prisma.notification.create({
      data: {
        id: randomUUID(),
        userId: opts.userId ?? 'user-demo-customer',
        role: 'customer', type: 'test_notice',
        category: opts.category ?? 'order',
        titleAr: 'إشعار اختبار', titleEn: 'Test notice',
        archivedAt: opts.archived === false ? null : new Date(),
        deliveryState: opts.held ? 'quiet_held' : 'delivered',
        availableAt: opts.held
          ? new Date(Date.now() + 86_400_000) : null,
      },
    });
  }
  const del = (body: object = {}, role = 'customer') =>
    http().delete('/notifications/archived').set(as(role)).send(body);
  const audits = () => prisma.notificationAuditLog.count({
    where: { action: 'notifications_archived_deleted_all' },
  });
  const exists = async (id: string) =>
    (await prisma.notification.count({ where: { id } })) === 1;

  it('deletes archived only, held/unarchived/other stay, audit counts', async () => {
    const a = await seed();
    const b = await seed({ category: 'support' });
    const unarchived = await seed({ archived: false });
    const held = await seed({ held: true });
    const other = await seed({ userId: 'user-demo-customer-2' });
    const byCategory = await del({ category: 'support' }).expect(200);
    expect(byCategory.body.data).toMatchObject({
      deleted: 1, alreadyApplied: false,
    });
    expect(await exists(b.id)).toBe(false);
    expect(await exists(a.id)).toBe(true);
    const res = await del().expect(200);
    expect(res.body.data).toMatchObject({
      deleted: 1, alreadyApplied: false,
    });
    expect(await exists(a.id)).toBe(false);
    expect(await exists(unarchived.id)).toBe(true);
    expect(await exists(held.id)).toBe(true);
    expect(await exists(other.id)).toBe(true);
    expect(await audits()).toBe(2);
    const audit = await prisma.notificationAuditLog.findFirstOrThrow({
      where: { action: 'notifications_archived_deleted_all' },
      orderBy: { seq: 'desc' },
    });
    expect(audit.metadata).toMatchObject({ deleted: 1, category: null });
    const again = await del().expect(200);
    expect(again.body.data).toMatchObject({
      deleted: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
  });

  it('all roles own only, strict body, category and empty no-op', async () => {
    const empty = await del().expect(200);
    expect(empty.body.data.alreadyApplied).toBe(true);
    const mine = await seed();
    await http().delete('/notifications/archived')
      .send({}).expect(401);
    await del({ hacker: true }).expect(400);
    await del({ category: 'nope' }).expect(400);
    expect(await exists(mine.id)).toBe(true);
    for (const role of ['seller', 'admin', 'driver', 'customer2']) {
      const res = await del({}, role).expect(200);
      expect(res.body.data.deleted).toBe(0);
    }
    expect(await exists(mine.id)).toBe(true);
    expect(await audits()).toBe(0);
  });

  it('concurrent deletes affect once with one audit', async () => {
    await seed();
    await seed();
    const [a, b] = await Promise.all([del(), del()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deleted, b.body.data.deleted].sort())
      .toEqual([0, 2]);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back delete and audit', async () => {
    const mine = await seed();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b138_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b138 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b138_fail_trigger
      BEFORE INSERT ON notification_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'notifications_archived_deleted_all')
      EXECUTE FUNCTION b138_fail()`);
    await del().expect(500);
    expect(await exists(mine.id)).toBe(true);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b138_fail_trigger ON notification_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b138_fail()');
    const res = await del().expect(200);
    expect(res.body.data.deleted).toBe(1);
    expect(await audits()).toBe(1);
  });
});
