import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 82: تمديد/تقصير نهاية إغلاق متجر نشط من البائع
 * وحده بعدم تكرار وإصدار تفاؤلي وتدقيق وإشعار داخلي
 * للبائع وإدارة sellers:read، بحدود وعدم تداخل وسباق مع
 * الإنهاء المبكر وفحص الانتقالات وحقن فشل rollback —
 * على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  seller2: '770000006', admin: '770000004',
};
const HOUR = 3600_000;
describe('Active store closure end adjust (batch 82)', () => {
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
          id: 'user-b82-reviewer', phone: '+967770000821',
          nameAr: 'مراجع اختبار', role: 'admin', adminRole: 'reviewer',
          adminStatus: 'active', isDemo: true,
        },
        {
          id: 'user-b82-support', phone: '+967770000822',
          nameAr: 'دعم اختبار', role: 'admin', adminRole: 'support',
          adminStatus: 'active', isDemo: true,
        },
      ],
    });
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const createActive = async (role: string, endH: number) => {
    const res = await http().post('/seller/store-closure')
      .set(as(role))
      .send({
        endsAt: new Date(Date.now() + endH * HOUR).toISOString(),
        messageAr: 'إجازة',
      }).expect(201);
    return res.body.data.closure;
  };
  const adjust = (role: string, id: string, body: object) =>
    http().patch(`/seller/store-closure/${id}/active-end`)
      .set(as(role)).send(body);
  const audits = () => prisma.sellerClosureAuditLog.count({
    where: { action: 'active_end_adjusted' },
  });
  const notices = () => prisma.outboxEvent.findMany({
    where: { eventType: 'seller_closure_active_end_adjusted' },
  });

  it('owner extends then shortens, resend idempotent, isolation and limits', async () => {
    const closure = await createActive('seller', 24);
    const extended = new Date(Date.now() + 72 * HOUR).toISOString();
    const res = await adjust('seller', closure.id, {
      endsAt: extended, messageAr: 'إجازة أطول',
      expectedVersion: closure.version,
    }).expect(200);
    expect(res.body.data.alreadyApplied).toBe(false);
    expect(res.body.data.closure.endsAt).toBe(extended);
    expect(res.body.data.closure.state).toBe('active');
    expect(res.body.data.current.id).toBe(closure.id);
    expect(await audits()).toBe(1);
    const sent = await notices();
    // البائع + مالك + مراجع sellers:read، لا دعم بلا الصلاحية.
    expect(sent.map((r) => r.recipientUserId).sort()).toEqual([
      'user-b82-reviewer', 'user-demo-admin', 'user-demo-seller',
    ]);
    expect(JSON.stringify(sent)).not.toContain('770000003');
    const audit = await prisma.sellerClosureAuditLog.findFirstOrThrow({
      where: { action: 'active_end_adjusted' },
    });
    expect((audit.metadata as { previousEndsAt: string }).previousEndsAt)
      .toBe(closure.endsAt);

    // إعادة إرسال مطابقة بالإصدار القديم: لا أثر ثانٍ.
    const again = await adjust('seller', closure.id, {
      endsAt: extended, messageAr: 'إجازة أطول',
      expectedVersion: closure.version,
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await audits()).toBe(1);
    expect(await notices()).toHaveLength(3);

    // تقصير لاحق بإصدار حديث.
    const version = res.body.data.closure.version as number;
    const shortened = new Date(Date.now() + 30 * HOUR).toISOString();
    const res2 = await adjust('seller', closure.id, {
      endsAt: shortened, expectedVersion: version,
    }).expect(200);
    expect(res2.body.data.closure.endsAt).toBe(shortened);
    expect(await audits()).toBe(2);

    // عزل وأدوار وحدود.
    const v2 = res2.body.data.closure.version as number;
    await adjust('seller2', closure.id, {
      endsAt: extended, expectedVersion: v2,
    }).expect(404);
    await adjust('customer', closure.id, {
      endsAt: extended, expectedVersion: v2,
    }).expect(403);
    await http().patch(`/seller/store-closure/${closure.id}/active-end`)
      .send({ endsAt: extended, expectedVersion: v2 }).expect(401);
    await adjust('seller', closure.id, {
      endsAt: new Date(Date.now() - HOUR).toISOString(),
      expectedVersion: v2,
    }).expect(400);
    await adjust('seller', closure.id, {
      endsAt: new Date(Date.now() + 100 * 24 * HOUR).toISOString(),
      expectedVersion: v2,
    }).expect(400);
    await adjust('seller', closure.id, {
      endsAt: extended, expectedVersion: version,
    }).expect(409);
    await adjust('seller', closure.id, {
      startsAt: new Date().toISOString(), expectedVersion: v2,
    }).expect(400);
    expect(await audits()).toBe(2);
  });

  it('extension into a scheduled closure conflicts; scheduled/ended not adjustable', async () => {
    const active = await createActive('seller', 24);
    const now = Date.now();
    await http().post('/seller/store-closure').set(as('seller')).send({
      startsAt: new Date(now + 48 * HOUR).toISOString(),
      endsAt: new Date(now + 72 * HOUR).toISOString(),
    }).expect(201);
    await adjust('seller', active.id, {
      endsAt: new Date(now + 60 * HOUR).toISOString(),
      expectedVersion: active.version,
    }).expect(409);
    const ok = await adjust('seller', active.id, {
      endsAt: new Date(now + 40 * HOUR).toISOString(),
      expectedVersion: active.version,
    }).expect(200);
    expect(ok.body.data.alreadyApplied).toBe(false);

    // مجدول لا يُعدَّل بهذا المسار (مساره 81).
    const scheduled = await http().post('/seller/store-closure')
      .set(as('seller2')).send({
        startsAt: new Date(now + 24 * HOUR).toISOString(),
        endsAt: new Date(now + 48 * HOUR).toISOString(),
      }).expect(201);
    await adjust('seller2', scheduled.body.data.closure.id, {
      endsAt: new Date(now + 60 * HOUR).toISOString(),
      expectedVersion: scheduled.body.data.closure.version,
    }).expect(409);

    // منتهٍ طبيعياً ولو لم يُطالب إشعاره بعد لا يُبعث.
    await prisma.sellerClosure.update({
      where: { id: active.id },
      data: {
        startsAt: new Date(Date.now() - 48 * HOUR),
        endsAt: new Date(Date.now() - HOUR),
      },
    });
    await adjust('seller', active.id, {
      endsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
      expectedVersion: ok.body.data.closure.version,
    }).expect(409);
  });

  it('adjusted end governs the end notice; no notice for the old window', async () => {
    const closure = await createActive('seller', 2);
    await adjust('seller', closure.id, {
      endsAt: new Date(Date.now() + 26 * HOUR).toISOString(),
      expectedVersion: closure.version,
    }).expect(200);
    // مرّت النهاية الأصلية زمنياً لكن المعدّلة لم تحن:
    // فحص الانتقالات لا يشعر بانتهاء.
    await http()
      .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
      .set(as('admin'))
      .send({ reason: 'فحص بعد تمديد نهاية إغلاق نشط' }).expect(200);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'seller_closure_ended' },
    })).toBe(0);
    // حانت المعدّلة: إشعار انتهاء واحد لكل مستلم.
    await prisma.sellerClosure.update({
      where: { id: closure.id },
      data: {
        startsAt: new Date(Date.now() - 27 * HOUR),
        endsAt: new Date(Date.now() - 60_000),
      },
    });
    await http()
      .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
      .set(as('admin'))
      .send({ reason: 'فحص انتهاء نهاية معدّلة' }).expect(200);
    await http()
      .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
      .set(as('admin'))
      .send({ reason: 'إعادة فحص انتهاء نهاية معدّلة' }).expect(200);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'seller_closure_ended' },
    })).toBe(3);
  });

  it('concurrent adjusts and adjust-vs-early-end: one outcome each', async () => {
    const closure = await createActive('seller', 24);
    const now = Date.now();
    const [a, b] = await Promise.all([
      adjust('seller', closure.id, {
        endsAt: new Date(now + 48 * HOUR).toISOString(),
        expectedVersion: closure.version,
      }),
      adjust('seller', closure.id, {
        endsAt: new Date(now + 60 * HOUR).toISOString(),
        expectedVersion: closure.version,
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await audits()).toBe(1);

    const active2 = await createActive('seller2', 24);
    const [adj, end] = await Promise.all([
      adjust('seller2', active2.id, {
        endsAt: new Date(now + 48 * HOUR).toISOString(),
        expectedVersion: active2.version,
      }),
      http().post(`/seller/store-closure/${active2.id}/end`)
        .set(as('seller2'))
        .send({ expectedVersion: active2.version }),
    ]);
    const row = await prisma.sellerClosure.findUniqueOrThrow({
      where: { id: active2.id },
    });
    if (end.status === 200) {
      expect(row.endedAt).not.toBeNull();
      expect(adj.status).toBe(409);
    } else {
      expect(adj.status).toBe(200);
      expect(end.status).toBe(409);
      expect(row.endedAt).toBeNull();
    }
  });

  it('mid-transaction failure rolls back adjust, audit and notices', async () => {
    const closure = await createActive('seller', 24);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b82_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b82 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b82_fail_trigger
      BEFORE INSERT ON seller_closure_audit_log
      FOR EACH ROW WHEN (NEW.action = 'active_end_adjusted')
      EXECUTE FUNCTION b82_fail()`);
    const body = {
      endsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
      expectedVersion: closure.version,
    };
    await adjust('seller', closure.id, body).expect(500);
    const row = await prisma.sellerClosure.findUniqueOrThrow({
      where: { id: closure.id },
    });
    expect(row.endsAt.toISOString()).toBe(closure.endsAt);
    expect(row.version).toBe(closure.version);
    expect(await audits()).toBe(0);
    expect(await notices()).toHaveLength(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b82_fail_trigger ON seller_closure_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b82_fail()');
    await adjust('seller', closure.id, body).expect(200);
    expect(await audits()).toBe(1);
    expect(await notices()).toHaveLength(3);
  });
});
