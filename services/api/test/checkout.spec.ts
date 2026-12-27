import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { CatalogService } from '../src/catalog/catalog.service';
import { CHECKOUT_CLOCK } from '../src/checkout/checkout.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 4: سلة + عناوين + إتمام COD + كوبون أول طلب.
 * أسعار/مخزون كتالوج التجربة:
 * - أرز 5kg: 9500، مخزون 40 | زيت 1.5L: 4200، مخزون 60
 * - قهوة 500g: 11800، مخزون 32 | أرز 20kg وسماعات أسود: نافد
 * كوبون FIRST10: خصم 10% بسقف 5000 وحد أدنى 10000، مرة واحدة لأول طلب.
 */

const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
const RICE_OUT = { productId: 'prod-basmati-rice', variantId: 'var-rice-20kg' };
const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l' };
const COFFEE = { productId: 'prod-yemeni-coffee', variantId: 'var-coffee-500g' };

function addressPayload(overrides: Record<string, unknown> = {}) {
  return {
    label: 'المنزل',
    recipientName: 'شهاب وهان',
    phone: '771234567',
    governorateCode: 'sanaa-city',
    districtCode: 'al-tahrir',
    neighborhood: 'حي الجامعة',
    street: 'شارع التحرير، عمارة 5',
    landmark: 'قرب بوابة الجامعة',
    ...overrides,
  };
}

