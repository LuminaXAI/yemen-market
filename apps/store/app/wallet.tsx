'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  WALLET_ENTRY_LABEL, WALLET_TOPUP_LABEL, apiErrorMessage, dateTime,
  loyaltyScopeLabel, validateReceiptFile, yer,
  type WalletEntry, type WalletTopup, type WalletView,
} from '@/lib/logic';

/**
 * الدفعة 46: محفظة عميل نقدية داخلية — معطّلة افتراضياً بنطاق
 * تجريبي موسوم، رصيد مفصول تجريبي/حقيقي من دفتر إلحاقي، شحن
 * بتحويل يدوي وإيصال خاص واعتماد إدارة بشري. لا سحب نقدي ولا
 * تحويل بين عملاء، ولا مال حقيقي دون قرار شهاب وحساباته.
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

export default function WalletViewComponent({ goCart }: { goCart: () => void }) {
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [entries, setEntries] = useState<WalletEntry[]>([]);
  const [scope, setScope] = useState<'all' | 'demo' | 'real'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState('');
  const [pendingTopup, setPendingTopup] = useState<WalletTopup | null>(null);
  const [declared, setDeclared] = useState('');
  const [senderName, setSenderName] = useState('');
  const [reference, setReference] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [w, e] = await Promise.all([
        api<{ data: WalletView }>('customer/wallet'),
        api<{ data: WalletEntry[] }>(
          `customer/wallet/entries?scope=${scope}&pageSize=50`,
        ),
      ]);
      setWallet(w.data);
      setEntries(e.data);
      setAccountId((prev) => prev || w.data.transferAccounts[0]?.id || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : tt('store.wallet.could-not-load-your-wallet'));
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => { void load(); }, [load]);

  async function createTopup() {
    const amountYer = Number(amount);
    if (!Number.isInteger(amountYer) || amountYer <= 0) {
      setError(tt('store.wallet.the-top-up-amount-must-be'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await api<{ data: WalletTopup }>('customer/wallet/topups', {
        method: 'POST',
        headers: {
          'idempotency-key': `store-topup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        },
        body: JSON.stringify({
          amountYer,
          ...(accountId ? { transferAccountId: accountId } : {}),
        }),
      });
      setPendingTopup(r.data);
      setDeclared(String(r.data.amountYer));
      setNotice(tt('store.wallet.top-up-request-created-transfer-the'));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tt('store.wallet.could-not-create-the-top-up'));
    } finally {
      setBusy(false);
    }
  }

  async function submitReceipt(topup: WalletTopup) {
    if (!file) { setError(tt('store.app.choose-the-receipt-image-first')); return; }
    const invalid = validateReceiptFile(file);
    if (invalid) { setError(invalid); return; }
    const declaredAmountYer = Number(declared);
    if (!Number.isInteger(declaredAmountYer) || declaredAmountYer <= 0) {
      setError(tt('store.app.the-transferred-amount-must-be-a'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const intent = await api<{ data: { uploadUrl: string } }>(
        `customer/wallet/topups/${topup.id}/receipt/upload-intent`,
        {
          method: 'POST',
          body: JSON.stringify({
            declaredSizeBytes: file.size,
            declaredMimeType: file.type,
            declaredAmountYer,
            ...(senderName.trim() ? { senderName: senderName.trim() } : {}),
            ...(reference.trim() ? { transferReference: reference.trim() } : {}),
          }),
        },
      );
      const r = await fetch(`/api${intent.data.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': file.type },
        body: file,
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b, tt('store.app.could-not-upload-the-receipt')));
      setFile(null);
      setReference('');
      setPendingTopup(null);
      setNotice(tt('store.wallet.your-receipt-was-received-pending-admin'));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : tt('store.app.could-not-upload-the-receipt'));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !wallet) {
    return (
      <div className="state" role="status" aria-live="polite" aria-busy="true">{tt('store.wallet.loading-your-wallet')}{' '}</div>
    );
  }
  if (error && !wallet) {
    return (
      <div className="state" role="alert">
        <p>⚠️ {error}</p>
        <button className="btn" onClick={() => void load()}>{tt('common.retry')}</button>
      </div>
    );
  }
  if (!wallet) return null;
  const rules = wallet.rules;
  const chosenAccount = wallet.transferAccounts.find((a) => a.id === accountId)
    ?? wallet.transferAccounts[0];

  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('store.app.my-cash-wallet')}</h2>
      <div className="coupon-banner" role="status">
        {rules.isDemo || !rules.isEnabled ? '⚠️ ' : ''}{dataText(rules.disclaimerAr, rules.disclaimerEn)}
      </div>
      <div className="totals" aria-live="polite">
        <div className="spread">
          <span>{tt('store.wallet.available-labelled-demo')}</span>
          <b>{yer(wallet.balances.demo.availableYer)}</b>
        </div>
        <div className="spread">
          <span>{tt('store.wallet.demo-held-for-orders')}</span>
          <b>{yer(wallet.balances.demo.heldYer)}</b>
        </div>
        <div className="spread">
          <span>{tt('store.wallet.available-real')}</span>
          <b>{yer(wallet.balances.real.availableYer)}</b>
        </div>
        <div className="spread">
          <span>{tt('store.wallet.real-held-for-orders')}</span>
          <b>{yer(wallet.balances.real.heldYer)}</b>
        </div>
      </div>
      <p className="seller">{dataText(wallet.noteAr, wallet.noteEn)}</p>
      <h3>{tt('store.wallet.declared-wallet-rules')}</h3>
      <ul>
        <li>{tt('store.loyalty.status')}{' '}{rules.isEnabled ? tt('store.wallet.enabled') : tt('store.wallet.disabled')}{' '}{tt('store.loyalty.scope')}{' '}{loyaltyScopeLabel(rules.isDemo)}{wallet.appliesToYou ? tt('store.wallet.applies-to-your-account') : tt('store.wallet.does-not-currently-apply-to-your')}</li>
        <li>{tt('store.wallet.top-up-between')}{' '}{yer(rules.minTopupYer)}{' '}{tt('store.wallet.and')}{yer(rules.maxTopupYer)}{tt('store.wallet.balance-limit')}{' '}{yer(rules.maxBalanceYer)}{tt('store.wallet.per-order-spend-limit')}{' '}{yer(rules.maxSpendPerOrderYer)}{tt('store.wallet.top-up-request-deadline')}{' '}{rules.topupDeadlineHours}{' '}{tt('store.wallet.hours')}</li>
        <li>{dataText(rules.defaultsNoteAr, rules.defaultsNoteEn)}</li>
        <li>{tt('store.wallet.no-cash-withdrawal-and-no-transfers')}</li>
      </ul>

      <h3>{tt('store.wallet.top-up-the-wallet-by-manual')}</h3>
      {!wallet.topupAvailable ? (
        <p className="seller" role="status">⚠️ {wallet.topupUnavailableReasonAr}</p>
      ) : (
        <div>
          <label className="field">{tt('store.wallet.transfer-account')}{loyaltyScopeLabel(rules.isDemo)})
            <select
              value={chosenAccount?.id ?? ''}
              onChange={(e) => setAccountId(e.target.value)}
            >
              {wallet.transferAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {dataText(a.providerNameAr, a.providerNameEn)} — {a.accountNumberDisplay}
                </option>
              ))}
            </select>
          </label>
          {chosenAccount && (
            <div className="coupon-banner" role="status">
              {dataText(chosenAccount.warningAr, chosenAccount.warningEn) && <p><b>⚠️ {dataText(chosenAccount.warningAr, chosenAccount.warningEn)}</b></p>}
              <p>{dataText(chosenAccount.providerNameAr, chosenAccount.providerNameEn)}{' '}{tt('store.app.in-the-name-of')}{' '}{chosenAccount.accountHolderName}{' '}{tt('store.app.number')}{' '}<b dir="ltr">{chosenAccount.accountNumberDisplay}</b></p>
              <p>{dataText(chosenAccount.instructionsAr, chosenAccount.instructionsEn)}</p>
            </div>
          )}
          <label className="field">{tt('store.wallet.top-up-amount-in-riyals')}{' '}<span className="row">
              <input
                inputMode="numeric" dir="ltr" placeholder="0"
                aria-label={tt('store.wallet.top-up-amount')} value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ''))}
              />
              <button
                type="button" className="btn btn-gold btn-sm"
                disabled={busy} onClick={() => void createTopup()}
              >{tt('store.wallet.create-top-up-request')}{' '}</button>
            </span>
          </label>
        </div>
      )}

      {pendingTopup && (
        <fieldset
          className="field"
          style={{ border: '1px solid var(--line,#ddd)', borderRadius: 12, padding: 14 }}
        >
          <legend><b>{tt('store.wallet.upload-top-up-receipt')}{' '}{yer(pendingTopup.amountYer)}</b></legend>
          <p>{dataText(pendingTopup.instructions.warningAr, pendingTopup.instructions.warningEn)}</p>
          <p>{tt('store.wallet.transfer-to')}{' '}{dataText(pendingTopup.instructions.providerNameAr, pendingTopup.instructions.providerNameEn)}{' '}{tt('store.wallet.in-the-name-of')}{' '}
            {pendingTopup.instructions.accountHolderName}{' '}{tt('store.app.number')}{' '}
            <b dir="ltr">{pendingTopup.instructions.accountNumberDisplay}</b>{' '}{tt('store.wallet.before')}{' '}{dateTime(pendingTopup.expiresAt)}.
          </p>
          <label className="field">{tt('store.wallet.amount-actually-transferred-in-riyals')}{' '}<input
              inputMode="numeric" dir="ltr" value={declared}
              onChange={(e) => setDeclared(e.target.value.replace(/[^0-9]/g, ''))}
            />
          </label>
          <label className="field">{tt('store.wallet.sender-name-optional')}{' '}<input value={senderName} onChange={(e) => setSenderName(e.target.value)} />
          </label>
          <label className="field">{tt('store.app.transfer-reference-optional')}{' '}<input dir="ltr" value={reference} onChange={(e) => setReference(e.target.value)} />
          </label>
          <label className="field">{tt('store.wallet.receipt-image-jpeg-png-or-webp')}{' '}<input
              type="file" accept="image/jpeg,image/png,image/webp"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <button
            type="button" className="btn btn-gold btn-sm" disabled={busy}
            onClick={() => void submitReceipt(pendingTopup)}
          >{tt('store.wallet.upload-the-receipt-for-review')}{' '}</button>
        </fieldset>
      )}

      {notice && <p className="coupon-banner" role="status">{notice}</p>}
      {error && <p className="stock-low" role="alert">⚠️ {error}</p>}

      <h3 style={{ marginTop: 24 }}>{tt('store.wallet.recent-top-up-requests')}</h3>
      {wallet.topups.length === 0 ? (
        <p className="seller">{tt('store.wallet.no-top-up-requests-yet')}</p>
      ) : (
        <ul>
          {wallet.topups.map((topup) => (
            <li key={topup.id}>
              <b>{yer(topup.amountYer)}</b> · {dataText(topup.statusLabelAr, topup.statusLabelEn) || WALLET_TOPUP_LABEL[topup.status] || topup.status}
              {' · '}{loyaltyScopeLabel(topup.isDemo)}
              {' · '}{dateTime(topup.createdAt)}
              {topup.rejectionReason ? tt('store.wallet.rejection-reason',{v0:String(topup.rejectionReason)}) : ''}
              {topup.canSubmitReceipt && (
                <>
                  {' '}
                  <button
                    type="button" className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setPendingTopup(topup);
                      setDeclared(String(topup.amountYer));
                    }}
                  >{tt('store.wallet.upload-re-upload-receipt')}{' '}</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn btn-gold" onClick={goCart}>{tt('store.wallet.pay-from-your-wallet-when-checking')}{' '}</button>
        <button className="btn btn-ghost" onClick={() => void load()}>{tt('common.refresh')}{' '}</button>
      </div>

      <h3 style={{ marginTop: 24 }}>{tt('store.wallet.your-wallet-movements')}</h3>
      <label className="field">{tt('store.loyalty.scope-2')}{' '}<select
          value={scope}
          onChange={(e) => setScope(e.target.value as 'all' | 'demo' | 'real')}
        >
          <option value="all">{tt('store.loyalty.all')}</option>
          <option value="demo">{tt('store.loyalty.labelled-demo')}</option>
          <option value="real">{tt('store.loyalty.real')}</option>
        </select>
      </label>
      {entries.length === 0 ? (
        <p className="seller">{tt('store.wallet.no-wallet-movements-yet-in-this')}</p>
      ) : (
        <ul>
          {entries.map((entry) => (
            <li key={entry.id}>
              <b>{entry.amountYer > 0 ? '+' : ''}{yer(entry.amountYer)}</b>{' '}
              {dataText(entry.entryTypeLabelAr, entry.entryTypeLabelEn) || WALLET_ENTRY_LABEL[entry.entryType] || entry.entryType}
              {' · '}{loyaltyScopeLabel(entry.isDemo)}
              {entry.heldDeltaYer !== 0
                ? tt('store.wallet.held',{v0:String(entry.heldDeltaYer > 0 ? '+' : ''),v1:String(yer(entry.heldDeltaYer))})
                : ''}
              {entry.orderNumber ? tt('store.loyalty.order',{v0:String(entry.orderNumber)}) : ''}
              {entry.reason ? ` · ${entry.reason}` : ''}
              {' · '}{dateTime(entry.createdAt)}
            </li>
          ))}
        </ul>
      )}
      <p className="seller">{tt('store.wallet.the-wallet-ledger-is-append-only')}{' '}</p>
    </section>
  );
}
