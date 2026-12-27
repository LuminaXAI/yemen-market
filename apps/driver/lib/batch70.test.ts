import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 70: إتاحة السائق في واجهته. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('driver availability (batch 70)', () => {
  it('نص صريح وقاموس كامل بلا عربية في الإنجليزية', () => {
    const intro = DICTIONARY['driver.availability.intro'];
    expect(intro.ar).toContain('تمنع تعيين مهام جديدة');
    expect(intro.ar).toContain('لا تمس مهامك القائمة');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('driver.availability.'));
    expect(keys.length).toBeGreaterThanOrEqual(14);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['nav.driver.availability'].ar).toBe('إتاحتي');
  });

  it('القسم والتنقل وBFF مربوطة والنافذة في المهمة', () => {
    const app = read('app/driver-app.tsx');
    expect(app).toContain("'availability'");
    expect(app).toContain('<DriverAvailability');
    expect(app).toContain('s.deliveryWindow');
    const view = read('app/availability.tsx');
    expect(view).toContain('driver/availability');
    expect(view).toContain('expectedVersion');
    const bff = read('app/api/[...path]/route.ts');
    expect(bff).toContain("path === 'driver/availability'");
  });
});
