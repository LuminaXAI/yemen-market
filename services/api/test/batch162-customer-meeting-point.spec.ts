import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005',
};

/** الدفعة 162: نقطة لقاء العميل أثناء خروج الشحنة. */
describe('Customer meeting point (batch 162)', () => {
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

  async function packedAssigned(accept = true) {
    const order = await http().post('/orders').set(as('customer'))
      .send({
        customerName: 'عميل تجريبي', phone: '771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير قرب الجامعة',
        items: [{
          productId: 'prod-basmati-rice',
          variantId: 'var-rice-5kg', quantity: 2,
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
    await http().post(`/seller/suborders/${sub.id}/pack`)
      .set(as('seller'))
      .send({
        items: sub.items.map(
          (i: { id: string; quantity: number }) => ({
            orderItemId: i.id, packedQuantity: i.quantity,
          })),
      }).expect(200);
    const assigned = await http()
      .post(`/admin/orders/${order.body.data.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    if (accept) {
      await http()
        .post(`/driver/shipments/${assigned.body.data.id}/accept`)
        .set(as('driver')).expect(200);
    }
    return {
      order: order.body.data, sub, shipmentId: assigned.body.data.id,
    };
  }

  const meeting = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/meeting-point`)
      .set(as(role)).send(body as object);
  async function onTheWay() {
    const ctx = await packedAssigned();
    for (const status of ['picked_up', 'on_the_way']) {
      await http().post(`/driver/shipments/${ctx.shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    return ctx;
  }

  it('records meeting point, audits without text, notifies driver and admin, seller hidden', async () => {
    const { order, shipmentId } = await onTheWay();
    const note = 'عند بوابة العمارة الرئيسية';
    const res = await meeting(order.id, 'customer', { note }).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, note, alreadyRecorded: false,
    });
    const view = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(view.body.data.meetingPointNote).toBe(note);
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.meetingPointNote).toBeNull();
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.meetingPointNote).toBe(note);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'meeting_point_updated' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'meeting_point_updated' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    expect(JSON.stringify(outbox)).not.toContain(note);
    const again = await meeting(order.id, 'customer', { note })
      .expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'meeting_point_updated' },
    })).toBe(1);
    // تغيير ثم مسح ما دامت الشحنة في الطريق.
    await meeting(order.id, 'customer', { note: 'عند مدخل الحي' })
      .expect(200);
    const cleared = await meeting(order.id, 'customer', { note: null })
      .expect(200);
    expect(cleared.body.data.note).toBeNull();
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'meeting_point_updated' },
    })).toBe(3);
  });

  it('locks before dispatch, isolates owner, roles, strict body and limits', async () => {
    const { order, shipmentId } = await packedAssigned();
    // شحنة معيّنة مقبولة لم تخرج بعد: مقفل.
    const locked = await meeting(
      order.id, 'customer', { note: 'عند البوابة' }).expect(409);
    expect(locked.body.code).toBe('MEETING_POINT_NOT_ALLOWED');
    for (const status of ['picked_up', 'on_the_way']) {
      await http().post(`/driver/shipments/${shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await meeting('missing-order', 'customer', { note: 'x' })
      .expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await meeting(order.id, role, { note: 'عند البوابة' }).expect(403);
    }
    await http().post(`/customer/orders/${order.id}/meeting-point`)
      .send({ note: 'عند البوابة' }).expect(401);
    const badBodies: unknown[] = [
      {}, { note: 5 }, { note: 'x'.repeat(301) },
      { note: '<b>x</b>' }, { note: 'https://example.com' },
      { note: 'اتصل 771234567' }, { note: 'x', y: 1 }, 'x',
    ];
    for (const b of badBodies) {
      await meeting(order.id, 'customer', b).expect(400);
    }
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'meeting_point_updated' },
    })).toBe(0);
  });

  it('concurrent identical meeting points produce one effect and one audit', async () => {
    const { order } = await onTheWay();
    const results = await Promise.all([1, 2, 3].map(() =>
      meeting(order.id, 'customer', { note: 'عند بوابة العمارة' })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'meeting_point_updated' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'meeting_point_updated' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back meeting point and outbox, then succeeds', async () => {
    const { order } = await onTheWay();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b162_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'meeting_point_updated' THEN
          RAISE EXCEPTION 'b162 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b162_fail_trigger BEFORE INSERT ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b162_fail()`);
    try {
      const failed = await meeting(
        order.id, 'customer', { note: 'عند بوابة العمارة' });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.meetingPointNote).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'meeting_point_updated' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b162_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b162_fail()');
    }
    const ok = await meeting(
      order.id, 'customer', { note: 'عند بوابة العمارة' }).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'meeting_point_updated' },
    })).toBe(1);
  });
});
