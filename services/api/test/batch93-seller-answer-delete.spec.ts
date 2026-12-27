import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 93: حذف بائع المنتج لإجابته على سؤال منتج —
 * عزل وأدوار وجسم صارم وعدم تكرار بلا إجابة وتدقيق
 * بالنص المحذوف وإشعار عميل بلا نص واختفاء من كل
 * عرض ومخفي/محذوف 409 وإجابة جديدة وتزامن وحقن
 * فشل rollback — على PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003', seller2: '770000006',
  admin: '770000004', driver: '770000005',
};
describe('Seller answer delete (batch 93)', () => {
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

  let seq = 0;
  async function createProduct(role = 'seller') {
    seq++;
    const sku = `B93-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج إجابة ${seq}`,
        nameEn: `Answer Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer: 10000, status: 'published', lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock: 10, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  async function askAnswered(productId: string, answer = 'إجابة تجريبية واضحة للعميل') {
    const q = (await http().post('/customer/product-questions')
      .set(as('customer'))
      .send({ productId, questionText: `هل هذا المنتج مناسب للاستخدام اليومي؟ ${randomUUID().slice(0, 6)}` })
      .expect(201)).body.data;
    const answered = (await http()
      .post(`/seller/product-questions/${q.id}/answer`)
      .set(as('seller')).send({ answerText: answer }).expect(201)).body.data;
    return { q, answered };
  }
  const del = (id: string, body?: object, role = 'seller') => {
    const req = http().delete(`/seller/product-questions/${id}/answer`)
      .set(as(role));
    return body === undefined ? req : req.send(body);
  };
  const audits = () => prisma.productQuestionAuditLog.count({
    where: { action: 'answer_deleted' },
  });

  it('deletes answer everywhere, audit keeps text, customer notified without text, re-answer works', async () => {
    const product = await createProduct();
    const { q, answered } = await askAnswered(product.id);
    const pub0 = await http()
      .get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub0.body.data.questions).toHaveLength(1);

    const res = await del(q.id, { expectedVersion: answered.version })
      .expect(200);
    expect(res.body.data).toMatchObject({
      status: 'pending', answerText: null, answeredAt: null,
      answerEditedCount: 0, answerDeletedCount: 1,
      alreadyApplied: false,
    });
    expect(res.body.data.answerLastDeletedAt).toBeTruthy();

    const pub = await http()
      .get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub.body.data.questions).toHaveLength(0);
    expect(JSON.stringify(pub.body)).not.toContain('إجابة تجريبية');
    const mine = await http().get('/customer/product-questions')
      .set(as('customer')).expect(200);
    expect(mine.body.data.items[0].answerText).toBeNull();
    expect(mine.body.data.items[0].answerDeletedCount).toBeUndefined();
    const sellerList = await http().get('/seller/product-questions')
      .set(as('seller')).expect(200);
    expect(sellerList.body.data.items[0].answerText).toBeNull();
    expect(sellerList.body.data.items[0].answerDeletedCount).toBe(1);
    const adminList = await http().get('/admin/product-questions')
      .set(as('admin')).expect(200);
    expect(adminList.body.data.items[0].answerText).toBeNull();
    expect(adminList.body.data.items[0].answerDeletedCount).toBe(1);

    expect(await audits()).toBe(1);
    const audit = await prisma.productQuestionAuditLog.findFirstOrThrow({
      where: { action: 'answer_deleted' },
    });
    expect(audit.metadata).toMatchObject({
      deletedAnswerText: 'إجابة تجريبية واضحة للعميل',
      answerDeletedCount: 1,
    });
    const notices = await prisma.outboxEvent.findMany({
      where: {
        aggregateId: q.id,
        eventType: 'product_question_answer_deleted',
      },
    });
    expect(notices).toHaveLength(1);
    expect(JSON.stringify(notices)).not.toContain('إجابة تجريبية');
    expect(JSON.stringify(notices)).not.toContain('770000001');

    const again = await del(q.id).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await audits()).toBe(1);

    const reAnswered = (await http()
      .post(`/seller/product-questions/${q.id}/answer`)
      .set(as('seller'))
      .send({ answerText: 'إجابة جديدة بعد الحذف تماماً' })
      .expect(201)).body.data;
    expect(reAnswered.status).toBe('answered');
    expect(reAnswered.answerEditedCount).toBe(0);
    expect(reAnswered.answerDeletedCount).toBe(1);
  });

  it('isolation, roles, strict body and version', async () => {
    const product = await createProduct();
    const { q, answered } = await askAnswered(product.id);
    await del(q.id, { expectedVersion: answered.version }, 'seller2')
      .expect(404);
    for (const role of ['customer', 'admin', 'driver']) {
      await del(q.id, { expectedVersion: answered.version }, role)
        .expect(403);
    }
    await http().delete(`/seller/product-questions/${q.id}/answer`)
      .send({ expectedVersion: answered.version }).expect(401);
    await del(q.id, {
      expectedVersion: answered.version, hacker: true,
    }).expect(400);
    await del(q.id, { expectedVersion: answered.version + 5 }).expect(409);
    await del(q.id).expect(409); // إصدار مطلوب لتغيير فعلي
    await del('no-such-question', { expectedVersion: 0 }).expect(404);
    const row = await prisma.productQuestion.findUniqueOrThrow({
      where: { id: q.id },
    });
    expect(row.answerText).toBeTruthy();
    expect(await audits()).toBe(0);
  });

  it('hidden or deleted question rejects delete with 409; restore allows', async () => {
    const product = await createProduct();
    const { q, answered } = await askAnswered(product.id);
    const hidden = (await http()
      .post(`/admin/product-questions/${q.id}/hide`)
      .set(as('admin'))
      .send({ reason: 'مراجعة إدارية تجريبية', expectedVersion: answered.version })
      .expect(200)).body.data;
    await del(q.id, { expectedVersion: hidden.version }).expect(409);
    const restored = (await http()
      .post(`/admin/product-questions/${q.id}/restore`)
      .set(as('admin'))
      .send({ reason: 'انتهت المراجعة التجريبية', expectedVersion: hidden.version })
      .expect(200)).body.data;
    await del(q.id, { expectedVersion: restored.version }).expect(200);

    // سؤال محذوف من عميله قبل الإجابة: حذف إجابة 409.
    const q2 = (await http().post('/customer/product-questions')
      .set(as('customer'))
      .send({ productId: product.id, questionText: 'سؤال آخر سيحذفه صاحبه؟' })
      .expect(201)).body.data;
    await http().delete(`/customer/product-questions/${q2.id}`)
      .set(as('customer')).send({ expectedVersion: q2.version })
      .expect(200);
    await del(q2.id).expect(409);
  });

  it('concurrent deletes apply once; delete vs edit has one winner', async () => {
    const product = await createProduct();
    const { q, answered } = await askAnswered(product.id);
    const [a, b] = await Promise.all([
      del(q.id, { expectedVersion: answered.version }),
      del(q.id, { expectedVersion: answered.version }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(await audits()).toBe(1);

    const second = await askAnswered(product.id, 'إجابة ثانية للسباق التجريبي');
    const [edit, remove] = await Promise.all([
      http().patch(`/seller/product-questions/${second.q.id}/answer`)
        .set(as('seller'))
        .send({
          answerText: 'إجابة معدّلة في السباق',
          expectedVersion: second.answered.version,
        }),
      del(second.q.id, { expectedVersion: second.answered.version }),
    ]);
    expect([edit.status, remove.status].sort()).toEqual([200, 409]);
  });

  it('mid-transaction failure rolls back delete, audit and notice', async () => {
    const product = await createProduct();
    const { q, answered } = await askAnswered(product.id);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b93_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b93 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b93_fail_trigger
      BEFORE INSERT ON product_question_audit_log
      FOR EACH ROW WHEN (NEW.action = 'answer_deleted')
      EXECUTE FUNCTION b93_fail()`);
    await del(q.id, { expectedVersion: answered.version }).expect(500);
    const row = await prisma.productQuestion.findUniqueOrThrow({
      where: { id: q.id },
    });
    expect(row.status).toBe('answered');
    expect(row.answerText).toBeTruthy();
    expect(row.answerDeletedCount).toBe(0);
    expect(await audits()).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: {
        aggregateId: q.id,
        eventType: 'product_question_answer_deleted',
      },
    })).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b93_fail_trigger ON product_question_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b93_fail()');
    await del(q.id, { expectedVersion: answered.version }).expect(200);
    expect(await audits()).toBe(1);
  });
});
