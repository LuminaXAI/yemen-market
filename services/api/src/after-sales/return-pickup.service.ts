import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { recordAssignmentBlocked } from '../driver-availability/availability-notifications';
import {
  DELIVERY_REPOSITORY, DeliveryRepository,
} from '../delivery/delivery.repository';
import { EvidenceSigningService } from './evidence-signing';
import {
  TX_OPTIONS, Tx, auditAfterSales, bad, conflict, enumOf, idempotencyOf,
  idempotentReplay, intOf, isRecord, notFound, optionalText,
  reasonOf, rejectUnknown, requiredText,
} from './after-sales.shared';
import {
  ACTIVE_PICKUP_STATUSES, PickupAudience, PickupRow, auditPickup,
  freezeReturnPayable, newPickupCode, notifyPickup, pickupCodeMatches,
  pickupInclude, presentPickupTask, settlePickupFeeOnCollect,
  unfreezeReturnPayable,
} from './return-pickup.shared';

export interface ReturnPickupTxTestHooks {
  /** حقن فشل اختباري بعد كتابة دفتر رسم الاستلام؛ لا يُمرَّر من API. */
  afterPickupFeeLedgerWritten?: () => void | Promise<void>;
  afterPickupCollectedWritten?: () => void | Promise<void>;
}

const EXTERNAL_CONDITIONS = [
  'sealed', 'opened', 'damaged_packaging', 'missing_parts_visible', 'other',
] as const;
const HANDOVER_TYPES = ['seller', 'warehouse', 'inspection_center'] as const;

/**
 * الدفعة 20: استلام الإرجاعات ميدانياً. تعيين سائق لإرجاع معتمد
 * فقط بموعد ونافذة، مهمة نشطة واحدة، خصوصية عميل مقلّصة قبل
 * القبول وبعد الانتهاء، رمز عميل منفصل بمحاولات محدودة، انتقالات
 * صارمة، حالة خارجية وصور أدلة خاصة، رسم استلام بلقطة الطلب
 * بتسوية مرة واحدة، وتسليم للبائع/مستودع/جهة فحص ثم فحص منفصل.
 * لا مخزون هنا أبداً؛ المخزون بعد فحص نهائي فقط.
 */
@Injectable()
export class ReturnPickupService {
  private readonly logger = new Logger(ReturnPickupService.name);
  testHooks?: ReturnPickupTxTestHooks;

  constructor(
    private readonly prisma: PrismaService,
    private readonly signing: EvidenceSigningService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly deliveryRepository: DeliveryRepository,
  ) {}

  private async processOutboxInline(): Promise<void> {
    if (process.env.OUTBOX_INLINE_PROCESSING === 'false') return;
    try {
      await this.deliveryRepository.processOutbox({
        limit: 50,
        workerId: `return-pickup-outbox-${randomUUID()}`,
        nowMs: Date.now(),
      });
    } catch (error) {
      this.logger.warn(`return pickup outbox inline deferred: ${String(error)}`);
    }
  }

  /** الدفعة 73: تسجيل منع تعيين استلام بعد تراجع معاملته. */
  private async noteBlocked(
    error: unknown, driverUserId: string, returnId: string,
  ): Promise<void> {
    const code = (error as { response?: { code?: string } })
      ?.response?.code;
    if (code !== 'DRIVER_UNAVAILABLE') return;
    await recordAssignmentBlocked(this.prisma, {
      driverUserId,
      contextType: 'return_pickup_assignment',
      contextId: returnId,
    }).catch((e: unknown) => {
      this.logger.warn(`pickup-blocked notice deferred: ${String(e)}`);
    });
    // بلا تصريف فوري تجنباً لدورة قفل مع تعيينات متوازية؛
    // العامل الدوري يسلّم الإشعار المحفوظ.
  }

  private async evidenceFor(taskId: string, audience: PickupAudience) {
    const rows = await this.prisma.evidenceFile.findMany({
      where: { entityType: 'return_pickup', entityId: taskId, status: 'uploaded' },
      orderBy: { seq: 'asc' },
    });
    return rows.map((e) => ({
      id: e.id, uploaderRole: e.uploaderRole, mimeType: e.mimeType,
      sizeBytes: e.sizeBytes, width: e.width, height: e.height,
      url: this.signing.viewUrl({
        evidenceId: e.id, entityType: 'return_pickup', entityId: taskId,
        audience,
      }),
      uploadedAt: e.uploadedAt?.toISOString() ?? null,
    }));
  }

  private async present(row: PickupRow, audience: PickupAudience, detail = false) {
    return presentPickupTask(
      row, audience, detail ? await this.evidenceFor(row.id, audience) : [],
    );
  }

