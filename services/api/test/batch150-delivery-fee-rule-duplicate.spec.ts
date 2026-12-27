import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/** الدفعة 150: نسخ قاعدة رسم توصيل معطَّلة — PostgreSQL معزول. */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Delivery fee rule duplicate disabled (batch 150)', () => {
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
    await http().post('/admin/staff/invite').set(as('admin'))
      .send({ phone: '770000104', staffRole: 'readonly', nameAr: 'موظف تقارير' })
      .expect(200);
    tokens.readonly = await login('770000104');
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const duplicate = (id: string, body: object, role = 'admin') =>
    http().post(`/admin/delivery-fee-rules/${id}/duplicate`)
      .set(as(role)).send(body);
  const audits = () => prisma.deliveryFeeAuditLog.count({
    where: { action: 'duplicated' },
  });
  async function sourceRule() {
    const row = await prisma.deliveryFeeRule.findFirstOrThrow({
      where: { isDemo: true, isActive: true }, orderBy: { seq: 'asc' },
    });
    return row;
  }

  it('duplicates disabled demo with same fee and scope, resend 409, variant period ok', async () => {
    const source = await sourceRule();
    const body = { reason: 'تجهيز قاعدة قريبة' };
    const res = await duplicate(source.id, body).expect(201);
    const rule = res.body.data.rule;
    expect(res.body.data.sourceId).toBe(source.id);
    expect(rule).toMatchObject({
      governorateCode: source.governorateCode,
      districtCode: source.districtCode,
      feeYer: source.feeYer,
      freeThresholdYer: source.freeThresholdYer,
      isActive: false, isDemo: true,
      effectiveFrom: source.effectiveFrom.toISOString(),
    });
    expect(await audits()).toBe(1);
    const audit = await prisma.deliveryFeeAuditLog
      .findFirstOrThrow({ where: { action: 'duplicated' } });
    expect(JSON.stringify(audit.before)).toContain(source.id);
    await duplicate(source.id, body).expect(409);
    expect(await audits()).toBe(1);
    const variant = await duplicate(source.id, {
      reason: 'مدة بديلة صريحة',
      effectiveFrom: new Date(Date.now() + 30 * 24 * 3_600_000).toISOString(),
      effectiveUntil: null,
    }).expect(201);
    expect(variant.body.data.rule.isActive).toBe(false);
    expect(await audits()).toBe(2);
    // لا قاعدة حقيقية نشطة ظهرت من النسخ.
    expect(await prisma.deliveryFeeRule.count({
      where: { isActive: true, isDemo: false },
    })).toBe(0);
  });

  it('roles, strict body, reason and period rules', async () => {
    const source = await sourceRule();
    const body = { reason: 'سبب موثق' };
    await duplicate('nope', body).expect(404);
    for (const role of ['customer', 'seller', 'driver', 'readonly']) {
      await duplicate(source.id, body, role).expect(403);
    }
    await http().post(`/admin/delivery-fee-rules/${source.id}/duplicate`)
      .send(body).expect(401);
    await duplicate(source.id, {}).expect(400);
    await duplicate(source.id, { ...body, feeYer: 1 }).expect(400);
    await duplicate(source.id, {
      ...body,
      effectiveFrom: '2027-02-01T00:00:00.000Z',
      effectiveUntil: '2027-01-01T00:00:00.000Z',
    }).expect(400);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const source = await sourceRule();
    const body = { reason: 'سبب موثق' };
    const [a, b] = await Promise.all([
      duplicate(source.id, body), duplicate(source.id, body),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.deliveryFeeRule.count({
      where: { isActive: false, feeYer: source.feeYer, note: source.note },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit, then succeeds', async () => {
    const source = await sourceRule();
    const before = await prisma.deliveryFeeRule.count();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b150_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b150 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b150_fail_trigger
      BEFORE INSERT ON delivery_fee_audit_log
      FOR EACH ROW WHEN (NEW.action = 'duplicated')
      EXECUTE FUNCTION b150_fail()`);
    const body = { reason: 'سبب موثق' };
    await duplicate(source.id, body).expect(500);
    expect(await prisma.deliveryFeeRule.count()).toBe(before);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b150_fail_trigger ON delivery_fee_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b150_fail()');
    await duplicate(source.id, body).expect(201);
    expect(await prisma.deliveryFeeRule.count()).toBe(before + 1);
    expect(await audits()).toBe(1);
  });
});
