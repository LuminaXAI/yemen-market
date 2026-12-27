import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import sharp from 'sharp';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 39: ولاء ونقاط ومحفظة مكافآت ضد PostgreSQL حقيقي معزول.
 * قواعد معطّلة/تجريبية موسومة افتراضياً، دفتر إلحاقي ورصيد مشتق
 * ودفعات FIFO، كسب عند اكتمال الدفع فعلياً (COD تناسبي وتحويل
 * بعد الاعتماد)، استبدال بسقف وخطوة وحد أدنى، إلغاء وانتهاء
 * وإرجاع جزئي/كامل، تزامن آخر نقاط وعدم تكرار وعزل وصلاحيات
 * فرعية وفصل تجريبي/حقيقي. كل البيانات تجريبية موسومة.
 */
describe('Loyalty points wallet (batch 39)', () => {
  jest.setTimeout(60_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let admin2Token: string;
  let admin3Token: string;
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
  async function inviteAndLogin(phone: string, staffRole: string): Promise<string> {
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
  async function rules() {
    const res = await http().get('/admin/loyalty/rules')
      .set(bearer(adminToken)).expect(200);
    return res.body.data;
  }
  async function enableDemo(extra: Record<string, unknown> = {}) {
    const current = await rules();
    const res = await http().patch('/admin/loyalty/rules')
      .set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'demo', version: current.version,
        reason: 'تفعيل تجريبي موسوم لاختبار الولاء', ...extra,
      }).expect(200);
    return res.body.data;
  }
  async function adjust(
    points: number,
    customerId = CUSTOMER_ID,
    scope = 'demo',
    token = adminToken,
    key = `adjust-${randomUUID()}`,
  ) {
    return http().post(`/admin/loyalty/accounts/${customerId}/adjust`)
      .set(bearer(token))
      .send({
        points, scope, idempotencyKey: key,
        reason: 'تعديل نقاط اختبار بسبب موثق',
      });
  }
  async function wallet(token = customerToken) {
    const res = await http().get('/customer/loyalty')
      .set(bearer(token)).expect(200);
    return res.body.data;
  }
  async function addCart(token: string, quantity = 2) {
    await http().post('/cart/items').set(bearer(token))
      .send({ ...RICE, quantity }).expect(201);
  }
  async function checkout(
    token: string,
    addressId: string,
    extra: Record<string, unknown> = {},
    key?: string,
  ) {
    const req = http().post('/checkout').set(bearer(token));
    if (key) req.set('Idempotency-Key', key);
    return req.send({ addressId, ...extra });
  }
  async function deliverCod(
    order: { id: string; totalYer: number },
    collectYer?: number,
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
  async function balanceOf(customerId = CUSTOMER_ID, isDemo = true) {
    const agg = await prisma.loyaltyLedgerEntry.aggregate({
      where: { customerId, isDemo }, _sum: { points: true },
    });
    return agg._sum.points ?? 0;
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
  });

  afterAll(async () => { await app.close(); });

  it('Seed معطّل تجريبي موسوم: لا كسب ولا استبدال ولا نقاط مزروعة', async () => {
    const current = await rules();
    expect(current).toMatchObject({
      isEnabled: false, scope: 'demo', isDemo: true,
      earnPerYer: 1000, redeemYerPerPoint: 10,
      minRedeemPoints: 100, redeemStepPoints: 10,
      maxRedeemPercent: 20, expiryDays: 365,
    });
    expect(current.disclaimerAr).toContain('ليست مالاً حقيقياً');
    expect(await prisma.loyaltyLedgerEntry.count()).toBe(0);
    expect(await prisma.loyaltyAccount.count()).toBe(0);
    const w = await wallet();
    expect(w.balanceDemoPoints).toBe(0);
    expect(w.balanceRealPoints).toBe(0);
    expect(w.appliesToYou).toBe(false);

    const addr = await address();
    await addCart(customerToken);
    const rejected = await checkout(customerToken, addr.id, {
      loyaltyPointsToRedeem: 100,
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe('LOYALTY_DISABLED');
    const ok = await checkout(customerToken, addr.id);
    expect(ok.status).toBe(201);
    expect(ok.body.data.loyalty).toBeUndefined();
    expect(ok.body.data.loyaltyDiscountYer).toBe(0);
    await deliverCod(ok.body.data);
    expect(await prisma.loyaltyLedgerEntry.count()).toBe(0);
    expect((await wallet()).balanceDemoPoints).toBe(0);
  });

  it('استبدال وكسب كاملان: خصم منصة لا ينقص مستحق البائع ورصيد مشتق', async () => {
    await enableDemo();
    const key = `adjust-${randomUUID()}`;
    const first = await adjust(500, CUSTOMER_ID, 'demo', adminToken, key);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({
      created: true, balanceDemoPoints: 500, isDemo: true,
    });
    const replay = await adjust(500, CUSTOMER_ID, 'demo', adminToken, key);
    expect(replay.body.data).toMatchObject({
      created: false, idempotentReplay: true, balanceDemoPoints: 500,
    });

    const addr = await address();
    await addCart(customerToken); // أرز ×2 = 19000
    const preview = await http().post('/checkout/preview')
      .set(bearer(customerToken))
      .send({ addressId: addr.id, loyaltyPointsToRedeem: 200 }).expect(200);
    // سقف 20% من 19000 = 3800 ريال = 380 نقطة.
    expect(preview.body.data.loyalty).toMatchObject({
      balancePoints: 500, maxPoints: 380, requestedPoints: 200,
      discountYer: 2000, isDemo: true,
    });
    expect(preview.body.data.loyaltyDiscountYer).toBe(2000);

    const placed = await checkout(customerToken, addr.id, {
      loyaltyPointsToRedeem: 200,
    }, 'loyalty-checkout-key-1');
    expect(placed.status).toBe(201);
    const order = placed.body.data;
    expect(order.subtotalYer).toBe(19000);
    expect(order.loyaltyPointsRedeemed).toBe(200);
    expect(order.loyaltyDiscountYer).toBe(2000);
    expect(order.totalYer)
      .toBe(19000 - 2000 + order.deliveryFeeYer);
    expect(order.loyalty).toMatchObject({
      scope: 'demo', isDemo: true, earnPerYer: 1000,
    });
    expect(await balanceOf()).toBe(300);

    // إعادة إرسال بنفس المفتاح والجسم: طلب واحد وحركة استبدال واحدة.
    const again = await checkout(customerToken, addr.id, {
      loyaltyPointsToRedeem: 200,
    }, 'loyalty-checkout-key-1');
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(order.id);
    expect(await prisma.loyaltyLedgerEntry.count({
      where: { orderId: order.id, entryType: 'redeem' },
    })).toBe(1);
    expect(await balanceOf()).toBe(300);

    await deliverCod(order);
    // كسب: floor((19000-2000)/1000)=17.
    expect(await balanceOf()).toBe(317);
    const earn = await prisma.loyaltyLedgerEntry.findFirstOrThrow({
      where: { orderId: order.id, entryType: 'earn' },
    });
    expect(earn.points).toBe(17);
    expect(earn.isDemo).toBe(true);
    expect(earn.expiresAt).not.toBeNull();
    // كلفة منصة منفصلة ومستحق بائع بإجمالي العناصر كاملاً.
    const cost = await prisma.financialLedgerEntry.findFirstOrThrow({
      where: { orderId: order.id, entryType: 'platform_loyalty_discount' },
    });
    expect(cost.amountYer).toBe(-2000);
    const payable = await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(payable.grossYer).toBe(19000);
    // دفتر: رصيد = مجموع، ومتبقي الدفعات = الرصيد.
    const lots = await prisma.$queryRaw<{ remaining: number }[]>`
      SELECT COALESCE(SUM(remaining), 0)::int AS remaining FROM (
        SELECT e.points - COALESCE(SUM(c.points), 0) AS remaining
        FROM loyalty_ledger_entries e
        LEFT JOIN loyalty_lot_consumptions c ON c.lot_entry_id = e.id
        WHERE e.customer_id = ${CUSTOMER_ID} AND e.is_demo = true
          AND e.points > 0
        GROUP BY e.id, e.points
        HAVING e.points - COALESCE(SUM(c.points), 0) > 0
      ) lots`;
    expect(Number(lots[0].remaining)).toBe(317);
  });

  it('حدود معلنة: حد أدنى وخطوة وسقف ورصيد وحقول مجهولة وفلاتر فاسدة', async () => {
    await enableDemo();
    await adjust(500);
    const addr = await address();
    await addCart(customerToken);
    const cases: [number, string][] = [
      [50, 'LOYALTY_BELOW_MINIMUM'],
      [105, 'LOYALTY_STEP_INVALID'],
      [400, 'LOYALTY_REDEEM_CAP_EXCEEDED'],
      [600, 'LOYALTY_INSUFFICIENT_POINTS'],
    ];
    for (const [points, code] of cases) {
      const res = await http().post('/checkout/preview')
        .set(bearer(customerToken))
        .send({ addressId: addr.id, loyaltyPointsToRedeem: points });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.body.code).toBe(code);
    }
    const unknown = await http().post('/customer/loyalty/preview')
      .set(bearer(customerToken))
      .send({ itemsAfterCouponYer: 19000, customerId: 'غيري' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('UNKNOWN_FIELD');
    const badFilter = await http()
      .get('/customer/loyalty/entries?type=earn;DROP')
      .set(bearer(customerToken));
    expect(badFilter.status).toBe(400);
    const badScope = await http()
      .get('/customer/loyalty/entries?scope=everything')
      .set(bearer(customerToken));
    expect(badScope.status).toBe(400);
    // عزل: عميل آخر لا يرى حركات الأول ولا رصيده.
    const other = await wallet(customer2Token);
    expect(other.balanceDemoPoints).toBe(0);
    const otherEntries = await http().get('/customer/loyalty/entries')
      .set(bearer(customer2Token)).expect(200);
    expect(otherEntries.body.data).toHaveLength(0);
    const mine = await http().get('/customer/loyalty/entries?scope=demo')
      .set(bearer(customerToken)).expect(200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({
      entryType: 'admin_adjust', points: 500, isDemo: true,
    });
  });

  it('تزامن آخر نقاط: طلبان مباشران متزامنان وواحد فقط يستبدل', async () => {
    await enableDemo();
    await adjust(200);
    const direct = () => http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، حي الجامعة',
      items: [{ ...RICE, quantity: 2 }],
      paymentMethod: 'cod', loyaltyPointsToRedeem: 200,
    });
    const [a, b] = await Promise.all([direct(), direct()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('LOYALTY_INSUFFICIENT_POINTS');
    expect(await balanceOf()).toBe(0);
    expect(await prisma.loyaltyLedgerEntry.count({
      where: { entryType: 'redeem' },
    })).toBe(1);
  });

  it('إلغاء طلب يعيد النقاط المستبدلة مرة واحدة', async () => {
    await enableDemo();
    await adjust(500);
    const addr = await address();
    await addCart(customerToken);
    const placed = await checkout(customerToken, addr.id, {
      loyaltyPointsToRedeem: 200,
    });
    expect(placed.status).toBe(201);
    expect(await balanceOf()).toBe(300);
    await http().post(`/orders/${placed.body.data.id}/cancel`)
      .set(bearer(customerToken)).send({}).expect(200);
    expect(await balanceOf()).toBe(500);
    const reversal = await prisma.loyaltyLedgerEntry.findFirstOrThrow({
      where: { orderId: placed.body.data.id, entryType: 'reversal' },
    });
    expect(reversal.points).toBe(200);
    const again = await http()
      .post(`/orders/${placed.body.data.id}/cancel`)
      .set(bearer(customerToken)).send({});
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(await balanceOf()).toBe(500);
    expect(await prisma.loyaltyLedgerEntry.count({
      where: { orderId: placed.body.data.id, entryType: 'reversal' },
    })).toBe(1);
  });

  it('انتهاء صلاحية بفحص مشرف وعمل جدولة معطّل افتراضياً بلا تكرار', async () => {
    await enableDemo();
    await adjust(300);
    await prisma.loyaltyLedgerEntry.updateMany({
      where: { customerId: CUSTOMER_ID, entryType: 'admin_adjust' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const run = await http().post('/admin/loyalty/expire-due')
      .set(bearer(adminToken))
      .send({ scope: 'demo', reason: 'فحص انتهاء اختبار' }).expect(200);
    expect(run.body.data).toMatchObject({
      expiredLots: 1, expiredPoints: 300,
    });
    expect(await balanceOf()).toBe(0);
    const again = await http().post('/admin/loyalty/expire-due')
      .set(bearer(adminToken)).send({ scope: 'demo' }).expect(200);
    expect(again.body.data.expiredPoints).toBe(0);
    expect(await prisma.loyaltyLedgerEntry.count({
      where: { entryType: 'expire' },
    })).toBe(1);

    const jobs = await http().get('/admin/scheduler/jobs')
      .set(bearer(adminToken)).expect(200);
    const job = jobs.body.data.jobs.find(
      (j: { key: string }) => j.key === 'loyalty_points_expiry',
    );
    expect(job).toMatchObject({
      enabled: false, requiredPermission: 'loyalty:write',
    });
  });

  it('COD جزئي: كسب تناسبي مع المحصّل والباقي عند اكتمال التحصيل', async () => {
    await enableDemo();
    const addr = await address();
    await addCart(customerToken); // 19000 + رسم
    const placed = await checkout(customerToken, addr.id);
    expect(placed.status).toBe(201);
    const order = placed.body.data;
    const half = Math.floor(order.totalYer / 2);
    const shipment = await deliverCod(order, half);
    const paidItems = Math.floor((19000 * half) / order.totalYer);
    const expectedFirst = Math.floor(paidItems / 1000);
    expect(await balanceOf()).toBe(expectedFirst);
    await http().post(`/admin/shipments/${shipment.id}/cod-collection`)
      .set(bearer(adminToken))
      .send({ outcome: 'full', amountYer: order.totalYer - half })
      .expect(201);
    expect(await balanceOf()).toBe(19);
    // تحصيل مكرر مرفوض ولا كسب مكرر.
    const dup = await http()
      .post(`/admin/shipments/${shipment.id}/cod-collection`)
      .set(bearer(adminToken))
      .send({ outcome: 'full', amountYer: 1 });
    expect(dup.status).toBeGreaterThanOrEqual(400);
    expect(await balanceOf()).toBe(19);
  });

  it('فصل COD عن التحويل: تعطيل كسب COD في اللقطة يمنع الكسب', async () => {
    await enableDemo({ earnOnCod: false });
    const addr = await address();
    await addCart(customerToken);
    const placed = await checkout(customerToken, addr.id);
    expect(placed.body.data.loyalty.earnOnCod).toBe(false);
    await deliverCod(placed.body.data);
    expect(await balanceOf()).toBe(0);
    expect(await prisma.loyaltyLedgerEntry.count({
      where: { entryType: 'earn' },
    })).toBe(0);
  });

  it('تحويل يدوي: لا كسب قبل اعتماد الإيصال وكسب بعد التسليم المعتمد', async () => {
    await enableDemo();
    const account = await http().post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken))
      .send({
        code: 'demo-loyalty', providerNameAr: 'حساب تجريبي موسوم',
        providerNameEn: 'Labeled demo account',
        accountHolderName: 'متجر تجريبي', accountNumberDisplay: '****1234',
        instructionsAr: 'حوّل ثم ارفع الإيصال (تجريبي)',
        instructionsEn: 'Transfer then upload receipt (demo)',
        isDemo: true, isActive: true, sortOrder: 1,
      });
    expect(account.status).toBe(201);
    const addr = await address();
    await addCart(customerToken);
    const placed = await checkout(customerToken, addr.id, {
      paymentMethod: 'manual_transfer',
      transferAccountId: account.body.data.id,
    });
    expect(placed.status).toBe(201);
    const order = placed.body.data;
    expect(await balanceOf()).toBe(0);
    // إيصال حقيقي واعتماد إدارة: لا كسب قبل الاعتماد.
    const payment = await http().get(`/orders/${order.id}/payment`)
      .set(bearer(customerToken)).expect(200);
    const paymentId = payment.body.data.id;
    const receipt = await sharp({
      create: {
        width: 24, height: 24, channels: 3,
        background: { r: 40, g: 90, b: 140 },
      },
    }).png().toBuffer();
    const intent = await http()
      .post(`/orders/${order.id}/payment/receipt/upload-intent`)
      .set(bearer(customerToken))
      .send({
        declaredSizeBytes: receipt.length, declaredMimeType: 'image/png',
        declaredAmountYer: order.totalYer, senderName: 'عميل اختبار',
        transferReference: 'TRX-LOYALTY-1',
      }).expect(201);
    await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(receipt).expect(200);
    expect(await balanceOf()).toBe(0);
    await http().post(`/admin/payments/${paymentId}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${paymentId}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    expect(await balanceOf()).toBe(0);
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
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(customerToken)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    expect(await balanceOf()).toBe(19);
  });

  it('إرجاع جزئي ثم كامل: إعادة مستبدل وعكس كسب تناسبياً بلا سالب', async () => {
    await enableDemo();
    await adjust(500);
    const addr = await address();
    await addCart(customerToken); // 19000، استبدال 200=2000، كسب 17
    const placed = await checkout(customerToken, addr.id, {
      loyaltyPointsToRedeem: 200,
    });
    const order = placed.body.data;
    await deliverCod(order);
    expect(await balanceOf()).toBe(317);

    async function refundHalf(amountYer: number, reference: string) {
      const item = await prisma.orderItem.findFirstOrThrow({
        where: { orderId: order.id }, orderBy: { seq: 'asc' },
      });
      const created = await http().post('/customer/returns')
        .set(bearer(customerToken))
        .send({
          orderId: order.id, reasonCategory: 'damaged',
          description: 'منتج تالف', items: [{ orderItemId: item.id, quantity: 1 }],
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
          items: [{
            returnItemId, outcome: 'restockable', receivedQuantity: 1,
          }],
        }).expect(200);
      const refund = await http().post(`/admin/returns/${returnId}/refunds`)
        .set(bearer(adminToken))
        .send({ amountYer, reason: 'رد قيمة المرتجع' }).expect(201);
      await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
        .set(bearer(admin2Token)).send({ reason: 'راجعت الفحص والمدفوع' })
        .expect(200);
      await http().post(`/admin/refunds/${refund.body.data.id}/execute`)
        .set(bearer(admin3Token))
        .send({
          reason: 'تنفيذ رد موثق', executionMethod: 'cash',
          executionReference: reference,
        }).expect(200);
      return refund.body.data;
    }

    // نصف العناصر المدفوعة (17000/2=8500): إعادة 100 نقطة وعكس 8.
    await refundHalf(8500, 'CASH-LOYALTY-1');
    expect(await balanceOf()).toBe(317 + 100 - 8);
    // النصف الثاني: إعادة 100 أخرى وعكس 9 الباقية.
    await refundHalf(8500, 'CASH-LOYALTY-2');
    expect(await balanceOf()).toBe(500);
    expect(await balanceOf()).toBeGreaterThanOrEqual(0);
  });

  it('صلاحيات فرعية فشل-مغلق وتدقيق موحد', async () => {
    const operations = await inviteAndLogin('770000111', 'operations');
    const finance = await inviteAndLogin('770000112', 'finance');
    const support = await inviteAndLogin('770000113', 'support');
    const reviewer = await inviteAndLogin('770000114', 'reviewer');
    const readonly = await inviteAndLogin('770000115', 'readonly');
    for (const token of [operations, finance, support]) {
      await http().get('/admin/loyalty/rules').set(bearer(token)).expect(200);
      await http().get('/admin/loyalty/report').set(bearer(token)).expect(200);
    }
    for (const token of [reviewer, readonly, sellerToken, driverToken, customerToken]) {
      const res = await http().get('/admin/loyalty/rules').set(bearer(token));
      expect(res.status).toBe(403);
    }
    const current = await rules();
    for (const token of [operations, support]) {
      const res = await http().patch('/admin/loyalty/rules')
        .set(bearer(token))
        .send({
          isEnabled: true, version: current.version,
          reason: 'محاولة بلا صلاحية كتابة',
        });
      expect(res.status).toBe(403);
      const adj = await adjust(100, CUSTOMER_ID, 'demo', token);
      expect(adj.status).toBe(403);
    }
    // مالية تكتب قواعد تجريبية وتعدّل نقاطاً تجريبية بسبب.
    const enabled = await http().patch('/admin/loyalty/rules')
      .set(bearer(finance))
      .send({
        isEnabled: true, scope: 'demo', version: current.version,
        reason: 'تفعيل تجريبي بصلاحية مالية',
      }).expect(200);
    expect(enabled.body.data.isEnabled).toBe(true);
    const adj = await adjust(120, CUSTOMER_ID, 'demo', finance);
    expect(adj.status).toBe(200);
    const audit = await http().get('/admin/audit?source=loyalty')
      .set(bearer(adminToken)).expect(200);
    const rows = audit.body.data as { source: string }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].source).toBe('loyalty');
  });

  it('قواعد: سبب وإصدار وحد أدنى/خطوة وتفعيل حقيقي للمالك بتأكيد فقط', async () => {
    const current = await rules();
    const noReason = await http().patch('/admin/loyalty/rules')
      .set(bearer(adminToken))
      .send({ isEnabled: true, version: current.version });
    expect(noReason.status).toBe(400);
    const stale = await http().patch('/admin/loyalty/rules')
      .set(bearer(adminToken))
      .send({
        isEnabled: true, version: current.version + 5,
        reason: 'إصدار قديم',
      });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('LOYALTY_RULES_CHANGED');
    const mismatch = await http().patch('/admin/loyalty/rules')
      .set(bearer(adminToken))
      .send({
        minRedeemPoints: 105, redeemStepPoints: 10,
        version: current.version, reason: 'حد لا يقبل القسمة',
      });
    expect(mismatch.status).toBe(400);

    const finance = await inviteAndLogin('770000116', 'finance');
    const financeReal = await http().patch('/admin/loyalty/rules')
      .set(bearer(finance))
      .send({
        isEnabled: true, scope: 'real', confirmRealActivation: true,
        version: current.version, reason: 'مالية تحاول تفعيلاً حقيقياً',
      });
    expect(financeReal.status).toBe(403);
    const noConfirm = await http().patch('/admin/loyalty/rules')
      .set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'real', version: current.version,
        reason: 'تفعيل حقيقي بلا تأكيد',
      });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.code).toBe('LOYALTY_REAL_CONFIRMATION_REQUIRED');
    const real = await http().patch('/admin/loyalty/rules')
      .set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'real', confirmRealActivation: true,
        version: current.version,
        reason: 'قرار مالك موثق لتفعيل حقيقي في الاختبار',
      }).expect(200);
    expect(real.body.data).toMatchObject({ scope: 'real', isDemo: false });
  });

  it('فصل تجريبي/حقيقي: حساب تجريبي لا يكسب حقيقياً وحقيقي منفصل الرصيد', async () => {
    await enableDemo();
    await adjust(500);
    const current = await rules();
    await http().patch('/admin/loyalty/rules').set(bearer(adminToken))
      .send({
        isEnabled: true, scope: 'real', confirmRealActivation: true,
        version: current.version,
        reason: 'قرار مالك موثق للفصل في الاختبار',
      }).expect(200);
    // عميل تجريبي: لا استبدال من رصيده التجريبي في نطاق حقيقي.
    const addr = await address();
    await addCart(customerToken);
    const rejected = await checkout(customerToken, addr.id, {
      loyaltyPointsToRedeem: 100,
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe('LOYALTY_SCOPE_MISMATCH');
    const placed = await checkout(customerToken, addr.id);
    expect(placed.status).toBe(201);
    expect(placed.body.data.loyalty).toBeUndefined();
    await deliverCod(placed.body.data);
    expect(await balanceOf(CUSTOMER_ID, true)).toBe(500);
    expect(await balanceOf(CUSTOMER_ID, false)).toBe(0);

    // عميل حقيقي جديد (غير تجريبي): تعديل حقيقي للمالك واستبدال وكسب.
    const realToken = await login('771555001');
    const me = await http().get('/auth/me').set(bearer(realToken)).expect(200);
    const realId = me.body.data.id ?? me.body.data.user?.id;
    expect(realId).toBeTruthy();
    expect(me.body.data.isDemo ?? me.body.data.user?.isDemo).toBe(false);
    const adj = await adjust(500, realId, 'real');
    expect(adj.status).toBe(200);
    expect(adj.body.data.balanceRealPoints).toBe(500);
    expect(adj.body.data.balanceDemoPoints).toBe(0);
    const realAddr = await address(realToken);
    await addCart(realToken);
    const realOrder = await checkout(realToken, realAddr.id, {
      loyaltyPointsToRedeem: 200,
    });
    expect(realOrder.status).toBe(201);
    expect(realOrder.body.data.loyalty).toMatchObject({
      scope: 'real', isDemo: false,
    });
    await deliverCod(realOrder.body.data, undefined, realToken);
    expect(await balanceOf(realId, false)).toBe(317);
    expect(await balanceOf(realId, true)).toBe(0);
    const report = await http().get('/admin/loyalty/report?scope=all')
      .set(bearer(adminToken)).expect(200);
    expect(report.body.data.outstandingDemoPoints).toBe(500);
    expect(report.body.data.outstandingRealPoints).toBe(317);
  });
});
