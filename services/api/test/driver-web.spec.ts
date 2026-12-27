import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DeliveryModule } from '../src/delivery/delivery.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 16: واجهة سائق ويب — خصوصية عرض السائق، ملخص نقده،
 * عزل وتزامن قبول/تحصيل/تسليم، والتسوية إدارة فقط.
 * عميل 770000001، بائع 770000003، إدارة 770000004، سائق 770000005،
 * سائق2 770000007. أرز 9500×2 + توصيل أمانة تجريبي 1000 = 20000.
 */
const PHONES = {
  customer: '770000001', seller: '770000003', admin: '770000004',
  driver: '770000005', driver2: '770000007',
};
const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };

describe('Driver web — privacy, cash summary, isolation, concurrency (batch 16)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};

  async function login(phone: string): Promise<string> {
    const req = await request(app.getHttpServer()).post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await request(app.getHttpServer())
      .post('/auth/otp/verify').send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  const http = () => request(app.getHttpServer());

  async function assignedShipment(driverUserId = 'user-demo-driver') {
    const order = (await http().post('/orders').set(as('customer')).send({
      customerName: 'عميل تجريبي حساس', phone: '771234567', governorateCode: 'sanaa-city',
      districtCode: 'al-tahrir', address: 'شارع التحرير قرب الجامعة منزل 12',
      notes: 'اتصل قبل الوصول', items: [{ ...RICE, quantity: 2 }], paymentMethod: 'cod',
    }).expect(201)).body.data;
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.id}/status`).set(as('admin')).send({ status }).expect(200);
    }
    const shipment = (await http().post(`/admin/orders/${order.id}/assign-driver`)
      .set(as('admin')).send({ driverUserId }).expect(201)).body.data;
    return { order, shipment };
  }
  async function driveToArrived(shipmentId: string, role = 'driver') {
    await http().post(`/driver/shipments/${shipmentId}/accept`).set(as(role)).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipmentId}/transition`).set(as(role)).send({ status }).expect(200);
    }
  }
  async function trackingOtp(orderId: string): Promise<string> {
    const res = await http().get(`/orders/${orderId}/tracking`).set(as('customer')).expect(200);
    return res.body.data.shipment.deliveryOtp as string;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    const moduleRef = await Test.createTestingModule({ imports: [DeliveryModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => { await app.close(); });

  it('privacy: full phone/address hidden before accept and after delivery, revealed only during active accepted task', async () => {
    const { order, shipment } = await assignedShipment();
    const before = await http().get(`/driver/shipments/${shipment.id}`).set(as('driver')).expect(200);
    expect(before.body.data.contactRevealed).toBe(false);
    expect(before.body.data.customerPhone).not.toContain('771234567');
    expect(before.body.data.customerPhone).toContain('67');
    expect(before.body.data.address).toBeUndefined();
    expect(before.body.data.addressSnapshot).toBeUndefined();
    expect(before.body.data.notes).toBeUndefined();
    expect(before.body.data.customerName).toBe('عميل');
    expect(JSON.stringify(before.body)).not.toContain('منزل 12');
    expect(JSON.stringify(before.body)).not.toContain('deliveryOtpPlain');
    const list = await http().get('/driver/shipments').set(as('driver')).expect(200);
    expect(JSON.stringify(list.body)).not.toContain('771234567');

    const accepted = await http().post(`/driver/shipments/${shipment.id}/accept`).set(as('driver')).expect(200);
    expect(accepted.body.data.contactRevealed).toBe(true);
    expect(accepted.body.data.customerPhone).toContain('771234567');
    expect(accepted.body.data.address).toContain('منزل 12');

    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver')).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'full', amountYer: 20000, idempotencyKey: 'driver-web-full-1' }).expect(201);
    const otp = await trackingOtp(order.id);
    const delivered = await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(as('driver')).send({ otp }).expect(200);
    expect(delivered.body.data.status).toBe('delivered');
    expect(delivered.body.data.contactRevealed).toBe(false);
    expect(delivered.body.data.customerPhone).not.toContain('771234567');
    expect(delivered.body.data.address).toBeUndefined();
    expect(delivered.body.data.codSettledYer).toBe(0);
    expect(delivered.body.data.codUnsettledYer).toBe(20000);
  });

  it('cash summary is own-only view; settlement stays admin-only', async () => {
    const { shipment } = await assignedShipment();
    await driveToArrived(shipment.id);
    // جزئي بسبب موثق ثم رفض متبقٍّ بسبب — مدعومان في API
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'partial', amountYer: 15000, reason: 'العميل دفع جزئياً ووعد بالباقي', idempotencyKey: 'driver-web-part-1' }).expect(201);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'refused', amountYer: 0, reason: 'رفض دفع المتبقي عند الباب', idempotencyKey: 'driver-web-ref-1' }).expect(201);
    // جزئي/رفض بلا سبب مرفوضان
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'partial', amountYer: 1000 }).expect(400);

    const mine = await http().get('/driver/cod-summary').set(as('driver')).expect(200);
    expect(mine.body.data.settlementBy).toBe('admin_only');
    expect(mine.body.data.totals).toMatchObject({
      shipments: 1, codDueYer: 20000, codCollectedYer: 15000,
      codOutstandingYer: 5000, codSettledYer: 0, codUnsettledYer: 15000, currency: 'YER',
    });
    expect(mine.body.data.rows[0]).toMatchObject({ orderNumber: shipment.orderNumber, codUnsettledYer: 15000 });
    const other = await http().get('/driver/cod-summary').set(as('driver2')).expect(200);
    expect(other.body.data.totals).toMatchObject({ shipments: 0, codCollectedYer: 0 });
    expect(other.body.data.rows).toHaveLength(0);

    // السائق لا يسوّي بنفسه ولا يصل مسارات إدارة؛ غير السائق ممنوع
    await http().post(`/admin/shipments/${shipment.id}/settle`).set(as('driver')).send({}).expect(403);
    await http().get('/driver/cod-summary').set(as('customer')).expect(403);
    await http().get('/driver/cod-summary').set(as('seller')).expect(403);
    await http().get('/driver/cod-summary').set(as('admin')).expect(403);
    await http().get('/driver/cod-summary').expect(401);
    await http().get('/driver/shipments').set(as('customer')).expect(403);

    // تسوية إدارة جزئية تنعكس في ملخص السائق
    await http().post(`/admin/shipments/${shipment.id}/settle`).set(as('admin'))
      .send({ amountYer: 10000, note: 'توريد جزئي موثق', idempotencyKey: 'driver-web-settle-1' }).expect(200);
    const after = await http().get('/driver/cod-summary').set(as('driver')).expect(200);
    expect(after.body.data.totals).toMatchObject({ codSettledYer: 10000, codUnsettledYer: 5000 });
  });

  it('isolation: other driver cannot read/act; notifications own-only', async () => {
    const { shipment } = await assignedShipment();
    await http().get(`/driver/shipments/${shipment.id}`).set(as('driver2')).expect(404);
    await http().post(`/driver/shipments/${shipment.id}/accept`).set(as('driver2')).expect(404);
    await http().post(`/driver/shipments/${shipment.id}/reject`).set(as('driver2'))
      .send({ reason: 'محاولة سائق آخر' }).expect(404);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver2'))
      .send({ status: 'picked_up' }).expect(404);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver2'))
      .send({ outcome: 'full', amountYer: 20000 }).expect(404);
    await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver2'))
      .send({ otp: '123456' }).expect(404);

    const notifs = await http().get('/notifications').set(as('driver')).expect(200);
    expect(notifs.body.meta.total).toBeGreaterThan(0);
    const id = notifs.body.data[0].id;
    await http().post(`/notifications/${id}/read`).set(as('driver2')).expect(404);
    const read = await http().post(`/notifications/${id}/read`).set(as('driver')).expect(200);
    expect(read.body.data.readAt).toBeTruthy();
    const unread = await http().get('/notifications?unreadOnly=true').set(as('driver')).expect(200);
    expect(unread.body.data.every((n: { id: string }) => n.id !== id)).toBe(true);
  });

  it('concurrency: parallel accept, parallel full collection and parallel deliver each succeed once', async () => {
    const { order, shipment } = await assignedShipment();
    const accepts = await Promise.all([
      http().post(`/driver/shipments/${shipment.id}/accept`).set(as('driver')),
      http().post(`/driver/shipments/${shipment.id}/accept`).set(as('driver')),
    ]);
    expect(accepts.map((r) => r.status).sort()).toEqual([200, 409]);

    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver')).send({ status }).expect(200);
    }
    const collects = await Promise.all([
      http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
        .send({ outcome: 'full', amountYer: 20000, idempotencyKey: 'driver-web-race-a' }),
      http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
        .send({ outcome: 'full', amountYer: 20000, idempotencyKey: 'driver-web-race-b' }),
    ]);
    expect(collects.filter((r) => r.status === 201)).toHaveLength(1);
    expect(collects.filter((r) => r.status === 409)).toHaveLength(1);
    const summary = await http().get('/driver/cod-summary').set(as('driver')).expect(200);
    expect(summary.body.data.totals.codCollectedYer).toBe(20000);

    const otp = await trackingOtp(order.id);
    const delivers = await Promise.all([
      http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver')).send({ otp }),
      http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver')).send({ otp }),
    ]);
    expect(delivers.filter((r) => r.status === 200)).toHaveLength(1);
    expect(delivers.filter((r) => r.status === 409)).toHaveLength(1);
    const final = await http().get(`/driver/shipments/${shipment.id}`).set(as('driver')).expect(200);
    expect(final.body.data.status).toBe('delivered');
    expect(final.body.data.codCollectedYer).toBe(20000);
  });

  it('allowed transitions only; reject needs reason and frees reassignment', async () => {
    const { order, shipment } = await assignedShipment();
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'picked_up' }).expect(409); // قبل القبول
    await http().post(`/driver/shipments/${shipment.id}/reject`).set(as('driver')).send({}).expect(400);
    const rejected = await http().post(`/driver/shipments/${shipment.id}/reject`).set(as('driver'))
      .send({ reason: 'المنطقة خارج نطاقي اليوم' }).expect(200);
    expect(rejected.body.data.assignmentStatus).toBe('rejected');
    expect(rejected.body.data.contactRevealed).toBe(false);
    const summary = await http().get('/driver/cod-summary').set(as('driver')).expect(200);
    expect(summary.body.data.totals.shipments).toBe(0); // المرفوض خارج المجاميع

    const reassigned = (await http().post(`/admin/orders/${order.id}/assign-driver`)
      .set(as('admin')).send({ driverUserId: 'user-demo-driver-2' }).expect(201)).body.data;
    await http().post(`/driver/shipments/${reassigned.id}/accept`).set(as('driver2')).expect(200);
    await http().post(`/driver/shipments/${reassigned.id}/transition`).set(as('driver2'))
      .send({ status: 'arrived' }).expect(409); // قفز ممنوع
    await http().post(`/driver/shipments/${reassigned.id}/transition`).set(as('driver2'))
      .send({ status: 'delivered' }).expect(409); // تسليم برمز فقط
    await http().post(`/driver/shipments/${reassigned.id}/transition`).set(as('driver2'))
      .send({ status: 'picked_up' }).expect(200);
    await http().post(`/driver/shipments/${reassigned.id}/transition`).set(as('driver2'))
      .send({ status: 'on_the_way' }).expect(200);
    await http().post(`/driver/shipments/${reassigned.id}/transition`).set(as('driver2'))
      .send({ status: 'delivery_failed' }).expect(400); // سبب إلزامي
    await http().post(`/driver/shipments/${reassigned.id}/transition`).set(as('driver2'))
      .send({ status: 'delivery_failed', reason: 'العميل لا يرد على الاتصال' }).expect(200);
    await http().post(`/driver/shipments/${reassigned.id}/transition`).set(as('driver2'))
      .send({ status: 'on_the_way' }).expect(200); // إعادة محاولة مسموحة
  });
});
