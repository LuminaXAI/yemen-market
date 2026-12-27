'use client';
import { useLanguage } from './language-client';
import { tt } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage,
  backupKindLabel,
  buildBackupScheduleBody,
  dateTime,
  formatBytes,
  opsHealthLabel,
  type OpsAlert,
  type OpsBackup,
  type OpsComponent,
} from '@/lib/logic';

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

/**
 * الدفعة 26: لوحة جاهزية تشغيل عربية RTL للمالك فقط — صحة
 * عميقة، آخر نسخة محلية مشفرة وتحققها، استعادة تجريبية
 * معزولة، أخطاء ومهام متأخرة وتخزين وأداء وتنبيهات داخلية.
 * النسخ محلية بمفتاح تجريبي موسوم وليست خارج الخادم، ولا
 * مراقبة خارجية أو SMS/FCM مدّعاة. الفرض خادمي ops:read/write
 * والواجهة تخفي أزرار الكتابة بلا صلاحية فقط.
 */
interface Health {
  status: string;
  checkedAt: string;
  environment: string;
  productionNoteAr: string;
  redisBullmqAr: string;
  components: OpsComponent[];
  environmentIssues: { code: string; name: string; messageAr: string }[];
  demoData: Record<string, number> | null;
  metrics: Record<string, unknown>;
}
interface Backups {
  schedule: { enabled: boolean; intervalHours: number; retentionCount: number; source: string };
  storageNoteAr: string;
  rpo: { targetHours: number; lastSuccessfulBackupAt: string | null; ageHours: number | null };
  rto: { targetMinutes: number; lastRestoreDrillMinutes: number | null; lastBackupDurationSeconds: number | null };
  backups: OpsBackup[];
  runs: { id: string; kind: string; status: string; backupId: string | null; startedAt: string; durationSeconds: number | null; errorCode: string | null }[];
  restoreDrills: { id: string; backupId: string; status: string; startedAt: string; durationSeconds: number | null; errorCode: string | null }[];
}
interface OpsLog {
  at: string;
  level: string;
  event: string;
  requestId: string | null;
  message: string;
}

