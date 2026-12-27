import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 65: تصويت «مفيد» لمراجعات موثقة منشورة ضد PostgreSQL
 * حقيقي معزول — صوت واحد لكل عميل بقيد فريد، لا ذات، مخفية
 * 404، أدوار 403 وبلا جلسة 401 وجسم صارم، عدّاد مجمل بلا
 * هويات في أي عرض، ترتيب الأكثر إفادة، تزامن بلا تكرار،
 * وحقن فشل يرجع بالصوت والتدقيق معاً.
 */
const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 };

describe('Review helpful votes (batch 65)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    tokens.customer = await login('770000001');
    tokens.customer2 = await login('770000002');
    tokens.seller = await login('770000003');
    tokens.admin = await login('770000004');
    tokens.driver = await login('770000005');
    // عملاء إضافيون تجريبيون موسومون لأصوات متعددة/متزامنة.
    for (const [role, suffix] of [['voter1', '101'], ['voter2', '102'], ['voter3', '103']] as const) {
      await prisma.user.create({
        data: {
          id: `user-test-${role}`, phone: `+967770000${suffix}`,
          nameAr: `مصوّت اختبار ${suffix}`, role: 'customer', isDemo: true,
        },
      });
      tokens[role] = await login(`770000${suffix}`);
    }
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  async function deliveredOrder(role: string) {
    const order = (await http().post('/orders').set(as(role)).send({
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
      .set(as(role)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(as('driver'))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);
    return order;
  }

  async function reviewBy(role: string, rating = 5, comment = 'مراجعة مفيدة') {
    const order = await deliveredOrder(role);
    return (await http().post('/customer/reviews').set(as(role)).send({
      orderId: order.id, productId: RICE.productId, rating, comment,
    }).expect(201)).body.data;
  }
  const vote = (reviewId: string, role: string, body: any = {}) =>
    http().post(`/customer/reviews/${reviewId}/helpful`).set(as(role)).send(body);
  const unvote = (reviewId: string, role: string) =>
    http().delete(`/customer/reviews/${reviewId}/helpful`).set(as(role)).send({});
  const publicReviews = async (query = '') =>
    (await http().get(`/catalog/products/${RICE.productId}/reviews${query}`)
      .expect(200)).body.data;

  it('votes once, unvotes, recounts everywhere without voter identities', async () => {
    const review = await reviewBy('customer');
    expect(review.helpfulCount).toBe(0);

    const first = (await vote(review.id, 'customer2').expect(200)).body.data;
    expect(first).toMatchObject({
      reviewId: review.id, helpfulCount: 1,
      votedByMe: true, alreadyVoted: false,
    });
    const again = (await vote(review.id, 'customer2').expect(200)).body.data;
    expect(again).toMatchObject({ helpfulCount: 1, alreadyVoted: true });
    await vote(review.id, 'voter1').expect(200);

    const pub = await publicReviews();
    expect(pub.reviews[0].helpfulCount).toBe(2);
    const pubJson = JSON.stringify(pub);
    expect(pubJson).not.toContain('user-test-voter1');
    expect(pubJson).not.toContain('770000002');
    const mine = (await http()
      .get(`/customer/products/${RICE.productId}/review-helpful-votes`)
      .set(as('customer2')).expect(200)).body.data;
    expect(mine.reviewIds).toEqual([review.id]);
    const notMine = (await http()
      .get(`/customer/products/${RICE.productId}/review-helpful-votes`)
      .set(as('voter2')).expect(200)).body.data;
    expect(notMine.reviewIds).toEqual([]);
    // بائع المنتج يرى العدّاد فقط بلا مصوّتين.
    const sellerView = (await http().get('/seller/reviews')
      .set(as('seller')).expect(200)).body.data;
    expect(sellerView[0].helpfulCount).toBe(2);
    expect(JSON.stringify(sellerView)).not.toContain('user-test-voter1');

    const removed = (await unvote(review.id, 'customer2').expect(200)).body.data;
    expect(removed).toMatchObject({
      helpfulCount: 1, votedByMe: false, alreadyRemoved: false,
    });
    const removedAgain = (await unvote(review.id, 'customer2').expect(200)).body.data;
    expect(removedAgain).toMatchObject({ helpfulCount: 1, alreadyRemoved: true });
    expect((await publicReviews()).reviews[0].helpfulCount).toBe(1);
    // تدقيق تغيير فعلي فقط: صوتان وإلغاء واحد، لا تكرار عدم التكرار.
    const audit = await prisma.afterSalesAuditLog.findMany({
      where: { entityId: review.id, action: { startsWith: 'review_helpful' } },
      orderBy: { seq: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'review_helpful_voted', 'review_helpful_voted', 'review_helpful_unvoted',
    ]);
  });

  it('own review 409, roles 403, guest 401, hidden/missing 404, strict body and sort', async () => {
    const review = await reviewBy('customer');
    const own = await vote(review.id, 'customer').expect(409);
    expect(own.body.code).toBe('CANNOT_VOTE_OWN_REVIEW');
    await vote(review.id, 'seller').expect(403);
    await vote(review.id, 'admin').expect(403);
    await vote(review.id, 'driver').expect(403);
    await http().post(`/customer/reviews/${review.id}/helpful`).send({})
      .expect(401);
    await vote('review-missing', 'customer2').expect(404);
    await vote(review.id, 'customer2', { extra: 1 }).expect(400);
    await http().get(`/catalog/products/${RICE.productId}/reviews?sort=paid`)
      .expect(400);

    await vote(review.id, 'customer2').expect(200);
    await http().post(`/admin/reviews/${review.id}/hide`).set(as('admin'))
      .send({ reason: 'إخفاء اختبار' }).expect(200);
    // مخفية: لا تصويت ولا إلغاء ولا ظهور عام، والصوت القائم محفوظ.
    await vote(review.id, 'voter1').expect(404);
    await unvote(review.id, 'customer2').expect(404);
    expect((await publicReviews()).reviews).toHaveLength(0);
    expect(await prisma.reviewHelpfulVote.count({
      where: { reviewId: review.id },
    })).toBe(1);
    await http().post(`/admin/reviews/${review.id}/restore`).set(as('admin'))
      .send({ reason: 'استعادة اختبار' }).expect(200);
    expect((await publicReviews()).reviews[0].helpfulCount).toBe(1);
    await unvote(review.id, 'customer2').expect(200);
    expect((await publicReviews()).reviews[0].helpfulCount).toBe(0);
  });

  it('sort=helpful orders by votes then newest; recent stays default', async () => {
    const older = await reviewBy('customer', 5, 'أقدم وأفيد');
    const newer = await reviewBy('customer2', 4, 'أحدث');
    await vote(older.id, 'voter1').expect(200);
    await vote(older.id, 'voter2').expect(200);
    await vote(newer.id, 'voter1').expect(200);

    const recent = await publicReviews();
    expect(recent.sort).toBe('recent');
    expect(recent.reviews.map((r: any) => r.id)).toEqual([newer.id, older.id]);
    const helpful = await publicReviews('?sort=helpful');
    expect(helpful.sort).toBe('helpful');
    expect(helpful.reviews.map((r: any) => [r.id, r.helpfulCount]))
      .toEqual([[older.id, 2], [newer.id, 1]]);
    expect(helpful.ratingCount).toBe(2);
  });

  it('concurrent duplicate votes count once; distinct voters count exactly', async () => {
    const review = await reviewBy('customer');
    const dup = await Promise.all(
      Array.from({ length: 10 }, () => vote(review.id, 'customer2')),
    );
    expect(dup.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await prisma.reviewHelpfulVote.count({
      where: { reviewId: review.id },
    })).toBe(1);
    const distinct = await Promise.all([
      vote(review.id, 'voter1'), vote(review.id, 'voter2'),
      vote(review.id, 'voter3'),
    ]);
    expect(distinct.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await publicReviews()).reviews[0].helpfulCount).toBe(4);
    // تصويت/إلغاء متزامنان للعميل نفسه: حالة أخيرة واحدة متسقة.
    await Promise.all([vote(review.id, 'customer2'), unvote(review.id, 'customer2')]);
    const mine = (await http()
      .get(`/customer/products/${RICE.productId}/review-helpful-votes`)
      .set(as('customer2')).expect(200)).body.data;
    const count = await prisma.reviewHelpfulVote.count({
      where: { reviewId: review.id },
    });
    expect(count).toBe(mine.reviewIds.includes(review.id) ? 4 : 3);
  });

  it('mid-transaction failure rolls back vote and audit; retry succeeds once', async () => {
    const review = await reviewBy('customer');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b65_fail_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'review_helpful_voted' THEN
          RAISE EXCEPTION 'b65 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b65_fail_audit_trg BEFORE INSERT
      ON after_sales_audit_log
      FOR EACH ROW EXECUTE FUNCTION b65_fail_audit()`);
    try {
      const failed = await vote(review.id, 'customer2');
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.reviewHelpfulVote.count({
        where: { reviewId: review.id },
      })).toBe(0);
      expect((await publicReviews()).reviews[0].helpfulCount).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b65_fail_audit_trg ON after_sales_audit_log',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b65_fail_audit()');
    }
    const ok = (await vote(review.id, 'customer2').expect(200)).body.data;
    expect(ok).toMatchObject({ helpfulCount: 1, alreadyVoted: false });
    const replay = (await vote(review.id, 'customer2').expect(200)).body.data;
    expect(replay).toMatchObject({ helpfulCount: 1, alreadyVoted: true });
  });
});
