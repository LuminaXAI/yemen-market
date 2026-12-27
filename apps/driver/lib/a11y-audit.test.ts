import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** الدفعة 31: تدقيق آلي لإمكانية الوصول والأداء في هذه الواجهة.
 * يقرأ CSS/TSX الفعليين ويحسب التباين، فأي تراجع يفشل الاختبار. */
const root = process.cwd();
const css = readFileSync(join(root, 'app/globals.css'), 'utf8');
function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tsxFiles(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []);
}
const tsx = tsxFiles(join(root, 'app')).map((f) => readFileSync(f, 'utf8')).join('\n');
function lum(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function lastVar(name: string): string {
  const all = [...css.matchAll(new RegExp(`--${name}:(#[0-9a-fA-F]{6})`, 'g'))];
  return all[all.length - 1][1];
}

describe('batch31 a11y/perf audit', () => {
  it('تركيز لوحة مفاتيح مرئي بتباين غير نصي كافٍ على الفاتح', () => {
    expect(css).toContain(':focus-visible{outline:3px solid #7a5c00');
    expect(ratio('#7a5c00', '#faf6ec')).toBeGreaterThanOrEqual(3);
    expect(ratio('#7a5c00', '#fffdf7')).toBeGreaterThanOrEqual(3);
    expect(css).toContain('@media(forced-colors:active)');
  });
  it('حركة مخفّضة توقف الأنيميشن والانتقال والتمرير الناعم', () => {
    expect(css).toMatch(/prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important;transition:none!important;scroll-behavior:auto!important\}/);
  });
  it('أهداف لمس 44px للأزرار والروابط الزرّية والحقول', () => {
    expect(css).toMatch(/button,\.btn,\.pill[^{]*\{min-height:44px\}/);
    expect(css).toContain('input:not([type="checkbox"]):not([type="radio"]),select,textarea{min-height:44px}');
    expect(css).toContain('.close{width:44px;height:44px}');
  });
  it('تباين muted وwarn محسوباً >= 4.5 على الخلفيات الفاتحة', () => {
    for (const bg of ['#faf6ec', '#fffdf7', '#f4f1ea']) {
      expect(ratio(lastVar('muted'), bg)).toBeGreaterThanOrEqual(4.5);
    }
    if (css.includes('--warn:')) expect(ratio(lastVar('warn'), '#fffdf7')).toBeGreaterThanOrEqual(4.5);
    expect(css).toContain('::placeholder{color:#556259;opacity:1}');
  });
  it('كل صورة لها alt وloading وdecoding وأبعاد ضد CLS، والكسل هو الأصل', () => {
    const imgs = tsx.match(/<img\b[\s\S]*?\/>/g) ?? [];
    for (const img of imgs) {
      expect(img).toMatch(/\balt=/);
      expect(img).toMatch(/loading="(lazy|eager)"/);
      expect(img).toContain('decoding="async"');
      expect(img).toMatch(/\bwidth=\{?\d/);
      expect(img).toMatch(/\bheight=\{?\d/);
    }
    const eager = imgs.filter((i) => i.includes('loading="eager"'));
    expect(eager.length).toBeLessThanOrEqual(1); // بطل صفحة المنتج وحده
  });
  it('رؤوس الجداول scope ومناطق التمرير قابلة للتركيز', () => {
    const ths = tsx.match(/<th(?=[\s>])[^>]*>/g) ?? [];
    for (const th of ths) expect(th).toContain('scope=');
    const wraps = tsx.match(/className="tableWrap"[^>]*/g) ?? [];
    for (const w of wraps) { expect(w).toContain('tabIndex={0}'); expect(w).toContain('role="region"'); }
  });
  it('رابط تخطٍّ وهدف main وخطوط نظامية بلا تحميل خارجي', () => {
    expect(tsx).toContain('className="skip-link" href="#main"');
    expect(tsx).toContain('id="main"');
    expect(css).not.toContain('@font-face');
    expect(css + tsx).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    expect(css).toMatch(/font-family:[^}]*system-ui|font-family:[^}]*Tahoma/);
  });
  it('أقسام ثانوية مقسّمة بـdynamic import مع حالة تحميل معلنة', () => {
    expect(tsx).toContain("from 'next/dynamic'");
    expect(tsx).toContain('aria-busy="true"');
  });
  it('روابط target=_blank محمية بـnoreferrer', () => {
    for (const m of tsx.matchAll(/target="_blank"/g)) {
      expect(tsx.slice(Math.max(0, m.index - 300), m.index + 300)).toContain('rel="noreferrer"');
    }
  });
  it('نوافذ modal إن وجدت: dialog وEscape وإعادة تركيز', () => {
    if (tsx.includes('modalBack') || tsx.includes('modalWrap')) {
      expect(tsx).toContain('role="dialog"');
      expect(tsx).toContain('aria-modal="true"');
      expect(tsx).toContain("e.key==='Escape'");
      expect(tsx).toContain('prev?.focus');
      expect(tsx).not.toContain('<button className="close" onClick={close}>×</button>');
    }
  });
});
