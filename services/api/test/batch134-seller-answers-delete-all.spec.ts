import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 134: حذف كل إجابات البائع على أسئلة
 * المنتجات — عزل بائع آخر وأدوار وجسم صارم
 * وسبب إلزامي وتخطي المخفي وتدقيق بلا نص
 * محذوف وإشعار عميل وعدم تكرار وتزامن وحقن
 * فشل rollback — PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003', admin: '770000004',
  driver: '770000005', seller2: '770000006',
};
describe('Seller delete all answers (batch 134)', () => {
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

  async function seedQuestion(opts: {
    sellerId?: string; status?: string; customerId?: string;
  } = {}) {
    const sellerId = opts.sellerId ?? 'seller-alnoor-demo';
    const product = await prisma.product.findFirstOrThrow({
      where: { sellerId },
    });
    const status = opts.status ?? 'answered';
    const answered = status === 'answered' || status === 'hidden';
    return prisma.productQuestion.create({
      data: {
        id: randomUUID(), productId: product.id, sellerId,
        customerId: opts.customerId ?? 'user-demo-customer',
        questionText: 'سؤال اختبار عن المنتج؟',
        status,
        answerText: answered ? 'إجابة بائع تجريبية موسومة' : null,
        answeredByUserId: answered ? 'user-demo-seller' : null,
        answeredAt: answered ? new Date() : null,
        ...(status === 'hidden' ? {
          hiddenByUserId: 'user-demo-admin',
          hiddenReason: 'إخفاء اختبار', hiddenAt: new Date(),
          hiddenFromStatus: 'answered',
        } : {}),
        ...(status === 'deleted' ? { deletedAt: new Date() } : {}),
      },
    });
  }
  const delAll = (body: object = { reason: 'تنظيف إجابات قديمة' },
    role = 'seller') =>
    http().delete('/seller/product-questions/answers')
      .set(as(role)).send(body);
  const audits = () => prisma.productQuestionAuditLog.count({
    where: { action: 'answers_deleted_all' },
  });

  it('deletes answered only back to pending, hidden and other stay', async () => {
    const a = await seedQuestion();
    const b = await seedQuestion({ customerId: 'user-demo-customer-2' });
    const hidden = await seedQuestion({ status: 'hidden' });
    const pending = await seedQuestion({ status: 'pending' });
    const other = await seedQuestion({ sellerId: 'seller-aden-demo' });
    const res = await delAll().expect(200);
    expect(res.body.data).toMatchObject({
      totalCount: 3, deletedCount: 2, skippedHiddenCount: 1,
      alreadyApplied: false,
    });
    for (const id of [a.id, b.id]) {
      const row = await prisma.productQuestion.findUniqueOrThrow({
        where: { id },
      });
      expect(row.status).toBe('pending');
      expect(row.answerText).toBeNull();
      expect(row.answerDeletedCount).toBe(1);
      expect(row.questionText).toContain('سؤال اختبار');
    }
    const hiddenRow = await prisma.productQuestion.findUniqueOrThrow({
      where: { id: hidden.id },
    });
    expect(hiddenRow.status).toBe('hidden');
    expect(hiddenRow.answerText).toContain('تجريبية');
    expect((await prisma.productQuestion.findUniqueOrThrow({
      where: { id: other.id },
    })).answerText).toContain('تجريبية');
    expect((await prisma.productQuestion.findUniqueOrThrow({
      where: { id: pending.id },
    })).answerDeletedCount).toBe(0);
    expect(await audits()).toBe(2);
    const auditRows = await prisma.productQuestionAuditLog.findMany({
      where: { action: 'answers_deleted_all' },
    });
    expect(JSON.stringify(auditRows)).not.toContain('إجابة بائع تجريبية');
    expect(auditRows[0].reason).toContain('تنظيف');
    const notices = await prisma.outboxEvent.findMany({
      where: { eventType: 'product_question_answer_deleted' },
    });
    expect(notices).toHaveLength(2);
    expect(JSON.stringify(notices)).not.toContain('إجابة بائع تجريبية');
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
    await seedQuestion();
    await delAll({ reason: 'تنظيف إجابات' }, 'customer').expect(403);
    await delAll({ reason: 'تنظيف إجابات' }, 'admin').expect(403);
    await delAll({ reason: 'تنظيف إجابات' }, 'driver').expect(403);
    await http().delete('/seller/product-questions/answers')
      .send({ reason: 'تنظيف إجابات' }).expect(401);
    await delAll({}).expect(400);
    await delAll({ reason: 'ab' }).expect(400);
    await delAll({ reason: 'تنظيف إجابات', hacker: true }).expect(400);
    expect(await audits()).toBe(0);
    const otherSeller = await delAll(
      { reason: 'تنظيف إجاباتي أنا' }, 'seller2').expect(200);
    expect(otherSeller.body.data.deletedCount).toBe(0);
    expect(await audits()).toBe(0);
  });

  it('concurrent bulk deletes affect once with one audit set', async () => {
    await seedQuestion();
    await seedQuestion({ customerId: 'user-demo-customer-2' });
    const [a, b] = await Promise.all([delAll(), delAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deletedCount, b.body.data.deletedCount].sort())
      .toEqual([0, 2]);
    expect(await audits()).toBe(2);
    expect(await prisma.productQuestion.count({
      where: { sellerId: 'seller-alnoor-demo', status: 'pending' },
    })).toBe(2);
  });

  it('mid-transaction failure rolls back deletes and audits', async () => {
    const question = await seedQuestion();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b134_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b134 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b134_fail_trigger
      BEFORE INSERT ON product_question_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'answers_deleted_all')
      EXECUTE FUNCTION b134_fail()`);
    await delAll().expect(500);
    const row = await prisma.productQuestion.findUniqueOrThrow({
      where: { id: question.id },
    });
    expect(row.status).toBe('answered');
    expect(row.answerText).toContain('تجريبية');
    expect(row.answerDeletedCount).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b134_fail_trigger ON product_question_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b134_fail()');
    const res = await delAll().expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
