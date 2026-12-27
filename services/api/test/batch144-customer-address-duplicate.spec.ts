import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 144: نسخ العميل عنوانه المحفوظ
 * باسم جديد غير افتراضي — عزل وأدوار وجسم
 * صارم واسم مكرر وحد عناوين وتدقيق بلا
 * محتوى وتزامن وحقن فشل rollback
 * — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Customer address duplicate (batch 144)', () => {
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

  const payload = (overrides: Record<string, unknown> = {}) => ({
    label: 'المنزل السري',
    recipientName: 'مستلم سري',
    phone: '771234567',
    governorateCode: 'sanaa-city',
    districtCode: 'al-tahrir',
    neighborhood: 'حي سري',
    street: 'شارع سري 5',
    landmark: 'قرب مكان سري',
    ...overrides,
  });
  const create = (role = 'customer', overrides = {}) =>
    http().post('/customer/addresses').set(as(role))
      .send(payload(overrides));
  const duplicate = (id: string, body: object, role = 'customer') =>
    http().post(`/customer/addresses/${id}/duplicate`)
      .set(as(role)).send(body);
  const audits = () => prisma.customerAddressAuditLog.count({
    where: { action: 'address_duplicated' },
  });
  async function sourceId(): Promise<string> {
    const res = await create().expect(201);
    return res.body.data.id as string;
  }

  it('duplicates own address non-default with new label, audit clean, resend 409', async () => {
    const id = await sourceId();
    const res = await duplicate(id, { label: 'العمل' }).expect(201);
    const copy = res.body.data.address;
    expect(copy).toMatchObject({
      label: 'العمل', recipientName: 'مستلم سري',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      street: 'شارع سري 5', isDefault: false,
    });
    expect(copy.id).not.toBe(id);
    expect(res.body.data.sourceId).toBe(id);
    // الافتراضي الأصلي باقٍ وحده.
    const listed = await http().get('/customer/addresses')
      .set(as('customer')).expect(200);
    expect(listed.body.data).toHaveLength(2);
    expect(listed.body.data.filter(
      (a: { isDefault: boolean }) => a.isDefault,
    )).toHaveLength(1);
    expect(await audits()).toBe(1);
    const audit = await prisma.customerAddressAuditLog
      .findFirstOrThrow({ where: { action: 'address_duplicated' } });
    const auditText = JSON.stringify(audit);
    expect(auditText).not.toContain('شارع سري');
    expect(auditText).not.toContain('771234567');
    expect(auditText).not.toContain('العمل');
    // إعادة الإرسال بنفس الاسم 409 بلا نسخة أو تدقيق ثانٍ.
    await duplicate(id, { label: 'العمل' }).expect(409);
    expect(await prisma.customerAddress.count({
      where: { label: 'العمل' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('isolation, roles, strict body, label rules', async () => {
    const id = await sourceId();
    await duplicate(id, { label: 'نسخة' }, 'customer2').expect(404);
    await duplicate('nope', { label: 'نسخة' }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await duplicate(id, { label: 'نسخة' }, role).expect(403);
    }
    await http().post(`/customer/addresses/${id}/duplicate`)
      .send({ label: 'نسخة' }).expect(401);
    await duplicate(id, {}).expect(400);
    await duplicate(id, { label: 'x' }).expect(400);
    await duplicate(id, { label: 'أ'.repeat(51) }).expect(400);
    await duplicate(id, { label: 'المنزل السري' }).expect(409);
    await duplicate(id, { label: 'نسخة', hacker: true }).expect(400);
    expect(await prisma.customerAddress.count()).toBe(1);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const id = await sourceId();
    const [a, b] = await Promise.all([
      duplicate(id, { label: 'الأهل' }),
      duplicate(id, { label: 'الأهل' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.customerAddress.count({
      where: { label: 'الأهل' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    const id = await sourceId();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b144_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b144 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b144_fail_trigger
      BEFORE INSERT ON customer_address_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'address_duplicated')
      EXECUTE FUNCTION b144_fail()`);
    await duplicate(id, { label: 'المكتب' }).expect(500);
    expect(await prisma.customerAddress.count({
      where: { label: 'المكتب' },
    })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b144_fail_trigger ON customer_address_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b144_fail()');
    await duplicate(id, { label: 'المكتب' }).expect(201);
    expect(await audits()).toBe(1);
  });
});
