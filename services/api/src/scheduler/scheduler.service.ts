import {
  HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AccountSecurityService } from '../account-security/account-security.service';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { hasPermission, ROLE_PERMISSIONS, StaffRole } from '../auth/permissions';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { DeliveryService } from '../delivery/delivery.service';
import { OpsTasksService } from '../ops-tasks/ops-tasks.service';
import { OpsService } from '../ops/ops.service';
import { sanitizeText, sanitizeValue } from '../ops/log-sanitize';
import { PaymentsService } from '../payments/payments.service';
import { ProductImagesService } from '../product-images/product-images.service';
import { RiskService } from '../risk/risk.service';
import { SupportService } from '../support/support.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { SellerAnnouncementsService } from '../seller-announcements/seller-announcements.service';
import { DeliveryWindowService } from '../delivery-window/delivery-window.service';
import { DriverAvailabilityService } from '../driver-availability/driver-availability.service';
import { SellerClosureService } from '../seller-closure/seller-closure.service';
import {
  SCHEDULER_JOBS, SchedulerJobDefinition, SchedulerScope,
  schedulerJobDefinition,
} from './scheduler.catalog';

/**
 * الدفعة 37: محرك جدولة أعمال داخلية آمنة.
 *
 * - كتالوج ثابت في الكود (scheduler.catalog) لا أعمال حرة، وكل
 *   معالج خدمة قائمة عديمة التكرار بطبيعتها، ولا عمل مالي
 *   تلقائي (لا انتهاء دفع ولا حذف حساب ولا تسوية/استرداد).
 * - مؤقّت tick كل SCHEDULER_TICK_SECONDS (افتراضي 30، حدود
 *   5..3600) عدا NODE_ENV=test وSCHEDULER_ENABLED=false. tick:
 *   استرجاع lease منتهية، إدراج المستحق بمفتاح منع تكرار حتمي
 *   وتقديم next_run_at متجاوزاً الفترات الفائتة بلا عاصفة
 *   تعويض، ثم مطالبة queued المستحقة ذرياً (UPDATE مشروط
 *   بالحالة + فهرس جزئي يمنع تشغيلين نشطين للعمل نفسه) وتنفيذ
 *   بمهلة Promise.race. المعالج المتجاوز للمهلة قد يكمل خلفياً
 *   بعد تسجيل الفشل؛ كل المعالجات عديمة التكرار فلا أثر مكرر.
 * - فشل يعيد المحاولة بصف جديد trigger=retry وتراجع أسي (قاعدة
 *   60 ثانية، سقف ساعة) حتى maxAttempts ثم dead بلا حذف صامت.
 * - فاعل النظام هوية اصطناعية واضحة system-scheduler بدور admin
 *   بلا دور فرعي؛ تدقيقات الخدمات المستدعاة بلا FK للفاعل
 *   (تحققنا) وتظهر actorRole بصيغة system/scheduler، والنسخ
 *   يمرر actor=null فيظهر system كما في جدولة الدفعة 26. لا
 *   يُنسب عمل آلي لشخص بعينه.
 * - local_backup معطّل افتراضياً حتى لا يزدوج صامتاً مع جدولة
 *   نسخ OpsService القائمة؛ قفل ملف النسخ يمنع التزامن.
 */

type Tx = Prisma.TransactionClient;
type JobRow = Prisma.ScheduledJobGetPayload<Record<string, never>>;
type RunRow = Prisma.ScheduledJobRunGetPayload<Record<string, never>>;

