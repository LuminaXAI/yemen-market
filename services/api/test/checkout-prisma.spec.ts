import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import {
  CHECKOUT_REPOSITORY,
  CheckoutRepository,
} from '../src/checkout/checkout.repository';
import { FIRST_ORDER_COUPON } from '../prisma/seed-data';
import { PrismaService } from '../src/database/prisma.service';

/**
 * DB-4: سلة وعناوين وكوبون وعدم تكرار في PostgreSQL ضد قاعدة حقيقية.
 * تعمل ضد قاعدة PostgreSQL اختبار معزولة مُرحَّلة ومزروعة
 * (test/global-setup.js + setup-test-db.js) — DB-7.
 * كل اختبار بعميل جديد ومنتج بائع خاص حتى لا تتلوث البذرة، والتنظيف
 * في afterAll يحذف بيانات الاختبار فقط.
 */

const RUN = randomUUID().slice(0, 8).toUpperCase();

describe('Checkout cart/addresses/coupon/idempotency in PostgreSQL (DB-4)', () => {
  jest.setTimeout(30_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: CheckoutRepository;
  let sellerToken: string;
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
    const phone = `779${String(Date.now()).slice(-6)}${phoneSeq}`.slice(0, 9);
    const token = await login(phone);
    const me = await http().get('/auth/me').set(bearer(token)).expect(200);
    customerIds.push(me.body.data.id);
    return { token, id: me.body.data.id as string };
  }

  async function createProduct(
    options: { priceYer?: number; stock?: number; variantCount?: number } = {},
  ) {
    const sku = `DB4-${RUN}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const variantCount = options.variantCount ?? 1;
    const res = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send({
        sku,
        categoryId: 'cat-coffee-honey',
        nameAr: 'منتج اختبار DB-4',
        nameEn: 'DB-4 Test Product',
        descriptionAr: 'منتج اختبار سلة وكوبون',
        priceYer: options.priceYer ?? 20000,
        status: 'published',
        variants: Array.from({ length: variantCount }, (_, i) => ({
          sku: `${sku}-V${i}`,
          nameAr: `متغير ${i}`,
          nameEn: `Variant ${i}`,
          priceDeltaYer: 0,
          stock: options.stock ?? 50,
          attributes: {},
        })),
        tags: ['db4'],
        images: [{ storageKey: 'products/db4/test.jpg', altAr: 'اختبار' }],
      })
      .expect(201);
    productIds.push(res.body.data.id);
    return res.body.data;
  }

  function addressPayload(overrides: Record<string, unknown> = {}) {
    return {
      label: 'المنزل',
      recipientName: 'عميل اختبار',
      phone: '771234567',
      governorateCode: 'sanaa-city',
      districtCode: 'al-tahrir',
      neighborhood: 'حي الجامعة',
      street: 'شارع التحرير، عمارة 5',
      ...overrides,
    };
  }

  async function createAddress(token: string, overrides = {}) {
    const res = await http()
      .post('/customer/addresses')
      .set(bearer(token))
      .send(addressPayload(overrides))
      .expect(201);
    return res.body.data;
  }

  async function addToCart(
    token: string,
    productId: string,
    variantId: string,
    quantity: number,
  ) {
    return http()
      .post('/cart/items')
      .set(bearer(token))
      .send({ productId, variantId, quantity });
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
    repository = moduleRef.get(CHECKOUT_REPOSITORY);
    sellerToken = await login('770000003');
    adminToken = await login('770000004');
  });

  afterAll(async () => {
    for (const customerId of customerIds) {
      await prisma.couponAuditLog.deleteMany({ where: { customerId } });
      await prisma.couponRedemption.deleteMany({ where: { customerId } });
      await prisma.idempotencyKey.deleteMany({ where: { customerId } });
      // DB-5: طلبات الاختبار في القاعدة؛ حذفها يزيل عناصرها وتدقيقها.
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
      await prisma.stockMovement.deleteMany({ where: { productId: id } });
      await prisma.productImageAuditLog.deleteMany({ where: { productId: id } });
      await prisma.productImage.deleteMany({ where: { productId: id } });
      await prisma.product.deleteMany({ where: { id } });
    }
    await app.close();
  });

  it('coupon rule is a seeded coupons row and schema_stage is BATCH-15', async () => {
    const row = await prisma.coupon.findUnique({ where: { code: 'FIRST10' } });
    expect(row).toMatchObject({
      percentOff: FIRST_ORDER_COUPON.percentOff,
      maxDiscountYer: FIRST_ORDER_COUPON.maxDiscountYer,
      minSubtotalYer: FIRST_ORDER_COUPON.minSubtotalYer,
      firstOrderOnly: true,
      isActive: true,
    });
    expect(row?.validFrom.toISOString()).toBe(FIRST_ORDER_COUPON.validFrom);
    expect(row?.validUntil.toISOString()).toBe(FIRST_ORDER_COUPON.validUntil);
    const stage = await prisma.systemMetadata.findUnique({
      where: { key: 'schema_stage' },
    });
    expect(stage?.value).toBe('BATCH-15');
  });

  it('cart merges, isolates customers, updates/removes/clears in DB', async () => {
    const customer = await newCustomer();
    const other = await newCustomer();
    const product = await createProduct({ variantCount: 2 });
    const [v1, v2] = product.variants;

    await addToCart(customer.token, product.id, v1.id, 2).then((r) =>
      expect(r.status).toBe(201),
    );
    const merged = await addToCart(customer.token, product.id, v1.id, 3);
    expect(merged.status).toBe(201);
    expect(merged.body.data.items).toHaveLength(1);
    expect(merged.body.data.items[0].quantity).toBe(5);
    expect(merged.body.data.subtotalYer).toBe(100000);

    const rows = await prisma.cartItem.findMany({
      where: { customerId: customer.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      productId: product.id,
      variantId: v1.id,
      quantity: 5,
      unitPriceAtAddYer: 20000,
      productNameAr: 'منتج اختبار DB-4',
    });

    const otherCart = await http()
      .get('/cart')
      .set(bearer(other.token))
      .expect(200);
    expect(otherCart.body.data.items).toHaveLength(0);

    await addToCart(customer.token, product.id, v2.id, 1);
    const updated = await http()
      .patch(`/cart/items/${product.id}/${v1.id}`)
      .set(bearer(customer.token))
      .send({ quantity: 4 })
      .expect(200);
    expect(updated.body.data.totalQuantity).toBe(5);

    const zeroed = await http()
      .patch(`/cart/items/${product.id}/${v2.id}`)
      .set(bearer(customer.token))
      .send({ quantity: 0 })
      .expect(200);
    expect(zeroed.body.data.items).toHaveLength(1);

    const missing = await http()
      .delete(`/cart/items/${product.id}/${v2.id}`)
      .set(bearer(customer.token));
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('CART_ITEM_NOT_FOUND');

    const cleared = await http()
      .delete('/cart')
      .set(bearer(customer.token))
      .expect(200);
    expect(cleared.body.data.items).toHaveLength(0);
    expect(
      await prisma.cartItem.count({ where: { customerId: customer.id } }),
    ).toBe(0);
    expect(
      await prisma.cart.findUnique({ where: { customerId: customer.id } }),
    ).not.toBeNull();
  });

  it('cart limits 20/50/100 are enforced inside the atomic operation', async () => {
    const customer = await newCustomer();
    const product = await createProduct({ stock: 500, variantCount: 50 });
    const extraProduct = await createProduct({ stock: 500, variantCount: 2 });

    // حد السطر 20 عند الدمج
    await addToCart(customer.token, product.id, product.variants[0].id, 15);
    const overLine = await addToCart(
      customer.token,
      product.id,
      product.variants[0].id,
      6,
    );
    expect(overLine.status).toBe(400);
    expect(overLine.body.code).toBe('QUANTITY_LIMIT_EXCEEDED');

    // حد الإجمالي 100: 20×5 ثم وحدة زائدة
    for (let i = 1; i < 5; i += 1) {
      const res = await addToCart(
        customer.token,
        product.id,
        product.variants[i].id,
        i === 1 ? 20 : 20,
      );
      expect(res.status).toBe(201);
    }
    // الإجمالي الآن 15+80=95؛ إضافة 5 تصل 100، ثم أي وحدة تتجاوز
    await addToCart(customer.token, product.id, product.variants[0].id, 5);
    const overTotal = await addToCart(
      customer.token,
      product.id,
      product.variants[5].id,
      1,
    );
    expect(overTotal.status).toBe(400);
    expect(overTotal.body.code).toBe('CART_QUANTITY_LIMIT_EXCEEDED');

    // حد السطور 50 لعميل آخر بسطور وحدة واحدة
    const lineCustomer = await newCustomer();
    for (let i = 0; i < 50; i += 1) {
      const res = await addToCart(
        lineCustomer.token,
        product.id,
        product.variants[i].id,
        1,
      );
      expect(res.status).toBe(201);
    }
    const overLines = await addToCart(
      lineCustomer.token,
      extraProduct.id,
      extraProduct.variants[0].id,
      1,
    );
    expect(overLines.status).toBe(400);
    expect(overLines.body.code).toBe('CART_LINE_LIMIT_EXCEEDED');
    expect(
      await prisma.cartItem.count({ where: { customerId: lineCustomer.id } }),
    ).toBe(50);
  });

  it('parallel cart adds merge without loss', async () => {
    const customer = await newCustomer();
    const product = await createProduct({ stock: 100, variantCount: 3 });
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        addToCart(customer.token, product.id, product.variants[0].id, 1),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    const row = await prisma.cartItem.findFirst({
      where: { customerId: customer.id },
    });
    expect(row?.quantity).toBe(10);

    const parallelLines = await Promise.all([
      addToCart(customer.token, product.id, product.variants[1].id, 2),
      addToCart(customer.token, product.id, product.variants[2].id, 3),
    ]);
    expect(parallelLines.map((r) => r.status)).toEqual([201, 201]);
    expect(
      await prisma.cartItem.count({ where: { customerId: customer.id } }),
    ).toBe(3);
  });

  it('cart warnings reflect live price/stock/visibility from catalog', async () => {
    const customer = await newCustomer();
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const variant = product.variants[0];
    await addToCart(customer.token, product.id, variant.id, 2);

    // تغيّر السعر عند البائع
    await http()
      .patch(`/seller/products/${product.id}`)
      .set(bearer(sellerToken))
      .send({
        priceYer: 22000,
        variants: [
          {
            id: variant.id,
            sku: variant.sku,
            nameAr: variant.nameAr,
            priceDeltaYer: 0,
            stock: 10,
          },
        ],
      })
      .expect(200);
    let cart = (await http().get('/cart').set(bearer(customer.token)).expect(200))
      .body.data;
    expect(cart.items[0].priceChanged).toBe(true);
    expect(cart.items[0].currentUnitPriceYer).toBe(22000);
    expect(cart.items[0].warnings.map((w: any) => w.code)).toContain(
      'PRICE_CHANGED',
    );

    // نفاد المخزون (بيع آخر قطعة): حالة المخزون الحية في القاعدة
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { stock: 0 },
    });
    cart = (await http().get('/cart').set(bearer(customer.token)).expect(200))
      .body.data;
    expect(cart.items[0].status).toBe('out_of_stock');
    expect(cart.canCheckout).toBe(false);

    // إخفاء المنتج: السطر يبقى بلقطاته مع تنبيه عدم توفر
    await http()
      .post(`/seller/products/${product.id}/unpublish`)
      .set(bearer(sellerToken))
      .expect(200);
    cart = (await http().get('/cart').set(bearer(customer.token)).expect(200))
      .body.data;
    expect(cart.items[0].status).toBe('unavailable');
    expect(cart.items[0].productNameAr).toBe('منتج اختبار DB-4');
    expect(cart.items[0].warnings.map((w: any) => w.code)).toContain(
      'PRODUCT_UNAVAILABLE',
    );
  });

  it('addresses: default, promotion, isolation, limit in DB', async () => {
    const customer = await newCustomer();
    const other = await newCustomer();

    const first = await createAddress(customer.token, { label: 'الأول' });
    expect(first.isDefault).toBe(true);
    const second = await createAddress(customer.token, {
      label: 'الثاني',
      isDefault: true,
    });
    expect(second.isDefault).toBe(true);
    let rows = await prisma.customerAddress.findMany({
      where: { customerId: customer.id },
    });
    expect(rows.filter((r) => r.isDefault)).toHaveLength(1);
    expect(rows.find((r) => r.isDefault)?.id).toBe(second.id);

    const setDefault = await http()
      .post(`/customer/addresses/${first.id}/default`)
      .set(bearer(customer.token))
      .expect(200);
    expect(setDefault.body.data.isDefault).toBe(true);

    // عزل: عنوان عميل آخر 404 في القراءة والتعديل والحذف والافتراضي
    for (const attempt of [
      http().get(`/customer/addresses/${first.id}`).set(bearer(other.token)),
      http()
        .patch(`/customer/addresses/${first.id}`)
        .set(bearer(other.token))
        .send({ label: 'اختراق' }),
      http().delete(`/customer/addresses/${first.id}`).set(bearer(other.token)),
      http()
        .post(`/customer/addresses/${first.id}/default`)
        .set(bearer(other.token)),
    ]) {
      const res = await attempt;
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('ADDRESS_NOT_FOUND');
    }

    // حذف الافتراضي يرقّي أقدم متبقٍّ
    const third = await createAddress(customer.token, { label: 'الثالث' });
    const afterDelete = await http()
      .delete(`/customer/addresses/${first.id}`)
      .set(bearer(customer.token))
      .expect(200);
    const defaults = afterDelete.body.data.filter((a: any) => a.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0].id).toBe(second.id);
    expect(third.isDefault).toBe(false);

    // حد 10
    const limited = await newCustomer();
    for (let i = 0; i < 10; i += 1) {
      await createAddress(limited.token, { label: `عنوان ${i}` });
    }
    const over = await http()
      .post('/customer/addresses')
      .set(bearer(limited.token))
      .send(addressPayload({ label: 'زائد' }));
    expect(over.status).toBe(409);
    expect(over.body.code).toBe('ADDRESS_LIMIT_REACHED');
  });

  it('parallel address default/create races end with one default and limit held', async () => {
    const customer = await newCustomer();
    const a = await createAddress(customer.token, { label: 'أ' });
    const b = await createAddress(customer.token, { label: 'ب' });
    const c = await createAddress(customer.token, { label: 'ج' });

    const results = await Promise.all([
      http().post(`/customer/addresses/${a.id}/default`).set(bearer(customer.token)),
      http().post(`/customer/addresses/${b.id}/default`).set(bearer(customer.token)),
      http().post(`/customer/addresses/${c.id}/default`).set(bearer(customer.token)),
      http()
        .post('/customer/addresses')
        .set(bearer(customer.token))
        .send(addressPayload({ label: 'جديد افتراضي', isDefault: true })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
    const rows = await prisma.customerAddress.findMany({
      where: { customerId: customer.id },
    });
    expect(rows.filter((r) => r.isDefault)).toHaveLength(1);

    // سباق حد 10: 9 موجودة و4 إنشاءات متوازية، واحد فقط ينجح
    const limited = await newCustomer();
    for (let i = 0; i < 9; i += 1) {
      await createAddress(limited.token, { label: `عنوان ${i}` });
    }
    const creates = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        http()
          .post('/customer/addresses')
          .set(bearer(limited.token))
          .send(addressPayload({ label: `متزامن ${i}` })),
      ),
    );
    expect(creates.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(
      await prisma.customerAddress.count({ where: { customerId: limited.id } }),
    ).toBe(10);
  });

  it('coupon preview does not consume; checkout consumes once with audit', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    await addToCart(customer.token, product.id, product.variants[0].id, 1);

    const preview = await http()
      .post('/checkout/preview')
      .set(bearer(customer.token))
      .send({ addressId: address.id, couponCode: 'first10' })
      .expect(200);
    expect(preview.body.data.discountYer).toBe(2000);
    expect(
      await prisma.couponRedemption.count({
        where: { customerId: customer.id },
      }),
    ).toBe(0);
    const status = (
      await http().get('/coupons/first-order').set(bearer(customer.token)).expect(200)
    ).body.data;
    expect(status.eligible).toBe(true);

    const order = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(201);
    expect(order.body.data.discountYer).toBe(2000);

    const redemption = await prisma.couponRedemption.findFirst({ where: { customerId: customer.id, couponCode: 'FIRST10' }, orderBy: { seq: 'desc' } });
    expect(redemption).toMatchObject({
      status: 'redeemed',
      orderId: order.body.data.id,
      orderNumber: order.body.data.orderNumber,
      discountYer: 2000,
    });
    const audit = await prisma.couponAuditLog.findMany({
      where: { customerId: customer.id, action: 'coupon_applied' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].orderId).toBe(order.body.data.id);

    // الدفعة 19: إلغاء الطلب يحرّر استخدام الكوبون مرة واحدة
    await http()
      .post(`/orders/${order.body.data.id}/cancel`)
      .set(bearer(customer.token))
      .expect(200);
    const after = (
      await http().get('/coupons/first-order').set(bearer(customer.token)).expect(200)
    ).body.data;
    expect(after.alreadyUsed).toBe(false);
    expect(after.eligible).toBe(true);
    const released = await prisma.couponRedemption.findFirstOrThrow({
      where: { customerId: customer.id, couponCode: 'FIRST10' },
      orderBy: { seq: 'desc' },
    });
    expect(released.status).toBe('released');
    expect(released.releaseReason).toContain('حُرّر');
    await addToCart(customer.token, product.id, product.variants[0].id, 1);
    const again = await http()
      .post('/checkout/preview')
      .set(bearer(customer.token))
      .send({ addressId: address.id, couponCode: 'FIRST10' });
    expect(again.status).toBe(200);
    expect(again.body.data.discountYer).toBe(2000);

    const adminAudit = await http()
      .get('/admin/coupons/audit')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      adminAudit.body.data.some(
        (e: any) => e.customerId === customer.id && e.action === 'coupon_applied',
      ),
    ).toBe(true);
  });

  it('concurrent coupon checkouts discount once; claim race has one winner', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    await addToCart(customer.token, product.id, product.variants[0].id, 1);

    const [a, b] = await Promise.all([
      http()
        .post('/checkout')
        .set(bearer(customer.token))
        .send({ addressId: address.id, couponCode: 'FIRST10' }),
      http()
        .post('/checkout')
        .set(bearer(customer.token))
        .send({ addressId: address.id, couponCode: 'FIRST10' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 400]);
    const winner = a.status === 201 ? a : b;
    expect(winner.body.data.discountYer).toBe(2000);
    const orders = (
      await http().get('/orders').set(bearer(customer.token)).expect(200)
    ).body.data;
    expect(orders).toHaveLength(1);
    expect(
      await prisma.couponRedemption.count({
        where: { customerId: customer.id, status: 'redeemed' },
      }),
    ).toBe(1);

    // قيد القاعدة الفريد (عميل+كوبون) يحسم سباق صفَّي مطالبة مباشرة:
    // إدراجان متزامنان لصف claimed، واحد فقط ينجح.
    const claimCustomer = await newCustomer();
    const claimRow = () => ({
      id: randomUUID(),
      customerId: claimCustomer.id,
      couponCode: 'FIRST10',
      status: 'claimed',
      operationId: randomUUID(),
      discountYer: 2000,
      claimedAt: new Date(),
      claimExpiresAt: new Date(Date.now() + 60_000),
    });
    const claims = await Promise.allSettled([
      prisma.couponRedemption.create({ data: claimRow() }),
      prisma.couponRedemption.create({ data: claimRow() }),
    ]);
    expect(claims.filter((c) => c.status === 'fulfilled')).toHaveLength(1);
    expect(claims.filter((c) => c.status === 'rejected')).toHaveLength(1);
  });

  it('coupon claim blocks, release frees, expired claim is taken over', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    await addToCart(customer.token, product.id, product.variants[0].id, 1);

    // صف مطالبة قائم من إتمام آخر (انتقالي) يمنع الخصم الثاني
    const operationId = randomUUID();
    await prisma.couponRedemption.create({
      data: {
        id: randomUUID(),
        customerId: customer.id,
        couponCode: 'FIRST10',
        status: 'claimed',
        operationId,
        discountYer: 2000,
        claimedAt: new Date(),
        claimExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const blocked = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .send({ addressId: address.id, couponCode: 'FIRST10' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('COUPON_ALREADY_USED');
    // السلة باقية ولا طلب صُنع
    expect(
      (await http().get('/cart').set(bearer(customer.token)).expect(200)).body
        .data.items,
    ).toHaveLength(1);

    // زوال صف المطالبة يعيد إمكانية الاستخدام
    await prisma.couponRedemption.deleteMany({
      where: { customerId: customer.id, couponCode: 'FIRST10', operationId },
    });
    const order = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(201);
    expect(order.body.data.discountYer).toBe(2000);

    // مطالبة منتهية من عملية منهارة تُستبدل ولا تعلق للأبد
    const crashed = await newCustomer();
    const crashedAddress = await createAddress(crashed.token);
    await addToCart(crashed.token, product.id, product.variants[0].id, 1);
    await prisma.couponRedemption.create({
      data: {
        id: randomUUID(),
        customerId: crashed.id,
        couponCode: 'FIRST10',
        status: 'claimed',
        operationId: randomUUID(),
        discountYer: 2000,
        claimedAt: new Date(Date.now() - 20 * 60_000),
        claimExpiresAt: new Date(Date.now() - 5 * 60_000),
      },
    });
    const recovered = await http()
      .post('/checkout')
      .set(bearer(crashed.token))
      .send({ addressId: crashedAddress.id, couponCode: 'FIRST10' })
      .expect(201);
    expect(recovered.body.data.discountYer).toBe(2000);
    const redemption = await prisma.couponRedemption.findFirst({ where: { customerId: crashed.id, couponCode: 'FIRST10' }, orderBy: { seq: 'desc' } });
    expect(redemption?.status).toBe('redeemed');
    expect(redemption?.orderId).toBe(recovered.body.data.id);
  });

  it('concurrent same idempotency key creates one order and replays it', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    await addToCart(customer.token, product.id, product.variants[0].id, 2);
    const key = `db4-${RUN.toLowerCase()}-concurrent`;

    const [a, b] = await Promise.all([
      http()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' }),
      http()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);
    const orders = (
      await http().get('/orders').set(bearer(customer.token)).expect(200)
    ).body.data;
    expect(orders).toHaveLength(1);
    const variant = await prisma.productVariant.findUnique({
      where: { id: product.variants[0].id },
    });
    expect(variant?.stock).toBe(8);
    const record = await prisma.idempotencyKey.findUnique({
      where: { customerId_key: { customerId: customer.id, key } },
    });
    expect(record).toMatchObject({
      status: 'completed',
      orderId: orders[0].id,
    });
    expect(
      await prisma.couponRedemption.count({
        where: { customerId: customer.id, status: 'redeemed' },
      }),
    ).toBe(1);

    // نفس المفتاح بجسم مختلف 409
    const reused = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id, notes: 'جسم مختلف' });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('failed checkout releases idempotency claim; expired completed key is reusable', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const key = `db4-${RUN.toLowerCase()}-retry`;

    // فشل أول (سلة فارغة) يحرّر المطالبة فلا تعلق
    const failed = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id });
    expect(failed.status).toBe(400);
    expect(failed.body.code).toBe('EMPTY_CART');
    expect(
      await prisma.idempotencyKey.findUnique({
        where: { customerId_key: { customerId: customer.id, key } },
      }),
    ).toBeNull();

    await addToCart(customer.token, product.id, product.variants[0].id, 1);
    const order = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id })
      .expect(201);
    expect(order.body.meta.idempotentReplay).toBe(false);

    // انتهاء المفتاح المكتمل (24 ساعة موثقة) يسمح بإعادة استخدامه
    await prisma.idempotencyKey.update({
      where: { customerId_key: { customerId: customer.id, key } },
      data: {
        createdAt: new Date(Date.now() - 25 * 60 * 60_000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    await addToCart(customer.token, product.id, product.variants[0].id, 1);
    const reusedAfterExpiry = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id, notes: 'طلب جديد بعد الانتهاء' })
      .expect(201);
    expect(reusedAfterExpiry.body.data.id).not.toBe(order.body.data.id);
  });

  it('database constraints reject bad quantity, amounts, duplicates, shapes', async () => {
    const customer = await newCustomer();
    const product = await createProduct({ stock: 10 });
    const variant = product.variants[0];
    await prisma.cart.create({ data: { customerId: customer.id } });

    await expect(
      prisma.cartItem.create({
        data: {
          customerId: customer.id,
          productId: product.id,
          variantId: variant.id,
          quantity: 21,
          unitPriceAtAddYer: 20000,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.cartItem.create({
        data: {
          customerId: customer.id,
          productId: product.id,
          variantId: variant.id,
          quantity: 1,
          unitPriceAtAddYer: -1,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.coupon.create({
        data: {
          code: `BAD${RUN}`,
          percentOff: 0,
          maxDiscountYer: -5,
          minSubtotalYer: 0,
          validFrom: new Date(),
          validUntil: new Date(Date.now() + 1000),
        },
      }),
    ).rejects.toThrow();

    // استخدام مكرر لنفس العميل والكوبون يرفضه القيد الفريد
    const redemptionData = {
      customerId: customer.id,
      couponCode: 'FIRST10',
      status: 'claimed',
      operationId: randomUUID(),
      discountYer: 100,
      claimExpiresAt: new Date(Date.now() + 60_000),
    };
    await prisma.couponRedemption.create({
      data: { id: randomUUID(), ...redemptionData },
    });
    await expect(
      prisma.couponRedemption.create({
        data: { id: randomUUID(), ...redemptionData, operationId: randomUUID() },
      }),
    ).rejects.toThrow();
    // شكل حالة غير صالح: مستهلَك بلا طلب
    await expect(
      prisma.couponRedemption.updateMany({
        where: { customerId: customer.id },
        data: { status: 'redeemed' },
      }),
    ).rejects.toThrow();

    // افتراضي ثانٍ يرفضه الفهرس الجزئي
    const first = await createAddress(customer.token, { label: 'أ' });
    const second = await createAddress(customer.token, { label: 'ب' });
    expect(first.isDefault).toBe(true);
    await expect(
      prisma.customerAddress.update({
        where: { id: second.id },
        data: { isDefault: true },
      }),
    ).rejects.toThrow();

    // مديرية لا تتبع المحافظة يرفضها المفتاح المركب
    await expect(
      prisma.customerAddress.create({
        data: {
          id: randomUUID(),
          customerId: customer.id,
          recipientName: 'عميل اختبار',
          phone: '+967771234567',
          governorateCode: 'aden',
          districtCode: 'al-tahrir',
          street: 'شارع اختبار',
        },
      }),
    ).rejects.toThrow();

    // مفتاح مكتمل بلا طلب يرفضه قيد الشكل
    await expect(
      prisma.idempotencyKey.create({
        data: {
          customerId: customer.id,
          key: `db4-${RUN.toLowerCase()}-shape`,
          fingerprint: 'a'.repeat(64),
          status: 'completed',
          claimToken: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    ).rejects.toThrow();
  });

  it('cart/address/redemption/key/order survive API restart; replay returns same order', async () => {
    const customer = await newCustomer();
    const address = await createAddress(customer.token);
    const product = await createProduct({ priceYer: 20000, stock: 10 });
    const key = `db4-${RUN.toLowerCase()}-restart`;
    await addToCart(customer.token, product.id, product.variants[0].id, 1);
    const order = await http()
      .post('/checkout')
      .set(bearer(customer.token))
      .set('Idempotency-Key', key)
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(201);
    // سلة جديدة بعد الإتمام تبقى أيضاً
    await addToCart(customer.token, product.id, product.variants[0].id, 2);

    // إعادة تشغيل API: عملية Nest جديدة فوق القاعدة نفسها
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app2 = moduleRef.createNestApplication();
    await app2.init();
    try {
      const http2 = () => request(app2.getHttpServer());
      const cart = await http2()
        .get('/cart')
        .set(bearer(customer.token))
        .expect(200);
      expect(cart.body.data.items).toHaveLength(1);
      expect(cart.body.data.items[0].quantity).toBe(2);

      const addresses = await http2()
        .get('/customer/addresses')
        .set(bearer(customer.token))
        .expect(200);
      expect(addresses.body.data.map((a: any) => a.id)).toContain(address.id);

      const status = await http2()
        .get('/coupons/first-order')
        .set(bearer(customer.token))
        .expect(200);
      expect(status.body.data.alreadyUsed).toBe(true);

      // DB-5: الطلب في القاعدة، فإعادة الإرسال بالمفتاح نفسه بعد
      // إعادة تشغيل API ترجع الطلب نفسه replay بلا طلب/خصم ثانٍ.
      const replay = await http2()
        .post('/checkout')
        .set(bearer(customer.token))
        .set('Idempotency-Key', key)
        .send({ addressId: address.id, couponCode: 'FIRST10' })
        .expect(200);
      expect(replay.body.data.id).toBe(order.body.data.id);
      expect(replay.body.data.orderNumber).toBe(order.body.data.orderNumber);
      expect(replay.body.meta.idempotentReplay).toBe(true);
      const orders = await http2()
        .get('/orders')
        .set(bearer(customer.token))
        .expect(200);
      expect(orders.body.data).toHaveLength(1);
      expect(orders.body.data[0].id).toBe(order.body.data.id);
    } finally {
      await app2.close();
    }
  });
});
