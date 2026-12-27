import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import {
  MAX_PAGE_SIZE, parsePagination, totalPages,
} from '../common/pagination';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  DELIVERY_REPOSITORY, DeliveryRepository,
} from '../delivery/delivery.repository';
import {
  enqueueAvailabilityChanged, enqueueAvailabilityExpired,
} from './availability-notifications';
import {
  SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';

/**
 * الدفعة 70: إتاحة سائق يعلنها بنفسه. غياب الإعلان =
 * «غير معلنة» ولا يمنع تعييناً (توافق مع القائم)؛ «غير
 * متاح» السارية (بلا نهاية أو نهايتها مستقبلية) تمنع
 * تعييناً جديداً داخل معاملة إنشاء الشحنة نفسها بقفل صف
 * مستخدم السائق الذي يقفله التعيين، ولا تمس مهام قائمة.
 * محافظة مفضلة اختيارية معلومة للإدارة لا قيد تعيين.
 * لا أجر ولا عقد ولا موقع ولا تتبع.
 */
export type DriverAvailabilityStatus = 'available' | 'unavailable';

function bad(code: string, ar: string, en: string,
  status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}

interface AvailabilityRow {
  driverUserId: string;
  status: string;
  unavailableUntil: Date | null;
  preferredGovernorateCode: string | null;
  version: number;
  updatedAt: Date;
}

export function effectiveAvailability(
  row: AvailabilityRow | null | undefined,
  now = new Date(),
) {
  if (!row) {
    return {
      declared: false,
      status: 'unknown' as const,
      unavailableUntil: null as string | null,
      preferredGovernorateCode: null as string | null,
      version: 0,
      updatedAt: null as string | null,
    };
  }
  const expired = row.status === 'unavailable'
    && row.unavailableUntil !== null
    && row.unavailableUntil.getTime() <= now.getTime();
  return {
    declared: true,
    status: (expired ? 'available' : row.status) as
      'available' | 'unavailable',
    unavailableUntil: expired
      ? null : row.unavailableUntil?.toISOString() ?? null,
    preferredGovernorateCode: row.preferredGovernorateCode,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class DriverAvailabilityService {
  private readonly logger = new Logger(DriverAvailabilityService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly deliveryRepository: DeliveryRepository,
  ) {}

  async mine(user: AuthPrincipal) {
    const row = await this.prisma.driverAvailability.findUnique({
      where: { driverUserId: user.userId },
    });
    return {
      availability: effectiveAvailability(row),
      noteAr:
        'إتاحتك المعلنة تمنع تعيين مهام جديدة أثناء «غير متاح» '
        + 'ولا تمس مهامك القائمة؛ المحافظة المفضلة معلومة للإدارة فقط.',
      noteEn:
        'Declared unavailability blocks new assignments only and '
        + 'never touches current tasks; preferred governorate is '
        + 'information for admin only.',
    };
  }

  async setMine(user: AuthPrincipal, body: unknown) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : null) as Record<string, unknown> | null;
    if (!dto) {
      throw bad('INVALID_AVAILABILITY', 'بيانات الإتاحة غير صالحة',
        'Invalid availability data');
    }
    for (const key of Object.keys(dto)) {
      if (!['status', 'unavailableUntil', 'preferredGovernorateCode',
        'expectedVersion'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (dto.status !== 'available' && dto.status !== 'unavailable') {
      throw bad('INVALID_AVAILABILITY_STATUS',
        'حالة الإتاحة متاح أو غير متاح فقط',
        'Availability status must be available or unavailable');
    }
    const status = dto.status as DriverAvailabilityStatus;
    let unavailableUntil: Date | null = null;
    if (dto.unavailableUntil !== undefined
      && dto.unavailableUntil !== null) {
      if (status !== 'unavailable'
        || typeof dto.unavailableUntil !== 'string') {
        throw bad('INVALID_UNAVAILABLE_UNTIL',
          'نهاية عدم الإتاحة تنطبق على غير متاح فقط',
          'Unavailable-until applies only when unavailable');
      }
      unavailableUntil = new Date(dto.unavailableUntil);
      const now = Date.now();
      if (Number.isNaN(unavailableUntil.getTime())
        || unavailableUntil.getTime() <= now
        || unavailableUntil.getTime() > now + 30 * 24 * 3600_000) {
        throw bad('INVALID_UNAVAILABLE_UNTIL',
          'نهاية عدم الإتاحة مستقبلية وحتى 30 يوماً',
          'Unavailable-until must be in the future, within 30 days');
      }
    }
    let preferredGovernorateCode: string | null = null;
    if (dto.preferredGovernorateCode !== undefined
      && dto.preferredGovernorateCode !== null) {
      if (typeof dto.preferredGovernorateCode !== 'string'
        || !/^[a-z0-9-]{2,40}$/.test(dto.preferredGovernorateCode)) {
        throw bad('INVALID_GOVERNORATE',
          'المحافظة المفضلة غير صالحة', 'Invalid preferred governorate');
      }
      preferredGovernorateCode = dto.preferredGovernorateCode;
    }
    let expectedVersion: number | undefined;
    if (dto.expectedVersion !== undefined) {
      if (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0) {
        throw bad('INVALID_VERSION', 'الإصدار المتوقع غير صالح',
          'Invalid expected version');
      }
      expectedVersion = dto.expectedVersion as number;
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // قفل صف مستخدم السائق نفسه الذي يقفله تعيين الشحنة:
      // تغيير الإتاحة والتعيين يتسلسلان فلا سباق بينهما.
      const drivers = await tx.$queryRaw<
        { id: string; role: string; name_ar: string | null }[]>`
        SELECT "id", "role", "name_ar" FROM "users"
        WHERE "id" = ${user.userId} FOR UPDATE`;
      if (drivers.length === 0 || drivers[0].role !== 'driver') {
        throw bad('DRIVER_NOT_FOUND', 'السائق غير موجود',
          'Driver not found', HttpStatus.NOT_FOUND);
      }
      if (preferredGovernorateCode) {
        const gov = await tx.governorate.findUnique({
          where: { code: preferredGovernorateCode },
          select: { code: true },
        });
        if (!gov) {
          throw bad('INVALID_GOVERNORATE',
            'المحافظة المفضلة غير موجودة',
            'Preferred governorate does not exist');
        }
      }
      const existing = await tx.driverAvailability.findUnique({
        where: { driverUserId: user.userId },
      });
      if (expectedVersion !== undefined
        && (existing?.version ?? 0) !== expectedVersion) {
        throw bad('AVAILABILITY_VERSION_CONFLICT',
          'تغيّرت إتاحتك؛ حدّث الصفحة ثم أعد المحاولة',
          'Availability changed; refresh and retry',
          HttpStatus.CONFLICT);
      }
      const same = existing
        && existing.status === status
        && (existing.unavailableUntil?.getTime() ?? null)
          === (unavailableUntil?.getTime() ?? null)
        && existing.preferredGovernorateCode
          === preferredGovernorateCode;
      if (same) {
        return {
          availability: effectiveAvailability(existing),
          alreadyApplied: true,
          notifiedAdminCount: 0,
        };
      }
      const row = await tx.driverAvailability.upsert({
        where: { driverUserId: user.userId },
        create: {
          driverUserId: user.userId, status, unavailableUntil,
          preferredGovernorateCode,
        },
        update: {
          status, unavailableUntil, preferredGovernorateCode,
          version: { increment: 1 },
        },
      });
      const auditId = `davail-${randomUUID()}`;
      await tx.driverAvailabilityAuditLog.create({
        data: {
          id: auditId,
          driverUserId: user.userId,
          action: 'driver_availability_set',
          status,
        },
      });
      // الدفعة 73: إشعار داخلي واحد لكل إدارة delivery:read
      // داخل معاملة التغيير نفسها؛ إعادة الإرسال المطابقة
      // أعلاه لا تصل هنا فلا إشعار ثانٍ.
      const notifiedAdminCount = await enqueueAvailabilityChanged(tx, {
        driverUserId: user.userId,
        driverNameAr: drivers[0].name_ar,
        status,
        unavailableUntil,
        auditId,
        now: new Date(),
      });
      return {
        availability: effectiveAvailability(row),
        alreadyApplied: false,
        notifiedAdminCount,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
    if (!result.alreadyApplied
      && process.env.OUTBOX_INLINE_PROCESSING !== 'false') {
      await this.deliveryRepository.processOutbox({
        limit: 50,
        workerId: `driver-availability-outbox-${randomUUID()}`,
        nowMs: Date.now(),
      }).catch((error: unknown) => {
        this.logger.warn(
          `availability outbox deferred: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    }
    return result;
  }


  /**
   * الدفعة 76: إشعار انتهاء عدم إتاحة (عمل جدولة
   * driver_availability_expiry_check كل 5 دقائق). مرشحون
   * منقضون لم تُطالب نهايتهم الحالية بعد، ولكل واحد معاملة
   * تقفل صف مستخدم السائق (نفس قفل تغيير الإتاحة والتعيين)
   * وتعيد التحقق ثم تطالب ذرياً بمفتاح إصدار|نهاية وتشعر
   * السائق وإدارة delivery:read وتدقق بفاعل نظام. غيّر
   * السائق حالته قبل الفحص أو نهاية مستقبلية أو بلا نهاية:
   * لا إشعار. تمديد جديد بإصدار جديد يستحق إشعاراً جديداً.
   */
  async notifyExpired(now = new Date()) {
    const candidates = await this.prisma.$queryRaw<
      { driver_user_id: string }[]>`
      SELECT "driver_user_id" FROM "driver_availability"
      WHERE "status" = 'unavailable'
        AND "unavailable_until" IS NOT NULL
        AND "unavailable_until" <= ${now}
        AND ("expiry_notified_key" IS NULL
          OR "expiry_notified_key" <>
            'v' || "version" || '|' ||
            floor(extract(epoch FROM "unavailable_until") * 1000)::bigint)
      ORDER BY "unavailable_until" ASC, "driver_user_id" ASC
      LIMIT 100`;
    let notified = 0;
    let skipped = 0;
    for (const candidate of candidates) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const drivers = await tx.$queryRaw<
          { id: string; role: string; name_ar: string | null }[]>`
          SELECT "id", "role", "name_ar" FROM "users"
          WHERE "id" = ${candidate.driver_user_id} FOR UPDATE`;
        if (drivers.length === 0 || drivers[0].role !== 'driver') {
          return false;
        }
        const row = await tx.driverAvailability.findUnique({
          where: { driverUserId: candidate.driver_user_id },
        });
        if (!row || row.status !== 'unavailable'
          || !row.unavailableUntil
          || row.unavailableUntil.getTime() > now.getTime()) {
          return false;
        }
        const claimKey =
          `v${row.version}|${row.unavailableUntil.getTime()}`;
        if (row.expiryNotifiedKey === claimKey) return false;
        const claim = await tx.driverAvailability.updateMany({
          where: {
            driverUserId: row.driverUserId,
            status: 'unavailable',
            version: row.version,
            // بلا مساواة لحظة النهاية: قفل صف السائق وإعادة
            // التحقق أعلاه يحسمان، ودقة ميكروثانية القاعدة
            // لا تكسر المطالبة.
            OR: [
              { expiryNotifiedKey: null },
              { expiryNotifiedKey: { not: claimKey } },
            ],
          },
          data: { expiryNotifiedKey: claimKey, expiryNotifiedAt: now },
        });
        if (claim.count === 0) return false;
        await enqueueAvailabilityExpired(tx, {
          driverUserId: row.driverUserId,
          driverNameAr: drivers[0].name_ar,
          unavailableUntil: row.unavailableUntil,
          claimKey,
          now,
        });
        await tx.driverAvailabilityAuditLog.create({
          data: {
            id: `davail-${randomUUID()}`,
            driverUserId: row.driverUserId,
            action: 'driver_availability_expired',
            status: 'available',
            contextType: 'availability_expiry',
            contextId: claimKey,
            actorUserId: SYSTEM_SCHEDULER_USER_ID,
            actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
          },
        });
        return true;
      }, { maxWait: 30_000, timeout: 30_000 });
      if (outcome) notified += 1;
      else skipped += 1;
    }
    return { scanned: candidates.length, notified, skipped };
  }

  /**
   * قائمة إدارة: كل سائق وحالته الفعلية ومهامه النشطة،
   * بلا هاتف. الدفعة 77: فلترة الحالة المشتقة والعدّ
   * والترقيم في PostgreSQL بلا سقف أول 500، ومهام الصفحة
   * وحدها تُعدّ، داخل معاملة قراءة متكررة متسقة.
   */
  async adminList(query: Record<string, string | undefined>) {
    for (const key of Object.keys(query)) {
      if (!['status', 'page', 'pageSize'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const filter = query.status;
    if (filter !== undefined
      && !['available', 'unavailable', 'unknown'].includes(filter)) {
      throw bad('INVALID_AVAILABILITY_STATUS',
        'فلتر حالة الإتاحة غير صالح', 'Invalid availability filter');
    }
    const { page, pageSize, skip } = parsePagination(query);
    const now = new Date();
    const whereOf = (
      status: 'available' | 'unavailable' | 'unknown',
    ): Prisma.UserWhereInput => {
      switch (status) {
        case 'unknown':
          return { role: 'driver', driverAvailability: { is: null } };
        case 'unavailable':
          return {
            role: 'driver',
            driverAvailability: {
              is: {
                status: 'unavailable',
                OR: [
                  { unavailableUntil: null },
                  { unavailableUntil: { gt: now } },
                ],
              },
            },
          };
        case 'available':
          return {
            role: 'driver',
            driverAvailability: {
              is: {
                OR: [
                  { status: 'available' },
                  {
                    status: 'unavailable',
                    unavailableUntil: { not: null, lte: now },
                  },
                ],
              },
            },
          };
      }
    };
    const filteredWhere = filter
      ? whereOf(filter as 'available' | 'unavailable' | 'unknown')
      : { role: 'driver' };
    const result = await this.prisma.$transaction(async (tx) => {
      const [available, unavailable, unknown, total, drivers] =
        await Promise.all([
          tx.user.count({ where: whereOf('available') }),
          tx.user.count({ where: whereOf('unavailable') }),
          tx.user.count({ where: whereOf('unknown') }),
          tx.user.count({ where: filteredWhere }),
          tx.user.findMany({
            where: filteredWhere,
            select: {
              id: true, nameAr: true, isDemo: true,
              driverAvailability: true,
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            skip,
            take: pageSize,
          }),
        ]);
      const active = drivers.length === 0 ? [] : await tx.shipment.groupBy({
        by: ['driverUserId'],
        where: {
          driverUserId: { in: drivers.map((d) => d.id) },
          assignmentStatus: { not: 'rejected' },
          status: { notIn: ['delivered', 'returned', 'cancelled'] },
        },
        _count: { _all: true },
      });
      return { available, unavailable, unknown, total, drivers, active };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const activeBy = new Map(
      result.active.map((a) => [a.driverUserId, a._count._all]));
    return {
      items: result.drivers.map((d) => ({
        driverUserId: d.id,
        nameAr: d.nameAr ?? null,
        isDemo: d.isDemo,
        activeTasks: activeBy.get(d.id) ?? 0,
        availability: effectiveAvailability(d.driverAvailability, now),
      })),
      total: result.total,
      page,
      pageSize,
      totalPages: totalPages(result.total, pageSize),
      maxPageSize: MAX_PAGE_SIZE,
      counts: {
        available: result.available,
        unavailable: result.unavailable,
        unknown: result.unknown,
      },
      noteAr:
        'ترقيم خادمي كامل بلا سقف 500 وبلا هواتف؛ «غير '
        + 'معلنة» لا تمنع التعيين و«غير متاح» السارية تمنع '
        + 'تعييناً جديداً.',
      noteEn:
        'Full server-side pagination with no 500 cap and no '
        + 'phone numbers; undeclared does not block assignment, '
        + 'active unavailability blocks new assignments.',
    };
  }
}
