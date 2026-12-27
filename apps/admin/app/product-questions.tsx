'use client';
import { useLanguage } from './language-client';
import { tt, dataText, formatDate } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, questionStatusLabel, type ProductQuestion,
  type ProductQuestionReport,
} from '@/lib/logic';

/**
 * الدفعة 56: إشراف إدارة على أسئلة المنتجات وبلاغاتها —
 * إخفاء/استعادة وحسم بلاغ بسبب موثق، بصلاحيات support
 * المصنفة خادمياً (الواجهة تخفي أزرار الكتابة فقط).
 */
export default function AdminProductQuestions(
  { say, permissions }: {
    say: (t: string, e?: boolean) => void; permissions?: string[];
  },
) {
  useLanguage();
  const canWrite = !permissions || permissions.includes('support:write');
  const [items, setItems] = useState<ProductQuestion[]>([]);
  const [reports, setReports] = useState<ProductQuestionReport[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [openReports, setOpenReports] = useState(0);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (
    nextPage: number, nextStatus: string, query: string,
  ) => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({
        page: String(nextPage), pageSize: '20',
      });
      if (nextStatus === 'reported') params.set('reported', 'true');
      else if (nextStatus) params.set('status', nextStatus);
      if (query.trim()) params.set('q', query.trim());
      const [listRes, reportRes] = await Promise.all([
        fetch(`/api/admin/product-questions?${params}`),
        fetch('/api/admin/product-question-reports?status=open&pageSize=20'),
      ]);
      const listBody = await listRes.json().catch(() => ({}));
      if (!listRes.ok) throw new Error(apiErrorMessage(listBody));
      const reportBody = await reportRes.json().catch(() => ({}));
      if (!reportRes.ok) throw new Error(apiErrorMessage(reportBody));
      setItems(listBody.data.items as ProductQuestion[]);
      setPendingCount(listBody.data.pendingCount);
      setHiddenCount(listBody.data.hiddenCount);
      setOpenReports(listBody.data.openReports);
      setPage(listBody.data.page); setTotalPages(listBody.data.totalPages);
      setReports(reportBody.data.items as ProductQuestionReport[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.questions.loadFailed'));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(1, status, ''); }, [load, status]);

  async function act(path: string, promptKey: string) {
    const reason = window.prompt(tt(promptKey));
    if (!reason?.trim() || busy) return;
    setBusy(true);
    try {
      const r = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      say(tt('admin.questions.doneOk'));
      await load(page, status, q);
    } catch (e) {
      say(
        e instanceof Error ? e.message : tt('admin.questions.loadFailed'), true,
      );
    } finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <h3>{tt('admin.questions.title')}</h3>
      <p className="muted">{tt('admin.questions.intro')}</p>
      <p>
        <strong>
          {tt('admin.questions.pendingCount', { v0: String(pendingCount) })}
        </strong>{' '}
        · {tt('admin.questions.hiddenCount', { v0: String(hiddenCount) })}{' '}
        · {tt('admin.questions.openReportsCount', { v0: String(openReports) })}
      </p>
      <div className="chips" role="group" aria-label={tt('admin.questions.title')}>
        {[
          ['', tt('admin.questions.filterAll')],
          ['pending', tt('admin.questions.statusPending')],
          ['answered', tt('admin.questions.statusAnswered')],
          ['hidden', tt('admin.questions.statusHidden')],
          ['deleted', tt('admin.questions.statusDeleted')],
          ['reported', tt('admin.questions.filterReported')],
        ].map(([value, label]) => (
          <button
            key={value || 'all'}
            className="chip"
            aria-pressed={status === value}
            onClick={() => setStatus(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        className="filters"
        role="search"
        onSubmit={(e) => { e.preventDefault(); void load(1, status, q); }}
      >
        <input
          aria-label={tt('admin.questions.searchPlaceholder')}
          placeholder={tt('admin.questions.searchPlaceholder')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn small" type="submit">{tt('common.search')}</button>
      </form>
      {loading && <p role="status">{tt('admin.questions.loading')}</p>}
      {error && <p className="muted" role="alert">{error}</p>}
      {!loading && items.length === 0 && (
        <div className="empty">{tt('admin.questions.empty')}</div>
      )}
      {items.map((question) => (
        <article
          key={question.id}
          style={{ borderTop: '1px solid var(--line,#ddd)', padding: '10px 0' }}
        >
          <strong>
            {dataText(question.product.nameAr, question.product.nameEn)}
          </strong>{' '}
          <span className="muted small">
            {dataText(question.seller.nameAr, question.seller.nameEn)} ·{' '}
            {question.customerDisplayName
              ?? tt('admin.questions.customerFallback')} ·{' '}
            {questionStatusLabel(question.status)} ·{' '}
            {tt('admin.questions.askedOn', { v0: formatDate(question.createdAt) })}
          </span>
          <p>{question.questionText}</p>
          {question.answerText && <p>{question.answerText}</p>}
          {(question.answerDeletedCount ?? 0) > 0 && (
            <p className="muted small">
              {tt('admin.questions.answerDeletedCount', {
                v0: String(question.answerDeletedCount),
              })}
            </p>
          )}
          {question.status === 'hidden' && question.hiddenReason && (
            <p className="muted small">
              {tt('admin.questions.hiddenReason', { v0: question.hiddenReason })}
            </p>
          )}
          {(question.openReports ?? 0) > 0 && (
            <p className="muted small">
              {tt('admin.questions.openReportCount', {
                v0: String(question.openReports),
              })}
            </p>
          )}
          {canWrite && question.status !== 'deleted' && (
            <div className="row">
              {question.status !== 'hidden' ? (
                <button
                  className="btn danger small"
                  disabled={busy}
                  onClick={() => void act(
                    `/api/admin/product-questions/${question.id}/hide`,
                    'admin.questions.reasonPromptHide',
                  )}
                >
                  {tt('admin.questions.hide')}
                </button>
              ) : (
                <button
                  className="btn small"
                  disabled={busy}
                  onClick={() => void act(
                    `/api/admin/product-questions/${question.id}/restore`,
                    'admin.questions.reasonPromptRestore',
                  )}
                >
                  {tt('admin.questions.restore')}
                </button>
              )}
            </div>
          )}
        </article>
      ))}
      {totalPages > 1 && (
        <div className="pager">
          <button
            className="btn small"
            disabled={page <= 1}
            onClick={() => void load(page - 1, status, q)}
          >
            {tt('admin.questions.previous')}
          </button>
          <span>
            {tt('admin.questions.pageOf', {
              v0: String(page), v1: String(totalPages),
            })}
          </span>
          <button
            className="btn small"
            disabled={page >= totalPages}
            onClick={() => void load(page + 1, status, q)}
          >
            {tt('admin.questions.next')}
          </button>
        </div>
      )}
      <h3 style={{ marginTop: 24 }}>{tt('admin.questions.reportsTitle')}</h3>
      {reports.length === 0 && (
        <div className="empty">{tt('admin.questions.noReports')}</div>
      )}
      {reports.map((report) => (
        <article
          key={report.id}
          style={{ borderTop: '1px solid var(--line,#ddd)', padding: '10px 0' }}
        >
          <strong>
            {dataText(
              report.question.product.nameAr, report.question.product.nameEn,
            )}
          </strong>{' '}
          <span className="muted small">
            {report.category} · {report.reporterRole} ·{' '}
            {formatDate(report.createdAt)}
          </span>
          <p>{report.question.questionText}</p>
          <p className="muted">{report.details}</p>
          {canWrite && (
            <div className="row">
              <button
                className="btn danger small"
                disabled={busy}
                onClick={() => void act(
                  `/api/admin/product-question-reports/${report.id}/action`,
                  'admin.questions.reasonPromptAction',
                )}
              >
                {tt('admin.questions.reportAction')}
              </button>
              <button
                className="btn small"
                disabled={busy}
                onClick={() => void act(
                  `/api/admin/product-question-reports/${report.id}/dismiss`,
                  'admin.questions.reasonPromptDismiss',
                )}
              >
                {tt('admin.questions.reportDismiss')}
              </button>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
