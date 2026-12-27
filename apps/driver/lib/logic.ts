import { formatDateTime, formatYer, localizedLabels, tt, type Language } from './i18n';
/** منطق واجهة السائق القابل للاختبار — أنواع مطابقة لعقود API الحالية (الدفعة 16). */

export interface User {
  id: string;
  phone: string;
  nameAr?: string; nameEn?: string | null;
  role: string;
  isDemo?: boolean;
}

export type ShipmentStatus =
  | 'assigned' | 'picked_up' | 'on_the_way' | 'arrived'
  | 'delivered' | 'delivery_failed' | 'returned' | 'cancelled';
export type AssignmentStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled';
export type CodOutcome = 'full' | 'partial' | 'refused';

export interface DriverShipment {
  id: string;
  orderId: string;
  orderNumber: string;
  providerCode: string;
  isDemoProvider: boolean;
  assignmentStatus: AssignmentStatus;
  assignmentNote?: string;
  rejectionReason?: string;
  status: ShipmentStatus;
  statusTimestamps: Partial<Record<ShipmentStatus, string>>;
  failureReason?: string;
  paymentMethod: 'cod' | 'manual_transfer';
  customerName: string;
  /** مقنّع قبل القبول وبعد الانتهاء؛ كامل أثناء مهمة مقبولة نشطة فقط. */
  customerPhone: string;
  contactRevealed: boolean;
  governorateCode: string;
  districtCode: string;
  neighborhood?: string;
  address?: string;
  addressSnapshot?: {
    recipientName: string; phone: string; governorateCode: string; districtCode: string;
    neighborhood?: string; street: string; landmark?: string; notes?: string;
  };
  notes?: string;
  meetingPointNote?: string | null;
  customerReadyAt?: string | null;
  waitRequestMinutes?: number | null;
  waitRequestNote?: string | null;
  addressCorrectionUpdatedAt?: string | null;
  addressCorrectionLandmark?: string | null;
  handlingInstructions?: Array<{
    suborderNumber: string; codes: string[];
    note: string | null;
  }>;
  preparationDelays?: Array<{
    suborderNumber: string; minutes: number; reasonCode: string;
  }>;
  parcelDimensions?: Array<{
    suborderNumber: string; weightGrams: number;
    lengthCm: number; widthCm: number; heightCm: number;
  }>;
  parcelSeals?: Array<{
    suborderNumber: string; sealCode: string;
  }>;
  codTenderedYer?: number | null;
  codChangeYer?: number | null;
  codAmountDueSnapshotYer?: number | null;
  giftHidePrices?: boolean;
  contactChannelPreference?: string | null;
  deliveryWindow?: { date: string; code: string; labelAr: string; labelEn: string } | null;
  items: Array<{
    productId: string; variantId: string; quantity: number;
    productNameAr?: string; productNameEn?: string;
    variantNameAr?: string; variantNameEn?: string;
  }>;
  codDueYer: number;
  codCollectedYer: number;
  codOutstandingYer: number;
  codSettledYer: number;
  codUnsettledYer: number;
  codSettlementStatus: string;
  codShortfallReason?: string;
  parcelReceived?: boolean;
  parcelReceivedAt?: string | null;
  parcelReceivedCount?: number | null;
  parcelExpectedCount?: number | null;
  parcelMismatch?: boolean;
  arrivalEtaMinutes?: number | null;
  arrivalEtaUpdatedAt?: string | null;
  arrivalEtaCount?: number;
  contactAttemptCount?: number;
  lastContactOutcome?: string | null;
  lastContactAttemptAt?: string | null;
  deliveryCodeAttempts: number;
  deliveryCodeMaxAttempts: number;
  currency: 'YER';
  createdAt: string;
  updatedAt: string;
}

export interface CodSummaryRow {
  shipmentId: string; orderId: string; orderNumber: string;
  status: ShipmentStatus; assignmentStatus: AssignmentStatus;
  codDueYer: number; codCollectedYer: number; codOutstandingYer: number;
  codSettledYer: number; codUnsettledYer: number;
  codSettlementStatus: string; codShortfallReason?: string;
  createdAt: string; updatedAt: string;
}
export interface CodSummary {
  totals: {
    shipments: number; activeTasks: number;
    codDueYer: number; codCollectedYer: number; codOutstandingYer: number;
    codSettledYer: number; codUnsettledYer: number; currency: 'YER';
  };
  settlementBy: 'admin_only';
  noteAr: string; noteEn?: string | null;
  rows: CodSummaryRow[];
}

