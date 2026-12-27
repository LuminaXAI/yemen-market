import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { requiredPermission } from '../src/auth/permissions';
import { resetTestDatabase } from './reset-test-db';

const PHONES = { customer: '770000001', customer2: '770000002', seller: '770000003', admin: '770000004', driver: '770000005' };
describe('Delivery window preference (batch 72)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }) });
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  function adenDatePlus(days: number): string {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Aden', year: 'numeric', month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }
  const direct = (extra: object = {}) => ({
    customerName: 'عميل تجريبي', phone: '771234567',
    governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
    address: 'شارع التحرير قرب الجامعة',
    items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
    paymentMethod: 'cod', ...extra,
  });

  it('direct order snapshots window, customer edits before dispatch idempotently', async () => {
    const date = adenDatePlus(1);
    const res = await http().post('/orders').set(as('customer'))
      .send(direct({ deliveryWindow: { date, code: 'morning' } }))
      .expect(201);
    const order = res.body.data;
    expect(order.deliveryWindow).toMatchObject({ date, code: 'morning' });
    expect(order.deliveryWindow.noteAr).toContain('لا وعد');

    // بائع يرى النافذة في طلبه المعزول.
    const sellerOrders = await http().get('/seller/orders')
      .set(as('seller')).expect(200);
    expect(sellerOrders.body.data[0].deliveryWindow.code).toBe('morning');

    // تعديل وإعادة مطابقة بلا تدقيق ثانٍ.
    const date2 = adenDatePlus(2);
    const edited = await http()
      .patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date: date2, code: 'evening' } })
      .expect(200);
    expect(edited.body.data.alreadyApplied).toBe(false);
    const again = await http()
      .patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date: date2, code: 'evening' } })
      .expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_window_changed' },
    })).toBe(1);

    // عزل مالك وأدوار وجسم صارم.
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer2'))
      .send({ deliveryWindow: { date: date2, code: 'any' } }).expect(404);
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('seller'))
      .send({ deliveryWindow: { date: date2, code: 'any' } }).expect(403);
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .send({ deliveryWindow: null }).expect(401);
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer')).send({ extra: 1 }).expect(400);
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date: adenDatePlus(-1), code: 'any' } })
      .expect(400);
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date: adenDatePlus(15), code: 'any' } })
      .expect(400);
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date: date2, code: 'night' } })
      .expect(400);

    // إلغاء التفضيل.
    const cleared = await http()
      .patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer')).send({ deliveryWindow: null }).expect(200);
    expect(cleared.body.data.deliveryWindow).toBeNull();
  });

  it('cart checkout snapshots window and idempotency fingerprint covers it', async () => {
    const addresses = await http().get('/customer/addresses')
      .set(as('customer')).expect(200);
    let addressId = addresses.body.data[0]?.id as string | undefined;
    if (!addressId) {
      const created = await http().post('/customer/addresses')
        .set(as('customer')).send({
          recipientName: 'عميل تجريبي', phone: '771234567',
          governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
          street: 'شارع التحرير', isDefault: true,
        }).expect(201);
      addressId = created.body.data.id ?? created.body.data.address?.id;
    }
    await http().post('/cart/items').set(as('customer')).send({
      productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1,
    }).expect(201);
    const date = adenDatePlus(1);
    const body = {
      addressId, paymentMethod: 'cod',
      deliveryWindow: { date, code: 'afternoon' },
    };
    const first = await http().post('/checkout').set(as('customer'))
      .set('idempotency-key', 'b72-window-key-1').send(body).expect(201);
    expect(first.body.data.deliveryWindow).toMatchObject({
      date, code: 'afternoon',
    });
    const replay = await http().post('/checkout').set(as('customer'))
      .set('idempotency-key', 'b72-window-key-1').send(body);
    expect([200, 201]).toContain(replay.status);
    expect(replay.body.data.id).toBe(first.body.data.id);
    // مفتاح نفسه ونافذة مختلفة = تعارض بصمة.
    await http().post('/checkout').set(as('customer'))
      .set('idempotency-key', 'b72-window-key-1')
      .send({ ...body, deliveryWindow: { date, code: 'evening' } })
      .expect(409);
    expect(await prisma.order.count()).toBe(1);
  });

  it('window locks after dispatch and driver sees it in task', async () => {
    const date = adenDatePlus(1);
    const res = await http().post('/orders').set(as('customer'))
      .send(direct({ deliveryWindow: { date, code: 'morning' } }))
      .expect(201);
    const order = res.body.data;
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    expect(assigned.body.data.deliveryWindow.code).toBe('morning');
    await http().post(`/driver/shipments/${assigned.body.data.id}/accept`)
      .set(as('driver')).expect(200);
    await http()
      .post(`/driver/shipments/${assigned.body.data.id}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    const locked = await http()
      .patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date, code: 'evening' } }).expect(409);
    expect(locked.body.code).toBe('DELIVERY_WINDOW_LOCKED');
  });

  it('concurrent edits serialize and mid-transaction failure rolls back', async () => {
    const res = await http().post('/orders').set(as('customer'))
      .send(direct()).expect(201);
    const order = res.body.data;
    const date = adenDatePlus(1);
    const results = await Promise.all([1, 2, 3].map(() => http()
      .patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date, code: 'any' } })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyApplied))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_window_changed' },
    })).toBe(1);

    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b72_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'delivery_window_changed' THEN
          RAISE EXCEPTION 'b72 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b72_fail_trigger BEFORE INSERT ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b72_fail()`);
    try {
      const failed = await http()
        .patch(`/customer/orders/${order.id}/delivery-window`)
        .set(as('customer'))
        .send({ deliveryWindow: { date, code: 'evening' } });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.deliveryWindowCode).toBe('any');
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b72_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b72_fail()');
    }
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date, code: 'evening' } }).expect(200);
  });
});
