import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ContentFooterLinks } from '../../content';
import type { PublicContent } from '@/lib/logic';
import { formatDate, dataTextFor } from '@/lib/i18n';
import { serverT } from '../../server-language';

/**
 * الدفعة 29: صفحة محتوى مباشرة برابط نظيف وبيانات وصفية SEO.
 * المنشور المعتمد فقط يظهر؛ مسودة سياسة غير منشورة تعرض حالة
 * المراجعة القانونية دون نص قانوني مفترض.
 */
export const dynamic = 'force-dynamic';
const API = process.env.API_BASE_URL ?? 'http://localhost:3000';
const ORIGIN = process.env.NEXT_PUBLIC_APP_ORIGIN ?? 'http://localhost:3001';

async function load(slug: string): Promise<PublicContent | null> {
  try {
    const r = await fetch(`${API}/content/${encodeURIComponent(slug)}`, { cache: 'no-store' });
    if (!r.ok) return null;
    return (await r.json()).data as PublicContent;
  } catch {
    return null;
  }
}

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const { slug } = await params;
  const { lang, t } = await serverT();
  const item = await load(slug);
  if (!item) {
    return {
      title: t('admin.content.content-not-published-yet'),
      description: t('admin.content.this-content-is-not-published-yet-or'),
      robots: { index: false, follow: false },
    };
  }
  return {
    title: dataTextFor(lang, item.seo.titleAr, item.titleEn),
    description: item.seo.descriptionAr,
    alternates: { canonical: `${ORIGIN}${item.seo.canonicalPath}` },
    openGraph: {
      title: dataTextFor(lang, item.seo.titleAr, item.titleEn),
      description: item.seo.descriptionAr,
      locale: lang === 'en' ? 'en_US' : 'ar_YE',
      type: 'article',
      url: `${ORIGIN}${item.seo.canonicalPath}`,
    },
    twitter: {
      card: 'summary',
      title: dataTextFor(lang, item.seo.titleAr, item.titleEn),
      description: item.seo.descriptionAr,
    },
  };
}

export default async function ContentPage(
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const { lang, t } = await serverT();
  const item = await load(slug);
  if (!item) {
    if (slug === 'terms' || slug === 'privacy' || slug === 'marketing') {
      return (
        <main id="main" className="wrap" style={{ maxWidth: 860, margin: '0 auto', padding: 24 }}>
          <article className="panel" style={{ padding: 24 }}>
            <h1>{slug === 'terms' ? t('admin.content.terms-conditions') : slug === 'privacy' ? t('admin.content.privacy-policy') : t('admin.content.marketing-consent')}</h1>
            <p role="status">{t('admin.content.this-policy-is-a-draft-needing-legal')}</p>
            {lang === 'en' && <p role="note">{t('admin.common.content-arabic-note')}</p>}
            <p><a href="/">{t('admin.content.back-to-home')}</a></p>
            <ContentFooterLinks audience="admin" />
          </article>
        </main>
      );
    }
    notFound();
  }
  return (
    <main id="main" className="wrap" style={{ maxWidth: 860, margin: '0 auto', padding: 24 }}>
      <article className="panel" style={{ padding: 24 }}>
        {item.isDemo && <span className="tag">{t('admin.content.labelled-demo-content-before-the-real-launch')}</span>}
        <h1>{dataTextFor(lang, item.titleAr, item.titleEn)}</h1>
        <p style={{ opacity: 0.8 }}>{t('admin.content.version-2')} {item.version}
          {item.publishedAt
            ? t('admin.content.published', { v0: formatDate(item.publishedAt, lang) })
            : ''}
        </p>
        {lang === 'en' && <p role="note">{t('admin.common.content-arabic-note')}</p>}
        {/* HTML منقّى خادمياً بقائمة بيضاء في الدفعة 29 */}
        <div dangerouslySetInnerHTML={{ __html: item.bodyHtmlAr }} />
        {item.linkUrl && (
          <p><a className="btn small" href={item.linkUrl}>{item.linkLabelAr ?? t('admin.content.learn-more')}</a></p>
        )}
        <p><a href="/">{t('admin.content.back-to-home')}</a></p>
        <ContentFooterLinks audience="admin" />
      </article>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': item.kind === 'faq' ? 'FAQPage' : 'WebPage',
            name: dataTextFor(lang, item.seo.titleAr, item.titleEn),
            description: item.seo.descriptionAr,
            url: `${ORIGIN}${item.seo.canonicalPath}`,
            inLanguage: 'ar-YE',
          }).replace(/</g, '\\u003c'),
        }}
      />
    </main>
  );
}
