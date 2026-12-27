'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildQuizAnswersBody, dateTime, onboardingEditable,
  onboardingProgressPercent, onboardingScopeLabel,
  ONBOARDING_STATUS_LABEL, ONBOARDING_STEP_STATUS_LABEL,
  type OnboardingDetail,
} from '@/lib/logic';

/**
 * الدفعة 40: قسم «التهيئة والتدريب» للبائع/السائق عبر BFF
 * بكوكيز httpOnly وبلا رموز جلسة في الجسم. مستندات وصفية فقط
 * (بلا ملفات وبلا أرقام هوية/جواز/رخصة)، دروس واختبار قصير
 * بلا كشف إجابات، وشهادة داخلية عند الإكمال. الفرض خادمي.
 */
const newKey = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export default function OnboardingTraining({
  role, say,
}: {
  role: 'seller' | 'driver';
  say: (m: string, e?: boolean) => void;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const base = `${role}/onboarding`;
  const [data, setData] = useState<OnboardingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [docForms, setDocForms] = useState<Record<string, { description: string; externalRef: string }>>({});
  const [chosen, setChosen] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await fetch(`/api/${base}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setData(b.data as OnboardingDetail);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.onboarding.could-not-load-onboarding-and-training'));
    } finally { setLoading(false); }
  }, [base]);

  useEffect(() => { void load(); }, [load]);

  const act = async (
    busyKey: string,
    path: string,
    body: unknown,
    success: string,
  ) => {
    setBusy(busyKey);
    try {
      const r = await fetch(`/api/${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setData(b.data as OnboardingDetail);
      say(success);
      return b.data as OnboardingDetail;
    } catch (e) {
      say(e instanceof Error ? e.message : tt('seller.app.could-not-complete-the-action'), true);
      return null;
    } finally { setBusy(''); }
  };

  if (loading && !data) {
    return <div className="state" role="status" aria-live="polite">{tt('seller.onboarding.loading-onboarding-and-training')}</div>;
  }
  if (error && !data) {
    return (
      <section className="panel" style={{ marginTop: 22 }}>
        <h2>{tt('seller.onboarding.onboarding-training')}</h2>
        <p role="alert">{error}</p>
        <button type="button" className="btn" onClick={() => void load()}>{tt('seller.app.retry')}</button>
      </section>
    );
  }
  if (!data) return null;

  const editable = onboardingEditable(data.status);
  const enrolled = !!data.enrollment;

  return (
    <section style={{ marginTop: 22 }} aria-labelledby="onboarding-title">
      <div className="panel">
        <h2 id="onboarding-title" style={{ marginTop: 0 }}>{tt('seller.onboarding.onboarding-training')}</h2>
        <p>{dataText(data.track.titleAr, data.track.titleEn)}</p>
        <p>{data.track.descriptionAr}</p>
        <p>
          <strong>{tt('seller.onboarding.status')}</strong>{' '}
          {ONBOARDING_STATUS_LABEL[data.status] ?? dataText(data.statusLabelAr, data.statusLabelEn)}
          {data.enrollment ? ` — ${onboardingScopeLabel(data.enrollment.isDemo)}` : ''}
          {tt('seller.onboarding.step-progress', { v0: String(onboardingProgressPercent(data)) })}
        </p>
        <p role="note">{dataText(data.track.disclaimerAr, data.track.disclaimerEn)}</p>
        {data.enrollment?.decisionReason && data.status === 'resubmission_required' ? (
          <p role="alert">{tt('seller.onboarding.admin-note', { v0: String(data.enrollment.decisionReason) })}</p>
        ) : null}
        {!enrolled ? (
          <button
            type="button" className="btn" disabled={!!busy || !data.track.isActive}
            onClick={() => void act('enroll', '/enroll', { idempotencyKey: newKey('enroll') }, tt('seller.onboarding.your-onboarding-started-complete-the-descriptive-documents'))}
          >
            {data.track.isActive ? tt('seller.onboarding.start-onboarding-and-training') : tt('seller.onboarding.onboarding-path-is-currently-disabled')}
          </button>
        ) : null}
        <ol>
          {data.steps.map((step) => (
            <li key={step.id}>
              <strong>{step.titleAr}</strong>
              {` — ${ONBOARDING_STEP_STATUS_LABEL[step.status] ?? step.status}`}
              <div>{step.descriptionAr}</div>
            </li>
          ))}
        </ol>
      </div>

      {enrolled ? (
        <>
          <div className="panel" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{tt('seller.onboarding.descriptive-documents')}</h3>
            <p>{tt('seller.onboarding.text-description-and-non-sensitive-external-reference')}</p>
            {data.documents.map((doc) => {
              const form = docForms[doc.requirementId] ?? {
                description: doc.submission?.description ?? '',
                externalRef: doc.submission?.externalRef ?? '',
              };
              const canEdit = editable && doc.status !== 'approved';
              return (
                <div key={doc.requirementId} style={{ borderTop: '1px solid #ddd', paddingTop: 12, marginTop: 12 }}>
                  <strong>{dataText(doc.titleAr, doc.titleEn)}</strong>
                  {doc.isRequired ? tt('seller.onboarding.required') : tt('seller.onboarding.optional')}
                  {` — ${dataText(doc.statusLabelAr, doc.statusLabelEn)}`}
                  <p>{doc.descriptionAr}</p>
                  {doc.submission?.rejectionReason ? (
                    <p role="alert">{tt('seller.onboarding.rejection-reason', { v0: String(doc.submission.rejectionReason) })}</p>
                  ) : null}
                  {doc.submission ? (
                    <p>{tt('seller.onboarding.last-submission', { v0: String(dateTime(doc.submission.submittedAt)), v1: String(doc.submission.description) })}</p>
                  ) : null}
                  {canEdit ? (
                    <>
                      <label>
                        {tt('seller.onboarding.document-description-in-text')}<textarea
                          value={form.description}
                          onChange={(e) => setDocForms((f) => ({
                            ...f,
                            [doc.requirementId]: { ...form, description: e.target.value },
                          }))}
                          rows={2}
                          style={{ display: 'block', width: '100%' }}
                        />
                      </label>
                      <label>
                        {tt('seller.onboarding.non-sensitive-external-reference-optional')}<input
                          value={form.externalRef}
                          onChange={(e) => setDocForms((f) => ({
                            ...f,
                            [doc.requirementId]: { ...form, externalRef: e.target.value },
                          }))}
                          style={{ display: 'block', width: '100%' }}
                        />
                      </label>
                      <button
                        type="button" className="btn"
                        disabled={!!busy || form.description.trim().length < 3}
                        onClick={() => void act(
                          `doc-${doc.requirementId}`,
                          `/documents/${doc.requirementId}`,
                          {
                            description: form.description.trim(),
                            ...(form.externalRef.trim()
                              ? { externalRef: form.externalRef.trim() } : {}),
                          },
                          tt('seller.onboarding.descriptive-document-submitted-for-admin-review'),
                        )}
                      >
                        {doc.status === 'rejected' ? tt('seller.onboarding.resubmit-document') : tt('seller.onboarding.submit-descriptive-document')}
                      </button>
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="panel" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{tt('seller.onboarding.training-lessons')}</h3>
            {data.lessons.map((lesson) => (
              <div key={lesson.id} style={{ borderTop: '1px solid #ddd', paddingTop: 12, marginTop: 12 }}>
                <strong>{lesson.titleAr}</strong>
                {lesson.isDemo ? tt('seller.onboarding.labelled-demo') : ''}
                <p>{lesson.bodyAr}</p>
                {lesson.completed ? (
                  <p>{tt('seller.onboarding.completed')}{lesson.completedAt ? tt('seller.onboarding.on', { v0: String(dateTime(lesson.completedAt)) }) : ''}</p>
                ) : editable ? (
                  <button
                    type="button" className="btn" disabled={!!busy}
                    onClick={() => void act(
                      `lesson-${lesson.id}`,
                      `/lessons/${lesson.id}/complete`, {},
                      tt('seller.onboarding.lesson-completed'),
                    )}
                  >
                    {tt('seller.onboarding.i-read-and-completed-the-lesson')}</button>
                ) : null}
              </div>
            ))}
          </div>

          <div className="panel" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{tt('seller.onboarding.short-quiz')}</h3>
            <p>
              {tt('seller.onboarding.announced-pass-mark-attempts-used-of-remaining', { v0: String(data.quiz.passScorePercent), v1: String(data.quiz.attemptsUsed), v2: String(data.quiz.maxAttempts), v3: String(data.quiz.attemptsRemaining) })}{data.quiz.bestScorePercent !== null
                ? tt('seller.onboarding.best-score', { v0: String(data.quiz.bestScorePercent) }) : ''}
              {tt('seller.onboarding.correct-answers-are-not-revealed', { v0: String(' ') })}</p>
            {data.quiz.passed ? (
              <p><strong>{tt('seller.onboarding.you-passed-the-quiz')}</strong></p>
            ) : editable ? (
              <>
                {data.quiz.questions.map((q, qi) => (
                  <fieldset key={q.id} style={{ marginTop: 12 }}>
                    <legend>{qi + 1}. {q.questionAr}</legend>
                    {q.options.map((option, oi) => (
                      <label key={oi} style={{ display: 'block' }}>
                        <input
                          type="radio"
                          name={`quiz-${q.id}`}
                          checked={chosen[q.id] === oi}
                          onChange={() => setChosen((c) => ({ ...c, [q.id]: oi }))}
                        />
                        {' '}{option}
                      </label>
                    ))}
                  </fieldset>
                ))}
                <button
                  type="button" className="btn" disabled={!!busy}
                  style={{ marginTop: 12 }}
                  onClick={() => {
                    const body = buildQuizAnswersBody(
                      data.quiz.questions, chosen, newKey('quiz'),
                    );
                    if (!body) {
                      say(tt('seller.onboarding.answer-all-questions-before-submitting-the-quiz'), true);
                      return;
                    }
                    void act('quiz', '/quiz/submit', body, tt('seller.onboarding.quiz-submitted-and-your-attempt-recorded'))
                      .then((result) => {
                        if (result?.attempt) {
                          say(result.attempt.passed
                            ? tt('seller.onboarding.you-passed-with', { v0: String(result.attempt.scorePercent) })
                            : tt('seller.onboarding.your-score-is-below-the-pass-mark', { v0: String(result.attempt.scorePercent) }),
                          !result.attempt.passed);
                        }
                      });
                  }}
                >
                  {tt('seller.onboarding.submit-quiz')}</button>
              </>
            ) : null}
            {data.quiz.attempts.length ? (
              <ul>
                {data.quiz.attempts.map((a) => (
                  <li key={a.id}>
                    {tt('seller.onboarding.attempt', { v0: String(a.attemptNumber), v1: String(a.scorePercent) })}{a.passed ? tt('seller.onboarding.passed') : tt('seller.onboarding.not-passed')} ({dateTime(a.createdAt)})
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="panel" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{tt('seller.onboarding.submission-and-internal-certificate')}</h3>
            {data.readiness.blockersAr.length && editable ? (
              <ul>
                {data.readiness.blockersAr.map((b) => <li key={b}>{b}</li>)}
              </ul>
            ) : null}
            {editable ? (
              <button
                type="button" className="btn"
                disabled={!!busy || !data.readiness.canSubmit}
                onClick={() => void act(
                  'submit', '/submit', { idempotencyKey: newKey('submit') },
                  tt('seller.onboarding.your-onboarding-was-submitted-for-admin-review'),
                )}
              >
                {data.status === 'resubmission_required'
                  ? tt('seller.onboarding.resubmit-onboarding-to-admin') : tt('seller.onboarding.submit-onboarding-to-admin')}
              </button>
            ) : null}
            {data.status === 'submitted' ? (
              <p>{tt('seller.onboarding.your-onboarding-is-awaiting-admin-review-their')}</p>
            ) : null}
            {data.status === 'approved' ? (
              <button
                type="button" className="btn" disabled={!!busy}
                onClick={() => void act(
                  'complete', '/complete', { idempotencyKey: newKey('complete') },
                  tt('seller.onboarding.your-onboarding-is-complete-and-your-internal'),
                )}
              >
                {tt('seller.onboarding.complete-onboarding-and-issue-my-internal-certificate')}</button>
            ) : null}
            {data.certificate ? (
              <div role="status">
                <p>
                  <strong>{tt('seller.onboarding.your-internal-certificate')}</strong> {data.certificate.code}
                  {` — ${onboardingScopeLabel(data.certificate.isDemo)}`}
                </p>
                <p>
                  {tt('seller.onboarding.issued', { v0: String(dateTime(data.certificate.issuedAt)) })}{data.certificate.expiresAt
                    ? tt('seller.onboarding.and-expires', { v0: String(dateTime(data.certificate.expiresAt)) })
                    : tt('seller.onboarding.with-no-expiry-date')}.
                </p>
                <p>{data.certificate.noteAr}</p>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
