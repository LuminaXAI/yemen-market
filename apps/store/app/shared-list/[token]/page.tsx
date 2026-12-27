import type { Metadata } from 'next';
import { dataTextFor, formatDateTime } from '@/lib/i18n';
import {
  imageSrc, yer, type SharedSavedListPreview,
} from '@/lib/logic';
import { serverT } from '../../server-language';
import SharedListCopyPanel from './copy-panel';

/**
 * الدفعة 63: صفحة معاينة رابط مشاركة قائمة خاصة منتهٍ للزائر/
 * المسجل. خادمية بلا جلسة ولا تخزين مؤقت، ولا فهرسة بحث، واسم
 * القائمة وأسطرها الآمنة فقط (لا مالك/هاتف). انتهاء/إلغاء/
 * رابط غير صحيح رسالة موحدة بلا تسريب.
 */
export const dynamic = 'force-dynamic';
const API = process.env.API_BASE_URL ?? 'http://localhost:3000';

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await serverT();
  return {
    title: t('store.savedLists.shared.title'),
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

async function loadPreview(
  token: string,
): Promise<SharedSavedListPreview | null> {
  try {
    const r = await fetch(
      `${API}/shared-saved-lists/${encodeURIComponent(token)}`,
      { cache: 'no-store' },
    );
    if (!r.ok) return null;
    const body = await r.json() as { data: SharedSavedListPreview };
    return body.data;
  } catch {
    return null;
  }
}

export default async function SharedListPage(
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const { lang, t } = await serverT();
  const preview = await loadPreview(token);
  const displayName = preview
    ? preview.isDefault
      ? t('store.savedLists.defaultName')
      : preview.name
    : '';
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
      {!preview ? (
        <section className="panel" style={{ marginTop: 24 }} role="alert">
          <h1>{t('store.savedLists.shared.title')}</h1>
          <p className="stock-low">⚠️ {t('store.savedLists.shared.invalid')}</p>
        </section>
      ) : (
        <>
          <section className="panel" style={{ marginTop: 24 }}>
            <h1>{displayName}</h1>
            <p className="seller">{t('store.savedLists.shared.note')}</p>
            <p className="seller">
              {t('store.savedLists.lineCount', {
                v0: String(preview.lineCount),
                v1: String(preview.totalQuantity),
              })}
              {' · '}{t('store.savedLists.shared.expiresAt', {
                v0: formatDateTime(preview.expiresAt, lang),
              })}
            </p>
            {preview.items.length === 0
              ? <p className="seller">{t('store.savedLists.shared.empty')}</p>
              : preview.items.map((line) => {
                const src = line.image ? imageSrc(line.image.url) : undefined;
                return (
                  <div className="line" key={`${line.productId}-${line.variantId}`}>
                    <div className="row">
                      {src
                        ? (
                          <img
                            src={src}
                            alt={dataTextFor(
                              lang,
                              line.image?.altAr ?? line.productNameAr,
                              line.image?.altEn ?? line.productNameEn,
                            )}
                            width={84} height={64} loading="lazy" decoding="async"
                            style={{
                              width: 84, height: 64, objectFit: 'cover',
                              borderRadius: 12,
                            }}
                          />
                        )
                        : <span aria-hidden="true">🛍️</span>}
                      <div>
                        <b>{dataTextFor(lang, line.productNameAr, line.productNameEn)}</b>
                        {dataTextFor(lang, line.variantNameAr, line.variantNameEn) && (
                          <span> — {dataTextFor(lang, line.variantNameAr, line.variantNameEn)}</span>
                        )}
                        <div className="seller">
                          {dataTextFor(lang, line.sellerNameAr, line.sellerNameEn)}
                          {' · '}{t(`store.savedLists.status.${line.status}`)}
                          {line.reason && (
                            <> — {t(`store.savedLists.reason.${line.reason}`)}</>
                          )}
                        </div>
                        <div className="seller">
                          {line.quantity !== null && (
                            <>{t('store.savedLists.wantedQuantity', { v0: String(line.quantity) })}</>
                          )}
                          {line.currentUnitPriceYer !== null && (
                            <> {' · '}{t('store.savedLists.currentPrice', {
                              v0: yer(line.currentUnitPriceYer, lang),
                            })}</>
                          )}
                          {line.availableStock !== null && (
                            <> {' · '}{t('store.savedLists.stock', {
                              v0: String(line.availableStock),
                            })}</>
                          )}
                        </div>
                        {line.productSlug && (
                          <a href={`/products/${encodeURIComponent(line.productSlug)}`}>
                            {t('store.savedLists.shared.viewProduct')}
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
          </section>
          <SharedListCopyPanel token={token} suggestedName={displayName} />
        </>
      )}
    </main>
  );
}
