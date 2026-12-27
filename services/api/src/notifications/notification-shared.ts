/**
 * الدفعة 24: منطق مركز الإشعارات المشترك — فئات وأولوية وروابط
 * داخلية آمنة وتفضيلات (كتم/هدوء ليلي/ملخص) وقوالب بمتغيرات آمنة.
 * يستخدمه معالج Outbox عند الإنشاء وخدمة المركز عند العرض، فلا
 * يتفرع التصنيف بين مسارين. الحرج (أمان ومال) لا يُكتم ولا يُؤجل.
 * قنوات داخلية فقط: لا SMS/FCM حقيقي بعد.
 */

export const NOTIFICATION_CATEGORIES = [
  'order', 'payment', 'delivery', 'seller', 'support', 'security',
  'inventory',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const CATEGORY_LABEL_AR: Record<NotificationCategory, string> = {
  order: 'طلبات', payment: 'دفع ومال', delivery: 'توصيل',
  seller: 'بائع ومتجر', support: 'دعم', security: 'أمان',
  inventory: 'مخزون',
};

export function isNotificationCategory(
  value: unknown,
): value is NotificationCategory {
  return typeof value === 'string'
    && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

/** تصنيف نوع إشعار قائم؛ مرآة تحديث الترحيلة 29 للقائم. */
export function categoryOfType(type: string): NotificationCategory {
  if (type.startsWith('security_')) return 'security';
  if (
    type.startsWith('payment_') || type.startsWith('refund_')
    || type.startsWith('seller_payable') || type.startsWith('seller_debit')
    || type.startsWith('seller_settlement')
  ) return 'payment';
  if (
    type.startsWith('shipment') || type.startsWith('delivery')
    || type.startsWith('return_pickup')
    // الدفعة 73: تغير إتاحة سائق ومنع تعيينه فئتهما توصيل.
    || type.startsWith('driver_availability_')
    || type === 'driver_assignment_blocked'
  ) return 'delivery';
  if (
    type.startsWith('support_') || type.startsWith('dispute')
    // الدفعة 36: مهام التشغيل الداخلية متابعة دعم/تشغيل داخلية،
    // فئتها القائمة support ورابطها /tasks من حمولة Outbox الآمنة.
    || type.startsWith('ops_task_')
    // الدفعة 37: تقرير الجدولة اليومي الداخلي فئته support ورابطه /scheduler.
    || type.startsWith('scheduler_')
    // الدفعة 40: تهيئة وتدريب بائع/سائق فئتها support ورابطها /onboarding.
    || type.startsWith('onboarding_')
  ) {
    return 'support';
  }
  if (
    type.startsWith('stock_') || type.startsWith('favorite_')
    // الدفعة 61: عودة مخزون متغير محفوظ في قائمة فئتها مخزون
    // القائمة، فتحترم كتم/هدوء/ملخص العميل كتنبيهات المفضلة.
    || type.startsWith('saved_list_')
    // الدفعة 67: مطابقة بحث محفوظ فئتها مخزون القائمة كالمفضلة.
    || type.startsWith('saved_search_')
  ) {
    return 'inventory';
  }
  if (
    type.startsWith('seller_application')
    || type.startsWith('seller_closure_')
    || type.startsWith('product_review')
    // الدفعة 56: أسئلة منتج قبل الشراء فئتها بائع ومتجر.
    || type.startsWith('product_question_')
    // الدفعة 60: منتج جديد لمتجر متابَع فئته القائمة بائع ومتجر،
    // فيحترم كتم/هدوء/ملخص العميل ولا يمس حرج أمان/مال.
    || type === 'store_new_product'
    // الدفعة 71: إعلان متجر وإخفاؤه فئتهما بائع ومتجر القائمة.
    || type === 'store_announcement'
    || type === 'seller_announcement_hidden'
    // الدفعة 80: انتهاء إعلان متجر فئته بائع ومتجر القائمة.
    || type === 'seller_announcement_expired'
    // الدفعة 85: تعديل نهاية إعلان نشط فئته بائع ومتجر القائمة.
    || type === 'seller_announcement_active_end_adjusted'
  ) return 'seller';
  return 'order';
}

/** أنواع مال حرجة لا تُكتم؛ الأمان كله حرج بفئته. */
const CRITICAL_TYPES = new Set([
  'payment_approved', 'payment_rejected', 'payment_refunded',
  'payment_expired', 'payment_refund_pending', 'refund_approved',
  'refund_executed', 'seller_payable_reversed', 'seller_debit_repaid',
]);

export function priorityOfType(type: string): 'normal' | 'critical' {
  return categoryOfType(type) === 'security' || CRITICAL_TYPES.has(type)
    ? 'critical'
    : 'normal';
}

/** رابط داخلي آمن فقط: يبدأ بشرطة مائلة واحدة ولا مخطط ولا مضيف. */
export function isSafeLinkPath(value: unknown): value is string {
  return typeof value === 'string'
    && /^\/[a-z0-9][a-z0-9/_-]*$/.test(value)
    && !value.includes('..');
}

export function linkForNotification(input: {
  orderId?: string | null;
  shipmentId?: string | null;
  category: NotificationCategory;
}): { linkPath: string | null; entityType: string | null; entityId: string | null } {
  if (input.orderId && /^[A-Za-z0-9_-]+$/.test(input.orderId)) {
    return {
      linkPath: `/orders/${input.orderId}`,
      entityType: 'order', entityId: input.orderId,
    };
  }
  if (input.shipmentId && /^[A-Za-z0-9_-]+$/.test(input.shipmentId)) {
    return {
      linkPath: `/shipments/${input.shipmentId}`,
      entityType: 'shipment', entityId: input.shipmentId,
    };
  }
  if (input.category === 'security') {
    return { linkPath: '/account/security', entityType: 'account', entityId: null };
  }
  if (input.category === 'support') {
    return { linkPath: '/support', entityType: 'support', entityId: null };
  }
  if (input.category === 'inventory') {
    return { linkPath: '/inventory', entityType: 'inventory', entityId: null };
  }
  return { linkPath: '/notifications', entityType: null, entityId: null };
}

export interface PreferenceShape {
  mutedCategories: string[];
  quietEnabled: boolean;
  quietStartMinute: number;
  quietEndMinute: number;
  digestMode: string;
  digestHour: number;
}

export const DEFAULT_PREFERENCE: PreferenceShape = {
  mutedCategories: [], quietEnabled: false,
  quietStartMinute: 1320, quietEndMinute: 420,
  digestMode: 'off', digestHour: 9,
};

/** عدن UTC+3 بلا توقيت صيفي؛ حساب صريح بلا مكتبة مناطق زمنية. */
const ADEN_OFFSET_MINUTES = 180;

export function adenMinuteOfDay(at: Date): number {
  const utc = at.getUTCHours() * 60 + at.getUTCMinutes();
  return (utc + ADEN_OFFSET_MINUTES) % 1440;
}

export function inQuietWindow(
  pref: PreferenceShape, at: Date,
): boolean {
  if (!pref.quietEnabled) return false;
  const minute = adenMinuteOfDay(at);
  const { quietStartMinute: start, quietEndMinute: end } = pref;
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}

/** لحظة انتهاء نافذة الهدوء الحالية (أقرب نهاية قادمة بعد at). */
export function quietEndsAt(pref: PreferenceShape, at: Date): Date {
  const minute = adenMinuteOfDay(at);
  let delta = pref.quietEndMinute - minute;
  if (delta <= 0) delta += 1440;
  const base = new Date(at);
  base.setUTCSeconds(0, 0);
  return new Date(base.getTime() + delta * 60_000);
}

/** أقرب ساعة ملخص يومية قادمة بتوقيت عدن (بعد at بصرامة). */
export function nextDigestAt(pref: PreferenceShape, at: Date): Date {
  const targetMinute = pref.digestHour * 60;
  const minute = adenMinuteOfDay(at);
  let delta = targetMinute - minute;
  if (delta <= 0) delta += 1440;
  const base = new Date(at);
  base.setUTCSeconds(0, 0);
  return new Date(base.getTime() + delta * 60_000);
}

export type DeliveryDecision =
  | { state: 'delivered'; availableAt: null }
  | { state: 'suppressed'; availableAt: null }
  | { state: 'quiet_held' | 'digest_pending'; availableAt: Date };

/**
 * قرار تسليم إشعار جديد بحسب تفضيلات المستلم. الحرج يتجاوز كل
 * شيء؛ الكتم يخفي (يبقى سجلاً مكبوتاً لا يظهر ولا يُعدّ)؛ الملخص
 * اليومي يجمع غير الحرج؛ الهدوء يؤجل الظهور لنهاية النافذة.
 */
export function decideDelivery(input: {
  category: NotificationCategory;
  priority: 'normal' | 'critical';
  pref: PreferenceShape | null;
  at: Date;
}): DeliveryDecision {
  if (input.priority === 'critical' || !input.pref) {
    return { state: 'delivered', availableAt: null };
  }
  const pref = input.pref;
  if (
    input.category !== 'security'
    && pref.mutedCategories.includes(input.category)
  ) {
    return { state: 'suppressed', availableAt: null };
  }
  if (pref.digestMode === 'daily') {
    return { state: 'digest_pending', availableAt: nextDigestAt(pref, input.at) };
  }
  if (inQuietWindow(pref, input.at)) {
    return { state: 'quiet_held', availableAt: quietEndsAt(pref, input.at) };
  }
  return { state: 'delivered', availableAt: null };
}

// ---------- قوالب بمتغيرات آمنة ----------

const VARIABLE_NAME = /^[a-z][a-zA-Z0-9_]{0,40}$/;
const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function templateVariablesIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(PLACEHOLDER)) {
    found.push(match[1].trim());
  }
  return found;
}

