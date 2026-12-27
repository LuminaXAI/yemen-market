import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { seedDatabase } from '../prisma/seed';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  DatabaseUnavailableFilter,
  isDatabaseUnavailableError,
} from '../src/database/database-unavailable.filter';

/**
 * DB-7: PostgreSQL مصدر الحقيقة الوحيد — لا تنفيذ ذاكري ولا fallback.
 * صحة القاعدة، Seed مرتين بعدّادات ثابتة، إبطال رمز الوصول الدائم
 * بعد الخروج والتدوير وإعادة تشغيل التطبيق، وفشل صريح عند غياب
 * DATABASE_URL أو تعطل القاعدة.
 */
describe('DB-7 PostgreSQL-only (no in-memory fallback)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const http = (target: INestApplication = app) =>
    request(target.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(
    target: INestApplication,
    phone: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const req = await http(target)
      .post('/auth/otp/request')
      .send({ phone })
      .expect(200);
    const verify = await http(target)
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('health reports the database explicitly', async () => {
    const res = await http().get('/health').expect(200);
    expect(res.body.data.database).toBe('ok');
  });

  it('seed twice keeps identical demo counts and BATCH-15 stage', async () => {
    const first = await seedDatabase(prisma);
    const second = await seedDatabase(prisma);
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      governorates: 22,
      districts: 26,
      categories: 6,
      sellers: 5,
      products: 18,
      variants: 40,
      demoUsers: 7,
      coupons: 1,
      orders: 0,
      shipments: 0,
      commissionRules: 1,
    });
    const stage = await prisma.systemMetadata.findUnique({
      where: { key: 'schema_stage' },
    });
    expect(stage?.value).toBe('BATCH-15');
    const commission = await prisma.commissionRule.findUnique({
      where: { id: 'commission-default-zero' },
    });
    expect(commission?.percentBps).toBe(0);
    expect(commission?.fixedYer).toBe(0);
  });

  it('logout revokes access and refresh durably across app restart', async () => {
    const tokens = await login(app, '770000001');
    await http().get('/auth/me').set(bearer(tokens.accessToken)).expect(200);
    await http()
      .post('/auth/logout')
      .set(bearer(tokens.accessToken))
      .send({ refreshToken: tokens.refreshToken })
      .expect(200);
    await http().get('/auth/me').set(bearer(tokens.accessToken)).expect(401);
    await http()
      .post('/auth/refresh')
      .send({ refreshToken: tokens.refreshToken })
      .expect(401);

    // تطبيق جديد فوق القاعدة نفسها: الإبطال باقٍ (لا ذاكرة عملية).
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const restarted = moduleRef.createNestApplication();
    await restarted.init();
    try {
      await http(restarted)
        .get('/auth/me')
        .set(bearer(tokens.accessToken))
        .expect(401);
      const fresh = await login(restarted, '770000002');
      await http(restarted)
        .get('/auth/me')
        .set(bearer(fresh.accessToken))
        .expect(200);
    } finally {
      await restarted.close();
    }
  });

  it('refresh rotation revokes the presented old access token', async () => {
    const tokens = await login(app, '770000003');
    const refreshed = await http()
      .post('/auth/refresh')
      .send({
        refreshToken: tokens.refreshToken,
        accessToken: tokens.accessToken,
      })
      .expect(200);
    const next = refreshed.body.data.tokens;
    await http().get('/auth/me').set(bearer(tokens.accessToken)).expect(401);
    await http().get('/auth/me').set(bearer(next.accessToken)).expect(200);
  });

  it('missing DATABASE_URL fails explicitly at construction', () => {
    const original = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      expect(() => new PrismaService()).toThrow(/DATABASE_URL is required/);
    } finally {
      process.env.DATABASE_URL = original;
    }
  });

  it('unreachable database fails app startup, never a silent fallback', async () => {
    const original = process.env.DATABASE_URL;
    process.env.DATABASE_URL =
      'postgresql://unused:unused@127.0.0.1:1/unused';
    let deadApp: INestApplication | undefined;
    try {
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      deadApp = moduleRef.createNestApplication();
      await expect(deadApp.init()).rejects.toThrow();
    } finally {
      process.env.DATABASE_URL = original;
      await deadApp?.close().catch(() => undefined);
    }
  });
  it('database outage maps to explicit bilingual 503, no leaked details', () => {
    expect(isDatabaseUnavailableError({ code: 'P1001' })).toBe(true);
    expect(
      isDatabaseUnavailableError(
        new Error("Can't reach database server at 127.0.0.1:54329"),
      ),
    ).toBe(true);
    expect(isDatabaseUnavailableError(new Error('boom'))).toBe(false);
    const filter = new DatabaseUnavailableFilter();
    let status = 0;
    let body: unknown;
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({
          status: (code: number) => {
            status = code;
            return {
              json: (payload: unknown) => {
                body = payload;
              },
            };
          },
        }),
      }),
    };
    filter.catch({ code: 'P1001', message: 'secret-host:5432' }, host as never);
    expect(status).toBe(503);
    expect(body).toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
    expect(JSON.stringify(body)).not.toContain('secret-host');
  });
});
