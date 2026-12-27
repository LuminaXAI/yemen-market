import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

/**
 * حيوية/جاهزية (الدفعة 26):
 * - /health/live: العملية حية فقط (لا يفحص القاعدة).
 * - /health/ready و/health: جاهزية تتطلب PostgreSQL؛ تعطلها
 *   503 صريح بلا fallback ذاكري (DB-7). التفاصيل العميقة
 *   للمالك فقط في /admin/ops/health.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('live')
  live(): { data: { status: string; service: string; timestamp: string } } {
    return {
      data: {
        status: 'ok',
        service: 'yemen-market-api',
        timestamp: new Date().toISOString(),
      },
    };
  }

  @Get('ready')
  async ready() {
    return this.check();
  }

  @Get()
  async check(): Promise<{
    data: {
      status: string;
      service: string;
      timestamp: string;
      database: 'ok';
    };
  }> {
    try {
      await this.prisma.ping();
    } catch {
      throw new HttpException(
        {
          code: 'DATABASE_UNAVAILABLE',
          messageAr: 'قاعدة البيانات غير متاحة',
          messageEn: 'Database unavailable',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      data: {
        status: 'ok',
        service: 'yemen-market-api',
        timestamp: new Date().toISOString(),
        database: 'ok',
      },
    };
  }
}
