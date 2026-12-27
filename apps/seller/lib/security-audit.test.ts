import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * الدفعة 33: حراسة أمان BFF والواجهة — CSRF بأصل الطلب، رفض
 * مقاطع مسار ملتوية (../) تتجاوز قائمة المسارات المسموحة، حد حجم
 * جسم قبل التخزين في الذاكرة، عدم ثقة X-Forwarded-For إلا خلف
 * بروكسي موثوق صريح، وترويسات أمان صفحات Next. السلوك الحي
 * (رفض فعلي 403/404/413) يُثبت في رحلة الدفعة 33 عبر BFF.
 */
const route = readFileSync(
  join(process.cwd(), 'app/api/[...path]/route.ts'),
  'utf8',
);
const nextConfig = readFileSync(join(process.cwd(), 'next.config.ts'), 'utf8');

describe('security audit (batch 33)', () => {
  it('CSRF: فحص Origin/Sec-Fetch-Site للطلبات المغيّرة', () => {
    expect(route).toContain('sec-fetch-site');
    expect(route).toContain('CSRF_BLOCKED');
    expect(route).toContain('isCrossSiteMutation');
  });
  it('مسار: رفض .. والمقاطع الفارغة/الملتوية قبل قائمة السماح', () => {
    expect(route).toContain('isSafePathParts');
    expect(route).toContain("p !== '..'");
  });
  it('جسم الطلب محدود الحجم بقراءة متدفقة لا تخزين غير محدود', () => {
    expect(route).toContain('MAX_BODY_BYTES');
    expect(route).toContain('readBodyCapped');
    expect(route).toContain('PAYLOAD_TOO_LARGE');
    expect(route).not.toContain('await req.arrayBuffer()');
  });
  it('X-Forwarded-For لا يُوثق إلا بـTRUST_PROXY=true صريح', () => {
    expect(route).toMatch(/process\.env\.TRUST_PROXY\s*===\s*'true'/);
  });
  it('ترويسات أمان صفحات Next وCSP مقيدة', () => {
    for (const h of [
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Referrer-Policy',
      'Content-Security-Policy',
      'Permissions-Policy',
      "frame-ancestors 'none'",
      "object-src 'none'",
    ]) {
      expect(nextConfig).toContain(h);
    }
  });
});
