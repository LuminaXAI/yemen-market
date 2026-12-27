import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';

/**
 * DB-7: تعطل PostgreSQL فشل صريح وآمن — 503 عربي/إنجليزي بلا بيانات
 * ذاكرية وبلا تسريب تفاصيل اتصال. أخطاء HTTP المقصودة تمر كما هي،
 * وأي خطأ آخر 500 عام.
 */
const DB_ERROR_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017']);
const DB_ERROR_NAMES = new Set([
  'PrismaClientInitializationError',
  'PrismaClientRustPanicError',
]);
const DB_MESSAGE_HINTS = [
  "can't reach database server",
  'connection refused',
  'econnrefused',
  'connection terminated',
  'server closed the connection',
  'timeout expired',
  'not currently accepting connections',
  'database system is starting up',
  'database system is shutting down',
];

export function isDatabaseUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; name?: unknown; message?: unknown };
  if (typeof e.code === 'string' && DB_ERROR_CODES.has(e.code)) return true;
  if (typeof e.name === 'string' && DB_ERROR_NAMES.has(e.name)) return true;
  if (typeof e.message === 'string') {
    const message = e.message.toLowerCase();
    return DB_MESSAGE_HINTS.some((hint) => message.includes(hint));
  }
  return false;
}

@Catch()
export class DatabaseUnavailableFilter implements ExceptionFilter {
  private readonly logger = new Logger(DatabaseUnavailableFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      // الدفعة 33: خطأ محلّل جسم JSON يحوّله Nest إلى 400 برسالة
      // المحلّل الخام؛ يُستبدل بجسم ثنائي عام بلا تفاصيل داخلية.
      // أخطاء التطبيق المقصودة تحمل code دائماً فلا تُمسّ.
      if (
        exception.getStatus() === HttpStatus.BAD_REQUEST &&
        typeof body === 'object' &&
        body !== null &&
        !('code' in body)
      ) {
        response.status(HttpStatus.BAD_REQUEST).json({
          code: 'INVALID_JSON',
          messageAr: 'جسم الطلب ليس JSON صالحاً',
          messageEn: 'Request body is not valid JSON',
        });
        return;
      }
      response
        .status(exception.getStatus())
        .json(
          typeof body === 'object' && body !== null
            ? body
            : { statusCode: exception.getStatus(), message: body },
        );
      return;
    }
    const e = exception as { type?: unknown; status?: unknown };
    if (e?.type === 'entity.parse.failed' || exception instanceof SyntaxError) {
      response.status(HttpStatus.BAD_REQUEST).json({
        code: 'INVALID_JSON',
        messageAr: 'جسم الطلب ليس JSON صالحاً',
        messageEn: 'Request body is not valid JSON',
      });
      return;
    }
    if (e?.type === 'entity.too.large' || e?.status === 413) {
      response.status(HttpStatus.PAYLOAD_TOO_LARGE).json({
        code: 'PAYLOAD_TOO_LARGE',
        messageAr: 'حجم الطلب يتجاوز الحد المسموح',
        messageEn: 'Request payload exceeds the allowed limit',
      });
      return;
    }
    if (isDatabaseUnavailableError(exception)) {
      this.logger.error('PostgreSQL unavailable; returning explicit 503');
      response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        code: 'DATABASE_UNAVAILABLE',
        messageAr: 'قاعدة البيانات غير متاحة، حاول بعد قليل',
        messageEn: 'Database unavailable, please retry shortly',
      });
      return;
    }
    this.logger.error(
      `Unhandled error: ${exception instanceof Error ? exception.name : 'unknown'}`,
    );
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
    });
  }
}
