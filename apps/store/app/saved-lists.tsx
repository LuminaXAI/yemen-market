'use client';
import { tt, dataText, formatDateTime, getCurrentLanguage } from '@/lib/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiErrorMessage, closureNoticeText, savedListAddStatusLabel,
  savedListDisplayName, savedListReasonLabel, savedListShareStatusLabel,
  savedListStatusLabel, yer,
  type SavedListAddToCartResult, type SavedListDetail,
  type SavedListShareLinkIssued, type SavedListShareLinksOverview,
  type SavedListsOverview,
} from '@/lib/logic';
import { useLanguage } from './language-client';

/**
 * الدفعة 59: قوائم تسوق العميل المحفوظة والحفظ لاحقاً — إنشاء/
 * تسمية/حذف، أسطر بالحالة والسعر المتغير والمخزون والإغلاق
 * الحاليين، إضافة للسلة سطراً أو كل القائمة (إبقاء افتراضياً
 * أو نقل صريح) ونتائج صريحة لكل سطر. عبر BFF المتجر
 * (customer/* مسموح أصلاً)، والفرض والعزل خادمياً في API.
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

export default function SavedListsView(
  { showToast, goCart }: {
    showToast: (m: string, e?: boolean) => void;
    goCart: () => void;
  },
) {
  useLanguage();
  const [overview, setOverview] = useState<SavedListsOverview | null>(null);
  const [details, setDetails] = useState<Record<string, SavedListDetail>>({});
  const [newName, setNewName] = useState('');
  const [renameDraft, setRenameDraft] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, SavedListAddToCartResult>>({});
  const [busy, setBusy] = useState(false);
  const [shareLinks, setShareLinks] = useState<Record<string, SavedListShareLinksOverview>>({});
  const [shareDays, setShareDays] = useState<Record<string, string>>({});
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({});
  const [mergeDelete, setMergeDelete] = useState<Record<string, boolean>>({});
  // رابط خام يظهر مرة واحدة فقط في ذاكرة الشاشة، لا يُحفظ ولا يُعاد عرضه.
  const [issuedUrl, setIssuedUrl] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const addKeys = useRef<Record<string, string>>({});

  const load = useCallback(async () => {
    setError('');
    try {
      const r = await api<{ data: SavedListsOverview }>('customer/saved-lists');
      setOverview(r.data);
      const loaded = await Promise.all(r.data.lists.map(async (list) => {
        const d = await api<{ data: SavedListDetail }>(
          `customer/saved-lists/${encodeURIComponent(list.id)}`,
        );
        return [list.id, d.data] as const;
      }));
      setDetails(Object.fromEntries(loaded));
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.savedLists.loadFailed'));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function run(action: () => Promise<void>, okMessage?: string) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      if (okMessage) showToast(okMessage);
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('store.savedLists.failed'), true);
    } finally { setBusy(false); }
  }

  const create = () => run(async () => {
    if (!newName.trim()) return;
    await api('customer/saved-lists', {
      method: 'POST', body: JSON.stringify({ name: newName.trim() }),
    });
    setNewName('');
    await load();
  }, tt('store.savedLists.created'));

  const rename = (list: SavedListDetail) => run(async () => {
    const name = (renameDraft[list.id] ?? '').trim();
    if (!name) return;
    await api(`customer/saved-lists/${encodeURIComponent(list.id)}`, {
      method: 'PATCH', body: JSON.stringify({ name }),
    });
    await load();
  }, tt('store.savedLists.renamed'));

  const removeList = (list: SavedListDetail) => {
    if (!window.confirm(tt('store.savedLists.deleteConfirm', {
      v0: savedListDisplayName(list),
    }))) return;
    void run(async () => {
      await api(`customer/saved-lists/${encodeURIComponent(list.id)}`, {
        method: 'DELETE',
      });
      await load();
    }, tt('store.savedLists.deleted'));
  };

  // الدفعة 107: حذف كل القوائم غير الافتراضية بتأكيد.
  const removeAllLists = () => {
    if (!window.confirm(tt('store.savedLists.deleteAllConfirm'))) return;
    void run(async () => {
      await api('customer/saved-lists', { method: 'DELETE' });
      await load();
    }, tt('store.savedLists.deletedAll'));
  };

  // الدفعة 84: نسخ القائمة كاملة بمفتاح عدم تكرار لكل نقرة.
  const duplicateList = (list: SavedListDetail) => run(async () => {
    await api(
      `customer/saved-lists/${encodeURIComponent(list.id)}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey:
            `duplicate-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        }),
      });
    await load();
  }, tt('store.savedLists.duplicated'));

  // الدفعة 87: دمج القائمة كاملة في قائمة أخرى بمفتاح لكل نقرة.
  const mergeList = (list: SavedListDetail) => {
    const targetListId = mergeTargets[list.id];
    if (!targetListId) return;
    void run(async () => {
      await api(
        `customer/saved-lists/${encodeURIComponent(list.id)}/merge`, {
          method: 'POST',
          body: JSON.stringify({
            targetListId,
            deleteSource: mergeDelete[list.id] === true,
            idempotencyKey:
              `merge-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          }),
        });
      await load();
    }, tt('store.savedLists.merged'));
  };

  // الدفعة 89: نسخ المفضلة كلها إلى هذه القائمة بمفتاح لكل نقرة.
  const copyFavorites = (list: SavedListDetail) => run(async () => {
    await api('customer/favorites/copy-to-saved-list', {
      method: 'POST',
      body: JSON.stringify({
        targetListId: list.id,
        idempotencyKey:
          `favcopy-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      }),
    });
    await load();
  }, tt('store.savedLists.favoritesCopied'));

  // الدفعة 114: نسخ هذه القائمة كاملة إلى المفضلة بمفتاح لكل نقرة.
  const copyToFavorites = (list: SavedListDetail) => run(async () => {
    await api(
      `customer/saved-lists/${encodeURIComponent(list.id)}/copy-to-favorites`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey:
            `listfav-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        }),
      });
    await load();
  }, tt('store.savedLists.copiedToFavorites'));

  // الدفعة 128: نسخ هذه القائمة كاملة إلى المقارنة بمفتاح لكل نقرة.
  const copyToCompare = (list: SavedListDetail) => run(async () => {
    await api(
      `customer/saved-lists/${encodeURIComponent(list.id)}/copy-to-compare`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey:
            `listcompare-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        }),
      });
    await load();
  }, tt('store.savedLists.copiedToCompare'));

  // الدفعة 95: نسخ السلة كلها إلى هذه القائمة بمفتاح لكل نقرة.
  const copyCart = (list: SavedListDetail) => run(async () => {
    await api('customer/cart/copy-to-saved-list', {
      method: 'POST',
      body: JSON.stringify({
        targetListId: list.id,
        idempotencyKey:
          `cartcopy-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      }),
    });
    await load();
  }, tt('store.savedLists.cartCopied'));

  // الدفعة 98: نسخ المقارنة كلها إلى هذه القائمة بمفتاح لكل نقرة.
  const copyCompare = (list: SavedListDetail) => run(async () => {
    await api('customer/compare/copy-to-saved-list', {
      method: 'POST',
      body: JSON.stringify({
        targetListId: list.id,
        idempotencyKey:
          `comparecopy-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      }),
    });
    await load();
  }, tt('store.savedLists.compareCopied'));

  // الدفعة 109: نسخ شاهدته مؤخراً كله إلى هذه القائمة بمفتاح لكل نقرة.
  const copyRecentlyViewed = (list: SavedListDetail) => run(async () => {
    await api('customer/recently-viewed/copy-to-saved-list', {
      method: 'POST',
      body: JSON.stringify({
        targetListId: list.id,
        idempotencyKey:
          `viewedcopy-${list.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      }),
    });
    await load();
  }, tt('store.savedLists.recentlyViewedCopied'));

  // الدفعة 110: إلغاء كل روابط مشاركة قوائمي بتأكيد، والقوائم باقية.
  const revokeAllShareLinks = () => {
    if (!window.confirm(tt('store.savedLists.revokeAllShareLinksConfirm'))) return;
    void run(async () => {
      await api('customer/saved-lists/share-links/revoke-all', {
        method: 'POST', body: JSON.stringify({}),
      });
      setShareLinks({});
      setIssuedUrl({});
      await load();
    }, tt('store.savedLists.shareLinksRevokedAll'));
  };

  const setQuantity = (list: SavedListDetail, productId: string, variantId: string, quantity: number) =>
    run(async () => {
      const r = await api<{ data: SavedListDetail }>(
        `customer/saved-lists/${encodeURIComponent(list.id)}/items/${encodeURIComponent(productId)}/${encodeURIComponent(variantId)}`,
        { method: 'PATCH', body: JSON.stringify({ quantity }) },
      );
      setDetails((prev) => ({ ...prev, [list.id]: r.data }));
    });

  const removeLine = (list: SavedListDetail, productId: string, variantId: string) =>
    run(async () => {
      const r = await api<{ data: SavedListDetail }>(
        `customer/saved-lists/${encodeURIComponent(list.id)}/items/${encodeURIComponent(productId)}/${encodeURIComponent(variantId)}`,
        { method: 'DELETE' },
      );
      setDetails((prev) => ({ ...prev, [list.id]: r.data }));
      await load();
    }, tt('store.savedLists.lineRemoved'));

  const moveLine = (
    list: SavedListDetail, productId: string, variantId: string,
    targetListId: string, mode: 'move' | 'copy',
  ) => {
    if (!targetListId) return;
    void run(async () => {
      await api(
        `customer/saved-lists/${encodeURIComponent(list.id)}/items/${encodeURIComponent(productId)}/${encodeURIComponent(variantId)}/move`,
        { method: 'POST', body: JSON.stringify({ targetListId, mode }) },
      );
      await load();
    }, tt(mode === 'move' ? 'store.savedLists.moved' : 'store.savedLists.copied'));
  };

  const addToCart = (
    list: SavedListDetail, mode: 'keep' | 'move',
    line?: { productId: string; variantId: string },
  ) => {
    if (mode === 'move' && !line && !window.confirm(
      tt('store.savedLists.moveConfirm', { v0: savedListDisplayName(list) }),
    )) return;
    const keyScope = `${list.id}:${mode}:${line ? `${line.productId}:${line.variantId}` : 'all'}`;
    if (!addKeys.current[keyScope]) {
      addKeys.current[keyScope] =
        `saved-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    void run(async () => {
      const r = await api<{ data: SavedListAddToCartResult }>(
        `customer/saved-lists/${encodeURIComponent(list.id)}/add-to-cart`,
        {
          method: 'POST',
          body: JSON.stringify({
            mode,
            ...(line ? { items: [line] } : {}),
            idempotencyKey: addKeys.current[keyScope],
          }),
        },
      );
      delete addKeys.current[keyScope];
      setResults((prev) => ({ ...prev, [list.id]: r.data }));
      setDetails((prev) => ({ ...prev, [list.id]: r.data.list }));
      showToast(tt('store.savedLists.summary', {
        v0: String(r.data.summary.addedUnits),
        v1: String(r.data.summary.requestedUnits),
        v2: String(r.data.summary.addedLines),
        v3: String(r.data.summary.partialLines),
        v4: String(r.data.summary.skippedLines),
      }));
      await load();
    });
  };


  const loadShareLinks = (list: SavedListDetail) => run(async () => {
    const r = await api<{ data: SavedListShareLinksOverview }>(
      `customer/saved-lists/${encodeURIComponent(list.id)}/share-links`,
    );
    setShareLinks((prev) => ({ ...prev, [list.id]: r.data }));
  });

  const createShareLink = (list: SavedListDetail) => run(async () => {
    const days = Number(shareDays[list.id] ?? '7');
    const r = await api<{ data: SavedListShareLinkIssued }>(
      `customer/saved-lists/${encodeURIComponent(list.id)}/share-links`,
      { method: 'POST', body: JSON.stringify({ expiresInDays: days }) },
    );
    setShareLinks((prev) => ({ ...prev, [list.id]: r.data.links }));
    setIssuedUrl((prev) => ({
      ...prev,
      [list.id]: `${window.location.origin}${r.data.sharePath}`,
    }));
  }, tt('store.savedLists.share.createdOnce'));

  const revokeShareLink = (list: SavedListDetail, linkId: string) => {
    if (!window.confirm(tt('store.savedLists.share.revokeConfirm'))) return;
    void run(async () => {
      const r = await api<{ data: { links: SavedListShareLinksOverview } }>(
        `customer/saved-lists/${encodeURIComponent(list.id)}/share-links/${encodeURIComponent(linkId)}`,
        { method: 'DELETE' },
      );
      setShareLinks((prev) => ({ ...prev, [list.id]: r.data.links }));
      setIssuedUrl((prev) => {
        const next = { ...prev };
        delete next[list.id];
        return next;
      });
    }, tt('store.savedLists.share.revoked'));
  };

  const rotateShareLink = (list: SavedListDetail, linkId: string) => {
    if (!window.confirm(tt('store.savedLists.share.rotateConfirm'))) return;
    void run(async () => {
      const r = await api<{ data: SavedListShareLinkIssued }>(
        `customer/saved-lists/${encodeURIComponent(list.id)}/share-links/${encodeURIComponent(linkId)}/rotate`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      setShareLinks((prev) => ({ ...prev, [list.id]: r.data.links }));
      setIssuedUrl((prev) => ({
        ...prev,
        [list.id]: `${window.location.origin}${r.data.sharePath}`,
      }));
    }, tt('store.savedLists.share.rotated'));
  };

  const copyIssuedUrl = (list: SavedListDetail) => {
    const url = issuedUrl[list.id];
    if (!url) return;
    void navigator.clipboard?.writeText(url)
      .then(() => showToast(tt('store.savedLists.share.copied')))
      .catch(() => showToast(tt('store.savedLists.share.copyFailed'), true));
  };

  if (!overview && !error) {
    return <div className="state" role="status"><p>{tt('store.savedLists.loading')}</p></div>;
  }

  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('store.savedLists.title')}</h2>
      <p className="seller">{tt('store.savedLists.subtitle')}</p>
      <p className="seller">{tt('store.savedLists.backInStockNote')}</p>
      <p className="seller">{tt('store.savedLists.priceDropNote')}</p>
      {overview && (
        <p className="seller">{tt('store.savedLists.limits', {
          v0: String(overview.limits.maxLists),
          v1: String(overview.limits.maxLinesPerList),
          v2: String(overview.limits.maxQuantityPerLine),
        })}</p>
      )}
      {error && <p className="stock-low" role="alert">⚠️ {error}</p>}
      <form
        className="row"
        onSubmit={(e) => { e.preventDefault(); void create(); }}
      >
        <label className="field" style={{ flex: 1 }}>
          {tt('store.savedLists.newName')}
          <input
            value={newName} maxLength={60}
            onChange={(e) => setNewName(e.target.value)}
          />
        </label>
        <button className="btn" type="submit" disabled={busy || !newName.trim()}>
          {tt('store.savedLists.create')}
        </button>
      </form>
      {overview && overview.lists.length > 0 && (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn btn-danger btn-sm" disabled={busy}
            title={tt('store.savedLists.revokeAllShareLinksNote')}
            onClick={revokeAllShareLinks}>
            {tt('store.savedLists.revokeAllShareLinks')}
          </button>
          <span className="seller">{tt('store.savedLists.revokeAllShareLinksNote')}</span>
          {overview.lists.some((l) => !l.isDefault) && (
            <>
              <button className="btn btn-danger btn-sm" disabled={busy}
                title={tt('store.savedLists.deleteAllNote')}
                onClick={removeAllLists}>
                {tt('store.savedLists.deleteAll')}
              </button>
              <span className="seller">{tt('store.savedLists.deleteAllNote')}</span>
            </>
          )}
        </div>
      )}
      {overview && overview.lists.length === 0 && (
        <div className="state"><div className="big">🧺</div>
          <p>{tt('store.savedLists.empty')}</p></div>
      )}
      {overview?.lists.map((summary) => {
        const list = details[summary.id];
        if (!list) return null;
        const result = results[list.id];
        const otherLists = overview.lists.filter((l) => l.id !== list.id);
        return (
          <article key={list.id} className="panel" style={{ marginTop: 16 }}>
            <div className="spread">
              <h3>{savedListDisplayName(list)}</h3>
              <span className="seller">{tt('store.savedLists.lineCount', {
                v0: String(list.lineCount), v1: String(list.totalQuantity),
              })}</span>
            </div>
            {list.isDefault
              ? <p className="seller">{tt('store.savedLists.defaultProtected')}</p>
              : (
                <div className="row">
                  <input
                    aria-label={tt('store.savedLists.rename')}
                    value={renameDraft[list.id] ?? list.name} maxLength={60}
                    onChange={(e) => setRenameDraft((prev) => ({
                      ...prev, [list.id]: e.target.value,
                    }))}
                  />
                  <button className="btn btn-ghost btn-sm" disabled={busy}
                    onClick={() => void rename(list)}>
                    {tt('store.savedLists.rename')}
                  </button>
                  <button className="btn btn-danger btn-sm" disabled={busy}
                    onClick={() => removeList(list)}>
                    {tt('store.savedLists.deleteList')}
                  </button>
                </div>
              )}

            <div className="row" style={{ marginTop: 12 }}>
              <a className="btn btn-ghost btn-sm"
                href={`/api/customer/saved-lists/${encodeURIComponent(list.id)}/export?format=csv&lang=${getCurrentLanguage()}`}>
                {tt('store.savedLists.exportCsv')}
              </a>
              <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
                href={`/api/customer/saved-lists/${encodeURIComponent(list.id)}/export?format=print&lang=${getCurrentLanguage()}`}>
                {tt('store.savedLists.exportPrint')}
              </a>
              <button className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => void duplicateList(list)}>
                {tt('store.savedLists.duplicateList')}
              </button>
              <span className="seller">{tt('store.savedLists.duplicateNote')}</span>
              <select
                aria-label={tt('store.savedLists.mergeTarget')}
                value={mergeTargets[list.id] ?? ''}
                onChange={(e) => setMergeTargets((prev) => ({
                  ...prev, [list.id]: e.target.value,
                }))}
              >
                <option value="">{tt('store.savedLists.mergeTarget')}</option>
                {(overview?.lists ?? [])
                  .filter((other) => other.id !== list.id)
                  .map((other) => (
                    <option key={other.id} value={other.id}>
                      {savedListDisplayName(other)}
                    </option>
                  ))}
              </select>
              <label className="seller">
                <input
                  type="checkbox"
                  disabled={list.isDefault}
                  checked={mergeDelete[list.id] === true}
                  onChange={(e) => setMergeDelete((prev) => ({
                    ...prev, [list.id]: e.target.checked,
                  }))}
                />{' '}
                {tt('store.savedLists.mergeDeleteSource')}
              </label>
              <button className="btn btn-ghost btn-sm"
                disabled={busy || !mergeTargets[list.id]}
                onClick={() => mergeList(list)}>
                {tt('store.savedLists.mergeList')}
              </button>
              <span className="seller">{tt('store.savedLists.mergeNote')}</span>
              <button className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => void copyFavorites(list)}>
                {tt('store.savedLists.copyFavorites')}
              </button>
              <span className="seller">{tt('store.savedLists.copyFavoritesNote')}</span>
              <button className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => void copyToFavorites(list)}>
                {tt('store.savedLists.copyToFavorites')}
              </button>
              <span className="seller">{tt('store.savedLists.copyToFavoritesNote')}</span>
              <button className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => void copyToCompare(list)}>
                {tt('store.savedLists.copyToCompare')}
              </button>
              <span className="seller">{tt('store.savedLists.copyToCompareNote')}</span>
              <button className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => void copyCart(list)}>
                {tt('store.savedLists.copyCart')}
              </button>
              <span className="seller">{tt('store.savedLists.copyCartNote')}</span>
              <button className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => void copyCompare(list)}>
                {tt('store.savedLists.copyCompare')}
              </button>
              <span className="seller">{tt('store.savedLists.copyCompareNote')}</span>
              <button className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => void copyRecentlyViewed(list)}>
                {tt('store.savedLists.copyRecentlyViewed')}
              </button>
              <span className="seller">{tt('store.savedLists.copyRecentlyViewedNote')}</span>
              <span className="seller">{tt('store.savedLists.exportNote')}</span>
            </div>
            <div className="panel" style={{ marginTop: 12 }}>
              <h4>{tt('store.savedLists.share.title')}</h4>
              <p className="seller">{tt('store.savedLists.share.note')}</p>
              <p className="seller">{tt('store.savedLists.share.statsNote')}</p>
              <div className="row">
                <label className="field">
                  {tt('store.savedLists.share.expiresInDays')}
                  <input
                    type="number" min={1} max={30} inputMode="numeric"
                    value={shareDays[list.id] ?? '7'}
                    onChange={(e) => setShareDays((prev) => ({
                      ...prev, [list.id]: e.target.value,
                    }))}
                  />
                </label>
                <button className="btn btn-sm" disabled={busy}
                  onClick={() => void createShareLink(list)}>
                  {tt('store.savedLists.share.create')}
                </button>
                {!shareLinks[list.id] && (
                  <button className="btn btn-ghost btn-sm" disabled={busy}
                    onClick={() => void loadShareLinks(list)}>
                    {tt('store.savedLists.share.load')}
                  </button>
                )}
              </div>
              {issuedUrl[list.id] && (
                <div role="status" style={{ marginTop: 10 }}>
                  <p className="stock-low">⚠️ {tt('store.savedLists.share.createdOnce')}</p>
                  <input
                    readOnly dir="ltr" value={issuedUrl[list.id]}
                    aria-label={tt('store.savedLists.share.copyLink')}
                    onFocus={(e) => e.target.select()}
                    style={{ width: '100%' }}
                  />
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn btn-sm" onClick={() => copyIssuedUrl(list)}>
                      {tt('store.savedLists.share.copyLink')}
                    </button>
                    <a
                      className="btn btn-ghost btn-sm"
                      href={`https://wa.me/?text=${encodeURIComponent(tt('store.savedLists.share.whatsappText', { v0: issuedUrl[list.id] }))}`}
                      target="_blank" rel="noreferrer"
                    >
                      {tt('store.savedLists.share.whatsapp')}
                    </a>
                    <button className="btn btn-ghost btn-sm"
                      onClick={() => setIssuedUrl((prev) => {
                        const next = { ...prev };
                        delete next[list.id];
                        return next;
                      })}>
                      {tt('store.savedLists.share.hide')}
                    </button>
                  </div>
                </div>
              )}
              {shareLinks[list.id] && (
                <div style={{ marginTop: 10 }}>
                  <p className="seller">{tt('store.savedLists.share.activeCount', {
                    v0: String(shareLinks[list.id].activeCount),
                    v1: String(shareLinks[list.id].limits.maxActiveLinks),
                  })}</p>
                  <p className="seller">{tt('store.savedLists.share.statsTotal', {
                    v0: String(shareLinks[list.id].stats.totalPreviews),
                    v1: String(shareLinks[list.id].stats.totalCopies),
                  })}</p>
                  {shareLinks[list.id].links.length === 0
                    ? <p className="seller">{tt('store.savedLists.share.none')}</p>
                    : shareLinks[list.id].links.map((link) => (
                      <div className="line" key={link.id}>
                        <div>
                          <b>{savedListShareStatusLabel(link.status)}</b>
                          <div className="seller">
                            {tt('store.savedLists.share.createdAt', { v0: formatDateTime(link.createdAt) })}
                            {' · '}{tt('store.savedLists.share.expiresAt', { v0: formatDateTime(link.expiresAt) })}
                            {link.revokedAt && (
                              <> {' · '}{tt('store.savedLists.share.revokedAt', { v0: formatDateTime(link.revokedAt) })}</>
                            )}
                          </div>
                          <div className="seller">
                            {tt('store.savedLists.share.linkStats', {
                              v0: String(link.previewCount),
                              v1: String(link.copyCount),
                            })}
                            {link.lastPreviewedAt && (
                              <> {' · '}{tt('store.savedLists.share.lastPreviewedAt', { v0: formatDateTime(link.lastPreviewedAt) })}</>
                            )}
                            {link.lastCopiedAt && (
                              <> {' · '}{tt('store.savedLists.share.lastCopiedAt', { v0: formatDateTime(link.lastCopiedAt) })}</>
                            )}
                          </div>
                        </div>
                        {link.status === 'active' && (
                          <div className="row">
                            <button className="btn btn-ghost btn-sm" disabled={busy}
                              onClick={() => rotateShareLink(list, link.id)}>
                              {tt('store.savedLists.share.rotate')}
                            </button>
                            <button className="btn btn-danger btn-sm" disabled={busy}
                              onClick={() => revokeShareLink(list, link.id)}>
                              {tt('store.savedLists.share.revoke')}
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                </div>
              )}
            </div>
            {list.items.length === 0
              ? <p className="seller">{tt('store.savedLists.noLines')}</p>
              : list.items.map((line) => (
                <div className="line" key={`${line.productId}-${line.variantId}`}>
                  <div>
                    <b>{dataText(line.productNameAr, line.productNameEn)}</b>
                    {dataText(line.variantNameAr, line.variantNameEn) && (
                      <span> — {dataText(line.variantNameAr, line.variantNameEn)}</span>
                    )}
                    <div className="seller">
                      {dataText(line.sellerNameAr, line.sellerNameEn)}
                      {' · '}{savedListStatusLabel(line.status)}
                      {line.reason && ` — ${savedListReasonLabel(line.reason)}`}
                    </div>
                    <div className="seller">
                      {tt('store.savedLists.wantedQuantity', { v0: String(line.quantity) })}
                      {line.currentUnitPriceYer !== null && (
                        <> {' · '}{tt('store.savedLists.currentPrice', {
                          v0: yer(line.currentUnitPriceYer),
                        })}</>
                      )}
                      {line.availableStock !== null && (
                        <> {' · '}{tt('store.savedLists.stock', {
                          v0: String(line.availableStock),
                        })}</>
                      )}
                    </div>
                    {line.priceChanged && line.currentUnitPriceYer !== null && (
                      <div className="stock-low">⚠️ {tt('store.savedLists.priceChanged', {
                        v0: yer(line.unitPriceAtAddYer),
                        v1: yer(line.currentUnitPriceYer),
                      })}</div>
                    )}
                    {line.sellerClosure && (
                      <div className="stock-low" role="status">
                        ⏸️ {closureNoticeText(line.sellerClosure)}
                      </div>
                    )}
                    {line.warnings
                      .filter((w) => w.code !== 'PRICE_CHANGED'
                        && !w.code.startsWith('SELLER_'))
                      .map((w) => (
                        <div key={w.code} className="stock-low">
                          ⚠️ {dataText(w.messageAr, w.messageEn)}
                        </div>
                      ))}
                  </div>
                  <div className="row">
                    <span className="qty">
                      <button aria-label={tt('store.product.decrease-quantity')}
                        disabled={busy || line.quantity <= 1}
                        onClick={() => void setQuantity(
                          list, line.productId, line.variantId, line.quantity - 1,
                        )}>−</button>
                      <b>{line.quantity}</b>
                      <button aria-label={tt('store.product.increase-quantity')}
                        disabled={busy || line.quantity >= 99}
                        onClick={() => void setQuantity(
                          list, line.productId, line.variantId, line.quantity + 1,
                        )}>+</button>
                    </span>
                    <button className="btn btn-sm" disabled={busy || !line.canAddToCart}
                      onClick={() => addToCart(list, 'keep', {
                        productId: line.productId, variantId: line.variantId,
                      })}>
                      {tt('store.savedLists.addLineToCart')}
                    </button>
                    {otherLists.length > 0 && (
                      <>
                        <select
                          aria-label={tt('store.savedLists.moveToList')}
                          defaultValue="" disabled={busy}
                          onChange={(e) => {
                            moveLine(list, line.productId, line.variantId, e.target.value, 'move');
                            e.target.value = '';
                          }}
                        >
                          <option value="">{tt('store.savedLists.moveToList')}</option>
                          {otherLists.map((l) => (
                            <option key={l.id} value={l.id}>
                              {savedListDisplayName(l)}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={tt('store.savedLists.copyToList')}
                          defaultValue="" disabled={busy}
                          onChange={(e) => {
                            moveLine(list, line.productId, line.variantId, e.target.value, 'copy');
                            e.target.value = '';
                          }}
                        >
                          <option value="">{tt('store.savedLists.copyToList')}</option>
                          {otherLists.map((l) => (
                            <option key={l.id} value={l.id}>
                              {savedListDisplayName(l)}
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                    <button className="btn btn-danger btn-sm" disabled={busy}
                      onClick={() => void removeLine(list, line.productId, line.variantId)}>
                      {tt('store.savedLists.removeLine')}
                    </button>
                  </div>
                </div>
              ))}
            {list.items.length > 0 && (
              <div className="row" style={{ marginTop: 12 }}>
                <button className="btn btn-sm" disabled={busy}
                  onClick={() => addToCart(list, 'keep')}>
                  {tt('store.savedLists.addAllKeep')}
                </button>
                <button className="btn btn-ghost btn-sm" disabled={busy}
                  onClick={() => addToCart(list, 'move')}>
                  {tt('store.savedLists.addAllMove')}
                </button>
              </div>
            )}
            {result && (
              <div style={{ marginTop: 14 }} role="status"
                aria-label={tt('store.savedLists.resultTitle')}>
                <b>{tt('store.savedLists.resultTitle')}</b>
                <p className="seller">{tt('store.savedLists.summary', {
                  v0: String(result.summary.addedUnits),
                  v1: String(result.summary.requestedUnits),
                  v2: String(result.summary.addedLines),
                  v3: String(result.summary.partialLines),
                  v4: String(result.summary.skippedLines),
                })}</p>
                {result.replayed && (
                  <p className="seller">{tt('store.savedLists.replayed')}</p>
                )}
                {result.items.map((item) => (
                  <div key={`${item.productId}-${item.variantId}`} className="seller">
                    <b>{dataText(item.productNameAr, item.productNameEn)}</b>
                    {' · '}<b>{savedListAddStatusLabel(item.status)}</b>
                    {' · '}{tt('store.savedLists.quantities', {
                      v0: String(item.addedQuantity),
                      v1: String(item.requestedQuantity),
                      v2: String(item.cartQuantityAfter),
                    })}
                    {item.reasons.length > 0 && (
                      <span> — {item.reasons.map(savedListReasonLabel).join('؛ ')}</span>
                    )}
                    {item.priceChanged && item.currentUnitPriceYer !== null && (
                      <span> — {tt('store.savedLists.priceChanged', {
                        v0: yer(item.previousUnitPriceYer),
                        v1: yer(item.currentUnitPriceYer),
                      })}</span>
                    )}
                    {item.sellerClosure && (
                      <span> — ⏸️ {closureNoticeText(item.sellerClosure)}</span>
                    )}
                    {item.removedFromListQuantity > 0 && (
                      <span> — {tt('store.savedLists.removedFromList', {
                        v0: String(item.removedFromListQuantity),
                      })}</span>
                    )}
                  </div>
                ))}
                <button className="btn btn-sm" onClick={goCart}>
                  {tt('store.savedLists.goToCart')}
                </button>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
