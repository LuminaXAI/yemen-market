import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { hasPermission } from '../auth/permissions';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 40: تهيئة بائع وسائق وتدريب تشغيلي.
 *
 * مسار لكل دور بخطوات مرتبة ومستندات وصفية فقط (نوع/وصف/حالة/
 * مرجع خارجي غير حساس — بلا ملفات وبلا أرقام هوية/جواز/رخصة
 * تُرفض خادمياً)، دروس عربية قصيرة، اختبار قصير بدرجة نجاح
 * معلنة ومحاولات محدودة مسجلة بلا كشف إجابات صحيحة، اعتماد/
 * رفض إدارة بسبب موثق وإعادة تقديم، وشهادة داخلية عند الإكمال
 * موسومة تجريبي إن كان الحساب تجريبياً (ليست شهادة رسمية).
 * المحتوى المزروع تجريبي موسوم، والتهيئة ليست شرط تفعيل بعد
 * (قرار شهاب)، وقائمة إطلاق صنعاء تبقى 0/13.
 */

type Tx = Prisma.TransactionClient;
type OnboardingRole = 'seller' | 'driver';
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
const STATUSES = [
  'not_started', 'in_progress', 'submitted', 'approved',
  'resubmission_required', 'completed',
];
/** حقول حساسة ممنوعة صراحة في أي جسم تهيئة (لا هوية/ملفات). */
const SENSITIVE_KEYS = new Set([
  'nationalid', 'national_id', 'idnumber', 'id_number', 'identitynumber',
  'passport', 'passportnumber', 'passport_number', 'licensenumber',
  'license_number', 'drivinglicensenumber', 'documentnumber',
  'document_number', 'registrationnumber', 'taxnumber', 'file',
  'files', 'fileurl', 'file_url', 'image', 'imageurl', 'attachment',
  'attachments', 'upload', 'photo', 'scan', 'documentfile',
]);

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}
function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}
function rejectUnknown(dto: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(dto)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      throw bad(
        'SENSITIVE_FIELD_NOT_ALLOWED',
        'لا تُقبل أرقام هوية/جواز/رخصة ولا ملفات في التهيئة؛ مستندات وصفية فقط',
        'Identity/passport/license numbers and files are not accepted; descriptive documents only',
      );
    }
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function rejectUnknownQuery(
  query: Record<string, unknown>, allowed: string[],
): void {
  for (const key of Object.keys(query)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FILTER', `فلتر غير معروف: ${key}`, `Unknown filter: ${key}`);
    }
  }
}
function reqReason(dto: Record<string, unknown>, min = 3): string {
  const value = dto.reason;
  if (typeof value !== 'string' || value.trim().length < min
    || value.trim().length > 500) {
    throw bad(
      'REASON_REQUIRED',
      `سبب موثق مطلوب (${min}–500 حرف)`,
      `A documented reason is required (${min}-500 chars)`,
    );
  }
  return value.trim();
}
function reqVersion(dto: Record<string, unknown>): number {
  const value = dto.version;
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw bad(
      'VERSION_REQUIRED',
      'إصدار تفاؤلي صحيح مطلوب (version)',
      'A valid optimistic version is required',
    );
  }
  return value as number;
}
function reqIdempotencyKey(dto: Record<string, unknown>): string {
  const value = dto.idempotencyKey;
  if (typeof value !== 'string' || !IDEMPOTENCY_PATTERN.test(value)) {
    throw bad(
      'IDEMPOTENCY_KEY_REQUIRED',
      'مفتاح عدم تكرار صالح مطلوب (8–128 حرفاً)',
      'A valid idempotency key is required (8-128 chars)',
    );
  }
  return value;
}
/** نص وصفي آمن: لا سلسلة أرقام طويلة (رقم هوية/رخصة) ولا روابط ملفات. */
function descriptiveText(
  value: unknown, field: string, min: number, max: number,
): string {
  if (typeof value !== 'string' || value.trim().length < min
    || value.trim().length > max) {
    throw bad(
      'INVALID_DESCRIPTIVE_TEXT',
      `حقل ${field} نص وصفي بين ${min} و${max} حرفاً`,
      `${field} must be descriptive text of ${min}-${max} chars`,
    );
  }
  const text = value.trim();
  if (/\d{7,}/.test(text.replace(/[\s-]/g, ''))
    || /data:|https?:\/\//i.test(text)) {
    throw bad(
      'SENSITIVE_CONTENT_NOT_ALLOWED',
      'لا تكتب رقم هوية/جواز/رخصة ولا رابط ملف؛ وصف نصي ومرجع غير حساس فقط',
      'Do not include identity/passport/license numbers or file links; descriptive text only',
    );
  }
  return text;
}
function pageParams(query: Record<string, unknown>) {
  const page = Number(query.page ?? 1);
  const pageSize = Number(query.pageSize ?? 20);
  if (!Number.isInteger(page) || page < 1 || page > 100_000
    || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw bad('INVALID_PAGINATION', 'ترقيم الصفحات غير صالح', 'Invalid pagination');
  }
  return { page, pageSize };
}
function scopeFilter(value: unknown): 'all' | 'demo' | 'real' {
  if (value === undefined || value === '' || value === 'all') return 'all';
  if (value === 'demo' || value === 'real') return value;
  throw bad(
    'INVALID_SCOPE_FILTER',
    'نطاق الفلتر: all أو demo أو real فقط',
    'Scope filter must be all, demo, or real',
  );
}
function maskPhone(phone: string): string {
  return phone.length > 8 ? `${phone.slice(0, 6)}*****${phone.slice(-2)}` : '*****';
}
function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === 'P2002';
}

const STATUS_LABELS: Record<string, { ar: string; en: string }> = {
  not_started: { ar: 'لم تبدأ بعد', en: 'Not started' },
  in_progress: { ar: 'قيد التقدم', en: 'In progress' },
  submitted: { ar: 'مقدّمة بانتظار مراجعة الإدارة', en: 'Submitted, awaiting admin review' },
  approved: { ar: 'معتمدة — أكمل لإصدار شهادتك الداخلية', en: 'Approved — complete to issue your internal certificate' },
  resubmission_required: { ar: 'مطلوب إعادة تقديم بعد ملاحظة الإدارة', en: 'Resubmission required after admin note' },
  completed: { ar: 'مكتملة بشهادة داخلية', en: 'Completed with internal certificate' },
};
const DOCUMENT_LABELS: Record<string, { ar: string; en: string }> = {
  pending: { ar: 'لم يُقدَّم بعد', en: 'Not submitted yet' },
  submitted: { ar: 'مقدّم بانتظار المراجعة', en: 'Submitted, awaiting review' },
  approved: { ar: 'معتمد', en: 'Approved' },
  rejected: { ar: 'مرفوض — أعد التقديم', en: 'Rejected — resubmit' },
};

type TrackRow = Prisma.OnboardingTrackGetPayload<{
  include: {
    steps: true; documentRequirements: true; lessons: true;
    quizQuestions: true;
  };
}>;
type EnrollmentRow = Prisma.OnboardingEnrollmentGetPayload<{
  include: {
    user: true; seller: true; track: true; stepProgress: true;
    documentSubmissions: { include: { requirement: true } };
    lessonProgress: true; quizAttempts: true; certificate: true;
  };
}>;

const trackInclude = {
  steps: { orderBy: { sortOrder: 'asc' as const } },
  documentRequirements: { orderBy: { sortOrder: 'asc' as const } },
  lessons: { orderBy: { sortOrder: 'asc' as const } },
  quizQuestions: { orderBy: { sortOrder: 'asc' as const } },
};
const enrollmentInclude = {
  user: true,
  seller: true,
  track: true,
  stepProgress: true,
  documentSubmissions: { include: { requirement: true } },
  lessonProgress: true,
  quizAttempts: { orderBy: { seq: 'asc' as const } },
  certificate: true,
};

