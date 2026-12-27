import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  CONSENT_TYPES,
  ConsentType,
  REQUIRED_CONSENT_TYPES,
  effectiveVersion,
  lockKey,
} from './consent-snapshot';

/**
 * الدفعة 29: موافقات مستخدم (شروط/خصوصية/تسويق) بإصدار وتوقيت
 * وأحداث إلحاقية لا تُعدَّل. المنح على الإصدار الساري فقط،
 * والتكرار المتزامن يرجع الحدث نفسه بلا ازدواج، وإلغاء
 * التسويق وحده مسموح. لا هاتف أو عنوان أو رمز في سجل الموافقة.
 */

function bad(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}

const SOURCES = ['web', 'store', 'seller', 'driver', 'admin'] as const;

@Injectable()
export class ConsentsService {
  constructor(private readonly prisma: PrismaService) {}

  private async policyItem(type: ConsentType) {
    return this.prisma.contentItem.findUnique({ where: { consentType: type } });
  }

  async me(actor: AuthPrincipal) {
    const now = new Date();
    const consents = [];
    for (const type of CONSENT_TYPES) {
      const item = await this.policyItem(type);
      const effective = item ? await effectiveVersion(this.prisma, item.id, now) : null;
      const latest = await this.prisma.userConsentEvent.findFirst({
        where: { userId: actor.userId, consentType: type },
        orderBy: { seq: 'desc' },
      });
      const grantedCurrent = !!effective && latest?.action === 'granted' &&
        latest.contentVersionId === effective.id;
      consents.push({
        type,
        slug: item?.slug ?? type,
        requiredForCheckout: REQUIRED_CONSENT_TYPES.includes(type) && !!effective,
        // مسودة سياسة بلا نشر معتمد: تُصرَّح ولا تُلزم.
        legalReviewPending: !!item && !effective,
        currentVersionId: effective?.id ?? null,
        currentVersion: effective?.version ?? null,
        titleAr: effective?.titleAr ?? null,
        granted: grantedCurrent,
        grantedAt: grantedCurrent ? latest!.createdAt.toISOString() : null,
        lastAction: latest?.action ?? null,
        lastActionAt: latest?.createdAt.toISOString() ?? null,
        lastVersion: latest?.versionNumber ?? null,
      });
    }
    return {
      consents,
      checkoutAllowed: consents.every((c) => !c.requiredForCheckout || c.granted),
    };
  }

