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

/** الدفعة 156: تأكيد تعبئة البائع لفرعيه بكميات مطابقة. */
describe('Seller suborder packing (batch 156)', () => {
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

  async function orderAndSuborder(confirm = true) {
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
    if (confirm) {
      for (const status of ['confirmed', 'preparing']) {
        await http().patch(`/orders/${order.body.data.id}/status`)
          .set(as('admin')).send({ status }).expect(200);
      }
    }
    const subs = await http().get('/suborders')
      .set(as('seller')).expect(200);
    const sub = subs.body.data.find(
      (x: { orderId: string }) => x.orderId === order.body.data.id);
    expect(sub).toBeTruthy();
    return { order: order.body.data, sub };
  }
  const pack = (id: string, role: string, body: unknown) =>
    http().post(`/seller/suborders/${id}/pack`)
      .set(as(role)).send(body as object);
  const exactBody = (sub: { items: Array<{ id: string; quantity: number }> }) => ({
    items: sub.items.map((i) => ({
      orderItemId: i.id, packedQuantity: i.quantity,
    })),
  });

  it('packs exactly, view shows it, resend has no second audit', async () => {
    const { sub } = await orderAndSuborder();
    expect(sub.packed).toBe(false);
    const packed = await pack(sub.id, 'seller', exactBody(sub))
      .expect(200);
    expect(packed.body.data).toMatchObject({
      suborderId: sub.id, packed: true,
      packedItemCount: 1, packedUnitCount: 2,
      alreadyPacked: false,
    });
    expect(packed.body.data.packedAt).toBeTruthy();
    const view = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(view.body.data).toMatchObject({
      packed: true, packedItemCount: 1, packedUnitCount: 2,
    });
    const again = await pack(sub.id, 'seller', exactBody(sub))
      .expect(200);
    expect(again.body.data.alreadyPacked).toBe(true);
    expect(again.body.data.packedAt)
      .toBe(packed.body.data.packedAt);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_packed' },
    })).toBe(1);
    const row = await prisma.sellerSuborder.findUniqueOrThrow({
      where: { id: sub.id },
    });
    expect(row.packedByUserId).toBeTruthy();
    // كميات مختلفة بعد التعبئة 409 بلا أثر.
    await pack(sub.id, 'seller', {
      items: [{ orderItemId: sub.items[0].id, packedQuantity: 1 }],
    }).expect(409);
  });

  it('isolates seller, rejects roles, strict body, mismatch and lock', async () => {
    const { order, sub } = await orderAndSuborder(false);
    // قبل التأكيد مقفل.
    const locked = await pack(sub.id, 'seller', exactBody(sub))
      .expect(409);
    expect(locked.body.code).toBe('SUBORDER_PACKING_LOCKED');
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    await pack('missing-suborder', 'seller', exactBody(sub))
      .expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await pack(sub.id, role, exactBody(sub)).expect(403);
    }
    await http().post(`/seller/suborders/${sub.id}/pack`)
      .send(exactBody(sub)).expect(401);
    const itemId = sub.items[0].id;
    const badBodies: unknown[] = [
      {}, { items: [] }, { items: 'x' },
      { items: [{ orderItemId: itemId, packedQuantity: 2 }], x: 1 },
      { items: [{ orderItemId: itemId, packedQuantity: 2, x: 1 }] },
      { items: [{ orderItemId: itemId, packedQuantity: 1.5 }] },
      { items: [{ orderItemId: itemId, packedQuantity: -1 }] },
      {
        items: [
          { orderItemId: itemId, packedQuantity: 2 },
          { orderItemId: itemId, packedQuantity: 2 },
        ],
      },
      { items: [{ orderItemId: 'other-item', packedQuantity: 2 }] },
      { items: [{ orderItemId: itemId, packedQuantity: 1 }] },
      { items: [{ orderItemId: itemId, packedQuantity: 3 }] },
    ];
    for (const b of badBodies) {
      await pack(sub.id, 'seller', b).expect(400);
    }
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_packed' },
    })).toBe(0);
    // بعد استلام الشحنة مقفل إن لم يعبأ.
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    await http().post(`/driver/shipments/${assigned.body.data.id}/accept`)
      .set(as('driver')).expect(200);
    await http()
      .post(`/driver/shipments/${assigned.body.data.id}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    await pack(sub.id, 'seller', exactBody(sub)).expect(409);
  });

  it('concurrent identical packing produces one effect and one audit', async () => {
    const { sub } = await orderAndSuborder();
    const results = await Promise.all([1, 2, 3].map(() =>
      pack(sub.id, 'seller', exactBody(sub))));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyPacked))
      .toHaveLength(1);
    expect(new Set(results.map((r) => r.body.data.packedAt)).size)
      .toBe(1);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_packed' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back packing, then retry succeeds', async () => {
    const { sub } = await orderAndSuborder();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b156_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'suborder_packed' THEN
          RAISE EXCEPTION 'b156 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b156_fail_trigger BEFORE INSERT ON invoice_audit_log
      FOR EACH ROW EXECUTE FUNCTION b156_fail()`);
    try {
      const failed = await pack(sub.id, 'seller', exactBody(sub));
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.sellerSuborder.findUniqueOrThrow({
        where: { id: sub.id },
      });
      expect(row.packedAt).toBeNull();
      expect(row.packedItemCount).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b156_fail_trigger ON invoice_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b156_fail()');
    }
    const ok = await pack(sub.id, 'seller', exactBody(sub))
      .expect(200);
    expect(ok.body.data.alreadyPacked).toBe(false);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_packed' },
    })).toBe(1);
  });
});
