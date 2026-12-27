'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildLoyaltyRulesBody, dateTime, hasPerm,
  loyaltyFormFromRules, loyaltyScopeLabel, yer,
  type LoyaltyAccountRow, type LoyaltyEntryRow, type LoyaltyReport,
  type LoyaltyRulesForm, type LoyaltyRulesView,
} from '@/lib/logic';

/**
 * الدفعة 39 للإدارة: قواعد ولاء ونقاط وتقارير مفصولة تجريبي/حقيقي
 * وحسابات وتعديل بسبب ومفتاح عدم تكرار وفحص انتهاء وتدقيق، عبر
 * BFF بكوكيز httpOnly. القواعد معطّلة/تجريبية افتراضياً، والتفعيل
 * الحقيقي للمالك وحده بتأكيد صريح وسبب موثق — الفرض خادمي دائماً
 * والواجهة تخفي فقط بحسب الصلاحيات الفرعية.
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

export default function AdminLoyalty({
  say, permissions, isOwner,
}: {
  say: (t: string, e?: boolean) => void;
  permissions?: string[];
  isOwner: boolean;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const canWrite = hasPerm(permissions, 'loyalty:write');
  const canAdjust = hasPerm(permissions, 'loyalty:adjust');
  const [rules, setRules] = useState<LoyaltyRulesView | null>(null);
  const [form, setForm] = useState<LoyaltyRulesForm | null>(null);
  const [report, setReport] = useState<LoyaltyReport | null>(null);
  const [accounts, setAccounts] = useState<LoyaltyAccountRow[]>([]);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [entries, setEntries] = useState<LoyaltyEntryRow[]>([]);
  const [audit, setAudit] = useState<{
    id: string; action: string; actorRole: string | null;
    reason: string | null; at: string;
  }[]>([]);
  const [adjustPoints, setAdjustPoints] = useState('');
  const [adjustScope, setAdjustScope] = useState<'demo' | 'real'>('demo');
  const [adjustReason, setAdjustReason] = useState('');
  const [expireScope, setExpireScope] = useState<'all' | 'demo' | 'real'>('demo');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [r, rep, acc, aud] = await Promise.all([
        api<{ data: LoyaltyRulesView }>('admin/loyalty/rules'),
        api<{ data: LoyaltyReport }>('admin/loyalty/report?scope=all'),
        api<{ data: LoyaltyAccountRow[] }>(
          `admin/loyalty/accounts?pageSize=50${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`,
        ),
        api<{ data: typeof audit }>('admin/loyalty/audit?pageSize=30')
          .catch(() => ({ data: [] as typeof audit })),
      ]);
      setRules(r.data);
      setForm(loyaltyFormFromRules(r.data));
      setReport(rep.data);
      setAccounts(acc.data);
      setAudit(aud.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.loyalty.could-not-load-the-loyalty-section'));
    }
  }, [search]);

  useEffect(() => { void load(); }, [load]);

  const set = <K extends keyof LoyaltyRulesForm>(
    key: K, value: LoyaltyRulesForm[K],
  ) => setForm((f) => (f ? { ...f, [key]: value } : f));

  async function saveRules() {
    if (!form || !rules) return;
    if (form.isEnabled && form.scope === 'real') {
      if (!isOwner) {
        say(tt('admin.loyalty.real-activation-is-owner-only-with-a-documented'), true);
        return;
      }
      if (!form.confirmRealActivation) {
        say(tt('admin.loyalty.tick-the-real-activation-confirmation-box-first'), true);
        return;
      }
      if (!window.confirm(
        tt('admin.loyalty.warning-activating-real-points-is-a-documented-financial'),
      )) return;
    }
    setBusy('rules');
    try {
      const r = await api<{ data: LoyaltyRulesView }>('admin/loyalty/rules', {
        method: 'PATCH',
        body: JSON.stringify(buildLoyaltyRulesBody(form, rules.version)),
      });
      setRules(r.data);
      setForm(loyaltyFormFromRules(r.data));
      say(r.data.isEnabled
        ? tt('admin.loyalty.rules-saved-program-enabled-in-scope', { v0: String(loyaltyScopeLabel(r.data.isDemo)) })
        : tt('admin.loyalty.rules-saved-program-disabled-no-earning-or-redemption'));
      void load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.loyalty.could-not-save-the-rules'), true);
    } finally {
      setBusy('');
    }
  }

  async function openAccount(customerId: string) {
    setSelected(customerId);
    try {
      const r = await api<{ data: { entries: LoyaltyEntryRow[] } }>(
        `admin/loyalty/accounts/${encodeURIComponent(customerId)}?pageSize=50`,
      );
      setEntries(r.data.entries);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.loyalty.could-not-load-account-movements'), true);
    }
  }

  async function submitAdjust() {
    if (!selected) return;
    const points = Number(adjustPoints);
    if (!Number.isInteger(points) || points === 0) {
      say(tt('admin.loyalty.enter-a-non-zero-whole-number-of-points'), true);
      return;
    }
    if (adjustReason.trim().length < 3) {
      say(tt('admin.loyalty.a-documented-reason-is-required-to-adjust-points'), true);
      return;
    }
    if (adjustScope === 'real' && !window.confirm(
      tt('admin.loyalty.adjusting-real-points-is-owner-only-with-a'),
    )) return;
    setBusy('adjust');
    try {
      const r = await api<{ data: { created: boolean; balanceDemoPoints: number; balanceRealPoints: number } }>(
        `admin/loyalty/accounts/${encodeURIComponent(selected)}/adjust`,
        {
          method: 'POST',
          body: JSON.stringify({
            points,
            scope: adjustScope,
            reason: adjustReason.trim(),
            idempotencyKey: `admin-loyalty-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`,
          }),
        },
      );
      say(tt('admin.loyalty.points-adjusted-demo-real', { v0: String(r.data.balanceDemoPoints), v1: String(r.data.balanceRealPoints) }));
      setAdjustPoints('');
      setAdjustReason('');
      void load();
      void openAccount(selected);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.loyalty.could-not-adjust-points'), true);
    } finally {
      setBusy('');
    }
  }

  async function expireDue() {
    setBusy('expire');
    try {
      const r = await api<{ data: { expiredLots: number; expiredPoints: number } }>(
        'admin/loyalty/expire-due',
        {
          method: 'POST',
          body: JSON.stringify({
            scope: expireScope,
            reason: 'فحص انتهاء نقاط بطلب مشرف من اللوحة',
          }),
        },
      );
      say(tt('admin.loyalty.expiry-check-batches-and-expired-points', { v0: String(r.data.expiredLots), v1: String(r.data.expiredPoints) }));
      void load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.loyalty.could-not-check-expiry'), true);
    } finally {
      setBusy('');
    }
  }

  if (error && !rules) {
    return (
      <div className="panel" role="alert">
        <p>⚠️ {error}</p>
        <button className="btn" onClick={() => void load()}>{tt('admin.loyalty.retry')}</button>
      </div>
    );
  }
  if (!rules || !form) {
    return (
      <div className="panel" role="status" aria-live="polite" aria-busy="true">
        {tt('admin.loyalty.loading-loyalty-points')}</div>
    );
  }

  const numField = (
    label: string, key: keyof LoyaltyRulesForm,
  ) => (
    <label className="field">
      {label}
      <input
        inputMode="numeric" dir="ltr" disabled={!canWrite}
        value={String(form[key])}
        onChange={(e) => set(key, e.target.value.replace(/[^0-9]/g, '') as never)}
      />
    </label>
  );

  return (
    <>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.loyalty.loyalty-points-rules')}</h3>
          <span className="muted small">
            {rules.isEnabled ? tt('admin.loyalty.enabled') : tt('admin.loyalty.disabled')} · {loyaltyScopeLabel(rules.isDemo)}
          </span>
        </div>
        <p className="tag warn" role="status">
          {rules.isDemo || !rules.isEnabled ? '⚠️ ' : ''}{dataText(rules.disclaimerAr, rules.disclaimerEn)}
        </p>
        <p className="muted small">{dataText(rules.roundingAr, rules.roundingEn)}</p>
        {!canWrite && (
          <p className="muted small">
            {tt('admin.loyalty.your-permission-is-read-only-in-loyalty-loyalty')}</p>
        )}
        <div className="grid" style={{ gap: 12 }}>
          <label className="field">
            <span className="row">
              <input
                type="checkbox" disabled={!canWrite} checked={form.isEnabled}
                onChange={(e) => set('isEnabled', e.target.checked)}
              />
              {tt('admin.loyalty.enable-program')}</span>
          </label>
          <label className="field">
            {tt('admin.loyalty.scope')}<select
              disabled={!canWrite} value={form.scope}
              onChange={(e) => set('scope', e.target.value)}
            >
              <option value="demo">{tt('admin.loyalty.labelled-demo-demo-accounts-only')}</option>
              <option value="real">{tt('admin.loyalty.real-non-demo-accounts-only')}</option>
            </select>
          </label>
          {numField(tt('admin.loyalty.earning-one-point-per-amount-yer'), 'earnPerYer')}
          {numField(tt('admin.loyalty.point-value-on-redemption-yer'), 'redeemYerPerPoint')}
          {numField(tt('admin.loyalty.minimum-redemption-points'), 'minRedeemPoints')}
          {numField(tt('admin.loyalty.redemption-step-multiples'), 'redeemStepPoints')}
          {numField(tt('admin.loyalty.redemption-cap-from-items-after-coupon'), 'maxRedeemPercent')}
          {numField(tt('admin.loyalty.earning-cap-per-order-points'), 'maxEarnPointsPerOrder')}
          {numField(tt('admin.loyalty.expiry-days'), 'expiryDays')}
          <label className="field">
            <span className="row">
              <input
                type="checkbox" disabled={!canWrite} checked={form.earnOnCod}
                onChange={(e) => set('earnOnCod', e.target.checked)}
              />
              {tt('admin.loyalty.earn-from-cash-on-delivery-proportionally-to-actually')}</span>
          </label>
          <label className="field">
            <span className="row">
              <input
                type="checkbox" disabled={!canWrite}
                checked={form.earnOnManualTransfer}
                onChange={(e) => set('earnOnManualTransfer', e.target.checked)}
              />
              {tt('admin.loyalty.earn-from-manual-transfer-after-admin-approves-the')}</span>
          </label>
          {form.isEnabled && form.scope === 'real' && (
            <label className="field">
              <span className="row">
                <input
                  type="checkbox" disabled={!canWrite || !isOwner}
                  checked={form.confirmRealActivation}
                  onChange={(e) => set('confirmRealActivation', e.target.checked)}
                />
                <b>
                  {tt('admin.loyalty.i-confirm-activating-real-points-by-a-documented')}</b>
              </span>
              {!isOwner && (
                <span className="muted small">
                  {tt('admin.loyalty.real-activation-is-owner-only-your-permission-is')}</span>
              )}
            </label>
          )}
          <label className="field">
            {tt('admin.loyalty.change-reason-required-and-audited')}<input
              disabled={!canWrite} value={form.reason}
              onChange={(e) => set('reason', e.target.value)}
              placeholder={tt('admin.loyalty.example-labelled-demo-activation-for-testing')}
            />
          </label>
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button
            className="btn gold" disabled={!canWrite || busy === 'rules' || form.reason.trim().length < 3}
            onClick={() => void saveRules()}
          >
            {busy === 'rules' ? tt('admin.loyalty.saving') : tt('admin.loyalty.save-rules-with-a-documented-reason')}
          </button>
          <button className="btn ghost" onClick={() => void load()}>{tt('admin.loyalty.refresh')}</button>
        </div>
        {rules.updatedReason && (
          <p className="muted small">
            {tt('admin.loyalty.last-change')}{rules.updatedReason} · {dateTime(rules.updatedAt)} {tt('admin.loyalty.version')}{rules.version}
          </p>
        )}
      </div>

      {report && (
        <div className="panel">
          <div className="panelHead"><h3>{tt('admin.loyalty.points-report-demo-real-separate')}</h3></div>
          <div>
            <div className="row" style={{justifyContent:"space-between"}}><span>{tt('admin.loyalty.outstanding-labelled-demo-points')}</span><b>{report.outstandingDemoPoints}</b></div>
            <div className="row" style={{justifyContent:"space-between"}}><span>{tt('admin.loyalty.outstanding-real-points')}</span><b>{report.outstandingRealPoints}</b></div>
            <div className="row" style={{justifyContent:"space-between"}}><span>{tt('admin.loyalty.expiring-within-30-days')}</span><b>{report.expiringWithin30Days.points} {tt('admin.loyalty.points-in')}{report.expiringWithin30Days.lots} {tt('admin.loyalty.batches')}</b></div>
            <div className="row" style={{justifyContent:"space-between"}}><span>{tt('admin.loyalty.points-discount-cost-on-the-platform-financial-ledger')}</span><b>{yer(report.platformLoyaltyDiscountCostYer)}</b></div>
            <div className="row" style={{justifyContent:"space-between"}}><span>{tt('admin.loyalty.orders-with-redemption')}</span><b>{report.ordersWithRedemption} · {report.pointsRedeemedOnOrders} {tt('admin.loyalty.points-discount')}{yer(report.loyaltyDiscountOnOrdersYer)}</b></div>
          </div>
          <p className="muted small">{dataText(report.noteAr, report.noteEn)}</p>
          {report.byType.length === 0 ? (
            <p className="muted">{tt('admin.loyalty.no-point-movements-yet')}</p>
          ) : (
            <ul>
              {report.byType.map((row) => (
                <li key={`${row.scope}-${row.entryType}`}>
                  {loyaltyScopeLabel(row.isDemo)} · {row.entryType}: {row.entries} {tt('admin.loyalty.movements')}{row.points} {tt('admin.loyalty.points')}{row.discountYer ? tt('admin.loyalty.discount', { v0: String(yer(row.discountYer)) }) : ''}
                </li>
              ))}
            </ul>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <label className="field">
              {tt('admin.loyalty.expiry-check-scope')}<select
                value={expireScope} disabled={!canWrite}
                onChange={(e) => setExpireScope(e.target.value as 'all' | 'demo' | 'real')}
              >
                <option value="demo">{tt('admin.loyalty.labelled-demo')}</option>
                <option value="real">{tt('admin.loyalty.real')}</option>
                <option value="all">{tt('admin.loyalty.all')}</option>
              </select>
            </label>
            <button
              className="btn ghost" disabled={!canWrite || busy === 'expire'}
              onClick={() => void expireDue()}
            >
              {busy === 'expire' ? tt('admin.loyalty.checking') : tt('admin.loyalty.check-points-expiry-now-by-supervisor-request')}
            </button>
          </div>
          <p className="muted small">
            {tt('admin.loyalty.the-points-expiry-scheduling-job-is-disabled-by')}</p>
        </div>
      )}

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.loyalty.customer-accounts-balances')}</h3></div>
        <span className="row">
          <input
            placeholder={tt('admin.loyalty.search-by-name-phone-or-id')} value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className="btn ghost small" onClick={() => void load()}>{tt('admin.loyalty.search')}</button>
        </span>
        {accounts.length === 0 ? (
          <p className="muted">{tt('admin.loyalty.no-matching-customer-accounts')}</p>
        ) : (
          <ul>
            {accounts.map((account) => (
              <li key={account.customerId}>
                <button
                  className="btn ghost small"
                  onClick={() => void openAccount(account.customerId)}
                >
                  {account.nameAr || tt('admin.loyalty.customer')} · <span dir="ltr">{account.phoneMasked}</span>
                  {account.isDemo ? tt('admin.loyalty.demo') : ''}
                </button>{' '}
                {tt('admin.loyalty.demo-2')}{account.balanceDemoPoints} {tt('admin.loyalty.real-2')}{account.balanceRealPoints}
                {' · '}{account.entries} {tt('admin.loyalty.movement')}{account.lastEntryAt ? tt('admin.loyalty.last-movement', { v0: String(dateTime(account.lastEntryAt)) }) : ''}
              </li>
            ))}
          </ul>
        )}
        {selected && (
          <>
            <h4>{tt('admin.loyalty.selected-account-movements')}</h4>
            {entries.length === 0 ? (
              <p className="muted">{tt('admin.loyalty.no-point-movements-for-this-account-yet')}</p>
            ) : (
              <ul>
                {entries.map((entry) => (
                  <li key={entry.id}>
                    <b>{entry.points > 0 ? '+' : ''}{entry.points}</b>{' '}
                    {dataText(entry.labelAr, entry.labelEn)} · {loyaltyScopeLabel(entry.isDemo)}
                    {entry.orderNumber ? tt('admin.loyalty.order', { v0: String(entry.orderNumber) }) : ''}
                    {entry.discountYer ? tt('admin.loyalty.discount', { v0: String(yer(entry.discountYer)) }) : ''}
                    {entry.reason ? ` · ${entry.reason}` : ''}
                    {' · '}{dateTime(entry.createdAt)}
                  </li>
                ))}
              </ul>
            )}
            {canAdjust ? (
              <div className="grid" style={{ gap: 12, marginTop: 14 }}>
                <h4>{tt('admin.loyalty.adjust-points-with-a-documented-reason-and-idempotency')}</h4>
                <label className="field">
                  {tt('admin.loyalty.points-positive-to-add-negative-to-deduct')}<input
                    inputMode="numeric" dir="ltr" value={adjustPoints}
                    onChange={(e) => setAdjustPoints(e.target.value.replace(/[^0-9-]/g, ''))}
                    placeholder={tt('admin.loyalty.500-or-100')}
                  />
                </label>
                <label className="field">
                  {tt('admin.loyalty.scope')}<select
                    value={adjustScope}
                    onChange={(e) => setAdjustScope(e.target.value as 'demo' | 'real')}
                  >
                    <option value="demo">{tt('admin.loyalty.labelled-demo-demo-account-only')}</option>
                    <option value="real">{tt('admin.loyalty.real-owner-only-and-real-scope-enabled')}</option>
                  </select>
                </label>
                <label className="field">
                  {tt('admin.loyalty.change-reason-required-and-audited')}<input
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                    placeholder={tt('admin.loyalty.example-documented-compensation-for-a-cancelled-order')}
                  />
                </label>
                <button
                  className="btn gold" disabled={busy === 'adjust'}
                  onClick={() => void submitAdjust()}
                >
                  {busy === 'adjust' ? tt('admin.loyalty.adjusting') : tt('admin.loyalty.execute-adjustment')}
                </button>
              </div>
            ) : (
              <p className="muted small">
                {tt('admin.loyalty.adjusting-points-requires-loyalty-adjust-permission-finance-and')}</p>
            )}
          </>
        )}
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.loyalty.loyalty-audit')}</h3></div>
        {audit.length === 0 ? (
          <p className="muted">{tt('admin.loyalty.no-loyalty-audit-records-yet')}</p>
        ) : (
          <ul>
            {audit.map((row) => (
              <li key={row.id}>
                {row.action} · {row.actorRole ?? tt('admin.loyalty.system')}
                {row.reason ? ` · ${row.reason}` : ''} · {dateTime(row.at)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
