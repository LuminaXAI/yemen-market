import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 112: تعليم كل الإشعارات الظاهرة غير
 * المؤرشفة غير مقروءة — عزل حساب وأدوار وجسم
 * صارم وفئة وعدم تكرار عند الفراغ وتدقيق
 * بعدّاد وبقاء الأرشفة والمؤرشف والمحتجَز لا
 * يُمسّان وتزامن وحقن فشل rollback — PostgreSQL
 * معزول. داخلي فقط بلا SMS/FCM.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Notifications unread all (batch 112)', () => {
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
    await prisma.notification.deleteMany();
    await prisma.notificationAuditLog.deleteMany();
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const userOf = (role: string) => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  async function seed(
    role: string,
    opts: {
      category?: string; archived?: boolean; read?: boolean;
      deliveryState?: string;
    } = {},
  ) {
    const user = await userOf(role);
    const now = new Date();
    return prisma.notification.create({
      data: {
        id: randomUUID(), userId: user.id,
        role: role === 'customer2' ? 'customer' : role,
        type: 'order_status_changed',
        titleAr: 'إشعار تجريبي موسوم', titleEn: 'Demo notification',
        category: opts.category ?? 'order',
        deliveryState: opts.deliveryState ?? 'delivered',
        availableAt: opts.deliveryState === 'quiet_held'
          ? new Date(now.getTime() + 3_600_000) : null,
        archivedAt: opts.archived ? now : null,
        readAt: opts.read === false ? null : now,
        createdAt: new Date(now.getTime() - 60_000),
      },
    });
  }
  const unreadAll = (body: object = {}, role = 'customer') =>
    http().post('/notifications/unread-all').set(as(role)).send(body);
  const audits = () => prisma.notificationAuditLog.count({
    where: { action: 'notifications_unread_all' },
  });
  const readCount = async (role = 'customer') => {
    const user = await userOf(role);
    return prisma.notification.count({
      where: { userId: user.id, readAt: { not: null } },
    });
  };

  it('marks visible unarchived read as unread, archive kept, repeat no-op', async () => {
    await seed('customer');
    await seed('customer', { category: 'payment' });
    await seed('customer', { read: false });
    await seed('customer', { archived: true });
    await seed('customer', { deliveryState: 'quiet_held' });
    const res = await unreadAll().expect(200);
    expect(res.body.data).toMatchObject({
      updated: 2, alreadyApplied: false, unreadCount: 3,
    });
    // المؤرشف والمحتجَز بهدوء باقيان مقروءين لا يُمسّان.
    expect(await readCount()).toBe(2);
    const rows = await prisma.notification.findMany({
      orderBy: { seq: 'asc' },
      select: { archivedAt: true, readAt: true, deliveryState: true },
    });
    expect(rows[0].readAt).toBeNull();
    expect(rows[0].archivedAt).toBeNull();
    expect(rows[1].readAt).toBeNull();
    expect(rows[3].archivedAt).not.toBeNull();
    expect(rows[3].readAt).not.toBeNull();
    expect(await audits()).toBe(1);
    const audit = await prisma.notificationAuditLog.findFirstOrThrow({
      where: { action: 'notifications_unread_all' },
    });
    expect(audit.metadata).toMatchObject({ updated: 2, category: null });
    expect(JSON.stringify(audit.metadata)).not.toContain('إشعار تجريبي');

    const again = await unreadAll().expect(200);
    expect(again.body.data).toMatchObject({
      updated: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(1);
    // عكس قراءة الكل: قراءة الكل ثم تعليم الكل يعيد الحالة.
    await http().post('/notifications/read-all').set(as('customer'))
      .send({}).expect(200);
    const back = await unreadAll().expect(200);
    expect(back.body.data.updated).toBe(3);
  });

  it('category scope, isolation, roles and strict body', async () => {
    await seed('customer', { category: 'order' });
    await seed('customer', { category: 'payment' });
    await seed('customer2', { category: 'order' });
    const res = await unreadAll({ category: 'payment' }).expect(200);
    expect(res.body.data.updated).toBe(1);
    expect(await readCount()).toBe(1);
    expect(await readCount('customer2')).toBe(1);
    // كل دور لإشعاراته وحده: البائع بلا مقروء عدم تكرار،
    // وبمقروء خاص به يعمل على حسابه فقط.
    const sellerEmpty = await unreadAll({}, 'seller').expect(200);
    expect(sellerEmpty.body.data).toMatchObject({
      updated: 0, alreadyApplied: true,
    });
    await seed('seller');
    await seed('driver');
    await seed('admin');
    expect((await unreadAll({}, 'seller').expect(200)).body.data.updated)
      .toBe(1);
    expect((await unreadAll({}, 'driver').expect(200)).body.data.updated)
      .toBe(1);
    expect((await unreadAll({}, 'admin').expect(200)).body.data.updated)
      .toBe(1);
    expect(await readCount()).toBe(1);
    await http().post('/notifications/unread-all')
      .send({}).expect(401);
    await unreadAll({ category: 'nope' }).expect(400);
    await unreadAll({ hacker: true }).expect(400);
    expect(await readCount()).toBe(1);
  });

  it('concurrent unread-all affects once with one audit', async () => {
    await seed('customer');
    await seed('customer', { category: 'support' });
    const [a, b] = await Promise.all([unreadAll(), unreadAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.updated, b.body.data.updated].sort())
      .toEqual([0, 2]);
    expect(await readCount()).toBe(0);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back unread and audit', async () => {
    await seed('customer');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b112_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b112 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b112_fail_trigger
      BEFORE INSERT ON notification_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'notifications_unread_all')
      EXECUTE FUNCTION b112_fail()`);
    await unreadAll().expect(500);
    expect(await readCount()).toBe(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b112_fail_trigger ON notification_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b112_fail()');
    const res = await unreadAll().expect(200);
    expect(res.body.data.updated).toBe(1);
    expect(await audits()).toBe(1);
  });
});