export interface NotificationItem {
  id: string; type: string; titleAr: string; titleEn: string;
  orderId?: string; orderNumber?: string; shipmentId?: string;
  readAt?: string; createdAt: string;
}

export const SHIPMENT_LABEL: Record<ShipmentStatus, string> = localizedLabels({
  assigned: 'driver.labels.assigned-to-you',
  picked_up: 'driver.labels.picked-up-from-seller',
  on_the_way: 'driver.labels.on-the-way-to-customer',
  arrived: 'driver.labels.arrived-at-customer',
  delivered: 'driver.labels.delivered',
  delivery_failed: 'driver.labels.delivery-failed',
  returned: 'driver.labels.returned-to-seller',
  cancelled: 'driver.labels.cancelled',
});
export const ASSIGNMENT_LABEL: Record<AssignmentStatus, string> = localizedLabels({
  pending: 'driver.labels.awaiting-your-acceptance',
  accepted: 'driver.labels.accepted',
  rejected: 'driver.labels.rejected',
  cancelled: 'driver.labels.assignment-cancelled',
});
export const COD_STATUS_LABEL: Record<string, string> = localizedLabels({
  not_applicable: 'driver.labels.no-collection-paid-by-transfer',
  pending: 'driver.labels.awaiting-collection',
  partially_collected: 'driver.labels.partly-collected',
  collected: 'driver.labels.fully-collected-awaiting-settlement',
  refused: 'driver.labels.customer-refused-payment',
  settled: 'driver.labels.settled-with-admin',
});
export const PAYMENT_METHOD_LABEL: Record<string, string> = localizedLabels({
  cod: 'driver.labels.cash-on-delivery',
  manual_transfer: 'driver.labels.approved-manual-transfer-no-cash-collection',
});

/**
 * جدول انتقالات الشحنة كما في API حرفياً؛ التسليم ليس انتقالاً بل
 * إثبات برمز العميل، والإلغاء يقوده إلغاء الطلب.
 */
export const SHIPMENT_TRANSITIONS: Readonly<Record<ShipmentStatus, readonly ShipmentStatus[]>> = {
  assigned: ['picked_up'],
  picked_up: ['on_the_way'],
  on_the_way: ['arrived', 'delivery_failed'],
  arrived: ['delivery_failed'],
  delivery_failed: ['on_the_way', 'returned'],
  delivered: [],
  returned: [],
  cancelled: [],
};
export const TRANSITION_LABEL: Partial<Record<ShipmentStatus, string>> = localizedLabels({
  picked_up: 'driver.labels.picked-up-the-order-from-the-seller',
  on_the_way: 'driver.labels.on-your-way-to-the-customer',
  arrived: 'driver.labels.arrived-at-customer',
  delivery_failed: 'driver.labels.delivery-failed',
  returned: 'driver.labels.returned-the-order-to-the-seller',
});
export function allowedTransitions(s: DriverShipment): ShipmentStatus[] {
  if (s.assignmentStatus !== 'accepted') return [];
  return [...SHIPMENT_TRANSITIONS[s.status]];
}
export function transitionNeedsReason(next: ShipmentStatus): boolean {
  return next === 'delivery_failed' || next === 'returned';
}
export function isActiveTask(s: DriverShipment): boolean {
  return s.assignmentStatus === 'accepted'
    && !['delivered', 'returned', 'cancelled'].includes(s.status);
}
export function canCollect(s: DriverShipment): boolean {
  return s.paymentMethod === 'cod'
    && s.codOutstandingYer > 0
    && ['picked_up', 'on_the_way', 'arrived', 'delivered'].includes(s.status);
}
export function canDeliver(s: DriverShipment): boolean {
  return s.assignmentStatus === 'accepted' && s.status === 'arrived';
}

export function validateReason(reason: string): string | null {
  const r = reason.trim();
  if (r.length < 3) return tt('driver.labels.a-clear-reason-is-required-at-least');
  if (r.length > 500) return tt('driver.labels.reason-is-too-long-500-characters-maximum');
  return null;
}

