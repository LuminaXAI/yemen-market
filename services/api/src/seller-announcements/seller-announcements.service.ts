import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import {
  MAX_PAGE_SIZE, parsePagination, totalPages,
} from '../common/pagination';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { lockStoreFollow } from '../store-follows/first-publish';
import { hasPermission, StaffRole } from '../auth/permissions';

/**
 * الدفعة 71: إعلان متجر ينشره البائع (فجوة موثقة في
 * تقرير 60: لا رسائل بائع لمتابعيه). إعلان نشط واحد لكل
 * متجر ومدة 1–14 يوماً وحد نشر تشغيلي 3 في 24 ساعة،
 * نص منقى بلا HTML/بيانات تواصل، إشعار Outbox داخلي
 * واحد لكل متابع لحظة النشر تحت قفل المتابعة نفسه فلا
 * أثر رجعي ولا تكرار، عرض عام للنشط وحده، إنهاء بائع
 * بعدم تكرار، وإخفاء إدارة بسبب موثق. لا سعر ملزم ولا
 * SMS/FCM ولا قائمة متابعين لأي دور.
 */
export const ANNOUNCEMENT_TYPE = 'store_announcement';
const MAX_PER_DAY = 3;
const MAX_DAYS = 14;
const MAX_SCHEDULE_DAYS = 14;

function bad(code: string, ar: string, en: string,
  status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}

function cleanText(
  value: unknown, min: number, max: number, required: boolean,
): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) {
      throw bad('ANNOUNCEMENT_TEXT_REQUIRED',
        'عنوان الإعلان ونصه العربيان مطلوبان',
        'Arabic announcement title and body are required');
    }
    return null;
  }
  if (typeof value !== 'string') {
    throw bad('ANNOUNCEMENT_TEXT_INVALID', 'نص الإعلان غير صالح',
      'Invalid announcement text');
  }
  const clean = value
    .replace(/<[^>]*>/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // لا بيانات تواصل في إعلان عام: هاتف يمني/دولي أو بريد أو رابط.
  if (/(?:\+?967|00967)?\s?7\d{8}\b/.test(clean.replace(/[\s-]/g, ''))
    || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(clean)
    || /https?:\/\//i.test(clean)) {
    throw bad('ANNOUNCEMENT_CONTACT_FORBIDDEN',
      'لا بيانات تواصل أو روابط في إعلان المتجر',
      'No contact details or links in a store announcement');
  }
  if (clean.length < min || clean.length > max) {
    throw bad('ANNOUNCEMENT_TEXT_INVALID',
      `نص الإعلان بين ${min} و${max} حرفاً`,
      `Announcement text must be ${min}-${max} characters`);
  }
  return clean;
}

interface AnnouncementRow {
  id: string;
  sellerId: string;
  titleAr: string;
  titleEn: string | null;
  bodyAr: string;
  bodyEn: string | null;
  status: string;
  startsAt: Date;
  endsAt: Date;
  endedAt: Date | null;
  hiddenReason: string | null;
  followerCount: number;
  notifiedCount: number;
  notifiedAt: Date | null;
  expiryNotifiedAt: Date | null;
  version: number;
  createdAt: Date;
  seller?: {
    id: string; slug: string | null; nameAr: string;
    nameEn: string | null; status: string; isDemo: boolean;
  };
}

function derivedStatus(row: AnnouncementRow, now = new Date()) {
  if (row.status !== 'published') return row.status;
  if (row.endsAt.getTime() <= now.getTime()) return 'expired';
  // الدفعة 74: مجدول لم يبدأ بعد لا يظهر عاماً ولا يُشعَر به.
  return row.startsAt.getTime() > now.getTime() ? 'scheduled' : 'active';
}

function present(row: AnnouncementRow, audience: 'public' | 'owner' | 'admin') {
  const base = {
    id: row.id,
    sellerId: row.sellerId,
    titleAr: row.titleAr,
    titleEn: row.titleEn,
    bodyAr: row.bodyAr,
    bodyEn: row.bodyEn,
    status: derivedStatus(row),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    ...(row.seller ? {
      seller: {
        id: row.seller.id,
        slug: row.seller.slug ?? undefined,
        nameAr: row.seller.nameAr,
        nameEn: row.seller.nameEn,
        isDemo: row.seller.isDemo,
      },
    } : {}),
  };
  if (audience === 'public') return base;
  return {
    ...base,
    endedAt: row.endedAt?.toISOString() ?? null,
    followerCount: row.followerCount,
    notifiedCount: row.notifiedCount,
    notifiedAt: row.notifiedAt?.toISOString() ?? null,
    expiryNotifiedAt: row.expiryNotifiedAt?.toISOString() ?? null,
    version: row.version,
    ...(audience === 'admin'
      ? { hiddenReason: row.hiddenReason } : {}),
  };
}

@Injectable()
export class SellerAnnouncementsService {
  constructor(private readonly prisma: PrismaService) {}

  private sellerIdOf(user: AuthPrincipal): string {
    if (!user.sellerId) {
      throw bad('SELLER_NOT_FOUND', 'المتجر غير موجود',
        'Store not found', HttpStatus.NOT_FOUND);
    }
    return user.sellerId;
  }

