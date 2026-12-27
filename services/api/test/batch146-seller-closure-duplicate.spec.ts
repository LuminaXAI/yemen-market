import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/** الدفعة 146: نسخ إغلاق بائع منتهٍ مجدولاً — PostgreSQL معزول. */
const PHONES = {
  customer: '770000001', seller: '770000003', seller2: '770000006',
  admin: '770000004', driver: '770000005',
};
const DAY = 24 * 3600_000;
describe('Seller closure duplicate as scheduled (batch 146)', () => {

  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const duplicate = (id: string, body: object, role = 'seller') =>
    http().post(`/seller/store-closure/${id}/duplicate`).set(as(role)).send(body);
  const audits = () => prisma.sellerClosureAuditLog.count({
    where: { action: 'duplicated' },
  });
  async function endedClosure(): Promise<string> {
    const now = Date.now();
    const created = await http().post('/seller/store-closure')
      .set(as('seller')).send({
        startsAt: new Date(now + DAY).toISOString(),
        endsAt: new Date(now + 3 * DAY).toISOString(),
        messageAr: 'إجازة موسمية سرية', messageEn: 'Seasonal break',
      }).expect(201);
    const id = created.body.data.closure.id as string;
    await http().post(`/seller/store-closure/${id}/cancel`)
      .set(as('seller')).send({}).expect(200);
    return id;
  }

  it('duplicates cancelled closure scheduled with source duration, audit clean, resend 409', async () => {
    const id = await endedClosure();
    const startsAt = new Date(Date.now() + 7 * DAY);
    const res = await duplicate(id, {
      startsAt: startsAt.toISOString(), reason: 'إجازة قادمة',
    }).expect(201);
    const closure = res.body.data.closure;
    expect(res.body.data.sourceId).toBe(id);
    expect(closure).toMatchObject({
      state: 'scheduled', messageAr: 'إجازة موسمية سرية',
      messageEn: 'Seasonal break',
      startedNotifiedAt: null, endedNotifiedAt: null,
    });
    expect(new Date(closure.endsAt).getTime()
      - new Date(closure.startsAt).getTime()).toBe(2 * DAY);
    expect(await audits()).toBe(1);
    const audit = await prisma.sellerClosureAuditLog.findFirstOrThrow({
      where: { action: 'duplicated' },
    });
    expect(JSON.stringify(audit)).not.toContain('إجازة موسمية سرية');
    // إعادة الإرسال بنفس النافذة تداخل 409 بلا نسخة ثانية.
    await duplicate(id, { startsAt: startsAt.toISOString() }).expect(409);
    expect(await prisma.sellerClosure.count({
      where: { startsAt },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('isolation, roles, strict body, source and window rules', async () => {
    const id = await endedClosure();
    const future = new Date(Date.now() + 10 * DAY).toISOString();
    await duplicate(id, { startsAt: future }, 'seller2').expect(404);
    await duplicate('nope', { startsAt: future }).expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await duplicate(id, { startsAt: future }, role).expect(403);
    }
    await http().post(`/seller/store-closure/${id}/duplicate`)
      .send({ startsAt: future }).expect(401);
    await duplicate(id, {}).expect(400);
    await duplicate(id, {
      startsAt: new Date(Date.now() - DAY).toISOString(),
    }).expect(400);
    await duplicate(id, {
      startsAt: new Date(Date.now() + 91 * DAY).toISOString(),
    }).expect(400);
    await duplicate(id, {
      startsAt: future,
      endsAt: new Date(Date.now() + 10 * DAY + 60_000).toISOString(),
    }).expect(400);
    await duplicate(id, { startsAt: future, hacker: true }).expect(400);
    // مصدر مجدول لا يُنسخ.
    const scheduled = await http().post('/seller/store-closure')
      .set(as('seller')).send({
        startsAt: new Date(Date.now() + 20 * DAY).toISOString(),
        endsAt: new Date(Date.now() + 21 * DAY).toISOString(),
      }).expect(201);
    await duplicate(scheduled.body.data.closure.id, {
      startsAt: new Date(Date.now() + 30 * DAY).toISOString(),
    }).expect(409);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const id = await endedClosure();
    const startsAt = new Date(Date.now() + 7 * DAY).toISOString();
    const [a, b] = await Promise.all([
      duplicate(id, { startsAt }),
      duplicate(id, { startsAt }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.sellerClosure.count({
      where: { startsAt: new Date(startsAt) },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy, audit and notice', async () => {
    const id = await endedClosure();
    const startsAt = new Date(Date.now() + 7 * DAY);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b146_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b146 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b146_fail_trigger
      BEFORE INSERT ON seller_closure_audit_log
      FOR EACH ROW WHEN (NEW.action = 'duplicated')
      EXECUTE FUNCTION b146_fail()`);
    await duplicate(id, { startsAt: startsAt.toISOString() }).expect(500);
    expect(await prisma.sellerClosure.count({ where: { startsAt } })).toBe(0);
    expect(await audits()).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'seller_closure_duplicated' },
    })).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b146_fail_trigger ON seller_closure_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b146_fail()');
    await duplicate(id, { startsAt: startsAt.toISOString() }).expect(201);
    expect(await audits()).toBe(1);
  });
});
