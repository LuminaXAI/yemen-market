import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  ANSWER_MAX, ANSWER_MIN, MAX_PENDING_PER_PRODUCT, MAX_QUESTIONS_PER_DAY,
  MODERATION_REASON_MAX, MODERATION_REASON_MIN, QUESTION_MAX, QUESTION_MIN,
  REPORT_DETAILS_MAX, REPORT_DETAILS_MIN, TextProblem, cleanQuestionText,
  normalizedForDuplicate,
} from './question-text';

/**
 * الدفعة 56 — أسئلة المنتج قبل الشراء وإجابات البائع.
 *
 * عميل مسجل يسأل عن منتج منشور لبائع نشط؛ إغلاق المتجر
 * المؤقت (الدفعة 55) لا يمنع السؤال لأنه ليس شراءً، ويمنع
 * الطلب فقط. بائع المنتج وحده يرى أسئلة منتجاته ويجيب
 * ويعدّل إجابته، بلا هاتف/بريد/معرّف عميل (اسم عرض آمن:
 * الاسم الأول فقط). العام يرى المجاب غير المخفي فقط.
 * الإدارة تشرف بصلاحيات support:read/write المصنفة:
 * إخفاء/استعادة بسبب موثق وحسم بلاغات عميل/بائع.
 *
 * الحالات: pending ← answered، وأيٌّ منهما ← hidden بقرار
 * إدارة (يُحفظ ما قبل الإخفاء للاستعادة)، وpending ← deleted
 * بحذف صاحبه قبل الإجابة فقط. منتج أرشف/حذف/أوقف أو بائع
 * أوقف بعد السؤال: يختفي من العام وتمتنع إجابة/تعديل إجابة
 * جديدان، ويبقى التاريخ والتدقيق. كل انتقال وتدقيقه وإشعاره
 * الداخلي (Outbox in_app، fcmStatus not_configured) في
 * معاملة واحدة؛ قفل صف السؤال + version يحسمان التزامن،
 * ومفاتيح عدم التكرار تجعل إعادة الإرسال بلا أثر ثانٍ.
 */

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
const REPORT_CATEGORIES = ['abusive', 'contact', 'spam', 'other'] as const;
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}
function forbidden(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}

const questionInclude = {
  product: {
    select: {
      id: true, slug: true, nameAr: true, nameEn: true, status: true,
      archivedAt: true, deletedAt: true, isDemo: true,
    },
  },
  seller: {
    select: {
      id: true, slug: true, nameAr: true, nameEn: true, status: true,
      isDemo: true,
    },
  },
  customer: { select: { id: true, nameAr: true } },
  reports: {
    select: {
      id: true, category: true, details: true, status: true,
      reporterRole: true, decidedAt: true, decisionReason: true,
      createdAt: true,
    },
    orderBy: { seq: 'desc' as const },
  },
} satisfies Prisma.ProductQuestionInclude;

type QuestionRow = Prisma.ProductQuestionGetPayload<{
  include: typeof questionInclude;
}>;

type Audience = 'public' | 'customer' | 'seller' | 'admin';

/** اسم عرض آمن: الاسم الأول فقط، وغيابه fallback عند الواجهة. */
function displayName(nameAr: string | null): string | null {
  const first = nameAr?.trim().split(/\s+/)[0];
  return first ? first.slice(0, 40) : null;
}

function productIsPublic(row: QuestionRow): boolean {
  return row.product.status === 'published'
    && !row.product.archivedAt && !row.product.deletedAt
    && row.seller.status === 'active';
}

@Injectable()
export class ProductQuestionsService {
  constructor(private readonly prisma: PrismaService) {}

  private present(row: QuestionRow, audience: Audience, replayed = false) {
    const privileged = audience === 'admin' || audience === 'customer';
    return {
      id: row.id,
      productId: row.productId,
      product: {
        id: row.product.id, slug: row.product.slug ?? undefined,
        nameAr: row.product.nameAr, nameEn: row.product.nameEn,
        isDemo: row.product.isDemo,
        ...(audience === 'public' ? {} : {
          status: row.product.status,
          archived: !!row.product.archivedAt,
          deleted: !!row.product.deletedAt,
        }),
      },
      sellerId: row.sellerId,
      seller: {
        id: row.seller.id, slug: row.seller.slug ?? undefined,
        nameAr: row.seller.nameAr, nameEn: row.seller.nameEn,
        isDemo: row.seller.isDemo,
        ...(audience === 'public' ? {} : { status: row.seller.status }),
      },
      // لا معرّف/هاتف/بريد عميل للبائع أو العام أبداً.
      ...(audience === 'admin' || audience === 'customer'
        ? { customerId: row.customerId } : {}),
      customerDisplayName: displayName(row.customer.nameAr),
      questionText: row.questionText,
      status: row.status,
      answerText: row.answerText,
      answeredAt: row.answeredAt?.toISOString() ?? null,
      answerEditedCount: row.answerEditedCount,
      ...(audience === 'seller' || audience === 'admin'
        ? {
            answerDeletedCount: row.answerDeletedCount,
            answerLastDeletedAt:
              row.answerLastDeletedAt?.toISOString() ?? null,
          }
        : {}),
      questionEditedCount: row.questionEditedCount,
      ...(privileged || audience === 'seller'
        ? {
            hiddenReason: row.hiddenReason,
            hiddenAt: row.hiddenAt?.toISOString() ?? null,
          }
        : {}),
      ...(audience === 'admin'
        ? {
            hiddenFromStatus: row.hiddenFromStatus,
            openReports: row.reports.filter((r) => r.status === 'open').length,
            reports: row.reports.map((r) => ({
              id: r.id, category: r.category, details: r.details,
              status: r.status, reporterRole: r.reporterRole,
              decidedAt: r.decidedAt?.toISOString() ?? null,
              decisionReason: r.decisionReason,
              createdAt: r.createdAt.toISOString(),
            })),
          }
        : {}),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      ...(replayed ? { replayed: true } : {}),
    };
  }

  // ---------- تحقق مدخلات ----------

