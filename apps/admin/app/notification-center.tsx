'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  NOTIFICATION_CATEGORY_LABEL, buildNotificationsQuery, dateTime,
  minuteToTime, timeToMinute, toggleMutedCategory,
  type NotificationCenterItem, type NotificationPreferences,
} from '@/lib/logic';

/**
 * الدفعة 24: مركز إشعارات عربي RTL موحد — فئات وبحث وتصفية وأرشفة
 * وعداد غير مقروء وروابط داخلية وتفضيلات داخلية فقط (كتم وهدوء
 * ليلي وملخص يومي) مع حرج أمان ومال لا يُكتم. للإدارة: فشل Outbox
 * وإعادة محاولة بسبب وقوالب بمتغيرات آمنة بحسب الصلاحية.
 * لا SMS/FCM حقيقي — داخلي فقط.
 */

interface ListMeta {
  total: number; page: number; pageSize: number; totalPages: number;
  unreadCount: number; unreadByCategory: Record<string, number>;
  channelNoteAr: string;
}
interface OutboxRow {
  id: string; eventType: string; aggregateType: string;
  recipientRole: string; status: string; attempts: number;
  lastError: string | null; createdAt: string; deadAt: string | null;
}
interface TemplateRow {
  id: string; key: string; category: string; titleAr: string; titleEn?: string | null;
  bodyAr: string; bodyEn?: string | null; variables: string[]; isActive: boolean;
  isDemo: boolean; version: number;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(
      (b as { messageAr?: string }).messageAr ?? tt('admin.notifications.could-not-complete-the-request'),
    );
  }
  return b as T;
}

