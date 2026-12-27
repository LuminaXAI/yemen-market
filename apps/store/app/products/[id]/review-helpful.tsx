'use client';
import { tt } from '@/lib/i18n';
import { useEffect, useState } from 'react';
import { apiErrorMessage } from '@/lib/logic';
import { useLanguage } from '../../language-client';

/**
 * الدفعة 65: زر «مفيد» لمراجعة موثقة منشورة. العدّاد عام مجمل
 * بلا هويات مصوّتين؛ حالة تصويتي للعميل المسجل وحده من مسار
 * خاص، والزائر يرى العدّاد ويُطلب منه الدخول عند التصويت.
 * طلب حالة واحد مشترك لكل منتج مهما تعددت المراجعات.
 */
const myVotesCache = new Map<string, Promise<string[]>>();

function loadMyVotes(productId: string): Promise<string[]> {
  let cached = myVotesCache.get(productId);
  if (!cached) {
    cached = fetch(
      `/api/customer/products/${encodeURIComponent(productId)}/review-helpful-votes`,
    )
      .then(async (r) => {
        if (!r.ok) return [];
        const b = await r.json().catch(() => ({}));
        return Array.isArray(b?.data?.reviewIds) ? b.data.reviewIds : [];
      })
      .catch(() => []);
    myVotesCache.set(productId, cached);
  }
  return cached;
}

export default function ReviewHelpfulButton({
  productId, reviewId, initialCount,
}: {
  productId: string; reviewId: string; initialCount: number;
}) {
  useLanguage(); // اشتراك لغة
  const [count, setCount] = useState(initialCount);
  const [voted, setVoted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let alive = true;
    void loadMyVotes(productId).then((ids) => {
      if (alive) setVoted(ids.includes(reviewId));
    });
    return () => { alive = false; };
  }, [productId, reviewId]);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await fetch(
        `/api/customer/reviews/${encodeURIComponent(reviewId)}/helpful`,
        {
          method: voted ? 'DELETE' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setCount(b.data.helpfulCount);
      setVoted(b.data.votedByMe);
      myVotesCache.delete(productId);
    } catch (e) {
      setMsg(e instanceof Error
        ? e.message
        : tt('store.product.helpfulFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span>
      <button
        className="btn btn-ghost btn-sm"
        aria-pressed={voted}
        disabled={busy}
        onClick={() => void toggle()}
      >
        {voted
          ? tt('store.product.helpfulVoted', { v0: String(count) })
          : tt('store.product.helpful', { v0: String(count) })}
      </button>
      {msg && <span className="seller"> {msg}</span>}
    </span>
  );
}
