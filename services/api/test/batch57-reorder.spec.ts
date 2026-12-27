import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 57: إعادة الطلب (Buy again) ضد PostgreSQL معزول —
 * إضافة عناصر طلب سابق يملكه العميل إلى سلته الحالية بدمج
 * وحدود سلة 20/50/100 ومخزون حالي ونتيجة صريحة لكل عنصر،
 * بلا إنشاء طلب وبلا حجز مخزون وبلا دفع. تخطي غير منشور/
 * مؤرشف/محذوف/متغير معطّل أو محذوف/بائع موقوف/نافد، تحذير
 * إغلاق مؤقت بلا منع إضافة، تغيّر سعر معلن والسعر الحالي
 * وحده في السلة، عزل عميل وأدوار، عدم تكرار بمفتاح وإعادة
 * وتزامن مفتاح واحد ومفتاحين، وحقن فشل منتصف معاملة يرجع
 * بالسلة وسجل العملية معاً.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};

describe('Order reorder to cart (batch 57)', () => {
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
    const sku = `B57-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج إعادة ${seq}`,
      nameEn: `Reorder Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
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

  async function createOrder(
    items: Array<{ product: any; quantity: number }>,
    role = 'customer',
  ) {
    const res = await http().post('/orders').set(as(role)).send({
      customerName: 'عميل إعادة طلب', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: items.map((i) => ({
        productId: i.product.id,
        variantId: i.product.variants[0].id,
        quantity: i.quantity,
      })),
      paymentMethod: 'cod',
    }).expect(201);
    return res.body.data;
  }

  function reorder(orderId: string, body: object = {}, role = 'customer') {
    return http().post(`/orders/${orderId}/reorder`).set(as(role)).send(body);
  }

  async function cartOf(role = 'customer') {
    const res = await http().get('/cart').set(as(role)).expect(200);
    return res.body.data;
  }

  it('adds and merges into existing cart at current price, no order or stock change', async () => {
    const product = await createProduct('seller', { priceYer: 10000, stock: 10 });
    const order = await createOrder([{ product, quantity: 2 }]);
    const stockAfterOrder = (await prisma.productVariant.findUniqueOrThrow({
      where: { id: product.variants[0].id },
    })).stock;
    expect(stockAfterOrder).toBe(8);
    // سطر قائم في السلة يُدمج، والسعر تغيّر بعد الطلب.
    await http().post('/cart/items').set(as('customer'))
      .send({ productId: product.id, variantId: product.variants[0].id, quantity: 1 })
      .expect(201);
    await prisma.product.update({
      where: { id: product.id }, data: { priceYer: 12000 },
    });
    const ordersBefore = await prisma.order.count();

    const res = await reorder(order.id).expect(200);
    const data = res.body.data;
    expect(data.replayed).toBe(false);
    expect(data.orderId).toBe(order.id);
    expect(data.summary).toMatchObject({
      requestedLines: 1, addedLines: 1, partialLines: 0,
      skippedLines: 0, requestedUnits: 2, addedUnits: 2,
    });
    const item = data.items[0];
    expect(item).toMatchObject({
      status: 'added', reason: null, requestedQuantity: 2,
      addedQuantity: 2, cartQuantityAfter: 3,
      previousUnitPriceYer: 10000, currentUnitPriceYer: 12000,
      priceChanged: true, availableStock: 8,
    });
    expect(item.warnings.map((w: any) => w.code)).toContain('PRICE_CHANGED');
    // السلة بالسعر الحالي وحده، ولا طلب جديد ولا حجز مخزون.
    const line = data.cart.items.find((i: any) => i.productId === product.id);
    expect(line.quantity).toBe(3);
    expect(line.currentUnitPriceYer).toBe(12000);
    expect(line.lineTotalYer).toBe(36000);
    expect(await prisma.order.count()).toBe(ordersBefore);
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: product.variants[0].id },
    })).stock).toBe(8);
    // سجل عملية وتدقيق موحد.
    expect(await prisma.orderReorderOperation.count({
      where: { orderId: order.id },
    })).toBe(1);
    const unified = await http()
      .get('/admin/audit?source=order_reorder&pageSize=50')
      .set(as('admin')).expect(200);
    expect(JSON.stringify(unified.body)).toContain('reorder_to_cart');
    expect(JSON.stringify(unified.body)).toContain(order.id);
  });

  it('partial by current stock when cart already holds part of it', async () => {
    const product = await createProduct('seller', { stock: 6 });
    const order = await createOrder([{ product, quantity: 4 }]); // مخزون 2
    await http().post('/cart/items').set(as('customer'))
      .send({ productId: product.id, variantId: product.variants[0].id, quantity: 1 })
      .expect(201);
    const res = await reorder(order.id).expect(200);
    expect(res.body.data.items[0]).toMatchObject({
      status: 'partial', reason: 'insufficient_stock',
      requestedQuantity: 4, addedQuantity: 1, cartQuantityAfter: 2,
      availableStock: 2,
    });
    expect(res.body.data.summary).toMatchObject({
      partialLines: 1, addedUnits: 1,
    });
    expect((await cartOf()).totalQuantity).toBe(2);
  });

  it('respects per-line, total and line-count cart limits as partial/skipped', async () => {
    const me = await http().get('/auth/me').set(as('customer')).expect(200);
    const customerId = me.body.data.id as string;
    const product = await createProduct('seller', { stock: 100 });
    const order = await createOrder([{ product, quantity: 4 }]);
    // سطر قائم 19: حد السطر 20 يسمح بواحدة فقط.
    await prisma.cart.upsert({
      where: { customerId }, create: { customerId }, update: {},
    });
    await prisma.cartItem.create({
      data: {
        customerId, productId: product.id,
        variantId: product.variants[0].id, quantity: 19,
        unitPriceAtAddYer: 10000,
      },
    });
    const perLine = await reorder(order.id).expect(200);
    expect(perLine.body.data.items[0]).toMatchObject({
      status: 'partial', addedQuantity: 1, cartQuantityAfter: 20,
    });
    expect(perLine.body.data.items[0].reasons).toContain('cart_quantity_limit');

    // حد الإجمالي 100: سلة 99 وطلب 4 يضيف واحدة.
    const product2 = await createProduct('seller', { stock: 100 });
    const order2 = await createOrder([{ product: product2, quantity: 4 }], 'customer2');
    const me2 = await http().get('/auth/me').set(as('customer2')).expect(200);
    const customer2Id = me2.body.data.id as string;
    await prisma.cart.upsert({
      where: { customerId: customer2Id },
      create: { customerId: customer2Id }, update: {},
    });
    const fillers = [];
    for (let i = 0; i < 5; i++) {
      fillers.push(await createProduct('seller', { stock: 100 }));
    }
    for (const [index, filler] of fillers.entries()) {
      await prisma.cartItem.create({
        data: {
          customerId: customer2Id, productId: filler.id,
          variantId: filler.variants[0].id,
          quantity: index === 4 ? 19 : 20, unitPriceAtAddYer: 10000,
        },
      });
    }
    const total = await reorder(order2.id, {}, 'customer2').expect(200);
    expect(total.body.data.items[0]).toMatchObject({
      status: 'partial', reason: 'cart_total_limit',
      addedQuantity: 1, cartQuantityAfter: 1,
    });
    expect((await cartOf('customer2')).totalQuantity).toBe(100);

    // حد الأسطر 50: سطر جديد يُتخطى صراحة.
    await prisma.cartItem.deleteMany({ where: { customerId: customer2Id } });
    const sellerRow = await prisma.product.findUniqueOrThrow({
      where: { id: product2.id }, select: { sellerId: true, categoryId: true },
    });
    for (let i = 0; i < 50; i++) {
      const pid = `b57-line-${i}-${randomUUID().slice(0, 8)}`;
      const vid = `b57-line-v-${i}-${randomUUID().slice(0, 8)}`;
      await prisma.product.create({
        data: {
          id: pid, sku: `B57L-${i}-${randomUUID().slice(0, 6)}`,
          categoryId: sellerRow.categoryId, sellerId: sellerRow.sellerId,
          nameAr: `حشو ${i}`, nameEn: `Filler ${i}`,
          descriptionAr: 'حشو', descriptionEn: 'Filler',
          priceYer: 1000, status: 'published',
        },
      });
      await prisma.productVariant.create({
        data: {
          id: vid, productId: pid, sellerId: sellerRow.sellerId,
          sku: `B57LV-${i}-${randomUUID().slice(0, 6)}`,
          nameAr: 'واحد', nameEn: 'One', stock: 5,
        },
      });
      await prisma.cartItem.create({
        data: {
          customerId: customer2Id, productId: pid, variantId: vid,
          quantity: 1, unitPriceAtAddYer: 1000,
        },
      });
    }
    const lines = await reorder(order2.id, {}, 'customer2').expect(200);
    // السطر موجود أصلاً من خطوة الإجمالي؟ حُذفت الأسطر كلها، فهو جديد.
    expect(lines.body.data.items[0]).toMatchObject({
      status: 'skipped', reason: 'cart_line_limit', addedQuantity: 0,
    });
    expect((await cartOf('customer2')).itemCount).toBe(50);
  });

  it('skips unpublished, archived, deleted, inactive/deleted variant, suspended seller and out of stock', async () => {
    const names = [
      'unpublished', 'archived', 'deleted', 'inactive',
      'variantDeleted', 'outOfStock', 'priceSkipped',
    ] as const;
    const products: Record<string, any> = {};
    for (const name of names) {
      products[name] = await createProduct('seller', { stock: 10 });
    }
    const suspendedProduct = await createProduct('seller2', { stock: 10 });
    const order = await createOrder([
      ...names.map((name) => ({ product: products[name], quantity: 1 })),
      { product: suspendedProduct, quantity: 1 },
    ]);
    await prisma.product.update({
      where: { id: products.unpublished.id }, data: { status: 'draft' },
    });
    await prisma.product.update({
      where: { id: products.archived.id },
      data: { status: 'draft', archivedAt: new Date() },
    });
    await prisma.product.update({
      where: { id: products.deleted.id }, data: { deletedAt: new Date() },
    });
    await prisma.productVariant.update({
      where: { id: products.inactive.variants[0].id },
      data: { isActive: false },
    });
    await prisma.productVariant.update({
      where: { id: products.variantDeleted.variants[0].id },
      data: { deletedAt: new Date() },
    });
    await prisma.productVariant.update({
      where: { id: products.outOfStock.variants[0].id }, data: { stock: 0 },
    });
    // متخطّى بسعر متغير: غير منشور وسعره ارتفع، يُعلن التغير.
    await prisma.product.update({
      where: { id: products.priceSkipped.id },
      data: { status: 'draft', priceYer: 15000 },
    });
    const seller2Row = await prisma.product.findUniqueOrThrow({
      where: { id: suspendedProduct.id }, select: { sellerId: true },
    });
    await prisma.seller.update({
      where: { id: seller2Row.sellerId }, data: { status: 'suspended' },
    });

    const res = await reorder(order.id).expect(200);
    const byProduct = new Map<string, any>(
      res.body.data.items.map((i: any) => [i.productId, i]),
    );
    expect(byProduct.get(products.unpublished.id).reason).toBe('product_unpublished');
    expect(byProduct.get(products.archived.id).reason).toBe('product_archived');
    expect(byProduct.get(products.deleted.id).reason).toBe('product_deleted');
    expect(byProduct.get(products.inactive.id).reason).toBe('variant_inactive');
    expect(byProduct.get(products.variantDeleted.id).reason).toBe('variant_deleted');
    expect(byProduct.get(products.outOfStock.id).reason).toBe('out_of_stock');
    expect(byProduct.get(suspendedProduct.id).reason).toBe('seller_suspended');
    const priceSkipped = byProduct.get(products.priceSkipped.id);
    expect(priceSkipped).toMatchObject({
      status: 'skipped', previousUnitPriceYer: 10000,
      currentUnitPriceYer: 15000, priceChanged: true,
    });
    expect(res.body.data.summary).toMatchObject({
      requestedLines: 8, addedLines: 0, skippedLines: 8, addedUnits: 0,
    });
    expect((await cartOf()).itemCount).toBe(0);
  });

  it('temporary closure warns but still adds; checkout stays blocked', async () => {
    const product = await createProduct('seller', { stock: 10 });
    const order = await createOrder([{ product, quantity: 2 }]);
    await http().post('/seller/store-closure').set(as('seller')).send({
      endsAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
      messageAr: 'إجازة قصيرة',
    }).expect(201);
    const res = await reorder(order.id).expect(200);
    const item = res.body.data.items[0];
    expect(item).toMatchObject({ status: 'added', addedQuantity: 2 });
    expect(item.sellerClosure.state).toBe('active');
    expect(item.warnings.map((w: any) => w.code))
      .toContain('SELLER_TEMPORARILY_CLOSED');
    expect(res.body.data.cart.canCheckout).toBe(false);
    expect(res.body.data.cart.totalQuantity).toBe(2);
  });

  it('isolates customers and roles and validates the body', async () => {
    const product = await createProduct();
    const order = await createOrder([{ product, quantity: 1 }]);
    await reorder(order.id, {}, 'customer2').expect(404);
    await reorder(order.id, {}, 'seller').expect(403);
    await reorder(order.id, {}, 'admin').expect(403);
    await reorder(order.id, {}, 'driver').expect(403);
    await http().post(`/orders/${order.id}/reorder`).send({}).expect(401);
    await reorder('no-such-order').expect(404);
    const unknown = await reorder(order.id, { quantity: 5 });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('UNKNOWN_FIELD');
    const badKey = await reorder(order.id, { idempotencyKey: 'short' });
    expect(badKey.status).toBe(400);
    expect(badKey.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
    expect((await cartOf()).itemCount).toBe(0);
    expect(await prisma.orderReorderOperation.count()).toBe(0);
  });

  it('idempotency key replays original result; different order conflicts', async () => {
    const product = await createProduct('seller', { stock: 20 });
    const order = await createOrder([{ product, quantity: 2 }]);
    const order2 = await createOrder([{ product, quantity: 1 }]);
    const first = await reorder(order.id, { idempotencyKey: 'b57-key-0001' })
      .expect(200);
    expect(first.body.data.replayed).toBe(false);
    const replay = await reorder(order.id, { idempotencyKey: 'b57-key-0001' })
      .expect(200);
    expect(replay.body.data.replayed).toBe(true);
    expect(replay.body.data.items).toEqual(first.body.data.items);
    expect(replay.body.data.summary).toEqual(first.body.data.summary);
    expect((await cartOf()).totalQuantity).toBe(2);
    expect(await prisma.orderReorderOperation.count()).toBe(1);
    const conflict = await reorder(order2.id, { idempotencyKey: 'b57-key-0001' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('REORDER_IDEMPOTENCY_CONFLICT');
    expect((await cartOf()).totalQuantity).toBe(2);
    // بلا مفتاح: إعادة صريحة جديدة تضيف من جديد.
    await reorder(order.id).expect(200);
    expect((await cartOf()).totalQuantity).toBe(4);
  });

  it('concurrent same key applies once; two keys respect stock cap', async () => {
    const product = await createProduct('seller', { stock: 20 });
    const order = await createOrder([{ product, quantity: 3 }]);
    const [a, b] = await Promise.all([
      reorder(order.id, { idempotencyKey: 'b57-race-key-01' }),
      reorder(order.id, { idempotencyKey: 'b57-race-key-01' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.replayed, b.body.data.replayed].sort())
      .toEqual([false, true]);
    expect((await cartOf()).totalQuantity).toBe(3);
    expect(await prisma.orderReorderOperation.count()).toBe(1);

    // مفتاحان ومخزون متبقٍّ 3 وطلب 4: مجموع الإضافة لا يتجاوز 3.
    const scarce = await createProduct('seller', { stock: 7 });
    const scarceOrder = await createOrder(
      [{ product: scarce, quantity: 4 }], 'customer2',
    );
    const [c, d] = await Promise.all([
      reorder(scarceOrder.id, { idempotencyKey: 'b57-race-key-02' }, 'customer2'),
      reorder(scarceOrder.id, { idempotencyKey: 'b57-race-key-03' }, 'customer2'),
    ]);
    expect([c.status, d.status]).toEqual([200, 200]);
    const added = [c, d]
      .map((r) => r.body.data.items[0].addedQuantity as number)
      .sort((x, y) => x - y);
    expect(added).toEqual([0, 3]);
    const cart2 = await cartOf('customer2');
    expect(cart2.items.find((i: any) => i.productId === scarce.id).quantity)
      .toBe(3);
    expect((await prisma.productVariant.findUniqueOrThrow({
      where: { id: scarce.variants[0].id },
    })).stock).toBe(3);
  });

  it('mid-transaction failure rolls back cart and operation; retry succeeds once', async () => {
    const product = await createProduct('seller', { stock: 20 });
    const order = await createOrder([{ product, quantity: 2 }]);
    await http().post('/cart/items').set(as('customer'))
      .send({ productId: product.id, variantId: product.variants[0].id, quantity: 1 })
      .expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b57_fail_reorder() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b57 injected reorder failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b57_fail_reorder_trigger
      BEFORE INSERT ON "order_reorder_operations"
      FOR EACH ROW EXECUTE FUNCTION b57_fail_reorder()`);
    try {
      const res = await reorder(order.id, { idempotencyKey: 'b57-fail-key-01' });
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect((await cartOf()).totalQuantity).toBe(1);
      expect(await prisma.orderReorderOperation.count()).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b57_fail_reorder_trigger ON "order_reorder_operations"',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b57_fail_reorder()');
    }
    const retry = await reorder(order.id, { idempotencyKey: 'b57-fail-key-01' })
      .expect(200);
    expect(retry.body.data.replayed).toBe(false);
    expect(retry.body.data.items[0].addedQuantity).toBe(2);
    expect((await cartOf()).totalQuantity).toBe(3);
    expect(await prisma.orderReorderOperation.count()).toBe(1);
  });
});
