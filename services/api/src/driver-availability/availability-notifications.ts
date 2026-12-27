import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { hasPermission, StaffRole } from '../auth/permissions';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 73: إشعارات إتاحة السائق الداخلية (فجوة تقرير 70:
 * لا إشعار عند تغير الإتاحة ولا عند منع التعيين).
 * - تغيّر إتاحة فعلي يصل Outbox داخلياً واحداً لكل موظف
 *   إدارة نشط يحمل delivery:read، داخل معاملة التغيير
 *   نفسها وبمفتاح منع تكرار مربوط بصف التدقيق.
 * - منع تعيين (شحنة/استلام إرجاع) يُسجَّل بعد تراجع معاملة
 *   التعيين في معاملة مستقلة تعيد التحقق تحت قفل صف
 *   السائق، وإشعار واحد للسائق لكل سياق وإصدار إتاحة فلا
 *   إغراق عند تكرار المحاولة. لا SMS/FCM ولا هاتف في النص.
 */
type Tx = Prisma.TransactionClient;

export const AVAILABILITY_CHANGED_TYPE = 'driver_availability_changed';
export const ASSIGNMENT_BLOCKED_TYPE = 'driver_assignment_blocked';
export const AVAILABILITY_EXPIRED_TYPE = 'driver_availability_expired';

