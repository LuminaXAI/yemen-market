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
describe('Seller preparation delay (batch 169)', () => {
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

  const sendDelay = (id: string, role: string, body: unknown) =>
    http().post(`/seller/suborders/${id}/preparation-delay`)
      .set(as(role)).send(body as object);

  it('records delay, audits without note, notifies customer admin driver, views hide note from customer', async () => {
    const { order, sub, shipmentId } = await assigned();
    const note = 'ملاحظة داخلية سرية';
    const res = await sendDelay(sub.id, 'seller', {
      minutes: 60, reasonCode: 'power_outage', note,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      suborderId: sub.id, minutes: 60,
      reasonCode: 'power_outage', note,
      preparationDelayCount: 1, alreadyRecorded: false,
    });
    const subView = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(subView.body.data.preparationDelayMinutes).toBe(60);
    expect(subView.body.data.preparationDelayNote).toBe(note);
    const custSub = await http().get(`/suborders/${sub.id}`)
      .set(as('customer')).expect(200);
    expect(custSub.body.data.preparationDelayMinutes).toBe(60);
    expect(custSub.body.data.preparationDelayNote).toBeNull();
    const orderView = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(orderView.body.data.preparationDelays).toHaveLength(1);
    expect(orderView.body.data.preparationDelays[0]).toMatchObject({
      minutes: 60, reasonCode: 'power_outage', count: 1,
    });
    expect(JSON.stringify(orderView.body.data))
      .not.toContain(note);
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.preparationDelays).toHaveLength(1);
    const audit = await prisma.invoiceAuditLog.findFirstOrThrow({
      where: {
        entityId: sub.id, action: 'suborder_preparation_delay',
      },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain(note);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'suborder_preparation_delay' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'customer', 'driver']);
    expect(JSON.stringify(outbox)).not.toContain(note);
    const again = await sendDelay(sub.id, 'seller', {
      minutes: 60, reasonCode: 'power_outage', note,
    }).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    expect(again.body.data.preparationDelayCount).toBe(1);
    const changed = await sendDelay(sub.id, 'seller', {
      minutes: 120, reasonCode: 'supplier_wait',
    }).expect(200);
    expect(changed.body.data).toMatchObject({
      minutes: 120, note: null,
      preparationDelayCount: 2, alreadyRecorded: false,
    });
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_preparation_delay',
      },
    })).toBe(2);
  });

  it('locks after packing, isolates owner, roles, strict body and limits', async () => {
    const { sub } = await assigned();
    await sendDelay('missing-sub', 'seller', {
      minutes: 30, reasonCode: 'other',
    }).expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await sendDelay(sub.id, role, {
        minutes: 30, reasonCode: 'other',
      }).expect(403);
    }
    await http()
      .post(`/seller/suborders/${sub.id}/preparation-delay`)
      .send({ minutes: 30, reasonCode: 'other' }).expect(401);
    const badBodies: unknown[] = [
      {}, { minutes: 45, reasonCode: 'other' },
      { minutes: '60', reasonCode: 'other' },
      { minutes: 60.5, reasonCode: 'other' },
      { minutes: 60, reasonCode: 'unknown' },
      { minutes: 60 },
      { minutes: 60, reasonCode: 'other', note: 5 },
      { minutes: 60, reasonCode: 'other', note: 'x'.repeat(301) },
      { minutes: 60, reasonCode: 'other', note: '<b>x</b>' },
      { minutes: 60, reasonCode: 'other', note: 'https://example.com' },
      { minutes: 60, reasonCode: 'other', note: 'اتصل 771234567' },
      { minutes: 60, reasonCode: 'other', x: 1 }, 'x',
    ];
    for (const b of badBodies) {
      await sendDelay(sub.id, 'seller', b).expect(400);
    }
    await http().post(`/seller/suborders/${sub.id}/pack`)
      .set(as('seller'))
      .send({ items: sub.items.map((i: { id: string; quantity: number }) => ({
        orderItemId: i.id, packedQuantity: i.quantity,
      })) }).expect(200);
    const locked = await sendDelay(sub.id, 'seller', {
      minutes: 30, reasonCode: 'other',
    }).expect(409);
    expect(locked.body.code).toBe('PREPARATION_DELAY_LOCKED');
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_preparation_delay',
      },
    })).toBe(0);
  });

  it('concurrent identical delays produce one effect and one audit', async () => {
    const { sub } = await assigned();
    const body = { minutes: 30, reasonCode: 'stock_check' };
    const results = await Promise.all([1, 2, 3].map(() =>
      sendDelay(sub.id, 'seller', body)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_preparation_delay',
      },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'suborder_preparation_delay' },
    })).toBe(3);
  });

  it('audit trigger failure rolls back delay and outbox, then succeeds', async () => {
    const { sub } = await assigned();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b169_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'suborder_preparation_delay' THEN
          RAISE EXCEPTION 'b169 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b169_fail_trigger BEFORE INSERT
      ON invoice_audit_log
      FOR EACH ROW EXECUTE FUNCTION b169_fail()`);
    try {
      const failed = await sendDelay(sub.id, 'seller', {
        minutes: 30, reasonCode: 'other',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.sellerSuborder.findUniqueOrThrow({
        where: { id: sub.id },
      });
      expect(row.preparationDelayMinutes).toBeNull();
      expect(row.preparationDelayCount).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'suborder_preparation_delay' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b169_fail_trigger ON invoice_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b169_fail()');
    }
    const ok = await sendDelay(sub.id, 'seller', {
      minutes: 30, reasonCode: 'other',
    }).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id, action: 'suborder_preparation_delay',
      },
    })).toBe(1);
  });
});
