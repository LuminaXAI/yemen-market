import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { bilingualError } from '../common/errors';
import { normalizeYemeniPhone } from '../common/phone';
import { PrismaService } from '../database/prisma.service';
import { AuthPrincipal } from '../auth/auth.types';
import {
  STAFF_ROLES,
  StaffRole,
  isStaffRole,
  permissionsOf,
} from '../auth/permissions';

/**
 * الدفعة 18: إدارة موظفي الإدارة وأدوارهم الفرعية وسجل تدقيق موحد.
 * كل تعديل موظفين بمعاملة وقفل استشاري عام واحد يسلسل تغييرات
 * الأدوار والتعليق، فلا يترك تزامنٌ المتجر بلا مالك نشط. الدعوة:
 * حساب عميل قائم يُرقّى فوراً، ورقم بلا حساب دعوة معلقة تُفعَّل عند
 * أول دخول OTP ناجح (تجريبي موسوم، لا SMS مدّعى)، وبائع/سائق لا
 * يُحوَّل. التعليق والإلغاء يبطلان جلسات Refresh فوراً، ورمز الوصول
 * القائم يُرفض لأن المصادقة تقرأ الحالة من القاعدة كل طلب.
 */

type Tx = Prisma.TransactionClient;

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}

function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim().length > max) {
    throw bad('INVALID_TEXT', 'نص غير صالح', 'Invalid text');
  }
  return value.trim() || undefined;
}

function requiredReason(dto: Record<string, unknown>): string {
  const reason = optionalText(dto.reason, 500);
  if (!reason) {
    throw bad('REASON_REQUIRED', 'السبب مطلوب وموثق في التدقيق', 'A documented reason is required');
  }
  return reason;
}

