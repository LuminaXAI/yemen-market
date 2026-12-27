import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CatalogModule } from '../src/catalog/catalog.module';
import { CatalogService } from '../src/catalog/catalog.service';
import { OrdersModule } from '../src/orders/orders.module';
import { OrdersService } from '../src/orders/orders.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * بيانات حقيقية من كتالوج التجربة (src/catalog/catalog.repository.ts):
 * - prod-basmati-rice / var-rice-5kg:  9500 ريال، مخزون 40
 * - prod-basmati-rice / var-rice-10kg: 18500 ريال (9500+9000)، مخزون 25
 * - prod-basmati-rice / var-rice-20kg: مخزون 0 (نافد)
 * - prod-sunflower-oil / var-oil-1-5l: 4200 ريال، مخزون 60
 * - prod-yemeni-coffee / var-coffee-500g: 11800 ريال، مخزون 32
 * - prod-coffee-qishr / var-qishr-250g: مخزون 0 (نافد)
 * مديريات العيّنة: al-tahrir تتبع sanaa-city، وsira تتبع aden.
 */

const RICE_5KG = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
const RICE_10KG = { productId: 'prod-basmati-rice', variantId: 'var-rice-10kg' };
const RICE_20KG = { productId: 'prod-basmati-rice', variantId: 'var-rice-20kg' };
const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l' };
const COFFEE = { productId: 'prod-yemeni-coffee', variantId: 'var-coffee-500g' };
const QISHR = { productId: 'prod-coffee-qishr', variantId: 'var-qishr-250g' };

function validOrder(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customerName: 'شهاب وهان',
    phone: '0771234567',
    governorateCode: 'sanaa-city',
    districtCode: 'al-tahrir',
    address: 'شارع التحرير، قرب الجامعة',
    items: [{ ...RICE_5KG, quantity: 2 }],
    paymentMethod: 'cod',
    ...overrides,
  };
}

