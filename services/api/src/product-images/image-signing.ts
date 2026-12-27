import { HttpStatus, Injectable } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { bilingualError } from '../common/errors';

/**
 * توقيع HMAC قصير العمر لروابط رفع/عرض الصور (الدفعة 10).
 * الحمولة مربوطة بالغرض والصورة والمالك والمنتج، وللرفع أيضاً
 * بالحجم والنوع المعلنين، وللعرض بالنسخة والجمهور (عام/معاينة).
 * السر من البيئة فقط؛ في الإنتاج يُرفض الافتراضي/القصير.
 */
export type ImageVariantName = 'original' | 'thumb' | 'medium' | 'large';

export interface UploadTokenPayload {
  v: 1;
  purpose: 'upload';
  imageId: string;
  sellerId: string;
  productId: string | null;
  declaredSizeBytes: number;
  declaredMimeType: string;
  exp: number;
  nonce: string;
}

export interface ViewTokenPayload {
  v: 1;
  purpose: 'view';
  imageId: string;
  sellerId: string | null;
  productId: string | null;
  variant: ImageVariantName;
  audience: 'public' | 'preview';
  exp: number;
  nonce: string;
}

function ttlSeconds(envName: string, fallback: number, cap: number): number {
  const raw = Number(process.env[envName]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(Math.floor(raw), cap);
}

@Injectable()
export class ImageSigningService {
  private readonly secret: string;
  readonly uploadTtlSeconds = ttlSeconds('PRODUCT_IMAGE_UPLOAD_TTL_SECONDS', 600, 1800);
  readonly viewTtlSeconds = ttlSeconds('PRODUCT_IMAGE_VIEW_TTL_SECONDS', 900, 3600);

  constructor() {
    const secret =
      process.env.PRODUCT_IMAGE_SIGNING_SECRET ?? process.env.JWT_ACCESS_SECRET ?? '';
    if (
      process.env.NODE_ENV === 'production' &&
      (secret.length < 32 || secret.includes('change-me'))
    ) {
      throw new Error(
        'PRODUCT_IMAGE_SIGNING_SECRET (32+ chars) is required in production',
      );
    }
    this.secret = secret || 'dev-only-image-signing-secret-not-for-production';
  }

  private sign(payload: object): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  signUpload(input: Omit<UploadTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>): {
    token: string;
    expiresAt: Date;
  } {
    const exp = Math.floor(Date.now() / 1000) + this.uploadTtlSeconds;
    const token = this.sign({
      v: 1,
      purpose: 'upload',
      ...input,
      exp,
      nonce: randomUUID(),
    } satisfies UploadTokenPayload);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  signView(input: Omit<ViewTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>): string {
    const exp = Math.floor(Date.now() / 1000) + this.viewTtlSeconds;
    return this.sign({
      v: 1,
      purpose: 'view',
      ...input,
      exp,
      nonce: randomUUID(),
    } satisfies ViewTokenPayload);
  }

  viewUrl(input: Omit<ViewTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>): string {
    const token = this.signView(input);
    const variant = input.variant === 'original' ? '' : `&variant=${input.variant}`;
    return `/product-images/${encodeURIComponent(input.imageId)}/content?token=${token}${variant}`;
  }

  private verify<T extends { purpose: string; exp: number }>(
    token: string,
    purpose: string,
  ): T {
    const invalid = () =>
      bilingualError(
        HttpStatus.FORBIDDEN,
        'INVALID_IMAGE_TOKEN',
        'رابط الصورة غير صالح أو منتهٍ، حدّث الصفحة وحاول مجدداً',
        'Image link is invalid or expired; refresh and try again',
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
    if (
      payload.purpose !== purpose ||
      typeof payload.exp !== 'number' ||
      payload.exp * 1000 <= Date.now()
    ) {
      throw invalid();
    }
    return payload;
  }

  verifyUpload(token: string): UploadTokenPayload {
    return this.verify<UploadTokenPayload>(token, 'upload');
  }

  verifyView(token: string): ViewTokenPayload {
    return this.verify<ViewTokenPayload>(token, 'view');
  }
}
