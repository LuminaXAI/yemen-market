'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  SUPPORT_CATEGORY_LABEL, SUPPORT_STATUS_LABEL, apiErrorMessage,
  buildSupportConversationsQuery, dateTime, supportWaitingLabel,
  validateSupportImage, type SupportConversation, type SupportPolicy,
  type SupportTemplate,
} from '@/lib/logic';

/**
 * الدفعة 22 للإدارة: محادثات دعم وطلب بقوالب رد وملاحظات داخلية
 * لا يراها عميل/بائع، دعوة بائع، تصعيد مهلة، إخفاء رسالة بسبب،
 * وسياسة مهل وحدود. الدعم يكتب والمالية تقرأ فقط — الفرض خادمي.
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
    `admin/support/conversations/${conversationId}/attachments/upload-intent`,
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

interface SellerOption { id: string; nameAr: string; nameEn?: string | null; isDemo: boolean }

export default function AdminSupport(
  { say, canWrite = false }: {
    say: (t: string, e?: boolean) => void;
    canWrite?: boolean;
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [list, setList] = useState<SupportConversation[]>([]);
  const [detail, setDetail] = useState<SupportConversation | null>(null);
  const [templates, setTemplates] = useState<SupportTemplate[]>([]);
  const [policy, setPolicy] = useState<SupportPolicy | null>(null);
  const [sellers, setSellers] = useState<SellerOption[]>([]);
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [escalatedOnly, setEscalatedOnly] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [internalNote, setInternalNote] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [reason, setReason] = useState('');
  const [inviteSellerId, setInviteSellerId] = useState('');
  const [tplTitle, setTplTitle] = useState('');
  const [tplBody, setTplBody] = useState('');
  const [duplicateTitle, setDuplicateTitle] = useState<Record<string, string>>({});
  const [adminHours, setAdminHours] = useState('');
  const [customerHours, setCustomerHours] = useState('');
  const [sellerHours, setSellerHours] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [rows, tpl, pol, sellerRows] = await Promise.all([
        api<{ data: SupportConversation[] }>(
          `admin/support/conversations?${buildSupportConversationsQuery({
            status, category, q, escalated: escalatedOnly,
          })}`),
        api<{ data: SupportTemplate[] }>('admin/support/templates'),
        api<{ data: SupportPolicy }>('admin/support/policy'),
        api<{ data: SellerOption[] }>('catalog/sellers').catch(
          () => ({ data: [] as SellerOption[] })),
      ]);
      setList(rows.data);
      setTemplates(tpl.data);
      setPolicy(pol.data);
      setSellers(sellerRows.data);
      setAdminHours(String(pol.data.adminResponseHours));
      setCustomerHours(String(pol.data.customerResponseHours));
      setSellerHours(String(pol.data.sellerResponseHours));
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.support.could-not-load-support-conversations'));
    }
  }, [status, category, q, escalatedOnly]);

  useEffect(() => { void load(); }, [load]);

  async function open(id: string) {
    setBusy(id);
    try {
      const r = await api<{ data: SupportConversation }>(
        `admin/support/conversations/${id}`);
      setDetail(r.data);
      await api(`admin/support/conversations/${id}/read`, {
        method: 'POST', body: '{}',
      }).catch(() => undefined);
      void load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.support.could-not-open-the-conversation'), true);
    } finally { setBusy(''); }
  }

  async function act(key: string, fn: () => Promise<void>, ok: string) {
    setBusy(key);
    try { await fn(); say(ok); await load(); }
    catch (e) { say(e instanceof Error ? e.message : tt('admin.support.could-not-complete-it'), true); }
    finally { setBusy(''); }
  }

  const sendReply = () => {
    if (!detail) return;
    void act('reply', async () => {
      const attachmentIds: string[] = [];
      if (!internalNote) {
        for (const file of files.slice(0, policy?.maxAttachmentsPerMessage ?? 3)) {
          attachmentIds.push(await uploadImage(detail.id, file));
        }
      }
      await api(`admin/support/conversations/${detail.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          body: reply.trim(), attachmentIds,
          ...(templateId && !internalNote ? { templateId } : {}),
          ...(internalNote ? { internalNote: true } : {}),
        }),
      });
      setReply(''); setFiles([]); setTemplateId(''); setInternalNote(false);
      await open(detail.id);
    }, internalNote ? tt('admin.support.internal-note-saved') : tt('admin.support.support-reply-sent'));
  };

  const action = (name: string, needsReason = false) => {
    if (!detail) return;
    if (needsReason && reason.trim().length < 3) {
      say(tt('admin.support.write-a-clear-reason-in-the-reason-box'), true);
      return;
    }
    void act(name, async () => {
      await api(`admin/support/conversations/${detail.id}/${name}`, {
        method: 'POST',
        body: JSON.stringify(reason.trim() ? { reason: reason.trim() } : {}),
      });
      setReason('');
      await open(detail.id);
    }, tt('admin.support.action-carried-out'));
  };

  const hideToggle = (messageId: string, hidden: boolean) => {
    if (!detail) return;
    if (reason.trim().length < 3) {
      say(tt('admin.support.write-the-hide-restore-reason-in-the-reason'), true);
      return;
    }
    void act(`hide-${messageId}`, async () => {
      await api(
        `admin/support/conversations/${detail.id}/messages/${messageId}/${hidden ? 'restore' : 'hide'}`,
        { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      setReason('');
      await open(detail.id);
    }, hidden ? tt('admin.support.message-restored') : tt('admin.support.message-hidden-with-a-documented-reason'));
  };

  const isOpen = detail && !['RESOLVED', 'CLOSED'].includes(detail.status);
  const activeTemplates = templates.filter((t) => t.isActive);

  return (
    <div>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.support.support-order-conversations')}</h3>
          <span className="muted small">
            {tt('admin.support.internal-notifications-only-no-sms-fcm-yet')}{policy ? tt('admin.support.admin-reply-deadline-hours', { v0: String(policy.adminResponseHours) }) : ''}
          </span>
        </div>
        <div className="filters">
          <input aria-label={tt('admin.support.search')} value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={tt('admin.support.search-by-subject-message-text-or-order-number')} />
          <select aria-label={tt('admin.support.status')} value={status}
            onChange={(e) => setStatus(e.target.value)}>
            <option value="">{tt('admin.support.all-statuses')}</option>
            {Object.entries(SUPPORT_STATUS_LABEL).map(([v, label]) =>
              <option key={v} value={v}>{label}</option>)}
          </select>
          <select aria-label={tt('admin.support.category')} value={category}
            onChange={(e) => setCategory(e.target.value)}>
            <option value="">{tt('admin.support.all-categories')}</option>
            {Object.entries(SUPPORT_CATEGORY_LABEL).map(([v, label]) =>
              <option key={v} value={v}>{label}</option>)}
          </select>
          <button type="button" className="btn" onClick={() => void load()}>
            {tt('admin.support.search-refresh')}</button>
          <button type="button" className="btn ghost" disabled={!!busy}
            onClick={() => void act('read-all', async () => {
              await api('admin/support/conversations/read-all', { method: 'POST', body: '{}' });
            }, tt('admin.support.readAllDone'))}>
            {tt('admin.support.readAll')}</button>
          <button type="button" className="btn ghost" disabled={!!busy}
            onClick={() => void act('unread-all', async () => {
              await api('admin/support/conversations/unread-all', { method: 'POST', body: '{}' });
            }, tt('admin.support.unreadAllDone'))}>
            {tt('admin.support.unreadAll')}</button>
        </div>
        <p className="muted small">{tt('admin.support.readAllNote')}</p>
        <p className="muted small">{tt('admin.support.unreadAllNote')}</p>
        <label className="muted small">
          <input type="checkbox" checked={escalatedOnly}
            onChange={(e) => setEscalatedOnly(e.target.checked)} />{' '}
          {tt('admin.support.escalated-for-exceeding-the-reply-deadline-only')}</label>
        {canWrite && (
          <button type="button" className="btn ghost small" disabled={!!busy}
            onClick={() => void act('sweep', async () => {
              const r = await api<{ data: { escalatedCount: number } }>(
                'admin/support/escalations/run', { method: 'POST', body: '{}' });
              say(tt('admin.support.escalated-conversations-exceeding-the-deadline', { v0: String(r.data.escalatedCount) }));
            }, tt('admin.support.escalation-check-completed'))}>
            {tt('admin.support.check-deadline-escalation-now')}</button>
        )}
        {error && <div className="errorBox" role="alert">{error}</div>}
        {list.length === 0 && !error && (
          <div className="empty">{tt('admin.support.no-support-conversations-matching-this-scope')}</div>
        )}
        {list.length > 0 && (
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.support.keyboard-horizontally-scrollable-table')}><table>
            <thead><tr>
              <th scope="col">{tt('admin.support.subject')}</th><th scope="col">{tt('admin.support.customer')}</th><th scope="col">{tt('admin.support.order')}</th><th scope="col">{tt('admin.support.status')}</th>
              <th scope="col">{tt('admin.support.invited-seller')}</th><th scope="col">{tt('admin.support.last-message')}</th><th scope="col">{tt('admin.support.unread')}</th><th scope="col" />
            </tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.subject}</strong>
                    <div className="muted small">
                      {SUPPORT_CATEGORY_LABEL[c.category] ?? c.category}
                    </div></td>
                  <td>{c.customer.nameAr || '—'}
                    <div className="muted small" dir="ltr">{c.customer.phone ?? ''}</div></td>
                  <td>{c.orderNumber ?? tt('admin.support.general')}</td>
                  <td><span className={`tag${c.escalated ? ' bad' : c.responseOverdue ? ' warn' : ''}`}>
                    {supportWaitingLabel(c)}</span></td>
                  <td>{dataText(c.invitedSeller?.nameAr, c.invitedSeller?.nameEn) || '—'}</td>
                  <td>{dateTime(c.lastMessageAt ?? c.createdAt)}</td>
                  <td>{c.unreadCount}</td>
                  <td><button type="button" className="btn ghost small"
                    disabled={busy === c.id} onClick={() => void open(c.id)}>
                    {tt('admin.support.open')}</button></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>

      {detail && (
        <div className="panel" aria-label={tt('admin.support.support-conversation-details')}>
          <div className="panelHead">
            <h3>{detail.subject}</h3>
            <span className={`tag${detail.escalated ? ' bad' : ''}`}>
              {supportWaitingLabel(detail)}
            </span>
          </div>
          <p className="muted">
            {tt('admin.support.customer-2')}{detail.customer.nameAr || '—'}{' '}
            <span dir="ltr">{detail.customer.phone ?? ''}</span>
            {detail.orderNumber ? tt('admin.support.order-2', { v0: String(detail.orderNumber) }) : tt('admin.support.general-conversation')}
            {detail.invitedSeller
              ? tt('admin.support.invited-seller-2', { v0: String(dataText(detail.invitedSeller.nameAr, detail.invitedSeller.nameEn)) }) : ''}
            {detail.assignedAdmin
              ? tt('admin.support.assignee', { v0: String(detail.assignedAdmin.nameAr || detail.assignedAdmin.id) }) : ''}
            {detail.responseDueAt && isOpen
              ? tt('admin.support.response-deadline', { v0: String(dateTime(detail.responseDueAt)) }) : ''}
            {detail.escalated
              ? tt('admin.support.internal-escalation-level', { v0: String(detail.escalationLevel ?? 1) }) : ''}
          </p>
          {(detail.messages ?? []).map((m) => (
            <article key={m.id} style={{
              border: '1px solid var(--line)', borderRadius: 12,
              padding: 12, marginBottom: 10,
              background: m.kind === 'internal_note' ? '#fff7df' : '#fff',
            }}>
              <strong>{m.authorLabelAr}</strong>{' '}
              {m.kind === 'internal_note' && (
                <span className="tag warn">{tt('admin.support.internal-note-customer-and-seller-do-not-see')}</span>
              )}
              {m.templateTitleAr && (
                <span className="tag gold">{tt('admin.support.template')}{m.templateTitleAr}</span>
              )}
              {m.hidden && <span className="tag bad">{tt('admin.support.hidden')}{m.hiddenReason}</span>}
              <span className="muted small"> {dateTime(m.createdAt)}</span>
              <p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p>
              {m.attachments.map((a) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={a.id} src={`/api${a.url}`} alt={tt('admin.support.evidence-image-in-the-support-conversation')} width={520} height={390} loading="lazy" decoding="async"
                  style={{ maxWidth: 280, width:'100%', height:'auto', aspectRatio:'4 / 3', objectFit:'cover', borderRadius: 10, display: 'block', marginTop: 8 }} />
              ))}
              {canWrite && m.kind === 'message' && (
                <button type="button" className="btn ghost small" disabled={!!busy}
                  onClick={() => hideToggle(m.id, m.hidden)}>
                  {m.hidden ? tt('admin.support.restore-message') : tt('admin.support.hide-message-with-reason')}
                </button>
              )}
            </article>
          ))}

          {canWrite ? (
            <>
              <div className="field">
                <label>{tt('admin.support.action-reason-for-resolve-close-hide-remove-seller')}</label>
                <input value={reason} onChange={(e) => setReason(e.target.value)}
                  placeholder={tt('admin.support.documented-reason-shown-in-audit')} maxLength={500} />
              </div>
              <div className="actions">
                {isOpen && <>
                  <button type="button" className="btn ghost small" disabled={!!busy}
                    onClick={() => action('assign')}>{tt('admin.support.assign-to-me')}</button>
                  <button type="button" className="btn ghost small" disabled={!!busy}
                    onClick={() => action('request-customer')}>{tt('admin.support.waiting-for-customer')}</button>
                  {detail.invitedSeller && (
                    <button type="button" className="btn ghost small" disabled={!!busy}
                      onClick={() => action('request-seller')}>{tt('admin.support.waiting-for-seller')}</button>
                  )}
                  <button type="button" className="btn small" disabled={!!busy}
                    onClick={() => action('resolve', true)}>{tt('admin.support.resolve-conversation')}</button>
                  <button type="button" className="btn danger small" disabled={!!busy}
                    onClick={() => action('close', true)}>{tt('admin.support.close')}</button>
                </>}
                {!isOpen && (
                  <button type="button" className="btn small" disabled={!!busy}
                    onClick={() => action('reopen')}>{tt('admin.support.reopen')}</button>
                )}
                {detail.invitedSeller && (
                  <button type="button" className="btn ghost small" disabled={!!busy}
                    onClick={() => action('remove-seller', true)}>{tt('admin.support.remove-invited-seller')}</button>
                )}
              </div>
              {!detail.invitedSeller && isOpen && (
                <div className="filters" style={{ marginTop: 12 }}>
                  <select aria-label={tt('admin.support.seller-to-invite')} value={inviteSellerId}
                    onChange={(e) => setInviteSellerId(e.target.value)}>
                    <option value="">{tt('admin.support.choose-a-seller-to-invite-to-the-conversation')}</option>
                    {sellers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {dataText(s.nameAr, s.nameEn)}{s.isDemo ? tt('admin.support.demo') : ''}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn ghost" disabled={!!busy || !inviteSellerId}
                    onClick={() => void act('invite', async () => {
                      await api(`admin/support/conversations/${detail.id}/invite-seller`, {
                        method: 'POST',
                        body: JSON.stringify({ sellerId: inviteSellerId }),
                      });
                      setInviteSellerId('');
                      await open(detail.id);
                    }, tt('admin.support.seller-invited-to-the-conversation'))}>
                    {tt('admin.support.invite-seller')}</button>
                </div>
              )}
              {isOpen && (
                <>
                  <div className="field">
                    <label>{tt('admin.support.quick-reply-template')}</label>
                    <select value={templateId} disabled={internalNote}
                      onChange={(e) => {
                        setTemplateId(e.target.value);
                        const tpl = activeTemplates.find((t) => t.id === e.target.value);
                        if (tpl) setReply(tpl.bodyAr);
                      }}>
                      <option value="">{tt('admin.support.no-template')}</option>
                      {activeTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.titleAr}{t.isDemo ? tt('admin.support.demo') : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>{internalNote ? tt('admin.support.internal-note') : tt('admin.support.support-reply')}</label>
                    <textarea value={reply} onChange={(e) => setReply(e.target.value)}
                      rows={3} maxLength={2000}
                      placeholder={internalNote
                        ? tt('admin.support.team-only-note-customer-and-seller-do-not')
                        : tt('admin.support.write-the-reply-to-the-customer-and-invited')} />
                  </div>
                  <label className="muted small">
                    <input type="checkbox" checked={internalNote}
                      onChange={(e) => setInternalNote(e.target.checked)} />{' '}
                    {tt('admin.support.internal-note-not-sent-to-customer-or-seller')}</label>
                  {!internalNote && (
                    <div className="field">
                      <label>{tt('admin.support.evidence-photos-up-to')}{policy?.maxAttachmentsPerMessage ?? 3})</label>
                      <input type="file" accept="image/jpeg,image/png,image/webp" multiple
                        onChange={(e) => setFiles([...(e.target.files ?? [])])} />
                    </div>
                  )}
                  <button type="button" className="btn"
                    disabled={!!busy || (!reply.trim() && files.length === 0 && !templateId)}
                    onClick={sendReply}>
                    {internalNote ? tt('admin.support.save-internal-note') : tt('admin.support.send-reply')}
                  </button>
                </>
              )}
            </>
          ) : (
            <p className="muted">{tt('admin.support.your-role-reads-support-conversations-only-replying-and')}</p>
          )}

          {detail.audit && detail.audit.length > 0 && (
            <>
              <h4>{tt('admin.support.conversation-audit')}</h4>
              <div className="timeline">
                {detail.audit.map((a) => (
                  <div key={a.id} className="small">
                    <strong>{a.action}</strong> · {a.actorRole} · {dateTime(a.at)}
                    {a.reason ? ` · ${a.reason}` : ''}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.support.reply-templates-quick-replies')}</h3>
          <span className="muted small">{tt('admin.support.seeded-ones-are-labelled-demo-and-can-be')}</span>
        </div>
        {templates.length === 0 && <div className="empty">{tt('admin.support.no-reply-templates-yet')}</div>}
        {templates.map((t) => (
          <div key={t.id} style={{ marginBottom: 12 }}>
            <strong>{t.titleAr}</strong>{' '}
            <span className="tag">{t.isActive ? tt('admin.support.active') : tt('admin.support.disabled')}</span>
            {t.isDemo && <span className="tag gold">{tt('admin.support.demo-2')}</span>}
            <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{t.bodyAr}</p>
            {canWrite && (
              <>
              <label>{tt('admin.support.duplicateTitle')}
                <input value={duplicateTitle[t.id] ?? ''} maxLength={120}
                  aria-label={tt('admin.support.duplicateTitle')}
                  placeholder={tt('admin.support.duplicateTitle')}
                  onChange={(e) => setDuplicateTitle({
                    ...duplicateTitle, [t.id]: e.target.value,
                  })} />
              </label>{' '}
              <button type="button" className="btn ghost small"
                disabled={!!busy || !(duplicateTitle[t.id] ?? '').trim()}
                title={tt('admin.support.duplicateNote')}
                onClick={() => {
                  if (!window.confirm(tt('admin.support.duplicateConfirm'))) return;
                  void act(`tpl-dup-${t.id}`, async () => {
                    await api(`admin/support/templates/${t.id}/duplicate`, {
                      method: 'POST',
                      body: JSON.stringify({
                        titleAr: (duplicateTitle[t.id] ?? '').trim(),
                        reason: 'نسخ قالب رد من اللوحة',
                      }),
                    });
                  }, tt('admin.support.duplicatedDone'));
                }}>{tt('admin.support.duplicate')}</button>{' '}
              <span className="muted">{tt('admin.support.duplicateNote')}</span>{' '}
              <button type="button" className="btn ghost small" disabled={!!busy}
                onClick={() => void act(`tpl-${t.id}`, async () => {
                  await api(`admin/support/templates/${t.id}/${t.isActive ? 'deactivate' : 'activate'}`, {
                    method: 'POST',
                    body: JSON.stringify({ reason: t.isActive ? 'تعطيل من اللوحة' : 'تفعيل من اللوحة' }),
                  });
                }, t.isActive ? tt('admin.support.template-disabled') : tt('admin.support.template-enabled'))}>
                {t.isActive ? tt('admin.support.disable') : tt('admin.support.enable')}
              </button>
              </>
            )}
          </div>
        ))}
        {canWrite && (
          <>
            <div className="field"><label>{tt('admin.support.new-template-title')}</label>
              <input value={tplTitle} onChange={(e) => setTplTitle(e.target.value)} maxLength={120} />
            </div>
            <div className="field"><label>{tt('admin.support.template-text')}</label>
              <textarea value={tplBody} onChange={(e) => setTplBody(e.target.value)}
                rows={2} maxLength={2000} />
            </div>
            <button type="button" className="btn" disabled={!!busy || !tplTitle.trim() || !tplBody.trim()}
              onClick={() => void act('tpl-create', async () => {
                await api('admin/support/templates', {
                  method: 'POST',
                  body: JSON.stringify({ titleAr: tplTitle.trim(), bodyAr: tplBody.trim() }),
                });
                setTplTitle(''); setTplBody('');
              }, tt('admin.support.reply-template-created'))}>
              {tt('admin.support.create-template')}</button>
          </>
        )}
      </div>

      {policy && (
        <div className="panel">
          <div className="panelHead">
            <h3>{tt('admin.support.reply-deadline-limits-policy')}</h3>
            <span className="muted small">
              {tt('admin.support.reopen-within')}{policy.reopenWindowDays} {tt('admin.support.days-open-limit')}{policy.maxOpenPerCustomer} ·
              {' '}{policy.messagesPerMinute} {tt('admin.support.messages-minute-photos')}{policy.maxAttachmentsPerMessage}{tt('admin.support.message')}</span>
          </div>
          {canWrite ? (
            <div className="filters">
              <label>{tt('admin.support.admin-deadline-hours')}<input type="number" min={1} max={720} value={adminHours}
                  onChange={(e) => setAdminHours(e.target.value)} /></label>
              <label>{tt('admin.support.customer-deadline-hours')}<input type="number" min={1} max={720} value={customerHours}
                  onChange={(e) => setCustomerHours(e.target.value)} /></label>
              <label>{tt('admin.support.seller-deadline-hours')}<input type="number" min={1} max={720} value={sellerHours}
                  onChange={(e) => setSellerHours(e.target.value)} /></label>
              <button type="button" className="btn" disabled={!!busy}
                onClick={() => void act('policy', async () => {
                  await api('admin/support/policy', {
                    method: 'PATCH',
                    body: JSON.stringify({
                      adminResponseHours: Number(adminHours),
                      customerResponseHours: Number(customerHours),
                      sellerResponseHours: Number(sellerHours),
                      reason: 'ضبط مهل رد الدعم من اللوحة',
                    }),
                  });
                }, tt('admin.support.support-policy-updated'))}>
                {tt('admin.support.save-deadlines')}</button>
            </div>
          ) : (
            <p className="muted">
              {tt('admin.support.admin-deadline')}{policy.adminResponseHours} {tt('admin.support.hours-customer')}{policy.customerResponseHours}{tt('admin.support.seller')}{policy.sellerResponseHours}{tt('admin.support.editing-is-for-support-staff-and-the-owner')}</p>
          )}
        </div>
      )}
    </div>
  );
}
