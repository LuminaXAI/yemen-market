'use client';
import { useLanguage } from './language-client';
import { tt, dataText, dataListText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildCategoryBody, categoryTreeLabel, dateTime,
  hasPerm, isValidCategorySlug, CATEGORY_STATUS_LABEL,
  PROPOSAL_STATUS_LABEL, type CategoryProposal, type SearchSynonym,
  type TaxonomyCategory,
} from '@/lib/logic';

/**
 * الدفعة 38: إدارة تصنيفات شجرية ومرادفات بحث واقتراحات بائع —
 * عربية RTL، سبب موثق لكل كتابة، إصدار تفاؤلي، أرشفة/استعادة/
 * حذف غير مستخدم، ترتيب، وقاموس مرادفات شفاف يُعلن للعميل.
 * بقدر الصلاحية: catalog:write للكتابة وقراءة فقط لغيرها.
 * بلا رموز جلسة عبر BFF الإدارة (admin/ مسموحة أصلاً).
 */

interface AuditRow {
  id: string; entityType: string; entityId: string; action: string;
  actorRole: string; reason?: string; at: string;
}

async function fetchJson(path: string, init: RequestInit = {}) {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as { data: never };
}

const EMPTY_FORM = {
  nameAr: '', nameEn: '', slug: '', parentId: '', status: 'draft',
  descriptionAr: '', seoTitleAr: '', seoDescriptionAr: '',
  sellerSelectable: true, isDemo: false, sortOrder: '', reason: '',
};