  private body(input: unknown, allowed: string[]): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!allowed.includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    return dto;
  }

  private text(
    value: unknown, min: number, max: number,
    labels: { ar: string; en: string },
  ): string {
    const result = cleanQuestionText(value, min, max);
    if ('text' in result) return result.text;
    const problem: TextProblem = result.problem;
    if (problem === 'contact') {
      throw bad(
        'CONTACT_INFO_NOT_ALLOWED',
        'لا تُكتب بيانات تواصل (هاتف/بريد/رابط/حساب) في الأسئلة والإجابات؛ التواصل داخل المنصة فقط',
        'Contact details (phone, email, links, handles) are not allowed in questions and answers; keep contact inside the platform',
      );
    }
    if (problem === 'html') {
      throw bad(
        'HTML_NOT_ALLOWED',
        `${labels.ar} نص عادي بلا وسوم HTML`,
        `${labels.en} must be plain text without HTML tags`,
      );
    }
    throw bad(
      'TEXT_LENGTH_INVALID',
      `${labels.ar} بين ${min} و${max} حرفاً`,
      `${labels.en} must be between ${min} and ${max} characters`,
    );
  }

  private idempotencyKey(value: unknown): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
      throw bad(
        'IDEMPOTENCY_KEY_INVALID',
        'مفتاح عدم التكرار غير صالح (8–128 حرفاً)',
        'Invalid idempotency key (8-128 characters)',
      );
    }
    return value;
  }

  private expectedVersion(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (!Number.isInteger(value) || (value as number) < 0) {
      throw bad('VERSION_INVALID', 'إصدار السؤال غير صالح', 'Invalid question version');
    }
    return value as number;
  }

  private pagination(query: Record<string, string | undefined>) {
    const pageRaw = query.page === undefined ? 1 : Number(query.page);
    const sizeRaw = query.pageSize === undefined ? 20 : Number(query.pageSize);
    if (!Number.isInteger(pageRaw) || pageRaw < 1
      || !Number.isInteger(sizeRaw) || sizeRaw < 1 || sizeRaw > 50) {
      throw bad(
        'PAGINATION_INVALID',
        'الترقيم غير صالح (صفحة من 1 وحجم حتى 50)',
        'Invalid pagination (page from 1, page size up to 50)',
      );
    }
    const q = query.q?.trim().slice(0, 100) || undefined;
    return { page: pageRaw, pageSize: sizeRaw, q };
  }

  private searchWhere(q?: string): Prisma.ProductQuestionWhereInput {
    if (!q) return {};
    return {
      OR: [
        { questionText: { contains: q, mode: 'insensitive' } },
        { answerText: { contains: q, mode: 'insensitive' } },
      ],
    };
  }

  private pageResult<T>(
    items: T[], total: number, page: number, pageSize: number,
  ) {
    return {
      items, total, page, pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  // ---------- عام ----------

  /** مجاب غير مخفي فقط، لمنتج عام؛ غير العام 404 كصفحة المنتج. */
  async listPublic(productId: string, query: Record<string, string | undefined>) {
    const { page, pageSize, q } = this.pagination(query);
    const sort = query.sort ?? 'newest';
    if (!['newest', 'oldest'].includes(sort)) {
      throw bad('SORT_INVALID', 'ترتيب الأسئلة غير صالح', 'Invalid question sort');
    }
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true, status: true, archivedAt: true, deletedAt: true,
        seller: { select: { status: true } },
      },
    });
    if (!product || product.status !== 'published' || product.archivedAt
      || product.deletedAt || product.seller.status !== 'active') {
      throw notFound('PRODUCT_NOT_FOUND', 'المنتج غير موجود', 'Product not found');
    }
    const where: Prisma.ProductQuestionWhereInput = {
      productId, status: 'answered', ...this.searchWhere(q),
    };
    const [rows, total, answeredCount] = await Promise.all([
      this.prisma.productQuestion.findMany({
        where, include: questionInclude,
        orderBy: { seq: sort === 'oldest' ? 'asc' : 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.productQuestion.count({ where }),
      this.prisma.productQuestion.count({
        where: { productId, status: 'answered' },
      }),
    ]);
    return {
      productId, answeredCount,
      questions: rows.map((r) => this.present(r, 'public')),
      total, page, pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      limits: { questionMin: QUESTION_MIN, questionMax: QUESTION_MAX },
      noteAr: 'تظهر هنا الأسئلة المجابة فقط كما كتبها أصحابها؛ اسأل البائع قبل الشراء وسيصلك إشعار داخلي عند الإجابة. الإغلاق المؤقت للمتجر لا يمنع السؤال.',
      noteEn: 'Only answered questions appear here, as written by their authors. Ask the seller before buying and you will get an in-app notice when answered. A temporary store closure does not block questions.',
    };
  }

  // ---------- عميل ----------

  async createQuestion(actor: AuthPrincipal, input: unknown) {
    const dto = this.body(input, ['productId', 'questionText', 'idempotencyKey']);
    if (typeof dto.productId !== 'string' || !dto.productId.trim()
      || dto.productId.length > 128) {
      throw bad('PRODUCT_REQUIRED', 'المنتج مطلوب', 'Product is required');
    }
    const productId = dto.productId.trim();
    const questionText = this.text(dto.questionText, QUESTION_MIN, QUESTION_MAX, {
      ar: 'السؤال', en: 'Question',
    });
    const key = this.idempotencyKey(dto.idempotencyKey);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ productId, questionText })).digest('hex');
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const customer = await tx.user.findUnique({
        where: { id: actor.userId },
        select: { role: true, accountStatus: true },
      });
      if (!customer || customer.role !== 'customer'
        || customer.accountStatus !== 'active') {
        throw forbidden(
          'CUSTOMER_NOT_ACTIVE', 'حساب العميل غير نشط', 'Customer account is not active',
        );
      }
      // تسلسل إنشاءات العميل: حدود السبام والتكرار بلا سباق.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'pq-customer:' + actor.userId}))`;
      if (key) {
        const existing = await tx.productQuestion.findFirst({
          where: { customerId: actor.userId, idempotencyKey: key },
          include: questionInclude,
        });
        if (existing) {
          if (existing.requestFingerprint !== fingerprint) {
            throw conflict(
              'IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لسؤال مختلف',
              'Idempotency key already used for a different question',
            );
          }
          return { row: existing, replayed: true };
        }
      }
      // قفل صف المنتج: أرشفة/إيقاف متزامنة تُحسم بترتيب الالتزام.
      const locked = await tx.$queryRaw<Array<{
        id: string; seller_id: string; status: string;
        archived_at: Date | null; deleted_at: Date | null;
        seller_status: string;
      }>>`
        SELECT p."id", p."seller_id", p."status", p."archived_at",
               p."deleted_at", s."status" AS seller_status
        FROM "products" p JOIN "sellers" s ON s."id" = p."seller_id"
        WHERE p."id" = ${productId} FOR UPDATE OF p`;
      const product = locked[0];
      if (!product || product.status !== 'published' || product.archived_at
        || product.deleted_at || product.seller_status !== 'active') {
        throw notFound('PRODUCT_NOT_FOUND', 'المنتج غير موجود', 'Product not found');
      }
      const pendingOnProduct = await tx.productQuestion.count({
        where: { customerId: actor.userId, productId, status: 'pending' },
      });
      if (pendingOnProduct >= MAX_PENDING_PER_PRODUCT) {
        throw conflict(
          'QUESTION_PENDING_LIMIT',
          `لديك ${MAX_PENDING_PER_PRODUCT} أسئلة معلقة على هذا المنتج؛ انتظر إجابة البائع أو عدّل سؤالاً قائماً`,
          `You already have ${MAX_PENDING_PER_PRODUCT} pending questions on this product; wait for the seller or edit an existing question`,
        );
      }
      const since = new Date(now.getTime() - 24 * 60 * 60_000);
      const lastDay = await tx.productQuestion.count({
        where: { customerId: actor.userId, createdAt: { gte: since } },
      });
      if (lastDay >= MAX_QUESTIONS_PER_DAY) {
        throw bilingualError(
          HttpStatus.TOO_MANY_REQUESTS, 'QUESTION_DAILY_LIMIT',
          `حد الأسئلة اليومي ${MAX_QUESTIONS_PER_DAY} سؤالاً؛ حاول غداً`,
          `Daily question limit is ${MAX_QUESTIONS_PER_DAY}; try tomorrow`,
        );
      }
      const mine = await tx.productQuestion.findMany({
        where: {
          customerId: actor.userId, productId,
          status: { in: ['pending', 'answered', 'hidden'] },
        },
        select: { questionText: true },
      });
      const normalized = normalizedForDuplicate(questionText);
      if (mine.some((m) => normalizedForDuplicate(m.questionText) === normalized)) {
        throw conflict(
          'DUPLICATE_QUESTION',
          'سألت هذا السؤال من قبل عن هذا المنتج؛ تابع إجابته في أسئلتك',
          'You already asked this question about this product; follow it in your questions',
        );
      }
      const row = await tx.productQuestion.create({
        data: {
          id: randomUUID(), productId, sellerId: product.seller_id,
          customerId: actor.userId, questionText, status: 'pending',
          idempotencyKey: key,
          requestFingerprint: key ? fingerprint : null,
          createdAt: now, updatedAt: now,
        },
        include: questionInclude,
      });
      await this.audit(tx, {
        row, actor, action: 'question_created', fromStatus: null,
        toStatus: 'pending', now,
        metadata: { questionText },
      });
      await this.notifySeller(tx, row, {
        type: 'product_question_created',
        titleAr: `سؤال جديد قبل الشراء عن «${row.product.nameAr}» بانتظار إجابتك`,
        titleEn: `A new pre-purchase question about "${row.product.nameEn}" awaits your answer`,
        dedupeSuffix: 'created', now,
      });
      return { row, replayed: false };
    }, TX_OPTIONS);
    return this.present(saved.row, 'customer', saved.replayed);
  }

  async listMine(
    actor: AuthPrincipal, query: Record<string, string | undefined>,
  ) {
    const { page, pageSize, q } = this.pagination(query);
    const where: Prisma.ProductQuestionWhereInput = {
      customerId: actor.userId, status: { not: 'deleted' },
      ...this.searchWhere(q),
    };
    if (query.status) {
      if (!['pending', 'answered', 'hidden'].includes(query.status)) {
        throw bad('STATUS_INVALID', 'حالة السؤال غير صالحة', 'Invalid question status');
      }
      where.status = query.status;
    }
    const [rows, total, pendingCount] = await Promise.all([
      this.prisma.productQuestion.findMany({
        where, include: questionInclude, orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.productQuestion.count({ where }),
      this.prisma.productQuestion.count({
        where: { customerId: actor.userId, status: 'pending' },
      }),
    ]);
    return {
      ...this.pageResult(
        rows.map((r) => this.present(r, 'customer')), total, page, pageSize,
      ),
      pendingCount,
    };
  }

  async editQuestion(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = this.body(input, ['questionText', 'expectedVersion']);
    const questionText = this.text(dto.questionText, QUESTION_MIN, QUESTION_MAX, {
      ar: 'السؤال', en: 'Question',
    });
    const expected = this.expectedVersion(dto.expectedVersion);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockQuestion(tx, id);
      if (!row || row.customerId !== actor.userId || row.status === 'deleted') {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      if (row.status !== 'pending') {
        throw conflict(
          'QUESTION_NOT_EDITABLE',
          row.status === 'answered'
            ? 'أُجيب سؤالك فلا يُعدَّل؛ اسأل سؤالاً جديداً إن احتجت'
            : 'سؤال مخفي بقرار إدارة لا يُعدَّل حتى يُستعاد',
          row.status === 'answered'
            ? 'Your question was answered and cannot be edited; ask a new one if needed'
            : 'A question hidden by admin cannot be edited until restored',
        );
      }
      if (expected !== undefined && expected !== row.version) {
        throw conflict(
          'QUESTION_VERSION_CONFLICT',
          'تغيّر السؤال منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The question changed since you read it; refresh and retry',
        );
      }
      if (questionText === row.questionText) return { row, replayed: true };
      const mine = await tx.productQuestion.findMany({
        where: {
          customerId: actor.userId, productId: row.productId,
          status: { in: ['pending', 'answered', 'hidden'] },
          id: { not: id },
        },
        select: { questionText: true },
      });
      const normalized = normalizedForDuplicate(questionText);
      if (mine.some((m) => normalizedForDuplicate(m.questionText) === normalized)) {
        throw conflict(
          'DUPLICATE_QUESTION',
          'لديك سؤال مطابق عن هذا المنتج أصلاً',
          'You already have an identical question about this product',
        );
      }
      const updated = await tx.productQuestion.update({
        where: { id },
        data: {
          questionText, questionEditedCount: { increment: 1 },
          version: { increment: 1 }, updatedAt: now,
        },
        include: questionInclude,
      });
      await this.audit(tx, {
        row: updated, actor, action: 'question_edited',
        fromStatus: 'pending', toStatus: 'pending', now,
        metadata: { oldText: row.questionText, newText: questionText },
      });
      return { row: updated, replayed: false };
    }, TX_OPTIONS);
    return this.present(saved.row, 'customer', saved.replayed);
  }

  async deleteQuestion(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = this.body(input ?? {}, ['expectedVersion']);
    const expected = this.expectedVersion(dto.expectedVersion);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockQuestion(tx, id);
      if (!row || row.customerId !== actor.userId) {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      if (row.status === 'deleted') return { row, replayed: true };
      if (row.status !== 'pending') {
        throw conflict(
          'QUESTION_NOT_DELETABLE',
          row.status === 'answered'
            ? 'أُجيب سؤالك فلا يُحذف؛ بلّغ عنه إن كان فيه ما يخالف'
            : 'سؤال مخفي بقرار إدارة لا يُحذف من العميل',
          row.status === 'answered'
            ? 'Your question was answered and cannot be deleted; report it if it breaks the rules'
            : 'A question hidden by admin cannot be deleted by the customer',
        );
      }
      if (expected !== undefined && expected !== row.version) {
        throw conflict(
          'QUESTION_VERSION_CONFLICT',
          'تغيّر السؤال منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The question changed since you read it; refresh and retry',
        );
      }
      const updated = await tx.productQuestion.update({
        where: { id },
        data: {
          status: 'deleted', deletedAt: now,
          version: { increment: 1 }, updatedAt: now,
        },
        include: questionInclude,
      });
      await this.audit(tx, {
        row: updated, actor, action: 'question_deleted',
        fromStatus: 'pending', toStatus: 'deleted', now,
        metadata: { questionText: row.questionText },
      });
      return { row: updated, replayed: false };
    }, TX_OPTIONS);
    return this.present(saved.row, 'customer', saved.replayed);
  }

  /**
   * الدفعة 113: حذف كل أسئلة العميل المعلقة قبل
   * الإجابة دفعة واحدة. فحص الكود: حذف سؤال
   * معلّق واحد (56) قائم، وحذف كل المعلقة غائب،
   * فبُني. العميل وحده لأسئلته بجسم صارم فارغ؛
   * المعلقة وحدها تُحذف منطقياً (deleted كما
   * الواحد) والمجابة والمخفية بقرار إدارة
   * والمحذوفة أصلاً لا تُمسّ، وفراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ،
   * وحذف فعلي بتدقيق question_deleted لكل سؤال
   * بعلامة bulk وعدّاد الكل فقط وبلا نص سؤال.
   * قفل إنشاءات العميل نفسه (pq-customer كما
   * الإنشاء) يسلسل مع إنشاء متزامن، وقفل صفوف
   * المعلقة مرتبة بالتسلسل يسلسل مع إجابة
   * بائع/تعديل/حذف واحد/إخفاء إدارة: سباق
   * إجابة وحذف كل محسوم بترتيب الأقفال فإما
   * أُجيب وبقي أو حُذف ورفضت الإجابة، بلا
   * حالة وسطى. فشل منتصف المعاملة rollback
   * للحذف وتدقيقه معاً.
   */
  async deleteAllPendingQuestions(actor: AuthPrincipal, input: unknown) {
    this.body(input ?? {}, []);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'pq-customer:' + actor.userId}))`;
      const rows = await tx.$queryRaw<Array<{
        id: string; product_id: string; seller_id: string;
      }>>`
        SELECT "id", "product_id", "seller_id"
        FROM "product_questions"
        WHERE "customer_id" = ${actor.userId}
          AND "status" = 'pending'
        ORDER BY "seq" ASC FOR UPDATE`;
      if (rows.length === 0) {
        return {
          deletedCount: 0, pendingCount: 0,
          alreadyApplied: true,
        };
      }
      const deleted = await tx.productQuestion.updateMany({
        where: {
          id: { in: rows.map((r) => r.id) },
          customerId: actor.userId, status: 'pending',
        },
        data: {
          status: 'deleted', deletedAt: now,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await tx.productQuestionAuditLog.createMany({
        data: rows.map((row) => ({
          id: randomUUID(), questionId: row.id,
          productId: row.product_id, sellerId: row.seller_id,
          action: 'question_deleted',
          actorUserId: actor.userId, actorRole: actor.role,
          fromStatus: 'pending', toStatus: 'deleted',
          metadata: { bulk: true, deletedCount: deleted.count },
          at: now,
        })),
      });
      return {
        deletedCount: deleted.count, pendingCount: 0,
        alreadyApplied: false,
      };
    }, TX_OPTIONS);
  }

  // ---------- بائع ----------

  private async sellerIdOf(actor: AuthPrincipal): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: actor.userId },
      select: { role: true, sellerId: true, accountStatus: true },
    });
    if (!user || user.role !== 'seller' || !user.sellerId
      || user.accountStatus !== 'active') {
      throw forbidden(
        'SELLER_STORE_NOT_LINKED',
        'حسابك غير مرتبط بمتجر بائع نشط',
        'Your account is not linked to an active seller store',
      );
    }
    return user.sellerId;
  }

  async listSeller(
    actor: AuthPrincipal, query: Record<string, string | undefined>,
  ) {
    const sellerId = await this.sellerIdOf(actor);
    const { page, pageSize, q } = this.pagination(query);
    const where: Prisma.ProductQuestionWhereInput = {
      sellerId, status: { not: 'deleted' }, ...this.searchWhere(q),
    };
    if (query.status) {
      if (!['pending', 'answered', 'hidden'].includes(query.status)) {
        throw bad('STATUS_INVALID', 'حالة السؤال غير صالحة', 'Invalid question status');
      }
      where.status = query.status;
    }
    if (query.productId) where.productId = query.productId;
    const [rows, total, pendingCount, answeredCount] = await Promise.all([
      this.prisma.productQuestion.findMany({
        where, include: questionInclude,
        orderBy: [{ status: 'asc' }, { seq: 'desc' }],
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.productQuestion.count({ where }),
      this.prisma.productQuestion.count({
        where: { sellerId, status: 'pending' },
      }),
      this.prisma.productQuestion.count({
        where: { sellerId, status: 'answered' },
      }),
    ]);
    return {
      ...this.pageResult(
        rows.map((r) => this.present(r, 'seller')), total, page, pageSize,
      ),
      pendingCount, answeredCount,
      limits: { answerMin: ANSWER_MIN, answerMax: ANSWER_MAX },
    };
  }

  async answer(actor: AuthPrincipal, id: string, input: unknown) {
    return this.writeAnswer(actor, id, input, false);
  }

  async editAnswer(actor: AuthPrincipal, id: string, input: unknown) {
    return this.writeAnswer(actor, id, input, true);
  }

  private async writeAnswer(
    actor: AuthPrincipal, id: string, input: unknown, edit: boolean,
  ) {
    const sellerId = await this.sellerIdOf(actor);
    const dto = this.body(input, ['answerText', 'expectedVersion', 'idempotencyKey']);
    const answerText = this.text(dto.answerText, ANSWER_MIN, ANSWER_MAX, {
      ar: 'الإجابة', en: 'Answer',
    });
    const expected = this.expectedVersion(dto.expectedVersion);
    const key = this.idempotencyKey(dto.idempotencyKey);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ edit, answerText })).digest('hex');
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockQuestion(tx, id);
      // عزل: سؤال منتج بائع آخر غير موجود لهذا البائع (404).
      if (!row || row.sellerId !== sellerId || row.status === 'deleted') {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      // إعادة إرسال بنفس المفتاح والنص: نتيجة واحدة بلا أثر ثانٍ،
      // حتى لو سبقها التزام إجابة/تعديل متزامن.
      if (key && row.answerIdempotencyKey === key) {
        if (row.answerFingerprint !== fingerprint) {
          throw conflict(
            'IDEMPOTENCY_KEY_REUSED',
            'مفتاح عدم التكرار مستخدم لإجابة مختلفة',
            'Idempotency key already used for a different answer',
          );
        }
        return { row, replayed: true };
      }
      if (row.status === 'hidden') {
        throw conflict(
          'QUESTION_HIDDEN',
          'السؤال مخفي بقرار إدارة فلا يُجاب ولا تُعدَّل إجابته حتى يُستعاد',
          'The question is hidden by admin and cannot be answered or edited until restored',
        );
      }
      if (!edit && row.status === 'answered') {
        throw conflict(
          'QUESTION_ALREADY_ANSWERED',
          'أجبت هذا السؤال أصلاً؛ عدّل إجابتك بدل إجابة ثانية',
          'You already answered this question; edit your answer instead',
        );
      }
      if (edit && row.status !== 'answered') {
        throw conflict(
          'QUESTION_NOT_ANSWERED',
          'لا إجابة بعد لتعديلها؛ أجب السؤال أولاً',
          'There is no answer to edit yet; answer the question first',
        );
      }
      if (expected !== undefined && expected !== row.version) {
        throw conflict(
          'QUESTION_VERSION_CONFLICT',
          'تغيّر السؤال منذ قراءته (ربما أجاب حساب متجرك من جهاز آخر)؛ حدّث الصفحة ثم حاول من جديد',
          'The question changed since you read it; refresh and retry',
        );
      }
      if (edit && answerText === row.answerText) return { row, replayed: true };
      // منتج أرشف/حذف/أوقف أو بائع أوقف بعد السؤال: لا إجابة
      // جديدة ولا تعديل، والسؤال مخفي من العام أصلاً بحال المنتج.
      if (!productIsPublic(row)) {
        throw conflict(
          'PRODUCT_NOT_ANSWERABLE',
          'المنتج غير منشور حالياً (مؤرشف/محذوف/موقوف أو المتجر موقوف) فلا تُضاف إجابة جديدة',
          'The product is not currently published (archived, deleted, suspended, or the store is suspended), so no new answer can be added',
        );
      }
      const updated = await tx.productQuestion.update({
        where: { id },
        data: edit
          ? {
              answerText, answerEditedCount: { increment: 1 },
              answerIdempotencyKey: key ?? row.answerIdempotencyKey,
              answerFingerprint: key ? fingerprint : row.answerFingerprint,
              version: { increment: 1 }, updatedAt: now,
            }
          : {
              status: 'answered', answerText,
              answeredByUserId: actor.userId, answeredAt: now,
              answerIdempotencyKey: key,
              answerFingerprint: key ? fingerprint : null,
              version: { increment: 1 }, updatedAt: now,
            },
        include: questionInclude,
      });
      await this.audit(tx, {
        row: updated, actor,
        action: edit ? 'answer_edited' : 'answer_created',
        fromStatus: row.status, toStatus: 'answered', now,
        metadata: edit
          ? { oldText: row.answerText, newText: answerText }
          : { answerText },
      });
      await this.notifyCustomer(tx, updated, {
        type: edit ? 'product_question_answer_edited' : 'product_question_answered',
        titleAr: edit
          ? `عدّل البائع إجابته عن سؤالك حول «${updated.product.nameAr}»`
          : `أجاب البائع عن سؤالك حول «${updated.product.nameAr}»`,
        titleEn: edit
          ? `The seller edited their answer to your question about "${updated.product.nameEn}"`
          : `The seller answered your question about "${updated.product.nameEn}"`,
        dedupeSuffix: `${edit ? 'answer-edited' : 'answered'}-v${updated.version}`,
        now,
      });
      return { row: updated, replayed: false };
    }, TX_OPTIONS);
    return this.present(saved.row, 'seller', saved.replayed);
  }

  /**
   * الدفعة 93: حذف بائع المنتج لإجابته على سؤال منتج.
   * القائم إجابة/تعديل (56) بلا حذف. بائع المنتج وحده
   * (غيره 404، أدوار خاطئة 403 بالمتحكم)، حذف بلا
   * إجابة قائمة عدم تكرار alreadyApplied بلا أثر،
   * وسؤال محذوف 409 ومخفي بإجابة 409 حتى يُستعاد،
   * وبائع موقوف لا يحذف، وتغيير فعلي بإصدار تفاؤلي
   * مطلوب وتدقيق answer_deleted بالنص المحذوف
   * وإشعار داخلي للعميل بلا نص محذوف. بعد الحذف
   * يعود السؤال معلّقاً وإجابة جديدة ممكنة بعدّاد
   * تعديل صفر. قفل صف السؤال يسلسل الحذف مع
   * الإجابة/التعديل وإخفاء الإدارة، وفشل منتصف
   * المعاملة rollback للحذف وتدقيقه وإشعاره.
   */
  async deleteAnswer(actor: AuthPrincipal, id: string, input: unknown) {
    const sellerId = await this.sellerIdOf(actor);
    const dto = this.body(
      input === undefined || input === null ? {} : input,
      ['expectedVersion']);
    const expected = this.expectedVersion(dto.expectedVersion);
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockQuestion(tx, id);
      if (!row || row.sellerId !== sellerId) {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      if (row.status === 'deleted') {
        throw conflict('QUESTION_DELETED',
          'السؤال محذوف فلا إجابة تُحذف منه',
          'The question is deleted, so no answer can be deleted from it');
      }
      if (row.answerText === null) {
        return { row, alreadyApplied: true };
      }
      if (row.status === 'hidden') {
        throw conflict('QUESTION_HIDDEN',
          'السؤال مخفي بقرار إدارة فلا تُحذف إجابته حتى يُستعاد',
          'The question is hidden by admin and its answer cannot be deleted until restored');
      }
      if (row.seller.status !== 'active') {
        throw forbidden('SELLER_SUSPENDED',
          'متجرك موقوف فلا حذف لإجابات أسئلة المنتجات؛ تواصل مع الإدارة',
          'Your store is suspended; answer deletion is blocked');
      }
      if (expected !== row.version) {
        throw conflict('QUESTION_VERSION_CONFLICT',
          'تغيّر السؤال منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The question changed since you read it; refresh and retry');
      }
      const updated = await tx.productQuestion.update({
        where: { id },
        data: {
          status: 'pending', answerText: null,
          answeredByUserId: null, answeredAt: null,
          answerEditedCount: 0,
          answerDeletedCount: { increment: 1 },
          answerLastDeletedAt: now,
          answerIdempotencyKey: null, answerFingerprint: null,
          version: { increment: 1 }, updatedAt: now,
        },
        include: questionInclude,
      });
      await this.audit(tx, {
        row: updated, actor, action: 'answer_deleted',
        fromStatus: row.status, toStatus: 'pending', now,
        metadata: {
          deletedAnswerText: row.answerText,
          deletedAnswerEditedCount: row.answerEditedCount,
          answerDeletedCount: updated.answerDeletedCount,
        },
      });
      await this.notifyCustomer(tx, updated, {
        type: 'product_question_answer_deleted',
        titleAr: `حذف البائع إجابته عن سؤالك حول «${updated.product.nameAr}»`,
        titleEn: `The seller deleted their answer to your question about "${updated.product.nameEn}"`,
        dedupeSuffix: `answer-deleted-v${updated.version}`,
        now,
      });
      return { row: updated, alreadyApplied: false };
    }, TX_OPTIONS);
    return {
      ...this.present(outcome.row, 'seller'),
      alreadyApplied: outcome.alreadyApplied,
    };
  }

  /**
   * الدفعة 134: حذف البائع النشط كل إجاباته على
   * أسئلة منتجاته المجابة دفعة واحدة بسبب موثق.
   * فحص الكود: إجابة/تعديل (56) وحذف إجابة
   * واحدة (93) وحذف العميل أسئلته المعلقة
   * (113) قائمة، وحذف كل الإجابات غائب فبُني.
   * جسم صارم {reason} إلزامي، والمجاب وحده
   * يعود معلّقاً كما الحذف الواحد، والمخفي
   * بإخفاء إدارة يُتخطى صراحة بلا مساس حتى
   * يُستعاد، وأسئلة بائع آخر والمعلقة
   * والمحذوفة لا تُمسّ. تدقيق لكل سؤال
   * بالسبب وعدّادات فقط بلا نص محذوف،
   * وإشعار داخلي لكل عميل بلا نص، وفراغ
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ.
   * قفل حذف-الكل وقفل صفوف الأسئلة مرتبة
   * بالمعرّف يسلسلان التزامن، وفشل منتصف
   * المعاملة rollback للحذف وتدقيقه وإشعاره.
   */
  async deleteAllAnswers(actor: AuthPrincipal, input: unknown) {
    const sellerId = await this.sellerIdOf(actor);
    const dto = this.body(
      input === undefined || input === null ? {} : input, ['reason']);
    const reason = this.text(dto.reason, 3, 500,
      { ar: 'سبب الحذف الجماعي', en: 'Bulk deletion reason' });
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-answers-delete-all:' + sellerId}))`;
      await tx.$queryRaw`
        SELECT "id" FROM "sellers" WHERE "id" = ${sellerId} FOR UPDATE`;
      const seller = await tx.seller.findUnique({
        where: { id: sellerId }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw forbidden('SELLER_SUSPENDED',
          'متجرك موقوف فلا حذف جماعي لإجابات أسئلة المنتجات؛ تواصل مع الإدارة',
          'Your store is suspended; bulk answer deletion is blocked');
      }
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "product_questions"
        WHERE "seller_id" = ${sellerId}
          AND "answer_text" IS NOT NULL
        ORDER BY "id" ASC FOR UPDATE`;
      const ids = locked.map((r) => r.id);
      const rows = ids.length ? await tx.productQuestion.findMany({
        where: { id: { in: ids } }, orderBy: { id: 'asc' },
        include: questionInclude,
      }) : [];
      const items: { questionId: string; outcome: string }[] = [];
      let deletedCount = 0; let skippedHiddenCount = 0;
      let skippedDeletedCount = 0;
      for (const row of rows) {
        if (row.status === 'hidden') {
          skippedHiddenCount += 1;
          items.push({ questionId: row.id, outcome: 'skipped_hidden' });
          continue;
        }
        if (row.status !== 'answered') {
          skippedDeletedCount += 1;
          items.push({ questionId: row.id, outcome: 'skipped_deleted' });
          continue;
        }
        const updated = await tx.productQuestion.update({
          where: { id: row.id },
          data: {
            status: 'pending', answerText: null,
            answeredByUserId: null, answeredAt: null,
            answerEditedCount: 0,
            answerDeletedCount: { increment: 1 },
            answerLastDeletedAt: now,
            answerIdempotencyKey: null, answerFingerprint: null,
            version: { increment: 1 }, updatedAt: now,
          },
          include: questionInclude,
        });
        await this.audit(tx, {
          row: updated, actor, action: 'answers_deleted_all',
          fromStatus: row.status, toStatus: 'pending', reason, now,
          metadata: {
            deletedAnswerEditedCount: row.answerEditedCount,
            answerDeletedCount: updated.answerDeletedCount,
            bulk: true,
          },
        });
        await this.notifyCustomer(tx, updated, {
          type: 'product_question_answer_deleted',
          titleAr: `حذف البائع إجابته عن سؤالك حول «${updated.product.nameAr}»`,
          titleEn: `The seller deleted their answer to your question about "${updated.product.nameEn}"`,
          dedupeSuffix: `answer-deleted-v${updated.version}`,
          now,
        });
        deletedCount += 1;
        items.push({ questionId: row.id, outcome: 'deleted' });
      }
      return {
        totalCount: rows.length, deletedCount, skippedHiddenCount,
        skippedDeletedCount, items,
        alreadyApplied: deletedCount === 0,
      };
    }, TX_OPTIONS);
  }

  // ---------- بلاغ ----------

  async report(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = this.body(input, ['category', 'details']);
    if (!(REPORT_CATEGORIES as readonly string[]).includes(dto.category as string)) {
      throw bad(
        'REPORT_CATEGORY_INVALID', 'فئة البلاغ غير صالحة', 'Invalid report category',
      );
    }
    const category = dto.category as string;
    const details = this.text(
      dto.details, REPORT_DETAILS_MIN, REPORT_DETAILS_MAX,
      { ar: 'تفاصيل البلاغ', en: 'Report details' },
    );
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockQuestion(tx, id);
      if (!row || row.status === 'deleted') {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      // عميل يبلّغ عن سؤال مجاب عام أو سؤاله؛ بائع عن أسئلة
      // منتجاته فقط. غير ذلك 404 بلا كشف وجود.
      const sellerId = actor.role === 'seller'
        ? (await tx.user.findUnique({
            where: { id: actor.userId }, select: { sellerId: true },
          }))?.sellerId
        : undefined;
      const visible = actor.role === 'customer'
        ? row.customerId === actor.userId
          || (row.status === 'answered' && productIsPublic(row))
        : actor.role === 'seller' && !!sellerId && row.sellerId === sellerId;
      if (!visible) {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      const existing = await tx.productQuestionReport.findUnique({
        where: {
          questionId_reporterUserId: { questionId: id, reporterUserId: actor.userId },
        },
      });
      if (existing) {
        throw conflict(
          'QUESTION_ALREADY_REPORTED',
          'بلّغت عن هذا السؤال من قبل وبلاغك قيد المتابعة',
          'You already reported this question',
        );
      }
      const report = await tx.productQuestionReport.create({
        data: {
          id: randomUUID(), questionId: id, reporterUserId: actor.userId,
          reporterRole: actor.role, category, details, status: 'open',
          createdAt: now, updatedAt: now,
        },
      });
      await this.audit(tx, {
        row, actor, action: 'question_reported',
        fromStatus: row.status, toStatus: row.status, reason: details, now,
        metadata: { reportId: report.id, category },
      });
      await this.notifyAdmins(tx, row, {
        type: 'product_question_reported',
        titleAr: 'بلاغ جديد عن سؤال منتج يحتاج مراجعة إدارة',
        titleEn: 'A new product question report needs admin attention',
        dedupeSuffix: `reported-${report.id}`, now,
      });
      return report;
    }, TX_OPTIONS);
    return {
      id: saved.id, questionId: saved.questionId, category: saved.category,
      status: saved.status, createdAt: saved.createdAt.toISOString(),
    };
  }

  // ---------- إدارة ----------

  async listAdmin(query: Record<string, string | undefined>) {
    const { page, pageSize, q } = this.pagination(query);
    const where: Prisma.ProductQuestionWhereInput = { ...this.searchWhere(q) };
    if (query.status) {
      if (!['pending', 'answered', 'hidden', 'deleted'].includes(query.status)) {
        throw bad('STATUS_INVALID', 'حالة السؤال غير صالحة', 'Invalid question status');
      }
      where.status = query.status;
    }
    if (query.productId) where.productId = query.productId;
    if (query.sellerId) where.sellerId = query.sellerId;
    if (query.reported === 'true') {
      where.reports = { some: { status: 'open' } };
    }
    const [rows, total, pendingCount, hiddenCount, openReports] =
      await Promise.all([
        this.prisma.productQuestion.findMany({
          where, include: questionInclude, orderBy: { seq: 'desc' },
          skip: (page - 1) * pageSize, take: pageSize,
        }),
        this.prisma.productQuestion.count({ where }),
        this.prisma.productQuestion.count({ where: { status: 'pending' } }),
        this.prisma.productQuestion.count({ where: { status: 'hidden' } }),
        this.prisma.productQuestionReport.count({ where: { status: 'open' } }),
      ]);
    return {
      ...this.pageResult(
        rows.map((r) => this.present(r, 'admin')), total, page, pageSize,
      ),
      pendingCount, hiddenCount, openReports,
    };
  }

  async hide(actor: AuthPrincipal, id: string, input: unknown) {
    return this.setVisibility(actor, id, input, true);
  }

  async restore(actor: AuthPrincipal, id: string, input: unknown) {
    return this.setVisibility(actor, id, input, false);
  }

  private async setVisibility(
    actor: AuthPrincipal, id: string, input: unknown, hide: boolean,
  ) {
    const dto = this.body(input, ['reason', 'expectedVersion']);
    const reason = this.text(
      dto.reason, MODERATION_REASON_MIN, MODERATION_REASON_MAX,
      { ar: 'سبب القرار', en: 'Decision reason' },
    );
    const expected = this.expectedVersion(dto.expectedVersion);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockQuestion(tx, id);
      if (!row) {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      if (row.status === 'deleted') {
        throw conflict(
          'QUESTION_DELETED',
          'سؤال محذوف من صاحبه لا يُخفى ولا يُستعاد',
          'A question deleted by its owner cannot be hidden or restored',
        );
      }
      if (hide && row.status === 'hidden') {
        throw conflict(
          'QUESTION_ALREADY_HIDDEN', 'السؤال مخفي أصلاً', 'Question is already hidden',
        );
      }
      if (!hide && row.status !== 'hidden') {
        throw conflict(
          'QUESTION_NOT_HIDDEN', 'السؤال غير مخفي أصلاً', 'Question is not hidden',
        );
      }
      if (expected !== undefined && expected !== row.version) {
        throw conflict(
          'QUESTION_VERSION_CONFLICT',
          'تغيّر السؤال منذ قراءته؛ حدّث الصفحة ثم حاول من جديد',
          'The question changed since you read it; refresh and retry',
        );
      }
      const target = hide
        ? 'hidden'
        : (row.hiddenFromStatus === 'answered' ? 'answered' : 'pending');
      const updated = await tx.productQuestion.update({
        where: { id },
        data: hide
          ? {
              status: 'hidden', hiddenByUserId: actor.userId,
              hiddenReason: reason, hiddenAt: now,
              hiddenFromStatus: row.status,
              version: { increment: 1 }, updatedAt: now,
            }
          : {
              status: target, hiddenByUserId: null, hiddenReason: null,
              hiddenAt: null, hiddenFromStatus: null,
              version: { increment: 1 }, updatedAt: now,
            },
        include: questionInclude,
      });
      await this.audit(tx, {
        row: updated, actor,
        action: hide ? 'question_hidden' : 'question_restored',
        fromStatus: row.status, toStatus: target, reason, now,
      });
      const notice = {
        type: hide ? 'product_question_hidden' : 'product_question_restored',
        titleAr: hide
          ? `أخفت الإدارة سؤالاً عن «${updated.product.nameAr}» بسبب موثق`
          : `استعادت الإدارة سؤالاً عن «${updated.product.nameAr}»`,
        titleEn: hide
          ? `Admin hid a question about "${updated.product.nameEn}" with a documented reason`
          : `Admin restored a question about "${updated.product.nameEn}"`,
        dedupeSuffix: `${hide ? 'hidden' : 'restored'}-v${updated.version}`,
        now,
      };
      await this.notifyCustomer(tx, updated, notice);
      await this.notifySeller(tx, updated, notice);
      return updated;
    }, TX_OPTIONS);
    return this.present(saved, 'admin');
  }

  async listAdminReports(query: Record<string, string | undefined>) {
    const { page, pageSize } = this.pagination(query);
    const where: Prisma.ProductQuestionReportWhereInput = {};
    if (query.status) {
      if (!['open', 'actioned', 'dismissed'].includes(query.status)) {
        throw bad('STATUS_INVALID', 'حالة البلاغ غير صالحة', 'Invalid report status');
      }
      where.status = query.status;
    }
    const [rows, total] = await Promise.all([
      this.prisma.productQuestionReport.findMany({
        where,
        include: { question: { include: questionInclude } },
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      this.prisma.productQuestionReport.count({ where }),
    ]);
    return this.pageResult(rows.map((r) => ({
      id: r.id, category: r.category, details: r.details, status: r.status,
      reporterRole: r.reporterRole,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionReason: r.decisionReason,
      question: this.present(r.question, 'admin'),
      createdAt: r.createdAt.toISOString(),
    })), total, page, pageSize);
  }

  async decideReport(
    actor: AuthPrincipal, id: string, input: unknown, actioned: boolean,
  ) {
    const dto = this.body(input, ['reason']);
    const reason = this.text(
      dto.reason, MODERATION_REASON_MIN, MODERATION_REASON_MAX,
      { ar: 'سبب القرار', en: 'Decision reason' },
    );
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "product_question_reports"
        WHERE "id" = ${id} FOR UPDATE`;
      const report = await tx.productQuestionReport.findUnique({
        where: { id },
      });
      if (!report) {
        throw notFound('REPORT_NOT_FOUND', 'البلاغ غير موجود', 'Report not found');
      }
      if (report.status !== 'open') {
        throw conflict(
          'REPORT_ALREADY_DECIDED',
          'حُسم هذا البلاغ من قبل', 'Report already decided',
        );
      }
      const row = await this.lockQuestion(tx, report.questionId);
      if (!row) {
        throw notFound('QUESTION_NOT_FOUND', 'السؤال غير موجود', 'Question not found');
      }
      const updatedReport = await tx.productQuestionReport.update({
        where: { id },
        data: {
          status: actioned ? 'actioned' : 'dismissed',
          decidedByUserId: actor.userId, decidedAt: now,
          decisionReason: reason, updatedAt: now,
        },
      });
      await this.audit(tx, {
        row, actor,
        action: actioned ? 'report_actioned' : 'report_dismissed',
        fromStatus: row.status, toStatus: row.status, reason, now,
        metadata: { reportId: id, category: report.category },
      });
      let question = row;
      if (actioned && (row.status === 'pending' || row.status === 'answered')) {
        question = await tx.productQuestion.update({
          where: { id: row.id },
          data: {
            status: 'hidden', hiddenByUserId: actor.userId,
            hiddenReason: reason, hiddenAt: now,
            hiddenFromStatus: row.status,
            version: { increment: 1 }, updatedAt: now,
          },
          include: questionInclude,
        });
        await this.audit(tx, {
          row: question, actor, action: 'question_hidden',
          fromStatus: row.status, toStatus: 'hidden', reason, now,
          metadata: { reportId: id },
        });
        const notice = {
          type: 'product_question_hidden',
          titleAr: `أخفت الإدارة سؤالاً عن «${question.product.nameAr}» بعد بلاغ وبسبب موثق`,
          titleEn: `Admin hid a question about "${question.product.nameEn}" after a report, with a documented reason`,
          dedupeSuffix: `hidden-v${question.version}`, now,
        };
        await this.notifyCustomer(tx, question, notice);
        await this.notifySeller(tx, question, notice);
      }
      return { report: updatedReport, question };
    }, TX_OPTIONS);
    return {
      id: saved.report.id, questionId: saved.report.questionId,
      category: saved.report.category, status: saved.report.status,
      decisionReason: saved.report.decisionReason,
      decidedAt: saved.report.decidedAt?.toISOString() ?? null,
      question: this.present(saved.question, 'admin'),
      createdAt: saved.report.createdAt.toISOString(),
    };
  }

  // ---------- بنية داخلية ----------

  /** قفل صف السؤال ثم قراءته بعلاقاته داخل المعاملة نفسها. */
  private async lockQuestion(
    tx: Prisma.TransactionClient, id: string,
  ): Promise<QuestionRow | null> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "product_questions" WHERE "id" = ${id} FOR UPDATE`;
    if (locked.length === 0) return null;
    return tx.productQuestion.findUniqueOrThrow({
      where: { id }, include: questionInclude,
    });
  }

  private async audit(
    tx: Prisma.TransactionClient,
    input: {
      row: QuestionRow; actor: AuthPrincipal; action: string;
      fromStatus: string | null; toStatus: string | null;
      reason?: string; metadata?: Record<string, unknown>; now: Date;
    },
  ): Promise<void> {
    await tx.productQuestionAuditLog.create({
      data: {
        id: randomUUID(), questionId: input.row.id,
        productId: input.row.productId, sellerId: input.row.sellerId,
        action: input.action, actorUserId: input.actor.userId,
        actorRole: input.actor.role, fromStatus: input.fromStatus,
        toStatus: input.toStatus, reason: input.reason ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        at: input.now,
      },
    });
  }

  private async enqueue(
    tx: Prisma.TransactionClient,
    row: QuestionRow,
    recipients: Array<{ userId: string; role: string; linkPath: string }>,
    notice: {
      type: string; titleAr: string; titleEn: string;
      dedupeSuffix: string; now: Date;
    },
  ): Promise<void> {
    if (recipients.length === 0) return;
    await tx.outboxEvent.createMany({
      data: recipients.map(({ userId, role, linkPath }) => {
        const dedupeKey =
          `outbox:${notice.type}:${row.id}:${notice.dedupeSuffix}:${userId}`;
        return {
          id: randomUUID(), aggregateType: 'product_question',
          aggregateId: row.id, eventType: notice.type,
          recipientUserId: userId, recipientRole: role, dedupeKey,
          payload: {
            id: randomUUID(), userId, role, type: notice.type,
            titleAr: notice.titleAr, titleEn: notice.titleEn,
            channel: 'in_app', fcmStatus: 'not_configured',
            linkPath, entityType: 'product_question', entityId: row.id,
            dedupeKey, createdAt: notice.now.toISOString(),
          },
          status: 'pending', attempts: 0, availableAt: notice.now,
          createdAt: notice.now, updatedAt: notice.now,
        };
      }),
      skipDuplicates: true,
    });
  }

  private async notifySeller(
    tx: Prisma.TransactionClient, row: QuestionRow,
    notice: {
      type: string; titleAr: string; titleEn: string;
      dedupeSuffix: string; now: Date;
    },
  ): Promise<void> {
    const users = await tx.user.findMany({
      where: { role: 'seller', sellerId: row.sellerId },
      select: { id: true },
    });
    await this.enqueue(tx, row, users.map((u) => ({
      userId: u.id, role: 'seller', linkPath: '/product-questions',
    })), notice);
  }

  private async notifyCustomer(
    tx: Prisma.TransactionClient, row: QuestionRow,
    notice: {
      type: string; titleAr: string; titleEn: string;
      dedupeSuffix: string; now: Date;
    },
  ): Promise<void> {
    await this.enqueue(tx, row, [{
      userId: row.customerId, role: 'customer', linkPath: '/product-questions',
    }], notice);
  }

  private async notifyAdmins(
    tx: Prisma.TransactionClient, row: QuestionRow,
    notice: {
      type: string; titleAr: string; titleEn: string;
      dedupeSuffix: string; now: Date;
    },
  ): Promise<void> {
    const users = await tx.user.findMany({
      where: { role: 'admin' }, select: { id: true },
    });
    await this.enqueue(tx, row, users.map((u) => ({
      userId: u.id, role: 'admin', linkPath: '/product-questions',
    })), notice);
  }
}
