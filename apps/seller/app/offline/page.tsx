import type { Metadata } from 'next';
import OfflineClient from './offline-client';

export const metadata: Metadata = {
  title: 'دون اتصال — لوحة البائع',
  robots: { index: false, follow: false },
};

/** صفحة انقطاع (الدفعة 27، ترجمة الدفعة 43): هيكل عام آمن وحده. */
export default function OfflinePage() {
  return <OfflineClient />;
}
