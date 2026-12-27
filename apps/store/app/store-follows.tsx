'use client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, closureNoticeText,
  type StoreFollowsOverview,
} from '@/lib/logic';
import { useLanguage } from './language-client';

/**
 * الدفعة 60: قسم «متابعاتي» — متاجر يتابعها العميل بعدد متابعين
 * مجمل وإلغاء متابعة، وغير متاح بلقطة أسماء بعد إيقاف بائع.
 * عبر BFF المتجر (customer/* مسموح أصلاً) والفرض خادمياً.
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

export default function StoreFollowsView(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage();
  const [data, setData] = useState<StoreFollowsOverview | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const r = await api<{ data: StoreFollowsOverview }>(
        'customer/store-follows');
      setData(r.data);
    } catch (e) {
      setError(e instanceof Error
        ? e.message : tt('store.storeFollows.loadFailed'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const unfollow = async (sellerId: string) => {
    setBusyId(sellerId);
    try {
      await api(`customer/store-follows/${encodeURIComponent(sellerId)}`,
        { method: 'DELETE' });
      showToast(tt('store.storeFollows.unfollowed'));
      await load();
    } catch (e) {
      showToast(e instanceof Error
        ? e.message : tt('store.storeFollows.failed'), true);
    } finally {
      setBusyId('');
    }
  };

  // الدفعة 94: إلغاء متابعة كل المتاجر بتأكيد.
  const unfollowAll = async () => {
    if (!window.confirm(tt('store.storeFollows.clearAllConfirm'))) return;
    setBusyId('__all__');
    try {
      await api('customer/store-follows', { method: 'DELETE' });
      showToast(tt('store.storeFollows.clearedAll'));
      await load();
    } catch (e) {
      showToast(e instanceof Error
        ? e.message : tt('store.storeFollows.failed'), true);
    } finally {
      setBusyId('');
    }
  };

  // الدفعة 99: كتم/إلغاء كتم كل المتاجر المتابَعة جماعياً.
  const setAllMuted = async (muted: boolean) => {
    setBusyId('__mute_all__');
    try {
      await api('customer/store-follows', {
        method: 'PATCH',
        body: JSON.stringify({ notificationsMuted: muted }),
      });
      showToast(tt(muted
        ? 'store.storeFollows.mutedAll'
        : 'store.storeFollows.unmutedAll'));
      await load();
    } catch (e) {
      showToast(e instanceof Error
        ? e.message : tt('store.storeFollows.failed'), true);
    } finally {
      setBusyId('');
    }
  };

  // الدفعة 83: كتم/إلغاء كتم إشعارات متجر دون إلغاء المتابعة.
  const toggleMute = async (sellerId: string, muted: boolean) => {
    setBusyId(sellerId);
    try {
      await api(`customer/store-follows/${encodeURIComponent(sellerId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ notificationsMuted: muted }),
      });
      showToast(tt(muted
        ? 'store.storeFollows.muted' : 'store.storeFollows.unmuted'));
      await load();
    } catch (e) {
      showToast(e instanceof Error
        ? e.message : tt('store.storeFollows.failed'), true);
    } finally {
      setBusyId('');
    }
  };

  if (!data && !error) {
    return (
      <div className="state" role="status" aria-busy="true">
        <p>{tt('store.storeFollows.loading')}</p>
      </div>
    );
  }
  return (
    <section className="panel" aria-labelledby="store-follows-title">
      <h2 id="store-follows-title">{tt('store.storeFollows.title')}</h2>
      <p className="seller">{tt('store.storeFollows.subtitle')}</p>
      {data && (
        <p className="seller">
          {tt('store.storeFollows.limit', { v0: String(data.max) })}
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {data && data.items.length === 0 && (
        <div className="state"><div className="big">🏪</div>
          <p>{tt('store.storeFollows.empty')}</p></div>
      )}
      {data && data.items.length > 0 && (
        <div className="card-actions">
          <button className="btn btn-ghost btn-sm"
            disabled={busyId === '__mute_all__'}
            onClick={() => void setAllMuted(true)}>
            {tt('store.storeFollows.muteAll')}
          </button>
          <button className="btn btn-ghost btn-sm"
            disabled={busyId === '__mute_all__'}
            onClick={() => void setAllMuted(false)}>
            {tt('store.storeFollows.unmuteAll')}
          </button>
          <span className="seller">
            {tt('store.storeFollows.muteAllNote')}
          </span>
          <button className="btn btn-ghost btn-sm"
            disabled={busyId === '__all__'}
            onClick={() => void unfollowAll()}>
            {tt('store.storeFollows.clearAll')}
          </button>
        </div>
      )}
      {data && data.items.length > 0 && (
        <div className="grid">
          {data.items.map((item) => (
            <article className="card" key={item.sellerId}>
              <h3>{dataText(item.nameAr, item.nameEn)}</h3>
              {item.isDemo && (
                <span className="demo">{tt('store.storeFollows.demo')}</span>
              )}
              {item.available ? (
                <>
                  <span className="seller">
                    📍 {dataText(item.cityAr ?? '', item.cityEn)}
                  </span>
                  {item.followerCount !== null && (
                    <span className="seller">
                      👥 {tt('store.storeFollows.followerCount',
                        { v0: String(item.followerCount) })}
                    </span>
                  )}
                  {item.notificationsMuted && (
                    <span className="seller" role="status">
                      {tt('store.storeFollows.mutedBadge')}
                    </span>
                  )}
                  {item.closure && (
                    <span className="stock-low" role="status">
                      ⏸️ {closureNoticeText(item.closure)}
                    </span>
                  )}
                </>
              ) : (
                <span className="stock-out">
                  {tt('store.storeFollows.unavailable')}
                </span>
              )}
              <div className="card-actions">
                {item.available && (
                  <a className="btn btn-ghost btn-sm"
                    href={`/stores/${encodeURIComponent(item.slug ?? item.sellerId)}`}>
                    {tt('store.storeFollows.visitStore')}
                  </a>
                )}
                <button className="btn btn-ghost btn-sm"
                  disabled={busyId === item.sellerId}
                  aria-pressed={!!item.notificationsMuted}
                  onClick={() => void toggleMute(
                    item.sellerId, !item.notificationsMuted)}>
                  {tt(item.notificationsMuted
                    ? 'store.storeFollows.unmute'
                    : 'store.storeFollows.mute')}
                </button>
                <button className="btn btn-ghost btn-sm"
                  disabled={busyId === item.sellerId}
                  onClick={() => void unfollow(item.sellerId)}>
                  {tt('store.storeFollows.unfollow')}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
