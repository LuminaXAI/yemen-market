import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 132: أرشفة الإشعارات غير المقروءة —
 * عزل حساب وأدوار وجسم صارم وفئة وعدم تكرار
 * عند الفراغ وتدقيق بعدّاد وبقاء المقروء ظاهراً
 * وحالة القراءة والمحتجَز لا يُمسّ وتزامن وحقن
 * فشل rollback — PostgreSQL معزول. داخلي فقط.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Notifications archive unread (batch 132)', () => {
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
        readAt: opts.read ? now : null,
        createdAt: new Date(now.getTime() - 60_000),
      },
    });
  }
  const archiveUnread = (body: object = {}, role = 'customer') =>
    http().post('/notifications/archive-unread').set(as(role)).send(body);
  const audits = () => prisma.notificationAuditLog.count({
    where: { action: 'notifications_archived_unread' },
  });
  const archivedCount = async (role = 'customer') => {
    const user = await userOf(role);
    return prisma.notification.count({
      where: { userId: user.id, archivedAt: { not: null } },
    });
  };

  it('archives visible unread only, read stays visible, repeat no-op', async () => {
    await seed('customer', { read: true });
    await seed('customer', { category: 'payment' });
    await seed('customer', { archived: true });
    await seed('customer', { deliveryState: 'quiet_held' });
    const res = await archiveUnread().expect(200);
    expect(res.body.data).toMatchObject({
      updated: 1, alreadyApplied: false, unreadCount: 0,
    });
    // المؤرشف أصلاً باقٍ، والمقروء والمحتجَز لا يُمسّان.
    expect(await archivedCount()).toBe(2);
    const rows = await prisma.notification.findMany({
      orderBy: { seq: 'asc' },
      select: { archivedAt: true, readAt: true, deliveryState: true },
    });
    expect(rows[0].archivedAt).toBeNull();
    expect(rows[0].readAt).not.toBeNull();
    expect(rows[1].archivedAt).not.toBeNull();
    expect(rows[1].readAt).toBeNull();
    expect(rows[3].archivedAt).toBeNull();
    expect(await audits()).toBe(1);
    const audit = await prisma.notificationAuditLog.findFirstOrThrow({
      where: { action: 'notifications_archived_unread' },
    });
    expect(audit.metadata).toMatchObject({ updated: 1, category: null });
    const again = await archiveUnread().expect(200);
    expect(again.body.data).toMatchObject({
      updated: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(1);
  });

  it('category scope, isolation, roles and strict body', async () => {
    await seed('customer', { category: 'order' });
    await seed('customer', { category: 'payment' });
    await seed('customer2', { category: 'order' });
    const res = await archiveUnread({ category: 'payment' }).expect(200);
    expect(res.body.data.updated).toBe(1);
    expect(await archivedCount()).toBe(1);
    expect(await archivedCount('customer2')).toBe(0);
    const seller = await archiveUnread({}, 'seller').expect(200);
    expect(seller.body.data).toMatchObject({
      updated: 0, alreadyApplied: true,
    });
    await http().post('/notifications/archive-unread')
      .send({}).expect(401);
    await archiveUnread({ category: 'nope' }).expect(400);
    await archiveUnread({ hacker: true }).expect(400);
    expect(await archivedCount()).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('concurrent archive-unread affects once with one audit', async () => {
    await seed('customer');
    await seed('customer', { category: 'support' });
    await seed('customer', { read: true });
    const [a, b] = await Promise.all([archiveUnread(), archiveUnread()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.updated, b.body.data.updated].sort())
      .toEqual([0, 2]);
    expect(await archivedCount()).toBe(2);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back archive and audit', async () => {
    await seed('customer');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b132_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b132 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b132_fail_trigger
      BEFORE INSERT ON notification_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'notifications_archived_unread')
      EXECUTE FUNCTION b132_fail()`);
    await archiveUnread().expect(500);
    expect(await archivedCount()).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b132_fail_trigger ON notification_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b132_fail()');
    const res = await archiveUnread().expect(200);
    expect(res.body.data.updated).toBe(1);
    expect(await audits()).toBe(1);
  });
});
