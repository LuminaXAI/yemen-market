import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { SellerFinanceService } from '../src/seller-finance/seller-finance.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 12: تسويات البائعين ومستحقاتهم ضد PostgreSQL معزول.
 * العمولة 0% افتراض صريح؛ أي نسبة في الاختبار قرار إدارة اختباري
 * موسوم. لا تحويل مالي حقيقي: الصرف تسجيل بمرجع موثق فقط.
 */
const RUN = randomUUID().slice(0, 8).toLowerCase();
let receiptSeq = 0;

describe('Seller settlements (batch 12)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let finance: SellerFinanceService;
  let customerToken: string;
  let adminToken: string;
  let admin2Token: string;
  let admin3Token: string;
  let sellerToken: string;
  let seller2Token: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 };
  const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l', quantity: 1 };

  async function createOrder(items: unknown[], paymentMethod = 'cod', extra = {}) {
    const res = await http()
      .post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير، قرب الجامعة',
        items, paymentMethod, ...extra,
      })
      .expect(201);
    return res.body.data;
  }

  async function confirmPrepare(orderId: string, token = sellerToken) {
    await http().patch(`/orders/${orderId}/status`).set(bearer(token))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${orderId}/status`).set(bearer(token))
      .send({ status: 'preparing' }).expect(200);
  }

  async function assignAndMove(orderId: string) {
    const assigned = await http()
      .post(`/admin/orders/${orderId}/assign-driver`)
      .set(bearer(adminToken))
      .send({ driverUserId: 'user-demo-driver' })
      .expect(201);
    const shipment = assigned.body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(bearer(driverToken)).send({ status }).expect(200);
    }
    return shipment;
  }

  async function deliver(orderId: string, shipmentId: string) {
    const tracking = await http().get(`/orders/${orderId}/tracking`)
      .set(bearer(customerToken)).expect(200);
    await http().post(`/driver/shipments/${shipmentId}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp })
      .expect(200);
  }

  /** طلب COD مسلّم بتحصيل كامل قبل التسليم. */
  async function deliveredCodOrder(items: unknown[] = [RICE], sellerTok = sellerToken) {
    const order = await createOrder(items);
    await confirmPrepare(order.id, sellerTok);
    const shipment = await assignAndMove(order.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: order.totalYer })
      .expect(201);
    await deliver(order.id, shipment.id);
    return { order, shipment };
  }

  async function payables(token = adminToken, query = '') {
    const path = token === adminToken || token === admin2Token
      ? `/admin/seller-payables${query}` : `/seller/payables${query}`;
    const res = await http().get(path).set(bearer(token)).expect(200);
    return res.body.data as Record<string, unknown>[];
  }

  async function report() {
    const res = await http().get('/admin/reports/seller-settlements')
      .set(bearer(adminToken)).expect(200);
    return res.body.data;
  }

  function expectReconciled(data: { reconciliation: Record<string, boolean> }) {
    expect(Object.values(data.reconciliation).every(Boolean)).toBe(true);
  }

  async function createSettlement(body: Record<string, unknown>, token = adminToken, key?: string) {
    let req = http().post('/admin/seller-settlements').set(bearer(token));
    if (key) req = req.set('Idempotency-Key', key);
    const res = await req.send(body).expect(201);
    return res.body.data;
  }

  async function act(id: string, action: string, body: Record<string, unknown> = {}, token = adminToken, key?: string) {
    let req = http().post(`/admin/seller-settlements/${id}/${action}`).set(bearer(token));
    if (key) req = req.set('Idempotency-Key', key);
    const res = await req.send(body).expect(200);
    return res.body.data;
  }

  /** مسودة ← تقديم ← اعتماد (إدارة ثانية) ← صرف بمرجع. */
  async function settleAndPay(settlement: { id: string; netYer: number }) {
    await act(settlement.id, 'submit');
    await act(settlement.id, 'approve', { note: 'راجعت المستحقات والصافي' }, admin2Token);
    await act(settlement.id, 'process');
    return act(settlement.id, 'pay', {
      payoutReference: `PAYOUT-${RUN}-${settlement.id.slice(0, 6)}`,
      reason: 'صرف تسوية بائع بمرجع موثق',
      amountYer: settlement.netYer,
      currency: 'YER',
    }, admin3Token, `pay-${RUN}-${settlement.id.slice(0, 8)}`);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    finance = app.get(SellerFinanceService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    finance.testHooks = undefined;
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
    seller2Token = await login('770000006');
    await prisma.user.create({
      data: {
        id: 'user-test-admin-2', phone: '+967770000099',
        nameAr: 'إدارة اختبار ثانية', role: 'admin', adminRole: 'owner', adminStatus: 'active', isDemo: true,
      },
    });
    admin2Token = await login('770000099');
    // الدفعة 18: فصل ثلاثي — المعدّ لا يعتمد ولا يصرف، والمعتمِد لا
    // يصرف، فالصرف/التنفيذ لموظف مالية ثالث.
    await prisma.user.create({
      data: {
        id: 'user-test-admin-3', phone: '+967770000098',
        nameAr: 'مالية اختبار ثالثة', role: 'admin',
        adminRole: 'finance', adminStatus: 'active', isDemo: true,
      },
    });
    admin3Token = await login('770000098');
  });

  afterAll(async () => {
    await app.close();
  });

  it('رحلة COD: مستحق متاح بعد تسليم وتحصيل، دورة كاملة حتى صرف موثق ومطابقة', async () => {
    const { order } = await deliveredCodOrder();
    const rows = await payables();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sellerId: 'seller-alnoor-demo', orderId: order.id,
      paymentMethod: 'cod', grossYer: 9500, commissionYer: 0,
      netYer: 9500, paidYer: 0, heldYer: 0, remainingYer: 9500,
      status: 'AVAILABLE', commissionPercentBps: 0,
    });
    // عزل بائع: صاحب المستحق يراه، بائع آخر لا، وعميل ممنوع
    expect(await payables(sellerToken)).toHaveLength(1);
    expect(await payables(seller2Token)).toHaveLength(0);
    await http().get('/seller/payables').set(bearer(customerToken)).expect(403);
    await http().get('/admin/seller-payables').expect(401);

    const settlement = await createSettlement(
      { sellerId: 'seller-alnoor-demo', items: [{ payableId: rows[0].id }] },
      adminToken, `create-${RUN}-journey`,
    );
    expect(settlement).toMatchObject({ status: 'DRAFT', grossYer: 9500, commissionYer: 0, netYer: 9500 });
    // إعادة بنفس المفتاح ترجع الأصل بلا تسوية ثانية
    const replay = await createSettlement(
      { sellerId: 'seller-alnoor-demo', items: [{ payableId: rows[0].id }] },
      adminToken, `create-${RUN}-journey`,
    );
    expect(replay.id).toBe(settlement.id);
    expect(await prisma.sellerSettlement.count()).toBe(1);
    // محتجز الآن: تجميع ثانٍ بالمبلغ الكامل مرفوض
    expect((await payables())[0]).toMatchObject({ status: 'HELD', heldYer: 9500, remainingYer: 0 });
    await http().post('/admin/seller-settlements').set(bearer(adminToken))
      .send({ sellerId: 'seller-alnoor-demo', items: [{ payableId: rows[0].id }] })
      .expect(409);

    await act(settlement.id, 'submit');
    // فصل إعداد/اعتماد: المعدّ لا يعتمد متى وُجدت إدارة أخرى
    await http().post(`/admin/seller-settlements/${settlement.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(409)
      .expect((res) => expect(res.body.code).toBe('SETTLEMENT_SEPARATION_REQUIRED'));
    // بائع لا يعتمد تسويته
    await http().post(`/admin/seller-settlements/${settlement.id}/approve`)
      .set(bearer(sellerToken)).send({}).expect(403);
    const approved = await act(settlement.id, 'approve', { note: 'مطابق' }, admin2Token);
    expect(approved.status).toBe('APPROVED');
    expect(approved.paidAt).toBeNull();
    // اختلاف مبلغ أو عملة عند الصرف مرفوض
    await http().post(`/admin/seller-settlements/${settlement.id}/pay`)
      .set(bearer(adminToken))
      .send({ payoutReference: 'REF-1', reason: 'صرف', amountYer: 9000, currency: 'YER' })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('PAYOUT_AMOUNT_MISMATCH'));
    await http().post(`/admin/seller-settlements/${settlement.id}/pay`)
      .set(bearer(adminToken))
      .send({ payoutReference: 'REF-1', reason: 'صرف', amountYer: 9500, currency: 'USD' })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('PAYOUT_CURRENCY_MISMATCH'));
    // المعتمِد لا يصرف بنفسه
    await http().post(`/admin/seller-settlements/${settlement.id}/pay`)
      .set(bearer(admin2Token))
      .send({ payoutReference: 'REF-1', reason: 'صرف تسوية', amountYer: 9500, currency: 'YER' })
      .expect(409);
    await act(settlement.id, 'process');
    const paid = await act(settlement.id, 'pay', {
      payoutReference: `PAYOUT-${RUN}-1`, reason: 'صرف تسوية بائع',
      amountYer: 9500, currency: 'YER',
    }, admin3Token, `pay-${RUN}-journey`);
    expect(paid.status).toBe('PAID');
    expect(paid.payoutReference).toBe(`PAYOUT-${RUN}-1`);
    // دفع مرتين: نفس المفتاح replay، ومفتاح آخر تعارض
    const paidReplay = await act(settlement.id, 'pay', {
      payoutReference: `PAYOUT-${RUN}-1`, reason: 'صرف تسوية بائع',
      amountYer: 9500, currency: 'YER',
    }, admin3Token, `pay-${RUN}-journey`);
    expect(paidReplay.status).toBe('PAID');
    await http().post(`/admin/seller-settlements/${settlement.id}/pay`)
      .set(bearer(adminToken))
      .send({ payoutReference: 'REF-2', reason: 'صرف ثانٍ', amountYer: 9500, currency: 'YER' })
      .expect(409);
    expect(await prisma.financialLedgerEntry.count({
      where: { entryType: 'seller_payout_paid' },
    })).toBe(1);
    expect((await payables())[0]).toMatchObject({ status: 'PAID', paidYer: 9500, remainingYer: 0 });
    const data = await report();
    expect(data.totals).toMatchObject({
      grossSalesYer: 9500, commissionYer: 0, netPayableYer: 9500,
      paidYer: 9500, availableYer: 0, heldYer: 0, pendingYer: 0,
    });
    expect(data.totals.byMethod.cod.netYer).toBe(9500);
    expect(data.totals.byMethod.manualTransfer.netYer).toBe(0);
    expectReconciled(data);
    const notes = await prisma.notification.findMany({
      where: { type: 'seller_settlement_paid' },
    });
    expect(notes.length).toBeGreaterThanOrEqual(1);
  });

  it('تحويل معتمد وعدة بائعين في طلب واحد: مستحق لكل بائع منفصل عن COD', async () => {
    await http().post('/admin/manual-transfer/accounts').set(bearer(adminToken))
      .send({
        code: `test-bank-${RUN}`, providerNameAr: 'بنك اختباري تجريبي',
        providerNameEn: 'Demo Test Bank', accountHolderName: 'حساب اختباري',
        accountNumberDisplay: 'DEMO-TEST-001',
        instructionsAr: 'حساب اختباري موسوم، لا تحوّل إليه مالاً حقيقياً',
        instructionsEn: 'Labeled demo test account only',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201);
    const order = await createOrder([RICE, OIL], 'manual_transfer');
    expect(order.totalYer).toBe(14700);
    receiptSeq += 1;
    const file = await sharp({
      create: {
        width: 40 + receiptSeq, height: 30, channels: 3,
        background: { r: 20, g: 90, b: 140 },
      },
    }).png().toBuffer();
    const intent = await http()
      .post(`/orders/${order.id}/payment/receipt/upload-intent`)
      .set(bearer(customerToken))
      .send({
        declaredSizeBytes: file.length, declaredMimeType: 'image/png',
        declaredAmountYer: order.totalYer, senderName: 'عميل اختبار',
        transferReference: `REF-${RUN}-multi`,
      }).expect(201);
    await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(file).expect(200);
    const payment = (await http().get(`/orders/${order.id}/payment`)
      .set(bearer(customerToken)).expect(200)).body.data;
    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    await confirmPrepare(order.id);
    const shipment = await assignAndMove(order.id);
    expect(shipment.codDueYer).toBe(0);
    await deliver(order.id, shipment.id);

    const rows = await payables();
    expect(rows).toHaveLength(2);
    const bySeller = Object.fromEntries(rows.map((r) => [r.sellerId, r]));
    expect(bySeller['seller-alnoor-demo']).toMatchObject({
      paymentMethod: 'manual_transfer', grossYer: 9500, netYer: 9500, status: 'AVAILABLE',
    });
    expect(bySeller['seller-aden-demo']).toMatchObject({
      paymentMethod: 'manual_transfer', grossYer: 4200, netYer: 4200, status: 'AVAILABLE',
    });
    expect(await payables(sellerToken)).toHaveLength(1);
    expect(await payables(seller2Token)).toHaveLength(1);
    // تجميع بفترة لبائع واحد فقط
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const settlement = await createSettlement({
      sellerId: 'seller-aden-demo', periodFrom: from, periodTo: to,
    });
    expect(settlement.netYer).toBe(4200);
    expect(settlement.items).toHaveLength(1);
    const paid = await settleAndPay(settlement);
    expect(paid.status).toBe('PAID');
    const data = await report();
    expect(data.totals.byMethod.manualTransfer.netYer).toBe(13700);
    expect(data.totals.byMethod.cod.netYer).toBe(0);
    expect(data.totals.paidYer).toBe(4200);
    expect(data.totals.availableYer).toBe(9500);
    expect(data.perSeller).toHaveLength(2);
    expectReconciled(data);
    const statement = await http().get('/seller/finance/statement')
      .set(bearer(seller2Token)).expect(200);
    expect(statement.body.data.totals.paidYer).toBe(4200);
    expect(statement.body.data.payables).toHaveLength(1);
  });

  it('تسوية جزئية برصيد متبقٍ صحيح ثم إكماله، ورفض وإلغاء يحرّران المحتجز', async () => {
    await deliveredCodOrder();
    const [payable] = await payables();
    const first = await createSettlement({
      sellerId: 'seller-alnoor-demo',
      items: [{ payableId: payable.id, amountYer: 4000 }],
    });
    expect(first.netYer).toBe(4000);
    expect((await payables())[0]).toMatchObject({
      status: 'HELD', heldYer: 4000, remainingYer: 5500,
    });
    await settleAndPay(first);
    expect((await payables())[0]).toMatchObject({
      status: 'AVAILABLE', paidYer: 4000, heldYer: 0, remainingYer: 5500,
    });
    // تجاوز المتبقي مرفوض
    await http().post('/admin/seller-settlements').set(bearer(adminToken))
      .send({ sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id, amountYer: 5501 }] })
      .expect(409);
    const second = await createSettlement({
      sellerId: 'seller-alnoor-demo',
      items: [{ payableId: payable.id, amountYer: 5500 }],
    });
    await act(second.id, 'submit');
    const rejected = await act(second.id, 'reject',
      { reason: 'راجع كشف البائع أولاً' }, admin2Token);
    expect(rejected.status).toBe('REJECTED');
    expect((await payables())[0]).toMatchObject({ status: 'AVAILABLE', heldYer: 0, remainingYer: 5500 });
    const third = await createSettlement({
      sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id }],
    });
    const cancelled = await act(third.id, 'cancel', { reason: 'تأجيل الصرف لنهاية الأسبوع' });
    expect(cancelled.status).toBe('CANCELLED');
    expect((await payables())[0]).toMatchObject({ status: 'AVAILABLE', remainingYer: 5500 });
    const fourth = await createSettlement({
      sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id }],
    });
    await settleAndPay(fourth);
    expect((await payables())[0]).toMatchObject({ status: 'PAID', paidYer: 9500, remainingYer: 0 });
    expectReconciled(await report());
  });

  it('معلق عند تحصيل جزئي، ويُفعَّل باكتمال التحصيل بعد التسليم', async () => {
    const order = await createOrder([RICE]);
    await confirmPrepare(order.id);
    const shipment = await assignAndMove(order.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'partial', amountYer: 5000, reason: 'دفع العميل جزءاً ووعد بالباقي' })
      .expect(201);
    await deliver(order.id, shipment.id);
    expect((await payables())[0]).toMatchObject({ status: 'PENDING', netYer: 9500 });
    // المعلق لا يُجمَّع
    const [payable] = await payables();
    await http().post('/admin/seller-settlements').set(bearer(adminToken))
      .send({ sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id }] })
      .expect(409);
    const data = await report();
    expect(data.totals.pendingYer).toBe(9500);
    expect(data.totals.availableYer).toBe(0);
    // إكمال التحصيل بعد التسليم يفعّله
    await http().post(`/admin/shipments/${shipment.id}/cod-collection`)
      .set(bearer(adminToken))
      .send({ outcome: 'full', amountYer: order.totalYer - 5000 })
      .expect(201);
    expect((await payables())[0]).toMatchObject({ status: 'AVAILABLE' });
    expectReconciled(await report());
  });

  it('عمولة إدارة قابلة للتعديل بلقطة: القديم لا يتغير والجديد بالقاعدة الجديدة', async () => {
    await deliveredCodOrder();
    const rules = await http().get('/admin/commission-rules')
      .set(bearer(adminToken)).expect(200);
    expect(rules.body.data[0]).toMatchObject({ percentBps: 0, fixedYer: 0 });
    const created = await http().post('/admin/commission-rules')
      .set(bearer(adminToken))
      .send({
        percentBps: 1000, fixedYer: 0,
        reason: 'نسبة اختبارية موسومة للتجربة فقط',
      }).expect(201);
    expect(created.body.data.percentBps).toBe(1000);
    await deliveredCodOrder();
    const rows = await payables();
    expect(rows).toHaveLength(2);
    const sorted = [...rows].sort((a, b) =>
      String(a.deliveredAt).localeCompare(String(b.deliveredAt)));
    expect(sorted[0]).toMatchObject({ commissionYer: 0, netYer: 9500, commissionPercentBps: 0 });
    expect(sorted[1]).toMatchObject({ commissionYer: 950, netYer: 8550, commissionPercentBps: 1000 });
    const data = await report();
    expect(data.totals).toMatchObject({ grossSalesYer: 19000, commissionYer: 950, netPayableYer: 18050 });
    expectReconciled(data);
    // قاعدة بائع محدد تتقدم على العامة
    await http().post('/admin/commission-rules').set(bearer(adminToken))
      .send({
        sellerId: 'seller-alnoor-demo', percentBps: 500, fixedYer: 100,
        reason: 'عمولة بائع اختبارية موسومة',
      }).expect(201);
    await deliveredCodOrder();
    const third = (await payables()).find((r) => r.commissionPercentBps === 500);
    expect(third).toMatchObject({ commissionYer: 575, netYer: 8925, commissionFixedYer: 100 });
    expectReconciled(await report());
  });

  it('تزامن تجميع واعتماد وصرف: فائز واحد ولا طلب مرتين ولا دفع مرتين', async () => {
    await deliveredCodOrder();
    const [payable] = await payables();
    const body = { sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id }] };
    const creates = await Promise.all([
      http().post('/admin/seller-settlements').set(bearer(adminToken)).send(body),
      http().post('/admin/seller-settlements').set(bearer(admin2Token)).send(body),
    ]);
    expect(creates.map((r) => r.status).sort()).toEqual([201, 409]);
    const settlement = creates.find((r) => r.status === 201)!.body.data;
    expect(await prisma.sellerSettlement.count()).toBe(1);
    await act(settlement.id, 'submit');
    // الاعتماد المتزامن من الإدارتين: المنشئ يُمنع بفصل الأشخاص
    // والأخرى تفوز مرة واحدة فقط.
    const approves = await Promise.all([
      http().post(`/admin/seller-settlements/${settlement.id}/approve`)
        .set(bearer(adminToken)).send({}),
      http().post(`/admin/seller-settlements/${settlement.id}/approve`)
        .set(bearer(admin2Token)).send({}),
    ]);
    expect(approves.map((r) => r.status).sort()).toEqual([200, 409]);
    const payBody = {
      payoutReference: `PAYOUT-${RUN}-conc`, reason: 'صرف تسوية',
      amountYer: settlement.netYer, currency: 'YER',
    };
    const pays = await Promise.all([
      http().post(`/admin/seller-settlements/${settlement.id}/pay`)
        .set(bearer(admin3Token)).send(payBody),
      http().post(`/admin/seller-settlements/${settlement.id}/pay`)
        .set(bearer(admin3Token)).send(payBody),
    ]);
    expect(pays.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.financialLedgerEntry.count({
      where: { entryType: 'seller_payout_paid' },
    })).toBe(1);
    expectReconciled(await report());
  });

  it('استرداد بعد احتساب وقبل صرف يحرّر المحتجز ويعيد الاعتماد، وبعد صرف يخلق ديناً يُسدَّد', async () => {
    // طلبان تحويل: الأول يُسترد وهو محتجز، الثاني بعد صرفه
    await http().post('/admin/manual-transfer/accounts').set(bearer(adminToken))
      .send({
        code: `test-bank-${RUN}-refund`, providerNameAr: 'بنك اختباري تجريبي',
        providerNameEn: 'Demo Test Bank', accountHolderName: 'حساب اختباري',
        accountNumberDisplay: 'DEMO-TEST-002',
        instructionsAr: 'حساب اختباري موسوم، لا تحوّل إليه مالاً حقيقياً',
        instructionsEn: 'Labeled demo test account only',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201);
    async function deliveredManual() {
      const order = await createOrder([RICE], 'manual_transfer');
      receiptSeq += 1;
      const file = await sharp({
        create: {
          width: 50 + receiptSeq, height: 30, channels: 3,
          background: { r: 200, g: 60, b: 40 },
        },
      }).png().toBuffer();
      const intent = await http()
        .post(`/orders/${order.id}/payment/receipt/upload-intent`)
        .set(bearer(customerToken))
        .send({
          declaredSizeBytes: file.length, declaredMimeType: 'image/png',
          declaredAmountYer: order.totalYer, senderName: 'عميل اختبار',
          transferReference: `REF-${RUN}-${receiptSeq}`,
        }).expect(201);
      await http().put(intent.body.data.uploadUrl)
        .set('content-type', 'image/png').send(file).expect(200);
      const payment = (await http().get(`/orders/${order.id}/payment`)
        .set(bearer(customerToken)).expect(200)).body.data;
      await http().post(`/admin/payments/${payment.id}/start-review`)
        .set(bearer(adminToken)).send({}).expect(200);
      await http().post(`/admin/payments/${payment.id}/approve`)
        .set(bearer(adminToken)).send({}).expect(200);
      await confirmPrepare(order.id);
      const shipment = await assignAndMove(order.id);
      await deliver(order.id, shipment.id);
      return { order, payment };
    }

    const first = await deliveredManual();
    const second = await deliveredManual();
    const rows = await payables();
    expect(rows).toHaveLength(2);
    const firstPayable = rows.find((r) => r.orderId === first.order.id)!;
    const secondPayable = rows.find((r) => r.orderId === second.order.id)!;

    // الأول داخل تسوية معتمدة ثم استرداد: يتحرر وتعود التسوية للاعتماد/تلغى فارغة
    const s1 = await createSettlement({
      sellerId: 'seller-alnoor-demo', items: [{ payableId: firstPayable.id }],
    });
    await act(s1.id, 'submit');
    await act(s1.id, 'approve', {}, admin2Token);
    await http().post(`/admin/payments/${first.payment.id}/refund-pending`)
      .set(bearer(adminToken))
      .send({ reason: 'استرداد عميل بعد التسليم باتفاق موثق' }).expect(200);
    const s1After = await http().get(`/admin/seller-settlements/${s1.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(s1After.body.data.status).toBe('CANCELLED');
    expect((await payables()).find((r) => r.id === firstPayable.id))
      .toMatchObject({ status: 'REVERSED', heldYer: 0 });

    // الثاني يُصرف ثم يُسترد: دين بائع ثم سداد بمرجع
    const s2 = await createSettlement({
      sellerId: 'seller-alnoor-demo', items: [{ payableId: secondPayable.id }],
    });
    await settleAndPay(s2);
    await http().post(`/admin/payments/${second.payment.id}/refund-pending`)
      .set(bearer(adminToken))
      .send({ reason: 'استرداد بعد صرف التسوية' }).expect(200);
    expect((await payables()).find((r) => r.id === secondPayable.id))
      .toMatchObject({ status: 'REVERSED', paidYer: 9500 });
    let data = await report();
    expect(data.totals.debitOutstandingYer).toBe(9500);
    expect(data.totals.grossSalesYer).toBe(0);
    expectReconciled(data);
    await http().post(`/admin/seller-payables/${secondPayable.id}/debit-repayment`)
      .set(bearer(adminToken))
      .send({
        reference: `DEBIT-${RUN}-1`, reason: 'سداد دين استرداد',
        amountYer: 9500, currency: 'USD',
      }).expect(409);
    await http().post(`/admin/seller-payables/${secondPayable.id}/debit-repayment`)
      .set(bearer(adminToken))
      .set('Idempotency-Key', `debit-${RUN}-repay`)
      .send({
        reference: `DEBIT-${RUN}-1`, reason: 'سداد دين استرداد بمرجع موثق',
        amountYer: 9500, currency: 'YER',
      }).expect(200);
    data = await report();
    expect(data.totals.debitOutstandingYer).toBe(0);
    expect(data.totals.debitRepaidYer).toBe(9500);
    expectReconciled(data);
  });

  it('عكس تسوية مصروفة بحركات عكسية يعيد المستحق متاحاً، وإلغاء طلب قبل احتساب بلا مستحق', async () => {
    await deliveredCodOrder();
    const [payable] = await payables();
    const settlement = await createSettlement({
      sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id }],
    });
    await settleAndPay(settlement);
    const reversed = await act(settlement.id, 'reverse',
      { reason: 'صُرفت بمرجع خاطئ وتُعاد بمرجع صحيح' });
    expect(reversed.status).toBe('REVERSED');
    expect((await payables())[0]).toMatchObject({
      status: 'AVAILABLE', paidYer: 0, remainingYer: 9500,
    });
    expect(await prisma.financialLedgerEntry.count({
      where: { entryType: 'reversal' },
    })).toBe(1);
    expectReconciled(await report());

    const cancelledOrder = await createOrder([RICE]);
    await http().post(`/orders/${cancelledOrder.id}/cancel`)
      .set(bearer(customerToken)).send({}).expect(200);
    expect(await prisma.sellerPayable.count({
      where: { orderId: cancelledOrder.id },
    })).toBe(0);
    expectReconciled(await report());
  });

  it('فشل قاعدة منتصف اعتماد وصرف بلا أثر جزئي، وبقاء بعد إعادة إنشاء التطبيق', async () => {
    await deliveredCodOrder();
    const [payable] = await payables();
    const settlement = await createSettlement({
      sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id }],
    });
    await act(settlement.id, 'submit');
    finance.testHooks = {
      afterSettlementWritten: async () => { throw new Error('injected approve failure'); },
    };
    await http().post(`/admin/seller-settlements/${settlement.id}/approve`)
      .set(bearer(admin2Token)).send({}).expect(500);
    finance.testHooks = undefined;
    let current = await http().get(`/admin/seller-settlements/${settlement.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(current.body.data.status).toBe('PENDING_APPROVAL');
    expect(current.body.data.approvedByUserId).toBeNull();
    await act(settlement.id, 'approve', {}, admin2Token);

    finance.testHooks = {
      afterLedgerWritten: async () => { throw new Error('injected payout failure'); },
    };
    await http().post(`/admin/seller-settlements/${settlement.id}/pay`)
      .set(bearer(admin3Token))
      .send({
        payoutReference: `PAYOUT-${RUN}-fail`, reason: 'صرف تسوية',
        amountYer: settlement.netYer, currency: 'YER',
      }).expect(500);
    finance.testHooks = undefined;
    current = await http().get(`/admin/seller-settlements/${settlement.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(current.body.data.status).toBe('APPROVED');
    expect(await prisma.financialLedgerEntry.count({
      where: { entryType: 'seller_payout_paid' },
    })).toBe(0);
    expect((await payables())[0]).toMatchObject({ status: 'HELD', paidYer: 0 });
    const paid = await act(settlement.id, 'pay', {
      payoutReference: `PAYOUT-${RUN}-fail`, reason: 'صرف تسوية',
      amountYer: settlement.netYer, currency: 'YER',
    }, admin3Token);
    expect(paid.status).toBe('PAID');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app2 = moduleRef.createNestApplication();
    await app2.init();
    try {
      const res = await request(app2.getHttpServer())
        .get('/seller/finance/statement')
        .set(bearer(sellerToken)).expect(200);
      expect(res.body.data.totals.paidYer).toBe(9500);
      expect(res.body.data.settlements[0].status).toBe('PAID');
      expect(Object.values(res.body.data.reconciliation).every(Boolean)).toBe(true);
    } finally {
      await app2.close();
    }
  });

  it('قيود قاعدة مباشرة: حالة ومبلغ وحصة بند غير صالحة مرفوضة', async () => {
    await deliveredCodOrder();
    const [payable] = await payables();
    await expect(prisma.$executeRawUnsafe(
      `UPDATE seller_payables SET status = 'BOGUS' WHERE id = '${payable.id}'`,
    )).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(
      `UPDATE seller_payables SET paid_yer = net_yer + 1 WHERE id = '${payable.id}'`,
    )).rejects.toThrow();
    const settlement = await createSettlement({
      sellerId: 'seller-alnoor-demo', items: [{ payableId: payable.id }],
    });
    await expect(prisma.$executeRawUnsafe(
      `UPDATE seller_settlements SET status = 'PAID' WHERE id = '${settlement.id}'`,
    )).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(
      `UPDATE seller_settlement_items SET amount_yer = net_yer + 1 WHERE settlement_id = '${settlement.id}'`,
    )).rejects.toThrow();
  });
});
