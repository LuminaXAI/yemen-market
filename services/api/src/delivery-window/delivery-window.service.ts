import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { deliveryAdminRecipients } from '../driver-availability/availability-notifications';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  adenToday, parseDeliveryWindow, presentDeliveryWindow,
} from './delivery-window-shared';

/**
 * الدفعة 72: تعديل العميل نافذة توصيل طلبه المفضلة قبل
 * إرسال الشحنة (قيد الانتظار/مؤكد/قيد التجهيز وبلا شحنة
 * مستلمة فأبعد). عزل مالك 404، جسم صارم، إعادة إرسال
 * مطابقة alreadyApplied بلا تدقيق ثانٍ، وتدقيق طلب
 * قائم. النافذة تفضيل لا وعد ولا رسم.
 */
function bad(code: string, ar: string, en: string,
  status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}

const EDITABLE = ['pending_confirmation', 'confirmed', 'preparing'];
const SHIPPED = [
  'picked_up', 'on_the_way', 'arrived', 'delivery_failed', 'delivered',
];

@Injectable()
export class DeliveryWindowService {
  constructor(private readonly prisma: PrismaService) {}

  async updateMine(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_DELIVERY_WINDOW',
        'بيانات نافذة التوصيل غير صالحة',
        'Invalid delivery window data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'deliveryWindow') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (!('deliveryWindow' in dto)) {
      throw bad('INVALID_DELIVERY_WINDOW',
        'نافذة التوصيل مطلوبة أو null للإلغاء',
        'Delivery window is required, or null to clear');
    }
    const window = parseDeliveryWindow(dto.deliveryWindow) ?? null;

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string;
        delivery_window_date: string | null;
        delivery_window_code: string | null;
      }[]>`SELECT "id", "status", "delivery_window_date",
              "delivery_window_code"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      const same = (order.delivery_window_date ?? null)
          === (window?.date ?? null)
        && (order.delivery_window_code ?? null)
          === (window?.code ?? null);
      if (same) {
        return {
          orderId: order.id,
          deliveryWindow:
            presentDeliveryWindow(
              order.delivery_window_date,
              order.delivery_window_code) ?? null,
          alreadyApplied: true,
        };
      }
      if (!EDITABLE.includes(order.status)) {
        throw bad('DELIVERY_WINDOW_LOCKED',
          'لا تُعدَّل نافذة التوصيل بعد إرسال الطلب أو إلغائه',
          'Delivery window cannot change after dispatch or cancellation',
          HttpStatus.CONFLICT);
      }
      const shipped = await tx.shipment.findFirst({
        where: { orderId: order.id, status: { in: SHIPPED } },
        select: { id: true },
      });
      if (shipped) {
        throw bad('DELIVERY_WINDOW_LOCKED',
          'الشحنة خرجت فلا تُعدَّل نافذة التوصيل',
          'Shipment already dispatched; window is locked',
          HttpStatus.CONFLICT);
      }
      await tx.order.update({
        where: { id: order.id },
        data: {
          deliveryWindowDate: window?.date ?? null,
          deliveryWindowCode: window?.code ?? null,
          deliveryWindowUpdatedAt: new Date(),
        },
      });
      await tx.orderAuditLog.create({
        data: {
          id: `ordlog-${randomUUID()}`,
          orderId: order.id,
          action: 'delivery_window_changed',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      return {
        orderId: order.id,
        deliveryWindow: window
          ? presentDeliveryWindow(window.date, window.code) ?? null
          : null,
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 154: تعديل العميل ملاحظة توصيل طلبه أو
   * مسحها قبل الإرسال. فحص الكود: ملاحظة الإتمام
   * قائمة وتظهر للسائق عند كشف المهمة، وتعديلها
   * بعد إنشاء الطلب لم يكن موجوداً. عزل مالك 404
   * موحد، جسم صارم {note} نص حتى 500 أو null،
   * إعادة مطابقة alreadyApplied بلا تدقيق ثانٍ،
   * قفل صف الطلب يسلسل التزامن، وتدقيق طلب بلا
   * نص الملاحظة داخل المعاملة نفسها. لا تغيير
   * عنوان أو رسم أو حالة، ولقطة عنوان الإتمام
   * (snapshotNotes) لا تُمسّ.
   */
  async updateDeliveryNote(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_DELIVERY_NOTE',
        'بيانات ملاحظة التوصيل غير صالحة',
        'Invalid delivery note data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'note') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (!('note' in dto)) {
      throw bad('INVALID_DELIVERY_NOTE',
        'ملاحظة التوصيل مطلوبة أو null للمسح',
        'Delivery note is required, or null to clear');
    }
    let note: string | null;
    if (dto.note === null) {
      note = null;
    } else if (typeof dto.note === 'string') {
      const trimmed = dto.note.trim();
      if (trimmed.length > 500
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)) {
        throw bad('INVALID_DELIVERY_NOTE',
          'ملاحظة التوصيل حتى 500 حرف وبلا HTML أو رموز تحكم',
          'Delivery note is up to 500 chars, no HTML or control chars');
      }
      note = trimmed || null;
    } else {
      throw bad('INVALID_DELIVERY_NOTE',
        'ملاحظة التوصيل نص أو null',
        'Delivery note must be text or null');
    }

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; notes: string | null;
        delivery_note_updated_at: Date | null;
      }[]>`SELECT "id", "status", "notes",
              "delivery_note_updated_at"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if ((order.notes ?? null) === note) {
        return {
          orderId: order.id,
          note: order.notes ?? null,
          deliveryNoteUpdatedAt:
            order.delivery_note_updated_at?.toISOString() ?? null,
          alreadyApplied: true,
        };
      }
      if (!EDITABLE.includes(order.status)) {
        throw bad('DELIVERY_NOTE_LOCKED',
          'لا تُعدَّل ملاحظة التوصيل بعد إرسال الطلب أو إلغائه',
          'Delivery note cannot change after dispatch or cancellation',
          HttpStatus.CONFLICT);
      }
      const shipped = await tx.shipment.findFirst({
        where: { orderId: order.id, status: { in: SHIPPED } },
        select: { id: true },
      });
      if (shipped) {
        throw bad('DELIVERY_NOTE_LOCKED',
          'الشحنة خرجت فلا تُعدَّل ملاحظة التوصيل',
          'Shipment already dispatched; note is locked',
          HttpStatus.CONFLICT);
      }
      const now = new Date();
      await tx.order.update({
        where: { id: order.id },
        data: { notes: note, deliveryNoteUpdatedAt: now },
      });
      await tx.orderAuditLog.create({
        data: {
          id: `ordlog-${randomUUID()}`,
          orderId: order.id,
          action: 'delivery_note_changed',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      return {
        orderId: order.id,
        note,
        deliveryNoteUpdatedAt: now.toISOString(),
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 158: تفضيل عميل لإعادة محاولة التوصيل
   * بعد تعذر التسليم. فحص الكود: انتقال
   * delivery_failed وإشعار العميل قائمان، لكن لا
   * قناة للعميل يعلن بها تفضيل إعادة المحاولة
   * إلا الدعم العام. عميل مالك وحده (غيره/الغائب
   * 404 موحد)، جسم صارم {preference, note?}،
   * شحنة أخيرة delivery_failed مقبولة وطلب
   * out_for_delivery فقط. تفضيل لا وعد موعد ولا
   * تغيير حالة أو رسم؛ تدقيق طلب بلا نص ملاحظة
   * وإشعار Outbox داخلي لإدارة delivery:read
   * وللسائق داخل معاملة واحدة. إعادة مطابقة
   * alreadyRecorded بلا أثر ثانٍ، وقفل صف الطلب
   * يسلسل التزامن.
   */
  async requestDeliveryRetry(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_DELIVERY_RETRY',
        'بيانات تفضيل إعادة المحاولة غير صالحة',
        'Invalid delivery retry data');
    }
    for (const key of Object.keys(dto)) {
      if (!['preference', 'note'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const preferences = {
      as_soon_as_possible: ['في أقرب وقت ممكن', 'As soon as possible'],
      tomorrow: ['غداً', 'Tomorrow'],
      contact_me_first: ['تواصلوا معي أولاً', 'Contact me first'],
    } as const;
    type RetryPreference = keyof typeof preferences;
    if (typeof dto.preference !== 'string'
      || !(dto.preference in preferences)) {
      throw bad('INVALID_DELIVERY_RETRY',
        'تفضيل إعادة المحاولة غير صالح',
        'Invalid delivery retry preference');
    }
    const preference = dto.preference as RetryPreference;
    let note: string | null = null;
    if (dto.note !== undefined && dto.note !== null) {
      if (typeof dto.note !== 'string') {
        throw bad('INVALID_DELIVERY_RETRY_NOTE',
          'ملاحظة إعادة المحاولة نص أو null',
          'Delivery retry note must be text or null');
      }
      const trimmed = dto.note.trim();
      if (trimmed.length > 500
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw bad('INVALID_DELIVERY_RETRY_NOTE',
          'ملاحظة إعادة المحاولة حتى 500 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Delivery retry note is up to 500 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    }
    const [labelAr, labelEn] = preferences[preference];
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        delivery_retry_preference: string | null;
        delivery_retry_note: string | null;
        delivery_retry_updated_at: Date | null;
      }[]>`SELECT "id", "status", "order_number",
              "delivery_retry_preference",
              "delivery_retry_note",
              "delivery_retry_updated_at"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.delivery_retry_preference === preference
        && (order.delivery_retry_note ?? null) === note) {
        return {
          orderId: order.id,
          preference,
          note,
          deliveryRetryUpdatedAt:
            order.delivery_retry_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      if (order.status !== 'out_for_delivery'
        || !shipment
        || shipment.status !== 'delivery_failed'
        || shipment.assignmentStatus !== 'accepted') {
        throw bad('DELIVERY_RETRY_NOT_ALLOWED',
          'تفضيل إعادة المحاولة بعد تعذر تسليم شحنة مقبولة فقط',
          'Retry preference is only after a failed accepted delivery',
          HttpStatus.CONFLICT);
      }
      const now = new Date();
      await tx.order.update({
        where: { id: order.id },
        data: {
          deliveryRetryPreference: preference,
          deliveryRetryNote: note,
          deliveryRetryUpdatedAt: now,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'delivery_retry_requested',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        { id: shipment.driverUserId, role: 'driver' },
      ];
      await tx.outboxEvent.createMany({
        data: recipients.map((r) => {
          const dedupeKey =
            `outbox:delivery_retry_requested:${auditId}:${r.id}`;
          return {
            id: randomUUID(),
            aggregateType: 'order',
            aggregateId: order.id,
            eventType: 'delivery_retry_requested',
            recipientUserId: r.id,
            recipientRole: r.role,
            orderId: order.id,
            shipmentId: shipment.id,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: r.id,
              role: r.role,
              type: 'delivery_retry_requested',
              titleAr:
                `تفضيل إعادة محاولة توصيل — طلب ${order.order_number}: ${labelAr}`,
              titleEn:
                `Delivery retry preference — order ${order.order_number}: ${labelEn}`,
              bodyAr:
                'أعلن العميل تفضيل إعادة المحاولة بعد تعذر '
                + 'التسليم؛ تفضيل لا وعد موعد، وحالة الشحنة '
                + 'والرسم بلا تغيير.',
              bodyEn:
                'The customer stated a retry preference after '
                + 'a failed delivery; it is a preference, not '
                + 'a promise, and shipment and fee are unchanged.',
              orderId: order.id,
              orderNumber: order.order_number,
              shipmentId: shipment.id,
              linkPath: r.role === 'admin' ? '/orders' : '/shipments',
              entityType: 'order',
              entityId: order.id,
              channel: 'in_app',
              fcmStatus: 'not_configured',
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
      return {
        orderId: order.id,
        preference,
        note,
        deliveryRetryUpdatedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 162: نقطة لقاء العميل أثناء خروج الشحنة.
   * فحص الكود: ملاحظة التوصيل قبل الإرسال (154)
   * مقفلة بعد الاستلام، ولا قناة للعميل يحدّث بها
   * مكان اللقاء والسائق في الطريق أو وصل إلا
   * الدعم العام. عميل مالك وحده (غيره/الغائب 404
   * موحد)، جسم صارم {note} نص حتى 300 حرف بلا
   * HTML أو رابط أو هاتف أو null للمسح، طلب
   * out_for_delivery وشحنة أخيرة on_the_way/arrived
   * مقبولة فقط. إرشاد لقاء لا تغيير عنوان أو رسم
   * أو حالة؛ تدقيق طلب بلا نص وإشعار Outbox داخلي
   * للسائق ولإدارة delivery:read داخل معاملة
   * واحدة بقفل صف الطلب، والبائع لا يراها. إعادة
   * مطابقة alreadyRecorded بلا أثر ثانٍ، وتغييرها
   * أو مسحها مسموح ما دامت الشحنة في الطريق/وصلت.
   */
  async updateMeetingPoint(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_MEETING_POINT',
        'بيانات نقطة اللقاء غير صالحة',
        'Invalid meeting point data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'note') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (!('note' in dto)) {
      throw bad('INVALID_MEETING_POINT',
        'نقطة اللقاء مطلوبة أو null للمسح',
        'Meeting point is required, or null to clear');
    }
    let note: string | null;
    if (dto.note === null) {
      note = null;
    } else if (typeof dto.note === 'string') {
      const trimmed = dto.note.trim();
      if (trimmed.length > 300
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw bad('INVALID_MEETING_POINT',
          'نقطة اللقاء حتى 300 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Meeting point is up to 300 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    } else {
      throw bad('INVALID_MEETING_POINT',
        'نقطة اللقاء نص أو null',
        'Meeting point must be text or null');
    }
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        meeting_point_note: string | null;
        meeting_point_updated_at: Date | null;
      }[]>`SELECT "id", "status", "order_number",
              "meeting_point_note", "meeting_point_updated_at"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if ((order.meeting_point_note ?? null) === note) {
        return {
          orderId: order.id,
          note,
          meetingPointUpdatedAt:
            order.meeting_point_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      if (order.status !== 'out_for_delivery'
        || !shipment
        || !['on_the_way', 'arrived'].includes(shipment.status)
        || shipment.assignmentStatus !== 'accepted') {
        throw bad('MEETING_POINT_NOT_ALLOWED',
          'نقطة اللقاء أثناء خروج شحنة مقبولة في الطريق أو واصلة فقط',
          'Meeting point is only while an accepted shipment is on the way or arrived',
          HttpStatus.CONFLICT);
      }
      const now = new Date();
      await tx.order.update({
        where: { id: order.id },
        data: { meetingPointNote: note, meetingPointUpdatedAt: now },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'meeting_point_updated',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        { id: shipment.driverUserId, role: 'driver' },
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
      ];
      await tx.outboxEvent.createMany({
        data: recipients.map((r) => {
          const dedupeKey =
            `outbox:meeting_point_updated:${auditId}:${r.id}`;
          return {
            id: randomUUID(),
            aggregateType: 'order',
            aggregateId: order.id,
            eventType: 'meeting_point_updated',
            recipientUserId: r.id,
            recipientRole: r.role,
            orderId: order.id,
            shipmentId: shipment.id,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: r.id,
              role: r.role,
              type: 'meeting_point_updated',
              titleAr:
                `حدّث العميل نقطة لقاء طلب ${order.order_number}`,
              titleEn:
                `Customer updated the meeting point for order ${order.order_number}`,
              bodyAr:
                'حدّث العميل إرشاد نقطة اللقاء أثناء التوصيل؛ '
                + 'يظهر في مهمة السائق، بلا تغيير عنوان أو رسم '
                + 'أو حالة.',
              bodyEn:
                'The customer updated the meeting-point guidance '
                + 'during delivery; it shows on the driver task, '
                + 'with no address, fee or status change.',
              orderId: order.id,
              orderNumber: order.order_number,
              shipmentId: shipment.id,
              linkPath: r.role === 'admin' ? '/orders' : '/shipments',
              entityType: 'order',
              entityId: order.id,
              channel: 'in_app',
              fcmStatus: 'not_configured',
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
      return {
        orderId: order.id,
        note,
        meetingPointUpdatedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 164: إشارة جاهزية العميل للقاء.
   * فحص الكود: نقطة لقاء (162) ومحاولة تواصل
   * السائق (163) قائمتان، لكن إشارة العميل أنه
   * جاهز للقاء الآن لم تكن موجودة. عميل مالك
   * وحده (غيره/الغائب 404 موحد)، جسم صارم {}
   * فارغ، طلب out_for_delivery وشحنة أخيرة
   * on_the_way/arrived مقبولة فقط. تدقيق طلب
   * وإشعار Outbox داخلي للسائق ولإدارة
   * delivery:read داخل معاملة واحدة بقفل صف
   * الطلب، والبائع لا يراها، بلا تغيير حالة أو
   * رسم. إعادة alreadyReady بلا أثر ثانٍ ولو بعد
   * التسليم.
   */
  async signalCustomerReady(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_CUSTOMER_READY',
        'بيانات إشارة الجاهزية غير صالحة',
        'Invalid customer-ready data');
    }
    for (const key of Object.keys(dto)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
        `Unknown field: ${key}`);
    }
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        customer_ready_at: Date | null;
        customer_ready_shipment_id: string | null;
      }[]>`SELECT "id", "status", "order_number",
              "customer_ready_at", "customer_ready_shipment_id"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.customer_ready_at) {
        return {
          orderId: order.id,
          shipmentId: order.customer_ready_shipment_id,
          customerReady: true,
          customerReadyAt: order.customer_ready_at.toISOString(),
          alreadyReady: true,
        };
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      if (order.status !== 'out_for_delivery'
        || !shipment
        || !['on_the_way', 'arrived'].includes(shipment.status)
        || shipment.assignmentStatus !== 'accepted') {
        throw bad('CUSTOMER_READY_NOT_ALLOWED',
          'إشارة الجاهزية أثناء خروج شحنة مقبولة في الطريق أو واصلة فقط',
          'Customer-ready is only while an accepted shipment is on the way or arrived',
          HttpStatus.CONFLICT);
      }
      const now = new Date();
      await tx.order.update({
        where: { id: order.id },
        data: {
          customerReadyAt: now,
          customerReadyShipmentId: shipment.id,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'customer_ready_signaled',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        { id: shipment.driverUserId, role: 'driver' },
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
      ];
      await tx.outboxEvent.createMany({
        data: recipients.map((r) => {
          const dedupeKey =
            `outbox:customer_ready_signaled:${auditId}:${r.id}`;
          return {
            id: randomUUID(),
            aggregateType: 'order',
            aggregateId: order.id,
            eventType: 'customer_ready_signaled',
            recipientUserId: r.id,
            recipientRole: r.role,
            orderId: order.id,
            shipmentId: shipment.id,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: r.id,
              role: r.role,
              type: 'customer_ready_signaled',
              titleAr:
                `العميل جاهز للقاء — طلب ${order.order_number}`,
              titleEn:
                `Customer is ready to meet — order ${order.order_number}`,
              bodyAr:
                'أشار العميل أنه جاهز للقاء السائق أثناء '
                + 'التوصيل؛ حالة الشحنة والرسم بلا تغيير.',
              bodyEn:
                'The customer signaled readiness to meet '
                + 'the driver during delivery; shipment '
                + 'and fee are unchanged.',
              orderId: order.id,
              orderNumber: order.order_number,
              shipmentId: shipment.id,
              linkPath: r.role === 'admin' ? '/orders' : '/shipments',
              entityType: 'order',
              entityId: order.id,
              channel: 'in_app',
              fcmStatus: 'not_configured',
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
      return {
        orderId: order.id,
        shipmentId: shipment.id,
        customerReady: true,
        customerReadyAt: now.toISOString(),
        alreadyReady: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 165: طلب العميل مهلة انتظار قصيرة.
   * فحص الكود: نقطة لقاء (162) وجاهزية عميل
   * (164) قائمتان، لكن طلب مهلة انتظار معلنة
   * أثناء الخروج لم يكن موجوداً. عميل مالك وحده
   * (غيره/الغائب 404 موحد)، جسم صارم
   * {minutes, note?} بدقائق معلنة 5/10/15
   * وملاحظة اختيارية حتى 300 حرف بلا HTML أو
   * رابط أو هاتف، طلب out_for_delivery وشحنة
   * أخيرة on_the_way/arrived مقبولة فقط. طلب لا
   * وعد ولا رسم ولا تغيير حالة؛ تدقيق طلب بلا
   * نص وإشعار Outbox داخلي للسائق ولإدارة
   * delivery:read داخل معاملة واحدة بقفل صف
   * الطلب، والبائع لا يراه. إعادة مطابقة
   * alreadyRecorded بلا أثر ثانٍ، وتغييره مسموح
   * ما دامت الشحنة في الطريق/واصلة.
   */
  async requestWait(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_WAIT_REQUEST',
        'بيانات طلب الانتظار غير صالحة',
        'Invalid wait request data');
    }
    for (const key of Object.keys(dto)) {
      if (!['minutes', 'note'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.minutes !== 'number'
      || ![5, 10, 15].includes(dto.minutes)) {
      throw bad('INVALID_WAIT_REQUEST',
        'مهلة الانتظار 5 أو 10 أو 15 دقيقة',
        'Wait request must be 5, 10 or 15 minutes');
    }
    const minutes = dto.minutes;
    let note: string | null = null;
    if (dto.note !== undefined && dto.note !== null) {
      if (typeof dto.note !== 'string') {
        throw bad('INVALID_WAIT_REQUEST_NOTE',
          'ملاحظة الانتظار نص أو null',
          'Wait request note must be text or null');
      }
      const trimmed = dto.note.trim();
      if (trimmed.length > 300
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw bad('INVALID_WAIT_REQUEST_NOTE',
          'ملاحظة الانتظار حتى 300 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Wait request note is up to 300 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    }
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        wait_request_minutes: number | null;
        wait_request_note: string | null;
        wait_request_updated_at: Date | null;
        wait_request_shipment_id: string | null;
      }[]>`SELECT "id", "status", "order_number",
              "wait_request_minutes", "wait_request_note",
              "wait_request_updated_at",
              "wait_request_shipment_id"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.wait_request_minutes === minutes
        && (order.wait_request_note ?? null) === note) {
        return {
          orderId: order.id,
          shipmentId: order.wait_request_shipment_id,
          minutes,
          note,
          waitRequestUpdatedAt:
            order.wait_request_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      if (order.status !== 'out_for_delivery'
        || !shipment
        || !['on_the_way', 'arrived'].includes(shipment.status)
        || shipment.assignmentStatus !== 'accepted') {
        throw bad('WAIT_REQUEST_NOT_ALLOWED',
          'طلب الانتظار أثناء خروج شحنة مقبولة في الطريق أو واصلة فقط',
          'Wait request is only while an accepted shipment is on the way or arrived',
          HttpStatus.CONFLICT);
      }
      const now = new Date();
      await tx.order.update({
        where: { id: order.id },
        data: {
          waitRequestMinutes: minutes,
          waitRequestNote: note,
          waitRequestUpdatedAt: now,
          waitRequestShipmentId: shipment.id,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'wait_requested',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        { id: shipment.driverUserId, role: 'driver' },
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
      ];
      await tx.outboxEvent.createMany({
        data: recipients.map((r) => {
          const dedupeKey =
            `outbox:wait_requested:${auditId}:${r.id}`;
          return {
            id: randomUUID(),
            aggregateType: 'order',
            aggregateId: order.id,
            eventType: 'wait_requested',
            recipientUserId: r.id,
            recipientRole: r.role,
            orderId: order.id,
            shipmentId: shipment.id,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: r.id,
              role: r.role,
              type: 'wait_requested',
              titleAr:
                `طلب انتظار ${minutes} دقائق — طلب ${order.order_number}`,
              titleEn:
                `Wait request ${minutes} minutes — order ${order.order_number}`,
              bodyAr:
                'طلب العميل مهلة انتظار قصيرة أثناء '
                + 'التوصيل؛ طلب لا وعد، وحالة الشحنة '
                + 'والرسم بلا تغيير.',
              bodyEn:
                'The customer requested a short wait '
                + 'during delivery; it is a request, not '
                + 'a promise, and shipment and fee are '
                + 'unchanged.',
              orderId: order.id,
              orderNumber: order.order_number,
              shipmentId: shipment.id,
              linkPath: r.role === 'admin' ? '/orders' : '/shipments',
              entityType: 'order',
              entityId: order.id,
              channel: 'in_app',
              fcmStatus: 'not_configured',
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
      return {
        orderId: order.id,
        shipmentId: shipment.id,
        minutes,
        note,
        waitRequestUpdatedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 166: تصحيح العميل عنوان توصيل طلبه
   * داخل المحافظة والمديرية نفسيهما قبل الاستلام.
   * فحص الكود: ملاحظة توصيل (154) ونقطة لقاء
   * (162) قائمتان، لكن تصحيح العنوان نفسه بعد
   * إنشاء الطلب لم يكن موجوداً. عميل مالك وحده
   * (غيره/الغائب 404 موحد)، جسم صارم
   * {address, landmark?} بلا HTML أو رابط أو
   * هاتف، طلب pending/confirmed/preparing وبلا
   * شحنة مستلمة فأبعد. المديرية ثابتة فالرسم
   * واللقطة المالية بلا تغيير؛ يُحدَّث العنوان
   * وشارع/معلم لقطة التوصيل ليراه السائق،
   * وتدقيق طلب بلا نص عنوان وإشعار Outbox
   * داخلي لإدارة delivery:read وللسائق المعيّن
   * المقبول إن وجد داخل معاملة واحدة بقفل صف
   * الطلب، والبائع لا يرى عدّاد التصحيح. إعادة
   * مطابقة alreadyApplied بلا أثر ثانٍ.
   */
  async correctAddress(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_ADDRESS_CORRECTION',
        'بيانات تصحيح العنوان غير صالحة',
        'Invalid address correction data');
    }
    for (const key of Object.keys(dto)) {
      if (!['address', 'landmark'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const clean = (value: unknown, min: number, max: number,
      code: string, ar: string, en: string): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') throw bad(code, ar, en);
      const trimmed = value.trim();
      if (trimmed.length < min || trimmed.length > max
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw bad(code, ar, en);
      }
      return trimmed || null;
    };
    const address = clean(dto.address, 3, 500,
      'INVALID_ADDRESS_CORRECTION',
      'العنوان المصحح من 3 إلى 500 حرف وبلا HTML أو رابط أو هاتف',
      'Corrected address is 3-500 chars, no HTML, link or phone');
    if (!address) {
      throw bad('INVALID_ADDRESS_CORRECTION',
        'العنوان المصحح مطلوب', 'Corrected address is required');
    }
    const landmark = clean(dto.landmark, 1, 200,
      'INVALID_ADDRESS_LANDMARK',
      'المعلم حتى 200 حرف وبلا HTML أو رابط أو هاتف',
      'Landmark is up to 200 chars, no HTML, link or phone');
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        address: string; snapshot_street: string | null;
        snapshot_landmark: string | null;
        address_correction_count: number;
        address_correction_updated_at: Date | null;
        address_correction_landmark: string | null;
      }[]>`SELECT "id", "status", "order_number", "address",
              "snapshot_street", "snapshot_landmark",
              "address_correction_count",
              "address_correction_updated_at",
              "address_correction_landmark"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.address === address
        && (order.address_correction_landmark ?? null) === landmark) {
        return {
          orderId: order.id,
          address,
          landmark,
          addressCorrectionCount: order.address_correction_count,
          addressCorrectionUpdatedAt:
            order.address_correction_updated_at?.toISOString() ?? null,
          alreadyApplied: true,
        };
      }
      if (!EDITABLE.includes(order.status)) {
        throw bad('ADDRESS_CORRECTION_LOCKED',
          'لا يُصحَّح العنوان بعد إرسال الطلب أو إلغائه',
          'Address cannot change after dispatch or cancellation',
          HttpStatus.CONFLICT);
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      if (shipment && SHIPPED.includes(shipment.status)) {
        throw bad('ADDRESS_CORRECTION_LOCKED',
          'الشحنة خرجت فلا يُصحَّح العنوان',
          'Shipment already dispatched; address is locked',
          HttpStatus.CONFLICT);
      }
      const now = new Date();
      const count = order.address_correction_count + 1;
      await tx.order.update({
        where: { id: order.id },
        data: {
          address,
          // لقطة إتمام كاملة فقط تُحدَّث؛ طلب مباشر بلا لقطة
          // يبقى بلا لقطة جزئية تخالف قيد الشكل.
          ...(order.snapshot_street
            ? { snapshotStreet: address, snapshotLandmark: landmark }
            : {}),
          addressCorrectionCount: count,
          addressCorrectionUpdatedAt: now,
          addressCorrectionLandmark: landmark,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'address_corrected',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:address_corrected:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'address_corrected',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: order.id,
              shipmentId: shipment?.id ?? null,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'address_corrected',
                titleAr:
                  `صحّح العميل عنوان توصيل طلب ${order.order_number}`,
                titleEn:
                  `Customer corrected the delivery address for order ${order.order_number}`,
                bodyAr:
                  'صحّح العميل العنوان داخل المديرية نفسها قبل '
                  + 'الاستلام؛ الرسم والحالة بلا تغيير، والعنوان '
                  + 'الجديد يظهر في عرض الطلب/المهمة.',
                bodyEn:
                  'The customer corrected the address within '
                  + 'the same district before pickup; fee and '
                  + 'status are unchanged and the new address '
                  + 'shows on the order/task view.',
                orderId: order.id,
                orderNumber: order.order_number,
                shipmentId: shipment?.id ?? null,
                linkPath: r.role === 'admin' ? '/orders' : '/shipments',
                entityType: 'order',
                entityId: order.id,
                channel: 'in_app',
                fcmStatus: 'not_configured',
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
      }
      return {
        orderId: order.id,
        address,
        landmark,
        addressCorrectionCount: count,
        addressCorrectionUpdatedAt: now.toISOString(),
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 168: إعلان العميل حالة استلام طلبه
   * بعد التسليم. فحص الكود: تسليم برمز ومراجعات
   * ومنازعات وإرجاعات قائمة، لكن إعلان حالة
   * الاستلام الفورية (سليم/تالف/ناقص/خاطئ) لم
   * يكن موجوداً. عميل مالك وحده (غيره/الغائب
   * 404 موحد)، جسم صارم {condition, note?}
   * بملاحظة اختيارية حتى 500 حرف بلا HTML أو
   * رابط أو هاتف، طلب delivered وشحنة أخيرة
   * delivered فقط. مرة واحدة: إعادة مطابقة
   * alreadyRecorded ولو اختلفت الملاحظة، وحالة
   * مختلفة بعدها 409. غير السليم ينشئ مهمة
   * تشغيل operations عالية الأولوية مرتبطة
   * بالطلب وتدقيق مهمة، وتدقيق طلب بلا نص
   * ملاحظة وإشعار Outbox داخلي لإدارة
   * delivery:read داخل معاملة واحدة بقفل صف
   * الطلب. لا نزاع أو إرجاع أو استرداد تلقائي
   * ولا تغيير حالة أو مال؛ البائع يرى الفئة فقط.
   */
  async reportReceiptCondition(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_RECEIPT_CONDITION',
        'بيانات حالة الاستلام غير صالحة',
        'Invalid receipt condition data');
    }
    for (const key of Object.keys(dto)) {
      if (!['condition', 'note'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const conditions = {
      intact: ['استلمته سليماً كاملاً', 'Received intact and complete'],
      damaged: ['وصل تالفاً', 'Arrived damaged'],
      missing_items: ['عناصر ناقصة', 'Missing items'],
      wrong_items: ['عناصر خاطئة', 'Wrong items'],
    } as const;
    type ReceiptCondition = keyof typeof conditions;
    if (typeof dto.condition !== 'string'
      || !(dto.condition in conditions)) {
      throw bad('INVALID_RECEIPT_CONDITION',
        'حالة الاستلام غير صالحة',
        'Invalid receipt condition');
    }
    const condition = dto.condition as ReceiptCondition;
    let note: string | null = null;
    if (dto.note !== undefined && dto.note !== null) {
      if (typeof dto.note !== 'string') {
        throw bad('INVALID_RECEIPT_CONDITION_NOTE',
          'ملاحظة حالة الاستلام نص أو null',
          'Receipt condition note must be text or null');
      }
      const trimmed = dto.note.trim();
      if (trimmed.length > 500
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw bad('INVALID_RECEIPT_CONDITION_NOTE',
          'ملاحظة حالة الاستلام حتى 500 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Receipt condition note is up to 500 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    }
    const [labelAr, labelEn] = conditions[condition];
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        customer_id: string;
        receipt_condition: string | null;
        receipt_condition_note: string | null;
        receipt_condition_at: Date | null;
        receipt_condition_shipment_id: string | null;
        receipt_condition_task_id: string | null;
      }[]>`SELECT "id", "status", "order_number", "customer_id",
              "receipt_condition", "receipt_condition_note",
              "receipt_condition_at",
              "receipt_condition_shipment_id",
              "receipt_condition_task_id"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.receipt_condition) {
        if (order.receipt_condition !== condition) {
          throw bad('RECEIPT_CONDITION_ALREADY_REPORTED',
            'أُعلنت حالة الاستلام أصلاً بحالة مختلفة',
            'Receipt condition was already reported differently',
            HttpStatus.CONFLICT);
        }
        return {
          orderId: order.id,
          shipmentId: order.receipt_condition_shipment_id,
          condition,
          note: order.receipt_condition_note,
          receiptConditionAt:
            order.receipt_condition_at?.toISOString() ?? null,
          taskId: order.receipt_condition_task_id,
          alreadyRecorded: true,
        };
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: { id: true, status: true, isDemoProvider: true },
      });
      if (order.status !== 'delivered'
        || !shipment || shipment.status !== 'delivered') {
        throw bad('RECEIPT_CONDITION_NOT_ALLOWED',
          'إعلان حالة الاستلام لطلب مسلّم فقط',
          'Receipt condition is only for a delivered order',
          HttpStatus.CONFLICT);
      }
      const customer = await tx.user.findUnique({
        where: { id: order.customer_id },
        select: { isDemo: true },
      });
      const now = new Date();
      let taskId: string | null = null;
      if (condition !== 'intact') {
        const task = await tx.opsTask.create({
          data: {
            id: randomUUID(),
            title: `حالة استلام: ${labelAr} — طلب ${order.order_number}`,
            description: note
              ? `${labelAr}. ملاحظة العميل: ${note}`
              : `${labelAr}. إعلان عميل بلا ملاحظة إضافية.`,
            category: 'operations',
            priority: 'high',
            status: 'open',
            entityType: 'order',
            entityId: order.id,
            entityRef: order.order_number,
            isDemo: shipment.isDemoProvider
              || (customer?.isDemo ?? false),
            createdByUserId: user.userId,
            createIdempotencyKey:
              `receipt-condition:${order.id}`,
            createFingerprint: condition,
            createdAt: now,
            updatedAt: now,
          },
        });
        taskId = task.id;
        await tx.opsTaskAuditLog.create({
          data: {
            id: randomUUID(),
            taskId: task.id,
            action: 'task_created',
            actorUserId: user.userId,
            actorRole: 'customer',
            fromStatus: null,
            toStatus: 'open',
            metadata: {
              category: 'operations', priority: 'high',
              entityType: 'order',
              entityRef: order.order_number,
              isDemo: task.isDemo,
              shipmentId: shipment.id,
              receiptCondition: condition,
            },
            at: now,
          },
        });
      }
      await tx.order.update({
        where: { id: order.id },
        data: {
          receiptCondition: condition,
          receiptConditionNote: note,
          receiptConditionAt: now,
          receiptConditionShipmentId: shipment.id,
          receiptConditionTaskId: taskId,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'receipt_condition_reported',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      if (admins.length > 0) {
        await tx.outboxEvent.createMany({
          data: admins.map((a) => {
            const dedupeKey =
              `outbox:receipt_condition:${auditId}:${a.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'receipt_condition_reported',
              recipientUserId: a.id,
              recipientRole: 'admin',
              orderId: order.id,
              shipmentId: shipment.id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: a.id,
                role: 'admin',
                type: 'receipt_condition_reported',
                titleAr:
                  `حالة استلام طلب ${order.order_number}: ${labelAr}`,
                titleEn:
                  `Receipt condition for order ${order.order_number}: ${labelEn}`,
                bodyAr:
                  'أعلن العميل حالة استلام طلبه بعد التسليم؛ '
                  + (taskId
                    ? 'أُنشئت مهمة تشغيل مرتبطة بالطلب، '
                    : 'لا مهمة تشغيل لحالة سليمة، ')
                  + 'وبلا نزاع أو استرداد تلقائي أو تغيير مال.',
                bodyEn:
                  'The customer reported the receipt '
                  + 'condition after delivery; '
                  + (taskId
                    ? 'an ops task was created for the order, '
                    : 'no ops task for an intact receipt, ')
                  + 'with no automatic dispute, refund or '
                  + 'money change.',
                orderId: order.id,
                orderNumber: order.order_number,
                shipmentId: shipment.id,
                linkPath: taskId ? '/tasks' : '/orders',
                entityType: taskId ? 'ops_task' : 'order',
                entityId: taskId ?? order.id,
                channel: 'in_app',
                fcmStatus: 'not_configured',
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
      }
      return {
        orderId: order.id,
        shipmentId: shipment.id,
        condition,
        note,
        receiptConditionAt: now.toISOString(),
        taskId,
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 170: إعلان العميل النقد الذي سيدفعه
   * عند التسليم والباقي الذي يحتاجه من السائق.
   * فحص الكود: تحصيل COD وتسويته قائمان، لكن
   * إعلان مبلغ نقد العميل مسبقاً ليحمل السائق
   * الباقي لم يكن موجوداً. عميل مالك وحده
   * (غيره/الغائب 404 موحد)، جسم صارم
   * {tenderedYer} صحيح لا يقل عن المستحق
   * المتبقي ولا يتجاوزه بأكثر من عشرة ملايين
   * ريال، طلب COD لم يُسلَّم ولم يبدأ تحصيله.
   * إعلان فقط: لا تحصيل ولا تغيير مستحق أو
   * حالة أو مال؛ تدقيق طلب بلا مبالغ وإشعار
   * Outbox داخلي لإدارة delivery:read
   * وللسائق المقبول إن وجد داخل معاملة واحدة
   * بقفل صف الطلب، والبائع لا يرى المبالغ.
   * إعادة مطابقة alreadyRecorded بلا أثر ثانٍ،
   * وتحديثه مسموح قبل التسليم والتحصيل.
   */
  async requestCodChange(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_COD_CHANGE_REQUEST',
        'بيانات إعلان نقد التسليم غير صالحة',
        'Invalid COD cash declaration data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'tenderedYer') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.tenderedYer !== 'number'
      || !Number.isInteger(dto.tenderedYer)
      || dto.tenderedYer < 1 || dto.tenderedYer > 100_000_000) {
      throw bad('INVALID_COD_TENDERED',
        'المبلغ النقدي المعلن صحيح من 1 إلى 100000000 ريال',
        'Declared cash must be an integer from 1 to 100000000 YER');
    }
    const tenderedYer = dto.tenderedYer;
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        payment_method: string; total_yer: number;
        wallet_paid_yer: number;
        cod_tendered_yer: number | null;
        cod_change_yer: number | null;
        cod_amount_due_snapshot_yer: number | null;
        cod_change_requested_at: Date | null;
        cod_change_shipment_id: string | null;
      }[]>`SELECT "id", "status", "order_number",
              "payment_method", "total_yer", "wallet_paid_yer",
              "cod_tendered_yer", "cod_change_yer",
              "cod_amount_due_snapshot_yer",
              "cod_change_requested_at", "cod_change_shipment_id"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.cod_tendered_yer === tenderedYer) {
        return {
          orderId: order.id,
          shipmentId: order.cod_change_shipment_id,
          tenderedYer,
          amountDueYer: order.cod_amount_due_snapshot_yer,
          changeYer: order.cod_change_yer,
          codChangeRequestedAt:
            order.cod_change_requested_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
          codDueYer: true, codCollectedYer: true,
        },
      });
      const amountDueYer = shipment
        ? shipment.codDueYer - shipment.codCollectedYer
        : order.total_yer - order.wallet_paid_yer;
      if (order.payment_method !== 'cod'
        || !['pending_confirmation', 'confirmed', 'preparing',
          'out_for_delivery'].includes(order.status)
        || (shipment && ['delivered', 'returned', 'cancelled']
          .includes(shipment.status))
        || (shipment && shipment.codCollectedYer > 0)
        || amountDueYer <= 0) {
        throw bad('COD_CHANGE_NOT_ALLOWED',
          'إعلان نقد التسليم لطلب دفع عند الاستلام لم يُسلَّم ولم يبدأ تحصيله فقط',
          'COD cash declaration is only for an undelivered COD order with no collection started',
          HttpStatus.CONFLICT);
      }
      if (tenderedYer < amountDueYer
        || tenderedYer - amountDueYer > 10_000_000) {
        throw bad('INVALID_COD_TENDERED',
          'المبلغ النقدي المعلن لا يقل عن المستحق ولا يتجاوزه بأكثر من عشرة ملايين ريال',
          'Declared cash must cover the amount due and exceed it by at most ten million YER');
      }
      const changeYer = tenderedYer - amountDueYer;
      const now = new Date();
      await tx.order.update({
        where: { id: order.id },
        data: {
          codTenderedYer: tenderedYer,
          codChangeYer: changeYer,
          codAmountDueSnapshotYer: amountDueYer,
          codChangeRequestedAt: now,
          codChangeShipmentId: shipment?.id ?? null,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'cod_change_requested',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:cod_change_requested:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'cod_change_requested',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: order.id,
              shipmentId: shipment?.id ?? null,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'cod_change_requested',
                titleAr:
                  `نقد التسليم والباقي — طلب ${order.order_number}`,
                titleEn:
                  `COD cash and change — order ${order.order_number}`,
                bodyAr:
                  `أعلن العميل أنه سيدفع ${tenderedYer} ريال `
                  + `عن مستحق ${amountDueYer} ريال، فيحتاج `
                  + `باقياً ${changeYer} ريال عند التسليم. `
                  + 'إعلان فقط بلا تحصيل أو تغيير مال.',
                bodyEn:
                  `The customer declared they will pay `
                  + `${tenderedYer} YER for ${amountDueYer} YER `
                  + `due, needing ${changeYer} YER change at `
                  + 'delivery. A declaration only, with no '
                  + 'collection or money change.',
                orderId: order.id,
                orderNumber: order.order_number,
                shipmentId: shipment?.id ?? null,
                linkPath: r.role === 'admin' ? '/orders' : '/shipments',
                entityType: 'order',
                entityId: order.id,
                channel: 'in_app',
                fcmStatus: 'not_configured',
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
      }
      return {
        orderId: order.id,
        shipmentId: shipment?.id ?? null,
        tenderedYer,
        amountDueYer,
        changeYer,
        codChangeRequestedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 173: رسالة هدية العميل وطلب إخفاء
   * الأسعار عن المستلم قبل التعبئة. فحص الكود:
   * ملاحظة توصيل (154) وتعليمات مناولة (167)
   * قائمتان، لكن بطاقة هدية للمستلم غائبة. عميل
   * مالك وحده (غيره/الغائب 404 موحد)، جسم صارم
   * {message, hidePrices} نص حتى 300 أو null
   * وعلم إخفاء أسعار، طلب pending/confirmed/
   * preparing قبل تعبئة أي فرعي وتسليمه واستلام
   * الشحنة. تعليمات تعبئة لا تغيير سعر أو فاتورة
   * أو مال؛ تدقيق طلب بلا نص الرسالة وإشعار
   * Outbox داخلي لبائعي الطلب وإدارة
   * delivery:read بلا نص داخل معاملة واحدة بقفل
   * صف الطلب، والسائق يرى علم الإخفاء وحده.
   * إعادة مطابقة alreadyRecorded بلا أثر ثانٍ،
   * وتعديلها أو مسحها مسموح قبل التعبئة.
   */
  async updateGiftMessage(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_GIFT_MESSAGE',
        'بيانات رسالة الهدية غير صالحة',
        'Invalid gift message data');
    }
    for (const key of Object.keys(dto)) {
      if (!['message', 'hidePrices'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (!('message' in dto) || typeof dto.hidePrices !== 'boolean') {
      throw bad('INVALID_GIFT_MESSAGE',
        'رسالة الهدية {message, hidePrices} نص أو null وعلم إخفاء',
        'Gift message must be {message, hidePrices}');
    }
    let message: string | null;
    if (dto.message === null) {
      message = null;
    } else if (typeof dto.message === 'string') {
      const trimmed = dto.message.trim();
      if (!trimmed || trimmed.length > 300
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw bad('INVALID_GIFT_MESSAGE',
          'رسالة الهدية 1-300 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Gift message is 1-300 chars, no HTML, link or phone');
      }
      message = trimmed;
    } else {
      throw bad('INVALID_GIFT_MESSAGE',
        'رسالة الهدية نص أو null',
        'Gift message must be text or null');
    }
    const hidePrices = dto.hidePrices;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        gift_message: string | null;
        gift_hide_prices: boolean;
        gift_message_updated_at: Date | null;
      }[]>`SELECT "id", "status", "order_number",
              "gift_message", "gift_hide_prices",
              "gift_message_updated_at"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.gift_message === message
        && order.gift_hide_prices === hidePrices) {
        return {
          orderId: order.id,
          message,
          hidePrices,
          giftMessageUpdatedAt:
            order.gift_message_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const packed = await tx.sellerSuborder.findFirst({
        where: {
          orderId: order.id,
          OR: [
            { packedAt: { not: null } },
            { handedOverAt: { not: null } },
          ],
        },
        select: { id: true },
      });
      const shipped = await tx.shipment.findFirst({
        where: { orderId: order.id, status: { in: SHIPPED } },
        select: { id: true },
      });
      if (!EDITABLE.includes(order.status) || packed || shipped) {
        throw bad('GIFT_MESSAGE_LOCKED',
          'رسالة الهدية قبل تعبئة الطلب وإرساله فقط',
          'Gift message is only before packing and dispatch',
          HttpStatus.CONFLICT);
      }
      const cleared = message === null && !hidePrices;
      await tx.order.update({
        where: { id: order.id },
        data: {
          giftMessage: message,
          giftHidePrices: hidePrices,
          giftMessageUpdatedAt: cleared ? null : now,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'gift_message_updated',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const items = await tx.orderItem.findMany({
        where: { orderId: order.id, sellerId: { not: null } },
        select: { sellerId: true },
        distinct: ['sellerId'],
      });
      const sellerIds = items
        .map((i) => i.sellerId)
        .filter((v): v is string => Boolean(v));
      const sellerUsers = sellerIds.length
        ? await tx.user.findMany({
            where: { role: 'seller', sellerId: { in: sellerIds } },
            select: { id: true },
          })
        : [];
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...sellerUsers.map((u) => ({ id: u.id, role: 'seller' })),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:gift_message_updated:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'gift_message_updated',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: order.id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'gift_message_updated',
                titleAr:
                  `رسالة هدية — طلب ${order.order_number}`,
                titleEn:
                  `Gift message — order ${order.order_number}`,
                bodyAr: cleared
                  ? 'مسح العميل رسالة الهدية وطلب إخفاء '
                    + 'الأسعار قبل التعبئة.'
                  : 'حدّث العميل رسالة هدية قبل التعبئة'
                    + (hidePrices
                      ? ' وطلب إخفاء الأسعار عن المستلم.'
                      : '.')
                    + ' تعليمات تعبئة بلا تغيير سعر.',
                bodyEn: cleared
                  ? 'The customer cleared the gift message '
                    + 'and hide-prices request before packing.'
                  : 'The customer updated a gift message '
                    + 'before packing'
                    + (hidePrices
                      ? ' and asked to hide prices from '
                        + 'the recipient.'
                      : '.')
                    + ' Packing instructions, no price change.',
                orderId: order.id,
                orderNumber: order.order_number,
                linkPath: r.role === 'admin' ? '/orders' : '/invoices',
                entityType: 'order',
                entityId: order.id,
                channel: 'in_app',
                fcmStatus: 'not_configured',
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
      }
      return {
        orderId: order.id,
        message,
        hidePrices,
        giftMessageUpdatedAt: cleared ? null : now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 175: تفضيل العميل عند نفاد عنصر قبل
   * التعبئة. فحص الكود: بلاغ نقص البائع (157)
   * ورسالة الهدية (173) قائمان، لكن تعليمات
   * العميل المسبقة (تواصل/بديل مشابه/حذف العنصر)
   * غائبة. عميل مالك وحده (غيره/الغائب 404
   * موحد)، جسم صارم {preference} أو null للمسح،
   * قبل تعبئة أي فرعي واستلام الشحنة. إرشاد
   * تشغيلي لا يستبدل أو يحذف أو يغيّر سعراً أو
   * مالاً تلقائياً؛ تدقيق طلب وإشعار Outbox
   * داخلي لبائعي الطلب وإدارة delivery:read
   * داخل معاملة واحدة بقفل صف الطلب، والسائق
   * لا يراه. إعادة مطابقة alreadyRecorded.
   */
  async updateSubstitutionPreference(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_SUBSTITUTION_PREFERENCE',
        'بيانات تفضيل الاستبدال غير صالحة',
        'Invalid substitution preference data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'preference') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const allowed = ['contact_me', 'replace_similar', 'remove_item'];
    if (!('preference' in dto)
      || (dto.preference !== null
        && (typeof dto.preference !== 'string'
          || !allowed.includes(dto.preference)))) {
      throw bad('INVALID_SUBSTITUTION_PREFERENCE',
        'التفضيل contact_me أو replace_similar أو remove_item أو null',
        'Preference must be contact_me, replace_similar, remove_item or null');
    }
    const preference = dto.preference as string | null;
    const labels: Record<string, [string, string]> = {
      contact_me: ['تواصلوا معي أولاً', 'Contact me first'],
      replace_similar: ['استبدلوه ببديل مشابه',
        'Replace with a similar item'],
      remove_item: ['احذفوا العنصر', 'Remove the item'],
    };
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        substitution_preference: string | null;
        substitution_preference_updated_at: Date | null;
      }[]>`SELECT "id", "status", "order_number",
              "substitution_preference",
              "substitution_preference_updated_at"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.substitution_preference === preference) {
        return {
          orderId: order.id,
          preference,
          substitutionPreferenceUpdatedAt:
            order.substitution_preference_updated_at
              ?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const packed = await tx.sellerSuborder.findFirst({
        where: {
          orderId: order.id,
          OR: [
            { packedAt: { not: null } },
            { handedOverAt: { not: null } },
          ],
        },
        select: { id: true },
      });
      const shipped = await tx.shipment.findFirst({
        where: { orderId: order.id, status: { in: SHIPPED } },
        select: { id: true },
      });
      if (!EDITABLE.includes(order.status) || packed || shipped) {
        throw bad('SUBSTITUTION_PREFERENCE_LOCKED',
          'تفضيل الاستبدال قبل تعبئة الطلب وإرساله فقط',
          'Substitution preference is only before packing and dispatch',
          HttpStatus.CONFLICT);
      }
      await tx.order.update({
        where: { id: order.id },
        data: {
          substitutionPreference: preference,
          substitutionPreferenceUpdatedAt:
            preference === null ? null : now,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'substitution_preference_updated',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const items = await tx.orderItem.findMany({
        where: { orderId: order.id, sellerId: { not: null } },
        select: { sellerId: true },
        distinct: ['sellerId'],
      });
      const sellerIds = items
        .map((i) => i.sellerId)
        .filter((v): v is string => Boolean(v));
      const sellerUsers = sellerIds.length
        ? await tx.user.findMany({
            where: { role: 'seller', sellerId: { in: sellerIds } },
            select: { id: true },
          })
        : [];
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...sellerUsers.map((u) => ({ id: u.id, role: 'seller' })),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:substitution_preference_updated:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'substitution_preference_updated',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: order.id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'substitution_preference_updated',
                titleAr:
                  `تفضيل استبدال — طلب ${order.order_number}`,
                titleEn:
                  `Substitution preference — order ${order.order_number}`,
                bodyAr: preference === null
                  ? 'مسح العميل تفضيله عند نفاد عنصر قبل التعبئة.'
                  : `اختار العميل عند نفاد عنصر: ${labels[preference][0]}. `
                    + 'إرشاد قبل التعبئة بلا تغيير طلب أو سعر تلقائي.',
                bodyEn: preference === null
                  ? 'The customer cleared their out-of-stock preference before packing.'
                  : `The customer chose if an item is unavailable: ${labels[preference][1]}. `
                    + 'Guidance before packing, no automatic order or price change.',
                orderId: order.id,
                orderNumber: order.order_number,
                linkPath: r.role === 'admin' ? '/orders' : '/invoices',
                entityType: 'order',
                entityId: order.id,
                channel: 'in_app',
                fcmStatus: 'not_configured',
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
      }
      return {
        orderId: order.id,
        preference,
        substitutionPreferenceUpdatedAt:
          preference === null ? null : now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 176: قناة تواصل العميل المفضلة
   * للتوصيل. فحص الكود: محاولة تواصل السائق
   * (163) وملاحظة التوصيل (154) قائمتان، لكن
   * اختيار العميل قناة التواصل (مكالمة/واتساب/
   * رسالة/داخل التطبيق فقط) غائب. عميل مالك
   * وحده (غيره/الغائب 404 موحد)، جسم صارم
   * {channel} أو null للمسح، لطلب لم يُسلَّم
   * ولم يُلغَ وشحنة لم تُسلَّم أو تُرجع. تفضيل
   * معلن لا يرسل SMS أو واتساب حقيقياً ولا
   * يغيّر حالة أو رسماً؛ تدقيق طلب وإشعار
   * Outbox داخلي لإدارة delivery:read وللسائق
   * المقبول إن وجد داخل معاملة واحدة بقفل صف
   * الطلب، والبائع لا يراها. إعادة مطابقة
   * alreadyRecorded بلا أثر ثانٍ.
   */
  async updateContactChannel(
    user: AuthPrincipal, orderId: string, body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_CONTACT_CHANNEL',
        'بيانات قناة التواصل غير صالحة',
        'Invalid contact channel data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'channel') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const allowed = ['phone_call', 'whatsapp', 'sms', 'in_app_only'];
    if (!('channel' in dto)
      || (dto.channel !== null
        && (typeof dto.channel !== 'string'
          || !allowed.includes(dto.channel)))) {
      throw bad('INVALID_CONTACT_CHANNEL',
        'القناة phone_call أو whatsapp أو sms أو in_app_only أو null',
        'Channel must be phone_call, whatsapp, sms, in_app_only or null');
    }
    const channel = dto.channel as string | null;
    const labels: Record<string, [string, string]> = {
      phone_call: ['مكالمة هاتفية', 'Phone call'],
      whatsapp: ['واتساب', 'WhatsApp'],
      sms: ['رسالة SMS', 'SMS'],
      in_app_only: ['داخل التطبيق فقط', 'In-app only'],
    };
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; status: string; order_number: string;
        contact_channel_preference: string | null;
        contact_channel_preference_updated_at: Date | null;
      }[]>`SELECT "id", "status", "order_number",
              "contact_channel_preference",
              "contact_channel_preference_updated_at"
            FROM "orders"
            WHERE "id" = ${orderId}
              AND "customer_id" = ${user.userId}
            FOR UPDATE`;
      const order = rows[0];
      if (!order) {
        throw bad('ORDER_NOT_FOUND', 'الطلب غير موجود',
          'Order not found', HttpStatus.NOT_FOUND);
      }
      if (order.contact_channel_preference === channel) {
        return {
          orderId: order.id,
          channel,
          contactChannelPreferenceUpdatedAt:
            order.contact_channel_preference_updated_at
              ?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const shipment = await tx.shipment.findFirst({
        where: { orderId: order.id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      const openStatuses = [
        'pending_confirmation', 'confirmed', 'preparing',
        'out_for_delivery',
      ];
      if (!openStatuses.includes(order.status)
        || (shipment && ['delivered', 'returned', 'cancelled']
          .includes(shipment.status))) {
        throw bad('CONTACT_CHANNEL_LOCKED',
          'قناة التواصل لطلب لم يُسلَّم ولم يُلغَ فقط',
          'Contact channel is only for an undelivered, uncancelled order',
          HttpStatus.CONFLICT);
      }
      await tx.order.update({
        where: { id: order.id },
        data: {
          contactChannelPreference: channel,
          contactChannelPreferenceUpdatedAt:
            channel === null ? null : now,
        },
      });
      const auditId = `ordlog-${randomUUID()}`;
      await tx.orderAuditLog.create({
        data: {
          id: auditId,
          orderId: order.id,
          action: 'contact_channel_preference_updated',
          actorUserId: user.userId,
          actorRole: 'customer',
          fromStatus: order.status,
          toStatus: order.status,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:contact_channel_preference_updated:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'contact_channel_preference_updated',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: order.id,
              shipmentId: shipment?.id ?? null,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'contact_channel_preference_updated',
                titleAr:
                  `قناة تواصل مفضلة — طلب ${order.order_number}`,
                titleEn:
                  `Preferred contact channel — order ${order.order_number}`,
                bodyAr: channel === null
                  ? 'مسح العميل قناة تواصله المفضلة للتوصيل.'
                  : `فضّل العميل التواصل عبر: ${labels[channel][0]}. `
                    + 'تفضيل معلن بلا إرسال حقيقي أو تغيير حالة.',
                bodyEn: channel === null
                  ? 'The customer cleared their preferred delivery contact channel.'
                  : `The customer prefers contact via: ${labels[channel][1]}. `
                    + 'A declared preference with no real sending or status change.',
                orderId: order.id,
                orderNumber: order.order_number,
                shipmentId: shipment?.id ?? null,
                linkPath: r.role === 'admin' ? '/orders' : '/shipments',
                entityType: 'order',
                entityId: order.id,
                channel: 'in_app',
                fcmStatus: 'not_configured',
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
      }
      return {
        orderId: order.id,
        channel,
        contactChannelPreferenceUpdatedAt:
          channel === null ? null : now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 75: تنبيه فوات نافذة توصيل مفضلة (عمل جدولة
   * delivery_window_missed_check). طلب لم يُرسل بعد
   * (pending/confirmed/preparing) وتاريخ نافذته قبل اليوم
   * بتوقيت عدن: إشعار داخلي واحد للعميل ولكل إدارة
   * delivery:read لكل طلب ونافذة (تاريخ|رمز) بمطالبة ذرية
   * تحت قفل صف الطلب، وتدقيق طلب. تعديل العميل نافذته
   * لمستقبل ثم فواتها يسمح بتنبيه جديد لمفتاح جديد.
   * النافذة تفضيل لا وعد: التنبيه إعلام لا تعويض ولا رسم.
   */
  async notifyMissed(now = new Date()) {
    const today = adenToday(now);
    const candidates = await this.prisma.order.findMany({
      where: {
        status: { in: EDITABLE },
        deliveryWindowDate: { lt: today },
        deliveryWindowCode: { not: null },
      },
      orderBy: [{ deliveryWindowDate: 'asc' }, { seq: 'asc' }],
      take: 100,
      select: { id: true },
    });
    let notified = 0;
    let skipped = 0;
    for (const candidate of candidates) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{
          id: string; status: string; customer_id: string;
          order_number: string;
          delivery_window_date: string | null;
          delivery_window_code: string | null;
          delivery_window_missed_key: string | null;
        }[]>`SELECT "id", "status", "customer_id", "order_number",
                  "delivery_window_date", "delivery_window_code",
                  "delivery_window_missed_key"
                FROM "orders" WHERE "id" = ${candidate.id} FOR UPDATE`;
        const order = rows[0];
        if (!order || !EDITABLE.includes(order.status)
          || !order.delivery_window_date || !order.delivery_window_code
          || order.delivery_window_date >= today) {
          return false;
        }
        const key =
          `${order.delivery_window_date}|${order.delivery_window_code}`;
        if (order.delivery_window_missed_key === key) return false;
        const shipped = await tx.shipment.findFirst({
          where: { orderId: order.id, status: { in: SHIPPED } },
          select: { id: true },
        });
        if (shipped) return false;
        await tx.order.update({
          where: { id: order.id },
          data: {
            deliveryWindowMissedKey: key,
            deliveryWindowMissedNotifiedAt: now,
          },
        });
        const presented = presentDeliveryWindow(
          order.delivery_window_date, order.delivery_window_code);
        const labelAr = presented?.labelAr ?? order.delivery_window_code;
        const labelEn = presented?.labelEn ?? order.delivery_window_code;
        const admins = await deliveryAdminRecipients(tx);
        const recipients = [
          { id: order.customer_id, role: 'customer' },
          ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ];
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:delivery_window_missed:${order.id}:${key}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'order',
              aggregateId: order.id,
              eventType: 'delivery_window_missed',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: order.id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'delivery_window_missed',
                titleAr:
                  `فاتت نافذة التوصيل المفضلة لطلب ${order.order_number}`,
                titleEn:
                  `Preferred delivery window passed for order ${order.order_number}`,
                bodyAr:
                  `نافذتك المفضلة (${order.delivery_window_date} `
                  + `${labelAr}) فاتت والطلب لم يُرسل بعد. النافذة `
                  + 'تفضيل لا وعد موعد؛ يمكنك تعديلها قبل الإرسال.',
                bodyEn:
                  `Your preferred window (${order.delivery_window_date} `
                  + `${labelEn}) passed and the order is not `
                  + 'dispatched yet. It is a preference, not a '
                  + 'promise; you can change it before dispatch.',
                orderId: order.id,
                orderNumber: order.order_number,
                linkPath: `/orders/${order.id}`,
                entityType: 'order',
                entityId: order.id,
                channel: 'in_app',
                fcmStatus: 'not_configured',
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
        await tx.orderAuditLog.create({
          data: {
            id: `ordlog-${randomUUID()}`,
            orderId: order.id,
            action: 'delivery_window_missed',
            actorUserId: SYSTEM_SCHEDULER_USER_ID,
            actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
            fromStatus: order.status,
            toStatus: order.status,
          },
        });
        return true;
      }, { maxWait: 30_000, timeout: 30_000 });
      if (outcome) notified += 1;
      else skipped += 1;
    }
    return { scanned: candidates.length, notified, skipped };
  }
}
