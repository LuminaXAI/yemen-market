'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, barPercent, reportQuery, yer,
  REPORT_SCOPE_LABEL, type ReportFilter,
} from '@/lib/logic';

/**
 * الدفعة 28: تقارير إدارة للبائعين والسائقين — الكل أو بفلتر معرف،
 * فترة عدن وفصل تجريبي/حقيقي ومطابقة دفتر لكل صف. العرض والتصدير
 * مصنّفان خادمياً بصلاحيات فرعية؛ الواجهة تخفي أزرار التصدير فقط
 * عمن لا صلاحية تصدير له، والخادم يرفض مباشرة 403.
 */

interface SellerRow {
  rank?: number; unsettledYer?: number; debtOutstandingYer?: number;
  sellerId: string; nameAr: string; nameEn?: string | null; isDemo: boolean; orders: number; grossYer: number;
  realGrossYer: number; demoOrMixedGrossYer: number; payablesNetYer: number;
  settlementsPaidYer: number; openDisputes: number; reconciliationAllMatch: boolean;
}
interface DriverRow {
  rank?: number; successPercent?: number | null; shortfallYer?: number; overageYer?: number;
  driverId: string; nameAr: string | null; nameEn?: string | null; isDemo: boolean; tasks: number; delivered: number;
  collectedYer: number; settledYer: number; unsettledCollectedYer: number;
  pickups: number; averageMinutes: number | null; reconciliationAllMatch: boolean;
}

