import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * JWT موقّع بـ HS256 بأدوات Node القياسية فقط — بلا مكتبات خارجية.
 * التحقق صارم: الخوارزمية HS256 حصراً، توقيع بمقارنة ثابتة الزمن،
 * وانتهاء صلاحية إلزامي. أي خلل يعيد undefined ولا يرمي.
 */

export interface JwtClaims {
  /** معرّف الرمز لإبطاله الدائم في القاعدة عند الخروج (DB-7). */
  jti?: string;
  /** الدفعة 23: عائلة جلسة Refresh التي صدر منها الرمز. */
  sid?: string;
  sub: string;
  phone: string;
  role: string;
  sellerId?: string;
  isDemo: boolean;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(signingInput: string, secret: string): string {
  return createHmac('sha256', secret).update(signingInput).digest('base64url');
}

export function signAccessToken(
  claims: Omit<JwtClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds: number,
  nowMs: number,
): string {
  const iat = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({ ...claims, iat, exp: iat + ttlSeconds }),
  );
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${sign(signingInput, secret)}`;
}

export function verifyAccessToken(
  token: string,
  secret: string,
  nowMs: number,
): JwtClaims | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  const [headerPart, payloadPart, signaturePart] = parts;

  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (
    typeof header !== 'object' ||
    header === null ||
    (header as Record<string, unknown>).alg !== 'HS256'
  ) {
    return undefined;
  }

  const expected = sign(`${headerPart}.${payloadPart}`, secret);
  const given = Buffer.from(signaturePart);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    return undefined;
  }

  if (typeof payload !== 'object' || payload === null) return undefined;
  const claims = payload as Partial<JwtClaims>;
  if (
    typeof claims.sub !== 'string' ||
    typeof claims.phone !== 'string' ||
    typeof claims.role !== 'string' ||
    typeof claims.exp !== 'number' ||
    claims.exp * 1000 <= nowMs
  ) {
    return undefined;
  }
  return claims as JwtClaims;
}

/** بصمة HMAC لأي سر يُخزَّن (رمز OTP أو Refresh) حتى لا يُخزَّن بنصه. */
export function hashSecret(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

export function secretsEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