export default function AdminOpsReadiness({
  say,
  canWrite,
}: {
  say: (msg: string, error?: boolean) => void;
  canWrite: boolean;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [health, setHealth] = useState<Health | null>(null);
  const [backups, setBackups] = useState<Backups | null>(null);
  const [alerts, setAlerts] = useState<OpsAlert[]>([]);
  const [logs, setLogs] = useState<OpsLog[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [schedule, setSchedule] = useState({ enabled: false, intervalHours: '24', retentionCount: '7' });

  const load = useCallback(async () => {
    try {
      const [h, b, a, l] = await Promise.all([
        api<{ data: Health }>('admin/ops/health'),
        api<{ data: Backups }>('admin/ops/backups'),
        api<{ data: { alerts: OpsAlert[] } }>('admin/ops/alerts'),
        api<{ data: { logs: OpsLog[] } }>('admin/ops/logs?limit=30'),
      ]);
      setHealth(h.data);
      setBackups(b.data);
      setAlerts(a.data.alerts);
      setLogs(l.data.logs);
      setSchedule({
        enabled: b.data.schedule.enabled,
        intervalHours: String(b.data.schedule.intervalHours),
        retentionCount: String(b.data.schedule.retentionCount),
      });
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.readiness.could-not-load-operations-status'), true);
    }
  }, [say]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(label: string, fn: () => Promise<unknown>) {
    if (reason.trim().length < 3) {
      say(tt('admin.readiness.write-a-clear-reason-first'), true);
      return;
    }
    setBusy(true);
    try {
      await fn();
      say(label);
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.readiness.the-action-failed'), true);
      await load().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  const activeAlerts = alerts.filter((a) => a.status === 'active');
  const outbox = health?.components.find((c) => c.key === 'outbox');
  const jobs = health?.components.find((c) => c.key === 'scheduled_jobs');

  return (
    <div>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.readiness.ops-readiness-backups-local-monitoring')}</h3>
          <span className="tag gold">{tt('admin.readiness.owner-only')}</span>
        </div>
        <p className="muted small">
          {health?.productionNoteAr ?? tt('admin.readiness.checking')}
        </p>
        <p className="muted small">{health?.redisBullmqAr}</p>
        <p className="muted small">{backups?.storageNoteAr}</p>
        <div className="grid cards">
          <div className="card">
            <b>{tt('admin.readiness.overall-status')}{health ? opsHealthLabel(health.status) : '…'}</b>
            <p className="muted small">
              {tt('admin.readiness.environment')}{health?.environment ?? '—'} {tt('admin.readiness.last-check')}{' '}
              {health ? dateTime(health.checkedAt) : '—'}
            </p>
          </div>
          <div className="card">
            <b>
              {tt('admin.readiness.last-backup')}{backups?.rpo.lastSuccessfulBackupAt
                ? dateTime(backups.rpo.lastSuccessfulBackupAt)
                : tt('admin.readiness.no-successful-backup-yet')}
            </b>
            <p className="muted small">
              {tt('admin.readiness.actual-rpo')}{backups?.rpo.ageHours ?? '—'} {tt('admin.readiness.hours-target')}{' '}
              {backups?.rpo.targetHours ?? '—'} {tt('admin.readiness.hours-last-backup-duration')}{' '}
              {backups?.rto.lastBackupDurationSeconds ?? '—'} {tt('admin.readiness.seconds')}</p>
          </div>
          <div className="card">
            <b>
              {tt('admin.readiness.last-trial-restore')}{backups?.rto.lastRestoreDrillMinutes ?? '—'} {tt('admin.readiness.minutes')}</b>
            <p className="muted small">
              {tt('admin.readiness.measured-rto-from-an-isolated-drill-target')}{backups?.rto.targetMinutes ?? '—'} {tt('admin.readiness.minutes')}</p>
          </div>
          <div className="card">
            <b>{tt('admin.readiness.active-alerts')}{activeAlerts.length}</b>
            <p className="muted small">
              {tt('admin.readiness.pending-outbox')}{String(outbox?.metrics.pending ?? '—')} {tt('admin.readiness.and-dead')}{' '}
              {String(outbox?.metrics.dead ?? '—')} {tt('admin.readiness.5xx-errors-in-the-last-10-minutes')}{' '}
              {String(health?.metrics.serverErrorsLast10Minutes ?? '—')}
            </p>
          </div>
        </div>
        <div className="filters" style={{ marginTop: 14 }}>
          <input
            placeholder={tt('admin.readiness.action-reason-required-for-backup-restore-and-scheduling')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <button className="btn ghost" onClick={() => void load()}>
            {tt('admin.readiness.re-check-health')}</button>
          {canWrite && (
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                void act(tt('admin.readiness.documented-encrypted-local-backup-completed'), () =>
                  api('admin/ops/backups/run', {
                    method: 'POST',
                    body: JSON.stringify({ reason: reason.trim() }),
                  }),
                )
              }
            >
              {tt('admin.readiness.back-up-now')}</button>
          )}
        </div>
        {!canWrite && (
          <p className="muted small">
            {tt('admin.readiness.backup-restore-and-scheduling-buttons-are-hidden-without')}</p>
        )}
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.readiness.health-components')}</h3></div>
        <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.readiness.keyboard-horizontally-scrollable-table')}>
          <table>
            <thead>
              <tr><th scope="col">{tt('admin.readiness.component')}</th><th scope="col">{tt('admin.readiness.status')}</th><th scope="col">{tt('admin.readiness.last-check-2')}</th><th scope="col">{tt('admin.readiness.time')}</th><th scope="col">{tt('admin.readiness.details')}</th></tr>
            </thead>
            <tbody>
              {(health?.components ?? []).map((c) => (
                <tr key={c.key}>
                  <td>{c.titleAr}</td>
                  <td>
                    <span className={c.status === 'ok' ? 'tag' : 'tag warn'}>
                      {opsHealthLabel(c.status)}
                    </span>
                  </td>
                  <td>{dateTime(c.checkedAt)}</td>
                  <td>{c.latencyMs === null ? '—' : `${c.latencyMs}ms`}</td>
                  <td className="small">{c.detailAr}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {jobs && (
          <p className="muted small">
            {tt('admin.readiness.standing-tasks-outbox-image-cleanup-payment-deadline-expiry')}</p>
        )}
        {(health?.environmentIssues.length ?? 0) > 0 && (
          <>
            <h4>{tt('admin.readiness.what-currently-blocks-production-mode')}</h4>
            <ul className="small">
              {health?.environmentIssues.map((issue) => (
                <li key={`${issue.code}-${issue.name}`}>
                  <b dir="ltr">{issue.name}</b>: {issue.messageAr}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.readiness.encrypted-local-backups')}</h3>
          <span className="muted small">
            {tt('admin.readiness.scheduling')}{backups?.schedule.enabled ? tt('admin.readiness.enabled') : tt('admin.readiness.not-enabled')} {tt('admin.readiness.every')}{' '}
            {backups?.schedule.intervalHours ?? '—'} {tt('admin.readiness.hours-retention')}{' '}
            {backups?.schedule.retentionCount ?? '—'} {tt('admin.readiness.source')}{backups?.schedule.source ?? '—'})
          </span>
        </div>
        {canWrite && (
          <div className="filters">
            <label className="small">
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={schedule.enabled}
                onChange={(e) => setSchedule({ ...schedule, enabled: e.target.checked })}
              />{' '}
              {tt('admin.readiness.enable-local-scheduling')}</label>
            <input
              type="number"
              min={1}
              aria-label={tt('admin.readiness.scheduling-interval-in-hours')}
              value={schedule.intervalHours}
              onChange={(e) => setSchedule({ ...schedule, intervalHours: e.target.value })}
            />
            <input
              type="number"
              min={1}
              aria-label={tt('admin.readiness.number-of-backups-retained')}
              value={schedule.retentionCount}
              onChange={(e) => setSchedule({ ...schedule, retentionCount: e.target.value })}
            />
            <button
              className="btn ghost"
              disabled={busy}
              onClick={() =>
                void act(tt('admin.readiness.local-backup-scheduling-updated'), () =>
                  api('admin/ops/backup-schedule', {
                    method: 'PATCH',
                    body: JSON.stringify(
                      buildBackupScheduleBody({ ...schedule, reason }),
                    ),
                  }),
                )
              }
            >
              {tt('admin.readiness.save-scheduling')}</button>
          </div>
        )}
        <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.readiness.keyboard-horizontally-scrollable-table')}>
          <table>
            <thead>
              <tr><th scope="col">{tt('admin.readiness.backup')}</th><th scope="col">{tt('admin.readiness.type')}</th><th scope="col">{tt('admin.readiness.date')}</th><th scope="col">{tt('admin.readiness.size')}</th><th scope="col">{tt('admin.readiness.verification')}</th><th scope="col">{tt('admin.readiness.key')}</th><th scope="col">{tt('admin.readiness.action')}</th></tr>
            </thead>
            <tbody>
              {(backups?.backups ?? []).map((b) => (
                <tr key={b.backupId}>
                  <td dir="ltr" className="small">{b.backupId}</td>
                  <td>{backupKindLabel(b.kind)}</td>
                  <td>{dateTime(b.createdAt)}</td>
                  <td>{formatBytes(b.sizeBytes)}</td>
                  <td>{b.verified ? tt('admin.readiness.documented-fingerprint') : tt('admin.readiness.not-documented')}</td>
                  <td>{b.isDemoKey ? tt('admin.readiness.labelled-demo') : tt('admin.readiness.environment')}</td>
                  <td>
                    {canWrite && (
                      <button
                        className="btn small"
                        disabled={busy}
                        onClick={() =>
                          void act(tt('admin.readiness.isolated-trial-restore-succeeded-with-full-matching'), () =>
                            api('admin/ops/restore-drill', {
                              method: 'POST',
                              body: JSON.stringify({
                                backupId: b.backupId,
                                reason: reason.trim(),
                              }),
                            }),
                          )
                        }
                      >
                        {tt('admin.readiness.isolated-trial-restore')}</button>
                    )}
                  </td>
                </tr>
              ))}
              {(backups?.backups.length ?? 0) === 0 && (
                <tr><td colSpan={7} className="muted">{tt('admin.readiness.no-local-backups-yet')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <h4>{tt('admin.readiness.latest-backup-and-restore-runs')}</h4>
        <ul className="small">
          {(backups?.runs ?? []).slice(0, 5).map((r) => (
            <li key={r.id}>
              {tt('admin.readiness.backup-2')}{backupKindLabel(r.kind)} — {r.status} — {dateTime(r.startedAt)}
              {r.durationSeconds !== null ? tt('admin.readiness.seconds-2', { v0: String(r.durationSeconds) }) : ''}
              {r.errorCode ? ` — ${r.errorCode}` : ''}
            </li>
          ))}
          {(backups?.restoreDrills ?? []).slice(0, 5).map((d) => (
            <li key={d.id}>
              {tt('admin.readiness.trial-restore')}{d.status} — {dateTime(d.startedAt)}
              {d.durationSeconds !== null ? tt('admin.readiness.seconds-2', { v0: String(d.durationSeconds) }) : ''}
              {d.errorCode ? ` — ${d.errorCode}` : ''}
            </li>
          ))}
        </ul>
      </div>

      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.readiness.internal-alerts-recent-errors')}</h3>
          <span className="muted small">{tt('admin.readiness.no-sms-fcm-external-monitoring')}</span>
        </div>
        {alerts.length === 0 && <p className="muted">{tt('admin.readiness.no-recorded-alerts')}</p>}
        <ul className="small">
          {alerts.slice(0, 10).map((a) => (
            <li key={a.id}>
              <span className={a.status === 'active' ? 'tag warn' : 'tag'}>
                {a.status === 'active' ? tt('admin.readiness.active') : tt('admin.readiness.resolved')}
              </span>{' '}
              <b>{a.titleAr}</b> — {a.detailAr} {tt('admin.readiness.repeated')}{a.occurrences}{tt('admin.readiness.last-seen')}{' '}
              {dateTime(a.lastSeenAt)})
              {canWrite && a.status === 'active' && !a.acknowledgedAt && (
                <button
                  className="btn ghost small"
                  disabled={busy}
                  onClick={() =>
                    void act(tt('admin.readiness.alert-acknowledged'), () =>
                      api(`admin/ops/alerts/${a.id}/acknowledge`, {
                        method: 'POST',
                        body: JSON.stringify({ reason: reason.trim() }),
                      }),
                    )
                  }
                >
                  {tt('admin.readiness.acknowledge')}</button>
              )}
            </li>
          ))}
        </ul>
        <h4>{tt('admin.readiness.sanitized-operations-log-latest-30')}</h4>
        <ul className="small">
          {logs.map((l, i) => (
            <li key={`${l.at}-${i}`} dir="ltr" style={{ textAlign: 'left' }}>
              {l.at} [{l.level}] {l.event} — {l.message}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
