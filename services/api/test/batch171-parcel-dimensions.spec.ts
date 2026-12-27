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
describe('Seller parcel dimensions (batch 171)', () => {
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

  const sendDims = (id: string, role: string, body: unknown) =>
    http().post(`/seller/suborders/${id}/parcel-dimensions`)
      .set(as(role)).send(body as object);
  async function packed() {
    const ctx = await assigned();
    await http().post(`/seller/suborders/${ctx.sub.id}/pack`)
      .set(as('seller'))
      .send({ items: ctx.sub.items.map(
        (i: { id: string; quantity: number }) => ({
          orderItemId: i.id, packedQuantity: i.quantity,
        })) }).expect(200);
    return ctx;
  }
  const dims = {
    weightGrams: 5200, lengthCm: 40, widthCm: 30, heightCm: 20,
  };

  it('records weight and dimensions, audits, notifies admin and driver, customer masked', async () => {
    const { order, sub, shipmentId } = await packed();
    const res = await sendDims(sub.id, 'seller', dims).expect(200);
    expect(res.body.data).toMatchObject({
      suborderId: sub.id, ...dims, alreadyRecorded: false,
    });
    const subView = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(subView.body.data.parcelWeightGrams).toBe(5200);
    expect(subView.body.data.parcelLengthCm).toBe(40);
    const custSub = await http().get(`/suborders/${sub.id}`)
      .set(as('customer')).expect(200);
    expect(custSub.body.data.parcelWeightGrams).toBeNull();
    const orderView = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(orderView.body.data.parcelDimensions).toEqual([]);
    const adminView = await http().get(`/orders/${order.id}`)
      .set(as('admin')).expect(200);
    expect(adminView.body.data.parcelDimensions).toHaveLength(1);
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.parcelDimensions).toHaveLength(1);
    expect(driverView.body.data.parcelDimensions[0])
      .toMatchObject(dims);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_parcel_dimensions',
      },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'suborder_parcel_dimensions' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    const again = await sendDims(sub.id, 'seller', dims).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    const changed = await sendDims(sub.id, 'seller', {
      ...dims, weightGrams: 5300,
    }).expect(200);
    expect(changed.body.data).toMatchObject({
      weightGrams: 5300, alreadyRecorded: false,
    });
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_parcel_dimensions',
      },
    })).toBe(2);
  });

  it('locks before packing and after pickup, isolates owner, roles, strict body and limits', async () => {
    const { sub, shipmentId } = await assigned();
    const early = await sendDims(sub.id, 'seller', dims).expect(409);
    expect(early.body.code).toBe('PARCEL_DIMENSIONS_LOCKED');
    await http().post(`/seller/suborders/${sub.id}/pack`)
      .set(as('seller'))
      .send({ items: sub.items.map(
        (i: { id: string; quantity: number }) => ({
          orderItemId: i.id, packedQuantity: i.quantity,
        })) }).expect(200);
    await sendDims('missing-sub', 'seller', dims).expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await sendDims(sub.id, role, dims).expect(403);
    }
    await http()
      .post(`/seller/suborders/${sub.id}/parcel-dimensions`)
      .send(dims).expect(401);
    const badBodies: unknown[] = [
      {}, { ...dims, weightGrams: 0 },
      { ...dims, weightGrams: 200_001 },
      { ...dims, lengthCm: 0 }, { ...dims, widthCm: 301 },
      { ...dims, heightCm: 1.5 },
      { ...dims, weightGrams: '5200' },
      { weightGrams: 5200, lengthCm: 40, widthCm: 30 },
      { ...dims, note: 'x' }, 'x',
    ];
    for (const b of badBodies) {
      await sendDims(sub.id, 'seller', b).expect(400);
    }
    await http()
      .post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    const locked = await sendDims(sub.id, 'seller', dims).expect(409);
    expect(locked.body.code).toBe('PARCEL_DIMENSIONS_LOCKED');
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_parcel_dimensions',
      },
    })).toBe(0);
  });

  it('concurrent identical dimensions produce one effect and one audit', async () => {
    const { sub } = await packed();
    const results = await Promise.all([1, 2, 3].map(() =>
      sendDims(sub.id, 'seller', dims)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_parcel_dimensions',
      },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'suborder_parcel_dimensions' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back dimensions and outbox, then succeeds', async () => {
    const { sub } = await packed();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b171_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'suborder_parcel_dimensions' THEN
          RAISE EXCEPTION 'b171 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b171_fail_trigger BEFORE INSERT
      ON invoice_audit_log
      FOR EACH ROW EXECUTE FUNCTION b171_fail()`);
    try {
      const failed = await sendDims(sub.id, 'seller', dims);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.sellerSuborder.findUniqueOrThrow({
        where: { id: sub.id },
      });
      expect(row.parcelWeightGrams).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'suborder_parcel_dimensions' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b171_fail_trigger ON invoice_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b171_fail()');
    }
    const ok = await sendDims(sub.id, 'seller', dims).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_parcel_dimensions',
      },
    })).toBe(1);
  });
});
