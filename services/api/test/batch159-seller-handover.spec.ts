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

/** الدفعة 159: تأكيد تسليم البائع طرود فرعيه للسائق. */
describe('Seller suborder handover (batch 159)', () => {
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
  const handover = (id: string, role: string, body: unknown) =>
    http().post(`/seller/suborders/${id}/handover`)
      .set(as(role)).send(body as object);

  it('hands over with parcel count, audits, notifies driver, resend no duplicate', async () => {
    const { sub, shipmentId } = await packedAssigned();
    const res = await handover(sub.id, 'seller', { parcelCount: 2 })
      .expect(200);
    expect(res.body.data).toMatchObject({
      suborderId: sub.id, handedOver: true,
      parcelCount: 2, alreadyHandedOver: false,
    });
    const view = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(view.body.data).toMatchObject({
      handedOver: true, handedOverParcelCount: 2,
    });
    expect(view.body.data.handedOverAt).toBeTruthy();
    const row = await prisma.sellerSuborder.findUniqueOrThrow({
      where: { id: sub.id },
    });
    expect(row.handedOverDriverUserId).toBe('user-demo-driver');
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_handed_over' },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'suborder_handed_over' },
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0].recipientRole).toBe('driver');
    // حالة الشحنة بلا تغيير: الاستلام يبقى بيد السائق.
    const shipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: shipmentId }, select: { status: true },
    });
    expect(shipment.status).toBe('assigned');
    const again = await handover(sub.id, 'seller', { parcelCount: 2 })
      .expect(200);
    expect(again.body.data.alreadyHandedOver).toBe(true);
    expect(again.body.data.handedOverAt)
      .toBe(res.body.data.handedOverAt);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_handed_over' },
    })).toBe(1);
    await handover(sub.id, 'seller', { parcelCount: 3 }).expect(409);
    // إعادة مطابقة بعد استلام الشحنة بلا أثر ثانٍ.
    await http().post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    const afterPickup = await handover(
      sub.id, 'seller', { parcelCount: 2 }).expect(200);
    expect(afterPickup.body.data.alreadyHandedOver).toBe(true);
  });

  it('isolates seller, rejects roles, strict body and lock', async () => {
    const { sub, shipmentId } = await packedAssigned(false);
    // قبل قبول السائق مقفل.
    const locked = await handover(sub.id, 'seller', { parcelCount: 1 })
      .expect(409);
    expect(locked.body.code).toBe('HANDOVER_NOT_ALLOWED');
    await http().post(`/driver/shipments/${shipmentId}/accept`)
      .set(as('driver')).expect(200);
    await handover('missing-suborder', 'seller', { parcelCount: 1 })
      .expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await handover(sub.id, role, { parcelCount: 1 }).expect(403);
    }
    await http().post(`/seller/suborders/${sub.id}/handover`)
      .send({ parcelCount: 1 }).expect(401);
    const badBodies: unknown[] = [
      {}, { parcelCount: 0 }, { parcelCount: 1001 },
      { parcelCount: 1.5 }, { parcelCount: '2' },
      { parcelCount: 1, x: 1 }, 'x',
    ];
    for (const b of badBodies) {
      await handover(sub.id, 'seller', b).expect(400);
    }
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_handed_over' },
    })).toBe(0);
    // بعد الاستلام بلا تسليم سابق مقفل.
    await http().post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    await handover(sub.id, 'seller', { parcelCount: 1 }).expect(409);
  });

  it('concurrent identical handovers produce one effect and one audit', async () => {
    const { sub } = await packedAssigned();
    const results = await Promise.all([1, 2, 3].map(() =>
      handover(sub.id, 'seller', { parcelCount: 2 })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyHandedOver))
      .toHaveLength(1);
    expect(new Set(results.map((r) => r.body.data.handedOverAt)).size)
      .toBe(1);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_handed_over' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'suborder_handed_over' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back handover and outbox, then succeeds', async () => {
    const { sub } = await packedAssigned();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b159_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'suborder_handed_over' THEN
          RAISE EXCEPTION 'b159 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b159_fail_trigger BEFORE INSERT ON invoice_audit_log
      FOR EACH ROW EXECUTE FUNCTION b159_fail()`);
    try {
      const failed = await handover(sub.id, 'seller', { parcelCount: 2 });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.sellerSuborder.findUniqueOrThrow({
        where: { id: sub.id },
      });
      expect(row.handedOverAt).toBeNull();
      expect(row.handedOverParcelCount).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'suborder_handed_over' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b159_fail_trigger ON invoice_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b159_fail()');
    }
    const ok = await handover(sub.id, 'seller', { parcelCount: 2 })
      .expect(200);
    expect(ok.body.data.alreadyHandedOver).toBe(false);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_handed_over' },
    })).toBe(1);
  });
});
