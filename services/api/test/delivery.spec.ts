import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { MockExternalDeliveryProvider } from '../src/delivery/delivery.adapter';
import { DeliveryModule } from '../src/delivery/delivery.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 5: إدارة طلبات + توصيل يدوي + تحصيل COD.
 * عميل 770000001، عميل2 770000002، بائع النور 770000003، إدارة 770000004،
 * سائق 770000005، بائع عدن 770000006، سائق2 770000007.
 * أرز النور 9500×2 + زيت عدن 4200 = 23200 + توصيل أمانة 1000 = 24200.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006', driver2: '770000007',
};
const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l' };

describe('Delivery — manual assignment, proof and COD (batch 5)', () => {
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

  async function createOrder(items = [{ ...RICE, quantity: 2 }, { ...OIL, quantity: 1 }]) {
    const res = await http().post('/orders').set(as('customer')).send({
      customerName: 'عميل تجريبي', phone: '771234567', governorateCode: 'sanaa-city',
      districtCode: 'al-tahrir', address: 'شارع التحرير قرب الجامعة', items, paymentMethod: 'cod',
    }).expect(201);
    return res.body.data;
  }
  async function prepare(orderId: string) {
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${orderId}/status`).set(as('admin')).send({ status }).expect(200);
    }
  }
  async function assign(orderId: string, driverUserId = 'user-demo-driver') {
    const res = await http().post(`/admin/orders/${orderId}/assign-driver`).set(as('admin'))
      .send({ driverUserId }).expect(201);
    return res.body.data;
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

  it('admin order list filters by status/governorate/search and paginates', async () => {
    const a = await createOrder();
    await createOrder([{ ...OIL, quantity: 1 }]);
    await prepare(a.id);
    const byStatus = await http().get('/admin/orders?status=preparing').set(as('admin')).expect(200);
    expect(byStatus.body.meta.total).toBe(1);
    expect(byStatus.body.data[0].orderNumber).toBe(a.orderNumber);
    const byGov = await http().get('/admin/orders?governorate=sanaa-city&page=1&pageSize=1').set(as('admin')).expect(200);
    expect(byGov.body.meta).toMatchObject({ total: 2, totalPages: 2, count: 1 });
    const byNumber = await http().get(`/admin/orders?q=${a.orderNumber}`).set(as('admin')).expect(200);
    expect(byNumber.body.meta.total).toBe(1);
    const byPhone = await http().get('/admin/orders?q=771234567').set(as('admin')).expect(200);
    expect(byPhone.body.meta.total).toBe(2);
    await http().get('/admin/orders?status=nope').set(as('admin')).expect(400);
    await http().get('/admin/orders?governorate=nope').set(as('admin')).expect(400);
    await http().get('/admin/orders?page=0').set(as('admin')).expect(400);
    await http().get('/admin/orders').set(as('seller')).expect(403);
    await http().get('/admin/orders').expect(401);
  });

  it('seller order list is isolated to own items and hides customer phone/address', async () => {
    await createOrder();
    const seller = await http().get('/seller/orders').set(as('seller')).expect(200);
    expect(seller.body.meta.total).toBe(1);
    expect(seller.body.data[0].items).toHaveLength(1);
    expect(seller.body.data[0].items[0].productId).toBe(RICE.productId);
    expect(seller.body.data[0].sellerSubtotalYer).toBe(19000);
    expect(seller.body.data[0].phone).toBeUndefined();
    expect(seller.body.data[0].address).toBeUndefined();
    expect(seller.body.data[0].customerId).toBeUndefined();
    const seller2 = await http().get('/seller/orders').set(as('seller2')).expect(200);
    expect(seller2.body.data[0].items[0].productId).toBe(OIL.productId);
    // بحث البائع برقم هاتف العميل لا يكشف شيئاً
    const probe = await http().get('/seller/orders?q=771234567').set(as('seller')).expect(200);
    expect(probe.body.meta.total).toBe(0);
    await http().get('/seller/orders').set(as('customer')).expect(403);
  });

  it('assignment validates order readiness, driver role and single active shipment', async () => {
    const order = await createOrder();
    await http().post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(409);
    await prepare(order.id);
    const bad = await http().post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-customer' }).expect(400);
    expect(bad.body.code).toBe('INVALID_DRIVER');
    const shipment = await assign(order.id);
    expect(shipment).toMatchObject({ status: 'assigned', assignmentStatus: 'pending', providerCode: 'manual', codDueYer: 24200 });
    expect(JSON.stringify(shipment)).not.toContain('deliveryOtpPlain');
    expect(JSON.stringify(shipment)).not.toContain('deliveryOtpHash');
    await http().post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver-2' }).expect(409);
    const drivers = await http().get('/admin/drivers').set(as('admin')).expect(200);
    expect(drivers.body.data).toHaveLength(2);
    expect(drivers.body.data.find((d: { id: string }) => d.id === 'user-demo-driver').activeTasks).toBe(1);
    await http().post(`/admin/orders/${order.id}/assign-driver`).set(as('seller'))
      .send({ driverUserId: 'user-demo-driver' }).expect(403);
  });

  it('driver tasks are isolated; rejection needs reason and allows reassignment', async () => {
    const order = await createOrder();
    await prepare(order.id);
    const shipment = await assign(order.id);
    const mine = await http().get('/driver/shipments').set(as('driver')).expect(200);
    expect(mine.body.meta.total).toBe(1);
    expect(JSON.stringify(mine.body)).not.toContain('deliveryOtp');
    const other = await http().get('/driver/shipments').set(as('driver2')).expect(200);
    expect(other.body.meta.total).toBe(0);
    await http().get(`/driver/shipments/${shipment.id}`).set(as('driver2')).expect(404);
    await http().post(`/driver/shipments/${shipment.id}/reject`).set(as('driver')).send({}).expect(400);
    const rejected = await http().post(`/driver/shipments/${shipment.id}/reject`).set(as('driver'))
      .send({ reason: 'خارج منطقة عملي اليوم' }).expect(200);
    expect(rejected.body.data.assignmentStatus).toBe('rejected');
    const reassigned = await assign(order.id, 'user-demo-driver-2');
    expect(reassigned.driverUserId).toBe('user-demo-driver-2');
    await http().post(`/driver/shipments/${reassigned.id}/accept`).set(as('driver2')).expect(200);
  });

  it('shipment transitions are strict, timestamped, audited and sync order status', async () => {
    const order = await createOrder();
    await prepare(order.id);
    const shipment = await assign(order.id);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'picked_up' }).expect(409); // قبل القبول
    await http().post(`/driver/shipments/${shipment.id}/accept`).set(as('driver')).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'arrived' }).expect(409); // تخطي
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'delivered' }).expect(409); // إثبات فقط
    const picked = await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'picked_up' }).expect(200);
    expect(picked.body.data.statusTimestamps.picked_up).toBeTruthy();
    const tracked = await http().get(`/orders/${order.id}/tracking`).set(as('customer')).expect(200);
    expect(tracked.body.data.orderStatus).toBe('out_for_delivery');
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'on_the_way' }).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'delivery_failed' }).expect(400); // سبب مطلوب
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'delivery_failed', reason: 'العميل لا يرد على الهاتف' }).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(as('driver'))
      .send({ status: 'returned', reason: 'أعيد للبائع بعد محاولتين' }).expect(200);
    const after = await http().get(`/orders/${order.id}/tracking`).set(as('customer')).expect(200);
    expect(after.body.data.orderStatus).toBe('preparing');
    expect(after.body.data.shipment.status).toBe('returned');
  });

  it('customer tracking shows OTP only to owner and hides driver phone/id', async () => {
    const order = await createOrder();
    await prepare(order.id);
    await assign(order.id);
    const tracking = await http().get(`/orders/${order.id}/tracking`).set(as('customer')).expect(200);
    expect(tracking.body.data.shipment.deliveryOtp).toMatch(/^\d{6}$/);
    expect(JSON.stringify(tracking.body)).not.toContain('770000005');
    expect(JSON.stringify(tracking.body)).not.toContain('user-demo-driver');
    await http().get(`/orders/${order.id}/tracking`).set(as('customer2')).expect(404);
    await http().get(`/orders/${order.id}/tracking`).set(as('driver')).expect(403);
  });

  it('full journey: COD gate, wrong OTP, full collection, OTP delivery, notifications', async () => {
    const order = await createOrder();
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);
    const otp = await trackingOtp(order.id);
    const blocked = await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver'))
      .send({ otp }).expect(409);
    expect(blocked.body.code).toBe('COD_COLLECTION_REQUIRED');
    const wrong = otp === '000000' ? '111111' : '000000';
    await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver'))
      .send({ otp: wrong }).expect(400);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'full', amountYer: 24000 }).expect(400); // لا يطابق المستحق
    const collected = await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'full', amountYer: 24200 }).expect(201);
    expect(collected.body.data.shipment.codSettlementStatus).toBe('collected');
    const delivered = await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver'))
      .send({ otp, proofPhotoKey: 'proofs/demo-delivery-1.jpg' }).expect(200);
    expect(delivered.body.data.status).toBe('delivered');
    expect(delivered.body.data.proofStorage).toBe('demo_key_only');
    const tracked = await http().get(`/orders/${order.id}/tracking`).set(as('customer')).expect(200);
    expect(tracked.body.data.orderStatus).toBe('delivered');
    expect(tracked.body.data.shipment.deliveryOtp).toBeUndefined();
    const notes = await http().get('/notifications').set(as('customer')).expect(200);
    expect(notes.body.data.some((n: { type: string }) => n.type === 'order_delivered')).toBe(true);
    expect(notes.body.data[0].fcmStatus).toBe('not_configured');
  });

  it('partial collection with reason allows delivery; settlement and report are exact', async () => {
    const order = await createOrder();
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'partial', amountYer: 20000 }).expect(400); // سبب مطلوب
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'partial', amountYer: 20000, reason: 'العميل دفع جزئياً وسيكمل عبر الإدارة' }).expect(201);
    const otp = await trackingOtp(order.id);
    await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver')).send({ otp }).expect(200);
    const settled = await http().post(`/admin/shipments/${shipment.id}/settle`).set(as('admin'))
      .send({ amountYer: 20000, note: 'سلّم المندوب النقد للإدارة' }).expect(200);
    expect(settled.body.data.codSettlementStatus).toBe('settled');
    await http().post(`/admin/shipments/${shipment.id}/settle`).set(as('admin')).send({}).expect(409);
    const report = await http().get('/admin/reports/cod?driverUserId=user-demo-driver').set(as('admin')).expect(200);
    expect(report.body.data.totals).toMatchObject({ dueYer: 24200, collectedYer: 20000, outstandingYer: 4200, settledYer: 20000 });
    await http().get('/admin/reports/cod').set(as('driver')).expect(403);
  });

  it('refused payment + admin confirmation needs reasons and is audited', async () => {
    const order = await createOrder();
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'refused', amountYer: 0, reason: 'العميل رفض الدفع عند الباب' }).expect(201);
    await http().post(`/admin/shipments/${shipment.id}/confirm-delivery`).set(as('admin'))
      .send({}).expect(400);
    const done = await http().post(`/admin/shipments/${shipment.id}/confirm-delivery`).set(as('admin'))
      .send({ reason: 'تعذر رمز العميل وتأكدت الإدارة هاتفياً من الاستلام' }).expect(200);
    expect(done.body.data.deliveryProofMethod).toBe('admin_confirmation');
    expect(done.body.data.auditLog.some((e: { action: string }) => e.action === 'delivered')).toBe(true);
    const tracked = await http().get(`/orders/${order.id}/tracking`).set(as('customer')).expect(200);
    expect(tracked.body.data.orderStatus).toBe('delivered');
  });

  it('OTP locks after 5 wrong attempts; admin regeneration issues a new code', async () => {
    const order = await createOrder();
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);
    const oldOtp = await trackingOtp(order.id);
    const wrong = oldOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver'))
        .send({ otp: wrong }).expect(400);
    }
    const locked = await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver'))
      .send({ otp: oldOtp }).expect(409);
    expect(locked.body.code).toBe('DELIVERY_OTP_LOCKED');
    await http().post(`/admin/shipments/${shipment.id}/regenerate-otp`).set(as('admin')).expect(200);
    const newOtp = await trackingOtp(order.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(as('driver'))
      .send({ outcome: 'full', amountYer: 24200 }).expect(201);
    await http().post(`/driver/shipments/${shipment.id}/deliver`).set(as('driver'))
      .send({ otp: newOtp }).expect(200);
  });

  it('notifications are per-user; marking read is isolated', async () => {
    const order = await createOrder();
    await prepare(order.id);
    await assign(order.id);
    const driverNotes = await http().get('/notifications?unreadOnly=true').set(as('driver')).expect(200);
    expect(driverNotes.body.meta.total).toBeGreaterThan(0);
    const id = driverNotes.body.data[0].id;
    await http().post(`/notifications/${id}/read`).set(as('driver2')).expect(404);
    const read = await http().post(`/notifications/${id}/read`).set(as('driver')).expect(200);
    expect(read.body.data.readAt).toBeTruthy();
  });

  it('mock external provider is explicitly labeled demo, never a real company', async () => {
    const mock = new MockExternalDeliveryProvider();
    const ref = await mock.createShipment({
      orderId: 'o1', orderNumber: 'YM-TEST-1', governorateCode: 'sanaa-city',
      districtCode: 'al-tahrir', codDueYer: 1000,
    });
    expect(ref.isDemoProvider).toBe(true);
    expect(ref.providerCode).toBe('mock-external-demo');
    expect(ref.providerRef).toContain('DEMO-EXT');
  });
});
