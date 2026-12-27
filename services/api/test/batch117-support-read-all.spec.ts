import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 117: تعليم كل محادثات الدعم مقروءة —
 * نطاق عميل/بائع مدعو/إدارة وغير مقروء ظاهر
 * وحده وتدقيق بعدّادات وعزل وأدوار وجسم صارم
 * وعدم تكرار وتزامن وحقن فشل rollback —
 * PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004',
  driver: '770000005', seller2: '770000006',
};
describe('Support conversations read all (batch 117)', () => {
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
  async function createConversation(role = 'customer') {
    seq++;
    const res = await http().post('/customer/support/conversations')
      .set(as(role))
      .send({
        subject: `استفسار قراءة الكل ${seq}`,
        message: `رسالة أولى سرية ${seq} عن طلبي`,
      }).expect(201);
    return res.body.data;
  }
  const adminReply = (id: string, body: string) =>
    http().post(`/admin/support/conversations/${id}/messages`)
      .set(as('admin')).send({ body }).expect(201);
  const readAll = (role: string, body: object = {}) =>
    http().post(`/${role}/support/conversations/read-all`)
      .set(as(role)).send(body);
  const audits = () => prisma.supportAuditLog.count({
    where: { action: 'conversations_read_all' },
  });
  const unreadOf = async (role: string) => {
    const pathRole = role.startsWith('customer') ? 'customer'
      : role.startsWith('seller') ? 'seller' : role;
    const res = await http().get(`/${pathRole}/support/conversations`)
      .set(as(role)).expect(200);
    return (res.body.data as Array<{ unreadCount: number }>)
      .reduce((sum, c) => sum + c.unreadCount, 0);
  };

  it('customer marks own unread only, audits counts, resend safe', async () => {
    const c1 = await createConversation();
    const c2 = await createConversation();
    const c3 = await createConversation();
    await adminReply(c1.id, 'رد إدارة أول سري');
    await adminReply(c1.id, 'رد إدارة ثانٍ سري');
    await adminReply(c2.id, 'رد إدارة لمحادثة ثانية');
    // محادثة عميل آخر لا تدخل نطاقي.
    const other = await createConversation('customer2');
    await adminReply(other.id, 'رد لعميل آخر');
    expect(await unreadOf('customer')).toBe(3);

    const res = await readAll('customer').expect(200);
    expect(res.body.data).toMatchObject({
      updatedConversations: 2, markedMessages: 3,
      unreadCountAfter: 0, alreadyApplied: false,
    });
    expect(await unreadOf('customer')).toBe(0);
    expect(await unreadOf('customer2')).toBe(1);
    expect(await audits()).toBe(1);
    const audit = await prisma.supportAuditLog.findFirstOrThrow({
      where: { action: 'conversations_read_all' },
    });
    expect(audit.metadata).toEqual({
      updatedConversations: 2, markedMessages: 3,
    });
    expect(JSON.stringify(audit)).not.toContain('سري');
    // حالة المحادثات لم تتغير بالقراءة.
    const conv = await prisma.supportConversation.findUniqueOrThrow({
      where: { id: c3.id },
    });
    expect(conv.status).toBe('OPEN');

    const again = await readAll('customer').expect(200);
    expect(again.body.data).toMatchObject({
      updatedConversations: 0, markedMessages: 0,
      alreadyApplied: true,
    });
    expect(await audits()).toBe(1);

    // مخفية وملاحظة داخلية لا تصنعان تحديثاً.
    const admin = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES.admin } },
    });
    await prisma.supportMessage.createMany({
      data: [
        {
          id: randomUUID(), conversationId: c1.id,
          authorUserId: admin.id, authorRole: 'admin',
          kind: 'message', body: 'رسالة مخفية',
          hiddenAt: new Date(), hiddenByUserId: admin.id,
          hiddenReason: 'إخفاء اختباري',
        },
        {
          id: randomUUID(), conversationId: c1.id,
          authorUserId: admin.id, authorRole: 'admin',
          kind: 'internal_note', body: 'ملاحظة داخلية',
        },
      ],
    });
    const afterHidden = await readAll('customer').expect(200);
    expect(afterHidden.body.data.alreadyApplied).toBe(true);
    expect(await audits()).toBe(1);
  });

  it('seller scope is invited only; admin scope is all', async () => {
    const invited = await createConversation();
    const notInvited = await createConversation();
    await http()
      .post(`/admin/support/conversations/${invited.id}/invite-seller`)
      .set(as('admin'))
      .send({ sellerId: 'seller-alnoor-demo', reason: 'يحتاج رد المتجر' })
      .expect(200);
    await adminReply(invited.id, 'رد إدارة في مدعوّة');
    await adminReply(notInvited.id, 'رد إدارة في غير مدعوّة');

    const sellerRes = await readAll('seller').expect(200);
    // رسالة العميل الأولى + رد الإدارة في المدعوّة فقط.
    expect(sellerRes.body.data).toMatchObject({
      updatedConversations: 1, markedMessages: 2,
      alreadyApplied: false,
    });
    expect(await unreadOf('seller')).toBe(0);
    const seller2Res = await http()
      .post('/seller/support/conversations/read-all')
      .set(as('seller2')).send({}).expect(200);
    expect(seller2Res.body.data).toMatchObject({
      updatedConversations: 0, alreadyApplied: true,
    });

    // رسائل عميل جديدة بعد ردود الإدارة تصير غير مقروءة لها.
    for (const conv of [invited, notInvited]) {
      await http()
        .post(`/customer/support/conversations/${conv.id}/messages`)
        .set(as('customer'))
        .send({ body: 'متابعة جديدة من العميل' }).expect(201);
    }
    const adminRes = await readAll('admin').expect(200);
    // رسالتا المتابعة في المحادثتين (ردودي لا تُحسب لي).
    expect(adminRes.body.data).toMatchObject({
      updatedConversations: 2, markedMessages: 2,
      alreadyApplied: false,
    });
    expect(await unreadOf('admin')).toBe(0);
    expect(await audits()).toBe(2);
  });

  it('roles, strict body and no auth are enforced', async () => {
    const conv = await createConversation();
    await adminReply(conv.id, 'رد قبل فحص الأدوار');
    for (const [pathRole, actor] of [
      ['customer', 'seller'], ['customer', 'admin'],
      ['customer', 'driver'], ['seller', 'customer'],
      ['seller', 'admin'], ['seller', 'driver'],
      ['admin', 'customer'], ['admin', 'seller'],
      ['admin', 'driver'],
    ] as const) {
      await http().post(`/${pathRole}/support/conversations/read-all`)
        .set(as(actor)).send({}).expect(403);
    }
    await http().post('/customer/support/conversations/read-all')
      .send({}).expect(401);
    await readAll('customer', { hacker: true }).expect(400);
    await http().post('/customer/support/conversations/read-all')
      .set(as('customer')).send([1]).expect(400);
    expect(await unreadOf('customer')).toBe(1);
    expect(await audits()).toBe(0);
  });

  it('concurrent read-alls mark once; failure rolls back', async () => {
    const c1 = await createConversation();
    await adminReply(c1.id, 'رد سباق قراءة الكل');
    const [a, b] = await Promise.all([
      readAll('customer'), readAll('customer'),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.updatedConversations,
        b.body.data.updatedConversations].sort()).toEqual([0, 1]);
    expect(await audits()).toBe(1);
    expect(await unreadOf('customer')).toBe(0);

    await adminReply(c1.id, 'رد جديد قبل حقن الفشل');
    expect(await unreadOf('customer')).toBe(1);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b117_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b117 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b117_fail_trigger
      BEFORE INSERT ON support_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'conversations_read_all')
      EXECUTE FUNCTION b117_fail()`);
    await readAll('customer').expect(500);
    expect(await unreadOf('customer')).toBe(1);
    expect(await audits()).toBe(1);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b117_fail_trigger ON support_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b117_fail()');
    const res = await readAll('customer').expect(200);
    expect(res.body.data).toMatchObject({
      updatedConversations: 1, markedMessages: 1,
    });
    expect(await unreadOf('customer')).toBe(0);
    expect(await audits()).toBe(2);
  });
});
