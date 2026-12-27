import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { bilingualError } from '../common/errors';
import { normalizeYemeniPhone } from '../common/phone';
import { AUTH_REPOSITORY, AuthRepository } from './auth.repository';
import {
  AuthAuditAction,
  AuthPrincipal,
  PublicUser,
  Role,
  ROLES,
  TokenPair,
  User,
  toPublicUser,
} from './auth.types';
import { hashSecret, signAccessToken, verifyAccessToken } from './jwt';
import { StaffRole, permissionsOf } from './permissions';
import { PrismaService } from '../database/prisma.service';
import {
  AttributionResult,
  attributeReferralOnRegistration,
} from '../referrals/referral-ledger';
import {
  DeviceInfo, auditSecurity, maskPhone, notifyUser, parseDevice,
  revokeSessionFamilies,
} from './security-shared';

/** سياق طلب آمن: وصف جهاز تقريبي وبادئة IP مقنّعة فقط. */
export interface AuthRequestContext {
  userAgent?: string;
  ipPrefix?: string | null;
}

/** ساعة قابلة للحقن حتى تُختبر الانتهاءات دون انتظار حقيقي. */
export const AUTH_CLOCK = 'AUTH_CLOCK';
export type AuthClock = () => number;

interface AuthConfig {
  accessSecret: string;
  refreshSecret: string;
  accessTtlSeconds: number;
  refreshTtlMs: number;
  otpExpiryMs: number;
  otpMaxAttempts: number;
  otpResendCooldownMs: number;
  otpMaxSendsPerHour: number;
  /** الدفعة 23: خمول جلسة منزلق وحدود OTP إضافية وقفل متدرج. */
  sessionIdleMs: number;
  otpMaxSendsPerDay: number;
  otpIpMaxRequestsPerHour: number;
  otpIpMaxVerifyFailsPerHour: number;
  otpLockoutFailThreshold: number;
  otpLockoutBaseMinutes: number;
  otpLockoutMaxMinutes: number;
  /** كشف رمز OTP في الاستجابة للتطوير المحلي فقط؛ مستحيل في الإنتاج. */
  devOtpExpose: boolean;
  isProduction: boolean;
}

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function loadConfig(): AuthConfig {
  const isProduction = process.env.NODE_ENV === 'production';
  const accessSecret = process.env.JWT_ACCESS_SECRET ?? 'dev-only-access-secret-change-me';
  const refreshSecret = process.env.JWT_REFRESH_SECRET ?? 'dev-only-refresh-secret-change-me';
  if (isProduction) {
    // في الإنتاج لا أسرار افتراضية ولا ضعيفة: التوقف أوضح من ثغرة صامتة.
    for (const [name, secret] of [
      ['JWT_ACCESS_SECRET', accessSecret],
      ['JWT_REFRESH_SECRET', refreshSecret],
    ] as const) {
      if (secret.length < 32 || secret.includes('change-me') || secret.startsWith('dev-only')) {
        throw new Error(`${name} must be a strong secret of at least 32 characters in production`);
      }
    }
  }
  return {
    accessSecret,
    refreshSecret,
    accessTtlSeconds: envInt('JWT_ACCESS_TTL_MINUTES', 15) * 60,
    refreshTtlMs: envInt('JWT_REFRESH_TTL_DAYS', 30) * 24 * 60 * 60 * 1000,
    otpExpiryMs: envInt('OTP_EXPIRY_MINUTES', 5) * 60 * 1000,
    otpMaxAttempts: envInt('OTP_MAX_ATTEMPTS', 5),
    otpResendCooldownMs: envInt('OTP_RESEND_COOLDOWN_SECONDS', 60) * 1000,
    otpMaxSendsPerHour: envInt('OTP_MAX_SENDS_PER_HOUR', 5),
    sessionIdleMs: envInt('SESSION_IDLE_TTL_DAYS', 7) * 24 * 60 * 60 * 1000,
    otpMaxSendsPerDay: envInt('OTP_MAX_SENDS_PER_DAY', 20),
    otpIpMaxRequestsPerHour: envInt('OTP_IP_MAX_REQUESTS_PER_HOUR', 30),
    otpIpMaxVerifyFailsPerHour: envInt('OTP_IP_MAX_VERIFY_FAILS_PER_HOUR', 60),
    otpLockoutFailThreshold: envInt('OTP_LOCKOUT_FAIL_THRESHOLD', 10),
    otpLockoutBaseMinutes: envInt('OTP_LOCKOUT_BASE_MINUTES', 5),
    otpLockoutMaxMinutes: envInt('OTP_LOCKOUT_MAX_MINUTES', 240),
    devOtpExpose: !isProduction && process.env.AUTH_DEV_OTP_EXPOSE === 'true',
    isProduction,
  };
}

function badRequest(code: string, messageAr: string, messageEn: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, messageAr, messageEn);
}

function unauthorized(code: string, messageAr: string, messageEn: string) {
  return bilingualError(HttpStatus.UNAUTHORIZED, code, messageAr, messageEn);
}

@Injectable()
export class AuthService {
  private readonly config: AuthConfig;

  constructor(
    @Inject(AUTH_REPOSITORY) private readonly repository: AuthRepository,
    @Inject(AUTH_CLOCK) private readonly clock: AuthClock,
    private readonly prisma: PrismaService,
  ) {
    this.config = loadConfig();
  }

