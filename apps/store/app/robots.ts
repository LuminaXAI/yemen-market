import type { MetadataRoute } from 'next';

const ORIGIN = process.env.NEXT_PUBLIC_STORE_ORIGIN ?? 'http://localhost:3002';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/api/'] },
    sitemap: `${ORIGIN}/sitemap.xml`,
  };
}
