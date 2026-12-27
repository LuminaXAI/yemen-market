import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 15: جدول رسوم توصيل إدارة في PostgreSQL — مناطق/نطاقات
 * مسافة ومديرية وبائع وفئة بأولوية حتمية، حد مجاني، لقطة طلب لا
 * تتغير، غياب قاعدة يفشل صراحة، وسياسة تحمّل رسم عند الإرجاع
 * (عميل/بائع/منصة) مربوطة بالاسترداد والدفتر. التجريبي موسوم
 * ولا يُحتسب دليل إطلاق.
 */
describe('Admin delivery fee table (batch 15)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customerToken: string;
  let sellerToken: string;
  let adminToken: string;
  let admin2Token: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 };
  const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l', quantity: 1 };

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function createOrder(items: unknown[] = [RICE], extra = {}) {
    const res = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير', items, paymentMethod: 'cod', ...extra,
    });
    if (res.status !== 201) console.log('createOrder failed', res.status, JSON.stringify(res.body));
    expect(res.status).toBe(201);
    return res.body.data;
  }

  async function createRule(body: Record<string, unknown>, status = 201) {
    return http().post('/admin/delivery-fee-rules').set(bearer(adminToken))
      .send({ reason: 'ضبط رسم اختبار موثق', ...body }).expect(status);
  }

  async function patchRule(id: string, body: Record<string, unknown>, status = 200) {
    return http().patch(`/admin/delivery-fee-rules/${id}`).set(bearer(adminToken))
      .send({ reason: 'تعديل رسم اختبار موثق', ...body }).expect(status);
  }

  async function deliveredOrder() {
    const order = await createOrder([{ ...RICE, quantity: 2 }]);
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
    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    return { order, item };
  }

  async function inspectedReturn(orderId: string, orderItemId: string, reasonCategory: string) {
    const created = await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId, reasonCategory, description: 'سبب إرجاع موثق للاختبار',
        items: [{ orderItemId, quantity: 1 }],
      }).expect(201);
    const returnId = created.body.data.id as string;
    const returnItemId = created.body.data.items[0].id as string;
    await http().post(`/admin/returns/${returnId}/approve`).set(bearer(adminToken))
      .send({ reason: 'قبول الإرجاع' }).expect(200);
    await http().post(`/admin/returns/${returnId}/received`).set(bearer(adminToken))
      .send({ reason: 'استلام المرتجع' }).expect(200);
    await http().post(`/admin/returns/${returnId}/inspect`).set(bearer(adminToken))
      .send({
        reason: 'فحص المرتجع',
        items: [{ returnItemId, outcome: 'restockable', receivedQuantity: 1 }],
      }).expect(200);
    return { returnId, created: created.body.data };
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
    await prisma.user.create({
      data: {
        id: 'user-test-admin-2', phone: '+967770000099',
        nameAr: 'إدارة اختبار ثانية', role: 'admin', adminRole: 'owner', adminStatus: 'active', isDemo: true,
      },
    });
    admin2Token = await login('770000099');
  });

  afterAll(async () => { await app.close(); });

  it('صلاحيات وبذرة تجريبية موسومة وتدقيق ومنع تداخل نفس النطاق', async () => {
    await http().get('/admin/delivery-fee-rules').expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/delivery-fee-rules').set(bearer(token)).expect(403);
      await http().post('/admin/delivery-fee-rules').set(bearer(token))
        .send({ feeYer: 1, reason: 'محاولة' }).expect(403);
      await http().get('/admin/delivery-zones').set(bearer(token)).expect(403);
      await http().patch('/admin/delivery-fee-return-policy').set(bearer(token))
        .send({ defaultBearer: 'platform', reason: 'محاولة' }).expect(403);
    }
    const rules = await http().get('/admin/delivery-fee-rules?governorate=sanaa-city')
      .set(bearer(adminToken)).expect(200);
    expect(rules.body.data).toHaveLength(1);
    expect(rules.body.data[0]).toMatchObject({
      governorateCode: 'sanaa-city', feeYer: 1000,
      freeThresholdYer: 50000, isActive: true, isDemo: true,
      scope: 'governorate', priorityTier: 12,
    });
    // تداخل نفس النطاق والفترة ممنوع بقيد القاعدة
    const overlap = await createRule(
      { governorateCode: 'sanaa-city', feeYer: 1200 }, 409);
    expect(overlap.body.code).toBe('DELIVERY_FEE_RULE_OVERLAP');
    // بلا سبب تدقيق لا إنشاء
    await http().post('/admin/delivery-fee-rules').set(bearer(adminToken))
      .send({ governorateCode: 'sanaa-city', districtCode: 'maeen', feeYer: 700 })
      .expect(400);
    const district = await createRule({
      governorateCode: 'sanaa-city', districtCode: 'maeen', feeYer: 700,
      freeThresholdYer: null,
    });
    expect(district.body.data).toMatchObject({
      scope: 'district', priorityTier: 10, freeThresholdYer: null, isDemo: false,
    });
    const audit = await http()
      .get(`/admin/delivery-fee-rules/audit?entityId=${district.body.data.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data).toHaveLength(1);
    expect(audit.body.data[0]).toMatchObject({
      entityType: 'rule', action: 'created', actorRole: 'admin',
    });
    expect(audit.body.data[0].reason).toBeTruthy();
    expect(audit.body.data[0].after.feeYer).toBe(700);
  });

  it('أولوية حتمية: بائع+فئة+مديرية ثم بائع ثم فئة ثم مديرية ثم منطقة ثم محافظة', async () => {
    // منطقة بنطاق مسافة تضبطه الإدارة مرتبطة بمديرية التحرير
    const zone = await http().post('/admin/delivery-zones').set(bearer(adminToken))
      .send({
        code: 'sanaa-center-test', nameAr: 'وسط صنعاء اختبار',
        nameEn: 'Sanaa Center Test', governorateCode: 'sanaa-city',
        minDistanceKm: 0, maxDistanceKm: 5, districtCodes: ['al-tahrir'],
        reason: 'منطقة اختبار موثقة',
      }).expect(201);
    const zoneId = zone.body.data.id as string;
    expect(zone.body.data).toMatchObject({ minDistanceKm: 0, maxDistanceKm: 5 });

    let order = await createOrder();
    expect(order.deliveryFee).toMatchObject({ scope: 'governorate', chargedFeeYer: 1000, isDemo: true });

    await createRule({ governorateCode: 'sanaa-city', zoneId, feeYer: 900 });
    order = await createOrder();
    expect(order.deliveryFee).toMatchObject({ scope: 'zone', chargedFeeYer: 900, zoneId });

    await createRule({
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir', feeYer: 800,
    });
    order = await createOrder();
    expect(order.deliveryFee).toMatchObject({ scope: 'district', chargedFeeYer: 800 });

    await createRule({ categoryId: 'cat-food', feeYer: 700 });
    order = await createOrder();
    expect(order.deliveryFee).toMatchObject({ scope: 'category', chargedFeeYer: 700 });

    await createRule({ sellerId: 'seller-alnoor-demo', feeYer: 600 });
    order = await createOrder();
    expect(order.deliveryFee).toMatchObject({ scope: 'seller', chargedFeeYer: 600 });

    await createRule({
      sellerId: 'seller-alnoor-demo', categoryId: 'cat-food',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir', feeYer: 500,
    });
    order = await createOrder();
    expect(order.deliveryFee).toMatchObject({
      scope: 'seller+category+district', chargedFeeYer: 500, priorityTier: 1,
    });
    expect(order.totalYer).toBe(order.subtotalYer - order.discountYer + 500);
    expect(order.deliveryFee.explanationAr).toContain('رسم خاص بالبائع');
  });

  it('تعدد بائعين أو فئات: لا يتسرب رسم خاص، يقع على المديرية', async () => {
    await createRule({
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir', feeYer: 800,
    });
    await createRule({ sellerId: 'seller-alnoor-demo', feeYer: 100 });
    await createRule({ categoryId: 'cat-food', feeYer: 200 });
    // بائعان (أرز النور + زيت عدن) وفئة واحدة: رسم الفئة ينطبق
    // لأن كل العناصر غذائية، ورسم البائع لا ينطبق لتعدد البائعين.
    let order = await createOrder([RICE, OIL]);
    expect(order.deliveryFee).toMatchObject({ scope: 'category', chargedFeeYer: 200 });
    // بائع واحد وفئتان (أرز غذائي + سماعات إلكترونيات): رسم البائع
    const earbudsVariant = await prisma.productVariant.findFirstOrThrow({
      where: { productId: 'prod-wireless-earbuds', stock: { gt: 0 } },
    });
    order = await createOrder([
      RICE,
      { productId: 'prod-wireless-earbuds', variantId: earbudsVariant.id, quantity: 1 },
    ]);
    expect(order.deliveryFee).toMatchObject({ scope: 'seller', chargedFeeYer: 100 });
    // بائعان وفئتان: مديرية
    order = await createOrder([
      RICE,
      { productId: 'prod-wireless-earbuds', variantId: earbudsVariant.id, quantity: 1 },
      OIL,
    ]);
    // أرز+سماعات بائع النور وزيت بائع عدن: بائعان وفئتان
    expect(order.deliveryFee).toMatchObject({ scope: 'district', chargedFeeYer: 800 });
  });

  it('حد مجاني قبل/عند/بعد وغيابه يعطّله، ولقطة قديمة لا تتغير', async () => {
    const rule = await createRule({
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      feeYer: 800, freeThresholdYer: 19000,
    });
    const ruleId = rule.body.data.id as string;
    // قبل الحد: 9500
    let order = await createOrder();
    expect(order.deliveryFee).toMatchObject({
      baseFeeYer: 800, chargedFeeYer: 800, freeThresholdYer: 19000, isFree: false,
    });
    const oldOrderId = order.id as string;
    // عند الحد: 19000
    order = await createOrder([{ ...RICE, quantity: 2 }]);
    expect(order.deliveryFee).toMatchObject({ chargedFeeYer: 0, isFree: true });
    expect(order.deliveryFeeYer).toBe(0);
    // بعد الحد
    order = await createOrder([{ ...RICE, quantity: 3 }]);
    expect(order.deliveryFee.chargedFeeYer).toBe(0);
    // تعطيل الحد: لا مجاني مهما كبر المجموع
    await patchRule(ruleId, { freeThresholdYer: null, feeYer: 850 });
    order = await createOrder([{ ...RICE, quantity: 3 }]);
    expect(order.deliveryFee).toMatchObject({
      baseFeeYer: 850, chargedFeeYer: 850, freeThresholdYer: null,
    });
    // تعطيل القاعدة كلها لا يغيّر لقطة الطلب القديم
    await patchRule(ruleId, { isActive: false });
    const old = await http().get(`/orders/${oldOrderId}`)
      .set(bearer(customerToken)).expect(200);
    expect(old.body.data.deliveryFee).toMatchObject({
      ruleId, baseFeeYer: 800, chargedFeeYer: 800, freeThresholdYer: 19000,
    });
    expect(old.body.data.totalYer).toBe(9500 + 800);
    const audit = await http()
      .get(`/admin/delivery-fee-rules/audit?entityId=${ruleId}`)
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data.map((a: { action: string }) => a.action))
      .toEqual(['deactivated', 'updated', 'created']);
  });

  it('غياب قاعدة مطابقة يفشل صراحة بلا حجز، والسلة تُظهر الحاجب', async () => {
    await patchRule('demo-delivery-fee-sanaa-city', { isActive: false });
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock;
    const res = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير', items: [RICE], paymentMethod: 'cod',
    }).expect(409);
    expect(res.body.code).toBe('DELIVERY_FEE_RULE_MISSING');
    expect(res.body.messageAr).toContain('لا توجد قاعدة رسم توصيل');
    expect(await prisma.order.count()).toBe(0);
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock).toBe(stockBefore);

    await http().post('/cart/items').set(bearer(customerToken))
      .send({ productId: RICE.productId, variantId: RICE.variantId, quantity: 1 })
      .expect(201);
    const address = await http().post('/customer/addresses')
      .set(bearer(customerToken)).send({
        recipientName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        street: 'شارع التحرير',
      }).expect(201);
    const preview = await http().post('/checkout/preview')
      .set(bearer(customerToken))
      .send({ addressId: address.body.data.id }).expect(200);
    expect(preview.body.data.deliveryFeeEstimateYer).toBeNull();
    expect(preview.body.data.deliveryFee).toBeNull();
    expect(preview.body.data.canCheckout).toBe(false);
    expect(preview.body.data.checkoutBlockers.map(
      (b: { code: string }) => b.code)).toContain('DELIVERY_FEE_RULE_MISSING');
    const checkout = await http().post('/checkout').set(bearer(customerToken))
      .send({ addressId: address.body.data.id, paymentMethod: 'cod' }).expect(409);
    expect(checkout.body.code).toBe('DELIVERY_FEE_RULE_MISSING');
    expect(await prisma.order.count()).toBe(0);
  });

  it('سلة ومعاينة بمنطقة صريحة في العنوان وبائع يرى لقطة طلبه فقط', async () => {
    const zone = await http().post('/admin/delivery-zones').set(bearer(adminToken))
      .send({
        code: 'sanaa-far-test', nameAr: 'أطراف صنعاء اختبار',
        nameEn: 'Sanaa Far Test', governorateCode: 'sanaa-city',
        minDistanceKm: 10, maxDistanceKm: 25, districtCodes: [],
        reason: 'منطقة اختبار موثقة',
      }).expect(201);
    await createRule({
      governorateCode: 'sanaa-city', zoneId: zone.body.data.id,
      feeYer: 1800, freeThresholdYer: 30000,
    });
    const address = await http().post('/customer/addresses')
      .set(bearer(customerToken)).send({
        recipientName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        deliveryZoneId: zone.body.data.id,
        street: 'حي بعيد، شارع رئيسي',
      }).expect(201);
    expect(address.body.data.deliveryZoneId).toBe(zone.body.data.id);
    await http().post('/cart/items').set(bearer(customerToken))
      .send({ productId: RICE.productId, variantId: RICE.variantId, quantity: 1 })
      .expect(201);
    const preview = await http().post('/checkout/preview')
      .set(bearer(customerToken))
      .send({ addressId: address.body.data.id }).expect(200);
    expect(preview.body.data.deliveryFeeEstimateYer).toBe(1800);
    expect(preview.body.data.deliveryFee).toMatchObject({
      scope: 'zone', baseFeeYer: 1800, freeThresholdYer: 30000,
      zoneNameAr: 'أطراف صنعاء اختبار',
    });
    expect(preview.body.data.deliveryFee.explanationAr).toContain('لا تُحسب مسافة فعلية');
    const done = await http().post('/checkout').set(bearer(customerToken))
      .send({ addressId: address.body.data.id, paymentMethod: 'cod' }).expect(201);
    expect(done.body.data.deliveryFee).toMatchObject({
      scope: 'zone', chargedFeeYer: 1800, zoneCode: 'sanaa-far-test',
    });
    const sellerOrders = await http().get('/seller/orders')
      .set(bearer(sellerToken)).expect(200);
    const view = sellerOrders.body.data[0];
    expect(view.deliveryFee).toMatchObject({
      chargedFeeYer: 1800, scope: 'zone', returnFeeBearerSellerFault: 'seller',
    });
    expect(view.phone).toBeUndefined();
    expect(view.address).toBeUndefined();
    expect(view.customerId).toBeUndefined();
  });

  it('تزامن تعديل قاعدة وإتمام وإنشاء متداخل: لقطات متسقة بلا 500', async () => {
    const rule = await createRule({
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir', feeYer: 800,
    });
    const ruleId = rule.body.data.id as string;
    const attempts = await Promise.all([
      patchRule(ruleId, { feeYer: 850 }),
      http().post('/orders').set(bearer(customerToken)).send({
        customerName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير', items: [RICE], paymentMethod: 'cod',
      }),
      http().post('/orders').set(bearer(customerToken)).send({
        customerName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير', items: [RICE], paymentMethod: 'cod',
      }),
    ]);
    for (const res of attempts.slice(1)) {
      expect(res.status).toBe(201);
      const fee = res.body.data.deliveryFee;
      expect([800, 850]).toContain(fee.baseFeeYer);
      expect(fee.chargedFeeYer).toBe(fee.baseFeeYer);
      expect(res.body.data.totalYer)
        .toBe(res.body.data.subtotalYer + fee.chargedFeeYer);
    }
    const creates = await Promise.all([
      http().post('/admin/delivery-fee-rules').set(bearer(adminToken)).send({
        governorateCode: 'sanaa-city', districtCode: 'maeen',
        feeYer: 700, reason: 'إنشاء متزامن أول',
      }),
      http().post('/admin/delivery-fee-rules').set(bearer(admin2Token)).send({
        governorateCode: 'sanaa-city', districtCode: 'maeen',
        feeYer: 750, reason: 'إنشاء متزامن ثانٍ',
      }),
    ]);
    expect(creates.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('إرجاع تغيير رأي: العميل يتحمل الرسم فلا يُرد، والعناصر تُرد', async () => {
    const { order, item } = await deliveredOrder();
    expect(order.deliveryFee.returnPolicy).toMatchObject({
      customerFaultBearer: 'customer', sellerFaultBearer: 'seller',
    });
    const { returnId, created } = await inspectedReturn(order.id, item.id, 'changed_mind');
    expect(created.deliveryFee).toMatchObject({
      bearer: 'customer', chargedFeeYer: 1000,
    });
    await http().post(`/admin/returns/${returnId}/refunds`).set(bearer(adminToken))
      .send({ amountYer: 9500, deliveryFeeAmountYer: 1000, reason: 'رد عناصر ورسم' })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('DELIVERY_FEE_BEARER_CUSTOMER'));
    const refund = await http().post(`/admin/returns/${returnId}/refunds`)
      .set(bearer(adminToken))
      .send({ amountYer: 9500, reason: 'رد قيمة عنصر واحد فقط' }).expect(201);
    expect(refund.body.data).toMatchObject({
      amountYer: 9500, itemsAmountYer: 9500, deliveryFeeAmountYer: 0,
    });
    await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'اعتماد موثق' }).expect(200);
    const payable = await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(payable.deliveryFeeChargeYer).toBe(0);
    expect(payable.refundedGrossYer).toBe(9500);
  });

  it('إرجاع بخطأ بائع: الرسم يُرد للعميل ويُخصم من مستحق البائع بدفتر', async () => {
    const { order, item } = await deliveredOrder();
    const { returnId, created } = await inspectedReturn(order.id, item.id, 'damaged');
    expect(created.deliveryFee).toMatchObject({ bearer: 'seller', chargedFeeYer: 1000 });
    const refund = await http().post(`/admin/returns/${returnId}/refunds`)
      .set(bearer(adminToken))
      .send({
        amountYer: 9500, deliveryFeeAmountYer: 1000,
        reason: 'رد عنصر تالف ورسم توصيل يتحمله البائع',
      }).expect(201);
    expect(refund.body.data).toMatchObject({
      amountYer: 10500, itemsAmountYer: 9500,
      deliveryFeeAmountYer: 1000, deliveryFeeBearer: 'seller',
    });
    await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'اعتماد موثق' }).expect(200);
    const payable = await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    });
    // إجمالي البائع 19000، عُكس عنصر 9500، وخُصم رسم 1000 من الباقي
    expect(payable).toMatchObject({
      grossYer: 19000, refundedGrossYer: 9500, deliveryFeeChargeYer: 1000,
    });
    const ledger = await prisma.financialLedgerEntry.findMany({
      where: { refundId: refund.body.data.id }, orderBy: { seq: 'asc' },
    });
    expect(ledger.map((e) => e.entryType)).toContain('delivery_fee_seller_charge');
    expect(ledger.find((e) => e.entryType === 'delivery_fee_seller_charge')?.amountYer)
      .toBe(-1000);
    expect(ledger.find((e) => e.entryType === 'customer_refund_due')?.amountYer)
      .toBe(10500);
    const payables = await http().get('/admin/seller-payables')
      .set(bearer(adminToken)).expect(200);
    expect(payables.body.data[0]).toMatchObject({
      deliveryFeeChargeYer: 1000, remainingYer: 8500,
    });
  });

  it('سياسة منصة تتحمل: لقطة طلب لا تتغير بتعديل لاحق ودفتر منصة', async () => {
    await http().patch('/admin/delivery-fee-return-policy').set(bearer(adminToken))
      .send({ sellerFaultBearer: 'platform', reason: 'المنصة تتحمل رسم خطأ البائع' })
      .expect(200);
    const { order, item } = await deliveredOrder();
    expect(order.deliveryFee.returnPolicy.sellerFaultBearer).toBe('platform');
    // إعادة السياسة بعد الطلب لا تغيّر لقطته
    await http().patch('/admin/delivery-fee-return-policy').set(bearer(adminToken))
      .send({ sellerFaultBearer: 'seller', reason: 'إعادة السياسة' }).expect(200);
    const { returnId, created } = await inspectedReturn(order.id, item.id, 'wrong_item');
    expect(created.deliveryFee.bearer).toBe('platform');
    const refund = await http().post(`/admin/returns/${returnId}/refunds`)
      .set(bearer(adminToken))
      .send({
        amountYer: 9500, deliveryFeeAmountYer: 1000,
        reason: 'رد عنصر خاطئ ورسم تتحمله المنصة',
      }).expect(201);
    await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'اعتماد موثق' }).expect(200);
    const payable = await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(payable.deliveryFeeChargeYer).toBe(0);
    const ledger = await prisma.financialLedgerEntry.findMany({
      where: { refundId: refund.body.data.id },
    });
    expect(ledger.map((e) => e.entryType)).toContain('delivery_fee_platform_cost');
    expect(ledger.find((e) => e.entryType === 'delivery_fee_platform_cost')?.amountYer)
      .toBe(-1000);
    const policy = await http().get('/admin/delivery-fee-return-policy')
      .set(bearer(adminToken)).expect(200);
    expect(policy.body.data).toMatchObject({
      sellerFaultBearer: 'seller', ownerApproved: true,
    });
    const audit = await http()
      .get('/admin/delivery-fee-rules/audit?entityType=return_policy')
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data.length).toBeGreaterThanOrEqual(2);
  });

  it('قائمة إطلاق صنعاء: التجريبي وحده 409 والحقيقي المغطي يستوفي الدليل', async () => {
    const checklist = await http().get('/admin/launch-checklist/sanaa')
      .set(bearer(adminToken)).expect(200);
    const item = checklist.body.data.items.find(
      (i: { key: string }) => i.key === 'delivery_fees');
    expect(item).toMatchObject({
      status: 'missing', evidenceSatisfied: false, realCount: 0, demoCount: 2,
    });
    await http().patch('/admin/launch-checklist/sanaa/delivery_fees')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'محاولة بالتجريبي' }).expect(409);
    // قواعد حقيقية يقرّها صاحب المشروع (اختبار): تعطيل التجريبي
    // لأمانة وصنعاء ثم إنشاء حقيقي غير تجريبي يغطيهما.
    await patchRule('demo-delivery-fee-sanaa-city', { isActive: false });
    await patchRule('demo-delivery-fee-sanaa', { isActive: false });
    await createRule({
      governorateCode: 'sanaa-city', feeYer: 1100, freeThresholdYer: 40000,
      isDemo: false,
    });
    await createRule({
      governorateCode: 'sanaa', feeYer: 1600, freeThresholdYer: null,
      isDemo: false,
    });
    const after = await http().get('/admin/launch-checklist/sanaa')
      .set(bearer(adminToken)).expect(200);
    const ready = after.body.data.items.find(
      (i: { key: string }) => i.key === 'delivery_fees');
    expect(ready).toMatchObject({ evidenceSatisfied: true, realCount: 2, status: 'missing' });
    const decided = await http().patch('/admin/launch-checklist/sanaa/delivery_fees')
      .set(bearer(adminToken))
      .send({ status: 'ready', note: 'أقرّ شهاب الرسوم الحقيقية في جدول الإدارة' })
      .expect(200);
    expect(decided.body.data).toMatchObject({
      key: 'delivery_fees', status: 'ready',
    });
  });

  it('قطع قاعدة فعلي: 503 صريح بلا رسم صامت ثم تعافٍ', async () => {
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
      const res = await http().get('/admin/delivery-fee-rules')
        .set(bearer(adminToken));
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      await admin.query(`ALTER DATABASE "${dbName}" ALLOW_CONNECTIONS true`);
      await admin.end();
      await prisma.$connect();
    }
    const rules = await http().get('/admin/delivery-fee-rules')
      .set(bearer(adminToken)).expect(200);
    expect(rules.body.data.length).toBeGreaterThan(0);
  });
});
