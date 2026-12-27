'use client';
import { useLanguage } from '../language-client';

/**
 * الدفعة 43: صفحة انقطاع مترجمة (عربي افتراضياً/إنجليزي عند
 * اختيار محفوظ) — هيكل عام آمن وحده في كاش الخدمة العاملة؛
 * لا بيانات حساب أو طلب أو دفع فيها أبداً.
 */
export default function OfflineClient() {
  const { t } = useLanguage();
  return (
    <main id="main" className="wrap" style={{ paddingTop: 48, paddingBottom: 48 }}>
      <section className="panel" style={{ maxWidth: 640, margin: '0 auto', textAlign: 'center' }}>
        <div style={{ fontSize: '3rem' }} aria-hidden>
          📴
        </div>
        <h1>{t('offline.title')}</h1>
        <p>{t('offline.body.seller')}</p>
        <p>{t('offline.stale')}</p>
        <p>
          <a className="btn" href="/">
            {t('offline.retry')}
          </a>
        </p>
      </section>
    </main>
  );
}
