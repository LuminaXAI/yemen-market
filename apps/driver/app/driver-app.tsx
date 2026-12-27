'use client';

import dynamic from 'next/dynamic';
/* الدفعة 31: أقسام ثانوية عند الحاجة */
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
const SectionLoading=()=>{const{t}=useLanguage();return<div className="state" role="status" aria-live="polite" aria-busy="true">{t('common.loadingSection')}</div>};
const AccountSecurity=dynamic(()=>import('./account-security'),{loading:SectionLoading});
import { wipePwaLocalData } from '@/lib/pwa';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ASSIGNMENT_LABEL, COD_STATUS_LABEL, PAYMENT_METHOD_LABEL, SHIPMENT_LABEL,
  TRANSITION_LABEL, allowedTransitions, apiErrorMessage, canCollect, canDeliver,
  collectionPayload, dateTime, overviewStats, transitionNeedsReason,
  validateCollection, validateDeliveryCode, validateReason, yer,
  type CodOutcome, type CodSummary, type DriverShipment, type NotificationItem,
  type ShipmentStatus, type User,
} from '@/lib/logic';

type Tab = 'overview' | 'shipments' | 'returns' | 'cash' | 'reports' | 'notifications' | 'security' | 'content' | 'onboarding' | 'availability';
const ReturnPickups=dynamic(()=>import('./return-pickups'),{loading:SectionLoading});
const DriverReports=dynamic(()=>import('./reports'),{loading:SectionLoading});
const DriverOnboarding=dynamic(()=>import('./onboarding'),{loading:SectionLoading});
const DriverAvailability=dynamic(()=>import('./availability'),{loading:SectionLoading});
import { ConsentPanel, ContentBanners, ContentFaqs, ContentFooterLinks } from './content';
const NotificationCenter=dynamic(()=>import('./notification-center'),{loading:SectionLoading});

