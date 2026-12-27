import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 99: كتم/إلغاء كتم كل المتاجر المتابَعة —
 * عزل وأدوار وجسم صارم وعدم تكرار عند بلوغ الحالة
 * وتدقيق بعدّاد متأثر ولا مساس بمفضلة/قائمة/سلة/
 * مقارنة وتزامن وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
const SELLER = 'seller-alnoor-demo';
const SELLER2 = 'seller-aden-demo';
describe('Store follows mute all (batch 99)', () => {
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

  const follow = (sellerId: string, role = 'customer') =>
    http().post('/customer/store-follows').set(as(role)).send({ sellerId });
  const muteOne = (sellerId: string, muted: boolean) =>
    http().patch(`/customer/store-follows/${sellerId}`)
      .set(as('customer')).send({ notificationsMuted: muted });
  const setAll = (muted: boolean, role = 'customer') =>
    http().patch('/customer/store-follows').set(as(role))
      .send({ notificationsMuted: muted });
  const audits = (action: string) =>
    prisma.customerStoreFollowAuditLog.count({ where: { action } });
  const mutedStates = async () => {
    const rows = await prisma.customerStoreFollow.findMany({
      orderBy: { sellerId: 'asc' },
      select: { sellerId: true, notificationsMuted: true },
    });
    return rows;
  };

  it('mutes all affecting only unmuted; re-mute no-op; unmute all', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER2).expect(201);
    await muteOne(SELLER, true).expect(200);
    // مفضلة وقائمة وسلة ومقارنة يجب ألا تُمسّ.
    const product = await prisma.product.findFirstOrThrow({
      where: { status: 'published', deletedAt: null },
      include: { variants: { where: { deletedAt: null, isActive: true } } },
    });
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: product.id }).expect(201);
    await http().post('/customer/compare').set(as('customer'))
      .send({ productId: product.id }).expect(201);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمة باقية' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: product.id,
        variantId: product.variants[0].id, quantity: 1,
      }).expect(201);
    await http().post('/cart/items').set(as('customer'))
      .send({
        productId: product.id,
        variantId: product.variants[0].id, quantity: 1,
      }).expect(201);

    const res = await setAll(true).expect(200);
    expect(res.body.data).toMatchObject({
      notificationsMuted: true, affectedCount: 1,
      alreadyInStateCount: 1, totalCount: 2,
      alreadyApplied: false,
    });
    expect((await mutedStates()).every((r) => r.notificationsMuted))
      .toBe(true);
    expect(await audits('store_follows_muted_all')).toBe(1);
    const audit = await prisma.customerStoreFollowAuditLog
      .findFirstOrThrow({ where: { action: 'store_follows_muted_all' } });
    expect(audit.affectedCount).toBe(1);
    expect(audit.sellerIdSnapshot).toBeNull();
    expect(await prisma.customerFavorite.count()).toBe(1);
    expect(await prisma.customerComparisonItem.count()).toBe(1);
    expect(await prisma.customerSavedListItem.count({
      where: { listId: list.id },
    })).toBe(1);
    expect(await prisma.cartItem.count()).toBe(1);
    // المتابعة والعدد باقيان.
    const listRes = await http().get('/customer/store-follows')
      .set(as('customer')).expect(200);
    expect(listRes.body.data.items).toHaveLength(2);
    expect(listRes.body.data.items.every(
      (i: { notificationsMuted: boolean }) => i.notificationsMuted,
    )).toBe(true);

    const again = await setAll(true).expect(200);
    expect(again.body.data).toMatchObject({
      affectedCount: 0, alreadyApplied: true, totalCount: 2,
    });
    expect(await audits('store_follows_muted_all')).toBe(1);

    const un = await setAll(false).expect(200);
    expect(un.body.data).toMatchObject({
      notificationsMuted: false, affectedCount: 2,
      alreadyInStateCount: 0, alreadyApplied: false,
    });
    expect((await mutedStates()).every((r) => !r.notificationsMuted))
      .toBe(true);
    expect(await audits('store_follows_unmuted_all')).toBe(1);
    const unAgain = await setAll(false).expect(200);
    expect(unAgain.body.data.alreadyApplied).toBe(true);
    expect(await audits('store_follows_unmuted_all')).toBe(1);

    // بلا متابعات: عدم تكرار صريح.
    const empty = await setAll(true, 'customer2').expect(200);
    expect(empty.body.data).toMatchObject({
      affectedCount: 0, totalCount: 0, alreadyApplied: true,
    });
  });

  it('isolation, roles and strict body', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER, 'customer2').expect(201);
    for (const role of ['seller', 'admin', 'driver']) {
      await setAll(true, role).expect(403);
    }
    await http().patch('/customer/store-follows')
      .send({ notificationsMuted: true }).expect(401);
    await http().patch('/customer/store-follows').set(as('customer'))
      .send({ notificationsMuted: true, hacker: true }).expect(400);
    await http().patch('/customer/store-follows').set(as('customer'))
      .send({}).expect(400);
    await http().patch('/customer/store-follows').set(as('customer'))
      .send({ notificationsMuted: 'yes' }).expect(400);
    expect((await mutedStates()).every((r) => !r.notificationsMuted))
      .toBe(true);
    await setAll(true, 'customer2').expect(200);
    const rows = await prisma.customerStoreFollow.findMany({
      select: { customerId: true, notificationsMuted: true },
    });
    expect(rows.filter((r) => r.notificationsMuted)).toHaveLength(1);
    expect(await audits('store_follows_muted_all')).toBe(1);
  });

  it('concurrent mute-all applies once; mute racing follow settles', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER2).expect(201);
    const [a, b] = await Promise.all([setAll(true), setAll(true)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(a.body.data.affectedCount + b.body.data.affectedCount).toBe(2);
    expect(await audits('store_follows_muted_all')).toBe(1);
    expect((await mutedStates()).every((r) => r.notificationsMuted))
      .toBe(true);

    // سباق إلغاء كتم الكل/كتم واحد: نتيجة متسقة بلا خطأ.
    const [c, d] = await Promise.all([
      setAll(false), muteOne(SELLER, true),
    ]);
    expect(c.status).toBe(200);
    expect(d.status).toBe(200);
    const states = await mutedStates();
    // SELLER2 غير مكتوم حتماً؛ SELLER بحسب ترتيب التسلسل.
    expect(states.find((r) => r.sellerId === SELLER2)
      ?.notificationsMuted).toBe(false);
  });

  it('mid-transaction failure rolls back mute and audit', async () => {
    await follow(SELLER).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b99_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b99 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b99_fail_trigger
      BEFORE INSERT ON customer_store_follow_audit_log
      FOR EACH ROW WHEN (NEW.action = 'store_follows_muted_all')
      EXECUTE FUNCTION b99_fail()`);
    await setAll(true).expect(500);
    expect((await mutedStates()).every((r) => !r.notificationsMuted))
      .toBe(true);
    expect(await audits('store_follows_muted_all')).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b99_fail_trigger ON customer_store_follow_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b99_fail()');
    const res = await setAll(true).expect(200);
    expect(res.body.data.affectedCount).toBe(1);
    expect((await mutedStates()).every((r) => r.notificationsMuted))
      .toBe(true);
    expect(await audits('store_follows_muted_all')).toBe(1);
  });
});
