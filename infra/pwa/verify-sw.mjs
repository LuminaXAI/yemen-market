#!/usr/bin/env node
/**
 * الدفعة 27 — محاكاة Service Worker كل واجهة في بيئة Node معزولة:
 * تثبيت وهيكل عام، عدم تخزين API/كتابة/تنقل، انقطاع تنقل لصفحة
 * عربية، كاش أصول ثابتة، حذف كاش إصدار قديم عند التفعيل دون مس
 * أدوار أخرى، تفعيل متحكم SKIP_WAITING، ومسح خروج WIPE_CACHES.
 * ليست اختبار تثبيت على هاتف أو متصفح حقيقي ولا تدّعي ذلك.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APPS = ['store', 'seller', 'driver', 'admin'];
let checks = 0;
let failures = 0;
function check(name, condition) {
  checks += 1;
  if (condition) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✕ ${name}`);
  }
}

function makeResponse(body, ok = true) {
  return {
    ok,
    body,
    clone() {
      return makeResponse(body, ok);
    },
  };
}

async function runApp(app) {
  console.log(`== ${app}`);
  const source = readFileSync(join(ROOT, 'apps', app, 'public', 'sw.js'), 'utf8');
  const listeners = {};
  const stores = new Map(); // cacheName -> Map(url -> response)
  let online = true;
  let skipWaitingCalls = 0;
  let claimCalls = 0;

  const cacheApi = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async addAll(urls) {
          for (const url of urls) store.set(new URL(url, 'http://localhost').href, makeResponse(`shell:${url}`));
        },
        async put(request, response) {
          store.set(typeof request === 'string' ? request : request.url, response);
        },
        async match(request) {
          return store.get(typeof request === 'string' ? request : request.url);
        },
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name) {
      return stores.delete(name);
    },
    async match(request, options = {}) {
      const url =
        typeof request === 'string'
          ? new URL(request, 'http://localhost').href
          : request.url;
      if (options.cacheName) return stores.get(options.cacheName)?.get(url);
      for (const store of stores.values()) {
        if (store.has(url)) return store.get(url);
      }
      return undefined;
    },
  };

  const fetchMock = async (request) => {
    if (!online) throw new Error('offline');
    const url = typeof request === 'string' ? request : request.url;
    return makeResponse(`network:${url}`);
  };

  const self = {
    location: { origin: 'http://localhost' },
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    skipWaiting() {
      skipWaitingCalls += 1;
    },
    clients: {
      async claim() {
        claimCalls += 1;
      },
      async matchAll() {
        return [];
      },
      async openWindow() {},
    },
    registration: { async showNotification() {} },
  };

  const context = vm.createContext({
    self,
    caches: cacheApi,
    fetch: fetchMock,
    URL,
    console,
  });
  context.self = self;
  vm.runInContext(source, context);

  async function dispatch(type, event = {}) {
    let waited = Promise.resolve();
    let responded;
    const full = {
      waitUntil(promise) {
        waited = Promise.resolve(promise);
      },
      respondWith(promise) {
        responded = Promise.resolve(promise);
      },
      ...event,
    };
    listeners[type](full);
    await waited;
    return responded ? await responded : undefined;
  }
  const req = (path, init = {}) => ({
    url: new URL(path, 'http://localhost').href,
    method: init.method ?? 'GET',
    mode: init.mode ?? 'cors',
  });

  // كاشات سابقة: إصدار قديم لهذا الدور + دور آخر يجب ألا يُمس.
  stores.set(`ym-${app}-static-v0.0.1`, new Map([['http://localhost/old', makeResponse('old')]]));
  const other = APPS.find((a) => a !== app);
  stores.set(`ym-${other}-static-v0.0.9`, new Map([['http://localhost/other', makeResponse('other')]]));

  await dispatch('install');
  const current = [...stores.keys()].find((k) => k.startsWith(`ym-${app}-static-v42`));
  check('install يخزّن الهيكل العام الآمن', !!current && stores.get(current).size === 6);
  check('لا تفعيل تلقائي عند التثبيت (تحديث متحكم)', skipWaitingCalls === 0);

  await dispatch('activate');
  check('activate يحذف كاش الإصدار القديم لهذا الدور', !stores.has(`ym-${app}-static-v0.0.1`));
  check('activate لا يمس كاش دور آخر', stores.has(`ym-${other}-static-v0.0.9`));
  check('activate يطالب بالعملاء', claimCalls === 1);

  // API: لا معالج respondWith أصلاً = شبكة فقط بلا تخزين.
  let apiResponded = false;
  listeners.fetch({
    request: req('/api/orders/123'),
    respondWith() {
      apiResponded = true;
    },
    waitUntil() {},
  });
  check('طلب API لا يمر بالكاش أبداً', apiResponded === false);
  let postResponded = false;
  listeners.fetch({
    request: req('/api/checkout', { method: 'POST' }),
    respondWith() {
      postResponded = true;
    },
    waitUntil() {},
  });
  check('كتابة POST لا تمر بالكاش أبداً', postResponded === false);

  // أصل ثابت: شبكة ثم كاش.
  const staticFirst = await dispatch('fetch', { request: req('/_next/static/chunks/main.js') });
  check('أصل ثابت يُجلب من الشبكة أول مرة', staticFirst?.body.includes('/_next/static/'));
  await new Promise((r) => setTimeout(r, 10));
  online = false;
  const staticCached = await dispatch('fetch', { request: req('/_next/static/chunks/main.js') });
  check('أصل ثابت يُقرأ من الكاش دون اتصال', staticCached?.body.includes('/_next/static/'));

  // تنقل دون اتصال: صفحة انقطاع عربية مخزنة، لا صفحة مستخدم.
  const navOffline = await dispatch('fetch', { request: req('/orders', { mode: 'navigate' }) });
  check('تنقل دون اتصال يرجع صفحة الانقطاع', navOffline?.body === 'shell:/offline');
  online = true;
  const navOnline = await dispatch('fetch', { request: req('/products/p1', { mode: 'navigate' }) });
  check('رابط مباشر متصل يمر للشبكة حياً', navOnline?.body.includes('/products/p1'));
  const cachedUrls = [...stores.get(current).keys()].join(' ');
  check('لا صفحة تنقل أو API داخل الكاش', !cachedUrls.includes('/api/') && !cachedUrls.includes('/orders') && !cachedUrls.includes('/products/'));

  await dispatch('message', { data: { type: 'SKIP_WAITING' } });
  check('SKIP_WAITING يفعّل الإصدار الجديد بطلب المستخدم', skipWaitingCalls === 1);

  // مسح خروج: يزول كل شيء عدا الهيكل العام المعاد تخزينه.
  stores.get(current).set('http://localhost/_next/static/chunks/main.js', makeResponse('x'));
  await dispatch('message', { data: { type: 'WIPE_CACHES' } });
  const afterWipe = [...(stores.get(current)?.keys() ?? [])];
  check(
    'WIPE_CACHES يمسح الكاش ويعيد الهيكل العام فقط',
    afterWipe.length === 6 && afterWipe.every((u) => !u.includes('_next')),
  );
  check('مسح الخروج لا يمس دوراً آخر', stores.has(`ym-${other}-static-v0.0.9`));
}

for (const app of APPS) await runApp(app);
console.log(`\nSW simulation: ${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
