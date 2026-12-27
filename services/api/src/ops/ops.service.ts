import { HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from 'pg';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  BACKUP_ID_RE,
  BackupSidecar,
  STORAGE_DIRS,
  applyRetention,
  backupRoot,
  cleanDatabaseUrl,
  databaseNameOf,
  decryptFile,
  encryptFile,
  listBackupSidecars,
  listStorageFiles,
  loadBackupKey,
  pgBinary,
  projectRoot,
  runCommand,
  sha256File,
  storageDirPath,
  withDatabaseName,
} from './backup-core';
import { validateEnvironment } from './env-validation';
import {
  csvCell,
  newOperationId,
  processMetrics,
  sanitizeText,
  sanitizeValue,
  searchLogs,
  structuredLog,
} from './log-sanitize';

/**
 * الدفعة 26: جاهزية تشغيل ونسخ ومراقبة محلية.
 * - نسخ مشفر محلي مجدول/يدوي بقفل منع تزامن وبصمات وبيان
 *   واحتفاظ آمن، واستعادة تجريبية معزولة بمطابقة مال/دفتر/
 *   مخزون/طلبات/ملفات. لا رفع خارج الخادم ولا مراقبة خارجية.
 * - صحة عميقة ومقاييس وتنبيهات داخلية وسجلات منظمة منقّاة.
 * - Redis/BullMQ غير موجودين في المشروع فعلياً (لا اعتماديات
 *   ولا كود ولا عملية) فلا يُراقبان ولا يُخترع وجودهما؛ الطابور
 *   الفعلي هو Transactional Outbox والمؤقّتات القائمة.
 */

const bad = (code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) =>
  bilingualError(status, code, ar, en);

export interface BackupScheduleSettings {
  enabled: boolean;
  intervalHours: number;
  retentionCount: number;
  source: 'database' | 'environment';
}

interface SnapshotCounts {
  orders: number;
  ordersTotalYer: number;
  ledgerEntries: number;
  ledgerSumYer: number;
  variants: number;
  stockSum: number;
  users: number;
  commissionPercentBps: number | null;
  migrations: number;
}

type ComponentStatus = 'ok' | 'degraded' | 'down' | 'not_configured';

interface HealthComponent {
  key: string;
  titleAr: string;
  status: ComponentStatus;
  checkedAt: string;
  latencyMs: number | null;
  detailAr: string;
  metrics: Record<string, unknown>;
}

const SCHEDULE_KEY = 'ops.backup.schedule';

