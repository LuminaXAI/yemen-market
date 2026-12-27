'use client';
import { tt, dataText } from '@/lib/i18n';
import { useLanguage } from './language-client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CONDITION_LABEL, HANDOVER_LABEL, PICKUP_LABEL, apiErrorMessage, dateTime,
  pickupActions, pickupCashToCollect, pickupCollectPayload, validatePickupCollect, validateReason, yer,
  type ExternalCondition, type ReturnPickupTask,
} from '@/lib/logic';

/**
 * استلام الإرجاعات ميدانياً (الدفعة 20): قسم منفصل عن شحنات التوصيل.
 * خصوصية العميل مقلّصة قبل القبول وبعد الانتهاء خادمياً، ورمز
 * الاستلام عند العميل وحده لا يظهر هنا أبداً.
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
const newKey = () =>
  `pickup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export default function ReturnPickups(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
  const [tasks, setTasks] = useState<ReturnPickupTask[]>([]);
  const [detail, setDetail] = useState<ReturnPickupTask | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ data: ReturnPickupTask[] }>('driver/return-pickups?pageSize=100');
      setTasks(r.data);
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('driver.returns.could-not-load-pickup-tasks'), true);
    }
  }, [showToast]);
  useEffect(() => { void load(); }, [load]);

  const selected = detail && detail.id === selectedId
    ? detail
    : tasks.find((t) => t.id === selectedId) ?? null;
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let live = true;
    api<{ data: ReturnPickupTask }>(`driver/return-pickups/${selectedId}`)
      .then((r) => { if (live) setDetail(r.data); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [selectedId, tasks]);

  async function act(fn: () => Promise<void>, ok: string) {
    setBusy(true);
    try { await fn(); showToast(ok); await load(); }
    catch (e) {
      showToast(e instanceof Error ? e.message : tt('driver.returns.could-not-complete-it'), true);
      await load();
    } finally { setBusy(false); }
  }
  const post = (path: string, body?: unknown, ok = tt('driver.returns.done-successfully')) =>
    act(async () => {
      await api(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
    }, ok);

  if (selected) {
    return (
      <PickupDetail
        t={selected} busy={busy}
        onBack={() => setSelectedId(null)}
        post={post} act={act} showToast={showToast}
      />
    );
  }
  return (
    <>
      <section className="hero">
        <h1>{tt('driver.returns.picking-up-returns-from-customers')}</h1>
        <p>{tt('driver.returns.pickup-tasks-are-separate-from-order-delivery')}</p>
      </section>
      {tasks.length === 0 ? (
        <div className="state"><div className="big">↩️</div>{tt('driver.returns.no-return-pickup-tasks-assigned-to-you')}</div>
      ) : (
        <section className="grid">
          {tasks.map((t) => (
            <article className="card" key={t.id}>
              <div className="spread">
                <span className="order-num">{t.orderNumber}</span>
                <span className="status status-order">{PICKUP_LABEL[t.status]}</span>
              </div>
              <span>{t.customerName} — <span dir="ltr">{t.customerPhone}</span></span>
              <span className="muted">
                {t.governorateCode} / {t.districtCode}
                {t.neighborhood ? ` / ${t.neighborhood}` : ''}
              </span>
              <span className="muted">{tt('driver.returns.scheduled')} {dateTime(t.scheduledFrom)} — {dateTime(t.scheduledTo)}
              </span>
              <span className="muted">
                {t.items.length} {tt('driver.returns.return-items-attempt')} {t.attemptNumber}
              </span>
              {pickupCashToCollect(t) > 0 && (
                <span className="price">{tt('driver.returns.collect-pickup-fee-in-cash')} {yer(pickupCashToCollect(t))}
                </span>
              )}
              <div className="card-actions">
                <button className="btn btn-sm" onClick={() => setSelectedId(t.id)}>{tt('driver.returns.open-pickup-task')}</button>
              </div>
            </article>
          ))}
        </section>
      )}
    </>
  );
}

function PickupDetail({ t, busy, onBack, post, act, showToast }: {
  t: ReturnPickupTask; busy: boolean; onBack: () => void;
  post: (path: string, body?: unknown, ok?: string) => Promise<void>;
  act: (fn: () => Promise<void>, ok: string) => Promise<void>;
  showToast: (m: string, e?: boolean) => void;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [feeCollected, setFeeCollected] = useState(false);
  const [handoverTarget, setHandoverTarget] = useState('seller');
  const [handoverNote, setHandoverNote] = useState('');
  const [conditions, setConditions] = useState<
    Record<string, { condition: ExternalCondition; note: string }>
  >({});
  const collectKey = useRef(newKey());
  const actions = pickupActions(t);

  async function upload(file: File) {
    const intent = await api<{ data: { uploadUrl: string } }>(
      `driver/return-pickups/${t.id}/evidence/upload-intent`,
      {
        method: 'POST',
        body: JSON.stringify({
          declaredSizeBytes: file.size, declaredMimeType: file.type,
        }),
      },
    );
    const r = await fetch(`/api${intent.data.uploadUrl}`, {
      method: 'PUT', headers: { 'content-type': file.type }, body: file,
    });
    if (!r.ok) throw new Error(apiErrorMessage(await r.json().catch(() => ({}))));
  }

  return (
    <section className="panel">
      <div className="spread">
        <h2>{tt('driver.returns.return-pickup')}<span className="order-num">{t.orderNumber}</span></h2>
        <button className="btn btn-ghost btn-sm" onClick={onBack}>{tt('driver.returns.back-to-tasks')}</button>
      </div>
      <p>
        <span className="status status-order">{PICKUP_LABEL[t.status]}</span>{' '}
        <span className="muted">{tt('driver.returns.attempt')} {t.attemptNumber} {tt('driver.returns.return-reason')} {t.reasonCategory}</span>
      </p>
      <p className="muted">{tt('driver.returns.pickup-window')} {dateTime(t.scheduledFrom)} — {dateTime(t.scheduledTo)}
      </p>
      {t.rejectionReason && <p className="suspend-reason">{tt('driver.returns.your-rejection-reason')} {t.rejectionReason}</p>}
      {t.failureReason && <p className="suspend-reason">{tt('driver.returns.failure-reason')} {t.failureReason}</p>}

      <h3>{tt('driver.returns.customer-and-address')}</h3>
      {t.contactRevealed ? (
        <>
          <p>{t.customerName} — <a dir="ltr" href={`tel:${t.customerPhone}`}>{t.customerPhone}</a></p>
          <p>{t.address ?? `${t.street ?? ''}${t.landmark ? ` — ${t.landmark}` : ''}`}</p>
          {t.notes && <p className="muted">{tt('driver.returns.notes')} {t.notes}</p>}
        </>
      ) : (
        <p className="muted">
          {t.customerName} — <span dir="ltr">{t.customerPhone}</span> ·{' '}
          {t.governorateCode} / {t.districtCode}
          {t.neighborhood ? ` / ${t.neighborhood}` : ''}
          <br />{tt('driver.returns.contact-details-and-the-detailed-address-appear')}</p>
      )}

      <h3>{tt('driver.returns.return-items')}</h3>
      {t.items.map((i) => (
        <div className="line" key={i.id}>
          <span>
            {dataText(i.productNameAr, i.productNameEn) || i.id}
            {dataText(i.variantNameAr, i.variantNameEn) ? ` — ${dataText(i.variantNameAr, i.variantNameEn)}` : ''}
{(() => {
              const ext = t.externalCondition?.find((e) => e.returnItemId === i.id);
              return ext ? <><br /><span className="muted">{tt('driver.returns.external-condition')} {CONDITION_LABEL[ext.externalCondition]}
                  {ext.note ? ` · ${ext.note}` : ''}
                </span></> : null;
            })()}
          </span>
          <b>× {i.quantity}</b>
        </div>
      ))}

      <h3>{tt('driver.returns.pickup-fee')}</h3>
      {t.pickupFee.amountYer === 0 ? (
        <p className="stock-ok">{tt('driver.returns.no-pickup-fee-on-this-return-free')}</p>
      ) : pickupCashToCollect(t) > 0 ? (
        <p>{tt('driver.returns.due-from-the-customer-in-cash-at')}<b>{yer(pickupCashToCollect(t))}</b>
          {' '}{tt('driver.returns.hand-it-to-admin-afterwards-and-finance')}</p>
      ) : (
        <p className="muted">{tt('driver.returns.pickup-fee')} {yer(t.pickupFee.amountYer)} {tt('driver.returns.is-not-collected-from-you-in-cash')}{t.pickupFee.bearer === 'seller' ? tt('driver.returns.on-the-seller')
            : t.pickupFee.bearer === 'platform' ? tt('driver.returns.on-the-platform')
              : tt('driver.returns.deducted-from-the-customer-refund')}).
        </p>
      )}

      {actions.includes('accept') && (
        <>
          <h3>{tt('driver.returns.accept-or-reject-the-task')}</h3>
          <div className="row">
            <button className="btn" disabled={busy}
              onClick={() => void post(`driver/return-pickups/${t.id}/accept`, undefined, tt('driver.returns.accepted-the-pickup-task'))}>{tt('driver.returns.accept-pickup-task')}</button>
          </div>
          <label className="field">{tt('driver.returns.rejection-reason-required-frees-reassignment-to-another')}<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
          </label>
          <button className="btn btn-danger" disabled={busy}
            onClick={() => {
              const err = validateReason(reason);
              if (err) { showToast(err, true); return; }
              void post(`driver/return-pickups/${t.id}/reject`, { reason: reason.trim() }, tt('driver.returns.rejected-the-task-with-a-documented-reason'));
            }}>{tt('driver.returns.reject-with-reason')}</button>
        </>
      )}

      {actions.includes('on-the-way') && (
        <button className="btn" disabled={busy}
          onClick={() => void post(`driver/return-pickups/${t.id}/on-the-way`, undefined, tt('driver.returns.you-are-on-your-way-to-the'))}>{tt('driver.returns.on-your-way-to-the-customer')}</button>
      )}
      {actions.includes('arrived') && (
        <button className="btn" disabled={busy}
          onClick={() => void post(`driver/return-pickups/${t.id}/arrived`, undefined, tt('driver.returns.your-arrival-at-the-customer-was-recorded'))}>{tt('driver.returns.arrived-at-customer')}</button>
      )}

      {t.status === 'arrived' && (
        <>
          <h3>{tt('driver.returns.pickup-evidence-photos-private-signed-links-only')}</h3>
          <p className="muted">{tt('driver.returns.photograph-the-items-as-you-received-them')}</p>
          {t.evidence.map((e) => (
            <div className="line" key={e.id}>
              <span>{tt('driver.returns.checked-evidence-photo')}{e.uploaderRole ?? tt('driver.returns.driver')})</span>
              {e.url && (
                <a className="btn btn-ghost btn-sm" href={`/api${e.url}`}
                  target="_blank" rel="noreferrer">{tt('driver.returns.view')}</a>
              )}
            </div>
          ))}
          <label className="field">{tt('driver.returns.upload-evidence-photo')}<input type="file" accept="image/*" disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void act(() => upload(f), tt('driver.returns.evidence-photo-uploaded-and-checked'));
              }} />
          </label>

          <h3>{tt('driver.returns.external-condition-of-each-item')}</h3>
          {t.items.map((i) => (
            <div className="form-grid" key={i.id}>
              <label className="field">{dataText(i.productNameAr, i.productNameEn) || i.id} × {i.quantity}
                <select
                  value={conditions[i.id]?.condition ?? ''}
                  onChange={(e) => setConditions((c) => ({
                    ...c,
                    [i.id]: {
                      condition: e.target.value as ExternalCondition,
                      note: c[i.id]?.note ?? '',
                    },
                  }))}>
                  <option value="">{tt('driver.returns.choose-the-external-condition')}</option>
                  {(Object.keys(CONDITION_LABEL) as ExternalCondition[]).map((k) => (
                    <option key={k} value={k}>{CONDITION_LABEL[k]}</option>
                  ))}
                </select>
              </label>
              <label className="field">{tt('driver.returns.note-required-for-damage-missing-other')}<input
                  value={conditions[i.id]?.note ?? ''}
                  onChange={(e) => setConditions((c) => ({
                    ...c,
                    [i.id]: {
                      condition: c[i.id]?.condition ?? 'sealed',
                      note: e.target.value,
                    },
                  }))} />
              </label>
            </div>
          ))}

          {pickupCashToCollect(t) > 0 && (
            <label className="field">
              <input type="checkbox" checked={feeCollected}
                onChange={(e) => setFeeCollected(e.target.checked)} />{' '} {tt('driver.returns.i-collected-the-full-pickup-fee-in')}{yer(pickupCashToCollect(t))})
            </label>
          )}

          <h3>{tt('driver.returns.pickup-proof-with-the-customer-code')}</h3>
          <p className="muted">{tt('driver.returns.ask-the-customer-for-the-pickup-code')}</p>
          <label className="field">{tt('driver.returns.pickup-code-6-digits')}<input inputMode="numeric" dir="ltr" maxLength={6} value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
          <button className="btn" disabled={busy}
            onClick={() => {
              const input = { code, conditions, feeCollected };
              const err = validatePickupCollect(t, input);
              if (err) { showToast(err, true); return; }
              void act(async () => {
                await api(`driver/return-pickups/${t.id}/collect`, {
                  method: 'POST',
                  body: JSON.stringify(pickupCollectPayload(t, input, collectKey.current)),
                });
                collectKey.current = newKey();
              }, tt('driver.returns.collected-the-return-from-the-customer'));
            }}>{tt('driver.returns.confirm-pickup-with-code')}</button>
        </>
      )}

      {actions.includes('fail') && (
        <>
          <h3>{tt('driver.returns.pickup-failed')}</h3>
          <label className="field">{tt('driver.returns.failure-reason-required-admin-reschedules-or-reassigns')}<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
              placeholder={tt('driver.returns.example-customer-is-not-there-and-does')} />
          </label>
          <button className="btn btn-danger" disabled={busy}
            onClick={() => {
              const err = validateReason(reason);
              if (err) { showToast(err, true); return; }
              void post(`driver/return-pickups/${t.id}/fail`, { reason: reason.trim() }, tt('driver.returns.pickup-failure-recorded-with-a-documented-reason'));
            }}>{tt('driver.returns.record-failure')}</button>
        </>
      )}

      {actions.includes('handover') && (
        <>
          <h3>{tt('driver.returns.hand-the-return-to-inspection')}</h3>
          <div className="form-grid">
            <label className="field">{tt('driver.returns.handover-destination')}<select value={handoverTarget} onChange={(e) => setHandoverTarget(e.target.value)}>
                {(Object.keys(HANDOVER_LABEL)).map((k) => (
                  <option key={k} value={k}>{HANDOVER_LABEL[k]}</option>
                ))}
              </select>
            </label>
            <label className="field">{tt('driver.returns.handover-note-optional')}<input value={handoverNote} onChange={(e) => setHandoverNote(e.target.value)} />
            </label>
          </div>
          <button className="btn" disabled={busy}
            onClick={() => void post(
              `driver/return-pickups/${t.id}/handover`,
              { handoverType: handoverTarget, ...(handoverNote.trim() ? { handoverNote: handoverNote.trim() } : {}) },
              tt('driver.returns.handed-the-return-to-inspection'),
            )}>{tt('driver.returns.confirm-handover-to-inspection')}</button>
        </>
      )}
      {t.status === 'delivered_to_inspection' && (
        <p className="stock-ok">{tt('driver.returns.you-handed-the-return-to')} {HANDOVER_LABEL[t.handoverType ?? ''] ?? tt('driver.returns.inspection-point')}{tt('driver.returns.inspection-stock-and-refund-are-separate-later')}</p>
      )}
    </section>
  );
}
