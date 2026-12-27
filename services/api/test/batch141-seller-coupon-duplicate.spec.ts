import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 141: نسخ البائع كوبونه برمز جديد
 * معطَّلاً — نطاق وحدود ونافذة بديلة وعزل
 * وأدوار وجسم صارم ورمز مأخوذ وتدقيق بلا
 * هاتف وتزامن وحقن فشل rollback
 * — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Seller coupon duplicate (batch 141)', () => {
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

  const duplicate = (code: string, body: object, role = 'seller') =>
    http().post(`/seller/coupons/${code}/duplicate`)
      .set(as(role)).send(body);
  const couponOf = (code: string) => prisma.coupon.findUniqueOrThrow({
    where: { code },
  });
  const audits = () => prisma.couponManagementAuditLog.count({
    where: { action: 'coupon_duplicated' },
  });

  it('duplicates own coupon inactive with scope/limits, audit, resend 409', async () => {
    await createCoupon('B141SRC', 'seller', {
      percentOff: 15, maxDiscountYer: 5000, minSubtotalYer: 20000,
      usageLimitTotal: 50, usageLimitPerCustomer: 2,
    }).expect(201);
    const from = new Date(Date.now() + 86400_000).toISOString();
    const until = new Date(Date.now() + 10 * 86400_000).toISOString();
    const res = await duplicate('B141SRC', {
      newCode: 'b141copy', validFrom: from, validUntil: until,
      reason: 'تجديد عرض موسمي',
    }).expect(201);
    expect(res.body.data).toMatchObject({
      code: 'B141COPY', sourceCode: 'B141SRC', isActive: false,
      isDemo: false, percentOff: 15, maxDiscountYer: 5000,
      minSubtotalYer: 20000, usageLimitTotal: 50,
      usageLimitPerCustomer: 2, redeemedCount: 0,
      discountBearer: 'seller', alreadyApplied: false,
    });
    expect(res.body.data.validFrom).toBe(from);
    expect(res.body.data.validUntil).toBe(until);
    const src = await couponOf('B141SRC');
    expect(src.isActive).toBe(true);
    const copy = await couponOf('B141COPY');
    expect(copy.ownerSellerId).toBe(src.ownerSellerId);
    expect(copy.scopeSellerId).toBe(src.scopeSellerId);
    expect(await prisma.couponRedemption.count({
      where: { couponCode: 'B141COPY' },
    })).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.couponManagementAuditLog.findFirstOrThrow({
      where: { action: 'coupon_duplicated' },
    });
    expect(audit.couponCode).toBe('B141COPY');
    expect(JSON.stringify(audit)).not.toContain('770000001');
    // إعادة الإرسال: رمز مأخوذ 409 بلا نسخة أو تدقيق ثانٍ.
    await duplicate('B141SRC', { newCode: 'B141COPY' }).expect(409);
    expect(await prisma.coupon.count({
      where: { code: 'B141COPY' },
    })).toBe(1);
    expect(await audits()).toBe(1);
    // النسخة المعطَّلة قابلة للتفعيل الصريح بعد مراجعتها.
    await http().post('/seller/coupons/B141COPY/activate')
      .set(as('seller')).send({ reason: 'مراجعة وتفعيل' }).expect(200);
    expect((await couponOf('B141COPY')).isActive).toBe(true);
  });

  it('isolation, roles, strict body, code rules, window rules', async () => {
    await createCoupon('B141MINE').expect(201);
    await createCoupon('B141ADMIN', 'admin').expect(201);
    await createCoupon('B141OTHER', 'seller2').expect(201);
    await duplicate('B141OTHER', { newCode: 'B141X1' }).expect(404);
    await duplicate('B141ADMIN', { newCode: 'B141X2' }).expect(404);
    await duplicate('B141NOPE', { newCode: 'B141X3' }).expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await duplicate('B141MINE', { newCode: 'B141X4' }, role).expect(403);
    }
    await http().post('/seller/coupons/B141MINE/duplicate')
      .send({ newCode: 'B141X5' }).expect(401);
    await duplicate('B141MINE', {}).expect(400);
    await duplicate('B141MINE', { newCode: 'x' }).expect(400);
    await duplicate('B141MINE', { newCode: 'DEACTIVATE-ALL' }).expect(400);
    await duplicate('B141MINE', { newCode: 'B141MINE' }).expect(409);
    await duplicate('B141MINE', {
      newCode: 'B141X6', hacker: true,
    }).expect(400);
    await duplicate('B141MINE', {
      newCode: 'B141X7',
      validFrom: new Date(Date.now() + 2 * 86400_000).toISOString(),
      validUntil: new Date(Date.now() + 86400_000).toISOString(),
    }).expect(400);
    await duplicate('B141MINE', {
      newCode: 'B141X8', validFrom: 'not-a-date',
    }).expect(400);
    expect(await prisma.coupon.count({
      where: { code: { startsWith: 'B141X' } },
    })).toBe(0);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    await createCoupon('B141RACE').expect(201);
    const [a, b] = await Promise.all([
      duplicate('B141RACE', { newCode: 'B141RACECOPY' }),
      duplicate('B141RACE', { newCode: 'B141RACECOPY' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.coupon.count({
      where: { code: 'B141RACECOPY' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    await createCoupon('B141FAIL').expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b141_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b141 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b141_fail_trigger
      BEFORE INSERT ON coupon_management_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'coupon_duplicated')
      EXECUTE FUNCTION b141_fail()`);
    await duplicate('B141FAIL', { newCode: 'B141FAILCOPY' }).expect(500);
    expect(await prisma.coupon.count({
      where: { code: 'B141FAILCOPY' },
    })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b141_fail_trigger ON coupon_management_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b141_fail()');
    await duplicate('B141FAIL', { newCode: 'B141FAILCOPY' }).expect(201);
    expect(await audits()).toBe(1);
  });
});
