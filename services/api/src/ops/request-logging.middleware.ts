import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { recordRequest, structuredLog } from './log-sanitize';

/**
 * الدفعة 26: معرف طلب لكل استجابة وسجل منظم منقّى (طريقة/مسار/
 * حالة/مدة فقط — لا جسم ولا ترويسات ولا رموز ولا استعلامات).
 */
@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(incoming)
        ? incoming
        : randomUUID();
    (req as Request & { requestId?: string }).requestId = requestId;
    res.setHeader('x-request-id', requestId);
    const started = Date.now();
    res.on('finish', () => {
      const durationMs = Date.now() - started;
      // الدفعة 63: مقطع رابط مشاركة القائمة الخام يُحجب من
      // المسار قبل أي سجل/مقياس حتى لا يتسرب الرابط.
      const pathOnly = (req.originalUrl ?? req.url ?? '')
        .split('?')[0]
        .replace(/\/(shared-saved-lists|shared-list)\/[^/]+/g, '/$1/[redacted]');
      recordRequest(pathOnly, res.statusCode, durationMs);
      if (pathOnly === '/health' || pathOnly === '/health/live') return;
      structuredLog(
        res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        'http.request',
        `${req.method} ${pathOnly} ${res.statusCode}`,
        { method: req.method, path: pathOnly, status: res.statusCode, durationMs },
        { requestId },
      );
    });
    next();
  }
}
