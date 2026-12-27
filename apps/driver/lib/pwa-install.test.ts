import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PWA_INSTALL_DISMISSED_KEY, PWA_VERSION, detectPwaPlatform,
  installDismissedUntil, installGuidanceMode, isSecureInstallContext,
  keysWipedOnLogout, shouldPromptSwUpdate, shouldShowInstallCard,
} from './pwa';

/** الدفعة 42: إرشاد تثبيت وHTTPS واختصارات وتحديث آمن — واجهة driver. */
describe('pwa install guidance driver (batch 42)', () => {
  it('HTTPS أو localhost فقط سياق تثبيت آمن', () => {
    expect(isSecureInstallContext({ protocol: 'https:', hostname: 'shop.example' })).toBe(true);
    expect(isSecureInstallContext({ protocol: 'http:', hostname: 'localhost' })).toBe(true);
    expect(isSecureInstallContext({ protocol: 'http:', hostname: '127.0.0.1' })).toBe(true);
    expect(isSecureInstallContext({ protocol: 'http:', hostname: '192.168.1.5' })).toBe(false);
    expect(isSecureInstallContext({ protocol: 'http:', hostname: 'shop.example' })).toBe(false);
  });

  it('كشف منصة iOS/Android بما فيه iPadOS المتخفي', () => {
    expect(detectPwaPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toBe('ios');
    expect(detectPwaPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 5)).toBe('ios');
    expect(detectPwaPlatform('Mozilla/5.0 (Linux; Android 14; SM-S928U)')).toBe('android');
    expect(detectPwaPlatform('Mozilla/5.0 (Windows NT 10.0)')).toBe('other');
  });

  it('أولوية الإرشاد: مثبّت ثم غير آمن ثم زر ثم يدوي', () => {
    const base = { installed: false, hasPrompt: false, secure: true, platform: 'android' as const };
    expect(installGuidanceMode({ ...base, installed: true, hasPrompt: true })).toBe('installed');
    expect(installGuidanceMode({ ...base, secure: false, hasPrompt: true })).toBe('insecure');
    expect(installGuidanceMode({ ...base, hasPrompt: true })).toBe('prompt');
    expect(installGuidanceMode(base)).toBe('android-manual');
    expect(installGuidanceMode({ ...base, platform: 'ios' })).toBe('ios-manual');
    expect(installGuidanceMode({ ...base, platform: 'other' })).toBe('generic-manual');
  });

  it('بطاقة التثبيت تُخفى عند التثبيت أو التأجيل 14 يوماً', () => {
    const now = 1_700_000_000_000;
    expect(shouldShowInstallCard({ mode: 'installed', dismissedUntil: 0, now })).toBe(false);
    expect(shouldShowInstallCard({ mode: 'android-manual', dismissedUntil: installDismissedUntil(now), now })).toBe(false);
    expect(shouldShowInstallCard({ mode: 'android-manual', dismissedUntil: now - 1, now })).toBe(true);
    expect(installDismissedUntil(now) - now).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it('تحديث SW بإشعار فقط عند منتظر ومتحكم، ومسح الخروج يستثني التأجيل', () => {
    expect(shouldPromptSwUpdate({ hasWaiting: true, hasController: true })).toBe(true);
    expect(shouldPromptSwUpdate({ hasWaiting: true, hasController: false })).toBe(false);
    expect(shouldPromptSwUpdate({ hasWaiting: false, hasController: true })).toBe(false);
    const wiped = keysWipedOnLogout([PWA_INSTALL_DISMISSED_KEY, 'ym-driver-queue', 'ym-other-x']);
    expect(wiped).toEqual(['ym-driver-queue']);
    expect(PWA_VERSION).toBe('51.1.0');
  });

  it('بيان باختصارات دور صالحة وأيقونات موجودة وSW بالإصدار نفسه', () => {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'public/manifest.webmanifest'), 'utf8'));
    expect(manifest.shortcuts.map((s: { url: string }) => s.url)).toEqual(['/?view=shipments', '/?view=cash', '/?view=notifications']);
    for (const s of manifest.shortcuts) {
      expect(s.name.length).toBeGreaterThan(2);
      const bytes = readFileSync(join(process.cwd(), 'public', s.icons[0].src));
      expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    }
    const sw = readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8');
    expect(sw).toContain("const VERSION = '51.1.0'");
    const client = readFileSync(join(process.cwd(), 'app/pwa-client.tsx'), 'utf8');
    expect(client).toContain('beforeinstallprompt');
    expect(client).toContain('appinstalled');
    // الدفعة 43: نصوص الإرشاد في القاموس المركزي مترجمة،
    // والعميل يستعمل مفاتيحها لا نصاً ثابتاً.
    const i18n = readFileSync(join(process.cwd(), 'lib/i18n.ts'), 'utf8');
    expect(i18n).toContain('ليس HTTPS');
    expect(i18n).toContain('إضافة إلى الشاشة الرئيسية');
    expect(i18n).toContain('تحديث الآن');
    expect(client).toContain("t('pwa.updateNow')");
    expect(client).toContain('pwa.steps.');
    const css = readFileSync(join(process.cwd(), 'app/globals.css'), 'utf8');
    expect(css).toContain('safe-area-inset');
    expect(css).toContain('overflow-x:hidden');
    expect(css).toContain('min-height:44px');
    const layout = readFileSync(join(process.cwd(), 'app/layout.tsx'), 'utf8');
    expect(layout).toContain("viewportFit: 'cover'");
  });
});
