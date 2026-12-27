import { HttpStatus, Injectable } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { bilingualError } from '../common/errors';

/**
 * روابط أدلة موقّعة HMAC قصيرة (الدفعة 13): الرفع مربوط بالدليل
 * والقضية والطلب والرافع والحجم والنوع المعلنين، والعرض مربوط
 * بالدليل والقضية والجمهور المخول. لا مفاتيح تخزين ولا روابط
 * دائمة، والسر من البيئة فقط.
 */
export interface EvidenceUploadTokenPayload {
  v: 1;
  purpose: 'evidence-upload';
  evidenceId: string;
  entityType: string;
  entityId: string;
  orderId: string;
  uploaderUserId: string;
  declaredSizeBytes: number;
  declaredMimeType: string;
  exp: number;
  nonce: string;
}

export interface EvidenceViewTokenPayload {
  v: 1;
  purpose: 'evidence-view';
  evidenceId: string;
  entityType: string;
  entityId: string;
  audience: 'customer' | 'seller' | 'admin' | 'driver';
  exp: number;
  nonce: string;
}

function ttlSeconds(envName: string, fallback: number, cap: number): number {
  const raw = Number(process.env[envName]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(Math.floor(raw), cap);
}

@Injectable()
export class EvidenceSigningService {
  private readonly secret: string;
  readonly uploadTtlSeconds = ttlSeconds('EVIDENCE_UPLOAD_TTL_SECONDS', 600, 1800);
  readonly viewTtlSeconds = ttlSeconds('EVIDENCE_VIEW_TTL_SECONDS', 600, 1800);

  constructor() {
    const secret =
      process.env.EVIDENCE_SIGNING_SECRET ??
      process.env.PAYMENT_RECEIPT_SIGNING_SECRET ??
      process.env.PRODUCT_IMAGE_SIGNING_SECRET ??
      process.env.JWT_ACCESS_SECRET ??
      '';
    if (
      process.env.NODE_ENV === 'production' &&
      (secret.length < 32 || secret.includes('change-me'))
    ) {
      throw new Error('EVIDENCE_SIGNING_SECRET (32+ chars) is required in production');
    }
    this.secret = secret || 'dev-only-evidence-signing-secret-not-for-production';
  }

  private sign(payload: object): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  signUpload(
    input: Omit<EvidenceUploadTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): { token: string; expiresAt: Date } {
    const exp = Math.floor(Date.now() / 1000) + this.uploadTtlSeconds;
    const token = this.sign({
      v: 1, purpose: 'evidence-upload', ...input, exp, nonce: randomUUID(),
    } satisfies EvidenceUploadTokenPayload);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  viewUrl(
    input: Omit<EvidenceViewTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): string {
    const exp = Math.floor(Date.now() / 1000) + this.viewTtlSeconds;
    const token = this.sign({
      v: 1, purpose: 'evidence-view', ...input, exp, nonce: randomUUID(),
    } satisfies EvidenceViewTokenPayload);
    return `/after-sales-evidence/${encodeURIComponent(input.evidenceId)}/content?token=${encodeURIComponent(token)}`;
  }

  private verify<T extends { purpose: string; exp: number }>(
    token: string, purpose: string,
  ): T {
    const invalid = () =>
      bilingualError(
        HttpStatus.FORBIDDEN,
        'INVALID_EVIDENCE_TOKEN',
        'رابط الدليل غير صالح أو منتهٍ، حدّث الصفحة وحاول مجدداً',
        'Evidence link is invalid or expired; refresh and try again',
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

  verifyUpload(token: string): EvidenceUploadTokenPayload {
    return this.verify<EvidenceUploadTokenPayload>(token, 'evidence-upload');
  }

  verifyView(token: string): EvidenceViewTokenPayload {
    return this.verify<EvidenceViewTokenPayload>(token, 'evidence-view');
  }
}
