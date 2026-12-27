import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 135: إلغاء كل تصويتات «مفيد» للعميل —
 * عزل عميل آخر وأدوار وجسم صارم وإزالة ولو
 * مخفية المراجعة وتدقيق بعدّاد وعدم تكرار
 * وتزامن وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Customer remove all helpful votes (batch 135)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  let seq = 0;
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
    seq = 0;
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  async function seedVote(opts: {
    voterId?: string; status?: string;
  } = {}) {
    seq += 1;
    const product = await prisma.product.findFirstOrThrow({
      where: { sellerId: 'seller-alnoor-demo' },
      include: { variants: { take: 1 } },
    });
    const order = await prisma.order.create({
      data: {
        id: randomUUID(), customerId: 'user-demo-customer-2',
        orderNumber: `YM-20261223-${String(9200 + seq)}`,
        customerName: 'عميل اختبار', phone: '+967770000002',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'عنوان اختبار', status: 'delivered',
        subtotalYer: 10000, deliveryFeeYer: 1000, totalYer: 11000,
      },
    });
    const item = await prisma.orderItem.create({
      data: {
        id: randomUUID(), orderId: order.id,
        productId: product.id, variantId: product.variants[0].id,
        quantity: 1, unitPriceYer: 10000, lineTotalYer: 10000,
        sortOrder: 0,
      },
    });
    const review = await prisma.productReview.create({
      data: {
        id: randomUUID(), customerId: 'user-demo-customer-2',
        productId: product.id, sellerId: 'seller-alnoor-demo',
        orderId: order.id, orderItemId: item.id,
        rating: 5, comment: 'مراجعة اختبار',
        status: opts.status ?? 'published',
        ...(opts.status === 'hidden' ? {
          hiddenByUserId: 'user-demo-admin',
          hiddenReason: 'إخفاء اختبار', hiddenAt: new Date(),
        } : {}),
      },
    });
    await prisma.reviewHelpfulVote.create({
      data: {
        reviewId: review.id,
        customerId: opts.voterId ?? 'user-demo-customer',
      },
    });
    return review;
  }
  const delAll = (body: object = {}, role = 'customer') =>
    http().delete('/customer/reviews/helpful-votes')
      .set(as(role)).send(body);
  const audits = () => prisma.afterSalesAuditLog.count({
    where: { action: 'review_helpful_unvoted_all' },
  });
  const myVotes = () => prisma.reviewHelpfulVote.count({
    where: { customerId: 'user-demo-customer' },
  });

  it('removes all my votes incl hidden review, other voter stays', async () => {
    const a = await seedVote();
    const hidden = await seedVote({ status: 'hidden' });
    const other = await seedVote({ voterId: 'user-demo-customer-2' });
    // صوت آخر على مراجعتي الأولى: عدّادها بعد الإزالة 1 لا صفر.
    await prisma.reviewHelpfulVote.create({
      data: { reviewId: a.id, customerId: 'user-demo-customer-2' },
    });
    const res = await delAll().expect(200);
    expect(res.body.data).toMatchObject({
      deletedCount: 2, alreadyApplied: false,
    });
    expect(await myVotes()).toBe(0);
    expect(await prisma.reviewHelpfulVote.count({
      where: { customerId: 'user-demo-customer-2' },
    })).toBe(2);
    expect(await prisma.reviewHelpfulVote.count({
      where: { reviewId: hidden.id },
    })).toBe(0);
    expect(await prisma.reviewHelpfulVote.count({
      where: { reviewId: other.id },
    })).toBe(1);
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: a.id },
    });
    expect(row.rating).toBe(5);
    expect(row.status).toBe('published');
    expect(await audits()).toBe(2);
    const auditA = await prisma.afterSalesAuditLog.findFirstOrThrow({
      where: {
        action: 'review_helpful_unvoted_all', entityId: a.id,
      },
    });
    expect(auditA.metadata).toMatchObject({
      helpfulCount: 1, bulk: true,
    });
    const again = await delAll().expect(200);
    expect(again.body.data).toMatchObject({
      deletedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
  });

  it('roles, strict body and empty no-op', async () => {
    const empty = await delAll().expect(200);
    expect(empty.body.data).toMatchObject({
      deletedCount: 0, alreadyApplied: true,
    });
    await seedVote();
    await delAll({}, 'seller').expect(403);
    await delAll({}, 'admin').expect(403);
    await delAll({}, 'driver').expect(403);
    await http().delete('/customer/reviews/helpful-votes')
      .send({}).expect(401);
    await delAll({ hacker: true }).expect(400);
    expect(await myVotes()).toBe(1);
    expect(await audits()).toBe(0);
    const otherCustomer = await delAll({}, 'customer2').expect(200);
    expect(otherCustomer.body.data.deletedCount).toBe(0);
    expect(await myVotes()).toBe(1);
  });

  it('concurrent bulk removals affect once with one audit set', async () => {
    await seedVote();
    await seedVote({ status: 'hidden' });
    const [a, b] = await Promise.all([delAll(), delAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deletedCount, b.body.data.deletedCount].sort())
      .toEqual([0, 2]);
    expect(await myVotes()).toBe(0);
    expect(await audits()).toBe(2);
  });

  it('mid-transaction failure rolls back removal and audits', async () => {
    await seedVote();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b135_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b135 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b135_fail_trigger
      BEFORE INSERT ON after_sales_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'review_helpful_unvoted_all')
      EXECUTE FUNCTION b135_fail()`);
    await delAll().expect(500);
    expect(await myVotes()).toBe(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b135_fail_trigger ON after_sales_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b135_fail()');
    const res = await delAll().expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
