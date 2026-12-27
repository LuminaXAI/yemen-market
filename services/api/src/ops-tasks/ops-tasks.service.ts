import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { hasPermission, StaffRole } from '../auth/permissions';
import { toCsv } from '../inventory/csv';

/**
 * الدفعة 36 — مهام تشغيل داخلية ومتابعة موظفين.
 *
 * مهمة مرتبطة اختيارياً بكيان واحد (طلب/بائع/سائق/محادثة دعم/
 * حالة مخاطر/تسوية بائع): الخادم يتحقق من وجود الكيان ويرفض
 * المرجع الوهمي أو المختلط، ويحفظ مرجعاً مقروءاً آمناً ولقطة
 * isDemo من الكيان نفسه. المهمة العامة بلا كيان تُوسم بتصريح
 * صريح من المنشئ أو بحسب تجريبيته، ومنشئ تجريبي لا يصنع مهمة
 * «حقيقية» — فلا تُعرض مهمة حقيقية زوراً.
 *
 * الإسناد فقط لموظف إدارة نشط موجود فعلاً في القاعدة (تجريبي
 * موسوم حالياً)؛ المعلّق وغير الإدارة وغير الموجود مرفوضون.
 * لا موظفين وهميين كحقيقيين. الخصوصية: لا هاتف/عنوان عميل/
 * رموز/إيصال في المهمة أو التعليقات أو التصدير أو التنبيه —
 * نص حر يُرفض إن حمل HTML خطيراً أو رقم هاتف أو رمزاً طويلاً،
 * والمرجع الآمن وحده (رقم طلب/اسم متجر/معرف قصير).
 *
 * الرؤية خادمية لا واجهية: حاملو tasks:assign (عمليات/مالية/
 * مالك) يرون الكل إشرافياً؛ غيرهم يرى المسندة/المنشأة/المصعَّدة
 * إليه وغير المسندة بتصنيف دوره فقط. التصدير أضيق من القراءة
 * (tasks:export) ومدقَّق. التنبيهات عبر Outbox القائم بمفتاح
 * منع تكرار ورابط داخلي /tasks وفئة support القائمة. فحص
 * المهلة بطلب مشرف صريح، لا جدولة مدّعاة.
 */

type Tx = Prisma.TransactionClient;
type Scope = 'all' | 'demo' | 'real';

export const TASK_CATEGORIES = [
  'operations', 'support', 'review', 'finance', 'delivery', 'general',
] as const;
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'critical'] as const;
export const TASK_STATUSES = [
  'open', 'in_progress', 'waiting', 'done', 'cancelled',
] as const;
export const TASK_ENTITY_TYPES = [
  'order', 'seller', 'driver', 'support_conversation', 'risk_case',
  'seller_settlement',
] as const;

type TaskStatus = (typeof TASK_STATUSES)[number];

const ACTIVE_STATUSES: readonly TaskStatus[] = ['open', 'in_progress', 'waiting'];
const TERMINAL_STATUSES: readonly TaskStatus[] = ['done', 'cancelled'];

/** انتقالات صارمة: من كل حالة إلى ما يجوز فقط. */
const TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  open: ['in_progress', 'waiting', 'done', 'cancelled'],
  in_progress: ['open', 'waiting', 'done', 'cancelled'],
  waiting: ['open', 'in_progress', 'done', 'cancelled'],
  done: ['open'],
  cancelled: ['open'],
};

/** تصنيفات غير المسندة التي يراها كل دور (بركة عمله). */
const CATEGORY_POOL: Record<StaffRole, readonly string[]> = {
  owner: TASK_CATEGORIES,
  operations: ['operations', 'delivery', 'general'],
  finance: ['finance', 'general'],
  reviewer: ['review', 'general'],
  support: ['support', 'general'],
  readonly: [],
};

const PRIORITY_AR: Record<string, string> = {
  low: 'منخفضة', normal: 'عادية', high: 'عالية', critical: 'حرجة',
};
const STATUS_AR: Record<string, string> = {
  open: 'مفتوحة', in_progress: 'قيد التنفيذ', waiting: 'بانتظار',
  done: 'منجزة', cancelled: 'ملغاة',
};

const MAX_EXPORT_ROWS = 1000;
const MAX_ESCALATION_LEVEL = 3;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function forbidden(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}
function notFound() {
  return bilingualError(
    HttpStatus.NOT_FOUND, 'TASK_NOT_FOUND',
    'المهمة غير موجودة أو غير مرئية لدورك', 'Task not found or not visible to your role',
  );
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

/**
 * نص حر داخلي آمن: طول محدود، بلا HTML خطير، وبلا رقم هاتف عميل
 * أو رمز طويل — الخصوصية تُفرض عند الكتابة لا عند العرض فقط.
 */
function cleanText(
  value: unknown,
  input: { min: number; max: number; code: string; ar: string; en: string },
): string {
  if (typeof value !== 'string') throw bad(input.code, input.ar, input.en);
  const text = value.replace(/\r\n/g, '\n').trim();
  if (text.length < input.min || text.length > input.max) {
    throw bad(input.code, input.ar, input.en);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    throw bad('TASK_TEXT_UNSAFE', 'النص يحمل محارف تحكم ممنوعة', 'Text contains forbidden control characters');
  }
  if (
    /<\/?[a-zA-Z][^>]*>/.test(text)
    || /(javascript|data|vbscript)\s*:/i.test(text)
    || /\bon\w+\s*=/i.test(text)
  ) {
    throw bad(
      'TASK_HTML_NOT_ALLOWED',
      'النص الداخلي نص عادي فقط بلا وسوم HTML',
      'Internal text is plain text only, no HTML tags',
    );
  }
  if (/(?:\+?967[\s-]?)?7\d{8}\b/.test(text.replace(/[\s-]/g, ''))) {
    throw bad(
      'TASK_PHONE_NOT_ALLOWED',
      'لا تكتب رقم هاتف عميل في المهمة أو تعليقاتها؛ المرجع الآمن يكفي',
      'Do not write a customer phone number in a task or its comments',
    );
  }
  if (/bearer\s+\S+/i.test(text) || /\b[A-Za-z0-9_-]{48,}\b/.test(text)) {
    throw bad(
      'TASK_SECRET_NOT_ALLOWED',
      'لا تكتب رموز جلسة أو أسراراً في المهمة أو تعليقاتها',
      'Do not write session tokens or secrets in a task or its comments',
    );
  }
  return text;
}
function optionalText(
  value: unknown,
  input: { max: number; code: string; ar: string; en: string },
): string | null {
  if (value === undefined || value === null || value === '') return null;
  return cleanText(value, { min: 1, ...input });
}
function requiredReason(dto: Record<string, unknown>): string {
  return cleanText(dto.reason, {
    min: 3, max: 500, code: 'REASON_REQUIRED',
    ar: 'سبب موثق مطلوب (3–500 حرف) ويُحفظ في التدقيق',
    en: 'A documented reason (3-500 chars) is required and audited',
  });
}
function enumOf<T extends string>(
  value: unknown, allowed: readonly T[], code: string, ar: string, en: string,
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw bad(code, ar, en);
  }
  return value as T;
}
function parseScope(value: unknown): Scope {
  if (value === undefined || value === null || value === 'all') return 'all';
  if (value === 'demo' || value === 'real') return value;
  throw bad('INVALID_SCOPE', 'نطاق البيانات: all أو demo أو real', 'Scope must be all, demo or real');
}
function parseDueAt(value: unknown): Date | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw bad('INVALID_DUE_AT', 'مهلة المهمة تاريخ صالح أو فارغة', 'dueAt must be a valid date or empty');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw bad('INVALID_DUE_AT', 'مهلة المهمة تاريخ صالح أو فارغة', 'dueAt must be a valid date or empty');
  }
  return date;
}
function expectedVersionOf(dto: Record<string, unknown>): number {
  const value = dto.expectedVersion;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw bad(
      'EXPECTED_VERSION_REQUIRED',
      'expectedVersion مطلوب حتى لا تُكتب فوق تحديث متزامن',
      'expectedVersion is required to avoid overwriting a concurrent update',
    );
  }
  return value;
}
function idempotencyKeyOf(
  dto: Record<string, unknown>, header?: string,
): string | null {
  const raw = header ?? dto.idempotencyKey;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(raw.trim())) {
    throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار غير صالح', 'Invalid idempotency key');
  }
  return raw.trim();
}
/** بداية يوم عدن (UTC+3 ثابتاً) للحظة معطاة. */
function adenDayStart(at: Date): Date {
  const shifted = new Date(at.getTime() + 3 * 3_600_000);
  return new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate())
    - 3 * 3_600_000,
  );
}

