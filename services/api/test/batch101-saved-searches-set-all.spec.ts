import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 101: تفعيل/إيقاف كل البحوث المحفوظة —
 * عزل وأدوار وجسم صارم وعدم تكرار عند بلوغ الحالة
 * وتدقيق بعدّاد متأثر ولا أثر رجعي وتزامن وحقن
 * فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Saved searches set all active (batch 101)', () => {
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

  const create = (name: string, role = 'customer', extra: object = {}) =>
    http().post('/customer/saved-searches').set(as(role))
      .send({ name, query: 'قهوة', ...extra });
  const setAll = (isActive: boolean, role = 'customer') =>
    http().patch('/customer/saved-searches').set(as(role))
      .send({ isActive });
  const audits = (action: string) =>
    prisma.customerSavedSearchAuditLog.count({ where: { action } });
  const states = async () => prisma.customerSavedSearch.findMany({
    orderBy: { seq: 'asc' },
    select: { name: true, isActive: true, version: true, alertCount: true },
  });

  it('deactivates all affecting only active; repeat no-op; reactivates', async () => {
    await create('بحث أول').expect(201);
    const second = (await create('بحث ثانٍ').expect(201)).body.data;
    await create('بحث موقوف', 'customer', { isActive: false }).expect(201);
    await http().patch(`/customer/saved-searches/${second.id}`)
      .set(as('customer')).send({ isActive: false }).expect(200);
    await http().patch(`/customer/saved-searches/${second.id}`)
      .set(as('customer')).send({ isActive: true }).expect(200);

    const res = await setAll(false).expect(200);
    expect(res.body.data).toEqual({
      isActive: false, affectedCount: 2, alreadyInStateCount: 1,
      totalCount: 3, alreadyApplied: false,
    });
    expect((await states()).every((r) => !r.isActive)).toBe(true);
    expect(await audits('saved_searches_deactivated_all')).toBe(1);
    const audit = await prisma.customerSavedSearchAuditLog
      .findFirstOrThrow({
        where: { action: 'saved_searches_deactivated_all' },
      });
    expect(audit.affectedCount).toBe(2);
    expect(audit.searchIdSnapshot).toBeNull();

    const again = await setAll(false).expect(200);
    expect(again.body.data).toMatchObject({
      affectedCount: 0, alreadyInStateCount: 3, alreadyApplied: true,
    });
    expect(await audits('saved_searches_deactivated_all')).toBe(1);

    const back = await setAll(true).expect(200);
    expect(back.body.data).toMatchObject({
      isActive: true, affectedCount: 3, alreadyInStateCount: 0,
      totalCount: 3, alreadyApplied: false,
    });
    expect((await states()).every((r) => r.isActive)).toBe(true);
    expect(await audits('saved_searches_activated_all')).toBe(1);
    // لا أثر رجعي: عدّادات التنبيه باقية صفراً.
    expect((await states()).every((r) => r.alertCount === 0)).toBe(true);
  });

  it('empty is no-op; isolation, roles and strict body', async () => {
    const empty = await setAll(false, 'customer2').expect(200);
    expect(empty.body.data).toMatchObject({
      affectedCount: 0, totalCount: 0, alreadyApplied: true,
    });
    await create('بحثي').expect(201);
    await create('بحث غيري', 'customer2').expect(201);
    await setAll(false).expect(200);
    const rows = await states();
    expect(rows.find((r) => r.name === 'بحثي')?.isActive).toBe(false);
    expect(rows.find((r) => r.name === 'بحث غيري')?.isActive).toBe(true);
    for (const role of ['seller', 'admin', 'driver']) {
      await setAll(true, role).expect(403);
    }
    await http().patch('/customer/saved-searches')
      .send({ isActive: true }).expect(401);
    await http().patch('/customer/saved-searches').set(as('customer'))
      .send({ isActive: 'yes' }).expect(400);
    await http().patch('/customer/saved-searches').set(as('customer'))
      .send({ isActive: true, hacker: true }).expect(400);
    await http().patch('/customer/saved-searches').set(as('customer'))
      .send({}).expect(400);
    expect(await audits('saved_searches_activated_all')).toBe(0);
  });

  it('concurrent same direction once; opposite race consistent', async () => {
    await create('بحث تزامن').expect(201);
    await create('بحث تزامن ثانٍ').expect(201);
    const [a, b] = await Promise.all([setAll(false), setAll(false)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.affectedCount, b.body.data.affectedCount]
      .sort()).toEqual([0, 2]);
    expect(await audits('saved_searches_deactivated_all')).toBe(1);
    expect((await states()).every((r) => !r.isActive)).toBe(true);

    const [c, d] = await Promise.all([setAll(true), setAll(false)]);
    expect([c.status, d.status]).toEqual([200, 200]);
    const final = await states();
    expect(new Set(final.map((r) => r.isActive)).size).toBe(1);
  });

  it('mid-transaction failure rolls back toggle and audit', async () => {
    await create('بحث فشل').expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b101_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b101 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b101_fail_trigger
      BEFORE INSERT ON customer_saved_search_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'saved_searches_deactivated_all')
      EXECUTE FUNCTION b101_fail()`);
    await setAll(false).expect(500);
    expect((await states())[0].isActive).toBe(true);
    expect(await audits('saved_searches_deactivated_all')).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b101_fail_trigger ON customer_saved_search_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b101_fail()');
    const res = await setAll(false).expect(200);
    expect(res.body.data.affectedCount).toBe(1);
    expect(await audits('saved_searches_deactivated_all')).toBe(1);
  });
});
