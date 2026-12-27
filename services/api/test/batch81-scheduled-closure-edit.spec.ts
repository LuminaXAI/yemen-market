import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 81: تعديل إغلاق متجر مجدول قبل بدئه — بديل
 * موثق لأن إيقاف/استئناف تنبيهات البحث المحفوظ موجود
 * فعلاً منذ الدفعة 67 (isActive + واجهة). البائع وحده
 * بعدم تكرار وإصدار تفاؤلي وتدقيق وإشعار، عزل وحدود
 * وتداخل وسباق مع فحص الانتقالات وحقن فشل rollback
 * على PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  seller2: '770000006', admin: '770000004',
};
const HOUR = 3600_000;
describe('Scheduled store closure edit (batch 81)', () => {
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

  const schedule = async (
    role: string, startH: number, endH: number,
  ) => {
    const now = Date.now();
    const res = await http().post('/seller/store-closure')
      .set(as(role))
      .send({
        startsAt: new Date(now + startH * HOUR).toISOString(),
        endsAt: new Date(now + endH * HOUR).toISOString(),
        messageAr: 'إجازة قصيرة',
      }).expect(201);
    return res.body.data.closure;
  };
  const edit = (role: string, id: string, body: object) =>
    http().patch(`/seller/store-closure/${id}`).set(as(role)).send(body);
  const editedAudits = () => prisma.sellerClosureAuditLog.count({
    where: { action: 'edited' },
  });
  const editedNotices = () => prisma.outboxEvent.count({
    where: { eventType: 'seller_closure_edited' },
  });

  it('owner edits window and message, resend idempotent, isolation and limits', async () => {
    const closure = await schedule('seller', 24, 48);
    const now = Date.now();
    const body = {
      startsAt: new Date(now + 30 * HOUR).toISOString(),
      endsAt: new Date(now + 54 * HOUR).toISOString(),
      messageAr: 'إجازة أطول قليلاً',
      messageEn: 'Slightly longer break',
      expectedVersion: closure.version,
    };
    const res = await edit('seller', closure.id, body).expect(200);
    expect(res.body.data.alreadyApplied).toBe(false);
    expect(res.body.data.closure.startsAt).toBe(body.startsAt);
    expect(res.body.data.closure.endsAt).toBe(body.endsAt);
    expect(res.body.data.closure.messageAr).toBe('إجازة أطول قليلاً');
    expect(res.body.data.closure.version).toBe(closure.version + 1);
    expect(res.body.data.current.id).toBe(closure.id);
    expect(await editedAudits()).toBe(1);
    expect(await editedNotices()).toBe(1);

    // إعادة إرسال مطابقة بالإصدار القديم: لا أثر ثانٍ.
    const again = await edit('seller', closure.id, body).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await editedAudits()).toBe(1);
    expect(await editedNotices()).toBe(1);

    // إصدار خاطئ لتغيير فعلي، وبائع آخر، وأدوار خاطئة.
    await edit('seller', closure.id, {
      messageAr: 'رسالة أخرى', expectedVersion: closure.version,
    }).expect(409);
    await edit('seller2', closure.id, {
      messageAr: 'رسالة غريب', expectedVersion: 1,
    }).expect(404);
    await edit('customer', closure.id, {
      messageAr: 'رسالة عميل', expectedVersion: 1,
    }).expect(403);
    await http().patch(`/seller/store-closure/${closure.id}`)
      .send({ messageAr: 'بلا دخول', expectedVersion: 1 }).expect(401);

    const version = res.body.data.closure.version as number;
    // حدود: بداية ماضية، مدة قصيرة، بداية بعيدة، حقل غريب.
    await edit('seller', closure.id, {
      startsAt: new Date(now - HOUR).toISOString(),
      expectedVersion: version,
    }).expect(400);
    await edit('seller', closure.id, {
      endsAt: new Date(now + 30 * HOUR + 5 * 60_000).toISOString(),
      expectedVersion: version,
    }).expect(400);
    await edit('seller', closure.id, {
      startsAt: new Date(now + 100 * 24 * HOUR).toISOString(),
      endsAt: new Date(now + 101 * 24 * HOUR).toISOString(),
      expectedVersion: version,
    }).expect(400);
    await edit('seller', closure.id, {
      hacker: true, expectedVersion: version,
    }).expect(400);
    expect(await editedAudits()).toBe(1);
  });

  it('edited window governs start notice; no edit after start, cancel or active', async () => {
    const closure = await schedule('seller', 24, 48);
    const now = Date.now();
    await edit('seller', closure.id, {
      startsAt: new Date(now + 2 * HOUR).toISOString(),
      endsAt: new Date(now + 26 * HOUR).toISOString(),
      messageAr: 'نافذة معدّلة',
      expectedVersion: closure.version,
    }).expect(200);
    // البدء بالنافذة المعدّلة يُشعَر مرة واحدة (79).
    await prisma.sellerClosure.update({
      where: { id: closure.id },
      data: { startsAt: new Date(Date.now() - HOUR) },
    });
    await http()
      .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
      .set(as('admin'))
      .send({ reason: 'فحص انتقالات بعد تعديل' }).expect(200);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'seller_closure_started' },
    })).toBe(2);
    await edit('seller', closure.id, {
      messageAr: 'بعد البدء', expectedVersion: 1,
    }).expect(409);

    // ملغي ونشط لا يُعدَّلان بهذا المسار.
    const cancelled = await schedule('seller2', 24, 48);
    await http().post(`/seller/store-closure/${cancelled.id}/cancel`)
      .set(as('seller2'))
      .send({ expectedVersion: cancelled.version }).expect(200);
    await edit('seller2', cancelled.id, {
      messageAr: 'ملغي', expectedVersion: cancelled.version + 1,
    }).expect(409);
    const activeRes = await http().post('/seller/store-closure')
      .set(as('seller2'))
      .send({ endsAt: new Date(Date.now() + 24 * HOUR).toISOString() })
      .expect(201);
    await edit('seller2', activeRes.body.data.closure.id, {
      messageAr: 'نشط',
      expectedVersion: activeRes.body.data.closure.version,
    }).expect(409);
  });

  it('edit into another closure window conflicts, non-overlapping edit succeeds', async () => {
    const first = await schedule('seller', 24, 48);
    await schedule('seller', 72, 96);
    const now = Date.now();
    await edit('seller', first.id, {
      startsAt: new Date(now + 60 * HOUR).toISOString(),
      endsAt: new Date(now + 80 * HOUR).toISOString(),
      expectedVersion: first.version,
    }).expect(409);
    const ok = await edit('seller', first.id, {
      startsAt: new Date(now + 26 * HOUR).toISOString(),
      endsAt: new Date(now + 50 * HOUR).toISOString(),
      expectedVersion: first.version,
    }).expect(200);
    expect(ok.body.data.alreadyApplied).toBe(false);
    expect(await editedAudits()).toBe(1);
  });

  it('edit racing transition check: one outcome, no duplicate notice', async () => {
    const closure = await schedule('seller', 24, 48);
    // صار مستحق البدء الآن؛ التعديل يقترح تأجيله.
    await prisma.sellerClosure.update({
      where: { id: closure.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    const now = Date.now();
    const [editRes, runRes] = await Promise.all([
      edit('seller', closure.id, {
        startsAt: new Date(now + 30 * HOUR).toISOString(),
        endsAt: new Date(now + 54 * HOUR).toISOString(),
        expectedVersion: closure.version,
      }),
      http()
        .post('/admin/scheduler/jobs/seller_closure_transitions_check/run')
        .set(as('admin'))
        .send({ reason: 'سباق تعديل وبدء إغلاق' }),
    ]);
    expect(runRes.status).toBe(200);
    const row = await prisma.sellerClosure.findUniqueOrThrow({
      where: { id: closure.id },
    });
    const started = await prisma.outboxEvent.count({
      where: { eventType: 'seller_closure_started' },
    });
    if (editRes.status === 200) {
      // التعديل التزم أولاً: لا إشعار بدء للنافذة المؤجلة.
      expect(row.startedNotifiedAt).toBeNull();
      expect(started).toBe(0);
      expect(await editedAudits()).toBe(1);
    } else {
      // البدء التزم أولاً: تعديل مرفوض وإشعار واحد.
      expect(editRes.status).toBe(409);
      expect(row.startedNotifiedAt).not.toBeNull();
      expect(started).toBe(2);
      expect(await editedAudits()).toBe(0);
    }
  });

  it('mid-transaction failure rolls back edit, audit and notice', async () => {
    const closure = await schedule('seller', 24, 48);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b81_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b81 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b81_fail_trigger
      BEFORE INSERT ON seller_closure_audit_log
      FOR EACH ROW WHEN (NEW.action = 'edited')
      EXECUTE FUNCTION b81_fail()`);
    const now = Date.now();
    const body = {
      startsAt: new Date(now + 30 * HOUR).toISOString(),
      endsAt: new Date(now + 54 * HOUR).toISOString(),
      expectedVersion: closure.version,
    };
    await edit('seller', closure.id, body).expect(500);
    const row = await prisma.sellerClosure.findUniqueOrThrow({
      where: { id: closure.id },
    });
    expect(row.startsAt.toISOString()).toBe(closure.startsAt);
    expect(row.version).toBe(closure.version);
    expect(await editedAudits()).toBe(0);
    expect(await editedNotices()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b81_fail_trigger ON seller_closure_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b81_fail()');
    await edit('seller', closure.id, body).expect(200);
    expect(await editedAudits()).toBe(1);
    expect(await editedNotices()).toBe(1);
  });
});
