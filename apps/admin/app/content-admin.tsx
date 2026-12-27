'use client';
import { useLanguage } from './language-client';
import { localizedLabels, tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { CONTENT_KIND_LABEL, apiErrorMessage, contentPath, dateTime } from '@/lib/logic';

/**
 * الدفعة 29: إدارة محتوى عربي — صفحات وبنرات وأسئلة شائعة
 * وسياسات مسودة بإصدارات ونشر مجدول وتراجع وتدقيق. نشر سياسة
 * للمالك وحده مع تأكيد مراجعة قانونية وسبب (الخادم يفرضه).
 */

interface Version {
  id: string; version: number; titleAr: string; titleEn?: string | null; bodyHtmlAr: string;
  excerptAr: string | null; linkUrl: string | null; linkLabelAr: string | null;
  status: string; publishAt: string | null; expireAt: string | null;
  legalReviewRequired: boolean; legalReviewConfirmedAt: string | null;
  revision: number;
}
interface Item {
  id: string; slug: string; kind: string; consentType: string | null;
  audience: string; placement: string; sortOrder: number; isDemo: boolean;
  effectiveVersion: number | null; legalReviewPending: boolean;
  versions: Version[];
}
interface AuditRow {
  id: string; action: string; reason: string | null; adminRole: string | null;
  createdAt: string; metadata: Record<string, unknown>;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(body));
  return body as T;
}

const STATUS_LABEL: Record<string, string> = localizedLabels({draft:'admin.content-admin.draft',scheduled:'admin.content-admin.scheduled',published:'admin.content-admin.published',archived:'admin.content-admin.archived'});

