'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, barPercent, reportQuery, yer,
  REPORT_SCOPE_LABEL, type ReportFilter,
} from '@/lib/logic';

/**
 * الدفعة 28: تقرير بائع ذاتي معزول خادمياً بفلاتر فترة عدن وفصل
 * تجريبي/حقيقي وتصدير CSV/JSON آمن بلا بيانات عميل حساسة ومطابقة
 * دفتر صريحة. الرسم أعمدة بسيطة ببديل نصي جدولي لقارئات الشاشة.
 */

interface Daily { date: string; count: number; amountYer: number }
interface Recon { key: string; labelAr: string; labelEn?: string | null; reportYer: number; ledgerYer: number; differenceYer: number; match: boolean }
interface SellerReport {
  discounts?: { sellerCouponYer: number; platformCouponYer: number };
  finance?: {
    payableBuckets: { pendingYer: number; availableYer: number; heldYer: number; frozenYer: number; paidYer: number };
    refunds: { executedYer: number; pendingYer: number };
    debts: { outstandingYer: number };
  };
  seller: { id: string; nameAr: string; nameEn?: string | null; isDemo: boolean };
  followerCount?: number;
  period: { from: string | null; to: string | null; timezone: string; scope: string };
  sales: {
    totals: { orders: number; grossYer: number; deliveredOrders: number; deliveredGrossYer: number; cancelledOrders: number };
    real: { orders: number; grossYer: number };
    demoOrMixed: { orders: number; grossYer: number };
    daily: Daily[];
    series?: Array<{ period: string; count: number; amountYer: number }>;
    previousPeriod?: { grossChangePercent: number | null; ordersChangePercent: number | null } | null;
    netSalesYer?: number; completedOrders?: number; cancelledOrders?: number; returnedOrders?: number;
    rows: Array<{ orderNumber: string; date: string; status: string; paymentMethod: string; quantity: number; grossYer: number; isDemo: boolean }>;
  };
  products: { count: number; published: number; returnRate?: { percent: number | null; definitionAr: string }; mostSold?: Array<{ nameAr: string; nameEn?: string | null; soldQuantity: number }>; noSales?: Array<{ nameAr: string; nameEn?: string | null }>; rows: Array<{ productId: string; nameAr: string; nameEn?: string | null; status: string; soldQuantity: number; soldGrossYer: number; stock: number; isDemo: boolean }> };
  inventory: { snapshotNoteAr: string; totalStock: number; lowStockVariants: number; outOfStockVariants: number; movements: { count: number; netDelta: number } };
  reviews: { count: number; published: number; averageRating: number | null };
  disputes: { count: number; open: number; frozenYer: number };
  returns: { count: number; frozenYer: number };
  payables: { count: number; grossYer: number; commissionYer: number; netYer: number; paidYer: number; heldYer: number; frozenYer: number };
  settlements: { count: number; netYer: number; paidYer: number };
  reconciliation: { lines: Recon[]; allMatch: boolean; noteAr: string; noteEn?: string | null };
}

const exportSections = (): Array<[string, string]> => [
  ['sales', tt('seller.reports.sales')], ['products', tt('seller.reports.products')], ['inventory', tt('seller.inventory.stock-movements')],
  ['reviews', tt('seller.reports.reviews')], ['disputes', tt('seller.reports.disputes')], ['payables', tt('seller.reports.earnings')],
  ['settlements', tt('seller.reports.settlements')], ['refunds', tt('seller.reports.refunds')],
];

