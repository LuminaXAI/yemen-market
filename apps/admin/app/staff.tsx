'use client';
import { useLanguage } from './language-client';
import { tt } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  AUDIT_SOURCE_LABEL, STAFF_ROLE_LABEL, STAFF_STATUS_LABEL,
  apiErrorMessage, dateTime,
  type AuditEntry, type StaffInvitation, type StaffMember, type StaffRole,
} from '@/lib/logic';

/**
 * الدفعة 18: إدارة موظفي الإدارة وأدوارهم الفرعية وسجل التدقيق
 * الموحد — مالك فقط في التنقل، والفرض الحقيقي خادمياً في API.
 * الدعوة لرقم بلا حساب معلقة وتُفعَّل عند أول دخول OTP ناجح
 * (تجريبي موسوم حالياً، لا SMS مدّعى).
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

const ROLES = Object.keys(STAFF_ROLE_LABEL) as StaffRole[];

export function AdminStaff({ say }: { say: (t: string, e?: boolean) => void }) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [invitations, setInvitations] = useState<StaffInvitation[]>([]);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [phone, setPhone] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [role, setRole] = useState<StaffRole>('operations');
  const [reason, setReason] = useState<Record<string, string>>({});
  const [roleEdit, setRoleEdit] = useState<Record<string, StaffRole>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api<{ data: { staff: StaffMember[]; invitations: StaffInvitation[]; noteAr: string; noteEn?: string | null } }>('admin/staff');
      setStaff(r.data.staff);
      setInvitations(r.data.invitations);
      setNote(r.data.noteAr);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.staff.could-not-load-staff'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function act(label: string, key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
      say(label);
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.staff.the-action-failed'), true);
    } finally {
      setBusy('');
    }
  }

  if (loading) return <div className="panel"><p className="muted">{tt('admin.staff.loading-staff')}</p></div>;
  if (error) {
    return (
      <div className="panel">
        <div className="errorBox">{error}</div>
        <button className="btn" onClick={() => void load()}>{tt('admin.staff.retry')}</button>
      </div>
    );
  }

  return (
    <>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.staff.invite-admin-staff')}</h3>
          <span className="muted small">{note}</span>
        </div>
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            void act(tt('admin.staff.invitation-sent-or-existing-account-promoted'), 'invite', async () => {
              const r = await api<{ data: { noteAr: string; noteEn?: string | null } }>('admin/staff/invite', {
                method: 'POST',
                body: JSON.stringify({ phone, nameAr: nameAr || undefined, staffRole: role }),
              });
              say(r.data.noteAr);
              setPhone('');
              setNameAr('');
            });
          }}
        >
          <input placeholder={tt('admin.staff.yemeni-phone-number-77xxxxxxx')} value={phone} onChange={(e) => setPhone(e.target.value)} required />
          <input placeholder={tt('admin.staff.staff-name-optional')} value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
          <select value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
            {ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABEL[r]}</option>)}
          </select>
          <button className="btn" disabled={busy === 'invite'}>{tt('admin.staff.invite-promote')}</button>
        </form>
        <p className="muted small">
          {tt('admin.staff.an-existing-customer-account-is-promoted-immediately-and')}</p>
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.staff.staff')}</h3><span className="muted small">{tt('admin.staff.at-least-one-active-owner-always-remains')}</span></div>
        {staff.length === 0 ? (
          <div className="empty">{tt('admin.staff.no-staff-yet')}</div>
        ) : (
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.staff.keyboard-horizontally-scrollable-table')}>
            <table>
              <thead>
                <tr><th scope="col">{tt('admin.staff.staff-member')}</th><th scope="col">{tt('admin.staff.role')}</th><th scope="col">{tt('admin.staff.status')}</th><th scope="col">{tt('admin.staff.action-reason')}</th><th scope="col">{tt('admin.staff.actions')}</th></tr>
              </thead>
              <tbody>
                {staff.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <b>{m.nameAr || tt('admin.staff.admin-staff-member')}</b>{m.isSelf && <span className="tag gold">{tt('admin.staff.you')}</span>}
                      {m.isDemo && <span className="tag">{tt('admin.staff.demo')}</span>}
                      <br /><span className="muted small" dir="ltr">{m.phone}</span>
                    </td>
                    <td>
                      <span className="tag">{STAFF_ROLE_LABEL[m.staffRole]}</span>
                      <br />
                      <select
                        value={roleEdit[m.id] ?? m.staffRole}
                        onChange={(e) => setRoleEdit({ ...roleEdit, [m.id]: e.target.value as StaffRole })}
                      >
                        {ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABEL[r]}</option>)}
                      </select>
                    </td>
                    <td><span className={`tag${m.status === 'suspended' ? ' bad' : ''}`}>{STAFF_STATUS_LABEL[m.status] ?? m.status}</span></td>
                    <td>
                      <input
                        placeholder={tt('admin.staff.documented-reason-in-audit')}
                        value={reason[m.id] ?? ''}
                        onChange={(e) => setReason({ ...reason, [m.id]: e.target.value })}
                      />
                    </td>
                    <td>
                      <div className="actions">
                        <button
                          className="btn ghost small"
                          disabled={busy === m.id || (roleEdit[m.id] ?? m.staffRole) === m.staffRole || !(reason[m.id] ?? '').trim()}
                          onClick={() => void act(tt('admin.staff.staff-role-changed-and-effective-immediately'), m.id, () =>
                            api(`admin/staff/${m.id}/role`, {
                              method: 'PATCH',
                              body: JSON.stringify({ staffRole: roleEdit[m.id] ?? m.staffRole, reason: reason[m.id] }),
                            }))}
                        >{tt('admin.staff.change-role')}</button>
                        {m.status === 'active' ? (
                          <button
                            className="btn ghost small"
                            disabled={busy === m.id || !(reason[m.id] ?? '').trim()}
                            onClick={() => void act(tt('admin.staff.staff-suspended-and-their-sessions-invalidated-immediately'), m.id, () =>
                              api(`admin/staff/${m.id}/suspend`, {
                                method: 'POST',
                                body: JSON.stringify({ reason: reason[m.id] }),
                              }))}
                          >{tt('admin.staff.suspend')}</button>
                        ) : (
                          <button
                            className="btn ghost small"
                            disabled={busy === m.id}
                            onClick={() => void act(tt('admin.staff.staff-reactivated'), m.id, () =>
                              api(`admin/staff/${m.id}/reactivate`, {
                                method: 'POST',
                                body: JSON.stringify({ reason: reason[m.id] || undefined }),
                              }))}
                          >{tt('admin.staff.reactivate')}</button>
                        )}
                        <button
                          className="btn danger small"
                          disabled={busy === m.id || !(reason[m.id] ?? '').trim()}
                          onClick={() => {
                            if (window.confirm(tt('admin.staff.permanently-revoke-admin-permission-and-invalidate-sessions-the'))) {
                              void act(tt('admin.staff.staff-permission-revoked'), m.id, () =>
                                api(`admin/staff/${m.id}/revoke`, {
                                  method: 'POST',
                                  body: JSON.stringify({ reason: reason[m.id] }),
                                }));
                            }
                          }}
                        >{tt('admin.staff.revoke-permission')}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.staff.pending-invitations')}</h3><span className="muted small">{tt('admin.staff.activated-at-the-first-successful-otp-sign-in')}</span></div>
        {invitations.length === 0 ? (
          <div className="empty">{tt('admin.staff.no-pending-invitations')}</div>
        ) : (
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.staff.keyboard-horizontally-scrollable-table')}>
            <table>
              <thead><tr><th scope="col">{tt('admin.staff.number')}</th><th scope="col">{tt('admin.staff.role')}</th><th scope="col">{tt('admin.staff.expires')}</th><th scope="col">{tt('admin.staff.action')}</th></tr></thead>
              <tbody>
                {invitations.map((inv) => (
                  <tr key={inv.id}>
                    <td><b>{inv.nameAr || tt('admin.staff.invited-staff-member')}</b><br /><span className="muted small" dir="ltr">{inv.phone}</span></td>
                    <td><span className="tag">{STAFF_ROLE_LABEL[inv.staffRole]}</span></td>
                    <td>{dateTime(inv.expiresAt)}</td>
                    <td>
                      <button
                        className="btn danger small"
                        disabled={busy === inv.id}
                        onClick={() => void act(tt('admin.staff.pending-invitation-cancelled'), inv.id, () =>
                          api(`admin/staff/invitations/${inv.id}/revoke`, {
                            method: 'POST',
                            body: JSON.stringify({ reason: 'إلغاء من لوحة الإدارة' }),
                          }))}
                      >{tt('admin.staff.cancel-invitation')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

export function AdminAudit({ say }: { say: (t: string, e?: boolean) => void }) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [source, setSource] = useState('');
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [targetId, setTargetId] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const params = useCallback((p: number) => {
    const s = new URLSearchParams({ page: String(p), pageSize: '50' });
    if (source) s.set('source', source);
    if (action.trim()) s.set('action', action.trim());
    if (actor.trim()) s.set('actorUserId', actor.trim());
    if (targetId.trim()) s.set('targetId', targetId.trim());
    if (q.trim()) s.set('q', q.trim());
    if (from) s.set('from', new Date(from).toISOString());
    if (to) s.set('to', new Date(to).toISOString());
    return s;
  }, [source, action, actor, targetId, q, from, to]);

  const load = useCallback(async (p = 1) => {
    setLoading(true);
    setError('');
    try {
      const r = await api<{ data: AuditEntry[]; meta: { total: number; totalPages: number } }>(
        `admin/audit?${params(p)}`,
      );
      setRows(r.data);
      setTotal(r.meta.total);
      setTotalPages(r.meta.totalPages);
      setPage(p);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.staff.could-not-load-the-audit-log'));
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => { void load(1); }, [load]);

  async function download(format: 'csv' | 'json') {
    try {
      const s = params(1);
      s.delete('page');
      s.delete('pageSize');
      s.set('format', format);
      s.set('limit', '5000');
      const r = await fetch(`/api/admin/audit/export?${s}`);
      if (!r.ok) {
        const b = await r.json().catch(() => ({}));
        throw new Error(apiErrorMessage(b));
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `yemen-market-audit.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      say(tt('admin.staff.audit-log-exported-and-the-export-itself-recorded'));
      void load(page);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.staff.export-failed'), true);
    }
  }

  return (
    <div className="panel">
      <div className="panelHead">
        <h3>{tt('admin.staff.unified-audit-log')}</h3>
        <span className="muted small">
          {tt('admin.staff.all-existing-audit-records-with-actor-action-target')}{total}
        </span>
      </div>
      <form
        className="filters"
        onSubmit={(e) => { e.preventDefault(); void load(1); }}
      >
        <select value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">{tt('admin.staff.all-sources')}</option>
          {Object.entries(AUDIT_SOURCE_LABEL).map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
        <input placeholder={tt('admin.staff.action-e-g-staff-suspended')} value={action} onChange={(e) => setAction(e.target.value)} />
        <input placeholder={tt('admin.staff.actor-id')} value={actor} onChange={(e) => setActor(e.target.value)} />
        <input placeholder={tt('admin.staff.target-id')} value={targetId} onChange={(e) => setTargetId(e.target.value)} />
        <input placeholder={tt('admin.staff.text-search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={tt('admin.staff.from-time')} />
        <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} aria-label={tt('admin.staff.to-time')} />
        <button className="btn">{tt('admin.staff.search')}</button>
      </form>
      <div className="actions" style={{ marginBottom: 12 }}>
        <button className="btn ghost small" onClick={() => void download('csv')}>{tt('admin.staff.safe-csv-export')}</button>
        <button className="btn ghost small" onClick={() => void download('json')}>{tt('admin.staff.export-json')}</button>
        <span className="muted small">{tt('admin.staff.export-limit-5-000-rows-formula-injection-handled')}</span>
      </div>
      {loading ? (
        <p className="muted">{tt('admin.staff.loading-audit-log')}</p>
      ) : error ? (
        <>
          <div className="errorBox">{error}</div>
          <button className="btn" onClick={() => void load(1)}>{tt('admin.staff.retry')}</button>
        </>
      ) : rows.length === 0 ? (
        <div className="empty">{tt('admin.staff.no-matching-audit-results-change-the-filters')}</div>
      ) : (
        <>
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.staff.keyboard-horizontally-scrollable-table')}>
            <table>
              <thead>
                <tr><th scope="col">{tt('admin.staff.time')}</th><th scope="col">{tt('admin.staff.source')}</th><th scope="col">{tt('admin.staff.action-2')}</th><th scope="col">{tt('admin.staff.actor')}</th><th scope="col">{tt('admin.staff.target')}</th><th scope="col">{tt('admin.staff.reason')}</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.source}-${r.id}`}>
                    <td>{dateTime(r.at)}</td>
                    <td><span className="tag">{AUDIT_SOURCE_LABEL[r.source] ?? r.source}</span></td>
                    <td dir="ltr" style={{ textAlign: 'right' }}>{r.action}</td>
                    <td className="small">{r.actorUserId ?? '—'}{r.actorRole ? ` (${r.actorRole})` : ''}</td>
                    <td className="small">{r.targetType}: {r.targetId ?? '—'}</td>
                    <td className="small">{r.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions" style={{ marginTop: 14 }}>
            <button className="btn ghost small" disabled={page <= 1} onClick={() => void load(page - 1)}>{tt('admin.staff.previous')}</button>
            <span className="muted">{tt('admin.staff.page')}{page} {tt('admin.staff.of')}{totalPages}</span>
            <button className="btn ghost small" disabled={page >= totalPages} onClick={() => void load(page + 1)}>{tt('admin.staff.next')}</button>
          </div>
        </>
      )}
    </div>
  );
}