const TASK_INCLUDE = {
  createdBy: { select: { id: true, nameAr: true, adminRole: true, isDemo: true } },
  assignedTo: { select: { id: true, nameAr: true, adminRole: true, isDemo: true } },
  escalatedTo: { select: { id: true, nameAr: true, adminRole: true, isDemo: true } },
  _count: { select: { comments: true } },
} satisfies Prisma.OpsTaskInclude;

type TaskRow = Prisma.OpsTaskGetPayload<{ include: typeof TASK_INCLUDE }>;

@Injectable()
export class OpsTasksService {
  constructor(private readonly prisma: PrismaService) {}

  /** عزل رؤية خادمي: الإشرافي يرى الكل، وغيره مهامه وبركة تصنيفه. */
  private visibilityWhere(actor: AuthPrincipal): Prisma.OpsTaskWhereInput {
    if (hasPermission(actor.adminRole, 'tasks:assign')) return {};
    const pool = actor.adminRole ? CATEGORY_POOL[actor.adminRole] : [];
    return {
      OR: [
        { assignedToUserId: actor.userId },
        { createdByUserId: actor.userId },
        { escalatedToUserId: actor.userId },
        { assignedToUserId: null, category: { in: [...pool] } },
      ],
    };
  }

  private publicTask(row: TaskRow, now = new Date()) {
    const person = (
      p: { id: string; nameAr: string | null; adminRole: string | null; isDemo: boolean } | null,
    ) => (p
      ? { id: p.id, nameAr: p.nameAr, adminRole: p.adminRole, isDemo: p.isDemo }
      : null);
    return {
      id: row.id,
      seq: row.seq,
      title: row.title,
      description: row.description,
      category: row.category,
      priority: row.priority,
      status: row.status,
      entityType: row.entityType,
      entityId: row.entityId,
      entityRef: row.entityRef,
      isDemo: row.isDemo,
      dataScope: row.isDemo ? 'demo' : 'real',
      createdBy: person(row.createdBy),
      assignedTo: person(row.assignedTo),
      dueAt: row.dueAt?.toISOString() ?? null,
      overdue: !!row.dueAt
        && row.dueAt < now
        && (ACTIVE_STATUSES as readonly string[]).includes(row.status),
      escalationLevel: row.escalationLevel,
      escalatedAt: row.escalatedAt?.toISOString() ?? null,
      escalationReason: row.escalationReason,
      escalatedTo: person(row.escalatedTo),
      completedAt: row.completedAt?.toISOString() ?? null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
      reopenedCount: row.reopenedCount,
      commentCount: row._count.comments,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async audit(
    tx: Tx,
    input: {
      taskId: string; action: string; actor: AuthPrincipal;
      fromStatus?: string | null; toStatus?: string | null;
      reason?: string | null; metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await tx.opsTaskAuditLog.create({
      data: {
        id: randomUUID(),
        taskId: input.taskId,
        action: input.action,
        actorUserId: input.actor.userId,
        actorRole: input.actor.userId === SYSTEM_SCHEDULER_USER_ID
          ? SYSTEM_SCHEDULER_ACTOR_ROLE
          : (input.actor.adminRole ?? input.actor.role),
        fromStatus: input.fromStatus ?? null,
        toStatus: input.toStatus ?? null,
        reason: input.reason ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      },
    });
  }

  /** تنبيه داخلي عبر Outbox القائم بمفتاح منع تكرار ورابط /tasks. */
  private async notify(
    tx: Tx,
    input: {
      task: { id: string; title: string; entityRef: string | null;
        priority: string; status: string; isDemo: boolean };
      type: string;
      recipients: Array<string | null | undefined>;
      actorId: string;
      dedupeSuffix: string;
      titleAr: string;
      titleEn: string;
      now: Date;
    },
  ): Promise<number> {
    const recipients = [...new Set(
      input.recipients.filter((r): r is string => !!r && r !== input.actorId),
    )];
    if (!recipients.length) return 0;
    const demoTag = input.task.isDemo ? ' (تجريبي موسوم)' : '';
    const bodyAr =
      `${input.task.entityRef ? `المرجع: ${input.task.entityRef}. ` : ''}` +
      `الأولوية ${PRIORITY_AR[input.task.priority] ?? input.task.priority}، ` +
      `الحالة ${STATUS_AR[input.task.status] ?? input.task.status}.`;
    const created = await tx.outboxEvent.createMany({
      data: recipients.map((userId) => {
        const dedupeKey =
          `outbox:${input.type}:${input.task.id}:${input.dedupeSuffix}:${userId}`;
        return {
          id: randomUUID(),
          aggregateType: 'ops_task',
          aggregateId: input.task.id,
          eventType: input.type,
          recipientUserId: userId,
          recipientRole: 'admin',
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId,
            role: 'admin',
            type: input.type,
            titleAr: `${input.titleAr}${demoTag}`.slice(0, 200),
            titleEn: `${input.titleEn}${input.task.isDemo ? ' (demo)' : ''}`.slice(0, 200),
            bodyAr,
            bodyEn: `Priority ${input.task.priority}, status ${input.task.status}.`,
            channel: 'in_app',
            fcmStatus: 'not_configured',
            linkPath: '/tasks',
            entityType: 'ops_task',
            entityId: input.task.id,
            dedupeKey,
            createdAt: input.now.toISOString(),
          },
          status: 'pending',
          attempts: 0,
          availableAt: input.now,
          createdAt: input.now,
          updatedAt: input.now,
        };
      }),
      skipDuplicates: true,
    });
    return created.count;
  }

  /** موظف إدارة نشط موجود فعلاً فقط؛ غيره مرفوض صراحة. */
  private async assertActiveStaff(tx: Tx, userId: unknown): Promise<string> {
    if (typeof userId !== 'string' || !userId.trim()) {
      throw bad('TASK_ASSIGNEE_INVALID', 'معرف الموظف المسند إليه مطلوب', 'Assignee user id is required');
    }
    const user = await tx.user.findUnique({
      where: { id: userId.trim() },
      select: { id: true, role: true, adminStatus: true, accountStatus: true },
    });
    if (
      !user || user.role !== 'admin'
      || user.adminStatus !== 'active' || user.accountStatus !== 'active'
    ) {
      throw bad(
        'TASK_ASSIGNEE_INVALID',
        'الإسناد فقط لموظف إدارة نشط موجود فعلاً؛ المعلّق وغير الإدارة وغير الموجود مرفوضون',
        'Assignment is only to an existing active admin staff member',
      );
    }
    return user.id;
  }

  /** تحقق وجود الكيان المرتبط ومرجعه الآمن ولقطة تجريبيته. */
  private async resolveEntity(
    tx: Tx, entityType: string, entityId: string,
  ): Promise<{ entityRef: string; isDemo: boolean }> {
    const missing = () => bad(
      'TASK_ENTITY_NOT_FOUND',
      'الكيان المرتبط غير موجود؛ لا مهام بمرجع وهمي أو مختلط',
      'Linked entity does not exist; no tasks with fake or mixed references',
    );
    switch (entityType) {
      case 'order': {
        const order = await tx.order.findUnique({
          where: { id: entityId },
          select: { orderNumber: true, customer: { select: { isDemo: true } } },
        });
        if (!order) throw missing();
        return { entityRef: order.orderNumber, isDemo: order.customer.isDemo };
      }
      case 'seller': {
        const seller = await tx.seller.findUnique({
          where: { id: entityId },
          select: { nameAr: true, isDemo: true },
        });
        if (!seller) throw missing();
        return { entityRef: seller.nameAr, isDemo: seller.isDemo };
      }
      case 'driver': {
        const driver = await tx.user.findUnique({
          where: { id: entityId },
          select: { id: true, role: true, isDemo: true },
        });
        if (!driver || driver.role !== 'driver') throw missing();
        return { entityRef: `سائق ${driver.id.slice(-6)}`, isDemo: driver.isDemo };
      }
      case 'support_conversation': {
        const conversation = await tx.supportConversation.findUnique({
          where: { id: entityId },
          select: {
            seq: true, orderNumber: true,
            customer: { select: { isDemo: true } },
          },
        });
        if (!conversation) throw missing();
        return {
          entityRef: conversation.orderNumber
            ? `طلب ${conversation.orderNumber}`
            : `محادثة دعم #${conversation.seq}`,
          isDemo: conversation.customer.isDemo,
        };
      }
      case 'risk_case': {
        const riskCase = await tx.riskCase.findUnique({
          where: { id: entityId },
          select: { id: true, entityRef: true, isDemo: true },
        });
        if (!riskCase) throw missing();
        return {
          entityRef: riskCase.entityRef ?? `حالة مخاطر ${riskCase.id.slice(-6)}`,
          isDemo: riskCase.isDemo,
        };
      }
      case 'seller_settlement': {
        const settlement = await tx.sellerSettlement.findUnique({
          where: { id: entityId },
          select: {
            seq: true,
            seller: { select: { nameAr: true, isDemo: true } },
          },
        });
        if (!settlement) throw missing();
        return {
          entityRef: `تسوية ${settlement.seller.nameAr} #${settlement.seq}`,
          isDemo: settlement.seller.isDemo,
        };
      }
      default:
        throw bad('INVALID_ENTITY_TYPE', 'نوع كيان غير صالح', 'Invalid entity type');
    }
  }

  async create(actor: AuthPrincipal, body: unknown, headerKey?: string) {
    const dto = asObject(body);
    rejectUnknown(dto, [
      'title', 'description', 'category', 'priority', 'entityType',
      'entityId', 'assignedToUserId', 'dueAt', 'isDemo', 'idempotencyKey',
    ]);
    const title = cleanText(dto.title, {
      min: 3, max: 160, code: 'INVALID_TITLE',
      ar: 'عنوان المهمة مطلوب (3–160 حرفاً)', en: 'Task title is required (3-160 chars)',
    });
    const description = optionalText(dto.description, {
      max: 2000, code: 'INVALID_DESCRIPTION',
      ar: 'وصف المهمة حتى 2000 حرف', en: 'Task description up to 2000 chars',
    });
    const category = dto.category === undefined
      ? 'general'
      : enumOf(dto.category, TASK_CATEGORIES, 'INVALID_CATEGORY',
        'تصنيف المهمة غير صالح', 'Invalid task category');
    const priority = dto.priority === undefined
      ? 'normal'
      : enumOf(dto.priority, TASK_PRIORITIES, 'INVALID_PRIORITY',
        'أولوية المهمة غير صالحة', 'Invalid task priority');
    const dueAt = parseDueAt(dto.dueAt);
    const hasType = dto.entityType !== undefined && dto.entityType !== null && dto.entityType !== '';
    const hasId = dto.entityId !== undefined && dto.entityId !== null && dto.entityId !== '';
    if (hasType !== hasId) {
      throw bad(
        'TASK_ENTITY_MIXED',
        'الارتباط بكيان يحتاج النوع والمعرف معاً أو لا شيء',
        'Entity link requires both type and id, or neither',
      );
    }
    const entityType = hasType
      ? enumOf(dto.entityType, TASK_ENTITY_TYPES, 'INVALID_ENTITY_TYPE',
        'نوع كيان غير صالح', 'Invalid entity type')
      : null;
    const entityId = hasId ? String(dto.entityId).trim() : null;
    if (entityId && entityId.length > 200) {
      throw bad('INVALID_ENTITY_ID', 'معرف الكيان غير صالح', 'Invalid entity id');
    }
    if (dto.isDemo !== undefined && typeof dto.isDemo !== 'boolean') {
      throw bad('INVALID_IS_DEMO', 'isDemo قيمة منطقية صريحة', 'isDemo must be an explicit boolean');
    }
    const idempotencyKey = idempotencyKeyOf(dto, headerKey);
    const fingerprint = createHash('sha256').update(JSON.stringify({
      title, description, category, priority, entityType, entityId,
      assignedToUserId: dto.assignedToUserId ?? null,
      dueAt: dueAt?.toISOString() ?? null, isDemo: dto.isDemo ?? null,
    })).digest('hex').slice(0, 32);
    const now = new Date();

    const run = () => this.prisma.$transaction(async (tx) => {
      if (idempotencyKey) {
        const existing = await tx.opsTask.findUnique({
          where: { createIdempotencyKey: idempotencyKey },
          include: TASK_INCLUDE,
        });
        if (existing) {
          if (
            existing.createdByUserId !== actor.userId
            || existing.createFingerprint !== fingerprint
          ) {
            throw conflict(
              'IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لإنشاء مختلف',
              'Idempotency key was used for a different creation',
            );
          }
          return { task: this.publicTask(existing, now), idempotentReplay: true };
        }
      }

      let entityRef: string | null = null;
      let isDemo: boolean;
      if (entityType && entityId) {
        const resolved = await this.resolveEntity(tx, entityType, entityId);
        entityRef = resolved.entityRef;
        // لقطة الكيان تحكم؛ تصريح المنشئ لا يغيّر تجريبية كيان فعلي.
        isDemo = resolved.isDemo;
      } else {
        // مهمة عامة: تصريح صريح أو بحسب المنشئ؛ التجريبي لا يصنع حقيقية.
        isDemo = (dto.isDemo as boolean | undefined) ?? actor.isDemo;
        if (actor.isDemo && !isDemo) {
          throw bad(
            'DEMO_CREATOR_REAL_TASK',
            'حساب تجريبي موسوم لا ينشئ مهمة عامة «حقيقية»؛ وسّمها تجريبية أو اربطها بكيان فعلي',
            'A demo account cannot create a general task marked real',
          );
        }
      }

      let assignedToUserId: string | null = null;
      if (dto.assignedToUserId !== undefined && dto.assignedToUserId !== null) {
        assignedToUserId = await this.assertActiveStaff(tx, dto.assignedToUserId);
        if (
          assignedToUserId !== actor.userId
          && !hasPermission(actor.adminRole, 'tasks:assign')
        ) {
          throw forbidden(
            'TASK_ASSIGN_FORBIDDEN',
            'إسناد مهمة لموظف آخر يحتاج صلاحية tasks:assign؛ يمكنك إسنادها لنفسك',
            'Assigning to another staff member requires tasks:assign; you may self-assign',
          );
        }
      }

      const row = await tx.opsTask.create({
        data: {
          id: randomUUID(),
          title, description, category, priority,
          status: 'open',
          entityType, entityId, entityRef, isDemo,
          createdByUserId: actor.userId,
          assignedToUserId,
          dueAt,
          createIdempotencyKey: idempotencyKey,
          createFingerprint: idempotencyKey ? fingerprint : null,
        },
        include: TASK_INCLUDE,
      });
      await this.audit(tx, {
        taskId: row.id, action: 'task_created', actor,
        fromStatus: null, toStatus: 'open',
        metadata: {
          category, priority, entityType, entityRef, isDemo,
          assignedToUserId,
        },
      });
      if (assignedToUserId) {
        await this.notify(tx, {
          task: row, type: 'ops_task_assigned',
          recipients: [assignedToUserId], actorId: actor.userId,
          dedupeSuffix: `v${row.version}`,
          titleAr: `مهمة تشغيل مسندة إليك: ${title.slice(0, 80)}`,
          titleEn: `Ops task assigned to you: ${title.slice(0, 80)}`,
          now,
        });
      }
      return { task: this.publicTask(row, now), idempotentReplay: false };
    });

    try {
      return await run();
    } catch (error) {
      // تزامن إنشاء بالمفتاح نفسه: القيد الفريد يحسم، والخاسر يعيد
      // قراءة الفائز بدل ازدواج مهمة.
      if (
        idempotencyKey
        && error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002'
      ) {
        const existing = await this.prisma.opsTask.findUnique({
          where: { createIdempotencyKey: idempotencyKey },
          include: TASK_INCLUDE,
        });
        if (
          existing && existing.createdByUserId === actor.userId
          && existing.createFingerprint === fingerprint
        ) {
          return { task: this.publicTask(existing, now), idempotentReplay: true };
        }
        throw conflict(
          'IDEMPOTENCY_KEY_REUSED',
          'مفتاح عدم التكرار مستخدم لإنشاء مختلف',
          'Idempotency key was used for a different creation',
        );
      }
      throw error;
    }
  }

  /**
   * الدفعة 148: نسخ مهمة تشغيل مرئية لمهمة مفتوحة جديدة
   * (تكرار دوري بلا إعادة إدخال). فحص الكود: إنشاء/تعديل/
   * إسناد/حالة/تصعيد/تعليقات قائمة ونسخ مهمة غائب فبُني.
   * جسم صارم {dueAt, assignedToUserId?, idempotencyKey,
   * reason?}: مهلة مستقبلية إلزامية حتى 365 يوماً ومفتاح
   * عدم تكرار إلزامي فإعادة الإرسال تعيد النسخة نفسها
   * بلا مهمة ثانية. العنوان والوصف والتصنيف والأولوية
   * والارتباط تُنسخ بعد إعادة التحقق من الكيان ومرجعه
   * وتجريبيته؛ التعليقات والتصعيد والإنجاز/الإلغاء لا
   * تُنقل. الإسناد: صريح (null=بلا إسناد) أو موروث إن
   * بقي المسند موظف إدارة نشطاً وبصلاحية إسناد الغير،
   * وإلا بلا إسناد صراحة في الاستجابة. عزل الرؤية كما
   * القراءة (غير المرئية 404) وتدقيق task_duplicated
   * بمعرّف المصدر وسبب اختياري بلا عنوان أو وصف،
   * وإشعار داخلي للمسند، داخل معاملة النسخ نفسها.
   */
  async duplicate(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['dueAt', 'assignedToUserId', 'idempotencyKey', 'reason']);
    const dueAt = parseDueAt(dto.dueAt);
    const now = new Date();
    if (!dueAt || dueAt <= now
      || dueAt.getTime() - now.getTime() > 365 * 24 * 3_600_000) {
      throw bad('INVALID_DUE_AT',
        'مهلة النسخة مستقبلية إلزامية حتى 365 يوماً',
        'Copy dueAt must be in the future within 365 days');
    }
    const idempotencyKey = idempotencyKeyOf(dto);
    if (!idempotencyKey) {
      throw bad('IDEMPOTENCY_KEY_REQUIRED',
        'مفتاح عدم تكرار إلزامي لنسخ المهمة حتى لا تتكرر عند إعادة الإرسال',
        'An idempotency key is required to duplicate a task');
    }
    const reason = optionalText(dto.reason, {
      max: 500, code: 'INVALID_REASON',
      ar: 'سبب النسخ حتى 500 حرف', en: 'Duplicate reason up to 500 chars',
    });
    const fingerprint = createHash('sha256').update(JSON.stringify({
      duplicateOf: id, dueAt: dueAt.toISOString(),
      assignedToUserId: dto.assignedToUserId ?? '__inherit__',
    })).digest('hex').slice(0, 32);
    const run = () => this.prisma.$transaction(async (tx) => {
      const existing = await tx.opsTask.findUnique({
        where: { createIdempotencyKey: idempotencyKey },
        include: TASK_INCLUDE,
      });
      if (existing) {
        if (existing.createdByUserId !== actor.userId
          || existing.createFingerprint !== fingerprint) {
          throw conflict('IDEMPOTENCY_KEY_REUSED',
            'مفتاح عدم التكرار مستخدم لإنشاء مختلف',
            'Idempotency key was used for a different creation');
        }
        return {
          task: this.publicTask(existing, now), sourceId: id,
          idempotentReplay: true,
        };
      }
      const source = await this.loadVisible(tx, actor, id);
      let entityRef = source.entityRef;
      let isDemo = source.isDemo;
      if (source.entityType && source.entityId) {
        const resolved = await this.resolveEntity(
          tx, source.entityType, source.entityId);
        entityRef = resolved.entityRef;
        isDemo = resolved.isDemo;
      } else if (actor.isDemo && !isDemo) {
        throw bad('DEMO_CREATOR_REAL_TASK',
          'حساب تجريبي موسوم لا ينسخ مهمة عامة «حقيقية»',
          'A demo account cannot duplicate a general task marked real');
      }
      let assignedToUserId: string | null = null;
      if (dto.assignedToUserId !== undefined) {
        if (dto.assignedToUserId !== null) {
          assignedToUserId = await this.assertActiveStaff(
            tx, dto.assignedToUserId);
          if (assignedToUserId !== actor.userId
            && !hasPermission(actor.adminRole, 'tasks:assign')) {
            throw forbidden('TASK_ASSIGN_FORBIDDEN',
              'إسناد مهمة لموظف آخر يحتاج صلاحية tasks:assign؛ يمكنك إسنادها لنفسك',
              'Assigning to another staff member requires tasks:assign; you may self-assign');
          }
        }
      } else if (source.assignedToUserId) {
        const staff = await tx.user.findUnique({
          where: { id: source.assignedToUserId },
          select: { id: true, role: true, adminStatus: true, accountStatus: true },
        });
        if (staff && staff.role === 'admin'
          && staff.adminStatus === 'active'
          && staff.accountStatus === 'active'
          && (staff.id === actor.userId
            || hasPermission(actor.adminRole, 'tasks:assign'))) {
          assignedToUserId = staff.id;
        }
      }
      const row = await tx.opsTask.create({
        data: {
          id: randomUUID(),
          title: source.title, description: source.description,
          category: source.category, priority: source.priority,
          status: 'open',
          entityType: source.entityType, entityId: source.entityId,
          entityRef, isDemo,
          createdByUserId: actor.userId,
          assignedToUserId, dueAt,
          createIdempotencyKey: idempotencyKey,
          createFingerprint: fingerprint,
        },
        include: TASK_INCLUDE,
      });
      await this.audit(tx, {
        taskId: row.id, action: 'task_duplicated', actor,
        fromStatus: null, toStatus: 'open', reason,
        metadata: {
          sourceTaskId: source.id, category: source.category,
          priority: source.priority, entityType: source.entityType,
          isDemo, assignedToUserId,
        },
      });
      if (assignedToUserId) {
        await this.notify(tx, {
          task: row, type: 'ops_task_assigned',
          recipients: [assignedToUserId], actorId: actor.userId,
          dedupeSuffix: `v${row.version}`,
          titleAr: `مهمة تشغيل مسندة إليك: ${row.title.slice(0, 80)}`,
          titleEn: `Ops task assigned to you: ${row.title.slice(0, 80)}`,
          now,
        });
      }
      return {
        task: this.publicTask(row, now), sourceId: source.id,
        idempotentReplay: false,
      };
    });
    try {
      return await run();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002') {
        const existing = await this.prisma.opsTask.findUnique({
          where: { createIdempotencyKey: idempotencyKey },
          include: TASK_INCLUDE,
        });
        if (existing && existing.createdByUserId === actor.userId
          && existing.createFingerprint === fingerprint) {
          return {
            task: this.publicTask(existing, now), sourceId: id,
            idempotentReplay: true,
          };
        }
        throw conflict('IDEMPOTENCY_KEY_REUSED',
          'مفتاح عدم التكرار مستخدم لإنشاء مختلف',
          'Idempotency key was used for a different creation');
      }
      throw error;
    }
  }

