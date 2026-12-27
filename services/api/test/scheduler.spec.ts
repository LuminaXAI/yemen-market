import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { SchedulerService } from '../src/scheduler/scheduler.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 37: جدولة أعمال داخلية آمنة ضد PostgreSQL معزول.
 * كتالوج ثابت بلا أعمال حرة ولا مالية تلقائية، ensure بلا ازدواج،
 * صلاحيات فرعية وعمل حساس بصلاحية إضافية، تشغيل يدوي ومجدول بلا
 * عاصفة تعويض، منع ازدواج نشط، فشل بتراجع أسي ثم dead، مهلة،
 * استرجاع lease، تزامن مطالبة بلا تنفيذ مكرر، تقرير يومي
 * بإشعار Outbox بلا تكرار وفصل تجريبي/حقيقي، تنظيف جلسات
 * منتهية فقط، وتدقيق موحد بمصدر scheduler.
 */
describe('Internal safe scheduler (batch 37)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let scheduler: SchedulerService;
  let adminToken: string;
  let customerToken: string;
  let sellerToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function inviteAndLogin(phone: string, staffRole: string): Promise<string> {
    await http().post('/admin/staff/invite').set(bearer(adminToken))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` }).expect(200);
    return login(phone);
  }

  async function ensureJobs() {
    const res = await http().get('/admin/scheduler/jobs')
      .set(bearer(adminToken)).expect(200);
    return res.body.data;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    scheduler = app.get(SchedulerService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    scheduler.testHooks = {};
    adminToken = await login('770000004');
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    driverToken = await login('770000005');
  });

  afterAll(async () => { await app.close(); });

  it('كتالوج ثابت وensure بلا ازدواج وSeed بلا أعمال/تشغيلات وعزل أدوار', async () => {
    expect(await prisma.scheduledJob.count()).toBe(0);
    expect(await prisma.scheduledJobRun.count()).toBe(0);
    await http().get('/admin/scheduler/jobs').expect(401);
    await http().post('/admin/scheduler/tick')
      .send({ reason: 'فحص بلا دخول' }).expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/scheduler/jobs').set(bearer(token)).expect(403);
      await http().get('/admin/scheduler/runs').set(bearer(token)).expect(403);
      await http().post('/admin/scheduler/jobs/outbox_process/run')
        .set(bearer(token)).send({ reason: 'تشغيل ممنوع' }).expect(403);
    }
    const readonlyToken = await inviteAndLogin('770000105', 'readonly');
    await http().get('/admin/scheduler/jobs')
      .set(bearer(readonlyToken)).expect(403);
    await http().get('/admin/scheduler/runs')
      .set(bearer(readonlyToken)).expect(403);

    const data = await ensureJobs();
    // 39 انتهاء ولاء معطّل؛ 74 تفعيل إعلانات مجدولة و75
    // فحص فوات نافذة و79 انتقالات إغلاق مفعّلة افتراضياً
    // (14 عملاً).
    expect(data.jobs).toHaveLength(14);
    expect(data.summary.totalJobs).toBe(14);
    expect(data.summary.enabledJobs).toBe(12);
    expect(data.summary.disabledJobs).toBe(2);
    const loyaltyExpiry = data.jobs.find(
      (j: { key: string }) => j.key === 'loyalty_points_expiry',
    );
    expect(loyaltyExpiry.enabled).toBe(false);
    expect(loyaltyExpiry.requiredPermission).toBe('loyalty:write');
    const backup = data.jobs.find(
      (j: { key: string }) => j.key === 'local_backup',
    );
    expect(backup.enabled).toBe(false);
    expect(backup.sensitive).toBe(true);
    expect(backup.requiredPermission).toBe('ops:write');
    expect(backup.warningAr).toContain('لا تفعّل');
    const daily = data.jobs.find(
      (j: { key: string }) => j.key === 'daily_operations_report',
    );
    expect(daily.enabled).toBe(true);
    // أول تشغيل بعد فترة كاملة من الإنشاء فلا مفاجأة.
    expect(new Date(daily.nextRunAt).getTime())
      .toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect(data.timer.enabled).toBe(false);
    expect(await prisma.scheduledJob.count()).toBe(14);
    expect(await prisma.scheduledJobRun.count()).toBe(0);
    await ensureJobs();
    expect(await prisma.scheduledJob.count()).toBe(14);

    const financeToken = await inviteAndLogin('770000106', 'finance');
    await http().get('/admin/scheduler/jobs')
      .set(bearer(financeToken)).expect(200);
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(financeToken))
      .send({ enabled: false, reason: 'مالية لا تكتب الجدولة' }).expect(403);
    await http().get('/admin/scheduler/jobs/nope')
      .set(bearer(adminToken)).expect(404);
  });

  it('تفعيل/إيقاف وفترة ونطاق بسبب وتدقيق ورفض قيم فاسدة وحقول مجهولة', async () => {
    await ensureJobs();
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken)).send({ enabled: false }).expect(400);
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({ intervalMinutes: 4, reason: 'فترة قصيرة جداً' }).expect(400);
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({ intervalMinutes: 43201, reason: 'فترة طويلة جداً' }).expect(400);
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({ scope: 'everything', reason: 'نطاق فاسد' }).expect(400);
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({ enabled: false, reason: 'إيقاف موثق', hacker: true })
      .expect(400);
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({ reason: 'بلا تغيير' }).expect(400);

    const before = await prisma.scheduledJob.findUniqueOrThrow({
      where: { key: 'outbox_process' },
    });
    const patched = await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({
        intervalMinutes: 15, scope: 'demo',
        version: before.version, reason: 'ضبط فترة التصريف للمراجعة',
      }).expect(200);
    expect(patched.body.data.intervalMinutes).toBe(15);
    expect(patched.body.data.scope).toBe('demo');
    expect(patched.body.data.version).toBe(before.version + 1);
    const nextMs = new Date(patched.body.data.nextRunAt).getTime() - Date.now();
    expect(nextMs).toBeGreaterThan(13 * 60_000);
    expect(nextMs).toBeLessThan(16 * 60_000);
    // إصدار قديم يتعارض بلا كتابة فوق.
    await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({
        enabled: false, version: before.version,
        reason: 'تعارض إصدار مقصود',
      }).expect(409);

    const disabled = await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({ enabled: false, reason: 'إيقاف مؤقت موثق' }).expect(200);
    expect(disabled.body.data.enabled).toBe(false);
    const enabled = await http().patch('/admin/scheduler/jobs/outbox_process')
      .set(bearer(adminToken))
      .send({ enabled: true, reason: 'إعادة تفعيل موثقة' }).expect(200);
    expect(enabled.body.data.enabled).toBe(true);
    expect(new Date(enabled.body.data.nextRunAt).getTime())
      .toBeGreaterThan(Date.now() + 13 * 60_000);

    const audit = await http()
      .get('/admin/scheduler/audit?jobKey=outbox_process')
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data.length).toBeGreaterThanOrEqual(3);
    expect(audit.body.data[0].action).toBe('job_updated');
    expect(JSON.stringify(audit.body)).not.toContain('770000004');
  });

  it('عمل حساس بلا صلاحية إضافية 403 ولو ملك scheduler:write', async () => {
    await ensureJobs();
    const opsToken = await inviteAndLogin('770000107', 'operations');
    await http().get('/admin/scheduler/jobs').set(bearer(opsToken)).expect(200);
    await http().patch('/admin/scheduler/jobs/local_backup')
      .set(bearer(opsToken))
      .send({ enabled: true, reason: 'تفعيل نسخ بلا ops' }).expect(403);
    await http().post('/admin/scheduler/jobs/local_backup/run')
      .set(bearer(opsToken))
      .send({ reason: 'تشغيل نسخ بلا ops' }).expect(403);
    await http().patch('/admin/scheduler/jobs/sessions_cleanup')
      .set(bearer(opsToken))
      .send({ enabled: false, reason: 'إيقاف تنظيف بلا أمان' }).expect(403);
    await http().post('/admin/scheduler/jobs/sessions_cleanup/run')
      .set(bearer(opsToken))
      .send({ reason: 'تنظيف جلسات بلا أمان' }).expect(403);
    // عمل غير حساس يعمل للعمليات.
    const run = await http().post('/admin/scheduler/jobs/ops_alerts_evaluate/run')
      .set(bearer(opsToken))
      .send({ reason: 'تقييم تنبيهات بطلب عمليات' }).expect(200);
    expect(run.body.data.status).toBe('succeeded');
    expect(run.body.data.result.activeAlerts).toBeGreaterThanOrEqual(0);
    // المالك يملك الصلاحيات الإضافية فيعدّل الحساس.
    await http().patch('/admin/scheduler/jobs/sessions_cleanup')
      .set(bearer(adminToken))
      .send({ intervalMinutes: 720, reason: 'ضبط تنظيف الجلسات' })
      .expect(200);
  });

  it('تشغيل يدوي ناجح بسجل ونتيجة: فحص مهلة مهام بنطاق demo', async () => {
    await ensureJobs();
    const admin = await prisma.user.findUniqueOrThrow({
      where: { phone: '+967770000004' }, select: { id: true },
    });
    await prisma.opsTask.create({
      data: {
        id: randomUUID(),
        title: 'مهمة تجريبية متأخرة للجدولة',
        category: 'operations',
        priority: 'high',
        status: 'open',
        isDemo: true,
        createdByUserId: admin.id,
        assignedToUserId: admin.id,
        dueAt: new Date(Date.now() - 3_600_000),
      },
    });
    await http().patch('/admin/scheduler/jobs/tasks_deadline_check')
      .set(bearer(adminToken))
      .send({ scope: 'demo', reason: 'فحص تجريبي فقط في الاختبار' })
      .expect(200);
    const run = await http()
      .post('/admin/scheduler/jobs/tasks_deadline_check/run')
      .set(bearer(adminToken))
      .send({ reason: 'تشغيل يدوي لفحص المهلة' }).expect(200);
    expect(run.body.data.status).toBe('succeeded');
    expect(run.body.data.trigger).toBe('manual');
    expect(run.body.data.scope).toBe('demo');
    expect(run.body.data.result.overdue).toBe(1);
    expect(run.body.data.result.notified).toBe(1);
    expect(run.body.data.durationMs).toBeGreaterThanOrEqual(0);
    const audit = await prisma.opsTaskAuditLog.findFirst({
      where: { action: 'task_deadline_alerted' },
    });
    expect(audit?.actorUserId).toBe('system-scheduler');
    expect(audit?.actorRole).toBe('system/scheduler');
    const fetched = await http()
      .get(`/admin/scheduler/runs/${run.body.data.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(fetched.body.data.id).toBe(run.body.data.id);
    const listed = await http()
      .get('/admin/scheduler/runs?jobKey=tasks_deadline_check&status=succeeded&trigger=manual&scope=demo')
      .set(bearer(adminToken)).expect(200);
    expect(listed.body.meta.total).toBe(1);
    await http().get('/admin/scheduler/runs?status=nope')
      .set(bearer(adminToken)).expect(400);
    await http().get('/admin/scheduler/runs?hacker=1')
      .set(bearer(adminToken)).expect(400);
  });

  it('منع ازدواج تشغيل نشط: يدوي يعيد القائم وفهرس جزئي يرفض الثاني', async () => {
    await ensureJobs();
    const queued = await prisma.scheduledJobRun.create({
      data: {
        id: randomUUID(),
        jobKey: 'outbox_process',
        trigger: 'scheduled',
        status: 'queued',
        attempt: 1,
        maxAttempts: 3,
        scope: 'all',
        scheduledFor: new Date(),
        availableAt: new Date(),
        dedupeKey: `sched:outbox_process:test-${randomUUID()}:a1`,
        actorUserId: 'system-scheduler',
        actorRole: 'system/scheduler',
      },
    });
    await expect(prisma.scheduledJobRun.create({
      data: {
        id: randomUUID(),
        jobKey: 'outbox_process',
        trigger: 'manual',
        status: 'queued',
        attempt: 1,
        maxAttempts: 3,
        scope: 'all',
        availableAt: new Date(),
        dedupeKey: `manual:outbox_process:${randomUUID()}`,
      },
    })).rejects.toThrow();
    const run = await http().post('/admin/scheduler/jobs/outbox_process/run')
      .set(bearer(adminToken))
      .send({ reason: 'تشغيل يدوي مع نشط قائم' }).expect(200);
    expect(run.body.data.id).toBe(queued.id);
    expect(run.body.data.reusedActiveRun).toBe(true);
    expect(run.body.data.status).toBe('succeeded');
    expect(await prisma.scheduledJobRun.count({
      where: { jobKey: 'outbox_process' },
    })).toBe(1);
  });

  it('tick مستحق يدرج وينفذ مرة واحدة ويقدّم next بلا عاصفة تعويض', async () => {
    await ensureJobs();
    const past = new Date(Date.now() - 3 * 5 * 60_000);
    await prisma.scheduledJob.update({
      where: { key: 'outbox_process' },
      data: { nextRunAt: past },
    });
    // أعمال أخرى غير مستحقة.
    await prisma.scheduledJob.updateMany({
      where: { key: { not: 'outbox_process' } },
      data: { nextRunAt: new Date(Date.now() + 86_400_000) },
    });
    const tick = await http().post('/admin/scheduler/tick')
      .set(bearer(adminToken))
      .send({ reason: 'tick يدوي لاختبار الاستحقاق' }).expect(200);
    expect(tick.body.data.inserted).toBe(1);
    expect(tick.body.data.executed).toBe(1);
    expect(tick.body.data.succeeded).toBe(1);
    const runs = await prisma.scheduledJobRun.findMany({
      where: { jobKey: 'outbox_process' },
    });
    expect(runs).toHaveLength(1);
    expect(runs[0].trigger).toBe('scheduled');
    expect(runs[0].scheduledFor?.getTime()).toBe(past.getTime());
    const job = await prisma.scheduledJob.findUniqueOrThrow({
      where: { key: 'outbox_process' },
    });
    expect(job.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    expect(job.nextRunAt!.getTime())
      .toBeLessThanOrEqual(Date.now() + 5 * 60_000 + 5000);
    expect(job.lastStatus).toBe('succeeded');
    const again = await scheduler.tick();
    expect(again.inserted).toBe(0);
    expect(await prisma.scheduledJobRun.count({
      where: { jobKey: 'outbox_process' },
    })).toBe(1);
  });

  it('فشل محقون يعيد بتراجع أسي ثم dead، وإعادة يدوية بسبب تنجح', async () => {
    await ensureJobs();
    scheduler.testHooks = { failTimes: { outbox_process: 10 } };
    const first = await http().post('/admin/scheduler/jobs/outbox_process/run')
      .set(bearer(adminToken))
      .send({ reason: 'حقن فشل لاختبار التراجع' }).expect(200);
    expect(first.body.data.status).toBe('failed');
    expect(first.body.data.errorCode).toBe('JOB_TEST_FAILURE');
    let retry = await prisma.scheduledJobRun.findFirstOrThrow({
      where: { jobKey: 'outbox_process', status: 'queued' },
    });
    expect(retry.attempt).toBe(2);
    expect(retry.trigger).toBe('retry');
    const backoff1 = retry.availableAt.getTime() - Date.now();
    expect(backoff1).toBeGreaterThan(50_000);
    expect(backoff1).toBeLessThanOrEqual(60_000);

    await prisma.scheduledJobRun.update({
      where: { id: retry.id },
      data: { availableAt: new Date(Date.now() - 1000) },
    });
    await scheduler.tick();
    retry = await prisma.scheduledJobRun.findFirstOrThrow({
      where: { jobKey: 'outbox_process', status: 'queued' },
    });
    expect(retry.attempt).toBe(3);
    const backoff2 = retry.availableAt.getTime() - Date.now();
    expect(backoff2).toBeGreaterThan(110_000);
    expect(backoff2).toBeLessThanOrEqual(120_000);

    await prisma.scheduledJobRun.update({
      where: { id: retry.id },
      data: { availableAt: new Date(Date.now() - 1000) },
    });
    const tick = await scheduler.tick();
    expect(tick.dead).toBe(1);
    const dead = await prisma.scheduledJobRun.findFirstOrThrow({
      where: { jobKey: 'outbox_process', status: 'dead' },
    });
    expect(dead.attempt).toBe(3);
    expect(await prisma.scheduledJobRun.count({
      where: { jobKey: 'outbox_process', status: 'queued' },
    })).toBe(0);

    await http().post(`/admin/scheduler/runs/${dead.id}/retry`)
      .set(bearer(adminToken)).send({}).expect(400);
    scheduler.testHooks = {};
    const retried = await http()
      .post(`/admin/scheduler/runs/${dead.id}/retry`)
      .set(bearer(adminToken))
      .send({ reason: 'إعادة بعد إصلاح سبب الفشل' }).expect(200);
    expect(retried.body.data.status).toBe('succeeded');
    expect(retried.body.data.trigger).toBe('retry');
    expect(retried.body.data.attempt).toBe(1);
    await http().post(`/admin/scheduler/runs/${retried.body.data.id}/retry`)
      .set(bearer(adminToken))
      .send({ reason: 'إعادة ناجح مرفوضة' }).expect(409);
  });

  it('مهلة تنفيذ تسجّل JOB_TIMEOUT ولا تعلّق الطلب', async () => {
    await ensureJobs();
    scheduler.testHooks = {
      delayMs: { ops_alerts_evaluate: 900 },
      timeoutMs: { ops_alerts_evaluate: 50 },
    };
    const started = Date.now();
    const run = await http()
      .post('/admin/scheduler/jobs/ops_alerts_evaluate/run')
      .set(bearer(adminToken))
      .send({ reason: 'اختبار مهلة تنفيذ قصيرة' }).expect(200);
    expect(Date.now() - started).toBeLessThan(600);
    expect(run.body.data.status).toBe('failed');
    expect(run.body.data.errorCode).toBe('JOB_TIMEOUT');
    scheduler.testHooks = {};
  });

  it('استرجاع lease منتهية: إعادة صف وتنفيذ، وdead عند استنفاد المحاولات', async () => {
    await ensureJobs();
    await prisma.scheduledJob.updateMany({
      data: { nextRunAt: new Date(Date.now() + 86_400_000) },
    });
    const stale = await prisma.scheduledJobRun.create({
      data: {
        id: randomUUID(),
        jobKey: 'outbox_process',
        trigger: 'scheduled',
        status: 'running',
        attempt: 1,
        maxAttempts: 3,
        scope: 'all',
        availableAt: new Date(Date.now() - 600_000),
        startedAt: new Date(Date.now() - 600_000),
        workerId: 'scheduler-dead-worker',
        leaseExpiresAt: new Date(Date.now() - 60_000),
        dedupeKey: `sched:outbox_process:lease-${randomUUID()}:a1`,
        actorUserId: 'system-scheduler',
        actorRole: 'system/scheduler',
      },
    });
    const tick = await scheduler.tick();
    expect(tick.recovered).toBe(1);
    const recovered = await prisma.scheduledJobRun.findUniqueOrThrow({
      where: { id: stale.id },
    });
    expect(recovered.status).toBe('failed');
    expect(recovered.errorCode).toBe('SCHEDULER_LEASE_EXPIRED');
    const retry = await prisma.scheduledJobRun.findFirstOrThrow({
      where: { jobKey: 'outbox_process', trigger: 'retry' },
    });
    expect(retry.status).toBe('succeeded');
    expect(retry.attempt).toBe(2);

    const exhausted = await prisma.scheduledJobRun.create({
      data: {
        id: randomUUID(),
        jobKey: 'ops_alerts_evaluate',
        trigger: 'scheduled',
        status: 'running',
        attempt: 3,
        maxAttempts: 3,
        scope: 'all',
        availableAt: new Date(Date.now() - 600_000),
        startedAt: new Date(Date.now() - 600_000),
        workerId: 'scheduler-dead-worker',
        leaseExpiresAt: new Date(Date.now() - 60_000),
        dedupeKey: `sched:ops_alerts_evaluate:lease-${randomUUID()}:a3`,
        actorUserId: 'system-scheduler',
        actorRole: 'system/scheduler',
      },
    });
    await scheduler.tick();
    const dead = await prisma.scheduledJobRun.findUniqueOrThrow({
      where: { id: exhausted.id },
    });
    expect(dead.status).toBe('dead');
    expect(await prisma.scheduledJobRun.count({
      where: { jobKey: 'ops_alerts_evaluate', status: 'queued' },
    })).toBe(0);
  });

  it('تزامن مطالبتين لا تنفيذ مكرر للتشغيل نفسه', async () => {
    await ensureJobs();
    await prisma.scheduledJob.updateMany({
      data: { nextRunAt: new Date(Date.now() + 86_400_000) },
    });
    let executions = 0;
    scheduler.testHooks = {
      delayMs: { outbox_process: 150 },
      onExecute: (key) => { if (key === 'outbox_process') executions += 1; },
    };
    const queued = await prisma.scheduledJobRun.create({
      data: {
        id: randomUUID(),
        jobKey: 'outbox_process',
        trigger: 'scheduled',
        status: 'queued',
        attempt: 1,
        maxAttempts: 3,
        scope: 'all',
        availableAt: new Date(Date.now() - 1000),
        dedupeKey: `sched:outbox_process:race-${randomUUID()}:a1`,
        actorUserId: 'system-scheduler',
        actorRole: 'system/scheduler',
      },
    });
    const [a, b] = await Promise.all([scheduler.tick(), scheduler.tick()]);
    expect(executions).toBe(1);
    expect(a.executed + b.executed).toBe(1);
    const finished = await prisma.scheduledJobRun.findUniqueOrThrow({
      where: { id: queued.id },
    });
    expect(finished.status).toBe('succeeded');
    scheduler.testHooks = {};
  });

  it('تقرير يومي بإشعار Outbox بلا تكرار وفصل تجريبي/حقيقي', async () => {
    await ensureJobs();
    const demoCustomer = await prisma.user.findUniqueOrThrow({
      where: { phone: '+967770000001' }, select: { id: true, isDemo: true },
    });
    expect(demoCustomer.isDemo).toBe(true);
    const realCustomer = await prisma.user.create({
      data: {
        id: randomUUID(),
        phone: '+967770000201',
        nameAr: 'عميل حقيقي اختبار جدولة',
        role: 'customer',
        isDemo: false,
      },
    });
    const makeOrder = (customerId: string, phone: string, n: number) =>
      prisma.order.create({
        data: {
          id: randomUUID(),
          customerId,
          orderNumber: `YM-20261220-${9000 + n}`,
          customerName: 'عميل اختبار تقرير',
          phone,
          governorateCode: 'sanaa-city',
          districtCode: 'al-tahrir',
          address: 'عنوان لا يظهر في التقرير',
          status: 'pending_confirmation',
          subtotalYer: 10000,
          deliveryFeeYer: 1000,
          totalYer: 11000,
        },
      });
    await makeOrder(demoCustomer.id, '+967770000001', 1);
    await makeOrder(realCustomer.id, '+967770000201', 2);

    await http().patch('/admin/scheduler/jobs/daily_operations_report')
      .set(bearer(adminToken))
      .send({ scope: 'demo', reason: 'تقرير تجريبي في الاختبار' })
      .expect(200);
    const first = await http()
      .post('/admin/scheduler/jobs/daily_operations_report/run')
      .set(bearer(adminToken))
      .send({ reason: 'تقرير يومي يدوي للتحقق' }).expect(200);
    expect(first.body.data.status).toBe('succeeded');
    expect(first.body.data.result.scope).toBe('demo');
    expect(first.body.data.result.ordersToday).toBe(1);
    expect(first.body.data.result.ordersPending).toBe(1);
    expect(first.body.data.result.notificationsCreated)
      .toBeGreaterThanOrEqual(1);
    const events = await prisma.outboxEvent.findMany({
      where: { eventType: 'scheduler_daily_report' },
    });
    expect(events.length).toBe(first.body.data.result.notificationsCreated);
    const payload = events[0].payload as Record<string, unknown>;
    expect(payload.linkPath).toBe('/scheduler');
    expect(JSON.stringify(payload)).not.toContain('770000001');
    expect(JSON.stringify(payload)).not.toContain('عنوان لا يظهر');
    const notification = await prisma.notification.findFirst({
      where: { type: 'scheduler_daily_report' },
    });
    expect(notification?.linkPath).toBe('/scheduler');

    const second = await http()
      .post('/admin/scheduler/jobs/daily_operations_report/run')
      .set(bearer(adminToken))
      .send({ reason: 'تقرير ثانٍ اليوم نفسه بلا تكرار' }).expect(200);
    expect(second.body.data.result.notificationsCreated).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'scheduler_daily_report' },
    })).toBe(events.length);
  });

  it('تنظيف جلسات منتهية فقط لا يمس نشطة، وتدقيق موحد بمصدر scheduler', async () => {
    await ensureJobs();
    const admin = await prisma.user.findUniqueOrThrow({
      where: { phone: '+967770000004' }, select: { id: true },
    });
    const now = Date.now();
    const day = 86_400_000;
    await prisma.revokedAccessToken.createMany({
      data: [
        {
          jti: `expired-${randomUUID()}`, userId: admin.id,
          reason: 'logout', expiresAt: new Date(now - day),
        },
        {
          jti: `active-${randomUUID()}`, userId: admin.id,
          reason: 'logout', expiresAt: new Date(now + day),
        },
      ],
    });
    const session = (over: Record<string, unknown>) => ({
      id: randomUUID(),
      userId: admin.id,
      familyId: randomUUID(),
      tokenHash: `hash-${randomUUID()}`,
      createdAt: new Date(now - 40 * day),
      lastSeenAt: new Date(now - 40 * day),
      expiresAt: new Date(now + 7 * day),
      absoluteExpiresAt: new Date(now + 30 * day),
      ...over,
    });
    await prisma.refreshSession.createMany({
      data: [
        session({ expiresAt: new Date(now - 31 * day) }),
        session({ revokedAt: new Date(now - 31 * day) }),
        session({}),
        session({ revokedAt: new Date(now - day) }),
      ] as never,
    });
    await prisma.otpChallenge.createMany({
      data: [
        {
          id: randomUUID(), phone: '+967770000004', purpose: 'login',
          codeHash: 'a'.repeat(64), maxAttempts: 5,
          createdAt: new Date(now - 8 * day),
          expiresAt: new Date(now - 8 * day + 5 * 60_000),
        },
        {
          id: randomUUID(), phone: '+967770000004', purpose: 'login',
          codeHash: 'b'.repeat(64), maxAttempts: 5,
          createdAt: new Date(now - 8 * day),
          expiresAt: new Date(now - 8 * day + 5 * 60_000),
          consumedAt: new Date(now - 8 * day + 60_000),
        },
        {
          id: randomUUID(), phone: '+967770000004', purpose: 'login',
          codeHash: 'c'.repeat(64), maxAttempts: 5,
          expiresAt: new Date(now + 5 * 60_000),
        },
      ],
    });
    const run = await http().post('/admin/scheduler/jobs/sessions_cleanup/run')
      .set(bearer(adminToken))
      .send({ reason: 'تنظيف منتهي فقط بطلب مالك' }).expect(200);
    expect(run.body.data.status).toBe('succeeded');
    expect(run.body.data.result.expiredRevocationsDeleted).toBe(1);
    expect(run.body.data.result.expiredSessionsDeleted).toBe(2);
    expect(run.body.data.result.expiredChallengesDeleted).toBe(2);
    expect(await prisma.revokedAccessToken.count()).toBe(1);
    expect(await prisma.refreshSession.count({
      where: { userId: admin.id },
    })).toBeGreaterThanOrEqual(2);
    const remainingOtp = await prisma.otpChallenge.findMany({
      where: { phone: '+967770000004' },
      select: { codeHash: true },
    });
    expect(remainingOtp.map((r) => r.codeHash)).toContain('c'.repeat(64));
    expect(remainingOtp.map((r) => r.codeHash)).not.toContain('a'.repeat(64));

    const unified = await http()
      .get('/admin/audit?source=scheduler')
      .set(bearer(adminToken)).expect(200);
    expect(unified.body.data.length).toBeGreaterThanOrEqual(1);
    expect(unified.body.data.every(
      (row: { source: string }) => row.source === 'scheduler',
    )).toBe(true);
    expect(JSON.stringify(unified.body)).not.toContain('770000004');
  });
});
