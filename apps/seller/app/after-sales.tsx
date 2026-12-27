'use client';
import { useLanguage } from './language-client';
import { formatDateTime, formatYer, tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  DISPUTE_CATEGORY_LABEL, DISPUTE_STATUS_LABEL, REFUND_STATUS_LABEL,
  RETURN_STATUS_LABEL, apiErrorMessage, stars,
  type SellerDispute, type SellerRefund, type SellerReturnDetail, type SellerReview,
} from '@/lib/logic';
import ReturnInspection from './return-inspection';

/**
 * الدفعة 13 للبائع: مراجعات منتجاته (قراءة وبلاغ فقط — لا حذف ولا
 * تعديل)، منازعاته والرد والأدلة، إرجاعاته وقبول/رفض، استرداداته.
 * لا هاتف ولا عنوان عميل في أي عرض.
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

export default function SellerAfterSales(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [reviews, setReviews] = useState<SellerReview[]>([]);
  const [disputes, setDisputes] = useState<SellerDispute[]>([]);
  const [returns, setReturns] = useState<SellerReturnDetail[]>([]);
  const [refunds, setRefunds] = useState<SellerRefund[]>([]);
  const [detail, setDetail] = useState<SellerDispute | null>(null);
  const [reply, setReply] = useState('');
  const [reason, setReason] = useState<Record<string, string>>({});
  const [reviewReplies, setReviewReplies] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [bulkReplyReason, setBulkReplyReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [rv, d, rt, rf] = await Promise.all([
        api<{ data: SellerReview[] }>('seller/reviews'),
        api<{ data: SellerDispute[] }>('seller/disputes'),
        api<{ data: SellerReturnDetail[] }>('seller/returns'),
        api<{ data: SellerRefund[] }>('seller/refunds'),
      ]);
      setReviews(rv.data); setDisputes(d.data);
      setReturns(rt.data); setRefunds(rf.data);
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.afterSales.could-not-load-after-sales'), true);
    }
  }, [showToast]);

  useEffect(() => { void load(); }, [load]);

  async function act(key: string, fn: () => Promise<void>, ok: string) {
    setBusy(key);
    try { await fn(); showToast(ok); await load(); }
    catch (e) { showToast(e instanceof Error ? e.message : tt('seller.afterSales.could-not-complete-it'), true); }
    finally { setBusy(''); }
  }

  return (
    <section>
      <h2>{tt('seller.afterSales.reviews-of-my-products')}</h2>
      <p>{tt('seller.afterSales.reviews-are-from-buyers-who-actually-received')}</p>
      <div className="panel" style={{ marginBottom: 8 }}>
        <p className="muted">{tt('seller.afterSales.deleteAllReviewRepliesNote')}</p>
        <input
          aria-label={tt('seller.afterSales.deleteAllReviewRepliesReason')}
          placeholder={tt('seller.afterSales.deleteAllReviewRepliesReason')}
          value={bulkReplyReason}
          onChange={(e) => setBulkReplyReason(e.target.value)}
        />{' '}
        <button
          className="btn btn-ghost btn-sm" disabled={busy === 'bulk-replies'}
          onClick={() => {
            if (!window.confirm(tt('seller.afterSales.deleteAllReviewRepliesConfirm'))) return;
            void act('bulk-replies', async () => {
              await api('seller/reviews/replies', {
                method: 'DELETE',
                body: JSON.stringify({ reason: bulkReplyReason.trim() }),
              });
              setBulkReplyReason('');
              setReviewReplies({});
            }, tt('seller.afterSales.deleteAllReviewRepliesDone'));
          }}
        >{tt('seller.afterSales.deleteAllReviewReplies')}</button>
      </div>
      {reviews.length === 0 && <p>{tt('seller.afterSales.no-reviews-yet')}</p>}
      {reviews.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 8 }}>
          <span aria-label={tt('seller.afterSales.of-5', { v0: String(r.rating) })}>{stars(r.rating)}</span>{' '}
          <strong>{dataText(r.productNameAr, r.productNameEn) || r.productId}</strong>{' '}
          <span className="pill">{r.status === 'published' ? tt('seller.afterSales.published') : tt('seller.afterSales.hidden')}</span>
          {r.comment && <p>{r.comment}</p>}
          {r.sellerReply && (
            <p className="muted">
              <strong>{tt('seller.afterSales.yourReply')}:</strong>{' '}
              {r.sellerReply.text}
            </p>
          )}
          {r.status === 'published' && (
            <>
              <p className="muted">{tt('seller.afterSales.reviewReplyNote')}</p>
              <textarea
                value={reviewReplies[r.id] ?? r.sellerReply?.text ?? ''}
                onChange={(e) => setReviewReplies(
                  { ...reviewReplies, [r.id]: e.target.value })}
              />
              <button
                className="btn btn-ghost btn-sm" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await api(`seller/reviews/${r.id}/reply`, {
                    method: 'PUT',
                    body: JSON.stringify({
                      replyText: (reviewReplies[r.id]
                        ?? r.sellerReply?.text ?? '').trim(),
                      expectedVersion: r.version,
                    }),
                  });
                }, tt('seller.afterSales.reviewReplySaved'))}
              >{tt(r.sellerReply
                ? 'seller.afterSales.editReviewReply'
                : 'seller.afterSales.replyToReview')}</button>
              {r.sellerReply && (
                <>
                  <p className="muted">{tt('seller.afterSales.reviewReplyDeleteNote')}</p>
                  <button
                    className="btn btn-ghost btn-sm" disabled={busy === r.id}
                    onClick={() => void act(r.id, async () => {
                      await api(`seller/reviews/${r.id}/reply`, {
                        method: 'DELETE',
                        body: JSON.stringify({ expectedVersion: r.version }),
                      });
                      setReviewReplies({ ...reviewReplies, [r.id]: '' });
                    }, tt('seller.afterSales.reviewReplyDeleted'))}
                  >{tt('seller.afterSales.deleteReviewReply')}</button>
                </>
              )}
            </>
          )}
          <button
            className="btn btn-ghost btn-sm" disabled={busy === r.id}
            onClick={() => void act(r.id, async () => {
              const details = window.prompt(tt('seller.afterSales.reason-for-reporting-this-review'));
              if (!details?.trim()) throw new Error(tt('seller.afterSales.report-cancelled'));
              await api(`reviews/${r.id}/report`, {
                method: 'POST',
                body: JSON.stringify({ category: 'fake', details: details.trim() }),
              });
            }, tt('seller.afterSales.your-report-reached-the-admin-team'))}
          >{tt('seller.afterSales.report-to-admin')}</button>
        </div>
      ))}

      <h2 style={{ marginTop: 24 }}>{tt('seller.afterSales.disputes-on-my-products')}</h2>
      {disputes.length === 0 && <p>{tt('seller.afterSales.no-disputes')}</p>}
      {disputes.map((d) => (
        <div key={d.id} className="panel" style={{ marginBottom: 12 }}>
          <strong>
            {DISPUTE_CATEGORY_LABEL[d.category] ?? d.category} {tt('seller.afterSales.order', { v0: String(d.orderNumber) })}</strong>{' '}
          <span className="pill">{DISPUTE_STATUS_LABEL[d.status] ?? d.status}</span>
          {d.responseOverdue && <span className="pill">{tt('seller.afterSales.response-deadline-exceeded')}</span>}
          <p>{d.reason} — {d.description}</p>
          <ul>
            {d.items.map((i, idx) => (
              <li key={idx}>
                {dataText(i.productNameAr, i.productNameEn) || i.productId} × {i.quantity} ({yer(i.lineTotalYer)})
              </li>
            ))}
          </ul>
          {d.frozenYer > 0 && (
            <p>{tt('seller.afterSales.frozen-from-your-earnings-for-this-dispute', { v0: String(yer(d.frozenYer)) })}</p>
          )}
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => void (async () => {
              try {
                const r = await api<{ data: SellerDispute }>(`seller/disputes/${d.id}`);
                setDetail(r.data);
              } catch (e) {
                showToast(e instanceof Error ? e.message : tt('seller.afterSales.could-not-open'), true);
              }
            })()}
          >{tt('seller.afterSales.conversation-and-evidence')}</button>
          {detail?.id === d.id && (
            <div style={{ marginTop: 10 }}>
              {(detail.messages ?? []).map((m) => (
                <p key={m.id}>
                  <strong>
                    {m.authorRole === 'seller' ? tt('seller.afterSales.you')
                      : m.authorRole === 'customer' ? tt('seller.app.customer') : tt('seller.afterSales.admin')}:
                  </strong>{' '}{m.body}
                </p>
              ))}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(detail.evidence ?? []).map((e) => e.url ? (
                  <a key={e.id} href={`/api${e.url}`} target="_blank" rel="noreferrer">
                    {tt('seller.afterSales.evidence-image', { v0: String(e.uploaderRole) })}</a>
                ) : null)}
              </div>
              <label>
                {tt('seller.afterSales.add-an-evidence-image')}<input
                  type="file" accept="image/jpeg,image/png,image/webp"
                  onChange={(ev) => {
                    const file = ev.target.files?.[0];
                    if (file) {
                      void act(d.id, async () => {
                        await uploadEvidence('disputes', d.id, file);
                        const r = await api<{ data: SellerDispute }>(
                          `seller/disputes/${d.id}`);
                        setDetail(r.data);
                      }, tt('seller.afterSales.evidence-uploaded-securely'));
                    }
                    ev.target.value = '';
                  }}
                />
              </label>
              {!['RESOLVED', 'REJECTED', 'CLOSED'].includes(detail.status) && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  <input
                    placeholder={tt('seller.afterSales.your-reply-to-the-customer')} value={reply}
                    onChange={(e) => setReply(e.target.value)}
                  />
                  <button
                    className="btn btn-sm" disabled={busy === d.id || !reply.trim()}
                    onClick={() => void act(d.id, async () => {
                      const r = await api<{ data: SellerDispute }>(
                        `seller/disputes/${d.id}/messages`,
                        { method: 'POST', body: JSON.stringify({ body: reply.trim() }) },
                      );
                      setDetail(r.data); setReply('');
                    }, tt('seller.afterSales.your-reply-was-sent'))}
                  >{tt('seller.afterSales.send-reply')}</button>
                </div>
              )}
              <p>{tt('seller.afterSales.resolving-the-dispute-is-for-admin-alone')}</p>
            </div>
          )}
        </div>
      ))}

      <h2 style={{ marginTop: 24 }}>{tt('seller.afterSales.returns-of-my-products')}</h2>
      {returns.length === 0 && <p>{tt('seller.afterSales.no-returns')}</p>}
      {returns.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 12 }}>
          <strong>{tt('seller.afterSales.return-for-order', { v0: String(r.orderNumber) })}</strong>{' '}
          <span className="pill">{RETURN_STATUS_LABEL[r.status] ?? r.status}</span>
          <p>{tt('seller.afterSales.items-value', { v0: String(r.description), v1: String(yer(r.totalYer)) })}</p>
          <ReturnInspection r={r} busy={busy} act={act} showToast={showToast} />
          {r.status === 'REQUESTED' && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input
                placeholder={tt('seller.afterSales.decision-reason-required')} value={reason[r.id] ?? ''}
                onChange={(e) => setReason({ ...reason, [r.id]: e.target.value })}
              />
              <button
                className="btn btn-sm" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await api(`seller/returns/${r.id}/approve`, {
                    method: 'POST',
                    body: JSON.stringify({ reason: reason[r.id] ?? '' }),
                  });
                }, tt('seller.afterSales.return-accepted-pickup-inspection-and-refund-are'))}
              >{tt('seller.afterSales.accept-return')}</button>
              <button
                className="btn btn-ghost btn-sm" disabled={busy === r.id}
                onClick={() => void act(r.id, async () => {
                  await api(`seller/returns/${r.id}/reject`, {
                    method: 'POST',
                    body: JSON.stringify({ reason: reason[r.id] ?? '' }),
                  });
                }, tt('seller.afterSales.return-rejected-with-a-documented-reason'))}
              >{tt('seller.afterSales.reject')}</button>
            </div>
          )}
        </div>
      ))}

      <h2 style={{ marginTop: 24 }}>{tt('seller.afterSales.refunds-on-my-products')}</h2>
      {refunds.length === 0 && <p>{tt('seller.afterSales.no-refunds')}</p>}
      {refunds.map((r) => (
        <div key={r.id} className="panel" style={{ marginBottom: 8 }}>
          <strong>{yer(r.amountYer)}</strong> {tt('seller.afterSales.order-2', { v0: String(r.orderNumber), v1: String(' ') })}<span className="pill">{REFUND_STATUS_LABEL[r.status] ?? r.status}</span>
        </div>
      ))}
    </section>
  );
}
