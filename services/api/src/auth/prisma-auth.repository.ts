import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  AuthRepository,
  CreateOtpResult,
  RotateRefreshResult,
  VerifyOtpResult,
} from './auth.repository';
import {
  AuthAuditEntry,
  OtpChallenge,
  RefreshSession,
  Role,
  User,
} from './auth.types';
import { secretsEqual } from './jwt';
import { maskPhone, revokeSessionFamilies } from './security-shared';
import { StaffRole, StaffStatus } from './permissions';

/**
 * الهوية في PostgreSQL عبر Prisma بنفس عقد API (DB-7: المسار الوحيد).
 *
 * الذرية:
 * - طلب OTP: قفل استشاري بمعاملة على الرقم، ففحص التهدئة وحد الساعة
 *   والإدراج لا يتسابق بين طلبين متزامنين.
 * - التحقق من OTP: نفس القفل، فالمحاولة تُحسب مرة والاستهلاك مرة.
 * - تدوير Refresh: تحديث شرطي `WHERE revoked_at IS NULL AND
 *   expires_at > now` وإدراج الجلسة البديلة بمعاملة واحدة؛ الخاسر في
 *   سباق التدوير يرى الإبطال فيُعامل كإعادة استخدام ويُبطل كل الجلسات.
 * الرموز بصمات HMAC فقط في القاعدة، وإبطال رمز الوصول صفوف دائمة.
 */

type UserRow = Prisma.UserGetPayload<Record<string, never>>;
type OtpRow = Prisma.OtpChallengeGetPayload<Record<string, never>>;
type SessionRow = Prisma.RefreshSessionGetPayload<Record<string, never>>;
type AuditRow = Prisma.AuthAuditLogGetPayload<Record<string, never>>;

