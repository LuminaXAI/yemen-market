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

/** الدفعة 165: طلب العميل مهلة انتظار قصيرة. */
describe('Customer wait request (batch 165)', () => {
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
  const wait = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/wait-request`)
      .set(as(role)).send(body as object);

  it('records wait, audits without note, notifies driver and admin, seller hidden, change allowed', async () => {
    const { order, shipmentId } = await onTheWay();
    const note = 'أنا في الطريق إلى البوابة';
    const res = await wait(order.id, 'customer', {
      minutes: 10, note,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, shipmentId, minutes: 10,
      note, alreadyRecorded: false,
    });
    const view = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(view.body.data.waitRequestMinutes).toBe(10);
    expect(view.body.data.waitRequestNote).toBe(note);
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.waitRequestMinutes).toBeNull();
    expect(sellerView.body.data.waitRequestNote).toBeNull();
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.waitRequestMinutes).toBe(10);
    expect(driverView.body.data.waitRequestNote).toBe(note);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'wait_requested' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'wait_requested' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    expect(JSON.stringify(outbox)).not.toContain(note);
    const again = await wait(order.id, 'customer', {
      minutes: 10, note,
    }).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'wait_requested' },
    })).toBe(1);
    const changed = await wait(order.id, 'customer', {
      minutes: 5,
    }).expect(200);
    expect(changed.body.data).toMatchObject({
      minutes: 5, note: null, alreadyRecorded: false,
    });
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'wait_requested' },
    })).toBe(2);
  });

  it('locks before dispatch, isolates owner, roles, strict body and limits', async () => {
    const { order, shipmentId } = await assigned();
    const locked = await wait(order.id, 'customer', {
      minutes: 5,
    }).expect(409);
    expect(locked.body.code).toBe('WAIT_REQUEST_NOT_ALLOWED');
    for (const status of ['picked_up', 'on_the_way']) {
      await http()
        .post(`/driver/shipments/${shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await wait('missing-order', 'customer', { minutes: 5 })
      .expect(404);
    await wait(order.id, 'customer2', { minutes: 5 }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await wait(order.id, role, { minutes: 5 }).expect(403);
    }
    await http()
      .post(`/customer/orders/${order.id}/wait-request`)
      .send({ minutes: 5 }).expect(401);
    const badBodies: unknown[] = [
      {}, { minutes: 7 }, { minutes: '5' }, { minutes: 0 },
      { minutes: 5, note: 5 },
      { minutes: 5, note: 'x'.repeat(301) },
      { minutes: 5, note: '<b>x</b>' },
      { minutes: 5, note: 'https://example.com' },
      { minutes: 5, note: 'اتصل 771234567' },
      { minutes: 5, x: 1 }, 'x',
    ];
    for (const b of badBodies) {
      await wait(order.id, 'customer', b).expect(400);
    }
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'wait_requested' },
    })).toBe(0);
  });

  it('concurrent identical waits produce one effect and one audit', async () => {
    const { order } = await onTheWay();
    const results = await Promise.all([1, 2, 3].map(() =>
      wait(order.id, 'customer', { minutes: 15 })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'wait_requested' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'wait_requested' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back wait and outbox, then succeeds', async () => {
    const { order } = await onTheWay();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b165_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'wait_requested' THEN
          RAISE EXCEPTION 'b165 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b165_fail_trigger BEFORE INSERT
      ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b165_fail()`);
    try {
      const failed = await wait(order.id, 'customer', {
        minutes: 10,
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.waitRequestMinutes).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'wait_requested' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b165_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b165_fail()');
    }
    const ok = await wait(order.id, 'customer', {
      minutes: 10,
    }).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'wait_requested' },
    })).toBe(1);
  });
});
