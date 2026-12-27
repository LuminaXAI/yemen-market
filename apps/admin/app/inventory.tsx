'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  apiErrorMessage, dateTime, validateAdminStockAdjust,
  STOCK_LEVEL_LABEL, STOCK_MOVEMENT_LABEL,
} from '@/lib/logic';

/**
 * الدفعة 21 للإدارة: تنبيهات مخزون كل البائعين وحركات مدقّقة
 * وتصدير CSV، وتعديل مخزون/حد متغير ونسخ/أرشفة/إخفاء جماعي
 * بصلاحية كتابة فقط (مراجعة/مالك). العمليات والدعم قراءة،
 * والمالية والتقارير بلا وصول — الفرض خادمي والواجهة تخفي فقط.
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

interface Alert {
  variantId: string; variantSku: string; variantNameAr: string; variantNameEn?: string | null;
  productId: string; productNameAr: string; productNameEn?: string | null; sellerId: string;
  sellerNameAr: string; sellerNameEn?: string | null; stock: number; threshold: number;
  level: string; isDemo: boolean;
}
interface Movement {
  id: string; type: string; quantityDelta: number;
  stockBefore: number | null; stockAfter: number;
  referenceType: string; referenceId: string; reasonAr: string | null;
  actorRole: string | null; productNameAr: string; productNameEn?: string | null; variantSku: string;
  sellerId: string; createdAt: string;
}
interface Variant { id: string; sku: string; nameAr: string; nameEn?: string | null; stock: number }
interface Product {
  id: string; sku: string; nameAr: string; nameEn?: string | null; status: string;
  sellerId: string; archivedAt?: string | null; isDemo: boolean;
  variants: Variant[];
}

const newKey = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export default function AdminInventory(
  { say, canWrite = false, canBulk = false }: {
    say: (t: string, e?: boolean) => void;
    canWrite?: boolean;
    canBulk?: boolean;
  },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [sellerId, setSellerId] = useState('');
  const [busy, setBusy] = useState('');
  const [variantId, setVariantId] = useState('');
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [threshold, setThreshold] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkAction, setBulkAction] = useState<'hide' | 'archive' | 'restore'>('hide');

  const load = useCallback(async () => {
    try {
      const q = sellerId ? `?sellerId=${encodeURIComponent(sellerId)}` : '';
      const [a, m, p] = await Promise.all([
        api<{ data: Alert[] }>(`admin/inventory/alerts${q}`),
        api<{ data: Movement[] }>(`admin/inventory/movements${q}${q ? '&' : '?'}limit=30`),
        api<{ data: Product[] }>(`admin/products?archived=all${sellerId ? `&sellerId=${encodeURIComponent(sellerId)}` : ''}`)
          .catch(() => ({ data: [] as Product[] })),
      ]);
      setAlerts(a.data); setMovements(m.data); setProducts(p.data);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.inventory.could-not-load-inventory'), true);
    }
  }, [say, sellerId]);

  useEffect(() => { void load(); }, [load]);

  const sellers = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of alerts) map.set(a.sellerId, dataText(a.sellerNameAr, a.sellerNameEn));
    for (const p of products) if (!map.has(p.sellerId)) map.set(p.sellerId, p.sellerId);
    return [...map.entries()];
  }, [alerts, products]);

  const variants = useMemo(() => products.flatMap((p) =>
    p.variants.map((v) => ({ ...v, productNameAr: p.nameAr, productNameEn: p.nameEn }))), [products]);
  const currentVariant = variants.find((v) => v.id === variantId);

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    try {
      say(await fn());
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.inventory.operation-failed'), true);
    } finally { setBusy(''); }
  }

  const adjust = () => {
    if (!currentVariant) { say(tt('admin.inventory.choose-a-variant-first'), true); return; }
    const problem = validateAdminStockAdjust(delta, reason, currentVariant.stock);
    if (problem) { say(problem, true); return; }
    void run('adjust', async () => {
      const r = await api<{ data: { stockAfter: number } }>(
        `admin/inventory/variants/${variantId}/adjust`,
        {
          method: 'POST',
          body: JSON.stringify({
            delta: Number(delta), reasonAr: reason.trim(),
            idempotencyKey: newKey('admin-adjust'),
          }),
        });
      setDelta(''); setReason('');
      return tt('admin.inventory.admin-adjusted-stock-of-to-with-an-audited', { v0: String(currentVariant.sku), v1: String(r.data.stockAfter) });
    });
  };

  const saveThreshold = () => {
    if (!currentVariant) { say(tt('admin.inventory.choose-a-variant-first'), true); return; }
    const parsed = threshold.trim() === '' ? null : Number(threshold);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 0)) {
      say(tt('admin.inventory.alert-threshold-must-be-a-non-negative-integer'), true);
      return;
    }
    void run('threshold', async () => {
      await api(`admin/inventory/variants/${variantId}/threshold`, {
        method: 'PATCH', body: JSON.stringify({ lowStockThreshold: parsed }),
      });
      return tt('admin.inventory.alert-threshold-for-saved', { v0: String(currentVariant.sku) });
    });
  };

  const bulk = () => {
    if (selected.size === 0) { say(tt('admin.inventory.select-at-least-one-product'), true); return; }
    void run('bulk', async () => {
      const r = await api<{ data: { doneCount: number; skippedCount: number } }>(
        'admin/products/bulk',
        {
          method: 'POST',
          body: JSON.stringify({
            action: bulkAction, productIds: [...selected],
            reasonAr: 'عملية جماعية من لوحة الإدارة',
            idempotencyKey: newKey('admin-bulk'),
          }),
        });
      setSelected(new Set());
      return tt('admin.inventory.bulk-operation-done-skipped', { v0: String(r.data.doneCount), v1: String(r.data.skippedCount) });
    });
  };

  const doExport = async () => {
    try {
      const q = sellerId ? `?sellerId=${encodeURIComponent(sellerId)}` : '';
      const r = await fetch(`/api/admin/catalog/export${q}`);
      if (!r.ok) throw new Error(tt('admin.inventory.could-not-export'));
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'yemen-market-products.csv';
      a.click();
      URL.revokeObjectURL(url);
      say(tt('admin.inventory.catalog-exported-as-csv-safe-from-formula-injection'));
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.inventory.could-not-export'), true);
    }
  };

  return (
    <div className="panel">
      <div className="panelHead">
        <h3>{tt('admin.inventory.seller-inventory-alerts')}</h3>
        <span className="muted small">
          {tt('admin.inventory.internal-alerts-only-when-the-level-changes-no')}{!canWrite && tt('admin.inventory.your-account-is-read-only-in-this-section')}
        </span>
      </div>
      <div className="filters">
        <select value={sellerId} onChange={(e) => setSellerId(e.target.value)}
          aria-label={tt('admin.inventory.seller-filter')}>
          <option value="">{tt('admin.inventory.all-sellers')}</option>
          {sellers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <button type="button" className="btn" onClick={() => void load()}>{tt('admin.inventory.refresh')}</button>
        <button type="button" className="btn" onClick={() => void doExport()}>
          {tt('admin.inventory.export-csv')}</button>
      </div>

      <h4>{tt('admin.inventory.low-and-out-now')}{alerts.length})</h4>
      {alerts.length === 0
        ? <p className="muted">{tt('admin.inventory.no-low-or-out-variant-in-this-scope')}</p>
        : (
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.inventory.keyboard-horizontally-scrollable-table')}><table>
            <thead><tr>
              <th scope="col">{tt('admin.inventory.product')}</th><th scope="col">{tt('admin.inventory.variant')}</th><th scope="col">{tt('admin.inventory.seller')}</th>
              <th scope="col">{tt('admin.inventory.stock')}</th><th scope="col">{tt('admin.inventory.threshold')}</th><th scope="col">{tt('admin.inventory.level')}</th>
            </tr></thead>
            <tbody>
              {alerts.map((a) => (
                <tr key={a.variantId}>
                  <td>{dataText(a.productNameAr, a.productNameEn)}{a.isDemo ? tt('admin.inventory.demo') : ''}</td>
                  <td>{dataText(a.variantNameAr, a.variantNameEn)} ({a.variantSku})</td>
                  <td>{dataText(a.sellerNameAr, a.sellerNameEn)}</td>
                  <td>{a.stock}</td><td>{a.threshold}</td>
                  <td><span className="tag">{STOCK_LEVEL_LABEL[a.level] ?? a.level}</span></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}

      {canWrite && (
        <>
          <h4>{tt('admin.inventory.audited-admin-stock-adjustment-variant-threshold')}</h4>
          <div className="filters">
            <select value={variantId} onChange={(e) => setVariantId(e.target.value)}
              aria-label={tt('admin.inventory.variant-2')}>
              <option value="">{tt('admin.inventory.choose-a-variant')}</option>
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {dataText(v.productNameAr, v.productNameEn)} — {dataText(v.nameAr, v.nameEn)} ({v.sku}{tt('admin.inventory.stock-2')}{v.stock}
                </option>
              ))}
            </select>
            <input inputMode="numeric" value={delta} placeholder={tt('admin.inventory.adjustment-amount')}
              onChange={(e) => setDelta(e.target.value)} aria-label={tt('admin.inventory.adjustment-amount-2')} />
            <input value={reason} placeholder={tt('admin.inventory.adjustment-reason-in-arabic-required')}
              onChange={(e) => setReason(e.target.value)} aria-label={tt('admin.inventory.adjustment-reason')} />
            <button type="button" className="btn" disabled={!!busy} onClick={adjust}>
              {tt('admin.inventory.execute-adjustment')}</button>
            <input inputMode="numeric" value={threshold}
              placeholder={tt('admin.inventory.variant-threshold-empty-inherit')}
              onChange={(e) => setThreshold(e.target.value)} aria-label={tt('admin.inventory.variant-threshold')} />
            <button type="button" className="btn" disabled={!!busy} onClick={saveThreshold}>
              {tt('admin.inventory.save-threshold')}</button>
          </div>
        </>
      )}

      {canBulk && products.length > 0 && (
        <>
          <h4>{tt('admin.inventory.bulk-hide-archive-restore')}</h4>
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.inventory.keyboard-horizontally-scrollable-table')}><table>
            <thead><tr><th scope="col"></th><th scope="col">{tt('admin.inventory.product')}</th><th scope="col">{tt('admin.inventory.status')}</th><th scope="col">{tt('admin.inventory.seller')}</th></tr></thead>
            <tbody>
              {products.slice(0, 100).map((p) => (
                <tr key={p.id}>
                  <td><input type="checkbox" checked={selected.has(p.id)}
                    onChange={(e) => setSelected((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(p.id); else next.delete(p.id);
                      return next;
                    })} /></td>
                  <td>{dataText(p.nameAr, p.nameEn)} ({p.sku}){p.isDemo ? tt('admin.inventory.demo') : ''}</td>
                  <td>{p.status}{p.archivedAt ? tt('admin.inventory.archived') : ''}</td>
                  <td>{p.sellerId}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <div className="filters">
            <select value={bulkAction}
              onChange={(e) => setBulkAction(e.target.value as typeof bulkAction)}
              aria-label={tt('admin.inventory.bulk-action')}>
              <option value="hide">{tt('admin.inventory.bulk-hide-draft')}</option>
              <option value="archive">{tt('admin.inventory.bulk-archive')}</option>
              <option value="restore">{tt('admin.inventory.bulk-restore')}</option>
            </select>
            <button type="button" className="btn" disabled={!!busy} onClick={bulk}>
              {tt('admin.inventory.run-on-selected')}{selected.size})
            </button>
          </div>
        </>
      )}

      <h4>{tt('admin.inventory.latest-audited-stock-movements')}</h4>
      {movements.length === 0
        ? <p className="muted">{tt('admin.inventory.no-movements-in-this-scope')}</p>
        : (
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.inventory.keyboard-horizontally-scrollable-table')}><table>
            <thead><tr>
              <th scope="col">{tt('admin.inventory.type')}</th><th scope="col">{tt('admin.inventory.product-variant')}</th><th scope="col">{tt('admin.inventory.before-after')}</th>
              <th scope="col">{tt('admin.inventory.reference')}</th><th scope="col">{tt('admin.inventory.reason-actor')}</th><th scope="col">{tt('admin.inventory.time')}</th>
            </tr></thead>
            <tbody>
              {movements.map((m) => (
                <tr key={m.id}>
                  <td>{STOCK_MOVEMENT_LABEL[m.type] ?? m.type}</td>
                  <td>{dataText(m.productNameAr, m.productNameEn)} ({m.variantSku})</td>
                  <td>{m.stockBefore ?? '—'} ← {m.stockAfter}
                    ({m.quantityDelta > 0 ? '+' : ''}{m.quantityDelta})</td>
                  <td>{m.referenceType}:{m.referenceId}</td>
                  <td>{m.reasonAr ?? '—'}{m.actorRole ? ` — ${m.actorRole}` : ''}</td>
                  <td>{dateTime(m.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
    </div>
  );
}
