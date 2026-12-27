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
  driver2: '770000007',
};

/** الدفعة 163: سجل محاولة تواصل السائق بالعميل. */
describe('Driver contact attempt (batch 163)', () => {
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
    const res = await http()
      .post(`/admin/orders/${order.body.data.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    await http()
      .post(`/driver/shipments/${res.body.data.id}/accept`)
      .set(as('driver')).expect(200);
    return { order: order.body.data, shipmentId: res.body.data.id };
  }
  async function onTheWay() {
    const ctx = await assigned();
    for (const status of ['picked_up', 'on_the_way']) {
      await http()
        .post(`/driver/shipments/${ctx.shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    return ctx;
  }
  const attempt = (id: string, role: string, body: unknown) =>
    http().post(`/driver/shipments/${id}/contact-attempt`)
      .set(as(role)).send(body as object);

  it('records attempt, audits, notifies admin and customer, view counts, replay original', async () => {
    const { order, shipmentId } = await onTheWay();
    const body = {
      outcome: 'no_answer', idempotencyKey: 'contact-key-163-a',
    };
    const res = await attempt(shipmentId, 'driver', body).expect(201);
    expect(res.body.data).toMatchObject({
      shipmentId, orderId: order.id, outcome: 'no_answer',
      contactAttemptCount: 1, alreadyRecorded: false,
    });
    const view = await http()
      .get(`/driver/shipments/${shipmentId}`)
      .set(as('driver')).expect(200);
    expect(view.body.data.contactAttemptCount).toBe(1);
    expect(view.body.data.lastContactOutcome).toBe('no_answer');
    expect(view.body.data.lastContactAttemptAt).toBeTruthy();
    expect(view.body.data.status).toBe('on_the_way');
    expect(await prisma.shipmentAuditLog.count({
      where: {
        shipmentId, action: 'contact_attempt_recorded',
      },
    })).toBe(1);
    const outbox = await prisma.outboxEvent.findMany({
      where: { eventType: 'contact_attempt_recorded' },
    });
    expect(outbox.map((o) => o.recipientRole).sort())
      .toEqual(['admin', 'customer']);
    expect(JSON.stringify(outbox)).not.toContain('771234567');
    const again = await attempt(shipmentId, 'driver', body)
      .expect(201);
    expect(again.body.data.alreadyRecorded).toBe(true);
    expect(again.body.data.attemptId).toBe(res.body.data.attemptId);
    expect(await prisma.shipmentContactAttempt.count()).toBe(1);
    const reused = await attempt(shipmentId, 'driver', {
      outcome: 'busy', idempotencyKey: 'contact-key-163-a',
    }).expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const second = await attempt(shipmentId, 'driver', {
      outcome: 'answered_coming',
      idempotencyKey: 'contact-key-163-b',
    }).expect(201);
    expect(second.body.data.contactAttemptCount).toBe(2);
  });

  it('locks before dispatch, isolates driver, roles, strict body and limits', async () => {
    const { shipmentId } = await assigned();
    const locked = await attempt(shipmentId, 'driver', {
      outcome: 'no_answer', idempotencyKey: 'contact-key-163-c',
    }).expect(409);
    expect(locked.body.code).toBe('CONTACT_ATTEMPT_NOT_ALLOWED');
    for (const status of ['picked_up', 'on_the_way']) {
      await http()
        .post(`/driver/shipments/${shipmentId}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await attempt('missing-shipment', 'driver', {
      outcome: 'no_answer', idempotencyKey: 'contact-key-163-d',
    }).expect(404);
    await attempt(shipmentId, 'driver2', {
      outcome: 'no_answer', idempotencyKey: 'contact-key-163-e',
    }).expect(404);
    for (const role of ['customer', 'seller', 'admin']) {
      await attempt(shipmentId, role, {
        outcome: 'no_answer', idempotencyKey: 'contact-key-163-f',
      }).expect(403);
    }
    await http()
      .post(`/driver/shipments/${shipmentId}/contact-attempt`)
      .send({
        outcome: 'no_answer', idempotencyKey: 'contact-key-163-g',
      }).expect(401);
    const badBodies: unknown[] = [
      {}, { outcome: 'no_answer' },
      { outcome: 'called', idempotencyKey: 'contact-key-163-h' },
      { outcome: 5, idempotencyKey: 'contact-key-163-h' },
      { outcome: 'busy', idempotencyKey: 'short' },
      { outcome: 'busy', idempotencyKey: 'contact-key-163-h', x: 1 },
      'x',
    ];
    for (const b of badBodies) {
      await attempt(shipmentId, 'driver', b).expect(400);
    }
    expect(await prisma.shipmentContactAttempt.count()).toBe(0);
  });

  it('concurrent identical attempts produce one record and one audit', async () => {
    const { shipmentId } = await onTheWay();
    const body = {
      outcome: 'unreachable', idempotencyKey: 'contact-key-163-i',
    };
    const results = await Promise.all([1, 2, 3].map(() =>
      attempt(shipmentId, 'driver', body)));
    for (const r of results) expect(r.status).toBe(201);
    expect(results.filter((r) => !r.body.data.alreadyRecorded))
      .toHaveLength(1);
    expect(new Set(results.map((r) => r.body.data.attemptId)).size)
      .toBe(1);
    expect(await prisma.shipmentContactAttempt.count()).toBe(1);
    expect(await prisma.shipmentAuditLog.count({
      where: {
        shipmentId, action: 'contact_attempt_recorded',
      },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'contact_attempt_recorded' },
    })).toBe(2);
  });

  it('audit trigger failure rolls back attempt and outbox, then succeeds', async () => {
    const { shipmentId } = await onTheWay();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b163_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'contact_attempt_recorded' THEN
          RAISE EXCEPTION 'b163 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b163_fail_trigger BEFORE INSERT
      ON shipment_audit_log
      FOR EACH ROW EXECUTE FUNCTION b163_fail()`);
    try {
      const failed = await attempt(shipmentId, 'driver', {
        outcome: 'busy', idempotencyKey: 'contact-key-163-j',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.shipmentContactAttempt.count()).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'contact_attempt_recorded' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b163_fail_trigger ON shipment_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b163_fail()');
    }
    const ok = await attempt(shipmentId, 'driver', {
      outcome: 'busy', idempotencyKey: 'contact-key-163-j',
    }).expect(201);
    expect(ok.body.data.alreadyRecorded).toBe(false);
    expect(await prisma.shipmentContactAttempt.count()).toBe(1);
  });
});
