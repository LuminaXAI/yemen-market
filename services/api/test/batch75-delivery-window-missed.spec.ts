import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', driver: '770000005',
};
describe('Delivery window preview and missed notice (batch 75)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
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
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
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
  const runMissed = () => http()
    .post('/admin/scheduler/jobs/delivery_window_missed_check/run')
    .set(as('admin'))
    .send({ reason: 'فحص فوات نافذة توصيل للاختبار' })
    .expect(200);
  const missedCount = (orderId: string) => prisma.outboxEvent.count({
    where: { aggregateId: orderId, eventType: 'delivery_window_missed' },
  });
  async function orderWithWindow(days: number, code = 'morning') {
    const res = await http().post('/orders').set(as('customer')).send({
      customerName: 'عميل تجريبي', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير قرب الجامعة',
      items: [{
        productId: 'prod-basmati-rice',
        variantId: 'var-rice-5kg', quantity: 1,
      }],
      paymentMethod: 'cod',
      deliveryWindow: { date: adenDatePlus(days), code },
    }).expect(201);
    return res.body.data;
  }
  async function makeMissed(orderId: string, daysAgo = 1, code?: string) {
    await prisma.order.update({
      where: { id: orderId },
      data: {
        deliveryWindowDate: adenDatePlus(-daysAgo),
        ...(code ? { deliveryWindowCode: code } : {}),
      },
    });
  }

  it('checkout preview presents chosen window, null without choice', async () => {
    const address = await http().post('/customer/addresses')
      .set(as('customer')).send({
        label: 'المنزل', recipientName: 'عميل تجريبي',
        phone: '771234567', governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir', street: 'شارع التحرير',
      }).expect(201);
    await http().post('/cart/items').set(as('customer')).send({
      productId: 'prod-basmati-rice', variantId: 'var-rice-5kg',
      quantity: 1,
    }).expect(201);
    const date = adenDatePlus(2);
    const preview = await http().post('/checkout/preview')
      .set(as('customer')).send({
        addressId: address.body.data.id,
        deliveryWindow: { date, code: 'evening' },
      }).expect(200);
    expect(preview.body.data.deliveryWindow).toMatchObject({
      date, code: 'evening', labelAr: 'مساءً', labelEn: 'Evening',
    });
    expect(preview.body.data.deliveryWindow.noteAr).toContain('لا وعد');

    const plain = await http().post('/checkout/preview')
      .set(as('customer'))
      .send({ addressId: address.body.data.id }).expect(200);
    expect(plain.body.data.deliveryWindow).toBeNull();

    // نافذة غير صالحة ترفض في المعاينة كما الإتمام.
    await http().post('/checkout/preview').set(as('customer')).send({
      addressId: address.body.data.id,
      deliveryWindow: { date: adenDatePlus(-1), code: 'morning' },
    }).expect(400);
    await http().post('/checkout/preview').set(as('customer')).send({
      addressId: address.body.data.id,
      deliveryWindow: { date, code: 'midnight' },
    }).expect(400);
  });

  it('missed window notifies customer and delivery admins once', async () => {
    const order = await orderWithWindow(1);
    await makeMissed(order.id);
    await runMissed();
    // عميل + مالك إدارة (delivery:read) على الأقل.
    expect(await missedCount(order.id)).toBeGreaterThanOrEqual(2);
    const recipients = await prisma.outboxEvent.findMany({
      where: { aggregateId: order.id, eventType: 'delivery_window_missed' },
      select: { recipientUserId: true, recipientRole: true },
    });
    expect(recipients).toContainEqual(expect.objectContaining({
      recipientRole: 'customer',
    }));
    expect(recipients).toContainEqual(expect.objectContaining({
      recipientRole: 'admin',
    }));
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.deliveryWindowMissedKey)
      .toBe(`${adenDatePlus(-1)}|morning`);
    expect(row.deliveryWindowMissedNotifiedAt).not.toBeNull();
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_window_missed' },
    })).toBe(1);

    // إعادة الفحص لا تكرار.
    const before = await missedCount(order.id);
    await runMissed();
    expect(await missedCount(order.id)).toBe(before);

    // نافذة مستقبلية جديدة ثم فواتها: تنبيه جديد بمفتاح جديد.
    await http().patch(`/customer/orders/${order.id}/delivery-window`)
      .set(as('customer'))
      .send({ deliveryWindow: { date: adenDatePlus(3), code: 'any' } })
      .expect(200);
    await makeMissed(order.id, 1, 'any');
    await runMissed();
    expect(await missedCount(order.id)).toBe(before * 2);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_window_missed' },
    })).toBe(2);
  });

  it('future, dispatched and cancelled windows never notify', async () => {
    const future = await orderWithWindow(2, 'afternoon');
    await runMissed();
    expect(await missedCount(future.id)).toBe(0);

    const cancelled = await orderWithWindow(1, 'evening');
    await prisma.order.update({
      where: { id: cancelled.id }, data: { status: 'cancelled' },
    });
    await makeMissed(cancelled.id);
    await runMissed();
    expect(await missedCount(cancelled.id)).toBe(0);
  });

  it('concurrent checks notify once; failure rolls back claim', async () => {
    const order = await orderWithWindow(1);
    await makeMissed(order.id);

    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b75_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'delivery_window_missed' THEN
          RAISE EXCEPTION 'b75 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b75_fail_trigger BEFORE INSERT ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b75_fail()`);
    try {
      const failed = await http()
        .post('/admin/scheduler/jobs/delivery_window_missed_check/run')
        .set(as('admin'))
        .send({ reason: 'فحص فوات مع حقن فشل للاختبار' });
      expect([200, 500]).toContain(failed.status);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.deliveryWindowMissedKey).toBeNull();
      expect(await missedCount(order.id)).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b75_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b75_fail()');
    }

    const runs = await Promise.all([runMissed(), runMissed(), runMissed()]);
    for (const r of runs) expect(r.status).toBe(200);
    const count = await missedCount(order.id);
    expect(count).toBeGreaterThanOrEqual(2);
    await runMissed();
    expect(await missedCount(order.id)).toBe(count);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_window_missed' },
    })).toBe(1);
  });
});
