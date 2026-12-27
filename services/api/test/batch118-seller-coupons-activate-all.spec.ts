import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 118: تفعيل البائع كل كوبوناته
 * المعطَّلة — معطَّل وحده ونشط وإدارة وبائع
 * آخر لا تُمسّ وتدقيق لكل كوبون وسبب إلزامي
 * وعزل وأدوار وجسم صارم وعدم تكرار وتزامن
 * وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Seller coupons activate all (batch 118)', () => {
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
  const activateAll = (body: object, role = 'seller') =>
    http().post('/seller/coupons/activate-all')
      .set(as(role)).send(body);
  const couponOf = (code: string) => prisma.coupon.findUniqueOrThrow({
    where: { code },
  });
  const audits = (action = 'coupon_activated') =>
    prisma.couponManagementAuditLog.count({ where: { action } });

  it('activates own disabled only, audits each, resend safe', async () => {
    await createCoupon('B118A', 'seller', { isActive: false }).expect(201);
    await createCoupon('B118B', 'seller', {
      isActive: false,
      validFrom: new Date(Date.now() - 2 * 86400_000).toISOString(),
      validUntil: new Date(Date.now() - 86400_000).toISOString(),
    }).expect(201);
    await createCoupon('B118ON').expect(201);
    await createCoupon('B118ADMIN', 'admin', { isActive: false })
      .expect(201);
    await createCoupon('B118OTHER', 'seller2', { isActive: false })
      .expect(201);
    const onBefore = await couponOf('B118ON');
    const expiredUntil = (await couponOf('B118B')).validUntil;

    const res = await activateAll({ reason: 'استئناف عروضي' })
      .expect(200);
    expect(res.body.data).toEqual({
      activatedCount: 2, codes: ['B118A', 'B118B'],
      inactiveCountAfter: 0, alreadyApplied: false,
    });
    for (const code of ['B118A', 'B118B']) {
      const row = await couponOf(code);
      expect(row.isActive).toBe(true);
      expect(row.version).toBe(1);
    }
    // النافذة لا تُمدَّد: المنتهي منتهٍ رغم التفعيل.
    expect((await couponOf('B118B')).validUntil)
      .toEqual(expiredUntil);
    // النشط أصلاً والإدارة وبائع آخر لا تُمسّ.
    expect((await couponOf('B118ON')).version).toBe(onBefore.version);
    expect((await couponOf('B118ADMIN')).isActive).toBe(false);
    expect((await couponOf('B118OTHER')).isActive).toBe(false);
    expect(await audits()).toBe(2);
    const auditRows = await prisma.couponManagementAuditLog.findMany({
      where: { action: 'coupon_activated' },
      orderBy: { seq: 'asc' },
    });
    expect(auditRows.map((a) => a.couponCode)).toEqual(['B118A', 'B118B']);
    expect(auditRows.every(
      (a) => a.reason === 'استئناف عروضي')).toBe(true);
    expect(JSON.stringify(auditRows)).not.toContain('770000001');

    const again = await activateAll({ reason: 'استئناف عروضي' })
      .expect(200);
    expect(again.body.data).toMatchObject({
      activatedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
    expect((await couponOf('B118A')).version).toBe(1);
  });

  it('reason required, strict body, roles and reserved code', async () => {
    await createCoupon('B118C', 'seller', { isActive: false })
      .expect(201);
    await activateAll({}).expect(400);
    await activateAll({ reason: 'x' }).expect(400);
    await activateAll({ reason: 'سبب صالح', hacker: true })
      .expect(400);
    await activateAll({ reason: 42 }).expect(400);
    for (const role of ['customer', 'admin', 'driver']) {
      await activateAll({ reason: 'سبب صالح' }, role).expect(403);
    }
    await http().post('/seller/coupons/activate-all')
      .send({ reason: 'سبب صالح' }).expect(401);
    expect((await couponOf('B118C')).isActive).toBe(false);
    expect(await audits()).toBe(0);
    // رمز محجوز لمسار التفعيل الجماعي.
    await createCoupon('ACTIVATE-ALL').expect(400);
    await createCoupon('ACTIVATE-ALL', 'admin').expect(400);
  });

  it('seller2 bulk touches only own; empty is already applied', async () => {
    await createCoupon('B118MINE', 'seller', { isActive: false })
      .expect(201);
    const empty = await activateAll(
      { reason: 'لا عروض معطلة' }, 'seller2').expect(200);
    expect(empty.body.data).toMatchObject({
      activatedCount: 0, alreadyApplied: true,
    });
    expect((await couponOf('B118MINE')).isActive).toBe(false);
    expect(await audits()).toBe(0);
  });

  it('concurrent bulks activate once; failure rolls back', async () => {
    await createCoupon('B118R1', 'seller', { isActive: false })
      .expect(201);
    await createCoupon('B118R2', 'seller', { isActive: false })
      .expect(201);
    const [a, b] = await Promise.all([
      activateAll({ reason: 'سباق تفعيل جماعي' }),
      activateAll({ reason: 'سباق تفعيل جماعي' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.activatedCount, b.body.data.activatedCount]
        .sort()).toEqual([0, 2]);
    expect(await audits()).toBe(2);
    expect((await couponOf('B118R1')).version).toBe(1);

    await createCoupon('B118F1', 'seller', { isActive: false })
      .expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b118_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b118 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b118_fail_trigger
      BEFORE INSERT ON coupon_management_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'coupon_activated'
        AND NEW.coupon_code = 'B118F1')
      EXECUTE FUNCTION b118_fail()`);
    await activateAll({ reason: 'حقن فشل منتصف معاملة' }).expect(500);
    expect((await couponOf('B118F1')).isActive).toBe(false);
    expect((await couponOf('B118F1')).version).toBe(0);
    expect(await audits()).toBe(2);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b118_fail_trigger ON coupon_management_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b118_fail()');
    const res = await activateAll({ reason: 'بعد إزالة الفشل' })
      .expect(200);
    expect(res.body.data.activatedCount).toBe(1);
    expect((await couponOf('B118F1')).isActive).toBe(true);
    expect(await audits()).toBe(3);
  });
});
