'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';

import { useCallback, useEffect, useState } from 'react';
import {
  PICKUP_FEE_BEARER_LABEL, PICKUP_FEE_METHOD_LABEL, PICKUP_STATUS_LABEL,
  apiErrorMessage, canManagePickup, canOverridePickup, canSettlePickupFee,
  dateTime, validatePickupWindow, yer,
  type AdminReturn, type AdminReturnPickup, type Driver,
} from '@/lib/logic';

/**
 * إدارة استلام الإرجاعات ميدانياً (الدفعة 20): تعيين سائق بنافذة،
 * إعادة تعيين/إلغاء/جدولة، إعادة توليد رمز العميل (لا يظهر هنا)،
 * تجاوز استلام مضبوط للدعم، وتوريد/تحصيل رسم للمالية.
 * إخفاء الأزرار بحسب الصلاحية الفرعية، والفرض خادمي دائماً.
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
  `admin-pickup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export default function AdminReturnPickups({ returns, permissions, say, onChanged }: {
  returns: AdminReturn[];
  permissions?: string[];
  say: (t: string, e?: boolean) => void;
  onChanged: () => Promise<void>;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [tasks, setTasks] = useState<AdminReturnPickup[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState<Record<string, {
    driverUserId: string; from: string; to: string;
    feeMethod: string; reason: string;
  }>>({});
  const [taskReason, setTaskReason] = useState<Record<string, string>>({});
  const [reference, setReference] = useState<Record<string, string>>({});
  const canManage = canManagePickup(permissions);
  const canOverride = canOverridePickup(permissions);
  const canFinance = canSettlePickupFee(permissions);

  const load = useCallback(async () => {
    try {
      const [t, d] = await Promise.all([
        api<{ data: AdminReturnPickup[] }>('admin/return-pickups?pageSize=100'),
        canManage || !permissions || permissions.includes('delivery:read')
          ? api<{ data: Driver[] }>('admin/drivers').catch(() => ({ data: [] as Driver[] }))
          : Promise.resolve({ data: [] as Driver[] }),
      ]);
      const details = await Promise.all(t.data.map((task) =>
        api<{ data: AdminReturnPickup }>(`admin/return-pickups/${task.id}`)
          .then((r) => r.data).catch(() => task)));
      setTasks(details); setDrivers(d.data);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.return-pickups.could-not-load-return-pickup-tasks'), true);
    }
  }, [say, canManage, permissions]);
  useEffect(() => { void load(); }, [load]);

  async function act(key: string, fn: () => Promise<void>, ok: string) {
    setBusy(key);
    try { await fn(); say(ok); await load(); await onChanged(); }
    catch (e) { say(e instanceof Error ? e.message : tt('admin.return-pickups.could-not-complete-it'), true); }
    finally { setBusy(''); }
  }
  const post = (path: string, body: Record<string, unknown>) =>
    api(path, { method: 'POST', body: JSON.stringify(body) });

  const activeByReturn = new Map(
    tasks
      .filter((t) => !['rejected', 'cancelled', 'delivered_to_inspection'].includes(t.status))
      .map((t) => [t.returnId, t]),
  );
  const assignable = returns.filter(
    (r) => r.status === 'APPROVED' && !activeByReturn.has(r.id),
  );

  function assignForm(returnId: string, mode: 'assign' | 'reassign') {
    const f = form[returnId] ?? {
      driverUserId: '', from: '', to: '', feeMethod: 'cash_at_pickup', reason: '',
    };
    const set = (patch: Partial<typeof f>) =>
      setForm({ ...form, [returnId]: { ...f, ...patch } });
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
        <select aria-label={tt('admin.return-pickups.driver')} value={f.driverUserId}
          onChange={(e) => set({ driverUserId: e.target.value })}>
          <option value="">{tt('admin.return-pickups.choose-a-driver')}</option>
          {drivers.map((d) => (
            <option key={d.id} value={d.id}>
              {d.nameAr || d.phone}{d.isDemo ? tt('admin.return-pickups.demo') : ''} {tt('admin.return-pickups.active-tasks')}{d.activeTasks}
            </option>
          ))}
        </select>
        <input type="datetime-local" aria-label={tt('admin.return-pickups.window-start')} value={f.from}
          onChange={(e) => set({ from: e.target.value })} />
        <input type="datetime-local" aria-label={tt('admin.return-pickups.window-end')} value={f.to}
          onChange={(e) => set({ to: e.target.value })} />
        {mode === 'assign' && (
          <select aria-label={tt('admin.return-pickups.customer-fee-settlement')} value={f.feeMethod}
            onChange={(e) => set({ feeMethod: e.target.value })}>
            <option value="cash_at_pickup">{tt('admin.return-pickups.customer-fee-in-cash-at-pickup')}</option>
            <option value="deduct_from_refund">{tt('admin.return-pickups.customer-fee-deducted-from-the-refund')}</option>
          </select>
        )}
        <input placeholder={tt('admin.return-pickups.assignment-reason-note')} value={f.reason}
          onChange={(e) => set({ reason: e.target.value })} />
        <button
          className="btn small" disabled={busy === returnId || !canManage}
          hidden={!canManage}
          onClick={() => {
            const err = validatePickupWindow(f.from, f.to);
            if (!f.driverUserId) { say(tt('admin.return-pickups.choose-a-driver-first'), true); return; }
            if (err) { say(err, true); return; }
            void act(returnId, async () => {
              await post(
                mode === 'assign'
                  ? `admin/returns/${returnId}/assign-pickup`
                  : `admin/returns/${returnId}/reassign-pickup`,
                {
                  driverUserId: f.driverUserId,
                  scheduledFrom: new Date(f.from).toISOString(),
                  scheduledTo: new Date(f.to).toISOString(),
                  ...(mode === 'assign' ? { feeSettlementMethod: f.feeMethod } : {}),
                  ...(f.reason.trim() ? { reason: f.reason.trim() } : {}),
                  idempotencyKey: newKey(),
                },
              );
            }, mode === 'assign'
              ? tt('admin.return-pickups.pickup-driver-assigned-customer-driver-and-seller-notified')
              : tt('admin.return-pickups.pickup-driver-reassigned-with-a-new-code'));
          }}
        >{mode === 'assign' ? tt('admin.return-pickups.assign-pickup-driver') : tt('admin.return-pickups.reassign-driver')}</button>
      </div>
    );
  }

  return (
    <div>
      <h3 style={{ marginTop: 20 }}>{tt('admin.return-pickups.field-return-pickups')}</h3>
      <p>
        {tt('admin.return-pickups.assign-a-driver-only-to-an-approved-return')}</p>

      {assignable.length > 0 && (
        <>
          <strong>{tt('admin.return-pickups.approved-returns-awaiting-driver-assignment')}</strong>
          {assignable.map((r) => (
            <div key={r.id} className="panel" style={{ marginBottom: 8 }}>
              {tt('admin.return-pickups.return-for-order')}{r.orderNumber} — {dataText(r.sellerNameAr, r.sellerNameEn) || r.sellerId}
              {assignForm(r.id, 'assign')}
            </div>
          ))}
        </>
      )}

      {tasks.length === 0 && <p>{tt('admin.return-pickups.no-return-pickup-tasks-yet')}</p>}
      {tasks.map((t) => (
        <div key={t.id} className="panel" style={{ marginBottom: 12 }}>
          <strong>{tt('admin.return-pickups.pickup-task-for-order')}{t.orderNumber}</strong>{' '}
          <span className="pill">{PICKUP_STATUS_LABEL[t.status] ?? t.status}</span>{' '}
          <span className="pill">{tt('admin.return-pickups.attempt')}{t.attemptNumber}</span>
          <p>
            {tt('admin.return-pickups.driver-2')}{t.driverNameAr ?? t.driverUserId} {tt('admin.return-pickups.customer')}{t.customerName}
            {' '}· {t.governorateCode} / {t.districtCode}
            {t.neighborhood ? ` / ${t.neighborhood}` : ''}
            <br />{tt('admin.return-pickups.window')}{dateTime(t.scheduledFrom)} — {dateTime(t.scheduledTo)}
            <br />{tt('admin.return-pickups.pickup-fee')}{yer(t.pickupFee.amountYer)} {tt('admin.return-pickups.on')}{' '}
            {PICKUP_FEE_BEARER_LABEL[t.pickupFee.bearer ?? ''] ?? t.pickupFee.bearer ?? tt('admin.return-pickups.not-specified')}
            {' '}({PICKUP_FEE_METHOD_LABEL[t.pickupFee.settlementMethod ?? '']
              ?? t.pickupFee.settlementMethod ?? tt('admin.return-pickups.not-specified-2')})
            {' '}{tt('admin.return-pickups.settlement-status')}{t.pickupFee.settlementStatus}
            {t.pickupFee.remainingYer > 0
              ? tt('admin.return-pickups.remaining', { v0: String(yer(t.pickupFee.remainingYer)) }) : ''}
            {t.failureReason ? <><br />{tt('admin.return-pickups.failure-reason')}{t.failureReason}</> : null}
            {t.rejectionReason ? <><br />{tt('admin.return-pickups.rejection-reason')}{t.rejectionReason}</> : null}
            {t.codeLocked ? <><br />{tt('admin.return-pickups.pickup-code-locked-after-wrong-attempts-regenerate-it')}</> : null}
          </p>
          <ul>
            {t.items.map((i) => {
              const ext = t.externalCondition?.find((e) => e.returnItemId === i.id);
              return (
                <li key={i.id}>
                  {dataText(i.productNameAr, i.productNameEn) || i.id} × {i.quantity}
                  {ext ? tt('admin.return-pickups.external-condition', { v0: String(ext.externalCondition) }) : ''}
                </li>
              );
            })}
          </ul>
          {t.evidence.map((e) => e.url ? (
            <a key={e.id} href={`/api${e.url}`} target="_blank" rel="noreferrer"
              style={{ marginInlineEnd: 8 }}>{tt('admin.return-pickups.pickup-evidence-photo')}</a>
          ) : null)}

          {!['collected', 'delivered_to_inspection', 'rejected', 'cancelled']
            .includes(t.status) && assignForm(t.returnId, 'reassign')}

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            <input
              placeholder={tt('admin.return-pickups.action-reason-required-for-cancel-override-remittance')}
              value={taskReason[t.id] ?? ''}
              onChange={(e) => setTaskReason({ ...taskReason, [t.id]: e.target.value })}
            />
            <input
              placeholder={tt('admin.return-pickups.fee-remittance-collection-reference-finance')}
              value={reference[t.id] ?? ''}
              onChange={(e) => setReference({ ...reference, [t.id]: e.target.value })}
            />
            {['assigned', 'accepted', 'on_the_way', 'arrived', 'pickup_failed']
              .includes(t.status) && (
              <>
                <button hidden={!canManage} className="btn ghost small"
                  disabled={busy === t.id}
                  onClick={() => void act(t.id, async () => {
                    await post(`admin/return-pickups/${t.id}/cancel-assignment`, {
                      reason: taskReason[t.id] ?? '',
                    });
                  }, tt('admin.return-pickups.assignment-cancelled-and-payable-freeze-released'))}
                >{tt('admin.return-pickups.cancel-assignment')}</button>
                <button hidden={!canManage} className="btn ghost small"
                  disabled={busy === t.id}
                  onClick={() => void act(t.id, async () => {
                    await post(`admin/return-pickups/${t.id}/regenerate-code`, {
                      reason: taskReason[t.id] ?? '',
                    });
                  }, tt('admin.return-pickups.customer-code-regenerated-and-the-old-one-invalidated'))}
                >{tt('admin.return-pickups.regenerate-customer-code')}</button>
              </>
            )}
            {t.status === 'pickup_failed' && (
              <button hidden={!canManage} className="btn small" disabled={busy === t.id}
                onClick={() => {
                  const f = form[t.returnId];
                  const err = f ? validatePickupWindow(f.from, f.to) : tt('admin.return-pickups.set-a-new-window');
                  if (err) { say(err, true); return; }
                  void act(t.id, async () => {
                    await post(`admin/return-pickups/${t.id}/reschedule`, {
                      scheduledFrom: new Date(f!.from).toISOString(),
                      scheduledTo: new Date(f!.to).toISOString(),
                      reason: taskReason[t.id] ?? '',
                    });
                  }, tt('admin.return-pickups.pickup-rescheduled-and-awaiting-driver-acceptance'));
                }}
              >{tt('admin.return-pickups.reschedule-with-the-window-above')}</button>
            )}
            {['accepted', 'on_the_way', 'arrived'].includes(t.status) && (
              <button hidden={!canOverride} className="btn ghost small"
                disabled={busy === t.id}
                onClick={() => void act(t.id, async () => {
                  await post(`admin/return-pickups/${t.id}/override-collect`, {
                    reason: taskReason[t.id] ?? '',
                    items: t.items.map((i) => ({
                      returnItemId: i.id,
                      quantityCollected: i.quantity,
                      externalCondition: 'other',
                      note: tt('admin.return-pickups.documented-admin-override-without-customer-code'),
                    })),
                    ...(t.pickupFee.bearer === 'customer'
                      && t.pickupFee.settlementMethod === 'cash_at_pickup'
                      && t.pickupFee.remainingYer > 0
                      ? { feeCollectedYer: t.pickupFee.remainingYer } : {}),
                    idempotencyKey: newKey(),
                  });
                }, tt('admin.return-pickups.pickup-recorded-with-documented-support-override-without-revealing'))}
              >{tt('admin.return-pickups.pickup-override-support-only')}</button>
            )}
            {t.pickupFee.settlementStatus === 'cash_collected_by_driver' && (
              <button hidden={!canFinance} className="btn small" disabled={busy === t.id}
                onClick={() => void act(t.id, async () => {
                  await post(`admin/return-pickups/${t.id}/fee-remitted`, {
                    reference: reference[t.id] ?? '',
                    reason: taskReason[t.id] ?? '',
                  });
                }, tt('admin.return-pickups.driver-remittance-of-pickup-fee-cash-recorded'))}
              >{tt('admin.return-pickups.remit-fee-cash-finance')}</button>
            )}
            {t.pickupFee.remainingYer > 0
              && ['partially_deducted', 'deduction_pending'].includes(t.pickupFee.settlementStatus)
              && ['collected', 'delivered_to_inspection'].includes(t.status) && (
              <button hidden={!canFinance} className="btn ghost small"
                disabled={busy === t.id}
                onClick={() => void act(t.id, async () => {
                  await post(`admin/returns/${t.returnId}/pickup-fee-cash`, {
                    amountYer: t.pickupFee.remainingYer,
                    reference: reference[t.id] ?? '',
                    reason: taskReason[t.id] ?? '',
                  });
                }, tt('admin.return-pickups.remaining-pickup-fee-collected-in-cash-recorded'))}
              >{tt('admin.return-pickups.collect-remaining-fee-in-cash-finance')}</button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
