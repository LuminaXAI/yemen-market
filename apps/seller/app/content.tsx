'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  CONSENT_LABEL, consentStatusLabel, contentPath, isSafeContentLink,
  missingRequiredConsents, type ConsentState, type PublicContent,
} from '@/lib/logic';

/**
 * الدفعة 29: بنرات وأسئلة شائعة وروابط محتوى ولوحة موافقات
 * عربية RTL عبر BFF هذا الدور (كوكيز httpOnly، بلا رموز جلسة
 * في الجسم). HTML المعروض منقّى خادمياً بقائمة بيضاء.
 */

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(body.messageAr ?? tt('seller.content.could-not-load-content'));
  }
  return body as T;
}

export function ContentBanners({ placement, audience }: { placement: string; audience: string }) {
  const { language } = useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [items, setItems] = useState<PublicContent[]>([]);
  useEffect(() => {
    let alive = true;
    api<{ data: { items: PublicContent[] } }>(
      `content/banners?placement=${encodeURIComponent(placement)}&audience=${encodeURIComponent(audience)}`,
    ).then((r) => { if (alive) setItems(r.data.items); }).catch(() => undefined);
    return () => { alive = false; };
  }, [placement, audience]);
  if (items.length === 0) return null;
  return (
    <section aria-label={tt('seller.content.store-announcements')} style={{ display: 'grid', gap: 12, margin: '18px 0' }}>
      {language === 'en' && <p role="note">{tt('seller.common.content-arabic-note')}</p>}
      {items.map((item) => (
        <article key={item.slug} className="panel" style={{ padding: 18 }}>
          {item.isDemo && <span className="demo">{tt('seller.content.labelled-demo-content')}</span>}
          <h2 style={{ margin: '6px 0' }}>{dataText(item.titleAr, item.titleEn)}</h2>
          <div dangerouslySetInnerHTML={{ __html: item.bodyHtmlAr }} />
          {item.linkUrl && isSafeContentLink(item.linkUrl) && (
            <a className="btn btn-sm" href={item.linkUrl}>{item.linkLabelAr ?? tt('seller.content.learn-more')}</a>
          )}
        </article>
      ))}
    </section>
  );
}

export function ContentFaqs({ audience }: { audience: string }) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [items, setItems] = useState<PublicContent[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    api<{ data: { items: PublicContent[] } }>(`content/faqs?audience=${encodeURIComponent(audience)}`)
      .then((r) => setItems(r.data.items))
      .catch((e) => setError(e instanceof Error ? e.message : tt('seller.content.could-not-load-faqs')));
  }, [audience]);
  useEffect(load, [load]);
  if (items.length === 0 && !error) return null;
  return (
    <section className="panel" aria-label={tt('seller.content.frequently-asked-questions')} style={{ marginTop: 24 }}>
      <h2>{tt('seller.content.frequently-asked-questions')}</h2>
      {error && (
        <p role="alert">⚠️ {error}{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={load}>{tt('seller.app.retry')}</button>
        </p>
      )}
      {items.map((item) => (
        <details key={item.slug} style={{ borderTop: '1px solid var(--line,#ddd)', padding: '10px 0' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700 }}>
            {dataText(item.titleAr, item.titleEn)}{item.isDemo ? tt('seller.content.demo') : ''}
          </summary>
          <div dangerouslySetInnerHTML={{ __html: item.bodyHtmlAr }} />
          <a href={contentPath(item.slug)}>{tt('seller.content.direct-link-to-the-question')}</a>
        </details>
      ))}
    </section>
  );
}

export function ContentFooterLinks({ audience }: { audience: string }) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [items, setItems] = useState<PublicContent[]>([]);
  useEffect(() => {
    let alive = true;
    api<{ data: { items: PublicContent[] } }>(
      `content?placement=footer&audience=${encodeURIComponent(audience)}`,
    ).then((r) => { if (alive) setItems(r.data.items); }).catch(() => undefined);
    return () => { alive = false; };
  }, [audience]);
  return (
    <nav aria-label={tt('seller.content.content-policy-links')} style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10 }}>
      {items.map((item) => (
        <a key={item.slug} href={contentPath(item.slug)}>{dataText(item.titleAr, item.titleEn)}</a>
      ))}
      {/* سياسات مسودة غير منشورة: الرابط يشرح الحالة ولا يعرض نصاً قانونياً مفترضاً */}
      {!items.some((i) => i.slug === 'terms') && <a href={contentPath('terms')}>{tt('seller.content.terms-conditions')}</a>}
      {!items.some((i) => i.slug === 'privacy') && <a href={contentPath('privacy')}>{tt('seller.content.privacy-policy')}</a>}
    </nav>
  );
}

