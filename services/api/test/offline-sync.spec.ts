import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 27: مزامنة إجراءات عدم الاتصال (PWA) — مفضلة وسلة فقط،
 * مفاتيح عدم تكرار بمطالبة ذرية ونتيجة محفوظة، تعرّض سعر/مخزون
 * يُحسم خادمياً بلا تطبيق عند التعارض، رفض إتمام/دفع/تحصيل، عزل
 * حسابات وتزامن. كلها ضد PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001',
  customer2: '770000002',
  seller: '770000003',
};

describe('Offline sync — favorites/cart only (batch 27)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function sql(text: string, params: unknown[] = []) {
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DIRECT_URL });
    await client.connect();
    try {
      return await client.query(text, params as never[]);
    } finally {
      await client.end();
    }
  }

  const sync = (role: string, actions: unknown[]) =>
    http().post('/customer/sync/actions').set(as(role)).send({ actions });

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => {
    await app.close();
  });

  it('applies favorite and cart actions and replays duplicates without doubling', async () => {
    const actions = [
      { key: 'sync-key-fav-1', type: 'favorite.add', productId: 'prod-yemeni-coffee' },
      {
        key: 'sync-key-cart-1',
        type: 'cart.add',
        productId: 'prod-yemeni-coffee',
        variantId: 'var-coffee-500g',
        quantity: 2,
        expectedUnitPriceYer: 11800,
      },
    ];
    const first = await sync('customer', actions).expect(200);
    expect(first.body.data.results.map((r: { status: string }) => r.status)).toEqual([
      'applied',
      'applied',
    ]);
    expect(first.body.data.results[1].quantityInCart).toBe(2);

    // إعادة إرسال الدفعة نفسها (انقطع الرد): duplicate وبلا أثر ثانٍ.
    const replay = await sync('customer', actions).expect(200);
    expect(replay.body.data.results.map((r: { status: string }) => r.status)).toEqual([
      'duplicate',
      'duplicate',
    ]);
    const cart = await http().get('/cart').set(as('customer')).expect(200);
    const line = cart.body.data.items.find(
      (i: { variantId: string }) => i.variantId === 'var-coffee-500g',
    );
    expect(line.quantity).toBe(2);
    const favorites = await http().get('/customer/favorites').set(as('customer')).expect(200);
    expect(favorites.body.data.items).toHaveLength(1);
    const claims = await sql('SELECT count(*)::int AS n FROM offline_sync_actions');
    expect(claims.rows[0].n).toBe(2);
  });

  it('concurrent same-key cart adds apply exactly once', async () => {
    const action = {
      key: 'sync-key-race-1',
      type: 'cart.add',
      productId: 'prod-yemeni-coffee',
      variantId: 'var-coffee-500g',
      quantity: 3,
      expectedUnitPriceYer: 11800,
    };
    const [a, b] = await Promise.all([
      sync('customer', [action]),
      sync('customer', [action]),
    ]);
    const statuses = [a.body.data.results[0].status, b.body.data.results[0].status].sort();
    expect(statuses).toEqual(['applied', 'duplicate']);
    const rows = await sql(
      'SELECT quantity FROM cart_items WHERE variant_id = $1',
      ['var-coffee-500g'],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].quantity).toBe(3);
  });

  it('price change while offline is a conflict with no application, then confirmation applies', async () => {
    // السعر تغيّر أثناء الانقطاع: المتوقع قديم.
    const conflict = await sync('customer', [
      {
        key: 'sync-key-price-1',
        type: 'cart.add',
        productId: 'prod-yemeni-coffee',
        variantId: 'var-coffee-500g',
        quantity: 1,
        expectedUnitPriceYer: 10000,
      },
    ]).expect(200);
    const result = conflict.body.data.results[0];
    expect(result.status).toBe('conflict');
    expect(result.code).toBe('PRICE_CHANGED');
    expect(result.expectedUnitPriceYer).toBe(10000);
    expect(result.currentUnitPriceYer).toBe(11800);
    const cart = await http().get('/cart').set(as('customer')).expect(200);
    expect(cart.body.data.items).toHaveLength(0);

    // تأكيد المستخدم بالسعر الحالي = إجراء جديد بمفتاح جديد.
    const confirmed = await sync('customer', [
      {
        key: 'sync-key-price-2',
        type: 'cart.add',
        productId: 'prod-yemeni-coffee',
        variantId: 'var-coffee-500g',
        quantity: 1,
        expectedUnitPriceYer: 11800,
      },
    ]).expect(200);
    expect(confirmed.body.data.results[0].status).toBe('applied');
  });

  it('insufficient stock while offline is a conflict showing availability', async () => {
    await sql('UPDATE product_variants SET stock = 1 WHERE id = $1', ['var-coffee-500g']);
    const res = await sync('customer', [
      {
        key: 'sync-key-stock-1',
        type: 'cart.add',
        productId: 'prod-yemeni-coffee',
        variantId: 'var-coffee-500g',
        quantity: 5,
        expectedUnitPriceYer: 11800,
      },
    ]).expect(200);
    const result = res.body.data.results[0];
    expect(result.status).toBe('conflict');
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(result.availableStock).toBe(1);
    const cart = await http().get('/cart').set(as('customer')).expect(200);
    expect(cart.body.data.items).toHaveLength(0);
  });

  it('rejects checkout/payment/collection and unknown types per action', async () => {
    const res = await sync('customer', [
      { key: 'sync-key-co-1', type: 'checkout', productId: 'prod-yemeni-coffee' },
      { key: 'sync-key-pay-1', type: 'payment.receipt', productId: 'prod-yemeni-coffee' },
      { key: 'sync-key-cod-1', type: 'cod.collect', productId: 'prod-yemeni-coffee' },
    ]).expect(200);
    for (const result of res.body.data.results) {
      expect(result.status).toBe('rejected');
      expect(result.code).toBe('OFFLINE_ACTION_NOT_ALLOWED');
    }
    const orders = await sql('SELECT count(*)::int AS n FROM orders');
    expect(orders.rows[0].n).toBe(0);
  });

  it('hidden product is rejected and favorite/cart removes apply idempotently', async () => {
    await sync('customer', [
      { key: 'sync-key-rm-fav', type: 'favorite.add', productId: 'prod-yemeni-coffee' },
      {
        key: 'sync-key-rm-cart',
        type: 'cart.add',
        productId: 'prod-yemeni-coffee',
        variantId: 'var-coffee-500g',
        quantity: 1,
        expectedUnitPriceYer: 11800,
      },
    ]).expect(200);
    await sql("UPDATE products SET status = 'draft' WHERE id = $1", ['prod-yemeni-coffee']);
    const hidden = await sync('customer', [
      { key: 'sync-key-hidden', type: 'favorite.add', productId: 'prod-yemeni-coffee' },
    ]).expect(200);
    expect(hidden.body.data.results[0].status).toBe('rejected');
    expect(hidden.body.data.results[0].code).toBe('PRODUCT_NOT_FOUND');

    const removes = await sync('customer', [
      { key: 'sync-key-rm-1', type: 'favorite.remove', productId: 'prod-yemeni-coffee' },
      {
        key: 'sync-key-rm-2',
        type: 'cart.remove',
        productId: 'prod-yemeni-coffee',
        variantId: 'var-coffee-500g',
      },
    ]).expect(200);
    expect(removes.body.data.results.map((r: { status: string }) => r.status)).toEqual([
      'applied',
      'applied',
    ]);
    const cart = await http().get('/cart').set(as('customer')).expect(200);
    expect(cart.body.data.items).toHaveLength(0);
  });

  it('same key for another customer is independent; seller and anonymous are refused', async () => {
    const action = {
      key: 'sync-key-shared',
      type: 'favorite.add',
      productId: 'prod-yemeni-coffee',
    };
    const a = await sync('customer', [action]).expect(200);
    const b = await sync('customer2', [action]).expect(200);
    expect(a.body.data.results[0].status).toBe('applied');
    expect(b.body.data.results[0].status).toBe('applied');
    await sync('seller', [action]).expect(403);
    await http().post('/customer/sync/actions').send({ actions: [action] }).expect(401);
  });

  it('validates envelope, batch size, keys and unknown fields', async () => {
    await http().post('/customer/sync/actions').set(as('customer')).send({}).expect(400);
    await http()
      .post('/customer/sync/actions')
      .set(as('customer'))
      .send({ actions: [], extra: 1 })
      .expect(400);
    const tooMany = Array.from({ length: 51 }, (_, i) => ({
      key: `sync-key-many-${i}`,
      type: 'favorite.add',
      productId: 'prod-yemeni-coffee',
    }));
    await sync('customer', tooMany).expect(400);
    const badKey = await sync('customer', [
      { key: 'x', type: 'favorite.add', productId: 'prod-yemeni-coffee' },
    ]).expect(200);
    expect(badKey.body.data.results[0].status).toBe('rejected');
    expect(badKey.body.data.results[0].code).toBe('INVALID_IDEMPOTENCY_KEY');
    const unknownField = await sync('customer', [
      {
        key: 'sync-key-unk-1',
        type: 'favorite.add',
        productId: 'prod-yemeni-coffee',
        totalYer: 1,
      },
    ]).expect(200);
    expect(unknownField.body.data.results[0].code).toBe('UNKNOWN_FIELD');
    const claims = await sql('SELECT count(*)::int AS n FROM offline_sync_actions');
    expect(claims.rows[0].n).toBe(0);
  });
});

