import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/**
 * الدفعة 34 — حارس انحراف توثيق API عن الكود: يستخرج المسارات
 * والطرق الفعلية من متحكمات Nest ويقارنها بجداول docs/API.md.
 * مسار جديد بلا توثيق، أو موثق محذوف، أو قسم أساسي مفقود، أو
 * سر/هاتف كامل في التوثيق = فشل. لا قاعدة بيانات في هذا الفحص.
 */

const API_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_ROOT, '..', '..');

async function controllerFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await controllerFiles(full)));
    else if (entry.name.endsWith('.controller.ts')) out.push(full);
  }
  return out.sort();
}

/** استخراج METHOD /path من @Controller + @Get/@Post/... كما هي. */
async function actualRoutes(): Promise<Set<string>> {
  const routes = new Set<string>();
  for (const file of await controllerFiles(path.join(API_ROOT, 'src'))) {
    const src = await fs.readFile(file, 'utf8');
    const parts = src.split(/@Controller\(([^)]*)\)/);
    for (let i = 1; i < parts.length; i += 2) {
      const baseMatch = parts[i].trim().match(/^'([^']*)'/);
      const base = baseMatch ? baseMatch[1] : '';
      const body = parts[i + 1] ?? '';
      for (const m of body.matchAll(/@(Get|Post|Patch|Put|Delete)\(([^)]*)\)/g)) {
        const subMatch = m[2].trim().match(/^'([^']*)'/);
        const sub = subMatch ? subMatch[1] : '';
        const full = `/${[base, sub].filter(Boolean).join('/')}`;
        routes.add(`${m[1].toUpperCase()} ${full}`);
      }
    }
  }
  return routes;
}

async function documentedRoutes(doc: string): Promise<Set<string>> {
  const routes = new Set<string>();
  for (const m of doc.matchAll(/^\| (GET|POST|PATCH|PUT|DELETE) \| `([^`]+)` \|/gm)) {
    routes.add(`${m[1]} ${m[2]}`);
  }
  return routes;
}

describe('API documentation drift guard (batch 34)', () => {
  let doc: string;
  beforeAll(async () => {
    doc = await fs.readFile(path.join(REPO_ROOT, 'docs', 'API.md'), 'utf8');
  });

  it('documents every actual controller route and no phantom route', async () => {
    const actual = await actualRoutes();
    const documented = await documentedRoutes(doc);
    expect(actual.size).toBeGreaterThan(400);
    const undocumented = [...actual].filter((r) => !documented.has(r)).sort();
    const phantom = [...documented].filter((r) => !actual.has(r)).sort();
    expect({ undocumented, phantom }).toEqual({ undocumented: [], phantom: [] });
    expect(documented.size).toBe(actual.size);
  });

  it('keeps the required contract sections', () => {
    for (const section of [
      '## نظرة عامة وBase paths',
      '## المصادقة والجلسات وOTP التجريبي الموسوم',
      '## صلاحيات الأدوار والإدارة الفرعية وعزل البيانات',
      '## صيغة الأخطاء ورموزها',
      '## عدم التكرار Idempotency',
      '## الترقيم Pagination والفلاتر والفرز',
      '## حدود المعدل',
      '## CSRF وCORS وترويسات الأمان للمستهلك',
      '### مسارات عام (بلا مصادقة)',
      '### مسارات عميل',
      '### مسارات بائع',
      '### مسارات سائق',
      '### مسارات إدارة',
    ]) {
      expect(doc).toContain(section);
    }
  });

  it('contains no secret, session token, or full real-looking phone', () => {
    expect(doc).not.toMatch(/Bearer\s+[A-Za-z0-9_-]{20,}/);
    expect(doc).not.toMatch(/(api[_-]?key|secret|password)\s*[:=]\s*\S+/i);
    // الرقم الوحيد المسموح عيّنة أصفار موسومة في مثال OTP.
    const phones = doc.match(/\+9677\d{8}/g) ?? [];
    expect(phones.every((p) => p === '+967700000000')).toBe(true);
  });
});
