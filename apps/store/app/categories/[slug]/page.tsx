import type { Metadata } from 'next';
import { dataTextFor } from '@/lib/i18n';
import { notFound } from 'next/navigation';
import {
  categoryChipLabel, categoryPath, closureNoticeText, minPriceYer, productImageSrc,
  productPath, stockLabel, yer, type Category, type Product,
} from '@/lib/logic';
import { serverT } from '../../server-language';

/** الدفعة 38: صفحة تصنيف SEO — منشور فقط من API، ومسودة/مؤرشف 404. */
export const dynamic = 'force-dynamic';
const API = process.env.API_BASE_URL ?? 'http://localhost:3000';
const ORIGIN = process.env.NEXT_PUBLIC_STORE_ORIGIN ?? 'http://localhost:3002';

interface CategoryPageData {
  category: Category;
  ancestors: Category[];
  children: Category[];
  productCount: number;
  seo: { titleAr: string; titleEn?: string | null; descriptionAr: string; descriptionEn?: string | null; canonicalPath: string };
}

async function load(slug: string) {
  try {
    const r = await fetch(
      `${API}/catalog/categories/${encodeURIComponent(slug)}`,
      { cache: 'no-store' },
    );
    if (!r.ok) return null;
    const page = (await r.json()).data as CategoryPageData;
    const productsRes = await fetch(
      `${API}/catalog/products?categoryId=${encodeURIComponent(page.category.id)}&pageSize=24`,
      { cache: 'no-store' },
    );
    const products = productsRes.ok
      ? ((await productsRes.json()).data as Product[])
      : [];
    return { page, products };
  } catch {
    return null;
  }
}

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const { slug } = await params;
  const { lang, t } = await serverT();
  const loaded = await load(slug);
  if (!loaded) return { title: t('store.category.category-not-found') };
  const { seo } = loaded.page;
  return {
    title: dataTextFor(lang, seo.titleAr, seo.titleEn),
    description: dataTextFor(lang, seo.descriptionAr, seo.descriptionEn),
    alternates: { canonical: `${ORIGIN}${seo.canonicalPath}` },
    openGraph: {
      title: dataTextFor(lang, seo.titleAr, seo.titleEn), description: dataTextFor(lang, seo.descriptionAr, seo.descriptionEn),
      locale: lang === 'en' ? 'en_US' : 'ar_YE', type: 'website',
      url: `${ORIGIN}${seo.canonicalPath}`,
    },
    twitter: {
      card: 'summary', title: dataTextFor(lang, seo.titleAr, seo.titleEn), description: dataTextFor(lang, seo.descriptionAr, seo.descriptionEn),
    },
  };
}

export default async function CategoryPage(
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const { lang, t } = await serverT();
  const loaded = await load(slug);
  if (!loaded) notFound();
  const { page, products } = loaded;
  const { category, ancestors, children } = page;
  return (
    <main id="main" className="wrap">
      <header className="topbar" style={{ borderRadius: '0 0 22px 22px' }}>
        <div className="topbar-in" style={{ paddingInline: 18 }}>
          <a className="brand" href="/">
            <span className="brand-mark" aria-hidden>{t('store.category.y')}</span>
            <span>{t('app.store')}<small>{t('store.category.sanaa-first-cash-on-delivery')}</small></span>
          </a>
        </div>
      </header>
      <nav aria-label={t('store.category.category-breadcrumb')} style={{ margin: '16px 0' }}>
        <a href="/">{t('nav.store.home')}</a>
        {ancestors.map((a) => (
          <span key={a.id}> {lang === 'en' ? '→' : '←'} <a href={categoryPath(a)}>{dataTextFor(lang, a.nameAr, a.nameEn)}</a></span>
        ))}
        <span aria-current="page"> {lang === 'en' ? '→' : '←'} {dataTextFor(lang, category.nameAr, category.nameEn)}</span>
      </nav>
      <section className="panel" style={{ margin: '0 auto 24px', maxWidth: 1000 }}>
        {category.isDemo && (
          <span className="demo">{t('store.category.demo-category-before-the-real-launch')}</span>
        )}
        <h1 style={{ margin: '8px 0' }}>{dataTextFor(lang, category.nameAr, category.nameEn)}</h1>
        <p>{dataTextFor(lang, category.descriptionAr, category.descriptionEn) || dataTextFor(lang, page.seo.descriptionAr, page.seo.descriptionEn)}</p>
        <p className="seller">
          {page.productCount}{' '}{t('store.category.published-product-s-in-this-category')}{' '}</p>
        {children.length > 0 && (
          <div className="chips" role="group" aria-label={t('store.category.subcategories')}>
            {children.map((child) => (
              <a key={child.id} className="chip" href={categoryPath(child)}>
                {categoryChipLabel(child,lang)}
              </a>
            ))}
          </div>
        )}
      </section>
      {products.length === 0 ? (
        <div className="state">
          <div className="big">🧺</div>
          <p>{t('store.category.no-published-products-in-this-category')}</p>
          <a className="btn" href="/">{t('store.category.browse-all-products')}</a>
        </div>
      ) : (
        <div className="grid">
          {products.map((product) => {
            const price = minPriceYer(product);
            const image = product.images[0];
            return (
              <article className="card" key={product.id}>
                <a href={productPath(product)} aria-label={dataTextFor(lang, product.nameAr, product.nameEn)}>
                  <div className="thumb" aria-hidden="true">
                    {image && productImageSrc(image, 'thumb')
                      ? <img src={productImageSrc(image, 'thumb')} alt=""
                          width={480} height={360} loading="lazy" decoding="async"
                          style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 14 }} />
                      : '🛍️'}
                  </div>
                </a>
                {product.isDemo && <span className="demo">{t('store.category.demo-product')}</span>}
                <h3><a href={productPath(product)}>{dataTextFor(lang, product.nameAr, product.nameEn)}</a></h3>
                <span className="price">
                  {price !== null ? yer(price,lang) : t('store.category.unavailable')}
                </span>
                {product.sellerClosure && (
                  <span className="stock-low" role="status">
                    ⏸️ {closureNoticeText(product.sellerClosure, lang)}
                  </span>
                )}
                <span className={price === null ? 'stock-out' : 'stock-ok'}>
                  {stockLabel(product,lang)}
                </span>
              </article>
            );
          })}
        </div>
      )}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: dataTextFor(lang, category.nameAr, category.nameEn),
            description: dataTextFor(lang, page.seo.descriptionAr, page.seo.descriptionEn),
            url: `${ORIGIN}${page.seo.canonicalPath}`,
            breadcrumb: {
              '@type': 'BreadcrumbList',
              itemListElement: [...ancestors, category].map((c, i) => ({
                '@type': 'ListItem', position: i + 1, name: dataTextFor(lang, c.nameAr, c.nameEn),
                item: `${ORIGIN}${categoryPath(c)}`,
              })),
            },
          }).replace(/</g, '\\u003c'),
        }}
      />
      <footer className="footer">
        <div className="wrap">{t('store.category.yemen-market-sanaa-pilot-launch')}</div>
      </footer>
    </main>
  );
}
