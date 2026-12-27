'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  DISPUTE_CATEGORY_LABEL, DISPUTE_STATUS_LABEL, INSPECTION_LABEL,
  REFUND_STATUS_LABEL, RETURN_STATUS_LABEL, apiErrorMessage, dateTime, yer,
  type AdminDispute, type AdminRefund, type AdminReturn, type AdminReview,
  type AfterSalesPolicy, type AfterSalesReport, type ReviewReport,
} from '@/lib/logic';
import AdminReturnPickups from './return-pickups';

/**
 * الدفعة 13 للإدارة: مراجعات وبلاغات، حسم منازعات، استلام وفحص
 * إرجاعات، استردادات منفصلة بفصل أشخاص، سياسة ما بعد البيع،
 * وتقرير مطابقة. كل قرار بسبب ومسؤول وتاريخ في API.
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

export default function AdminAfterSales(
  { say, permissions }: { say: (t: string, e?: boolean) => void; permissions?: string[] },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const canSupport = !permissions || permissions.includes('support:write');
  const canFinance = !permissions || permissions.includes('finance:write');
  const canPolicy = !permissions || permissions.includes('staff:manage');
  const [reviews, setReviews] = useState<AdminReview[]>([]);
  const [reports, setReports] = useState<ReviewReport[]>([]);
  const [disputes, setDisputes] = useState<AdminDispute[]>([]);
  const [returns, setReturns] = useState<AdminReturn[]>([]);
  const [refunds, setRefunds] = useState<AdminRefund[]>([]);
  const [policy, setPolicy] = useState<AfterSalesPolicy | null>(null);
  const [report, setReport] = useState<AfterSalesReport | null>(null);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [amount, setAmount] = useState<Record<string, string>>({});
  const [feeAmount, setFeeAmount] = useState<Record<string, string>>({});
  const [reference, setReference] = useState<Record<string, string>>({});
  const [inspect, setInspect] = useState<Record<string, string>>({});
  const [policyForm, setPolicyForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const [rv, rp, d, rt, rf, pol, rep] = await Promise.all([
        api<{ data: AdminReview[] }>('admin/reviews'),
        api<{ data: ReviewReport[] }>('admin/review-reports'),
        api<{ data: AdminDispute[] }>('admin/disputes'),
        api<{ data: AdminReturn[] }>('admin/returns'),
        api<{ data: AdminRefund[] }>('admin/refunds'),
        api<{ data: AfterSalesPolicy }>('after-sales/policy'),
        api<{ data: AfterSalesReport }>('admin/reports/after-sales'),
      ]);
      setReviews(rv.data); setReports(rp.data); setDisputes(d.data);
      setReturns(rt.data); setRefunds(rf.data); setPolicy(pol.data);
      setReport(rep.data);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.after-sales.could-not-load-after-sales'), true);
    }
  }, [say]);

  useEffect(() => { void load(); }, [load]);

  async function act(key: string, fn: () => Promise<void>, ok: string) {
    setBusy(key);
    try { await fn(); say(ok); await load(); }
    catch (e) { say(e instanceof Error ? e.message : tt('admin.after-sales.could-not-complete-it'), true); }
    finally { setBusy(''); }
  }

  const reasonInput = (id: string) => (
    <input
      placeholder={tt('admin.after-sales.decision-reason-required')} value={reason[id] ?? ''}
      onChange={(e) => setReason({ ...reason, [id]: e.target.value })}
    />
  );
  const post = (path: string, body: Record<string, unknown>) =>
    api(path, { method: 'POST', body: JSON.stringify(body) });

  return (
    <section>
      <div className="panel">
        <h3>{tt('admin.after-sales.after-sales-policy')}</h3>
        {policy && (
          <p>
            {tt('admin.after-sales.dispute-within')}{policy.disputeWindowDays} {tt('admin.after-sales.days-return-within')}{' '}
            {policy.returnWindowDays} {tt('admin.after-sales.days-reply-within')}{policy.sellerResponseHours}{' '}
            {tt('admin.after-sales.hours-excluded-categories')}{policy.excludedCategoryIds.join(tt('admin.after-sales.text')) || tt('admin.after-sales.none')}{' '}
            {tt('admin.after-sales.excluded-products')}{policy.excludedProductIds.join(tt('admin.after-sales.text')) || tt('admin.after-sales.none')}
          </p>
        )}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <label>{tt('admin.after-sales.dispute-window-days')}<input type="number" min={1} max={90}
              value={policyForm.dispute ?? policy?.disputeWindowDays ?? ''}
              onChange={(e) => setPolicyForm({ ...policyForm, dispute: e.target.value })} />
          </label>
          <label>{tt('admin.after-sales.return-window-days')}<input type="number" min={1} max={90}
              value={policyForm.ret ?? policy?.returnWindowDays ?? ''}
              onChange={(e) => setPolicyForm({ ...policyForm, ret: e.target.value })} />
          </label>
          <label>{tt('admin.after-sales.reply-window-hours')}<input type="number" min={1} max={720}
              value={policyForm.hours ?? policy?.sellerResponseHours ?? ''}
              onChange={(e) => setPolicyForm({ ...policyForm, hours: e.target.value })} />
          </label>
          <label>{tt('admin.after-sales.excluded-products-ids-separated-by-commas')}<input value={policyForm.excludedProducts ?? policy?.excludedProductIds.join(',') ?? ''}
              onChange={(e) => setPolicyForm({ ...policyForm, excludedProducts: e.target.value })} />
          </label>
          <label>{tt('admin.after-sales.excluded-categories-ids-separated-by-commas')}<input value={policyForm.excludedCategories ?? policy?.excludedCategoryIds.join(',') ?? ''}
              onChange={(e) => setPolicyForm({ ...policyForm, excludedCategories: e.target.value })} />
          </label>
          {reasonInput('policy')}
          <button hidden={!canPolicy} className="btn small" disabled={busy === 'policy'}
            onClick={() => void act('policy', async () => {
              await api('admin/after-sales/policy', {
                method: 'PATCH',
                body: JSON.stringify({
                  disputeWindowDays: Number(policyForm.dispute ?? policy?.disputeWindowDays),
                  returnWindowDays: Number(policyForm.ret ?? policy?.returnWindowDays),
                  sellerResponseHours: Number(policyForm.hours ?? policy?.sellerResponseHours),
                  excludedProductIds: (policyForm.excludedProducts
                    ?? policy?.excludedProductIds.join(',') ?? '')
                    .split(',').map((x) => x.trim()).filter(Boolean),
                  excludedCategoryIds: (policyForm.excludedCategories
                    ?? policy?.excludedCategoryIds.join(',') ?? '')
                    .split(',').map((x) => x.trim()).filter(Boolean),
                  reason: reason.policy ?? '',
                }),
              });
            }, tt('admin.after-sales.after-sales-policy-updated-with-audit'))}
          >{tt('admin.after-sales.save-policy')}</button>
        </div>
        {report && (
          <p>
            {tt('admin.after-sales.after-sales-reconciliation')}{' '}
            {Object.values(report.reconciliation).every(Boolean)
              ? tt('admin.after-sales.all-checks-sound') : tt('admin.after-sales.there-is-a-difference-needing-investigation')}{' '}
            {tt('admin.after-sales.frozen-for-disputes')}{yer(report.totals.frozenPayablesYer ?? 0)} {tt('admin.after-sales.executed-refunds')}{yer(report.totals.refundExecutedYer ?? 0)} {tt('admin.after-sales.units-returned-to-stock')}{report.totals.restockedUnits ?? 0}
          </p>
        )}
      </div>

      <h3 style={{ marginTop: 20 }}>{tt('admin.after-sales.review-reports')}</h3>
      {reports.filter((r) => r.status === 'open').length === 0 && <p>{tt('admin.after-sales.no-open-reports')}</p>}
      {reports.filter((r) => r.status === 'open').map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 8 }}>
          <strong>{r.category === 'abusive' ? tt('admin.after-sales.abusive') : r.category === 'fake' ? tt('admin.after-sales.fake') : tt('admin.after-sales.other')}</strong>
          {' '}— {r.details} <span className="pill">{dateTime(r.createdAt)}</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {reasonInput(r.id)}
            <button hidden={!canSupport} className="btn small" disabled={busy === r.id}
              onClick={() => void act(r.id, async () => {
                await post(`admin/review-reports/${r.id}/action`, { reason: reason[r.id] ?? '' });
              }, tt('admin.after-sales.report-decided-and-review-hidden'))}
            >{tt('admin.after-sales.hide-review')}</button>
            <button hidden={!canSupport} className="btn ghost small" disabled={busy === r.id}
              onClick={() => void act(r.id, async () => {
                await post(`admin/review-reports/${r.id}/dismiss`, { reason: reason[r.id] ?? '' });
              }, tt('admin.after-sales.report-rejected-and-review-kept'))}
            >{tt('admin.after-sales.reject-report')}</button>
          </div>
        </div>
      ))}

      <h3 style={{ marginTop: 20 }}>{tt('admin.after-sales.reviews')}</h3>
      <p className="muted">{tt('admin.after-sales.sellerReplyNote')}</p>
      {reviews.length === 0 && <p>{tt('admin.after-sales.no-reviews')}</p>}
      {reviews.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 8 }}>
          <strong>{dataText(r.productNameAr, r.productNameEn) || r.productId}</strong> — {r.rating} {tt('admin.after-sales.stars')}{' '}
          <span className="pill">{r.status === 'published' ? tt('admin.after-sales.published') : tt('admin.after-sales.hidden')}</span>
          {r.comment && <p>{r.comment}</p>}
          {r.sellerReply && <p className="muted"><strong>{tt('admin.after-sales.sellerReply')}:</strong> {r.sellerReply.text}</p>}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {reasonInput(r.id)}
            {r.status === 'published' ? (
              <button hidden={!canSupport} className="btn ghost small" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await post(`admin/reviews/${r.id}/hide`, { reason: reason[r.id] ?? '' });
                }, tt('admin.after-sales.review-hidden-with-audit'))}
              >{tt('admin.after-sales.hide')}</button>
            ) : (
              <button hidden={!canSupport} className="btn small" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await post(`admin/reviews/${r.id}/restore`, { reason: reason[r.id] ?? '' });
                }, tt('admin.after-sales.review-restored-with-audit'))}
              >{tt('admin.after-sales.restore')}</button>
            )}
          </div>
        </div>
      ))}

      <h3 style={{ marginTop: 20 }}>{tt('admin.after-sales.disputes')}</h3>
      {disputes.length === 0 && <p>{tt('admin.after-sales.no-disputes')}</p>}
      {disputes.map((d) => (
        <div key={d.id} className="panel" style={{ marginBottom: 12 }}>
          <strong>
            {DISPUTE_CATEGORY_LABEL[d.category] ?? d.category} {tt('admin.after-sales.order')}{d.orderNumber}
          </strong>{' '}
          <span className="pill">{DISPUTE_STATUS_LABEL[d.status] ?? d.status}</span>
          {d.responseOverdue && <span className="pill">{tt('admin.after-sales.response-deadline-exceeded')}</span>}
          <p>
            {dataText(d.sellerNameAr, d.sellerNameEn) || d.sellerId} · {d.customerName ?? tt('admin.after-sales.customer')}
            {d.customerPhone ? ` · ${d.customerPhone}` : ''} · {d.reason} — {d.description}
          </p>
          <p>
            {tt('admin.after-sales.frozen-from-the-seller-s-payable')}{yer(d.frozenYer)}
            {(d.paidAtRiskYer ?? 0) > 0 ? tt('admin.after-sales.paid-at-risk-of-debt', { v0: String(yer(d.paidAtRiskYer ?? 0)) }) : ''}
          </p>
          {(d.evidence ?? []).map((e) => e.url ? (
            <a key={e.id} href={`/api${e.url}`} target="_blank" rel="noreferrer"
              style={{ marginInlineEnd: 8 }}>{tt('admin.after-sales.evidence-image')}{e.uploaderRole})</a>
          ) : null)}
          {!['RESOLVED', 'REJECTED', 'CLOSED'].includes(d.status) && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
              {reasonInput(d.id)}
              <input type="number" min={0} placeholder={tt('admin.after-sales.refund-amount-on-decision-for-the-customer-optional')}
                value={amount[d.id] ?? ''}
                onChange={(e) => setAmount({ ...amount, [d.id]: e.target.value })} />
              <button hidden={!canSupport} className="btn ghost small" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await post(`admin/disputes/${d.id}/start-review`, { reason: reason[d.id] ?? '' });
                }, tt('admin.after-sales.admin-review-started'))}
              >{tt('admin.after-sales.start-review')}</button>
              <button hidden={!canSupport} className="btn ghost small" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await post(`admin/disputes/${d.id}/request-seller`, { reason: reason[d.id] ?? '' });
                }, tt('admin.after-sales.seller-reply-requested'))}
              >{tt('admin.after-sales.request-seller-reply')}</button>
              <button hidden={!canSupport} className="btn ghost small" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await post(`admin/disputes/${d.id}/request-customer`, { reason: reason[d.id] ?? '' });
                }, tt('admin.after-sales.customer-reply-requested'))}
              >{tt('admin.after-sales.request-customer-reply')}</button>
              <button hidden={!canSupport} className="btn small" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await post(`admin/disputes/${d.id}/resolve`, {
                    outcome: 'customer', reason: reason[d.id] ?? '',
                    ...(Number(amount[d.id]) > 0
                      ? { refundAmountYer: Number(amount[d.id]) } : {}),
                  });
                }, tt('admin.after-sales.decided-for-the-customer-any-refund-awaits-separate'))}
              >{tt('admin.after-sales.decide-for-customer')}</button>
              <button hidden={!canSupport} className="btn ghost small" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await post(`admin/disputes/${d.id}/resolve`, {
                    outcome: 'seller', reason: reason[d.id] ?? '',
                  });
                }, tt('admin.after-sales.decided-for-the-seller-and-freeze-released'))}
              >{tt('admin.after-sales.decide-for-seller')}</button>
              <button hidden={!canSupport} className="btn ghost small" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await post(`admin/disputes/${d.id}/reject`, { reason: reason[d.id] ?? '' });
                }, tt('admin.after-sales.dispute-rejected-and-freeze-released'))}
              >{tt('admin.after-sales.reject')}</button>
            </div>
          )}
          {(d.status === 'RESOLVED' || d.status === 'REJECTED') && (
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              {reasonInput(d.id)}
              <button hidden={!canSupport} className="btn ghost small" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await post(`admin/disputes/${d.id}/close`, { reason: reason[d.id] ?? '' });
                }, tt('admin.after-sales.dispute-closed'))}
              >{tt('admin.after-sales.close')}</button>
            </div>
          )}
        </div>
      ))}

      <h3 style={{ marginTop: 20 }}>{tt('admin.after-sales.returns')}</h3>
      {returns.length === 0 && <p>{tt('admin.after-sales.no-returns')}</p>}
      {returns.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 12 }}>
          <strong>{tt('admin.after-sales.return-for-order')}{r.orderNumber}</strong>{' '}
          <span className="pill">{RETURN_STATUS_LABEL[r.status] ?? r.status}</span>
          <p>
            {dataText(r.sellerNameAr, r.sellerNameEn) || r.sellerId} · {r.customerName ?? tt('admin.after-sales.customer')}
            {r.customerPhone ? ` · ${r.customerPhone}` : ''} · {r.description} {tt('admin.after-sales.items-value')}{yer(r.totalYer)}
          </p>
          {r.deliveryFee && <p>{dataText(r.deliveryFee.explanationAr, r.deliveryFee.explanationEn)}
            {r.deliveryFee.refundedOrPendingYer > 0
              ? tt('admin.after-sales.fee-component-in-active-refunds', { v0: String(yer(r.deliveryFee.refundedOrPendingYer)) })
              : ''}</p>}
          <ul>
            {r.items.map((i) => (
              <li key={i.id}>
                {dataText(i.productNameAr, i.productNameEn) || i.productId} × {i.quantity}
                {i.inspectionStatus
                  ? ` — ${INSPECTION_LABEL[i.inspectionStatus] ?? i.inspectionStatus}` : ''}
                {r.status === 'RECEIVED' && (
                  <select
                    aria-label={tt('admin.after-sales.inspection', { v0: String(dataText(i.productNameAr, i.productNameEn) || i.productId) })}
                    value={inspect[i.id] ?? 'restockable'}
                    onChange={(e) => setInspect({ ...inspect, [i.id]: e.target.value })}
                    style={{ marginInlineStart: 8 }}
                  >
                    {Object.entries(INSPECTION_LABEL).filter(([v]) => v !== 'mixed').map(([v, label]) => (
                      <option key={v} value={v}>{label}</option>
                    ))}
                  </select>
                )}
              </li>
            ))}
          </ul>
          {(r.evidence ?? []).map((e) => e.url ? (
            <a key={e.id} href={`/api${e.url}`} target="_blank" rel="noreferrer"
              style={{ marginInlineEnd: 8 }}>{tt('admin.after-sales.evidence-image')}{e.uploaderRole})</a>
          ) : null)}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            {reasonInput(r.id)}
            {r.status === 'REQUESTED' && (
              <>
                <button hidden={!canSupport} className="btn small" disabled={busy === r.id}
                  onClick={() => void act(r.id, async () => {
                    await post(`admin/returns/${r.id}/approve`, { reason: reason[r.id] ?? '' });
                  }, tt('admin.after-sales.return-accepted-no-money-returned-yet'))}
                >{tt('admin.after-sales.accept')}</button>
                <button hidden={!canSupport} className="btn ghost small" disabled={busy === r.id}
                  onClick={() => void act(r.id, async () => {
                    await post(`admin/returns/${r.id}/reject`, { reason: reason[r.id] ?? '' });
                  }, tt('admin.after-sales.return-rejected'))}
                >{tt('admin.after-sales.reject')}</button>
              </>
            )}
            {r.status === 'APPROVED' && (
              <button hidden={!canSupport} className="btn small" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await post(`admin/returns/${r.id}/pickup-pending`, { reason: reason[r.id] ?? '' });
                }, tt('admin.after-sales.awaiting-return-receipt'))}
              >{tt('admin.after-sales.awaiting-receipt')}</button>
            )}
            {(r.status === 'APPROVED' || r.status === 'PICKUP_PENDING' || r.status === 'PICKED_UP') && (
              <button hidden={!canSupport} className="btn small" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await post(`admin/returns/${r.id}/received`, { reason: reason[r.id] ?? '' });
                }, tt('admin.after-sales.actual-receipt-recorded-no-stock-before-inspection'))}
              >{tt('admin.after-sales.record-actual-receipt')}</button>
            )}
            {r.status === 'RECEIVED' && (
              <button hidden={!canSupport} className="btn small" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await post(`admin/returns/${r.id}/inspect`, {
                    reason: reason[r.id] ?? '',
                    items: r.items.map((i) => ({
                      returnItemId: i.id,
                      outcome: inspect[i.id] ?? 'restockable',
                      receivedQuantity: i.quantity,
                    })),
                  });
                }, tt('admin.after-sales.inspection-recorded-restockable-returned-to-stock-once-damaged'))}
              >{tt('admin.after-sales.record-inspection')}</button>
            )}
            {r.status === 'INSPECTED' && (
              <>
                <input type="number" min={0} placeholder={tt('admin.after-sales.items-refund-amount')}
                  value={amount[r.id] ?? String(r.totalYer)}
                  onChange={(e) => setAmount({ ...amount, [r.id]: e.target.value })} />
                <input type="number" min={0}
                  placeholder={r.deliveryFee?.bearer === 'customer'
                    ? tt('admin.after-sales.delivery-fee-on-the-customer-not-refunded')
                    : tt('admin.after-sales.delivery-fee-refund-component')}
                  disabled={r.deliveryFee?.bearer === 'customer'}
                  value={feeAmount[r.id] ?? ''}
                  onChange={(e) => setFeeAmount({ ...feeAmount, [r.id]: e.target.value })} />
                <button hidden={!canSupport} className="btn small" disabled={busy === r.id}
                  onClick={() => void act(r.id, async () => {
                    await post(`admin/returns/${r.id}/refunds`, {
                      amountYer: Number(amount[r.id] ?? r.totalYer),
                      deliveryFeeAmountYer: Number(feeAmount[r.id] ?? 0),
                      reason: reason[r.id] ?? '',
                    });
                  }, tt('admin.after-sales.separate-refund-created-awaiting-another-admin-s-approval'))}
                >{tt('admin.after-sales.create-refund')}</button>
                <button hidden={!canSupport} className="btn ghost small" disabled={busy === r.id}
                  onClick={() => void act(r.id, async () => {
                    await post(`admin/returns/${r.id}/complete`, { reason: reason[r.id] ?? '' });
                  }, tt('admin.after-sales.return-completed-with-no-active-refund'))}
                >{tt('admin.after-sales.complete-without-refund')}</button>
              </>
            )}
          </div>
        </div>
      ))}

      <AdminReturnPickups returns={returns} permissions={permissions} say={say} onChanged={load} />

      <h3 style={{ marginTop: 20 }}>{tt('admin.after-sales.separate-refunds')}</h3>
      <p>{tt('admin.after-sales.approval-does-not-mean-the-refund-was-executed')}</p>
      {refunds.length === 0 && <p>{tt('admin.after-sales.no-refunds')}</p>}
      {refunds.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 8 }}>
          <strong>{yer(r.amountYer)}</strong> {tt('admin.after-sales.order')}{r.orderNumber}{' '}
          {(r.deliveryFeeAmountYer ?? 0) > 0 && (
            <span className="pill">{tt('admin.after-sales.items')}{yer(r.itemsAmountYer ?? 0)} {tt('admin.after-sales.delivery-fee')}{yer(r.deliveryFeeAmountYer ?? 0)} {tt('admin.after-sales.borne-by')}{r.deliveryFeeBearer === 'seller' ? tt('admin.after-sales.seller') : tt('admin.after-sales.the-platform')}</span>
          )}{' '}
          <span className="pill">{REFUND_STATUS_LABEL[r.status] ?? r.status}</span>{' '}
          <span className="pill">{r.paymentMethod === 'cod' ? tt('admin.after-sales.cod-cash') : tt('admin.after-sales.manual-transfer')}</span>
          {r.status === 'EXECUTED' && (
            <p>{tt('admin.after-sales.execution-reference')}{r.executionReference ?? '—'}</p>
          )}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {reasonInput(r.id)}
            {r.status === 'PENDING_APPROVAL' && (
              <>
                <button hidden={!canFinance} className="btn small" disabled={busy === r.id}
                  onClick={() => void act(r.id, async () => {
                    await post(`admin/refunds/${r.id}/approve`, { reason: reason[r.id] ?? '' });
                  }, tt('admin.after-sales.refund-approved-and-awaiting-documented-execution'))}
                >{tt('admin.after-sales.approve')}</button>
                <button hidden={!canFinance} className="btn ghost small" disabled={busy === r.id}
                  onClick={() => void act(r.id, async () => {
                    await post(`admin/refunds/${r.id}/reject`, { reason: reason[r.id] ?? '' });
                  }, tt('admin.after-sales.refund-rejected'))}
                >{tt('admin.after-sales.reject')}</button>
              </>
            )}
            {r.status === 'APPROVED' && (
              <>
                <input
                  placeholder={r.paymentMethod === 'cod'
                    ? tt('admin.after-sales.cash-handover-reference-acknowledgement') : tt('admin.after-sales.refund-transfer-reference')}
                  value={reference[r.id] ?? ''}
                  onChange={(e) => setReference({ ...reference, [r.id]: e.target.value })}
                />
                <button hidden={!canFinance} className="btn small" disabled={busy === r.id}
                  onClick={() => void act(r.id, async () => {
                    await post(`admin/refunds/${r.id}/execute`, {
                      reason: reason[r.id] ?? '',
                      executionMethod: r.paymentMethod === 'cod' ? 'cash' : 'transfer',
                      executionReference: reference[r.id] ?? '',
                    });
                  }, tt('admin.after-sales.refund-execution-recorded-with-responsible-person-date-and'))}
                >{tt('admin.after-sales.record-refund-execution')}</button>
              </>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
