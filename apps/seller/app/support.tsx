'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  SUPPORT_STATUS_LABEL, apiErrorMessage, buildSupportConversationsQuery,
  dateTime, supportWaitingLabel, validateSupportImage,
  type SupportConversation, type SupportPolicy,
} from '@/lib/logic';

/**
 * الدفعة 22: محادثات دعم دُعي إليها البائع فقط.
 * لا هاتف أو عنوان أو اسم عميل يصل إلى هذه الواجهة أبداً (خادمياً).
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

async function uploadImage(conversationId: string, file: File): Promise<string> {
  const invalid = validateSupportImage(file);
  if (invalid) throw new Error(invalid);
  const intent = await api<{ data: { attachmentId: string; uploadUrl: string } }>(
    `seller/support/conversations/${conversationId}/attachments/upload-intent`,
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
  return intent.data.attachmentId;
}

export default function SellerSupport(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [policy, setPolicy] = useState<SupportPolicy | null>(null);
  const [list, setList] = useState<SupportConversation[]>([]);
  const [detail, setDetail] = useState<SupportConversation | null>(null);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [files, setFiles] = useState<File[]>([]);

  const load = useCallback(async () => {
    setError('');
    try {
      const [p, rows] = await Promise.all([
        api<{ data: SupportPolicy }>('support/policy'),
        api<{ data: SupportConversation[] }>(
          `seller/support/conversations?${buildSupportConversationsQuery({ status, q })}`),
      ]);
      setPolicy(p.data);
      setList(rows.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.support.could-not-load-support-conversations'));
    }
  }, [status, q]);

  useEffect(() => { void load(); }, [load]);

  async function open(id: string) {
    setBusy(id);
    try {
      const r = await api<{ data: SupportConversation }>(
        `seller/support/conversations/${id}`);
      setDetail(r.data);
      await api(`seller/support/conversations/${id}/read`, {
        method: 'POST', body: '{}',
      }).catch(() => undefined);
      void load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.support.could-not-open-the-conversation'), true);
    } finally { setBusy(''); }
  }

  async function sendReply() {
    if (!detail) return;
    setBusy('reply');
    try {
      const attachmentIds: string[] = [];
      for (const file of files.slice(0, policy?.maxAttachmentsPerMessage ?? 3)) {
        attachmentIds.push(await uploadImage(detail.id, file));
      }
      await api(`seller/support/conversations/${detail.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: reply.trim(), attachmentIds }),
      });
      setReply(''); setFiles([]);
      showToast(tt('seller.support.your-reply-was-sent-in-the-support'));
      await open(detail.id);
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.support.could-not-send-the-reply'), true);
    } finally { setBusy(''); }
  }

  const isOpen = detail && !['RESOLVED', 'CLOSED'].includes(detail.status);

  return (
    <section style={{ marginTop: 22 }}>
      <h1 style={{ color: 'var(--green)' }}>{tt('seller.support.support-conversations-you-are-invited-to')}</h1>
      <p className="muted">
        {tt('seller.support.you-only-see-conversations-admin-or-the')}{policy ? tt('seller.support.seller-response-deadline-hours', { v0: String(policy.sellerResponseHours) }) : ''}
      </p>
      {error && (
        <div className="panel state" role="alert">
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => void load()}>
            {tt('seller.app.retry')}</button>
        </div>
      )}
      <div className="panel">
        <div className="filters">
          <input aria-label={tt('seller.support.search-conversations')} value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tt('seller.support.search-by-subject-text-or-order-number')} />
          <select aria-label={tt('seller.support.conversation-status')} value={status}
            onChange={(e) => setStatus(e.target.value)}>
            <option value="">{tt('seller.app.all-statuses')}</option>
            {Object.entries(SUPPORT_STATUS_LABEL).map(([v, label]) =>
              <option key={v} value={v}>{label}</option>)}
          </select>
          <button type="button" className="btn btn-ghost"
            onClick={() => void load()}>{tt('seller.support.search-refresh')}</button>
          <button type="button" className="btn btn-ghost" disabled={!!busy}
            onClick={async () => { setBusy('read-all'); try { await api('seller/support/conversations/read-all', { method: 'POST', body: '{}' }); showToast(tt('seller.support.readAllDone')); await load(); } catch (e) { showToast(e instanceof Error ? e.message : tt('seller.support.readAll'), true); } finally { setBusy(''); } }}>{tt('seller.support.readAll')}</button>
          <button type="button" className="btn btn-ghost" disabled={!!busy}
            onClick={async () => { setBusy('unread-all'); try { await api('seller/support/conversations/unread-all', { method: 'POST', body: '{}' }); showToast(tt('seller.support.unreadAllDone')); await load(); } catch (e) { showToast(e instanceof Error ? e.message : tt('seller.support.unreadAll'), true); } finally { setBusy(''); } }}>{tt('seller.support.unreadAll')}</button>
        </div>
        <p className="muted">{tt('seller.support.readAllNote')}</p>
        <p className="muted">{tt('seller.support.unreadAllNote')}</p>
        {list.length === 0 && !error && (
          <p className="muted">{tt('seller.support.no-invited-support-conversations-yet')}</p>
        )}
        {list.map((c) => (
          <div key={c.id} className="spread" style={{ marginTop: 10 }}>
            <span>
              <strong>{c.subject}</strong>{' '}
              <span className="tag">{supportWaitingLabel(c)}</span>
              {c.orderNumber && <span className="muted"> {tt('seller.support.order', { v0: String(c.orderNumber) })}</span>}
              {c.unreadCount > 0 && <span className="badge">{c.unreadCount}</span>}
              <div className="muted small">{dateTime(c.lastMessageAt ?? c.createdAt)}</div>
            </span>
            <button type="button" className="btn btn-ghost btn-sm"
              disabled={busy === c.id} onClick={() => void open(c.id)}>
              {tt('seller.support.open-the-conversation')}</button>
          </div>
        ))}
      </div>

      {detail && (
        <div className="panel" aria-label={tt('seller.support.support-conversation-details')}>
          <h2>{detail.subject}</h2>
          <p className="muted">
            {supportWaitingLabel(detail)}
            {detail.orderNumber ? tt('seller.support.order-2', { v0: String(detail.orderNumber) }) : tt('seller.support.general-conversation')}
            {detail.responseDueAt && isOpen
              ? tt('seller.support.response-deadline', { v0: String(dateTime(detail.responseDueAt)) }) : ''}
          </p>
          {detail.order && detail.order.items.length > 0 && (
            <p className="muted">
              {tt('seller.support.your-products-in-the-order')}{detail.order.items.map((i) =>
                `${dataText(i.productNameAr, i.productNameEn) || ''} × ${i.quantity}`).join(tt('seller.app.text'))}
            </p>
          )}
          {(detail.messages ?? []).map((m) => (
            <article key={m.id} style={{
              border: '1px solid var(--line,#ddd)', borderRadius: 12,
              padding: 12, marginBottom: 10,
            }}>
              <strong>{m.authorLabelAr}</strong>{' '}
              <span className="muted small">{dateTime(m.createdAt)}</span>
              {m.hidden
                ? <p className="muted">{tt('seller.support.this-message-was-hidden-by-admin')}</p>
                : <p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p>}
              {m.attachments.map((a) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={a.id} src={`/api${a.url}`} alt={tt('seller.support.evidence-image-in-the-support-conversation')} width={520} height={390} loading="lazy" decoding="async"
                  style={{ maxWidth: 260, width:'100%', height:'auto', aspectRatio:'4 / 3', objectFit:'cover', borderRadius: 10, display: 'block', marginTop: 8 }} />
              ))}
            </article>
          ))}
          {isOpen ? (
            <>
              <label className="field">{tt('seller.support.your-reply')}<textarea value={reply} onChange={(e) => setReply(e.target.value)}
                  rows={3} maxLength={2000} placeholder={tt('seller.support.write-your-reply-to-the-customer-and')} />
              </label>
              <label className="field">
                {tt('seller.support.evidence-images-up-to')}{policy?.maxAttachmentsPerMessage ?? 3})
                <input type="file" accept="image/jpeg,image/png,image/webp" multiple
                  onChange={(e) => setFiles([...(e.target.files ?? [])])} />
              </label>
              <button type="button" className="btn"
                disabled={!!busy || (!reply.trim() && files.length === 0)}
                onClick={() => void sendReply()}>{tt('seller.afterSales.send-reply')}</button>
            </>
          ) : (
            <p className="muted">
              {tt('seller.support.conversation-no-new-replies-on-it', { v0: String(SUPPORT_STATUS_LABEL[detail.status]) })}</p>
          )}
        </div>
      )}
    </section>
  );
}
