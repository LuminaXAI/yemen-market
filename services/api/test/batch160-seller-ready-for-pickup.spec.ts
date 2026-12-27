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

/** الدفعة 160: إشارة جاهزية البائع للاستلام. */
describe('Seller ready for pickup (batch 160)', () => {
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

  const ready = (id: string, role: string, body: unknown) =>
    http().post(`/seller/suborders/${id}/ready-for-pickup`)
      .set(as(role)).send(body as object);

  it('signals ready, audits, notifies admin and driver, resend no duplicate', async () => {
    const { sub, shipmentId } = await packedAssigned();
    const res = await ready(sub.id, 'seller', {}).expect(200);
    expect(res.body.data).toMatchObject({
      suborderId: sub.id, readyForPickup: true, alreadyReady: false,
    });
    const view = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(view.body.data.readyForPickup).toBe(true);
    expect(view.body.data.readyForPickupAt).toBeTruthy();
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_ready_for_pickup' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'suborder_ready_for_pickup' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    const shipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: shipmentId }, select: { status: true },
    });
    expect(shipment.status).toBe('assigned');
    const again = await ready(sub.id, 'seller', {}).expect(200);
    expect(again.body.data.alreadyReady).toBe(true);
    expect(again.body.data.readyForPickupAt)
      .toBe(res.body.data.readyForPickupAt);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_ready_for_pickup' },
    })).toBe(1);
    // إعادة بعد تسليم الطرود بلا أثر ثانٍ.
    await http().post(`/seller/suborders/${sub.id}/handover`)
      .set(as('seller')).send({ parcelCount: 1 }).expect(200);
    const after = await ready(sub.id, 'seller', {}).expect(200);
    expect(after.body.data.alreadyReady).toBe(true);
  });

  it('isolates seller, rejects roles, strict body and lock', async () => {
    const { sub, shipmentId } = await packedAssigned();
    await ready('missing-suborder', 'seller', {}).expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await ready(sub.id, role, {}).expect(403);
    }
    await http().post(`/seller/suborders/${sub.id}/ready-for-pickup`)
      .send({}).expect(401);
    for (const b of [{ x: 1 }, { ready: true }, 'x', []]) {
      await ready(sub.id, 'seller', b).expect(400);
    }
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_ready_for_pickup' },
    })).toBe(0);
    // بعد تسليم الطرود بلا إشارة سابقة مقفل.
    await http().post(`/seller/suborders/${sub.id}/handover`)
      .set(as('seller')).send({ parcelCount: 1 }).expect(200);
    const locked = await ready(sub.id, 'seller', {}).expect(409);
    expect(locked.body.code).toBe('READY_NOT_ALLOWED');
    expect(shipmentId).toBeTruthy();
  });

  it('concurrent identical signals produce one effect and one audit', async () => {
    const { sub } = await packedAssigned();
    const results = await Promise.all([1, 2, 3].map(() =>
      ready(sub.id, 'seller', {})));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyReady))
      .toHaveLength(1);
    expect(new Set(results.map((r) => r.body.data.readyForPickupAt)).size)
      .toBe(1);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_ready_for_pickup' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back signal and outbox, then succeeds', async () => {
    const { sub } = await packedAssigned();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b160_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'suborder_ready_for_pickup' THEN
          RAISE EXCEPTION 'b160 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b160_fail_trigger BEFORE INSERT ON invoice_audit_log
      FOR EACH ROW EXECUTE FUNCTION b160_fail()`);
    try {
      const failed = await ready(sub.id, 'seller', {});
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.sellerSuborder.findUniqueOrThrow({
        where: { id: sub.id },
      });
      expect(row.readyForPickupAt).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'suborder_ready_for_pickup' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b160_fail_trigger ON invoice_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b160_fail()');
    }
    const ok = await ready(sub.id, 'seller', {}).expect(200);
    expect(ok.body.data.alreadyReady).toBe(false);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_ready_for_pickup' },
    })).toBe(1);
  });
});
