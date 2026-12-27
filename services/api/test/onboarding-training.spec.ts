import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { seedDatabase } from '../prisma/seed';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 40: تهيئة بائع وسائق وتدريب تشغيلي ضد PostgreSQL حقيقي
 * معزول. مستندات وصفية فقط بلا ملفات/هوية، دروس واختبار قصير
 * بلا كشف إجابات، اعتماد/رفض بسبب وإعادة تقديم، شهادة داخلية
 * عند الإكمال فقط، عزل وصلاحيات فرعية وفصل تجريبي/حقيقي
 * وتزامن وتدقيق موحد وتنبيه Outbox بلا تكرار. كل المحتوى
 * والحسابات تجريبية موسومة عدا سائق حقيقي منشأ لاختبار الفصل.
 */
describe('Seller/driver onboarding training (batch 40)', () => {
  jest.setTimeout(60_000);
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let customerToken: string;
  let sellerToken: string;
  let seller2Token: string;
  let driverToken: string;
  let driver2Token: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const key = (prefix: string) => `${prefix}-${randomUUID()}`;

  async function login(phone: string): Promise<string> {
    await prisma.otpChallenge.deleteMany({ where: { phone: `+967${phone}` } });
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  async function inviteAndLogin(phone: string, staffRole: string): Promise<string> {
    await http().post('/admin/staff/invite').set(bearer(adminToken))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` }).expect(200);
    return login(phone);
  }
  async function mine(token: string, role: 'seller' | 'driver') {
    const res = await http().get(`/${role}/onboarding`)
      .set(bearer(token)).expect(200);
    return res.body.data;
  }
  async function enroll(token: string, role: 'seller' | 'driver', k = key('enroll')) {
    const res = await http().post(`/${role}/onboarding/enroll`)
      .set(bearer(token)).send({ idempotencyKey: k }).expect(200);
    return res.body.data;
  }
  async function submitRequiredDocuments(token: string, role: 'seller' | 'driver') {
    const data = await mine(token, role);
    for (const doc of data.documents.filter((d: { isRequired: boolean }) => d.isRequired)) {
      await http().post(`/${role}/onboarding/documents/${doc.requirementId}`)
        .set(bearer(token))
        .send({
          description: 'وصف نصي لحالة المستند دون أي رقم أو ملف',
          externalRef: 'REF-DESCRIPTIVE-1',
        }).expect(200);
    }
    return mine(token, role);
  }
  async function completeLessons(token: string, role: 'seller' | 'driver') {
    const data = await mine(token, role);
    for (const lesson of data.lessons) {
      await http().post(`/${role}/onboarding/lessons/${lesson.id}/complete`)
        .set(bearer(token)).send({}).expect(200);
    }
    return mine(token, role);
  }
  async function answers(role: 'seller' | 'driver', correct: boolean) {
    const questions = await prisma.onboardingQuizQuestion.findMany({
      where: { track: { role } },
      orderBy: { sortOrder: 'asc' },
    });
    return questions.map((q) => ({
      questionId: q.id,
      optionIndex: correct
        ? q.correctIndex
        : (q.correctIndex + 1) % (q.options as string[]).length,
    }));
  }
  async function passQuiz(token: string, role: 'seller' | 'driver') {
    const res = await http().post(`/${role}/onboarding/quiz/submit`)
      .set(bearer(token))
      .send({ answers: await answers(role, true), idempotencyKey: key('quiz') })
      .expect(200);
    expect(res.body.data.attempt.passed).toBe(true);
    return res.body.data;
  }
  async function readyToSubmit(token: string, role: 'seller' | 'driver') {
    await enroll(token, role);
    await submitRequiredDocuments(token, role);
    await completeLessons(token, role);
    await passQuiz(token, role);
    const data = await mine(token, role);
    expect(data.readiness.canSubmit).toBe(true);
    return data;
  }
  async function submit(token: string, role: 'seller' | 'driver', k = key('submit')) {
    const res = await http().post(`/${role}/onboarding/submit`)
      .set(bearer(token)).send({ idempotencyKey: k }).expect(200);
    return res.body.data;
  }
  async function adminDetail(enrollmentId: string, token = adminToken) {
    const res = await http().get(`/admin/onboarding/enrollments/${enrollmentId}`)
      .set(bearer(token)).expect(200);
    return res.body.data;
  }
  async function approveAllDocuments(enrollmentId: string, token = adminToken) {
    let detail = await adminDetail(enrollmentId, token);
    for (const doc of detail.documents) {
      if (doc.submission && doc.status === 'submitted') {
        const res = await http()
          .post(`/admin/onboarding/enrollments/${enrollmentId}/documents/${doc.submission.id}/review`)
          .set(bearer(token))
          .send({
            decision: 'approve',
            version: detail.enrollment.version,
            reason: 'مستند وصفي واضح ومعتمد للتهيئة',
          }).expect(200);
        detail = res.body.data;
      }
    }
    return detail;
  }
  async function approveEnrollment(enrollmentId: string, token = adminToken) {
    const detail = await approveAllDocuments(enrollmentId, token);
    const res = await http()
      .post(`/admin/onboarding/enrollments/${enrollmentId}/approve`)
      .set(bearer(token))
      .send({
        version: detail.enrollment.version,
        reason: 'تهيئة مكتملة: مستندات معتمدة ودروس واختبار مجتاز',
      }).expect(200);
    return res.body.data;
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    adminToken = await login('770000004');
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    driverToken = await login('770000005');
    driver2Token = await login('770000007');
  });

  afterAll(async () => { await app.close(); });

  it('Seed كتالوج تجريبي موسوم: مساران وخطوات ودروس وأسئلة بلا تقدم أو شهادات ولا إجابات مكشوفة', async () => {
    expect(await prisma.onboardingTrack.count()).toBe(2);
    expect(await prisma.onboardingStep.count()).toBe(10);
    expect(await prisma.onboardingDocumentRequirement.count()).toBe(8);
    expect(await prisma.onboardingLesson.count()).toBe(6);
    expect(await prisma.onboardingQuizQuestion.count()).toBe(10);
    expect(await prisma.onboardingEnrollment.count()).toBe(0);
    expect(await prisma.onboardingQuizAttempt.count()).toBe(0);
    expect(await prisma.onboardingCertificate.count()).toBe(0);

    const data = await mine(sellerToken, 'seller');
    expect(data.status).toBe('not_started');
    expect(data.enrollment).toBeNull();
    expect(data.track).toMatchObject({
      role: 'seller', isDemo: true, isActive: true,
      passScorePercent: 70, maxQuizAttempts: 3,
      certificateValidityDays: 365,
    });
    expect(data.track.disclaimerAr).toContain('ليست شرط تفعيل');
    expect(data.steps.map((s: { kind: string }) => s.kind)).toEqual([
      'profile', 'documents', 'training', 'quiz', 'review',
    ]);
    expect(data.documents.filter((d: { isRequired: boolean }) => d.isRequired))
      .toHaveLength(2);
    expect(data.quiz.questions).toHaveLength(5);
    expect(JSON.stringify(data)).not.toContain('correctIndex');
    expect(data.certificate).toBeNull();
    expect(data.readiness.canSubmit).toBe(false);
  });

  it('بائع يكمل تهيئة وتدريباً واختباراً واعتماداً وشهادة تجريبية واحدة بلا ازدواج', async () => {
    const enrollKey = key('enroll');
    const first = await enroll(sellerToken, 'seller', enrollKey);
    expect(first.created).toBe(true);
    expect(first.status).toBe('not_started');
    expect(first.enrollment).toMatchObject({
      role: 'seller', sellerId: 'seller-alnoor-demo', isDemo: true,
    });
    const replay = await enroll(sellerToken, 'seller', enrollKey);
    expect(replay).toMatchObject({
      created: false, alreadyEnrolled: true, idempotentReplay: true,
    });
    const duplicate = await enroll(sellerToken, 'seller');
    expect(duplicate.alreadyEnrolled).toBe(true);
    expect(await prisma.onboardingEnrollment.count()).toBe(1);

    await submitRequiredDocuments(sellerToken, 'seller');
    await completeLessons(sellerToken, 'seller');
    // رسوب أولاً بلا كشف إجابات، ثم نجاح.
    const failed = await http().post('/seller/onboarding/quiz/submit')
      .set(bearer(sellerToken))
      .send({ answers: await answers('seller', false), idempotencyKey: key('quiz') })
      .expect(200);
    expect(failed.body.data.attempt).toMatchObject({
      passed: false, scorePercent: 0, attemptNumber: 1,
    });
    expect(JSON.stringify(failed.body)).not.toContain('correctIndex');
    await passQuiz(sellerToken, 'seller');

    const submitted = await submit(sellerToken, 'seller');
    expect(submitted.status).toBe('submitted');
    expect(submitted.certificate).toBeNull();
    const enrollmentId = submitted.enrollment.id as string;

    // لا اعتماد قبل اعتماد المستندات المطلوبة.
    const detail = await adminDetail(enrollmentId);
    const early = await http()
      .post(`/admin/onboarding/enrollments/${enrollmentId}/approve`)
      .set(bearer(adminToken))
      .send({ version: detail.enrollment.version, reason: 'اعتماد مبكر للاختبار' });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('ONBOARDING_NOT_READY_FOR_APPROVAL');
    // ولا شهادة قبل الاعتماد والإكمال.
    const earlyComplete = await http().post('/seller/onboarding/complete')
      .set(bearer(sellerToken)).send({ idempotencyKey: key('complete') });
    expect(earlyComplete.status).toBe(409);
    expect(await prisma.onboardingCertificate.count()).toBe(0);

    const approved = await approveEnrollment(enrollmentId);
    expect(approved.status).toBe('approved');
    expect(approved.certificate).toBeNull();

    const completed = await http().post('/seller/onboarding/complete')
      .set(bearer(sellerToken)).send({ idempotencyKey: key('complete') })
      .expect(200);
    expect(completed.body.data.status).toBe('completed');
    expect(completed.body.data.certificate).toMatchObject({ isDemo: true });
    expect(completed.body.data.certificate.code).toMatch(/^YM-ONB-S-[0-9A-F]{10}$/);
    expect(completed.body.data.certificate.noteAr).toContain('ليست شهادة رسمية');
    const again = await http().post('/seller/onboarding/complete')
      .set(bearer(sellerToken)).send({ idempotencyKey: key('complete') })
      .expect(200);
    expect(again.body.data.created).toBe(false);
    expect(again.body.data.certificate.code)
      .toBe(completed.body.data.certificate.code);
    expect(await prisma.onboardingCertificate.count()).toBe(1);
    expect((await mine(sellerToken, 'seller')).steps
      .every((s: { status: string }) => s.status === 'completed')).toBe(true);
  });

  it('سائق: رفض مستند بسبب ثم إعادة تقديم واعتماد وإكمال', async () => {
    await readyToSubmit(driverToken, 'driver');
    const submitted = await submit(driverToken, 'driver');
    const enrollmentId = submitted.enrollment.id as string;
    let detail = await adminDetail(enrollmentId);
    const license = detail.documents.find(
      (d: { code: string }) => d.code === 'driving_license',
    );
    const rejected = await http()
      .post(`/admin/onboarding/enrollments/${enrollmentId}/documents/${license.submission.id}/review`)
      .set(bearer(adminToken))
      .send({
        decision: 'reject',
        version: detail.enrollment.version,
        reason: 'وصف الرخصة غير واضح: اذكر حالتها وفئتها نصياً',
      }).expect(200);
    expect(rejected.body.data.status).toBe('resubmission_required');
    expect(rejected.body.data.enrollment.decisionReason).toContain('وصف الرخصة');
    const mineAfter = await mine(driverToken, 'driver');
    expect(mineAfter.documents.find(
      (d: { code: string }) => d.code === 'driving_license',
    ).status).toBe('rejected');

    await http().post(`/driver/onboarding/documents/${license.requirementId}`)
      .set(bearer(driverToken))
      .send({ description: 'رخصة قيادة سارية فئة خصوصي، أعرضها عند الطلب الرسمي' })
      .expect(200);
    const resubmitted = await submit(driverToken, 'driver');
    expect(resubmitted.status).toBe('submitted');
    expect(resubmitted.enrollment.submissionCount).toBe(2);
    detail = await approveEnrollment(enrollmentId);
    expect(detail.status).toBe('approved');
    const completed = await http().post('/driver/onboarding/complete')
      .set(bearer(driverToken)).send({ idempotencyKey: key('complete') })
      .expect(200);
    expect(completed.body.data.certificate.code).toMatch(/^YM-ONB-D-/);
    expect(completed.body.data.certificate.isDemo).toBe(true);
  });

  it('رفض تهيئة كاملة بسبب موثق ثم إعادة تقديم واعتماد', async () => {
    await readyToSubmit(seller2Token, 'seller');
    const submitted = await submit(seller2Token, 'seller');
    const enrollmentId = submitted.enrollment.id as string;
    const detail = await adminDetail(enrollmentId);
    const noReason = await http()
      .post(`/admin/onboarding/enrollments/${enrollmentId}/reject`)
      .set(bearer(adminToken))
      .send({ version: detail.enrollment.version });
    expect(noReason.status).toBe(400);
    expect(noReason.body.code).toBe('REASON_REQUIRED');
    const rejected = await http()
      .post(`/admin/onboarding/enrollments/${enrollmentId}/reject`)
      .set(bearer(adminToken))
      .send({
        version: detail.enrollment.version,
        reason: 'راجع وصف موقع المتجر وحدّثه قبل إعادة التقديم',
      }).expect(200);
    expect(rejected.body.data.status).toBe('resubmission_required');
    const resubmitted = await submit(seller2Token, 'seller');
    expect(resubmitted.enrollment.submissionCount).toBe(2);
    expect((await approveEnrollment(enrollmentId)).status).toBe('approved');
  });

  it('عزل كامل: عميل وبائع/سائق متقاطعان 403 وتقدم غيرك غير ظاهر ومستند مسار آخر 404', async () => {
    await enroll(sellerToken, 'seller');
    await submitRequiredDocuments(sellerToken, 'seller');
    for (const [token, path] of [
      [customerToken, '/seller/onboarding'],
      [customerToken, '/driver/onboarding'],
      [sellerToken, '/driver/onboarding'],
      [driverToken, '/seller/onboarding'],
      [adminToken, '/seller/onboarding'],
    ] as const) {
      const res = await http().get(path).set(bearer(token));
      expect(res.status).toBe(403);
    }
    const other = await mine(seller2Token, 'seller');
    expect(other.status).toBe('not_started');
    expect(other.enrollment).toBeNull();
    expect(other.documents.every(
      (d: { status: string }) => d.status === 'pending',
    )).toBe(true);
    // مستند من مسار السائق داخل مسار البائع: 404 لا تسريب.
    const driverData = await mine(driverToken, 'driver');
    const cross = await http()
      .post(`/seller/onboarding/documents/${driverData.documents[0].requirementId}`)
      .set(bearer(sellerToken))
      .send({ description: 'وصف نصي عابر للمسارات للاختبار' });
    expect(cross.status).toBe(404);
    const unknown = await http()
      .get('/admin/onboarding/enrollments/nonexistent-id')
      .set(bearer(adminToken));
    expect(unknown.status).toBe(404);
    const unauthenticated = await http().get('/seller/onboarding');
    expect(unauthenticated.status).toBe(401);
  });

  it('مستندات وصفية فقط: حقول حساسة ومجهولة وأرقام طويلة وروابط ملفات مرفوضة', async () => {
    const data = await enroll(driverToken, 'driver');
    const requirementId = data.documents[0].requirementId as string;
    for (const [body, code] of [
      [{ description: 'وصف صالح نصياً', nationalId: '123456789' },
        'SENSITIVE_FIELD_NOT_ALLOWED'],
      [{ description: 'وصف صالح نصياً', fileUrl: 'https://example.invalid/x.png' },
        'SENSITIVE_FIELD_NOT_ALLOWED'],
      [{ description: 'وصف صالح نصياً', licenseNumber: 'ABC123' },
        'SENSITIVE_FIELD_NOT_ALLOWED'],
      [{ description: 'وصف صالح نصياً', somethingElse: true }, 'UNKNOWN_FIELD'],
      [{ description: 'رقم رخصتي 123456789 كما هو' },
        'SENSITIVE_CONTENT_NOT_ALLOWED'],
      [{ description: 'وصف صالح', externalRef: '123456789' },
        'SENSITIVE_CONTENT_NOT_ALLOWED'],
      [{ description: 'وصف صالح', externalRef: 'https://example.invalid/doc' },
        'SENSITIVE_CONTENT_NOT_ALLOWED'],
      [{ description: 'قصير' }, null], // وصف قصير لكنه >=3 فيقبل؛ يتحقق أدناه
    ] as const) {
      const res = await http()
        .post(`/driver/onboarding/documents/${requirementId}`)
        .set(bearer(driverToken)).send(body);
      if (code) {
        expect(res.status).toBe(400);
        expect(res.body.code).toBe(code);
      }
    }
    const stored = await prisma.onboardingDocumentSubmission.findMany();
    expect(JSON.stringify(stored)).not.toContain('123456789');
    // حقل مجهول في التسجيل والاختبار أيضاً.
    const badEnroll = await http().post('/driver/onboarding/enroll')
      .set(bearer(driver2Token))
      .send({ idempotencyKey: key('enroll'), passportNumber: 'X123' });
    expect(badEnroll.status).toBe(400);
    expect(badEnroll.body.code).toBe('SENSITIVE_FIELD_NOT_ALLOWED');
  });

  it('اختبار قصير: دروس قبل الاختبار وحد محاولات وتصفير إدارة وعدم تكرار بمفتاح', async () => {
    await enroll(driverToken, 'driver');
    const early = await http().post('/driver/onboarding/quiz/submit')
      .set(bearer(driverToken))
      .send({ answers: await answers('driver', true), idempotencyKey: key('quiz') });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('ONBOARDING_LESSONS_INCOMPLETE');

    await completeLessons(driverToken, 'driver');
    const incomplete = await http().post('/driver/onboarding/quiz/submit')
      .set(bearer(driverToken))
      .send({
        answers: (await answers('driver', true)).slice(0, 3),
        idempotencyKey: key('quiz'),
      });
    expect(incomplete.status).toBe(400);

    const failKey = key('quiz');
    const failAnswers = await answers('driver', false);
    const first = await http().post('/driver/onboarding/quiz/submit')
      .set(bearer(driverToken))
      .send({ answers: failAnswers, idempotencyKey: failKey }).expect(200);
    expect(first.body.data.attempt.passed).toBe(false);
    const replay = await http().post('/driver/onboarding/quiz/submit')
      .set(bearer(driverToken))
      .send({ answers: failAnswers, idempotencyKey: failKey }).expect(200);
    expect(replay.body.data.idempotentReplay).toBe(true);
    expect(await prisma.onboardingQuizAttempt.count()).toBe(1);
    const reused = await http().post('/driver/onboarding/quiz/submit')
      .set(bearer(driverToken))
      .send({ answers: await answers('driver', true), idempotencyKey: failKey });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    for (let i = 0; i < 2; i += 1) {
      await http().post('/driver/onboarding/quiz/submit')
        .set(bearer(driverToken))
        .send({ answers: failAnswers, idempotencyKey: key('quiz') }).expect(200);
    }
    const exhausted = await http().post('/driver/onboarding/quiz/submit')
      .set(bearer(driverToken))
      .send({ answers: await answers('driver', true), idempotencyKey: key('quiz') });
    expect(exhausted.status).toBe(409);
    expect(exhausted.body.code).toBe('ONBOARDING_QUIZ_ATTEMPTS_EXHAUSTED');
    expect((await mine(driverToken, 'driver')).quiz.attemptsRemaining).toBe(0);

    const enrollmentId = (await mine(driverToken, 'driver')).enrollment.id;
    const detail = await adminDetail(enrollmentId);
    await http().post(`/admin/onboarding/enrollments/${enrollmentId}/reset-quiz`)
      .set(bearer(adminToken))
      .send({
        version: detail.enrollment.version,
        reason: 'تصفير محاولات بعد تدريب إضافي موثق',
      }).expect(200);
    expect((await mine(driverToken, 'driver')).quiz.attemptsRemaining).toBe(3);
    await passQuiz(driverToken, 'driver');
    // المحاولات القديمة باقية مسجلة.
    expect(await prisma.onboardingQuizAttempt.count()).toBe(4);
    const again = await http().post('/driver/onboarding/quiz/submit')
      .set(bearer(driverToken))
      .send({ answers: await answers('driver', true), idempotencyKey: key('quiz') });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ONBOARDING_QUIZ_ALREADY_PASSED');
  });

  it('تقديم ناقص مرفوض بمواضع نقص معلنة وإكمال قبل اعتماد مرفوض', async () => {
    await enroll(sellerToken, 'seller');
    const res = await http().post('/seller/onboarding/submit')
      .set(bearer(sellerToken)).send({ idempotencyKey: key('submit') });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ONBOARDING_INCOMPLETE');
    expect(res.body.messageAr).toContain('المستندات');
    const complete = await http().post('/seller/onboarding/complete')
      .set(bearer(sellerToken)).send({ idempotencyKey: key('complete') });
    expect(complete.status).toBe(409);
    expect(complete.body.code).toBe('ONBOARDING_NOT_APPROVED');
  });

  it('تزامن: تسجيل وتقديم واختبار وقرارات إدارة متزامنة بلا ازدواج والخاسر 409', async () => {
    const enrolls = await Promise.all([
      http().post('/seller/onboarding/enroll').set(bearer(sellerToken))
        .send({ idempotencyKey: key('enroll') }),
      http().post('/seller/onboarding/enroll').set(bearer(sellerToken))
        .send({ idempotencyKey: key('enroll') }),
    ]);
    expect(enrolls.map((r) => r.status)).toEqual([200, 200]);
    expect(await prisma.onboardingEnrollment.count()).toBe(1);

    await submitRequiredDocuments(sellerToken, 'seller');
    await completeLessons(sellerToken, 'seller');
    const quizKey = key('quiz');
    const quizAnswers = await answers('seller', true);
    const quizzes = await Promise.all([
      http().post('/seller/onboarding/quiz/submit').set(bearer(sellerToken))
        .send({ answers: quizAnswers, idempotencyKey: quizKey }),
      http().post('/seller/onboarding/quiz/submit').set(bearer(sellerToken))
        .send({ answers: quizAnswers, idempotencyKey: quizKey }),
    ]);
    expect(quizzes.map((r) => r.status)).toEqual([200, 200]);
    expect(await prisma.onboardingQuizAttempt.count()).toBe(1);

    const submitKey = key('submit');
    const submits = await Promise.all([
      http().post('/seller/onboarding/submit').set(bearer(sellerToken))
        .send({ idempotencyKey: submitKey }),
      http().post('/seller/onboarding/submit').set(bearer(sellerToken))
        .send({ idempotencyKey: submitKey }),
    ]);
    expect(submits.map((r) => r.status)).toEqual([200, 200]);
    const enrollment = await prisma.onboardingEnrollment.findFirstOrThrow();
    expect(enrollment.submissionCount).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'onboarding_submitted' },
    })).toBe(1); // مالك تجريبي واحد مؤهل للمراجعة

    await approveAllDocuments(enrollment.id);
    const detail = await adminDetail(enrollment.id);
    const decisions = await Promise.all([
      http().post(`/admin/onboarding/enrollments/${enrollment.id}/approve`)
        .set(bearer(adminToken))
        .send({ version: detail.enrollment.version, reason: 'اعتماد متزامن أول' }),
      http().post(`/admin/onboarding/enrollments/${enrollment.id}/reject`)
        .set(bearer(adminToken))
        .send({ version: detail.enrollment.version, reason: 'رفض متزامن ثانٍ' }),
    ]);
    expect(decisions.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = decisions.find((r) => r.status === 409)!;
    expect(loser.body.code).toBe('ONBOARDING_VERSION_CONFLICT');
  });

  it('صلاحيات فرعية فشل-مغلق: مالية وتقارير بلا وصول ودعم قراءة ومراجعة مراجعة وعمليات ضبط', async () => {
    await readyToSubmit(driverToken, 'driver');
    const submitted = await submit(driverToken, 'driver');
    const enrollmentId = submitted.enrollment.id as string;
    const finance = await inviteAndLogin('770000101', 'finance');
    const readonly = await inviteAndLogin('770000102', 'readonly');
    const support = await inviteAndLogin('770000103', 'support');
    const reviewer = await inviteAndLogin('770000104', 'reviewer');
    const operations = await inviteAndLogin('770000105', 'operations');

    for (const token of [finance, readonly]) {
      for (const path of [
        '/admin/onboarding/tracks',
        '/admin/onboarding/enrollments',
        '/admin/onboarding/report',
        '/admin/onboarding/certificates',
        '/admin/onboarding/audit',
      ]) {
        const res = await http().get(path).set(bearer(token));
        expect(res.status).toBe(403);
      }
    }
    await http().get('/admin/onboarding/enrollments')
      .set(bearer(support)).expect(200);
    const detail = await adminDetail(enrollmentId, support);
    const supportApprove = await http()
      .post(`/admin/onboarding/enrollments/${enrollmentId}/approve`)
      .set(bearer(support))
      .send({ version: detail.enrollment.version, reason: 'محاولة دعم بلا صلاحية مراجعة' });
    expect(supportApprove.status).toBe(403);

    const tracks = await http().get('/admin/onboarding/tracks')
      .set(bearer(reviewer)).expect(200);
    const driverTrack = tracks.body.data.tracks
      .find((t: { role: string }) => t.role === 'driver');
    const reviewerPatch = await http()
      .patch(`/admin/onboarding/tracks/${driverTrack.id}`)
      .set(bearer(reviewer))
      .send({
        passScorePercent: 80, version: driverTrack.version,
        reason: 'محاولة مراجعة ضبط مسار بلا صلاحية كتابة',
      });
    expect(reviewerPatch.status).toBe(403);
    // المراجعة تراجع وتعتمد فعلياً.
    expect((await approveEnrollment(enrollmentId, reviewer)).status)
      .toBe('approved');
    // العمليات تضبط المسار.
    const patched = await http()
      .patch(`/admin/onboarding/tracks/${driverTrack.id}`)
      .set(bearer(operations))
      .send({
        passScorePercent: 80, version: driverTrack.version,
        reason: 'رفع درجة نجاح مسار السائق بقرار تشغيلي موثق',
      }).expect(200);
    expect(patched.body.data.passScorePercent).toBe(80);
  });

  it('ضبط مسار بإصدار وسبب وإعادة Seed لا تصفّر تعديل الإدارة ولا التقدم', async () => {
    await enroll(sellerToken, 'seller');
    const tracks = await http().get('/admin/onboarding/tracks')
      .set(bearer(adminToken)).expect(200);
    const sellerTrack = tracks.body.data.tracks
      .find((t: { role: string }) => t.role === 'seller');
    const stale = await http()
      .patch(`/admin/onboarding/tracks/${sellerTrack.id}`)
      .set(bearer(adminToken))
      .send({
        maxQuizAttempts: 5, version: sellerTrack.version + 9,
        reason: 'إصدار قديم للاختبار',
      });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('ONBOARDING_VERSION_CONFLICT');
    const invalid = await http()
      .patch(`/admin/onboarding/tracks/${sellerTrack.id}`)
      .set(bearer(adminToken))
      .send({
        passScorePercent: 101, version: sellerTrack.version,
        reason: 'درجة غير صالحة للاختبار',
      });
    expect(invalid.status).toBe(400);
    await http().patch(`/admin/onboarding/tracks/${sellerTrack.id}`)
      .set(bearer(adminToken))
      .send({
        maxQuizAttempts: 5, certificateValidityDays: null,
        version: sellerTrack.version,
        reason: 'محاولات أوسع وشهادة بلا انتهاء بقرار إدارة موثق',
      }).expect(200);

    await seedDatabase(prisma);
    await seedDatabase(prisma);
    const after = await mine(sellerToken, 'seller');
    expect(after.track.maxQuizAttempts).toBe(5);
    expect(after.track.certificateValidityDays).toBeNull();
    expect(after.enrollment).not.toBeNull();
    expect(await prisma.onboardingTrack.count()).toBe(2);
    expect(await prisma.onboardingEnrollment.count()).toBe(1);
  });

  it('فصل تجريبي/حقيقي في القوائم والتقرير والشهادات', async () => {
    // سائق حقيقي منشأ لاختبار الفصل فقط (غير تجريبي).
    await prisma.user.create({
      data: {
        id: 'user-real-driver-test', phone: '+967770000201',
        nameAr: 'سائق حقيقي اختبار فصل', role: 'driver', isDemo: false,
      },
    });
    const realDriverToken = await login('770000201');
    await readyToSubmit(realDriverToken, 'driver');
    const realSubmitted = await submit(realDriverToken, 'driver');
    expect(realSubmitted.enrollment.isDemo).toBe(false);
    await approveEnrollment(realSubmitted.enrollment.id);
    const realCompleted = await http().post('/driver/onboarding/complete')
      .set(bearer(realDriverToken)).send({ idempotencyKey: key('complete') })
      .expect(200);
    expect(realCompleted.body.data.certificate.isDemo).toBe(false);

    await enroll(sellerToken, 'seller'); // تجريبي موسوم

    const demoList = await http()
      .get('/admin/onboarding/enrollments?scope=demo')
      .set(bearer(adminToken)).expect(200);
    expect(demoList.body.data).toHaveLength(1);
    expect(demoList.body.data[0].isDemo).toBe(true);
    const realList = await http()
      .get('/admin/onboarding/enrollments?scope=real&role=driver&status=completed')
      .set(bearer(adminToken)).expect(200);
    expect(realList.body.data).toHaveLength(1);
    expect(realList.body.data[0].isDemo).toBe(false);
    expect(realList.body.data[0].phoneMasked).toContain('*****');
    expect(JSON.stringify(realList.body)).not.toContain('+967770000201');

    const report = await http().get('/admin/onboarding/report?scope=all')
      .set(bearer(adminToken)).expect(200);
    expect(report.body.data).toMatchObject({
      enrollmentsDemo: 1, enrollmentsReal: 1,
      certificatesDemo: 0, certificatesReal: 1,
    });
    const realCerts = await http()
      .get('/admin/onboarding/certificates?scope=real')
      .set(bearer(adminToken)).expect(200);
    expect(realCerts.body.data).toHaveLength(1);
    const demoCerts = await http()
      .get('/admin/onboarding/certificates?scope=demo')
      .set(bearer(adminToken)).expect(200);
    expect(demoCerts.body.data).toHaveLength(0);
  });

  it('تدقيق موحد بمصدر جديد وتنبيهات Outbox عند تقديم واعتماد وإكمال بلا تكرار', async () => {
    await readyToSubmit(sellerToken, 'seller');
    const submitKey = key('submit');
    const submitted = await submit(sellerToken, 'seller', submitKey);
    const enrollmentId = submitted.enrollment.id as string;
    const replay = await http().post('/seller/onboarding/submit')
      .set(bearer(sellerToken)).send({ idempotencyKey: submitKey }).expect(200);
    expect(replay.body.data.idempotentReplay).toBe(true);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'onboarding_submitted', aggregateId: enrollmentId },
    })).toBe(1);

    await approveEnrollment(enrollmentId);
    await http().post('/seller/onboarding/complete')
      .set(bearer(sellerToken)).send({ idempotencyKey: key('complete') })
      .expect(200);
    await http().post('/seller/onboarding/complete')
      .set(bearer(sellerToken)).send({ idempotencyKey: key('complete') })
      .expect(200);
    for (const type of [
      'onboarding_approved', 'onboarding_completed',
      'onboarding_document_approved',
    ]) {
      const count = await prisma.outboxEvent.count({
        where: { eventType: type, aggregateId: enrollmentId },
      });
      expect(count).toBeGreaterThanOrEqual(1);
    }
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'onboarding_completed', aggregateId: enrollmentId },
    })).toBe(1);

    const unified = await http()
      .get('/admin/audit?source=onboarding_training&pageSize=100')
      .set(bearer(adminToken)).expect(200);
    const actions = unified.body.data.map((e: { action: string }) => e.action);
    for (const action of [
      'enrolled', 'document_submitted', 'lesson_completed',
      'quiz_passed', 'submitted', 'document_approved', 'approved',
      'completed_certificate_issued',
    ]) {
      expect(actions).toContain(action);
    }
    expect(unified.body.data.every(
      (e: { source: string }) => e.source === 'onboarding_training',
    )).toBe(true);

    const audit = await http().get('/admin/onboarding/audit?pageSize=5')
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data).toHaveLength(5);
    expect(audit.body.meta.total).toBeGreaterThan(5);
  });

  it('فلاتر وترقيم وبحث وأخطاء صارمة في قوائم الإدارة', async () => {
    await enroll(sellerToken, 'seller');
    await enroll(driverToken, 'driver');
    await enroll(driver2Token, 'driver');
    const page1 = await http()
      .get('/admin/onboarding/enrollments?page=1&pageSize=2')
      .set(bearer(adminToken)).expect(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta).toMatchObject({ total: 3, totalPages: 2 });
    const page2 = await http()
      .get('/admin/onboarding/enrollments?page=2&pageSize=2')
      .set(bearer(adminToken)).expect(200);
    expect(page2.body.data).toHaveLength(1);
    const drivers = await http()
      .get('/admin/onboarding/enrollments?role=driver&status=not_started&scope=demo')
      .set(bearer(adminToken)).expect(200);
    expect(drivers.body.data).toHaveLength(2);
    const search = await http()
      .get(`/admin/onboarding/enrollments?search=${encodeURIComponent('النور')}`)
      .set(bearer(adminToken)).expect(200);
    expect(search.body.data).toHaveLength(1);
    expect(search.body.data[0].sellerNameAr).toContain('النور');

    for (const path of [
      '/admin/onboarding/enrollments?role=customer',
      '/admin/onboarding/enrollments?status=bogus',
      '/admin/onboarding/enrollments?scope=bogus',
      '/admin/onboarding/enrollments?page=0',
      '/admin/onboarding/enrollments?pageSize=101',
      '/admin/onboarding/enrollments?unknown=1',
      '/admin/onboarding/report?scope=bogus',
      '/admin/onboarding/certificates?role=admin',
    ]) {
      const res = await http().get(path).set(bearer(adminToken));
      expect(res.status).toBe(400);
    }
  });
});
