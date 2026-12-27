import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/** الدفعة 149: نسخ قالب رد دعم معطَّلاً — PostgreSQL معزول. */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Support template duplicate disabled (batch 149)', () => {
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
      .send({ phone: '770000103', staffRole: 'readonly', nameAr: 'موظف تقارير' })
      .expect(200);
    tokens.readonly = await login('770000103');
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const duplicate = (id: string, body: object, role = 'admin') =>
    http().post(`/admin/support/templates/${id}/duplicate`)
      .set(as(role)).send(body);
  const audits = () => prisma.supportAuditLog.count({
    where: { action: 'template_duplicated' },
  });
  async function sourceTemplate(): Promise<string> {
    const created = await http().post('/admin/support/templates')
      .set(as('admin')).send({
        titleAr: 'رد سري موسمي', bodyAr: 'نص رد لا يظهر في التدقيق',
        category: 'delivery', sortOrder: 7,
      }).expect(201);
    return created.body.data.id as string;
  }

  it('duplicates disabled with same body, clean audit, resend 409, then explicit enable', async () => {
    const id = await sourceTemplate();
    const body = { titleAr: 'رد موسمي جديد', reason: 'تجديد رد موسمي' };
    const res = await duplicate(id, body).expect(201);
    const template = res.body.data.template;
    expect(res.body.data.sourceId).toBe(id);
    expect(template).toMatchObject({
      titleAr: 'رد موسمي جديد', bodyAr: 'نص رد لا يظهر في التدقيق',
      category: 'delivery', sortOrder: 7, isActive: false,
    });
    expect(await audits()).toBe(1);
    const audit = await prisma.supportAuditLog
      .findFirstOrThrow({ where: { action: 'template_duplicated' } });
    expect(JSON.stringify(audit)).not.toContain('رد موسمي جديد');
    expect(JSON.stringify(audit)).not.toContain('نص رد لا يظهر');
    await duplicate(id, body).expect(409);
    expect(await prisma.supportTemplate.count({
      where: { titleAr: 'رد موسمي جديد' },
    })).toBe(1);
    expect(await audits()).toBe(1);
    await http().post(`/admin/support/templates/${template.id}/activate`)
      .set(as('admin')).send({ reason: 'تفعيل بعد مراجعة' }).expect(200);
  });

  it('roles, strict body, title and reason rules', async () => {
    const id = await sourceTemplate();
    const body = { titleAr: 'نسخة قالب', reason: 'سبب موثق' };
    await duplicate('nope', body).expect(404);
    for (const role of ['customer', 'seller', 'driver', 'readonly']) {
      await duplicate(id, body, role).expect(403);
    }
    await http().post(`/admin/support/templates/${id}/duplicate`)
      .send(body).expect(401);
    await duplicate(id, { reason: 'سبب موثق' }).expect(400);
    await duplicate(id, { titleAr: 'نسخة قالب' }).expect(400);
    await duplicate(id, { titleAr: 'رد سري موسمي', reason: 'سبب موثق' }).expect(409);
    await duplicate(id, { ...body, hacker: true }).expect(400);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const id = await sourceTemplate();
    const body = { titleAr: 'سباق قالب', reason: 'سبب موثق' };
    const [a, b] = await Promise.all([duplicate(id, body), duplicate(id, body)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.supportTemplate.count({
      where: { titleAr: 'سباق قالب' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit, then succeeds', async () => {
    const id = await sourceTemplate();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b149_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b149 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b149_fail_trigger
      BEFORE INSERT ON support_audit_log
      FOR EACH ROW WHEN (NEW.action = 'template_duplicated')
      EXECUTE FUNCTION b149_fail()`);
    const body = { titleAr: 'قالب مكتب', reason: 'سبب موثق' };
    await duplicate(id, body).expect(500);
    expect(await prisma.supportTemplate.count({
      where: { titleAr: 'قالب مكتب' },
    })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b149_fail_trigger ON support_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b149_fail()');
    await duplicate(id, body).expect(201);
    expect(await audits()).toBe(1);
  });
});
