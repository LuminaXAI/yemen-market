import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 43: تفضيل لغة حسابي ضد PostgreSQL حقيقي معزول —
 * افتراضي عربي RTL بلا صف، حفظ إنجليزي LTR، عزل مستخدمين
 * وأدوار، قيم مرفوضة، عدم تكرار وإعادة إرسال، تزامن آخر
 * كتابة، بقاء بعد إعادة تشغيل API، بذرة متكررة بلا تفضيلات
 * مزروعة، وقطع اتصال قاعدة يعطي 503 صريحاً لا fallback.
 */
describe('Language preference (batch 43)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string;
  let adminToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const PATH = '/account/language-preference';

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken;
  }

  async function createApp(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const created = moduleRef.createNestApplication();
    await created.init();
    return created;
  }

  beforeAll(async () => {
    app = await createApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
  });

  afterAll(async () => {
    await app.close();
  });

  it('defaults to Arabic RTL with no saved row for every role', async () => {
    for (const token of [
      customerToken, sellerToken, adminToken, driverToken,
    ]) {
      const res = await http().get(PATH).set(bearer(token)).expect(200);
      expect(res.body.data).toEqual({
        language: 'ar', dir: 'rtl', isDefault: true,
        version: 0, updatedAt: null,
      });
    }
    expect(await prisma.userLanguagePreference.count()).toBe(0);
    await http().get(PATH).expect(401);
    await http().put(PATH).send({ language: 'en' }).expect(401);
  });

  it('saves English LTR per account and isolates other users/roles', async () => {
    const put = await http().put(PATH).set(bearer(customerToken))
      .set('idempotency-key', randomUUID())
      .send({ language: 'en' }).expect(200);
    expect(put.body.data).toMatchObject({
      language: 'en', dir: 'ltr', isDefault: false, version: 1,
    });
    expect(put.body.data.updatedAt).toBeTruthy();

    const mine = await http().get(PATH).set(bearer(customerToken))
      .expect(200);
    expect(mine.body.data).toMatchObject({ language: 'en', version: 1 });

    // عزل: عميل آخر وبائع وإدارة وسائق ما زالوا على الافتراضي.
    for (const token of [
      customer2Token, sellerToken, adminToken, driverToken,
    ]) {
      const other = await http().get(PATH).set(bearer(token)).expect(200);
      expect(other.body.data).toMatchObject({
        language: 'ar', isDefault: true, version: 0,
      });
    }
    // بائع يحفظ عربياً صريحاً لا يمس لغة العميل الإنجليزية.
    await http().put(PATH).set(bearer(sellerToken))
      .send({ language: 'ar' }).expect(200);
    const still = await http().get(PATH).set(bearer(customerToken))
      .expect(200);
    expect(still.body.data.language).toBe('en');
    expect(await prisma.userLanguagePreference.count()).toBe(2);
  });

  it('rejects unsupported languages and malformed bodies explicitly', async () => {
    for (const body of [
      { language: 'fr' }, { language: 'AR' }, { language: 'en-US' },
      { language: '' }, { language: 1 }, { language: null }, {},
      { language: 'en', userId: 'someone-else' },
      { language: 'en', extra: true }, [], 'en',
    ]) {
      const res = await http().put(PATH).set(bearer(customerToken))
        .send(body as never).expect(400);
      expect(res.body.code).toBe('LANGUAGE_INVALID');
    }
    // لا أثر لأي محاولة مرفوضة.
    expect(await prisma.userLanguagePreference.count()).toBe(0);
    const res = await http().get(PATH).set(bearer(customerToken))
      .expect(200);
    expect(res.body.data).toMatchObject({ language: 'ar', isDefault: true });
  });

  it('idempotent replay does not bump version; key reuse conflicts', async () => {
    const key = randomUUID();
    const first = await http().put(PATH).set(bearer(customerToken))
      .set('idempotency-key', key).send({ language: 'en' }).expect(200);
    expect(first.body.data.version).toBe(1);
    expect(first.body.data.replayed).toBeUndefined();

    const replay = await http().put(PATH).set(bearer(customerToken))
      .set('idempotency-key', key).send({ language: 'en' }).expect(200);
    expect(replay.body.data).toMatchObject({
      language: 'en', version: 1, replayed: true,
    });

    const conflict = await http().put(PATH).set(bearer(customerToken))
      .set('idempotency-key', key).send({ language: 'ar' }).expect(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // مفتاح جديد يغيّر فعلاً ويرفع الإصدار مرة واحدة.
    const changed = await http().put(PATH).set(bearer(customerToken))
      .set('idempotency-key', randomUUID())
      .send({ language: 'ar' }).expect(200);
    expect(changed.body.data).toMatchObject({
      language: 'ar', dir: 'rtl', version: 2,
    });
    expect(await prisma.userLanguagePreference.count()).toBe(1);
  });

  it('concurrent writes serialize: one row, version counts each write', async () => {
    const writes = Array.from({ length: 10 }, (_, i) =>
      http().put(PATH).set(bearer(customerToken))
        .set('idempotency-key', randomUUID())
        .send({ language: i % 2 === 0 ? 'en' : 'ar' }),
    );
    const results = await Promise.all(writes);
    for (const res of results) expect(res.status).toBe(200);
    const versions = results
      .map((r) => r.body.data.version as number)
      .sort((a, b) => a - b);
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await prisma.userLanguagePreference.count()).toBe(1);
    const final = await http().get(PATH).set(bearer(customerToken))
      .expect(200);
    expect(final.body.data.version).toBe(10);
    expect(['ar', 'en']).toContain(final.body.data.language);
    expect(final.body.data.dir)
      .toBe(final.body.data.language === 'en' ? 'ltr' : 'rtl');

    // تزامن مستخدمين مختلفين لا يخلط الصفوف.
    await Promise.all([
      http().put(PATH).set(bearer(customer2Token))
        .send({ language: 'en' }).expect(200),
      http().put(PATH).set(bearer(driverToken))
        .send({ language: 'en' }).expect(200),
      http().put(PATH).set(bearer(adminToken))
        .send({ language: 'ar' }).expect(200),
    ]);
    expect(await prisma.userLanguagePreference.count()).toBe(4);
  });

  it('survives API restart; repeated seed plants no preferences', async () => {
    await http().put(PATH).set(bearer(customerToken))
      .send({ language: 'en' }).expect(200);

    await app.close();
    app = await createApp();
    prisma = app.get(PrismaService);
    // الجلسة نفسها باقية في القاعدة والتفضيل معها.
    const after = await http().get(PATH).set(bearer(customerToken))
      .expect(200);
    expect(after.body.data).toMatchObject({
      language: 'en', dir: 'ltr', version: 1,
    });

    // بذرة متكررة (reset = truncate + seed) لا تزرع تفضيلاً
    // ولا تكسر الافتراضي؛ وSeed ثانية على القاعدة نفسها آمنة.
    await resetTestDatabase();
    const { seedDatabase } = await import('../prisma/seed');
    await seedDatabase(prisma as never);
    expect(await prisma.userLanguagePreference.count()).toBe(0);
    const token = await login('770000001');
    const fresh = await http().get(PATH).set(bearer(token)).expect(200);
    expect(fresh.body.data).toMatchObject({
      language: 'ar', isDefault: true, version: 0,
    });
  });

  it('database outage is explicit 503, never a silent default', async () => {
    await http().put(PATH).set(bearer(customerToken))
      .send({ language: 'en' }).expect(200);
    const directUrl = process.env.DIRECT_URL as string;
    const database = new URL(directUrl).pathname.replace(/^\//, '');
    expect(database).toMatch(/^yemen_market_test(_[a-z0-9_]+)?$/);
    const admin = new Client({
      connectionString: (() => {
        const url = new URL(directUrl);
        url.pathname = '/postgres';
        return url.toString();
      })(),
    });
    await admin.connect();
    try {
      await admin.query(
        `ALTER DATABASE "${database}" WITH ALLOW_CONNECTIONS false`,
      );
      // فصل تجميعة API: الطلب التالي يحتاج اتصالاً جديداً
      // ترفضه القاعدة صراحة (لا إنهاء عمليات بلا صلاحية).
      await prisma.$disconnect();
      const res = await http().get(PATH).set(bearer(customerToken));
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('DATABASE_UNAVAILABLE');
      // لا ادعاء افتراضي عربي أثناء الانقطاع.
      expect(res.body.data).toBeUndefined();
    } finally {
      await admin.query(
        `ALTER DATABASE "${database}" WITH ALLOW_CONNECTIONS true`,
      );
      await admin.end();
    }
    // عودة القاعدة: التفضيل المحفوظ كما هو بلا إعادة تشغيل API.
    let recovered: request.Response | undefined;
    for (let i = 0; i < 20; i += 1) {
      recovered = await http().get(PATH).set(bearer(customerToken));
      if (recovered.status === 200) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(recovered?.status).toBe(200);
    expect(recovered?.body.data).toMatchObject({
      language: 'en', version: 1,
    });
  });
});
