import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  ORDERS_REPOSITORY,
  OrdersRepository,
} from '../src/orders/orders.repository';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 19: عروض وكوبونات متقدمة ضد PostgreSQL حقيقي معزول.
 * إدارة/بائع ضمن الصلاحيات، نطاق وحدود وخصوصية، تزامن آخر
 * استخدام، تحرير عند الإلغاء/انتهاء الدفع، ترتيب التوصيل
 * المجاني، لقطة وتسوية واسترداد تناسبي بدفتر عكسي.
 * كل العروض هنا اختبارية على بذرة تجريبية موسومة — لا عرض حقيقي.
 */
describe('Promotions and coupons (batch 19)', () => {
  jest.setTimeout(60_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let ordersRepo: OrdersRepository;
  let adminToken: string;
  let admin2Token: string;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string;
  let seller2Token: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
  const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l' };
  const PHONE = { productId: 'prod-smartphone', variantId: 'var-phone-128-black' };

  async function login(phone: string): Promise<string> {
    await prisma.otpChallenge.deleteMany({ where: { phone: `+967${phone}` } });
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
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

  async function addCart(
    token: string,
    item: { productId: string; variantId: string },
    quantity = 1,
  ) {
    await http().post('/cart/items').set(bearer(token))
      .send({ ...item, quantity }).expect(201);
  }

  async function preview(token: string, addressId: string, couponCode: string) {
    return http().post('/checkout/preview').set(bearer(token))
      .send({ addressId, couponCode });
  }

  async function checkout(
    token: string,
    addressId: string,
    couponCode?: string,
    extra: Record<string, unknown> = {},
    key?: string,
  ) {
    const req = http().post('/checkout').set(bearer(token));
    if (key) req.set('Idempotency-Key', key);
    return req.send({ addressId, ...(couponCode ? { couponCode } : {}), ...extra });
  }

  async function adminCoupon(body: Record<string, unknown>) {
    const res = await http().post('/admin/coupons').set(bearer(adminToken))
      .send({ titleAr: 'عرض اختباري', titleEn: 'Test offer', ...body })
      .expect(201);
    return res.body.data;
  }

  async function deliverCod(order: { id: string; totalYer: number }, token = customerToken) {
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
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(token)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    return shipment;
  }

  async function payableFor(orderId: string) {
    const res = await http().get('/admin/seller-payables')
      .set(bearer(adminToken)).expect(200);
    return (res.body.data as any[]).find((p) => p.orderId === orderId);
  }

  async function returnAndRefund(
    orderId: string,
    quantity: number,
    amountYer: number,
  ) {
    const item = await prisma.orderItem.findFirstOrThrow({
      where: { orderId }, orderBy: { seq: 'asc' },
    });
    const created = await http().post('/customer/returns')
      .set(bearer(customerToken))
      .send({
        orderId, reasonCategory: 'damaged', description: 'منتج تالف',
        items: [{ orderItemId: item.id, quantity }],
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
        items: [{ returnItemId, outcome: 'restockable', receivedQuantity: quantity }],
      }).expect(200);
    const refund = await http().post(`/admin/returns/${returnId}/refunds`)
      .set(bearer(adminToken))
      .send({ amountYer, reason: 'رد قيمة المرتجع بعد الخصم' }).expect(201);
    const approved = await http()
      .post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'راجعت الفحص والمدفوع' })
      .expect(200);
    return approved.body.data;
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    ordersRepo = app.get(ORDERS_REPOSITORY);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    adminToken = await login('770000004');
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    driverToken = await login('770000005');
    await prisma.user.create({
      data: {
        id: 'user-test-admin-2', phone: '+967770000099',
        nameAr: 'إدارة اختبار ثانية', role: 'admin',
        adminRole: 'owner', adminStatus: 'active', isDemo: true,
      },
    });
    admin2Token = await login('770000099');
  });

  afterAll(async () => { await app.close(); });

  it('إدارة: نسبة بسقف وثابت وتوصيل مجاني ونطاق تصنيف/بائع/منتج وحد أدنى على المؤهل', async () => {
    const addr = await address();
    await addCart(customerToken, RICE, 2); // 19000 النور غذائية
    await addCart(customerToken, OIL, 1); // 4200 عدن غذائية

    await adminCoupon({
      code: 'PCT20', discountType: 'percent', percentOff: 20,
      maxDiscountYer: 3000, minSubtotalYer: 10000,
    });
    let res = await preview(customerToken, addr.id, 'PCT20');
    expect(res.status).toBe(200);
    expect(res.body.data.discountYer).toBe(3000); // 20% من 23200=4640 تُسقف
    expect(res.body.data.coupon.eligibleSubtotalYer).toBe(23200);
    expect(res.body.data.coupon.discountBearer).toBe('platform');

    await adminCoupon({
      code: 'FOODFIX', discountType: 'fixed', fixedDiscountYer: 999999,
      scopeCategoryId: 'cat-food', minSubtotalYer: 20000,
    });
    res = await preview(customerToken, addr.id, 'FOODFIX');
    expect(res.body.data.discountYer).toBe(23200); // لا تجاوز للمؤهل

    await adminCoupon({
      code: 'ALNOOR10', discountType: 'percent', percentOff: 10,
      scopeSellerId: 'seller-alnoor-demo', minSubtotalYer: 20000,
    });
    res = await preview(customerToken, addr.id, 'ALNOOR10');
    expect(res.status).toBe(400); // المؤهل 19000 فقط لا كل السلة
    expect(res.body.code).toBe('COUPON_MIN_SUBTOTAL');

    await adminCoupon({
      code: 'RICE5', discountType: 'percent', percentOff: 5,
      scopeProductId: 'prod-basmati-rice',
    });
    res = await preview(customerToken, addr.id, 'RICE5');
    expect(res.body.data.discountYer).toBe(950);
    expect(res.body.data.coupon.eligibleSubtotalYer).toBe(19000);

    await adminCoupon({ code: 'SHIPFREE', discountType: 'free_delivery' });
    res = await preview(customerToken, addr.id, 'SHIPFREE');
    expect(res.body.data.discountYer).toBe(0);
    expect(res.body.data.couponDeliveryDiscountYer).toBe(1000);
    expect(res.body.data.deliveryFeeEstimateYer).toBe(0);

    // الإدارة لا تفرض تحمّل بائع، ورمز مكرر 409
    const bearerRes = await http().post('/admin/coupons').set(bearer(adminToken))
      .send({
        code: 'FORCED', titleAr: 'مفروض', discountType: 'percent',
        percentOff: 10, discountBearer: 'seller',
        scopeSellerId: 'seller-alnoor-demo',
      });
    expect(bearerRes.status).toBe(400);
    const dup = await http().post('/admin/coupons').set(bearer(adminToken))
      .send({ code: 'PCT20', titleAr: 'مكرر', titleEn: 'Duplicate', discountType: 'percent', percentOff: 5 });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('COUPON_CODE_TAKEN');

    const reserved = await http().post('/admin/coupons').set(bearer(adminToken))
      .send({ code: 'AUDIT', titleAr: 'محجوز', titleEn: 'Reserved', discountType: 'percent', percentOff: 5 });
    expect(reserved.status).toBe(400);

    // تدقيق إدارة + سجل موحد
    expect(await prisma.couponManagementAuditLog.count({
      where: { couponCode: 'PCT20', action: 'coupon_created' },
    })).toBe(1);
    const audit = await http().get('/admin/audit?source=coupon_management')
      .set(bearer(adminToken)).expect(200);
    expect(JSON.stringify(audit.body.data)).toContain('PCT20');
  });

  it('بائع: عرضه على منتجه بتحمّله فقط، ولا يدير عرض بائع آخر ولا يفرض منصة', async () => {
    const created = await http().post('/seller/coupons').set(bearer(sellerToken))
      .send({
        code: 'MYRICE', titleAr: 'خصم متجري', titleEn: 'My store discount', discountType: 'percent',
        percentOff: 15, scopeProductId: 'prod-basmati-rice',
      }).expect(201);
    expect(created.body.data.discountBearer).toBe('seller');
    expect(created.body.data.ownerType).toBe('seller');
    expect(created.body.data.scopeSellerId).toBe('seller-alnoor-demo');

    const platform = await http().post('/seller/coupons').set(bearer(sellerToken))
      .send({
        code: 'PLATFORMX', titleAr: 'على المنصة', titleEn: 'On platform', discountType: 'percent',
        percentOff: 15, discountBearer: 'platform',
      });
    expect(platform.status).toBe(400);

    const otherProduct = await http().post('/seller/coupons').set(bearer(sellerToken))
      .send({
        code: 'OILX', titleAr: 'منتج غيري', titleEn: 'Other product', discountType: 'percent',
        percentOff: 15, scopeProductId: 'prod-sunflower-oil',
      });
    expect(otherProduct.status).toBe(403);

    await http().get('/seller/coupons/MYRICE').set(bearer(seller2Token)).expect(404);
    await http().patch('/seller/coupons/MYRICE').set(bearer(seller2Token))
      .send({ percentOff: 50, reason: 'محاولة' }).expect(404);
    await http().post('/seller/coupons/MYRICE/deactivate').set(bearer(seller2Token))
      .send({ reason: 'محاولة' }).expect(404);
    const own = await http().get('/seller/coupons').set(bearer(sellerToken)).expect(200);
    expect(own.body.data.map((c: any) => c.code)).toEqual(['MYRICE']);
    const other = await http().get('/seller/coupons').set(bearer(seller2Token)).expect(200);
    expect(other.body.data).toHaveLength(0);

    // تعديل بلا سبب يُرفض، وبسبب يُدقَّق
    await http().patch('/seller/coupons/MYRICE').set(bearer(sellerToken))
      .send({ percentOff: 20 }).expect(400);
    const edited = await http().patch('/seller/coupons/MYRICE').set(bearer(sellerToken))
      .send({ percentOff: 20, reason: 'رفع خصم متجري بقراري' }).expect(200);
    expect(edited.body.data.percentOff).toBe(20);
  });

  it('صلاحيات إدارة فرعية: مالية تكتب، عمليات تقرأ، مراجعة/دعم/تقارير ممنوعة خادمياً', async () => {
    const finance = await inviteAndLogin('770000201', 'finance');
    const ops = await inviteAndLogin('770000202', 'operations');
    const reviewer = await inviteAndLogin('770000203', 'reviewer');
    const support = await inviteAndLogin('770000204', 'support');
    const readonly = await inviteAndLogin('770000205', 'readonly');

    await http().post('/admin/coupons').set(bearer(finance))
      .send({ code: 'FIN10', titleAr: 'مالية', titleEn: 'Finance', discountType: 'percent', percentOff: 10 })
      .expect(201);
    await http().get('/admin/coupons').set(bearer(ops)).expect(200);
    await http().post('/admin/coupons').set(bearer(ops))
      .send({ code: 'OPS10', titleAr: 'عمليات', titleEn: 'Ops', discountType: 'percent', percentOff: 10 })
      .expect(403);
    await http().post('/admin/coupons/FIN10/deactivate').set(bearer(ops))
      .send({ reason: 'محاولة' }).expect(403);
    for (const token of [reviewer, support, readonly]) {
      await http().get('/admin/coupons').set(bearer(token)).expect(403);
      await http().post('/admin/coupons').set(bearer(token))
        .send({ code: 'NOPE10', titleAr: 'ممنوع', titleEn: 'Denied', discountType: 'percent', percentOff: 10 })
        .expect(403);
    }
    await http().get('/admin/coupons').set(bearer(customerToken)).expect(403);
    await http().get('/admin/coupons').set(bearer(sellerToken)).expect(403);
  });

  it('خاص مستهدف: لا يظهر ولا يُكشف لغير المستهدف، والمستهدف يرى سبب الرفض', async () => {
    await adminCoupon({
      code: 'SECRET30', discountType: 'percent', percentOff: 30,
      visibility: 'private', targetCustomerPhone: '770000001',
      minSubtotalYer: 50000,
    });
    const mine = await http().get('/coupons/available').set(bearer(customerToken)).expect(200);
    expect(mine.body.data.map((c: any) => c.code)).toContain('SECRET30');
    expect(JSON.stringify(mine.body.data)).not.toContain('user-demo-customer');
    const theirs = await http().get('/coupons/available').set(bearer(customer2Token)).expect(200);
    expect(theirs.body.data.map((c: any) => c.code)).not.toContain('SECRET30');
    expect(JSON.stringify(theirs.body.data)).not.toContain('SECRET30');

    const addr1 = await address(customerToken);
    const addr2 = await address(customer2Token);
    await addCart(customerToken, RICE, 1);
    await addCart(customer2Token, RICE, 1);

    // المستهدف: سبب واضح (حد أدنى)
    const targetRes = await preview(customerToken, addr1.id, 'SECRET30');
    expect(targetRes.status).toBe(400);
    expect(targetRes.body.code).toBe('COUPON_MIN_SUBTOTAL');

    // غير المستهدف: كأنه غير موجود تماماً في المعاينة والإتمام
    const otherRes = await preview(customer2Token, addr2.id, 'SECRET30');
    expect(otherRes.status).toBe(404);
    expect(otherRes.body.code).toBe('COUPON_NOT_FOUND');
    const ghostRes = await preview(customer2Token, addr2.id, 'NOSUCH99');
    expect(ghostRes.status).toBe(otherRes.status);
    expect(ghostRes.body.code).toBe(otherRes.body.code);
    const otherCheckout = await checkout(customer2Token, addr2.id, 'SECRET30');
    expect(otherCheckout.status).toBe(404);
    expect(otherCheckout.body.code).toBe('COUPON_NOT_FOUND');
    expect(await prisma.order.count({ where: { couponCode: 'SECRET30' } })).toBe(0);
  });

  it('أسباب رفض واضحة: منتهٍ/لم يبدأ/معطّل/نطاق/أول طلب/حد عميل/استنفاد كلي', async () => {
    const addr = await address();
    await addCart(customerToken, RICE, 2);
    const now = Date.now();
    await adminCoupon({
      code: 'EXPIRED1', discountType: 'percent', percentOff: 10,
      validFrom: new Date(now - 86400_000).toISOString(),
      validUntil: new Date(now - 3600_000).toISOString(),
    });
    await adminCoupon({
      code: 'FUTURE1', discountType: 'percent', percentOff: 10,
      validFrom: new Date(now + 86400_000).toISOString(),
      validUntil: new Date(now + 2 * 86400_000).toISOString(),
    });
    await adminCoupon({
      code: 'OFF1', discountType: 'percent', percentOff: 10, isActive: false,
    });
    await adminCoupon({
      code: 'OILONLY', discountType: 'percent', percentOff: 10,
      scopeProductId: 'prod-sunflower-oil',
    });
    const cases: Array<[string, string]> = [
      ['EXPIRED1', 'COUPON_EXPIRED'],
      ['FUTURE1', 'COUPON_NOT_ACTIVE'],
      ['OFF1', 'COUPON_NOT_ACTIVE'],
      ['OILONLY', 'COUPON_SCOPE_MISMATCH'],
    ];
    for (const [code, expected] of cases) {
      const res = await preview(customerToken, addr.id, code);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(expected);
    }

    // أول طلب فقط: بعد طلب نشط يُرفض
    await adminCoupon({
      code: 'FIRSTONLY', discountType: 'percent', percentOff: 10,
      firstOrderOnly: true,
    });
    const order = await checkout(customerToken, addr.id, 'FIRSTONLY');
    expect(order.status).toBe(201);
    await addCart(customerToken, RICE, 2);
    const firstRes = await preview(customerToken, addr.id, 'FIRSTONLY');
    expect(firstRes.body.code).toBe('COUPON_FIRST_ORDER_ONLY');

    // حد لكل عميل واستنفاد كلي
    await adminCoupon({
      code: 'ONCEACH', discountType: 'percent', percentOff: 10,
      usageLimitPerCustomer: 1, usageLimitTotal: 1,
    });
    const addr2 = await address(customer2Token);
    await addCart(customer2Token, RICE, 2);
    expect((await checkout(customer2Token, addr2.id, 'ONCEACH')).status).toBe(201);
    const totalRes = await preview(customerToken, addr.id, 'ONCEACH');
    expect(totalRes.body.code).toBe('COUPON_USAGE_LIMIT_REACHED');
    await addCart(customer2Token, RICE, 2);
    const custRes = await preview(customer2Token, addr2.id, 'ONCEACH');
    expect(['COUPON_ALREADY_USED', 'COUPON_CUSTOMER_LIMIT_REACHED'])
      .toContain(custRes.body.code);
  });

  it('تزامن آخر استخدام كلي: فائز واحد وخاسر مرفوض بلا طلب أو حجز، وإعادة إرسال بلا تكرار', async () => {
    await adminCoupon({
      code: 'LASTONE', discountType: 'percent', percentOff: 10,
      usageLimitTotal: 1,
    });
    const addr1 = await address(customerToken);
    const addr2 = await address(customer2Token);
    await addCart(customerToken, RICE, 2);
    await addCart(customer2Token, RICE, 2);
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({
      where: { id: RICE.variantId }, select: { stock: true },
    })).stock;

    const [a, b] = await Promise.all([
      checkout(customerToken, addr1.id, 'LASTONE', {}, 'race-key-a'),
      checkout(customer2Token, addr2.id, 'LASTONE', {}, 'race-key-b'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('COUPON_USAGE_LIMIT_REACHED');
    expect(await prisma.couponRedemption.count({
      where: { couponCode: 'LASTONE', status: 'redeemed' },
    })).toBe(1);
    expect(await prisma.order.count({ where: { couponCode: 'LASTONE' } })).toBe(1);
    const stockAfter = (await prisma.productVariant.findUniqueOrThrow({
      where: { id: RICE.variantId }, select: { stock: true },
    })).stock;
    expect(stockBefore - stockAfter).toBe(2); // حجز الفائز فقط

    // إعادة إرسال الفائز بالمفتاح نفسه: الطلب نفسه واستخدام واحد
    const winner = a.status === 201
      ? { token: customerToken, addr: addr1.id, key: 'race-key-a', res: a }
      : { token: customer2Token, addr: addr2.id, key: 'race-key-b', res: b };
    const replay = await checkout(winner.token, winner.addr, 'LASTONE', {}, winner.key);
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(winner.res.body.data.id);
    expect(await prisma.couponRedemption.count({
      where: { couponCode: 'LASTONE', status: 'redeemed' },
    })).toBe(1);
  });

  it('إلغاء يحرّر الاستخدام مرة واحدة ثم إعادة استخدام تنجح', async () => {
    await adminCoupon({
      code: 'REUSE10', discountType: 'percent', percentOff: 10,
      usageLimitPerCustomer: 1, usageLimitTotal: 1,
    });
    const addr = await address();
    await addCart(customerToken, RICE, 2);
    const order = await checkout(customerToken, addr.id, 'REUSE10');
    expect(order.status).toBe(201);

    const [c1, c2] = await Promise.all([
      http().post(`/orders/${order.body.data.id}/cancel`).set(bearer(customerToken)),
      http().post(`/orders/${order.body.data.id}/cancel`).set(bearer(customerToken)),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 409]);
    const redemption = await prisma.couponRedemption.findFirstOrThrow({
      where: { couponCode: 'REUSE10' },
    });
    expect(redemption.status).toBe('released');
    expect(redemption.releaseReason).toContain('حُرّر');
    expect(await prisma.couponAuditLog.count({
      where: { code: 'REUSE10', action: 'coupon_released' },
    })).toBe(1);

    await addCart(customerToken, RICE, 2);
    const again = await checkout(customerToken, addr.id, 'REUSE10');
    expect(again.status).toBe(201);
    expect(again.body.data.discountYer).toBe(1900);
    expect(await prisma.couponRedemption.count({
      where: { couponCode: 'REUSE10', status: 'redeemed' },
    })).toBe(1);
  });

  it('انتهاء دفع تحويل يدوي يحرّر الاستخدام مرة واحدة', async () => {
    const account = await http().post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken)).send({
        code: 'test-bank-promo', providerNameAr: 'بنك اختباري',
        providerNameEn: 'Demo Test Bank',
        accountHolderName: 'حساب اختباري — لا تحوّل إليه',
        accountNumberDisplay: 'DEMO-TEST-001',
        instructionsAr: 'حساب اختباري موسوم، لا تحوّل مالاً حقيقياً',
        instructionsEn: 'Labeled demo test account only',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201);
    await adminCoupon({
      code: 'PAYEXP', discountType: 'percent', percentOff: 10,
      usageLimitPerCustomer: 1,
    });
    const addr = await address();
    await addCart(customerToken, RICE, 2);
    const order = await checkout(customerToken, addr.id, 'PAYEXP', {
      paymentMethod: 'manual_transfer',
      transferAccountId: account.body.data.id,
    });
    expect(order.status).toBe(201);
    const payment = await prisma.orderPayment.findFirstOrThrow({
      where: { orderId: order.body.data.id },
    });
    await prisma.orderPayment.update({
      where: { id: payment.id },
      data: { createdAt: new Date(Date.now() - 2 * 86400_000), expiresAt: new Date(Date.now() - 60_000) },
    });
    const expired = await http().post('/admin/payments/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(expired.body.data.expired).toBe(1);
    const redemption = await prisma.couponRedemption.findFirstOrThrow({
      where: { couponCode: 'PAYEXP' },
    });
    expect(redemption.status).toBe('released');
    expect(redemption.releaseReason).toBeTruthy();
    const again = await http().post('/admin/payments/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(again.body.data.expired).toBe(0);
    expect(await prisma.couponAuditLog.count({
      where: { code: 'PAYEXP', action: 'coupon_released' },
    })).toBe(1);

    await addCart(customerToken, RICE, 2);
    const reuse = await checkout(customerToken, addr.id, 'PAYEXP');
    expect(reuse.status).toBe(201);
  });

  it('ترتيب التوصيل: خصم العناصر ثم حد المجاني ثم إعفاء الكوبون على المتبقي فقط', async () => {
    const addr = await address();
    await addCart(customerToken, PHONE, 1);
    // هاتف 78000، خصم 40% = 31200، بعد الخصم 46800 تحت حد 50000
    await adminCoupon({
      code: 'BIG40SHIP', discountType: 'percent', percentOff: 40,
      freeDelivery: true,
    });
    let res = await preview(customerToken, addr.id, 'BIG40SHIP');
    expect(res.body.data.subtotalYer).toBe(78000);
    expect(res.body.data.discountYer).toBe(31200);
    expect(res.body.data.couponDeliveryDiscountYer).toBe(1000);
    expect(res.body.data.deliveryFeeEstimateYer).toBe(0);
    expect(res.body.data.totalEstimateYer).toBe(46800);

    // بلا توصيل مجاني في الكوبون: الرسم يعود لأن ما بعد الخصم تحت الحد
    await adminCoupon({
      code: 'BIG40', discountType: 'percent', percentOff: 40,
    });
    res = await preview(customerToken, addr.id, 'BIG40');
    expect(res.body.data.deliveryFeeEstimateYer).toBe(1000);
    expect(res.body.data.totalEstimateYer).toBe(47800);

    // رسم مجاني أصلاً بالحد: إعفاء الكوبون الإضافي صفر لا سالب
    await adminCoupon({ code: 'SHIPONLY', discountType: 'free_delivery' });
    res = await preview(customerToken, addr.id, 'SHIPONLY');
    expect(res.body.data.couponDeliveryDiscountYer).toBe(0);
    expect(res.body.data.deliveryFeeEstimateYer).toBe(0);
    expect(res.body.data.totalEstimateYer).toBe(78000);
  });

  it('لقطة الطلب لا تتغير بعد تعديل العرض وتعطيله، والبائع لا يرى رمز كوبون المنصة', async () => {
    await adminCoupon({
      code: 'SNAP10', discountType: 'percent', percentOff: 10,
      maxDiscountYer: 1500,
    });
    const addr = await address();
    await addCart(customerToken, RICE, 2);
    const order = await checkout(customerToken, addr.id, 'SNAP10');
    expect(order.status).toBe(201);
    expect(order.body.data.discountYer).toBe(1500);
    expect(order.body.data.coupon).toMatchObject({
      code: 'SNAP10', percentOff: 10, maxDiscountYer: 1500,
      bearer: 'platform', eligibleSubtotalYer: 19000,
    });
    expect(order.body.data.coupon.allocations).toHaveLength(1);
    expect(order.body.data.coupon.allocations[0]).toMatchObject({
      sellerId: 'seller-alnoor-demo', discountShareYer: 1500, bearer: 'platform',
    });

    await http().patch('/admin/coupons/SNAP10').set(bearer(adminToken))
      .send({ percentOff: 90, maxDiscountYer: null, reason: 'تعديل بعد الطلب' })
      .expect(200);
    await http().post('/admin/coupons/SNAP10/deactivate').set(bearer(adminToken))
      .send({ reason: 'إيقاف العرض' }).expect(200);

    const reread = await http().get(`/orders/${order.body.data.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(reread.body.data.discountYer).toBe(1500);
    expect(reread.body.data.coupon.percentOff).toBe(10);

    const sellerView = await http().get(`/orders/${order.body.data.id}`)
      .set(bearer(sellerToken)).expect(200);
    expect(sellerView.body.data.couponCode).toBeUndefined();
    expect(sellerView.body.data.coupon.code).toBe('•••');
    expect(sellerView.body.data.coupon.allocations[0].discountShareYer).toBe(1500);
  });

  it('تسوية: خصم منصة لا ينقص مستحق البائع وكلفة منصة منفصلة في الدفتر', async () => {
    await adminCoupon({
      code: 'PLAT10', discountType: 'percent', percentOff: 10,
    });
    const addr = await address();
    await addCart(customerToken, RICE, 2); // 19000 خصم 1900 رسم 1000
    const order = await checkout(customerToken, addr.id, 'PLAT10');
    expect(order.body.data.totalYer).toBe(18100);
    await deliverCod(order.body.data);
    const payable = await payableFor(order.body.data.id);
    expect(payable).toMatchObject({
      grossYer: 19000, commissionYer: 0, netYer: 19000,
      couponDiscountYer: 0, platformCouponDiscountYer: 1900,
      remainingYer: 19000,
    });
    const cost = await prisma.financialLedgerEntry.findMany({
      where: { orderId: order.body.data.id, entryType: 'platform_coupon_discount' },
    });
    expect(cost).toHaveLength(1);
    expect(cost[0].amountYer).toBe(-1900);
    const report = await http().get('/admin/reports/financial')
      .set(bearer(adminToken)).expect(200);
    expect(report.body.data.totals.platformCouponDiscountCostYer).toBe(1900);
    expect(report.body.data.reconciliation.sellerNetMatchesGrossMinusCommission)
      .toBe(true);
  });

  it('تسوية: خصم بائع وتوصيل مجاني بتحمّله ينقصان مستحقه بقراره', async () => {
    await http().post('/seller/coupons').set(bearer(sellerToken)).send({
      code: 'SELLERSHIP', titleAr: 'خصم وتوصيل على متجري', titleEn: 'Seller discount and shipping',
      discountType: 'percent', percentOff: 10, freeDelivery: true,
      scopeProductId: 'prod-basmati-rice',
    }).expect(201);
    const addr = await address();
    await addCart(customerToken, RICE, 2); // 19000 -1900 +0
    const order = await checkout(customerToken, addr.id, 'SELLERSHIP');
    expect(order.body.data.totalYer).toBe(17100);
    expect(order.body.data.coupon.deliveryDiscountYer).toBe(1000);
    await deliverCod(order.body.data);
    const payable = await payableFor(order.body.data.id);
    expect(payable).toMatchObject({
      grossYer: 17100, commissionYer: 0, netYer: 17100,
      couponDiscountYer: 1900, platformCouponDiscountYer: 0,
      couponDeliveryChargeYer: 1000, remainingYer: 16100,
    });
    const charge = await prisma.financialLedgerEntry.findMany({
      where: {
        orderId: order.body.data.id,
        entryType: 'coupon_delivery_fee_seller_charge',
      },
    });
    expect(charge).toHaveLength(1);
    expect(charge[0].amountYer).toBe(-1000);
  });

  it('استرداد جزئي ثم كلي لخصم منصة يعكس الخصم تناسبياً بلا تكرار', async () => {
    await adminCoupon({
      code: 'REFPLAT', discountType: 'percent', percentOff: 10,
    });
    const addr = await address();
    await addCart(customerToken, RICE, 2); // 19000 خصم 1900 صافي عناصر 17100
    const order = await checkout(customerToken, addr.id, 'REFPLAT');
    await deliverCod(order.body.data);

    const first = await returnAndRefund(order.body.data.id, 1, 8550);
    expect(first).toMatchObject({
      amountYer: 8550, grossReversedYer: 9500,
      couponDiscountReversedYer: 950,
    });
    let payable = await payableFor(order.body.data.id);
    expect(payable.refundedYer).toBe(9500);
    expect(payable.remainingYer).toBe(9500);

    const second = await returnAndRefund(order.body.data.id, 1, 8550);
    expect(second).toMatchObject({
      grossReversedYer: 9500, couponDiscountReversedYer: 950,
    });
    payable = await payableFor(order.body.data.id);
    expect(payable.refundedYer).toBe(19000);
    expect(payable.remainingYer).toBe(0);

    const reversals = await prisma.financialLedgerEntry.findMany({
      where: { orderId: order.body.data.id, entryType: 'reversal' },
    });
    const platformReversals = reversals.filter(
      (e) => (e.metadata as any)?.originalEntryType === 'platform_coupon_discount',
    );
    expect(platformReversals).toHaveLength(2);
    expect(platformReversals.reduce((a, e) => a + e.amountYer, 0)).toBe(1900);

    // لا استرداد ثالث فوق ما دفعه العميل بعد الخصم
    const item = await prisma.orderItem.findFirstOrThrow({
      where: { orderId: order.body.data.id },
    });
    const third = await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId: order.body.data.id, reasonCategory: 'damaged',
        description: 'ثالث', items: [{ orderItemId: item.id, quantity: 1 }],
      });
    expect(third.status).toBe(409);
  });

  it('استرداد خصم بائع: الإجمالي المعكوس هو الصافي بعد خصمه والخصم المعكوس موثق', async () => {
    await http().post('/seller/coupons').set(bearer(sellerToken)).send({
      code: 'REFSELL', titleAr: 'خصم متجري', titleEn: 'My store discount', discountType: 'percent',
      percentOff: 10, scopeProductId: 'prod-basmati-rice',
    }).expect(201);
    const addr = await address();
    await addCart(customerToken, RICE, 2);
    const order = await checkout(customerToken, addr.id, 'REFSELL');
    await deliverCod(order.body.data);
    const refund = await returnAndRefund(order.body.data.id, 1, 8550);
    expect(refund).toMatchObject({
      grossReversedYer: 8550, couponDiscountReversedYer: 950,
    });
    const payable = await payableFor(order.body.data.id);
    expect(payable.grossYer).toBe(17100);
    expect(payable.refundedYer).toBe(8550);
    expect(payable.remainingYer).toBe(8550);
  });

  it('فشل منتصف معاملة بعد استهلاك الكوبون يرجع بالكل بلا أثر جزئي', async () => {
    await adminCoupon({
      code: 'TXFAIL', discountType: 'percent', percentOff: 10,
      usageLimitTotal: 1,
    });
    const addr = await address();
    await addCart(customerToken, RICE, 2);
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({
      where: { id: RICE.variantId }, select: { stock: true },
    })).stock;
    await expect(ordersRepo.checkoutAtomically({
      actor: { userId: 'user-demo-customer', role: 'customer' },
      addressId: addr.id,
      couponCode: 'TXFAIL',
      operationId: randomUUID(),
      nowMs: Date.now(),
      idempotencyCompletedTtlMs: 24 * 3600_000,
      testHooks: {
        afterCouponRedeemed: async () => {
          throw new Error('injected mid-transaction failure');
        },
      },
    })).rejects.toThrow('injected mid-transaction failure');
    expect(await prisma.order.count({ where: { couponCode: 'TXFAIL' } })).toBe(0);
    expect(await prisma.couponRedemption.count({
      where: { couponCode: 'TXFAIL' },
    })).toBe(0);
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: RICE.variantId }, select: { stock: true },
    })).stock).toBe(stockBefore);
    expect(await prisma.cartItem.count({
      where: { customerId: 'user-demo-customer' },
    })).toBe(1);
    // الاستخدام الوحيد لم يُستهلك: إتمام حقيقي ينجح بعده
    const retry = await checkout(customerToken, addr.id, 'TXFAIL');
    expect(retry.status).toBe(201);
  });

  it('FIRST10 التجريبي بقيمه نفسها وموسوم، ولا عروض حقيقية مزروعة', async () => {
    const list = await http().get('/admin/coupons').set(bearer(adminToken)).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      code: 'FIRST10', discountType: 'percent', percentOff: 10,
      maxDiscountYer: 5000, minSubtotalYer: 10000, firstOrderOnly: true,
      discountBearer: 'platform', isDemo: true, usageLimitPerCustomer: 1,
    });
    const available = await http().get('/coupons/available')
      .set(bearer(customerToken)).expect(200);
    expect(available.body.data[0]).toMatchObject({ code: 'FIRST10', isDemo: true });
  });
});
