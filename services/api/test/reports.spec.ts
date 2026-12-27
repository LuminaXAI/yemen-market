import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 28: تقارير بائع/سائق متقدمة ضد PostgreSQL معزول.
 * عزل متجر/سائق خادمي، فلاتر فترة عدن وفصل تجريبي/حقيقي، تصدير آمن
 * بلا بيانات عميل، مطابقة دفتر صريحة، وصلاحيات إدارة فرعية مصنّفة.
 */
describe('Seller and driver reports (batch 28)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customerToken: string;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
  let driverToken: string;
  let driver2Token: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function inviteAndLogin(phone: string, staffRole: string): Promise<string> {
    await http().post('/admin/staff/invite').set(bearer(adminToken))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` }).expect(200);
    return login(phone);
  }

  async function deliveredCodOrder() {
    const created = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 2 }],
      paymentMethod: 'cod',
    }).expect(201);
    const order = created.body.data;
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
    seller2Token = await login('770000006');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
    driver2Token = await login('770000007');
  });

  afterAll(async () => { await app.close(); });

  it('عزل أدوار: بلا دخول 401 وكل دور لغير مساره 403 وتجاوز هوية بالاستعلام مرفوض', async () => {
    await http().get('/seller/reports').expect(401);
    await http().get('/driver/reports').expect(401);
    await http().get('/admin/reports/sellers').expect(401);
    for (const token of [customerToken, driverToken, adminToken]) {
      await http().get('/seller/reports').set(bearer(token)).expect(403);
      await http().get('/seller/reports/export').set(bearer(token)).expect(403);
    }
    for (const token of [customerToken, sellerToken, adminToken]) {
      await http().get('/driver/reports').set(bearer(token)).expect(403);
      await http().get('/driver/reports/export').set(bearer(token)).expect(403);
    }
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/reports/sellers').set(bearer(token)).expect(403);
      await http().get('/admin/reports/drivers').set(bearer(token)).expect(403);
    }
    // بائع/سائق يحاولان فرض هوية غيرهما بالاستعلام: فلتر غير معروف 400.
    await http().get('/seller/reports?sellerId=seller-aden-demo')
      .set(bearer(sellerToken)).expect(400);
    await http().get('/seller/reports/export?sellerId=seller-aden-demo')
      .set(bearer(sellerToken)).expect(400);
    await http().get('/driver/reports?driverId=user-demo-driver-2')
      .set(bearer(driverToken)).expect(400);
    await http().get('/driver/reports/export?driverId=user-demo-driver-2')
      .set(bearer(driverToken)).expect(400);
  });

  it('تقرير بائع: مبيعات ومنتجات ومخزون ومستحقات ومطابقة وفصل تجريبي', async () => {
    const { order } = await deliveredCodOrder();
    const res = await http().get('/seller/reports').set(bearer(sellerToken)).expect(200);
    const data = res.body.data;
    expect(data.seller.id).toBe('seller-alnoor-demo');
    expect(data.seller.isDemo).toBe(true);
    expect(data.period.timezone).toBe('Asia/Aden');
    expect(data.sales.totals.orders).toBe(1);
    expect(data.sales.totals.deliveredOrders).toBe(1);
    expect(data.sales.totals.grossYer).toBe(order.subtotalYer);
    expect(data.sales.real.orders).toBe(0);
    expect(data.sales.demoOrMixed.orders).toBe(1);
    expect(data.sales.daily).toHaveLength(1);
    expect(data.sales.rows[0].isDemo).toBe(true);
    expect(JSON.stringify(data)).not.toContain('0771234567');
    expect(JSON.stringify(data)).not.toContain('عميل اختبار');
    const rice = data.products.rows.find((p: { productId: string }) => p.productId === 'prod-basmati-rice');
    expect(rice.soldQuantity).toBe(2);
    expect(rice.soldGrossYer).toBe(order.subtotalYer);
    expect(data.inventory.snapshotNoteAr).toContain('حالية');
    expect(data.payables.count).toBe(1);
    expect(data.payables.grossYer).toBe(order.subtotalYer);
    expect(data.payables.commissionYer).toBe(0);
    expect(data.reconciliation.allMatch).toBe(true);
    for (const line of data.reconciliation.lines) {
      expect(line.differenceYer).toBe(0);
    }
    // نطاق حقيقي: صفر صريح لا أرقام تجريبية متنكرة.
    const real = await http().get('/seller/reports?scope=real')
      .set(bearer(sellerToken)).expect(200);
    expect(real.body.data.sales.totals.orders).toBe(0);
    expect(real.body.data.payables.count).toBe(0);
    // بائع آخر لا يرى مبيعات هذا المتجر.
    const other = await http().get('/seller/reports').set(bearer(seller2Token)).expect(200);
    expect(other.body.data.seller.id).toBe('seller-aden-demo');
    expect(other.body.data.sales.totals.orders).toBe(0);
    expect(other.body.data.payables.count).toBe(0);
  });

  it('فلاتر فترة عدن: يوم الطلب داخل وخارجه خارج وفلاتر فاسدة 400', async () => {
    await deliveredCodOrder();
    const todayAden = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const inside = await http().get(`/seller/reports?from=${todayAden}&to=${todayAden}`)
      .set(bearer(sellerToken)).expect(200);
    expect(inside.body.data.sales.totals.orders).toBe(1);
    const outside = await http().get('/seller/reports?from=2020-01-01&to=2020-01-31')
      .set(bearer(sellerToken)).expect(200);
    expect(outside.body.data.sales.totals.orders).toBe(0);
    expect(outside.body.data.sales.daily).toHaveLength(0);
    await http().get('/seller/reports?from=2026-13-01').set(bearer(sellerToken)).expect(400);
    await http().get('/seller/reports?from=2026-02-01&to=2026-01-01')
      .set(bearer(sellerToken)).expect(400);
    await http().get('/seller/reports?from=2020-01-01&to=2022-01-01')
      .set(bearer(sellerToken)).expect(400);
    await http().get('/seller/reports?scope=everything').set(bearer(sellerToken)).expect(400);
    await http().get('/driver/reports?unknown=1').set(bearer(driverToken)).expect(400);
  });

  it('تقرير سائق: مهام وتحصيل ومطابقة وزمن من الحالات بلا موقع/مسافة', async () => {
    const { order } = await deliveredCodOrder();
    const res = await http().get('/driver/reports').set(bearer(driverToken)).expect(200);
    const data = res.body.data;
    expect(data.driver.id).toBe('user-demo-driver');
    expect(data.driver.isDemo).toBe(true);
    expect(data.tasks.totals.tasks).toBe(1);
    expect(data.tasks.totals.delivered).toBe(1);
    expect(data.tasks.real.tasks).toBe(0);
    expect(data.tasks.demoOrMixed.tasks).toBe(1);
    expect(data.cod.collectedYer).toBe(order.totalYer);
    expect(data.cod.unsettledCollectedYer).toBe(order.totalYer);
    expect(data.timing.deliveredWithTimestamps).toBe(1);
    expect(data.timing.averageMinutes).not.toBeNull();
    expect(JSON.stringify(data)).not.toMatch(/latitude|longitude|speed|distanceKm/);
    expect(data.reconciliation.allMatch).toBe(true);
    const other = await http().get('/driver/reports').set(bearer(driver2Token)).expect(200);
    expect(other.body.data.tasks.totals.tasks).toBe(0);
    expect(other.body.data.cod.collectedYer).toBe(0);
    const real = await http().get('/driver/reports?scope=real')
      .set(bearer(driverToken)).expect(200);
    expect(real.body.data.tasks.totals.tasks).toBe(0);
    expect(real.body.data.cod.collectedYer).toBe(0);
  });

  it('تصدير CSV/JSON آمن: حقن صيغ معالج وبلا بيانات عميل وأقسام/صيغ فاسدة 400', async () => {
    await deliveredCodOrder();
    // اسم منتج يبدأ بصيغة: يُصدَّر محمياً بعلامة اقتباس مفردة.
    await prisma.product.update({
      where: { id: 'prod-basmati-rice' },
      data: { nameAr: '=SUM(A1:A9) أرز' },
    });
    const csv = await http().get('/seller/reports/export?section=products&format=csv')
      .set(bearer(sellerToken)).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('attachment');
    expect(csv.headers['x-export-truncated']).toBe('false');
    expect(csv.text).toContain("'=SUM(A1:A9)");
    expect(csv.text).not.toContain('0771234567');
    const json = await http().get('/seller/reports/export?section=payables&format=json')
      .set(bearer(sellerToken)).expect(200);
    const parsed = JSON.parse(json.text);
    expect(parsed.section).toBe('payables');
    expect(parsed.rowCount).toBe(1);
    expect(parsed.truncated).toBe(false);
    expect(parsed.rows[0].is_demo).toBe(true);
    expect(json.text).not.toContain('0771234567');
    const driverCsv = await http().get('/driver/reports/export?section=collections')
      .set(bearer(driverToken)).expect(200);
    expect(driverCsv.text).toContain('amount_yer');
    expect(driverCsv.text).not.toContain('0771234567');
    await http().get('/seller/reports/export?section=customers')
      .set(bearer(sellerToken)).expect(400);
    await http().get('/seller/reports/export?format=xlsx')
      .set(bearer(sellerToken)).expect(400);
    await http().get('/driver/reports/export?section=sales')
      .set(bearer(driverToken)).expect(400);
  });

  it('إدارة: الكل وبفلتر وصلاحيات فرعية مصنّفة وتصدير أضيق من العرض', async () => {
    const { order } = await deliveredCodOrder();
    const all = await http().get('/admin/reports/sellers').set(bearer(adminToken)).expect(200);
    expect(all.body.data.mode).toBe('all');
    expect(all.body.data.totals.demoSellers).toBeGreaterThan(0);
    expect(all.body.data.totals.realSellers).toBe(0);
    expect(all.body.data.totals.grossYer).toBe(order.subtotalYer);
    expect(all.body.data.totals.realGrossYer).toBe(0);
    const single = await http().get('/admin/reports/sellers?sellerId=seller-alnoor-demo')
      .set(bearer(adminToken)).expect(200);
    expect(single.body.data.mode).toBe('single');
    expect(single.body.data.sales.totals.orders).toBe(1);
    await http().get('/admin/reports/sellers?sellerId=no-such-seller')
      .set(bearer(adminToken)).expect(404);
    const drivers = await http().get('/admin/reports/drivers').set(bearer(adminToken)).expect(200);
    expect(drivers.body.data.totals.collectedYer).toBe(order.totalYer);
    expect(drivers.body.data.totals.realDrivers).toBe(0);
    const oneDriver = await http().get('/admin/reports/drivers?driverId=user-demo-driver')
      .set(bearer(adminToken)).expect(200);
    expect(oneDriver.body.data.tasks.totals.delivered).toBe(1);
    await http().get('/admin/reports/drivers?driverId=user-demo-customer')
      .set(bearer(adminToken)).expect(404);

    const finance = await inviteAndLogin('770000201', 'finance');
    const operations = await inviteAndLogin('770000202', 'operations');
    const readonly = await inviteAndLogin('770000203', 'readonly');
    const reviewer = await inviteAndLogin('770000204', 'reviewer');
    const support = await inviteAndLogin('770000205', 'support');
    // عرض بائع: مالية وتقارير نعم، عمليات/مراجعة/دعم لا.
    await http().get('/admin/reports/sellers').set(bearer(finance)).expect(200);
    await http().get('/admin/reports/sellers').set(bearer(readonly)).expect(200);
    for (const token of [operations, reviewer, support]) {
      await http().get('/admin/reports/sellers').set(bearer(token)).expect(403);
    }
    // عرض سائق: عمليات ومالية وتقارير نعم، مراجعة/دعم لا.
    for (const token of [operations, finance, readonly]) {
      await http().get('/admin/reports/drivers').set(bearer(token)).expect(200);
    }
    for (const token of [reviewer, support]) {
      await http().get('/admin/reports/drivers').set(bearer(token)).expect(403);
    }
    // تصدير أضيق: تقارير وحدها لا تصدّر، مالية تصدّر بائعين، عمليات سائقين فقط.
    await http().get('/admin/reports/sellers/export').set(bearer(readonly)).expect(403);
    await http().get('/admin/reports/drivers/export').set(bearer(readonly)).expect(403);
    await http().get('/admin/reports/sellers/export').set(bearer(finance)).expect(200);
    await http().get('/admin/reports/sellers/export').set(bearer(operations)).expect(403);
    await http().get('/admin/reports/drivers/export').set(bearer(operations)).expect(200);
    await http().get('/admin/reports/drivers/export').set(bearer(reviewer)).expect(403);
  });

  it('مطابقة تكشف فرقاً صريحاً عند قيد دفتر بلا مستحق مقابل', async () => {
    const { order, shipment } = await deliveredCodOrder();
    await prisma.financialLedgerEntry.create({
      data: {
        id: 'ledger-report-diff-test',
        entryType: 'seller_gross_sale',
        partyType: 'seller',
        partyId: 'seller-alnoor-demo',
        sellerId: 'seller-alnoor-demo',
        orderId: order.id,
        shipmentId: shipment.id,
        amountYer: 12345,
        currency: 'YER',
        idempotencyKey: 'test:report-diff:1',
        metadata: { note: 'قيد اختبار كشف فرق' },
      },
    });
    const res = await http().get('/seller/reports').set(bearer(sellerToken)).expect(200);
    expect(res.body.data.reconciliation.allMatch).toBe(false);
    const gross = res.body.data.reconciliation.lines
      .find((l: { key: string }) => l.key === 'seller_gross');
    expect(gross.differenceYer).toBe(-12345);
    expect(gross.match).toBe(false);
  });

  it('طلب متعدد بائعين ومنتجات بلا ازدواج وفلاتر منتج/منطقة وتجميع وترقيم', async () => {
    const created = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [
        { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 },
        { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l', quantity: 1 },
      ],
      paymentMethod: 'cod',
    }).expect(201);
    const order = created.body.data;
    const seller1 = await http().get('/seller/reports').set(bearer(sellerToken)).expect(200);
    const seller2 = await http().get('/seller/reports').set(bearer(seller2Token)).expect(200);
    // كل بائع يرى عناصره فقط ومجموعهما = مجموع عناصر الطلب بلا ازدواج.
    expect(seller1.body.data.sales.totals.orders).toBe(1);
    expect(seller2.body.data.sales.totals.orders).toBe(1);
    expect(seller1.body.data.sales.totals.grossYer
      + seller2.body.data.sales.totals.grossYer).toBe(order.subtotalYer);
    const admin = await http().get('/admin/reports/sellers').set(bearer(adminToken)).expect(200);
    expect(admin.body.data.totals.grossYer).toBe(order.subtotalYer);
    expect(admin.body.data.rankingCriteriaAr).toContain('ترتيب البائعين');
    // فلاتر: منتج بائعي يمر، منتج بائع آخر 400، منطقة مطابقة/غير مطابقة.
    const byProduct = await http()
      .get('/seller/reports?productId=prod-basmati-rice&governorate=sanaa-city&district=al-tahrir')
      .set(bearer(sellerToken)).expect(200);
    expect(byProduct.body.data.sales.totals.orders).toBe(1);
    await http().get('/seller/reports?productId=prod-sunflower-oil')
      .set(bearer(sellerToken)).expect(400);
    const wrongDistrict = await http().get('/seller/reports?governorate=sanaa-city&district=al-sabeen')
      .set(bearer(sellerToken)).expect(200);
    expect(wrongDistrict.body.data.sales.totals.orders).toBe(0);
    await http().get('/seller/reports?governorate=nowhere').set(bearer(sellerToken)).expect(400);
    await http().get('/seller/reports?governorate=aden&district=al-tahrir')
      .set(bearer(sellerToken)).expect(400);
    // تجميع أسبوعي/شهري وترقيم صفحات وحدود فاسدة.
    for (const g of ['weekly', 'monthly']) {
      const r = await http().get(`/seller/reports?granularity=${g}`)
        .set(bearer(sellerToken)).expect(200);
      expect(r.body.data.sales.series.length).toBeGreaterThan(0);
    }
    await http().get('/seller/reports?granularity=hourly').set(bearer(sellerToken)).expect(400);
    const page = await http().get('/seller/reports?page=1&pageSize=1')
      .set(bearer(sellerToken)).expect(200);
    expect(page.body.data.sales.pagination.totalRows).toBe(1);
    await http().get('/seller/reports?pageSize=101').set(bearer(sellerToken)).expect(400);
    await http().get('/seller/reports?page=0').set(bearer(sellerToken)).expect(400);
  });

  it('PDF آمن وتدقيق وصول وتصدير بفاعل وفلاتر وصلاحية تدقيق للمالك فقط', async () => {
    await deliveredCodOrder();
    const pdf = await http().get('/seller/reports/export?section=sales&format=pdf')
      .set(bearer(sellerToken)).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    const pdfText = Buffer.isBuffer(pdf.body) ? pdf.body.toString('latin1') : pdf.text;
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfText).not.toContain('0771234567');
    await http().get('/admin/reports/sellers/export?format=pdf')
      .set(bearer(adminToken)).expect(200);
    const audit = await http().get('/admin/reports/audit?pageSize=50')
      .set(bearer(adminToken)).expect(200);
    const actions = audit.body.data.rows.map((r: { action: string }) => r.action);
    expect(actions).toContain('report_export');
    const exp = audit.body.data.rows.find(
      (r: { action: string; reportKind: string }) =>
        r.action === 'report_export' && r.reportKind.startsWith('seller'));
    expect(exp.actorRole).toBe('seller');
    expect(exp.filters.format).toBe('pdf');
    expect(JSON.stringify(audit.body.data)).not.toContain('0771234567');
    const finance = await inviteAndLogin('770000211', 'finance');
    await http().get('/admin/reports/audit').set(bearer(finance)).expect(403);
    await http().get('/admin/reports/audit').set(bearer(sellerToken)).expect(403);
  });

  it('استرداد جزئي وتسوية جزئية وديون وفروقات تحصيل عجز وزيادة', async () => {
    const { order, shipment } = await deliveredCodOrder();
    const payable = await prisma.sellerPayable.findFirstOrThrow({
      where: { sellerId: 'seller-alnoor-demo' },
    });
    // استرداد جزئي منفذ + تسوية جزئية مدفوعة بمرجع (سجلات اختبار معزولة).
    await prisma.dispute.create({
      data: {
        id: 'dispute-report-partial', orderId: order.id,
        customerId: 'user-demo-customer', sellerId: 'seller-alnoor-demo',
        category: 'damaged', reason: 'منتج تالف اختبار',
        description: 'منازعة اختبار استرداد جزئي', status: 'RESOLVED',
        outcome: 'customer', decisionReason: 'حسم اختبار جزئي',
        decidedByUserId: 'user-demo-admin', decidedAt: new Date(),
        responseDueAt: new Date(Date.now() + 86_400_000),
      },
    });
    await prisma.refund.create({
      data: {
        id: 'refund-report-partial', orderId: order.id,
        disputeId: 'dispute-report-partial',
        customerId: 'user-demo-customer', sellerId: 'seller-alnoor-demo',
        payableId: payable.id, paymentMethod: 'cod', amountYer: 1000,
        itemsAmountYer: 1000, status: 'EXECUTED', reason: 'استرداد جزئي اختبار',
        createdByUserId: 'user-demo-admin',
        approvedByUserId: 'user-demo-admin', approvedAt: new Date(),
        approvalReason: 'اعتماد اختبار جزئي',
        executedByUserId: 'user-demo-admin', executedAt: new Date(),
        executionMethod: 'cash', executionReason: 'تنفيذ اختبار جزئي',
        executionReference: 'REF-PARTIAL-1',
      },
    });
    const settlement = await prisma.sellerSettlement.create({
      data: {
        id: 'settlement-report-partial', sellerId: 'seller-alnoor-demo',
        status: 'PAID', grossYer: 2000, commissionYer: 0,
        netYer: 2000, createdByUserId: 'user-demo-admin',
        submittedByUserId: 'user-demo-admin', submittedAt: new Date(),
        approvedByUserId: 'user-demo-admin', approvedAt: new Date(),
        paidByUserId: 'user-demo-admin',
        paidAt: new Date(), payoutReference: 'PAY-PARTIAL-1',
        payoutReason: 'صرف جزئي اختبار',
      },
    });
    await prisma.sellerSettlementItem.create({
      data: {
        id: 'settlement-item-report-partial', settlementId: settlement.id,
        payableId: payable.id, grossYer: 2000, commissionYer: 0,
        netYer: 2000, amountYer: 2000, grossShareYer: 2000,
        commissionShareYer: 0, status: 'included',
      },
    });
    const seller = await http().get('/seller/reports').set(bearer(sellerToken)).expect(200);
    expect(seller.body.data.finance.refunds.executedYer).toBe(1000);
    expect(seller.body.data.settlements.paidYer).toBe(2000);
    expect(seller.body.data.finance.statement.settlements[0].payoutReference)
      .toBe('PAY-PARTIAL-1');
    expect(seller.body.data.sales.netSalesYer)
      .toBe(seller.body.data.sales.totals.deliveredGrossYer - 1000);
    // عجز: شحنة ثانية بتحصيل جزئي موثق ثم تسليم.
    const created2 = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
      paymentMethod: 'cod',
    }).expect(201);
    const order2 = created2.body.data;
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order2.id}/status`).set(bearer(sellerToken))
        .send({ status }).expect(200);
    }
    const assigned2 = await http().post(`/admin/orders/${order2.id}/assign-driver`)
      .set(bearer(adminToken)).send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipment2 = assigned2.body.data;
    await http().post(`/driver/shipments/${shipment2.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment2.id}/transition`)
        .set(bearer(driverToken)).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment2.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'partial', amountYer: order2.totalYer - 500, reason: 'نقص موثق اختبار' })
      .expect(201);
    const tracking2 = await http().get(`/orders/${order2.id}/tracking`)
      .set(bearer(customerToken)).expect(200);
    await http().post(`/driver/shipments/${shipment2.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking2.body.data.shipment.deliveryOtp }).expect(200);
    // الزيادة ممنوعة بقيد قاعدة shipments_cod_amounts_consistent
    // (محصّل <= مستحق) فتظهر صفراً صريحاً لا رقماً مخترعاً.
    await expect(prisma.shipment.update({
      where: { id: shipment.id },
      data: { codCollectedYer: order.totalYer + 300 },
    })).rejects.toThrow();
    const driver = await http().get('/driver/reports').set(bearer(driverToken)).expect(200);
    expect(driver.body.data.codDetail.shortfallYer).toBe(500);
    expect(driver.body.data.codDetail.overageYer).toBe(0);
    expect(driver.body.data.tasks.successRate.percent).toBe(100);
    expect(driver.body.data.regions[0].tasks).toBe(2);
    expect(driver.body.data.pickupWindow.deliveryWindowNoteAr).toContain('غير محسوب');
  });

  it('أداء عدد كبير موسوم: 1000 طلب منسوخ في قاعدة اختبار معزولة', async () => {
    const { order } = await deliveredCodOrder();
    await prisma.$executeRawUnsafe(`
      INSERT INTO orders (
        id, customer_id, order_number, customer_name, phone, governorate_code,
        district_code, address, payment_method, status, subtotal_yer,
        discount_yer, delivery_fee_yer, total_yer, currency, created_at, updated_at)
      SELECT 'perf-order-' || g, customer_id, 'YM-20261220-' || (10000 + g), customer_name, phone,
        governorate_code, district_code, address, payment_method, status,
        subtotal_yer, discount_yer, delivery_fee_yer, total_yer, currency,
        created_at, updated_at
      FROM orders, generate_series(1, 1000) AS g WHERE orders.id = '${order.id}'`);
    await prisma.$executeRawUnsafe(`
      INSERT INTO order_items (
        id, order_id, product_id, variant_id, seller_id, product_name_ar,
        product_name_en, variant_name_ar, variant_name_en, seller_name_ar,
        seller_name_en, quantity, unit_price_yer, line_total_yer, sort_order, created_at)
      SELECT 'perf-item-' || g, 'perf-order-' || g, product_id, variant_id,
        seller_id, product_name_ar, product_name_en, variant_name_ar,
        variant_name_en, seller_name_ar, seller_name_en, quantity,
        unit_price_yer, line_total_yer, sort_order, created_at
      FROM order_items, generate_series(1, 1000) AS g
      WHERE order_items.order_id = '${order.id}'`);
    const started = Date.now();
    const res = await http().get('/seller/reports?pageSize=5')
      .set(bearer(sellerToken)).expect(200);
    const elapsed = Date.now() - started;
    expect(res.body.data.sales.totals.orders).toBe(1001);
    expect(res.body.data.sales.pagination.totalRows).toBe(1001);
    expect(res.body.data.sales.rows).toHaveLength(5);
    expect(elapsed).toBeLessThan(10000);
  });
});
