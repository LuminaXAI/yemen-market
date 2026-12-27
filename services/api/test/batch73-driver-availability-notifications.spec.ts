import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = {
  customer: '770000001', seller: '770000003', admin: '770000004',
  driver: '770000005', driver2: '770000007',
};
describe('Driver availability notifications (batch 73)', () => {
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

  const setAvail = (role: string, body: object) =>
    http().put('/driver/availability').set(as(role)).send(body);
  const changedCount = () => prisma.outboxEvent.count({
    where: { eventType: 'driver_availability_changed' },
  });
  const blockedCount = () => prisma.outboxEvent.count({
    where: { eventType: 'driver_assignment_blocked' },
  });

  async function createPreparedOrder() {
    const res = await http().post('/orders').set(as('customer')).send({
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
      await http().patch(`/orders/${res.body.data.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    return res.body.data;
  }

  it('availability change notifies delivery admins once, resend none', async () => {
    // موظف دعم نشط بلا delivery:read وعمليات معلّقة: لا إشعار لهما.
    await prisma.user.createMany({
      data: [
        {
          id: 'user-b73-support', phone: '+967770000731',
          nameAr: 'دعم اختبار', role: 'admin', adminRole: 'support',
          adminStatus: 'active', isDemo: true,
        },
        {
          id: 'user-b73-suspended', phone: '+967770000732',
          nameAr: 'عمليات معلقة', role: 'admin',
          adminRole: 'operations', adminStatus: 'suspended',
          isDemo: true,
        },
        {
          id: 'user-b73-ops', phone: '+967770000733',
          nameAr: 'عمليات اختبار', role: 'admin',
          adminRole: 'operations', adminStatus: 'active', isDemo: true,
        },
      ],
    });
    const set = await setAvail('driver', { status: 'unavailable' })
      .expect(200);
    // المالك المزروع + عمليات النشط فقط.
    expect(set.body.data.notifiedAdminCount).toBe(2);
    expect(await changedCount()).toBe(2);
    const rows = await prisma.outboxEvent.findMany({
      where: { eventType: 'driver_availability_changed' },
    });
    expect(rows.map((r) => r.recipientUserId).sort()).toEqual(
      expect.not.arrayContaining(['user-b73-support', 'user-b73-suspended']));
    expect(JSON.stringify(rows)).not.toContain('770000005');

    // إعادة إرسال مطابقة: لا إشعار ولا تدقيق ثانٍ.
    const again = await setAvail('driver', { status: 'unavailable' })
      .expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(again.body.data.notifiedAdminCount).toBe(0);
    expect(await changedCount()).toBe(2);
    expect(await prisma.driverAvailabilityAuditLog.count({
      where: { action: 'driver_availability_set' },
    })).toBe(1);

    // الإشعار ظاهر للإدارة بفئة توصيل بعد تصريف Outbox.
    const list = await http().get('/notifications?category=delivery')
      .set(as('admin')).expect(200);
    const mine = (list.body.data.items ?? list.body.data)
      .filter((n: { type: string }) =>
        n.type === 'driver_availability_changed');
    expect(mine).toHaveLength(1);
    expect(mine[0].category).toBe('delivery');

    // عودة متاحاً تغيير جديد بإشعار جديد.
    await setAvail('driver', { status: 'available' }).expect(200);
    expect(await changedCount()).toBe(4);
  });

  it('blocked shipment assignment notifies driver once per order', async () => {
    const order = await createPreparedOrder();
    await setAvail('driver', { status: 'unavailable' }).expect(200);
    for (let i = 0; i < 2; i += 1) {
      const blocked = await http()
        .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
        .send({ driverUserId: 'user-demo-driver' }).expect(409);
      expect(blocked.body.code).toBe('DRIVER_UNAVAILABLE');
    }
    expect(await prisma.shipment.count({ where: { orderId: order.id } }))
      .toBe(0);
    expect(await blockedCount()).toBe(1);
    const audit = await prisma.driverAvailabilityAuditLog.findMany({
      where: { action: 'driver_assignment_blocked' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].contextType).toBe('shipment_assignment');
    expect(audit[0].contextId).toBe(order.id);

    // التسليم بالعامل الدوري (بلا تصريف فوري في مسار المنع).
    let mine: { type: string }[] = [];
    for (let i = 0; i < 20 && mine.length === 0; i += 1) {
      const list = await http().get('/notifications?category=delivery')
        .set(as('driver')).expect(200);
      mine = (list.body.data.items ?? list.body.data)
        .filter((n: { type: string }) =>
          n.type === 'driver_assignment_blocked');
      if (mine.length === 0) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    expect(mine).toHaveLength(1);

    // سائق آخر لا يصله شيء، وبعد الإتاحة التعيين ينجح بلا منع جديد.
    expect(await prisma.outboxEvent.count({
      where: {
        eventType: 'driver_assignment_blocked',
        recipientUserId: 'user-demo-driver-2',
      },
    })).toBe(0);
    await setAvail('driver', { status: 'available' }).expect(200);
    await http().post(`/admin/orders/${order.id}/assign-driver`)
      .set(as('admin')).send({ driverUserId: 'user-demo-driver' })
      .expect(201);
    expect(await blockedCount()).toBe(1);
  });

  it('blocked return pickup assignment notifies driver once', async () => {
    // طلب مسلّم ثم إرجاع معتمد (نفس رحلة اختبار الاستلام).
    const order = await createPreparedOrder();
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipment = assigned.body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(as('driver')).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(as('driver'))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(as('customer')).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(as('driver'))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    const item = await prisma.orderItem.findFirstOrThrow({
      where: { orderId: order.id },
    });
    const created = await http().post('/customer/returns')
      .set(as('customer')).send({
        orderId: order.id, reasonCategory: 'damaged',
        description: 'منتج تالف عند الاستلام للاختبار',
        items: [{ orderItemId: item.id, quantity: 1 }],
      }).expect(201);
    await http().post(`/seller/returns/${created.body.data.id}/approve`)
      .set(as('seller'))
      .send({ reason: 'نقبل الإرجاع للاستلام والفحص' }).expect(200);

    await setAvail('driver2', { status: 'unavailable' }).expect(200);
    const window = {
      scheduledFrom: new Date(Date.now() + 3600_000).toISOString(),
      scheduledTo: new Date(Date.now() + 3 * 3600_000).toISOString(),
    };
    for (let i = 0; i < 2; i += 1) {
      const blocked = await http()
        .post(`/admin/returns/${created.body.data.id}/assign-pickup`)
        .set(as('admin'))
        .send({ driverUserId: 'user-demo-driver-2', ...window })
        .expect(409);
      expect(blocked.body.code).toBe('DRIVER_UNAVAILABLE');
    }
    expect(await prisma.returnPickupTask.count({
      where: { returnId: created.body.data.id },
    })).toBe(0);
    expect(await blockedCount()).toBe(1);
    const audit = await prisma.driverAvailabilityAuditLog.findFirstOrThrow({
      where: { action: 'driver_assignment_blocked' },
    });
    expect(audit.contextType).toBe('return_pickup_assignment');
    expect(audit.contextId).toBe(created.body.data.id);
  });

  it('concurrent changes and blocked attempts notify once', async () => {
    const results = await Promise.all([
      setAvail('driver', { status: 'unavailable' }),
      setAvail('driver', { status: 'unavailable' }),
      setAvail('driver', { status: 'unavailable' }),
    ]);
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyApplied))
      .toHaveLength(1);
    expect(await changedCount()).toBe(1);

    const order = await createPreparedOrder();
    const attempts = await Promise.all([0, 1, 2].map(() => http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' })));
    for (const a of attempts) expect(a.status).toBe(409);
    expect(await blockedCount()).toBe(1);
    expect(await prisma.driverAvailabilityAuditLog.count({
      where: { action: 'driver_assignment_blocked' },
    })).toBe(1);
  });

  it('mid-transaction failure rolls back change and notification', async () => {
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b73_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.event_type = 'driver_availability_changed' THEN
          RAISE EXCEPTION 'b73 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b73_fail_trigger BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION b73_fail()`);
    try {
      const failed = await setAvail('driver', { status: 'unavailable' });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.driverAvailability.count()).toBe(0);
      expect(await prisma.driverAvailabilityAuditLog.count()).toBe(0);
      expect(await changedCount()).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b73_fail_trigger ON outbox_events');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b73_fail()');
    }
    await setAvail('driver', { status: 'unavailable' }).expect(200);
    expect(await changedCount()).toBe(1);
  });
});
