import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 27 — تجهيز Web Push مستقلاً عن FCM: بنية اشتراكات وإلغاء
 * اشتراك بفصل أدوار، تفضيلاتها وهدوؤها من مركز الإشعارات القائم
 * (الدفعة 24). بلا مفاتيح VAPID في البيئة الاشتراك مرفوض 503
 * صراحة، وحتى مع المفاتيح لا إرسال مدّعى: sendingEnabled=false
 * حتى تُبنى خدمة إرسال وتُختبر وصولاً فعلياً بقرار صاحب المشروع.
 * نقطة النهاية ومفاتيح الاشتراك لا تُعاد في أي استجابة.
 */
const APP_ROLES = ['store', 'seller', 'driver', 'admin'] as const;

function err(status: HttpStatus, code: string, ar: string, en: string) {
  return bilingualError(status, code, ar, en);
}

@Injectable()
export class WebPushService {
  constructor(private readonly prisma: PrismaService) {}

  private vapidConfigured(): boolean {
    const pub = process.env.VAPID_PUBLIC_KEY?.trim() ?? '';
    const priv = process.env.VAPID_PRIVATE_KEY?.trim() ?? '';
    const subject = process.env.VAPID_SUBJECT?.trim() ?? '';
    // مفتاح عام VAPID ‏65 بايت غير مضغوط بصيغة base64url (~87 حرفاً).
    return /^[A-Za-z0-9_-]{80,120}$/.test(pub) && priv.length >= 20 && subject.length > 0;
  }

  async status(user: AuthPrincipal) {
    const configured = this.vapidConfigured();
    const subscriptions = await this.prisma.webPushSubscription.findMany({
      where: { userId: user.userId },
      orderBy: { seq: 'desc' },
      select: { id: true, appRole: true, createdAt: true, lastSeenAt: true },
    });
    return {
      configured,
      sendingEnabled: false,
      publicKey: configured ? process.env.VAPID_PUBLIC_KEY!.trim() : null,
      messageAr: configured
        ? 'مفاتيح VAPID مضبوطة والاشتراك ممكن، لكن خدمة الإرسال والوصول الفعلي غير مفعّلة ولا مدّعاة بعد'
        : 'إشعارات الويب غير مفعّلة بعد: لا مفاتيح VAPID ولا خدمة إرسال، والإشعارات الحالية داخل التطبيق فقط',
      subscriptions: subscriptions.map((s) => ({
        id: s.id,
        appRole: s.appRole,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
      })),
    };
  }

  async subscribe(user: AuthPrincipal, body: unknown) {
    if (!this.vapidConfigured()) {
      throw err(
        HttpStatus.SERVICE_UNAVAILABLE,
        'WEB_PUSH_NOT_CONFIGURED',
        'إشعارات الويب غير مفعّلة بعد (لا مفاتيح VAPID)، لم يُحفظ اشتراك',
        'Web Push is not configured yet (no VAPID keys)',
      );
    }
    const dto = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const allowed = ['appRole', 'endpoint', 'keys'];
    for (const field of Object.keys(dto)) {
      if (!allowed.includes(field)) {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD', `حقل غير معروف: ${field}`, `Unknown field: ${field}`);
      }
    }
    const appRole = typeof dto.appRole === 'string' ? dto.appRole : '';
    const endpoint = typeof dto.endpoint === 'string' ? dto.endpoint.trim() : '';
    const keys = (dto.keys && typeof dto.keys === 'object' ? dto.keys : {}) as Record<string, unknown>;
    const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
    const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
    let endpointOk = false;
    try {
      endpointOk = new URL(endpoint).protocol === 'https:';
    } catch {
      endpointOk = false;
    }
    if (
      !(APP_ROLES as readonly string[]).includes(appRole) ||
      !endpointOk ||
      endpoint.length > 2048 ||
      !/^[A-Za-z0-9_-]{40,200}$/.test(p256dh) ||
      !/^[A-Za-z0-9_-]{10,100}$/.test(auth)
    ) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_SUBSCRIPTION', 'بيانات اشتراك إشعارات الويب غير صالحة', 'Invalid Web Push subscription');
    }
    const endpointHash = createHash('sha256').update(endpoint).digest('hex');
    const saved = await this.prisma.$transaction(async (tx) => {
      // تبديل حساب على المتصفح نفسه: الاشتراك ينتقل لصاحبه الحالي
      // وحده فلا تصل إشعارات مستخدم سابق إلى جهاز مستخدم جديد.
      await tx.webPushSubscription.deleteMany({
        where: { endpointHash, userId: { not: user.userId } },
      });
      return tx.webPushSubscription.upsert({
        where: { userId_endpointHash: { userId: user.userId, endpointHash } },
        create: {
          id: randomUUID(),
          userId: user.userId,
          appRole,
          endpoint,
          endpointHash,
          p256dh,
          auth,
        },
        update: { appRole, endpoint, p256dh, auth, lastSeenAt: new Date() },
        select: { id: true, appRole: true, createdAt: true },
      });
    });
    return {
      id: saved.id,
      appRole: saved.appRole,
      createdAt: saved.createdAt.toISOString(),
      sendingEnabled: false,
      messageAr: 'حُفظ الاشتراك تجهيزاً فقط؛ الإرسال والوصول الفعلي غير مفعّلين بعد',
    };
  }

  async unsubscribe(user: AuthPrincipal, body: unknown) {
    const dto = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const endpoint = typeof dto.endpoint === 'string' ? dto.endpoint.trim() : '';
    const id = typeof dto.id === 'string' ? dto.id.trim() : '';
    if (!endpoint && !id) {
      throw err(HttpStatus.BAD_REQUEST, 'SUBSCRIPTION_REQUIRED', 'حدّد الاشتراك المراد إلغاؤه', 'Subscription is required');
    }
    const where = endpoint
      ? { userId: user.userId, endpointHash: createHash('sha256').update(endpoint).digest('hex') }
      : { userId: user.userId, id };
    const removed = await this.prisma.webPushSubscription.deleteMany({ where });
    return { removed: removed.count, messageAr: removed.count ? 'أُلغي اشتراك إشعارات الويب لهذا الجهاز' : 'لا اشتراك مطابقاً لحسابك' };
  }
}
