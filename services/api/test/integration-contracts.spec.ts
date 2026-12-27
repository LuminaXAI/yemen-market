import {
  IntegrationError,
  MockGeocodingAdapter,
  MockPaymentGatewayAdapter,
  MockPushAdapter,
  MockSmsAdapter,
  integrationStatuses,
  redactIntegrationText,
  withIntegrationRetry,
} from '../src/integrations/integration-contracts';
import { MockExternalDeliveryProvider } from '../src/delivery/delivery.adapter';
import { validateEnvironment } from '../src/ops/env-validation';

/**
 * الدفعة 34 — عقود تكاملات مستقبلية: محاكاة موسومة لا تُعرض
 * حقيقية، عدم تكرار، مهلة/إعادة محاولة، أخطاء مصنفة، تنقية
 * أسرار، ورفض Mock إنتاجياً. لا اتصال خارجي ولا مفاتيح هنا.
 */
describe('Integration contracts (batch 34)', () => {
  it('labels every mock explicitly in code, mode, reference and result', async () => {
    const payment = new MockPaymentGatewayAdapter();
    const charge = await payment.createCharge({
      orderId: 'demo-order',
      orderNumber: 'DEMO-1',
      amountYer: 1000,
      currency: 'YER',
      idempotencyKey: 'demo-key-1',
      returnPath: '/orders/demo',
    });
    expect(payment.code).toContain('mock');
    expect(payment.mode).toBe('mock-demo');
    expect(charge.isDemo).toBe(true);
    expect(charge.providerRef).toMatch(/^DEMO-/);
    expect(charge.redirectUrl).toBeNull();

    const sms = new MockSmsAdapter();
    const sent = await sms.send({
      phoneE164: '+967700000000',
      templateCode: 'otp',
      variables: {},
      idempotencyKey: 'demo-sms-1',
    });
    expect(sent.isDemo).toBe(true);
    expect(sent.providerRef).toMatch(/^DEMO-/);
    expect(sent.maskedPhone).not.toContain('00000000');

    const push = new MockPushAdapter();
    const pushed = await push.send({
      userId: 'demo-user',
      channel: 'web_push',
      titleAr: 'تجريبي',
      bodyAr: 'تجريبي موسوم',
      internalPath: '/orders',
      idempotencyKey: 'demo-push-1',
    });
    expect(pushed.isDemo).toBe(true);

    const geo = new MockGeocodingAdapter();
    const point = await geo.geocode({ governorateCode: 'sanaa-city' });
    expect(point.isDemo).toBe(true);
    expect(point.accuracy).toBe('governorate');

    const delivery = new MockExternalDeliveryProvider();
    expect(delivery.isDemo).toBe(true);
    expect(delivery.code).toContain('mock');
  });

  it('is idempotent per key and conflicts on a different payload', async () => {
    const payment = new MockPaymentGatewayAdapter();
    const input = {
      orderId: 'demo-order',
      orderNumber: 'DEMO-2',
      amountYer: 2000,
      currency: 'YER' as const,
      idempotencyKey: 'demo-key-2',
      returnPath: '/orders/demo',
    };
    const first = await payment.createCharge(input);
    const replay = await payment.createCharge(input);
    expect(replay.providerRef).toBe(first.providerRef);
    await expect(
      payment.createCharge({ ...input, amountYer: 3000 }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });

    const sms = new MockSmsAdapter();
    const smsInput = {
      phoneE164: '+967700000000',
      templateCode: 'otp' as const,
      variables: {},
      idempotencyKey: 'demo-sms-2',
    };
    expect((await sms.send(smsInput)).providerRef).toBe(
      (await sms.send(smsInput)).providerRef,
    );
  });

  it('classifies validation errors and rejects unsafe push paths', async () => {
    const push = new MockPushAdapter();
    await expect(
      push.send({
        userId: 'demo-user',
        channel: 'fcm',
        titleAr: 'x',
        bodyAr: 'y',
        internalPath: '//evil.example',
        idempotencyKey: 'demo-push-2',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION', retryable: false });
    const geo = new MockGeocodingAdapter();
    await expect(
      geo.reverseGeocode({ latitude: 999, longitude: 0 }),
    ).rejects.toBeInstanceOf(IntegrationError);
  });

  it('retries transient failures with backoff and times out explicitly', async () => {
    let attempts = 0;
    const result = await withIntegrationRetry(
      'sms',
      { mutating: true, idempotencyKey: 'demo-retry', policy: { baseDelayMs: 1, timeoutMs: 1000 }, sleepFn: async () => undefined },
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new IntegrationError('sms', 'TRANSIENT_PROVIDER', 'عابر');
        }
        return 'ok';
      },
    );
    expect(result).toBe('ok');
    expect(attempts).toBe(3);

    await expect(
      withIntegrationRetry(
        'payment',
        { mutating: true, policy: { maxAttempts: 3 } },
        async () => 'never',
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    await expect(
      withIntegrationRetry(
        'geocoding',
        { mutating: false, policy: { timeoutMs: 5, maxAttempts: 1, baseDelayMs: 1 } },
        () => new Promise((resolve) => setTimeout(() => resolve('late'), 50)),
      ),
    ).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true });
  });

  it('redacts secrets, bearer tokens and full phones from text', () => {
    const dirty =
      'api_key=abc123 Authorization: Bearer xyz.token-123 phone +967712345678';
    const clean = redactIntegrationText(dirty);
    expect(clean).not.toContain('abc123');
    expect(clean).not.toContain('xyz.token-123');
    expect(clean).not.toContain('12345678');
  });

  it('reports honest integration modes without secret values', () => {
    const statuses = integrationStatuses({});
    expect(statuses.map((s) => s.kind)).toEqual([
      'payment', 'delivery', 'sms', 'push', 'storage', 'geocoding',
    ]);
    const byKind = Object.fromEntries(statuses.map((s) => [s.kind, s]));
    expect(byKind.delivery.mode).toBe('manual-internal');
    expect(byKind.storage.mode).toBe('local-private');
    expect(byKind.sms.isDemo).toBe(true);
    expect(byKind.payment.mode).toBe('disabled');
    expect(JSON.stringify(statuses)).not.toMatch(/key|secret/i);
  });

  it('refuses explicit mock providers in production, allows honest modes', () => {
    const strong = (seed: string) => `${seed}-A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6`;
    const base: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://app:placeholder@db.invalid:5432/app',
      JWT_ACCESS_SECRET: strong('access'),
      JWT_REFRESH_SECRET: strong('refresh'),
      PRODUCT_IMAGE_SIGNING_SECRET: strong('image'),
      PAYMENT_RECEIPT_SIGNING_SECRET: strong('receipt'),
      EVIDENCE_SIGNING_SECRET: strong('evidence'),
      SUPPORT_SIGNING_SECRET: strong('support'),
      DELIVERY_OTP_SECRET: strong('delivery'),
      RETURN_PICKUP_CODE_SECRET: strong('pickup'),
      BACKUP_ENCRYPTION_KEY: strong('backup'),
      AUTH_DEV_OTP_EXPOSE: 'false',
      SMS_PROVIDER: 'contracted-provider',
      COOKIE_SECURE: 'true',
      TLS_TERMINATION: 'proxy',
      TRUST_PROXY: 'true',
      BACKUP_SCHEDULE_ENABLED: 'true',
      PAYMENT_PROVIDER: 'disabled',
      DELIVERY_PROVIDER: 'manual',
      PUSH_PROVIDER: 'disabled',
      GEOCODING_PROVIDER: 'disabled',
      STORAGE_PROVIDER: 'local-private',
    };
    expect(validateEnvironment(base)).toEqual([]);
    for (const name of [
      'PAYMENT_PROVIDER', 'DELIVERY_PROVIDER', 'PUSH_PROVIDER',
      'GEOCODING_PROVIDER', 'STORAGE_PROVIDER',
    ]) {
      const codes = validateEnvironment({ ...base, [name]: 'mock' }).map((i) => i.code);
      expect(codes).toContain('MOCK_PROVIDER_IN_PRODUCTION');
    }
  });
});
