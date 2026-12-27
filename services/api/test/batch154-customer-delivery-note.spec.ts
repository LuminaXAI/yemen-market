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

/** الدفعة 154: تعديل العميل ملاحظة توصيل طلبه قبل الإرسال. */
describe('Customer delivery note edit (batch 154)', () => {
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

  async function createOrder(notes = 'اتصل قبل الوصول') {
    const res = await http().post('/orders').set(as('customer'))
      .send({
        customerName: 'عميل تجريبي', phone: '771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير قرب الجامعة', notes,
        items: [{
          productId: 'prod-basmati-rice',
          variantId: 'var-rice-5kg', quantity: 1,
        }],
        paymentMethod: 'cod',
      }).expect(201);
    return res.body.data;
  }
  const patchNote = (id: string, role: string, body: unknown) =>
    http().patch(`/customer/orders/${id}/delivery-note`)
      .set(as(role)).send(body as object);

  it('edits and clears before dispatch, resend has no second audit', async () => {
    const order = await createOrder();
    const edited = await patchNote(order.id, 'customer', {
      note: '  البوابة الخلفية، اتصل عند الوصول  ',
    }).expect(200);
    expect(edited.body.data).toMatchObject({
      orderId: order.id,
      note: 'البوابة الخلفية، اتصل عند الوصول',
      alreadyApplied: false,
    });
    expect(edited.body.data.deliveryNoteUpdatedAt).toBeTruthy();

    const again = await patchNote(order.id, 'customer', {
      note: 'البوابة الخلفية، اتصل عند الوصول',
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_note_changed' },
    })).toBe(1);

    // الإدارة ترى الملاحظة الحالية، والبائع لا يراها
    // (إخفاء خصوصية قائم في عرض طلباته).
    const adminOrders = await http().get('/admin/orders')
      .set(as('admin')).expect(200);
    const adminOrder = adminOrders.body.data
      .find((o: { id: string }) => o.id === order.id);
    expect(adminOrder.notes)
      .toBe('البوابة الخلفية، اتصل عند الوصول');
    expect(adminOrder.deliveryNoteUpdatedAt).toBeTruthy();
    const sellerOrders = await http().get('/seller/orders')
      .set(as('seller')).expect(200);
    expect(sellerOrders.body.data[0].notes).toBeUndefined();

    const cleared = await patchNote(order.id, 'customer', {
      note: null,
    }).expect(200);
    expect(cleared.body.data.note).toBeNull();
    const clearedAgain = await patchNote(order.id, 'customer', {
      note: '   ',
    }).expect(200);
    expect(clearedAgain.body.data.alreadyApplied).toBe(true);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_note_changed' },
    })).toBe(2);
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.notes).toBeNull();
    expect(row.deliveryNoteUpdatedAt).not.toBeNull();
  });

  it('isolates owner, rejects wrong roles, strict body, bounds and lock', async () => {
    const order = await createOrder();
    await patchNote(order.id, 'customer2', { note: 'غيري' })
      .expect(404);
    await patchNote('missing-order', 'customer', { note: 'x' })
      .expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await patchNote(order.id, role, { note: 'x' }).expect(403);
    }
    await http().patch(`/customer/orders/${order.id}/delivery-note`)
      .send({ note: 'x' }).expect(401);
    await patchNote(order.id, 'customer', {}).expect(400);
    await patchNote(order.id, 'customer', {
      note: 'x', extra: 1,
    }).expect(400);
    await patchNote(order.id, 'customer', { note: 5 }).expect(400);
    await patchNote(order.id, 'customer', {
      note: 'a'.repeat(501),
    }).expect(400);
    await patchNote(order.id, 'customer', {
      note: '<b>html</b>',
    }).expect(400);
    const max = await patchNote(order.id, 'customer', {
      note: 'a'.repeat(500),
    }).expect(200);
    expect(max.body.data.note).toHaveLength(500);

    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    // قبل الاستلام ما يزال التعديل ممكناً ويصل للسائق.
    await patchNote(order.id, 'customer', {
      note: 'ملاحظة قبل الاستلام',
    }).expect(200);
    await http().post(`/driver/shipments/${assigned.body.data.id}/accept`)
      .set(as('driver')).expect(200);
    const shipment = await http()
      .get(`/driver/shipments/${assigned.body.data.id}`)
      .set(as('driver')).expect(200);
    expect(shipment.body.data.notes).toBe('ملاحظة قبل الاستلام');
    await http()
      .post(`/driver/shipments/${assigned.body.data.id}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    const locked = await patchNote(order.id, 'customer', {
      note: 'بعد الخروج',
    }).expect(409);
    expect(locked.body.code).toBe('DELIVERY_NOTE_LOCKED');
    // إعادة المطابقة بعد القفل عديمة الأثر لا خطأ.
    const same = await patchNote(order.id, 'customer', {
      note: 'ملاحظة قبل الاستلام',
    }).expect(200);
    expect(same.body.data.alreadyApplied).toBe(true);
  });

  it('concurrent identical edits produce one effect and one audit', async () => {
    const order = await createOrder();
    const results = await Promise.all([1, 2, 3].map(() =>
      patchNote(order.id, 'customer', { note: 'ملاحظة متزامنة' })));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyApplied))
      .toHaveLength(1);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_note_changed' },
    })).toBe(1);
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(row.notes).toBe('ملاحظة متزامنة');
  });

  it('audit trigger failure rolls back note, then retry succeeds', async () => {
    const order = await createOrder('الأصلية');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b154_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'delivery_note_changed' THEN
          RAISE EXCEPTION 'b154 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b154_fail_trigger BEFORE INSERT ON order_audit_log
      FOR EACH ROW EXECUTE FUNCTION b154_fail()`);
    try {
      const failed = await patchNote(order.id, 'customer', {
        note: 'لن تُحفظ',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(row.notes).toBe('الأصلية');
      expect(row.deliveryNoteUpdatedAt).toBeNull();
      expect(await prisma.orderAuditLog.count({
        where: { orderId: order.id, action: 'delivery_note_changed' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b154_fail_trigger ON order_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b154_fail()');
    }
    await patchNote(order.id, 'customer', { note: 'لن تُحفظ' })
      .expect(200);
    expect(await prisma.orderAuditLog.count({
      where: { orderId: order.id, action: 'delivery_note_changed' },
    })).toBe(1);
  });
});
