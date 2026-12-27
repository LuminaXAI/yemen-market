import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 139: حذف العميل كل مراجعاته —
 * منشورة ومخفية ومحذوفة أصلاً وعزل
 * وأدوار وجسم صارم وتدقيق بلا نص
 * وإشعار بائع وعدم تكرار وتزامن وحقن
 * فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Customer delete all own reviews (batch 139)', () => {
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

  async function seedReview(opts: {
    ownerId?: string; status?: string; reply?: boolean;
  } = {}) {
    seq += 1;
    const product = await prisma.product.findFirstOrThrow({
      where: { sellerId: 'seller-alnoor-demo' },
      include: { variants: { take: 1 } },
    });
    const owner = opts.ownerId ?? 'user-demo-customer';
    const order = await prisma.order.create({
      data: {
        id: randomUUID(), customerId: owner,
        orderNumber: `YM-20261224-${String(9300 + seq)}`,
        customerName: 'عميل اختبار', phone: '+967770000001',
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
        sortOrder: 0, sellerId: 'seller-alnoor-demo',
      },
    });
    const review = await prisma.productReview.create({
      data: {
        id: randomUUID(), customerId: owner,
        productId: product.id, sellerId: 'seller-alnoor-demo',
        orderId: order.id, orderItemId: item.id,
        rating: 4, comment: 'تعليق سري للاختبار',
        status: opts.status ?? 'published',
        ...(opts.reply ? {
          sellerReplyText: 'رد بائع للاختبار',
          sellerReplyAt: new Date(),
        } : {}),
        ...(opts.status === 'hidden' ? {
          hiddenByUserId: 'user-demo-admin',
          hiddenReason: 'إخفاء اختبار', hiddenAt: new Date(),
        } : {}),
      },
    });
    return { review, order, product };
  }

  const delAll = (body: object = {}, role = 'customer') =>
    http().delete('/customer/reviews').set(as(role)).send(body);
  const audits = () => prisma.afterSalesAuditLog.count({
    where: { action: 'reviews_deleted_all_by_customer' },
  });

  it('deletes published+hidden, clears votes/replies, audits, notifies', async () => {
    const a = await seedReview({ reply: true });
    const b = await seedReview({ status: 'hidden' });
    const other = await seedReview({ ownerId: 'user-demo-customer-2' });
    await prisma.reviewHelpfulVote.create({
      data: { reviewId: a.review.id, customerId: 'user-demo-customer-2' },
    });
    const res = await delAll().expect(200);
    expect(res.body.data).toMatchObject({
      deleted: 2, publishedDeleted: 1, hiddenDeleted: 1,
      helpfulVotesRemoved: 1, alreadyApplied: false,
    });
    for (const r of [a.review, b.review]) {
      const row = await prisma.productReview.findUniqueOrThrow({ where: { id: r.id } });
      expect(row.status).toBe('deleted');
      expect(row.comment).toBeNull();
      expect(row.sellerReplyText).toBeNull();
      expect(row.deletedAt).not.toBeNull();
    }
    const hiddenRow = await prisma.productReview.findUniqueOrThrow({ where: { id: b.review.id } });
    expect(hiddenRow.hiddenReason).toBe('إخفاء اختبار');
    expect((await prisma.productReview.findUniqueOrThrow({ where: { id: other.review.id } })).status).toBe('published');
    expect(await prisma.reviewHelpfulVote.count()).toBe(0);
    const mine = await http().get('/customer/reviews').set(as('customer')).expect(200);
    expect(mine.body.data).toHaveLength(0);
    expect(await audits()).toBe(2);
    const auditRows = await prisma.afterSalesAuditLog.findMany({
      where: { action: 'reviews_deleted_all_by_customer' },
    });
    expect(JSON.stringify(auditRows.map((x) => x.metadata))).not.toContain('تعليق سري');
    expect(await prisma.notification.count({ where: { type: 'product_review_deleted' } })).toBeGreaterThan(0);
    // إعادة كتابة المخفية المحذوفة ممنوعة، والمنشورة ممكنة.
    await http().post('/customer/reviews').set(as('customer'))
      .send({ orderId: b.order.id, productId: b.product.id, rating: 5 }).expect(409);
    await http().post('/customer/reviews').set(as('customer'))
      .send({ orderId: a.order.id, productId: a.product.id, rating: 5 }).expect(201);
    // حذف الكل مجدداً يحذف الجديدة وحدها.
    const second = await delAll().expect(200);
    expect(second.body.data.deleted).toBe(1);
    const again = await delAll().expect(200);
    expect(again.body.data).toMatchObject({ deleted: 0, alreadyApplied: true });
    expect(await audits()).toBe(3);
  });

  it('empty no-op, roles, strict body, isolation', async () => {
    const empty = await delAll().expect(200);
    expect(empty.body.data.alreadyApplied).toBe(true);
    const mine = await seedReview();
    await delAll({}, 'seller').expect(403);
    await delAll({}, 'admin').expect(403);
    await delAll({}, 'driver').expect(403);
    await http().delete('/customer/reviews').send({}).expect(401);
    await delAll({ hacker: true }).expect(400);
    const otherRes = await delAll({}, 'customer2').expect(200);
    expect(otherRes.body.data.deleted).toBe(0);
    expect((await prisma.productReview.findUniqueOrThrow({ where: { id: mine.review.id } })).status).toBe('published');
    expect(await audits()).toBe(0);
  });

  it('concurrent delete-all affects once with audits once', async () => {
    await seedReview();
    await seedReview();
    const [a, b] = await Promise.all([delAll(), delAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deleted, b.body.data.deleted].sort()).toEqual([0, 2]);
    expect(await audits()).toBe(2);
  });

  it('mid-transaction failure rolls back all deletes and audits', async () => {
    const a = await seedReview({ reply: true });
    await seedReview();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b139_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b139 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b139_fail_trigger
      BEFORE INSERT ON after_sales_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'reviews_deleted_all_by_customer')
      EXECUTE FUNCTION b139_fail()`);
    await delAll().expect(500);
    const row = await prisma.productReview.findUniqueOrThrow({ where: { id: a.review.id } });
    expect(row.status).toBe('published');
    expect(row.comment).toBe('تعليق سري للاختبار');
    expect(await prisma.productReview.count({ where: { customerId: 'user-demo-customer', status: 'published' } })).toBe(2);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe('DROP TRIGGER b139_fail_trigger ON after_sales_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b139_fail()');
    const res = await delAll().expect(200);
    expect(res.body.data.deleted).toBe(2);
    expect(await audits()).toBe(2);
  });
});
