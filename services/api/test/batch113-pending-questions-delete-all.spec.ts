import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 113: حذف كل أسئلة العميل المعلقة قبل
 * الإجابة — عزل وأدوار وجسم صارم وبقاء المجابة
 * والمخفية وعدم تكرار وتدقيق بلا نص وتزامن
 * وسباق إجابة بائع وحقن فشل rollback —
 * PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Pending questions delete all (batch 113)', () => {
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
    await prisma.productQuestionAuditLog.deleteMany();
    await prisma.productQuestion.deleteMany();
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const userOf = (role: string) => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  async function seed(
    role: string,
    status = 'pending',
    product?: { id: string; sellerId: string },
  ) {
    const user = await userOf(role);
    const p = product ?? await prisma.product.findFirstOrThrow({
      where: { status: 'published', deletedAt: null },
      select: { id: true, sellerId: true },
    });
    const now = new Date();
    return prisma.productQuestion.create({
      data: {
        id: randomUUID(), productId: p.id, sellerId: p.sellerId,
        customerId: user.id,
        questionText: 'سؤال تجريبي موسوم قبل الشراء؟',
        status,
        answerText: status === 'answered' ? 'إجابة تجريبية موسومة' : null,
        answeredAt: status === 'answered' ? now : null,
        answeredByUserId: status === 'answered' ? user.id : null,
        hiddenFromStatus: status === 'hidden' ? 'pending' : null,
        hiddenReason: status === 'hidden' ? 'سبب تجريبي' : null,
        hiddenAt: status === 'hidden' ? now : null,
        hiddenByUserId: status === 'hidden' ? user.id : null,
        deletedAt: status === 'deleted' ? now : null,
        createdAt: now, updatedAt: now,
      },
    });
  }
  const deleteAll = (body: object = {}, role = 'customer') =>
    http().delete('/customer/product-questions/pending')
      .set(as(role)).send(body);
  const bulkAudits = () => prisma.productQuestionAuditLog.findMany({
    where: { action: 'question_deleted' },
  });
  const statusOf = async (id: string) =>
    (await prisma.productQuestion.findUniqueOrThrow({ where: { id } }))
      .status;

  it('deletes only own pending, answered/hidden kept, repeat no-op', async () => {
    const p1 = await seed('customer');
    const p2 = await seed('customer');
    const p3 = await seed('customer');
    const answered = await seed('customer', 'answered');
    const hidden = await seed('customer', 'hidden');
    const deleted = await seed('customer', 'deleted');
    const other = await seed('customer2');

    const res = await deleteAll().expect(200);
    expect(res.body.data).toMatchObject({
      deletedCount: 3, pendingCount: 0, alreadyApplied: false,
    });
    for (const q of [p1, p2, p3]) {
      expect(await statusOf(q.id)).toBe('deleted');
      const row = await prisma.productQuestion.findUniqueOrThrow({
        where: { id: q.id },
      });
      expect(row.deletedAt).not.toBeNull();
      expect(row.version).toBe(1);
    }
    expect(await statusOf(answered.id)).toBe('answered');
    expect(await statusOf(hidden.id)).toBe('hidden');
    expect(await statusOf(deleted.id)).toBe('deleted');
    expect(await statusOf(other.id)).toBe('pending');

    const audits = await bulkAudits();
    expect(audits).toHaveLength(3);
    for (const audit of audits) {
      expect(audit.metadata).toMatchObject({
        bulk: true, deletedCount: 3,
      });
      expect(JSON.stringify(audit.metadata))
        .not.toContain('سؤال تجريبي');
    }
    const mine = await http().get('/customer/product-questions')
      .set(as('customer')).expect(200);
    expect(mine.body.data.pendingCount).toBe(0);
    expect(mine.body.data.total).toBe(2);

    const again = await deleteAll().expect(200);
    expect(again.body.data).toMatchObject({
      deletedCount: 0, alreadyApplied: true,
    });
    expect(await bulkAudits()).toHaveLength(3);
  });

  it('isolation, roles and strict body', async () => {
    const mine = await seed('customer');
    const other = await seed('customer2');
    for (const role of ['seller', 'admin', 'driver']) {
      await deleteAll({}, role).expect(403);
    }
    await http().delete('/customer/product-questions/pending')
      .send({}).expect(401);
    await deleteAll({ hacker: true }).expect(400);
    await deleteAll({ status: 'answered' }).expect(400);
    expect(await statusOf(mine.id)).toBe('pending');
    expect(await statusOf(other.id)).toBe('pending');
    // العميل الثاني يحذف معلقته وحده.
    const res = await deleteAll({}, 'customer2').expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await statusOf(mine.id)).toBe('pending');
    expect(await statusOf(other.id)).toBe('deleted');
  });

  it('concurrent delete-all and seller answer race stay consistent', async () => {
    await seed('customer');
    await seed('customer');
    const [a, b] = await Promise.all([deleteAll(), deleteAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.deletedCount, b.body.data.deletedCount].sort(),
    ).toEqual([0, 2]);
    expect(await bulkAudits()).toHaveLength(2);

    // سباق إجابة بائع المنتج مع حذف الكل: فائز واحد فقط.
    const sellerUser = await userOf('seller');
    const product = await prisma.product.findFirstOrThrow({
      where: {
        sellerId: sellerUser.sellerId!, status: 'published',
        deletedAt: null, archivedAt: null,
      },
      select: { id: true, sellerId: true },
    });
    const q = await seed('customer', 'pending', product);
    const [del, ans] = await Promise.all([
      deleteAll(),
      http().post(`/seller/product-questions/${q.id}/answer`)
        .set(as('seller'))
        .send({ answerText: 'إجابة تجريبية موسومة للسباق' }),
    ]);
    const finalStatus = await statusOf(q.id);
    if (finalStatus === 'deleted') {
      expect(del.body.data.deletedCount).toBe(1);
      expect(ans.status).toBe(404);
    } else {
      expect(finalStatus).toBe('answered');
      expect(del.body.data.deletedCount).toBe(0);
      expect(ans.status).toBe(201);
    }
  });

  it('mid-transaction failure rolls back delete and audit', async () => {
    const q = await seed('customer');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b113_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b113 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b113_fail_trigger
      BEFORE INSERT ON product_question_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'question_deleted'
        AND NEW.metadata->>'bulk' = 'true')
      EXECUTE FUNCTION b113_fail()`);
    await deleteAll().expect(500);
    expect(await statusOf(q.id)).toBe('pending');
    expect(await bulkAudits()).toHaveLength(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b113_fail_trigger ON product_question_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b113_fail()');
    const res = await deleteAll().expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await bulkAudits()).toHaveLength(1);
  });
});
