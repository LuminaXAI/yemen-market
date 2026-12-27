'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage, dateTime, yer } from '@/lib/logic';

/**
 * الدفعة 14 للإدارة: مؤشرات تشغيل وتنبيهات ومطابقة دفتر وقائمة
 * تحقق إطلاق صنعاء. الأرقام حيّة من PostgreSQL مع فصل تجريبي عن
 * حقيقي، وقرار الجاهزية موثق بملاحظة ولا يُحتسب بالتجريبي.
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

interface Totals { count: number; grossItemsYer: number; totalYer: number }
interface Alert {
  key: string; labelAr: string; labelEn?: string | null; severity: string; count: number;
  amountYer: number; thresholdAr: string; thresholdEn?: string | null; samples: Record<string, unknown>[];
}
interface Dashboard {
  generatedAt: string; scopeNoteAr: string;
  orders: Totals & {
    byStatus: Record<string, { count: number; amountYer: number }>;
    real: Totals; demoOrMixed: Totals;
    cancellations: { count: number; totalYer: number; ratePercent: number };
    delivered: { count: number; grossItemsYer: number; totalYer: number; realCount: number; demoOrMixedCount: number };
    averageOrderTotalYer: number;
  };
  delivery: { shipments: number; delivered: number; failedOrReturned: number; active: number };
  cod: { dueYer: number; collectedYer: number; outstandingYer: number; settledYer: number; unsettledCollectedYer: number };
  manualTransfer: { payments: number; approvedOrBeyondYer: number; awaitingReview: number; expired: number };
  sellerFinance: {
    payables: number; grossYer: number; commissionYer: number; netYer: number;
    heldYer: number; frozenYer: number; paidYer: number; settlements: number;
  };
  afterSales: {
    disputes: number; returns: number; refunds: number;
    refundApprovedYer: number; refundExecutedYer: number; refundApprovedUnexecutedYer: number;
  };
  catalog: {
    sellers: number; sellersReal: number; sellersDemo: number;
    products: number; productsReal: number; productsDemo: number;
    publishedInStock: number; lowStockProducts: number;
  };
  reconciliation: {
    allMatch: boolean; noteAr: string; noteEn?: string | null;
    lines: { key: string; labelAr: string; labelEn?: string | null; leftYer: number; rightYer: number; differenceYer: number; match: boolean }[];
  };
  alerts: Alert[];
}
interface ChecklistItem {
  key: string; titleAr: string; titleEn?: string | null; kind: string; ownerAr: string;
  status: string; evidenceSatisfied: boolean | null;
  realCount: number; demoCount: number; evidenceAr: string;
  note: string | null; decidedAt: string | null;
}
interface Checklist {
  cityAr: string; cityEn?: string | null; readyCount: number; totalCount: number;
  launchReady: boolean; noteAr: string; noteEn?: string | null; items: ChecklistItem[];
}

function Card({ label, value, hint }: { label: string; value: string; hint?: string }) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  return <div className="card"><small className="muted">{label}</small><h3 style={{ margin: '6px 0' }}>{value}</h3>{hint && <p className="muted small">{hint}</p>}</div>;
}

export default function AdminOperations(
  { govs, say, canDecide = true }: { govs: { code: string; nameAr: string; nameEn?: string | null }[]; say: (t: string, e?: boolean) => void; canDecide?: boolean },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [gov, setGov] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [method, setMethod] = useState('');
  const [note, setNote] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      if (gov) p.set('governorate', gov);
      if (sellerId.trim()) p.set('sellerId', sellerId.trim());
      if (method) p.set('paymentMethod', method);
      const [d, c] = await Promise.all([
        api<{ data: Dashboard }>(`admin/reports/operations?${p}`),
        api<{ data: Checklist }>('admin/launch-checklist/sanaa'),
      ]);
      setDash(d.data); setChecklist(c.data);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.operations.could-not-load-operations-reports'), true);
    }
  }, [from, to, gov, sellerId, method, say]);

  useEffect(() => { void load(); }, [load]);

  async function decide(item: ChecklistItem, status: 'ready' | 'missing') {
    const text = (note[item.key] ?? '').trim();
    if (status === 'ready' && !text) {
      say(tt('admin.operations.readiness-acknowledgement-needs-a-documented-note-reference'), true); return;
    }
    if (!window.confirm(status === 'ready'
      ? tt('admin.operations.mark-ready-with-a-documented-note-demo-does', { v0: String(dataText(item.titleAr, item.titleEn)) })
      : tt('admin.operations.return-to-incomplete', { v0: String(dataText(item.titleAr, item.titleEn)) }))) return;
    setBusy(item.key);
    try {
      await api(`admin/launch-checklist/sanaa/${item.key}`, {
        method: 'PATCH', body: JSON.stringify({ status, note: text }),
      });
      say(status === 'ready' ? tt('admin.operations.readiness-recorded-with-audit') : tt('admin.operations.item-returned-to-incomplete-with-audit'));
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.operations.could-not-record-the-decision'), true);
    } finally { setBusy(''); }
  }

  if (!dash || !checklist) {
    return <div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel" /><div className="skel" /><p>{tt('admin.operations.loading-operations-indicators-from-the-database')}</p></div>;
  }
  const activeAlerts = dash.alerts.filter((a) => a.count > 0);
  return (
    <section>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.operations.operations-indicators')}{checklist.cityAr}</h3>
          <span className="muted small">{tt('admin.operations.updated')}{dateTime(dash.generatedAt)} {tt('admin.operations.yemen-time')}</span>
        </div>
        <p className="muted small">{dash.scopeNoteAr}</p>
        <form className="filters" onSubmit={(e) => { e.preventDefault(); void load(); }}>
          <input type="date" aria-label={tt('admin.operations.from-date')} value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" aria-label={tt('admin.operations.to-date')} value={to} onChange={(e) => setTo(e.target.value)} />
          <select aria-label={tt('admin.operations.governorate')} value={gov} onChange={(e) => setGov(e.target.value)}>
            <option value="">{tt('admin.operations.all-governorates')}</option>
            {govs.map((g) => <option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}
          </select>
          <input placeholder={tt('admin.operations.seller-id-optional')} value={sellerId} onChange={(e) => setSellerId(e.target.value)} />
          <select aria-label={tt('admin.operations.payment-method')} value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">{tt('admin.operations.all-payment-methods')}</option>
            <option value="cod">{tt('admin.operations.cash-on-delivery')}</option>
            <option value="manual_transfer">{tt('admin.operations.manual-transfer')}</option>
          </select>
          <button className="btn">{tt('admin.operations.apply-filters')}</button>
        </form>
        <div className="grid cards" style={{ marginTop: 14 }}>
          <Card label={tt('admin.operations.orders')} value={String(dash.orders.count)}
            hint={tt('admin.operations.real-demo-mixed', { v0: String(dash.orders.real.count), v1: String(dash.orders.demoOrMixed.count) })} />
          <Card label={tt('admin.operations.delivered-sales-items')} value={yer(dash.orders.delivered.grossItemsYer)}
            hint={tt('admin.operations.orders-real-demo', { v0: String(dash.orders.delivered.count), v1: String(dash.orders.delivered.realCount), v2: String(dash.orders.delivered.demoOrMixedCount) })} />
          <Card label={tt('admin.operations.cancellations')} value={String(dash.orders.cancellations.count)}
            hint={`${dash.orders.cancellations.ratePercent}% · ${yer(dash.orders.cancellations.totalYer)}`} />
          <Card label={tt('admin.operations.average-order')} value={yer(dash.orders.averageOrderTotalYer)} />
          <Card label={tt('admin.operations.active-delivered-shipments')} value={`${dash.delivery.active} / ${dash.delivery.delivered}`}
            hint={tt('admin.operations.failed-or-returned-of', { v0: String(dash.delivery.failedOrReturned), v1: String(dash.delivery.shipments) })} />
          <Card label={tt('admin.operations.cod-collected-outstanding')} value={`${yer(dash.cod.collectedYer)} / ${yer(dash.cod.outstandingYer)}`}
            hint={tt('admin.operations.settled-collected-unsettled', { v0: String(yer(dash.cod.settledYer)), v1: String(yer(dash.cod.unsettledCollectedYer)) })} />
          <Card label={tt('admin.operations.approved-transfer')} value={yer(dash.manualTransfer.approvedOrBeyondYer)}
            hint={tt('admin.operations.awaiting-review-expired', { v0: String(dash.manualTransfer.awaitingReview), v1: String(dash.manualTransfer.expired) })} />
          <Card label={tt('admin.operations.seller-payables-net')} value={yer(dash.sellerFinance.netYer)}
            hint={tt('admin.operations.held-frozen-paid', { v0: String(yer(dash.sellerFinance.heldYer)), v1: String(yer(dash.sellerFinance.frozenYer)), v2: String(yer(dash.sellerFinance.paidYer)) })} />
          <Card label={tt('admin.operations.disputes-returns-refunds')} value={`${dash.afterSales.disputes} / ${dash.afterSales.returns} / ${dash.afterSales.refunds}`}
            hint={tt('admin.operations.approved-unexecuted', { v0: String(yer(dash.afterSales.refundApprovedUnexecutedYer)) })} />
          <Card label={tt('admin.operations.real-demo-sellers')} value={`${dash.catalog.sellersReal} / ${dash.catalog.sellersDemo}`}
            hint={tt('admin.operations.real-products-demo-low-stock', { v0: String(dash.catalog.productsReal), v1: String(dash.catalog.productsDemo), v2: String(dash.catalog.lowStockProducts) })} />
        </div>
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.operations.operations-alerts')}</h3>
          <span className={`tag ${activeAlerts.length ? 'warn' : ''}`}>{activeAlerts.length} {tt('admin.operations.active-alerts')}</span></div>
        {activeAlerts.length === 0
          ? <p className="muted">{tt('admin.operations.no-active-alerts-at-the-current-thresholds')}</p>
          : <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.operations.keyboard-horizontally-scrollable-table')}><table>
              <thead><tr><th scope="col">{tt('admin.operations.alert')}</th><th scope="col">{tt('admin.operations.count')}</th><th scope="col">{tt('admin.operations.amount')}</th><th scope="col">{tt('admin.operations.threshold')}</th><th scope="col">{tt('admin.operations.examples')}</th></tr></thead>
              <tbody>{activeAlerts.map((a) => (
                <tr key={a.key}>
                  <td><b>{dataText(a.labelAr, a.labelEn)}</b><br /><span className="tag warn">{a.severity === 'high' ? tt('admin.operations.high') : a.severity === 'medium' ? tt('admin.operations.medium') : tt('admin.operations.low')}</span></td>
                  <td>{a.count}</td>
                  <td>{a.amountYer ? yer(a.amountYer) : '—'}</td>
                  <td className="small">{dataText(a.thresholdAr, a.thresholdEn)}</td>
                  <td className="small">{a.samples.map((s) => String(s.orderNumber ?? s.id ?? s.sellerId ?? '')).filter(Boolean).join(tt('admin.operations.text')) || '—'}</td>
                </tr>))}
              </tbody></table></div>}
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.operations.financial-reconciliation-with-the-ledger')}</h3>
          <span className={`tag ${dash.reconciliation.allMatch ? '' : 'warn'}`}>
            {dash.reconciliation.allMatch ? tt('admin.operations.all-match') : tt('admin.operations.there-is-a-difference-review-the-lines')}
          </span></div>
        <p className="muted small">{dash.reconciliation.noteAr}</p>
        <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.operations.keyboard-horizontally-scrollable-table')}><table>
          <thead><tr><th scope="col">{tt('admin.operations.item')}</th><th scope="col">{tt('admin.operations.business-records')}</th><th scope="col">{tt('admin.operations.ledger-counterpart')}</th><th scope="col">{tt('admin.operations.difference')}</th><th scope="col">{tt('admin.operations.status')}</th></tr></thead>
          <tbody>{dash.reconciliation.lines.map((l) => (
            <tr key={l.key}><td>{dataText(l.labelAr, l.labelEn)}</td><td>{yer(l.leftYer)}</td><td>{yer(l.rightYer)}</td>
              <td>{yer(l.differenceYer)}</td>
              <td><span className={`tag ${l.match ? '' : 'warn'}`}>{l.match ? tt('admin.operations.matches') : tt('admin.operations.difference-2')}</span></td></tr>))}
          </tbody></table></div>
      </div>

      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.operations.sanaa-pilot-launch-checklist')}</h3>
          <span className={`tag ${checklist.launchReady ? '' : 'warn'}`}>
            {checklist.readyCount}/{checklist.totalCount} {tt('admin.operations.ready')}{checklist.launchReady ? tt('admin.operations.complete') : tt('admin.operations.no-public-launch-yet')}
          </span>
        </div>
        <p className="muted small">{checklist.noteAr}</p>
        <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.operations.keyboard-horizontally-scrollable-table')}><table>
          <thead><tr><th scope="col">{tt('admin.operations.item')}</th><th scope="col">{tt('admin.operations.evidence-from-the-database')}</th><th scope="col">{tt('admin.operations.status')}</th><th scope="col">{tt('admin.operations.documented-decision')}</th></tr></thead>
          <tbody>{checklist.items.map((item) => (
            <tr key={item.key}>
              <td><b>{dataText(item.titleAr, item.titleEn)}</b><br /><span className="muted small">{item.ownerAr}</span></td>
              <td className="small">{item.evidenceAr}
                {item.kind === 'evidence' && <><br />{tt('admin.operations.real')}{item.realCount} {tt('admin.operations.demo-does-not-count')}{item.demoCount}</>}
              </td>
              <td><span className={`tag ${item.status === 'ready' ? '' : 'warn'}`}>
                {item.status === 'ready' ? tt('admin.operations.ready-2') : tt('admin.operations.missing')}</span>
                {item.decidedAt && <><br /><span className="muted small">{dateTime(item.decidedAt)}</span></>}
                {item.note && <><br /><span className="muted small">{item.note}</span></>}
              </td>
              <td>
                {!canDecide ? <span className="muted small">{tt('admin.operations.readiness-decision-is-owner-only')}</span> : <>
                <input placeholder={tt('admin.operations.decision-note-reference-required-for-readiness')}
                  value={note[item.key] ?? ''}
                  onChange={(e) => setNote({ ...note, [item.key]: e.target.value })} />
                <div className="actions" style={{ marginTop: 8 }}>
                  <button className="btn small" disabled={busy === item.key}
                    onClick={() => void decide(item, 'ready')}>{tt('admin.operations.mark-ready')}</button>
                  <button className="btn ghost small" disabled={busy === item.key}
                    onClick={() => void decide(item, 'missing')}>{tt('admin.operations.return-to-incomplete-2')}</button>
                </div>
                </>}
              </td>
            </tr>))}
          </tbody></table></div>
      </div>
    </section>
  );
}
