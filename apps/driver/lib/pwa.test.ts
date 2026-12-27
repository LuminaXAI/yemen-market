import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PWA_APP, PWA_CACHE_PREFIX, PWA_STATIC_CACHE, PWA_STORAGE_PREFIX,
  isCacheableStaticPath, isNeverCachedPath, ownCacheNames, ownStorageKeys,
} from './pwa';

/** الدفعة 27: PWA واجهة driver — بيان مستقل وسياسة كاش آمنة وفصل أدوار. */
describe('pwa driver', () => {
  it('manifest مستقل عربي RTL standalone بأيقونات متعددة', () => {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), 'public/manifest.webmanifest'), 'utf8'),
    );
    expect(manifest.id).toBe('/driver');
    expect(manifest.lang).toBe('ar');
    expect(manifest.dir).toBe('rtl');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.name.length).toBeGreaterThan(3);
    expect(manifest.short_name.length).toBeGreaterThan(2);
    expect(manifest.description.length).toBeGreaterThan(10);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
    for (const icon of manifest.icons) {
      const bytes = readFileSync(join(process.cwd(), 'public', icon.src));
      expect(bytes.subarray(1, 4).toString()).toBe('PNG');
      expect(bytes.length).toBeGreaterThan(500);
    }
  });

  it('الكاش لأصول ثابتة وعامة فقط ولا API أو دفع أو حسابات أبداً', () => {
    expect(isCacheableStaticPath('/_next/static/chunks/main.js')).toBe(true);
    expect(isCacheableStaticPath('/icons/icon-192.png')).toBe(true);
    expect(isCacheableStaticPath('/offline')).toBe(true);
    expect(isCacheableStaticPath('/manifest.webmanifest')).toBe(true);
    for (const path of [
      '/api/cart', '/api/orders/1', '/api/auth/me',
      '/api/payment-receipts/x', '/api/notifications',
      '/', '/products/p1', '/api/product-images/x',
    ]) {
      expect(isCacheableStaticPath(path)).toBe(false);
      expect(isNeverCachedPath(path)).toBe(true);
    }
  });

  it('فصل أدوار كامل في أسماء الكاش ومفاتيح التخزين', () => {
    expect(PWA_APP).toBe('driver');
    expect(PWA_STATIC_CACHE.startsWith(PWA_CACHE_PREFIX)).toBe(true);
    const all = ['ym-store-static-v1', 'ym-seller-static-v1', 'ym-driver-static-v1', 'ym-admin-static-v1', 'other'];
    expect(ownCacheNames(all)).toEqual([`ym-driver-static-v1`]);
    const keys = ['ym-store-queue', 'ym-seller-x', 'ym-driver-x', 'ym-admin-x'];
    expect(ownStorageKeys(keys)).toEqual(keys.filter((k) => k.startsWith(PWA_STORAGE_PREFIX)));
    expect(ownStorageKeys(keys)).toHaveLength(1);
  });

  it('الخدمة العاملة لا تخزّن API ولا كتابة وفيها تحديث متحكم ومسح خروج', () => {
    const sw = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8');
    expect(sw).toContain("startsWith('/api/')");
    expect(sw).toContain("request.method !== 'GET'");
    expect(sw).toContain('SKIP_WAITING');
    expect(sw).toContain('WIPE_CACHES');
    expect(sw).toContain("'/offline'");
    expect(sw).toContain('isCacheableStatic(url)');
  });
});
