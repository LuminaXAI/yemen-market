'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage, regionSampleLabel, dateTime } from '@/lib/logic';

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
 * الدفعة 25: إدارة بيانات مناطق مرجعية عربية RTL — محافظات
 * ومديريات وأحياء بمصدر موثق، عيّنة موسومة منفصلة عن الرسمي،
 * تعطيل ودمج ونقل وحذف ممنوع عند الاستخدام، استيراد CSV
 * بمعاينة وكل-أو-لا-شيء وتصدير آمن، وتدقيق. الفرض خادمي
 * بصلاحيتي regions:read/write والواجهة تخفي الكتابة فقط.
 */
interface Gov { code: string; nameAr: string; nameEn: string; isActive: boolean; sourceName: string | null; sourceRef: string | null; version: number; usage: number }
interface Dist { code: string; governorateCode: string; nameAr: string; nameEn: string; isSample: boolean; isActive: boolean; sourceName: string | null; sourceRef: string | null; mergedIntoDistrictCode: string | null; version: number; usage: number }
interface Nbh { id: string; code: string; governorateCode: string; districtCode: string; nameAr: string; nameEn: string; isSample: boolean; isActive: boolean; sourceName: string | null; sourceRef: string | null; mergedIntoId: string | null; version: number; usage: number }
interface Overview {
  governorates: Gov[]; districts: Dist[]; neighborhoods: Nbh[];
  summary: { governorates: number; districts: number; sampleDistricts: number; officialDistricts: number; neighborhoods: number; sampleNeighborhoods: number; officialNeighborhoods: number; noteAr: string; noteEn?: string | null };
}
interface AuditRow { id: string; entityType: string; entityKey: string; action: string; reason: string | null; at: string }

