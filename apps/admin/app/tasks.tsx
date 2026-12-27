'use client';
import { useLanguage } from './language-client';
import { tt } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  allowedTaskTransitions, apiErrorMessage, buildTasksQuery, taskDueLabel,
  taskScopeLabel, taskTransitionNeedsReason,
  TASK_ACTION_LABEL, TASK_CATEGORY_LABEL, TASK_ENTITY_LABEL,
  TASK_PRIORITY_LABEL, TASK_STATUS_LABEL,
  type OpsTask, type TaskFilter, type TaskPerson, dateTime } from '@/lib/logic';

/**
 * الدفعة 36: قسم «مهام التشغيل» عربي RTL — ملخص عدّادات وفلاتر
 * وترقيم وبحث آمن وإنشاء وإسناد وتغيير حالة وتصعيد وتعليقات
 * وتصدير وفحص مهلة بطلب مشرف، كلها بقدر الصلاحية الفرعية
 * والخادم يفرض عزل الرؤية. الإسناد لموظف إدارة نشط موجود فعلاً
 * فقط (تجريبي موسوم حالياً)، ولا هاتف أو عنوان عميل أو رموز هنا.
 */

interface TaskSummary {
  total: number; open: number; inProgress: number; waiting: number;
  active: number; overdue: number; criticalOpen: number;
  unassignedActive: number; doneToday: number;
}
interface TaskComment {
  id: string; author: TaskPerson; body: string | null; hidden: boolean;
  hiddenReason: string | null; createdAt: string;
}
interface AuditRow {
  id: string; action: string; actorRole: string | null;
  fromStatus: string | null; toStatus: string | null;
  reason: string | null; at: string;
}

async function fetchJson(path: string, init: RequestInit = {}) {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as { data: never; meta?: { total: number; totalPages: number; page: number } };
}

const EMPTY_FILTER: TaskFilter = {
  status: '', priority: '', category: '', entityType: '',
  assignedTo: '', scope: 'all', overdueOnly: false, q: '', page: 1,
};

