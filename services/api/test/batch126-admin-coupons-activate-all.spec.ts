import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 126: تفعيل الإدارة كل كوبونات المنصة
 * المعطَّلة — معطَّل وحده ونشط وبائع لا تُمسّ
 * وتدقيق لكل كوبون وسبب إلزامي وعزل وأدوار
 * وجسم صارم وعدم تكرار وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Admin coupons activate all (batch 126)', () => {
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
    code: string, role = 'admin', extra: object = {},
  ) => http().post(role === 'admin' ? '/admin/coupons' : '/seller/coupons')
    .set(as(role)).send({
      code, titleAr: `عرض ${code}`, titleEn: `Offer ${code}`,
      discountType: 'percent', percentOff: 10, ...extra,
    });
  const activateAll = (body: object, role = 'admin') =>
    http().post('/admin/coupons/activate-all')
      .set(as(role)).send(body);
  const couponOf = (code: string) => prisma.coupon.findUniqueOrThrow({
    where: { code },
  });
  const audits = (reason?: string) =>
    prisma.couponManagementAuditLog.count({
      where: {
        action: 'coupon_activated',
        ...(reason ? { reason } : {}),
      },
    });

  it('activates platform inactive only, audits each, resend safe', async () => {
    await createCoupon('B126A', 'admin', { isActive: false }).expect(201);
    await createCoupon('B126B', 'admin', {
      isActive: false,
      validFrom: new Date(Date.now() - 2 * 86400_000).toISOString(),
      validUntil: new Date(Date.now() - 86400_000).toISOString(),
    }).expect(201);
    await createCoupon('B126ON').expect(201);
    await createCoupon('B126SELLER', 'seller', { isActive: false })
      .expect(201);
    const onBefore = await couponOf('B126ON');
    const sellerBefore = await couponOf('B126SELLER');
    const expiredUntil = (await couponOf('B126B')).validUntil;

    const res = await activateAll({ reason: 'استئناف عروض المنصة' })
      .expect(200);
    expect(res.body.data.codes).toEqual(
      expect.arrayContaining(['B126A', 'B126B']));
    expect(res.body.data.codes).not.toContain('B126ON');
    expect(res.body.data.codes).not.toContain('B126SELLER');
    expect(res.body.data.activatedCount)
      .toBe(res.body.data.codes.length);
    expect(res.body.data).toMatchObject({
      inactiveCountAfter: 0, alreadyApplied: false,
    });
    for (const code of ['B126A', 'B126B']) {
      const row = await couponOf(code);
      expect(row.isActive).toBe(true);
      expect(row.version).toBe(1);
    }
    // نافذة المنتهي لا تُمدَّد.
    expect((await couponOf('B126B')).validUntil)
      .toEqual(expiredUntil);
    expect((await couponOf('B126ON')).version).toBe(onBefore.version);
    expect((await couponOf('B126SELLER')).isActive).toBe(false);
    expect((await couponOf('B126SELLER')).version)
      .toBe(sellerBefore.version);
    expect(await audits('استئناف عروض المنصة'))
      .toBe(res.body.data.activatedCount);
    const auditRows = await prisma.couponManagementAuditLog.findMany({
      where: { action: 'coupon_activated', reason: 'استئناف عروض المنصة' },
      orderBy: { seq: 'asc' },
    });
    expect(auditRows.map((a) => a.couponCode))
      .toEqual(expect.arrayContaining(['B126A', 'B126B']));
    expect(JSON.stringify(auditRows)).not.toContain('770000001');

    const again = await activateAll({ reason: 'استئناف عروض المنصة' })
      .expect(200);
    expect(again.body.data).toMatchObject({
      activatedCount: 0, alreadyApplied: true,
    });
    expect(await audits('استئناف عروض المنصة'))
      .toBe(res.body.data.activatedCount);
    expect((await couponOf('B126A')).version).toBe(1);
  });

  it('reason required, strict body, roles and reserved code', async () => {
    await createCoupon('B126C', 'admin', { isActive: false }).expect(201);
    await activateAll({}).expect(400);
    await activateAll({ reason: 'x' }).expect(400);
    await activateAll({ reason: 'سبب صالح', hacker: true }).expect(400);
    await activateAll({ reason: 42 }).expect(400);
    for (const role of ['customer', 'seller', 'driver']) {
      await activateAll({ reason: 'سبب صالح' }, role).expect(403);
    }
    await http().post('/admin/coupons/activate-all')
      .send({ reason: 'سبب صالح' }).expect(401);
    expect((await couponOf('B126C')).isActive).toBe(false);
    expect(await audits('سبب صالح')).toBe(0);
    await createCoupon('ACTIVATE-ALL').expect(400);
    await createCoupon('ACTIVATE-ALL', 'seller').expect(400);
  });

  it('concurrent bulks activate once; failure rolls back', async () => {
    // صفّر المعطَّل أولاً لعزل عدّادات السباق.
    await activateAll({ reason: 'تصفير قبل السباق' }).expect(200);
    await createCoupon('B126R1', 'admin', { isActive: false }).expect(201);
    await createCoupon('B126R2', 'admin', { isActive: false }).expect(201);
    const [a, b] = await Promise.all([
      activateAll({ reason: 'سباق تفعيل جماعي' }),
      activateAll({ reason: 'سباق تفعيل جماعي' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.activatedCount, b.body.data.activatedCount]
        .sort()).toEqual([0, 2]);
    expect(await audits('سباق تفعيل جماعي')).toBe(2);
    expect((await couponOf('B126R1')).version).toBe(1);

    await createCoupon('B126F1', 'admin', { isActive: false }).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b126_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b126 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b126_fail_trigger
      BEFORE INSERT ON coupon_management_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'coupon_activated'
        AND NEW.coupon_code = 'B126F1')
      EXECUTE FUNCTION b126_fail()`);
    await activateAll({ reason: 'حقن فشل منتصف معاملة' }).expect(500);
    expect((await couponOf('B126F1')).isActive).toBe(false);
    expect((await couponOf('B126F1')).version).toBe(0);
    expect(await audits('حقن فشل منتصف معاملة')).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b126_fail_trigger ON coupon_management_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b126_fail()');
    const res = await activateAll({ reason: 'بعد إزالة الفشل' })
      .expect(200);
    expect(res.body.data.activatedCount).toBe(1);
    expect((await couponOf('B126F1')).isActive).toBe(true);
    expect(await audits('بعد إزالة الفشل')).toBe(1);
  });
});
