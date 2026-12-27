import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 94: إلغاء متابعة كل المتاجر — عزل وأدوار
 * وجسم صارم وعدم تكرار فارغ وتدقيق بعدّاد ولا مساس
 * بمفضلة/قائمة/سلة وتزامن وحقن فشل rollback —
 * PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
const SELLER = 'seller-alnoor-demo';
const SELLER2 = 'seller-aden-demo';
describe('Store follows clear (batch 94)', () => {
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
  const clear = (role = 'customer', body?: object) => {
    const req = http().delete('/customer/store-follows').set(as(role));
    return body === undefined ? req : req.send(body);
  };
  const audits = () => prisma.customerStoreFollowAuditLog.count({
    where: { action: 'store_follows_cleared' },
  });
  const followCount = async (role = 'customer') => {
    const res = await http().get('/customer/store-follows')
      .set(as(role)).expect(200);
    return res.body.data.items.length as number;
  };

  it('clears all with audit counter; empty re-clear is no-op', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER2).expect(201);
    // مفضلة وقائمة وسلة يجب ألا تُمسّ.
    const product = await prisma.product.findFirstOrThrow({
      where: { status: 'published', deletedAt: null },
      include: { variants: { where: { deletedAt: null, isActive: true } } },
    });
    await http().post('/customer/favorites').set(as('customer'))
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

    const res = await clear().expect(200);
    expect(res.body.data).toMatchObject({
      clearedCount: 2, alreadyApplied: false, items: [],
    });
    expect(await followCount()).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.customerStoreFollowAuditLog
      .findFirstOrThrow({ where: { action: 'store_follows_cleared' } });
    expect(audit.clearedCount).toBe(2);
    expect(audit.sellerIdSnapshot).toBeNull();
    expect(await prisma.customerFavorite.count()).toBe(1);
    expect(await prisma.customerSavedListItem.count({
      where: { listId: list.id },
    })).toBe(1);
    expect(await prisma.cartItem.count()).toBe(1);
    // إعادة متابعة بعد المسح تبدأ غير مكتومة.
    const again = await follow(SELLER).expect(201);
    expect(again.body.data.notificationsMuted).toBe(false);
    await clear().expect(200);

    const empty = await clear().expect(200);
    expect(empty.body.data).toMatchObject({
      clearedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
  });

  it('isolation, roles and strict body', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER, 'customer2').expect(201);
    for (const role of ['seller', 'admin', 'driver']) {
      await clear(role).expect(403);
    }
    await http().delete('/customer/store-follows').expect(401);
    await clear('customer', { hacker: true }).expect(400);
    await clear('customer', { sellerId: SELLER }).expect(400);
    expect(await followCount()).toBe(1);
    await clear('customer2').expect(200);
    expect(await followCount('customer2')).toBe(0);
    expect(await followCount()).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('concurrent clears apply once; follow racing clear settles', async () => {
    await follow(SELLER).expect(201);
    await follow(SELLER2).expect(201);
    const [a, b] = await Promise.all([clear(), clear()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(a.body.data.clearedCount + b.body.data.clearedCount).toBe(2);
    expect(await followCount()).toBe(0);
    expect(await audits()).toBe(1);

    // سباق متابعة/مسح: نتيجة واحدة متسقة بلا خطأ.
    await follow(SELLER).expect(201);
    const [c, d] = await Promise.all([clear(), follow(SELLER2)]);
    expect(c.status).toBe(200);
    expect(d.status).toBe(201);
    const remaining = await prisma.customerStoreFollow.findMany({
      select: { sellerId: true },
    });
    // إما مسح ثم متابعة (يبقى SELLER2) أو متابعة ثم
    // مسح الكل (لا شيء)؛ لا SELLER وحده ولا تكرار.
    expect([0, 1]).toContain(remaining.length);
    if (remaining.length === 1) {
      expect(remaining[0].sellerId).toBe(SELLER2);
    }
  });

  it('mid-transaction failure rolls back clear and audit', async () => {
    await follow(SELLER).expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b94_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b94 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b94_fail_trigger
      BEFORE INSERT ON customer_store_follow_audit_log
      FOR EACH ROW WHEN (NEW.action = 'store_follows_cleared')
      EXECUTE FUNCTION b94_fail()`);
    await clear().expect(500);
    expect(await followCount()).toBe(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b94_fail_trigger ON customer_store_follow_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b94_fail()');
    const res = await clear().expect(200);
    expect(res.body.data.clearedCount).toBe(1);
    expect(await followCount()).toBe(0);
    expect(await audits()).toBe(1);
  });
});
