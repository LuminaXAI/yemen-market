/**
 * أنواع التوصيل اليدوي وتحصيل COD (الدفعة 5).
 * تسكن منذ DB-6 جداول shipments / shipment_audit_log /
 * cod_collections / cod_settlements / notifications في PostgreSQL
 * دون تغيير عقد الـ API.
 */

export type ShipmentStatus =
  | 'assigned'
  | 'picked_up'
  | 'on_the_way'
  | 'arrived'
  | 'delivered'
  | 'delivery_failed'
  | 'returned'
  | 'cancelled';

export const SHIPMENT_STATUSES: readonly ShipmentStatus[] = [
  'assigned',
  'picked_up',
  'on_the_way',
  'arrived',
  'delivered',
  'delivery_failed',
  'returned',
  'cancelled',
] as const;

export type AssignmentStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled';

export type CodOutcome = 'full' | 'partial' | 'refused';
export type CodSettlementStatus =
  | 'not_applicable'
  | 'pending'
  | 'partially_collected'
  | 'collected'
  | 'refused'
  | 'settled';

export interface ShipmentAuditEntry {
  action: string;
  actorUserId?: string;
  actorRole?: string;
  fromStatus: ShipmentStatus | null;
  toStatus: ShipmentStatus;
  reason?: string;
  at: string;
}

export interface CodCollection {
  id: string;
  shipmentId: string;
  orderId: string;
  driverUserId: string;
  outcome: CodOutcome;
  amountYer: number;
  currency: 'YER';
  reason?: string;
  recordedByUserId: string;
  recordedByRole: string;
  idempotencyKey?: string;
  createdAt: string;
}

/** صف دفتر تسوية COD: توريد نقد واحد من السائق للإدارة (DB-6). */
export interface CodSettlement {
  id: string;
  shipmentId: string;
  orderId: string;
  driverUserId: string;
  amountYer: number;
  currency: 'YER';
  note?: string;
  recordedByUserId: string;
  recordedByRole: string;
  idempotencyKey?: string;
  createdAt: string;
}

export type FinancialEntryType =
  | 'cod_collection'
  | 'cod_settlement'
  | 'seller_gross_sale'
  | 'platform_commission'
  | 'seller_net_payable'
  | 'customer_refund_due'
  | 'reversal'
  | 'manual_transfer_received'
  | 'manual_transfer_refund_paid'
  | 'customer_refund_paid'
  | 'seller_payout_paid'
  | 'seller_debit_due'
  | 'seller_debit_repaid'
  | 'delivery_fee_seller_charge'
  | 'delivery_fee_platform_cost'
  | 'platform_coupon_discount'
  | 'platform_coupon_delivery_cost'
  | 'platform_loyalty_discount'
  | 'coupon_delivery_fee_seller_charge';

/** حركة دفتر مالي موحّد لا تُعدَّل؛ العكس حركة جديدة مرتبطة بالأصل. */
export interface FinancialLedgerEntry {
  id: string;
  entryType: FinancialEntryType;
  partyType: 'seller' | 'driver' | 'customer' | 'platform';
  partyId: string;
  sellerId?: string;
  driverUserId?: string;
  customerId?: string;
  orderId?: string;
  shipmentId?: string;
  collectionId?: string;
  paymentId?: string;
  settlementId?: string;
  sellerPayableId?: string;
  sellerSettlementId?: string;
  returnId?: string;
  disputeId?: string;
  refundId?: string;
  reversalOfId?: string;
  amountYer: number;
  currency: 'YER';
  idempotencyKey: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CommissionRule {
  id: string;
  sellerId?: string;
  percentBps: number;
  fixedYer: number;
  isActive: boolean;
  effectiveFrom: string;
  effectiveUntil?: string;
  assumptionNote?: string;
}

export interface OutboxEvent {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  recipientUserId: string;
  recipientRole: string;
  orderId?: string;
  shipmentId?: string;
  dedupeKey: string;
  status: 'pending' | 'processing' | 'processed' | 'failed';
  attempts: number;
  processedAt?: string;
  createdAt: string;
}

export interface Shipment {
  id: string;
  orderId: string;
  orderNumber: string;
  providerCode: string;
  /** مرجع خارجي عند ربط شركة حقيقية؛ في اليدوي هو معرّف الشحنة نفسه. */
  providerRef?: string;
  isDemoProvider: boolean;
  driverUserId: string;
  assignmentStatus: AssignmentStatus;
  assignmentNote?: string;
  rejectionReason?: string;
  status: ShipmentStatus;
  statusTimestamps: Partial<Record<ShipmentStatus, string>>;
  failureReason?: string;
  /** مفاتيح تخزين اختيارية موسومة — لا رفع صور حقيقي بعد (S3 لاحقاً). */
  proofPhotoKey?: string;
  signatureKey?: string;
  proofIsDemo?: boolean;
  deliveryProofMethod?: 'otp' | 'admin_confirmation';
  deliveryProofNote?: string;
  /** بصمة OTP التسليم؛ في PostgreSQL النص مشفّر AES-GCM لا صريح،
   * ويُفك داخلياً لعرضه لصاحب الطلب وحده في التتبع. */
  deliveryOtpHash: string;
  deliveryOtpPlainForCustomer: string;
  deliveryOtpAttempts: number;
  deliveryOtpMaxAttempts: number;
  deliveryOtpVerifiedAt?: string;
  codDueYer: number;
  codCollectedYer: number;
  codSettledYer: number;
  codSettlementStatus: CodSettlementStatus;
  codShortfallReason?: string;
  parcelReceivedAt?: string;
  parcelReceivedCount?: number;
  parcelExpectedCount?: number;
  /** الدفعة 163: محاولات تواصل السائق بالعميل. */
  contactAttemptCount?: number;
  lastContactOutcome?: string;
  lastContactAttemptAt?: string;
  /** الدفعة 172: دقائق وصول متوقعة معلنة من السائق. */
  arrivalEtaMinutes?: number | null;
  arrivalEtaUpdatedAt?: string | null;
  arrivalEtaCount?: number;
  /** الدفعة 177: تقييم العميل للسائق بعد التسليم. */
  driverRating?: number | null;
  driverRatingTags?: string[];
  driverRatingAt?: string | null;
  driverRatingCount?: number;
  currency: 'YER';
  /** تزامن متفائل داخلي (DB-6): يزيد مع كل كتابة شحنة. */
  version: number;
  auditLog: ShipmentAuditEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface NotificationEvent {
  id: string;
  userId: string;
  role: string;
  type: string;
  titleAr: string;
  titleEn: string;
  orderId?: string;
  orderNumber?: string;
  shipmentId?: string;
  channel: 'in_app';
  /** لا إرسال FCM فعلي بعد — سجل جاهز للربط عند توفر مفاتيح Firebase. */
  fcmStatus: 'not_configured';
  readAt?: string;
  createdAt: string;
}
