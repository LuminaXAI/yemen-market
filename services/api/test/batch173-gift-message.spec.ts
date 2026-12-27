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
describe('Customer gift message (batch 173)', () => {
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


  async function created() {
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
  const gift = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/gift-message`)
      .set(as(role)).send(body as object);
  const body = { message: 'كل عام وأنت بخير', hidePrices: true };

  it('records gift, audits without text, notifies seller and admin, views and driver flag only', async () => {
    const { order, sub, shipmentId } = await created();
    const res = await gift(order.id, 'customer', body).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, ...body, alreadyRecorded: false,
    });
    const custView = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(custView.body.data.giftMessage).toBe(body.message);
    expect(custView.body.data.giftHidePrices).toBe(true);
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.giftMessage).toBe(body.message);
    const subView = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(subView.body.data.giftMessage).toBe(body.message);
    expect(subView.body.data.giftHidePrices).toBe(true);
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.giftHidePrices).toBe(true);
    expect(JSON.stringify(driverView.body.data))
      .not.toContain(body.message);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'gift_message_updated' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'gift_message_updated' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'seller']);
    expect(JSON.stringify(outbox)).not.toContain(body.message);
    const again = await gift(order.id, 'customer', body).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    const cleared = await gift(order.id, 'customer', {
      message: null, hidePrices: false,
    }).expect(200);
    expect(cleared.body.data).toMatchObject({
      message: null, hidePrices: false, alreadyRecorded: false,
    });
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'gift_message_updated' },
    })).toBe(2);
  });

  it('locks after packing, isolates owner, roles, strict body and limits', async () => {
    const { order, sub } = await created();
    await gift(order.id, 'customer2', body).expect(404);
    await gift('missing-order', 'customer', body).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await gift(order.id, role, body).expect(403);
    }
    await http().post(`/customer/orders/${order.id}/gift-message`)
      .send(body).expect(401);
    const badBodies: unknown[] = [
      {}, { message: 'x' }, { hidePrices: true },
      { message: '', hidePrices: false },
      { message: 'x'.repeat(301), hidePrices: false },
      { message: '<b>x</b>', hidePrices: false },
      { message: 'زر https://example.com', hidePrices: false },
      { message: 'اتصل 771234567', hidePrices: false },
      { message: 5, hidePrices: false },
      { message: 'x', hidePrices: 'yes' },
      { ...body, note: 'x' }, 'x',
    ];
    for (const b of badBodies) {
      await gift(order.id, 'customer', b).expect(400);
    }
    await http().post(`/seller/suborders/${sub.id}/pack`)
      .set(as('seller'))
      .send({ items: sub.items.map(
        (i: { id: string; quantity: number }) => ({
          orderItemId: i.id, packedQuantity: i.quantity,
        })) }).expect(200);
    const locked = await gift(order.id, 'customer', body).expect(409);
    expect(locked.body.code).toBe('GIFT_MESSAGE_LOCKED');
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'gift_message_updated' },
    })).toBe(0);
  });

  it('concurrent identical gift produces one effect and one audit', async () => {
    const { order } = await created();
    const results = await Promise.all([1, 2, 3].map(() =>
      gift(order.id, 'customer', body)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'gift_message_updated' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'gift_message_updated' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back gift and outbox, then succeeds', async () => {
    const { order } = await created();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b173_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'gift_message_updated' THEN
          RAISE EXCEPTION 'b173 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b173_fail_trigger BEFORE INSERT
      ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b173_fail()`);
    try {
      const failed = await gift(order.id, 'customer', body);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.giftMessage).toBeNull();
      expect(row.giftHidePrices).toBe(false);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'gift_message_updated' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b173_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b173_fail()');
    }
    const ok = await gift(order.id, 'customer', body).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'gift_message_updated' },
    })).toBe(1);
  });
});
