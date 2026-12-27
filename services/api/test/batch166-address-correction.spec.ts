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

/** الدفعة 166: تصحيح العميل عنوان التوصيل قبل الاستلام. */
describe('Customer address correction (batch 166)', () => {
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

  async function makeOrder() {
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
    return order.body.data;
  }
  async function assigned() {
    const order = await makeOrder();
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    const res = await http()
      .post(`/admin/orders/${order.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    await http()
      .post(`/driver/shipments/${res.body.data.id}/accept`)
      .set(as('driver')).expect(200);
    return { order, shipmentId: res.body.data.id };
  }
  const correct = (id: string, role: string, body: unknown) =>
    http().post(`/customer/orders/${id}/address-correction`)
      .set(as(role)).send(body as object);

  it('corrects within district, audits without text, notifies admin and driver, seller counter hidden', async () => {
    const { order, shipmentId } = await assigned();
    const feeBefore = order.deliveryFeeYer;
    const address = 'حي الجامعة، شارع الستين، عمارة النور';
    const landmark = 'قرب بوابة الجامعة';
    const res = await correct(order.id, 'customer', {
      address, landmark,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      orderId: order.id, address, landmark,
      addressCorrectionCount: 1, alreadyApplied: false,
    });
    const view = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(view.body.data.address).toBe(address);
    expect(view.body.data.addressCorrectionCount).toBe(1);
    expect(view.body.data.deliveryFeeYer).toBe(feeBefore);
    expect(view.body.data.districtCode).toBe('al-tahrir');
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(as('seller')).expect(200);
    expect(sellerView.body.data.addressCorrectionCount).toBe(0);
    expect(sellerView.body.data.addressCorrectionUpdatedAt).toBeNull();
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.address).toBe(address);
    expect(driverView.body.data.addressCorrectionUpdatedAt)
      .toBeTruthy();
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'address_corrected' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'address_corrected' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    expect(JSON.stringify(outbox)).not.toContain(address);
    expect(JSON.stringify(outbox)).not.toContain(landmark);
    const again = await correct(order.id, 'customer', {
      address, landmark,
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(again.body.data.addressCorrectionCount).toBe(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'address_corrected' },
    })).toBe(1);
  });

  it('locks after pickup, isolates owner, roles, strict body and limits', async () => {
    const { order, shipmentId } = await assigned();
    await correct('missing-order', 'customer', {
      address: 'عنوان صحيح هنا',
    }).expect(404);
    await correct(order.id, 'customer2', {
      address: 'عنوان صحيح هنا',
    }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await correct(order.id, role, {
        address: 'عنوان صحيح هنا',
      }).expect(403);
    }
    await http()
      .post(`/customer/orders/${order.id}/address-correction`)
      .send({ address: 'عنوان صحيح هنا' }).expect(401);
    const badBodies: unknown[] = [
      {}, { address: 'ab' }, { address: 5 },
      { address: 'x'.repeat(501) },
      { address: '<b>عنوان</b> هنا' },
      { address: 'عنوان https://example.com هنا' },
      { address: 'اتصل 771234567 هنا' },
      { address: 'عنوان صحيح هنا', landmark: 'x'.repeat(201) },
      { address: 'عنوان صحيح هنا', districtCode: 'other' },
      { address: 'عنوان صحيح هنا', x: 1 }, 'x',
    ];
    for (const b of badBodies) {
      await correct(order.id, 'customer', b).expect(400);
    }
    await http()
      .post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    const locked = await correct(order.id, 'customer', {
      address: 'عنوان جديد بعد الاستلام',
    }).expect(409);
    expect(locked.body.code).toBe('ADDRESS_CORRECTION_LOCKED');
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'address_corrected' },
    })).toBe(0);
  });

  it('concurrent identical corrections produce one effect and one audit', async () => {
    const { order } = await assigned();
    const body = { address: 'شارع الستين قرب السوق', landmark: 'قرب السوق' };
    const results = await Promise.all([1, 2, 3].map(() =>
      correct(order.id, 'customer', body)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyApplied))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'address_corrected' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'address_corrected' },
    })).toBe(2);
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.addressCorrectionCount).toBe(1);
  });

  it('audit trigger failure rolls back correction and outbox, then succeeds', async () => {
    const { order } = await assigned();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b166_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'address_corrected' THEN
          RAISE EXCEPTION 'b166 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b166_fail_trigger BEFORE INSERT
      ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b166_fail()`);
    try {
      const failed = await correct(order.id, 'customer', {
        address: 'عنوان لن يحفظ الآن',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.address).toBe('شارع التحرير قرب الجامعة');
      expect(row.addressCorrectionCount).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'address_corrected' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b166_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b166_fail()');
    }
    const ok = await correct(order.id, 'customer', {
      address: 'عنوان لن يحفظ الآن',
    }).expect(200);
    expect(ok.body.data.alreadyApplied).toBe(false);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'address_corrected' },
    })).toBe(1);
  });
});
