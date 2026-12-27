import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  ORDERS_REPOSITORY,
  OrderTxTestHooks,
  OrdersRepository,
} from '../src/orders/orders.repository';
import { PrismaOrdersRepository } from '../src/orders/prisma-orders.repository';

/**
 * DB-5: الطلبات والإتمام في PostgreSQL بمعاملة واحدة ضد قاعدة حقيقية.
 * تعمل ضد قاعدة PostgreSQL اختبار معزولة مُرحَّلة ومزروعة
 * (test/global-setup.js + setup-test-db.js) — DB-7.
 * تشمل حقن فشل بعد كل خطوة حساسة، وقطع اتصال قاعدة فعلي منتصف
 * المعاملة على اتصال اختبار مخصص، وتزامن آخر قطعة والمفتاح والترقيم
 * والإلغاء. كل اختبار بعميل/منتج خاص والتنظيف في afterAll.
 */

const RUN = randomUUID().slice(0, 8).toUpperCase();

describe('Orders/checkout transaction in PostgreSQL (DB-5)', () => {
  jest.setTimeout(60_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: OrdersRepository;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
  const customerIds: string[] = [];
  const productIds: string[] = [];
  let phoneSeq = 0;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    await prisma.otpChallenge.deleteMany({ where: { phone: `+967${phone}` } });
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function newCustomer(): Promise<{ token: string; id: string }> {
    phoneSeq += 1;
    const phone = `7${String(
      10000000 + ((phoneSeq * 7919 + parseInt(RUN.slice(0, 6), 16)) % 89999999),
    )}`;
    const token = await login(phone);
    const me = await http().get('/auth/me').set(bearer(token)).expect(200);
    customerIds.push(me.body.data.id);
    return { token, id: me.body.data.id as string };
  }

  async function createProduct(
    options: { priceYer?: number; stock?: number } = {},
  ) {
    const sku = `DB5-${RUN}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send({
        sku,
        categoryId: 'cat-coffee-honey',
        nameAr: 'منتج اختبار DB-5',
        nameEn: 'DB-5 Test Product',
        descriptionAr: 'منتج اختبار طلبات ومعاملة',
        priceYer: options.priceYer ?? 20000,
        status: 'published',
        variants: [
          {
            sku: `${sku}-V0`,
            nameAr: 'متغير أساسي',
            nameEn: 'Base variant',
            priceDeltaYer: 0,
            stock: options.stock ?? 50,
            attributes: {},
          },
        ],
        tags: ['db5'],
        images: [{ storageKey: 'products/db5/test.jpg', altAr: 'اختبار' }],
      })
      .expect(201);
    productIds.push(res.body.data.id);
    return res.body.data;
  }

  async function createAddress(token: string) {
    const res = await http()
      .post('/customer/addresses')
      .set(bearer(token))
      .send({
        label: 'المنزل',
        recipientName: 'عميل اختبار',
        phone: '771234567',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        neighborhood: 'حي الجامعة',
        street: 'شارع التحرير، عمارة 5',
        landmark: 'قرب الجامعة',
      })
      .expect(201);
    return res.body.data;
  }

  function directPayload(productId: string, variantId: string, quantity = 1) {
    return {
      customerName: 'عميل اختبار',
      phone: '771234567',
      governorateCode: 'sanaa-city',
      districtCode: 'al-tahrir',
      address: 'شارع التحرير، عمارة 5',
      items: [{ productId, variantId, quantity }],
      paymentMethod: 'cod',
    };
  }

  function checkoutFingerprint(addressId: string, couponCode?: string) {
    return createHash('sha256')
      .update(JSON.stringify({ addressId, couponCode }))
      .digest('hex');
  }

  async function stockOf(variantId: string): Promise<number> {
    const row = await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId },
      select: { stock: true },
    });
    return row.stock;
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
    repository = moduleRef.get(ORDERS_REPOSITORY);
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    adminToken = await login('770000004');
  });

  afterAll(async () => {
    for (const customerId of customerIds) {
      await prisma.couponAuditLog.deleteMany({ where: { customerId } });
      await prisma.couponRedemption.deleteMany({ where: { customerId } });
      await prisma.idempotencyKey.deleteMany({ where: { customerId } });
      // الدفعة 44: فرعيات/فواتير الطلب Restrict حمايةً للتاريخ
      // المالي؛ تنظيف الاختبار يحذفها صراحة قبل الطلب.
      const batch44Orders = await prisma.order.findMany({
        where: { customerId }, select: { id: true },
      });
      const batch44OrderIds = batch44Orders.map((o) => o.id);
      await prisma.invoiceAuditLog.deleteMany({
        where: { invoice: { orderId: { in: batch44OrderIds } } },
      });
      await prisma.creditNote.deleteMany({
        where: { invoice: { orderId: { in: batch44OrderIds } } },
      });
      await prisma.invoiceLine.deleteMany({
        where: { invoice: { orderId: { in: batch44OrderIds } } },
      });
      await prisma.invoice.deleteMany({
        where: { orderId: { in: batch44OrderIds } },
      });
      await prisma.orderItem.updateMany({
        where: { orderId: { in: batch44OrderIds } },
        data: { suborderId: null },
      });
      await prisma.sellerSuborder.deleteMany({
        where: { orderId: { in: batch44OrderIds } },
      });
      await prisma.order.deleteMany({ where: { customerId } });
      await prisma.customerAddress.deleteMany({ where: { customerId } });
      await prisma.cartItem.deleteMany({ where: { customerId } });
      await prisma.cart.deleteMany({ where: { customerId } });
      await prisma.user.deleteMany({ where: { id: customerId } });
    }
    for (const id of productIds) {
      await prisma.cartItem.deleteMany({ where: { productId: id } });
      await prisma.orderItem.deleteMany({ where: { productId: id } });
      await prisma.stockMovement.deleteMany({ where: { productId: id } });
      await prisma.productImageAuditLog.deleteMany({ where: { productId: id } });
      await prisma.productImage.deleteMany({ where: { productId: id } });
      await prisma.product.deleteMany({ where: { id } });
    }
    await app.close();
  });

  it('direct order persists with snapshots, audit, stock movement and counter number', async () => {
    const customer = await newCustomer();
    const other = await newCustomer();
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];

    const res = await http()
      .post('/orders')
      .set(bearer(customer.token))
      .send(directPayload(product.id, variant.id, 2))
      .expect(201);
    const order = res.body.data;
    expect(order.orderNumber).toMatch(/^YM-\d{8}-\d{4,}$/);
    expect(order).toMatchObject({
      customerId: customer.id,
      status: 'pending_confirmation',
      subtotalYer: 40000,
      discountYer: 0,
      deliveryFeeYer: 1000,
      totalYer: 41000,
      currency: 'YER',
    });
    expect(order.items[0]).toMatchObject({
      productId: product.id,
      variantId: variant.id,
      sellerId: 'seller-alnoor-demo',
      productNameAr: 'منتج اختبار DB-5',
      quantity: 2,
      unitPriceYer: 20000,
      lineTotalYer: 40000,
    });
    expect(order.auditLog).toHaveLength(1);
    expect(order.auditLog[0]).toMatchObject({
      action: 'created',
      actorUserId: customer.id,
      fromStatus: null,
      toStatus: 'pending_confirmation',
    });
    expect(await stockOf(variant.id)).toBe(8);

    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { items: true, auditLogs: true },
    });
    expect(row.items[0].sellerNameAr).toBeTruthy();
    expect(row.auditLogs).toHaveLength(1);
    const movements = await prisma.stockMovement.findMany({
      where: { referenceType: 'order', referenceId: order.id, type: 'reserve' },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0].quantityDelta).toBe(-2);
    const day = order.orderNumber.slice(3, 11);
    const counter = await prisma.orderNumberCounter.findUniqueOrThrow({
      where: { day },
    });
    expect(counter.lastValue).toBeGreaterThanOrEqual(
      Number(order.orderNumber.slice(12)),
    );

    // عزل: عميل آخر لا يرى الطلب، وقائمته فارغة منه
    await http().get(`/orders/${order.id}`).set(bearer(other.token)).expect(404);
    const mine = await http().get('/orders').set(bearer(customer.token)).expect(200);
    expect(mine.body.data.map((o: any) => o.id)).toContain(order.id);
  });

  it('checkout is one transaction: order, coupon FK, key FK, cart cleared, snapshots', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    await http()
      .post('/cart/items')
      .set(bearer(customer.token))
      .send({ productId: product.id, variantId: variant.id, quantity: 1 })
      .expect(201);
    const key = `db5-${RUN.toLowerCase()}-atomic`;

    const res = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(201);
    const order = res.body.data;
    expect(order).toMatchObject({
      subtotalYer: 20000,
      discountYer: 2000,
      couponCode: 'FIRST10',
      deliveryFeeYer: 1000,
      totalYer: 19000,
    });
    expect(order.addressSnapshot).toMatchObject({
      addressId: address.id,
      recipientName: 'عميل اختبار',
      street: 'شارع التحرير، عمارة 5',
    });
    expect(await stockOf(variant.id)).toBe(9);
    expect(
      await prisma.cartItem.count({ where: { customerId: customer.id } }),
    ).toBe(0);

    const redemption = await prisma.couponRedemption.findFirstOrThrow({ where: { customerId: customer.id, couponCode: 'FIRST10' }, orderBy: { seq: 'desc' } });
    expect(redemption).toMatchObject({
      status: 'redeemed',
      orderId: order.id,
      orderNumber: order.orderNumber,
      discountYer: 2000,
    });
    const audit = await prisma.couponAuditLog.findMany({
      where: { customerId: customer.id, action: 'coupon_applied' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].orderId).toBe(order.id);
    const record = await prisma.idempotencyKey.findUniqueOrThrow({
      where: { customerId_key: { customerId: customer.id, key } },
    });
    expect(record).toMatchObject({ status: 'completed', orderId: order.id });
  });

  const hookPoints: (keyof OrderTxTestHooks)[] = [
    'afterStockReserved',
    'afterOrderCreated',
    'afterCouponRedeemed',
    'beforeCartClearAndIdempotency',
  ];
  it.each(hookPoints)(
    'failure injected at %s rolls back stock, coupon, cart, key and order',
    async (hookPoint) => {
      const customer = await newCustomer();
      const address = await createAddress(customer.token);
      const product = await createProduct({ priceYer: 20000, stock: 10 });
      const variant = product.variants[0];
      await http()
        .post('/cart/items')
        .set(bearer(customer.token))
        .send({ productId: product.id, variantId: variant.id, quantity: 2 })
        .expect(201);
      const key = `db5-${RUN.toLowerCase()}-fail-${hookPoint.toLowerCase()}`;

      await expect(
        repository.checkoutAtomically({
          actor: { userId: customer.id, role: 'customer' },
          addressId: address.id,
          couponCode: 'FIRST10',
          idempotency: {
            key,
            fingerprint: checkoutFingerprint(address.id, 'FIRST10'),
          },
          operationId: randomUUID(),
          nowMs: Date.now(),
          idempotencyCompletedTtlMs: 24 * 60 * 60_000,
          testHooks: {
            [hookPoint]: () => {
              throw new Error(`injected failure at ${hookPoint}`);
            },
          },
        }),
      ).rejects.toThrow(`injected failure at ${hookPoint}`);

      // رجوع كامل: لا طلب، لا خصم مخزون، لا كوبون، لا تفريغ، لا مفتاح
      expect(await prisma.order.count({ where: { customerId: customer.id } })).toBe(0);
      expect(await stockOf(variant.id)).toBe(10);
      expect(
        await prisma.stockMovement.count({
          where: { productId: product.id, type: 'reserve' },
        }),
      ).toBe(0);
      expect(
        await prisma.couponRedemption.count({
          where: { customerId: customer.id },
        }),
      ).toBe(0);
      expect(
        await prisma.couponAuditLog.count({
          where: { customerId: customer.id, action: 'coupon_applied' },
        }),
      ).toBe(0);
      expect(
        await prisma.cartItem.count({ where: { customerId: customer.id } }),
      ).toBe(1);
      expect(
        await prisma.idempotencyKey.count({
          where: { customerId: customer.id, key },
        }),
      ).toBe(0);

      // إعادة المحاولة بالمفتاح نفسه تنجح مرة واحدة ثم replay نفسه
      const retry = await http()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' })
        .expect(201);
      const replay = await http()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' })
        .expect(200);
      expect(replay.body.data.id).toBe(retry.body.data.id);
      expect(replay.body.meta.idempotentReplay).toBe(true);
      expect(await prisma.order.count({ where: { customerId: customer.id } })).toBe(1);
      expect(await stockOf(variant.id)).toBe(8);
      expect(
        await prisma.couponRedemption.count({
          where: { customerId: customer.id, status: 'redeemed' },
        }),
      ).toBe(1);
    },
  );

  it('database connection killed mid-checkout rolls back; retry with same key succeeds once', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    await http()
      .post('/cart/items')
      .set(bearer(customer.token))
      .send({ productId: product.id, variantId: variant.id, quantity: 1 })
      .expect(201);
    const key = `db5-${RUN.toLowerCase()}-dbkill`;

    // اتصال اختبار مخصص باسمه الخاص: قطع اتصاله وحده منتصف المعاملة
    // (قاعدة تطوير/اختبار فقط، لا يمس اتصالات التطبيق).
    const appName = `db5-fail-${RUN.toLowerCase()}`;
    const baseUrl = process.env.DATABASE_URL as string;
    const dedicated = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}application_name=${appName}`,
      }),
    });
    const dedicatedRepo = new PrismaOrdersRepository(
      dedicated as unknown as PrismaService,
    );
    try {
      await expect(
        dedicatedRepo.checkoutAtomically({
          actor: { userId: customer.id, role: 'customer' },
          addressId: address.id,
          couponCode: 'FIRST10',
          idempotency: {
            key,
            fingerprint: checkoutFingerprint(address.id, 'FIRST10'),
          },
          operationId: randomUUID(),
          nowMs: Date.now(),
          idempotencyCompletedTtlMs: 24 * 60 * 60_000,
          testHooks: {
            afterStockReserved: async () => {
              await prisma.$queryRaw`
                SELECT pg_terminate_backend(pid)
                FROM pg_stat_activity
                WHERE application_name = ${appName}
                  AND pid <> pg_backend_pid()`;
            },
          },
        }),
      ).rejects.toThrow();
    } finally {
      await dedicated.$disconnect().catch(() => undefined);
    }

    // لا أثر جزئي بعد انقطاع الاتصال منتصف المعاملة
    expect(await prisma.order.count({ where: { customerId: customer.id } })).toBe(0);
    expect(await stockOf(variant.id)).toBe(10);
    expect(
      await prisma.couponRedemption.count({ where: { customerId: customer.id } }),
    ).toBe(0);
    expect(
      await prisma.cartItem.count({ where: { customerId: customer.id } }),
    ).toBe(1);
    expect(
      await prisma.idempotencyKey.count({
        where: { customerId: customer.id, key },
      }),
    ).toBe(0);

    const retry = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(201);
    const replay = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(200);
    expect(replay.body.data.id).toBe(retry.body.data.id);
    expect(await prisma.order.count({ where: { customerId: customer.id } })).toBe(1);
    expect(await stockOf(variant.id)).toBe(9);
  });

  it('concurrent direct orders for the last unit: one wins, stock ends at zero', async () => {
    const a = await newCustomer();
    const b = await newCustomer();
    const product = await createProduct({ priceYer: 20000, stock: 1 });
    const variant = product.variants[0];

    const [ra, rb] = await Promise.all([
      http().post('/orders').set(bearer(a.token)).send(directPayload(product.id, variant.id)),
      http().post('/orders').set(bearer(b.token)).send(directPayload(product.id, variant.id)),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    const loser = ra.status === 409 ? ra : rb;
    expect(loser.body.code).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(variant.id)).toBe(0);
    expect(
      await prisma.stockMovement.count({
        where: { productId: product.id, type: 'reserve' },
      }),
    ).toBe(1);
    expect(
      await prisma.orderItem.count({ where: { productId: product.id } }),
    ).toBe(1);
  });

  it('concurrent checkouts for the last unit: one wins, loser cart preserved', async () => {
    const a = await newCustomer();
    const b = await newCustomer();
    const addressA = await createAddress(a.token);
    const addressB = await createAddress(b.token);
    const product = await createProduct({ priceYer: 20000, stock: 1 });
    const variant = product.variants[0];
    for (const customer of [a, b]) {
      await http()
        .post('/cart/items')
        .set(bearer(customer.token))
        .send({ productId: product.id, variantId: variant.id, quantity: 1 })
        .expect(201);
    }

    const [ra, rb] = await Promise.all([
      http().post('/checkout').set(bearer(a.token)).send({ addressId: addressA.id }),
      http().post('/checkout').set(bearer(b.token)).send({ addressId: addressB.id }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    const loser = ra.status === 409 ? ra : rb;
    expect(loser.body.code).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(variant.id)).toBe(0);
    expect(
      await prisma.stockMovement.count({
        where: { productId: product.id, type: 'reserve' },
      }),
    ).toBe(1);
    expect(
      await prisma.orderItem.count({ where: { productId: product.id } }),
    ).toBe(1);
    const loserCustomer = ra.status === 409 ? a : b;
    expect(
      await prisma.cartItem.count({ where: { customerId: loserCustomer.id } }),
    ).toBe(1);
  });

  it('same idempotency key concurrent, replayed and reused with different body', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    await http()
      .post('/cart/items')
      .set(bearer(customer.token))
      .send({ productId: product.id, variantId: variant.id, quantity: 2 })
      .expect(201);
    const key = `db5-${RUN.toLowerCase()}-samekey`;
    const send = () =>
      http()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' });

    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);

    const replay = await send().expect(200);
    expect(replay.body.data.id).toBe(a.body.data.id);
    expect(replay.body.meta.idempotentReplay).toBe(true);

    const reused = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id, notes: 'جسم مختلف' });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    expect(await prisma.order.count({ where: { customerId: customer.id } })).toBe(1);
    expect(await stockOf(variant.id)).toBe(8);
    expect(
      await prisma.couponRedemption.count({
        where: { customerId: customer.id, status: 'redeemed' },
      }),
    ).toBe(1);
  });

  it('concurrent order numbering is unique and gapless per day counter', async () => {
    const product = await createProduct({ priceYer: 5000, stock: 100 });
    const variant = product.variants[0];
    const customers = await Promise.all(
      Array.from({ length: 8 }, () => newCustomer()),
    );
    const results = await Promise.all(
      customers.map((customer) =>
        http()
          .post('/orders')
          .set(bearer(customer.token))
          .send(directPayload(product.id, variant.id)),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(201));
    const numbers = results.map((r) => r.body.data.orderNumber as string);
    expect(new Set(numbers).size).toBe(8);
    const suffixes = numbers
      .map((n) => Number(n.slice(12)))
      .sort((x, y) => x - y);
    // متتالية بلا فجوة داخل هذه الدفعة (العدّاد داخل المعاملة)
    expect(suffixes[7] - suffixes[0]).toBe(7);
    expect(new Set(numbers.map((n) => n.slice(0, 11))).size).toBe(1);
  });

  it('concurrent cancel releases stock and coupon exactly once (batch 19)', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    await http()
      .post('/cart/items')
      .set(bearer(customer.token))
      .send({ productId: product.id, variantId: variant.id, quantity: 3 })
      .expect(201);
    const order = (
      await http()
        .post('/checkout')
        .set(bearer(customer.token))
        .send({ addressId: address.id, couponCode: 'FIRST10' })
        .expect(201)
    ).body.data;
    expect(await stockOf(variant.id)).toBe(7);

    const [a, b] = await Promise.all([
      http().post(`/orders/${order.id}/cancel`).set(bearer(customer.token)),
      http().post(`/orders/${order.id}/cancel`).set(bearer(customer.token)),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('ORDER_CANNOT_BE_CANCELLED');
    expect(await stockOf(variant.id)).toBe(10);
    expect(
      await prisma.stockMovement.count({
        where: { referenceType: 'order', referenceId: order.id, type: 'release' },
      }),
    ).toBe(1);
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { auditLogs: true },
    });
    expect(row.status).toBe('cancelled');
    expect(row.auditLogs.filter((e) => e.action === 'cancelled')).toHaveLength(1);
    const redemption = await prisma.couponRedemption.findFirstOrThrow({ where: { customerId: customer.id, couponCode: 'FIRST10' }, orderBy: { seq: 'desc' } });
    expect(redemption.status).toBe('released');
    expect(
      await prisma.couponAuditLog.count({
        where: { customerId: customer.id, action: 'coupon_released' },
      }),
    ).toBe(1);
    const status = await http()
      .get('/coupons/first-order')
      .set(bearer(customer.token))
      .expect(200);
    expect(status.body.data.alreadyUsed).toBe(false);
  });

  it('seller/admin transitions, isolation, tracking and concurrent confirm', async () => {
    const customer = await newCustomer();
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    const order = (
      await http()
        .post('/orders')
        .set(bearer(customer.token))
        .send(directPayload(product.id, variant.id))
        .expect(201)
    ).body.data;

    // بائع آخر لا يرى الطلب ولا ينتقل به
    await http().get(`/orders/${order.id}`).set(bearer(seller2Token)).expect(404);
    const sellerOrders = await http()
      .get('/seller/orders')
      .set(bearer(sellerToken))
      .expect(200);
    expect(
      sellerOrders.body.data.some((o: any) => o.id === order.id),
    ).toBe(true);
    const sellerView = sellerOrders.body.data.find((o: any) => o.id === order.id);
    expect(sellerView.phone).toBeUndefined();
    expect(sellerView.customerId).toBeUndefined();

    // تأكيدان متزامنان من البائع: واحد ينجح والآخر صلاحية انتقال
    const [a, b] = await Promise.all([
      http()
        .patch(`/orders/${order.id}/status`)
        .set(bearer(sellerToken))
        .send({ status: 'confirmed' }),
      http()
        .patch(`/orders/${order.id}/status`)
        .set(bearer(sellerToken))
        .send({ status: 'confirmed' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 403]);
    const loser = a.status === 403 ? a : b;
    expect(loser.body.code).toBe('FORBIDDEN_TRANSITION');

    const preparing = await http()
      .patch(`/orders/${order.id}/status`)
      .set(bearer(sellerToken))
      .send({ status: 'preparing' })
      .expect(200);
    expect(preparing.body.data.status).toBe('preparing');
    expect(
      preparing.body.data.auditLog.map((e: any) => e.action),
    ).toEqual(['created', 'status_changed', 'status_changed']);

    // خروج للتوصيل مباشرة مرفوض كما اليوم (عبر الشحنة)
    const direct = await http()
      .patch(`/orders/${order.id}/status`)
      .set(bearer(adminToken))
      .send({ status: 'out_for_delivery' });
    expect(direct.status).toBe(409);
    expect(direct.body.code).toBe('DELIVERY_VIA_SHIPMENT_REQUIRED');

    const adminOrders = await http()
      .get('/admin/orders?status=preparing')
      .set(bearer(adminToken))
      .expect(200);
    expect(adminOrders.body.data.some((o: any) => o.id === order.id)).toBe(true);

    const tracking = await http()
      .get(`/orders/${order.id}/tracking`)
      .set(bearer(customer.token))
      .expect(200);
    expect(tracking.body.data).toMatchObject({
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderStatus: 'preparing',
      shipment: null,
    });
    expect(tracking.body.data.timeline).toHaveLength(3);
  });

  it('database constraints reject bad totals, shapes and fake order links', async () => {
    const customer = await newCustomer();
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    const order = (
      await http()
        .post('/orders')
        .set(bearer(customer.token))
        .send(directPayload(product.id, variant.id))
        .expect(201)
    ).body.data;

    await expect(
      prisma.order.update({
        where: { id: order.id },
        data: { totalYer: order.totalYer + 1 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.order.update({
        where: { id: order.id },
        data: { status: 'shipped' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.orderItem.create({
        data: {
          id: randomUUID(),
          orderId: order.id,
          productId: product.id,
          variantId: variant.id,
          quantity: 2,
          unitPriceYer: 100,
          lineTotalYer: 999,
          sortOrder: 9,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.orderAuditLog.create({
        data: {
          id: randomUUID(),
          orderId: order.id,
          action: 'created',
          fromStatus: 'confirmed',
          toStatus: 'pending_confirmation',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.orderNumberCounter.create({
        data: { day: 'bad-day', lastValue: 1 },
      }),
    ).rejects.toThrow();
    // مفتاح مكتمل يشير لطلب غير موجود يرفضه FK الحقيقي
    await expect(
      prisma.idempotencyKey.create({
        data: {
          customerId: customer.id,
          key: `db5-${RUN.toLowerCase()}-fake-order`,
          fingerprint: 'a'.repeat(64),
          status: 'completed',
          claimToken: randomUUID(),
          orderId: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.couponRedemption.create({
        data: {
          id: randomUUID(),
          customerId: customer.id,
          couponCode: 'FIRST10',
          status: 'redeemed',
          operationId: randomUUID(),
          discountYer: 100,
          orderId: randomUUID(),
          orderNumber: 'YM-20261218-9999',
          claimExpiresAt: new Date(Date.now() + 60_000),
          redeemedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
  });

  it('order and replay survive API restart; next number does not collide', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    await http()
      .post('/cart/items')
      .set(bearer(customer.token))
      .send({ productId: product.id, variantId: variant.id, quantity: 1 })
      .expect(201);
    const key = `db5-${RUN.toLowerCase()}-restart`;
    const order = (
      await http()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' })
        .expect(201)
    ).body.data;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app2 = moduleRef.createNestApplication();
    await app2.init();
    try {
      const http2 = () => request(app2.getHttpServer());
      const fetched = await http2()
        .get(`/orders/${order.id}`)
        .set(bearer(customer.token))
        .expect(200);
      expect(fetched.body.data.orderNumber).toBe(order.orderNumber);
      expect(fetched.body.data.items).toHaveLength(1);

      const replay = await http2()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' })
        .expect(200);
      expect(replay.body.data.id).toBe(order.id);
      expect(replay.body.meta.idempotentReplay).toBe(true);

      const next = await http2()
        .post('/orders')
        .set(bearer(customer.token))
        .send(directPayload(product.id, variant.id))
        .expect(201);
      expect(next.body.data.orderNumber).not.toBe(order.orderNumber);
      expect(Number(next.body.data.orderNumber.slice(12))).toBeGreaterThan(
        Number(order.orderNumber.slice(12)),
      );
      expect(await stockOf(variant.id)).toBe(8);
    } finally {
      await app2.close();
    }
  });
});
