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

/** الدفعة 168: إعلان العميل حالة استلام طلبه. */
describe('Customer driver rating (batch 177)', () => {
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
  async function delivered() {
    const ctx = await assigned();
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http()
        .post(`/driver/shipments/${ctx.shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await http()
      .post(`/driver/shipments/${ctx.shipmentId}/cod-collection`)
      .set(as('driver'))
      .send({ outcome: 'full', amountYer: ctx.order.totalYer })
      .expect(201);
    const tracking = await http()
      .get(`/orders/${ctx.order.id}/tracking`)
      .set(as('customer')).expect(200);
    await http()
      .post(`/driver/shipments/${ctx.shipmentId}/deliver`)
      .set(as('driver'))
      .send({ otp: tracking.body.data.shipment.deliveryOtp })
      .expect(200);
    return ctx;
  }
  const rate = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/driver-rating`)
      .set(as(role)).send(body as object);
  const body = { rating: 5, tags: ['polite', 'punctual'] };

  it('rates after delivery, audits, notifies admin, tracking and admin view, driver and seller hidden', async () => {
    const { order, shipmentId } = await delivered();
    const res = await rate(order.id, 'customer', body).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, shipmentId, rating: 5,
      tags: ['punctual', 'polite'],
      driverRatingCount: 1, alreadyRecorded: false,
    });
    const tracking = await http()
      .get(`/orders/${order.id}/tracking`)
      .set(as('customer')).expect(200);
    expect(tracking.body.data.shipment.driverRating).toBe(5);
    expect(tracking.body.data.shipment.driverRatingTags)
      .toEqual(['punctual', 'polite']);
    const adminOrders = await http().get('/admin/orders')
      .set(as('admin')).expect(200);
    const adminOrder = adminOrders.body.data.find(
      (x: { id: string }) => x.id === order.id);
    expect(adminOrder.shipment.driverRating).toBe(5);
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.driverRating).toBeUndefined();
    expect(JSON.stringify(driverView.body.data))
      .not.toContain('punctual');
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(JSON.stringify(sellerView.body.data))
      .not.toContain('punctual');
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'driver_rated' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'driver_rated' },
    });
    expect(outbox.map((o) => o.recipientRole)).toEqual(['admin']);
    const again = await rate(order.id, 'customer', body).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    const updated = await rate(order.id, 'customer', {
      rating: 4, tags: ['careful'],
    }).expect(200);
    expect(updated.body.data).toMatchObject({
      rating: 4, driverRatingCount: 2, alreadyRecorded: false,
    });
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'driver_rated' },
    })).toBe(2);
  });

  it('locks before delivery, isolates owner, roles, strict body and limits', async () => {
    const { order } = await assigned();
    const locked = await rate(order.id, 'customer', body).expect(409);
    expect(locked.body.code).toBe('DRIVER_RATING_NOT_ALLOWED');
    await rate(order.id, 'customer2', body).expect(404);
    await rate('missing-order', 'customer', body).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await rate(order.id, role, body).expect(403);
    }
    await http().post(`/customer/orders/${order.id}/driver-rating`)
      .send(body).expect(401);
    const badBodies: unknown[] = [
      {}, { rating: 0 }, { rating: 6 }, { rating: 4.5 },
      { rating: '5' }, { rating: 5, tags: 'polite' },
      { rating: 5, tags: ['fast'] },
      { rating: 5, tags: ['polite', 'polite'] },
      { rating: 5, tags: ['punctual', 'polite', 'careful',
        'clear_communication', 'punctual'] },
      { ...body, note: 'x' }, 'x',
    ];
    for (const b of badBodies) {
      await rate(order.id, 'customer', b).expect(400);
    }
    expect(await prisma.shipmentAuditLog.count({
      where: { action: 'driver_rated' },
    })).toBe(0);
  });

  it('concurrent identical rating produces one effect and one audit', async () => {
    const { order, shipmentId } = await delivered();
    const results = await Promise.all([1, 2, 3].map(() =>
      rate(order.id, 'customer', body)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'driver_rated' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'driver_rated' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back rating and outbox, then succeeds', async () => {
    const { order, shipmentId } = await delivered();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b177_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'driver_rated' THEN
          RAISE EXCEPTION 'b177 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b177_fail_trigger BEFORE INSERT
      ON shipment_audit_log
      FOR EACH ROW EXECUTE FUNCTION b177_fail()`);
    try {
      const failed = await rate(order.id, 'customer', body);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.shipment.findUniqueOrThrow({
        where: { id: shipmentId },
      });
      expect(row.driverRating).toBeNull();
      expect(row.driverRatingCount).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'driver_rated' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b177_fail_trigger ON shipment_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b177_fail()');
    }
    const ok = await rate(order.id, 'customer', body).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'driver_rated' },
    })).toBe(1);
  });
});