export default function AdminReports(
  { say, canExportSellers, canExportDrivers }: {
    say: (m: string, e?: boolean) => void;
    canExportSellers: boolean;
    canExportDrivers: boolean;
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [filter, setFilter] = useState<ReportFilter>({ from: '', to: '', scope: 'all' });
  const [applied, setApplied] = useState<ReportFilter>(filter);
  const [sellers, setSellers] = useState<SellerRow[] | null>(null);
  const [criteria, setCriteria] = useState('');
  const [drivers, setDrivers] = useState<DriverRow[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (f: ReportFilter) => {
    setLoading(true);
    const fetchJson = async (path: string) => {
      const r = await fetch(`/api/${path}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      return (b as { data: Record<string, unknown> }).data;
    };
    // كل تقرير مستقل: صلاحية أحدهما لا تحجب الآخر عند 403.
    const [s, d] = await Promise.allSettled([
      fetchJson(`admin/reports/sellers${reportQuery(f)}`),
      fetchJson(`admin/reports/drivers${reportQuery(f)}`),
    ]);
    setSellers(s.status === 'fulfilled' ? (s.value.sellers as SellerRow[]) : null);
    if (s.status === 'fulfilled') setCriteria(String(s.value.rankingCriteriaAr ?? ''));
    setDrivers(d.status === 'fulfilled' ? (d.value.drivers as DriverRow[]) : null);
    if (s.status === 'rejected' && d.status === 'rejected') {
      setError(s.reason instanceof Error ? s.reason.message : tt('admin.reports.could-not-load-reports'));
    } else {
      setError('');
      if (s.status === 'rejected') say(tt('admin.reports.seller-report-is-not-available-to-your-permission'), true);
      if (d.status === 'rejected') say(tt('admin.reports.driver-report-is-not-available-to-your-permission'), true);
    }
    setLoading(false);
  }, [say]);

  useEffect(() => { void load(applied); }, [applied, load]);
  const maxSellerGross = Math.max(0, ...(sellers?.map((s) => s.grossYer) ?? []));

  return (
    <section aria-labelledby="admin-reports-title">
      <h2 id="admin-reports-title">{tt('admin.reports.seller-driver-reports')}</h2>
      <p className="muted">
        {tt('admin.reports.aden-time-period-with-explicit-demo-real-separation')}{criteria ? <><br />{criteria}</> : null}
      </p>

      <form className="filters" aria-label={tt('admin.reports.report-filters')}
        onSubmit={(e) => { e.preventDefault(); setApplied(filter); }}>
        <label>{tt('admin.reports.from-date-aden')}<input type="date" value={filter.from}
            onChange={(e) => setFilter({ ...filter, from: e.target.value })} />
        </label>
        <label>{tt('admin.reports.to-date-aden')}<input type="date" value={filter.to}
            onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
        </label>
        <label>{tt('admin.reports.data-scope')}<select value={filter.scope}
            onChange={(e) => setFilter({ ...filter, scope: e.target.value as ReportFilter['scope'] })}>
            {(Object.keys(REPORT_SCOPE_LABEL) as ReportFilter['scope'][]).map((s) => (
              <option key={s} value={s}>{REPORT_SCOPE_LABEL[s]}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn">{tt('admin.reports.apply-filters')}</button>
      </form>

      {loading ? <p role="status">{tt('admin.reports.loading-reports')}</p> : null}
      {error ? (
        <div className="errorBox" role="alert">
          {error}<br />
          <button type="button" className="btn small" onClick={() => void load(applied)}>{tt('admin.reports.retry')}</button>
        </div>
      ) : null}

      {!loading && sellers ? (
        <section className="panel" aria-labelledby="sellers-report-title">
          <div className="panelHead">
            <h3 id="sellers-report-title">{tt('admin.reports.sellers')}</h3>
            {canExportSellers ? (
              <span>
                <a className="btn ghost small" download
                  href={`/api/admin/reports/sellers/export${reportQuery(applied, { format: 'csv' })}`}>
                  {tt('admin.reports.export-csv')}</a>{' '}
                <a className="btn ghost small" download
                  href={`/api/admin/reports/sellers/export${reportQuery(applied, { format: 'json' })}`}>
                  {tt('admin.reports.export-json')}</a>{' '}
                <a className="btn ghost small" download
                  href={`/api/admin/reports/drivers/export${reportQuery(applied, { format: 'pdf' })}`}>
                  {tt('admin.reports.export-pdf')}</a>{' '}
                <a className="btn ghost small" download
                  href={`/api/admin/reports/sellers/export${reportQuery(applied, { format: 'pdf' })}`}>
                  {tt('admin.reports.export-pdf')}</a>
              </span>
            ) : <span className="muted small">{tt('admin.reports.export-is-for-finance-permission')}</span>}
          </div>
          {sellers.length === 0 ? <p>{tt('admin.reports.no-sellers-in-this-scope')}</p> : (
            <>
              <div role="img" aria-label={tt('admin.reports.bar-chart-of-gross-sales-for-sellers-highest', { v0: String(sellers.length), v1: String(yer(maxSellerGross)) })}>
                {sellers.map((s) => (
                  <div key={s.sellerId} className="line">
                    <span>{dataText(s.nameAr, s.nameEn)}{s.isDemo ? tt('admin.reports.demo') : ''}</span>
                    <span aria-hidden style={{ flex: 1, marginInline: 12, background: '#e7e2d5', borderRadius: 6, height: 14 }}>
                      <span style={{ display: 'block', height: '100%', width: `${barPercent(s.grossYer, maxSellerGross)}%`, background: '#14532d', borderRadius: 6 }} />
                    </span>
                    <span>{yer(s.grossYer)}</span>
                  </div>
                ))}
              </div>
              <table>
                <caption>{tt('admin.reports.text-alternative-for-the-chart-and-each-seller')}</caption>
                <thead><tr><th scope="col">{tt('admin.reports.seller')}</th><th scope="col">{tt('admin.reports.orders')}</th><th scope="col">{tt('admin.reports.gross')}</th><th scope="col">{tt('admin.reports.real')}</th><th scope="col">{tt('admin.reports.demo-mixed')}</th><th scope="col">{tt('admin.reports.net-payables')}</th><th scope="col">{tt('admin.reports.settlement-payouts')}</th><th scope="col">{tt('admin.reports.open-disputes')}</th><th scope="col">{tt('admin.reports.ledger-reconciliation')}</th></tr></thead>
                <tbody>
                  {sellers.map((s) => (
                    <tr key={s.sellerId}>
                      <td>{s.rank ? `#${s.rank} ` : ''}{dataText(s.nameAr, s.nameEn)}{s.isDemo ? tt('admin.reports.demo') : ''}</td><td>{s.orders}</td>
                      <td>{yer(s.grossYer)}</td><td>{yer(s.realGrossYer)}</td>
                      <td>{yer(s.demoOrMixedGrossYer)}</td><td>{yer(s.payablesNetYer)}</td>
                      <td>{yer(s.settlementsPaidYer)}</td><td>{s.openDisputes}</td>
                      <td>{s.reconciliationAllMatch ? tt('admin.reports.matching') : tt('admin.reports.differences-shown-in-their-detailed-report')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
      ) : null}

      {!loading && drivers ? (
        <section className="panel" aria-labelledby="drivers-report-title">
          <div className="panelHead">
            <h3 id="drivers-report-title">{tt('admin.reports.drivers')}</h3>
            {canExportDrivers ? (
              <span>
                <a className="btn ghost small" download
                  href={`/api/admin/reports/drivers/export${reportQuery(applied, { format: 'csv' })}`}>
                  {tt('admin.reports.export-csv')}</a>{' '}
                <a className="btn ghost small" download
                  href={`/api/admin/reports/drivers/export${reportQuery(applied, { format: 'json' })}`}>
                  {tt('admin.reports.export-json')}</a>
              </span>
            ) : <span className="muted small">{tt('admin.reports.export-is-for-operations-finance-permission')}</span>}
          </div>
          {drivers.length === 0 ? <p>{tt('admin.reports.no-drivers-in-this-scope')}</p> : (
            <table>
              <caption>{tt('admin.reports.each-driver-s-tasks-collection-settlement-and-reconciliation')}</caption>
              <thead><tr><th scope="col">{tt('admin.reports.driver')}</th><th scope="col">{tt('admin.reports.tasks')}</th><th scope="col">{tt('admin.reports.delivered')}</th><th scope="col">{tt('admin.reports.collected')}</th><th scope="col">{tt('admin.reports.settled')}</th><th scope="col">{tt('admin.reports.in-hand')}</th><th scope="col">{tt('admin.reports.return-pickups')}</th><th scope="col">{tt('admin.reports.average-assignment-to-delivery')}</th><th scope="col">{tt('admin.reports.ledger-reconciliation')}</th></tr></thead>
              <tbody>
                {drivers.map((d) => (
                  <tr key={d.driverId}>
                    <td>{d.rank ? `#${d.rank} ` : ''}{d.nameAr || d.driverId}{d.isDemo ? tt('admin.reports.demo') : ''}</td>
                    <td>{d.tasks}</td><td>{d.delivered}</td><td>{yer(d.collectedYer)}</td>
                    <td>{yer(d.settledYer)}</td><td>{yer(d.unsettledCollectedYer)}</td>
                    <td>{d.pickups}</td>
                    <td>{d.averageMinutes === null ? '—' : tt('admin.reports.minutes', { v0: String(d.averageMinutes) })}</td>
                    <td>{d.reconciliationAllMatch ? tt('admin.reports.matching') : tt('admin.reports.differences-shown-in-their-detailed-report')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
    </section>
  );
}
