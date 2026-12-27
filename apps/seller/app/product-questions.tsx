'use client';
import { useLanguage } from './language-client';
import { tt, dataText, formatDate } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, questionStatusLabel, type ProductQuestion,
} from '@/lib/logic';

/**
 * الدفعة 56: أسئلة منتجات البائع قبل الشراء — إجابة وتعديل
 * إجابة وبلاغ، باسم عرض آمن بلا بيانات عميل. عبر BFF البائع،
 * والفرض والعزل وعدم التكرار خادمياً في API.
 */
export default function SellerProductQuestions(
  { say }: { say: (m: string, e?: boolean) => void },
) {
  useLanguage();
  const [items, setItems] = useState<ProductQuestion[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [answeredCount, setAnsweredCount] = useState(0);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState('');
  const [busy, setBusy] = useState(false);
  const [bulkReason, setBulkReason] = useState('');

  const load = useCallback(async (
    nextPage: number, nextStatus: string, query: string,
  ) => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({
        page: String(nextPage), pageSize: '20',
      });
      if (nextStatus) params.set('status', nextStatus);
      if (query.trim()) params.set('q', query.trim());
      const r = await fetch(`/api/seller/product-questions?${params}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setItems(b.data.items as ProductQuestion[]);
      setPendingCount(b.data.pendingCount);
      setAnsweredCount(b.data.answeredCount);
      setPage(b.data.page); setTotalPages(b.data.totalPages);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.questions.loadFailed'));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(1, status, ''); }, [load, status]);

  async function submit(question: ProductQuestion, edit: boolean) {
    const text = (drafts[question.id] ?? '').trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const r = await fetch(
        `/api/seller/product-questions/${question.id}/answer`,
        {
          method: edit ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            answerText: text, expectedVersion: question.version,
            idempotencyKey: crypto.randomUUID(),
          }),
        },
      );
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setEditingId('');
      setDrafts((d) => ({ ...d, [question.id]: '' }));
      say(tt(edit ? 'seller.questions.editedOk' : 'seller.questions.answeredOk'));
      await load(page, status, q);
    } catch (e) {
      say(
        e instanceof Error ? e.message : tt('seller.questions.loadFailed'), true,
      );
    } finally { setBusy(false); }
  }


  async function deleteAnswer(question: ProductQuestion) {
    if (busy || !window.confirm(tt('seller.questions.deleteAnswerConfirm'))) return;
    setBusy(true);
    try {
      const r = await fetch(
        `/api/seller/product-questions/${question.id}/answer`,
        {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedVersion: question.version }),
        },
      );
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      say(tt('seller.questions.deletedOk'));
      await load(page, status, q);
    } catch (e) {
      say(
        e instanceof Error ? e.message : tt('seller.questions.loadFailed'), true,
      );
    } finally { setBusy(false); }
  }

  async function deleteAllAnswers() {
    if (busy || !window.confirm(tt('seller.questions.deleteAllAnswersConfirm'))) return;
    setBusy(true);
    try {
      const r = await fetch('/api/seller/product-questions/answers', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: bulkReason.trim() }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setBulkReason('');
      say(tt('seller.questions.deleteAllAnswersDone'));
      await load(page, status, q);
    } catch (e) {
      say(
        e instanceof Error ? e.message : tt('seller.questions.loadFailed'), true,
      );
    } finally { setBusy(false); }
  }

  async function report(question: ProductQuestion) {
    const details = window.prompt(tt('seller.questions.reportPrompt'));
    if (!details?.trim()) return;
    try {
      const r = await fetch(`/api/product-questions/${question.id}/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ category: 'other', details: details.trim() }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      say(tt('seller.questions.reportSent'));
    } catch (e) {
      say(
        e instanceof Error ? e.message : tt('seller.questions.loadFailed'), true,
      );
    }
  }

  return (
    <section className="panel" style={{ marginTop: 22 }}>
      <h2>{tt('seller.questions.title')}</h2>
      <p className="seller">{tt('seller.questions.intro')}</p>
      <p>
        <strong>
          {tt('seller.questions.pendingCount', { v0: String(pendingCount) })}
        </strong>{' '}
        · {tt('seller.questions.answeredCount', { v0: String(answeredCount) })}
      </p>
      <div className="panel" style={{ marginBottom: 8 }}>
        <p className="seller">{tt('seller.questions.deleteAllAnswersNote')}</p>
        <input
          aria-label={tt('seller.questions.deleteAllAnswersReason')}
          placeholder={tt('seller.questions.deleteAllAnswersReason')}
          value={bulkReason}
          onChange={(e) => setBulkReason(e.target.value)}
        />{' '}
        <button
          className="btn btn-ghost btn-sm" disabled={busy}
          onClick={() => void deleteAllAnswers()}
        >{tt('seller.questions.deleteAllAnswers')}</button>
      </div>
      <div className="chips" role="group" aria-label={tt('seller.questions.title')}>
        {[
          ['', tt('seller.questions.filterAll')],
          ['pending', tt('seller.questions.statusPending')],
          ['answered', tt('seller.questions.statusAnswered')],
          ['hidden', tt('seller.questions.statusHidden')],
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
        className="row"
        role="search"
        onSubmit={(e) => { e.preventDefault(); void load(1, status, q); }}
      >
        <input
          aria-label={tt('seller.questions.searchPlaceholder')}
          placeholder={tt('seller.questions.searchPlaceholder')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ flex: 1 }}
        />
        <button className="btn btn-ghost btn-sm" type="submit">
          {tt('common.search')}
        </button>
      </form>
      {loading && <p role="status">{tt('seller.questions.loading')}</p>}
      {error && <p className="stock-low" role="alert">{error}</p>}
      {!loading && items.length === 0 && (
        <p className="seller">{tt('seller.questions.empty')}</p>
      )}
      {items.map((question) => (
        <article
          key={question.id}
          style={{ borderTop: '1px solid var(--line,#ddd)', padding: '10px 0' }}
        >
          <strong>
            {dataText(question.product.nameAr, question.product.nameEn)}
          </strong>{' '}
          <span className="seller">
            {question.customerDisplayName
              ?? tt('seller.questions.customerFallback')} ·{' '}
            {questionStatusLabel(question.status)} ·{' '}
            {tt('seller.questions.askedOn', { v0: formatDate(question.createdAt) })}
          </span>
          <p>{question.questionText}</p>
          {question.status === 'hidden' && question.hiddenReason && (
            <p className="stock-low">
              {tt('seller.questions.hiddenReason', { v0: question.hiddenReason })}
            </p>
          )}
          {question.answerText && editingId !== question.id && (
            <>
              <p>
                {question.answerText}
                {question.answerEditedCount > 0 && (
                  <span className="seller">
                    {' '}({tt('seller.questions.edited', {
                      v0: String(question.answerEditedCount),
                    })})
                  </span>
                )}
              </p>
              <div className="row">
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setEditingId(question.id);
                    setDrafts((d) => ({
                      ...d, [question.id]: question.answerText ?? '',
                    }));
                  }}
                >
                  {tt('seller.questions.editAnswer')}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => void deleteAnswer(question)}
                >
                  {tt('seller.questions.deleteAnswer')}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => void report(question)}
                >
                  {tt('seller.questions.report')}
                </button>
              </div>
            </>
          )}
          {(question.answerDeletedCount ?? 0) > 0 && (
            <p className="seller">
              {tt('seller.questions.answerDeletedCount', {
                v0: String(question.answerDeletedCount),
              })}
            </p>
          )}
          {(question.status === 'pending' || editingId === question.id) && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit(question, editingId === question.id);
              }}
            >
              <label>
                <span className="sr-only">
                  {tt('seller.questions.answerPlaceholder')}
                </span>
                <textarea
                  value={drafts[question.id] ?? ''}
                  maxLength={1000}
                  rows={3}
                  placeholder={tt('seller.questions.answerPlaceholder')}
                  onChange={(e) => setDrafts((d) => ({
                    ...d, [question.id]: e.target.value,
                  }))}
                  style={{ width: '100%' }}
                />
              </label>
              <p className="seller">{tt('seller.questions.answerHint')}</p>
              <div className="row">
                <button
                  className="btn btn-sm"
                  type="submit"
                  disabled={busy || !(drafts[question.id] ?? '').trim()}
                >
                  {tt(editingId === question.id
                    ? 'seller.questions.saveAnswer'
                    : 'seller.questions.answerButton')}
                </button>
                {editingId === question.id && (
                  <button
                    className="btn btn-ghost btn-sm"
                    type="button"
                    onClick={() => setEditingId('')}
                  >
                    {tt('seller.questions.cancel')}
                  </button>
                )}
                {question.status === 'pending' && (
                  <button
                    className="btn btn-ghost btn-sm"
                    type="button"
                    onClick={() => void report(question)}
                  >
                    {tt('seller.questions.report')}
                  </button>
                )}
              </div>
            </form>
          )}
        </article>
      ))}
      {totalPages > 1 && (
        <div className="pager">
          <button
            className="btn btn-ghost btn-sm"
            disabled={page <= 1}
            onClick={() => void load(page - 1, status, q)}
          >
            {tt('seller.questions.previous')}
          </button>
          <span>
            {tt('seller.questions.pageOf', {
              v0: String(page), v1: String(totalPages),
            })}
          </span>
          <button
            className="btn btn-ghost btn-sm"
            disabled={page >= totalPages}
            onClick={() => void load(page + 1, status, q)}
          >
            {tt('seller.questions.next')}
          </button>
        </div>
      )}
    </section>
  );
}