  /**
   * طلب رمز تحقق برقم هاتف يمني.
   * صدق التجربة: لا إرسال SMS حقيقي بعد؛ الرمز يُولَّد ويُخزَّن ببصمته،
   * ويظهر في الاستجابة فقط عند AUTH_DEV_OTP_EXPOSE=true خارج الإنتاج،
   * موسوماً devOtp. الربط الحقيقي بمزوّد SMS يأتي خلف Adapter لاحقاً.
   */
  async requestOtp(input: unknown, ctx: AuthRequestContext = {}): Promise<{
    phone: string;
    expiresInSeconds: number;
    resendAfterSeconds: number;
    isDemoOtp: true;
    devOtp?: string;
  }> {
    const dto = this.asObject(input);
    const phone = normalizeYemeniPhone(dto.phone);
    if (!phone) {
      throw badRequest('INVALID_PHONE', 'رقم الهاتف اليمني غير صالح', 'Invalid Yemeni phone number');
    }
    const now = this.clock();
    // الدفعة 23: قفل متدرج وحدود هاتف/يوم وبادئة IP قبل الإنشاء،
    // برسالة موحدة لا تكشف وجود حساب أو صحة رقم.
    await this.assertNotLockedOut(phone, now);
    await this.assertOtpRequestLimits(phone, ctx.ipPrefix ?? null, now);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    // إنشاء ذري: التهدئة وحد الساعة يُفحصان ويُدرج التحدي بلا سباق
    // بين طلبين متزامنين (قفل استشاري في PostgreSQL).
    const created = await this.repository.createOtpChallengeIfAllowed(
      {
        id: randomUUID(),
        phone,
        codeHash: hashSecret(`${phone}:${code}`, this.config.refreshSecret),
        attempts: 0,
        maxAttempts: this.config.otpMaxAttempts,
        createdAtMs: now,
        expiresAtMs: now + this.config.otpExpiryMs,
      },
      this.config.otpResendCooldownMs,
      this.config.otpMaxSendsPerHour,
      now,
    );
    if (created.status === 'cooldown' || created.status === 'limit') {
      await this.audit('otp_rate_limited', { phone });
      throw this.rateLimited(
        created.status === 'cooldown' ? created.waitSeconds : undefined,
      );
    }
    await this.recordRateEvent('otp_request', phone, ctx.ipPrefix ?? null, now);
    await this.audit('otp_requested', { phone });

    return {
      phone,
      expiresInSeconds: Math.round(this.config.otpExpiryMs / 1000),
      resendAfterSeconds: Math.round(this.config.otpResendCooldownMs / 1000),
      isDemoOtp: true,
      ...(this.config.devOtpExpose ? { devOtp: code } : {}),
    };
  }

