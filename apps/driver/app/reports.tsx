'use client';
import { tt, dataText } from '@/lib/i18n';
import { useLanguage } from './language-client';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, barPercent, reportQuery, yer,
  REPORT_SCOPE_LABEL, type ReportFilter,
} from '@/lib/logic';

/**
 * الدفعة 28: تقرير سائق ذاتي معزول خادمياً — مهام وتوصيلات وتحصيل
 * COD وتسوية نقد واستلامات إرجاع وأداء زمني من طوابع الحالات فقط.
 * لا موقع ولا مسافة ولا سرعة مدّعاة. تصدير آمن ومطابقة دفتر صريحة.
 */

interface Daily { date: string; count: number; amountYer: number }
interface Recon { key: string; labelAr: string; labelEn?: string | null; reportYer: number; ledgerYer: number; differenceYer: number; match: boolean }
interface DriverReport {
  codDetail?: { shortfallYer: number; overageYer: number; manualTransfer: { tasks: number; noteAr: string; noteEn?: string | null } };
  returnFees?: { dueYer: number; collectedYer: number; remainingYer: number };
  regions?: Array<{ governorateCode: string; districtCode: string; tasks: number; delivered: number; failed: number; averageMinutes: number | null }>;
  pickupWindow?: { collectedWithinPercent: number | null; deliveryWindowNoteAr: string };
  driver: { id: string; nameAr: string | null; nameEn?: string | null; isDemo: boolean };
  tasks: {
    totals: { tasks: number; delivered: number; failed: number; returned: number; cancelled: number; codDueYer: number };
    real: { tasks: number };
    demoOrMixed: { tasks: number };
    daily: Daily[];
    successRate?: { percent: number | null; definitionAr: string };
    reassignments?: { rejectedByMe: number; receivedAfterOther: number };
    previousPeriod?: { collectedChangePercent: number | null } | null;
    rows: Array<{ orderNumber: string; date: string; status: string; codDueYer: number; codCollectedYer: number; codSettledYer: number; isDemo: boolean }>;
  };
  timing: { noteAr: string; noteEn?: string | null; deliveredWithTimestamps: number; averageMinutes: number | null; medianMinutes: number | null };
  cod: { dueYer: number; collectedYer: number; outstandingYer: number; settledYer: number; unsettledCollectedYer: number; collections: number; dailyCollected: Daily[] };
  pickups: { count: number; collected: number; handedOver: number; failed: number };
  reconciliation: { lines: Recon[]; allMatch: boolean; noteAr: string; noteEn?: string | null };
}

const exportSections = (): Array<[string, string]> => [
  ['tasks', tt('driver.reports.tasks')], ['collections', tt('driver.reports.collections')], ['settlements', tt('driver.reports.cash-settlement')],
  ['pickups', tt('driver.reports.return-pickups')],
];

