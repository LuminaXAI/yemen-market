import { HttpStatus, Injectable } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { bilingualError } from '../common/errors';

/**
 * روابط صور دعم موقّعة HMAC قصيرة (الدفعة 22): الرفع مربوط بالمرفق
 * والمحادثة والرافع والحجم والنوع المعلنين، والعرض مربوط بالمرفق
 * والمحادثة والجمهور المخول. لا مفاتيح تخزين ولا روابط دائمة.
 */
export interface SupportUploadTokenPayload {
  v: 1;
  purpose: 'support-upload';
  attachmentId: string;
  conversationId: string;
  uploaderUserId: string;
  declaredSizeBytes: number;
  declaredMimeType: string;
  exp: number;
  nonce: string;
}

export interface SupportViewTokenPayload {
  v: 1;
  purpose: 'support-view';
  attachmentId: string;
  conversationId: string;
  audience: 'customer' | 'seller' | 'admin';
  exp: number;
  nonce: string;
}

function ttlSeconds(envName: string, fallback: number, cap: number): number {
  const raw = Number(process.env[envName]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(Math.floor(raw), cap);
}

@Injectable()
export class SupportSigningService {
  private readonly secret: string;
  readonly uploadTtlSeconds = ttlSeconds('SUPPORT_UPLOAD_TTL_SECONDS', 600, 1800);
  readonly viewTtlSeconds = ttlSeconds('SUPPORT_VIEW_TTL_SECONDS', 600, 1800);

  constructor() {
    const secret =
      process.env.SUPPORT_SIGNING_SECRET ??
      process.env.EVIDENCE_SIGNING_SECRET ??
      process.env.PAYMENT_RECEIPT_SIGNING_SECRET ??
      process.env.PRODUCT_IMAGE_SIGNING_SECRET ??
      process.env.JWT_ACCESS_SECRET ??
      '';
    if (
      process.env.NODE_ENV === 'production' &&
      (secret.length < 32 || secret.includes('change-me'))
    ) {
      throw new Error('SUPPORT_SIGNING_SECRET (32+ chars) is required in production');
    }
    this.secret = secret || 'dev-only-support-signing-secret-not-for-production';
  }

  private sign(payload: object): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  signUpload(
    input: Omit<SupportUploadTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): { token: string; expiresAt: Date } {
    const exp = Math.floor(Date.now() / 1000) + this.uploadTtlSeconds;
    const token = this.sign({
      v: 1, purpose: 'support-upload', ...input, exp, nonce: randomUUID(),
    } satisfies SupportUploadTokenPayload);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  viewUrl(
    input: Omit<SupportViewTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): string {
    const exp = Math.floor(Date.now() / 1000) + this.viewTtlSeconds;
    const token = this.sign({
      v: 1, purpose: 'support-view', ...input, exp, nonce: randomUUID(),
    } satisfies SupportViewTokenPayload);
    return `/support-attachments/${encodeURIComponent(input.attachmentId)}/content?token=${token}`;
  }

  private verify<T extends { purpose: string; exp: number }>(
    token: string, purpose: string,
  ): T {
    const invalid = () =>
      bilingualError(
        HttpStatus.FORBIDDEN,
        'INVALID_SUPPORT_TOKEN',
        'رابط صورة الدعم غير صالح أو منتهٍ، حدّث الصفحة وحاول مجدداً',
        'Support image link is invalid or expired; refresh and try again',
      );
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 2) throw invalid();
    const [body, sig] = parts;
    const expected = createHmac('sha256', this.secret).update(body).digest();
    let actual: Buffer;
    try {
      actual = Buffer.from(sig, 'base64url');
    } catch {
      throw invalid();
    }
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw invalid();
    }
    let payload: T;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    } catch {
      throw invalid();
    }
    if (payload.purpose !== purpose || payload.exp * 1000 <= Date.now()) {
      throw invalid();
    }
    return payload;
  }

  verifyUpload(token: string): SupportUploadTokenPayload {
    return this.verify<SupportUploadTokenPayload>(token, 'support-upload');
  }

  verifyView(token: string): SupportViewTokenPayload {
    return this.verify<SupportViewTokenPayload>(token, 'support-view');
  }
}
