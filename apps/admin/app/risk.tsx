'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildRiskCasesQuery, riskScopeLabel,
  RISK_DECISION_LABEL, RISK_ENTITY_LABEL, RISK_LEVEL_LABEL, RISK_STATUS_LABEL,
  type RiskCase, type RiskFilter, dateTime } from '@/lib/logic';

/**
 * الدفعة 35: لوحة مخاطر عربية RTL — إشارات بقواعد معلنة وأسباب
 * قابلة للشرح، فلاتر وترقيم وفصل تجريبي/حقيقي، ومراجعة بشرية
 * واعتراض وإعادة فتح بصلاحيات فرعية خادمية. لا زر هنا يحظر أو
 * يجمّد أو يلغي: القرار سجل موثق فقط، والخادم يفرض الصلاحية.
 */

interface RiskSummary {
  total: number; openUrgent: number;
  byStatus: Record<string, number>; byLevel: Record<string, number>;
  byEntityType: Record<string, number>;
}
interface RiskRule {
  code: string; entityType: string; windowDays: number; points: number;
  titleAr: string; titleEn?: string | null; thresholdAr: string; thresholdEn?: string | null;
}
interface AuditRow {
  id: string; action: string; actorRole: string | null;
  fromStatus: string | null; toStatus: string; reason: string | null; at: string;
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

export default function AdminRisk(
  { say, canWrite, canDecide }: {
    say: (m: string, e?: boolean) => void;
    canWrite: boolean;
    canDecide: boolean;
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [filter, setFilter] = useState<RiskFilter>(
    { entityType: '', status: '', level: '', scope: 'all', page: 1 });
  const [applied, setApplied] = useState<RiskFilter>(filter);
  const [cases, setCases] = useState<RiskCase[] | null>(null);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState<RiskSummary | null>(null);
  const [rules, setRules] = useState<RiskRule[]>([]);
  const [selected, setSelected] = useState<RiskCase | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState('dismissed');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (f: RiskFilter) => {
    setLoading(true);
    try {
      const [list, sum, ruleRes] = await Promise.all([
        fetchJson(`admin/risk/cases${buildRiskCasesQuery(f)}`),
        fetchJson(`admin/risk/summary?scope=${f.scope || 'all'}`),
        fetchJson('admin/risk/rules'),
      ]);
      setCases(list.data as RiskCase[]);
      setTotalPages(list.meta?.totalPages ?? 1);
      setSummary(sum.data as RiskSummary);
      setRules((ruleRes.data as { rules: RiskRule[] }).rules);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('admin.risk.could-not-load-risk-cases'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(applied); }, [applied, load]);

  const act = async (path: string, body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      const res = await fetchJson(path, { method: 'POST', body: JSON.stringify(body) });
      say(done);
      setReason('');
      if (selected && path.includes(selected.id)) {
        setSelected(res.data as RiskCase);
        const trail = await fetchJson(`admin/risk/cases/${selected.id}/audit`);
        setAudit(trail.data as AuditRow[]);
      }
      await load(applied);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.risk.could-not-complete-the-action'), true);
    } finally {
      setBusy(false);
    }
  };

  const openCase = async (riskCase: RiskCase) => {
    setSelected(riskCase);
    try {
      const trail = await fetchJson(`admin/risk/cases/${riskCase.id}/audit`);
      setAudit(trail.data as AuditRow[]);
    } catch {
      setAudit([]);
    }
  };

  return (
    <section aria-labelledby="admin-risk-title">
      <h2 id="admin-risk-title">{tt('admin.risk.operational-risk-defensive-fraud-signals')}</h2>
      <p className="muted">
        {tt('admin.risk.transparent-signals-with-declared-rules-from-actual-database')}</p>

      {summary ? (
        <p role="status">
          {tt('admin.risk.cases')}{summary.total} {tt('admin.risk.high-critical-open-for-review')}{summary.openUrgent}
          {' '}({Object.entries(summary.byLevel)
            .map(([level, count]) => `${RISK_LEVEL_LABEL[level] ?? level}: ${count}`)
            .join(tt('admin.risk.text'))})
        </p>
      ) : null}

      <form className="filters" aria-label={tt('admin.risk.risk-case-filters')}
        onSubmit={(e) => { e.preventDefault(); setApplied({ ...filter, page: 1 }); }}>
        <label>{tt('admin.risk.entity')}<select value={filter.entityType}
            onChange={(e) => setFilter({ ...filter, entityType: e.target.value })}>
            <option value="">{tt('admin.risk.all')}</option>
            {Object.entries(RISK_ENTITY_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.risk.review-status')}<select value={filter.status}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="">{tt('admin.risk.all')}</option>
            {Object.entries(RISK_STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.risk.level')}<select value={filter.level}
            onChange={(e) => setFilter({ ...filter, level: e.target.value })}>
            <option value="">{tt('admin.risk.all')}</option>
            {Object.entries(RISK_LEVEL_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>{tt('admin.risk.data-scope')}<select value={filter.scope}
            onChange={(e) => setFilter({ ...filter, scope: e.target.value })}>
            <option value="all">{tt('admin.risk.all')}</option>
            <option value="real">{tt('admin.risk.real-only')}</option>
            <option value="demo">{tt('admin.risk.labelled-demo-only')}</option>
          </select>
        </label>
        <button type="submit" className="btn">{tt('admin.risk.apply-filters')}</button>
        {canWrite ? (
          <button type="button" className="btn ghost" disabled={busy}
            onClick={() => void act('admin/risk/evaluate',
              { scope: applied.scope }, tt('admin.risk.evaluation-completed-without-duplication-and-without-automatic-action'))}>
            {tt('admin.risk.re-evaluate-now')}</button>
        ) : null}
      </form>

      {loading ? <p role="status">{tt('admin.risk.loading-risk-cases')}</p> : null}
      {error ? (
        <div className="errorBox" role="alert">
          {error}<br />
          <button type="button" className="btn small" onClick={() => void load(applied)}>
            {tt('admin.risk.retry')}</button>
        </div>
      ) : null}

      {!loading && cases ? (
        <div className="panel">
          <div className="tableWrap" tabIndex={0} role="region"
            aria-label={tt('admin.risk.risk-cases-table-scrollable-horizontally-by-keyboard')}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{tt('admin.risk.entity')}</th>
                  <th scope="col">{tt('admin.risk.reference')}</th>
                  <th scope="col">{tt('admin.risk.scope')}</th>
                  <th scope="col">{tt('admin.risk.score')}</th>
                  <th scope="col">{tt('admin.risk.level')}</th>
                  <th scope="col">{tt('admin.risk.review-status')}</th>
                  <th scope="col">{tt('admin.risk.matching-rules')}</th>
                  <th scope="col">{tt('admin.risk.action')}</th>
                </tr>
              </thead>
              <tbody>
                {cases.length === 0 ? (
                  <tr><td colSpan={8}>{tt('admin.risk.no-risk-cases-in-this-scope-run-re')}</td></tr>
                ) : cases.map((riskCase) => (
                  <tr key={riskCase.id}>
                    <td>{RISK_ENTITY_LABEL[riskCase.entityType] ?? riskCase.entityType}</td>
                    <td>{riskCase.entityRef ?? riskCase.entityId}</td>
                    <td>{riskScopeLabel(riskCase.isDemo)}</td>
                    <td>{riskCase.score}</td>
                    <td>{RISK_LEVEL_LABEL[riskCase.level] ?? riskCase.level}</td>
                    <td>{RISK_STATUS_LABEL[riskCase.status] ?? riskCase.status}</td>
                    <td>{riskCase.hits.length}</td>
                    <td>
                      <button type="button" className="btn ghost small"
                        onClick={() => void openCase(riskCase)}>
                        {tt('admin.risk.reasons-review')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {tt('admin.risk.page')}{applied.page} {tt('admin.risk.of')}{totalPages}{' '}
            <button type="button" className="btn ghost small" disabled={applied.page <= 1}
              onClick={() => setApplied({ ...applied, page: applied.page - 1 })}>
              {tt('admin.risk.previous')}</button>{' '}
            <button type="button" className="btn ghost small"
              disabled={applied.page >= totalPages}
              onClick={() => setApplied({ ...applied, page: applied.page + 1 })}>
              {tt('admin.risk.next')}</button>
          </p>
        </div>
      ) : null}

      {selected ? (
        <section className="panel" aria-labelledby="risk-case-title">
          <h3 id="risk-case-title">
            {RISK_ENTITY_LABEL[selected.entityType] ?? selected.entityType}
            {' '}{selected.entityRef ?? selected.entityId} {tt('admin.risk.score-2')}{selected.score}
            {' '}({RISK_LEVEL_LABEL[selected.level] ?? selected.level}{tt('admin.risk.text-2')}{' '}
            {riskScopeLabel(selected.isDemo)}{tt('admin.risk.text-3')}{' '}
            {RISK_STATUS_LABEL[selected.status] ?? selected.status}
          </h3>
          <ul>
            {selected.hits.map((hit) => (
              <li key={hit.ruleCode}>
                <strong>{hit.points} {tt('admin.risk.points')}</strong> — {dataText(hit.explanationAr, hit.explanationEn)}
              </li>
            ))}
            {selected.hits.length === 0 ? <li>{tt('admin.risk.no-matching-rules-currently')}</li> : null}
          </ul>
          {selected.decisionReason ? (
            <p className="muted">{tt('admin.risk.last-documented-decision')}{selected.decisionReason}</p>
          ) : null}

          <label>{tt('admin.risk.documented-reason-required-for-decision-appeal-and-reopening')}<input value={reason} maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder={tt('admin.risk.write-the-human-decision-reason-briefly')} />
          </label>
          <div>
            {canWrite && (selected.status === 'open' || selected.status === 'appealed') ? (
              <button type="button" className="btn small" disabled={busy}
                onClick={() => void act(
                  `admin/risk/cases/${selected.id}/review`,
                  { expectedVersion: selected.version }, tt('admin.risk.human-review-started'))}>
                {tt('admin.risk.start-review')}</button>
            ) : null}{' '}
            {canDecide
              && ['open', 'under_review', 'appealed'].includes(selected.status) ? (
              <>
                <label>{tt('admin.risk.decision')}<select value={decision} onChange={(e) => setDecision(e.target.value)}>
                    {Object.entries(RISK_DECISION_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>{' '}
                <button type="button" className="btn small" disabled={busy || !reason.trim()}
                  onClick={() => void act(
                    `admin/risk/cases/${selected.id}/decide`,
                    { decision, reason, expectedVersion: selected.version },
                    tt('admin.risk.documented-human-decision-saved-with-no-automatic-action'))}>
                  {tt('admin.risk.save-decision')}</button>
              </>
            ) : null}{' '}
            {canWrite
              && ['confirmed_risk', 'dismissed', 'false_positive', 'closed']
                .includes(selected.status) ? (
              <button type="button" className="btn ghost small"
                disabled={busy || !reason.trim()}
                onClick={() => void act(
                  `admin/risk/cases/${selected.id}/appeal`,
                  { reason, expectedVersion: selected.version },
                  tt('admin.risk.appeal-recorded-for-review'))}>
                {tt('admin.risk.record-appeal')}</button>
            ) : null}{' '}
            {canDecide
              && ['confirmed_risk', 'dismissed', 'false_positive', 'closed', 'appealed']
                .includes(selected.status) ? (
              <button type="button" className="btn ghost small"
                disabled={busy || !reason.trim()}
                onClick={() => void act(
                  `admin/risk/cases/${selected.id}/reopen`,
                  { reason, expectedVersion: selected.version },
                  tt('admin.risk.case-reopened-for-review'))}>
                {tt('admin.risk.reopen')}</button>
            ) : null}
          </div>

          <h4>{tt('admin.risk.case-audit-log')}</h4>
          <ul>
            {audit.map((row) => (
              <li key={row.id}>
                {dateTime(row.at)} — {row.action}
                {row.fromStatus ? tt('admin.risk.from', { v0: String(RISK_STATUS_LABEL[row.fromStatus] ?? row.fromStatus) }) : ''}
                {' '}{tt('admin.risk.to')}{RISK_STATUS_LABEL[row.toStatus] ?? row.toStatus}
                {row.actorRole ? ` (${row.actorRole})` : ''}
                {row.reason ? `: ${row.reason}` : ''}
              </li>
            ))}
            {audit.length === 0 ? <li>{tt('admin.risk.no-audit-yet')}</li> : null}
          </ul>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="risk-rules-title">
        <h3 id="risk-rules-title">{tt('admin.risk.declared-rules-their-thresholds')}</h3>
        <div className="tableWrap" tabIndex={0} role="region"
          aria-label={tt('admin.risk.risk-rules-table-scrollable-horizontally-by-keyboard')}>
          <table>
            <thead>
              <tr>
                <th scope="col">{tt('admin.risk.entity')}</th>
                <th scope="col">{tt('admin.risk.rule')}</th>
                <th scope="col">{tt('admin.risk.points-2')}</th>
                <th scope="col">{tt('admin.risk.declared-threshold')}</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.code}>
                  <td>{RISK_ENTITY_LABEL[rule.entityType] ?? rule.entityType}</td>
                  <td>{dataText(rule.titleAr, rule.titleEn)}</td>
                  <td>{rule.points}</td>
                  <td>{dataText(rule.thresholdAr, rule.thresholdEn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          {tt('admin.risk.levels-low-under-30-medium-30-59-high')}</p>
      </section>
    </section>
  );
}
