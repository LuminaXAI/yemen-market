'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage, buildAdminCouponBody, couponFormFromOffer,
  couponValueLabel, dateTime, emptyCouponForm, yer,
  COUPON_BEARER_LABEL, COUPON_TYPE_LABEL,
  type CouponForm, type CouponOffer,
} from '@/lib/logic';

/**
 * الدفعة 19 للإدارة: عروض وكوبونات — إنشاء/تعديل/تعطيل/تفعيل
 * بسبب وتدقيق خادمي. كتابة العروض للمالك والمالية فقط
 * (promotions:write) والعمليات قراءة؛ الفرض في الخادم دائماً.
 * عروض الإدارة بتحمّل المنصة حصراً: لا فرض خصم على بائع.
 * FIRST10 تجريبي موسوم؛ لا عرض حقيقي إلا بقرار صاحب المشروع.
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

export default function AdminPromotions(
  { say, canWrite = false }: { say: (t: string, e?: boolean) => void; canWrite?: boolean },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  const [offers, setOffers] = useState<CouponOffer[]>([]);
  const [sellers, setSellers] = useState<Named[]>([]);
  const [categories, setCategories] = useState<Named[]>([]);
  const [form, setForm] = useState<CouponForm>(emptyCouponForm());
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [reason, setReason] = useState('');
  const [duplicateCode, setDuplicateCode] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [o, s, c] = await Promise.all([
        api<{ data: CouponOffer[] }>('admin/coupons'),
        api<{ data: Named[] }>('catalog/sellers').catch(() => ({ data: [] as Named[] })),
        api<{ data: Named[] }>('catalog/categories').catch(() => ({ data: [] as Named[] })),
      ]);
      setOffers(o.data); setSellers(s.data); setCategories(c.data);
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.promotions.could-not-load-offers'), true);
    }
  }, [say]);

  useEffect(() => { void load(); }, [load]);

  const set = <K extends keyof CouponForm>(key: K, value: CouponForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function submit() {
    setBusy('save');
    try {
      if (editing) {
        await api(`admin/coupons/${editing}`, {
          method: 'PATCH',
          body: JSON.stringify(buildAdminCouponBody(form, true)),
        });
        say(tt('admin.promotions.offer-edited-with-a-documented-reason', { v0: String(editing) }));
      } else {
        await api('admin/coupons', {
          method: 'POST',
          body: JSON.stringify(buildAdminCouponBody(form, false)),
        });
        say(tt('admin.promotions.offer-created-borne-by-the-platform', { v0: String(form.code.trim().toUpperCase()) }));
      }
      setForm(emptyCouponForm()); setEditing(null);
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.promotions.could-not-save-the-offer'), true);
    } finally { setBusy(''); }
  }

  async function toggle(offer: CouponOffer) {
    if (!reason.trim()) { say(tt('admin.promotions.write-the-disable-or-enable-reason-first'), true); return; }
    setBusy(offer.code);
    try {
      await api(`admin/coupons/${offer.code}/${offer.isActive ? 'deactivate' : 'activate'}`, {
        method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
      });
      say(offer.isActive ? tt('admin.promotions.offer-disabled', { v0: String(offer.code) }) : tt('admin.promotions.offer-enabled', { v0: String(offer.code) }));
      setReason('');
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.promotions.could-not-change-the-offer-status'), true);
    } finally { setBusy(''); }
  }

  async function duplicate(offer: CouponOffer) {
    const newCode = (duplicateCode[offer.code] ?? '').trim().toUpperCase();
    if (!newCode) { say(tt('admin.promotions.duplicateCodeRequired'), true); return; }
    if (!window.confirm(tt('admin.promotions.duplicateConfirm'))) return;
    setBusy(`duplicate-${offer.code}`);
    try {
      await api(`admin/coupons/${offer.code}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({ newCode, reason: reason.trim() || undefined }),
      });
      say(tt('admin.promotions.duplicatedDone'));
      setDuplicateCode({ ...duplicateCode, [offer.code]: '' });
      await load();
    } catch (e) {
      say(e instanceof Error ? e.message : tt('admin.promotions.duplicate'), true);
    } finally { setBusy(''); }
  }

  const scopeLabel = (o: CouponOffer) => {
    const parts: string[] = [];
    if (o.scopeSellerId) parts.push(tt('admin.promotions.seller', { v0: String(dataText(sellers.find((s) => s.id === o.scopeSellerId)?.nameAr, sellers.find((s) => s.id === o.scopeSellerId)?.nameEn) || o.scopeSellerId) }));
    if (o.scopeCategoryId) parts.push(tt('admin.promotions.category', { v0: String(dataText(categories.find((c) => c.id === o.scopeCategoryId)?.nameAr, categories.find((c) => c.id === o.scopeCategoryId)?.nameEn) || o.scopeCategoryId) }));
    if (o.scopeProductId) parts.push(tt('admin.promotions.product', { v0: String(o.scopeProductId) }));
    return parts.length ? parts.join(' + ') : tt('admin.promotions.whole-store');
  };

  return (
    <>
      <div className="panel">
        <div className="panelHead">
          <h3>{tt('admin.promotions.offers-coupons')}</h3>
          <span className="muted small">
            {tt('admin.promotions.a-platform-discount-does-not-reduce-the-seller')}</span>
        </div>
        {offers.length === 0 ? (
          <p className="muted">{tt('admin.promotions.no-offers-yet')}</p>
        ) : (
          <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.promotions.keyboard-horizontally-scrollable-table')}><table>
            <thead><tr>
              <th scope="col">{tt('admin.promotions.code')}</th><th scope="col">{tt('admin.promotions.address')}</th><th scope="col">{tt('admin.promotions.value')}</th><th scope="col">{tt('admin.promotions.cap-minimum')}</th>
              <th scope="col">{tt('admin.promotions.scope')}</th><th scope="col">{tt('admin.promotions.bearer-owner')}</th><th scope="col">{tt('admin.promotions.visibility')}</th>
              <th scope="col">{tt('admin.promotions.usage')}</th><th scope="col">{tt('admin.promotions.validity')}</th><th scope="col">{tt('admin.promotions.status')}</th><th scope="col">{tt('admin.promotions.action')}</th>
            </tr></thead>
            <tbody>
              {offers.map((o) => (
                <tr key={o.code}>
                  <td dir="ltr"><b>{o.code}</b>{o.isDemo && <span className="tag"> {tt('admin.promotions.demo')}</span>}</td>
                  <td>{dataText(o.titleAr, o.titleEn) || '—'}</td>
                  <td>{COUPON_TYPE_LABEL[o.discountType]}: {couponValueLabel(o)}</td>
                  <td>{o.maxDiscountYer === null ? tt('admin.promotions.no-cap') : yer(o.maxDiscountYer)} / {yer(o.minSubtotalYer)}{o.firstOrderOnly ? tt('admin.promotions.first-order') : ''}</td>
                  <td>{scopeLabel(o)}</td>
                  <td>{COUPON_BEARER_LABEL[o.discountBearer]} / {o.ownerType === 'admin' ? tt('admin.promotions.admin') : tt('admin.promotions.seller-2')}</td>
                  <td>{o.visibility === 'private' ? tt('admin.promotions.private-for-a-targeted-customer') : tt('admin.promotions.general')}</td>
                  <td>{o.redeemedCount}{o.usageLimitTotal !== null ? ` / ${o.usageLimitTotal}` : ''}{o.usageLimitPerCustomer !== null ? tt('admin.promotions.per-customer', { v0: String(o.usageLimitPerCustomer) }) : ''}</td>
                  <td className="small">{dateTime(o.validFrom)} ← {dateTime(o.validUntil)}</td>
                  <td>{o.isActive ? tt('admin.promotions.enabled') : tt('admin.promotions.disabled')}</td>
                  <td>
                    {canWrite && (
                      <span className="actions">
                        <button type="button" className="btn ghost small" disabled={!!busy}
                          onClick={() => { setEditing(o.code); setForm(couponFormFromOffer(o)); }}>
                          {tt('admin.promotions.edit')}</button>
                        <button type="button" className="btn ghost small" disabled={!!busy}
                          onClick={() => void toggle(o)}>
                          {o.isActive ? tt('admin.promotions.disable') : tt('admin.promotions.enable')}
                        </button>
                        {o.ownerType === 'admin' && (
                          <>
                            <input dir="ltr" aria-label={tt('admin.promotions.duplicateNewCode')}
                              placeholder={tt('admin.promotions.duplicateNewCode')}
                              value={duplicateCode[o.code] ?? ''}
                              onChange={(e) => setDuplicateCode({ ...duplicateCode, [o.code]: e.target.value.toUpperCase() })} />
                            <button type="button" className="btn ghost small" disabled={!!busy}
                              title={tt('admin.promotions.duplicateNote')}
                              onClick={() => void duplicate(o)}>
                              {tt('admin.promotions.duplicate')}
                            </button>
                          </>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {canWrite && (
          <>
            <label className="field">{tt('admin.promotions.disable-enable-reason-required-and-audited')}<input value={reason} onChange={(e) => setReason(e.target.value)}
                placeholder={tt('admin.promotions.example-demo-launch-campaign-ended')} />
            </label>
            <p className="muted">{tt('admin.promotions.deactivateAllAdminNote')}</p>
            <p className="muted">{tt('admin.promotions.activateAllAdminNote')}</p>
            <button type="button" className="btn ghost small" disabled={!!busy || reason.trim().length < 3}
              onClick={async () => { if (!window.confirm(tt('admin.promotions.deactivateAllAdmin'))) return; setBusy('deactivate-all'); try { await api('admin/coupons/deactivate-all', { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }); say(tt('admin.promotions.deactivateAllAdminDone')); setReason(''); await load(); } catch (e) { say(e instanceof Error ? e.message : tt('admin.promotions.deactivateAllAdmin'), true); } finally { setBusy(''); } }}>
              {tt('admin.promotions.deactivateAllAdmin')}</button>
            <button type="button" className="btn ghost small" disabled={!!busy || reason.trim().length < 3}
              onClick={async () => { if (!window.confirm(tt('admin.promotions.activateAllAdmin'))) return; setBusy('activate-all'); try { await api('admin/coupons/activate-all', { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }); say(tt('admin.promotions.activateAllAdminDone')); setReason(''); await load(); } catch (e) { say(e instanceof Error ? e.message : tt('admin.promotions.activateAllAdmin'), true); } finally { setBusy(''); } }}>
              {tt('admin.promotions.activateAllAdmin')}</button>
          </>
        )}
      </div>

      {canWrite ? (
        <div className="panel">
          <div className="panelHead">
            <h3>{editing ? tt('admin.promotions.edit-offer', { v0: String(editing) }) : tt('admin.promotions.new-offer-borne-by-the-platform')}</h3>
            {editing && (
              <button type="button" className="btn ghost small"
                onClick={() => { setEditing(null); setForm(emptyCouponForm()); }}>
                {tt('admin.promotions.cancel-editing')}</button>
            )}
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 12 }}>
            {!editing && (
              <label className="field">{tt('admin.promotions.code')}<input dir="ltr" value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} placeholder="WELCOME10" />
              </label>
            )}
            <label className="field">{tt('admin.promotions.title-in-arabic')}<input value={form.titleAr} onChange={(e) => set('titleAr', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.title-in-english')}<input dir="ltr" value={form.titleEn} onChange={(e) => set('titleEn', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.type')}<select value={form.discountType} onChange={(e) => set('discountType', e.target.value)}>
                <option value="percent">{tt('admin.promotions.percentage')}</option>
                <option value="fixed">{tt('admin.promotions.fixed-amount')}</option>
                <option value="free_delivery">{tt('admin.promotions.free-delivery-only')}</option>
              </select>
            </label>
            {form.discountType === 'percent' && (
              <label className="field">{tt('admin.promotions.percent')}<input type="number" min={1} max={100} value={form.percentOff} onChange={(e) => set('percentOff', e.target.value)} />
              </label>
            )}
            {form.discountType === 'fixed' && (
              <label className="field">{tt('admin.promotions.fixed-amount-yer')}<input type="number" min={1} value={form.fixedDiscountYer} onChange={(e) => set('fixedDiscountYer', e.target.value)} />
              </label>
            )}
            <label className="field">{tt('admin.promotions.discount-cap-empty-no-cap')}<input type="number" min={1} value={form.maxDiscountYer} onChange={(e) => set('maxDiscountYer', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.minimum-eligible-items-total-yer')}<input type="number" min={0} value={form.minSubtotalYer} onChange={(e) => set('minSubtotalYer', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.seller-scope-optional')}<select value={form.scopeSellerId} onChange={(e) => set('scopeSellerId', e.target.value)}>
                <option value="">{tt('admin.promotions.all-sellers')}</option>
                {sellers.map((s) => <option key={s.id} value={s.id}>{dataText(s.nameAr, s.nameEn)}</option>)}
              </select>
            </label>
            <label className="field">{tt('admin.promotions.category-scope-optional')}<select value={form.scopeCategoryId} onChange={(e) => set('scopeCategoryId', e.target.value)}>
                <option value="">{tt('admin.promotions.all-categories')}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{dataText(c.nameAr, c.nameEn)}</option>)}
              </select>
            </label>
            <label className="field">{tt('admin.promotions.product-scope-product-id-optional')}<input dir="ltr" value={form.scopeProductId} onChange={(e) => set('scopeProductId', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.total-usage-limit-empty-no-limit')}<input type="number" min={1} value={form.usageLimitTotal} onChange={(e) => set('usageLimitTotal', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.per-customer-limit-empty-no-limit')}<input type="number" min={1} value={form.usageLimitPerCustomer} onChange={(e) => set('usageLimitPerCustomer', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.starts')}<input type="datetime-local" value={form.validFrom} onChange={(e) => set('validFrom', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.expires')}<input type="datetime-local" value={form.validUntil} onChange={(e) => set('validUntil', e.target.value)} />
            </label>
            <label className="field">{tt('admin.promotions.visibility')}<select value={form.visibility} onChange={(e) => set('visibility', e.target.value)}>
                <option value="public">{tt('admin.promotions.general')}</option>
                <option value="private">{tt('admin.promotions.private-for-a-targeted-customer')}</option>
              </select>
            </label>
            {form.visibility === 'private' && (
              <label className="field">{tt('admin.promotions.target-customer-phone')}<input dir="ltr" value={form.targetCustomerPhone} onChange={(e) => set('targetCustomerPhone', e.target.value)} placeholder="77xxxxxxx" />
              </label>
            )}
            <label className="check">
              <input type="checkbox" checked={form.freeDelivery} disabled={form.discountType === 'free_delivery'}
                onChange={(e) => set('freeDelivery', e.target.checked)} />
              {tt('admin.promotions.free-delivery-too-on-the-platform')}</label>
            <label className="check">
              <input type="checkbox" checked={form.firstOrderOnly}
                onChange={(e) => set('firstOrderOnly', e.target.checked)} />
              {tt('admin.promotions.first-order-only')}</label>
            <label className="field">{tt('admin.promotions.reason')}{editing ? tt('admin.promotions.editing-required') : tt('admin.promotions.creation')}
              <input value={form.reason} onChange={(e) => set('reason', e.target.value)} />
            </label>
          </div>
          <p className="muted small">
            {tt('admin.promotions.calculation-order-eligible-items-discount-first-then-the')}</p>
          <button type="button" className="btn gold" disabled={!!busy} onClick={() => void submit()}>
            {editing ? tt('admin.promotions.save-edit') : tt('admin.promotions.create-offer')}
          </button>
        </div>
      ) : (
        <div className="panel"><p className="muted">
          {tt('admin.promotions.your-role-reads-offers-only-creation-editing-and')}</p></div>
      )}
    </>
  );
}