  private parseFilters(
    actor: AuthPrincipal,
    query: Record<string, string | undefined>,
    extraAllowed: string[] = [],
  ): { where: Prisma.OpsTaskWhereInput; scope: Scope } {
    const allowed = [
      'status', 'priority', 'category', 'entityType', 'assignedTo',
      'scope', 'overdueOnly', 'q', 'page', 'pageSize', ...extraAllowed,
    ];
    const unknown = Object.keys(query).filter((k) => !allowed.includes(k));
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    const scope = parseScope(query.scope);
    const filters: Prisma.OpsTaskWhereInput[] = [this.visibilityWhere(actor)];
    if (scope !== 'all') filters.push({ isDemo: scope === 'demo' });
    if (query.status !== undefined) {
      filters.push({
        status: enumOf(query.status, TASK_STATUSES, 'INVALID_STATUS',
          'حالة مهمة غير صالحة', 'Invalid task status'),
      });
    }
    if (query.priority !== undefined) {
      filters.push({
        priority: enumOf(query.priority, TASK_PRIORITIES, 'INVALID_PRIORITY',
          'أولوية غير صالحة', 'Invalid priority'),
      });
    }
    if (query.category !== undefined) {
      filters.push({
        category: enumOf(query.category, TASK_CATEGORIES, 'INVALID_CATEGORY',
          'تصنيف غير صالح', 'Invalid category'),
      });
    }
    if (query.entityType !== undefined) {
      if (query.entityType === 'none') {
        filters.push({ entityType: null });
      } else {
        filters.push({
          entityType: enumOf(query.entityType, TASK_ENTITY_TYPES,
            'INVALID_ENTITY_TYPE', 'نوع كيان غير صالح', 'Invalid entity type'),
        });
      }
    }
    if (query.assignedTo !== undefined) {
      // تلاعب الفلتر لا يكشف: يتقاطع دائماً مع عزل الرؤية أعلاه.
      if (query.assignedTo === 'me') filters.push({ assignedToUserId: actor.userId });
      else if (query.assignedTo === 'unassigned') filters.push({ assignedToUserId: null });
      else if (query.assignedTo.trim()) {
        filters.push({ assignedToUserId: query.assignedTo.trim().slice(0, 200) });
      } else {
        throw bad('INVALID_ASSIGNEE_FILTER', 'فلتر المسند إليه غير صالح', 'Invalid assignee filter');
      }
    }
    if (query.overdueOnly !== undefined) {
      if (query.overdueOnly !== 'true' && query.overdueOnly !== 'false') {
        throw bad('INVALID_OVERDUE_FILTER', 'overdueOnly قيمة true أو false', 'overdueOnly must be true or false');
      }
      if (query.overdueOnly === 'true') {
        filters.push({
          dueAt: { lt: new Date() },
          status: { in: [...ACTIVE_STATUSES] },
        });
      }
    }
    if (query.q) {
      const q = query.q.trim().replace(/[%_\\]/g, ' ').slice(0, 100);
      if (q) {
        filters.push({
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { entityRef: { contains: q, mode: 'insensitive' } },
          ],
        });
      }
    }
    return { where: { AND: filters }, scope };
  }

  private pageOf(query: Record<string, string | undefined>) {
    const page = Math.max(1, Math.min(10000, Number(query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Number(query.pageSize) || 20));
    return { page, pageSize };
  }

  async list(actor: AuthPrincipal, query: Record<string, string | undefined>) {
    const { where, scope } = this.parseFilters(actor, query);
    const { page, pageSize } = this.pageOf(query);
    const now = new Date();
    const [rows, total] = await Promise.all([
      this.prisma.opsTask.findMany({
        where, include: TASK_INCLUDE,
        orderBy: [
          { dueAt: { sort: 'asc', nulls: 'last' } },
          { seq: 'desc' },
        ],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.opsTask.count({ where }),
    ]);
    return {
      data: rows.map((row) => this.publicTask(row, now)),
      meta: {
        page, pageSize, total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        scope,
        noteAr:
          'مهام مرئية لدورك خادمياً بلا هاتف أو عنوان عميل أو رموز؛ ' +
          'التجريبي موسوم ولا يُحتسب حقيقياً.',
      },
    };
  }

  async summary(actor: AuthPrincipal, query: Record<string, string | undefined>) {
    const unknown = Object.keys(query).filter((k) => k !== 'scope');
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    const scope = parseScope(query.scope);
    const now = new Date();
    const base: Prisma.OpsTaskWhereInput = {
      AND: [
        this.visibilityWhere(actor),
        ...(scope === 'all' ? [] : [{ isDemo: scope === 'demo' }]),
      ],
    };
    const active = { status: { in: [...ACTIVE_STATUSES] } };
    const [total, byStatus, byPriority, byCategory, byEntity, overdue,
      criticalOpen, unassignedActive, doneToday] = await Promise.all([
      this.prisma.opsTask.count({ where: base }),
      this.prisma.opsTask.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
      this.prisma.opsTask.groupBy({ by: ['priority'], where: base, _count: { _all: true } }),
      this.prisma.opsTask.groupBy({ by: ['category'], where: base, _count: { _all: true } }),
      this.prisma.opsTask.groupBy({ by: ['entityType'], where: base, _count: { _all: true } }),
      this.prisma.opsTask.count({
        where: { AND: [base, active, { dueAt: { lt: now } }] },
      }),
      this.prisma.opsTask.count({
        where: { AND: [base, active, { priority: 'critical' }] },
      }),
      this.prisma.opsTask.count({
        where: { AND: [base, active, { assignedToUserId: null }] },
      }),
      this.prisma.opsTask.count({
        where: {
          AND: [base, { status: 'done', completedAt: { gte: adenDayStart(now) } }],
        },
      }),
    ]);
    const toMap = (rows: Array<Record<string, unknown>>, key: string) =>
      Object.fromEntries(rows.map((r) => [
        String(r[key] ?? 'none'),
        (r._count as { _all: number })._all,
      ]));
    const statusMap = toMap(byStatus as never, 'status');
    return {
      scope, total,
      open: statusMap.open ?? 0,
      inProgress: statusMap.in_progress ?? 0,
      waiting: statusMap.waiting ?? 0,
      active: (statusMap.open ?? 0) + (statusMap.in_progress ?? 0)
        + (statusMap.waiting ?? 0),
      overdue, criticalOpen, unassignedActive, doneToday,
      byStatus: statusMap,
      byPriority: toMap(byPriority as never, 'priority'),
      byCategory: toMap(byCategory as never, 'category'),
      byEntityType: toMap(byEntity as never, 'entityType'),
      noteAr:
        'عدّادات من مهام القاعدة الفعلية ضمن رؤية دورك، مفصولة ' +
        'تجريبي/حقيقي بالنطاق؛ منجزة اليوم بتوقيت عدن.',
    };
  }

  /** قائمة إسناد آمنة: موظفو إدارة نشطون بلا هواتف. */
  async assignees() {
    const staff = await this.prisma.user.findMany({
      where: { role: 'admin', adminStatus: 'active', accountStatus: 'active' },
      select: { id: true, nameAr: true, adminRole: true, isDemo: true },
      orderBy: [{ createdAt: 'asc' }],
    });
    return {
      staff,
      noteAr:
        'موظفو إدارة نشطون موجودون فعلاً في القاعدة فقط؛ التجريبي ' +
        'موسوم ولا موظف وهمي يُعرض حقيقياً. بلا أرقام هواتف.',
    };
  }

  private async loadVisible(
    client: Tx | PrismaService, actor: AuthPrincipal, id: string,
  ): Promise<TaskRow> {
    const row = await client.opsTask.findFirst({
      where: { AND: [{ id }, this.visibilityWhere(actor)] },
      include: TASK_INCLUDE,
    });
    if (!row) throw notFound();
    return row;
  }

  async get(actor: AuthPrincipal, id: string) {
    return this.publicTask(await this.loadVisible(this.prisma, actor, id));
  }

  /** تحديث مشروط بالإصدار: متعارض بالإصدار نفسه يخسر 409 بلا كتابة فوق. */
  private async applyUpdate(
    tx: Tx, task: TaskRow, expectedVersion: number,
    data: Prisma.OpsTaskUncheckedUpdateManyInput,
  ): Promise<TaskRow> {
    if (expectedVersion !== task.version) {
      throw conflict(
        'TASK_VERSION_CONFLICT',
        'تغيّرت المهمة منذ قراءتها؛ حدّث الصفحة وراجع حالتها الحالية',
        'The task changed since it was read; refresh and review its current state',
      );
    }
    const updated = await tx.opsTask.updateMany({
      where: { id: task.id, version: task.version },
      data: { ...data, version: { increment: 1 } },
    });
    if (updated.count !== 1) {
      throw conflict(
        'TASK_VERSION_CONFLICT',
        'تغيّرت المهمة بتزامن؛ حدّث الصفحة وراجع حالتها الحالية',
        'The task changed concurrently; refresh and review its current state',
      );
    }
    return tx.opsTask.findUniqueOrThrow({
      where: { id: task.id }, include: TASK_INCLUDE,
    });
  }

  private assertNotTerminal(task: TaskRow): void {
    if ((TERMINAL_STATUSES as readonly string[]).includes(task.status)) {
      throw conflict(
        'TASK_TERMINAL',
        'المهمة منجزة أو ملغاة؛ أعد فتحها بسبب موثق قبل تعديلها أو إسنادها أو تصعيدها',
        'Task is done or cancelled; reopen it with a documented reason first',
      );
    }
  }

  async update(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, [
      'title', 'description', 'category', 'priority', 'dueAt', 'expectedVersion',
    ]);
    const expectedVersion = expectedVersionOf(dto);
    const data: Prisma.OpsTaskUncheckedUpdateManyInput = {};
    const changed: string[] = [];
    if (dto.title !== undefined) {
      data.title = cleanText(dto.title, {
        min: 3, max: 160, code: 'INVALID_TITLE',
        ar: 'عنوان المهمة مطلوب (3–160 حرفاً)', en: 'Task title is required (3-160 chars)',
      });
      changed.push('title');
    }
    if (dto.description !== undefined) {
      data.description = optionalText(dto.description, {
        max: 2000, code: 'INVALID_DESCRIPTION',
        ar: 'وصف المهمة حتى 2000 حرف', en: 'Task description up to 2000 chars',
      });
      changed.push('description');
    }
    if (dto.category !== undefined) {
      data.category = enumOf(dto.category, TASK_CATEGORIES, 'INVALID_CATEGORY',
        'تصنيف المهمة غير صالح', 'Invalid task category');
      changed.push('category');
    }
    if (dto.priority !== undefined) {
      data.priority = enumOf(dto.priority, TASK_PRIORITIES, 'INVALID_PRIORITY',
        'أولوية المهمة غير صالحة', 'Invalid task priority');
      changed.push('priority');
    }
    if (dto.dueAt !== undefined) {
      data.dueAt = parseDueAt(dto.dueAt);
      changed.push('dueAt');
    }
    if (!changed.length) {
      throw bad('NOTHING_TO_UPDATE', 'لا حقول للتحديث', 'Nothing to update');
    }
    return this.prisma.$transaction(async (tx) => {
      const task = await this.loadVisible(tx, actor, id);
      this.assertNotTerminal(task);
      const row = await this.applyUpdate(tx, task, expectedVersion, data);
      await this.audit(tx, {
        taskId: id, action: 'task_updated', actor,
        fromStatus: task.status, toStatus: row.status,
        metadata: { changed, isDemo: task.isDemo },
      });
      return this.publicTask(row);
    });
  }

  async assign(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['assignedToUserId', 'reason', 'expectedVersion']);
    const expectedVersion = expectedVersionOf(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const task = await this.loadVisible(tx, actor, id);
      this.assertNotTerminal(task);
      const target = dto.assignedToUserId === null
        || dto.assignedToUserId === undefined
        ? null
        : await this.assertActiveStaff(tx, dto.assignedToUserId);
      if (target === task.assignedToUserId) {
        throw conflict(
          'TASK_ASSIGNEE_UNCHANGED',
          'المهمة مسندة أصلاً إلى هذا الموظف أو غير مسندة أصلاً',
          'Task is already assigned to this staff member or already unassigned',
        );
      }
      const selfClaim = target === actor.userId
        || (target === null && task.assignedToUserId === actor.userId);
      if (!selfClaim && !hasPermission(actor.adminRole, 'tasks:assign')) {
        throw forbidden(
          'TASK_ASSIGN_FORBIDDEN',
          'إسناد أو إعادة إسناد مهمة لموظف آخر يحتاج صلاحية tasks:assign',
          'Assigning or reassigning to another staff member requires tasks:assign',
        );
      }
      // إعادة الإسناد وإلغاؤه بسبب موثق؛ أول إسناد أو ادعاء ذاتي اختياري.
      const reason = task.assignedToUserId
        ? requiredReason(dto)
        : optionalText(dto.reason, {
          max: 500, code: 'INVALID_REASON',
          ar: 'سبب الإسناد حتى 500 حرف', en: 'Assignment reason up to 500 chars',
        });
      const row = await this.applyUpdate(tx, task, expectedVersion, {
        assignedToUserId: target,
      });
      await this.audit(tx, {
        taskId: id,
        action: target === null
          ? 'task_unassigned'
          : task.assignedToUserId ? 'task_reassigned' : 'task_assigned',
        actor, fromStatus: task.status, toStatus: row.status, reason,
        metadata: {
          fromAssigneeUserId: task.assignedToUserId,
          toAssigneeUserId: target, isDemo: task.isDemo,
        },
      });
      if (target) {
        await this.notify(tx, {
          task: row, type: 'ops_task_assigned',
          recipients: [target], actorId: actor.userId,
          dedupeSuffix: `v${row.version}`,
          titleAr: `مهمة تشغيل مسندة إليك: ${row.title.slice(0, 80)}`,
          titleEn: `Ops task assigned to you: ${row.title.slice(0, 80)}`,
          now,
        });
      }
      return this.publicTask(row, now);
    });
  }

  async changeStatus(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['status', 'reason', 'expectedVersion']);
    const expectedVersion = expectedVersionOf(dto);
    const to = enumOf(dto.status, TASK_STATUSES, 'INVALID_STATUS',
      'حالة مهمة غير صالحة', 'Invalid task status');
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const task = await this.loadVisible(tx, actor, id);
      const from = task.status as TaskStatus;
      if (!TRANSITIONS[from].includes(to)) {
        throw conflict(
          'TASK_INVALID_TRANSITION',
          `لا يمكن نقل المهمة من ${STATUS_AR[from]} إلى ${STATUS_AR[to]}`,
          `Task cannot move from ${from} to ${to}`,
        );
      }
      const isCancel = to === 'cancelled';
      const isReopen = to === 'open'
        && (TERMINAL_STATUSES as readonly string[]).includes(from);
      const reason = isCancel || isReopen
        ? requiredReason(dto)
        : optionalText(dto.reason, {
          max: 500, code: 'INVALID_REASON',
          ar: 'سبب تغيير الحالة حتى 500 حرف', en: 'Status reason up to 500 chars',
        });
      const row = await this.applyUpdate(tx, task, expectedVersion, {
        status: to,
        ...(to === 'done' ? { completedAt: now } : {}),
        ...(isCancel
          ? { cancelledAt: now, cancelReason: reason }
          : {}),
        ...(isReopen
          ? {
              completedAt: null, cancelledAt: null, cancelReason: null,
              reopenedCount: { increment: 1 },
            }
          : {}),
      });
      await this.audit(tx, {
        taskId: id,
        action: isCancel
          ? 'task_cancelled'
          : isReopen ? 'task_reopened' : 'task_status_changed',
        actor, fromStatus: from, toStatus: to, reason,
        metadata: { isDemo: task.isDemo, priority: task.priority },
      });
      return this.publicTask(row, now);
    });
  }

  async escalate(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['reason', 'escalatedToUserId', 'expectedVersion']);
    const expectedVersion = expectedVersionOf(dto);
    const reason = requiredReason(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const task = await this.loadVisible(tx, actor, id);
      this.assertNotTerminal(task);
      if (task.escalationLevel >= MAX_ESCALATION_LEVEL) {
        throw conflict(
          'TASK_ESCALATION_MAX',
          `المهمة عند أعلى مستوى تصعيد (${MAX_ESCALATION_LEVEL})؛ تابعها بتعليق أو إعادة إسناد موثقة`,
          'Task is already at the maximum escalation level',
        );
      }
      let escalatedToUserId: string | null = null;
      if (dto.escalatedToUserId !== undefined && dto.escalatedToUserId !== null) {
        escalatedToUserId = await this.assertActiveStaff(tx, dto.escalatedToUserId);
        if (escalatedToUserId === actor.userId) {
          throw bad(
            'TASK_ESCALATE_TO_SELF',
            'التصعيد لموظف آخر أو بلا هدف محدد، لا للنفس',
            'Escalate to another staff member or without a target, not to yourself',
          );
        }
      }
      const row = await this.applyUpdate(tx, task, expectedVersion, {
        escalationLevel: task.escalationLevel + 1,
        escalatedAt: now,
        escalationReason: reason,
        escalatedToUserId: escalatedToUserId ?? task.escalatedToUserId,
      });
      await this.audit(tx, {
        taskId: id, action: 'task_escalated', actor,
        fromStatus: task.status, toStatus: row.status, reason,
        metadata: {
          fromLevel: task.escalationLevel,
          toLevel: row.escalationLevel,
          escalatedToUserId: row.escalatedToUserId,
          isDemo: task.isDemo,
        },
      });
      await this.notify(tx, {
        task: row, type: 'ops_task_escalated',
        recipients: [row.escalatedToUserId, row.assignedToUserId],
        actorId: actor.userId,
        dedupeSuffix: `level${row.escalationLevel}v${row.version}`,
        titleAr: `تصعيد مهمة تشغيل (مستوى ${row.escalationLevel}): ${row.title.slice(0, 70)}`,
        titleEn: `Ops task escalated (level ${row.escalationLevel}): ${row.title.slice(0, 70)}`,
        now,
      });
      return this.publicTask(row, now);
    });
  }

  private publicComment(row: {
    id: string; authorUserId: string; authorRole: string; body: string;
    hiddenAt: Date | null; hiddenByUserId: string | null;
    hiddenReason: string | null; createdAt: Date;
    author: { id: string; nameAr: string | null; adminRole: string | null; isDemo: boolean };
  }) {
    const hidden = !!row.hiddenAt;
    return {
      id: row.id,
      author: {
        id: row.author.id, nameAr: row.author.nameAr,
        adminRole: row.author.adminRole, isDemo: row.author.isDemo,
      },
      // الجسم المخفي لا يظهر في أي عرض؛ يبقى في القاعدة والتدقيق.
      body: hidden ? null : row.body,
      hidden,
      hiddenAt: row.hiddenAt?.toISOString() ?? null,
      hiddenByUserId: row.hiddenByUserId,
      hiddenReason: row.hiddenReason,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listComments(
    actor: AuthPrincipal, id: string,
    query: Record<string, string | undefined>,
  ) {
    const unknown = Object.keys(query).filter((k) => !['page', 'pageSize'].includes(k));
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    await this.loadVisible(this.prisma, actor, id);
    const { page, pageSize } = this.pageOf(query);
    const [rows, total] = await Promise.all([
      this.prisma.opsTaskComment.findMany({
        where: { taskId: id },
        include: {
          author: {
            select: { id: true, nameAr: true, adminRole: true, isDemo: true },
          },
        },
        orderBy: { seq: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.opsTaskComment.count({ where: { taskId: id } }),
    ]);
    return {
      data: rows.map((row) => this.publicComment(row)),
      meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    };
  }

  async addComment(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['body']);
    const text = cleanText(dto.body, {
      min: 1, max: 2000, code: 'INVALID_COMMENT',
      ar: 'تعليق المهمة مطلوب (حتى 2000 حرف)', en: 'Task comment is required (up to 2000 chars)',
    });
    return this.prisma.$transaction(async (tx) => {
      const task = await this.loadVisible(tx, actor, id);
      const row = await tx.opsTaskComment.create({
        data: {
          id: randomUUID(),
          taskId: id,
          authorUserId: actor.userId,
          authorRole: actor.adminRole ?? actor.role,
          body: text,
        },
        include: {
          author: {
            select: { id: true, nameAr: true, adminRole: true, isDemo: true },
          },
        },
      });
      await this.audit(tx, {
        taskId: id, action: 'task_commented', actor,
        fromStatus: task.status, toStatus: task.status,
        metadata: { commentId: row.id, isDemo: task.isDemo },
      });
      return this.publicComment(row);
    });
  }

  async hideComment(
    actor: AuthPrincipal, id: string, commentId: string, body: unknown,
  ) {
    const dto = asObject(body);
    rejectUnknown(dto, ['reason']);
    const reason = requiredReason(dto);
    return this.prisma.$transaction(async (tx) => {
      const task = await this.loadVisible(tx, actor, id);
      const comment = await tx.opsTaskComment.findFirst({
        where: { id: commentId, taskId: id },
      });
      if (!comment) {
        throw bilingualError(
          HttpStatus.NOT_FOUND, 'TASK_COMMENT_NOT_FOUND',
          'التعليق غير موجود', 'Comment not found',
        );
      }
      if (
        comment.authorUserId !== actor.userId
        && !hasPermission(actor.adminRole, 'tasks:assign')
      ) {
        throw forbidden(
          'TASK_COMMENT_HIDE_FORBIDDEN',
          'إخفاء تعليق غيرك يحتاج صلاحية إشرافية tasks:assign',
          'Hiding another staff member comment requires tasks:assign',
        );
      }
      if (comment.hiddenAt) {
        throw conflict(
          'TASK_COMMENT_ALREADY_HIDDEN',
          'التعليق مخفي أصلاً بسبب موثق',
          'Comment is already hidden with a documented reason',
        );
      }
      const row = await tx.opsTaskComment.update({
        where: { id: commentId },
        data: {
          hiddenAt: new Date(), hiddenByUserId: actor.userId,
          hiddenReason: reason,
        },
        include: {
          author: {
            select: { id: true, nameAr: true, adminRole: true, isDemo: true },
          },
        },
      });
      await this.audit(tx, {
        taskId: id, action: 'task_comment_hidden', actor,
        fromStatus: task.status, toStatus: task.status, reason,
        metadata: { commentId, isDemo: task.isDemo },
      });
      return this.publicComment(row);
    });
  }

  async auditTrail(
    actor: AuthPrincipal, id: string,
    query: Record<string, string | undefined>,
  ) {
    const unknown = Object.keys(query).filter((k) => !['page', 'pageSize'].includes(k));
    if (unknown.length) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${unknown[0]}`, `Unknown filter: ${unknown[0]}`);
    }
    await this.loadVisible(this.prisma, actor, id);
    const { page, pageSize } = this.pageOf(query);
    const [rows, total] = await Promise.all([
      this.prisma.opsTaskAuditLog.findMany({
        where: { taskId: id },
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.opsTaskAuditLog.count({ where: { taskId: id } }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id, action: row.action,
        actorUserId: row.actorUserId, actorRole: row.actorRole,
        fromStatus: row.fromStatus, toStatus: row.toStatus,
        reason: row.reason, metadata: row.metadata,
        at: row.at.toISOString(),
      })),
      meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    };
  }

  /**
   * فحص مهلة بطلب مشرف صريح (لا جدولة مدّعاة): ينبّه المسند إليه
   * أو المصعَّد إليه أو المنشئ عن متأخرة وقريبة المهلة عبر Outbox،
   * بمفتاح منع تكرار لكل مهمة ومهلة ومستلم فلا يتكرر عند إعادة
   * الفحص، ويدقَّق كل تنبيه جديد على مهمته.
   */
  async deadlineCheck(actor: AuthPrincipal, body: unknown) {
    const dto = body === undefined || body === null ? {} : asObject(body);
    rejectUnknown(dto, ['withinHours', 'scope']);
    // الدفعة 37: نطاق اختياري للجدولة (all افتراضياً كما كان العقد).
    const scope = dto.scope === undefined ? 'all' : dto.scope;
    if (scope !== 'all' && scope !== 'demo' && scope !== 'real') {
      throw bad(
        'INVALID_SCOPE',
        'نطاق البيانات: all أو demo أو real',
        'Scope must be all, demo or real',
      );
    }
    const withinHours = dto.withinHours === undefined ? 24 : dto.withinHours;
    if (
      typeof withinHours !== 'number' || !Number.isInteger(withinHours)
      || withinHours < 1 || withinHours > 168
    ) {
      throw bad(
        'INVALID_WITHIN_HOURS',
        'نافذة قرب المهلة بين ساعة و168 ساعة',
        'withinHours must be between 1 and 168',
      );
    }
    const now = new Date();
    const horizon = new Date(now.getTime() + withinHours * 3_600_000);
    return this.prisma.$transaction(async (tx) => {
      const tasks = await tx.opsTask.findMany({
        where: {
          status: { in: [...ACTIVE_STATUSES] },
          dueAt: { not: null, lte: horizon },
          ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
        },
        orderBy: [{ dueAt: 'asc' }, { seq: 'asc' }],
        take: 500,
      });
      let overdue = 0;
      let dueSoon = 0;
      let notified = 0;
      for (const task of tasks) {
        const isOverdue = !!task.dueAt && task.dueAt < now;
        if (isOverdue) overdue += 1;
        else dueSoon += 1;
        const recipient = task.assignedToUserId
          ?? task.escalatedToUserId ?? task.createdByUserId;
        const bucket = isOverdue ? 'overdue' : 'due_soon';
        const created = await this.notify(tx, {
          task, type: `ops_task_${bucket}`,
          recipients: [recipient],
          // فحص المشرف ينبّه حتى لو كان المشرف نفسه المسند إليه.
          actorId: '',
          dedupeSuffix: `${task.dueAt?.toISOString() ?? 'nodue'}`,
          titleAr: isOverdue
            ? `مهمة تشغيل متأخرة عن مهلتها: ${task.title.slice(0, 70)}`
            : `مهمة تشغيل تقترب مهلتها: ${task.title.slice(0, 70)}`,
          titleEn: isOverdue
            ? `Ops task overdue: ${task.title.slice(0, 70)}`
            : `Ops task due soon: ${task.title.slice(0, 70)}`,
          now,
        });
        if (created > 0) {
          notified += created;
          await this.audit(tx, {
            taskId: task.id, action: 'task_deadline_alerted', actor,
            fromStatus: task.status, toStatus: task.status,
            metadata: {
              bucket, dueAt: task.dueAt?.toISOString() ?? null,
              recipientUserId: recipient, isDemo: task.isDemo,
              trigger: actor.userId === SYSTEM_SCHEDULER_USER_ID
                ? 'scheduler_deadline_check'
                : 'supervisor_deadline_check',
            },
          });
        }
      }
      return {
        checkedAt: now.toISOString(),
        withinHours,
        scope,
        scanned: tasks.length,
        overdue,
        dueSoon,
        notified,
        noteAr:
          'فحص مهلة بطلب مشرف الآن، لا جدولة تلقائية مدّعاة؛ ' +
          'التنبيه داخلي عبر Outbox وبمفتاح منع تكرار فلا يتكرر ' +
          'عند إعادة الفحص للمهلة نفسها.',
      };
    });
  }

  /**
   * تصدير آمن بحد واقتطاع معلن وحماية حقن صيغ وبلا وصف أو
   * تعليقات أو بيانات حساسة، بصلاحية أضيق من القراءة وتدقيق
   * وصول كتقارير الدفعة 28.
   */
  async exportTasks(
    actor: AuthPrincipal,
    query: Record<string, string | undefined>,
  ): Promise<{
    body: string; contentType: string; filename: string;
    rowCount: number; truncated: boolean;
  }> {
    const { where } = this.parseFilters(actor, query, ['format', 'limit']);
    const format = query.format === undefined ? 'csv' : query.format;
    if (format !== 'csv' && format !== 'json') {
      throw bad('INVALID_FORMAT', 'صيغة التصدير csv أو json', 'Export format must be csv or json');
    }
    const limit = Math.max(
      1, Math.min(MAX_EXPORT_ROWS, Number(query.limit) || MAX_EXPORT_ROWS),
    );
    const now = new Date();
    const [rows, totalMatching] = await Promise.all([
      this.prisma.opsTask.findMany({
        where, include: TASK_INCLUDE,
        orderBy: [
          { dueAt: { sort: 'asc', nulls: 'last' } },
          { seq: 'desc' },
        ],
        take: limit + 1,
      }),
      this.prisma.opsTask.count({ where }),
    ]);
    const truncated = rows.length > limit;
    const capped = rows.slice(0, limit);
    const exportRows = capped.map((row) => {
      const pub = this.publicTask(row, now);
      return {
        id: pub.id,
        title: pub.title,
        category: pub.category,
        priority: pub.priority,
        status: pub.status,
        entity_type: pub.entityType ?? '',
        entity_ref: pub.entityRef ?? '',
        is_demo: pub.isDemo,
        assigned_to_user_id: pub.assignedTo?.id ?? '',
        created_by_user_id: pub.createdBy?.id ?? '',
        due_at: pub.dueAt ?? '',
        overdue: pub.overdue,
        escalation_level: pub.escalationLevel,
        created_at: pub.createdAt,
        updated_at: pub.updatedAt,
        completed_at: pub.completedAt ?? '',
      };
    });
    await this.prisma.reportAuditLog.create({
      data: {
        id: randomUUID(),
        actorUserId: actor.userId,
        actorRole: actor.role,
        adminRole: actor.adminRole ?? null,
        action: 'report_export',
        reportKind: 'ops_tasks',
        filters: {
          format, limit, truncated, totalMatching,
          status: query.status ?? null,
          priority: query.priority ?? null,
          category: query.category ?? null,
          entityType: query.entityType ?? null,
          scope: query.scope ?? 'all',
          overdueOnly: query.overdueOnly ?? null,
          hasQuery: !!query.q,
        } as Prisma.InputJsonValue,
        rowCount: exportRows.length,
      },
    });
    if (format === 'json') {
      return {
        body: JSON.stringify({
          exportedAt: now.toISOString(),
          totalMatching,
          rowCount: exportRows.length,
          truncated,
          limit,
          noteAr:
            'تصدير مهام تشغيل بلا وصف أو تعليقات أو هاتف/عنوان عميل؛ ' +
            'التجريبي موسوم is_demo.',
          rows: exportRows,
        }, null, 2),
        contentType: 'application/json; charset=utf-8',
        filename: 'yemen-market-ops-tasks.json',
        rowCount: exportRows.length,
        truncated,
      };
    }
    const headers = exportRows.length
      ? Object.keys(exportRows[0])
      : ['id', 'title', 'category', 'priority', 'status', 'is_demo'];
    return {
      body: toCsv(headers, exportRows as Array<Record<string, unknown>>),
      contentType: 'text/csv; charset=utf-8',
      filename: 'yemen-market-ops-tasks.csv',
      rowCount: exportRows.length,
      truncated,
    };
  }
}
