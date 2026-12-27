/**
 * الدفعة 26 + الدفعة 30: تحقق إقلاع بيئة الإنتاج. في
 * NODE_ENV=production يُرفض الإقلاع عند: أسرار افتراضية/ضعيفة/
 * قصيرة/تجريبية، OTP تجريبي (لا مزود SMS حقيقي مكوَّن)، تفعيل
 * Seed تجريبي أو بياناته في القاعدة (يُفحص في OpsService)،
 * CORS واسع (* أو نطاق فرعي بري أو null أو أصل غير https)،
 * كوكيز غير آمنة، مفتاح نسخ تجريبي، أو غياب إعداد TLS/بروكسي
 * موثوق صريح. القيم لا تظهر في الأخطاء — أسماء فقط.
 * خارج الإنتاج تُعاد التحذيرات نفسها لعرضها في لوحة الصحة.
 */

export interface EnvIssue {
  code: string;
  name: string;
  messageAr: string;
}

const SECRET_NAMES = [
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'PRODUCT_IMAGE_SIGNING_SECRET',
  'PAYMENT_RECEIPT_SIGNING_SECRET',
  'EVIDENCE_SIGNING_SECRET',
  'SUPPORT_SIGNING_SECRET',
  'DELIVERY_OTP_SECRET',
  'RETURN_PICKUP_CODE_SECRET',
  'BACKUP_ENCRYPTION_KEY',
] as const;

/** أعلام تفعيل بذرة تجريبية/مرجعية — أيٌّ منها true يُرفض إنتاجياً. */
const SEED_FLAG_NAMES = [
  'ALLOW_REFERENCE_SEED',
  'SEED_DEMO_DATA',
  'DEMO_SEED_ENABLED',
] as const;

/**
 * الدفعة 30: أصول CORS المسموحة من CORS_ORIGINS (قائمة مفصولة
 * بفواصل). فارغ = لا CORS إطلاقاً (الواجهات الأربع تتصل عبر BFF
 * خادمياً من نفس الأصل، فهذا هو الافتراضي الآمن). لا يُقبل
 * أبداً * أو *.نطاق أو null — لا في الإنتاج ولا في التطوير:
 * تُصفّى هنا حتى لا يصل واسعٌ إلى enableCors بأي حال.
 */
