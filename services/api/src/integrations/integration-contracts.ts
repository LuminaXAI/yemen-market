/**
 * الدفعة 34 — عقود Adapter للتكاملات المستقبلية الآمنة.
 *
 * القائم أصلاً ولا يُكرَّر هنا: التوصيل
 * (`delivery/delivery.adapter.ts`: يدوي داخلي حقيقي + Mock خارجي
 * موسوم) والتخزين الخاص المحلي
 * (`product-images/storage.adapter.ts`). هذا الملف يكمل العقود
 * الناقصة فقط: بوابة دفع، SMS، Push (Web Push/FCM)،
 * خرائط/ترميز جغرافي — بواجهات TypeScript وأخطاء مصنفة ومهلة
 * وإعادة محاولة وعدم تكرار ومحاكاة Mock موسومة صراحة في الاسم
 * والرمز والاستجابة (`isDemo: true` ومراجع تبدأ DEMO-).
 *
 * لا تنفيذ حقيقي ولا اتصال خارجي ولا مفاتيح في هذه الدفعة:
 * التفعيل الحقيقي يحتاج حساباً وعقداً ومفاتيح من مدير أسرار
 * وقرار شهاب (انظر docs/INTEGRATIONS.md)، والإنتاج يرفض
 * Mock/تجريبي في `ops/env-validation.ts`.
 */

export type IntegrationKind =
  | 'payment'
  | 'delivery'
  | 'sms'
  | 'push'
  | 'storage'
  | 'geocoding';

/** وضع التشغيل الصريح: لا يُعرض تجريبي على أنه حقيقي أبداً. */
export type IntegrationMode =
  | 'mock-demo'
  | 'manual-internal'
  | 'local-private'
  | 'disabled'
  | 'real-contracted';

export type IntegrationErrorCode =
  | 'NOT_CONFIGURED'
  | 'VALIDATION'
  | 'TIMEOUT'
  | 'TRANSIENT_PROVIDER'
  | 'PERMANENT_PROVIDER'
  | 'IDEMPOTENCY_CONFLICT'
  | 'PROVIDER_UNAUTHORIZED';

const RETRYABLE: ReadonlySet<IntegrationErrorCode> = new Set([
  'TIMEOUT',
  'TRANSIENT_PROVIDER',
]);

/**
 * خطأ تكامل مصنف. الرسالة آمنة للعرض/السجل: لا مفاتيح ولا
 * هواتف كاملة ولا أجسام مزوّد خام — التفاصيل الحساسة لا تدخل
 * أصلاً (يمرّر المنفّذ الحقيقي رمزاً مصنفاً فقط).
 */
export class IntegrationError extends Error {
  readonly retryable: boolean;
  constructor(
    readonly kind: IntegrationKind,
    readonly code: IntegrationErrorCode,
    messageAr: string,
  ) {
    super(messageAr);
    this.name = 'IntegrationError';
    this.retryable = RETRYABLE.has(code);
  }
}

/** تنقية أي نص قبل سجل/خطأ: مفاتيح ورموز وهواتف يمنية كاملة. */
export function redactIntegrationText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, 'Bearer [REDACTED]')
    .replace(/(api[_-]?key|secret|token|password|authorization)\s*[:=]\s*(Bearer\s+)?\S+/gi, '$1=[REDACTED]')
    .replace(/\+?9677\d{8}/g, '+9677••••••••')
    .replace(/\b7\d{8}\b/g, '7••••••••');
}