function presentTrack(track: TrackRow) {
  return {
    id: track.id,
    role: track.role,
    titleAr: track.titleAr,
    titleEn: track.titleEn,
    descriptionAr: track.descriptionAr,
    passScorePercent: track.passScorePercent,
    maxQuizAttempts: track.maxQuizAttempts,
    certificateValidityDays: track.certificateValidityDays,
    isActive: track.isActive,
    isDemo: track.isDemo,
    version: track.version,
    updatedReason: track.updatedReason,
    updatedAt: track.updatedAt.toISOString(),
    disclaimerAr: track.isDemo
      ? 'محتوى تهيئة وتدريب تجريبي موسوم بانتظار محتوى حقيقي بقرار صاحب المشروع؛ الشهادة داخلية وليست اعتماداً رسمياً، والتهيئة ليست شرط تفعيل بعد'
      : 'شهادة داخلية من المنصة وليست اعتماداً رسمياً خارجياً',
    disclaimerEn: track.isDemo
      ? 'Labeled demo onboarding/training content pending a real-content decision; the certificate is internal, not official accreditation, and onboarding is not yet an activation condition'
      : 'Internal platform certificate, not external official accreditation',
  };
}

function quizState(enrollment: EnrollmentRow | null, track: TrackRow) {
  const attempts = enrollment?.quizAttempts ?? [];
  const resetAt = enrollment?.quizResetAt ?? null;
  const counted = resetAt
    ? attempts.filter((a) => a.createdAt > resetAt)
    : attempts;
  const passed = attempts.some((a) => a.passed);
  return {
    attempts,
    countedAttempts: counted.length,
    passed,
    bestScorePercent: attempts.length
      ? Math.max(...attempts.map((a) => a.scorePercent)) : null,
    lastScorePercent: attempts.length
      ? attempts[attempts.length - 1].scorePercent : null,
    attemptsRemaining: Math.max(0, track.maxQuizAttempts - counted.length),
  };
}

function readiness(enrollment: EnrollmentRow | null, track: TrackRow) {
  const submissions = new Map(
    (enrollment?.documentSubmissions ?? []).map((s) => [s.requirementId, s]),
  );
  const missingDocuments = track.documentRequirements
    .filter((r) => r.isRequired)
    .filter((r) => {
      const s = submissions.get(r.id);
      return !s || s.status === 'rejected';
    })
    .map((r) => r.code);
  const unapprovedDocuments = track.documentRequirements
    .filter((r) => r.isRequired)
    .filter((r) => submissions.get(r.id)?.status !== 'approved')
    .map((r) => r.code);
  const completedLessons = new Set(
    (enrollment?.lessonProgress ?? []).map((l) => l.lessonId),
  );
  const lessonsReady = track.lessons.every((l) => completedLessons.has(l.id));
  const quiz = quizState(enrollment, track);
  const blockersAr: string[] = [];
  if (!enrollment) blockersAr.push('ابدأ التسجيل في مسار التهيئة أولاً');
  if (missingDocuments.length) {
    blockersAr.push('قدّم كل المستندات الوصفية المطلوبة (والمرفوض منها أعد تقديمه)');
  }
  if (!lessonsReady) blockersAr.push('أكمل كل دروس التدريب');
  if (!quiz.passed) {
    blockersAr.push(
      `اجتز الاختبار القصير بدرجة ${track.passScorePercent}% على الأقل`,
    );
  }
  return {
    documentsReady: missingDocuments.length === 0,
    documentsApproved: unapprovedDocuments.length === 0,
    missingDocumentCodes: missingDocuments,
    unapprovedDocumentCodes: unapprovedDocuments,
    lessonsReady,
    quizPassed: quiz.passed,
    canSubmit: !!enrollment && missingDocuments.length === 0
      && lessonsReady && quiz.passed
      && ['in_progress', 'resubmission_required'].includes(enrollment.status),
    blockersAr,
  };
}

function presentDetail(
  track: TrackRow,
  enrollment: EnrollmentRow | null,
  audience: 'self' | 'admin',
) {
  const submissions = new Map(
    (enrollment?.documentSubmissions ?? []).map((s) => [s.requirementId, s]),
  );
  const lessonDone = new Map(
    (enrollment?.lessonProgress ?? []).map((l) => [l.lessonId, l]),
  );
  const stepProgress = new Map(
    (enrollment?.stepProgress ?? []).map((s) => [s.stepId, s]),
  );
  const quiz = quizState(enrollment, track);
  const status = enrollment?.status ?? 'not_started';
  return {
    track: presentTrack(track),
    status,
    statusLabelAr: STATUS_LABELS[status]?.ar ?? status,
    statusLabelEn: STATUS_LABELS[status]?.en ?? status,
    enrollment: enrollment
      ? {
          id: enrollment.id,
          userId: enrollment.userId,
          role: enrollment.role,
          sellerId: enrollment.sellerId,
          sellerNameAr: enrollment.seller?.nameAr ?? null,
          sellerNameEn: enrollment.seller?.nameEn ?? null,
          userNameAr: enrollment.user.nameAr,
          ...(audience === 'admin'
            ? { phoneMasked: maskPhone(enrollment.user.phone) }
            : {}),
          status: enrollment.status,
          isDemo: enrollment.isDemo,
          scope: enrollment.isDemo ? 'demo' : 'real',
          version: enrollment.version,
          submittedAt: enrollment.submittedAt?.toISOString() ?? null,
          submissionCount: enrollment.submissionCount,
          reviewedAt: enrollment.reviewedAt?.toISOString() ?? null,
          decisionReason: enrollment.decisionReason,
          approvedAt: enrollment.approvedAt?.toISOString() ?? null,
          completedAt: enrollment.completedAt?.toISOString() ?? null,
          createdAt: enrollment.createdAt.toISOString(),
          updatedAt: enrollment.updatedAt.toISOString(),
        }
      : null,
    steps: track.steps.map((step) => {
      const progress = stepProgress.get(step.id);
      return {
        id: step.id,
        kind: step.kind,
        sortOrder: step.sortOrder,
        titleAr: step.titleAr,
        descriptionAr: step.descriptionAr,
        status: progress?.status ?? 'not_started',
        completedAt: progress?.completedAt?.toISOString() ?? null,
        isDemo: step.isDemo,
      };
    }),
    documents: track.documentRequirements.map((req) => {
      const sub = submissions.get(req.id);
      const docStatus = sub?.status ?? 'pending';
      return {
        requirementId: req.id,
        code: req.code,
        titleAr: req.titleAr,
        titleEn: req.titleEn,
        descriptionAr: req.descriptionAr,
        isRequired: req.isRequired,
        isDemo: req.isDemo,
        status: docStatus,
        statusLabelAr: DOCUMENT_LABELS[docStatus]?.ar ?? docStatus,
        statusLabelEn: DOCUMENT_LABELS[docStatus]?.en ?? docStatus,
        submission: sub
          ? {
              id: sub.id,
              description: sub.description,
              externalRef: sub.externalRef,
              submittedAt: sub.submittedAt.toISOString(),
              submissionCount: sub.submissionCount,
              reviewedAt: sub.reviewedAt?.toISOString() ?? null,
              rejectionReason: sub.rejectionReason,
              version: sub.version,
            }
          : null,
      };
    }),
    lessons: track.lessons.map((lesson) => ({
      id: lesson.id,
      sortOrder: lesson.sortOrder,
      titleAr: lesson.titleAr,
      bodyAr: lesson.bodyAr,
      isDemo: lesson.isDemo,
      completed: lessonDone.has(lesson.id),
      completedAt: lessonDone.get(lesson.id)?.completedAt.toISOString() ?? null,
    })),
    quiz: {
      passScorePercent: track.passScorePercent,
      maxAttempts: track.maxQuizAttempts,
      attemptsUsed: quiz.countedAttempts,
      attemptsTotal: quiz.attempts.length,
      attemptsRemaining: quiz.attemptsRemaining,
      passed: quiz.passed,
      bestScorePercent: quiz.bestScorePercent,
      lastScorePercent: quiz.lastScorePercent,
      // الأسئلة بلا إجابات صحيحة أبداً، ولصاحب التسجيل فقط.
      questions: audience === 'self'
        ? track.quizQuestions.map((q) => ({
            id: q.id,
            sortOrder: q.sortOrder,
            questionAr: q.questionAr,
            options: q.options as string[],
            isDemo: q.isDemo,
          }))
        : [],
      attempts: quiz.attempts.map((a) => ({
        id: a.id,
        attemptNumber: a.attemptNumber,
        correctCount: a.correctCount,
        totalQuestions: a.totalQuestions,
        scorePercent: a.scorePercent,
        passScorePercent: a.passScorePercent,
        passed: a.passed,
        createdAt: a.createdAt.toISOString(),
      })),
    },
    certificate: enrollment?.certificate
      ? {
          id: enrollment.certificate.id,
          code: enrollment.certificate.code,
          role: enrollment.certificate.role,
          isDemo: enrollment.certificate.isDemo,
          scope: enrollment.certificate.isDemo ? 'demo' : 'real',
          issuedAt: enrollment.certificate.issuedAt.toISOString(),
          expiresAt: enrollment.certificate.expiresAt?.toISOString() ?? null,
          noteAr: enrollment.certificate.isDemo
            ? 'شهادة داخلية تجريبية موسومة — ليست شهادة رسمية'
            : 'شهادة داخلية من المنصة — ليست شهادة رسمية خارجية',
        }
      : null,
    readiness: readiness(enrollment, track),
  };
}

