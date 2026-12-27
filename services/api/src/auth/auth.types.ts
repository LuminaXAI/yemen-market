/**
 * أنواع الهوية والمصادقة والأدوار.
 * هذه الأشكال هي عقد الـ API الحالي، وستنتقل لاحقاً إلى جداول
 * users / otp_challenges / refresh_sessions / auth_audit_log
 * في PostgreSQL دون تغيير العقد.
 */

import { Permission, StaffRole, StaffStatus, permissionsOf } from './permissions';

export type Role = 'customer' | 'seller' | 'admin' | 'driver';
export type { Permission, StaffRole, StaffStatus };

export const ROLES: readonly Role[] = ['customer', 'seller', 'admin', 'driver'] as const;

export interface User {
  id: string;
  /** رقم هاتف يمني مطبّع بصيغة +9677xxxxxxxx — هوية الدخول. */
  phone: string;
  nameAr?: string;
  role: Role;
  /** للبائع فقط: معرّف متجره في الكتالوج، مثال seller-alnoor-demo. */
  sellerId?: string;
  /** الدفعة 18: دور إدارة فرعي وحالته (للإدارة فقط). */
  adminRole?: StaffRole;
  adminStatus?: StaffStatus;
  /** الدفعة 23: حالة الحساب. */
  accountStatus?: 'active' | 'deactivated' | 'deletion_pending' | 'deleted';
  /** مستخدم تجريبي موسوم لا يُعرض على أنه حقيقي. */
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

/** الهوية كما تصل إلى المتحكمات بعد التحقق من JWT. */
/** فاعل نظام الجدولة الداخلية (الدفعة 37): هوية اصطناعية واضحة لا
 * تنسب عملاً آلياً لشخص؛ تدقيقات الخدمات المستدعاة بلا FK للفاعل
 * وتظهر actorRole بصيغة system/scheduler لهذا المعرف. */
export const SYSTEM_SCHEDULER_USER_ID = 'system-scheduler';
export const SYSTEM_SCHEDULER_ACTOR_ROLE = 'system/scheduler';

export interface AuthPrincipal {
  userId: string;
  phone: string;
  role: Role;
  sellerId?: string;
  adminRole?: StaffRole;
  adminStatus?: StaffStatus;
  permissions?: Permission[];
  isDemo: boolean;
  /** الدفعة 23: عائلة جلسة رمز الوصول الحالي (sid). */
  sessionFamilyId?: string;
}

/** تحدّي OTP واحد: الرمز نفسه لا يُخزَّن أبداً، بل بصمته HMAC فقط. */
export interface OtpChallenge {
  id: string;
  phone: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  /** أوقات بصيغة epoch ms لسهولة المقارنة والاختبار بساعة محقونة. */
  createdAtMs: number;
  expiresAtMs: number;
  consumedAtMs?: number;
}

/** جلسة Refresh: الرمز نفسه لا يُخزَّن، بل بصمته فقط، ويُدوَّر عند كل استخدام. */
export interface RefreshSession {
  id: string;
  userId: string;
  /** الدفعة 23: عائلة الجلسة عبر كل التدويرات. */
  familyId: string;
  tokenHash: string;
  deviceType?: string;
  browser?: string;
  os?: string;
  ipPrefix?: string;
  deviceKey?: string;
  accessJti?: string;
  accessExpiresAtMs?: number;
  createdAtMs: number;
  lastSeenAtMs: number;
  /** انتهاء الخمول. */
  expiresAtMs: number;
  /** انتهاء مطلق للعائلة. */
  absoluteExpiresAtMs: number;
  revokedAtMs?: number;
  revokeReason?: string;
}

export type AuthAuditAction =
  | 'otp_requested'
  | 'otp_verified'
  | 'otp_failed'
  | 'otp_locked'
  | 'user_registered'
  | 'token_refreshed'
  | 'refresh_reuse_detected'
  | 'logged_out'
  | 'otp_rate_limited'
  | 'session_revoked'
  | 'sessions_revoked_others'
  | 'sessions_revoked_all'
  | 'new_device_login'
  | 'account_deactivated'
  | 'account_reactivated'
  | 'deletion_requested'
  | 'deletion_cancelled'
  | 'phone_changed';

/** سجل تدقيق أحداث الهوية الحساسة — بلا رموز OTP أو Tokens أبداً. */
export interface AuthAuditEntry {
  action: AuthAuditAction;
  phone?: string;
  userId?: string;
  role?: Role;
  at: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  /** عمر رمز الوصول بالثواني. */
  expiresInSeconds: number;
}

export interface PublicUser {
  id: string;
  phone: string;
  nameAr?: string;
  role: Role;
  sellerId?: string;
  adminRole?: StaffRole;
  adminStatus?: StaffStatus;
  accountStatus: string;
  permissions: Permission[];
  isDemo: boolean;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    phone: user.phone,
    nameAr: user.nameAr,
    role: user.role,
    sellerId: user.sellerId,
    adminRole: user.adminRole,
    adminStatus: user.adminStatus,
    accountStatus: user.accountStatus ?? 'active',
    permissions: permissionsOf(user.adminRole),
    isDemo: user.isDemo,
  };
}
