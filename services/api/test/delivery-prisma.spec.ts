import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  DELIVERY_REPOSITORY,
  DeliveryRepository,
  NotificationDraft,
} from '../src/delivery/delivery.repository';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';

/**
 * DB-6: التوصيل وCOD والدفتر المالي والعمولة وOutbox في PostgreSQL.
 * تعمل ضد قاعدة PostgreSQL اختبار معزولة مُرحَّلة ومزروعة
 * (test/global-setup.js + setup-test-db.js) — DB-7.
 * تشمل تزامن تعيين/قبول/تحصيل/تسوية، مفاتيح عدم تكرار، حقن فشل
 * وقطع اتصال منتصف معاملة مالية، Outbox بلا ضياع/تكرار، إلغاء وإرجاع
 * وردّ عميل، وقيود قاعدة مباشرة. التنظيف في afterAll.
 */
const RUN = randomUUID().slice(0, 8).toUpperCase();

describe('Delivery/COD/financial/outbox in PostgreSQL (DB-6)', () => {
  jest.setTimeout(90_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: DeliveryRepository;
  let sellerToken: string;
  let adminToken: string;
  let driverToken: string;
  let driver2Token: string;
  const customerIds: string[] = [];
  const productIds: string[] = [];
  let phoneSeq = 0;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    await prisma.otpChallenge.deleteMany({ where: { phone: `+967${phone}` } });
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function newCustomer(): Promise<{ token: string; id: string }> {
    phoneSeq += 1;
    const phone = `7${String(
      20000000 + ((phoneSeq * 104729 + parseInt(RUN.slice(0, 6), 16)) % 79999999),
    )}`;
    const token = await login(phone);
    const me = await http().get('/auth/me').set(bearer(token)).expect(200);
    customerIds.push(me.body.data.id);
    return { token, id: me.body.data.id as string };
  }

  async function createProduct(stock = 20) {
    const sku = `DB6-${RUN}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send({
        sku,
        categoryId: 'cat-coffee-honey',
        nameAr: 'منتج اختبار DB-6',
        nameEn: 'DB-6 Test Product',
        descriptionAr: 'منتج اختبار توصيل وتحصيل',
        priceYer: 20000,
        status: 'published',
        variants: [
          {
            sku: `${sku}-V0`,
            nameAr: 'متغير أساسي',
            nameEn: 'Base variant',
            priceDeltaYer: 0,
            stock,
            attributes: {},
          },
        ],
        tags: ['db6'],
        images: [{ storageKey: 'products/db6/test.jpg', altAr: 'اختبار' }],
      })
      .expect(201);
    productIds.push(res.body.data.id);
    return res.body.data;
  }

  async function createOrder(customerToken: string, product: any) {
    const res = await http()
      .post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName: 'عميل اختبار',
        phone: '771234567',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير، عمارة 5',
        items: [{ productId: product.id, variantId: product.variants[0].id, quantity: 1 }],
        paymentMethod: 'cod',
      })
      .expect(201);
    return res.body.data;
  }

  async function prepare(orderId: string) {
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${orderId}/status`).set(bearer(adminToken)).send({ status }).expect(200);
    }
  }

  async function assign(orderId: string, driverUserId = 'user-demo-driver') {
    const res = await http()
      .post(`/admin/orders/${orderId}/assign-driver`)
      .set(bearer(adminToken))
      .send({ driverUserId })
      .expect(201);
    return res.body.data;
  }

  async function driveToArrived(shipmentId: string, token = driverToken) {
    await http().post(`/driver/shipments/${shipmentId}/accept`).set(bearer(token)).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipmentId}/transition`).set(bearer(token)).send({ status }).expect(200);
    }
  }

  async function trackingOtp(customerToken: string, orderId: string) {
    const res = await http().get(`/orders/${orderId}/tracking`).set(bearer(customerToken)).expect(200);
    return res.body.data.shipment.deliveryOtp as string;
  }

  async function stockOf(variantId: string) {
    const row = await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId },
      select: { stock: true },
    });
    return row.stock;
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    process.env.OUTBOX_WORKER_INTERVAL_MS = '0';
    delete process.env.OUTBOX_INLINE_PROCESSING;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
    repository = moduleRef.get(DELIVERY_REPOSITORY);
    sellerToken = await login('770000003');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
    driver2Token = await login('770000007');
  });

  afterAll(async () => {
    await prisma.commissionRule.deleteMany({
      where: { id: `db6-commission-${RUN.toLowerCase()}` },
    });
    for (const customerId of customerIds) {
      const orders = await prisma.order.findMany({
        where: { customerId },
        select: { id: true },
      });
      const orderIds = orders.map((o) => o.id);
      await prisma.financialLedgerEntry.deleteMany({
        where: { OR: [{ customerId }, { orderId: { in: orderIds } }] },
      });
      await prisma.outboxEvent.deleteMany({
        where: { OR: [{ recipientUserId: customerId }, { orderId: { in: orderIds } }] },
      });
      await prisma.notification.deleteMany({
        where: { OR: [{ userId: customerId }, { orderId: { in: orderIds } }] },
      });
      await prisma.sellerFinanceAuditLog.deleteMany({
        where: { payable: { orderId: { in: orderIds } } },
      });
      await prisma.sellerSettlementItem.deleteMany({
        where: { payable: { orderId: { in: orderIds } } },
      });
      await prisma.sellerPayable.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.codSettlement.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.codCollection.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.shipment.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.couponAuditLog.deleteMany({ where: { customerId } });
      await prisma.couponRedemption.deleteMany({ where: { customerId } });
      await prisma.idempotencyKey.deleteMany({ where: { customerId } });
      // الدفعة 44: فرعيات/فواتير الطلب Restrict حمايةً للتاريخ
      // المالي؛ تنظيف الاختبار يحذفها صراحة قبل الطلب.
      const batch44Orders = await prisma.order.findMany({
        where: { customerId }, select: { id: true },
      });
      const batch44OrderIds = batch44Orders.map((o) => o.id);
      await prisma.invoiceAuditLog.deleteMany({
        where: { invoice: { orderId: { in: batch44OrderIds } } },
      });
      await prisma.creditNote.deleteMany({
        where: { invoice: { orderId: { in: batch44OrderIds } } },
      });
      await prisma.invoiceLine.deleteMany({
        where: { invoice: { orderId: { in: batch44OrderIds } } },
      });
      await prisma.invoice.deleteMany({
        where: { orderId: { in: batch44OrderIds } },
      });
      await prisma.orderItem.updateMany({
        where: { orderId: { in: batch44OrderIds } },
        data: { suborderId: null },
      });
      await prisma.sellerSuborder.deleteMany({
        where: { orderId: { in: batch44OrderIds } },
      });
      await prisma.order.deleteMany({ where: { customerId } });
      await prisma.customerAddress.deleteMany({ where: { customerId } });
      await prisma.cartItem.deleteMany({ where: { customerId } });
      await prisma.cart.deleteMany({ where: { customerId } });
      await prisma.user.deleteMany({ where: { id: customerId } });
    }
    for (const id of productIds) {
      await prisma.cartItem.deleteMany({ where: { productId: id } });
      await prisma.orderItem.deleteMany({ where: { productId: id } });
      await prisma.stockMovement.deleteMany({ where: { productId: id } });
      await prisma.productImageAuditLog.deleteMany({ where: { productId: id } });
      await prisma.productImage.deleteMany({ where: { productId: id } });
      await prisma.product.deleteMany({ where: { id } });
    }
    await app.close();
  });

  it('full journey: strict transitions, audit, partial COD, commission ledger, settlement, outbox', async () => {
    const customer = await newCustomer();
    const product = await createProduct();
    const order = await createOrder(customer.token, product);
    expect(order.totalYer).toBe(21000);
    await prepare(order.id);

    await prisma.commissionRule.create({
      data: {
        id: `db6-commission-${RUN.toLowerCase()}`,
        sellerId: 'seller-alnoor-demo',
        percentBps: 1000,
        fixedYer: 0,
        isActive: true,
        effectiveFrom: new Date(Date.now() - 60_000),
        assumptionNote: 'DB-6 test rule only',
      },
    });
    try {
      const shipment = await assign(order.id);
      const row = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
      expect(row.deliveryOtpCiphertext).toMatch(/^v1\./);
      expect(row.deliveryOtpHash).toMatch(/^[0-9a-f]{64}$/);
      const otp = await trackingOtp(customer.token, order.id);
      expect(row.deliveryOtpCiphertext).not.toContain(otp);
      expect(JSON.stringify(shipment)).not.toContain(otp);

      await http().post(`/driver/shipments/${shipment.id}/transition`).set(bearer(driverToken))
        .send({ status: 'picked_up' }).expect(409);
      await driveToArrived(shipment.id);
      await http().post(`/driver/shipments/${shipment.id}/transition`).set(bearer(driverToken))
        .send({ status: 'on_the_way' }).expect(409);

      const partial = await http()
        .post(`/driver/shipments/${shipment.id}/cod-collection`)
        .set(bearer(driverToken))
        .send({
          outcome: 'partial',
          amountYer: 15000,
          reason: 'العميل دفع جزئياً وسيكمل عبر الإدارة',
          idempotencyKey: `db6-partial-${RUN.toLowerCase()}`,
        })
        .expect(201);
      expect(partial.body.data.shipment).toMatchObject({
        codDueYer: 21000,
        codCollectedYer: 15000,
        codOutstandingYer: 6000,
        codSettlementStatus: 'partially_collected',
      });
      await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(bearer(driverToken))
        .send({ outcome: 'full', amountYer: 7000 }).expect(400);

      const delivered = await http()
        .post(`/driver/shipments/${shipment.id}/deliver`)
        .set(bearer(driverToken))
        .send({ otp })
        .expect(200);
      expect(delivered.body.data.status).toBe('delivered');

      const audit = await prisma.shipmentAuditLog.findMany({
        where: { shipmentId: shipment.id },
        orderBy: { seq: 'asc' },
      });
      expect(audit.map((a) => a.action)).toEqual([
        'assigned',
        'assignment_accepted',
        'status_changed',
        'status_changed',
        'status_changed',
        'cod_partial',
        'delivered',
      ]);
      expect(audit[5]).toMatchObject({
        actorUserId: 'user-demo-driver',
        fromStatus: 'arrived',
        toStatus: 'arrived',
        reason: 'العميل دفع جزئياً وسيكمل عبر الإدارة',
      });

      const ledger = await prisma.financialLedgerEntry.findMany({
        where: { orderId: order.id },
        orderBy: { seq: 'asc' },
      });
      expect(ledger.map((e) => [e.entryType, e.amountYer])).toEqual([
        ['cod_collection', 15000],
        ['seller_gross_sale', 20000],
        ['platform_commission', 2000],
        ['seller_net_payable', 18000],
      ]);
      expect(ledger[2].metadata).toMatchObject({
        commissionRuleId: `db6-commission-${RUN.toLowerCase()}`,
        percentBps: 1000,
        grossYer: 20000,
      });

      const settled = await http()
        .post(`/admin/shipments/${shipment.id}/settle`)
        .set(bearer(adminToken))
        .send({ amountYer: 15000, idempotencyKey: `db6-settle-${RUN.toLowerCase()}` })
        .expect(200);
      expect(settled.body.data.codSettlementStatus).toBe('settled');
      expect(settled.body.data.settlement.amountYer).toBe(15000);

      const report = await http()
        .get('/admin/reports/financial?sellerId=seller-alnoor-demo&driverUserId=user-demo-driver')
        .set(bearer(adminToken))
        .expect(200);
      expect(report.body.data.reconciliation).toMatchObject({
        ledgerCollectedMatchesCollections: true,
        ledgerSettledMatchesSettlements: true,
        sellerNetMatchesGrossMinusCommission: true,
        deliveredTotalMatchesComponents: true,
      });
      expect(report.body.data.bySeller).toContainEqual(
        expect.objectContaining({ sellerId: 'seller-alnoor-demo', grossYer: 20000, commissionYer: 2000, netPayableYer: 18000 }),
      );

      const outbox = await prisma.outboxEvent.findMany({ where: { orderId: order.id } });
      expect(outbox.length).toBeGreaterThan(0);
      expect(outbox.every((e) => e.status === 'processed')).toBe(true);
      const notes = await prisma.notification.findMany({ where: { orderId: order.id } });
      expect(new Set(notes.map((n) => n.dedupeKey)).size).toBe(notes.length);
      expect(notes.some((n) => n.userId === customer.id && n.type === 'order_delivered')).toBe(true);
    } finally {
      await prisma.commissionRule.deleteMany({
        where: { id: `db6-commission-${RUN.toLowerCase()}` },
      });
    }
  });

  it('concurrent assignment, reassignment and accept: exactly one winner', async () => {
    const customer = await newCustomer();
    const product = await createProduct();
    const order = await createOrder(customer.token, product);
    await prepare(order.id);

    const assigns = await Promise.all([
      http().post(`/admin/orders/${order.id}/assign-driver`).set(bearer(adminToken)).send({ driverUserId: 'user-demo-driver' }),
      http().post(`/admin/orders/${order.id}/assign-driver`).set(bearer(adminToken)).send({ driverUserId: 'user-demo-driver-2' }),
    ]);
    expect(assigns.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.shipment.count({ where: { orderId: order.id } })).toBe(1);
    const first = assigns.find((r) => r.status === 201)!.body.data;
    const firstToken = first.driverUserId === 'user-demo-driver' ? driverToken : driver2Token;

    await http().post(`/driver/shipments/${first.id}/reject`).set(bearer(firstToken))
      .send({ reason: 'خارج منطقة عملي اليوم' }).expect(200);
    const reassigns = await Promise.all([
      http().post(`/admin/orders/${order.id}/assign-driver`).set(bearer(adminToken)).send({ driverUserId: 'user-demo-driver' }),
      http().post(`/admin/orders/${order.id}/assign-driver`).set(bearer(adminToken)).send({ driverUserId: 'user-demo-driver-2' }),
    ]);
    expect(reassigns.map((r) => r.status).sort()).toEqual([201, 409]);
    const active = await prisma.shipment.findMany({
      where: {
        orderId: order.id,
        assignmentStatus: { notIn: ['rejected', 'cancelled'] },
        status: { notIn: ['delivered', 'returned', 'cancelled'] },
      },
    });
    expect(active).toHaveLength(1);
    const winnerToken = active[0].driverUserId === 'user-demo-driver' ? driverToken : driver2Token;
    const accepts = await Promise.all([
      http().post(`/driver/shipments/${active[0].id}/accept`).set(bearer(winnerToken)),
      http().post(`/driver/shipments/${active[0].id}/accept`).set(bearer(winnerToken)),
    ]);
    expect(accepts.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.shipmentAuditLog.count({
        where: { shipmentId: active[0].id, action: 'assignment_accepted' },
      }),
    ).toBe(1);
  });

  it('concurrent collection/settlement and idempotency keys never duplicate money', async () => {
    const customer = await newCustomer();
    const product = await createProduct();
    const order = await createOrder(customer.token, product);
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);

    const partials = await Promise.all([
      http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(bearer(driverToken))
        .send({ outcome: 'partial', amountYer: 15000, reason: 'دفع جزئي أول موثق', idempotencyKey: `db6-race-a-${RUN.toLowerCase()}` }),
      http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(bearer(driverToken))
        .send({ outcome: 'partial', amountYer: 15000, reason: 'دفع جزئي ثان موثق', idempotencyKey: `db6-race-b-${RUN.toLowerCase()}` }),
    ]);
    expect(partials.map((r) => r.status).sort()).toEqual([201, 400]);
    let row = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    expect(row.codCollectedYer).toBe(15000);
    expect(await prisma.codCollection.count({ where: { shipmentId: shipment.id } })).toBe(1);

    const fullKey = `db6-full-${RUN.toLowerCase()}`;
    const fulls = await Promise.all([
      http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(bearer(driverToken))
        .send({ outcome: 'full', amountYer: 6000, idempotencyKey: fullKey }),
      http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(bearer(driverToken))
        .send({ outcome: 'full', amountYer: 6000, idempotencyKey: fullKey }),
    ]);
    expect(fulls.map((r) => r.status)).toEqual([201, 201]);
    expect(fulls[0].body.data.collection.id).toBe(fulls[1].body.data.collection.id);
    row = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    expect(row.codCollectedYer).toBe(21000);
    expect(await prisma.codCollection.count({ where: { shipmentId: shipment.id } })).toBe(2);
    expect(
      await prisma.financialLedgerEntry.count({
        where: { shipmentId: shipment.id, entryType: 'cod_collection' },
      }),
    ).toBe(2);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: 5000, idempotencyKey: fullKey }).expect(409);

    const settleKey = `db6-settle-race-${RUN.toLowerCase()}`;
    const settles = await Promise.all([
      http().post(`/admin/shipments/${shipment.id}/settle`).set(bearer(adminToken))
        .send({ amountYer: 21000, idempotencyKey: settleKey }),
      http().post(`/admin/shipments/${shipment.id}/settle`).set(bearer(adminToken))
        .send({ amountYer: 21000, idempotencyKey: settleKey }),
    ]);
    expect(settles.map((r) => r.status)).toEqual([200, 200]);
    expect(settles[0].body.data.settlement.id).toBe(settles[1].body.data.settlement.id);
    expect(await prisma.codSettlement.count({ where: { shipmentId: shipment.id } })).toBe(1);
    expect(
      await prisma.financialLedgerEntry.count({
        where: { shipmentId: shipment.id, entryType: 'cod_settlement' },
      }),
    ).toBe(1);
    await http().post(`/admin/shipments/${shipment.id}/settle`).set(bearer(adminToken))
      .send({ amountYer: 21000, idempotencyKey: `db6-settle-other-${RUN.toLowerCase()}` }).expect(409);
  });

  it('failure injection and DB disconnect mid-financial-transaction leave no partial effect; retry once', async () => {
    const customer = await newCustomer();
    const product = await createProduct();
    const order = await createOrder(customer.token, product);
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);

    const before = await repository.findShipmentById(shipment.id);
    expect(before).toBeTruthy();
    const draft: NotificationDraft = {
      id: randomUUID(),
      userId: customer.id,
      role: 'customer',
      type: 'cod_recorded',
      titleAr: 'سُجّل تحصيل نقدي لشحنة',
      titleEn: 'COD collection recorded',
      orderId: order.id,
      orderNumber: order.orderNumber,
      shipmentId: shipment.id,
      channel: 'in_app',
      fcmStatus: 'not_configured',
      dedupeKey: `outbox:db6-fail-${RUN.toLowerCase()}:${customer.id}:cod_recorded`,
      createdAt: new Date().toISOString(),
    };

    for (const hookPoint of [
      'afterShipmentWritten',
      'afterLedgerWritten',
      'beforeNotifications',
    ] as const) {
      const current = await repository.findShipmentById(shipment.id);
      const mutated = structuredClone(current!);
      const collection = {
        id: randomUUID(),
        shipmentId: shipment.id,
        orderId: order.id,
        driverUserId: 'user-demo-driver',
        outcome: 'partial' as const,
        amountYer: 5000,
        currency: 'YER' as const,
        reason: 'تحصيل جزئي لاختبار الفشل',
        recordedByUserId: 'user-demo-driver',
        recordedByRole: 'driver',
        idempotencyKey: `db6-fail-${hookPoint}-${RUN.toLowerCase()}`,
        createdAt: new Date().toISOString(),
      };
      mutated.codCollectedYer += 5000;
      mutated.codShortfallReason = collection.reason;
      mutated.codSettlementStatus = 'partially_collected';
      const entry = {
        action: 'cod_partial',
        actorUserId: 'user-demo-driver',
        actorRole: 'driver',
        fromStatus: mutated.status,
        toStatus: mutated.status,
        reason: collection.reason,
        at: new Date().toISOString(),
      };
      mutated.auditLog.push(entry);
      mutated.updatedAt = entry.at;
      await expect(
        repository.commit({
          operationId: randomUUID(),
          expectedVersion: current!.version,
          shipment: mutated,
          auditEntries: [entry],
          collection,
          notifications: [draft],
          testHooks: {
            [hookPoint]: () => {
              throw new Error(`injected failure at ${hookPoint}`);
            },
          },
        }),
      ).rejects.toThrow(`injected failure at ${hookPoint}`);
      const after = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
      expect(after.codCollectedYer).toBe(0);
      expect(after.version).toBe(before!.version);
      expect(await prisma.codCollection.count({ where: { shipmentId: shipment.id } })).toBe(0);
      expect(await prisma.financialLedgerEntry.count({ where: { shipmentId: shipment.id } })).toBe(0);
      expect(await prisma.outboxEvent.count({ where: { dedupeKey: draft.dedupeKey } })).toBe(0);
    }

    // قطع اتصال قاعدة فعلي على اتصال اختبار مخصص منتصف المعاملة.
    const appName = `db6-fail-${RUN.toLowerCase()}`;
    const baseUrl = process.env.DATABASE_URL as string;
    const dedicated = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}application_name=${appName}`,
      }),
    });
    const dedicatedRepo = new PrismaDeliveryRepository(
      dedicated as unknown as PrismaService,
    );
    try {
      const current = await repository.findShipmentById(shipment.id);
      const mutated = structuredClone(current!);
      const collection = {
        id: randomUUID(),
        shipmentId: shipment.id,
        orderId: order.id,
        driverUserId: 'user-demo-driver',
        outcome: 'full' as const,
        amountYer: 21000,
        currency: 'YER' as const,
        recordedByUserId: 'user-demo-driver',
        recordedByRole: 'driver',
        idempotencyKey: `db6-dbkill-${RUN.toLowerCase()}`,
        createdAt: new Date().toISOString(),
      };
      mutated.codCollectedYer = 21000;
      mutated.codSettlementStatus = 'collected';
      const entry = {
        action: 'cod_full',
        actorUserId: 'user-demo-driver',
        actorRole: 'driver',
        fromStatus: mutated.status,
        toStatus: mutated.status,
        at: new Date().toISOString(),
      };
      mutated.auditLog.push(entry);
      mutated.updatedAt = entry.at;
      await expect(
        dedicatedRepo.commit({
          operationId: randomUUID(),
          expectedVersion: current!.version,
          shipment: mutated,
          auditEntries: [entry],
          collection,
          notifications: [draft],
          testHooks: {
            afterLedgerWritten: async () => {
              await prisma.$queryRaw`
                SELECT pg_terminate_backend(pid)
                FROM pg_stat_activity
                WHERE application_name = ${appName}
                  AND pid <> pg_backend_pid()`;
            },
          },
        }),
      ).rejects.toThrow();
    } finally {
      await dedicated.$disconnect().catch(() => undefined);
    }
    expect(await prisma.codCollection.count({ where: { shipmentId: shipment.id } })).toBe(0);
    expect(await prisma.financialLedgerEntry.count({ where: { shipmentId: shipment.id } })).toBe(0);
    expect((await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).codCollectedYer).toBe(0);

    const retry = await http()
      .post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: 21000, idempotencyKey: `db6-dbkill-${RUN.toLowerCase()}` })
      .expect(201);
    expect(retry.body.data.shipment.codCollectedYer).toBe(21000);
    expect(await prisma.codCollection.count({ where: { shipmentId: shipment.id } })).toBe(1);
    expect(
      await prisma.financialLedgerEntry.count({
        where: { shipmentId: shipment.id, entryType: 'cod_collection' },
      }),
    ).toBe(1);
  });

  it('outbox survives stop before processing and concurrent workers create one notification', async () => {
    const customer = await newCustomer();
    const product = await createProduct();
    const order = await createOrder(customer.token, product);
    await prepare(order.id);
    process.env.OUTBOX_INLINE_PROCESSING = 'false';
    let shipment: any;
    try {
      shipment = await assign(order.id);
    } finally {
      delete process.env.OUTBOX_INLINE_PROCESSING;
    }
    const pending = await prisma.outboxEvent.findMany({
      where: { orderId: order.id, status: 'pending' },
    });
    expect(pending.length).toBeGreaterThan(0);
    expect(await prisma.notification.count({ where: { orderId: order.id } })).toBe(0);

    const workerA = new PrismaDeliveryRepository(prisma);
    const workerB = new PrismaDeliveryRepository(prisma);
    await Promise.all([
      workerA.processOutbox({ limit: 50, workerId: 'db6-worker-a', nowMs: Date.now() }),
      workerB.processOutbox({ limit: 50, workerId: 'db6-worker-b', nowMs: Date.now() }),
    ]);
    const notes = await prisma.notification.findMany({ where: { orderId: order.id } });
    expect(notes).toHaveLength(pending.length);
    expect(new Set(notes.map((n) => n.dedupeKey)).size).toBe(notes.length);
    expect(
      await prisma.outboxEvent.count({ where: { orderId: order.id, status: 'pending' } }),
    ).toBe(0);

    // حدث جديد بلا معالجة فورية، ثم تطبيق جديد (إعادة تشغيل خادم)
    // يعالجه عند الإقلاع مرة واحدة.
    process.env.OUTBOX_INLINE_PROCESSING = 'false';
    try {
      await http().post(`/driver/shipments/${shipment.id}/accept`).set(bearer(driverToken)).expect(200);
    } finally {
      delete process.env.OUTBOX_INLINE_PROCESSING;
    }
    expect(
      await prisma.outboxEvent.count({ where: { orderId: order.id, status: 'pending' } }),
    ).toBeGreaterThan(0);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const restarted = moduleRef.createNestApplication();
    await restarted.init();
    try {
      expect(
        await prisma.outboxEvent.count({ where: { orderId: order.id, status: 'pending' } }),
      ).toBe(0);
      const acceptedNotes = await prisma.notification.findMany({
        where: { orderId: order.id, type: 'assignment_accepted' },
      });
      expect(acceptedNotes).toHaveLength(1);
    } finally {
      await restarted.close();
    }
  });

  it('cancellation cancels active shipment, restores stock, notifies via outbox, no financial mutation', async () => {
    const customer = await newCustomer();
    const product = await createProduct(5);
    const variant = product.variants[0];
    const order = await createOrder(customer.token, product);
    expect(await stockOf(variant.id)).toBe(4);
    await prepare(order.id);
    const shipment = await assign(order.id);
    await http().post(`/driver/shipments/${shipment.id}/accept`).set(bearer(driverToken)).expect(200);

    await http().post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).expect(200);
    expect(await stockOf(variant.id)).toBe(5);
    const row = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    expect(row).toMatchObject({ status: 'cancelled', assignmentStatus: 'cancelled' });
    expect(
      await prisma.shipmentAuditLog.count({
        where: { shipmentId: shipment.id, action: 'order_cancelled' },
      }),
    ).toBe(1);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(bearer(driverToken))
      .send({ status: 'picked_up' }).expect(409);
    expect(await prisma.financialLedgerEntry.count({ where: { orderId: order.id } })).toBe(0);
    const cancelNotes = await prisma.notification.findMany({
      where: { orderId: order.id, type: 'order_cancelled' },
    });
    expect(cancelNotes.some((n) => n.userId === 'user-demo-driver')).toBe(true);
    expect(new Set(cancelNotes.map((n) => n.dedupeKey)).size).toBe(cancelNotes.length);
  });

  it('returned partial collection then cancellation creates refund-due reversal record without altering originals', async () => {
    const customer = await newCustomer();
    const product = await createProduct(5);
    const variant = product.variants[0];
    const order = await createOrder(customer.token, product);
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);
    const collected = await http()
      .post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({
        outcome: 'partial',
        amountYer: 8000,
        reason: 'دفع جزئي قبل تعذر التسليم',
        idempotencyKey: `db6-return-partial-${RUN.toLowerCase()}`,
      })
      .expect(201);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(bearer(driverToken))
      .send({ status: 'delivery_failed', reason: 'العميل غير موجود عند الوصول' }).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/transition`).set(bearer(driverToken))
      .send({ status: 'returned', reason: 'أعيد الطلب إلى البائع' }).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('preparing');

    await http().post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).expect(200);
    expect(await stockOf(variant.id)).toBe(5);
    const original = await prisma.codCollection.findUniqueOrThrow({
      where: { id: collected.body.data.collection.id },
    });
    expect(original.amountYer).toBe(8000);
    const refund = await prisma.financialLedgerEntry.findFirstOrThrow({
      where: { orderId: order.id, entryType: 'customer_refund_due' },
    });
    expect(refund).toMatchObject({ partyType: 'customer', partyId: customer.id, amountYer: 8000 });

    const settled = await http()
      .post(`/admin/shipments/${shipment.id}/settle`)
      .set(bearer(adminToken))
      .send({ amountYer: 8000, idempotencyKey: `db6-return-settle-${RUN.toLowerCase()}` })
      .expect(200);
    expect(settled.body.data.settlement.amountYer).toBe(8000);
    expect((await prisma.codCollection.findUniqueOrThrow({ where: { id: original.id } })).amountYer).toBe(8000);
    const report = await http().get('/admin/reports/financial').set(bearer(adminToken)).expect(200);
    expect(report.body.data.totals.customerRefundDueYer).toBeGreaterThanOrEqual(8000);
    expect(report.body.data.reconciliation.ledgerCollectedMatchesCollections).toBe(true);
  });

  it('concurrent cancel vs pickup ends in one consistent state', async () => {
    const customer = await newCustomer();
    const product = await createProduct(5);
    const variant = product.variants[0];
    const order = await createOrder(customer.token, product);
    await prepare(order.id);
    const shipment = await assign(order.id);
    await http().post(`/driver/shipments/${shipment.id}/accept`).set(bearer(driverToken)).expect(200);

    const results = await Promise.all([
      http().post(`/orders/${order.id}/cancel`).set(bearer(customer.token)),
      http().post(`/driver/shipments/${shipment.id}/transition`).set(bearer(driverToken)).send({ status: 'picked_up' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const orderRow = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    const shipmentRow = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    if (orderRow.status === 'cancelled') {
      expect(shipmentRow.status).toBe('cancelled');
      expect(await stockOf(variant.id)).toBe(5);
    } else {
      expect(orderRow.status).toBe('out_for_delivery');
      expect(shipmentRow.status).toBe('picked_up');
      expect(await stockOf(variant.id)).toBe(4);
    }
  });

  it('database constraints reject duplicate active shipment, bad money, duplicate outbox/reversal and bad commission', async () => {
    const customer = await newCustomer();
    const product = await createProduct();
    const order = await createOrder(customer.token, product);
    await prepare(order.id);
    const shipment = await assign(order.id);
    const row = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });

    await expect(
      prisma.shipment.create({
        data: {
          id: randomUUID(),
          orderId: order.id,
          orderNumber: order.orderNumber,
          providerCode: 'manual',
          providerRef: `manual-${order.orderNumber}`,
          driverUserId: 'user-demo-driver-2',
          assignmentStatus: 'pending',
          status: 'assigned',
          statusTimestamps: { assigned: new Date().toISOString() },
          deliveryOtpHash: row.deliveryOtpHash,
          deliveryOtpCiphertext: row.deliveryOtpCiphertext,
          codDueYer: order.totalYer,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.codCollection.create({
        data: {
          id: randomUUID(),
          shipmentId: shipment.id,
          orderId: order.id,
          driverUserId: 'user-demo-driver',
          outcome: 'partial',
          amountYer: -1,
          reason: 'سبب موثق للاختبار',
          recordedByUserId: 'user-demo-driver',
          recordedByRole: 'driver',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.codSettlement.create({
        data: {
          id: randomUUID(),
          shipmentId: shipment.id,
          orderId: order.id,
          driverUserId: 'user-demo-driver',
          amountYer: 0,
          recordedByUserId: 'user-demo-admin',
          recordedByRole: 'admin',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.commissionRule.create({
        data: {
          id: `db6-bad-commission-${RUN.toLowerCase()}`,
          percentBps: 10001,
          effectiveFrom: new Date(),
        },
      }),
    ).rejects.toThrow();

    const event = await prisma.outboxEvent.findFirstOrThrow({ where: { orderId: order.id } });
    await expect(
      prisma.outboxEvent.create({
        data: {
          id: randomUUID(),
          aggregateType: 'shipment',
          aggregateId: shipment.id,
          eventType: event.eventType,
          recipientUserId: event.recipientUserId,
          recipientRole: event.recipientRole,
          orderId: order.id,
          shipmentId: shipment.id,
          dedupeKey: event.dedupeKey,
          payload: {},
        },
      }),
    ).rejects.toThrow();

    const original = await prisma.financialLedgerEntry.create({
      data: {
        id: randomUUID(),
        entryType: 'seller_gross_sale',
        partyType: 'seller',
        partyId: 'seller-alnoor-demo',
        sellerId: 'seller-alnoor-demo',
        customerId: customer.id,
        orderId: order.id,
        shipmentId: shipment.id,
        amountYer: 1000,
        idempotencyKey: `financial:db6-constraint-${RUN.toLowerCase()}:gross`,
        metadata: {},
      },
    });
    const reversalData = {
      entryType: 'reversal',
      partyType: 'seller',
      partyId: 'seller-alnoor-demo',
      sellerId: 'seller-alnoor-demo',
      customerId: customer.id,
      orderId: order.id,
      shipmentId: shipment.id,
      reversalOfId: original.id,
      amountYer: -1000,
      metadata: { originalEntryType: 'seller_gross_sale' },
    };
    await prisma.financialLedgerEntry.create({
      data: {
        ...reversalData,
        id: randomUUID(),
        idempotencyKey: `financial:db6-constraint-${RUN.toLowerCase()}:reversal`,
      },
    });
    await expect(
      prisma.financialLedgerEntry.create({
        data: {
          ...reversalData,
          id: randomUUID(),
          idempotencyKey: `financial:db6-constraint-${RUN.toLowerCase()}:reversal-2`,
        },
      }),
    ).rejects.toThrow();
  });

  it('shipment, collection, settlement, notification, outbox and ledger persist across app restart', async () => {
    const customer = await newCustomer();
    const product = await createProduct();
    const order = await createOrder(customer.token, product);
    await prepare(order.id);
    const shipment = await assign(order.id);
    await driveToArrived(shipment.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`).set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: 21000, idempotencyKey: `db6-persist-collect-${RUN.toLowerCase()}` })
      .expect(201);
    const otp = await trackingOtp(customer.token, order.id);
    await http().post(`/driver/shipments/${shipment.id}/deliver`).set(bearer(driverToken))
      .send({ otp }).expect(200);
    await http().post(`/admin/shipments/${shipment.id}/settle`).set(bearer(adminToken))
      .send({ amountYer: 21000, idempotencyKey: `db6-persist-settle-${RUN.toLowerCase()}` })
      .expect(200);

    await app.close();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
    repository = moduleRef.get(DELIVERY_REPOSITORY);
    adminToken = await login('770000004');
    const customerToken2 = await login(
      (await prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).phone.replace('+967', ''),
    );
    const tracked = await http().get(`/orders/${order.id}/tracking`).set(bearer(customerToken2)).expect(200);
    expect(tracked.body.data).toMatchObject({
      orderStatus: 'delivered',
      shipment: { status: 'delivered', codCollectedYer: 21000, codOutstandingYer: 0 },
    });
    expect(await prisma.codCollection.count({ where: { shipmentId: shipment.id } })).toBe(1);
    expect(await prisma.codSettlement.count({ where: { shipmentId: shipment.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { orderId: order.id } })).toBeGreaterThan(0);
    expect(
      await prisma.outboxEvent.count({ where: { orderId: order.id, status: 'processed' } }),
    ).toBeGreaterThan(0);
    expect(await prisma.financialLedgerEntry.count({ where: { orderId: order.id } })).toBeGreaterThanOrEqual(5);
    const report = await http().get('/admin/reports/cod?driverUserId=user-demo-driver').set(bearer(adminToken)).expect(200);
    expect(report.body.data.totals.collectedYer).toBeGreaterThanOrEqual(21000);
  });
});
