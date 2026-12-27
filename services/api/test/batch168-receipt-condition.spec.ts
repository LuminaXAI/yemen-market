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
describe('Customer receipt condition (batch 168)', () => {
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
  const report = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/receipt-condition`)
      .set(as(role)).send(body as object);

  it('damaged creates one ops task, audits without note, notifies admin, seller sees category only', async () => {
    const { order, shipmentId } = await delivered();
    const note = 'الكيس ممزق من الطرف';
    const res = await report(order.id, 'customer', {
      condition: 'damaged', note,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, shipmentId, condition: 'damaged',
      note, alreadyRecorded: false,
    });
    expect(res.body.data.taskId).toBeTruthy();
    const view = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(view.body.data.receiptCondition).toBe('damaged');
    expect(view.body.data.receiptConditionNote).toBe(note);
    expect(view.body.data.status).toBe('delivered');
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.receiptCondition).toBe('damaged');
    expect(sellerView.body.data.receiptConditionNote).toBeNull();
    expect(sellerView.body.data.receiptConditionTaskId).toBeNull();
    expect(await prisma.opsTask.count({
      where: { entityId: order.id, category: 'operations' },
    })).toBe(1);
    expect(await prisma.orderAuditLog.count({
      where: {
        orderId: order.id, action: 'receipt_condition_reported',
      },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'receipt_condition_reported' },
    });
    expect(outbox.map((o) => o.recipientRole)).toEqual(['admin']);
    expect(JSON.stringify(outbox)).not.toContain(note);
    const again = await report(order.id, 'customer', {
      condition: 'damaged',
    }).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    expect(again.body.data.taskId).toBe(res.body.data.taskId);
    const different = await report(order.id, 'customer', {
      condition: 'intact',
    }).expect(409);
    expect(different.body.code)
      .toBe('RECEIPT_CONDITION_ALREADY_REPORTED');
    expect(await prisma.opsTask.count({
      where: { entityId: order.id },
    })).toBe(1);
  });

  it('locks before delivery, isolates owner, roles, strict body and limits', async () => {
    const { order } = await assigned();
    const locked = await report(order.id, 'customer', {
      condition: 'intact',
    }).expect(409);
    expect(locked.body.code).toBe('RECEIPT_CONDITION_NOT_ALLOWED');
    await report('missing-order', 'customer', {
      condition: 'intact',
    }).expect(404);
    await report(order.id, 'customer2', {
      condition: 'intact',
    }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await report(order.id, role, {
        condition: 'intact',
      }).expect(403);
    }
    await http()
      .post(`/customer/orders/${order.id}/receipt-condition`)
      .send({ condition: 'intact' }).expect(401);
    const badBodies: unknown[] = [
      {}, { condition: 'ok' }, { condition: 5 },
      { condition: 'intact', note: 5 },
      { condition: 'intact', note: 'x'.repeat(501) },
      { condition: 'intact', note: '<b>x</b>' },
      { condition: 'intact', note: 'https://example.com' },
      { condition: 'intact', note: 'اتصل 771234567' },
      { condition: 'intact', x: 1 }, 'x',
    ];
    for (const b of badBodies) {
      await report(order.id, 'customer', b).expect(400);
    }
    expect(await prisma.orderAuditLog.count({
      where: {
        orderId: order.id, action: 'receipt_condition_reported',
      },
    })).toBe(0);
  });

  it('concurrent identical damaged reports produce one task, audit and notification', async () => {
    const { order } = await delivered();
    const results = await Promise.all([1, 2, 3].map(() =>
      report(order.id, 'customer', { condition: 'missing_items' })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(new Set(results.map((r) => r.body.data.taskId)).size)
      .toBe(1);
    expect(await prisma.opsTask.count({
      where: { entityId: order.id },
    })).toBe(1);
    expect(await prisma.orderAuditLog.count({
      where: {
        orderId: order.id, action: 'receipt_condition_reported',
      },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'receipt_condition_reported' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back condition, task and outbox, then intact succeeds without task', async () => {
    const { order } = await delivered();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b168_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'receipt_condition_reported' THEN
          RAISE EXCEPTION 'b168 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b168_fail_trigger BEFORE INSERT
      ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b168_fail()`);
    try {
      const failed = await report(order.id, 'customer', {
        condition: 'wrong_items',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.receiptCondition).toBeNull();
      expect(await prisma.opsTask.count({
        where: { entityId: order.id },
      })).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'receipt_condition_reported' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b168_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b168_fail()');
    }
    const ok = await report(order.id, 'customer', {
      condition: 'intact',
    }).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(ok.body.data.taskId).toBeNull();
    expect(await prisma.opsTask.count({
      where: { entityId: order.id },
    })).toBe(0);
    expect(await prisma.orderAuditLog.count({
      where: {
        orderId: order.id, action: 'receipt_condition_reported',
      },
    })).toBe(1);
  });
});
