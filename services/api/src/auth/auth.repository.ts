import { AuthAuditEntry, OtpChallenge, RefreshSession, User } from './auth.types';

/**
 * حدّ مستودع الهوية: التنفيذ الوحيد PostgreSQL/Prisma (DB-7).
 * لا تنفيذ ذاكري ولا fallback؛ تعطل القاعدة فشل صريح.
 */
/** نتيجة إنشاء تحدّي OTP ذرياً (تهدئة وحد ساعة بلا سباق). */
export type CreateOtpResult =
  | { status: 'created' }
  | { status: 'cooldown'; waitSeconds: number }
  | { status: 'limit' };

/** نتيجة التحقق الذري من OTP: محاولة واحدة تُحسب مرة واحدة مهما تزامنت الطلبات. */
export type VerifyOtpResult =
  | { status: 'not_found' }
  | { status: 'expired' }
  | { status: 'locked' }
  | { status: 'invalid'; lockedNow: boolean }
  | { status: 'consumed' };

/** نتيجة تدوير Refresh ذرياً: تدوير واحد فقط ينجح، وإعادة الاستخدام تُبطل الكل. */
export type RotateRefreshResult =
  | { status: 'rotated'; userId: string; familyId: string }
  | { status: 'invalid' }
  | { status: 'expired'; userId: string; familyId: string; reason: 'idle_expired' | 'absolute_expired' }
  | { status: 'reuse'; userId: string; familyId: string };

export interface AuthRepository {
  findUserByPhone(phone: string): Promise<User | undefined>;
  findUserById(id: string): Promise<User | undefined>;
  listUsersByRole(role: User['role']): Promise<User[]>;
  saveUser(user: User): Promise<User>;
  saveOtpChallenge(challenge: OtpChallenge): Promise<OtpChallenge>;
  /** أحدث تحدٍّ غير مستهلك لهذا الرقم، إن وجد. */
  findLatestOtpChallenge(phone: string): Promise<OtpChallenge | undefined>;
  /** تحديات هذا الرقم المنشأة منذ لحظة معينة (لحد الإرسال بالساعة). */
  countOtpChallengesSince(phone: string, sinceMs: number): Promise<number>;
  saveRefreshSession(session: RefreshSession): Promise<RefreshSession>;
  findRefreshSessionByHash(tokenHash: string): Promise<RefreshSession | undefined>;
  revokeAllRefreshSessions(userId: string, atMs: number, reason: string): Promise<void>;
  appendAudit(entry: AuthAuditEntry): Promise<void>;
  listAudit(): Promise<AuthAuditEntry[]>;
  // عمليات ذرية بمعاملات وتحديثات شرطية وأقفال استشارية في PostgreSQL.
  createOtpChallengeIfAllowed(
    challenge: OtpChallenge,
    cooldownMs: number,
    maxSendsPerHour: number,
    nowMs: number,
  ): Promise<CreateOtpResult>;
  verifyOtpChallenge(
    phone: string,
    givenHash: string,
    nowMs: number,
    purpose?: string,
    requestId?: string,
  ): Promise<VerifyOtpResult>;
  createUserIfAbsent(user: User): Promise<{ user: User; created: boolean }>;
  rotateRefreshSession(
    presentedHash: string,
    replacement: RefreshSession,
    nowMs: number,
  ): Promise<RotateRefreshResult>;
  revokeRefreshSessionIfOwned(
    tokenHash: string,
    userId: string,
    atMs: number,
    reason: string,
  ): Promise<boolean>;
  /** إبطال رمز وصول (jti) في القاعدة حتى انتهاء عمره — DB-7. */
  revokeAccessToken(input: {
    jti: string;
    userId: string;
    expiresAtMs: number;
    reason: string;
    nowMs: number;
  }): Promise<void>;
  isAccessTokenRevoked(jti: string, nowMs: number): Promise<boolean>;
}

export const AUTH_REPOSITORY = 'AUTH_REPOSITORY';
