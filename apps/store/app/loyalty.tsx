'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  LOYALTY_ENTRY_LABEL, apiErrorMessage, dateTime, loyaltyScopeLabel, yer,
  type LoyaltyEntry, type LoyaltyWallet,
} from '@/lib/logic';

/**
 * الدفعة 39: محفظة نقاط العميل — رصيد مشتق من دفتر إلحاقي مفصول
 * تجريبي/حقيقي، قواعد معلنة وحركات ودفعات قرب الانتهاء، عبر BFF
 * بكوكيز httpOnly وبلا رموز جلسة في الجسم. النقاط ليست مالاً
 * حقيقياً ما دامت تجريبية أو معطّلة، والاستبدال عند الإتمام فقط.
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

export default function LoyaltyView({ goCart }: { goCart: () => void }) {
  const [wallet, setWallet] = useState<LoyaltyWallet | null>(null);
  const [entries, setEntries] = useState<LoyaltyEntry[]>([]);
  const [scope, setScope] = useState<'all' | 'demo' | 'real'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [w, e] = await Promise.all([
        api<{ data: LoyaltyWallet }>('customer/loyalty'),
        api<{ data: LoyaltyEntry[] }>(
          `customer/loyalty/entries?scope=${scope}&pageSize=50`,
        ),
      ]);
      setWallet(w.data);
      setEntries(e.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : tt('store.loyalty.could-not-load-the-points-wallet'));
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => { void load(); }, [load]);

  if (loading && !wallet) {
    return (
      <div className="state" role="status" aria-live="polite" aria-busy="true">{tt('store.loyalty.loading-your-points-wallet')}{' '}</div>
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

  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('store.loyalty.loyalty-points-wallet')}</h2>
      <div className="coupon-banner" role="status">
        {rules.isDemo || !rules.isEnabled ? '⚠️ ' : ''}{dataText(rules.disclaimerAr, rules.disclaimerEn)}
      </div>
      <div className="totals" aria-live="polite">
        <div className="spread">
          <span>{tt('store.loyalty.current-scope-balance')}{loyaltyScopeLabel(rules.isDemo)})</span>
          <b>{wallet.balancePoints}{' '}{tt('store.loyalty.points')}</b>
        </div>
        <div className="spread">
          <span>{tt('store.loyalty.labelled-demo-balance')}</span>
          <b>{wallet.balanceDemoPoints}{' '}{tt('store.loyalty.points')}</b>
        </div>
        <div className="spread">
          <span>{tt('store.loyalty.real-balance')}</span>
          <b>{wallet.balanceRealPoints}{' '}{tt('store.loyalty.points')}</b>
        </div>
        {wallet.expiringSoonPoints > 0 && (
          <div className="spread">
            <span>{tt('store.loyalty.expiring-within-30-days')}</span>
            <b>{wallet.expiringSoonPoints}{' '}{tt('store.loyalty.points')}</b>
          </div>
        )}
        {wallet.nextExpiryAt && (
          <div className="spread">
            <span>{tt('store.loyalty.nearest-expiry')}</span>
            <b>{dateTime(wallet.nextExpiryAt)}</b>
          </div>
        )}
      </div>
      <p className="seller">{dataText(wallet.noteAr, wallet.noteEn)}</p>
      <h3>{tt('store.loyalty.declared-program-rules')}</h3>
      <ul>
        <li>{tt('store.loyalty.status')}{' '}{rules.isEnabled ? tt('store.loyalty.enabled') : tt('store.loyalty.disabled')}{' '}{tt('store.loyalty.scope')}{' '}{loyaltyScopeLabel(rules.isDemo)}{wallet.appliesToYou ? tt('store.loyalty.applies-to-your-account') : tt('store.loyalty.does-not-currently-apply-to-your')}</li>
        <li>{tt('store.loyalty.earning-one-point-per')}{' '}{yer(rules.earnPerYer)}{' '}{tt('store.loyalty.of-the-paid-items-value-after')}{' '}{rules.maxEarnPointsPerOrder}{' '}{tt('store.loyalty.points-per-order')}</li>
        <li>{tt('store.loyalty.redemption-one-point')}{yer(rules.redeemYerPerPoint)}{tt('store.loyalty.minimum')}{' '}{rules.minRedeemPoints}{' '}{tt('store.loyalty.points-in-multiples-of')}{' '}{rules.redeemStepPoints}{tt('store.loyalty.capped-at')}{' '}{rules.maxRedeemPercent}{tt('store.loyalty.of-the-items-value-after-the')}</li>
        <li>{tt('store.loyalty.expiry')}{' '}{rules.expiryDays}{' '}{tt('store.loyalty.days-after-earning')}</li>
        <li>{tt('store.loyalty.earning-from-cash-on-delivery')}{' '}{rules.earnOnCod ? tt('store.loyalty.enabled-proportionally-to-what-is-actually') : tt('store.loyalty.disabled')}{' '}{tt('store.loyalty.from-manual-transfer')}{' '}{rules.earnOnManualTransfer ? tt('store.loyalty.enabled-after-admin-approves-the-receipt') : tt('store.loyalty.disabled')}.</li>
      </ul>
      {wallet.lots.length > 0 && (
        <>
          <h3>{tt('store.loyalty.your-current-point-lots-nearest-expiry')}</h3>
          <ul>
            {wallet.lots.map((lot, i) => (
              <li key={i}>
                {lot.points}{' '}{tt('store.loyalty.points-2')}{loyaltyScopeLabel(lot.isDemo)})
                {lot.expiresAt ? tt('store.loyalty.expires',{v0:String(dateTime(lot.expiresAt))}) : ''}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn btn-gold" onClick={goCart}>{tt('store.loyalty.redeem-your-points-when-checking-out')}{' '}</button>
        <button className="btn btn-ghost" onClick={() => void load()}>{tt('common.refresh')}{' '}</button>
      </div>
      <h3 style={{ marginTop: 24 }}>{tt('store.loyalty.your-point-movements')}</h3>
      <label className="field">{tt('store.loyalty.scope-2')}{' '}<select
          value={scope}
          onChange={(e) => setScope(e.target.value as 'all' | 'demo' | 'real')}
        >
          <option value="all">{tt('store.loyalty.all')}</option>
          <option value="demo">{tt('store.loyalty.labelled-demo')}</option>
          <option value="real">{tt('store.loyalty.real')}</option>
        </select>
      </label>
      {error && <p className="stock-low" role="alert">⚠️ {error}</p>}
      {entries.length === 0 ? (
        <div className="state">
          <p>{tt('store.loyalty.no-point-movements-yet-in-this')}</p>
          <p className="seller">
            {rules.isEnabled
              ? tt('store.loyalty.earn-points-when-a-paid-order')
              : tt('store.loyalty.the-program-is-currently-disabled-so')}
          </p>
        </div>
      ) : (
        <ul>
          {entries.map((entry) => (
            <li key={entry.id}>
              <b>{entry.points > 0 ? '+' : ''}{entry.points}</b>{' '}
              {dataText(entry.labelAr, entry.labelEn) || LOYALTY_ENTRY_LABEL[entry.entryType] || entry.entryType}
              {' · '}{loyaltyScopeLabel(entry.isDemo)}
              {entry.orderNumber ? tt('store.loyalty.order',{v0:String(entry.orderNumber)}) : ''}
              {entry.discountYer ? tt('store.loyalty.discount',{v0:String(yer(entry.discountYer))}) : ''}
              {entry.reason ? ` · ${entry.reason}` : ''}
              {' · '}{dateTime(entry.createdAt)}
              {entry.expiresAt && entry.points > 0
                ? tt('store.loyalty.expires',{v0:String(dateTime(entry.expiresAt))}) : ''}
            </li>
          ))}
        </ul>
      )}
      <p className="seller">{tt('store.loyalty.the-points-ledger-is-append-only')}{' '}</p>
    </section>
  );
}
