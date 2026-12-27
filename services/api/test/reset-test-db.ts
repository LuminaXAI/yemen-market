/**
 * إعادة ضبط قاعدة اختبار الملف إلى حالة Seed نظيفة قبل كل اختبار
 * للملفات التي كانت تفترض حالة جديدة لكل اختبار. حذف كل الجداول
 * (عدا سجل الترحيلات) ثم Seed تجريبي موسوم — داخل قاعدة الاختبار
 * المعزولة فقط، ويرفض أي قاعدة لا يبدأ اسمها بـ yemen_market_test.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { seedDatabase } from '../prisma/seed';

export async function resetTestDatabase(): Promise<void> {
  const directUrl = process.env.DIRECT_URL;
  if (!directUrl) throw new Error('DIRECT_URL is required for test reset');
  const database = new URL(directUrl).pathname.replace(/^\//, '');
  if (!/^yemen_market_test(_[a-z0-9_]+)?$/.test(database)) {
    throw new Error(`Refusing to reset non-test database: ${database}`);
  }
  const client = new Client({ connectionString: directUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
    );
    if (rows.length > 0) {
      const tables = rows.map((r) => `"${r.tablename}"`).join(', ');
      await client.query(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
    }
  } finally {
    await client.end();
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: directUrl }),
  });
  try {
    await seedDatabase(prisma);
  } finally {
    await prisma.$disconnect();
  }
}
