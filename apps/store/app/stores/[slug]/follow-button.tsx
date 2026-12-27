'use client';
import { tt } from '@/lib/i18n';
import { useEffect, useState } from 'react';
import { apiErrorMessage, type StoreFollowState } from '@/lib/logic';
import { useLanguage } from '../../language-client';

/**
 * الدفعة 60: زر متابعة/إلغاء في صفحة المتجر مع عدد متابعين عام
 * مجمل. الحالة من API العميل عبر BFF؛ الزائر يرى العدد وزراً
 * يطلب تسجيل الدخول، والفرض والعزل خادمياً.
 */
export default function FollowStoreButton(
  { sellerId, initialFollowerCount }: {
    sellerId: string;
    initialFollowerCount: number;
  },
) {
  useLanguage();
  const [following, setFollowing] = useState<boolean | null>(null);
  const [count, setCount] = useState(initialFollowerCount);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let live = true;
    fetch(`/api/customer/store-follows/${encodeURIComponent(sellerId)}`)
      .then(async (r) => {
        if (!r.ok) return;
        const b = await r.json().catch(() => ({}));
        if (live && b.data) {
          setFollowing(!!b.data.following);
          if (typeof b.data.followerCount === 'number') {
            setCount(b.data.followerCount);
          }
        }
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [sellerId]);

  const toggle = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = following
        ? await fetch(
            `/api/customer/store-follows/${encodeURIComponent(sellerId)}`,
            { method: 'DELETE' })
        : await fetch('/api/customer/store-follows', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sellerId }),
          });
      const b = await r.json().catch(() => ({}));
      if (r.status === 401) {
        setMsg(tt('store.storeFollows.signInFirst'));
        return;
      }
      if (!r.ok) throw new Error(apiErrorMessage(b));
      const state = b.data as StoreFollowState;
      setFollowing(state.following);
      if (typeof state.followerCount === 'number') {
        setCount(state.followerCount);
      }
      setMsg(state.following
        ? tt('store.storeFollows.followed')
        : tt('store.storeFollows.unfollowed'));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : tt('store.storeFollows.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="row" style={{ alignItems: 'center', gap: 10 }}>
      <button
        type="button"
        className={following ? 'btn btn-ghost' : 'btn btn-gold'}
        aria-pressed={!!following}
        disabled={busy}
        onClick={() => void toggle()}
      >
        {following
          ? tt('store.storeFollows.following')
          : tt('store.storeFollows.follow')}
      </button>
      {following && (
        <button
          type="button" className="btn btn-ghost btn-sm" disabled={busy}
          onClick={() => void toggle()}
        >
          {tt('store.storeFollows.unfollow')}
        </button>
      )}
      <span aria-label={tt('store.storeFollows.followerCount',
        { v0: String(count) })}>
        👥 {tt('store.storeFollows.followerCount', { v0: String(count) })}
      </span>
      {msg && <span role="status" style={{ fontWeight: 800 }}>{msg}</span>}
    </span>
  );
}