export function parseCorsOrigins(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const raw = (env.CORS_ORIGINS ?? '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0 && !isWideCorsOrigin(o));
}

export function isWideCorsOrigin(origin: string): boolean {
  const o = origin.trim().toLowerCase();
  return (
    o === '*' ||
    o === 'null' ||
    o.startsWith('*.') ||
    o.includes('://*.') ||
    o.includes('*')
  );
}

const WEAK_MARKERS = [
  'dev-only',
  'change-me',
  'changeme',
  'demo-',
  'test-only',
  'example',
  'placeholder',
  '__set_',
  'password',
  'secret123',
];

export function isWeakSecret(value: string | undefined): boolean {
  if (!value) return true;
  const v = value.trim();
  if (v.length < 32) return true;
  const lower = v.toLowerCase();
  if (WEAK_MARKERS.some((m) => lower.includes(m))) return true;
  // تنوع منخفض: حرف واحد مكرر أو أبجدية متسلسلة بسيطة.
  if (new Set(v).size < 8) return true;
  return false;
}

export function isDemoBackupKey(value: string | undefined): boolean {
  if (!value) return false;
  const lower = value.toLowerCase();
  return (
    lower.includes('demo') ||
    lower.includes('dev-only') ||
    lower.includes('test-only')
  );
}

export function validateEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): EnvIssue[] {
  const issues: EnvIssue[] = [];
  const add = (code: string, name: string, messageAr: string) =>
    issues.push({ code, name, messageAr });

  if (!env.DATABASE_URL) {
    add('DATABASE_URL_MISSING', 'DATABASE_URL', 'رابط قاعدة البيانات إلزامي');
  }
  for (const name of SECRET_NAMES) {
    if (isWeakSecret(env[name])) {
      add(
        'WEAK_OR_DEFAULT_SECRET',
        name,
        `${name} مفقود أو افتراضي أو ضعيف أو تجريبي (يلزم 32 حرفاً فأكثر من مدير أسرار)`,
      );
    }
  }
  if (
    env.JWT_ACCESS_SECRET &&
    env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET
  ) {
    add(
      'JWT_SECRETS_IDENTICAL',
      'JWT_REFRESH_SECRET',
      'سر الوصول وسر التحديث يجب أن يختلفا',
    );
  }
  if (env.AUTH_DEV_OTP_EXPOSE === 'true') {
    add(
      'DEV_OTP_EXPOSED',
      'AUTH_DEV_OTP_EXPOSE',
      'كشف رمز OTP في الاستجابة ممنوع في الإنتاج',
    );
  }
  const sms = (env.SMS_PROVIDER ?? '').trim().toLowerCase();
  if (!sms || sms === 'mock' || sms === 'demo' || sms === 'dev') {
    add(
      'SMS_PROVIDER_NOT_REAL',
      'SMS_PROVIDER',
      'لا مزود SMS حقيقي مكوَّن — OTP الحالي تجريبي موسوم ولا يصلح إنتاجاً',
    );
  }
  // الدفعة 34: أي مزوّد تكامل Mock/تجريبي صريح يُرفض إنتاجياً
  // (دفع/توصيل/Push/خرائط/تخزين). المعطّل الصريح أو اليدوي
  // الداخلي أو المحلي الخاص أوضاع صادقة لا تُرفض بذاتها؛
  // SMS وحده إلزامي الحقيقية أعلاه لأن OTP لا يعمل بدونه.
  for (const name of [
    'PAYMENT_PROVIDER',
    'DELIVERY_PROVIDER',
    'PUSH_PROVIDER',
    'GEOCODING_PROVIDER',
    'STORAGE_PROVIDER',
  ] as const) {
    const v = (env[name] ?? '').trim().toLowerCase();
    if (v && (v.includes('mock') || v.includes('demo') || v === 'dev')) {
      add(
        'MOCK_PROVIDER_IN_PRODUCTION',
        name,
        `${name} تجريبي/Mock موسوم — ممنوع في الإنتاج؛ فعّل مزوّداً حقيقياً بعقد أو عطّله صراحة`,
      );
    }
  }
  for (const name of SEED_FLAG_NAMES) {
    if (env[name] === 'true') {
      add(
        'REFERENCE_SEED_ALLOWED',
        name,
        'تفعيل بذرة مرجعية/تجريبية ممنوع في الإنتاج',
      );
    }
  }
  if (env.BACKUP_KEY_IS_DEMO === 'true' || isDemoBackupKey(env.BACKUP_ENCRYPTION_KEY)) {
    add(
      'DEMO_BACKUP_KEY',
      'BACKUP_ENCRYPTION_KEY',
      'مفتاح تشفير النسخ تجريبي موسوم — يلزم مفتاح إنتاجي من مدير أسرار',
    );
  }
  // CORS: فارغ آمن (BFF خادمي). أي أصل واسع أو غير https أو
  // بمسار يُرفض؛ الأصول الصريحة https فقط وبأصل كامل بلا مسار.
  const corsRaw = (env.CORS_ORIGINS ?? '').trim();
  if (corsRaw) {
    for (const origin of corsRaw.split(',').map((o) => o.trim()).filter(Boolean)) {
      if (isWideCorsOrigin(origin)) {
        add(
          'CORS_ORIGIN_TOO_WIDE',
          'CORS_ORIGINS',
          'CORS واسع (* أو نطاق فرعي بري أو null) ممنوع في الإنتاج — أصول صريحة فقط أو اتركه فارغاً',
        );
        break;
      }
      let parsed: URL | null = null;
      try {
        parsed = new URL(origin);
      } catch {
        parsed = null;
      }
      if (
        !parsed ||
        parsed.protocol !== 'https:' ||
        parsed.pathname !== '/' ||
        parsed.search ||
        parsed.hash ||
        parsed.username ||
        parsed.password
      ) {
        add(
          'CORS_ORIGIN_NOT_HTTPS_ORIGIN',
          'CORS_ORIGINS',
          'كل أصل CORS في الإنتاج يجب أن يكون أصل https صريحاً بلا مسار أو بيانات دخول',
        );
        break;
      }
    }
  }
  if (env.COOKIE_SECURE !== 'true') {
    add(
      'COOKIE_NOT_SECURE',
      'COOKIE_SECURE',
      'كوكيز الجلسة يجب أن تكون Secure صراحة (COOKIE_SECURE=true خلف TLS)',
    );
  }
  const tlsMode = (env.TLS_TERMINATION ?? '').trim().toLowerCase();
  if (tlsMode !== 'proxy' && tlsMode !== 'direct') {
    add(
      'TLS_MODE_NOT_EXPLICIT',
      'TLS_TERMINATION',
      'وضع TLS يجب أن يُصرَّح: proxy (بروكسي موثوق ينهي TLS) أو direct',
    );
  } else if (tlsMode === 'proxy' && env.TRUST_PROXY !== 'true') {
    add(
      'TRUST_PROXY_NOT_EXPLICIT',
      'TRUST_PROXY',
      'خلف بروكسي موثوق يلزم TRUST_PROXY=true صراحة وإلا لا تُوثق ترويسات التحويل',
    );
  } else if (tlsMode === 'direct' && env.TRUST_PROXY === 'true') {
    add(
      'TRUST_PROXY_WITHOUT_PROXY',
      'TRUST_PROXY',
      'TRUST_PROXY=true بلا بروكسي يسمح بتزوير ترويسات التحويل — عطّله أو صرّح بوضع proxy',
    );
  }
  for (const name of ['APP_BASE_URL', 'ADMIN_BASE_URL'] as const) {
    const value = env[name];
    if (value && !value.startsWith('https://')) {
      add(
        'BASE_URL_NOT_HTTPS',
        name,
        `${name} يجب أن يكون https في الإنتاج`,
      );
    }
  }
  if (env.BACKUP_SCHEDULE_ENABLED !== 'true') {
    add(
      'BACKUP_SCHEDULE_DISABLED',
      'BACKUP_SCHEDULE_ENABLED',
      'جدولة النسخ الاحتياطي يجب أن تكون مفعّلة في الإنتاج (وخارج الخادم لاحقاً بقرار شهاب)',
    );
  }
  return issues;
}

/** يُستدعى عند الإقلاع: إنتاج بلا بيئة سليمة = رفض صريح. */
export function assertProductionEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.NODE_ENV !== 'production') return;
  const issues = validateEnvironment(env);
  if (issues.length > 0) {
    throw new Error(
      'Production environment refused: ' +
        issues.map((i) => `${i.code}(${i.name})`).join(', '),
    );
  }
}
