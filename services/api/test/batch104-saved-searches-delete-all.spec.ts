import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 104: حذف كل البحوث المحفوظة — عزل وأدوار
 * وجسم صارم وعدم تكرار عند الفراغ وتدقيق بعدّاد
 * المحذوف ومطالبات مطابقة تزول وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Saved searches delete all (batch 104)', () => {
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
  const deleteAll = (role = 'customer') =>
    http().delete('/customer/saved-searches').set(as(role));
  const audits = () => prisma.customerSavedSearchAuditLog.count({
    where: { action: 'saved_searches_deleted_all' },
  });
  const names = async () => (await prisma.customerSavedSearch.findMany({
    orderBy: { seq: 'asc' }, select: { name: true },
  })).map((r) => r.name);

  it('deletes all own searches with audit count; repeat is no-op', async () => {
    const first = (await create('بحث أول').expect(201)).body.data;
    await create('بحث ثانٍ').expect(201);
    await create('بحث موقوف', 'customer', { isActive: false }).expect(201);
    const customer = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES.customer } },
    });
    const product = await prisma.product.findFirstOrThrow({
      select: { id: true },
    });
    await prisma.customerSavedSearchMatch.create({
      data: {
        searchId: first.id, customerId: customer.id,
        productId: product.id,
      },
    });

    const res = await deleteAll().expect(200);
    expect(res.body.data).toEqual({
      deletedCount: 3, alreadyApplied: false,
    });
    expect(await names()).toEqual([]);
    expect(await prisma.customerSavedSearchMatch.count()).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.customerSavedSearchAuditLog
      .findFirstOrThrow({
        where: { action: 'saved_searches_deleted_all' },
      });
    expect(audit.affectedCount).toBe(3);
    expect(audit.searchIdSnapshot).toBeNull();
    expect(JSON.stringify(audit)).not.toContain('قهوة');

    const again = await deleteAll().expect(200);
    expect(again.body.data).toEqual({
      deletedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(1);
  });

  it('empty is no-op; isolation, roles and strict body', async () => {
    const empty = await deleteAll('customer2').expect(200);
    expect(empty.body.data).toEqual({
      deletedCount: 0, alreadyApplied: true,
    });
    await create('بحثي').expect(201);
    await create('بحث غيري', 'customer2').expect(201);
    await deleteAll().expect(200);
    expect(await names()).toEqual(['بحث غيري']);
    for (const role of ['seller', 'admin', 'driver']) {
      await deleteAll(role).expect(403);
    }
    await http().delete('/customer/saved-searches').expect(401);
    await http().delete('/customer/saved-searches').set(as('customer2'))
      .send({ hacker: true }).expect(400);
    await http().delete('/customer/saved-searches').set(as('customer2'))
      .send(['x']).expect(400);
    expect(await names()).toEqual(['بحث غيري']);
    expect(await audits()).toBe(1);
  });

  it('concurrent delete-all once; race with create consistent', async () => {
    await create('بحث تزامن').expect(201);
    await create('بحث تزامن ثانٍ').expect(201);
    const [a, b] = await Promise.all([deleteAll(), deleteAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deletedCount, b.body.data.deletedCount]
      .sort()).toEqual([0, 2]);
    expect(await audits()).toBe(1);
    expect(await names()).toEqual([]);

    const [c, d] = await Promise.all([
      create('بحث سباق'), deleteAll(),
    ]);
    expect(c.status).toBe(201);
    expect(d.status).toBe(200);
    // إما أُنشئ بعد الحذف فيبقى، أو قبله فيُحذف معه؛ لا حالة وسطى.
    const remaining = await names();
    expect(remaining.length === 0
      || (remaining.length === 1 && remaining[0] === 'بحث سباق'))
      .toBe(true);
  });

  it('mid-transaction failure rolls back delete and audit', async () => {
    await create('بحث فشل').expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b104_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b104 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b104_fail_trigger
      BEFORE INSERT ON customer_saved_search_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'saved_searches_deleted_all')
      EXECUTE FUNCTION b104_fail()`);
    await deleteAll().expect(500);
    expect(await names()).toEqual(['بحث فشل']);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b104_fail_trigger ON customer_saved_search_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b104_fail()');
    const res = await deleteAll().expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
