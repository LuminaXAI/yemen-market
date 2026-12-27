/**
 * أنواع تسجيل البائع ذاتياً واعتماد الإدارة (الدفعة 9).
 * الطلب وحالاته وتدقيقه في PostgreSQL وحده؛ الاعتماد ينشئ متجراً
 * ويربط دور المستخدم به بمعاملة واحدة، والإيقاف يمنع النشر ويخفي
 * المنتجات من الكتالوج العام حتى إعادة التفعيل.
 */

export type SellerApplicationStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'suspended';

export const SELLER_APPLICATION_STATUSES: readonly SellerApplicationStatus[] =
  ['pending', 'approved', 'rejected', 'suspended'] as const;

export type SellerApplicationAction =
  | 'submitted'
  | 'updated'
  | 'approved'
  | 'rejected'
  | 'suspended'
  | 'reactivated';

export interface SellerApplicationAuditEntry {
  action: SellerApplicationAction;
  actorUserId: string;
  actorRole: string;
  fromStatus: SellerApplicationStatus | null;
  toStatus: SellerApplicationStatus;
  reasonAr?: string;
  reasonEn?: string;
  at: string;
}

export interface SellerApplication {
  id: string;
  userId: string;
  storeNameAr: string;
  storeNameEn: string;
  /** رابط المتجر الفريد، مثال: alnoor-store */
  slug: string;
  governorateCode: string;
  districtCode: string;
  neighborhoodId?: string;
  contactName?: string;
  contactPhone: string;
  descriptionAr: string;
  descriptionEn: string;
  /** تصنيف المتجر الرئيسي. */
  categoryId: string | null;
  status: SellerApplicationStatus;
  /** المتجر المنشأ عند الاعتماد؛ null قبل ذلك وبعد الرفض. */
  sellerId: string | null;
  decisionReasonAr?: string;
  decisionReasonEn?: string;
  reviewedByUserId?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
  audit?: SellerApplicationAuditEntry[];
}

export interface SubmitSellerApplicationInput {
  storeNameAr: string;
  storeNameEn: string;
  slug: string;
  governorateCode: string;
  districtCode: string;
  neighborhoodId?: string;
  contactName?: string;
  contactPhone: string;
  descriptionAr: string;
  descriptionEn: string;
  categoryId: string;
}
