'use client';
import { tt, formatDate } from '@/lib/i18n';
import { useCallback, useState } from 'react';
import {
  apiErrorMessage, type ProductQuestion, type PublicProductQuestions,
} from '@/lib/logic';
import { useLanguage } from '../../language-client';

/**
 * الدفعة 56: أسئلة منتج قبل الشراء على صفحة المنتج — مجاب
 * غير مخفي فقط ببحث وترتيب وترقيم، ونموذج سؤال للعميل
 * المسجل عبر BFF المتجر. النصوص كما كتبها أصحابها بلا
 * ترجمة، والفرض والتنقية والعزل خادمياً في API.
 */
export default function ProductQuestionsSection({
  productId, initial,
}: {
  productId: string;
  initial: PublicProductQuestions | null;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل
  const [data, setData] = useState<PublicProductQuestions | null>(initial);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const [askText, setAskText] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (
    page: number, query: string, order: 'newest' | 'oldest',
  ) => {
    setBusy(true); setError('');
    try {
      const params = new URLSearchParams({
        page: String(page), pageSize: '10', sort: order,
      });
      if (query.trim()) params.set('q', query.trim());
      const r = await fetch(
        `/api/catalog/products/${encodeURIComponent(productId)}/questions?${params}`,
      );
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setData(b.data as PublicProductQuestions);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.questions.loadFailed'));
    } finally { setBusy(false); }
  }, [productId]);

  async function ask() {
    if (!askText.trim() || busy) return;
    setBusy(true); setMsg(''); setError('');
    try {
      const r = await fetch('/api/customer/product-questions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          productId, questionText: askText.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      const b = await r.json().catch(() => ({}));
      if (r.status === 401) {
        setError(tt('store.questions.loginToAsk'));
        return;
      }
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setAskText('');
      setMsg(tt('store.questions.askSent'));
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.questions.loadFailed'));
    } finally { setBusy(false); }
  }

  async function report(question: ProductQuestion) {
    const details = window.prompt(tt('store.questions.reportPrompt'));
    if (!details?.trim()) return;
    try {
      const r = await fetch(`/api/product-questions/${question.id}/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ category: 'other', details: details.trim() }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setMsg(tt('store.questions.reportSent'));
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.questions.loadFailed'));
    }
  }

  return (
    <section className="panel" style={{ margin: '0 auto 24px', maxWidth: 900 }}>
      <h2>{tt('store.questions.title')}</h2>
      <p className="seller">{tt('store.questions.intro')}</p>
      <p className="seller">
        {tt('store.questions.answeredCount', {
          v0: String(data?.answeredCount ?? 0),
        })}
      </p>
      <form
        className="row"
        role="search"
        onSubmit={(e) => { e.preventDefault(); void load(1, q, sort); }}
      >
        <input
          aria-label={tt('store.questions.searchPlaceholder')}
          placeholder={tt('store.questions.searchPlaceholder')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ flex: 1 }}
        />
        <select
          aria-label={tt('store.questions.newest')}
          value={sort}
          onChange={(e) => {
            const next = e.target.value as 'newest' | 'oldest';
            setSort(next); void load(1, q, next);
          }}
        >
          <option value="newest">{tt('store.questions.newest')}</option>
          <option value="oldest">{tt('store.questions.oldest')}</option>
        </select>
        <button className="btn btn-ghost btn-sm" type="submit" disabled={busy}>
          {tt('store.questions.search')}
        </button>
      </form>
      {error && <p className="stock-low" role="alert">{error}</p>}
      {msg && <p className="stock-ok" role="status">{msg}</p>}
      {(data?.questions ?? []).map((question) => (
        <article
          key={question.id}
          style={{ borderTop: '1px solid var(--line,#ddd)', padding: '10px 0' }}
        >
          <strong>
            {question.customerDisplayName ?? tt('store.questions.customerFallback')}
          </strong>{' '}
          <span className="seller">
            {tt('store.questions.askedOn', { v0: formatDate(question.createdAt) })}
          </span>
          <p>{question.questionText}</p>
          {question.answerText && (
            <p>
              <strong>{tt('store.questions.sellerAnswer')}:</strong>{' '}
              {question.answerText}
              {question.answerEditedCount > 0 && (
                <span className="seller">
                  {' '}({tt('store.questions.edited', {
                    v0: String(question.answerEditedCount),
                  })})
                </span>
              )}
            </p>
          )}
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => void report(question)}
          >
            {tt('store.questions.report')}
          </button>
        </article>
      ))}
      {(data?.questions ?? []).length === 0 && (
        <p className="seller">{tt('store.questions.empty')}</p>
      )}
      {data && data.totalPages > 1 && (
        <div className="pager">
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || data.page <= 1}
            onClick={() => void load(data.page - 1, q, sort)}
          >
            {tt('store.questions.previous')}
          </button>
          <span>
            {tt('store.questions.pageOf', {
              v0: String(data.page), v1: String(data.totalPages),
            })}
          </span>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || data.page >= data.totalPages}
            onClick={() => void load(data.page + 1, q, sort)}
          >
            {tt('store.questions.next')}
          </button>
        </div>
      )}
      <form
        style={{ borderTop: '1px solid var(--line,#ddd)', paddingTop: 12 }}
        onSubmit={(e) => { e.preventDefault(); void ask(); }}
      >
        <h3>{tt('store.questions.askTitle')}</h3>
        <label>
          <span className="sr-only">{tt('store.questions.askTitle')}</span>
          <textarea
            value={askText}
            maxLength={500}
            rows={3}
            placeholder={tt('store.questions.askPlaceholder')}
            onChange={(e) => setAskText(e.target.value)}
            style={{ width: '100%' }}
          />
        </label>
        <p className="seller">{tt('store.questions.askHint')}</p>
        <button className="btn" type="submit" disabled={busy || !askText.trim()}>
          {tt('store.questions.askButton')}
        </button>
      </form>
    </section>
  );
}
