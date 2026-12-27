import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004',
  driver: '770000005',
};

/** الدفعة 164: إشارة جاهزية العميل للقاء. */
describe('Customer ready signal (batch 164)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({
    Authorization: `Bearer ${tokens[role]}`,
  });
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
      adapter: new PrismaPg({
        connectionString: process.env.DIRECT_URL!,
      }),
    });
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  async function assigned() {
    const order = await http().post('/orders').set(as('customer'))
      .send({
        customerName: 'عميل تجريبي', phone: '771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير قرب الجامعة',
        items: [{
          productId: 'prod-basmati-rice',
          variantId: 'var-rice-5kg', quantity: 1,
        }],
        paymentMethod: 'cod',
      }).expect(201);
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.body.data.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    const res = await http()
      .post(`/admin/orders/${order.body.data.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    await http()
      .post(`/driver/shipments/${res.body.data.id}/accept`)
      .set(as('driver')).expect(200);
    return { order: order.body.data, shipmentId: res.body.data.id };
  }
  async function onTheWay() {
    const ctx = await assigned();
    for (const status of ['picked_up', 'on_the_way']) {
      await http()
        .post(`/driver/shipments/${ctx.shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    return ctx;
  }
  const ready = (id: string, role: string, body: unknown = {}) =>
    http().post(`/customer/orders/${id}/customer-ready`)
      .set(as(role)).send(body as object);

  it('signals ready, audits, notifies driver and admin, seller hidden, replay no effect', async () => {
    const { order, shipmentId } = await onTheWay();
    const res = await ready(order.id, 'customer').expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, shipmentId,
      customerReady: true, alreadyReady: false,
    });
    const view = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(view.body.data.customerReady).toBe(true);
    expect(view.body.data.customerReadyAt).toBeTruthy();
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.customerReady).toBe(false);
    expect(sellerView.body.data.customerReadyAt).toBeNull();
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.customerReadyAt).toBeTruthy();
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'customer_ready_signaled' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'customer_ready_signaled' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    const again = await ready(order.id, 'customer').expect(200);
    expect(again.body.data.alreadyReady).toBe(true);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'customer_ready_signaled' },
    })).toBe(1);
  });

  it('locks before dispatch, isolates owner, roles, strict empty body', async () => {
    const { order, shipmentId } = await assigned();
    const locked = await ready(order.id, 'customer').expect(409);
    expect(locked.body.code).toBe('CUSTOMER_READY_NOT_ALLOWED');
    for (const status of ['picked_up', 'on_the_way']) {
      await http()
        .post(`/driver/shipments/${shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await ready('missing-order', 'customer').expect(404);
    await ready(order.id, 'customer2').expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await ready(order.id, role).expect(403);
    }
    await http()
      .post(`/customer/orders/${order.id}/customer-ready`)
      .send({}).expect(401);
    for (const b of [{ x: 1 }, { note: 'x' }, 'x', []]) {
      await ready(order.id, 'customer', b).expect(400);
    }
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'customer_ready_signaled' },
    })).toBe(0);
  });

  it('concurrent identical signals produce one effect and one audit', async () => {
    const { order } = await onTheWay();
    const results = await Promise.all([1, 2, 3].map(() =>
      ready(order.id, 'customer')));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyReady))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'customer_ready_signaled' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'customer_ready_signaled' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back signal and outbox, then succeeds', async () => {
    const { order } = await onTheWay();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b164_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'customer_ready_signaled' THEN
          RAISE EXCEPTION 'b164 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b164_fail_trigger BEFORE INSERT
      ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b164_fail()`);
    try {
      const failed = await ready(order.id, 'customer');
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.customerReadyAt).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'customer_ready_signaled' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b164_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b164_fail()');
    }
    const ok = await ready(order.id, 'customer').expect(200);
    expect(ok.body.data.alreadyReady).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'customer_ready_signaled' },
    })).toBe(1);
  });
});
