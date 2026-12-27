/**
 * الدفعة 30: رفض إقلاع الإنتاج غير الآمن — حالات سلبية صريحة.
 * كل حالة تُبنى على بيئة إنتاج سليمة كاملة ثم تُفسد بنداً واحداً،
 * فيُثبت أن الرفض بسبب ذلك البند وحده. لا قاعدة بيانات هنا:
 * تحقق البيئة نقي، ورفض بيانات Seed التجريبية في القاعدة
 * مختبَر في ops-readiness وعمليةً في رحلة الدفعة 30.
 */
import {
  assertProductionEnvironment,
  isWideCorsOrigin,
  parseCorsOrigins,
  validateEnvironment,
} from '../src/ops/env-validation';

const strong = (seed: string) => `${seed}-A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6`;

function validProductionEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://app:placeholder@db.invalid:5432/ym',
    JWT_ACCESS_SECRET: strong('access'),
    JWT_REFRESH_SECRET: strong('refresh'),
    PRODUCT_IMAGE_SIGNING_SECRET: strong('img'),
    PAYMENT_RECEIPT_SIGNING_SECRET: strong('receipt'),
    EVIDENCE_SIGNING_SECRET: strong('evidence'),
    SUPPORT_SIGNING_SECRET: strong('support'),
    DELIVERY_OTP_SECRET: strong('delivery'),
    RETURN_PICKUP_CODE_SECRET: strong('pickup'),
    BACKUP_ENCRYPTION_KEY: strong('backup'),
    BACKUP_KEY_IS_DEMO: 'false',
    AUTH_DEV_OTP_EXPOSE: 'false',
    SMS_PROVIDER: 'contracted-provider',
    ALLOW_REFERENCE_SEED: 'false',
    SEED_DEMO_DATA: 'false',
    DEMO_SEED_ENABLED: 'false',
    COOKIE_SECURE: 'true',
    TLS_TERMINATION: 'proxy',
    TRUST_PROXY: 'true',
    APP_BASE_URL: 'https://store.example.invalid',
    ADMIN_BASE_URL: 'https://admin.example.invalid',
    BACKUP_SCHEDULE_ENABLED: 'true',
    CORS_ORIGINS: 'https://store.example.invalid,https://admin.example.invalid',
  } as NodeJS.ProcessEnv;
}

function codesWith(patch: Record<string, string | undefined>): string[] {
  const env = validProductionEnv();
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return validateEnvironment(env).map((i) => i.code);
}

