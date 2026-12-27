import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 32 — ضغط وتزامن وتحمّل ضد PostgreSQL معزول.
 * أحجام معتدلة حتى تبقى في الانحدار الدائم؛ القياسات الموسعة
 * (40 إتماماً/60 بحثاً/تقارير 30×) في scripts/load-concurrency.mjs
 * ونتائجها في docs/BATCH-32-REPORT.md. كل البيانات تجريبية موسومة.
 */
describe('Load & concurrency (batch 32)', () => {
  jest.setTimeout(120_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: string;
  let seller: string;
  let driver: string;
  let phoneSeq = 0;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
  const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l' };
  const COFFEE = { productId: 'prod-yemeni-coffee', variantId: 'var-coffee-500g' };

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function customerWithCart(item: typeof RICE) {
    phoneSeq += 1;
    const token = await login(`77234${String(phoneSeq).padStart(4, '0')}`);
    const addr = await http()
      .post('/customer/addresses')
      .set(bearer(token))
      .send({
        label: 'المنزل', recipientName: 'عميل ضغط تجريبي', phone: '771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        neighborhood: 'حي اختبار', street: 'شارع اختبار',
      })
      .expect(201);
    await http().post('/cart/items').set(bearer(token))
      .send({ ...item, quantity: 1 }).expect(201);
    return { token, addressId: addr.body.data.id as string };
  }

  function checkout(
    c: { token: string; addressId: string },
    key: string,
    couponCode?: string,
  ) {
    return http()
      .post('/checkout')
      .set(bearer(c.token))
      .set('Idempotency-Key', key)
      .send({ addressId: c.addressId, ...(couponCode ? { couponCode } : {}) });
  }

  beforeAll(async () => {
    process.env.OTP_IP_MAX_REQUESTS_PER_HOUR = '10000';
    process.env.OTP_IP_MAX_VERIFY_FAILS_PER_HOUR = '10000';
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
    admin = await login('770000004');
    seller = await login('770000003');
    driver = await login('770000005');
    // مخزون تجريبي موسع داخل قاعدة الاختبار المعزولة فقط.
    await prisma.productVariant.update({
      where: { id: RICE.variantId }, data: { stock: 1000 },
    });
    await prisma.productVariant.update({
      where: { id: COFFEE.variantId }, data: { stock: 1000 },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('12 إتماماً متزامناً لعملاء مختلفين: كلها تنجح بأرقام طلب فريدة', async () => {
    const customers = [];
    for (let i = 0; i < 12; i += 1) customers.push(await customerWithCart(RICE));
    const results = await Promise.all(
      customers.map((c, i) => checkout(c, `b32-aaa-${i}`)),
    );
    expect(results.map((r) => r.status)).toEqual(Array(12).fill(201));
    const numbers = new Set(results.map((r) => r.body.data.orderNumber));
    expect(numbers.size).toBe(12);
  });

  it('آخر 3 قطع: 10 متنافسين، 3 يفوزون والمخزون صفر بلا سالب', async () => {
    await prisma.productVariant.update({
      where: { id: OIL.variantId }, data: { stock: 3 },
    });
    const customers = [];
    for (let i = 0; i < 10; i += 1) customers.push(await customerWithCart(OIL));
    const results = await Promise.all(
      customers.map((c, i) => checkout(c, `b32-bbb-${i}`)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(7);
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { id: OIL.variantId }, select: { stock: true },
    });
    expect(variant.stock).toBe(0);
  });

  it('آخر استخدامي كوبون: 8 متنافسين، استخدامان فقط في القاعدة', async () => {
    await http().post('/admin/coupons').set(bearer(admin)).send({
      code: 'B32LAST', titleAr: 'كوبون ضغط تجريبي', titleEn: 'Load coupon',
      discountType: 'percent', percentOff: 10, usageLimitTotal: 2,
    }).expect(201);
    const customers = [];
    for (let i = 0; i < 8; i += 1) customers.push(await customerWithCart(COFFEE));
    const results = await Promise.all(
      customers.map((c, i) => checkout(c, `b32-ccc-${i}`, 'B32LAST')),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(
      await prisma.couponRedemption.count({
        where: { couponCode: 'B32LAST', status: 'redeemed' },
      }),
    ).toBe(2);
  });

  it('عاصفة إعادة إرسال بمفتاح واحد: طلب واحد فقط', async () => {
    const c = await customerWithCart(RICE);
    const results = await Promise.all(
      Array.from({ length: 12 }, () => checkout(c, 'b32-storm-key')),
    );
    const ids = new Set(
      results.filter((r) => r.body?.data?.id).map((r) => r.body.data.id),
    );
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  });

  it('حقن فشل منتصف معاملة: rollback كامل ثم إعادة ناجحة مرة واحدة', async () => {
    const c = await customerWithCart(RICE);
    const stockBefore = (
      await prisma.productVariant.findUniqueOrThrow({
        where: { id: RICE.variantId }, select: { stock: true },
      })
    ).stock;
    const ordersBefore = await prisma.order.count();
    // التريغر بصلاحية المرحّل (DIRECT_URL) لا مستخدم التطبيق الأقل صلاحيات.
    const adminClient = new Client({ connectionString: process.env.DIRECT_URL });
    await adminClient.connect();
    try {
      await adminClient.query(
        `CREATE OR REPLACE FUNCTION b32_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'b32 injected'; END $$ LANGUAGE plpgsql`,
      );
      await adminClient.query(`DROP TRIGGER IF EXISTS b32_fail_trg ON orders`);
      await adminClient.query(
        `CREATE TRIGGER b32_fail_trg BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION b32_fail()`,
      );
      const failed = await checkout(c, 'b32-fail-key');
      expect(failed.status).toBe(500);
    } finally {
      await adminClient.query(`DROP TRIGGER IF EXISTS b32_fail_trg ON orders`);
      await adminClient.query(`DROP FUNCTION IF EXISTS b32_fail()`);
      await adminClient.end();
    }
    expect(await prisma.order.count()).toBe(ordersBefore);
    expect(
      (
        await prisma.productVariant.findUniqueOrThrow({
          where: { id: RICE.variantId }, select: { stock: true },
        })
      ).stock,
    ).toBe(stockBefore);
    const cart = await http().get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.data.items).toHaveLength(1);
    const retry = await checkout(c, 'b32-fail-key');
    expect(retry.status).toBe(201);
    const replay = await checkout(c, 'b32-fail-key');
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(retry.body.data.id);
  });

  it('تحصيل COD مكرر وتسوية مكررة وإرجاع مكرر: مرة واحدة لكلٍّ', async () => {
    const c = await customerWithCart(RICE);
    const order = (await checkout(c, 'b32-cod-order')).body.data;
    await http().patch(`/orders/${order.id}/status`).set(bearer(seller))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(bearer(seller))
      .send({ status: 'preparing' }).expect(200);
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(bearer(admin))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipment = assigned.body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(bearer(driver)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(bearer(driver)).send({ status }).expect(200);
    }
    const collects = await Promise.all(
      [0, 1, 2, 3].map((k) =>
        http().post(`/driver/shipments/${shipment.id}/cod-collection`)
          .set(bearer(driver)).set('Idempotency-Key', `b32-collect-${k}`)
          .send({ outcome: 'full', amountYer: order.totalYer }),
      ),
    );
    expect(collects.filter((r) => r.status === 201)).toHaveLength(1);
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(c.token)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driver))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);

    const payables = await http().get('/admin/seller-payables?status=AVAILABLE')
      .set(bearer(admin)).expect(200);
    const rows = (payables.body.data as any[]).filter(
      (p) => p.sellerId === 'seller-alnoor-demo',
    );
    expect(rows.length).toBeGreaterThan(0);
    const body = {
      sellerId: 'seller-alnoor-demo',
      items: rows.map((p) => ({ payableId: p.id })),
    };
    const settlements = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        http().post('/admin/seller-settlements').set(bearer(admin))
          .set('Idempotency-Key', `b32-settle-${i}`).send(body),
      ),
    );
    expect(settlements.filter((r) => r.status === 201)).toHaveLength(1);

    const detail = await http().get(`/orders/${order.id}`)
      .set(bearer(c.token)).expect(200);
    const returns = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        http().post('/customer/returns').set(bearer(c.token))
          .set('Idempotency-Key', `b32-return-${i}`)
          .send({
            orderId: order.id, reasonCategory: 'damaged',
            description: 'إرجاع ضغط تجريبي',
            items: [{ orderItemId: detail.body.data.items[0].id, quantity: 1 }],
          }),
      ),
    );
    expect(returns.filter((r) => r.status === 201)).toHaveLength(1);
  });

  it('تقارير بائع/سائق/إدارة وOutbox متزامنة بلا إشعارات مكررة', async () => {
    const paths: [string, string][] = [
      ['/seller/reports', seller],
      ['/driver/reports', driver],
      ['/admin/reports/sellers', admin],
      ['/admin/notifications/outbox', admin],
    ];
    for (const [path, token] of paths) {
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          http().get(path).set(bearer(token)),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(12).fill(200));
    }
    const dup = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT dedupe_key FROM notifications
        WHERE dedupe_key IS NOT NULL
        GROUP BY dedupe_key HAVING count(*) > 1
      ) d`;
    expect(dup[0].n).toBe(0);
    const negative = await prisma.productVariant.count({
      where: { stock: { lt: 0 } },
    });
    expect(negative).toBe(0);
  });

  it('ضبط تجميع الاتصالات: قيمة غير صالحة ترفض الإقلاع صراحة', () => {
    const previous = process.env.DATABASE_POOL_MAX;
    process.env.DATABASE_POOL_MAX = '999';
    try {
      expect(() => new PrismaService()).toThrow(/DATABASE_POOL_MAX/);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_POOL_MAX;
      else process.env.DATABASE_POOL_MAX = previous;
    }
  });
});
