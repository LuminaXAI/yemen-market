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

/** الدفعة 155: بلاغ عائق توصيل من السائق ينشئ مهمة تشغيل. */
describe('Driver shipment issue report (batch 155)', () => {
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

  async function acceptedShipment() {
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
    const assigned = await http()
      .post(`/admin/orders/${order.body.data.id}/assign-driver`)
      .set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    return {
      order: order.body.data,
      shipmentId: assigned.body.data.id as string,
    };
  }
  const report = (id: string, role: string, body: unknown) =>
    http().post(`/driver/shipments/${id}/issue-report`)
      .set(as(role)).send(body as object);

  it('creates linked ops task, audits and admin notice; resend no duplicate', async () => {
    const { order, shipmentId } = await acceptedShipment();
    // قبل القبول مرفوض.
    await report(shipmentId, 'driver', {
      category: 'road_blocked', idempotencyKey: 'b155-key-0001',
    }).expect(409);
    await http().post(`/driver/shipments/${shipmentId}/accept`)
      .set(as('driver')).expect(200);
    const body = {
      category: 'package_damaged',
      note: 'الكيس ممزق من الطرف',
      idempotencyKey: 'b155-key-0001',
    };
    const created = await report(shipmentId, 'driver', body)
      .expect(201);
    expect(created.body.data).toMatchObject({
      shipmentId, orderId: order.id, category: 'package_damaged',
      priority: 'high', status: 'open', alreadyReported: false,
    });
    const task = await prisma.opsTask.findUniqueOrThrow({
      where: { id: created.body.data.taskId },
    });
    expect(task).toMatchObject({
      category: 'delivery', priority: 'high', status: 'open',
      entityType: 'order', entityId: order.id,
      entityRef: order.orderNumber, assignedToUserId: null,
      dueAt: null,
    });
    expect(task.description).toContain('الكيس ممزق');
    expect(await prisma.opsTaskAuditLog.count({
      where: { taskId: task.id, action: 'task_created' },
    })).toBe(1);
    const shipAudit = await prisma.shipmentAuditLog.findMany({
      where: { shipmentId, action: 'issue_reported' },
    });
    expect(shipAudit).toHaveLength(1);
    expect(shipAudit[0].reason).toBe('package_damaged');
    expect(JSON.stringify(shipAudit)).not.toContain('الكيس ممزق');
    const notices = await prisma.notification.findMany({
      where: { type: 'driver_shipment_issue' },
    });
    expect(notices.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(notices)).not.toContain('الكيس ممزق');
    expect(JSON.stringify(notices)).not.toContain('771234567');
    const shipment = await prisma.shipment.findUniqueOrThrow({
      where: { id: shipmentId },
    });
    expect(shipment.status).toBe('assigned');
    expect(shipment.codCollectedYer).toBe(0);

    const again = await report(shipmentId, 'driver', body)
      .expect(201);
    expect(again.body.data.taskId).toBe(task.id);
    expect(again.body.data.alreadyReported).toBe(true);
    expect(await prisma.opsTask.count({
      where: { category: 'delivery', entityId: order.id },
    })).toBe(1);
    await report(shipmentId, 'driver', {
      ...body, category: 'road_blocked',
    }).expect(409);
  });

  it('isolates driver, rejects roles, strict body and bounds', async () => {
    const { shipmentId } = await acceptedShipment();
    await http().post(`/driver/shipments/${shipmentId}/accept`)
      .set(as('driver')).expect(200);
    await report('missing-shipment', 'driver', {
      category: 'other', idempotencyKey: 'b155-key-0002',
    }).expect(404);
    for (const role of ['customer', 'seller', 'admin']) {
      await report(shipmentId, role, {
        category: 'other', idempotencyKey: 'b155-key-0002',
      }).expect(403);
    }
    await http().post(`/driver/shipments/${shipmentId}/issue-report`)
      .send({ category: 'other', idempotencyKey: 'b155-key-0002' })
      .expect(401);
    const badBodies: unknown[] = [
      {},
      { category: 'nope', idempotencyKey: 'b155-key-0002' },
      { category: 'other' },
      { category: 'other', idempotencyKey: 'short' },
      { category: 'other', idempotencyKey: 'b155-key-0002', x: 1 },
      { category: 'other', note: 5, idempotencyKey: 'b155-key-0002' },
      {
        category: 'other', note: 'a'.repeat(501),
        idempotencyKey: 'b155-key-0002',
      },
      {
        category: 'other', note: '<b>x</b>',
        idempotencyKey: 'b155-key-0002',
      },
      {
        category: 'other', note: 'اتصل 771234567',
        idempotencyKey: 'b155-key-0002',
      },
      {
        category: 'other', note: 'https://example.com',
        idempotencyKey: 'b155-key-0002',
      },
    ];
    for (const b of badBodies) {
      await report(shipmentId, 'driver', b).expect(400);
    }
    const ok = await report(shipmentId, 'driver', {
      category: 'address_unclear', note: 'a'.repeat(500),
      idempotencyKey: 'b155-key-0003',
    }).expect(201);
    expect(ok.body.data.priority).toBe('normal');
    expect(await prisma.opsTask.count()).toBe(1);
  });

  it('concurrent identical reports produce one task and one audit pair', async () => {
    const { shipmentId } = await acceptedShipment();
    await http().post(`/driver/shipments/${shipmentId}/accept`)
      .set(as('driver')).expect(200);
    const body = {
      category: 'vehicle_issue',
      idempotencyKey: 'b155-key-0004',
    };
    const results = await Promise.all([1, 2, 3].map(() =>
      report(shipmentId, 'driver', body)));
    for (const r of results) expect(r.status).toBe(201);
    expect(new Set(results.map((r) => r.body.data.taskId)).size)
      .toBe(1);
    expect(results.filter((r) => !r.body.data.alreadyReported))
      .toHaveLength(1);
    expect(await prisma.opsTask.count()).toBe(1);
    expect(await prisma.shipmentAuditLog.count({
      where: { shipmentId, action: 'issue_reported' },
    })).toBe(1);
    expect(await prisma.opsTaskAuditLog.count({
      where: { action: 'task_created' },
    })).toBe(1);
  });

  it('audit trigger failure rolls back task and notice, then retry succeeds', async () => {
    const { shipmentId } = await acceptedShipment();
    await http().post(`/driver/shipments/${shipmentId}/accept`)
      .set(as('driver')).expect(200);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b155_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'issue_reported' THEN
          RAISE EXCEPTION 'b155 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b155_fail_trigger BEFORE INSERT ON shipment_audit_log
      FOR EACH ROW EXECUTE FUNCTION b155_fail()`);
    const body = {
      category: 'road_blocked', note: 'شارع مغلق',
      idempotencyKey: 'b155-key-0005',
    };
    try {
      const failed = await report(shipmentId, 'driver', body);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.opsTask.count()).toBe(0);
      expect(await prisma.notification.count({
        where: { type: 'driver_shipment_issue' },
      })).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { eventType: 'driver_shipment_issue' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b155_fail_trigger ON shipment_audit_log');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b155_fail()');
    }
    const ok = await report(shipmentId, 'driver', body).expect(201);
    expect(ok.body.data.alreadyReported).toBe(false);
    expect(await prisma.opsTask.count()).toBe(1);
  });
});
