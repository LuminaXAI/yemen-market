import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

function boundedEnvInt(
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/**
 * عميل Prisma واحد للعملية — PostgreSQL مصدر الحقيقة الوحيد (DB-7).
 * DATABASE_URL إلزامي من البيئة فقط؛ غيابه أو تعطل القاعدة فشل صريح
 * عند الإقلاع، ولا يوجد أي مسار ذاكري أو fallback صامت.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is required: PostgreSQL is the only data store (DB-7)',
      );
    }
    // الدفعة 32: قياس ضغط محلي (طلب منفرد 4–40ms يصير مئات ms
    // عند 30–60 متزامناً على عتاد صغير) ورفع التجميع إلى 20 ساء
    // القياس ~15%، فالافتراضي 10 كما كان لكنه صار قابلاً للضبط
    // بالبيئة عند نمو العتاد، مع مهلة اتصال صريحة حتى لا تنتظر
    // الطلبات بلا حد عند تعطل القاعدة. القيم غير الصالحة فشل
    // إقلاع صريح لا تخمين صامت.
    const poolMax = boundedEnvInt('DATABASE_POOL_MAX', 10, 1, 50);
    const connectionTimeoutMillis = boundedEnvInt(
      'DATABASE_CONNECTION_TIMEOUT_MS',
      5_000,
      100,
      60_000,
    );
    super({
      adapter: new PrismaPg({
        connectionString,
        max: poolMax,
        connectionTimeoutMillis,
      }),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.$queryRaw`SELECT 1`;
    this.logger.log('Connected to PostgreSQL via Prisma');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** فحص صحة حقيقي للقاعدة. */
  async ping(): Promise<boolean> {
    await this.$queryRaw`SELECT 1`;
    return true;
  }
}
