'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  apiErrorMessage, buildCountLinesBody, dateTime, importPreviewSummary,
  stockCountStatusLabel, validateStockAdjust,
  BULK_ACTION_LABEL, STOCK_LEVEL_LABEL, STOCK_MOVEMENT_LABEL,
  type ImportRowError,
} from '@/lib/logic';

/**
 * الدفعة 21 للبائع: تنبيهات مخزون منخفض/نفاد/عودة، تعديل يدوي
 * مدقّق بسبب، حد لكل متغير، نسخ/أرشفة/استعادة/إخفاء جماعي،
 * واستيراد CSV بمعاينة وأخطاء صف وتنفيذ كل-أو-لا-شيء وتصدير
 * آمن من حقن الصيغ. إشعارات داخلية فقط؛ لا SMS/FCM مدّعى.
 */
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(apiErrorMessage(b)) as Error & {
      errors?: ImportRowError[]; body?: Record<string, unknown>;
    };
    err.errors = (b as { errors?: ImportRowError[] }).errors;
    err.body = b as Record<string, unknown>;
    throw err;
  }
  return b as T;
}

interface Alert {
  variantId: string; variantSku: string; variantNameAr: string; variantNameEn?: string | null;
  productId: string; productNameAr: string; productNameEn?: string | null; stock: number;
  threshold: number; level: string; isDemo: boolean;
}
interface Movement {
  id: string; type: string; quantityDelta: number;
  stockBefore: number | null; stockAfter: number;
  referenceType: string; referenceId: string; reasonAr: string | null;
  productNameAr: string; productNameEn?: string | null; variantSku: string; createdAt: string;
}
interface Variant { id: string; sku: string; nameAr: string; nameEn?: string | null; stock: number; lowStockThreshold?: number | null }
interface Product {
  id: string; sku: string; nameAr: string; nameEn?: string | null; status: string;
  archivedAt?: string | null; isDemo: boolean; variants: Variant[];
}
interface Preview {
  valid: boolean; rowCount: number; createCount: number;
  updateCount: number; errors: ImportRowError[];
}

const newKey = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;


interface CountSummary {
  totalLines: number; countedLines: number; uncountedLines: number;
  matchedLines: number; shortageLines: number; surplusLines: number;
  conflictLines?: number;
}
interface CountLine {
  id: string; productId: string; variantId: string;
  productSku: string; variantSku: string;
  productNameAr: string; productNameEn?: string | null;
  variantNameAr: string; variantNameEn?: string | null;
  systemQuantity: number; countedQuantity: number | null;
  difference: number | null; currentStock: number | null;
  conflict: { reason: string; currentStock: number | null } | null;
}
interface CountSession {
  id: string; scope: string; status: string; note: string | null;
  version: number; snapshotAt: string; summary: CountSummary;
  cancelReason: string | null; createdAt: string;
  limits?: { maxLines: number; maxOpenSessions: number };
  lines?: CountLine[];
}
interface CountConflict {
  lineId: string; variantSku: string; reason: string;
  systemQuantity: number; countedQuantity: number | null;
  currentStock: number | null;
}

/**
 * الدفعة 58: جرد مخزون بلقطة ثابتة وعدّ فعلي وفروقات وتعارضات،
 * تطبيق بتأكيد صريح يضبط المخزون ويكتب حركات مدققة، إلغاء
 * موثق وسجل جلسات. الفرض والحدود خادمياً؛ BFF يسمح seller/*.
 */