describe('الدفعة 30 — رفض إقلاع إنتاج غير آمن', () => {
  it('بيئة إنتاج سليمة كاملة تمر بلا مشاكل ولا يرمي التأكيد', () => {
    expect(validateEnvironment(validProductionEnv())).toEqual([]);
    expect(() =>
      assertProductionEnvironment(validProductionEnv()),
    ).not.toThrow();
    // CORS فارغ آمن أيضاً: الواجهات عبر BFF خادمياً.
    expect(codesWith({ CORS_ORIGINS: undefined })).toEqual([]);
    expect(codesWith({ CORS_ORIGINS: '' })).toEqual([]);
  });

  it('Seed تجريبي مفعّل بأي علم يُرفض', () => {
    expect(codesWith({ ALLOW_REFERENCE_SEED: 'true' })).toContain(
      'REFERENCE_SEED_ALLOWED',
    );
    expect(codesWith({ SEED_DEMO_DATA: 'true' })).toContain(
      'REFERENCE_SEED_ALLOWED',
    );
    expect(codesWith({ DEMO_SEED_ENABLED: 'true' })).toContain(
      'REFERENCE_SEED_ALLOWED',
    );
  });

  it('OTP تجريبي: كشف الرمز أو مزود SMS وهمي/غائب يُرفض', () => {
    expect(codesWith({ AUTH_DEV_OTP_EXPOSE: 'true' })).toContain(
      'DEV_OTP_EXPOSED',
    );
    for (const sms of ['mock', 'demo', 'dev', '', undefined]) {
      expect(codesWith({ SMS_PROVIDER: sms })).toContain(
        'SMS_PROVIDER_NOT_REAL',
      );
    }
  });

  it('أسرار ضعيفة/افتراضية/قصيرة/غائبة تُرفض كلها', () => {
    const secretNames = [
      'JWT_ACCESS_SECRET',
      'JWT_REFRESH_SECRET',
      'PRODUCT_IMAGE_SIGNING_SECRET',
      'PAYMENT_RECEIPT_SIGNING_SECRET',
      'EVIDENCE_SIGNING_SECRET',
      'SUPPORT_SIGNING_SECRET',
      'DELIVERY_OTP_SECRET',
      'RETURN_PICKUP_CODE_SECRET',
      'BACKUP_ENCRYPTION_KEY',
    ];
    for (const name of secretNames) {
      expect(codesWith({ [name]: undefined })).toContain(
        'WEAK_OR_DEFAULT_SECRET',
      );
      expect(codesWith({ [name]: 'short' })).toContain(
        'WEAK_OR_DEFAULT_SECRET',
      );
      expect(
        codesWith({ [name]: 'change-me-change-me-change-me-123456' }),
      ).toContain('WEAK_OR_DEFAULT_SECRET');
      expect(
        codesWith({ [name]: 'demo-local-only-demo-local-only-1234' }),
      ).toContain('WEAK_OR_DEFAULT_SECRET');
      expect(codesWith({ [name]: 'a'.repeat(48) })).toContain(
        'WEAK_OR_DEFAULT_SECRET',
      );
    }
    // سرّا JWT متماثلان ولو قويين.
    const same = strong('same');
    expect(
      codesWith({ JWT_ACCESS_SECRET: same, JWT_REFRESH_SECRET: same }),
    ).toContain('JWT_SECRETS_IDENTICAL');
    // مفتاح نسخ تجريبي موسوم ولو طويلاً.
    expect(codesWith({ BACKUP_KEY_IS_DEMO: 'true' })).toContain(
      'DEMO_BACKUP_KEY',
    );
  });

  it('CORS واسع بكل صوره يُرفض، وغير https أو بمسار يُرفض', () => {
    for (const wide of [
      '*',
      '*.example.invalid',
      'https://*.example.invalid',
      'null',
      'https://store.example.invalid,*',
    ]) {
      expect(codesWith({ CORS_ORIGINS: wide })).toContain(
        'CORS_ORIGIN_TOO_WIDE',
      );
      expect(isWideCorsOrigin(wide.split(',').pop() as string)).toBe(true);
    }
    for (const bad of [
      'http://store.example.invalid',
      'https://store.example.invalid/path',
      'store.example.invalid',
      'https://user:pass@store.example.invalid',
    ]) {
      expect(codesWith({ CORS_ORIGINS: bad })).toContain(
        'CORS_ORIGIN_NOT_HTTPS_ORIGIN',
      );
    }
    // تصفية parseCorsOrigins: الواسع لا يصل enableCors أبداً.
    expect(
      parseCorsOrigins({
        CORS_ORIGINS: '*,https://store.example.invalid,null',
      } as NodeJS.ProcessEnv),
    ).toEqual(['https://store.example.invalid']);
    expect(parseCorsOrigins({} as NodeJS.ProcessEnv)).toEqual([]);
  });

  it('كوكيز غير آمنة وTLS غير صريح وبروكسي متناقض تُرفض', () => {
    expect(codesWith({ COOKIE_SECURE: 'false' })).toContain(
      'COOKIE_NOT_SECURE',
    );
    expect(codesWith({ COOKIE_SECURE: undefined })).toContain(
      'COOKIE_NOT_SECURE',
    );
    expect(codesWith({ TLS_TERMINATION: undefined })).toContain(
      'TLS_MODE_NOT_EXPLICIT',
    );
    expect(codesWith({ TRUST_PROXY: 'false' })).toContain(
      'TRUST_PROXY_NOT_EXPLICIT',
    );
    expect(
      codesWith({ TLS_TERMINATION: 'direct', TRUST_PROXY: 'true' }),
    ).toContain('TRUST_PROXY_WITHOUT_PROXY');
    expect(codesWith({ APP_BASE_URL: 'http://store.example.invalid' })).toContain(
      'BASE_URL_NOT_HTTPS',
    );
  });

  it('التأكيد يرمي في الإنتاج فقط ولا يسرّب قيم الأسرار', () => {
    const bad = validProductionEnv();
    bad.CORS_ORIGINS = '*';
    bad.JWT_ACCESS_SECRET = 'short-secret-value';
    let message = '';
    try {
      assertProductionEnvironment(bad);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('Production environment refused');
    expect(message).toContain('CORS_ORIGIN_TOO_WIDE');
    expect(message).not.toContain('short-secret-value');
    // خارج الإنتاج لا رمي: التطوير المحلي يعمل بتحذيرات فقط.
    const dev = { ...bad, NODE_ENV: 'development' } as NodeJS.ProcessEnv;
    expect(() => assertProductionEnvironment(dev)).not.toThrow();
  });
});
