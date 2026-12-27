import { randomUUID } from 'node:crypto';

/**
 * الدفعة 26: سجلات منظمة منقّاة. لا أسرار ولا رموز ولا بيانات
 * حساسة في أي سجل تشغيل: المفاتيح الحساسة تُحجب، والقيم الشبيهة
 * برموز/روابط اتصال/هواتف تُقنّع، والنص الطويل يُقصّ. سجل
 * التشغيل منفصل عن التدقيق الإداري/المالي (جداول تدقيق قائمة).
 */

const SENSITIVE_KEY =
  /(secret|token|password|passwd|authorization|cookie|api[_-]?key|otp|code_hash|cipher|refresh|access_token|database_url|direct_url|connection)/i;
const PHONE_RE = /(\+?967|0)?7\d{8}/g;
const URL_CRED_RE = /(postgres(?:ql)?|redis|mysql):\/\/[^\s"']+/gi;
const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._-]+/gi;
const HEX_SECRET_RE = /\b[0-9a-f]{48,}\b/gi;
// الدفعة 63: رابط مشاركة قائمة محفوظة الخام لا يظهر في أي سجل.
const SHARE_LINK_TOKEN_RE = /\bsl_[A-Za-z0-9_-]{20,}\b/g;
const SHARE_LINK_PATH_RE = /\/(shared-saved-lists|shared-list)\/[^/\s"']+/g;

export function sanitizeText(value: string): string {
  return value
    .replace(SHARE_LINK_PATH_RE, '/$1/[redacted]')
    .replace(SHARE_LINK_TOKEN_RE, '[redacted]')
    .replace(URL_CRED_RE, '[redacted-url]')
    .replace(JWT_RE, '[redacted-token]')
    .replace(BEARER_RE, 'Bearer [redacted]')
    .replace(HEX_SECRET_RE, '[redacted-hex]')
    .replace(PHONE_RE, (m) => `${m.slice(0, 3)}****${m.slice(-2)}`)
    .slice(0, 500);
}

export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (typeof value === 'string') return sanitizeText(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((v) => sanitizeValue(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key)
        ? '[redacted]'
        : sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export interface OpsLogEntry {
  at: string;
  level: 'info' | 'warn' | 'error';
  event: string;
  requestId: string | null;
  operationId: string | null;
  message: string;
  meta: Record<string, unknown>;
}

const RING_MAX = 1000;
const ring: OpsLogEntry[] = [];

/** مقاييس عملية محلية (تُصفَّر عند إعادة التشغيل وتُوسم كذلك). */
export const processMetrics = {
  startedAt: new Date(),
  requestsTotal: 0,
  byStatusClass: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 } as Record<string, number>,
  durationMsTotal: 0,
  durationMsMax: 0,
  serverErrors: [] as { at: number; path: string; status: number }[],
};

export function recordRequest(path: string, status: number, durationMs: number): void {
  processMetrics.requestsTotal++;
  const cls = `${Math.floor(status / 100)}xx`;
  if (cls in processMetrics.byStatusClass) processMetrics.byStatusClass[cls]++;
  processMetrics.durationMsTotal += durationMs;
  processMetrics.durationMsMax = Math.max(processMetrics.durationMsMax, durationMs);
  if (status >= 500) {
    processMetrics.serverErrors.push({ at: Date.now(), path: sanitizeText(path), status });
    const cutoff = Date.now() - 60 * 60_000;
    processMetrics.serverErrors = processMetrics.serverErrors.filter(
      (e) => e.at >= cutoff,
    );
  }
}

export function structuredLog(
  level: OpsLogEntry['level'],
  event: string,
  message: string,
  meta: Record<string, unknown> = {},
  ids: { requestId?: string | null; operationId?: string | null } = {},
): OpsLogEntry {
  const entry: OpsLogEntry = {
    at: new Date().toISOString(),
    level,
    event,
    requestId: ids.requestId ?? null,
    operationId: ids.operationId ?? null,
    message: sanitizeText(message),
    meta: sanitizeValue(meta) as Record<string, unknown>,
  };
  ring.push(entry);
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
  // سطر JSON واحد لكل حدث في stdout — يجمعه مشغّل الخادم لاحقاً؛
  // لا ملف سجل ولا خدمة مراقبة خارجية مدّعاة في هذه الدفعة.
  if (process.env.NODE_ENV !== 'test') {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ service: 'yemen-market-api', ...entry }));
  }
  return entry;
}

export function searchLogs(filter: {
  level?: string;
  event?: string;
  q?: string;
  requestId?: string;
  limit?: number;
}): OpsLogEntry[] {
  const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
  const q = filter.q?.toLowerCase();
  return ring
    .filter((e) => !filter.level || e.level === filter.level)
    .filter((e) => !filter.event || e.event.includes(filter.event))
    .filter((e) => !filter.requestId || e.requestId === filter.requestId)
    .filter(
      (e) =>
        !q ||
        e.message.toLowerCase().includes(q) ||
        e.event.toLowerCase().includes(q),
    )
    .slice(-limit)
    .reverse();
}

export function newOperationId(): string {
  return randomUUID();
}

/** خلية CSV آمنة من حقن الصيغ (نفس قاعدة التصديرات القائمة). */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
