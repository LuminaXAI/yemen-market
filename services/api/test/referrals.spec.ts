import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import sharp from 'sharp';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 45: برنامج إحالات معطّل افتراضياً بنطاق تجريبي موسوم
 * ضد PostgreSQL حقيقي معزول — نسب مرة واحدة عند تسجيل جديد،
 * رفض صريح لا يكسر التسجيل، استحقاق بعد طلب مؤهل مكتمل فقط
 * (COD محصّل كاملاً/تحويل معتمد) بلقطة قواعد، دفتر إلحاقي
 * pending/earned/reversed/expired، عكس عند إرجاع/استرداد،
 * تزامن تسجيل واستحقاق، فشل منتصف معاملة، خصوصية المُحال،
 * إشارات مخاطر مراجعة بشرية بلا حظر، قطع قاعدة 503 وعودة،
 * بقاء بعد إعادة تشغيل API وبذرة متكررة. كل البيانات تجريبية
 * موسومة والمكافأة نقاط داخل النظام فقط لا مال.
 */
describe('Referral program (batch 45)', () => {
  jest.setTimeout(90_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let admin2Token: string;
  let admin3Token: string;
  let customerToken: string;
  let sellerToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
  const REFERRER_ID = 'user-demo-customer';
  const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';

  async function otpCode(phone: string): Promise<string> {
    await prisma.otpChallenge.deleteMany({ where: { phone: `+967${phone}` } });
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    return req.body.data.devOtp as string;
  }
  async function login(phone: string, ua?: string): Promise<string> {
    const code = await otpCode(phone);
    let req = http().post('/auth/otp/verify');
    if (ua) req = req.set('user-agent', ua);
    const verify = await req.send({ phone, code }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  async function register(
    phone: string,
    referralCode?: string,
    ua?: string,
  ) {
    const code = await otpCode(phone);
    let req = http().post('/auth/otp/verify');
    if (ua) req = req.set('user-agent', ua);
    const verify = await req.send({
      phone, code,
      ...(referralCode ? { referralCode } : {}),
    }).expect(200);
    return {
      token: verify.body.data.tokens.accessToken as string,
      user: verify.body.data.user,
      isNewUser: verify.body.data.isNewUser as boolean,
      referral: verify.body.data.referral,
    };
  }
  async function inviteAndLogin(phone: string, staffRole: string) {
    await http().post('/admin/staff/invite').set(bearer(adminToken))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` }).expect(200);
    return login(phone);
  }
  async function rules() {
    const res = await http().get('/admin/referrals/rules')
      .set(bearer(adminToken)).expect(200);
    return res.body.data;
  }
  async function enableDemo(extra: Record<string, unknown> = {}) {
    const current = await rules();
    const res = await http().patch('/admin/referrals/rules')
      .set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'demo', version: current.version,
        reason: 'تفعيل تجريبي موسوم لاختبار الإحالات', ...extra,
      }).expect(200);
    return res.body.data;
  }
  async function myReferrals(token = customerToken) {
    const res = await http().get('/customer/referrals')
      .set(bearer(token)).expect(200);
    return res.body.data;
  }
  async function address(token: string) {
    const res = await http().post('/customer/addresses')
      .set(bearer(token)).send({
        label: 'المنزل', recipientName: 'عميل اختبار', phone: '771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        neighborhood: 'حي الجامعة', street: 'شارع التحرير',
      }).expect(201);
    return res.body.data;
  }
  async function placeOrder(token: string, quantity = 2, extra = {}) {
    const addr = await address(token);
    await http().post('/cart/items').set(bearer(token))
      .send({ ...RICE, quantity }).expect(201);
    const res = await http().post('/checkout').set(bearer(token))
      .send({ addressId: addr.id, ...extra });
    expect(res.status).toBe(201);
    return res.body.data;
  }
  async function deliverCod(
    order: { id: string; totalYer: number },
    token: string,
    collectYer?: number,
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
    const collect = collectYer ?? order.totalYer;
    if (collect >= order.totalYer) {
      await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
        .set(bearer(driverToken))
        .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    } else if (collect > 0) {
      await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
        .set(bearer(driverToken))
        .send({
          outcome: 'partial', amountYer: collect,
          reason: 'دفع العميل جزءاً وبقي الباقي موثقاً',
        }).expect(201);
    }
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(token)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    return shipment;
  }
  async function loyaltyBalance(customerId: string, isDemo = true) {
    const agg = await prisma.loyaltyLedgerEntry.aggregate({
      where: { customerId, isDemo }, _sum: { points: true },
    });
    return agg._sum.points ?? 0;
  }
  async function createApp(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const created = moduleRef.createNestApplication();
    await created.init();
    return created;
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    app = await createApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    adminToken = await login('770000004');
    customerToken = await login('770000001');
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
  });

  afterAll(async () => { await app.close(); });

  it('Seed معطّل تجريبي موسوم: افتراضيات معلنة ولا رموز/إحالات مزروعة ونسب مرفوض بلا كسر تسجيل', async () => {
    const current = await rules();
    expect(current).toMatchObject({
      isEnabled: false, scope: 'demo', isDemo: true,
      referrerRewardPoints: 100, refereeRewardPoints: 50,
      minQualifyingOrderYer: 5000, attributionExpiryDays: 90,
      rewardExpiryDays: 365,
    });
    expect(current.disclaimerAr).toContain('معطّل');
    expect(current.defaultsNoteAr).toContain('لا أرقام تجارية مقررة');
    expect(await prisma.referral.count()).toBe(0);
    expect(await prisma.referralCode.count()).toBe(0);

    const mine = await myReferrals();
    expect(mine.code).toMatch(/^YM-[A-Z2-9]{10}$/);
    expect(mine.code).not.toContain('770000001');
    expect(mine.sharePath).toBe(`/?ref=${mine.code}`);
    expect(mine.shareTextAr).toContain('معطّل');
    expect(mine.counts).toMatchObject({ total: 0, pending: 0, earned: 0 });
    // رمز ثابت عند إعادة الطلب، واحد نشط فقط.
    expect((await myReferrals()).code).toBe(mine.code);
    expect(await prisma.referralCode.count({
      where: { customerId: REFERRER_ID, status: 'active' },
    })).toBe(1);

    const referee = await register('771100001', mine.code);
    expect(referee.isNewUser).toBe(true);
    expect(referee.referral).toMatchObject({
      status: 'rejected', code: 'REFERRAL_DISABLED',
    });
    expect(await prisma.referral.count()).toBe(0);
  });

  it('نسب مرة واحدة ورفض صريح: غير صالح/ذات/حساب قائم/رمز ملغى، وخصوصية المُحال', async () => {
    await enableDemo();
    const mine = await myReferrals();

    const invalid = await register('771100002', 'YM-XXXXXXXXXX');
    expect(invalid.referral).toMatchObject({
      status: 'rejected', code: 'REFERRAL_CODE_INVALID_OR_EXPIRED',
    });
    const badFormat = await register('771100003', 'not-a-code');
    expect(badFormat.referral.code).toBe('REFERRAL_CODE_INVALID');

    // إحالة ذات: المُحيل نفسه يدخل برمزه.
    const selfCode = await otpCode('770000001');
    const self = await http().post('/auth/otp/verify')
      .send({ phone: '770000001', code: selfCode, referralCode: mine.code })
      .expect(200);
    expect(self.body.data.referral.code).toBe('REFERRAL_SELF_NOT_ALLOWED');

    const referee = await register('771100004', mine.code);
    expect(referee.referral).toMatchObject({ status: 'attributed', isDemo: true });
    // حساب قائم يعيد الدخول بالرمز: لا إعادة نسب.
    const againCode = await otpCode('771100004');
    const again = await http().post('/auth/otp/verify')
      .send({ phone: '771100004', code: againCode, referralCode: mine.code })
      .expect(200);
    expect(again.body.data.referral.code).toBe('REFERRAL_EXISTING_ACCOUNT');
    expect(await prisma.referral.count()).toBe(1);

    // خصوصية: المُحيل يرى عدداً وحالة مجملة فقط بلا هاتف/عنوان/طلبات.
    const view = await myReferrals();
    expect(view.counts).toMatchObject({ total: 1, pending: 1, demo: 1 });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain('771100004');
    expect(serialized).not.toContain(referee.user.id);
    expect(view.privacyNoteAr).toContain('لا هاتف ولا عنوان');

    // إعادة توليد تلغي القديم: تسجيل جديد به يُرفض صراحة.
    const regenerated = await http()
      .post('/customer/referrals/code/regenerate')
      .set(bearer(customerToken)).send({}).expect(200);
    expect(regenerated.body.data.code).not.toBe(mine.code);
    const expired = await register('771100005', mine.code);
    expect(expired.referral.code).toBe('REFERRAL_CODE_INVALID_OR_EXPIRED');
    const fresh = await register('771100006', regenerated.body.data.code);
    expect(fresh.referral.status).toBe('attributed');
    expect(await prisma.referral.count()).toBe(2);
  });

  it('استحقاق COD: جزئي لا يستحق وكامل يستحق الطرفين بلقطة ودفتر، وتقييم متزامن بلا ازدواج', async () => {
    await enableDemo();
    const mine = await myReferrals();
    const referee = await register('771100010', mine.code);
    expect(referee.referral.status).toBe('attributed');
    const order = await placeOrder(referee.token, 2); // 19000 + رسم
    const half = Math.floor(order.totalYer / 2);
    const shipment = await deliverCod(order, referee.token, half);
    // مسلّم لكن COD غير محصّل كاملاً: لا استحقاق بعد.
    let referral = await prisma.referral.findFirstOrThrow();
    expect(referral.status).toBe('pending');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(0);
    expect(await loyaltyBalance(referee.user.id)).toBe(0);

    await http().post(`/admin/shipments/${shipment.id}/cod-collection`)
      .set(bearer(adminToken))
      .send({ outcome: 'full', amountYer: order.totalYer - half })
      .expect(201);
    referral = await prisma.referral.findFirstOrThrow();
    expect(referral).toMatchObject({
      status: 'earned',
      qualifyingOrderId: order.id,
      snapshotReferrerPoints: 100,
      snapshotRefereePoints: 50,
      snapshotMinOrderYer: 5000,
      isDemo: true,
    });
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
    expect(await loyaltyBalance(referee.user.id)).toBe(50);
    expect(await loyaltyBalance(REFERRER_ID, false)).toBe(0);
    const ledger = await prisma.referralLedgerEntry.findMany({
      orderBy: { seq: 'asc' },
    });
    expect(ledger.map((e) => e.entryType))
      .toEqual(['pending', 'earned', 'earned']);
    expect(ledger.filter((e) => e.entryType === 'earned')
      .map((e) => e.points).sort((a, b) => a - b)).toEqual([50, 100]);

    // تغيير القواعد لاحقاً لا يغيّر اللقطة المستحقة.
    const current = await rules();
    await http().patch('/admin/referrals/rules').set(bearer(adminToken))
      .send({
        referrerRewardPoints: 999, version: current.version,
        reason: 'تغيير بعد الاستحقاق لاختبار اللقطة',
      }).expect(200);
    referral = await prisma.referral.findFirstOrThrow();
    expect(referral.snapshotReferrerPoints).toBe(100);

    // تقييم متزامن مكرر: already_earned بلا نقاط ثانية.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => http()
        .post('/admin/referrals/evaluate-order')
        .set(bearer(adminToken)).send({ orderId: order.id })),
    );
    for (const res of results) {
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('already_earned');
    }
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
    expect(await prisma.referralLedgerEntry.count({
      where: { entryType: 'earned' },
    })).toBe(2);

    // طلب ثانٍ مؤهل لا يستحق مرة أخرى.
    const second = await placeOrder(referee.token, 2);
    await deliverCod(second, referee.token);
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
    expect(await loyaltyBalance(referee.user.id)).toBe(50);
  });

  it('حد أدنى: طلب تحت الحد لا يستحق ويبقى معلّقاً لطلب مؤهل لاحق', async () => {
    await enableDemo({ minQualifyingOrderYer: 10000 });
    const mine = await myReferrals();
    const referee = await register('771100020', mine.code);
    const small = await placeOrder(referee.token, 1); // 9500 < 10000
    await deliverCod(small, referee.token);
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('pending');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(0);
    const evaluated = await http()
      .post('/admin/referrals/evaluate-order')
      .set(bearer(adminToken)).send({ orderId: small.id }).expect(200);
    expect(evaluated.body.data).toMatchObject({
      status: 'not_eligible', reason: 'below_min_qualifying_order',
    });
    const big = await placeOrder(referee.token, 2);
    await deliverCod(big, referee.token);
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('earned');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
  });

  it('تحويل يدوي: لا استحقاق قبل الاعتماد والتسليم، واستحقاق بعدهما', async () => {
    await enableDemo();
    const account = await http().post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken))
      .send({
        code: 'demo-referral', providerNameAr: 'حساب تجريبي موسوم',
        providerNameEn: 'Labeled demo account',
        accountHolderName: 'متجر تجريبي', accountNumberDisplay: '****1234',
        instructionsAr: 'حوّل ثم ارفع الإيصال (تجريبي)',
        instructionsEn: 'Transfer then upload receipt (demo)',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201);
    const mine = await myReferrals();
    const referee = await register('771100030', mine.code);
    const order = await placeOrder(referee.token, 2, {
      paymentMethod: 'manual_transfer',
      transferAccountId: account.body.data.id,
    });
    const payment = await http().get(`/orders/${order.id}/payment`)
      .set(bearer(referee.token)).expect(200);
    const receipt = await sharp({
      create: {
        width: 24, height: 24, channels: 3,
        background: { r: 40, g: 90, b: 140 },
      },
    }).png().toBuffer();
    const intent = await http()
      .post(`/orders/${order.id}/payment/receipt/upload-intent`)
      .set(bearer(referee.token))
      .send({
        declaredSizeBytes: receipt.length, declaredMimeType: 'image/png',
        declaredAmountYer: order.totalYer, senderName: 'عميل اختبار',
        transferReference: 'TRX-REFERRAL-1',
      }).expect(201);
    await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(receipt).expect(200);
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('pending');
    await http().post(`/admin/payments/${payment.body.data.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${payment.body.data.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    // معتمد لكن غير مسلّم: لا استحقاق بعد.
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('pending');
    await deliverCod(order, referee.token, 0);
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('earned');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
    expect(await loyaltyBalance(referee.user.id)).toBe(50);
  });

  it('إلغاء قبل الاستحقاق يبقي النسب، وإرجاع/استرداد كامل يعكس بقيود عكسية بلا حذف', async () => {
    await enableDemo();
    const mine = await myReferrals();
    const referee = await register('771100040', mine.code);
    const cancelled = await placeOrder(referee.token, 2);
    await http().post(`/orders/${cancelled.id}/cancel`)
      .set(bearer(referee.token)).send({}).expect(200);
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('pending');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(0);

    const order = await placeOrder(referee.token, 2);
    await deliverCod(order, referee.token);
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
    expect(await loyaltyBalance(referee.user.id)).toBe(50);

    // إرجاع كامل واسترداد منفذ: عكس الطرفين.
    const item = await prisma.orderItem.findFirstOrThrow({
      where: { orderId: order.id },
    });
    const created = await http().post('/customer/returns')
      .set(bearer(referee.token))
      .send({
        orderId: order.id, reasonCategory: 'damaged',
        description: 'منتج تالف',
        items: [{ orderItemId: item.id, quantity: 2 }],
      }).expect(201);
    const returnId = created.body.data.id;
    const returnItemId = created.body.data.items[0].id;
    await http().post(`/seller/returns/${returnId}/approve`)
      .set(bearer(sellerToken)).send({ reason: 'نقبل الإرجاع' }).expect(200);
    await http().post(`/admin/returns/${returnId}/pickup-pending`)
      .set(bearer(adminToken)).send({ reason: 'بانتظار الاستلام' }).expect(200);
    await http().post(`/admin/returns/${returnId}/received`)
      .set(bearer(adminToken)).send({ reason: 'استلمنا فعلياً' }).expect(200);
    await http().post(`/admin/returns/${returnId}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص',
        items: [{ returnItemId, outcome: 'restockable', receivedQuantity: 2 }],
      }).expect(200);
    const refund = await http().post(`/admin/returns/${returnId}/refunds`)
      .set(bearer(adminToken))
      .send({ amountYer: 19000, reason: 'رد قيمة المرتجع كاملة' })
      .expect(201);
    await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'راجعت الفحص والمدفوع' })
      .expect(200);
    await http().post(`/admin/refunds/${refund.body.data.id}/execute`)
      .set(bearer(admin3Token))
      .send({
        reason: 'تنفيذ رد موثق', executionMethod: 'cash',
        executionReference: 'CASH-REFERRAL-1',
      }).expect(200);

    const referral = await prisma.referral.findFirstOrThrow();
    expect(referral.status).toBe('reversed');
    expect(referral.reversalReason).toContain('استرداد');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(0);
    expect(await loyaltyBalance(referee.user.id)).toBe(0);
    const ledger = await prisma.referralLedgerEntry.findMany({
      orderBy: { seq: 'asc' },
    });
    expect(ledger.map((e) => e.entryType))
      .toEqual(['pending', 'earned', 'earned', 'reversed', 'reversed']);
    expect(ledger.filter((e) => e.entryType === 'reversed')
      .every((e) => e.reversalOfId)).toBe(true);

    // لا إعادة استحقاق ولا عكس ثانٍ.
    const evaluated = await http()
      .post('/admin/referrals/evaluate-order')
      .set(bearer(adminToken)).send({ orderId: order.id }).expect(200);
    expect(evaluated.body.data.status).toBe('not_eligible');
    const reversedAgain = await http()
      .post(`/admin/referrals/${referral.id}/reverse`)
      .set(bearer(adminToken))
      .send({ reason: 'محاولة عكس ثانية للاختبار' }).expect(200);
    expect(reversedAgain.body.data.replayed).toBe(true);
    expect(await prisma.referralLedgerEntry.count({
      where: { entryType: 'reversed' },
    })).toBe(2);
  });

  it('انتهاء مهلة النسب بفحص مشرف: expired بلا مكافأة ولا تكرار', async () => {
    await enableDemo({ attributionExpiryDays: 1 });
    const mine = await myReferrals();
    const referee = await register('771100050', mine.code);
    await prisma.referral.updateMany({
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const run = await http().post('/admin/referrals/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(run.body.data).toMatchObject({ scanned: 1, expired: 1 });
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('expired');
    const again = await http().post('/admin/referrals/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(again.body.data.expired).toBe(0);
    const order = await placeOrder(referee.token, 2);
    await deliverCod(order, referee.token);
    expect(await loyaltyBalance(REFERRER_ID)).toBe(0);
    expect(await prisma.referralLedgerEntry.count({
      where: { entryType: 'expired' },
    })).toBe(1);
  });

  it('تزامن تسجيلين بنفس الحساب والرمز بلا ازدواج، ورمز واحد لمُحالين مختلفين', async () => {
    await enableDemo();
    const mine = await myReferrals();
    const code = await otpCode('771100060');
    const results = await Promise.all(
      Array.from({ length: 8 }, () => http().post('/auth/otp/verify')
        .send({ phone: '771100060', code, referralCode: mine.code })),
    );
    const ok = results.filter((r) => r.status === 200);
    expect(ok).toHaveLength(1);
    expect(ok[0].body.data.referral.status).toBe('attributed');
    expect(results.filter((r) => r.status === 401)).toHaveLength(7);
    expect(await prisma.referral.count()).toBe(1);
    expect(await prisma.user.count({
      where: { phone: '+967771100060' },
    })).toBe(1);

    const [a, b] = await Promise.all([
      register('771100061', mine.code),
      register('771100062', mine.code),
    ]);
    expect(a.referral.status).toBe('attributed');
    expect(b.referral.status).toBe('attributed');
    expect(await prisma.referral.count()).toBe(3);
  });

  it('إشارات مخاطر مراجعة بشرية فقط: سريعة ونفس جهاز، بلا حظر، ومراجعة وتصدير آمن', async () => {
    await enableDemo();
    const referrerToken = await login('770000001', UA);
    const mine = await myReferrals(referrerToken);
    let last: Awaited<ReturnType<typeof register>> | undefined;
    for (let i = 0; i < 5; i += 1) {
      last = await register(`77110007${i}`, mine.code, UA);
      expect(last.referral.status).toBe('attributed');
    }
    const referrals = await prisma.referral.findMany({
      orderBy: { seq: 'asc' },
    });
    const firstSignals = referrals[0].riskSignals as { code: string }[];
    expect(firstSignals.map((s) => s.code)).toContain('same_device_network');
    const fifth = referrals[4];
    const fifthSignals = fifth.riskSignals as { code: string }[];
    expect(fifthSignals.map((s) => s.code)).toContain('rapid_referrals');
    expect(fifth.reviewStatus).toBe('needs_review');

    // لا حظر تلقائي: طلب الخامس المؤهل يستحق رغم الإشارة.
    const order = await placeOrder(last!.token, 2);
    await deliverCod(order, last!.token);
    expect((await prisma.referral.findUniqueOrThrow({
      where: { id: fifth.id },
    })).status).toBe('earned');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);

    // مراجعة بشرية موثقة بسبب.
    const reviewed = await http()
      .post(`/admin/referrals/${fifth.id}/review`)
      .set(bearer(adminToken))
      .send({ decision: 'reviewed', reason: 'راجعت الإشارات يدوياً ولا إجراء' })
      .expect(200);
    expect(reviewed.body.data.reviewStatus).toBe('reviewed');
    expect(reviewed.body.data.referee.phoneMasked).toContain('•••••');
    expect(JSON.stringify(reviewed.body.data)).not.toContain('771100074');

    // تصدير CSV آمن من حقن الصيغ وبهواتف مقنّعة فقط.
    await prisma.user.update({
      where: { id: last!.user.id }, data: { nameAr: '=2+2' },
    });
    const csv = await http().get('/admin/referrals/export?format=csv')
      .set(bearer(adminToken)).expect(200);
    expect(csv.text).toContain("'=2+2");
    expect(csv.text).not.toContain('771100074');
    expect(csv.text).toContain('تجريبية موسومة');
    const json = await http().get('/admin/referrals/export?format=json')
      .set(bearer(adminToken)).expect(200);
    expect(json.body.referrals).toHaveLength(5);
    const audit = await http().get('/admin/audit?source=referrals')
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data.length).toBeGreaterThan(0);
    expect(audit.body.data[0].source).toBe('referrals');
  });

  it('صلاحيات فرعية فشل-مغلق وتفعيل حقيقي للمالك بتأكيد فقط وفصل نطاق', async () => {
    const operations = await inviteAndLogin('770000121', 'operations');
    const finance = await inviteAndLogin('770000122', 'finance');
    const support = await inviteAndLogin('770000123', 'support');
    const reviewer = await inviteAndLogin('770000124', 'reviewer');
    const readonly = await inviteAndLogin('770000125', 'readonly');
    for (const token of [operations, finance, support]) {
      await http().get('/admin/referrals/rules').set(bearer(token)).expect(200);
      await http().get('/admin/referrals').set(bearer(token)).expect(200);
      await http().get('/admin/referrals/report').set(bearer(token)).expect(200);
    }
    for (const token of [reviewer, readonly, sellerToken, driverToken, customerToken]) {
      const res = await http().get('/admin/referrals/rules').set(bearer(token));
      expect(res.status).toBe(403);
    }
    const current = await rules();
    for (const token of [operations, support]) {
      const res = await http().patch('/admin/referrals/rules')
        .set(bearer(token))
        .send({
          isEnabled: true, version: current.version,
          reason: 'محاولة بلا صلاحية كتابة',
        });
      expect(res.status).toBe(403);
      const exp = await http().get('/admin/referrals/export?format=json')
        .set(bearer(token));
      expect(exp.status).toBe(403);
    }
    // مالية تكتب تجريبياً لكن الحقيقي للمالك وحده.
    await http().patch('/admin/referrals/rules').set(bearer(finance))
      .send({
        isEnabled: true, scope: 'demo', version: current.version,
        reason: 'تفعيل تجريبي بصلاحية مالية',
      }).expect(200);
    const afterDemo = await rules();
    const financeReal = await http().patch('/admin/referrals/rules')
      .set(bearer(finance))
      .send({
        isEnabled: true, scope: 'real', confirmRealActivation: true,
        version: afterDemo.version, reason: 'مالية تحاول تفعيلاً حقيقياً',
      });
    expect(financeReal.status).toBe(403);
    expect(financeReal.body.code).toBe('REFERRAL_REAL_OWNER_ONLY');
    const noConfirm = await http().patch('/admin/referrals/rules')
      .set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'real', version: afterDemo.version,
        reason: 'تفعيل حقيقي بلا تأكيد',
      });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.code).toBe('REFERRAL_REAL_CONFIRMATION_REQUIRED');
    const stale = await http().patch('/admin/referrals/rules')
      .set(bearer(adminToken))
      .send({
        isEnabled: false, version: afterDemo.version + 5,
        reason: 'إصدار قديم',
      });
    expect(stale.status).toBe(409);
    await http().patch('/admin/referrals/rules').set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'real', confirmRealActivation: true,
        version: afterDemo.version,
        reason: 'قرار مالك موثق لتفعيل حقيقي في الاختبار',
      }).expect(200);
    // نطاق حقيقي: رمز مُحيل تجريبي لا ينسب.
    const mine = await myReferrals();
    const mismatch = await register('771100080', mine.code);
    expect(mismatch.referral.code).toBe('REFERRAL_SCOPE_MISMATCH');
    expect(await prisma.referral.count()).toBe(0);
  });

  it('نطاق حقيقي بقرار مالك: مكافأة نقاط حقيقية منفصلة عن التجريبي', async () => {
    const current = await rules();
    await http().patch('/admin/referrals/rules').set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'real', confirmRealActivation: true,
        version: current.version,
        reason: 'قرار مالك موثق لاختبار النطاق الحقيقي',
      }).expect(200);
    const referrer = await register('771100090');
    const mine = await myReferrals(referrer.token);
    const referee = await register('771100091', mine.code);
    expect(referee.referral).toMatchObject({
      status: 'attributed', isDemo: false,
    });
    const order = await placeOrder(referee.token, 2);
    await deliverCod(order, referee.token);
    expect(await loyaltyBalance(referrer.user.id, false)).toBe(100);
    expect(await loyaltyBalance(referee.user.id, false)).toBe(50);
    expect(await loyaltyBalance(referrer.user.id, true)).toBe(0);
    const report = await http().get('/admin/referrals/report?scope=all')
      .set(bearer(adminToken)).expect(200);
    expect(report.body.data.byStatus).toContainEqual(
      expect.objectContaining({ scope: 'real', status: 'earned', referrals: 1 }),
    );
  });

  it('فشل منتصف معاملة الاستحقاق: لا نقاط جزئية ولا حالة مستحقة، ثم نجاح نظيف', async () => {
    const mine = await myReferrals();
    // نسب يحتاج تفعيلاً؛ فعّل ثم عطّل قبل التسليم لعزل التقييم.
    await enableDemo();
    const referee = await register('771100100', mine.code);
    const order = await placeOrder(referee.token, 2);
    const enabled = await rules();
    await http().patch('/admin/referrals/rules').set(bearer(adminToken))
      .send({
        isEnabled: false, version: enabled.version,
        reason: 'تعطيل مؤقت لعزل فشل التقييم',
      }).expect(200);
    await deliverCod(order, referee.token);
    expect((await prisma.referral.findFirstOrThrow()).status).toBe('pending');
    await enableDemo();

    const admin = new Client({
      connectionString: process.env.DIRECT_URL as string,
    });
    await admin.connect();
    try {
      await admin.query(`
        CREATE OR REPLACE FUNCTION batch45_fail_referral_earned()
        RETURNS trigger AS $$ BEGIN
          IF NEW.entry_type = 'earned' THEN
            RAISE EXCEPTION 'batch45 injected failure';
          END IF;
          RETURN NEW;
        END; $$ LANGUAGE plpgsql`);
      await admin.query(`
        CREATE TRIGGER batch45_fail_referral_earned
        BEFORE INSERT ON referral_ledger_entries
        FOR EACH ROW EXECUTE FUNCTION batch45_fail_referral_earned()`);
      const failed = await http()
        .post('/admin/referrals/evaluate-order')
        .set(bearer(adminToken)).send({ orderId: order.id });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect((await prisma.referral.findFirstOrThrow()).status).toBe('pending');
      expect(await prisma.referralLedgerEntry.count({
        where: { entryType: 'earned' },
      })).toBe(0);
      expect(await loyaltyBalance(REFERRER_ID)).toBe(0);
      expect(await loyaltyBalance(referee.user.id)).toBe(0);
    } finally {
      await admin.query(
        'DROP TRIGGER IF EXISTS batch45_fail_referral_earned ON referral_ledger_entries',
      );
      await admin.query(
        'DROP FUNCTION IF EXISTS batch45_fail_referral_earned()',
      );
      await admin.end();
    }
    const evaluated = await http()
      .post('/admin/referrals/evaluate-order')
      .set(bearer(adminToken)).send({ orderId: order.id }).expect(200);
    expect(evaluated.body.data.status).toBe('earned');
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
    expect(await loyaltyBalance(referee.user.id)).toBe(50);
  });

  it('بقاء بعد إعادة تشغيل API وبذرة متكررة بلا إحالات مزروعة ولا تصفير قواعد', async () => {
    await enableDemo();
    const mine = await myReferrals();
    const referee = await register('771100110', mine.code);
    const order = await placeOrder(referee.token, 2);
    await deliverCod(order, referee.token);
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);

    await app.close();
    app = await createApp();
    prisma = app.get(PrismaService);
    const view = await myReferrals();
    expect(view.code).toBe(mine.code);
    expect(view.counts).toMatchObject({ total: 1, earned: 1 });
    const { seedDatabase } = await import('../prisma/seed');
    await seedDatabase(prisma as never);
    await seedDatabase(prisma as never);
    expect(await prisma.referral.count()).toBe(1);
    expect(await prisma.referralCode.count()).toBe(1);
    expect((await rules()).isEnabled).toBe(true);
    expect(await loyaltyBalance(REFERRER_ID)).toBe(100);
  });

  it('قطع قاعدة 503 صريح وعودة بالبيانات', async () => {
    await enableDemo();
    const mine = await myReferrals();
    await register('771100120', mine.code);
    const directUrl = process.env.DIRECT_URL as string;
    const database = new URL(directUrl).pathname.replace(/^\//, '');
    expect(database).toMatch(/^yemen_market_test(_[a-z0-9_]+)?$/);
    const admin = new Client({
      connectionString: (() => {
        const url = new URL(directUrl);
        url.pathname = '/postgres';
        return url.toString();
      })(),
    });
    await admin.connect();
    try {
      await admin.query(
        `ALTER DATABASE "${database}" WITH ALLOW_CONNECTIONS false`,
      );
      await prisma.$disconnect();
      const res = await http().get('/customer/referrals')
        .set(bearer(customerToken));
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      await admin.query(
        `ALTER DATABASE "${database}" WITH ALLOW_CONNECTIONS true`,
      );
      await admin.end();
    }
    let recovered: request.Response | undefined;
    for (let i = 0; i < 20; i += 1) {
      recovered = await http().get('/customer/referrals')
        .set(bearer(customerToken));
      if (recovered.status === 200) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(recovered?.status).toBe(200);
    expect(recovered?.body.data.code).toBe(mine.code);
    expect(recovered?.body.data.counts.total).toBe(1);
  });
});
