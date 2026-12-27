'use client';
import { tt, dataText } from '@/lib/i18n';

import dynamic from 'next/dynamic';
/* الدفعة 31: أقسام ثانوية عند الحاجة */
import { useLanguage } from './language-client';
const SectionLoading=()=>{const{t}=useLanguage();return<div className="state" role="status" aria-live="polite" aria-busy="true">{t('common.loadingSection')}</div>};
const AccountSecurity=dynamic(()=>import('./account-security'),{loading:SectionLoading});
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
const SellerAfterSales=dynamic(()=>import('./after-sales'),{loading:SectionLoading});
const SellerPromotions=dynamic(()=>import('./promotions'),{loading:SectionLoading});
const SellerInventory=dynamic(()=>import('./inventory'),{loading:SectionLoading});
const SellerReports=dynamic(()=>import('./reports'),{loading:SectionLoading});
const SellerInvoices=dynamic(()=>import('./invoices'),{loading:SectionLoading});
import { ConsentPanel, ContentBanners, ContentFaqs, ContentFooterLinks } from './content';
const SellerSupport=dynamic(()=>import('./support'),{loading:SectionLoading});
const CategoryProposals=dynamic(()=>import('./category-proposals'),{loading:SectionLoading});
const SellerOnboarding=dynamic(()=>import('./onboarding'),{loading:SectionLoading});
const StoreSettings=dynamic(()=>import('./store-settings'),{loading:SectionLoading});
const SellerAnnouncements=dynamic(()=>import('./announcements'),{loading:SectionLoading});
const SellerProductQuestions=dynamic(()=>import('./product-questions'),{loading:SectionLoading});
const NotificationCenter=dynamic(()=>import('./notification-center'),{loading:SectionLoading});
import { wipePwaLocalData } from '@/lib/pwa';
import {
  apiErrorMessage,
  buildSellerProductsQuery,
  categoryOptionLabel,
  selectableCategories,
  canTransitionSellerOrder,
  dateTime,
  imageLinesToPayload,
  isAdminSuspended,
  isLowStock,
  minPrice,
  ORDER_LABEL,
  overviewStats,
  PAYMENT_METHOD_LABEL,
  PAYMENT_STATUS_LABEL,
  paymentBlocksSellerTransition,
  sellerPaymentHint,
  parseTags,
  PRODUCT_STATUS_LABEL,
  productImageSrc,
  productShareUrl,
  validateImageFile,
  SHIPMENT_LABEL,
  totalStock,
  validateProductForm,
  variantPrice,
  whatsAppShareUrl,
  yer,
  PAYABLE_STATUS_LABEL,
  SETTLEMENT_STATUS_LABEL,
  type SellerStatement,
  type Category,
  type ManagedProduct,
  type NotificationItem,
  type ProductImage,
  type OrderStatus,
  type SellerOrder,
  type User,
} from '@/lib/logic';

type Tab = 'overview' | 'products' | 'inventory' | 'orders' | 'finance' | 'invoices' | 'reports' | 'promotions' | 'afterSales' | 'support' | 'notifications' | 'security' | 'content' | 'categoryProposals' | 'onboarding' | 'storeSettings' | 'questions' | 'announcements';

const STORE_ORIGIN = process.env.NEXT_PUBLIC_STORE_ORIGIN ?? 'http://localhost:3002';

interface ApiResult<T> {
  ok: boolean;
  status: number;
  body: T;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await r.json().catch(() => ({}))) as T;
  return { ok: r.ok, status: r.status, body };
}

function must<T>(res: ApiResult<T>): T {
  if (!res.ok) throw new Error(apiErrorMessage(res.body));
  return res.body;
}

interface VariantRow {
  id?: string;
  sku: string;
  nameAr: string; 
  nameEn: string;
  priceDeltaYer: string;
  stock: string;
  isActive: boolean;
  attributes: Record<string, string>;
}

interface ProductForm {
  sku: string;
  categoryId: string;
  nameAr: string; 
  nameEn: string;
  descriptionAr: string; descriptionEn?: string | null;
  priceYer: string;
  lowStockThreshold: string;
  tags: string;
  images: string;
  variants: VariantRow[];
}

const emptyVariant = (): VariantRow => ({
  sku: '',
  nameAr: '',
  nameEn: '',
  priceDeltaYer: '0',
  stock: '0',
  isActive: true,
  attributes: {},
});

const emptyForm = (): ProductForm => ({
  sku: '',
  categoryId: '',
  nameAr: '',
  nameEn: '',
  descriptionAr: '',
  priceYer: '',
  lowStockThreshold: '5',
  tags: '',
  images: '',
  variants: [emptyVariant()],
});

