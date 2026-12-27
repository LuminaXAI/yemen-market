import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 71: إعلانات متجر البائع في واجهته. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('seller announcements (batch 71)', () => {
  it('نص صريح وقاموس كامل بلا عربية في الإنجليزية', () => {
    const intro = DICTIONARY['seller.announcements.intro'];
    expect(intro.ar).toContain('إعلان واحد نشط أو مجدول');
    expect(intro.ar).toContain('لا بيانات تواصل');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('seller.announcements.'));
    expect(keys.length).toBeGreaterThanOrEqual(16);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['nav.seller.announcements'].ar)
      .toBe('إعلانات متجري');
  });

  it('القسم والتنقل ورابط الإشعار مربوطة', () => {
    const app = read('app/seller-app.tsx');
    expect(app).toContain("'announcements'");
    expect(app).toContain('<SellerAnnouncements');
    expect(app).toContain("link.startsWith('/announcements')");
    const view = read('app/announcements.tsx');
    expect(view).toContain('seller/announcements');
    expect(view).toContain('/end');
  });
});
