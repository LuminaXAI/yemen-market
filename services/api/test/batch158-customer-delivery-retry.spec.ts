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

/** الدفعة 158: تفضيل إعادة محاولة العميل بعد تعذر التسليم. */
describe('Customer delivery retry preference (batch 158)', () => {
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

  async function failedOrder() {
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
    const assigned = await http()
      .post(`/admin/orders/${order.body.data.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipmentId = assigned.body.data.id;
    await http().post(`/driver/shipments/${shipmentId}/accept`)
      .set(as('driver')).expect(200);
    for (const status of ['picked_up', 'on_the_way']) {
      await http().post(`/driver/shipments/${shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    return { order: order.body.data, shipmentId };
  }
  async function failDelivery(shipmentId: string) {
    await http().post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver'))
      .send({ status: 'delivery_failed', reason: 'العميل لا يرد' })
      .expect(200);
  }
  const retry = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/delivery-retry-preference`)
      .set(as(role)).send(body as object);

  it('records preference, audits, notifies admin and driver, resend no duplicate', async () => {
    const { order, shipmentId } = await failedOrder();
    await failDelivery(shipmentId);
    const body = {
      preference: 'tomorrow', note: 'بعد الظهر أفضل',
    };
    const res = await retry(order.id, 'customer', body).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, preference: 'tomorrow',
      note: 'بعد الظهر أفضل', alreadyRecorded: false,
    });
    const view = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(view.body.data).toMatchObject({
      deliveryRetryPreference: 'tomorrow',
      deliveryRetryNote: 'بعد الظهر أفضل',
      status: 'out_for_delivery',
    });
    // البائع لا يرى التفضيل ولا الملاحظة.
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.deliveryRetryPreference).toBeNull();
    expect(sellerView.body.data.deliveryRetryNote).toBeNull();
    // السائق صاحب المهمة يرى التفضيل والملاحظة عند الكشف.
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.deliveryRetryPreference)
      .toBe('tomorrow');
    expect(driverView.body.data.deliveryRetryNote)
      .toBe('بعد الظهر أفضل');
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_retry_requested' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'delivery_retry_requested' },
    });
    expect(outbox.some((o) => o.recipientRole === 'admin')).toBe(true);
    expect(outbox.some((o) => o.recipientRole === 'driver')).toBe(true);
    expect(JSON.stringify(outbox.map((o) => o.payload)))
      .not.toContain('بعد الظهر أفضل');
    // حالة الشحنة والرسم بلا تغيير.
    const shipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: shipmentId }, select: { status: true },
    });
    expect(shipment.status).toBe('delivery_failed');
    // إعادة مطابقة بلا تدقيق أو إشعار ثانٍ.
    const again = await retry(order.id, 'customer', body).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    expect(again.body.data.deliveryRetryUpdatedAt)
      .toBe(res.body.data.deliveryRetryUpdatedAt);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_retry_requested' },
    })).toBe(1);
    // تغيير التفضيل مسموح ما دامت الشحنة متعذرة.
    const changed = await retry(order.id, 'customer', {
      preference: 'contact_me_first',
    }).expect(200);
    expect(changed.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_retry_requested' },
    })).toBe(2);
  });

  it('isolates customer, rejects roles, strict body and lock', async () => {
    const { order, shipmentId } = await failedOrder();
    // قبل تعذر التسليم مقفل.
    const locked = await retry(order.id, 'customer', {
      preference: 'tomorrow',
    }).expect(409);
    expect(locked.body.code).toBe('DELIVERY_RETRY_NOT_ALLOWED');
    await failDelivery(shipmentId);
    await retry('missing-order', 'customer', {
      preference: 'tomorrow',
    }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await retry(order.id, role, {
        preference: 'tomorrow',
      }).expect(403);
    }
    await http()
      .post(`/customer/orders/${order.id}/delivery-retry-preference`)
      .send({ preference: 'tomorrow' }).expect(401);
    const badBodies: unknown[] = [
      {}, { preference: 'next_week' }, { preference: 1 },
      { preference: 'tomorrow', x: 1 },
      { preference: 'tomorrow', note: 'x'.repeat(501) },
      { preference: 'tomorrow', note: '<b>غداً</b>' },
      { preference: 'tomorrow', note: 'اتصل 771234567' },
      { preference: 'tomorrow', note: 'https://example.com' },
      { preference: 'tomorrow', note: 5 },
      'tomorrow',
    ];
    for (const b of badBodies) {
      await retry(order.id, 'customer', b).expect(400);
    }
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_retry_requested' },
    })).toBe(0);
    // بعد عودة الشحنة للطريق مقفل لتفضيل جديد.
    await http().post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'on_the_way' }).expect(200);
    await retry(order.id, 'customer', {
      preference: 'as_soon_as_possible',
    }).expect(409);
  });

  it('concurrent identical preferences produce one effect and one audit', async () => {
    const { order, shipmentId } = await failedOrder();
    await failDelivery(shipmentId);
    const body = { preference: 'as_soon_as_possible' };
    const results = await Promise.all([1, 2, 3].map(() =>
      retry(order.id, 'customer', body)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(new Set(
      results.map((r) => r.body.data.deliveryRetryUpdatedAt),
    ).size).toBe(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_retry_requested' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back preference and outbox, then succeeds', async () => {
    const { order, shipmentId } = await failedOrder();
    await failDelivery(shipmentId);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b158_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'delivery_retry_requested' THEN
          RAISE EXCEPTION 'b158 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b158_fail_trigger BEFORE INSERT ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b158_fail()`);
    try {
      const failed = await retry(order.id, 'customer', {
        preference: 'tomorrow',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.deliveryRetryPreference).toBeNull();
      expect(row.deliveryRetryUpdatedAt).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'delivery_retry_requested' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b158_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b158_fail()');
    }
    const ok = await retry(order.id, 'customer', {
      preference: 'tomorrow',
    }).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_retry_requested' },
    })).toBe(1);
  });
});
