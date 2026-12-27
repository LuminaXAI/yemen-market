'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  REFERRAL_REVIEW_LABEL, REFERRAL_STATUS_LABEL, apiErrorMessage,
  buildReferralRulesBody, dateTime, hasPerm, referralFormFromRules,
  referralScopeLabel, yer,
  type ReferralReport, type ReferralRow, type ReferralRulesForm,
  type ReferralRulesView,
} from '@/lib/logic';

/**
 * الدفعة 45 للإدارة: قواعد إحالات وحالات ومراجعة بشرية وتصدير
 * آمن وتدقيق، عبر BFF بكوكيز httpOnly. القواعد معطّلة/تجريبية
 * افتراضياً بقيم افتراضية معلنة لا أرقام تجارية مقررة، والتفعيل
 * الحقيقي للمالك وحده بتأكيد صريح وسبب موثق ولا يأتي من Seed —
 * الفرض خادمي دائماً والواجهة تخفي فقط. المكافأة نقاط داخل
 * النظام فقط، لا نقد ولا صرف ولا تحويل بنكي. إشارات المخاطر
 * مراجعة بشرية فقط، بلا حظر أو إلغاء تلقائي.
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

export default function AdminReferrals({
  say, permissions, isOwner,
}: {
  say: (t: string, e?: boolean) => void;
  permissions?: string[];
  isOwner: boolean;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const canWrite = hasPerm(permissions, 'referrals:write');
  const [rules, setRules] = useState<ReferralRulesView | null>(null);
  const [form, setForm] = useState<ReferralRulesForm | null>(null);
  const [report, setReport] = useState<ReferralReport | null>(null);
  const [rows, setRows] = useState<ReferralRow[]>([]);
  const [scope, setScope] = useState('all');
  const [status, setStatus] = useState('');
  const [reviewStatus, setReviewStatus] = useState('');
  const [search, setSearch] = useState('');
  const [reasonById, setReasonById] = useState<Record<string, string>>({});
  const [audit, setAudit] = useState<{
    id: string; action: string; actorRole: string | null;
    reason: string | null; at: string;
  }[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const q = new URLSearchParams();
      q.set('scope', scope);
      if (status) q.set('status', status);
      if (reviewStatus) q.set('reviewStatus', reviewStatus);
      if (search.trim()) q.set('search', search.trim());
      q.set('pageSize', '50');
      const [r, rep, list, aud] = await Promise.all([
        api<{ data: ReferralRulesView }>('admin/referrals/rules'),
        api<{ data: ReferralReport }>('admin/referrals/report?scope=all'),
        api<{ data: ReferralRow[] }>(`admin/referrals?${q}`),
        api<{ data: typeof audit }>('admin/referrals/audit?pageSize=50'),
      ]);
      setRules(r.data);
      setForm((old) => (old && old.reason ? old : referralFormFromRules(r.data)));
      setReport(rep.data);
      setRows(list.data);
      setAudit(aud.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : tt('admin.referrals.could-not-load-referrals'));
    }
  }, [scope, status, reviewStatus, search]);

  useEffect(() => { void load(); }, [load]);

  if (error && !rules) {
    return (
      <div className="state" role="alert">
        <p>⚠️ {error}</p>
        <button className="btn" onClick={() => void load()}>{tt('admin.referrals.retry')}</button>
      </div>
    );
  }
  if (!rules || !form) {
    return <div className="state" role="status" aria-busy="true">{tt('admin.referrals.loading-referrals')}</div>;
  }

  const saveRules = async () => {
    setBusy('rules');
    try {
      const r = await api<{ data: ReferralRulesView }>('admin/referrals/rules', {
        method: 'PATCH',
        body: JSON.stringify(buildReferralRulesBody(form, rules.version)),
      });
      setRules(r.data);
      setForm(referralFormFromRules(r.data));
      say(tt('admin.referrals.referral-rules-saved-with-a-documented-reason-and'));
      await load();
    } catch (err) {
      say(err instanceof Error ? err.message : tt('admin.referrals.could-not-save-the-rules'), true);
    } finally { setBusy(''); }
  };
  const act = async (key: string, path: string, body: unknown, done: string) => {
    setBusy(key);
    try {
      await api(path, { method: 'POST', body: JSON.stringify(body) });
      say(done);
      await load();
    } catch (err) {
      say(err instanceof Error ? err.message : tt('admin.referrals.could-not-complete-it'), true);
    } finally { setBusy(''); }
  };

  const numField = (
    label: string, key: keyof ReferralRulesForm, hint?: string,
  ) => (
    <label className="field">{label}
      <input
        type="number" min="0" dir="ltr" disabled={!canWrite}
        value={String(form[key])}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
      {hint && <small>{hint}</small>}
    </label>
  );

  return (
    <div>
      <div className="coupon-banner" role="status">
        {rules.isDemo || !rules.isEnabled ? '⚠️ ' : ''}{dataText(rules.disclaimerAr, rules.disclaimerEn)}
      </div>
      <p className="seller">{dataText(rules.defaultsNoteAr, rules.defaultsNoteEn)}</p>
      <p className="seller">{dataText(rules.qualifyingNoteAr, rules.qualifyingNoteEn)}</p>
      <p className="seller">
        {tt('admin.referrals.risk-signals-rapid-referrals-approximate-same-device-network')}</p>

      <section className="panel">
        <h2>{tt('admin.referrals.referral-rules')}{rules.isEnabled ? tt('admin.referrals.enabled') : tt('admin.referrals.disabled')} · {referralScopeLabel(rules.isDemo)} {tt('admin.referrals.version')}{rules.version}</h2>
        <div className="row">
          <label className="field">{tt('admin.referrals.activation')}<select
              disabled={!canWrite}
              value={form.isEnabled ? '1' : '0'}
              onChange={(e) => setForm({ ...form, isEnabled: e.target.value === '1' })}
            >
              <option value="0">{tt('admin.referrals.disabled-safe-default')}</option>
              <option value="1">{tt('admin.referrals.enabled')}</option>
            </select>
          </label>
          <label className="field">{tt('admin.referrals.scope')}<select
              disabled={!canWrite} value={form.scope}
              onChange={(e) => setForm({ ...form, scope: e.target.value })}
            >
              <option value="demo">{tt('admin.referrals.labelled-demo')}</option>
              <option value="real">{tt('admin.referrals.real-owner-s-decision-only')}</option>
            </select>
          </label>
        </div>
        <div className="row">
          {numField(tt('admin.referrals.referrer-reward-in-system-points'), 'referrerRewardPoints')}
          {numField(tt('admin.referrals.referee-reward-in-system-points'), 'refereeRewardPoints')}
          {numField(tt('admin.referrals.minimum-qualifying-order-yer-items-after-discounts'), 'minQualifyingOrderYer')}
        </div>
        <div className="row">
          {numField(tt('admin.referrals.attribution-deadline-before-expiry-days'), 'attributionExpiryDays')}
          {numField(tt('admin.referrals.reward-points-validity-days'), 'rewardExpiryDays')}
        </div>
        {form.isEnabled && form.scope === 'real' && (
          <div className="coupon-banner" role="alert">
            <label>
              <input
                type="checkbox" disabled={!isOwner}
                checked={form.confirmRealActivation}
                onChange={(e) => setForm({ ...form, confirmRealActivation: e.target.checked })}
              />{' '}
              {tt('admin.referrals.i-explicitly-confirm-enabling-real-referrals-by-my')}{!isOwner && tt('admin.referrals.owner-only-server-enforced')}
            </label>
          </div>
        )}
        <label className="field">{tt('admin.referrals.documented-change-reason-required')}<input
            disabled={!canWrite} value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
            placeholder={tt('admin.referrals.example-labelled-demo-setup-before-any-commercial-decision')}
          />
        </label>
        <button
          className="btn" disabled={!canWrite || busy === 'rules'}
          onClick={() => void saveRules()}
        >
          {tt('admin.referrals.save-rules')}</button>
        {!canWrite && <p className="seller">{tt('admin.referrals.your-permission-is-read-only-in-referrals')}</p>}
        {rules.updatedReason && (
          <p className="seller">
            {tt('admin.referrals.last-change')}{dateTime(rules.updatedAt)} — {rules.updatedReason}
          </p>
        )}
      </section>

      {report && (
        <section className="panel">
          <h2>{tt('admin.referrals.separate-demo-real-report')}</h2>
          <p className="seller">{dataText(report.noteAr, report.noteEn)}</p>
          <div className="totals">
            {report.byStatus.map((r) => (
              <div className="spread" key={`${r.scope}-${r.status}`}>
                <span>{referralScopeLabel(r.isDemo)} · {REFERRAL_STATUS_LABEL[r.status] ?? r.status}</span>
                <b>{r.referrals}</b>
              </div>
            ))}
            {report.ledgerByType.map((r) => (
              <div className="spread" key={`${r.scope}-${r.entryType}`}>
                <span>
                  {tt('admin.referrals.ledger')}{referralScopeLabel(r.isDemo)} · {REFERRAL_STATUS_LABEL[r.entryType] ?? r.entryType}
                </span>
                <b>{r.entries} {tt('admin.referrals.entries')}{r.points} {tt('admin.referrals.gross-points')}{r.creditedPoints} {tt('admin.referrals.actually-added')}</b>
              </div>
            ))}
            <div className="spread">
              <span>{tt('admin.referrals.needs-human-review')}</span><b>{report.needsReview}</b>
            </div>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <a className="btn btn-ghost" href="/api/admin/referrals/export?format=csv&scope=all">
              {tt('admin.referrals.safe-csv-export')}</a>
            <a className="btn btn-ghost" href="/api/admin/referrals/export?format=json&scope=all">
              {tt('admin.referrals.export-json')}</a>
            <button
              className="btn btn-ghost" disabled={!canWrite || busy === 'expire'}
              onClick={() => void act(
                'expire', 'admin/referrals/expire-due',
                { reason: 'إنهاء نسب منقضية المهلة من لوحة الإدارة' },
                tt('admin.referrals.expired-attributions-checked-and-due-ones-ended-with'),
              )}
            >
              {tt('admin.referrals.end-expired-attributions')}</button>
          </div>
        </section>
      )}

      <section className="panel">
        <h2>{tt('admin.referrals.referrals')}</h2>
        <div className="row">
          <label className="field">{tt('admin.referrals.scope')}<select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="all">{tt('admin.referrals.all')}</option>
              <option value="demo">{tt('admin.referrals.labelled-demo')}</option>
              <option value="real">{tt('admin.referrals.real')}</option>
            </select>
          </label>
          <label className="field">{tt('admin.referrals.status')}<select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{tt('admin.referrals.all')}</option>
              {Object.entries(REFERRAL_STATUS_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label className="field">{tt('admin.referrals.review')}<select value={reviewStatus} onChange={(e) => setReviewStatus(e.target.value)}>
              <option value="">{tt('admin.referrals.all')}</option>
              {Object.entries(REFERRAL_REVIEW_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label className="field">{tt('admin.referrals.search-code-phone-order')}<input dir="ltr" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
        </div>
        {rows.length === 0 && <p className="seller">{tt('admin.referrals.no-matching-referrals-real-referrals-are-not-seeded')}</p>}
        {rows.map((row) => (
          <article key={row.id} className="panel" style={{ marginTop: 12 }}>
            <div className="spread">
              <b dir="ltr">{row.code}</b>
              <span>{referralScopeLabel(row.isDemo)} · {dataText(row.statusLabelAr, row.statusLabelEn)}</span>
            </div>
            <p className="seller">
              {tt('admin.referrals.referrer')}{row.referrer.nameAr || tt('admin.referrals.customer')} · <span dir="ltr">{row.referrer.phoneMasked}</span>
              {' '}{tt('admin.referrals.referee')}{row.referee.nameAr || tt('admin.referrals.new-customer')} · <span dir="ltr">{row.referee.phoneMasked}</span>
            </p>
            <p className="seller">
              {tt('admin.referrals.attributed')}{dateTime(row.attributedAt)} {tt('admin.referrals.expires')}{dateTime(row.expiresAt)}
              {row.qualifyingOrderNumber && tt('admin.referrals.qualifying-order', { v0: String(row.qualifyingOrderNumber) })}
              {row.earnedAt && tt('admin.referrals.earned', { v0: String(dateTime(row.earnedAt)) })}
              {row.snapshot && tt('admin.referrals.snapshot-referrer-and-referee-points-threshold-rules-version', { v0: String(row.snapshot.referrerPoints), v1: String(row.snapshot.refereePoints), v2: String(yer(row.snapshot.minQualifyingOrderYer)), v3: String(row.snapshot.rulesVersion) })}
              {row.reversedAt && tt('admin.referrals.reversed', { v0: String(dateTime(row.reversedAt)), v1: String(row.reversalReason ?? '') })}
            </p>
            {row.riskSignals.length > 0 && (
              <p className="seller" role="status">
                {tt('admin.referrals.human-review-signals-only')}{row.riskSignals.map((s) => dataText(s.labelAr, s.labelEn)).join(tt('admin.referrals.text'))}
                {' '}· {REFERRAL_REVIEW_LABEL[row.reviewStatus] ?? row.reviewStatus}
                {row.reviewReason ? ` — ${row.reviewReason}` : ''}
              </p>
            )}
            {canWrite && (
              <div className="row">
                <input
                  placeholder={tt('admin.referrals.documented-reason-for-review-or-reversal')}
                  value={reasonById[row.id] ?? ''}
                  onChange={(e) => setReasonById({ ...reasonById, [row.id]: e.target.value })}
                />
                <button
                  className="btn btn-ghost" disabled={busy === `review-${row.id}`}
                  onClick={() => void act(
                    `review-${row.id}`, `admin/referrals/${row.id}/review`,
                    { decision: 'reviewed', reason: reasonById[row.id] ?? '' },
                    tt('admin.referrals.human-review-recorded-without-blocking-or-automatic-cancellation'),
                  )}
                >{tt('admin.referrals.human-review')}</button>
                <button
                  className="btn btn-ghost" disabled={busy === `dismiss-${row.id}`}
                  onClick={() => void act(
                    `dismiss-${row.id}`, `admin/referrals/${row.id}/review`,
                    { decision: 'dismissed', reason: reasonById[row.id] ?? '' },
                    tt('admin.referrals.signal-closed-after-human-review'),
                  )}
                >{tt('admin.referrals.close-signal')}</button>
                {row.status === 'earned' && (
                  <button
                    className="btn" disabled={busy === `reverse-${row.id}`}
                    onClick={() => void act(
                      `reverse-${row.id}`, `admin/referrals/${row.id}/reverse`,
                      { reason: reasonById[row.id] ?? '' },
                      tt('admin.referrals.entitlement-reversed-with-reversing-entries-not-deletion'),
                    )}
                  >{tt('admin.referrals.reverse-entitlement')}</button>
                )}
              </div>
            )}
          </article>
        ))}
      </section>

      <section className="panel">
        <h2>{tt('admin.referrals.referrals-audit')}</h2>
        {audit.length === 0 && <p className="seller">{tt('admin.referrals.no-audit-entries-yet')}</p>}
        {audit.map((a) => (
          <div className="spread" key={a.id}>
            <span dir="ltr">{a.action}</span>
            <span>{a.actorRole ?? tt('admin.referrals.system')} · {dateTime(a.at)}{a.reason ? ` · ${a.reason}` : ''}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
