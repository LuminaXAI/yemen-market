'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildOnboardingEnrollmentsQuery, dateTime, hasPerm,
  onboardingScopeLabel, ONBOARDING_ROLE_LABEL, ONBOARDING_STATUS_LABEL,
  type OnboardingAdminDetail, type OnboardingCertificateRow,
  type OnboardingEnrollmentRow, type OnboardingTrackView,
} from '@/lib/logic';

/**
 * الدفعة 40 للإدارة: تهيئة البائعين والسائقين — مسارات وضبطها،
 * قوائم بفلاتر دور/حالة/تجريبي-حقيقي وترقيم، مراجعة مستندات
 * وصفية واعتماد/رفض بسبب وإصدار تفاؤلي، تقدم ونتائج اختبار
 * وشهادات داخلية، عبر BFF بكوكيز httpOnly. الفرض خادمي
 * بصلاحيات onboarding:* والواجهة تخفي فقط.
 */
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

interface Report {
  enrollmentsDemo: number; enrollmentsReal: number;
  certificatesDemo: number; certificatesReal: number;
  quizAttemptsDemo: number; quizAttemptsReal: number;
  noteAr: string; noteEn?: string | null;
}

export default function AdminOnboarding({
  say, permissions,
}: {
  say: (t: string, e?: boolean) => void;
  permissions?: string[];
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const canWrite = hasPerm(permissions, 'onboarding:write');
  const canReview = hasPerm(permissions, 'onboarding:review');
  const [tracks, setTracks] = useState<OnboardingTrackView[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [rows, setRows] = useState<OnboardingEnrollmentRow[]>([]);
  const [total, setTotal] = useState(0);
  const [certificates, setCertificates] = useState<OnboardingCertificateRow[]>([]);
  const [detail, setDetail] = useState<OnboardingAdminDetail | null>(null);
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [scope, setScope] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [reason, setReason] = useState('');
  const [trackForms, setTrackForms] = useState<Record<string, {
    passScorePercent: string; maxQuizAttempts: string;
    certificateValidityDays: string; isActive: boolean; reason: string;
  }>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const pageSize = 20;

  const load = useCallback(async () => {
    setError('');
    try {
      const query = buildOnboardingEnrollmentsQuery({
        role, status, scope, search, page, pageSize,
      });
      const [t, rep, list, certs] = await Promise.all([
        api<{ data: { tracks: OnboardingTrackView[] } }>('admin/onboarding/tracks'),
        api<{ data: Report }>('admin/onboarding/report?scope=all'),
        api<{ data: OnboardingEnrollmentRow[]; meta: { total: number } }>(
          `admin/onboarding/enrollments?${query}`,
        ),
        api<{ data: OnboardingCertificateRow[] }>(
          `admin/onboarding/certificates?scope=${scope}&pageSize=20`,
        ),
      ]);
      setTracks(t.data.tracks);
      setTrackForms(Object.fromEntries(t.data.tracks.map((track) => [track.id, {
        passScorePercent: String(track.passScorePercent),
        maxQuizAttempts: String(track.maxQuizAttempts),
        certificateValidityDays: track.certificateValidityDays === null
          ? '' : String(track.certificateValidityDays),
        isActive: track.isActive,
        reason: '',
      }])));
      setReport(rep.data);
      setRows(list.data);
      setTotal(list.meta.total);
      setCertificates(certs.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.onboarding.could-not-load-the-onboarding-section'));
    }
  }, [role, status, scope, search, page]);

  useEffect(() => { void load(); }, [load]);

  const openDetail = async (id: string) => {
    setBusy(`detail-${id}`);
    try {
      const res = await api<{ data: OnboardingAdminDetail }>(
        `admin/onboarding/enrollments/${id}`,
      );
      setDetail(res.data);
      setReason('');
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.onboarding.could-not-open-details'), true);
    } finally { setBusy(''); }
  };

  const decide = async (path: string, body: unknown, success: string) => {
    if (!detail?.enrollment) return;
    setBusy(path);
    try {
      const res = await api<{ data: OnboardingAdminDetail }>(
        `admin/onboarding/enrollments/${detail.enrollment.id}${path}`,
        { method: 'POST', body: JSON.stringify(body) },
      );
      setDetail(res.data);
      setReason('');
      say(success);
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.onboarding.could-not-carry-out-the-decision'), true);
    } finally { setBusy(''); }
  };

  const saveTrack = async (track: OnboardingTrackView) => {
    const form = trackForms[track.id];
    if (!form || form.reason.trim().length < 3) {
      say(tt('admin.onboarding.a-documented-reason-to-configure-the-track-is'), true);
      return;
    }
    setBusy(`track-${track.id}`);
    try {
      await api(`admin/onboarding/tracks/${track.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          passScorePercent: Number(form.passScorePercent),
          maxQuizAttempts: Number(form.maxQuizAttempts),
          certificateValidityDays: form.certificateValidityDays.trim() === ''
            ? null : Number(form.certificateValidityDays),
          isActive: form.isActive,
          version: track.version,
          reason: form.reason.trim(),
        }),
      });
      say(tt('admin.onboarding.track-configuration-saved-with-a-documented-reason'));
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.onboarding.could-not-save-track-configuration'), true);
    } finally { setBusy(''); }
  };

  if (error && !tracks.length) {
    return (
      <section className="panel">
        <h2>{tt('admin.onboarding.seller-driver-onboarding')}</h2>
        <p role="alert">{error}</p>
        <button type="button" className="btn" onClick={() => void load()}>
          {tt('admin.onboarding.retry')}</button>
      </section>
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section aria-labelledby="admin-onboarding-title">
      <div className="panel">
        <h2 id="admin-onboarding-title" style={{ marginTop: 0 }}>
          {tt('admin.onboarding.seller-driver-onboarding')}</h2>
        <p>
          {tt('admin.onboarding.descriptive-documents-only-with-no-files-or-id')}</p>
        {report ? (
          <p>
            {tt('admin.onboarding.demo-enrollments')}{report.enrollmentsDemo} {tt('admin.onboarding.and-real')}{report.enrollmentsReal}{tt('admin.onboarding.demo-certificates')}{report.certificatesDemo} {tt('admin.onboarding.and-real')}{report.certificatesReal}{tt('admin.onboarding.demo-test-attempts')}{report.quizAttemptsDemo} {tt('admin.onboarding.and-real')}{report.quizAttemptsReal}.
          </p>
        ) : null}
        {tracks.map((track) => {
          const form = trackForms[track.id];
          return (
            <div key={track.id} style={{ borderTop: '1px solid #ddd', paddingTop: 12, marginTop: 12 }}>
              <strong>{dataText(track.titleAr, track.titleEn)}</strong>
              {` — ${ONBOARDING_ROLE_LABEL[track.role] ?? track.role}`}
              {` — ${onboardingScopeLabel(track.isDemo)}`}
              {track.isActive ? tt('admin.onboarding.enabled') : tt('admin.onboarding.disabled')}
              <p>
                {tt('admin.onboarding.steps')}{track.stepsCount}{tt('admin.onboarding.required-documents')}{track.requiredDocumentsCount}
                {tt('admin.onboarding.from')}{track.documentsCount}{tt('admin.onboarding.lessons')}{track.lessonsCount}{tt('admin.onboarding.test-questions')}{track.quizQuestionsCount}{tt('admin.onboarding.pass-mark')}{track.passScorePercent}{tt('admin.onboarding.maximum-attempts')}{track.maxQuizAttempts}{tt('admin.onboarding.certificate-duration')}{track.certificateValidityDays === null
                  ? tt('admin.onboarding.no-expiry') : tt('admin.onboarding.days', { v0: String(track.certificateValidityDays) })}.
              </p>
              {canWrite && form ? (
                <div className="filters">
                  <label>{tt('admin.onboarding.pass-mark-2')}<input
                      type="number" min={1} max={100} value={form.passScorePercent}
                      onChange={(e) => setTrackForms((f) => ({
                        ...f, [track.id]: { ...form, passScorePercent: e.target.value },
                      }))}
                    />
                  </label>
                  <label>{tt('admin.onboarding.maximum-attempts-2')}<input
                      type="number" min={1} max={20} value={form.maxQuizAttempts}
                      onChange={(e) => setTrackForms((f) => ({
                        ...f, [track.id]: { ...form, maxQuizAttempts: e.target.value },
                      }))}
                    />
                  </label>
                  <label>{tt('admin.onboarding.certificate-duration-in-days-empty-no-expiry')}<input
                      type="number" min={1} max={3650}
                      value={form.certificateValidityDays}
                      onChange={(e) => setTrackForms((f) => ({
                        ...f,
                        [track.id]: { ...form, certificateValidityDays: e.target.value },
                      }))}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox" checked={form.isActive}
                      onChange={(e) => setTrackForms((f) => ({
                        ...f, [track.id]: { ...form, isActive: e.target.checked },
                      }))}
                    />
                    {' '}{tt('admin.onboarding.track-enabled')}</label>
                  <label>{tt('admin.onboarding.configuration-reason')}<input
                      value={form.reason}
                      onChange={(e) => setTrackForms((f) => ({
                        ...f, [track.id]: { ...form, reason: e.target.value },
                      }))}
                    />
                  </label>
                  <button
                    type="button" className="btn" disabled={!!busy}
                    onClick={() => void saveTrack(track)}
                  >
                    {tt('admin.onboarding.save-track-configuration')}</button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="panel" style={{ marginTop: 16 }}>
        <h3 style={{ marginTop: 0 }}>{tt('admin.onboarding.onboarding-enrollments')}{total})</h3>
        <div className="filters">
          <label>{tt('admin.onboarding.role')}<select value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
              <option value="">{tt('admin.onboarding.all')}</option>
              <option value="seller">{tt('admin.onboarding.seller')}</option>
              <option value="driver">{tt('admin.onboarding.driver')}</option>
            </select>
          </label>
          <label>{tt('admin.onboarding.status')}<select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">{tt('admin.onboarding.all')}</option>
              {Object.entries(ONBOARDING_STATUS_LABEL).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>{tt('admin.onboarding.scope')}<select value={scope} onChange={(e) => { setScope(e.target.value); setPage(1); }}>
              <option value="all">{tt('admin.onboarding.all-separated')}</option>
              <option value="demo">{tt('admin.onboarding.labelled-demo-only')}</option>
              <option value="real">{tt('admin.onboarding.real-only')}</option>
            </select>
          </label>
          <label>{tt('admin.onboarding.search-by-name-store-or-certificate-code')}<input
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
          </label>
          <button type="button" className="btn" onClick={() => void load()}>
            {tt('admin.onboarding.refresh')}</button>
        </div>
        {rows.length === 0 ? (
          <p>{tt('admin.onboarding.no-onboarding-enrollments-with-these-filters')}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{tt('admin.onboarding.role')}</th>
                  <th scope="col">{tt('admin.onboarding.account')}</th>
                  <th scope="col">{tt('admin.onboarding.status')}</th>
                  <th scope="col">{tt('admin.onboarding.scope')}</th>
                  <th scope="col">{tt('admin.onboarding.approved-documents')}</th>
                  <th scope="col">{tt('admin.onboarding.lessons-2')}</th>
                  <th scope="col">{tt('admin.onboarding.test')}</th>
                  <th scope="col">{tt('admin.onboarding.certificate')}</th>
                  <th scope="col">{tt('admin.onboarding.action')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{ONBOARDING_ROLE_LABEL[row.role] ?? row.role}</td>
                    <td>
                      {dataText(row.sellerNameAr, row.sellerNameEn) || row.userNameAr || '—'}
                      {row.phoneMasked ? <div>{row.phoneMasked}</div> : null}
                    </td>
                    <td>{dataText(row.statusLabelAr, row.statusLabelEn)}</td>
                    <td>{onboardingScopeLabel(row.isDemo)}</td>
                    <td>{row.documentsApproved}/{row.documentsRequired}</td>
                    <td>{row.lessonsCompleted}/{row.lessonsTotal}</td>
                    <td>
                      {row.quiz.passed
                        ? tt('admin.onboarding.passed', { v0: String(row.quiz.bestScorePercent) })
                        : tt('admin.onboarding.not-passed-remaining', { v0: String(row.quiz.attemptsRemaining) })}
                    </td>
                    <td>{row.certificateCode ?? '—'}</td>
                    <td>
                      <button
                        type="button" className="btn" disabled={!!busy}
                        onClick={() => void openDetail(row.id)}
                      >
                        {tt('admin.onboarding.review')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p>
          {tt('admin.onboarding.page')}{page} {tt('admin.onboarding.of')}{totalPages}
          {' '}
          <button
            type="button" className="btn" disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            {tt('admin.onboarding.previous')}</button>
          {' '}
          <button
            type="button" className="btn" disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            {tt('admin.onboarding.next')}</button>
        </p>
      </div>

      {detail?.enrollment ? (
        <div className="panel" style={{ marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>
            {tt('admin.onboarding.onboarding-review')}{ONBOARDING_ROLE_LABEL[detail.enrollment.role]}
            {' — '}{dataText(detail.enrollment.sellerNameAr, detail.enrollment.sellerNameEn) || detail.enrollment.userNameAr}
          </h3>
          <p>
            {tt('admin.onboarding.status')}{dataText(detail.statusLabelAr, detail.statusLabelEn)} — {onboardingScopeLabel(detail.enrollment.isDemo)}
            {detail.enrollment.phoneMasked ? ` — ${detail.enrollment.phoneMasked}` : ''}
            {tt('admin.onboarding.submissions', { v0: String(detail.enrollment.submissionCount) })}
          </p>
          {detail.enrollment.decisionReason ? (
            <p>{tt('admin.onboarding.last-decision-note')}{detail.enrollment.decisionReason}</p>
          ) : null}
          <h4>{tt('admin.onboarding.descriptive-documents')}</h4>
          {detail.documents.map((doc) => (
            <div key={doc.requirementId} style={{ borderTop: '1px solid #ddd', paddingTop: 8, marginTop: 8 }}>
              <strong>{dataText(doc.titleAr, doc.titleEn)}</strong>
              {doc.isRequired ? tt('admin.onboarding.required') : tt('admin.onboarding.optional')}
              {` — ${dataText(doc.statusLabelAr, doc.statusLabelEn)}`}
              {doc.submission ? (
                <>
                  <p>
                    {tt('admin.onboarding.description')}{doc.submission.description}
                    {doc.submission.externalRef
                      ? tt('admin.onboarding.non-sensitive-reference', { v0: String(doc.submission.externalRef) }) : ''}
                    {tt('admin.onboarding.submitted', { v0: String(dateTime(doc.submission.submittedAt)) })}
                    {tt('admin.onboarding.time', { v0: String(doc.submission.submissionCount) })}
                  </p>
                  {doc.submission.rejectionReason ? (
                    <p role="alert">{tt('admin.onboarding.rejection-reason')}{doc.submission.rejectionReason}</p>
                  ) : null}
                  {canReview && doc.status === 'submitted' ? (
                    <>
                      <button
                        type="button" className="btn" disabled={!!busy}
                        onClick={() => void decide(
                          `/documents/${doc.submission!.id}/review`,
                          {
                            decision: 'approve',
                            version: detail.enrollment!.version,
                            reason: reason.trim() || tt('admin.onboarding.clear-descriptive-document-approved-for-onboarding'),
                          },
                          tt('admin.onboarding.descriptive-document-approved'),
                        )}
                      >
                        {tt('admin.onboarding.approve-document')}</button>
                      {' '}
                      <button
                        type="button" className="btn" disabled={!!busy}
                        onClick={() => {
                          if (reason.trim().length < 3) {
                            say(tt('admin.onboarding.document-rejection-reason-is-required-in-the-reason'), true);
                            return;
                          }
                          void decide(
                            `/documents/${doc.submission!.id}/review`,
                            {
                              decision: 'reject',
                              version: detail.enrollment!.version,
                              reason: reason.trim(),
                            },
                            tt('admin.onboarding.document-rejected-with-a-documented-reason-and-resubmission'),
                          );
                        }}
                      >
                        {tt('admin.onboarding.reject-document-with-reason')}</button>
                    </>
                  ) : null}
                </>
              ) : <p>{tt('admin.onboarding.not-submitted-yet')}</p>}
            </div>
          ))}
          <h4>{tt('admin.onboarding.progress-test')}</h4>
          <p>
            {tt('admin.onboarding.completed-lessons')}{detail.lessons.filter((l) => l.completed).length}
            /{detail.lessons.length}{tt('admin.onboarding.test-2')}{' '}
            {detail.quiz.passed
              ? tt('admin.onboarding.passed-with-best-score', { v0: String(detail.quiz.bestScorePercent) })
              : tt('admin.onboarding.not-passed-attempts-used-remaining', { v0: String(detail.quiz.attemptsUsed), v1: String(detail.quiz.attemptsRemaining) })}.
          </p>
          {detail.quiz.attempts.length ? (
            <ul>
              {detail.quiz.attempts.map((a) => (
                <li key={a.id}>
                  {tt('admin.onboarding.attempt')}{a.attemptNumber}: {a.scorePercent}% — {a.passed ? tt('admin.onboarding.passed-2') : tt('admin.onboarding.not-passed')} ({dateTime(a.createdAt)})
                </li>
              ))}
            </ul>
          ) : null}
          {detail.certificate ? (
            <p>
              <strong>{tt('admin.onboarding.internal-certificate')}</strong> {detail.certificate.code}
              {` — ${onboardingScopeLabel(detail.certificate.isDemo)}`}
              {tt('admin.onboarding.issued', { v0: String(dateTime(detail.certificate.issuedAt)) })}
              {detail.certificate.expiresAt
                ? tt('admin.onboarding.and-expires', { v0: String(dateTime(detail.certificate.expiresAt)) }) : tt('admin.onboarding.with-no-expiry')}.
              {' '}{detail.certificate.noteAr}
            </p>
          ) : null}
          {canReview ? (
            <div style={{ marginTop: 12 }}>
              <label>
                {tt('admin.onboarding.documented-decision-reason-approve-reject-reject-document-reset')}<textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={2}
                  style={{ display: 'block', width: '100%' }}
                />
              </label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                <button
                  type="button" className="btn" disabled={!!busy}
                  onClick={() => {
                    if (reason.trim().length < 3) {
                      say(tt('admin.onboarding.documented-approval-reason-is-required'), true); return;
                    }
                    void decide('/approve', {
                      version: detail.enrollment!.version,
                      reason: reason.trim(),
                    }, tt('admin.onboarding.onboarding-approved-its-owner-completes-it-to-issue'));
                  }}
                >
                  {tt('admin.onboarding.approve-onboarding')}</button>
                <button
                  type="button" className="btn" disabled={!!busy}
                  onClick={() => {
                    if (reason.trim().length < 3) {
                      say(tt('admin.onboarding.documented-rejection-reason-is-required'), true); return;
                    }
                    void decide('/reject', {
                      version: detail.enrollment!.version,
                      reason: reason.trim(),
                    }, tt('admin.onboarding.onboarding-rejected-with-a-documented-reason-and-resubmission'));
                  }}
                >
                  {tt('admin.onboarding.reject-request-resubmission')}</button>
                <button
                  type="button" className="btn" disabled={!!busy}
                  onClick={() => {
                    if (reason.trim().length < 3) {
                      say(tt('admin.onboarding.attempts-reset-reason-is-required'), true); return;
                    }
                    void decide('/reset-quiz', {
                      version: detail.enrollment!.version,
                      reason: reason.trim(),
                    }, tt('admin.onboarding.test-attempts-reset-with-a-documented-reason'));
                  }}
                >
                  {tt('admin.onboarding.reset-test-attempts')}</button>
              </div>
            </div>
          ) : (
            <p>{tt('admin.onboarding.your-permission-is-read-only-in-onboarding-review')}</p>
          )}
          {detail.audit.length ? (
            <>
              <h4>{tt('admin.onboarding.this-onboarding-s-audit')}</h4>
              <ul>
                {detail.audit.slice(0, 20).map((entry) => (
                  <li key={entry.id}>
                    {entry.action} — {entry.actorRole ?? '—'} — {dateTime(entry.at)}
                    {entry.reason ? ` — ${entry.reason}` : ''}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="panel" style={{ marginTop: 16 }}>
        <h3 style={{ marginTop: 0 }}>{tt('admin.onboarding.internal-certificates')}{certificates.length})</h3>
        {certificates.length === 0 ? (
          <p>{tt('admin.onboarding.no-internal-certificates-in-this-scope-yet')}</p>
        ) : (
          <ul>
            {certificates.map((cert) => (
              <li key={cert.id}>
                {cert.code} — {ONBOARDING_ROLE_LABEL[cert.role] ?? cert.role}
                {' — '}{dataText(cert.sellerNameAr, cert.sellerNameEn) || cert.userNameAr || '—'}
                {` — ${onboardingScopeLabel(cert.isDemo)}`}
                {tt('admin.onboarding.issued', { v0: String(dateTime(cert.issuedAt)) })}
                {cert.expiresAt ? tt('admin.onboarding.and-expires', { v0: String(dateTime(cert.expiresAt)) }) : tt('admin.onboarding.with-no-expiry')}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
