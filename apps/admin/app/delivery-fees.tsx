'use client';
import { useLanguage } from './language-client';
import { localizedLabels, tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage, dateTime, yer } from '@/lib/logic';

/**
 * الدفعة 15 للإدارة: جدول رسوم توصيل في PostgreSQL — مناطق/نطاقات
 * مسافة تضبطها الإدارة وتربطها بمديريات، قواعد بمحافظة/مديرية/
 * منطقة/بائع/فئة بأولوية حتمية وحد مجاني ومدة سريان وحالة،
 * وسياسة من يتحمل الرسم عند الإرجاع، وتدقيق كامل. التجريبي
 * موسوم ولا يُحتسب دليل إطلاق؛ لا رسوم حقيقية إلا بقرار شهاب.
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

interface Zone {
  id: string; code: string; nameAr: string; nameEn: string;
  governorateCode: string; minDistanceKm: number | null;
  maxDistanceKm: number | null; isActive: boolean; isDemo: boolean;
  districts: { governorateCode: string; districtCode: string }[];
}
interface Rule {
  id: string; governorateCode: string | null; districtCode: string | null;
  neighborhoodId: string | null;
  zoneId: string | null; sellerId: string | null; categoryId: string | null;
  scope: string; priorityTier: number; feeYer: number;
  freeThresholdYer: number | null; isActive: boolean; isDemo: boolean;
  effectiveFrom: string; effectiveUntil: string | null; note: string | null;
}
interface Policy {
  customerFaultBearer: string; sellerFaultBearer: string;
  platformFaultBearer: string; defaultBearer: string;
  ownerApproved: boolean; noteAr: string; noteEn?: string | null; version: number;
}
interface AuditRow {
  id: string; entityType: string; entityId: string; action: string;
  actorRole: string; reason: string | null; at: string;
}
interface Named { id: string; nameAr: string; nameEn?: string | null }
interface District { code: string; nameAr: string; nameEn?: string | null; governorateCode: string }
interface Neighborhood { id: string; code: string; nameAr: string; nameEn?: string | null; governorateCode: string; districtCode: string; isSample: boolean }

const SCOPE_AR: Record<string, string> = localizedLabels({seller:'admin.delivery-fees.seller',category:'admin.delivery-fees.category',district:'admin.delivery-fees.district',neighborhood:'admin.delivery-fees.neighborhood',zone:'admin.delivery-fees.zone',governorate:'admin.delivery-fees.governorate',global:'admin.delivery-fees.general'});
const BEARER_AR: Record<string, string> = localizedLabels({customer:'admin.delivery-fees.customer',seller:'admin.delivery-fees.seller-2',platform:'admin.delivery-fees.the-platform'});

export default function AdminDeliveryFees(
  { govs, say, canWrite = true }: { govs: { code: string; nameAr: string; nameEn?: string | null }[]; say: (t: string, e?: boolean) => void; canWrite?: boolean },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [zones, setZones] = useState<Zone[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [sellers, setSellers] = useState<Named[]>([]);
  const [categories, setCategories] = useState<Named[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);
  const [neighborhoods, setNeighborhoods] = useState<Neighborhood[]>([]);
  const [busy, setBusy] = useState('');
  const [reason, setReason] = useState('');
  const [zoneForm, setZoneForm] = useState({
    code: '', nameAr: '', nameEn: '', governorateCode: 'sanaa-city',
    minDistanceKm: '', maxDistanceKm: '', districtCodes: '', isDemo: false,
  });
  const [dupZoneCode, setDupZoneCode] = useState<Record<string, string>>({});
  const [dupZoneNameAr, setDupZoneNameAr] = useState<Record<string, string>>({});
  const [dupZoneNameEn, setDupZoneNameEn] = useState<Record<string, string>>({});
  const [ruleForm, setRuleForm] = useState({
    governorateCode: 'sanaa-city', districtCode: '', neighborhoodId: '', zoneId: '',
    sellerId: '', categoryId: '', feeYer: '', freeThresholdYer: '',
    effectiveFrom: '', effectiveUntil: '', isDemo: false, note: '',
  });
  const [edit, setEdit] = useState<Record<string, { feeYer: string; freeThresholdYer: string }>>({});

  const load = useCallback(async () => {
    try {
      const [z, r, p, a, s, c, d, n] = await Promise.all([
        api<{ data: Zone[] }>('admin/delivery-zones'),
        api<{ data: Rule[] }>('admin/delivery-fee-rules'),
        api<{ data: Policy }>('admin/delivery-fee-return-policy'),
        api<{ data: AuditRow[] }>('admin/delivery-fee-rules/audit'),
        api<{ data: Named[] }>('catalog/sellers'),
        api<{ data: Named[] }>('catalog/categories'),
        api<{ data: District[] }>('regions/districts'),
        api<{ data: Neighborhood[] }>('regions/neighborhoods'),
      ]);
      setZones(z.data); setRules(r.data); setPolicy(p.data);
      setAudit(a.data); setSellers(s.data); setCategories(c.data);
      setDistricts(d.data); setNeighborhoods(n.data);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.delivery-fees.could-not-load-the-delivery-fee-table'), true);
    }
  }, [say]);

  useEffect(() => { void load(); }, [load]);

  function needReason(): boolean {
    if (reason.trim().length < 3) {
      say(tt('admin.delivery-fees.write-the-change-reason-note-first-saved-in'), true);
      return false;
    }
    return true;
  }

  async function act(label: string, fn: () => Promise<unknown>) {
    if (!needReason()) return;
    setBusy(label);
    try {
      await fn();
      say(label);
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.delivery-fees.the-action-failed'), true);
    } finally { setBusy(''); }
  }

  const govName = (code: string | null) =>
    code ? (dataText(govs.find((g) => g.code === code)?.nameAr, govs.find((g) => g.code === code)?.nameEn) || code) : tt('admin.delivery-fees.all-governorates');
  const districtName = (gov: string | null, code: string | null) =>
    code ? (dataText(districts.find((d) => d.governorateCode === gov && d.code === code)?.nameAr, districts.find((d) => d.governorateCode === gov && d.code === code)?.nameEn) || code) : '—';
  const neighborhoodName = (id: string | null) =>
    id ? (dataText(neighborhoods.find((n) => n.id === id)?.nameAr, neighborhoods.find((n) => n.id === id)?.nameEn) || id) : '—';
  const zoneName = (id: string | null) =>
    id ? (dataText(zones.find((z) => z.id === id)?.nameAr, zones.find((z) => z.id === id)?.nameEn) || id) : '—';
  const sellerName = (id: string | null) =>
    id ? (dataText(sellers.find((s) => s.id === id)?.nameAr, sellers.find((s) => s.id === id)?.nameEn) || id) : '—';
  const categoryName = (id: string | null) =>
    id ? (dataText(categories.find((c) => c.id === id)?.nameAr, categories.find((c) => c.id === id)?.nameEn) || id) : '—';

  return (
    <section>
      {!canWrite && <div className="panel"><p className="muted">{tt('admin.delivery-fees.view-only-editing-delivery-fees-is-owner-only')}</p></div>}
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.delivery-fees.delivery-fee-table-admin')}</h3>
          <span className="tag warn">{tt('admin.delivery-fees.demo-is-labelled-and-does-not-count-as')}</span>
        </div>
        <p className="muted small">
          {tt('admin.delivery-fees.priority-on-conflict-seller-category-district-seller-category')}</p>
        <label className="field">{tt('admin.delivery-fees.reason-note-for-any-change-required-for-audit')}<input value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder={tt('admin.delivery-fees.example-shahab-s-decision-for-capital-secretariat-fees')} />
        </label>
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.delivery-fees.delivery-zones-distance-ranges')}</h3></div>
        <p className="muted small">
          {tt('admin.delivery-fees.km-bounds-set-by-admin-linking-the-zone')}</p>
        {zones.length === 0
          ? <p className="muted">{tt('admin.delivery-fees.no-zones-yet-create-the-first-zone-for')}</p>
          : <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.delivery-fees.keyboard-horizontally-scrollable-table')}><table>
              <thead><tr><th scope="col">{tt('admin.delivery-fees.area')}</th><th scope="col">{tt('admin.delivery-fees.governorate-2')}</th><th scope="col">{tt('admin.delivery-fees.km-range')}</th><th scope="col">{tt('admin.delivery-fees.districts')}</th><th scope="col">{tt('admin.delivery-fees.status')}</th><th scope="col">{tt('admin.delivery-fees.action')}</th></tr></thead>
              <tbody>{zones.map((z) => (
                <tr key={z.id}>
                  <td><b>{dataText(z.nameAr, z.nameEn)}</b><br /><span className="muted small" dir="ltr">{z.code}</span>
                    {z.isDemo && <><br /><span className="tag warn">{tt('admin.delivery-fees.demo')}</span></>}</td>
                  <td>{govName(z.governorateCode)}</td>
                  <td>{z.minDistanceKm ?? '—'} – {z.maxDistanceKm ?? '∞'}</td>
                  <td className="small">{z.districts.map((d) => districtName(d.governorateCode, d.districtCode)).join(tt('admin.delivery-fees.text')) || tt('admin.delivery-fees.explicit-selection-only')}</td>
                  <td><span className={`tag ${z.isActive ? '' : 'warn'}`}>{z.isActive ? tt('admin.delivery-fees.active') : tt('admin.delivery-fees.disabled')}</span></td>
                  <td><button hidden={!canWrite} className="btn ghost small" disabled={busy !== ''}
                    onClick={() => void act(z.isActive ? tt('admin.delivery-fees.zone-disabled-with-audit') : tt('admin.delivery-fees.zone-enabled-with-audit'),
                      () => api(`admin/delivery-zones/${z.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ isActive: !z.isActive, reason: reason.trim() }),
                      }))}>{z.isActive ? tt('admin.delivery-fees.disable') : tt('admin.delivery-fees.enable')}</button>{' '}
                    {canWrite && <>
                      <input dir="ltr" aria-label={tt('admin.delivery-fees.duplicateZoneCode')}
                        placeholder={tt('admin.delivery-fees.duplicateZoneCode')}
                        value={dupZoneCode[z.id] ?? ''}
                        onChange={(e) => setDupZoneCode({ ...dupZoneCode, [z.id]: e.target.value })} />{' '}
                      <input aria-label={tt('admin.delivery-fees.duplicateZoneNameAr')}
                        placeholder={tt('admin.delivery-fees.duplicateZoneNameAr')}
                        value={dupZoneNameAr[z.id] ?? ''}
                        onChange={(e) => setDupZoneNameAr({ ...dupZoneNameAr, [z.id]: e.target.value })} />{' '}
                      <input dir="ltr" aria-label={tt('admin.delivery-fees.duplicateZoneNameEn')}
                        placeholder={tt('admin.delivery-fees.duplicateZoneNameEn')}
                        value={dupZoneNameEn[z.id] ?? ''}
                        onChange={(e) => setDupZoneNameEn({ ...dupZoneNameEn, [z.id]: e.target.value })} />{' '}
                      <button className="btn ghost small" disabled={busy !== ''}
                        title={tt('admin.delivery-fees.duplicateZoneNote')}
                        onClick={() => {
                          if (!window.confirm(tt('admin.delivery-fees.duplicateZoneConfirm'))) return;
                          void act(tt('admin.delivery-fees.duplicatedZoneDone'), () => api(
                            `admin/delivery-zones/${z.id}/duplicate`, {
                              method: 'POST',
                              body: JSON.stringify({
                                code: (dupZoneCode[z.id] ?? '').trim(),
                                nameAr: (dupZoneNameAr[z.id] ?? '').trim(),
                                nameEn: (dupZoneNameEn[z.id] ?? '').trim(),
                                reason: reason.trim(),
                              }),
                            }));
                        }}>{tt('admin.delivery-fees.duplicateZone')}</button>
                      <span className="muted small">{tt('admin.delivery-fees.duplicateZoneNote')}</span>
                    </>}</td>
                </tr>))}</tbody></table></div>}
        <form className="filters" style={{ marginTop: 14 }}
          onSubmit={(e) => {
            e.preventDefault();
            void act(tt('admin.delivery-fees.delivery-zone-created-with-audit'), () => api('admin/delivery-zones', {
              method: 'POST',
              body: JSON.stringify({
                code: zoneForm.code.trim(), nameAr: zoneForm.nameAr.trim(),
                nameEn: zoneForm.nameEn.trim(),
                governorateCode: zoneForm.governorateCode,
                minDistanceKm: zoneForm.minDistanceKm === '' ? null : Number(zoneForm.minDistanceKm),
                maxDistanceKm: zoneForm.maxDistanceKm === '' ? null : Number(zoneForm.maxDistanceKm),
                districtCodes: zoneForm.districtCodes.split(',').map((x) => x.trim()).filter(Boolean),
                isDemo: zoneForm.isDemo, reason: reason.trim(),
              }),
            }));
          }}>
          <input placeholder={tt('admin.delivery-fees.zone-code-english')} dir="ltr" value={zoneForm.code}
            onChange={(e) => setZoneForm({ ...zoneForm, code: e.target.value })} required />
          <input placeholder={tt('admin.delivery-fees.zone-name-in-arabic')} value={zoneForm.nameAr}
            onChange={(e) => setZoneForm({ ...zoneForm, nameAr: e.target.value })} required />
          <input placeholder="Zone name (English)" dir="ltr" value={zoneForm.nameEn}
            onChange={(e) => setZoneForm({ ...zoneForm, nameEn: e.target.value })} required />
          <select aria-label={tt('admin.delivery-fees.zone-governorate')} value={zoneForm.governorateCode}
            onChange={(e) => setZoneForm({ ...zoneForm, governorateCode: e.target.value })}>
            {govs.map((g) => <option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}
          </select>
          <input type="number" min={0} placeholder={tt('admin.delivery-fees.from-km')} value={zoneForm.minDistanceKm}
            onChange={(e) => setZoneForm({ ...zoneForm, minDistanceKm: e.target.value })} />
          <input type="number" min={1} placeholder={tt('admin.delivery-fees.to-km')} value={zoneForm.maxDistanceKm}
            onChange={(e) => setZoneForm({ ...zoneForm, maxDistanceKm: e.target.value })} />
          <input placeholder={tt('admin.delivery-fees.district-codes-separated-by-commas')} dir="ltr" value={zoneForm.districtCodes}
            onChange={(e) => setZoneForm({ ...zoneForm, districtCodes: e.target.value })} />
          <label className="small"><input type="checkbox" checked={zoneForm.isDemo}
            onChange={(e) => setZoneForm({ ...zoneForm, isDemo: e.target.checked })} /> {tt('admin.delivery-fees.demo-2')}</label>
          <button hidden={!canWrite} className="btn" disabled={busy !== ''}>{tt('admin.delivery-fees.create-zone')}</button>
        </form>
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.delivery-fees.delivery-fee-rules')}</h3>
          <span className="muted small">{rules.filter((r) => r.isActive && !r.isDemo).length} {tt('admin.delivery-fees.real-active')}{rules.filter((r) => r.isActive && r.isDemo).length} {tt('admin.delivery-fees.demo-active')}</span>
        </div>
        <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.delivery-fees.keyboard-horizontally-scrollable-table')}><table>
          <thead><tr><th scope="col">{tt('admin.delivery-fees.scope-priority')}</th><th scope="col">{tt('admin.delivery-fees.fee')}</th><th scope="col">{tt('admin.delivery-fees.free-threshold')}</th><th scope="col">{tt('admin.delivery-fees.validity')}</th><th scope="col">{tt('admin.delivery-fees.status')}</th><th scope="col">{tt('admin.delivery-fees.quick-edit')}</th></tr></thead>
          <tbody>{rules.map((r) => (
            <tr key={r.id}>
              <td>
                <b>{r.scope.split('+').map((p) => SCOPE_AR[p] ?? p).join(' + ')}</b>
                <span className="muted small"> {tt('admin.delivery-fees.grade')}{r.priorityTier})</span><br />
                <span className="small">
                  {govName(r.governorateCode)}
                  {r.districtCode && ` · ${districtName(r.governorateCode, r.districtCode)}`}
                  {r.neighborhoodId && tt('admin.delivery-fees.neighborhood-2', { v0: String(neighborhoodName(r.neighborhoodId)) })}
                  {r.zoneId && tt('admin.delivery-fees.zone-2', { v0: String(zoneName(r.zoneId)) })}
                  {r.sellerId && tt('admin.delivery-fees.seller-3', { v0: String(sellerName(r.sellerId)) })}
                  {r.categoryId && tt('admin.delivery-fees.category-2', { v0: String(categoryName(r.categoryId)) })}
                </span>
                {r.note && <><br /><span className="muted small">{r.note}</span></>}
              </td>
              <td>{yer(r.feeYer)}</td>
              <td>{r.freeThresholdYer === null ? tt('admin.delivery-fees.disabled-2') : yer(r.freeThresholdYer)}</td>
              <td className="small">{dateTime(r.effectiveFrom)}
                {r.effectiveUntil ? ` ← ${dateTime(r.effectiveUntil)}` : tt('admin.delivery-fees.open-ended')}</td>
              <td>
                <span className={`tag ${r.isActive ? '' : 'warn'}`}>{r.isActive ? tt('admin.delivery-fees.active') : tt('admin.delivery-fees.disabled')}</span>
                {r.isDemo && <><br /><span className="tag warn">{tt('admin.delivery-fees.demo-does-not-count-as-launch')}</span></>}
              </td>
              <td>
                <div className="actions">
                  <input type="number" min={0} placeholder={tt('admin.delivery-fees.new-fee')} style={{ width: 110 }}
                    value={edit[r.id]?.feeYer ?? ''}
                    onChange={(e) => setEdit({ ...edit, [r.id]: { feeYer: e.target.value, freeThresholdYer: edit[r.id]?.freeThresholdYer ?? '' } })} />
                  <input type="number" min={0} placeholder={tt('admin.delivery-fees.free-threshold-0-disable')} style={{ width: 140 }}
                    value={edit[r.id]?.freeThresholdYer ?? ''}
                    onChange={(e) => setEdit({ ...edit, [r.id]: { feeYer: edit[r.id]?.feeYer ?? '', freeThresholdYer: e.target.value } })} />
                  <button hidden={!canWrite} className="btn small" disabled={busy !== ''}
                    onClick={() => void act(tt('admin.delivery-fees.fee-rule-edited-with-audit'), () => api(
                      `admin/delivery-fee-rules/${r.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({
                          ...(edit[r.id]?.feeYer ? { feeYer: Number(edit[r.id].feeYer) } : {}),
                          ...(edit[r.id]?.freeThresholdYer
                            ? { freeThresholdYer: Number(edit[r.id].freeThresholdYer) === 0 ? null : Number(edit[r.id].freeThresholdYer) }
                            : {}),
                          reason: reason.trim(),
                        }),
                      }))}>{tt('admin.delivery-fees.save')}</button>
                  <button hidden={!canWrite} className="btn ghost small" disabled={busy !== ''}
                    title={tt('admin.delivery-fees.duplicateNote')}
                    onClick={() => {
                      if (!window.confirm(tt('admin.delivery-fees.duplicateConfirm'))) return;
                      void act(tt('admin.delivery-fees.duplicatedDone'), () => api(
                        `admin/delivery-fee-rules/${r.id}/duplicate`, {
                          method: 'POST',
                          body: JSON.stringify({ reason: reason.trim() }),
                        }));
                    }}>{tt('admin.delivery-fees.duplicate')}</button>
                  <button hidden={!canWrite} className="btn ghost small" disabled={busy !== ''}
                    onClick={() => void act(r.isActive ? tt('admin.delivery-fees.rule-disabled-with-audit') : tt('admin.delivery-fees.rule-enabled-with-audit'),
                      () => api(`admin/delivery-fee-rules/${r.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ isActive: !r.isActive, reason: reason.trim() }),
                      }))}>{r.isActive ? tt('admin.delivery-fees.disable') : tt('admin.delivery-fees.enable')}</button>
                </div>
              </td>
            </tr>))}</tbody></table></div>

        <h4 style={{ marginTop: 18 }}>{tt('admin.delivery-fees.new-rule')}</h4>
        <form className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            void act(tt('admin.delivery-fees.fee-rule-created-with-audit'), () => api('admin/delivery-fee-rules', {
              method: 'POST',
              body: JSON.stringify({
                governorateCode: ruleForm.governorateCode || null,
                districtCode: ruleForm.districtCode || null,
                neighborhoodId: ruleForm.neighborhoodId || null,
                zoneId: ruleForm.zoneId || null,
                sellerId: ruleForm.sellerId || null,
                categoryId: ruleForm.categoryId || null,
                feeYer: Number(ruleForm.feeYer),
                freeThresholdYer: ruleForm.freeThresholdYer === '' ? null : Number(ruleForm.freeThresholdYer),
                effectiveFrom: ruleForm.effectiveFrom ? new Date(ruleForm.effectiveFrom).toISOString() : undefined,
                effectiveUntil: ruleForm.effectiveUntil ? new Date(ruleForm.effectiveUntil).toISOString() : null,
                isDemo: ruleForm.isDemo,
                note: ruleForm.note.trim() || null,
                reason: reason.trim(),
              }),
            }));
          }}>
          <select aria-label={tt('admin.delivery-fees.governorate-2')} value={ruleForm.governorateCode}
            onChange={(e) => setRuleForm({ ...ruleForm, governorateCode: e.target.value, districtCode: '', neighborhoodId: '' })}>
            <option value="">{tt('admin.delivery-fees.all-governorates-general')}</option>
            {govs.map((g) => <option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}
          </select>
          <select aria-label={tt('admin.delivery-fees.district-2')} value={ruleForm.districtCode}
            onChange={(e) => setRuleForm({ ...ruleForm, districtCode: e.target.value, neighborhoodId: '' })}>
            <option value="">{tt('admin.delivery-fees.no-specific-district')}</option>
            {districts.filter((d) => d.governorateCode === ruleForm.governorateCode)
              .map((d) => <option key={d.code} value={d.code}>{dataText(d.nameAr, d.nameEn)}</option>)}
          </select>
          <select aria-label={tt('admin.delivery-fees.neighborhood-3')} value={ruleForm.neighborhoodId}
            disabled={!ruleForm.districtCode}
            onChange={(e) => setRuleForm({ ...ruleForm, neighborhoodId: e.target.value })}>
            <option value="">{ruleForm.districtCode ? tt('admin.delivery-fees.no-specific-neighborhood') : tt('admin.delivery-fees.choose-the-district-first')}</option>
            {neighborhoods.filter((n) => n.governorateCode === ruleForm.governorateCode && n.districtCode === ruleForm.districtCode)
              .map((n) => <option key={n.id} value={n.id}>{dataText(n.nameAr, n.nameEn)}{n.isSample ? tt('admin.delivery-fees.sample') : ''}</option>)}
          </select>
          <select aria-label={tt('admin.delivery-fees.area')} value={ruleForm.zoneId}
            onChange={(e) => setRuleForm({ ...ruleForm, zoneId: e.target.value })}>
            <option value="">{tt('admin.delivery-fees.no-specific-zone')}</option>
            {zones.map((z) => <option key={z.id} value={z.id}>{dataText(z.nameAr, z.nameEn)}{z.isDemo ? tt('admin.delivery-fees.demo-3') : ''}</option>)}
          </select>
          <select aria-label={tt('admin.delivery-fees.seller-2')} value={ruleForm.sellerId}
            onChange={(e) => setRuleForm({ ...ruleForm, sellerId: e.target.value })}>
            <option value="">{tt('admin.delivery-fees.no-specific-seller')}</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{dataText(s.nameAr, s.nameEn)}</option>)}
          </select>
          <select aria-label={tt('admin.delivery-fees.category-3')} value={ruleForm.categoryId}
            onChange={(e) => setRuleForm({ ...ruleForm, categoryId: e.target.value })}>
            <option value="">{tt('admin.delivery-fees.no-specific-category')}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{dataText(c.nameAr, c.nameEn)}</option>)}
          </select>
          <input type="number" min={0} placeholder={tt('admin.delivery-fees.fee-in-riyals')} required value={ruleForm.feeYer}
            onChange={(e) => setRuleForm({ ...ruleForm, feeYer: e.target.value })} />
          <input type="number" min={1} placeholder={tt('admin.delivery-fees.free-threshold-empty-disabled')} value={ruleForm.freeThresholdYer}
            onChange={(e) => setRuleForm({ ...ruleForm, freeThresholdYer: e.target.value })} />
          <input type="datetime-local" aria-label={tt('admin.delivery-fees.effective-from')} value={ruleForm.effectiveFrom}
            onChange={(e) => setRuleForm({ ...ruleForm, effectiveFrom: e.target.value })} />
          <input type="datetime-local" aria-label={tt('admin.delivery-fees.effective-until')} value={ruleForm.effectiveUntil}
            onChange={(e) => setRuleForm({ ...ruleForm, effectiveUntil: e.target.value })} />
          <input placeholder={tt('admin.delivery-fees.rule-note')} value={ruleForm.note}
            onChange={(e) => setRuleForm({ ...ruleForm, note: e.target.value })} />
          <label className="small"><input type="checkbox" checked={ruleForm.isDemo}
            onChange={(e) => setRuleForm({ ...ruleForm, isDemo: e.target.checked })} /> {tt('admin.delivery-fees.demo-2')}</label>
          <button hidden={!canWrite} className="btn" disabled={busy !== ''}>{tt('admin.delivery-fees.create-rule')}</button>
        </form>
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.delivery-fees.who-bears-the-delivery-fee-on-return')}</h3>
          {policy && <span className={`tag ${policy.ownerApproved ? '' : 'warn'}`}>
            {policy.ownerApproved ? tt('admin.delivery-fees.set-by-admin') : tt('admin.delivery-fees.default-not-yet-approved-by-shahab')}</span>}
        </div>
        {policy && <>
          <p className="muted small">{dataText(policy.noteAr, policy.noteEn)} {tt('admin.delivery-fees.the-policy-is-snapshotted-in-each-new-order')}</p>
          <div className="filters">
            {([
              ['customerFaultBearer', tt('admin.delivery-fees.customer-changed-their-mind')],
              ['sellerFaultBearer', tt('admin.delivery-fees.seller-fault-damaged-wrong-missing')],
              ['platformFaultBearer', tt('admin.delivery-fees.platform-delivery-fault')],
              ['defaultBearer', tt('admin.delivery-fees.other')],
            ] as const).map(([key, label]) => (
              <label key={key} className="field">{label}
                <select value={policy[key]}
                  onChange={(e) => setPolicy({ ...policy, [key]: e.target.value })}>
                  {Object.entries(BEARER_AR).map(([v, ar]) => (
                    <option key={v} value={v}>{ar}</option>))}
                </select>
              </label>
            ))}
            <button hidden={!canWrite} className="btn" disabled={busy !== ''}
              onClick={() => void act(tt('admin.delivery-fees.fee-bearing-policy-saved-with-audit'),
                () => api('admin/delivery-fee-return-policy', {
                  method: 'PATCH',
                  body: JSON.stringify({
                    customerFaultBearer: policy.customerFaultBearer,
                    sellerFaultBearer: policy.sellerFaultBearer,
                    platformFaultBearer: policy.platformFaultBearer,
                    defaultBearer: policy.defaultBearer,
                    reason: reason.trim(),
                  }),
                }))}>{tt('admin.delivery-fees.save-policy')}</button>
          </div>
        </>}
      </div>

      <div className="panel">
        <div className="panelHead"><h3>{tt('admin.delivery-fees.fee-table-audit')}</h3></div>
        {audit.length === 0
          ? <p className="muted">{tt('admin.delivery-fees.no-audited-changes-yet')}</p>
          : <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.delivery-fees.keyboard-horizontally-scrollable-table')}><table>
              <thead><tr><th scope="col">{tt('admin.delivery-fees.time')}</th><th scope="col">{tt('admin.delivery-fees.entity')}</th><th scope="col">{tt('admin.delivery-fees.action-2')}</th><th scope="col">{tt('admin.delivery-fees.actor')}</th><th scope="col">{tt('admin.delivery-fees.reason')}</th></tr></thead>
              <tbody>{audit.slice(0, 30).map((a) => (
                <tr key={a.id}>
                  <td className="small">{dateTime(a.at)}</td>
                  <td>{a.entityType === 'rule' ? tt('admin.delivery-fees.rule') : a.entityType === 'zone' ? tt('admin.delivery-fees.zone') : tt('admin.delivery-fees.bearing-policy')}</td>
                  <td>{a.action === 'created' ? tt('admin.delivery-fees.create') : a.action === 'updated' ? tt('admin.delivery-fees.edit') : a.action === 'activated' ? tt('admin.delivery-fees.enable') : tt('admin.delivery-fees.disable')}</td>
                  <td>{a.actorRole}</td>
                  <td className="small">{a.reason ?? '—'}</td>
                </tr>))}</tbody></table></div>}
      </div>
    </section>
  );
}
