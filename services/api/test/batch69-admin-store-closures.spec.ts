import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { requiredPermission } from '../src/auth/permissions';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 69: إدارة إغلاق المتجر ضد PostgreSQL معزول —
 * قائمة عبر البائعين بفلتر حالة وعدّادات وترقيم، إلغاء
 * إداري بسبب موثق (مجدول يُلغى ونشط يُنهى مبكراً) بصلاحيات
 * sellers مصنفة، عدم تكرار إعادة إرسال وتعارض إصدار،
 * تدقيق seller_closure بالسبب وإشعار بائع داخلي واحد،
 * تزامن إلغاءين، وحقن فشل منتصف معاملة وrollback.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};
const SELLER_ID = 'seller-alnoor-demo';
const SELLER2_ID = 'seller-aden-demo';
const HOUR = 60 * 60_000;

describe('Admin store closure management (batch 69)', () => {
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
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  async function closeStore(
    role: string,
    startsInHours: number,
    endsInHours: number,
  ) {
    const res = await http().post('/seller/store-closure')
      .set(as(role)).send({
        ...(startsInHours > 0 ? {
          startsAt: new Date(
            Date.now() + startsInHours * HOUR).toISOString(),
        } : {}),
        endsAt: new Date(Date.now() + endsInHours * HOUR).toISOString(),
        messageAr: 'إجازة قصيرة',
        messageEn: 'Short break',
      }).expect(201);
    return res.body.data.closure;
  }
  const adminCancel = (
    sellerId: string, closureId: string, body: object, role = 'admin',
  ) => http()
    .post(`/admin/sellers/${sellerId}/store-closure/${closureId}/cancel`)
    .set(as(role)).send(body);

  it('lists closures across sellers with state filter, counts, pagination', async () => {
    const active = await closeStore('seller', -1, 48);
    const scheduled = await closeStore('seller2', 24, 72);
    expect(active.state).toBe('active');
    expect(scheduled.state).toBe('scheduled');

    expect(requiredPermission('GET', '/admin/store-closures'))
      .toEqual({ permission: 'sellers:read', shared: false });
    expect(requiredPermission(
      'POST', '/admin/sellers/x/store-closure/y/cancel'))
      .toEqual({ permission: 'sellers:write', shared: false });

    const all = await http().get('/admin/store-closures')
      .set(as('admin')).expect(200);
    expect(all.body.data.total).toBe(2);
    expect(all.body.data.counts).toMatchObject({
      scheduled: 1, active: 1, ended: 0, cancelled: 0, total: 2,
    });
    expect(all.body.data.items[0].seller.id).toBeTruthy();

    const onlyActive = await http()
      .get('/admin/store-closures?state=active')
      .set(as('admin')).expect(200);
    expect(onlyActive.body.data.items).toHaveLength(1);
    expect(onlyActive.body.data.items[0].id).toBe(active.id);

    const page2 = await http()
      .get('/admin/store-closures?page=2&pageSize=1')
      .set(as('admin')).expect(200);
    expect(page2.body.data.items).toHaveLength(1);
    expect(page2.body.data.total).toBe(2);

    await http().get('/admin/store-closures?state=bogus')
      .set(as('admin')).expect(400);
    await http().get('/admin/store-closures?extra=1')
      .set(as('admin')).expect(400);
    await http().get('/admin/store-closures').expect(401);
    await http().get('/admin/store-closures')
      .set(as('customer')).expect(403);
    await http().get('/admin/store-closures')
      .set(as('seller')).expect(403);
    await http().get('/admin/store-closures')
      .set(as('driver')).expect(403);
  });

  it('admin cancels scheduled and ends active early with reason, audit, one notice', async () => {
    const scheduled = await closeStore('seller2', 24, 72);
    // سبب مطلوب وصارم.
    await adminCancel(SELLER2_ID, scheduled.id, {}).expect(400);
    await adminCancel(SELLER2_ID, scheduled.id,
      { reason: 'x' }).expect(400);
    await adminCancel(SELLER2_ID, scheduled.id,
      { reason: 'سبب صالح', extra: 1 }).expect(400);
    await adminCancel(SELLER2_ID, scheduled.id,
      { reason: 'تواصل 771234567' }).expect(400);
    // بائع خاطئ أو إغلاق غير موجود 404؛ أدوار خاطئة 403.
    await adminCancel(SELLER_ID, scheduled.id,
      { reason: 'سبب إداري موثق' }).expect(404);
    await adminCancel(SELLER2_ID, 'missing',
      { reason: 'سبب إداري موثق' }).expect(404);
    await adminCancel(SELLER2_ID, scheduled.id,
      { reason: 'سبب إداري موثق' }, 'seller2').expect(403);
    await adminCancel(SELLER2_ID, scheduled.id,
      { reason: 'سبب إداري موثق' }, 'customer').expect(403);

    const cancelled = await adminCancel(SELLER2_ID, scheduled.id, {
      reason: 'طلب البائع عبر الدعم',
      expectedVersion: scheduled.version,
    }).expect(200);
    expect(cancelled.body.data.alreadyApplied).toBe(false);
    expect(cancelled.body.data.closure.state).toBe('cancelled');

    // إعادة إرسال: نتيجة صريحة بلا تدقيق أو إشعار ثانٍ.
    const replay = await adminCancel(SELLER2_ID, scheduled.id, {
      reason: 'طلب البائع عبر الدعم',
    }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(await prisma.sellerClosureAuditLog.count({
      where: { closureId: scheduled.id, action: 'cancelled' },
    })).toBe(1);
    const audit = await prisma.sellerClosureAuditLog.findFirstOrThrow({
      where: { closureId: scheduled.id, action: 'cancelled' },
    });
    expect(audit.reason).toBe('طلب البائع عبر الدعم');
    expect(audit.actorRole).toBe('admin');
    const notices = await prisma.outboxEvent.findMany({
      where: {
        aggregateType: 'seller_closure',
        aggregateId: scheduled.id,
        eventType: 'seller_closure_cancelled',
      },
    });
    expect(notices).toHaveLength(1);
    expect((notices[0].payload as { channel: string }).channel)
      .toBe('in_app');
    expect((notices[0].payload as { fcmStatus: string }).fcmStatus)
      .toBe('not_configured');

    // نشط يُنهى مبكراً وتعارض إصدار 409 قبل الإنهاء.
    const active = await closeStore('seller', -1, 48);
    await adminCancel(SELLER_ID, active.id, {
      reason: 'فتح فوري بطلب موثق', expectedVersion: 99,
    }).expect(409);
    const ended = await adminCancel(SELLER_ID, active.id, {
      reason: 'فتح فوري بطلب موثق',
      expectedVersion: active.version,
    }).expect(200);
    expect(ended.body.data.closure.state).toBe('ended');
    expect(ended.body.data.closure.endedAt).toBeTruthy();
    const unified = await http()
      .get('/admin/audit?source=seller_closure&pageSize=50')
      .set(as('admin')).expect(200);
    expect(JSON.stringify(unified.body))
      .toContain('فتح فوري بطلب موثق');
  });

  it('concurrent admin cancels produce one transition', async () => {
    const active = await closeStore('seller', -1, 48);
    const results = await Promise.all([
      adminCancel(SELLER_ID, active.id, { reason: 'سبب متزامن أول' }),
      adminCancel(SELLER_ID, active.id, { reason: 'سبب متزامن ثانٍ' }),
    ]);
    for (const r of results) expect(r.status).toBe(200);
    const applied = results.filter(
      (r) => r.body.data.alreadyApplied === false);
    expect(applied).toHaveLength(1);
    expect(await prisma.sellerClosureAuditLog.count({
      where: { closureId: active.id, action: 'ended_early' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: {
        aggregateId: active.id,
        eventType: 'seller_closure_ended_early',
      },
    })).toBe(1);
  });

  it('mid-transaction failure rolls back admin cancellation', async () => {
    const active = await closeStore('seller', -1, 48);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b69_fail_closure() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'ended_early' THEN
          RAISE EXCEPTION 'b69 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b69_fail_closure_trigger
      BEFORE INSERT ON seller_closure_audit_log
      FOR EACH ROW EXECUTE FUNCTION b69_fail_closure()`);
    try {
      const failed = await adminCancel(SELLER_ID, active.id, {
        reason: 'سبب حقن فشل',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.sellerClosure.findUniqueOrThrow({
        where: { id: active.id },
      });
      expect(row.endedAt).toBeNull();
      expect(row.version).toBe(active.version);
      expect(await prisma.outboxEvent.count({
        where: {
          aggregateId: active.id,
          eventType: 'seller_closure_ended_early',
        },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b69_fail_closure_trigger ON seller_closure_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b69_fail_closure()');
    }
    await adminCancel(SELLER_ID, active.id, {
      reason: 'سبب بعد إزالة الفشل',
    }).expect(200);
  });
});