export interface CollectionInput { outcome: CodOutcome; amountYer: string; reason: string }
export function validateCollection(s: DriverShipment, input: CollectionInput): string | null {
  if (!canCollect(s)) return tt('driver.labels.collection-cannot-be-recorded-in-the-current');
  const amount = Number(input.amountYer);
  if (!Number.isInteger(amount) || amount < 0) return tt('driver.labels.collection-amount-must-be-a-whole-number');
  if (input.outcome === 'full' && amount !== s.codOutstandingYer) {
    return tt('driver.labels.full-collection-must-equal-the-outstanding-due', { v0: String(yer(s.codOutstandingYer)) });
  }
  if (input.outcome === 'partial') {
    if (amount <= 0 || amount >= s.codOutstandingYer) {
      return tt('driver.labels.partial-collection-must-be-greater-than-zero');
    }
    return validateReason(input.reason);
  }
  if (input.outcome === 'refused') {
    if (amount !== 0) return tt('driver.labels.refused-payment-is-recorded-with-a-zero');
    return validateReason(input.reason);
  }
  return null;
}
export function collectionPayload(s: DriverShipment, input: CollectionInput, idempotencyKey: string) {
  return {
    outcome: input.outcome,
    amountYer: input.outcome === 'full' ? s.codOutstandingYer : Number(input.amountYer),
    ...(input.outcome === 'full' ? {} : { reason: input.reason.trim() }),
    idempotencyKey,
  };
}
export function validateDeliveryCode(code: string): string | null {
  return /^\d{6}$/.test(code.trim()) ? null : tt('driver.labels.the-6-digit-delivery-code-the-customer');
}

export function overviewStats(shipments: DriverShipment[], summary: CodSummary | null) {
  return {
    pending: shipments.filter((s) => s.assignmentStatus === 'pending').length,
    active: shipments.filter(isActiveTask).length,
    delivered: shipments.filter((s) => s.status === 'delivered').length,
    cashInHandYer: summary?.totals.codUnsettledYer ?? 0,
    outstandingYer: summary?.totals.codOutstandingYer ?? 0,
  };
}

export const yer = (n: number, language?: Language) => formatYer(n, language);
export const dateTime = (iso?: string, language?: Language) =>
  iso ? formatDateTime(iso, language) : '—';
export function apiErrorMessage(body: unknown): string {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (typeof b.messageAr === 'string') return b.messageAr;
    if (typeof b.message === 'string') return b.message;
  }
  return tt('driver.labels.an-unexpected-error-occurred-please-try-again');
}

/**
 * دفاع خصوصية BFF السائق: لا رموز جلسة ولا رمز تسليم عميل ولا بيانات
 * إيصال/حساب تحويل في أي استجابة تصل المتصفح، حتى لو تغيّر API.
 * هاتف/عنوان العميل يحسمهما API بحسب حالة المهمة (مقنّع قبل القبول
 * وبعد الانتهاء) فلا يُحذفان هنا وإلا تعذّر التوصيل أثناء المهمة.
 */
const ALWAYS_STRIPPED = new Set([
  'deliveryOtp', 'deliveryOtpHash', 'deliveryOtpPlainForCustomer',
  'pickupCode', 'codeHash', 'codeCipher',
  'accessToken', 'refreshToken',
  'receipts', 'currentReceiptId', 'accountNumberDisplay', 'accountHolderName',
  'transferReference', 'senderName', 'declaredAmountYer', 'storageKey',
  'instructions', 'customerId',
]);
export function guardDriverPrivacy<T>(value: T): T {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (ALWAYS_STRIPPED.has(k)) continue;
        out[k] = strip(val);
      }
      return out;
    }
    return v;
  };
  return strip(value) as T;
}

/** استلام الإرجاعات ميدانياً (الدفعة 20): مهمة منفصلة عن شحنة التوصيل. */
export type ReturnPickupStatus =
  | 'assigned' | 'accepted' | 'rejected' | 'on_the_way' | 'arrived'
  | 'pickup_failed' | 'collected' | 'delivered_to_inspection' | 'cancelled';
export type ExternalCondition =
  | 'sealed' | 'opened' | 'damaged_packaging' | 'missing_parts_visible' | 'other';