/** يتحقق أن كل عنصر نائب معلن واسم صالح؛ يعيد الخطأ أو null. */
export function validateTemplateText(
  texts: string[], declared: string[],
): string | null {
  for (const name of declared) {
    if (!VARIABLE_NAME.test(name)) return `اسم متغير غير صالح: ${name}`;
  }
  if (new Set(declared).size !== declared.length) {
    return 'متغيرات مكررة في القالب';
  }
  for (const text of texts) {
    if (/<\/?[a-zA-Z][^>]*>/.test(text)) {
      return 'وسوم HTML ممنوعة في قوالب الإشعارات';
    }
    for (const name of templateVariablesIn(text)) {
      if (!VARIABLE_NAME.test(name)) return `عنصر نائب غير صالح: ${name}`;
      if (!declared.includes(name)) return `متغير غير معلن في القالب: ${name}`;
    }
    // أقواس متبقية بعد إزالة العناصر النائبة = صياغة مكسورة/حقن.
    const rest = text.replace(PLACEHOLDER, '');
    if (rest.includes('{{') || rest.includes('}}')) {
      return 'صياغة قالب مكسورة';
    }
  }
  return null;
}

/** تهريب قيمة متغير: لا HTML ولا عناصر نائبة متداخلة ولا تحكم. */
export function sanitizeVariableValue(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== 'string') return null;
  const clean = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return clean.length > 0 ? clean : null;
}

export function renderTemplateText(
  text: string, values: Record<string, unknown>,
): { ok: true; text: string } | { ok: false; error: string } {
  let error: string | null = null;
  const rendered = text.replace(PLACEHOLDER, (_all, raw: string) => {
    const name = raw.trim();
    const value = sanitizeVariableValue(values[name]);
    if (value === null) {
      error = `قيمة متغير مفقودة أو غير صالحة: ${name}`;
      return '';
    }
    return value;
  });
  if (error) return { ok: false, error };
  return { ok: true, text: rendered.slice(0, 500) };
}

/** تنقية رسالة خطأ Outbox قبل الحفظ/العرض: بلا أسرار أو روابط. */
export function sanitizeOutboxError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[redacted-url]')
    .replace(/(password|token|secret)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, 300);
}