  async publish(user: AuthPrincipal, body: unknown) {
    const sellerId = this.sellerIdOf(user);
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات الإعلان غير صالحة',
        'Invalid announcement data');
    }
    for (const key of Object.keys(dto)) {
      if (!['titleAr', 'titleEn', 'bodyAr', 'bodyEn', 'durationDays',
        'startsAt'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const titleAr = cleanText(dto.titleAr, 3, 80, true) as string;
    const bodyAr = cleanText(dto.bodyAr, 3, 500, true) as string;
    const titleEn = cleanText(dto.titleEn, 3, 80, false);
    const bodyEn = cleanText(dto.bodyEn, 3, 500, false);
    const durationDays = dto.durationDays === undefined
      ? 7 : dto.durationDays;
    if (!Number.isInteger(durationDays)
      || (durationDays as number) < 1
      || (durationDays as number) > MAX_DAYS) {
      throw bad('INVALID_DURATION',
        `مدة الإعلان 1–${MAX_DAYS} يوماً`,
        `Announcement duration must be 1-${MAX_DAYS} days`);
    }

    // الدفعة 74: بدء مستقبلي اختياري حتى 14 يوماً؛ غيابه نشر فوري.
    let scheduledStart: Date | null = null;
    if (dto.startsAt !== undefined && dto.startsAt !== null) {
      if (typeof dto.startsAt !== 'string') {
        throw bad('INVALID_STARTS_AT',
          'وقت بدء الإعلان غير صالح', 'Invalid announcement start time');
      }
      scheduledStart = new Date(dto.startsAt);
      const nowMs = Date.now();
      if (Number.isNaN(scheduledStart.getTime())
        || scheduledStart.getTime() <= nowMs
        || scheduledStart.getTime()
          > nowMs + MAX_SCHEDULE_DAYS * 24 * 3600_000) {
        throw bad('INVALID_STARTS_AT',
          `بدء الإعلان مستقبلي وحتى ${MAX_SCHEDULE_DAYS} يوماً`,
          `Announcement start must be in the future, within ${MAX_SCHEDULE_DAYS} days`);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // قفل المتابعة نفسه: من تابع/ألغى مع النشر يتسلسل معه.
      await lockStoreFollow(tx, sellerId);
      const seller = await tx.seller.findUnique({
        where: { id: sellerId },
        select: {
          id: true, slug: true, nameAr: true, nameEn: true,
          status: true, isDemo: true,
        },
      });
      if (!seller) {
        throw bad('SELLER_NOT_FOUND', 'المتجر غير موجود',
          'Store not found', HttpStatus.NOT_FOUND);
      }
      if (seller.status !== 'active') {
        throw bad('SELLER_SUSPENDED',
          'متجرك موقوف فلا يُنشر إعلان؛ تواصل مع الإدارة',
          'Your store is suspended; announcements are blocked',
          HttpStatus.FORBIDDEN);
      }
      const now = new Date();
      const active = await tx.sellerAnnouncement.findFirst({
        where: {
          sellerId, status: 'published', endsAt: { gt: now },
        },
        select: { id: true },
      });
      if (active) {
        throw bad('ANNOUNCEMENT_ACTIVE_EXISTS',
          'لديك إعلان نشط؛ أنهِه أولاً قبل نشر آخر',
          'You already have an active announcement; end it first',
          HttpStatus.CONFLICT);
      }
      const since = new Date(now.getTime() - 24 * 3600_000);
      const recent = await tx.sellerAnnouncement.count({
        where: { sellerId, createdAt: { gte: since } },
      });
      if (recent >= MAX_PER_DAY) {
        throw bad('ANNOUNCEMENT_RATE_LIMIT',
          `حد النشر ${MAX_PER_DAY} إعلانات في 24 ساعة`,
          `Announcement limit is ${MAX_PER_DAY} per 24 hours`,
          HttpStatus.TOO_MANY_REQUESTS);
      }
      const startsAt = scheduledStart ?? now;
      const scheduled = scheduledStart !== null;
      // الدفعة 83: العدد يشمل المكتوم والإشعار لغيره وحده.
      const followers = scheduled ? [] : await tx.customerStoreFollow
        .findMany({
          where: { sellerId },
          select: { customerId: true, notificationsMuted: true },
          orderBy: { seq: 'asc' },
        });
      const notifiedFollowers = followers.filter(
        (f) => !f.notificationsMuted);
      const id = `ann-${randomUUID()}`;
      const endsAt = new Date(
        startsAt.getTime() + (durationDays as number) * 24 * 3600_000);
      const row = await tx.sellerAnnouncement.create({
        data: {
          id, sellerId, titleAr, titleEn, bodyAr, bodyEn,
          status: 'published', startsAt, endsAt,
          followerCount: followers.length,
          notifiedCount: notifiedFollowers.length,
          notifiedAt: scheduled ? null : now,
        },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      if (notifiedFollowers.length > 0) {
        const linkPath = seller.slug
          ? `/stores/${seller.slug}` : `/stores/${seller.id}`;
        await tx.outboxEvent.createMany({
          data: notifiedFollowers.map(({ customerId }) => {
            const dedupeKey =
              `outbox:${ANNOUNCEMENT_TYPE}:${id}:${customerId}`;
            return {
              id: randomUUID(),
              aggregateType: 'seller_announcement',
              aggregateId: id,
              eventType: ANNOUNCEMENT_TYPE,
              recipientUserId: customerId,
              recipientRole: 'customer',
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: customerId,
                role: 'customer',
                type: ANNOUNCEMENT_TYPE,
                titleAr: `إعلان من «${seller.nameAr}»: ${titleAr}`,
                titleEn: titleEn
                  ? `Announcement from ${seller.nameEn || seller.nameAr}: ${titleEn}`
                  : `Announcement from ${seller.nameEn || seller.nameAr}`,
                bodyAr,
                bodyEn: bodyEn ?? bodyAr,
                linkPath,
                entityType: 'seller_announcement',
                entityId: id,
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
      await tx.sellerAnnouncementAuditLog.create({
        data: {
          id: `annlog-${randomUUID()}`,
          announcementId: id,
          sellerId,
          action: scheduled
            ? 'seller_announcement_scheduled'
            : 'seller_announcement_published',
          actorUserId: user.userId,
          actorRole: 'seller',
        },
      });
      return {
        announcement: present(row, 'owner'),
        noteAr: scheduled
          ? 'إعلان مجدول: يظهر ويصل متابعيك الحاليين عند بدئه '
            + 'إشعاراً داخلياً واحداً؛ لا SMS ولا سعر ملزم.'
          : 'وصل إشعار داخلي واحد لكل متابع حالي؛ لا SMS ولا '
            + 'أثر رجعي لمن يتابع لاحقاً، والإعلان لا يثبّت سعراً.',
        noteEn: scheduled
          ? 'Scheduled announcement: it appears and notifies '
            + 'current followers in-app when it starts; no SMS, '
            + 'no locked price.'
          : 'One in-app notification per current follower; no SMS, '
            + 'no retroactive notice, and no price is locked.',
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 143: نسخ البائع إعلانه المنتهي
   * أو الملغي إعلاناً مجدولاً مستقبلياً.
   * فحص الكود: نشر/جدولة/تعديل مجدول/
   * إلغاء/إنهاء قائمة ونسخ إعلان سابق
   * غائب، فبُني لتجديد إعلان موسمي بلا
   * إعادة إدخال. البائع وحده لإعلانه
   * (غيره 404، أدوار خاطئة 403 في
   * المتحكم) بجسم صارم {startsAt,
   * durationDays?, reason?} وبدء مستقبلي
   * إلزامي حتى 14 يوماً فلا نشر فوري
   * صامت ولا إشعار متابعين قبل البدء
   * (تفعيل الجدولة القائم يشعر مرة
   * واحدة). المصدر منتهٍ طبيعياً أو
   * منهيّ أو ملغي وحده؛ النشط والمجدول
   * والمخفي بقرار إدارة 409 صوناً
   * للإشراف. النصوص تُنسخ كما هي
   * وعدّادات المتابعين والإشعار صفر،
   * وحد نشط/مجدول واحد و3 في 24 ساعة
   * كما النشر. قفل المتابعة يسلسل
   * التزامن فنسخة وتدقيق واحدين
   * وإعادة الإرسال 409، وفشل منتصف
   * المعاملة rollback كامل. تدقيق
   * seller_announcement_duplicated
   * بالسبب وحده بلا نص إعلان.
   */
  async duplicate(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.sellerIdOf(user);
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات النسخ غير صالحة',
        'Invalid duplicate data');
    }
    for (const key of Object.keys(dto)) {
      if (!['startsAt', 'durationDays', 'reason'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.startsAt !== 'string') {
      throw bad('INVALID_STARTS_AT',
        'وقت بدء النسخة المجدولة مطلوب',
        'Scheduled copy start time is required');
    }
    const startsAt = new Date(dto.startsAt);
    const nowMs = Date.now();
    if (Number.isNaN(startsAt.getTime())
      || startsAt.getTime() <= nowMs
      || startsAt.getTime()
        > nowMs + MAX_SCHEDULE_DAYS * 24 * 3600_000) {
      throw bad('INVALID_STARTS_AT',
        `بدء النسخة مستقبلي وحتى ${MAX_SCHEDULE_DAYS} يوماً`,
        `Copy start must be in the future, within ${MAX_SCHEDULE_DAYS} days`);
    }
    let durationDays: number | null = null;
    if (dto.durationDays !== undefined) {
      if (!Number.isInteger(dto.durationDays)
        || (dto.durationDays as number) < 1
        || (dto.durationDays as number) > MAX_DAYS) {
        throw bad('INVALID_DURATION',
          `مدة الإعلان 1–${MAX_DAYS} يوماً`,
          `Announcement duration must be 1-${MAX_DAYS} days`);
      }
      durationDays = dto.durationDays as number;
    }
    let reason: string | null = null;
    if (dto.reason !== undefined && dto.reason !== null
      && dto.reason !== '') {
      if (typeof dto.reason !== 'string'
        || dto.reason.trim().length < 3
        || dto.reason.trim().length > 300) {
        throw bad('INVALID_REASON', 'سبب النسخ 3–300 حرف',
          'Duplicate reason must be 3-300 characters');
      }
      reason = dto.reason.trim();
    }
    return this.prisma.$transaction(async (tx) => {
      await lockStoreFollow(tx, sellerId);
      const seller = await tx.seller.findUnique({
        where: { id: sellerId },
        select: { id: true, status: true },
      });
      if (!seller) {
        throw bad('SELLER_NOT_FOUND', 'المتجر غير موجود',
          'Store not found', HttpStatus.NOT_FOUND);
      }
      if (seller.status !== 'active') {
        throw bad('SELLER_SUSPENDED',
          'متجرك موقوف فلا يُنسخ إعلان؛ تواصل مع الإدارة',
          'Your store is suspended; announcements are blocked',
          HttpStatus.FORBIDDEN);
      }
      const source = await tx.sellerAnnouncement.findFirst({
        where: { id, sellerId },
      });
      if (!source) {
        throw bad('ANNOUNCEMENT_NOT_FOUND', 'الإعلان غير موجود',
          'Announcement not found', HttpStatus.NOT_FOUND);
      }
      const now = new Date();
      const sourceState = derivedStatus(source, now);
      if (!['ended', 'cancelled', 'expired'].includes(sourceState)) {
        throw bad('ANNOUNCEMENT_SOURCE_NOT_DUPLICABLE',
          'يُنسخ الإعلان المنتهي أو الملغي وحده؛ النشط والمجدول والمخفي لا يُنسخ',
          'Only an ended, cancelled or expired announcement can be duplicated',
          HttpStatus.CONFLICT);
      }
      const active = await tx.sellerAnnouncement.findFirst({
        where: { sellerId, status: 'published', endsAt: { gt: now } },
        select: { id: true },
      });
      if (active) {
        throw bad('ANNOUNCEMENT_ACTIVE_EXISTS',
          'لديك إعلان نشط أو مجدول؛ أنهِه أو ألغِه أولاً',
          'You already have an active or scheduled announcement',
          HttpStatus.CONFLICT);
      }
      const since = new Date(now.getTime() - 24 * 3600_000);
      const recent = await tx.sellerAnnouncement.count({
        where: { sellerId, createdAt: { gte: since } },
      });
      if (recent >= MAX_PER_DAY) {
        throw bad('ANNOUNCEMENT_RATE_LIMIT',
          `حد النشر ${MAX_PER_DAY} إعلانات في 24 ساعة`,
          `Announcement limit is ${MAX_PER_DAY} per 24 hours`,
          HttpStatus.TOO_MANY_REQUESTS);
      }
      const days = durationDays ?? Math.min(MAX_DAYS, Math.max(1,
        Math.round((source.endsAt.getTime()
          - source.startsAt.getTime()) / (24 * 3600_000))));
      const newId = `ann-${randomUUID()}`;
      const row = await tx.sellerAnnouncement.create({
        data: {
          id: newId, sellerId,
          titleAr: source.titleAr, titleEn: source.titleEn,
          bodyAr: source.bodyAr, bodyEn: source.bodyEn,
          status: 'published', startsAt,
          endsAt: new Date(startsAt.getTime() + days * 24 * 3600_000),
          followerCount: 0, notifiedCount: 0, notifiedAt: null,
        },
      });
      await tx.sellerAnnouncementAuditLog.create({
        data: {
          id: `annlog-${randomUUID()}`,
          announcementId: newId, sellerId,
          action: 'seller_announcement_duplicated',
          actorUserId: user.userId, actorRole: 'seller', reason,
        },
      });
      return {
        announcement: present(row, 'owner'),
        sourceId: source.id, alreadyApplied: false,
        noteAr: 'إعلان مجدول منسوخ: يظهر ويصل متابعيك الحاليين عند بدئه إشعاراً داخلياً واحداً؛ لا إشعار الآن ولا SMS.',
        noteEn: 'Duplicated scheduled announcement: it appears and notifies current followers in-app once when it starts; no notification now and no SMS.',
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  async mine(user: AuthPrincipal) {
    const sellerId = this.sellerIdOf(user);
    const rows = await this.prisma.sellerAnnouncement.findMany({
      where: { sellerId },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      take: 50,
    });
    return {
      items: rows.map((r) => present(r, 'owner')),
      maxDurationDays: MAX_DAYS,
      maxPerDay: MAX_PER_DAY,
    };
  }

  async end(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.sellerIdOf(user);
    const dto = (body === undefined || body === null ? {}
      : body) as Record<string, unknown>;
    if (typeof dto !== 'object' || Array.isArray(dto)) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات الإنهاء غير صالحة',
        'Invalid end data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'expectedVersion') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    return this.prisma.$transaction(async (tx) => {
      await lockStoreFollow(tx, sellerId);
      const row = await tx.sellerAnnouncement.findFirst({
        where: { id, sellerId },
      });
      if (!row) {
        throw bad('ANNOUNCEMENT_NOT_FOUND', 'الإعلان غير موجود',
          'Announcement not found', HttpStatus.NOT_FOUND);
      }
      if (dto.expectedVersion !== undefined
        && (!Number.isInteger(dto.expectedVersion)
          || dto.expectedVersion !== row.version)) {
        throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
          'تغيّر الإعلان؛ حدّث الصفحة ثم أعد المحاولة',
          'Announcement changed; refresh and retry',
          HttpStatus.CONFLICT);
      }
      if (row.status !== 'published'
        || row.endsAt.getTime() <= Date.now()) {
        return {
          announcement: present(row, 'owner'),
          alreadyApplied: true,
        };
      }
      const updated = await tx.sellerAnnouncement.update({
        where: { id: row.id },
        data: {
          status: 'ended', endedAt: new Date(),
          version: { increment: 1 },
        },
      });
      await tx.sellerAnnouncementAuditLog.create({
        data: {
          id: `annlog-${randomUUID()}`,
          announcementId: row.id,
          sellerId,
          action: 'seller_announcement_ended',
          actorUserId: user.userId,
          actorRole: 'seller',
        },
      });
      return {
        announcement: present(updated, 'owner'),
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 137: إيقاف البائع كل إعلاناته
   * دفعة واحدة (إيقاف طارئ/إغلاق مؤقت).
   * فحص الكود: إنهاء نشط واحد وإلغاء
   * مجدول واحد قائمان، وإيقاف الكل غائب
   * فبُني. البائع وحده لإعلاناته بجسم
   * صارم وسبب إلزامي: النشط يُنهى
   * والمجدول لم يبدأ يُلغى، والمخفي
   * بإخفاء إدارة والمنتهي طبيعياً
   * يُتخطيان صراحة بلا مساس (إشعار
   * الانتهاء القائم لا يُبتلع)، وإعلانات
   * بائع آخر لا تُمسّ، ولا إشعار متابعين
   * كما الإنهاء الواحد. تدقيق لكل متأثر
   * بالسبب داخل المعاملة، وفراغ
   * alreadyApplied بلا أثر وتدقيق ثانٍ.
   * قفل المتابعة وقفل الصفوف مرتبة
   * يسلسلان التزامن مع التفعيل والإنهاء،
   * وفشل منتصف المعاملة rollback كامل.
   */
  async stopAll(user: AuthPrincipal, body: unknown) {
    const sellerId = this.sellerIdOf(user);
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات الإيقاف غير صالحة',
        'Invalid stop data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'reason') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const reason = typeof dto.reason === 'string'
      ? dto.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) {
      throw bad('REASON_REQUIRED',
        'سبب الإيقاف مطلوب ويجب أن يكون واضحاً',
        'A clear stop reason is required');
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await lockStoreFollow(tx, sellerId);
      await tx.$queryRaw`
        SELECT "id" FROM "seller_announcements"
        WHERE "seller_id" = ${sellerId}
          AND "status" IN ('published', 'hidden')
        ORDER BY "seq" ASC FOR UPDATE`;
      const rows = await tx.sellerAnnouncement.findMany({
        where: { sellerId, status: { in: ['published', 'hidden'] } },
        orderBy: { seq: 'asc' },
      });
      const items: { id: string; outcome: string }[] = [];
      let endedCount = 0;
      let cancelledCount = 0;
      let skippedCount = 0;
      for (const row of rows) {
        let outcome: string;
        if (row.status === 'hidden') {
          outcome = 'skipped_hidden';
        } else if (row.endsAt.getTime() <= now.getTime()) {
          outcome = 'skipped_expired';
        } else if (row.startsAt.getTime() > now.getTime()) {
          outcome = 'cancelled';
        } else {
          outcome = 'ended';
        }
        if (outcome.startsWith('skipped')) {
          skippedCount += 1;
          items.push({ id: row.id, outcome });
          continue;
        }
        await tx.sellerAnnouncement.update({
          where: { id: row.id },
          data: {
            status: outcome, endedAt: now,
            version: { increment: 1 },
          },
        });
        await tx.sellerAnnouncementAuditLog.create({
          data: {
            id: `annlog-${randomUUID()}`,
            announcementId: row.id,
            sellerId,
            action: 'seller_announcement_stopped_all',
            actorUserId: user.userId,
            actorRole: 'seller',
            reason,
          },
        });
        if (outcome === 'ended') endedCount += 1;
        else cancelledCount += 1;
        items.push({ id: row.id, outcome });
      }
      const stoppedCount = endedCount + cancelledCount;
      return {
        stoppedCount, endedCount, cancelledCount, skippedCount,
        items, alreadyApplied: stoppedCount === 0,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 78: تعديل إعلان مجدول قبل بدئه. البائع وحده
   * (غيره 404)، لم يبدأ ولم يُشعَر به، بقفل المتابعة نفسه
   * الذي يقفله التفعيل فسباق التعديل/التفعيل حتمي: من
   * التزم أولاً يحسم، فلا إشعار مكرر ولا ملغي مفعّل.
   * حدود النص/المدة/البدء كالنشر، والتعديل لا ينشئ إعلاناً
   * ولا يصفّر حد النشر 3/24 ساعة (createdAt ثابت).
   * إعادة إرسال مطابقة alreadyApplied بلا تدقيق ثانٍ،
   * وإصدار تفاؤلي مطلوب لأي تغيير فعلي.
   */
  async editScheduled(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.sellerIdOf(user);
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات التعديل غير صالحة',
        'Invalid edit data');
    }
    const editable = [
      'titleAr', 'titleEn', 'bodyAr', 'bodyEn', 'durationDays',
      'startsAt',
    ];
    for (const key of Object.keys(dto)) {
      if (![...editable, 'expectedVersion'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (!editable.some((key) => key in dto)) {
      throw bad('INVALID_ANNOUNCEMENT',
        'لا حقل قابلاً للتعديل في الطلب', 'Nothing to edit');
    }
    const titleAr = 'titleAr' in dto
      ? cleanText(dto.titleAr, 3, 80, true) as string : undefined;
    const bodyAr = 'bodyAr' in dto
      ? cleanText(dto.bodyAr, 3, 500, true) as string : undefined;
    const titleEn = 'titleEn' in dto
      ? cleanText(dto.titleEn, 3, 80, false) : undefined;
    const bodyEn = 'bodyEn' in dto
      ? cleanText(dto.bodyEn, 3, 500, false) : undefined;
    let durationDays: number | undefined;
    if ('durationDays' in dto) {
      if (!Number.isInteger(dto.durationDays)
        || (dto.durationDays as number) < 1
        || (dto.durationDays as number) > MAX_DAYS) {
        throw bad('INVALID_DURATION',
          `مدة الإعلان 1–${MAX_DAYS} يوماً`,
          `Announcement duration must be 1-${MAX_DAYS} days`);
      }
      durationDays = dto.durationDays as number;
    }
    let startsAt: Date | undefined;
    if ('startsAt' in dto) {
      if (typeof dto.startsAt !== 'string') {
        throw bad('INVALID_STARTS_AT',
          'وقت بدء الإعلان غير صالح', 'Invalid announcement start time');
      }
      startsAt = new Date(dto.startsAt);
      const nowMs = Date.now();
      if (Number.isNaN(startsAt.getTime())
        || startsAt.getTime() <= nowMs
        || startsAt.getTime()
          > nowMs + MAX_SCHEDULE_DAYS * 24 * 3600_000) {
        throw bad('INVALID_STARTS_AT',
          `بدء الإعلان مستقبلي وحتى ${MAX_SCHEDULE_DAYS} يوماً`,
          `Announcement start must be in the future, within ${MAX_SCHEDULE_DAYS} days`);
      }
    }
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0)) {
      throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
        'إصدار الإعلان غير صالح', 'Invalid announcement version',
        HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      await lockStoreFollow(tx, sellerId);
      const row = await tx.sellerAnnouncement.findFirst({
        where: { id, sellerId },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      if (!row) {
        throw bad('ANNOUNCEMENT_NOT_FOUND', 'الإعلان غير موجود',
          'Announcement not found', HttpStatus.NOT_FOUND);
      }
      const now = new Date();
      if (row.status !== 'published' || row.notifiedAt
        || row.startsAt.getTime() <= now.getTime()
        || row.endsAt.getTime() <= now.getTime()) {
        throw bad('ANNOUNCEMENT_NOT_SCHEDULED',
          'لا يُعدَّل بهذا المسار إلا إعلان مجدول لم يبدأ بعد',
          'Only a scheduled announcement that has not started '
          + 'can be edited here', HttpStatus.CONFLICT);
      }
      const nextStartsAt = startsAt ?? row.startsAt;
      const currentDurationMs =
        row.endsAt.getTime() - row.startsAt.getTime();
      const nextEndsAt = new Date(nextStartsAt.getTime()
        + (durationDays !== undefined
          ? durationDays * 24 * 3600_000 : currentDurationMs));
      const next = {
        titleAr: titleAr ?? row.titleAr,
        titleEn: titleEn !== undefined ? titleEn : row.titleEn,
        bodyAr: bodyAr ?? row.bodyAr,
        bodyEn: bodyEn !== undefined ? bodyEn : row.bodyEn,
        startsAt: nextStartsAt,
        endsAt: nextEndsAt,
      };
      const same = next.titleAr === row.titleAr
        && next.titleEn === row.titleEn
        && next.bodyAr === row.bodyAr
        && next.bodyEn === row.bodyEn
        && next.startsAt.getTime() === row.startsAt.getTime()
        && next.endsAt.getTime() === row.endsAt.getTime();
      if (same) {
        return {
          announcement: present(row, 'owner'), alreadyApplied: true,
        };
      }
      if (dto.expectedVersion !== row.version) {
        throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
          'تغيّر الإعلان؛ حدّث الصفحة ثم أعد المحاولة',
          'Announcement changed; refresh and retry',
          HttpStatus.CONFLICT);
      }
      const updated = await tx.sellerAnnouncement.update({
        where: { id: row.id },
        data: { ...next, version: { increment: 1 } },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      await tx.sellerAnnouncementAuditLog.create({
        data: {
          id: `annlog-${randomUUID()}`,
          announcementId: row.id,
          sellerId,
          action: 'seller_announcement_edited',
          actorUserId: user.userId,
          actorRole: 'seller',
        },
      });
      return {
        announcement: present(updated, 'owner'),
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 78: إلغاء إعلان مجدول قبل بدئه يحرر مكان
   * الإعلان الواحد فوراً ويسمح بجدولة بديل (ضمن حد النشر
   * القائم)، بلا إشعار متابعين وبلا حذف تاريخ. بعد البدء/
   * التفعيل لا إلغاء بهذا المسار (الإنهاء القائم للنشط).
   */
  async cancelScheduled(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.sellerIdOf(user);
    const dto = (body === undefined || body === null ? {}
      : body) as Record<string, unknown>;
    if (typeof dto !== 'object' || Array.isArray(dto)) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات الإلغاء غير صالحة',
        'Invalid cancel data');
    }
    for (const key of Object.keys(dto)) {
      if (key !== 'expectedVersion') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0)) {
      throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
        'إصدار الإعلان غير صالح', 'Invalid announcement version',
        HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      await lockStoreFollow(tx, sellerId);
      const row = await tx.sellerAnnouncement.findFirst({
        where: { id, sellerId },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      if (!row) {
        throw bad('ANNOUNCEMENT_NOT_FOUND', 'الإعلان غير موجود',
          'Announcement not found', HttpStatus.NOT_FOUND);
      }
      if (row.status === 'cancelled') {
        return {
          announcement: present(row, 'owner'), alreadyApplied: true,
        };
      }
      const now = new Date();
      if (row.status !== 'published' || row.notifiedAt
        || row.startsAt.getTime() <= now.getTime()
        || row.endsAt.getTime() <= now.getTime()) {
        throw bad('ANNOUNCEMENT_NOT_SCHEDULED',
          'لا يُلغى بهذا المسار إلا إعلان مجدول لم يبدأ بعد',
          'Only a scheduled announcement that has not started '
          + 'can be cancelled here', HttpStatus.CONFLICT);
      }
      if (dto.expectedVersion !== row.version) {
        throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
          'تغيّر الإعلان؛ حدّث الصفحة ثم أعد المحاولة',
          'Announcement changed; refresh and retry',
          HttpStatus.CONFLICT);
      }
      const updated = await tx.sellerAnnouncement.update({
        where: { id: row.id },
        data: {
          status: 'cancelled', endedAt: now,
          version: { increment: 1 },
        },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      await tx.sellerAnnouncementAuditLog.create({
        data: {
          id: `annlog-${randomUUID()}`,
          announcementId: row.id,
          sellerId,
          action: 'seller_announcement_cancelled',
          actorUserId: user.userId,
          actorRole: 'seller',
        },
      });
      return {
        announcement: present(updated, 'owner'),
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 85: تمديد/تقصير نهاية إعلان نشط. البائع وحده
   * (غيره 404)، نهاية جديدة مستقبلية ومدة كلية من البداية
   * 15 دقيقة–14 يوماً، بعدم تكرار وإصدار تفاؤلي مطلوب لأي
   * تغيير فعلي وتدقيق بالنهاية السابقة وإشعار داخلي
   * للبائع وإدارة sellers:read، وبلا إعادة إشعار للمتابعين
   * (لا إزعاج ولا أثر رجعي). لا تعديل لمجدول/منتهٍ/منهى/
   * مخفي/ملغي (409) والمنتهي لا يُبعث ولو لم يُطالب إشعار
   * انتهائه. قفل المتابعة نفسه يسلسل التعديل مع التفعيل
   * وإشعار الانتهاء والإنهاء فالنتيجة حتمية، والنهاية
   * المعدّلة وحدها تحكم إشعار الانتهاء (80).
   */
  async adjustActiveEnd(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.sellerIdOf(user);
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات التعديل غير صالحة',
        'Invalid adjustment data');
    }
    for (const key of Object.keys(dto)) {
      if (!['endsAt', 'expectedVersion'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.endsAt !== 'string' || dto.endsAt.length > 64) {
      throw bad('ANNOUNCEMENT_END_INVALID',
        'نهاية الإعلان الجديدة مطلوبة بصيغة وقت صالحة',
        'A valid new announcement end time is required');
    }
    const nextEndsAt = new Date(dto.endsAt);
    if (Number.isNaN(nextEndsAt.getTime())) {
      throw bad('ANNOUNCEMENT_END_INVALID',
        'نهاية الإعلان الجديدة غير صالحة',
        'Invalid new announcement end time');
    }
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0)) {
      throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
        'إصدار الإعلان غير صالح', 'Invalid announcement version',
        HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      await lockStoreFollow(tx, sellerId);
      const row = await tx.sellerAnnouncement.findFirst({
        where: { id, sellerId },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      if (!row) {
        throw bad('ANNOUNCEMENT_NOT_FOUND', 'الإعلان غير موجود',
          'Announcement not found', HttpStatus.NOT_FOUND);
      }
      const now = new Date();
      if (row.status !== 'published'
        || row.startsAt.getTime() > now.getTime()
        || row.endsAt.getTime() <= now.getTime()
        || row.expiryNotifiedAt) {
        throw bad('ANNOUNCEMENT_NOT_ACTIVE',
          'لا تُعدَّل بهذا المسار إلا نهاية إعلان نشط الآن؛ '
          + 'المجدول يُعدَّل قبل بدئه والمنتهي لا يُبعث',
          'Only the end of a currently active announcement can '
          + 'be adjusted here; edit scheduled ones before they '
          + 'start, and an expired one cannot be revived',
          HttpStatus.CONFLICT);
      }
      if (nextEndsAt.getTime() === row.endsAt.getTime()) {
        return {
          announcement: present(row, 'owner'), alreadyApplied: true,
          notifiedCount: 0,
        };
      }
      if (dto.expectedVersion !== row.version) {
        throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
          'تغيّر الإعلان؛ حدّث الصفحة ثم أعد المحاولة',
          'Announcement changed; refresh and retry',
          HttpStatus.CONFLICT);
      }
      if (nextEndsAt.getTime() <= now.getTime()) {
        throw bad('ANNOUNCEMENT_END_IN_PAST',
          'نهاية الإعلان المعدّلة يجب أن تكون مستقبلية؛ '
          + 'لإنهائه الآن استخدم الإنهاء المبكر',
          'Adjusted announcement end must be in the future; '
          + 'use early end to stop it now');
      }
      const durationMs = nextEndsAt.getTime() - row.startsAt.getTime();
      if (durationMs < 15 * 60_000
        || durationMs > MAX_DAYS * 24 * 3600_000) {
        throw bad('ANNOUNCEMENT_DURATION_INVALID',
          `مدة الإعلان الكلية بين 15 دقيقة و${MAX_DAYS} يوماً من بدايته`,
          `Total announcement duration must be between 15 minutes `
          + `and ${MAX_DAYS} days from its start`);
      }
      const updated = await tx.sellerAnnouncement.update({
        where: { id: row.id },
        data: { endsAt: nextEndsAt, version: { increment: 1 } },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      await tx.sellerAnnouncementAuditLog.create({
        data: {
          id: `annlog-${randomUUID()}`,
          announcementId: row.id,
          sellerId,
          action: 'seller_announcement_active_end_adjusted',
          actorUserId: user.userId,
          actorRole: 'seller',
          previousEndsAt: row.endsAt,
        },
      });
      const notifiedCount = await this.enqueueActiveEndAdjusted(tx, {
        announcementId: row.id,
        version: updated.version,
        sellerId,
        sellerNameAr: row.seller.nameAr,
        sellerNameEn: row.seller.nameEn,
        endsAt: nextEndsAt,
        now,
      });
      return {
        announcement: present(updated, 'owner'),
        alreadyApplied: false,
        notifiedCount,
        noteAr: 'عُدّلت نهاية الإعلان النشط بلا إعادة إشعار '
          + 'للمتابعين؛ إشعار الانتهاء يحكم بالنهاية المعدّلة.',
        noteEn: 'Active announcement end adjusted without '
          + 're-notifying followers; the expiry notice follows '
          + 'the adjusted end.',
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /** إشعار داخلي بتعديل نهاية إعلان نشط: بائع وإدارة sellers:read. */
  private async enqueueActiveEndAdjusted(
    tx: Prisma.TransactionClient,
    input: {
      announcementId: string; version: number; sellerId: string;
      sellerNameAr: string; sellerNameEn: string | null;
      endsAt: Date; now: Date;
    },
  ): Promise<number> {
    const [sellerUsers, admins] = await Promise.all([
      tx.user.findMany({
        where: { role: 'seller', sellerId: input.sellerId },
        select: { id: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      tx.user.findMany({
        where: {
          role: 'admin', adminStatus: 'active',
          accountStatus: 'active',
        },
        select: { id: true, adminRole: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 500,
      }),
    ]);
    const recipients: { userId: string; role: string }[] = [
      ...sellerUsers.map((u) => ({ userId: u.id, role: 'seller' })),
      ...admins
        .filter((a) => hasPermission(
          (a.adminRole ?? undefined) as StaffRole | undefined,
          'sellers:read'))
        .map((a) => ({ userId: a.id, role: 'admin' })),
    ];
    if (recipients.length === 0) return 0;
    const type = 'seller_announcement_active_end_adjusted';
    const endsAr = input.endsAt.toLocaleString('ar-YE', {
      timeZone: 'Asia/Aden',
    });
    const endsEn = input.endsAt.toLocaleString('en-GB', {
      timeZone: 'Asia/Aden',
    });
    const result = await tx.outboxEvent.createMany({
      data: recipients.map(({ userId, role }) => {
        const dedupeKey =
          `outbox:${type}:${input.announcementId}`
          + `:v${input.version}:${userId}`;
        return {
          id: randomUUID(),
          aggregateType: 'seller_announcement',
          aggregateId: input.announcementId,
          eventType: type,
          recipientUserId: userId,
          recipientRole: role,
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId,
            role,
            type,
            titleAr: role === 'admin'
              ? `عُدّلت نهاية إعلان متجر «${input.sellerNameAr}» `
                + `النشط: ينتهي في ${endsAr} (عدن)`
              : `عُدّلت نهاية إعلان متجرك النشط: ينتهي في ${endsAr} (عدن)`,
            titleEn: role === 'admin'
              ? 'An active store announcement end was adjusted: '
                + `ends at ${endsEn} (Aden)`
              : 'Your active store announcement end was adjusted: '
                + `ends at ${endsEn} (Aden)`,
            channel: 'in_app',
            fcmStatus: 'not_configured',
            linkPath: role === 'admin'
              ? '/seller-announcements' : '/announcements',
            entityType: 'seller_announcement',
            entityId: input.announcementId,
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
    return result.count;
  }

  /** عرض عام: إعلان نشط لمتجر نشط وحده، بلا عدّادات/هويات. */
  async publicForSeller(sellerIdOrSlug: string) {
    if (!sellerIdOrSlug || sellerIdOrSlug.length > 128) {
      throw bad('SELLER_NOT_FOUND', 'المتجر غير موجود',
        'Store not found', HttpStatus.NOT_FOUND);
    }
    const seller = await this.prisma.seller.findFirst({
      where: { OR: [{ id: sellerIdOrSlug }, { slug: sellerIdOrSlug }] },
      select: { id: true, status: true },
    });
    if (!seller || seller.status !== 'active') {
      throw bad('SELLER_NOT_FOUND', 'المتجر غير موجود',
        'Store not found', HttpStatus.NOT_FOUND);
    }
    const row = await this.prisma.sellerAnnouncement.findFirst({
      where: {
        sellerId: seller.id, status: 'published',
        startsAt: { lte: new Date() },
        endsAt: { gt: new Date() },
      },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
      include: {
        seller: {
          select: {
            id: true, slug: true, nameAr: true, nameEn: true,
            status: true, isDemo: true,
          },
        },
      },
    });
    return { announcement: row ? present(row, 'public') : null };
  }

  /**
   * الدفعة 74: تفعيل الإعلانات المجدولة المستحقة (عمل جدولة
   * seller_announcements_due). لكل إعلان معاملة بقفل متابعة
   * المتجر ومطالبة notified_at ذرية: إشعار واحد لكل متابع
   * حالي لحظة البدء، بلا تكرار تزامن/إعادة، ومتجر موقوف
   * يُتخطى بلا مطالبة فيُشعَر إن عاد نشطاً قبل الانتهاء،
   * ومن انتهى قبل التفعيل لا إشعار له أبداً.
   */
  async activateDue(now = new Date()) {
    const due = await this.prisma.sellerAnnouncement.findMany({
      where: {
        status: 'published', notifiedAt: null,
        startsAt: { lte: now }, endsAt: { gt: now },
      },
      orderBy: [{ startsAt: 'asc' }, { seq: 'asc' }],
      take: 100,
      select: { id: true, sellerId: true },
    });
    let activated = 0;
    let notified = 0;
    let skipped = 0;
    for (const candidate of due) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        await lockStoreFollow(tx, candidate.sellerId);
        const row = await tx.sellerAnnouncement.findUnique({
          where: { id: candidate.id },
          include: {
            seller: {
              select: {
                id: true, slug: true, nameAr: true, nameEn: true,
                status: true, isDemo: true,
              },
            },
          },
        });
        if (!row || row.status !== 'published' || row.notifiedAt
          || row.startsAt.getTime() > now.getTime()
          || row.endsAt.getTime() <= now.getTime()) {
          return { kind: 'skipped' as const, count: 0 };
        }
        if (row.seller.status !== 'active') {
          return { kind: 'skipped' as const, count: 0 };
        }
        const claim = await tx.sellerAnnouncement.updateMany({
          where: { id: row.id, notifiedAt: null, status: 'published' },
          data: { notifiedAt: now },
        });
        if (claim.count === 0) return { kind: 'skipped' as const, count: 0 };
        // الدفعة 83: العدد يشمل المكتوم والإشعار لغيره وحده.
        const followers = await tx.customerStoreFollow.findMany({
          where: { sellerId: row.sellerId },
          select: { customerId: true, notificationsMuted: true },
          orderBy: { seq: 'asc' },
        });
        const notifiedFollowers = followers.filter(
          (f) => !f.notificationsMuted);
        if (notifiedFollowers.length > 0) {
          const linkPath = row.seller.slug
            ? `/stores/${row.seller.slug}` : `/stores/${row.seller.id}`;
          await tx.outboxEvent.createMany({
            data: notifiedFollowers.map(({ customerId }) => {
              const dedupeKey =
                `outbox:${ANNOUNCEMENT_TYPE}:${row.id}:${customerId}`;
              return {
                id: randomUUID(),
                aggregateType: 'seller_announcement',
                aggregateId: row.id,
                eventType: ANNOUNCEMENT_TYPE,
                recipientUserId: customerId,
                recipientRole: 'customer',
                dedupeKey,
                payload: {
                  id: randomUUID(),
                  userId: customerId,
                  role: 'customer',
                  type: ANNOUNCEMENT_TYPE,
                  titleAr:
                    `إعلان من «${row.seller.nameAr}»: ${row.titleAr}`,
                  titleEn: row.titleEn
                    ? `Announcement from ${row.seller.nameEn || row.seller.nameAr}: ${row.titleEn}`
                    : `Announcement from ${row.seller.nameEn || row.seller.nameAr}`,
                  bodyAr: row.bodyAr,
                  bodyEn: row.bodyEn ?? row.bodyAr,
                  linkPath,
                  entityType: 'seller_announcement',
                  entityId: row.id,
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
        await tx.sellerAnnouncement.update({
          where: { id: row.id },
          data: {
            followerCount: followers.length,
            notifiedCount: notifiedFollowers.length,
            version: { increment: 1 },
          },
        });
        await tx.sellerAnnouncementAuditLog.create({
          data: {
            id: `annlog-${randomUUID()}`,
            announcementId: row.id,
            sellerId: row.sellerId,
            action: 'seller_announcement_activated',
            actorUserId: SYSTEM_SCHEDULER_USER_ID,
            actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
          },
        });
        return { kind: 'activated' as const, count: notifiedFollowers.length };
      }, { maxWait: 30_000, timeout: 30_000 });
      if (outcome.kind === 'activated') {
        activated += 1;
        notified += outcome.count;
      } else {
        skipped += 1;
      }
    }
    return { scanned: due.length, activated, notified, skipped };
  }

  /**
   * الدفعة 80: إشعار انتهاء إعلان نشط للبائع مرة واحدة
   * (يمتد عمل جدولة seller_announcements_due القائم).
   * إعلان منشور فُعّل فعلاً (notified_at) وانتهت مدته
   * طبيعياً: مطالبة expiry_notified_at ذرية تحت قفل
   * المتابعة نفسه، إشعار Outbox داخلي واحد لحسابات
   * البائع وتدقيق نظام. ملغي/مخفي/منهى (حالة غير
   * published) ومن انتهى قبل التفعيل (notified_at
   * فارغ) لا إشعار له أبداً، ولا تكرار إعادة/تزامن،
   * وفشل منتصف المعاملة rollback كامل.
   */
  async notifyExpired(now = new Date()) {
    const due = await this.prisma.sellerAnnouncement.findMany({
      where: {
        status: 'published',
        notifiedAt: { not: null },
        expiryNotifiedAt: null,
        endsAt: { lte: now },
      },
      orderBy: [{ endsAt: 'asc' }, { seq: 'asc' }],
      take: 100,
      select: { id: true, sellerId: true },
    });
    let expired = 0;
    let notified = 0;
    let skipped = 0;
    for (const candidate of due) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        await lockStoreFollow(tx, candidate.sellerId);
        const row = await tx.sellerAnnouncement.findUnique({
          where: { id: candidate.id },
        });
        if (!row || row.status !== 'published' || !row.notifiedAt
          || row.expiryNotifiedAt
          || row.endsAt.getTime() > now.getTime()) {
          return { kind: 'skipped' as const, count: 0 };
        }
        const claim = await tx.sellerAnnouncement.updateMany({
          where: {
            id: row.id, status: 'published',
            notifiedAt: { not: null }, expiryNotifiedAt: null,
          },
          data: { expiryNotifiedAt: now },
        });
        if (claim.count === 0) {
          return { kind: 'skipped' as const, count: 0 };
        }
        const recipients = await tx.user.findMany({
          where: { role: 'seller', sellerId: row.sellerId },
          select: { id: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        let count = 0;
        if (recipients.length > 0) {
          const type = 'seller_announcement_expired';
          const result = await tx.outboxEvent.createMany({
            data: recipients.map(({ id: userId }) => {
              const dedupeKey = `outbox:${type}:${row.id}:${userId}`;
              return {
                id: randomUUID(),
                aggregateType: 'seller_announcement',
                aggregateId: row.id,
                eventType: type,
                recipientUserId: userId,
                recipientRole: 'seller',
                dedupeKey,
                payload: {
                  id: randomUUID(),
                  userId,
                  role: 'seller',
                  type,
                  titleAr:
                    `انتهى إعلان متجرك «${row.titleAr}»؛ يمكنك نشر إعلان جديد`,
                  titleEn:
                    'Your store announcement ended; you can publish a new one',
                  bodyAr:
                    'انتهت مدة إعلان متجرك طبيعياً ولم يعد ظاهراً '
                    + 'للمتابعين؛ انشر إعلاناً جديداً إن أردت ضمن '
                    + 'حد النشر القائم. لا SMS/FCM.',
                  bodyEn:
                    'Your store announcement expired naturally and '
                    + 'is no longer visible to followers; publish a '
                    + 'new one within the existing limit if you '
                    + 'wish. No SMS/FCM.',
                  linkPath: '/announcements',
                  entityType: 'seller_announcement',
                  entityId: row.id,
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
          count = result.count;
        }
        await tx.sellerAnnouncementAuditLog.create({
          data: {
            id: `annlog-${randomUUID()}`,
            announcementId: row.id,
            sellerId: row.sellerId,
            action: 'seller_announcement_expired',
            actorUserId: SYSTEM_SCHEDULER_USER_ID,
            actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
          },
        });
        return { kind: 'expired' as const, count };
      }, { maxWait: 30_000, timeout: 30_000 });
      if (outcome.kind === 'expired') {
        expired += 1;
        notified += outcome.count;
      } else {
        skipped += 1;
      }
    }
    return { scanned: due.length, expired, notified, skipped };
  }

  /**
   * الدفعة 77: فلترة الحالة المشتقة والعدّ والترقيم في
   * PostgreSQL بلا سقف أحدث 500، داخل معاملة قراءة
   * متكررة فالعدّادات والصفحة متسقة، وترتيب حتمي.
   */
  async adminList(query: Record<string, string | undefined>) {
    for (const key of Object.keys(query)) {
      if (!['status', 'page', 'pageSize'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const filter = query.status;
    const statuses = [
      'active', 'scheduled', 'expired', 'ended', 'hidden', 'cancelled',
    ] as const;
    if (filter !== undefined
      && !statuses.includes(filter as typeof statuses[number])) {
      throw bad('INVALID_ANNOUNCEMENT_STATUS',
        'فلتر حالة الإعلان غير صالح', 'Invalid announcement filter');
    }
    const { page, pageSize, skip } = parsePagination(query);
    const now = new Date();
    const whereOf = (
      status: typeof statuses[number],
    ): Prisma.SellerAnnouncementWhereInput => {
      switch (status) {
        case 'active':
          return {
            status: 'published',
            startsAt: { lte: now }, endsAt: { gt: now },
          };
        case 'scheduled':
          return {
            status: 'published',
            startsAt: { gt: now }, endsAt: { gt: now },
          };
        case 'expired':
          return { status: 'published', endsAt: { lte: now } };
        case 'ended': return { status: 'ended' };
        case 'hidden': return { status: 'hidden' };
        case 'cancelled': return { status: 'cancelled' };
      }
    };
    const filteredWhere = filter
      ? whereOf(filter as typeof statuses[number]) : {};
    const result = await this.prisma.$transaction(async (tx) => {
      const counts = await Promise.all(
        statuses.map((st) => tx.sellerAnnouncement.count({
          where: whereOf(st),
        })));
      const [total, rows] = await Promise.all([
        tx.sellerAnnouncement.count({ where: filteredWhere }),
        tx.sellerAnnouncement.findMany({
          where: filteredWhere,
          orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
          skip,
          take: pageSize,
          include: {
            seller: {
              select: {
                id: true, slug: true, nameAr: true, nameEn: true,
                status: true, isDemo: true,
              },
            },
          },
        }),
      ]);
      return { counts, total, rows };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return {
      items: result.rows.map((r) => present(r, 'admin')),
      total: result.total,
      page,
      pageSize,
      totalPages: totalPages(result.total, pageSize),
      maxPageSize: MAX_PAGE_SIZE,
      counts: {
        active: result.counts[0],
        scheduled: result.counts[1],
        expired: result.counts[2],
        ended: result.counts[3],
        hidden: result.counts[4],
        cancelled: result.counts[5],
      },
      noteAr: 'ترقيم خادمي كامل بلا سقف 500.',
      noteEn: 'Full server-side pagination with no 500 cap.',
    };
  }

  async adminHide(user: AuthPrincipal, id: string, body: unknown) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_ANNOUNCEMENT', 'بيانات الإخفاء غير صالحة',
        'Invalid hide data');
    }
    for (const key of Object.keys(dto)) {
      if (!['reason', 'expectedVersion'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const reason = cleanText(dto.reason, 3, 300, true) as string;
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sellerAnnouncement.findUnique({
        where: { id },
        select: { sellerId: true },
      });
      if (!existing) {
        throw bad('ANNOUNCEMENT_NOT_FOUND', 'الإعلان غير موجود',
          'Announcement not found', HttpStatus.NOT_FOUND);
      }
      await lockStoreFollow(tx, existing.sellerId);
      const row = await tx.sellerAnnouncement.findUnique({
        where: { id },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      if (!row) {
        throw bad('ANNOUNCEMENT_NOT_FOUND', 'الإعلان غير موجود',
          'Announcement not found', HttpStatus.NOT_FOUND);
      }
      if (dto.expectedVersion !== undefined
        && (!Number.isInteger(dto.expectedVersion)
          || dto.expectedVersion !== row.version)) {
        throw bad('ANNOUNCEMENT_VERSION_CONFLICT',
          'تغيّر الإعلان؛ حدّث الصفحة ثم أعد المحاولة',
          'Announcement changed; refresh and retry',
          HttpStatus.CONFLICT);
      }
      if (row.status === 'hidden') {
        return {
          announcement: present(row, 'admin'),
          alreadyApplied: true,
        };
      }
      const updated = await tx.sellerAnnouncement.update({
        where: { id: row.id },
        data: {
          status: 'hidden', hiddenReason: reason,
          endedAt: new Date(), version: { increment: 1 },
        },
        include: {
          seller: {
            select: {
              id: true, slug: true, nameAr: true, nameEn: true,
              status: true, isDemo: true,
            },
          },
        },
      });
      await tx.sellerAnnouncementAuditLog.create({
        data: {
          id: `annlog-${randomUUID()}`,
          announcementId: row.id,
          sellerId: row.sellerId,
          action: 'seller_announcement_hidden',
          actorUserId: user.userId,
          actorRole: 'admin',
          reason,
        },
      });
      // إشعار داخلي واحد لبائع المتجر بالإخفاء وسببه.
      const sellerUser = await tx.user.findFirst({
        where: { sellerId: row.sellerId, role: 'seller' },
        select: { id: true },
      });
      const dedupeKey = `outbox:seller_announcement_hidden:${row.id}`;
      if (sellerUser) await tx.outboxEvent.createMany({
        data: [{
          id: randomUUID(),
          aggregateType: 'seller_announcement',
          aggregateId: row.id,
          eventType: 'seller_announcement_hidden',
          recipientUserId: sellerUser.id,
          recipientRole: 'seller',
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId: sellerUser.id,
            role: 'seller',
            type: 'seller_announcement_hidden',
            titleAr: 'أُخفي إعلان متجر',
            titleEn: 'A store announcement was hidden',
            bodyAr: reason,
            bodyEn: reason,
            linkPath: '/announcements',
            entityType: 'seller_announcement',
            entityId: row.id,
            channel: 'in_app',
            fcmStatus: 'not_configured',
            dedupeKey,
            createdAt: new Date().toISOString(),
          },
          status: 'pending',
          attempts: 0,
          availableAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        }],
        skipDuplicates: true,
      });
      return {
        announcement: present(updated, 'admin'),
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }
}