  async grant(actor: AuthPrincipal, input: unknown) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw bad('INVALID_CONSENT', 'بيانات الموافقة غير صالحة', 'Invalid consent data');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!['type', 'versionId', 'accepted', 'source', 'idempotencyKey'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const type = dto.type as ConsentType;
    if (!CONSENT_TYPES.includes(type)) {
      throw bad('INVALID_CONSENT_TYPE', 'نوع موافقة غير صالح', 'Invalid consent type');
    }
    if (dto.accepted !== true) {
      throw bad('CONSENT_NOT_ACCEPTED', 'الموافقة تحتاج قبولاً صريحاً', 'Consent requires explicit acceptance');
    }
    const versionId = typeof dto.versionId === 'string' ? dto.versionId : '';
    if (!versionId) throw bad('INVALID_CONSENT', 'إصدار السياسة مطلوب', 'Policy version is required');
    const source = dto.source === undefined ? 'web' : dto.source;
    if (typeof source !== 'string' || !(SOURCES as readonly string[]).includes(source)) {
      throw bad('INVALID_CONSENT', 'مصدر موافقة غير صالح', 'Invalid consent source');
    }
    const idempotencyKey = dto.idempotencyKey === undefined ? undefined : dto.idempotencyKey;
    if (idempotencyKey !== undefined &&
      (typeof idempotencyKey !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(idempotencyKey))) {
      throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم تكرار غير صالح', 'Invalid idempotency key');
    }
    const item = await this.policyItem(type);
    if (!item) {
      throw conflict('POLICY_NOT_PUBLISHED', 'لا سياسة منشورة معتمدة لهذا النوع بعد', 'No approved published policy for this type yet');
    }
    return this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `content:item:${item.id}`);
      await lockKey(tx, `consent:${actor.userId}:${type}`);
      if (idempotencyKey) {
        const prior = await tx.userConsentEvent.findUnique({
          where: { userId_idempotencyKey: { userId: actor.userId, idempotencyKey } },
        });
        if (prior) {
          if (prior.consentType !== type || prior.action !== 'granted' ||
            prior.contentVersionId !== versionId) {
            throw conflict('IDEMPOTENCY_KEY_REUSED', 'مفتاح عدم التكرار مستخدم لطلب مختلف', 'Idempotency key reused for a different request');
          }
          return { ...this.eventView(prior), alreadyGranted: true };
        }
      }
      const effective = await effectiveVersion(tx, item.id, new Date());
      if (!effective) {
        throw conflict('POLICY_NOT_PUBLISHED', 'السياسة مسودة تحتاج مراجعة قانونية ولم تُنشر بعد', 'Policy is a draft pending legal review and is not published yet');
      }
      if (effective.id !== versionId) {
        throw conflict('CONSENT_VERSION_STALE', 'تغيّر إصدار السياسة؛ اقرأ الإصدار الحالي ثم وافق', 'Policy version changed; read the current version and consent again');
      }
      const latest = await tx.userConsentEvent.findFirst({
        where: { userId: actor.userId, consentType: type },
        orderBy: { seq: 'desc' },
      });
      if (latest?.action === 'granted' && latest.contentVersionId === effective.id) {
        return { ...this.eventView(latest), alreadyGranted: true };
      }
      const event = await tx.userConsentEvent.create({
        data: {
          id: randomUUID(),
          userId: actor.userId,
          consentType: type,
          action: 'granted',
          contentVersionId: effective.id,
          versionNumber: effective.version,
          slug: item.slug,
          source,
          idempotencyKey: idempotencyKey ?? null,
        },
      });
      return { ...this.eventView(event), alreadyGranted: false };
    });
  }

  async revokeMarketing(actor: AuthPrincipal, input: unknown) {
    const dto = (typeof input === 'object' && input !== null && !Array.isArray(input))
      ? input as Record<string, unknown> : {};
    for (const key of Object.keys(dto)) {
      if (!['source', 'idempotencyKey'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const source = dto.source === undefined ? 'web' : dto.source;
    if (typeof source !== 'string' || !(SOURCES as readonly string[]).includes(source)) {
      throw bad('INVALID_CONSENT', 'مصدر غير صالح', 'Invalid source');
    }
    const idempotencyKey = dto.idempotencyKey === undefined ? undefined : dto.idempotencyKey;
    if (idempotencyKey !== undefined &&
      (typeof idempotencyKey !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(idempotencyKey))) {
      throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم تكرار غير صالح', 'Invalid idempotency key');
    }
    return this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `consent:${actor.userId}:marketing`);
      if (idempotencyKey) {
        const prior = await tx.userConsentEvent.findUnique({
          where: { userId_idempotencyKey: { userId: actor.userId, idempotencyKey } },
        });
        if (prior) {
          if (prior.consentType !== 'marketing' || prior.action !== 'revoked') {
            throw conflict('IDEMPOTENCY_KEY_REUSED', 'مفتاح عدم التكرار مستخدم لطلب مختلف', 'Idempotency key reused for a different request');
          }
          return { ...this.eventView(prior), alreadyRevoked: true, consented: false };
        }
      }
      const latest = await tx.userConsentEvent.findFirst({
        where: { userId: actor.userId, consentType: 'marketing' },
        orderBy: { seq: 'desc' },
      });
      if (!latest || latest.action === 'revoked') {
        return {
          type: 'marketing', action: 'revoked', consented: false,
          alreadyRevoked: true,
          version: latest?.versionNumber ?? null,
          at: latest?.createdAt.toISOString() ?? null,
        };
      }
      const event = await tx.userConsentEvent.create({
        data: {
          id: randomUUID(),
          userId: actor.userId,
          consentType: 'marketing',
          action: 'revoked',
          contentVersionId: latest.contentVersionId,
          versionNumber: latest.versionNumber,
          slug: latest.slug,
          source,
          idempotencyKey: idempotencyKey ?? null,
        },
      });
      return { ...this.eventView(event), alreadyRevoked: false, consented: false };
    });
  }

  async history(actor: AuthPrincipal) {
    const rows = await this.prisma.userConsentEvent.findMany({
      where: { userId: actor.userId },
      orderBy: { seq: 'desc' },
      take: 100,
    });
    return rows.map((r) => this.eventView(r));
  }

  /** عدّادات إدارة فقط بلا معرّفات مستخدمين أو بيانات حساسة. */
  async summary() {
    const rows = await this.prisma.$queryRaw<
      { consent_type: string; action: string; users: bigint }[]
    >`
      SELECT consent_type, action, COUNT(*)::bigint AS users FROM (
        SELECT DISTINCT ON (user_id, consent_type) user_id, consent_type, action
        FROM user_consent_events ORDER BY user_id, consent_type, seq DESC
      ) latest GROUP BY consent_type, action`;
    const byType: Record<string, { grantedUsers: number; revokedUsers: number }> = {};
    for (const type of CONSENT_TYPES) byType[type] = { grantedUsers: 0, revokedUsers: 0 };
    for (const row of rows) {
      if (row.action === 'granted') byType[row.consent_type].grantedUsers = Number(row.users);
      else byType[row.consent_type].revokedUsers = Number(row.users);
    }
    return byType;
  }

  private eventView(event: {
    id: string; consentType: string; action: string;
    contentVersionId: string | null; versionNumber: number | null;
    slug: string; source: string; createdAt: Date;
  }) {
    return {
      id: event.id,
      type: event.consentType,
      action: event.action,
      versionId: event.contentVersionId,
      version: event.versionNumber,
      slug: event.slug,
      source: event.source,
      at: event.createdAt.toISOString(),
    };
  }
}