export default function SellerApp() {
  const { t } = useLanguage(); // الدفعة 43: تنقل رئيسي وعناصر أساسية مترجمة
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  // الدفعة 42: اختصارات PWA تفتح القسم مباشرة عبر ?view=
  useEffect(() => { const viewParam42 = new URLSearchParams(window.location.search).get('view'); if (viewParam42 && ['overview','products','inventory','orders','finance','invoices','reports','promotions','afterSales','support','notifications','security','content','categoryProposals','onboarding'].includes(viewParam42)) setTab(viewParam42 as Tab); }, []);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [categories, setCategories] = useState<Category[]>([]);
  const [productsAll, setProductsAll] = useState<ManagedProduct[]>([]);
  const [ordersAll, setOrdersAll] = useState<SellerOrder[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [mainLoading, setMainLoading] = useState(false);
  const [mainError, setMainError] = useState('');

  const [productsList, setProductsList] = useState<ManagedProduct[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState('');
  const [pq, setPq] = useState('');
  const [pStatus, setPStatus] = useState('');
  const [pCategory, setPCategory] = useState('');
  const [pLowOnly, setPLowOnly] = useState(false);
  const [publishAllReason, setPublishAllReason] = useState('');
  const [publishAllBusy, setPublishAllBusy] = useState(false);
  const [unpublishAllReason, setUnpublishAllReason] = useState('');
  const [unpublishAllBusy, setUnpublishAllBusy] = useState(false);
  const [restoreAllReason, setRestoreAllReason] = useState('');
  const [restoreAllBusy, setRestoreAllBusy] = useState(false);
  const [archiveAllReason, setArchiveAllReason] = useState('');
  const [archiveAllBusy, setArchiveAllBusy] = useState(false);

  const [ordersList, setOrdersList] = useState<SellerOrder[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState('');
  const [oStatus, setOStatus] = useState('');
  const [oq, setOq] = useState('');
  const [expandedOrder, setExpandedOrder] = useState('');

  const [notifError, setNotifError] = useState('');
  const [busyId, setBusyId] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedProduct | null>(null);
  const [form, setForm] = useState<ProductForm>(emptyForm());
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [productImages, setProductImages] = useState<ProductImage[]>([]);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState('');

  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [reactivate, setReactivate] = useState(false);
  const [devOtp, setDevOtp] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');

  const showToast = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);

  const loadAll = useCallback(async () => {
    setMainLoading(true);
    setMainError('');
    try {
      const [products, orders, notifs, cats] = await Promise.all([
        api<{ data: ManagedProduct[] }>('seller/products'),
        api<{ data: SellerOrder[] }>('seller/orders?pageSize=100'),
        api<{ data: { unreadCount: number } }>('notifications/unread-count'),
        api<{ data: Category[] }>('catalog/categories'),
      ]);
      setProductsAll(must(products).data ?? []);
      setOrdersAll(must(orders).data ?? []);
      setUnreadCount(must(notifs).data?.unreadCount ?? 0);
      setCategories(must(cats).data ?? []);
    } catch (e) {
      setMainError(e instanceof Error ? e.message : tt('seller.app.could-not-load-dashboard-data'));
    } finally {
      setMainLoading(false);
    }
  }, []);

  const loadProducts = useCallback(async () => {
    setProductsLoading(true);
    setProductsError('');
    try {
      const query = buildSellerProductsQuery({
        q: pq,
        status: pStatus,
        categoryId: pCategory,
        lowStockOnly: pLowOnly,
      });
      const res = await api<{ data: ManagedProduct[] }>(`seller/products${query}`);
      setProductsList(must(res).data ?? []);
    } catch (e) {
      setProductsError(e instanceof Error ? e.message : tt('seller.app.could-not-load-products'));
    } finally {
      setProductsLoading(false);
    }
  }, [pq, pStatus, pCategory, pLowOnly]);

  const loadOrders = useCallback(async () => {
    setOrdersLoading(true);
    setOrdersError('');
    try {
      const params = new URLSearchParams({ pageSize: '100' });
      if (oStatus) params.set('status', oStatus);
      if (oq.trim()) params.set('q', oq.trim());
      const res = await api<{ data: SellerOrder[] }>(`seller/orders?${params.toString()}`);
      setOrdersList(must(res).data ?? []);
    } catch (e) {
      setOrdersError(e instanceof Error ? e.message : tt('seller.app.could-not-load-orders'));
    } finally {
      setOrdersLoading(false);
    }
  }, [oStatus, oq]);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await api<{ data: { unreadCount: number } }>(
        'notifications/unread-count',
      );
      setUnreadCount(must(res).data?.unreadCount ?? 0);
    } catch { /* العداد يبقى كما هو */ }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await api<{ data: User }>('auth/me');
        if (res.ok && res.body.data?.role === 'seller') {
          setUser(res.body.data);
          await loadAll();
        }
      } catch {
        /* بلا جلسة: تظهر شاشة الدخول */
      } finally {
        setAuthChecked(true);
      }
    })();
  }, [loadAll]);

  useEffect(() => {
    if (!user || tab !== 'products' || formOpen) return;
    const t = setTimeout(() => void loadProducts(), 300);
    return () => clearTimeout(t);
  }, [user, tab, formOpen, loadProducts]);

  useEffect(() => {
    if (!user || tab !== 'orders') return;
    const t = setTimeout(() => void loadOrders(), 300);
    return () => clearTimeout(t);
  }, [user, tab, loadOrders]);

  const stats = useMemo(() => overviewStats(productsAll, ordersAll), [productsAll, ordersAll]);
  const lowStockProducts = useMemo(() => productsAll.filter(isLowStock), [productsAll]);
  const categoryName = useCallback(
    (id: string) => dataText(categories.find((c) => c.id === id)?.nameAr, categories.find((c) => c.id === id)?.nameEn) || id,
    [categories],
  );

  async function requestOtp() {
    setLoginBusy(true);
    setLoginError('');
    try {
      const res = await api<{ data: { devOtp?: string } }>('auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ phone: phone.trim() }),
      });
      const body = must(res);
      setOtpSent(true);
      setDevOtp(body.data?.devOtp ?? '');
      showToast(tt('seller.app.verification-code-requested'));
    } catch (e) {
      setLoginError(e instanceof Error ? e.message : tt('seller.app.could-not-request-the-code'));
    } finally {
      setLoginBusy(false);
    }
  }

  async function verifyOtp() {
    setLoginBusy(true);
    setLoginError('');
    try {
      const res = await api<{ data: { user: User } }>('auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ phone: phone.trim(), code: otp.trim(), reactivate }),
      });
      const body = must(res);
      setUser(body.data.user);
      setOtp('');
      setDevOtp('');
      setOtpSent(false);
      await loadAll();
      showToast(tt('seller.app.welcome-to-the-seller-dashboard'));
    } catch (e) {
      setLoginError(e instanceof Error ? e.message : tt('seller.app.could-not-sign-in'));
    } finally {
      setLoginBusy(false);
    }
  }

  async function logout() {
    await api('auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined);
    await wipePwaLocalData();
    setUser(null);
    setProductsAll([]);
    setOrdersAll([]);
    setUnreadCount(0);
    setTab('overview');
    setFormOpen(false);
    showToast(tt('seller.app.signed-out'));
  }

  async function refreshAfterProductChange() {
    await Promise.all([loadAll(), loadProducts()]);
  }

  async function productAction(
    product: ManagedProduct,
    action: 'publish' | 'unpublish' | 'suspend' | 'delete',
  ) {
    if (action === 'delete' && !window.confirm(tt('seller.app.permanently-delete-from-your-store', { v0: String(dataText(product.nameAr, product.nameEn)) }))) return;
    if (action === 'suspend' && !window.confirm(tt('seller.app.temporarily-suspend-from-sale', { v0: String(dataText(product.nameAr, product.nameEn)) }))) return;
    setBusyId(product.id);
    try {
      const res =
        action === 'delete'
          ? await api(`seller/products/${encodeURIComponent(product.id)}`, { method: 'DELETE' })
          : await api(`seller/products/${encodeURIComponent(product.id)}/${action}`, {
              method: 'POST',
              body: '{}',
            });
      must(res);
      const messages = {
        publish: tt('seller.app.product-published-in-the-store'),
        unpublish: tt('seller.app.product-hidden-and-moved-to-draft'),
        suspend: tt('seller.app.product-suspended-from-sale'),
        delete: tt('seller.app.product-deleted'),
      } as const;
      showToast(messages[action]);
      await refreshAfterProductChange();
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.app.could-not-complete-the-action'), true);
    } finally {
      setBusyId('');
    }
  }

  function openCreate() {
    setEditing(null);
    setProductImages([]);
    setImageError('');
    setForm({ ...emptyForm(), categoryId: selectableCategories(categories)[0]?.id ?? '' });
    setFormErrors([]);
    setFormOpen(true);
  }

  function openEdit(product: ManagedProduct) {
    setEditing(product);
    setProductImages(product.images ?? []);
    setImageError('');
    setForm({
      sku: product.sku,
      categoryId: product.categoryId,
      nameAr: product.nameAr,
      nameEn: product.nameEn ?? '',
      descriptionAr: product.descriptionAr ?? '',
      priceYer: String(product.priceYer),
      lowStockThreshold: String(product.lowStockThreshold),
      tags: (product.tags ?? []).join(tt('seller.app.text')),
      images: (product.images ?? [])
        .filter((img) => !img.mimeType)
        .map((img) => img.url ?? img.storageKey ?? '')
        .filter(Boolean)
        .join('\n'),
      variants: product.variants.length
        ? product.variants.map((v) => ({
            id: v.id,
            sku: v.sku,
            nameAr: v.nameAr,
            nameEn: v.nameEn ?? '',
            priceDeltaYer: String(v.priceDeltaYer),
            stock: String(v.stock),
            isActive: v.isActive !== false,
            attributes: v.attributes ?? {},
          }))
        : [emptyVariant()],
    });
    setFormErrors([]);
    setFormOpen(true);
  }


  async function uploadImageFiles(files: FileList | null) {
    if (!files?.length) return;
    setImageBusy(true);
    setImageError('');
    try {
      for (const file of Array.from(files)) {
        const invalid = validateImageFile(file);
        if (invalid) throw new Error(invalid);
        if (productImages.length >= 10) throw new Error(tt('seller.app.maximum-10-images-per-product'));
        const intentRes = await api<{
          data: { uploadUrl: string };
        }>('seller/product-images/upload-intent', {
          method: 'POST',
          body: JSON.stringify({
            declaredSizeBytes: file.size,
            declaredMimeType: file.type,
            ...(editing ? { productId: editing.id } : {}),
            altAr: form.nameAr.trim() || undefined,
            altEn: form.nameEn.trim() || undefined,
          }),
        });
        const intent = must(intentRes).data;
        const put = await fetch(`/api${intent.uploadUrl}`, {
          method: 'PUT',
          headers: { 'content-type': file.type },
          body: file,
        });
        const putBody = (await put.json().catch(() => ({}))) as {
          data?: ProductImage;
        };
        if (!put.ok || !putBody.data) {
          throw new Error(apiErrorMessage(putBody, tt('seller.app.could-not-upload-the-image')));
        }
        setProductImages((prev) => [...prev, putBody.data as ProductImage]);
      }
      showToast(editing ? tt('seller.app.image-uploaded-to-the-product') : tt('seller.app.image-uploaded-and-will-be-linked-when'));
    } catch (e) {
      setImageError(e instanceof Error ? e.message : tt('seller.app.could-not-upload-the-image'));
    } finally {
      setImageBusy(false);
    }
  }

  async function moveImage(index: number, delta: number) {
    const next = [...productImages];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setProductImages(next);
    if (!editing) return;
    setImageBusy(true);
    setImageError('');
    try {
      const res = await api<{ data: ProductImage[] }>(
        `seller/products/${encodeURIComponent(editing.id)}/images/reorder`,
        {
          method: 'POST',
          body: JSON.stringify({ imageIds: next.map((i) => i.id).filter(Boolean) }),
        },
      );
      setProductImages(must(res).data ?? next);
    } catch (e) {
      setProductImages(productImages);
      setImageError(e instanceof Error ? e.message : tt('seller.app.could-not-reorder-images'));
    } finally {
      setImageBusy(false);
    }
  }

  async function removeImage(image: ProductImage) {
    if (!image.id) return;
    if (!window.confirm(tt('seller.app.permanently-delete-this-image-from-the-product'))) return;
    setImageBusy(true);
    setImageError('');
    try {
      must(
        await api(`seller/product-images/${encodeURIComponent(image.id)}`, {
          method: 'DELETE',
        }),
      );
      setProductImages((prev) => prev.filter((i) => i.id !== image.id));
      showToast(tt('seller.app.image-deleted'));
    } catch (e) {
      setImageError(e instanceof Error ? e.message : tt('seller.app.could-not-delete-the-image'));
    } finally {
      setImageBusy(false);
    }
  }

  async function saveForm(mode: 'draft' | 'published' | 'keep') {
    const publishCheck =
      mode === 'published' || (mode === 'keep' && editing?.status === 'published');
    const errors = validateProductForm({
      ...form,
      status: publishCheck ? 'published' : 'draft',
    });
    setFormErrors(errors);
    if (errors.length) return;
    const payload = {
      sku: form.sku.trim(),
      categoryId: form.categoryId,
      nameAr: form.nameAr.trim(),
      nameEn: form.nameEn.trim(),
      descriptionAr: form.descriptionAr.trim(),
      priceYer: Number(form.priceYer),
      lowStockThreshold: Number(form.lowStockThreshold || 5),
      tags: parseTags(form.tags),
      images: imageLinesToPayload(form.images),
      variants: form.variants.map((v) => ({
        ...(editing && v.id ? { id: v.id } : {}),
        sku: v.sku.trim(),
        nameAr: v.nameAr.trim(),
        nameEn: v.nameEn.trim(),
        priceDeltaYer: Number(v.priceDeltaYer || 0),
        stock: Number(v.stock),
        isActive: v.isActive,
        attributes: v.attributes,
      })),
    };
    setSaving(true);
    try {
      if (!editing) {
        const pendingImages = productImages.filter((i) => i.id && i.status === 'pending');
        const res = await api<{ data: ManagedProduct }>('seller/products', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            status:
              mode === 'published' && pendingImages.length === 0
                ? 'published'
                : 'draft',
          }),
        });
        const created = must(res).data;
        for (const image of pendingImages) {
          must(
            await api(`seller/product-images/${encodeURIComponent(image.id as string)}/attach`, {
              method: 'POST',
              body: JSON.stringify({ productId: created.id }),
            }),
          );
        }
        if (mode === 'published' && pendingImages.length > 0) {
          must(
            await api(`seller/products/${encodeURIComponent(created.id)}/publish`, {
              method: 'POST',
              body: '{}',
            }),
          );
        }
        showToast(mode === 'published' ? tt('seller.app.product-created-and-published') : tt('seller.app.product-saved-as-draft'));
      } else {
        const id = encodeURIComponent(editing.id);
        must(await api(`seller/products/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }));
        if (mode === 'published' && editing.status !== 'published') {
          must(await api(`seller/products/${id}/publish`, { method: 'POST', body: '{}' }));
          showToast(tt('seller.app.changes-saved-and-product-published'));
        } else if (mode === 'draft' && editing.status === 'published') {
          must(await api(`seller/products/${id}/unpublish`, { method: 'POST', body: '{}' }));
          showToast(tt('seller.app.changes-saved-and-product-hidden-as-draft'));
        } else {
          showToast(tt('seller.app.changes-saved'));
        }
      }
      setFormOpen(false);
      setEditing(null);
      await refreshAfterProductChange();
    } catch (e) {
      setFormErrors([e instanceof Error ? e.message : tt('seller.app.could-not-save-the-product')]);
    } finally {
      setSaving(false);
    }
  }

  async function transitionOrder(order: SellerOrder) {
    const next = canTransitionSellerOrder(order.status);
    if (!next) return;
    if (paymentBlocksSellerTransition(order)) {
      showToast(tt('seller.app.no-confirming-or-preparing-before-admin-approves'), true);
      return;
    }
    setBusyId(order.id);
    try {
      const res = await api(`orders/${encodeURIComponent(order.id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      must(res);
      showToast(next === 'confirmed' ? tt('seller.app.order-confirmed') : tt('seller.app.order-preparation-started'));
      await Promise.all([loadAll(), loadOrders()]);
    } catch (e) {
      showToast(e instanceof Error ? e.message : tt('seller.app.could-not-change-the-order-status'), true);
    } finally {
      setBusyId('');
    }
  }

  async function copyShareLink(product: ManagedProduct) {
    const url = productShareUrl(product.id, STORE_ORIGIN);
    try {
      await navigator.clipboard.writeText(url);
      showToast(tt('seller.app.product-link-copied'));
    } catch {
      showToast(tt('seller.app.product-link', { v0: String(url) }));
    }
  }

  const sellerName = user?.nameAr?.trim() || user?.phone || '';

  function stockLine(product: ManagedProduct) {
    const total = totalStock(product);
    if (total === 0) return <span className="stock-out">{tt('seller.app.out-of-stock')}</span>;
    if (isLowStock(product)) return <span className="stock-low">{tt('seller.app.low-stock-left', { v0: String(total) })}</span>;
    return <span className="stock-ok">{tt('seller.app.stock', { v0: String(total) })}</span>;
  }

  function renderProductCard(product: ManagedProduct) {
    const adminSuspended = isAdminSuspended(product);
    const busy = busyId === product.id;
    return (
      <article className="card" key={product.id}>
        <div className="spread">
          <span className={`status status-${product.status}`}>
            {PRODUCT_STATUS_LABEL[product.status]}
            {product.status === 'suspended'
              ? product.suspendedBy === 'admin'
                ? tt('seller.app.by-admin')
                : tt('seller.app.suspended-by-you')
              : ''}
          </span>
          {product.isDemo && <span className="demo">{tt('seller.app.demo-data')}</span>}
        </div>
        {product.images?.[0] && productImageSrc(product.images[0], 'thumb') && (
          <img
            src={productImageSrc(product.images[0], 'thumb')}
            alt={dataText(product.images[0].altAr ?? product.nameAr, product.images[0].altEn ?? product.nameEn)}
            width={640}
            height={280}
            loading="lazy"
            decoding="async"
            style={{ width: '100%', height: 140, aspectRatio: '16 / 7', objectFit: 'cover', borderRadius: 14, marginTop: 10 }}
          />
        )}
        <h3>{dataText(product.nameAr, product.nameEn)}</h3>
        <span className="muted">
          {categoryName(product.categoryId)} · <span dir="ltr">{product.sku}</span>
        </span>
        <span className="price">{yer(minPrice(product))}</span>
        {stockLine(product)}
        {adminSuspended && (
          <p className="suspend-reason" role="alert">
            {tt('seller.app.admin-suspended-this-product')}{dataText(product.suspensionReasonAr, product.suspensionReasonEn) ? `: ${dataText(product.suspensionReasonAr, product.suspensionReasonEn)}` : ''}{tt('seller.app.you-cannot-republish-it-until-admin-lifts')}</p>
        )}
        <div className="card-actions">
          {product.status !== 'published' && (
            <button
              type="button"
              className="btn btn-gold btn-sm"
              disabled={busy || adminSuspended}
              title={adminSuspended ? tt('seller.app.suspended-by-admin-publishing-is-blocked-until') : undefined}
              onClick={() => void productAction(product, 'publish')}
            >
              {tt('seller.app.publish')}</button>
          )}
          {product.status === 'published' && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => void productAction(product, 'unpublish')}
            >
              {tt('seller.app.hide')}</button>
          )}
          {product.status !== 'suspended' && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => void productAction(product, 'suspend')}
            >
              {tt('seller.app.self-suspend')}</button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => openEdit(product)}
          >
            {tt('seller.app.edit')}</button>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={busy}
            onClick={() => void productAction(product, 'delete')}
          >
            {tt('seller.app.delete')}</button>
        </div>
        {product.status === 'published' && (
          <div className="card-actions" aria-label={tt('seller.app.share', { v0: String(dataText(product.nameAr, product.nameEn)) })}>
            <a
              className="btn btn-ghost btn-sm"
              href={productShareUrl(product.id, STORE_ORIGIN)}
              target="_blank"
              rel="noreferrer"
            >
              {tt('seller.app.preview-as-the-customer-sees-it')}</a>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void copyShareLink(product)}
            >
              {tt('seller.app.copy-link')}</button>
            <a
              className="btn btn-ghost btn-sm"
              href={whatsAppShareUrl(product, STORE_ORIGIN)}
              target="_blank"
              rel="noreferrer"
            >
              {tt('seller.app.share-on-whatsapp')}</a>
          </div>
        )}
      </article>
    );
  }

  function renderOrderCard(order: SellerOrder) {
    const next = canTransitionSellerOrder(order.status);
    const expanded = expandedOrder === order.id;
    return (
      <article className="panel" key={order.id}>
        <div className="spread">
          <div>
            <span className="order-num">{order.orderNumber}</span>
            <div className="muted">
              {dateTime(order.createdAt)} · {order.governorateCode} / {order.districtCode}
            </div>
          </div>
          <span className="status status-order">{ORDER_LABEL[order.status]}</span>
        </div>
        <div className="spread" style={{ marginTop: 8 }}>
          <span>
            {tt('seller.app.your-store-items-total')}<b className="price">{yer(order.sellerSubtotalYer)}</b>
          </span>
          <span className="muted">
            {tt('seller.app.shipment', { v0: String(' ') })}{order.shipmentStatus
              ? (SHIPMENT_LABEL[order.shipmentStatus] ?? order.shipmentStatus)
              : tt('seller.app.no-shipment-yet')}
          </span>
        </div>
        <div className="spread" style={{ marginTop: 8 }}>
          <span>
            {tt('seller.app.payment')}<b>{PAYMENT_METHOD_LABEL[order.paymentMethod ?? 'cod']}</b>
            {order.paymentStatus ? ` — ${PAYMENT_STATUS_LABEL[order.paymentStatus]}` : ''}
          </span>
        </div>
        {order.deliveryFee && (
          <p className="muted">
            {tt('seller.app.order-delivery-fee')}<b>{order.deliveryFee.chargedFeeYer === 0 ? tt('seller.app.free') : yer(order.deliveryFee.chargedFeeYer)}</b>
            {order.deliveryFee.freeThresholdYer !== null
              ? tt('seller.app.free-threshold', { v0: String(yer(order.deliveryFee.freeThresholdYer)) })
              : tt('seller.app.no-free-delivery-threshold')}
            {order.deliveryFee.isDemo ? tt('seller.app.labelled-demo-rule') : ''} — {dataText(order.deliveryFee.noteAr, order.deliveryFee.noteEn)}
            {order.deliveryFee.returnFeeBearerSellerFault
              ? tt('seller.app.if-a-return-is-due-to-seller', { v0: String(order.deliveryFee.returnFeeBearerSellerFault === 'seller' ? tt('seller.app.seller') : order.deliveryFee.returnFeeBearerSellerFault === 'platform' ? tt('seller.app.the-platform') : tt('seller.app.customer')) })
              : ''}
          </p>
        )}
        {sellerPaymentHint(order) && <p className="muted">{sellerPaymentHint(order)}</p>}
        <div className="card-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={expanded}
            onClick={() => setExpandedOrder(expanded ? '' : order.id)}
          >
            {expanded ? tt('seller.app.hide-details') : tt('seller.app.your-items-details')}
          </button>
          {next && (
            <button
              type="button"
              className="btn btn-gold btn-sm"
              disabled={busyId === order.id || paymentBlocksSellerTransition(order)}
              title={
                paymentBlocksSellerTransition(order)
                  ? tt('seller.app.locked-until-admin-approves-the-transfer-receipt')
                  : undefined
              }
              onClick={() => void transitionOrder(order)}
            >
              {paymentBlocksSellerTransition(order)
                ? tt('seller.app.waiting-for-payment-approval')
                : next === 'confirmed'
                  ? tt('seller.app.confirm-order')
                  : tt('seller.app.start-preparing')}
            </button>
          )}
        </div>
        {expanded && (
          <div>
            {order.items.map((item) => (
              <div className="line" key={`${item.productId}-${item.variantId}`}>
                <span>
                  {dataText(item.productNameAr, item.productNameEn) || item.productId}
                  {dataText(item.variantNameAr, item.variantNameEn) ? ` — ${dataText(item.variantNameAr, item.variantNameEn)}` : ''} × {item.quantity}
                </span>
                <span>
                  {yer(item.unitPriceYer)} · <b>{yer(item.lineTotalYer)}</b>
                </span>
              </div>
            ))}
            <div className="line">
              <b>{tt('seller.app.your-store-items-total-2')}</b>
              <b>{yer(order.sellerSubtotalYer)}</b>
            </div>
            <p className="muted">
              {tt('seller.app.last-updated-customer-data-delivery-code-transfer', { v0: String(dateTime(order.updatedAt)) })}</p>
          </div>
        )}
      </article>
    );
  }

  if (!authChecked) {
    return (
      <main id="main" className="wrap" style={{ paddingTop: 28 }}>
        <div className="skeleton" aria-label={tt('seller.app.loading')} />
      </main>
    );
  }

  if (!user) {
    return (
      <>
        <header className="topbar">
          <div className="wrap topbar-in">
            <div className="brand">
              <span className="brand-mark" aria-hidden>
                🏪
              </span>
              <span>
                {t('app.seller')}<small>{t('app.store')}</small>
              </span>
            </div>
          </div>
        </header>
        <main id="main" className="wrap">
          <section className="panel login" aria-labelledby="login-title">
            <h2 id="login-title">{tt('seller.app.seller-sign-in')}</h2>
            <p className="muted">
              {tt('seller.app.sign-in-with-your-yemeni-phone-number')}</p>
            {loginError && (
              <div className="errors" role="alert">
                {loginError}
              </div>
            )}
            <label className="field" htmlFor="phone">
              {tt('seller.app.yemeni-phone-number')}<input
                id="phone"
                dir="ltr"
                inputMode="tel"
                autoComplete="tel"
                placeholder="7xxxxxxxx"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
            {!otpSent ? (
              <button
                type="button"
                className="btn btn-gold"
                disabled={loginBusy || phone.trim().length < 9}
                onClick={() => void requestOtp()}
              >
                {tt('seller.app.request-verification-code')}</button>
            ) : (
              <>
                {devOtp && (
                  <div className="otp-box" role="status">
                    <div>{tt('seller.app.demo-code-for-testing-only-no-real')}</div>
                    <div className="otp-code">{devOtp}</div>
                  </div>
                )}
                <label className="field" htmlFor="otp">
                  {tt('seller.app.verification-code-6-digits')}<input
                    id="otp"
                    dir="ltr"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="••••••"
                    value={otp}
                    onChange={(e) => setOtp(e.target.value)}
                  />
                </label>
                <label className="row">
                  <input type="checkbox" checked={reactivate}
                    onChange={(e) => setReactivate(e.target.checked)} />
                  <span>{tt('seller.app.my-account-is-deactivated-or-pending-deletion')}</span>
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-gold"
                    disabled={loginBusy || otp.trim().length !== 6}
                    onClick={() => void verifyOtp()}
                  >
                    {tt('seller.app.sign-in')}</button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={loginBusy}
                    onClick={() => void requestOtp()}
                  >
                    {tt('seller.app.request-a-new-code')}</button>
                </div>
              </>
            )}
          </section>
        </main>
        {toast && (
          <div className={`toast${toast.err ? ' err' : ''}`} role="status" aria-live="polite">
            {toast.msg}
          </div>
        )}
      </>
    );
  }

  const tabs: { id: Tab }[] = [{ id: 'overview' }, { id: 'products' }, { id: 'inventory' }, { id: 'orders' }, { id: 'finance' }, { id: 'invoices' }, { id: 'reports' }, { id: 'promotions' }, { id: 'afterSales' }, { id: 'questions' }, { id: 'support' }, { id: 'notifications' }, { id: 'content' }, { id: 'categoryProposals' }, { id: 'onboarding' }, { id: 'storeSettings' }, { id: 'announcements' }, { id: 'security' }];

  function setField<K extends keyof ProductForm>(key: K, value: ProductForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function setVariant(index: number, patch: Partial<VariantRow>) {
    setForm((prev) => ({
      ...prev,
      variants: prev.variants.map((v, i) => (i === index ? { ...v, ...patch } : v)),
    }));
  }

  function renderProductForm() {
    const adminSuspended = editing ? isAdminSuspended(editing) : false;
    const basePrice = Number(form.priceYer) || 0;
    return (
      <section aria-labelledby="product-form-title" style={{ marginTop: 22 }}>
        <div className="spread" style={{ marginBottom: 14 }}>
          <h1 id="product-form-title" style={{ margin: 0, color: 'var(--green)' }}>
            {editing ? tt('seller.app.edit-2', { v0: String(dataText(editing.nameAr, editing.nameEn)) }) : tt('seller.app.new-product')}
          </h1>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setFormOpen(false);
              setEditing(null);
            }}
          >
            {tt('seller.app.back-to-my-products')}</button>
        </div>

        {adminSuspended && editing && (
          <p className="suspend-reason" role="alert">
            {tt('seller.app.this-product-is-suspended-by-admin')}{dataText(editing.suspensionReasonAr, editing.suspensionReasonEn) ? `: ${dataText(editing.suspensionReasonAr, editing.suspensionReasonEn)}` : ''}{tt('seller.app.you-can-save-changes-but-publishing-is')}</p>
        )}
        {formErrors.length > 0 && (
          <div className="errors" role="alert">
            <b>{tt('seller.app.review-the-following-before-saving')}</b>
            <ul>
              {formErrors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="panel">
          <div className="form-grid">
            <label className="field" htmlFor="f-sku">
              {tt('seller.app.product-sku')}<input
                id="f-sku"
                dir="ltr"
                placeholder="HONEY-1"
                value={form.sku}
                onChange={(e) => setField('sku', e.target.value)}
              />
              <small>{tt('seller.app.latin-letters-and-numbers-with-only')}</small>
            </label>
            <label className="field" htmlFor="f-category">
              {tt('seller.app.category')}<select
                id="f-category"
                value={form.categoryId}
                onChange={(e) => setField('categoryId', e.target.value)}
              >
                <option value="">{tt('seller.app.choose-a-published-category-available-to-sellers')}</option>
                {selectableCategories(categories).map((c) => (
                  <option key={c.id} value={c.id}>
                    {categoryOptionLabel(c)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" htmlFor="f-name-ar">
              {tt('seller.app.name-in-arabic')}<input
                id="f-name-ar"
                placeholder={tt('seller.app.yemeni-sidr-honey')}
                value={form.nameAr}
                onChange={(e) => setField('nameAr', e.target.value)}
              />
            </label>
            <label className="field" htmlFor="f-name-en">
              {tt('seller.app.name-in-english-optional')}<input
                id="f-name-en"
                dir="ltr"
                placeholder="Yemeni Sidr Honey"
                value={form.nameEn}
                onChange={(e) => setField('nameEn', e.target.value)}
              />
            </label>
            <label className="field" htmlFor="f-price">
              {tt('seller.app.base-price-yemeni-rials')}<input
                id="f-price"
                dir="ltr"
                inputMode="numeric"
                placeholder="10000"
                value={form.priceYer}
                onChange={(e) => setField('priceYer', e.target.value)}
              />
            </label>
            <label className="field" htmlFor="f-threshold">
              {tt('seller.app.low-stock-alert-threshold')}<input
                id="f-threshold"
                dir="ltr"
                inputMode="numeric"
                value={form.lowStockThreshold}
                onChange={(e) => setField('lowStockThreshold', e.target.value)}
              />
              <small>{tt('seller.app.you-are-alerted-when-an-active-variant')}</small>
            </label>
          </div>
          <label className="field" htmlFor="f-desc">
            {tt('seller.app.description-in-arabic')}<textarea
              id="f-desc"
              rows={3}
              value={form.descriptionAr}
              onChange={(e) => setField('descriptionAr', e.target.value)}
            />
          </label>
          <label className="field" htmlFor="f-tags">
            {tt('seller.app.keywords-comma-separated')}<input
              id="f-tags"
              placeholder={tt('seller.app.honey-sidr-natural')}
              value={form.tags}
              onChange={(e) => setField('tags', e.target.value)}
            />
          </label>
          <div className="field">
            <span id="f-images-label">{tt('seller.app.product-images-from-your-device')}</span>
            <input
              id="f-images-file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={imageBusy || productImages.length >= 10}
              aria-labelledby="f-images-label"
              onChange={(e) => {
                void uploadImageFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <small>
              {tt('seller.app.jpeg-png-or-webp-up-to-5')}{imageBusy ? tt('seller.app.uploading-image') : ''}
            </small>
            {imageError && (
              <div className="errors" role="alert">
                {imageError}
              </div>
            )}
            {productImages.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  gap: 10,
                  flexWrap: 'wrap',
                  marginTop: 10,
                }}
              >
                {productImages.map((image, index) => {
                  const src = productImageSrc(image, 'thumb');
                  return (
                    <figure
                      key={image.id ?? `legacy-${index}`}
                      style={{ margin: 0, width: 104, textAlign: 'center' }}
                    >
                      {src ? (
                        <img
                          src={src}
                          alt={dataText(image.altAr || form.nameAr, image.altEn || form.nameEn) || tt('seller.app.product-image')}
                          width={104}
                          height={84}
                          loading="lazy"
                          decoding="async"
                          style={{
                            width: 104,
                            height: 84,
                            objectFit: 'cover',
                            borderRadius: 12,
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            height: 84,
                            display: 'grid',
                            placeItems: 'center',
                            borderRadius: 12,
                            background: 'var(--sand, #f3ead9)',
                          }}
                        >
                          {tt('seller.app.labelled-image')}</div>
                      )}
                      <figcaption className="muted small">
                        {index + 1}
                        {image.status === 'pending' ? tt('seller.app.will-be-linked-on-save') : ''}
                      </figcaption>
                      <div className="row" style={{ justifyContent: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={imageBusy || index === 0}
                          aria-label={tt('seller.app.move-image-up')}
                          onClick={() => void moveImage(index, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={imageBusy || index === productImages.length - 1}
                          aria-label={tt('seller.app.move-image-down')}
                          onClick={() => void moveImage(index, 1)}
                        >
                          ↓
                        </button>
                        {image.mimeType && image.id && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={imageBusy}
                            onClick={() => void removeImage(image)}
                          >
                            {tt('seller.app.delete')}</button>
                        )}
                      </div>
                    </figure>
                  );
                })}
              </div>
            )}
          </div>
          <label className="field" htmlFor="f-images">
            {tt('seller.app.additional-external-image-links-optional-one-link')}<textarea
              id="f-images"
              rows={2}
              dir="ltr"
              placeholder={'https://example.com/photo.jpg'}
              value={form.images}
              onChange={(e) => setField('images', e.target.value)}
            />
          </label>
        </div>

        <div className="panel">
          <div className="spread">
            <h2>{tt('seller.app.variants')}</h2>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setField('variants', [...form.variants, emptyVariant()])}
            >
              {tt('seller.app.add-variant')}</button>
          </div>
          <p className="muted">
            {tt('seller.app.publishing-requires-at-least-one-active-variant')}</p>
          {form.variants.map((v, i) => {
            const unit = variantPrice(
              { priceYer: basePrice },
              { priceDeltaYer: Number(v.priceDeltaYer) || 0 },
            );
            return (
              <fieldset className="variant-row" key={v.id ?? `new-${i}`}>
                <legend>{tt('seller.app.variant', { v0: String(i + 1) })}</legend>
                <div className="form-grid">
                  <label className="field" htmlFor={`v-sku-${i}`}>
                    {tt('seller.app.sku')}<input
                      id={`v-sku-${i}`}
                      dir="ltr"
                      placeholder="HONEY-1-A"
                      value={v.sku}
                      onChange={(e) => setVariant(i, { sku: e.target.value })}
                    />
                  </label>
                  <label className="field" htmlFor={`v-name-ar-${i}`}>
                    {tt('seller.app.name-in-arabic')}<input
                      id={`v-name-ar-${i}`}
                      placeholder={tt('seller.app.small-size')}
                      value={v.nameAr}
                      onChange={(e) => setVariant(i, { nameAr: e.target.value })}
                    />
                  </label>
                  <label className="field" htmlFor={`v-name-en-${i}`}>
                    {tt('seller.app.name-in-english-optional')}<input
                      id={`v-name-en-${i}`}
                      dir="ltr"
                      value={v.nameEn}
                      onChange={(e) => setVariant(i, { nameEn: e.target.value })}
                    />
                  </label>
                  <label className="field" htmlFor={`v-delta-${i}`}>
                    {tt('seller.app.price-difference-from-base-yer')}<input
                      id={`v-delta-${i}`}
                      dir="ltr"
                      inputMode="numeric"
                      value={v.priceDeltaYer}
                      onChange={(e) => setVariant(i, { priceDeltaYer: e.target.value })}
                    />
                    <small>{tt('seller.app.calculated-unit-price', { v0: String(yer(unit)) })}</small>
                  </label>
                  <label className="field" htmlFor={`v-stock-${i}`}>
                    {tt('seller.app.stock-2')}<input
                      id={`v-stock-${i}`}
                      dir="ltr"
                      inputMode="numeric"
                      value={v.stock}
                      onChange={(e) => setVariant(i, { stock: e.target.value })}
                    />
                  </label>
                </div>
                <div className="spread">
                  <label className="check" htmlFor={`v-active-${i}`}>
                    <input
                      id={`v-active-${i}`}
                      type="checkbox"
                      checked={v.isActive}
                      onChange={(e) => setVariant(i, { isActive: e.target.checked })}
                    />
                    {tt('seller.app.active-variant-for-sale')}</label>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() =>
                      setField(
                        'variants',
                        form.variants.filter((_, j) => j !== i),
                      )
                    }
                  >
                    {tt('seller.app.delete-variant')}</button>
                </div>
              </fieldset>
            );
          })}
          {form.variants.length === 0 && (
            <p className="muted">{tt('seller.app.no-variants-now-you-can-save-a')}</p>
          )}
        </div>

        <div className="row" style={{ marginBottom: 26 }}>
          {!editing ? (
            <>
              <button
                type="button"
                className="btn btn-gold"
                disabled={saving}
                onClick={() => void saveForm('published')}
              >
                {tt('seller.app.save-and-publish')}</button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={saving}
                onClick={() => void saveForm('draft')}
              >
                {tt('seller.app.save-draft')}</button>
            </>
          ) : adminSuspended ? (
            <>
              <button
                type="button"
                className="btn btn-gold"
                disabled={saving}
                onClick={() => void saveForm('keep')}
              >
                {tt('seller.app.save-changes')}</button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled
                title={tt('seller.app.suspended-by-admin-publishing-is-blocked-until')}
              >
                {tt('seller.app.publish-blocked-admin-suspension')}</button>
            </>
          ) : editing.status === 'published' ? (
            <>
              <button
                type="button"
                className="btn btn-gold"
                disabled={saving}
                onClick={() => void saveForm('keep')}
              >
                {tt('seller.app.save-changes-stays-published')}</button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={saving}
                onClick={() => void saveForm('draft')}
              >
                {tt('seller.app.save-and-hide-as-draft')}</button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-gold"
                disabled={saving}
                onClick={() => void saveForm('published')}
              >
                {tt('seller.app.save-and-publish')}</button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={saving}
                onClick={() => void saveForm('keep')}
              >
                {tt('seller.app.save-draft')}</button>
            </>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            disabled={saving}
            onClick={() => {
              setFormOpen(false);
              setEditing(null);
            }}
          >
            {tt('seller.app.cancel')}</button>
        </div>
      </section>
    );
  }

  return (
    <>
      <header className="topbar">
        <div className="wrap">
          <div className="topbar-in">
            <div className="brand">
              <span className="brand-mark" aria-hidden>
                🏪
              </span>
              <span>
                {t('app.seller')}<small>{t('app.store')}</small>
              </span>
            </div>
            <div className="top-actions">
              <span aria-label={t('app.seller')}>{tt('seller.app.text-2', { v0: String(t('common.hello')), v1: String(sellerName) })}</span>
              <button type="button" className="pill" onClick={() => void logout()}>
                {t('common.logout')}
              </button>
            </div>
          </div>
          <nav className="nav" aria-label={t('nav.seller.label')}>
            {tabs.map((tabItem) => (
              <button
                key={tabItem.id}
                type="button"
                aria-current={tab === tabItem.id && !formOpen ? 'page' : undefined}
                onClick={() => {
                  setTab(tabItem.id);
                  setFormOpen(false);
                }}
              >
                {t(`nav.seller.${tabItem.id}`)}
                {tabItem.id === 'notifications' && unreadCount > 0 && (
                  <span className="badge" aria-label={`${unreadCount} ${t('common.unread')}`}>
                    {unreadCount}
                  </span>
                )}
                {tabItem.id === 'orders' && stats.newOrdersCount > 0 && (
                  <span className="badge" aria-label={`${stats.newOrdersCount} ${t('common.newOrders')}`}>
                    {stats.newOrdersCount}
                  </span>
                )}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main id="main" className="wrap">
        {formOpen ? (
          renderProductForm()
        ) : tab === 'overview' ? (
          <>
            <section className="hero">
              <h1>{tt('seller.app.hello', { v0: String(sellerName) })}</h1>
              <p>
                {tt('seller.app.your-products-and-orders-in-one-place')}</p>
            </section>
            {mainError ? (
              <div className="panel state" role="alert">
                <div className="big" aria-hidden>
                  ⚠️
                </div>
                <p>{mainError}</p>
                <button type="button" className="btn" onClick={() => void loadAll()}>
                  {tt('seller.app.retry')}</button>
              </div>
            ) : mainLoading && productsAll.length === 0 && ordersAll.length === 0 ? (
              <div className="grid" aria-label={tt('seller.app.loading-overview')}>
                <div className="skeleton" />
                <div className="skeleton" />
                <div className="skeleton" />
              </div>
            ) : (
              <>
                <section className="stats" aria-label={tt('seller.app.your-store-statistics')}>
                  <div className="stat">
                    <div className="num">{stats.publishedCount}</div>
                    <div className="lbl">{tt('seller.app.published-product-s')}</div>
                  </div>
                  <div className="stat">
                    <div className="num">{stats.draftCount}</div>
                    <div className="lbl">{tt('seller.app.draft')}</div>
                  </div>
                  <div className="stat">
                    <div className="num">{stats.suspendedCount}</div>
                    <div className="lbl">{tt('seller.app.suspended')}</div>
                  </div>
                  <div className={`stat${stats.lowStockCount ? ' alert' : ''}`}>
                    <div className="num">{stats.lowStockCount}</div>
                    <div className="lbl">{tt('seller.app.low-stock')}</div>
                  </div>
                  <div className={`stat${stats.newOrdersCount ? ' alert' : ''}`}>
                    <div className="num">{stats.newOrdersCount}</div>
                    <div className="lbl">{tt('seller.app.new-orders-awaiting-confirmation')}</div>
                  </div>
                  <div className="stat">
                    <div className="num">{stats.preparingOrdersCount}</div>
                    <div className="lbl">{tt('seller.app.preparing')}</div>
                  </div>
                  <div className="stat">
                    <div className="num" style={{ fontSize: '1.25rem' }}>
                      {yer(stats.codSalesYer)}
                    </div>
                    <div className="lbl">
                      {tt('seller.app.cash-on-delivery-sales-your-store-items')}</div>
                  </div>
                </section>

                {lowStockProducts.length > 0 && (
                  <section className="alert-box" aria-labelledby="low-stock-title">
                    <h2 id="low-stock-title">{tt('seller.app.low-stock-alerts')}</h2>
                    {lowStockProducts.slice(0, 5).map((p) => (
                      <div className="line" key={p.id}>
                        <span>{dataText(p.nameAr, p.nameEn)}</span>
                        <b>{tt('seller.app.left', { v0: String(totalStock(p)) })}</b>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ marginTop: 10 }}
                      onClick={() => {
                        setPLowOnly(true);
                        setTab('products');
                      }}
                    >
                      {tt('seller.app.view-all-low-stock')}</button>
                  </section>
                )}

                <section className="panel" aria-labelledby="latest-orders-title">
                  <div className="spread">
                    <h2 id="latest-orders-title">{tt('seller.app.latest-orders')}</h2>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setTab('orders')}
                    >
                      {tt('seller.app.all-orders')}</button>
                  </div>
                  {ordersAll.length === 0 ? (
                    <div className="state">
                      <div className="big" aria-hidden>
                        📦
                      </div>
                      <p>{tt('seller.app.no-orders-yet-publish-your-products-so')}</p>
                    </div>
                  ) : (
                    ordersAll.slice(0, 5).map((o) => (
                      <div className="line" key={o.id}>
                        <span>
                          <span className="order-num">{o.orderNumber}</span>{' '}
                          <span className="muted">{dateTime(o.createdAt)}</span>
                        </span>
                        <span className="row">
                          <span className="status status-order">{ORDER_LABEL[o.status]}</span>
                          {o.paymentMethod === 'manual_transfer' && o.paymentStatus && (
                            <span className="muted">{PAYMENT_STATUS_LABEL[o.paymentStatus]}</span>
                          )}
                          <b>{yer(o.sellerSubtotalYer)}</b>
                        </span>
                      </div>
                    ))
                  )}
                </section>
              </>
            )}
          </>
        ) : tab === 'products' ? (
          <>
            <div className="spread" style={{ margin: '22px 0 14px' }}>
              <h1 style={{ margin: 0, color: 'var(--green)' }}>{tt('seller.app.my-products')}</h1>
              <button type="button" className="btn btn-gold" onClick={openCreate}>
                {tt('seller.app.new-product-2')}</button>
            </div>
            <div className="panel" style={{ marginBottom: 14 }}>
              <p className="muted">{tt('seller.app.publishAllDraftsNote')}</p>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <input aria-label={tt('seller.app.publishAllDraftsReason')} placeholder={tt('seller.app.publishAllDraftsReason')} value={publishAllReason} onChange={(e) => setPublishAllReason(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
                <button type="button" className="btn btn-gold" disabled={publishAllBusy || publishAllReason.trim().length < 3} onClick={async () => { if (!window.confirm(tt('seller.app.publishAllDrafts'))) return; setPublishAllBusy(true); try { await api('seller/products/publish-all', { method: 'POST', body: JSON.stringify({ reason: publishAllReason.trim() }) }); showToast(tt('seller.app.publishAllDraftsDone')); await loadProducts(); } catch (e) { showToast(e instanceof Error ? e.message : tt('seller.app.publishAllDrafts'), true); } finally { setPublishAllBusy(false); } }}>{tt('seller.app.publishAllDrafts')}</button>
              </div>
            </div>
            <div className="panel" style={{ marginBottom: 14 }}>
              <p className="muted">{tt('seller.app.unpublishAllNote')}</p>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <input aria-label={tt('seller.app.unpublishAllReason')} placeholder={tt('seller.app.unpublishAllReason')} value={unpublishAllReason} onChange={(e) => setUnpublishAllReason(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
                <button type="button" className="btn" disabled={unpublishAllBusy || unpublishAllReason.trim().length < 3} onClick={async () => { if (!window.confirm(tt('seller.app.unpublishAll'))) return; setUnpublishAllBusy(true); try { await api('seller/products/unpublish-all', { method: 'POST', body: JSON.stringify({ reason: unpublishAllReason.trim() }) }); showToast(tt('seller.app.unpublishAllDone')); await loadProducts(); } catch (e) { showToast(e instanceof Error ? e.message : tt('seller.app.unpublishAll'), true); } finally { setUnpublishAllBusy(false); } }}>{tt('seller.app.unpublishAll')}</button>
              </div>
            </div>
            <div className="panel" style={{ marginBottom: 14 }}>
              <p className="muted">{tt('seller.app.restoreAllArchivedNote')}</p>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <input aria-label={tt('seller.app.restoreAllArchivedReason')} placeholder={tt('seller.app.restoreAllArchivedReason')} value={restoreAllReason} onChange={(e) => setRestoreAllReason(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
                <button type="button" className="btn" disabled={restoreAllBusy || restoreAllReason.trim().length < 3} onClick={async () => { if (!window.confirm(tt('seller.app.restoreAllArchived'))) return; setRestoreAllBusy(true); try { await api('seller/products/restore-all', { method: 'POST', body: JSON.stringify({ reason: restoreAllReason.trim() }) }); showToast(tt('seller.app.restoreAllArchivedDone')); await loadProducts(); } catch (e) { showToast(e instanceof Error ? e.message : tt('seller.app.restoreAllArchived'), true); } finally { setRestoreAllBusy(false); } }}>{tt('seller.app.restoreAllArchived')}</button>
              </div>
            </div>
            <div className="panel" style={{ marginBottom: 14 }}>
              <p className="muted">{tt('seller.app.archiveAllNote')}</p>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <input aria-label={tt('seller.app.archiveAllReason')} placeholder={tt('seller.app.archiveAllReason')} value={archiveAllReason} onChange={(e) => setArchiveAllReason(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
                <button type="button" className="btn" disabled={archiveAllBusy || archiveAllReason.trim().length < 3} onClick={async () => { if (!window.confirm(tt('seller.app.archiveAll'))) return; setArchiveAllBusy(true); try { await api('seller/products/archive-all', { method: 'POST', body: JSON.stringify({ reason: archiveAllReason.trim() }) }); showToast(tt('seller.app.archiveAllDone')); await loadProducts(); } catch (e) { showToast(e instanceof Error ? e.message : tt('seller.app.archiveAll'), true); } finally { setArchiveAllBusy(false); } }}>{tt('seller.app.archiveAll')}</button>
              </div>
            </div>
            <div className="filters" role="search" aria-label={tt('seller.app.search-and-filter-products')}>
              <label htmlFor="pq">
                {tt('seller.app.search')}<input
                  id="pq"
                  type="search"
                  placeholder={tt('seller.app.name-or-sku')}
                  value={pq}
                  onChange={(e) => setPq(e.target.value)}
                />
              </label>
              <label htmlFor="pstatus">
                {tt('seller.app.status')}<select id="pstatus" value={pStatus} onChange={(e) => setPStatus(e.target.value)}>
                  <option value="">{tt('seller.app.all-statuses')}</option>
                  <option value="published">{tt('seller.app.published')}</option>
                  <option value="draft">{tt('seller.app.draft')}</option>
                  <option value="suspended">{tt('seller.app.suspended')}</option>
                </select>
              </label>
              <label htmlFor="pcategory">
                {tt('seller.app.category')}<select
                  id="pcategory"
                  value={pCategory}
                  onChange={(e) => setPCategory(e.target.value)}
                >
                  <option value="">{tt('seller.app.all-categories')}</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {categoryOptionLabel(c)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="check" htmlFor="plow">
                <input
                  id="plow"
                  type="checkbox"
                  checked={pLowOnly}
                  onChange={(e) => setPLowOnly(e.target.checked)}
                />
                {tt('seller.app.low-stock-only')}</label>
            </div>
            {productsError ? (
              <div className="panel state" role="alert">
                <div className="big" aria-hidden>
                  ⚠️
                </div>
                <p>{productsError}</p>
                <button type="button" className="btn" onClick={() => void loadProducts()}>
                  {tt('seller.app.retry')}</button>
              </div>
            ) : productsLoading && productsList.length === 0 ? (
              <div className="grid" aria-label={tt('seller.app.loading-products')}>
                <div className="skeleton" />
                <div className="skeleton" />
                <div className="skeleton" />
              </div>
            ) : productsList.length === 0 ? (
              <div className="panel state">
                <div className="big" aria-hidden>
                  🛍️
                </div>
                <p>{tt('seller.app.no-matching-products-try-changing-the-search')}</p>
                <button type="button" className="btn btn-gold" onClick={openCreate}>
                  {tt('seller.app.new-product-2')}</button>
              </div>
            ) : (
              <div className="grid">{productsList.map(renderProductCard)}</div>
            )}
          </>
        ) : tab === 'orders' ? (
          <>
            <h1 style={{ margin: '22px 0 14px', color: 'var(--green)' }}>{tt('seller.app.my-orders')}</h1>
            <div className="filters" role="search" aria-label={tt('seller.app.search-and-filter-orders')}>
              <label htmlFor="oq">
                {tt('seller.app.search-by-order-number')}<input
                  id="oq"
                  type="search"
                  placeholder="YM-…"
                  value={oq}
                  onChange={(e) => setOq(e.target.value)}
                />
              </label>
              <label htmlFor="ostatus">
                {tt('seller.app.status')}<select id="ostatus" value={oStatus} onChange={(e) => setOStatus(e.target.value)}>
                  <option value="">{tt('seller.app.all-statuses')}</option>
                  {(Object.keys(ORDER_LABEL) as OrderStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {ORDER_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {ordersError ? (
              <div className="panel state" role="alert">
                <div className="big" aria-hidden>
                  ⚠️
                </div>
                <p>{ordersError}</p>
                <button type="button" className="btn" onClick={() => void loadOrders()}>
                  {tt('seller.app.retry')}</button>
              </div>
            ) : ordersLoading && ordersList.length === 0 ? (
              <div aria-label={tt('seller.app.loading-orders')}>
                <div className="skeleton" style={{ marginBottom: 14 }} />
                <div className="skeleton" />
              </div>
            ) : ordersList.length === 0 ? (
              <div className="panel state">
                <div className="big" aria-hidden>
                  📦
                </div>
                <p>{tt('seller.app.no-orders-match-this-search-or-status')}</p>
              </div>
            ) : (
              ordersList.map(renderOrderCard)
            )}
          </>
        ) : tab === 'finance' ? (
          <FinanceSection />
        ) : tab === 'invoices' ? (
          <SellerInvoices variant="seller" showToast={showToast} />
        ) : tab === 'reports' ? (
          <SellerReports showToast={showToast} />
        ) : tab === 'inventory' ? (
          <SellerInventory showToast={showToast} />
        ) : tab === 'promotions' ? (
          <SellerPromotions showToast={showToast} />
        ) : tab === 'afterSales' ? (
          <SellerAfterSales showToast={showToast} />
        ) : tab === 'support' ? (
          <SellerSupport showToast={showToast} />
        ) : tab === 'content' ? (
          <section style={{ marginTop: 22 }}>
            <ContentBanners placement="seller_home" audience="seller" />
            <ContentFaqs audience="seller" />
            <div style={{ marginTop: 22 }}>
              <ConsentPanel source="seller" showToast={showToast} />
            </div>
          </section>
        ) : tab === 'categoryProposals' ? (
          <CategoryProposals categories={categories} say={showToast} />
        ) : tab === 'onboarding' ? (
          <SellerOnboarding role="seller" say={showToast} />
        ) : tab === 'questions' ? (
          <SellerProductQuestions say={showToast} />
        ) : tab === 'announcements' ? (
          <SellerAnnouncements showToast={showToast} />
        ) : tab === 'storeSettings' ? (
          <StoreSettings say={showToast} />
        ) : tab === 'security' ? (
          <AccountSecurity showToast={showToast} onSignedOut={() => void logout()} />
        ) : (
          <div style={{ marginTop: 22 }}>
            <NotificationCenter
              onUnreadChange={setUnreadCount}
              onNavigate={(link) => {
                if (link.startsWith('/orders')) setTab('orders');
                else if (link.startsWith('/inventory')) setTab('inventory');
                else if (link.startsWith('/support')) setTab('support');
                else if (link.startsWith('/account/security')) setTab('security');
                else if (link.startsWith('/shipments')) setTab('orders');
                else if (link.startsWith('/onboarding')) setTab('onboarding');
                else if (link.startsWith('/product-questions')) setTab('questions');
                else if (link.startsWith('/store-settings')) setTab('storeSettings');
                else if (link.startsWith('/announcements')) setTab('announcements');
              }}
            />
          </div>
        )}
      </main>

      <footer className="footer">
        <div className="wrap">
          {tt('seller.app.yemen-market-seller-dashboard-cash-on-delivery')}<ContentFooterLinks audience="seller" />
        </div>
      </footer>
      {toast && (
        <div className={`toast${toast.err ? ' err' : ''}`} role="status" aria-live="polite">
          {toast.msg}
        </div>
      )}
    </>
  );
}

/** الدفعة 12: كشف مستحقات البائع وتسوياته — عرض فقط، الاعتماد والصرف للإدارة. */
function FinanceSection() {
  const [statement, setStatement] = useState<SellerStatement | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      const res = await api<{ data: SellerStatement }>('seller/finance/statement');
      setStatement(must(res).data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.app.could-not-load-the-earnings-statement'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const t = statement?.totals;
  return (
    <>
      <div className="spread" style={{ margin: '22px 0 14px' }}>
        <h1 style={{ margin: 0, color: 'var(--green)' }}>{tt('seller.app.my-earnings-and-settlements')}</h1>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
          {tt('seller.app.refresh')}</button>
      </div>
      <p className="muted">
        {tt('seller.app.your-total-sales-from-delivered-orders-cod')}</p>
      {error ? (
        <div className="panel state" role="alert">
          <div className="big" aria-hidden>⚠️</div>
          <p>{error}</p>
          <button type="button" className="btn" onClick={() => void load()}>{tt('seller.app.retry')}</button>
        </div>
      ) : !statement || !t ? (
        <div aria-label={tt('seller.app.loading-earnings-statement')}>
          <div className="skeleton" style={{ marginBottom: 14 }} />
          <div className="skeleton" />
        </div>
      ) : (
        <>
          <section className="grid" aria-label={tt('seller.app.earnings-totals')}>
            {[
              [tt('seller.app.total-delivered-sales'), yer(t.grossSalesYer)],
              [tt('seller.app.platform-commissions'), yer(t.commissionYer)],
              [tt('seller.app.my-net-earnings'), yer(t.netPayableYer)],
              [tt('seller.app.pending'), yer(t.pendingYer)],
              [tt('seller.app.available-for-settlement'), yer(t.availableYer)],
              [tt('seller.app.held-in-settlements'), yer(t.heldYer)],
              [tt('seller.app.paid'), yer(t.paidYer)],
              [tt('seller.app.remaining-debt-i-owe'), yer(t.debitOutstandingYer)],
            ].map(([label, value]) => (
              <div className="panel" key={label}>
                <div className="muted">{label}</div>
                <b style={{ fontSize: 20 }}>{value}</b>
              </div>
            ))}
          </section>
          <p className="muted">
            {tt('seller.app.net-cod-paid-net-manual-transfer-paid', { v0: String(yer(t.byMethod.cod.netYer)), v1: String(yer(t.byMethod.cod.paidYer)), v2: String(yer(t.byMethod.manualTransfer.netYer)), v3: String(yer(t.byMethod.manualTransfer.paidYer)) })}</p>
          <section className="panel" aria-label={tt('seller.app.my-earnings-by-order')} style={{ marginTop: 16 }}>
            <h2>{tt('seller.app.my-earnings-by-order')}</h2>
            {statement.payables.length === 0 ? (
              <p className="muted">{tt('seller.app.no-earnings-yet-they-are-calculated-when')}</p>
            ) : statement.payables.map((p) => (
              <div className="notif" key={p.id}>
                <div>
                  <b className="order-num">{p.orderNumber}</b>
                  {' · '}{PAYMENT_METHOD_LABEL[p.paymentMethod]}
                  <div className="muted">
                    {tt('seller.app.total-commission-net-paid-held-remaining-delivered', { v0: String(yer(p.grossYer)), v1: String(yer(p.commissionYer)), v2: String(p.commissionPercentBps / 100), v3: String(yer(p.netYer)), v4: String(yer(p.paidYer)), v5: String(yer(p.heldYer)), v6: String(yer(p.remainingYer)), v7: String(dateTime(p.deliveredAt)) })}{p.reversalReason ? tt('seller.app.reversal-reason', { v0: String(p.reversalReason) }) : ''}
                  </div>
                </div>
                <span className="badge">{PAYABLE_STATUS_LABEL[p.status]}</span>
              </div>
            ))}
          </section>
          <section className="panel" aria-label={tt('seller.app.my-settlements')} style={{ marginTop: 16 }}>
            <h2>{tt('seller.app.my-settlements')}</h2>
            {statement.settlements.length === 0 ? (
              <p className="muted">{tt('seller.app.no-settlements-yet-admin-groups-them-from')}</p>
            ) : statement.settlements.map((s) => (
              <div className="notif" key={s.id}>
                <div>
                  <b>{yer(s.netYer)}</b>
                  <div className="muted">
                    {tt('seller.app.total-commission-orders', { v0: String(yer(s.grossYer)), v1: String(yer(s.commissionYer)) })}{s.items.map((i) => i.orderNumber).join(tt('seller.app.text'))}
                    {s.payoutReference ? tt('seller.app.payout-reference', { v0: String(s.payoutReference) }) : ''}
                    {s.paidAt ? ` · ${dateTime(s.paidAt)}` : ''}
                    {s.rejectionReason ? tt('seller.app.rejection-reason', { v0: String(s.rejectionReason) }) : ''}
                    {s.cancelReason ? tt('seller.app.cancellation-reason', { v0: String(s.cancelReason) }) : ''}
                    {s.reversalReason ? tt('seller.app.reversal-reason', { v0: String(s.reversalReason) }) : ''}
                  </div>
                </div>
                <span className="badge">{SETTLEMENT_STATUS_LABEL[s.status]}</span>
              </div>
            ))}
          </section>
          <p className="muted">{dataText(statement.noteAr, statement.noteEn)}</p>
        </>
      )}
    </>
  );
}
