import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 88: حذف بائع المنتج لرده على مراجعة موثقة —
 * عزل وأدوار وعدم تكرار وإصدار تفاؤلي وتدقيق بالنص
 * المحذوف وإشعار عميل بلا نص، إخفاء يمنع الحذف،
 * سباق حذف/تعديل وحقن فشل rollback —
 * على PostgreSQL حقيقي معزول.
 */
const RICE = {
  productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1,
};
describe('Seller review reply delete (batch 88)', () => {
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
    tokens.customer = await login('770000001');
    tokens.seller = await login('770000003');
    tokens.admin = await login('770000004');
    tokens.driver = await login('770000005');
    tokens.seller2 = await login('770000006');
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  async function deliveredOrder() {
    const order = (await http().post('/orders').set(as('customer')).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [RICE], paymentMethod: 'cod',
    }).expect(201)).body.data;
    await http().patch(`/orders/${order.id}/status`).set(as('seller'))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(as('seller'))
      .send({ status: 'preparing' }).expect(200);
    const shipment = (await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(as('admin'))
      .send({ driverUserId: 'user-demo-driver' }).expect(201)).body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(as('driver')).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(as('driver')).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(as('driver'))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(as('customer')).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(as('driver'))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    return order;
  }
  async function makeReview() {
    const order = await deliveredOrder();
    return (await http().post('/customer/reviews').set(as('customer'))
      .send({
        orderId: order.id, productId: RICE.productId, rating: 4,
        comment: 'جودة جيدة والتوصيل تأخر قليلاً',
      }).expect(201)).body.data;
  }
  const reply = (role: string, id: string, body: object) =>
    http().put(`/seller/reviews/${id}/reply`).set(as(role)).send(body);
  const audits = (id: string) => prisma.afterSalesAuditLog.count({
    where: { entityId: id, action: 'review_seller_reply_deleted' },
  });
  const notices = (id: string) => prisma.outboxEvent.findMany({
    where: {
      aggregateId: id,
      eventType: 'product_review_seller_reply_deleted',
    },
  });
  const del = (role: string, id: string, body: object) =>
    http().delete(`/seller/reviews/${id}/reply`).set(as(role)).send(body);
  async function makeReply() {
    const review = await makeReview();
    const v = (await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    })).version;
    const res = await reply('seller', review.id, {
      replyText: 'شكراً لملاحظتك، سنحسّن وقت التوصيل',
      expectedVersion: v,
    }).expect(200);
    return { review, version: res.body.data.version as number };
  }
  const publicReviews = async () => (await http()
    .get(`/catalog/products/${RICE.productId}/reviews`).expect(200))
    .body.data;


  it('seller deletes reply, resend idempotent, public gone, re-reply', async () => {
    const { review, version } = await makeReply();
    expect((await publicReviews()).reviews[0].sellerReply.text)
      .toContain('سنحسّن');
    const res = await del('seller', review.id,
      { expectedVersion: version }).expect(200);
    expect(res.body.data.alreadyApplied).toBe(false);
    expect(res.body.data.sellerReply).toBeNull();
    expect(res.body.data.sellerReplyDeletedCount).toBe(1);
    expect(res.body.data.sellerReplyLastDeletedAt).toBeTruthy();
    expect((await publicReviews()).reviews[0].sellerReply).toBeNull();
    const mine = (await http().get('/customer/reviews')
      .set(as('customer')).expect(200)).body.data;
    expect(mine[0].sellerReply).toBeNull();
    expect(mine[0].sellerReplyDeletedCount).toBeUndefined();
    expect(await audits(review.id)).toBe(1);
    const sent = await notices(review.id);
    expect(sent).toHaveLength(1);
    expect(sent[0].recipientUserId).toBe('user-demo-customer');
    expect(JSON.stringify(sent)).not.toContain('770000001');
    expect(JSON.stringify(sent)).not.toContain('سنحسّن');
    const audit = await prisma.afterSalesAuditLog.findFirstOrThrow({
      where: { entityId: review.id, action: 'review_seller_reply_deleted' },
    });
    expect(JSON.stringify(audit.metadata)).toContain('سنحسّن');

    // إعادة حذف بلا رد: عدم تكرار بلا تدقيق/إشعار ثانٍ.
    const again = await del('seller', review.id,
      { expectedVersion: version }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await audits(review.id)).toBe(1);
    expect(await notices(review.id)).toHaveLength(1);

    // رد جديد بعد الحذف بعدّاد تعديل صفر وعدّاد حذف محفوظ.
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    const re = await reply('seller', review.id, {
      replyText: 'رد جديد بعد حذف الرد الأول',
      expectedVersion: row.version,
    }).expect(200);
    expect(re.body.data.sellerReply.editedCount).toBe(0);
    expect(re.body.data.sellerReplyDeletedCount).toBe(1);
  });

  it('isolation, roles, strict body and version bounds', async () => {
    const { review, version } = await makeReply();
    await del('seller2', review.id, { expectedVersion: version }).expect(404);
    await del('customer', review.id, { expectedVersion: version }).expect(403);
    await del('admin', review.id, { expectedVersion: version }).expect(403);
    await del('driver', review.id, { expectedVersion: version }).expect(403);
    await http().delete(`/seller/reviews/${review.id}/reply`)
      .send({ expectedVersion: version }).expect(401);
    await del('seller', review.id,
      { expectedVersion: version, hacker: true }).expect(400);
    await del('seller', review.id,
      { expectedVersion: version + 9 }).expect(409);
    await del('seller', review.id, {}).expect(409);
    await del('seller', review.id, { expectedVersion: -1 }).expect(409);
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(row.sellerReplyText).toContain('سنحسّن');
    expect(await audits(review.id)).toBe(0);
    expect(await notices(review.id)).toHaveLength(0);
  });

  it('hidden review blocks delete until restore', async () => {
    const { review } = await makeReply();
    await http().post(`/admin/reviews/${review.id}/hide`)
      .set(as('admin')).send({ reason: 'محتوى يحتاج مراجعة إدارة' })
      .expect(200);
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    await del('seller', review.id,
      { expectedVersion: row.version }).expect(409);
    await http().post(`/admin/reviews/${review.id}/restore`)
      .set(as('admin')).send({ reason: 'تبين سلامة المحتوى' })
      .expect(200);
    const row2 = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    await del('seller', review.id,
      { expectedVersion: row2.version }).expect(200);
    expect((await publicReviews()).reviews[0].sellerReply).toBeNull();
    expect(await audits(review.id)).toBe(1);
  });

  it('concurrent delete vs edit one winner; double delete one effect', async () => {
    const { review, version } = await makeReply();
    const [a, b] = await Promise.all([
      del('seller', review.id, { expectedVersion: version }),
      reply('seller', review.id, {
        replyText: 'تعديل متزامن مع حذف الرد', expectedVersion: version,
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const final = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    if (a.status === 200) {
      expect(final.sellerReplyText).toBeNull();
      expect(await audits(review.id)).toBe(1);
    } else {
      expect(final.sellerReplyText).toBe('تعديل متزامن مع حذف الرد');
      expect(await audits(review.id)).toBe(0);
      // حذفان متزامنان بعدها: أثر واحد والثاني عدم تكرار.
      const [d1, d2] = await Promise.all([
        del('seller', review.id, { expectedVersion: final.version }),
        del('seller', review.id, { expectedVersion: final.version }),
      ]);
      expect([d1.status, d2.status]).toEqual([200, 200]);
      expect([d1.body.data.alreadyApplied, d2.body.data.alreadyApplied]
        .sort()).toEqual([false, true]);
      expect(await audits(review.id)).toBe(1);
      expect(await notices(review.id)).toHaveLength(1);
    }
  });

  it('mid-transaction failure rolls back delete, audit and notice', async () => {
    const { review, version } = await makeReply();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b88_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b88 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b88_fail_trigger
      BEFORE INSERT ON after_sales_audit_log
      FOR EACH ROW WHEN (NEW.action = 'review_seller_reply_deleted')
      EXECUTE FUNCTION b88_fail()`);
    await del('seller', review.id, { expectedVersion: version }).expect(500);
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(row.sellerReplyText).toContain('سنحسّن');
    expect(row.version).toBe(version);
    expect(row.sellerReplyDeletedCount).toBe(0);
    expect(await audits(review.id)).toBe(0);
    expect(await notices(review.id)).toHaveLength(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b88_fail_trigger ON after_sales_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b88_fail()');
    await del('seller', review.id, { expectedVersion: version }).expect(200);
    expect(await audits(review.id)).toBe(1);
  });
});
