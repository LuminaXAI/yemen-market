'use client';
import { tt, dataText } from '@/lib/i18n';
import { useLanguage } from './language-client';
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
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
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
      setError(e instanceof Error ? e.message : tt('driver.security.could-not-load-account-security'));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try { await fn(); } catch (e) {
      showToast(e instanceof Error ? e.message : tt('driver.security.could-not-complete-the-action'), true);
    } finally { setBusy(''); }
  }

  async function revokeOne(session: SessionFamily) {
    await act(`revoke-${session.familyId}`, async () => {
      await api(`auth/sessions/${session.familyId}/revoke`, { method: 'POST', body: '{}' });
      showToast(session.isCurrent ? tt('driver.security.your-current-session-was-signed-out') : tt('driver.security.session-signed-out'));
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
      showToast(tt('driver.security.your-data-export-was-downloaded'));
      await load();
    });
  }

  if (error && !overview) {
    return (
      <section className="panel" style={{ marginTop: 22 }}>
        <h2>{tt('driver.security.my-session-security')}</h2>
        <p role="alert">{error}</p>
        <button className="btn" onClick={() => void load()}>{tt('driver.security.retry')}</button>
      </section>
    );
  }
  if (!overview) {
    return <section className="panel" style={{ marginTop: 22 }}><h2>{tt('driver.security.my-session-security')}</h2><p>{tt('driver.security.loading')}</p></section>;
  }

  return (
    <div style={{ marginTop: 22, display: 'grid', gap: 16 }}>
      <section className="panel" aria-label={tt('driver.security.my-session-security')}>
        <h2>{tt('driver.security.my-session-security-2')}</h2>
        <p>{tt('driver.security.your-account')}<b>{ACCOUNT_STATUS_LABEL[overview.accountStatus] ?? overview.accountStatus}</b>
          {' '}{tt('driver.security.your-phone')}<b dir="ltr">{overview.phoneMasked}</b>
          {overview.isDemo ? tt('driver.security.labelled-demo-account') : ''}
          {' '}{tt('driver.security.active-sessions')}<b>{overview.activeSessionFamilies}</b>
        </p>
        <p className="muted">{overview.otpNoteAr}{tt('driver.security.the-device-description-is-approximate-only-with')}</p>
        {overview.deletionScheduledAt && (
          <p role="alert">{tt('driver.security.your-account-deletion-is-scheduled-for')} {dateTime(overview.deletionScheduledAt)}{tt('driver.security.you-can-cancel-it-now-or-by')}<button
              className="btn btn-ghost btn-sm" style={{ marginInlineStart: 8 }}
              disabled={busy !== ''}
              onClick={() => void act('cancel-deletion', async () => {
                await api('account/deletion/cancel', { method: 'POST', body: '{}' });
                showToast(tt('driver.security.account-deletion-cancelled'));
                await load();
              })}
            >{tt('driver.security.cancel-deletion')}</button>
          </p>
        )}
      </section>

      <section className="panel" aria-label={tt('driver.security.my-active-sessions')}>
        <h3>{tt('driver.security.my-active-sessions')}</h3>
        {sessions.length === 0 ? (
          <p>{tt('driver.security.no-active-sessions-are-shown-sign-in')}</p>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 10 }}>
            {sessions.map((session) => (
              <li key={session.familyId} style={{ border: '1px solid var(--line,#ddd)', borderRadius: 12, padding: 12 }}>
                <b>{sessionDeviceLabel(session)}</b>
                {session.isCurrent && <span className="pill" style={{ marginInlineStart: 8 }}>{tt('driver.security.your-current-session')}</span>}
                <div className="muted small">{tt('driver.security.started')} {dateTime(session.createdAt)} {tt('driver.security.last-activity')} {dateTime(session.lastSeenAt)}
                  {' '}{tt('driver.security.idle-expiry')} {dateTime(session.idleExpiresAt)}
                  {' '}{tt('driver.security.absolute-expiry')} {dateTime(session.absoluteExpiresAt)}
                </div>
                {confirmAction === `one-${session.familyId}` ? (
                  <span>{tt('driver.security.confirm-signing-out-this-session')}<button className="btn btn-sm" disabled={busy !== ''} onClick={() => void revokeOne(session)}>{tt('driver.security.yes-sign-it-out')}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setConfirmAction('')}>{tt('driver.security.undo')}</button>
                  </span>
                ) : (
                  <button
                    className="btn btn-ghost btn-sm" disabled={busy !== ''}
                    onClick={() => setConfirmAction(`one-${session.familyId}`)}
                  >{tt('driver.security.sign-out-this-session')}</button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {confirmAction === 'others' ? (
            <span>{tt('driver.security.confirm-signing-out-all-other-sessions')}<button className="btn btn-sm" disabled={busy !== ''} onClick={() => void act('others', async () => {
                const r = await api<{ data: { revokedFamilies: number } }>(
                  'auth/sessions/revoke-others', { method: 'POST', body: '{}' },
                );
                showToast(tt('driver.security.signed-out-other-sessions', { v0: String(r.data.revokedFamilies) }));
                setConfirmAction('');
                await load();
              })}>{tt('driver.security.yes')}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirmAction('')}>{tt('driver.security.undo')}</button>
            </span>
          ) : (
            <button className="btn btn-ghost" disabled={busy !== ''} onClick={() => setConfirmAction('others')}>{tt('driver.security.sign-out-all-other-sessions')}</button>
          )}
          {confirmAction === 'all' ? (
            <span>{tt('driver.security.confirm-signing-out-all-sessions-including-the')}<button className="btn btn-sm" disabled={busy !== ''} onClick={() => void act('all', async () => {
                await api('auth/sessions/revoke-all', { method: 'POST', body: '{}' });
                showToast(tt('driver.security.all-sessions-signed-out'));
                onSignedOut();
              })}>{tt('driver.security.yes-sign-out-all')}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirmAction('')}>{tt('driver.security.undo')}</button>
            </span>
          ) : (
            <button className="btn btn-ghost" disabled={busy !== ''} onClick={() => setConfirmAction('all')}>{tt('driver.security.sign-out-all-sessions')}</button>
          )}
        </div>
      </section>

      <section className="panel" aria-label={tt('driver.security.security-alerts')}>
        <h3>{tt('driver.security.internal-security-alerts')}</h3>
        {overview.securityAlerts.length === 0 ? (
          <p>{tt('driver.security.no-security-alerts-yet-they-will-appear')}</p>
        ) : (
          <ul>
            {overview.securityAlerts.map((alert) => (
              <li key={alert.id}>{dataText(alert.titleAr, alert.titleEn)} <span className="muted small">({dateTime(alert.createdAt)})</span></li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-label={tt('driver.security.change-phone-number')}>
        <h3>{tt('driver.security.change-phone-number')}</h3>
        <p className="muted">{tt('driver.security.labelled-demo-double-verification-a-code-for')}</p>
        {!phoneChange ? (
          <form onSubmit={(e) => {
            e.preventDefault();
            void act('phone-request', async () => {
              const r = await api<{ data: typeof phoneChange }>(
                'account/phone-change/request',
                { method: 'POST', body: JSON.stringify({ newPhone: newPhone.trim() }) },
              );
              setPhoneChange(r.data);
              showToast(tt('driver.security.the-two-demo-verification-codes-were-requested'));
            });
          }}>
            <label className="field">{tt('driver.security.your-new-yemeni-number')}<input dir="ltr" inputMode="tel" placeholder="77xxxxxxx" value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)} required />
            </label>
            <button className="btn" disabled={busy !== ''} type="submit">{tt('driver.security.request-the-two-verification-codes')}</button>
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
              showToast(tt('driver.security.your-number-changed-sign-in-with-the'));
              onSignedOut();
            });
          }}>
            <p>{tt('driver.security.new-number')}<b dir="ltr">{phoneChange.newPhoneMasked}</b></p>
            {(phoneChange.devCurrentOtp || phoneChange.devNewOtp) && (
              <p className="coupon-banner">{tt('driver.security.two-demo-codes-development-only-current')}<b dir="ltr">{phoneChange.devCurrentOtp}</b>
                {' '}{tt('driver.security.new')}<b dir="ltr">{phoneChange.devNewOtp}</b>
              </p>
            )}
            <label className="field">{tt('driver.security.code-for-your-current-number')}<input dir="ltr" inputMode="numeric" maxLength={6} value={currentCode}
                onChange={(e) => setCurrentCode(e.target.value.replace(/[^\d]/g, ''))} required />
            </label>
            <label className="field">{tt('driver.security.code-for-your-new-number')}<input dir="ltr" inputMode="numeric" maxLength={6} value={newCode}
                onChange={(e) => setNewCode(e.target.value.replace(/[^\d]/g, ''))} required />
            </label>
            <button
              className="btn" type="submit"
              disabled={busy !== '' || !isValidOtpCode(currentCode) || !isValidOtpCode(newCode)}
            >{tt('driver.security.confirm-number-change')}</button>
            <button
              className="btn btn-ghost" type="button" disabled={busy !== ''}
              style={{ marginInlineStart: 8 }}
              onClick={() => void act('phone-cancel', async () => {
                await api(`account/phone-change/${phoneChange.requestId}/cancel`,
                  { method: 'POST', body: '{}' });
                setPhoneChange(null);
                showToast(tt('driver.security.phone-change-request-cancelled'));
              })}
            >{tt('driver.security.cancel-request')}</button>
          </form>
        )}
      </section>

      <section className="panel" aria-label={tt('driver.security.export-my-data')}>
        <h3>{tt('driver.security.export-my-data')}</h3>
        <p className="muted">{tt('driver.security.a-json-or-csv-file-with-your')}</p>
        <div className="row" style={{ gap: 8 }}>
          <select aria-label={tt('driver.security.export-format')} value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as 'json' | 'csv')}>
            <option value="json">JSON</option>
            <option value="csv">CSV</option>
          </select>
          <button className="btn" disabled={busy !== ''} onClick={() => void act('export', async () => {
            await api('account/data-export', {
              method: 'POST', body: JSON.stringify({ format: exportFormat }),
            });
            showToast(tt('driver.security.your-data-export-is-ready'));
            await load();
          })}>{tt('driver.security.create-export')}</button>
        </div>
        {overview.exports.length === 0 ? (
          <p>{tt('driver.security.no-exports-yet')}</p>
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
                  >{tt('driver.security.download')}</button>
                )}
                <div className="muted small">{tt('driver.security.expires')} {dateTime(item.expiresAt)} · {item.storageNoteAr}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-label={tt('driver.security.deactivate-and-delete-account')}>
        <h3>{tt('driver.security.deactivate-or-delete-the-account')}</h3>
        <p className="muted">{tt('driver.security.deactivation-stops-sign-in-and-sessions-immediately')} {overview.deletionGraceDays} {tt('driver.security.days-and-cannot-proceed-with-money-active')}</p>
        <label className="row">
          <input type="checkbox" checked={dangerConfirm}
            onChange={(e) => setDangerConfirm(e.target.checked)} />
          <span>{tt('driver.security.i-understand-the-impact-and-confirm-this')}</span>
        </label>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <button
            className="btn btn-ghost" disabled={busy !== '' || !dangerConfirm}
            onClick={() => void act('deactivate', async () => {
              await api('account/deactivate', {
                method: 'POST', body: JSON.stringify({ confirm: true }),
              });
              showToast(tt('driver.security.your-account-was-deactivated-and-your-sessions'));
              onSignedOut();
            })}
          >{tt('driver.security.deactivate-my-account')}</button>
          <button
            className="btn" disabled={busy !== '' || !dangerConfirm}
            onClick={() => void act('deletion', async () => {
              const r = await api<{ data: { scheduledAt: string } }>(
                'account/deletion/request',
                { method: 'POST', body: JSON.stringify({ confirm: true }) },
              );
              showToast(tt('driver.security.your-account-deletion-was-requested-it-runs', { v0: String(dateTime(r.data.scheduledAt)) }));
              onSignedOut();
            })}
          >{tt('driver.security.request-deletion-of-my-account')}</button>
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
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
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
      showToast(e instanceof Error ? e.message : tt('driver.security.could-not-complete-the-security-admin-action'), true);
    } finally { setBusy(false); }
  }

  return (
    <section className="panel" aria-label={tt('driver.security.account-security-administration')}>
      <h3>{tt('driver.security.account-security-administration-explicit-permission')}</h3>
      <p className="muted">{tt('driver.security.you-only-see-a-user-s-sessions')}</p>
      <label className="field">{tt('driver.security.user-id')}<input dir="ltr" value={targetId} onChange={(e) => setTargetId(e.target.value)} />
      </label>
      <label className="field">{tt('driver.security.reason-for-inspection-or-action-required')}<input value={reason} onChange={(e) => setReason(e.target.value)}
          placeholder={tt('driver.security.example-customer-reported-a-suspicious-sign-in')} />
      </label>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-ghost" disabled={busy || !targetId.trim() || reason.trim().length < 3}
          onClick={() => void run(async () => {
            const r = await api<{ data: typeof result }>(
              `admin/account-security/users/${encodeURIComponent(targetId.trim())}/sessions?reason=${encodeURIComponent(reason.trim())}`,
            );
            setResult(r.data);
          })}>{tt('driver.security.view-the-user-s-sessions')}</button>
        {canWrite && (
          <button className="btn" disabled={busy || !targetId.trim() || reason.trim().length < 3}
            onClick={() => void run(async () => {
              const r = await api<{ data: { revokedFamilies: number } }>(
                `admin/account-security/users/${encodeURIComponent(targetId.trim())}/revoke-sessions`,
                { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) },
              );
              showToast(tt('driver.security.revoked-user-sessions', { v0: String(r.data.revokedFamilies) }));
              setResult(null);
            })}>{tt('driver.security.revoke-all-their-sessions')}</button>
        )}
        <button className="btn btn-ghost" disabled={busy}
          onClick={() => void run(async () => {
            const r = await api<{ data: { events: typeof events } }>(
              'admin/account-security/events',
            );
            setEvents(r.data.events);
          })}>{tt('driver.security.latest-security-events')}</button>
        {canWrite && (
          <>
            <button className="btn btn-ghost" disabled={busy}
              onClick={() => void run(async () => {
                const r = await api<{ data: { processed: number } }>(
                  'admin/account-security/deletions/run-due',
                  { method: 'POST', body: '{}' },
                );
                showToast(tt('driver.security.processed-due-deletions', { v0: String(r.data.processed) }));
              })}>{tt('driver.security.run-due-deletions')}</button>
            <button className="btn btn-ghost" disabled={busy}
              onClick={() => void run(async () => {
                const r = await api<{ data: { expiredExports: number } }>(
                  'admin/account-security/exports/cleanup',
                  { method: 'POST', body: '{}' },
                );
                showToast(tt('driver.security.cleaned-expired-exports', { v0: String(r.data.expiredExports) }));
              })}>{tt('driver.security.clean-up-expired-exports')}</button>
          </>
        )}
      </div>
      {result && (
        <div style={{ marginTop: 12 }}>
          <p>{tt('driver.security.user')}<b dir="ltr">{result.user.phoneMasked}</b> · {result.user.role}
            {' '}· {ACCOUNT_STATUS_LABEL[result.user.accountStatus] ?? result.user.accountStatus}
            {' '}{tt('driver.security.active-sessions-2')} {result.sessions.length}
          </p>
          <ul>
            {result.sessions.map((session) => (
              <li key={session.familyId}>
                {sessionDeviceLabel(session)} {tt('driver.security.last-activity')} {dateTime(session.lastSeenAt)}
              </li>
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
