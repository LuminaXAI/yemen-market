import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 86: رد بائع واحد على مراجعة موثقة منشورة
 * لمنتجه وتعديله — عزل وأدوار ونص منقى بلا تواصل،
 * عدم تكرار وإصدار تفاؤلي وتدقيق وإشعار عميل داخلي،
 * إخفاء يخفي الرد، سباق رد/إخفاء وحقن فشل rollback —
 * على PostgreSQL حقيقي معزول.
 */
const RICE = {
  productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1,
};
describe('Seller review reply (batch 86)', () => {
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
    where: {
      entityId: id,
      action: { in: ['review_seller_replied', 'review_seller_reply_edited'] },
    },
  });
  const notices = (id: string) => prisma.outboxEvent.findMany({
    where: { aggregateId: id, eventType: 'product_review_seller_replied' },
  });
  const publicReviews = async () => (await http()
    .get(`/catalog/products/${RICE.productId}/reviews`).expect(200))
    .body.data;

  it('seller replies once, edits, resend idempotent, public and notified', async () => {
    const review = await makeReview();
    const sellerView = (await http().get('/seller/reviews')
      .set(as('seller')).expect(200)).body.data;
    const version = sellerView[0].version as number;
    const res = await reply('seller', review.id, {
      replyText: 'شكراً لملاحظتك، سنحسّن وقت التوصيل',
      expectedVersion: version,
    }).expect(200);
    expect(res.body.data.alreadyApplied).toBe(false);
    expect(res.body.data.sellerReply.text)
      .toBe('شكراً لملاحظتك، سنحسّن وقت التوصيل');
    expect(res.body.data.sellerReply.editedCount).toBe(0);
    expect(await audits(review.id)).toBe(1);
    const sent = await notices(review.id);
    expect(sent).toHaveLength(1);
    expect(sent[0].recipientUserId).toBe('user-demo-customer');
    expect(JSON.stringify(sent)).not.toContain('770000001');
    const pub = await publicReviews();
    expect(pub.reviews[0].sellerReply.text)
      .toBe('شكراً لملاحظتك، سنحسّن وقت التوصيل');
    expect(JSON.stringify(pub)).not.toContain('770000001');

    // إعادة إرسال النص نفسه بالإصدار القديم: لا أثر ثانٍ.
    const again = await reply('seller', review.id, {
      replyText: 'شكراً لملاحظتك، سنحسّن وقت التوصيل',
      expectedVersion: version,
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await audits(review.id)).toBe(1);
    expect(await notices(review.id)).toHaveLength(1);

    // تعديل الرد بإصدار حالي: عدّاد تعديل وإشعار ثانٍ مميز.
    const edited = await reply('seller', review.id, {
      replyText: 'شكراً لك، عالجنا تأخير التوصيل في منطقتك',
      expectedVersion: res.body.data.version,
    }).expect(200);
    expect(edited.body.data.sellerReply.editedCount).toBe(1);
    expect(await audits(review.id)).toBe(2);
    expect(await notices(review.id)).toHaveLength(2);
    expect((await publicReviews()).reviews[0].sellerReply.text)
      .toBe('شكراً لك، عالجنا تأخير التوصيل في منطقتك');
  });

  it('isolation, roles, strict body, contact and version bounds', async () => {
    const review = await makeReview();
    const v = (await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    })).version;
    await reply('seller2', review.id, {
      replyText: 'رد بائع آخر على مراجعة ليست له', expectedVersion: v,
    }).expect(404);
    await reply('customer', review.id, {
      replyText: 'رد عميل مرفوض بالأدوار', expectedVersion: v,
    }).expect(403);
    await reply('admin', review.id, {
      replyText: 'رد إدارة مرفوض بالأدوار', expectedVersion: v,
    }).expect(403);
    await reply('driver', review.id, {
      replyText: 'رد سائق مرفوض بالأدوار', expectedVersion: v,
    }).expect(403);
    await http().put(`/seller/reviews/${review.id}/reply`)
      .send({ replyText: 'رد بلا دخول مرفوض', expectedVersion: v })
      .expect(401);
    await reply('seller', review.id, {
      replyText: 'رد صحيح النص لكن حقل غريب', expectedVersion: v,
      hacker: true,
    }).expect(400);
    await reply('seller', review.id, {
      replyText: 'تواصل معنا على 770000003 مباشرة', expectedVersion: v,
    }).expect(400);
    await reply('seller', review.id, {
      replyText: '<b>رد</b> بوسوم ممنوعة هنا', expectedVersion: v,
    }).expect(400);
    await reply('seller', review.id, {
      replyText: 'قص', expectedVersion: v,
    }).expect(400);
    await reply('seller', review.id, {
      replyText: 'رد بإصدار خاطئ لا يمر أبداً', expectedVersion: v + 9,
    }).expect(409);
    await reply('seller', review.id, {
      replyText: 'رد بلا إصدار لا يمر أبداً',
    }).expect(409);
    expect(await audits(review.id)).toBe(0);
    expect(await notices(review.id)).toHaveLength(0);
  });

  it('hidden review blocks reply and hides reply; restore reopens', async () => {
    const review = await makeReview();
    const v = (await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    })).version;
    await reply('seller', review.id, {
      replyText: 'ردنا الأول على هذه المراجعة', expectedVersion: v,
    }).expect(200);
    await http().post(`/admin/reviews/${review.id}/hide`)
      .set(as('admin')).send({ reason: 'محتوى يحتاج مراجعة إدارة' })
      .expect(200);
    // العامة لا ترى المراجعة ولا الرد، والعميل لا يرى الرد.
    expect((await publicReviews()).reviews).toHaveLength(0);
    const mine = (await http().get('/customer/reviews')
      .set(as('customer')).expect(200)).body.data;
    expect(mine[0].sellerReply).toBeNull();
    // البائع والإدارة يريان الرد تاريخاً.
    const sellerView = (await http().get('/seller/reviews')
      .set(as('seller')).expect(200)).body.data;
    expect(sellerView[0].sellerReply.text)
      .toBe('ردنا الأول على هذه المراجعة');
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    await reply('seller', review.id, {
      replyText: 'تعديل أثناء الإخفاء ممنوع', expectedVersion: row.version,
    }).expect(409);
    await http().post(`/admin/reviews/${review.id}/restore`)
      .set(as('admin')).send({ reason: 'تبين سلامة المحتوى' })
      .expect(200);
    expect((await publicReviews()).reviews[0].sellerReply.text)
      .toBe('ردنا الأول على هذه المراجعة');
    const row2 = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    await reply('seller', review.id, {
      replyText: 'ردنا بعد استعادة المراجعة', expectedVersion: row2.version,
    }).expect(200);
  });

  it('concurrent replies one winner; reply vs hide one outcome', async () => {
    const review = await makeReview();
    const v = (await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    })).version;
    const [a, b] = await Promise.all([
      reply('seller', review.id, {
        replyText: 'الرد الأول في السباق هنا', expectedVersion: v,
      }),
      reply('seller', review.id, {
        replyText: 'الرد الثاني في السباق هنا', expectedVersion: v,
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await audits(review.id)).toBe(1);
    expect(await notices(review.id)).toHaveLength(1);

    // سباق تعديل رد/إخفاء إدارة: نتيجة واحدة متسقة.
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    const [adj, hide] = await Promise.all([
      reply('seller', review.id, {
        replyText: 'رد معدّل أثناء سباق الإخفاء',
        expectedVersion: row.version,
      }),
      http().post(`/admin/reviews/${review.id}/hide`)
        .set(as('admin')).send({ reason: 'إخفاء متزامن للاختبار' }),
    ]);
    const final = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(hide.status).toBe(200);
    expect(final.status).toBe('hidden');
    if (adj.status === 200) {
      expect(final.sellerReplyText).toBe('رد معدّل أثناء سباق الإخفاء');
    } else {
      expect(adj.status).toBe(409);
      expect(final.sellerReplyText).not.toBe('رد معدّل أثناء سباق الإخفاء');
    }
    // مهما حسم السباق: الرد غير ظاهر للعامة بعد الإخفاء.
    expect((await publicReviews()).reviews).toHaveLength(0);
  });

  it('mid-transaction failure rolls back reply, audit and notice', async () => {
    const review = await makeReview();
    const v = (await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    })).version;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b86_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b86 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b86_fail_trigger
      BEFORE INSERT ON after_sales_audit_log
      FOR EACH ROW WHEN (NEW.action = 'review_seller_replied')
      EXECUTE FUNCTION b86_fail()`);
    await reply('seller', review.id, {
      replyText: 'رد سيفشل منتصف المعاملة', expectedVersion: v,
    }).expect(500);
    const row = await prisma.productReview.findUniqueOrThrow({
      where: { id: review.id },
    });
    expect(row.sellerReplyText).toBeNull();
    expect(row.version).toBe(v);
    expect(await audits(review.id)).toBe(0);
    expect(await notices(review.id)).toHaveLength(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b86_fail_trigger ON after_sales_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b86_fail()');
    const ok = await reply('seller', review.id, {
      replyText: 'رد سيفشل منتصف المعاملة', expectedVersion: v,
    }).expect(200);
    expect(ok.body.data.sellerReply.text)
      .toBe('رد سيفشل منتصف المعاملة');
    expect(await audits(review.id)).toBe(1);
  });
});
