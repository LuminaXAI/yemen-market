'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  REFERRAL_STATUS_LABEL, apiErrorMessage, dateTime, referralShareUrl,
  whatsAppReferralUrl, yer, type CustomerReferrals,
} from '@/lib/logic';

/**
 * الدفعة 45: قسم إحالات العميل عربي RTL — رمز فريد ورابط مشاركة
 * واتساب/نسخ وحالة وعدد مجمل فقط، بخصوصية صارمة (لا هاتف ولا
 * عنوان ولا طلبات المُحال). البرنامج معطّل أو تجريبي موسوم حتى
 * قرار شهاب، والمكافأة نقاط داخل النظام فقط ليست مالاً.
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

export default function ReferralsView({
  showToast,
}: {
  showToast: (m: string, e?: boolean) => void;
}) {
  const [data, setData] = useState<CustomerReferrals | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api<{ data: CustomerReferrals }>('customer/referrals');
      setData(r.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : tt('store.referrals.could-not-load-your-referrals'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading && !data) {
    return (
      <div className="state" role="status" aria-live="polite" aria-busy="true">{tt('store.referrals.loading-your-referrals')}{' '}</div>
    );
  }
  if (error && !data) {
    return (
      <div className="state" role="alert">
        <p>⚠️ {error}</p>
        <button className="btn" onClick={() => void load()}>{tt('common.retry')}</button>
      </div>
    );
  }
  if (!data) return null;
  const rules = data.rules;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const shareUrl = referralShareUrl(data.code, origin);

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(tt('store.referrals.copied',{v0:String(label)}));
    } catch {
      showToast(tt('store.referrals.automatic-copying-failed-copy-it-manually'), true);
    }
  };
  const regenerate = async () => {
    setBusy(true);
    try {
      await api('customer/referrals/code/regenerate', {
        method: 'POST', body: JSON.stringify({}),
      });
      showToast(tt('store.referrals.a-new-code-was-created-and'));
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : tt('store.referrals.could-not-regenerate-it'), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('store.referrals.my-referrals')}</h2>
      <div className="coupon-banner" role="status">
        {rules.isDemo || !rules.isEnabled ? '⚠️ ' : ''}{dataText(rules.disclaimerAr, rules.disclaimerEn)}
      </div>
      <p className="seller">{dataText(rules.qualifyingNoteAr, rules.qualifyingNoteEn)}</p>
      <div className="totals" aria-live="polite">
        <div className="spread">
          <span>{tt('store.referrals.your-unique-referral-code')}</span>
          <b dir="ltr">{data.code}</b>
        </div>
        <div className="spread">
          <span>{tt('store.referrals.share-link')}</span>
          <span dir="ltr" style={{ wordBreak: 'break-all' }}>{shareUrl}</span>
        </div>
        <div className="spread">
          <span>{tt('store.referrals.your-reward-when-earned')}</span>
          <b>{rules.referrerRewardPoints}{' '}{tt('store.loyalty.points')}{rules.isDemo ? tt('store.referrals.labelled-demo') : ''}</b>
        </div>
        <div className="spread">
          <span>{tt('store.referrals.reward-for-the-person-you-refer')}</span>
          <b>{rules.refereeRewardPoints}{' '}{tt('store.loyalty.points')}{rules.isDemo ? tt('store.referrals.labelled-demo') : ''}</b>
        </div>
        <div className="spread">
          <span>{tt('store.referrals.minimum-qualifying-order-items-after-discounts')}</span>
          <b>{yer(rules.minQualifyingOrderYer)}</b>
        </div>
        <div className="spread">
          <span>{tt('store.referrals.deadline-to-complete-the-qualifying-order')}</span>
          <b>{rules.attributionExpiryDays}{' '}{tt('store.referrals.days')}</b>
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <a
          className="btn"
          href={whatsAppReferralUrl(data.code, origin, data.shareTextAr)}
          target="_blank"
          rel="noreferrer"
        >{tt('store.product.share-on-whatsapp')}{' '}</a>
        <button className="btn btn-ghost" onClick={() => void copy(shareUrl, tt('store.referrals.referral-link'))}>{tt('store.product.copy-link')}{' '}</button>
        <button className="btn btn-ghost" onClick={() => void copy(data.code, tt('store.referrals.referral-code'))}>{tt('store.referrals.copy-code')}{' '}</button>
        <button className="btn btn-ghost" disabled={busy} onClick={() => void regenerate()}>{tt('store.referrals.regenerate-code-cancels-the-old-one')}{' '}</button>
      </div>

      <h3 style={{ marginTop: 24 }}>{tt('store.referrals.your-referral-status-aggregate-counts-only')}</h3>
      <div className="totals" aria-live="polite">
        <div className="spread"><span>{tt('store.invoices.total')}</span><b>{data.counts.total}</b></div>
        <div className="spread">
          <span>{REFERRAL_STATUS_LABEL.pending}</span><b>{data.counts.pending}</b>
        </div>
        <div className="spread">
          <span>{REFERRAL_STATUS_LABEL.earned}</span><b>{data.counts.earned}</b>
        </div>
        <div className="spread">
          <span>{REFERRAL_STATUS_LABEL.reversed}</span><b>{data.counts.reversed}</b>
        </div>
        <div className="spread">
          <span>{REFERRAL_STATUS_LABEL.expired}</span><b>{data.counts.expired}</b>
        </div>
        <div className="spread">
          <span>{tt('store.referrals.reward-points-added-to-your-balance')}</span><b>{data.earnedCreditedPoints}{' '}{tt('store.loyalty.points')}</b>
        </div>
      </div>
      {data.counts.total === 0 && (
        <p className="seller">{tt('store.referrals.no-referrals-yet-share-your-code')}{rules.isEnabled ? '' : tt('store.referrals.but-the-program-is-currently-disabled')}.
        </p>
      )}
      {data.receivedReferral && (
        <p className="seller" role="status">{tt('store.referrals.your-own-referral')}{' '}{dataText(data.receivedReferral.statusLabelAr, data.receivedReferral.statusLabelEn)}
          {data.receivedReferral.isDemo ? tt('store.referrals.labelled-demo-2') : ''}
          {' '}{tt('store.referrals.its-deadline-ends')}{' '}{dateTime(data.receivedReferral.expiresAt)}
          {data.receivedReferral.rewardPoints
            ? tt('store.referrals.your-reward-points',{v0:String(data.receivedReferral.rewardPoints)}) : ''}
        </p>
      )}
      <p className="seller">{dataText(data.privacyNoteAr, data.privacyNoteEn)}</p>
    </section>
  );
}