const ACTIVE_RUN_STATUSES = ['queued', 'running'] as const;
const RUN_STATUSES = [
  'queued', 'running', 'succeeded', 'failed', 'dead', 'skipped',
] as const;
const RUN_TRIGGERS = ['scheduled', 'manual', 'retry'] as const;
const SCOPES = ['all', 'demo', 'real'] as const;
const BACKOFF_BASE_SECONDS = 60;
const BACKOFF_CAP_SECONDS = 3600;
const LEASE_GRACE_SECONDS = 60;
const TICK_CLAIM_LIMIT = 20;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function forbidden(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}
function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}
function rejectUnknown(dto: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(dto)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function requiredReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < 3 || reason.length > 500) {
    throw bad(
      'REASON_REQUIRED',
      'سبب موثق مطلوب (3-500 حرف)',
      'A documented reason is required (3-500 chars)',
    );
  }
  return sanitizeText(reason);
}
function parseScope(value: unknown): SchedulerScope {
  if (value === 'all' || value === 'demo' || value === 'real') return value;
  throw bad(
    'INVALID_SCOPE',
    'نطاق البيانات: all أو demo أو real',
    'Scope must be all, demo or real',
  );
}
function pageOf(query: Record<string, string | undefined>) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
  if (
    !Number.isInteger(page) || page < 1
    || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100
  ) {
    throw bad('INVALID_PAGINATION', 'تصفح الصفحات غير صالح', 'Invalid pagination');
  }
  return { page, pageSize };
}
/** تراجع أسي: 60ث، 120ث، 240ث... بسقف ساعة. */
export function schedulerBackoffSeconds(attempt: number): number {
  return Math.min(
    BACKOFF_BASE_SECONDS * 2 ** Math.max(0, attempt - 1),
    BACKOFF_CAP_SECONDS,
  );
}
/** يوم عدن (UTC+3 بلا توقيت صيفي) وبدايته بلحظة UTC. */
export function adenDayStart(now: Date): { date: string; start: Date } {
  const shifted = new Date(now.getTime() + 3 * 3_600_000);
  const date = shifted.toISOString().slice(0, 10);
  const start = new Date(`${date}T00:00:00.000Z`);
  start.setTime(start.getTime() - 3 * 3_600_000);
  return { date, start };
}

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly workerId = `scheduler-${randomUUID()}`;
  private lastTickAt: Date | null = null;
  /**
   * خطافات اختبار فقط بنمط OpsService.testHooks: حقن فشل/تأخير/
   * مهلة قصيرة لعمل بعينه وعدّ التنفيذات. لا تُضبط إنتاجياً أبداً.
   */
  testHooks: {
    failTimes?: Record<string, number>;
    delayMs?: Record<string, number>;
    timeoutMs?: Record<string, number>;
    onExecute?: (jobKey: string) => void;
  } = {};

  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: DeliveryService,
    private readonly opsTasks: OpsTasksService,
    private readonly support: SupportService,
    private readonly risk: RiskService,
    private readonly ops: OpsService,
    private readonly productImages: ProductImagesService,
    private readonly payments: PaymentsService,
    private readonly accountSecurity: AccountSecurityService,
    private readonly loyalty: LoyaltyService,
    private readonly sellerAnnouncements: SellerAnnouncementsService,
    private readonly deliveryWindow: DeliveryWindowService,
    private readonly driverAvailability: DriverAvailabilityService,
    private readonly sellerClosure: SellerClosureService,
  ) {}

  /** فاعل نظام اصطناعي واضح؛ لا جلسة ولا هاتف ولا شخص حقيقي. */
  private systemActor(): AuthPrincipal {
    return {
      userId: SYSTEM_SCHEDULER_USER_ID,
      phone: '',
      role: 'admin',
      isDemo: false,
    };
  }

  tickSeconds(): number {
    const raw = Number(process.env.SCHEDULER_TICK_SECONDS ?? 30);
    if (!Number.isFinite(raw)) return 30;
    return Math.min(3600, Math.max(5, Math.round(raw)));
  }

  timerEnabled(): boolean {
    return process.env.NODE_ENV !== 'test'
      && process.env.SCHEDULER_ENABLED !== 'false';
  }

  onModuleInit(): void {
    if (!this.timerEnabled()) return;
    const seconds = this.tickSeconds();
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.logger.warn(
          `scheduler tick deferred: ${sanitizeText(
            error instanceof Error ? error.message : 'unknown',
          )}`,
        );
      });
    }, seconds * 1000);
    this.timer.unref();
    void this.tick().catch(() => undefined);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- بذر الكتالوج وعرض الأعمال ----------

  /**
   * يبذر صفوف الأعمال من الكتالوج عند أول استخدام محافظاً على
   * إعداد قائم (إنشاء فقط بلا كتابة فوق). أول تشغيل مجدول بعد
   * فترة كاملة من الإنشاء فلا عمل يفاجئ عند أول إقلاع، والتقرير
   * اليومي خصوصاً. Seed لا يزرع أعمالاً ولا تشغيلات.
   */
  async ensureJobs(now = new Date()): Promise<void> {
    await this.prisma.scheduledJob.createMany({
      data: SCHEDULER_JOBS.map((job) => ({
        key: job.key,
        enabled: job.enabledByDefault,
        intervalMinutes: job.defaultIntervalMinutes,
        scope: job.defaultScope,
        nextRunAt: new Date(
          now.getTime() + job.defaultIntervalMinutes * 60_000,
        ),
        createdAt: now,
        updatedAt: now,
      })),
      skipDuplicates: true,
    });
  }

  private presentJob(row: JobRow, activeRun?: RunRow | null) {
    const def = schedulerJobDefinition(row.key);
    return {
      key: row.key,
      titleAr: def?.titleAr ?? row.key,
      titleEn: def?.titleEn ?? row.key,
      descriptionAr: def?.descriptionAr ?? '',
      descriptionEn: def?.descriptionEn ?? '',
      enabled: row.enabled,
      intervalMinutes: row.intervalMinutes,
      defaultIntervalMinutes: def?.defaultIntervalMinutes ?? row.intervalMinutes,
      scope: row.scope,
      scopeApplicable: def?.scopeApplicable ?? false,
      timeoutSeconds: def?.timeoutSeconds ?? 0,
      maxAttempts: def?.maxAttempts ?? 1,
      sensitive: !!def?.requiredPermission,
      requiredPermission: def?.requiredPermission ?? null,
      warningAr: def?.warningAr ?? null,
      warningEn: def?.warningEn ?? null,
      nextRunAt: row.nextRunAt?.toISOString() ?? null,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      lastStatus: row.lastStatus,
      activeRunId: activeRun?.id ?? null,
      activeRunStatus: activeRun?.status ?? null,
      version: row.version,
      updatedByUserId: row.updatedByUserId,
      updatedByRole: row.updatedByRole,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private presentRun(row: RunRow) {
    return {
      id: row.id,
      seq: row.seq,
      jobKey: row.jobKey,
      trigger: row.trigger,
      status: row.status,
      attempt: row.attempt,
      maxAttempts: row.maxAttempts,
      scope: row.scope,
      scheduledFor: row.scheduledFor?.toISOString() ?? null,
      availableAt: row.availableAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      durationMs: row.durationMs,
      workerId: row.workerId,
      leaseExpiresAt: row.leaseExpiresAt?.toISOString() ?? null,
      result: row.result,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      actorUserId: row.actorUserId,
      actorRole: row.actorRole,
      reason: row.reason,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listJobs() {
    await this.ensureJobs();
    const [rows, active, counts] = await Promise.all([
      this.prisma.scheduledJob.findMany({ orderBy: { key: 'asc' } }),
      this.prisma.scheduledJobRun.findMany({
        where: { status: { in: [...ACTIVE_RUN_STATUSES] } },
      }),
      this.prisma.scheduledJobRun.groupBy({
        by: ['status'], _count: { _all: true },
      }),
    ]);
    const activeByJob = new Map(active.map((run) => [run.jobKey, run]));
    const byStatus: Record<string, number> = {};
    for (const row of counts) byStatus[row.status] = row._count._all;
    const ordered = SCHEDULER_JOBS
      .map((def) => rows.find((row) => row.key === def.key))
      .filter((row): row is JobRow => !!row);
    return {
      jobs: ordered.map((row) => this.presentJob(row, activeByJob.get(row.key))),
      summary: {
        totalJobs: ordered.length,
        enabledJobs: ordered.filter((row) => row.enabled).length,
        disabledJobs: ordered.filter((row) => !row.enabled).length,
        activeRuns: active.length,
        runsByStatus: byStatus,
      },
      timer: {
        enabled: this.timerEnabled(),
        tickSeconds: this.tickSeconds(),
        lastTickAt: this.lastTickAt?.toISOString() ?? null,
        workerId: this.workerId,
        noteAr: this.timerEnabled()
          ? 'المؤقّت يعمل في هذه العملية؛ tick يدوي متاح بسبب موثق.'
          : 'المؤقّت معطّل في هذه البيئة (اختبار أو SCHEDULER_ENABLED=false)؛ tick اليدوي وحده يشغّل.',
      },
      noteAr:
        'كتالوج ثابت في الكود بلا أعمال حرة ولا أعمال مالية ' +
        'تلقائية؛ أول تشغيل مجدول بعد فترة كاملة من إنشاء العمل. ' +
        'النسخ المحلي معطّل افتراضياً حتى لا يزدوج مع جدولة نسخ ' +
        'OpsService القائمة.',
    };
  }

  async getJob(key: string) {
    await this.ensureJobs();
    const row = await this.prisma.scheduledJob.findUnique({ where: { key } });
    if (!row || !schedulerJobDefinition(key)) {
      throw notFound('SCHEDULER_JOB_NOT_FOUND', 'عمل الجدولة غير موجود', 'Scheduled job not found');
    }
    const active = await this.prisma.scheduledJobRun.findFirst({
      where: { jobKey: key, status: { in: [...ACTIVE_RUN_STATUSES] } },
    });
    return this.presentJob(row, active);
  }

  private definitionOrThrow(key: string): SchedulerJobDefinition {
    const def = schedulerJobDefinition(key);
    if (!def) {
      throw notFound('SCHEDULER_JOB_NOT_FOUND', 'عمل الجدولة غير موجود', 'Scheduled job not found');
    }
    return def;
  }

  /** تحكم بعمل حساس يتطلب صلاحيته الإضافية فوق scheduler:write. */
  private assertControlPermission(
    actor: AuthPrincipal,
    def: SchedulerJobDefinition,
  ): void {
    if (!def.requiredPermission) return;
    if (!hasPermission(actor.adminRole, def.requiredPermission)) {
      throw forbidden(
        'SCHEDULER_JOB_PERMISSION_REQUIRED',
        `التحكم بهذا العمل الحساس يتطلب صلاحية ${def.requiredPermission} إضافة لصلاحية الجدولة`,
        `Controlling this sensitive job also requires ${def.requiredPermission}`,
      );
    }
  }

  private async audit(
    client: Tx | PrismaService,
    input: {
      jobKey?: string | null;
      runId?: string | null;
      action: string;
      actor: AuthPrincipal | null;
      reason?: string | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await client.scheduledJobAuditLog.create({
      data: {
        id: randomUUID(),
        jobKey: input.jobKey ?? null,
        runId: input.runId ?? null,
        action: input.action,
        actorUserId: input.actor?.userId ?? SYSTEM_SCHEDULER_USER_ID,
        actorRole: input.actor
          ? (input.actor.adminRole ?? input.actor.role)
          : SYSTEM_SCHEDULER_ACTOR_ROLE,
        reason: input.reason ? sanitizeText(input.reason) : null,
        metadata: sanitizeValue(input.metadata ?? {}) as Prisma.InputJsonValue,
      },
    });
  }

  // ---------- تحكم المشرف ----------

  async updateJob(actor: AuthPrincipal, key: string, body: unknown) {
    const def = this.definitionOrThrow(key);
    this.assertControlPermission(actor, def);
    const dto = asObject(body);
    rejectUnknown(dto, [
      'enabled', 'intervalMinutes', 'scope', 'runImmediately',
      'version', 'reason',
    ]);
    const reason = requiredReason(dto.reason);
    if (
      dto.enabled === undefined && dto.intervalMinutes === undefined
      && dto.scope === undefined
    ) {
      throw bad(
        'SCHEDULER_JOB_NO_CHANGE',
        'حدّد تفعيلاً أو فترة أو نطاقاً لتعديله',
        'Specify enabled, intervalMinutes or scope to change',
      );
    }
    if (dto.enabled !== undefined && typeof dto.enabled !== 'boolean') {
      throw bad('INVALID_ENABLED', 'التفعيل قيمة منطقية', 'enabled must be boolean');
    }
    if (
      dto.intervalMinutes !== undefined
      && (typeof dto.intervalMinutes !== 'number'
        || !Number.isInteger(dto.intervalMinutes)
        || dto.intervalMinutes < 5 || dto.intervalMinutes > 43200)
    ) {
      throw bad(
        'INVALID_INTERVAL',
        'الفترة بالدقائق بين 5 و43200',
        'intervalMinutes must be between 5 and 43200',
      );
    }
    if (
      dto.runImmediately !== undefined
      && typeof dto.runImmediately !== 'boolean'
    ) {
      throw bad('INVALID_RUN_IMMEDIATELY', 'runImmediately قيمة منطقية', 'runImmediately must be boolean');
    }
    const scope = dto.scope === undefined ? undefined : parseScope(dto.scope);
    await this.ensureJobs();
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<JobRow[]>`
        SELECT "key", "enabled", "interval_minutes" AS "intervalMinutes", "scope",
          "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt",
          "last_status" AS "lastStatus", "version",
          "updated_by_user_id" AS "updatedByUserId",
          "updated_by_role" AS "updatedByRole",
          "created_at" AS "createdAt", "updated_at" AS "updatedAt"
        FROM "scheduled_jobs" WHERE "key" = ${key} FOR UPDATE`;
      const current = rows[0];
      if (!current) {
        throw notFound('SCHEDULER_JOB_NOT_FOUND', 'عمل الجدولة غير موجود', 'Scheduled job not found');
      }
      if (
        dto.version !== undefined
        && dto.version !== current.version
      ) {
        throw conflict(
          'SCHEDULER_JOB_VERSION_CONFLICT',
          'تغيّر إعداد العمل منذ قراءته؛ أعد التحميل',
          'Job settings changed since read; reload',
        );
      }
      const enabled = dto.enabled === undefined
        ? current.enabled
        : (dto.enabled as boolean);
      const intervalMinutes = dto.intervalMinutes === undefined
        ? current.intervalMinutes
        : (dto.intervalMinutes as number);
      const nextScope = scope ?? (current.scope as SchedulerScope);
      // إعادة حساب الاستحقاق عند التفعيل أو تغيير الفترة بلا
      // تشغيل فوري مفاجئ إلا إن طُلب صراحة runImmediately.
      let nextRunAt = current.nextRunAt;
      const reactivated = enabled && !current.enabled;
      const intervalChanged = intervalMinutes !== current.intervalMinutes;
      if (enabled && (reactivated || intervalChanged || !nextRunAt)) {
        nextRunAt = dto.runImmediately === true
          ? now
          : new Date(now.getTime() + intervalMinutes * 60_000);
      }
      const updated = await tx.scheduledJob.update({
        where: { key },
        data: {
          enabled,
          intervalMinutes,
          scope: nextScope,
          nextRunAt,
          version: { increment: 1 },
          updatedByUserId: actor.userId,
          updatedByRole: actor.adminRole ?? actor.role,
          updatedAt: now,
        },
      });
      await this.audit(tx, {
        jobKey: key,
        action: 'job_updated',
        actor,
        reason,
        metadata: {
          before: {
            enabled: current.enabled,
            intervalMinutes: current.intervalMinutes,
            scope: current.scope,
          },
          after: { enabled, intervalMinutes, scope: nextScope },
          runImmediately: dto.runImmediately === true,
          nextRunAt: nextRunAt?.toISOString() ?? null,
        },
      });
      return updated;
    });
    return this.presentJob(saved);
  }

  /**
   * تشغيل يدوي الآن بسبب موثق: يدرج تشغيلاً أو يعيد النشط القائم
   * بلا ازدواج، وينفّذ المتاح متزامناً حتى مهلة العمل ثم يعيد
   * سجل التشغيل بحالته النهائية أو الجارية. يعمل حتى لو العمل
   * معطّل جدولياً لأن طلب المشرف صريح ومدقَّق.
   */
  async runJobNow(actor: AuthPrincipal, key: string, body: unknown) {
    const def = this.definitionOrThrow(key);
    this.assertControlPermission(actor, def);
    const dto = body === undefined || body === null ? {} : asObject(body);
    rejectUnknown(dto, ['reason']);
    const reason = requiredReason(dto.reason);
    await this.ensureJobs();
    const job = await this.prisma.scheduledJob.findUniqueOrThrow({
      where: { key },
    });
    const now = new Date();
    let run: RunRow;
    let reused = false;
    try {
      run = await this.prisma.scheduledJobRun.create({
        data: {
          id: randomUUID(),
          jobKey: key,
          trigger: 'manual',
          status: 'queued',
          attempt: 1,
          maxAttempts: def.maxAttempts,
          scope: job.scope,
          scheduledFor: now,
          availableAt: now,
          dedupeKey: `manual:${key}:${randomUUID()}`,
          actorUserId: actor.userId,
          actorRole: actor.adminRole ?? actor.role,
          reason,
          createdAt: now,
          updatedAt: now,
        },
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      const active = await this.prisma.scheduledJobRun.findFirst({
        where: { jobKey: key, status: { in: [...ACTIVE_RUN_STATUSES] } },
        orderBy: { seq: 'desc' },
      });
      if (!active) throw error;
      run = active;
      reused = true;
    }
    await this.audit(this.prisma, {
      jobKey: key,
      runId: run.id,
      action: reused ? 'run_manual_reused_active' : 'run_manual_requested',
      actor,
      reason,
      metadata: { trigger: run.trigger, status: run.status, reused },
    });
    if (run.status === 'queued') {
      const claimed = await this.claimRun(run.id, new Date());
      if (claimed) run = await this.executeClaimed(claimed);
      else {
        run = await this.prisma.scheduledJobRun.findUniqueOrThrow({
          where: { id: run.id },
        });
      }
    }
    return { ...this.presentRun(run), reusedActiveRun: reused };
  }

  async retryRun(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = body === undefined || body === null ? {} : asObject(body);
    rejectUnknown(dto, ['reason']);
    const reason = requiredReason(dto.reason);
    const source = await this.prisma.scheduledJobRun.findUnique({
      where: { id },
    });
    if (!source) {
      throw notFound('SCHEDULER_RUN_NOT_FOUND', 'سجل التشغيل غير موجود', 'Scheduled run not found');
    }
    const def = this.definitionOrThrow(source.jobKey);
    this.assertControlPermission(actor, def);
    if (source.status !== 'failed' && source.status !== 'dead') {
      throw conflict(
        'SCHEDULER_RUN_NOT_RETRYABLE',
        'إعادة المحاولة للفاشل أو الميت فقط',
        'Only failed or dead runs can be retried',
      );
    }
    const now = new Date();
    let run: RunRow;
    try {
      run = await this.prisma.scheduledJobRun.create({
        data: {
          id: randomUUID(),
          jobKey: source.jobKey,
          trigger: 'retry',
          status: 'queued',
          attempt: 1,
          maxAttempts: def.maxAttempts,
          scope: source.scope,
          scheduledFor: source.scheduledFor,
          availableAt: now,
          dedupeKey: `retry:${source.id}:${randomUUID()}`,
          actorUserId: actor.userId,
          actorRole: actor.adminRole ?? actor.role,
          reason,
          createdAt: now,
          updatedAt: now,
        },
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      throw conflict(
        'SCHEDULER_RUN_ACTIVE_EXISTS',
        'يوجد تشغيل نشط لهذا العمل الآن؛ انتظر اكتماله',
        'An active run already exists for this job',
      );
    }
    await this.audit(this.prisma, {
      jobKey: source.jobKey,
      runId: run.id,
      action: 'run_retry_requested',
      actor,
      reason,
      metadata: {
        sourceRunId: source.id,
        sourceStatus: source.status,
        sourceAttempt: source.attempt,
      },
    });
    const claimed = await this.claimRun(run.id, new Date());
    if (claimed) run = await this.executeClaimed(claimed);
    return this.presentRun(run);
  }

  async listRuns(query: Record<string, string | undefined>) {
    const unknown = Object.keys(query).filter(
      (k) => !['jobKey', 'status', 'trigger', 'scope', 'page', 'pageSize'].includes(k),
    );
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    const { page, pageSize } = pageOf(query);
    const where: Prisma.ScheduledJobRunWhereInput = {};
    if (query.jobKey) {
      this.definitionOrThrow(query.jobKey);
      where.jobKey = query.jobKey;
    }
    if (query.status) {
      if (!(RUN_STATUSES as readonly string[]).includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة تشغيل غير صالحة', 'Invalid run status');
      }
      where.status = query.status;
    }
    if (query.trigger) {
      if (!(RUN_TRIGGERS as readonly string[]).includes(query.trigger)) {
        throw bad('INVALID_TRIGGER', 'مشغّل تشغيل غير صالح', 'Invalid run trigger');
      }
      where.trigger = query.trigger;
    }
    if (query.scope) where.scope = parseScope(query.scope);
    const [rows, total] = await Promise.all([
      this.prisma.scheduledJobRun.findMany({
        where,
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.scheduledJobRun.count({ where }),
    ]);
    return {
      data: rows.map((row) => this.presentRun(row)),
      meta: {
        total, page, pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    };
  }

  async getRun(id: string) {
    const row = await this.prisma.scheduledJobRun.findUnique({ where: { id } });
    if (!row) {
      throw notFound('SCHEDULER_RUN_NOT_FOUND', 'سجل التشغيل غير موجود', 'Scheduled run not found');
    }
    return this.presentRun(row);
  }

  async listAudit(query: Record<string, string | undefined>) {
    const unknown = Object.keys(query).filter(
      (k) => !['jobKey', 'action', 'page', 'pageSize'].includes(k),
    );
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    const { page, pageSize } = pageOf(query);
    const where: Prisma.ScheduledJobAuditLogWhereInput = {};
    if (query.jobKey) {
      this.definitionOrThrow(query.jobKey);
      where.jobKey = query.jobKey;
    }
    if (query.action) where.action = query.action.slice(0, 80);
    const [rows, total] = await Promise.all([
      this.prisma.scheduledJobAuditLog.findMany({
        where,
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.scheduledJobAuditLog.count({ where }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        seq: row.seq,
        jobKey: row.jobKey,
        runId: row.runId,
        action: row.action,
        actorUserId: row.actorUserId,
        actorRole: row.actorRole,
        reason: row.reason,
        metadata: row.metadata,
        at: row.at.toISOString(),
      })),
      meta: {
        total, page, pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    };
  }

  /** tick يدوي كامل بسبب موثق ومدقَّق. */
  async tickManual(actor: AuthPrincipal, body: unknown) {
    const dto = body === undefined || body === null ? {} : asObject(body);
    rejectUnknown(dto, ['reason']);
    const reason = requiredReason(dto.reason);
    const result = await this.tick();
    await this.audit(this.prisma, {
      action: 'tick_manual',
      actor,
      reason,
      metadata: { ...result },
    });
    return { ...result, noteAr: 'tick يدوي كامل: استرجاع lease وإدراج مستحق وتنفيذ المتاح.' };
  }

  private isUniqueViolation(error: unknown): boolean {
    return typeof error === 'object' && error !== null
      && (error as { code?: string }).code === 'P2002';
  }

  // ---------- المحرك ----------

  /**
   * دورة جدولة واحدة: استرجاع lease منتهية، إدراج المستحق، ثم
   * مطالبة وتنفيذ المتاح تباعاً بحد. آمنة عند تزامن عمليتين:
   * قفل صف العمل عند الإدراج، مطالبة ذرية مشروطة بالحالة، وفهرس
   * جزئي يمنع تشغيلين نشطين للعمل نفسه.
   */
  async tick(now = new Date()): Promise<{
    recovered: number;
    inserted: number;
    skipped: number;
    executed: number;
    succeeded: number;
    failed: number;
    dead: number;
    at: string;
  }> {
    await this.ensureJobs(now);
    const recovered = await this.recoverExpiredLeases(now);
    const { inserted, skipped } = await this.insertDueRuns(now);
    let executed = 0;
    let succeeded = 0;
    let failed = 0;
    let dead = 0;
    for (let i = 0; i < TICK_CLAIM_LIMIT; i += 1) {
      const claimed = await this.claimNextDue(new Date());
      if (!claimed) break;
      const finished = await this.executeClaimed(claimed);
      executed += 1;
      if (finished.status === 'succeeded') succeeded += 1;
      else if (finished.status === 'dead') dead += 1;
      else if (finished.status === 'failed') failed += 1;
    }
    this.lastTickAt = new Date();
    return {
      recovered, inserted, skipped, executed, succeeded, failed, dead,
      at: this.lastTickAt.toISOString(),
    };
  }

  /** تشغيل running انتهى lease: فشل موثق وإعادة صف أو موت. */
  private async recoverExpiredLeases(now: Date): Promise<number> {
    const expired = await this.prisma.scheduledJobRun.findMany({
      where: { status: 'running', leaseExpiresAt: { lt: now } },
      orderBy: { seq: 'asc' },
      take: 50,
    });
    let recovered = 0;
    for (const run of expired) {
      const exhausted = run.attempt >= run.maxAttempts;
      const updated = await this.prisma.scheduledJobRun.updateMany({
        where: { id: run.id, status: 'running', leaseExpiresAt: { lt: now } },
        data: {
          status: exhausted ? 'dead' : 'failed',
          finishedAt: now,
          durationMs: run.startedAt
            ? Math.max(0, now.getTime() - run.startedAt.getTime())
            : null,
          leaseExpiresAt: null,
          errorCode: 'SCHEDULER_LEASE_EXPIRED',
          errorMessage: 'انتهى lease التشغيل قبل اكتماله؛ استُرجع بأمان',
          updatedAt: now,
        },
      });
      if (updated.count === 0) continue;
      recovered += 1;
      await this.audit(this.prisma, {
        jobKey: run.jobKey,
        runId: run.id,
        action: 'run_lease_recovered',
        actor: null,
        metadata: {
          attempt: run.attempt,
          maxAttempts: run.maxAttempts,
          exhausted,
          workerId: run.workerId,
        },
      });
      await this.prisma.scheduledJob.update({
        where: { key: run.jobKey },
        data: {
          lastRunAt: now,
          lastStatus: exhausted ? 'dead' : 'failed',
          updatedAt: now,
        },
      }).catch(() => undefined);
      if (!exhausted) {
        await this.insertRetry(run, now, 0);
      }
    }
    return recovered;
  }

  /**
   * إدراج المستحق من الأعمال المفعّلة بمفتاح منع تكرار حتمي
   * (عمل+scheduled_for+محاولة) وتقديم next_run_at متجاوزاً كل
   * الفترات الفائتة دفعة واحدة فلا عاصفة تعويض بعد توقف طويل.
   * إن وجد تشغيل نشط يُسجَّل الاستحقاق skipped بلا ازدواج.
   */
  private async insertDueRuns(
    now: Date,
  ): Promise<{ inserted: number; skipped: number }> {
    const due = await this.prisma.scheduledJob.findMany({
      where: { enabled: true, nextRunAt: { lte: now } },
      orderBy: { nextRunAt: 'asc' },
    });
    let inserted = 0;
    let skipped = 0;
    for (const candidate of due) {
      const def = schedulerJobDefinition(candidate.key);
      if (!def) continue;
      const outcome = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<JobRow[]>`
          SELECT "key", "enabled", "interval_minutes" AS "intervalMinutes", "scope",
          "next_run_at" AS "nextRunAt", "last_run_at" AS "lastRunAt",
          "last_status" AS "lastStatus", "version",
          "updated_by_user_id" AS "updatedByUserId",
          "updated_by_role" AS "updatedByRole",
          "created_at" AS "createdAt", "updated_at" AS "updatedAt"
          FROM "scheduled_jobs" WHERE "key" = ${candidate.key}
          FOR UPDATE`;
        const job = rows[0];
        if (!job || !job.enabled || !job.nextRunAt || job.nextRunAt > now) {
          return 'none' as const;
        }
        const scheduledFor = job.nextRunAt;
        const intervalMs = job.intervalMinutes * 60_000;
        let nextRunAt = new Date(scheduledFor.getTime() + intervalMs);
        while (nextRunAt <= now) {
          nextRunAt = new Date(nextRunAt.getTime() + intervalMs);
        }
        const dedupeKey =
          `sched:${job.key}:${scheduledFor.toISOString()}:a1`;
        const existing = await tx.scheduledJobRun.findUnique({
          where: { dedupeKey },
          select: { id: true },
        });
        await tx.scheduledJob.update({
          where: { key: job.key },
          data: { nextRunAt, updatedAt: now },
        });
        if (existing) return 'none' as const;
        const active = await tx.scheduledJobRun.findFirst({
          where: {
            jobKey: job.key,
            status: { in: [...ACTIVE_RUN_STATUSES] },
          },
          select: { id: true, status: true },
        });
        const run = await tx.scheduledJobRun.create({
          data: {
            id: randomUUID(),
            jobKey: job.key,
            trigger: 'scheduled',
            status: active ? 'skipped' : 'queued',
            attempt: 1,
            maxAttempts: def.maxAttempts,
            scope: job.scope,
            scheduledFor,
            availableAt: now,
            finishedAt: active ? now : null,
            dedupeKey,
            actorUserId: SYSTEM_SCHEDULER_USER_ID,
            actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
            reason: active
              ? 'استحقاق مجدول تخطّى لوجود تشغيل نشط للعمل نفسه'
              : null,
            createdAt: now,
            updatedAt: now,
          },
        });
        if (active) {
          await this.audit(tx, {
            jobKey: job.key,
            runId: run.id,
            action: 'run_skipped_active_exists',
            actor: null,
            metadata: {
              scheduledFor: scheduledFor.toISOString(),
              activeRunId: active.id,
              activeStatus: active.status,
              nextRunAt: nextRunAt.toISOString(),
            },
          });
          return 'skipped' as const;
        }
        return 'inserted' as const;
      }).catch((error: unknown) => {
        if (this.isUniqueViolation(error)) return 'none' as const;
        throw error;
      });
      if (outcome === 'inserted') inserted += 1;
      else if (outcome === 'skipped') skipped += 1;
    }
    return { inserted, skipped };
  }

  /** مطالبة ذرية لتشغيل بعينه: واحد فقط يفوز مهما تزامن المطالِبون. */
  private async claimRun(id: string, now: Date): Promise<RunRow | null> {
    const candidate = await this.prisma.scheduledJobRun.findUnique({
      where: { id },
    });
    if (!candidate || candidate.status !== 'queued') return null;
    const def = schedulerJobDefinition(candidate.jobKey);
    const leaseSeconds = (def?.timeoutSeconds ?? 120) + LEASE_GRACE_SECONDS;
    const claimed = await this.prisma.scheduledJobRun.updateMany({
      where: { id, status: 'queued' },
      data: {
        status: 'running',
        workerId: this.workerId,
        startedAt: now,
        leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
        updatedAt: now,
      },
    });
    if (claimed.count === 0) return null;
    return this.prisma.scheduledJobRun.findUniqueOrThrow({ where: { id } });
  }

  /** مطالبة أقدم تشغيل مستحق؛ الخاسر في التزامن ينتقل للتالي. */
  private async claimNextDue(now: Date): Promise<RunRow | null> {
    const candidates = await this.prisma.scheduledJobRun.findMany({
      where: { status: 'queued', availableAt: { lte: now } },
      orderBy: [{ availableAt: 'asc' }, { seq: 'asc' }],
      take: 10,
      select: { id: true },
    });
    for (const candidate of candidates) {
      const claimed = await this.claimRun(candidate.id, now);
      if (claimed) return claimed;
    }
    return null;
  }

  /** إدراج إعادة محاولة تلقائية بعد فشل؛ تعارض نشط يُوثَّق ويُتخطى. */
  private async insertRetry(
    source: RunRow,
    now: Date,
    backoffSeconds: number,
  ): Promise<RunRow | null> {
    const attempt = source.attempt + 1;
    try {
      const run = await this.prisma.scheduledJobRun.create({
        data: {
          id: randomUUID(),
          jobKey: source.jobKey,
          trigger: 'retry',
          status: 'queued',
          attempt,
          maxAttempts: source.maxAttempts,
          scope: source.scope,
          scheduledFor: source.scheduledFor,
          availableAt: new Date(now.getTime() + backoffSeconds * 1000),
          dedupeKey:
            `retry:${source.id}:a${attempt}`,
          actorUserId: SYSTEM_SCHEDULER_USER_ID,
          actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
          reason: 'إعادة محاولة تلقائية بعد فشل موثق',
          createdAt: now,
          updatedAt: now,
        },
      });
      await this.audit(this.prisma, {
        jobKey: source.jobKey,
        runId: run.id,
        action: 'run_retry_queued',
        actor: null,
        metadata: {
          sourceRunId: source.id,
          attempt,
          backoffSeconds,
          availableAt: run.availableAt.toISOString(),
        },
      });
      return run;
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      await this.audit(this.prisma, {
        jobKey: source.jobKey,
        runId: source.id,
        action: 'run_retry_skipped_active_exists',
        actor: null,
        metadata: { attempt },
      }).catch(() => undefined);
      return null;
    }
  }

  /**
   * تنفيذ تشغيل مطالَب بمهلة العمل. عند تجاوز المهلة يُسجَّل فشل
   * JOB_TIMEOUT وقد يكمل المعالج خلفياً؛ المعالجات عديمة
   * التكرار بطبيعتها فلا أثر مكرر، وإعادة المحاولة آمنة.
   */
  private async executeClaimed(run: RunRow): Promise<RunRow> {
    const def = this.definitionOrThrow(run.jobKey);
    const startedAt = run.startedAt ?? new Date();
    const timeoutMs = this.testHooks.timeoutMs?.[run.jobKey]
      ?? def.timeoutSeconds * 1000;
    try {
      const result = await Promise.race([
        this.executeHandler(run),
        new Promise<never>((_resolve, reject) => {
          const timer = setTimeout(() => {
            reject(Object.assign(
              new Error(`تجاوز تنفيذ العمل مهلته (${def.timeoutSeconds} ثانية)`),
              { code: 'JOB_TIMEOUT' },
            ));
          }, timeoutMs);
          timer.unref();
        }),
      ]);
      const finishedAt = new Date();
      const saved = await this.prisma.scheduledJobRun.update({
        where: { id: run.id },
        data: {
          status: 'succeeded',
          finishedAt,
          durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
          leaseExpiresAt: null,
          result: sanitizeValue(result) as Prisma.InputJsonValue,
          errorCode: null,
          errorMessage: null,
          updatedAt: finishedAt,
        },
      });
      await this.prisma.scheduledJob.update({
        where: { key: run.jobKey },
        data: {
          lastRunAt: finishedAt, lastStatus: 'succeeded',
          updatedAt: finishedAt,
        },
      }).catch(() => undefined);
      await this.audit(this.prisma, {
        jobKey: run.jobKey,
        runId: run.id,
        action: 'run_succeeded',
        actor: null,
        metadata: {
          trigger: run.trigger,
          attempt: run.attempt,
          durationMs: saved.durationMs,
          result,
        },
      }).catch(() => undefined);
      return saved;
    } catch (error) {
      const finishedAt = new Date();
      const exhausted = run.attempt >= run.maxAttempts;
      const rawCode = (error as { code?: unknown })?.code;
      const errorCode = typeof rawCode === 'string'
        && /^[A-Z][A-Z0-9_]{2,63}$/.test(rawCode)
        ? rawCode
        : 'JOB_FAILED';
      const errorMessage = sanitizeText(
        error instanceof Error ? error.message : 'فشل تنفيذ العمل',
      ).slice(0, 300);
      const saved = await this.prisma.scheduledJobRun.update({
        where: { id: run.id },
        data: {
          status: exhausted ? 'dead' : 'failed',
          finishedAt,
          durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
          leaseExpiresAt: null,
          errorCode,
          errorMessage,
          updatedAt: finishedAt,
        },
      });
      await this.prisma.scheduledJob.update({
        where: { key: run.jobKey },
        data: {
          lastRunAt: finishedAt,
          lastStatus: exhausted ? 'dead' : 'failed',
          updatedAt: finishedAt,
        },
      }).catch(() => undefined);
      await this.audit(this.prisma, {
        jobKey: run.jobKey,
        runId: run.id,
        action: exhausted ? 'run_dead' : 'run_failed',
        actor: null,
        metadata: {
          trigger: run.trigger,
          attempt: run.attempt,
          maxAttempts: run.maxAttempts,
          errorCode,
        },
      }).catch(() => undefined);
      if (!exhausted) {
        await this.insertRetry(
          saved, finishedAt, schedulerBackoffSeconds(run.attempt),
        ).catch(() => undefined);
      }
      return saved;
    }
  }

  // ---------- المعالجات: عدّادات فقط في النتيجة ----------

  private async executeHandler(
    run: RunRow,
  ): Promise<Record<string, unknown>> {
    this.testHooks.onExecute?.(run.jobKey);
    const delay = this.testHooks.delayMs?.[run.jobKey];
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const failures = this.testHooks.failTimes?.[run.jobKey] ?? 0;
    if (failures > 0) {
      this.testHooks.failTimes = {
        ...this.testHooks.failTimes,
        [run.jobKey]: failures - 1,
      };
      throw Object.assign(
        new Error('فشل محقون لاختبار الجدولة'),
        { code: 'JOB_TEST_FAILURE' },
      );
    }
    const scope = run.scope as SchedulerScope;
    const actor = this.systemActor();
    switch (run.jobKey) {
      case 'outbox_process': {
        const result = await this.delivery.processOutboxNow(50);
        return { scope, ...result };
      }
      case 'tasks_deadline_check': {
        const result = await this.opsTasks.deadlineCheck(actor, { scope });
        return {
          scope,
          scanned: result.scanned,
          overdue: result.overdue,
          dueSoon: result.dueSoon,
          notified: result.notified,
        };
      }
      case 'support_escalations': {
        const result = await this.support.runEscalationSweep(actor, scope);
        return { scope, escalatedCount: result.escalatedCount };
      }
      case 'risk_evaluate': {
        const result = await this.risk.evaluate(actor, { scope });
        return {
          scope,
          candidates: result.candidates,
          created: result.created,
          updated: result.updated,
          reopened: result.reopened,
          cleared: result.cleared,
          alerts: result.alerts,
          automaticAction: result.automaticAction,
        };
      }
      case 'ops_alerts_evaluate': {
        const result = await this.ops.evaluateAlerts();
        return { scope, activeAlerts: result.active };
      }
      case 'daily_operations_report':
        return this.dailyOperationsReport(scope);
      case 'sessions_cleanup':
        return this.sessionsCleanup();
      case 'signed_links_cleanup': {
        const system = {
          userId: SYSTEM_SCHEDULER_USER_ID,
          role: SYSTEM_SCHEDULER_ACTOR_ROLE,
        };
        const images = await this.productImages.cleanup(system);
        const receipts = await this.payments.cleanupReceipts(system);
        const attachments = await this.support.cleanupAttachments(actor);
        const exportsResult = await this.accountSecurity
          .adminCleanupExports(actor);
        return {
          scope,
          imagesCleanedPending: images.cleanedPending,
          imagesRetriedDeletes: images.retriedDeletes,
          imagesCleanedQuarantine: images.cleanedQuarantine,
          imagesFileDeletionPending: images.fileDeletionPending,
          imagesMissingReadyFiles: images.missingReadyFiles,
          receiptsExpiredIntents: receipts.expiredIntents,
          receiptsCleanedQuarantine: receipts.cleanedQuarantine,
          receiptsMissingFiles: receipts.missingReceiptFiles,
          supportAttachmentsExpired: attachments.expiredCount,
          exportsExpired: exportsResult.expiredExports,
          prunedRateEvents: exportsResult.prunedRateEvents,
        };
      }
      case 'local_backup': {
        // فاعل نظام عبر actor=null كما في جدولة الدفعة 26، وقفل
        // ملف النسخ القائم يرفض أي تزامن مع الجدولة الأخرى.
        const result = await this.ops.runBackup({
          kind: 'scheduled',
          actor: null,
          reason:
            'نسخة محلية عبر عمل الجدولة local_backup؛ لا تُفعَّل ' +
            'مع جدولة نسخ OpsService القائمة معاً',
        }) as unknown as Record<string, unknown>;
        return {
          scope,
          verified: result.verified === true ? 1 : 0,
          sizeBytes: Number(result.sizeBytes ?? 0),
          storageFileCount: Number(result.storageFileCount ?? 0),
          retentionDeleted: Number(result.retentionDeleted ?? 0),
          isDemoKey: result.isDemoKey === true ? 1 : 0,
        };
      }
      case 'loyalty_points_expiry': {
        const result = await this.loyalty.scheduledExpireDue(scope);
        return { scope, ...result };
      }
      case 'seller_announcements_due': {
        const activated = await this.sellerAnnouncements.activateDue();
        // الدفعة 80: إشعار انتهاء إعلان نشط للبائع مرة واحدة.
        const expiry = await this.sellerAnnouncements.notifyExpired();
        return {
          scope,
          scanned: activated.scanned + expiry.scanned,
          activated: activated.activated,
          notified: activated.notified + expiry.notified,
          expired: expiry.expired,
          skipped: activated.skipped + expiry.skipped,
        };
      }
      case 'delivery_window_missed_check': {
        const result = await this.deliveryWindow.notifyMissed();
        return { scope, ...result };
      }
      case 'driver_availability_expiry_check': {
        const result = await this.driverAvailability.notifyExpired();
        return { scope, ...result };
      }
      case 'seller_closure_transitions_check': {
        const result = await this.sellerClosure.notifyTransitions();
        return { scope, ...result };
      }
      default:
        throw Object.assign(
          new Error(`لا معالج لعمل الجدولة ${run.jobKey}`),
          { code: 'JOB_HANDLER_MISSING' },
        );
    }
  }

  /**
   * تنظيف منتهي فقط: رموز وصول مبطلة منتهية، جلسات Refresh
   * منتهية/مبطلة أقدم من 30 يوماً، تحديات OTP منتهية/مستهلكة
   * أقدم من 7 أيام. لا جلسة نشطة تُمَس ولا حذف حساب يُنفَّذ.
   */
  private async sessionsCleanup(): Promise<Record<string, unknown>> {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86_400_000);
    const [revokedTokens, refreshSessions, otpChallenges] = await Promise.all([
      this.prisma.revokedAccessToken.deleteMany({
        where: { expiresAt: { lt: now } },
      }),
      this.prisma.refreshSession.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: thirtyDaysAgo } },
            { absoluteExpiresAt: { lt: thirtyDaysAgo } },
            { revokedAt: { not: null, lt: thirtyDaysAgo } },
          ],
        },
      }),
      this.prisma.otpChallenge.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: sevenDaysAgo } },
            { consumedAt: { not: null, lt: sevenDaysAgo } },
          ],
        },
      }),
    ]);
    return {
      expiredRevocationsDeleted: revokedTokens.count,
      expiredSessionsDeleted: refreshSessions.count,
      expiredChallengesDeleted: otpChallenges.count,
    };
  }

  /**
   * تقرير عمليات يومي بعدّادات مفصولة تجريبي/حقيقي حيث ينطبق
   * (طلبات ومهام ومخاطر ودعم وOutbox بحسب تجريبية صاحبها)،
   * يُرسل إشعاراً داخلياً عبر Outbox لحاملي scheduler:read
   * النشطين بمفتاح منع تكرار يومي+نطاق+مستلم ورابط /scheduler.
   */
  private async dailyOperationsReport(
    scope: SchedulerScope,
  ): Promise<Record<string, unknown>> {
    const now = new Date();
    const { date, start } = adenDayStart(now);
    const demoWhere = scope === 'all'
      ? {}
      : { isDemo: scope === 'demo' };
    const customerDemoWhere = scope === 'all'
      ? {}
      : { customer: { isDemo: scope === 'demo' } };
    const recipientDemoWhere = scope === 'all'
      ? {}
      : { recipient: { isDemo: scope === 'demo' } };
    const [
      ordersToday, ordersPending, tasksOverdue, riskOpenHighCritical,
      supportOverdue, outboxPending, outboxDead,
    ] = await Promise.all([
      this.prisma.order.count({
        where: { createdAt: { gte: start }, ...customerDemoWhere },
      }),
      this.prisma.order.count({
        where: { status: 'pending_confirmation', ...customerDemoWhere },
      }),
      this.prisma.opsTask.count({
        where: {
          status: { in: ['open', 'in_progress', 'waiting'] },
          dueAt: { lt: now },
          ...demoWhere,
        },
      }),
      this.prisma.riskCase.count({
        where: {
          status: { in: ['open', 'under_review'] },
          level: { in: ['high', 'critical'] },
          ...demoWhere,
        },
      }),
      this.prisma.supportConversation.count({
        where: {
          status: {
            in: ['OPEN', 'WAITING_CUSTOMER', 'WAITING_ADMIN', 'WAITING_SELLER'],
          },
          responseDueAt: { lt: now },
          ...customerDemoWhere,
        },
      }),
      this.prisma.outboxEvent.count({
        where: { status: 'pending', ...recipientDemoWhere },
      }),
      this.prisma.outboxEvent.count({
        where: { status: 'dead', ...recipientDemoWhere },
      }),
    ]);
    const readerRoles = (Object.keys(ROLE_PERMISSIONS) as StaffRole[])
      .filter((role) => hasPermission(role, 'scheduler:read'));
    const recipients = await this.prisma.user.findMany({
      where: {
        role: 'admin',
        adminStatus: 'active',
        accountStatus: 'active',
        adminRole: { in: readerRoles },
      },
      select: { id: true },
    });
    const scopeLabelAr = scope === 'all'
      ? 'الكل'
      : scope === 'demo' ? 'تجريبي موسوم' : 'حقيقي';
    const bodyAr =
      `نطاق ${scopeLabelAr}: طلبات اليوم ${ordersToday}، معلقة ` +
      `${ordersPending}، مهام متأخرة ${tasksOverdue}، مخاطر مفتوحة ` +
      `عالية/حرجة ${riskOpenHighCritical}، دعم متجاوز ${supportOverdue}، ` +
      `Outbox معلق ${outboxPending} وميت ${outboxDead}.`;
    const bodyEn =
      `Scope ${scope}: orders today ${ordersToday}, pending ` +
      `${ordersPending}, overdue tasks ${tasksOverdue}, open ` +
      `high/critical risk ${riskOpenHighCritical}, overdue support ` +
      `${supportOverdue}, outbox pending ${outboxPending}, dead ${outboxDead}.`;
    const created = recipients.length === 0
      ? { count: 0 }
      : await this.prisma.outboxEvent.createMany({
          data: recipients.map((recipient) => {
            const dedupeKey =
              `scheduler:daily_report:${date}:${scope}:${recipient.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'scheduled_job',
              aggregateId: 'daily_operations_report',
              eventType: 'scheduler_daily_report',
              recipientUserId: recipient.id,
              recipientRole: 'admin',
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: recipient.id,
                role: 'admin',
                type: 'scheduler_daily_report',
                titleAr: `تقرير العمليات اليومي ${date} (${scopeLabelAr})`,
                titleEn: `Daily operations report ${date} (${scope})`,
                bodyAr,
                bodyEn,
                channel: 'in_app',
                fcmStatus: 'not_configured',
                category: 'support',
                linkPath: '/scheduler',
                entityType: 'scheduled_job',
                entityId: 'daily_operations_report',
                dedupeKey,
                createdAt: now.toISOString(),
              },
              status: 'pending',
              attempts: 0,
              availableAt: now,
              createdAt: now,
              updatedAt: now,
            };
          }),
          skipDuplicates: true,
        });
    if (created.count > 0) {
      await this.delivery.processOutboxNow(50).catch(() => undefined);
    }
    return {
      scope,
      dateAden: date,
      ordersToday,
      ordersPending,
      tasksOverdue,
      riskOpenHighCritical,
      supportOverdue,
      outboxPending,
      outboxDead,
      recipients: recipients.length,
      notificationsCreated: created.count,
    };
  }
}
