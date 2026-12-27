import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

/**
 * الدفعة 33: ترويسات أمان موحدة لكل استجابات API.
 * - لا تأطير (clickjacking) ولا شمّ نوع محتوى ولا مرجع مسرّب.
 * - CSP افتراضية مغلقة لواجهة JSON/ملفات؛ المتحكمات التي تعرض
 *   صوراً/ملفات تضبط ترويستها الخاصة فوقها عند الحاجة.
 * - استجابة بطلب موثّق (Authorization/Cookie) لا تُخزّن مؤقتاً أبداً،
 *   والعام (كتالوج/مناطق/محتوى) يبقى قابلاً لكاش PWA العام.
 * - HSTS في الإنتاج فقط (خلف TLS بقرار شهاب) حتى لا يُفرض على
 *   تطوير محلي http.
 */
@Injectable()
export class SecurityHeadersMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    res.removeHeader('x-powered-by');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'none'; sandbox");
    res.setHeader('cross-origin-resource-policy', 'same-site');
    res.setHeader(
      'permissions-policy',
      'camera=(), microphone=(), geolocation=(), payment=()',
    );
    if (process.env.NODE_ENV === 'production') {
      res.setHeader(
        'strict-transport-security',
        'max-age=31536000; includeSubDomains',
      );
    }
    if (req.headers.authorization || req.headers.cookie) {
      res.setHeader('cache-control', 'private, no-store');
    }
    next();
  }
}
