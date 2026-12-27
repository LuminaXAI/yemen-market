'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, categoryOptionLabel, dateTime, selectableCategories,
  PROPOSAL_STATUS_LABEL, type Category, type CategoryProposal,
} from '@/lib/logic';

/**
 * الدفعة 38: بائع يقترح تصنيفاً ضمن المسموح — لا ينشئ بنفسه،
 * الإدارة تعتمد أو ترفض بسبب، ويرى اقتراحات متجره فقط.
 * عبر BFF البائع (seller/ مسموحة) بلا رموز جلسة.
 */
export default function CategoryProposals(
  { categories, say }: {
    categories: Category[];
    say: (m: string, e?: boolean) => void;
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [proposals, setProposals] = useState<CategoryProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    nameAr: '', nameEn: '', parentId: '', reason: '',
  });

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await fetch('/api/seller/category-proposals');
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setProposals(b.data.proposals);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.category.could-not-load-your-proposals'));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const submit = async () => {
    if (!form.nameAr.trim() || !form.reason.trim()) {
      say(tt('seller.category.proposed-category-name-and-proposal-reason-are'), true); return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/seller/category-proposals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          nameAr: form.nameAr.trim(),
          ...(form.nameEn.trim() ? { nameEn: form.nameEn.trim() } : {}),
          ...(form.parentId ? { parentId: form.parentId } : {}),
          reason: form.reason.trim(),
        }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      say(tt('seller.category.your-proposal-was-sent-to-admin-the'));
      setForm({ nameAr: '', nameEn: '', parentId: '', reason: '' });
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('seller.category.could-not-send-the-proposal'), true);
    } finally { setBusy(false); }
  };

  if (loading) {
    return <div className="panel state" role="status" aria-busy="true">{tt('seller.category.loading-your-proposals')}</div>;
  }
  if (error) {
    return (
      <div className="panel state" role="alert">
        <p>{error}</p>
        <button type="button" className="btn" onClick={() => void load()}>
          {tt('seller.app.retry')}</button>
      </div>
    );
  }
  return (
    <section className="panel">
      <h2>{tt('seller.category.suggest-a-new-category')}</h2>
      <p className="seller">
        {tt('seller.category.you-choose-your-products-categories-from-published')}</p>
      <div className="filters">
        <label>{tt('seller.category.proposed-category-name')}<input value={form.nameAr} placeholder={tt('seller.category.yemeni-spices')}
            onChange={(e) => setForm({ ...form, nameAr: e.target.value })} /></label>
        <label>{tt('seller.category.english-name')}<input value={form.nameEn} dir="ltr" placeholder="Yemeni Spices"
            onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
        <label>{tt('seller.category.under-category-optional')}<select value={form.parentId}
            onChange={(e) => setForm({ ...form, parentId: e.target.value })}>
            <option value="">{tt('seller.category.top-level-category')}</option>
            {selectableCategories(categories).map((c) => (
              <option key={c.id} value={c.id}>{categoryOptionLabel(c)}</option>
            ))}
          </select></label>
        <label>{tt('seller.category.proposal-reason')}<input value={form.reason} placeholder={tt('seller.category.no-existing-category-fits-my-products')}
            onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
      </div>
      <button type="button" className="btn" disabled={busy}
        onClick={() => void submit()}>
        {tt('seller.category.send-proposal-to-admin')}</button>
      <h3 style={{ marginTop: 24 }}>{tt('seller.category.my-proposals')}</h3>
      {proposals.length === 0
        ? <p className="seller">{tt('seller.category.no-proposals-yet')}</p>
        : (
          <ul>
            {proposals.map((proposal) => (
              <li key={proposal.id}>
                <b>{dataText(proposal.nameAr, proposal.nameEn)}</b>
                {' · '}{PROPOSAL_STATUS_LABEL[proposal.status] ?? proposal.status}
                {' · '}{dateTime(proposal.createdAt)}
                {proposal.decisionReason && (
                  <><br /><span className="seller">
                    {tt('seller.category.admin-decision', { v0: String(proposal.decisionReason) })}</span></>
                )}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
