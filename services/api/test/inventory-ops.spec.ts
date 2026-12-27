import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 21: عمليات بائع ومخزون متقدمة ضد PostgreSQL حقيقي معزول.
 * تنبيهات انتقالية، تعديل مدقّق، تزامن آخر قطعة، نسخ/أرشفة/جماعي،
 * استيراد/تصدير CSV، صلاحيات إدارة فرعية، وحقن فشل منتصف معاملة.
 */

const PHONES = {
  customer: '770000001', seller: '770000003', admin: '770000004',
  driver: '770000005', seller2: '770000006',
};

describe('Seller inventory operations (batch 21)', () => {
  let app: NestExpressApplication;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
  let customerToken: string;
  let prisma: PrismaClient;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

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
    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.useBodyParser('json', { limit: '1mb' });
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    sellerToken = await login(PHONES.seller);
    seller2Token = await login(PHONES.seller2);
    adminToken = await login(PHONES.admin);
    customerToken = await login(PHONES.customer);
  });

  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(overrides: Record<string, unknown> = {}) {
    seq++;
    const sku = `INV-${seq}-MAIN`;
    const res = await http().post('/seller/products').set(bearer(sellerToken))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مخزون ${seq}`,
        nameEn: `Inventory Product ${seq}`, descriptionAr: 'وصف تجريبي',
        priceYer: 5000, status: 'published', lowStockThreshold: 5,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 10, attributes: {},
        }],
        tags: ['مخزون'], images: [],
        ...overrides,
      }).expect(201);
    return res.body.data;
  }

  function orderBody(productId: string, variantId: string, quantity = 1) {
    return {
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [{ productId, variantId, quantity }],
      paymentMethod: 'cod',
    };
  }

  async function notificationsOf(token: string, type: string) {
    const res = await http().get('/notifications').set(bearer(token)).expect(200);
    return (res.body.data as Array<{ type: string }>).filter((n) => n.type === type);
  }

  it('variant threshold drives low/out/back alerts once per transition for seller and admin', async () => {
    const p = await createProduct({
      variants: [{
        sku: 'INV-TH-V1', nameAr: 'عبوة', nameEn: 'Pack', priceDeltaYer: 0,
        stock: 10, lowStockThreshold: 3, attributes: {},
      }],
    });
    const variantId = p.variants[0].id;
    const adjust = (setTo: number, key: string) => http()
      .post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(sellerToken))
      .send({ setTo, reasonAr: 'جرد يدوي موثق', idempotencyKey: key });

    await adjust(3, 'adj-low-0001').expect(200);
    expect(await notificationsOf(sellerToken, 'stock_low')).toHaveLength(1);
    expect(await notificationsOf(adminToken, 'stock_low')).toHaveLength(1);
    // بقاء داخل المستوى نفسه لا يكرر التنبيه.
    await adjust(2, 'adj-low-0002').expect(200);
    expect(await notificationsOf(sellerToken, 'stock_low')).toHaveLength(1);
    await adjust(0, 'adj-out-0001').expect(200);
    expect(await notificationsOf(sellerToken, 'stock_out')).toHaveLength(1);
    expect(await notificationsOf(adminToken, 'stock_out')).toHaveLength(1);
    await adjust(9, 'adj-back-001').expect(200);
    expect(await notificationsOf(sellerToken, 'stock_back')).toHaveLength(1);

    const alerts = await http().get('/seller/inventory/alerts')
      .set(bearer(sellerToken)).expect(200);
    expect(alerts.body.data.find((a: { variantId: string }) => a.variantId === variantId))
      .toBeUndefined();
    const movements = await http()
      .get(`/seller/inventory/movements?variantId=${variantId}&type=manual_adjust`)
      .set(bearer(sellerToken)).expect(200);
    expect(movements.body.data).toHaveLength(4);
    const first = movements.body.data.find(
      (m: { referenceId: string }) => m.referenceId === 'adj-low-0001');
    expect(first).toMatchObject({
      quantityDelta: -7, stockBefore: 10, stockAfter: 3,
      referenceType: 'manual_adjust', reasonAr: 'جرد يدوي موثق',
      actorRole: 'seller',
    });
    expect(first.actorUserId).toBeTruthy();
  });

  it('manual adjust prevents negative, replays idempotently, conflicts on different quantity, isolates sellers', async () => {
    const p = await createProduct();
    const variantId = p.variants[0].id;
    const neg = await http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(sellerToken))
      .send({ delta: -11, reasonAr: 'محاولة إنقاص زائد', idempotencyKey: 'adj-neg-0001' })
      .expect(409);
    expect(neg.body.code).toBe('INSUFFICIENT_STOCK');
    const ok = await http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(sellerToken))
      .send({ delta: -4, reasonAr: 'تلف موثق', idempotencyKey: 'adj-ok-00001' })
      .expect(200);
    expect(ok.body.data).toMatchObject({ stockBefore: 10, stockAfter: 6, alreadyApplied: false });
    const replay = await http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(sellerToken))
      .send({ delta: -4, reasonAr: 'تلف موثق', idempotencyKey: 'adj-ok-00001' })
      .expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    await http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(sellerToken))
      .send({ delta: -1, reasonAr: 'كمية مختلفة', idempotencyKey: 'adj-ok-00001' })
      .expect(409);
    // بائع آخر 404 وعميل 403 وبلا سبب 400.
    await http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(seller2Token))
      .send({ delta: 1, reasonAr: 'تسلل', idempotencyKey: 'adj-x-000001' })
      .expect(404);
    await http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(customerToken))
      .send({ delta: 1, reasonAr: 'عميل', idempotencyKey: 'adj-x-000002' })
      .expect(403);
    await http().post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(sellerToken)).send({ delta: 1 }).expect(400);
    const variant = await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } });
    expect(variant.stock).toBe(6);
  });

  it('concurrent manual adjust and sale of the last piece: exactly one wins, stock never negative', async () => {
    const p = await createProduct({
      variants: [{
        sku: 'INV-LAST-V1', nameAr: 'أخيرة', nameEn: 'Last', priceDeltaYer: 0,
        stock: 1, attributes: {},
      }],
    });
    const variantId = p.variants[0].id;
    const [adjustRes, orderRes] = await Promise.all([
      http().post(`/seller/inventory/variants/${variantId}/adjust`)
        .set(bearer(sellerToken))
        .send({ delta: -1, reasonAr: 'سحب آخر قطعة', idempotencyKey: 'adj-last-001' }),
      http().post('/orders').set(bearer(customerToken))
        .send(orderBody(p.id, variantId, 1)),
    ]);
    const successes = [adjustRes.status, orderRes.status]
      .filter((s) => s === 200 || s === 201);
    expect(successes).toHaveLength(1);
    const variant = await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } });
    expect(variant.stock).toBe(0);
    const movements = await prisma.stockMovement.findMany({ where: { variantId } });
    const deltaSum = movements
      .filter((m) => m.type !== 'adjust' || m.referenceType !== 'product-create')
      .reduce((sum, m) => sum + m.quantityDelta, 0);
    expect(deltaSum).toBe(-1);
  });

  it('two concurrent decrements on one piece: one wins, one explicit conflict', async () => {
    const p = await createProduct({
      variants: [{
        sku: 'INV-RACE-V1', nameAr: 'سباق', nameEn: 'Race', priceDeltaYer: 0,
        stock: 1, attributes: {},
      }],
    });
    const variantId = p.variants[0].id;
    const results = await Promise.all([1, 2].map((n) => http()
      .post(`/seller/inventory/variants/${variantId}/adjust`)
      .set(bearer(sellerToken))
      .send({ delta: -1, reasonAr: `إنقاص متزامن ${n}`, idempotencyKey: `adj-race-00${n}` })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const variant = await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } });
    expect(variant.stock).toBe(0);
  });

  it('order reserve alerts out-of-stock and cancellation release alerts back, with order reference', async () => {
    const p = await createProduct({
      lowStockThreshold: 0,
      variants: [{
        sku: 'INV-ORD-V1', nameAr: 'طلب', nameEn: 'Order', priceDeltaYer: 0,
        stock: 2, attributes: {},
      }],
    });
    const variantId = p.variants[0].id;
    const order = await http().post('/orders').set(bearer(customerToken))
      .send(orderBody(p.id, variantId, 2)).expect(201);
    expect(await notificationsOf(sellerToken, 'stock_out')).toHaveLength(1);
    await http().post(`/orders/${order.body.data.id}/cancel`)
      .set(bearer(customerToken)).expect(200);
    expect(await notificationsOf(sellerToken, 'stock_back')).toHaveLength(1);
    const movements = await prisma.stockMovement.findMany({
      where: { variantId, referenceType: 'order' }, orderBy: { seq: 'asc' },
    });
    expect(movements.map((m) => [m.type, m.quantityDelta, m.stockBefore, m.stockAfter]))
      .toEqual([['reserve', -2, 2, 0], ['release', 2, 0, 2]]);
  });

  it('threshold endpoint: raising threshold alerts, null inherits product threshold', async () => {
    const p = await createProduct({ lowStockThreshold: 2 });
    const variantId = p.variants[0].id;
    const raised = await http()
      .patch(`/seller/inventory/variants/${variantId}/threshold`)
      .set(bearer(sellerToken)).send({ lowStockThreshold: 10 }).expect(200);
    expect(raised.body.data.effectiveThreshold).toBe(10);
    expect(await notificationsOf(sellerToken, 'stock_low')).toHaveLength(1);
    const inherited = await http()
      .patch(`/seller/inventory/variants/${variantId}/threshold`)
      .set(bearer(sellerToken)).send({ lowStockThreshold: null }).expect(200);
    expect(inherited.body.data).toMatchObject({
      variantThreshold: null, productThreshold: 2, effectiveThreshold: 2,
    });
    await http().patch(`/seller/inventory/variants/${variantId}/threshold`)
      .set(bearer(seller2Token)).send({ lowStockThreshold: 1 }).expect(404);
  });

  it('duplicate creates a draft with unique SKUs, optional stock copy, seller isolation', async () => {
    const p = await createProduct();
    const copy = await http().post(`/seller/products/${p.id}/duplicate`)
      .set(bearer(sellerToken)).send({}).expect(201);
    expect(copy.body.data).toMatchObject({ status: 'draft', copyStock: false });
    expect(copy.body.data.sku).toBe(`${p.sku}-COPY`);
    const copyProduct = await http().get(`/seller/products/${copy.body.data.id}`)
      .set(bearer(sellerToken)).expect(200);
    expect(copyProduct.body.data.variants[0].stock).toBe(0);
    expect(copyProduct.body.data.variants[0].sku).toBe(`${p.variants[0].sku}-COPY`);
    // النسخة مسودة لا تظهر عاماً.
    await http().get(`/catalog/products/${copy.body.data.id}`).expect(404);
    const copy2 = await http().post(`/seller/products/${p.id}/duplicate`)
      .set(bearer(sellerToken)).send({ copyStock: true }).expect(201);
    expect(copy2.body.data.sku).toBe(`${p.sku}-COPY2`);
    const copy2Product = await http().get(`/seller/products/${copy2.body.data.id}`)
      .set(bearer(sellerToken)).expect(200);
    expect(copy2Product.body.data.variants[0].stock).toBe(10);
    const movements = await prisma.stockMovement.findMany({
      where: { productId: copy2.body.data.id },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({
      type: 'adjust', quantityDelta: 10, stockBefore: 0, stockAfter: 10,
      referenceType: 'duplicate_product',
    });
    await http().post(`/seller/products/${p.id}/duplicate`)
      .set(bearer(seller2Token)).send({}).expect(404);
  });

  it('archive hides and blocks publish, restore returns draft, list filters archived', async () => {
    const p = await createProduct();
    await http().get(`/catalog/products/${p.id}`).expect(200);
    const archived = await http().post(`/seller/products/${p.id}/archive`)
      .set(bearer(sellerToken)).send({ reasonAr: 'موسم منتهٍ' }).expect(200);
    expect(archived.body.data.status).toBe('draft');
    expect(archived.body.data.archivedAt).toBeTruthy();
    await http().get(`/catalog/products/${p.id}`).expect(404);
    const publish = await http().post(`/seller/products/${p.id}/publish`)
      .set(bearer(sellerToken)).expect(409);
    expect(publish.body.code).toBe('PRODUCT_ARCHIVED');
    const defaultList = await http().get('/seller/products')
      .set(bearer(sellerToken)).expect(200);
    expect(defaultList.body.data.some((x: { id: string }) => x.id === p.id)).toBe(false);
    expect(defaultList.body.meta.archivedCount).toBeGreaterThanOrEqual(1);
    const archivedList = await http().get('/seller/products?archived=true')
      .set(bearer(sellerToken)).expect(200);
    expect(archivedList.body.data.some((x: { id: string }) => x.id === p.id)).toBe(true);
    const restored = await http().post(`/seller/products/${p.id}/restore`)
      .set(bearer(sellerToken)).send({}).expect(200);
    expect(restored.body.data).toMatchObject({ status: 'draft', archivedAt: null });
    await http().post(`/seller/products/${p.id}/publish`)
      .set(bearer(sellerToken)).expect(200);
    await http().get(`/catalog/products/${p.id}`).expect(200);
  });

  it('bulk hide/archive/restore is idempotent and all-or-nothing on foreign product', async () => {
    const a = await createProduct();
    const b = await createProduct();
    const other = await http().get('/seller/products').set(bearer(seller2Token)).expect(200);
    const foreignId = other.body.data[0].id;
    // منتج أجنبي واحد يوقف الكل: لا إخفاء جزئي.
    await http().post('/seller/products/bulk').set(bearer(sellerToken))
      .send({
        action: 'hide', productIds: [a.id, foreignId],
        idempotencyKey: 'bulk-foreign1',
      }).expect(404);
    const aAfter = await http().get(`/seller/products/${a.id}`)
      .set(bearer(sellerToken)).expect(200);
    expect(aAfter.body.data.status).toBe('published');

    const hidden = await http().post('/seller/products/bulk')
      .set(bearer(sellerToken))
      .send({
        action: 'hide', productIds: [a.id, b.id], reasonAr: 'إخفاء موسمي',
        idempotencyKey: 'bulk-hide-001',
      }).expect(200);
    expect(hidden.body.data).toMatchObject({ doneCount: 2, skippedCount: 0 });
    const replay = await http().post('/seller/products/bulk')
      .set(bearer(sellerToken))
      .send({
        action: 'hide', productIds: [a.id, b.id], reasonAr: 'إخفاء موسمي',
        idempotencyKey: 'bulk-hide-001',
      }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    await http().post('/seller/products/bulk').set(bearer(sellerToken))
      .send({
        action: 'archive', productIds: [a.id, b.id],
        idempotencyKey: 'bulk-hide-001',
      }).expect(409);
    const archived = await http().post('/seller/products/bulk')
      .set(bearer(sellerToken))
      .send({ action: 'archive', productIds: [a.id, b.id], idempotencyKey: 'bulk-arch-001' })
      .expect(200);
    expect(archived.body.data.doneCount).toBe(2);
    const restored = await http().post('/admin/products/bulk')
      .set(bearer(adminToken))
      .send({ action: 'restore', productIds: [a.id, b.id], idempotencyKey: 'bulk-rest-001' })
      .expect(200);
    expect(restored.body.data.doneCount).toBe(2);
  });

  const CSV_HEADER =
    'product_sku,product_name_ar,product_name_en,category_id,description_ar,price_yer,status,low_stock_threshold,tags,variant_sku,variant_name_ar,variant_name_en,price_delta_yer,stock,variant_low_stock_threshold,is_active,attributes';

  it('import preview reports row errors without writing; apply is all-or-nothing', async () => {
    const badCsv = [
      CSV_HEADER,
      'IMP-BAD-1,منتج سيئ,Bad,cat-missing,وصف,1000,draft,5,,IMP-BAD-1-V1,عبوة,Pack,0,4,,true,',
      'IMP-BAD-2,=SUM(A1:A2),Formula,cat-food,وصف,1000,draft,5,,IMP-BAD-2-V1,عبوة,Pack,0,4,,true,',
      'IMP-BAD-3,منتج ثالث,Third,cat-food,وصف,1000,draft,5,,IMP-BAD-1-V1,عبوة,Pack,0,4,,true,',
    ].join('\n');
    const preview = await http().post('/seller/catalog/import/preview')
      .set(bearer(sellerToken)).send({ csv: badCsv }).expect(200);
    expect(preview.body.data.valid).toBe(false);
    const fields = preview.body.data.errors.map((e: { field: string }) => e.field);
    expect(fields).toContain('category_id');
    expect(fields).toContain('product_name_ar');
    expect(fields).toContain('variant_sku');
    const applied = await http().post('/seller/catalog/import')
      .set(bearer(sellerToken))
      .send({ csv: badCsv, idempotencyKey: 'import-bad-001' }).expect(422);
    expect(applied.body.code).toBe('IMPORT_VALIDATION_FAILED');
    expect(applied.body.errors.length).toBeGreaterThanOrEqual(3);
    expect(await prisma.product.count({
      where: { sku: { startsWith: 'IMP-BAD' } },
    })).toBe(0);
    expect(await prisma.catalogImportJob.count()).toBe(0);
  });

  it('import creates and updates with audited stock movements and idempotent replay', async () => {
    const csv1 = [
      CSV_HEADER,
      'IMP-OK-1,"منتج, بفاصلة",Imported,cat-food,"وصف ""مقتبس""",7000,published,4,وسم|آخر,IMP-OK-1-V1,عبوة صغيرة,Small,0,8,2,true,size=S',
      'IMP-OK-1,"منتج, بفاصلة",Imported,cat-food,"وصف ""مقتبس""",7000,published,4,وسم|آخر,IMP-OK-1-V2,عبوة كبيرة,Large,3000,3,,true,size=L',
    ].join('\n');
    const preview = await http().post('/seller/catalog/import/preview')
      .set(bearer(sellerToken)).send({ csv: csv1 }).expect(200);
    expect(preview.body.data).toMatchObject({
      valid: true, rowCount: 2, productCount: 1, createCount: 1, updateCount: 0,
    });
    const applied = await http().post('/seller/catalog/import')
      .set(bearer(sellerToken))
      .send({ csv: csv1, idempotencyKey: 'import-ok-0001' }).expect(200);
    expect(applied.body.data).toMatchObject({
      createdCount: 1, updatedCount: 0, variantCount: 2, alreadyApplied: false,
    });
    const product = await prisma.product.findFirstOrThrow({
      where: { sku: 'IMP-OK-1' }, include: { variants: true },
    });
    expect(product.status).toBe('published');
    expect(product.variants.map((v) => v.stock).sort()).toEqual([3, 8]);
    const movements = await prisma.stockMovement.findMany({
      where: { productId: product.id, referenceType: 'catalog_import' },
    });
    expect(movements).toHaveLength(2);
    expect(movements.every((m) => m.actorRole === 'seller' && m.reasonAr)).toBe(true);

    const replay = await http().post('/seller/catalog/import')
      .set(bearer(sellerToken))
      .send({ csv: csv1, idempotencyKey: 'import-ok-0001' }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(await prisma.product.count({ where: { sku: 'IMP-OK-1' } })).toBe(1);
    await http().post('/seller/catalog/import').set(bearer(sellerToken))
      .send({ csv: `${csv1}\n`, idempotencyKey: 'import-ok-0001' }).expect(409);

    // تحديث مخزون وسعر بنفس SKU.
    const csv2 = [
      CSV_HEADER,
      'IMP-OK-1,"منتج, بفاصلة",Imported,cat-food,"وصف ""مقتبس""",7500,published,4,وسم|آخر,IMP-OK-1-V1,عبوة صغيرة,Small,0,1,2,true,size=S',
    ].join('\n');
    const updated = await http().post('/seller/catalog/import')
      .set(bearer(sellerToken))
      .send({ csv: csv2, idempotencyKey: 'import-ok-0002' }).expect(200);
    expect(updated.body.data).toMatchObject({ createdCount: 0, updatedCount: 1 });
    const v1 = await prisma.productVariant.findFirstOrThrow({
      where: { sku: 'IMP-OK-1-V1' },
    });
    expect(v1.stock).toBe(1);
    // النزول تحت حد المتغير (2) بالاستيراد يُنبّه.
    expect(await notificationsOf(sellerToken, 'stock_low')).not.toHaveLength(0);
  });

  it('import enforces row and size limits explicitly', async () => {
    const manyRows = [CSV_HEADER, ...Array.from({ length: 501 }, (_, i) =>
      `IMP-MANY-${i},منتج كثير,Many,cat-food,وصف,1000,draft,5,,IMP-MANY-${i}-V1,عبوة,Pack,0,1,,true,`,
    )].join('\n');
    const res = await http().post('/seller/catalog/import/preview')
      .set(bearer(sellerToken)).send({ csv: manyRows }).expect(400);
    expect(res.body.code).toBe('INVALID_CSV');
    const huge = `${CSV_HEADER}\nIMP-HUGE,منتج ضخم,Huge,cat-food,${'x'.repeat(600_000)},1000,draft,5,,IMP-HUGE-V1,عبوة,Pack,0,1,,true,`;
    await http().post('/seller/catalog/import/preview')
      .set(bearer(sellerToken)).send({ csv: huge }).expect(400);
  });

  it('export escapes formula injection and round-trips through import preview', async () => {
    await createProduct({ nameEn: '=2+2+cmd' });
    const exported = await http().get('/seller/catalog/export')
      .set(bearer(sellerToken)).expect(200);
    expect(exported.headers['content-type']).toContain('text/csv');
    expect(exported.text).toContain("'=2+2+cmd");
    expect(exported.text).not.toContain(',=2+2');
    // تصدير البائع لمتجره فقط.
    expect(exported.text).not.toContain('seller-aden-demo');
    const preview = await http().post('/seller/catalog/import/preview')
      .set(bearer(sellerToken)).send({ csv: exported.text }).expect(200);
    // الاسم الإنجليزي المهرب بعلامة اقتباس يمر؛ لا أخطاء بنية.
    expect(preview.body.data.errors.filter(
      (e: { field: string }) => e.field === 'csv')).toHaveLength(0);
    const adminExport = await http().get('/admin/catalog/export?sellerId=seller-alnoor-demo')
      .set(bearer(adminToken)).expect(200);
    expect(adminExport.text).toContain('product_sku');
  });

  it('admin sub-roles: operations/support read alerts, reviewer adjusts, finance denied', async () => {
    const p = await createProduct();
    const variantId = p.variants[0].id;
    const staff: Array<[string, string]> = [
      ['operations', '770000101'], ['reviewer', '770000102'],
      ['finance', '770000103'], ['support', '770000104'],
      ['readonly', '770000105'],
    ];
    const tokens: Record<string, string> = {};
    for (const [role, phone] of staff) {
      await prisma.user.create({
        data: {
          id: `user-test-${role}`, phone: `+967${phone}`,
          nameAr: `موظف ${role}`, role: 'admin', adminRole: role,
          adminStatus: 'active', isDemo: true,
        },
      });
      tokens[role] = await login(phone);
    }
    await http().get('/admin/inventory/alerts').set(bearer(tokens.operations)).expect(200);
    await http().get('/admin/inventory/alerts').set(bearer(tokens.support)).expect(200);
    await http().get('/admin/inventory/alerts').set(bearer(tokens.finance)).expect(403);
    await http().get('/admin/inventory/alerts').set(bearer(tokens.readonly)).expect(403);
    await http().post(`/admin/inventory/variants/${variantId}/adjust`)
      .set(bearer(tokens.operations))
      .send({ delta: 1, reasonAr: 'عمليات لا تعدّل', idempotencyKey: 'adj-ops-0001' })
      .expect(403);
    const adjusted = await http()
      .post(`/admin/inventory/variants/${variantId}/adjust`)
      .set(bearer(tokens.reviewer))
      .send({ delta: 5, reasonAr: 'تصحيح إدارة موثق', idempotencyKey: 'adj-rev-0001' })
      .expect(200);
    expect(adjusted.body.data.stockAfter).toBe(15);
    const movement = await prisma.stockMovement.findFirstOrThrow({
      where: { referenceId: 'adj-rev-0001' },
    });
    expect(movement.actorRole).toBe('admin');
    await http().post('/admin/products/bulk').set(bearer(tokens.operations))
      .send({ action: 'hide', productIds: [p.id] }).expect(403);
    await http().post('/admin/products/bulk').set(bearer(tokens.reviewer))
      .send({ action: 'hide', productIds: [p.id], idempotencyKey: 'bulk-rev-001' })
      .expect(200);
  });

  it('mid-transaction failure rolls back import and adjust completely (trigger injection)', async () => {
    const client = new Client({ connectionString: process.env.DIRECT_URL });
    await client.connect();
    try {
      await client.query(`
        CREATE OR REPLACE FUNCTION ym_fail_mid_tx() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'injected mid-transaction failure'; END;
        $$ LANGUAGE plpgsql`);
      await client.query(`
        CREATE TRIGGER ym_fail_import BEFORE INSERT ON products
        FOR EACH ROW WHEN (NEW.sku = 'IMP-FAIL-2')
        EXECUTE FUNCTION ym_fail_mid_tx()`);
      const csv = [
        CSV_HEADER,
        'IMP-FAIL-1,منتج أول,First,cat-food,وصف,1000,draft,5,,IMP-FAIL-1-V1,عبوة,Pack,0,4,,true,',
        'IMP-FAIL-2,منتج ثانٍ,Second,cat-food,وصف,1000,draft,5,,IMP-FAIL-2-V1,عبوة,Pack,0,4,,true,',
      ].join('\n');
      const res = await http().post('/seller/catalog/import')
        .set(bearer(sellerToken))
        .send({ csv, idempotencyKey: 'import-fail-01' });
      expect(res.status).toBeGreaterThanOrEqual(500);
      // لا منتج أول ولا سجل استيراد: رجوع كامل.
      expect(await prisma.product.count({
        where: { sku: { startsWith: 'IMP-FAIL' } },
      })).toBe(0);
      expect(await prisma.catalogImportJob.count({
        where: { idempotencyKey: 'import-fail-01' },
      })).toBe(0);
      await client.query('DROP TRIGGER ym_fail_import ON products');

      const p = await createProduct();
      const variantId = p.variants[0].id;
      await client.query(`
        CREATE TRIGGER ym_fail_adjust BEFORE INSERT ON stock_movements
        FOR EACH ROW WHEN (NEW.reference_id = 'adj-fail-001')
        EXECUTE FUNCTION ym_fail_mid_tx()`);
      const adjustRes = await http()
        .post(`/seller/inventory/variants/${variantId}/adjust`)
        .set(bearer(sellerToken))
        .send({ delta: -3, reasonAr: 'فشل محقون', idempotencyKey: 'adj-fail-001' });
      expect(adjustRes.status).toBeGreaterThanOrEqual(500);
      const variant = await prisma.productVariant.findUniqueOrThrow({
        where: { id: variantId },
      });
      expect(variant.stock).toBe(10);
      await client.query('DROP TRIGGER ym_fail_adjust ON stock_movements');
      await client.query('DROP FUNCTION ym_fail_mid_tx()');
      // بعد إزالة الحقن تنجح العملية نفسها بالمفتاح نفسه.
      await http().post(`/seller/inventory/variants/${variantId}/adjust`)
        .set(bearer(sellerToken))
        .send({ delta: -3, reasonAr: 'فشل محقون', idempotencyKey: 'adj-fail-001' })
        .expect(200);
    } finally {
      await client.end();
    }
  });
});