export default function DriverReports(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
  const [filter, setFilter] = useState<ReportFilter>({ from: '', to: '', scope: 'all' });
  const [applied, setApplied] = useState<ReportFilter>(filter);
  const [data, setData] = useState<DriverReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState('tasks');
  const [granularity, setGranularity] = useState('daily');
  const [governorate, setGovernorate] = useState('');
  const [district, setDistrict] = useState('');
  const extra = () => ({ granularity, governorate, district });
  const [format, setFormat] = useState('csv');

  const load = useCallback(async (f: ReportFilter) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/driver/reports${reportQuery(f, extra())}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setData((b as { data: DriverReport }).data);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('driver.reports.could-not-load-the-report'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(applied); }, [applied]); // eslint-disable-line
  const maxDaily = Math.max(0, ...(data?.cod.dailyCollected.map((d) => d.amountYer) ?? []));

  return (
    <section aria-labelledby="driver-reports-title">
      <div className="hero">
        <h1 id="driver-reports-title">{tt('driver.reports.my-reports')}</h1>
        <p>{tt('driver.reports.only-your-tasks-collections-cash-settlement-and')} {data?.driver.isDemo ? tt('driver.reports.your-account-is-a-labelled-demo') : ''}
        </p>
      </div>

      <form className="filters" aria-label={tt('driver.reports.report-filters')}
        onSubmit={(e) => { e.preventDefault(); setApplied(filter); }}>
        <label>{tt('driver.reports.from-date-aden')}<input type="date" value={filter.from}
            onChange={(e) => setFilter({ ...filter, from: e.target.value })} />
        </label>
        <label>{tt('driver.reports.to-date-aden')}<input type="date" value={filter.to}
            onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
        </label>
        <label>{tt('driver.reports.data-scope')}<select value={filter.scope}
            onChange={(e) => setFilter({ ...filter, scope: e.target.value as ReportFilter['scope'] })}>
            {(Object.keys(REPORT_SCOPE_LABEL) as ReportFilter['scope'][]).map((s) => (
              <option key={s} value={s}>{REPORT_SCOPE_LABEL[s]}</option>
            ))}
          </select>
        </label>
        <label>{tt('driver.reports.time-grouping')}<select value={granularity} onChange={(e) => setGranularity(e.target.value)}>
            <option value="daily">{tt('driver.reports.daily')}</option>
            <option value="weekly">{tt('driver.reports.weekly-starts-saturday')}</option>
            <option value="monthly">{tt('driver.reports.monthly')}</option>
          </select>
        </label>
        <label>{tt('driver.reports.governorate-code-optional')}<input value={governorate} onChange={(e) => setGovernorate(e.target.value)} dir="ltr" placeholder="sanaa-city" />
        </label>
        <label>{tt('driver.reports.district-code-optional')}<input value={district} onChange={(e) => setDistrict(e.target.value)} dir="ltr" placeholder="al-tahrir" />
        </label>
        <button type="submit" className="btn">{tt('driver.reports.apply-filters')}</button>
        <button type="button" className="btn btn-ghost"
          onClick={() => { const f = { from: '', to: '', scope: 'all' as const }; setFilter(f); setApplied(f); }}>{tt('driver.reports.whole-period')}</button>
      </form>

      {loading ? <div className="skeleton" role="status" aria-label={tt('driver.reports.loading-report')} /> : null}
      {error ? (
        <div className="panel state" role="alert">
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => void load(applied)}>{tt('driver.reports.retry')}</button>
        </div>
      ) : null}

      {!loading && !error && data ? (
        <>
          <section className="stats" aria-label={tt('driver.reports.my-task-and-cash-indicators')}>
            <div className="stat"><div className="num">{data.tasks.totals.tasks}</div><div className="lbl">{tt('driver.reports.period-tasks-real')} {data.tasks.real.tasks} {tt('driver.reports.demo-mixed')} {data.tasks.demoOrMixed.tasks})</div></div>
            <div className="stat"><div className="num">{data.tasks.totals.delivered}</div><div className="lbl">{tt('driver.reports.delivered')}</div></div>
            <div className="stat"><div className="num">{yer(data.cod.collectedYer)}</div><div className="lbl">{tt('driver.reports.collected-cod')}</div></div>
            <div className="stat"><div className="num">{yer(data.cod.settledYer)}</div><div className="lbl">{tt('driver.reports.settled-with-admin')}</div></div>
            <div className="stat"><div className="num">{yer(data.cod.unsettledCollectedYer)}</div><div className="lbl">{tt('driver.reports.in-hand-awaiting-handover')}</div></div>
            <div className="stat"><div className="num">{yer(data.cod.outstandingYer)}</div><div className="lbl">{tt('driver.reports.outstanding-with-customers')}</div></div>
          </section>

          {data.tasks.totals.tasks === 0 ? (
            <div className="panel state"><p>{tt('driver.reports.no-tasks-in-this-period-and-scope')}</p></div>
          ) : (
            <section className="panel" aria-labelledby="cod-daily-title">
              <h2 id="cod-daily-title">{tt('driver.reports.daily-collections-aden-time')}</h2>
              {data.cod.dailyCollected.length === 0 ? <p>{tt('driver.reports.no-collections-in-this-period-yet')}</p> : (
                <>
                  <div role="img" aria-label={tt('driver.reports.bar-chart-of-collections-for-days-highest', { v0: String(data.cod.dailyCollected.length), v1: String(yer(maxDaily)) })}>
                    {data.cod.dailyCollected.map((d) => (
                      <div key={d.date} className="line">
                        <span dir="ltr">{d.date}</span>
                        <span aria-hidden style={{ flex: 1, marginInline: 12, background: '#e7e2d5', borderRadius: 6, height: 14 }}>
                          <span style={{ display: 'block', height: '100%', width: `${barPercent(d.amountYer, maxDaily)}%`, background: '#14532d', borderRadius: 6 }} />
                        </span>
                        <span>{yer(d.amountYer)} · {d.count} {tt('driver.reports.collections-2')}</span>
                      </div>
                    ))}
                  </div>
                  <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('driver.reports.keyboard-horizontally-scrollable-table')}><table>
                    <caption>{tt('driver.reports.text-alternative-to-the-chart-collections-per')}</caption>
                    <thead><tr><th scope="col">{tt('driver.reports.day')}</th><th scope="col">{tt('driver.reports.collections-3')}</th><th scope="col">{tt('driver.reports.amount')}</th></tr></thead>
                    <tbody>
                      {data.cod.dailyCollected.map((d) => (
                        <tr key={d.date}><td dir="ltr">{d.date}</td><td>{d.count}</td><td>{yer(d.amountYer)}</td></tr>
                      ))}
                    </tbody>
                  </table></div>
                </>
              )}
            </section>
          )}

          <section className="panel" aria-labelledby="timing-title">
            <h2 id="timing-title">{tt('driver.reports.timing-performance-and-return-pickups')}</h2>
            <div className="line"><span>{tt('driver.reports.average-assignment-to-delivery')}</span><b>{data.timing.averageMinutes === null ? tt('driver.reports.no-timestamped-deliveries-yet') : tt('driver.reports.minutes-median-from-deliveries', { v0: String(data.timing.averageMinutes), v1: String(data.timing.medianMinutes), v2: String(data.timing.deliveredWithTimestamps) })}</b></div>
            <div className="line"><span>{tt('driver.reports.delivery-failed-returned-cancelled')}</span><b>{data.tasks.totals.failed} / {data.tasks.totals.returned} / {data.tasks.totals.cancelled}</b></div>
            <div className="line"><span>{tt('driver.reports.return-pickups-all-collected-handed-to-inspection')}</span><b>{data.pickups.count} / {data.pickups.collected} / {data.pickups.handedOver} / {data.pickups.failed}</b></div>
            <p className="muted">{dataText(data.timing.noteAr, data.timing.noteEn)}</p>
          </section>

          <section className="panel" aria-labelledby="tasks-title">
            <h2 id="tasks-title">{tt('driver.reports.period-tasks')}</h2>
            {data.tasks.rows.length === 0 ? <p>{tt('driver.reports.no-tasks')}</p> : (
              <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('driver.reports.keyboard-horizontally-scrollable-table')}><table>
                <caption>{tt('driver.reports.your-tasks-without-sensitive-customer-data')}</caption>
                <thead><tr><th scope="col">{tt('driver.reports.order')}</th><th scope="col">{tt('driver.reports.day')}</th><th scope="col">{tt('driver.reports.status')}</th><th scope="col">{tt('driver.reports.due')}</th><th scope="col">{tt('driver.reports.collected')}</th><th scope="col">{tt('driver.reports.settled')}</th><th scope="col">{tt('driver.reports.data-type')}</th></tr></thead>
                <tbody>
                  {data.tasks.rows.map((r) => (
                    <tr key={r.orderNumber}>
                      <td>{r.orderNumber}</td><td dir="ltr">{r.date}</td><td>{r.status}</td>
                      <td>{yer(r.codDueYer)}</td><td>{yer(r.codCollectedYer)}</td>
                      <td>{yer(r.codSettledYer)}</td><td>{r.isDemo ? tt('driver.reports.demo') : tt('driver.reports.real')}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>

          <section className="panel" aria-labelledby="driver-detail-title">
            <h2 id="driver-detail-title">{tt('driver.reports.success-differences-and-areas')}</h2>
            <div className="line"><span>{tt('driver.reports.success-rate')}</span><b>{data.tasks.successRate?.percent === null || data.tasks.successRate?.percent === undefined ? tt('driver.reports.no-finished-tasks') : `${data.tasks.successRate.percent}%`}</b></div>
            {data.tasks.successRate ? <p className="muted">{data.tasks.successRate.definitionAr}</p> : null}
            <div className="line"><span>{tt('driver.reports.rejected-an-assignment-received-after-another-driver')}</span><b>{data.tasks.reassignments?.rejectedByMe ?? 0} / {data.tasks.reassignments?.receivedAfterOther ?? 0}</b></div>
            <div className="line"><span>{tt('driver.reports.cod-shortfall-cod-overage')}</span><b>{yer(data.codDetail?.shortfallYer ?? 0)} / {yer(data.codDetail?.overageYer ?? 0)}</b></div>
            <div className="line"><span>{tt('driver.reports.manual-transfer-tasks-no-driver-cash')}</span><b>{data.codDetail?.manualTransfer.tasks ?? 0}</b></div>
            <div className="line"><span>{tt('driver.reports.return-fees-due-collected-remaining')}</span><b>{yer(data.returnFees?.dueYer ?? 0)} / {yer(data.returnFees?.collectedYer ?? 0)} / {yer(data.returnFees?.remainingYer ?? 0)}</b></div>
            <div className="line"><span>{tt('driver.reports.return-pickup-within-window')}</span><b>{data.pickupWindow?.collectedWithinPercent === null || data.pickupWindow?.collectedWithinPercent === undefined ? tt('driver.reports.no-pickups') : `${data.pickupWindow.collectedWithinPercent}%`}</b></div>
            {data.pickupWindow ? <p className="muted">{data.pickupWindow.deliveryWindowNoteAr}</p> : null}
            {data.regions?.length ? (
              <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('driver.reports.keyboard-horizontally-scrollable-table')}><table>
                <caption>{tt('driver.reports.your-tasks-by-order-snapshot-governorate-and')}</caption>
                <thead><tr><th scope="col">{tt('driver.reports.area')}</th><th scope="col">{tt('driver.reports.tasks-2')}</th><th scope="col">{tt('driver.reports.delivered-2')}</th><th scope="col">{tt('driver.reports.failed')}</th><th scope="col">{tt('driver.reports.average-minutes')}</th></tr></thead>
                <tbody>{data.regions.map((r) => (
                  <tr key={`${r.governorateCode}/${r.districtCode}`}>
                    <td dir="ltr">{r.governorateCode}/{r.districtCode}</td><td>{r.tasks}</td>
                    <td>{r.delivered}</td><td>{r.failed}</td><td>{r.averageMinutes ?? '—'}</td>
                  </tr>))}</tbody>
              </table></div>
            ) : null}
          </section>

          <section className="panel" aria-labelledby="recon-title">
            <h2 id="recon-title">{tt('driver.reports.ledger-reconciliation')} {data.reconciliation.allMatch ? tt('driver.reports.matched') : tt('driver.reports.with-shown-differences')}</h2>
            <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('driver.reports.keyboard-horizontally-scrollable-table')}><table>
              <caption>{tt('driver.reports.report-collections-and-settlement-versus-the-ledger')}</caption>
              <thead><tr><th scope="col">{tt('driver.reports.item')}</th><th scope="col">{tt('driver.reports.report')}</th><th scope="col">{tt('driver.reports.counterpart')}</th><th scope="col">{tt('driver.reports.difference')}</th></tr></thead>
              <tbody>
                {data.reconciliation.lines.map((l) => (
                  <tr key={l.key}>
                    <td>{dataText(l.labelAr, l.labelEn)}</td><td>{yer(l.reportYer)}</td><td>{yer(l.ledgerYer)}</td>
                    <td>{l.match ? tt('driver.reports.0-matching') : yer(l.differenceYer)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p className="muted">{dataText(data.reconciliation.noteAr, data.reconciliation.noteEn)}</p>
          </section>

          <section className="panel" aria-labelledby="export-title">
            <h2 id="export-title">{tt('driver.reports.safe-export')}</h2>
            <p className="muted">{tt('driver.reports.a-file-with-no-sensitive-customer-data')}</p>
            <div className="filters">
              <label>{tt('driver.reports.section')}<select value={section} onChange={(e) => setSection(e.target.value)}>
                  {exportSections().map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label>{tt('driver.reports.format')}<select value={format} onChange={(e) => setFormat(e.target.value)}>
                  <option value="csv">CSV</option>
                  <option value="json">JSON</option>
                  <option value="pdf">{tt('driver.reports.pdf-summary')}</option>
                </select>
              </label>
              <a className="btn" download
                href={`/api/driver/reports/export${reportQuery(applied, { section, format, ...extra() })}`}
                onClick={() => showToast(tt('driver.reports.report-file-download-started'))}>{tt('driver.reports.download-export')}</a>
            </div>
          </section>
        </>
      ) : null}
    </section>
  );
}
