import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 133: حذف كل ردود البائع على المراجعات
 * المنشورة — عزل بائع آخر وأدوار وجسم صارم
 * وسبب إلزامي وتخطي المخفية وتدقيق بلا نص
 * محذوف وإشعار عميل وعدم تكرار وتزامن وحقن
 * فشل rollback — PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003', admin: '770000004',
  driver: '770000005', seller2: '770000006',
};
describe('Seller delete all review replies (batch 133)', () => {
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
    sellerId?: string; status?: string; reply?: string | null;
    customerId?: string;
  } = {}) {
    seq += 1;
    const sellerId = opts.sellerId ?? 'seller-alnoor-demo';
    const product = await prisma.product.findFirstOrThrow({
      where: { sellerId },
      include: { variants: { take: 1 } },
    });
    const customerId = opts.customerId ?? 'user-demo-customer';
    const order = await prisma.order.create({
      data: {
        id: randomUUID(), customerId,
        orderNumber: `YM-20261223-${String(9100 + seq)}`,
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
        sortOrder: 0,
      },
    });
    return prisma.productReview.create({
      data: {
        id: randomUUID(), customerId, productId: product.id,
        sellerId, orderId: order.id, orderItemId: item.id,
        rating: 4, comment: 'مراجعة اختبار',
        status: opts.status ?? 'published',
        sellerReplyText: opts.reply === undefined
          ? 'رد بائع تجريبي موسوم' : opts.reply,
        sellerReplyAt: opts.reply === null ? null : new Date(),
        ...(opts.status === 'hidden' ? {
          hiddenByUserId: 'user-demo-admin',
          hiddenReason: 'إخفاء اختبار', hiddenAt: new Date(),
        } : {}),
      },
    });
  }
  const delAll = (body: object = { reason: 'تنظيف ردود قديمة' },
    role = 'seller') =>
    http().delete('/seller/reviews/replies').set(as(role)).send(body);
  const audits = () => prisma.afterSalesAuditLog.count({
    where: { action: 'review_seller_replies_deleted_all' },
  });

  it('deletes published replies only, hidden and other seller stay', async () => {
    const a = await seedReview();
    const b = await seedReview({ customerId: 'user-demo-customer-2' });
    const hidden = await seedReview({ status: 'hidden' });
    const noReply = await seedReview({ reply: null });
    const other = await seedReview({ sellerId: 'seller-aden-demo' });
    const res = await delAll().expect(200);
    expect(res.body.data).toMatchObject({
      totalCount: 3, deletedCount: 2, skippedHiddenCount: 1,
      alreadyApplied: false,
    });
    for (const id of [a.id, b.id]) {
      const row = await prisma.productReview.findUniqueOrThrow({
        where: { id },
      });
      expect(row.sellerReplyText).toBeNull();
      expect(row.sellerReplyDeletedCount).toBe(1);
      expect(row.rating).toBe(4);
    }
    const hiddenRow = await prisma.productReview.findUniqueOrThrow({
      where: { id: hidden.id },
    });
    expect(hiddenRow.sellerReplyText).toContain('تجريبي');
    expect((await prisma.productReview.findUniqueOrThrow({
      where: { id: other.id },
    })).sellerReplyText).toContain('تجريبي');
    expect((await prisma.productReview.findUniqueOrThrow({
      where: { id: noReply.id },
    })).sellerReplyDeletedCount).toBe(0);
    expect(await audits()).toBe(2);
    const auditRows = await prisma.afterSalesAuditLog.findMany({
      where: { action: 'review_seller_replies_deleted_all' },
    });
    expect(JSON.stringify(auditRows)).not.toContain('رد بائع تجريبي');
    expect(auditRows[0].reason).toContain('تنظيف');
    const notices = await prisma.outboxEvent.findMany({
      where: { eventType: 'product_review_seller_reply_deleted' },
    });
    expect(notices).toHaveLength(2);
    expect(JSON.stringify(notices)).not.toContain('رد بائع تجريبي');
    const again = await delAll().expect(200);
    expect(again.body.data).toMatchObject({
      deletedCount: 0, skippedHiddenCount: 1, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
  });

  it('roles, strict body, reason bounds and empty no-op', async () => {
    const empty = await delAll().expect(200);
    expect(empty.body.data).toMatchObject({
      totalCount: 0, deletedCount: 0, alreadyApplied: true,
    });
    await seedReview();
    await delAll({ reason: 'تنظيف ردود' }, 'customer').expect(403);
    await delAll({ reason: 'تنظيف ردود' }, 'admin').expect(403);
    await delAll({ reason: 'تنظيف ردود' }, 'driver').expect(403);
    await http().delete('/seller/reviews/replies')
      .send({ reason: 'تنظيف ردود' }).expect(401);
    await delAll({}).expect(400);
    await delAll({ reason: 'ab' }).expect(400);
    await delAll({ reason: 'تنظيف ردود', hacker: true }).expect(400);
    expect(await audits()).toBe(0);
    const otherSeller = await delAll(
      { reason: 'تنظيف ردودي أنا' }, 'seller2').expect(200);
    expect(otherSeller.body.data.deletedCount).toBe(0);
    expect(await audits()).toBe(0);
  });

  it('concurrent bulk deletes affect once with one audit set', async () => {
    await seedReview();
    await seedReview({ customerId: 'user-demo-customer-2' });
    const [a, b] = await Promise.all([delAll(), delAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deletedCount, b.body.data.deletedCount].sort())
      .toEqual([0, 2]);
    expect(await audits()).toBe(2);
    expect(await prisma.productReview.count({
      where: { sellerId: 'seller-alnoor-demo', sellerReplyText: null },
    })).toBe(2);
  });

  it('mid-transaction failure rolls back deletes and audits', async () => {
    const review = await seedReview();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b133_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b133 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b133_fail_trigger
      BEFORE INSERT ON after_sales_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'review_seller_replies_deleted_all')
      EXECUTE FUNCTION b133_fail()`);
    await delAll().expect(500);
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(row.sellerReplyText).toContain('تجريبي');
    expect(row.sellerReplyDeletedCount).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b133_fail_trigger ON after_sales_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b133_fail()');
    const res = await delAll().expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