function toUser(row: UserRow): User {
  return {
    id: row.id,
    phone: row.phone,
    ...(row.nameAr ? { nameAr: row.nameAr } : {}),
    role: row.role as Role,
    ...(row.sellerId ? { sellerId: row.sellerId } : {}),
    ...(row.adminRole ? { adminRole: row.adminRole as StaffRole } : {}),
    ...(row.adminStatus ? { adminStatus: row.adminStatus as StaffStatus } : {}),
    accountStatus: row.accountStatus as User['accountStatus'],
    isDemo: row.isDemo,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toChallenge(row: OtpRow): OtpChallenge {
  return {
    id: row.id,
    phone: row.phone,
    codeHash: row.codeHash,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    createdAtMs: row.createdAt.getTime(),
    expiresAtMs: row.expiresAt.getTime(),
    ...(row.consumedAt ? { consumedAtMs: row.consumedAt.getTime() } : {}),
  };
}

function toSession(row: SessionRow): RefreshSession {
  return {
    id: row.id,
    userId: row.userId,
    familyId: row.familyId,
    tokenHash: row.tokenHash,
    ...(row.deviceType ? { deviceType: row.deviceType } : {}),
    ...(row.browser ? { browser: row.browser } : {}),
    ...(row.os ? { os: row.os } : {}),
    ...(row.ipPrefix ? { ipPrefix: row.ipPrefix } : {}),
    ...(row.deviceKey ? { deviceKey: row.deviceKey } : {}),
    ...(row.accessJti ? { accessJti: row.accessJti } : {}),
    ...(row.accessExpiresAt
      ? { accessExpiresAtMs: row.accessExpiresAt.getTime() }
      : {}),
    createdAtMs: row.createdAt.getTime(),
    lastSeenAtMs: row.lastSeenAt.getTime(),
    expiresAtMs: row.expiresAt.getTime(),
    absoluteExpiresAtMs: row.absoluteExpiresAt.getTime(),
    ...(row.revokedAt ? { revokedAtMs: row.revokedAt.getTime() } : {}),
    ...(row.revokeReason ? { revokeReason: row.revokeReason } : {}),
  };
}

function toAudit(row: AuditRow): AuthAuditEntry {
  return {
    action: row.action as AuthAuditEntry['action'],
    ...(row.phone ? { phone: row.phone } : {}),
    ...(row.userId ? { userId: row.userId } : {}),
    ...(row.role ? { role: row.role as Role } : {}),
    at: row.at.toISOString(),
  };
}

@Injectable()
export class PrismaAuthRepository implements AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findUserByPhone(phone: string): Promise<User | undefined> {
    const row = await this.prisma.user.findUnique({ where: { phone } });
    return row ? toUser(row) : undefined;
  }

  async findUserById(id: string): Promise<User | undefined> {
    const row = await this.prisma.user.findUnique({ where: { id } });
    return row ? toUser(row) : undefined;
  }

  async listUsersByRole(role: Role): Promise<User[]> {
    const rows = await this.prisma.user.findMany({
      where: { role },
      orderBy: [{ createdAt: 'asc' }, { phone: 'asc' }],
    });
    return rows.map(toUser);
  }

  async saveUser(user: User): Promise<User> {
    const data = {
      phone: user.phone,
      nameAr: user.nameAr ?? null,
      role: user.role,
      sellerId: user.sellerId ?? null,
      adminRole: user.adminRole ?? null,
      adminStatus: user.adminStatus ?? null,
      isDemo: user.isDemo,
      createdAt: new Date(user.createdAt),
      updatedAt: new Date(user.updatedAt),
    };
    const row = await this.prisma.user.upsert({
      where: { id: user.id },
      create: { id: user.id, ...data },
      update: data,
    });
    return toUser(row);
  }

  async saveOtpChallenge(challenge: OtpChallenge): Promise<OtpChallenge> {
    const data = {
      phone: challenge.phone,
      codeHash: challenge.codeHash,
      attempts: challenge.attempts,
      maxAttempts: challenge.maxAttempts,
      createdAt: new Date(challenge.createdAtMs),
      expiresAt: new Date(challenge.expiresAtMs),
      consumedAt: challenge.consumedAtMs
        ? new Date(challenge.consumedAtMs)
        : null,
    };
    const row = await this.prisma.otpChallenge.upsert({
      where: { id: challenge.id },
      create: { id: challenge.id, ...data },
      update: data,
    });
    return toChallenge(row);
  }

  async findLatestOtpChallenge(
    phone: string,
  ): Promise<OtpChallenge | undefined> {
    const row = await this.prisma.otpChallenge.findFirst({
      where: { phone, consumedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return row ? toChallenge(row) : undefined;
  }

  async countOtpChallengesSince(
    phone: string,
    sinceMs: number,
  ): Promise<number> {
    return this.prisma.otpChallenge.count({
      where: { phone, createdAt: { gte: new Date(sinceMs) } },
    });
  }

  async saveRefreshSession(session: RefreshSession): Promise<RefreshSession> {
    const data = {
      userId: session.userId,
      familyId: session.familyId,
      tokenHash: session.tokenHash,
      deviceType: session.deviceType ?? null,
      browser: session.browser ?? null,
      os: session.os ?? null,
      ipPrefix: session.ipPrefix ?? null,
      deviceKey: session.deviceKey ?? null,
      accessJti: session.accessJti ?? null,
      accessExpiresAt: session.accessExpiresAtMs
        ? new Date(session.accessExpiresAtMs)
        : null,
      createdAt: new Date(session.createdAtMs),
      lastSeenAt: new Date(session.lastSeenAtMs),
      expiresAt: new Date(session.expiresAtMs),
      absoluteExpiresAt: new Date(session.absoluteExpiresAtMs),
      revokedAt: session.revokedAtMs ? new Date(session.revokedAtMs) : null,
      revokeReason: session.revokeReason ?? null,
    };
    const row = await this.prisma.refreshSession.upsert({
      where: { id: session.id },
      create: { id: session.id, ...data },
      update: data,
    });
    return toSession(row);
  }

  async findRefreshSessionByHash(
    tokenHash: string,
  ): Promise<RefreshSession | undefined> {
    const row = await this.prisma.refreshSession.findUnique({
      where: { tokenHash },
    });
    return row ? toSession(row) : undefined;
  }

  async revokeAllRefreshSessions(
    userId: string,
    atMs: number,
    reason: string,
  ): Promise<void> {
    await this.prisma.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(atMs), revokeReason: reason },
    });
  }

  async appendAudit(entry: AuthAuditEntry): Promise<void> {
    await this.prisma.authAuditLog.create({
      data: {
        id: randomUUID(),
        action: entry.action,
        // الدفعة 23: التدقيق بهاتف مقنّع فقط، لا كامل أبداً.
        phone: entry.phone ? maskPhone(entry.phone) : null,
        userId: entry.userId ?? null,
        role: entry.role ?? null,
        at: new Date(entry.at),
      },
    });
  }

  async listAudit(): Promise<AuthAuditEntry[]> {
    const rows = await this.prisma.authAuditLog.findMany({
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toAudit);
  }

  async createOtpChallengeIfAllowed(
    challenge: OtpChallenge,
    cooldownMs: number,
    maxSendsPerHour: number,
    nowMs: number,
  ): Promise<CreateOtpResult> {
    return this.prisma.$transaction(async (tx) => {
      // قفل على الرقم داخل المعاملة: طلبان متزامنان لا يتجاوزان التهدئة معاً.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`otp:${challenge.phone}`}))`;
      const latest = await tx.otpChallenge.findFirst({
        where: { phone: challenge.phone, purpose: 'login', consumedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (latest && nowMs - latest.createdAt.getTime() < cooldownMs) {
        return {
          status: 'cooldown' as const,
          waitSeconds: Math.ceil(
            (cooldownMs - (nowMs - latest.createdAt.getTime())) / 1000,
          ),
        };
      }
      const sends = await tx.otpChallenge.count({
        where: {
          phone: challenge.phone,
          purpose: 'login',
          createdAt: { gte: new Date(nowMs - 60 * 60 * 1000) },
        },
      });
      if (sends >= maxSendsPerHour) return { status: 'limit' as const };
      await tx.otpChallenge.create({
        data: {
          id: challenge.id,
          phone: challenge.phone,
          codeHash: challenge.codeHash,
          attempts: challenge.attempts,
          maxAttempts: challenge.maxAttempts,
          createdAt: new Date(challenge.createdAtMs),
          expiresAt: new Date(challenge.expiresAtMs),
        },
      });
      return { status: 'created' as const };
    });
  }

  async verifyOtpChallenge(
    phone: string,
    givenHash: string,
    nowMs: number,
    purpose = 'login',
    requestId?: string,
  ): Promise<VerifyOtpResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`otp:${phone}:${purpose}`}))`;
      const challenge = await tx.otpChallenge.findFirst({
        where: {
          phone, purpose, consumedAt: null,
          ...(requestId ? { requestId } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (!challenge) return { status: 'not_found' as const };
      if (challenge.expiresAt.getTime() <= nowMs) {
        return { status: 'expired' as const };
      }
      if (challenge.attempts >= challenge.maxAttempts) {
        return { status: 'locked' as const };
      }
      if (!secretsEqual(givenHash, challenge.codeHash)) {
        // زيادة شرطية: لا تتجاوز المحاولات الحد مهما تزامن الخطأ.
        const updated = await tx.otpChallenge.updateMany({
          where: {
            id: challenge.id,
            consumedAt: null,
            attempts: { lt: challenge.maxAttempts },
          },
          data: { attempts: { increment: 1 } },
        });
        const attempts =
          updated.count === 1 ? challenge.attempts + 1 : challenge.maxAttempts;
        return {
          status: 'invalid' as const,
          lockedNow: attempts >= challenge.maxAttempts,
        };
      }
      const consumed = await tx.otpChallenge.updateMany({
        where: {
          id: challenge.id,
          consumedAt: null,
          attempts: { lt: challenge.maxAttempts },
          expiresAt: { gt: new Date(nowMs) },
        },
        data: { consumedAt: new Date(nowMs) },
      });
      if (consumed.count !== 1) return { status: 'locked' as const };
      return { status: 'consumed' as const };
    });
  }

  async createUserIfAbsent(
    user: User,
  ): Promise<{ user: User; created: boolean }> {
    try {
      const row = await this.prisma.user.create({
        data: {
          id: user.id,
          phone: user.phone,
          nameAr: user.nameAr ?? null,
          role: user.role,
          sellerId: user.sellerId ?? null,
          isDemo: user.isDemo,
          createdAt: new Date(user.createdAt),
          updatedAt: new Date(user.updatedAt),
        },
      });
      return { user: toUser(row), created: true };
    } catch (error) {
      // سباق تسجيل بنفس الرقم: قيد phone الفريد يحسم، ونرجع الموجود.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.findUserByPhone(user.phone);
        if (existing) return { user: existing, created: false };
      }
      throw error;
    }
  }

  async rotateRefreshSession(
    presentedHash: string,
    replacement: RefreshSession,
    nowMs: number,
  ): Promise<RotateRefreshResult> {
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.refreshSession.findUnique({
        where: { tokenHash: presentedHash },
      });
      if (!session) return { status: 'invalid' as const };
      const now = new Date(nowMs);
      if (session.revokedAt) {
        // الدفعة 23: إعادة استخدام رمز قديم تُبطل عائلة الجلسة كلها
        // (لا كل جلسات المستخدم) — سرقة محتملة لهذه العائلة تحديداً.
        if (session.revokeReason !== 'reuse_detected') {
          await revokeSessionFamilies(tx, {
            userId: session.userId,
            onlyFamilyId: session.familyId,
            reason: 'reuse_detected',
            now,
          });
        }
        return {
          status: 'reuse' as const,
          userId: session.userId,
          familyId: session.familyId,
        };
      }
      if (session.absoluteExpiresAt.getTime() <= nowMs) {
        await revokeSessionFamilies(tx, {
          userId: session.userId,
          onlyFamilyId: session.familyId,
          reason: 'absolute_expired',
          now,
        });
        return {
          status: 'expired' as const,
          userId: session.userId,
          familyId: session.familyId,
          reason: 'absolute_expired' as const,
        };
      }
      if (session.expiresAt.getTime() <= nowMs) {
        await revokeSessionFamilies(tx, {
          userId: session.userId,
          onlyFamilyId: session.familyId,
          reason: 'idle_expired',
          now,
        });
        return {
          status: 'expired' as const,
          userId: session.userId,
          familyId: session.familyId,
          reason: 'idle_expired' as const,
        };
      }
      // تحديث شرطي ذري: تدوير واحد فقط ينجح عند التزامن.
      const rotated = await tx.refreshSession.updateMany({
        where: {
          id: session.id,
          revokedAt: null,
          expiresAt: { gt: now },
          absoluteExpiresAt: { gt: now },
        },
        data: { revokedAt: now, revokeReason: 'rotation' },
      });
      if (rotated.count !== 1) {
        await revokeSessionFamilies(tx, {
          userId: session.userId,
          onlyFamilyId: session.familyId,
          reason: 'reuse_detected',
          now,
        });
        return {
          status: 'reuse' as const,
          userId: session.userId,
          familyId: session.familyId,
        };
      }
      // البديلة في العائلة نفسها: خمول منزلق لا يتجاوز المطلق أبداً،
      // ووصف الجهاز من الطلب الحالي إن وُجد وإلا وصف العائلة الأصلي.
      const idleExpiry = Math.min(
        replacement.expiresAtMs,
        session.absoluteExpiresAt.getTime(),
      );
      await tx.refreshSession.create({
        data: {
          id: replacement.id,
          userId: session.userId,
          familyId: session.familyId,
          tokenHash: replacement.tokenHash,
          deviceType: replacement.deviceType ?? session.deviceType,
          browser: replacement.browser ?? session.browser,
          os: replacement.os ?? session.os,
          ipPrefix: replacement.ipPrefix ?? session.ipPrefix,
          deviceKey: replacement.deviceKey ?? session.deviceKey,
          accessJti: replacement.accessJti ?? null,
          accessExpiresAt: replacement.accessExpiresAtMs
            ? new Date(replacement.accessExpiresAtMs)
            : null,
          createdAt: new Date(replacement.createdAtMs),
          lastSeenAt: now,
          expiresAt: new Date(idleExpiry),
          absoluteExpiresAt: session.absoluteExpiresAt,
        },
      });
      return {
        status: 'rotated' as const,
        userId: session.userId,
        familyId: session.familyId,
      };
    });
  }

  async revokeRefreshSessionIfOwned(
    tokenHash: string,
    userId: string,
    atMs: number,
    reason: string,
  ): Promise<boolean> {
    const updated = await this.prisma.refreshSession.updateMany({
      where: { tokenHash, userId, revokedAt: null },
      data: { revokedAt: new Date(atMs), revokeReason: reason },
    });
    return updated.count === 1;
  }

  async revokeAccessToken(input: {
    jti: string;
    userId: string;
    expiresAtMs: number;
    reason: string;
    nowMs: number;
  }): Promise<void> {
    // تنظيف منتهي الصلاحية لنفس المستخدم حتى لا ينمو الجدول بلا حد.
    await this.prisma.revokedAccessToken.deleteMany({
      where: { userId: input.userId, expiresAt: { lte: new Date(input.nowMs) } },
    });
    await this.prisma.revokedAccessToken.upsert({
      where: { jti: input.jti },
      create: {
        jti: input.jti,
        userId: input.userId,
        reason: input.reason,
        expiresAt: new Date(input.expiresAtMs),
        revokedAt: new Date(input.nowMs),
      },
      update: {},
    });
  }

  async isAccessTokenRevoked(jti: string, nowMs: number): Promise<boolean> {
    const row = await this.prisma.revokedAccessToken.findUnique({
      where: { jti },
      select: { expiresAt: true },
    });
    return !!row && row.expiresAt.getTime() > nowMs;
  }
}
