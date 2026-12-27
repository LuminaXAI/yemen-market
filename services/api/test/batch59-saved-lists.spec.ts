import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 59: قوائم تسوق العميل المحفوظة والحفظ لاحقاً ضد
 * PostgreSQL معزول — إنشاء/تسمية/حذف ودمج ونقل/نسخ، نقل ذري
 * من السلة لقائمة افتراضية كسولة، إضافة قائمة/سطر للسلة بحدود
 * 20/50/100 ومخزون وسعر وإغلاق ونتيجة لكل سطر، عدم تكرار
 * وتزامن، حقن فشل منتصف معاملة، عزل/أدوار/جسم صارم، وسطر
 * غير متاح بعد أرشفة/حذف/إيقاف بلا تسريب ولا حذف صامت.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};

describe('Customer saved shopping lists (batch 59)', () => {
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
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(
    role = 'seller',
    options: { priceYer?: number; stock?: number } = {},
  ) {
    seq++;
    const sku = `B59-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج محفوظ ${seq}`,
      nameEn: `Saved Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: options.priceYer ?? 10000, status: 'published',
      lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
        priceDeltaYer: 0, stock: options.stock ?? 20, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }

  const createList = (name: string, role = 'customer') =>
    http().post('/customer/saved-lists').set(as(role)).send({ name });
  const addItem = (listId: string, product: any, quantity = 1, extra = {}) =>
    http().post(`/customer/saved-lists/${listId}/items`).set(as('customer'))
      .send({
        productId: product.id, variantId: product.variants[0].id,
        quantity, ...extra,
      });
  const detail = (listId: string, role = 'customer') =>
    http().get(`/customer/saved-lists/${listId}`).set(as(role));
  const cartOf = async (role = 'customer') =>
    (await http().get('/cart').set(as(role)).expect(200)).body.data;
  const addToCartLine = (product: any, quantity: number, role = 'customer') =>
    http().post('/cart/items').set(as(role)).send({
      productId: product.id, variantId: product.variants[0].id, quantity,
    });

  it('creates, renames, merges, updates, moves/copies and deletes lists', async () => {
    const product = await createProduct('seller', { stock: 30 });
    const overview = await http().get('/customer/saved-lists')
      .set(as('customer')).expect(200);
    expect(overview.body.data.lists).toEqual([]);
    expect(overview.body.data.limits).toEqual({
      maxLists: 20, maxLinesPerList: 100,
      maxQuantityPerLine: 99, nameMaxLength: 60,
    });

    const list = (await createList('مشتريات البيت').expect(201)).body.data;
    expect(list).toMatchObject({ name: 'مشتريات البيت', isDefault: false, items: [] });
    const renamed = await http().patch(`/customer/saved-lists/${list.id}`)
      .set(as('customer')).send({ name: 'مشتريات الشهر' }).expect(200);
    expect(renamed.body.data.name).toBe('مشتريات الشهر');

    await addItem(list.id, product, 2).expect(201);
    const merged = await addItem(list.id, product, 3).expect(201);
    expect(merged.body.data.items).toHaveLength(1);
    expect(merged.body.data.items[0]).toMatchObject({
      quantity: 5, unitPriceAtAddYer: 10000, currentUnitPriceYer: 10000,
      priceChanged: false, availableStock: 30, status: 'available',
      canAddToCart: true,
    });
    const updated = await http()
      .patch(`/customer/saved-lists/${list.id}/items/${product.id}/${product.variants[0].id}`)
      .set(as('customer')).send({ quantity: 7 }).expect(200);
    expect(updated.body.data.items[0].quantity).toBe(7);

    const other = (await createList('هدايا').expect(201)).body.data;
    const copied = await http()
      .post(`/customer/saved-lists/${list.id}/items/${product.id}/${product.variants[0].id}/move`)
      .set(as('customer'))
      .send({ targetListId: other.id, mode: 'copy', quantity: 2 })
      .expect(200);
    expect(copied.body.data.source.items[0].quantity).toBe(7);
    expect(copied.body.data.target.items[0].quantity).toBe(2);
    const moved = await http()
      .post(`/customer/saved-lists/${list.id}/items/${product.id}/${product.variants[0].id}/move`)
      .set(as('customer'))
      .send({ targetListId: other.id, mode: 'move', quantity: 3 })
      .expect(200);
    expect(moved.body.data.source.items[0].quantity).toBe(4);
    expect(moved.body.data.target.items[0].quantity).toBe(5);

    const removed = await http()
      .delete(`/customer/saved-lists/${list.id}/items/${product.id}/${product.variants[0].id}`)
      .set(as('customer')).expect(200);
    expect(removed.body.data.items).toEqual([]);
    const afterDelete = await http().delete(`/customer/saved-lists/${other.id}`)
      .set(as('customer')).expect(200);
    expect(afterDelete.body.data.lists.map((l: any) => l.id)).toEqual([list.id]);
    // التدقيق الموحد يرى عمليات القوائم بمصدر saved_list.
    const audit = await http()
      .get('/admin/audit?source=saved_list&pageSize=100')
      .set(as('admin')).expect(200);
    const actions = audit.body.data.map((i: any) => i.action);
    expect(actions).toEqual(expect.arrayContaining([
      'list_created', 'list_renamed', 'item_added', 'item_updated',
      'item_copied', 'item_moved', 'item_removed', 'list_deleted',
    ]));
  });

  it('adds from favorites with source check; unpublished 404 and out of stock 409', async () => {
    const product = await createProduct('seller', { stock: 5 });
    const list = (await createList('من المفضلة').expect(201)).body.data;
    const missing = await addItem(list.id, product, 1, { source: 'favorite' });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('FAVORITE_NOT_FOUND');
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: product.id }).expect(201);
    await addItem(list.id, product, 2, { source: 'favorite' }).expect(201);

    const draft = await createProduct('seller', { stock: 5 });
    await prisma.product.update({
      where: { id: draft.id }, data: { status: 'draft' },
    });
    const unpublished = await addItem(list.id, draft, 1);
    expect(unpublished.status).toBe(404);
    expect(unpublished.body.code).toBe('PRODUCT_NOT_FOUND');

    const empty = await createProduct('seller', { stock: 3 });
    await prisma.productVariant.update({
      where: { id: empty.variants[0].id }, data: { stock: 0 },
    });
    const out = await addItem(list.id, empty, 1);
    expect(out.status).toBe(409);
    expect(out.body.code).toBe('OUT_OF_STOCK');
    expect((await detail(list.id).expect(200)).body.data.items).toHaveLength(1);
  });

  it('save-for-later lazily creates default, merges atomically, replays by key', async () => {
    const product = await createProduct('seller', { stock: 20 });
    await addToCartLine(product, 3).expect(201);
    const first = await http()
      .post(`/cart/items/${product.id}/${product.variants[0].id}/save-for-later`)
      .set(as('customer')).send({ idempotencyKey: 'b59-save-key-01' })
      .expect(200);
    expect(first.body.data).toMatchObject({
      isDefault: true, movedQuantity: 3, listQuantityAfter: 3,
      merged: false, replayed: false,
    });
    expect(first.body.data.list.name).toBe('الحفظ لاحقاً');
    expect(first.body.data.cart.totalQuantity).toBe(0);

    const replay = await http()
      .post(`/cart/items/${product.id}/${product.variants[0].id}/save-for-later`)
      .set(as('customer')).send({ idempotencyKey: 'b59-save-key-01' })
      .expect(200);
    expect(replay.body.data.replayed).toBe(true);
    expect(replay.body.data.list.items[0].quantity).toBe(3);

    // دمج ثانٍ بلا مفتاح، ومفتاح لطلب مختلف 409.
    await addToCartLine(product, 2).expect(201);
    const second = await http()
      .post(`/cart/items/${product.id}/${product.variants[0].id}/save-for-later`)
      .set(as('customer')).send({}).expect(200);
    expect(second.body.data).toMatchObject({
      movedQuantity: 2, listQuantityAfter: 5, merged: true,
    });
    expect(second.body.data.cart.totalQuantity).toBe(0);
    const other = await createProduct('seller', { stock: 5 });
    await addToCartLine(other, 1).expect(201);
    const conflictRes = await http()
      .post(`/cart/items/${other.id}/${other.variants[0].id}/save-for-later`)
      .set(as('customer')).send({ idempotencyKey: 'b59-save-key-01' });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('SAVED_LIST_IDEMPOTENCY_CONFLICT');
    expect((await cartOf()).totalQuantity).toBe(1);

    // الافتراضية محمية من التسمية والحذف.
    const defaultId = first.body.data.listId;
    const rename = await http().patch(`/customer/saved-lists/${defaultId}`)
      .set(as('customer')).send({ name: 'اسم آخر' });
    expect(rename.status).toBe(409);
    expect(rename.body.code).toBe('DEFAULT_LIST_PROTECTED');
    const del = await http().delete(`/customer/saved-lists/${defaultId}`)
      .set(as('customer'));
    expect(del.status).toBe(409);
    expect(await prisma.customerSavedList.count({
      where: { isDefault: true },
    })).toBe(1);
  });

  it('add-to-cart keep mode: partial, skipped, price change and closure warning', async () => {
    const scarce = await createProduct('seller', { stock: 4, priceYer: 8000 });
    const gone = await createProduct('seller', { stock: 5 });
    const list = (await createList('كل القائمة').expect(201)).body.data;
    await addItem(list.id, scarce, 6).expect(201);
    await addItem(list.id, gone, 2).expect(201);
    await prisma.product.update({
      where: { id: scarce.id }, data: { priceYer: 9000 },
    });
    await prisma.product.update({
      where: { id: gone.id },
      data: { status: 'draft', archivedAt: new Date() },
    });
    await http().post('/seller/store-closure').set(as('seller')).send({
      endsAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
      messageAr: 'إجازة قصيرة',
    }).expect(201);
    const ordersBefore = await prisma.order.count();

    const res = await http().post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer')).send({}).expect(200);
    const data = res.body.data;
    expect(data.mode).toBe('keep');
    expect(data.summary).toMatchObject({
      requestedLines: 2, addedLines: 0, partialLines: 1,
      skippedLines: 1, requestedUnits: 8, addedUnits: 4,
    });
    const byProduct = new Map<string, any>(data.items.map((i: any) => [i.productId, i]));
    expect(byProduct.get(scarce.id)).toMatchObject({
      status: 'partial', addedQuantity: 4, reason: 'insufficient_stock',
      previousUnitPriceYer: 8000, currentUnitPriceYer: 9000,
      priceChanged: true, removedFromListQuantity: 0,
    });
    expect(byProduct.get(scarce.id).sellerClosure.state).toBe('active');
    expect(byProduct.get(scarce.id).warnings.map((w: any) => w.code))
      .toEqual(expect.arrayContaining(['PRICE_CHANGED', 'SELLER_TEMPORARILY_CLOSED']));
    expect(byProduct.get(gone.id)).toMatchObject({
      status: 'skipped', addedQuantity: 0, reason: 'product_archived',
      currentUnitPriceYer: null, availableStock: null,
    });
    // إبقاء افتراضي: الأسطر باقية، لا طلب ولا حجز مخزون.
    expect(data.list.items).toHaveLength(2);
    expect(data.cart.totalQuantity).toBe(4);
    expect(data.cart.canCheckout).toBe(false);
    expect(await prisma.order.count()).toBe(ordersBefore);
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: scarce.variants[0].id },
    })).stock).toBe(4);
  });

  it('add-to-cart move mode removes only fully added; empty list is zero summary', async () => {
    const full = await createProduct('seller', { stock: 10 });
    const partial = await createProduct('seller', { stock: 1 });
    const list = (await createList('نقل للسلة').expect(201)).body.data;
    await addItem(list.id, full, 5).expect(201);
    await addItem(list.id, partial, 3).expect(201);

    const res = await http().post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer'))
      .send({
        mode: 'move',
        items: [
          { productId: full.id, variantId: full.variants[0].id, quantity: 2 },
          { productId: partial.id, variantId: partial.variants[0].id },
        ],
      }).expect(200);
    const byProduct = new Map(
      res.body.data.items.map((i: any) => [i.productId, i]),
    );
    expect(byProduct.get(full.id)).toMatchObject({
      status: 'added', addedQuantity: 2, removedFromListQuantity: 2,
    });
    expect(byProduct.get(partial.id)).toMatchObject({
      status: 'partial', addedQuantity: 1, removedFromListQuantity: 0,
    });
    const remaining = new Map(
      res.body.data.list.items.map((i: any) => [i.productId, i.quantity]),
    );
    expect(remaining.get(full.id)).toBe(3);
    expect(remaining.get(partial.id)).toBe(3);

    const empty = (await createList('فارغة').expect(201)).body.data;
    const emptyRes = await http()
      .post(`/customer/saved-lists/${empty.id}/add-to-cart`)
      .set(as('customer')).send({ mode: 'move' }).expect(200);
    expect(emptyRes.body.data.summary).toEqual({
      requestedLines: 0, addedLines: 0, partialLines: 0,
      skippedLines: 0, requestedUnits: 0, addedUnits: 0,
    });
    const missingLine = await http()
      .post(`/customer/saved-lists/${empty.id}/add-to-cart`)
      .set(as('customer'))
      .send({ items: [{ productId: full.id, variantId: full.variants[0].id }] });
    expect(missingLine.status).toBe(404);
  });

  it('respects cart per-line, total and line-count limits', async () => {
    const product = await createProduct('seller', { stock: 100 });
    const list = (await createList('حدود سلة').expect(201)).body.data;
    await addItem(list.id, product, 5).expect(201);
    await addToCartLine(product, 20).expect(201);
    const perLine = await http()
      .post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer')).send({}).expect(200);
    expect(perLine.body.data.items[0]).toMatchObject({
      status: 'skipped', addedQuantity: 0, reason: 'cart_quantity_limit',
      cartQuantityAfter: 20,
    });

    // إجمالي 100: أربع منتجات أخرى ×20 في سلة عميل ثانٍ.
    const list2 = (await createList('إجمالي', 'customer2').expect(201)).body.data;
    const target = await createProduct('seller', { stock: 100 });
    await http().post(`/customer/saved-lists/${list2.id}/items`)
      .set(as('customer2'))
      .send({ productId: target.id, variantId: target.variants[0].id, quantity: 3 })
      .expect(201);
    for (let i = 0; i < 5; i++) {
      const filler = await createProduct('seller', { stock: 100 });
      await addToCartLine(filler, 20, 'customer2').expect(201);
    }
    const total = await http()
      .post(`/customer/saved-lists/${list2.id}/add-to-cart`)
      .set(as('customer2')).send({}).expect(200);
    expect(total.body.data.items[0]).toMatchObject({
      status: 'skipped', addedQuantity: 0, reason: 'cart_total_limit',
    });
    expect(total.body.data.cart.totalQuantity).toBe(100);
  });

  it('cart line-count limit skips a new line at 50 lines', async () => {
    const anchor = await createProduct('seller', { stock: 10 });
    const sellerId = (await prisma.product.findUniqueOrThrow({
      where: { id: anchor.id }, select: { sellerId: true },
    })).sellerId;
    const customer = await prisma.user.findFirstOrThrow({
      where: { phone: '+967770000001' },
    });
    await prisma.cart.upsert({
      where: { customerId: customer.id },
      create: { customerId: customer.id }, update: {},
    });
    for (let i = 0; i < 50; i++) {
      const pid = `b59-line-${i}-${randomUUID().slice(0, 8)}`;
      const vid = `${pid}-v`;
      await prisma.product.create({
        data: {
          id: pid, sku: `B59L-${i}-${randomUUID().slice(0, 6)}`,
          categoryId: 'cat-food', sellerId,
          nameAr: `حشو ${i}`, nameEn: `Filler ${i}`,
          descriptionAr: 'تجريبي', descriptionEn: 'demo',
          priceYer: 1000, status: 'published',
        },
      });
      await prisma.productVariant.create({
        data: {
          id: vid, productId: pid, sellerId, sku: `B59L-${i}-V`,
          nameAr: 'عبوة', nameEn: 'Pack', stock: 10,
        },
      });
      await prisma.cartItem.create({
        data: {
          customerId: customer.id, productId: pid, variantId: vid,
          sellerId, quantity: 1, unitPriceAtAddYer: 1000,
        },
      });
    }
    const list = (await createList('حد الأسطر').expect(201)).body.data;
    await addItem(list.id, anchor, 2).expect(201);
    const res = await http().post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer')).send({}).expect(200);
    expect(res.body.data.items[0]).toMatchObject({
      status: 'skipped', addedQuantity: 0, reason: 'cart_line_limit',
    });
    expect(res.body.data.cart.itemCount).toBe(50);
  });

  it('unavailable lines stay marked without leaking current data', async () => {
    const archived = await createProduct('seller', { stock: 5 });
    const deleted = await createProduct('seller', { stock: 5 });
    const unpublished = await createProduct('seller', { stock: 5 });
    const inactive = await createProduct('seller', { stock: 5 });
    const suspended = await createProduct('seller2', { stock: 5 });
    const list = (await createList('غير متاح').expect(201)).body.data;
    for (const p of [archived, deleted, unpublished, inactive, suspended]) {
      await addItem(list.id, p, 2).expect(201);
    }
    await prisma.product.update({
      where: { id: archived.id },
      data: { status: 'draft', archivedAt: new Date(), priceYer: 777777 },
    });
    await prisma.product.update({
      where: { id: deleted.id },
      data: { deletedAt: new Date(), priceYer: 777777 },
    });
    await prisma.product.update({
      where: { id: unpublished.id },
      data: { status: 'draft', priceYer: 777777 },
    });
    await prisma.productVariant.update({
      where: { id: inactive.variants[0].id },
      data: { isActive: false, stock: 999 },
    });
    const seller2Row = await prisma.product.findUniqueOrThrow({
      where: { id: suspended.id }, select: { sellerId: true },
    });
    await prisma.seller.update({
      where: { id: seller2Row.sellerId }, data: { status: 'suspended' },
    });

    const view = (await detail(list.id).expect(200)).body.data;
    expect(view.items).toHaveLength(5);
    const byProduct = new Map<string, any>(view.items.map((i: any) => [i.productId, i]));
    expect(byProduct.get(archived.id).reason).toBe('product_archived');
    expect(byProduct.get(deleted.id).reason).toBe('product_deleted');
    expect(byProduct.get(unpublished.id).reason).toBe('product_unpublished');
    expect(byProduct.get(inactive.id).reason).toBe('variant_inactive');
    expect(byProduct.get(suspended.id).reason).toBe('seller_suspended');
    for (const item of view.items) {
      expect(item).toMatchObject({
        status: 'unavailable', canAddToCart: false,
        currentUnitPriceYer: null, availableStock: null,
        sellerClosure: null, quantity: 2,
      });
      expect(JSON.stringify(item)).not.toContain('777777');
    }
    const res = await http().post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer')).send({ mode: 'move' }).expect(200);
    expect(res.body.data.summary.skippedLines).toBe(5);
    expect(res.body.data.list.items).toHaveLength(5);
    expect(res.body.data.cart.totalQuantity).toBe(0);
  });

  it('isolates customers and roles and validates names and bodies', async () => {
    const product = await createProduct('seller', { stock: 10 });
    const list = (await createList('خاصة').expect(201)).body.data;
    await addItem(list.id, product, 1).expect(201);

    await detail(list.id, 'customer2').expect(404);
    await http().patch(`/customer/saved-lists/${list.id}`)
      .set(as('customer2')).send({ name: 'سرقة' }).expect(404);
    await http().delete(`/customer/saved-lists/${list.id}`)
      .set(as('customer2')).expect(404);
    await http().post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer2')).send({}).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await http().get('/customer/saved-lists').set(as(role)).expect(403);
      await createList('دور خاطئ', role).expect(403);
    }
    await http().get('/customer/saved-lists').expect(401);
    await http().post('/customer/saved-lists').send({ name: 'بلا جلسة' })
      .expect(401);

    const badBodies: Array<[any, string]> = [
      [{ name: '<b>قائمة</b>' }, 'HTML_NOT_ALLOWED'],
      [{ name: 'اتصل 770123456' }, 'CONTACT_NOT_ALLOWED'],
      [{ name: 'x'.repeat(61) }, 'INVALID_LIST_NAME'],
      [{ name: '   ' }, 'INVALID_LIST_NAME'],
      [{ name: 'صالحة', shared: true }, 'UNKNOWN_FIELD'],
      [{}, 'INVALID_LIST_NAME'],
    ];
    for (const [body, code] of badBodies) {
      const res = await http().post('/customer/saved-lists')
        .set(as('customer')).send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(code);
    }
    for (const quantity of [0, -1, 1.5, 100, '2']) {
      const res = await http().post(`/customer/saved-lists/${list.id}/items`)
        .set(as('customer'))
        .send({
          productId: product.id, variantId: product.variants[0].id, quantity,
        });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_QUANTITY');
    }
    const unknown = await http()
      .post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer')).send({ couponCode: 'FIRST10' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('UNKNOWN_FIELD');
    expect((await detail(list.id).expect(200)).body.data.items[0].quantity)
      .toBe(1);
  });

  it('enforces list, line and merged-quantity limits', async () => {
    for (let i = 0; i < 20; i++) {
      await createList(`قائمة ${i + 1}`).expect(201);
    }
    const over = await createList('واحدة زائدة');
    expect(over.status).toBe(409);
    expect(over.body.code).toBe('SAVED_LIST_LIMIT');

    const product = await createProduct('seller', { stock: 200 });
    const overview = await http().get('/customer/saved-lists')
      .set(as('customer')).expect(200);
    const listId = overview.body.data.lists[0].id;
    await addItem(listId, product, 99).expect(201);
    const mergeOver = await addItem(listId, product, 1);
    expect(mergeOver.status).toBe(409);
    expect(mergeOver.body.code).toBe('SAVED_LIST_QUANTITY_LIMIT');
    expect((await detail(listId).expect(200)).body.data.items[0].quantity)
      .toBe(99);
  });

  it('idempotency and concurrency: same key once, stock cap across keys', async () => {
    const product = await createProduct('seller', { stock: 5 });
    const list = (await createList('تزامن').expect(201)).body.data;
    await addItem(list.id, product, 4).expect(201);
    const addToCart = (key: string) => http()
      .post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer')).send({ idempotencyKey: key });
    const [a, b] = await Promise.all([
      addToCart('b59-race-key-01'), addToCart('b59-race-key-01'),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.replayed, b.body.data.replayed].sort())
      .toEqual([false, true]);
    expect((await cartOf()).totalQuantity).toBe(4);
    const conflictRes = await http()
      .post(`/customer/saved-lists/${list.id}/add-to-cart`)
      .set(as('customer'))
      .send({ mode: 'move', idempotencyKey: 'b59-race-key-01' });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('SAVED_LIST_IDEMPOTENCY_CONFLICT');

    // مفتاحان متزامنان ومخزون 5 وسطر 4 لعميل ثانٍ: لا تجاوز.
    const list2 = (await createList('تزامن 2', 'customer2').expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list2.id}/items`)
      .set(as('customer2'))
      .send({ productId: product.id, variantId: product.variants[0].id, quantity: 4 })
      .expect(201);
    const add2 = (key: string) => http()
      .post(`/customer/saved-lists/${list2.id}/add-to-cart`)
      .set(as('customer2')).send({ idempotencyKey: key });
    const [c, d] = await Promise.all([add2('b59-race-key-02'), add2('b59-race-key-03')]);
    expect([c.status, d.status]).toEqual([200, 200]);
    const added = [c, d]
      .map((r) => r.body.data.items[0].addedQuantity as number)
      .sort((x, y) => x - y);
    // بلا حجز: الثاني يضيف ما تبقى حتى سقف المخزون في سلته (5).
    expect(added).toEqual([1, 4]);
    expect((await cartOf('customer2')).totalQuantity).toBe(5);
  });

  it('concurrent save-for-later of one cart line moves it once', async () => {
    const product = await createProduct('seller', { stock: 10 });
    await addToCartLine(product, 2).expect(201);
    const save = () => http()
      .post(`/cart/items/${product.id}/${product.variants[0].id}/save-for-later`)
      .set(as('customer')).send({});
    const [a, b] = await Promise.all([save(), save()]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    expect((await cartOf()).totalQuantity).toBe(0);
    const overview = await http().get('/customer/saved-lists')
      .set(as('customer')).expect(200);
    expect(overview.body.data.lists).toHaveLength(1);
    expect(overview.body.data.lists[0]).toMatchObject({
      isDefault: true, lineCount: 1, totalQuantity: 2,
    });
  });

  it('mid-transaction failure rolls back cart, list and operation; retry once', async () => {
    const product = await createProduct('seller', { stock: 10 });
    await addToCartLine(product, 3).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b59_fail_saved() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b59 injected saved-list failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b59_fail_saved_trigger
      BEFORE INSERT ON "customer_saved_list_operations"
      FOR EACH ROW EXECUTE FUNCTION b59_fail_saved()`);
    try {
      const res = await http()
        .post(`/cart/items/${product.id}/${product.variants[0].id}/save-for-later`)
        .set(as('customer')).send({ idempotencyKey: 'b59-fail-key-01' });
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect((await cartOf()).totalQuantity).toBe(3);
      expect(await prisma.customerSavedList.count()).toBe(0);
      expect(await prisma.customerSavedListItem.count()).toBe(0);
      expect(await prisma.customerSavedListOperation.count()).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b59_fail_saved_trigger ON "customer_saved_list_operations"',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b59_fail_saved()');
    }
    const retry = await http()
      .post(`/cart/items/${product.id}/${product.variants[0].id}/save-for-later`)
      .set(as('customer')).send({ idempotencyKey: 'b59-fail-key-01' })
      .expect(200);
    expect(retry.body.data).toMatchObject({
      replayed: false, movedQuantity: 3, listQuantityAfter: 3,
    });
    expect((await cartOf()).totalQuantity).toBe(0);
    expect(await prisma.customerSavedListOperation.count()).toBe(1);
  });
});
