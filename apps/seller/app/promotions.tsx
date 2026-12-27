'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildSellerCouponBody, couponValueLabel, dateTime,
  emptySellerCouponForm, sellerCouponFormFromOffer, yer,
  COUPON_TYPE_LABEL, type SellerCouponForm, type SellerCouponOffer,
} from '@/lib/logic';

/**
 * الدفعة 19 للبائع: عروضي على متجري ومنتجاتي فقط، والخصم
 * والتوصيل المجاني على حسابي بقراري — ينقصان مستحقي عند
 * التسوية. الخادم يفرض النطاق والتحمّل ولا يدير بائع عرض غيره.
 */
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

interface Named { id: string; nameAr: string; nameEn?: string | null }

export default function SellerPromotions(
  { showToast }: { showToast: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 48)
  const [offers, setOffers] = useState<SellerCouponOffer[]>([]);
  const [products, setProducts] = useState<Named[]>([]);
  const [categories, setCategories] = useState<Named[]>([]);
  const [form, setForm] = useState<SellerCouponForm>(emptySellerCouponForm());
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [reason, setReason] = useState('');
  const [duplicateCode, setDuplicateCode] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    try {
      const [o, p, c] = await Promise.all([
        api<{ data: SellerCouponOffer[] }>('seller/coupons'),
        api<{ data: Named[] }>('seller/products').catch(() => ({ data: [] as Named[] })),
        api<{ data: Named[] }>('catalog/categories').catch(() => ({ data: [] as Named[] })),
      ]);
      setOffers(o.data); setProducts(p.data); setCategories(c.data);
      setLoadError('');
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : tt('seller.promotions.could-not-load-your-offers'));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const set = <K extends keyof SellerCouponForm>(key: K, value: SellerCouponForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function submit() {
    setBusy('save');
    try {
      if (editing) {
        await api(`seller/coupons/${editing}`, {
          method: 'PATCH',
          body: JSON.stringify(buildSellerCouponBody(form, true)),
        });
        showToast(tt('seller.promotions.your-offer-was-updated', { v0: String(editing) }));
      } else {
        await api('seller/coupons', {
          method: 'POST',
          body: JSON.stringify(buildSellerCouponBody(form, false)),
        });
        showToast(tt('seller.promotions.your-offer-was-created-at-your-store', { v0: String(form.code.trim().toUpperCase()) }));
      }
      setForm(emptySellerCouponForm()); setEditing(null);
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.promotions.could-not-save-the-offer'), true);
    } finally { setBusy(''); }
  }

  async function toggle(offer: SellerCouponOffer) {
    if (!reason.trim()) { showToast(tt('seller.promotions.write-the-disable-or-enable-reason-first'), true); return; }
    setBusy(offer.code);
    try {
      await api(`seller/coupons/${offer.code}/${offer.isActive ? 'deactivate' : 'activate'}`, {
        method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
      });
      showToast(offer.isActive ? tt('seller.promotions.your-offer-was-disabled', { v0: String(offer.code) }) : tt('seller.promotions.your-offer-was-enabled', { v0: String(offer.code) }));
      setReason('');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.promotions.could-not-change-the-offer-status'), true);
    } finally { setBusy(''); }
  }

  async function deactivateAll() {
    if (!reason.trim()) { showToast(tt('seller.promotions.write-the-disable-or-enable-reason-first'), true); return; }
    if (!window.confirm(tt('seller.promotions.deactivateAllConfirm'))) return;
    setBusy('deactivate-all');
    try {
      await api('seller/coupons/deactivate-all', {
        method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
      });
      showToast(tt('seller.promotions.deactivatedAll'));
      setReason('');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.promotions.could-not-change-the-offer-status'), true);
    } finally { setBusy(''); }
  }

  async function activateAll() {
    if (!reason.trim()) { showToast(tt('seller.promotions.write-the-disable-or-enable-reason-first'), true); return; }
    if (!window.confirm(tt('seller.promotions.activateAllConfirm'))) return;
    setBusy('activate-all');
    try {
      await api('seller/coupons/activate-all', {
        method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
      });
      showToast(tt('seller.promotions.activatedAll'));
      setReason('');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.promotions.could-not-change-the-offer-status'), true);
    } finally { setBusy(''); }
  }

  async function duplicate(offer: SellerCouponOffer) {
    const newCode = (duplicateCode[offer.code] ?? '').trim().toUpperCase();
    if (!newCode) { showToast(tt('seller.promotions.duplicateCodeRequired'), true); return; }
    if (!window.confirm(tt('seller.promotions.duplicateConfirm'))) return;
    setBusy(`duplicate-${offer.code}`);
    try {
      await api(`seller/coupons/${offer.code}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({
          newCode,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
      showToast(tt('seller.promotions.duplicatedDone'));
      setDuplicateCode({ ...duplicateCode, [offer.code]: '' });
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.promotions.could-not-change-the-offer-status'), true);
    } finally { setBusy(''); }
  }

  const scopeLabel = (o: SellerCouponOffer) => {
    const parts: string[] = [];
    if (o.scopeCategoryId) parts.push(tt('seller.promotions.category', { v0: String(dataText(categories.find((c) => c.id === o.scopeCategoryId)?.nameAr, categories.find((c) => c.id === o.scopeCategoryId)?.nameEn) || o.scopeCategoryId) }));
    if (o.scopeProductId) parts.push(tt('seller.promotions.product', { v0: String(dataText(products.find((p) => p.id === o.scopeProductId)?.nameAr, products.find((p) => p.id === o.scopeProductId)?.nameEn) || o.scopeProductId) }));
    return parts.length ? parts.join(' + ') : tt('seller.promotions.my-whole-store');
  };

  return (
    <>
      <div className="spread" style={{ margin: '22px 0 14px' }}>
        <h1 style={{ margin: 0, color: 'var(--green)' }}>{tt('seller.promotions.my-offers-and-coupons')}</h1>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
          {tt('seller.app.refresh')}</button>
      </div>
      <div className="alert-box" role="note">
        {tt('seller.promotions.every-offer-you-create-here-its-discount')}</div>
      {loadError && <div className="panel state" role="alert"><p>{loadError}</p></div>}

      <section className="panel" aria-label={tt('seller.promotions.my-offers-list')} style={{ marginTop: 16 }}>
        {offers.length === 0 ? (
          <p className="muted">{tt('seller.promotions.no-offers-yet-create-your-store-s')}</p>
        ) : offers.map((o) => (
          <div className="line" key={o.code} style={{ alignItems: 'flex-start' }}>
            <div>
              <b dir="ltr">{o.code}</b> — {dataText(o.titleAr, o.titleEn) || ''}
              {o.isDemo && <span className="demo"> {tt('seller.inventory.demo')}</span>}
              <div className="muted">
                {tt('seller.promotions.cap', { v0: String(COUPON_TYPE_LABEL[o.discountType]), v1: String(couponValueLabel(o)), v2: String(' · ') })}{o.maxDiscountYer === null ? tt('seller.promotions.no-cap') : yer(o.maxDiscountYer)}
                {tt('seller.promotions.minimum', { v0: String(' · '), v1: String(yer(o.minSubtotalYer)) })}{o.firstOrderOnly ? tt('seller.promotions.first-order-only') : ''}
                {' · '}{scopeLabel(o)}
                {' · '}{o.visibility === 'private' ? tt('seller.promotions.private-for-a-targeted-customer') : tt('seller.promotions.general')}
              </div>
              <div className="muted">
                {tt('seller.promotions.uses', { v0: String(o.redeemedCount) })}{o.usageLimitTotal !== null ? ` / ${o.usageLimitTotal}` : ''}
                {o.usageLimitPerCustomer !== null ? tt('seller.promotions.per-customer', { v0: String(o.usageLimitPerCustomer) }) : ''}
                {' · '}{dateTime(o.validFrom)} ← {dateTime(o.validUntil)}
                {' · '}{o.isActive ? tt('seller.promotions.enabled') : tt('seller.promotions.disabled')}
              </div>
            </div>
            <span className="row">
              <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
                onClick={() => { setEditing(o.code); setForm(sellerCouponFormFromOffer(o)); }}>
                {tt('seller.app.edit')}</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
                onClick={() => void toggle(o)}>
                {o.isActive ? tt('seller.promotions.disable') : tt('seller.promotions.enable')}
              </button>
              <input
                dir="ltr" aria-label={tt('seller.promotions.duplicateNewCode')}
                placeholder={tt('seller.promotions.duplicateNewCode')}
                value={duplicateCode[o.code] ?? ''}
                onChange={(e) => setDuplicateCode({ ...duplicateCode, [o.code]: e.target.value.toUpperCase() })}
              />
              <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy}
                title={tt('seller.promotions.duplicateNote')}
                onClick={() => void duplicate(o)}>
                {tt('seller.promotions.duplicate')}
              </button>
            </span>
          </div>
        ))}
        <p className="muted">{tt('seller.promotions.deactivateAllNote')}</p>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy || !offers.some((o) => o.isActive)}
          onClick={() => void deactivateAll()}>
          {tt('seller.promotions.deactivateAll')}
        </button>
        <p className="muted">{tt('seller.promotions.activateAllNote')}</p>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy || !offers.some((o) => !o.isActive)}
          onClick={() => void activateAll()}>
          {tt('seller.promotions.activateAll')}
        </button>
        <label className="field">{tt('seller.promotions.disable-enable-reason-required-and-audited')}<input value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder={tt('seller.promotions.example-offer-stock-ran-out')} />
        </label>
      </section>

      <section className="panel" aria-label={tt('seller.promotions.offer-form')} style={{ marginTop: 16 }}>
        <div className="spread">
          <h2 style={{ margin: 0 }}>{editing ? tt('seller.promotions.edit-my-offer', { v0: String(editing) }) : tt('seller.promotions.new-offer-at-my-store-s-expense')}</h2>
          {editing && (
            <button type="button" className="btn btn-ghost btn-sm"
              onClick={() => { setEditing(null); setForm(emptySellerCouponForm()); }}>
              {tt('seller.promotions.cancel-editing')}</button>
          )}
        </div>
        <div className="form-grid" style={{ marginTop: 14 }}>
          {!editing && (
            <label className="field">{tt('seller.promotions.code')}<input dir="ltr" value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} placeholder="MYSHOP10" />
            </label>
          )}
          <label className="field">{tt('seller.promotions.title-in-arabic')}<input value={form.titleAr} onChange={(e) => set('titleAr', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.title-in-english')}<input dir="ltr" value={form.titleEn} onChange={(e) => set('titleEn', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.type')}<select value={form.discountType} onChange={(e) => set('discountType', e.target.value)}>
              <option value="percent">{tt('seller.promotions.percentage')}</option>
              <option value="fixed">{tt('seller.promotions.fixed-amount')}</option>
              <option value="free_delivery">{tt('seller.promotions.free-delivery-only')}</option>
            </select>
          </label>
          {form.discountType === 'percent' && (
            <label className="field">{tt('seller.promotions.percent')}<input type="number" min={1} max={100} value={form.percentOff} onChange={(e) => set('percentOff', e.target.value)} />
            </label>
          )}
          {form.discountType === 'fixed' && (
            <label className="field">{tt('seller.promotions.fixed-amount-yer')}<input type="number" min={1} value={form.fixedDiscountYer} onChange={(e) => set('fixedDiscountYer', e.target.value)} />
            </label>
          )}
          <label className="field">{tt('seller.promotions.discount-cap-empty-no-cap')}<input type="number" min={1} value={form.maxDiscountYer} onChange={(e) => set('maxDiscountYer', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.minimum-total-of-my-eligible-products-yer')}<input type="number" min={0} value={form.minSubtotalYer} onChange={(e) => set('minSubtotalYer', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.specific-product-of-mine-optional')}<select value={form.scopeProductId} onChange={(e) => set('scopeProductId', e.target.value)}>
              <option value="">{tt('seller.promotions.all-my-store-products')}</option>
              {products.map((p) => <option key={p.id} value={p.id}>{dataText(p.nameAr, p.nameEn)}</option>)}
            </select>
          </label>
          <label className="field">{tt('seller.promotions.category-optional')}<select value={form.scopeCategoryId} onChange={(e) => set('scopeCategoryId', e.target.value)}>
              <option value="">{tt('seller.app.all-categories')}</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{dataText(c.nameAr, c.nameEn)}</option>)}
            </select>
          </label>
          <label className="field">{tt('seller.promotions.total-usage-limit-empty-no-limit')}<input type="number" min={1} value={form.usageLimitTotal} onChange={(e) => set('usageLimitTotal', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.per-customer-limit-empty-no-limit')}<input type="number" min={1} value={form.usageLimitPerCustomer} onChange={(e) => set('usageLimitPerCustomer', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.starts')}<input type="datetime-local" value={form.validFrom} onChange={(e) => set('validFrom', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.expires')}<input type="datetime-local" value={form.validUntil} onChange={(e) => set('validUntil', e.target.value)} />
          </label>
          <label className="field">{tt('seller.promotions.visibility')}<select value={form.visibility} onChange={(e) => set('visibility', e.target.value)}>
              <option value="public">{tt('seller.promotions.general')}</option>
              <option value="private">{tt('seller.promotions.private-for-a-targeted-customer')}</option>
            </select>
          </label>
          {form.visibility === 'private' && (
            <label className="field">{tt('seller.promotions.target-customer-phone')}<input dir="ltr" value={form.targetCustomerPhone} onChange={(e) => set('targetCustomerPhone', e.target.value)} placeholder="77xxxxxxx" />
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={form.freeDelivery} disabled={form.discountType === 'free_delivery'}
              onChange={(e) => set('freeDelivery', e.target.checked)} />
            {tt('seller.promotions.free-delivery-too-at-my-expense')}</label>
          <label className="check">
            <input type="checkbox" checked={form.firstOrderOnly}
              onChange={(e) => set('firstOrderOnly', e.target.checked)} />
            {tt('seller.promotions.first-order-only-2')}</label>
          <label className="field">{tt('seller.promotions.reason-for')}{editing ? tt('seller.promotions.editing-required') : tt('seller.promotions.creation')}
            <input value={form.reason} onChange={(e) => set('reason', e.target.value)} />
          </label>
        </div>
        <button type="button" className="btn btn-gold" disabled={!!busy} onClick={() => void submit()}>
          {editing ? tt('seller.promotions.save-edit') : tt('seller.promotions.create-offer-at-my-expense')}
        </button>
      </section>
    </>
  );
}
