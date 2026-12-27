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

/** الدفعة 161: تأكيد استلام السائق الطرود بعددها. */
describe('Driver parcel receipt (batch 161)', () => {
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

  const receipt = (id: string, role: string, body: unknown) =>
    http().post(`/driver/shipments/${id}/parcel-receipt`)
      .set(as(role)).send(body as object);
  async function handedOver(count = 2) {
    const ctx = await packedAssigned();
    await http().post(`/seller/suborders/${ctx.sub.id}/handover`)
      .set(as('seller')).send({ parcelCount: count }).expect(200);
    return ctx;
  }

  it('confirms matching count, audits, notifies admin, resend no duplicate', async () => {
    const { shipmentId } = await handedOver(2);
    const res = await receipt(shipmentId, 'driver', { parcelCount: 2 })
      .expect(200);
    expect(res.body.data).toMatchObject({
      shipmentId, parcelReceived: true, parcelCount: 2,
      expectedParcelCount: 2, mismatch: false,
      alreadyReceived: false,
    });
    const view = await http().get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(view.body.data).toMatchObject({
      parcelReceived: true, parcelReceivedCount: 2,
      parcelExpectedCount: 2, parcelMismatch: false,
    });
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'parcel_receipt_confirmed' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'parcel_receipt_confirmed' },
    })).toBe(1);
    expect(await prisma.opsTask.count()).toBe(0);
    const shipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: shipmentId }, select: { status: true },
    });
    expect(shipment.status).toBe('assigned');
    const again = await receipt(shipmentId, 'driver', { parcelCount: 2 })
      .expect(200);
    expect(again.body.data.alreadyReceived).toBe(true);
    await receipt(shipmentId, 'driver', { parcelCount: 3 }).expect(409);
    await http().post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    const after = await receipt(shipmentId, 'driver', { parcelCount: 2 })
      .expect(200);
    expect(after.body.data.alreadyReceived).toBe(true);
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'parcel_receipt_confirmed' },
    })).toBe(1);
  });

  it('mismatch creates ops task; isolation, roles, strict body, not-ready lock', async () => {
    const { shipmentId } = await packedAssigned();
    // قبل تسليم البائع الطرود: غير جاهز.
    const notReady = await receipt(
      shipmentId, 'driver', { parcelCount: 1 }).expect(409);
    expect(notReady.body.code).toBe('PARCEL_RECEIPT_NOT_READY');
    const subs = await http().get('/suborders')
      .set(as('seller')).expect(200);
    const sub = subs.body.data[0];
    await http().post(`/seller/suborders/${sub.id}/handover`)
      .set(as('seller')).send({ parcelCount: 2 }).expect(200);
    await receipt('missing-shipment', 'driver', { parcelCount: 2 })
      .expect(404);
    for (const role of ['customer', 'admin', 'seller']) {
      await receipt(shipmentId, role, { parcelCount: 2 }).expect(403);
    }
    await http().post(`/driver/shipments/${shipmentId}/parcel-receipt`)
      .send({ parcelCount: 2 }).expect(401);
    for (const b of [{}, { parcelCount: 0 }, { parcelCount: 10001 },
      { parcelCount: 1.5 }, { parcelCount: '2' },
      { parcelCount: 2, x: 1 }, 'x']) {
      await receipt(shipmentId, 'driver', b).expect(400);
    }
    const res = await receipt(shipmentId, 'driver', { parcelCount: 1 })
      .expect(200);
    expect(res.body.data.mismatch).toBe(true);
    expect(res.body.data.taskId).toBeTruthy();
    const task = await prisma.opsTask.findUniqueOrThrow({
      where: { id: res.body.data.taskId },
    });
    expect(task).toMatchObject({
      category: 'delivery', priority: 'high', status: 'open',
    });
    expect(await prisma.opsTaskAuditLog.count({
      where: { taskId: task.id, action: 'task_created' },
    })).toBe(1);
    const shipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: shipmentId }, select: { status: true },
    });
    expect(shipment.status).toBe('assigned');
  });

  it('concurrent identical receipts produce one effect and one audit', async () => {
    const { shipmentId } = await handedOver(2);
    const results = await Promise.all([1, 2, 3].map(() =>
      receipt(shipmentId, 'driver', { parcelCount: 2 })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyReceived))
      .toHaveLength(1);
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'parcel_receipt_confirmed' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'parcel_receipt_confirmed' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back receipt, task and outbox, then succeeds', async () => {
    const { shipmentId } = await handedOver(2);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b161_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'parcel_receipt_confirmed' THEN
          RAISE EXCEPTION 'b161 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b161_fail_trigger BEFORE INSERT ON shipment_audit_log
      FOR EACH ROW EXECUTE FUNCTION b161_fail()`);
    try {
      // عدد مختلف: المهمة أيضاً يجب أن تتراجع كاملة.
      const failed = await receipt(
        shipmentId, 'driver', { parcelCount: 1 });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.shipment.findUniqueOrThrow({
        where: { id: shipmentId },
      });
      expect(row.parcelReceivedAt).toBeNull();
      expect(await prisma.opsTask.count()).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'parcel_receipt_confirmed' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b161_fail_trigger ON shipment_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b161_fail()');
    }
    const ok = await receipt(shipmentId, 'driver', { parcelCount: 1 })
      .expect(200);
    expect(ok.body.data.mismatch).toBe(true);
    expect(await prisma.opsTask.count()).toBe(1);
  });
});
