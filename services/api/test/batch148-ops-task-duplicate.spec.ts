import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/** الدفعة 148: نسخ مهمة تشغيل مرئية — PostgreSQL معزول. */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Ops task duplicate (batch 148)', () => {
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
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
    await http().post('/admin/staff/invite').set(as('admin'))
      .send({ phone: '770000101', staffRole: 'support', nameAr: 'موظف دعم' })
      .expect(200);
    tokens.support = await login('770000101');
    await http().post('/admin/staff/invite').set(as('admin'))
      .send({ phone: '770000102', staffRole: 'readonly', nameAr: 'موظف تقارير' })
      .expect(200);
    tokens.readonly = await login('770000102');
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const due = () => new Date(Date.now() + 7 * 24 * 3_600_000).toISOString();
  const duplicate = (id: string, body: object, role = 'admin') =>
    http().post(`/admin/tasks/${id}/duplicate`).set(as(role)).send(body);
  const audits = () => prisma.opsTaskAuditLog.count({
    where: { action: 'task_duplicated' },
  });
  async function sourceTask(): Promise<string> {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { phone: '+967770000004' }, select: { id: true },
    });
    const created = await http().post('/admin/tasks').set(as('admin')).send({
      title: 'مراجعة سرية أسبوعية', description: 'وصف داخلي',
      category: 'finance', priority: 'high',
      assignedToUserId: admin.id, isDemo: true,
      idempotencyKey: 'b148-source-task-1',
    }).expect(201);
    const id = created.body.data.id as string;
    await http().post(`/admin/tasks/${id}/comments`).set(as('admin'))
      .send({ body: 'تعليق لا يُنسخ' }).expect(201);
    return id;
  }

  it('duplicates open with inherited assignee, no comments, clean audit, replay same', async () => {
    const id = await sourceTask();
    const body = { dueAt: due(), idempotencyKey: 'b148-copy-key-1', reason: 'تكرار أسبوعي' };
    const res = await duplicate(id, body).expect(201);
    const task = res.body.data.task;
    expect(res.body.data.sourceId).toBe(id);
    expect(task).toMatchObject({
      title: 'مراجعة سرية أسبوعية', category: 'finance', priority: 'high',
      status: 'open', isDemo: true, commentCount: 0, escalationLevel: 0,
      completedAt: null, cancelledAt: null,
    });
    expect(task.assignedTo?.id).toBeTruthy();
    expect(await audits()).toBe(1);
    const audit = await prisma.opsTaskAuditLog
      .findFirstOrThrow({ where: { action: 'task_duplicated' } });
    expect(JSON.stringify(audit)).not.toContain('مراجعة سرية');
    expect(JSON.stringify(audit)).not.toContain('وصف داخلي');
    const replay = await duplicate(id, body).expect(201);
    expect(replay.body.data.task.id).toBe(task.id);
    expect(replay.body.meta?.idempotentReplay).toBe(true);
    expect(await prisma.opsTask.count({ where: { title: 'مراجعة سرية أسبوعية' } })).toBe(2);
    expect(await audits()).toBe(1);
    await duplicate(id, { ...body, dueAt: due() }).expect(409);
  });

  it('visibility isolation, roles, strict body, due and key rules', async () => {
    const id = await sourceTask();
    const body = { dueAt: due(), idempotencyKey: 'b148-copy-key-2' };
    await duplicate(id, body, 'support').expect(404);
    await duplicate('nope', body).expect(404);
    for (const role of ['customer', 'seller', 'driver', 'readonly']) {
      await duplicate(id, body, role).expect(403);
    }
    await http().post(`/admin/tasks/${id}/duplicate`).send(body).expect(401);
    await duplicate(id, { idempotencyKey: 'b148-copy-key-3' }).expect(400);
    await duplicate(id, { dueAt: new Date(Date.now() - 1000).toISOString(), idempotencyKey: 'b148-copy-key-3' }).expect(400);
    await duplicate(id, { dueAt: due() }).expect(400);
    await duplicate(id, { ...body, hacker: true }).expect(400);
    await duplicate(id, { ...body, assignedToUserId: 'nope' }).expect(400);
    expect(await prisma.opsTask.count()).toBe(1);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates with same key create one copy and one audit', async () => {
    const id = await sourceTask();
    const body = { dueAt: due(), idempotencyKey: 'b148-copy-key-4' };
    const [a, b] = await Promise.all([duplicate(id, body), duplicate(id, body)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.data.task.id).toBe(b.body.data.task.id);
    expect(await prisma.opsTask.count()).toBe(2);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit, then succeeds', async () => {
    const id = await sourceTask();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b148_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b148 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b148_fail_trigger
      BEFORE INSERT ON ops_task_audit_log
      FOR EACH ROW WHEN (NEW.action = 'task_duplicated')
      EXECUTE FUNCTION b148_fail()`);
    const body = { dueAt: due(), idempotencyKey: 'b148-copy-key-5' };
    await duplicate(id, body).expect(500);
    expect(await prisma.opsTask.count()).toBe(1);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b148_fail_trigger ON ops_task_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b148_fail()');
    await duplicate(id, body).expect(201);
    expect(await prisma.opsTask.count()).toBe(2);
    expect(await audits()).toBe(1);
  });
});
