import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { WalletService } from '../src/wallet/wallet.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 46: محفظة عميل نقدية داخلية ضد PostgreSQL حقيقي معزول.
 * معطّلة افتراضياً بنطاق تجريبي موسوم، شحن بتحويل يدوي وإيصال
 * خاص واعتماد إدارة مالية بشري بمبلغ مطابق، إنفاق جزئي/كامل
 * بحجز ذري والتقاط عند التسليم وتحرير عند الإلغاء/الانتهاء
 * وعكس تناسبي عند الاسترداد. لا مال حقيقي ولا سحب نقدي ولا
 * تحويل بين عملاء. كل البيانات تجريبية موسومة.
 */
const RUN = randomUUID().slice(0, 8).toLowerCase();
let receiptSeq = 0;
async function makeReceiptPng(): Promise<Buffer> {
  receiptSeq += 1;
  return sharp({
    create: {
      width: 40 + receiptSeq, height: 30 + receiptSeq, channels: 3,
      background: {
        r: (receiptSeq * 41) % 255, g: (receiptSeq * 67) % 255,
        b: (receiptSeq * 97) % 255,
      },
    },
  }).png().toBuffer();
}

describe('Customer cash wallet (batch 46)', () => {
  jest.setTimeout(90_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let walletService: WalletService;
  let adminToken: string;
  let admin2Token: string;
  let admin3Token: string;
  let financeToken: string;
  let operationsToken: string;
  let supportToken: string;
  let reviewerToken: string;
  let readonlyToken: string;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
  const CUSTOMER_ID = 'user-demo-customer';

  async function login(phone: string): Promise<string> {
    await prisma.otpChallenge.deleteMany({ where: { phone: `+967${phone}` } });
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  async function invite(phone: string, staffRole: string): Promise<string> {
    await http().post('/admin/staff/invite').set(bearer(adminToken))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` }).expect(200);
    return login(phone);
  }
  async function address(token = customerToken) {
    const res = await http().post('/customer/addresses').set(bearer(token)).send({
      label: 'المنزل', recipientName: 'عميل اختبار', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      neighborhood: 'حي الجامعة', street: 'شارع التحرير',
    }).expect(201);
    return res.body.data;
  }
  async function rules(token = adminToken) {
    const res = await http().get('/admin/wallet/rules')
      .set(bearer(token)).expect(200);
    return res.body.data;
  }
  async function patchRules(body: Record<string, unknown>, token = adminToken) {
    const current = await rules();
    return http().patch('/admin/wallet/rules').set(bearer(token))
      .send({ version: current.version, ...body });
  }
  async function enableDemo(extra: Record<string, unknown> = {}) {
    const res = await patchRules({
      isEnabled: true, scope: 'demo',
      reason: 'تفعيل تجريبي موسوم لاختبار المحفظة', ...extra,
    });
    expect(res.status).toBe(200);
    return res.body.data;
  }
  async function createDemoAccount(code = `wallet-demo-${RUN}`) {
    const res = await http().post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken)).send({
        code,
        providerNameAr: 'بنك اختباري تجريبي',
        providerNameEn: 'Demo Test Bank',
        accountHolderName: 'حساب اختباري — لا تحوّل إليه',
        accountNumberDisplay: 'DEMO-WALLET-001',
        instructionsAr: 'حساب اختباري موسوم للتجربة فقط، لا تحوّل إليه مالاً حقيقياً',
        instructionsEn: 'Labeled demo test account only; do not send real money',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201);
    return res.body.data;
  }
  async function walletView(token = customerToken) {
    const res = await http().get('/customer/wallet')
      .set(bearer(token)).expect(200);
    return res.body.data;
  }
  async function submitTopupReceipt(
    topupId: string,
    declaredAmountYer: number,
    extra: Record<string, unknown> = {},
    buffer?: Buffer,
    token = customerToken,
  ) {
    const file = buffer ?? (await makeReceiptPng());
    const intent = await http()
      .post(`/customer/wallet/topups/${topupId}/receipt/upload-intent`)
      .set(bearer(token)).send({
        declaredSizeBytes: file.length,
        declaredMimeType: 'image/png',
        declaredAmountYer, senderName: 'عميل اختبار', ...extra,
      });
    if (intent.status !== 201) return intent;
    return http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(file);
  }
  async function topupApproved(
    amountYer: number,
    token = customerToken,
    approveToken = adminToken,
  ) {
    const created = await http().post('/customer/wallet/topups')
      .set(bearer(token)).send({ amountYer }).expect(201);
    const submitted = await submitTopupReceipt(
      created.body.data.id, amountYer, {}, undefined, token);
    expect(submitted.status).toBe(200);
    await http().post(`/admin/wallet/topups/${created.body.data.id}/start-review`)
      .set(bearer(approveToken)).send({}).expect(200);
    const approved = await http()
      .post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(approveToken)).send({}).expect(200);
    expect(approved.body.data.status).toBe('APPROVED');
    return approved.body.data;
  }
  async function balances(customerId = CUSTOMER_ID) {
    const rows = await prisma.walletLedgerEntry.groupBy({
      by: ['isDemo'], where: { customerId },
      _sum: { amountYer: true, heldDeltaYer: true },
    });
    const of = (isDemo: boolean) => {
      const row = rows.find((r) => r.isDemo === isDemo);
      return {
        availableYer: row?._sum.amountYer ?? 0,
        heldYer: row?._sum.heldDeltaYer ?? 0,
      };
    };
    return { demo: of(true), real: of(false) };
  }
  async function checkoutWallet(
    addressId: string,
    walletAmountYer: number,
    extra: Record<string, unknown> = {},
    key?: string,
    token = customerToken,
  ) {
    const req = http().post('/checkout').set(bearer(token));
    if (key) req.set('Idempotency-Key', key);
    return req.send({ addressId, walletAmountYer, ...extra });
  }
  async function addCart(token = customerToken, quantity = 2) {
    await http().post('/cart/items').set(bearer(token))
      .send({ ...RICE, quantity }).expect(201);
  }
  async function deliver(
    order: { id: string },
    collectYer: number,
    token = customerToken,
  ) {
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'preparing' }).expect(200);
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(bearer(adminToken))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipment = assigned.body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(bearer(driverToken)).send({ status }).expect(200);
    }
    if (collectYer > 0) {
      await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
        .set(bearer(driverToken))
        .send({ outcome: 'full', amountYer: collectYer }).expect(201);
    }
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(token)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    return shipment;
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    walletService = app.get(WalletService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    adminToken = await login('770000004');
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    driverToken = await login('770000005');
    for (const [id, phone] of [
      ['user-test-admin-2', '+967770000099'],
      ['user-test-admin-3', '+967770000098'],
    ]) {
      await prisma.user.create({
        data: {
          id, phone, nameAr: 'إدارة اختبار', role: 'admin',
          adminRole: 'owner', adminStatus: 'active', isDemo: true,
        },
      });
    }
    admin2Token = await login('770000099');
    admin3Token = await login('770000098');
    financeToken = await invite('770000091', 'finance');
    operationsToken = await invite('770000092', 'operations');
    supportToken = await invite('770000093', 'support');
    reviewerToken = await invite('770000094', 'reviewer');
    readonlyToken = await invite('770000095', 'readonly');
  });

  afterAll(async () => { await app.close(); });

  it('Seed معطّل تجريبي موسوم: لا شحن ولا إنفاق ولا أرصدة مزروعة', async () => {
    const current = await rules();
    expect(current).toMatchObject({
      isEnabled: false, scope: 'demo', isDemo: true,
      minTopupYer: 500, maxTopupYer: 100000,
      maxBalanceYer: 200000, maxSpendPerOrderYer: 100000,
      topupDeadlineHours: 48,
      cashoutAvailable: false, customerTransfersAvailable: false,
    });
    expect(current.disclaimerAr).toContain('معطّلة افتراضياً');
    expect(await prisma.walletLedgerEntry.count()).toBe(0);
    expect(await prisma.walletTopupRequest.count()).toBe(0);
    expect(await prisma.walletAccount.count()).toBe(0);
    const view = await walletView();
    expect(view.appliesToYou).toBe(false);
    expect(view.balances.demo.availableYer).toBe(0);
    expect(view.balances.real.availableYer).toBe(0);
    expect(view.topupAvailable).toBe(false);

    const topup = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).send({ amountYer: 5000 });
    expect(topup.status).toBe(409);
    expect(topup.body.code).toBe('WALLET_DISABLED');

    const addr = await address();
    await addCart();
    const rejected = await checkoutWallet(addr.id, 1000);
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe('WALLET_DISABLED');
    expect(await prisma.walletLedgerEntry.count()).toBe(0);
  });

  it('شحن تجريبي كامل: إيصال خاص واعتماد مرة واحدة وفصل حقيقي صفر', async () => {
    await enableDemo();
    const account = await createDemoAccount();
    const view = await walletView();
    expect(view.appliesToYou).toBe(true);
    expect(view.topupAvailable).toBe(true);
    expect(view.transferAccounts[0]).toMatchObject({
      id: account.id, isDemo: true,
    });
    expect(view.transferAccounts[0].warningAr).toContain('لا تحوّل إليه مالاً حقيقياً');

    const key = `topup-${RUN}-1`;
    const created = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).set('Idempotency-Key', key)
      .send({ amountYer: 20000 }).expect(201);
    expect(created.body.data).toMatchObject({
      status: 'PENDING_RECEIPT', amountYer: 20000, isDemo: true,
    });
    expect(created.body.data.instructions.isDemo).toBe(true);
    const replay = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).set('Idempotency-Key', key)
      .send({ amountYer: 20000 }).expect(201);
    expect(replay.body.data.id).toBe(created.body.data.id);
    const reused = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).set('Idempotency-Key', key)
      .send({ amountYer: 21000 });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // حدود معلنة
    const tooSmall = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).send({ amountYer: 100 });
    expect(tooSmall.status).toBe(400);
    expect(tooSmall.body.code).toBe('WALLET_TOPUP_LIMIT');

    const submitted = await submitTopupReceipt(created.body.data.id, 20000, {
      transferReference: `REF-${RUN}-1`,
    });
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.topup.status).toBe('RECEIPT_SUBMITTED');
    expect((await balances()).demo.availableYer).toBe(0);

    // اعتماد قبل بدء المراجعة مرفوض، ومراجع آخر لا يعتمد
    const early = await http()
      .post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(adminToken)).send({});
    expect(early.status).toBe(409);
    await http().post(`/admin/wallet/topups/${created.body.data.id}/start-review`)
      .set(bearer(financeToken)).send({}).expect(200);
    const other = await http()
      .post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(adminToken)).send({});
    expect(other.status).toBe(403);
    expect(other.body.code).toBe('WALLET_TOPUP_OTHER_REVIEWER');

    const approveKey = `approve-${RUN}-1`;
    const approved = await http()
      .post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(financeToken)).set('Idempotency-Key', approveKey)
      .send({ note: 'طابقت الإيصال بالمبلغ' }).expect(200);
    expect(approved.body.data.status).toBe('APPROVED');
    expect(await balances()).toEqual({
      demo: { availableYer: 20000, heldYer: 0 },
      real: { availableYer: 0, heldYer: 0 },
    });
    // إعادة اعتماد بنفس المفتاح لا تضيف قيداً ثانياً
    await http().post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(financeToken)).set('Idempotency-Key', approveKey)
      .send({}).expect(200);
    expect(await prisma.walletLedgerEntry.count({
      where: { entryType: 'credit' },
    })).toBe(1);
    expect((await balances()).demo.availableYer).toBe(20000);

    const report = await http().get('/admin/wallet/report')
      .set(bearer(financeToken)).expect(200);
    expect(report.body.data.demo).toMatchObject({
      availableYer: 20000, heldYer: 0, topupsApprovedYer: 20000,
    });
    expect(report.body.data.demo.reconciliation).toEqual({
      liabilityMatchesLedger: true,
      approvedTopupsMatchCredits: true,
      noNegativeAvailableOrHeld: true,
    });
    expect(report.body.data.real.availableYer).toBe(0);
  });

  it('مبلغ معلن غير مطابق لا يُعتمد، ورفض بسبب وإعادة تقديم بإيصال جديد', async () => {
    await enableDemo();
    await createDemoAccount();
    const created = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).send({ amountYer: 10000 }).expect(201);
    const file = await makeReceiptPng();
    const submitted = await submitTopupReceipt(
      created.body.data.id, 9000, {}, file);
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.topup.amountMatches).toBe(false);
    await http().post(`/admin/wallet/topups/${created.body.data.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    const mismatch = await http()
      .post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(adminToken)).send({});
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.code).toBe('WALLET_TOPUP_AMOUNT_MISMATCH');
    const rejected = await http()
      .post(`/admin/wallet/topups/${created.body.data.id}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'المبلغ المحوّل أقل من المطلوب' }).expect(200);
    expect(rejected.body.data.status).toBe('REJECTED');
    expect(rejected.body.data.canSubmitReceipt).toBe(true);

    // نفس الملف مكرر مرفوض بالبصمة
    const duplicate = await submitTopupReceipt(
      created.body.data.id, 10000, {}, file);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('DUPLICATE_RECEIPT');
    // ملف جديد بمبلغ مطابق يعتمد
    const again = await submitTopupReceipt(created.body.data.id, 10000);
    expect(again.status).toBe(200);
    await http().post(`/admin/wallet/topups/${created.body.data.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    expect((await balances()).demo.availableYer).toBe(10000);
  });

  it('إنفاق جزئي مع COD: حجز ذري وباقٍ فقط والتقاط عند التسليم', async () => {
    await enableDemo();
    await createDemoAccount();
    await topupApproved(30000);
    const addr = await address();
    await addCart(); // أرز ×2 = 19000 + رسم توصيل تجريبي
    const preview = await http().post('/checkout/preview')
      .set(bearer(customerToken))
      .send({ addressId: addr.id, walletAmountYer: 5000 }).expect(200);
    expect(preview.body.data.wallet).toMatchObject({
      isEnabled: true, isDemo: true, appliesToYou: true,
      availableYer: 30000, requestedYer: 5000,
    });
    expect(preview.body.data.wallet.amountDueEstimateYer)
      .toBe(preview.body.data.totalEstimateYer - 5000);
    // المعاينة بلا حجز
    expect((await balances()).demo).toEqual({ availableYer: 30000, heldYer: 0 });

    const placed = await checkoutWallet(addr.id, 5000, {}, `wallet-cod-${RUN}`);
    expect(placed.status).toBe(201);
    const order = placed.body.data;
    expect(order.walletPaidYer).toBe(5000);
    expect(order.amountDueYer).toBe(order.totalYer - 5000);
    expect(order.wallet).toMatchObject({ scope: 'demo', isDemo: true });
    expect(order.paymentMethod).toBe('cod');
    expect((await balances()).demo).toEqual({ availableYer: 25000, heldYer: 5000 });

    // إعادة إرسال بنفس المفتاح: طلب واحد وحجز واحد
    const again = await checkoutWallet(addr.id, 5000, {}, `wallet-cod-${RUN}`);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(order.id);
    expect(await prisma.walletLedgerEntry.count({
      where: { entryType: 'hold' },
    })).toBe(1);

    // بائع لا يرى مبلغ المحفظة
    const sellerView = await http().get(`/orders/${order.id}`)
      .set(bearer(sellerToken)).expect(200);
    expect(sellerView.body.data.walletPaidYer).toBe(0);
    expect(sellerView.body.data.wallet).toBeUndefined();
    expect(sellerView.body.data.amountDueYer).toBe(order.totalYer);

    const shipment = await deliver(order, order.amountDueYer);
    expect(shipment.codDueYer).toBe(order.amountDueYer);
    expect((await balances()).demo).toEqual({ availableYer: 25000, heldYer: 0 });
    const types = await prisma.walletLedgerEntry.findMany({
      where: { orderId: order.id }, orderBy: { seq: 'asc' },
      select: { entryType: true, amountYer: true, heldDeltaYer: true },
    });
    expect(types.map((t) => t.entryType)).toEqual(['hold', 'release', 'debit']);
    // مستحق البائع على كامل قيمة البضاعة لا ينقص بسبب المحفظة
    const payables = await http().get('/seller/payables')
      .set(bearer(sellerToken)).expect(200);
    const row = payables.body.data.find(
      (p: { orderId: string }) => p.orderId === order.id);
    expect(row.grossYer).toBe(19000);
  });

  it('دفع كامل من المحفظة: لا COD ولا تحويل والتقاط عند التسليم', async () => {
    await enableDemo();
    await createDemoAccount();
    await topupApproved(50000);
    const addr = await address();
    await addCart(customerToken, 1);
    const preview = await http().post('/checkout/preview')
      .set(bearer(customerToken)).send({ addressId: addr.id }).expect(200);
    const total = preview.body.data.totalEstimateYer;
    const placed = await checkoutWallet(addr.id, total, {
      paymentMethod: 'manual_transfer',
    });
    expect(placed.status).toBe(201);
    const order = placed.body.data;
    expect(order.walletPaidYer).toBe(order.totalYer);
    expect(order.amountDueYer).toBe(0);
    expect(order.paymentMethod).toBe('cod');
    expect(await prisma.orderPayment.count({ where: { orderId: order.id } }))
      .toBe(0);
    const shipment = await deliver(order, 0);
    expect(shipment.codDueYer).toBe(0);
    expect(shipment.codSettlementStatus).toBe('not_applicable');
    expect((await balances()).demo).toEqual({
      availableYer: 50000 - order.totalYer, heldYer: 0,
    });
  });

  it('إنفاق جزئي مع تحويل يدوي: سجل التحويل بالباقي فقط', async () => {
    await enableDemo();
    const account = await createDemoAccount();
    await topupApproved(20000);
    const addr = await address();
    await addCart(customerToken, 1);
    const placed = await checkoutWallet(addr.id, 4000, {
      paymentMethod: 'manual_transfer', transferAccountId: account.id,
    });
    expect(placed.status).toBe(201);
    const order = placed.body.data;
    const payment = await prisma.orderPayment.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    expect(payment.amountYer).toBe(order.totalYer - 4000);
    expect((await balances()).demo).toEqual({ availableYer: 16000, heldYer: 4000 });
  });

  it('تزامن إنفاق آخر رصيد: فائز واحد ولا سالب ولا ازدواج', async () => {
    await enableDemo();
    await createDemoAccount();
    await topupApproved(6000);
    const addr = await address();
    await addCart(customerToken, 1);
    // طلبان مباشران متزامنان كل منهما 5000 من رصيد 6000
    const direct = () => http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير', walletAmountYer: 5000, paymentMethod: 'cod',
      items: [{ ...RICE, quantity: 1 }],
    });
    const [a, b] = await Promise.all([direct(), direct()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBe(409);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('WALLET_INSUFFICIENT_BALANCE');
    expect((await balances()).demo).toEqual({ availableYer: 1000, heldYer: 5000 });
    expect(await prisma.walletLedgerEntry.count({
      where: { entryType: 'hold' },
    })).toBe(1);
  });

  it('اعتمادان متزامنان لشحن واحد: قيد credit واحد فقط', async () => {
    await enableDemo();
    await createDemoAccount();
    const created = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).send({ amountYer: 7000 }).expect(201);
    await submitTopupReceipt(created.body.data.id, 7000);
    await http().post(`/admin/wallet/topups/${created.body.data.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    const approve = (key: string) => http()
      .post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(adminToken)).set('Idempotency-Key', key).send({});
    const [a, b] = await Promise.all([
      approve(`race-a-${RUN}`), approve(`race-b-${RUN}`),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([200, 409]).toContain(statuses[1]);
    expect(await prisma.walletLedgerEntry.count({
      where: { entryType: 'credit' },
    })).toBe(1);
    expect((await balances()).demo.availableYer).toBe(7000);
  });

  it('إلغاء قبل التسليم يحرر الحجز مرة واحدة', async () => {
    await enableDemo();
    await createDemoAccount();
    await topupApproved(15000);
    const addr = await address();
    await addCart(customerToken, 1);
    const placed = await checkoutWallet(addr.id, 6000);
    expect(placed.status).toBe(201);
    expect((await balances()).demo).toEqual({ availableYer: 9000, heldYer: 6000 });
    await http().post(`/orders/${placed.body.data.id}/cancel`)
      .set(bearer(customerToken)).send({}).expect(200);
    expect((await balances()).demo).toEqual({ availableYer: 15000, heldYer: 0 });
    expect(await prisma.walletLedgerEntry.count({
      where: { orderId: placed.body.data.id, entryType: 'release' },
    })).toBe(1);
  });

  it('انتهاء مهلة دفع باقي التحويل يحرر الحجز مرة واحدة', async () => {
    await enableDemo();
    const account = await createDemoAccount();
    await topupApproved(15000);
    const addr = await address();
    await addCart(customerToken, 1);
    const placed = await checkoutWallet(addr.id, 6000, {
      paymentMethod: 'manual_transfer', transferAccountId: account.id,
    });
    expect(placed.status).toBe(201);
    const past = new Date(Date.now() - 48 * 3600_000);
    await prisma.orderPayment.update({
      where: { orderId: placed.body.data.id },
      data: {
        createdAt: past,
        expiresAt: new Date(past.getTime() + 3600_000),
      },
    });
    await http().post('/admin/payments/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect((await balances()).demo).toEqual({ availableYer: 15000, heldYer: 0 });
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: placed.body.data.id }, select: { status: true },
    });
    expect(order.status).toBe('cancelled');
    // إعادة الانتهاء لا تحرر ثانية
    await http().post('/admin/payments/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(await prisma.walletLedgerEntry.count({
      where: { orderId: placed.body.data.id, entryType: 'release' },
    })).toBe(1);
  });

  it('استرداد جزئي ثم كامل: حصة محفظة تناسبية تراكمية بسقف المدفوع منها', async () => {
    await enableDemo();
    await createDemoAccount();
    await topupApproved(40000);
    const addr = await address();
    await addCart(); // 19000 + رسم
    const placed = await checkoutWallet(addr.id, 10000);
    expect(placed.status).toBe(201);
    const order = placed.body.data;
    await deliver(order, order.amountDueYer);
    expect((await balances()).demo).toEqual({ availableYer: 30000, heldYer: 0 });

    const orderRow = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }, include: { items: true },
    });
    const itemId = orderRow.items[0].id;
    async function refundFlow(amountYer: number, reference: string, deliveryFeeAmountYer = 0) {
      const createdReturn = await http().post('/customer/returns')
        .set(bearer(customerToken))
        .set('Idempotency-Key', `return-${reference}`)
        .send({
          orderId: order.id, reasonCategory: 'damaged',
          description: 'منتج تالف للاختبار',
          items: [{ orderItemId: itemId, quantity: 1 }],
        }).expect(201);
      const returnId = createdReturn.body.data.id;
      const returnItemId = createdReturn.body.data.items[0].id;
      await http().post(`/seller/returns/${returnId}/approve`)
        .set(bearer(sellerToken)).send({ reason: 'نقبل الإرجاع' }).expect(200);
      await http().post(`/admin/returns/${returnId}/pickup-pending`)
        .set(bearer(adminToken)).send({ reason: 'استلام مرتجع' }).expect(200);
      await http().post(`/admin/returns/${returnId}/received`)
        .set(bearer(adminToken)).send({ reason: 'استلمنا' }).expect(200);
      await http().post(`/admin/returns/${returnId}/inspect`)
        .set(bearer(adminToken)).send({
          reason: 'فحص',
          items: [{
            returnItemId, outcome: 'restockable',
            receivedQuantity: 1, note: 'سليم',
          }],
        }).expect(200);
      const refund = await http().post(`/admin/returns/${returnId}/refunds`)
        .set(bearer(adminToken))
        .send({ amountYer, deliveryFeeAmountYer, reason: 'رد قيمة مرتجع' }).expect(201);
      const approved = await http()
        .post(`/admin/refunds/${refund.body.data.id}/approve`)
        .set(bearer(admin2Token)).send({ reason: 'راجعت المدفوع' }).expect(200);
      return { refundId: refund.body.data.id, approved: approved.body.data };
    }

    // استرداد أول 9500: حصة المحفظة = floor(10000*9500/total)
    const first = await refundFlow(9500, `a-${RUN}`);
    const expectedFirst = Math.floor((10000 * 9500) / order.totalYer);
    expect(first.approved.walletAmountYer).toBe(expectedFirst);
    await http().post(`/admin/refunds/${first.refundId}/execute`)
      .set(bearer(admin3Token)).send({
        reason: 'نقداً للعميل', executionMethod: 'cash',
        executionReference: `CASH-${RUN}-w1`,
      }).expect(200);
    expect((await balances()).demo.availableYer).toBe(30000 + expectedFirst);

    // استرداد ثانٍ: بقية العناصر + رسم التوصيل = بقية الإجمالي،
    // والحصة التراكمية للمحفظة تصل 10000 بالضبط
    const second = await refundFlow(9500, `b-${RUN}`, order.deliveryFeeYer);
    expect(second.approved.walletAmountYer).toBe(10000 - expectedFirst);
    await http().post(`/admin/refunds/${second.refundId}/execute`)
      .set(bearer(admin3Token)).send({
        reason: 'نقداً للعميل', executionMethod: 'cash',
        executionReference: `CASH-${RUN}-w2`,
      }).expect(200);
    expect((await balances()).demo.availableYer).toBe(40000);
    expect(await prisma.walletLedgerEntry.count({
      where: { entryType: 'reversal' },
    })).toBe(2);
  });

  it('عزل وصلاحيات: عميل آخر وبائع وسائق وأدوار إدارة بلا رصيد', async () => {
    await enableDemo();
    await createDemoAccount();
    const topup = await topupApproved(8000);
    // عميل آخر لا يرى شحن غيره ولا قيوده
    const other = await http().get(`/customer/wallet/topups/${topup.id}`)
      .set(bearer(customer2Token));
    expect(other.status).toBe(404);
    const otherView = await walletView(customer2Token);
    expect(otherView.balances.demo.availableYer).toBe(0);
    expect(otherView.topups).toHaveLength(0);
    // بائع وسائق بلا مسارات محفظة
    for (const token of [sellerToken, driverToken]) {
      const res = await http().get('/customer/wallet').set(bearer(token));
      expect(res.status).toBe(403);
      const adminRes = await http().get('/admin/wallet/report')
        .set(bearer(token));
      expect(adminRes.status).toBe(403);
    }
    // أدوار إدارة: مالية تصل، غيرها يرفض فشل-مغلق
    await http().get('/admin/wallet/report').set(bearer(financeToken))
      .expect(200);
    for (const token of [
      operationsToken, supportToken, reviewerToken, readonlyToken,
    ]) {
      const res = await http().get('/admin/wallet/report').set(bearer(token));
      expect(res.status).toBe(403);
      const rulesRes = await http().patch('/admin/wallet/rules')
        .set(bearer(token)).send({ version: 0, reason: 'محاولة' });
      expect(rulesRes.status).toBe(403);
    }
    // تصدير آمن بهواتف مقنعة وتدقيق
    const csv = await http().get('/admin/wallet/export?format=csv')
      .set(bearer(financeToken)).expect(200);
    expect(csv.text).toContain('credit');
    expect(csv.text).not.toContain('+967770000001');
    const json = await http().get('/admin/wallet/export?format=json')
      .set(bearer(financeToken)).expect(200);
    const parsed = JSON.parse(json.text);
    expect(parsed.entries[0].customerPhoneMasked).toContain('•••');
    const audit = await http().get('/admin/wallet/audit')
      .set(bearer(financeToken)).expect(200);
    expect(audit.body.data.map((a: { action: string }) => a.action))
      .toContain('wallet_exported');
    // تدقيق موحد بمصدر wallet
    const unified = await http().get('/admin/audit?source=wallet')
      .set(bearer(adminToken)).expect(200);
    expect(unified.body.data.length).toBeGreaterThan(0);
    expect(unified.body.data[0].source).toBe('wallet');
  });

  it('تفعيل حقيقي للمالك وحده بتأكيد، وشحن حقيقي بلا حساب حقيقي مستحيل', async () => {
    // مالية لا تفعّل حقيقياً
    const byFinance = await patchRules({
      isEnabled: true, scope: 'real', confirmRealActivation: true,
      reason: 'محاولة تفعيل حقيقي من المالية',
    }, financeToken);
    expect(byFinance.status).toBe(403);
    expect(byFinance.body.code).toBe('WALLET_REAL_OWNER_ONLY');
    // مالك بلا تأكيد صريح مرفوض
    const noConfirm = await patchRules({
      isEnabled: true, scope: 'real',
      reason: 'تفعيل حقيقي بلا تأكيد',
    });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.code).toBe('WALLET_REAL_CONFIRMATION_REQUIRED');
    // مالك بتأكيد وسبب: يتفعّل، لكن لا حساب تحويل حقيقي فالشحن مستحيل
    const enabled = await patchRules({
      isEnabled: true, scope: 'real', confirmRealActivation: true,
      reason: 'قرار مالك اختباري بتأكيد صريح',
    });
    expect(enabled.status).toBe(200);
    const view = await walletView();
    // عميل تجريبي لا ينطبق عليه النطاق الحقيقي
    expect(view.appliesToYou).toBe(false);
    expect(view.topupUnavailableReasonAr).toContain('نطاق حقيقي');
    // عميل غير تجريبي: ينطبق لكن بلا حساب حقيقي الشحن مستحيل صراحة
    await prisma.user.updateMany({
      where: { phone: '+967770000002' }, data: { isDemo: false },
    });
    const realView = await walletView(customer2Token);
    expect(realView.appliesToYou).toBe(true);
    expect(realView.topupAvailable).toBe(false);
    expect(realView.topupUnavailableReasonAr)
      .toContain('الشحن الحقيقي مستحيل');
    const topup = await http().post('/customer/wallet/topups')
      .set(bearer(customer2Token)).send({ amountYer: 5000 });
    expect(topup.status).toBe(409);
    expect(topup.body.code).toBe('TRANSFER_ACCOUNT_UNAVAILABLE');
  });

  it('فشل منتصف اعتماد شحن: لا قيد جزئي ولا حالة معتمدة يتيمة', async () => {
    await enableDemo();
    await createDemoAccount();
    const created = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).send({ amountYer: 9000 }).expect(201);
    await submitTopupReceipt(created.body.data.id, 9000);
    await http().post(`/admin/wallet/topups/${created.body.data.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    const admin = await prisma.user.findFirstOrThrow({
      where: { role: 'admin', adminRole: 'owner' },
      select: { id: true },
    });
    await expect(walletService.approveTopup(
      {
        userId: admin.id, role: 'admin', adminRole: 'owner',
        phone: '+967770000004', isDemo: true,
      } as never,
      created.body.data.id, {}, undefined,
      {
        afterLedgerWritten: () => {
          throw new Error('injected failure mid wallet approval');
        },
      },
    )).rejects.toThrow('injected failure');
    const row = await prisma.walletTopupRequest.findUniqueOrThrow({
      where: { id: created.body.data.id }, select: { status: true },
    });
    expect(row.status).toBe('UNDER_REVIEW');
    expect(await prisma.walletLedgerEntry.count()).toBe(0);
    expect(await prisma.financialLedgerEntry.count({
      where: { entryType: 'wallet_topup_received' },
    })).toBe(0);
    // اعتماد نظيف بعدها ينجح مرة واحدة
    await http().post(`/admin/wallet/topups/${created.body.data.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    expect((await balances()).demo.availableYer).toBe(9000);
  });

  it('انتهاء طلب شحن مستحق وحد رصيد عند الاعتماد', async () => {
    await enableDemo({ maxBalanceYer: 10000, maxTopupYer: 10000 });
    await createDemoAccount();
    await topupApproved(8000);
    const created = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).send({ amountYer: 5000 });
    // 8000+5000 يتجاوز حد الرصيد عند الإنشاء
    expect(created.status).toBe(409);
    expect(created.body.code).toBe('WALLET_BALANCE_LIMIT');

    const pending = await http().post('/customer/wallet/topups')
      .set(bearer(customerToken)).send({ amountYer: 2000 }).expect(201);
    await prisma.walletTopupRequest.update({
      where: { id: pending.body.data.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expired = await http().post('/admin/wallet/topups/expire-due')
      .set(bearer(financeToken)).send({}).expect(200);
    expect(expired.body.data.expired).toBe(1);
    const after = await http().get(`/customer/wallet/topups/${pending.body.data.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(after.body.data.status).toBe('EXPIRED');
    expect(after.body.data.canSubmitReceipt).toBe(false);
  });
});