export default function AdminRegions({ say, canWrite }: {
  say: (msg: string, error?: boolean) => void; canWrite: boolean;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [data, setData] = useState<Overview | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [q, setQ] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    level: 'district', governorateCode: 'sanaa-city', districtCode: '',
    code: '', nameAr: '', nameEn: '', isSample: true,
    sourceName: '', sourceRef: '',
  });
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<{
    valid: boolean; rowCount: number;
    errors: { line: number; code: string; messageAr: string }[];
    plan: { line: number; level: string; key: string; action: string }[];
  } | null>(null);
  const [mergeTarget, setMergeTarget] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [o, a] = await Promise.all([
        api<{ data: Overview }>(`admin/regions${q ? `?q=${encodeURIComponent(q)}` : ''}`),
        api<{ data: AuditRow[] }>('admin/regions/audit?pageSize=20'),
      ]);
      setData(o.data); setAudit(a.data);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.regions.could-not-load-regions'), true);
    }
  }, [q, say]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    if (reason.trim().length < 3) { say(tt('admin.regions.write-an-audit-reason-first-3-characters'), true); return; }
    setBusy(true);
    try { await fn(); say(ok); await load(); }
    catch (e) { say(e instanceof Error ? e.message : tt('admin.regions.could-not-complete-it'), true); }
    finally { setBusy(false); }
  };

  const create = () => act(async () => {
    const body = {
      code: form.code.trim(), nameAr: form.nameAr.trim(),
      nameEn: form.nameEn.trim(), isSample: form.isSample,
      sourceName: form.sourceName.trim() || undefined,
      sourceRef: form.sourceRef.trim() || undefined, reason: reason.trim(),
    };
    if (form.level === 'governorate') {
      await api('admin/regions/governorates', {
        method: 'POST',
        body: JSON.stringify({ ...body, isSample: undefined }),
      });
    } else if (form.level === 'district') {
      await api('admin/regions/districts', {
        method: 'POST',
        body: JSON.stringify({ ...body, governorateCode: form.governorateCode }),
      });
    } else {
      await api('admin/regions/neighborhoods', {
        method: 'POST',
        body: JSON.stringify({
          ...body, governorateCode: form.governorateCode,
          districtCode: form.districtCode,
        }),
      });
    }
  }, tt('admin.regions.reference-region-saved'));

  const toggleDistrict = (d: Dist) => act(() => api(
    `admin/regions/districts/${d.governorateCode}/${d.code}`,
    { method: 'PATCH', body: JSON.stringify({ isActive: !d.isActive, expectedVersion: d.version, reason: reason.trim() }) },
  ), d.isActive ? tt('admin.regions.district-disabled-no-new-selection') : tt('admin.regions.district-enabled'));

  const toggleNbh = (n: Nbh) => act(() => api(
    `admin/regions/neighborhoods/${n.id}`,
    { method: 'PATCH', body: JSON.stringify({ isActive: !n.isActive, expectedVersion: n.version, reason: reason.trim() }) },
  ), n.isActive ? tt('admin.regions.neighborhood-disabled') : tt('admin.regions.neighborhood-enabled'));

  const mergeDistrict = (d: Dist) => {
    const target = mergeTarget[`d:${d.governorateCode}/${d.code}`];
    if (!target) { say(tt('admin.regions.choose-the-merge-target-district-first'), true); return; }
    const [tGov, tCode] = target.split('/');
    void act(() => api(
      `admin/regions/districts/${d.governorateCode}/${d.code}/merge`,
      { method: 'POST', body: JSON.stringify({ targetGovernorateCode: tGov, targetDistrictCode: tCode, reason: reason.trim() }) },
    ), tt('admin.regions.district-merged-and-its-live-references-moved-order'));
  };

  const deleteDistrict = (d: Dist) => act(() => api(
    `admin/regions/districts/${d.governorateCode}/${d.code}`,
    { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) },
  ), tt('admin.regions.unused-district-deleted'));

  const doPreview = async () => {
    try {
      const r = await api<{ data: typeof preview }>(
        'admin/regions/import/preview',
        { method: 'POST', body: JSON.stringify({ csv }) });
      setPreview(r.data);
      say(r.data?.valid ? tt('admin.regions.preview-is-sound-nothing-written-yet') : tt('admin.regions.the-file-has-errors-review-the-lines'), !r.data?.valid);
    } catch (e) { say(e instanceof Error ? e.message : tt('admin.regions.could-not-preview'), true); }
  };

  const doImport = () => act(async () => {
    await api('admin/regions/import', {
      method: 'POST',
      body: JSON.stringify({
        csv, reason: reason.trim(),
        idempotencyKey: `regions-ui-${Date.now()}`,
      }),
    });
    setPreview(null);
  }, tt('admin.regions.all-data-imported-all-or-nothing'));

  const doExport = async () => {
    try {
      const r = await api<{ data: { csv: string; rowCount: number } }>(
        'admin/regions/export');
      const blob = new Blob([r.data.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'yemen-regions-reference.csv'; a.click();
      URL.revokeObjectURL(url);
      say(tt('admin.regions.exported-reference-rows', { v0: String(r.data.rowCount) }));
    } catch (e) { say(e instanceof Error ? e.message : tt('admin.regions.could-not-export'), true); }
  };

  if (!data) return <div className="panel"><p className="muted">{tt('admin.regions.loading-region-data')}</p></div>;
  const s = data.summary;
  return (
    <div className="panel">
      <div className="panelHead">
        <h3>{tt('admin.regions.reference-region-data')}</h3>
        <span className="muted small">{dataText(s.noteAr, s.noteEn)}</span>
      </div>
      <p>
        {s.governorates} {tt('admin.regions.governorates')}{s.districts} {tt('admin.regions.districts')}{s.sampleDistricts} {tt('admin.regions.labelled-sample')}{s.officialDistricts} {tt('admin.regions.non-sample')}{s.neighborhoods} {tt('admin.regions.neighborhoods')}{s.sampleNeighborhoods} {tt('admin.regions.sample')}{s.officialNeighborhoods} {tt('admin.regions.non-sample-2')}</p>
      <div className="row">
        <label className="field">{tt('admin.regions.normalized-arabic-search')}<input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tt('admin.regions.example-coffee-or-al-tahrir')} />
        </label>
        <label className="field">{tt('admin.regions.change-reason-for-audit')}<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tt('admin.regions.documented-reason-for-every-action')} />
        </label>
        <button onClick={() => void doExport()}>{tt('admin.regions.safe-csv-export')}</button>
      </div>

      {canWrite && (
        <fieldset>
          <legend>{tt('admin.regions.create-reference-region-non-sample-needs-a-documented')}</legend>
          <div className="row">
            <label className="field">{tt('admin.regions.level')}<select value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>
                <option value="governorate">{tt('admin.regions.governorate')}</option>
                <option value="district">{tt('admin.regions.district')}</option>
                <option value="neighborhood">{tt('admin.regions.neighborhood')}</option>
              </select>
            </label>
            {form.level !== 'governorate' && (
              <label className="field">{tt('admin.regions.governorate-2')}<select value={form.governorateCode} onChange={(e) => setForm({ ...form, governorateCode: e.target.value, districtCode: '' })}>
                  {data.governorates.map((g) => <option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}
                </select>
              </label>
            )}
            {form.level === 'neighborhood' && (
              <label className="field">{tt('admin.regions.district-2')}<select value={form.districtCode} onChange={(e) => setForm({ ...form, districtCode: e.target.value })}>
                  <option value="">{tt('admin.regions.choose-the-district')}</option>
                  {data.districts.filter((d) => d.governorateCode === form.governorateCode && d.isActive)
                    .map((d) => <option key={d.code} value={d.code}>{dataText(d.nameAr, d.nameEn)}{d.isSample ? tt('admin.regions.sample-2') : ''}</option>)}
                </select>
              </label>
            )}
            <label className="field">{tt('admin.regions.code')}<input dir="ltr" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="al-example" /></label>
            <label className="field">{tt('admin.regions.name-in-arabic')}<input value={form.nameAr} onChange={(e) => setForm({ ...form, nameAr: e.target.value })} /></label>
            <label className="field">{tt('admin.regions.english-name')}<input dir="ltr" value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
            <label className="field">{tt('admin.regions.labelled-sample-2')}<input type="checkbox" checked={form.isSample} onChange={(e) => setForm({ ...form, isSample: e.target.checked })} />
            </label>
            <label className="field">{tt('admin.regions.source-name')}<input value={form.sourceName} onChange={(e) => setForm({ ...form, sourceName: e.target.value })} placeholder={tt('admin.regions.source-body-document')} /></label>
            <label className="field">{tt('admin.regions.source-reference')}<input value={form.sourceRef} onChange={(e) => setForm({ ...form, sourceRef: e.target.value })} placeholder={tt('admin.regions.document-number-link-date')} /></label>
            <button disabled={busy} onClick={() => void create()}>{tt('admin.regions.create')}</button>
          </div>
        </fieldset>
      )}

      <h4>{tt('admin.regions.districts-2')}</h4>
      <ul>
        {data.districts.map((d) => (
          <li key={`${d.governorateCode}/${d.code}`}>
            <b>{dataText(d.nameAr, d.nameEn)}</b> ({d.governorateCode}/{d.code}) — {regionSampleLabel(d.isSample)}
            {d.isActive ? tt('admin.regions.active') : tt('admin.regions.disabled')}
            {d.mergedIntoDistrictCode ? tt('admin.regions.merged-into', { v0: String(d.mergedIntoDistrictCode) }) : ''}
            {' '}{tt('admin.regions.usage')}{d.usage}
            {d.sourceName ? tt('admin.regions.source', { v0: String(d.sourceName) }) : tt('admin.regions.no-source')}
            {canWrite && !d.mergedIntoDistrictCode && (
              <>
                {' '}<button disabled={busy} onClick={() => void toggleDistrict(d)}>{d.isActive ? tt('admin.regions.disable') : tt('admin.regions.enable')}</button>
                {' '}<select
                  value={mergeTarget[`d:${d.governorateCode}/${d.code}`] ?? ''}
                  onChange={(e) => setMergeTarget({ ...mergeTarget, [`d:${d.governorateCode}/${d.code}`]: e.target.value })}>
                  <option value="">{tt('admin.regions.merge-target')}</option>
                  {data.districts.filter((x) => x.isActive && !(x.governorateCode === d.governorateCode && x.code === d.code))
                    .map((x) => <option key={`${x.governorateCode}/${x.code}`} value={`${x.governorateCode}/${x.code}`}>{dataText(x.nameAr, x.nameEn)} ({x.governorateCode})</option>)}
                </select>
                {' '}<button disabled={busy} onClick={() => mergeDistrict(d)}>{tt('admin.regions.merge')}</button>
                {' '}<button disabled={busy} onClick={() => void deleteDistrict(d)}>{tt('admin.regions.delete')}</button>
              </>
            )}
          </li>
        ))}
      </ul>

      <h4>{tt('admin.regions.neighborhoods-2')}</h4>
      {data.neighborhoods.length === 0
        ? <p className="muted">{tt('admin.regions.no-reference-neighborhoods-yet-no-invented-list-add')}</p>
        : (
          <ul>
            {data.neighborhoods.map((n) => (
              <li key={n.id}>
                <b>{dataText(n.nameAr, n.nameEn)}</b> ({n.governorateCode}/{n.districtCode}/{n.code})
                {' '}— {regionSampleLabel(n.isSample)}
                {n.isActive ? tt('admin.regions.active-2') : tt('admin.regions.disabled-2')} {tt('admin.regions.usage-2')}{n.usage}
                {canWrite && !n.mergedIntoId && (
                  <> <button disabled={busy} onClick={() => void toggleNbh(n)}>{n.isActive ? tt('admin.regions.disable') : tt('admin.regions.enable')}</button></>
                )}
              </li>
            ))}
          </ul>
        )}

      {canWrite && (
        <fieldset>
          <legend>{tt('admin.regions.reference-csv-import-preview-then-all-or-nothing')}</legend>
          <p className="muted small" dir="ltr">
            level,governorate_code,district_code,code,name_ar,name_en,is_sample,source_name,source_ref
          </p>
          <textarea dir="ltr" rows={6} style={{ width: '100%' }} value={csv}
            onChange={(e) => setCsv(e.target.value)}
            placeholder={tt('admin.regions.district-sanaa-city-example-example-district-example-true')} />
          <div className="row">
            <button disabled={busy || !csv} onClick={() => void doPreview()}>{tt('admin.regions.preview-without-writing')}</button>
            <button disabled={busy || !preview?.valid} onClick={() => void doImport()}>{tt('admin.regions.execute-import')}</button>
          </div>
          {preview && (
            <div>
              <p>{preview.valid ? tt('admin.regions.sound') : tt('admin.regions.not-sound')} — {preview.rowCount} {tt('admin.regions.rows')}</p>
              {preview.errors.map((e) => (
                <p key={`${e.line}-${e.code}`} className="stock-low">
                  {tt('admin.regions.line')}{e.line}: {e.messageAr} ({e.code})
                </p>
              ))}
              {preview.plan.map((p) => (
                <p key={p.line} className="muted small">
                  {tt('admin.regions.line')}{p.line}: {p.level} {p.key} — {p.action === 'create' ? tt('admin.regions.create') : tt('admin.regions.refresh')}
                </p>
              ))}
            </div>
          )}
        </fieldset>
      )}

      <h4>{tt('admin.regions.latest-regions-audit')}</h4>
      <ul>
        {audit.map((a) => (
          <li key={a.id} className="muted small">
            {a.entityType} {a.entityKey} — {a.action}
            {a.reason ? ` · ${a.reason}` : ''} · {dateTime(a.at)}
          </li>
        ))}
      </ul>
    </div>
  );
}