function outboxRow(input: {
  aggregateId: string;
  eventType: string;
  recipientUserId: string;
  recipientRole: string;
  dedupeKey: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  linkPath: string;
  entityId: string;
  now: Date;
}) {
  return {
    id: randomUUID(),
    aggregateType: 'driver_availability',
    aggregateId: input.aggregateId,
    eventType: input.eventType,
    recipientUserId: input.recipientUserId,
    recipientRole: input.recipientRole,
    dedupeKey: input.dedupeKey,
    payload: {
      id: randomUUID(),
      userId: input.recipientUserId,
      role: input.recipientRole,
      type: input.eventType,
      titleAr: input.titleAr,
      titleEn: input.titleEn,
      bodyAr: input.bodyAr,
      bodyEn: input.bodyEn,
      linkPath: input.linkPath,
      entityType: 'driver_availability',
      entityId: input.entityId,
      channel: 'in_app',
      fcmStatus: 'not_configured',
      dedupeKey: input.dedupeKey,
      createdAt: input.now.toISOString(),
    },
    status: 'pending',
    attempts: 0,
    availableAt: input.now,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/** موظفو إدارة نشطون يحملون delivery:read وحدهم. */
export async function deliveryAdminRecipients(
  tx: Tx,
): Promise<{ id: string }[]> {
  const admins = await tx.user.findMany({
    where: { role: 'admin', adminStatus: 'active', accountStatus: 'active' },
    select: { id: true, adminRole: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 500,
  });
  return admins
    .filter((a) => hasPermission(
      (a.adminRole ?? undefined) as StaffRole | undefined, 'delivery:read'))
    .map((a) => ({ id: a.id }));
}

export async function enqueueAvailabilityChanged(
  tx: Tx,
  input: {
    driverUserId: string;
    driverNameAr: string | null;
    status: 'available' | 'unavailable';
    unavailableUntil: Date | null;
    auditId: string;
    now: Date;
  },
): Promise<number> {
  const recipients = await deliveryAdminRecipients(tx);
  if (recipients.length === 0) return 0;
  const name = input.driverNameAr?.trim() || 'سائق';
  const statusAr = input.status === 'available' ? 'متاح' : 'غير متاح';
  const statusEn = input.status === 'available' ? 'available' : 'unavailable';
  const untilAr = input.unavailableUntil
    ? ` حتى ${input.unavailableUntil.toISOString()}` : '';
  const untilEn = input.unavailableUntil
    ? ` until ${input.unavailableUntil.toISOString()}` : '';
  const result = await tx.outboxEvent.createMany({
    data: recipients.map((r) => outboxRow({
      aggregateId: input.driverUserId,
      eventType: AVAILABILITY_CHANGED_TYPE,
      recipientUserId: r.id,
      recipientRole: 'admin',
      dedupeKey:
        `outbox:${AVAILABILITY_CHANGED_TYPE}:${input.auditId}:${r.id}`,
      titleAr: `تغيّرت إتاحة سائق: ${name} الآن ${statusAr}`,
      titleEn: `Driver availability changed: now ${statusEn}`,
      bodyAr:
        `أعلن ${name} أنه ${statusAr}${untilAr}. `
        + 'غير المتاح السارية تمنع تعيين مهام جديدة ولا تمس القائمة.',
      bodyEn:
        `A driver declared ${statusEn}${untilEn}. Active `
        + 'unavailability blocks new assignments only.',
      linkPath: '/driver-availability',
      entityId: input.driverUserId,
      now: input.now,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

/**
 * تسجيل منع تعيين بعد تراجع معاملته: يعيد التحقق من عدم
 * الإتاحة السارية تحت قفل صف السائق (فلا إشعار كاذب إن
 * تغيّرت الإتاحة بين المنع والتسجيل)، وإشعار/تدقيق واحد
 * لكل سياق وإصدار إتاحة مهما تكررت المحاولة أو تزامنت.
 */
export async function recordAssignmentBlocked(
  prisma: PrismaService,
  input: {
    driverUserId: string;
    contextType: 'shipment_assignment' | 'return_pickup_assignment';
    contextId: string;
  },
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const drivers = await tx.$queryRaw<{ id: string; role: string }[]>`
      SELECT "id", "role" FROM "users"
      WHERE "id" = ${input.driverUserId} FOR UPDATE`;
    if (drivers.length === 0 || drivers[0].role !== 'driver') return false;
    const availability = await tx.driverAvailability.findUnique({
      where: { driverUserId: input.driverUserId },
      select: { status: true, unavailableUntil: true, version: true },
    });
    const now = new Date();
    if (!availability || availability.status !== 'unavailable'
      || (availability.unavailableUntil
        && availability.unavailableUntil.getTime() <= now.getTime())) {
      return false;
    }
    const dedupeKey =
      `outbox:${ASSIGNMENT_BLOCKED_TYPE}:${input.contextType}:`
      + `${input.contextId}:${input.driverUserId}:v${availability.version}`;
    const contextAr = input.contextType === 'shipment_assignment'
      ? 'تعيين شحنة' : 'تعيين استلام إرجاع';
    const created = await tx.outboxEvent.createMany({
      data: [outboxRow({
        aggregateId: input.driverUserId,
        eventType: ASSIGNMENT_BLOCKED_TYPE,
        recipientUserId: input.driverUserId,
        recipientRole: 'driver',
        dedupeKey,
        titleAr: 'مُنع تعيين مهمة جديدة لعدم إتاحتك المعلنة',
        titleEn: 'A new assignment was blocked by your unavailability',
        bodyAr:
          `حاولت الإدارة ${contextAr} لك فمُنع لأنك أعلنت `
          + '«غير متاح». مهامك القائمة لم تتأثر؛ حدّث إتاحتك '
          + 'إن أصبحت متاحاً.',
        bodyEn:
          'Admin tried to assign you a new task and it was '
          + 'blocked because you declared unavailable. Current '
          + 'tasks are unaffected; update availability if free.',
        linkPath: '/availability',
        entityId: input.driverUserId,
        now,
      })],
      skipDuplicates: true,
    });
    if (created.count === 0) return false;
    await tx.driverAvailabilityAuditLog.create({
      data: {
        id: `davail-${randomUUID()}`,
        driverUserId: input.driverUserId,
        action: 'driver_assignment_blocked',
        status: 'unavailable',
        contextType: input.contextType,
        contextId: input.contextId,
      },
    });
    return true;
  }, { maxWait: 30_000, timeout: 30_000 });
}

/**
 * الدفعة 76: إشعار انتهاء عدم إتاحة واحد للسائق ولكل إدارة
 * delivery:read، بمفتاح مطالبة إصدار|نهاية فلا تكرار عند
 * إعادة الفحص/التزامن/إعادة التشغيل، ومدة جديدة بعد تمديد
 * (إصدار جديد) تستحق إشعاراً جديداً. بلا هاتف في النص.
 */
export async function enqueueAvailabilityExpired(
  tx: Tx,
  input: {
    driverUserId: string;
    driverNameAr: string | null;
    unavailableUntil: Date;
    claimKey: string;
    now: Date;
  },
): Promise<number> {
  const admins = await deliveryAdminRecipients(tx);
  const recipients = [
    { id: input.driverUserId, role: 'driver' },
    ...admins.map((a) => ({ id: a.id, role: 'admin' })),
  ];
  const name = input.driverNameAr?.trim() || 'سائق';
  const until = input.unavailableUntil.toISOString();
  const result = await tx.outboxEvent.createMany({
    data: recipients.map((r) => outboxRow({
      aggregateId: input.driverUserId,
      eventType: AVAILABILITY_EXPIRED_TYPE,
      recipientUserId: r.id,
      recipientRole: r.role,
      dedupeKey:
        `outbox:${AVAILABILITY_EXPIRED_TYPE}:${input.driverUserId}:`
        + `${input.claimKey}:${r.id}`,
      titleAr: r.role === 'driver'
        ? 'انتهت مدة عدم إتاحتك المعلنة؛ أنت متاح الآن'
        : `انتهت عدم إتاحة سائق: ${name} متاح الآن`,
      titleEn: r.role === 'driver'
        ? 'Your declared unavailability ended; you are available now'
        : 'A driver unavailability ended; available now',
      bodyAr:
        `انتهت مدة «غير متاح» المعلنة في ${until}، فأصبحت `
        + 'الإتاحة الفعلية «متاح» ويجوز تعيين مهام جديدة. '
        + 'حدّث إتاحتك إن ما زلت غير متاح.',
      bodyEn:
        `Declared unavailability ended at ${until}; effective `
        + 'availability is available and new assignments are '
        + 'allowed. Update it if still unavailable.',
      linkPath: r.role === 'driver'
        ? '/availability' : '/driver-availability',
      entityId: input.driverUserId,
      now: input.now,
    })),
    skipDuplicates: true,
  });
  return result.count;
}
