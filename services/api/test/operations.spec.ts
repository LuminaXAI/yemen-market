import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 14: تقارير تشغيل وإطلاق صنعاء ضد PostgreSQL معزول.
 * التجريبي مفصول عن الحقيقي، والمطابقة بمقارنة الدفتر، وقائمة
 * الإطلاق لا تُعلَّم جاهزة ببيانات تجريبية.
 */
describe('Operations dashboard and Sanaa launch checklist (batch 14)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customerToken: string;
  let sellerToken: string;
  let adminToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function createOrder(extra = {}) {
    const res = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 2 }],
      paymentMethod: 'cod', ...extra,
    }).expect(201);
    return res.body.data;
  }

  async function deliveredCodOrder() {
    const order = await createOrder();
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'preparing' }).expect(200);
    const assigned = await http().post(`/admin/orders/${order.id}/assign-driver`)
      .set(bearer(adminToken)).send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipment = assigned.body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(bearer(driverToken)).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(customerToken)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    return { order, shipment };
  }

  async function dashboard(query = '') {
    const res = await http().get(`/admin/reports/operations${query}`)
      .set(bearer(adminToken)).expect(200);
    return res.body.data;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
  });

  afterAll(async () => { await app.close(); });

  it('صلاحيات: إدارة فقط، وغيرها 403 وبلا دخول 401', async () => {
    await http().get('/admin/reports/operations').expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/reports/operations').set(bearer(token)).expect(403);
      await http().get('/admin/launch-checklist/sanaa').set(bearer(token)).expect(403);
      await http().patch('/admin/launch-checklist/sanaa/hosting')
        .set(bearer(token)).send({ status: 'ready', note: 'محاولة' }).expect(403);
    }
    const data = await dashboard();
    expect(data.orders.count).toBe(0);
    expect(data.catalog.sellersDemo).toBeGreaterThan(0);
    expect(data.catalog.sellersReal).toBe(0);
  });

  it('مؤشرات وفلاتر وفصل تجريبي عن حقيقي ومطابقة دفتر', async () => {
    const { order } = await deliveredCodOrder();
    await createOrder(); // طلب ثانٍ معلق
    const data = await dashboard();
    expect(data.orders.count).toBe(2);
    expect(data.orders.real.count).toBe(0);
    expect(data.orders.demoOrMixed.count).toBe(2);
    expect(data.orders.delivered.count).toBe(1);
    expect(data.orders.delivered.realCount).toBe(0);
    expect(data.orders.delivered.demoOrMixedCount).toBe(1);
    expect(data.cod.collectedYer).toBe(order.totalYer);
    expect(data.sellerFinance.payables).toBe(1);
    expect(data.reconciliation.allMatch).toBe(true);
    for (const line of data.reconciliation.lines) {
      expect(line.differenceYer).toBe(0);
    }
    // مطابقة مع تقرير COD القائم (نفس المصدر، لا رقم مكرر مختلف)
    const cod = await http().get('/admin/reports/cod')
      .set(bearer(adminToken)).expect(200);
    expect(cod.body.data.totals.collectedYer).toBe(data.cod.collectedYer);
    const finance = await http().get('/admin/reports/seller-settlements')
      .set(bearer(adminToken)).expect(200);
    expect(finance.body.data.totals.netPayableYer).toBe(data.sellerFinance.netYer);

    const sanaa = await dashboard('?governorate=sanaa-city&paymentMethod=cod');
    expect(sanaa.orders.count).toBe(2);
    const aden = await dashboard('?governorate=aden');
    expect(aden.orders.count).toBe(0);
    const seller = await dashboard('?sellerId=seller-alnoor-demo');
    expect(seller.orders.count).toBe(2);
    expect(seller.orders.grossItemsYer).toBeGreaterThan(0);
    const transfer = await dashboard('?paymentMethod=manual_transfer');
    expect(transfer.orders.count).toBe(0);
    const todayAden = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Aden', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const period = await dashboard(`?from=${todayAden}&to=${todayAden}`);
    expect(period.orders.count).toBe(2);
    const past = await dashboard('?from=2020-01-01&to=2020-01-02');
    expect(past.orders.count).toBe(0);

    await http().get('/admin/reports/operations?from=bad')
      .set(bearer(adminToken)).expect(400);
    await http().get('/admin/reports/operations?paymentMethod=card')
      .set(bearer(adminToken)).expect(400);
    await http().get('/admin/reports/operations?governorate=nope')
      .set(bearer(adminToken)).expect(400);
    await http().get('/admin/reports/operations?sellerId=nope')
      .set(bearer(adminToken)).expect(400);
    await http().get('/admin/reports/operations?unknown=1')
      .set(bearer(adminToken)).expect(400);
  });

  it('تنبيهات: عالق ومتأخر ونزاع قريب ومعتمد غير منفذ ومجمّد ومدين ومخزون', async () => {
    const { order } = await deliveredCodOrder();
    const stuck = await createOrder();
    const old = new Date(Date.now() - 30 * 3_600_000);
    await prisma.order.update({
      where: { id: stuck.id }, data: { updatedAt: old },
    });
    const payable = await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    });
    await prisma.sellerPayable.update({
      where: { id: payable.id },
      data: { frozenYer: payable.netYer, status: 'FROZEN' },
    });
    const disputeId = randomUUID();
    await prisma.dispute.create({
      data: {
        id: disputeId, orderId: order.id, customerId: 'user-demo-customer',
        sellerId: 'seller-alnoor-demo', payableId: payable.id,
        category: 'damaged', reason: 'تالف', description: 'وصل تالفاً',
        claimedAmountYer: payable.netYer, status: 'OPEN', frozenYer: payable.netYer,
        responseDueAt: new Date(Date.now() + 3_600_000),
      },
    });
    await prisma.refund.create({
      data: {
        id: randomUUID(), orderId: order.id, customerId: 'user-demo-customer',
        sellerId: 'seller-alnoor-demo', payableId: payable.id,
        disputeId, paymentMethod: 'cod', amountYer: 500,
        status: 'APPROVED', reason: 'استرداد معتمد للاختبار',
        createdByUserId: 'user-demo-admin',
        approvedByUserId: 'user-demo-admin', approvedAt: new Date(),
        approvalReason: 'اعتماد اختبار',
      },
    });
    await prisma.financialLedgerEntry.create({
      data: {
        id: randomUUID(), entryType: 'seller_debit_due',
        partyType: 'seller', partyId: 'seller-alnoor-demo',
        sellerId: 'seller-alnoor-demo', orderId: order.id,
        sellerPayableId: payable.id, amountYer: 700,
        idempotencyKey: `ops-test-debit-${randomUUID()}`,
      },
    });
    const data = await dashboard();
    const byKey = Object.fromEntries(
      data.alerts.map((a: { key: string }) => [a.key, a]));
    expect(byKey.stuck_orders.count).toBeGreaterThanOrEqual(1);
    expect(byKey.disputes_due_soon.count).toBe(1);
    expect(byKey.refunds_approved_unexecuted.count).toBe(1);
    expect(byKey.refunds_approved_unexecuted.amountYer).toBe(500);
    expect(byKey.frozen_payables.amountYer).toBe(payable.netYer);
    expect(byKey.seller_debt.count).toBe(1);
    expect(byKey.seller_debt.amountYer).toBe(700);
    expect(byKey.low_stock.count).toBeGreaterThanOrEqual(0);
    // كل تنبيه بعتبة موثقة وعينات محدودة
    for (const a of data.alerts) {
      expect(a.thresholdAr.length).toBeGreaterThan(3);
      expect(a.samples.length).toBeLessThanOrEqual(5);
    }
  });

  it('قائمة إطلاق: كلها ناقصة أولاً والتجريبي لا يجعلها جاهزة', async () => {
    const res = await http().get('/admin/launch-checklist/sanaa')
      .set(bearer(adminToken)).expect(200);
    const list = res.body.data;
    expect(list.totalCount).toBe(13);
    expect(list.readyCount).toBe(0);
    expect(list.launchReady).toBe(false);
    const sellers = list.items.find((i: { key: string }) => i.key === 'sellers');
    expect(sellers.demoCount).toBeGreaterThan(0);
    expect(sellers.realCount).toBe(0);
    expect(sellers.evidenceSatisfied).toBe(false);
    // دليل غير مستوفٍ: رفض حتى مع ملاحظة
    await http().patch('/admin/launch-checklist/sanaa/sellers')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'أقرّ الجاهزية' })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('CHECKLIST_EVIDENCE_MISSING'));
    await http().patch('/admin/launch-checklist/sanaa/delivery_fees')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'أقرّ الرسوم التجريبية' }).expect(409);
    await http().patch('/admin/launch-checklist/sanaa/transfer_accounts')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'أقرّ' }).expect(409);
    // بلا ملاحظة: رفض
    await http().patch('/admin/launch-checklist/sanaa/commission')
      .set(bearer(adminToken)).send({ status: 'ready' }).expect(400);
    // عمولة 0% بإقرار موثق: جاهز
    const commission = await http().patch('/admin/launch-checklist/sanaa/commission')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'أقرّ شهاب عمولة 0% للإطلاق التجريبي' })
      .expect(200);
    expect(commission.body.data.status).toBe('ready');
    // بند خارجي بإقرار ومرجع: جاهز، وتدقيقه محفوظ
    const hosting = await http().patch('/admin/launch-checklist/sanaa/hosting')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'مرجع إعداد خارجي موثق للاختبار' })
      .expect(200);
    expect(hosting.body.data.status).toBe('ready');
    const audit = await prisma.launchChecklistAuditLog.findMany({
      orderBy: { seq: 'asc' },
    });
    expect(audit.map((a) => a.itemKey)).toEqual(['commission', 'hosting']);
    expect(audit.every((a) => a.actorUserId === 'user-demo-admin')).toBe(true);
    // إعادة ناقصاً تُسقط الجاهزية وتبقي التدقيق
    await http().patch('/admin/launch-checklist/sanaa/hosting')
      .set(bearer(adminToken))
      .send({ status: 'missing', note: 'لم يكتمل الإعداد' }).expect(200);
    const after = await http().get('/admin/launch-checklist/sanaa')
      .set(bearer(adminToken)).expect(200);
    expect(after.body.data.readyCount).toBe(1);
    expect(await prisma.launchChecklistAuditLog.count()).toBe(3);
    await http().patch('/admin/launch-checklist/sanaa/nope')
      .set(bearer(adminToken)).send({ status: 'ready', note: 'x' }).expect(404);
  });

  it('تزامن قرار قائمة إطلاق: تدقيق كامل بلا فقدان', async () => {
    const [a, b] = await Promise.all([
      http().patch('/admin/launch-checklist/sanaa/commission')
        .set(bearer(adminToken))
        .send({ status: 'ready', note: 'قرار متزامن أول' }),
      http().patch('/admin/launch-checklist/sanaa/commission')
        .set(bearer(adminToken))
        .send({ status: 'missing', note: 'قرار متزامن ثانٍ' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const audit = await prisma.launchChecklistAuditLog.findMany({
      where: { itemKey: 'commission' }, orderBy: { seq: 'asc' },
    });
    expect(audit.length).toBe(2);
    const item = await prisma.launchChecklistItem.findUniqueOrThrow({
      where: { key: 'commission' },
    });
    expect(item.version).toBe(2);
    expect(item.status).toBe(audit[1].toStatus);
  });

  it('أدلة إطلاق صارمة: سائق معطّل/محذوف وسياسة افتراضية وعمولة مستقبلية لا تُحتسب (الدفعة 41)', async () => {
    const item = async (key: string) => {
      const res = await http().get('/admin/launch-checklist/sanaa')
        .set(bearer(adminToken)).expect(200);
      return res.body.data.items.find((i: { key: string }) => i.key === key);
    };
    // سائقان غير تجريبيين لكن حساباهما معطّل/محذوف: لا دليل.
    await prisma.user.createMany({
      data: [
        {
          id: 'user-test-driver-deactivated', phone: '+967770000201',
          nameAr: 'سائق اختبار معطّل', role: 'driver', isDemo: false,
          accountStatus: 'deactivated', deactivatedAt: new Date(),
        },
        {
          id: 'user-test-driver-deleted', phone: 'deleted:user-test-driver-deleted',
          nameAr: 'سائق اختبار محذوف', role: 'driver', isDemo: false,
          accountStatus: 'deleted', deletedAt: new Date(),
        },
      ],
    });
    expect(await item('drivers')).toMatchObject({
      realCount: 0, evidenceSatisfied: false, status: 'missing',
    });
    await http().patch('/admin/launch-checklist/sanaa/drivers')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'سائق معطّل لا يكفي' }).expect(409);
    await prisma.user.update({
      where: { id: 'user-test-driver-deactivated' },
      data: { accountStatus: 'active', deactivatedAt: null },
    });
    expect(await item('drivers')).toMatchObject({
      realCount: 1, evidenceSatisfied: true,
    });

    // سياسة مزروعة افتراضية لم تضبطها إدارة: لا دليل حتى ضبط فعلي.
    expect(await item('return_policy')).toMatchObject({
      evidenceSatisfied: false, status: 'missing',
    });
    await http().patch('/admin/launch-checklist/sanaa/return_policy')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'سياسة افتراضية لا تكفي' }).expect(409);
    await http().patch('/admin/after-sales/policy').set(bearer(adminToken))
      .send({
        disputeWindowDays: 7, returnWindowDays: 7, sellerResponseHours: 48,
        reason: 'ضبط سياسة إطلاق تجريبي للاختبار',
      }).expect(200);
    expect(await item('return_policy')).toMatchObject({
      evidenceSatisfied: true,
    });

    // عمولة سارية مستقبلاً فقط (والحالية منتهية): لا دليل الآن.
    await prisma.commissionRule.updateMany({
      where: { sellerId: null },
      data: { effectiveUntil: new Date(Date.now() - 3_600_000) },
    });
    await prisma.commissionRule.create({
      data: {
        id: 'commission-test-future', sellerId: null, percentBps: 500,
        fixedYer: 0, isActive: true,
        effectiveFrom: new Date(Date.now() + 30 * 86_400_000),
        effectiveUntil: null,
        assumptionNote: 'قاعدة اختبار مستقبلية',
      },
    });
    expect(await item('commission')).toMatchObject({
      evidenceSatisfied: false, status: 'missing',
    });
    await http().patch('/admin/launch-checklist/sanaa/commission')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'عمولة مستقبلية لا تكفي' }).expect(409);
    await prisma.commissionRule.create({
      data: {
        id: 'commission-test-current', sellerId: null, percentBps: 0,
        fixedYer: 0, isActive: true,
        effectiveFrom: new Date(Date.now() - 3_600_000),
        effectiveUntil: null,
        assumptionNote: 'قاعدة اختبار سارية صفرية',
      },
    });
    expect(await item('commission')).toMatchObject({
      evidenceSatisfied: true,
    });
  });

  it('انقطاع قاعدة فعلي: 503 صريح بلا أرقام، ثم تعافٍ', async () => {
    await deliveredCodOrder();
    // قطع فعلي: منع اتصالات جديدة بقاعدة الاختبار المعزولة وإنهاء
    // القائمة، لا مجرد فصل عميل يعيد الاتصال تلقائياً.
    const { Client } = await import('pg');
    const directUrl = process.env.DIRECT_URL as string;
    const dbName = new URL(directUrl).pathname.replace(/^\//, '');
    expect(dbName).toMatch(/^yemen_market_test/);
    const adminUrl = new URL(directUrl);
    adminUrl.pathname = '/postgres';
    const admin = new Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    try {
      await prisma.$disconnect();
      await admin.query(`ALTER DATABASE "${dbName}" ALLOW_CONNECTIONS false`);
      const res = await http().get('/admin/reports/operations')
        .set(bearer(adminToken));
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('DATABASE_UNAVAILABLE');
      expect(res.body.data).toBeUndefined();
    } finally {
      await admin.query(`ALTER DATABASE "${dbName}" ALLOW_CONNECTIONS true`);
      await admin.end();
      await prisma.$connect();
    }
    const data = await dashboard();
    expect(data.orders.count).toBe(1);
    expect(data.reconciliation.allMatch).toBe(true);
  });
});