export default function SellerReports(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [filter, setFilter] = useState<ReportFilter>({ from: '', to: '', scope: 'all' });
  const [applied, setApplied] = useState<ReportFilter>(filter);
  const [data, setData] = useState<SellerReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState('sales');
  const [granularity, setGranularity] = useState('daily');
  const [productId, setProductId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [district, setDistrict] = useState('');
  const extra = () => ({ granularity, productId, categoryId, governorate, district });
  const [format, setFormat] = useState('csv');

  const load = useCallback(async (f: ReportFilter) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/seller/reports${reportQuery(f, extra())}`);
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setData((b as { data: SellerReport }).data);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.reports.could-not-load-the-report'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(applied); }, [applied]); // eslint-disable-line

  const maxDaily = Math.max(0, ...(data?.sales.daily.map((d) => d.amountYer) ?? []));

  return (
    <section aria-labelledby="seller-reports-title">
      <div className="hero">
        <h1 id="seller-reports-title">{tt('seller.reports.my-reports')}</h1>
        <p>
          {tt('seller.reports.sales-products-stock-reviews-disputes-earnings-and')}{data?.seller.isDemo ? tt('seller.reports.your-store-is-labelled-demo-so-its') : ''}
        </p>
      </div>

      <form
        className="filters"
        aria-label={tt('seller.reports.report-filters')}
        onSubmit={(e) => { e.preventDefault(); setApplied(filter); }}
      >
        <label>{tt('seller.reports.from-date-aden')}<input type="date" value={filter.from}
            onChange={(e) => setFilter({ ...filter, from: e.target.value })} />
        </label>
        <label>{tt('seller.reports.to-date-aden')}<input type="date" value={filter.to}
            onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
        </label>
        <label>{tt('seller.reports.data-scope')}<select value={filter.scope}
            onChange={(e) => setFilter({ ...filter, scope: e.target.value as ReportFilter['scope'] })}>
            {(Object.keys(REPORT_SCOPE_LABEL) as ReportFilter['scope'][]).map((s) => (
              <option key={s} value={s}>{REPORT_SCOPE_LABEL[s]}</option>
            ))}
          </select>
        </label>
        <label>{tt('seller.reports.time-grouping')}<select value={granularity} onChange={(e) => setGranularity(e.target.value)}>
            <option value="daily">{tt('seller.notifications.daily')}</option>
            <option value="weekly">{tt('seller.reports.weekly-starts-saturday')}</option>
            <option value="monthly">{tt('seller.reports.monthly')}</option>
          </select>
        </label>
        <label>{tt('seller.reports.product-id-optional')}<input value={productId} onChange={(e) => setProductId(e.target.value)} dir="ltr" />
        </label>
        <label>{tt('seller.reports.category-id-optional')}<input value={categoryId} onChange={(e) => setCategoryId(e.target.value)} dir="ltr" />
        </label>
        <label>{tt('seller.reports.governorate-code-optional')}<input value={governorate} onChange={(e) => setGovernorate(e.target.value)} dir="ltr" placeholder="sanaa-city" />
        </label>
        <label>{tt('seller.reports.district-code-optional')}<input value={district} onChange={(e) => setDistrict(e.target.value)} dir="ltr" placeholder="al-tahrir" />
        </label>
        <button type="submit" className="btn">{tt('seller.reports.apply-filters')}</button>
        <button type="button" className="btn btn-ghost"
          onClick={() => { const f = { from: '', to: '', scope: 'all' as const }; setFilter(f); setApplied(f); }}>
          {tt('seller.reports.whole-period')}</button>
      </form>

      {loading ? <div className="skeleton" role="status" aria-label={tt('seller.reports.loading-report')} /> : null}
      {error ? (
        <div className="panel state" role="alert">
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => void load(applied)}>{tt('seller.app.retry')}</button>
        </div>
      ) : null}

      {!loading && !error && data ? (
        <>
          <section className="stats" aria-label={tt('seller.reports.sales-and-earnings-indicators')}>
            <div className="stat"><div className="num">{data.sales.totals.orders}</div><div className="lbl">{tt('seller.reports.period-orders')}</div></div>
            <div className="stat"><div className="num">{yer(data.sales.totals.grossYer)}</div><div className="lbl">{tt('seller.reports.your-store-items-total')}</div></div>
            <div className="stat"><div className="num">{yer(data.sales.real.grossYer)}</div><div className="lbl">{tt('seller.reports.real-orders', { v0: String(data.sales.real.orders) })}</div></div>
            <div className="stat"><div className="num">{yer(data.sales.demoOrMixed.grossYer)}</div><div className="lbl">{tt('seller.reports.demo-mixed-orders', { v0: String(data.sales.demoOrMixed.orders) })}</div></div>
            <div className="stat"><div className="num">{yer(data.payables.netYer)}</div><div className="lbl">{tt('seller.reports.net-delivered-earnings')}</div></div>
            <div className="stat"><div className="num">{yer(data.settlements.paidYer)}</div><div className="lbl">{tt('seller.reports.paid-settlements-disbursed')}</div></div>
            <div className="stat"><div className="num">{data.followerCount??0}</div><div className="lbl">{tt('seller.reports.followers')}</div></div>
          </section>
          <p className="muted small">{tt('seller.reports.followers-note')}</p>

          {data.sales.totals.orders === 0 ? (
            <div className="panel state"><p>{tt('seller.reports.no-sales-in-this-period-and-scope')}</p></div>
          ) : (
            <section className="panel" aria-labelledby="daily-title">
              <h2 id="daily-title">{tt('seller.reports.daily-sales-aden')}</h2>
              <div role="img" aria-label={tt('seller.reports.bar-chart-of-days-of-sales-highest', { v0: String(data.sales.daily.length), v1: String(yer(maxDaily)) })}>
                {data.sales.daily.map((d) => (
                  <div key={d.date} className="line">
                    <span dir="ltr">{d.date}</span>
                    <span aria-hidden style={{ flex: 1, marginInline: 12, background: '#e7e2d5', borderRadius: 6, height: 14 }}>
                      <span style={{ display: 'block', height: '100%', width: `${barPercent(d.amountYer, maxDaily)}%`, background: '#14532d', borderRadius: 6 }} />
                    </span>
                    <span>{tt('seller.reports.orders', { v0: String(yer(d.amountYer)), v1: String(d.count) })}</span>
                  </div>
                ))}
              </div>
              <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('seller.reports.keyboard-horizontally-scrollable-table')}><table>
                <caption>{tt('seller.reports.text-alternative-to-the-chart-sales-each')}</caption>
                <thead><tr><th scope="col">{tt('seller.reports.day')}</th><th scope="col">{tt('seller.reports.orders-2')}</th><th scope="col">{tt('seller.reports.total')}</th></tr></thead>
                <tbody>
                  {data.sales.daily.map((d) => (
                    <tr key={d.date}><td dir="ltr">{d.date}</td><td>{d.count}</td><td>{yer(d.amountYer)}</td></tr>
                  ))}
                </tbody>
              </table></div>
            </section>
          )}

          <section className="panel" aria-labelledby="products-title">
            <h2 id="products-title">{tt('seller.reports.my-products-and-stock')}</h2>
            <p className="muted">
              {tt('seller.reports.published-of-current-stock-low-out-period', { v0: String(data.products.published), v1: String(data.products.count), v2: String(data.inventory.totalStock), v3: String(' '), v4: String(data.inventory.lowStockVariants), v5: String(data.inventory.outOfStockVariants), v6: String(' '), v7: String(data.inventory.movements.count), v8: String(data.inventory.movements.netDelta) })}<br />{data.inventory.snapshotNoteAr}.
            </p>
            {data.products.rows.length === 0 ? <p>{tt('seller.reports.no-products-in-this-scope')}</p> : (
              <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('seller.reports.keyboard-horizontally-scrollable-table')}><table>
                <caption>{tt('seller.reports.period-sales-and-current-stock-per-product')}</caption>
                <thead><tr><th scope="col">{tt('seller.reports.product')}</th><th scope="col">{tt('seller.app.status')}</th><th scope="col">{tt('seller.reports.sold')}</th><th scope="col">{tt('seller.reports.sold-value')}</th><th scope="col">{tt('seller.reports.stock-now')}</th><th scope="col">{tt('seller.reports.data-type')}</th></tr></thead>
                <tbody>
                  {data.products.rows.map((p) => (
                    <tr key={p.productId}>
                      <td>{dataText(p.nameAr, p.nameEn)}</td><td>{p.status}</td><td>{p.soldQuantity}</td>
                      <td>{yer(p.soldGrossYer)}</td><td>{p.stock}</td>
                      <td>{p.isDemo ? tt('seller.inventory.demo') : tt('seller.reports.real')}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>

          <section className="panel" aria-labelledby="after-title">
            <h2 id="after-title">{tt('seller.reports.reviews-disputes-returns-and-earnings')}</h2>
            <div className="line"><span>{tt('seller.reports.published-reviews-all')}</span><b>{data.reviews.published} / {data.reviews.count}{data.reviews.averageRating !== null ? tt('seller.reports.average-of-5', { v0: String(data.reviews.averageRating) }) : ''}</b></div>
            <div className="line"><span>{tt('seller.reports.open-disputes-all-frozen')}</span><b>{data.disputes.open} / {data.disputes.count} · {yer(data.disputes.frozenYer)}</b></div>
            <div className="line"><span>{tt('seller.reports.returns-frozen')}</span><b>{data.returns.count} · {yer(data.returns.frozenYer)}</b></div>
            <div className="line"><span>{tt('seller.reports.earnings-total-commission-net')}</span><b>{yer(data.payables.grossYer)} / {yer(data.payables.commissionYer)} / {yer(data.payables.netYer)}</b></div>
            <div className="line"><span>{tt('seller.reports.paid-held-frozen-from-earnings')}</span><b>{yer(data.payables.paidYer)} / {yer(data.payables.heldYer)} / {yer(data.payables.frozenYer)}</b></div>
            <div className="line"><span>{tt('seller.reports.period-settlements-their-net')}</span><b>{data.settlements.count} · {yer(data.settlements.netYer)}</b></div>
          </section>

          <section className="panel" aria-labelledby="finance-detail-title">
            <h2 id="finance-detail-title">{tt('seller.reports.net-discounts-refunds-and-debts')}</h2>
            <div className="line"><span>{tt('seller.reports.completed-cancelled-completed-return-orders')}</span><b>{data.sales.completedOrders ?? 0} / {data.sales.cancelledOrders ?? 0} / {data.sales.returnedOrders ?? 0}</b></div>
            <div className="line"><span>{tt('seller.reports.net-sales-delivered-seller-discount-executed-refund')}</span><b>{yer(data.sales.netSalesYer ?? 0)}</b></div>
            <div className="line"><span>{tt('seller.reports.coupon-discount-seller-platform')}</span><b>{yer(data.discounts?.sellerCouponYer ?? 0)} / {yer(data.discounts?.platformCouponYer ?? 0)}</b></div>
            <div className="line"><span>{tt('seller.reports.earnings-pending-available-held-frozen-paid')}</span><b>{yer(data.finance?.payableBuckets.pendingYer ?? 0)} / {yer(data.finance?.payableBuckets.availableYer ?? 0)} / {yer(data.finance?.payableBuckets.heldYer ?? 0)} / {yer(data.finance?.payableBuckets.frozenYer ?? 0)} / {yer(data.finance?.payableBuckets.paidYer ?? 0)}</b></div>
            <div className="line"><span>{tt('seller.reports.executed-pending-refunds-outstanding-debt')}</span><b>{yer(data.finance?.refunds.executedYer ?? 0)} / {yer(data.finance?.refunds.pendingYer ?? 0)} · {yer(data.finance?.debts.outstandingYer ?? 0)}</b></div>
            <div className="line"><span>{tt('seller.reports.overall-return-rate')}</span><b>{data.products.returnRate?.percent === null || data.products.returnRate?.percent === undefined ? tt('seller.reports.no-sales-as-denominator') : `${data.products.returnRate.percent}%`}</b></div>
            {data.products.returnRate ? <p className="muted">{data.products.returnRate.definitionAr}</p> : null}
            {data.sales.previousPeriod ? <p className="muted">{tt('seller.reports.equal-previous-period-comparison-total')}{data.sales.previousPeriod.grossChangePercent === null ? tt('seller.reports.no-previous') : `${data.sales.previousPeriod.grossChangePercent}%`} {tt('seller.reports.orders-3')}{data.sales.previousPeriod.ordersChangePercent === null ? tt('seller.reports.no-previous') : `${data.sales.previousPeriod.ordersChangePercent}%`}</p> : null}
            {data.products.mostSold?.length ? <p className="muted">{tt('seller.reports.best-sellers')}{data.products.mostSold.map((x) => `${dataText(x.nameAr, x.nameEn)} (${x.soldQuantity})`).join(tt('seller.app.text'))}</p> : null}
            {data.products.noSales?.length ? <p className="muted">{tt('seller.reports.with-no-sales-in-the-period')}{data.products.noSales.map((x) => dataText(x.nameAr, x.nameEn)).join(tt('seller.app.text'))}</p> : null}
          </section>

          <section className="panel" aria-labelledby="recon-title">
            <h2 id="recon-title">{tt('seller.reports.financial-ledger-reconciliation')}{data.reconciliation.allMatch ? tt('seller.reports.matching') : tt('seller.reports.with-shown-differences')}</h2>
            <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('seller.reports.keyboard-horizontally-scrollable-table')}><table>
              <caption>{tt('seller.reports.report-totals-versus-ledger-entries-and-their')}</caption>
              <thead><tr><th scope="col">{tt('seller.reports.item')}</th><th scope="col">{tt('seller.reports.report')}</th><th scope="col">{tt('seller.reports.ledger')}</th><th scope="col">{tt('seller.reports.difference')}</th></tr></thead>
              <tbody>
                {data.reconciliation.lines.map((l) => (
                  <tr key={l.key}>
                    <td>{dataText(l.labelAr, l.labelEn)}</td><td>{yer(l.reportYer)}</td><td>{yer(l.ledgerYer)}</td>
                    <td>{l.match ? tt('seller.reports.0-matching') : yer(l.differenceYer)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p className="muted">{dataText(data.reconciliation.noteAr, data.reconciliation.noteEn)}</p>
          </section>

          <section className="panel" aria-labelledby="export-title">
            <h2 id="export-title">{tt('seller.reports.safe-export')}</h2>
            <p className="muted">{tt('seller.reports.a-file-with-no-customer-name-phone')}</p>
            <div className="filters">
              <label>{tt('seller.reports.section')}<select value={section} onChange={(e) => setSection(e.target.value)}>
                  {exportSections().map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label>{tt('seller.reports.format')}<select value={format} onChange={(e) => setFormat(e.target.value)}>
                  <option value="csv">CSV</option>
                  <option value="json">JSON</option>
                  <option value="pdf">{tt('seller.reports.pdf-summary')}</option>
                </select>
              </label>
              <a
                className="btn"
                href={`/api/seller/reports/export${reportQuery(applied, { section, format, ...extra() })}`}
                download
                onClick={() => showToast(tt('seller.reports.report-file-download-started'))}
              >
                {tt('seller.reports.download-export')}</a>
            </div>
          </section>
        </>
      ) : null}
    </section>
  );
}
