import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 155: بلاغ عائق توصيل من السائق. */
describe('driver shipment issue UI (batch 155)', () => {
  it('نموذج البلاغ ومساره وفئاته باللغتين', () => {
    const src = readFileSync(
      new URL('../app/driver-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('driver/shipments/${s.id}/issue-report');
    expect(src).toContain('driver.issue.title');
    expect(src).toContain('package_damaged');
    expect(src).toContain('issueKey.current');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('issue-report');
    expect(DICTIONARY['driver.issue.title'].ar)
      .toContain('بلاغ عائق توصيل');
    expect(DICTIONARY['driver.issue.title'].en)
      .toContain('delivery issue');
    expect(DICTIONARY['driver.issue.help'].en)
      .toContain('without changing shipment or cash');
  });
});
