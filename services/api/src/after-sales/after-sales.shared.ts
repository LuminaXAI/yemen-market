import { HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { bilingualError } from '../common/errors';

/**
 * أدوات مشتركة لما بعد البيع (الدفعة 13): تحقق مدخلات، تدقيق،
 * وإشعارات Outbox داخل معاملة القرار نفسها فلا إشعار لحدث لم
 * ينجح ولا تكرار عند إعادة المحاولة (dedupe فريد).
 */
export type Tx = Prisma.TransactionClient;
export const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };

export function bad(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}
export function conflict(code: string, ar: string, en: string) {
  return bad(code, ar, en, HttpStatus.CONFLICT);
}
export function notFound(code: string, ar: string, en: string) {
  return bad(code, ar, en, HttpStatus.NOT_FOUND);
}
export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
export function rejectUnknown(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
export function requiredText(
  v: unknown, min: number, max: number, code: string, ar: string, en: string,
): string {
  const text = typeof v === 'string' ? v.trim() : '';
  if (text.length < min || text.length > max) throw bad(code, ar, en);
  return text;
}
export function optionalText(
  v: unknown, max: number, code: string, ar: string, en: string,
): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v.trim().length > max) throw bad(code, ar, en);
  return v.trim() || undefined;
}
export function reasonOf(body: Record<string, unknown>): string {
  return requiredText(body.reason, 3, 500, 'REASON_REQUIRED',
    'السبب مطلوب ويجب أن يكون واضحاً', 'A clear reason is required');
}
export function idempotencyOf(
  body: Record<string, unknown>, header?: string,
): string | undefined {
  const raw = header ?? body.idempotencyKey;
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(raw.trim())) {
    throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار غير صالح', 'Invalid idempotency key');
  }
  return raw.trim();
}
export function intOf(v: unknown, code: string, ar: string, en: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw bad(code, ar, en);
  return v;
}
export function enumOf<T extends string>(
  v: unknown, allowed: readonly T[], code: string, ar: string, en: string,
): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) throw bad(code, ar, en);
  return v as T;
}

export interface Actor { userId: string; role: string; sellerId?: string }

export async function auditAfterSales(
  tx: Tx,
  input: {
    entityType: string; entityId: string; action: string; actor: Actor;
    fromStatus?: string | null; toStatus?: string | null; reason?: string;
    idempotencyKey?: string; metadata?: Record<string, unknown>; now: Date;
  },
): Promise<void> {
  await tx.afterSalesAuditLog.create({
    data: {
      id: randomUUID(),
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus ?? null,
      reason: input.reason ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      at: input.now,
    },
  });
}

/** replay بمفتاح تدقيق: true إن نُفّذت العملية نفسها من قبل. */
export async function idempotentReplay(
  tx: Tx,
  key: string | undefined,
  entityType: string,
  entityId: string,
  action: string,
): Promise<boolean> {
  if (!key) return false;
  const existing = await tx.afterSalesAuditLog.findUnique({
    where: { idempotencyKey: key },
    select: { entityType: true, entityId: true, action: true },
  });
  if (!existing) return false;
  if (existing.entityType !== entityType || existing.entityId !== entityId
    || existing.action !== action) {
    throw conflict('IDEMPOTENCY_KEY_REUSED',
      'مفتاح عدم التكرار مستخدم لعملية مختلفة',
      'Idempotency key was used for a different operation');
  }
  return true;
}

export async function enqueueAfterSalesNotifications(
  tx: Tx,
  input: {
    aggregateType: string; aggregateId: string; type: string;
    titleAr: string; titleEn: string;
    recipients: Map<string, string>;
    orderId?: string; orderNumber?: string;
    dedupeSuffix: string; now: Date;
  },
): Promise<void> {
  if (input.recipients.size === 0) return;
  await tx.outboxEvent.createMany({
    data: [...input.recipients.entries()].map(([userId, role]) => {
      const dedupeKey =
        `outbox:${input.type}:${input.aggregateId}:${input.dedupeSuffix}:${userId}`;
      return {
        id: randomUUID(),
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        eventType: input.type,
        recipientUserId: userId,
        recipientRole: role,
        orderId: input.orderId ?? null,
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId,
          role,
          type: input.type,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          ...(input.orderId ? { orderId: input.orderId } : {}),
          ...(input.orderNumber ? { orderNumber: input.orderNumber } : {}),
          channel: 'in_app',
          fcmStatus: 'not_configured',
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
}

/** مستلمون: عميل محدد وبائعو متجر وإدارة حسب الحاجة، بلا تكرار. */
export async function caseRecipients(
  tx: Tx,
  input: { customerId?: string; sellerId?: string; includeAdmins?: boolean },
): Promise<Map<string, string>> {
  const recipients = new Map<string, string>();
  if (input.customerId) recipients.set(input.customerId, 'customer');
  if (input.sellerId) {
    const sellers = await tx.user.findMany({
      where: { role: 'seller', sellerId: input.sellerId },
      select: { id: true },
    });
    for (const s of sellers) recipients.set(s.id, 'seller');
  }
  if (input.includeAdmins) {
    const admins = await tx.user.findMany({
      where: { role: 'admin' },
      select: { id: true },
    });
    for (const a of admins) recipients.set(a.id, 'admin');
  }
  return recipients;
}

/** فصل أشخاص قدر الإمكان: يُفرض متى وُجدت إدارة أخرى، ويُدقَّق دائماً. */
export async function assertSeparation(
  tx: Tx,
  actor: Actor,
  otherUserId: string | null | undefined,
  ar: string,
  en: string,
): Promise<void> {
  if (!otherUserId || otherUserId !== actor.userId) return;
  // الدفعة 18: بديل مؤهل = موظف مالية/مالك نشط آخر فقط.
  const eligibleOthers = await tx.user.count({
    where: {
      role: 'admin', adminStatus: 'active',
      adminRole: { in: ['owner', 'finance'] },
      id: { not: actor.userId },
    },
  });
  if (eligibleOthers > 0) throw conflict('SEPARATION_OF_DUTIES_REQUIRED', ar, en);
}

export async function loadPolicy(tx: Tx | Prisma.TransactionClient) {
  const policy = await tx.afterSalesPolicy.findUnique({ where: { id: 'default' } });
  if (policy) return policy;
  return tx.afterSalesPolicy.create({ data: { id: 'default' } });
}

export function stringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}