export interface ReturnPickupTask {
  id: string; returnId: string; orderId: string; orderNumber: string;
  attemptNumber: number; status: ReturnPickupStatus;
  scheduledFrom: string; scheduledTo: string;
  reasonCategory: string; returnStatus: string;
  customerName: string; customerPhone: string; contactRevealed: boolean;
  governorateCode: string; districtCode: string; neighborhood?: string;
  address?: string; street?: string; landmark?: string; notes?: string;
  items: Array<{
    id: string; orderItemId?: string; quantity: number;
    productNameAr?: string; productNameEn?: string | null; variantNameAr?: string; variantNameEn?: string | null;
    receivedQuantity?: number | null; inspectionStatus?: string | null;
  }>;
  externalCondition?: Array<{
    returnItemId: string; quantityCollected: number;
    externalCondition: ExternalCondition; note?: string;
  }> | null;
  pickupFee: {
    amountYer: number; bearer: 'customer' | 'seller' | 'platform' | null;
    settlementMethod: string | null; settlementStatus: string;
    collectedYer: number; remainingYer: number; noteAr?: string; noteEn?: string | null;
  };
  evidence: Array<{ id: string; uploaderRole?: string; url?: string }>;
  rejectionReason?: string; failureReason?: string;
  handoverType?: string | null; currency: 'YER';
  createdAt: string; updatedAt: string;
}
export const PICKUP_LABEL: Record<ReturnPickupStatus, string> = localizedLabels({
  assigned: 'driver.labels.assigned-to-you-awaiting-your-acceptance',
  accepted: 'driver.labels.accepted',
  rejected: 'driver.labels.rejected',
  on_the_way: 'driver.labels.on-the-way-to-customer',
  arrived: 'driver.labels.arrived-at-customer',
  pickup_failed: 'driver.labels.pickup-failed',
  collected: 'driver.labels.collected-from-customer',
  delivered_to_inspection: 'driver.labels.handed-to-inspection',
  cancelled: 'driver.labels.assignment-cancelled',
});
export const CONDITION_LABEL: Record<ExternalCondition, string> = localizedLabels({
  sealed: 'driver.labels.sealed-as-is',
  opened: 'driver.labels.open',
  damaged_packaging: 'driver.labels.visible-packaging-damage',
  missing_parts_visible: 'driver.labels.visible-missing-parts',
  other: 'driver.labels.other-condition-with-note',
});
export const HANDOVER_LABEL: Record<string, string> = localizedLabels({
  seller: 'driver.labels.seller', warehouse: 'driver.labels.warehouse', inspection_center: 'driver.labels.inspection-point',
});
/** إجراءات السائق المسموحة لكل حالة — مرآة لفرض الخادم، لا بديل عنه. */
export function pickupActions(t: ReturnPickupTask): string[] {
  switch (t.status) {
    case 'assigned': return ['accept', 'reject'];
    case 'accepted': return ['on-the-way'];
    case 'on_the_way': return ['arrived', 'fail'];
    case 'arrived': return ['collect', 'fail'];
    case 'collected': return ['handover'];
    default: return [];
  }
}
export function validatePickupCollect(
  t: ReturnPickupTask,
  input: {
    code: string;
    conditions: Record<string, { condition: ExternalCondition; note: string }>;
    feeCollected: boolean;
  },
): string | null {
  if (t.status !== 'arrived') return tt('driver.labels.pickup-only-after-arriving-at-the-customer');
  if (!/^\d{6}$/.test(input.code.trim())) {
    return tt('driver.labels.the-6-digit-pickup-code-the-customer');
  }
  for (const item of t.items) {
    const c = input.conditions[item.id];
    if (!c) return tt('driver.labels.confirm-the-external-condition-of-every-item');
    if (['damaged_packaging', 'missing_parts_visible', 'other'].includes(c.condition)
      && c.note.trim().length < 3) {
      return tt('driver.labels.a-condition-note-is-required-for-damaged');
    }
  }
  if (t.evidence.length < 1) {
    return tt('driver.labels.upload-at-least-one-evidence-photo-before');
  }
  if (pickupCashToCollect(t) > 0 && !input.feeCollected) {
    return tt('driver.labels.collect-the-pickup-fee-in-cash-from', { v0: String(yer(pickupCashToCollect(t))) });
  }
  return null;
}
export function pickupCollectPayload(
  t: ReturnPickupTask,
  input: {
    code: string;
    conditions: Record<string, { condition: ExternalCondition; note: string }>;
    feeCollected: boolean;
  },
  idempotencyKey: string,
) {
  return {
    code: input.code.trim(),
    items: t.items.map((i) => ({
      returnItemId: i.id,
      quantityCollected: i.quantity,
      externalCondition: input.conditions[i.id].condition,
      ...(input.conditions[i.id].note.trim()
        ? { note: input.conditions[i.id].note.trim() } : {}),
    })),
    ...(pickupCashToCollect(t) > 0
      ? { feeCollectedYer: pickupCashToCollect(t) } : {}),
    idempotencyKey,
  };
}