  private parseWindow(dto: Record<string, unknown>): { from: Date; to: Date } {
    const fromText = requiredText(dto.scheduledFrom, 10, 64,
      'PICKUP_WINDOW_REQUIRED', 'بداية نافذة الاستلام مطلوبة',
      'Pickup window start is required');
    const toText = requiredText(dto.scheduledTo, 10, 64,
      'PICKUP_WINDOW_REQUIRED', 'نهاية نافذة الاستلام مطلوبة',
      'Pickup window end is required');
    const from = new Date(fromText);
    const to = new Date(toText);
    const now = Date.now();
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())
      || to.getTime() <= from.getTime()
      || to.getTime() - from.getTime() < 15 * 60_000
      || to.getTime() - from.getTime() > 12 * 3600_000
      || to.getTime() <= now
      || from.getTime() < now - 15 * 60_000
      || from.getTime() > now + 30 * 86_400_000) {
      throw bad('INVALID_PICKUP_WINDOW',
        'نافذة الاستلام غير صالحة: بداية قبل نهاية، بين ربع ساعة و12 ساعة، وليست في الماضي',
        'Invalid pickup window: start before end, 15 minutes to 12 hours, not in the past');
    }
    return { from, to };
  }

  private async lockReturn(tx: Tx, returnId: string) {
    await tx.$queryRaw`SELECT "id" FROM "return_requests" WHERE "id" = ${returnId} FOR UPDATE`;
    return tx.returnRequest.findUnique({
      where: { id: returnId },
      include: {
        order: { select: { id: true, orderNumber: true } },
        items: { orderBy: { seq: 'asc' } },
        pickupTasks: { orderBy: { seq: 'desc' } },
      },
    });
  }

  private async lockTask(tx: Tx, taskId: string): Promise<PickupRow | null> {
    await tx.$queryRaw`SELECT "id" FROM "return_pickup_tasks" WHERE "id" = ${taskId} FOR UPDATE`;
    return tx.returnPickupTask.findUnique({
      where: { id: taskId }, include: pickupInclude,
    });
  }

  private assertDriverOwns(user: AuthPrincipal, row: PickupRow): void {
    if (row.driverUserId !== user.userId) {
      throw notFound('RETURN_PICKUP_NOT_FOUND',
        'مهمة استلام الإرجاع غير موجودة', 'Return pickup task not found');
    }
  }

  /** إنشاء مهمة داخل معاملة مقفلة على الإرجاع (تعيين/إعادة تعيين). */
  private async createTask(
    tx: Tx,
    input: {
      user: AuthPrincipal; returnId: string; driverUserId: string;
      from: Date; to: Date; note?: string; reason: string;
      feeSettlementMethod?: string; now: Date; attemptNumber: number;
    },
  ): Promise<string> {
    const ret = await tx.returnRequest.findUniqueOrThrow({
      where: { id: input.returnId },
      include: { order: { select: { orderNumber: true } }, items: true },
    });
    // الدفعة 70: قفل صف السائق نفسه الذي يقفله تغيير
    // إتاحته وتعيين الشحنة؛ «غير متاح» السارية تمنع مهمة
    // استلام جديدة أيضاً ولا تمس مهمة قائمة.
    const drivers = await tx.$queryRaw<{ id: string; role: string }[]>`
      SELECT "id", "role" FROM "users"
      WHERE "id" = ${input.driverUserId} FOR UPDATE`;
    const driver = drivers[0];
    if (!driver || driver.role !== 'driver') {
      throw bad('DRIVER_NOT_FOUND', 'السائق المعيّن غير موجود أو ليس سائقاً',
        'Assigned driver does not exist or is not a driver');
    }
    const availability = await tx.driverAvailability.findUnique({
      where: { driverUserId: input.driverUserId },
      select: { status: true, unavailableUntil: true },
    });
    if (availability?.status === 'unavailable'
      && (!availability.unavailableUntil
        || availability.unavailableUntil.getTime() > Date.now())) {
      throw conflict('DRIVER_UNAVAILABLE',
        'السائق أعلن عدم إتاحته حالياً؛ اختر سائقاً آخر',
        'Driver declared unavailable; choose another driver');
    }
    // رسم الاستلام يُثبَّت عند أول تعيين من لقطة الإرجاع/الطلب،
    // ولا يتغير بتغيّر جدول الرسوم أو إعادة التعيين لاحقاً.
    let feeAmount = ret.pickupFeeAmountYer;
    let feeBearer = ret.pickupFeeBearer;
    let feeMethod = ret.pickupFeeSettlementMethod;
    let feeStatus = ret.pickupFeeSettlementStatus;
    if (feeStatus === 'not_set') {
      feeAmount = ret.deliveryFeeChargedYer ?? 0;
      feeBearer = ret.deliveryFeeBearer ?? 'customer';
      if (feeAmount <= 0) {
        feeMethod = 'no_fee'; feeStatus = 'no_fee';
      } else if (feeBearer === 'customer') {
        feeMethod = input.feeSettlementMethod ?? 'cash_at_pickup';
        if (!['cash_at_pickup', 'deduct_from_refund'].includes(feeMethod)) {
          throw bad('INVALID_PICKUP_FEE_METHOD',
            'طريقة تسوية رسم العميل: نقد عند الاستلام أو خصم من الاسترداد',
            'Customer fee method: cash at pickup or deduct from refund');
        }
        feeStatus = feeMethod === 'deduct_from_refund'
          ? 'deduction_pending' : 'pending';
      } else if (feeBearer === 'seller') {
        feeMethod = 'seller_payable'; feeStatus = 'pending';
      } else {
        feeMethod = 'platform_cost'; feeStatus = 'pending';
      }
      await tx.returnRequest.update({
        where: { id: ret.id },
        data: {
          pickupFeeAmountYer: feeAmount, pickupFeeBearer: feeBearer,
          pickupFeeSettlementMethod: feeMethod,
          pickupFeeSettlementStatus: feeStatus,
          pickupFeeRemainingYer: feeAmount > 0 ? feeAmount : 0,
          updatedAt: input.now,
        },
      });
    } else if (input.feeSettlementMethod
      && input.feeSettlementMethod !== feeMethod) {
      throw conflict('PICKUP_FEE_METHOD_LOCKED',
        'طريقة تسوية رسم الاستلام مثبّتة من أول تعيين فلا تتغير',
        'Pickup fee settlement method is locked from first assignment');
    }
    // تجميد مستحق البائع مرة واحدة؛ يبقى عبر إعادة التعيين.
    if (ret.frozenYer <= 0 && !ret.payableId) {
      await freezeReturnPayable(tx, {
        returnId: ret.id, orderId: ret.orderId, sellerId: ret.sellerId,
        itemsTotalYer: ret.items.reduce((a, i) => a + i.lineAmountYer, 0),
        actor: input.user, reason: input.reason, now: input.now,
        orderNumber: ret.order.orderNumber,
      });
    }
    const taskId = randomUUID();
    const code = newPickupCode(taskId);
    await tx.returnPickupTask.create({
      data: {
        id: taskId, returnId: ret.id, driverUserId: input.driverUserId,
        assignedByUserId: input.user.userId, status: 'assigned',
        attemptNumber: input.attemptNumber,
        scheduledFrom: input.from, scheduledTo: input.to,
        assignmentNote: input.note ?? null,
        codeHash: code.hash, codeCiphertext: code.ciphertext,
        createdAt: input.now, updatedAt: input.now,
      },
    });
    await tx.returnRequest.update({
      where: { id: ret.id },
      data: {
        status: 'PICKUP_PENDING', pickupPendingAt: input.now,
        version: { increment: 1 }, updatedAt: input.now,
      },
    });
    return taskId;
  }

  async assign(user: AuthPrincipal, returnId: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'driverUserId', 'scheduledFrom', 'scheduledTo', 'note', 'reason',
      'feeSettlementMethod', 'idempotencyKey',
    ]);
    const driverUserId = requiredText(dto.driverUserId, 1, 128,
      'DRIVER_REQUIRED', 'السائق مطلوب', 'Driver is required');
    const { from, to } = this.parseWindow(dto);
    const note = optionalText(dto.note, 500, 'INVALID_NOTE',
      'ملاحظة التعيين طويلة', 'Assignment note is too long');
    const reason = dto.reason === undefined
      ? 'تعيين سائق لاستلام إرجاع معتمد' : reasonOf(dto);
    const feeSettlementMethod = dto.feeSettlementMethod === undefined
      ? undefined
      : enumOf(dto.feeSettlementMethod,
        ['cash_at_pickup', 'deduct_from_refund'] as const,
        'INVALID_PICKUP_FEE_METHOD', 'طريقة تسوية الرسم غير صالحة',
        'Invalid pickup fee settlement method');
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const ret = await this.lockReturn(tx, returnId);
      if (!ret) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
      if (key && await idempotentReplay(tx, key, 'return', returnId, 'return_pickup_assigned')) {
        const existing = ret.pickupTasks[0];
        if (existing) {
          return tx.returnPickupTask.findUniqueOrThrow({
            where: { id: existing.id }, include: pickupInclude,
          });
        }
      }
      if (!['APPROVED', 'PICKUP_PENDING'].includes(ret.status)) {
        throw conflict('RETURN_NOT_APPROVED_FOR_PICKUP',
          'تعيين سائق الاستلام لإرجاع معتمد فقط',
          'Pickup driver assignment requires an approved return');
      }
      const active = ret.pickupTasks.find(
        (t) => (ACTIVE_PICKUP_STATUSES as readonly string[]).includes(t.status),
      );
      if (active) {
        throw conflict('RETURN_PICKUP_ALREADY_ACTIVE',
          'توجد مهمة استلام نشطة لهذا الإرجاع؛ أعد التعيين أو ألغِ التعيين أولاً',
          'An active pickup task already exists; reassign or cancel it first');
      }
      const taskId = await this.createTask(tx, {
        user, returnId, driverUserId, from, to, note, reason,
        feeSettlementMethod, now,
        attemptNumber: ret.pickupTasks.length + 1,
      });
      await auditPickup(tx, {
        taskId, action: 'return_pickup_assigned', actor: user,
        toStatus: 'assigned', reason, now,
        metadata: {
          returnId, driverUserId,
          scheduledFrom: from.toISOString(), scheduledTo: to.toISOString(),
        },
      });
      if (key) {
        await auditAfterSales(tx, {
          entityType: 'return', entityId: returnId,
          action: 'return_pickup_assigned', actor: user, reason,
          idempotencyKey: key, now, metadata: { taskId, driverUserId },
        });
      }
      await notifyPickup(tx, {
        taskId, returnId, orderId: ret.orderId,
        orderNumber: ret.order.orderNumber,
        type: 'return_pickup_assigned',
        titleAr: 'عُيّن سائق لاستلام إرجاعك في الموعد المحدد',
        titleEn: 'A driver was assigned to pick up your return',
        customerId: ret.customerId, sellerId: ret.sellerId,
        driverUserId, dedupeSuffix: 'assigned', now,
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS).catch(async (error: unknown) => {
      await this.noteBlocked(error, driverUserId, returnId);
      throw error;
    });
    await this.processOutboxInline();
    return this.present(saved, 'admin', true);
  }

  async reassign(user: AuthPrincipal, returnId: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'driverUserId', 'scheduledFrom', 'scheduledTo', 'note', 'reason',
      'idempotencyKey',
    ]);
    const driverUserId = requiredText(dto.driverUserId, 1, 128,
      'DRIVER_REQUIRED', 'السائق مطلوب', 'Driver is required');
    const { from, to } = this.parseWindow(dto);
    const note = optionalText(dto.note, 500, 'INVALID_NOTE',
      'ملاحظة التعيين طويلة', 'Assignment note is too long');
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const ret = await this.lockReturn(tx, returnId);
      if (!ret) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
      if (key && await idempotentReplay(tx, key, 'return', returnId, 'return_pickup_reassigned')) {
        const existing = ret.pickupTasks[0];
        if (existing) {
          return tx.returnPickupTask.findUniqueOrThrow({
            where: { id: existing.id }, include: pickupInclude,
          });
        }
      }
      const active = ret.pickupTasks.find(
        (t) => (ACTIVE_PICKUP_STATUSES as readonly string[]).includes(t.status),
      );
      if (!active || active.status === 'collected') {
        throw conflict('RETURN_PICKUP_NOT_REASSIGNABLE',
          'إعادة التعيين لمهمة نشطة لم تُستلم بعد فقط',
          'Reassignment requires an active task not yet collected');
      }
      await tx.returnPickupTask.update({
        where: { id: active.id },
        data: {
          status: 'cancelled', cancelledAt: now,
          cancelReason: `أُلغي لإعادة التعيين: ${reason}`,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await auditPickup(tx, {
        taskId: active.id, action: 'return_pickup_cancelled', actor: user,
        fromStatus: active.status, toStatus: 'cancelled', reason, now,
        metadata: { returnId, reassignedToDriverUserId: driverUserId },
      });
      const taskId = await this.createTask(tx, {
        user, returnId, driverUserId, from, to, note, reason, now,
        attemptNumber: ret.pickupTasks.length + 1,
      });
      await auditPickup(tx, {
        taskId, action: 'return_pickup_reassigned', actor: user,
        toStatus: 'assigned', reason, now,
        metadata: {
          returnId, driverUserId, previousTaskId: active.id,
          scheduledFrom: from.toISOString(), scheduledTo: to.toISOString(),
        },
      });
      if (key) {
        await auditAfterSales(tx, {
          entityType: 'return', entityId: returnId,
          action: 'return_pickup_reassigned', actor: user, reason,
          idempotencyKey: key, now, metadata: { taskId, driverUserId },
        });
      }
      await notifyPickup(tx, {
        taskId, returnId, orderId: ret.orderId,
        orderNumber: ret.order.orderNumber,
        type: 'return_pickup_reassigned',
        titleAr: 'أُعيد تعيين سائق استلام إرجاعك بموعد محدث',
        titleEn: 'Your return pickup driver was reassigned',
        customerId: ret.customerId, sellerId: ret.sellerId,
        driverUserId, dedupeSuffix: 'reassigned', now,
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS).catch(async (error: unknown) => {
      await this.noteBlocked(error, driverUserId, returnId);
      throw error;
    });
    await this.processOutboxInline();
    return this.present(saved, 'admin', true);
  }

  async cancelAssignment(
    user: AuthPrincipal, taskId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockTask(tx, taskId);
      if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      await this.lockReturn(tx, row.returnId);
      if (await idempotentReplay(tx, key, 'return_pickup', taskId, 'return_pickup_cancelled')) {
        return tx.returnPickupTask.findUniqueOrThrow({
          where: { id: taskId }, include: pickupInclude,
        });
      }
      if (!(ACTIVE_PICKUP_STATUSES as readonly string[]).includes(row.status)
        || row.status === 'collected') {
        throw conflict('RETURN_PICKUP_NOT_CANCELLABLE',
          'لا إلغاء تعيين بعد استلام المرتجع أو انتهاء المهمة',
          'Assignment cannot be cancelled after collection or completion');
      }
      await tx.returnPickupTask.update({
        where: { id: taskId },
        data: {
          status: 'cancelled', cancelledAt: now, cancelReason: reason,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await tx.returnRequest.update({
        where: { id: row.returnId },
        data: { status: 'APPROVED', version: { increment: 1 }, updatedAt: now },
      });
      // إلغاء التعيين بقرار إدارة يفك التجميد؛ إعادة تعيين لاحقة
      // تجمّد من جديد، ورسم الاستلام يبقى مثبّتاً بلا تسوية.
      await unfreezeReturnPayable(tx, {
        returnId: row.returnId, actor: user, reason, now,
        orderNumber: row.returnRequest.order.orderNumber,
      });
      await tx.returnRequest.update({
        where: { id: row.returnId },
        data: { payableId: null, paidAtRiskYer: 0, updatedAt: now },
      });
      await auditPickup(tx, {
        taskId, action: 'return_pickup_cancelled', actor: user,
        fromStatus: row.status, toStatus: 'cancelled', reason,
        idempotencyKey: key, now, metadata: { returnId: row.returnId },
      });
      await notifyPickup(tx, {
        taskId, returnId: row.returnId, orderId: row.returnRequest.orderId,
        orderNumber: row.returnRequest.order.orderNumber,
        type: 'return_pickup_cancelled',
        titleAr: 'أُلغي تعيين سائق استلام إرجاعك وسيُحدد موعد جديد',
        titleEn: 'Your return pickup assignment was cancelled',
        customerId: row.returnRequest.customerId,
        sellerId: row.returnRequest.sellerId,
        driverUserId: row.driverUserId,
        dedupeSuffix: 'cancelled', now,
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.present(saved, 'admin', true);
  }

  async reschedule(
    user: AuthPrincipal, taskId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['scheduledFrom', 'scheduledTo', 'reason', 'idempotencyKey']);
    const { from, to } = this.parseWindow(dto);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockTask(tx, taskId);
      if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      if (await idempotentReplay(tx, key, 'return_pickup', taskId, 'return_pickup_rescheduled')) {
        return row;
      }
      if (!['assigned', 'accepted', 'pickup_failed'].includes(row.status)) {
        throw conflict('RETURN_PICKUP_NOT_RESCHEDULABLE',
          'إعادة الجدولة قبل الخروج للاستلام أو بعد تعذر فقط',
          'Rescheduling requires an assigned, accepted, or failed task');
      }
      await tx.returnPickupTask.update({
        where: { id: taskId },
        data: {
          status: 'assigned', scheduledFrom: from, scheduledTo: to,
          acceptedAt: null, failedAt: null, failureReason: null,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await tx.returnRequest.update({
        where: { id: row.returnId },
        data: { status: 'PICKUP_PENDING', version: { increment: 1 }, updatedAt: now },
      });
      await auditPickup(tx, {
        taskId, action: 'return_pickup_rescheduled', actor: user,
        fromStatus: row.status, toStatus: 'assigned', reason,
        idempotencyKey: key, now,
        metadata: {
          returnId: row.returnId,
          scheduledFrom: from.toISOString(), scheduledTo: to.toISOString(),
        },
      });
      await notifyPickup(tx, {
        taskId, returnId: row.returnId, orderId: row.returnRequest.orderId,
        orderNumber: row.returnRequest.order.orderNumber,
        type: 'return_pickup_rescheduled',
        titleAr: 'أُعيدت جدولة استلام إرجاعك لموعد جديد',
        titleEn: 'Your return pickup was rescheduled',
        customerId: row.returnRequest.customerId,
        sellerId: row.returnRequest.sellerId,
        driverUserId: row.driverUserId,
        dedupeSuffix: `rescheduled-${row.version + 1}`, now,
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.present(saved, 'admin', true);
  }

  async listAdmin(query: Record<string, string | undefined>) {
    const where: { status?: string; driverUserId?: string } = {};
    if (query.status) {
      const valid = [
        'assigned', 'accepted', 'rejected', 'on_the_way', 'arrived',
        'pickup_failed', 'collected', 'delivered_to_inspection', 'cancelled',
      ];
      if (!valid.includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة مهمة استلام غير صالحة', 'Invalid pickup status');
      }
      where.status = query.status;
    }
    if (query.driverUserId) where.driverUserId = query.driverUserId;
    const rows = await this.prisma.returnPickupTask.findMany({
      where, include: pickupInclude, orderBy: { seq: 'desc' }, take: 200,
    });
    return Promise.all(rows.map((r) => this.present(r, 'admin')));
  }

  async getAdmin(taskId: string) {
    const row = await this.prisma.returnPickupTask.findUnique({
      where: { id: taskId }, include: pickupInclude,
    });
    if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
    return this.present(row, 'admin', true);
  }

  async listDriver(user: AuthPrincipal, query: Record<string, string | undefined>) {
    const rows = await this.prisma.returnPickupTask.findMany({
      where: {
        driverUserId: user.userId,
        ...(query.status ? { status: query.status } : {}),
      },
      include: pickupInclude, orderBy: { scheduledFrom: 'asc' }, take: 200,
    });
    return Promise.all(rows.map((r) => this.present(r, 'driver')));
  }

  async getDriver(user: AuthPrincipal, taskId: string) {
    const row = await this.prisma.returnPickupTask.findUnique({
      where: { id: taskId }, include: pickupInclude,
    });
    if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
    this.assertDriverOwns(user, row);
    return this.present(row, 'driver', true);
  }

  /** مهمة الإرجاع الحالية/الأخيرة للعميل أو البائع أو الإدارة. */
  async getForReturn(user: AuthPrincipal, returnId: string) {
    const ret = await this.prisma.returnRequest.findUnique({
      where: { id: returnId },
      select: { customerId: true, sellerId: true },
    });
    if (!ret) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
    const audience: PickupAudience = user.role === 'admin' ? 'admin'
      : user.role === 'seller' ? 'seller' : 'customer';
    const ok = user.role === 'admin'
      || (user.role === 'customer' && ret.customerId === user.userId)
      || (user.role === 'seller' && !!user.sellerId && ret.sellerId === user.sellerId);
    if (!ok) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
    const row = await this.prisma.returnPickupTask.findFirst({
      where: { returnId }, include: pickupInclude, orderBy: { seq: 'desc' },
    });
    if (!row) return null;
    return this.present(row, audience, true);
  }

  private parseExternalCondition(
    dto: Record<string, unknown>, row: PickupRow,
  ): { returnItemId: string; quantityCollected: number; externalCondition: string; note?: string }[] {
    if (!Array.isArray(dto.items) || dto.items.length === 0) {
      throw bad('EXTERNAL_CONDITION_REQUIRED',
        'تأكيد الحالة الخارجية لعناصر الاستلام مطلوب',
        'External condition confirmation for collected items is required');
    }
    const parsed = dto.items.map((raw) => {
      if (!isRecord(raw)) {
        throw bad('INVALID_EXTERNAL_CONDITION', 'تأكيد حالة عنصر غير صالح', 'Invalid item condition');
      }
      rejectUnknown(raw, ['returnItemId', 'quantityCollected', 'externalCondition', 'note']);
      const returnItemId = requiredText(raw.returnItemId, 1, 128,
        'RETURN_ITEM_REQUIRED', 'عنصر الإرجاع مطلوب', 'Return item is required');
      const quantityCollected = intOf(raw.quantityCollected,
        'INVALID_COLLECTED_QUANTITY', 'كمية الاستلام غير صالحة',
        'Collected quantity is invalid');
      const externalCondition = enumOf(raw.externalCondition, EXTERNAL_CONDITIONS,
        'INVALID_EXTERNAL_CONDITION',
        'الحالة الخارجية: مغلق أو مفتوح أو تغليف تالف أو نقص ظاهر أو أخرى',
        'External condition is invalid');
      const note = optionalText(raw.note, 500, 'INVALID_CONDITION_NOTE',
        'ملاحظة الحالة طويلة', 'Condition note is too long');
      if ((externalCondition === 'damaged_packaging'
        || externalCondition === 'missing_parts_visible' || externalCondition === 'other')
        && !note) {
        throw bad('CONDITION_NOTE_REQUIRED',
          'ملاحظة الحالة الخارجية مطلوبة عند التلف أو النقص الظاهر',
          'A condition note is required for visible damage or missing parts');
      }
      return { returnItemId, quantityCollected, externalCondition, note };
    });
    if (new Set(parsed.map((p) => p.returnItemId)).size !== parsed.length) {
      throw bad('DUPLICATE_RETURN_ITEM', 'عنصر الاستلام مكرر', 'Collected item duplicated');
    }
    for (const item of row.returnRequest.items) {
      const entry = parsed.find((p) => p.returnItemId === item.id);
      if (!entry || entry.quantityCollected !== item.quantity) {
        throw conflict('PICKUP_QUANTITY_MISMATCH',
          'كمية الاستلام يجب أن تطابق كمية الإرجاع المعتمدة لكل عنصر؛ التعذر الجزئي يُسجَّل تعذراً بسبب',
          'Collected quantity must match the approved return quantity per item; partial pickup is recorded as a failure with reason');
      }
    }
    if (parsed.length !== row.returnRequest.items.length) {
      throw conflict('PICKUP_ITEM_NOT_IN_RETURN',
        'عنصر استلام لا يخص هذا الإرجاع', 'Collected item is not in this return');
    }
    return parsed;
  }

  /** انتقالات السائق الصارمة؛ الاستلام برمز وحالة خارجية وصور ورسم. */
  async driverAction(
    user: AuthPrincipal, taskId: string,
    action: 'accept' | 'reject' | 'on_the_way' | 'arrived' | 'fail' | 'collect' | 'handover',
    body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'reason', 'code', 'items', 'feeCollectedYer', 'handoverType',
      'handoverNote', 'idempotencyKey',
    ]);
    const key = idempotencyOf(dto, headerKey);
    const auditAction = `return_pickup_${action}`;
    const now = new Date();
    let wrongCode = false;
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockTask(tx, taskId);
      if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      this.assertDriverOwns(user, row);
      await this.lockReturn(tx, row.returnId);
      const fresh = await tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
      if (await idempotentReplay(tx, key, 'return_pickup', taskId, auditAction)) {
        return fresh;
      }
      const transitions: Record<string, string[]> = {
        accept: ['assigned'],
        reject: ['assigned'],
        on_the_way: ['accepted'],
        arrived: ['on_the_way'],
        fail: ['accepted', 'on_the_way', 'arrived'],
        collect: ['arrived'],
        handover: ['collected'],
      };
      if (!transitions[action].includes(fresh.status)) {
        throw conflict('INVALID_PICKUP_TRANSITION',
          `لا يمكن تنفيذ ${action} من حالة المهمة الحالية ${fresh.status}`,
          `Cannot perform ${action} from pickup status ${fresh.status}`);
      }
      const reason = ['reject', 'fail'].includes(action)
        ? reasonOf(dto)
        : optionalText(dto.reason, 500, 'INVALID_REASON',
          'السبب طويل', 'Reason is too long') ?? `انتقال مهمة استلام ${action}`;
      const data: Record<string, unknown> = {
        version: { increment: 1 }, updatedAt: now,
      };
      let nextStatus = fresh.status;
      if (action === 'accept') {
        nextStatus = 'accepted'; data.status = nextStatus; data.acceptedAt = now;
      } else if (action === 'reject') {
        nextStatus = 'rejected'; data.status = nextStatus;
        data.rejectedAt = now; data.rejectionReason = reason;
        await tx.returnRequest.update({
          where: { id: fresh.returnId },
          data: { status: 'APPROVED', version: { increment: 1 }, updatedAt: now },
        });
      } else if (action === 'on_the_way') {
        nextStatus = 'on_the_way'; data.status = nextStatus; data.onTheWayAt = now;
      } else if (action === 'arrived') {
        nextStatus = 'arrived'; data.status = nextStatus; data.arrivedAt = now;
      } else if (action === 'fail') {
        nextStatus = 'pickup_failed'; data.status = nextStatus;
        data.failedAt = now; data.failureReason = reason;
      } else if (action === 'collect') {
        if (fresh.codeAttempts >= fresh.codeMaxAttempts) {
          throw conflict('PICKUP_CODE_LOCKED',
            'قُفل رمز الاستلام بعد محاولات خاطئة؛ اطلب إعادة توليده من العميل أو الإدارة',
            'Pickup code is locked; ask the customer or admin to regenerate it');
        }
        const code = typeof dto.code === 'string' ? dto.code.trim() : '';
        if (!pickupCodeMatches(taskId, code, fresh.codeHash)) {
          await tx.returnPickupTask.update({
            where: { id: taskId },
            data: { codeAttempts: { increment: 1 }, updatedAt: now },
          });
          await auditPickup(tx, {
            taskId, action: 'return_pickup_code_failed', actor: user,
            fromStatus: fresh.status, toStatus: fresh.status, now,
            metadata: {
              returnId: fresh.returnId,
              attempts: fresh.codeAttempts + 1,
              maxAttempts: fresh.codeMaxAttempts,
            },
          });
          wrongCode = true;
          return fresh;
        }
        const external = this.parseExternalCondition(dto, fresh);
        const evidenceCount = await tx.evidenceFile.count({
          where: {
            entityType: 'return_pickup', entityId: taskId, status: 'uploaded',
          },
        });
        if (evidenceCount < 1) {
          throw conflict('PICKUP_EVIDENCE_REQUIRED',
            'صورة دليل خاصة واحدة على الأقل مطلوبة قبل تأكيد الاستلام',
            'At least one private evidence photo is required before pickup confirmation');
        }
        const feeCollectedYer = dto.feeCollectedYer === undefined
          ? undefined
          : intOf(dto.feeCollectedYer, 'INVALID_PICKUP_FEE_COLLECTED',
            'مبلغ رسم الاستلام المحصّل غير صالح', 'Collected pickup fee is invalid');
        await settlePickupFeeOnCollect(tx, {
          task: fresh, actor: user, reason, now, feeCollectedYer,
        });
        await this.testHooks?.afterPickupFeeLedgerWritten?.();
        nextStatus = 'collected'; data.status = nextStatus;
        data.collectedAt = now; data.collectedByUserId = user.userId;
        data.collectionMethod = 'customer_code';
        data.externalCondition = external;
        data.codeVerifiedAt = now;
        await tx.returnRequest.update({
          where: { id: fresh.returnId },
          data: { status: 'PICKED_UP', version: { increment: 1 }, updatedAt: now },
        });
        for (const item of fresh.returnRequest.items) {
          await tx.returnItem.update({
            where: { id: item.id },
            data: { receivedQuantity: item.quantity, updatedAt: now },
          });
        }
      } else if (action === 'handover') {
        const handoverType = enumOf(dto.handoverType, HANDOVER_TYPES,
          'INVALID_HANDOVER_TYPE',
          'جهة التسليم: بائع أو مستودع أو جهة فحص',
          'Handover target: seller, warehouse, or inspection center');
        const handoverNote = optionalText(dto.handoverNote, 500,
          'INVALID_HANDOVER_NOTE', 'ملاحظة التسليم طويلة',
          'Handover note is too long');
        nextStatus = 'delivered_to_inspection'; data.status = nextStatus;
        data.handedOverAt = now; data.handoverType = handoverType;
        data.handoverNote = handoverNote ?? null;
        await tx.returnRequest.update({
          where: { id: fresh.returnId },
          data: {
            status: 'RECEIVED', receivedByUserId: user.userId,
            receivedAt: now, handoverType, handedOverAt: now,
            version: { increment: 1 }, updatedAt: now,
          },
        });
      }
      await tx.returnPickupTask.update({
        where: { id: taskId },
        data: data as never,
      });
      if (action === 'collect') {
        await this.testHooks?.afterPickupCollectedWritten?.();
      }
      await auditPickup(tx, {
        taskId, action: auditAction, actor: user,
        fromStatus: fresh.status, toStatus: nextStatus, reason,
        idempotencyKey: key, now,
        metadata: { returnId: fresh.returnId },
      });
      const titles: Record<string, [string, string]> = {
        accept: ['قبل السائق مهمة استلام إرجاعك', 'Driver accepted your return pickup'],
        reject: ['رفض السائق مهمة الاستلام وستعيد الإدارة التعيين', 'Driver rejected the pickup; admin will reassign'],
        on_the_way: ['السائق في الطريق لاستلام إرجاعك', 'Driver is on the way for your return pickup'],
        arrived: ['وصل السائق لاستلام إرجاعك', 'Driver arrived for your return pickup'],
        fail: ['تعذر استلام إرجاعك وسيُعاد جدولته', 'Your return pickup could not be completed'],
        collect: ['استلم السائق مرتجعك؛ الفحص والاسترداد منفصلان', 'Driver collected your return; inspection and refund are separate'],
        handover: ['سُلّم مرتجعك لجهة الفحص', 'Your return was handed over for inspection'],
      };
      await notifyPickup(tx, {
        taskId, returnId: fresh.returnId,
        orderId: fresh.returnRequest.orderId,
        orderNumber: fresh.returnRequest.order.orderNumber,
        type: auditAction, titleAr: titles[action][0], titleEn: titles[action][1],
        customerId: fresh.returnRequest.customerId,
        sellerId: ['reject', 'fail', 'collect', 'handover'].includes(action)
          ? fresh.returnRequest.sellerId : undefined,
        includeAdmins: ['reject', 'fail'].includes(action),
        dedupeSuffix: `${action}-${fresh.version + 1}`, now,
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS);
    if (wrongCode) {
      throw bad('INVALID_PICKUP_CODE', 'رمز استلام العميل غير صحيح',
        'Invalid customer pickup code');
    }
    await this.processOutboxInline();
    return this.present(saved, 'driver', true);
  }

  /** تجاوز إدارة مضبوط عند قفل الرمز/تعذر العميل، بسبب مدقّق. */
  async adminOverrideCollect(
    user: AuthPrincipal, taskId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'items', 'feeCollectedYer', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockTask(tx, taskId);
      if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      await this.lockReturn(tx, row.returnId);
      const fresh = await tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
      if (await idempotentReplay(tx, key, 'return_pickup', taskId, 'return_pickup_admin_override_collect')) {
        return fresh;
      }
      if (!['accepted', 'on_the_way', 'arrived', 'pickup_failed'].includes(fresh.status)) {
        throw conflict('INVALID_PICKUP_TRANSITION',
          'تجاوز الإدارة لاستلام مهمة مقبولة نشطة فقط',
          'Admin override requires an accepted active pickup task');
      }
      const external = this.parseExternalCondition(dto, fresh);
      const feeCollectedYer = dto.feeCollectedYer === undefined
        ? undefined
        : intOf(dto.feeCollectedYer, 'INVALID_PICKUP_FEE_COLLECTED',
          'مبلغ رسم الاستلام المحصّل غير صالح', 'Collected pickup fee is invalid');
      await settlePickupFeeOnCollect(tx, {
        task: fresh, actor: user, reason, now, feeCollectedYer,
      });
      await this.testHooks?.afterPickupFeeLedgerWritten?.();
      await tx.returnPickupTask.update({
        where: { id: taskId },
        data: {
          status: 'collected', collectedAt: now,
          collectedByUserId: user.userId,
          collectionMethod: 'admin_override',
          externalCondition: external as never,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await tx.returnRequest.update({
        where: { id: fresh.returnId },
        data: { status: 'PICKED_UP', version: { increment: 1 }, updatedAt: now },
      });
      for (const item of fresh.returnRequest.items) {
        await tx.returnItem.update({
          where: { id: item.id },
          data: { receivedQuantity: item.quantity, updatedAt: now },
        });
      }
      await auditPickup(tx, {
        taskId, action: 'return_pickup_admin_override_collect', actor: user,
        fromStatus: fresh.status, toStatus: 'collected', reason,
        idempotencyKey: key, now, metadata: { returnId: fresh.returnId },
      });
      await notifyPickup(tx, {
        taskId, returnId: fresh.returnId,
        orderId: fresh.returnRequest.orderId,
        orderNumber: fresh.returnRequest.order.orderNumber,
        type: 'return_pickup_collected',
        titleAr: 'استُلم مرتجعك بتوثيق إدارة؛ الفحص والاسترداد منفصلان',
        titleEn: 'Your return was collected with admin documentation',
        customerId: fresh.returnRequest.customerId,
        sellerId: fresh.returnRequest.sellerId,
        driverUserId: fresh.driverUserId,
        dedupeSuffix: 'admin-override-collect', now,
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.present(saved, 'admin', true);
  }

  /** إعادة توليد رمز العميل تبطل القديم وتصفّر المحاولات، مدققة. */
  async regenerateCode(
    user: AuthPrincipal, taskId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = user.role === 'admin'
      ? reasonOf(dto)
      : optionalText(dto.reason, 500, 'INVALID_REASON',
        'السبب طويل', 'Reason is too long') ?? 'طلب العميل رمز استلام جديداً';
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockTask(tx, taskId);
      if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      const ok = user.role === 'admin'
        || (user.role === 'customer'
          && row.returnRequest.customerId === user.userId);
      if (!ok) {
        throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      }
      if (!(ACTIVE_PICKUP_STATUSES as readonly string[]).includes(row.status)
        || row.status === 'collected' || row.codeVerifiedAt) {
        throw conflict('PICKUP_CODE_NOT_REGENERABLE',
          'إعادة توليد الرمز لمهمة نشطة لم تُستلم بعد فقط',
          'Code regeneration requires an active task not yet collected');
      }
      const code = newPickupCode(taskId);
      await tx.returnPickupTask.update({
        where: { id: taskId },
        data: {
          codeHash: code.hash, codeCiphertext: code.ciphertext,
          codeAttempts: 0, codeVersion: { increment: 1 },
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await auditPickup(tx, {
        taskId, action: 'return_pickup_code_regenerated', actor: user,
        fromStatus: row.status, toStatus: row.status, reason,
        idempotencyKey: key, now,
        metadata: { returnId: row.returnId, codeVersion: row.codeVersion + 1 },
      });
      await notifyPickup(tx, {
        taskId, returnId: row.returnId,
        orderId: row.returnRequest.orderId,
        orderNumber: row.returnRequest.order.orderNumber,
        type: 'return_pickup_code_regenerated',
        titleAr: 'جُدّد رمز استلام إرجاعك؛ الرمز القديم لم يعد صالحاً',
        titleEn: 'Your return pickup code was regenerated',
        customerId: row.returnRequest.customerId,
        dedupeSuffix: `code-${row.codeVersion + 1}`, now,
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.present(saved, user.role === 'admin' ? 'admin' : 'customer', true);
  }

  /** تأكيد البائع استلام المرتجع للفحص (بعد تسليم السائق أو تجاوزاً موثقاً). */
  async sellerReceive(
    user: AuthPrincipal, returnId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const ret = await this.lockReturn(tx, returnId);
      if (!ret || !user.sellerId || ret.sellerId !== user.sellerId) {
        throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
      }
      if (await idempotentReplay(tx, key, 'return', returnId, 'return_seller_received')) {
        const task = ret.pickupTasks[0];
        return task
          ? tx.returnPickupTask.findUniqueOrThrow({
            where: { id: task.id }, include: pickupInclude,
          })
          : null;
      }
      if (!['PICKED_UP', 'RECEIVED'].includes(ret.status)) {
        throw conflict('RETURN_NOT_PICKED_UP',
          'استلام البائع للفحص بعد استلام السائق المرتجع فقط',
          'Seller receipt for inspection requires driver collection first');
      }
      const task = ret.pickupTasks.find((t) => t.status === 'collected')
        ?? ret.pickupTasks[0];
      if (task?.status === 'collected') {
        await tx.returnPickupTask.update({
          where: { id: task.id },
          data: {
            status: 'delivered_to_inspection', handedOverAt: now,
            handoverType: 'seller',
            handoverNote: 'أكّد البائع الاستلام للفحص',
            version: { increment: 1 }, updatedAt: now,
          },
        });
      }
      await tx.returnRequest.update({
        where: { id: returnId },
        data: {
          status: 'RECEIVED', receivedAt: ret.receivedAt ?? now,
          receivedByUserId: ret.receivedByUserId ?? user.userId,
          handoverType: 'seller', handedOverAt: ret.handedOverAt ?? now,
          sellerReceivedByUserId: user.userId, sellerReceivedAt: now,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await auditAfterSales(tx, {
        entityType: 'return', entityId: returnId,
        action: 'return_seller_received', actor: user,
        fromStatus: ret.status, toStatus: 'RECEIVED', reason,
        idempotencyKey: key, now, metadata: { taskId: task?.id ?? null },
      });
      if (task) {
        await notifyPickup(tx, {
          taskId: task.id, returnId, orderId: ret.orderId,
          orderNumber: ret.order.orderNumber,
          type: 'return_seller_received',
          titleAr: 'استلم البائع مرتجعك للفحص',
          titleEn: 'Seller received your return for inspection',
          customerId: ret.customerId, includeAdmins: true,
          dedupeSuffix: 'seller-received', now,
        });
      }
      return task
        ? tx.returnPickupTask.findUniqueOrThrow({
          where: { id: task.id }, include: pickupInclude,
        })
        : null;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return saved ? this.present(saved, 'seller', true) : null;
  }

  /** توريد نقد رسم الاستلام من السائق للإدارة بمرجع/سبب موثق. */
  async feeRemitted(
    user: AuthPrincipal, taskId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'reference', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const reference = requiredText(dto.reference, 3, 120,
      'FEE_REMITTANCE_REFERENCE_REQUIRED',
      'مرجع توريد نقد رسم الاستلام مطلوب',
      'Pickup fee remittance reference is required');
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockTask(tx, taskId);
      if (!row) throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      await this.lockReturn(tx, row.returnId);
      const fresh = await tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
      if (await idempotentReplay(tx, key, 'return_pickup', taskId, 'return_pickup_fee_remitted')) {
        return fresh;
      }
      const ret = fresh.returnRequest;
      if (ret.pickupFeeSettlementStatus !== 'cash_collected_by_driver') {
        throw conflict('PICKUP_FEE_NOT_HELD_BY_DRIVER',
          'لا نقد رسم استلام بيد السائق لتوريده',
          'No pickup fee cash is held by the driver');
      }
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: 'return_pickup_fee_cash_remitted',
          partyType: 'driver', partyId: fresh.driverUserId,
          driverUserId: fresh.driverUserId, customerId: ret.customerId,
          sellerId: ret.sellerId, orderId: ret.orderId,
          returnId: ret.id, returnPickupTaskId: taskId,
          amountYer: -ret.pickupFeeCollectedYer, currency: 'YER',
          idempotencyKey: `financial:return-pickup-fee-remitted:${ret.id}`,
          metadata: {
            reason, reference, orderNumber: ret.order.orderNumber,
          },
          createdAt: now,
        },
      });
      await tx.returnRequest.update({
        where: { id: ret.id },
        data: {
          pickupFeeSettlementStatus: 'cash_remitted',
          pickupFeeRemittedAt: now, updatedAt: now,
        },
      });
      await auditPickup(tx, {
        taskId, action: 'return_pickup_fee_remitted', actor: user,
        fromStatus: fresh.status, toStatus: fresh.status, reason,
        idempotencyKey: key, now,
        metadata: { returnId: ret.id, reference, amountYer: ret.pickupFeeCollectedYer },
      });
      return tx.returnPickupTask.findUniqueOrThrow({
        where: { id: taskId }, include: pickupInclude,
      });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.present(saved, 'admin', true);
  }

  /** تحصيل إدارة لباقي رسم خُصم جزئياً من استرداد أصغر منه. */
  async recordFeeCash(
    user: AuthPrincipal, returnId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'reference', 'amountYer', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const reference = requiredText(dto.reference, 3, 120,
      'FEE_CASH_REFERENCE_REQUIRED', 'مرجع تحصيل باقي رسم الاستلام مطلوب',
      'Pickup fee cash reference is required');
    const amountYer = intOf(dto.amountYer, 'INVALID_PICKUP_FEE_AMOUNT',
      'مبلغ باقي رسم الاستلام غير صالح', 'Remaining pickup fee amount is invalid');
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const ret = await this.lockReturn(tx, returnId);
      if (!ret) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
      if (await idempotentReplay(tx, key, 'return', returnId, 'return_pickup_fee_cash_recorded')) {
        const task = ret.pickupTasks[0];
        return task
          ? tx.returnPickupTask.findUniqueOrThrow({
            where: { id: task.id }, include: pickupInclude,
          })
          : null;
      }
      if (!['partially_deducted', 'deduction_pending'].includes(
        ret.pickupFeeSettlementStatus,
      ) || amountYer !== ret.pickupFeeRemainingYer || amountYer <= 0) {
        throw conflict('PICKUP_FEE_REMAINING_MISMATCH',
          'المبلغ يجب أن يطابق باقي رسم الاستلام المستحق بالضبط',
          'Amount must exactly match the remaining pickup fee due');
      }
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: 'return_pickup_fee_cash_collected',
          partyType: 'platform', partyId: 'platform',
          customerId: ret.customerId, sellerId: ret.sellerId,
          orderId: ret.orderId, returnId: ret.id,
          returnPickupTaskId: ret.pickupTasks[0]?.id ?? null,
          amountYer, currency: 'YER',
          idempotencyKey: `financial:return-pickup-fee-remaining-cash:${ret.id}`,
          metadata: { reason, reference, orderNumber: ret.order.orderNumber },
          createdAt: now,
        },
      });
      await tx.returnRequest.update({
        where: { id: ret.id },
        data: {
          pickupFeeSettlementStatus: 'cash_remitted',
          pickupFeeCollectedYer: { increment: amountYer },
          pickupFeeRemainingYer: 0, pickupFeeSettledAt: now,
          pickupFeeRemittedAt: now, updatedAt: now,
        },
      });
      await auditAfterSales(tx, {
        entityType: 'return', entityId: returnId,
        action: 'return_pickup_fee_cash_recorded', actor: user, reason,
        idempotencyKey: key, now, metadata: { reference, amountYer },
      });
      const task = ret.pickupTasks[0];
      return task
        ? tx.returnPickupTask.findUniqueOrThrow({
          where: { id: task.id }, include: pickupInclude,
        })
        : null;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return saved ? this.present(saved, 'admin', true) : null;
  }
}