async function auditStaff(
  tx: Tx,
  input: {
    action: string;
    actorUserId: string;
    targetUserId?: string | null;
    targetPhone?: string | null;
    fromRole?: string | null;
    toRole?: string | null;
    fromStatus?: string | null;
    toStatus?: string | null;
    reason?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await tx.adminStaffAuditLog.create({
    data: {
      id: randomUUID(),
      action: input.action,
      actorUserId: input.actorUserId,
      targetUserId: input.targetUserId ?? null,
      targetPhone: input.targetPhone ?? null,
      fromRole: input.fromRole ?? null,
      toRole: input.toRole ?? null,
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus ?? null,
      reason: input.reason ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}

async function lockStaff(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-staff'))`;
}

async function activeOwners(tx: Tx, excludeUserId?: string): Promise<number> {
  return tx.user.count({
    where: {
      role: 'admin',
      adminRole: 'owner',
      adminStatus: 'active',
      ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
    },
  });
}

async function assertNotLastActiveOwner(
  tx: Tx,
  target: { id: string; adminRole: string | null; adminStatus: string | null },
): Promise<void> {
  if (target.adminRole !== 'owner' || target.adminStatus !== 'active') return;
  if ((await activeOwners(tx, target.id)) === 0) {
    throw conflict(
      'LAST_ACTIVE_OWNER',
      'لا يمكن ترك المتجر بلا مالك نشط واحد على الأقل',
      'The store must keep at least one active owner',
    );
  }
}

async function revokeSessions(tx: Tx, userId: string, reason: string): Promise<void> {
  await tx.refreshSession.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date(), revokeReason: reason },
  });
}

function presentStaff(
  row: {
    id: string; phone: string; nameAr: string | null;
    adminRole: string | null; adminStatus: string | null;
    isDemo: boolean; createdAt: Date; updatedAt: Date;
  },
  actorId: string,
) {
  const staffRole = (row.adminRole ?? 'readonly') as StaffRole;
  return {
    id: row.id,
    phone: row.phone,
    nameAr: row.nameAr ?? undefined,
    staffRole,
    status: row.adminStatus ?? 'suspended',
    permissions: permissionsOf(staffRole),
    isDemo: row.isDemo,
    isSelf: row.id === actorId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function presentInvitation(row: {
  id: string; phone: string; nameAr: string | null; staffRole: string;
  status: string; invitedByUserId: string; expiresAt: Date;
  createdAt: Date; reason: string | null;
}) {
  return {
    id: row.id,
    phone: row.phone,
    nameAr: row.nameAr ?? undefined,
    staffRole: row.staffRole,
    status: row.status,
    invitedByUserId: row.invitedByUserId,
    reason: row.reason ?? undefined,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    activationAr:
      'دعوة معلقة تُفعَّل عند أول دخول OTP ناجح بهذا الرقم (OTP تجريبي موسوم حالياً، لم يُرسل SMS)',
  };
}

/** تنقية سبب التدقيق قبل العرض/التصدير: لا رموز ولا أرقام هواتف. */
export function sanitizeAuditReason(reason: string | null): string | null {
  if (!reason) return null;
  return reason
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [محجوب]')
    .replace(
      /(otp|رمز|code|token|secret|password|كلمة السر)[^\d]{0,24}\d{4,8}/gi,
      '$1 [محجوب]',
    )
    .replace(/\+?9677\d{8}\b/g, '+9677•••••••')
    .replace(/\b7\d{8}\b/g, '7••••••••')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[محجوب]');
}

/** خلية CSV آمنة: اقتباس وحقن صيغ (= + - @) معالج ببادئة '. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\t\r]/.test(text) || /^\s*[=+\-@|%]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export interface AuditRow {
  source: string;
  id: string;
  action: string;
  actorUserId: string | null;
  actorRole: string | null;
  targetType: string;
  targetId: string | null;
  reason: string | null;
  at: string;
}

const AUDIT_UNION = Prisma.sql`
  SELECT 'auth' AS source, id, action, user_id AS actor_user_id,
         role AS actor_role, 'user' AS target_type, user_id AS target_id,
         NULL::text AS reason, at FROM auth_audit_log
  UNION ALL
  SELECT 'seller_application', id, action, actor_user_id, actor_role,
         'seller_application', application_id,
         COALESCE(reason_ar, reason_en), at FROM seller_application_audit_log
  UNION ALL
  SELECT 'product', id, action, actor_user_id, actor_role,
         'product', product_id, COALESCE(reason_ar, reason_en), at
    FROM product_audit_log
  UNION ALL
  SELECT 'product_image', id, action, actor_user_id, actor_role,
         'product_image', image_id, COALESCE(reason_ar, reason_en), at
    FROM product_image_audit_log
  UNION ALL
  SELECT 'coupon', id, action, customer_id, 'customer',
         'coupon', code, reason_code, at FROM coupon_audit_log
  UNION ALL
  SELECT 'coupon_management', id, action, actor_user_id, actor_role,
         'coupon', coupon_code, reason, at FROM coupon_management_audit_log
  UNION ALL
  SELECT 'order', id, action, actor_user_id, actor_role,
         'order', order_id, NULL, at FROM order_audit_log
  UNION ALL
  SELECT 'shipment', id, action, actor_user_id, actor_role,
         'shipment', shipment_id, reason, at FROM shipment_audit_log
  UNION ALL
  SELECT 'payment', id, action, actor_user_id, actor_role,
         'payment', payment_id, reason, at FROM payment_audit_log
  UNION ALL
  SELECT 'seller_finance', id, action, actor_user_id, actor_role,
         CASE WHEN settlement_id IS NOT NULL THEN 'seller_settlement'
              ELSE 'seller_payable' END,
         COALESCE(settlement_id, payable_id), reason, at
    FROM seller_finance_audit_log
  UNION ALL
  SELECT 'after_sales', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM after_sales_audit_log
  UNION ALL
  SELECT 'launch_checklist', id, action, actor_user_id, actor_role,
         'launch_checklist_item', item_key, reason, at
    FROM launch_checklist_audit_log
  UNION ALL
  SELECT 'delivery_fee', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM delivery_fee_audit_log
  UNION ALL
  SELECT 'admin_staff', id, action, actor_user_id, 'admin',
         'staff', COALESCE(target_user_id, metadata->>'invitationId'), reason, at
    FROM admin_staff_audit_log
  UNION ALL
  SELECT 'support', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM support_audit_log
  UNION ALL
  SELECT 'account_security', id, action, actor_user_id, actor_role,
         'user', target_user_id, reason, at FROM account_security_audit_log
  UNION ALL
  SELECT 'notifications', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM notification_audit_log
  UNION ALL
  SELECT 'regions', id, action, actor_user_id, actor_role,
         entity_type, entity_key, reason, at FROM region_audit_log
  UNION ALL
  SELECT 'ops', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM ops_audit_log
  UNION ALL
  SELECT 'risk', id, action, actor_user_id, actor_role,
         'risk_case', case_id, reason, at FROM risk_audit_log
  UNION ALL
  SELECT 'tasks', id, action, actor_user_id, actor_role,
         'ops_task', task_id, reason, at FROM ops_task_audit_log
  UNION ALL
  SELECT 'scheduler', id, action, actor_user_id, actor_role,
         'scheduled_job', job_key, reason, at FROM scheduled_job_audit_log
  UNION ALL
  SELECT 'catalog_taxonomy', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM catalog_taxonomy_audit_log
  UNION ALL
  SELECT 'loyalty', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM loyalty_audit_log
  UNION ALL
  SELECT 'onboarding_training', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM onboarding_audit_log
  UNION ALL
  SELECT 'invoices', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM invoice_audit_log
  UNION ALL
  SELECT 'referrals', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM referral_audit_log
  UNION ALL
  SELECT 'wallet', id, action, actor_user_id, actor_role,
         entity_type, entity_id, reason, at FROM wallet_audit_log
  UNION ALL
  SELECT 'seller_closure', id, action, actor_user_id, actor_role,
         'seller_closure', closure_id, reason, at FROM seller_closure_audit_log
  UNION ALL
  SELECT 'product_question', id, action, actor_user_id, actor_role,
         'product_question', question_id, reason, at FROM product_question_audit_log
  UNION ALL
  SELECT 'order_reorder', id, 'reorder_to_cart', customer_id, 'customer',
         'order', order_id, NULL, created_at FROM order_reorder_operations
  UNION ALL
  SELECT 'stock_count', id, action, actor_user_id, actor_role,
         'stock_count', session_id, reason, at FROM stock_count_audit_log
  UNION ALL
  SELECT 'saved_list', id, action, customer_id, 'customer',
         'saved_list', list_id_snapshot, NULL, created_at
    FROM customer_saved_list_operations
  UNION ALL
  SELECT 'store_follow', id, action, customer_id, 'customer',
         'seller', seller_id_snapshot, NULL, at
    FROM customer_store_follow_audit_log
  UNION ALL
  SELECT 'saved_search', id, action, customer_id, 'customer',
         'saved_search', search_id_snapshot, NULL, at
    FROM customer_saved_search_audit_log
  UNION ALL
  SELECT 'recently_viewed', id, action, customer_id, 'customer',
         'recently_viewed', NULL, NULL, at
    FROM customer_recently_viewed_audit_log
  UNION ALL
  SELECT 'customer_address', id, action, customer_id, 'customer',
         'customer_address', NULL, NULL, at
    FROM customer_address_audit_log
  UNION ALL
  SELECT 'driver_availability', id, action,
         COALESCE(actor_user_id, driver_user_id),
         COALESCE(actor_role, 'driver'),
         'driver', driver_user_id, status, at
    FROM driver_availability_audit_log
  UNION ALL
  SELECT 'seller_announcement', id, action, actor_user_id, actor_role,
         'seller_announcement', announcement_id, reason, at
    FROM seller_announcement_audit_log
`;

@Injectable()
export class AdminStaffService {
  constructor(private readonly prisma: PrismaService) {}

  async listStaff(actor: AuthPrincipal) {
    const [staff, invitations] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: 'admin' },
        orderBy: [{ createdAt: 'asc' }, { phone: 'asc' }],
      }),
      this.prisma.adminInvitation.findMany({
        where: { status: 'pending' },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    return {
      staff: staff.map((row) => presentStaff(row, actor.userId)),
      invitations: invitations.map(presentInvitation),
      roles: STAFF_ROLES.map((role) => ({
        role,
        permissions: permissionsOf(role),
      })),
      noteAr:
        'الدعوة لرقم بلا حساب معلقة وتُفعَّل عند أول دخول OTP ناجح (تجريبي موسوم، لا SMS مدّعى)؛ حساب العميل القائم يُرقّى فوراً',
    };
  }

  async invite(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    const phone = normalizeYemeniPhone(dto.phone);
    if (!phone) {
      throw bad('INVALID_PHONE', 'رقم الهاتف اليمني غير صالح', 'Invalid Yemeni phone number');
    }
    if (!isStaffRole(dto.staffRole)) {
      throw bad('INVALID_STAFF_ROLE', 'دور الموظف غير صالح', 'Invalid staff role');
    }
    const staffRole = dto.staffRole;
    const nameAr = optionalText(dto.nameAr, 100);
    const reason = optionalText(dto.reason, 500);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await lockStaff(tx);
      const existing = await tx.user.findUnique({ where: { phone } });
      if (existing?.role === 'admin') {
        throw conflict(
          'STAFF_ALREADY_EXISTS',
          'هذا الرقم موظف إدارة أصلاً؛ غيّر دوره أو أعد تفعيله',
          'This phone is already staff; change its role or reactivate it',
        );
      }
      if (existing && existing.role !== 'customer') {
        throw conflict(
          'STAFF_ROLE_CONFLICT',
          'هذا الرقم حساب بائع أو سائق ولا يُحوَّل إلى إدارة',
          'This phone is a seller or driver account and cannot become staff',
        );
      }
      if (existing) {
        const promoted = await tx.user.update({
          where: { id: existing.id },
          data: {
            role: 'admin', sellerId: null,
            adminRole: staffRole, adminStatus: 'active',
            ...(nameAr ? { nameAr } : {}),
          },
        });
        await revokeSessions(tx, existing.id, 'staff_promoted');
        await auditStaff(tx, {
          action: 'staff_invited', actorUserId: actor.userId,
          targetUserId: existing.id, targetPhone: phone,
          toRole: staffRole, toStatus: 'active', reason,
          metadata: { mode: 'existing_customer_account' },
        });
        return {
          mode: 'activated_existing_account' as const,
          staff: presentStaff(promoted, actor.userId),
          noteAr: 'حساب قائم رُقّي فوراً؛ جلساته القديمة أُبطلت ويسجّل الدخول من جديد',
        };
      }
      const pending = await tx.adminInvitation.findFirst({
        where: { phone, status: 'pending' },
      });
      const invitation = pending
        ? await tx.adminInvitation.update({
            where: { id: pending.id },
            data: {
              staffRole, nameAr: nameAr ?? pending.nameAr,
              reason: reason ?? pending.reason,
              invitedByUserId: actor.userId,
              expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
            },
          })
        : await tx.adminInvitation.create({
            data: {
              id: randomUUID(), phone, nameAr: nameAr ?? null, staffRole,
              status: 'pending', invitedByUserId: actor.userId,
              reason: reason ?? null,
              expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
            },
          });
      await auditStaff(tx, {
        action: 'staff_invited', actorUserId: actor.userId,
        targetPhone: phone, toRole: staffRole, toStatus: 'pending', reason,
        metadata: { mode: 'pending_invitation', invitationId: invitation.id },
      });
      return {
        mode: 'pending_invitation' as const,
        invitation: presentInvitation(invitation),
        noteAr:
          'دعوة معلقة تُفعَّل عند أول دخول OTP ناجح بهذا الرقم (OTP تجريبي موسوم حالياً، لم يُرسل SMS)',
      };
    });
  }

  async revokeInvitation(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input ?? {});
    const reason = optionalText(dto.reason, 500);
    return this.prisma.$transaction(async (tx) => {
      await lockStaff(tx);
      const invitation = await tx.adminInvitation.findUnique({ where: { id } });
      if (!invitation || invitation.status !== 'pending') {
        throw notFound('INVITATION_NOT_FOUND', 'الدعوة المعلقة غير موجودة', 'Pending invitation not found');
      }
      const updated = await tx.adminInvitation.update({
        where: { id },
        data: { status: 'revoked', revokedAt: new Date() },
      });
      await auditStaff(tx, {
        action: 'staff_invitation_revoked', actorUserId: actor.userId,
        targetPhone: invitation.phone, fromRole: invitation.staffRole,
        fromStatus: 'pending', toStatus: 'revoked', reason,
        metadata: { invitationId: id },
      });
      return presentInvitation(updated);
    });
  }

  private async loadStaff(tx: Tx, id: string) {
    const target = await tx.user.findUnique({ where: { id } });
    if (!target || target.role !== 'admin') {
      throw notFound('STAFF_NOT_FOUND', 'الموظف غير موجود', 'Staff member not found');
    }
    return target;
  }

  async changeRole(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    if (!isStaffRole(dto.staffRole)) {
      throw bad('INVALID_STAFF_ROLE', 'دور الموظف غير صالح', 'Invalid staff role');
    }
    const reason = requiredReason(dto);
    const staffRole = dto.staffRole;
    return this.prisma.$transaction(async (tx) => {
      await lockStaff(tx);
      const target = await this.loadStaff(tx, id);
      if (target.adminRole === staffRole) {
        return presentStaff(target, actor.userId);
      }
      // خفض مالك نشط (بما فيه الذات) لا يترك صفر مالك نشط.
      if (staffRole !== 'owner') await assertNotLastActiveOwner(tx, target);
      const updated = await tx.user.update({
        where: { id },
        data: { adminRole: staffRole },
      });
      await auditStaff(tx, {
        action: 'staff_role_changed', actorUserId: actor.userId,
        targetUserId: id, targetPhone: target.phone,
        fromRole: target.adminRole, toRole: staffRole,
        fromStatus: target.adminStatus, toStatus: target.adminStatus,
        reason,
      });
      return presentStaff(updated, actor.userId);
    });
  }

  async suspend(actor: AuthPrincipal, id: string, input: unknown) {
    const reason = requiredReason(asObject(input));
    return this.prisma.$transaction(async (tx) => {
      await lockStaff(tx);
      const target = await this.loadStaff(tx, id);
      if (target.adminStatus === 'suspended') {
        return presentStaff(target, actor.userId);
      }
      await assertNotLastActiveOwner(tx, target);
      const updated = await tx.user.update({
        where: { id },
        data: { adminStatus: 'suspended' },
      });
      await revokeSessions(tx, id, 'staff_suspended');
      await auditStaff(tx, {
        action: 'staff_suspended', actorUserId: actor.userId,
        targetUserId: id, targetPhone: target.phone,
        fromRole: target.adminRole, toRole: target.adminRole,
        fromStatus: target.adminStatus, toStatus: 'suspended', reason,
      });
      return presentStaff(updated, actor.userId);
    });
  }

  async reactivate(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input ?? {});
    const reason = optionalText(dto.reason, 500);
    return this.prisma.$transaction(async (tx) => {
      await lockStaff(tx);
      const target = await this.loadStaff(tx, id);
      if (target.adminStatus === 'active') {
        return presentStaff(target, actor.userId);
      }
      const updated = await tx.user.update({
        where: { id },
        data: { adminStatus: 'active' },
      });
      await auditStaff(tx, {
        action: 'staff_reactivated', actorUserId: actor.userId,
        targetUserId: id, targetPhone: target.phone,
        fromRole: target.adminRole, toRole: target.adminRole,
        fromStatus: target.adminStatus, toStatus: 'active', reason,
      });
      return presentStaff(updated, actor.userId);
    });
  }

  async revoke(actor: AuthPrincipal, id: string, input: unknown) {
    const reason = requiredReason(asObject(input));
    return this.prisma.$transaction(async (tx) => {
      await lockStaff(tx);
      const target = await this.loadStaff(tx, id);
      await assertNotLastActiveOwner(tx, target);
      const updated = await tx.user.update({
        where: { id },
        data: { role: 'customer', adminRole: null, adminStatus: null },
      });
      await revokeSessions(tx, id, 'staff_revoked');
      await auditStaff(tx, {
        action: 'staff_revoked', actorUserId: actor.userId,
        targetUserId: id, targetPhone: target.phone,
        fromRole: target.adminRole, toRole: null,
        fromStatus: target.adminStatus, toStatus: 'revoked', reason,
      });
      return {
        id: updated.id,
        phone: updated.phone,
        status: 'revoked' as const,
        noteAr: 'أُلغيت صلاحية الإدارة وأُبطلت الجلسات؛ الحساب عاد عميلاً',
      };
    });
  }

  private auditFilters(query: Record<string, string | undefined>) {
    const conditions: Prisma.Sql[] = [];
    const text = (value: string | undefined, max = 200) =>
      value && value.trim() && value.trim().length <= max
        ? value.trim()
        : undefined;
    const actorUserId = text(query.actorUserId);
    const action = text(query.action, 100);
    const source = text(query.source, 50);
    const targetType = text(query.targetType, 50);
    const targetId = text(query.targetId);
    const q = text(query.q, 100);
    if (actorUserId) conditions.push(Prisma.sql`actor_user_id = ${actorUserId}`);
    if (action) conditions.push(Prisma.sql`action = ${action}`);
    if (source) conditions.push(Prisma.sql`source = ${source}`);
    if (targetType) conditions.push(Prisma.sql`target_type = ${targetType}`);
    if (targetId) conditions.push(Prisma.sql`target_id = ${targetId}`);
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
      conditions.push(
        Prisma.sql`(action ILIKE ${like} OR target_id ILIKE ${like} OR COALESCE(reason, '') ILIKE ${like})`,
      );
    }
    for (const [key, op] of [['from', '>='], ['to', '<=']] as const) {
      const raw = text(query[key], 40);
      if (!raw) continue;
      const date = new Date(raw);
      if (Number.isNaN(date.getTime())) {
        throw bad('INVALID_DATE', 'تاريخ بحث التدقيق غير صالح', 'Invalid audit search date');
      }
      conditions.push(
        op === '>='
          ? Prisma.sql`at >= ${date}`
          : Prisma.sql`at <= ${date}`,
      );
    }
    return conditions;
  }

  private async queryAudit(
    query: Record<string, string | undefined>,
    limit: number,
    offset: number,
  ): Promise<{ rows: AuditRow[]; total: number }> {
    const conditions = this.auditFilters(query);
    const where = conditions.length
      ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`
      : Prisma.empty;
    const [rows, counted] = await Promise.all([
      this.prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
        SELECT source, id, action, actor_user_id, actor_role,
               target_type, target_id, reason, at
        FROM (${AUDIT_UNION}) AS audit
        ${where}
        ORDER BY at DESC, id DESC
        LIMIT ${limit} OFFSET ${offset}
      `),
      this.prisma.$queryRaw<Array<{ total: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS total FROM (${AUDIT_UNION}) AS audit ${where}
      `),
    ]);
    return {
      total: Number(counted[0]?.total ?? 0),
      rows: rows.map((row) => ({
        source: String(row.source),
        id: String(row.id),
        action: String(row.action),
        actorUserId: (row.actor_user_id as string | null) ?? null,
        actorRole: (row.actor_role as string | null) ?? null,
        targetType: String(row.target_type),
        targetId: (row.target_id as string | null) ?? null,
        reason: sanitizeAuditReason((row.reason as string | null) ?? null),
        at: (row.at as Date).toISOString(),
      })),
    };
  }

  async searchAudit(query: Record<string, string | undefined>) {
    const page = Math.max(1, Math.min(10000, Number(query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, Number(query.pageSize) || 50));
    const { rows, total } = await this.queryAudit(
      query, pageSize, (page - 1) * pageSize,
    );
    return {
      data: rows,
      meta: {
        page, pageSize, total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        noteAr:
          'عرض موحد لكل سجلات التدقيق القائمة بلا رموز أو إيصالات أو بيانات حساسة زائدة',
      },
    };
  }

  async exportAudit(
    actor: AuthPrincipal,
    query: Record<string, string | undefined>,
  ): Promise<{ content: string; contentType: string; filename: string }> {
    const format = query.format === 'json' ? 'json' : 'csv';
    const limit = Math.max(1, Math.min(5000, Number(query.limit) || 1000));
    const { rows, total } = await this.queryAudit(query, limit, 0);
    await this.prisma.adminStaffAuditLog.create({
      data: {
        id: randomUUID(),
        action: 'audit_exported',
        actorUserId: actor.userId,
        reason: `تصدير سجل التدقيق (${format})`,
        metadata: {
          format, exported: rows.length, totalMatching: total, limit,
          filters: {
            actorUserId: query.actorUserId ?? null,
            action: query.action ?? null,
            source: query.source ?? null,
            targetType: query.targetType ?? null,
            targetId: query.targetId ?? null,
            from: query.from ?? null,
            to: query.to ?? null,
            hasQuery: !!query.q,
          },
        } as Prisma.InputJsonValue,
      },
    });
    if (format === 'json') {
      return {
        content: JSON.stringify({ exportedAt: new Date().toISOString(), totalMatching: total, rows }, null, 2),
        contentType: 'application/json; charset=utf-8',
        filename: 'yemen-market-audit.json',
      };
    }
    const header = ['source', 'id', 'action', 'actorUserId', 'actorRole', 'targetType', 'targetId', 'reason', 'at'];
    const lines = [
      header.map(csvCell).join(','),
      ...rows.map((row) =>
        [row.source, row.id, row.action, row.actorUserId, row.actorRole, row.targetType, row.targetId, row.reason, row.at]
          .map(csvCell)
          .join(','),
      ),
    ];
    return {
      content: `\uFEFF${lines.join('\r\n')}\r\n`,
      contentType: 'text/csv; charset=utf-8',
      filename: 'yemen-market-audit.csv',
    };
  }
}
