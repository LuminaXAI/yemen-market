import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 142: نسخ الإدارة كوبون منصتها برمز
 * جديد معطَّلاً — نطاق وحدود ونافذة بديلة وعزل
 * وأدوار وجسم صارم ورمز مأخوذ وتدقيق بلا
 * هاتف وتزامن وحقن فشل rollback
 * — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Admin coupon duplicate (batch 142)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const createCoupon = (
    code: string, role = 'seller', extra: object = {},
  ) => http().post(role === 'admin' ? '/admin/coupons' : '/seller/coupons')
    .set(as(role)).send({
      code, titleAr: `عرض ${code}`, titleEn: `Offer ${code}`,
      discountType: 'percent', percentOff: 10, ...extra,
    });

  const duplicate = (code: string, body: object, role = 'admin') =>
    http().post(`/admin/coupons/${code}/duplicate`)
      .set(as(role)).send(body);
  const couponOf = (code: string) => prisma.coupon.findUniqueOrThrow({
    where: { code },
  });
  const audits = () => prisma.couponManagementAuditLog.count({
    where: { action: 'coupon_duplicated' },
  });

  it('duplicates own coupon inactive with scope/limits, audit, resend 409', async () => {
    await createCoupon('B142SRC', 'admin', {
      percentOff: 15, maxDiscountYer: 5000, minSubtotalYer: 20000,
      usageLimitTotal: 50, usageLimitPerCustomer: 2,
    }).expect(201);
    const from = new Date(Date.now() + 86400_000).toISOString();
    const until = new Date(Date.now() + 10 * 86400_000).toISOString();
    const res = await duplicate('B142SRC', {
      newCode: 'b142copy', validFrom: from, validUntil: until,
      reason: 'تجديد عرض موسمي',
    }).expect(201);
    expect(res.body.data).toMatchObject({
      code: 'B142COPY', sourceCode: 'B142SRC', isActive: false,
      isDemo: false, percentOff: 15, maxDiscountYer: 5000,
      minSubtotalYer: 20000, usageLimitTotal: 50,
      usageLimitPerCustomer: 2, redeemedCount: 0,
      discountBearer: 'platform', alreadyApplied: false,
    });
    expect(res.body.data.validFrom).toBe(from);
    expect(res.body.data.validUntil).toBe(until);
    const src = await couponOf('B142SRC');
    expect(src.isActive).toBe(true);
    const copy = await couponOf('B142COPY');
    expect(copy.ownerType).toBe('admin');
    expect(copy.ownerSellerId).toBeNull();
    expect(copy.scopeSellerId).toBe(src.scopeSellerId);
    expect(await prisma.couponRedemption.count({
      where: { couponCode: 'B142COPY' },
    })).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.couponManagementAuditLog.findFirstOrThrow({
      where: { action: 'coupon_duplicated' },
    });
    expect(audit.couponCode).toBe('B142COPY');
    expect(JSON.stringify(audit)).not.toContain('770000001');
    // إعادة الإرسال: رمز مأخوذ 409 بلا نسخة أو تدقيق ثانٍ.
    await duplicate('B142SRC', { newCode: 'B142COPY' }).expect(409);
    expect(await prisma.coupon.count({
      where: { code: 'B142COPY' },
    })).toBe(1);
    expect(await audits()).toBe(1);
    // النسخة المعطَّلة قابلة للتفعيل الصريح بعد مراجعتها.
    await http().post('/admin/coupons/B142COPY/activate')
      .set(as('admin')).send({ reason: 'مراجعة وتفعيل' }).expect(200);
    expect((await couponOf('B142COPY')).isActive).toBe(true);
  });

  it('isolation, roles, strict body, code rules, window rules', async () => {
    await createCoupon('B142MINE', 'admin').expect(201);
    await createCoupon('B142SELLER', 'seller').expect(201);
    await duplicate('B142SELLER', { newCode: 'B142X1' }).expect(404);
    await duplicate('B142NOPE', { newCode: 'B142X3' }).expect(404);
    for (const role of ['customer', 'seller', 'driver']) {
      await duplicate('B142MINE', { newCode: 'B142X4' }, role).expect(403);
    }
    await http().post('/admin/coupons/B142MINE/duplicate')
      .send({ newCode: 'B142X5' }).expect(401);
    await duplicate('B142MINE', {}).expect(400);
    await duplicate('B142MINE', { newCode: 'x' }).expect(400);
    await duplicate('B142MINE', { newCode: 'DEACTIVATE-ALL' }).expect(400);
    await duplicate('B142MINE', { newCode: 'B142MINE' }).expect(409);
    await duplicate('B142MINE', {
      newCode: 'B142X6', hacker: true,
    }).expect(400);
    await duplicate('B142MINE', {
      newCode: 'B142X7',
      validFrom: new Date(Date.now() + 2 * 86400_000).toISOString(),
      validUntil: new Date(Date.now() + 86400_000).toISOString(),
    }).expect(400);
    await duplicate('B142MINE', {
      newCode: 'B142X8', validFrom: 'not-a-date',
    }).expect(400);
    expect(await prisma.coupon.count({
      where: { code: { startsWith: 'B142X' } },
    })).toBe(0);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    await createCoupon('B142RACE', 'admin').expect(201);
    const [a, b] = await Promise.all([
      duplicate('B142RACE', { newCode: 'B142RACECOPY' }),
      duplicate('B142RACE', { newCode: 'B142RACECOPY' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.coupon.count({
      where: { code: 'B142RACECOPY' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    await createCoupon('B142FAIL', 'admin').expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b142_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b142 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b142_fail_trigger
      BEFORE INSERT ON coupon_management_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'coupon_duplicated')
      EXECUTE FUNCTION b142_fail()`);
    await duplicate('B142FAIL', { newCode: 'B142FAILCOPY' }).expect(500);
    expect(await prisma.coupon.count({
      where: { code: 'B142FAILCOPY' },
    })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b142_fail_trigger ON coupon_management_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b142_fail()');
    await duplicate('B142FAIL', { newCode: 'B142FAILCOPY' }).expect(201);
    expect(await audits()).toBe(1);
  });
});
