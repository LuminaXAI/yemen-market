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

/** دفعات 172-174. */
describe('Driver arrival ETA (batch 172)', () => {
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
  const eta = (id: string, role: string, body: unknown) =>
    http().post(`/driver/shipments/${id}/arrival-eta`)
      .set(as(role)).send(body as object);

  it('announces ETA, audits, notifies customer and admin, tracking and driver views, seller masked', async () => {
    const { order, shipmentId } = await onTheWay();
    const res = await eta(shipmentId, 'driver', { minutes: 15 })
      .expect(200);
    expect(res.body.data).toMatchObject({
      shipmentId, orderId: order.id, minutes: 15,
      arrivalEtaCount: 1, alreadyRecorded: false,
    });
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.arrivalEtaMinutes).toBe(15);
    expect(driverView.body.data.arrivalEtaCount).toBe(1);
    const tracking = await http()
      .get(`/orders/${order.id}/tracking`)
      .set(as('customer')).expect(200);
    expect(tracking.body.data.shipment.arrivalEtaMinutes).toBe(15);
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(JSON.stringify(sellerView.body.data))
      .not.toContain('arrivalEta');
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'arrival_eta_announced' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'arrival_eta_announced' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'customer']);
    const again = await eta(shipmentId, 'driver', { minutes: 15 })
      .expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    const changed = await eta(shipmentId, 'driver', { minutes: 10 })
      .expect(200);
    expect(changed.body.data).toMatchObject({
      minutes: 10, arrivalEtaCount: 2, alreadyRecorded: false,
    });
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'arrival_eta_announced' },
    })).toBe(2);
  });

  it('locks before on_the_way and after arrival, isolates owner, roles, strict body and limits', async () => {
    const { shipmentId } = await assigned();
    const early = await eta(shipmentId, 'driver', { minutes: 15 })
      .expect(409);
    expect(early.body.code).toBe('ARRIVAL_ETA_NOT_ALLOWED');
    for (const status of ['picked_up', 'on_the_way']) {
      await http()
        .post(`/driver/shipments/${shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await eta('missing-shipment', 'driver', { minutes: 15 })
      .expect(404);
    for (const role of ['customer', 'seller', 'admin']) {
      await eta(shipmentId, role, { minutes: 15 }).expect(403);
    }
    await http().post(`/driver/shipments/${shipmentId}/arrival-eta`)
      .send({ minutes: 15 }).expect(401);
    const badBodies: unknown[] = [
      {}, { minutes: 0 }, { minutes: 7 }, { minutes: 61 },
      { minutes: 15.5 }, { minutes: '15' },
      { minutes: 15, note: 'x' }, 'x',
    ];
    for (const b of badBodies) {
      await eta(shipmentId, 'driver', b).expect(400);
    }
    await http()
      .post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'arrived' }).expect(200);
    const locked = await eta(shipmentId, 'driver', { minutes: 5 })
      .expect(409);
    expect(locked.body.code).toBe('ARRIVAL_ETA_NOT_ALLOWED');
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'arrival_eta_announced' },
    })).toBe(0);
  });

  it('concurrent identical ETA produces one effect and one audit', async () => {
    const { shipmentId } = await onTheWay();
    const results = await Promise.all([1, 2, 3].map(() =>
      eta(shipmentId, 'driver', { minutes: 30 })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'arrival_eta_announced' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'arrival_eta_announced' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back ETA and outbox, then succeeds', async () => {
    const { shipmentId } = await onTheWay();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b172_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'arrival_eta_announced' THEN
          RAISE EXCEPTION 'b172 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b172_fail_trigger BEFORE INSERT
      ON shipment_audit_log
      FOR EACH ROW EXECUTE FUNCTION b172_fail()`);
    try {
      const failed = await eta(shipmentId, 'driver', { minutes: 15 });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.shipment.findUniqueOrThrow({
        where: { id: shipmentId },
      });
      expect(row.arrivalEtaMinutes).toBeNull();
      expect(row.arrivalEtaCount).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'arrival_eta_announced' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b172_fail_trigger ON shipment_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b172_fail()');
    }
    const ok = await eta(shipmentId, 'driver', { minutes: 15 })
      .expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'arrival_eta_announced' },
    })).toBe(1);
  });
});
