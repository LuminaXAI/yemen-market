'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildSchedulerRunsQuery, canControlSchedulerJob,
  dateTime, hasPerm, isValidSchedulerInterval, schedulerIntervalLabel,
  schedulerResultLabel, schedulerRunRetryable,
  SCHEDULER_ACTION_LABEL, SCHEDULER_RUN_STATUS_LABEL,
  SCHEDULER_SCOPE_LABEL, SCHEDULER_TRIGGER_LABEL,
  type SchedulerJob, type SchedulerRun, type SchedulerRunFilter,
} from '@/lib/logic';

/**
 * الدفعة 37: قسم «الجدولة والأعمال الداخلية» عربي RTL — كتالوج
 * أعمال آمنة ثابت في الكود بلا أعمال حرة ولا أعمال مالية
 * تلقائية، تفعيل/إيقاف وفترة ونطاق بسبب موثق، تشغيل الآن، سجل
 * تشغيلات بفلاتر ونتيجة عدّادات وخطأ منقّى وإعادة محاولة،
 * وملخص عدّادات وحالة مؤقّت. بقدر الصلاحية: قراءة فقط لمن لا
 * يملك scheduler:write، والأعمال الحساسة موسومة وتتطلب
 * صلاحيتها الإضافية (الخادم يفرض، الواجهة تخفي فقط). بلا رموز
 * جلسة في الجسم عبر BFF الإدارة القائم (admin/ مسموحة أصلاً).
 */

interface JobsPayload {
  jobs: SchedulerJob[];
  summary: {
    totalJobs: number; enabledJobs: number; disabledJobs: number;
    activeRuns: number; runsByStatus: Record<string, number>;
  };
  timer: {
    enabled: boolean; tickSeconds: number;
    lastTickAt: string | null; noteAr: string; noteEn?: string | null;
  };
  noteAr: string; noteEn?: string | null;
}
interface AuditRow {
  id: string; jobKey: string | null; action: string;
  actorRole: string | null; reason: string | null; at: string;
}

async function fetchJson(path: string, init: RequestInit = {}) {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as {
    data: never;
    meta?: { total: number; totalPages: number; page: number };
  };
}

const EMPTY_FILTER: SchedulerRunFilter = {
  jobKey: '', status: '', trigger: '', scope: '', page: 1,
};