export interface RetryPolicy {
  /** مهلة المحاولة الواحدة بالمللي ثانية. */
  timeoutMs: number;
  /** عدد المحاولات الكلي (1 = بلا إعادة). */
  maxAttempts: number;
  /** تراجع أسي يبدأ من هذه القيمة. */
  baseDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  timeoutMs: 10_000,
  maxAttempts: 3,
  baseDelayMs: 250,
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * تنفيذ عملية مزوّد بمهلة وإعادة محاولة للأخطاء العابرة فقط.
 * عملية مغيّرة (دفع/إرسال) لا تُعاد بلا مفتاح عدم تكرار، حتى لا
 * يتكرر أثرها عند المزوّد؛ القراءة الآمنة تمرّر `mutating: false`.
 */
export async function withIntegrationRetry<T>(
  kind: IntegrationKind,
  options: {
    mutating: boolean;
    idempotencyKey?: string;
    policy?: Partial<RetryPolicy>;
    sleepFn?: (ms: number) => Promise<void>;
  },
  operation: (attempt: number) => Promise<T>,
): Promise<T> {
  const policy = { ...DEFAULT_RETRY_POLICY, ...options.policy };
  if (options.mutating && policy.maxAttempts > 1 && !options.idempotencyKey) {
    throw new IntegrationError(
      kind,
      'VALIDATION',
      'إعادة محاولة عملية مغيّرة تتطلب مفتاح عدم تكرار',
    );
  }
  const wait = options.sleepFn ?? sleep;
  let lastError: IntegrationError | undefined;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    try {
      return await Promise.race([
        operation(attempt),
        wait(policy.timeoutMs).then(() => {
          throw new IntegrationError(kind, 'TIMEOUT', 'انتهت مهلة مزوّد التكامل');
        }),
      ]);
    } catch (error) {
      const classified =
        error instanceof IntegrationError
          ? error
          : new IntegrationError(
              kind,
              'TRANSIENT_PROVIDER',
              'فشل عابر عند مزوّد التكامل',
            );
      lastError = classified;
      if (!classified.retryable || attempt === policy.maxAttempts) {
        throw classified;
      }
      await wait(policy.baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw lastError as IntegrationError;
}

/** قاعدة كل Adapter: رمز ووضع صريحان لا يقبلان اللبس. */
export interface IntegrationAdapter {
  readonly kind: IntegrationKind;
  readonly code: string;
  readonly mode: IntegrationMode;
  readonly isDemo: boolean;
}

/* ---------------- بوابة دفع (مستقبلية؛ الحالي COD + تحويل يدوي) ---------------- */

export interface PaymentChargeInput {
  orderId: string;
  orderNumber: string;
  amountYer: number;
  currency: 'YER';
  idempotencyKey: string;
  /** مرجع عودة داخلي آمن فقط، لا رابط خارجي من العميل. */
  returnPath: string;
}

export interface PaymentChargeResult {
  providerCode: string;
  providerRef: string;
  status: 'pending' | 'authorized' | 'failed';
  /** رابط دفع المزوّد عند الحقيقي؛ Mock يعيد null صراحة. */
  redirectUrl: string | null;
  isDemo: boolean;
}

export interface PaymentGatewayAdapter extends IntegrationAdapter {
  readonly kind: 'payment';
  createCharge(input: PaymentChargeInput): Promise<PaymentChargeResult>;
  /** استعلام حالة بمرجع المزوّد؛ مصدر الحقيقة Webhook موقّع لاحقاً. */
  getCharge(providerRef: string): Promise<PaymentChargeResult>;
  refund(input: {
    providerRef: string;
    amountYer: number;
    idempotencyKey: string;
  }): Promise<{ providerRef: string; status: 'pending' | 'refunded'; isDemo: boolean }>;
}

/** محاكاة دفع موسومة للاختبار/التطوير فقط — لا مال يتحرك أبداً. */
export class MockPaymentGatewayAdapter implements PaymentGatewayAdapter {
  readonly kind = 'payment' as const;
  readonly code = 'mock-payment-demo';
  readonly mode = 'mock-demo' as const;
  readonly isDemo = true;
  private readonly byKey = new Map<string, { fingerprint: string; result: PaymentChargeResult }>();
  private readonly byRef = new Map<string, PaymentChargeResult>();
  private seq = 0;

  async createCharge(input: PaymentChargeInput): Promise<PaymentChargeResult> {
    if (!Number.isInteger(input.amountYer) || input.amountYer <= 0 || !input.idempotencyKey) {
      throw new IntegrationError('payment', 'VALIDATION', 'مبلغ أو مفتاح عدم تكرار غير صالح');
    }
    const fingerprint = `${input.orderId}:${input.amountYer}:${input.currency}`;
    const existing = this.byKey.get(input.idempotencyKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new IntegrationError(
          'payment',
          'IDEMPOTENCY_CONFLICT',
          'مفتاح عدم التكرار استُخدم لطلب دفع مختلف',
        );
      }
      return existing.result;
    }
    const result: PaymentChargeResult = {
      providerCode: this.code,
      providerRef: `DEMO-PAY-${++this.seq}`,
      status: 'pending',
      redirectUrl: null,
      isDemo: true,
    };
    this.byKey.set(input.idempotencyKey, { fingerprint, result });
    this.byRef.set(result.providerRef, result);
    return result;
  }

  async getCharge(providerRef: string): Promise<PaymentChargeResult> {
    const found = this.byRef.get(providerRef);
    if (!found) {
      throw new IntegrationError('payment', 'PERMANENT_PROVIDER', 'مرجع دفع تجريبي غير معروف');
    }
    return found;
  }

  async refund(input: { providerRef: string; amountYer: number; idempotencyKey: string }) {
    if (!this.byRef.has(input.providerRef) || input.amountYer <= 0 || !input.idempotencyKey) {
      throw new IntegrationError('payment', 'VALIDATION', 'طلب استرداد تجريبي غير صالح');
    }
    return { providerRef: `DEMO-REFUND-${input.providerRef}`, status: 'pending' as const, isDemo: true };
  }
}

/* ---------------- SMS (مستقبلي؛ الحالي OTP تجريبي موسوم) ---------------- */

export interface SmsSendInput {
  /** هاتف مطبّع +9677xxxxxxxx؛ لا يُسجَّل كاملاً أبداً. */
  phoneE164: string;
  templateCode: 'otp' | 'order_update' | 'delivery_update';
  /** متغيرات قالب فقط، لا نص حر يحمل أسراراً في السجلات. */
  variables: Record<string, string>;
  idempotencyKey: string;
}

export interface SmsSendResult {
  providerCode: string;
  providerRef: string;
  status: 'queued' | 'sent' | 'failed';
  /** وجهة مقنّعة للعرض/السجل. */
  maskedPhone: string;
  isDemo: boolean;
}

export interface SmsAdapter extends IntegrationAdapter {
  readonly kind: 'sms';
  send(input: SmsSendInput): Promise<SmsSendResult>;
}

export function maskPhone(phoneE164: string): string {
  return phoneE164.replace(/(\+9677)\d{4}(\d{4})/, '$1••••$2');
}

/** محاكاة SMS موسومة: لا رسالة تصل ولا رمز يُخزَّن أو يُسجَّل. */
export class MockSmsAdapter implements SmsAdapter {
  readonly kind = 'sms' as const;
  readonly code = 'mock-sms-demo';
  readonly mode = 'mock-demo' as const;
  readonly isDemo = true;
  private readonly seen = new Map<string, SmsSendResult>();
  private seq = 0;

  async send(input: SmsSendInput): Promise<SmsSendResult> {
    if (!/^\+9677\d{8}$/.test(input.phoneE164) || !input.idempotencyKey) {
      throw new IntegrationError('sms', 'VALIDATION', 'رقم هاتف أو مفتاح عدم تكرار غير صالح');
    }
    const existing = this.seen.get(input.idempotencyKey);
    if (existing) return existing;
    const result: SmsSendResult = {
      providerCode: this.code,
      providerRef: `DEMO-SMS-${++this.seq}`,
      status: 'queued',
      maskedPhone: maskPhone(input.phoneE164),
      isDemo: true,
    };
    this.seen.set(input.idempotencyKey, result);
    return result;
  }
}

/* ---------------- Push (مستقبلي؛ الحالي داخل التطبيق + تجهيز Web Push معطّل) ---------------- */

export interface PushSendInput {
  userId: string;
  channel: 'web_push' | 'fcm';
  titleAr: string;
  bodyAr: string;
  /** مسار داخلي آمن فقط (يبدأ / ولا يحمل بروتوكولاً). */
  internalPath: string;
  idempotencyKey: string;
}

export interface PushSendResult {
  providerCode: string;
  providerRef: string;
  status: 'queued' | 'sent' | 'failed' | 'disabled';
  isDemo: boolean;
}

export interface PushAdapter extends IntegrationAdapter {
  readonly kind: 'push';
  send(input: PushSendInput): Promise<PushSendResult>;
}

/** محاكاة Push موسومة: لا إشعار يصل أي جهاز. */
export class MockPushAdapter implements PushAdapter {
  readonly kind = 'push' as const;
  readonly code = 'mock-push-demo';
  readonly mode = 'mock-demo' as const;
  readonly isDemo = true;
  private readonly seen = new Map<string, PushSendResult>();
  private seq = 0;

  async send(input: PushSendInput): Promise<PushSendResult> {
    if (
      !input.userId ||
      !input.idempotencyKey ||
      !input.internalPath.startsWith('/') ||
      input.internalPath.startsWith('//')
    ) {
      throw new IntegrationError('push', 'VALIDATION', 'بيانات إشعار أو مسار داخلي غير صالح');
    }
    const existing = this.seen.get(input.idempotencyKey);
    if (existing) return existing;
    const result: PushSendResult = {
      providerCode: this.code,
      providerRef: `DEMO-PUSH-${++this.seq}`,
      status: 'queued',
      isDemo: true,
    };
    this.seen.set(input.idempotencyKey, result);
    return result;
  }
}

/* ---------------- خرائط/ترميز جغرافي (مستقبلي؛ الحالي مناطق مرجعية) ---------------- */

export interface GeocodeResult {
  providerCode: string;
  latitude: number;
  longitude: number;
  /** دقة تقريبية معلنة، لا ادعاء دقة عنوان. */
  accuracy: 'governorate' | 'district' | 'address';
  isDemo: boolean;
}

export interface GeocodingAdapter extends IntegrationAdapter {
  readonly kind: 'geocoding';
  geocode(input: {
    governorateCode: string;
    districtCode?: string;
    addressText?: string;
  }): Promise<GeocodeResult>;
  reverseGeocode(input: { latitude: number; longitude: number }): Promise<{
    providerCode: string;
    governorateCode: string | null;
    districtCode: string | null;
    isDemo: boolean;
  }>;
}

/**
 * محاكاة ترميز جغرافي موسومة: نقطة تجريبية ثابتة معلنة
 * (وسط اليمن تقريباً) بدقة محافظة — لا تُستخدم لتوصيل حقيقي.
 */
export class MockGeocodingAdapter implements GeocodingAdapter {
  readonly kind = 'geocoding' as const;
  readonly code = 'mock-geocoding-demo';
  readonly mode = 'mock-demo' as const;
  readonly isDemo = true;

  async geocode(input: { governorateCode: string }): Promise<GeocodeResult> {
    if (!input.governorateCode) {
      throw new IntegrationError('geocoding', 'VALIDATION', 'رمز محافظة مطلوب');
    }
    return {
      providerCode: this.code,
      latitude: 15.5,
      longitude: 47.5,
      accuracy: 'governorate',
      isDemo: true,
    };
  }

  async reverseGeocode(input: { latitude: number; longitude: number }) {
    if (
      !Number.isFinite(input.latitude) ||
      input.latitude < -90 ||
      input.latitude > 90 ||
      !Number.isFinite(input.longitude) ||
      input.longitude < -180 ||
      input.longitude > 180
    ) {
      throw new IntegrationError('geocoding', 'VALIDATION', 'إحداثيات غير صالحة');
    }
    return {
      providerCode: this.code,
      governorateCode: null,
      districtCode: null,
      isDemo: true,
    };
  }
}

/* ---------------- سجل حالة التكاملات الستة ---------------- */

export interface IntegrationStatus {
  kind: IntegrationKind;
  mode: IntegrationMode;
  providerCode: string;
  isDemo: boolean;
  /** ما يلزم للتفعيل الحقيقي باختصار؛ التفاصيل في docs/INTEGRATIONS.md. */
  activationNoteAr: string;
}

function modeOf(raw: string | undefined, fallback: IntegrationMode): IntegrationMode {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return fallback;
  if (['mock', 'demo', 'dev', 'mock-demo'].includes(v) || v.includes('mock')) return 'mock-demo';
  if (v === 'manual') return 'manual-internal';
  if (v === 'local' || v === 'local-private') return 'local-private';
  if (v === 'disabled' || v === 'none' || v === 'off') return 'disabled';
  return 'real-contracted';
}

/**
 * حالة التكاملات من البيئة بلا كشف أي قيمة سرية: أسماء أوضاع
 * فقط. الافتراضيات تطابق الواقع الحالي (توصيل يدوي، تخزين
 * محلي خاص، SMS/Push/دفع/خرائط غير حقيقية).
 */
export function integrationStatuses(
  env: NodeJS.ProcessEnv = process.env,
): IntegrationStatus[] {
  const rows: Array<[IntegrationKind, string | undefined, IntegrationMode, string]> = [
    ['payment', env.PAYMENT_PROVIDER, 'disabled', 'بوابة/محفظة بعقد ومفاتيح وWebhooks موقعة وقرار شهاب؛ الحالي COD وتحويل يدوي'],
    ['delivery', env.DELIVERY_PROVIDER, 'manual-internal', 'شركة توصيل بعقد وWebhooks موقعة أو قرار اكتفاء باليدوي؛ الحالي يدوي داخلي'],
    ['sms', env.SMS_PROVIDER, 'mock-demo', 'مزود SMS بعقد ومفاتيح وقوالب معتمدة؛ الحالي OTP تجريبي موسوم'],
    ['push', env.PUSH_PROVIDER, 'disabled', 'VAPID وخدمة إرسال واختبار وصول أو مشروع FCM؛ الحالي داخل التطبيق فقط'],
    ['storage', env.STORAGE_PROVIDER, 'local-private', 'S3/MinIO خاص بعقد ومفاتيح ونسخ خارج خادم؛ الحالي محلي خاص موقّع'],
    ['geocoding', env.GEOCODING_PROVIDER, 'disabled', 'مزود خرائط بمفتاح وحدود كلفة وخصوصية موقع؛ الحالي مناطق مرجعية بلا إحداثيات'],
  ];
  return rows.map(([kind, raw, fallback, activationNoteAr]) => {
    const mode = modeOf(raw, fallback);
    return {
      kind,
      mode,
      providerCode: (raw ?? '').trim().toLowerCase() || fallback,
      isDemo: mode === 'mock-demo',
      activationNoteAr,
    };
  });
}