describe('Web Push preparation — disabled without VAPID (batch 27)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  const ENDPOINT = 'https://push.example.test/subscription/abc123';
  const SUB = {
    appRole: 'store',
    endpoint: ENDPOINT,
    keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
  };

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    tokens.customer = await login('770000001');
    tokens.customer2 = await login('770000002');
    tokens.seller = await login('770000003');
  });
  afterEach(async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
    await app.close();
  });

  it('without VAPID keys: status disabled and subscribe refused 503, nothing stored', async () => {
    const status = await http()
      .get('/notifications/web-push/status')
      .set(as('customer'))
      .expect(200);
    expect(status.body.data.configured).toBe(false);
    expect(status.body.data.sendingEnabled).toBe(false);
    expect(status.body.data.publicKey).toBeNull();
    expect(status.body.data.subscriptions).toEqual([]);
    const refused = await http()
      .post('/notifications/web-push/subscribe')
      .set(as('customer'))
      .send(SUB)
      .expect(503);
    expect(refused.body.code).toBe('WEB_PUSH_NOT_CONFIGURED');
  });

  it('with test VAPID keys: subscribe stores without leaking endpoint/keys, unsubscribe removes', async () => {
    process.env.VAPID_PUBLIC_KEY = 'B'.repeat(87);
    process.env.VAPID_PRIVATE_KEY = 'test-private-key-not-real-0123456789';
    process.env.VAPID_SUBJECT = 'mailto:test@example.test';
    const saved = await http()
      .post('/notifications/web-push/subscribe')
      .set(as('customer'))
      .send(SUB)
      .expect(200);
    expect(saved.body.data.sendingEnabled).toBe(false);
    expect(JSON.stringify(saved.body)).not.toContain(ENDPOINT);
    expect(JSON.stringify(saved.body)).not.toContain(SUB.keys.p256dh);

    const status = await http()
      .get('/notifications/web-push/status')
      .set(as('customer'))
      .expect(200);
    expect(status.body.data.configured).toBe(true);
    expect(status.body.data.sendingEnabled).toBe(false);
    expect(status.body.data.subscriptions).toHaveLength(1);
    expect(JSON.stringify(status.body)).not.toContain(ENDPOINT);

    // إعادة الاشتراك نفسه لا تكرر الصف.
    await http().post('/notifications/web-push/subscribe').set(as('customer')).send(SUB).expect(200);
    const again = await http().get('/notifications/web-push/status').set(as('customer')).expect(200);
    expect(again.body.data.subscriptions).toHaveLength(1);

    const removed = await http()
      .post('/notifications/web-push/unsubscribe')
      .set(as('customer'))
      .send({ endpoint: ENDPOINT })
      .expect(200);
    expect(removed.body.data.removed).toBe(1);
    const empty = await http().get('/notifications/web-push/status').set(as('customer')).expect(200);
    expect(empty.body.data.subscriptions).toEqual([]);
  });

  it('account switch on same endpoint moves subscription; other user cannot unsubscribe it', async () => {
    process.env.VAPID_PUBLIC_KEY = 'B'.repeat(87);
    process.env.VAPID_PRIVATE_KEY = 'test-private-key-not-real-0123456789';
    process.env.VAPID_SUBJECT = 'mailto:test@example.test';
    await http().post('/notifications/web-push/subscribe').set(as('customer')).send(SUB).expect(200);
    // مستخدم آخر على المتصفح نفسه: ينتقل الاشتراك إليه وحده.
    await http().post('/notifications/web-push/subscribe').set(as('customer2')).send(SUB).expect(200);
    const first = await http().get('/notifications/web-push/status').set(as('customer')).expect(200);
    expect(first.body.data.subscriptions).toEqual([]);
    const second = await http().get('/notifications/web-push/status').set(as('customer2')).expect(200);
    expect(second.body.data.subscriptions).toHaveLength(1);
    // الأول لا يستطيع إلغاء اشتراك الثاني.
    const removed = await http()
      .post('/notifications/web-push/unsubscribe')
      .set(as('customer'))
      .send({ endpoint: ENDPOINT })
      .expect(200);
    expect(removed.body.data.removed).toBe(0);
    // بائع بدور تطبيق بائع مسموح، وبلا دخول مرفوض.
    await http()
      .post('/notifications/web-push/subscribe')
      .set(as('seller'))
      .send({ ...SUB, appRole: 'seller', endpoint: 'https://push.example.test/sub/seller1' })
      .expect(200);
    await http().get('/notifications/web-push/status').expect(401);
  });
});
