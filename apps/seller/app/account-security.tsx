'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  ACCOUNT_STATUS_LABEL, apiErrorMessage, dateTime, exportStatusLabel,
  isValidOtpCode, sessionDeviceLabel,
  type DataExportItem, type SecurityOverview, type SessionFamily,
} from '@/lib/logic';

/**
 * الدفعة 23: «جلستي وأماني» — جلسات بعائلاتها ووصف جهاز تقريبي،
 * خروج جلسة/الأخرى/الكل، تغيير هاتف بتحقق مزدوج تجريبي موسوم،
 * تصدير بيانات برابط موقّع، تعطيل وحذف بمهلة إلغاء، وتنبيهات أمان.
 * كل فرض خادمي؛ الواجهة تعرض وتخفي فقط. لا SMS/FCM مدّعى.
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

export default function AccountSecurity({
  showToast, onSignedOut, permissions,
}: {
  showToast: (m: string, e?: boolean) => void;
  onSignedOut: () => void;
  permissions?: string[];
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [overview, setOverview] = useState<SecurityOverview | null>(null);
  const [sessions, setSessions] = useState<SessionFamily[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmAction, setConfirmAction] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [phoneChange, setPhoneChange] = useState<{
    requestId: string; devCurrentOtp?: string; devNewOtp?: string;
    newPhoneMasked: string;
  } | null>(null);
  const [currentCode, setCurrentCode] = useState('');
  const [newCode, setNewCode] = useState('');
  const [exportFormat, setExportFormat] = useState<'json' | 'csv'>('json');
  const [dangerConfirm, setDangerConfirm] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const [ov, ss] = await Promise.all([
        api<{ data: SecurityOverview }>('account/security-overview'),
        api<{ data: { sessions: SessionFamily[] } }>('auth/sessions'),
      ]);
      setOverview(ov.data);
      setSessions(ss.data.sessions);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.security.could-not-load-account-security'));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try { await fn(); } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.app.could-not-complete-the-action'), true);
    } finally { setBusy(''); }
  }

  async function revokeOne(session: SessionFamily) {
    await act(`revoke-${session.familyId}`, async () => {
      await api(`auth/sessions/${session.familyId}/revoke`, { method: 'POST', body: '{}' });
      showToast(session.isCurrent ? tt('seller.security.your-current-session-was-signed-out') : tt('seller.security.session-signed-out'));
      if (session.isCurrent) { onSignedOut(); return; }
      await load();
    });
  }

  async function downloadExport(item: DataExportItem) {
    await act(`download-${item.id}`, async () => {
      const link = await api<{ data: { downloadPath: string } }>(
        `account/data-export/${item.id}/download-link`,
        { method: 'POST', body: '{}' },
      );
      const r = await fetch(`/api/${link.data.downloadPath}`);
      if (!r.ok) throw new Error(apiErrorMessage(await r.json().catch(() => ({}))));
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `yemen-market-my-data.${item.format}`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(tt('seller.security.your-data-export-was-downloaded'));
      await load();
    });
  }

  if (error && !overview) {
    return (
      <section className="panel" style={{ marginTop: 22 }}>
        <h2>{tt('seller.security.my-session-security')}</h2>
        <p role="alert">{error}</p>
        <button className="btn" onClick={() => void load()}>{tt('seller.app.retry')}</button>
      </section>
    );
  }
  if (!overview) {
    return <section className="panel" style={{ marginTop: 22 }}><h2>{tt('seller.security.my-session-security')}</h2><p>{tt('seller.security.loading')}</p></section>;
  }

  return (
    <div style={{ marginTop: 22, display: 'grid', gap: 16 }}>
      <section className="panel" aria-label={tt('seller.security.my-session-security')}>
        <h2>{tt('seller.security.my-session-security-2')}</h2>
        <p>
          {tt('seller.security.your-account')}<b>{ACCOUNT_STATUS_LABEL[overview.accountStatus] ?? overview.accountStatus}</b>
          {tt('seller.security.your-phone', { v0: String(' ') })}<b dir="ltr">{overview.phoneMasked}</b>
          {overview.isDemo ? tt('seller.security.labelled-demo-account') : ''}
          {tt('seller.security.active-sessions', { v0: String(' ') })}<b>{overview.activeSessionFamilies}</b>
        </p>
        <p className="muted">{tt('seller.security.device-description-is-approximate-only-with-no', { v0: String(overview.otpNoteAr) })}</p>
        {overview.deletionScheduledAt && (
          <p role="alert">
            {tt('seller.security.your-account-deletion-is-scheduled-for-you', { v0: String(dateTime(overview.deletionScheduledAt)) })}<button
              className="btn btn-ghost btn-sm" style={{ marginInlineStart: 8 }}
              disabled={busy !== ''}
              onClick={() => void act('cancel-deletion', async () => {
                await api('account/deletion/cancel', { method: 'POST', body: '{}' });
                showToast(tt('seller.security.account-deletion-cancelled'));
                await load();
              })}
            >{tt('seller.security.cancel-deletion')}</button>
          </p>
        )}
      </section>

      <section className="panel" aria-label={tt('seller.security.my-active-sessions')}>
        <h3>{tt('seller.security.my-active-sessions')}</h3>
        {sessions.length === 0 ? (
          <p>{tt('seller.security.no-active-sessions-are-shown-sign-in')}</p>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 10 }}>
            {sessions.map((session) => (
              <li key={session.familyId} style={{ border: '1px solid var(--line,#ddd)', borderRadius: 12, padding: 12 }}>
                <b>{sessionDeviceLabel(session)}</b>
                {session.isCurrent && <span className="pill" style={{ marginInlineStart: 8 }}>{tt('seller.security.your-current-session')}</span>}
                <div className="muted small">
                  {tt('seller.security.started-last-activity-expires-when-idle-and', { v0: String(dateTime(session.createdAt)), v1: String(dateTime(session.lastSeenAt)), v2: String(' '), v3: String(dateTime(session.idleExpiresAt)), v4: String(' '), v5: String(dateTime(session.absoluteExpiresAt)) })}</div>
                {confirmAction === `one-${session.familyId}` ? (
                  <span>
                    {tt('seller.security.confirm-signing-out-this-session')}<button className="btn btn-sm" disabled={busy !== ''} onClick={() => void revokeOne(session)}>{tt('seller.security.yes-sign-it-out')}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setConfirmAction('')}>{tt('seller.security.undo')}</button>
                  </span>
                ) : (
                  <button
                    className="btn btn-ghost btn-sm" disabled={busy !== ''}
                    onClick={() => setConfirmAction(`one-${session.familyId}`)}
                  >{tt('seller.security.sign-out-this-session')}</button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {confirmAction === 'others' ? (
            <span>{tt('seller.security.confirm-signing-out-all-other-sessions')}<button className="btn btn-sm" disabled={busy !== ''} onClick={() => void act('others', async () => {
                const r = await api<{ data: { revokedFamilies: number } }>(
                  'auth/sessions/revoke-others', { method: 'POST', body: '{}' },
                );
                showToast(tt('seller.security.signed-out-other-session-s', { v0: String(r.data.revokedFamilies) }));
                setConfirmAction('');
                await load();
              })}>{tt('seller.security.yes')}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirmAction('')}>{tt('seller.security.undo')}</button>
            </span>
          ) : (
            <button className="btn btn-ghost" disabled={busy !== ''} onClick={() => setConfirmAction('others')}>
              {tt('seller.security.sign-out-all-other-sessions')}</button>
          )}
          {confirmAction === 'all' ? (
            <span>{tt('seller.security.confirm-signing-out-all-sessions-including-the')}<button className="btn btn-sm" disabled={busy !== ''} onClick={() => void act('all', async () => {
                await api('auth/sessions/revoke-all', { method: 'POST', body: '{}' });
                showToast(tt('seller.security.all-sessions-signed-out'));
                onSignedOut();
              })}>{tt('seller.security.yes-sign-out-all')}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirmAction('')}>{tt('seller.security.undo')}</button>
            </span>
          ) : (
            <button className="btn btn-ghost" disabled={busy !== ''} onClick={() => setConfirmAction('all')}>
              {tt('seller.security.sign-out-all-sessions')}</button>
          )}
        </div>
      </section>

      <section className="panel" aria-label={tt('seller.security.security-alerts')}>
        <h3>{tt('seller.security.internal-security-alerts')}</h3>
        {overview.securityAlerts.length === 0 ? (
          <p>{tt('seller.security.no-security-alerts-yet-they-will-appear')}</p>
        ) : (
          <ul>
            {overview.securityAlerts.map((alert) => (
              <li key={alert.id}>{dataText(alert.titleAr, alert.titleEn)} <span className="muted small">({dateTime(alert.createdAt)})</span></li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-label={tt('seller.security.change-phone-number')}>
        <h3>{tt('seller.security.change-phone-number')}</h3>
        <p className="muted">
          {tt('seller.security.labelled-demo-double-verification-a-code-for')}</p>
        {!phoneChange ? (
          <form onSubmit={(e) => {
            e.preventDefault();
            void act('phone-request', async () => {
              const r = await api<{ data: typeof phoneChange }>(
                'account/phone-change/request',
                { method: 'POST', body: JSON.stringify({ newPhone: newPhone.trim() }) },
              );
              setPhoneChange(r.data);
              showToast(tt('seller.security.the-two-demo-verification-codes-were-requested'));
            });
          }}>
            <label className="field">{tt('seller.security.your-new-yemeni-number')}<input dir="ltr" inputMode="tel" placeholder="77xxxxxxx" value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)} required />
            </label>
            <button className="btn" disabled={busy !== ''} type="submit">{tt('seller.security.request-the-two-verification-codes')}</button>
          </form>
        ) : (
          <form onSubmit={(e) => {
            e.preventDefault();
            void act('phone-verify', async () => {
              await api('account/phone-change/verify', {
                method: 'POST',
                body: JSON.stringify({
                  requestId: phoneChange.requestId,
                  currentCode: currentCode.trim(),
                  newCode: newCode.trim(),
                }),
              });
              showToast(tt('seller.security.your-number-changed-sign-in-with-the'));
              onSignedOut();
            });
          }}>
            <p>{tt('seller.security.new-number')}<b dir="ltr">{phoneChange.newPhoneMasked}</b></p>
            {(phoneChange.devCurrentOtp || phoneChange.devNewOtp) && (
              <p className="coupon-banner">
                {tt('seller.security.two-demo-codes-development-only-current')}<b dir="ltr">{phoneChange.devCurrentOtp}</b>
                {tt('seller.security.new', { v0: String(' ') })}<b dir="ltr">{phoneChange.devNewOtp}</b>
              </p>
            )}
            <label className="field">{tt('seller.security.code-for-your-current-number')}<input dir="ltr" inputMode="numeric" maxLength={6} value={currentCode}
                onChange={(e) => setCurrentCode(e.target.value.replace(/[^\d]/g, ''))} required />
            </label>
            <label className="field">{tt('seller.security.code-for-your-new-number')}<input dir="ltr" inputMode="numeric" maxLength={6} value={newCode}
                onChange={(e) => setNewCode(e.target.value.replace(/[^\d]/g, ''))} required />
            </label>
            <button
              className="btn" type="submit"
              disabled={busy !== '' || !isValidOtpCode(currentCode) || !isValidOtpCode(newCode)}
            >{tt('seller.security.confirm-number-change')}</button>
            <button
              className="btn btn-ghost" type="button" disabled={busy !== ''}
              style={{ marginInlineStart: 8 }}
              onClick={() => void act('phone-cancel', async () => {
                await api(`account/phone-change/${phoneChange.requestId}/cancel`,
                  { method: 'POST', body: '{}' });
                setPhoneChange(null);
                showToast(tt('seller.security.phone-change-request-cancelled'));
              })}
            >{tt('seller.security.cancel-request')}</button>
          </form>
        )}
      </section>

      <section className="panel" aria-label={tt('seller.security.export-my-data')}>
        <h3>{tt('seller.security.export-my-data')}</h3>
        <p className="muted">
          {tt('seller.security.a-json-or-csv-file-with-your')}</p>
        <div className="row" style={{ gap: 8 }}>
          <select aria-label={tt('seller.security.export-format')} value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as 'json' | 'csv')}>
            <option value="json">JSON</option>
            <option value="csv">CSV</option>
          </select>
          <button className="btn" disabled={busy !== ''} onClick={() => void act('export', async () => {
            await api('account/data-export', {
              method: 'POST', body: JSON.stringify({ format: exportFormat }),
            });
            showToast(tt('seller.security.your-data-export-is-ready'));
            await load();
          })}>{tt('seller.security.create-export')}</button>
        </div>
        {overview.exports.length === 0 ? (
          <p>{tt('seller.security.no-exports-yet')}</p>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
            {overview.exports.map((item) => (
              <li key={item.id}>
                <b>{item.format.toUpperCase()}</b> · {exportStatusLabel(item.status)}
                {' '}· {dateTime(item.createdAt)}
                {item.sizeBytes !== null && <> · {Math.ceil(item.sizeBytes / 1024)}KB</>}
                {item.status === 'ready' && (
                  <button
                    className="btn btn-ghost btn-sm" style={{ marginInlineStart: 8 }}
                    disabled={busy !== ''} onClick={() => void downloadExport(item)}
                  >{tt('seller.security.download')}</button>
                )}
                <div className="muted small">{tt('seller.security.expires', { v0: String(dateTime(item.expiresAt)), v1: String(item.storageNoteAr) })}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-label={tt('seller.security.deactivate-and-delete-account')}>
        <h3>{tt('seller.security.deactivate-or-delete-the-account')}</h3>
        <p className="muted">
          {tt('seller.security.deactivation-stops-sign-in-and-sessions-immediately', { v0: String(overview.deletionGraceDays) })}</p>
        <label className="row">
          <input type="checkbox" checked={dangerConfirm}
            onChange={(e) => setDangerConfirm(e.target.checked)} />
          <span>{tt('seller.security.i-understand-the-impact-and-confirm-this')}</span>
        </label>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <button
            className="btn btn-ghost" disabled={busy !== '' || !dangerConfirm}
            onClick={() => void act('deactivate', async () => {
              await api('account/deactivate', {
                method: 'POST', body: JSON.stringify({ confirm: true }),
              });
              showToast(tt('seller.security.your-account-was-deactivated-and-your-sessions'));
              onSignedOut();
            })}
          >{tt('seller.security.deactivate-my-account')}</button>
          <button
            className="btn" disabled={busy !== '' || !dangerConfirm}
            onClick={() => void act('deletion', async () => {
              const r = await api<{ data: { scheduledAt: string } }>(
                'account/deletion/request',
                { method: 'POST', body: JSON.stringify({ confirm: true }) },
              );
              showToast(tt('seller.security.your-account-deletion-was-requested-it-will', { v0: String(dateTime(r.data.scheduledAt)) }));
              onSignedOut();
            })}
          >{tt('seller.security.request-deletion-of-my-account')}</button>
        </div>
      </section>

      {permissions?.includes('security:read') && (
        <AdminSecurityPanel showToast={showToast} canWrite={permissions.includes('security:write')} />
      )}
    </div>
  );
}

/** إدارة أمن للمالك بصلاحية صريحة: جلسات مستخدم بسبب وتدقيق. */
function AdminSecurityPanel({
  showToast, canWrite,
}: {
  showToast: (m: string, e?: boolean) => void;
  canWrite: boolean;
}) {
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<{
    user: { phoneMasked: string; role: string; accountStatus: string };
    sessions: SessionFamily[];
  } | null>(null);
  const [events, setEvents] = useState<Array<{
    id: string; action: string; reason: string | null; at: string;
    targetUserId: string | null;
  }>>([]);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.security.could-not-complete-the-security-admin-action'), true);
    } finally { setBusy(false); }
  }

  return (
    <section className="panel" aria-label={tt('seller.security.account-security-administration')}>
      <h3>{tt('seller.security.account-security-administration-explicit-permission')}</h3>
      <p className="muted">
        {tt('seller.security.you-only-see-a-user-s-sessions')}</p>
      <label className="field">{tt('seller.security.user-id')}<input dir="ltr" value={targetId} onChange={(e) => setTargetId(e.target.value)} />
      </label>
      <label className="field">{tt('seller.security.reason-for-inspection-or-action-required')}<input value={reason} onChange={(e) => setReason(e.target.value)}
          placeholder={tt('seller.security.example-customer-reported-a-suspicious-sign-in')} />
      </label>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-ghost" disabled={busy || !targetId.trim() || reason.trim().length < 3}
          onClick={() => void run(async () => {
            const r = await api<{ data: typeof result }>(
              `admin/account-security/users/${encodeURIComponent(targetId.trim())}/sessions?reason=${encodeURIComponent(reason.trim())}`,
            );
            setResult(r.data);
          })}>{tt('seller.security.view-the-user-s-sessions')}</button>
        {canWrite && (
          <button className="btn" disabled={busy || !targetId.trim() || reason.trim().length < 3}
            onClick={() => void run(async () => {
              const r = await api<{ data: { revokedFamilies: number } }>(
                `admin/account-security/users/${encodeURIComponent(targetId.trim())}/revoke-sessions`,
                { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) },
              );
              showToast(tt('seller.security.revoked-of-the-user-s-session-s', { v0: String(r.data.revokedFamilies) }));
              setResult(null);
            })}>{tt('seller.security.revoke-all-their-sessions')}</button>
        )}
        <button className="btn btn-ghost" disabled={busy}
          onClick={() => void run(async () => {
            const r = await api<{ data: { events: typeof events } }>(
              'admin/account-security/events',
            );
            setEvents(r.data.events);
          })}>{tt('seller.security.latest-security-events')}</button>
        {canWrite && (
          <>
            <button className="btn btn-ghost" disabled={busy}
              onClick={() => void run(async () => {
                const r = await api<{ data: { processed: number } }>(
                  'admin/account-security/deletions/run-due',
                  { method: 'POST', body: '{}' },
                );
                showToast(tt('seller.security.processed-due-deletion-s', { v0: String(r.data.processed) }));
              })}>{tt('seller.security.run-due-deletions')}</button>
            <button className="btn btn-ghost" disabled={busy}
              onClick={() => void run(async () => {
                const r = await api<{ data: { expiredExports: number } }>(
                  'admin/account-security/exports/cleanup',
                  { method: 'POST', body: '{}' },
                );
                showToast(tt('seller.security.cleaned-up-expired-export-s', { v0: String(r.data.expiredExports) }));
              })}>{tt('seller.security.clean-up-expired-exports')}</button>
          </>
        )}
      </div>
      {result && (
        <div style={{ marginTop: 12 }}>
          <p>
            {tt('seller.security.user')}<b dir="ltr">{result.user.phoneMasked}</b> · {result.user.role}
            {' '}· {ACCOUNT_STATUS_LABEL[result.user.accountStatus] ?? result.user.accountStatus}
            {tt('seller.security.active-sessions-2', { v0: String(' '), v1: String(result.sessions.length) })}</p>
          <ul>
            {result.sessions.map((session) => (
              <li key={session.familyId}>
                {tt('seller.security.last-activity', { v0: String(sessionDeviceLabel(session)), v1: String(dateTime(session.lastSeenAt)) })}</li>
            ))}
          </ul>
        </div>
      )}
      {events.length > 0 && (
        <ul style={{ marginTop: 12 }}>
          {events.slice(0, 20).map((event) => (
            <li key={event.id}>
              <b dir="ltr">{event.action}</b> · {dateTime(event.at)}
              {event.reason ? ` · ${event.reason}` : ''}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
