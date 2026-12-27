'use client';
import { tt } from '@/lib/i18n';
import { useState } from 'react';
import { apiErrorMessage } from '@/lib/logic';
import { useLanguage } from '../../language-client';

/** بلاغ عن مراجعة مسيئة أو مزيفة — يتطلب دخول العميل، والإدارة تحسم. */
export default function ReviewReportButton({ reviewId }: { reviewId: string }) {
  useLanguage(); // اشتراك لغة (الدفعة 47)
  const [msg, setMsg] = useState('');
  async function report() {
    const details = window.prompt(tt('store.product.why-are-you-reporting-this-review'));
    if (!details?.trim()) return;
    try {
      const r = await fetch(`/api/reviews/${reviewId}/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ category: 'abusive', details: details.trim() }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setMsg(tt('store.product.your-report-reached-the-admin-team'));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : tt('store.product.could-not-send-the-report'));
    }
  }
  return (
    <span>
      <button className="btn btn-ghost btn-sm" onClick={() => void report()}>{tt('store.product.report')}{' '}</button>
      {msg && <span className="seller"> {msg}</span>}
    </span>
  );
}
