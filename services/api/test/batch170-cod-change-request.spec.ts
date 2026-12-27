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

/** دفعات 169-171. */
describe('Customer COD change request (batch 170)', () => {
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
    const subs = await http().get('/suborders')
      .set(as('seller')).expect(200);
    const sub = subs.body.data.find(
      (x: { orderId: string }) => x.orderId === order.body.data.id);
    expect(sub).toBeTruthy();
    const res = await http()
      .post(`/admin/orders/${order.body.data.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    await http()
      .post(`/driver/shipments/${res.body.data.id}/accept`)
      .set(as('driver')).expect(200);
    return {
      order: order.body.data, sub, shipmentId: res.body.data.id,
    };
  }

  const sendCod = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/cod-change-request`)
      .set(as(role)).send(body as object);

  it('records tendered cash and server change, audits without amounts, notifies admin and driver, seller masked', async () => {
    const { order, shipmentId } = await assigned();
    const due = order.totalYer as number;
    const tendered = due + 500;
    const res = await sendCod(order.id, 'customer', {
      tenderedYer: tendered,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, tenderedYer: tendered,
      amountDueYer: due, changeYer: 500,
      alreadyRecorded: false,
    });
    const view = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(view.body.data.codTenderedYer).toBe(tendered);
    expect(view.body.data.codChangeYer).toBe(500);
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.codTenderedYer).toBeNull();
    expect(sellerView.body.data.codChangeYer).toBeNull();
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.codTenderedYer).toBe(tendered);
    expect(driverView.body.data.codChangeYer).toBe(500);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'cod_change_requested' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'cod_change_requested' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    const again = await sendCod(order.id, 'customer', {
      tenderedYer: tendered,
    }).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    const exact = await sendCod(order.id, 'customer', {
      tenderedYer: due,
    }).expect(200);
    expect(exact.body.data).toMatchObject({
      changeYer: 0, alreadyRecorded: false,
    });
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'cod_change_requested' },
    })).toBe(2);
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.totalYer).toBe(due);
    expect(row.status).toBe('preparing');
  });

  it('locks cancelled, isolates owner, roles, strict body and limits', async () => {
    const { order } = await assigned();
    const due = order.totalYer as number;
    await sendCod('missing-order', 'customer', {
      tenderedYer: due,
    }).expect(404);
    await sendCod(order.id, 'customer2', {
      tenderedYer: due,
    }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await sendCod(order.id, role, {
        tenderedYer: due,
      }).expect(403);
    }
    await http()
      .post(`/customer/orders/${order.id}/cod-change-request`)
      .send({ tenderedYer: due }).expect(401);
    const badBodies: unknown[] = [
      {}, { tenderedYer: 0 }, { tenderedYer: -5 },
      { tenderedYer: due - 1 },
      { tenderedYer: due + 10_000_001 },
      { tenderedYer: 100_000_001 },
      { tenderedYer: due + 0.5 },
      { tenderedYer: String(due) },
      { tenderedYer: due, note: 'x' }, 'x',
    ];
    for (const b of badBodies) {
      await sendCod(order.id, 'customer', b).expect(400);
    }
    await http().post(`/orders/${order.id}/cancel`)
      .set(as('admin')).send({}).expect(200);
    const locked = await sendCod(order.id, 'customer', {
      tenderedYer: due,
    }).expect(409);
    expect(locked.body.code).toBe('COD_CHANGE_NOT_ALLOWED');
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'cod_change_requested' },
    })).toBe(0);
  });

  it('concurrent identical declarations produce one effect and one audit', async () => {
    const { order } = await assigned();
    const body = { tenderedYer: (order.totalYer as number) + 250 };
    const results = await Promise.all([1, 2, 3].map(() =>
      sendCod(order.id, 'customer', body)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'cod_change_requested' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'cod_change_requested' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back declaration and outbox, then succeeds', async () => {
    const { order } = await assigned();
    const tendered = (order.totalYer as number) + 100;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b170_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'cod_change_requested' THEN
          RAISE EXCEPTION 'b170 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b170_fail_trigger BEFORE INSERT
      ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b170_fail()`);
    try {
      const failed = await sendCod(order.id, 'customer', {
        tenderedYer: tendered,
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.codTenderedYer).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'cod_change_requested' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b170_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b170_fail()');
    }
    const ok = await sendCod(order.id, 'customer', {
      tenderedYer: tendered,
    }).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'cod_change_requested' },
    })).toBe(1);
  });
});
