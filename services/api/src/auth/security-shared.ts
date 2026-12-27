import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

/**
 * الدفعة 23: مساعدات أمان مشتركة بين الهوية وأمان الحسابات.
 * وصف جهاز تقريبي آمن فقط (نوع/متصفح/نظام مختصر وبادئة IP مقنّعة)،
 * بلا بصمة حساسة ولا IP كامل ولا رموز في أي عرض أو تدقيق.
 */

export type Tx = Prisma.TransactionClient;

export interface DeviceInfo {
  deviceType: 'mobile' | 'tablet' | 'desktop' | 'unknown';
  browser: string;
  os: string;
  ipPrefix: string | null;
}

/** تحليل User-Agent إلى وصف مختصر فقط؛ لا يُحفظ النص الخام أبداً. */
export function parseDevice(userAgent: unknown, ipPrefix: string | null): DeviceInfo {
  const ua = typeof userAgent === 'string' ? userAgent.slice(0, 512) : '';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Macintosh|Mac OS/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'غير معروف';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/i.test(ua)
      ? 'Opera'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Chrome\/|Chromium\//i.test(ua)
          ? 'Chrome'
          : /Safari\//i.test(ua)
            ? 'Safari'
            : 'متصفح آخر';
  const deviceType = /iPad|Tablet/i.test(ua)
    ? 'tablet'
    : /Mobile|Android|iPhone|iPod/i.test(ua)
      ? 'mobile'
      : ua
        ? 'desktop'
        : 'unknown';
  return { deviceType, browser, os, ipPrefix };
}

/**
 * بادئة IP مقنّعة: IPv4 إلى /24 وIPv6 إلى أول 3 مقاطع.
 * لا يُحفظ أو يُعرض IP كامل في الجلسات أو التدقيق.
 */
export function maskIpPrefix(ip: unknown): string | null {
  if (typeof ip !== 'string') return null;
  const clean = ip.trim().replace(/^::ffff:/i, '');
  const v4 = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (clean.includes(':')) {
    const parts = clean.split(':').filter(Boolean).slice(0, 3);
    return parts.length ? `${parts.join(':')}::/48` : null;
  }
  return null;
}

/** مقبس محلي/خاص (BFF على نفس الجهاز أو شبكة داخلية) وحده يُوثق. */
function isTrustedSocket(remote: string | undefined): boolean {
  if (!remote) return false;
  const clean = remote.trim().toLowerCase().replace(/^::ffff:/, '');
  if (clean === '::1' || clean.startsWith('127.')) return true;
  if (clean.startsWith('10.') || clean.startsWith('192.168.')) return true;
  const m = clean.match(/^172\.(\d{1,3})\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (clean.startsWith('169.254.')) return true;
  // IPv6 خاص/محلي الرابط: fc00::/7 وfe80::/10.
  return /^f[cd][0-9a-f]{2}:/.test(clean) || /^fe[89ab][0-9a-f]:/.test(clean);
}

/**
 * بادئة IP الطلب (الدفعة 33): ترويسة BFF الداخلية المقنّعة أصلاً
 * تُوثق فقط إن جاء الطلب من مقبس محلي/خاص (BFF داخلي)؛ عميل API
 * مباشر من عنوان عام لا يستطيع تزويرها لتجاوز حدود OTP لكل شبكة،
 * فيُستخدم عنوان مقبسه مقنّعاً. حدود الهاتف تبقى الحاسمة أيضاً.
 */
export function requestIpPrefix(req: {
  headers?: Record<string, unknown>;
  socket?: { remoteAddress?: string };
  ip?: string;
}): string | null {
  const forwarded = req.headers?.['x-ym-client-ip-prefix'];
  if (
    isTrustedSocket(req.socket?.remoteAddress) &&
    typeof forwarded === 'string' &&
    forwarded.length <= 45
  ) {
    const masked = maskIpPrefix(forwarded.replace(/\/(24|48)$/, ''));
    if (masked) return masked;
    if (/^[0-9a-fA-F:.]+\/(24|48)$/.test(forwarded)) return forwarded;
  }
  return maskIpPrefix(req.socket?.remoteAddress ?? req.ip);
}

/** هاتف مقنّع للتدقيق والعرض الإداري: +9677•••••01 (آخر رقمين فقط). */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const last2 = digits.slice(-2).padStart(2, '0');
  return `+9677•••••${last2}`;
}

/** إشعار داخلي فوري داخل معاملة الحدث نفسه — لا SMS ولا FCM مدّعى. */
export async function notifyUser(
  tx: Tx,
  input: {
    userId: string;
    role: string;
    type: string;
    titleAr: string;
    titleEn: string;
    dedupeKey: string;
    now: Date;
  },
): Promise<void> {
  await tx.notification.createMany({
    data: [
      {
        id: randomUUID(),
        userId: input.userId,
        role: input.role,
        type: input.type,
        titleAr: input.titleAr,
        titleEn: input.titleEn,
        channel: 'in_app',
        fcmStatus: 'not_configured',
        // الدفعة 24: تنبيه أمان حرج دائماً — لا كتم ولا هدوء ولا ملخص.
        category: 'security',
        priority: 'critical',
        linkPath: '/account/security',
        entityType: 'account',
        deliveryState: 'delivered',
        dedupeKey: input.dedupeKey,
        createdAt: input.now,
      },
    ],
    skipDuplicates: true,
  });
}

/**
 * إبطال عائلات جلسات (كلها أو مستثنى عائلة) مع إبطال آخر رمز وصول
 * معروف لكل عائلة، داخل معاملة المستدعي. يرجع عدد العائلات المبطلَة.
 */
export async function revokeSessionFamilies(
  tx: Tx,
  input: {
    userId: string;
    reason: string;
    now: Date;
    exceptFamilyId?: string;
    onlyFamilyId?: string;
  },
): Promise<number> {
  const active = await tx.refreshSession.findMany({
    where: {
      userId: input.userId,
      revokedAt: null,
      ...(input.onlyFamilyId ? { familyId: input.onlyFamilyId } : {}),
      ...(input.exceptFamilyId
        ? { familyId: { not: input.exceptFamilyId } }
        : {}),
    },
    select: { familyId: true, accessJti: true, accessExpiresAt: true },
  });
  if (active.length === 0) return 0;
  const families = [...new Set(active.map((row) => row.familyId))];
  await tx.refreshSession.updateMany({
    where: {
      userId: input.userId,
      revokedAt: null,
      familyId: { in: families },
    },
    data: { revokedAt: input.now, revokeReason: input.reason },
  });
  const jtis = active.filter(
    (row) => row.accessJti && row.accessExpiresAt && row.accessExpiresAt > input.now,
  );
  if (jtis.length > 0) {
    await tx.revokedAccessToken.createMany({
      data: jtis.map((row) => ({
        jti: row.accessJti as string,
        userId: input.userId,
        reason: input.reason,
        expiresAt: row.accessExpiresAt as Date,
        revokedAt: input.now,
      })),
      skipDuplicates: true,
    });
  }
  return families.length;
}

/** تدقيق أمن حساب ببيانات مقنّعة فقط. */
export async function auditSecurity(
  tx: Tx,
  input: {
    action: string;
    actorUserId?: string | null;
    actorRole?: string | null;
    targetUserId?: string | null;
    reason?: string | null;
    metadata?: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  await tx.accountSecurityAuditLog.create({
    data: {
      id: randomUUID(),
      action: input.action,
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      targetUserId: input.targetUserId ?? null,
      reason: input.reason ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      at: input.now,
    },
  });
}
