import { HttpStatus, Injectable } from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { bilingualError } from '../common/errors';

/**
 * روابط إيصال موقّعة HMAC قصيرة (الدفعة 11): الرفع مربوط
 * بالإيصال والدفع والطلب والعميل والحجم والنوع المعلنين، والعرض
 * مربوط بالإيصال والطلب والعميل والجمهور. لا مفاتيح تخزين ولا
 * روابط دائمة تُكشف، والسر من البيئة فقط.
 */
export interface ReceiptUploadTokenPayload {
  v: 1;
  purpose: 'receipt-upload';
  receiptId: string;
  paymentId: string;
  orderId: string;
  customerId: string;
  declaredSizeBytes: number;
  declaredMimeType: string;
  exp: number;
  nonce: string;
}

export interface WalletReceiptUploadTokenPayload {
  v: 1;
  purpose: 'wallet-receipt-upload';
  receiptId: string;
  topupId: string;
  customerId: string;
  declaredSizeBytes: number;
  declaredMimeType: string;
  exp: number;
  nonce: string;
}

export interface WalletReceiptViewTokenPayload {
  v: 1;
  purpose: 'wallet-receipt-view';
  receiptId: string;
  topupId: string;
  customerId: string;
  audience: 'customer' | 'admin';
  exp: number;
  nonce: string;
}

export interface ReceiptViewTokenPayload {
  v: 1;
  purpose: 'receipt-view';
  receiptId: string;
  paymentId: string;
  orderId: string;
  customerId: string;
  audience: 'customer' | 'admin';
  exp: number;
  nonce: string;
}

function ttlSeconds(envName: string, fallback: number, cap: number): number {
  const raw = Number(process.env[envName]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(Math.floor(raw), cap);
}

@Injectable()
export class PaymentSigningService {
  private readonly secret: string;
  readonly uploadTtlSeconds = ttlSeconds(
    'PAYMENT_RECEIPT_UPLOAD_TTL_SECONDS', 600, 1800,
  );
  readonly viewTtlSeconds = ttlSeconds(
    'PAYMENT_RECEIPT_VIEW_TTL_SECONDS', 600, 1800,
  );

  constructor() {
    const secret =
      process.env.PAYMENT_RECEIPT_SIGNING_SECRET ??
      process.env.PRODUCT_IMAGE_SIGNING_SECRET ??
      process.env.JWT_ACCESS_SECRET ??
      '';
    if (
      process.env.NODE_ENV === 'production' &&
      (secret.length < 32 || secret.includes('change-me'))
    ) {
      throw new Error(
        'PAYMENT_RECEIPT_SIGNING_SECRET (32+ chars) is required in production',
      );
    }
    this.secret = secret || 'dev-only-receipt-signing-secret-not-for-production';
  }

  private sign(payload: object): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  signUpload(
    input: Omit<ReceiptUploadTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): { token: string; expiresAt: Date } {
    const exp = Math.floor(Date.now() / 1000) + this.uploadTtlSeconds;
    return {
      token: this.sign({
        v: 1, purpose: 'receipt-upload', ...input, exp, nonce: randomUUID(),
      } satisfies ReceiptUploadTokenPayload),
      expiresAt: new Date(exp * 1000),
    };
  }

  viewUrl(
    input: Omit<ReceiptViewTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): string {
    const exp = Math.floor(Date.now() / 1000) + this.viewTtlSeconds;
    const token = this.sign({
      v: 1, purpose: 'receipt-view', ...input, exp, nonce: randomUUID(),
    } satisfies ReceiptViewTokenPayload);
    return `/payment-receipts/${encodeURIComponent(input.receiptId)}/content?token=${token}`;
  }

  private verify<T extends { purpose: string; exp: number }>(
    token: string,
    purpose: string,
  ): T {
    const invalid = () =>
      bilingualError(
        HttpStatus.FORBIDDEN,
        'INVALID_RECEIPT_TOKEN',
        'رابط الإيصال غير صالح أو منتهٍ، حدّث الصفحة وحاول مجدداً',
        'Receipt link is invalid or expired; refresh and try again',
      );
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 2) throw invalid();
    const [body, sig] = parts;
    const expected = createHmac('sha256', this.secret).update(body).digest();
    const actual = Buffer.from(sig, 'base64url');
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

  signWalletUpload(
    input: Omit<WalletReceiptUploadTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): { token: string; expiresAt: Date } {
    const exp = Math.floor(Date.now() / 1000) + this.uploadTtlSeconds;
    return {
      token: this.sign({
        v: 1, purpose: 'wallet-receipt-upload', ...input, exp,
        nonce: randomUUID(),
      } satisfies WalletReceiptUploadTokenPayload),
      expiresAt: new Date(exp * 1000),
    };
  }

  walletViewUrl(
    input: Omit<WalletReceiptViewTokenPayload, 'v' | 'purpose' | 'exp' | 'nonce'>,
  ): string {
    const exp = Math.floor(Date.now() / 1000) + this.viewTtlSeconds;
    const token = this.sign({
      v: 1, purpose: 'wallet-receipt-view', ...input, exp,
      nonce: randomUUID(),
    } satisfies WalletReceiptViewTokenPayload);
    return `/wallet-topup-receipts/${encodeURIComponent(input.receiptId)}/content?token=${encodeURIComponent(token)}`;
  }

  verifyWalletUpload(token: string): WalletReceiptUploadTokenPayload {
    return this.verify<WalletReceiptUploadTokenPayload>(
      token, 'wallet-receipt-upload');
  }

  verifyWalletView(token: string): WalletReceiptViewTokenPayload {
    return this.verify<WalletReceiptViewTokenPayload>(
      token, 'wallet-receipt-view');
  }

  verifyUpload(token: string): ReceiptUploadTokenPayload {
    return this.verify<ReceiptUploadTokenPayload>(token, 'receipt-upload');
  }

  verifyView(token: string): ReceiptViewTokenPayload {
    return this.verify<ReceiptViewTokenPayload>(token, 'receipt-view');
  }
}
