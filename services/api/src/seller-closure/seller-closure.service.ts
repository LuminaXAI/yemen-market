import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE,
  SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { hasPermission, StaffRole } from '../auth/permissions';
import { bilingualError } from '../common/errors';
import {
  MAX_PAGE_SIZE, parsePagination, totalPages,
} from '../common/pagination';
import { PrismaService } from '../database/prisma.service';
import { cleanQuestionText } from '../product-questions/question-text';
import {
  CLOSURE_MAX_ADVANCE_DAYS,
  CLOSURE_MAX_DAYS,
  CLOSURE_MESSAGE_MAX,
  CLOSURE_MIN_MINUTES,
  CLOSURE_TIMEZONE,
  ClosureRowLike,
  deriveClosureState,
  effectiveEndsAt,
  formatClosureMoment,
  pickPublicClosure,
} from './closure-shared';

/**
 * الدفعة 55 — إغلاق متجر مؤقت/وضع إجازة للبائع النشط: ضبط فوري
 * أو مجدول وإلغاء مجدول وإنهاء مبكر لنشط، بعزل صارم (متجر
 * الجلسة وحده؛ إغلاق بائع آخر 404) وتدقيق إلحاقي يدخل الموحد
 * وإشعار داخلي عبر Outbox (قناة in_app، لا SMS/FCM مدّعى).
 * لا أدوار موظفي بائع فرعية قائمة في المشروع، فالفاعل هو حساب
 * البائع المرتبط بمتجره؛ الإدارة تقرأ الحالة بصلاحية
 * sellers:read فقط ولا تلغي إغلاق بائع في هذه الدفعة.
 *
 * التزامن: كل كتابة تقفل صف البائع FOR UPDATE أولاً (نفس قفل
 * فرض الإتمام) فتتسلسل مع إتمام الطلبات وضبطين متزامنين،
 * وعدم التداخل وعدم التكرار يُفحصان تحت القفل. الحالة مشتقة
 * بتوقيت الخادم؛ العرض بتوقيت عدن في الواجهات.
 */

const MIN_MS = CLOSURE_MIN_MINUTES * 60_000;
const MAX_MS = CLOSURE_MAX_DAYS * 24 * 60 * 60_000;
const MAX_ADVANCE_MS = CLOSURE_MAX_ADVANCE_DAYS * 24 * 60 * 60_000;
/** سماح انحراف ساعة عميل عند إرسال بداية فورية صريحة. */
const PAST_GRACE_MS = 5 * 60_000;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}

