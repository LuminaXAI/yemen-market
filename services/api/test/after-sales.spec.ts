import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AfterSalesService } from '../src/after-sales/after-sales.service';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 13: مراجعات ومنازعات وإرجاعات واستردادات ضد PostgreSQL
 * معزول. العمولة 0% افتراض صريح، ولا رد آلي بنكي: التنفيذ توثيق
 * تسليم نقدي أو مرجع تحويل بمسؤول وتاريخ وسبب.
 */
const RUN = randomUUID().slice(0, 8).toLowerCase();
let imageSeq = 0;

async function makePng(): Promise<Buffer> {
  imageSeq += 1;
  return sharp({
    create: {
      width: 24, height: 24, channels: 3,
      background: { r: 40 + imageSeq, g: 90, b: 140 },
    },
  }).png().toBuffer();
}

describe('After-sales reviews disputes returns refunds (batch 13)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let afterSales: AfterSalesService;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
  let admin2Token: string;
  let admin3Token: string;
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

  const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 2 };
  const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l', quantity: 1 };

  async function createOrder(items: unknown[], extra = {}, token = customerToken) {
    const res = await http().post('/orders').set(bearer(token)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items, paymentMethod: 'cod', ...extra,
    }).expect(201);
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
      .post(`/admin/orders/${orderId}/assign-driver`).set(bearer(adminToken))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipment = assigned.body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(bearer(driverToken)).send({ status }).expect(200);
    }
    return shipment;
  }

  async function deliver(orderId: string, shipmentId: string, token = customerToken) {
    const tracking = await http().get(`/orders/${orderId}/tracking`)
      .set(bearer(token)).expect(200);
    await http().post(`/driver/shipments/${shipmentId}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
  }

  async function deliveredCodOrder(items: unknown[] = [RICE], token = customerToken) {
    const order = await createOrder(items, {}, token);
    await confirmPrepare(order.id);
    const shipment = await assignAndMove(order.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    await deliver(order.id, shipment.id, token);
    const full = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }, include: { items: { orderBy: { seq: 'asc' } } },
    });
    return { order, shipment, items: full.items };
  }

  async function payables() {
    const res = await http().get('/admin/seller-payables')
      .set(bearer(adminToken)).expect(200);
    return res.body.data as Record<string, unknown>[];
  }

  async function financeReport() {
    const res = await http().get('/admin/reports/seller-settlements')
      .set(bearer(adminToken)).expect(200);
    return res.body.data;
  }

  async function afterSalesReport() {
    const res = await http().get('/admin/reports/after-sales')
      .set(bearer(adminToken)).expect(200);
    return res.body.data;
  }

  function expectReconciled(data: { reconciliation: Record<string, boolean> }) {
    expect(Object.values(data.reconciliation).every(Boolean)).toBe(true);
  }

  async function settleAndPay(payableId: string, sellerId: string) {
    const created = await http().post('/admin/seller-settlements')
      .set(bearer(adminToken))
      .send({ sellerId, items: [{ payableId }] }).expect(201);
    const settlement = created.body.data;
    await http().post(`/admin/seller-settlements/${settlement.id}/submit`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/seller-settlements/${settlement.id}/approve`)
      .set(bearer(admin2Token)).send({ note: 'راجعت المستحق' }).expect(200);
    const paid = await http().post(`/admin/seller-settlements/${settlement.id}/pay`)
      .set(bearer(admin3Token))
      .send({
        payoutReference: `PAYOUT-${RUN}-${settlement.id.slice(0, 6)}`,
        reason: 'صرف تسوية بائع بمرجع موثق',
        amountYer: settlement.netYer, currency: 'YER',
      }).expect(200);
    return paid.body.data;
  }

  async function uploadEvidence(
    path: string, token: string, buffer?: Buffer,
  ) {
    const file = buffer ?? await makePng();
    const intent = await http().post(path).set(bearer(token))
      .send({ declaredSizeBytes: file.length, declaredMimeType: 'image/png' })
      .expect(201);
    const uploaded = await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(file).expect(200);
    return uploaded.body.data;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    afterSales = app.get(AfterSalesService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    afterSales.testHooks = undefined;
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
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

  it('مراجعة مشترٍ استلم فقط: منع غير مشترٍ وتكرار وبائع، تعديل وبلاغ وإخفاء واستعادة ومتوسط', async () => {
    const { order } = await deliveredCodOrder();
    // غير مشترٍ: طلب غيره 404، ومنتج ليس في الطلب 409
    await http().post('/customer/reviews').set(bearer(customer2Token))
      .send({ orderId: order.id, productId: 'prod-basmati-rice', rating: 5 })
      .expect(404);
    await http().post('/customer/reviews').set(bearer(customerToken))
      .send({ orderId: order.id, productId: 'prod-sunflower-oil', rating: 5 })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('PRODUCT_NOT_IN_ORDER'));
    // بائع لا يراجع أصلاً عبر مسار العميل
    await http().post('/customer/reviews').set(bearer(sellerToken))
      .send({ orderId: order.id, productId: 'prod-basmati-rice', rating: 5 })
      .expect(403);
    await http().post('/customer/reviews').set(bearer(driverToken))
      .send({ orderId: order.id, productId: 'prod-basmati-rice', rating: 5 })
      .expect(403);

    const created = await http().post('/customer/reviews').set(bearer(customerToken))
      .send({ orderId: order.id, productId: 'prod-basmati-rice', rating: 4, comment: 'أرز جيد' })
      .expect(201);
    expect(created.body.data).toMatchObject({
      rating: 4, status: 'published', verifiedPurchase: true,
      sellerId: 'seller-alnoor-demo',
    });
    const reviewId = created.body.data.id;
    await http().post('/customer/reviews').set(bearer(customerToken))
      .send({ orderId: order.id, productId: 'prod-basmati-rice', rating: 5 })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('REVIEW_ALREADY_EXISTS'));

    const edited = await http().patch(`/customer/reviews/${reviewId}`)
      .set(bearer(customerToken)).send({ rating: 5, comment: 'أرز ممتاز' }).expect(200);
    expect(edited.body.data).toMatchObject({ rating: 5, editedCount: 1 });

    const publicReviews = await http()
      .get('/catalog/products/prod-basmati-rice/reviews').expect(200);
    expect(publicReviews.body.data).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
    const catalog = await http().get('/catalog/products/prod-basmati-rice').expect(200);
    expect(catalog.body.data).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
    const list = await http().get('/catalog/products?q=أرز').expect(200);
    expect(list.body.data[0]).toMatchObject({ ratingCount: 1 });

    // بلاغ بائع عن مراجعة مسيئة، وإدارة تحسمه بإخفاء
    const report = await http().post(`/reviews/${reviewId}/report`)
      .set(bearer(sellerToken))
      .send({ category: 'abusive', details: 'تعليق مسيء يحتاج مراجعة' }).expect(201);
    await http().post(`/reviews/${reviewId}/report`).set(bearer(sellerToken))
      .send({ category: 'fake', details: 'بلاغ مكرر' }).expect(409);
    await http().post(`/admin/review-reports/${report.body.data.id}/action`)
      .set(bearer(adminToken)).send({ reason: 'بلاغ صحيح؛ إخفاء المراجعة' }).expect(200);
    const afterHide = await http()
      .get('/catalog/products/prod-basmati-rice/reviews').expect(200);
    expect(afterHide.body.data).toMatchObject({ ratingAverage: null, ratingCount: 0 });
    // مخفية لا تُعدَّل
    await http().patch(`/customer/reviews/${reviewId}`).set(bearer(customerToken))
      .send({ rating: 1 }).expect(409);
    const restored = await http().post(`/admin/reviews/${reviewId}/restore`)
      .set(bearer(adminToken)).send({ reason: 'مراجعة مشروعة بعد التحقق' }).expect(200);
    expect(restored.body.data.status).toBe('published');
    const audit = await prisma.afterSalesAuditLog.findMany({
      where: { entityType: 'review', entityId: reviewId }, orderBy: { seq: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual(
      ['review_created', 'review_edited', 'review_hidden', 'review_restored']);
  });

  it('مراجعة قبل التسليم مرفوضة', async () => {
    const order = await createOrder([RICE]);
    await http().post('/customer/reviews').set(bearer(customerToken))
      .send({ orderId: order.id, productId: 'prod-basmati-rice', rating: 5 })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('REVIEW_REQUIRES_DELIVERED_ORDER'));
  });

  it('منازعة: تجميد مستحق ومنع تسوية المجمد وردود وحالات حرفية وحسم بائع يفك التجميد وعزل', async () => {
    const { order } = await deliveredCodOrder();
    const before = await payables();
    expect(before[0]).toMatchObject({ netYer: 19000, status: 'AVAILABLE', frozenYer: 0 });

    const dispute = await http().post('/customer/disputes').set(bearer(customerToken))
      .set('Idempotency-Key', `dispute-${RUN}-freeze`)
      .send({
        orderId: order.id, sellerId: 'seller-alnoor-demo', category: 'damaged',
        reason: 'كيس تالف', description: 'وصل أحد الكيسين ممزقاً',
        claimedAmountYer: 9500,
      }).expect(201);
    expect(dispute.body.data).toMatchObject({
      status: 'OPEN', frozenYer: 9500, paidAtRiskYer: 0,
    });
    const disputeId = dispute.body.data.id;
    // replay بنفس المفتاح
    const replay = await http().post('/customer/disputes').set(bearer(customerToken))
      .set('Idempotency-Key', `dispute-${RUN}-freeze`)
      .send({
        orderId: order.id, sellerId: 'seller-alnoor-demo', category: 'damaged',
        reason: 'كيس تالف', description: 'وصل أحد الكيسين ممزقاً',
        claimedAmountYer: 9500,
      }).expect(201);
    expect(replay.body.data.id).toBe(disputeId);
    expect(await prisma.dispute.count()).toBe(1);

    const frozen = await payables();
    expect(frozen[0]).toMatchObject({
      frozenYer: 9500, remainingYer: 9500, status: 'AVAILABLE',
    });
    // تسوية المجمد مرفوضة، والباقي فقط يُسوّى
    await http().post('/admin/seller-settlements').set(bearer(adminToken))
      .send({
        sellerId: 'seller-alnoor-demo',
        items: [{ payableId: frozen[0].id, amountYer: 19000 }],
      }).expect(409);
    const partial = await http().post('/admin/seller-settlements')
      .set(bearer(adminToken))
      .send({
        sellerId: 'seller-alnoor-demo',
        items: [{ payableId: frozen[0].id, amountYer: 9500 }],
      }).expect(201);
    expect(partial.body.data.netYer).toBe(9500);

    // عزل: عميل آخر وبائع آخر وسائق لا يرونها
    await http().get(`/customer/disputes/${disputeId}`).set(bearer(customer2Token)).expect(404);
    await http().get(`/seller/disputes/${disputeId}`).set(bearer(seller2Token)).expect(404);
    await http().get(`/admin/disputes/${disputeId}`).set(bearer(driverToken)).expect(403);
    const sellerView = await http().get(`/seller/disputes/${disputeId}`)
      .set(bearer(sellerToken)).expect(200);
    expect(sellerView.body.data.customerPhone).toBeUndefined();
    expect(sellerView.body.data.items).toHaveLength(1);

    // أدلة آمنة: رفع وعرض برابط موقّع، وملف خبيث مرفوض
    const evidence = await uploadEvidence(
      `/disputes/${disputeId}/evidence/upload-intent`, customerToken);
    expect(evidence.status).toBe('uploaded');
    const detail = await http().get(`/customer/disputes/${disputeId}`)
      .set(bearer(customerToken)).expect(200);
    expect(detail.body.data.evidence).toHaveLength(1);
    const content = await http().get(detail.body.data.evidence[0].url).expect(200);
    expect(content.headers['content-type']).toContain('image/png');
    expect(JSON.stringify(detail.body.data)).not.toMatch(/evidence\/[0-9a-f-]{36}\.(jpg|png|webp)/);
    const evil = Buffer.from('<svg onload=alert(1)></svg>');
    const evilIntent = await http()
      .post(`/disputes/${disputeId}/evidence/upload-intent`).set(bearer(customerToken))
      .send({ declaredSizeBytes: evil.length, declaredMimeType: 'image/png' }).expect(201);
    await http().put(evilIntent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(evil).expect(400);

    // ردود وحالات
    const sellerReply = await http().post(`/seller/disputes/${disputeId}/messages`)
      .set(bearer(sellerToken)).send({ body: 'سنعوض الكيس التالف' }).expect(201);
    expect(sellerReply.body.data.status).toBe('WAITING_CUSTOMER');
    const customerReply = await http().post(`/customer/disputes/${disputeId}/messages`)
      .set(bearer(customerToken)).send({ body: 'أرفقت صورة التلف' }).expect(201);
    expect(customerReply.body.data.status).toBe('WAITING_SELLER');
    const review = await http().post(`/admin/disputes/${disputeId}/start-review`)
      .set(bearer(adminToken)).send({ reason: 'بدء تحقيق الإدارة' }).expect(200);
    expect(review.body.data.status).toBe('UNDER_REVIEW');
    // بائع لا يحسم نزاعه
    await http().post(`/admin/disputes/${disputeId}/resolve`).set(bearer(sellerToken))
      .send({ outcome: 'seller', reason: 'أحسم لنفسي' }).expect(403);
    const resolved = await http().post(`/admin/disputes/${disputeId}/resolve`)
      .set(bearer(adminToken))
      .send({ outcome: 'seller', reason: 'الدليل لا يثبت تلفاً من البائع' }).expect(200);
    expect(resolved.body.data).toMatchObject({ status: 'RESOLVED', frozenYer: 0 });
    const after = await payables();
    expect(after[0]).toMatchObject({ frozenYer: 0, heldYer: 9500, remainingYer: 9500 });
    const closed = await http().post(`/admin/disputes/${disputeId}/close`)
      .set(bearer(adminToken)).send({ reason: 'إغلاق بعد الحسم' }).expect(200);
    expect(closed.body.data.status).toBe('CLOSED');
    expectReconciled(await financeReport());
    expectReconciled(await afterSalesReport());
  });

  it('منازعة طلب متعدد البائعين معزولة لكل بائع وتجميد كل مستحق وحده', async () => {
    const order = await createOrder([RICE, OIL]);
    await confirmPrepare(order.id, sellerToken);
    const shipment = await assignAndMove(order.id);
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    await deliver(order.id, shipment.id);
    const rows = await payables();
    expect(rows).toHaveLength(2);

    const dispute = await http().post('/customer/disputes').set(bearer(customerToken))
      .send({
        orderId: order.id, sellerId: 'seller-aden-demo', category: 'missing_item',
        reason: 'زيت ناقص', description: 'لم يصل الزيت مع الطلب',
      }).expect(201);
    expect(dispute.body.data.items).toHaveLength(1);
    expect(dispute.body.data.items[0].productId).toBe('prod-sunflower-oil');
    const after = await payables();
    const alnoor = after.find((p) => p.sellerId === 'seller-alnoor-demo')!;
    const aden = after.find((p) => p.sellerId === 'seller-aden-demo')!;
    expect(alnoor.frozenYer).toBe(0);
    expect(aden).toMatchObject({ frozenYer: 4200, status: 'FROZEN', remainingYer: 0 });
    // بائع الأرز لا يرى منازعة بائع الزيت
    await http().get(`/seller/disputes/${dispute.body.data.id}`)
      .set(bearer(sellerToken)).expect(404);
    const sellerView = await http().get(`/seller/disputes/${dispute.body.data.id}`)
      .set(bearer(seller2Token)).expect(200);
    expect(JSON.stringify(sellerView.body.data)).not.toContain('prod-basmati-rice');
  });

  it('منازعة بعد مهلة 7 أيام مرفوضة، ولم يصل قبل الخروج مرفوضة', async () => {
    const { order } = await deliveredCodOrder();
    await prisma.sellerPayable.updateMany({
      where: { orderId: order.id },
      data: { deliveredAt: new Date(Date.now() - 8 * 86_400_000) },
    });
    await http().post('/customer/disputes').set(bearer(customerToken))
      .send({
        orderId: order.id, sellerId: 'seller-alnoor-demo', category: 'damaged',
        reason: 'تلف متأخر', description: 'اكتشفت التلف متأخراً',
      }).expect(409)
      .expect((res) => expect(res.body.code).toBe('DISPUTE_WINDOW_CLOSED'));
    const pending = await createOrder([RICE]);
    await http().post('/customer/disputes').set(bearer(customerToken))
      .send({
        orderId: pending.id, sellerId: 'seller-alnoor-demo', category: 'not_delivered',
        reason: 'لم يصل', description: 'الطلب لم يصل بعد',
      }).expect(409);
  });

  it('إرجاع جزئي: كمية زائدة واستثناء سياسة وفحص صالح يعيد مخزوناً مرة واحدة واسترداد جزئي COD منفصل', async () => {
    const { order, items } = await deliveredCodOrder();
    const riceItem = items[0];
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock;
    // كمية أكبر من مشتراة
    await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId: order.id, reasonCategory: 'damaged', description: 'كيس تالف',
        items: [{ orderItemId: riceItem.id, quantity: 3 }],
      }).expect(409)
      .expect((res) => expect(res.body.code).toBe('RETURN_QUANTITY_EXCEEDS_PURCHASED'));
    // سياسة استثناء منتج
    await http().patch('/admin/after-sales/policy').set(bearer(adminToken))
      .send({ excludedProductIds: ['prod-basmati-rice'], reason: 'استثناء مؤقت للاختبار' })
      .expect(200);
    await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId: order.id, reasonCategory: 'damaged', description: 'كيس تالف',
        items: [{ orderItemId: riceItem.id, quantity: 1 }],
      }).expect(409)
      .expect((res) => expect(res.body.code).toBe('PRODUCT_NOT_RETURNABLE'));
    await http().patch('/admin/after-sales/policy').set(bearer(adminToken))
      .send({ excludedProductIds: [], reason: 'إلغاء الاستثناء' }).expect(200);

    const created = await http().post('/customer/returns').set(bearer(customerToken))
      .set('Idempotency-Key', `return-${RUN}-partial`)
      .send({
        orderId: order.id, reasonCategory: 'damaged', description: 'كيس واحد تالف',
        items: [{ orderItemId: riceItem.id, quantity: 1 }],
      }).expect(201);
    expect(created.body.data).toMatchObject({ status: 'REQUESTED', totalYer: 9500 });
    const returnId = created.body.data.id;
    const returnItemId = created.body.data.items[0].id;
    // لا مخزون عند الطلب ولا استرداد قبل الفحص
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock).toBe(stockBefore);
    await http().post(`/admin/returns/${returnId}/refunds`).set(bearer(adminToken))
      .send({ amountYer: 9500, reason: 'استرداد مبكر' }).expect(409);

    const approved = await http().post(`/seller/returns/${returnId}/approve`)
      .set(bearer(sellerToken)).send({ reason: 'نقبل إرجاع الكيس التالف' }).expect(200);
    expect(approved.body.data.status).toBe('APPROVED');
    await http().post(`/admin/returns/${returnId}/pickup-pending`)
      .set(bearer(adminToken)).send({ reason: 'بانتظار استلام المرتجع' }).expect(200);
    const received = await http().post(`/admin/returns/${returnId}/received`)
      .set(bearer(adminToken)).send({ reason: 'استلمنا الكيس فعلياً' }).expect(200);
    expect(received.body.data.status).toBe('RECEIVED');
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock).toBe(stockBefore);

    const inspected = await http().post(`/admin/returns/${returnId}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص الاستلام',
        items: [{ returnItemId, outcome: 'restockable', receivedQuantity: 1, note: 'سليم قابل للبيع' }],
      }).expect(200);
    expect(inspected.body.data.status).toBe('INSPECTED');
    expect(inspected.body.data.items[0]).toMatchObject({
      inspectionStatus: 'restockable', restockedQuantity: 1,
    });
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock).toBe(stockBefore + 1);
    expect(await prisma.stockMovement.count({
      where: { type: 'return_restock', referenceId: returnItemId },
    })).toBe(1);

    // استرداد جزئي منفصل: إنشاء واعتماد وتنفيذ بفصل أشخاص
    const refund = await http().post(`/admin/returns/${returnId}/refunds`)
      .set(bearer(adminToken))
      .send({ amountYer: 9500, reason: 'رد قيمة كيس واحد' }).expect(201);
    expect(refund.body.data).toMatchObject({ status: 'PENDING_APPROVAL', amountYer: 9500 });
    const refundId = refund.body.data.id;
    await http().post(`/admin/returns/${returnId}/refunds`).set(bearer(adminToken))
      .send({ amountYer: 100, reason: 'استرداد ثانٍ' }).expect(409);
    await http().post(`/admin/refunds/${refundId}/approve`).set(bearer(adminToken))
      .send({ reason: 'أعتمد بنفسي' }).expect(409)
      .expect((res) => expect(res.body.code).toBe('SEPARATION_OF_DUTIES_REQUIRED'));
    const approvedRefund = await http().post(`/admin/refunds/${refundId}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'راجعت الفحص والمدفوع فعلياً' }).expect(200);
    expect(approvedRefund.body.data.status).toBe('APPROVED');
    // الاعتماد لا يعني تنفيذاً ولا إكمال إرجاع
    const midReturn = await http().get(`/customer/returns/${returnId}`)
      .set(bearer(customerToken)).expect(200);
    expect(midReturn.body.data.status).toBe('INSPECTED');
    await http().post(`/admin/refunds/${refundId}/execute`).set(bearer(admin2Token))
      .send({
        reason: 'تنفيذ بنفسي', executionMethod: 'cash',
        executionReference: `CASH-${RUN}-1`,
      }).expect(409);
    const executed = await http().post(`/admin/refunds/${refundId}/execute`)
      .set(bearer(admin3Token))
      .send({
        reason: 'سلّمنا المبلغ نقداً للعميل بإقرار',
        executionMethod: 'cash', executionReference: `CASH-${RUN}-1`,
      }).expect(200);
    expect(executed.body.data).toMatchObject({
      status: 'EXECUTED', executionMethod: 'cash',
      executionReference: `CASH-${RUN}-1`,
    });
    const doneReturn = await http().get(`/customer/returns/${returnId}`)
      .set(bearer(customerToken)).expect(200);
    expect(doneReturn.body.data.status).toBe('COMPLETED');
    const rows = await payables();
    expect(rows[0]).toMatchObject({
      grossYer: 19000, refundedYer: 9500, refundedGrossYer: 9500,
      remainingYer: 9500, status: 'AVAILABLE',
    });
    const ledger = await prisma.financialLedgerEntry.findMany({
      where: { refundId }, orderBy: { seq: 'asc' },
    });
    expect(ledger.map((e) => e.entryType)).toEqual(expect.arrayContaining(
      ['customer_refund_due', 'customer_refund_paid', 'reversal']));
    expectReconciled(await financeReport());
    expectReconciled(await afterSalesReport());
    const notifications = await prisma.notification.findMany({
      where: { type: { in: ['refund_approved', 'refund_executed'] } },
    });
    expect(notifications.length).toBeGreaterThan(0);
    expect(new Set(notifications.map((n) => n.dedupeKey)).size)
      .toBe(notifications.length);
  });

  it('إرجاع كامل تالف لا يعيد مخزوناً، وفحص إضافي يبقيه مستلماً', async () => {
    const { order, items } = await deliveredCodOrder();
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock;
    const created = await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId: order.id, reasonCategory: 'damaged', description: 'الكيسان تالفان',
        items: [{ orderItemId: items[0].id, quantity: 2 }],
      }).expect(201);
    const returnId = created.body.data.id;
    const returnItemId = created.body.data.items[0].id;
    await http().post(`/admin/returns/${returnId}/approve`).set(bearer(adminToken))
      .send({ reason: 'قبول إرجاع كامل' }).expect(200);
    await http().post(`/admin/returns/${returnId}/received`).set(bearer(adminToken))
      .send({ reason: 'استلام فعلي' }).expect(200);
    const further = await http().post(`/admin/returns/${returnId}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص أولي',
        items: [{ returnItemId, outcome: 'needs_further_inspection', receivedQuantity: 2 }],
      }).expect(200);
    expect(further.body.data.status).toBe('RECEIVED');
    const inspected = await http().post(`/admin/returns/${returnId}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص نهائي',
        items: [{ returnItemId, outcome: 'damaged', receivedQuantity: 2, note: 'تالف لا يباع' }],
      }).expect(200);
    expect(inspected.body.data.status).toBe('INSPECTED');
    expect(inspected.body.data.items[0].restockedQuantity).toBe(0);
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock).toBe(stockBefore);
    expect(await prisma.stockMovement.count({ where: { type: 'return_restock' } })).toBe(0);
  });

  it('استرداد بعد صرف مستحق البائع يصبح ديناً قابلاً للسداد، بلا حذف قيود', async () => {
    const { order, items } = await deliveredCodOrder([{ ...RICE, quantity: 1 }]);
    const rows = await payables();
    await settleAndPay(rows[0].id as string, 'seller-alnoor-demo');
    expect((await payables())[0]).toMatchObject({ status: 'PAID', paidYer: 9500 });

    const dispute = await http().post('/customer/disputes').set(bearer(customerToken))
      .send({
        orderId: order.id, sellerId: 'seller-alnoor-demo', category: 'damaged',
        reason: 'منتج تالف', description: 'الأرز تالف بالكامل',
      }).expect(201);
    expect(dispute.body.data).toMatchObject({ frozenYer: 0, paidAtRiskYer: 9500 });
    const resolved = await http()
      .post(`/admin/disputes/${dispute.body.data.id}/resolve`).set(bearer(adminToken))
      .send({
        outcome: 'customer', reason: 'ثبت التلف؛ رد كامل',
        refundAmountYer: 9500,
      }).expect(200);
    expect(resolved.body.data.refunds).toHaveLength(1);
    const refundId = resolved.body.data.refunds[0].id;
    await http().post(`/admin/refunds/${refundId}/approve`).set(bearer(admin2Token))
      .send({ reason: 'اعتماد رد بعد صرف المستحق' }).expect(200);
    const after = await payables();
    expect(after[0]).toMatchObject({ status: 'REVERSED', refundedYer: 9500 });
    const report = await financeReport();
    expect(report.totals.debitOutstandingYer).toBe(9500);
    expectReconciled(report);
    await http().post(`/admin/refunds/${refundId}/execute`).set(bearer(admin3Token))
      .send({
        reason: 'تسليم نقدي موثق', executionMethod: 'cash',
        executionReference: `CASH-${RUN}-debt`,
      }).expect(200);
    const closedDispute = await http().get(`/customer/disputes/${dispute.body.data.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(closedDispute.body.data.status).toBe('CLOSED');
    // سداد دين البائع بمرجع
    await http().post(`/admin/seller-payables/${rows[0].id}/debit-repayment`)
      .set(bearer(adminToken))
      .send({
        reference: `DEBIT-${RUN}-1`, reason: 'سداد بائع دين الاسترداد',
        amountYer: 9500, currency: 'YER',
      }).expect(200);
    expect((await financeReport()).totals.debitOutstandingYer).toBe(0);
    expect(items).toHaveLength(1);
  });

  it('تزامن قرارات وردود واسترداد: واحد ينجح وآخر تعارض، بلا رد أو مخزون مكرر', async () => {
    const { order, items } = await deliveredCodOrder();
    const dispute = await http().post('/customer/disputes').set(bearer(customerToken))
      .send({
        orderId: order.id, sellerId: 'seller-alnoor-demo', category: 'damaged',
        reason: 'تلف', description: 'كيس تالف',
        claimedAmountYer: 9500,
      }).expect(201);
    const disputeId = dispute.body.data.id;
    const resolves = await Promise.all([
      http().post(`/admin/disputes/${disputeId}/resolve`).set(bearer(adminToken))
        .send({ outcome: 'seller', reason: 'حسم متزامن أول' }),
      http().post(`/admin/disputes/${disputeId}/resolve`).set(bearer(admin2Token))
        .send({ outcome: 'customer', reason: 'حسم متزامن ثانٍ' }),
    ]);
    expect(resolves.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.afterSalesAuditLog.count({
      where: { entityType: 'dispute', entityId: disputeId, action: 'dispute_resolve' },
    })).toBe(1);

    const created = await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId: order.id, reasonCategory: 'damaged', description: 'إرجاع كيس',
        items: [{ orderItemId: items[0].id, quantity: 1 }],
      }).expect(201);
    const returnId = created.body.data.id;
    const returnItemId = created.body.data.items[0].id;
    const decisions = await Promise.all([
      http().post(`/seller/returns/${returnId}/approve`).set(bearer(sellerToken))
        .send({ reason: 'قبول متزامن' }),
      http().post(`/admin/returns/${returnId}/reject`).set(bearer(adminToken))
        .send({ reason: 'رفض متزامن' }),
    ]);
    expect(decisions.map((r) => r.status).sort()).toEqual([200, 409]);
    const finalReturn = await prisma.returnRequest.findUniqueOrThrow({
      where: { id: returnId },
    });
    if (finalReturn.status === 'REJECTED') {
      // أعد إنشاء إرجاع لمسار الاسترداد المتزامن
      const again = await http().post('/customer/returns').set(bearer(customerToken))
        .send({
          orderId: order.id, reasonCategory: 'damaged', description: 'إرجاع كيس آخر',
          items: [{ orderItemId: items[0].id, quantity: 1 }],
        }).expect(201);
      await http().post(`/seller/returns/${again.body.data.id}/approve`)
        .set(bearer(sellerToken)).send({ reason: 'قبول' }).expect(200);
      await http().post(`/admin/returns/${again.body.data.id}/received`)
        .set(bearer(adminToken)).send({ reason: 'استلام' }).expect(200);
      await http().post(`/admin/returns/${again.body.data.id}/inspect`)
        .set(bearer(adminToken))
        .send({
          reason: 'فحص',
          items: [{
            returnItemId: again.body.data.items[0].id,
            outcome: 'restockable', receivedQuantity: 1,
          }],
        }).expect(200);
      const refund = await http().post(`/admin/returns/${again.body.data.id}/refunds`)
        .set(bearer(adminToken)).send({ amountYer: 9500, reason: 'رد كيس' }).expect(201);
      const approvals = await Promise.all([
        http().post(`/admin/refunds/${refund.body.data.id}/approve`)
          .set(bearer(admin2Token)).send({ reason: 'اعتماد أول' }),
        http().post(`/admin/refunds/${refund.body.data.id}/approve`)
          .set(bearer(admin2Token)).send({ reason: 'اعتماد ثانٍ' }),
      ]);
      expect(approvals.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.financialLedgerEntry.count({
        where: { refundId: refund.body.data.id, entryType: 'customer_refund_due' },
      })).toBe(1);
    } else {
      await http().post(`/admin/returns/${returnId}/received`)
        .set(bearer(adminToken)).send({ reason: 'استلام' }).expect(200);
      const inspections = await Promise.all([
        http().post(`/admin/returns/${returnId}/inspect`).set(bearer(adminToken))
          .send({
            reason: 'فحص أول',
            items: [{ returnItemId, outcome: 'restockable', receivedQuantity: 1 }],
          }),
        http().post(`/admin/returns/${returnId}/inspect`).set(bearer(admin2Token))
          .send({
            reason: 'فحص ثانٍ',
            items: [{ returnItemId, outcome: 'restockable', receivedQuantity: 1 }],
          }),
      ]);
      expect(inspections.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.stockMovement.count({
        where: { type: 'return_restock', referenceId: returnItemId },
      })).toBe(1);
    }
  });

  it('حقن فشل منتصف اعتماد استرداد بلا أثر جزئي ثم إعادة محاولة ناجحة', async () => {
    const { order, items } = await deliveredCodOrder([{ ...RICE, quantity: 1 }]);
    const created = await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId: order.id, reasonCategory: 'damaged', description: 'كيس تالف',
        items: [{ orderItemId: items[0].id, quantity: 1 }],
      }).expect(201);
    const returnId = created.body.data.id;
    await http().post(`/seller/returns/${returnId}/approve`).set(bearer(sellerToken))
      .send({ reason: 'قبول الإرجاع' }).expect(200);
    await http().post(`/admin/returns/${returnId}/received`).set(bearer(adminToken))
      .send({ reason: 'استلام فعلي' }).expect(200);
    await http().post(`/admin/returns/${returnId}/inspect`).set(bearer(adminToken))
      .send({
        reason: 'فحص',
        items: [{
          returnItemId: created.body.data.items[0].id,
          outcome: 'damaged', receivedQuantity: 1,
        }],
      }).expect(200);
    const refund = await http().post(`/admin/returns/${returnId}/refunds`)
      .set(bearer(adminToken)).send({ amountYer: 9500, reason: 'رد كامل' }).expect(201);
    const refundId = refund.body.data.id;
    afterSales.testHooks = {
      afterRefundLedgerWritten: () => {
        throw new Error('injected database failure mid refund approval');
      },
    };
    await http().post(`/admin/refunds/${refundId}/approve`).set(bearer(admin2Token))
      .send({ reason: 'اعتماد سيُحقن فشله' }).expect(500);
    afterSales.testHooks = undefined;
    const row = await prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
    expect(row.status).toBe('PENDING_APPROVAL');
    expect(await prisma.financialLedgerEntry.count({ where: { refundId } })).toBe(0);
    expect((await payables())[0]).toMatchObject({ refundedYer: 0, status: 'AVAILABLE' });
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: refundId, eventType: 'refund_approved' },
    })).toBe(0);
    const approved = await http().post(`/admin/refunds/${refundId}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'اعتماد بعد زوال الفشل' }).expect(200);
    expect(approved.body.data.status).toBe('APPROVED');
    expect(await prisma.financialLedgerEntry.count({
      where: { refundId, entryType: 'customer_refund_due' },
    })).toBe(1);
  });

  it('تحويل يدوي: استردادان جزئيان بمرجع ومطابقة، والدفع يبقى معتمداً لأن أجرة التوصيل لم تُرد', async () => {
    const account = await http().post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken))
      .send({
        code: `test-bank-${RUN}`,
        providerNameAr: 'بنك اختباري تجريبي', providerNameEn: 'Demo Test Bank',
        accountHolderName: 'حساب اختباري — لا تحوّل إليه',
        accountNumberDisplay: 'DEMO-TEST-001',
        instructionsAr: 'حساب اختباري موسوم للتجربة فقط',
        instructionsEn: 'Labeled demo test account only',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201);
    const order = await createOrder([RICE], {
      paymentMethod: 'manual_transfer', transferAccountId: account.body.data.id,
    });
    const paymentRes = await http().get(`/orders/${order.id}/payment`)
      .set(bearer(customerToken)).expect(200);
    const payment = paymentRes.body.data;
    const receipt = await makePng();
    const intent = await http()
      .post(`/orders/${order.id}/payment/receipt/upload-intent`)
      .set(bearer(customerToken))
      .send({
        declaredSizeBytes: receipt.length, declaredMimeType: 'image/png',
        declaredAmountYer: order.totalYer, senderName: 'عميل اختبار',
        transferReference: `TRX-${RUN}-1`,
      }).expect(201);
    await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(receipt).expect(200);
    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    await confirmPrepare(order.id);
    const shipment = await assignAndMove(order.id);
    await deliver(order.id, shipment.id);
    const orderRow = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }, include: { items: true },
    });

    async function returnAndRefund(quantity: number, amountYer: number, suffix: string) {
      const created = await http().post('/customer/returns').set(bearer(customerToken))
        .send({
          orderId: order.id, reasonCategory: 'damaged',
          description: `إرجاع ${suffix}`,
          items: [{ orderItemId: orderRow.items[0].id, quantity }],
        }).expect(201);
      const returnId = created.body.data.id;
      await http().post(`/seller/returns/${returnId}/approve`).set(bearer(sellerToken))
        .send({ reason: 'قبول إرجاع' }).expect(200);
      await http().post(`/admin/returns/${returnId}/received`).set(bearer(adminToken))
        .send({ reason: 'استلام' }).expect(200);
      await http().post(`/admin/returns/${returnId}/inspect`).set(bearer(adminToken))
        .send({
          reason: 'فحص',
          items: [{
            returnItemId: created.body.data.items[0].id,
            outcome: 'damaged', receivedQuantity: quantity,
          }],
        }).expect(200);
      const refund = await http().post(`/admin/returns/${returnId}/refunds`)
        .set(bearer(adminToken))
        .send({ amountYer, reason: `رد ${suffix}` }).expect(201);
      await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
        .set(bearer(admin2Token)).send({ reason: 'اعتماد رد تحويل' }).expect(200);
      return refund.body.data.id as string;
    }

    const firstRefundId = await returnAndRefund(1, 9500, 'جزئي');
    let paymentNow = await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentNow.status).toBe('APPROVED');
    await http().post(`/admin/refunds/${firstRefundId}/execute`).set(bearer(admin3Token))
      .send({
        reason: 'رد تحويل جزئي بمرجع', executionMethod: 'transfer',
        executionReference: `REFUND-TRX-${RUN}-1`,
      }).expect(200);

    const secondRefundId = await returnAndRefund(1, 9500, 'مكمل');
    // مجموع المعتمد 19000 < إجمالي الدفع 20000 (توصيل 1000) فلا REFUND_PENDING بعد
    paymentNow = await prisma.orderPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paymentNow.status).toBe('APPROVED');
    await http().post(`/admin/refunds/${secondRefundId}/execute`).set(bearer(admin3Token))
      .send({
        reason: 'رد تحويل مكمل بمرجع', executionMethod: 'transfer',
        executionReference: `REFUND-TRX-${RUN}-2`,
      }).expect(200);
    const manualReport = await http().get('/admin/reports/manual-transfer')
      .set(bearer(adminToken)).expect(200);
    expectReconciled(manualReport.body.data);
    expectReconciled(await financeReport());
    expectReconciled(await afterSalesReport());
    expect((await payables())[0]).toMatchObject({ status: 'REVERSED', refundedYer: 19000 });
  });

  it('استرداد «لم يصل» معتمد قبل التسليم يُخصم من مستحق البائع عند التسليم فلا يُسوّى مرتين', async () => {
    const account = await http().post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken))
      .send({
        code: `test-bank-early-${RUN}`,
        providerNameAr: 'بنك اختباري تجريبي', providerNameEn: 'Demo Test Bank',
        accountHolderName: 'حساب اختباري — لا تحوّل إليه',
        accountNumberDisplay: 'DEMO-TEST-002',
        instructionsAr: 'حساب اختباري موسوم للتجربة فقط',
        instructionsEn: 'Labeled demo test account only',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201);
    const order = await createOrder([{ ...RICE, quantity: 1 }], {
      paymentMethod: 'manual_transfer', transferAccountId: account.body.data.id,
    });
    const paymentRes = await http().get(`/orders/${order.id}/payment`)
      .set(bearer(customerToken)).expect(200);
    const receipt = await makePng();
    const intent = await http()
      .post(`/orders/${order.id}/payment/receipt/upload-intent`)
      .set(bearer(customerToken))
      .send({
        declaredSizeBytes: receipt.length, declaredMimeType: 'image/png',
        declaredAmountYer: order.totalYer, senderName: 'عميل اختبار',
        transferReference: `TRX-${RUN}-early`,
      }).expect(201);
    await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(receipt).expect(200);
    await http().post(`/admin/payments/${paymentRes.body.data.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${paymentRes.body.data.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    await confirmPrepare(order.id);
    const shipment = await assignAndMove(order.id);
    const dispute = await http().post('/customer/disputes').set(bearer(customerToken))
      .send({
        orderId: order.id, sellerId: 'seller-alnoor-demo', category: 'not_delivered',
        reason: 'لم يصل الطلب', description: 'خرج للتوصيل ولم يصلني شيء',
      }).expect(201);
    const resolved = await http()
      .post(`/admin/disputes/${dispute.body.data.id}/resolve`).set(bearer(adminToken))
      .send({
        outcome: 'customer', reason: 'ثبت عدم الوصول؛ رد قيمة المنتج',
        refundAmountYer: 9500,
      }).expect(200);
    const refundId = resolved.body.data.refunds[0].id;
    await http().post(`/admin/refunds/${refundId}/approve`).set(bearer(admin2Token))
      .send({ reason: 'اعتماد رد قبل التسليم' }).expect(200);
    await http().post(`/admin/refunds/${refundId}/execute`).set(bearer(admin3Token))
      .send({
        reason: 'رد تحويل بمرجع موثق', executionMethod: 'transfer',
        executionReference: `REFUND-TRX-${RUN}-early`,
      }).expect(200);
    expect(await prisma.sellerPayable.count()).toBe(0);
    // التسليم بعد الرد: المستحق يولد معكوساً بالمردود كاملاً
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(customerToken)).expect(200);
    const delivered = await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp });
    if (delivered.status !== 200) console.error('DELIVER_ERROR', delivered.status, JSON.stringify(delivered.body));
    expect(delivered.status).toBe(200);
    const rows = await payables();
    expect(rows[0]).toMatchObject({
      status: 'REVERSED', refundedYer: 9500, refundedGrossYer: 9500, remainingYer: 0,
    });
    expectReconciled(await financeReport());
    expectReconciled(await afterSalesReport());
  });

  it('قيود قاعدة مباشرة ترفض تقييماً وحالات ومبالغ باطلة', async () => {
    const { order, items } = await deliveredCodOrder([{ ...RICE, quantity: 1 }]);
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO product_reviews (id, customer_id, product_id, seller_id, order_id, order_item_id, rating)
       VALUES ('bad-review', 'user-demo-customer', 'prod-basmati-rice', 'seller-alnoor-demo', $1, $2, 9)`,
      order.id, items[0].id,
    )).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO disputes (id, order_id, customer_id, seller_id, category, reason, description, status, response_due_at)
       VALUES ('bad-dispute', $1, 'user-demo-customer', 'seller-alnoor-demo', 'damaged', 'سبب', 'وصف كافٍ', 'OPENN', now())`,
      order.id,
    )).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(
      `UPDATE seller_payables SET frozen_yer = net_yer + 1 WHERE order_id = $1`,
      order.id,
    )).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(
      `INSERT INTO refunds (id, order_id, customer_id, seller_id, payment_method, amount_yer, reason, created_by_user_id)
       VALUES ('bad-refund', $1, 'user-demo-customer', 'seller-alnoor-demo', 'cod', -5, 'سبب', 'user-demo-admin')`,
      order.id,
    )).rejects.toThrow();
  });
});
