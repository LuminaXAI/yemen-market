import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { requiredPermission } from '../src/auth/permissions';
import { resetTestDatabase } from './reset-test-db';

const PHONES = { customer: '770000001', seller: '770000003', admin: '770000004', driver: '770000005', driver2: '770000007' };
describe('Driver availability (batch 70)', () => {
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
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }) });
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  async function createPreparedOrder() {
    const res = await http().post('/orders').set(as('customer')).send({
      customerName: 'عميل تجريبي', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير قرب الجامعة',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
      paymentMethod: 'cod',
    }).expect(201);
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${res.body.data.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    return res.body.data;
  }
  const setAvail = (role: string, body: object) =>
    http().put('/driver/availability').set(as(role)).send(body);

  it('driver declares availability, admin lists without phones, resend is idempotent', async () => {
    expect(requiredPermission('GET', '/admin/drivers/availability'))
      .toEqual({ permission: 'delivery:read', shared: false });
    const before = await http().get('/driver/availability')
      .set(as('driver')).expect(200);
    expect(before.body.data.availability.status).toBe('unknown');

    const until = new Date(Date.now() + 6 * 3600_000).toISOString();
    const set = await setAvail('driver', {
      status: 'unavailable', unavailableUntil: until,
      preferredGovernorateCode: 'sanaa-city', expectedVersion: 0,
    }).expect(200);
    expect(set.body.data.alreadyApplied).toBe(false);
    expect(set.body.data.availability.status).toBe('unavailable');

    const again = await setAvail('driver', {
      status: 'unavailable', unavailableUntil: until,
      preferredGovernorateCode: 'sanaa-city',
      expectedVersion: set.body.data.availability.version,
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await prisma.driverAvailabilityAuditLog.count()).toBe(1);

    // إصدار قديم وجسم صارم وقيم غير صالحة.
    await setAvail('driver', { status: 'available', expectedVersion: 99 })
      .expect(409);
    await setAvail('driver', { status: 'busy' }).expect(400);
    await setAvail('driver', { status: 'available', extra: 1 }).expect(400);
    await setAvail('driver', {
      status: 'available', unavailableUntil: until,
    }).expect(400);
    await setAvail('driver', {
      status: 'unavailable',
      unavailableUntil: new Date(Date.now() - 1000).toISOString(),
    }).expect(400);
    await setAvail('driver', {
      status: 'available', preferredGovernorateCode: 'no-such-gov',
    }).expect(400);

    // عزل أدوار.
    await http().get('/driver/availability').expect(401);
    await http().get('/driver/availability').set(as('customer')).expect(403);
    await setAvail('seller', { status: 'available' }).expect(403);
    const other = await http().get('/driver/availability')
      .set(as('driver2')).expect(200);
    expect(other.body.data.availability.status).toBe('unknown');

    const list = await http().get('/admin/drivers/availability')
      .set(as('admin')).expect(200);
    expect(list.body.data.counts.unavailable).toBe(1);
    expect(list.body.data.counts.unknown).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(list.body)).not.toContain('770000005');
    const filtered = await http()
      .get('/admin/drivers/availability?status=unavailable')
      .set(as('admin')).expect(200);
    expect(filtered.body.data.items).toHaveLength(1);
    await http().get('/admin/drivers/availability?status=bogus')
      .set(as('admin')).expect(400);
    await http().get('/admin/drivers/availability')
      .set(as('driver')).expect(403);

    const unified = await http()
      .get('/admin/audit?source=driver_availability&pageSize=50')
      .set(as('admin')).expect(200);
    expect(JSON.stringify(unified.body)).toContain('driver_availability_set');
  });

  it('unavailable blocks new shipment assignment, available and unknown do not', async () => {
    const order = await createPreparedOrder();
    await setAvail('driver', { status: 'unavailable' }).expect(200);
    const blocked = await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(409);
    expect(blocked.body.code).toBe('DRIVER_UNAVAILABLE');
    expect(await prisma.shipment.count({ where: { orderId: order.id } }))
      .toBe(0);

    // سائق غير معلن يُعيَّن عادياً (توافق قائم).
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver-2' }).expect(201);
    expect(assigned.body.data.assignmentStatus).toBe('pending');

    // مهمة قائمة لا تمسها إتاحة لاحقة.
    await setAvail('driver2', { status: 'unavailable' }).expect(200);
    const mine = await http().get('/driver/shipments')
      .set(as('driver2')).expect(200);
    expect(mine.body.data).toHaveLength(1);

    // انتهاء عدم الإتاحة يعيد متاحاً فعلياً.
    await prisma.driverAvailability.update({
      where: { driverUserId: 'user-demo-driver' },
      data: { unavailableUntil: new Date(Date.now() - 1000) },
    });
    const mineAvail = await http().get('/driver/availability')
      .set(as('driver')).expect(200);
    expect(mineAvail.body.data.availability.status).toBe('available');
  });

  it('concurrent availability writes serialize with one audit per change', async () => {
    const results = await Promise.all([
      setAvail('driver', { status: 'unavailable' }),
      setAvail('driver', { status: 'unavailable' }),
      setAvail('driver', { status: 'unavailable' }),
    ]);
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyApplied))
      .toHaveLength(1);
    expect(await prisma.driverAvailabilityAuditLog.count()).toBe(1);
    const row = await prisma.driverAvailability.findUniqueOrThrow({
      where: { driverUserId: 'user-demo-driver' },
    });
    expect(row.version).toBe(0);
  });

  it('mid-transaction failure rolls back availability change', async () => {
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b70_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b70 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b70_fail_trigger BEFORE INSERT
      ON driver_availability_audit_log
      FOR EACH ROW EXECUTE FUNCTION b70_fail()`);
    try {
      const failed = await setAvail('driver', { status: 'unavailable' });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.driverAvailability.count()).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b70_fail_trigger ON driver_availability_audit_log');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b70_fail()');
    }
    await setAvail('driver', { status: 'unavailable' }).expect(200);
    expect(await prisma.driverAvailability.count()).toBe(1);
  });
});