export default function AdminScheduler(
  { say, permissions }: {
    say: (m: string, e?: boolean) => void;
    permissions?: string[];
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const canWrite = hasPerm(permissions, 'scheduler:write');
  const [payload, setPayload] = useState<JobsPayload | null>(null);
  const [runs, setRuns] = useState<SchedulerRun[] | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [filter, setFilter] = useState<SchedulerRunFilter>(EMPTY_FILTER);
  const [applied, setApplied] = useState<SchedulerRunFilter>(EMPTY_FILTER);
  const [totalPages, setTotalPages] = useState(1);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [edits, setEdits] = useState<
    Record<string, { intervalMinutes: string; scope: string }>
  >({});

  const load = useCallback(async (f: SchedulerRunFilter) => {
    setLoading(true);
    try {
      const [jobsRes, runsRes, auditRes] = await Promise.all([
        fetchJson('admin/scheduler/jobs'),
        fetchJson(`admin/scheduler/runs${buildSchedulerRunsQuery(f)}`),
        fetchJson('admin/scheduler/audit?page=1&pageSize=20'),
      ]);
      const data = jobsRes.data as JobsPayload;
      setPayload(data);
      setEdits(Object.fromEntries(data.jobs.map((job) => [
        job.key,
        { intervalMinutes: String(job.intervalMinutes), scope: job.scope },
      ])));
      setRuns(runsRes.data as SchedulerRun[]);
      setTotalPages(runsRes.meta?.totalPages ?? 1);
      setAudit(auditRes.data as AuditRow[]);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.scheduler.could-not-load-the-scheduler'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(applied); }, [applied, load]);

  const act = async (
    path: string,
    body: Record<string, unknown>,
    done: string,
    method = 'POST',
  ) => {
    if (reason.trim().length < 3) {
      say(tt('admin.scheduler.write-a-documented-reason-first-3-characters'), true);
      return;
    }
    setBusy(true);
    try {
      await fetchJson(path, {
        method,
        body: JSON.stringify({ ...body, reason: reason.trim() }),
      });
      say(done);
      await load(applied);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.scheduler.could-not-complete-the-action'), true);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !payload) {
    return (
      <div className="loading" role="status" aria-live="polite" aria-busy="true">
        <p>{tt('admin.scheduler.loading-scheduler-internal-jobs')}</p>
      </div>
    );
  }
  if (error && !payload) {
    return (
      <div className="panel" role="alert">
        <p>{error}</p>
        <button className="btn" type="button" onClick={() => void load(applied)}>
          {tt('admin.scheduler.retry')}</button>
      </div>
    );
  }
  if (!payload) return null;

  const { summary, timer } = payload;
  return (
    <div>
      <div className="panel">
        <h2>{tt('admin.scheduler.scheduler-internal-jobs')}</h2>
        <p className="muted">{dataText(payload.noteAr, payload.noteEn)}</p>
        <p>
          {tt('admin.scheduler.enabled-jobs')}{summary.enabledJobs} {tt('admin.scheduler.of')}{summary.totalJobs}
          {' '}{tt('admin.scheduler.active-runs')}{summary.activeRuns}
          {' '}{tt('admin.scheduler.succeeded')}{summary.runsByStatus.succeeded ?? 0}
          {' '}{tt('admin.scheduler.failed')}{summary.runsByStatus.failed ?? 0}
          {' '}{tt('admin.scheduler.dead')}{summary.runsByStatus.dead ?? 0}
        </p>
        <p className="muted">
          {tt('admin.scheduler.timer')}{timer.enabled ? tt('admin.scheduler.runs-every-seconds', { v0: String(timer.tickSeconds) }) : tt('admin.scheduler.disabled-in-this-environment')}
          {timer.lastTickAt ? tt('admin.scheduler.last-tick', { v0: String(dateTime(timer.lastTickAt)) }) : ''}
          {' '}— {dataText(timer.noteAr, timer.noteEn)}
        </p>
        {!canWrite && (
          <p className="muted">
            {tt('admin.scheduler.your-permission-is-read-only-for-the-scheduler')}</p>
        )}
        {canWrite && (
          <div className="filters">
            <label>
              {tt('admin.scheduler.documented-reason-for-every-action')}<input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={tt('admin.scheduler.example-weekly-operational-review')}
                maxLength={500}
              />
            </label>
            <button
              className="btn ghost"
              type="button"
              disabled={busy}
              onClick={() => void act(
                'admin/scheduler/tick', {}, tt('admin.scheduler.manual-tick-completed'),
              )}
            >
              {tt('admin.scheduler.manual-tick-now')}</button>
            <button
              className="btn ghost"
              type="button"
              disabled={busy}
              onClick={() => void load(applied)}
            >
              {tt('admin.scheduler.refresh')}</button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>

      <div className="panel">
        <h3>{tt('admin.scheduler.safe-jobs')}</h3>
        {payload.jobs.length === 0 ? (
          <p className="muted">{tt('admin.scheduler.no-jobs-yet')}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{tt('admin.scheduler.job')}</th>
                  <th scope="col">{tt('admin.scheduler.status')}</th>
                  <th scope="col">{tt('admin.scheduler.interval')}</th>
                  <th scope="col">{tt('admin.scheduler.scope')}</th>
                  <th scope="col">{tt('admin.scheduler.last-run')}</th>
                  <th scope="col">{tt('admin.scheduler.next-run')}</th>
                  <th scope="col">{tt('admin.scheduler.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {payload.jobs.map((job) => {
                  const edit = edits[job.key] ?? {
                    intervalMinutes: String(job.intervalMinutes),
                    scope: job.scope,
                  };
                  const controllable = canControlSchedulerJob(permissions, job);
                  return (
                    <tr key={job.key}>
                      <td>
                        <b>{dataText(job.titleAr, job.titleEn)}</b>
                        <div className="muted" dir="ltr">{job.key}</div>
                        <div className="muted">{dataText(job.descriptionAr, job.descriptionEn)}</div>
                        {job.sensitive && (
                          <span className="tag gold">
                            {tt('admin.scheduler.sensitive-requires')}{job.requiredPermission}
                          </span>
                        )}
                        {dataText(job.warningAr, job.warningEn) && (
                          <div role="note"><b>{dataText(job.warningAr, job.warningEn)}</b></div>
                        )}
                      </td>
                      <td>
                        {job.enabled ? tt('admin.scheduler.enabled') : tt('admin.scheduler.disabled')}
                        {job.activeRunStatus && (
                          <div className="muted">
                            {tt('admin.scheduler.active')}{SCHEDULER_RUN_STATUS_LABEL[job.activeRunStatus]
                              ?? job.activeRunStatus}
                          </div>
                        )}
                      </td>
                      <td>
                        {schedulerIntervalLabel(job.intervalMinutes)}
                        {controllable && (
                          <input
                            aria-label={tt('admin.scheduler.interval-for-in-minutes', { v0: String(dataText(job.titleAr, job.titleEn)) })}
                            type="number"
                            min={5}
                            max={43200}
                            value={edit.intervalMinutes}
                            onChange={(e) => setEdits({
                              ...edits,
                              [job.key]: { ...edit, intervalMinutes: e.target.value },
                            })}
                            style={{ maxWidth: 110 }}
                          />
                        )}
                      </td>
                      <td>
                        {SCHEDULER_SCOPE_LABEL[job.scope] ?? job.scope}
                        {!job.scopeApplicable && (
                          <div className="muted">{tt('admin.scheduler.scope-is-recorded-and-does-not-change-this')}</div>
                        )}
                        {controllable && (
                          <select
                            aria-label={tt('admin.scheduler.scope-for', { v0: String(dataText(job.titleAr, job.titleEn)) })}
                            value={edit.scope}
                            onChange={(e) => setEdits({
                              ...edits,
                              [job.key]: { ...edit, scope: e.target.value },
                            })}
                          >
                            <option value="all">{tt('admin.scheduler.all')}</option>
                            <option value="demo">{tt('admin.scheduler.labelled-demo')}</option>
                            <option value="real">{tt('admin.scheduler.real')}</option>
                          </select>
                        )}
                      </td>
                      <td>
                        {job.lastRunAt ? dateTime(job.lastRunAt) : tt('admin.scheduler.not-run-yet')}
                        {job.lastStatus && (
                          <div className="muted">
                            {SCHEDULER_RUN_STATUS_LABEL[job.lastStatus]
                              ?? job.lastStatus}
                          </div>
                        )}
                      </td>
                      <td>
                        {job.enabled && job.nextRunAt
                          ? dateTime(job.nextRunAt)
                          : '—'}
                      </td>
                      <td>
                        {controllable ? (
                          <div>
                            <button
                              className="btn small"
                              type="button"
                              disabled={busy}
                              onClick={() => void act(
                                `admin/scheduler/jobs/${job.key}/run`,
                                {},
                                tt('admin.scheduler.run-of-finished-review-the-runs-log', { v0: String(dataText(job.titleAr, job.titleEn)) }),
                              )}
                            >
                              {tt('admin.scheduler.run-now')}</button>{' '}
                            <button
                              className="btn ghost small"
                              type="button"
                              disabled={busy}
                              onClick={() => void act(
                                `admin/scheduler/jobs/${job.key}`,
                                { enabled: !job.enabled, version: job.version },
                                job.enabled
                                  ? tt('admin.scheduler.stopped', { v0: String(dataText(job.titleAr, job.titleEn)) })
                                  : tt('admin.scheduler.enabled-first-run-after-a-full-interval', { v0: String(dataText(job.titleAr, job.titleEn)) }),
                                'PATCH',
                              )}
                            >
                              {job.enabled ? tt('admin.scheduler.off') : tt('admin.scheduler.enable')}
                            </button>{' '}
                            <button
                              className="btn ghost small"
                              type="button"
                              disabled={busy
                                || !isValidSchedulerInterval(edit.intervalMinutes)}
                              onClick={() => void act(
                                `admin/scheduler/jobs/${job.key}`,
                                {
                                  intervalMinutes: Number(edit.intervalMinutes),
                                  scope: edit.scope,
                                  version: job.version,
                                },
                                tt('admin.scheduler.settings-for-updated', { v0: String(dataText(job.titleAr, job.titleEn)) }),
                                'PATCH',
                              )}
                            >
                              {tt('admin.scheduler.save-interval-scope')}</button>
                          </div>
                        ) : (
                          <span className="muted">
                            {canWrite
                              ? tt('admin.scheduler.you-lack-permission-for-this-sensitive-job')
                              : tt('admin.scheduler.read-only')}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel">
        <h3>{tt('admin.scheduler.runs-log')}</h3>
        <div className="filters">
          <label>
            {tt('admin.scheduler.job')}<select
              value={filter.jobKey}
              onChange={(e) => setFilter({ ...filter, jobKey: e.target.value })}
            >
              <option value="">{tt('admin.scheduler.all-jobs')}</option>
              {payload.jobs.map((job) => (
                <option key={job.key} value={job.key}>{dataText(job.titleAr, job.titleEn)}</option>
              ))}
            </select>
          </label>
          <label>
            {tt('admin.scheduler.status')}<select
              value={filter.status}
              onChange={(e) => setFilter({ ...filter, status: e.target.value })}
            >
              <option value="">{tt('admin.scheduler.all-statuses')}</option>
              {Object.entries(SCHEDULER_RUN_STATUS_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            {tt('admin.scheduler.trigger')}<select
              value={filter.trigger}
              onChange={(e) => setFilter({ ...filter, trigger: e.target.value })}
            >
              <option value="">{tt('admin.scheduler.all')}</option>
              {Object.entries(SCHEDULER_TRIGGER_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            {tt('admin.scheduler.scope')}<select
              value={filter.scope}
              onChange={(e) => setFilter({ ...filter, scope: e.target.value })}
            >
              <option value="">{tt('admin.scheduler.all')}</option>
              <option value="all">{tt('admin.scheduler.all-recorded')}</option>
              <option value="demo">{tt('admin.scheduler.labelled-demo')}</option>
              <option value="real">{tt('admin.scheduler.real')}</option>
            </select>
          </label>
          <button
            className="btn"
            type="button"
            onClick={() => setApplied({ ...filter, page: 1 })}
          >
            {tt('admin.scheduler.apply-filters')}</button>
        </div>
        {!runs || runs.length === 0 ? (
          <p className="muted">{tt('admin.scheduler.no-matching-runs-yet')}</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{tt('admin.scheduler.job')}</th>
                  <th scope="col">{tt('admin.scheduler.status')}</th>
                  <th scope="col">{tt('admin.scheduler.trigger-attempt')}</th>
                  <th scope="col">{tt('admin.scheduler.scope')}</th>
                  <th scope="col">{tt('admin.scheduler.started-finished')}</th>
                  <th scope="col">{tt('admin.scheduler.result-or-error')}</th>
                  <th scope="col">{tt('admin.scheduler.action')}</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  const job = payload.jobs.find((j) => j.key === run.jobKey);
                  const retryable = schedulerRunRetryable(run.status)
                    && job
                    && canControlSchedulerJob(permissions, job);
                  return (
                    <tr key={run.id}>
                      <td>
                        {dataText(job?.titleAr, job?.titleEn) || run.jobKey}
                        <div className="muted" dir="ltr">#{run.seq}</div>
                      </td>
                      <td>
                        {SCHEDULER_RUN_STATUS_LABEL[run.status] ?? run.status}
                      </td>
                      <td>
                        {SCHEDULER_TRIGGER_LABEL[run.trigger] ?? run.trigger}
                        {' '}{tt('admin.scheduler.attempt')}{run.attempt}/{run.maxAttempts}
                        <div className="muted">
                          {run.actorRole ?? 'system/scheduler'}
                        </div>
                      </td>
                      <td>{SCHEDULER_SCOPE_LABEL[run.scope] ?? run.scope}</td>
                      <td>
                        {run.startedAt ? dateTime(run.startedAt) : tt('admin.scheduler.not-started')}
                        {run.finishedAt && (
                          <div className="muted">
                            {tt('admin.scheduler.finished')}{dateTime(run.finishedAt)}
                            {run.durationMs !== null
                              ? ` · ${run.durationMs}ms`
                              : ''}
                          </div>
                        )}
                        {run.status === 'queued' && (
                          <div className="muted">
                            {tt('admin.scheduler.available')}{dateTime(run.availableAt)}
                          </div>
                        )}
                      </td>
                      <td>
                        {run.errorCode ? (
                          <span>
                            <span dir="ltr">{run.errorCode}</span>
                            {run.errorMessage ? ` — ${run.errorMessage}` : ''}
                          </span>
                        ) : (
                          schedulerResultLabel(run.result)
                        )}
                        {run.reason && (
                          <div className="muted">{tt('admin.scheduler.reason')}{run.reason}</div>
                        )}
                      </td>
                      <td>
                        {retryable ? (
                          <button
                            className="btn ghost small"
                            type="button"
                            disabled={busy}
                            onClick={() => void act(
                              `admin/scheduler/runs/${run.id}/retry`,
                              {},
                              tt('admin.scheduler.retry-finished-review-the-log'),
                            )}
                          >
                            {tt('admin.scheduler.retry-2')}</button>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="filters">
          <button
            className="btn ghost small"
            type="button"
            disabled={applied.page <= 1}
            onClick={() => setApplied({ ...applied, page: applied.page - 1 })}
          >
            {tt('admin.scheduler.previous')}</button>
          <span>{tt('admin.scheduler.page')}{applied.page} {tt('admin.scheduler.of')}{totalPages}</span>
          <button
            className="btn ghost small"
            type="button"
            disabled={applied.page >= totalPages}
            onClick={() => setApplied({ ...applied, page: applied.page + 1 })}
          >
            {tt('admin.scheduler.next')}</button>
        </div>
      </div>

      <div className="panel">
        <h3>{tt('admin.scheduler.latest-scheduler-audit')}</h3>
        {audit.length === 0 ? (
          <p className="muted">{tt('admin.scheduler.no-audit-yet')}</p>
        ) : (
          <ul>
            {audit.map((row) => (
              <li key={row.id}>
                {SCHEDULER_ACTION_LABEL[row.action] ?? row.action}
                {row.jobKey ? ` · ${row.jobKey}` : ''}
                {' '}· {row.actorRole ?? 'system/scheduler'}
                {' '}· {dateTime(row.at)}
                {row.reason ? ` · ${row.reason}` : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
