import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 116: تعطيل البائع كل كوبوناته النشطة —
 * نشط وحده ومعطَّل وإدارة وبائع آخر لا تُمسّ
 * وتدقيق لكل كوبون وسبب إلزامي وعزل وأدوار
 * وجسم صارم وعدم تكرار وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005', seller2: '770000006',
};
describe('Seller coupons deactivate all (batch 116)', () => {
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
  const deactivateAll = (body: object, role = 'seller') =>
    http().post('/seller/coupons/deactivate-all')
      .set(as(role)).send(body);
  const couponOf = (code: string) => prisma.coupon.findUniqueOrThrow({
    where: { code },
  });
  const audits = (action = 'coupon_deactivated') =>
    prisma.couponManagementAuditLog.count({ where: { action } });

  it('deactivates own active only, audits each, resend safe', async () => {
    await createCoupon('B116A').expect(201);
    await createCoupon('B116B', 'seller', {
      validFrom: new Date(Date.now() + 86400_000).toISOString(),
      validUntil: new Date(Date.now() + 2 * 86400_000).toISOString(),
    }).expect(201);
    await createCoupon('B116OFF', 'seller', { isActive: false })
      .expect(201);
    await createCoupon('B116ADMIN', 'admin').expect(201);
    await createCoupon('B116OTHER', 'seller2').expect(201);
    const offBefore = await couponOf('B116OFF');

    const res = await deactivateAll({ reason: 'إيقاف طارئ لعروضي' })
      .expect(200);
    expect(res.body.data).toEqual({
      deactivatedCount: 2, codes: ['B116A', 'B116B'],
      activeCountAfter: 0, alreadyApplied: false,
    });
    for (const code of ['B116A', 'B116B']) {
      const row = await couponOf(code);
      expect(row.isActive).toBe(false);
      expect(row.version).toBe(1);
    }
    // المعطَّل أصلاً والإدارة وبائع آخر لا تُمسّ.
    expect((await couponOf('B116OFF')).version).toBe(offBefore.version);
    expect((await couponOf('B116ADMIN')).isActive).toBe(true);
    expect((await couponOf('B116OTHER')).isActive).toBe(true);
    expect(await audits()).toBe(2);
    const auditRows = await prisma.couponManagementAuditLog.findMany({
      where: { action: 'coupon_deactivated' },
      orderBy: { seq: 'asc' },
    });
    expect(auditRows.map((a) => a.couponCode)).toEqual(['B116A', 'B116B']);
    expect(auditRows.every(
      (a) => a.reason === 'إيقاف طارئ لعروضي')).toBe(true);
    expect(JSON.stringify(auditRows)).not.toContain('770000001');

    const again = await deactivateAll({ reason: 'إيقاف طارئ لعروضي' })
      .expect(200);
    expect(again.body.data).toMatchObject({
      deactivatedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
    expect((await couponOf('B116A')).version).toBe(1);
  });

  it('reason required, strict body, roles and reserved code', async () => {
    await createCoupon('B116C').expect(201);
    await deactivateAll({}).expect(400);
    await deactivateAll({ reason: 'x' }).expect(400);
    await deactivateAll({ reason: 'سبب صالح', hacker: true })
      .expect(400);
    await deactivateAll({ reason: 42 }).expect(400);
    for (const role of ['customer', 'admin', 'driver']) {
      await deactivateAll({ reason: 'سبب صالح' }, role).expect(403);
    }
    await http().post('/seller/coupons/deactivate-all')
      .send({ reason: 'سبب صالح' }).expect(401);
    expect((await couponOf('B116C')).isActive).toBe(true);
    expect(await audits()).toBe(0);
    // رمز محجوز لمسار التعطيل الجماعي.
    await createCoupon('DEACTIVATE-ALL').expect(400);
    await createCoupon('DEACTIVATE-ALL', 'admin').expect(400);
  });

  it('seller2 bulk touches only own; empty is already applied', async () => {
    await createCoupon('B116MINE').expect(201);
    const empty = await deactivateAll(
      { reason: 'لا عروض نشطة' }, 'seller2').expect(200);
    expect(empty.body.data).toMatchObject({
      deactivatedCount: 0, alreadyApplied: true,
    });
    expect((await couponOf('B116MINE')).isActive).toBe(true);
    expect(await audits()).toBe(0);
  });

  it('concurrent bulks deactivate once; failure rolls back', async () => {
    await createCoupon('B116R1').expect(201);
    await createCoupon('B116R2').expect(201);
    const [a, b] = await Promise.all([
      deactivateAll({ reason: 'سباق تعطيل جماعي' }),
      deactivateAll({ reason: 'سباق تعطيل جماعي' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.deactivatedCount, b.body.data.deactivatedCount]
        .sort()).toEqual([0, 2]);
    expect(await audits()).toBe(2);
    expect((await couponOf('B116R1')).version).toBe(1);

    await createCoupon('B116F1').expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b116_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b116 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b116_fail_trigger
      BEFORE INSERT ON coupon_management_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'coupon_deactivated'
        AND NEW.coupon_code = 'B116F1')
      EXECUTE FUNCTION b116_fail()`);
    await deactivateAll({ reason: 'حقن فشل منتصف معاملة' }).expect(500);
    expect((await couponOf('B116F1')).isActive).toBe(true);
    expect((await couponOf('B116F1')).version).toBe(0);
    expect(await audits()).toBe(2);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b116_fail_trigger ON coupon_management_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b116_fail()');
    const res = await deactivateAll({ reason: 'بعد إزالة الفشل' })
      .expect(200);
    expect(res.body.data.deactivatedCount).toBe(1);
    expect((await couponOf('B116F1')).isActive).toBe(false);
    expect(await audits()).toBe(3);
  });
});
