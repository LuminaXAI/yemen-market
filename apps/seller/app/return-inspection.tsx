'use client';
import { useLanguage } from './language-client';
import { formatDateTime, formatYer, tt, dataText } from '@/lib/i18n';

import { useEffect, useState } from 'react';
import {
  EXTERNAL_CONDITION_LABEL, INSPECTION_OUTCOME_LABEL, PICKUP_STATUS_LABEL,
  apiErrorMessage, inspectionPayload, openInspectionQuantity, validateInspection,
  type InspectionLine, type InspectionOutcome, type SellerReturnDetail,
} from '@/lib/logic';

/**
 * استلام ميداني وفحص بائع (الدفعة 20): حالة مهمة السائق، تأكيد
 * الاستلام للفحص، وفحص بعنصر وكمية وحالة مع صور أدلة وسبب.
 * لا هاتف ولا عنوان ولا رمز استلام عميل هنا أبداً.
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
const yer = (n: number) => formatYer(n);
const dateTime = (iso?: string | null) => (iso ? formatDateTime(iso) : '—');

export default function ReturnInspection({ r: listRow, busy, act, showToast }: {
  r: SellerReturnDetail;
  busy: string;
  act: (key: string, fn: () => Promise<void>, ok: string) => Promise<void>;
  showToast: (m: string, e?: boolean) => void;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [lines, setLines] = useState<Record<string, InspectionLine[]>>({});
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState<SellerReturnDetail | null>(null);
  const r = detail ?? listRow;
  useEffect(() => {
    if (!['PICKED_UP', 'RECEIVED', 'INSPECTED'].includes(listRow.status)) return;
    let live = true;
    api<{ data: SellerReturnDetail }>(`seller/returns/${listRow.id}`)
      .then((res) => { if (live) setDetail(res.data); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [listRow.id, listRow.status, listRow.updatedAt]);
  const evidenceReady = (r.evidence ?? []).length;

  function setLine(itemId: string, idx: number, patch: Partial<InspectionLine>) {
    setLines((all) => {
      const itemLines = [...(all[itemId] ?? [
        { quantity: '', outcome: 'restockable' as InspectionOutcome, note: '' },
        { quantity: '', outcome: 'damaged' as InspectionOutcome, note: '' },
      ])];
      itemLines[idx] = { ...itemLines[idx], ...patch };
      return { ...all, [itemId]: itemLines };
    });
  }

  async function upload(file: File) {
    const intent = await api<{ data: { uploadUrl: string } }>(
      `returns/${r.id}/evidence/upload-intent`,
      {
        method: 'POST',
        body: JSON.stringify({
          declaredSizeBytes: file.size, declaredMimeType: file.type,
        }),
      },
    );
    const res = await fetch(`/api${intent.data.uploadUrl}`, {
      method: 'PUT', headers: { 'content-type': file.type }, body: file,
    });
    if (!res.ok) throw new Error(apiErrorMessage(await res.json().catch(() => ({}))));
  }

  return (
    <div style={{ marginTop: 10 }}>
      {r.pickup && (
        <p>
          <strong>{tt('seller.returns.field-pickup')}</strong>{' '}
          {PICKUP_STATUS_LABEL[r.pickup.status] ?? r.pickup.status}
          {tt('seller.returns.window', { v0: String(' '), v1: String(dateTime(r.pickup.scheduledFrom)), v2: String(dateTime(r.pickup.scheduledTo)) })}{(r.pickup.externalCondition?.length ?? 0) > 0 && (
            <><br /><span>
              {tt('seller.returns.external-condition-at-pickup', { v0: String(' ') })}{r.pickup.externalCondition!
                .map((i) => EXTERNAL_CONDITION_LABEL[i.externalCondition]
                  ?? i.externalCondition)
                .join(tt('seller.app.text'))}
            </span></>
          )}
          {r.pickup.evidence.length > 0 && (
            <><br />{tt('seller.returns.driver-pickup-photos-private-signed', { v0: String(' ') })}{r.pickup.evidence.map((e) => e.url ? (
                <a key={e.id} href={`/api${e.url}`} target="_blank" rel="noreferrer"
                  style={{ marginInlineEnd: 8 }}>{tt('seller.returns.view-image')}</a>
              ) : null)}
            </>
          )}
        </p>
      )}
      {r.pickupFee && r.pickupFee.amountYer > 0 && (
        <p>
          {tt('seller.returns.pickup-fee-borne-by', { v0: String(yer(r.pickupFee.amountYer)), v1: String(' ') })}{r.pickupFee.bearer === 'seller' ? tt('seller.returns.the-seller-deducted-from-their-earnings')
            : r.pickupFee.bearer === 'platform' ? tt('seller.app.the-platform') : tt('seller.app.customer')}
          {tt('seller.returns.settlement-status', { v0: String(' '), v1: String(r.pickupFee.settlementStatus) })}</p>
      )}
      {((r.frozenYer ?? 0) > 0 || (r.paidAtRiskYer ?? 0) > 0) && (
        <p>
          {tt('seller.returns.frozen-from-your-earnings-for-this-return')}{yer(r.frozenYer ?? 0)}
          {(r.paidAtRiskYer ?? 0) > 0
            ? tt('seller.returns.already-paid-out-exposed-to-reversal', { v0: String(yer(r.paidAtRiskYer ?? 0)) }) : ''}
          {tt('seller.returns.released-or-consumed-when-the-return-refund', { v0: String(' ') })}</p>
      )}

      <ul>
        {r.items.map((i) => (
          <li key={i.id}>
            {dataText(i.productNameAr, i.productNameEn) || i.productId} × {i.quantity}
            {(i.restockableQuantity ?? 0) > 0 && tt('seller.returns.restockable-returned-to-stock', { v0: String(i.restockableQuantity) })}
            {(i.damagedQuantity ?? 0) > 0 && tt('seller.returns.damaged', { v0: String(i.damagedQuantity) })}
            {(i.missingQuantity ?? 0) > 0 && tt('seller.returns.missing', { v0: String(i.missingQuantity) })}
            {(i.needsInspectionQuantity ?? 0) > 0
              && openInspectionQuantity(i) > 0
              && tt('seller.returns.awaiting-inspection', { v0: String(openInspectionQuantity(i)) })}
          </li>
        ))}
      </ul>

      {(r.status === 'PICKED_UP' || r.status === 'RECEIVED') && (
        <button
          className="btn btn-sm" disabled={busy === r.id}
          onClick={() => void act(r.id, async () => {
            await api(`seller/returns/${r.id}/receive-for-inspection`, {
              method: 'POST',
              body: JSON.stringify({ reason: 'استلمت الإرجاع للفحص' }),
            });
          }, tt('seller.returns.you-confirmed-receiving-the-return-for-inspection'))}
        >{tt('seller.returns.confirm-i-received-the-return-for-inspection')}</button>
      )}

      {r.status === 'RECEIVED' && (
        <div style={{ marginTop: 10 }}>
          <strong>{tt('seller.returns.return-inspection-item-quantity-condition')}</strong>
          <p>
            {tt('seller.returns.only-restockable-items-return-to-stock-once')}</p>
          <label style={{ display: 'block', marginBottom: 8 }}>
            {tt('seller.returns.inspection-evidence-photo-required-before-inspection-private')}<input type="file" accept="image/*" disabled={busy === r.id}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void act(r.id, () => upload(f), tt('seller.returns.inspection-evidence-photo-uploaded-and-checked'));
              }} />
          </label>
          {(r.evidence ?? []).map((e) => (
            <span key={e.id} style={{ marginInlineEnd: 8 }}>
              {tt('seller.returns.checked-evidence-photo')}{e.url && (
                <> <a href={`/api${e.url}`} target="_blank" rel="noreferrer">{tt('seller.returns.view')}</a></>
              )}
            </span>
          ))}
          {r.items.filter((i) => openInspectionQuantity(i) > 0).map((item) => (
            <div key={item.id} style={{ marginTop: 8 }}>
              <strong>{dataText(item.productNameAr, item.productNameEn) || item.productId}</strong>
              {tt('seller.returns.open-for-inspection-of', { v0: String(' '), v1: String(openInspectionQuantity(item)), v2: String(item.quantity) })}{[0, 1].map((idx) => {
                const line = lines[item.id]?.[idx] ?? {
                  quantity: '',
                  outcome: (idx === 0 ? 'restockable' : 'damaged') as InspectionOutcome,
                  note: '',
                };
                return (
                  <div key={idx} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                    <input
                      inputMode="numeric" placeholder={tt('seller.returns.quantity')} style={{ width: 80 }}
                      value={line.quantity}
                      onChange={(e) => setLine(item.id, idx, {
                        quantity: e.target.value.replace(/[^\d]/g, ''),
                      })}
                    />
                    <select
                      value={line.outcome}
                      onChange={(e) => setLine(item.id, idx, {
                        outcome: e.target.value as InspectionOutcome,
                      })}>
                      {(Object.keys(INSPECTION_OUTCOME_LABEL) as InspectionOutcome[]).map((k) => (
                        <option key={k} value={k}>{INSPECTION_OUTCOME_LABEL[k]}</option>
                      ))}
                    </select>
                    <input
                      placeholder={tt('seller.returns.note-required-for-damaged-missing')}
                      value={line.note}
                      onChange={(e) => setLine(item.id, idx, { note: e.target.value })}
                    />
                  </div>
                );
              })}
            </div>
          ))}
          <input
            placeholder={tt('seller.returns.general-inspection-reason-note-required')} value={reason}
            onChange={(e) => setReason(e.target.value)}
            style={{ display: 'block', marginTop: 8, width: '100%' }}
          />
          <button
            className="btn btn-sm" disabled={busy === r.id} style={{ marginTop: 6 }}
            onClick={() => {
              const err = validateInspection(r, lines, reason, evidenceReady);
              if (err) { showToast(err, true); return; }
              void act(r.id, async () => {
                await api(`seller/returns/${r.id}/inspect`, {
                  method: 'POST',
                  body: JSON.stringify(inspectionPayload(r, lines, reason)),
                });
              }, tt('seller.returns.inspection-recorded-restockable-items-returned-to-stock'));
            }}
          >{tt('seller.returns.record-inspection')}</button>
        </div>
      )}
      {r.status === 'INSPECTED' && (
        <p>{tt('seller.returns.inspection-complete-any-refund-is-a-separate')}</p>
      )}
    </div>
  );
}