type ClosureFull = ClosureRowLike & {
  seq: number;
  cancelledByUserId: string | null;
  endedByUserId: string | null;
  startedNotifiedAt: Date | null;
  endedNotifiedAt: Date | null;
  createdByUserId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

function presentClosure(row: ClosureFull, now: Date, replayed = false) {
  return {
    id: row.id,
    sellerId: row.sellerId,
    state: deriveClosureState(row, now),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    effectiveEndsAt: effectiveEndsAt(row).toISOString(),
    messageAr: row.messageAr,
    messageEn: row.messageEn,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    startedNotifiedAt: row.startedNotifiedAt?.toISOString() ?? null,
    endedNotifiedAt: row.endedNotifiedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(replayed ? { replayed: true } : {}),
  };
}

@Injectable()
export class SellerClosureService {
  constructor(private readonly prisma: PrismaService) {}

  /** متجر البائع من قاعدة البيانات لا من JWT وحده (إيقاف/فك ربط حديث). */
  private async sellerIdOf(actor: AuthPrincipal): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: actor.userId },
      select: { role: true, sellerId: true, accountStatus: true },
    });
    if (!user || user.role !== 'seller' || !user.sellerId
      || user.accountStatus !== 'active') {
      throw bilingualError(
        HttpStatus.FORBIDDEN, 'SELLER_STORE_NOT_LINKED',
        'حسابك غير مرتبط بمتجر بائع نشط',
        'Your account is not linked to an active seller store',
      );
    }
    return user.sellerId;
  }

  async getMine(actor: AuthPrincipal) {
    return this.viewFor(await this.sellerIdOf(actor));
  }

  /** قراءة إدارة مصنفة sellers:read؛ متجر غير موجود 404. */
  async getForAdmin(sellerId: string) {
    const seller = await this.prisma.seller.findUnique({
      where: { id: sellerId },
      select: { id: true },
    });
    if (!seller) {
      throw notFound('SELLER_NOT_FOUND', 'المتجر غير موجود', 'Store not found');
    }
    return this.viewFor(sellerId);
  }

  private async viewFor(sellerId: string) {
    const now = new Date();
    const [seller, rows] = await Promise.all([
      this.prisma.seller.findUnique({
        where: { id: sellerId },
        select: {
          id: true, nameAr: true, nameEn: true, slug: true,
          status: true, isDemo: true,
        },
      }),
      this.prisma.sellerClosure.findMany({
        where: { sellerId },
        orderBy: { seq: 'desc' },
        take: 20,
      }),
    ]);
    if (!seller) {
      throw notFound('SELLER_NOT_FOUND', 'المتجر غير موجود', 'Store not found');
    }
    const current = pickPublicClosure(rows, now);
    const currentRow = current
      ? rows.find((r) => deriveClosureState(r, now) === current.state
        && r.startsAt.toISOString() === current.startsAt
        && r.endsAt.toISOString() === current.endsAt)
      : undefined;
    return {
      seller: { ...seller, slug: seller.slug ?? undefined },
      serverNow: now.toISOString(),
      timezone: CLOSURE_TIMEZONE,
      limits: {
        minMinutes: CLOSURE_MIN_MINUTES,
        maxDays: CLOSURE_MAX_DAYS,
        maxAdvanceDays: CLOSURE_MAX_ADVANCE_DAYS,
        messageMaxLength: CLOSURE_MESSAGE_MAX,
      },
      current: currentRow ? presentClosure(currentRow, now) : null,
      closures: rows.map((row) => presentClosure(row, now)),
      noteAr: 'الإغلاق يمنع الطلبات الجديدة فقط؛ طلباتك القائمة وتوصيلها وإرجاعها ودعمها وتسوياتها تستمر، والمنتجات تبقى ظاهرة مع تنبيه الإغلاق، والعودة تلقائية عند نهاية الموعد بتوقيت عدن.',
      noteEn: 'Closure blocks new orders only; existing orders, delivery, returns, support and settlements continue, products stay visible with a closure notice, and the store reopens automatically at the end time (Aden time).',
    };
  }

  async create(actor: AuthPrincipal, input: unknown) {
    const sellerId = await this.sellerIdOf(actor);
    const parsed = this.parseCreate(input);
    const fingerprint = createHash('sha256').update(JSON.stringify({
      startsAt: parsed.startsAt?.toISOString() ?? null,
      endsAt: parsed.endsAt.toISOString(),
      messageAr: parsed.messageAr,
      messageEn: parsed.messageEn,
    })).digest('hex');
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const seller = await this.lockSeller(tx, sellerId);
      // إعادة إرسال بمفتاح: نفس الطلب يرجع الإغلاق نفسه بلا أثر
      // ثانٍ، وطلب مختلف بالمفتاح نفسه تعارض صريح.
      if (parsed.idempotencyKey) {
        const existing = await tx.sellerClosure.findFirst({
          where: { sellerId, idempotencyKey: parsed.idempotencyKey },
        });
        if (existing) {
          if (existing.requestFingerprint !== fingerprint) {
            throw conflict(
              'IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لطلب إغلاق مختلف',
              'Idempotency key already used for a different closure request',
            );
          }
          return {
            closure: presentClosure(existing, now, true),
            ...(await this.viewAfter(tx, sellerId, now)),
          };
        }
      }
      if (seller.status !== 'active') {
        throw conflict(
          'SELLER_NOT_ACTIVE',
          'متجرك موقوف حالياً فلا يُضبط إغلاق مؤقت؛ تواصل مع الإدارة',
          'Your store is suspended, so a temporary closure cannot be set; contact admin',
        );
      }
      // بداية فورية عند غياب startsAt؛ صريحة قريبة من الآن تُثبّت
      // على وقت الخادم، وماضية بأكثر من سماح الانحراف تُرفض.
      let startsAt = parsed.startsAt ?? now;
      if (startsAt.getTime() < now.getTime() - PAST_GRACE_MS) {
        throw bad(
          'STORE_CLOSURE_START_IN_PAST',
          'بداية الإغلاق في الماضي؛ اختر موعداً قادماً أو اترك البداية فورية',
          'Closure start is in the past; pick a future time or leave it immediate',
        );
      }
      if (startsAt.getTime() < now.getTime()) startsAt = now;
      if (startsAt.getTime() > now.getTime() + MAX_ADVANCE_MS) {
        throw bad(
          'STORE_CLOSURE_TOO_FAR_AHEAD',
          `لا تُجدول بداية الإغلاق بعد أكثر من ${CLOSURE_MAX_ADVANCE_DAYS} يوماً`,
          `Closure cannot be scheduled more than ${CLOSURE_MAX_ADVANCE_DAYS} days ahead`,
        );
      }
      const durationMs = parsed.endsAt.getTime() - startsAt.getTime();
      if (durationMs < MIN_MS || durationMs > MAX_MS) {
        throw bad(
          'STORE_CLOSURE_DURATION_INVALID',
          `مدة الإغلاق بين ${CLOSURE_MIN_MINUTES} دقيقة و${CLOSURE_MAX_DAYS} يوماً والنهاية بعد البداية`,
          `Closure duration must be between ${CLOSURE_MIN_MINUTES} minutes and ${CLOSURE_MAX_DAYS} days, ending after it starts`,
        );
      }
      // عدم تداخل تحت قفل صف البائع: ضبطان متزامنان يتسلسلان
      // فيفوز واحد ويُرفض الثاني صراحة بلا إغلاق مزدوج.
      const overlapping = await tx.sellerClosure.findMany({
        where: { sellerId, cancelledAt: null },
      });
      const clash = overlapping.find((row) =>
        effectiveEndsAt(row).getTime() > startsAt.getTime()
        && row.startsAt.getTime() < parsed.endsAt.getTime());
      if (clash) {
        throw conflict(
          'STORE_CLOSURE_OVERLAP',
          `يوجد إغلاق قائم أو مجدول يتداخل مع هذا الموعد (ينتهي ${formatClosureMoment(effectiveEndsAt(clash).toISOString(), 'ar')} بتوقيت عدن)؛ ألغه أو أنهِه أولاً`,
          `An existing or scheduled closure overlaps this window (ends ${formatClosureMoment(effectiveEndsAt(clash).toISOString(), 'en')} Aden time); cancel or end it first`,
        );
      }
      const closure = await tx.sellerClosure.create({
        data: {
          id: randomUUID(),
          sellerId,
          startsAt,
          endsAt: parsed.endsAt,
          messageAr: parsed.messageAr,
          messageEn: parsed.messageEn,
          createdByUserId: actor.userId,
          // الدفعة 79: الإغلاق الفوري بدأ الآن؛ مطالبة البدء هنا
          // وإشعار الإدارة في المعاملة نفسها فلا إشعار بدء ثانٍ
          // من الجدولة، والبائع وصله إشعار الإنشاء أدناه.
          startedNotifiedAt: startsAt.getTime() <= now.getTime()
            ? now : null,
          idempotencyKey: parsed.idempotencyKey,
          requestFingerprint: parsed.idempotencyKey ? fingerprint : null,
          createdAt: now,
          updatedAt: now,
        },
      });
      await this.auditAndNotify(tx, {
        closure, actor, action: 'created', now,
        titleAr: startsAt.getTime() <= now.getTime()
          ? `أُغلق متجرك مؤقتاً حتى ${formatClosureMoment(parsed.endsAt.toISOString(), 'ar')} (عدن)؛ الطلبات الجديدة موقوفة والقائمة تستمر`
          : `جُدول إغلاق متجرك من ${formatClosureMoment(startsAt.toISOString(), 'ar')} حتى ${formatClosureMoment(parsed.endsAt.toISOString(), 'ar')} (عدن)`,
        titleEn: startsAt.getTime() <= now.getTime()
          ? `Your store is temporarily closed until ${formatClosureMoment(parsed.endsAt.toISOString(), 'en')} (Aden); new orders are paused, existing ones continue`
          : `Your store closure is scheduled from ${formatClosureMoment(startsAt.toISOString(), 'en')} until ${formatClosureMoment(parsed.endsAt.toISOString(), 'en')} (Aden)`,
      });
      if (startsAt.getTime() <= now.getTime()) {
        await this.enqueueTransitionNotice(tx, {
          closure, kind: 'started', now, sellerNameAr: seller.name_ar,
          includeSeller: false,
        });
      }
      return {
        closure: presentClosure(closure, now),
        ...(await this.viewAfter(tx, sellerId, now)),
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 146: نسخ البائع إغلاقه المنتهي
   * أو الملغي إغلاقاً مجدولاً مستقبلياً.
   * فحص الكود: ضبط/جدولة/تعديل مجدول/إلغاء/
   * إنهاء وإشعارات بدء وانتهاء قائمة، ونسخ
   * إغلاق سابق غائب فبُني لتكرار إجازة
   * موسمية بنفس الرسالة بلا إعادة إدخال.
   * البائع وحده لإغلاقه (غيره 404، أدوار
   * خاطئة 403، بلا دخول 401) بجسم صارم
   * {startsAt, endsAt?, reason?} وبدء
   * مستقبلي إلزامي حتى 90 يوماً فلا إغلاق
   * فوري صامت؛ النهاية بديل صريح أو مدة
   * المصدر الفعلية، وبحدود الإنشاء نفسها
   * (15 دقيقة–90 يوماً) وعدم تداخل. المصدر
   * منتهٍ طبيعياً أو منهيّ مبكراً أو ملغي
   * وحده؛ النشط والمجدول 409. الرسالتان
   * تُنسخان كما هما وعدّادات الإشعار صفر
   * فإشعارات البدء/الانتهاء القائمة تعمل
   * عند موعدها مرة واحدة داخلياً. قفل صف
   * البائع نفسه يسلسل التزامن مع الإتمام
   * فنسخة وتدقيق وإشعار واحدين وإعادة
   * الإرسال بنفس النافذة 409 تداخلاً بلا
   * نسخة ثانية، وفشل منتصف المعاملة
   * rollback كامل. تدقيق duplicated بمعرّف
   * المصدر وسبب اختياري بلا نص رسالة،
   * وإشعار بائع داخلي، داخل معاملة النسخ.
   */
  async duplicate(actor: AuthPrincipal, id: string, input: unknown) {
    const sellerId = await this.sellerIdOf(actor);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw bad('STORE_CLOSURE_INVALID', 'بيانات النسخ غير صالحة',
        'Invalid duplicate data');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!['startsAt', 'endsAt', 'reason'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const parseMoment = (value: unknown, required: boolean) => {
      if (value === undefined || value === null || value === '') {
        if (required) {
          throw bad('STORE_CLOSURE_START_REQUIRED',
            'موعد بدء النسخة المجدولة مطلوب',
            'Scheduled copy start time is required');
        }
        return undefined;
      }
      if (typeof value !== 'string' || value.length > 64) {
        throw bad('STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time');
      }
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        throw bad('STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time');
      }
      return date;
    };
    const startsAt = parseMoment(dto.startsAt, true) as Date;
    const endsAtInput = parseMoment(dto.endsAt, false);
    let reason: string | undefined;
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
      const now = new Date();
      const seller = await this.lockSeller(tx, sellerId);
      if (seller.status !== 'active') {
        throw conflict('SELLER_NOT_ACTIVE',
          'متجرك موقوف حالياً فلا يُنسخ إغلاق؛ تواصل مع الإدارة',
          'Your store is suspended, so a closure cannot be duplicated; contact admin');
      }
      const source = await tx.sellerClosure.findFirst({
        where: { id, sellerId },
      });
      if (!source) {
        throw notFound('STORE_CLOSURE_NOT_FOUND', 'الإغلاق غير موجود',
          'Store closure not found');
      }
      const sourceState = deriveClosureState(source, now);
      if (!['ended', 'cancelled'].includes(sourceState)) {
        throw conflict('STORE_CLOSURE_SOURCE_NOT_DUPLICABLE',
          'يُنسخ الإغلاق المنتهي أو الملغي وحده؛ النشط والمجدول لا يُنسخ',
          'Only an ended or cancelled closure can be duplicated');
      }
      if (startsAt.getTime() <= now.getTime()) {
        throw bad('STORE_CLOSURE_START_IN_PAST',
          'بدء النسخة مستقبلي إلزامي؛ لا إغلاق فوري بالنسخ',
          'Copy start must be in the future; duplication never closes immediately');
      }
      if (startsAt.getTime() > now.getTime() + MAX_ADVANCE_MS) {
        throw bad('STORE_CLOSURE_TOO_FAR_AHEAD',
          `لا تُجدول بداية الإغلاق بعد أكثر من ${CLOSURE_MAX_ADVANCE_DAYS} يوماً`,
          `Closure cannot be scheduled more than ${CLOSURE_MAX_ADVANCE_DAYS} days ahead`);
      }
      const sourceDurationMs = effectiveEndsAt(source).getTime()
        - source.startsAt.getTime();
      const endsAt = endsAtInput
        ?? new Date(startsAt.getTime() + sourceDurationMs);
      const durationMs = endsAt.getTime() - startsAt.getTime();
      if (durationMs < MIN_MS || durationMs > MAX_MS) {
        throw bad('STORE_CLOSURE_DURATION_INVALID',
          `مدة الإغلاق بين ${CLOSURE_MIN_MINUTES} دقيقة و${CLOSURE_MAX_DAYS} يوماً والنهاية بعد البداية`,
          `Closure duration must be between ${CLOSURE_MIN_MINUTES} minutes and ${CLOSURE_MAX_DAYS} days, ending after it starts`);
      }
      const overlapping = await tx.sellerClosure.findMany({
        where: { sellerId, cancelledAt: null },
      });
      const clash = overlapping.find((row) =>
        effectiveEndsAt(row).getTime() > startsAt.getTime()
        && row.startsAt.getTime() < endsAt.getTime());
      if (clash) {
        throw conflict('STORE_CLOSURE_OVERLAP',
          `يوجد إغلاق قائم أو مجدول يتداخل مع هذا الموعد (ينتهي ${formatClosureMoment(effectiveEndsAt(clash).toISOString(), 'ar')} بتوقيت عدن)؛ ألغه أو أنهِه أولاً`,
          `An existing or scheduled closure overlaps this window (ends ${formatClosureMoment(effectiveEndsAt(clash).toISOString(), 'en')} Aden time); cancel or end it first`);
      }
      const closure = await tx.sellerClosure.create({
        data: {
          id: randomUUID(), sellerId, startsAt, endsAt,
          messageAr: source.messageAr, messageEn: source.messageEn,
          createdByUserId: actor.userId,
          startedNotifiedAt: null, endedNotifiedAt: null,
          createdAt: now, updatedAt: now,
        },
      });
      await this.auditAndNotify(tx, {
        closure, actor, action: 'duplicated', now, reason,
        metadataExtra: { sourceClosureId: source.id },
        titleAr: `نُسخ إغلاق متجرك مجدولاً من ${formatClosureMoment(startsAt.toISOString(), 'ar')} حتى ${formatClosureMoment(endsAt.toISOString(), 'ar')} (عدن)`,
        titleEn: `Your store closure was duplicated as scheduled from ${formatClosureMoment(startsAt.toISOString(), 'en')} until ${formatClosureMoment(endsAt.toISOString(), 'en')} (Aden)`,
      });
      return {
        closure: presentClosure(closure, now),
        sourceId: source.id,
        ...(await this.viewAfter(tx, sellerId, now)),
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 81: تعديل إغلاق مجدول قبل بدئه (بديل موثق:
   * إيقاف/استئناف تنبيهات البحث المحفوظ موجود فعلاً منذ
   * الدفعة 67 عبر isActive وواجهته، فاختيرت فجوة تعديل
   * الإغلاق المجدول غير الموجودة على نمط الدفعة 78).
   * البائع وحده (غيره 404) يعدّل بداية/نهاية/رسالة
   * إغلاقه المجدول الذي لم يبدأ ولم يُشعَر ببدئه، بحدود
   * الإنشاء نفسها وعدم تداخل مع إغلاقات أخرى، تحت قفل
   * صف البائع نفسه الذي يقفله فحص الانتقالات (79)
   * والإتمام فسباق التعديل/البدء حتمي. إعادة إرسال
   * مطابقة alreadyApplied بلا تدقيق/إشعار ثانٍ، وإصدار
   * تفاؤلي مطلوب لأي تغيير فعلي، وتدقيق وإشعار داخلي
   * للبائع. لا تعديل لنشط/منتهٍ/ملغي بهذا المسار.
   */
  async editScheduled(actor: AuthPrincipal, id: string, input: unknown) {
    const sellerId = await this.sellerIdOf(actor);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw bad('STORE_CLOSURE_INVALID', 'بيانات التعديل غير صالحة',
        'Invalid edit data');
    }
    const dto = input as Record<string, unknown>;
    const editable = ['startsAt', 'endsAt', 'messageAr', 'messageEn'];
    for (const key of Object.keys(dto)) {
      if (![...editable, 'expectedVersion'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (!editable.some((key) => key in dto)) {
      throw bad('STORE_CLOSURE_INVALID',
        'لا حقل قابلاً للتعديل في الطلب', 'Nothing to edit');
    }
    const parseMoment = (value: unknown): Date => {
      if (typeof value !== 'string' || value.length > 64) {
        throw bad('STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time');
      }
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        throw bad('STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time');
      }
      return date;
    };
    const message = (value: unknown): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') {
        throw bad('STORE_CLOSURE_MESSAGE_INVALID',
          'رسالة الإغلاق غير صالحة', 'Invalid closure message');
      }
      const clean = value
        .replace(/<[^>]*>/g, ' ')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (clean.length > CLOSURE_MESSAGE_MAX) {
        throw bad('STORE_CLOSURE_MESSAGE_TOO_LONG',
          `رسالة الإغلاق حتى ${CLOSURE_MESSAGE_MAX} حرفاً`,
          `Closure message is limited to ${CLOSURE_MESSAGE_MAX} characters`);
      }
      return clean || null;
    };
    const nextStartsAt = 'startsAt' in dto
      ? parseMoment(dto.startsAt) : undefined;
    const nextEndsAt = 'endsAt' in dto
      ? parseMoment(dto.endsAt) : undefined;
    const nextMessageAr = 'messageAr' in dto
      ? message(dto.messageAr) : undefined;
    const nextMessageEn = 'messageEn' in dto
      ? message(dto.messageEn) : undefined;
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0)) {
      throw conflict('STORE_CLOSURE_VERSION_CONFLICT',
        'إصدار الإغلاق غير صالح', 'Invalid closure version');
    }
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await this.lockSeller(tx, sellerId);
      const row = await tx.sellerClosure.findFirst({
        where: { id, sellerId },
      });
      if (!row) {
        throw notFound('STORE_CLOSURE_NOT_FOUND',
          'الإغلاق غير موجود', 'Closure not found');
      }
      if (row.cancelledAt || row.endedAt || row.startedNotifiedAt
        || row.startsAt.getTime() <= now.getTime()) {
        throw conflict('STORE_CLOSURE_NOT_SCHEDULED',
          'لا يُعدَّل بهذا المسار إلا إغلاق مجدول لم يبدأ بعد',
          'Only a scheduled closure that has not started '
          + 'can be edited here');
      }
      const next = {
        startsAt: nextStartsAt ?? row.startsAt,
        endsAt: nextEndsAt ?? row.endsAt,
        messageAr: nextMessageAr !== undefined
          ? nextMessageAr : row.messageAr,
        messageEn: nextMessageEn !== undefined
          ? nextMessageEn : row.messageEn,
      };
      const same = next.startsAt.getTime() === row.startsAt.getTime()
        && next.endsAt.getTime() === row.endsAt.getTime()
        && next.messageAr === row.messageAr
        && next.messageEn === row.messageEn;
      if (same) {
        return {
          closure: presentClosure(row, now, true),
          alreadyApplied: true,
          ...(await this.viewAfter(tx, sellerId, now)),
        };
      }
      if (dto.expectedVersion !== row.version) {
        throw conflict('STORE_CLOSURE_VERSION_CONFLICT',
          'تغيّر الإغلاق منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The closure changed since you read it; refresh and retry');
      }
      if (next.startsAt.getTime() <= now.getTime()) {
        throw bad('STORE_CLOSURE_START_IN_PAST',
          'بداية الإغلاق المعدّلة يجب أن تكون مستقبلية؛ للإغلاق الفوري أنشئ إغلاقاً جديداً بعد إلغاء المجدول',
          'Edited closure start must be in the future; cancel and create an immediate closure instead');
      }
      if (next.startsAt.getTime() > now.getTime() + MAX_ADVANCE_MS) {
        throw bad('STORE_CLOSURE_TOO_FAR_AHEAD',
          `لا تُجدول بداية الإغلاق بعد أكثر من ${CLOSURE_MAX_ADVANCE_DAYS} يوماً`,
          `Closure cannot be scheduled more than ${CLOSURE_MAX_ADVANCE_DAYS} days ahead`);
      }
      const durationMs = next.endsAt.getTime() - next.startsAt.getTime();
      if (durationMs < MIN_MS || durationMs > MAX_MS) {
        throw bad('STORE_CLOSURE_DURATION_INVALID',
          `مدة الإغلاق بين ${CLOSURE_MIN_MINUTES} دقيقة و${CLOSURE_MAX_DAYS} يوماً والنهاية بعد البداية`,
          `Closure duration must be between ${CLOSURE_MIN_MINUTES} minutes and ${CLOSURE_MAX_DAYS} days, ending after it starts`);
      }
      const others = await tx.sellerClosure.findMany({
        where: { sellerId, cancelledAt: null, id: { not: row.id } },
      });
      const clash = others.find((other) =>
        effectiveEndsAt(other).getTime() > next.startsAt.getTime()
        && other.startsAt.getTime() < next.endsAt.getTime());
      if (clash) {
        throw conflict('STORE_CLOSURE_OVERLAP',
          'النافذة المعدّلة تتداخل مع إغلاق قائم أو مجدول آخر؛ ألغه أو أنهِه أولاً',
          'The edited window overlaps another closure; cancel or end it first');
      }
      const updated = await tx.sellerClosure.update({
        where: { id: row.id },
        data: { ...next, version: { increment: 1 }, updatedAt: now },
      });
      await this.auditAndNotify(tx, {
        closure: updated, actor, action: 'edited', now,
        titleAr:
          `عُدّل إغلاق متجرك المجدول: من ${formatClosureMoment(next.startsAt.toISOString(), 'ar')} حتى ${formatClosureMoment(next.endsAt.toISOString(), 'ar')} (عدن)`,
        titleEn:
          `Your scheduled store closure was edited: from ${formatClosureMoment(next.startsAt.toISOString(), 'en')} until ${formatClosureMoment(next.endsAt.toISOString(), 'en')} (Aden)`,
      });
      return {
        closure: presentClosure(updated, now),
        alreadyApplied: false,
        ...(await this.viewAfter(tx, sellerId, now)),
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 82: تمديد/تقصير نهاية إغلاق نشط (ومعه رسالة
   * العملاء اختياراً) من البائع وحده. القائم قبلها: تعديل
   * المجدول قبل بدئه (81) وإنهاء النشط مبكراً فقط، فمن
   * طالت إجازته أو قصُرت كان ينهي وينشئ من جديد. النهاية
   * الجديدة مستقبلية حتماً (للفتح الفوري مسار الإنهاء)،
   * والمدة الكلية من البداية ضمن 15 دقيقة–90 يوماً، وعدم
   * تداخل مع إغلاق آخر، تحت قفل صف البائع نفسه الذي
   * يقفله فحص انتقالات 79 وفرض الإتمام فسباق التعديل مع
   * مطالبة الانتهاء حتمي: تعديل التزم قبل النهاية يمدّها
   * فلا إشعار انتهاء للنافذة القديمة، ونهاية مرّت لا
   * تُبعث (409) ولو لم تُطالب بعد. إعادة إرسال مطابقة
   * alreadyApplied بلا تدقيق/إشعار ثانٍ، وإصدار تفاؤلي
   * مطلوب لأي تغيير فعلي، وتدقيق active_end_adjusted
   * وإشعار داخلي للبائع ولكل إدارة sellers:read.
   */
  async adjustActiveEnd(actor: AuthPrincipal, id: string, input: unknown) {
    const sellerId = await this.sellerIdOf(actor);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw bad('STORE_CLOSURE_INVALID', 'بيانات التعديل غير صالحة',
        'Invalid edit data');
    }
    const dto = input as Record<string, unknown>;
    const editable = ['endsAt', 'messageAr', 'messageEn'];
    for (const key of Object.keys(dto)) {
      if (![...editable, 'expectedVersion'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (!editable.some((key) => key in dto)) {
      throw bad('STORE_CLOSURE_INVALID',
        'لا حقل قابلاً للتعديل في الطلب', 'Nothing to edit');
    }
    const parseMoment = (value: unknown): Date => {
      if (typeof value !== 'string' || value.length > 64) {
        throw bad('STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time');
      }
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        throw bad('STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time');
      }
      return date;
    };
    const message = (value: unknown): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') {
        throw bad('STORE_CLOSURE_MESSAGE_INVALID',
          'رسالة الإغلاق غير صالحة', 'Invalid closure message');
      }
      const clean = value
        .replace(/<[^>]*>/g, ' ')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (clean.length > CLOSURE_MESSAGE_MAX) {
        throw bad('STORE_CLOSURE_MESSAGE_TOO_LONG',
          `رسالة الإغلاق حتى ${CLOSURE_MESSAGE_MAX} حرفاً`,
          `Closure message is limited to ${CLOSURE_MESSAGE_MAX} characters`);
      }
      return clean || null;
    };
    const nextEndsAt = 'endsAt' in dto
      ? parseMoment(dto.endsAt) : undefined;
    const nextMessageAr = 'messageAr' in dto
      ? message(dto.messageAr) : undefined;
    const nextMessageEn = 'messageEn' in dto
      ? message(dto.messageEn) : undefined;
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0)) {
      throw conflict('STORE_CLOSURE_VERSION_CONFLICT',
        'إصدار الإغلاق غير صالح', 'Invalid closure version');
    }
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const seller = await this.lockSeller(tx, sellerId);
      const row = await tx.sellerClosure.findFirst({
        where: { id, sellerId },
      });
      if (!row) {
        throw notFound('STORE_CLOSURE_NOT_FOUND',
          'الإغلاق غير موجود', 'Closure not found');
      }
      if (deriveClosureState(row, now) !== 'active') {
        throw conflict('STORE_CLOSURE_NOT_ACTIVE',
          'لا تُعدَّل بهذا المسار إلا نهاية إغلاق نشط الآن؛ المجدول يُعدَّل قبل بدئه والمنتهي لا يُبعث',
          'Only the end of a currently active closure can be '
          + 'adjusted here; edit scheduled closures before they '
          + 'start, and an ended closure cannot be revived');
      }
      const next = {
        endsAt: nextEndsAt ?? row.endsAt,
        messageAr: nextMessageAr !== undefined
          ? nextMessageAr : row.messageAr,
        messageEn: nextMessageEn !== undefined
          ? nextMessageEn : row.messageEn,
      };
      const same = next.endsAt.getTime() === row.endsAt.getTime()
        && next.messageAr === row.messageAr
        && next.messageEn === row.messageEn;
      if (same) {
        return {
          closure: presentClosure(row, now, true),
          alreadyApplied: true,
          ...(await this.viewAfter(tx, sellerId, now)),
        };
      }
      if (dto.expectedVersion !== row.version) {
        throw conflict('STORE_CLOSURE_VERSION_CONFLICT',
          'تغيّر الإغلاق منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The closure changed since you read it; refresh and retry');
      }
      if (next.endsAt.getTime() <= now.getTime()) {
        throw bad('STORE_CLOSURE_END_IN_PAST',
          'نهاية الإغلاق المعدّلة يجب أن تكون مستقبلية؛ لفتح المتجر الآن استخدم الإنهاء المبكر',
          'Adjusted closure end must be in the future; use early '
          + 'end to reopen now');
      }
      const durationMs = next.endsAt.getTime() - row.startsAt.getTime();
      if (durationMs < MIN_MS || durationMs > MAX_MS) {
        throw bad('STORE_CLOSURE_DURATION_INVALID',
          `مدة الإغلاق الكلية بين ${CLOSURE_MIN_MINUTES} دقيقة و${CLOSURE_MAX_DAYS} يوماً من بدايته`,
          `Total closure duration must be between ${CLOSURE_MIN_MINUTES} minutes and ${CLOSURE_MAX_DAYS} days from its start`);
      }
      const others = await tx.sellerClosure.findMany({
        where: { sellerId, cancelledAt: null, id: { not: row.id } },
      });
      const clash = others.find((other) =>
        effectiveEndsAt(other).getTime() > row.startsAt.getTime()
        && other.startsAt.getTime() < next.endsAt.getTime());
      if (clash) {
        throw conflict('STORE_CLOSURE_OVERLAP',
          'النهاية المعدّلة تتداخل مع إغلاق مجدول آخر؛ ألغه أولاً أو قصّر التمديد',
          'The adjusted end overlaps another scheduled closure; '
          + 'cancel it first or shorten the extension');
      }
      const updated = await tx.sellerClosure.update({
        where: { id: row.id },
        data: { ...next, version: { increment: 1 }, updatedAt: now },
      });
      await this.auditAndNotify(tx, {
        closure: updated, actor, action: 'active_end_adjusted', now,
        metadataExtra: { previousEndsAt: row.endsAt.toISOString() },
        titleAr:
          `عُدّلت نهاية إغلاق متجرك النشط: يعود متجرك في ${formatClosureMoment(next.endsAt.toISOString(), 'ar')} (عدن)`,
        titleEn:
          `Your active store closure end was adjusted: your store reopens at ${formatClosureMoment(next.endsAt.toISOString(), 'en')} (Aden)`,
      });
      await this.enqueueEndAdjustedAdminNotice(tx, {
        closure: updated, now, sellerNameAr: seller.name_ar,
      });
      return {
        closure: presentClosure(updated, now),
        alreadyApplied: false,
        ...(await this.viewAfter(tx, sellerId, now)),
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /** إشعار إدارة sellers:read بتعديل نهاية إغلاق نشط (82). */
  private async enqueueEndAdjustedAdminNotice(
    tx: Prisma.TransactionClient,
    input: { closure: ClosureFull; now: Date; sellerNameAr: string },
  ): Promise<void> {
    const adminIds = await this.sellersReadAdmins(tx);
    if (adminIds.length === 0) return;
    const { closure, now } = input;
    const type = 'seller_closure_active_end_adjusted';
    const name = input.sellerNameAr?.trim() || 'متجر';
    const ends = formatClosureMoment(closure.endsAt.toISOString(), 'ar');
    const endsEn = formatClosureMoment(closure.endsAt.toISOString(), 'en');
    await tx.outboxEvent.createMany({
      data: adminIds.map((userId) => {
        const dedupeKey =
          `outbox:${type}:${closure.id}:v${closure.version}:${userId}`;
        return {
          id: randomUUID(),
          aggregateType: 'seller_closure',
          aggregateId: closure.id,
          eventType: type,
          recipientUserId: userId,
          recipientRole: 'admin',
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId,
            role: 'admin',
            type,
            titleAr:
              `عُدّلت نهاية إغلاق متجر «${name}» النشط: يعود في ${ends} (عدن)`,
            titleEn:
              `An active store closure end was adjusted: reopens at ${endsEn} (Aden)`,
            channel: 'in_app',
            fcmStatus: 'not_configured',
            linkPath: '/store-closures',
            entityType: 'seller_closure',
            entityId: closure.id,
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

  async cancel(actor: AuthPrincipal, id: string, input: unknown) {
    return this.transition(actor, id, input, 'cancel');
  }

  async end(actor: AuthPrincipal, id: string, input: unknown) {
    return this.transition(actor, id, input, 'end');
  }

  private async transition(
    actor: AuthPrincipal,
    id: string,
    input: unknown,
    kind: 'cancel' | 'end',
  ) {
    const sellerId = await this.sellerIdOf(actor);
    const expectedVersion = this.parseExpectedVersion(input);
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await this.lockSeller(tx, sellerId);
      // عزل: إغلاق بائع آخر غير موجود لهذا البائع (404 لا 403).
      const row = await tx.sellerClosure.findFirst({
        where: { id, sellerId },
      });
      if (!row) {
        throw notFound(
          'STORE_CLOSURE_NOT_FOUND', 'الإغلاق غير موجود', 'Closure not found',
        );
      }
      const state = deriveClosureState(row, now);
      // إعادة إرسال لنفس الانتقال المنجز: نتيجة واحدة بلا أثر ثانٍ.
      if ((kind === 'cancel' && state === 'cancelled')
        || (kind === 'end' && row.endedAt)) {
        return {
          closure: presentClosure(row, now, true),
          ...(await this.viewAfter(tx, sellerId, now)),
        };
      }
      if (expectedVersion !== undefined && expectedVersion !== row.version) {
        throw conflict(
          'STORE_CLOSURE_VERSION_CONFLICT',
          'تغيّر الإغلاق منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The closure changed since you read it; refresh and retry',
        );
      }
      if (kind === 'cancel' && state === 'active') {
        throw conflict(
          'STORE_CLOSURE_ALREADY_ACTIVE',
          'الإغلاق نشط الآن؛ استخدم الإنهاء المبكر لفتح المتجر فوراً',
          'The closure is already active; use early end to reopen now',
        );
      }
      if (kind === 'end' && state === 'scheduled') {
        throw conflict(
          'STORE_CLOSURE_NOT_STARTED',
          'الإغلاق لم يبدأ بعد؛ استخدم الإلغاء لحذف جدولته',
          'The closure has not started yet; cancel it instead',
        );
      }
      if (state === 'ended' || state === 'cancelled') {
        throw conflict(
          'STORE_CLOSURE_ALREADY_ENDED',
          'هذا الإغلاق منتهٍ أو ملغى أصلاً',
          'This closure has already ended or been cancelled',
        );
      }
      const seller = await tx.seller.findUnique({
        where: { id: sellerId }, select: { nameAr: true },
      });
      const updated = await tx.sellerClosure.update({
        where: { id: row.id },
        data: kind === 'cancel'
          ? {
              cancelledAt: now, cancelledByUserId: actor.userId,
              version: { increment: 1 }, updatedAt: now,
            }
          : {
              endedAt: now, endedByUserId: actor.userId,
              // الدفعة 79: مطالبة الانتهاء هنا فلا إشعار انتهاء
              // ثانٍ من الجدولة بعد إنهاء مبكر/إداري.
              endedNotifiedAt: now,
              version: { increment: 1 }, updatedAt: now,
            },
      });
      await this.auditAndNotify(tx, {
        closure: updated, actor,
        action: kind === 'cancel' ? 'cancelled' : 'ended_early',
        now,
        titleAr: kind === 'cancel'
          ? 'أُلغي إغلاق متجرك المجدول؛ متجرك يستقبل الطلبات كالمعتاد'
          : 'أُنهي إغلاق متجرك مبكراً؛ متجرك مفتوح للطلبات الجديدة الآن',
        titleEn: kind === 'cancel'
          ? 'Your scheduled store closure was cancelled; your store accepts orders as usual'
          : 'Your store closure ended early; your store is open for new orders now',
      });
      if (kind === 'end') {
        await this.enqueueTransitionNotice(tx, {
          closure: updated, kind: 'ended', now,
          sellerNameAr: seller?.nameAr ?? '', includeSeller: false,
        });
      }
      return {
        closure: presentClosure(updated, now),
        ...(await this.viewAfter(tx, sellerId, now)),
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /** قفل صف البائع نفسه الذي يقفله فرض الإتمام — تسلسل واحد. */
  private async lockSeller(tx: Prisma.TransactionClient, sellerId: string) {
    const rows = await tx.$queryRaw<Array<{
      id: string; status: string; name_ar: string; name_en: string;
    }>>`
      SELECT "id", "status", "name_ar", "name_en" FROM "sellers"
      WHERE "id" = ${sellerId} FOR UPDATE`;
    if (rows.length === 0) {
      throw notFound('SELLER_NOT_FOUND', 'المتجر غير موجود', 'Store not found');
    }
    return rows[0];
  }

  private async viewAfter(
    tx: Prisma.TransactionClient,
    sellerId: string,
    now: Date,
  ) {
    const rows = await tx.sellerClosure.findMany({
      where: { sellerId },
      orderBy: { seq: 'desc' },
      take: 20,
    });
    const current = pickPublicClosure(rows, now);
    const currentRow = current
      ? rows.find((r) => deriveClosureState(r, now) === current.state
        && r.startsAt.toISOString() === current.startsAt
        && r.endsAt.toISOString() === current.endsAt)
      : undefined;
    return {
      serverNow: now.toISOString(),
      timezone: CLOSURE_TIMEZONE,
      current: currentRow ? presentClosure(currentRow, now) : null,
      closures: rows.map((row) => presentClosure(row, now)),
    };
  }

  /** تدقيق إلحاقي + إشعار داخلي Outbox لحسابات البائع بمعاملة واحدة. */
  private async auditAndNotify(
    tx: Prisma.TransactionClient,
    input: {
      closure: ClosureFull;
      actor: AuthPrincipal;
      action: 'created' | 'cancelled' | 'ended_early' | 'edited'
        | 'active_end_adjusted' | 'duplicated';
      now: Date;
      titleAr: string;
      titleEn: string;
      reason?: string;
      metadataExtra?: Record<string, unknown>;
    },
  ): Promise<void> {
    const { closure, actor, action, now } = input;
    await tx.sellerClosureAuditLog.create({
      data: {
        id: randomUUID(),
        closureId: closure.id,
        sellerId: closure.sellerId,
        action,
        actorUserId: actor.userId,
        actorRole: actor.role,
        reason: input.reason ?? null,
        metadata: {
          state: deriveClosureState(closure, now),
          startsAt: closure.startsAt.toISOString(),
          endsAt: closure.endsAt.toISOString(),
          version: closure.version,
          ...(input.metadataExtra ?? {}),
        },
        at: now,
      },
    });
    const recipients = await tx.user.findMany({
      where: { role: 'seller', sellerId: closure.sellerId },
      select: { id: true },
    });
    if (recipients.length === 0) return;
    const type = `seller_closure_${action}`;
    await tx.outboxEvent.createMany({
      data: recipients.map(({ id: userId }) => {
        const dedupeKey =
          `outbox:${type}:${closure.id}:v${closure.version}:${userId}`;
        return {
          id: randomUUID(),
          aggregateType: 'seller_closure',
          aggregateId: closure.id,
          eventType: type,
          recipientUserId: userId,
          recipientRole: 'seller',
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId,
            role: 'seller',
            type,
            titleAr: input.titleAr,
            titleEn: input.titleEn,
            channel: 'in_app',
            fcmStatus: 'not_configured',
            linkPath: '/store-settings',
            entityType: 'seller_closure',
            entityId: closure.id,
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


  /**
   * الدفعة 69 قائمة إغلاقات عبر البائعين للإدارة
   * (sellers:read)، والدفعة 77: فلترة الحالة المشتقة
   * والعدّ والترقيم في PostgreSQL بلا سقف أحدث 500،
   * داخل معاملة قراءة متكررة فالعدّادات والصفحة متسقة.
   */
  async adminList(query: Record<string, string | undefined>) {
    const allowed = new Set(['state', 'page', 'pageSize']);
    for (const key of Object.keys(query)) {
      if (!allowed.has(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const states = ['scheduled', 'active', 'ended', 'cancelled'] as const;
    const state = query.state;
    if (state !== undefined
      && !states.includes(state as typeof states[number])) {
      throw bad('STORE_CLOSURE_STATE_INVALID',
        'حالة الإغلاق غير صالحة', 'Invalid closure state');
    }
    const { page, pageSize, skip } = parsePagination(query, 20);
    const now = new Date();
    const whereOf = (
      st: typeof states[number],
    ): Prisma.SellerClosureWhereInput => {
      switch (st) {
        case 'cancelled': return { cancelledAt: { not: null } };
        case 'scheduled':
          return { cancelledAt: null, startsAt: { gt: now } };
        case 'active':
          return {
            cancelledAt: null, startsAt: { lte: now },
            OR: [
              { endedAt: { gt: now } },
              { endedAt: null, endsAt: { gt: now } },
            ],
          };
        case 'ended':
          return {
            cancelledAt: null, startsAt: { lte: now },
            OR: [
              { endedAt: { not: null, lte: now } },
              { endedAt: null, endsAt: { lte: now } },
            ],
          };
      }
    };
    const filteredWhere = state
      ? whereOf(state as typeof states[number]) : {};
    const result = await this.prisma.$transaction(async (tx) => {
      const [scheduled, active, ended, cancelled, total, rows] =
        await Promise.all([
          tx.sellerClosure.count({ where: whereOf('scheduled') }),
          tx.sellerClosure.count({ where: whereOf('active') }),
          tx.sellerClosure.count({ where: whereOf('ended') }),
          tx.sellerClosure.count({ where: whereOf('cancelled') }),
          tx.sellerClosure.count({ where: filteredWhere }),
          tx.sellerClosure.findMany({
            where: filteredWhere,
            orderBy: { seq: 'desc' },
            skip,
            take: pageSize,
            include: {
              seller: {
                select: {
                  id: true, nameAr: true, nameEn: true, slug: true,
                  status: true, isDemo: true,
                },
              },
            },
          }),
        ]);
      return { scheduled, active, ended, cancelled, total, rows };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    return {
      items: result.rows.map((row) => ({
        ...presentClosure(row, now),
        seller: { ...row.seller, slug: row.seller.slug ?? undefined },
      })),
      page,
      pageSize,
      total: result.total,
      totalPages: totalPages(result.total, pageSize),
      maxPageSize: MAX_PAGE_SIZE,
      counts: {
        scheduled: result.scheduled, active: result.active,
        ended: result.ended, cancelled: result.cancelled,
        total: result.scheduled + result.active + result.ended
          + result.cancelled,
      },
      serverNow: now.toISOString(),
      timezone: CLOSURE_TIMEZONE,
      noteAr:
        'ترقيم خادمي كامل بلا سقف 500؛ إلغاء الإدارة بسبب '
        + 'موثق: المجدول يُلغى والنشط يُنهى مبكراً، ويُشعر '
        + 'البائع داخلياً. لا حذف لتاريخ الإغلاق.',
      noteEn:
        'Full server-side pagination with no 500 cap; admin '
        + 'cancellation needs a documented reason: scheduled '
        + 'closures are cancelled, active ones ended early, and '
        + 'the seller is notified in-app. History is never deleted.',
    };
  }

  /**
   * الدفعة 69: إلغاء إداري لإغلاق بائع (sellers:write)
   * بسبب عربي مطلوب 3–300 بلا HTML/تواصل. المجدول يُلغى
   * والنشط يُنهى مبكراً تحت قفل صف البائع نفسه؛ إعادة
   * الإرسال بعد إلغاء/إنهاء نتيجة صريحة بلا تدقيق أو
   * إشعار ثانٍ، وتعارض إصدار 409. تدقيق seller_closure
   * القائم بالسبب وإشعار Outbox داخلي للبائع بلا SMS/FCM.
   */
  async adminCancel(
    actor: AuthPrincipal,
    sellerId: string,
    closureId: string,
    input: unknown,
  ) {
    const dto = (input && typeof input === 'object' && !Array.isArray(input)
      ? input : {}) as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'reason' && key !== 'expectedVersion') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const cleaned = cleanQuestionText(dto.reason, 3, 300);
    if ('problem' in cleaned) {
      throw bad('STORE_CLOSURE_REASON_REQUIRED',
        'سبب الإلغاء الإداري مطلوب (3–300 حرف بلا بيانات تواصل)',
        'An admin cancellation reason is required (3-300 chars, no contact info)');
    }
    const reason = cleaned.text;
    let expectedVersion: number | undefined;
    if (dto.expectedVersion !== undefined) {
      if (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0) {
        throw bad('STORE_CLOSURE_VERSION_INVALID',
          'إصدار الإغلاق غير صالح', 'Invalid closure version');
      }
      expectedVersion = dto.expectedVersion as number;
    }
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await this.lockSeller(tx, sellerId);
      const row = await tx.sellerClosure.findFirst({
        where: { id: closureId, sellerId },
      });
      if (!row) {
        throw notFound('STORE_CLOSURE_NOT_FOUND',
          'الإغلاق غير موجود', 'Closure not found');
      }
      const state = deriveClosureState(row, now);
      if (state === 'cancelled' || row.endedAt) {
        return {
          closure: presentClosure(row, now, true),
          alreadyApplied: true,
        };
      }
      if (expectedVersion !== undefined
        && expectedVersion !== row.version) {
        throw conflict('STORE_CLOSURE_VERSION_CONFLICT',
          'تغيّر الإغلاق منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The closure changed since you read it; refresh and retry');
      }
      if (state === 'ended') {
        return {
          closure: presentClosure(row, now, true),
          alreadyApplied: true,
        };
      }
      const kind = state === 'scheduled' ? 'cancel' : 'end';
      const seller = await tx.seller.findUnique({
        where: { id: sellerId }, select: { nameAr: true },
      });
      const updated = await tx.sellerClosure.update({
        where: { id: row.id },
        data: kind === 'cancel'
          ? {
              cancelledAt: now, cancelledByUserId: actor.userId,
              version: { increment: 1 }, updatedAt: now,
            }
          : {
              endedAt: now, endedByUserId: actor.userId,
              // الدفعة 79: مطالبة الانتهاء هنا فلا إشعار انتهاء
              // ثانٍ من الجدولة بعد إنهاء مبكر/إداري.
              endedNotifiedAt: now,
              version: { increment: 1 }, updatedAt: now,
            },
      });
      await this.auditAndNotify(tx, {
        closure: updated, actor,
        action: kind === 'cancel' ? 'cancelled' : 'ended_early',
        now,
        reason,
        titleAr: kind === 'cancel'
          ? 'ألغت الإدارة إغلاق متجرك المجدول؛ متجرك يستقبل الطلبات كالمعتاد'
          : 'أنهت الإدارة إغلاق متجرك مبكراً؛ متجرك مفتوح للطلبات الجديدة الآن',
        titleEn: kind === 'cancel'
          ? 'Admin cancelled your scheduled store closure; your store accepts orders as usual'
          : 'Admin ended your store closure early; your store is open for new orders now',
      });
      if (kind === 'end') {
        await this.enqueueTransitionNotice(tx, {
          closure: updated, kind: 'ended', now,
          sellerNameAr: seller?.nameAr ?? '', includeSeller: false,
        });
      }
      return {
        closure: presentClosure(updated, now),
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 79: إشعار بدء/انتهاء إغلاق مؤقت مرة واحدة (عمل
   * جدولة seller_closure_transitions_check كل 5 دقائق).
   * لكل إغلاق مستحق معاملة بقفل صف البائع نفسه الذي تقفله
   * كتابات الإغلاق والإتمام، وإعادة تحقق ومطالبة ذرية
   * started/ended_notified_at: إشعار Outbox داخلي واحد
   * للبائع ولكل إدارة نشطة تحمل sellers:read وتدقيق نظام
   * لكل انتقال. ملغي قبل البدء لا إشعار له، وإنهاء مبكر/
   * إداري طُولب عند حدوثه فلا ثانٍ هنا، وإغلاق بدأ وانتهى
   * بين فحصين يُطالب انتقالاه ويصل إشعار الانتهاء وحده
   * (إشعار بدء بعد الانتهاء مضلّل). فشل منتصف المعاملة
   * rollback للمطالبة والإشعار والتدقيق معاً.
   */
  async notifyTransitions(now = new Date()) {
    const candidates = await this.prisma.sellerClosure.findMany({
      where: {
        cancelledAt: null,
        OR: [
          { startedNotifiedAt: null, startsAt: { lte: now } },
          {
            endedNotifiedAt: null, endedAt: null,
            endsAt: { lte: now },
          },
        ],
      },
      orderBy: [{ startsAt: 'asc' }, { seq: 'asc' }],
      take: 100,
      select: { id: true, sellerId: true },
    });
    let started = 0;
    let ended = 0;
    let skipped = 0;
    for (const candidate of candidates) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const seller = await this.lockSeller(tx, candidate.sellerId);
        const row = await tx.sellerClosure.findUnique({
          where: { id: candidate.id },
        });
        if (!row || row.cancelledAt) return 'skipped' as const;
        const startDue = !row.startedNotifiedAt
          && row.startsAt.getTime() <= now.getTime();
        const endDue = !row.endedNotifiedAt && !row.endedAt
          && row.endsAt.getTime() <= now.getTime();
        if (!startDue && !endDue) return 'skipped' as const;
        const claim = await tx.sellerClosure.updateMany({
          where: {
            id: row.id,
            cancelledAt: null,
            ...(startDue ? { startedNotifiedAt: null } : {}),
            ...(endDue
              ? { endedNotifiedAt: null, endedAt: null } : {}),
          },
          data: {
            ...(startDue ? { startedNotifiedAt: now } : {}),
            ...(endDue ? { endedNotifiedAt: now } : {}),
            updatedAt: now,
          },
        });
        if (claim.count === 0) return 'skipped' as const;
        const claimed = {
          ...row,
          startedNotifiedAt: startDue ? now : row.startedNotifiedAt,
          endedNotifiedAt: endDue ? now : row.endedNotifiedAt,
        };
        if (startDue) {
          await tx.sellerClosureAuditLog.create({
            data: {
              id: randomUUID(),
              closureId: row.id,
              sellerId: row.sellerId,
              action: 'closure_started',
              actorUserId: SYSTEM_SCHEDULER_USER_ID,
              actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
              metadata: {
                startsAt: row.startsAt.toISOString(),
                endsAt: row.endsAt.toISOString(),
              },
              at: now,
            },
          });
        }
        if (endDue) {
          await tx.sellerClosureAuditLog.create({
            data: {
              id: randomUUID(),
              closureId: row.id,
              sellerId: row.sellerId,
              action: 'closure_ended',
              actorUserId: SYSTEM_SCHEDULER_USER_ID,
              actorRole: SYSTEM_SCHEDULER_ACTOR_ROLE,
              metadata: {
                startsAt: row.startsAt.toISOString(),
                endsAt: row.endsAt.toISOString(),
              },
              at: now,
            },
          });
        }
        await this.enqueueTransitionNotice(tx, {
          closure: claimed,
          kind: endDue ? 'ended' : 'started',
          now,
          sellerNameAr: seller.name_ar,
          includeSeller: true,
        });
        return endDue ? 'ended' as const : 'started' as const;
      }, { maxWait: 30_000, timeout: 30_000 });
      if (outcome === 'started') started += 1;
      else if (outcome === 'ended') ended += 1;
      else skipped += 1;
    }
    return { scanned: candidates.length, started, ended, skipped };
  }

  /** موظفو إدارة نشطون يحملون sellers:read وحدهم، بلا هواتف. */
  private async sellersReadAdmins(tx: Prisma.TransactionClient) {
    const admins = await tx.user.findMany({
      where: {
        role: 'admin', adminStatus: 'active', accountStatus: 'active',
      },
      select: { id: true, adminRole: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return admins
      .filter((a) => hasPermission(
        (a.adminRole ?? undefined) as StaffRole | undefined,
        'sellers:read'))
      .map((a) => a.id);
  }

  /**
   * إشعار انتقال إغلاق داخلي واحد لكل مستلم بمفتاح منع
   * تكرار مربوط بالإغلاق والانتقال والمستلم؛ فئة seller
   * القائمة (seller_closure_*) فتحترم التفضيلات، بلا
   * SMS/FCM وبلا هاتف. includeSeller=false حين وصل البائع
   * إشعار الحدث نفسه بمسار آخر (إنشاء فوري/إنهاء مبكر).
   */
  private async enqueueTransitionNotice(
    tx: Prisma.TransactionClient,
    input: {
      closure: ClosureFull;
      kind: 'started' | 'ended';
      now: Date;
      sellerNameAr: string;
      includeSeller: boolean;
    },
  ): Promise<number> {
    const { closure, kind, now } = input;
    const adminIds = await this.sellersReadAdmins(tx);
    const sellerIds = input.includeSeller
      ? (await tx.user.findMany({
          where: { role: 'seller', sellerId: closure.sellerId },
          select: { id: true },
        })).map((u) => u.id)
      : [];
    const recipients = [
      ...sellerIds.map((id) => ({ id, role: 'seller' })),
      ...adminIds.map((id) => ({ id, role: 'admin' })),
    ];
    if (recipients.length === 0) return 0;
    const type = `seller_closure_${kind}`;
    const name = input.sellerNameAr?.trim() || 'متجر';
    const starts = formatClosureMoment(closure.startsAt.toISOString(), 'ar');
    const ends = formatClosureMoment(closure.endsAt.toISOString(), 'ar');
    const startsEn = formatClosureMoment(closure.startsAt.toISOString(), 'en');
    const endsEn = formatClosureMoment(closure.endsAt.toISOString(), 'en');
    const result = await tx.outboxEvent.createMany({
      data: recipients.map((r) => {
        const dedupeKey = `outbox:${type}:${closure.id}:${r.id}`;
        const seller = r.role === 'seller';
        return {
          id: randomUUID(),
          aggregateType: 'seller_closure',
          aggregateId: closure.id,
          eventType: type,
          recipientUserId: r.id,
          recipientRole: r.role,
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId: r.id,
            role: r.role,
            type,
            titleAr: kind === 'started'
              ? (seller
                ? `بدأ إغلاق متجرك المؤقت حتى ${ends} (عدن)؛ الطلبات الجديدة موقوفة`
                : `بدأ إغلاق متجر «${name}» المؤقت حتى ${ends} (عدن)`)
              : (seller
                ? 'انتهى إغلاق متجرك المؤقت؛ متجرك مفتوح للطلبات الجديدة الآن'
                : `انتهى إغلاق متجر «${name}» المؤقت؛ مفتوح للطلبات الجديدة`),
            titleEn: kind === 'started'
              ? (seller
                ? `Your temporary store closure started until ${endsEn} (Aden); new orders are paused`
                : `A store temporary closure started until ${endsEn} (Aden)`)
              : (seller
                ? 'Your temporary store closure ended; your store is open for new orders now'
                : 'A store temporary closure ended; open for new orders'),
            bodyAr: kind === 'started'
              ? `بدأ الإغلاق المجدول في ${starts} (عدن) وينتهي في ${ends}؛ الطلبات القائمة تستمر والمنتجات تبقى ظاهرة.`
              : `انتهى الإغلاق الذي بدأ في ${starts} (عدن)؛ يستقبل المتجر الطلبات الجديدة كالمعتاد.`,
            bodyEn: kind === 'started'
              ? `The scheduled closure started at ${startsEn} (Aden) and ends at ${endsEn}; existing orders continue and products stay visible.`
              : `The closure that started at ${startsEn} (Aden) ended; the store accepts new orders as usual.`,
            channel: 'in_app',
            fcmStatus: 'not_configured',
            linkPath: seller ? '/store-settings' : '/store-closures',
            entityType: 'seller_closure',
            entityId: closure.id,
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
    return result.count;
  }

  private parseCreate(input: unknown): {
    startsAt?: Date;
    endsAt: Date;
    messageAr: string | null;
    messageEn: string | null;
    idempotencyKey: string | null;
  } {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw bad(
        'STORE_CLOSURE_INVALID', 'بيانات الإغلاق غير صالحة',
        'Invalid closure data',
      );
    }
    const dto = input as Record<string, unknown>;
    const allowed = ['startsAt', 'endsAt', 'messageAr', 'messageEn', 'idempotencyKey'];
    for (const key of Object.keys(dto)) {
      if (!allowed.includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const parseMoment = (value: unknown, required: boolean): Date | undefined => {
      if (value === undefined || value === null || value === '') {
        if (required) {
          throw bad(
            'STORE_CLOSURE_END_REQUIRED',
            'موعد نهاية الإغلاق مطلوب',
            'Closure end time is required',
          );
        }
        return undefined;
      }
      if (typeof value !== 'string' || value.length > 64) {
        throw bad(
          'STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time',
        );
      }
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        throw bad(
          'STORE_CLOSURE_TIME_INVALID', 'موعد الإغلاق غير صالح',
          'Invalid closure time',
        );
      }
      return date;
    };
    const message = (value: unknown): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== 'string') {
        throw bad(
          'STORE_CLOSURE_MESSAGE_INVALID', 'رسالة الإغلاق غير صالحة',
          'Invalid closure message',
        );
      }
      // تنقية: وسوم HTML وحروف تحكم تُزال، والفراغات تُضغط،
      // والحد 300 حرف بعد التنقية — تُعرض نصاً لا HTML أبداً.
      const clean = value
        .replace(/<[^>]*>/g, ' ')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (clean.length > CLOSURE_MESSAGE_MAX) {
        throw bad(
          'STORE_CLOSURE_MESSAGE_TOO_LONG',
          `رسالة الإغلاق حتى ${CLOSURE_MESSAGE_MAX} حرفاً`,
          `Closure message is limited to ${CLOSURE_MESSAGE_MAX} characters`,
        );
      }
      return clean || null;
    };
    let idempotencyKey: string | null = null;
    if (dto.idempotencyKey !== undefined && dto.idempotencyKey !== null
      && dto.idempotencyKey !== '') {
      if (typeof dto.idempotencyKey !== 'string'
        || !IDEMPOTENCY_KEY_PATTERN.test(dto.idempotencyKey)) {
        throw bad(
          'IDEMPOTENCY_KEY_INVALID',
          'مفتاح عدم التكرار غير صالح (8–128 حرفاً)',
          'Invalid idempotency key (8-128 characters)',
        );
      }
      idempotencyKey = dto.idempotencyKey;
    }
    return {
      startsAt: parseMoment(dto.startsAt, false),
      endsAt: parseMoment(dto.endsAt, true) as Date,
      messageAr: message(dto.messageAr),
      messageEn: message(dto.messageEn),
      idempotencyKey,
    };
  }

  private parseExpectedVersion(input: unknown): number | undefined {
    if (input === undefined || input === null) return undefined;
    if (typeof input !== 'object' || Array.isArray(input)) {
      throw bad(
        'STORE_CLOSURE_INVALID', 'بيانات الإغلاق غير صالحة',
        'Invalid closure data',
      );
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'expectedVersion') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    if (dto.expectedVersion === undefined) return undefined;
    if (!Number.isInteger(dto.expectedVersion)
      || (dto.expectedVersion as number) < 0) {
      throw bad(
        'STORE_CLOSURE_VERSION_INVALID', 'إصدار الإغلاق غير صالح',
        'Invalid closure version',
      );
    }
    return dto.expectedVersion as number;
  }
}
