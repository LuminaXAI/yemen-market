import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 63: مشاركة خاصة لقائمة محفوظة برابط منتهٍ في المتجر. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store saved-list private share links (batch 63)', () => {
  it('نصوص الرابط مرة واحدة والإلغاء والتدوير صريحة عربي/إنجليزي', () => {
    const note = DICTIONARY['store.savedLists.share.note'];
    expect(note.ar).toContain('يظهر مرة واحدة');
    expect(note.ar).toContain('بلا اسمك أو هاتفك');
    expect(note.en).toContain('shown only once');
    expect(note.en).toContain('without your name or phone');
    expect(note.en).not.toMatch(/[؀-ۿ]/);
    for (const key of [
      'store.savedLists.share.create',
      'store.savedLists.share.revokeConfirm',
      'store.savedLists.share.rotateConfirm',
      'store.savedLists.share.whatsapp',
      'store.savedLists.shared.invalid',
      'store.savedLists.shared.copyTitle',
      'store.savedLists.reason.quantity_limit',
      'store.savedLists.reason.line_limit',
    ] as const) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('إدارة الروابط في قسم القوائم بلا عرض خام في القائمة', () => {
    const section = read('app/saved-lists.tsx');
    expect(section).toContain('share-links');
    expect(section).toContain("tt('store.savedLists.share.title')");
    expect(section).toContain('https://wa.me/?text=');
    expect(section).toContain('navigator.clipboard');
    // الخام في ذاكرة الشاشة مرة واحدة فقط، لا تخزين محلي.
    expect(section).not.toContain('localStorage');
  });

  it('صفحة معاينة رابط آمنة ونسخ لقائمتي وBFF بلا جلسة للمعاينة', () => {
    const page = read('app/shared-list/[token]/page.tsx');
    expect(page).toContain('shared-saved-lists/');
    expect(page).toContain('index: false');
    expect(page).toContain("referrer: 'no-referrer'");
    const panel = read('app/shared-list/[token]/copy-panel.tsx');
    expect(panel).toContain('customer/shared-saved-lists/');
    expect(panel).toContain('idempotencyKey');
    const bff = read('app/api/[...path]/route.ts');
    expect(bff).toContain('shared-saved-lists');
    expect(bff).toContain("cache-control','private, no-store'");
  });
});
