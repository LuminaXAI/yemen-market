'use client';
import { localizedLabels, tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage, dateTime, yer } from '@/lib/logic';
import { useLanguage } from './language-client';

/**
 * الدفعة 44: قسم طلبات فرعية وفواتير عربي RTL في واجهات
 * العميل والبائع والإدارة. العزل والصلاحيات خادمية؛ الواجهة
 * تعرض نطاق الدور فقط. فاتورة تجريبية موسومة صراحة، وتصدير
 * JSON/CSV ونسخة طباعة HTML (ليست PDF). الإبطال والإشعار
 * الدائن في نسخة الإدارة فقط وبسبب إلزامي.
 */

interface Suborder {
  id: string; orderNumber: string; suborderNumber: string;
  sellerNameAr: string | null; sellerNameEn?: string | null; status: string; paymentStatus: string;
  itemsSubtotalYer: number; couponDiscountShareYer: number;
  loyaltyDiscountShareYer: number; deliveryFeeShareYer: number;
  totalYer: number; commissionYer: number; netPayableYer: number;
  refundedYer: number; isDemo: boolean; demoLabelAr: string | null;
  invoice: { id: string; invoiceNumber: string; status: string } | null;
  items: Array<{
    id: string; productNameAr: string | null; productNameEn?: string | null;
    variantNameAr: string | null; variantNameEn?: string | null; quantity: number;
    unitPriceYer: number; lineTotalYer: number;
  }>;
}

interface CreditNote {
  id: string; creditNoteNumber: string; amountYer: number;
  reason: string; sourceType: string; isDemo: boolean;
  demoLabelAr: string | null; createdAt: string;
}

interface Invoice {
  id: string; invoiceNumber: string; orderNumber: string;
  suborderNumber: string; sellerNameAr: string | null; sellerNameEn?: string | null;
  customerName: string; status: string; totalYer: number;
  itemsSubtotalYer: number; couponDiscountShareYer: number;
  loyaltyDiscountShareYer: number; deliveryFeeShareYer: number;
  commissionYer: number; netPayableYer: number;
  creditedYer: number; balanceYer: number;
  isDemo: boolean; demoLabelAr: string | null;
  issuedAt: string; voidReason: string | null;
  lines: Suborder['items'];
  creditNotes: CreditNote[];
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

const STATUS_LABEL: Record<string, string> = localizedLabels({pending_confirmation:'store.invoices.pending-confirmation',confirmed:'store.invoices.confirmed',preparing:'store.invoices.preparing',out_for_delivery:'store.invoices.out-for-delivery',delivered:'store.invoices.delivered',cancelled:'store.invoices.cancelled',partially_refunded:'store.invoices.partially-refunded',fully_refunded:'store.invoices.fully-refunded',issued:'store.invoices.issued',void:'store.invoices.voided'});

export default function InvoicesView({
  variant,
  showToast,
}: {
  variant: 'customer' | 'seller' | 'admin';
  showToast: (text: string, err?: boolean) => void;
}) {
  const { t } = useLanguage();
  const [suborders, setSuborders] = useState<Suborder[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [voidReason, setVoidReason] = useState<Record<string, string>>({});
  const [credit, setCredit] = useState<
    Record<string, { amount: string; reason: string }>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [s, i] = await Promise.all([
        api<{ data: Suborder[] }>('suborders'),
        api<{ data: Invoice[] }>('invoices'),
      ]);
      setSuborders(s.data);
      setInvoices(i.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.invoices.could-not-load-invoices'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    try {
      await fn();
      showToast(tt('store.invoices.done-successfully'));
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('store.invoices.the-action-failed'), true);
    } finally {
      setBusy('');
    }
  }