function StockCountSection(
  { products, showToast, reloadParent }: {
    products: Product[];
    showToast: (m: string, e?: boolean) => void;
    reloadParent: () => Promise<void>;
  },
) {
  const [sessions, setSessions] = useState<CountSession[]>([]);
  const [session, setSession] = useState<CountSession | null>(null);
  const [scope, setScope] = useState<'all' | 'products'>('all');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [cancelReason, setCancelReason] = useState('');
  const [conflicts, setConflicts] = useState<CountConflict[]>([]);
  const [busyCount, setBusyCount] = useState('');
  const [createKey, setCreateKey] = useState(() => newKey('stock-count-create'));
  const [applyKeys, setApplyKeys] = useState<Record<string, string>>({});

  const loadSessions = useCallback(async () => {
    const r = await api<{ data: CountSession[] }>(
      'seller/inventory/stock-counts?limit=20');
    setSessions(r.data);
  }, []);
  useEffect(() => { void loadSessions().catch(() => undefined); }, [loadSessions]);

  const showSession = (data: CountSession) => {
    setSession(data);
    setConflicts([]);
    setInputs(Object.fromEntries((data.lines ?? []).map((l) => [
      l.id, l.countedQuantity === null ? '' : String(l.countedQuantity),
    ])));
  };

  async function runCount(label: string, fn: () => Promise<string>) {
    setBusyCount(label);
    try {
      showToast(await fn());
      await loadSessions();
    } catch (e) {
      const err = e as Error & { body?: { conflicts?: CountConflict[] } };
      if (err.body?.conflicts) setConflicts(err.body.conflicts);
      showToast(err.message || tt('seller.inventory.operation-failed'), true);
    } finally { setBusyCount(''); }
  }

  const create = () => {
    if (scope === 'products' && chosen.size === 0) {
      showToast(tt('seller.stockCount.chooseProducts'), true);
      return;
    }
    void runCount('create', async () => {
      const r = await api<{ data: CountSession }>('seller/inventory/stock-counts', {
        method: 'POST',
        body: JSON.stringify({
          scope,
          ...(scope === 'products' ? { productIds: [...chosen] } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          idempotencyKey: createKey,
        }),
      });
      setCreateKey(newKey('stock-count-create'));
      setNote('');
      showSession(r.data);
      return tt('seller.stockCount.created', {
        v0: String(r.data.summary.totalLines),
      });
    });
  };

  const open = (id: string) => void runCount(`open-${id}`, async () => {
    const r = await api<{ data: CountSession }>(
      `seller/inventory/stock-counts/${id}`);
    showSession(r.data);
    return stockCountStatusLabel(r.data.status);
  });

  const saveCounts = () => {
    if (!session) return;
    const body = buildCountLinesBody(inputs, session.version);
    if (!body) {
      showToast(tt('seller.stockCount.invalidCount'), true);
      return;
    }
    void runCount('counts', async () => {
      const r = await api<{ data: CountSession }>(
        `seller/inventory/stock-counts/${session.id}/counts`,
        { method: 'PATCH', body: JSON.stringify(body) });
      showSession(r.data);
      return tt('seller.stockCount.countsSaved', {
        v0: stockCountStatusLabel(r.data.status),
      });
    });
  };

  const refresh = () => {
    if (!session) return;
    void runCount('refresh', async () => {
      const r = await api<{ data: CountSession }>(
        `seller/inventory/stock-counts/${session.id}/refresh-snapshot`,
        {
          method: 'POST',
          body: JSON.stringify({ expectedVersion: session.version }),
        });
      showSession(r.data);
      return tt('seller.stockCount.refreshed');
    });
  };

  const apply = () => {
    if (!session) return;
    if (!window.confirm(tt('seller.stockCount.applyConfirm'))) return;
    const key = applyKeys[session.id] ?? newKey('stock-count-apply');
    setApplyKeys((prev) => ({ ...prev, [session.id]: key }));
    void runCount('apply', async () => {
      const r = await api<{
        data: { movements: unknown[]; session: CountSession };
      }>(`seller/inventory/stock-counts/${session.id}/apply`, {
        method: 'POST', body: JSON.stringify({ idempotencyKey: key }),
      });
      showSession(r.data.session);
      await reloadParent();
      return tt('seller.stockCount.applied', {
        v0: String(r.data.movements.length),
      });
    });
  };

  const cancel = () => {
    if (!session) return;
    void runCount('cancel', async () => {
      const r = await api<{ data: CountSession }>(
        `seller/inventory/stock-counts/${session.id}/cancel`, {
          method: 'POST',
          body: JSON.stringify(
            cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
        });
      setCancelReason('');
      showSession(r.data);
      return tt('seller.stockCount.cancelled');
    });
  };

  const summaryText = (s: CountSummary) => tt('seller.stockCount.summary', {
    v0: String(s.totalLines), v1: String(s.countedLines),
    v2: String(s.uncountedLines), v3: String(s.matchedLines),
    v4: String(s.shortageLines), v5: String(s.surplusLines),
    v6: String(s.conflictLines ?? 0),
  });
  const openSession = session
    && ['draft', 'counting', 'ready'].includes(session.status);

  return (
    <section className="panel" aria-label={tt('seller.stockCount.title')}
      style={{ marginTop: 16 }}>
      <h2>{tt('seller.stockCount.title')}</h2>
      <p className="muted">{tt('seller.stockCount.intro')}</p>
      <p className="muted">{tt('seller.stockCount.limits', {
        v0: '500', v1: '5',
      })}</p>
      <div className="form-grid">
        <label className="field">{tt('seller.stockCount.scope')}
          <select value={scope}
            onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="all">{tt('seller.stockCount.scopeAll')}</option>
            <option value="products">{tt('seller.stockCount.scopeProducts')}</option>
          </select>
        </label>
        <label className="field">{tt('seller.stockCount.note')}
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      {scope === 'products' && products
        .filter((p) => !p.archivedAt)
        .map((p) => (
          <div className="line" key={p.id}>
            <label className="row">
              <input type="checkbox" checked={chosen.has(p.id)}
                onChange={(e) => setChosen((prev) => {
                  const next = new Set(prev);
                  if (e.target.checked) next.add(p.id);
                  else next.delete(p.id);
                  return next;
                })} />
              <span>
                <strong>{dataText(p.nameAr, p.nameEn)}</strong>
                <span className="muted"> ({p.sku})</span>
              </span>
            </label>
          </div>
        ))}
      <div className="row" style={{ marginTop: 12 }}>
        <button type="button" className="btn btn-gold btn-sm"
          disabled={!!busyCount} onClick={create}>
          {tt('seller.stockCount.create')}</button>
      </div>

      <h3>{tt('seller.stockCount.sessions', { v0: String(sessions.length) })}</h3>
      {sessions.length === 0
        ? <p className="muted">{tt('seller.stockCount.noSessions')}</p>
        : sessions.map((s) => (
          <div className="line" key={s.id}>
            <div>
              <strong>{stockCountStatusLabel(s.status)}</strong>
              <span className="muted"> · {s.scope === 'all'
                ? tt('seller.stockCount.scopeAll')
                : tt('seller.stockCount.scopeProducts')}</span>
              <div className="muted">{summaryText(s.summary)}</div>
              <div className="muted">
                {tt('seller.stockCount.snapshotAt', {
                  v0: dateTime(s.snapshotAt),
                })}{s.note ? ` — ${s.note}` : ''}
                {s.cancelReason ? ` — ${s.cancelReason}` : ''}
              </div>
            </div>
            <button type="button" className="btn btn-ghost btn-sm"
              disabled={!!busyCount} onClick={() => open(s.id)}>
              {tt('seller.stockCount.open')}</button>
          </div>
        ))}

      {session && (
        <div style={{ marginTop: 16 }}>
          <h3>{stockCountStatusLabel(session.status)}</h3>
          <p className="muted">{summaryText(session.summary)}</p>
          {conflicts.length > 0 && (
            <div className="alert-box" role="alert">
              <strong>{tt('seller.stockCount.conflictsTitle', {
                v0: String(conflicts.length),
              })}</strong>
              {conflicts.map((c) => (
                <div key={c.lineId}>{tt('seller.stockCount.conflictLine', {
                  v0: c.variantSku, v1: String(c.systemQuantity),
                  v2: String(c.countedQuantity ?? '—'),
                  v3: String(c.currentStock ?? '—'), v4: c.reason,
                })}</div>
              ))}
            </div>
          )}
          {(session.lines ?? []).map((l) => (
            <div className="line" key={l.id}>
              <div>
                <strong>{dataText(l.productNameAr, l.productNameEn)}</strong>
                {' — '}{dataText(l.variantNameAr, l.variantNameEn)}
                <span className="muted"> ({l.variantSku})</span>
                <div className="muted">
                  {tt('seller.stockCount.system')}: {l.systemQuantity}
                  {' · '}{tt('seller.stockCount.current')}: {l.currentStock ?? '—'}
                  {' · '}{tt('seller.stockCount.difference')}:{' '}
                  {l.difference === null
                    ? '—'
                    : `${l.difference > 0 ? '+' : ''}${l.difference}`}
                </div>
                {l.conflict && (
                  <div role="alert">{tt('seller.stockCount.conflict', {
                    v0: l.conflict.reason,
                  })}</div>
                )}
              </div>
              <label className="field">{tt('seller.stockCount.counted')}
                <input inputMode="numeric" disabled={!openSession}
                  value={inputs[l.id] ?? ''}
                  onChange={(e) => setInputs((prev) => ({
                    ...prev, [l.id]: e.target.value,
                  }))} />
              </label>
            </div>
          ))}
          {openSession && (
            <>
              <div className="row" style={{ marginTop: 12 }}>
                <button type="button" className="btn btn-gold btn-sm"
                  disabled={!!busyCount} onClick={saveCounts}>
                  {tt('seller.stockCount.saveCounts')}</button>
                <button type="button" className="btn btn-ghost btn-sm"
                  disabled={!!busyCount} onClick={refresh}>
                  {tt('seller.stockCount.refresh')}</button>
                <button type="button" className="btn btn-gold btn-sm"
                  disabled={!!busyCount || session.status !== 'ready'}
                  onClick={apply}>
                  {tt('seller.stockCount.apply')}</button>
              </div>
              <label className="field" style={{ marginTop: 12 }}>
                {tt('seller.stockCount.cancelReason')}
                <input value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)} />
              </label>
              <div className="row" style={{ marginTop: 12 }}>
                <button type="button" className="btn btn-ghost btn-sm"
                  disabled={!!busyCount} onClick={cancel}>
                  {tt('seller.stockCount.cancel')}</button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export default function SellerInventory(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [variantId, setVariantId] = useState('');
  const [mode, setMode] = useState<'delta' | 'setTo'>('delta');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [threshold, setThreshold] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<'hide' | 'archive' | 'restore'>('hide');
  const [bulkPercent, setBulkPercent] = useState('');
  const [bulkPriceReason, setBulkPriceReason] = useState('');
  const [selectedVariants, setSelectedVariants] = useState<Set<string>>(new Set());
  const [bulkStockDelta, setBulkStockDelta] = useState('');
  const [bulkStockReason, setBulkStockReason] = useState('');
  const [bulkSetStock, setBulkSetStock] = useState('');
  const [bulkSetStockReason, setBulkSetStockReason] = useState('');
  const [bulkThreshold, setBulkThreshold] = useState('');
  const [bulkThresholdReason, setBulkThresholdReason] = useState('');
  const [bulkSetPrice, setBulkSetPrice] = useState('');
  const [bulkSetReason, setBulkSetReason] = useState('');
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [importKey, setImportKey] = useState(() => newKey('import'));

  const load = useCallback(async () => {
    try {
      const [a, m, p] = await Promise.all([
        api<{ data: Alert[] }>('seller/inventory/alerts'),
        api<{ data: Movement[] }>('seller/inventory/movements?limit=30'),
        api<{ data: Product[] }>('seller/products?archived=all'),
      ]);
      setAlerts(a.data); setMovements(m.data); setProducts(p.data);
      setLoadError('');
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : tt('seller.inventory.could-not-load-inventory'));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const variants = useMemo(() => products.flatMap((p) =>
    p.variants.map((v) => ({ ...v, productNameAr: p.nameAr, productNameEn: p.nameEn, archived: !!p.archivedAt }))),
  [products]);
  const currentVariant = variants.find((v) => v.id === variantId);

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    try {
      showToast(await fn());
      await load();
    } catch (e) {
      const err = e as Error & { errors?: ImportRowError[] };
      if (err.errors) {
        setPreview({
          valid: false, rowCount: 0, createCount: 0, updateCount: 0,
          errors: err.errors,
        });
      }
      showToast(err.message || tt('seller.inventory.operation-failed'), true);
    } finally { setBusy(''); }
  }

  const adjust = () => {
    if (!currentVariant) { showToast(tt('seller.inventory.choose-a-variant-first'), true); return; }
    const problem = validateStockAdjust(mode, value, reason, currentVariant.stock);
    if (problem) { showToast(problem, true); return; }
    void run('adjust', async () => {
      const r = await api<{ data: { stockAfter: number } }>(
        `seller/inventory/variants/${variantId}/adjust`,
        {
          method: 'POST',
          body: JSON.stringify({
            [mode]: Number(value), reasonAr: reason.trim(),
            idempotencyKey: newKey('adjust'),
          }),
        });
      setValue(''); setReason('');
      return tt('seller.inventory.stock-of-adjusted-to-with-an-audited', { v0: String(currentVariant.sku), v1: String(r.data.stockAfter) });
    });
  };

  const saveThreshold = () => {
    if (!currentVariant) { showToast(tt('seller.inventory.choose-a-variant-first'), true); return; }
    const parsed = threshold.trim() === '' ? null : Number(threshold);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 0)) {
      showToast(tt('seller.inventory.alert-threshold-must-be-a-non-negative'), true);
      return;
    }
    void run('threshold', async () => {
      await api(`seller/inventory/variants/${variantId}/threshold`, {
        method: 'PATCH', body: JSON.stringify({ lowStockThreshold: parsed }),
      });
      return parsed === null
        ? tt('seller.inventory.threshold-of-now-inherits-the-product-threshold', { v0: String(currentVariant.sku) })
        : tt('seller.inventory.alert-threshold-of-is-now', { v0: String(currentVariant.sku), v1: String(parsed) });
    });
  };

  const bulk = () => {
    if (selected.size === 0) { showToast(tt('seller.inventory.select-at-least-one-product'), true); return; }
    void run('bulk', async () => {
      const r = await api<{ data: { doneCount: number; skippedCount: number } }>(
        'seller/products/bulk',
        {
          method: 'POST',
          body: JSON.stringify({
            action: bulkAction, productIds: [...selected],
            reasonAr: 'عملية جماعية من بوابة البائع',
            idempotencyKey: newKey('bulk'),
          }),
        });
      setSelected(new Set());
      return tt('seller.inventory.done-skipped', { v0: String(BULK_ACTION_LABEL[bulkAction]), v1: String(r.data.doneCount), v2: String(r.data.skippedCount) });
    });
  };

  // الدفعة 90: تعديل أسعار المحدد جماعياً بنسبة.
  const bulkPrice = () => {
    if (selected.size === 0) { showToast(tt('seller.inventory.select-at-least-one-product'), true); return; }
    const percent = Number(bulkPercent);
    void run('bulk-price', async () => {
      const r = await api<{ data: { doneCount: number; skippedCount: number } }>(
        'seller/products/bulk-price-adjust',
        {
          method: 'POST',
          body: JSON.stringify({
            productIds: [...selected],
            percentBps: Math.round(percent * 100),
            reasonAr: bulkPriceReason.trim(),
            idempotencyKey: newKey('bulk-price'),
          }),
        });
      setSelected(new Set());
      return tt('seller.inventory.bulkPriceDone', {
        v0: String(r.data.doneCount), v1: String(r.data.skippedCount),
      });
    });
  };


  // الدفعة 91: تعديل مخزون متغيرات محددة جماعياً بدلتا واحدة.
  const bulkStock = () => {
    if (selectedVariants.size === 0) {
      showToast(tt('seller.inventory.bulkStockSelect'), true); return;
    }
    const delta = Number(bulkStockDelta);
    void run('bulk-stock', async () => {
      const r = await api<{ data: { doneCount: number } }>(
        'seller/inventory/bulk-adjust',
        {
          method: 'POST',
          body: JSON.stringify({
            items: [...selectedVariants].map((variantId) => ({ variantId, delta })),
            reasonAr: bulkStockReason.trim(),
            idempotencyKey: newKey('bulk-stock'),
          }),
        });
      setSelectedVariants(new Set());
      return tt('seller.inventory.bulkStockDone', {
        v0: String(r.data.doneCount),
      });
    });
  };

  // الدفعة 97: تعيين مخزون مطلق واحد لكل متغير محدد.
  const bulkStockSet = () => {
    if (selectedVariants.size === 0) {
      showToast(tt('seller.inventory.bulkStockSelect'), true); return;
    }
    const stock = Number(bulkSetStock);
    void run('bulk-stock-set', async () => {
      const r = await api<{ data: { doneCount: number; skippedCount: number } }>(
        'seller/inventory/bulk-set',
        {
          method: 'POST',
          body: JSON.stringify({
            items: [...selectedVariants].map((variantId) => ({ variantId, stock })),
            reasonAr: bulkSetStockReason.trim(),
            idempotencyKey: newKey('bulk-stock-set'),
          }),
        });
      setSelectedVariants(new Set());
      return tt('seller.inventory.bulkStockSetDone', {
        v0: String(r.data.doneCount), v1: String(r.data.skippedCount),
      });
    });
  };

  // الدفعة 102: تعيين حد تنبيه واحد لكل متغير محدد (فارغ = وراثة).
  const bulkThresholdSet = () => {
    if (selectedVariants.size === 0) {
      showToast(tt('seller.inventory.bulkStockSelect'), true); return;
    }
    const lowStockThreshold = bulkThreshold.trim() === ''
      ? null : Number(bulkThreshold);
    void run('bulk-threshold-set', async () => {
      const r = await api<{ data: { doneCount: number; skippedCount: number } }>(
        'seller/inventory/bulk-threshold',
        {
          method: 'POST',
          body: JSON.stringify({
            items: [...selectedVariants].map((variantId) => ({
              variantId, lowStockThreshold,
            })),
            reasonAr: bulkThresholdReason.trim(),
            idempotencyKey: newKey('bulk-threshold'),
          }),
        });
      setSelectedVariants(new Set());
      return tt('seller.inventory.bulkThresholdDone', {
        v0: String(r.data.doneCount), v1: String(r.data.skippedCount),
      });
    });
  };

  // الدفعة 96: تعيين سعر مطلق واحد لكل منتج محدد.
  const bulkPriceSet = () => {
    if (selected.size === 0) { showToast(tt('seller.inventory.select-at-least-one-product'), true); return; }
    const priceYer = Number(bulkSetPrice);
    void run('bulk-price-set', async () => {
      const r = await api<{ data: { doneCount: number; skippedCount: number } }>(
        'seller/products/bulk-price-set',
        {
          method: 'POST',
          body: JSON.stringify({
            items: [...selected].map((productId) => ({ productId, priceYer })),
            reasonAr: bulkSetReason.trim(),
            idempotencyKey: newKey('bulk-price-set'),
          }),
        });
      setSelected(new Set());
      return tt('seller.inventory.bulkPriceSetDone', {
        v0: String(r.data.doneCount), v1: String(r.data.skippedCount),
      });
    });
  };

  const productAction = (p: Product, action: 'duplicate' | 'archive' | 'restore') =>
    void run(`${action}-${p.id}`, async () => {
      if (action === 'duplicate') {
        const r = await api<{ data: { sku: string; imagesCopied?: number } }>(
          `seller/products/${p.id}/duplicate`,
          { method: 'POST', body: JSON.stringify({ copyStock: false, idempotencyKey: newKey('duplicate') }) });
        return tt('seller.inventory.copied-to-draft-with-zero-stock', { v0: String(p.sku), v1: String(r.data.sku), v2: r.data.imagesCopied ? tt('seller.inventory.images-copied-independent', { v0: String(r.data.imagesCopied) }) : '' });
      }
      await api(`seller/products/${p.id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({
          reasonAr: action === 'archive' ? 'أرشفة من بوابة البائع' : 'استعادة من بوابة البائع',
        }),
      });
      return action === 'archive' ? tt('seller.inventory.archived-and-hidden-it-from-the-store', { v0: String(p.sku) }) : tt('seller.inventory.restored-as-draft', { v0: String(p.sku) });
    });

  const doPreview = () => void run('preview', async () => {
    const r = await api<{ data: Preview }>('seller/catalog/import/preview', {
      method: 'POST', body: JSON.stringify({ csv }),
    });
    setPreview(r.data);
    return importPreviewSummary(r.data);
  });

  const doImport = () => void run('import', async () => {
    const r = await api<{
      data: { createdCount: number; updatedCount: number; alreadyApplied: boolean };
    }>('seller/catalog/import', {
      method: 'POST',
      body: JSON.stringify({ csv, idempotencyKey: importKey }),
    });
    setImportKey(newKey('import'));
    setPreview(null);
    return r.data.alreadyApplied
      ? tt('seller.inventory.import-already-applied-with-the-same-key')
      : tt('seller.inventory.imported-successfully-created-updated', { v0: String(r.data.createdCount), v1: String(r.data.updatedCount) });
  });

  const doExport = async () => {
    try {
      const r = await fetch('/api/seller/catalog/export');
      if (!r.ok) throw new Error(tt('seller.inventory.could-not-export'));
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'yemen-market-my-products.csv';
      a.click();
      URL.revokeObjectURL(url);
      showToast(tt('seller.inventory.your-products-were-exported-as-csv-safe'));
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.inventory.could-not-export'), true);
    }
  };

  return (
    <>
      <div className="spread" style={{ margin: '22px 0 14px' }}>
        <h1 style={{ margin: 0, color: 'var(--green)' }}>{tt('seller.inventory.inventory-import')}</h1>
        <span className="row">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void doExport()}>
            {tt('seller.inventory.export-my-products-csv')}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
            {tt('seller.app.refresh')}</button>
        </span>
      </div>
      <div className="alert-box" role="note">
        {tt('seller.inventory.internal-low-out-back-in-stock-alerts')}</div>
      {loadError && <div className="panel state" role="alert"><p>{loadError}</p></div>}

      <section className="panel" aria-label={tt('seller.inventory.stock-alerts')} style={{ marginTop: 16 }}>
        <h2>{tt('seller.inventory.your-store-stock-alerts', { v0: String(alerts.length) })}</h2>
        {alerts.length === 0
          ? <p className="muted">{tt('seller.inventory.no-low-or-out-of-stock-variant')}</p>
          : alerts.map((a) => (
            <div className="line" key={a.variantId}>
              <div>
                <strong>{dataText(a.productNameAr, a.productNameEn)}</strong> — {dataText(a.variantNameAr, a.variantNameEn)}
                <span className="muted"> ({a.variantSku})</span>
                {a.isDemo && <span className="demo"> {tt('seller.inventory.demo')}</span>}
                <div className="muted">{tt('seller.inventory.stock-alert-threshold', { v0: String(a.stock), v1: String(a.threshold) })}</div>
              </div>
              <span className={a.level === 'out' ? 'stock-out' : 'stock-low'}>
                {STOCK_LEVEL_LABEL[a.level] ?? a.level}
              </span>
            </div>
          ))}
      </section>

      <section className="panel" aria-label={tt('seller.inventory.adjust-variant-stock-and-threshold')} style={{ marginTop: 16 }}>
        <h2>{tt('seller.inventory.manual-stock-adjustment-and-variant-alert-threshold')}</h2>
        <div className="form-grid">
          <label className="field">{tt('seller.inventory.variant')}<select value={variantId} onChange={(e) => setVariantId(e.target.value)}>
              <option value="">{tt('seller.inventory.choose-a-variant')}</option>
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {tt('seller.inventory.stock', { v0: String(dataText(v.productNameAr, v.productNameEn)), v1: String(dataText(v.nameAr, v.nameEn)), v2: String(v.sku), v3: String(v.stock) })}{v.archived ? tt('seller.inventory.archived') : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="field">{tt('seller.inventory.adjustment-method')}<select value={mode} onChange={(e) => setMode(e.target.value as 'delta' | 'setTo')}>
              <option value="delta">{tt('seller.inventory.increase-decrease-by')}</option>
              <option value="setTo">{tt('seller.inventory.set-stock-to')}</option>
            </select>
          </label>
          <label className="field">{tt('seller.inventory.quantity')}<input inputMode="numeric" value={value}
              onChange={(e) => setValue(e.target.value)} placeholder={tt('seller.inventory.example-5-or-2')} />
          </label>
          <label className="field">{tt('seller.inventory.adjustment-reason-in-arabic-required-and-audited')}<input value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={tt('seller.inventory.example-weekly-count-documented-damage')} />
          </label>
          <label className="field">{tt('seller.inventory.this-variant-s-alert-threshold-empty-inherit')}<input inputMode="numeric" value={threshold}
              onChange={(e) => setThreshold(e.target.value)} placeholder={tt('seller.inventory.example-3')} />
          </label>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-gold btn-sm" disabled={!!busy} onClick={adjust}>
            {tt('seller.inventory.execute-audited-adjustment')}</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={saveThreshold}>
            {tt('seller.inventory.save-variant-threshold')}</button>
        </div>
      </section>

      <section className="panel" aria-label={tt('seller.inventory.bulk-product-operations')} style={{ marginTop: 16 }}>
        <h2>{tt('seller.inventory.bulk-copy-archive-and-hide')}</h2>
        {products.map((p) => (
          <div className="line" key={p.id}>
            <label className="row">
              <input type="checkbox" checked={selected.has(p.id)}
                onChange={(e) => setSelected((prev) => {
                  const next = new Set(prev);
                  if (e.target.checked) next.add(p.id); else next.delete(p.id);
                  return next;
                })} />
              <span>
                <strong>{dataText(p.nameAr, p.nameEn)}</strong>
                <span className="muted"> ({p.sku}) — {p.status}
                  {p.archivedAt ? tt('seller.inventory.archived') : ''}</span>
                {p.isDemo && <span className="demo"> {tt('seller.inventory.demo')}</span>}
              </span>
            </label>
            <span className="row">
              <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
                onClick={() => productAction(p, 'duplicate')}>{tt('seller.inventory.copy-as-draft')}</button>
              {p.archivedAt
                ? <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
                    onClick={() => productAction(p, 'restore')}>{tt('seller.inventory.restore')}</button>
                : <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
                    onClick={() => productAction(p, 'archive')}>{tt('seller.inventory.archive')}</button>}
            </span>
          </div>
        ))}
        <div className="row" style={{ marginTop: 12 }}>
          <select value={bulkAction}
            onChange={(e) => setBulkAction(e.target.value as typeof bulkAction)}
            aria-label={tt('seller.inventory.bulk-action')}>
            {Object.entries(BULK_ACTION_LABEL).map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
          <button type="button" className="btn btn-gold btn-sm" disabled={!!busy} onClick={bulk}>
            {tt('seller.inventory.execute-on-selected', { v0: String(selected.size) })}</button>
        </div>
        <p className="muted">
          {tt('seller.inventory.a-product-not-from-your-store-in')}</p>
        <div className="row" style={{ marginTop: 12 }}>
          <label className="field">{tt('seller.inventory.bulkPricePercent')}
            <input type="number" step="0.01" min="-90" max="200"
              value={bulkPercent}
              onChange={(e) => setBulkPercent(e.target.value)} />
          </label>
          <label className="field">{tt('seller.inventory.bulkPriceReason')}
            <input value={bulkPriceReason}
              onChange={(e) => setBulkPriceReason(e.target.value)} />
          </label>
          <button type="button" className="btn btn-gold btn-sm"
            disabled={!!busy || !bulkPercent || bulkPriceReason.trim().length < 3}
            onClick={bulkPrice}>
            {tt('seller.inventory.bulkPriceAdjust')}</button>
        </div>
        <p className="muted">{tt('seller.inventory.bulkPriceNote')}</p>
        <div className="row" style={{ marginTop: 12 }}>
          <label className="field">{tt('seller.inventory.bulkPriceSetValue')}
            <input type="number" step="1" min="1"
              value={bulkSetPrice}
              onChange={(e) => setBulkSetPrice(e.target.value)} />
          </label>
          <label className="field">{tt('seller.inventory.bulkPriceSetReason')}
            <input value={bulkSetReason}
              onChange={(e) => setBulkSetReason(e.target.value)} />
          </label>
          <button type="button" className="btn btn-gold btn-sm"
            disabled={!!busy || !bulkSetPrice || Number(bulkSetPrice) < 1
              || bulkSetReason.trim().length < 3}
            onClick={bulkPriceSet}>
            {tt('seller.inventory.bulkPriceSet')}</button>
        </div>
        <p className="muted">{tt('seller.inventory.bulkPriceSetNote')}</p>
        <div style={{ marginTop: 16 }}>
          {variants.map((v) => (
            <div className="line" key={v.id}>
              <label className="row">
                <input type="checkbox" checked={selectedVariants.has(v.id)}
                  onChange={(e) => setSelectedVariants((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.add(v.id); else next.delete(v.id);
                    return next;
                  })} />
                <span>
                  <strong>{dataText(v.productNameAr, v.productNameEn)}</strong>
                  <span className="muted"> — {dataText(v.nameAr, v.nameEn)} ({v.sku}) · {v.stock}</span>
                </span>
              </label>
            </div>
          ))}
          <div className="row" style={{ marginTop: 12 }}>
            <label className="field">{tt('seller.inventory.bulkStockDelta')}
              <input type="number" step="1" value={bulkStockDelta}
                onChange={(e) => setBulkStockDelta(e.target.value)} />
            </label>
            <label className="field">{tt('seller.inventory.bulkStockReason')}
              <input value={bulkStockReason}
                onChange={(e) => setBulkStockReason(e.target.value)} />
            </label>
            <button type="button" className="btn btn-gold btn-sm"
              disabled={!!busy || !bulkStockDelta || Number(bulkStockDelta) === 0
                || bulkStockReason.trim().length < 3}
              onClick={bulkStock}>
              {tt('seller.inventory.bulkStockAdjust')}</button>
          </div>
          <p className="muted">{tt('seller.inventory.bulkStockNote')}</p>
          <div className="row" style={{ marginTop: 12 }}>
            <label className="field">{tt('seller.inventory.bulkStockSetValue')}
              <input type="number" step="1" min="0" value={bulkSetStock}
                onChange={(e) => setBulkSetStock(e.target.value)} />
            </label>
            <label className="field">{tt('seller.inventory.bulkStockSetReason')}
              <input value={bulkSetStockReason}
                onChange={(e) => setBulkSetStockReason(e.target.value)} />
            </label>
            <button type="button" className="btn btn-gold btn-sm"
              disabled={!!busy || bulkSetStock === '' || Number(bulkSetStock) < 0
                || bulkSetStockReason.trim().length < 3}
              onClick={bulkStockSet}>
              {tt('seller.inventory.bulkStockSet')}</button>
          </div>
          <p className="muted">{tt('seller.inventory.bulkStockSetNote')}</p>
          <div className="row" style={{ marginTop: 12 }}>
            <label className="field">{tt('seller.inventory.bulkThresholdValue')}
              <input type="number" step="1" min="0" value={bulkThreshold}
                onChange={(e) => setBulkThreshold(e.target.value)} />
            </label>
            <label className="field">{tt('seller.inventory.bulkThresholdReason')}
              <input value={bulkThresholdReason}
                onChange={(e) => setBulkThresholdReason(e.target.value)} />
            </label>
            <button type="button" className="btn btn-gold btn-sm"
              disabled={!!busy
                || (bulkThreshold.trim() !== '' && Number(bulkThreshold) < 0)
                || bulkThresholdReason.trim().length < 3}
              onClick={bulkThresholdSet}>
              {tt('seller.inventory.bulkThresholdSet')}</button>
          </div>
          <p className="muted">{tt('seller.inventory.bulkThresholdNote')}</p>
        </div>
      </section>

      <section className="panel" aria-label={tt('seller.inventory.csv-import')} style={{ marginTop: 16 }}>
        <h2>{tt('seller.inventory.import-products-and-stock-csv')}</h2>
        <p className="muted">
          {tt('seller.inventory.one-row-per-variant-required-columns-product')}</p>
        <label className="field">{tt('seller.inventory.csv-file')}<input type="file" accept=".csv,text/csv" onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void file.text().then((text) => { setCsv(text); setPreview(null); });
          }} />
        </label>
        <label className="field">{tt('seller.inventory.or-paste-csv-text')}<textarea rows={6} value={csv} dir="ltr"
            onChange={(e) => { setCsv(e.target.value); setPreview(null); }} />
        </label>
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy || !csv}
            onClick={doPreview}>{tt('seller.inventory.preview-without-writing')}</button>
          <button type="button" className="btn btn-gold btn-sm"
            disabled={!!busy || !csv || (preview !== null && !preview.valid)}
            onClick={doImport}>{tt('seller.inventory.execute-import')}</button>
        </div>
        {preview && (
          <div style={{ marginTop: 12 }}>
            <p>{importPreviewSummary(preview)}</p>
            {preview.errors.length > 0 && (
              <ul className="errors">
                {preview.errors.map((e, i) => (
                  <li key={i}>{tt('seller.inventory.line', { v0: String(e.line), v1: String(e.field), v2: String(e.messageAr) })}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <StockCountSection products={products} showToast={showToast}
        reloadParent={load} />

      <section className="panel" aria-label={tt('seller.inventory.stock-movements')} style={{ marginTop: 16 }}>
        <h2>{tt('seller.inventory.latest-audited-stock-movements')}</h2>
        {movements.length === 0
          ? <p className="muted">{tt('seller.inventory.no-movements-yet')}</p>
          : movements.map((m) => (
            <div className="line" key={m.id}>
              <div>
                <strong>{STOCK_MOVEMENT_LABEL[m.type] ?? m.type}</strong>
                {' '}{dataText(m.productNameAr, m.productNameEn)} ({m.variantSku})
                <div className="muted">
                  {m.stockBefore ?? '—'} ← {m.stockAfter}
                  {' '}({m.quantityDelta > 0 ? '+' : ''}{tt('seller.inventory.reference', { v0: String(m.quantityDelta), v1: String(' '), v2: String(m.referenceType), v3: String(m.referenceId) })}{m.reasonAr ? ` — ${m.reasonAr}` : ''}
                </div>
              </div>
              <span className="muted">{dateTime(m.createdAt)}</span>
            </div>
          ))}
      </section>
    </>
  );
}