@Injectable()
export class OpsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OpsService.name);
  private schedulerTimer: NodeJS.Timeout | null = null;
  private backupInFlight = false;
  /** خطاف اختبار فقط: تأخير/حقن عند مراحل النسخ (لا يُضبط إنتاجياً). */
  testHooks: {
    delayMs?: number;
    onPhase?: (phase: string) => void | Promise<void>;
  } = {};

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      const demo = await this.demoDataCounts();
      const total = Object.values(demo).reduce((a, b) => a + b, 0);
      if (total > 0) {
        throw new Error(
          `Production environment refused: DEMO_SEED_DATA_PRESENT(${Object.entries(demo)
            .filter(([, n]) => n > 0)
            .map(([k, n]) => `${k}=${n}`)
            .join(',')})`,
        );
      }
    }
    if (process.env.NODE_ENV === 'test') return;
    // مجدول محلي: فحص استحقاق كل دقيقة، والتنفيذ عند الاستحقاق
    // فقط. الإعداد من قاعدة البيانات (واجهة المالك) أو البيئة.
    this.schedulerTimer = setInterval(() => {
      void this.runDueScheduledBackup().catch((error: unknown) => {
        this.logger.warn(
          `scheduled backup check deferred: ${sanitizeText(error instanceof Error ? error.message : 'unknown')}`,
        );
      });
    }, 60_000);
    this.schedulerTimer.unref();
    void this.runDueScheduledBackup().catch(() => undefined);
  }

  onModuleDestroy(): void {
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
  }

  // ---------- إعدادات جدولة النسخ ----------

  async backupSchedule(): Promise<BackupScheduleSettings> {
    const envSettings: BackupScheduleSettings = {
      enabled: process.env.BACKUP_SCHEDULE_ENABLED === 'true',
      intervalHours: clampNumber(process.env.BACKUP_INTERVAL_HOURS, 24, 1, 24 * 30),
      retentionCount: Math.round(
        clampNumber(process.env.BACKUP_RETENTION_COUNT, 7, 1, 90),
      ),
      source: 'environment',
    };
    try {
      const row = await this.prisma.systemMetadata.findUnique({
        where: { key: SCHEDULE_KEY },
      });
      if (!row) return envSettings;
      const parsed = JSON.parse(row.value) as Partial<BackupScheduleSettings>;
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : envSettings.enabled,
        intervalHours: clampNumber(parsed.intervalHours, envSettings.intervalHours, 1, 24 * 30),
        retentionCount: Math.round(
          clampNumber(parsed.retentionCount, envSettings.retentionCount, 1, 90),
        ),
        source: 'database',
      };
    } catch {
      return envSettings;
    }
  }

  async updateBackupSchedule(actor: AuthPrincipal, body: unknown) {
    const raw = asRecord(body);
    rejectUnknown(raw, ['enabled', 'intervalHours', 'retentionCount', 'reason']);
    const reason = requiredReason(raw.reason);
    const current = await this.backupSchedule();
    const next: BackupScheduleSettings = {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : current.enabled,
      intervalHours: clampNumber(raw.intervalHours, current.intervalHours, 1, 24 * 30),
      retentionCount: Math.round(
        clampNumber(raw.retentionCount, current.retentionCount, 1, 90),
      ),
      source: 'database',
    };
    await this.prisma.systemMetadata.upsert({
      where: { key: SCHEDULE_KEY },
      create: { key: SCHEDULE_KEY, value: JSON.stringify(next) },
      update: { value: JSON.stringify(next) },
    });
    await this.audit('backup_schedule_updated', actor, 'backup_schedule', 'local', reason, {
      enabled: next.enabled,
      intervalHours: next.intervalHours,
      retentionCount: next.retentionCount,
    });
    structuredLog('info', 'ops.backup_schedule_updated', 'حُدّثت جدولة النسخ المحلي', {
      enabled: next.enabled,
      intervalHours: next.intervalHours,
      retentionCount: next.retentionCount,
    });
    return { ...next, noteAr: 'جدولة محلية على هذا الخادم فقط؛ ليست نسخاً خارج الخادم' };
  }

  /** تنفيذ النسخة المجدولة إن استحقت؛ يُستدعى من المؤقّت والاختبارات. */
  async runDueScheduledBackup(now = new Date()): Promise<{ ran: boolean; reason: string }> {
    const settings = await this.backupSchedule();
    if (!settings.enabled) return { ran: false, reason: 'disabled' };
    const last = await this.prisma.opsBackupRun.findFirst({
      where: { status: 'succeeded' },
      orderBy: { startedAt: 'desc' },
    });
    const dueAt = last
      ? new Date(last.startedAt.getTime() + settings.intervalHours * 3_600_000)
      : now;
    await this.heartbeat('backup_scheduler', { nextDueAt: dueAt });
    if (now < dueAt) return { ran: false, reason: 'not_due' };
    await this.runBackup({
      kind: 'scheduled',
      actor: null,
      reason: 'نسخة مجدولة محلية تلقائية',
    });
    return { ran: true, reason: 'due' };
  }

  private async heartbeat(
    jobKey: string,
    fields: {
      started?: boolean;
      succeeded?: boolean;
      failedCode?: string;
      nextDueAt?: Date;
    },
  ): Promise<void> {
    const now = new Date();
    await this.prisma.opsJobHeartbeat
      .upsert({
        where: { jobKey },
        create: {
          jobKey,
          lastStartedAt: fields.started ? now : null,
          lastSucceededAt: fields.succeeded ? now : null,
          lastFailedAt: fields.failedCode ? now : null,
          lastErrorCode: fields.failedCode ?? null,
          nextDueAt: fields.nextDueAt ?? null,
        },
        update: {
          ...(fields.started ? { lastStartedAt: now } : {}),
          ...(fields.succeeded ? { lastSucceededAt: now, lastErrorCode: null } : {}),
          ...(fields.failedCode
            ? { lastFailedAt: now, lastErrorCode: fields.failedCode }
            : {}),
          ...(fields.nextDueAt ? { nextDueAt: fields.nextDueAt } : {}),
        },
      })
      .catch(() => undefined);
  }

  private async audit(
    action: string,
    actor: AuthPrincipal | null,
    entityType: string,
    entityId: string,
    reason: string | null,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await this.prisma.opsAuditLog
      .create({
        data: {
          id: randomUUID(),
          action,
          actorUserId: actor?.userId ?? null,
          actorRole: actor ? actor.adminRole ?? actor.role : 'system',
          entityType,
          entityId,
          reason,
          metadata: sanitizeValue(metadata) as object,
        },
      })
      .catch(() => undefined);
  }

  // ---------- لقطة مطابقة ----------

  private async snapshotCounts(
    client: Client | null = null,
  ): Promise<SnapshotCounts> {
    if (client) {
      const one = async (sql: string): Promise<number> => {
        const { rows } = await client.query<{ v: string | number | null }>(sql);
        return Number(rows[0]?.v ?? 0);
      };
      const commission = await client.query<{ v: number | null }>(
        `SELECT percent_bps AS v FROM commission_rules
         WHERE seller_id IS NULL AND is_active ORDER BY effective_from DESC LIMIT 1`,
      );
      return {
        orders: await one('SELECT COUNT(*)::int AS v FROM orders'),
        ordersTotalYer: await one('SELECT COALESCE(SUM(total_yer),0)::bigint AS v FROM orders'),
        ledgerEntries: await one('SELECT COUNT(*)::int AS v FROM financial_ledger_entries'),
        ledgerSumYer: await one('SELECT COALESCE(SUM(amount_yer),0)::bigint AS v FROM financial_ledger_entries'),
        variants: await one('SELECT COUNT(*)::int AS v FROM product_variants'),
        stockSum: await one('SELECT COALESCE(SUM(stock),0)::bigint AS v FROM product_variants'),
        users: await one('SELECT COUNT(*)::int AS v FROM users'),
        commissionPercentBps: commission.rows[0]?.v ?? null,
        migrations: await one(
          "SELECT COUNT(*)::int AS v FROM _prisma_migrations WHERE finished_at IS NOT NULL",
        ),
      };
    }
    const [orders, ledger, variants, users, commission, migrations] =
      await Promise.all([
        this.prisma.order.aggregate({ _count: { _all: true }, _sum: { totalYer: true } }),
        this.prisma.financialLedgerEntry.aggregate({
          _count: { _all: true },
          _sum: { amountYer: true },
        }),
        this.prisma.productVariant.aggregate({
          _count: { _all: true },
          _sum: { stock: true },
        }),
        this.prisma.user.count(),
        this.prisma.commissionRule.findFirst({
          where: { sellerId: null, isActive: true },
          orderBy: { effectiveFrom: 'desc' },
        }),
        this.prisma.$queryRaw<{ v: number }[]>`
          SELECT COUNT(*)::int AS v FROM _prisma_migrations
          WHERE finished_at IS NOT NULL`,
      ]);
    return {
      orders: orders._count._all,
      ordersTotalYer: orders._sum.totalYer ?? 0,
      ledgerEntries: ledger._count._all,
      ledgerSumYer: ledger._sum.amountYer ?? 0,
      variants: variants._count._all,
      stockSum: variants._sum.stock ?? 0,
      users,
      commissionPercentBps: commission?.percentBps ?? null,
      migrations: Number(migrations[0]?.v ?? 0),
    };
  }

  async demoDataCounts(): Promise<Record<string, number>> {
    const [users, sellers, products, feeRules, sampleDistricts, coupons] =
      await Promise.all([
        this.prisma.user.count({ where: { isDemo: true } }),
        this.prisma.seller.count({ where: { isDemo: true } }),
        this.prisma.product.count({ where: { isDemo: true } }),
        this.prisma.deliveryFeeRule.count({ where: { isDemo: true } }),
        this.prisma.district.count({ where: { isSample: true } }),
        this.prisma.coupon.count({ where: { isDemo: true } }),
      ]);
    return { users, sellers, products, feeRules, sampleDistricts, coupons };
  }

  // ---------- النسخ الاحتياطي المحلي المشفر ----------

  async runBackup(input: {
    kind: 'manual' | 'scheduled' | 'pre_migration';
    actor: AuthPrincipal | null;
    reason: string;
  }) {
    if (this.backupInFlight) {
      throw bad(
        'BACKUP_IN_PROGRESS',
        'نسخة احتياطية جارية الآن؛ انتظر اكتمالها',
        'A backup is already in progress',
        HttpStatus.CONFLICT,
      );
    }
    const operationId = newOperationId();
    const root = backupRoot();
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    // قفل ملف ذري يمنع نسختين متزامنتين عبر العمليات أيضاً.
    const lockPath = path.join(root, '.backup.lock');
    let lockHandle;
    try {
      lockHandle = await fs.open(lockPath, 'wx', 0o600);
      await lockHandle.writeFile(String(process.pid));
    } catch {
      throw bad(
        'BACKUP_IN_PROGRESS',
        'نسخة احتياطية جارية الآن (قفل ملف)؛ انتظر اكتمالها',
        'A backup is already in progress (file lock)',
        HttpStatus.CONFLICT,
      );
    }
    this.backupInFlight = true;
    const startedAt = new Date();
    const run = await this.prisma.opsBackupRun.create({
      data: {
        id: randomUUID(),
        kind: input.kind,
        status: 'running',
        actorUserId: input.actor?.userId ?? null,
        actorRole: input.actor ? input.actor.adminRole ?? input.actor.role : 'system',
        reason: input.reason,
        startedAt,
      },
    });
    await this.heartbeat('backup_scheduler', { started: true });
    const stamp = startedAt.toISOString().replace(/[-:]/g, '').replace(/\..+/, 'Z');
    const backupId = `ym-backup-${stamp}-${randomBytes(4).toString('hex')}`;
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-backup-'));
    try {
      const keyInfo = loadBackupKey();
      const sourceUrl = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
      if (!sourceUrl) {
        throw Object.assign(new Error('DATABASE_URL is required for backup'), {
          code: 'BACKUP_DATABASE_URL_MISSING',
        });
      }
      const databaseName = databaseNameOf(sourceUrl);
      if (this.testHooks.delayMs) {
        await new Promise((r) => setTimeout(r, this.testHooks.delayMs));
      }
      await this.testHooks.onPhase?.('before_dump');
      const dumpPath = path.join(workDir, 'database.dump');
      await runCommand(pgBinary('pg_dump'), [
        '--format=custom',
        '--no-owner',
        '--no-privileges',
        `--file=${dumpPath}`,
        cleanDatabaseUrl(sourceUrl),
      ]);
      await this.testHooks.onPhase?.('after_dump');

      // تخزين خاص: صور وإيصالات وأدلة ودعم وتصديرات حساب.
      const storageStage = path.join(workDir, 'storage');
      const storageFiles = [];
      for (const spec of STORAGE_DIRS) {
        const source = storageDirPath(spec);
        const target = path.join(storageStage, spec.name);
        await fs.mkdir(target, { recursive: true, mode: 0o700 });
        const files = await listStorageFiles(source, spec.name);
        storageFiles.push(...files);
        for (const file of files) {
          const dest = path.join(target, file.relativePath);
          await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
          await fs.copyFile(path.join(source, file.relativePath), dest);
        }
      }
      const storageTar = path.join(workDir, 'storage.tar.gz');
      await runCommand('tar', ['-czf', storageTar, '-C', workDir, 'storage']);

      const snapshot = await this.snapshotCounts();
      const manifest = {
        format: 'yemen-market-backup-manifest-v1',
        backupId,
        createdAt: startedAt.toISOString(),
        kind: input.kind,
        databaseName,
        keyId: keyInfo.keyId,
        isDemoKey: keyInfo.isDemoKey,
        noteAr: keyInfo.isDemoKey
          ? 'مفتاح تشفير تجريبي موسوم من البيئة — نسخ محلي فقط، ليس تشفير إنتاج ولا نسخاً خارج الخادم'
          : 'نسخ محلي مشفر — ليس بديلاً عن نسخ مشفر خارج الخادم',
        database: {
          file: 'database.dump',
          sha256: await sha256File(dumpPath),
          sizeBytes: (await fs.stat(dumpPath)).size,
        },
        storage: {
          file: 'storage.tar.gz',
          sha256: await sha256File(storageTar),
          sizeBytes: (await fs.stat(storageTar)).size,
          areas: STORAGE_DIRS.map((s) => s.name),
          files: storageFiles,
        },
        snapshot,
      };
      await fs.writeFile(
        path.join(workDir, 'manifest.json'),
        JSON.stringify(manifest, null, 2),
        { mode: 0o600 },
      );
      const bundleTar = path.join(workDir, 'bundle.tar.gz');
      await runCommand('tar', [
        '-czf', bundleTar, '-C', workDir,
        'database.dump', 'storage.tar.gz', 'manifest.json',
      ]);
      const encryptedPath = path.join(root, `${backupId}.ymbk.enc`);
      const encryptedTmp = `${encryptedPath}.tmp-${randomUUID()}`;
      await encryptFile(bundleTar, encryptedTmp, keyInfo.key);
      await fs.rename(encryptedTmp, encryptedPath);
      await fs.chmod(encryptedPath, 0o600);

      // تحقق كامل بعد الكتابة: فك وبصمات داخلية قبل إعلان النجاح.
      const verifiedManifest = await this.decryptAndVerify(
        encryptedPath,
        keyInfo.key,
        workDir,
      );
      if (verifiedManifest.backupId !== backupId) {
        throw Object.assign(new Error('Backup manifest id mismatch'), {
          code: 'BACKUP_VERIFY_FAILED',
        });
      }
      const stat = await fs.stat(encryptedPath);
      const sha256 = await sha256File(encryptedPath);
      const sidecar: BackupSidecar = {
        format: 'yemen-market-backup-v1',
        backupId,
        createdAt: startedAt.toISOString(),
        kind: input.kind,
        databaseName,
        sha256,
        sizeBytes: stat.size,
        keyId: keyInfo.keyId,
        isDemoKey: keyInfo.isDemoKey,
        verified: true,
        noteAr: manifest.noteAr,
      };
      await fs.writeFile(
        path.join(root, `${backupId}.json`),
        JSON.stringify(sidecar, null, 2),
        { mode: 0o600 },
      );
      const settings = await this.backupSchedule();
      const retentionDeleted = await applyRetention(root, settings.retentionCount);
      const finishedAt = new Date();
      const saved = await this.prisma.opsBackupRun.update({
        where: { id: run.id },
        data: {
          status: 'succeeded',
          backupId,
          databaseName,
          sha256,
          sizeBytes: BigInt(stat.size),
          storageFileCount: storageFiles.length,
          storageBytes: BigInt(
            storageFiles.reduce((a, f) => a + f.sizeBytes, 0),
          ),
          keyId: keyInfo.keyId,
          isDemoKey: keyInfo.isDemoKey,
          verified: true,
          retentionDeleted,
          finishedAt,
        },
      });
      await this.heartbeat('backup_scheduler', {
        succeeded: true,
        nextDueAt: new Date(
          startedAt.getTime() + settings.intervalHours * 3_600_000,
        ),
      });
      await this.audit('backup_succeeded', input.actor, 'backup', backupId, input.reason, {
        kind: input.kind,
        sizeBytes: stat.size,
        storageFileCount: storageFiles.length,
        isDemoKey: keyInfo.isDemoKey,
        retentionDeleted,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
      });
      structuredLog('info', 'ops.backup_succeeded', 'اكتملت نسخة محلية مشفرة موثقة', {
        backupId,
        kind: input.kind,
        sizeBytes: stat.size,
        isDemoKey: keyInfo.isDemoKey,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
      }, { operationId });
      await this.evaluateAlerts().catch(() => undefined);
      return this.presentBackupRun(saved);
    } catch (error) {
      const code =
        (error as { code?: string }).code ?? 'BACKUP_FAILED';
      const message = sanitizeText(
        error instanceof Error ? error.message : 'backup failed',
      );
      await this.prisma.opsBackupRun
        .update({
          where: { id: run.id },
          data: {
            status: 'failed',
            errorCode: code,
            errorMessage: message,
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);
      await this.heartbeat('backup_scheduler', { failedCode: code });
      await this.audit('backup_failed', input.actor, 'backup', backupId, input.reason, {
        kind: input.kind,
        errorCode: code,
      });
      structuredLog('error', 'ops.backup_failed', 'فشلت النسخة المحلية', {
        kind: input.kind,
        errorCode: code,
      }, { operationId });
      await this.evaluateAlerts().catch(() => undefined);
      throw bad(
        code,
        'فشلت النسخة الاحتياطية المحلية؛ راجع تنبيهات التشغيل',
        'Local backup failed; check operations alerts',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    } finally {
      this.backupInFlight = false;
      await lockHandle.close().catch(() => undefined);
      await fs.unlink(lockPath).catch(() => undefined);
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** فك تشفير وتحقق بصمات البيان الداخلية؛ يعيد البيان. */
  private async decryptAndVerify(
    encryptedPath: string,
    key: Buffer,
    workDir: string,
  ): Promise<{
    backupId: string;
    databaseName: string;
    isDemoKey: boolean;
    database: { sha256: string };
    storage: {
      sha256: string;
      files: { area: string; relativePath: string; sha256: string; sizeBytes: number }[];
    };
    snapshot: SnapshotCounts;
  }> {
    const bundleTar = path.join(workDir, `verify-${randomUUID()}.tar.gz`);
    await decryptFile(encryptedPath, bundleTar, key);
    const extractDir = path.join(workDir, `extract-${randomUUID()}`);
    await fs.mkdir(extractDir, { recursive: true, mode: 0o700 });
    await runCommand('tar', ['-xzf', bundleTar, '-C', extractDir]);
    const manifest = JSON.parse(
      await fs.readFile(path.join(extractDir, 'manifest.json'), 'utf8'),
    );
    const dumpSha = await sha256File(path.join(extractDir, 'database.dump'));
    const storageSha = await sha256File(path.join(extractDir, 'storage.tar.gz'));
    if (dumpSha !== manifest.database?.sha256 || storageSha !== manifest.storage?.sha256) {
      throw Object.assign(new Error('Backup inner checksum mismatch'), {
        code: 'BACKUP_CHECKSUM_MISMATCH',
      });
    }
    // إبقاء مسار الاستخراج في البيان المرجع للاستعادة.
    manifest.__extractDir = extractDir;
    return manifest;
  }

  async listBackups() {
    const root = backupRoot();
    const [sidecars, runs, drills, settings] = await Promise.all([
      listBackupSidecars(root),
      this.prisma.opsBackupRun.findMany({
        orderBy: { startedAt: 'desc' },
        take: 30,
      }),
      this.prisma.opsRestoreDrill.findMany({
        orderBy: { startedAt: 'desc' },
        take: 10,
      }),
      this.backupSchedule(),
    ]);
    const lastSuccess = runs.find((r) => r.status === 'succeeded');
    const lastDrill = drills.find((d) => d.status === 'succeeded');
    const now = Date.now();
    return {
      schedule: settings,
      storageNoteAr:
        'نسخ محلية مشفرة على هذا الخادم بمفتاح بيئة (تجريبي موسوم حالياً) — ليست بديلاً عن نسخ مشفر خارج الخادم ولا رفع خارجي مدّعى',
      rpo: {
        targetHours: clampNumber(process.env.BACKUP_RPO_TARGET_HOURS, 24, 1, 24 * 30),
        lastSuccessfulBackupAt: lastSuccess?.finishedAt?.toISOString() ?? null,
        ageHours: lastSuccess?.finishedAt
          ? Math.round(((now - lastSuccess.finishedAt.getTime()) / 3_600_000) * 100) / 100
          : null,
      },
      rto: {
        targetMinutes: clampNumber(process.env.BACKUP_RTO_TARGET_MINUTES, 60, 1, 24 * 60),
        lastRestoreDrillMinutes:
          lastDrill?.finishedAt
            ? Math.round(
                ((lastDrill.finishedAt.getTime() - lastDrill.startedAt.getTime()) / 60_000) * 100,
              ) / 100
            : null,
        lastBackupDurationSeconds:
          lastSuccess?.finishedAt
            ? Math.round(
                (lastSuccess.finishedAt.getTime() - lastSuccess.startedAt.getTime()) / 1000,
              )
            : null,
      },
      backups: sidecars.map((s) => ({
        backupId: s.backupId,
        createdAt: s.createdAt,
        kind: s.kind,
        databaseName: s.databaseName,
        sha256: s.sha256,
        sizeBytes: s.sizeBytes,
        keyId: s.keyId,
        isDemoKey: s.isDemoKey,
        verified: s.verified,
        noteAr: s.noteAr,
      })),
      runs: runs.map((r) => this.presentBackupRun(r)),
      restoreDrills: drills.map((d) => this.presentDrill(d)),
    };
  }

  private presentBackupRun(r: {
    id: string; kind: string; status: string; backupId: string | null;
    reason: string | null; databaseName: string | null; sha256: string | null;
    sizeBytes: bigint | null; storageFileCount: number | null;
    storageBytes: bigint | null; keyId: string | null; isDemoKey: boolean;
    verified: boolean; retentionDeleted: number; errorCode: string | null;
    startedAt: Date; finishedAt: Date | null;
  }) {
    return {
      id: r.id,
      kind: r.kind,
      status: r.status,
      backupId: r.backupId,
      reason: r.reason,
      databaseName: r.databaseName,
      sha256: r.sha256,
      sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes),
      storageFileCount: r.storageFileCount,
      storageBytes: r.storageBytes === null ? null : Number(r.storageBytes),
      keyId: r.keyId,
      isDemoKey: r.isDemoKey,
      verified: r.verified,
      retentionDeleted: r.retentionDeleted,
      errorCode: r.errorCode,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      durationSeconds: r.finishedAt
        ? Math.round((r.finishedAt.getTime() - r.startedAt.getTime()) / 1000)
        : null,
    };
  }

  private presentDrill(d: {
    id: string; backupId: string; status: string; reason: string | null;
    targetDatabase: string | null; checks: unknown; errorCode: string | null;
    startedAt: Date; finishedAt: Date | null;
  }) {
    return {
      id: d.id,
      backupId: d.backupId,
      status: d.status,
      reason: d.reason,
      targetDatabase: d.targetDatabase,
      checks: d.checks,
      errorCode: d.errorCode,
      startedAt: d.startedAt.toISOString(),
      finishedAt: d.finishedAt?.toISOString() ?? null,
      durationSeconds: d.finishedAt
        ? Math.round((d.finishedAt.getTime() - d.startedAt.getTime()) / 1000)
        : null,
    };
  }

  // ---------- استعادة تجريبية معزولة ----------

  async runRestoreDrill(actor: AuthPrincipal, body: unknown) {
    const raw = asRecord(body);
    rejectUnknown(raw, ['backupId', 'reason']);
    const reason = requiredReason(raw.reason);
    const backupId = typeof raw.backupId === 'string' ? raw.backupId.trim() : '';
    if (!BACKUP_ID_RE.test(backupId)) {
      throw bad('INVALID_BACKUP_ID', 'معرف النسخة غير صالح', 'Invalid backup id');
    }
    const operationId = newOperationId();
    const root = backupRoot();
    const encryptedPath = path.join(root, `${backupId}.ymbk.enc`);
    const sidecarPath = path.join(root, `${backupId}.json`);
    let sidecar: BackupSidecar;
    try {
      sidecar = JSON.parse(await fs.readFile(sidecarPath, 'utf8')) as BackupSidecar;
      await fs.access(encryptedPath);
    } catch {
      throw bad('BACKUP_NOT_FOUND', 'النسخة غير موجودة محلياً', 'Backup not found locally', HttpStatus.NOT_FOUND);
    }
    const drill = await this.prisma.opsRestoreDrill.create({
      data: {
        id: randomUUID(),
        backupId,
        status: 'running',
        actorUserId: actor.userId,
        actorRole: actor.adminRole ?? actor.role,
        reason,
      },
    });
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-restore-'));
    const targetDatabase = `yemen_market_restore_drill_${Date.now().toString(36)}`;
    const sourceUrl = process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '';
    const checks: Record<string, unknown> = {};
    let targetCreated = false;
    try {
      // بصمة الملف المشفر قبل أي فك: التلاعب يُكشف هنا.
      const actualSha = await sha256File(encryptedPath);
      checks.encryptedSha256Matches = actualSha === sidecar.sha256;
      if (!checks.encryptedSha256Matches) {
        throw Object.assign(new Error('Encrypted backup checksum mismatch'), {
          code: 'BACKUP_CHECKSUM_MISMATCH',
        });
      }
      const keyInfo = loadBackupKey();
      checks.keyIdMatches = keyInfo.keyId === sidecar.keyId;
      const manifest = (await this.decryptAndVerify(
        encryptedPath,
        keyInfo.key,
        workDir,
      )) as Awaited<ReturnType<OpsService['decryptAndVerify']>> & {
        __extractDir: string;
      };
      checks.innerChecksumsMatch = true;
      checks.isDemoKey = manifest.isDemoKey;

      const beforeOriginal = await this.snapshotCounts();
      if (!sourceUrl) {
        throw Object.assign(new Error('DATABASE_URL is required for restore drill'), {
          code: 'RESTORE_DATABASE_URL_MISSING',
        });
      }
      if (databaseNameOf(sourceUrl) === targetDatabase) {
        throw Object.assign(new Error('Restore target must differ from source'), {
          code: 'RESTORE_TARGET_IS_SOURCE',
        });
      }
      const admin = new Client({
        connectionString: withDatabaseName(sourceUrl, 'postgres'),
      });
      await admin.connect();
      try {
        const owner = new URL(sourceUrl).username;
        await admin.query(
          `CREATE DATABASE "${targetDatabase}" OWNER "${owner}"`,
        );
        targetCreated = true;
      } finally {
        await admin.end();
      }
      await this.prisma.opsRestoreDrill.update({
        where: { id: drill.id },
        data: { targetDatabase },
      });
      await runCommand(pgBinary('pg_restore'), [
        '--no-owner',
        '--no-privileges',
        `--dbname=${withDatabaseName(sourceUrl, targetDatabase)}`,
        path.join(manifest.__extractDir, 'database.dump'),
      ]);
      checks.databaseRestored = true;

      const target = new Client({
        connectionString: withDatabaseName(sourceUrl, targetDatabase),
      });
      await target.connect();
      let restored: SnapshotCounts;
      try {
        restored = await this.snapshotCounts(target);
      } finally {
        await target.end();
      }
      const expected = manifest.snapshot;
      const compare = (key: keyof SnapshotCounts) => ({
        expected: expected[key],
        restored: restored[key],
        match: expected[key] === restored[key],
      });
      checks.orders = compare('orders');
      checks.ordersTotalYer = compare('ordersTotalYer');
      checks.ledgerEntries = compare('ledgerEntries');
      checks.ledgerSumYer = compare('ledgerSumYer');
      checks.variants = compare('variants');
      checks.stockSum = compare('stockSum');
      checks.users = compare('users');
      checks.commissionPercentBps = compare('commissionPercentBps');
      checks.migrations = compare('migrations');

      // تخزين معزول: استخراج ومطابقة بصمة كل ملف في البيان.
      const storageTarget = path.join(workDir, 'restored-storage');
      await fs.mkdir(storageTarget, { recursive: true, mode: 0o700 });
      await runCommand('tar', [
        '-xzf',
        path.join(manifest.__extractDir, 'storage.tar.gz'),
        '-C',
        storageTarget,
      ]);
      let storageMatched = 0;
      for (const file of manifest.storage.files) {
        const restoredFile = path.join(
          storageTarget,
          'storage',
          file.area,
          file.relativePath,
        );
        const sha = await sha256File(restoredFile).catch(() => null);
        if (sha === file.sha256) storageMatched++;
      }
      checks.storageFiles = {
        expected: manifest.storage.files.length,
        matched: storageMatched,
        match: storageMatched === manifest.storage.files.length,
      };

      const afterOriginal = await this.snapshotCounts();
      // الأصل لم يُمس: عدّادات الأعمال كما قبل التمرين (سجلات
      // التمرين/التدقيق نفسها خارج لقطة الأعمال).
      checks.originalUntouched =
        beforeOriginal.orders === afterOriginal.orders &&
        beforeOriginal.ledgerEntries === afterOriginal.ledgerEntries &&
        beforeOriginal.stockSum === afterOriginal.stockSum &&
        beforeOriginal.users === afterOriginal.users;

      const allMatch = [
        checks.orders, checks.ordersTotalYer, checks.ledgerEntries,
        checks.ledgerSumYer, checks.variants, checks.stockSum,
        checks.users, checks.commissionPercentBps, checks.migrations,
        checks.storageFiles,
      ].every((c) => (c as { match: boolean }).match);
      if (!allMatch || !checks.originalUntouched) {
        throw Object.assign(new Error('Restore drill reconciliation mismatch'), {
          code: 'RESTORE_RECONCILIATION_MISMATCH',
        });
      }
      const finishedAt = new Date();
      const saved = await this.prisma.opsRestoreDrill.update({
        where: { id: drill.id },
        data: {
          status: 'succeeded',
          checks: sanitizeValue(checks) as object,
          finishedAt,
        },
      });
      await this.audit('restore_drill_succeeded', actor, 'backup', backupId, reason, {
        targetDatabase,
        durationSeconds: Math.round(
          (finishedAt.getTime() - drill.startedAt.getTime()) / 1000,
        ),
      });
      structuredLog('info', 'ops.restore_drill_succeeded', 'نجحت استعادة تجريبية معزولة بمطابقة كاملة', {
        backupId,
        targetDatabase,
      }, { operationId });
      await this.evaluateAlerts().catch(() => undefined);
      return this.presentDrill(saved);
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'RESTORE_DRILL_FAILED';
      const message = sanitizeText(
        error instanceof Error ? error.message : 'restore drill failed',
      );
      await this.prisma.opsRestoreDrill
        .update({
          where: { id: drill.id },
          data: {
            status: 'failed',
            targetDatabase: targetCreated ? targetDatabase : null,
            checks: sanitizeValue(checks) as object,
            errorCode: code,
            errorMessage: message,
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);
      await this.audit('restore_drill_failed', actor, 'backup', backupId, reason, {
        errorCode: code,
      });
      structuredLog('error', 'ops.restore_drill_failed', 'فشلت الاستعادة التجريبية المعزولة والأصل لم يُمس', {
        backupId,
        errorCode: code,
      }, { operationId });
      await this.evaluateAlerts().catch(() => undefined);
      throw bad(
        code,
        'فشلت الاستعادة التجريبية المعزولة؛ البيانات الأصلية لم تُمس',
        'Isolated restore drill failed; original data was not touched',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    } finally {
      if (targetCreated && sourceUrl) {
        const admin = new Client({
          connectionString: withDatabaseName(sourceUrl, 'postgres'),
        });
        await admin
          .connect()
          .then(async () => {
            await admin.query(
              'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1',
              [targetDatabase],
            );
            await admin.query(`DROP DATABASE IF EXISTS "${targetDatabase}"`);
          })
          .catch(() => undefined)
          .finally(() => admin.end().catch(() => undefined));
      }
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // ---------- صحة عميقة ومقاييس ----------

  private async component(
    key: string,
    titleAr: string,
    run: () => Promise<{
      status: ComponentStatus;
      detailAr: string;
      metrics?: Record<string, unknown>;
    }>,
  ): Promise<HealthComponent> {
    const started = Date.now();
    try {
      const result = await run();
      return {
        key,
        titleAr,
        status: result.status,
        checkedAt: new Date().toISOString(),
        latencyMs: Date.now() - started,
        detailAr: result.detailAr,
        metrics: sanitizeValue(result.metrics ?? {}) as Record<string, unknown>,
      };
    } catch (error) {
      return {
        key,
        titleAr,
        status: 'down',
        checkedAt: new Date().toISOString(),
        latencyMs: Date.now() - started,
        detailAr: sanitizeText(
          error instanceof Error ? error.message : 'فحص فاشل',
        ),
        metrics: {},
      };
    }
  }

  async deepHealth() {
    const components: HealthComponent[] = [];
    components.push(
      await this.component('api', 'خادم API (حيوية)', async () => ({
        status: 'ok',
        detailAr: 'العملية تستجيب؛ الحيوية لا تعني جاهزية القاعدة',
        metrics: {
          uptimeSeconds: Math.round(process.uptime()),
          nodeVersion: process.version,
          environment: process.env.NODE_ENV ?? 'development',
        },
      })),
    );
    components.push(
      await this.component('database', 'PostgreSQL', async () => {
        const started = Date.now();
        await this.prisma.$queryRaw`SELECT 1`;
        const latencyMs = Date.now() - started;
        const [size, connections, migrations] = await Promise.all([
          this.prisma.$queryRaw<{ v: bigint }[]>`
            SELECT pg_database_size(current_database()) AS v`,
          this.prisma.$queryRaw<{ v: number }[]>`
            SELECT COUNT(*)::int AS v FROM pg_stat_activity
            WHERE datname = current_database()`,
          this.prisma.$queryRaw<{ v: number }[]>`
            SELECT COUNT(*)::int AS v FROM _prisma_migrations
            WHERE finished_at IS NOT NULL`,
        ]);
        return {
          status: latencyMs > 1000 ? 'degraded' : 'ok',
          detailAr: 'القاعدة تستجيب؛ لا fallback ذاكري عند تعطلها (503 صريح)',
          metrics: {
            latencyMs,
            sizeBytes: Number(size[0]?.v ?? 0),
            connections: Number(connections[0]?.v ?? 0),
            migrationsApplied: Number(migrations[0]?.v ?? 0),
          },
        };
      }),
    );
    for (const spec of STORAGE_DIRS) {
      components.push(
        await this.component(`storage:${spec.name}`, `تخزين ${spec.name}`, async () => {
          const dir = storageDirPath(spec);
          const files = await listStorageFiles(dir, spec.name);
          let writable = false;
          try {
            await fs.mkdir(dir, { recursive: true, mode: 0o700 });
            const probe = path.join(dir, `.ops-probe-${randomUUID()}`);
            await fs.writeFile(probe, 'ok', { mode: 0o600 });
            await fs.unlink(probe);
            writable = true;
          } catch {
            writable = false;
          }
          return {
            status: writable ? 'ok' : 'down',
            detailAr: writable
              ? 'مجلد خاص محلي قابل للكتابة؛ لا S3 إنتاجي مدّعى'
              : 'التخزين المحلي غير قابل للكتابة',
            metrics: {
              files: files.length,
              bytes: files.reduce((a, f) => a + f.sizeBytes, 0),
              writable,
            },
          };
        }),
      );
    }
    components.push(
      await this.component('disk', 'مساحة القرص', async () => {
        const root = backupRoot();
        await fs.mkdir(root, { recursive: true, mode: 0o700 });
        const stat = await fs.statfs(root);
        const freeBytes = Number(stat.bavail) * Number(stat.bsize);
        const totalBytes = Number(stat.blocks) * Number(stat.bsize);
        const usedPercent =
          totalBytes > 0
            ? Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10
            : null;
        return {
          status:
            usedPercent !== null && usedPercent >= 95
              ? 'down'
              : usedPercent !== null && usedPercent >= 85
                ? 'degraded'
                : 'ok',
          detailAr: 'قرص الخادم المحلي الذي يحمل النسخ والتخزين',
          metrics: { freeBytes, totalBytes, usedPercent },
        };
      }),
    );
    components.push(
      await this.component('memory_cpu', 'الذاكرة والمعالج', async () => {
        const memory = process.memoryUsage();
        const load = os.loadavg();
        const cpus = os.cpus().length;
        return {
          status: load[0] > cpus * 2 ? 'degraded' : 'ok',
          detailAr: 'قياس عملية API والخادم المحلي فقط؛ لا مراقبة خارجية',
          metrics: {
            rssBytes: memory.rss,
            heapUsedBytes: memory.heapUsed,
            heapTotalBytes: memory.heapTotal,
            systemFreeBytes: os.freemem(),
            systemTotalBytes: os.totalmem(),
            loadAverage1m: Math.round(load[0] * 100) / 100,
            loadAverage5m: Math.round(load[1] * 100) / 100,
            cpuCount: cpus,
          },
        };
      }),
    );
    components.push(
      await this.component('outbox', 'طابور Outbox للإشعارات', async () => {
        const [pending, dead, failed, oldest, lastProcessed] = await Promise.all([
          this.prisma.outboxEvent.count({ where: { status: 'pending' } }),
          this.prisma.outboxEvent.count({ where: { status: 'dead' } }),
          this.prisma.outboxEvent.count({ where: { status: 'failed' } }),
          this.prisma.outboxEvent.findFirst({
            where: { status: 'pending' },
            orderBy: { createdAt: 'asc' },
            select: { createdAt: true, attempts: true },
          }),
          this.prisma.outboxEvent.findFirst({
            where: { processedAt: { not: null } },
            orderBy: { processedAt: 'desc' },
            select: { processedAt: true },
          }),
        ]);
        const oldestAgeMinutes = oldest
          ? Math.round(((Date.now() - oldest.createdAt.getTime()) / 60_000) * 10) / 10
          : null;
        const backlogThreshold = clampNumber(
          process.env.OPS_OUTBOX_BACKLOG_THRESHOLD, 100, 1, 100000,
        );
        const ageThreshold = clampNumber(
          process.env.OPS_OUTBOX_AGE_THRESHOLD_MINUTES, 15, 1, 24 * 60,
        );
        const degraded =
          dead > 0 ||
          pending > backlogThreshold ||
          (oldestAgeMinutes !== null && oldestAgeMinutes > ageThreshold);
        return {
          status: degraded ? 'degraded' : 'ok',
          detailAr:
            'Transactional Outbox هو الطابور الفعلي؛ Redis/BullMQ غير موجودين في المشروع فلا يُراقبان',
          metrics: {
            pending,
            dead,
            failed,
            oldestPendingAgeMinutes: oldestAgeMinutes,
            oldestPendingAttempts: oldest?.attempts ?? null,
            lastProcessedAt: lastProcessed?.processedAt?.toISOString() ?? null,
            workerEnabled: process.env.OUTBOX_WORKER_ENABLED !== 'false',
            workerIntervalMs: Number(process.env.OUTBOX_WORKER_INTERVAL_MS ?? 5000),
          },
        };
      }),
    );
    components.push(
      await this.component('scheduled_jobs', 'المهام المجدولة القائمة', async () => {
        const [settings, heartbeat, lastBackup] = await Promise.all([
          this.backupSchedule(),
          this.prisma.opsJobHeartbeat.findUnique({
            where: { jobKey: 'backup_scheduler' },
          }),
          this.prisma.opsBackupRun.findFirst({
            where: { status: 'succeeded' },
            orderBy: { startedAt: 'desc' },
          }),
        ]);
        const jobs = [
          {
            key: 'outbox_worker',
            titleAr: 'عامل Outbox',
            enabled: process.env.OUTBOX_WORKER_ENABLED !== 'false',
            intervalMs: Number(process.env.OUTBOX_WORKER_INTERVAL_MS ?? 5000),
            evidenceAr: 'حالة Outbox أعلاه (معلّق/ميت/آخر معالجة)',
          },
          {
            key: 'product_image_cleanup',
            titleAr: 'تنظيف صور معلقة',
            enabled: process.env.PRODUCT_IMAGE_CLEANUP_ENABLED !== 'false',
            intervalMs: Number(process.env.PRODUCT_IMAGE_CLEANUP_INTERVAL_MS ?? 3_600_000),
            evidenceAr: 'إعداد مؤقّت قائم في خدمة الصور',
          },
          {
            key: 'manual_payment_expiry',
            titleAr: 'إنهاء مهلات دفع تحويل',
            enabled: process.env.MANUAL_PAYMENT_EXPIRY_ENABLED !== 'false',
            intervalMs: Number(process.env.MANUAL_PAYMENT_EXPIRY_INTERVAL_MS ?? 60_000),
            evidenceAr: 'إعداد مؤقّت قائم في خدمة الدفع',
          },
          {
            key: 'backup_scheduler',
            titleAr: 'مجدول النسخ المحلي',
            enabled: settings.enabled,
            intervalHours: settings.intervalHours,
            retentionCount: settings.retentionCount,
            lastStartedAt: heartbeat?.lastStartedAt?.toISOString() ?? null,
            lastSucceededAt:
              heartbeat?.lastSucceededAt?.toISOString() ??
              lastBackup?.finishedAt?.toISOString() ??
              null,
            lastFailedAt: heartbeat?.lastFailedAt?.toISOString() ?? null,
            nextDueAt: heartbeat?.nextDueAt?.toISOString() ?? null,
            evidenceAr: 'نبض وسجلات نسخ في القاعدة',
          },
        ];
        return {
          status: settings.enabled ? 'ok' : 'degraded',
          detailAr: settings.enabled
            ? 'مجدول النسخ مفعّل؛ بقية المؤقّتات قائمة بإعداداتها'
            : 'مجدول النسخ غير مفعّل في الإعداد الحالي',
          metrics: { jobs },
        };
      }),
    );
    components.push(
      await this.component('backup', 'آخر نسخة واستعادة', async () => {
        const [lastSuccess, lastRun, lastDrill, settings] = await Promise.all([
          this.prisma.opsBackupRun.findFirst({
            where: { status: 'succeeded' },
            orderBy: { startedAt: 'desc' },
          }),
          this.prisma.opsBackupRun.findFirst({ orderBy: { startedAt: 'desc' } }),
          this.prisma.opsRestoreDrill.findFirst({
            where: { status: 'succeeded' },
            orderBy: { startedAt: 'desc' },
          }),
          this.backupSchedule(),
        ]);
        const ageHours = lastSuccess?.finishedAt
          ? (Date.now() - lastSuccess.finishedAt.getTime()) / 3_600_000
          : null;
        const stale =
          ageHours === null || ageHours > settings.intervalHours * 2;
        return {
          status:
            lastRun?.status === 'failed' ? 'degraded' : stale ? 'degraded' : 'ok',
          detailAr:
            'نسخ محلي مشفر بمفتاح بيئة تجريبي موسوم؛ ليس نسخاً خارج الخادم',
          metrics: {
            lastSuccessfulBackupAt: lastSuccess?.finishedAt?.toISOString() ?? null,
            lastBackupId: lastSuccess?.backupId ?? null,
            lastBackupVerified: lastSuccess?.verified ?? false,
            lastBackupIsDemoKey: lastSuccess?.isDemoKey ?? null,
            ageHours: ageHours === null ? null : Math.round(ageHours * 100) / 100,
            lastRunStatus: lastRun?.status ?? null,
            lastRestoreDrillAt: lastDrill?.finishedAt?.toISOString() ?? null,
            lastRestoreDrillBackupId: lastDrill?.backupId ?? null,
          },
        };
      }),
    );
    // واجهات قائمة فعلياً: حيوية HTTP محلية عند التفعيل.
    const frontends: [string, string, string][] = [
      ['frontend_admin', 'واجهة الإدارة', process.env.ADMIN_HEALTH_URL ?? 'http://127.0.0.1:3001/'],
      ['frontend_store', 'واجهة المتجر', process.env.STORE_HEALTH_URL ?? 'http://127.0.0.1:3002/'],
      ['frontend_seller', 'بوابة البائع', process.env.SELLER_HEALTH_URL ?? 'http://127.0.0.1:3003/'],
      ['frontend_driver', 'واجهة السائق', process.env.DRIVER_HEALTH_URL ?? 'http://127.0.0.1:3004/'],
    ];
    for (const [key, titleAr, url] of frontends) {
      components.push(
        await this.component(key, titleAr, async () => {
          if (process.env.OPS_FRONTEND_HEALTH_ENABLED === 'false') {
            return {
              status: 'not_configured' as ComponentStatus,
              detailAr: 'فحص حيوية الواجهة معطّل في إعداد هذه البيئة',
              metrics: {},
            };
          }
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 2000);
          try {
            const response = await fetch(url, {
              signal: controller.signal,
              redirect: 'manual',
            });
            return {
              status: response.status < 500 ? 'ok' : 'down',
              detailAr: 'حيوية HTTP محلية للواجهة القائمة',
              metrics: { httpStatus: response.status },
            };
          } finally {
            clearTimeout(timer);
          }
        }),
      );
    }
    const envIssues = validateEnvironment();
    const demo = await this.demoDataCounts().catch(() => null);
    const overall: ComponentStatus = components.some((c) => c.status === 'down')
      ? 'down'
      : components.some((c) => c.status === 'degraded')
        ? 'degraded'
        : 'ok';
    return {
      status: overall,
      checkedAt: new Date().toISOString(),
      environment: process.env.NODE_ENV ?? 'development',
      productionReady: false,
      productionNoteAr:
        'صحة محلية فقط: لا استضافة إنتاج ولا TLS ولا مراقبة خارجية ولا نسخ خارج خادم ولا SMS/FCM بعد؛ قائمة إطلاق صنعاء تبقى ببنودها الناقصة',
      redisBullmqAr:
        'Redis وBullMQ غير موجودين في المشروع فعلياً (لا اعتماديات ولا كود ولا عملية)؛ لم يُضفا، والطابور الفعلي Outbox في PostgreSQL',
      components,
      environmentIssues: envIssues,
      demoData: demo,
      metrics: await this.metrics(),
    };
  }

  async metrics() {
    const [orders, ledger, outboxPending, outboxDead, activeAlerts] =
      await Promise.all([
        this.prisma.order.count(),
        this.prisma.financialLedgerEntry.aggregate({
          _count: { _all: true },
          _sum: { amountYer: true },
        }),
        this.prisma.outboxEvent.count({ where: { status: 'pending' } }),
        this.prisma.outboxEvent.count({ where: { status: 'dead' } }),
        this.prisma.opsAlert.count({ where: { status: 'active' } }),
      ]);
    const recentErrors = processMetrics.serverErrors.filter(
      (e) => e.at >= Date.now() - 10 * 60_000,
    );
    return {
      processLocalNoteAr: 'عدّادات طلبات العملية الحالية وتُصفَّر عند إعادة التشغيل',
      uptimeSeconds: Math.round(process.uptime()),
      requestsTotal: processMetrics.requestsTotal,
      requestsByStatusClass: processMetrics.byStatusClass,
      avgDurationMs:
        processMetrics.requestsTotal > 0
          ? Math.round(
              (processMetrics.durationMsTotal / processMetrics.requestsTotal) * 10,
            ) / 10
          : 0,
      maxDurationMs: processMetrics.durationMsMax,
      serverErrorsLast10Minutes: recentErrors.length,
      orders,
      ledgerEntries: ledger._count._all,
      ledgerSumYer: ledger._sum.amountYer ?? 0,
      outboxPending,
      outboxDead,
      activeAlerts,
      memoryRssBytes: process.memoryUsage().rss,
    };
  }

  // ---------- تنبيهات داخلية ----------

  async evaluateAlerts(): Promise<{ active: number }> {
    const now = new Date();
    const conditions: {
      key: string;
      kind: string;
      severity: 'warning' | 'critical';
      titleAr: string;
      detailAr: string;
      active: boolean;
    }[] = [];
    const [lastRun, lastSuccess, settings, pending, dead, oldest] =
      await Promise.all([
        this.prisma.opsBackupRun.findFirst({ orderBy: { startedAt: 'desc' } }),
        this.prisma.opsBackupRun.findFirst({
          where: { status: 'succeeded' },
          orderBy: { startedAt: 'desc' },
        }),
        this.backupSchedule(),
        this.prisma.outboxEvent.count({ where: { status: 'pending' } }),
        this.prisma.outboxEvent.count({ where: { status: 'dead' } }),
        this.prisma.outboxEvent.findFirst({
          where: { status: 'pending' },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        }),
      ]);
    conditions.push({
      key: 'backup_failed',
      kind: 'backup',
      severity: 'critical',
      titleAr: 'فشل آخر نسخة احتياطية محلية',
      detailAr: lastRun
        ? `آخر تشغيل نسخ حالته ${lastRun.status}${lastRun.errorCode ? ` (${lastRun.errorCode})` : ''}`
        : 'لا تشغيل نسخ بعد',
      active: lastRun?.status === 'failed',
    });
    const ageHours = lastSuccess?.finishedAt
      ? (now.getTime() - lastSuccess.finishedAt.getTime()) / 3_600_000
      : null;
    conditions.push({
      key: 'backup_stale',
      kind: 'backup',
      severity: 'warning',
      titleAr: 'لا نسخة محلية حديثة موثقة',
      detailAr:
        ageHours === null
          ? 'لا نسخة ناجحة موثقة بعد'
          : `عمر آخر نسخة ناجحة ${Math.round(ageHours * 10) / 10} ساعة ومهلة الجدولة ${settings.intervalHours} ساعة`,
      active: settings.enabled && (ageHours === null || ageHours > settings.intervalHours * 2),
    });
    const backlogThreshold = clampNumber(process.env.OPS_OUTBOX_BACKLOG_THRESHOLD, 100, 1, 100000);
    const ageThreshold = clampNumber(process.env.OPS_OUTBOX_AGE_THRESHOLD_MINUTES, 15, 1, 24 * 60);
    const oldestAge = oldest
      ? (now.getTime() - oldest.createdAt.getTime()) / 60_000
      : null;
    conditions.push({
      key: 'outbox_backlog',
      kind: 'outbox',
      severity: 'warning',
      titleAr: 'تراكم أو تأخر Outbox',
      detailAr: `${pending} حدث معلّق، أقدمها ${oldestAge === null ? '—' : `${Math.round(oldestAge * 10) / 10} دقيقة`}`,
      active:
        pending > backlogThreshold ||
        (oldestAge !== null && oldestAge > ageThreshold),
    });
    conditions.push({
      key: 'outbox_dead',
      kind: 'outbox',
      severity: 'critical',
      titleAr: 'رسائل Outbox ميتة',
      detailAr: `${dead} رسالة ميتة تحتاج مراجعة وإعادة محاولة بسبب من الإدارة`,
      active: dead > 0,
    });
    const recentErrors = processMetrics.serverErrors.filter(
      (e) => e.at >= now.getTime() - 10 * 60_000,
    );
    const errorThreshold = clampNumber(process.env.OPS_ERROR_THRESHOLD, 5, 1, 1000);
    conditions.push({
      key: 'repeated_server_errors',
      kind: 'errors',
      severity: 'warning',
      titleAr: 'أخطاء خادم متكررة',
      detailAr: `${recentErrors.length} خطأ 5xx في آخر 10 دقائق (حد التنبيه ${errorThreshold})`,
      active: recentErrors.length >= errorThreshold,
    });
    const lastDrill = await this.prisma.opsRestoreDrill.findFirst({
      orderBy: { startedAt: 'desc' },
    });
    conditions.push({
      key: 'restore_drill_failed',
      kind: 'restore',
      severity: 'critical',
      titleAr: 'فشل آخر استعادة تجريبية',
      detailAr: lastDrill
        ? `آخر تمرين حالته ${lastDrill.status}${lastDrill.errorCode ? ` (${lastDrill.errorCode})` : ''}`
        : 'لا تمرين استعادة بعد',
      active: lastDrill?.status === 'failed',
    });

    for (const condition of conditions) {
      const existing = await this.prisma.opsAlert.findFirst({
        where: { alertKey: condition.key, status: 'active' },
      });
      if (condition.active && !existing) {
        await this.prisma.opsAlert.create({
          data: {
            id: randomUUID(),
            alertKey: condition.key,
            kind: condition.kind,
            severity: condition.severity,
            titleAr: condition.titleAr,
            detailAr: sanitizeText(condition.detailAr),
          },
        });
        structuredLog('warn', 'ops.alert_raised', condition.titleAr, {
          alertKey: condition.key,
          severity: condition.severity,
        });
      } else if (condition.active && existing) {
        await this.prisma.opsAlert.update({
          where: { id: existing.id },
          data: {
            occurrences: { increment: 1 },
            lastSeenAt: now,
            detailAr: sanitizeText(condition.detailAr),
            severity: condition.severity,
          },
        });
      } else if (!condition.active && existing) {
        await this.prisma.opsAlert.update({
          where: { id: existing.id },
          data: { status: 'resolved', resolvedAt: now, lastSeenAt: now },
        });
        structuredLog('info', 'ops.alert_resolved', `حُلّ تنبيه: ${existing.titleAr}`, {
          alertKey: condition.key,
        });
      }
    }
    const active = await this.prisma.opsAlert.count({
      where: { status: 'active' },
    });
    return { active };
  }

  async listAlerts() {
    await this.evaluateAlerts();
    const rows = await this.prisma.opsAlert.findMany({
      orderBy: [{ status: 'asc' }, { lastSeenAt: 'desc' }],
      take: 50,
    });
    return {
      noteAr: 'تنبيهات داخلية في اللوحة فقط؛ لا SMS/FCM/مراقبة خارجية مدّعاة',
      alerts: rows.map((r) => ({
        id: r.id,
        alertKey: r.alertKey,
        kind: r.kind,
        severity: r.severity,
        status: r.status,
        titleAr: r.titleAr,
        detailAr: r.detailAr,
        occurrences: r.occurrences,
        firstSeenAt: r.firstSeenAt.toISOString(),
        lastSeenAt: r.lastSeenAt.toISOString(),
        resolvedAt: r.resolvedAt?.toISOString() ?? null,
        acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
      })),
    };
  }

  async acknowledgeAlert(actor: AuthPrincipal, id: string, body: unknown) {
    const raw = asRecord(body);
    rejectUnknown(raw, ['reason']);
    const reason = requiredReason(raw.reason);
    const alert = await this.prisma.opsAlert.findUnique({ where: { id } });
    if (!alert) {
      throw bad('ALERT_NOT_FOUND', 'التنبيه غير موجود', 'Alert not found', HttpStatus.NOT_FOUND);
    }
    const saved = await this.prisma.opsAlert.update({
      where: { id },
      data: { acknowledgedByUserId: actor.userId, acknowledgedAt: new Date() },
    });
    await this.audit('alert_acknowledged', actor, 'alert', id, reason, {
      alertKey: alert.alertKey,
    });
    return {
      id: saved.id,
      alertKey: saved.alertKey,
      status: saved.status,
      acknowledgedAt: saved.acknowledgedAt?.toISOString() ?? null,
    };
  }

  // ---------- سجلات تشغيل منظمة ----------

  logs(query: Record<string, string | undefined>) {
    const limit = clampNumber(query.limit, 100, 1, 500);
    return {
      noteAr:
        'سجل تشغيل العملية الحالية في الذاكرة (آخر 1000 حدث) منقّى من الأسرار، منفصل عن التدقيق الإداري والمالي؛ لا خدمة سجلات خارجية مدّعاة',
      logs: searchLogs({
        level: query.level,
        event: query.event,
        q: query.q,
        requestId: query.requestId,
        limit,
      }),
    };
  }

  exportLogs(query: Record<string, string | undefined>) {
    const format = query.format === 'csv' ? 'csv' : 'json';
    const limit = clampNumber(query.limit, 200, 1, 500);
    const logs = searchLogs({
      level: query.level,
      event: query.event,
      q: query.q,
      requestId: query.requestId,
      limit,
    });
    if (format === 'json') {
      return {
        contentType: 'application/json; charset=utf-8',
        filename: 'ops-logs.json',
        body: JSON.stringify({ exportedAt: new Date().toISOString(), logs }, null, 2),
      };
    }
    const header = ['at', 'level', 'event', 'requestId', 'operationId', 'message'];
    const lines = [
      header.join(','),
      ...logs.map((l) =>
        [l.at, l.level, l.event, l.requestId ?? '', l.operationId ?? '', l.message]
          .map(csvCell)
          .join(','),
      ),
    ];
    return {
      contentType: 'text/csv; charset=utf-8',
      filename: 'ops-logs.csv',
      body: lines.join('\n'),
    };
  }

  async auditTrail() {
    const rows = await this.prisma.opsAuditLog.findMany({
      orderBy: { at: 'desc' },
      take: 50,
    });
    return {
      audit: rows.map((r) => ({
        id: r.id,
        action: r.action,
        actorUserId: r.actorUserId,
        actorRole: r.actorRole,
        entityType: r.entityType,
        entityId: r.entityId,
        reason: r.reason,
        metadata: r.metadata,
        at: r.at.toISOString(),
      })),
    };
  }
}

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = typeof value === 'string' ? Number(value) : (value as number);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function asRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
  }
  return body as Record<string, unknown>;
}

function rejectUnknown(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}

function requiredReason(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < 3 || value.trim().length > 500) {
    throw bad('REASON_REQUIRED', 'السبب مطلوب ويجب أن يكون واضحاً', 'A clear reason is required');
  }
  return sanitizeText(value.trim());
}

export { projectRoot };
