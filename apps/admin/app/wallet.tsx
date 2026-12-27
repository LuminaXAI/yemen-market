'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  WALLET_ENTRY_LABEL, WALLET_TOPUP_LABEL, apiErrorMessage,
  buildWalletRulesBody, dateTime, hasPerm, loyaltyScopeLabel,
  walletFormFromRules, yer,
  type WalletAccountRow, type WalletEntryRow, type WalletReport,
  type WalletRulesForm, type WalletRulesView, type WalletTopupRow,
} from '@/lib/logic';

/**
 * الدفعة 46 للإدارة: محفظة عميل نقدية داخلية معطّلة افتراضياً
 * بنطاق تجريبي موسوم — قواعد وحدود معلنة، تقرير مفصول
 * تجريبي/حقيقي، اعتماد/رفض شحن بإيصال خاص ومراجعة بشرية،
 * قيود وحسابات وتصدير وتدقيق. صلاحية مالية فقط، والتفعيل
 * الحقيقي للمالك وحده بتأكيد صريح وسبب — الفرض خادمي دائماً.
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

export default function AdminWallet({
  say, permissions, isOwner,
}: {
  say: (t: string, e?: boolean) => void;
  permissions?: string[];
  isOwner: boolean;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const canWrite = hasPerm(permissions, 'wallet:write');
  const [rules, setRules] = useState<WalletRulesView | null>(null);
  const [form, setForm] = useState<WalletRulesForm | null>(null);
  const [report, setReport] = useState<WalletReport | null>(null);
  const [accounts, setAccounts] = useState<WalletAccountRow[]>([]);
  const [entries, setEntries] = useState<WalletEntryRow[]>([]);
  const [topups, setTopups] = useState<WalletTopupRow[]>([]);
  const [topupStatus, setTopupStatus] = useState('all');
  const [scope, setScope] = useState<'all' | 'demo' | 'real'>('all');
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [audit, setAudit] = useState<{
    id: string; action: string; actorRole: string | null;
    reason: string | null; at: string;
  }[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [r, rep, acc, ent, top, aud] = await Promise.all([
        api<{ data: WalletRulesView }>('admin/wallet/rules'),
        api<{ data: WalletReport }>('admin/wallet/report?scope=all'),
        api<{ data: WalletAccountRow[] }>('admin/wallet/accounts?pageSize=50'),
        api<{ data: WalletEntryRow[] }>(
          `admin/wallet/entries?scope=${scope}&pageSize=50`),
        api<{ data: WalletTopupRow[] }>(
          `admin/wallet/topups?scope=${scope}&status=${topupStatus}&pageSize=50`),
        api<{ data: typeof audit }>('admin/wallet/audit?pageSize=30')
          .catch(() => ({ data: [] as typeof audit })),
      ]);
      setRules(r.data);
      setForm(walletFormFromRules(r.data));
      setReport(rep.data);
      setAccounts(acc.data);
      setEntries(ent.data);
      setTopups(top.data);
      setAudit(aud.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.wallet.could-not-load-the-wallet-section'));
    }
  }, [scope, topupStatus]);

  useEffect(() => { void load(); }, [load]);

  const set = <K extends keyof WalletRulesForm>(
    key: K, value: WalletRulesForm[K],
  ) => setForm((f) => (f ? { ...f, [key]: value } : f));

  async function saveRules() {
    if (!rules || !form) return;
    const body = buildWalletRulesBody(form, rules.version);
    if ('error' in body) { say(String(body.error), true); return; }
    setBusy('rules');
    try {
      const r = await api<{ data: WalletRulesView }>('admin/wallet/rules', {
        method: 'PATCH', body: JSON.stringify(body),
      });
      setRules(r.data);
      setForm(walletFormFromRules(r.data));
      say(r.data.isEnabled && r.data.scope === 'real'
        ? tt('admin.wallet.real-wallet-enabled-by-the-owner-s-explicit')
        : tt('admin.wallet.wallet-rules-saved-with-a-documented-reason'));
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.wallet.could-not-save-the-rules'), true);
    } finally {
      setBusy('');
    }
  }

  async function topupAction(
    topup: WalletTopupRow,
    action: 'start-review' | 'approve' | 'reject',
  ) {
    setBusy(`${action}-${topup.id}`);
    try {
      const body = action === 'reject'
        ? { reason: (rejectReasons[topup.id] ?? '').trim() }
        : {};
      if (action === 'reject' && (body.reason?.length ?? 0) < 3) {
        say(tt('admin.wallet.a-documented-rejection-reason-is-required'), true);
        return;
      }
      await api(`admin/wallet/topups/${topup.id}/${action}`, {
        method: 'POST',
        headers: {
          'idempotency-key': `admin-wallet-${action}-${topup.id}-${Date.now()}`,
        },
        body: JSON.stringify(body),
      });
      say(action === 'approve'
        ? tt('admin.wallet.top-up-approved-and-added-to-the-customer')
        : action === 'reject'
          ? tt('admin.wallet.top-up-rejected-with-a-documented-reason-the')
          : tt('admin.wallet.top-up-request-review-started'));
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.wallet.could-not-complete-the-action'), true);
    } finally {
      setBusy('');
    }
  }

  async function expireDue() {
    setBusy('expire');
    try {
      const r = await api<{ data: { expired: number } }>(
        'admin/wallet/topups/expire-due',
        { method: 'POST', body: JSON.stringify({}) },
      );
      say(tt('admin.wallet.expired-top-up-requests-without-approval', { v0: String(r.data.expired) }));
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.wallet.could-not-expire-due-requests'), true);
    } finally {
      setBusy('');
    }
  }

  if (error && !rules) {
    return (
      <div className="panel">
        <p role="alert">⚠️ {error}</p>
        <button className="btn small" onClick={() => void load()}>{tt('admin.wallet.retry')}</button>
      </div>
    );
  }
  if (!rules || !form) {
    return <div className="loading" role="status" aria-busy="true">{tt('admin.wallet.loading-cash-wallet')}</div>;
  }

  const scopeCard = (label: string, data: WalletReport['demo']) => (
    <div className="panel">
      <h3>{label}</h3>
      <ul>
        <li>{tt('admin.wallet.customers-with-entries')}{data.customers} {tt('admin.wallet.entries')}{data.entries}</li>
        <li>{tt('admin.wallet.available')}{yer(data.availableYer)} {tt('admin.wallet.held')}{yer(data.heldYer)} {tt('admin.wallet.total-liability')}{yer(data.totalYer)}</li>
        <li>{tt('admin.wallet.approved-top-ups')}{yer(data.creditedYer)} {tt('admin.wallet.captured-at-delivery')}{yer(data.capturedYer)} {tt('admin.wallet.returned-by-refund')}{yer(data.refundedToWalletYer)}</li>
        <li>{tt('admin.wallet.approved-top-up-requests')}{yer(data.topupsApprovedYer)}</li>
        <li>
          {tt('admin.wallet.reconciliation-liability-matches-the-ledger')}{data.reconciliation.liabilityMatchesLedger ? '✓' : '✗'}
          {' · '}{tt('admin.wallet.approved-top-ups-match-credit-entries')}{data.reconciliation.approvedTopupsMatchCredits ? '✓' : '✗'}
          {' · '}{tt('admin.wallet.no-negative-balance')}{data.reconciliation.noNegativeAvailableOrHeld ? '✓' : '✗'}
        </li>
      </ul>
    </div>
  );

  return (
    <div>
      <div className="panel">
        <h3>{tt('admin.wallet.internal-customer-cash-wallet')}</h3>
        <p role="status">{rules.isDemo || !rules.isEnabled ? '⚠️ ' : ''}{dataText(rules.disclaimerAr, rules.disclaimerEn)}</p>
        <p>{dataText(rules.defaultsNoteAr, rules.defaultsNoteEn)}</p>
        <p>
          {tt('admin.wallet.status')}{rules.isEnabled ? tt('admin.wallet.enabled') : tt('admin.wallet.disabled')} {tt('admin.wallet.scope')}{' '}
          {loyaltyScopeLabel(rules.isDemo)} {tt('admin.wallet.version')}{rules.version}
        </p>
        <p>
          {tt('admin.wallet.no-cash-withdrawal-and-no-transfer-between-customers')}</p>
        {canWrite ? (
          <div>
            <label className="field">
              <input
                type="checkbox" checked={form.isEnabled}
                onChange={(e) => set('isEnabled', e.target.checked)}
              />{' '}
              {tt('admin.wallet.enable-wallet')}</label>
            <label className="field">
              {tt('admin.wallet.scope-2')}<select
                value={form.scope}
                onChange={(e) => set('scope', e.target.value as 'demo' | 'real')}
              >
                <option value="demo">{tt('admin.wallet.labelled-demo')}</option>
                <option value="real">{tt('admin.wallet.real-owner-decision')}</option>
              </select>
            </label>
            {([
              ['minTopupYer', tt('admin.wallet.minimum-top-up-yer')],
              ['maxTopupYer', tt('admin.wallet.maximum-top-up-yer')],
              ['maxBalanceYer', tt('admin.wallet.balance-limit-yer')],
              ['maxSpendPerOrderYer', tt('admin.wallet.spending-limit-per-order-yer')],
              ['topupDeadlineHours', tt('admin.wallet.top-up-request-deadline-hours')],
            ] as [keyof WalletRulesForm, string][]).map(([key, label]) => (
              <label className="field" key={key}>
                {label}
                <input
                  inputMode="numeric" dir="ltr" value={String(form[key])}
                  onChange={(e) => set(key, e.target.value.replace(/[^0-9]/g, '') as never)}
                />
              </label>
            ))}
            {form.isEnabled && form.scope === 'real' && (
              <label className="field">
                <input
                  type="checkbox" checked={form.confirmRealActivation}
                  disabled={!isOwner}
                  onChange={(e) => set('confirmRealActivation', e.target.checked)}
                />{' '}
                {tt('admin.wallet.explicit-confirmation-to-enable-real-money-in-the')}</label>
            )}
            <label className="field">
              {tt('admin.wallet.documented-reason')}<input
                value={form.reason}
                onChange={(e) => set('reason', e.target.value)}
                placeholder={tt('admin.wallet.wallet-rules-change-reason')}
              />
            </label>
            <button
              className="btn small" disabled={busy === 'rules'}
              onClick={() => void saveRules()}
            >
              {tt('admin.wallet.save-rules')}</button>
          </div>
        ) : (
          <p>{tt('admin.wallet.your-permission-is-read-only-in-the-wallet')}</p>
        )}
      </div>

      {report && (
        <>
          {scopeCard(tt('admin.wallet.labelled-demo-report'), report.demo)}
          {scopeCard(tt('admin.wallet.real-report'), report.real)}
          <p>{dataText(report.noteAr, report.noteEn)}</p>
        </>
      )}

      <div className="panel">
        <h3>{tt('admin.wallet.top-up-requests-approval')}</h3>
        <label className="field">
          {tt('admin.wallet.scope-2')}<select
            value={scope}
            onChange={(e) => setScope(e.target.value as 'all' | 'demo' | 'real')}
          >
            <option value="all">{tt('admin.wallet.all')}</option>
            <option value="demo">{tt('admin.wallet.labelled-demo')}</option>
            <option value="real">{tt('admin.wallet.real')}</option>
          </select>
        </label>
        <label className="field">
          {tt('admin.wallet.status-2')}<select value={topupStatus} onChange={(e) => setTopupStatus(e.target.value)}>
            <option value="all">{tt('admin.wallet.all')}</option>
            {Object.entries(WALLET_TOPUP_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        {canWrite && (
          <button
            className="btn ghost small" disabled={busy === 'expire'}
            onClick={() => void expireDue()}
          >
            {tt('admin.wallet.expire-due-top-up-requests')}</button>
        )}
        {topups.length === 0 ? (
          <p>{tt('admin.wallet.no-top-up-requests-in-this-filter')}</p>
        ) : (
          <ul>
            {topups.map((topup) => (
              <li key={topup.id} style={{ marginBottom: 16 }}>
                <b>{yer(topup.amountYer)}</b> · {dataText(topup.statusLabelAr, topup.statusLabelEn) || WALLET_TOPUP_LABEL[topup.status]}
                {' · '}{loyaltyScopeLabel(topup.isDemo)}
                {topup.customerName ? ` · ${topup.customerName}` : ''}
                {topup.customerPhoneMasked ? ` · ${topup.customerPhoneMasked}` : ''}
                {' · '}{dateTime(topup.createdAt)}
                <br />
                {tt('admin.wallet.declared')}{topup.declaredAmountYer === null ? '—' : yer(topup.declaredAmountYer)}
                {topup.amountMatches === false && (
                  <span className="stock-low"> {tt('admin.wallet.does-not-match-the-due-amount-so-it')}</span>
                )}
                {topup.senderName ? tt('admin.wallet.sender', { v0: String(topup.senderName) }) : ''}
                {topup.transferReference ? tt('admin.wallet.reference', { v0: String(topup.transferReference) }) : ''}
                {' · '}{tt('admin.wallet.account')}{dataText(topup.instructions.providerNameAr, topup.instructions.providerNameEn)} {topup.instructions.accountNumberDisplay}
                {dataText(topup.instructions.warningAr, topup.instructions.warningEn) && <> · ⚠️ {dataText(topup.instructions.warningAr, topup.instructions.warningEn)}</>}
                {topup.receipts.filter((r) => r.url).map((receipt) => (
                  <span key={receipt.id}>
                    {' · '}
                    <a href={`/api${receipt.url}`} target="_blank" rel="noreferrer">
                      {tt('admin.wallet.receipt')}{receipt.attemptNumber} ({receipt.status})
                    </a>
                  </span>
                ))}
                {topup.rejectionReason && <><br />{tt('admin.wallet.rejection-reason')}{topup.rejectionReason}</>}
                {canWrite && topup.status === 'RECEIPT_SUBMITTED' && (
                  <div className="row">
                    <button
                      className="btn small"
                      disabled={busy === `start-review-${topup.id}`}
                      onClick={() => void topupAction(topup, 'start-review')}
                    >
                      {tt('admin.wallet.start-review')}</button>
                  </div>
                )}
                {canWrite && topup.status === 'UNDER_REVIEW' && (
                  <div className="row">
                    <button
                      className="btn small"
                      disabled={busy === `approve-${topup.id}`}
                      onClick={() => void topupAction(topup, 'approve')}
                    >
                      {tt('admin.wallet.approve-top-up-with-matching-amount')}</button>
                    <input
                      aria-label={tt('admin.wallet.rejection-reason-2')} placeholder={tt('admin.wallet.documented-rejection-reason')}
                      value={rejectReasons[topup.id] ?? ''}
                      onChange={(e) => setRejectReasons((prev) => ({
                        ...prev, [topup.id]: e.target.value,
                      }))}
                    />
                    <button
                      className="btn ghost small"
                      disabled={busy === `reject-${topup.id}`}
                      onClick={() => void topupAction(topup, 'reject')}
                    >
                      {tt('admin.wallet.reject-with-reason')}</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel">
        <h3>{tt('admin.wallet.customer-accounts-masked-phones')}</h3>
        {accounts.length === 0 ? <p>{tt('admin.wallet.no-wallet-accounts-with-entries-yet')}</p> : (
          <ul>
            {accounts.map((account) => (
              <li key={account.customerId}>
                {account.customerName ?? account.customerId}
                {account.customerPhoneMasked ? ` · ${account.customerPhoneMasked}` : ''}
                {' · '}{tt('admin.wallet.demo-available')}{yer(account.demo.availableYer)} {tt('admin.wallet.held-2')}{yer(account.demo.heldYer)}
                {' · '}{tt('admin.wallet.real-available')}{yer(account.real.availableYer)} {tt('admin.wallet.held-2')}{yer(account.real.heldYer)}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel">
        <h3>{tt('admin.wallet.wallet-ledger-entries')}</h3>
        {canWrite && (
          <p className="row">
            <a className="btn ghost small" href={`/api/admin/wallet/export?format=csv&scope=${scope}`}>
              {tt('admin.wallet.safe-csv-export')}</a>
            <a className="btn ghost small" href={`/api/admin/wallet/export?format=json&scope=${scope}`}>
              {tt('admin.wallet.export-json')}</a>
          </p>
        )}
        {entries.length === 0 ? <p>{tt('admin.wallet.no-entries-yet-in-this-scope')}</p> : (
          <ul>
            {entries.map((entry) => (
              <li key={entry.id}>
                <b>{entry.amountYer > 0 ? '+' : ''}{yer(entry.amountYer)}</b>{' '}
                {dataText(entry.entryTypeLabelAr, entry.entryTypeLabelEn) || WALLET_ENTRY_LABEL[entry.entryType] || entry.entryType}
                {' · '}{loyaltyScopeLabel(entry.isDemo)}
                {entry.orderNumber ? tt('admin.wallet.order', { v0: String(entry.orderNumber) }) : ''}
                {entry.reason ? ` · ${entry.reason}` : ''}
                {' · '}{dateTime(entry.createdAt)}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel">
        <h3>{tt('admin.wallet.wallet-audit')}</h3>
        {audit.length === 0 ? <p>{tt('admin.wallet.no-audit-events-yet')}</p> : (
          <ul>
            {audit.map((row) => (
              <li key={row.id}>
                {row.action} · {row.actorRole ?? '—'}
                {row.reason ? ` · ${row.reason}` : ''}
                {' · '}{dateTime(row.at)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
