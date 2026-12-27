import type { NextConfig } from 'next';

/** الدفعة 27: الخدمة العاملة لا تُخزّن في كاش HTTP حتى يصل إصدارها
 * الجديد فوراً عند فحص التحديث، ونطاقها الجذر صراحة. */
const config: NextConfig = {
  poweredByHeader: false,
  // الدفعة 30: مخرجات standalone لحاوية Docker صغيرة غير جذر؛
  // التشغيل المحلي المباشر بـnext start يبقى يعمل كما هو.
  output: 'standalone',
  async headers() {
    return [
      {
        // الدفعة 33: ترويسات أمان كل الصفحات وCSP مقيدة (سكربتات
        // Next الداخلية تحتاج unsafe-inline؛ لا مصادر خارجية أصلاً).
        // HSTS يضيفها بروكسي TLS عند الاستضافة حتى لا تُفرض على
        // تطوير محلي http.
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(), geolocation=(), payment=()',
          },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        ],
      },
      {
        source: '/manifest.webmanifest',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=3600' },
          { key: 'Content-Type', value: 'application/manifest+json; charset=utf-8' },
        ],
      },
    ];
  },
};
export default config;
