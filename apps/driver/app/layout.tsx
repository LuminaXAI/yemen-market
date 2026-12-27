import type { Metadata, Viewport } from 'next';
import './globals.css';
import PwaClient from './pwa-client';
import { LanguageProvider, LanguageSettings, SkipLink } from './language-client';
import { serverT } from './server-language';
import { manifestPathForLanguage } from '@/lib/i18n';

/** الدفعة 27: PWA مستقل لهذا الدور — بيان وأيقونات وألوان وشاشة
 * بداية standalone، وخدمة عاملة لأصول ثابتة وعامة فقط.
 * الدفعة 49: lang/dir والبيانات الوصفية من كوكي لغة الجهاز
 * خادمياً (عربي RTL افتراضياً)، والمزوّد يبدّل فعلياً عند اختيار
 * إنجليزي محفوظ حساباً أو جهازاً دون كسر العربية. */
export async function generateMetadata(): Promise<Metadata> {
  const { lang, t } = await serverT();
  return {
    title: {
      default: t('driver.common.meta-title'),
      template: t('driver.common.meta-template'),
    },
    description: t('driver.common.meta-description'),
    robots: { index: false, follow: false },
    manifest: manifestPathForLanguage(lang),
    applicationName: t('driver.common.app-name'),
    appleWebApp: {
      capable: true,
      title: t('driver.common.app-name'),
      statusBarStyle: 'default',
    },
    icons: {
      icon: [
        { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
      apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    },
  };
}
export const viewport: Viewport = {
  themeColor: '#0c3b2e',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { lang, dir } = await serverT();
  return (
    <html lang={lang} dir={dir}>
      <body>
        <LanguageProvider initialLanguage={lang}>
          <SkipLink />
          <LanguageSettings />
          <PwaClient />
          {children}
        </LanguageProvider>
      </body>
    </html>
  );
}
