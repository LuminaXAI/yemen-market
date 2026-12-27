import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { requiredPermission } from '../src/auth/permissions';
import { ORDERS_REPOSITORY, OrdersRepository } from '../src/orders/orders.repository';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 55: إغلاق متجر البائع المؤقت ضد PostgreSQL معزول —
 * ضبط فوري/مجدول وإلغاء وإنهاء مبكر وانتهاء مشتق، تحقق وعزل
 * وعدم تكرار وتزامن ضبطين، فرض إتمام سلة ومباشر بلا أثر على
 * مخزون/كوبون/محفظة/نقاط/طلب، سباق إغلاق/إتمام باتجاهين
 * حتميين بقفل صف البائع، حقن فشل منتصف معاملة، طلب قائم لا
 * يتأثر، وعرض عام بلا إخفاء منتجات.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  seller2: '770000006', admin: '770000004',
};
const SELLER_ID = 'seller-alnoor-demo';
const SELLER2_ID = 'seller-aden-demo';
const HOUR = 60 * 60_000;

describe('Seller temporary store closure (batch 55)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let ordersRepo: OrdersRepository;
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
    ordersRepo = moduleRef.get(ORDERS_REPOSITORY);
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
  async function createProduct(role = 'seller', priceYer = 20000, stock = 5) {
    seq++;
    const sku = `B55-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج إغلاق ${seq}`,
      nameEn: `Closure Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer, status: 'published', lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
        priceDeltaYer: 0, stock, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }

  async function closeNow(role = 'seller', hours = 48, extra: object = {}) {
    const res = await http().post('/seller/store-closure').set(as(role)).send({
      endsAt: new Date(Date.now() + hours * HOUR).toISOString(),
      messageAr: 'إجازة قصيرة، نعود قريباً',
      messageEn: 'Short break, back soon',
      ...extra,
    }).expect(201);
    return res.body.data;
  }

  async function address() {
    const res = await http().post('/customer/addresses').set(as('customer')).send({
      recipientName: 'عميل اختبار', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      street: 'شارع التحرير، عمارة 5',
    }).expect(201);
    return res.body.data;
  }

  function directOrder(product: any, extra: object = {}) {
    return http().post('/orders').set(as('customer')).send({
      customerName: 'عميل اختبار', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، عمارة 5',
      items: [{ productId: product.id, variantId: product.variants[0].id, quantity: 1 }],
      paymentMethod: 'cod', ...extra,
    });
  }

  async function stockOf(product: any): Promise<number> {
    const row = await prisma.productVariant.findUniqueOrThrow({
      where: { id: product.variants[0].id },
    });
    return row.stock;
  }

  it('immediate closure is public everywhere without hiding products, audited and notified', async () => {
    const product = await createProduct();
    const created = await closeNow();
    expect(created.closure.state).toBe('active');
    expect(created.current.id).toBe(created.closure.id);
    expect(created.timezone).toBe('Asia/Aden');

    const sellers = await http().get('/catalog/sellers').expect(200);
    const seller = sellers.body.data.find((s: any) => s.id === SELLER_ID);
    expect(seller.closure.state).toBe('active');
    expect(seller.closure.messageAr).toContain('إجازة قصيرة');
    expect(seller.closure.messageEn).toContain('Short break');

    const storefront = await http()
      .get(`/catalog/sellers/${seller.slug ?? SELLER_ID}`).expect(200);
    expect(storefront.body.data.seller.closure.state).toBe('active');
    expect(storefront.body.data.productCount).toBeGreaterThan(0);

    const search = await http()
      .get(`/catalog/products?sellerId=${SELLER_ID}&pageSize=50`).expect(200);
    const card = search.body.data.find((p: any) => p.id === product.id);
    expect(card).toBeTruthy();
    expect(card.sellerClosure.state).toBe('active');

    const detail = await http().get(`/catalog/products/${product.id}`).expect(200);
    expect(detail.body.data.sellerClosure.state).toBe('active');
    expect(detail.body.data.seller.closure.state).toBe('active');

    const suggest = await http()
      .get(`/catalog/suggest?q=${encodeURIComponent('Closure Product')}`).expect(200);
    const hit = suggest.body.data.find((s: any) => s.id === product.id);
    expect(hit?.closure?.state).toBe('active');

    // تدقيق خاص + موحد + إشعار Outbox داخلي بلا FCM مدّعى.
    expect(await prisma.sellerClosureAuditLog.count({
      where: { closureId: created.closure.id, action: 'created' },
    })).toBe(1);
    const unified = await http()
      .get('/admin/audit?source=seller_closure&pageSize=50')
      .set(as('admin')).expect(200);
    expect(JSON.stringify(unified.body)).toContain('created');
    const outbox = await prisma.outboxEvent.findMany({
      where: { aggregateType: 'seller_closure', aggregateId: created.closure.id },
    });
    // الدفعة 79: إشعار إنشاء للبائع + إشعار بدء فوري للإدارة.
    expect(outbox.length).toBe(2);
    expect(outbox.map((o) => o.eventType).sort()).toEqual([
      'seller_closure_created', 'seller_closure_started',
    ]);
    expect((outbox[0].payload as any).fcmStatus).toBe('not_configured');
    expect((outbox[0].payload as any).channel).toBe('in_app');

    // إدارة تقرأ بصلاحية مصنفة؛ عميل وبائع لا يصلان لمسار الإدارة.
    expect(requiredPermission('GET', '/admin/sellers/x/store-closure'))
      .toEqual({ permission: 'sellers:read', shared: false });
    const adminView = await http()
      .get(`/admin/sellers/${SELLER_ID}/store-closure`).set(as('admin')).expect(200);
    expect(adminView.body.data.current.state).toBe('active');
    await http().get(`/admin/sellers/${SELLER_ID}/store-closure`)
      .set(as('customer')).expect(403);
    await http().get('/seller/store-closure').set(as('customer')).expect(403);

    // عزل: بائع آخر لا يرى إغلاقاً ولا يلغي إغلاق غيره (404).
    const other = await http().get('/seller/store-closure').set(as('seller2')).expect(200);
    expect(other.body.data.current).toBeNull();
    await http().post(`/seller/store-closure/${created.closure.id}/end`)
      .set(as('seller2')).send({}).expect(404);
    expect(await prisma.sellerClosure.count({ where: { sellerId: SELLER2_ID } })).toBe(0);
  });

  it('scheduled closure does not block checkout, validates input, cancels idempotently with history kept', async () => {
    const product = await createProduct();
    const start = new Date(Date.now() + 24 * HOUR);
    const end = new Date(Date.now() + 72 * HOUR);
    const created = (await http().post('/seller/store-closure').set(as('seller')).send({
      startsAt: start.toISOString(), endsAt: end.toISOString(),
      messageAr: '  <b>إجازة</b>   العيد  ', messageEn: '',
    }).expect(201)).body.data;
    expect(created.closure.state).toBe('scheduled');
    expect(created.closure.messageAr).toBe('إجازة العيد');
    expect(created.closure.messageEn).toBeNull();

    // مجدول لا يمنع طلباً الآن.
    await directOrder(product).expect(201);
    expect(await stockOf(product)).toBe(4);

    // تداخل مع القائم مرفوض.
    const overlap = await http().post('/seller/store-closure').set(as('seller')).send({
      startsAt: new Date(Date.now() + 30 * HOUR).toISOString(),
      endsAt: new Date(Date.now() + 90 * HOUR).toISOString(),
    }).expect(409);
    expect(overlap.body.code).toBe('STORE_CLOSURE_OVERLAP');

    // تحقق: ماضٍ، قصير جداً، بعيد جداً، رسالة طويلة، حقل غريب.
    const invalid: Array<[object, string]> = [
      [{ startsAt: new Date(Date.now() - 2 * HOUR).toISOString(), endsAt: end.toISOString() }, 'STORE_CLOSURE_START_IN_PAST'],
      [{ endsAt: new Date(Date.now() + 5 * 60_000).toISOString() }, 'STORE_CLOSURE_DURATION_INVALID'],
      [{ startsAt: new Date(Date.now() + 100 * 24 * HOUR).toISOString(), endsAt: new Date(Date.now() + 101 * 24 * HOUR).toISOString() }, 'STORE_CLOSURE_TOO_FAR_AHEAD'],
      [{ endsAt: end.toISOString(), messageAr: 'x'.repeat(301) }, 'STORE_CLOSURE_MESSAGE_TOO_LONG'],
      [{ endsAt: end.toISOString(), sellerId: SELLER2_ID }, 'UNKNOWN_FIELD'],
      [{}, 'STORE_CLOSURE_END_REQUIRED'],
    ];
    for (const [body, code] of invalid) {
      const res = await http().post('/seller/store-closure').set(as('seller'))
        .send(body).expect(400);
      expect(res.body.code).toBe(code);
    }

    // إنهاء مجدول قبل بدايته مرفوض؛ الإلغاء يعمل ويُعاد بلا أثر ثانٍ.
    await http().post(`/seller/store-closure/${created.closure.id}/end`)
      .set(as('seller')).send({}).expect(409);
    const cancelled = (await http()
      .post(`/seller/store-closure/${created.closure.id}/cancel`)
      .set(as('seller')).send({ expectedVersion: 0 }).expect(200)).body.data;
    expect(cancelled.closure.state).toBe('cancelled');
    expect(cancelled.current).toBeNull();
    const replay = (await http()
      .post(`/seller/store-closure/${created.closure.id}/cancel`)
      .set(as('seller')).send({}).expect(200)).body.data;
    expect(replay.closure.replayed).toBe(true);
    expect(replay.closures).toHaveLength(1); // التاريخ محفوظ لا محذوف
    expect(await prisma.sellerClosureAuditLog.count({
      where: { closureId: created.closure.id },
    })).toBe(2);
  });

  it('derived expiry reopens automatically and early end reopens now, with version guard', async () => {
    const product = await createProduct();
    // إغلاق منتهٍ طبيعياً (مُدخل تاريخياً): مشتق ended ولا يمنع.
    await prisma.sellerClosure.create({
      data: {
        id: randomUUID(), sellerId: SELLER_ID,
        startsAt: new Date(Date.now() - 3 * HOUR),
        endsAt: new Date(Date.now() - HOUR),
        createdByUserId: 'user-demo-seller',
      },
    });
    const view = await http().get('/seller/store-closure').set(as('seller')).expect(200);
    expect(view.body.data.current).toBeNull();
    expect(view.body.data.closures[0].state).toBe('ended');
    await directOrder(product).expect(201);

    const created = await closeNow();
    await directOrder(product).expect(409);
    // إصدار قديم مرفوض، ثم إنهاء مبكر بالإصدار الصحيح يفتح فوراً.
    const stale = await http().post(`/seller/store-closure/${created.closure.id}/end`)
      .set(as('seller')).send({ expectedVersion: 99 }).expect(409);
    expect(stale.body.code).toBe('STORE_CLOSURE_VERSION_CONFLICT');
    const ended = (await http().post(`/seller/store-closure/${created.closure.id}/end`)
      .set(as('seller')).send({ expectedVersion: 0 }).expect(200)).body.data;
    expect(ended.closure.state).toBe('ended');
    expect(ended.closure.version).toBe(1);
    expect(ended.current).toBeNull();
    const replay = (await http().post(`/seller/store-closure/${created.closure.id}/end`)
      .set(as('seller')).send({}).expect(200)).body.data;
    expect(replay.closure.replayed).toBe(true);
    await directOrder(product).expect(201);
    expect(await stockOf(product)).toBe(3);
  });

  it('idempotency replay and concurrent overlapping sets produce exactly one closure', async () => {
    const endsAt = new Date(Date.now() + 48 * HOUR).toISOString();
    const body = { endsAt, messageAr: 'إجازة', idempotencyKey: 'b55-close-key-1' };
    const first = await http().post('/seller/store-closure').set(as('seller'))
      .send(body).expect(201);
    const replay = await http().post('/seller/store-closure').set(as('seller'))
      .send(body).expect(201);
    expect(replay.body.data.closure.id).toBe(first.body.data.closure.id);
    expect(replay.body.data.closure.replayed).toBe(true);
    expect(await prisma.sellerClosure.count()).toBe(1);
    // إنشاء للبائع وبدء فوري للإدارة (79)، بلا ثالث عند الإعادة.
    expect(await prisma.outboxEvent.count({
      where: { aggregateType: 'seller_closure' },
    })).toBe(2);
    const reused = await http().post('/seller/store-closure').set(as('seller')).send({
      endsAt: new Date(Date.now() + 96 * HOUR).toISOString(),
      idempotencyKey: 'b55-close-key-1',
    }).expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // ضبطان متزامنان متداخلان بمفتاحين مختلفين لبائع آخر: واحد فقط.
    const mk = (key: string) => http().post('/seller/store-closure')
      .set(as('seller2')).send({ endsAt, idempotencyKey: key });
    const [a, b] = await Promise.all([mk('b55-race-key-a'), mk('b55-race-key-b')]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.sellerClosure.count({ where: { sellerId: SELLER2_ID } })).toBe(1);
  });

  it('cart checkout is rejected atomically: no stock, coupon, wallet, points or order effects', async () => {
    const product = await createProduct('seller', 20000, 5);
    const addr = await address();
    await http().post('/cart/items').set(as('customer')).send({
      productId: product.id, variantId: product.variants[0].id, quantity: 1,
    }).expect(201);
    await closeNow();

    const cart = await http().get('/cart').set(as('customer')).expect(200);
    expect(cart.body.data.canCheckout).toBe(false);
    expect(cart.body.data.closedSellers).toHaveLength(1);
    expect(cart.body.data.closedSellers[0].sellerId).toBe(SELLER_ID);
    expect(cart.body.data.items[0].sellerClosure.state).toBe('active');
    expect(cart.body.data.items[0].warnings.map((w: any) => w.code))
      .toContain('SELLER_TEMPORARILY_CLOSED');
    expect(cart.body.data.checkoutBlockers.map((x: any) => x.code))
      .toContain('SELLER_TEMPORARILY_CLOSED');

    const res = await http().post('/checkout').set(as('customer')).send({
      addressId: addr.id, couponCode: 'FIRST10',
      loyaltyPointsToRedeem: 10, walletAmountYer: 1000,
    }).expect(409);
    expect(res.body.code).toBe('SELLER_TEMPORARILY_CLOSED');
    expect(res.body.messageAr).toContain('مغلق مؤقتاً');
    expect(res.body.messageEn).toContain('temporarily closed');
    expect(res.body.closedSellers[0].sellerId).toBe(SELLER_ID);
    expect(res.body.closedSellers[0].endsAt).toBeTruthy();

    expect(await stockOf(product)).toBe(5);
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.couponRedemption.count()).toBe(0);
    expect(await prisma.loyaltyLedgerEntry.count()).toBe(0);
    expect(await prisma.walletLedgerEntry.count()).toBe(0);
    expect(await prisma.cartItem.count()).toBe(1); // السلة باقية
  });

  it('direct order rejected while closed; existing order lifecycle is unaffected', async () => {
    const product = await createProduct();
    const order = (await directOrder(product).expect(201)).body.data;
    expect(await stockOf(product)).toBe(4);
    await closeNow();

    const rejected = await directOrder(product).expect(409);
    expect(rejected.body.code).toBe('SELLER_TEMPORARILY_CLOSED');
    expect(await stockOf(product)).toBe(4);
    expect(await prisma.order.count()).toBe(1);

    // طلب قائم: البائع يؤكد ويجهّز أثناء الإغلاق بلا منع.
    await http().patch(`/orders/${order.id}/status`).set(as('seller'))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(as('seller'))
      .send({ status: 'preparing' }).expect(200);
    const read = await http().get(`/orders/${order.id}`).set(as('customer')).expect(200);
    expect(read.body.data.status).toBe('preparing');
  });

  it('multi-seller cart is rejected naming only the closed seller, with no stock change', async () => {
    const p1 = await createProduct('seller', 20000, 5);
    const p2 = await createProduct('seller2', 20000, 7);
    const addr = await address();
    for (const p of [p1, p2]) {
      await http().post('/cart/items').set(as('customer')).send({
        productId: p.id, variantId: p.variants[0].id, quantity: 1,
      }).expect(201);
    }
    await closeNow('seller2');
    const res = await http().post('/checkout').set(as('customer'))
      .send({ addressId: addr.id }).expect(409);
    expect(res.body.code).toBe('SELLER_TEMPORARILY_CLOSED');
    expect(res.body.closedSellers.map((s: any) => s.sellerId)).toEqual([SELLER2_ID]);
    expect(await stockOf(p1)).toBe(5);
    expect(await stockOf(p2)).toBe(7);
    expect(await prisma.order.count()).toBe(0);
  });

  it('race closure-first: checkout waits on seller row lock then sees committed closure', async () => {
    const product = await createProduct();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => { locked = resolve; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "sellers" WHERE "id" = ${SELLER_ID} FOR UPDATE`;
      await tx.sellerClosure.create({
        data: {
          id: randomUUID(), sellerId: SELLER_ID,
          startsAt: new Date(Date.now() - HOUR),
          endsAt: new Date(Date.now() + 48 * HOUR),
          createdByUserId: 'user-demo-seller',
        },
      });
      locked();
      await gate;
    }, { timeout: 30_000 });
    await lockedPromise;
    let settled = false;
    const checkoutPromise = directOrder(product).then((res) => {
      settled = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false); // منتظر قفل صف البائع
    release();
    await holder;
    const res = await checkoutPromise;
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SELLER_TEMPORARILY_CLOSED');
    expect(await prisma.order.count()).toBe(0);
    expect(await stockOf(product)).toBe(5);
  });

  it('race checkout-first: closure waits for in-flight order, then applies to next orders', async () => {
    const product = await createProduct();
    let closurePromise: Promise<any> | undefined;
    let closureSettled = false;
    const result = await ordersRepo.createOrderAtomically({
      actor: { userId: 'user-demo-customer', role: 'customer' },
      customerName: 'عميل اختبار', phone: '+967771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [{ productId: product.id, variantId: product.variants[0].id, quantity: 1 }],
      discountYer: 0, paymentMethod: 'cod', nowMs: Date.now(),
      testHooks: {
        afterStockReserved: async () => {
          // الإتمام يحمل قفل صف البائع الآن؛ ضبط الإغلاق يجب أن ينتظر.
          closurePromise = http().post('/seller/store-closure').set(as('seller'))
            .send({ endsAt: new Date(Date.now() + 48 * HOUR).toISOString() })
            .then((res) => { closureSettled = true; return res; });
          await new Promise((resolve) => setTimeout(resolve, 500));
          expect(closureSettled).toBe(false);
          expect(await prisma.sellerClosure.count()).toBe(0);
        },
      },
    });
    expect(result.kind).toBe('created');
    const closureRes = await closurePromise;
    expect(closureRes.status).toBe(201);
    expect(await prisma.order.count()).toBe(1);
    // الطلب التالي بعد التزام الإغلاق مرفوض.
    await directOrder(product).expect(409);
    expect(await prisma.order.count()).toBe(1);
  });

  it('mid-transaction failure rolls back closure, audit and outbox; retry with same key succeeds once', async () => {
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b55_fail_closure_audit() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b55 injected audit failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b55_fail_closure_audit_trigger
      BEFORE INSERT ON "seller_closure_audit_log"
      FOR EACH ROW EXECUTE FUNCTION b55_fail_closure_audit()`);
    const body = {
      endsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
      idempotencyKey: 'b55-fail-key-1',
    };
    try {
      const res = await http().post('/seller/store-closure').set(as('seller')).send(body);
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.sellerClosure.count()).toBe(0);
      expect(await prisma.sellerClosureAuditLog.count()).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { aggregateType: 'seller_closure' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b55_fail_closure_audit_trigger ON "seller_closure_audit_log"',
      );
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b55_fail_closure_audit()',
      );
    }
    const retry = await http().post('/seller/store-closure').set(as('seller'))
      .send(body).expect(201);
    expect(retry.body.data.closure.state).toBe('active');
    expect(await prisma.sellerClosure.count()).toBe(1);
  });
});
