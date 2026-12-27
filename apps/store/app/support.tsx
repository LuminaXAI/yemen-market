'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  SUPPORT_CATEGORY_LABEL, SUPPORT_STATUS_LABEL, apiErrorMessage,
  buildSupportConversationsQuery, dateTime, supportWaitingLabel,
  validateSupportImage, type Order, type SupportConversation,
  type SupportPolicy,
} from '@/lib/logic';

/** الدفعة 22: دعم العميل ومحادثات الطلب — بيانات حية من API عبر BFF. */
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
    `customer/support/conversations/${conversationId}/attachments/upload-intent`,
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

export default function SupportView(
  { orders, showToast }:
  { orders: Order[]; showToast: (m: string, e?: boolean) => void },
) {
  const [policy, setPolicy] = useState<SupportPolicy | null>(null);
  const [list, setList] = useState<SupportConversation[]>([]);
  const [detail, setDetail] = useState<SupportConversation | null>(null);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('general');
  const [orderId, setOrderId] = useState('');
  const [inviteSellerId, setInviteSellerId] = useState('');
  const [message, setMessage] = useState('');
  const [reply, setReply] = useState('');
  const [files, setFiles] = useState<File[]>([]);

  const orderSellers = useMemo(() => {
    const order = orders.find((o) => o.id === orderId);
    if (!order) return [];
    const seen = new Map<string, { nameAr: string; nameEn?: string | null }>();
    for (const item of order.items) {
      if (item.sellerId) seen.set(item.sellerId, { nameAr: item.sellerNameAr || item.sellerId, nameEn: item.sellerNameEn });
    }
    return [...seen.entries()].map(([id, name]) => ({ id, ...name }));
  }, [orders, orderId]);

  const load = useCallback(async () => {
    setError('');
    try {
      const [p, rows] = await Promise.all([
        api<{ data: SupportPolicy }>('support/policy'),
        api<{ data: SupportConversation[] }>(
          `customer/support/conversations?${buildSupportConversationsQuery({ status, q })}`),
      ]);
      setPolicy(p.data);
      setList(rows.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.support.could-not-load-support-conversations'));
    }
  }, [status, q]);

  useEffect(() => { void load(); }, [load]);

  async function open(id: string) {
    setBusy(id);
    try {
      const r = await api<{ data: SupportConversation }>(
        `customer/support/conversations/${id}`);
      setDetail(r.data);
      await api(`customer/support/conversations/${id}/read`, {
        method: 'POST', body: '{}',
      }).catch(() => undefined);
      void load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('store.support.could-not-open-the-conversation'), true);
    } finally { setBusy(''); }
  }

  async function act(key: string, fn: () => Promise<void>, ok: string) {
    setBusy(key);
    try { await fn(); showToast(ok); await load(); }
    catch (e) { showToast(e instanceof Error ? e.message : tt('store.afterSales.could-not-complete-it'), true); }
    finally { setBusy(''); }
  }

  const create = () => act('create', async () => {
    const r = await api<{ data: SupportConversation }>(
      'customer/support/conversations', {
        method: 'POST',
        body: JSON.stringify({
          subject: subject.trim(), category,
          ...(orderId ? { orderId } : {}),
          ...(inviteSellerId ? { inviteSellerId } : {}),
          message: message.trim(),
        }),
      });
    setSubject(''); setMessage(''); setInviteSellerId('');
    setDetail(r.data);
  }, tt('store.support.support-conversation-opened'));

  const sendReply = () => {
    if (!detail) return;
    void act('reply', async () => {
      const attachmentIds: string[] = [];
      for (const file of files.slice(0, policy?.maxAttachmentsPerMessage ?? 3)) {
        attachmentIds.push(await uploadImage(detail.id, file));
      }
      await api(`customer/support/conversations/${detail.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: reply.trim(), attachmentIds }),
      });
      setReply(''); setFiles([]);
      await open(detail.id);
    }, tt('store.support.your-message-was-sent-to-support'));
  };

  const transition = (action: 'close' | 'reopen') => {
    if (!detail) return;
    void act(action, async () => {
      await api(`customer/support/conversations/${detail.id}/${action}`, {
        method: 'POST', body: '{}',
      });
      await open(detail.id);
    }, action === 'close' ? tt('store.support.conversation-closed') : tt('store.support.conversation-reopened'));
  };

  const isOpen = detail && !['RESOLVED', 'CLOSED'].includes(detail.status);

  return (
    <section style={{ marginTop: 24 }}>
      <h2>{tt('store.support.support-order-chats')}</h2>
      {policy && (
        <p className="seller">{tt('store.support.we-usually-reply-within')}{' '}{policy.adminResponseHours}{' '}{tt('store.support.hours-you-can-invite-your-order')}{' '}</p>
      )}
      {error && <div className="panel" role="alert">{error}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>{tt('common.retry')}</button>
      </div>}

      <div className="panel">
        <h3>{tt('store.support.new-conversation')}</h3>
        <label className="field">{tt('store.support.subject')}{' '}<input value={subject} onChange={(e) => setSubject(e.target.value)}
            placeholder={tt('store.support.example-my-order-delivery-is-late')} maxLength={160} />
        </label>
        <div className="row">
          <label className="field">{tt('store.support.category')}{' '}<select value={category} onChange={(e) => setCategory(e.target.value)}>
              {Object.entries(SUPPORT_CATEGORY_LABEL).map(([v, label]) =>
                <option key={v} value={v}>{label}</option>)}
            </select>
          </label>
          <label className="field">{tt('store.support.related-order-optional')}{' '}<select value={orderId} onChange={(e) => {
              setOrderId(e.target.value); setInviteSellerId('');
              if (e.target.value) setCategory('order');
            }}>
              <option value="">{tt('store.support.general-conversation-with-no-order')}</option>
              {orders.map((o) =>
                <option key={o.id} value={o.id}>{tt('store.afterSales.order')}{' '}{o.orderNumber}</option>)}
            </select>
          </label>
          {orderSellers.length > 0 && (
            <label className="field">{tt('store.support.invite-a-seller-from-the-order')}{' '}<select value={inviteSellerId}
                onChange={(e) => setInviteSellerId(e.target.value)}>
                <option value="">{tt('store.support.no-seller-support-admin-only')}</option>
                {orderSellers.map((s) =>
                  <option key={s.id} value={s.id}>{dataText(s.nameAr, s.nameEn)}</option>)}
              </select>
            </label>
          )}
        </div>
        <label className="field">{tt('store.support.your-message')}{' '}<textarea value={message} onChange={(e) => setMessage(e.target.value)}
            rows={3} maxLength={2000} placeholder={tt('store.support.explain-the-problem-briefly')} />
        </label>
        <button type="button" className="btn" disabled={!!busy || !subject.trim() || !message.trim()}
          onClick={create}>{tt('store.support.open-the-conversation')}</button>
      </div>

      <div className="panel">
        <h3>{tt('store.support.my-conversations')}</h3>
        <div className="row">
          <input aria-label={tt('store.support.search-conversations')} value={q}
            onChange={(e) => setQ(e.target.value)} placeholder={tt('store.support.search-by-subject-text-or-order')} />
          <select aria-label={tt('store.support.conversation-status')} value={status}
            onChange={(e) => setStatus(e.target.value)}>
            <option value="">{tt('store.support.all-statuses')}</option>
            {Object.entries(SUPPORT_STATUS_LABEL).map(([v, label]) =>
              <option key={v} value={v}>{label}</option>)}
          </select>
          <button type="button" className="btn btn-ghost btn-sm"
            onClick={() => void load()}>{tt('store.support.search-refresh')}</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
            onClick={async () => { setBusy('read-all'); try { await api('customer/support/conversations/read-all', { method: 'POST', body: '{}' }); showToast(tt('store.support.readAllDone')); await load(); } catch (e) { showToast(e instanceof Error ? e.message : tt('store.support.readAll'), true); } finally { setBusy(''); } }}>{tt('store.support.readAll')}</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
            onClick={async () => { setBusy('unread-all'); try { await api('customer/support/conversations/unread-all', { method: 'POST', body: '{}' }); showToast(tt('store.support.unreadAllDone')); await load(); } catch (e) { showToast(e instanceof Error ? e.message : tt('store.support.unreadAll'), true); } finally { setBusy(''); } }}>{tt('store.support.unreadAll')}</button>
        </div>
        <p className="seller">{tt('store.support.readAllNote')}</p>
        <p className="seller">{tt('store.support.unreadAllNote')}</p>
        {list.length === 0 && !error && (
          <p className="seller">{tt('store.support.no-matching-support-conversations-open-a')}</p>
        )}
        {list.map((c) => (
          <div key={c.id} className="row" style={{ justifyContent: 'space-between', marginTop: 10 }}>
            <span>
              <strong>{c.subject}</strong>{' '}
              <span className="pill">{supportWaitingLabel(c)}</span>
              {c.orderNumber && <span className="seller">{' '}{tt('store.afterSales.order')}{' '}{c.orderNumber}</span>}
              {c.unreadCount > 0 && <span className="badge">{c.unreadCount}</span>}
              <div className="seller">{dateTime(c.lastMessageAt ?? c.createdAt)}</div>
            </span>
            <button type="button" className="btn btn-ghost btn-sm"
              disabled={busy === c.id} onClick={() => void open(c.id)}>{tt('store.support.open-the-conversation')}{' '}</button>
          </div>
        ))}
      </div>

      {detail && (
        <div className="panel" aria-label={tt('store.support.support-conversation-details')}>
          <h3>{detail.subject}</h3>
          <p className="seller">
            {supportWaitingLabel(detail)}
            {detail.orderNumber ? tt('store.loyalty.order',{v0:String(detail.orderNumber)}) : tt('store.support.general-conversation')}
            {detail.invitedSeller
              ? tt('store.support.invited-seller',{v0:String(dataText(detail.invitedSeller.nameAr, detail.invitedSeller.nameEn))}) : ''}
            {detail.responseDueAt && isOpen
              ? tt('store.support.response-deadline',{v0:String(dateTime(detail.responseDueAt))}) : ''}
          </p>
          {(detail.messages ?? []).map((m) => (
            <article key={m.id} style={{
              border: '1px solid var(--line,#ddd)', borderRadius: 12,
              padding: 12, marginBottom: 10,
              marginInlineStart: m.authorRole === 'customer' ? 32 : 0,
              marginInlineEnd: m.authorRole === 'customer' ? 0 : 32,
            }}>
              <strong>{m.authorLabelAr}</strong>{' '}
              <span className="seller">{dateTime(m.createdAt)}</span>
              {m.hidden
                ? <p className="seller">{tt('store.support.this-message-was-hidden-by-admin')}</p>
                : <p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p>}
              {m.attachments.map((a) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={a.id} src={`/api${a.url}`} alt={tt('store.support.evidence-image-in-the-support-conversation')} width={520} height={390} loading="lazy" decoding="async"
                  style={{ maxWidth: 260, width:'100%', height:'auto', aspectRatio:'4 / 3', objectFit:'cover', borderRadius: 10, display: 'block', marginTop: 8 }} />
              ))}
              {m.readBy.length > 0 && (
                <div className="seller">{tt('store.support.read-by')}{' '}{m.readBy.map((r) =>
                    r.role === 'admin' ? tt('common.adminFallback') : r.role === 'seller' ? tt('store.afterSales.seller') : tt('store.support.customer'),
                  ).join(tt('store.notifications.text'))}
                </div>
              )}
            </article>
          ))}
          {isOpen ? (
            <>
              <label className="field">{tt('store.support.your-reply')}{' '}<textarea value={reply} onChange={(e) => setReply(e.target.value)}
                  rows={3} maxLength={2000} placeholder={tt('store.support.write-your-reply-here')} />
              </label>
              <label className="field">{tt('store.support.evidence-images-up-to')}{' '}{policy?.maxAttachmentsPerMessage ?? 3}{tt('store.support.jpeg-png-webp')}{' '}<input type="file" accept="image/jpeg,image/png,image/webp" multiple
                  onChange={(e) => setFiles([...(e.target.files ?? [])])} />
              </label>
              <div className="row">
                <button type="button" className="btn" disabled={!!busy || (!reply.trim() && files.length === 0)}
                  onClick={sendReply}>{tt('store.afterSales.send')}</button>
                <button type="button" className="btn btn-ghost" disabled={!!busy}
                  onClick={() => transition('close')}>{tt('store.support.close-the-conversation')}</button>
              </div>
            </>
          ) : (
            <div className="row">
              <span className="seller">{tt('store.support.the-conversation')}{' '}{SUPPORT_STATUS_LABEL[detail.status]}.</span>
              <button type="button" className="btn" disabled={!!busy}
                onClick={() => transition('reopen')}>{tt('store.support.reopen-the-conversation')}</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