export default function NotificationCenter(props: {
  onNavigate?: (linkPath: string) => void;
  permissions?: string[];
  onUnreadChange?: (count: number) => void;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [items, setItems] = useState<NotificationCenterItem[]>([]);
  const [meta, setMeta] = useState<ListMeta | null>(null);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [showPrefs, setShowPrefs] = useState(false);
  const [outbox, setOutbox] = useState<OutboxRow[]>([]);
  const [outboxCounts, setOutboxCounts] = useState<Record<string, number>>({});
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [retryReason, setRetryReason] = useState<Record<string, string>>({});
  const [dupKey, setDupKey] = useState<Record<string, string>>({});
  const [dupReason, setDupReason] = useState<Record<string, string>>({});

  const canReadAdmin = !!props.permissions?.includes('notifications:read');
  const canWriteAdmin = !!props.permissions?.includes('notifications:write');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const query = buildNotificationsQuery({
        q, category, unreadOnly, archived, page, pageSize: 30,
      });
      const r = await api<{ data: NotificationCenterItem[]; meta: ListMeta }>(
        `notifications?${query}`,
      );
      setItems(r.data); setMeta(r.meta);
      props.onUnreadChange?.(r.meta.unreadCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.notifications.could-not-load-notifications'));
    } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, category, unreadOnly, archived, page]);

  const loadPrefs = useCallback(async () => {
    try {
      const r = await api<{ data: NotificationPreferences }>(
        'notifications/preferences',
      );
      setPrefs(r.data);
    } catch { /* التفضيلات اختيارية العرض */ }
  }, []);

  const loadAdmin = useCallback(async () => {
    if (!canReadAdmin) return;
    try {
      const [o, t] = await Promise.all([
        api<{ data: OutboxRow[]; meta: { byStatus: Record<string, number> } }>(
          'admin/notifications/outbox?status=dead&pageSize=30',
        ),
        api<{ data: TemplateRow[] }>('admin/notifications/templates'),
      ]);
      setOutbox(o.data); setOutboxCounts(o.meta.byStatus);
      setTemplates(t.data);
    } catch { /* قسم الإدارة يختفي عند غياب الصلاحية خادمياً */ }
  }, [canReadAdmin]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadPrefs(); void loadAdmin(); }, [loadPrefs, loadAdmin]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setError(''); setNotice('');
    try {
      await fn(); setNotice(ok);
      await load(); await loadAdmin();
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.notifications.could-not-complete-it'));
    }
  };

  const savePrefs = async (patch: Record<string, unknown>) => {
    if (!prefs) return;
    await act(async () => {
      const r = await api<{ data: NotificationPreferences }>(
        'notifications/preferences',
        { method: 'PUT', body: JSON.stringify(patch) },
      );
      setPrefs(r.data);
    }, tt('admin.notifications.notification-preferences-saved'));
  };

  return (
    <div className="panel">
      <div className="panelHead">
        <h3>
          {tt('admin.notifications.notification-center')}{meta && meta.unreadCount > 0 && (
            <span className="badge" style={{ marginInlineStart: 8 }}>
              {meta.unreadCount}
            </span>
          )}
        </h3>
        <span className="muted small">
          {meta?.channelNoteAr ?? tt('admin.notifications.in-system-only-no-real-sms-or-fcm')}
        </span>
      </div>

      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <input
          aria-label={tt('admin.notifications.search-notifications')}
          placeholder={tt('admin.notifications.search-your-notifications')}
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
        />
        <button
          type="button" className={unreadOnly ? 'btn small' : 'btn ghost small'}
          onClick={() => { setUnreadOnly(!unreadOnly); setPage(1); }}
        >{tt('admin.notifications.unread-only')}</button>
        <button
          type="button" className={archived ? 'btn small' : 'btn ghost small'}
          onClick={() => { setArchived(!archived); setPage(1); }}
        >{tt('admin.notifications.archived')}</button>
        <button
          type="button" className="btn ghost small"
          onClick={() => void act(
            () => api('notifications/read-all', {
              method: 'POST',
              body: JSON.stringify(category ? { category } : {}),
            }),
            tt('admin.notifications.all-marked-as-read'),
          )}
        >{tt('admin.notifications.mark-all-as-read')}</button>
                <button
          type="button" className="btn ghost small"
          title={tt('admin.notifications.unreadAllNote')}
          onClick={() => void act(
            () => api('notifications/unread-all', {
              method: 'POST',
              body: JSON.stringify(category ? { category } : {}),
            }),
            tt('admin.notifications.unreadAllDone'),
          )}
        >{tt('admin.notifications.unreadAll')}</button>
<button
          type="button" className="btn ghost small"
          onClick={() => void act(
            () => api('notifications/archive-read', {
              method: 'POST',
              body: JSON.stringify(category ? { category } : {}),
            }),
            tt('admin.notifications.read-ones-archived'),
          )}
        >{tt('admin.notifications.archive-read')}</button>
                <button
          type="button" className="btn ghost small"
          title={tt('admin.notifications.archiveAllNote')}
          onClick={() => void act(
            () => api('notifications/archive-all', {
              method: 'POST',
              body: JSON.stringify(category ? { category } : {}),
            }),
            tt('admin.notifications.archivedAll'),
          )}
        >{tt('admin.notifications.archiveAll')}</button>
        <button
          type="button" className="btn ghost small"
          title={tt('admin.notifications.archiveUnreadNote')}
          onClick={() => void act(
            () => api('notifications/archive-unread', {
              method: 'POST',
              body: JSON.stringify(category ? { category } : {}),
            }),
            tt('admin.notifications.archivedUnread'),
          )}
        >{tt('admin.notifications.archiveUnread')}</button>
<button
          type="button" className="btn ghost small"
          title={tt('admin.notifications.unarchiveAllNote')}
          onClick={() => void act(
            () => api('notifications/unarchive-all', {
              method: 'POST',
              body: JSON.stringify(category ? { category } : {}),
            }),
            tt('admin.notifications.unarchivedAll'),
          )}
        >{tt('admin.notifications.unarchiveAll')}</button>
        <button
          type="button" className="btn ghost small"
          title={tt('admin.notifications.deleteArchivedNote')}
          onClick={() => {
            if (!window.confirm(tt('admin.notifications.deleteArchivedConfirm'))) return;
            void act(
              () => api('notifications/archived', {
                method: 'DELETE',
                body: JSON.stringify(category ? { category } : {}),
              }),
              tt('admin.notifications.deletedArchived'),
            );
          }}
        >{tt('admin.notifications.deleteArchived')}</button>
        <button
          type="button" className="btn ghost small"
          onClick={() => setShowPrefs(!showPrefs)}
        >{tt('admin.notifications.my-preferences')}</button>
      </div>

      <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
        <button
          type="button"
          className={!category ? 'btn small' : 'btn ghost small'}
          onClick={() => { setCategory(''); setPage(1); }}
        >{tt('admin.notifications.all')}</button>
        {Object.entries(NOTIFICATION_CATEGORY_LABEL).map(([key, label]) => (
          <button
            key={key} type="button"
            className={category === key ? 'btn small' : 'btn ghost small'}
            onClick={() => { setCategory(key); setPage(1); }}
          >
            {label}
            {(meta?.unreadByCategory[key] ?? 0) > 0
              && ` (${meta!.unreadByCategory[key]})`}
          </button>
        ))}
      </div>

      {showPrefs && prefs && (
        <div className="card" style={{ marginTop: 12 }}>
          <b>{tt('admin.notifications.internal-notification-preferences')}</b>
          <p className="muted small">{prefs.criticalNoteAr}. {prefs.channelNoteAr}.</p>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {prefs.categories.map((c) => (
              <button
                key={c.key} type="button" disabled={!c.mutable}
                className={c.muted ? 'btn small' : 'btn ghost small'}
                title={c.mutable ? '' : tt('admin.notifications.security-cannot-be-muted')}
                onClick={() => void savePrefs({
                  mutedCategories: toggleMutedCategory(
                    prefs.mutedCategories, c.key,
                  ),
                })}
              >
                {dataText(c.labelAr, c.labelEn)}{c.muted ? tt('admin.notifications.muted') : ''}{!c.mutable ? tt('admin.notifications.cannot-be-muted') : ''}
              </button>
            ))}
          </div>
          <label className="row" style={{ gap: 8, marginTop: 10 }}>
            <input
              type="checkbox" checked={prefs.quietEnabled}
              onChange={(e) => void savePrefs({ quietEnabled: e.target.checked })}
            />
            {tt('admin.notifications.quiet-hours-aden-time-defer-non-critical-notifications')}</label>
          {prefs.quietEnabled && (
            <div className="row" style={{ gap: 8 }}>
              <label>{tt('admin.notifications.from')}{' '}
                <input
                  type="time" value={minuteToTime(prefs.quietStartMinute)}
                  onChange={(e) => {
                    const m = timeToMinute(e.target.value);
                    if (m !== null) void savePrefs({ quietStartMinute: m });
                  }}
                />
              </label>
              <label>{tt('admin.notifications.to')}{' '}
                <input
                  type="time" value={minuteToTime(prefs.quietEndMinute)}
                  onChange={(e) => {
                    const m = timeToMinute(e.target.value);
                    if (m !== null) void savePrefs({ quietEndMinute: m });
                  }}
                />
              </label>
            </div>
          )}
          <label className="row" style={{ gap: 8, marginTop: 10 }}>
            {tt('admin.notifications.daily-digest-for-non-critical-notifications')}<select
              value={prefs.digestMode}
              onChange={(e) => void savePrefs({ digestMode: e.target.value })}
            >
              <option value="off">{tt('admin.notifications.off')}</option>
              <option value="daily">{tt('admin.notifications.daily')}</option>
            </select>
            {prefs.digestMode === 'daily' && (
              <select
                aria-label={tt('admin.notifications.digest-hour')}
                value={prefs.digestHour}
                onChange={(e) => void savePrefs({
                  digestHour: Number(e.target.value),
                })}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>{minuteToTime(h * 60)}</option>
                ))}
              </select>
            )}
          </label>
        </div>
      )}

      <WebPushCard />

      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="muted small">{notice}</p>}
      {loading ? <p className="muted">{tt('admin.notifications.loading')}</p>
        : items.length === 0
          ? <p className="muted">{tt('admin.notifications.no-matching-notifications')}</p>
          : items.map((n) => (
            <div
              key={n.id} className="card"
              style={{ marginTop: 10, opacity: n.readAt ? 0.65 : 1 }}
            >
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <b>{dataText(n.titleAr, n.titleEn)}</b>
                <span className="tag">{NOTIFICATION_CATEGORY_LABEL[n.category] ?? n.categoryLabelAr}</span>
                {n.priority === 'critical' && <span className="tag">{tt('admin.notifications.critical')}</span>}
                {n.orderNumber && <span className="tag">{n.orderNumber}</span>}
                {!n.readAt && <span className="badge">{tt('admin.notifications.new')}</span>}
              </div>
              {dataText(n.bodyAr, n.bodyEn) && <p className="muted small">{dataText(n.bodyAr, n.bodyEn)}</p>}
              <p className="muted small">{dateTime(n.createdAt)}</p>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                {n.linkPath && props.onNavigate && (
                  <button
                    type="button" className="btn small"
                    onClick={() => {
                      if (!n.readAt) {
                        void api(`notifications/${n.id}/read`, {
                          method: 'POST', body: '{}',
                        }).catch(() => undefined);
                      }
                      props.onNavigate!(n.linkPath!);
                    }}
                  >{tt('admin.notifications.open')}</button>
                )}
                {!n.readAt ? (
                  <button
                    type="button" className="btn ghost small"
                    onClick={() => void act(
                      () => api(`notifications/${n.id}/read`, {
                        method: 'POST', body: '{}',
                      }),
                      tt('admin.notifications.marked-as-read'),
                    )}
                  >{tt('admin.notifications.mark-as-read')}</button>
                ) : (
                  <button
                    type="button" className="btn ghost small"
                    onClick={() => void act(
                      () => api(`notifications/${n.id}/unread`, {
                        method: 'POST', body: '{}',
                      }),
                      tt('admin.notifications.marked-unread-again'),
                    )}
                  >{tt('admin.notifications.unread')}</button>
                )}
                {!n.archivedAt ? (
                  <button
                    type="button" className="btn ghost small"
                    onClick={() => void act(
                      () => api(`notifications/${n.id}/archive`, {
                        method: 'POST', body: '{}',
                      }),
                      tt('admin.notifications.notification-archived'),
                    )}
                  >{tt('admin.notifications.archive')}</button>
                ) : (
                  <button
                    type="button" className="btn ghost small"
                    onClick={() => void act(
                      () => api(`notifications/${n.id}/unarchive`, {
                        method: 'POST', body: '{}',
                      }),
                      tt('admin.notifications.unarchived'),
                    )}
                  >{tt('admin.notifications.unarchive')}</button>
                )}
                <button
                  type="button" className="btn ghost small"
                  title={tt('admin.notifications.deleteOneNote')}
                  onClick={() => {
                    if (!window.confirm(tt('admin.notifications.deleteOneConfirm'))) return;
                    void act(
                      () => api(`notifications/${n.id}`, {
                        method: 'DELETE', body: '{}',
                      }),
                      tt('admin.notifications.deletedOne'),
                    );
                  }}
                >{tt('admin.notifications.deleteOne')}</button>
              </div>
            </div>
          ))}

      {meta && meta.totalPages > 1 && (
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button
            type="button" className="btn ghost small" disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >{tt('admin.notifications.previous')}</button>
          <span className="muted small">
            {tt('admin.notifications.page')}{meta.page} {tt('admin.notifications.of')}{meta.totalPages} ({meta.total})
          </span>
          <button
            type="button" className="btn ghost small"
            disabled={page >= meta.totalPages}
            onClick={() => setPage(page + 1)}
          >{tt('admin.notifications.next')}</button>
        </div>
      )}

      {canReadAdmin && (
        <div className="card" style={{ marginTop: 16 }}>
          <b>{tt('admin.notifications.notification-failures-outbox')}</b>
          <p className="muted small">
            {tt('admin.notifications.pending')}{outboxCounts.pending ?? 0} {tt('admin.notifications.processed')}{' '}
            {outboxCounts.processed ?? 0} {tt('admin.notifications.dead')}{outboxCounts.dead ?? 0}
            {' '}{tt('admin.notifications.a-dead-message-is-not-silently-deleted-and')}</p>
          {outbox.length === 0
            ? <p className="muted small">{tt('admin.notifications.no-dead-messages')}</p>
            : outbox.map((row) => (
              <div key={row.id} className="card" style={{ marginTop: 8 }}>
                <b>{row.eventType}</b>
                <span className="tag" style={{ marginInlineStart: 6 }}>
                  {tt('admin.notifications.attempts')}{row.attempts}
                </span>
                <p className="muted small">
                  {dateTime(row.createdAt)} · {row.lastError ?? ''}
                </p>
                {canWriteAdmin && (
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      aria-label={tt('admin.notifications.retry-reason')}
                      placeholder={tt('admin.notifications.retry-reason-required')}
                      value={retryReason[row.id] ?? ''}
                      onChange={(e) => setRetryReason({
                        ...retryReason, [row.id]: e.target.value,
                      })}
                    />
                    <button
                      type="button" className="btn small"
                      onClick={() => void act(
                        () => api(
                          `admin/notifications/outbox/${row.id}/retry`,
                          {
                            method: 'POST',
                            body: JSON.stringify({
                              reason: retryReason[row.id] ?? '',
                            }),
                          },
                        ),
                        tt('admin.notifications.event-retry-queued'),
                      )}
                    >{tt('admin.notifications.retry')}</button>
                  </div>
                )}
              </div>
            ))}
          <b style={{ marginTop: 12, display: 'block' }}>{tt('admin.notifications.notification-templates')}</b>
          {templates.map((t) => (
            <div key={t.id}>
              <p className="muted small">
                {dataText(t.titleAr, t.titleEn)} — {NOTIFICATION_CATEGORY_LABEL[t.category] ?? t.category}
                {t.isDemo ? tt('admin.notifications.labelled-demo') : ''}
                {t.isActive ? '' : tt('admin.notifications.disabled')}
                {t.variables.length > 0
                  ? tt('admin.notifications.variables', { v0: String(t.variables.join(tt('admin.notifications.text'))) }) : ''}
              </p>
              {canWriteAdmin && (
                <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <input dir="ltr" aria-label={tt('admin.notifications.duplicateTemplateKey')}
                    placeholder={tt('admin.notifications.duplicateTemplateKey')}
                    value={dupKey[t.id] ?? ''}
                    onChange={(e) => setDupKey({ ...dupKey, [t.id]: e.target.value })} />
                  <input aria-label={tt('admin.notifications.duplicateTemplateReason')}
                    placeholder={tt('admin.notifications.duplicateTemplateReason')}
                    value={dupReason[t.id] ?? ''}
                    onChange={(e) => setDupReason({ ...dupReason, [t.id]: e.target.value })} />
                  <button type="button" className="btn ghost small"
                    title={tt('admin.notifications.duplicateTemplateNote')}
                    onClick={() => {
                      if (!window.confirm(tt('admin.notifications.duplicateTemplateConfirm'))) return;
                      void act(() => api(
                        `admin/notifications/templates/${t.id}/duplicate`, {
                          method: 'POST',
                          body: JSON.stringify({
                            key: (dupKey[t.id] ?? '').trim(),
                            reason: (dupReason[t.id] ?? '').trim(),
                          }),
                        },
                      ), tt('admin.notifications.duplicatedTemplateDone'));
                    }}>{tt('admin.notifications.duplicateTemplate')}</button>
                  <span className="muted small">{tt('admin.notifications.duplicateTemplateNote')}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * الدفعة 27 — تجهيز Web Push مستقلاً عن FCM: حالة واشتراك وإلغاء
 * بفصل دور هذه الواجهة، وتفضيلاته وهدوؤه من تفضيلات المركز أعلاه.
 * بلا مفاتيح VAPID معطّل موسوم صراحة، وحتى معها لا إرسال ولا
 * وصول مدّعى قبل خدمة إرسال واختبار فعلي.
 */
const WEB_PUSH_APP_ROLE = 'admin';
interface WebPushStatus {
  configured: boolean;
  sendingEnabled: boolean;
  publicKey: string | null;
  messageAr: string;
  subscriptions: { id: string; appRole: string; createdAt: string }[];
}
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
function WebPushCard() {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [status, setStatus] = useState<WebPushStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await api<{ data: WebPushStatus }>('notifications/web-push/status');
      setStatus(r.data);
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const subscribed = (status?.subscriptions ?? []).some(
    (s) => s.appRole === WEB_PUSH_APP_ROLE,
  );
  const subscribe = async () => {
    if (!status?.configured || !status.publicKey) return;
    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(status.publicKey) as BufferSource,
      });
      const json = subscription.toJSON();
      await api('notifications/web-push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          appRole: WEB_PUSH_APP_ROLE,
          endpoint: json.endpoint,
          keys: json.keys,
        }),
      });
      setNote(tt('admin.notifications.this-device-s-subscription-was-saved-as-preparation'));
      await load();
    } catch (e) {
      setNote(e instanceof Error ? e.message : tt('admin.notifications.could-not-subscribe'));
    } finally {
      setBusy(false);
    }
  };
  const unsubscribe = async () => {
    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await api('notifications/web-push/unsubscribe', {
          method: 'POST',
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }).catch(() => undefined);
        await subscription.unsubscribe().catch(() => false);
      }
      setNote(tt('admin.notifications.web-push-subscription-for-this-device-was-cancelled'));
      await load();
    } catch (e) {
      setNote(e instanceof Error ? e.message : tt('admin.notifications.could-not-unsubscribe'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <b>{tt('admin.notifications.web-push-notifications')}</b>
      <p className="muted small">
        {status
          ? status.messageAr
          : tt('admin.notifications.checking-web-push-status-current-notifications-are-in')}
      </p>
      <p className="muted small">
        {tt('admin.notifications.the-mute-and-quiet-hours-preferences-above-will')}</p>
      {status && !status.configured && (
        <button type="button" className="btn ghost small" disabled>
          {tt('admin.notifications.subscription-not-available-yet-preparation-only')}</button>
      )}
      {status?.configured && !subscribed && (
        <button type="button" className="btn small" disabled={busy} onClick={() => void subscribe()}>
          {tt('admin.notifications.subscribe-this-device-preparation-no-sending-yet')}</button>
      )}
      {status?.configured && subscribed && (
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => void unsubscribe()}>
          {tt('admin.notifications.unsubscribe-this-device')}</button>
      )}
      {note && <p className="muted small" role="status">{note}</p>}
    </div>
  );
}
