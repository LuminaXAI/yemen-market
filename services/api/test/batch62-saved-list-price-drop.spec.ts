import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 62: تنبيه انخفاض سعر أسطر القوائم المحفوظة ضد
 * PostgreSQL حقيقي معزول — انخفاض دون لقطة الحفظ، قوائم
 * متعددة بلقطات مختلفة إشعار واحد بأعلى لقطة مرشحة، انخفاض
 * ثانٍ أدنى، ارتفاع يعيد التسليح، ثبات/ارتفاع/غير منشور،
 * مسارات سعر ممثلة (حفظ منتج/فرق متغير/استيراد CSV)، تزامن
 * وإعادة معالجة، حقن فشل وrollback، كتم/هدوء، عزل، لا أثر
 * رجعي لحالة قبل الدفعة ونسخ يرث المطالبة. لا SMS/FCM مدّعى.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};
const CSV_HEADER =
  'product_sku,product_name_ar,product_name_en,category_id,description_ar,price_yer,status,low_stock_threshold,tags,variant_sku,variant_name_ar,variant_name_en,price_delta_yer,stock,variant_low_stock_threshold,is_active,attributes';
const TYPE = 'saved_list_price_drop';

describe('Saved-list price-drop alerts (batch 62)', () => {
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
    options: { priceYer?: number; stocks?: number[]; deltas?: number[] } = {},
  ) {
    seq++;
    const sku = `B62-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const stocks = options.stocks ?? [10];
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج سعر ${seq}`,
      nameEn: `Price Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: options.priceYer ?? 10000, status: 'published',
      lowStockThreshold: 1,
      variants: stocks.map((stock, i) => ({
        sku: `${sku}-V${i + 1}`, nameAr: `عبوة ${i + 1}`,
        nameEn: `Pack ${i + 1}`,
        priceDeltaYer: options.deltas?.[i] ?? 0, stock, attributes: {},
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

  const setPrice = (productId: string, priceYer: number, role = 'seller') =>
    http().patch(`/seller/products/${productId}`).set(as(role))
      .send({ priceYer });
  const eventsOf = (productId: string) => prisma.outboxEvent.findMany({
    where: { aggregateId: productId, eventType: TYPE },
    orderBy: { seq: 'asc' },
  });
  const notesOf = () => prisma.notification.findMany({
    where: { type: TYPE }, orderBy: { createdAt: 'asc' },
  });
  async function processOutbox() {
    const repo = new PrismaDeliveryRepository(app.get(PrismaService));
    await repo.processOutbox({ limit: 100, workerId: 'b62', nowMs: Date.now() });
  }
  const stateOf = async (productId: string) =>
    prisma.customerSavedListItem.findMany({
      where: { productId },
      select: {
        customerId: true, unitPriceAtAddYer: true,
        priceDropLastAlertedYer: true,
      },
      orderBy: { seq: 'asc' },
    });

  it('drop below snapshot alerts once with new price and snapshot; isolation and reprocess', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
    await saveLine(p, 0, 'customer');
    await setPrice(p.id, 10000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(0);
    await setPrice(p.id, 9000).expect(200);
    const events = await eventsOf(p.id);
    expect(events).toHaveLength(1);
    expect(events[0].recipientUserId).toBe('user-demo-customer');
    await processOutbox();
    const notes = await notesOf();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      userId: 'user-demo-customer', category: 'inventory',
      channel: 'in_app', fcmStatus: 'not_configured',
      deliveryState: 'delivered',
    });
    expect(notes[0].titleAr).toContain('9000');
    expect(notes[0].bodyAr).toContain('10000');
    expect(notes[0].titleEn).toContain('9000');
    expect(notes[0].bodyEn).toContain('10000');
    expect(notes[0].linkPath).toBe(`/products/${p.slug}`);
    expect(JSON.stringify(notes[0])).not.toContain('770000001');
    expect(await stateOf(p.id)).toEqual([{
      customerId: 'user-demo-customer', unitPriceAtAddYer: 10000,
      priceDropLastAlertedYer: 9000,
    }]);
    // ثبات السعر وإعادة معالجة Outbox بلا ثانٍ.
    await setPrice(p.id, 9000).expect(200);
    await processOutbox();
    await processOutbox();
    expect(await eventsOf(p.id)).toHaveLength(1);
    expect(await notesOf()).toHaveLength(1);
  });

  it('many lists with different snapshots: one alert at highest candidate snapshot', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
    await saveLine(p, 0, 'customer', 'أولى');
    await setPrice(p.id, 12000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(0);
    await saveLine(p, 0, 'customer', 'ثانية');
    // 11000 دون لقطة الثانية وحدها: إشعار واحد بلقطة 12000.
    await setPrice(p.id, 11000).expect(200);
    let events = await eventsOf(p.id);
    expect(events).toHaveLength(1);
    await processOutbox();
    let notes = await notesOf();
    expect(notes[0].bodyAr).toContain('12000');
    expect(notes[0].titleAr).toContain('11000');
    // 9000 دون اللقطتين: إشعار واحد لا اثنان.
    await setPrice(p.id, 9000).expect(200);
    events = await eventsOf(p.id);
    expect(events).toHaveLength(2);
    await processOutbox();
    notes = await notesOf();
    expect(notes).toHaveLength(2);
    expect(notes[1].bodyAr).toContain('12000');
    expect(await stateOf(p.id)).toEqual([
      {
        customerId: 'user-demo-customer', unitPriceAtAddYer: 10000,
        priceDropLastAlertedYer: 9000,
      },
      {
        customerId: 'user-demo-customer', unitPriceAtAddYer: 12000,
        priceDropLastAlertedYer: 9000,
      },
    ]);
  });

  it('second lower drop alerts, partial rise does not rearm, rise to snapshot rearms', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
    await saveLine(p, 0, 'customer');
    await setPrice(p.id, 9000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);
    await setPrice(p.id, 8500).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(2);
    // ارتفاع جزئي دون اللقطة ثم انخفاض فوق آخر مُنبّه: لا إشعار.
    await setPrice(p.id, 9200).expect(200);
    await setPrice(p.id, 9000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(2);
    // ارتفاع إلى اللقطة يعيد التسليح، وانخفاض جديد يرسل.
    await setPrice(p.id, 10000).expect(200);
    expect((await stateOf(p.id))[0].priceDropLastAlertedYer).toBeNull();
    await setPrice(p.id, 9500).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(3);
    // ارتفاع فوق اللقطة أيضاً يعيد التسليح.
    await setPrice(p.id, 11000).expect(200);
    await setPrice(p.id, 10500).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(3);
    await setPrice(p.id, 9900).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(4);
  });

  it('variant delta drop alerts only the saved variant', async () => {
    const p = await createProduct('seller', {
      priceYer: 10000, stocks: [10, 10], deltas: [2000, 0],
    });
    await saveLine(p, 0, 'customer');
    await saveLine(p, 1, 'customer2');
    const variants = p.variants.map((v: any, i: number) => ({
      id: v.id, sku: v.sku, nameAr: `عبوة ${i + 1}`,
      nameEn: `Pack ${i + 1}`,
      priceDeltaYer: i === 0 ? 500 : 0, stock: 10, attributes: {},
    }));
    await http().patch(`/seller/products/${p.id}`).set(as('seller'))
      .send({ variants }).expect(200);
    const events = await eventsOf(p.id);
    expect(events).toHaveLength(1);
    expect(events[0].recipientUserId).toBe('user-demo-customer');
    await processOutbox();
    const notes = await notesOf();
    expect(notes[0].titleAr).toContain('10500');
    expect(notes[0].bodyAr).toContain('12000');
  });

  it('CSV import price drop alerts once; replay does not duplicate', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
    await saveLine(p, 0, 'customer');
    const csv = [
      CSV_HEADER,
      `${p.sku},${p.nameAr},${p.nameEn},cat-food,وصف تجريبي موسوم,8000,published,1,,${p.variants[0].sku},عبوة 1,Pack 1,0,10,,true,`,
    ].join('\n');
    await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: 'b62-import-001' }).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);
    const replay = await http().post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: 'b62-import-001' }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(await eventsOf(p.id)).toHaveLength(1);
  });

  it('unpublished drop is claimed silently; publish at same price no retroactive, further drop alerts', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
    await saveLine(p, 0, 'customer');
    await http().post(`/seller/products/${p.id}/unpublish`)
      .set(as('seller')).send({}).expect(200);
    await setPrice(p.id, 9000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(0);
    expect((await stateOf(p.id))[0].priceDropLastAlertedYer).toBe(9000);
    await http().post(`/seller/products/${p.id}/publish`)
      .set(as('seller')).send({}).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(0);
    await setPrice(p.id, 8500).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);

    // إيقاف إدارة لا يغير سعراً ولا ينبّه؛ ورفعه بلا انخفاض لا ينبّه.
    const q = await createProduct('seller', { priceYer: 10000 });
    await saveLine(q, 0, 'customer');
    await http().post(`/admin/products/${q.id}/suspend`).set(as('admin'))
      .send({ reasonAr: 'مراجعة إدارية تجريبية' }).expect(200);
    expect(await eventsOf(q.id)).toHaveLength(0);
    await http().post(`/admin/products/${q.id}/unsuspend`).set(as('admin'))
      .send({}).expect(200);
    expect(await eventsOf(q.id)).toHaveLength(0);
  });

  it('concurrent imports dropping price produce one alert; copy inherits claim', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
    const list = await saveLine(p, 0, 'customer', 'أصلية');
    const csv = [
      CSV_HEADER,
      `${p.sku},${p.nameAr},${p.nameEn},cat-food,وصف تجريبي موسوم,9000,published,1,,${p.variants[0].sku},عبوة 1,Pack 1,0,10,,true,`,
    ].join('\n');
    const [a, b] = await Promise.all([
      http().post('/seller/catalog/import').set(as('seller'))
        .send({ csv, idempotencyKey: 'b62-race-a' }),
      http().post('/seller/catalog/import').set(as('seller'))
        .send({ csv, idempotencyKey: 'b62-race-b' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await eventsOf(p.id)).toHaveLength(1);
    // نسخ السطر بعد التنبيه يرث المطالبة: ثبات/عودة للسعر
    // المُنبّه لا ترسل ثانياً، وانخفاض أدنى إشعار واحد.
    const target = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'منسوخة' }).expect(201)).body.data;
    await http()
      .post(`/customer/saved-lists/${list.id}/items/${p.id}/${p.variants[0].id}/move`)
      .set(as('customer'))
      .send({ targetListId: target.id, mode: 'copy', quantity: 1 })
      .expect(200);
    await setPrice(p.id, 9500).expect(200);
    await setPrice(p.id, 9000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);
    await setPrice(p.id, 8800).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(2);
    await processOutbox();
    expect(await notesOf()).toHaveLength(2);
  });

  it('mid-transaction failure rolls back price, claim and alert; retry succeeds once', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
    await saveLine(p, 0, 'customer');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b62_fail_outbox() RETURNS trigger AS $$
      BEGIN
        IF NEW.event_type = 'saved_list_price_drop' THEN
          RAISE EXCEPTION 'b62 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b62_fail_outbox_trg BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION b62_fail_outbox()`);
    try {
      const res = await setPrice(p.id, 9000);
      expect(res.status).toBeGreaterThanOrEqual(500);
      const row = await prisma.product.findUniqueOrThrow({
        where: { id: p.id }, select: { priceYer: true },
      });
      expect(row.priceYer).toBe(10000);
      expect((await stateOf(p.id))[0].priceDropLastAlertedYer).toBeNull();
      expect(await eventsOf(p.id)).toHaveLength(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b62_fail_outbox_trg ON outbox_events');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b62_fail_outbox()');
    }
    await setPrice(p.id, 9000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);
  });

  it('respects muted inventory category and quiet hours', async () => {
    const p = await createProduct('seller', { priceYer: 10000 });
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
    await setPrice(p.id, 9000).expect(200);
    await processOutbox();
    const notes = await notesOf();
    expect(notes).toHaveLength(2);
    const byUser = new Map(notes.map((n) => [n.userId, n.deliveryState]));
    expect(byUser.get('user-demo-customer')).toBe('suppressed');
    expect(byUser.get('user-demo-customer-2')).toBe('quiet_held');
  });

  it('pre-batch already-low state is not retroactive; migration backfills silently', async () => {
    // ترحيلة 53 تعبئ المطالبة بسعر التعبئة للأسطر المنخفضة أصلاً.
    const sql = readFileSync(join(
      process.cwd(),
      'prisma/migrations/20261222070000_batch62_saved_list_price_drop/migration.sql',
    ), 'utf8');
    expect(sql).toContain('price_drop_last_alerted_yer');
    expect(sql).toContain('< item."unit_price_at_add_yer"');
    // محاكاة حالة ما بعد التعبئة: سعر منخفض قبل الدفعة ومطالبة
    // بسعره الحالي، فحفظ بالسعر نفسه لا ينبّه وانخفاض جديد ينبّه.
    const p = await createProduct('seller', { priceYer: 10000 });
    await saveLine(p, 0, 'customer');
    await prisma.product.update({
      where: { id: p.id }, data: { priceYer: 9000 },
    });
    await prisma.customerSavedListItem.updateMany({
      where: { productId: p.id },
      data: { priceDropLastAlertedYer: 9000 },
    });
    await setPrice(p.id, 9000).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(0);
    await setPrice(p.id, 8900).expect(200);
    expect(await eventsOf(p.id)).toHaveLength(1);
  });
});
