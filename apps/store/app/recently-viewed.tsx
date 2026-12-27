'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, yer,
  type RecentlyViewedItem, type RecentlyViewedOverview,
} from '@/lib/logic';
import { useLanguage } from './language-client';

/**
 * الدفعة 68: قسم «شاهدته مؤخراً» — قائمة خاصة بالعميل
 * المسجل، إيقاف تسجيل ومسح كلي وحذف عنصر، عبر BFF
 * المتجر والفرض خادمياً. غير المتاح بلقطة اسم فقط.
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

export default function RecentlyViewedView({
  showToast,
}: { showToast: (message: string) => void }) {
  useLanguage();
  const [data, setData] = useState<RecentlyViewedOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const b = await api<{ data: RecentlyViewedOverview }>(
        'customer/recently-viewed');
      setData(b.data);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const togglePaused = async () => {
    if (!data) return;
    try {
      await api('customer/recently-viewed/preference', {
        method: 'PATCH',
        body: JSON.stringify({ isPaused: !data.isPaused }),
      });
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    }
  };

  const clear = async () => {
    if (!window.confirm(tt('store.recentlyViewed.confirmClear'))) return;
    try {
      const b = await api<{ data: { cleared: number } }>(
        'customer/recently-viewed', { method: 'DELETE' });
      showToast(b.data.cleared > 0
        ? tt('store.recentlyViewed.cleared')
        : tt('store.recentlyViewed.alreadyEmpty'));
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    }
  };

  const remove = async (item: RecentlyViewedItem) => {
    try {
      await api(
        `customer/recently-viewed/${encodeURIComponent(item.productId)}`,
        { method: 'DELETE' });
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    }
  };

  // الدفعة 108: إضافة المشاهدات كلها إلى السلة بمفتاح لكل نقرة.
  const addAllToCart = async () => {
    try {
      await api('customer/recently-viewed/add-to-cart', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: `recently-viewed-add-${Date.now()}`,
        }),
      });
      showToast(tt('store.recentlyViewed.addedAllToCart'));
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    }
  };

  // الدفعة 109: نسخ المشاهدات كلها إلى قائمة محفوظة بمفتاح لكل نقرة.
  const copyAllToList = async () => {
    try {
      await api('customer/recently-viewed/copy-to-saved-list', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: `recently-viewed-copy-${Date.now()}`,
        }),
      });
      showToast(tt('store.recentlyViewed.copiedAllToList'));
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    }
  };

  // الدفعة 120: نسخ المشاهدات كلها إلى المفضلة بمفتاح لكل نقرة.
  const copyAllToFavorites = async () => {
    try {
      await api('customer/recently-viewed/copy-to-favorites', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: `recently-viewed-fav-${Date.now()}`,
        }),
      });
      showToast(tt('store.recentlyViewed.copiedAllToFavorites'));
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    }
  };

  // الدفعة 127: نسخ المشاهدات كلها إلى المقارنة بمفتاح لكل نقرة.
  const copyAllToCompare = async () => {
    try {
      await api('customer/recently-viewed/copy-to-compare', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: `recently-viewed-compare-${Date.now()}`,
        }),
      });
      showToast(tt('store.recentlyViewed.copiedAllToCompare'));
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('store.recentlyViewed.failed'));
    }
  };

  return (
    <section style={{ marginTop: 24 }}>
      <h2>{tt('store.recentlyViewed.title')}</h2>
      <p>{tt('store.recentlyViewed.intro')}</p>
      {data?.isPaused && (
        <p role="status"><strong>{tt('store.recentlyViewed.paused')}</strong></p>
      )}
      {loading && <p>{tt('store.recentlyViewed.loading')}</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <div className="row">
            <button className="btn btn-ghost btn-sm" onClick={() => void togglePaused()}>
              {data.isPaused
                ? tt('store.recentlyViewed.resume')
                : tt('store.recentlyViewed.pause')}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              disabled={data.items.length === 0}
              onClick={() => void clear()}
            >
              {tt('store.recentlyViewed.clear')}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              disabled={data.items.length === 0}
              title={tt('store.recentlyViewed.addAllToCartNote')}
              onClick={() => void addAllToCart()}
            >
              {tt('store.recentlyViewed.addAllToCart')}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              disabled={data.items.length === 0}
              title={tt('store.recentlyViewed.copyAllToListNote')}
              onClick={() => void copyAllToList()}
            >
              {tt('store.recentlyViewed.copyAllToList')}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              disabled={data.items.length === 0}
              title={tt('store.recentlyViewed.copyAllToFavoritesNote')}
              onClick={() => void copyAllToFavorites()}
            >
              {tt('store.recentlyViewed.copyAllToFavorites')}
            </button>
            <button
              className="btn btn-ghost btn-sm"
              disabled={data.items.length === 0}
              title={tt('store.recentlyViewed.copyAllToCompareNote')}
              onClick={() => void copyAllToCompare()}
            >
              {tt('store.recentlyViewed.copyAllToCompare')}
            </button>
            <span>{tt('store.recentlyViewed.count', {
              v0: String(data.items.length), v1: String(data.max),
            })}</span>
          </div>
          {data.items.length === 0 && (
            <p>{tt('store.recentlyViewed.empty')}</p>
          )}
          <div className="grid" style={{ marginTop: 16 }}>
            {data.items.map((item) => (
              <article key={item.productId} className="card">
                {item.available && item.imageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.imageUrl} alt="" loading="lazy" decoding="async" width={640} height={480} style={{ maxWidth: '100%' }} />
                )}
                <h3>{dataText(item.nameAr, item.nameEn)}</h3>
                {item.available ? (
                  <>
                    <p>
                      {item.minPriceYer !== null && item.minPriceYer !== undefined
                        ? yer(item.minPriceYer) : ''}
                      {item.isDemo ? ` · ${tt('store.recentlyViewed.demo')}` : ''}
                      {' · '}
                      {item.inStock
                        ? tt('store.recentlyViewed.inStock')
                        : tt('store.recentlyViewed.outOfStock')}
                    </p>
                    {item.seller && (
                      <p>{dataText(item.seller.nameAr, item.seller.nameEn)}
                        {item.seller.closure
                          ? ` · ${tt('store.recentlyViewed.sellerClosed')}` : ''}
                      </p>
                    )}
                    <a
                      className="btn btn-ghost btn-sm"
                      href={`/products/${encodeURIComponent(item.slug ?? item.productId)}`}
                    >
                      {tt('store.recentlyViewed.view')}
                    </a>
                  </>
                ) : (
                  <>
                    <p><strong>{tt('store.recentlyViewed.unavailable')}</strong></p>
                    <p>{tt('store.recentlyViewed.unavailableNote')}</p>
                  </>
                )}
                <p>{tt('store.recentlyViewed.views',
                  { v0: String(item.viewCount) })}</p>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => void remove(item)}
                >
                  {tt('store.recentlyViewed.remove')}
                </button>
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