describe('Orders — cash on delivery core', () => {
  let app: INestApplication;
  let catalog: CatalogService;
  let customerToken: string;
  let adminToken: string;

  // دخول حقيقي عبر OTP التجريبي الموسوم (كشف الرمز للتطوير/الاختبار فقط).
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

  // قاعدة اختبار تُعاد لSeed نظيف لكل اختبار: لا تسرّب بين الاختبارات.
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    const moduleRef = await Test.createTestingModule({
      imports: [OrdersModule, CatalogModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    catalog = moduleRef.get(CatalogService);
    customerToken = await login('770000001'); // عميل تجريبي
    adminToken = await login('770000004'); // إدارة تجريبية
  });

  afterEach(async () => {
    await app.close();
  });

  // إنشاء الطلب بهوية العميل، وبقية العمليات بهوية الإدارة (كما في التشغيل الحقيقي).
  const http = () => {
    const base = request(app.getHttpServer());
    const wrap = (method: 'post' | 'get' | 'patch') => (url: string) =>
      base[method](url).set(
        'Authorization',
        `Bearer ${method === 'post' && url === '/orders' ? customerToken : adminToken}`,
      );
    return { post: wrap('post'), get: wrap('get'), patch: wrap('patch') };
  };

  async function stockOf(item: { productId: string; variantId: string }): Promise<number> {
    const { variant } = await catalog.getVariant(item.productId, item.variantId);
    return variant.stock;
  }

  async function createOrder(overrides: Record<string, unknown> = {}) {
    const res = await http().post('/orders').send(validOrder(overrides)).expect(201);
    return res.body.data;
  }

  it('creates a COD order: totals, sanaa-city delivery fee, phone normalization, stock reserved', async () => {
    const res = await http()
      .post('/orders')
      .send(
        validOrder({
          items: [
            { ...RICE_5KG, quantity: 2 }, // 2 × 9500 = 19000
            { ...OIL, quantity: 1 }, // 4200
          ],
        }),
      )
      .expect(201);

    const order = res.body.data;
    expect(order.orderNumber).toMatch(/^YM-\d{8}-\d{4}$/);
    expect(order.status).toBe('pending_confirmation');
    expect(order.paymentMethod).toBe('cod');
    expect(order.phone).toBe('+967771234567');
    expect(order.subtotalYer).toBe(23_200);
    expect(order.deliveryFeeYer).toBe(1_000); // أمانة العاصمة
    expect(order.totalYer).toBe(24_200);
    expect(order.items).toHaveLength(2);
    expect(order.items[0].unitPriceYer).toBe(9_500);
    expect(order.items[0].lineTotalYer).toBe(19_000);
    expect(order.auditLog).toHaveLength(1);
    expect(order.auditLog[0]).toMatchObject({
      action: 'created',
      fromStatus: null,
      toStatus: 'pending_confirmation',
    });

    expect(await stockOf(RICE_5KG)).toBe(38); // 40 - 2 محجوزة
    expect(await stockOf(OIL)).toBe(59);
  });

  it('charges the aden/taiz delivery fee (2000) in Aden', async () => {
    const order = await createOrder({
      governorateCode: 'aden',
      districtCode: 'sira',
      items: [{ ...COFFEE, quantity: 1 }],
    });
    expect(order.subtotalYer).toBe(11_800);
    expect(order.deliveryFeeYer).toBe(2_000);
    expect(order.totalYer).toBe(13_800);
  });

  it('delivery is free when subtotal reaches 50000 YER', async () => {
    const order = await createOrder({
      items: [{ ...RICE_10KG, quantity: 3 }], // 3 × 18500 = 55500
    });
    expect(order.subtotalYer).toBe(55_500);
    expect(order.deliveryFeeYer).toBe(0);
    expect(order.totalYer).toBe(55_500);
    expect(await stockOf(RICE_10KG)).toBe(22);
  });

  it('accepts the international phone form and normalizes it', async () => {
    const order = await createOrder({ phone: '+967 771 234 567' });
    expect(order.phone).toBe('+967771234567');
  });

  it('accepts the common bare Yemeni form 7xxxxxxxx and normalizes it', async () => {
    const order = await createOrder({ phone: '771234567' });
    expect(order.phone).toBe('+967771234567');
  });

  it('rejects an invalid phone with bilingual 400', async () => {
    const res = await http()
      .post('/orders')
      .send(validOrder({ phone: '12345' }))
      .expect(400);
    expect(res.body.code).toBe('INVALID_PHONE');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });

  it('rejects a district that does not belong to the governorate', async () => {
    const res = await http()
      .post('/orders')
      .send(validOrder({ governorateCode: 'aden', districtCode: 'al-tahrir' }))
      .expect(400);
    expect(res.body.code).toBe('INVALID_DISTRICT');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });

  it('rejects an unknown governorate', async () => {
    const res = await http()
      .post('/orders')
      .send(validOrder({ governorateCode: 'atlantis' }))
      .expect(400);
    expect(res.body.code).toBe('INVALID_GOVERNORATE');
  });

  it('rejects non-COD payment, empty items and non-positive quantities', async () => {
    const card = await http()
      .post('/orders')
      .send(validOrder({ paymentMethod: 'card' }))
      .expect(400);
    expect(card.body.code).toBe('UNSUPPORTED_PAYMENT_METHOD');

    await http().post('/orders').send(validOrder({ items: [] })).expect(400);
    await http()
      .post('/orders')
      .send(validOrder({ items: [{ ...RICE_5KG, quantity: 0 }] }))
      .expect(400);
    await http()
      .post('/orders')
      .send(validOrder({ items: [{ ...RICE_5KG, quantity: 1.5 }] }))
      .expect(400);
    expect(await stockOf(RICE_5KG)).toBe(40); // لم يُحجز شيء
  });

  it('unknown product returns bilingual 404', async () => {
    const res = await http()
      .post('/orders')
      .send(
        validOrder({
          items: [{ productId: 'prod-does-not-exist', variantId: 'var-x', quantity: 1 }],
        }),
      )
      .expect(404);
    expect(res.body.code).toBeTruthy();
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });

  it('unknown variant returns bilingual 404 and reserves nothing', async () => {
    const res = await http()
      .post('/orders')
      .send(
        validOrder({
          items: [
            { ...RICE_5KG, quantity: 1 },
            { productId: 'prod-basmati-rice', variantId: 'var-nope', quantity: 1 },
          ],
        }),
      )
      .expect(404);
    expect(res.body.messageAr).toBeTruthy();
    expect(await stockOf(RICE_5KG)).toBe(40);
  });

  it('insufficient stock returns 409 and releases the partial reservation', async () => {
    const res = await http()
      .post('/orders')
      .send(
        validOrder({
          items: [
            { ...RICE_5KG, quantity: 2 }, // يُحجز أولاً
            { ...QISHR, quantity: 1 }, // مخزونه 0 → يفشل
          ],
        }),
      )
      .expect(409);
    expect(res.body.code).toBeTruthy();
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
    // الحجز الجزئي حُرّر: مخزون الأرز عاد كما كان ولم يُنشأ طلب
    expect(await stockOf(RICE_5KG)).toBe(40);
    const list = await http().get('/orders').expect(200);
    expect(list.body.meta.count).toBe(0);
  });

  it('ordering more than the available stock returns 409', async () => {
    await http()
      .post('/orders')
      .send(validOrder({ items: [{ ...RICE_20KG, quantity: 1 }] })) // مخزون 0
      .expect(409);
    await http()
      .post('/orders')
      .send(validOrder({ items: [{ ...RICE_5KG, quantity: 41 }] })) // المخزون 40
      .expect(409);
    expect(await stockOf(RICE_5KG)).toBe(40);
  });

  it('walks confirm/prepare, then out/delivered only via shipment flow (batch 5)', async () => {
    const order = await createOrder();
    for (const status of ['confirmed', 'preparing']) {
      const res = await http()
        .patch(`/orders/${order.id}/status`)
        .send({ status })
        .expect(200);
      expect(res.body.data.status).toBe(status);
    }
    for (const status of ['out_for_delivery', 'delivered']) {
      const res = await http()
        .patch(`/orders/${order.id}/status`)
        .send({ status })
        .expect(409);
      expect(res.body.code).toBe('DELIVERY_VIA_SHIPMENT_REQUIRED');
    }
    const fetched = await http().get(`/orders/${order.id}`).expect(200);
    expect(fetched.body.data.status).toBe('preparing');
    expect(await stockOf(RICE_5KG)).toBe(38);
  });

  it('rejects invalid transitions and unknown status values', async () => {
    const order = await createOrder();

    const skip = await http()
      .patch(`/orders/${order.id}/status`)
      .send({ status: 'delivered' })
      .expect(409);
    expect(skip.body.code).toBe('DELIVERY_VIA_SHIPMENT_REQUIRED');
    expect(skip.body.messageAr).toBeTruthy();

    await http()
      .patch(`/orders/${order.id}/status`)
      .send({ status: 'preparing' }) // تخطي confirmed
      .expect(409);

    const bogus = await http()
      .patch(`/orders/${order.id}/status`)
      .send({ status: 'shipped' })
      .expect(400);
    expect(bogus.body.code).toBe('INVALID_ORDER_STATUS');

    const fetched = await http().get(`/orders/${order.id}`).expect(200);
    expect(fetched.body.data.status).toBe('pending_confirmation');
  });

  it('cancelling before delivery releases the reserved stock exactly once', async () => {
    const order = await createOrder(); // أرز ×2
    expect(await stockOf(RICE_5KG)).toBe(38);

    const res = await http().post(`/orders/${order.id}/cancel`).expect(200);
    expect(res.body.data.status).toBe('cancelled');
    expect(await stockOf(RICE_5KG)).toBe(40);

    // إلغاء ثانٍ مرفوض ولا يحرّر المخزون مرة أخرى
    await http().post(`/orders/${order.id}/cancel`).expect(409);
    expect(await stockOf(RICE_5KG)).toBe(40);
  });

  it('cancelling via PATCH status also releases stock', async () => {
    const order = await createOrder();
    await http().patch(`/orders/${order.id}/status`).send({ status: 'confirmed' }).expect(200);
    const res = await http()
      .patch(`/orders/${order.id}/status`)
      .send({ status: 'cancelled' })
      .expect(200);
    expect(res.body.data.status).toBe('cancelled');
    expect(await stockOf(RICE_5KG)).toBe(40);
  });

  it('cancellation after out_for_delivery is rejected and stock stays reserved', async () => {
    const order = await createOrder();
    for (const status of ['confirmed', 'preparing']) {
      await http().patch(`/orders/${order.id}/status`).send({ status }).expect(200);
    }
    // الخروج للتوصيل يقوده مسار الشحنة؛ هنا نحاكيه بمزامنة الخدمة الداخلية.
    const ordersService = app.get(OrdersService);
    await ordersService.syncStatusFromDelivery(
      { userId: 'user-demo-driver', phone: '+967770000005', role: 'driver', isDemo: true },
      order.id,
      'out_for_delivery',
    );
    const res = await http().post(`/orders/${order.id}/cancel`).expect(409);
    expect(res.body.code).toBe('ORDER_CANNOT_BE_CANCELLED');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();

    const fetched = await http().get(`/orders/${order.id}`).expect(200);
    expect(fetched.body.data.status).toBe('out_for_delivery');
    expect(await stockOf(RICE_5KG)).toBe(38);
  });

  it('records an audit entry for creation, each transition and cancellation', async () => {
    const order = await createOrder();
    await http().patch(`/orders/${order.id}/status`).send({ status: 'confirmed' }).expect(200);
    await http().post(`/orders/${order.id}/cancel`).expect(200);

    const fetched = await http().get(`/orders/${order.id}`).expect(200);
    const log = fetched.body.data.auditLog;
    expect(log.map((e: { action: string }) => e.action)).toEqual([
      'created',
      'status_changed',
      'cancelled',
    ]);
    expect(log[1]).toMatchObject({ fromStatus: 'pending_confirmation', toStatus: 'confirmed' });
    expect(log[2]).toMatchObject({ fromStatus: 'confirmed', toStatus: 'cancelled' });
    for (const entry of log) expect(entry.at).toBeTruthy();
  });

  it('GET unknown order returns bilingual 404', async () => {
    const res = await http().get('/orders/no-such-id').expect(404);
    expect(res.body.code).toBe('ORDER_NOT_FOUND');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });

  it('lists orders with optional status and phone filters', async () => {
    const first = await createOrder();
    await createOrder({ phone: '0739876543' });
    await http()
      .patch(`/orders/${first.id}/status`)
      .send({ status: 'confirmed' })
      .expect(200);

    const all = await http().get('/orders').expect(200);
    expect(all.body.meta.count).toBe(2);
    expect(all.body.data).toHaveLength(2);

    const confirmed = await http().get('/orders?status=confirmed').expect(200);
    expect(confirmed.body.meta.count).toBe(1);
    expect(confirmed.body.data[0].id).toBe(first.id);

    // فلتر الهاتف يقبل الصيغة المحلية ويطبّعها
    const byPhone = await http().get('/orders?phone=0771234567').expect(200);
    expect(byPhone.body.meta.count).toBe(1);
    expect(byPhone.body.data[0].phone).toBe('+967771234567');

    await http().get('/orders?status=bogus').expect(400);
  });

  it('order numbers are unique across orders', async () => {
    const a = await createOrder();
    const b = await createOrder();
    expect(a.orderNumber).not.toBe(b.orderNumber);
    expect(a.id).not.toBe(b.id);
  });
});