export default function AdminCatalogTaxonomy(
  { say, permissions }: {
    say: (m: string, e?: boolean) => void;
    permissions?: string[];
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const canWrite = hasPerm(permissions, 'catalog:write');
  const [categories, setCategories] = useState<TaxonomyCategory[]>([]);
  const [synonyms, setSynonyms] = useState<SearchSynonym[]>([]);
  const [proposals, setProposals] = useState<CategoryProposal[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState<TaxonomyCategory | null>(null);
  const [synForm, setSynForm] = useState({ termAr: '', expansionAr: '', reason: '' });
  const [decisionReason, setDecisionReason] = useState('');
  const [dupSlug, setDupSlug] = useState<Record<string, string>>({});
  const [dupNameAr, setDupNameAr] = useState<Record<string, string>>({});
  const [dupNameEn, setDupNameEn] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [cats, syns, props, aud] = await Promise.all([
        fetchJson('admin/catalog/categories'),
        fetchJson('admin/catalog/synonyms'),
        fetchJson('admin/catalog/category-proposals'),
        fetchJson('admin/catalog/audit?limit=20'),
      ]);
      setCategories((cats.data as { categories: TaxonomyCategory[] }).categories);
      setSynonyms((syns.data as { synonyms: SearchSynonym[] }).synonyms);
      setProposals((props.data as { proposals: CategoryProposal[] }).proposals);
      setAudit((aud.data as { audit: AuditRow[] }).audit);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.catalog.could-not-load-categories'));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); say(ok); await load(); }
    catch (e) { say(e instanceof Error ? e.message : tt('admin.catalog.could-not-complete-it'), true); }
    finally { setBusy(false); }
  };

  const submitCategory = () => {
    if (!form.nameAr.trim() || !form.reason.trim()) {
      say(tt('admin.catalog.category-name-and-a-documented-reason-are-required'), true); return;
    }
    if (!isValidCategorySlug(form.slug)) {
      say(tt('admin.catalog.clean-link-must-be-lowercase-english-letters-digits'), true); return;
    }
    const body = buildCategoryBody(form);
    void act(
      () => editing
        ? fetchJson(`admin/catalog/categories/${editing.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ ...body, version: editing.version }),
          })
        : fetchJson('admin/catalog/categories', {
            method: 'POST', body: JSON.stringify(body),
          }),
      editing ? tt('admin.catalog.category-updated-and-documented-in-audit') : tt('admin.catalog.category-created-and-documented-in-audit'),
    ).then(() => { setForm(EMPTY_FORM); setEditing(null); });
  };

  const startEdit = (c: TaxonomyCategory) => {
    setEditing(c);
    setForm({
      nameAr: c.nameAr, nameEn: c.nameEn, slug: c.slug,
      parentId: c.parentId ?? '', status: c.status,
      descriptionAr: c.descriptionAr ?? '',
      seoTitleAr: c.seoTitleAr ?? '',
      seoDescriptionAr: c.seoDescriptionAr ?? '',
      sellerSelectable: c.sellerSelectable, isDemo: c.isDemo,
      sortOrder: String(c.sortOrder), reason: '',
    });
  };

  const move = (c: TaxonomyCategory, delta: number) => {
    const reason = decisionReason.trim();
    if (!reason) { say(tt('admin.catalog.write-a-documented-reason-in-the-general-reason'), true); return; }
    void act(
      () => fetchJson('admin/catalog/categories/reorder', {
        method: 'POST',
        body: JSON.stringify({
          items: [{
            id: c.id,
            sortOrder: Math.max(0, c.sortOrder + delta),
            version: c.version,
          }],
          reason,
        }),
      }),
      tt('admin.catalog.category-order-updated'),
    );
  };

  if (loading) {
    return <div className="state" role="status" aria-busy="true">{tt('admin.catalog.loading-categories-synonyms')}</div>;
  }
  if (error) {
    return (
      <div className="state" role="alert">
        <p>{error}</p>
        <button className="btn" onClick={() => void load()}>{tt('admin.catalog.try-again')}</button>
      </div>
    );
  }

  return (
    <div>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.catalog.category-tree')}</h3>
          <span className="muted small">
            {tt('admin.catalog.public-and-seo-for-published-only-the-parent')}{!canWrite && tt('admin.catalog.your-account-is-read-only-here')}
          </span>
        </div>
        <label className="field">{tt('admin.catalog.general-documented-reason-for-ordering-archiving-deletion-deciding')}<input value={decisionReason}
            onChange={(e) => setDecisionReason(e.target.value)}
            placeholder={tt('admin.catalog.reason-shown-in-audit')} />
        </label>
        {categories.length === 0
          ? <p className="muted">{tt('admin.catalog.no-categories-yet')}</p>
          : (
            <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.catalog.category-tree-table')}>
              <table>
                <thead><tr>
                  <th scope="col">{tt('admin.catalog.category')}</th><th scope="col">{tt('admin.catalog.path')}</th>
                  <th scope="col">{tt('admin.catalog.published-products-with-descendants')}</th>
                  <th scope="col">{tt('admin.catalog.seller-selection')}</th><th scope="col">{tt('admin.catalog.order')}</th>
                  <th scope="col">{tt('admin.catalog.actions')}</th>
                </tr></thead>
                <tbody>
                  {categories.map((c) => (
                    <tr key={c.id}>
                      <td>{categoryTreeLabel(c)}<br />
                        <span className="muted small" dir="ltr">/categories/{c.slug}</span></td>
                      <td>{dataListText(c.pathAr, c.pathEn)}</td>
                      <td>{c.publishedProductCount}</td>
                      <td>{c.sellerSelectable ? tt('admin.catalog.available') : tt('admin.catalog.unavailable')}</td>
                      <td>{c.sortOrder}</td>
                      <td>
                        {canWrite && <>
                          <button className="btn btn-ghost btn-sm" disabled={busy}
                            onClick={() => startEdit(c)}>{tt('admin.catalog.edit-move')}</button>{' '}
                          <button className="btn btn-ghost btn-sm" disabled={busy}
                            onClick={() => move(c, -1)}>↑</button>{' '}
                          <button className="btn btn-ghost btn-sm" disabled={busy}
                            onClick={() => move(c, 1)}>↓</button>{' '}
                          {c.status !== 'archived'
                            ? <button className="btn btn-ghost btn-sm" disabled={busy}
                                onClick={() => {
                                  if (!decisionReason.trim()) { say(tt('admin.catalog.write-a-documented-reason-first'), true); return; }
                                  void act(() => fetchJson(
                                    `admin/catalog/categories/${c.id}/archive`,
                                    { method: 'POST', body: JSON.stringify({ version: c.version, reason: decisionReason.trim() }) },
                                  ), tt('admin.catalog.category-archived'));
                                }}>{tt('admin.catalog.archive')}</button>
                            : <button className="btn btn-ghost btn-sm" disabled={busy}
                                onClick={() => {
                                  if (!decisionReason.trim()) { say(tt('admin.catalog.write-a-documented-reason-first'), true); return; }
                                  void act(() => fetchJson(
                                    `admin/catalog/categories/${c.id}/restore`,
                                    { method: 'POST', body: JSON.stringify({ version: c.version, reason: decisionReason.trim(), status: 'draft' }) },
                                  ), tt('admin.catalog.category-restored-as-draft'));
                                }}>{tt('admin.catalog.restore')}</button>}{' '}
                          <button className="btn btn-ghost btn-sm" disabled={busy}
                            onClick={() => {
                              if (!decisionReason.trim()) { say(tt('admin.catalog.write-a-documented-reason-first'), true); return; }
                              void act(() => fetchJson(
                                `admin/catalog/categories/${c.id}?reason=${encodeURIComponent(decisionReason.trim())}`,
                                { method: 'DELETE' },
                              ), tt('admin.catalog.unused-category-deleted'));
                            }}>{tt('admin.catalog.delete')}</button>{' '}
                          <input dir="ltr" aria-label={tt('admin.catalog.duplicateCategorySlug')}
                            placeholder={tt('admin.catalog.duplicateCategorySlug')}
                            value={dupSlug[c.id] ?? ''}
                            onChange={(e) => setDupSlug({ ...dupSlug, [c.id]: e.target.value })} />{' '}
                          <input aria-label={tt('admin.catalog.duplicateCategoryNameAr')}
                            placeholder={tt('admin.catalog.duplicateCategoryNameAr')}
                            value={dupNameAr[c.id] ?? ''}
                            onChange={(e) => setDupNameAr({ ...dupNameAr, [c.id]: e.target.value })} />{' '}
                          <input dir="ltr" aria-label={tt('admin.catalog.duplicateCategoryNameEn')}
                            placeholder={tt('admin.catalog.duplicateCategoryNameEn')}
                            value={dupNameEn[c.id] ?? ''}
                            onChange={(e) => setDupNameEn({ ...dupNameEn, [c.id]: e.target.value })} />{' '}
                          <button className="btn btn-ghost btn-sm" disabled={busy}
                            title={tt('admin.catalog.duplicateCategoryNote')}
                            onClick={() => {
                              if (!decisionReason.trim()) { say(tt('admin.catalog.write-a-documented-reason-first'), true); return; }
                              if (!window.confirm(tt('admin.catalog.duplicateCategoryConfirm'))) return;
                              void act(() => fetchJson(
                                `admin/catalog/categories/${c.id}/duplicate`,
                                { method: 'POST', body: JSON.stringify({
                                  slug: (dupSlug[c.id] ?? '').trim(),
                                  nameAr: (dupNameAr[c.id] ?? '').trim(),
                                  nameEn: (dupNameEn[c.id] ?? '').trim(),
                                  reason: decisionReason.trim(),
                                }) },
                              ), tt('admin.catalog.duplicatedCategoryDone'));
                            }}>{tt('admin.catalog.duplicateCategory')}</button>
                          <span className="muted small">{tt('admin.catalog.duplicateCategoryNote')}</span>
                        </>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>

      {canWrite && (
        <div className="panel">
          <div className="panelHead">
            <h3>{editing ? tt('admin.catalog.edit-move-2', { v0: String(dataText(editing.nameAr, editing.nameEn)) }) : tt('admin.catalog.new-category')}</h3>
            {editing && (
              <button className="btn btn-ghost btn-sm"
                onClick={() => { setEditing(null); setForm(EMPTY_FORM); }}>
                {tt('admin.catalog.cancel-editing')}</button>
            )}
          </div>
          <div className="filters">
            <label>{tt('admin.catalog.arabic-name')}<input value={form.nameAr}
                onChange={(e) => setForm({ ...form, nameAr: e.target.value })} /></label>
            <label>{tt('admin.catalog.english-name')}<input value={form.nameEn} dir="ltr"
                onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            <label>{tt('admin.catalog.clean-link-slug')}<input value={form.slug} dir="ltr" placeholder="specialty-coffee"
                onChange={(e) => setForm({ ...form, slug: e.target.value })} /></label>
            <label>{tt('admin.catalog.parent')}<select value={form.parentId}
                onChange={(e) => setForm({ ...form, parentId: e.target.value })}>
                <option value="">{tt('admin.catalog.no-parent-root')}</option>
                {categories
                  .filter((c) => c.id !== editing?.id && c.status !== 'archived')
                  .map((c) => (
                    <option key={c.id} value={c.id}>{categoryTreeLabel(c)}</option>
                  ))}
              </select></label>
            <label>{tt('admin.catalog.status')}<select value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {Object.entries(CATEGORY_STATUS_LABEL).map(([v, label]) => (
                  <option key={v} value={v}>{label}</option>
                ))}
              </select></label>
            <label>{tt('admin.catalog.sort')}<input type="number" min="0" value={form.sortOrder}
                onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} /></label>
            <label>{tt('admin.catalog.arabic-description')}<input value={form.descriptionAr}
                onChange={(e) => setForm({ ...form, descriptionAr: e.target.value })} /></label>
            <label>{tt('admin.catalog.seo-title')}<input value={form.seoTitleAr}
                onChange={(e) => setForm({ ...form, seoTitleAr: e.target.value })} /></label>
            <label>{tt('admin.catalog.seo-description')}<input value={form.seoDescriptionAr}
                onChange={(e) => setForm({ ...form, seoDescriptionAr: e.target.value })} /></label>
            <label>{tt('admin.catalog.seller-selection-2')}<select value={form.sellerSelectable ? '1' : '0'}
                onChange={(e) => setForm({ ...form, sellerSelectable: e.target.value === '1' })}>
                <option value="1">{tt('admin.catalog.available-to-seller')}</option>
                <option value="0">{tt('admin.catalog.not-available-to-seller')}</option>
              </select></label>
            <label>{tt('admin.catalog.labelled-demo')}<select value={form.isDemo ? '1' : '0'}
                onChange={(e) => setForm({ ...form, isDemo: e.target.value === '1' })}>
                <option value="0">{tt('admin.catalog.real')}</option>
                <option value="1">{tt('admin.catalog.labelled-demo')}</option>
              </select></label>
            <label>{tt('admin.catalog.documented-reason')}<input value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
          </div>
          <button className="btn" disabled={busy} onClick={submitCategory}>
            {editing ? tt('admin.catalog.save-edit') : tt('admin.catalog.create-category')}
          </button>
        </div>
      )}

      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.catalog.transparent-search-synonym-dictionary')}</h3>
          <span className="muted small">
            {tt('admin.catalog.an-enabled-synonym-is-declared-to-the-customer')}</span>
        </div>
        {synonyms.length === 0
          ? <p className="muted">{tt('admin.catalog.no-synonyms-yet')}</p>
          : (
            <ul>
              {synonyms.map((syn) => (
                <li key={syn.id}>
                  «{syn.termAr}» ← «{syn.expansionAr}»
                  {' · '}{syn.isActive ? tt('admin.catalog.enabled') : tt('admin.catalog.suspended')}
                  {syn.isDemo ? tt('admin.catalog.labelled-demo-2') : ''}
                  {canWrite && <>
                    {' '}
                    <button className="btn btn-ghost btn-sm" disabled={busy}
                      onClick={() => {
                        if (!decisionReason.trim()) { say(tt('admin.catalog.write-a-documented-reason-in-the-general-reason'), true); return; }
                        void act(() => fetchJson(`admin/catalog/synonyms/${syn.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({
                            isActive: !syn.isActive, version: syn.version,
                            reason: decisionReason.trim(),
                          }),
                        }), syn.isActive ? tt('admin.catalog.synonym-disabled') : tt('admin.catalog.synonym-enabled'));
                      }}>
                      {syn.isActive ? tt('admin.catalog.off') : tt('admin.catalog.enable')}
                    </button>{' '}
                    <button className="btn btn-ghost btn-sm" disabled={busy}
                      onClick={() => {
                        if (!decisionReason.trim()) { say(tt('admin.catalog.write-a-documented-reason-in-the-general-reason'), true); return; }
                        void act(() => fetchJson(
                          `admin/catalog/synonyms/${syn.id}?reason=${encodeURIComponent(decisionReason.trim())}`,
                          { method: 'DELETE' },
                        ), tt('admin.catalog.synonym-deleted'));
                      }}>{tt('admin.catalog.delete')}</button>
                  </>}
                </li>
              ))}
            </ul>
          )}
        {canWrite && (
          <div className="filters">
            <label>{tt('admin.catalog.term')}<input value={synForm.termAr} placeholder={tt('admin.catalog.coffee-beans')}
                onChange={(e) => setSynForm({ ...synForm, termAr: e.target.value })} /></label>
            <label>{tt('admin.catalog.expansion')}<input value={synForm.expansionAr} placeholder={tt('admin.catalog.coffee')}
                onChange={(e) => setSynForm({ ...synForm, expansionAr: e.target.value })} /></label>
            <label>{tt('admin.catalog.documented-reason')}<input value={synForm.reason}
                onChange={(e) => setSynForm({ ...synForm, reason: e.target.value })} /></label>
            <button className="btn" disabled={busy}
              onClick={() => void act(
                () => fetchJson('admin/catalog/synonyms', {
                  method: 'POST', body: JSON.stringify(synForm),
                }),
                tt('admin.catalog.synonym-added-to-the-dictionary'),
              ).then(() => setSynForm({ termAr: '', expansionAr: '', reason: '' }))}>
              {tt('admin.catalog.add-synonym')}</button>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.catalog.seller-category-proposals')}</h3></div>
        {proposals.length === 0
          ? <p className="muted">{tt('admin.catalog.no-proposals-yet-sellers-propose-from-their-portal')}</p>
          : (
            <ul>
              {proposals.map((proposal) => (
                <li key={proposal.id}>
                  <b>{dataText(proposal.nameAr, proposal.nameEn)}</b>
                  {' · '}{PROPOSAL_STATUS_LABEL[proposal.status] ?? proposal.status}
                  {tt('admin.catalog.from')}{dataText(proposal.sellerNameAr, proposal.sellerNameEn) || proposal.sellerId}
                  {proposal.sellerIsDemo ? tt('admin.catalog.demo-store') : ''}
                  {' · '}{dateTime(proposal.createdAt)}
                  <br /><span className="muted small">{tt('admin.catalog.seller-s-reason')}{proposal.reason}</span>
                  {proposal.decisionReason && (
                    <><br /><span className="muted small">
                      {tt('admin.catalog.admin-decision')}{proposal.decisionReason}
                    </span></>
                  )}
                  {canWrite && proposal.status === 'pending' && <>
                    {' '}
                    <button className="btn btn-sm" disabled={busy}
                      onClick={() => {
                        if (!decisionReason.trim()) { say(tt('admin.catalog.write-the-decision-reason-in-the-general-reason'), true); return; }
                        void act(() => fetchJson(
                          `admin/catalog/category-proposals/${proposal.id}/approve`,
                          { method: 'POST', body: JSON.stringify({ version: proposal.version, reason: decisionReason.trim() }) },
                        ), tt('admin.catalog.proposal-approved-and-category-created'));
                      }}>{tt('admin.catalog.approve-create')}</button>{' '}
                    <button className="btn btn-ghost btn-sm" disabled={busy}
                      onClick={() => {
                        if (!decisionReason.trim()) { say(tt('admin.catalog.write-the-decision-reason-in-the-general-reason'), true); return; }
                        void act(() => fetchJson(
                          `admin/catalog/category-proposals/${proposal.id}/reject`,
                          { method: 'POST', body: JSON.stringify({ version: proposal.version, reason: decisionReason.trim() }) },
                        ), tt('admin.catalog.proposal-rejected-with-a-documented-reason'));
                      }}>{tt('admin.catalog.reject')}</button>
                  </>}
                </li>
              ))}
            </ul>
          )}
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.catalog.latest-categories-synonyms-audit')}</h3></div>
        {audit.length === 0
          ? <p className="muted">{tt('admin.catalog.no-audit-yet')}</p>
          : (
            <ul>
              {audit.map((row) => (
                <li key={row.id}>
                  {row.entityType} · {row.action} · {row.actorRole}
                  {' · '}{dateTime(row.at)}
                  {row.reason ? ` · ${row.reason}` : ''}
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  );
}
