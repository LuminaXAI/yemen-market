/**
 * الدفعة 27 — إجراءات عدم اتصال العميل الآمنة: مفضلة وسلة محلية
 * فقط، بمفاتيح عدم تكرار ومالك حساب صريح حتى لا تُزامَن إجراءات
 * مستخدم سابق تحت حساب جديد. لا إتمام ولا دفع ولا تحصيل دون اتصال:
 * القائمة البيضاء ترفض أي نوع آخر قبل الحفظ، والخادم يرفضه أيضاً.
 * لقطة الكتالوج عامة فقط (حقول منشورة بلا صور موقعة ولا بيانات
 * حساب) وموسومة بتوقيت حفظها وتحذير قدمها عند العرض.
 */
export const OFFLINE_QUEUE_KEY = 'ym-store-offline-queue';
export const OFFLINE_CONFLICTS_KEY = 'ym-store-offline-conflicts';
export const CATALOG_SNAPSHOT_KEY = 'ym-store-catalog-snapshot';
export const OFFLINE_OWNER_KEY = 'ym-store-owner';

export type OfflineActionType =
  | 'favorite.add'
  | 'favorite.remove'
  | 'cart.add'
  | 'cart.remove';

export interface OfflineAction {
  key: string;
  type: OfflineActionType;
  productId: string;
  variantId?: string;
  quantity?: number;
  expectedUnitPriceYer?: number;
  productNameAr?: string; productNameEn?: string | null;
  queuedAt: string;
}

export interface OfflineConflict extends OfflineAction {
  code?: string;
  messageAr: string;
  currentUnitPriceYer?: number;
  availableStock?: number;
}

export const OFFLINE_ACTION_TYPES: readonly string[] = [
  'favorite.add',
  'favorite.remove',
  'cart.add',
  'cart.remove',
];

export function isQueueableActionType(type: string): type is OfflineActionType {
  return OFFLINE_ACTION_TYPES.includes(type);
}

export function newOfflineKey(now = Date.now(), random = Math.random()): string {
  return `pwa-${now.toString(36)}-${Math.floor(random * 1e12).toString(36)}`;
}

/**
 * إضافة لقائمة الانتظار: إجراء أحدث لنفس الهدف يحل محل الأقدم
 * (مفضلة أُضيفت ثم أُزيلت دون اتصال = إزالة واحدة)، وكمية سلة
 * لنفس المتغير تتراكم بمفتاح الإجراء الأول حتى لا تتكرر المزامنة.
 */
export function enqueueAction(
  queue: OfflineAction[],
  action: OfflineAction,
): OfflineAction[] {
  if (!isQueueableActionType(action.type)) return queue;
  if (action.type === 'cart.add') {
    const existing = queue.find(
      (a) =>
        a.type === 'cart.add' &&
        a.productId === action.productId &&
        a.variantId === action.variantId,
    );
    if (existing) {
      return queue.map((a) =>
        a === existing
          ? {
              ...a,
              quantity: Math.min(20, (a.quantity ?? 1) + (action.quantity ?? 1)),
              expectedUnitPriceYer: action.expectedUnitPriceYer,
            }
          : a,
      );
    }
  }
  const sameTarget = (a: OfflineAction) =>
    a.productId === action.productId &&
    (a.type.startsWith('favorite') === action.type.startsWith('favorite')) &&
    (action.type.startsWith('favorite') || a.variantId === action.variantId);
  return [...queue.filter((a) => !sameTarget(a)), action];
}

export function parseQueue(raw: string | null): OfflineAction[] {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (a): a is OfflineAction =>
        !!a &&
        typeof a === 'object' &&
        typeof (a as OfflineAction).key === 'string' &&
        isQueueableActionType((a as OfflineAction).type) &&
        typeof (a as OfflineAction).productId === 'string',
    );
  } catch {
    return [];
  }
}

export interface CatalogSnapshotItem {
  id: string;
  slug?: string;
  nameAr: string; nameEn?: string | null;
  priceYer: number;
  isDemo: boolean;
  sellerId: string;
  categoryId: string;
  variants: { id: string; nameAr: string; nameEn?: string | null; priceDeltaYer: number; stock: number }[];
}

export interface CatalogSnapshot {
  savedAt: string;
  items: CatalogSnapshotItem[];
}

/** حقول عامة منشورة فقط: لا صور موقعة ولا بيانات حساب أو طلب. */
export function toCatalogSnapshot(
  products: {
    id: string;
    slug?: string;
    nameAr: string; nameEn?: string | null;
    priceYer: number;
    isDemo: boolean;
    sellerId: string;
    categoryId: string;
    variants: { id: string; nameAr: string; nameEn?: string | null; priceDeltaYer: number; stock: number }[];
  }[],
  savedAt = new Date().toISOString(),
): CatalogSnapshot {
  return {
    savedAt,
    items: products.slice(0, 24).map((p) => ({
      id: p.id,
      slug: p.slug,
      nameAr: p.nameAr,
      nameEn: p.nameEn ?? null,
      priceYer: p.priceYer,
      isDemo: p.isDemo,
      sellerId: p.sellerId,
      categoryId: p.categoryId,
      variants: p.variants.map((v) => ({
        id: v.id,
        nameAr: v.nameAr,
        nameEn: v.nameEn ?? null,
        priceDeltaYer: v.priceDeltaYer,
        stock: v.stock,
      })),
    })),
  };
}

export function parseCatalogSnapshot(raw: string | null): CatalogSnapshot | null {
  try {
    const parsed = raw ? (JSON.parse(raw) as CatalogSnapshot) : null;
    if (!parsed || typeof parsed.savedAt !== 'string' || !Array.isArray(parsed.items)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function staleSnapshotLabel(savedAt: string): string {
  const when = new Date(savedAt);
  const formatted = Number.isNaN(when.getTime())
    ? savedAt
    : when.toLocaleString('ar-YE', { dateStyle: 'medium', timeStyle: 'short' });
  return `بيانات عامة قديمة محفوظة منذ ${formatted} — الأسعار والمخزون قد تغيّرا ويُحسمان خادمياً عند عودة الاتصال وقبل أي إتمام.`;
}

/** إجراءات محفوظة لا تُزامَن إلا تحت مالكها؛ غير ذلك تُمسح. */
export function queueBelongsToOwner(
  storedOwner: string | null,
  currentUserId: string | null,
): boolean {
  return !!currentUserId && storedOwner === currentUserId;
}
