import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module';
import { AUTH_CLOCK } from '../src/auth/auth.service';
import { CatalogModule } from '../src/catalog/catalog.module';
import { OrdersModule } from '../src/orders/orders.module';
import { RegionsModule } from '../src/regions/regions.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * مستخدمون تجريبيون موسومون مزروعون في قاعدة اختبار معزولة (DB-7):
 * عميل 770000001، عميل ثانٍ 770000002، بائع متجر النور 770000003،
 * إدارة 770000004، سائق 770000005. الدخول بـ OTP تجريبي مكشوف للاختبار فقط.
 * منتج البائع التجريبي: prod-basmati-rice؛ منتج بائع آخر: prod-sunflower-oil.
 */

const PHONES = {
  customer: '770000001',
  customer2: '770000002',
  seller: '770000003',
  admin: '770000004',
  driver: '770000005',
};

function validOrder(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customerName: 'عميل تجريبي',
    phone: '770000001',
    governorateCode: 'sanaa-city',
    districtCode: 'al-tahrir',
    address: 'شارع التحرير، قرب الجامعة',
    items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
    paymentMethod: 'cod',
    ...overrides,
  };
}

describe('Auth — OTP, JWT, refresh rotation, RBAC', () => {
  let app: INestApplication;
  let nowMs: number;

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    nowMs = Date.parse('2026-12-18T12:00:00.000Z');
    const moduleRef = await Test.createTestingModule({
      imports: [AuthModule, CatalogModule, OrdersModule, RegionsModule],
    })
      .overrideProvider(AUTH_CLOCK)
      .useValue(() => nowMs)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  function requestOtp(phone: string) {
    return http().post('/auth/otp/request').send({ phone });
  }

  async function login(phone: string) {
    const req = await requestOtp(phone).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data as {
      user: { id: string; role: string; isDemo: boolean; sellerId?: string };
      tokens: { accessToken: string; refreshToken: string; expiresInSeconds: number };
      isNewUser: boolean;
    };
  }

  it('rejects an invalid Yemeni phone with bilingual 400', async () => {
    const res = await requestOtp('12345').expect(400);
    expect(res.body.code).toBe('INVALID_PHONE');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });

  it('logs in the demo customer via OTP and /auth/me returns the identity', async () => {
    const data = await login(PHONES.customer);
    expect(data.user.role).toBe('customer');
    expect(data.user.isDemo).toBe(true);
    expect(data.isNewUser).toBe(false);
    expect(data.tokens.expiresInSeconds).toBe(900);
    const me = await http().get('/auth/me').set(bearer(data.tokens.accessToken)).expect(200);
    expect(me.body.data.phone).toBe('+967770000001');
    expect(me.body.data.role).toBe('customer');
  });

  it('registers a new phone as a customer on first OTP verification', async () => {
    const data = await login('771234567');
    expect(data.isNewUser).toBe(true);
    expect(data.user.role).toBe('customer');
    expect(data.user.isDemo).toBe(false);
  });

  it('wrong OTP is 401 and the correct code still works afterwards', async () => {
    const req = await requestOtp(PHONES.customer).expect(200);
    const wrong = req.body.data.devOtp === '000000' ? '111111' : '000000';
    const res = await http()
      .post('/auth/otp/verify')
      .send({ phone: PHONES.customer, code: wrong })
      .expect(401);
    expect(res.body.code).toBe('OTP_INVALID');
    await http()
      .post('/auth/otp/verify')
      .send({ phone: PHONES.customer, code: req.body.data.devOtp })
      .expect(200);
  });

  it('expired OTP is rejected', async () => {
    const req = await requestOtp(PHONES.customer).expect(200);
    nowMs += 6 * 60 * 1000; // الصلاحية 5 دقائق
    const res = await http()
      .post('/auth/otp/verify')
      .send({ phone: PHONES.customer, code: req.body.data.devOtp })
      .expect(401);
    expect(res.body.code).toBe('OTP_INVALID');
  });

  it('locks the OTP after 5 wrong attempts, even for the correct code', async () => {
    const req = await requestOtp(PHONES.customer).expect(200);
    const wrong = req.body.data.devOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i += 1) {
      await http()
        .post('/auth/otp/verify')
        .send({ phone: PHONES.customer, code: wrong })
        .expect(401);
    }
    const fifth = await http()
      .post('/auth/otp/verify')
      .send({ phone: PHONES.customer, code: wrong })
      .expect(429);
    expect(fifth.body.code).toBe('OTP_RATE_LIMITED');
    await http()
      .post('/auth/otp/verify')
      .send({ phone: PHONES.customer, code: req.body.data.devOtp })
      .expect(429);
  });

  it('enforces resend cooldown and hourly send limit', async () => {
    await requestOtp(PHONES.customer).expect(200);
    const tooSoon = await requestOtp(PHONES.customer).expect(429);
    expect(tooSoon.body.code).toBe('OTP_RATE_LIMITED');
    // 4 إرسالات أخرى بعد فترات التهدئة = 5 في الساعة، والسادس يُرفض.
    for (let i = 0; i < 4; i += 1) {
      nowMs += 61 * 1000;
      await requestOtp(PHONES.customer).expect(200);
    }
    nowMs += 61 * 1000;
    const limited = await requestOtp(PHONES.customer).expect(429);
    expect(limited.body.code).toBe('OTP_RATE_LIMITED');
  });

  it('refresh rotates the token; reusing the old one revokes the session family', async () => {
    const data = await login(PHONES.customer);
    const refreshed = await http()
      .post('/auth/refresh')
      .send({ refreshToken: data.tokens.refreshToken })
      .expect(200);
    const newRefresh = refreshed.body.data.tokens.refreshToken as string;
    expect(newRefresh).not.toBe(data.tokens.refreshToken);

    const reuse = await http()
      .post('/auth/refresh')
      .send({ refreshToken: data.tokens.refreshToken })
      .expect(401);
    expect(reuse.body.code).toBe('REFRESH_REUSE_DETECTED');
    // الدفعة 23: جلسة العائلة الجديدة أُبطلت أيضاً كإجراء أمني.
    await http().post('/auth/refresh').send({ refreshToken: newRefresh }).expect(401);
  });

  it('logout revokes the refresh session', async () => {
    const data = await login(PHONES.customer);
    await http()
      .post('/auth/logout')
      .set(bearer(data.tokens.accessToken))
      .send({ refreshToken: data.tokens.refreshToken })
      .expect(200);
    await http()
      .post('/auth/refresh')
      .send({ refreshToken: data.tokens.refreshToken })
      .expect(401);
  });

  it('missing, tampered and expired access tokens are 401', async () => {
    await http().get('/auth/me').expect(401);
    const data = await login(PHONES.customer);
    const tampered = `${data.tokens.accessToken.slice(0, -2)}xx`;
    await http().get('/auth/me').set(bearer(tampered)).expect(401);
    nowMs += 16 * 60 * 1000; // عمر الوصول 15 دقيقة
    await http().get('/auth/me').set(bearer(data.tokens.accessToken)).expect(401);
  });

  it('catalog reading is public but orders require sign-in', async () => {
    await http().get('/catalog/products').expect(200);
    await http().get('/regions/governorates').expect(200);
    await http().post('/orders').send(validOrder()).expect(401);
    await http().get('/orders').expect(401);
  });

  it('only customers create orders; seller/admin/driver get 403', async () => {
    for (const phone of [PHONES.seller, PHONES.admin, PHONES.driver]) {
      const data = await login(phone);
      const res = await http()
        .post('/orders')
        .set(bearer(data.tokens.accessToken))
        .send(validOrder())
        .expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    }
  });

  it('customer cannot change status; driver has no order access yet', async () => {
    const customer = await login(PHONES.customer);
    const driver = await login(PHONES.driver);
    const created = await http()
      .post('/orders')
      .set(bearer(customer.tokens.accessToken))
      .send(validOrder())
      .expect(201);
    const orderId = created.body.data.id as string;
    expect(created.body.data.customerId).toBe(customer.user.id);
    expect(created.body.data.items[0].sellerId).toBe('seller-alnoor-demo');

    await http()
      .patch(`/orders/${orderId}/status`)
      .set(bearer(customer.tokens.accessToken))
      .send({ status: 'confirmed' })
      .expect(403);
    await http().get('/orders').set(bearer(driver.tokens.accessToken)).expect(403);
    await http().get(`/orders/${orderId}`).set(bearer(driver.tokens.accessToken)).expect(403);
  });

  it('seller confirms/prepares own order; out/delivered only via shipment (batch 5)', async () => {
    const customer = await login(PHONES.customer);
    const seller = await login(PHONES.seller);
    const admin = await login(PHONES.admin);
    const created = await http()
      .post('/orders')
      .set(bearer(customer.tokens.accessToken))
      .send(validOrder())
      .expect(201);
    const orderId = created.body.data.id as string;

    for (const status of ['confirmed', 'preparing']) {
      await http()
        .patch(`/orders/${orderId}/status`)
        .set(bearer(seller.tokens.accessToken))
        .send({ status })
        .expect(200);
    }
    for (const token of [seller.tokens.accessToken, admin.tokens.accessToken]) {
      const deliver = await http()
        .patch(`/orders/${orderId}/status`)
        .set(bearer(token))
        .send({ status: 'delivered' })
        .expect(409);
      expect(deliver.body.code).toBe('DELIVERY_VIA_SHIPMENT_REQUIRED');
    }
    await http()
      .post(`/orders/${orderId}/cancel`)
      .set(bearer(seller.tokens.accessToken))
      .expect(403);
    const fetched = await http()
      .get(`/orders/${orderId}`)
      .set(bearer(admin.tokens.accessToken))
      .expect(200);
    expect(fetched.body.data.status).toBe('preparing');
    const actors = fetched.body.data.auditLog.map((e: { actorRole?: string }) => e.actorRole);
    expect(actors).toEqual(['customer', 'seller', 'seller']);
  });

  it('isolates orders: another customer gets 404 and an empty list', async () => {
    const customer = await login(PHONES.customer);
    const other = await login(PHONES.customer2);
    const created = await http()
      .post('/orders')
      .set(bearer(customer.tokens.accessToken))
      .send(validOrder())
      .expect(201);
    const orderId = created.body.data.id as string;

    await http().get(`/orders/${orderId}`).set(bearer(other.tokens.accessToken)).expect(404);
    const otherList = await http().get('/orders').set(bearer(other.tokens.accessToken)).expect(200);
    expect(otherList.body.data).toHaveLength(0);
    const ownList = await http()
      .get('/orders')
      .set(bearer(customer.tokens.accessToken))
      .expect(200);
    expect(ownList.body.data).toHaveLength(1);
    // إلغاء طلب الغير غير ممكن أيضاً.
    await http()
      .post(`/orders/${orderId}/cancel`)
      .set(bearer(other.tokens.accessToken))
      .expect(404);
  });

  it('seller sees only orders containing own products', async () => {
    const customer = await login(PHONES.customer);
    const seller = await login(PHONES.seller);
    await http()
      .post('/orders')
      .set(bearer(customer.tokens.accessToken))
      .send(validOrder())
      .expect(201);
    const foreign = await http()
      .post('/orders')
      .set(bearer(customer.tokens.accessToken))
      .send(
        validOrder({
          items: [{ productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l', quantity: 1 }],
        }),
      )
      .expect(201);
    const list = await http().get('/orders').set(bearer(seller.tokens.accessToken)).expect(200);
    expect(list.body.data).toHaveLength(1);
    await http()
      .get(`/orders/${foreign.body.data.id}`)
      .set(bearer(seller.tokens.accessToken))
      .expect(404);
  });

  it('auth audit is admin-only and contains no codes or tokens', async () => {
    const customer = await login(PHONES.customer);
    const admin = await login(PHONES.admin);
    await http().get('/auth/audit').set(bearer(customer.tokens.accessToken)).expect(403);
    const res = await http().get('/auth/audit').set(bearer(admin.tokens.accessToken)).expect(200);
    const actions = res.body.data.map((e: { action: string }) => e.action);
    expect(actions).toContain('otp_requested');
    expect(actions).toContain('otp_verified');
    const serialized = JSON.stringify(res.body.data);
    expect(serialized).not.toContain(customer.tokens.refreshToken);
    expect(serialized).not.toContain('devOtp');
  });

  it('does not expose the OTP when dev exposure is off', async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'false';
    const moduleRef = await Test.createTestingModule({ imports: [AuthModule] }).compile();
    const localApp = moduleRef.createNestApplication();
    await localApp.init();
    try {
      const res = await request(localApp.getHttpServer())
        .post('/auth/otp/request')
        .send({ phone: PHONES.customer })
        .expect(200);
      expect(res.body.data.isDemoOtp).toBe(true);
      expect(res.body.data.devOtp).toBeUndefined();
    } finally {
      await localApp.close();
      process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    }
  });
});