/** نقد رسم الاستلام المطلوب من العميل عند الاستلام بحسب لقطة الطلب. */
export function pickupCashToCollect(t: ReturnPickupTask): number {
  return t.pickupFee.bearer === 'customer'
    && t.pickupFee.settlementMethod === 'cash_at_pickup'
    && t.pickupFee.settlementStatus === 'pending'
    ? t.pickupFee.remainingYer : 0;
}

/** الدفعة 23: «جلستي وأماني» — جلسات وجهاز تقريبي وحالة حساب. */
export interface SessionFamily{familyId:string;deviceType:string;browser:string;os:string;ipPrefix:string|null;createdAt:string;lastSeenAt:string;idleExpiresAt:string;absoluteExpiresAt:string;isCurrent:boolean}
export interface SecurityOverview{accountStatus:string;phoneMasked:string;role:string;isDemo:boolean;deletionScheduledAt:string|null;deletionGraceDays:number;activeSessionFamilies:number;pendingPhoneChange:{id:string;newPhoneMasked:string;expiresAt:string}|null;exports:DataExportItem[];securityAlerts:{id:string;type:string;titleAr:string; titleEn?: string | null;readAt:string|null;createdAt:string}[];otpNoteAr:string}
export interface DataExportItem{id:string;format:string;status:string;sha256:string|null;sizeBytes:number|null;downloadCount:number;expiresAt:string;createdAt:string;storageNoteAr:string}
export const ACCOUNT_STATUS_LABEL:Record<string,string>=localizedLabels({active:'driver.labels.active',deactivated:'driver.labels.disabled',deletion_pending:'driver.labels.pending-deletion',deleted:'driver.labels.deleted'});
export const DEVICE_TYPE_LABEL:Record<string,string>=localizedLabels({mobile:'driver.labels.mobile',tablet:'driver.labels.tablet',desktop:'driver.labels.desktop',unknown:'driver.labels.unknown-device'});
export const sessionDeviceLabel=(s:SessionFamily):string=>`${DEVICE_TYPE_LABEL[s.deviceType]??s.deviceType} · ${s.browser} · ${s.os}${s.ipPrefix?tt('driver.labels.network', { v0: String(s.ipPrefix) }):''}`;
export const isValidOtpCode=(code:string):boolean=>/^\d{6}$/.test(code.trim());
export const exportStatusLabel=(status:string):string=>({ready:tt('driver.labels.ready-to-download'),expired:tt('driver.labels.expired'),pending:tt('driver.labels.preparing'),failed:tt('driver.labels.failed')}[status]??status);

