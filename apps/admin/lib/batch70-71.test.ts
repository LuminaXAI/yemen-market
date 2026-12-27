import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
import { SECTION_PERMISSIONS, canSeeSection } from './logic';

/** الدفعتان 70 و71: إتاحة السائقين وإعلانات المتاجر في الإدارة. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('admin driver availability and announcements (70-71)', () => {
  it('نصوص صريحة وقواميس كاملة', () => {
    expect(DICTIONARY['admin.driverAvailability.intro'].ar)
      .toContain('بلا أرقام هواتف');
    expect(DICTIONARY['admin.sellerAnnouncements.intro'].ar)
      .toContain('بسبب موثق');
    for (const prefix of [
      'admin.driverAvailability.', 'admin.sellerAnnouncements.',
    ]) {
      const keys = Object.keys(DICTIONARY)
        .filter((k) => k.startsWith(prefix));
      expect(keys.length).toBeGreaterThanOrEqual(9);
      for (const key of keys) {
        expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
        expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
      }
    }
    expect(DICTIONARY['nav.admin.driverAvailability'].ar)
      .toBe('إتاحة السائقين');
    expect(DICTIONARY['nav.admin.sellerAnnouncements'].ar)
      .toBe('إعلانات المتاجر');
  });

  it('الأقسام والصلاحيات مربوطة والفرض خادمي', () => {
    expect(SECTION_PERMISSIONS.driverAvailability)
      .toEqual(['delivery:read']);
    expect(SECTION_PERMISSIONS.sellerAnnouncements)
      .toEqual(['sellers:read']);
    expect(canSeeSection(['delivery:read'], 'driverAvailability'))
      .toBe(true);
    expect(canSeeSection(['orders:read'], 'sellerAnnouncements'))
      .toBe(false);
    const page = read('app/page.tsx');
    expect(page).toContain('<AdminDriverAvailability');
    expect(page).toContain('<AdminSellerAnnouncements');
    expect(read('app/driver-availability.tsx'))
      .toContain('admin/drivers/availability');
    const ann = read('app/seller-announcements.tsx');
    expect(ann).toContain('admin/seller-announcements');
    expect(ann).toContain("permissions.includes('sellers:write')");
    expect(ann).toContain('expectedVersion: target.version');
  });
});
