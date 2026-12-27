/**
 * الدفعة 27 — منطق PWA واجهة seller النقي القابل للاختبار:
 * سياسة كاش أصول ثابتة وعامة فقط، مفاتيح تخزين محلي مفصولة بالدور،
 * ومسح كامل عند الخروج/تبديل الحساب. لا رموز جلسة هنا أبداً
 * (كوكيز BFF httpOnly)، وصلاحيات الخادم هي الحاكمة.
 */
export const PWA_APP = 'seller' as const;
export const PWA_VERSION = '51.1.0';
export const PWA_CACHE_PREFIX = `ym-${PWA_APP}-`;
export const PWA_STATIC_CACHE = `${PWA_CACHE_PREFIX}static-v${PWA_VERSION}`;
/** كل مفاتيح التخزين المحلي لهذه الواجهة تبدأ بهذه البادئة حصراً. */
export const PWA_STORAGE_PREFIX = `ym-${PWA_APP}-`;

/** ما يجوز تخزينه في كاش الخدمة العاملة: أصول ثابتة وعامة فقط. */
export function isCacheableStaticPath(pathname: string): boolean {
  return (
    pathname.startsWith('/_next/static/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/manifest.en.webmanifest' ||
    pathname === '/offline'
  );
}

/** ما يُمنع تخزينه قطعاً: API وحسابات وطلبات ودفع وصور موقعة. */
export function isNeverCachedPath(pathname: string): boolean {
  return pathname.startsWith('/api/') || !isCacheableStaticPath(pathname);
}

export function ownCacheNames(all: string[]): string[] {
  return all.filter((name) => name.startsWith(PWA_CACHE_PREFIX));
}

export function ownStorageKeys(all: string[]): string[] {
  return all.filter((key) => key.startsWith(PWA_STORAGE_PREFIX));
}

/**
 * مسح بيانات هذه الواجهة المحلية عند الخروج/تبديل الحساب حتى لا
 * تظهر بيانات مستخدم سابق: مفاتيح تخزين الدور + كاش الخدمة العاملة
 * (تُعاد بعدها الهياكل العامة الآمنة وحدها داخل الخدمة العاملة).
 */
export async function wipePwaLocalData(): Promise<void> {
  try {
    for (const key of keysWipedOnLogout(Object.keys(localStorage))) {
      localStorage.removeItem(key);
    }
    for (const key of keysWipedOnLogout(Object.keys(sessionStorage))) {
      sessionStorage.removeItem(key);
    }
  } catch {
    /* التخزين قد يكون معطّلاً؛ المسح أفضل جهد */
  }
  try {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.getRegistration('/');
      registration?.active?.postMessage({ type: 'WIPE_CACHES' });
    }
    if ('caches' in window) {
      for (const name of ownCacheNames(await caches.keys())) {
        if (name !== PWA_STATIC_CACHE) await caches.delete(name);
      }
    }
  } catch {
    /* أفضل جهد */
  }
}

/** الدفعة 42 — إرشاد تثبيت وفحص HTTPS وتحديث آمن (منطق نقي). */
export const PWA_INSTALL_DISMISSED_KEY = `${PWA_STORAGE_PREFIX}install-dismissed-until`;
export const PWA_INSTALL_DISMISS_MS = 14 * 24 * 60 * 60 * 1000;
export type PwaPlatform = 'ios' | 'android' | 'other';
export type InstallGuidanceMode =
  | 'installed' | 'prompt' | 'insecure' | 'ios-manual' | 'android-manual' | 'generic-manual';

export function detectPwaPlatform(userAgent: string, maxTouchPoints = 0): PwaPlatform {
  if (/iPad|iPhone|iPod/i.test(userAgent)) return 'ios';
  // iPadOS قد يعرّف نفسه Macintosh مع لمس متعدد.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  return 'other';
}

/** التثبيت الكامل وService Worker يحتاجان سياقاً آمناً: HTTPS أو localhost. */
export function isSecureInstallContext(input: {
  protocol: string; hostname: string; isSecureContext?: boolean;
}): boolean {
  if (input.isSecureContext) return true;
  if (input.protocol === 'https:') return true;
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(input.hostname.toLowerCase());
}

export function installGuidanceMode(input: {
  installed: boolean; hasPrompt: boolean; secure: boolean; platform: PwaPlatform;
}): InstallGuidanceMode {
  if (input.installed) return 'installed';
  if (!input.secure) return 'insecure';
  if (input.hasPrompt) return 'prompt';
  if (input.platform === 'ios') return 'ios-manual';
  if (input.platform === 'android') return 'android-manual';
  return 'generic-manual';
}

export function shouldShowInstallCard(input: {
  mode: InstallGuidanceMode; dismissedUntil: number; now: number;
}): boolean {
  if (input.mode === 'installed') return false;
  return !(input.dismissedUntil > input.now);
}

export function installDismissedUntil(now: number): number {
  return now + PWA_INSTALL_DISMISS_MS;
}

/** تحديث آمن: لا إشعار إلا بإصدار منتظر ومتحكم حالي (لا أول تثبيت). */
export function shouldPromptSwUpdate(input: { hasWaiting: boolean; hasController: boolean }): boolean {
  return input.hasWaiting && input.hasController;
}

/**
 * التحديث يعيد تحميل الصفحة فقط: لا يمسح كوكيز جلسة BFF ولا تخزين
 * السلة/المزامنة المحلي. المسح الوحيد عند الخروج الصريح، ويستثني
 * مفتاح تأجيل بطاقة التثبيت غير الحساس حتى لا تزعج بعد كل خروج.
 */
export function keysWipedOnLogout(all: string[]): string[] {
  return ownStorageKeys(all).filter((key) => key !== PWA_INSTALL_DISMISSED_KEY);
}