async function auditOnboarding(
  tx: Tx,
  input: {
    entityType: string; entityId: string; action: string;
    actor: { userId: string; role: string };
    reason?: string | null;
    before?: unknown; after?: unknown;
    metadata?: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  await tx.onboardingAuditLog.create({
    data: {
      id: randomUUID(),
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      reason: input.reason ?? null,
      before: (input.before ?? null) as Prisma.InputJsonValue,
      after: (input.after ?? null) as Prisma.InputJsonValue,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      at: input.now,
    },
  });
}

/** تنبيه Outbox داخلي بلا تكرار (مفتاح حتمي لكل انتقال ومستلم). */
async function notifyOnboarding(
  tx: Tx,
  input: {
    enrollmentId: string;
    recipients: { userId: string; role: string }[];
    type: string;
    titleAr: string;
    titleEn: string;
    dedupeSuffix: string;
    isDemo: boolean;
    now: Date;
  },
): Promise<void> {
  if (!input.recipients.length) return;
  await tx.outboxEvent.createMany({
    data: input.recipients.map((recipient) => {
      const dedupeKey =
        `onboarding:${input.enrollmentId}:${input.type}:${input.dedupeSuffix}:${recipient.userId}`;
      return {
        id: randomUUID(),
        aggregateType: 'onboarding_training',
        aggregateId: input.enrollmentId,
        eventType: input.type,
        recipientUserId: recipient.userId,
        recipientRole: recipient.role,
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId: recipient.userId,
          role: recipient.role,
          type: input.type,
          titleAr: input.isDemo
            ? `${input.titleAr} (تجريبي موسوم)` : input.titleAr,
          titleEn: input.isDemo
            ? `${input.titleEn} (labeled demo)` : input.titleEn,
          linkPath: '/onboarding',
          entityType: 'onboarding_enrollment',
          entityId: input.enrollmentId,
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

async function reviewerRecipients(tx: Tx) {
  const admins = await tx.user.findMany({
    where: { role: 'admin', adminStatus: 'active' },
    select: { id: true, adminRole: true },
  });
  return admins
    .filter((a) => hasPermission(
      a.adminRole as Parameters<typeof hasPermission>[0],
      'onboarding:review',
    ))
    .map((a) => ({ userId: a.id, role: 'admin' }));
}

@Injectable()
export class OnboardingTrainingService {
  constructor(private readonly prisma: PrismaService) {}

  private async trackFor(
    client: Tx | PrismaService, role: OnboardingRole,
  ): Promise<TrackRow> {
    const track = await client.onboardingTrack.findUnique({
      where: { role },
      include: trackInclude,
    });
    if (!track) {
      throw notFound(
        'ONBOARDING_TRACK_NOT_FOUND',
        'مسار التهيئة غير موجود؛ شغّل Seed الكتالوج التجريبي الموسوم',
        'Onboarding track not found; seed the labeled demo catalog',
      );
    }
    return track as TrackRow;
  }

  private async enrollmentFull(
    client: Tx | PrismaService, enrollmentId: string,
  ): Promise<EnrollmentRow> {
    const enrollment = await client.onboardingEnrollment.findUnique({
      where: { id: enrollmentId },
      include: enrollmentInclude,
    });
    if (!enrollment) {
      throw notFound(
        'ONBOARDING_ENROLLMENT_NOT_FOUND',
        'تسجيل التهيئة غير موجود',
        'Onboarding enrollment not found',
      );
    }
    return enrollment as EnrollmentRow;
  }

  /** قفل صف التسجيل داخل المعاملة: يسلسل تقديم/اختبار/قرارات. */
  private async lockEnrollment(tx: Tx, enrollmentId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "onboarding_enrollments"
      WHERE "id" = ${enrollmentId} FOR UPDATE`;
    if (!rows.length) {
      throw notFound(
        'ONBOARDING_ENROLLMENT_NOT_FOUND',
        'تسجيل التهيئة غير موجود',
        'Onboarding enrollment not found',
      );
    }
  }

  private async ownEnrollment(
    tx: Tx, user: AuthPrincipal, role: OnboardingRole,
  ): Promise<{ track: TrackRow; enrollment: EnrollmentRow }> {
    const track = await this.trackFor(tx, role);
    const found = await tx.onboardingEnrollment.findUnique({
      where: { userId_trackId: { userId: user.userId, trackId: track.id } },
      select: { id: true },
    });
    if (!found) {
      throw conflict(
        'ONBOARDING_NOT_ENROLLED',
        'ابدأ التسجيل في مسار التهيئة أولاً',
        'Enroll in the onboarding track first',
      );
    }
    await this.lockEnrollment(tx, found.id);
    return { track, enrollment: await this.enrollmentFull(tx, found.id) };
  }

  /** تحديث تقدم الخطوات من البيانات الفعلية داخل المعاملة نفسها. */
  private async refreshSteps(
    tx: Tx, enrollmentId: string, now: Date,
  ): Promise<void> {
    const enrollment = await this.enrollmentFull(tx, enrollmentId);
    const track = await this.trackFor(tx, enrollment.role as OnboardingRole);
    const ready = readiness(enrollment, track);
    const anyDocument = enrollment.documentSubmissions.length > 0;
    const anyLesson = enrollment.lessonProgress.length > 0;
    const anyAttempt = enrollment.quizAttempts.length > 0;
    const desired: Record<string, string> = {
      profile: 'completed',
      documents: ready.documentsReady
        ? 'completed' : anyDocument ? 'in_progress' : 'not_started',
      training: ready.lessonsReady
        ? 'completed' : anyLesson ? 'in_progress' : 'not_started',
      quiz: ready.quizPassed
        ? 'completed' : anyAttempt ? 'in_progress' : 'not_started',
      review: ['approved', 'completed'].includes(enrollment.status)
        ? 'completed'
        : enrollment.status === 'submitted'
          ? 'in_progress' : 'not_started',
    };
    for (const step of track.steps) {
      const status = desired[step.kind] ?? 'not_started';
      await tx.onboardingStepProgress.upsert({
        where: {
          enrollmentId_stepId: { enrollmentId, stepId: step.id },
        },
        create: {
          id: randomUUID(), enrollmentId, stepId: step.id, status,
          completedAt: status === 'completed' ? now : null,
        },
        update: {
          status,
          completedAt: status === 'completed' ? now : null,
          updatedAt: now,
        },
      });
    }
  }

  private assertEditable(enrollment: EnrollmentRow): void {
    if (!['not_started', 'in_progress', 'resubmission_required']
      .includes(enrollment.status)) {
      throw conflict(
        'ONBOARDING_LOCKED',
        'تهيئتك مقدّمة/معتمدة فلا تُعدَّل الآن؛ انتظر قرار الإدارة أو أعد التقديم بعد ملاحظتها',
        'Your onboarding is submitted/approved and cannot be edited now',
      );
    }
  }

  // ---------- بائع/سائق: تقدمي فقط ----------

  async mine(user: AuthPrincipal, role: OnboardingRole) {
    const track = await this.trackFor(this.prisma, role);
    const found = await this.prisma.onboardingEnrollment.findUnique({
      where: { userId_trackId: { userId: user.userId, trackId: track.id } },
      select: { id: true },
    });
    const enrollment = found
      ? await this.enrollmentFull(this.prisma, found.id) : null;
    return presentDetail(track, enrollment, 'self');
  }

  async enroll(user: AuthPrincipal, role: OnboardingRole, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['idempotencyKey']);
    const key = reqIdempotencyKey(dto);
    const now = new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const track = await this.trackFor(tx, role);
        if (!track.isActive) {
          throw conflict(
            'ONBOARDING_TRACK_INACTIVE',
            'مسار التهيئة معطّل حالياً بقرار إدارة',
            'The onboarding track is currently disabled by admin',
          );
        }
        const existing = await tx.onboardingEnrollment.findUnique({
          where: { userId_trackId: { userId: user.userId, trackId: track.id } },
          select: { id: true, enrollIdempotencyKey: true },
        });
        if (existing) {
          const enrollment = await this.enrollmentFull(tx, existing.id);
          return {
            ...presentDetail(track, enrollment, 'self'),
            created: false,
            alreadyEnrolled: true,
            idempotentReplay: existing.enrollIdempotencyKey === key,
          };
        }
        let sellerId: string | null = null;
        let isDemo = user.isDemo;
        if (role === 'seller') {
          if (!user.sellerId) {
            throw conflict(
              'SELLER_STORE_REQUIRED',
              'تهيئة البائع ترتبط بمتجر قائم؛ أكمل طلب الانضمام واعتماده أولاً',
              'Seller onboarding links to an existing store; complete seller application approval first',
            );
          }
          const seller = await tx.seller.findUnique({
            where: { id: user.sellerId },
            select: { id: true, isDemo: true },
          });
          if (!seller) {
            throw notFound(
              'SELLER_STORE_NOT_FOUND', 'متجرك غير موجود', 'Your store was not found',
            );
          }
          sellerId = seller.id;
          isDemo = user.isDemo || seller.isDemo;
        }
        const enrollment = await tx.onboardingEnrollment.create({
          data: {
            id: randomUUID(),
            userId: user.userId,
            role,
            trackId: track.id,
            sellerId,
            status: 'not_started',
            isDemo,
            enrollIdempotencyKey: key,
            createdAt: now,
            updatedAt: now,
          },
        });
        await tx.onboardingStepProgress.createMany({
          data: track.steps.map((step) => ({
            id: randomUUID(),
            enrollmentId: enrollment.id,
            stepId: step.id,
            status: step.kind === 'profile' ? 'completed' : 'not_started',
            completedAt: step.kind === 'profile' ? now : null,
            createdAt: now,
            updatedAt: now,
          })),
        });
        await auditOnboarding(tx, {
          entityType: 'onboarding_enrollment',
          entityId: enrollment.id,
          action: 'enrolled',
          actor: { userId: user.userId, role },
          after: { status: 'not_started', role, isDemo },
          now,
        });
        const full = await this.enrollmentFull(tx, enrollment.id);
        return {
          ...presentDetail(track, full, 'self'),
          created: true,
          alreadyEnrolled: false,
          idempotentReplay: false,
        };
      }, TX_OPTIONS);
    } catch (error) {
      // تزامن تسجيلين: القيد الفريد يحسم، والخاسر يقرأ الفائز.
      if (isUniqueViolation(error)) {
        const mine = await this.mine(user, role);
        return { ...mine, created: false, alreadyEnrolled: true, idempotentReplay: true };
      }
      throw error;
    }
  }

  async submitDocument(
    user: AuthPrincipal, role: OnboardingRole,
    requirementId: string, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['description', 'externalRef']);
    const description = descriptiveText(dto.description, 'description', 3, 1000);
    const externalRef = dto.externalRef === undefined || dto.externalRef === null
      ? null
      : descriptiveText(dto.externalRef, 'externalRef', 3, 64);
    if (externalRef && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(externalRef)) {
      throw bad(
        'INVALID_EXTERNAL_REF',
        'المرجع الخارجي رمز غير حساس قصير فقط (حروف وأرقام و._/-)',
        'External reference must be a short non-sensitive code',
      );
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.ownEnrollment(tx, user, role);
      this.assertEditable(enrollment);
      const requirement = track.documentRequirements
        .find((r) => r.id === requirementId);
      if (!requirement) {
        throw notFound(
          'ONBOARDING_DOCUMENT_NOT_FOUND',
          'مستند التهيئة غير موجود في مسارك',
          'Onboarding document not found in your track',
        );
      }
      const existing = enrollment.documentSubmissions
        .find((s) => s.requirementId === requirementId);
      if (existing?.status === 'approved') {
        throw conflict(
          'ONBOARDING_DOCUMENT_APPROVED',
          'هذا المستند معتمد أصلاً فلا يُعاد تقديمه',
          'This document is already approved',
        );
      }
      const submission = existing
        ? await tx.onboardingDocumentSubmission.update({
            where: { id: existing.id },
            data: {
              status: 'submitted',
              description,
              externalRef,
              submittedAt: now,
              submissionCount: { increment: 1 },
              reviewedByUserId: null,
              reviewedAt: null,
              rejectionReason: null,
              version: { increment: 1 },
              updatedAt: now,
            },
          })
        : await tx.onboardingDocumentSubmission.create({
            data: {
              id: randomUUID(),
              enrollmentId: enrollment.id,
              requirementId,
              status: 'submitted',
              description,
              externalRef,
              submittedAt: now,
              createdAt: now,
              updatedAt: now,
            },
          });
      await tx.onboardingEnrollment.update({
        where: { id: enrollment.id },
        data: {
          status: enrollment.status === 'not_started'
            ? 'in_progress' : enrollment.status,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_enrollment',
        entityId: enrollment.id,
        action: existing?.status === 'rejected'
          ? 'document_resubmitted' : 'document_submitted',
        actor: { userId: user.userId, role },
        metadata: {
          requirementCode: requirement.code,
          submissionId: submission.id,
          submissionCount: submission.submissionCount,
          isDemo: enrollment.isDemo,
        },
        now,
      });
      await this.refreshSteps(tx, enrollment.id, now);
      const full = await this.enrollmentFull(tx, enrollment.id);
      return presentDetail(track, full, 'self');
    }, TX_OPTIONS);
  }

  async completeLesson(
    user: AuthPrincipal, role: OnboardingRole,
    lessonId: string, input: unknown,
  ) {
    const dto = asObject(input ?? {});
    rejectUnknown(dto, []);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.ownEnrollment(tx, user, role);
      this.assertEditable(enrollment);
      const lesson = track.lessons.find((l) => l.id === lessonId);
      if (!lesson) {
        throw notFound(
          'ONBOARDING_LESSON_NOT_FOUND',
          'درس التدريب غير موجود في مسارك',
          'Training lesson not found in your track',
        );
      }
      const existing = enrollment.lessonProgress
        .find((l) => l.lessonId === lessonId);
      if (!existing) {
        await tx.onboardingLessonProgress.create({
          data: {
            id: randomUUID(),
            enrollmentId: enrollment.id,
            lessonId,
            completedAt: now,
            createdAt: now,
          },
        });
        await tx.onboardingEnrollment.update({
          where: { id: enrollment.id },
          data: {
            status: enrollment.status === 'not_started'
              ? 'in_progress' : enrollment.status,
            version: { increment: 1 },
            updatedAt: now,
          },
        });
        await auditOnboarding(tx, {
          entityType: 'onboarding_enrollment',
          entityId: enrollment.id,
          action: 'lesson_completed',
          actor: { userId: user.userId, role },
          metadata: { lessonId, isDemo: enrollment.isDemo },
          now,
        });
        await this.refreshSteps(tx, enrollment.id, now);
      }
      const full = await this.enrollmentFull(tx, enrollment.id);
      return {
        ...presentDetail(track, full, 'self'),
        alreadyCompleted: !!existing,
      };
    }, TX_OPTIONS);
  }

  async submitQuiz(user: AuthPrincipal, role: OnboardingRole, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['answers', 'idempotencyKey']);
    const key = reqIdempotencyKey(dto);
    if (!Array.isArray(dto.answers)) {
      throw bad('INVALID_ANSWERS', 'إجابات الاختبار مصفوفة مطلوبة', 'Quiz answers array is required');
    }
    const rawAnswers = dto.answers as unknown[];
    const answers: { questionId: string; optionIndex: number }[] = [];
    for (const raw of rawAnswers) {
      const item = asObject(raw);
      rejectUnknown(item, ['questionId', 'optionIndex']);
      if (typeof item.questionId !== 'string' || !item.questionId
        || !Number.isInteger(item.optionIndex)
        || (item.optionIndex as number) < 0
        || (item.optionIndex as number) > 5) {
        throw bad(
          'INVALID_ANSWER',
          'كل إجابة: questionId وoptionIndex صحيح',
          'Each answer needs questionId and a valid optionIndex',
        );
      }
      answers.push({
        questionId: item.questionId,
        optionIndex: item.optionIndex as number,
      });
    }
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(
        [...answers].sort((a, b) => a.questionId.localeCompare(b.questionId)),
      ))
      .digest('hex');
    const now = new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const { track, enrollment } = await this.ownEnrollment(tx, user, role);
        const replay = enrollment.quizAttempts
          .find((a) => a.idempotencyKey === key);
        if (replay) {
          if (replay.fingerprint !== fingerprint) {
            throw conflict(
              'IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لإجابات مختلفة',
              'Idempotency key already used with different answers',
            );
          }
          return {
            attempt: {
              id: replay.id,
              attemptNumber: replay.attemptNumber,
              correctCount: replay.correctCount,
              totalQuestions: replay.totalQuestions,
              scorePercent: replay.scorePercent,
              passScorePercent: replay.passScorePercent,
              passed: replay.passed,
              createdAt: replay.createdAt.toISOString(),
            },
            idempotentReplay: true,
            ...presentDetail(track, enrollment, 'self'),
          };
        }
        this.assertEditable(enrollment);
        const ready = readiness(enrollment, track);
        if (!ready.lessonsReady) {
          throw conflict(
            'ONBOARDING_LESSONS_INCOMPLETE',
            'أكمل كل دروس التدريب قبل الاختبار القصير',
            'Complete all training lessons before the quiz',
          );
        }
        const quiz = quizState(enrollment, track);
        if (quiz.passed) {
          throw conflict(
            'ONBOARDING_QUIZ_ALREADY_PASSED',
            'اجتزت الاختبار أصلاً فلا محاولة جديدة',
            'You already passed the quiz',
          );
        }
        if (quiz.attemptsRemaining <= 0) {
          throw conflict(
            'ONBOARDING_QUIZ_ATTEMPTS_EXHAUSTED',
            `استنفدت محاولات الاختبار (${track.maxQuizAttempts})؛ اطلب من الإدارة تصفيرها بسبب موثق`,
            'Quiz attempts exhausted; ask admin to reset them with a documented reason',
          );
        }
        const questionIds = new Set(track.quizQuestions.map((q) => q.id));
        const answeredIds = answers.map((a) => a.questionId);
        if (answers.length !== track.quizQuestions.length
          || new Set(answeredIds).size !== answeredIds.length
          || answeredIds.some((id) => !questionIds.has(id))) {
          throw bad(
            'INVALID_ANSWERS',
            'أجب عن كل أسئلة الاختبار مرة واحدة بالضبط',
            'Answer every quiz question exactly once',
          );
        }
        let correctCount = 0;
        for (const question of track.quizQuestions) {
          const answer = answers.find((a) => a.questionId === question.id)!;
          const options = question.options as string[];
          if (answer.optionIndex >= options.length) {
            throw bad(
              'INVALID_ANSWER',
              'خيار إجابة خارج نطاق السؤال',
              'Answer option out of range for its question',
            );
          }
          if (answer.optionIndex === question.correctIndex) correctCount += 1;
        }
        const totalQuestions = track.quizQuestions.length;
        const scorePercent = Math.round((correctCount * 100) / totalQuestions);
        const passed = scorePercent >= track.passScorePercent;
        const attempt = await tx.onboardingQuizAttempt.create({
          data: {
            id: randomUUID(),
            enrollmentId: enrollment.id,
            attemptNumber: enrollment.quizAttempts.length + 1,
            answers: answers as unknown as Prisma.InputJsonValue,
            correctCount,
            totalQuestions,
            scorePercent,
            passScorePercent: track.passScorePercent,
            passed,
            idempotencyKey: key,
            fingerprint,
            createdAt: now,
          },
        });
        await tx.onboardingEnrollment.update({
          where: { id: enrollment.id },
          data: {
            status: enrollment.status === 'not_started'
              ? 'in_progress' : enrollment.status,
            version: { increment: 1 },
            updatedAt: now,
          },
        });
        await auditOnboarding(tx, {
          entityType: 'onboarding_enrollment',
          entityId: enrollment.id,
          action: passed ? 'quiz_passed' : 'quiz_failed',
          actor: { userId: user.userId, role },
          metadata: {
            attemptNumber: attempt.attemptNumber,
            scorePercent,
            passScorePercent: track.passScorePercent,
            isDemo: enrollment.isDemo,
          },
          now,
        });
        await this.refreshSteps(tx, enrollment.id, now);
        const full = await this.enrollmentFull(tx, enrollment.id);
        return {
          attempt: {
            id: attempt.id,
            attemptNumber: attempt.attemptNumber,
            correctCount,
            totalQuestions,
            scorePercent,
            passScorePercent: track.passScorePercent,
            passed,
            createdAt: now.toISOString(),
          },
          idempotentReplay: false,
          ...presentDetail(track, full, 'self'),
        };
      }, TX_OPTIONS);
    } catch (error) {
      if (isUniqueViolation(error)) {
        // إعادة إرسال متزامنة بنفس المفتاح: اقرأ المحاولة الفائزة.
        const mine = await this.mine(user, role);
        const attempt = mine.quiz.attempts[mine.quiz.attempts.length - 1];
        if (attempt) {
          return { attempt, idempotentReplay: true, ...mine };
        }
      }
      throw error;
    }
  }

  async submitEnrollment(
    user: AuthPrincipal, role: OnboardingRole, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['idempotencyKey']);
    const key = reqIdempotencyKey(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.ownEnrollment(tx, user, role);
      if (enrollment.status === 'submitted') {
        if (enrollment.submitIdempotencyKey === key) {
          return {
            ...presentDetail(track, enrollment, 'self'),
            idempotentReplay: true,
          };
        }
        throw conflict(
          'ONBOARDING_ALREADY_SUBMITTED',
          'تهيئتك مقدّمة أصلاً بانتظار مراجعة الإدارة',
          'Your onboarding is already submitted for admin review',
        );
      }
      if (!['not_started', 'in_progress', 'resubmission_required'].includes(enrollment.status)) {
        throw conflict(
          'ONBOARDING_NOT_SUBMITTABLE',
          'لا يمكن تقديم التهيئة في حالتها الحالية',
          'Onboarding cannot be submitted in its current status',
        );
      }
      const ready = readiness(enrollment, track);
      if (!ready.canSubmit) {
        throw conflict(
          'ONBOARDING_INCOMPLETE',
          `تهيئتك غير مكتملة: ${ready.blockersAr.join('؛ ')}`,
          'Your onboarding is incomplete: documents, lessons, and a passed quiz are required',
        );
      }
      const updated = await tx.onboardingEnrollment.update({
        where: { id: enrollment.id },
        data: {
          status: 'submitted',
          submittedAt: now,
          submissionCount: { increment: 1 },
          decisionReason: null,
          reviewedByUserId: null,
          reviewedAt: null,
          submitIdempotencyKey: key,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_enrollment',
        entityId: enrollment.id,
        action: enrollment.status === 'resubmission_required'
          ? 'resubmitted' : 'submitted',
        actor: { userId: user.userId, role },
        before: { status: enrollment.status },
        after: { status: 'submitted', submissionCount: updated.submissionCount },
        metadata: { isDemo: enrollment.isDemo },
        now,
      });
      await notifyOnboarding(tx, {
        enrollmentId: enrollment.id,
        recipients: await reviewerRecipients(tx),
        type: 'onboarding_submitted',
        titleAr: `تهيئة ${role === 'seller' ? 'بائع' : 'سائق'} بانتظار المراجعة`,
        titleEn: `${role === 'seller' ? 'Seller' : 'Driver'} onboarding awaiting review`,
        dedupeSuffix: `submission-${updated.submissionCount}`,
        isDemo: enrollment.isDemo,
        now,
      });
      await this.refreshSteps(tx, enrollment.id, now);
      const full = await this.enrollmentFull(tx, enrollment.id);
      return { ...presentDetail(track, full, 'self'), idempotentReplay: false };
    }, TX_OPTIONS);
  }

  async complete(user: AuthPrincipal, role: OnboardingRole, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['idempotencyKey']);
    const key = reqIdempotencyKey(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.ownEnrollment(tx, user, role);
      if (enrollment.status === 'completed' && enrollment.certificate) {
        return {
          ...presentDetail(track, enrollment, 'self'),
          created: false,
          idempotentReplay: true,
        };
      }
      if (enrollment.status !== 'approved') {
        throw conflict(
          'ONBOARDING_NOT_APPROVED',
          'الشهادة الداخلية تصدر عند إكمال تهيئة معتمدة من الإدارة فقط',
          'The internal certificate is issued only when completing an admin-approved onboarding',
        );
      }
      const code = `YM-ONB-${role === 'seller' ? 'S' : 'D'}-${
        randomBytes(5).toString('hex').toUpperCase()}`;
      const expiresAt = track.certificateValidityDays
        ? new Date(now.getTime() + track.certificateValidityDays * 86_400_000)
        : null;
      await tx.onboardingCertificate.create({
        data: {
          id: randomUUID(),
          enrollmentId: enrollment.id,
          userId: user.userId,
          role,
          trackId: track.id,
          code,
          isDemo: enrollment.isDemo,
          issuedAt: now,
          expiresAt,
          createdAt: now,
        },
      });
      await tx.onboardingEnrollment.update({
        where: { id: enrollment.id },
        data: {
          status: 'completed',
          completedAt: now,
          completeIdempotencyKey: key,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_enrollment',
        entityId: enrollment.id,
        action: 'completed_certificate_issued',
        actor: { userId: user.userId, role },
        before: { status: 'approved' },
        after: { status: 'completed', certificateCode: code },
        metadata: { isDemo: enrollment.isDemo },
        now,
      });
      await notifyOnboarding(tx, {
        enrollmentId: enrollment.id,
        recipients: [{ userId: user.userId, role }],
        type: 'onboarding_completed',
        titleAr: `اكتملت تهيئتك وصدرت شهادتك الداخلية ${code}`,
        titleEn: `Your onboarding is complete; internal certificate ${code} issued`,
        dedupeSuffix: code,
        isDemo: enrollment.isDemo,
        now,
      });
      await this.refreshSteps(tx, enrollment.id, now);
      const full = await this.enrollmentFull(tx, enrollment.id);
      return {
        ...presentDetail(track, full, 'self'),
        created: true,
        idempotentReplay: false,
      };
    }, TX_OPTIONS);
  }

  // ---------- إدارة: صلاحيات فرعية مصنّفة فشل-مغلق ----------

  async adminTracks() {
    const tracks = await this.prisma.onboardingTrack.findMany({
      include: trackInclude,
      orderBy: { role: 'asc' },
    });
    return {
      tracks: tracks.map((track) => ({
        ...presentTrack(track as TrackRow),
        stepsCount: track.steps.length,
        documentsCount: track.documentRequirements.length,
        requiredDocumentsCount:
          track.documentRequirements.filter((d) => d.isRequired).length,
        lessonsCount: track.lessons.length,
        quizQuestionsCount: track.quizQuestions.length,
      })),
      noteAr:
        'المحتوى المزروع تجريبي موسوم؛ ضبط الدرجة والمحاولات ومدة الشهادة والتفعيل للإدارة بسبب وإصدار، وإعادة Seed لا تصفّره. التهيئة ليست شرط تفعيل بعد وقائمة الإطلاق 0/13.',
    };
  }

  async adminUpdateTrack(
    admin: AuthPrincipal, trackId: string, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, [
      'passScorePercent', 'maxQuizAttempts', 'certificateValidityDays',
      'isActive', 'version', 'reason',
    ]);
    const version = reqVersion(dto);
    const reason = reqReason(dto);
    const patch: Record<string, unknown> = {};
    if ('passScorePercent' in dto) {
      const v = dto.passScorePercent;
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 100) {
        throw bad('INVALID_PASS_SCORE', 'درجة النجاح نسبة بين 1 و100', 'Pass score must be 1-100');
      }
      patch.passScorePercent = v;
    }
    if ('maxQuizAttempts' in dto) {
      const v = dto.maxQuizAttempts;
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 20) {
        throw bad('INVALID_MAX_ATTEMPTS', 'المحاولات القصوى بين 1 و20', 'Max attempts must be 1-20');
      }
      patch.maxQuizAttempts = v;
    }
    if ('certificateValidityDays' in dto) {
      const v = dto.certificateValidityDays;
      if (v !== null && (!Number.isInteger(v)
        || (v as number) < 1 || (v as number) > 3650)) {
        throw bad(
          'INVALID_CERTIFICATE_VALIDITY',
          'مدة الشهادة بالأيام بين 1 و3650 أو فارغة بلا انتهاء',
          'Certificate validity must be 1-3650 days or null',
        );
      }
      patch.certificateValidityDays = v;
    }
    if ('isActive' in dto) {
      if (typeof dto.isActive !== 'boolean') {
        throw bad('INVALID_BOOLEAN', 'isActive يجب أن يكون منطقياً', 'isActive must be boolean');
      }
      patch.isActive = dto.isActive;
    }
    if (!Object.keys(patch).length) {
      throw bad('NO_CHANGES', 'لا تغييرات في الطلب', 'No changes in request');
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "onboarding_tracks" WHERE "id" = ${trackId} FOR UPDATE`;
      if (!rows.length) {
        throw notFound('ONBOARDING_TRACK_NOT_FOUND', 'مسار التهيئة غير موجود', 'Onboarding track not found');
      }
      const track = await tx.onboardingTrack.findUniqueOrThrow({
        where: { id: trackId },
      });
      if (track.version !== version) {
        throw conflict(
          'ONBOARDING_VERSION_CONFLICT',
          'تغيّر المسار منذ قراءتك؛ حدّث الصفحة وحاول مجدداً',
          'The track changed since you read it; refresh and retry',
        );
      }
      const updated = await tx.onboardingTrack.update({
        where: { id: trackId },
        data: {
          ...patch,
          version: { increment: 1 },
          updatedByUserId: admin.userId,
          updatedReason: reason,
          updatedAt: now,
        },
        include: trackInclude,
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_track',
        entityId: trackId,
        action: 'track_updated',
        actor: { userId: admin.userId, role: 'admin' },
        reason,
        before: {
          passScorePercent: track.passScorePercent,
          maxQuizAttempts: track.maxQuizAttempts,
          certificateValidityDays: track.certificateValidityDays,
          isActive: track.isActive,
          version: track.version,
        },
        after: { ...patch, version: updated.version },
        now,
      });
      return presentTrack(updated as TrackRow);
    }, TX_OPTIONS);
  }

  async adminEnrollments(query: Record<string, unknown>) {
    rejectUnknownQuery(query, ['role', 'status', 'scope', 'search', 'page', 'pageSize']);
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const role = query.role === undefined || query.role === ''
      ? undefined : String(query.role);
    if (role && !['seller', 'driver'].includes(role)) {
      throw bad('INVALID_ROLE_FILTER', 'فلتر الدور: seller أو driver فقط', 'Role filter must be seller or driver');
    }
    const status = query.status === undefined || query.status === ''
      ? undefined : String(query.status);
    if (status && !STATUSES.includes(status)) {
      throw bad('INVALID_STATUS_FILTER', 'فلتر حالة غير صالح', 'Invalid status filter');
    }
    const search = query.search === undefined ? '' : String(query.search).trim();
    if (search.length > 100) {
      throw bad('INVALID_SEARCH', 'بحث طويل جداً', 'Search too long');
    }
    const where: Prisma.OnboardingEnrollmentWhereInput = {
      ...(role ? { role } : {}),
      ...(status ? { status } : {}),
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
      ...(search
        ? {
            OR: [
              { user: { nameAr: { contains: search, mode: 'insensitive' } } },
              { seller: { nameAr: { contains: search, mode: 'insensitive' } } },
              { certificate: { code: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.onboardingEnrollment.count({ where }),
      this.prisma.onboardingEnrollment.findMany({
        where,
        include: enrollmentInclude,
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    const enrollments = await Promise.all(rows.map(async (row) => {
      const track = await this.trackFor(
        this.prisma, row.role as OnboardingRole,
      );
      const detail = presentDetail(track, row as EnrollmentRow, 'admin');
      return {
        ...detail.enrollment,
        statusLabelAr: detail.statusLabelAr,
        readiness: detail.readiness,
        quiz: {
          passed: detail.quiz.passed,
          bestScorePercent: detail.quiz.bestScorePercent,
          attemptsUsed: detail.quiz.attemptsUsed,
          attemptsRemaining: detail.quiz.attemptsRemaining,
        },
        documentsApproved: detail.documents
          .filter((d) => d.isRequired && d.status === 'approved').length,
        documentsRequired: detail.documents.filter((d) => d.isRequired).length,
        lessonsCompleted: detail.lessons.filter((l) => l.completed).length,
        lessonsTotal: detail.lessons.length,
        certificateCode: detail.certificate?.code ?? null,
      };
    }));
    return {
      enrollments,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      scope,
    };
  }

  async adminEnrollment(enrollmentId: string) {
    const enrollment = await this.enrollmentFull(this.prisma, enrollmentId);
    const track = await this.trackFor(
      this.prisma, enrollment.role as OnboardingRole,
    );
    const audit = await this.prisma.onboardingAuditLog.findMany({
      where: { entityType: 'onboarding_enrollment', entityId: enrollmentId },
      orderBy: { seq: 'desc' },
      take: 100,
    });
    return {
      ...presentDetail(track, enrollment, 'admin'),
      audit: audit.map((row) => ({
        id: row.id,
        action: row.action,
        actorUserId: row.actorUserId,
        actorRole: row.actorRole,
        reason: row.reason,
        at: row.at.toISOString(),
      })),
    };
  }

  private async adminLockedEnrollment(
    tx: Tx, enrollmentId: string, version: number,
  ): Promise<{ track: TrackRow; enrollment: EnrollmentRow }> {
    await this.lockEnrollment(tx, enrollmentId);
    const enrollment = await this.enrollmentFull(tx, enrollmentId);
    if (enrollment.version !== version) {
      throw conflict(
        'ONBOARDING_VERSION_CONFLICT',
        'تغيّر تسجيل التهيئة منذ قراءتك (قرار متزامن)؛ حدّث وحاول مجدداً',
        'The enrollment changed since you read it (concurrent decision); refresh and retry',
      );
    }
    const track = await this.trackFor(tx, enrollment.role as OnboardingRole);
    return { track, enrollment };
  }

  async adminReviewDocument(
    admin: AuthPrincipal, enrollmentId: string,
    submissionId: string, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['decision', 'reason', 'version']);
    const version = reqVersion(dto);
    const decision = dto.decision;
    if (decision !== 'approve' && decision !== 'reject') {
      throw bad('INVALID_DECISION', 'القرار approve أو reject فقط', 'Decision must be approve or reject');
    }
    const reason = decision === 'reject' ? reqReason(dto) : (
      dto.reason === undefined ? null : reqReason(dto)
    );
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.adminLockedEnrollment(
        tx, enrollmentId, version,
      );
      if (['approved', 'completed'].includes(enrollment.status)) {
        throw conflict(
          'ONBOARDING_ALREADY_DECIDED',
          'التهيئة معتمدة/مكتملة فلا مراجعة مستندات بعدها',
          'Onboarding already approved/completed',
        );
      }
      const submission = enrollment.documentSubmissions
        .find((s) => s.id === submissionId);
      if (!submission) {
        throw notFound(
          'ONBOARDING_SUBMISSION_NOT_FOUND',
          'تقديم المستند غير موجود في هذا التسجيل',
          'Document submission not found in this enrollment',
        );
      }
      if (submission.status !== 'submitted') {
        throw conflict(
          'ONBOARDING_DOCUMENT_ALREADY_REVIEWED',
          'هذا المستند رُوجع أصلاً؛ أعد التقديم يفتحه من جديد',
          'This document was already reviewed',
        );
      }
      await tx.onboardingDocumentSubmission.update({
        where: { id: submissionId },
        data: {
          status: decision === 'approve' ? 'approved' : 'rejected',
          reviewedByUserId: admin.userId,
          reviewedAt: now,
          rejectionReason: decision === 'reject' ? reason : null,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      const nextStatus = decision === 'reject'
        && enrollment.status === 'submitted'
        ? 'resubmission_required' : enrollment.status;
      await tx.onboardingEnrollment.update({
        where: { id: enrollmentId },
        data: {
          status: nextStatus,
          decisionReason: decision === 'reject' ? reason : enrollment.decisionReason,
          reviewedByUserId: admin.userId,
          reviewedAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_enrollment',
        entityId: enrollmentId,
        action: decision === 'approve' ? 'document_approved' : 'document_rejected',
        actor: { userId: admin.userId, role: 'admin' },
        reason,
        before: { documentStatus: submission.status, status: enrollment.status },
        after: {
          documentStatus: decision === 'approve' ? 'approved' : 'rejected',
          status: nextStatus,
        },
        metadata: {
          requirementCode: submission.requirement.code,
          submissionId,
          isDemo: enrollment.isDemo,
        },
        now,
      });
      await notifyOnboarding(tx, {
        enrollmentId,
        recipients: [{ userId: enrollment.userId, role: enrollment.role }],
        type: decision === 'approve'
          ? 'onboarding_document_approved' : 'onboarding_document_rejected',
        titleAr: decision === 'approve'
          ? `اعتُمد مستندك الوصفي: ${submission.requirement.titleAr}`
          : `رُفض مستندك الوصفي: ${submission.requirement.titleAr} — ${reason}`,
        titleEn: decision === 'approve'
          ? `Your descriptive document was approved: ${submission.requirement.titleEn}`
          : `Your descriptive document was rejected: ${submission.requirement.titleEn}`,
        dedupeSuffix: `${submissionId}-${submission.version + 1}`,
        isDemo: enrollment.isDemo,
        now,
      });
      await this.refreshSteps(tx, enrollmentId, now);
      const full = await this.enrollmentFull(tx, enrollmentId);
      return presentDetail(track, full, 'admin');
    }, TX_OPTIONS);
  }

  async adminApprove(
    admin: AuthPrincipal, enrollmentId: string, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['version', 'reason']);
    const version = reqVersion(dto);
    const reason = reqReason(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.adminLockedEnrollment(
        tx, enrollmentId, version,
      );
      if (enrollment.status !== 'submitted') {
        throw conflict(
          'ONBOARDING_NOT_SUBMITTED',
          'الاعتماد لتهيئة مقدّمة بانتظار المراجعة فقط',
          'Only a submitted onboarding can be approved',
        );
      }
      const ready = readiness(enrollment, track);
      if (!ready.documentsApproved || !ready.lessonsReady || !ready.quizPassed) {
        throw conflict(
          'ONBOARDING_NOT_READY_FOR_APPROVAL',
          'لا اعتماد قبل اعتماد كل المستندات المطلوبة وإكمال الدروس واجتياز الاختبار',
          'Approval requires all required documents approved, lessons done, and quiz passed',
        );
      }
      await tx.onboardingEnrollment.update({
        where: { id: enrollmentId },
        data: {
          status: 'approved',
          approvedAt: now,
          reviewedByUserId: admin.userId,
          reviewedAt: now,
          decisionReason: reason,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_enrollment',
        entityId: enrollmentId,
        action: 'approved',
        actor: { userId: admin.userId, role: 'admin' },
        reason,
        before: { status: 'submitted' },
        after: { status: 'approved' },
        metadata: { isDemo: enrollment.isDemo },
        now,
      });
      await notifyOnboarding(tx, {
        enrollmentId,
        recipients: [{ userId: enrollment.userId, role: enrollment.role }],
        type: 'onboarding_approved',
        titleAr: 'اعتُمدت تهيئتك — أكمل من قسم التهيئة والتدريب لإصدار شهادتك الداخلية',
        titleEn: 'Your onboarding was approved — complete it to issue your internal certificate',
        dedupeSuffix: `submission-${enrollment.submissionCount}`,
        isDemo: enrollment.isDemo,
        now,
      });
      await this.refreshSteps(tx, enrollmentId, now);
      const full = await this.enrollmentFull(tx, enrollmentId);
      return presentDetail(track, full, 'admin');
    }, TX_OPTIONS);
  }

  async adminReject(
    admin: AuthPrincipal, enrollmentId: string, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['version', 'reason']);
    const version = reqVersion(dto);
    const reason = reqReason(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.adminLockedEnrollment(
        tx, enrollmentId, version,
      );
      if (enrollment.status !== 'submitted') {
        throw conflict(
          'ONBOARDING_NOT_SUBMITTED',
          'الرفض لتهيئة مقدّمة بانتظار المراجعة فقط',
          'Only a submitted onboarding can be rejected',
        );
      }
      await tx.onboardingEnrollment.update({
        where: { id: enrollmentId },
        data: {
          status: 'resubmission_required',
          reviewedByUserId: admin.userId,
          reviewedAt: now,
          decisionReason: reason,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_enrollment',
        entityId: enrollmentId,
        action: 'rejected_resubmission_required',
        actor: { userId: admin.userId, role: 'admin' },
        reason,
        before: { status: 'submitted' },
        after: { status: 'resubmission_required' },
        metadata: { isDemo: enrollment.isDemo },
        now,
      });
      await notifyOnboarding(tx, {
        enrollmentId,
        recipients: [{ userId: enrollment.userId, role: enrollment.role }],
        type: 'onboarding_rejected',
        titleAr: `تحتاج تهيئتك إعادة تقديم: ${reason}`,
        titleEn: 'Your onboarding needs resubmission after admin review',
        dedupeSuffix: `submission-${enrollment.submissionCount}`,
        isDemo: enrollment.isDemo,
        now,
      });
      await this.refreshSteps(tx, enrollmentId, now);
      const full = await this.enrollmentFull(tx, enrollmentId);
      return presentDetail(track, full, 'admin');
    }, TX_OPTIONS);
  }

  async adminResetQuiz(
    admin: AuthPrincipal, enrollmentId: string, input: unknown,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, ['version', 'reason']);
    const version = reqVersion(dto);
    const reason = reqReason(dto);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const { track, enrollment } = await this.adminLockedEnrollment(
        tx, enrollmentId, version,
      );
      if (['approved', 'completed'].includes(enrollment.status)) {
        throw conflict(
          'ONBOARDING_ALREADY_DECIDED',
          'التهيئة معتمدة/مكتملة فلا تصفير محاولات بعدها',
          'Onboarding already approved/completed',
        );
      }
      if (quizState(enrollment, track).passed) {
        throw conflict(
          'ONBOARDING_QUIZ_ALREADY_PASSED',
          'الاختبار مجتاز أصلاً فلا تصفير محاولات',
          'Quiz already passed',
        );
      }
      await tx.onboardingEnrollment.update({
        where: { id: enrollmentId },
        data: {
          quizResetAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await auditOnboarding(tx, {
        entityType: 'onboarding_enrollment',
        entityId: enrollmentId,
        action: 'quiz_attempts_reset',
        actor: { userId: admin.userId, role: 'admin' },
        reason,
        metadata: {
          attemptsBeforeReset: enrollment.quizAttempts.length,
          isDemo: enrollment.isDemo,
        },
        now,
      });
      await notifyOnboarding(tx, {
        enrollmentId,
        recipients: [{ userId: enrollment.userId, role: enrollment.role }],
        type: 'onboarding_quiz_reset',
        titleAr: 'صُفّرت محاولات اختبار التهيئة بقرار إدارة؛ يمكنك المحاولة مجدداً',
        titleEn: 'Your onboarding quiz attempts were reset by admin; you may retry',
        dedupeSuffix: now.toISOString(),
        isDemo: enrollment.isDemo,
        now,
      });
      const full = await this.enrollmentFull(tx, enrollmentId);
      return presentDetail(track, full, 'admin');
    }, TX_OPTIONS);
  }

  async adminCertificates(query: Record<string, unknown>) {
    rejectUnknownQuery(query, ['role', 'scope', 'page', 'pageSize']);
    const { page, pageSize } = pageParams(query);
    const scope = scopeFilter(query.scope);
    const role = query.role === undefined || query.role === ''
      ? undefined : String(query.role);
    if (role && !['seller', 'driver'].includes(role)) {
      throw bad('INVALID_ROLE_FILTER', 'فلتر الدور: seller أو driver فقط', 'Role filter must be seller or driver');
    }
    const where: Prisma.OnboardingCertificateWhereInput = {
      ...(role ? { role } : {}),
      ...(scope === 'all' ? {} : { isDemo: scope === 'demo' }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.onboardingCertificate.count({ where }),
      this.prisma.onboardingCertificate.findMany({
        where,
        include: {
          user: { select: { nameAr: true, phone: true } },
          enrollment: { select: { seller: { select: { nameAr: true, nameEn: true } } } },
        },
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      certificates: rows.map((row) => ({
        id: row.id,
        enrollmentId: row.enrollmentId,
        userId: row.userId,
        userNameAr: row.user.nameAr,
        phoneMasked: maskPhone(row.user.phone),
        sellerNameAr: row.enrollment.seller?.nameAr ?? null,
        sellerNameEn: row.enrollment.seller?.nameEn ?? null,
        role: row.role,
        code: row.code,
        isDemo: row.isDemo,
        scope: row.isDemo ? 'demo' : 'real',
        issuedAt: row.issuedAt.toISOString(),
        expiresAt: row.expiresAt?.toISOString() ?? null,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      scope,
    };
  }

  async adminReport(query: Record<string, unknown>) {
    rejectUnknownQuery(query, ['scope']);
    const scope = scopeFilter(query.scope);
    const where: Prisma.OnboardingEnrollmentWhereInput =
      scope === 'all' ? {} : { isDemo: scope === 'demo' };
    const [grouped, certificates, attempts] = await Promise.all([
      this.prisma.onboardingEnrollment.groupBy({
        by: ['role', 'status', 'isDemo'],
        where,
        _count: { _all: true },
      }),
      this.prisma.onboardingCertificate.groupBy({
        by: ['role', 'isDemo'],
        where: scope === 'all' ? {} : { isDemo: scope === 'demo' },
        _count: { _all: true },
      }),
      this.prisma.onboardingQuizAttempt.findMany({
        where: { enrollment: where },
        select: { passed: true, enrollment: { select: { isDemo: true } } },
      }),
    ]);
    const count = (
      rows: { isDemo: boolean; _count: { _all: number } }[],
      isDemo: boolean,
    ) => rows.filter((r) => r.isDemo === isDemo)
      .reduce((sum, r) => sum + r._count._all, 0);
    return {
      scope,
      enrollmentsDemo: count(grouped, true),
      enrollmentsReal: count(grouped, false),
      certificatesDemo: count(certificates, true),
      certificatesReal: count(certificates, false),
      quizAttemptsDemo: attempts.filter((a) => a.enrollment.isDemo).length,
      quizAttemptsReal: attempts.filter((a) => !a.enrollment.isDemo).length,
      quizPassedAttempts: attempts.filter((a) => a.passed).length,
      byRoleStatus: grouped.map((row) => ({
        role: row.role,
        status: row.status,
        isDemo: row.isDemo,
        scope: row.isDemo ? 'demo' : 'real',
        enrollments: row._count._all,
      })),
      noteAr:
        'أرقام مفصولة تجريبي/حقيقي صراحة؛ التجريبي موسوم ولا يُحتسب جاهزية إطلاق، وقائمة إطلاق صنعاء 0/13.',
    };
  }

  async adminAudit(query: Record<string, unknown>) {
    rejectUnknownQuery(query, ['page', 'pageSize']);
    const { page, pageSize } = pageParams(query);
    const [total, rows] = await Promise.all([
      this.prisma.onboardingAuditLog.count(),
      this.prisma.onboardingAuditLog.findMany({
        orderBy: { seq: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      entries: rows.map((row) => ({
        id: row.id,
        entityType: row.entityType,
        entityId: row.entityId,
        action: row.action,
        actorUserId: row.actorUserId,
        actorRole: row.actorRole,
        reason: row.reason,
        at: row.at.toISOString(),
      })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }
}
