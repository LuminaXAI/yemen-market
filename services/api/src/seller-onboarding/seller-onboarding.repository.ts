import {
  SellerApplication,
  SellerApplicationStatus,
  SubmitSellerApplicationInput,
} from './seller-onboarding.types';

/**
 * حدّ بيانات طلبات انضمام البائعين: التنفيذ الوحيد PostgreSQL/Prisma.
 * كل قرار (تقديم/اعتماد/رفض/إيقاف/إعادة تفعيل) معاملة قاعدة واحدة
 * تشمل الطلب والتدقيق وحدث Outbox، والاعتماد يشمل إنشاء المتجر
 * وربط دور المستخدم — فشل أي جزء يرجع بالكل.
 */
export const SELLER_ONBOARDING_REPOSITORY = Symbol(
  'SELLER_ONBOARDING_REPOSITORY',
);

/** نقاط حقن فشل للاختبارات فقط (نفس نمط OrderTxTestHooks). */
export interface SellerOnboardingTxTestHooks {
  afterSellerCreated?: () => void | Promise<void>;
  afterUserLinked?: () => void | Promise<void>;
  beforeOutbox?: () => void | Promise<void>;
}

export type SubmitOutcome =
  | { status: 'ok'; application: SellerApplication }
  | { status: 'already_seller' }
  | { status: 'active_exists' }
  | { status: 'slug_taken' }
  | { status: 'name_taken' }
  | { status: 'district_not_found' }
  | { status: 'category_not_found' };

export type DecisionOutcome =
  | { status: 'ok'; application: SellerApplication }
  | { status: 'not_found' }
  | { status: 'invalid_state'; current: SellerApplicationStatus }
  | { status: 'slug_taken' }
  | { status: 'name_taken' }
  | { status: 'user_not_customer' };

export interface SellerOnboardingRepository {
  submit(
    userId: string,
    input: SubmitSellerApplicationInput,
  ): Promise<SubmitOutcome>;
  latestForUser(userId: string): Promise<SellerApplication | null>;
  /** تعديل طلب معلق لصاحبه فقط قبل القرار، بتدقيق updated. */
  updatePending(
    userId: string,
    input: SubmitSellerApplicationInput,
  ): Promise<SubmitOutcome | { status: 'not_pending' }>;
  list(status?: SellerApplicationStatus): Promise<SellerApplication[]>;
  getById(id: string): Promise<SellerApplication | null>;
  approve(
    applicationId: string,
    adminUserId: string,
    testHooks?: SellerOnboardingTxTestHooks,
  ): Promise<DecisionOutcome>;
  reject(
    applicationId: string,
    adminUserId: string,
    reasonAr: string,
    reasonEn?: string,
  ): Promise<DecisionOutcome>;
  suspend(
    applicationId: string,
    adminUserId: string,
    reasonAr: string,
    reasonEn?: string,
  ): Promise<DecisionOutcome>;
  reactivate(
    applicationId: string,
    adminUserId: string,
  ): Promise<DecisionOutcome>;
}
