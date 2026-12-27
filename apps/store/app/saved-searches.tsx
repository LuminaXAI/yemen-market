'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildSavedSearchBody, yer,
  type Category, type District, type Governorate,
  type SavedSearchForm, type SavedSearchItem,
  type SavedSearchesOverview,
} from '@/lib/logic';
import { useLanguage } from './language-client';

/**
 * الدفعة 67: قسم «بحوثي المحفوظة» — حفظ بحث/فلاتر وتعديلها
 * وتفعيل/إيقاف تنبيهها وحذفها، عبر BFF المتجر والفرض خادمياً.
 * التنبيه داخلي عند أول نشر مطابق وحده وبلا أثر رجعي.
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

const EMPTY_FORM: SavedSearchForm = {
  name: '', query: '', categoryId: '', governorateCode: '',
  districtCode: '', minPriceYer: '', maxPriceYer: '',
  minRating: '', inStockOnly: false,
};

function summary(item: SavedSearchItem): string {
  const parts: string[] = [];
  if (item.query) parts.push(`«${item.query}»`);
  if (item.categoryNameAr) {
    parts.push(dataText(item.categoryNameAr, item.categoryNameEn));
  }
  if (item.governorateNameAr) {
    parts.push(dataText(item.governorateNameAr, item.governorateNameEn));
  }
  if (item.districtNameAr) {
    parts.push(dataText(item.districtNameAr, item.districtNameEn));
  }
  if (item.minPriceYer !== null || item.maxPriceYer !== null) {
    parts.push(tt('store.savedSearches.priceRange', {
      v0: item.minPriceYer !== null ? yer(item.minPriceYer) : '0',
      v1: item.maxPriceYer !== null
        ? yer(item.maxPriceYer) : tt('store.savedSearches.noLimit'),
    }));
  }
  if (item.minRating !== null) {
    parts.push(tt('store.savedSearches.ratingFrom',
      { v0: String(item.minRating) }));
  }
  if (item.inStockOnly) parts.push(tt('store.savedSearches.inStockOnly'));
  return parts.length ? parts.join(' · ')
    : tt('store.savedSearches.anyProduct');
}

export default function SavedSearchesView(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage();
  const [data, setData] = useState<SavedSearchesOverview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<SavedSearchForm>(EMPTY_FORM);
  const [editingId, setEditingId] = useState('');
  const [duplicateName, setDuplicateName] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState<Category[]>([]);
  const [governorates, setGovernorates] = useState<Governorate[]>([]);
  const [districts, setDistricts] = useState<District[]>([]);

  const load = useCallback(async () => {
    setError('');
    try {
      const r = await api<{ data: SavedSearchesOverview }>(
        'customer/saved-searches');
      setData(r.data);
    } catch (e) {
      setError(e instanceof Error
        ? e.message : tt('store.savedSearches.loadFailed'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    api<{ data: Category[] }>('catalog/categories')
      .then((r) => setCategories(r.data)).catch(() => undefined);
    api<{ data: Governorate[] }>('regions/governorates')
      .then((r) => setGovernorates(r.data)).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!form.governorateCode) {
      setDistricts([]);
      return;
    }
    api<{ data: District[] }>(
      `regions/governorates/${encodeURIComponent(form.governorateCode)}/districts`)
      .then((r) => setDistricts(r.data)).catch(() => setDistricts([]));
  }, [form.governorateCode]);

  const act = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      showToast(ok);
      await load();
    } catch (e) {
      showToast(e instanceof Error
        ? e.message : tt('store.savedSearches.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => act(async () => {
    const body = JSON.stringify(buildSavedSearchBody(form));
    if (editingId) {
      await api(`customer/saved-searches/${encodeURIComponent(editingId)}`,
        { method: 'PATCH', body });
    } else {
      await api('customer/saved-searches', { method: 'POST', body });
    }
    setForm(EMPTY_FORM);
    setEditingId('');
  }, tt(editingId
    ? 'store.savedSearches.updated' : 'store.savedSearches.created'));

  const edit = (item: SavedSearchItem) => {
    setEditingId(item.id);
    setForm({
      name: item.name,
      query: item.query,
      categoryId: item.categoryId ?? '',
      governorateCode: item.governorateCode ?? '',
      districtCode: item.districtCode ?? '',
      minPriceYer: item.minPriceYer !== null
        ? String(item.minPriceYer) : '',
      maxPriceYer: item.maxPriceYer !== null
        ? String(item.maxPriceYer) : '',
      minRating: item.minRating !== null ? String(item.minRating) : '',
      inStockOnly: item.inStockOnly,
    });
  };

  if (!data && !error) {
    return (
      <div className="state" role="status" aria-busy="true">
        <p>{tt('store.savedSearches.loading')}</p>
      </div>
    );
  }
  const set = (patch: Partial<SavedSearchForm>) =>
    setForm((f) => ({ ...f, ...patch }));
  return (
    <section className="panel" aria-labelledby="saved-searches-title">
      <h2 id="saved-searches-title">{tt('store.savedSearches.title')}</h2>
      <p className="seller">{tt('store.savedSearches.subtitle')}</p>
      {data && (
        <p className="seller">
          {tt('store.savedSearches.limit', {
            v0: String(data.max),
            v1: String(data.limits.nameMaxLength),
            v2: String(data.limits.queryMaxLength),
          })}
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <form
        className="filters"
        aria-label={tt('store.savedSearches.title')}
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <label>
          {tt('store.savedSearches.name')}
          <input
            required maxLength={60} value={form.name}
            placeholder={tt('store.savedSearches.namePlaceholder')}
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <label>
          {tt('store.savedSearches.query')}
          <input
            maxLength={100} value={form.query}
            placeholder={tt('store.savedSearches.queryPlaceholder')}
            onChange={(e) => set({ query: e.target.value })}
          />
        </label>
        <label>
          {tt('store.savedSearches.category')}
          <select
            value={form.categoryId}
            onChange={(e) => set({ categoryId: e.target.value })}
          >
            <option value="">{tt('store.savedSearches.allCategories')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {dataText(c.nameAr, c.nameEn)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tt('store.savedSearches.governorate')}
          <select
            value={form.governorateCode}
            onChange={(e) => set({
              governorateCode: e.target.value, districtCode: '',
            })}
          >
            <option value="">
              {tt('store.savedSearches.allGovernorates')}
            </option>
            {governorates.map((g) => (
              <option key={g.code} value={g.code}>
                {dataText(g.nameAr, g.nameEn)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tt('store.savedSearches.district')}
          <select
            value={form.districtCode}
            disabled={!form.governorateCode}
            onChange={(e) => set({ districtCode: e.target.value })}
          >
            <option value="">
              {form.governorateCode
                ? tt('store.savedSearches.allDistricts')
                : tt('store.savedSearches.chooseGovernorateFirst')}
            </option>
            {districts.map((d) => (
              <option key={d.code} value={d.code}>
                {dataText(d.nameAr, d.nameEn)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tt('store.savedSearches.minPrice')}
          <input
            inputMode="numeric" type="number" min="0"
            value={form.minPriceYer}
            placeholder="0"
            onChange={(e) => set({ minPriceYer: e.target.value })}
          />
        </label>
        <label>
          {tt('store.savedSearches.maxPrice')}
          <input
            inputMode="numeric" type="number" min="0"
            value={form.maxPriceYer}
            placeholder={tt('store.savedSearches.noLimit')}
            onChange={(e) => set({ maxPriceYer: e.target.value })}
          />
        </label>
        <label>
          {tt('store.savedSearches.minRating')}
          <select
            value={form.minRating}
            onChange={(e) => set({ minRating: e.target.value })}
          >
            <option value="">{tt('store.savedSearches.anyRating')}</option>
            {['3', '4', '4.5'].map((v) => (
              <option key={v} value={v}>
                {tt('store.savedSearches.ratingFrom', { v0: v })}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox" checked={form.inStockOnly}
            onChange={(e) => set({ inStockOnly: e.target.checked })}
          />
          {' '}{tt('store.savedSearches.inStockOnly')}
        </label>
        <div className="card-actions">
          <button className="btn" disabled={busy || !form.name.trim()}>
            {tt(editingId
              ? 'store.savedSearches.saveChanges'
              : 'store.savedSearches.create')}
          </button>
          {editingId && (
            <button
              type="button" className="btn btn-ghost" disabled={busy}
              onClick={() => { setEditingId(''); setForm(EMPTY_FORM); }}
            >
              {tt('store.savedSearches.cancelEdit')}
            </button>
          )}
        </div>
      </form>
      {data && data.items.length === 0 && (
        <div className="state"><div className="big">🔎</div>
          <p>{tt('store.savedSearches.empty')}</p></div>
      )}
      {data && data.items.length > 0 && (
        <>
        <p className="seller">{tt('store.savedSearches.setAllNote')}</p>
        <p className="seller">{tt('store.savedSearches.deleteAllNote')}</p>
        <div className="row" style={{ marginBottom: 12 }}>
          <button
            className="btn btn-sm" disabled={busy}
            onClick={() => void act(async () => {
              await api('customer/saved-searches', {
                method: 'PATCH',
                body: JSON.stringify({ isActive: true }),
              });
            }, tt('store.savedSearches.activatedAll'))}
          >
            {tt('store.savedSearches.activateAll')}
          </button>
          <button
            className="btn btn-ghost btn-sm" disabled={busy}
            onClick={() => void act(async () => {
              await api('customer/saved-searches', {
                method: 'PATCH',
                body: JSON.stringify({ isActive: false }),
              });
            }, tt('store.savedSearches.deactivatedAll'))}
          >
            {tt('store.savedSearches.deactivateAll')}
          </button>
          <button
            className="btn btn-ghost btn-sm" disabled={busy}
            onClick={() => {
              if (!window.confirm(
                tt('store.savedSearches.deleteAllConfirm'))) return;
              void act(async () => {
                await api('customer/saved-searches', {
                  method: 'DELETE',
                });
              }, tt('store.savedSearches.deletedAll'));
            }}
          >
            {tt('store.savedSearches.deleteAll')}
          </button>
        </div>
        <div className="grid">
          {data.items.map((item) => (
            <article className="card" key={item.id}>
              <h3>{item.name}</h3>
              <span className="seller">{summary(item)}</span>
              <span className={item.isActive ? 'stock-ok' : 'stock-out'}>
                {tt(item.isActive
                  ? 'store.savedSearches.active'
                  : 'store.savedSearches.paused')}
              </span>
              <span className="seller">
                {tt('store.savedSearches.alertCount',
                  { v0: String(item.alertCount) })}
              </span>
              <div className="card-actions">
                <button
                  className="btn btn-ghost btn-sm" disabled={busy}
                  onClick={() => edit(item)}
                >
                  {tt('store.savedSearches.edit')}
                </button>
                <button
                  className="btn btn-ghost btn-sm" disabled={busy}
                  aria-pressed={item.isActive}
                  onClick={() => void act(async () => {
                    await api(
                      `customer/saved-searches/${encodeURIComponent(item.id)}`,
                      {
                        method: 'PATCH',
                        body: JSON.stringify({ isActive: !item.isActive }),
                      });
                  }, tt(item.isActive
                    ? 'store.savedSearches.deactivated'
                    : 'store.savedSearches.activated'))}
                >
                  {tt(item.isActive
                    ? 'store.savedSearches.deactivate'
                    : 'store.savedSearches.activate')}
                </button>
                <button
                  className="btn btn-ghost btn-sm" disabled={busy}
                  onClick={() => {
                    if (!window.confirm(tt(
                      'store.savedSearches.deleteConfirm',
                      { v0: item.name }))) return;
                    void act(async () => {
                      await api(
                        `customer/saved-searches/${encodeURIComponent(item.id)}`,
                        { method: 'DELETE' });
                      if (editingId === item.id) {
                        setEditingId('');
                        setForm(EMPTY_FORM);
                      }
                    }, tt('store.savedSearches.deleted'));
                  }}
                >
                  {tt('store.savedSearches.delete')}
                </button>
              </div>
              <div className="card-actions">
                <input aria-label={tt('store.savedSearches.duplicateName')}
                  placeholder={tt('store.savedSearches.duplicateName')}
                  value={duplicateName[item.id] ?? ''}
                  onChange={(e) => setDuplicateName({
                    ...duplicateName, [item.id]: e.target.value,
                  })} />
                <button
                  className="btn btn-ghost btn-sm" disabled={busy}
                  title={tt('store.savedSearches.duplicateNote')}
                  onClick={() => {
                    const name = (duplicateName[item.id] ?? '').trim();
                    if (!name) {
                      showToast(tt('store.savedSearches.duplicateNameRequired'), true);
                      return;
                    }
                    if (!window.confirm(tt('store.savedSearches.duplicateConfirm'))) return;
                    void act(async () => {
                      await api(
                        `customer/saved-searches/${item.id}/duplicate`,
                        { method: 'POST', body: JSON.stringify({ name }) });
                      setDuplicateName({ ...duplicateName, [item.id]: '' });
                    }, tt('store.savedSearches.duplicatedDone'));
                  }}
                >
                  {tt('store.savedSearches.duplicate')}
                </button>
                <span className="seller">{tt('store.savedSearches.duplicateNote')}</span>
              </div>
            </article>
          ))}
        </div>
        </>
      )}
    </section>
  );
}
