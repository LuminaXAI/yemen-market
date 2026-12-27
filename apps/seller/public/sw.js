/* الدفعة 42 — Service Worker (أساس الدفعة 27) واجهة seller (إصدار 51.1.0).
 * يخزّن أصولاً ثابتة وعامة فقط: صفحة انقطاع عربية وأيقونات وبيان
 * وملفات /_next/static. لا يخزّن أبداً: /api/ (طلبات وحسابات ودفع
 * ورموز وكوكيز)، ولا صفحات تنقّل، ولا صوراً موقعة. صلاحيات الخادم
 * هي الحاكمة دائماً؛ الكاش لا يمنح أي وصول. فصل أدوار: كاش هذه
 * الواجهة باسمها وحده ولا يمس كاش واجهة أخرى.
 * تحديث آمن: لا تفعيل تلقائي لإصدار جديد أثناء الاستخدام؛ الواجهة
 * تُعلم المستخدم وتفعّل بطلبه (SKIP_WAITING)، وعند التفعيل تُحذف
 * كاشات الإصدارات القديمة لهذه الواجهة فقط. فشل تثبيت إصدار جديد
 * يبقي القديم عاملاً (سلوك المتصفح القياسي) بلا كسر.
 * Web Push تجهيز فقط: معالج push جاهز لكن لا إرسال مفعّلاً قبل
 * مفاتيح VAPID وخدمة إرسال واختبار وصول فعلي. */
const APP = 'seller';
const VERSION = '51.1.0';
const STATIC_CACHE = 'ym-' + APP + '-static-v' + VERSION;
const PRECACHE = [
  '/offline',
  '/manifest.webmanifest',
  '/manifest.en.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('ym-' + APP + '-') && key !== STATIC_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data.type === 'WIPE_CACHES') {
    // خروج/تبديل حساب: مسح كاش هذه الواجهة كاملاً ثم إعادة تخزين
    // الهيكل العام الآمن وحده حتى تعمل صفحة الانقطاع لاحقاً.
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((key) => key.startsWith('ym-' + APP + '-'))
              .map((key) => caches.delete(key)),
          ),
        )
        .then(() => caches.open(STATIC_CACHE))
        .then((cache) => cache.addAll(PRECACHE)),
    );
  }
});

function isCacheableStatic(url) {
  return (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/manifest.en.webmanifest' ||
    url.pathname === '/offline'
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return; // لا كاش لكتابة أبداً
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // شبكة فقط: حسابات وطلبات ودفع
  if (request.mode === 'navigate') {
    // تنقّل: شبكة أولاً (روابط مباشرة حية)، وعند الانقطاع صفحة
    // انقطاع عربية — لا نسخة مخزنة من صفحة فيها بيانات مستخدم.
    event.respondWith(
      fetch(request).catch(() =>
        caches.match('/offline', { cacheName: STATIC_CACHE }),
      ),
    );
    return;
  }
  if (isCacheableStatic(url)) {
    event.respondWith(
      caches.match(request, { cacheName: STATIC_CACHE }).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.ok) {
            const clone = response.clone();
            caches
              .open(STATIC_CACHE)
              .then((cache) => cache.put(request, clone));
          }
          return response;
        });
      }),
    );
  }
  // غير ذلك: شبكة فقط بلا تخزين.
});

/* تجهيز Web Push فقط — لا إرسال مفعّلاً بعد (انظر الترويسة). */
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = {};
  }
  const title = typeof payload.title === 'string' ? payload.title : 'متجر اليمن';
  const body = typeof payload.body === 'string' ? payload.body : 'عندك إشعار جديد داخل التطبيق';
  const path =
    typeof payload.url === 'string' && payload.url.startsWith('/') && !payload.url.startsWith('//')
      ? payload.url
      : '/';
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      dir: 'rtl',
      lang: 'ar',
      data: { url: path },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
            client.navigate(path);
            return client.focus();
          }
        }
        return self.clients.openWindow(path);
      }),
  );
});
