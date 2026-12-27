import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { bilingualError } from '../common/errors';
import { normalizeYemeniPhone } from '../common/phone';
import {
  AUTH_REPOSITORY, AuthRepository,
} from '../auth/auth.repository';
import { AUTH_CLOCK, AuthClock } from '../auth/auth.service';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { hashSecret } from '../auth/jwt';
import {
  auditSecurity, maskPhone, notifyUser, revokeSessionFamilies,
} from '../auth/security-shared';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 23: أمان حسابات — تغيير هاتف بتحقق مزدوج تجريبي موسوم،
 * تعطيل وحذف بمهلة إلغاء وحواجز مال/طلبات/متجر/آخر مالك، تصدير
 * بيانات آمن بملف خاص مؤقت ورابط موقّع قصير، وإدارة أمن بصلاحية
 * صريحة وسبب وتدقيق. لا SMS/FCM حقيقي؛ الإشعارات داخلية فقط.
 * تخزين التصدير محلي خاص خلف مجلد قابل للضبط — لا S3 إنتاجي بعد.
 */

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}
function forbidden(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}

const TX = { timeout: 20000, maxWait: 10000 } as const;

@Injectable()
export class AccountSecurityService {
  private readonly refreshSecret =
    process.env.JWT_REFRESH_SECRET ?? 'dev-only-refresh-secret-change-me';
  private readonly devOtpExpose =
    process.env.NODE_ENV !== 'production' &&
    process.env.AUTH_DEV_OTP_EXPOSE === 'true';
  private readonly graceDays = envInt('ACCOUNT_DELETION_GRACE_DAYS', 14);
  private readonly exportExpiryHours = envInt('DATA_EXPORT_EXPIRY_HOURS', 24);
  private readonly exportMaxBytes =
    envInt('DATA_EXPORT_MAX_MB', 10) * 1024 * 1024;
  private readonly phoneChangeExpiryMs =
    envInt('PHONE_CHANGE_EXPIRY_MINUTES', 15) * 60 * 1000;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AUTH_REPOSITORY) private readonly authRepository: AuthRepository,
    @Inject(AUTH_CLOCK) private readonly clock: AuthClock,
  ) {}

  private now(): Date {
    return new Date(this.clock());
  }

  private asObject(input: unknown): Record<string, unknown> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
    }
    return input as Record<string, unknown>;
  }

  private async loadUser(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound('USER_NOT_FOUND', 'المستخدم غير موجود', 'User not found');
    return user;
  }

  /** نظرة أماني: حالة وهاتف مقنّع وجلسات وتصدير وتنبيهات أمان. */
  async overview(principal: AuthPrincipal) {
    const user = await this.loadUser(principal.userId);
    const now = this.now();
    await this.expireOwnExports(principal.userId, now);
    const [sessions, exportsList, pendingPhoneChange, alerts] =
      await Promise.all([
        this.prisma.refreshSession.findMany({
          where: {
            userId: user.id, revokedAt: null,
            expiresAt: { gt: now }, absoluteExpiresAt: { gt: now },
          },
          select: { familyId: true },
        }),
        this.prisma.dataExportRequest.findMany({
          where: { userId: user.id },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
        this.prisma.phoneChangeRequest.findFirst({
          where: { userId: user.id, status: 'pending', expiresAt: { gt: now } },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.notification.findMany({
          where: { userId: user.id, type: { startsWith: 'security_' } },
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: {
            id: true, type: true, titleAr: true, readAt: true, createdAt: true,
          },
        }),
      ]);
    return {
      accountStatus: user.accountStatus,
      phoneMasked: maskPhone(user.phone),
      role: user.role,
      isDemo: user.isDemo,
      deletionScheduledAt: user.deletionScheduledAt?.toISOString() ?? null,
      deletionGraceDays: this.graceDays,
      activeSessionFamilies: new Set(sessions.map((s) => s.familyId)).size,
      pendingPhoneChange: pendingPhoneChange
        ? {
            id: pendingPhoneChange.id,
            newPhoneMasked: maskPhone(pendingPhoneChange.newPhone),
            expiresAt: pendingPhoneChange.expiresAt.toISOString(),
          }
        : null,
      exports: exportsList.map((row) => this.presentExport(row)),
      securityAlerts: alerts.map((row) => ({
        id: row.id, type: row.type, titleAr: row.titleAr,
        readAt: row.readAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      otpNoteAr:
        'رموز التحقق تجريبية موسومة حالياً ولا تُرسل SMS حقيقية بعد؛ التنبيهات داخلية فقط',
    };
  }

  // ---------- تغيير الهاتف بتحقق مزدوج ----------

  async requestPhoneChange(principal: AuthPrincipal, input: unknown) {
    const dto = this.asObject(input);
    const newPhone = normalizeYemeniPhone(dto.newPhone);
    if (!newPhone) {
      throw bad('INVALID_PHONE', 'رقم الهاتف اليمني غير صالح', 'Invalid Yemeni phone number');
    }
    const user = await this.loadUser(principal.userId);
    if (newPhone === user.phone) {
      throw bad('PHONE_UNCHANGED', 'هذا هو رقمك الحالي أصلاً', 'This is already your current phone');
    }
    const now = this.now();
    const todayCount = await this.prisma.phoneChangeRequest.count({
      where: {
        userId: user.id,
        createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
      },
    });
    if (todayCount >= 3) {
      throw bilingualError(
        HttpStatus.TOO_MANY_REQUESTS, 'PHONE_CHANGE_RATE_LIMITED',
        'طلبات تغيير هاتف كثيرة اليوم، حاول غداً',
        'Too many phone change requests today',
      );
    }
    const taken = await this.prisma.user.findUnique({ where: { phone: newPhone } });
    if (taken) {
      // رسالة عامة لا تؤكد لمن يعود الرقم.
      throw conflict(
        'PHONE_UNAVAILABLE', 'لا يمكن استخدام هذا الرقم', 'This phone cannot be used',
      );
    }
    const currentCode = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const newCode = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const requestId = randomUUID();
    const expiresAt = new Date(now.getTime() + this.phoneChangeExpiryMs);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'phone-change:' + user.id}))`;
        // طلب جديد يلغي أي طلب معلق سابق للمستخدم نفسه.
        await tx.phoneChangeRequest.updateMany({
          where: { userId: user.id, status: 'pending' },
          data: { status: 'cancelled' },
        });
        await tx.phoneChangeRequest.create({
          data: {
            id: requestId, userId: user.id,
            oldPhoneMasked: maskPhone(user.phone),
            newPhone, status: 'pending', expiresAt,
            createdAt: now, updatedAt: now,
          },
        });
        const challenge = (
          phone: string, code: string, purpose: string,
        ) => ({
          id: randomUUID(), phone, purpose, userId: user.id,
          requestId,
          codeHash: hashSecret(`${phone}:${code}`, this.refreshSecret),
          attempts: 0, maxAttempts: 5,
          createdAt: now,
          expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
        });
        await tx.otpChallenge.createMany({
          data: [
            challenge(user.phone, currentCode, 'phone_change_current'),
            challenge(newPhone, newCode, 'phone_change_new'),
          ],
        });
        await auditSecurity(tx, {
          action: 'phone_change_requested',
          actorUserId: user.id, actorRole: user.role, targetUserId: user.id,
          reason: 'طلب تغيير هاتف بتحقق مزدوج تجريبي موسوم',
          metadata: {
            requestId,
            oldPhoneMasked: maskPhone(user.phone),
            newPhoneMasked: maskPhone(newPhone),
          },
          now,
        });
      }, TX);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw conflict(
          'PHONE_UNAVAILABLE', 'لا يمكن استخدام هذا الرقم الآن',
          'This phone cannot be used now',
        );
      }
      throw error;
    }
    return {
      requestId,
      oldPhoneMasked: maskPhone(user.phone),
      newPhoneMasked: maskPhone(newPhone),
      expiresAt: expiresAt.toISOString(),
      isDemoOtp: true as const,
      noteAr:
        'تحقق مزدوج تجريبي موسوم: رمز لرقمك الحالي ورمز للجديد، ولا SMS حقيقي بعد. إتمام التغيير يُخرج كل جلساتك',
      ...(this.devOtpExpose
        ? { devCurrentOtp: currentCode, devNewOtp: newCode }
        : {}),
    };
  }

  async verifyPhoneChange(principal: AuthPrincipal, input: unknown) {
    const dto = this.asObject(input);
    const requestId = typeof dto.requestId === 'string' ? dto.requestId : '';
    const currentCode = typeof dto.currentCode === 'string' ? dto.currentCode.trim() : '';
    const newCode = typeof dto.newCode === 'string' ? dto.newCode.trim() : '';
    if (!requestId || !/^\d{6}$/.test(currentCode) || !/^\d{6}$/.test(newCode)) {
      throw bad(
        'INVALID_PHONE_CHANGE',
        'أدخل رمزي التحقق (6 أرقام لكل منهما)',
        'Enter both 6-digit verification codes',
      );
    }
    const user = await this.loadUser(principal.userId);
    const nowMs = this.clock();
    const now = new Date(nowMs);
    const request = await this.prisma.phoneChangeRequest.findFirst({
      where: { id: requestId, userId: user.id, status: 'pending' },
    });
    if (!request) {
      throw notFound(
        'PHONE_CHANGE_NOT_FOUND', 'طلب تغيير الهاتف غير موجود أو منتهٍ',
        'Phone change request not found or expired',
      );
    }
    if (request.expiresAt.getTime() <= nowMs) {
      await this.prisma.phoneChangeRequest.update({
        where: { id: request.id }, data: { status: 'expired' },
      });
      throw conflict(
        'PHONE_CHANGE_EXPIRED', 'انتهت مهلة تغيير الهاتف، ابدأ من جديد',
        'Phone change expired, start again',
      );
    }
    // تحقق ذري لكل رمز بغرَضه وطلبِه؛ فشل أيٍّ منهما رسالة موحدة
    // ولا يُستهلك الآخر إلا بعد نجاح الأول (ترتيب موثق).
    const currentOutcome = await this.authRepository.verifyOtpChallenge(
      user.phone,
      hashSecret(`${user.phone}:${currentCode}`, this.refreshSecret),
      nowMs, 'phone_change_current', request.id,
    );
    if (currentOutcome.status !== 'consumed') {
      throw bilingualError(
        HttpStatus.UNAUTHORIZED, 'OTP_INVALID',
        'رمز التحقق غير صحيح أو منتهٍ، اطلب رمزاً جديداً',
        'Verification code is invalid or expired, request a new one',
      );
    }
    const newOutcome = await this.authRepository.verifyOtpChallenge(
      request.newPhone,
      hashSecret(`${request.newPhone}:${newCode}`, this.refreshSecret),
      nowMs, 'phone_change_new', request.id,
    );
    if (newOutcome.status !== 'consumed') {
      throw bilingualError(
        HttpStatus.UNAUTHORIZED, 'OTP_INVALID',
        'رمز التحقق غير صحيح أو منتهٍ، اطلب رمزاً جديداً',
        'Verification code is invalid or expired, request a new one',
      );
    }
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'phone-change:' + user.id}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'phone-owner:' + request.newPhone}))`;
      const freshRequest = await tx.phoneChangeRequest.findUnique({
        where: { id: request.id },
      });
      const freshUser = await tx.user.findUnique({ where: { id: user.id } });
      if (
        !freshRequest || freshRequest.status !== 'pending' ||
        !freshUser || freshUser.phone !== user.phone
      ) {
        throw conflict(
          'PHONE_CHANGE_CONFLICT', 'تغيّرت حالة الطلب، ابدأ من جديد',
          'Phone change state changed, start again',
        );
      }
      const taken = await tx.user.findUnique({
        where: { phone: request.newPhone },
      });
      if (taken && taken.id !== user.id) {
        throw conflict(
          'PHONE_UNAVAILABLE', 'لا يمكن استخدام هذا الرقم',
          'This phone cannot be used',
        );
      }
      await tx.user.update({
        where: { id: user.id },
        data: { phone: request.newPhone },
      });
      // روابط الطلبات/المتجر بمعرّف المستخدم لا الرقم، فلا تنكسر؛
      // هاتف تواصل المتجر إن كان الرقم القديم نفسه يُحدَّث معه.
      if (freshUser.sellerId) {
        await tx.seller.updateMany({
          where: { id: freshUser.sellerId, contactPhone: user.phone },
          data: { contactPhone: request.newPhone },
        });
      }
      await tx.phoneChangeRequest.update({
        where: { id: request.id },
        data: {
          status: 'completed', completedAt: now,
          currentVerifiedAt: now, newVerifiedAt: now,
        },
      });
      const revoked = await revokeSessionFamilies(tx, {
        userId: user.id, reason: 'phone_changed', now,
      });
      await auditSecurity(tx, {
        action: 'phone_changed',
        actorUserId: user.id, actorRole: user.role, targetUserId: user.id,
        reason: 'تغيير هاتف بتحقق مزدوج تجريبي موسوم وإبطال كل الجلسات',
        metadata: {
          requestId: request.id,
          oldPhoneMasked: maskPhone(user.phone),
          newPhoneMasked: maskPhone(request.newPhone),
          revokedFamilies: revoked,
        },
        now,
      });
      await notifyUser(tx, {
        userId: user.id, role: user.role, type: 'security_phone_changed',
        titleAr: 'تغيّر رقم هاتف حسابك وأُخرجت كل جلساتك؛ سجّل الدخول بالرقم الجديد',
        titleEn: 'Your account phone changed and all sessions were signed out',
        dedupeKey: `security:phone-changed:${request.id}`,
        now,
      });
      return { revokedFamilies: revoked };
    }, TX);
    return {
      changed: true as const,
      phoneMasked: maskPhone(request.newPhone),
      revokedFamilies: result.revokedFamilies,
      noteAr: 'سجّل الدخول من جديد برقمك الجديد؛ أُبطلت كل الجلسات السابقة',
    };
  }

  async cancelPhoneChange(principal: AuthPrincipal, requestId: string) {
    const updated = await this.prisma.phoneChangeRequest.updateMany({
      where: { id: requestId, userId: principal.userId, status: 'pending' },
      data: { status: 'cancelled' },
    });
    if (updated.count !== 1) {
      throw notFound(
        'PHONE_CHANGE_NOT_FOUND', 'طلب تغيير الهاتف غير موجود',
        'Phone change request not found',
      );
    }
    return { cancelled: true as const };
  }

  // ---------- تعطيل وحذف ----------

  /**
   * حواجز حذف/تعطيل: مال أو طلبات نشطة أو متجر نشط أو آخر مالك
   * إدارة أو مهام سائق نشطة ونقد غير مسوّى. تُعاد قائمة عربية واضحة.
   */
  async accountBlockers(
    user: { id: string; role: string; sellerId: string | null; adminRole: string | null; adminStatus: string | null },
    mode: 'deactivate' | 'deletion',
  ): Promise<string[]> {
    const blockers: string[] = [];
    if (user.role === 'admin' && user.adminRole === 'owner' && user.adminStatus === 'active') {
      const owners = await this.prisma.user.count({
        where: {
          role: 'admin', adminRole: 'owner', adminStatus: 'active',
          accountStatus: 'active',
        },
      });
      if (owners <= 1) {
        blockers.push('أنت آخر مالك إدارة نشط؛ عيّن مالكاً آخر قبل التعطيل أو الحذف');
      }
    }
    if (user.sellerId) {
      const store = await this.prisma.seller.findUnique({
        where: { id: user.sellerId },
        select: { status: true },
      });
      if (store?.status === 'active') {
        blockers.push('متجرك نشط؛ أوقفه عبر الإدارة قبل التعطيل أو الحذف حتى لا يبقى متجر بلا صاحب');
      }
      if (mode === 'deletion') {
        const payables = await this.prisma.sellerPayable.count({
          where: {
            sellerId: user.sellerId,
            status: { in: ['PENDING', 'AVAILABLE', 'HELD', 'FROZEN'] },
            netYer: { gt: 0 },
          },
        });
        if (payables > 0) blockers.push(`لديك ${payables} مستحق بائع غير مصروف`);
        const settlements = await this.prisma.sellerSettlement.count({
          where: {
            sellerId: user.sellerId,
            status: { notIn: ['PAID', 'REJECTED', 'CANCELLED', 'REVERSED'] },
          },
        });
        if (settlements > 0) blockers.push(`لديك ${settlements} تسوية بائع غير منتهية`);
      }
    }
    if (user.role === 'driver') {
      const tasks = await this.prisma.shipment.count({
        where: {
          driverUserId: user.id,
          assignmentStatus: { in: ['pending', 'accepted'] },
          status: { notIn: ['delivered', 'returned'] },
        },
      });
      if (tasks > 0) blockers.push(`لديك ${tasks} مهمة توصيل نشطة`);
      const pickups = await this.prisma.returnPickupTask.count({
        where: {
          driverUserId: user.id,
          status: { in: ['assigned', 'accepted', 'on_the_way', 'arrived', 'collected'] },
        },
      });
      if (pickups > 0) blockers.push(`لديك ${pickups} مهمة استلام إرجاع نشطة`);
      if (mode === 'deletion') {
        const unsettled = await this.prisma.shipment.findMany({
          where: { driverUserId: user.id },
          select: { codCollectedYer: true, codSettledYer: true },
        });
        const cash = unsettled.reduce(
          (sum, row) => sum + Math.max(0, row.codCollectedYer - row.codSettledYer),
          0,
        );
        if (cash > 0) blockers.push(`بيدك نقد COD غير مسوّى بقيمة ${cash} ريال`);
      }
    }
    if (mode === 'deletion') {
      const orders = await this.prisma.order.count({
        where: {
          customerId: user.id,
          status: { notIn: ['delivered', 'cancelled'] },
        },
      });
      if (orders > 0) blockers.push(`لديك ${orders} طلب غير منتهٍ`);
      const payments = await this.prisma.orderPayment.count({
        where: {
          customerId: user.id,
          status: { in: ['RECEIPT_SUBMITTED', 'UNDER_REVIEW', 'REFUND_PENDING'] },
        },
      });
      if (payments > 0) blockers.push(`لديك ${payments} دفعة تحويل قيد المراجعة أو الرد`);
      const disputes = await this.prisma.dispute.count({
        where: {
          customerId: user.id,
          status: { in: ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW'] },
        },
      });
      if (disputes > 0) blockers.push(`لديك ${disputes} منازعة مفتوحة`);
      const returns = await this.prisma.returnRequest.count({
        where: {
          customerId: user.id,
          status: { notIn: ['COMPLETED', 'REJECTED', 'CANCELLED'] },
        },
      });
      if (returns > 0) blockers.push(`لديك ${returns} إرجاع غير منتهٍ`);
      const refunds = await this.prisma.refund.count({
        where: {
          customerId: user.id,
          status: { in: ['PENDING_APPROVAL', 'APPROVED'] },
        },
      });
      if (refunds > 0) blockers.push(`لديك ${refunds} استرداد غير منفذ`);
    }
    return blockers;
  }

  private requireConfirm(dto: Record<string, unknown>) {
    if (dto.confirm !== true) {
      throw bad(
        'CONFIRMATION_REQUIRED',
        'أكّد الإجراء صراحة قبل التنفيذ',
        'Explicit confirmation is required',
      );
    }
  }

  async deactivate(principal: AuthPrincipal, input: unknown) {
    const dto = this.asObject(input);
    this.requireConfirm(dto);
    const user = await this.loadUser(principal.userId);
    if (user.accountStatus !== 'active') {
      throw conflict('ACCOUNT_NOT_ACTIVE', 'الحساب غير نشط أصلاً', 'Account is not active');
    }
    const blockers = await this.accountBlockers(user, 'deactivate');
    if (blockers.length > 0) {
      throw bilingualError(
        HttpStatus.CONFLICT, 'ACCOUNT_DEACTIVATION_BLOCKED',
        `لا يمكن التعطيل الآن: ${blockers.join('؛ ')}`,
        'Deactivation is blocked by active obligations',
      );
    }
    const now = this.now();
    const revoked = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { accountStatus: 'deactivated', deactivatedAt: now },
      });
      const count = await revokeSessionFamilies(tx, {
        userId: user.id, reason: 'account_deactivated', now,
      });
      await auditSecurity(tx, {
        action: 'account_deactivated',
        actorUserId: user.id, actorRole: user.role, targetUserId: user.id,
        reason: 'تعطيل ذاتي مؤكد وإبطال فوري للجلسات والدخول',
        metadata: { phoneMasked: maskPhone(user.phone), revokedFamilies: count },
        now,
      });
      await notifyUser(tx, {
        userId: user.id, role: user.role, type: 'security_account_deactivated',
        titleAr: 'عطّلت حسابك؛ يمكنك إعادة تفعيله عند الدخول برمز تحقق وتأكيد صريح',
        titleEn: 'Your account was deactivated',
        dedupeKey: `security:deactivated:${user.id}:${now.getTime()}`,
        now,
      });
      return count;
    }, TX);
    return {
      deactivated: true as const,
      revokedFamilies: revoked,
      noteAr: 'أُبطلت كل جلساتك فوراً؛ إعادة التفعيل عند الدخول برمز وتأكيد صريح',
    };
  }

  async requestDeletion(principal: AuthPrincipal, input: unknown) {
    const dto = this.asObject(input);
    this.requireConfirm(dto);
    const user = await this.loadUser(principal.userId);
    if (user.accountStatus !== 'active' && user.accountStatus !== 'deactivated') {
      throw conflict(
        'ACCOUNT_DELETION_STATE', 'حالة الحساب لا تقبل طلب حذف الآن',
        'Account state does not allow a deletion request',
      );
    }
    const blockers = await this.accountBlockers(user, 'deletion');
    if (blockers.length > 0) {
      throw bilingualError(
        HttpStatus.CONFLICT, 'ACCOUNT_DELETION_BLOCKED',
        `لا يمكن حذف الحساب الآن: ${blockers.join('؛ ')}`,
        'Deletion is blocked by active money, orders, store, or ownership',
      );
    }
    const now = this.now();
    const scheduledAt = new Date(now.getTime() + this.graceDays * 86400000);
    const revoked = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          accountStatus: 'deletion_pending',
          deletionRequestedAt: now,
          deletionScheduledAt: scheduledAt,
        },
      });
      const count = await revokeSessionFamilies(tx, {
        userId: user.id, reason: 'account_deletion', now,
      });
      await auditSecurity(tx, {
        action: 'deletion_requested',
        actorUserId: user.id, actorRole: user.role, targetUserId: user.id,
        reason: `طلب حذف ذاتي مؤكد بمهلة إلغاء ${this.graceDays} يوماً`,
        metadata: {
          phoneMasked: maskPhone(user.phone),
          scheduledAt: scheduledAt.toISOString(),
          revokedFamilies: count,
        },
        now,
      });
      await notifyUser(tx, {
        userId: user.id, role: user.role, type: 'security_deletion_requested',
        titleAr: `طلبت حذف حسابك؛ سيُنفذ بعد ${this.graceDays} يوماً ما لم تُلغِه بإعادة التفعيل عند الدخول`,
        titleEn: 'Account deletion requested with a grace period',
        dedupeKey: `security:deletion:${user.id}:${now.getTime()}`,
        now,
      });
      return count;
    }, TX);
    return {
      deletionPending: true as const,
      scheduledAt: scheduledAt.toISOString(),
      graceDays: this.graceDays,
      revokedFamilies: revoked,
      noteAr:
        'أُبطلت جلساتك والدخول؛ إلغاء الحذف بإعادة التفعيل الصريحة عند الدخول برمز قبل انتهاء المهلة. سجلات المال والطلبات والتدقيق القانونية تُحفظ بعد التنفيذ بلا بيانات شخصية زائدة',
    };
  }

  async cancelDeletion(principal: AuthPrincipal) {
    const user = await this.loadUser(principal.userId);
    if (user.accountStatus !== 'deletion_pending') {
      throw conflict(
        'ACCOUNT_DELETION_STATE', 'لا حذف معلّقاً على حسابك',
        'No pending deletion on this account',
      );
    }
    const now = this.now();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          accountStatus: 'active',
          deletionRequestedAt: null, deletionScheduledAt: null,
          deactivatedAt: null,
        },
      });
      await auditSecurity(tx, {
        action: 'deletion_cancelled',
        actorUserId: user.id, actorRole: user.role, targetUserId: user.id,
        reason: 'إلغاء حذف معلّق قبل التنفيذ',
        metadata: { phoneMasked: maskPhone(user.phone) },
        now,
      });
    }, TX);
    return { cancelled: true as const };
  }

  /**
   * تنفيذ حذف مستحق بعد المهلة (إدارة أمن): إخفاء/حذف بيانات شخصية
   * مع بقاء سجلات مال وطلبات وتدقيق قانونية مقنّعة بلا بيانات زائدة.
   * حواجز ظهرت بعد الطلب توقف التنفيذ وتُدقَّق ولا يُحذف صامتاً.
   */
  async executeDueDeletions(actor: AuthPrincipal) {
    const now = this.now();
    const due = await this.prisma.user.findMany({
      where: {
        accountStatus: 'deletion_pending',
        deletionScheduledAt: { lte: now },
      },
      orderBy: { deletionScheduledAt: 'asc' },
      take: 50,
    });
    const results: Array<{ userId: string; status: string; blockers?: string[] }> = [];
    for (const user of due) {
      const blockers = await this.accountBlockers(user, 'deletion');
      if (blockers.length > 0) {
        await this.prisma.$transaction((tx) =>
          auditSecurity(tx, {
            action: 'deletion_blocked_at_execution',
            actorUserId: actor.userId, actorRole: actor.role,
            targetUserId: user.id,
            reason: 'حواجز ظهرت بعد طلب الحذف فتوقف التنفيذ',
            metadata: { blockers },
            now,
          }),
        );
        results.push({ userId: user.id, status: 'blocked', blockers });
        continue;
      }
      await this.executeDeletion(user, actor, now);
      results.push({ userId: user.id, status: 'deleted' });
    }
    return { processed: results.length, results };
  }

  private async executeDeletion(
    user: { id: string; phone: string; role: string; sellerId: string | null },
    actor: AuthPrincipal,
    now: Date,
  ) {
    const masked = maskPhone(user.phone);
    const exportFiles = await this.prisma.dataExportRequest.findMany({
      where: { userId: user.id, fileKey: { not: null } },
      select: { fileKey: true },
    });
    const counts = await this.prisma.$transaction(async (tx) => {
      const addresses = await tx.customerAddress.deleteMany({
        where: { customerId: user.id },
      });
      await tx.cartItem.deleteMany({ where: { customerId: user.id } });
      await tx.cart.deleteMany({ where: { customerId: user.id } });
      const favorites = await tx.customerFavorite.deleteMany({
        where: { customerId: user.id },
      });
      const compare = await tx.customerComparisonItem.deleteMany({
        where: { customerId: user.id },
      });
      const notifications = await tx.notification.deleteMany({
        where: { userId: user.id },
      });
      await tx.otpChallenge.deleteMany({
        where: { OR: [{ userId: user.id }, { phone: user.phone }] },
      });
      await tx.dataExportRequest.deleteMany({ where: { userId: user.id } });
      await tx.phoneChangeRequest.deleteMany({ where: { userId: user.id } });
      // طلبات محفوظة قانونياً بلقطة مقنّعة بلا اسم/هاتف/عنوان زائد.
      const orders = await tx.order.updateMany({
        where: { customerId: user.id },
        data: {
          customerName: 'عميل محذوف',
          phone: masked,
          address: 'عنوان محذوف',
          notes: null,
        },
      });
      // لقطة إتمام موجودة فقط تُقنَّع (شكل اللقطة كلٌّ أو لا شيء).
      await tx.order.updateMany({
        where: { customerId: user.id, snapshotRecipientName: { not: null } },
        data: {
          snapshotRecipientName: 'عميل محذوف',
          snapshotPhone: masked,
          snapshotNeighborhood: null,
          snapshotStreet: 'محذوف',
          snapshotLandmark: null,
          snapshotNotes: null,
        },
      });
      // جلسات مبطلة ووصف جهازها يُمحى.
      await revokeSessionFamilies(tx, {
        userId: user.id, reason: 'account_deleted', now,
      });
      await tx.refreshSession.updateMany({
        where: { userId: user.id },
        data: {
          deviceType: null, browser: null, os: null,
          ipPrefix: null, deviceKey: null, accessJti: null,
        },
      });
      // تدقيق هوية قديم بهاتف كامل يُقنَّع.
      await tx.authAuditLog.updateMany({
        where: { userId: user.id, phone: user.phone },
        data: { phone: masked },
      });
      if (user.sellerId) {
        await tx.seller.updateMany({
          where: { id: user.sellerId },
          data: { status: 'suspended', contactName: null, contactPhone: null },
        });
      }
      await tx.user.update({
        where: { id: user.id },
        data: {
          nameAr: null,
          phone: `deleted:${user.id.replace(/[^a-z0-9-]/gi, '').toLowerCase().slice(0, 40) || randomUUID()}`,
          accountStatus: 'deleted',
          deletedAt: now,
          adminRole: null,
          adminStatus: null,
        },
      });
      await auditSecurity(tx, {
        action: 'deletion_executed',
        actorUserId: actor.userId, actorRole: actor.role,
        targetUserId: user.id,
        reason: 'تنفيذ حذف بعد مهلة الإلغاء مع حفظ سجلات قانونية مقنّعة',
        metadata: {
          phoneMasked: masked,
          deletedAddresses: addresses.count,
          deletedFavorites: favorites.count,
          deletedCompare: compare.count,
          deletedNotifications: notifications.count,
          scrubbedOrders: orders.count,
        },
        now,
      });
      return { orders: orders.count };
    }, TX);
    void counts;
    for (const row of exportFiles) {
      if (row.fileKey) await this.deleteExportFile(row.fileKey).catch(() => undefined);
    }
  }

  // ---------- تصدير بيانات المستخدم ----------

  private exportDir(): string {
    return (
      process.env.ACCOUNT_EXPORT_STORAGE_DIR ??
      path.join(process.cwd(), '.local', 'account-exports')
    );
  }

  private presentExport(row: {
    id: string; format: string; status: string; sha256: string | null;
    sizeBytes: number | null; downloadCount: number;
    expiresAt: Date; createdAt: Date;
  }) {
    return {
      id: row.id,
      format: row.format,
      status: row.status,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      downloadCount: row.downloadCount,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      storageNoteAr: 'ملف خاص مؤقت في تخزين محلي؛ ينتهي ويُحذف تلقائياً',
    };
  }

  private async deleteExportFile(fileKey: string): Promise<void> {
    const safe = path.basename(fileKey);
    await fs.unlink(path.join(this.exportDir(), safe)).catch(() => undefined);
  }

  private async expireOwnExports(userId: string, now: Date): Promise<void> {
    const expired = await this.prisma.dataExportRequest.findMany({
      where: { userId, status: 'ready', expiresAt: { lte: now } },
      select: { id: true, fileKey: true },
    });
    for (const row of expired) {
      if (row.fileKey) await this.deleteExportFile(row.fileKey);
      await this.prisma.dataExportRequest.update({
        where: { id: row.id },
        data: { status: 'expired', fileKey: null },
      });
    }
  }

  async createExport(principal: AuthPrincipal, input: unknown) {
    const dto = this.asObject(input);
    const format = dto.format === 'csv' ? 'csv' : dto.format === 'json' || dto.format === undefined ? 'json' : null;
    if (!format) throw bad('INVALID_EXPORT_FORMAT', 'صيغة التصدير json أو csv', 'Export format must be json or csv');
    const user = await this.loadUser(principal.userId);
    const now = this.now();
    const today = await this.prisma.authRateEvent.count({
      where: {
        kind: 'export_request', userId: user.id,
        createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
      },
    });
    if (today >= 3) {
      throw bilingualError(
        HttpStatus.TOO_MANY_REQUESTS, 'EXPORT_RATE_LIMITED',
        'حد التصدير 3 مرات يومياً، حاول غداً', 'Export limit is 3 per day',
      );
    }
    const data = await this.buildExportData(user, now);
    const content =
      format === 'json'
        ? Buffer.from(JSON.stringify(data, null, 2), 'utf8')
        : Buffer.from(this.exportCsv(data), 'utf8');
    if (content.length > this.exportMaxBytes) {
      throw conflict(
        'EXPORT_TOO_LARGE',
        'حجم بياناتك يتجاوز حد التصدير الحالي؛ تواصل مع الدعم',
        'Export exceeds the current size limit',
      );
    }
    const id = randomUUID();
    const fileKey = `${id}.${format}`;
    const dir = this.exportDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(dir, fileKey), content, { mode: 0o600 });
    const sha256 = createHash('sha256').update(content).digest('hex');
    const expiresAt = new Date(now.getTime() + this.exportExpiryHours * 3600000);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.dataExportRequest.create({
          data: {
            id, userId: user.id, format, status: 'ready',
            fileKey, sha256, sizeBytes: content.length,
            expiresAt, createdAt: now, updatedAt: now,
          },
        });
        await tx.authRateEvent.create({
          data: {
            id: randomUUID(), kind: 'export_request',
            userId: user.id, createdAt: now,
          },
        });
        await auditSecurity(tx, {
          action: 'data_export_created',
          actorUserId: user.id, actorRole: user.role, targetUserId: user.id,
          reason: 'طلب تصدير بيانات ذاتي',
          metadata: { exportId: id, format, sizeBytes: content.length, sha256 },
          now,
        });
        return created;
      }, TX);
      return this.presentExport(row);
    } catch (error) {
      await this.deleteExportFile(fileKey).catch(() => undefined);
      throw error;
    }
  }

  private async buildExportData(
    user: {
      id: string; phone: string; nameAr: string | null; role: string;
      sellerId: string | null; accountStatus: string; isDemo: boolean;
      createdAt: Date;
    },
    now: Date,
  ) {
    const LIMIT = 500;
    const [addresses, orders, favorites, compare, support, notifications, sessions, reviews] =
      await Promise.all([
        this.prisma.customerAddress.findMany({
          where: { customerId: user.id }, orderBy: { seq: 'asc' }, take: LIMIT,
          select: {
            label: true, recipientName: true, phone: true,
            governorateCode: true, districtCode: true, neighborhood: true,
            street: true, landmark: true, notes: true, isDefault: true,
            createdAt: true,
          },
        }),
        this.prisma.order.findMany({
          where: { customerId: user.id }, orderBy: { seq: 'desc' }, take: LIMIT,
          select: {
            orderNumber: true, status: true, paymentMethod: true,
            subtotalYer: true, discountYer: true, deliveryFeeYer: true,
            totalYer: true, currency: true, governorateCode: true,
            districtCode: true, createdAt: true,
            items: {
              select: {
                productNameAr: true, productNameEn: true, variantNameAr: true,
                variantNameEn: true, sellerNameAr: true, sellerNameEn: true,
                quantity: true, unitPriceYer: true, lineTotalYer: true,
              },
            },
          },
        }),
        this.prisma.customerFavorite.findMany({
          where: { customerId: user.id }, take: LIMIT,
          select: { productId: true, createdAt: true },
        }),
        this.prisma.customerComparisonItem.findMany({
          where: { customerId: user.id }, take: LIMIT,
          select: { productId: true, createdAt: true },
        }),
        this.prisma.supportConversation.findMany({
          where: { customerId: user.id }, orderBy: { createdAt: 'desc' },
          take: 100,
          select: {
            id: true, subject: true, status: true, category: true,
            createdAt: true,
            messages: {
              // ملاحظات داخلية ورسائل مخفية لا تدخل تصدير العميل أبداً.
              where: { kind: 'message', hiddenAt: null },
              orderBy: { seq: 'asc' }, take: 200,
              select: { authorRole: true, body: true, createdAt: true },
            },
          },
        }),
        this.prisma.notification.findMany({
          where: { userId: user.id }, orderBy: { seq: 'desc' }, take: LIMIT,
          select: { type: true, titleAr: true, orderNumber: true, readAt: true, createdAt: true },
        }),
        this.prisma.refreshSession.findMany({
          where: { userId: user.id, revokedAt: null },
          select: {
            familyId: true, deviceType: true, browser: true, os: true,
            ipPrefix: true, createdAt: true, lastSeenAt: true,
            expiresAt: true, absoluteExpiresAt: true,
          },
        }),
        this.prisma.productReview.findMany({
          where: { customerId: user.id }, take: LIMIT,
          select: { productId: true, rating: true, comment: true, status: true, createdAt: true },
        }),
      ]);
    const seller = user.sellerId
      ? await this.prisma.seller.findUnique({
          where: { id: user.sellerId },
          select: {
            id: true, nameAr: true, slug: true, status: true,
            governorateCode: true, districtCode: true, isDemo: true,
            products: {
              take: LIMIT,
              select: { id: true, nameAr: true, status: true, createdAt: true },
            },
          },
        })
      : null;
    const driverShipments =
      user.role === 'driver'
        ? await this.prisma.shipment.findMany({
            where: { driverUserId: user.id }, orderBy: { seq: 'desc' },
            take: LIMIT,
            select: {
              status: true, assignmentStatus: true, codDueYer: true,
              codCollectedYer: true, codSettledYer: true, createdAt: true,
              order: { select: { orderNumber: true } },
            },
          })
        : [];
    return {
      exportedAt: now.toISOString(),
      noteAr:
        'بياناتك وحدك: بلا رموز جلسات أو أسرار أو إيصالات دفع أو بيانات مستخدمين آخرين أو ملاحظات دعم داخلية. القوائم محدودة بـ500 سجل أحدث لكل قسم',
      profile: {
        id: user.id, phone: user.phone, nameAr: user.nameAr,
        role: user.role, sellerId: user.sellerId,
        accountStatus: user.accountStatus, isDemo: user.isDemo,
        createdAt: user.createdAt.toISOString(),
      },
      addresses,
      orders,
      favorites,
      compare,
      support,
      notifications,
      activeSessions: sessions,
      reviews,
      seller,
      driverShipments,
    };
  }

  private csvCell(value: unknown): string {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[\t\r]/.test(text) || /^\s*[=+\-@|%]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  private exportCsv(data: Awaited<ReturnType<AccountSecurityService['buildExportData']>>): string {
    const lines: string[] = [];
    const row = (...cells: unknown[]) => lines.push(cells.map((c) => this.csvCell(c)).join(','));
    row('section', 'key', 'value');
    row('profile', 'phone', data.profile.phone);
    row('profile', 'nameAr', data.profile.nameAr);
    row('profile', 'role', data.profile.role);
    row('profile', 'accountStatus', data.profile.accountStatus);
    row('profile', 'exportedAt', data.exportedAt);
    lines.push('');
    row('orders', 'orderNumber', 'status', 'paymentMethod', 'totalYer', 'createdAt');
    for (const order of data.orders) {
      row('order', order.orderNumber, order.status, order.paymentMethod, order.totalYer, order.createdAt.toISOString());
    }
    lines.push('');
    row('addresses', 'label', 'recipientName', 'phone', 'governorateCode', 'districtCode', 'street');
    for (const address of data.addresses) {
      row('address', address.label, address.recipientName, address.phone, address.governorateCode, address.districtCode, address.street);
    }
    lines.push('');
    row('favorites', 'productId', 'createdAt');
    for (const favorite of data.favorites) {
      row('favorite', favorite.productId, favorite.createdAt.toISOString());
    }
    lines.push('');
    row('support', 'subject', 'status', 'createdAt');
    for (const conversation of data.support) {
      row('conversation', conversation.subject, conversation.status, conversation.createdAt.toISOString());
    }
    return `﻿${lines.join('\n')}\n`;
  }

  async listExports(principal: AuthPrincipal) {
    await this.expireOwnExports(principal.userId, this.now());
    const rows = await this.prisma.dataExportRequest.findMany({
      where: { userId: principal.userId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return { exports: rows.map((row) => this.presentExport(row)) };
  }

  private signDownload(exportId: string, userId: string, expiresAtMs: number): string {
    const payload = Buffer.from(
      JSON.stringify({ exportId, userId, exp: expiresAtMs }),
    ).toString('base64url');
    const signature = createHmac('sha256', this.refreshSecret)
      .update(`export-download:${payload}`)
      .digest('base64url');
    return `${payload}.${signature}`;
  }

  async exportDownloadLink(principal: AuthPrincipal, exportId: string) {
    await this.expireOwnExports(principal.userId, this.now());
    const row = await this.prisma.dataExportRequest.findFirst({
      where: { id: exportId, userId: principal.userId, status: 'ready' },
    });
    if (!row) {
      throw notFound('EXPORT_NOT_FOUND', 'التصدير غير موجود أو منتهٍ', 'Export not found or expired');
    }
    const expiresAtMs = Math.min(
      this.clock() + 15 * 60 * 1000,
      row.expiresAt.getTime(),
    );
    const token = this.signDownload(row.id, principal.userId, expiresAtMs);
    return {
      downloadPath: `account/data-export/${row.id}/download?token=${token}`,
      expiresAt: new Date(expiresAtMs).toISOString(),
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      format: row.format,
    };
  }

  async downloadExport(
    principal: AuthPrincipal,
    exportId: string,
    token: string,
  ): Promise<{ content: Buffer; format: string; sha256: string }> {
    const [payload, signature] = token.split('.');
    let claims: { exportId?: string; userId?: string; exp?: number } = {};
    try {
      claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8'));
    } catch {
      claims = {};
    }
    const expected = createHmac('sha256', this.refreshSecret)
      .update(`export-download:${payload ?? ''}`)
      .digest('base64url');
    const given = Buffer.from(signature ?? '');
    const wanted = Buffer.from(expected);
    if (
      given.length !== wanted.length ||
      !timingSafeEqual(given, wanted) ||
      claims.exportId !== exportId ||
      claims.userId !== principal.userId ||
      !claims.exp ||
      claims.exp <= this.clock()
    ) {
      throw forbidden(
        'EXPORT_LINK_INVALID', 'رابط التنزيل غير صالح أو منتهٍ',
        'Download link is invalid or expired',
      );
    }
    await this.expireOwnExports(principal.userId, this.now());
    const row = await this.prisma.dataExportRequest.findFirst({
      where: { id: exportId, userId: principal.userId, status: 'ready' },
    });
    if (!row?.fileKey || !row.sha256) {
      throw notFound('EXPORT_NOT_FOUND', 'التصدير غير موجود أو منتهٍ', 'Export not found or expired');
    }
    const content = await fs.readFile(
      path.join(this.exportDir(), path.basename(row.fileKey)),
    ).catch(() => null);
    if (!content) {
      throw notFound('EXPORT_FILE_MISSING', 'ملف التصدير غير موجود، أنشئ تصديراً جديداً', 'Export file is missing');
    }
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (sha256 !== row.sha256) {
      throw conflict('EXPORT_CORRUPTED', 'بصمة ملف التصدير لا تطابق، أنشئ تصديراً جديداً', 'Export checksum mismatch');
    }
    const now = this.now();
    await this.prisma.$transaction(async (tx) => {
      await tx.dataExportRequest.update({
        where: { id: row.id },
        data: { downloadCount: { increment: 1 }, lastDownloadAt: now },
      });
      await auditSecurity(tx, {
        action: 'data_export_downloaded',
        actorUserId: principal.userId, actorRole: principal.role,
        targetUserId: principal.userId,
        reason: 'تنزيل تصدير بيانات برابط موقّع قصير عبر BFF مصادق',
        metadata: { exportId: row.id, format: row.format },
        now,
      });
    }, TX);
    return { content, format: row.format, sha256 };
  }

  // ---------- إدارة أمن (صلاحية صريحة وسبب وتدقيق) ----------

  private requireReason(dto: Record<string, unknown>): string {
    const reason = typeof dto.reason === 'string' ? dto.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500) {
      throw bad(
        'REASON_REQUIRED',
        'سبب واضح (3–500 حرف) إلزامي لإجراءات إدارة الأمن',
        'A clear reason is required for security admin actions',
      );
    }
    return reason;
  }

  async adminUserSessions(
    actor: AuthPrincipal,
    targetUserId: string,
    reasonInput: unknown,
  ) {
    const reason = this.requireReason({ reason: reasonInput });
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!target) throw notFound('USER_NOT_FOUND', 'المستخدم غير موجود', 'User not found');
    const now = this.now();
    const rows = await this.prisma.refreshSession.findMany({
      where: {
        userId: target.id, revokedAt: null,
        expiresAt: { gt: now }, absoluteExpiresAt: { gt: now },
      },
      orderBy: { lastSeenAt: 'desc' },
    });
    await this.prisma.$transaction((tx) =>
      auditSecurity(tx, {
        action: 'admin_viewed_user_sessions',
        actorUserId: actor.userId, actorRole: actor.role,
        targetUserId: target.id, reason,
        metadata: { phoneMasked: maskPhone(target.phone) },
        now,
      }),
    );
    const families = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!families.has(row.familyId)) families.set(row.familyId, row);
    }
    return {
      user: {
        id: target.id, phoneMasked: maskPhone(target.phone),
        role: target.role, accountStatus: target.accountStatus,
        isDemo: target.isDemo,
      },
      sessions: [...families.values()].map((row) => ({
        familyId: row.familyId,
        deviceType: row.deviceType ?? 'unknown',
        browser: row.browser ?? 'متصفح آخر',
        os: row.os ?? 'غير معروف',
        ipPrefix: row.ipPrefix,
        lastSeenAt: row.lastSeenAt.toISOString(),
        idleExpiresAt: row.expiresAt.toISOString(),
        absoluteExpiresAt: row.absoluteExpiresAt.toISOString(),
      })),
    };
  }

  async adminRevokeUserSessions(
    actor: AuthPrincipal,
    targetUserId: string,
    input: unknown,
  ) {
    const dto = this.asObject(input);
    const reason = this.requireReason(dto);
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!target) throw notFound('USER_NOT_FOUND', 'المستخدم غير موجود', 'User not found');
    const now = this.now();
    const revoked = await this.prisma.$transaction(async (tx) => {
      const count = await revokeSessionFamilies(tx, {
        userId: target.id, reason: 'admin_revoked', now,
      });
      await auditSecurity(tx, {
        action: 'admin_revoked_user_sessions',
        actorUserId: actor.userId, actorRole: actor.role,
        targetUserId: target.id, reason,
        metadata: { phoneMasked: maskPhone(target.phone), revokedFamilies: count },
        now,
      });
      if (target.id !== actor.userId && count > 0) {
        await notifyUser(tx, {
          userId: target.id, role: target.role,
          type: 'security_admin_revoked_sessions',
          titleAr: 'أخرجت إدارة الأمن كل جلساتك؛ سجّل الدخول من جديد إن كنت أنت',
          titleEn: 'Security admin signed out all your sessions',
          dedupeKey: `security:admin-revoke:${target.id}:${now.getTime()}`,
          now,
        });
      }
      return count;
    }, TX);
    return { revokedFamilies: revoked };
  }

  async adminSecurityEvents(query: Record<string, unknown>) {
    const action = typeof query.action === 'string' ? query.action.slice(0, 80) : undefined;
    const targetUserId =
      typeof query.targetUserId === 'string' ? query.targetUserId : undefined;
    const rows = await this.prisma.accountSecurityAuditLog.findMany({
      where: {
        ...(action ? { action } : {}),
        ...(targetUserId ? { targetUserId } : {}),
      },
      orderBy: { at: 'desc' },
      take: 100,
    });
    return {
      events: rows.map((row) => ({
        id: row.id, action: row.action,
        actorUserId: row.actorUserId, actorRole: row.actorRole,
        targetUserId: row.targetUserId, reason: row.reason,
        metadata: row.metadata, at: row.at.toISOString(),
      })),
    };
  }

  async adminCleanupExports(actor: AuthPrincipal) {
    const now = this.now();
    const expired = await this.prisma.dataExportRequest.findMany({
      where: { status: 'ready', expiresAt: { lte: now } },
      select: { id: true, fileKey: true },
      take: 500,
    });
    for (const row of expired) {
      if (row.fileKey) await this.deleteExportFile(row.fileKey);
      await this.prisma.dataExportRequest.update({
        where: { id: row.id },
        data: { status: 'expired', fileKey: null },
      });
    }
    // أحداث معدل أقدم من 30 يوماً تُحذف حتى لا تنمو بلا حد.
    const pruned = await this.prisma.authRateEvent.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - 30 * 86400000) } },
    });
    await this.prisma.$transaction((tx) =>
      auditSecurity(tx, {
        action: 'exports_cleanup',
        actorUserId: actor.userId,
        actorRole: actor.userId === SYSTEM_SCHEDULER_USER_ID
          ? SYSTEM_SCHEDULER_ACTOR_ROLE
          : actor.role,
        reason: 'تنظيف تصديرات منتهية وأحداث معدل قديمة',
        metadata: { expiredExports: expired.length, prunedRateEvents: pruned.count },
        now,
      }),
    );
    return { expiredExports: expired.length, prunedRateEvents: pruned.count };
  }
}
