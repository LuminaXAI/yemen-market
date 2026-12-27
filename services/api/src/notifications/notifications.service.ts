import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  TX_OPTIONS, bad, conflict, isRecord, notFound,
  reasonOf, rejectUnknown, requiredText,
} from '../after-sales/after-sales.shared';
import { AuthPrincipal } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import {
  DELIVERY_REPOSITORY, DeliveryRepository,
} from '../delivery/delivery.repository';
import {
  CATEGORY_LABEL_AR, DEFAULT_PREFERENCE, NOTIFICATION_CATEGORIES,
  NotificationCategory, isNotificationCategory, isSafeLinkPath,
  renderTemplateText, validateTemplateText,
} from './notification-shared';

/**
 * الدفعة 24: مركز إشعارات موحد لكل دور — فئات طلب/دفع/توصيل/بائع/
 * دعم/أمان/مخزون، بحث وتصفية وأرشفة وعداد غير مقروء وروابط داخلية
 * آمنة، تفضيلات قنوات داخلية فقط (كتم فئات وهدوء ليلي وملخص يومي)
 * مع حرج أمان ومال لا يُكتم، قوالب عربية بمتغيرات آمنة، وإدارة
 * فشل Outbox وإعادة محاولة بسبب. عزل حساب كامل خادمياً: إشعار
 * الغير 404. لا SMS/FCM حقيقي — داخلي فقط موسوم.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly deliveryRepository: DeliveryRepository,
  ) {}

  // ---------- عرض ----------
  private present(row: {
    id: string; type: string; category: string; priority: string;
    titleAr: string; titleEn: string; bodyAr: string | null;
    bodyEn: string | null; orderId: string | null;
    orderNumber: string | null; shipmentId: string | null;
    linkPath: string | null; entityType: string | null;
    entityId: string | null; templateKey: string | null;
    deliveryState: string; availableAt: Date | null;
    archivedAt: Date | null; readAt: Date | null; createdAt: Date;
  }) {
    return {
      id: row.id, type: row.type, category: row.category,
      categoryLabelAr:
        CATEGORY_LABEL_AR[row.category as NotificationCategory]
        ?? row.category,
      priority: row.priority,
      titleAr: row.titleAr, titleEn: row.titleEn,
      ...(row.bodyAr ? { bodyAr: row.bodyAr } : {}),
      ...(row.bodyEn ? { bodyEn: row.bodyEn } : {}),
      ...(row.orderId ? { orderId: row.orderId } : {}),
      ...(row.orderNumber ? { orderNumber: row.orderNumber } : {}),
      ...(row.shipmentId ? { shipmentId: row.shipmentId } : {}),
      // رابط داخلي آمن فقط؛ أي قيمة شاذة تُحجب دفاعياً.
      linkPath: isSafeLinkPath(row.linkPath) ? row.linkPath : null,
      entityType: row.entityType, entityId: row.entityId,
      templateKey: row.templateKey,
      deliveryState: row.deliveryState,
      availableAt: row.availableAt?.toISOString() ?? null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      channel: 'in_app' as const,
      fcmStatus: 'not_configured' as const,
      ...(row.readAt ? { readAt: row.readAt.toISOString() } : {}),
      createdAt: row.createdAt.toISOString(),
    };
  }

  /** إطلاق المحتجَز الذي حان وقته قبل أي قراءة مركز. */
  private async releaseDue(now = new Date()): Promise<void> {
    await this.prisma.notification.updateMany({
      where: {
        deliveryState: { in: ['quiet_held', 'digest_pending'] },
        availableAt: { lte: now },
      },
      data: { deliveryState: 'delivered', availableAt: null },
    });
  }

  private visibleWhere(userId: string): Prisma.NotificationWhereInput {
    return { userId, deliveryState: 'delivered' };
  }

  async list(actor: AuthPrincipal, query: Record<string, string | undefined>) {
    await this.releaseDue();
    const page = clampInt(query.page, 1, 1, 10000);
    const pageSize = clampInt(query.pageSize, 20, 1, 100);
    const where: Prisma.NotificationWhereInput = {
      ...this.visibleWhere(actor.userId),
    };
    if (query.category !== undefined) {
      if (!isNotificationCategory(query.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      where.category = query.category;
    }
    if (query.priority !== undefined) {
      if (!['normal', 'critical'].includes(query.priority)) {
        throw bad('INVALID_PRIORITY', 'أولوية غير صالحة', 'Invalid priority');
      }
      where.priority = query.priority;
    }
    if (query.unreadOnly === 'true') where.readAt = null;
    else if (query.readOnly === 'true') where.readAt = { not: null };
    if (query.archived === 'true') where.archivedAt = { not: null };
    else if (query.archived !== 'all') where.archivedAt = null;
    if (query.type) where.type = query.type.slice(0, 80);
    const q = query.q?.trim().slice(0, 100);
    if (q) {
      where.OR = [
        { titleAr: { contains: q, mode: 'insensitive' } },
        { titleEn: { contains: q, mode: 'insensitive' } },
        { bodyAr: { contains: q, mode: 'insensitive' } },
        { orderNumber: { contains: q, mode: 'insensitive' } },
      ];
    }
    const from = parseDate(query.from, 'from');
    const to = parseDate(query.to, 'to');
    if (from || to) {
      where.createdAt = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      };
    }
    const [total, rows, unreadCount, byCategory] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.notification.count({
        where: {
          ...this.visibleWhere(actor.userId),
          readAt: null, archivedAt: null,
        },
      }),
      this.prisma.notification.groupBy({
        by: ['category'],
        where: {
          ...this.visibleWhere(actor.userId),
          readAt: null, archivedAt: null,
        },
        _count: { _all: true },
      }),
    ]);
    const unreadByCategory: Record<string, number> = {};
    for (const c of NOTIFICATION_CATEGORIES) unreadByCategory[c] = 0;
    for (const row of byCategory) {
      unreadByCategory[row.category] = row._count._all;
    }
    return {
      data: rows.map((r) => this.present(r)),
      meta: {
        page, pageSize, total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        unreadCount, unreadByCategory,
        categories: NOTIFICATION_CATEGORIES.map((c) => ({
          key: c, labelAr: CATEGORY_LABEL_AR[c],
          unread: unreadByCategory[c],
        })),
        channelNoteAr:
          'إشعارات داخل النظام فقط — لا SMS ولا FCM حقيقي بعد',
      },
    };
  }

  async unreadCount(actor: AuthPrincipal) {
    await this.releaseDue();
    const [unreadCount, heldCount, suppressedCount] = await Promise.all([
      this.prisma.notification.count({
        where: {
          ...this.visibleWhere(actor.userId),
          readAt: null, archivedAt: null,
        },
      }),
      this.prisma.notification.count({
        where: {
          userId: actor.userId,
          deliveryState: { in: ['quiet_held', 'digest_pending'] },
        },
      }),
      this.prisma.notification.count({
        where: { userId: actor.userId, deliveryState: 'suppressed' },
      }),
    ]);
    return { unreadCount, heldCount, suppressedCount };
  }

  private async ownOr404(actor: AuthPrincipal, id: string) {
    const row = await this.prisma.notification.findFirst({
      where: { id, ...this.visibleWhere(actor.userId) },
    });
    if (!row) {
      throw notFound(
        'NOTIFICATION_NOT_FOUND', 'الإشعار غير موجود',
        'Notification not found',
      );
    }
    return row;
  }

  async getOne(actor: AuthPrincipal, id: string) {
    await this.releaseDue();
    return this.present(await this.ownOr404(actor, id));
  }

  private async mutateOwn(
    actor: AuthPrincipal, id: string,
    data: Prisma.NotificationUpdateManyMutationInput,
  ) {
    await this.releaseDue();
    await this.ownOr404(actor, id);
    await this.prisma.notification.updateMany({
      where: { id, userId: actor.userId }, data,
    });
    return this.present(await this.ownOr404(actor, id));
  }

  markRead(actor: AuthPrincipal, id: string) {
    return this.mutateOwn(actor, id, { readAt: new Date() });
  }

  markUnread(actor: AuthPrincipal, id: string) {
    return this.mutateOwn(actor, id, { readAt: null });
  }

  archive(actor: AuthPrincipal, id: string) {
    return this.mutateOwn(actor, id, { archivedAt: new Date() });
  }

  unarchive(actor: AuthPrincipal, id: string) {
    return this.mutateOwn(actor, id, { archivedAt: null });
  }

  async readAll(actor: AuthPrincipal, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category']);
    let category: string | undefined;
    if (dto.category !== undefined) {
      if (!isNotificationCategory(dto.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = dto.category;
    }
    const result = await this.prisma.notification.updateMany({
      where: {
        ...this.visibleWhere(actor.userId),
        readAt: null, archivedAt: null,
        ...(category ? { category } : {}),
      },
      data: { readAt: new Date() },
    });
    return { updated: result.count, ...(await this.unreadCount(actor)) };
  }

  /**
   * الدفعة 112: تعليم كل إشعاراتي الظاهرة غير
   * المؤرشفة غير مقروءة. فحص الكود: تعليم واحد
   * غير مقروء وقراءة الكل وأرشفة الكل وإلغاء
   * أرشفة الكل (105/106) قائمة، وتعليم الكل غير
   * مقروء غائب، فبُني عكساً دقيقاً لقراءة الكل:
   * النطاق نفسه (ظاهر غير مؤرشف بفئة اختيارية)
   * فقراءة الكل ثم تعليم الكل غير مقروء يعيد
   * الحالة، والمؤرشف والمحتجَز بهدوء/ملخص لا
   * يُمسّان. صاحب الحساب وحده بكل الأدوار بجسم
   * صارم {category?}، وفراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ، وأثر
   * فعلي بتدقيق notifications_unread_all بعدّاد
   * المتأثر وفئته داخل معاملة التحديث نفسها ففشل
   * منتصفها rollback للتعليم وتدقيقه، وتحديث
   * ذري واحد يسلسل التزامن فأثر واحد. حالة
   * الأرشفة لا تتغير. داخلي فقط بلا SMS/FCM.
   */
  async unreadAll(actor: AuthPrincipal, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category']);
    let category: string | undefined;
    if (dto.category !== undefined) {
      if (!isNotificationCategory(dto.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = dto.category;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.notification.updateMany({
        where: {
          ...this.visibleWhere(actor.userId),
          readAt: { not: null }, archivedAt: null,
          ...(category ? { category } : {}),
        },
        data: { readAt: null },
      });
      if (result.count > 0) {
        await tx.notificationAuditLog.create({
          data: {
            id: randomUUID(),
            action: 'notifications_unread_all',
            actorUserId: actor.userId, actorRole: actor.role,
            entityType: 'notification_center',
            entityId: actor.userId,
            metadata: {
              updated: result.count,
              category: category ?? null,
            },
          },
        });
      }
      return result.count;
    }, TX_OPTIONS);
    return {
      updated,
      alreadyApplied: updated === 0,
      ...(await this.unreadCount(actor)),
    };
  }

  async archiveRead(actor: AuthPrincipal, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category']);
    let category: string | undefined;
    if (dto.category !== undefined) {
      if (!isNotificationCategory(dto.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = dto.category;
    }
    const result = await this.prisma.notification.updateMany({
      where: {
        ...this.visibleWhere(actor.userId),
        readAt: { not: null }, archivedAt: null,
        ...(category ? { category } : {}),
      },
      data: { archivedAt: new Date() },
    });
    return { updated: result.count, ...(await this.unreadCount(actor)) };
  }


  /**
   * الدفعة 132: أرشفة كل إشعاراتي الظاهرة غير
   * المقروءة. فحص الكود: أرشفة المقروء وأرشفة
   * الكل (106) وإلغاء أرشفة الكل (105) قائمة،
   * وأرشفة غير المقروء وحده مع إبقاء المقروء
   * ظاهراً غائبة، فبُنيت. صاحب الحساب وحده بكل
   * الأدوار بجسم صارم {category?}، ويمسّ الظاهر
   * غير المقروء غير المؤرشف وحده (المقروء
   * والمحتجَز بهدوء/ملخص لا يُمسّان) بفئة
   * اختيارية، وفراغ عدم تكرار alreadyApplied
   * بلا أثر وبلا تدقيق ثانٍ، وأثر فعلي بتدقيق
   * notifications_archived_unread بعدّاد المتأثر
   * وفئته داخل معاملة التحديث نفسها ففشل
   * منتصفها rollback للأرشفة وتدقيقها، وتحديث
   * ذري واحد يسلسل التزامن فأثر واحد. حالة
   * القراءة لا تتغير، والمؤرشف يخرج من عدّاد
   * غير المقروء حتى إلغاء أرشفته فيعود غير
   * مقروء. داخلي فقط بلا SMS/FCM.
   */
  async archiveUnread(actor: AuthPrincipal, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category']);
    let category: string | undefined;
    if (dto.category !== undefined) {
      if (!isNotificationCategory(dto.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = dto.category;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.notification.updateMany({
        where: {
          ...this.visibleWhere(actor.userId),
          readAt: null, archivedAt: null,
          ...(category ? { category } : {}),
        },
        data: { archivedAt: new Date() },
      });
      if (result.count > 0) {
        await tx.notificationAuditLog.create({
          data: {
            id: randomUUID(),
            action: 'notifications_archived_unread',
            actorUserId: actor.userId, actorRole: actor.role,
            entityType: 'notification_center',
            entityId: actor.userId,
            metadata: {
              updated: result.count,
              category: category ?? null,
            },
          },
        });
      }
      return result.count;
    }, TX_OPTIONS);
    return {
      updated,
      alreadyApplied: updated === 0,
      ...(await this.unreadCount(actor)),
    };
  }

  /**
   * الدفعة 106: أرشفة كل إشعاراتي الظاهرة.
   * فحص الكود: أرشفة المقروء وإلغاء أرشفة الكل
   * (105) وقراءة الكل قائمة، وأرشفة الكل (مقروءاً
   * وغير مقروء) غائبة. صاحب الحساب وحده بكل
   * الأدوار بجسم صارم {category?}، ويمسّ الظاهر
   * غير المؤرشف وحده (المحتجَز بهدوء/ملخص لا
   * يُمسّ) بفئة اختيارية، وفراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ، وأثر
   * فعلي بتدقيق notifications_archived_all بعدّاد
   * المتأثر داخل معاملة التحديث نفسها ففشل
   * منتصفها rollback للأرشفة وتدقيقها، وتحديث
   * ذري واحد يسلسل التزامن فأثر واحد. حالة
   * القراءة لا تتغير، وغير المقروء المؤرشف يخرج
   * من عدّاد غير المقروء حتى إلغاء أرشفته.
   * داخلي فقط بلا SMS/FCM.
   */
  async archiveAll(actor: AuthPrincipal, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category']);
    let category: string | undefined;
    if (dto.category !== undefined) {
      if (!isNotificationCategory(dto.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = dto.category;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.notification.updateMany({
        where: {
          ...this.visibleWhere(actor.userId),
          archivedAt: null,
          ...(category ? { category } : {}),
        },
        data: { archivedAt: new Date() },
      });
      if (result.count > 0) {
        await tx.notificationAuditLog.create({
          data: {
            id: randomUUID(),
            action: 'notifications_archived_all',
            actorUserId: actor.userId, actorRole: actor.role,
            entityType: 'notification_center',
            entityId: actor.userId,
            metadata: {
              updated: result.count,
              category: category ?? null,
            },
          },
        });
      }
      return result.count;
    }, TX_OPTIONS);
    return {
      updated,
      alreadyApplied: updated === 0,
      ...(await this.unreadCount(actor)),
    };
  }

  /**
   * الدفعة 105: إلغاء أرشفة كل إشعاراتي المؤرشفة.
   * فحص الكود: إلغاء أرشفة واحد وأرشفة المقروء
   * وقراءة الكل قائمة، وإلغاء أرشفة الكل غائب.
   * صاحب الحساب وحده (كل الأدوار لإشعاراتها) بجسم
   * صارم {category?} كأرشفة المقروء، ويمسّ الظاهر
   * المؤرشف وحده (المحتجَز بهدوء/ملخص لا يُمسّ)
   * بفئة اختيارية، وفراغ عدم تكرار alreadyApplied
   * بلا أثر وبلا تدقيق ثانٍ، وأثر فعلي بتدقيق
   * notifications_unarchived_all بعدّاد المتأثر
   * داخل معاملة التحديث نفسها ففشل منتصفها rollback
   * للإلغاء وتدقيقه، وتحديث ذري واحد يسلسل التزامن
   * فأثر واحد. حالة القراءة لا تتغير، وغير المقروء
   * المؤرشف يعود لعدّاد غير المقروء. داخلي فقط
   * بلا SMS/FCM.
   */
  async unarchiveAll(actor: AuthPrincipal, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category']);
    let category: string | undefined;
    if (dto.category !== undefined) {
      if (!isNotificationCategory(dto.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = dto.category;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.notification.updateMany({
        where: {
          ...this.visibleWhere(actor.userId),
          archivedAt: { not: null },
          ...(category ? { category } : {}),
        },
        data: { archivedAt: null },
      });
      if (result.count > 0) {
        await tx.notificationAuditLog.create({
          data: {
            id: randomUUID(),
            action: 'notifications_unarchived_all',
            actorUserId: actor.userId, actorRole: actor.role,
            entityType: 'notification_center',
            entityId: actor.userId,
            metadata: {
              updated: result.count,
              category: category ?? null,
            },
          },
        });
      }
      return result.count;
    }, TX_OPTIONS);
    return {
      updated,
      alreadyApplied: updated === 0,
      ...(await this.unreadCount(actor)),
    };
  }

  /**
   * الدفعة 138: حذف كل إشعاراتي المؤرشفة.
   * فحص الكود: أرشفة/إلغاء أرشفة جماعيان
   * قائمان، وحذف المؤرشف غائب فبُني تنظيف
   * خصوصية. صاحب الحساب وحده (كل الأدوار
   * لإشعاراتها) بجسم صارم {category?}
   * كأرشفة الكل، ويمسّ الظاهر المؤرشف
   * وحده نهائياً (غير المؤرشف والمحتجَز
   * بهدوء/ملخص وإشعارات غيره لا تُمسّ)
   * بفئة اختيارية، وفراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق
   * ثانٍ، وأثر فعلي بتدقيق
   * notifications_archived_deleted_all
   * بعدّاد وفئة فقط بلا محتوى داخل معاملة
   * الحذف نفسها ففشل منتصفها rollback
   * للحذف وتدقيقه، وحذف ذري واحد يسلسل
   * التزامن فأثر واحد. داخلي فقط بلا
   * SMS/FCM.
   */
  async deleteArchived(actor: AuthPrincipal, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category']);
    let category: string | undefined;
    if (dto.category !== undefined) {
      if (!isNotificationCategory(dto.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = dto.category;
    }
    const deleted = await this.prisma.$transaction(async (tx) => {
      const result = await tx.notification.deleteMany({
        where: {
          ...this.visibleWhere(actor.userId),
          archivedAt: { not: null },
          ...(category ? { category } : {}),
        },
      });
      if (result.count > 0) {
        await tx.notificationAuditLog.create({
          data: {
            id: randomUUID(),
            action: 'notifications_archived_deleted_all',
            actorUserId: actor.userId, actorRole: actor.role,
            entityType: 'notification_center',
            entityId: actor.userId,
            metadata: {
              deleted: result.count,
              category: category ?? null,
            },
          },
        });
      }
      return result.count;
    }, TX_OPTIONS);
    return {
      deleted,
      alreadyApplied: deleted === 0,
      ...(await this.unreadCount(actor)),
    };
  }

  /**
   * الدفعة 140: حذف إشعار واحد ظاهر.
   * فحص الكود: أرشفة واحد وحذف المؤرشفة
   * جماعياً (138) قائمان وحذف واحد غائب
   * فبُني تنظيف خصوصية دقيق. صاحب
   * الحساب وحده بكل الأدوار بجسم صارم
   * فارغ؛ الظاهر (delivered) وحده يُحذف
   * نهائياً مقروءاً أو غير مقروء مؤرشفاً
   * أو لا، والمحتجَز بهدوء/ملخص وإشعار
   * غيره 404 موحد لا يُمسّ. تدقيق
   * notification_deleted بفئة وأولوية
   * وحالتي قراءة/أرشفة فقط بلا محتوى
   * داخل معاملة الحذف، وقفل الصف يسلسل
   * التزامن فأثر وتدقيق واحدان وإعادة
   * الحذف 404 بلا أثر ثانٍ، وفشل
   * منتصف المعاملة rollback كامل.
   * داخلي فقط بلا SMS/FCM.
   */
  async deleteOne(actor: AuthPrincipal, id: string, body: unknown) {
    await this.releaseDue();
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, []);
    const deleted = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "notifications" WHERE "id" = ${id} FOR UPDATE`;
      const row = await tx.notification.findFirst({
        where: { id, ...this.visibleWhere(actor.userId) },
      });
      if (!row) {
        throw notFound(
          'NOTIFICATION_NOT_FOUND', 'الإشعار غير موجود',
          'Notification not found',
        );
      }
      await tx.notification.delete({ where: { id } });
      await tx.notificationAuditLog.create({
        data: {
          id: randomUUID(),
          action: 'notification_deleted',
          actorUserId: actor.userId, actorRole: actor.role,
          entityType: 'notification', entityId: id,
          metadata: {
            category: row.category, priority: row.priority,
            wasRead: row.readAt !== null,
            wasArchived: row.archivedAt !== null,
          },
        },
      });
      return row;
    }, TX_OPTIONS);
    return {
      id: deleted.id, deleted: true,
      ...(await this.unreadCount(actor)),
    };
  }

  // ---------- تفضيلات ----------
  private presentPreference(row: {
    mutedCategories: string[]; quietEnabled: boolean;
    quietStartMinute: number; quietEndMinute: number;
    timezone: string; digestMode: string; digestHour: number;
    updatedAt?: Date;
  }) {
    return {
      mutedCategories: row.mutedCategories,
      quietEnabled: row.quietEnabled,
      quietStartMinute: row.quietStartMinute,
      quietEndMinute: row.quietEndMinute,
      quietStart: minuteLabel(row.quietStartMinute),
      quietEnd: minuteLabel(row.quietEndMinute),
      timezone: row.timezone,
      digestMode: row.digestMode,
      digestHour: row.digestHour,
      ...(row.updatedAt ? { updatedAt: row.updatedAt.toISOString() } : {}),
      categories: NOTIFICATION_CATEGORIES.map((c) => ({
        key: c, labelAr: CATEGORY_LABEL_AR[c],
        mutable: c !== 'security',
        muted: row.mutedCategories.includes(c),
      })),
      criticalNoteAr:
        'إشعارات الأمان والمال الحرجة لا تُكتم ولا يؤجلها الهدوء أو الملخص',
      channelNoteAr: 'قنوات داخلية فقط — لا SMS ولا FCM حقيقي بعد',
    };
  }

  async getPreferences(actor: AuthPrincipal) {
    const row = await this.prisma.notificationPreference.findUnique({
      where: { userId: actor.userId },
    });
    return this.presentPreference(
      row ?? { ...DEFAULT_PREFERENCE, timezone: 'Asia/Aden' },
    );
  }

  async updatePreferences(actor: AuthPrincipal, body: unknown) {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid body');
    }
    rejectUnknown(body, [
      'mutedCategories', 'quietEnabled', 'quietStartMinute',
      'quietEndMinute', 'digestMode', 'digestHour',
    ]);
    const current = await this.prisma.notificationPreference.findUnique({
      where: { userId: actor.userId },
    });
    const next = {
      mutedCategories: current?.mutedCategories ?? [],
      quietEnabled: current?.quietEnabled ?? false,
      quietStartMinute: current?.quietStartMinute ?? 1320,
      quietEndMinute: current?.quietEndMinute ?? 420,
      digestMode: current?.digestMode ?? 'off',
      digestHour: current?.digestHour ?? 9,
    };
    if (body.mutedCategories !== undefined) {
      if (!Array.isArray(body.mutedCategories)) {
        throw bad('INVALID_MUTED', 'فئات الكتم يجب أن تكون قائمة', 'Muted categories must be a list');
      }
      const muted: string[] = [];
      for (const item of body.mutedCategories) {
        if (!isNotificationCategory(item)) {
          throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
        }
        if (item === 'security') {
          throw bad(
            'SECURITY_NOT_MUTABLE',
            'إشعارات الأمان لا تُكتم',
            'Security notifications cannot be muted',
          );
        }
        if (!muted.includes(item)) muted.push(item);
      }
      next.mutedCategories = muted;
    }
    if (body.quietEnabled !== undefined) {
      if (typeof body.quietEnabled !== 'boolean') {
        throw bad('INVALID_QUIET', 'الهدوء الليلي قيمة منطقية', 'quietEnabled must be boolean');
      }
      next.quietEnabled = body.quietEnabled;
    }
    for (const key of ['quietStartMinute', 'quietEndMinute'] as const) {
      if (body[key] !== undefined) {
        const v = body[key];
        if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 1439) {
          throw bad('INVALID_QUIET_TIME', 'وقت الهدوء دقائق من منتصف الليل (0–1439)', 'Quiet time must be minutes 0-1439');
        }
        next[key] = v as number;
      }
    }
    if (next.quietStartMinute === next.quietEndMinute) {
      throw bad('INVALID_QUIET_TIME', 'بداية الهدوء ونهايته لا تتطابقان', 'Quiet start and end must differ');
    }
    if (body.digestMode !== undefined) {
      if (!['off', 'daily'].includes(body.digestMode as string)) {
        throw bad('INVALID_DIGEST', 'وضع الملخص: إيقاف أو يومي', 'Digest mode must be off or daily');
      }
      next.digestMode = body.digestMode as string;
    }
    if (body.digestHour !== undefined) {
      const v = body.digestHour;
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 23) {
        throw bad('INVALID_DIGEST_HOUR', 'ساعة الملخص 0–23', 'Digest hour must be 0-23');
      }
      next.digestHour = v as number;
    }
    const row = await this.prisma.notificationPreference.upsert({
      where: { userId: actor.userId },
      create: { userId: actor.userId, timezone: 'Asia/Aden', ...next },
      update: next,
    });
    return this.presentPreference(row);
  }

  /** ملخص مجمع: محتجَز بانتظار الملخص + غير مقروء ظاهر بفئاته. */
  async digest(actor: AuthPrincipal) {
    await this.releaseDue();
    const [pending, unread] = await Promise.all([
      this.prisma.notification.groupBy({
        by: ['category'],
        where: {
          userId: actor.userId, deliveryState: 'digest_pending',
        },
        _count: { _all: true },
        _min: { availableAt: true },
      }),
      this.prisma.notification.groupBy({
        by: ['category'],
        where: {
          ...this.visibleWhere(actor.userId),
          readAt: null, archivedAt: null,
        },
        _count: { _all: true },
      }),
    ]);
    const group = (
      rows: { category: string; _count: { _all: number } }[],
    ) => NOTIFICATION_CATEGORIES.map((c) => ({
      category: c, labelAr: CATEGORY_LABEL_AR[c],
      count: rows.find((r) => r.category === c)?._count._all ?? 0,
    })).filter((r) => r.count > 0);
    return {
      pendingDigest: group(pending),
      pendingTotal: pending.reduce((a, r) => a + r._count._all, 0),
      nextDigestAt:
        pending.map((r) => r._min.availableAt).filter(Boolean)
          .sort()[0]?.toISOString() ?? null,
      unread: group(unread),
      unreadTotal: unread.reduce((a, r) => a + r._count._all, 0),
    };
  }

  /**
   * تشغيل ملخص مستحق للمستخدم نفسه: يطلق المحتجَز الحان ويكتب
   * إشعار ملخص واحداً بمفتاح منع تكرار يومي من قالب digest_daily
   * إن وجد نشطاً، وإلا نص افتراضي. لا تكرار عند إعادة التشغيل.
   */
  async runDigest(actor: AuthPrincipal) {
    const now = new Date();
    const due = await this.prisma.notification.findMany({
      where: {
        userId: actor.userId, deliveryState: 'digest_pending',
        availableAt: { lte: now },
      },
      select: { id: true, category: true },
    });
    if (due.length === 0) {
      return { released: 0, summaryCreated: false };
    }
    const byCategory = new Map<string, number>();
    for (const row of due) {
      byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + 1);
    }
    const summaryAr = [...byCategory.entries()]
      .map(([c, n]) => `${CATEGORY_LABEL_AR[c as NotificationCategory] ?? c}: ${n}`)
      .join('، ');
    const template = await this.prisma.notificationTemplate.findFirst({
      where: { key: 'digest_daily', isActive: true },
    });
    let titleAr = `ملخص إشعاراتك: ${due.length} إشعاراً`;
    let bodyAr: string | null = summaryAr;
    let titleEn = `Your notification digest: ${due.length}`;
    let bodyEn: string | null = null;
    if (template) {
      const values = { count: due.length, summary: summaryAr };
      const t = renderTemplateText(template.titleAr, values);
      const b = renderTemplateText(template.bodyAr, values);
      const te = renderTemplateText(template.titleEn, values);
      const be = renderTemplateText(template.bodyEn, values);
      if (t.ok && b.ok && te.ok && be.ok) {
        titleAr = t.text; bodyAr = b.text;
        titleEn = te.text; bodyEn = be.text;
      }
    }
    const dayKey = now.toISOString().slice(0, 10);
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.notification.updateMany({
        where: { id: { in: due.map((d) => d.id) } },
        data: { deliveryState: 'delivered', availableAt: null },
      });
      const inserted = await tx.notification.createMany({
        data: [{
          id: randomUUID(), userId: actor.userId, role: actor.role,
          type: 'digest_summary', category: 'order', priority: 'normal',
          titleAr, titleEn, bodyAr, bodyEn,
          linkPath: '/notifications', entityType: 'digest',
          templateKey: template?.key ?? null,
          deliveryState: 'delivered',
          dedupeKey: `digest:${actor.userId}:${dayKey}:${due.length}`,
          createdAt: now,
        }],
        skipDuplicates: true,
      });
      return inserted.count > 0;
    }, TX_OPTIONS);
    return { released: due.length, summaryCreated: created };
  }

  // ---------- إدارة: فشل Outbox ----------
  async adminOutbox(
    query: Record<string, string | undefined>,
  ) {
    const page = clampInt(query.page, 1, 1, 10000);
    const pageSize = clampInt(query.pageSize, 20, 1, 100);
    const where: Prisma.OutboxEventWhereInput = {};
    if (query.status !== undefined) {
      if (!['pending', 'processing', 'processed', 'dead'].includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة Outbox غير صالحة', 'Invalid outbox status');
      }
      where.status = query.status;
    }
    if (query.eventType) where.eventType = query.eventType.slice(0, 80);
    const [total, rows, counts] = await Promise.all([
      this.prisma.outboxEvent.count({ where }),
      this.prisma.outboxEvent.findMany({
        where,
        orderBy: [{ seq: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, eventType: true, aggregateType: true,
          recipientRole: true, status: true, attempts: true,
          availableAt: true, processedAt: true, deadAt: true,
          lastError: true, createdAt: true, updatedAt: true,
        },
      }),
      this.prisma.outboxEvent.groupBy({
        by: ['status'], _count: { _all: true },
      }),
    ]);
    const byStatus: Record<string, number> = {
      pending: 0, processing: 0, processed: 0, dead: 0,
    };
    for (const row of counts) byStatus[row.status] = row._count._all;
    return {
      data: rows.map((r) => ({
        id: r.id, eventType: r.eventType,
        aggregateType: r.aggregateType,
        recipientRole: r.recipientRole, status: r.status,
        attempts: r.attempts,
        availableAt: r.availableAt.toISOString(),
        processedAt: r.processedAt?.toISOString() ?? null,
        deadAt: r.deadAt?.toISOString() ?? null,
        lastError: r.lastError,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      meta: { page, pageSize, total, byStatus },
    };
  }

  async adminRetryOutbox(
    actor: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid body');
    }
    rejectUnknown(body, ['reason']);
    const reason = reasonOf(body);
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { status: string; attempts: number }[]
      >`SELECT "status", "attempts" FROM "outbox_events"
        WHERE "id" = ${id} FOR UPDATE`;
      if (rows.length === 0) {
        throw notFound(
          'OUTBOX_NOT_FOUND', 'حدث Outbox غير موجود',
          'Outbox event not found',
        );
      }
      if (rows[0].status === 'processed') {
        throw conflict(
          'OUTBOX_ALREADY_PROCESSED',
          'الحدث معالَج أصلاً ولا يحتاج إعادة محاولة',
          'Event already processed',
        );
      }
      if (rows[0].status === 'processing') {
        throw conflict(
          'OUTBOX_PROCESSING',
          'الحدث قيد المعالجة الآن',
          'Event is being processed',
        );
      }
      await tx.outboxEvent.update({
        where: { id },
        data: {
          status: 'pending', attempts: 0, availableAt: now,
          lockedAt: null, lockedBy: null, deadAt: null,
          lastError: null, updatedAt: now,
        },
      });
      await tx.notificationAuditLog.create({
        data: {
          id: randomUUID(), action: 'outbox_retry',
          actorUserId: actor.userId, actorRole: actor.role,
          entityType: 'outbox_event', entityId: id, reason,
          metadata: {
            previousStatus: rows[0].status,
            previousAttempts: rows[0].attempts,
          },
          at: now,
        },
      });
      return { previousStatus: rows[0].status };
    }, TX_OPTIONS);
    const result = await this.deliveryRepository.processOutbox({
      limit: 50,
      workerId: `admin-retry-${randomUUID()}`,
      nowMs: Date.now(),
    }).catch((error: unknown) => {
      this.logger.warn(`outbox retry processing deferred: ${String(error)}`);
      return null;
    });
    const row = await this.prisma.outboxEvent.findUnique({
      where: { id },
      select: { status: true, attempts: true, lastError: true },
    });
    return {
      id, ...updated,
      status: row?.status, attempts: row?.attempts,
      lastError: row?.lastError,
      processing: result,
    };
  }

  // ---------- إدارة: قوالب ----------
  private presentTemplate(row: {
    id: string; key: string; category: string; titleAr: string;
    bodyAr: string; titleEn: string; bodyEn: string;
    variables: string[]; isActive: boolean; isDemo: boolean;
    version: number; createdAt: Date; updatedAt: Date;
  }) {
    return {
      id: row.id, key: row.key, category: row.category,
      categoryLabelAr:
        CATEGORY_LABEL_AR[row.category as NotificationCategory]
        ?? row.category,
      titleAr: row.titleAr, bodyAr: row.bodyAr,
      titleEn: row.titleEn, bodyEn: row.bodyEn,
      variables: row.variables, isActive: row.isActive,
      isDemo: row.isDemo, version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async adminListTemplates(query: Record<string, string | undefined>) {
    const where: Prisma.NotificationTemplateWhereInput = {};
    if (query.category !== undefined) {
      if (!isNotificationCategory(query.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      where.category = query.category;
    }
    if (query.activeOnly === 'true') where.isActive = true;
    const rows = await this.prisma.notificationTemplate.findMany({
      where, orderBy: [{ category: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((r) => this.presentTemplate(r));
  }

  private templateDto(body: unknown, partial: boolean) {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid body');
    }
    rejectUnknown(body, [
      'key', 'category', 'titleAr', 'bodyAr', 'titleEn', 'bodyEn',
      'variables', 'isActive', 'reason',
    ]);
    const text = (
      key: string, min: number, max: number,
    ): string | undefined => {
      if (body[key] === undefined) {
        if (partial) return undefined;
        throw bad('TEMPLATE_FIELD_REQUIRED', `حقل القالب مطلوب: ${key}`, `Template field required: ${key}`);
      }
      return requiredText(
        body[key], min, max, 'INVALID_TEMPLATE_TEXT',
        'نص قالب غير صالح', 'Invalid template text',
      );
    };
    let category: string | undefined;
    if (body.category !== undefined || !partial) {
      if (!isNotificationCategory(body.category)) {
        throw bad('INVALID_CATEGORY', 'فئة إشعار غير صالحة', 'Invalid notification category');
      }
      category = body.category;
    }
    let variables: string[] | undefined;
    if (body.variables !== undefined || !partial) {
      if (!Array.isArray(body.variables) || body.variables.length > 10
        || body.variables.some((v) => typeof v !== 'string')) {
        throw bad('INVALID_VARIABLES', 'متغيرات القالب قائمة أسماء حتى 10', 'Template variables must be up to 10 names');
      }
      variables = body.variables as string[];
    }
    let isActive: boolean | undefined;
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') {
        throw bad('INVALID_ACTIVE', 'isActive قيمة منطقية', 'isActive must be boolean');
      }
      isActive = body.isActive;
    }
    return {
      category,
      titleAr: text('titleAr', 2, 200),
      bodyAr: text('bodyAr', 2, 500),
      titleEn: text('titleEn', 2, 200),
      bodyEn: text('bodyEn', 2, 500),
      variables, isActive,
    };
  }

  private assertTemplateValid(
    texts: string[], variables: string[],
  ): void {
    const error = validateTemplateText(texts, variables);
    if (error) {
      throw bad('INVALID_TEMPLATE', error, 'Invalid notification template');
    }
  }

  async adminCreateTemplate(actor: AuthPrincipal, body: unknown) {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid body');
    }
    const key = requiredText(
      body.key, 3, 60, 'INVALID_TEMPLATE_KEY',
      'مفتاح قالب غير صالح', 'Invalid template key',
    );
    if (!/^[a-z][a-z0-9_]*$/.test(key)) {
      throw bad('INVALID_TEMPLATE_KEY', 'مفتاح القالب أحرف صغيرة وأرقام وشرطة سفلية', 'Template key must be snake_case');
    }
    const reason = reasonOf(body);
    const dto = this.templateDto(body, false);
    this.assertTemplateValid(
      [dto.titleAr!, dto.bodyAr!, dto.titleEn!, dto.bodyEn!],
      dto.variables!,
    );
    const now = new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.notificationTemplate.create({
          data: {
            id: randomUUID(), key, category: dto.category!,
            titleAr: dto.titleAr!, bodyAr: dto.bodyAr!,
            titleEn: dto.titleEn!, bodyEn: dto.bodyEn!,
            variables: dto.variables!,
            isActive: dto.isActive ?? true, isDemo: false,
            createdByUserId: actor.userId,
            updatedByUserId: actor.userId,
            createdAt: now, updatedAt: now,
          },
        });
        await tx.notificationAuditLog.create({
          data: {
            id: randomUUID(), action: 'template_created',
            actorUserId: actor.userId, actorRole: actor.role,
            entityType: 'notification_template', entityId: row.id,
            reason, metadata: { key }, at: now,
          },
        });
        return this.presentTemplate(row);
      }, TX_OPTIONS);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002'
      ) {
        throw conflict(
          'TEMPLATE_KEY_EXISTS', 'مفتاح قالب مستخدم أصلاً',
          'Template key already exists',
        );
      }
      throw error;
    }
  }

  /**
   * الدفعة 151: نسخ قالب إشعار بمفتاح جديد
   * معطَّلاً. فحص الكود: إنشاء/تعديل/معاينة/
   * إرسال تجريبي قائمة ونسخ قالب غائب فبُني
   * لتجهيز صياغة بديلة بلا إعادة إدخال.
   * جسم صارم {key, reason} بسبب إلزامي
   * ومفتاح مختلف غير مستخدم فإعادة الإرسال
   * 409 بلا نسخة ثانية. النسخة معطَّلة
   * دائماً بنفس النصين والفئة والمتغيرات
   * ووسم التجريبي فلا تنافس المصدر عند
   * اختيار قالب نشط، وتدقيق
   * template_duplicated بمعرّف المصدر وسبب
   * موثق بلا نص قالب، داخل معاملة النسخ
   * وقفل قوالب يسلسل التزامن.
   */
  async adminDuplicateTemplate(
    actor: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid body');
    }
    rejectUnknown(body, ['key', 'reason']);
    const key = requiredText(
      body.key, 3, 60, 'INVALID_TEMPLATE_KEY',
      'مفتاح قالب غير صالح', 'Invalid template key',
    );
    if (!/^[a-z][a-z0-9_]*$/.test(key)) {
      throw bad('INVALID_TEMPLATE_KEY', 'مفتاح القالب أحرف صغيرة وأرقام وشرطة سفلية', 'Template key must be snake_case');
    }
    const reason = reasonOf(body);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'notification-templates'}))`;
      const source = await tx.notificationTemplate.findUnique({
        where: { id },
      });
      if (!source) {
        throw notFound(
          'TEMPLATE_NOT_FOUND', 'القالب غير موجود', 'Template not found',
        );
      }
      const taken = await tx.notificationTemplate.findUnique({
        where: { key }, select: { id: true },
      });
      if (taken) {
        throw conflict(
          'TEMPLATE_KEY_EXISTS', 'مفتاح قالب مستخدم أصلاً',
          'Template key already exists',
        );
      }
      this.assertTemplateValid(
        [source.titleAr, source.bodyAr, source.titleEn, source.bodyEn],
        source.variables,
      );
      const row = await tx.notificationTemplate.create({
        data: {
          id: randomUUID(), key, category: source.category,
          titleAr: source.titleAr, bodyAr: source.bodyAr,
          titleEn: source.titleEn, bodyEn: source.bodyEn,
          variables: source.variables,
          isActive: false, isDemo: source.isDemo,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
          createdAt: now, updatedAt: now,
        },
      });
      await tx.notificationAuditLog.create({
        data: {
          id: randomUUID(), action: 'template_duplicated',
          actorUserId: actor.userId, actorRole: actor.role,
          entityType: 'notification_template', entityId: row.id,
          reason,
          metadata: {
            sourceTemplateId: source.id, category: source.category,
            isDemo: source.isDemo,
          },
          at: now,
        },
      });
      return row;
    }, TX_OPTIONS);
    return { template: this.presentTemplate(saved), sourceId: id };
  }

  async adminUpdateTemplate(
    actor: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid body');
    }
    const reason = reasonOf(body);
    const dto = this.templateDto(body, true);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.notificationTemplate.findUnique({
        where: { id },
      });
      if (!existing) {
        throw notFound(
          'TEMPLATE_NOT_FOUND', 'القالب غير موجود', 'Template not found',
        );
      }
      const merged = {
        category: dto.category ?? existing.category,
        titleAr: dto.titleAr ?? existing.titleAr,
        bodyAr: dto.bodyAr ?? existing.bodyAr,
        titleEn: dto.titleEn ?? existing.titleEn,
        bodyEn: dto.bodyEn ?? existing.bodyEn,
        variables: dto.variables ?? existing.variables,
        isActive: dto.isActive ?? existing.isActive,
      };
      this.assertTemplateValid(
        [merged.titleAr, merged.bodyAr, merged.titleEn, merged.bodyEn],
        merged.variables,
      );
      const row = await tx.notificationTemplate.update({
        where: { id },
        data: {
          ...merged,
          version: { increment: 1 },
          updatedByUserId: actor.userId, updatedAt: now,
        },
      });
      await tx.notificationAuditLog.create({
        data: {
          id: randomUUID(), action: 'template_updated',
          actorUserId: actor.userId, actorRole: actor.role,
          entityType: 'notification_template', entityId: id,
          reason, metadata: { key: existing.key, version: row.version },
          at: now,
        },
      });
      return this.presentTemplate(row);
    }, TX_OPTIONS);
  }

  async adminPreviewTemplate(id: string, body: unknown) {
    const row = await this.prisma.notificationTemplate.findUnique({
      where: { id },
    });
    if (!row) {
      throw notFound(
        'TEMPLATE_NOT_FOUND', 'القالب غير موجود', 'Template not found',
      );
    }
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['values']);
    const values = isRecord(dto.values) ? dto.values : {};
    for (const key of Object.keys(values)) {
      if (!row.variables.includes(key)) {
        throw bad(
          'UNKNOWN_VARIABLE', `متغير غير معلن: ${key}`,
          `Unknown variable: ${key}`,
        );
      }
    }
    const render = (text: string) => {
      const result = renderTemplateText(text, values);
      if (!result.ok) {
        throw bad('TEMPLATE_RENDER_FAILED', result.error, 'Template render failed');
      }
      return result.text;
    };
    return {
      key: row.key, category: row.category,
      titleAr: render(row.titleAr), bodyAr: render(row.bodyAr),
      titleEn: render(row.titleEn), bodyEn: render(row.bodyEn),
    };
  }

  /** إرسال تجريبي للذات فقط من قالب نشط — لا بث للمستخدمين. */
  async adminSendTemplateTest(
    actor: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid body');
    }
    rejectUnknown(body, ['values', 'reason']);
    const reason = reasonOf(body);
    const row = await this.prisma.notificationTemplate.findUnique({
      where: { id },
    });
    if (!row) {
      throw notFound(
        'TEMPLATE_NOT_FOUND', 'القالب غير موجود', 'Template not found',
      );
    }
    if (!row.isActive) {
      throw conflict(
        'TEMPLATE_INACTIVE', 'القالب غير نشط', 'Template is inactive',
      );
    }
    const preview = await this.adminPreviewTemplate(id, {
      values: body.values,
    });
    const now = new Date();
    const notification = await this.prisma.$transaction(async (tx) => {
      const created = await tx.notification.create({
        data: {
          id: randomUUID(), userId: actor.userId, role: actor.role,
          type: `template_test_${row.key}`.slice(0, 80),
          category: row.category,
          priority: row.category === 'security' ? 'critical' : 'normal',
          titleAr: preview.titleAr, titleEn: preview.titleEn,
          bodyAr: preview.bodyAr, bodyEn: preview.bodyEn,
          linkPath: '/notifications', entityType: 'notification_template',
          entityId: row.id, templateKey: row.key,
          deliveryState: 'delivered',
          dedupeKey: `template-test:${row.id}:${actor.userId}:${randomUUID()}`,
          createdAt: now,
        },
      });
      await tx.notificationAuditLog.create({
        data: {
          id: randomUUID(), action: 'template_test_sent',
          actorUserId: actor.userId, actorRole: actor.role,
          entityType: 'notification_template', entityId: row.id,
          reason, metadata: { key: row.key, toSelf: true }, at: now,
        },
      });
      return created;
    }, TX_OPTIONS);
    return this.present(notification);
  }

  /** تدقيق مركز الإشعارات للإدارة ذات الصلاحية. */
  async adminAudit(query: Record<string, string | undefined>) {
    const page = clampInt(query.page, 1, 1, 10000);
    const pageSize = clampInt(query.pageSize, 20, 1, 100);
    const where: Prisma.NotificationAuditLogWhereInput = {};
    if (query.action) where.action = query.action.slice(0, 60);
    const [total, rows] = await Promise.all([
      this.prisma.notificationAuditLog.count({ where }),
      this.prisma.notificationAuditLog.findMany({
        where, orderBy: [{ at: 'desc' }, { seq: 'desc' }],
        skip: (page - 1) * pageSize, take: pageSize,
      }),
    ]);
    return {
      data: rows.map((r) => ({
        id: r.id, action: r.action, actorUserId: r.actorUserId,
        actorRole: r.actorRole, entityType: r.entityType,
        entityId: r.entityId, reason: r.reason,
        metadata: r.metadata, at: r.at.toISOString(),
      })),
      meta: { page, pageSize, total },
    };
  }
}

function clampInt(
  raw: string | undefined, fallback: number, min: number, max: number,
): number {
  const value = Number(raw);
  if (!Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function parseDate(
  raw: string | undefined, field: string,
): Date | undefined {
  if (!raw) return undefined;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw bad(
      'INVALID_DATE', `تاريخ غير صالح: ${field}`,
      `Invalid date: ${field}`,
    );
  }
  return date;
}

function minuteLabel(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

