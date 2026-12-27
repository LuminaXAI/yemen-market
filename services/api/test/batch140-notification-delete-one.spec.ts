import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 140: حذف إشعار واحد ظاهر —
 * مقروء/غير مقروء ومؤرشف ومحتجَز وعزل
 * حساب وأدوار وجسم صارم وتدقيق بلا
 * محتوى وعدم تكرار وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Delete one notification (batch 140)', () => {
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
        readAt: (opts as { read?: boolean }).read ? new Date(Date.now() + 1000) : null,
        deliveryState: opts.held ? 'quiet_held' : 'delivered',
        availableAt: opts.held
          ? new Date(Date.now() + 86_400_000) : null,
      },
    });
  }

  const del = (id: string, body: object = {}, role = 'customer') =>
    http().delete(`/notifications/${id}`).set(as(role)).send(body);
  const audits = () => prisma.notificationAuditLog.count({
    where: { action: 'notification_deleted' },
  });
  const exists = async (id: string) =>
    (await prisma.notification.count({ where: { id } })) === 1;

  it('deletes one visible unread, audit without content, repeat 404', async () => {
    const mine = await seed({ archived: false });
    const keep = await seed({ archived: false, category: 'support' });
    const res = await del(mine.id).expect(200);
    expect(res.body.data).toMatchObject({ id: mine.id, deleted: true });
    expect(await exists(mine.id)).toBe(false);
    expect(await exists(keep.id)).toBe(true);
    expect(await audits()).toBe(1);
    const audit = await prisma.notificationAuditLog.findFirstOrThrow({
      where: { action: 'notification_deleted' },
    });
    expect(audit.metadata).toMatchObject({
      category: 'order', wasRead: false, wasArchived: false,
    });
    expect(JSON.stringify(audit.metadata)).not.toContain('إشعار اختبار');
    await del(mine.id).expect(404);
    expect(await audits()).toBe(1);
    // مؤرشف مقروء أيضاً يُحذف واحداً.
    const arch = await seed({ read: true } as never);
    await del(arch.id).expect(200);
    expect(await exists(arch.id)).toBe(false);
    expect(await audits()).toBe(2);
  });

  it('held/other 404, roles own only, strict body, unauthenticated', async () => {
    const held = await seed({ held: true });
    const other = await seed({ userId: 'user-demo-customer-2', archived: false });
    const mine = await seed({ archived: false });
    await del(held.id).expect(404);
    await del(other.id).expect(404);
    await del(randomUUID()).expect(404);
    await http().delete(`/notifications/${mine.id}`).send({}).expect(401);
    await del(mine.id, { hacker: true }).expect(400);
    for (const role of ['seller', 'admin', 'driver', 'customer2']) {
      await del(mine.id, {}, role).expect(404);
    }
    expect(await exists(held.id)).toBe(true);
    expect(await exists(other.id)).toBe(true);
    expect(await exists(mine.id)).toBe(true);
    expect(await audits()).toBe(0);
  });

  it('concurrent deletes affect once with one audit', async () => {
    const mine = await seed({ archived: false });
    const [a, b] = await Promise.all([del(mine.id), del(mine.id)]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    expect(await exists(mine.id)).toBe(false);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back delete and audit', async () => {
    const mine = await seed({ archived: false });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b140_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b140 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b140_fail_trigger
      BEFORE INSERT ON notification_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'notification_deleted')
      EXECUTE FUNCTION b140_fail()`);
    await del(mine.id).expect(500);
    expect(await exists(mine.id)).toBe(true);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe('DROP TRIGGER b140_fail_trigger ON notification_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b140_fail()');
    await del(mine.id).expect(200);
    expect(await exists(mine.id)).toBe(false);
    expect(await audits()).toBe(1);
  });
});
