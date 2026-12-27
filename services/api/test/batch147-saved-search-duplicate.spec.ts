import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/** الدفعة 147: نسخ بحث محفوظ معطَّلاً — PostgreSQL معزول. */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Saved search duplicate disabled (batch 147)', () => {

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

  const duplicate = (id: string, body: object, role = 'customer') =>
    http().post(`/customer/saved-searches/${id}/duplicate`)
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedSearchAuditLog.count({
    where: { action: 'saved_search_duplicated' },
  });
  async function sourceSearch(): Promise<string> {
    const created = await http().post('/customer/saved-searches')
      .set(as('customer')).send({
        name: 'قهوة سرية', query: 'قهوة',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        minPriceYer: 1000, maxPriceYer: 9000, inStockOnly: true,
      }).expect(201);
    return created.body.data.id as string;
  }

  it('duplicates disabled with same filters, zero alerts, audit clean, resend 409', async () => {
    const id = await sourceSearch();
    const res = await duplicate(id, { name: 'قهوة أرخص' }).expect(201);
    const search = res.body.data.search;
    expect(res.body.data.sourceId).toBe(id);
    expect(search).toMatchObject({
      name: 'قهوة أرخص', query: 'قهوة',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      minPriceYer: 1000, maxPriceYer: 9000, inStockOnly: true,
      isActive: false, alertCount: 0, lastAlertedAt: null,
    });
    expect(await prisma.customerSavedSearchMatch.count({
      where: { searchId: search.id },
    })).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.customerSavedSearchAuditLog
      .findFirstOrThrow({ where: { action: 'saved_search_duplicated' } });
    expect(JSON.stringify(audit)).not.toContain('قهوة أرخص');
    expect(JSON.stringify(audit)).not.toContain('قهوة سرية');
    await duplicate(id, { name: 'قهوة أرخص' }).expect(409);
    expect(await prisma.customerSavedSearch.count({
      where: { name: 'قهوة أرخص' },
    })).toBe(1);
    expect(await audits()).toBe(1);
    // تفعيل صريح قائم يعمل على النسخة.
    await http().patch(`/customer/saved-searches/${search.id}`)
      .set(as('customer')).send({ isActive: true }).expect(200);
  });

  it('isolation, roles, strict body, name rules', async () => {
    const id = await sourceSearch();
    await duplicate(id, { name: 'نسخة' }, 'customer2').expect(404);
    await duplicate('nope', { name: 'نسخة' }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await duplicate(id, { name: 'نسخة' }, role).expect(403);
    }
    await http().post(`/customer/saved-searches/${id}/duplicate`)
      .send({ name: 'نسخة' }).expect(401);
    await duplicate(id, {}).expect(400);
    await duplicate(id, { name: '' }).expect(400);
    await duplicate(id, { name: 'أ'.repeat(61) }).expect(400);
    await duplicate(id, { name: 'قهوة سرية' }).expect(409);
    await duplicate(id, { name: 'نسخة', hacker: true }).expect(400);
    expect(await prisma.customerSavedSearch.count()).toBe(1);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const id = await sourceSearch();
    const [a, b] = await Promise.all([
      duplicate(id, { name: 'سباق' }),
      duplicate(id, { name: 'سباق' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.customerSavedSearch.count({
      where: { name: 'سباق' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    const id = await sourceSearch();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b147_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b147 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b147_fail_trigger
      BEFORE INSERT ON customer_saved_search_audit_log
      FOR EACH ROW WHEN (NEW.action = 'saved_search_duplicated')
      EXECUTE FUNCTION b147_fail()`);
    await duplicate(id, { name: 'مكتب' }).expect(500);
    expect(await prisma.customerSavedSearch.count({
      where: { name: 'مكتب' },
    })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b147_fail_trigger ON customer_saved_search_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b147_fail()');
    await duplicate(id, { name: 'مكتب' }).expect(201);
    expect(await audits()).toBe(1);
  });
});
