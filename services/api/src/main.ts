import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import {
  assertProductionEnvironment,
  parseCorsOrigins,
} from './ops/env-validation';
import { structuredLog } from './ops/log-sanitize';

async function bootstrap(): Promise<void> {
  // الدفعة 26 + 30: إنتاج بأسرار ضعيفة/OTP تجريبي/Seed تجريبي/
  // CORS واسع/كوكيز غير آمنة أو بلا إعداد TLS صريح يُرفض قبل
  // فتح أي منفذ.
  assertProductionEnvironment();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === 'true' && process.env.TLS_TERMINATION === 'proxy') {
    app.set('trust proxy', 1);
  }
  // الدفعة 30: CORS مغلق افتراضياً — الواجهات الأربع تتصل عبر
  // BFF خادمياً. لا يُفتح إلا بأصول صريحة في CORS_ORIGINS،
  // والواسع (* أو *.نطاق أو null) يُصفّى في parseCorsOrigins
  // ويُرفض إقلاع الإنتاج به أصلاً.
  const corsOrigins = parseCorsOrigins();
  if (corsOrigins.length > 0) {
    app.enableCors({
      origin: corsOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    });
  }
  // استيراد CSV حتى 512KB داخل JSON (الدفعة 21)؛ الأكبر 413 صريح.
  app.useBodyParser('json', { limit: '1mb' });
  const port = Number(process.env.PORT ?? 3000);
  // افتراضياً استماع محلي فقط؛ داخل حاوية Compose يُضبط
  // HOST=0.0.0.0 والمنفذ المنشور مربوط بـ127.0.0.1 وحده.
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen(port, host);
  structuredLog('info', 'api.started', 'بدأ خادم API', {
    port,
    environment: process.env.NODE_ENV ?? 'development',
  });
}

void bootstrap();
