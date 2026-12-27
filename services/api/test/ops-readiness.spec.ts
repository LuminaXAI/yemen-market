import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  assertProductionEnvironment,
  validateEnvironment,
} from '../src/ops/env-validation';
import { recordRequest, structuredLog } from '../src/ops/log-sanitize';
import { OpsService } from '../src/ops/ops.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 26: جاهزية تشغيل ونسخ ومراقبة محلية ضد PostgreSQL
 * معزول — نسخ مشفر بمفتاح تجريبي موسوم، استعادة معزولة
 * بمطابقة، فشل وبصمة تالفة ومفتاح خاطئ وتزامن، صحة عميقة
 * وتنبيهات وسجلات منقّاة وتحقق بيئة إنتاج. لا Redis/BullMQ
 * في المشروع فلا يُخترع وجودهما.
 */
describe('Ops readiness, local encrypted backup and monitoring (batch 26)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ops: OpsService;
  let ownerToken: string;
  let customerToken: string;
  let sellerToken: string;
  let driverToken: string;
  const R = 'سبب اختبار تشغيل موثق';

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function cleanBackupDir(): Promise<void> {
    const dir = process.env.BACKUP_DIR as string;
    await fs.mkdir(dir, { recursive: true });
    for (const name of await fs.readdir(dir)) {
      await fs.rm(path.join(dir, name), { recursive: true, force: true });
    }
  }

  async function runBackupOk(): Promise<any> {
    const res = await http()
      .post('/admin/ops/backups/run')
      .set(bearer(ownerToken))
      .send({ reason: R })
      .expect(201);
    return res.body.data;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    ops = app.get(OpsService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    await cleanBackupDir();
    ops.testHooks = {};
    ownerToken = await login('770000004');
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    driverToken = await login('770000005');
  });

  afterAll(async () => {
    await app.close();
  });

  it('حيوية وجاهزية وصحة عميقة بمكونات ووقت فحص، وRedis/BullMQ غير موجودين صراحة وبلا أسرار', async () => {
    await http().get('/health/live').expect(200);
    await http().get('/health/ready').expect(200);
    const res = await http()
      .get('/admin/ops/health')
      .set(bearer(ownerToken))
      .expect(200);
    const data = res.body.data;
    const keys = data.components.map((c: { key: string }) => c.key);
    for (const key of [
      'api', 'database', 'storage:product-images', 'storage:payment-receipts',
      'storage:evidence', 'storage:support', 'disk', 'memory_cpu',
      'outbox', 'scheduled_jobs', 'backup', 'frontend_admin',
    ]) {
      expect(keys).toContain(key);
    }
    for (const component of data.components) {
      expect(component.checkedAt).toBeTruthy();
      expect(['ok', 'degraded', 'down', 'not_configured']).toContain(component.status);
    }
    expect(data.redisBullmqAr).toContain('غير موجودين');
    expect(data.productionReady).toBe(false);
    const body = JSON.stringify(data);
    expect(body).not.toContain(process.env.BACKUP_ENCRYPTION_KEY as string);
    expect(body).not.toContain('postgresql://');
    expect(body).not.toContain('accessToken');
    const metrics = await http()
      .get('/admin/ops/metrics')
      .set(bearer(ownerToken))
      .expect(200);
    expect(metrics.body.data.requestsTotal).toBeGreaterThan(0);
    expect(JSON.stringify(metrics.body)).not.toContain('refreshToken');
  });

  it('التشغيل والنسخ للمالك فقط: عميل وبائع وسائق وعمليات 403 مباشرة وبلا دخول 401', async () => {
    await http().get('/admin/ops/health').expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/ops/health').set(bearer(token)).expect(403);
      await http()
        .post('/admin/ops/backups/run')
        .set(bearer(token))
        .send({ reason: R })
        .expect(403);
    }
    await http()
      .post('/admin/staff/invite')
      .set(bearer(ownerToken))
      .send({ phone: '770000260', staffRole: 'operations', nameAr: 'عمليات اختبار' })
      .expect(200);
    const operationsToken = await login('770000260');
    await http().get('/admin/ops/health').set(bearer(operationsToken)).expect(403);
    await http().get('/admin/ops/backups').set(bearer(operationsToken)).expect(403);
    await http()
      .post('/admin/ops/restore-drill')
      .set(bearer(operationsToken))
      .send({ backupId: 'ym-backup-20261219T000000Z-abcdef12', reason: R })
      .expect(403);
    const me = await http().get('/auth/me').set(bearer(ownerToken)).expect(200);
    expect(me.body.data.permissions).toContain('ops:read');
    expect(me.body.data.permissions).toContain('ops:write');
  });

  it('نسخة يدوية مشفرة موثقة ببصمة وبيان ومفتاح تجريبي موسوم وتشمل ملف تخزين', async () => {
    const imageDir = process.env.PRODUCT_IMAGE_STORAGE_DIR as string;
    await fs.mkdir(path.join(imageDir, 'products'), { recursive: true });
    await fs.writeFile(path.join(imageDir, 'products', 'probe.bin'), 'ops-probe');
    const run = await runBackupOk();
    expect(run).toMatchObject({
      status: 'succeeded',
      verified: true,
      isDemoKey: true,
      kind: 'manual',
    });
    expect(run.storageFileCount).toBeGreaterThanOrEqual(1);
    const dir = process.env.BACKUP_DIR as string;
    const encrypted = await fs.readFile(
      path.join(dir, `${run.backupId}.ymbk.enc`),
    );
    const sidecar = JSON.parse(
      await fs.readFile(path.join(dir, `${run.backupId}.json`), 'utf8'),
    );
    expect(createHash('sha256').update(encrypted).digest('hex')).toBe(sidecar.sha256);
    expect(sidecar.isDemoKey).toBe(true);
    expect(sidecar.noteAr).toContain('تجريبي موسوم');
    // المحتوى مشفر: لا يظهر نص الملف ولا SQL صريحاً.
    expect(encrypted.includes(Buffer.from('ops-probe'))).toBe(false);
    const list = await http()
      .get('/admin/ops/backups')
      .set(bearer(ownerToken))
      .expect(200);
    expect(list.body.data.backups).toHaveLength(1);
    expect(list.body.data.rpo.ageHours).not.toBeNull();
    expect(list.body.data.storageNoteAr).toContain('ليست بديلاً عن نسخ مشفر خارج الخادم');
    const audit = await http()
      .get('/admin/ops/audit')
      .set(bearer(ownerToken))
      .expect(200);
    expect(
      audit.body.data.audit.some(
        (a: { action: string }) => a.action === 'backup_succeeded',
      ),
    ).toBe(true);
    const unified = await http()
      .get('/admin/audit?source=ops')
      .set(bearer(ownerToken))
      .expect(200);
    expect(unified.body.data.length).toBeGreaterThan(0);
    expect(unified.body.data[0].source).toBe('ops');
  });

  it('استعادة تجريبية معزولة بمطابقة مال ودفتر ومخزون وطلبات وملفات والأصل لا يُمس وقاعدة التمرين تُحذف', async () => {
    const imageDir = process.env.PRODUCT_IMAGE_STORAGE_DIR as string;
    await fs.mkdir(path.join(imageDir, 'products'), { recursive: true });
    await fs.writeFile(path.join(imageDir, 'products', 'restore-probe.bin'), 'restore-me');
    const run = await runBackupOk();
    const ordersBefore = await prisma.order.count();
    const drill = await http()
      .post('/admin/ops/restore-drill')
      .set(bearer(ownerToken))
      .send({ backupId: run.backupId, reason: R })
      .expect(201);
    expect(drill.body.data.status).toBe('succeeded');
    const checks = drill.body.data.checks;
    for (const key of [
      'orders', 'ordersTotalYer', 'ledgerEntries', 'ledgerSumYer',
      'variants', 'stockSum', 'users', 'commissionPercentBps',
      'migrations', 'storageFiles',
    ]) {
      expect(checks[key].match).toBe(true);
    }
    expect(checks.originalUntouched).toBe(true);
    expect(checks.encryptedSha256Matches).toBe(true);
    expect(await prisma.order.count()).toBe(ordersBefore);
    const leftover = await prisma.$queryRaw<{ v: number }[]>`
      SELECT COUNT(*)::int AS v FROM pg_database
      WHERE datname LIKE 'yemen_market_restore_drill_%'`;
    expect(Number(leftover[0].v)).toBe(0);
    const list = await http()
      .get('/admin/ops/backups')
      .set(bearer(ownerToken))
      .expect(200);
    expect(list.body.data.rto.lastRestoreDrillMinutes).not.toBeNull();
  });

  it('بصمة تالفة: الاستعادة تفشل صراحة والأصل ثابت وتنبيه داخلي يظهر', async () => {
    const run = await runBackupOk();
    const file = path.join(
      process.env.BACKUP_DIR as string,
      `${run.backupId}.ymbk.enc`,
    );
    const bytes = await fs.readFile(file);
    bytes[bytes.length - 20] ^= 0xff;
    await fs.writeFile(file, bytes);
    const ordersBefore = await prisma.order.count();
    const failed = await http()
      .post('/admin/ops/restore-drill')
      .set(bearer(ownerToken))
      .send({ backupId: run.backupId, reason: R })
      .expect(500);
    expect(failed.body.code).toBe('BACKUP_CHECKSUM_MISMATCH');
    expect(await prisma.order.count()).toBe(ordersBefore);
    const alerts = await http()
      .get('/admin/ops/alerts')
      .set(bearer(ownerToken))
      .expect(200);
    expect(
      alerts.body.data.alerts.some(
        (a: { alertKey: string; status: string }) =>
          a.alertKey === 'restore_drill_failed' && a.status === 'active',
      ),
    ).toBe(true);
  });

  it('مفتاح خاطئ: فك التشفير يفشل والأصل ثابت', async () => {
    const run = await runBackupOk();
    const originalKey = process.env.BACKUP_ENCRYPTION_KEY;
    process.env.BACKUP_ENCRYPTION_KEY =
      'demo-test-only-wrong-key-0123456789abcdef';
    try {
      const failed = await http()
        .post('/admin/ops/restore-drill')
        .set(bearer(ownerToken))
        .send({ backupId: run.backupId, reason: R })
        .expect(500);
      expect(failed.body.code).toBe('BACKUP_DECRYPT_FAILED');
    } finally {
      process.env.BACKUP_ENCRYPTION_KEY = originalKey;
    }
    const drillRows = await prisma.opsRestoreDrill.findMany();
    expect(drillRows[0].status).toBe('failed');
  });

  it('نسختان متزامنتان: واحدة تنجح والأخرى 409 بلا نسخة مكررة', async () => {
    ops.testHooks = { delayMs: 900 };
    const attempt = () =>
      http()
        .post('/admin/ops/backups/run')
        .set(bearer(ownerToken))
        .send({ reason: R });
    const [first, second] = await Promise.all([attempt(), attempt()]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    const succeeded = await prisma.opsBackupRun.count({
      where: { status: 'succeeded' },
    });
    expect(succeeded).toBe(1);
  });

  it('فشل نسخ بلا مفتاح: تشغيل فاشل مسجل وتنبيه، ثم نجاح يحل التنبيه', async () => {
    const originalKey = process.env.BACKUP_ENCRYPTION_KEY;
    delete process.env.BACKUP_ENCRYPTION_KEY;
    try {
      const failed = await http()
        .post('/admin/ops/backups/run')
        .set(bearer(ownerToken))
        .send({ reason: R })
        .expect(500);
      expect(failed.body.code).toBe('BACKUP_KEY_MISSING');
    } finally {
      process.env.BACKUP_ENCRYPTION_KEY = originalKey;
    }
    let alerts = await http()
      .get('/admin/ops/alerts')
      .set(bearer(ownerToken))
      .expect(200);
    expect(
      alerts.body.data.alerts.some(
        (a: { alertKey: string; status: string }) =>
          a.alertKey === 'backup_failed' && a.status === 'active',
      ),
    ).toBe(true);
    await runBackupOk();
    alerts = await http()
      .get('/admin/ops/alerts')
      .set(bearer(ownerToken))
      .expect(200);
    const backupFailed = alerts.body.data.alerts.find(
      (a: { alertKey: string }) => a.alertKey === 'backup_failed',
    );
    expect(backupFailed.status).toBe('resolved');
  });

  it('احتفاظ ودوران: إبقاء نسختين ولا حذف آخر صالحة، وجدولة من الواجهة بسبب وتدقيق', async () => {
    await http()
      .patch('/admin/ops/backup-schedule')
      .set(bearer(ownerToken))
      .send({ enabled: true, intervalHours: 24, retentionCount: 2, reason: R })
      .expect(200);
    await http()
      .patch('/admin/ops/backup-schedule')
      .set(bearer(ownerToken))
      .send({ retentionCount: 2 })
      .expect(400);
    await runBackupOk();
    await runBackupOk();
    const third = await runBackupOk();
    const names = await fs.readdir(process.env.BACKUP_DIR as string);
    const sidecars = names.filter((n) => n.endsWith('.json'));
    expect(sidecars).toHaveLength(2);
    expect(names).toContain(`${third.backupId}.ymbk.enc`);
    const list = await http()
      .get('/admin/ops/backups')
      .set(bearer(ownerToken))
      .expect(200);
    expect(list.body.data.schedule).toMatchObject({
      enabled: true,
      retentionCount: 2,
      source: 'database',
    });
  });

  it('مجدول مستحق ينفذ نسخة scheduled ولا يكررها قبل الاستحقاق', async () => {
    await http()
      .patch('/admin/ops/backup-schedule')
      .set(bearer(ownerToken))
      .send({ enabled: true, intervalHours: 1, retentionCount: 7, reason: R })
      .expect(200);
    const first = await ops.runDueScheduledBackup();
    expect(first).toEqual({ ran: true, reason: 'due' });
    const second = await ops.runDueScheduledBackup();
    expect(second).toEqual({ ran: false, reason: 'not_due' });
    const scheduled = await prisma.opsBackupRun.count({
      where: { kind: 'scheduled', status: 'succeeded' },
    });
    expect(scheduled).toBe(1);
    const heartbeat = await prisma.opsJobHeartbeat.findUnique({
      where: { jobKey: 'backup_scheduler' },
    });
    expect(heartbeat?.lastSucceededAt).not.toBeNull();
    expect(heartbeat?.nextDueAt).not.toBeNull();
  });

  it('تراكم Outbox ورسائل ميتة: تنبيهات داخلية بلا تكرار ثم حل عند التنظيف', async () => {
    const customer = await prisma.user.findUniqueOrThrow({
      where: { id: 'user-demo-customer' },
    }).catch(async () =>
      prisma.user.findFirstOrThrow({ where: { role: 'customer' } }),
    );
    const old = new Date(Date.now() - 60 * 60_000);
    await prisma.outboxEvent.createMany({
      data: [
        {
          id: randomUUID(), aggregateType: 'test', aggregateId: 'ops',
          eventType: 'ops.test', recipientUserId: customer.id,
          recipientRole: 'customer', dedupeKey: `ops-dead-${randomUUID()}`,
          payload: {}, status: 'dead', attempts: 5, deadAt: old,
          createdAt: old, updatedAt: old,
        },
        {
          id: randomUUID(), aggregateType: 'test', aggregateId: 'ops',
          eventType: 'ops.test', recipientUserId: customer.id,
          recipientRole: 'customer', dedupeKey: `ops-old-${randomUUID()}`,
          payload: {}, status: 'pending', attempts: 1,
          createdAt: old, updatedAt: old,
        },
      ],
    });
    await ops.evaluateAlerts();
    await ops.evaluateAlerts();
    const active = await prisma.opsAlert.findMany({
      where: { status: 'active' },
    });
    const keys = active.map((a) => a.alertKey);
    expect(keys).toContain('outbox_dead');
    expect(keys).toContain('outbox_backlog');
    expect(keys.filter((k) => k === 'outbox_dead')).toHaveLength(1);
    await prisma.outboxEvent.deleteMany({
      where: { aggregateType: 'test', aggregateId: 'ops' },
    });
    await ops.evaluateAlerts();
    const resolved = await prisma.opsAlert.findMany({
      where: { alertKey: { in: ['outbox_dead', 'outbox_backlog'] } },
    });
    expect(resolved.every((a) => a.status === 'resolved')).toBe(true);
  });

  it('كتابة جارية قبل النسخ تدخل الاستعادة، وكتابة بعدها لا تكسر مطابقة البيان', async () => {
    const variant = await prisma.productVariant.findFirstOrThrow();
    ops.testHooks = {
      onPhase: async (phase) => {
        if (phase !== 'before_dump') return;
        await prisma.productVariant.update({
          where: { id: variant.id },
          data: { stock: { increment: 7 } },
        });
      },
    };
    const run = await runBackupOk();
    ops.testHooks = {};
    await prisma.productVariant.update({
      where: { id: variant.id },
      data: { stock: { increment: 3 } },
    });
    const drill = await http()
      .post('/admin/ops/restore-drill')
      .set(bearer(ownerToken))
      .send({ backupId: run.backupId, reason: R })
      .expect(201);
    expect(drill.body.data.checks.stockSum.match).toBe(true);
    expect(drill.body.data.checks.ledgerSumYer.match).toBe(true);
  });

  it('سجلات منظمة منقّاة وبحث وتصدير CSV آمن من حقن الصيغ', async () => {
    structuredLog('warn', 'ops.test_secret', 'هاتف 770000001 ورمز Bearer abc.def', {
      token: 'should-not-appear',
      password: 'should-not-appear',
      note: 'postgresql://user:pass@host/db',
    }, { requestId: 'req-ops-test-1', operationId: 'op-1' });
    structuredLog('info', 'ops.test_formula', '=2+2 صيغة', {});
    const logs = await http()
      .get('/admin/ops/logs?q=ops.test_secret')
      .set(bearer(ownerToken))
      .expect(200);
    const body = JSON.stringify(logs.body);
    expect(body).not.toContain('should-not-appear');
    expect(body).not.toContain('770000001');
    expect(body).toContain('[redacted]');
    const byRequest = await http()
      .get('/admin/ops/logs?requestId=req-ops-test-1')
      .set(bearer(ownerToken))
      .expect(200);
    expect(byRequest.body.data.logs.length).toBeGreaterThanOrEqual(1);
    const exported = await http()
      .get('/admin/ops/logs/export?format=csv&q=ops.test_formula')
      .set(bearer(ownerToken))
      .expect(200);
    expect(exported.text).toContain("'=2+2");
    expect(exported.headers['cache-control']).toContain('no-store');
  });

  it('تحقق بيئة إنتاج: ضعيف وتجريبي وكوكيز وTLS تُرفض، وسليم يمر', () => {
    const weak = validateEnvironment({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://x',
      JWT_ACCESS_SECRET: 'dev-only-access-secret-change-me',
      AUTH_DEV_OTP_EXPOSE: 'true',
      SMS_PROVIDER: 'mock',
      ALLOW_REFERENCE_SEED: 'true',
      COOKIE_SECURE: 'false',
    } as NodeJS.ProcessEnv);
    const codes = weak.map((i) => i.code);
    expect(codes).toContain('WEAK_OR_DEFAULT_SECRET');
    expect(codes).toContain('DEV_OTP_EXPOSED');
    expect(codes).toContain('SMS_PROVIDER_NOT_REAL');
    expect(codes).toContain('REFERENCE_SEED_ALLOWED');
    expect(codes).toContain('COOKIE_NOT_SECURE');
    expect(codes).toContain('TLS_MODE_NOT_EXPLICIT');
    expect(codes).toContain('BACKUP_SCHEDULE_DISABLED');
    expect(() =>
      assertProductionEnvironment({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://x',
      } as NodeJS.ProcessEnv),
    ).toThrow(/Production environment refused/);

    const strong = (seed: string) =>
      `${seed}-A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6`;
    const ok = validateEnvironment({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://x',
      JWT_ACCESS_SECRET: strong('access'),
      JWT_REFRESH_SECRET: strong('refresh'),
      PRODUCT_IMAGE_SIGNING_SECRET: strong('image'),
      PAYMENT_RECEIPT_SIGNING_SECRET: strong('receipt'),
      EVIDENCE_SIGNING_SECRET: strong('evidence'),
      SUPPORT_SIGNING_SECRET: strong('support'),
      DELIVERY_OTP_SECRET: strong('delivery'),
      RETURN_PICKUP_CODE_SECRET: strong('pickup'),
      BACKUP_ENCRYPTION_KEY: strong('backup'),
      AUTH_DEV_OTP_EXPOSE: 'false',
      SMS_PROVIDER: 'contracted-provider',
      ALLOW_REFERENCE_SEED: 'false',
      COOKIE_SECURE: 'true',
      TLS_TERMINATION: 'proxy',
      TRUST_PROXY: 'true',
      APP_BASE_URL: 'https://example.invalid',
      ADMIN_BASE_URL: 'https://admin.example.invalid',
      BACKUP_SCHEDULE_ENABLED: 'true',
    } as NodeJS.ProcessEnv);
    expect(ok).toEqual([]);
  });

  it('توقف تخزين: مكوّن الصحة down صراحة ثم يعود بعد الإصلاح', async () => {
    const original = process.env.PRODUCT_IMAGE_STORAGE_DIR;
    const filePath = path.join(
      process.env.BACKUP_DIR as string,
      'not-a-directory',
    );
    await fs.writeFile(filePath, 'x');
    process.env.PRODUCT_IMAGE_STORAGE_DIR = filePath;
    try {
      const health = await ops.deepHealth();
      const component = health.components.find(
        (c) => c.key === 'storage:product-images',
      );
      expect(component?.status).toBe('down');
    } finally {
      process.env.PRODUCT_IMAGE_STORAGE_DIR = original;
    }
    const health = await ops.deepHealth();
    expect(
      health.components.find((c) => c.key === 'storage:product-images')?.status,
    ).toBe('ok');
  });

  it('أخطاء خادم متكررة تولّد تنبيهاً داخلياً واحداً', async () => {
    for (let i = 0; i < 5; i++) recordRequest('/ops-test-error', 500, 10);
    await ops.evaluateAlerts();
    const alerts = await prisma.opsAlert.findMany({
      where: { alertKey: 'repeated_server_errors', status: 'active' },
    });
    expect(alerts).toHaveLength(1);
    const ack = await http()
      .post(`/admin/ops/alerts/${alerts[0].id}/acknowledge`)
      .set(bearer(ownerToken))
      .send({ reason: R })
      .expect(201);
    expect(ack.body.data.acknowledgedAt).toBeTruthy();
  });
});
