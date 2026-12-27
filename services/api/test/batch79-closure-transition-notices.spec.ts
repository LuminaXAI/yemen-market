import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 79: إشعار بدء/انتهاء إغلاق متجر مؤقت مرة واحدة
 * للبائع وإدارة sellers:read بمطالبة ذرية وجدولة، بلا
 * تكرار عند إعادة/تزامن/إلغاء/إنهاء مبكر، وتدقيق نظام،
 * وحقن فشل rollback — على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  seller: '770000003', seller2: '770000006', admin: '770000004',
  customer: '770000001',
};
const HOUR = 3600_000;
describe('Store closure transition notices (batch 79)', () => {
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
    await prisma.user.createMany({
      data: [
        {
          id: 'user-b79-reviewer', phone: '+967770000791',
          nameAr: 'مراجع اختبار', role: 'admin', adminRole: 'reviewer',
          adminStatus: 'active', isDemo: true,
        },
        {
          id: 'user-b79-support', phone: '+967770000792',
          nameAr: 'دعم اختبار', role: 'admin', adminRole: 'support',
          adminStatus: 'active', isDemo: true,
        },
      ],
    });
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const runCheck = () => http()
    .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
    .set(as('admin'))
    .send({ reason: 'فحص انتقالات إغلاق متجر للاختبار' });
  const notices = (type: string) => prisma.outboxEvent.findMany({
    where: { eventType: type },
    orderBy: [{ recipientUserId: 'asc' }],
  });
  const auditCount = (action: string) =>
    prisma.sellerClosureAuditLog.count({ where: { action } });
  async function schedule(role = 'seller') {
    const now = Date.now();
    const res = await http().post('/seller/store-closure')
      .set(as(role))
      .send({
        startsAt: new Date(now + 2 * HOUR).toISOString(),
        endsAt: new Date(now + 26 * HOUR).toISOString(),
      }).expect(201);
    return res.body.data.closure.id as string;
  }

  it('scheduled start then natural end notify seller and sellers:read admins once', async () => {
    const jobs = await http().get('/admin/scheduler/jobs')
      .set(as('admin')).expect(200);
    expect(jobs.body.data.jobs).toHaveLength(14);
    const job = jobs.body.data.jobs.find(
      (j: { key: string }) =>
        j.key === 'seller_closure_transitions_check');
    expect(job.intervalMinutes).toBe(5);
    expect(job.enabled).toBe(true);

    const id = await schedule();
    // قبل البدء: لا إشعار.
    await runCheck().expect(200);
    expect(await notices('seller_closure_started')).toHaveLength(0);

    await prisma.sellerClosure.update({
      where: { id },
      data: { startsAt: new Date(Date.now() - 2 * HOUR) },
    });
    await runCheck().expect(200);
    const started = await notices('seller_closure_started');
    expect(started.map((r) => r.recipientUserId).sort()).toEqual([
      'user-b79-reviewer', 'user-demo-admin', 'user-demo-seller',
    ]);
    expect(JSON.stringify(started)).not.toContain('770000003');
    const audits = await prisma.sellerClosureAuditLog.findMany({
      where: { action: 'closure_started' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorUserId).toBe('system-scheduler');
    expect(audits[0].actorRole).toBe('system/scheduler');
    // إعادة فحص: لا تكرار.
    await runCheck().expect(200);
    expect(await notices('seller_closure_started')).toHaveLength(3);
    expect(await auditCount('closure_started')).toBe(1);

    await prisma.sellerClosure.update({
      where: { id },
      data: { endsAt: new Date(Date.now() - 30_000) },
    });
    await runCheck().expect(200);
    const ended = await notices('seller_closure_ended');
    expect(ended.map((r) => r.recipientUserId).sort()).toEqual([
      'user-b79-reviewer', 'user-demo-admin', 'user-demo-seller',
    ]);
    expect(await auditCount('closure_ended')).toBe(1);
    await runCheck().expect(200);
    expect(await notices('seller_closure_ended')).toHaveLength(3);
    expect(await auditCount('closure_ended')).toBe(1);
    const row = await prisma.sellerClosure.findUniqueOrThrow({
      where: { id },
    });
    expect(row.startedNotifiedAt).not.toBeNull();
    expect(row.endedNotifiedAt).not.toBeNull();
  });

  it('immediate closure claims start at create; early end claims end, no scheduler duplicate', async () => {
    const res = await http().post('/seller/store-closure')
      .set(as('seller'))
      .send({ endsAt: new Date(Date.now() + 24 * HOUR).toISOString() })
      .expect(201);
    const id = res.body.data.closure.id as string;
    expect(res.body.data.closure.startedNotifiedAt).not.toBeNull();
    // إدارة sellers:read فقط عند البدء الفوري؛ البائع وصله
    // إشعار الإنشاء لا إشعار بدء ثانٍ.
    expect((await notices('seller_closure_started'))
      .map((r) => r.recipientUserId).sort()).toEqual([
      'user-b79-reviewer', 'user-demo-admin',
    ]);
    expect(await notices('seller_closure_created')).toHaveLength(1);
    await runCheck().expect(200);
    expect(await notices('seller_closure_started')).toHaveLength(2);

    await http().post(`/seller/store-closure/${id}/end`)
      .set(as('seller')).send({}).expect(200);
    expect((await notices('seller_closure_ended'))
      .map((r) => r.recipientUserId).sort()).toEqual([
      'user-b79-reviewer', 'user-demo-admin',
    ]);
    expect(await notices('seller_closure_ended_early')).toHaveLength(1);
    await runCheck().expect(200);
    expect(await notices('seller_closure_ended')).toHaveLength(2);
    expect(await auditCount('closure_ended')).toBe(0);
  });

  it('cancelled scheduled and admin-ended active get no scheduler transition notice', async () => {
    const cancelledId = await schedule();
    await http().post(`/seller/store-closure/${cancelledId}/cancel`)
      .set(as('seller')).send({}).expect(200);
    await prisma.sellerClosure.update({
      where: { id: cancelledId },
      data: {
        startsAt: new Date(Date.now() - 2 * HOUR),
        endsAt: new Date(Date.now() - HOUR),
      },
    });
    // إغلاق نشط لبائع ثانٍ تنهيه الإدارة بسبب موثق.
    const res = await http().post('/seller/store-closure')
      .set(as('seller2'))
      .send({ endsAt: new Date(Date.now() + 24 * HOUR).toISOString() })
      .expect(201);
    const activeId = res.body.data.closure.id as string;
    const startedBefore = await notices('seller_closure_started');
    await http()
      .post(`/admin/sellers/seller-aden-demo/store-closure/${activeId}/cancel`)
      .set(as('admin'))
      .send({ reason: 'إنهاء إداري موثق للاختبار' }).expect(200);
    const endedBefore = await notices('seller_closure_ended');
    await runCheck().expect(200);
    // الملغي لم يبدأ ولم ينتهِ بإشعار، والمنهى إدارياً لا ثانٍ له.
    expect(await notices('seller_closure_started'))
      .toHaveLength(startedBefore.length);
    expect(await notices('seller_closure_ended'))
      .toHaveLength(endedBefore.length);
    expect(await auditCount('closure_started')).toBe(0);
    expect(await auditCount('closure_ended')).toBe(0);
  });

  it('closure that started and ended between checks gets end notice only, both audits', async () => {
    const id = await schedule();
    await prisma.sellerClosure.update({
      where: { id },
      data: {
        startsAt: new Date(Date.now() - 2 * HOUR),
        endsAt: new Date(Date.now() - HOUR),
      },
    });
    await runCheck().expect(200);
    expect(await notices('seller_closure_started')).toHaveLength(0);
    expect(await notices('seller_closure_ended')).toHaveLength(3);
    expect(await auditCount('closure_started')).toBe(1);
    expect(await auditCount('closure_ended')).toBe(1);
    await runCheck().expect(200);
    expect(await notices('seller_closure_ended')).toHaveLength(3);
  });

  it('mid-transaction failure rolls back claim, notice and audit', async () => {
    const id = await schedule();
    await prisma.sellerClosure.update({
      where: { id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b79_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b79 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b79_fail_trigger
      BEFORE INSERT ON seller_closure_audit_log
      FOR EACH ROW WHEN (NEW.action = 'closure_started')
      EXECUTE FUNCTION b79_fail()`);
    const failed = await runCheck().expect(200);
    expect(failed.body.data.status).toBe('failed');
    const row = await prisma.sellerClosure.findUniqueOrThrow({
      where: { id },
    });
    expect(row.startedNotifiedAt).toBeNull();
    expect(await notices('seller_closure_started')).toHaveLength(0);
    expect(await auditCount('closure_started')).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b79_fail_trigger ON seller_closure_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b79_fail()');
    await runCheck().expect(200);
    expect(await notices('seller_closure_started')).toHaveLength(3);
    expect(await auditCount('closure_started')).toBe(1);
  });

  it('concurrent checks notify once; wrong roles cannot run the job', async () => {
    const id = await schedule();
    await prisma.sellerClosure.update({
      where: { id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await http()
      .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
      .set(as('customer'))
      .send({ reason: 'محاولة عميل' }).expect(403);
    await http()
      .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
      .send({ reason: 'بلا دخول' }).expect(401);
    const results = await Promise.all([
      runCheck(), runCheck(), runCheck(),
    ]);
    expect(results.some((r) => r.status === 200)).toBe(true);
    for (let i = 0;
      i < 20 && (await notices('seller_closure_started')).length === 0;
      i += 1) {
      await new Promise((r) => setTimeout(r, 500));
    }
    await runCheck().expect(200);
    expect(await notices('seller_closure_started')).toHaveLength(3);
    expect(await auditCount('closure_started')).toBe(1);
  });
});
