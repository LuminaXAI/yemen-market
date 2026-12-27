import { NextRequest, NextResponse } from 'next/server';
import { guardSellerPrivacy } from '@/lib/logic';

/**
 * BFF لوحة البائع: جلسة كوكيز httpOnly منفصلة عن المتجر والإدارة،
 * وسيط وحيد للـAPI، وبائع فقط. غير البائع يُرفض وتُبطل جلسته.
 * إبطال رمز الوصول دائم في قاعدة بيانات API (DB-7)، لا ذاكرة هنا.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API = process.env.API_BASE_URL ?? 'http://localhost:3000';
const ACCESS = 'ym_seller_access';
const REFRESH = 'ym_seller_refresh';

/** مسارات مسموحة فقط: منتجات/طلبات البائع، تصنيفات وبائعون للقراءة، إشعارات، انتقال حالة طلب، وهوية الجلسة. */
function isAllowed(path: string, method: string): boolean {
  if (path === 'auth/me') return method === 'GET';
  // أمان حسابات (الدفعة 23): جلساتي وقسم «جلستي وأماني».
  if (path === 'auth/sessions') return method === 'GET';
  if (/^auth\/sessions\/(revoke-others|revoke-all|[^/]+\/revoke)$/.test(path)) return method === 'POST';
  // الدفعة 43: تفضيل لغة الحساب قراءة/حفظ فقط قبل قاعدة
  // account العامة (الخادم يعزل ويقيد ar/en).
  if (path === 'account/language-preference') return method === 'GET' || method === 'PUT';
  if (/^account\//.test(path)) return ['GET', 'POST'].includes(method);
  // محتوى وموافقات (الدفعة 29): محتوى عام قراءة، وموافقاتي فقط.
  if (path === 'content' || /^content\//.test(path)) return method === 'GET';
  if (path === 'consents/me') return ['GET', 'POST'].includes(method);
  if (path === 'consents/me/marketing/revoke') return method === 'POST';
  if (path === 'consents/me/history') return method === 'GET';
  if (path === 'catalog/categories' || path === 'catalog/sellers') return method === 'GET';
  if (/^seller\//.test(path)) return ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'].includes(method);
  // الدفعة 56: بلاغ بائع عن سؤال منتجه فقط (الفرض خادمياً).
  if (/^product-questions\/[^/]+\/report$/.test(path)) return method === 'POST';
  if (/^product-images\//.test(path)) return method === 'GET';
  // مركز إشعارات (الدفعة 24): قائمة وتفضيلات وملخص وأرشفة.
  if (path === 'notifications') return method === 'GET';
  if (path === 'notifications/unread-count') return method === 'GET';
  if (path === 'notifications/preferences') {
    return method === 'GET' || method === 'PUT';
  }
  if (path === 'notifications/digest') return method === 'GET';
  if (path === 'notifications/digest/run') return method === 'POST';
  if (path === 'notifications/read-all') return method === 'POST';
  if (path === 'notifications/unread-all') return method === 'POST';
  if (path === 'notifications/archive-read') return method === 'POST';
  if (path === 'notifications/archive-all') return method === 'POST';
  if (path === 'notifications/archive-unread') return method === 'POST';
  if (path === 'notifications/unarchive-all') return method === 'POST';
  if (path === 'notifications/archived') return method === 'DELETE'; // الدفعة 138
  // تجهيز Web Push (الدفعة 27): حالة واشتراك وإلغاء، معطّل بلا VAPID.
  if (path === 'notifications/web-push/status') return method === 'GET';
  if (path === 'notifications/web-push/subscribe') return method === 'POST';
  if (path === 'notifications/web-push/unsubscribe') return method === 'POST';
  if (/^notifications\/[^/]+$/.test(path)) return method === 'GET' || method === 'DELETE'; // الدفعة 140
  if (/^notifications\/[^/]+\/(read|unread|archive|unarchive)$/.test(path)) {
    return method === 'POST';
  }
  if (/^orders\/[^/]+\/status$/.test(path)) return method === 'PATCH';
  // طلبات فرعية وفواتير البائع (الدفعة 44): فرعيه وحده خادمياً.
  if (path === 'suborders' || path === 'invoices') return method === 'GET';
  if (/^orders\/[^/]+\/suborders$/.test(path)) return method === 'GET';
  if (/^suborders\/[^/]+$/.test(path)) return method === 'GET';
  if (/^suborders\/[^/]+\/invoice$/.test(path)) return method === 'POST';
  if (/^seller\/suborders\/[^/]+\/pack$/.test(path)) return method === 'POST'; // الدفعة 156
  if (/^seller\/suborders\/[^/]+\/shortage-report$/.test(path)) return method === 'POST'; // الدفعة 157
  if (/^seller\/suborders\/[^/]+\/handover$/.test(path)) return method === 'POST'; // الدفعة 159
  if (/^seller\/suborders\/[^/]+\/ready-for-pickup$/.test(path)) return method === 'POST'; // الدفعة 160
  if (/^seller\/suborders\/[^/]+\/handling-instructions$/.test(path)) return method === 'POST'; // الدفعة 167
  if (/^seller\/suborders\/[^/]+\/preparation-delay$/.test(path)) return method === 'POST'; // الدفعة 169
  if (/^seller\/suborders\/[^/]+\/parcel-dimensions$/.test(path)) return method === 'POST'; // الدفعة 171
  if (/^seller\/suborders\/[^/]+\/parcel-seal$/.test(path)) return method === 'POST'; // الدفعة 174
  if (/^invoices\/[^/]+$/.test(path)) return method === 'GET';
  if (/^invoices\/[^/]+\/export$/.test(path)) return method === 'GET';
  // ما بعد البيع (الدفعة 13): أدلة قضايا البائع وبلاغ مراجعة وسياسة عامة.
  if (/^(disputes|returns)\/[^/]+\/evidence\/upload-intent$/.test(path)) return method === 'POST';
  if (/^after-sales-evidence\/upload\/[^/]+$/.test(path)) return method === 'PUT';
  if (/^after-sales-evidence\/[^/]+\/content$/.test(path)) return method === 'GET';
  if (/^reviews\/[^/]+\/report$/.test(path)) return method === 'POST';
  if (path === 'after-sales/policy') return method === 'GET';
  // دعم (الدفعة 22): صور موقعة وسياسة مشتركة؛ المحادثات تحت seller/.
  if (/^support-attachments\/upload\/[^/]+$/.test(path)) return method === 'PUT';
  if (/^support-attachments\/[^/]+\/content$/.test(path)) return method === 'GET';
  if (path === 'support/policy') return method === 'GET';
  return false;
}

type Ctx = { params: Promise<{ path: string[] }> };

/** الدفعة 23: وصف جهاز تقريبي وبادئة IP مقنّعة فقط إلى API. */
function clientHeaders(req: NextRequest): Record<string, string> {
  const ua = req.headers.get('user-agent');
  const fwd =
    process.env.TRUST_PROXY === 'true'
      ? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      : undefined;
  let prefix: string | null = null;
  const m = fwd?.match(/^(\d+\.\d+\.\d+)\.\d+$/);
  if (m) prefix = `${m[1]}.0/24`;
  else if (fwd?.includes(':')) {
    prefix = `${fwd.split(':').filter(Boolean).slice(0, 3).join(':')}::/48`;
  }
  return {
    ...(ua ? { 'user-agent': ua } : {}),
    ...(prefix ? { 'x-ym-client-ip-prefix': prefix } : {}),
  };
}


if(process.env.NODE_ENV==='production'&&process.env.NEXT_PHASE!=='phase-production-build'&&process.env.COOKIE_SECURE!=='true')throw new Error('COOKIE_SECURE=true is required in production (batch 26)');
function cookieOpts(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}
function setTokens(
  res: NextResponse,
  t: { accessToken: string; refreshToken: string; expiresInSeconds?: number },
) {
  res.cookies.set(ACCESS, t.accessToken, cookieOpts(t.expiresInSeconds ?? 900));
  res.cookies.set(REFRESH, t.refreshToken, cookieOpts(30 * 24 * 3600));
  return res;
}
function clearTokens(res: NextResponse) {
  res.cookies.set(ACCESS, '', cookieOpts(0));
  res.cookies.set(REFRESH, '', cookieOpts(0));
  return res;
}
async function callApi(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  return fetch(`${API}/${path}`, { ...init, cache: 'no-store', headers });
}
async function jsonOf(r: Response) {
  const t = await r.text();
  try {
    return t ? JSON.parse(t) : {};
  } catch {
    return { messageAr: 'استجابة غير مفهومة من الخادم' };
  }
}
/** كل استجابة تمر بدفاع الخصوصية؛ لا رموز جلسة ولا رمز تسليم في الجسم. */
function out(body: unknown, status: number, path: string) {
  return NextResponse.json(guardSellerPrivacy(body, path), { status });
}
/** صور موقّعة تمر ثنائياً كما هي؛ غيرها JSON بدفاع الخصوصية. */
async function outResponse(r: Response, path: string) {
  const ct = r.headers.get('content-type') ?? '';
  // تصدير CSV/بيانات يمر كما هو (الدفعتان 21 و23).
  if (ct.startsWith('text/csv') || (r.ok && r.headers.get('content-disposition'))) {
    return new NextResponse(await r.arrayBuffer(), {
      status: r.status,
      headers: {
        'content-type': ct,
        'content-disposition':
          r.headers.get('content-disposition') ?? 'attachment',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  }
  if (ct.startsWith('image/')) {
    return new NextResponse(await r.arrayBuffer(), {
      status: r.status,
      headers: {
        'content-type': ct,
        'cache-control': (path.startsWith('after-sales-evidence/') || path.startsWith('support-attachments/')) ? 'private, no-store' : 'private, max-age=600',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    });
  }
  return out(await jsonOf(r), r.status, path);
}
async function revokeSession(tokens: { accessToken: string; refreshToken: string }) {
  await callApi('auth/logout', {
    method: 'POST',
    headers: { authorization: `Bearer ${tokens.accessToken}` },
    body: JSON.stringify({ refreshToken: tokens.refreshToken }),
  }).catch(() => undefined);
}
async function refreshTokens(req: NextRequest) {
  const refreshToken = req.cookies.get(REFRESH)?.value;
  if (!refreshToken) return null;
  const r = await callApi('auth/refresh', {
    method: 'POST',
    headers: clientHeaders(req),
    body: JSON.stringify({
      refreshToken,
      accessToken: req.cookies.get(ACCESS)?.value,
    }),
  });
  if (!r.ok) return null;
  const b = await jsonOf(r);
  return { ...b.data.tokens, user: b.data.user } as {
    accessToken: string;
    refreshToken: string;
    expiresInSeconds: number;
    user: { role: string };
  };
}


/** الدفعة 33: دفاع BFF — CSRF ومسار ملتوي وحجم جسم وثقة بروكسي. */
const MAX_BODY_BYTES = 6 * 1024 * 1024;
function isSafePathParts(parts: string[]): boolean {
  return (
    parts.length > 0 &&
    parts.every(
      (p) =>
        p.length > 0 &&
        p !== '.' &&
        p !== '..' &&
        !/[\\/\u0000-\u001f\u007f]/.test(p),
    )
  );
}
function isCrossSiteMutation(req: NextRequest): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      return new URL(origin).host !== req.headers.get('host');
    } catch {
      return true;
    }
  }
  return false;
}
async function readBodyCapped(
  req: NextRequest,
): Promise<{ buffer?: ArrayBuffer; tooLarge?: boolean }> {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return { tooLarge: true };
  }
  if (!req.body) return { buffer: new ArrayBuffer(0) };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { tooLarge: true };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { buffer: merged.buffer };
}

async function handle(req: NextRequest, ctx: Ctx) {
  const parts = (await ctx.params).path;
  const path = parts.join('/');
  const search = req.nextUrl.search;
  if (!isSafePathParts(parts)) return out({ messageAr: 'مسار غير مسموح' },404,path);
  if (isCrossSiteMutation(req))
    return out({ code: 'CSRF_BLOCKED', messageAr: 'طلب من موقع آخر مرفوض' },403,path);
  const capped = await readBodyCapped(req);
  if (capped.tooLarge)
    return out({ code: 'PAYLOAD_TOO_LARGE', messageAr: 'حجم الطلب يتجاوز الحد المسموح' },413,path);
  const bodyBuffer = capped.buffer;
  const bodyText = bodyBuffer ? new TextDecoder().decode(bodyBuffer) : undefined;
  const reqContentType = req.headers.get('content-type');
  const idempotencyKey = req.headers.get('idempotency-key');
  try {
    if (path === 'auth/otp/request' && req.method === 'POST') {
      const r = await callApi(path, { method: 'POST', headers: clientHeaders(req), body: bodyText });
      return out(await jsonOf(r), r.status, path);
    }
    if (path === 'auth/otp/verify' && req.method === 'POST') {
      const r = await callApi(path, { method: 'POST', headers: clientHeaders(req), body: bodyText });
      const b = await jsonOf(r);
      if (!r.ok) return out(b, r.status, path);
      const d = b.data;
      if (d?.user?.role !== 'seller') {
        // عميل/إدارة/سائق: تُبطل الجلسة فوراً ولا تُحفظ أي كوكيز.
        if (d?.tokens) await revokeSession(d.tokens);
        return clearTokens(
          out(
            { code: 'SELLER_ONLY', messageAr: 'هذه اللوحة للبائعين فقط، وهذا الرقم ليس حساب بائع' },
            403,
            path,
          ),
        );
      }
      return setTokens(out({ data: { user: d.user } }, 200, path), d.tokens);
    }
    if (path === 'auth/logout' && req.method === 'POST') {
      const access = req.cookies.get(ACCESS)?.value;
      const refreshToken = req.cookies.get(REFRESH)?.value;
      if (access) {
        await callApi('auth/logout', {
          method: 'POST',
          headers: { authorization: `Bearer ${access}` },
          body: JSON.stringify({ refreshToken }),
        }).catch(() => undefined);
      }
      return clearTokens(out({ data: { loggedOut: true } }, 200, path));
    }
    if (!isAllowed(path, req.method)) {
      return out({ messageAr: 'مسار غير مسموح في لوحة البائع' }, 404, path);
    }
    if (path.startsWith('product-images/') && req.method === 'GET') {
      const r = await callApi(path + search);
      return outResponse(r, path);
    }
    // أدلة موقّعة: الرابط القصير هو الاعتماد، بلا جلسة.
    if (path.startsWith('after-sales-evidence/') && req.method === 'GET') {
      const r = await callApi(path + search);
      return outResponse(r, path);
    }
    if (path.startsWith('after-sales-evidence/upload/') && req.method === 'PUT') {
      const r = await callApi(path, {
        method: 'PUT', body: bodyBuffer,
        headers: { ...(reqContentType ? { 'content-type': reqContentType } : {}) },
      });
      return out(await jsonOf(r), r.status, path);
    }
    if (path.startsWith('support-attachments/') && req.method === 'GET') {
      const r = await callApi(path + search);
      return outResponse(r, path);
    }
    if (path.startsWith('support-attachments/upload/') && req.method === 'PUT') {
      const r = await callApi(path, {
        method: 'PUT', body: bodyBuffer,
        headers: { ...(reqContentType ? { 'content-type': reqContentType } : {}) },
      });
      return out(await jsonOf(r), r.status, path);
    }
    const access = req.cookies.get(ACCESS)?.value;
    const attempt = async (token?: string) =>
      callApi(path + search, {
        method: req.method,
        body: bodyBuffer,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
          ...(reqContentType ? { 'content-type': reqContentType } : {}),
        },
      });
    let r = await attempt(access);
    if (r.status === 401 && (access || req.cookies.get(REFRESH)?.value)) {
      const t = await refreshTokens(req);
      if (t && t.user?.role === 'seller') {
        r = await attempt(t.accessToken);
        const res = await outResponse(r, path);
        return r.status !== 401 ? setTokens(res, t) : clearTokens(res);
      }
      if (t) {
        // جلسة دوّارة لغير بائع: تُبطل ولا تُستخدم.
        await revokeSession(t);
        return clearTokens(
          out(
            { code: 'SELLER_ONLY', messageAr: 'هذه اللوحة للبائعين فقط، وهذا الرقم ليس حساب بائع' },
            403,
            path,
          ),
        );
      }
      return clearTokens(
        out({ code: 'SESSION_EXPIRED', messageAr: 'انتهت الجلسة، سجّل الدخول من جديد' }, 401, path),
      );
    }
    return outResponse(r, path);
  } catch {
    return out(
      {
        code: 'API_UNREACHABLE',
        messageAr: 'تعذّر الوصول إلى خادم المتجر، تأكد أنه يعمل ثم حاول مرة أخرى',
      },
      502,
      path,
    );
  }
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
export const PUT = handle;