export default function AdminTasks(
  { say, canWrite, canAssign, canExport, currentUserId }: {
    say: (m: string, e?: boolean) => void;
    canWrite: boolean;
    canAssign: boolean;
    canExport: boolean;
    currentUserId: string;
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [filter, setFilter] = useState<TaskFilter>(EMPTY_FILTER);
  const [applied, setApplied] = useState<TaskFilter>(EMPTY_FILTER);
  const [tasks, setTasks] = useState<OpsTask[] | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState<TaskSummary | null>(null);
  const [staff, setStaff] = useState<TaskPerson[]>([]);
  const [selected, setSelected] = useState<OpsTask | null>(null);
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [assignTarget, setAssignTarget] = useState('');
  const [escalateTarget, setEscalateTarget] = useState('');
  const [duplicateDue, setDuplicateDue] = useState('');
  const [duplicateKey, setDuplicateKey] = useState('');
  const [form, setForm] = useState({
    title: '', description: '', category: 'general', priority: 'normal',
    entityType: '', entityId: '', assignedToUserId: '', dueAt: '',
    isDemo: true,
  });

  const load = useCallback(async (f: TaskFilter) => {
    setLoading(true);
    try {
      const [list, sum, assignees] = await Promise.all([
        fetchJson(`admin/tasks${buildTasksQuery(f)}`),
        fetchJson(`admin/tasks/summary?scope=${f.scope || 'all'}`),
        fetchJson('admin/tasks/assignees'),
      ]);
      setTasks(list.data as OpsTask[]);
      setTotalPages(list.meta?.totalPages ?? 1);
      setSummary(sum.data as TaskSummary);
      setStaff((assignees.data as { staff: TaskPerson[] }).staff);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.tasks.could-not-load-operations-tasks'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(applied); }, [applied, load]);

  const refreshDetail = useCallback(async (taskId: string) => {
    const [detail, commentRes, auditRes] = await Promise.all([
      fetchJson(`admin/tasks/${taskId}`),
      fetchJson(`admin/tasks/${taskId}/comments`),
      fetchJson(`admin/tasks/${taskId}/audit`),
    ]);
    setSelected(detail.data as OpsTask);
    setComments(commentRes.data as TaskComment[]);
    setAudit(auditRes.data as AuditRow[]);
  }, []);

  const act = async (
    path: string, body: Record<string, unknown>, done: string,
    method = 'POST',
  ) => {
    setBusy(true);
    try {
      const res = await fetchJson(path, {
        method, body: JSON.stringify(body),
      });
      say(done);
      setReason('');
      if (selected && path.includes(selected.id)) {
        await refreshDetail(selected.id);
      } else if (res.data && typeof res.data === 'object'
        && 'id' in (res.data as Record<string, unknown>)) {
        await refreshDetail((res.data as OpsTask).id);
      }
      await load(applied);
      return res.data;
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.tasks.could-not-complete-the-action'), true);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const createTask = async () => {
    const body: Record<string, unknown> = {
      title: form.title,
      description: form.description || undefined,
      category: form.category,
      priority: form.priority,
      assignedToUserId: form.assignedToUserId || undefined,
      dueAt: form.dueAt ? new Date(form.dueAt).toISOString() : undefined,
      idempotencyKey: `task-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    };
    if (form.entityType) {
      body.entityType = form.entityType;
      body.entityId = form.entityId;
    } else {
      body.isDemo = form.isDemo;
    }
    const created = await act('admin/tasks', body, tt('admin.tasks.operations-task-created'));
    if (created) {
      setForm({ ...form, title: '', description: '', entityId: '' });
    }
  };

  const exportTasks = async (format: 'csv' | 'json') => {
    setBusy(true);
    try {
      const query = buildTasksQuery({ ...applied, page: 1 });
      const r = await fetch(
        `/api/admin/tasks/export${query}&format=${format}&limit=1000`,
      );
      if (!r.ok) {
        const b = await r.json().catch(() => ({}));
        throw new Error(apiErrorMessage(b));
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `yemen-market-ops-tasks.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      say(r.headers.get('x-export-truncated') === 'true'
        ? tt('admin.tasks.tasks-exported-truncated-at-the-declared-limit')
        : tt('admin.tasks.tasks-exported-safely-with-no-sensitive-data'));
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.tasks.could-not-export-tasks'), true);
    } finally {
      setBusy(false);
    }
  };

  const staffLabel = (p: TaskPerson) =>
    `${p.nameAr || p.id} (${p.adminRole ?? tt('admin.tasks.admin')}${p.isDemo ? tt('admin.tasks.labelled-demo') : ''})`;

  return (
    <section aria-labelledby="admin-tasks-title">
      <h2 id="admin-tasks-title">{tt('admin.tasks.operations-tasks-staff-follow-up')}</h2>
      <p className="muted">
        {tt('admin.tasks.internal-tasks-optionally-linked-to-an-order-seller')}</p>

      {summary ? (
        <p role="status">
          {tt('admin.tasks.tasks')}{summary.total} {tt('admin.tasks.open')}{summary.open}{tt('admin.tasks.in-progress')}{' '}
          {summary.inProgress}{tt('admin.tasks.waiting')}{summary.waiting}{tt('admin.tasks.overdue')}{' '}
          {summary.overdue}{tt('admin.tasks.active-critical')}{summary.criticalOpen}{tt('admin.tasks.unassigned')}{' '}
          {summary.unassignedActive}{tt('admin.tasks.done-today')}{summary.doneToday}
        </p>
      ) : null}

      <form className="filters" aria-label={tt('admin.tasks.operations-task-filters')}
        onSubmit={(e) => { e.preventDefault(); setApplied({ ...filter, page: 1 }); }}>
        <label>{tt('admin.tasks.status')}<select value={filter.status}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="">{tt('admin.tasks.all')}</option>
            {Object.entries(TASK_STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.tasks.priority')}<select value={filter.priority}
            onChange={(e) => setFilter({ ...filter, priority: e.target.value })}>
            <option value="">{tt('admin.tasks.all')}</option>
            {Object.entries(TASK_PRIORITY_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.tasks.category')}<select value={filter.category}
            onChange={(e) => setFilter({ ...filter, category: e.target.value })}>
            <option value="">{tt('admin.tasks.all')}</option>
            {Object.entries(TASK_CATEGORY_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.tasks.linked-entity')}<select value={filter.entityType}
            onChange={(e) => setFilter({ ...filter, entityType: e.target.value })}>
            <option value="">{tt('admin.tasks.all')}</option>
            {Object.entries(TASK_ENTITY_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.tasks.assignee')}<select value={filter.assignedTo}
            onChange={(e) => setFilter({ ...filter, assignedTo: e.target.value })}>
            <option value="">{tt('admin.tasks.all-within-my-visibility')}</option>
            <option value="me">{tt('admin.tasks.assigned-to-me')}</option>
            <option value="unassigned">{tt('admin.tasks.unassigned-2')}</option>
            {staff.map((p) => (
              <option key={p.id} value={p.id}>{staffLabel(p)}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.tasks.data-scope')}<select value={filter.scope}
            onChange={(e) => setFilter({ ...filter, scope: e.target.value })}>
            <option value="all">{tt('admin.tasks.all')}</option>
            <option value="real">{tt('admin.tasks.real-only')}</option>
            <option value="demo">{tt('admin.tasks.labelled-demo-only')}</option>
          </select>
        </label>
        <label>{tt('admin.tasks.safe-search-title-reference')}<input value={filter.q} maxLength={100}
            onChange={(e) => setFilter({ ...filter, q: e.target.value })}
            placeholder={tt('admin.tasks.order-number-or-a-word-from-the-title')} />
        </label>
        <label>
          <input type="checkbox" checked={filter.overdueOnly}
            onChange={(e) => setFilter({ ...filter, overdueOnly: e.target.checked })} />
          {' '}{tt('admin.tasks.overdue-only')}</label>
        <button type="submit" className="btn">{tt('admin.tasks.apply-filters')}</button>
        {canAssign ? (
          <button type="button" className="btn ghost" disabled={busy}
            onClick={() => void act('admin/tasks/deadline-check',
              { withinHours: 24 },
              tt('admin.tasks.deadline-check-completed-by-supervisor-request-with-non'))}>
            {tt('admin.tasks.check-deadlines-now')}</button>
        ) : null}
        {canExport ? (
          <>
            <button type="button" className="btn ghost" disabled={busy}
              onClick={() => void exportTasks('csv')}>
              {tt('admin.tasks.export-csv')}</button>
            <button type="button" className="btn ghost" disabled={busy}
              onClick={() => void exportTasks('json')}>
              {tt('admin.tasks.export-json')}</button>
          </>
        ) : null}
      </form>

      {canWrite ? (
        <section className="panel" aria-labelledby="task-create-title">
          <h3 id="task-create-title">{tt('admin.tasks.new-operations-task')}</h3>
          <label>{tt('admin.tasks.address')}<input value={form.title} maxLength={160}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder={tt('admin.tasks.example-follow-up-a-late-order-with-the')} />
          </label>
          <label>{tt('admin.tasks.description-plain-text-no-customer-phone')}<textarea value={form.description} maxLength={2000}
              onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </label>
          <label>{tt('admin.tasks.category')}<select value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {Object.entries(TASK_CATEGORY_LABEL).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>{tt('admin.tasks.priority')}<select value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              {Object.entries(TASK_PRIORITY_LABEL).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>{tt('admin.tasks.link-to-an-entity-optional')}<select value={form.entityType}
              onChange={(e) => setForm({ ...form, entityType: e.target.value })}>
              <option value="">{tt('admin.tasks.general-with-no-entity')}</option>
              {Object.entries(TASK_ENTITY_LABEL)
                .filter(([value]) => value !== 'none')
                .map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
            </select>
          </label>
          {form.entityType ? (
            <label>{tt('admin.tasks.actual-entity-id')}<input value={form.entityId} maxLength={200}
                onChange={(e) => setForm({ ...form, entityId: e.target.value })}
                placeholder={tt('admin.tasks.order-seller-driver-id-as-in-the-database')} />
            </label>
          ) : (
            <label>
              <input type="checkbox" checked={form.isDemo}
                onChange={(e) => setForm({ ...form, isDemo: e.target.checked })} />
              {' '}{tt('admin.tasks.labelled-demo-general-task-removing-the-label-needs')}</label>
          )}
          <label>{tt('admin.tasks.assign-to-optional')}<select value={form.assignedToUserId}
              onChange={(e) => setForm({ ...form, assignedToUserId: e.target.value })}>
              <option value="">{tt('admin.tasks.unassigned-2')}</option>
              {staff.map((p) => (
                <option key={p.id} value={p.id}>{staffLabel(p)}</option>
              ))}
            </select>
          </label>
          <label>{tt('admin.tasks.deadline-optional')}<input type="datetime-local" value={form.dueAt}
              onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />
          </label>
          <button type="button" className="btn" disabled={busy || !form.title.trim()}
            onClick={() => void createTask()}>
            {tt('admin.tasks.create-task')}</button>
        </section>
      ) : null}

      {loading ? <p role="status">{tt('admin.tasks.loading-operations-tasks')}</p> : null}
      {error ? (
        <div className="errorBox" role="alert">
          {error}<br />
          <button type="button" className="btn small" onClick={() => void load(applied)}>
            {tt('admin.tasks.retry')}</button>
        </div>
      ) : null}

      {!loading && tasks ? (
        <div className="panel">
          <div className="tableWrap" tabIndex={0} role="region"
            aria-label={tt('admin.tasks.operations-tasks-table-scrollable-horizontally-by-keyboard')}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{tt('admin.tasks.task')}</th>
                  <th scope="col">{tt('admin.tasks.category')}</th>
                  <th scope="col">{tt('admin.tasks.priority')}</th>
                  <th scope="col">{tt('admin.tasks.status')}</th>
                  <th scope="col">{tt('admin.tasks.reference')}</th>
                  <th scope="col">{tt('admin.tasks.scope')}</th>
                  <th scope="col">{tt('admin.tasks.assignee')}</th>
                  <th scope="col">{tt('admin.tasks.deadline')}</th>
                  <th scope="col">{tt('admin.tasks.escalation')}</th>
                  <th scope="col">{tt('admin.tasks.action')}</th>
                </tr>
              </thead>
              <tbody>
                {tasks.length === 0 ? (
                  <tr>
                    <td colSpan={10}>
                      {tt('admin.tasks.no-tasks-in-this-scope-within-your-role')}</td>
                  </tr>
                ) : tasks.map((task) => (
                  <tr key={task.id}>
                    <td>{task.title}</td>
                    <td>{TASK_CATEGORY_LABEL[task.category] ?? task.category}</td>
                    <td>{TASK_PRIORITY_LABEL[task.priority] ?? task.priority}</td>
                    <td>{TASK_STATUS_LABEL[task.status] ?? task.status}</td>
                    <td>
                      {task.entityType
                        ? `${TASK_ENTITY_LABEL[task.entityType] ?? task.entityType}: ${task.entityRef ?? ''}`
                        : tt('admin.tasks.general')}
                    </td>
                    <td>{taskScopeLabel(task.isDemo)}</td>
                    <td>{task.assignedTo ? staffLabel(task.assignedTo) : tt('admin.tasks.unassigned-2')}</td>
                    <td>{taskDueLabel(task)}</td>
                    <td>{task.escalationLevel > 0 ? tt('admin.tasks.level', { v0: String(task.escalationLevel) }) : '—'}</td>
                    <td>
                      <button type="button" className="btn ghost small"
                        onClick={() => void refreshDetail(task.id)
                          .catch((e) => say(
                            e instanceof Error ? e.message : tt('admin.tasks.could-not-open-the-task'), true,
                          ))}>
                        {tt('admin.tasks.open-follow-up')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {tt('admin.tasks.page')}{applied.page} {tt('admin.tasks.of')}{totalPages}{' '}
            <button type="button" className="btn ghost small" disabled={applied.page <= 1}
              onClick={() => setApplied({ ...applied, page: applied.page - 1 })}>
              {tt('admin.tasks.previous')}</button>{' '}
            <button type="button" className="btn ghost small"
              disabled={applied.page >= totalPages}
              onClick={() => setApplied({ ...applied, page: applied.page + 1 })}>
              {tt('admin.tasks.next')}</button>
          </p>
        </div>
      ) : null}

      {selected ? (
        <section className="panel" aria-labelledby="task-detail-title">
          <h3 id="task-detail-title">
            {selected.title} — {TASK_STATUS_LABEL[selected.status] ?? selected.status}{tt('admin.tasks.text')}{' '}
            {tt('admin.tasks.priority-2')}{TASK_PRIORITY_LABEL[selected.priority] ?? selected.priority}{tt('admin.tasks.text')}{' '}
            {taskScopeLabel(selected.isDemo)}
          </h3>
          {selected.description ? <p>{selected.description}</p> : null}
          <p className="muted">
            {selected.entityType
              ? tt('admin.tasks.linked-to', { v0: String(TASK_ENTITY_LABEL[selected.entityType] ?? selected.entityType), v1: String(selected.entityRef ?? '') })
              : tt('admin.tasks.general-task-with-no-entity')}
            {tt('admin.tasks.creator')}{selected.createdBy ? staffLabel(selected.createdBy) : '—'}{tt('admin.tasks.assignee-2')}{selected.assignedTo ? staffLabel(selected.assignedTo) : tt('admin.tasks.unassigned-2')}{tt('admin.tasks.deadline-2')}{taskDueLabel(selected)}.
            {selected.escalationLevel > 0
              ? tt('admin.tasks.escalation-level', { v0: String(selected.escalationLevel) })
                + (selected.escalatedTo
                  ? tt('admin.tasks.to', { v0: String(staffLabel(selected.escalatedTo)) }) : '')
                + (selected.escalationReason
                  ? `: ${selected.escalationReason}` : '')
              : ''}
            {selected.cancelReason ? tt('admin.tasks.cancellation-reason', { v0: String(selected.cancelReason) }) : ''}
          </p>

          {canWrite ? (
            <>
              <label>{tt('admin.tasks.documented-reason-required-for-cancellation-reopening-reassignment-escalation')}<input value={reason} maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={tt('admin.tasks.write-the-reason-briefly-with-no-sensitive-customer')} />
              </label>
              <div>
                {allowedTaskTransitions(selected.status).map((to) => (
                  <span key={to}>
                    <button type="button" className="btn small"
                      disabled={busy
                        || (taskTransitionNeedsReason(selected.status, to)
                          && !reason.trim())}
                      onClick={() => void act(
                        `admin/tasks/${selected.id}/status`,
                        { status: to, reason: reason || undefined, expectedVersion: selected.version },
                        tt('admin.tasks.task-moved-to', { v0: String(TASK_STATUS_LABEL[to] ?? to) }),
                      )}>
                      {to === 'open' && (selected.status === 'done' || selected.status === 'cancelled')
                        ? tt('admin.tasks.reopen')
                        : TASK_STATUS_LABEL[to] ?? to}
                    </button>{' '}
                  </span>
                ))}
              </div>
              <div>
                <label>{tt('admin.tasks.assign-to')}<select value={assignTarget}
                    onChange={(e) => setAssignTarget(e.target.value)}>
                    <option value="">{tt('admin.tasks.unassigned-unassign')}</option>
                    {staff.map((p) => (
                      <option key={p.id} value={p.id}>{staffLabel(p)}</option>
                    ))}
                  </select>
                </label>{' '}
                <button type="button" className="btn small" disabled={busy}
                  onClick={() => void act(
                    `admin/tasks/${selected.id}/assign`,
                    {
                      assignedToUserId: assignTarget || null,
                      reason: reason || undefined,
                      expectedVersion: selected.version,
                    },
                    tt('admin.tasks.assignment-saved-and-audited-the-assignee-was-notified'),
                  )}>
                  {tt('admin.tasks.save-assignment')}</button>{' '}
                <label>{tt('admin.tasks.escalate-to-optional')}<select value={escalateTarget}
                    onChange={(e) => setEscalateTarget(e.target.value)}>
                    <option value="">{tt('admin.tasks.no-specific-target')}</option>
                    {staff.filter((p) => p.id !== currentUserId).map((p) => (
                      <option key={p.id} value={p.id}>{staffLabel(p)}</option>
                    ))}
                  </select>
                </label>{' '}
                <button type="button" className="btn ghost small"
                  disabled={busy || !reason.trim()
                    || selected.status === 'done' || selected.status === 'cancelled'}
                  onClick={() => void act(
                    `admin/tasks/${selected.id}/escalate`,
                    {
                      reason,
                      escalatedToUserId: escalateTarget || undefined,
                      expectedVersion: selected.version,
                    },
                    tt('admin.tasks.task-escalated-with-a-documented-reason-those-concerned'),
                  )}>
                  {tt('admin.tasks.escalation')}</button>
              </div>
            </>
          ) : null}

          {canWrite ? (
            <div>
              <label>{tt('admin.tasks.duplicateDue')}
                <input type="datetime-local" value={duplicateDue}
                  aria-label={tt('admin.tasks.duplicateDue')}
                  onChange={(e) => { setDuplicateDue(e.target.value); setDuplicateKey(''); }} />
              </label>{' '}
              <button type="button" className="btn ghost small"
                disabled={busy || !duplicateDue}
                title={tt('admin.tasks.duplicateNote')}
                onClick={() => {
                  if (!window.confirm(tt('admin.tasks.duplicateConfirm'))) return;
                  const key = duplicateKey
                    || `task-dup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
                  setDuplicateKey(key);
                  void act(
                    `admin/tasks/${selected.id}/duplicate`,
                    {
                      dueAt: new Date(duplicateDue).toISOString(),
                      idempotencyKey: key,
                      reason: reason || undefined,
                    },
                    tt('admin.tasks.duplicatedDone'),
                  );
                }}>{tt('admin.tasks.duplicate')}</button>
              <span className="muted">{tt('admin.tasks.duplicateNote')}</span>
            </div>
          ) : null}

          <h4>{tt('admin.tasks.append-only-internal-comments')}</h4>
          <ul>
            {comments.map((comment) => (
              <li key={comment.id}>
                {dateTime(comment.createdAt)} —{' '}
                {staffLabel(comment.author)}:{' '}
                {comment.hidden
                  ? tt('admin.tasks.comment-hidden-with-a-documented-reason', { v0: String(comment.hiddenReason ?? '') })
                  : comment.body}
                {canWrite && !comment.hidden
                  && (comment.author.id === currentUserId || canAssign) ? (
                  <>
                    {' '}
                    <button type="button" className="btn ghost small"
                      disabled={busy || !reason.trim()}
                      onClick={() => void act(
                        `admin/tasks/${selected.id}/comments/${comment.id}/hide`,
                        { reason }, tt('admin.tasks.comment-hidden-with-a-documented-reason-without-erasing'),
                      )}>
                      {tt('admin.tasks.hide-with-reason')}</button>
                  </>
                ) : null}
              </li>
            ))}
            {comments.length === 0 ? <li>{tt('admin.tasks.no-comments-yet')}</li> : null}
          </ul>
          {canWrite ? (
            <div>
              <label>{tt('admin.tasks.new-internal-comment-plain-text-no-customer-phone')}<textarea value={commentBody} maxLength={2000}
                  onChange={(e) => setCommentBody(e.target.value)} />
              </label>
              <button type="button" className="btn small"
                disabled={busy || !commentBody.trim()}
                onClick={async () => {
                  const done = await act(
                    `admin/tasks/${selected.id}/comments`,
                    { body: commentBody }, tt('admin.tasks.internal-comment-added'),
                  );
                  if (done) setCommentBody('');
                }}>
                {tt('admin.tasks.add-comment')}</button>
            </div>
          ) : null}

          <h4>{tt('admin.tasks.task-audit-log')}</h4>
          <ul>
            {audit.map((row) => (
              <li key={row.id}>
                {dateTime(row.at)} —{' '}
                {TASK_ACTION_LABEL[row.action] ?? row.action}
                {row.fromStatus
                  ? tt('admin.tasks.from', { v0: String(TASK_STATUS_LABEL[row.fromStatus] ?? row.fromStatus) }) : ''}
                {row.toStatus
                  ? tt('admin.tasks.to', { v0: String(TASK_STATUS_LABEL[row.toStatus] ?? row.toStatus) }) : ''}
                {row.actorRole ? ` (${row.actorRole})` : ''}
                {row.reason ? `: ${row.reason}` : ''}
              </li>
            ))}
            {audit.length === 0 ? <li>{tt('admin.tasks.no-audit-yet')}</li> : null}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
