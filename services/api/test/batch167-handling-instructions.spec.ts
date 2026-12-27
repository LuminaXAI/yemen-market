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

/** الدفعة 167: تعليمات مناولة البائع لطرود فرعيه. */
describe('Seller handling instructions (batch 167)', () => {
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
  const setHandling = (id: string, role: string, body: unknown) =>
    http().post(`/seller/suborders/${id}/handling-instructions`)
      .set(as(role)).send(body as object);

  it('records codes, audits without note, notifies admin and driver, views aggregate', async () => {
    const { order, sub, shipmentId } = await assigned();
    const note = 'زجاج في الأعلى';
    const res = await setHandling(sub.id, 'seller', {
      codes: ['no_stack', 'fragile', 'keep_upright'], note,
    }).expect(200);
    expect(res.body.data).toMatchObject({
      suborderId: sub.id,
      codes: ['fragile', 'keep_upright', 'no_stack'],
      note, alreadyRecorded: false,
    });
    const subView = await http().get(`/suborders/${sub.id}`)
      .set(as('seller')).expect(200);
    expect(subView.body.data.handlingCodes)
      .toEqual(['fragile', 'keep_upright', 'no_stack']);
    expect(subView.body.data.handlingNote).toBe(note);
    const orderView = await http().get(`/orders/${order.id}`)
      .set(as('customer')).expect(200);
    expect(orderView.body.data.handlingInstructions).toHaveLength(1);
    expect(orderView.body.data.handlingInstructions[0].codes)
      .toContain('fragile');
    const driverView = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(driverView.body.data.handlingInstructions).toHaveLength(1);
    expect(driverView.body.data.handlingInstructions[0].note)
      .toBe(note);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id,
        action: 'suborder_handling_instructions',
      },
    })).toBe(1);
    const audit = await prisma.invoiceAuditLog.findFirstOrThrow({
      where: {
        entityId: sub.id,
        action: 'suborder_handling_instructions',
      },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain(note);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'suborder_handling_instructions' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'driver']);
    expect(JSON.stringify(outbox)).not.toContain(note);
    const again = await setHandling(sub.id, 'seller', {
      codes: ['keep_upright', 'fragile', 'no_stack'], note,
    }).expect(200);
    expect(again.body.data.alreadyRecorded).toBe(true);
    const changed = await setHandling(sub.id, 'seller', {
      codes: ['heavy'],
    }).expect(200);
    expect(changed.body.data).toMatchObject({
      codes: ['heavy'], note: null, alreadyRecorded: false,
    });
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id,
        action: 'suborder_handling_instructions',
      },
    })).toBe(2);
  });

  it('locks after pickup, isolates owner, roles, strict body and limits', async () => {
    const { sub, shipmentId } = await assigned();
    await setHandling('missing-sub', 'seller', {
      codes: ['fragile'],
    }).expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await setHandling(sub.id, role, {
        codes: ['fragile'],
      }).expect(403);
    }
    await http()
      .post(`/seller/suborders/${sub.id}/handling-instructions`)
      .send({ codes: ['fragile'] }).expect(401);
    const badBodies: unknown[] = [
      {}, { codes: [] }, { codes: 'fragile' },
      { codes: ['fragile', 'fragile'] },
      { codes: ['unknown'] }, { codes: [5] },
      { codes: ['fragile'], note: 5 },
      { codes: ['fragile'], note: 'x'.repeat(301) },
      { codes: ['fragile'], note: '<b>x</b>' },
      { codes: ['fragile'], note: 'https://example.com' },
      { codes: ['fragile'], note: 'اتصل 771234567' },
      { codes: ['fragile'], x: 1 }, 'x',
    ];
    for (const b of badBodies) {
      await setHandling(sub.id, 'seller', b).expect(400);
    }
    await http()
      .post(`/driver/shipments/${shipmentId}/transition`)
      .set(as('driver')).send({ status: 'picked_up' }).expect(200);
    const locked = await setHandling(sub.id, 'seller', {
      codes: ['fragile'],
    }).expect(409);
    expect(locked.body.code).toBe('HANDLING_LOCKED');
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id,
        action: 'suborder_handling_instructions',
      },
    })).toBe(0);
  });

  it('concurrent identical instructions produce one effect and one audit', async () => {
    const { sub } = await assigned();
    const body = { codes: ['cold_chain', 'fragile'] };
    const results = await Promise.all([1, 2, 3].map(() =>
      setHandling(sub.id, 'seller', body)));
    for (const r of results) expect(r.status).toBe(200);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id,
        action: 'suborder_handling_instructions',
      },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'suborder_handling_instructions' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back instructions and outbox, then succeeds', async () => {
    const { sub } = await assigned();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b167_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'suborder_handling_instructions' THEN
          RAISE EXCEPTION 'b167 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b167_fail_trigger BEFORE INSERT
      ON invoice_audit_log
      FOR EACH ROW EXECUTE FUNCTION b167_fail()`);
    try {
      const failed = await setHandling(sub.id, 'seller', {
        codes: ['fragile'],
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.sellerSuborder.findUniqueOrThrow({
        where: { id: sub.id },
      });
      expect(row.handlingCodes).toBeNull();
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'suborder_handling_instructions' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b167_fail_trigger ON invoice_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b167_fail()');
    }
    const ok = await setHandling(sub.id, 'seller', {
      codes: ['fragile'],
    }).expect(200);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.invoiceAuditLog.count({
      where: {
        entityId: sub.id,
        action: 'suborder_handling_instructions',
      },
    })).toBe(1);
  });
});