  if (loading) {
    return <section className="panel" role="status" aria-busy="true">
      <h2>{t('invoices.title')}</h2><p>{t('common.loadingSection')}</p>
    </section>;
  }
  return (
    <section className="panel">
      <h2>{t('invoices.title')}</h2>
      <p>{t('invoices.hint')}</p>
      {error && <div role="alert"><p>{error}</p>
        <button type="button" onClick={() => void load()}>
          {t('common.retry')}
        </button></div>}

      <h3>{t('invoices.suborders')}</h3>
      {suborders.length === 0 && <p>{tt('store.invoices.no-suborders-yet')}</p>}
      {suborders.map((s) => (
        <article key={s.id} style={{
          border: '1px solid var(--line,#ddd)', borderRadius: 12,
          padding: 14, marginBottom: 12,
        }}>
          <p><b>{s.suborderNumber}</b>{' '}{tt('store.invoices.order')}{' '}{s.orderNumber}
            {dataText(s.sellerNameAr, s.sellerNameEn) ? ` · ${dataText(s.sellerNameAr, s.sellerNameEn)}` : ''}
            {' '}· {STATUS_LABEL[s.status] ?? s.status}</p>
          {s.isDemo && <p role="note"><b>{s.demoLabelAr}</b></p>}
          <ul>
            {s.items.map((item) => (
              <li key={item.id}>
                {dataText(item.productNameAr, item.productNameEn) || ''}
                {dataText(item.variantNameAr, item.variantNameEn) ? ` — ${dataText(item.variantNameAr, item.variantNameEn)}` : ''}
                {' '}× {item.quantity} = {yer(item.lineTotalYer)}
              </li>
            ))}
          </ul>
          <p>{tt('store.invoices.items-subtotal')}{' '}{yer(s.itemsSubtotalYer)}
            {' '}{tt('store.invoices.coupon-discount')}{' '}{yer(s.couponDiscountShareYer)}
            {' '}{tt('store.invoices.loyalty-discount')}{' '}{yer(s.loyaltyDiscountShareYer)}
            {' '}{tt('store.invoices.delivery-share')}{' '}{yer(s.deliveryFeeShareYer)}
            {' '}· <b>{tt('store.invoices.total')}{' '}{yer(s.totalYer)}</b></p>
          <p>{tt('store.invoices.commission-snapshot')}{' '}{yer(s.commissionYer)}
            {' '}{tt('store.invoices.seller-net-payable')}{' '}{yer(s.netPayableYer)}
            {s.refundedYer > 0
              ? tt('store.invoices.refunded',{v0:String(yer(s.refundedYer))}) : ''}</p>
          {s.invoice
            ? <p>{tt('store.invoices.invoice')}{' '}{s.invoice.invoiceNumber}
                {' '}({STATUS_LABEL[s.invoice.status] ?? s.invoice.status})</p>
            : <button type="button" disabled={busy === s.id}
                onClick={() => void act(s.id, () => api(
                  `suborders/${s.id}/invoice`,
                  {
                    method: 'POST', body: '{}',
                    headers: {
                      'idempotency-key':
                        `invoice-${s.id}-${Date.now()}`,
                    },
                  },
                ))}>{tt('store.invoices.issue-this-suborder-s-invoice')}{' '}</button>}
        </article>
      ))}

      <h3>{t('invoices.list')}</h3>
      {invoices.length === 0 && <p>{tt('store.invoices.no-issued-invoices-yet')}</p>}
      {invoices.map((inv) => (
        <article key={inv.id} style={{
          border: '1px solid var(--line,#ddd)', borderRadius: 12,
          padding: 14, marginBottom: 12,
        }}>
          <p><b>{inv.invoiceNumber}</b> · {inv.suborderNumber}
            {' '}· {STATUS_LABEL[inv.status] ?? inv.status}
            {' '}· {dateTime(inv.issuedAt)}</p>
          {inv.isDemo && <p role="note"><b>{inv.demoLabelAr}</b></p>}
          {inv.status === 'void' && inv.voidReason
            && <p>{tt('store.invoices.void-reason')}{' '}{inv.voidReason}</p>}
          <p>{tt('store.afterSales.seller')}{' '}{dataText(inv.sellerNameAr, inv.sellerNameEn) || ''}{' '}{tt('store.invoices.customer')}{' '}{inv.customerName}</p>
          <p>{tt('store.invoices.items')}{' '}{yer(inv.itemsSubtotalYer)}
            {' '}{tt('store.invoices.coupon')}{' '}{yer(inv.couponDiscountShareYer)}
            {' '}{tt('store.invoices.loyalty')}{' '}{yer(inv.loyaltyDiscountShareYer)}
            {' '}{tt('store.invoices.delivery')}{' '}{yer(inv.deliveryFeeShareYer)}
            {' '}= <b>{yer(inv.totalYer)}</b>
            {' '}{tt('store.invoices.commission')}{' '}{yer(inv.commissionYer)}
            {' '}{tt('store.invoices.seller-net')}{' '}{yer(inv.netPayableYer)}</p>
          <p>{tt('store.invoices.credit-notes')}{' '}{yer(inv.creditedYer)}
            {' '}{tt('store.invoices.balance')}{' '}{yer(inv.balanceYer)}</p>
          {inv.creditNotes.map((c) => (
            <p key={c.id}>{c.creditNoteNumber}: {yer(c.amountYer)}
              {' '}— {c.reason}
              {c.isDemo ? ` (${c.demoLabelAr})` : ''}</p>
          ))}
          <p>
            <a href={`/api/invoices/${inv.id}/export?format=json`}>{tt('store.invoices.export-json')}{' '}</a>{' · '}
            <a href={`/api/invoices/${inv.id}/export?format=csv`}>{tt('store.invoices.export-csv')}{' '}</a>{' · '}
            <a href={`/api/invoices/${inv.id}/export?format=html`}
              target="_blank" rel="noreferrer">{tt('store.invoices.html-print-copy')}{' '}</a>
          </p>
          {variant === 'admin' && inv.status === 'issued' && (
            <div>
              <label>{tt('store.invoices.void-reason-2')}{' '}<input value={voidReason[inv.id] ?? ''}
                  onChange={(e) => setVoidReason({
                    ...voidReason, [inv.id]: e.target.value,
                  })} />
              </label>
              <button type="button" disabled={busy === `void-${inv.id}`}
                onClick={() => void act(`void-${inv.id}`, () => api(
                  `admin/invoices/${inv.id}/void`,
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      reason: voidReason[inv.id] ?? '',
                    }),
                  },
                ))}>{tt('store.invoices.void-invoice')}{' '}</button>
              <label>{tt('store.invoices.credit-note-amount-yer')}{' '}<input inputMode="numeric"
                  value={credit[inv.id]?.amount ?? ''}
                  onChange={(e) => setCredit({
                    ...credit,
                    [inv.id]: {
                      amount: e.target.value,
                      reason: credit[inv.id]?.reason ?? '',
                    },
                  })} />
              </label>
              <label>{tt('store.invoices.credit-note-reason')}{' '}<input value={credit[inv.id]?.reason ?? ''}
                  onChange={(e) => setCredit({
                    ...credit,
                    [inv.id]: {
                      amount: credit[inv.id]?.amount ?? '',
                      reason: e.target.value,
                    },
                  })} />
              </label>
              <button type="button" disabled={busy === `cn-${inv.id}`}
                onClick={() => void act(`cn-${inv.id}`, () => api(
                  `admin/invoices/${inv.id}/credit-notes`,
                  {
                    method: 'POST',
                    headers: {
                      'idempotency-key':
                        `credit-${inv.id}-${Date.now()}`,
                    },
                    body: JSON.stringify({
                      amountYer: Number(credit[inv.id]?.amount ?? 0),
                      reason: credit[inv.id]?.reason ?? '',
                      sourceType: 'manual_correction',
                    }),
                  },
                ))}>{tt('store.invoices.issue-credit-note')}{' '}</button>
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