export default function AdminContent({
  say, canWrite, canPublish, isOwner,
}: {
  say: (m: string, e?: boolean) => void;
  canWrite: boolean;
  canPublish: boolean;
  isOwner: boolean;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [items, setItems] = useState<Item[] | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [summary, setSummary] = useState<Record<string, { grantedUsers: number; revokedUsers: number }> | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState({
    slug: '', kind: 'page', consentType: 'terms', audience: 'all',
    placement: 'footer', titleAr: '', bodyAr: '', excerptAr: '',
    linkUrl: '', linkLabelAr: '',
  });
  const [versionForm, setVersionForm] = useState<Record<string, { titleAr: string; titleEn?: string | null; bodyAr: string; bodyEn?: string | null }>>({});
  const [publishForm, setPublishForm] = useState<Record<string, { reason: string; legal: boolean; publishAt: string }>>({});
  const [duplicateSlug, setDuplicateSlug] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (kind) params.set('kind', kind);
      const [list, auditRes, summaryRes] = await Promise.all([
        api<{ data: Item[] }>(`admin/content${params.size ? `?${params}` : ''}`),
        api<{ data: AuditRow[] }>('admin/content/audit?limit=30').catch(() => ({ data: [] })),
        api<{ data: Record<string, { grantedUsers: number; revokedUsers: number }> }>(
          'admin/content/consents/summary',
        ).catch(() => ({ data: null })),
      ]);
      setItems(list.data);
      setAudit(auditRes.data);
      setSummary(summaryRes.data);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.content-admin.could-not-load-content'));
    }
  }, [q, kind]);
  useEffect(() => { void load(); }, [load]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
      say(label);
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.content-admin.could-not-complete-it'), true);
    } finally { setBusy(''); }
  };

  const create = () => act(tt('admin.content-admin.content-created-as-draft'), () => api('admin/content', {
    method: 'POST',
    body: JSON.stringify({
      slug: form.slug.trim(), kind: form.kind,
      ...(form.kind === 'policy' ? { consentType: form.consentType } : {}),
      audience: form.audience, placement: form.placement,
      titleAr: form.titleAr, bodyAr: form.bodyAr,
      ...(form.excerptAr.trim() ? { excerptAr: form.excerptAr } : {}),
      ...(form.linkUrl.trim() ? { linkUrl: form.linkUrl.trim() } : {}),
      ...(form.linkLabelAr.trim() ? { linkLabelAr: form.linkLabelAr } : {}),
    }),
  }));

  return (
    <section aria-label={tt('admin.content-admin.content-policy-management')}>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.content-admin.content-policies-consents')}</h3>
          <button type="button" className="btn ghost small" onClick={() => void load()}>{tt('admin.content-admin.refresh')}</button>
        </div>
        <p className="muted">
          {tt('admin.content-admin.pages-banners-faqs-and-policies-with-versions-scheduled')}</p>
        {summary && (
          <p className="muted">
            {tt('admin.content-admin.current-consents-counts-only-no-user-data')}{' '}{tt('admin.content-admin.terms')}{summary.terms?.grantedUsers ?? 0}{tt('admin.content-admin.text')}{' '}{tt('admin.content-admin.privacy')}{summary.privacy?.grantedUsers ?? 0}{tt('admin.content-admin.text')}{' '}{tt('admin.content-admin.marketing')}{summary.marketing?.grantedUsers ?? 0}
            {' '}{tt('admin.content-admin.withdrawn-by')}{summary.marketing?.revokedUsers ?? 0}).
          </p>
        )}
        <form className="filters" onSubmit={(e) => { e.preventDefault(); void load(); }}>
          <label>{tt('admin.content-admin.search')}<input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tt('admin.content-admin.title-or-id')} /></label>
          <label>{tt('admin.content-admin.type')}<select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">{tt('admin.content-admin.all')}</option>
              {Object.entries(CONTENT_KIND_LABEL).map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn">{tt('admin.content-admin.search')}</button>
        </form>
        {error && (
          <p role="alert">⚠️ {error}{' '}
            <button type="button" className="btn ghost small" onClick={() => void load()}>{tt('admin.content-admin.retry')}</button>
          </p>
        )}
        {items === null && !error && <p>{tt('admin.content-admin.loading-content')}</p>}
        {items !== null && items.length === 0 && <p className="muted">{tt('admin.content-admin.no-matching-content')}</p>}
        {(items ?? []).map((item) => (
          <article key={item.id} style={{ borderTop: '1px solid var(--line,#ddd)', padding: '14px 0' }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <b>{dataText(item.versions[0]?.titleAr, item.versions[0]?.titleEn) || item.slug}</b>
              <span className="tag">{CONTENT_KIND_LABEL[item.kind] ?? item.kind}</span>
              <span className="tag" dir="ltr">/{item.slug}</span>
              {item.isDemo && <span className="tag">{tt('admin.content-admin.labelled-demo')}</span>}
              {item.legalReviewPending && <span className="tag">{tt('admin.content-admin.draft-legal-review-and-shahab-s-decision')}</span>}
              <span className="muted">
                {item.effectiveVersion ? tt('admin.content-admin.current-version', { v0: String(item.effectiveVersion) }) : tt('admin.content-admin.no-current-version')}
                {' '}{tt('admin.content-admin.audience')}{item.audience} {tt('admin.content-admin.placement')}{item.placement}
              </span>
              {item.effectiveVersion && <a href={contentPath(item.slug)}>{tt('admin.content-admin.direct-link')}</a>}
            </div>
            {canWrite && item.kind !== 'policy' && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8, alignItems: 'end' }}>
                <label>{tt('admin.content.duplicateSlug')}
                  <input dir="ltr" aria-label={tt('admin.content.duplicateSlug')}
                    placeholder={tt('admin.content.duplicateSlug')}
                    value={duplicateSlug[item.id] ?? ''}
                    onChange={(e) => setDuplicateSlug({
                      ...duplicateSlug, [item.id]: e.target.value.toLowerCase(),
                    })} />
                </label>
                <button type="button" className="btn ghost small" disabled={!!busy}
                  title={tt('admin.content.duplicateNote')}
                  onClick={() => {
                    const newSlug = (duplicateSlug[item.id] ?? '').trim();
                    if (!newSlug) { say(tt('admin.content.duplicateSlugRequired'), true); return; }
                    if (!window.confirm(tt('admin.content.duplicateConfirm'))) return;
                    void act(tt('admin.content.duplicatedDone'), () =>
                      api(`admin/content/${item.id}/duplicate`, {
                        method: 'POST', body: JSON.stringify({ newSlug }),
                      }));
                  }}>{tt('admin.content.duplicate')}</button>
                <span className="muted">{tt('admin.content.duplicateNote')}</span>
              </div>
            )}
            {item.versions.map((v) => {
              const pf = publishForm[v.id] ?? { reason: '', legal: false, publishAt: '' };
              const setPf = (patch: Partial<typeof pf>) =>
                setPublishForm((s) => ({ ...s, [v.id]: { ...pf, ...patch } }));
              return (
                <div key={v.id} style={{ margin: '10px 0 10px 18px', padding: 12, border: '1px solid var(--line,#eee)', borderRadius: 12 }}>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <b>{tt('admin.content-admin.version')}{v.version}</b>
                    <span className="tag">{STATUS_LABEL[v.status] ?? v.status}</span>
                    <span>{dataText(v.titleAr, v.titleEn)}</span>
                    {v.publishAt && <span className="muted">{tt('admin.content-admin.publish')}{dateTime(v.publishAt)}</span>}
                    {v.legalReviewRequired && (
                      <span className="muted">
                        {v.legalReviewConfirmedAt ? tt('admin.content-admin.legal-review-confirmed-at-publishing') : tt('admin.content-admin.needs-legal-review')}
                      </span>
                    )}
                  </div>
                  <div className="muted" style={{ marginTop: 6 }}>{v.excerptAr ?? ''}</div>
                  {canPublish && (v.status === 'draft' || v.status === 'scheduled') && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, alignItems: 'end' }}>
                      <label>{tt('admin.content-admin.scheduled-publish-time-optional')}<input type="datetime-local" value={pf.publishAt}
                          onChange={(e) => setPf({ publishAt: e.target.value })} />
                      </label>
                      <label>{tt('admin.content-admin.reason-for')}<input value={pf.reason} onChange={(e) => setPf({ reason: e.target.value })}
                          placeholder={item.kind === 'policy' ? tt('admin.content-admin.policy-publishing-reason-required') : tt('admin.content-admin.optional-reason')} />
                      </label>
                      {item.kind === 'policy' && (
                        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input type="checkbox" checked={pf.legal} disabled={!isOwner}
                            onChange={(e) => setPf({ legal: e.target.checked })} />
                          {tt('admin.content-admin.i-confirm-the-legal-review-and-publishing-decision')}</label>
                      )}
                      <button type="button" className="btn small" disabled={!!busy || (item.kind === 'policy' && !isOwner)}
                        onClick={() => void act(tt('admin.content-admin.version-published-scheduled', { v0: String(v.version) }), () =>
                          api(`admin/content/${item.id}/versions/${v.id}/publish`, {
                            method: 'POST',
                            body: JSON.stringify({
                              ...(pf.publishAt ? { publishAt: new Date(pf.publishAt).toISOString() } : {}),
                              ...(pf.reason.trim() ? { reason: pf.reason.trim() } : {}),
                              ...(item.kind === 'policy' ? { legalReviewConfirmed: pf.legal } : {}),
                            }),
                          }))}>
                        {pf.publishAt ? tt('admin.content-admin.schedule-publishing') : tt('admin.content-admin.publish-now')}
                      </button>
                      {item.kind === 'policy' && !isOwner && (
                        <span className="muted">{tt('admin.content-admin.publishing-policies-is-owner-only')}</span>
                      )}
                    </div>
                  )}
                  {canPublish && v.status !== 'archived' && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                      <button type="button" className="btn ghost small" disabled={!!busy}
                        onClick={() => {
                          const reason = window.prompt(tt('admin.content-admin.archive-reason-required-for-audit'));
                          if (!reason) return;
                          void act(tt('admin.content-admin.version-archived', { v0: String(v.version) }), () =>
                            api(`admin/content/${item.id}/versions/${v.id}/archive`, {
                              method: 'POST', body: JSON.stringify({ reason }),
                            }));
                        }}>{tt('admin.content-admin.archive')}</button>
                      <button type="button" className="btn ghost small" disabled={!!busy || (item.kind === 'policy' && !isOwner)}
                        onClick={() => {
                          const reason = window.prompt(tt('admin.content-admin.reason-for-rolling-back-to-this-version-creates'));
                          if (!reason) return;
                          const legal = item.kind !== 'policy' ||
                            window.confirm(tt('admin.content-admin.confirm-the-legal-review-and-rollback-publishing-decision'));
                          if (!legal) return;
                          void act(tt('admin.content-admin.rolled-back-to-version', { v0: String(v.version) }), () =>
                            api(`admin/content/${item.id}/rollback`, {
                              method: 'POST',
                              body: JSON.stringify({
                                toVersion: v.version, reason,
                                ...(item.kind === 'policy' ? { legalReviewConfirmed: true } : {}),
                              }),
                            }));
                        }}>{tt('admin.content-admin.roll-back-to-this-version')}</button>
                    </div>
                  )}
                </div>
              );
            })}
            {canWrite && (
              <form
                style={{ display: 'grid', gap: 8, marginTop: 10 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const vf = versionForm[item.id] ?? { titleAr: '', bodyAr: '' };
                  void act(tt('admin.content-admin.new-draft-version-created'), () =>
                    api(`admin/content/${item.id}/versions`, {
                      method: 'POST',
                      body: JSON.stringify({ titleAr: vf.titleAr, bodyAr: vf.bodyAr }),
                    }));
                }}
              >
                <b>{tt('admin.content-admin.new-version-draft')}</b>
                <label>{tt('admin.content-admin.address')}<input required value={versionForm[item.id]?.titleAr ?? ''}
                    onChange={(e) => setVersionForm((s) => ({
                      ...s, [item.id]: { titleAr: e.target.value, bodyAr: s[item.id]?.bodyAr ?? '' },
                    }))} />
                </label>
                <label>{tt('admin.content-admin.text-simple-html-sanitized-server-side')}<textarea required rows={3} value={versionForm[item.id]?.bodyAr ?? ''}
                    onChange={(e) => setVersionForm((s) => ({
                      ...s, [item.id]: { titleAr: s[item.id]?.titleAr ?? '', bodyAr: e.target.value },
                    }))} placeholder={tt('admin.content-admin.p-arabic-text-p')} />
                </label>
                <button type="submit" className="btn ghost small" disabled={!!busy}>{tt('admin.content-admin.create-draft-version')}</button>
              </form>
            )}
          </article>
        ))}
      </div>

      {canWrite && (
        <div className="panel">
          <div className="panelHead"><h3>{tt('admin.content-admin.new-content-draft')}</h3></div>
          <form style={{ display: 'grid', gap: 10 }} onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <label>{tt('admin.content-admin.link-id-lowercase-english-and-hyphens')}<input required dir="ltr" value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="about-us" />
            </label>
            <label>{tt('admin.content-admin.type')}<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                {Object.entries(CONTENT_KIND_LABEL).map(([v, label]) => (
                  <option key={v} value={v}>{label}</option>
                ))}
              </select>
            </label>
            {form.kind === 'policy' && (
              <label>{tt('admin.content-admin.policy-type')}<select value={form.consentType}
                  onChange={(e) => setForm({ ...form, consentType: e.target.value })}>
                  <option value="terms">{tt('admin.content-admin.terms-2')}</option>
                  <option value="privacy">{tt('admin.content-admin.privacy-2')}</option>
                  <option value="marketing">{tt('admin.content-admin.marketing-2')}</option>
                </select>
              </label>
            )}
            <label>{tt('admin.content-admin.audience-2')}<select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
                <option value="all">{tt('admin.content-admin.all')}</option><option value="store">{tt('admin.content-admin.store')}</option>
                <option value="seller">{tt('admin.content-admin.seller')}</option><option value="driver">{tt('admin.content-admin.driver')}</option>
                <option value="admin">{tt('admin.content-admin.admin')}</option>
              </select>
            </label>
            <label>{tt('admin.content-admin.placement-2')}<select value={form.placement} onChange={(e) => setForm({ ...form, placement: e.target.value })}>
                <option value="none">{tt('admin.content-admin.no-placement')}</option><option value="home">{tt('admin.content-admin.store-home')}</option>
                <option value="footer">{tt('admin.content-admin.footer')}</option><option value="checkout">{tt('admin.content-admin.checkout')}</option>
                <option value="seller_home">{tt('admin.content-admin.seller-home')}</option><option value="driver_home">{tt('admin.content-admin.driver-home')}</option>
                <option value="admin">{tt('admin.content-admin.admin')}</option>
              </select>
            </label>
            <label>{tt('admin.content-admin.arabic-title')}<input required value={form.titleAr}
                onChange={(e) => setForm({ ...form, titleAr: e.target.value })} />
            </label>
            <label>{tt('admin.content-admin.text-simple-html-sanitized-server-side-dangerous-links')}<textarea required rows={4} value={form.bodyAr}
                onChange={(e) => setForm({ ...form, bodyAr: e.target.value })}
                placeholder={tt('admin.content-admin.p-arabic-text-p')} />
            </label>
            <label>{tt('admin.content-admin.short-description-seo')}<input value={form.excerptAr}
                onChange={(e) => setForm({ ...form, excerptAr: e.target.value })} />
            </label>
            <label>{tt('admin.content-admin.button-link-optional-safe-only')}<input dir="ltr" value={form.linkUrl}
                onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} placeholder="/content/about" />
            </label>
            <label>{tt('admin.content-admin.button-text')}<input value={form.linkLabelAr}
                onChange={(e) => setForm({ ...form, linkLabelAr: e.target.value })} />
            </label>
            <button type="submit" className="btn" disabled={!!busy}>{tt('admin.content-admin.create-draft')}</button>
          </form>
        </div>
      )}

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.content-admin.latest-content-audit')}</h3></div>
        {audit.length === 0 && <p className="muted">{tt('admin.content-admin.no-records-yet')}</p>}
        <ul>
          {audit.map((row) => (
            <li key={row.id}>
              {dateTime(row.createdAt)} — {row.action}
              {row.adminRole ? ` (${row.adminRole})` : ''}
              {row.reason ? ` — ${row.reason}` : ''}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
