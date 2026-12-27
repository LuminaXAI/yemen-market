'use client';
import { localizedLabels, tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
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
  packed?: boolean; packedAt?: string | null;
  packedItemCount?: number | null; packedUnitCount?: number | null;
  shortageReportedAt?: string | null;
  shortageItemCount?: number | null; shortageUnitCount?: number | null;
  handedOver?: boolean; handedOverAt?: string | null;
  handedOverParcelCount?: number | null;
  readyForPickup?: boolean; readyForPickupAt?: string | null;
  handlingCodes?: string[]; handlingNote?: string | null;
  handlingUpdatedAt?: string | null;
  preparationDelayMinutes?: number | null;
  preparationDelayReason?: string | null;
  preparationDelayNote?: string | null;
  preparationDelayCount?: number;
  preparationDelayUpdatedAt?: string | null;
  parcelWeightGrams?: number | null;
  parcelLengthCm?: number | null;
  parcelWidthCm?: number | null;
  parcelHeightCm?: number | null;
  parcelDimensionsUpdatedAt?: string | null;
  parcelSealCode?: string | null;
  parcelSealUpdatedAt?: string | null;
  giftMessage?: string | null; giftHidePrices?: boolean;
  giftMessageUpdatedAt?: string | null;
  substitutionPreference?: string | null;
  substitutionPreferenceUpdatedAt?: string | null;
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

const STATUS_LABEL: Record<string, string> = localizedLabels({
  pending_confirmation: 'seller.labels.pending-confirmation', confirmed: 'seller.labels.confirmed',
  preparing: 'seller.app.preparing', out_for_delivery: 'seller.labels.out-for-delivery',
  delivered: 'seller.labels.delivered', cancelled: 'seller.labels.cancelled',
  partially_refunded: 'seller.labels.partially-refunded', fully_refunded: 'seller.labels.fully-refunded',
  issued: 'seller.labels.issued', void: 'seller.labels.voided',
});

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
  const [packQty, setPackQty] = useState<Record<string, string>>({});
  const [availQty, setAvailQty] = useState<Record<string, string>>({});
  const [shortageNote, setShortageNote] = useState<Record<string, string>>({});
  const [parcelCount, setParcelCount] = useState<Record<string, string>>({});
  const [handlingCodes, setHandlingCodes] =
    useState<Record<string, string[]>>({});
  const [handlingNote, setHandlingNote] =
    useState<Record<string, string>>({});
  const [delayMinutes, setDelayMinutes] =
    useState<Record<string, string>>({});
  const [delayReason, setDelayReason] =
    useState<Record<string, string>>({});
  const [delayNote, setDelayNote] =
    useState<Record<string, string>>({});
  const [parcelDims, setParcelDims] = useState<
    Record<string, Partial<Record<
      'weightGrams' | 'lengthCm' | 'widthCm' | 'heightCm', string>>>
  >({});
  const [parcelSeal, setParcelSeal] =
    useState<Record<string, string>>({});
  const shortageKeys = useRef<Record<string, string>>({});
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
      setError(e instanceof Error ? e.message : tt('seller.invoices.could-not-load-invoices'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    try {
      await fn();
      showToast(tt('seller.invoices.done-successfully'));
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.invoices.the-action-failed'), true);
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
      {suborders.length === 0 && <p>{tt('seller.invoices.no-suborders-yet')}</p>}
      {suborders.map((s) => (
        <article key={s.id} style={{
          border: '1px solid var(--line,#ddd)', borderRadius: 12,
          padding: 14, marginBottom: 12,
        }}>
          <p><b>{s.suborderNumber}</b> {tt('seller.invoices.order', { v0: String(s.orderNumber) })}{dataText(s.sellerNameAr, s.sellerNameEn) ? ` · ${dataText(s.sellerNameAr, s.sellerNameEn)}` : ''}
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
          <p>{tt('seller.invoices.items-total-coupon-discount-loyalty-discount-delivery', { v0: String(yer(s.itemsSubtotalYer)), v1: String(' '), v2: String(yer(s.couponDiscountShareYer)), v3: String(' '), v4: String(yer(s.loyaltyDiscountShareYer)), v5: String(' '), v6: String(yer(s.deliveryFeeShareYer)), v7: String(' ') })}<b>{tt('seller.invoices.total', { v0: String(yer(s.totalYer)) })}</b></p>
          <p>{tt('seller.invoices.commission-at-its-snapshot-seller-net-earning', { v0: String(yer(s.commissionYer)), v1: String(' '), v2: String(yer(s.netPayableYer)) })}{s.refundedYer > 0
              ? tt('seller.invoices.refunded', { v0: String(yer(s.refundedYer)) }) : ''}</p>
          {variant === 'seller' && (
            s.packed
              ? <p><b>{tt('seller.packing.done')}</b>
                  {s.packedAt ? ` · ${dateTime(s.packedAt)}` : ''}
                  {s.packedUnitCount != null
                    ? ` · ${s.packedItemCount ?? 0}/${s.packedUnitCount}`
                    : ''}</p>
              : <div>
                  <p><b>{tt('seller.packing.title')}</b></p>
                  <p>{tt('seller.packing.help')}</p>
                  {s.items.map((item) => (
                    <label key={item.id} style={{ display: 'block' }}>
                      {dataText(item.productNameAr, item.productNameEn) || ''}
                      {' '}({tt('seller.packing.ordered')} {item.quantity})
                      {' '}{tt('seller.packing.quantity')}
                      <input inputMode="numeric"
                        value={packQty[item.id] ?? String(item.quantity)}
                        onChange={(e) => setPackQty({
                          ...packQty,
                          [item.id]: e.target.value.replace(/[^\d]/g, ''),
                        })} />
                    </label>
                  ))}
                  <button type="button" disabled={busy === `pack-${s.id}`}
                    onClick={() => {
                      const items = s.items.map((item) => ({
                        orderItemId: item.id,
                        packedQuantity: Number(
                          packQty[item.id] ?? item.quantity),
                      }));
                      if (items.some((x, i) =>
                        x.packedQuantity !== s.items[i].quantity)) {
                        showToast(tt('seller.packing.mismatch'), true);
                        return;
                      }
                      void act(`pack-${s.id}`, () => api(
                        `seller/suborders/${s.id}/pack`,
                        { method: 'POST', body: JSON.stringify({ items }) },
                      ));
                    }}>{tt('seller.packing.submit')}</button>
                </div>
          )}
          {(s.giftMessage || s.giftHidePrices) && (
            <div>
              <p><b>{tt('seller.gift.title')}</b></p>
              {s.giftMessage && <p>{s.giftMessage}</p>}
              {s.giftHidePrices && (
                <p><b>{tt('seller.gift.hidePrices')}</b></p>
              )}
            </div>
          )}
          {s.substitutionPreference && (
            <div>
              <p><b>{tt('seller.substitution.title')}</b></p>
              <p>{tt(`seller.substitution.${s.substitutionPreference}`)}</p>
              <p>{tt('seller.substitution.note')}</p>
            </div>
          )}
          {variant === 'seller' && s.packed && !s.handedOver && (
            <div>
              <p><b>{tt('seller.parcelSeal.title')}</b></p>
              <p>{tt('seller.parcelSeal.help')}</p>
              {s.parcelSealCode && (
                <p><b>{tt('seller.parcelSeal.done')}</b>
                  {': '}{s.parcelSealCode}</p>
              )}
              <label style={{ display: 'block' }}>
                {tt('seller.parcelSeal.code')}
                <input maxLength={32}
                  value={parcelSeal[s.id] ?? s.parcelSealCode ?? ''}
                  onChange={(e) => setParcelSeal({
                    ...parcelSeal,
                    [s.id]: e.target.value.toUpperCase()
                      .replace(/[^A-Z0-9-]/g, ''),
                  })} />
              </label>
              <button type="button"
                disabled={busy === `parcel-seal-${s.id}`}
                onClick={() => void act(`parcel-seal-${s.id}`, () => api(
                  `seller/suborders/${s.id}/parcel-seal`,
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      sealCode: parcelSeal[s.id]
                        ?? s.parcelSealCode ?? '',
                    }),
                  },
                ))}>{tt('seller.parcelSeal.submit')}</button>
            </div>
          )}
          {variant === 'seller' && !s.packed && !s.handedOver && (
            <div>
              <p><b>{tt('seller.prepDelay.title')}</b></p>
              <p>{tt('seller.prepDelay.help')}</p>
              {s.preparationDelayMinutes != null && (
                <p><b>{tt('seller.prepDelay.done')}</b>
                  {': '}{s.preparationDelayMinutes}{' '}
                  {tt('seller.prepDelay.minutes')}
                  {s.preparationDelayReason
                    ? ` — ${tt(`seller.prepDelay.${s.preparationDelayReason}`)}`
                    : ''}</p>
              )}
              <label style={{ display: 'block' }}>
                {tt('seller.prepDelay.title')}
                <select
                  value={delayMinutes[s.id]
                    ?? String(s.preparationDelayMinutes ?? 60)}
                  onChange={(e) => setDelayMinutes({
                    ...delayMinutes, [s.id]: e.target.value,
                  })}>
                  {[30, 60, 120, 240].map((m) => (
                    <option key={m} value={m}>
                      {m} {tt('seller.prepDelay.minutes')}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'block' }}>
                {tt('seller.prepDelay.title')}
                <select
                  value={delayReason[s.id]
                    ?? s.preparationDelayReason ?? 'staff_busy'}
                  onChange={(e) => setDelayReason({
                    ...delayReason, [s.id]: e.target.value,
                  })}>
                  {(['stock_check', 'supplier_wait', 'staff_busy',
                    'power_outage', 'other'] as const).map((c) => (
                    <option key={c} value={c}>
                      {tt(`seller.prepDelay.${c}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'block' }}>
                {tt('seller.prepDelay.note')}
                <input maxLength={300}
                  value={delayNote[s.id]
                    ?? s.preparationDelayNote ?? ''}
                  onChange={(e) => setDelayNote({
                    ...delayNote, [s.id]: e.target.value,
                  })} />
              </label>
              <button type="button"
                disabled={busy === `prep-delay-${s.id}`}
                onClick={() => void act(`prep-delay-${s.id}`, () => api(
                  `seller/suborders/${s.id}/preparation-delay`,
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      minutes: Number(delayMinutes[s.id]
                        ?? s.preparationDelayMinutes ?? 60),
                      reasonCode: delayReason[s.id]
                        ?? s.preparationDelayReason ?? 'staff_busy',
                      note: (delayNote[s.id]
                        ?? s.preparationDelayNote ?? '').trim()
                        || undefined,
                    }),
                  },
                ))}>{tt('seller.prepDelay.submit')}</button>
            </div>
          )}
          {variant === 'seller' && !s.packed && (
            <div>
              <p><b>{tt('seller.shortage.title')}</b></p>
              <p>{tt('seller.shortage.help')}</p>
              {s.shortageReportedAt && <p><b>{tt('seller.shortage.done')}</b>
                {' · '}{dateTime(s.shortageReportedAt)}
                {s.shortageUnitCount != null
                  ? ` · ${s.shortageItemCount ?? 0}/${s.shortageUnitCount}`
                  : ''}</p>}
              {s.items.map((item) => (
                <label key={item.id} style={{ display: 'block' }}>
                  {dataText(item.productNameAr, item.productNameEn) || ''}
                  {' '}({tt('seller.packing.ordered')} {item.quantity})
                  {' '}{tt('seller.shortage.available')}
                  <input inputMode="numeric"
                    value={availQty[item.id] ?? String(item.quantity)}
                    onChange={(e) => setAvailQty({
                      ...availQty,
                      [item.id]: e.target.value.replace(/[^\d]/g, ''),
                    })} />
                </label>
              ))}
              <label style={{ display: 'block' }}>
                {tt('seller.shortage.note')}
                <input maxLength={500}
                  value={shortageNote[s.id] ?? ''}
                  onChange={(e) => setShortageNote({
                    ...shortageNote, [s.id]: e.target.value,
                  })} />
              </label>
              <button type="button" disabled={busy === `shortage-${s.id}`}
                onClick={() => {
                  const items = s.items
                    .map((item) => ({
                      orderItemId: item.id,
                      availableQuantity: Number(
                        availQty[item.id] ?? item.quantity),
                      ordered: item.quantity,
                    }))
                    .filter((x) => x.availableQuantity < x.ordered)
                    .map(({ orderItemId, availableQuantity }) =>
                      ({ orderItemId, availableQuantity }));
                  if (items.length === 0) {
                    showToast(tt('seller.shortage.none'), true);
                    return;
                  }
                  if (!shortageKeys.current[s.id]) {
                    shortageKeys.current[s.id] =
                      `shortage-${Date.now().toString(36)}-`
                      + Math.random().toString(36).slice(2, 10);
                  }
                  void act(`shortage-${s.id}`, async () => {
                    await api(
                      `seller/suborders/${s.id}/shortage-report`,
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          items,
                          note: shortageNote[s.id]?.trim() || undefined,
                          idempotencyKey: shortageKeys.current[s.id],
                        }),
                      });
                    delete shortageKeys.current[s.id];
                  });
                }}>{tt('seller.shortage.submit')}</button>
            </div>
          )}
          {variant === 'seller' && s.packed && !s.handedOver && (
            s.readyForPickup
              ? <p><b>{tt('seller.ready.done')}</b>
                  {s.readyForPickupAt ? ` · ${dateTime(s.readyForPickupAt)}` : ''}</p>
              : <div>
                  <p><b>{tt('seller.ready.title')}</b></p>
                  <p>{tt('seller.ready.help')}</p>
                  <button type="button" disabled={busy === `ready-${s.id}`}
                    onClick={() => void act(`ready-${s.id}`, () => api(
                      `seller/suborders/${s.id}/ready-for-pickup`,
                      { method: 'POST', body: '{}' },
                    ))}>{tt('seller.ready.submit')}</button>
                </div>
          )}
          {variant === 'seller' && !s.handedOver && (
            <div>
              <p><b>{tt('seller.handling.title')}</b></p>
              <p>{tt('seller.handling.help')}</p>
              {(s.handlingCodes?.length ?? 0) > 0 && (
                <p><b>{tt('seller.handling.done')}</b>
                  {': '}{(s.handlingCodes ?? []).map((c) =>
                    tt(`seller.handling.${c}`)).join('، ')}
                  {s.handlingNote ? ` — ${s.handlingNote}` : ''}</p>
              )}
              {(['fragile', 'keep_upright', 'cold_chain',
                'heavy', 'no_stack'] as const).map((code) => {
                const selected = handlingCodes[s.id]
                  ?? s.handlingCodes ?? [];
                return (
                  <label key={code} style={{ display: 'block' }}>
                    <input type="checkbox"
                      checked={selected.includes(code)}
                      onChange={(e) => setHandlingCodes({
                        ...handlingCodes,
                        [s.id]: e.target.checked
                          ? [...selected, code]
                          : selected.filter((c) => c !== code),
                      })} />
                    {' '}{tt(`seller.handling.${code}`)}
                  </label>
                );
              })}
              <label style={{ display: 'block' }}>
                {tt('seller.handling.note')}
                <input maxLength={300}
                  value={handlingNote[s.id] ?? s.handlingNote ?? ''}
                  onChange={(e) => setHandlingNote({
                    ...handlingNote, [s.id]: e.target.value,
                  })} />
              </label>
              <button type="button"
                disabled={busy === `handling-${s.id}`
                  || (handlingCodes[s.id] ?? s.handlingCodes ?? [])
                    .length === 0}
                onClick={() => void act(`handling-${s.id}`, () => api(
                  `seller/suborders/${s.id}/handling-instructions`,
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      codes: handlingCodes[s.id]
                        ?? s.handlingCodes ?? [],
                      note: (handlingNote[s.id]
                        ?? s.handlingNote ?? '').trim() || undefined,
                    }),
                  },
                ))}>{tt('seller.handling.submit')}</button>
            </div>
          )}
          {variant === 'seller' && s.packed && !s.handedOver && (
            <div>
              <p><b>{tt('seller.parcelDims.title')}</b></p>
              <p>{tt('seller.parcelDims.help')}</p>
              {s.parcelWeightGrams != null && (
                <p><b>{tt('seller.parcelDims.done')}</b>
                  {': '}{s.parcelWeightGrams} ·{' '}
                  {s.parcelLengthCm}×{s.parcelWidthCm}×
                  {s.parcelHeightCm}</p>
              )}
              {(['weightGrams', 'lengthCm', 'widthCm',
                'heightCm'] as const).map((field) => {
                const current = field === 'weightGrams'
                  ? s.parcelWeightGrams
                  : field === 'lengthCm' ? s.parcelLengthCm
                    : field === 'widthCm' ? s.parcelWidthCm
                      : s.parcelHeightCm;
                return (
                  <label key={field} style={{ display: 'block' }}>
                    {tt(`seller.parcelDims.${field}`)}
                    <input inputMode="numeric"
                      value={parcelDims[s.id]?.[field]
                        ?? (current != null ? String(current) : '')}
                      onChange={(e) => setParcelDims({
                        ...parcelDims,
                        [s.id]: {
                          ...(parcelDims[s.id] ?? {}),
                          [field]: e.target.value
                            .replace(/[^\d]/g, ''),
                        },
                      })} />
                  </label>
                );
              })}
              <button type="button"
                disabled={busy === `parcel-dims-${s.id}`}
                onClick={() => void act(`parcel-dims-${s.id}`, () => api(
                  `seller/suborders/${s.id}/parcel-dimensions`,
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      weightGrams: Number(
                        parcelDims[s.id]?.weightGrams
                        ?? s.parcelWeightGrams ?? 0),
                      lengthCm: Number(
                        parcelDims[s.id]?.lengthCm
                        ?? s.parcelLengthCm ?? 0),
                      widthCm: Number(
                        parcelDims[s.id]?.widthCm
                        ?? s.parcelWidthCm ?? 0),
                      heightCm: Number(
                        parcelDims[s.id]?.heightCm
                        ?? s.parcelHeightCm ?? 0),
                    }),
                  },
                ))}>{tt('seller.parcelDims.submit')}</button>
            </div>
          )}
          {variant === 'seller' && s.packed && (
            s.handedOver
              ? <p><b>{tt('seller.handover.done')}</b>
                  {s.handedOverAt ? ` · ${dateTime(s.handedOverAt)}` : ''}
                  {s.handedOverParcelCount != null
                    ? ` · ${tt('seller.handover.parcelCount')} ${s.handedOverParcelCount}`
                    : ''}</p>
              : <div>
                  <p><b>{tt('seller.handover.title')}</b></p>
                  <p>{tt('seller.handover.help')}</p>
                  <label style={{ display: 'block' }}>
                    {tt('seller.handover.parcelCount')}
                    <input inputMode="numeric"
                      value={parcelCount[s.id] ?? '1'}
                      onChange={(e) => setParcelCount({
                        ...parcelCount,
                        [s.id]: e.target.value.replace(/[^\d]/g, ''),
                      })} />
                  </label>
                  <button type="button" disabled={busy === `handover-${s.id}`}
                    onClick={() => void act(`handover-${s.id}`, () => api(
                      `seller/suborders/${s.id}/handover`,
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          parcelCount: Number(parcelCount[s.id] ?? 1),
                        }),
                      },
                    ))}>{tt('seller.handover.submit')}</button>
                </div>
          )}
          {s.invoice
            ? <p>{tt('seller.invoices.invoice', { v0: String(s.invoice.invoiceNumber), v1: String(' ') })}{STATUS_LABEL[s.invoice.status] ?? s.invoice.status})</p>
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
                ))}>
                {tt('seller.invoices.issue-this-suborder-s-invoice')}</button>}
        </article>
      ))}

      <h3>{t('invoices.list')}</h3>
      {invoices.length === 0 && <p>{tt('seller.invoices.no-issued-invoices-yet')}</p>}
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
            && <p>{tt('seller.invoices.void-reason', { v0: String(inv.voidReason) })}</p>}
          <p>{tt('seller.app.seller')}{dataText(inv.sellerNameAr, inv.sellerNameEn) || ''} {tt('seller.invoices.customer', { v0: String(inv.customerName) })}</p>
          <p>{tt('seller.invoices.items-coupon-loyalty-delivery', { v0: String(yer(inv.itemsSubtotalYer)), v1: String(' '), v2: String(yer(inv.couponDiscountShareYer)), v3: String(' '), v4: String(yer(inv.loyaltyDiscountShareYer)), v5: String(' '), v6: String(yer(inv.deliveryFeeShareYer)), v7: String(' ') })}<b>{yer(inv.totalYer)}</b>
            {tt('seller.invoices.commission-seller-net', { v0: String(' '), v1: String(yer(inv.commissionYer)), v2: String(' '), v3: String(yer(inv.netPayableYer)) })}</p>
          <p>{tt('seller.invoices.credit-notes-balance', { v0: String(yer(inv.creditedYer)), v1: String(' '), v2: String(yer(inv.balanceYer)) })}</p>
          {inv.creditNotes.map((c) => (
            <p key={c.id}>{c.creditNoteNumber}: {yer(c.amountYer)}
              {' '}— {c.reason}
              {c.isDemo ? ` (${c.demoLabelAr})` : ''}</p>
          ))}
          <p>
            <a href={`/api/invoices/${inv.id}/export?format=json`}>
              {tt('seller.invoices.export-json')}</a>{' · '}
            <a href={`/api/invoices/${inv.id}/export?format=csv`}>
              {tt('seller.invoices.export-csv')}</a>{' · '}
            <a href={`/api/invoices/${inv.id}/export?format=html`}
              target="_blank" rel="noreferrer">
              {tt('seller.invoices.html-print-copy')}</a>
          </p>
          {variant === 'admin' && inv.status === 'issued' && (
            <div>
              <label>{tt('seller.invoices.void-reason-2')}<input value={voidReason[inv.id] ?? ''}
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
                ))}>
                {tt('seller.invoices.void-invoice')}</button>
              <label>{tt('seller.invoices.credit-note-amount-yer')}<input inputMode="numeric"
                  value={credit[inv.id]?.amount ?? ''}
                  onChange={(e) => setCredit({
                    ...credit,
                    [inv.id]: {
                      amount: e.target.value,
                      reason: credit[inv.id]?.reason ?? '',
                    },
                  })} />
              </label>
              <label>{tt('seller.invoices.credit-note-reason')}<input value={credit[inv.id]?.reason ?? ''}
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
                ))}>
                {tt('seller.invoices.issue-credit-note')}</button>
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
