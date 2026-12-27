'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  DISPUTE_CATEGORY_LABEL, DISPUTE_STATUS_LABEL, REFUND_STATUS_LABEL,
  RETURN_REASON_LABEL, RETURN_STATUS_LABEL, PICKUP_STATUS_LABEL,
  apiErrorMessage, dateTime, pickupFeeExplanation,
  stars, yer, type AfterSalesPolicy, type Dispute, type Order,
  type Refund, type ReturnRequest, type Review,
} from '@/lib/logic';

/** الدفعة 13: مراجعاتي ومنازعاتي وإرجاعاتي واسترداداتي — بيانات حية من API. */
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

async function uploadEvidence(
  kind: 'disputes' | 'returns', caseId: string, file: File,
): Promise<void> {
  const intent = await api<{ data: { uploadUrl: string } }>(
    `${kind}/${caseId}/evidence/upload-intent`,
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

export default function AfterSalesView(
  { orders, showToast }:
  { orders: Order[]; showToast: (m: string, e?: boolean) => void },
) {
  const [policy, setPolicy] = useState<AfterSalesPolicy | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [disputes, setDisputes] = useState<Dispute[]>([]);
  const [returns, setReturns] = useState<ReturnRequest[]>([]);
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [busy, setBusy] = useState('');
  const [rating, setRating] = useState<Record<string, number>>({});
  const [comment, setComment] = useState<Record<string, string>>({});
  const [caseForm, setCaseForm] = useState<Record<string, string>>({});
  const [reply, setReply] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [p, rv, d, rt, rf] = await Promise.all([
        api<{ data: AfterSalesPolicy }>('after-sales/policy'),
        api<{ data: Review[] }>('customer/reviews'),
        api<{ data: Dispute[] }>('customer/disputes'),
        api<{ data: ReturnRequest[] }>('customer/returns'),
        api<{ data: Refund[] }>('customer/refunds'),
      ]);
      setPolicy(p.data); setReviews(rv.data); setDisputes(d.data);
      setReturns(rt.data); setRefunds(rf.data);
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('store.afterSales.could-not-load-after-sales'), true);
    }
  }, [showToast]);

  useEffect(() => { void load(); }, [load]);

  const delivered = orders.filter((o) => o.status === 'delivered');

  async function act(key: string, fn: () => Promise<void>, ok: string) {
    setBusy(key);
    try { await fn(); showToast(ok); await load(); }
    catch (e) { showToast(e instanceof Error ? e.message : tt('store.afterSales.could-not-complete-it'), true); }
    finally { setBusy(''); }
  }

  return (
    <section style={{ marginTop: 24 }}>
      <h2>{tt('store.afterSales.my-reviews-disputes-returns')}</h2>
      {policy && (
        <p className="seller">{tt('store.afterSales.after-sales-policy-dispute-within')}{' '}{policy.disputeWindowDays}{' '}{tt('store.afterSales.days-of-delivery-return-within')}{' '}{policy.returnWindowDays}{' '}{tt('store.afterSales.days-and-seller-response-within')}{' '}
          {policy.sellerResponseHours}{' '}{tt('store.afterSales.hours-accepting-a-return-does-not')}{' '}</p>
      )}

      <div className="panel" style={{ marginBottom: 12 }}>
        <p className="seller">{tt('store.afterSales.removeAllHelpfulVotesNote')}</p>
        <button
          className="btn btn-ghost btn-sm" disabled={busy === 'helpful-votes'}
          onClick={() => {
            if (!window.confirm(tt('store.afterSales.removeAllHelpfulVotesConfirm'))) return;
            void act('helpful-votes', async () => {
              await api('customer/reviews/helpful-votes', {
                method: 'DELETE', body: JSON.stringify({}),
              });
            }, tt('store.afterSales.removeAllHelpfulVotesDone'));
          }}
        >{tt('store.afterSales.removeAllHelpfulVotes')}</button>
      </div>

      <div className="panel" style={{ marginBottom: 12 }}>
        <p className="seller">{tt('store.afterSales.deleteAllMyReviewsNote')}</p>
        <button
          className="btn btn-ghost btn-sm" disabled={busy === 'delete-all-reviews'}
          onClick={() => {
            if (!window.confirm(tt('store.afterSales.deleteAllMyReviewsConfirm'))) return;
            void act('delete-all-reviews', async () => {
              await api('customer/reviews', {
                method: 'DELETE', body: JSON.stringify({}),
              });
            }, tt('store.afterSales.deleteAllMyReviewsDone'));
          }}
        >{tt('store.afterSales.deleteAllMyReviews')}</button>
      </div>

      <h3>{tt('store.afterSales.rate-your-delivered-purchases')}</h3>
      {delivered.length === 0 && <p className="seller">{tt('store.afterSales.no-delivered-orders-yet')}</p>}
      {delivered.map((o) => (
        <div key={o.id} className="panel" style={{ marginBottom: 12 }}>
          <strong>{tt('store.afterSales.order')}{' '}{o.orderNumber}</strong>
          {o.items.map((item) => {
            const k = `${o.id}:${item.productId}`;
            const mine = reviews.find(
              (r) => r.orderId === o.id && r.productId === item.productId);
            return (
              <div key={k} style={{ marginTop: 10 }}>
                <div>{dataText(item.productNameAr, item.productNameEn) || item.productId} × {item.quantity}</div>
                {mine ? (
                  <div>
                    <span aria-label={tt('store.afterSales.your-rating',{v0:String(mine.rating)})}>{stars(mine.rating)}</span>{' '}
                    {mine.comment ?? ''}{' '}
                    <span className="seller">
                      ({mine.status === 'published' ? tt('store.afterSales.published') : tt('store.afterSales.hidden-by-admin')})
                    </span>
                    {mine.status === 'published' && (
                      <span style={{ display: 'inline-flex', gap: 6, marginInlineStart: 8 }}>
                        <select
                          aria-label={tt('store.afterSales.edit-stars')}
                          value={rating[k] ?? mine.rating}
                          onChange={(e) => setRating({ ...rating, [k]: Number(e.target.value) })}
                        >
                          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}{' '}{tt('store.afterSales.stars')}</option>)}
                        </select>
                        <button
                          className="btn btn-ghost btn-sm" disabled={busy === k}
                          onClick={() => void act(k, async () => {
                            await api(`customer/reviews/${mine.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({
                                rating: rating[k] ?? mine.rating,
                                comment: comment[k] ?? mine.comment ?? '',
                              }),
                            });
                          }, tt('store.afterSales.your-review-was-updated'))}
                        >{tt('store.afterSales.edit')}</button>
                      </span>
                    )}
                    <button
                      className="btn btn-ghost btn-sm" disabled={busy === k}
                      style={{ marginInlineStart: 8 }}
                      onClick={() => {
                        if (!window.confirm(tt('store.afterSales.deleteMyReviewConfirm'))) return;
                        void act(k, async () => {
                          await api(`customer/reviews/${mine.id}`, {
                            method: 'DELETE', body: JSON.stringify({}),
                          });
                        }, tt('store.afterSales.deleteMyReviewDone'));
                      }}
                    >{tt('store.afterSales.deleteMyReview')}</button>
                    <p className="seller">{tt('store.afterSales.deleteMyReviewNote')}</p>
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                    <select
                      aria-label={tt('store.afterSales.stars-2')} value={rating[k] ?? 5}
                      onChange={(e) => setRating({ ...rating, [k]: Number(e.target.value) })}
                    >
                      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}{' '}{tt('store.afterSales.stars')}</option>)}
                    </select>
                    <input
                      placeholder={tt('store.afterSales.optional-comment')} value={comment[k] ?? ''}
                      onChange={(e) => setComment({ ...comment, [k]: e.target.value })}
                    />
                    <button
                      className="btn btn-sm" disabled={busy === k}
                      onClick={() => void act(k, async () => {
                        await api('customer/reviews', {
                          method: 'POST',
                          body: JSON.stringify({
                            orderId: o.id, productId: item.productId,
                            rating: rating[k] ?? 5,
                            ...(comment[k]?.trim() ? { comment: comment[k].trim() } : {}),
                          }),
                        });
                      }, tt('store.afterSales.your-verified-purchase-review-was-published'))}
                    >{tt('store.afterSales.publish-review')}</button>
                  </div>
                )}
              </div>
            );
          })}

          <details style={{ marginTop: 12 }}>
            <summary>{tt('store.afterSales.open-a-dispute-or-return-request')}</summary>
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              <select
                aria-label={tt('store.afterSales.seller')} value={caseForm[`${o.id}:seller`] ?? ''}
                onChange={(e) => setCaseForm({ ...caseForm, [`${o.id}:seller`]: e.target.value })}
              >
                <option value="">{tt('store.afterSales.choose-the-seller-with-the-problem')}</option>
                {[...new Map(o.items.filter((i) => i.sellerId)
                  .map((i) => [i.sellerId as string, dataText(i.sellerNameAr, i.sellerNameEn) || i.sellerId])).entries()]
                  .map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
              <select
                aria-label={tt('store.afterSales.case-type')} value={caseForm[`${o.id}:kind`] ?? 'dispute'}
                onChange={(e) => setCaseForm({ ...caseForm, [`${o.id}:kind`]: e.target.value })}
              >
                <option value="dispute">{tt('store.afterSales.dispute')}</option>
                <option value="return">{tt('store.afterSales.return-request')}</option>
              </select>
              <select
                aria-label={tt('store.afterSales.category')} value={caseForm[`${o.id}:category`] ?? 'damaged'}
                onChange={(e) => setCaseForm({ ...caseForm, [`${o.id}:category`]: e.target.value })}
              >
                {Object.entries(
                  (caseForm[`${o.id}:kind`] ?? 'dispute') === 'dispute'
                    ? DISPUTE_CATEGORY_LABEL : RETURN_REASON_LABEL,
                ).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
              <input
                placeholder={tt('store.afterSales.short-title-for-the-problem')} value={caseForm[`${o.id}:reason`] ?? ''}
                onChange={(e) => setCaseForm({ ...caseForm, [`${o.id}:reason`]: e.target.value })}
              />
              <textarea
                placeholder={tt('store.afterSales.explain-the-problem-in-detail')} value={caseForm[`${o.id}:desc`] ?? ''}
                onChange={(e) => setCaseForm({ ...caseForm, [`${o.id}:desc`]: e.target.value })}
              />
              {(caseForm[`${o.id}:kind`] ?? 'dispute') === 'return' && o.items
                .filter((i) => i.sellerId === caseForm[`${o.id}:seller`] && i.id)
                .map((item) => (
                  <label key={item.id}>
                    {dataText(item.productNameAr, item.productNameEn) || item.productId}{' '}{tt('store.afterSales.return-quantity-of')}{' '}{item.quantity})
                    <input
                      type="number" min={0} max={item.quantity}
                      value={caseForm[`${o.id}:qty:${item.id}`] ?? ''}
                      onChange={(e) => setCaseForm({
                        ...caseForm, [`${o.id}:qty:${item.id}`]: e.target.value,
                      })}
                    />
                  </label>
                ))}
              <button
                className="btn" disabled={busy === o.id}
                onClick={() => void act(o.id, async () => {
                  const sellerId = caseForm[`${o.id}:seller`];
                  if (!sellerId) throw new Error(tt('store.afterSales.choose-the-seller-first'));
                  const kind = caseForm[`${o.id}:kind`] ?? 'dispute';
                  if (kind === 'dispute') {
                    await api('customer/disputes', {
                      method: 'POST',
                      headers: { 'idempotency-key': crypto.randomUUID() },
                      body: JSON.stringify({
                        orderId: o.id, sellerId,
                        category: caseForm[`${o.id}:category`] ?? 'damaged',
                        reason: caseForm[`${o.id}:reason`] ?? '',
                        description: caseForm[`${o.id}:desc`] ?? '',
                      }),
                    });
                  } else {
                    const items = o.items
                      .filter((i) => i.sellerId === sellerId && i.id)
                      .map((i) => ({
                        orderItemId: i.id as string,
                        quantity: Number(caseForm[`${o.id}:qty:${i.id}`] ?? 0),
                      }))
                      .filter((i) => i.quantity > 0);
                    if (items.length === 0) throw new Error(tt('store.afterSales.set-at-least-one-return-quantity'));
                    await api('customer/returns', {
                      method: 'POST',
                      headers: { 'idempotency-key': crypto.randomUUID() },
                      body: JSON.stringify({
                        orderId: o.id,
                        reasonCategory: caseForm[`${o.id}:category`] ?? 'damaged',
                        description: caseForm[`${o.id}:desc`] ?? '',
                        items,
                      }),
                    });
                  }
                }, tt('store.afterSales.your-case-was-opened-follow-it'))}
              >{tt('store.afterSales.send')}</button>
            </div>
          </details>
        </div>
      ))}

      <h3>{tt('store.afterSales.my-disputes')}</h3>
      {disputes.length === 0 && <p className="seller">{tt('store.afterSales.no-disputes')}</p>}
      {disputes.map((d) => (
        <DisputeCard
          key={d.id} dispute={d} busy={busy} reply={reply[d.id] ?? ''}
          setReply={(v) => setReply({ ...reply, [d.id]: v })}
          act={act} reload={load}
        />
      ))}

      <h3>{tt('store.afterSales.my-returns')}</h3>
      {returns.length === 0 && <p className="seller">{tt('store.afterSales.no-returns')}</p>}
      {returns.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 12 }}>
          <strong>{tt('store.afterSales.return-for-order')}{' '}{r.orderNumber}</strong>{' '}
          <span className="pill">{RETURN_STATUS_LABEL[r.status] ?? r.status}</span>
          <p className="seller">
            {dataText(r.sellerNameAr, r.sellerNameEn) || ''}{' '}{tt('store.afterSales.items-value')}{' '}{yer(r.totalYer)} · {dateTime(r.createdAt)}
          </p>
          <ul>
            {r.items.map((i) => (
              <li key={i.id}>
                {dataText(i.productNameAr, i.productNameEn) || i.productId} × {i.quantity}
                {i.inspectionStatus ? tt('store.afterSales.inspection',{v0:String(i.inspectionStatus)}) : ''}
              </li>
            ))}
          </ul>
          {r.pickup && (
            <div className="panel" style={{ marginBottom: 8 }}>
              <strong>{tt('store.afterSales.return-pickup-from-you')}</strong>{' '}
              <span className="pill">
                {PICKUP_STATUS_LABEL[r.pickup.status] ?? r.pickup.status}
              </span>
              <p className="seller">{tt('store.afterSales.pickup-window')}{' '}{dateTime(r.pickup.scheduledFrom)} —{' '}
                {dateTime(r.pickup.scheduledTo)}
                {r.pickup.driverNameAr ? tt('store.afterSales.driver',{v0:String(r.pickup.driverNameAr)}) : ''}
              </p>
              <p className="seller">{pickupFeeExplanation(r.pickup.pickupFee)}</p>
              {r.pickup.pickupCode && (
                <>
                  <p>{tt('store.afterSales.your-pickup-code-give-it-to')}{' '}</p>
                  <p dir="ltr" style={{ fontSize: 28, fontWeight: 800, letterSpacing: 6 }}>
                    {r.pickup.pickupCode}
                  </p>
                  {r.pickup.codeLocked && (
                    <p className="seller">{tt('store.afterSales.the-code-was-locked-after-wrong')}{' '}</p>
                  )}
                  <button
                    className="btn btn-ghost btn-sm" disabled={busy === r.id}
                    onClick={() => void act(r.id, async () => {
                      await api(`customer/return-pickups/${r.pickup!.id}/regenerate-code`, {
                        method: 'POST',
                        body: JSON.stringify({ reason: 'أعدت توليد رمز الاستلام بنفسي' }),
                      });
                    }, tt('store.afterSales.pickup-code-regenerated-and-the-old'))}
                  >{tt('store.afterSales.regenerate-code')}</button>
                </>
              )}
            </div>
          )}
          <EvidenceRow
            evidence={r.evidence}
            onUpload={(file) => act(r.id, async () => {
              await uploadEvidence('returns', r.id, file);
            }, tt('store.afterSales.evidence-uploaded-securely'))}
          />
          {(r.status === 'REQUESTED' || r.status === 'APPROVED'
            || r.status === 'PICKUP_PENDING') && (
            <button
              className="btn btn-ghost btn-sm" disabled={busy === r.id}
              onClick={() => void act(r.id, async () => {
                await api(`customer/returns/${r.id}/cancel`, {
                  method: 'POST',
                  body: JSON.stringify({ reason: 'ألغيت طلب الإرجاع بنفسي' }),
                });
              }, tt('store.afterSales.return-request-cancelled'))}
            >{tt('store.afterSales.cancel-return')}</button>
          )}
        </div>
      ))}

      <h3>{tt('store.afterSales.my-refunds')}</h3>
      {refunds.length === 0 && <p className="seller">{tt('store.afterSales.no-refunds')}</p>}
      {refunds.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 8 }}>
          <strong>{yer(r.amountYer)}</strong>{' '}{tt('store.afterSales.order-2')}{' '}{r.orderNumber}{' '}
          <span className="pill">{REFUND_STATUS_LABEL[r.status] ?? r.status}</span>
          {r.status === 'EXECUTED' && (
            <p className="seller">{tt('store.afterSales.refund-executed')}{' '}{r.executionMethod === 'cash' ? tt('store.afterSales.in-cash') : tt('store.afterSales.by-transfer')}{' '}{tt('store.afterSales.with-reference')}{' '}
              {r.executionReference ?? '—'}
              {r.executedAt ? tt('store.afterSales.on',{v0:String(dateTime(r.executedAt))}) : ''}
            </p>
          )}
        </div>
      ))}
    </section>
  );
}

function EvidenceRow(
  { evidence, onUpload }:
  {
    evidence?: { id: string; url?: string; uploaderRole: string }[];
    onUpload: (file: File) => Promise<void>;
  },
) {
  return (
    <div style={{ margin: '8px 0' }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {(evidence ?? []).map((e) => e.url ? (
          <a key={e.id} href={`/api${e.url}`} target="_blank" rel="noreferrer">{tt('store.afterSales.evidence-image')}{e.uploaderRole})
          </a>
        ) : null)}
      </div>
      <label className="seller">{tt('store.afterSales.add-an-evidence-image-jpeg-png')}{' '}<input
          type="file" accept="image/jpeg,image/png,image/webp"
          onChange={(ev) => {
            const file = ev.target.files?.[0];
            if (file) void onUpload(file);
            ev.target.value = '';
          }}
        />
      </label>
    </div>
  );
}

function DisputeCard(
  { dispute, busy, reply, setReply, act, reload }: {
    dispute: Dispute; busy: string; reply: string;
    setReply: (v: string) => void;
    act: (k: string, fn: () => Promise<void>, ok: string) => Promise<void>;
    reload: () => Promise<void>;
  },
) {
  const [detail, setDetail] = useState<Dispute | null>(null);
  const d = detail ?? dispute;
  const open = !['RESOLVED', 'REJECTED', 'CLOSED'].includes(d.status);
  return (
    <div className="panel" style={{ marginBottom: 12 }}>
      <strong>{DISPUTE_CATEGORY_LABEL[d.category] ?? d.category}{' '}{tt('store.afterSales.order-2')}{' '}{d.orderNumber}</strong>{' '}
      <span className="pill">{DISPUTE_STATUS_LABEL[d.status] ?? d.status}</span>
      {d.responseOverdue && open && <span className="pill">{tt('store.afterSales.response-deadline-exceeded')}</span>}
      <p>{d.reason}</p>
      <p className="seller">{d.description}</p>
      {!detail && (
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => void (async () => {
            try {
              const r = await api<{ data: Dispute }>(`customer/disputes/${d.id}`);
              setDetail(r.data);
            } catch { await reload(); }
          })()}
        >{tt('store.afterSales.view-conversation-and-evidence')}</button>
      )}
      {detail && (
        <>
          <div aria-label={tt('store.afterSales.dispute-conversation')}>
            {(d.messages ?? []).map((m) => (
              <p key={m.id}>
                <strong>
                  {m.authorRole === 'customer' ? tt('store.afterSales.you')
                    : m.authorRole === 'seller' ? tt('store.afterSales.seller') : tt('common.adminFallback')}:
                </strong>{' '}{m.body}{' '}
                <span className="seller">{dateTime(m.createdAt)}</span>
              </p>
            ))}
          </div>
          <EvidenceRow
            evidence={d.evidence}
            onUpload={(file) => act(d.id, async () => {
              await uploadEvidence('disputes', d.id, file);
              const r = await api<{ data: Dispute }>(`customer/disputes/${d.id}`);
              setDetail(r.data);
            }, tt('store.afterSales.evidence-uploaded-securely'))}
          />
          {open && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input
                placeholder={tt('store.afterSales.your-reply-in-the-dispute')} value={reply}
                onChange={(e) => setReply(e.target.value)}
              />
              <button
                className="btn btn-sm" disabled={busy === d.id || !reply.trim()}
                onClick={() => void act(d.id, async () => {
                  const r = await api<{ data: Dispute }>(
                    `customer/disputes/${d.id}/messages`,
                    { method: 'POST', body: JSON.stringify({ body: reply.trim() }) },
                  );
                  setDetail(r.data); setReply('');
                }, tt('store.afterSales.your-reply-was-sent'))}
              >{tt('store.afterSales.send-reply')}</button>
              <button
                className="btn btn-ghost btn-sm" disabled={busy === d.id}
                onClick={() => void act(d.id, async () => {
                  await api(`customer/disputes/${d.id}/withdraw`, {
                    method: 'POST',
                    body: JSON.stringify({ reason: 'سحبت المنازعة بنفسي' }),
                  });
                  setDetail(null);
                }, tt('store.afterSales.dispute-withdrawn'))}
              >{tt('store.afterSales.withdraw-dispute')}</button>
            </div>
          )}
          {d.decisionReason && <p className="seller">{tt('store.afterSales.admin-decision')}{' '}{d.decisionReason}</p>}
        </>
      )}
    </div>
  );
}