interface ApiResult<T> { ok: boolean; status: number; body: T }
async function api<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await r.json().catch(() => ({}))) as T;
  return { ok: r.ok, status: r.status, body };
}
function must<T>(res: ApiResult<T>): T {
  if (!res.ok) throw new Error(apiErrorMessage(res.body));
  return res.body;
}
const newKey = () =>
  `driver-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export default function DriverApp() {
  const { t } = useLanguage(); // الدفعة 43: تنقل رئيسي وعناصر أساسية مترجمة
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  // الدفعة 42: اختصارات PWA تفتح القسم مباشرة عبر ?view=
  useEffect(() => { const viewParam42 = new URLSearchParams(window.location.search).get('view'); if (viewParam42 && ['overview','shipments','returns','cash','reports','notifications','security','content','onboarding','availability'].includes(viewParam42)) setTab(viewParam42 as Tab); }, []);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [shipments, setShipments] = useState<DriverShipment[]>([]);
  const [summary, setSummary] = useState<CodSummary | null>(null);
  const [unread, setUnread] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const showToast = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sh, cash, notif] = await Promise.all([
        api<{ data: DriverShipment[] }>('driver/shipments?pageSize=100'),
        api<{ data: CodSummary }>('driver/cod-summary'),
        api<{ data: { unreadCount: number } }>('notifications/unread-count'),
      ]);
      setShipments(must(sh).data);
      setSummary(must(cash).data);
      setUnread(must(notif).data.unreadCount);
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('driver.app.could-not-load'), true);
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    (async () => {
      const me = await api<{ data: User }>('auth/me');
      if (me.ok && me.body.data?.role === 'driver') {
        setUser(me.body.data);
        await loadAll();
      }
      setAuthChecked(true);
    })();
  }, [loadAll]);

  const selected = useMemo(
    () => shipments.find((s) => s.id === selectedId) ?? null,
    [shipments, selectedId],
  );
  const visible = useMemo(
    () => (statusFilter ? shipments.filter((s) => s.status === statusFilter) : shipments),
    [shipments, statusFilter],
  );
  const stats = overviewStats(shipments, summary);

  async function act(fn: () => Promise<void>, okMsg: string) {
    setBusy(true);
    try {
      await fn();
      showToast(okMsg);
      await loadAll();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('driver.app.operation-failed'), true);
      await loadAll();
    } finally {
      setBusy(false);
    }
  }
  const post = (path: string, body?: unknown) =>
    act(async () => {
      must(await api(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }));
    }, tt('driver.app.done-successfully'));

  if (!authChecked) return <main id="main" className="wrap"><div className="state">{tt('driver.app.checking-your-session')}</div></main>;
  if (!user) {
    return (
      <Login
        onDone={async (u) => { setUser(u); await loadAll(); }}
        showToast={showToast}
      />
    );
  }

  return (
    <>
      <header className="topbar">
        <div className="wrap">
          <div className="topbar-in">
            <div className="brand">
              <span className="brand-mark">{tt('driver.app.d')}</span>
              <span>{t('app.driver')}<small>{t('common.driverTagline')}</small></span>
            </div>
            <div className="top-actions">
              <span className="pill">{user.nameAr ?? t('common.driverFallback')}{user.isDemo ? ` (${t('common.demo')})` : ''}</span>
              <button className="pill" onClick={() => void loadAll()}>{t('common.refresh')}</button>
              <button
                className="pill"
                onClick={() => void act(async () => {
                  await api('auth/logout', { method: 'POST' });
                  await wipePwaLocalData();
                  setUser(null); setShipments([]); setSummary(null); setUnread(0);
                }, tt('driver.app.you-are-signed-out-and-the-session'))}
              >{t('common.logoutShort')}</button>
            </div>
          </div>
          <nav className="nav" aria-label={t('nav.driver.label')}>
            {(['overview', 'shipments', 'returns', 'cash', 'reports', 'availability', 'onboarding', 'notifications', 'content', 'security'] as Tab[]).map((key) => (
              <button key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>
                {t(`nav.driver.${key}`)}
                {key === 'notifications' && unread > 0 ? <span className="badge">{unread}</span> : null}
                {key === 'shipments' && stats.pending > 0 ? <span className="badge">{stats.pending}</span> : null}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main id="main" className="wrap">
        {loading && shipments.length === 0 ? <div className="skeleton" style={{ marginTop: 22 }} /> : null}

        {tab === 'overview' && (
          <>
            <section className="hero">
              <h1>{tt('driver.app.delivery-tasks-assigned-to-you')}</h1>
              <p>{tt('driver.app.accept-the-task-to-see-the-contact')}</p>
            </section>
            <section className="stats">
              <div className="stat"><div className="num">{stats.pending}</div><div className="lbl">{tt('driver.app.tasks-awaiting-your-acceptance')}</div></div>
              <div className="stat"><div className="num">{stats.active}</div><div className="lbl">{tt('driver.app.active-tasks-you-accepted')}</div></div>
              <div className="stat"><div className="num">{stats.delivered}</div><div className="lbl">{tt('driver.app.delivered')}</div></div>
              <div className="stat"><div className="num">{yer(stats.cashInHandYer)}</div><div className="lbl">{tt('driver.app.cash-in-hand-awaiting-settlement-with-admin')}</div></div>
              <div className="stat"><div className="num">{yer(stats.outstandingYer)}</div><div className="lbl">{tt('driver.app.still-to-collect-from-customers')}</div></div>
            </section>
            <ShipmentList
              items={shipments.filter((s) => s.assignmentStatus === 'pending' || (s.assignmentStatus === 'accepted' && s.status !== 'delivered'))}
              empty={tt('driver.app.no-active-tasks-now-they-will-appear')}
              onOpen={(id) => { setSelectedId(id); setTab('shipments'); }}
            />
          </>
        )}

        {tab === 'shipments' && (
          <>
            <section className="filters">
              <label>{tt('driver.app.shipment-status')}<select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="">{tt('driver.app.all-statuses')}</option>
                  {(Object.keys(SHIPMENT_LABEL) as ShipmentStatus[]).map((s) => (
                    <option key={s} value={s}>{SHIPMENT_LABEL[s]}</option>
                  ))}
                </select>
              </label>
            </section>
            {selected ? (
              <ShipmentDetail
                s={selected} busy={busy}
                onBack={() => setSelectedId(null)}
                onPost={post}
                showToast={showToast}
                act={act}
              />
            ) : (
              <ShipmentList
                items={visible}
                empty={tt('driver.app.no-shipments-assigned-to-you-with-this')}
                onOpen={setSelectedId}
              />
            )}
          </>
        )}

        {tab === 'returns' && <ReturnPickups showToast={showToast} />}
        {tab === 'reports' && <DriverReports showToast={showToast} />}
        {tab === 'onboarding' && <DriverOnboarding role="driver" say={showToast} />}
        {tab === 'availability' && <DriverAvailability showToast={showToast} />}
        {tab === 'security' && (
          <AccountSecurity showToast={showToast} onSignedOut={() => {
            void api('auth/logout', { method: 'POST' }).catch(() => undefined);
            void wipePwaLocalData();
            setUser(null); setShipments([]); setSummary(null); setUnread(0);
          }} />
        )}

        {tab === 'cash' && summary && (
          <>
            <section className="hero">
              <h1>{tt('driver.app.my-cash-and-settlement')}</h1>
              <p>{dataText(summary.noteAr, summary.noteEn)}</p>
            </section>
            <section className="stats">
              <div className="stat"><div className="num">{yer(summary.totals.codDueYer)}</div><div className="lbl">{tt('driver.app.total-due-to-collect')}</div></div>
              <div className="stat"><div className="num">{yer(summary.totals.codCollectedYer)}</div><div className="lbl">{tt('driver.app.collected-from-customers')}</div></div>
              <div className="stat"><div className="num">{yer(summary.totals.codOutstandingYer)}</div><div className="lbl">{tt('driver.app.outstanding-with-customers')}</div></div>
              <div className="stat"><div className="num">{yer(summary.totals.codSettledYer)}</div><div className="lbl">{tt('driver.app.settled-with-admin')}</div></div>
              <div className="stat"><div className="num">{yer(summary.totals.codUnsettledYer)}</div><div className="lbl">{tt('driver.app.in-your-hand-now-awaiting-handover')}</div></div>
            </section>
            <section className="panel">
              <h2>{tt('driver.app.my-cash-shipments')}</h2>
              {summary.rows.length === 0 ? <p className="muted">{tt('driver.app.no-cash-shipments-yet')}</p> : summary.rows.map((r) => (
                <div className="line" key={r.shipmentId}>
                  <span>
                    <span className="order-num">{r.orderNumber}</span> — {SHIPMENT_LABEL[r.status]}
                    <br /><span className="muted">{COD_STATUS_LABEL[r.codSettlementStatus] ?? r.codSettlementStatus}
                    {r.codShortfallReason ? tt('driver.app.shortfall-reason', { v0: String(r.codShortfallReason) }) : ''}</span>
                  </span>
                  <span>{tt('driver.app.due')} {yer(r.codDueYer)} {tt('driver.app.collected')} {yer(r.codCollectedYer)} {tt('driver.app.settled')} {yer(r.codSettledYer)}
                    <br /><b>{tt('driver.app.in-hand')} {yer(r.codUnsettledYer)}</b>{tt('driver.app.outstanding-with-customer')} {yer(r.codOutstandingYer)}
                  </span>
                </div>
              ))}
              <p className="muted">{tt('driver.app.settlement-is-an-admin-only-action-when')}</p>
            </section>
          </>
        )}

        {tab === 'content' && (
          <section style={{ marginTop: 22 }}>
            <ContentBanners placement="driver_home" audience="driver" />
            <ContentFaqs audience="driver" />
            <div style={{ marginTop: 22 }}>
              <ConsentPanel source="driver" showToast={showToast} />
            </div>
          </section>
        )}

        {tab === 'notifications' && (
          <div style={{ marginTop: 22 }}>
            <NotificationCenter
              onUnreadChange={setUnread}
              onNavigate={(link) => {
                if (link.startsWith('/shipments') || link.startsWith('/orders')) setTab('shipments');
                else if (link.startsWith('/account/security')) setTab('security');
                else if (link.startsWith('/onboarding')) setTab('onboarding');
              }}
            />
          </div>
        )}
      </main>
      <footer className="footer">{tt('driver.app.yemen-market-driver-app-your-data-and')}<ContentFooterLinks audience="driver" /></footer>
      {toast && <div className={`toast${toast.err ? ' err' : ''}`} role="status">{toast.msg}</div>}
    </>
  );
}

function ShipmentList({ items, empty, onOpen }: {
  items: DriverShipment[]; empty: string; onOpen: (id: string) => void;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
  if (items.length === 0) return <div className="state"><div className="big">🛵</div>{empty}</div>;
  return (
    <section className="grid">
      {items.map((s) => (
        <article className="card" key={s.id}>
          <div className="spread">
            <span className="order-num">{s.orderNumber}</span>
            <span className="status status-order">{SHIPMENT_LABEL[s.status]}</span>
          </div>
          <span className="muted">{ASSIGNMENT_LABEL[s.assignmentStatus]} · {PAYMENT_METHOD_LABEL[s.paymentMethod]}</span>
          <span>{s.customerName} — <span dir="ltr">{s.customerPhone}</span></span>
          <span className="muted">{s.governorateCode} / {s.districtCode}{s.neighborhood ? ` / ${s.neighborhood}` : ''}</span>
          {s.isDemoProvider && <span className="demo">{tt('driver.app.demo-delivery-provider')}</span>}
          {s.paymentMethod === 'cod'
            ? <span className="price">{tt('driver.app.collect')} {yer(s.codOutstandingYer)} {tt('driver.app.outstanding-of')} {yer(s.codDueYer)}</span>
            : <span className="stock-ok">{tt('driver.app.no-cash-collection')}</span>}
          <span className="muted">{dateTime(s.createdAt)}</span>
          <div className="card-actions">
            <button className="btn btn-sm" onClick={() => onOpen(s.id)}>{tt('driver.app.open-task')}</button>
          </div>
        </article>
      ))}
    </section>
  );
}

function ShipmentDetail({ s, busy, onBack, onPost, showToast, act }: {
  s: DriverShipment; busy: boolean; onBack: () => void;
  onPost: (path: string, body?: unknown) => Promise<void>;
  showToast: (msg: string, err?: boolean) => void;
  act: (fn: () => Promise<void>, okMsg: string) => Promise<void>;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
  const [reason, setReason] = useState('');
  const [outcome, setOutcome] = useState<CodOutcome>('full');
  const [amount, setAmount] = useState('');
  const [collectReason, setCollectReason] = useState('');
  const [code, setCode] = useState('');
  const collectKey = useRef(newKey());
  const [issueCategory, setIssueCategory] = useState('customer_unreachable');
  const [issueNote, setIssueNote] = useState('');
  const issueKey = useRef(newKey());
  const [parcelCount, setParcelCount] = useState('1');
  const [contactOutcome, setContactOutcome] = useState('no_answer');
  const [etaMinutes, setEtaMinutes] = useState('15');
  const contactKey = useRef(newKey());

  return (
    <section className="panel">
      <div className="spread">
        <h2>{tt('driver.app.task')}<span className="order-num">{s.orderNumber}</span></h2>
        <button className="btn btn-ghost btn-sm" onClick={onBack}>{tt('driver.app.back-to-tasks')}</button>
      </div>
      <p>
        <span className="status status-order">{SHIPMENT_LABEL[s.status]}</span>{' '}
        <span className="muted">{ASSIGNMENT_LABEL[s.assignmentStatus]} · {PAYMENT_METHOD_LABEL[s.paymentMethod]}</span>
        {s.isDemoProvider && <> <span className="demo">{tt('driver.app.demo-delivery-provider')}</span></>}
      </p>
      {s.assignmentNote && <p className="muted">{tt('driver.app.assignment-note')} {s.assignmentNote}</p>}
      {s.rejectionReason && <p className="suspend-reason">{tt('driver.app.your-rejection-reason')} {s.rejectionReason}</p>}
      {s.failureReason && <p className="suspend-reason">{tt('driver.app.delivery-failure-reason')} {s.failureReason}</p>}

      {s.deliveryWindow && <p>{tt('driver.availability.window')}: <b>{s.deliveryWindow.date} · {dataText(s.deliveryWindow.labelAr, s.deliveryWindow.labelEn)}</b> — {tt('driver.availability.windowNote')}</p>}
      <h3>{tt('driver.app.customer-and-address')}</h3>
      {s.contactRevealed ? (
        <>
          <p>{s.customerName} — <a dir="ltr" href={`tel:${s.customerPhone}`}>{s.customerPhone}</a></p>
          <p>{s.addressSnapshot
            ? `${s.addressSnapshot.street}${s.addressSnapshot.landmark ? ` — ${s.addressSnapshot.landmark}` : ''}`
            : s.address}</p>
          {s.meetingPointNote && (
            <p><b>{tt('driver.meetingPoint.title')}:</b> {s.meetingPointNote}</p>
          )}
          {s.customerReadyAt && (
            <p><b>{tt('driver.customerReady.title')}</b></p>
          )}
          {s.waitRequestMinutes != null && (
            <p><b>{tt('driver.waitRequest.title')}:</b> {s.waitRequestMinutes} {tt('driver.waitRequest.minutes')}{s.waitRequestNote ? ` — ${s.waitRequestNote}` : ''}</p>
          )}
          {s.addressCorrectionUpdatedAt && (
            <p><b>{tt('driver.addressCorrection.title')}</b>{s.addressCorrectionLandmark ? ` — ${s.addressCorrectionLandmark}` : ''}</p>
          )}
          {(s.addressSnapshot?.notes || s.notes) && (
            <p className="muted">{tt('driver.app.notes')} {s.addressSnapshot?.notes ?? s.notes}</p>
          )}
        </>
      ) : (
        <p className="muted">
          {s.customerName} — <span dir="ltr">{s.customerPhone}</span> · {s.governorateCode} / {s.districtCode}
          {s.neighborhood ? ` / ${s.neighborhood}` : ''}
          <br />{tt('driver.app.contact-details-and-the-detailed-address-appear')}</p>
      )}

      {(s.handlingInstructions?.length ?? 0) > 0 && (
        <>
          <h3>{tt('driver.handling.title')}</h3>
          {(s.handlingInstructions ?? []).map((h) => (
            <p key={h.suborderNumber}><b>{h.suborderNumber}:</b>{' '}
              {h.codes.map((c) => tt(`driver.handling.${c}`)).join('، ')}
              {h.note ? ` — ${h.note}` : ''}</p>
          ))}
        </>
      )}
      {(s.preparationDelays?.length ?? 0) > 0 && (
        <>
          <h3>{tt('driver.prepDelay.title')}</h3>
          {(s.preparationDelays ?? []).map((d) => (
            <p key={d.suborderNumber}><b>{d.suborderNumber}:</b>{' '}
              {d.minutes} {tt('driver.prepDelay.minutes')}
              {' — '}{tt(`driver.prepDelay.${d.reasonCode}`)}</p>
          ))}
        </>
      )}
      {(s.parcelDimensions?.length ?? 0) > 0 && (
        <>
          <h3>{tt('driver.parcelDims.title')}</h3>
          {(s.parcelDimensions ?? []).map((d) => (
            <p key={d.suborderNumber}><b>{d.suborderNumber}:</b>{' '}
              {d.weightGrams} {tt('driver.parcelDims.grams')}
              {' · '}{d.lengthCm}×{d.widthCm}×{d.heightCm}{' '}
              {tt('driver.parcelDims.cm')}</p>
          ))}
        </>
      )}
      {(s.parcelSeals?.length ?? 0) > 0 && (
        <>
          <h3>{tt('driver.parcelSeal.title')}</h3>
          {(s.parcelSeals ?? []).map((d) => (
            <p key={d.suborderNumber}><b>{d.suborderNumber}:</b>{' '}
              {d.sealCode}</p>
          ))}
        </>
      )}
      {s.giftHidePrices && (
        <p><b>{tt('driver.gift.hidePrices')}</b></p>
      )}
      {s.contactChannelPreference && (
        <p><b>{tt('driver.contactChannel.title')}:</b>{' '}
          {tt(`driver.contactChannel.${s.contactChannelPreference}`)}</p>
      )}
      <h3>{tt('driver.app.order-contents')}</h3>
      {s.items.map((i, idx) => (
        <div className="line" key={`${i.productId}-${idx}`}>
          <span>{dataText(i.productNameAr, i.productNameEn) || i.productId}
            {dataText(i.variantNameAr, i.variantNameEn) ? ` — ${dataText(i.variantNameAr, i.variantNameEn)}` : ''}</span>
          <b>× {i.quantity}</b>
        </div>
      ))}

      <h3>{tt('driver.app.cash-on-delivery')}</h3>
      {s.paymentMethod === 'manual_transfer' ? (
        <p className="stock-ok">{tt('driver.app.this-order-is-paid-by-approved-manual')}</p>
      ) : (
        <p>{tt('driver.app.due-2')} {yer(s.codDueYer)} {tt('driver.app.collected-2')} {yer(s.codCollectedYer)} {tt('driver.app.outstanding-with-customer')} {yer(s.codOutstandingYer)}
          <br />{tt('driver.app.settled-with-admin-2')} {yer(s.codSettledYer)} · <b>{tt('driver.app.in-hand')} {yer(s.codUnsettledYer)}</b>
          {s.codTenderedYer != null && (<>
            <br /><b>{tt('driver.codChange.title')}:</b>{' '}
            {tt('driver.codChange.tendered')} {yer(s.codTenderedYer)}
            {' · '}{tt('driver.codChange.change')}{' '}
            {yer(s.codChangeYer ?? 0)}
          </>)}
          <br /><span className="muted">{COD_STATUS_LABEL[s.codSettlementStatus] ?? s.codSettlementStatus}
          {s.codShortfallReason ? tt('driver.app.documented-shortfall-reason', { v0: String(s.codShortfallReason) }) : ''}</span>
        </p>
      )}

      {s.assignmentStatus === 'pending' && (
        <>
          <h3>{tt('driver.app.accept-or-reject-the-task')}</h3>
          <div className="row">
            <button className="btn" disabled={busy}
              onClick={() => void onPost(`driver/shipments/${s.id}/accept`)}>{tt('driver.app.accept-task')}</button>
          </div>
          <label className="field">{tt('driver.app.rejection-reason-required')}<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
              placeholder={tt('driver.app.example-area-is-outside-my-range-today')} />
          </label>
          <button className="btn btn-danger" disabled={busy}
            onClick={() => {
              const err = validateReason(reason);
              if (err) { showToast(err, true); return; }
              void onPost(`driver/shipments/${s.id}/reject`, { reason: reason.trim() });
            }}>{tt('driver.app.reject-task-with-reason')}</button>
        </>
      )}

      {s.assignmentStatus === 'accepted' && s.status === 'assigned' && (
        s.parcelReceived
          ? <p><b>{tt('driver.parcelReceipt.done')}</b>
              {s.parcelReceivedCount != null
                ? ` · ${tt('driver.parcelReceipt.count')} ${s.parcelReceivedCount}/${s.parcelExpectedCount ?? ''}`
                : ''}
              {s.parcelMismatch
                ? ` · ${tt('driver.parcelReceipt.mismatch')}` : ''}</p>
          : <>
              <h3>{tt('driver.parcelReceipt.title')}</h3>
              <p className="muted">{tt('driver.parcelReceipt.help')}</p>
              <label className="field">{tt('driver.parcelReceipt.count')}
                <input inputMode="numeric" value={parcelCount}
                  onChange={(e) => setParcelCount(
                    e.target.value.replace(/[^\d]/g, ''))} />
              </label>
              <button className="btn" disabled={busy}
                onClick={() => void onPost(
                  `driver/shipments/${s.id}/parcel-receipt`,
                  { parcelCount: Number(parcelCount) },
                )}>{tt('driver.parcelReceipt.submit')}</button>
            </>
      )}

      {s.assignmentStatus === 'accepted'
        && ['assigned', 'picked_up', 'on_the_way', 'arrived', 'delivery_failed'].includes(s.status) && (
        <>
          <h3>{tt('driver.issue.title')}</h3>
          <p className="muted">{tt('driver.issue.help')}</p>
          <div className="form-grid">
            <label className="field">{tt('driver.issue.category')}
              <select value={issueCategory}
                onChange={(e) => setIssueCategory(e.target.value)}>
                {['customer_unreachable', 'address_unclear',
                  'vehicle_issue', 'road_blocked',
                  'package_damaged', 'other'].map((c) => (
                  <option key={c} value={c}>
                    {tt(`driver.issue.${c}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">{tt('driver.issue.note')}
            <textarea value={issueNote} rows={2} maxLength={500}
              onChange={(e) => setIssueNote(e.target.value)} />
          </label>
          <button className="btn" disabled={busy}
            onClick={() => {
              const note = issueNote.trim();
              if (note.length > 500 || /[<>]/.test(note)
                || /(?:https?:\/\/|www\.)/i.test(note)
                || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(note)) {
                showToast(tt('driver.issue.invalid'), true);
                return;
              }
              void act(async () => {
                must(await api(`driver/shipments/${s.id}/issue-report`, {
                  method: 'POST',
                  body: JSON.stringify({
                    category: issueCategory,
                    ...(note ? { note } : {}),
                    idempotencyKey: issueKey.current,
                  }),
                }));
                issueKey.current = newKey();
                setIssueNote('');
              }, tt('driver.issue.done'));
            }}>{tt('driver.issue.submit')}</button>
        </>
      )}

      {s.assignmentStatus === 'accepted'
        && ['on_the_way', 'arrived'].includes(s.status) && (
        <>
          <h3>{tt('driver.contactAttempt.title')}</h3>
          <p className="muted">{tt('driver.contactAttempt.help')}</p>
          <p>{tt('driver.contactAttempt.count')}: {s.contactAttemptCount ?? 0}
            {s.lastContactOutcome
              ? ` · ${tt('driver.contactAttempt.last')}: ${tt(`driver.contactAttempt.${s.lastContactOutcome}`)}`
              : ''}</p>
          <div className="form-grid">
            <label className="field">{tt('driver.contactAttempt.outcome')}
              <select value={contactOutcome}
                onChange={(e) => setContactOutcome(e.target.value)}>
                {['no_answer', 'busy', 'unreachable',
                  'answered_coming', 'answered_delayed'].map((c) => (
                  <option key={c} value={c}>
                    {tt(`driver.contactAttempt.${c}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button className="btn" disabled={busy}
            onClick={() => void act(async () => {
              must(await api(`driver/shipments/${s.id}/contact-attempt`, {
                method: 'POST',
                body: JSON.stringify({
                  outcome: contactOutcome,
                  idempotencyKey: contactKey.current,
                }),
              }));
              contactKey.current = newKey();
            }, tt('driver.contactAttempt.done'))}>
            {tt('driver.contactAttempt.submit')}</button>
        </>
      )}


      {s.assignmentStatus === 'accepted' && s.status === 'on_the_way' && (
        <>
          <h3>{tt('driver.arrivalEta.title')}</h3>
          <p className="muted">{tt('driver.arrivalEta.help')}</p>
          {s.arrivalEtaMinutes != null && (
            <p>{tt('driver.arrivalEta.current')}: {s.arrivalEtaMinutes}</p>
          )}
          <div className="form-grid">
            <label className="field">{tt('driver.arrivalEta.minutes')}
              <select value={etaMinutes}
                onChange={(e) => setEtaMinutes(e.target.value)}>
                {[5, 10, 15, 30, 45, 60].map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </label>
          </div>
          <button className="btn" disabled={busy}
            onClick={() => void onPost(
              `driver/shipments/${s.id}/arrival-eta`,
              { minutes: Number(etaMinutes) },
            )}>{tt('driver.arrivalEta.submit')}</button>
        </>
      )}

      {allowedTransitions(s).length > 0 && (
        <>
          <h3>{tt('driver.app.update-delivery-status')}</h3>
          <label className="field">{tt('driver.app.reason-required-for-delivery-failure-or-return')}<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
              placeholder={tt('driver.app.example-customer-does-not-answer-calls')} />
          </label>
          <div className="row">
            {allowedTransitions(s).map((next) => (
              <button key={next} className="btn" disabled={busy}
                onClick={() => {
                  if (transitionNeedsReason(next)) {
                    const err = validateReason(reason);
                    if (err) { showToast(err, true); return; }
                  }
                  void onPost(`driver/shipments/${s.id}/transition`,
                    { status: next, ...(reason.trim() ? { reason: reason.trim() } : {}) });
                }}>
                {TRANSITION_LABEL[next] ?? SHIPMENT_LABEL[next]}
              </button>
            ))}
          </div>
        </>
      )}

      {canCollect(s) && (
        <>
          <h3>{tt('driver.app.record-cash-collection')}</h3>
          <div className="form-grid">
            <label className="field">{tt('driver.app.collection-outcome')}<select value={outcome} onChange={(e) => setOutcome(e.target.value as CodOutcome)}>
                <option value="full">{tt('driver.app.full')} {yer(s.codOutstandingYer)}</option>
                <option value="partial">{tt('driver.app.partial-with-documented-reason')}</option>
                <option value="refused">{tt('driver.app.customer-refused-payment')}</option>
              </select>
            </label>
            {outcome === 'partial' && (
              <label className="field">{tt('driver.app.collected-amount-yer')}<input inputMode="numeric" value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} />
              </label>
            )}
          </div>
          {outcome !== 'full' && (
            <label className="field">{tt('driver.app.shortfall-refusal-reason-required-and-documented')}<textarea value={collectReason} onChange={(e) => setCollectReason(e.target.value)} rows={2}
                placeholder={tt('driver.app.example-customer-paid-partly-and-promised-the')} />
            </label>
          )}
          <button className="btn btn-gold" disabled={busy}
            onClick={() => {
              const input = {
                outcome,
                amountYer: outcome === 'refused' ? '0' : amount,
                reason: collectReason,
              };
              const err = validateCollection(s, input);
              if (err) { showToast(err, true); return; }
              void act(async () => {
                must(await api(`driver/shipments/${s.id}/cod-collection`, {
                  method: 'POST',
                  body: JSON.stringify(collectionPayload(s, input, collectKey.current)),
                }));
                collectKey.current = newKey();
              }, tt('driver.app.collection-recorded'));
            }}>{tt('driver.app.record-collection')}</button>
        </>
      )}

      {canDeliver(s) && (
        <>
          <h3>{tt('driver.app.delivery-proof-with-the-customer-code')}</h3>
          <p className="muted">{tt('driver.app.ask-the-customer-for-the-delivery-code')} {s.deliveryCodeAttempts} {tt('driver.app.of')} {s.deliveryCodeMaxAttempts} {tt('driver.app.then-it-locks')} {s.codOutstandingYer > 0 && !s.codShortfallReason
              ? tt('driver.app.delivery-will-not-complete-before-collecting-the')
              : ''}
          </p>
          <label className="field">{tt('driver.app.delivery-code-6-digits')}<input inputMode="numeric" dir="ltr" maxLength={6} value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, ''))} />
          </label>
          <button className="btn" disabled={busy}
            onClick={() => {
              const err = validateDeliveryCode(code);
              if (err) { showToast(err, true); return; }
              void onPost(`driver/shipments/${s.id}/deliver`, { otp: code.trim() });
            }}>{tt('driver.app.confirm-delivery-with-code')}</button>
        </>
      )}
    </section>
  );
}

function Login({ onDone, showToast }: {
  onDone: (u: User) => Promise<void>;
  showToast: (msg: string, err?: boolean) => void;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 49)
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [busy, setBusy] = useState(false);
  const [reactivate, setReactivate] = useState(false);

  async function request() {
    setBusy(true);
    try {
      const res = must(await api<{ data: { devOtp?: string; isDemo?: boolean } }>(
        'auth/otp/request', { method: 'POST', body: JSON.stringify({ phone: phone.trim() }) },
      ));
      setDevOtp(res.data.devOtp ?? null);
      setStep('code');
      showToast(tt('driver.app.verification-code-requested'));
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('driver.app.code-request-failed'), true);
    } finally { setBusy(false); }
  }
  async function verify() {
    setBusy(true);
    try {
      const res = must(await api<{ data: { user: User } }>(
        'auth/otp/verify',
        { method: 'POST', body: JSON.stringify({ phone: phone.trim(), code: code.trim(), reactivate }) },
      ));
      await onDone(res.data.user);
      showToast(tt('driver.app.welcome-to-the-driver-app'));
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('driver.app.sign-in-failed'), true);
    } finally { setBusy(false); }
  }

  return (
    <main id="main" className="wrap">
      <section className="hero" style={{ marginTop: 34 }}>
        <h1>{tt('driver.app.driver-app-yemen-market')}</h1>
        <p>{tt('driver.app.your-assigned-tasks-delivery-statuses-cash-on')}</p>
      </section>
      <section className="panel login">
        <h2>{tt('driver.app.driver-sign-in')}</h2>
        <div className="alert-box">
          <h2>{tt('driver.app.demo-verification-code')}</h2>{tt('driver.app.no-real-sms-sending-yet-in-development')}</div>
        <label className="field">{tt('driver.app.your-yemeni-phone-number')}<input dir="ltr" inputMode="tel" value={phone} placeholder="77xxxxxxx"
            onChange={(e) => setPhone(e.target.value)} />
        </label>
        {step === 'phone' ? (
          <button className="btn" disabled={busy || phone.trim().length < 9} onClick={() => void request()}>{tt('driver.app.request-verification-code')}</button>
        ) : (
          <>
            {devOtp && (
              <div className="otp-box">
                <div>{tt('driver.app.demo-code-development-only-no-real-sms')}</div>
                <div className="otp-code">{devOtp}</div>
              </div>
            )}
            <label className="field">{tt('driver.app.verification-code')}<input dir="ltr" inputMode="numeric" value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, ''))} />
            </label>
            <label className="row">
              <input type="checkbox" checked={reactivate}
                onChange={(e) => setReactivate(e.target.checked)} />
              <span>{tt('driver.app.my-account-is-deactivated-or-pending-deletion')}</span>
            </label>
            <div className="row">
              <button className="btn" disabled={busy || code.length < 4} onClick={() => void verify()}>{tt('driver.app.sign-in')}</button>
              <button className="btn btn-ghost" disabled={busy} onClick={() => void request()}>{tt('driver.app.request-a-new-code')}</button>
            </div>
          </>
        )}
      </section>
    </main>
  );
}
