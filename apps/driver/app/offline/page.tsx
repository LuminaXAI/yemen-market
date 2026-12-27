import type { Metadata } from 'next';
import OfflineClient from './offline-client';
import { serverT } from '../server-language';

/** صفحة انقطاع (الدفعة 27، ترجمة الدفعة 43): هيكل عام آمن وحده.
 * الدفعة 49: عنوانها بلغة كوكي الجهاز خادمياً. */
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await serverT();
  return {
    title: t('driver.common.offline-title'),
    robots: { index: false, follow: false },
  };
}

export default function OfflinePage() {
  return <OfflineClient />;
}
