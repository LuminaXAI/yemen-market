import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 53: توحيد تنبيه عودة مخزون المفضلة في كل مسارات زيادة
 * المخزون ضد PostgreSQL حقيقي معزول: إلغاء طلب، انتهاء دفع تحويل،
 * فحص إرجاع صالح، تعديل يدوي، استيراد CSV. تنبيه داخلي واحد لكل
 * مفضّل عند انتقال مجموع مخزون منتج قابل للبيع من 0 إلى >0 فقط،
 * بلا تكرار عند إعادة إرسال/معالجة Outbox/تزامن، وبلا أثر جزئي
 * عند فشل منتصف المعاملة. لا SMS/FCM مدّعى.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', driver: '770000005',
};
const CSV_HEADER =
  'product_sku,product_name_ar,product_name_en,category_id,description_ar,price_yer,status,low_stock_threshold,tags,variant_sku,variant_name_ar,variant_name_en,price_delta_yer,stock,variant_low_stock_threshold,is_active,attributes';

describe('Favorite back-in-stock on every restock path (batch 53)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(stock = 1, status = 'published') {
    seq++;
    const sku = `B53-${seq}-MAIN`;
    const res = await http().post('/seller/products').set(as('seller')).send({
      sku, categoryId: 'cat-food', nameAr: `منتج عودة ${seq}`,
      nameEn: `Restock Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: 5000, status, lowStockThreshold: 5,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
        priceDeltaYer: 0, stock: Math.max(stock, 1), attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    if (stock === 0) {
      // النشر يشترط متغيراً قابلاً للشراء؛ النفاد يحدث بعد النشر.
      await adjust(res.body.data.variants[0].id, 0, `b53-zero-${seq}`)
        .then((r) => expect(r.status).toBe(200));
    }
    return res.body.data;
  }

  async function favorite(productId: string, role = 'customer2') {
    await http().post('/customer/favorites').set(as(role))
      .send({ productId }).expect(201);
  }

  function orderBody(productId: string, variantId: string, quantity = 1, extra = {}) {
    return {
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [{ productId, variantId, quantity }],
      paymentMethod: 'cod', ...extra,
    };
  }

  async function adjust(variantId: string, setTo: number, key: string) {
    return http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(as('seller'))
      .send({ setTo, reasonAr: 'جرد يدوي موثق', idempotencyKey: key });
  }

  async function backInStockCount(productId: string) {
    const events = await prisma.outboxEvent.count({
      where: { aggregateId: productId, eventType: 'favorite_back_in_stock' },
    });
    const notifications = await prisma.notification.count({
      where: { type: 'favorite_back_in_stock', titleAr: { contains: 'عاد' } },
    });
    return { events, notifications };
  }

  async function stockOf(variantId: string) {
    return (await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId }, select: { stock: true },
    })).stock;
  }

  it('order cancel restocks a sold-out favorite: one alert, retry and outbox reprocess do not duplicate', async () => {
    const p = await createProduct(1);
    const variantId = p.variants[0].id;
    await favorite(p.id);
    const order = (await http().post('/orders').set(as('customer'))
      .send(orderBody(p.id, variantId)).expect(201)).body.data;
    expect(await stockOf(variantId)).toBe(0);
    expect((await backInStockCount(p.id)).events).toBe(0);

    await http().post(`/orders/${order.id}/cancel`).set(as('customer'))
      .send({}).expect(200);
    expect(await stockOf(variantId)).toBe(1);
    const after = await backInStockCount(p.id);
    expect(after.events).toBe(1);
    expect(after.notifications).toBe(1);
    // تنبيه البائع القائم باقٍ.
    expect(await prisma.notification.count({
      where: { type: 'stock_back' },
    })).toBeGreaterThanOrEqual(1);
    const note = await prisma.notification.findFirstOrThrow({
      where: { type: 'favorite_back_in_stock' },
    });
    expect(note.titleEn).toContain('back in stock');
    expect(note.channel).toBe('in_app');
    expect(note.fcmStatus).toBe('not_configured');

    // إعادة إلغاء مرفوضة ولا تنبيه ثانٍ، وإعادة معالجة Outbox بلا ازدواج.
    await http().post(`/orders/${order.id}/cancel`).set(as('customer'))
      .send({}).expect(409);
    const repo = new PrismaDeliveryRepository(
      app.get(PrismaService));
    await repo.processOutbox({ limit: 50, workerId: 'b53-a', nowMs: Date.now() });
    await repo.processOutbox({ limit: 50, workerId: 'b53-b', nowMs: Date.now() });
    const final = await backInStockCount(p.id);
    expect(final.events).toBe(1);
    expect(final.notifications).toBe(1);
  });

  it('manual adjust: alert only on 0 to >0, not when stock was already >0, replay does not duplicate', async () => {
    const p = await createProduct(2);
    const variantId = p.variants[0].id;
    await favorite(p.id);
    await adjust(variantId, 5, 'b53-adj-above0').then((r) => expect(r.status).toBe(200));
    expect((await backInStockCount(p.id)).events).toBe(0);
    await adjust(variantId, 0, 'b53-adj-to0').then((r) => expect(r.status).toBe(200));
    await adjust(variantId, 3, 'b53-adj-back1').then((r) => expect(r.status).toBe(200));
    expect((await backInStockCount(p.id)).events).toBe(1);
    // إعادة إرسال بنفس المفتاح: alreadyApplied وبلا تنبيه ثانٍ.
    const replay = await adjust(variantId, 3, 'b53-adj-back1');
    expect(replay.status).toBe(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect((await backInStockCount(p.id)).events).toBe(1);
    expect(await stockOf(variantId)).toBe(3);
  });

  it('unpublished product restock sends no favorite alert', async () => {
    const p = await createProduct(1);
    const variantId = p.variants[0].id;
    await favorite(p.id);
    await adjust(variantId, 0, 'b53-draft-to0').then((r) => expect(r.status).toBe(200));
    // إخفاء المنتج (مسودة) ثم زيادة مخزونه: لا تنبيه لغير المنشور.
    await http().post('/seller/products/bulk').set(as('seller'))
      .send({ action: 'hide', productIds: [p.id] }).expect(200);
    await adjust(variantId, 4, 'b53-draft-back').then((r) => expect(r.status).toBe(200));
    expect(await stockOf(variantId)).toBe(4);
    expect((await backInStockCount(p.id)).events).toBe(0);
  });

  it('concurrent restocks racing 0 to >0 produce exactly one alert per favoriter', async () => {
    const p = await createProduct(0);
    const variantId = p.variants[0].id;
    await favorite(p.id);
    await favorite(p.id, 'customer');
    const [a, b] = await Promise.all([
      adjust(variantId, 2, 'b53-race-a'),
      adjust(variantId, 2, 'b53-race-b'),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await stockOf(variantId)).toBe(2);
    // مفضّلان × تنبيه واحد لكل منهما رغم سباق العمليتين.
    expect((await backInStockCount(p.id)).events).toBe(2);
    const recipients = await prisma.outboxEvent.findMany({
      where: { aggregateId: p.id, eventType: 'favorite_back_in_stock' },
      select: { recipientUserId: true },
    });
    expect(new Set(recipients.map((r) => r.recipientUserId)).size).toBe(2);
  });

  it('CSV import restocking a sold-out published product alerts once; replay does not duplicate', async () => {
    const p = await createProduct(0);
    await favorite(p.id);
    const csv = [
      CSV_HEADER,
      `${p.sku},${p.nameAr},${p.nameEn},cat-food,وصف تجريبي موسوم,5000,published,5,,${p.variants[0].sku},عبوة واحدة,One pack,0,6,,true,`,
    ].join('\n');
    const applied = await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: 'b53-import-001' }).expect(200);
    expect(applied.body.data.alreadyApplied).toBe(false);
    expect(await stockOf(p.variants[0].id)).toBe(6);
    expect((await backInStockCount(p.id)).events).toBe(1);
    const replay = await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: 'b53-import-001' }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect((await backInStockCount(p.id)).events).toBe(1);
  });

  it('manual-transfer payment expiry releases stock and alerts the favoriter once', async () => {
    const account = (await http().post('/admin/manual-transfer/accounts')
      .set(as('admin')).send({
        code: 'b53-demo-bank', providerNameAr: 'بنك اختباري تجريبي',
        providerNameEn: 'Demo Test Bank',
        accountHolderName: 'حساب اختباري — لا تحوّل إليه',
        accountNumberDisplay: 'DEMO-B53-001',
        instructionsAr: 'حساب اختباري موسوم للتجربة فقط',
        instructionsEn: 'Labeled demo test account only',
        isDemo: true, isActive: true, sortOrder: 1,
      }).expect(201)).body.data;
    const p = await createProduct(1);
    const variantId = p.variants[0].id;
    await favorite(p.id);
    const order = (await http().post('/orders').set(as('customer'))
      .send(orderBody(p.id, variantId, 1, {
        paymentMethod: 'manual_transfer', transferAccountId: account.id,
      })).expect(201)).body.data;
    expect(await stockOf(variantId)).toBe(0);
    const payment = (await http().get(`/orders/${order.id}/payment`)
      .set(as('customer')).expect(200)).body.data;
    await prisma.orderPayment.update({
      where: { id: payment.id },
      data: {
        createdAt: new Date(Date.now() - 2 * 24 * 3600_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const expired = await http().post('/admin/payments/expire-due')
      .set(as('admin')).send({}).expect(200);
    expect(expired.body.data.expired).toBe(1);
    expect(await stockOf(variantId)).toBe(1);
    expect((await backInStockCount(p.id)).events).toBe(1);
    const again = await http().post('/admin/payments/expire-due')
      .set(as('admin')).send({}).expect(200);
    expect(again.body.data.expired).toBe(0);
    expect((await backInStockCount(p.id)).events).toBe(1);
  });

  it('restockable return inspection alerts the favoriter once when product was sold out', async () => {
    const p = await createProduct(1);
    const variantId = p.variants[0].id;
    await favorite(p.id);
    const order = (await http().post('/orders').set(as('customer'))
      .send(orderBody(p.id, variantId)).expect(201)).body.data;
    expect(await stockOf(variantId)).toBe(0);
    await http().patch(`/orders/${order.id}/status`).set(as('seller'))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(as('seller'))
      .send({ status: 'preparing' }).expect(200);
    const shipment = (await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201)).body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(as('driver')).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(as('driver'))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    const tracking = (await http().get(`/orders/${order.id}/tracking`)
      .set(as('customer')).expect(200)).body.data;
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(as('driver'))
      .send({ otp: tracking.shipment.deliveryOtp }).expect(200);

    const full = await prisma.order.findUniqueOrThrow({
      where: { id: order.id }, include: { items: true },
    });
    const created = (await http().post('/customer/returns').set(as('customer'))
      .set('Idempotency-Key', 'b53-return-001')
      .send({
        orderId: order.id, reasonCategory: 'changed_mind',
        description: 'إرجاع للاختبار التجريبي',
        items: [{ orderItemId: full.items[0].id, quantity: 1 }],
      }).expect(201)).body.data;
    await http().post(`/seller/returns/${created.id}/approve`).set(as('seller'))
      .send({ reason: 'نقبل الإرجاع' }).expect(200);
    await http().post(`/admin/returns/${created.id}/pickup-pending`).set(as('admin'))
      .send({ reason: 'بانتظار الاستلام' }).expect(200);
    await http().post(`/admin/returns/${created.id}/received`).set(as('admin'))
      .send({ reason: 'استلمنا المرتجع فعلياً' }).expect(200);
    expect(await stockOf(variantId)).toBe(0);
    expect((await backInStockCount(p.id)).events).toBe(0);
    await http().post(`/admin/returns/${created.id}/inspect`).set(as('admin'))
      .send({
        reason: 'فحص الاستلام',
        items: [{
          returnItemId: created.items[0].id, outcome: 'restockable',
          receivedQuantity: 1, note: 'سليم قابل للبيع',
        }],
      }).expect(200);
    expect(await stockOf(variantId)).toBe(1);
    expect((await backInStockCount(p.id)).events).toBe(1);
  });

  it('mid-transaction failure rolls back stock and alert together (no partial effect)', async () => {
    const p = await createProduct(0);
    const variantId = p.variants[0].id;
    await favorite(p.id);
    // حقن فشل: قيد يرفض كتابة حدث Outbox لهذا المنتج داخل المعاملة.
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b53_fail_outbox() RETURNS trigger AS $$
      BEGIN
        IF NEW.event_type = 'favorite_back_in_stock' THEN
          RAISE EXCEPTION 'b53 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b53_fail_outbox_trg BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION b53_fail_outbox()`);
    try {
      const res = await adjust(variantId, 4, 'b53-fail-001');
      expect(res.status).toBeGreaterThanOrEqual(500);
      // لا مخزون جزئي ولا حركة ولا تنبيه.
      expect(await stockOf(variantId)).toBe(0);
      expect(await prisma.stockMovement.count({
        where: { variantId, referenceId: 'b53-fail-001' },
      })).toBe(0);
      expect((await backInStockCount(p.id)).events).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b53_fail_outbox_trg ON outbox_events');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b53_fail_outbox()');
    }
    // بعد زوال الفشل تنجح إعادة المحاولة بالمفتاح نفسه وتنبّه مرة.
    await adjust(variantId, 4, 'b53-fail-001').then((r) => expect(r.status).toBe(200));
    expect(await stockOf(variantId)).toBe(4);
    expect((await backInStockCount(p.id)).events).toBe(1);
  });
});
