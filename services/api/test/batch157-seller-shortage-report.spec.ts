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

/** الدفعة 157: بلاغ نقص عنصر من البائع قبل التعبئة. */
describe('Seller shortage report (batch 157)', () => {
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
  const report = (id: string, role: string, body: unknown) =>
    http().post(`/seller/suborders/${id}/shortage-report`)
      .set(as(role)).send(body as object);
  const bodyFor = (
    sub: { items: Array<{ id: string }> },
    key = 'shortage-key-157a',
  ) => ({
    items: [{ orderItemId: sub.items[0].id, availableQuantity: 1 }],
    note: 'وحدة تالفة في المخزن',
    idempotencyKey: key,
  });

  it('creates ops task, audits, notifies admin, resend no duplicate', async () => {
    const { order, sub } = await orderAndSuborder();
    const stockBefore = await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    });
    const res = await report(sub.id, 'seller', bodyFor(sub))
      .expect(201);
    expect(res.body.data).toMatchObject({
      suborderId: sub.id, orderId: order.id,
      priority: 'high', status: 'open', alreadyReported: false,
    });
    const task = await prisma.opsTask.findUniqueOrThrow({
      where: { id: res.body.data.taskId },
    });
    expect(task.category).toBe('operations');
    expect(task.description).toContain('مطلوب 2');
    expect(task.description).toContain('وحدة تالفة');
    expect(task.description).not.toContain('771234567');
    const view = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(view.body.data).toMatchObject({
      shortageItemCount: 1, shortageUnitCount: 1, packed: false,
    });
    expect(view.body.data.shortageReportedAt).toBeTruthy();
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_shortage_reported' },
    })).toBe(1);
    expect(await prisma.opsTaskAuditLog.count({
      where: { taskId: task.id, action: 'task_created' },
    })).toBe(1);
    const audit = await prisma.invoiceAuditLog.findFirstOrThrow({
      where: { entityId: sub.id, action: 'suborder_shortage_reported' },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain('وحدة تالفة');
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'seller_suborder_shortage' },
    });
    expect(outbox.length).toBeGreaterThan(0);
    expect(JSON.stringify(outbox.map((o) => o.payload)))
      .not.toContain('وحدة تالفة');
    // لا تغيير طلب أو مخزون.
    const orderRow = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }, select: { status: true },
    });
    expect(orderRow.status).toBe('preparing');
    const stockAfter = await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    });
    expect(stockAfter.stock).toBe(stockBefore.stock);
    // إعادة بالمفتاح نفسه: المهمة الأصلية بلا أثر ثانٍ.
    const again = await report(sub.id, 'seller', bodyFor(sub))
      .expect(201);
    expect(again.body.data.alreadyReported).toBe(true);
    expect(again.body.data.taskId).toBe(task.id);
    expect(await prisma.opsTask.count()).toBe(1);
    // مفتاح نفسه لبلاغ مختلف 409.
    await report(sub.id, 'seller', {
      items: [{ orderItemId: sub.items[0].id, availableQuantity: 0 }],
      idempotencyKey: 'shortage-key-157a',
    }).expect(409);
  });

  it('isolates seller, rejects roles, strict body and lock', async () => {
    const { order, sub } = await orderAndSuborder(false);
    const locked = await report(sub.id, 'seller', bodyFor(sub))
      .expect(409);
    expect(locked.body.code).toBe('SHORTAGE_REPORT_LOCKED');
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.id}/status`)
        .set(as('admin')).send({ status }).expect(200);
    }
    await report('missing-suborder', 'seller', bodyFor(sub))
      .expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await report(sub.id, role, bodyFor(sub)).expect(403);
    }
    await http().post(`/seller/suborders/${sub.id}/shortage-report`)
      .send(bodyFor(sub)).expect(401);
    const itemId = sub.items[0].id;
    const badBodies: unknown[] = [
      {}, { items: [], idempotencyKey: 'shortage-key-x1' },
      { items: 'x', idempotencyKey: 'shortage-key-x1' },
      { ...bodyFor(sub), x: 1 },
      {
        items: [{ orderItemId: itemId, availableQuantity: 1, x: 1 }],
        idempotencyKey: 'shortage-key-x1',
      },
      {
        items: [{ orderItemId: itemId, availableQuantity: 1.5 }],
        idempotencyKey: 'shortage-key-x1',
      },
      {
        items: [{ orderItemId: itemId, availableQuantity: -1 }],
        idempotencyKey: 'shortage-key-x1',
      },
      {
        items: [
          { orderItemId: itemId, availableQuantity: 1 },
          { orderItemId: itemId, availableQuantity: 0 },
        ],
        idempotencyKey: 'shortage-key-x1',
      },
      {
        items: [{ orderItemId: 'other-item', availableQuantity: 0 }],
        idempotencyKey: 'shortage-key-x1',
      },
      {
        items: [{ orderItemId: itemId, availableQuantity: 2 }],
        idempotencyKey: 'shortage-key-x1',
      },
      {
        items: [{ orderItemId: itemId, availableQuantity: 3 }],
        idempotencyKey: 'shortage-key-x1',
      },
      { ...bodyFor(sub), note: 'x'.repeat(501) },
      { ...bodyFor(sub), note: '<b>نقص</b>' },
      { ...bodyFor(sub), note: 'اتصل 771234567' },
      { ...bodyFor(sub), note: 'https://example.com' },
      { items: bodyFor(sub).items },
      { ...bodyFor(sub), idempotencyKey: 'short' },
    ];
    for (const b of badBodies) {
      await report(sub.id, 'seller', b).expect(400);
    }
    expect(await prisma.opsTask.count()).toBe(0);
    // بعد التعبئة مقفل.
    await http().post(`/seller/suborders/${sub.id}/pack`)
      .set(as('seller'))
      .send({
        items: [{ orderItemId: itemId, packedQuantity: 2 }],
      }).expect(200);
    await report(sub.id, 'seller', bodyFor(sub, 'shortage-key-157b'))
      .expect(409);
  });

  it('concurrent identical reports produce one task and one audit', async () => {
    const { sub } = await orderAndSuborder();
    const results = await Promise.all([1, 2, 3].map(() =>
      report(sub.id, 'seller', bodyFor(sub))));
    for (const r of results) expect(r.status).toBe(201);
    expect(results.filter((r) => !r.body.data.alreadyReported))
      .toHaveLength(1);
    expect(new Set(results.map((r) => r.body.data.taskId)).size)
      .toBe(1);
    expect(await prisma.opsTask.count()).toBe(1);
    expect(await prisma.invoiceAuditLog.count({
      where: { entityId: sub.id, action: 'suborder_shortage_reported' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back task and summary, then succeeds', async () => {
    const { sub } = await orderAndSuborder();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b157_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'suborder_shortage_reported' THEN
          RAISE EXCEPTION 'b157 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b157_fail_trigger BEFORE INSERT ON invoice_audit_log
      FOR EACH ROW EXECUTE FUNCTION b157_fail()`);
    try {
      const failed = await report(sub.id, 'seller', bodyFor(sub));
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.opsTask.count()).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'seller_suborder_shortage' },
      })).toBe(0);
      const row = await prisma.sellerSuborder.findUniqueOrThrow({
        where: { id: sub.id },
      });
      expect(row.shortageReportedAt).toBeNull();
      expect(row.shortageUnitCount).toBeNull();
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b157_fail_trigger ON invoice_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b157_fail()');
    }
    const ok = await report(sub.id, 'seller', bodyFor(sub))
      .expect(201);
    expect(ok.body.data.alreadyReported).toBe(false);
    expect(await prisma.opsTask.count()).toBe(1);
  });
});
