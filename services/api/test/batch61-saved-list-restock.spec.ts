import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 61: تنبيه عودة مخزون أسطر القوائم المحفوظة ضد PostgreSQL
 * حقيقي معزول — انتقال متغير محفوظ بعينه 0 إلى >0 وهو قابل للبيع
 * (ولو توفر متغير آخر قبلاً)، إشعار واحد لقوائم متعددة، مسارات
 * زيادة ممثلة (يدوي/إلغاء/استيراد/جرد/حفظ منتج/فحص إرجاع)،
 * غير منشور/موقوف/متغير غير نشط، إزالة سطر، تزامن وإعادة معالجة،
 * حقن فشل وrollback، كتم/هدوء، عزل عميل آخر. لا SMS/FCM مدّعى.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};
const CSV_HEADER =
  'product_sku,product_name_ar,product_name_en,category_id,description_ar,price_yer,status,low_stock_threshold,tags,variant_sku,variant_name_ar,variant_name_en,price_delta_yer,stock,variant_low_stock_threshold,is_active,attributes';
const TYPE = 'saved_list_back_in_stock';

describe('Saved-list back-in-stock alerts (batch 61)', () => {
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
  async function createProduct(
    role = 'seller',
    stocks: number[] = [5],
    options: { priceYer?: number } = {},
  ) {
    seq++;
    const sku = `B61-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج محفوظ ${seq}`,
      nameEn: `Saved Restock ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: options.priceYer ?? 10000, status: 'published',
      lowStockThreshold: 1,
      variants: stocks.map((stock, i) => ({
        sku: `${sku}-V${i + 1}`, nameAr: `عبوة ${i + 1}`,
        nameEn: `Pack ${i + 1}`, priceDeltaYer: i * 1000, stock,
        attributes: {},
      })),
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }

  async function saveLine(
    product: any, variantIndex = 0, role = 'customer', listName?: string,
  ) {
    const list = (await http().post('/customer/saved-lists').set(as(role))
      .send({ name: listName ?? `قائمة ${randomUUID().slice(0, 6)}` })
      .expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`).set(as(role))
      .send({
        productId: product.id,
        variantId: product.variants[variantIndex].id, quantity: 1,
      }).expect(201);
    return list;
  }

  async function adjust(
    variantId: string, setTo: number, key: string, role = 'seller',
  ) {
    const prefix = role === 'admin' ? '/admin' : '/seller';
    return http().post(`${prefix}/inventory/variants/${variantId}/adjust`)
      .set(as(role))
      .send({ setTo, reasonAr: 'جرد يدوي موثق', idempotencyKey: key });
  }

  const eventsOf = (productId: string) => prisma.outboxEvent.findMany({
    where: { aggregateId: productId, eventType: TYPE },
    orderBy: { seq: 'asc' },
  });
  const notesOf = () => prisma.notification.findMany({
    where: { type: TYPE }, orderBy: { createdAt: 'asc' },
  });
  const stockOf = async (variantId: string) =>
    (await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId }, select: { stock: true },
    })).stock;

  async function processOutbox() {
    const repo = new PrismaDeliveryRepository(app.get(PrismaService));
    await repo.processOutbox({ limit: 100, workerId: 'b61', nowMs: Date.now() });
  }

  it('variant-specific transition despite another variant in stock; many lists one alert; isolation', async () => {
    const p = await createProduct('seller', [5, 7]);
    const [v1] = p.variants;
    await saveLine(p, 0, 'customer', 'بيت');
    await saveLine(p, 0, 'customer', 'هدايا');
    // عميل آخر لم يحفظ: عزل. ومفضلة العميل نفسه لا تنبّه لأن
    // مجموع المنتج >0 قبلاً (المتغير الثاني متوفر).
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: p.id }).expect(201);
    await adjust(v1.id, 0, 'b61-v1-zero').then((r) => expect(r.status).toBe(200));
    expect(await eventsOf(p.id)).toHaveLength(0);
    await adjust(v1.id, 3, 'b61-v1-back').then((r) => expect(r.status).toBe(200));

    const events = await eventsOf(p.id);
    expect(events).toHaveLength(1);
    expect(events[0].recipientUserId).toBe('user-demo-customer');
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: p.id, eventType: 'favorite_back_in_stock' },
    })).toBe(0);
    const notes = await notesOf();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      userId: 'user-demo-customer', category: 'inventory',
      channel: 'in_app', fcmStatus: 'not_configured',
      deliveryState: 'delivered',
    });
    expect(notes[0].titleAr).toContain('قائمتك المحفوظة');
    expect(notes[0].titleEn).toContain('saved list');
    expect(notes[0].linkPath).toBe(`/products/${p.slug}`);
    expect(JSON.stringify(notes[0])).not.toContain('770000001');
    // إعادة إرسال التعديل بنفس المفتاح وإعادة معالجة Outbox بلا ثانٍ.
    const replay = await adjust(v1.id, 3, 'b61-v1-back');
    expect(replay.body.data.alreadyApplied).toBe(true);
    await processOutbox();
    await processOutbox();
    expect(await eventsOf(p.id)).toHaveLength(1);
    expect(await notesOf()).toHaveLength(1);
  });

  it('no alert when already >0, on adding an available line, or after line removal', async () => {
    const p = await createProduct('seller', [4]);
    const v = p.variants[0];
    await saveLine(p, 0, 'customer');
    // إضافة سطر متوفر لا تنبيه بأثر رجعي، وزيادة فوق >0 لا تنبيه.
    expect(await eventsOf(p.id)).toHaveLength(0);
    await adjust(v.id, 9, 'b61-above0').then((r) => expect(r.status).toBe(200));
    expect(await eventsOf(p.id)).toHaveLength(0);
    // إزالة السطر قبل الانتقال: لا تنبيه.
    const lists = (await http().get('/customer/saved-lists')
      .set(as('customer')).expect(200)).body.data.lists;
    await http()
      .delete(`/customer/saved-lists/${lists[0].id}/items/${p.id}/${v.id}`)
      .set(as('customer')).expect(200);
    await adjust(v.id, 0, 'b61-rm-zero').then((r) => expect(r.status).toBe(200));
    await adjust(v.id, 2, 'b61-rm-back').then((r) => expect(r.status).toBe(200));
    expect(await eventsOf(p.id)).toHaveLength(0);
  });

  it('order cancel restock alerts the saver once', async () => {
    const p = await createProduct('seller', [1]);
    const v = p.variants[0];
    await saveLine(p, 0, 'customer2');
    const order = (await http().post('/orders').set(as('customer')).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [{ productId: p.id, variantId: v.id, quantity: 1 }],
      paymentMethod: 'cod',
    }).expect(201)).body.data;
    expect(await stockOf(v.id)).toBe(0);
    await http().post(`/orders/${order.id}/cancel`).set(as('customer'))
      .send({}).expect(200);
    expect(await stockOf(v.id)).toBe(1);
    const events = await eventsOf(p.id);
    expect(events).toHaveLength(1);
    expect(events[0].recipientUserId).toBe('user-demo-customer-2');
    await http().post(`/orders/${order.id}/cancel`).set(as('customer'))
      .send({}).expect(409);
    expect(await eventsOf(p.id)).toHaveLength(1);
  });

  it('CSV import and stock count restocks alert once each; import replay does not duplicate', async () => {
    const p = await createProduct('seller', [3]);
    await saveLine(p, 0, 'customer');
    await adjust(p.variants[0].id, 0, 'b61-imp-zero')
      .then((r) => expect(r.status).toBe(200));
    const csv = [
      CSV_HEADER,
      `${p.sku},${p.nameAr},${p.nameEn},cat-food,وصف تجريبي موسوم,10000,published,1,,${p.variants[0].sku},عبوة 1,Pack 1,0,6,,true,`,
    ].join('\n');
    await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: 'b61-import-001' }).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);
    const replay = await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: 'b61-import-001' }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(await eventsOf(p.id)).toHaveLength(1);

    // جرد مخزون 58: عدّ من 0 إلى 4 بعد تصفير.
    await adjust(p.variants[0].id, 0, 'b61-count-zero')
      .then((r) => expect(r.status).toBe(200));
    const session = (await http().post('/seller/inventory/stock-counts')
      .set(as('seller'))
      .send({ scope: 'products', productIds: [p.id] }).expect(201)).body.data;
    const counted = (await http()
      .patch(`/seller/inventory/stock-counts/${session.id}/counts`)
      .set(as('seller')).send({
        lines: [{ lineId: session.lines[0].id, countedQuantity: 4 }],
        expectedVersion: session.version,
      }).expect(200)).body.data;
    expect(counted.status).toBe('ready');
    await http().post(`/seller/inventory/stock-counts/${session.id}/apply`)
      .set(as('seller')).send({ idempotencyKey: 'b61-count-apply' })
      .expect(200);
    expect(await stockOf(p.variants[0].id)).toBe(4);
    expect(await eventsOf(p.id)).toHaveLength(2);
  });

  it('product save restock alerts; unpublished, suspended seller and inactive variant do not', async () => {
    const p = await createProduct('seller', [2]);
    await saveLine(p, 0, 'customer');
    await adjust(p.variants[0].id, 0, 'b61-save-zero')
      .then((r) => expect(r.status).toBe(200));
    await http().patch(`/seller/products/${p.id}`).set(as('seller')).send({
      variants: [{
        id: p.variants[0].id, sku: p.variants[0].sku,
        nameAr: 'عبوة 1', nameEn: 'Pack 1', priceDeltaYer: 0,
        stock: 5, attributes: {},
      }],
    }).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);

    // غير منشور: إخفاء ثم زيادة إدارة.
    const hidden = await createProduct('seller', [2]);
    await saveLine(hidden, 0, 'customer');
    await adjust(hidden.variants[0].id, 0, 'b61-hide-zero')
      .then((r) => expect(r.status).toBe(200));
    await http().post('/seller/products/bulk').set(as('seller'))
      .send({ action: 'hide', productIds: [hidden.id] }).expect(200);
    await adjust(hidden.variants[0].id, 4, 'b61-hide-back', 'admin')
      .then((r) => expect(r.status).toBe(200));
    expect(await eventsOf(hidden.id)).toHaveLength(0);

    // بائع موقوف: زيادة إدارة بلا تنبيه.
    const suspended = await createProduct('seller2', [2]);
    await saveLine(suspended, 0, 'customer');
    await adjust(suspended.variants[0].id, 0, 'b61-susp-zero', 'seller2')
      .then((r) => expect(r.status).toBe(200));
    await prisma.seller.update({
      where: { id: suspended.sellerId }, data: { status: 'suspended' },
    });
    await adjust(suspended.variants[0].id, 4, 'b61-susp-back', 'admin')
      .then((r) => expect(r.status).toBe(200));
    expect(await eventsOf(suspended.id)).toHaveLength(0);

    // متغير غير نشط: زيادة مخزونه بلا تنبيه.
    const inactive = await createProduct('seller', [2, 3]);
    await saveLine(inactive, 0, 'customer');
    await adjust(inactive.variants[0].id, 0, 'b61-inact-zero')
      .then((r) => expect(r.status).toBe(200));
    await prisma.productVariant.update({
      where: { id: inactive.variants[0].id }, data: { isActive: false },
    });
    await adjust(inactive.variants[0].id, 4, 'b61-inact-back', 'admin')
      .then((r) => expect(r.status).toBe(200));
    expect(await eventsOf(inactive.id)).toHaveLength(0);
  });

  it('restockable return inspection alerts the saver once', async () => {
    const p = await createProduct('seller', [1]);
    const v = p.variants[0];
    await saveLine(p, 0, 'customer2');
    const order = (await http().post('/orders').set(as('customer')).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [{ productId: p.id, variantId: v.id, quantity: 1 }],
      paymentMethod: 'cod',
    }).expect(201)).body.data;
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
      .set('Idempotency-Key', 'b61-return-001')
      .send({
        orderId: order.id, reasonCategory: 'changed_mind',
        description: 'إرجاع للاختبار التجريبي',
        items: [{ orderItemId: full.items[0].id, quantity: 1 }],
      }).expect(201)).body.data;
    await http().post(`/seller/returns/${created.id}/approve`).set(as('seller'))
      .send({ reason: 'نقبل الإرجاع' }).expect(200);
    await http().post(`/admin/returns/${created.id}/pickup-pending`)
      .set(as('admin')).send({ reason: 'بانتظار الاستلام' }).expect(200);
    await http().post(`/admin/returns/${created.id}/received`).set(as('admin'))
      .send({ reason: 'استلمنا المرتجع فعلياً' }).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(0);
    await http().post(`/admin/returns/${created.id}/inspect`).set(as('admin'))
      .send({
        reason: 'فحص الاستلام',
        items: [{
          returnItemId: created.items[0].id, outcome: 'restockable',
          receivedQuantity: 1, note: 'سليم قابل للبيع',
        }],
      }).expect(200);
    expect(await stockOf(v.id)).toBe(1);
    const events = await eventsOf(p.id);
    expect(events).toHaveLength(1);
    expect(events[0].recipientUserId).toBe('user-demo-customer-2');
  });

  it('concurrent restocks produce exactly one alert per saver', async () => {
    const p = await createProduct('seller', [2]);
    await saveLine(p, 0, 'customer');
    await saveLine(p, 0, 'customer2');
    await adjust(p.variants[0].id, 0, 'b61-race-zero')
      .then((r) => expect(r.status).toBe(200));
    const [a, b] = await Promise.all([
      adjust(p.variants[0].id, 2, 'b61-race-a'),
      adjust(p.variants[0].id, 2, 'b61-race-b'),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const events = await eventsOf(p.id);
    expect(events).toHaveLength(2);
    expect(new Set(events.map((e) => e.recipientUserId)).size).toBe(2);
    await processOutbox();
    expect(await notesOf()).toHaveLength(2);
  });

  it('mid-transaction failure rolls back stock and alert together; retry succeeds once', async () => {
    const p = await createProduct('seller', [2]);
    await saveLine(p, 0, 'customer');
    await adjust(p.variants[0].id, 0, 'b61-fail-zero')
      .then((r) => expect(r.status).toBe(200));
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b61_fail_outbox() RETURNS trigger AS $$
      BEGIN
        IF NEW.event_type = 'saved_list_back_in_stock' THEN
          RAISE EXCEPTION 'b61 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b61_fail_outbox_trg BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION b61_fail_outbox()`);
    try {
      const res = await adjust(p.variants[0].id, 4, 'b61-fail-001');
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(await stockOf(p.variants[0].id)).toBe(0);
      expect(await prisma.stockMovement.count({
        where: { variantId: p.variants[0].id, referenceId: 'b61-fail-001' },
      })).toBe(0);
      expect(await eventsOf(p.id)).toHaveLength(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b61_fail_outbox_trg ON outbox_events');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b61_fail_outbox()');
    }
    await adjust(p.variants[0].id, 4, 'b61-fail-001')
      .then((r) => expect(r.status).toBe(200));
    expect(await stockOf(p.variants[0].id)).toBe(4);
    expect(await eventsOf(p.id)).toHaveLength(1);
  });

  it('respects muted inventory category and quiet hours', async () => {
    const p = await createProduct('seller', [2]);
    await saveLine(p, 0, 'customer');
    await saveLine(p, 0, 'customer2');
    await http().put('/notifications/preferences').set(as('customer'))
      .send({ mutedCategories: ['inventory'] }).expect(200);
    const adenMinute = (new Date().getUTCHours() * 60
      + new Date().getUTCMinutes() + 180) % 1440;
    await http().put('/notifications/preferences').set(as('customer2'))
      .send({
        quietEnabled: true,
        quietStartMinute: (adenMinute + 1430) % 1440,
        quietEndMinute: (adenMinute + 60) % 1440,
      }).expect(200);
    await adjust(p.variants[0].id, 0, 'b61-pref-zero')
      .then((r) => expect(r.status).toBe(200));
    await adjust(p.variants[0].id, 3, 'b61-pref-back')
      .then((r) => expect(r.status).toBe(200));
    await processOutbox();
    const notes = await notesOf();
    expect(notes).toHaveLength(2);
    const byUser = new Map(notes.map((n) => [n.userId, n.deliveryState]));
    expect(byUser.get('user-demo-customer')).toBe('suppressed');
    expect(byUser.get('user-demo-customer-2')).toBe('quiet_held');
    expect(notes.every((n) => n.category === 'inventory')).toBe(true);
  });
});