  /** التحقق من الرمز: نجاحه يسجّل مستخدماً جديداً كعميل أو يدخل الموجود بدوره. */
  async verifyOtp(
    input: unknown,
    ctx: AuthRequestContext = {},
  ): Promise<{
    user: PublicUser; tokens: TokenPair; isNewUser: boolean;
    referral?: AttributionResult;
  }> {
    const dto = this.asObject(input);
    const phone = normalizeYemeniPhone(dto.phone);
    if (!phone) {
      throw badRequest('INVALID_PHONE', 'رقم الهاتف اليمني غير صالح', 'Invalid Yemeni phone number');
    }
    const code = typeof dto.code === 'string' ? dto.code.trim() : '';
    if (!/^\d{6}$/.test(code)) {
      throw badRequest('INVALID_OTP_FORMAT', 'رمز التحقق يجب أن يكون 6 أرقام', 'Verification code must be 6 digits');
    }
    const now = this.clock();
    // الدفعة 23: قفل متدرج وحد فشل بادئة IP قبل التحقق.
    await this.assertNotLockedOut(phone, now);
    await this.assertIpVerifyLimit(ctx.ipPrefix ?? null, now);
    // تحقق ذري: المحاولة تُحسب مرة واحدة والاستهلاك مرة واحدة مهما
    // تزامنت الطلبات، فلا قفل يُتجاوز ولا رمز يُستخدم مرتين.
    const outcome = await this.repository.verifyOtpChallenge(
      phone,
      hashSecret(`${phone}:${code}`, this.config.refreshSecret),
      now,
    );
    // رسالة موحدة لكل فشل تحقق: لا تكشف وجود حساب ولا سبباً دقيقاً.
    if (outcome.status === 'locked' || (outcome.status === 'invalid' && outcome.lockedNow)) {
      await this.recordVerifyFail(phone, ctx.ipPrefix ?? null, now);
      await this.audit('otp_locked', { phone });
      throw this.rateLimited();
    }
    if (outcome.status !== 'consumed') {
      await this.recordVerifyFail(phone, ctx.ipPrefix ?? null, now);
      await this.audit('otp_failed', { phone });
      throw unauthorized(
        'OTP_INVALID',
        'رمز التحقق غير صحيح أو منتهٍ، اطلب رمزاً جديداً',
        'Verification code is invalid or expired, request a new one',
      );
    }
    await this.recordVerifyOk(phone, ctx.ipPrefix ?? null, now);

    let user = await this.repository.findUserByPhone(phone);
    let isNewUser = false;
    // الدفعة 18: دعوة موظف معلقة لهذا الرقم تُفعَّل عند أول دخول
    // OTP ناجح (تجريبي موسوم، لا SMS مدّعى): حساب جديد يولد إدارة
    // بدور الدعوة، وحساب عميل قائم يُرقّى، وبائع/سائق لا يُمسّ.
    const invitation = await this.prisma.adminInvitation.findFirst({
      where: { phone, status: 'pending', expiresAt: { gt: new Date(now) } },
      orderBy: { createdAt: 'desc' },
    });
    if (invitation && (!user || user.role === 'customer')) {
      user = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'staff-invite:' + phone}))`;
        const fresh = await tx.adminInvitation.findUnique({ where: { id: invitation.id } });
        const existing = await tx.user.findUnique({ where: { phone } });
        const toUser = (row: typeof existing) => row ? {
          id: row.id, phone: row.phone,
          ...(row.nameAr ? { nameAr: row.nameAr } : {}),
          role: row.role as Role,
          ...(row.sellerId ? { sellerId: row.sellerId } : {}),
          ...(row.adminRole ? { adminRole: row.adminRole as StaffRole } : {}),
          ...(row.adminStatus ? { adminStatus: row.adminStatus as 'active' | 'suspended' } : {}),
          isDemo: row.isDemo,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        } : undefined;
        if (!fresh || fresh.status !== 'pending' || fresh.expiresAt.getTime() <= now) {
          return toUser(existing);
        }
        if (existing && existing.role !== 'customer') {
          return toUser(existing);
        }
        const nameAr =
          fresh.nameAr ??
          (typeof dto.nameAr === 'string' && dto.nameAr.trim()
            ? dto.nameAr.trim().slice(0, 100)
            : existing?.nameAr ?? undefined);
        const staffUser = existing
          ? await tx.user.update({
              where: { id: existing.id },
              data: {
                role: 'admin', sellerId: null,
                adminRole: fresh.staffRole, adminStatus: 'active',
                nameAr: nameAr ?? null,
              },
            })
          : await tx.user.create({
              data: {
                id: randomUUID(), phone, nameAr: nameAr ?? null,
                role: 'admin', adminRole: fresh.staffRole,
                adminStatus: 'active', isDemo: false,
              },
            });
        await tx.adminInvitation.update({
          where: { id: fresh.id },
          data: {
            status: 'accepted', acceptedAt: new Date(now),
            acceptedByUserId: staffUser.id,
          },
        });
        await tx.adminStaffAuditLog.create({
          data: {
            id: randomUUID(), action: 'staff_invitation_accepted',
            actorUserId: staffUser.id, targetUserId: staffUser.id,
            targetPhone: phone, toRole: fresh.staffRole,
            toStatus: 'active',
            reason: 'تفعيل دعوة موظف عند أول دخول OTP تجريبي موسوم',
            metadata: { invitationId: fresh.id, invitedByUserId: fresh.invitedByUserId },
            at: new Date(now),
          },
        });
        isNewUser = !existing;
        return toUser(staffUser);
      });
    }
    if (!user) {
      const nameAr =
        typeof dto.nameAr === 'string' && dto.nameAr.trim()
          ? dto.nameAr.trim().slice(0, 100)
          : undefined;
      const nowIso = new Date(now).toISOString();
      const result = await this.repository.createUserIfAbsent({
        id: randomUUID(),
        phone,
        nameAr,
        role: 'customer',
        isDemo: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      user = result.user;
      isNewUser = result.created;
      if (isNewUser) {
        await this.audit('user_registered', { phone, userId: user.id, role: user.role });
      }
    }
    if (user.role === 'admin' && user.adminStatus !== 'active') {
      throw bilingualError(
        HttpStatus.FORBIDDEN,
        'STAFF_SUSPENDED',
        'حساب الموظف معلّق، تواصل مع مالك المتجر',
        'Staff account is suspended, contact the store owner',
      );
    }
    // الدفعة 23: حساب معطّل/بانتظار حذف لا يدخل إلا بإعادة تفعيل
    // صريحة بعد إثبات ملكية الرقم برمز صحيح (يلغي الحذف المعلّق).
    const accountStatus = user.accountStatus ?? 'active';
    if (accountStatus === 'deactivated' || accountStatus === 'deletion_pending') {
      if (dto.reactivate !== true) {
        throw bilingualError(
          HttpStatus.FORBIDDEN,
          accountStatus === 'deletion_pending'
            ? 'ACCOUNT_DELETION_PENDING'
            : 'ACCOUNT_DEACTIVATED',
          accountStatus === 'deletion_pending'
            ? 'حسابك بانتظار الحذف؛ أكّد إعادة التفعيل لإلغاء الحذف والدخول'
            : 'حسابك معطّل؛ أكّد إعادة التفعيل للدخول من جديد',
          'Account is deactivated or pending deletion; confirm reactivation to sign in',
        );
      }
      const wasDeletion = accountStatus === 'deletion_pending';
      user = await this.prisma.$transaction(async (tx) => {
        const row = await tx.user.update({
          where: { id: user!.id },
          data: {
            accountStatus: 'active', deactivatedAt: null,
            deletionRequestedAt: null, deletionScheduledAt: null,
          },
        });
        await auditSecurity(tx, {
          action: wasDeletion ? 'deletion_cancelled' : 'account_reactivated',
          actorUserId: row.id, actorRole: row.role, targetUserId: row.id,
          reason: 'إعادة تفعيل صريحة عند دخول OTP ناجح',
          metadata: { phoneMasked: maskPhone(phone) },
          now: new Date(now),
        });
        await notifyUser(tx, {
          userId: row.id, role: row.role, type: 'security_account_reactivated',
          titleAr: wasDeletion
            ? 'أُلغي حذف حسابك وأُعيد تفعيله عند دخولك'
            : 'أُعيد تفعيل حسابك عند دخولك',
          titleEn: 'Your account was reactivated on sign-in',
          dedupeKey: `security:reactivated:${row.id}:${now}`,
          now: new Date(now),
        });
        return { ...user!, accountStatus: 'active' as const };
      });
      await this.audit('account_reactivated', { phone, userId: user.id, role: user.role });
      if (wasDeletion) {
        await this.audit('deletion_cancelled', { phone, userId: user.id, role: user.role });
      }
    }
    await this.audit('otp_verified', { phone, userId: user.id, role: user.role });
    const device = parseDevice(ctx.userAgent, ctx.ipPrefix ?? null);
    // الدفعة 45: نسب إحالة عند تسجيل عميل جديد برمز صالح فقط.
    // رفض الرمز (غير صالح/منتهٍ/ذات/حساب قائم/معطّل/نطاق) صريح
    // في الاستجابة ولا يكسر التسجيل الأساسي — قرار موثق.
    let referral: AttributionResult | undefined;
    if (dto.referralCode !== undefined && dto.referralCode !== null
      && dto.referralCode !== '') {
      referral = user.role !== 'customer'
        ? {
            status: 'rejected',
            code: 'REFERRAL_CUSTOMER_ONLY',
            messageAr: 'نسب الإحالة للعملاء الجدد فقط؛ اكتمل دخولك بلا نسب',
            messageEn: 'Referral attribution is for new customers only; sign-in completed without attribution',
          }
        : await this.prisma.$transaction((tx) =>
            attributeReferralOnRegistration(tx, {
              refereeId: user!.id,
              refereeIsDemo: user!.isDemo,
              isNewUser,
              referralCode: dto.referralCode,
              device,
              now: new Date(now),
            }));
    }
    const tokens = await this.issueTokenPair(user, now, device, !isNewUser);
    return {
      user: toPublicUser(user), tokens, isNewUser,
      ...(referral ? { referral } : {}),
    };
  }

  /**
   * تدوير Refresh: الرمز القديم يُبطَل فوراً ويُصدر زوج جديد.
   * إعادة استخدام رمز مُبطَل تُعدّ سرقة محتملة فتُبطَل كل جلسات المستخدم.
   */
  async refresh(
    input: unknown,
    ctx: AuthRequestContext = {},
  ): Promise<{ user: PublicUser; tokens: TokenPair }> {
    const dto = this.asObject(input);
    const presented = typeof dto.refreshToken === 'string' ? dto.refreshToken : '';
    if (!presented) {
      throw badRequest('INVALID_REFRESH_TOKEN', 'رمز التجديد مفقود', 'Refresh token is missing');
    }
    const now = this.clock();
    // تدوير ذري: تحديث شرطي على الجلسة غير المبطلة وإدراج البديلة
    // بمعاملة واحدة، فتدويران متزامنان بنفس الرمز لا ينجحان معاً؛
    // الثاني يرى الإبطال فيُعامل كإعادة استخدام ويُبطل كل الجلسات.
    const device = parseDevice(ctx.userAgent, ctx.ipPrefix ?? null);
    const replacement = this.newRefreshSession(now, device);
    const outcome = await this.repository.rotateRefreshSession(
      hashSecret(presented, this.config.refreshSecret),
      replacement.session,
      now,
    );
    if (outcome.status === 'invalid') {
      throw unauthorized('REFRESH_INVALID', 'رمز التجديد غير صالح', 'Invalid refresh token');
    }
    if (outcome.status === 'reuse') {
      // عائلة الجلسة أُبطلت كلها في المستودع؛ تنبيه داخلي وتدقيق.
      const owner = await this.repository.findUserById(outcome.userId);
      await this.audit('refresh_reuse_detected', { userId: outcome.userId });
      if (owner) {
        await this.prisma.$transaction(async (tx) => {
          await auditSecurity(tx, {
            action: 'refresh_reuse_detected',
            actorUserId: owner.id, actorRole: owner.role,
            targetUserId: owner.id,
            reason: 'إعادة استخدام رمز تجديد قديم — أُبطلت عائلة الجلسة',
            metadata: { familyId: outcome.familyId },
            now: new Date(now),
          });
          await notifyUser(tx, {
            userId: owner.id, role: owner.role,
            type: 'security_refresh_reuse',
            titleAr: 'تنبيه أمان: أُبطلت جلسة بسبب إعادة استخدام رمز قديم، سجّل الدخول من جديد إن كنت أنت',
            titleEn: 'Security alert: a session was revoked after refresh token reuse',
            dedupeKey: `security:reuse:${outcome.familyId}:${now}`,
            now: new Date(now),
          });
        });
      }
      throw unauthorized(
        'REFRESH_REUSE_DETECTED',
        'تم إبطال هذه الجلسة لأسباب أمنية، سجّل الدخول من جديد',
        'This session was revoked for security, sign in again',
      );
    }
    if (outcome.status === 'expired') {
      throw unauthorized('REFRESH_EXPIRED', 'انتهت صلاحية الجلسة، سجّل الدخول من جديد', 'Session expired, sign in again');
    }
    const user = await this.repository.findUserById(outcome.userId);
    if (!user) {
      throw unauthorized('REFRESH_INVALID', 'رمز التجديد غير صالح', 'Invalid refresh token');
    }
    if (
      (user.role === 'admin' && user.adminStatus !== 'active') ||
      (user.accountStatus ?? 'active') !== 'active'
    ) {
      await this.prisma.$transaction((tx) =>
        revokeSessionFamilies(tx, {
          userId: user.id, onlyFamilyId: outcome.familyId,
          reason:
            user.role === 'admin' && user.adminStatus !== 'active'
              ? 'staff_suspended'
              : 'account_deactivated',
          now: new Date(now),
        }),
      );
      throw bilingualError(
        HttpStatus.FORBIDDEN,
        user.role === 'admin' && user.adminStatus !== 'active'
          ? 'STAFF_SUSPENDED'
          : 'ACCOUNT_DEACTIVATED',
        'الحساب غير نشط، تواصل مع مالك المتجر',
        'Account is not active, contact the store owner',
      );
    }
    // رمز الوصول القديم إن قُدّم يُبطل دائماً في القاعدة مع التدوير.
    const oldAccess =
      typeof dto.accessToken === 'string' ? dto.accessToken : '';
    if (oldAccess) {
      await this.revokeAccessToken(oldAccess, user.id, 'rotation');
    }
    await this.audit('token_refreshed', { userId: user.id, role: user.role });
    return {
      user: toPublicUser(user),
      tokens: this.signTokenPair(
        user, replacement.token, now, outcome.familyId, replacement.jti,
      ),
    };
  }

  /**
   * الخروج يبطل جلسة Refresh المعروضة ورمز الوصول الحالي (jti) في
   * القاعدة حتى انتهاء عمره، فلا يعود صالحاً بعد إعادة تشغيل API أو
   * الواجهات. لا يفشل إن كانا مبطلين أصلاً.
   */
  async logout(
    principal: AuthPrincipal,
    input: unknown,
    accessToken?: string,
  ): Promise<{ loggedOut: true }> {
    const dto =
      typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
    const presented = typeof dto.refreshToken === 'string' ? dto.refreshToken : '';
    if (presented) {
      const session = await this.repository.findRefreshSessionByHash(
        hashSecret(presented, this.config.refreshSecret),
      );
      if (session && session.userId === principal.userId) {
        await this.prisma.$transaction((tx) =>
          revokeSessionFamilies(tx, {
            userId: principal.userId, onlyFamilyId: session.familyId,
            reason: 'logout', now: new Date(this.clock()),
          }),
        );
      }
    } else if (principal.sessionFamilyId) {
      await this.prisma.$transaction((tx) =>
        revokeSessionFamilies(tx, {
          userId: principal.userId, onlyFamilyId: principal.sessionFamilyId,
          reason: 'logout', now: new Date(this.clock()),
        }),
      );
    }
    if (accessToken) {
      await this.revokeAccessToken(accessToken, principal.userId, 'logout');
    }
    await this.audit('logged_out', { userId: principal.userId, role: principal.role });
    return { loggedOut: true };
  }

  /** إبطال رمز وصول بعينه إن كان صالح التوقيع ويخص هذا المستخدم. */
  private async revokeAccessToken(
    accessToken: string,
    userId: string,
    reason: string,
  ): Promise<void> {
    const claims = verifyAccessToken(
      accessToken,
      this.config.accessSecret,
      this.clock(),
    );
    if (!claims?.jti || claims.sub !== userId) return;
    await this.repository.revokeAccessToken({
      jti: claims.jti,
      userId,
      expiresAtMs: claims.exp * 1000,
      reason,
      nowMs: this.clock(),
    });
  }

  async me(principal: AuthPrincipal): Promise<PublicUser> {
    const user = await this.repository.findUserById(principal.userId);
    if (!user) {
      throw unauthorized('USER_NOT_FOUND', 'المستخدم غير موجود', 'User not found');
    }
    return toPublicUser(user);
  }

  /**
   * التحقق من رمز الوصول لحرّاس الطلبات: توقيع وانتهاء، ثم إبطال
   * دائم في القاعدة (خروج/تدوير) — تعطل القاعدة يرمي ولا يمرّر.
   */
  async authenticate(
    accessToken: string,
  ): Promise<AuthPrincipal | undefined> {
    const claims = verifyAccessToken(accessToken, this.config.accessSecret, this.clock());
    if (!claims || !ROLES.includes(claims.role as Role)) return undefined;
    if (
      claims.jti &&
      (await this.repository.isAccessTokenRevoked(claims.jti, this.clock()))
    ) {
      return undefined;
    }
    // الدور وربط المتجر من القاعدة لا من ادعاءات الرمز: اعتماد بائع
    // أو إيقافه (الدفعة 9) يسري فوراً دون انتظار تجديد الجلسة،
    // وحساب محذوف لا يمرّ برمز قديم.
    const user = await this.repository.findUserById(claims.sub);
    if (!user) return undefined;
    // موظف معلّق/ملغى: جلسته القائمة تُرفض فوراً ولو لم ينتهِ الرمز.
    if (user.role === 'admin' && user.adminStatus !== 'active') return undefined;
    // الدفعة 23: حساب معطّل/بانتظار حذف/محذوف لا يمرّ برمز قديم.
    if ((user.accountStatus ?? 'active') !== 'active') return undefined;
    // عائلة جلسة مبطلة/منتهية خمولاً أو مطلقاً تقطع رمز الوصول فوراً.
    // رموز ما قبل الدفعة 23 بلا sid تنتهي بعمرها القصير (≤15 دقيقة).
    if (claims.sid) {
      const now = this.clock();
      const active = await this.prisma.refreshSession.findFirst({
        where: {
          userId: user.id, familyId: claims.sid, revokedAt: null,
          expiresAt: { gt: new Date(now) },
          absoluteExpiresAt: { gt: new Date(now) },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!active) return undefined;
      // آخر نشاط منزلق بمعدل مقيد: تحديث واحد كل 15 دقيقة كحد أقصى.
      if (now - active.lastSeenAt.getTime() > 15 * 60 * 1000) {
        const idleExpiry = Math.min(
          now + this.config.sessionIdleMs,
          active.absoluteExpiresAt.getTime(),
        );
        await this.prisma.refreshSession.updateMany({
          where: { id: active.id, revokedAt: null },
          data: { lastSeenAt: new Date(now), expiresAt: new Date(idleExpiry) },
        });
      }
    }
    return {
      userId: user.id,
      phone: user.phone,
      role: user.role,
      sellerId: user.sellerId,
      adminRole: user.adminRole,
      adminStatus: user.adminStatus,
      permissions: permissionsOf(user.adminRole),
      isDemo: user.isDemo,
      ...(claims.sid ? { sessionFamilyId: claims.sid } : {}),
    };
  }

  async listAudit() {
    return this.repository.listAudit();
  }

  /** بحث داخلي بين الوحدات (تعيين سائق مثلاً) — لا يُعرض مباشرة في API. */
  async findUserByIdInternal(id: string): Promise<User | undefined> {
    return this.repository.findUserById(id);
  }

  async listUsersByRoleInternal(role: Role): Promise<User[]> {
    return this.repository.listUsersByRole(role);
  }

  private deviceKeyOf(device: DeviceInfo): string {
    return hashSecret(
      `${device.deviceType}|${device.browser}|${device.os}|${device.ipPrefix ?? ''}`,
      this.config.refreshSecret,
    );
  }

  private newRefreshSession(
    now: number,
    device?: DeviceInfo,
    familyId: string = randomUUID(),
  ): {
    token: string;
    jti: string;
    session: {
      id: string; userId: string; familyId: string; tokenHash: string;
      deviceType?: string; browser?: string; os?: string;
      ipPrefix?: string; deviceKey?: string;
      accessJti: string; accessExpiresAtMs: number;
      createdAtMs: number; lastSeenAtMs: number;
      expiresAtMs: number; absoluteExpiresAtMs: number;
    };
  } {
    const token = randomBytes(48).toString('base64url');
    const jti = randomUUID();
    return {
      token,
      jti,
      session: {
        id: randomUUID(),
        // يُملأ بمالك الجلسة داخل المستودع عند التدوير؛ وعند الإصدار
        // الأول تضبطه issueTokenPair قبل الحفظ.
        userId: '',
        familyId,
        tokenHash: hashSecret(token, this.config.refreshSecret),
        ...(device
          ? {
              deviceType: device.deviceType,
              browser: device.browser,
              os: device.os,
              ...(device.ipPrefix ? { ipPrefix: device.ipPrefix } : {}),
              deviceKey: this.deviceKeyOf(device),
            }
          : {}),
        accessJti: jti,
        accessExpiresAtMs: now + this.config.accessTtlSeconds * 1000,
        createdAtMs: now,
        lastSeenAtMs: now,
        // خمول منزلق داخل مطلق العائلة (عند التدوير يُقصّ بالمطلق القائم).
        expiresAtMs: now + Math.min(this.config.sessionIdleMs, this.config.refreshTtlMs),
        absoluteExpiresAtMs: now + this.config.refreshTtlMs,
      },
    };
  }

  private signTokenPair(
    user: User,
    refreshToken: string,
    now: number,
    familyId: string,
    jti: string,
  ): TokenPair {
    const accessToken = signAccessToken(
      {
        jti,
        sid: familyId,
        sub: user.id,
        phone: user.phone,
        role: user.role,
        sellerId: user.sellerId,
        isDemo: user.isDemo,
      },
      this.config.accessSecret,
      this.config.accessTtlSeconds,
      now,
    );
    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresInSeconds: this.config.accessTtlSeconds,
    };
  }

  private async issueTokenPair(
    user: User,
    now: number,
    device: DeviceInfo,
    detectNewDevice: boolean,
  ): Promise<TokenPair> {
    const familyId = randomUUID();
    const replacement = this.newRefreshSession(now, device, familyId);
    const deviceKey = this.deviceKeyOf(device);
    const knownDevice = detectNewDevice
      ? await this.prisma.refreshSession.findFirst({
          where: { userId: user.id, deviceKey },
          select: { id: true },
        })
      : { id: 'new-user' };
    await this.repository.saveRefreshSession({
      ...replacement.session,
      userId: user.id,
    });
    if (!knownDevice) {
      // جهاز تقريبي جديد: تنبيه داخلي فقط، بلا SMS/FCM مدّعى.
      await this.audit('new_device_login', {
        phone: user.phone, userId: user.id, role: user.role,
      });
      await this.prisma.$transaction(async (tx) => {
        await auditSecurity(tx, {
          action: 'new_device_login',
          actorUserId: user.id, actorRole: user.role, targetUserId: user.id,
          reason: 'دخول من جهاز تقريبي جديد',
          metadata: {
            deviceType: device.deviceType, browser: device.browser,
            os: device.os, ipPrefix: device.ipPrefix,
            phoneMasked: maskPhone(user.phone),
          },
          now: new Date(now),
        });
        await notifyUser(tx, {
          userId: user.id, role: user.role, type: 'security_new_device',
          titleAr: `تنبيه أمان: دخول جديد من ${device.browser} على ${device.os}؛ إن لم تكن أنت أخرج كل الجلسات من «جلستي وأماني»`,
          titleEn: 'Security alert: new sign-in from a new device',
          dedupeKey: `security:new-device:${familyId}`,
          now: new Date(now),
        });
      });
    }
    return this.signTokenPair(user, replacement.token, now, familyId, replacement.jti);
  }

  // ---------- الدفعة 23: جلسات المستخدم ----------

  /** جلسات نشطة بعائلاتها ووصف جهاز تقريبي آمن، والحالية مميزة. */
  async listSessions(principal: AuthPrincipal) {
    const now = new Date(this.clock());
    const rows = await this.prisma.refreshSession.findMany({
      where: {
        userId: principal.userId, revokedAt: null,
        expiresAt: { gt: now }, absoluteExpiresAt: { gt: now },
      },
      orderBy: [{ lastSeenAt: 'desc' }],
    });
    const families = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = families.get(row.familyId) ?? [];
      list.push(row);
      families.set(row.familyId, list);
    }
    const sessions = [];
    for (const [familyId, list] of families) {
      const latest = list[0];
      const first = await this.prisma.refreshSession.findFirst({
        where: { userId: principal.userId, familyId },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      sessions.push({
        familyId,
        deviceType: latest.deviceType ?? 'unknown',
        browser: latest.browser ?? 'متصفح آخر',
        os: latest.os ?? 'غير معروف',
        ipPrefix: latest.ipPrefix,
        createdAt: (first?.createdAt ?? latest.createdAt).toISOString(),
        lastSeenAt: latest.lastSeenAt.toISOString(),
        idleExpiresAt: latest.expiresAt.toISOString(),
        absoluteExpiresAt: latest.absoluteExpiresAt.toISOString(),
        isCurrent: principal.sessionFamilyId === familyId,
      });
    }
    return {
      sessions,
      idleTtlDays: Math.round(this.config.sessionIdleMs / 86400000),
      absoluteTtlDays: Math.round(this.config.refreshTtlMs / 86400000),
      noteAr:
        'وصف الجهاز تقريبي (نوع ومتصفح ونظام وبادئة شبكة مقنّعة)؛ لا بصمة حساسة ولا عنوان كامل محفوظ',
    };
  }

  async revokeSession(principal: AuthPrincipal, familyId: string) {
    const now = new Date(this.clock());
    const owned = await this.prisma.refreshSession.findFirst({
      where: { userId: principal.userId, familyId, revokedAt: null },
      select: { id: true },
    });
    if (!owned) {
      throw bilingualError(
        HttpStatus.NOT_FOUND, 'SESSION_NOT_FOUND',
        'الجلسة غير موجودة', 'Session not found',
      );
    }
    const revoked = await this.prisma.$transaction(async (tx) => {
      const count = await revokeSessionFamilies(tx, {
        userId: principal.userId, onlyFamilyId: familyId,
        reason: 'session_revoked', now,
      });
      await auditSecurity(tx, {
        action: 'session_revoked',
        actorUserId: principal.userId, actorRole: principal.role,
        targetUserId: principal.userId,
        reason: 'إخراج جلسة واحدة بطلب المستخدم',
        metadata: { familyId, current: principal.sessionFamilyId === familyId },
        now,
      });
      return count;
    });
    await this.audit('session_revoked', {
      userId: principal.userId, role: principal.role,
    });
    return { revokedFamilies: revoked, wasCurrent: principal.sessionFamilyId === familyId };
  }

  async revokeOtherSessions(principal: AuthPrincipal) {
    if (!principal.sessionFamilyId) {
      throw badRequest(
        'SESSION_UNKNOWN',
        'جلستك الحالية غير معروفة؛ سجّل الدخول من جديد ثم حاول',
        'Current session is unknown; sign in again',
      );
    }
    const now = new Date(this.clock());
    const revoked = await this.prisma.$transaction(async (tx) => {
      const count = await revokeSessionFamilies(tx, {
        userId: principal.userId,
        exceptFamilyId: principal.sessionFamilyId,
        reason: 'logout_others', now,
      });
      await auditSecurity(tx, {
        action: 'sessions_revoked_others',
        actorUserId: principal.userId, actorRole: principal.role,
        targetUserId: principal.userId,
        reason: 'إخراج كل الجلسات الأخرى بطلب المستخدم',
        metadata: { revokedFamilies: count },
        now,
      });
      if (count > 0) {
        await notifyUser(tx, {
          userId: principal.userId, role: principal.role,
          type: 'security_sessions_revoked',
          titleAr: `أُخرجت ${count} جلسة أخرى من حسابك بطلبك`,
          titleEn: 'Other sessions were signed out at your request',
          dedupeKey: `security:revoke-others:${principal.userId}:${now.getTime()}`,
          now,
        });
      }
      return count;
    });
    await this.audit('sessions_revoked_others', {
      userId: principal.userId, role: principal.role,
    });
    return { revokedFamilies: revoked };
  }

  async revokeAllSessions(principal: AuthPrincipal) {
    const now = new Date(this.clock());
    const revoked = await this.prisma.$transaction(async (tx) => {
      const count = await revokeSessionFamilies(tx, {
        userId: principal.userId, reason: 'logout_all', now,
      });
      await auditSecurity(tx, {
        action: 'sessions_revoked_all',
        actorUserId: principal.userId, actorRole: principal.role,
        targetUserId: principal.userId,
        reason: 'إخراج كل الجلسات بطلب المستخدم',
        metadata: { revokedFamilies: count },
        now,
      });
      return count;
    });
    await this.audit('sessions_revoked_all', {
      userId: principal.userId, role: principal.role,
    });
    return { revokedFamilies: revoked };
  }

  // ---------- الدفعة 23: حدود OTP وقفل متدرج ----------

  private rateLimited(waitSeconds?: number) {
    return bilingualError(
      HttpStatus.TOO_MANY_REQUESTS,
      'OTP_RATE_LIMITED',
      waitSeconds
        ? `محاولات كثيرة، انتظر ${waitSeconds} ثانية ثم حاول من جديد`
        : 'محاولات كثيرة، انتظر قليلاً ثم حاول من جديد',
      'Too many attempts, wait a little and try again',
    );
  }

  private phoneHashOf(phone: string): string {
    return hashSecret(`phone:${phone}`, this.config.refreshSecret);
  }

  private ipHashOf(ipPrefix: string | null): string | null {
    return ipPrefix
      ? hashSecret(`ip:${ipPrefix}`, this.config.refreshSecret)
      : null;
  }

  private async recordRateEvent(
    kind: string,
    phone: string | null,
    ipPrefix: string | null,
    nowMs: number,
    userId?: string,
  ): Promise<void> {
    await this.prisma.authRateEvent.create({
      data: {
        id: randomUUID(), kind,
        phoneHash: phone ? this.phoneHashOf(phone) : null,
        ipHash: this.ipHashOf(ipPrefix),
        userId: userId ?? null,
        createdAt: new Date(nowMs),
      },
    });
  }

  private async assertNotLockedOut(phone: string, nowMs: number): Promise<void> {
    const row = await this.prisma.otpLockout.findUnique({
      where: { phoneHash: this.phoneHashOf(phone) },
    });
    if (row?.lockedUntil && row.lockedUntil.getTime() > nowMs) {
      await this.audit('otp_rate_limited', { phone });
      throw this.rateLimited(
        Math.ceil((row.lockedUntil.getTime() - nowMs) / 1000),
      );
    }
  }

  private async assertOtpRequestLimits(
    phone: string,
    ipPrefix: string | null,
    nowMs: number,
  ): Promise<void> {
    const dayAgo = new Date(nowMs - 24 * 60 * 60 * 1000);
    const phoneDay = await this.prisma.authRateEvent.count({
      where: {
        kind: 'otp_request', phoneHash: this.phoneHashOf(phone),
        createdAt: { gte: dayAgo },
      },
    });
    if (phoneDay >= this.config.otpMaxSendsPerDay) {
      await this.audit('otp_rate_limited', { phone });
      throw this.rateLimited();
    }
    const ipHash = this.ipHashOf(ipPrefix);
    if (ipHash) {
      const ipHour = await this.prisma.authRateEvent.count({
        where: {
          kind: 'otp_request', ipHash,
          createdAt: { gte: new Date(nowMs - 60 * 60 * 1000) },
        },
      });
      if (ipHour >= this.config.otpIpMaxRequestsPerHour) {
        await this.audit('otp_rate_limited', { phone });
        throw this.rateLimited();
      }
    }
  }

  private async assertIpVerifyLimit(
    ipPrefix: string | null,
    nowMs: number,
  ): Promise<void> {
    const ipHash = this.ipHashOf(ipPrefix);
    if (!ipHash) return;
    const fails = await this.prisma.authRateEvent.count({
      where: {
        kind: 'otp_verify_fail', ipHash,
        createdAt: { gte: new Date(nowMs - 60 * 60 * 1000) },
      },
    });
    if (fails >= this.config.otpIpMaxVerifyFailsPerHour) {
      throw this.rateLimited();
    }
  }

  /**
   * فشل تحقق: حدث معدل + عدّاد قفل متدرج. بلوغ الحد يقفل الهاتف
   * مدة تتضاعف مع كل قفل لاحق ضمن 24 ساعة بسقف، ولا حبس دائم.
   */
  private async recordVerifyFail(
    phone: string,
    ipPrefix: string | null,
    nowMs: number,
  ): Promise<void> {
    await this.recordRateEvent('otp_verify_fail', phone, ipPrefix, nowMs);
    const phoneHash = this.phoneHashOf(phone);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`otp-lock:${phoneHash}`}))`;
      const row = await tx.otpLockout.findUnique({ where: { phoneHash } });
      const windowStart = nowMs - 60 * 60 * 1000;
      const recentFail =
        row?.lastFailAt && row.lastFailAt.getTime() >= windowStart;
      const failCount = (recentFail ? row.failCount : 0) + 1;
      let lockLevel = row?.lockLevel ?? 0;
      // مستوى القفل يهدأ بعد 24 ساعة بلا قفل جديد.
      if (row && nowMs - row.updatedAt.getTime() > 24 * 60 * 60 * 1000) {
        lockLevel = 0;
      }
      let lockedUntil: Date | null =
        row?.lockedUntil && row.lockedUntil.getTime() > nowMs
          ? row.lockedUntil
          : null;
      let nextFailCount = failCount;
      if (failCount >= this.config.otpLockoutFailThreshold && !lockedUntil) {
        lockLevel += 1;
        const minutes = Math.min(
          this.config.otpLockoutBaseMinutes * 2 ** (lockLevel - 1),
          this.config.otpLockoutMaxMinutes,
        );
        lockedUntil = new Date(nowMs + minutes * 60 * 1000);
        nextFailCount = 0;
      }
      await tx.otpLockout.upsert({
        where: { phoneHash },
        create: {
          phoneHash, failCount: nextFailCount, lockLevel,
          lockedUntil, lastFailAt: new Date(nowMs),
        },
        update: {
          failCount: nextFailCount, lockLevel,
          lockedUntil, lastFailAt: new Date(nowMs),
        },
      });
      if (lockedUntil && nextFailCount === 0) {
        await auditSecurity(tx, {
          action: 'otp_lockout_started',
          reason: 'قفل OTP متدرج لكثرة محاولات التحقق الفاشلة',
          metadata: {
            phoneMasked: maskPhone(phone), lockLevel,
            lockedUntil: lockedUntil.toISOString(),
          },
          now: new Date(nowMs),
        });
      }
    });
  }

  private async recordVerifyOk(
    phone: string,
    ipPrefix: string | null,
    nowMs: number,
  ): Promise<void> {
    await this.recordRateEvent('otp_verify_ok', phone, ipPrefix, nowMs);
    await this.prisma.otpLockout.updateMany({
      where: { phoneHash: this.phoneHashOf(phone) },
      data: { failCount: 0, lockedUntil: null },
    });
  }

  private async audit(
    action: AuthAuditAction,
    fields: { phone?: string; userId?: string; role?: Role },
  ): Promise<void> {
    await this.repository.appendAudit({
      action,
      ...fields,
      at: new Date(this.clock()).toISOString(),
    });
  }

  private asObject(input: unknown): Record<string, unknown> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw badRequest('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
    }
    return input as Record<string, unknown>;
  }
}
