import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module';
import { AUTH_CLOCK } from '../src/auth/auth.service';
import { PrismaService } from '../src/database/prisma.service';

/**
 * الهوية في PostgreSQL الحقيقية — OTP وRefresh وتدقيق وإبطال رمز
 * وصول بذرية وتزامن فعلي، ضد قاعدة اختبار معزولة مُرحَّلة ومزروعة
 * (test/global-setup.js + setup-test-db.js) — DB-7.
 */

describe('Auth identity in PostgreSQL (DB-2)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let nowMs: number;
  const suffix = String(Date.now() % 1_000_000).padStart(6, '0');
  const phone = (n: number) => `77${suffix}${n}`; // 9 أرقام بصيغة يمنية
  const usedPhones: string[] = [];

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    nowMs = Date.now();
    const moduleRef = await Test.createTestingModule({
      imports: [AuthModule],
    })
      .overrideProvider(AUTH_CLOCK)
      .useValue(() => nowMs)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    // تنظيف ما صنعه الاختبار فقط: تدقيق وتحديات وحسابات أرقام الاختبار،
    // وجلسات/تحديات الدخول التجريبي أثناء الاختبار.
    const demoPhones = ['+967770000003', '+967770000004'];
    await prisma.authAuditLog.deleteMany({
      where: {
        OR: [
          { phone: { in: [...usedPhones.map((p) => `+967${p}`), ...demoPhones] } },
          { user: { phone: { in: usedPhones.map((p) => `+967${p}`) } } },
        ],
      },
    });
    await prisma.otpChallenge.deleteMany({
      where: { phone: { in: [...usedPhones.map((p) => `+967${p}`), ...demoPhones] } },
    });
    await prisma.refreshSession.deleteMany({
      where: { user: { phone: { in: demoPhones } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { in: usedPhones.map((p) => `+967${p}`) } },
    });
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(p: string) {
    // أرقام التجريبيين لا تدخل تنظيف الحسابات حتى لا يُحذف مستخدم بذرة.
    if (!p.startsWith('77000000')) usedPhones.push(p);
    const req = await http().post('/auth/otp/request').send({ phone: p }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone: p, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data as {
      user: { id: string; phone: string; role: string; isDemo: boolean; sellerId?: string };
      tokens: { accessToken: string; refreshToken: string };
      isNewUser: boolean;
    };
  }

  it('demo users are seeded, sellers linked to catalog sellers, hashes only in DB', async () => {
    const demo = await prisma.user.findMany({ where: { isDemo: true } });
    expect(demo).toHaveLength(7);
    const seller = demo.find((u) => u.id === 'user-demo-seller');
    expect(seller?.sellerId).toBe('seller-alnoor-demo');
    const seller2 = demo.find((u) => u.id === 'user-demo-seller-2');
    expect(seller2?.sellerId).toBe('seller-aden-demo');

    const data = await login('770000003');
    expect(data.user.sellerId).toBe('seller-alnoor-demo');
    expect(data.isNewUser).toBe(false);
    const me = await http().get('/auth/me').set(bearer(data.tokens.accessToken)).expect(200);
    expect(me.body.data.sellerId).toBe('seller-alnoor-demo');

    // لا رمز بنصه في القاعدة: بصمات HMAC سداسية فقط.
    const challenges = await prisma.otpChallenge.findMany({
      where: { phone: '+967770000003' },
    });
    expect(challenges.length).toBeGreaterThan(0);
    for (const c of challenges) expect(c.codeHash).toMatch(/^[0-9a-f]{64}$/);
    const sessions = await prisma.refreshSession.findMany({
      where: { userId: 'user-demo-seller' },
    });
    expect(sessions.length).toBeGreaterThan(0);
    for (const s of sessions) {
      expect(s.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(s.tokenHash).not.toBe(data.tokens.refreshToken);
    }
  });

  it('registers a new customer in DB and second login finds the same account', async () => {
    const p = phone(1);
    const first = await login(p);
    expect(first.isNewUser).toBe(true);
    const row = await prisma.user.findUnique({ where: { phone: `+967${p}` } });
    expect(row?.id).toBe(first.user.id);
    expect(row?.isDemo).toBe(false);

    nowMs += 61_000; // تجاوز تهدئة إعادة الإرسال
    const second = await login(p);
    expect(second.isNewUser).toBe(false);
    expect(second.user.id).toBe(first.user.id);
  });

  it('concurrent OTP requests for one phone create exactly one challenge', async () => {
    const p = phone(2);
    usedPhones.push(p);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        http().post('/auth/otp/request').send({ phone: p }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 429)).toHaveLength(4);
    const count = await prisma.otpChallenge.count({
      where: { phone: `+967${p}` },
    });
    expect(count).toBe(1);
  });

  it('concurrent wrong OTP attempts are capped at maxAttempts and lock the code', async () => {
    const p = phone(3);
    usedPhones.push(p);
    const req = await http().post('/auth/otp/request').send({ phone: p }).expect(200);
    const correct = req.body.data.devOtp as string;
    const wrong = correct === '000000' ? '111111' : '000000';
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        http().post('/auth/otp/verify').send({ phone: p, code: wrong }),
      ),
    );
    expect(results.every((r) => r.status === 401 || r.status === 429)).toBe(true);
    const challenge = await prisma.otpChallenge.findFirst({
      where: { phone: `+967${p}` },
      orderBy: { createdAt: 'desc' },
    });
    expect(challenge?.attempts).toBe(5);
    expect(challenge?.consumedAt).toBeNull();
    // حتى الرمز الصحيح مقفل الآن.
    await http().post('/auth/otp/verify').send({ phone: p, code: correct }).expect(429);
  });

  it('concurrent refresh rotation: one wins, reuse revokes the session family', async () => {
    const data = await login(phone(4));
    const [a, b] = await Promise.all([
      http().post('/auth/refresh').send({ refreshToken: data.tokens.refreshToken }),
      http().post('/auth/refresh').send({ refreshToken: data.tokens.refreshToken }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 401]);
    const winner = a.status === 200 ? a : b;
    // الدفعة 23: إعادة الاستخدام أبطلت عائلة الجلسة حتى جلسة الفائز.
    await http()
      .post('/auth/refresh')
      .send({ refreshToken: winner.body.data.tokens.refreshToken })
      .expect(401);
    const active = await prisma.refreshSession.count({
      where: { userId: data.user.id, revokedAt: null },
    });
    expect(active).toBe(0);
  });

  it('logout revokes the session in DB; expired OTP is rejected', async () => {
    const data = await login(phone(5));
    await http()
      .post('/auth/logout')
      .set(bearer(data.tokens.accessToken))
      .send({ refreshToken: data.tokens.refreshToken })
      .expect(200);
    const row = await prisma.refreshSession.findFirst({
      where: { userId: data.user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(row?.revokeReason).toBe('logout');

    const p = phone(6);
    usedPhones.push(p);
    const req = await http().post('/auth/otp/request').send({ phone: p }).expect(200);
    nowMs += 6 * 60 * 1000; // بعد انتهاء الصلاحية (5 دقائق)
    const res = await http()
      .post('/auth/otp/verify')
      .send({ phone: p, code: req.body.data.devOtp })
      .expect(401);
    expect(res.body.code).toBe('OTP_INVALID');
  });

  it('DB constraints reject invalid role, phone, seller link and attempt overflow', async () => {
    const base = {
      phone: `+967${phone(7)}`,
      role: 'customer',
      isDemo: false,
    };
    await expect(
      prisma.user.create({ data: { id: `bad-role-${suffix}`, ...base, role: 'superuser' } }),
    ).rejects.toThrow();
    await expect(
      prisma.user.create({ data: { id: `bad-phone-${suffix}`, ...base, phone: '12345' } }),
    ).rejects.toThrow();
    await expect(
      prisma.user.create({
        data: { id: `bad-link-${suffix}`, ...base, sellerId: 'seller-alnoor-demo' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.otpChallenge.create({
        data: {
          id: `bad-otp-${suffix}`,
          phone: `+967${phone(7)}`,
          codeHash: 'a'.repeat(64),
          attempts: 6,
          maxAttempts: 5,
          expiresAt: new Date(nowMs + 60_000),
        },
      }),
    ).rejects.toThrow();
  });
});
