'use client';
import { tt, dataText, formatDate } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, questionStatusLabel, type ProductQuestion,
} from '@/lib/logic';
import { useLanguage } from './language-client';

/**
 * الدفعة 56: أسئلة العميل عن المنتجات في حسابه — معلقة
 * ومجابة ومخفية، تعديل/حذف قبل الإجابة فقط. عبر BFF
 * المتجر، والفرض والعزل خادمياً في API.
 */
export default function MyQuestionsView(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage();
  const [items, setItems] = useState<ProductQuestion[]>([]);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editText, setEditText] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);

  const load = useCallback(async (nextPage: number, nextStatus: string) => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({
        page: String(nextPage), pageSize: '20',
      });
      if (nextStatus) params.set('status', nextStatus);
      const r = await fetch(`/api/customer/product-questions?${params}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setItems(b.data.items as ProductQuestion[]);
      setPendingCount(b.data.pendingCount ?? 0);
      setPage(b.data.page); setTotalPages(b.data.totalPages);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.questions.loadFailed'));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(1, status); }, [load, status]);

  async function saveEdit(question: ProductQuestion) {
    if (!editText.trim() || busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/customer/product-questions/${question.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          questionText: editText.trim(), expectedVersion: question.version,
        }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setEditingId('');
      showToast(tt('store.questions.editedOk'));
      await load(page, status);
    } catch (e) {
      showToast(
        e instanceof Error ? e.message : tt('store.questions.loadFailed'), true,
      );
    } finally { setBusy(false); }
  }

  async function remove(question: ProductQuestion) {
    if (!window.confirm(tt('store.questions.deleteConfirm')) || busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/customer/product-questions/${question.id}`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: question.version }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      showToast(tt('store.questions.deletedOk'));
      await load(page, status);
    } catch (e) {
      showToast(
        e instanceof Error ? e.message : tt('store.questions.loadFailed'), true,
      );
    } finally { setBusy(false); }
  }

  async function removeAllPending() {
    if (!window.confirm(tt('store.questions.deleteAllPendingConfirm'))
      || busy) return;
    setBusy(true);
    try {
      const r = await fetch('/api/customer/product-questions/pending', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      showToast(tt('store.questions.deletedAllPendingOk'));
      await load(1, status);
    } catch (e) {
      showToast(
        e instanceof Error ? e.message : tt('store.questions.loadFailed'), true,
      );
    } finally { setBusy(false); }
  }

  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('store.questions.myTitle')}</h2>
      <p className="seller">{tt('store.questions.myIntro')}</p>
      <div className="chips" role="group" aria-label={tt('store.questions.myTitle')}>
        {[
          ['', tt('store.questions.filterAll')],
          ['pending', tt('store.questions.pending')],
          ['answered', tt('store.questions.answered')],
          ['hidden', tt('store.questions.hidden')],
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
      {pendingCount > 0 && (
        <div className="row" style={{ marginTop: 8 }}>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy}
            title={tt('store.questions.deleteAllPendingNote')}
            onClick={() => void removeAllPending()}
          >
            {tt('store.questions.deleteAllPending', {
              v0: String(pendingCount),
            })}
          </button>
        </div>
      )}
      {loading && <p role="status">{tt('store.questions.loading')}</p>}
      {error && <p className="stock-low" role="alert">{error}</p>}
      {!loading && items.length === 0 && (
        <p className="seller">{tt('store.questions.noMine')}</p>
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
            {questionStatusLabel(question.status)} ·{' '}
            {tt('store.questions.askedOn', { v0: formatDate(question.createdAt) })}
          </span>
          {editingId === question.id ? (
            <form onSubmit={(e) => { e.preventDefault(); void saveEdit(question); }}>
              <label>
                <span className="sr-only">{tt('store.questions.edit')}</span>
                <textarea
                  value={editText}
                  maxLength={500}
                  rows={3}
                  onChange={(e) => setEditText(e.target.value)}
                  style={{ width: '100%' }}
                />
              </label>
              <div className="row">
                <button className="btn btn-sm" type="submit" disabled={busy}>
                  {tt('store.questions.save')}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  onClick={() => setEditingId('')}
                >
                  {tt('store.questions.cancel')}
                </button>
              </div>
            </form>
          ) : (
            <>
              <p>{question.questionText}</p>
              {question.answerText && (
                <p>
                  <strong>{tt('store.questions.sellerAnswer')}:</strong>{' '}
                  {question.answerText}
                </p>
              )}
              {question.status === 'hidden' && question.hiddenReason && (
                <p className="stock-low">
                  {tt('store.questions.hiddenReason', {
                    v0: question.hiddenReason,
                  })}
                </p>
              )}
              {question.status === 'pending' && (
                <div className="row">
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setEditingId(question.id);
                      setEditText(question.questionText);
                    }}
                  >
                    {tt('store.questions.edit')}
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => void remove(question)}
                  >
                    {tt('store.questions.delete')}
                  </button>
                </div>
              )}
            </>
          )}
        </article>
      ))}
      {totalPages > 1 && (
        <div className="pager">
          <button
            className="btn btn-ghost btn-sm"
            disabled={page <= 1}
            onClick={() => void load(page - 1, status)}
          >
            {tt('store.questions.previous')}
          </button>
          <span>
            {tt('store.questions.pageOf', {
              v0: String(page), v1: String(totalPages),
            })}
          </span>
          <button
            className="btn btn-ghost btn-sm"
            disabled={page >= totalPages}
            onClick={() => void load(page + 1, status)}
          >
            {tt('store.questions.next')}
          </button>
        </div>
      )}
    </section>
  );
}