describe('Checkout — cart, addresses, COD checkout, first-order coupon', () => {
  let app: INestApplication;
  let catalog: CatalogService;
  let customer: string;
  let customer2: string;
  let seller: string;
  let admin: string;
  let driver: string;

  async function login(phone: string): Promise<string> {
    const req = await request(app.getHttpServer())
      .post('/auth/otp/request')
      .send({ phone })
      .expect(200);
    const verify = await request(app.getHttpServer())
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  const as = (token: string) => ({
    get: (url: string) =>
      request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`),
    post: (url: string) =>
      request(app.getHttpServer()).post(url).set('Authorization', `Bearer ${token}`),
    patch: (url: string) =>
      request(app.getHttpServer()).patch(url).set('Authorization', `Bearer ${token}`),
    delete: (url: string) =>
      request(app.getHttpServer()).delete(url).set('Authorization', `Bearer ${token}`),
  });

  async function createAddress(token = customer, overrides = {}) {
    const res = await as(token)
      .post('/customer/addresses')
      .send(addressPayload(overrides))
      .expect(201);
    return res.body.data;
  }

  async function addToCart(
    token: string,
    item: { productId: string; variantId: string },
    quantity: number,
  ) {
    const res = await as(token)
      .post('/cart/items')
      .send({ ...item, quantity })
      .expect(201);
    return res.body.data;
  }

  async function stockOf(item: { productId: string; variantId: string }) {
    const { variant } = await catalog.getVariant(item.productId, item.variantId);
    return variant.stock;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    catalog = moduleRef.get(CatalogService);
    customer = await login('770000001');
    customer2 = await login('770000002');
    seller = await login('770000003');
    admin = await login('770000004');
    driver = await login('770000005');
  });

  afterEach(async () => {
    await app.close();
  });

  it('empty cart summary has blockers and no delivery estimate without address', async () => {
    const res = await as(customer).get('/cart').expect(200);
    expect(res.body.data.items).toHaveLength(0);
    expect(res.body.data.subtotalYer).toBe(0);
    expect(res.body.data.deliveryFeeEstimateYer).toBeNull();
    expect(res.body.data.canCheckout).toBe(false);
    expect(res.body.data.checkoutBlockers.map((b: any) => b.code)).toEqual(
      expect.arrayContaining(['EMPTY_CART', 'NO_DELIVERY_ADDRESS']),
    );
  });

  it('add merges duplicate variant, totals in YER, delivery estimate from default address', async () => {
    await createAddress();
    await addToCart(customer, RICE, 2);
    const cart = await addToCart(customer, RICE, 1);
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0].quantity).toBe(3);
    expect(cart.items[0].currentUnitPriceYer).toBe(9500);
    expect(cart.subtotalYer).toBe(28_500);
    expect(cart.deliveryFeeEstimateYer).toBe(1_000); // أمانة العاصمة
    expect(cart.totalEstimateYer).toBe(29_500);
    expect(cart.canCheckout).toBe(true);
    // السلة لا تحجز مخزوناً قبل الإتمام
    expect(await stockOf(RICE)).toBe(40);
  });

  it('rejects out-of-stock, unpublished draft, bad quantity and over-limit quantity', async () => {
    const out = await as(customer)
      .post('/cart/items')
      .send({ ...RICE_OUT, quantity: 1 })
      .expect(409);
    expect(out.body.code).toBe('OUT_OF_STOCK');

    const draft = await as(seller)
      .post('/seller/products')
      .send({
        sku: 'ALNOOR-DRAFT-1',
        categoryId: 'cat-food',
        nameAr: 'منتج مسودة',
        priceYer: 5000,
        variants: [
          { sku: 'ALNOOR-DRAFT-1-A', nameAr: 'عادي', priceDeltaYer: 0, stock: 5, attributes: {} },
        ],
      })
      .expect(201);
    await as(customer)
      .post('/cart/items')
      .send({ productId: draft.body.data.id, variantId: draft.body.data.variants[0].id, quantity: 1 })
      .expect(404);

    await as(customer).post('/cart/items').send({ ...RICE, quantity: 0 }).expect(400);
    await as(customer).post('/cart/items').send({ ...RICE, quantity: 1.5 }).expect(400);
    const over = await as(customer)
      .post('/cart/items')
      .send({ ...RICE, quantity: 21 })
      .expect(400);
    expect(over.body.code).toBe('INVALID_QUANTITY');
    await as(customer)
      .post('/cart/items')
      .send({ ...RICE, quantity: 1, priceYer: 1 })
      .expect(400);
  });

  it('rejects quantity above live stock without reserving', async () => {
    const created = await as(seller)
      .post('/seller/products')
      .send({
        sku: 'ALNOOR-LTD-1',
        categoryId: 'cat-food',
        nameAr: 'منتج محدود',
        priceYer: 7000,
        status: 'published',
        variants: [
          { sku: 'ALNOOR-LTD-1-A', nameAr: 'عادي', priceDeltaYer: 0, stock: 2, attributes: {} },
        ],
      })
      .expect(201);
    const item = {
      productId: created.body.data.id,
      variantId: created.body.data.variants[0].id,
    };
    const res = await as(customer)
      .post('/cart/items')
      .send({ ...item, quantity: 3 })
      .expect(409);
    expect(res.body.code).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(item)).toBe(2);
  });

  it('update quantity, zero removes, remove and clear work; missing item 404', async () => {
    await addToCart(customer, RICE, 2);
    await addToCart(customer, OIL, 1);
    let res = await as(customer)
      .patch(`/cart/items/${RICE.productId}/${RICE.variantId}`)
      .send({ quantity: 5 })
      .expect(200);
    expect(res.body.data.subtotalYer).toBe(5 * 9500 + 4200);

    res = await as(customer)
      .patch(`/cart/items/${RICE.productId}/${RICE.variantId}`)
      .send({ quantity: 0 })
      .expect(200);
    expect(res.body.data.items).toHaveLength(1);

    await as(customer)
      .delete(`/cart/items/${RICE.productId}/${RICE.variantId}`)
      .expect(404);

    res = await as(customer)
      .delete(`/cart/items/${OIL.productId}/${OIL.variantId}`)
      .expect(200);
    expect(res.body.data.items).toHaveLength(0);

    await addToCart(customer, OIL, 2);
    res = await as(customer).delete('/cart').expect(200);
    expect(res.body.data.items).toHaveLength(0);
    expect(res.body.data.totalQuantity).toBe(0);
  });

  it('warns on price change and on stock running out since adding', async () => {
    const created = await as(seller)
      .post('/seller/products')
      .send({
        sku: 'ALNOOR-CHG-1',
        categoryId: 'cat-food',
        nameAr: 'منتج متغير',
        priceYer: 10_000,
        status: 'published',
        variants: [
          { sku: 'ALNOOR-CHG-1-A', nameAr: 'عادي', priceDeltaYer: 0, stock: 2, attributes: {} },
        ],
      })
      .expect(201);
    const productId = created.body.data.id;
    const variantId = created.body.data.variants[0].id;
    await addToCart(customer, { productId, variantId }, 2);

    await as(seller)
      .patch(`/seller/products/${productId}`)
      .send({ priceYer: 12_000 })
      .expect(200);
    let cart = (await as(customer).get('/cart').expect(200)).body.data;
    expect(cart.items[0].priceChanged).toBe(true);
    expect(cart.items[0].unitPriceAtAddYer).toBe(10_000);
    expect(cart.items[0].currentUnitPriceYer).toBe(12_000);
    expect(cart.subtotalYer).toBe(24_000);
    expect(cart.items[0].warnings.map((w: any) => w.code)).toContain('PRICE_CHANGED');

    // عميل آخر يشتري المخزون كله (السلة لا تحجز) فينفد على صاحب السلة
    const addr2 = await createAddress(customer2);
    await addToCart(customer2, { productId, variantId }, 2);
    await as(customer2).post('/checkout').send({ addressId: addr2.id }).expect(201);

    cart = (await as(customer).get('/cart').expect(200)).body.data;
    expect(cart.items[0].status).toBe('out_of_stock');
    expect(cart.items[0].lineTotalYer).toBe(0);
    expect(cart.canCheckout).toBe(false);
    expect(cart.items[0].warnings.map((w: any) => w.code)).toContain('OUT_OF_STOCK');
  });

  it('addresses: default handling, validation, isolation between customers', async () => {
    const first = await createAddress();
    expect(first.isDefault).toBe(true);
    expect(first.phone).toBe('+967771234567');

    const second = await createAddress(customer, {
      label: 'العمل',
      districtCode: 'maeen',
      street: 'شارع الستين',
      isDefault: true,
    });
    expect(second.isDefault).toBe(true);
    let list = (await as(customer).get('/customer/addresses').expect(200)).body.data;
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe(second.id);
    expect(list.find((a: any) => a.id === first.id).isDefault).toBe(false);

    // عزل: عميل آخر لا يرى العنوان ولا يعدّله ولا يحذفه
    await as(customer2).get(`/customer/addresses/${first.id}`).expect(404);
    await as(customer2)
      .patch(`/customer/addresses/${first.id}`)
      .send({ street: 'شارع آخر تماماً' })
      .expect(404);
    await as(customer2).delete(`/customer/addresses/${first.id}`).expect(404);

    // تحقق: مديرية لا تتبع المحافظة، هاتف غير يمني، حقل مجهول
    await as(customer)
      .post('/customer/addresses')
      .send(addressPayload({ districtCode: 'sira' }))
      .expect(400);
    await as(customer)
      .post('/customer/addresses')
      .send(addressPayload({ phone: '12345' }))
      .expect(400);
    await as(customer)
      .post('/customer/addresses')
      .send(addressPayload({ gps: 'x' }))
      .expect(400);

    // حذف الافتراضي يرقّي الأقدم
    list = (await as(customer).delete(`/customer/addresses/${second.id}`).expect(200)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(first.id);
    expect(list[0].isDefault).toBe(true);
  });

  it('roles: seller/admin/driver forbidden from cart, anonymous 401', async () => {
    for (const token of [seller, admin, driver]) {
      await as(token).get('/cart').expect(403);
      await as(token).post('/checkout').send({ addressId: 'x' }).expect(403);
      await as(token).get('/customer/addresses').expect(403);
    }
    await request(app.getHttpServer()).get('/cart').expect(401);
    await as(customer).get('/admin/coupons/audit').expect(403);
  });

  it('full COD checkout: order snapshots, stock reserved, cart cleared', async () => {
    const address = await createAddress();
    await addToCart(customer, RICE, 2);
    await addToCart(customer, OIL, 1);
    const res = await as(customer)
      .post('/checkout')
      .send({ addressId: address.id, notes: 'اتصل قبل الوصول' })
      .expect(201);
    const order = res.body.data;
    expect(order.subtotalYer).toBe(23_200);
    expect(order.discountYer).toBe(0);
    expect(order.deliveryFeeYer).toBe(1_000);
    expect(order.totalYer).toBe(24_200);
    expect(order.paymentMethod).toBe('cod');
    expect(order.addressSnapshot.recipientName).toBe('شهاب وهان');
    expect(order.addressSnapshot.street).toBe('شارع التحرير، عمارة 5');
    expect(order.items[0].productNameAr).toBeTruthy();
    expect(await stockOf(RICE)).toBe(38);
    const cart = (await as(customer).get('/cart').expect(200)).body.data;
    expect(cart.items).toHaveLength(0);

    // تعديل العنوان المحفوظ لا يغيّر لقطة الطلب
    await as(customer)
      .patch(`/customer/addresses/${address.id}`)
      .send({ street: 'شارع جديد مختلف' })
      .expect(200);
    const fetched = (await as(customer).get(`/orders/${order.id}`).expect(200)).body.data;
    expect(fetched.addressSnapshot.street).toBe('شارع التحرير، عمارة 5');
  });

  it('checkout rejects empty cart and another customer address, cart preserved on failure', async () => {
    const address = await createAddress();
    const empty = await as(customer)
      .post('/checkout')
      .send({ addressId: address.id })
      .expect(400);
    expect(empty.body.code).toBe('EMPTY_CART');

    const otherAddress = await createAddress(customer2);
    await addToCart(customer, RICE, 1);
    await as(customer)
      .post('/checkout')
      .send({ addressId: otherAddress.id })
      .expect(404);
    const cart = (await as(customer).get('/cart').expect(200)).body.data;
    expect(cart.items).toHaveLength(1);
    expect(await stockOf(RICE)).toBe(40);
  });

  it('checkout revalidates stock: failure keeps cart and reserves nothing', async () => {
    const created = await as(seller)
      .post('/seller/products')
      .send({
        sku: 'ALNOOR-RACE-1',
        categoryId: 'cat-food',
        nameAr: 'منتج سباق',
        priceYer: 9000,
        status: 'published',
        variants: [
          { sku: 'ALNOOR-RACE-1-A', nameAr: 'عادي', priceDeltaYer: 0, stock: 3, attributes: {} },
        ],
      })
      .expect(201);
    const item = {
      productId: created.body.data.id,
      variantId: created.body.data.variants[0].id,
    };
    const address = await createAddress();
    await addToCart(customer, item, 3);
    await addToCart(customer, RICE, 1);

    // عميل آخر يأخذ 2 من المخزون قبل إتمام الأول
    const addr2 = await createAddress(customer2);
    await addToCart(customer2, item, 2);
    await as(customer2).post('/checkout').send({ addressId: addr2.id }).expect(201);
    expect(await stockOf(item)).toBe(1);

    const res = await as(customer)
      .post('/checkout')
      .send({ addressId: address.id })
      .expect(409);
    expect(res.body.code).toBe('CHECKOUT_CART_CHANGED');
    // لا حجز جزئي للأرز ولا تفريغ سلة
    expect(await stockOf(RICE)).toBe(40);
    const cart = (await as(customer).get('/cart').expect(200)).body.data;
    expect(cart.items).toHaveLength(2);
  });

  it('first-order coupon: preview discount, cap, checkout applies once with audit', async () => {
    const address = await createAddress();
    const status = (await as(customer).get('/coupons/first-order').expect(200)).body.data;
    expect(status.eligible).toBe(true);
    expect(status.code).toBe('FIRST10');

    await addToCart(customer, COFFEE, 2); // 23600 → خصم 2360
    const preview = await as(customer)
      .post('/checkout/preview')
      .send({ addressId: address.id, couponCode: 'first10' })
      .expect(200);
    expect(preview.body.data.discountYer).toBe(2_360);
    expect(preview.body.data.totalEstimateYer).toBe(23_600 - 2_360 + 1_000);
    // المعاينة لا تستهلك الكوبون
    expect(
      (await as(customer).get('/coupons/first-order').expect(200)).body.data.eligible,
    ).toBe(true);

    const res = await as(customer)
      .post('/checkout')
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(201);
    expect(res.body.data.discountYer).toBe(2_360);
    expect(res.body.data.couponCode).toBe('FIRST10');
    expect(res.body.data.totalYer).toBe(22_240);

    const after = (await as(customer).get('/coupons/first-order').expect(200)).body.data;
    expect(after.eligible).toBe(false);
    expect(after.alreadyUsed).toBe(true);

    const audit = (await as(admin).get('/admin/coupons/audit').expect(200)).body.data;
    expect(audit.some((e: any) => e.action === 'coupon_applied' && e.discountYer === 2360)).toBe(true);
  });

  it('coupon cap: discount never exceeds 5000 or the subtotal', async () => {
    const address = await createAddress();
    await addToCart(customer, COFFEE, 6); // 70800 → 10% = 7080 تُسقف عند 5000
    const preview = await as(customer)
      .post('/checkout/preview')
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(200);
    expect(preview.body.data.discountYer).toBe(5_000);
    expect(preview.body.data.discountYer).toBeLessThanOrEqual(preview.body.data.subtotalYer);
  });

  it('coupon errors: unknown, below minimum, already used, not first order', async () => {
    const address = await createAddress();
    await addToCart(customer, OIL, 1); // 4200 < 10000
    let res = await as(customer)
      .post('/checkout/preview')
      .send({ addressId: address.id, couponCode: 'NOPE99' })
      .expect(404); // الدفعة 19: غير الموجود والخاص لغير المستهدف سواء
    expect(res.body.code).toBe('COUPON_NOT_FOUND');
    expect(res.body.messageAr).toBeTruthy();

    res = await as(customer)
      .post('/checkout/preview')
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(400);
    expect(res.body.code).toBe('COUPON_MIN_SUBTOTAL');

    // إتمام دون كوبون ثم محاولة الكوبون في طلب ثانٍ = غير مؤهل
    await addToCart(customer, RICE, 2);
    await as(customer).post('/checkout').send({ addressId: address.id }).expect(201);
    await addToCart(customer, RICE, 2);
    res = await as(customer)
      .post('/checkout')
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(409);
    expect(res.body.code).toBe('COUPON_FIRST_ORDER_ONLY');
    // السلة باقية والمخزون لم يُحجز للطلب الفاشل
    expect((await as(customer).get('/cart').expect(200)).body.data.items).toHaveLength(1);
    expect(await stockOf(RICE)).toBe(38);

    // عميل استخدم الكوبون فعلاً ثم حاول ثانية
    const addr2 = await createAddress(customer2);
    await addToCart(customer2, RICE, 2);
    await as(customer2)
      .post('/checkout')
      .send({ addressId: addr2.id, couponCode: 'FIRST10' })
      .expect(201);
    await addToCart(customer2, RICE, 2);
    res = await as(customer2)
      .post('/checkout/preview')
      .send({ addressId: addr2.id, couponCode: 'FIRST10' })
      .expect(409);
    expect(res.body.code).toBe('COUPON_ALREADY_USED');

    const audit = (await as(admin).get('/admin/coupons/audit').expect(200)).body.data;
    const reasons = audit
      .filter((e: any) => e.action === 'coupon_rejected')
      .map((e: any) => e.reasonCode);
    expect(reasons).toEqual(
      expect.arrayContaining([
        'COUPON_NOT_FOUND',
        'COUPON_MIN_SUBTOTAL',
        'COUPON_FIRST_ORDER_ONLY',
        'COUPON_ALREADY_USED',
      ]),
    );
  });

  it('expired coupon rejected via injected clock', async () => {
    await app.close();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CHECKOUT_CLOCK)
      .useValue(() => Date.parse('2028-06-01T00:00:00.000Z'))
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    catalog = moduleRef.get(CatalogService);
    customer = await login('770000001');
    const address = await createAddress();
    await addToCart(customer, RICE, 2);
    const res = await as(customer)
      .post('/checkout/preview')
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(400);
    expect(res.body.code).toBe('COUPON_EXPIRED');
  });

  it('idempotency: same key+body replays same order, different body 409, no double stock/coupon', async () => {
    const address = await createAddress();
    await addToCart(customer, RICE, 2);
    const first = await as(customer)
      .post('/checkout')
      .set('Idempotency-Key', 'checkout-abc-123')
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(201);
    expect(first.body.meta.idempotentReplay).toBe(false);
    expect(await stockOf(RICE)).toBe(38);

    const replay = await as(customer)
      .post('/checkout')
      .set('Idempotency-Key', 'checkout-abc-123')
      .send({ addressId: address.id, couponCode: 'FIRST10' })
      .expect(200);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.meta.idempotentReplay).toBe(true);
    expect(await stockOf(RICE)).toBe(38);

    const orders = (await as(customer).get('/orders').expect(200)).body.data;
    expect(orders).toHaveLength(1);

    await as(customer)
      .post('/checkout')
      .set('Idempotency-Key', 'checkout-abc-123')
      .send({ addressId: address.id, notes: 'جسم مختلف' })
      .expect(409);

    await as(customer)
      .post('/checkout')
      .set('Idempotency-Key', 'bad key!')
      .send({ addressId: address.id })
      .expect(400);
  });

  it('concurrent double checkout creates one order only', async () => {
    const address = await createAddress();
    await addToCart(customer, RICE, 2);
    const [a, b] = await Promise.all([
      as(customer).post('/checkout').send({ addressId: address.id }),
      as(customer).post('/checkout').send({ addressId: address.id }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 400]); // الثاني يجد السلة فارغة
    const orders = (await as(customer).get('/orders').expect(200)).body.data;
    expect(orders).toHaveLength(1);
    expect(await stockOf(RICE)).toBe(38);
  });

  it('carts are isolated per customer', async () => {
    await addToCart(customer, RICE, 3);
    const other = (await as(customer2).get('/cart').expect(200)).body.data;
    expect(other.items).toHaveLength(0);
  });

  it('direct order endpoint cannot smuggle a discount', async () => {
    const res = await as(customer)
      .post('/orders')
      .send({
        customerName: 'شهاب وهان',
        phone: '771234567',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير',
        items: [{ ...RICE, quantity: 2 }],
        paymentMethod: 'cod',
        discountYer: 19_000,
        couponCode: 'FIRST10',
      })
      .expect(201);
    expect(res.body.data.discountYer).toBe(0);
    expect(res.body.data.totalYer).toBe(20_000);
  });
});