export function ConsentPanel({
  source, showToast, onAllowedChange,
}: {
  source: 'store' | 'seller' | 'driver' | 'admin';
  showToast?: (msg: string, err?: boolean) => void;
  onAllowedChange?: (allowed: boolean) => void;
}) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [consents, setConsents] = useState<ConsentState[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await api<{ data: { consents: ConsentState[]; checkoutAllowed: boolean } }>('consents/me');
      setConsents(r.data.consents);
      setError('');
      onAllowedChange?.(r.data.checkoutAllowed);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.content.could-not-load-your-consents'));
    }
  }, [onAllowedChange]);
  useEffect(() => { void load(); }, [load]);

  const grant = async (c: ConsentState) => {
    if (!c.currentVersionId) return;
    setBusy(c.type);
    try {
      await api('consents/me', {
        method: 'POST',
        body: JSON.stringify({ type: c.type, versionId: c.currentVersionId, accepted: true, source }),
      });
      showToast?.(tt('seller.content.your-consent-to-version-was-recorded', { v0: String(CONSENT_LABEL[c.type]), v1: String(c.currentVersion) }));
      await load();
    } catch (e) {
      showToast?.(e instanceof Error ? e.message : tt('seller.content.could-not-record-consent'), true);
    } finally { setBusy(''); }
  };
  const revokeMarketing = async () => {
    setBusy('marketing');
    try {
      await api('consents/me/marketing/revoke', {
        method: 'POST', body: JSON.stringify({ source }),
      });
      showToast?.(tt('seller.content.marketing-consent-withdrawn-you-will-not-receive'));
      await load();
    } catch (e) {
      showToast?.(e instanceof Error ? e.message : tt('seller.content.could-not-withdraw-it'), true);
    } finally { setBusy(''); }
  };

  if (!consents && !error) return <p aria-live="polite">{tt('seller.content.loading-terms-and-consents')}</p>;
  const missing = consents ? missingRequiredConsents(consents) : [];
  return (
    <fieldset className="field" style={{ border: '1px solid var(--line,#ddd)', borderRadius: 12, padding: 14 }}>
      <legend><b>{tt('seller.content.terms-privacy-marketing-consent')}</b></legend>
      {error && (
        <p role="alert">⚠️ {error}{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>{tt('seller.app.retry')}</button>
        </p>
      )}
      {missing.length > 0 && (
        <p role="alert">{tt('seller.content.agree-to-the-current-version-of-the')}</p>
      )}
      {(consents ?? []).map((c) => (
        <div key={c.type} style={{ borderTop: '1px solid var(--line,#ddd)', padding: '10px 0' }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <span>
              <b>{CONSENT_LABEL[c.type]}</b>
              {c.currentVersion !== null && <> {tt('seller.content.version', { v0: String(c.currentVersion) })}</>}{' '}
              <a href={contentPath(c.slug)}>{tt('seller.content.read-the-text')}</a>
              <div style={{ opacity: 0.8 }}>{consentStatusLabel(c)}</div>
            </span>
            {c.legalReviewPending ? (
              <span className="demo">{tt('seller.content.draft-legal-review')}</span>
            ) : c.type === 'marketing' && c.granted ? (
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy === c.type}
                onClick={() => void revokeMarketing()}>{tt('seller.content.withdraw-marketing-consent')}</button>
            ) : !c.granted ? (
              <button type="button" className="btn btn-sm" disabled={busy === c.type || !c.currentVersionId}
                onClick={() => void grant(c)}>{tt('seller.content.i-agree-to-version', { v0: String(c.currentVersion) })}</button>
            ) : (
              <span aria-label={tt('seller.content.agree')}>{tt('seller.content.agreed')}</span>
            )}
          </div>
        </div>
      ))}
      <p style={{ opacity: 0.8 }}>
        {tt('seller.content.marketing-consent-is-optional-and-does-not')}</p>
    </fieldset>
  );
}
