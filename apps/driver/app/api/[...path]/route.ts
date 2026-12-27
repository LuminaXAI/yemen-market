import { NextRequest, NextResponse } from 'next/server';
import { guardDriverPrivacy } from '@/lib/logic';

/**
 * BFF واجهة السائق (الدفعة 16): جلسة كوكيز httpOnly منفصلة عن
 * المتجر والإدارة والبائع، وسيط وحيد للـAPI، وسائق فقط. غير السائق
 * يُرفض بـ403 DRIVER_ONLY وتُبطل جلسته فوراً. إبطال رمز الوصول دائم
 * في قاعدة بيانات API (DB-7)، لا ذاكرة هنا. لا رموز جلسة ولا رمز
 * تسليم عميل في جسم أي استجابة (guardDriverPrivacy).
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API = process.env.API_BASE_URL ?? 'http://localhost:3000';
const ACCESS = 'ym_driver_access';
const REFRESH = 'ym_driver_refresh';

/** مسارات مسموحة فقط: شحنات/نقد السائق، إشعاراته، وهوية الجلسة. */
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
  if (path === 'driver/cod-summary') return method === 'GET';
  // الدفعة 70: إتاحة السائق الذاتية قراءة/حفظ فقط.
  if (path === 'driver/availability') return method === 'GET' || method === 'PUT';
  // تهيئة وتدريب السائق (الدفعة 40): تقدمه وحده، مستندات وصفية فقط.
  if (path === 'driver/onboarding') return method === 'GET';
  if (/^driver\/onboarding\/(enroll|submit|complete)$/.test(path)) return method === 'POST';
  if (/^driver\/onboarding\/documents\/[^/]+$/.test(path)) return method === 'POST';
  if (/^driver\/onboarding\/lessons\/[^/]+\/complete$/.test(path)) return method === 'POST';
  if (path === 'driver/onboarding/quiz/submit') return method === 'POST';
  // تقارير سائق ذاتية وتصديرها (الدفعة 28): قراءة فقط، عزل خادمي.
  if (path === 'driver/reports' || path === 'driver/reports/export') return method === 'GET';
  if (path === 'driver/shipments') return method === 'GET';
  if (/^driver\/shipments\/[^/]+$/.test(path)) return method === 'GET';
  if (/^driver\/shipments\/[^/]+\/(accept|reject|transition|cod-collection|deliver|issue-report|parcel-receipt|contact-attempt|arrival-eta)$/.test(path)) { // الدفعة 163
    return method === 'POST';
  }
  // استلام الإرجاعات ميدانياً (الدفعة 20) وأدلة صوره الخاصة الموقّعة.
  if (path === 'driver/return-pickups') return method === 'GET';
  if (/^driver\/return-pickups\/[^/]+$/.test(path)) return method === 'GET';
  if (/^driver\/return-pickups\/[^/]+\/(accept|reject|on-the-way|arrived|fail|collect|handover)$/.test(path)) {
    return method === 'POST';
  }
  if (/^driver\/return-pickups\/[^/]+\/evidence\/upload-intent$/.test(path)) {
    return method === 'POST';
  }
  if (/^after-sales-evidence\/upload\/[^/]+$/.test(path)) return method === 'PUT';
  if (/^after-sales-evidence\/[^/]+\/content$/.test(path)) return method === 'GET';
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
function out(body: unknown, status: number) {
  return NextResponse.json(guardDriverPrivacy(body), { status });
}
/** صور أدلة موقّعة تمر ثنائياً كما هي؛ غيرها JSON بدفاع الخصوصية. */
async function outResponse(r: Response) {
  const ct = r.headers.get('content-type') ?? '';
  // تنزيل تصدير بيانات (الدفعة 23) يمر كما هو بلا تخزين مؤقت.
  if (r.ok && r.headers.get('content-disposition')) {
    return new NextResponse(await r.arrayBuffer(), {
      status: r.status,
      headers: {
        'content-type': ct,
        'content-disposition': r.headers.get('content-disposition') ?? 'attachment',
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
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    });
  }
  return out(await jsonOf(r), r.status);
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
const driverOnly = () =>
  clearTokens(
    out(
      { code: 'DRIVER_ONLY', messageAr: 'هذه الواجهة للسائقين فقط، وهذا الرقم ليس حساب سائق' },
      403,
    ),
  );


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
  if (!isSafePathParts(parts)) return out({ messageAr: 'مسار غير مسموح' },404);
  if (isCrossSiteMutation(req))
    return out({ code: 'CSRF_BLOCKED', messageAr: 'طلب من موقع آخر مرفوض' },403);
  const capped = await readBodyCapped(req);
  if (capped.tooLarge)
    return out({ code: 'PAYLOAD_TOO_LARGE', messageAr: 'حجم الطلب يتجاوز الحد المسموح' },413);
  const bodyBuffer = capped.buffer;
  const bodyText = bodyBuffer ? new TextDecoder().decode(bodyBuffer) : undefined;
  const reqContentType = req.headers.get('content-type');
  const idempotencyKey = req.headers.get('idempotency-key');
  try {
    if (path === 'auth/otp/request' && req.method === 'POST') {
      const r = await callApi(path, { method: 'POST', headers: clientHeaders(req), body: bodyText });
      return out(await jsonOf(r), r.status);
    }
    if (path === 'auth/otp/verify' && req.method === 'POST') {
      const r = await callApi(path, { method: 'POST', headers: clientHeaders(req), body: bodyText });
      const b = await jsonOf(r);
      if (!r.ok) return out(b, r.status);
      const d = b.data;
      if (d?.user?.role !== 'driver') {
        if (d?.tokens) await revokeSession(d.tokens);
        return driverOnly();
      }
      return setTokens(out({ data: { user: d.user } }, 200), d.tokens);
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
      return clearTokens(out({ data: { loggedOut: true } }, 200));
    }
    if (!isAllowed(path, req.method)) {
      return out({ messageAr: 'مسار غير مسموح في واجهة السائق' }, 404);
    }
    // أدلة موقّعة: الرابط القصير هو الاعتماد، بلا جلسة.
    if (path.startsWith('after-sales-evidence/') && req.method === 'GET') {
      return outResponse(await callApi(path + search));
    }
    if (path.startsWith('after-sales-evidence/upload/') && req.method === 'PUT') {
      const r = await callApi(path, {
        method: 'PUT', body: bodyBuffer,
        headers: { ...(reqContentType ? { 'content-type': reqContentType } : {}) },
      });
      return out(await jsonOf(r), r.status);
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
      if (t && t.user?.role === 'driver') {
        r = await attempt(t.accessToken);
        const res = await outResponse(r);
        return r.status !== 401 ? setTokens(res, t) : clearTokens(res);
      }
      if (t) {
        await revokeSession(t);
        return driverOnly();
      }
      return clearTokens(
        out({ code: 'SESSION_EXPIRED', messageAr: 'انتهت الجلسة، سجّل الدخول من جديد' }, 401),
      );
    }
    return outResponse(r);
  } catch {
    return out(
      {
        code: 'API_UNREACHABLE',
        messageAr: 'تعذّر الوصول إلى خادم المتجر، تأكد أنه يعمل ثم حاول مرة أخرى',
      },
      502,
    );
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle; // الدفعة 138: حذف المؤرشفة
