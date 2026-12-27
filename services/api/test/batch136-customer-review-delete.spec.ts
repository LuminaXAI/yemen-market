import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 136: حذف العميل لمراجعته — منشورة
 * ومخفية وعزل وأدوار وجسم صارم وتدقيق بلا
 * نص وإشعار بائع وعدم تكرار وإعادة إنشاء
 * وتزامن وحقن فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Customer delete own review (batch 136)', () => {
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
  const del = (id: string, body: object = {}, role = 'customer') =>
    http().delete(`/customer/reviews/${id}`).set(as(role)).send(body);
  const audits = () => prisma.afterSalesAuditLog.count({
    where: { action: 'review_deleted_by_customer' },
  });

  it('deletes published review, clears text/votes, audits, notifies', async () => {
    const { review, order, product } = await seedReview({ reply: true });
    await prisma.reviewHelpfulVote.create({
      data: { reviewId: review.id, customerId: 'user-demo-customer-2' },
    });
    const res = await del(review.id).expect(200);
    expect(res.body.data).toMatchObject({
      status: 'deleted', alreadyApplied: false, helpfulVotesRemoved: 1,
    });
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(row.status).toBe('deleted');
    expect(row.comment).toBeNull();
    expect(row.sellerReplyText).toBeNull();
    expect(row.deletedAt).not.toBeNull();
    expect(await prisma.reviewHelpfulVote.count({
      where: { reviewId: review.id },
    })).toBe(0);
    const mine = await http().get('/customer/reviews')
      .set(as('customer')).expect(200);
    expect(mine.body.data.map((r: { id: string }) => r.id))
      .not.toContain(review.id);
    const pub = await http()
      .get(`/catalog/products/${product.id}/reviews`).expect(200);
    expect(pub.body.data.ratingCount).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.afterSalesAuditLog.findFirstOrThrow({
      where: { action: 'review_deleted_by_customer' },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain('تعليق سري');
    expect(audit.metadata).toMatchObject({
      helpfulVotesRemoved: 1, hadSellerReply: true, wasHidden: false,
    });
    expect(await prisma.notification.count({
      where: { type: 'product_review_deleted' },
    })).toBeGreaterThan(0);
    const again = await del(review.id).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await audits()).toBe(1);
    // إعادة إنشاء من الطلب نفسه بعد حذف منشورة.
    const recreated = await http().post('/customer/reviews')
      .set(as('customer'))
      .send({ orderId: order.id, productId: product.id, rating: 5 })
      .expect(201);
    expect(recreated.body.data.status).toBe('published');
    expect(recreated.body.data.id).toBe(review.id);
  });

  it('hidden review deletable but not rewritable; isolation and roles', async () => {
    const { review, order, product } = await seedReview({ status: 'hidden' });
    const other = await seedReview({ ownerId: 'user-demo-customer-2' });
    await del(review.id, {}, 'seller').expect(403);
    await del(review.id, {}, 'admin').expect(403);
    await del(review.id, {}, 'driver').expect(403);
    await http().delete(`/customer/reviews/${review.id}`)
      .send({}).expect(401);
    await del(review.id, { hacker: true }).expect(400);
    await del(other.review.id, {}, 'customer').expect(404);
    await del(randomUUID()).expect(404);
    const res = await del(review.id).expect(200);
    expect(res.body.data.status).toBe('deleted');
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(row.hiddenReason).toBe('إخفاء اختبار');
    await http().post('/customer/reviews').set(as('customer'))
      .send({ orderId: order.id, productId: product.id, rating: 5 })
      .expect(409);
    await http().patch(`/customer/reviews/${review.id}`)
      .set(as('customer')).send({ rating: 5 }).expect(409);
    const otherRow = await prisma.productReview.findUniqueOrThrow({
      where: { id: other.review.id },
    });
    expect(otherRow.status).toBe('published');
    expect(await audits()).toBe(1);
  });

  it('concurrent deletes affect once with one audit', async () => {
    const { review } = await seedReview();
    const [a, b] = await Promise.all([del(review.id), del(review.id)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied].sort())
      .toEqual([false, true]);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back delete and audit', async () => {
    const { review } = await seedReview({ reply: true });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b136_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b136 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b136_fail_trigger
      BEFORE INSERT ON after_sales_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'review_deleted_by_customer')
      EXECUTE FUNCTION b136_fail()`);
    await del(review.id).expect(500);
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(row.status).toBe('published');
    expect(row.comment).toBe('تعليق سري للاختبار');
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b136_fail_trigger ON after_sales_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b136_fail()');
    await del(review.id).expect(200);
    expect(await audits()).toBe(1);
  });
});
