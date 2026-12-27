import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 111: حذف كل عناوين العميل المحفوظة —
 * بما فيها الافتراضي، لقطات الطلبات والسلة لا
 * تُمسّ، عزل وأدوار وجسم صارم وعدم تكرار عند
 * الفراغ وتدقيق بعدّاد بلا محتوى عنوان وتزامن
 * وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Addresses delete all (batch 111)', () => {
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
  const deleteAll = (role = 'customer') =>
    http().delete('/customer/addresses').set(as(role));
  const audits = () => prisma.customerAddressAuditLog.count({
    where: { action: 'addresses_deleted_all' },
  });
  const userOf = (role = 'customer') => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  const addressCount = async (role = 'customer') => {
    const user = await userOf(role);
    return prisma.customerAddress.count({ where: { customerId: user.id } });
  };

  it('deletes all incl. default, cart kept, repeat no-op, audit clean', async () => {
    await create().expect(201);
    await create('customer', { label: 'العمل', street: 'شارع العمل' })
      .expect(201);
    await create('customer', { label: 'الأهل', street: 'شارع الأهل' })
      .expect(201);
    expect(await addressCount()).toBe(3);
    // سلة قائمة لا تُمسّ بالحذف.
    await http().post('/cart/items').set(as('customer')).send({
      productId: 'prod-yemeni-coffee', variantId: 'var-coffee-500g',
      quantity: 1,
    }).expect(201);

    const res = await deleteAll().expect(200);
    expect(res.body.data).toEqual({
      deletedCount: 3, hadDefault: true, alreadyApplied: false,
    });
    expect(await addressCount()).toBe(0);
    const listed = await http().get('/customer/addresses')
      .set(as('customer')).expect(200);
    expect(listed.body.data).toEqual([]);
    const user = await userOf();
    expect(await prisma.cartItem.count({
      where: { customerId: user.id },
    })).toBe(1);
    expect(await audits()).toBe(1);
    const audit = await prisma.customerAddressAuditLog.findFirstOrThrow({});
    expect(audit.deletedCount).toBe(3);
    expect(audit.hadDefault).toBe(true);
    const auditText = JSON.stringify(audit);
    for (const secret of ['سري', '771234567', 'شارع']) {
      expect(auditText).not.toContain(secret);
    }

    const again = await deleteAll().expect(200);
    expect(again.body.data).toEqual({
      deletedCount: 0, hadDefault: false, alreadyApplied: true,
    });
    expect(await audits()).toBe(1);
    // عنوان جديد بعد الحذف يصير افتراضياً كالمعتاد.
    const fresh = await create().expect(201);
    expect(fresh.body.data.isDefault).toBe(true);
  });

  it('empty no-op; isolation, roles and strict body', async () => {
    const empty = await deleteAll('customer2').expect(200);
    expect(empty.body.data).toEqual({
      deletedCount: 0, hadDefault: false, alreadyApplied: true,
    });
    await create().expect(201);
    await create('customer2').expect(201);
    await deleteAll().expect(200);
    expect(await addressCount()).toBe(0);
    expect(await addressCount('customer2')).toBe(1);
    for (const role of ['seller', 'admin', 'driver']) {
      await deleteAll(role).expect(403);
    }
    await http().delete('/customer/addresses').expect(401);
    await http().delete('/customer/addresses').set(as('customer2'))
      .send({ hacker: true }).expect(400);
    await http().delete('/customer/addresses').set(as('customer2'))
      .send(['x']).expect(400);
    expect(await addressCount('customer2')).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('concurrent delete-all once; race with create consistent', async () => {
    await create().expect(201);
    await create('customer', { label: 'ثانٍ' }).expect(201);
    const [a, b] = await Promise.all([deleteAll(), deleteAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deletedCount, b.body.data.deletedCount]
      .sort()).toEqual([0, 2]);
    expect(await audits()).toBe(1);
    expect(await addressCount()).toBe(0);

    const [created, deleted] = await Promise.all([
      create('customer', { label: 'سباق' }), deleteAll(),
    ]);
    expect(created.status).toBe(201);
    expect(deleted.status).toBe(200);
    // إما أُنشئ قبل الحذف فحُذف، أو بعده فبقي وحده افتراضياً.
    const remaining = await addressCount();
    expect([0, 1]).toContain(remaining);
    expect(deleted.body.data.deletedCount).toBe(remaining === 0 ? 1 : 0);
    if (remaining === 1) {
      const row = await prisma.customerAddress.findFirstOrThrow({});
      expect(row.isDefault).toBe(true);
    }
  });

  it('mid-transaction failure rolls back delete and audit', async () => {
    await create().expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b111_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b111 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b111_fail_trigger
      BEFORE INSERT ON customer_address_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'addresses_deleted_all')
      EXECUTE FUNCTION b111_fail()`);
    await deleteAll().expect(500);
    expect(await addressCount()).toBe(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b111_fail_trigger ON customer_address_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b111_fail()');
    const res = await deleteAll().expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