/** الدفعة 24: مركز إشعارات وتفضيلات داخلية فقط (لا SMS/FCM). */
export const NOTIFICATION_CATEGORY_LABEL: Record<string, string> = localizedLabels({
  order: 'driver.labels.orders', payment: 'driver.labels.payment-money', delivery: 'driver.labels.delivery',
  seller: 'driver.labels.seller-store', support: 'driver.labels.support', security: 'driver.labels.security',
  inventory: 'driver.labels.inventory',
});
export interface NotificationCenterItem {
  id: string; type: string; category: string; categoryLabelAr: string; categoryLabelEn?: string | null;
  priority: string; titleAr: string; titleEn: string; bodyAr?: string; bodyEn?: string | null;
  orderId?: string; orderNumber?: string; shipmentId?: string;
  linkPath: string | null; archivedAt: string | null;
  readAt?: string; createdAt: string;
}
export interface NotificationPreferences {
  mutedCategories: string[]; quietEnabled: boolean;
  quietStartMinute: number; quietEndMinute: number;
  quietStart: string; quietEnd: string; timezone: string;
  digestMode: string; digestHour: number;
  categories: { key: string; labelAr: string; labelEn?: string | null; mutable: boolean; muted: boolean }[];
  criticalNoteAr: string; channelNoteAr: string;
}
export function buildNotificationsQuery(input: {
  q?: string; category?: string; unreadOnly?: boolean;
  archived?: boolean; page?: number; pageSize?: number;
}): string {
  const params = new URLSearchParams();
  if (input.q?.trim()) params.set('q', input.q.trim());
  if (input.category) params.set('category', input.category);
  if (input.unreadOnly) params.set('unreadOnly', 'true');
  if (input.archived) params.set('archived', 'true');
  params.set('page', String(input.page ?? 1));
  params.set('pageSize', String(input.pageSize ?? 30));
  return params.toString();
}
/** الأمان لا يُكتم في الواجهة أيضاً؛ الفرض الحاسم خادمي. */
export function toggleMutedCategory(
  muted: string[], category: string,
): string[] {
  if (category === 'security') return muted;
  return muted.includes(category)
    ? muted.filter((c) => c !== category)
    : [...muted, category];
}
export function minuteToTime(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
export function timeToMinute(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

/** الدفعة 28: فلاتر تقارير بائع/سائق/إدارة — فترة عدن ونطاق تجريبي/حقيقي. */
export interface ReportFilter { from: string; to: string; scope: 'all' | 'real' | 'demo' }
export function reportQuery(f: ReportFilter, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (f.from) params.set('from', f.from);
  if (f.to) params.set('to', f.to);
  if (f.scope !== 'all') params.set('scope', f.scope);
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  const q = params.toString();
  return q ? `?${q}` : '';
}
export function barPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.min(100, Math.round((value / max) * 100));
}
export const REPORT_SCOPE_LABEL: Record<ReportFilter['scope'], string> = localizedLabels({
  all: 'driver.labels.all-demo-real-separated', real: 'driver.labels.real-only', demo: 'driver.labels.demo-mixed-only',
});

/** الدفعة 29: محتوى عربي مُدار وموافقات سياسات (الفرض خادمي). */
export interface PublicContent{slug:string;kind:string;consentType:string|null;audience:string;placement:string;sortOrder:number;isDemo:boolean;versionId:string;version:number;titleAr:string; titleEn:string|null;bodyHtmlAr:string;bodyTextAr:string;excerptAr:string|null;seo:{titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;canonicalPath:string};linkUrl:string|null;linkLabelAr:string|null;legalReviewRequired:boolean;publishedAt:string|null;updatedAt:string}
export interface ConsentState{type:'terms'|'privacy'|'marketing';slug:string;requiredForCheckout:boolean;legalReviewPending:boolean;currentVersionId:string|null;currentVersion:number|null;titleAr:string|null; titleEn?: string | null;granted:boolean;grantedAt:string|null}
export const CONTENT_KIND_LABEL:Record<string,string>=localizedLabels({page:'driver.labels.page',banner:'driver.labels.banner',faq:'driver.labels.faq',policy:'driver.labels.policy'});
export const CONSENT_LABEL:Record<string,string>=localizedLabels({terms:'driver.labels.terms-conditions',privacy:'driver.labels.privacy-policy',marketing:'driver.labels.marketing-consent-optional'});
export const contentPath=(slug:string)=>`/content/${encodeURIComponent(slug)}`;
export function missingRequiredConsents(consents:ConsentState[]):ConsentState[]{return consents.filter(c=>c.requiredForCheckout&&!c.granted)}
export function isSafeContentLink(url:string|null|undefined):boolean{
  if(!url)return false;
  if(/[\u0000-\u0020\u007f]/.test(url)||url.startsWith('//'))return false;
  if(/^(javascript|data|vbscript|file|blob):/i.test(url))return false;
  return /^https?:\/\/[^\s<>"']+$/i.test(url)||/^(mailto|tel):[^\s<>"']+$/i.test(url)||/^\/[^\s<>"']*$/.test(url)||/^#[A-Za-z0-9_-]*$/.test(url);
}
export function consentStatusLabel(c:ConsentState):string{
  if(c.legalReviewPending)return tt('driver.labels.draft-needing-legal-review-unpublished-and-does');
  if(c.granted)return tt('driver.labels.you-consented-to-version', { v0: String(c.currentVersion) });
  if(c.requiredForCheckout)return tt('driver.labels.your-consent-to-version-is-required-before', { v0: String(c.currentVersion) });
  return tt('driver.labels.you-have-not-agreed-yet-optional');
}

/** الدفعة 40: تهيئة وتدريب تشغيلي — مستندات وصفية فقط وشهادة داخلية. */
export interface OnboardingDocumentView{requirementId:string;code:string;titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;isRequired:boolean;isDemo:boolean;status:string;statusLabelAr:string; statusLabelEn?: string | null;submission:{id:string;description:string;externalRef:string|null;submittedAt:string;submissionCount:number;rejectionReason:string|null;version:number}|null}
export interface OnboardingLessonView{id:string;sortOrder:number;titleAr:string; titleEn?: string | null;bodyAr:string; bodyEn?: string | null;isDemo:boolean;completed:boolean;completedAt:string|null}
export interface OnboardingQuestionView{id:string;sortOrder:number;questionAr:string;options:string[];isDemo:boolean}
export interface OnboardingDetail{
  track:{id:string;role:string;titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;passScorePercent:number;maxQuizAttempts:number;certificateValidityDays:number|null;isActive:boolean;isDemo:boolean;version:number;disclaimerAr:string; disclaimerEn?: string | null};
  status:string;statusLabelAr:string; statusLabelEn?: string | null;
  enrollment:{id:string;role:string;sellerNameAr:string|null; sellerNameEn?: string | null;status:string;isDemo:boolean;version:number;submissionCount:number;decisionReason:string|null;submittedAt:string|null;approvedAt:string|null;completedAt:string|null}|null;
  steps:{id:string;kind:string;sortOrder:number;titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;status:string;completedAt:string|null}[];
  documents:OnboardingDocumentView[];
  lessons:OnboardingLessonView[];
  quiz:{passScorePercent:number;maxAttempts:number;attemptsUsed:number;attemptsRemaining:number;passed:boolean;bestScorePercent:number|null;lastScorePercent:number|null;questions:OnboardingQuestionView[];attempts:{id:string;attemptNumber:number;scorePercent:number;passed:boolean;createdAt:string}[]};
  certificate:{id:string;code:string;isDemo:boolean;issuedAt:string;expiresAt:string|null;noteAr:string; noteEn?: string | null}|null;
  readiness:{documentsReady:boolean;documentsApproved:boolean;lessonsReady:boolean;quizPassed:boolean;canSubmit:boolean;blockersAr:string[]};
  attempt?:{attemptNumber:number;scorePercent:number;passed:boolean};
}
export const ONBOARDING_STATUS_LABEL:Record<string,string>=localizedLabels({not_started:'driver.labels.not-started-yet',in_progress:'driver.labels.in-progress',submitted:'driver.labels.submitted-awaiting-admin-review',approved:'driver.labels.approved-complete-to-issue-the-certificate',resubmission_required:'driver.labels.resubmission-required',completed:'driver.labels.completed-with-an-internal-certificate'});
export const ONBOARDING_STEP_STATUS_LABEL:Record<string,string>=localizedLabels({not_started:'driver.labels.not-started',in_progress:'driver.labels.in-progress-2',completed:'driver.labels.completed'});
export const onboardingScopeLabel=(isDemo:boolean)=>isDemo?tt('driver.labels.labelled-demo'):tt('driver.labels.real');
export function onboardingProgressPercent(d:OnboardingDetail):number{
  if(!d.steps.length)return 0;
  const done=d.steps.filter(s=>s.status==='completed').length;
  return Math.round((done*100)/d.steps.length);
}
/** جسم إرسال اختبار: كل سؤال مجاب مرة واحدة، بلا إجابات صحيحة من العميل. */
export function buildQuizAnswersBody(
  questions:OnboardingQuestionView[],
  chosen:Record<string,number>,
  idempotencyKey:string,
):{answers:{questionId:string;optionIndex:number}[];idempotencyKey:string}|null{
  const answers:{questionId:string;optionIndex:number}[]=[];
  for(const q of questions){
    const optionIndex=chosen[q.id];
    if(!Number.isInteger(optionIndex)||optionIndex<0||optionIndex>=q.options.length)return null;
    answers.push({questionId:q.id,optionIndex});
  }
  return{answers,idempotencyKey};
}
export const onboardingEditable=(status:string)=>['not_started','in_progress','resubmission_required'].includes(status);
