import type { MetadataRoute } from 'next';

/** الدفعة 29: خريطة موقع ديناميكية من المحتوى المنشور فقط. */
export const dynamic = 'force-dynamic';
const API = process.env.API_BASE_URL ?? 'http://localhost:3000';
const ORIGIN = process.env.NEXT_PUBLIC_STORE_ORIGIN ?? 'http://localhost:3002';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base: MetadataRoute.Sitemap = [
    { url: `${ORIGIN}/`, changeFrequency: 'daily', priority: 1 },
  ];
  try {
    // الدفعة 38: تصنيفات منشورة فقط في خريطة الموقع.
    const cats = await fetch(`${API}/catalog/categories`, { cache: 'no-store' });
    if (cats.ok) {
      const body = await cats.json();
      for (const c of body.data ?? []) {
        base.push({
          url: `${ORIGIN}/categories/${encodeURIComponent(c.slug)}`,
          lastModified: c.updatedAt ? new Date(c.updatedAt) : undefined,
          changeFrequency: 'weekly',
          priority: 0.7,
        });
      }
    }
  } catch {
    // خريطة المحتوى أدناه تحاول مستقلاً.
  }
  try {
    const r = await fetch(`${API}/content/sitemap`, { cache: 'no-store' });
    if (!r.ok) return base;
    const body = await r.json();
    for (const item of body.data ?? []) {
      base.push({
        url: `${ORIGIN}${item.path}`,
        lastModified: item.updatedAt ? new Date(item.updatedAt) : undefined,
        changeFrequency: 'weekly',
        priority: 0.6,
      });
    }
  } catch {
    return base;
  }
  return base;
}
