#!/usr/bin/env python3
"""الدفعة 27: توليد أيقونات وبيانات Manifest وService Worker لكل واجهة.

مستقل لكل دور (اسم/وصف/ألوان/حرف/كاش منفصل). يُعاد تشغيله عند تغيير
الهوية أو إصدار الخدمة العاملة؛ المخرجات تُحفظ في apps/*/public.
لا أسرار هنا، ولا ادعاء تطبيق متجر: PWA ويب قابل للتثبيت فقط.
"""
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
FONT = "/usr/share/fonts/truetype/noto/NotoKufiArabic-Bold.ttf"
VERSION = "42.1.0"

APPS = {
    "store": {
        "name": "متجر اليمن — تسوّق من صنعاء",
        "short": "متجر اليمن",
        "description": "متجر إلكتروني يمني متعدد البائعين: منتجات محلية، دفع عند الاستلام أو تحويل يدوي، توصيل داخل صنعاء ثم بقية المحافظات.",
        "letter": "ي",
        "theme": "#0c3b2e",
        "bg": "#faf6ec",
        "shortcuts": [
            {"name": "سلتي", "short_name": "السلة", "url": "/?view=cart"},
            {"name": "مفضلتي", "short_name": "المفضلة", "url": "/?view=favorites"},
            {"name": "طلباتي", "short_name": "طلباتي", "url": "/?view=orders"},
        ],
    },
    "seller": {
        "name": "لوحة البائع — متجر اليمن",
        "short": "بائع اليمن",
        "description": "لوحة بائع متجر اليمن: منتجاتك ومخزونك وطلباتك ومستحقاتك وتسوياتك وإشعاراتك.",
        "letter": "ب",
        "theme": "#14532d",
        "bg": "#faf6ec",
        "shortcuts": [],
    },
    "driver": {
        "name": "واجهة السائق — متجر اليمن",
        "short": "سائق اليمن",
        "description": "واجهة سائق متجر اليمن: مهام التوصيل المعيّنة، تحصيل النقد عند الاستلام، إثبات التسليم برمز العميل.",
        "letter": "س",
        "theme": "#0c3b2e",
        "bg": "#faf6ec",
        "shortcuts": [],
    },
    "admin": {
        "name": "إدارة متجر اليمن",
        "short": "إدارة اليمن",
        "description": "لوحة إدارة متجر اليمن: طلبات وتوصيل وتحصيل وتشغيل متجر إلكتروني يمني متعدد البائعين.",
        "letter": "إ",
        "theme": "#1c2420",
        "bg": "#faf6ec",
        "shortcuts": [],
    },
}

SW_TEMPLATE = """/* الدفعة 27 — Service Worker واجهة __APP__ (إصدار __VERSION__).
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
const APP = '__APP__';
const VERSION = '__VERSION__';
const STATIC_CACHE = 'ym-' + APP + '-static-v' + VERSION;
const PRECACHE = [
  '/offline',
  '/manifest.webmanifest',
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
"""


def hex_to_rgb(value: str):
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def make_icon(size: int, letter: str, theme: str, maskable: bool = False) -> Image.Image:
    img = Image.new("RGB", (size, size), hex_to_rgb(theme))
    draw = ImageDraw.Draw(img)
    # حلقة ذهبية وحرف الدور؛ المنطقة الآمنة للقناع 80% في المنتصف.
    inset = int(size * (0.20 if maskable else 0.09))
    draw.ellipse(
        [inset, inset, size - inset, size - inset],
        outline=hex_to_rgb("#c9a227"),
        width=max(4, size // 42),
    )
    font_size = int(size * (0.34 if maskable else 0.42))
    font = ImageFont.truetype(FONT, font_size)
    bbox = draw.textbbox((0, 0), letter, font=font)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text(
        ((size - w) / 2 - bbox[0], (size - h) / 2 - bbox[1]),
        letter,
        font=font,
        fill=hex_to_rgb("#e7c65a"),
    )
    return img


def main() -> None:
    for app, cfg in APPS.items():
        public = ROOT / "apps" / app / "public"
        icons = public / "icons"
        icons.mkdir(parents=True, exist_ok=True)
        make_icon(192, cfg["letter"], cfg["theme"]).save(icons / "icon-192.png", optimize=True)
        make_icon(512, cfg["letter"], cfg["theme"]).save(icons / "icon-512.png", optimize=True)
        make_icon(512, cfg["letter"], cfg["theme"], maskable=True).save(
            icons / "maskable-512.png", optimize=True
        )
        make_icon(180, cfg["letter"], cfg["theme"]).save(
            icons / "apple-touch-icon.png", optimize=True
        )
        manifest = {
            "name": cfg["name"],
            "short_name": cfg["short"],
            "description": cfg["description"],
            "id": f"/{app}",
            "start_url": "/",
            "scope": "/",
            "display": "standalone",
            "orientation": "portrait",
            "dir": "rtl",
            "lang": "ar",
            "theme_color": cfg["theme"],
            "background_color": cfg["bg"],
            "categories": ["shopping", "business"],
            "icons": [
                {"src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
                {"src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
                {"src": "/icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
            ],
        }
        if cfg["shortcuts"]:
            manifest["shortcuts"] = [
                {**s, "icons": [{"src": "/icons/icon-192.png", "sizes": "192x192"}]}
                for s in cfg["shortcuts"]
            ]
        (public / "manifest.webmanifest").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        (public / "sw.js").write_text(
            SW_TEMPLATE.replace("__APP__", app).replace("__VERSION__", VERSION),
            encoding="utf-8",
        )
        print(f"{app}: icons+manifest+sw v{VERSION}")


if __name__ == "__main__":
    main()
