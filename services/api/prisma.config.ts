import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// تحميل .env المحلي إن وجد (لا يُرفع)؛ في الإنتاج تأتي القيم من البيئة مباشرة.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

// Prisma 7: رابط الاتصال للترحيلات من البيئة فقط، لا أسرار في الكود.
// محلياً يقرأ Prisma ملف services/api/.env (غير مرفوع) تلقائياً؛
// إنتاجياً يُمرَّر DATABASE_URL من مدير أسرار، وDIRECT_URL اختياري للترحيل
// عند وجود مجمّع اتصالات (pooler).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'ts-node --transpile-only prisma/seed.ts',
  },
  datasource: {
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  },
});
