import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 67: بحث محفوظ بتنبيه منتج مطابق عند أول نشر فعلي
 * ضد PostgreSQL معزول — إدارة/عزل/حدود/تدقيق، مطابقة نص
 * مطبّع ومرادف وتصنيف/محافظة/مديرية/سعر/تقييم/توفر مرآة
 * الكتالوج، لا أثر رجعي ولا مسودة/موقوف/غير مطابق/موقوف
 * البحث، لا تكرار إعادة نشر/استيراد/معالجة/تزامن، تفضيلات
 * إشعارات، وحقن فشل منتصف معاملة النشر وrollback كامل.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
const CSV_HEADER =
  'product_sku,product_name_ar,product_name_en,category_id,description_ar,price_yer,status,low_stock_threshold,tags,variant_sku,variant_name_ar,variant_name_en,price_delta_yer,stock,variant_low_stock_threshold,is_active,attributes';

describe('Saved searches with first-publish match alerts (batch 67)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(options: {
    status?: 'draft' | 'published';
    nameAr?: string;
    categoryId?: string;
    priceYer?: number;
    stock?: number;
  } = {}) {
    seq++;
    const sku = `B67-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller')).send({
      sku,
      categoryId: options.categoryId ?? 'cat-coffee-honey',
      nameAr: options.nameAr ?? `قهوة يمنية فاخرة ${seq}`,
      nameEn: `Yemeni Coffee ${seq}`,
      descriptionAr: 'وصف تجريبي موسوم',
      priceYer: options.priceYer ?? 8000,
      status: options.status ?? 'draft',
      lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة', nameEn: 'Pack',
        priceDeltaYer: 0, stock: options.stock ?? 5, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }
  const saveSearch = (body: Record<string, unknown>, role = 'customer') =>
    http().post('/customer/saved-searches').set(as(role)).send(body);
  const publish = (id: string) =>
    http().post(`/seller/products/${id}/publish`).set(as('seller'));
  const eventsOf = (productId: string) => prisma.outboxEvent.findMany({
    where: { aggregateId: productId, eventType: 'saved_search_match' },
    orderBy: { seq: 'asc' },
  });
  async function processOutbox() {
    const repo = new PrismaDeliveryRepository(app.get(PrismaService));
    await repo.processOutbox({
      limit: 100, workerId: 'b67', nowMs: Date.now(),
    });
  }

  it('CRUD with owner isolation, roles, strict validation, audit', async () => {
    expect(await prisma.customerSavedSearch.count()).toBe(0);
    const created = await saveSearch({
      name: 'قهوة صنعاء', query: 'قهوه',
      categoryId: 'cat-coffee-honey',
      governorateCode: 'sanaa-city', districtCode: 'al-thawrah',
      minPriceYer: 1000, maxPriceYer: 10000, inStockOnly: true,
    }).expect(201);
    expect(created.body.data).toMatchObject({
      name: 'قهوة صنعاء', query: 'قهوه',
      categoryId: 'cat-coffee-honey',
      governorateCode: 'sanaa-city', districtCode: 'al-thawrah',
      isActive: true, alertCount: 0,
    });
    const id = created.body.data.id as string;

    const list = await http().get('/customer/saved-searches')
      .set(as('customer')).expect(200);
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.max).toBe(20);
    const otherList = await http().get('/customer/saved-searches')
      .set(as('customer2')).expect(200);
    expect(otherList.body.data.items).toHaveLength(0);

    // عزل مالك وأدوار وبلا جلسة.
    await http().patch(`/customer/saved-searches/${id}`)
      .set(as('customer2')).send({ name: 'سرقة' }).expect(404);
    await http().delete(`/customer/saved-searches/${id}`)
      .set(as('customer2')).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await http().get('/customer/saved-searches')
        .set(as(role)).expect(403);
    }
    await http().get('/customer/saved-searches').expect(401);

    // تحقق صارم.
    await saveSearch({ name: 'x', unknown: 1 }).expect(400);
    await saveSearch({ name: '<b>قهوة</b>' }).expect(400);
    await saveSearch({ name: 'اتصل 770000001' }).expect(400);
    await saveSearch({ name: 'سعر', minPriceYer: 9000, maxPriceYer: 100 })
      .expect(400);
    await saveSearch({ name: 'تقييم', minRating: 6 }).expect(400);
    await saveSearch({ name: 'مديرية', districtCode: 'al-thawrah' })
      .expect(400);
    await saveSearch({
      name: 'مديرية غلط', governorateCode: 'aden',
      districtCode: 'al-thawrah',
    }).expect(404);
    await saveSearch({ name: 'تصنيف', categoryId: 'cat-missing' })
      .expect(404);
    await saveSearch({ name: 'نص طويل', query: 'ق'.repeat(101) })
      .expect(400);

    // إيقاف/تفعيل وتعديل وعدم تكرار آمن بلا تدقيق ثانٍ.
    const paused = await http().patch(`/customer/saved-searches/${id}`)
      .set(as('customer')).send({ isActive: false }).expect(200);
    expect(paused.body.data).toMatchObject({
      isActive: false, alreadyApplied: false,
    });
    const pausedAgain = await http()
      .patch(`/customer/saved-searches/${id}`)
      .set(as('customer')).send({ isActive: false }).expect(200);
    expect(pausedAgain.body.data.alreadyApplied).toBe(true);
    await http().patch(`/customer/saved-searches/${id}`)
      .set(as('customer')).send({ isActive: true }).expect(200);
    const renamed = await http().patch(`/customer/saved-searches/${id}`)
      .set(as('customer'))
      .send({ name: 'قهوة العاصمة', maxPriceYer: null }).expect(200);
    expect(renamed.body.data).toMatchObject({
      name: 'قهوة العاصمة', maxPriceYer: null,
    });
    const actions = (await prisma.customerSavedSearchAuditLog.findMany({
      orderBy: { seq: 'asc' },
    })).map((r) => r.action);
    expect(actions).toEqual([
      'saved_search_created', 'saved_search_deactivated',
      'saved_search_activated', 'saved_search_updated',
    ]);
    const audit = await http()
      .get('/admin/audit?source=saved_search&pageSize=100')
      .set(as('admin')).expect(200);
    expect(audit.body.data).toHaveLength(4);
    expect(JSON.stringify(audit.body.data)).not.toContain('قهوه');

    await http().delete(`/customer/saved-searches/${id}`)
      .set(as('customer')).expect(200);
    await http().delete(`/customer/saved-searches/${id}`)
      .set(as('customer')).expect(404);
    expect(await prisma.customerSavedSearch.count()).toBe(0);
  });

  it('limit of 20 saved searches per customer is enforced', async () => {
    for (let i = 0; i < 20; i++) {
      await saveSearch({ name: `بحث ${i}` }).expect(201);
    }
    const full = await saveSearch({ name: 'بحث زائد' }).expect(409);
    expect(full.body.code).toBe('SAVED_SEARCHES_FULL');
    // عميل آخر لا يتأثر بحد غيره.
    await saveSearch({ name: 'بحث آخر' }, 'customer2').expect(201);
  });

  it('matches normalized text, synonym and all filters at first publish', async () => {
    const match = (await saveSearch({
      name: 'قهوة مطابقة', query: 'قهوه',
      categoryId: 'cat-coffee-honey',
      governorateCode: 'sanaa-city', districtCode: 'al-thawrah',
      minPriceYer: 1000, maxPriceYer: 10000, inStockOnly: true,
    }).expect(201)).body.data;
    const synonym = (await saveSearch({
      name: 'بن مرادف', query: 'بن',
    }).expect(201)).body.data;
    await saveSearch({ name: 'سعر غالٍ', query: 'قهوة', maxPriceYer: 100 })
      .expect(201);
    await saveSearch({
      name: 'مديرية أخرى', query: 'قهوة',
      governorateCode: 'sanaa-city', districtCode: 'maeen',
    }).expect(201);
    await saveSearch({ name: 'تقييم عالٍ', query: 'قهوة', minRating: 4 })
      .expect(201);
    await saveSearch({
      name: 'موقوف', query: 'قهوة', isActive: false,
    }).expect(201);
    await saveSearch({ name: 'نص آخر', query: 'شوكولاتة' }).expect(201);
    const otherCustomer = (await saveSearch(
      { name: 'قهوة عميل آخر', query: 'قهوة' }, 'customer2',
    ).expect(201)).body.data;

    const draft = await createProduct({ status: 'draft' });
    expect(await eventsOf(draft.id)).toHaveLength(0);
    await publish(draft.id).expect(200);
    const events = await eventsOf(draft.id);
    expect(events).toHaveLength(3);
    expect(new Set(events.map((e) => e.recipientUserId)).size).toBe(2);
    const searchIds = events.map(
      (e) => (e.payload as { dedupeKey: string }).dedupeKey);
    expect(searchIds.some((k) => k.includes(match.id))).toBe(true);
    expect(searchIds.some((k) => k.includes(synonym.id))).toBe(true);
    expect(searchIds.some((k) => k.includes(otherCustomer.id))).toBe(true);
    expect(await prisma.customerSavedSearchMatch.count({
      where: { productId: draft.id },
    })).toBe(3);
    const payload = events[0].payload as Record<string, unknown>;
    expect(payload.channel).toBe('in_app');
    expect(payload.fcmStatus).toBe('not_configured');
    expect(String(payload.linkPath)).toMatch(/^\/products\//);
    expect(JSON.stringify(payload)).not.toContain('770000001');

    await processOutbox();
    await processOutbox();
    const notes = await prisma.notification.findMany({
      where: { type: 'saved_search_match' },
    });
    expect(notes).toHaveLength(3);
    expect(notes.every((n) => n.category === 'inventory')).toBe(true);
    const list = await http().get('/customer/saved-searches')
      .set(as('customer')).expect(200);
    const matchedRow = list.body.data.items
      .find((i: { id: string }) => i.id === match.id);
    expect(matchedRow.alertCount).toBe(1);
    expect(matchedRow.lastAlertedAt).toBeTruthy();

    // إعادة نشر بعد إخفاء وتعديل منشور: لا تنبيه ثانٍ أبداً.
    await http().post(`/seller/products/${draft.id}/unpublish`)
      .set(as('seller')).expect(200);
    await publish(draft.id).expect(200);
    expect(await eventsOf(draft.id)).toHaveLength(3);
  });

  it('no retroactive alert; create-published matches; out-of-stock filter', async () => {
    const existing = await createProduct({ status: 'published' });
    await saveSearch({ name: 'قهوة لاحقة', query: 'قهوة' }).expect(201);
    expect(await eventsOf(existing.id)).toHaveLength(0);

    const fresh = await createProduct({ status: 'published' });
    expect(await eventsOf(fresh.id)).toHaveLength(1);

    await saveSearch({
      name: 'متوفر فقط', query: 'عسل', inStockOnly: true,
    }).expect(201);
    // كل مسارات النشر القائمة تشترط متغيراً نشطاً بمخزون،
    // فمنتج نافد لا يصل أول نشر أصلاً ولا تنبيه له؛ وبحث
    // المتوفر يطابق العسل المتوفر عند نشره.
    const outDraft = await createProduct({
      status: 'draft', nameAr: 'عسل سدر نافد', stock: 0,
    });
    await publish(outDraft.id).expect(400);
    expect(await eventsOf(outDraft.id)).toHaveLength(0);
    const inStockHoney = await createProduct({
      status: 'published', nameAr: 'عسل سدر متوفر', stock: 3,
    });
    expect(await eventsOf(inStockHoney.id)).toHaveLength(1);
  });

  it('CSV import published matches once; draft and replay do not', async () => {
    await saveSearch({ name: 'قهوة استيراد', query: 'قهوة' }).expect(201);
    const row = (sku: string, status: string) => [
      sku, `قهوة مستوردة ${sku}`, `Imported Coffee ${sku}`,
      'cat-coffee-honey', 'وصف تجريبي', '6000', status, '1', '',
      `${sku}-V1`, 'عبوة', 'Pack', '0', '4', '', 'true', '',
    ].join(',');
    const csv = [CSV_HEADER, row('B67-IMP-PUB', 'published'),
      row('B67-IMP-DRAFT', 'draft')].join('\n');
    const importCsv = (key: string) => http()
      .post('/seller/catalog/import').set(as('seller'))
      .send({ csv, idempotencyKey: key });
    await importCsv('b67-import-key-1').expect(200);
    const imported = await prisma.product.findFirstOrThrow({
      where: { sku: 'B67-IMP-PUB' },
    });
    const importedDraft = await prisma.product.findFirstOrThrow({
      where: { sku: 'B67-IMP-DRAFT' },
    });
    expect(await eventsOf(imported.id)).toHaveLength(1);
    expect(await eventsOf(importedDraft.id)).toHaveLength(0);
    await importCsv('b67-import-key-1').expect(200);
    expect(await eventsOf(imported.id)).toHaveLength(1);
    // نشر مسودة الاستيراد لاحقاً أول نشر لها فينبّه مرة.
    await publish(importedDraft.id).expect(200);
    expect(await eventsOf(importedDraft.id)).toHaveLength(1);
  });

  it('concurrent publishes and search toggles never duplicate', async () => {
    await saveSearch({ name: 'قهوة تزامن', query: 'قهوة' }).expect(201);
    const draft = await createProduct({ status: 'draft' });
    const results = await Promise.all([
      publish(draft.id), publish(draft.id), publish(draft.id),
    ]);
    expect(results.some((r) => r.status === 200)).toBe(true);
    expect(await eventsOf(draft.id)).toHaveLength(1);
    expect(await prisma.customerSavedSearchMatch.count({
      where: { productId: draft.id },
    })).toBe(1);

    // سباق إيقاف بحث مع نشر: صفر أو واحد بحسب التسلسل، أبداً اثنان.
    const search2 = (await saveSearch(
      { name: 'عسل سباق', query: 'عسل' }).expect(201)).body.data;
    const draft2 = await createProduct({
      status: 'draft', nameAr: 'عسل سباق التزامن',
    });
    await Promise.all([
      http().patch(`/customer/saved-searches/${search2.id}`)
        .set(as('customer')).send({ isActive: false }),
      publish(draft2.id),
    ]);
    expect((await eventsOf(draft2.id)).length).toBeLessThanOrEqual(1);
  });

  it('muted inventory category suppresses delivery, not the claim', async () => {
    await http().put('/notifications/preferences').set(as('customer'))
      .send({ mutedCategories: ['inventory'] }).expect(200);
    await saveSearch({ name: 'قهوة مكتومة', query: 'قهوة' }).expect(201);
    const product = await createProduct({ status: 'published' });
    expect(await eventsOf(product.id)).toHaveLength(1);
    await processOutbox();
    const notes = await prisma.notification.findMany({
      where: { type: 'saved_search_match' },
    });
    expect(notes).toHaveLength(1);
    expect(notes[0].deliveryState).toBe('suppressed');
  });

  it('mid-publish failure rolls back product, claim, match and event', async () => {
    await saveSearch({ name: 'قهوة فشل', query: 'قهوة' }).expect(201);
    const draft = await createProduct({ status: 'draft' });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b67_fail_outbox() RETURNS trigger AS $$
      BEGIN
        IF NEW.event_type = 'saved_search_match' THEN
          RAISE EXCEPTION 'b67 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b67_fail_outbox_trg BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION b67_fail_outbox()`);
    try {
      const res = await publish(draft.id);
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b67_fail_outbox_trg ON outbox_events');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b67_fail_outbox()');
    }
    const row = await prisma.product.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(row.status).toBe('draft');
    expect(row.newProductAlertClaimedAt).toBeNull();
    expect(await eventsOf(draft.id)).toHaveLength(0);
    expect(await prisma.customerSavedSearchMatch.count({
      where: { productId: draft.id },
    })).toBe(0);
    await publish(draft.id).expect(200);
    expect(await eventsOf(draft.id)).toHaveLength(1);
  });
});
