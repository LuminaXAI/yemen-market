import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import {
  DELIVERY_REPOSITORY,
  DeliveryRepository,
} from '../delivery/delivery.repository';
import {
  ALLOWED_IMAGE_MIME,
  MAX_IMAGE_BYTES,
  processProductImage,
} from '../product-images/image-processing';
import { StorageAdapter } from '../product-images/storage.adapter';
import { loadReturnFeePolicy } from '../delivery-fees/delivery-fee-resolver';
import { applyStockAlertTransitions } from '../inventory/stock-alerts';
import {
  captureFavoriteStockBefore,
  enqueueFavoriteBackInStockTransitions,
} from '../discovery/favorite-alerts';
import { adjustLoyaltyForRefund } from '../loyalty/loyalty-ledger';
import { reverseReferralForRefund } from '../referrals/referral-ledger';
import {
  creditWalletRefund,
  walletCapturedYer,
  walletRefundShare,
} from '../wallet/wallet-ledger';
import { bearerForReturnReason } from '../delivery-fees/delivery-fees.types';
import {
  applySellerDeliveryFeeCharge,
  applySellerRefund,
  couponRefundShares,
  freezePayableAmount,
  lockPayableById,
  lockPayableForOrderSeller,
  unfreezePayableAmount,
} from './after-sales.finance';
import {
  Actor,
  TX_OPTIONS,
  Tx,
  assertSeparation,
  auditAfterSales,
  bad,
  caseRecipients,
  conflict,
  enqueueAfterSalesNotifications,
  enumOf,
  idempotencyOf,
  idempotentReplay,
  intOf,
  isRecord,
  loadPolicy,
  notFound,
  optionalText,
  reasonOf,
  rejectUnknown,
  requiredText,
  stringArray,
} from './after-sales.shared';
import { EvidenceSigningService } from './evidence-signing';
import { cleanQuestionText } from '../product-questions/question-text';
import {
  pickupInclude, presentPickupTask, unfreezeReturnPayable,
} from './return-pickup.shared';

export const EVIDENCE_STORAGE_ADAPTER = Symbol('EVIDENCE_STORAGE_ADAPTER');
const MAX_EVIDENCE_PER_CASE = 10;
const REVIEW_EDIT_WINDOW_DAYS = 30;

export interface AfterSalesTxTestHooks {
  /** حقن فشل اختباري داخل معاملة قرار مالي؛ لا يُمرَّر من API. */
  afterRefundLedgerWritten?: () => void | Promise<void>;
  afterDecisionWritten?: () => void | Promise<void>;
}

const reviewInclude = {
  customer: { select: { id: true, nameAr: true } },
  product: { select: { id: true, nameAr: true, nameEn: true, sellerId: true } },
  seller: { select: { id: true, nameAr: true, nameEn: true } },
  order: { select: { id: true, orderNumber: true } },
  reports: { orderBy: { seq: 'asc' } },
  // الدفعة 65: عدّاد «مفيد» مجمل فقط، بلا هويات مصوّتين.
  _count: { select: { helpfulVotes: true } },
} satisfies Prisma.ProductReviewInclude;
type ReviewRow = Prisma.ProductReviewGetPayload<{ include: typeof reviewInclude }>;

const disputeInclude = {
  order: {
    select: {
      id: true, orderNumber: true, status: true, paymentMethod: true,
      totalYer: true, customerId: true, customerName: true, phone: true,
      items: { orderBy: { seq: 'asc' } },
    },
  },
  seller: { select: { id: true, nameAr: true, nameEn: true } },
  messages: { orderBy: { seq: 'asc' } },
  refunds: { orderBy: { seq: 'asc' } },
} satisfies Prisma.DisputeInclude;
type DisputeRow = Prisma.DisputeGetPayload<{ include: typeof disputeInclude }>;

const returnInclude = {
  order: {
    select: {
      id: true, orderNumber: true, status: true, paymentMethod: true,
      totalYer: true, customerId: true, customerName: true, phone: true,
      governorateCode: true, districtCode: true, address: true, notes: true,
      snapshotRecipientName: true, snapshotPhone: true,
      snapshotGovernorateCode: true, snapshotDistrictCode: true,
      snapshotNeighborhood: true, snapshotStreet: true,
      snapshotLandmark: true, snapshotNotes: true,
    },
  },
  seller: { select: { id: true, nameAr: true, nameEn: true } },
  items: {
    orderBy: { seq: 'asc' },
    include: {
      orderItem: {
        select: {
          id: true, productNameAr: true, productNameEn: true,
          variantNameAr: true, variantNameEn: true, quantity: true,
        },
      },
    },
  },
  refunds: { orderBy: { seq: 'asc' } },
} satisfies Prisma.ReturnRequestInclude;
type ReturnRow = Prisma.ReturnRequestGetPayload<{ include: typeof returnInclude }>;

const refundInclude = {
  order: { select: { id: true, orderNumber: true, paymentMethod: true, totalYer: true } },
  seller: { select: { id: true, nameAr: true, nameEn: true } },
} satisfies Prisma.RefundInclude;
type RefundRow = Prisma.RefundGetPayload<{ include: typeof refundInclude }>;

/**
 * مراجعات ومنازعات وإرجاعات واستردادات (الدفعة 13) على PostgreSQL.
 * مراجعة مشترٍ استلم فعلياً فقط، منازعة معزولة لكل بائع بتجميد
 * مستحق، إرجاع بفحص ومخزون للصالح فقط، واسترداد منفصل باعتماد
 * وتنفيذ موثقين وبدفتر عكسي وOutbox داخل معاملة القرار. العمولة
 * 0% افتراض صريح، ولا رد آلي بنكي ولا حذف صامت لأي حدث.
 */
@Injectable()
export class AfterSalesService {
  private readonly logger = new Logger(AfterSalesService.name);
  testHooks?: AfterSalesTxTestHooks;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EVIDENCE_STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly signing: EvidenceSigningService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly deliveryRepository: DeliveryRepository,
  ) {}

  private async processOutboxInline(): Promise<void> {
    if (process.env.OUTBOX_INLINE_PROCESSING === 'false') return;
    try {
      await this.deliveryRepository.processOutbox({
        limit: 50,
        workerId: `after-sales-outbox-${randomUUID()}`,
        nowMs: Date.now(),
      });
    } catch (error) {
      this.logger.warn(`after-sales outbox inline deferred: ${String(error)}`);
    }
  }

  // ---------- مساعدات طلب وتسليم ودفع فعلي ----------

  private async lockOrder(tx: Tx, orderId: string) {
    const rows = await tx.$queryRaw<{
      id: string; customer_id: string; order_number: string; status: string;
      payment_method: string; total_yer: number; wallet_paid_yer: number;
      subtotal_yer: number;
      discount_yer: number; delivery_fee_yer: number;
      return_fee_policy_version: number | null;
      return_fee_bearer_customer_fault: string | null;
      return_fee_bearer_seller_fault: string | null;
      return_fee_bearer_platform_fault: string | null;
      return_fee_bearer_default: string | null;
    }[]>`SELECT "id", "customer_id", "order_number", "status", "payment_method",
        "total_yer", "wallet_paid_yer", "subtotal_yer", "discount_yer", "delivery_fee_yer",
        "return_fee_policy_version", "return_fee_bearer_customer_fault",
        "return_fee_bearer_seller_fault", "return_fee_bearer_platform_fault",
        "return_fee_bearer_default"
      FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    return rows[0] ?? null;
  }

  private async deliveredAt(tx: Tx, orderId: string): Promise<Date | null> {
    const payable = await tx.sellerPayable.findFirst({
      where: { orderId },
      orderBy: { deliveredAt: 'asc' },
      select: { deliveredAt: true },
    });
    if (payable) return payable.deliveredAt;
    const shipment = await tx.shipment.findFirst({
      where: { orderId, status: 'delivered' },
      orderBy: { seq: 'desc' },
      select: { statusTimestamps: true, updatedAt: true },
    });
    if (!shipment) return null;
    const stamps = (shipment.statusTimestamps ?? {}) as Record<string, unknown>;
    const delivered = stamps.delivered;
    return typeof delivered === 'string' ? new Date(delivered) : shipment.updatedAt;
  }

  /**
   * المدفوع فعلياً: تحصيل COD للباقي أو تحويل معتمد للباقي،
   * مضافاً إليه مبلغ محفظة ملتقط عند التسليم (الدفعة 46)،
   * لا إجمالي الطلب ولا حجز لم يُلتقط.
   */
  private async paidActualYer(
    tx: Tx, orderId: string, paymentMethod: string,
  ): Promise<{ paidYer: number; paymentId: string | null }> {
    const walletYer = await walletCapturedYer(tx, orderId);
    if (paymentMethod === 'manual_transfer') {
      const payment = await tx.orderPayment.findUnique({ where: { orderId } });
      if (!payment || !['APPROVED', 'REFUND_PENDING', 'REFUNDED'].includes(payment.status)) {
        return { paidYer: walletYer, paymentId: payment?.id ?? null };
      }
      return { paidYer: payment.amountYer + walletYer, paymentId: payment.id };
    }
    const collected = await tx.codCollection.aggregate({
      where: { orderId, outcome: { in: ['full', 'partial'] } },
      _sum: { amountYer: true },
    });
    return {
      paidYer: (collected._sum.amountYer ?? 0) + walletYer,
      paymentId: null,
    };
  }

  private async auditTrail(entityType: string, entityId: string) {
    const rows = await this.prisma.afterSalesAuditLog.findMany({
      where: { entityType, entityId },
      orderBy: { seq: 'asc' },
    });
    return rows.map((a) => ({
      id: a.id, action: a.action, actorUserId: a.actorUserId,
      actorRole: a.actorRole, fromStatus: a.fromStatus, toStatus: a.toStatus,
      ...(a.reason ? { reason: a.reason } : {}),
      metadata: a.metadata, at: a.at.toISOString(),
    }));
  }

  // ---------- سياسة ما بعد البيع ----------

  private presentPolicy(row: Prisma.AfterSalesPolicyGetPayload<Record<string, never>>) {
    return {
      disputeWindowDays: row.disputeWindowDays,
      returnWindowDays: row.returnWindowDays,
      sellerResponseHours: row.sellerResponseHours,
      excludedCategoryIds: stringArray(row.excludedCategoryIds),
      excludedProductIds: stringArray(row.excludedProductIds),
      updatedByUserId: row.updatedByUserId,
      updateReason: row.updateReason,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
      noteAr: 'المهل والاستثناءات قرار إدارة قابل للضبط؛ لا يُفترض أن كل المنتجات قابلة للإرجاع',
    };
  }

  async getPolicy() {
    const row = await this.prisma.$transaction((tx) => loadPolicy(tx));
    return this.presentPolicy(row);
  }

  async updatePolicy(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'disputeWindowDays', 'returnWindowDays', 'sellerResponseHours',
      'excludedCategoryIds', 'excludedProductIds', 'reason',
    ]);
    const reason = reasonOf(dto);
    const days = (v: unknown, code: string) => {
      const n = intOf(v, code, 'المهلة بالأيام غير صالحة', 'Window in days is invalid');
      if (n < 1 || n > 90) throw bad(code, 'المهلة بين 1 و90 يوماً', 'Window must be 1-90 days');
      return n;
    };
    const idList = (v: unknown, code: string): string[] => {
      if (!Array.isArray(v) || v.length > 500
        || v.some((x) => typeof x !== 'string' || x.trim().length === 0 || x.length > 128)) {
        throw bad(code, 'قائمة الاستثناءات غير صالحة', 'Exclusion list is invalid');
      }
      return [...new Set(v.map((x) => (x as string).trim()))];
    };
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await loadPolicy(tx);
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "after_sales_policy" WHERE "id" = 'default' FOR UPDATE`;
      if (locked.length === 0) throw new Error('After-sales policy missing');
      const data: Prisma.AfterSalesPolicyUpdateInput = {
        updatedByUserId: user.userId, updateReason: reason,
        version: { increment: 1 }, updatedAt: now,
      };
      if (dto.disputeWindowDays !== undefined) {
        data.disputeWindowDays = days(dto.disputeWindowDays, 'INVALID_DISPUTE_WINDOW');
      }
      if (dto.returnWindowDays !== undefined) {
        data.returnWindowDays = days(dto.returnWindowDays, 'INVALID_RETURN_WINDOW');
      }
      if (dto.sellerResponseHours !== undefined) {
        const hours = intOf(dto.sellerResponseHours, 'INVALID_RESPONSE_HOURS',
          'مهلة الرد بالساعات غير صالحة', 'Response hours are invalid');
        if (hours < 1 || hours > 720) {
          throw bad('INVALID_RESPONSE_HOURS', 'مهلة الرد بين 1 و720 ساعة', 'Response window must be 1-720 hours');
        }
        data.sellerResponseHours = hours;
      }
      if (dto.excludedCategoryIds !== undefined) {
        const ids = idList(dto.excludedCategoryIds, 'INVALID_EXCLUDED_CATEGORIES');
        const found = await tx.category.count({ where: { id: { in: ids } } });
        if (found !== ids.length) {
          throw bad('EXCLUDED_CATEGORY_NOT_FOUND', 'تصنيف مستثنى غير موجود', 'Excluded category not found');
        }
        data.excludedCategoryIds = ids;
      }
      if (dto.excludedProductIds !== undefined) {
        const ids = idList(dto.excludedProductIds, 'INVALID_EXCLUDED_PRODUCTS');
        const found = await tx.product.count({ where: { id: { in: ids } } });
        if (found !== ids.length) {
          throw bad('EXCLUDED_PRODUCT_NOT_FOUND', 'منتج مستثنى غير موجود', 'Excluded product not found');
        }
        data.excludedProductIds = ids;
      }
      const row = await tx.afterSalesPolicy.update({ where: { id: 'default' }, data });
      await auditAfterSales(tx, {
        entityType: 'policy', entityId: 'default', action: 'policy_updated',
        actor: user, reason, now,
        metadata: {
          disputeWindowDays: row.disputeWindowDays,
          returnWindowDays: row.returnWindowDays,
          sellerResponseHours: row.sellerResponseHours,
          excludedCategoryIds: stringArray(row.excludedCategoryIds),
          excludedProductIds: stringArray(row.excludedProductIds),
        },
      });
      return row;
    }, TX_OPTIONS);
    return this.presentPolicy(saved);
  }

  // ---------- المراجعات ----------

  private presentReview(row: ReviewRow, audience: 'public' | 'customer' | 'seller' | 'admin') {
    return {
      id: row.id,
      productId: row.productId,
      productNameAr: row.product.nameAr, productNameEn: row.product.nameEn,
      sellerId: row.sellerId,
      sellerNameAr: row.seller.nameAr, sellerNameEn: row.seller.nameEn,
      orderId: audience === 'public' ? undefined : row.orderId,
      orderNumber: audience === 'public' ? undefined : row.order.orderNumber,
      customerDisplayName: row.customer.nameAr?.trim() || 'عميل موثّق',
      verifiedPurchase: true,
      helpfulCount: row._count.helpfulVotes,
      rating: row.rating,
      comment: row.comment,
      status: row.status,
      editedCount: row.editedCount,
      // الدفعة 86: رد البائع عام مع المنشورة وحدها؛ المخفية
      // لا يظهر ردها للعامة/العميل، والبائع/الإدارة يريانه.
      sellerReply: row.sellerReplyText
        && (row.status === 'published'
          || audience === 'seller' || audience === 'admin')
        ? {
            text: row.sellerReplyText,
            repliedAt: row.sellerReplyAt?.toISOString() ?? null,
            editedCount: row.sellerReplyEditedCount,
          }
        : null,
      // الدفعة 88: عدّاد حذف الرد ووقته للبائع/الإدارة فقط.
      ...(audience === 'seller' || audience === 'admin'
        ? {
            sellerReplyDeletedCount: row.sellerReplyDeletedCount,
            sellerReplyLastDeletedAt:
              row.sellerReplyLastDeletedAt?.toISOString() ?? null,
          }
        : {}),
      ...(audience === 'public' ? {} : { version: row.version }),
      ...(audience === 'public'
        ? {}
        : { deletedAt: row.deletedAt?.toISOString() ?? null }),
      ...(audience === 'admin' || audience === 'customer'
        ? {
            hiddenReason: row.hiddenReason,
            hiddenAt: row.hiddenAt?.toISOString() ?? null,
          }
        : {}),
      ...(audience === 'admin'
        ? {
            reports: row.reports.map((r) => ({
              id: r.id, category: r.category, details: r.details,
              status: r.status, reporterRole: r.reporterRole,
              decidedAt: r.decidedAt?.toISOString() ?? null,
              decisionReason: r.decisionReason,
              createdAt: r.createdAt.toISOString(),
            })),
          }
        : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listPublicReviews(
    productId: string,
    query: Record<string, string | undefined> = {},
  ) {
    // الدفعة 65: ترتيب معلن اختياري؛ الافتراضي الأحدث كما كان.
    const sort = query.sort ?? 'recent';
    if (sort !== 'recent' && sort !== 'helpful') {
      throw bad('INVALID_REVIEW_SORT', 'ترتيب مراجعات غير صالح',
        'Invalid review sort');
    }
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, status: true, deletedAt: true, seller: { select: { status: true } } },
    });
    if (!product || product.status !== 'published' || product.deletedAt
      || product.seller.status !== 'active') {
      throw notFound('PRODUCT_NOT_FOUND', 'المنتج غير موجود', 'Product not found');
    }
    const [rows, aggregate] = await Promise.all([
      this.prisma.productReview.findMany({
        where: { productId, status: 'published' },
        include: reviewInclude,
        orderBy: sort === 'helpful'
          ? [{ helpfulVotes: { _count: 'desc' } }, { seq: 'desc' }]
          : { seq: 'desc' },
        take: 100,
      }),
      this.prisma.productReview.aggregate({
        where: { productId, status: 'published' },
        _avg: { rating: true }, _count: { _all: true },
      }),
    ]);
    return {
      productId,
      sort,
      ratingAverage: aggregate._avg.rating
        ? Math.round(aggregate._avg.rating * 10) / 10 : null,
      ratingCount: aggregate._count._all,
      reviews: rows.map((r) => this.presentReview(r, 'public')),
    };
  }

  async createReview(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['orderId', 'productId', 'rating', 'comment']);
    const orderId = requiredText(dto.orderId, 1, 128, 'ORDER_REQUIRED',
      'الطلب مطلوب لمراجعة موثقة', 'Order is required for a verified review');
    const productId = requiredText(dto.productId, 1, 128, 'PRODUCT_REQUIRED',
      'المنتج مطلوب', 'Product is required');
    const rating = intOf(dto.rating, 'INVALID_RATING',
      'التقييم من 1 إلى 5 نجوم', 'Rating must be 1 to 5 stars');
    if (rating < 1 || rating > 5) {
      throw bad('INVALID_RATING', 'التقييم من 1 إلى 5 نجوم', 'Rating must be 1 to 5 stars');
    }
    const comment = optionalText(dto.comment, 1000, 'INVALID_COMMENT',
      'التعليق طويل جداً', 'Comment is too long');
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const order = await this.lockOrder(tx, orderId);
      // غير المشتري أو طلب غيره: 404 بلا كشف وجود الطلب.
      if (!order || order.customer_id !== user.userId) {
        throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      }
      if (order.status !== 'delivered') {
        throw conflict('REVIEW_REQUIRES_DELIVERED_ORDER',
          'لا مراجعة إلا بعد استلام الطلب فعلياً',
          'Reviews require a delivered order');
      }
      const item = await tx.orderItem.findFirst({
        where: { orderId, productId },
        orderBy: { seq: 'asc' },
      });
      if (!item || !item.sellerId) {
        throw conflict('PRODUCT_NOT_IN_ORDER',
          'هذا المنتج ليس في طلبك المسلّم فلا مراجعة موثقة له',
          'This product is not in your delivered order');
      }
      if (user.sellerId && user.sellerId === item.sellerId) {
        throw conflict('SELLER_CANNOT_REVIEW_OWN_PRODUCT',
          'البائع لا يراجع منتجه', 'A seller cannot review their own product');
      }
      const existing = await tx.productReview.findUnique({
        where: {
          customerId_productId_orderId: {
            customerId: user.userId, productId, orderId,
          },
        },
        select: { id: true, status: true, hiddenAt: true },
      });
      // الدفعة 136: محذوفة منشورة سابقاً تُبعث بمراجعة
      // جديدة؛ محذوفة كانت مخفية بإشراف لا تُبعث تجاوزاً له.
      if (existing && existing.status !== 'deleted') {
        throw conflict('REVIEW_ALREADY_EXISTS',
          'لديك مراجعة لهذا المنتج من هذا الطلب؛ عدّلها بدل تكرارها',
          'You already reviewed this product from this order; edit it instead');
      }
      if (existing && existing.hiddenAt) {
        throw conflict('REVIEW_HIDDEN',
          'مراجعة مخفية بقرار إدارة لا تُعاد كتابتها حتى تُستعاد',
          'A review hidden by admin cannot be rewritten until restored');
      }
      const review = existing
        ? await tx.productReview.update({
          where: { id: existing.id },
          data: {
            rating, comment: comment ?? null, status: 'published',
            deletedAt: null, sellerReplyText: null,
            sellerReplyAt: null, version: { increment: 1 },
            updatedAt: now,
          },
          include: reviewInclude,
        })
        : await tx.productReview.create({
          data: {
            id: randomUUID(), customerId: user.userId, productId,
            sellerId: item.sellerId, orderId, orderItemId: item.id,
            rating, comment: comment ?? null, status: 'published',
            createdAt: now, updatedAt: now,
          },
          include: reviewInclude,
        });
      await auditAfterSales(tx, {
        entityType: 'review', entityId: review.id, action: 'review_created',
        actor: user, toStatus: 'published', now,
        metadata: {
          orderId, productId, sellerId: item.sellerId, rating,
          ...(existing ? { recreatedAfterDelete: true } : {}),
        },
      });
      const recipients = await caseRecipients(tx, { sellerId: item.sellerId });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'review', aggregateId: review.id, type: 'product_review_created',
        titleAr: 'وصلت مراجعة موثقة جديدة على منتجك',
        titleEn: 'A new verified review was posted on your product',
        recipients, orderId, orderNumber: order.order_number,
        dedupeSuffix: existing
          ? `recreated-${review.version}` : 'created', now,
      });
      return review;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentReview(saved, 'customer');
  }

  async listMyReviews(user: AuthPrincipal) {
    const rows = await this.prisma.productReview.findMany({
      where: { customerId: user.userId, status: { not: 'deleted' } },
      include: reviewInclude, orderBy: { seq: 'desc' }, take: 200,
    });
    return rows.map((r) => this.presentReview(r, 'customer'));
  }

  async listSellerReviews(user: AuthPrincipal) {
    if (!user.sellerId) return [];
    const rows = await this.prisma.productReview.findMany({
      where: { sellerId: user.sellerId, status: { not: 'deleted' } },
      include: reviewInclude, orderBy: { seq: 'desc' }, take: 200,
    });
    return rows.map((r) => this.presentReview(r, 'seller'));
  }

  async listAdminReviews(query: Record<string, string | undefined>) {
    const where: Prisma.ProductReviewWhereInput = {};
    if (query.status) {
      if (!['published', 'hidden', 'deleted'].includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة مراجعة غير صالحة', 'Invalid review status');
      }
      where.status = query.status;
    }
    if (query.productId) where.productId = query.productId;
    if (query.sellerId) where.sellerId = query.sellerId;
    const rows = await this.prisma.productReview.findMany({
      where, include: reviewInclude, orderBy: { seq: 'desc' }, take: 200,
    });
    return rows.map((r) => this.presentReview(r, 'admin'));
  }

  async editReview(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['rating', 'comment']);
    const rating = dto.rating === undefined ? undefined
      : intOf(dto.rating, 'INVALID_RATING', 'التقييم من 1 إلى 5', 'Rating must be 1 to 5');
    if (rating !== undefined && (rating < 1 || rating > 5)) {
      throw bad('INVALID_RATING', 'التقييم من 1 إلى 5', 'Rating must be 1 to 5');
    }
    const comment = dto.comment === undefined ? undefined
      : optionalText(dto.comment, 1000, 'INVALID_COMMENT', 'التعليق طويل جداً', 'Comment is too long') ?? null;
    if (rating === undefined && dto.comment === undefined) {
      throw bad('NOTHING_TO_EDIT', 'لا تعديل محدد', 'Nothing to edit');
    }
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "product_reviews" WHERE "id" = ${id} FOR UPDATE`;
      if (rows.length === 0) throw notFound('REVIEW_NOT_FOUND', 'المراجعة غير موجودة', 'Review not found');
      const review = await tx.productReview.findUniqueOrThrow({
        where: { id }, include: reviewInclude,
      });
      if (review.customerId !== user.userId) {
        throw notFound('REVIEW_NOT_FOUND', 'المراجعة غير موجودة', 'Review not found');
      }
      if (review.status === 'deleted') {
        throw conflict('REVIEW_DELETED',
          'مراجعة محذوفة لا تُعدَّل؛ اكتب مراجعة جديدة من طلبك',
          'A deleted review cannot be edited; write a new one from your order');
      }
      if (review.status === 'hidden') {
        throw conflict('REVIEW_HIDDEN',
          'مراجعة مخفية بقرار إدارة لا تُعدَّل حتى تُستعاد',
          'A review hidden by admin cannot be edited until restored');
      }
      const ageMs = now.getTime() - review.createdAt.getTime();
      if (ageMs > REVIEW_EDIT_WINDOW_DAYS * 86_400_000) {
        throw conflict('REVIEW_EDIT_WINDOW_CLOSED',
          `انتهت مهلة تعديل المراجعة (${REVIEW_EDIT_WINDOW_DAYS} يوماً)`,
          `Review edit window (${REVIEW_EDIT_WINDOW_DAYS} days) has closed`);
      }
      const updated = await tx.productReview.update({
        where: { id },
        data: {
          ...(rating !== undefined ? { rating } : {}),
          ...(dto.comment !== undefined ? { comment } : {}),
          editedCount: { increment: 1 },
          version: { increment: 1 }, updatedAt: now,
        },
        include: reviewInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'review', entityId: id, action: 'review_edited',
        actor: user, fromStatus: review.status, toStatus: updated.status, now,
        metadata: {
          oldRating: review.rating, newRating: updated.rating,
          oldComment: review.comment, newComment: updated.comment,
          editedCount: updated.editedCount,
        },
      });
      return updated;
    }, TX_OPTIONS);
    return this.presentReview(saved, 'customer');
  }


  /**
   * الدفعة 136: حذف العميل لمراجعته حذفاً
   * ناعماً. فحص الكود: إنشاء/تعديل قائمان
   * وحذف العميل لمراجعته غائب فبُني.
   * صاحبها وحده (غيره 404، أدوار خاطئة
   * 403) بجسم صارم فارغ؛ منشورة كانت أو
   * مخفية تُحذف (لا حبس خلف إشراف) مع
   * مسح التعليق ورد البائع وإزالة
   * تصويتات «مفيد» وخروجها من المتوسط
   * والعام وقائمتي العميل والبائع، وبقاء
   * الصف وحقول الإخفاء والبلاغات للإدارة
   * وتدقيق بلا نص محذوف وإشعار داخلي
   * للبائع بلا نص. إعادة الحذف
   * alreadyApplied بلا أثر وتدقيق ثانٍ،
   * وقفل صف المراجعة يسلسل التزامن مع
   * التعديل والإخفاء، وفشل منتصف
   * المعاملة rollback كامل.
   */
  async deleteReview(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, []);
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "product_reviews" WHERE "id" = ${id} FOR UPDATE`;
      const review = await tx.productReview.findUnique({
        where: { id },
      });
      if (!review || review.customerId !== user.userId) {
        throw notFound('REVIEW_NOT_FOUND',
          'المراجعة غير موجودة', 'Review not found');
      }
      if (review.status === 'deleted') {
        return {
          id, status: 'deleted', alreadyApplied: true,
          deletedAt: review.deletedAt?.toISOString() ?? null,
          helpfulVotesRemoved: 0,
        };
      }
      const votes = await tx.reviewHelpfulVote.deleteMany({
        where: { reviewId: id },
      });
      const updated = await tx.productReview.update({
        where: { id },
        data: {
          status: 'deleted', deletedAt: now, comment: null,
          sellerReplyText: null, sellerReplyAt: null,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await auditAfterSales(tx, {
        entityType: 'review', entityId: id,
        action: 'review_deleted_by_customer',
        actor: user, fromStatus: review.status,
        toStatus: 'deleted', now,
        metadata: {
          productId: review.productId, sellerId: review.sellerId,
          rating: review.rating,
          helpfulVotesRemoved: votes.count,
          hadSellerReply: review.sellerReplyText !== null,
          wasHidden: review.status === 'hidden',
        },
      });
      const recipients = await caseRecipients(tx, {
        sellerId: review.sellerId,
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'review', aggregateId: id,
        type: 'product_review_deleted',
        titleAr: 'حذف عميل مراجعته على منتجك',
        titleEn: 'A customer deleted their review on your product',
        recipients, orderId: review.orderId,
        dedupeSuffix: `deleted-${updated.version}`, now,
      });
      return {
        id, status: 'deleted', alreadyApplied: false,
        deletedAt: now.toISOString(),
        helpfulVotesRemoved: votes.count,
      };
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return outcome;
  }

  /**
   * الدفعة 139: حذف العميل كل مراجعاته.
   * فحص الكود: حذف مراجعة واحدة (136)
   * قائم وحذف الكل غائب فبُني تنظيف
   * خصوصية. صاحبها وحده بجسم صارم فارغ؛
   * المنشورة والمخفية تُحذف ناعماً بمسح
   * التعليق ورد البائع وتصويتات «مفيد»
   * وبقاء الصف وحقول الإخفاء والبلاغات
   * للإدارة وتدقيق لكل مراجعة بلا نص
   * وإشعار داخلي لكل بائع بلا نص،
   * والمحذوفة أصلاً ومراجعات غيره لا
   * تُمسّ. فراغ alreadyApplied بلا أثر
   * وتدقيق ثانٍ، وقفل الصفوف مرتبة
   * يسلسل التزامن فأثر واحد، وفشل
   * منتصف المعاملة rollback كامل.
   * إعادة كتابة مخفية محذوفة ممنوعة
   * كما 136 فلا تجاوز إشراف جماعياً.
   */
  async deleteAllMyReviews(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, []);
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "product_reviews"
        WHERE "customer_id" = ${user.userId}
          AND "status" IN ('published', 'hidden')
        ORDER BY "seq" ASC FOR UPDATE`;
      if (locked.length === 0) {
        return {
          deleted: 0, publishedDeleted: 0, hiddenDeleted: 0,
          helpfulVotesRemoved: 0, alreadyApplied: true,
        };
      }
      const reviews = await tx.productReview.findMany({
        where: { id: { in: locked.map((r) => r.id) } },
        orderBy: { seq: 'asc' },
      });
      let helpfulVotesRemoved = 0;
      let publishedDeleted = 0;
      let hiddenDeleted = 0;
      for (const review of reviews) {
        const votes = await tx.reviewHelpfulVote.deleteMany({
          where: { reviewId: review.id },
        });
        helpfulVotesRemoved += votes.count;
        const updated = await tx.productReview.update({
          where: { id: review.id },
          data: {
            status: 'deleted', deletedAt: now, comment: null,
            sellerReplyText: null, sellerReplyAt: null,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        if (review.status === 'hidden') hiddenDeleted += 1;
        else publishedDeleted += 1;
        await auditAfterSales(tx, {
          entityType: 'review', entityId: review.id,
          action: 'reviews_deleted_all_by_customer',
          actor: user, fromStatus: review.status,
          toStatus: 'deleted', now,
          metadata: {
            productId: review.productId, sellerId: review.sellerId,
            rating: review.rating,
            helpfulVotesRemoved: votes.count,
            hadSellerReply: review.sellerReplyText !== null,
            wasHidden: review.status === 'hidden',
            bulkTotal: reviews.length,
          },
        });
        const recipients = await caseRecipients(tx, {
          sellerId: review.sellerId,
        });
        await enqueueAfterSalesNotifications(tx, {
          aggregateType: 'review', aggregateId: review.id,
          type: 'product_review_deleted',
          titleAr: 'حذف عميل مراجعته على منتجك',
          titleEn: 'A customer deleted their review on your product',
          recipients, orderId: review.orderId,
          dedupeSuffix: `deleted-all-${updated.version}`, now,
        });
      }
      return {
        deleted: reviews.length, publishedDeleted, hiddenDeleted,
        helpfulVotesRemoved, alreadyApplied: false,
      };
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return outcome;
  }

  /**
   * الدفعة 86: رد بائع واحد على مراجعة موثقة منشورة
   * لمنتجه، وتعديله لاحقاً. البائع صاحب المنتج وحده
   * (غيره 404، أدوار خاطئة 403 بالمتحكم)، نص منقى
   * بلا تواصل/HTML، عدم تكرار للنص نفسه، وإصدار
   * تفاؤلي مطلوب لأي تغيير فعلي، وتدقيق وإشعار داخلي
   * للعميل صاحب المراجعة بلا هاتف. مراجعة مخفية 409
   * حتى تُستعاد، وبائع موقوف لا يرد. قفل صف المراجعة
   * نفسه يسلسل الرد مع إخفاء الإدارة وتعديل العميل
   * فلا رد بعد إخفاء ملتزم.
   */
  async replyToReview(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['replyText', 'expectedVersion']);
    const cleaned = cleanQuestionText(dto.replyText, 3, 1000);
    if (!('text' in cleaned)) {
      if (cleaned.problem === 'contact') {
        throw bad('CONTACT_INFO_NOT_ALLOWED',
          'لا تُكتب بيانات تواصل في رد البائع؛ التواصل داخل المنصة فقط',
          'Contact details are not allowed in a seller reply');
      }
      if (cleaned.problem === 'html') {
        throw bad('HTML_NOT_ALLOWED',
          'رد البائع نص عادي بلا وسوم HTML',
          'Seller reply must be plain text without HTML tags');
      }
      throw bad('REVIEW_REPLY_INVALID',
        'رد البائع بين 3 و1000 حرفاً',
        'Seller reply must be 3-1000 characters');
    }
    const replyText = cleaned.text;
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0)) {
      throw conflict('REVIEW_VERSION_CONFLICT',
        'إصدار المراجعة غير صالح', 'Invalid review version');
    }
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "product_reviews" WHERE "id" = ${id} FOR UPDATE`;
      const review = await tx.productReview.findUnique({
        where: { id }, include: reviewInclude,
      });
      if (!review || !user.sellerId
        || review.sellerId !== user.sellerId) {
        throw notFound('REVIEW_NOT_FOUND',
          'المراجعة غير موجودة', 'Review not found');
      }
      if (review.status !== 'published') {
        throw conflict('REVIEW_HIDDEN',
          'مراجعة مخفية بقرار إدارة لا يُرد عليها حتى تُستعاد',
          'A review hidden by admin cannot be replied to '
          + 'until restored');
      }
      const seller = await tx.seller.findUnique({
        where: { id: user.sellerId }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw bad('SELLER_SUSPENDED',
          'متجرك موقوف فلا رد على المراجعات؛ تواصل مع الإدارة',
          'Your store is suspended; review replies are blocked',
          HttpStatus.FORBIDDEN);
      }
      if (review.sellerReplyText === replyText) {
        return { review, alreadyApplied: true };
      }
      if (dto.expectedVersion !== review.version) {
        throw conflict('REVIEW_VERSION_CONFLICT',
          'تغيّرت المراجعة؛ حدّث الصفحة ثم أعد المحاولة',
          'Review changed; refresh and retry');
      }
      const isEdit = review.sellerReplyText !== null;
      const updated = await tx.productReview.update({
        where: { id },
        data: {
          sellerReplyText: replyText,
          sellerReplyAt: review.sellerReplyAt ?? now,
          sellerReplyEditedCount: isEdit
            ? { increment: 1 } : review.sellerReplyEditedCount,
          version: { increment: 1 },
          updatedAt: now,
        },
        include: reviewInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'review', entityId: id,
        action: isEdit
          ? 'review_seller_reply_edited' : 'review_seller_replied',
        actor: user, fromStatus: review.status,
        toStatus: updated.status, now,
        metadata: {
          productId: review.productId, sellerId: review.sellerId,
          oldReplyText: review.sellerReplyText,
          newReplyText: replyText,
          sellerReplyEditedCount: updated.sellerReplyEditedCount,
        },
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'review', aggregateId: id,
        type: 'product_review_seller_replied',
        titleAr: isEdit
          ? 'عدّل البائع رده على مراجعتك'
          : 'رد البائع على مراجعتك',
        titleEn: isEdit
          ? 'The seller edited their reply to your review'
          : 'The seller replied to your review',
        recipients: new Map([[review.customerId, 'customer']]),
        orderId: review.orderId,
        orderNumber: review.order.orderNumber,
        dedupeSuffix: `seller-reply-v${updated.version}`,
        now,
      });
      return { review: updated, alreadyApplied: false };
    }, TX_OPTIONS);
    if (!outcome.alreadyApplied) await this.processOutboxInline();
    return {
      ...this.presentReview(outcome.review, 'seller'),
      alreadyApplied: outcome.alreadyApplied,
    };
  }

  /**
   * الدفعة 88: حذف بائع المنتج لرده على مراجعة موثقة.
   * القائم رد/تعديل (86) بلا حذف. بائع المنتج وحده
   * (غيره 404، أدوار خاطئة 403 بالمتحكم)، حذف بلا رد
   * قائم عدم تكرار alreadyApplied بلا أثر، وتغيير
   * فعلي بإصدار تفاؤلي مطلوب وتدقيق بالنص المحذوف
   * وإشعار داخلي للعميل بلا هاتف وبلا نص محذوف.
   * مراجعة مخفية 409 حتى تُستعاد (كقاعدة الرد)،
   * وبائع موقوف لا يحذف، وبعد الحذف رد جديد ممكن
   * بعدّاد تعديل يبدأ صفراً وعدّاد حذف محفوظ.
   * قفل صف المراجعة يسلسل الحذف مع الرد/الإخفاء.
   */
  async deleteReviewReply(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['expectedVersion']);
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion)
        || (dto.expectedVersion as number) < 0)) {
      throw conflict('REVIEW_VERSION_CONFLICT',
        'إصدار المراجعة غير صالح', 'Invalid review version');
    }
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "product_reviews" WHERE "id" = ${id} FOR UPDATE`;
      const review = await tx.productReview.findUnique({
        where: { id }, include: reviewInclude,
      });
      if (!review || !user.sellerId
        || review.sellerId !== user.sellerId) {
        throw notFound('REVIEW_NOT_FOUND',
          'المراجعة غير موجودة', 'Review not found');
      }
      if (review.sellerReplyText === null) {
        return { review, alreadyApplied: true };
      }
      if (review.status !== 'published') {
        throw conflict('REVIEW_HIDDEN',
          'مراجعة مخفية بقرار إدارة لا يُحذف ردها حتى تُستعاد',
          'A review hidden by admin cannot have its reply '
          + 'deleted until restored');
      }
      const seller = await tx.seller.findUnique({
        where: { id: user.sellerId }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw bad('SELLER_SUSPENDED',
          'متجرك موقوف فلا حذف لردود المراجعات؛ تواصل مع الإدارة',
          'Your store is suspended; review reply deletion is blocked',
          HttpStatus.FORBIDDEN);
      }
      if (dto.expectedVersion !== review.version) {
        throw conflict('REVIEW_VERSION_CONFLICT',
          'تغيّرت المراجعة؛ حدّث الصفحة ثم أعد المحاولة',
          'Review changed; refresh and retry');
      }
      const updated = await tx.productReview.update({
        where: { id },
        data: {
          sellerReplyText: null,
          sellerReplyAt: null,
          sellerReplyEditedCount: 0,
          sellerReplyDeletedCount: { increment: 1 },
          sellerReplyLastDeletedAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
        include: reviewInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'review', entityId: id,
        action: 'review_seller_reply_deleted',
        actor: user, fromStatus: review.status,
        toStatus: updated.status, now,
        metadata: {
          productId: review.productId, sellerId: review.sellerId,
          deletedReplyText: review.sellerReplyText,
          deletedReplyEditedCount: review.sellerReplyEditedCount,
          sellerReplyDeletedCount: updated.sellerReplyDeletedCount,
        },
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'review', aggregateId: id,
        type: 'product_review_seller_reply_deleted',
        titleAr: 'حذف البائع رده على مراجعتك',
        titleEn: 'The seller deleted their reply to your review',
        recipients: new Map([[review.customerId, 'customer']]),
        orderId: review.orderId,
        orderNumber: review.order.orderNumber,
        dedupeSuffix: `seller-reply-deleted-v${updated.version}`,
        now,
      });
      return { review: updated, alreadyApplied: false };
    }, TX_OPTIONS);
    if (!outcome.alreadyApplied) await this.processOutboxInline();
    return {
      ...this.presentReview(outcome.review, 'seller'),
      alreadyApplied: outcome.alreadyApplied,
    };
  }

  /**
   * الدفعة 133: حذف البائع النشط كل ردوده على
   * مراجعات منتجاته المنشورة دفعة واحدة بسبب موثق.
   * فحص الكود: رد/تعديل (86) وحذف رد واحد (88)
   * قائمان، وحذف الكل غائب فبُني. جسم صارم
   * {reason} إلزامي، وردود المراجعات المخفية
   * بإخفاء إدارة تُتخطى صراحة بلا مساس حتى
   * تُستعاد (كقاعدة الحذف الواحد)، وردود بائع
   * آخر والمراجعات نفسها وتقييمها لا تُمسّ.
   * تدقيق لكل مراجعة بالسبب وعدّادات فقط بلا
   * نص محذوف، وإشعار داخلي لكل عميل بلا نص،
   * وفراغ alreadyApplied بلا أثر وبلا تدقيق
   * ثانٍ. قفل حذف-الكل وقفل صفوف المراجعات
   * مرتبة بالمعرّف يسلسلان التزامن، وفشل منتصف
   * المعاملة rollback للحذف وتدقيقه وإشعاره.
   */
  async deleteAllReviewReplies(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason']);
    const reason = reasonOf(dto);
    if (!user.sellerId) {
      throw bad('SELLER_STORE_NOT_LINKED',
        'حسابك غير مرتبط بمتجر بائع',
        'Your account is not linked to a seller store',
        HttpStatus.FORBIDDEN);
    }
    const sellerId = user.sellerId;
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-review-replies-delete-all:' + sellerId}))`;
      const seller = await tx.seller.findUnique({
        where: { id: sellerId }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw bad('SELLER_SUSPENDED',
          'متجرك موقوف فلا حذف جماعي لردود المراجعات؛ تواصل مع الإدارة',
          'Your store is suspended; bulk review reply deletion is blocked',
          HttpStatus.FORBIDDEN);
      }
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "product_reviews"
        WHERE "seller_id" = ${sellerId}
          AND "seller_reply_text" IS NOT NULL
        ORDER BY "id" ASC FOR UPDATE`;
      const ids = locked.map((r) => r.id);
      const reviews = ids.length ? await tx.productReview.findMany({
        where: { id: { in: ids } }, orderBy: { id: 'asc' },
        select: {
          id: true, customerId: true, productId: true,
          orderId: true, status: true,
          sellerReplyEditedCount: true,
          order: { select: { orderNumber: true } },
        },
      }) : [];
      const items: { reviewId: string; outcome: string }[] = [];
      let deletedCount = 0; let skippedHiddenCount = 0;
      for (const review of reviews) {
        if (review.status !== 'published') {
          skippedHiddenCount += 1;
          items.push({ reviewId: review.id, outcome: 'skipped_hidden' });
          continue;
        }
        const updated = await tx.productReview.update({
          where: { id: review.id },
          data: {
            sellerReplyText: null, sellerReplyAt: null,
            sellerReplyEditedCount: 0,
            sellerReplyDeletedCount: { increment: 1 },
            sellerReplyLastDeletedAt: now,
            version: { increment: 1 }, updatedAt: now,
          },
          select: { version: true, sellerReplyDeletedCount: true },
        });
        await auditAfterSales(tx, {
          entityType: 'review', entityId: review.id,
          action: 'review_seller_replies_deleted_all',
          actor: user, fromStatus: review.status,
          toStatus: review.status, reason, now,
          metadata: {
            productId: review.productId, sellerId,
            deletedReplyEditedCount: review.sellerReplyEditedCount,
            sellerReplyDeletedCount: updated.sellerReplyDeletedCount,
            bulk: true,
          },
        });
        await enqueueAfterSalesNotifications(tx, {
          aggregateType: 'review', aggregateId: review.id,
          type: 'product_review_seller_reply_deleted',
          titleAr: 'حذف البائع رده على مراجعتك',
          titleEn: 'The seller deleted their reply to your review',
          recipients: new Map([[review.customerId, 'customer']]),
          orderId: review.orderId,
          orderNumber: review.order.orderNumber,
          dedupeSuffix: `seller-reply-deleted-v${updated.version}`,
          now,
        });
        deletedCount += 1;
        items.push({ reviewId: review.id, outcome: 'deleted' });
      }
      return {
        totalCount: reviews.length, deletedCount, skippedHiddenCount,
        items, alreadyApplied: deletedCount === 0,
      };
    }, TX_OPTIONS);
    if (!outcome.alreadyApplied) await this.processOutboxInline();
    return outcome;
  }

  async reportReview(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['category', 'details']);
    const category = enumOf(dto.category, ['abusive', 'fake', 'other'] as const,
      'INVALID_REPORT_CATEGORY', 'فئة البلاغ غير صالحة', 'Invalid report category');
    const details = requiredText(dto.details, 3, 1000, 'REPORT_DETAILS_REQUIRED',
      'تفاصيل البلاغ مطلوبة', 'Report details are required');
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const review = await tx.productReview.findUnique({ where: { id } });
      if (!review) throw notFound('REVIEW_NOT_FOUND', 'المراجعة غير موجودة', 'Review not found');
      if (review.customerId === user.userId) {
        throw conflict('CANNOT_REPORT_OWN_REVIEW',
          'لا تبلّغ عن مراجعتك؛ عدّلها بدل ذلك', 'You cannot report your own review');
      }
      const existing = await tx.reviewReport.findUnique({
        where: { reviewId_reporterUserId: { reviewId: id, reporterUserId: user.userId } },
      });
      if (existing) {
        throw conflict('REVIEW_ALREADY_REPORTED',
          'بلّغت عن هذه المراجعة من قبل وبلاغك قيد المتابعة',
          'You already reported this review');
      }
      const report = await tx.reviewReport.create({
        data: {
          id: randomUUID(), reviewId: id, reporterUserId: user.userId,
          reporterRole: user.role, category, details, status: 'open',
          createdAt: now, updatedAt: now,
        },
      });
      await auditAfterSales(tx, {
        entityType: 'review_report', entityId: report.id, action: 'review_reported',
        actor: user, toStatus: 'open', reason: details, now,
        metadata: { reviewId: id, category },
      });
      const recipients = await caseRecipients(tx, { includeAdmins: true });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'review', aggregateId: id, type: 'product_review_reported',
        titleAr: 'بلاغ جديد عن مراجعة يحتاج مراجعة إدارة',
        titleEn: 'A new review report needs admin attention',
        recipients, dedupeSuffix: `reported-${report.id}`, now,
      });
      return report;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return {
      id: saved.id, reviewId: saved.reviewId, category: saved.category,
      status: saved.status, createdAt: saved.createdAt.toISOString(),
    };
  }

  /**
   * الدفعة 65: تصويت «مفيد» لمراجعة موثقة منشورة. عميل مسجل
   * واحد صوت واحد بقيد فريد، لا تصويت لمراجعة الذات، ومراجعة
   * مخفية/منتج غير منشور/بائع موقوف 404 كغير الموجود بلا
   * تسريب. تصويت/إلغاء عدم تكرار آمن بلا تدقيق ثانٍ، وعدّاد
   * عام مجمل فقط بلا قائمة مصوّتين لأي دور. قفل صف المراجعة
   * يسلسل التصويت مع إخفاء الإدارة فلا صوت بعد إخفاء ملتزم.
   */
  async setReviewHelpfulVote(
    user: AuthPrincipal, id: string, body: unknown, vote: boolean,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, []);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "product_reviews" WHERE "id" = ${id} FOR UPDATE`;
      const review = await tx.productReview.findUnique({
        where: { id },
        select: {
          id: true, customerId: true, productId: true, status: true,
          product: {
            select: {
              status: true, deletedAt: true,
              seller: { select: { status: true } },
            },
          },
        },
      });
      if (
        !review || review.status !== 'published'
        || review.product.status !== 'published' || review.product.deletedAt
        || review.product.seller.status !== 'active'
      ) {
        throw notFound('REVIEW_NOT_FOUND', 'المراجعة غير موجودة',
          'Review not found');
      }
      if (review.customerId === user.userId) {
        throw conflict('CANNOT_VOTE_OWN_REVIEW',
          'لا تصوّت لمراجعتك بأنها مفيدة',
          'You cannot mark your own review as helpful');
      }
      const existing = await tx.reviewHelpfulVote.findUnique({
        where: {
          reviewId_customerId: { reviewId: id, customerId: user.userId },
        },
        select: { seq: true },
      });
      let changed = false;
      if (vote && !existing) {
        await tx.reviewHelpfulVote.create({
          data: { reviewId: id, customerId: user.userId, createdAt: now },
        });
        changed = true;
      } else if (!vote && existing) {
        await tx.reviewHelpfulVote.delete({
          where: {
            reviewId_customerId: { reviewId: id, customerId: user.userId },
          },
        });
        changed = true;
      }
      const helpfulCount = await tx.reviewHelpfulVote.count({
        where: { reviewId: id },
      });
      if (changed) {
        await auditAfterSales(tx, {
          entityType: 'review', entityId: id,
          action: vote ? 'review_helpful_voted' : 'review_helpful_unvoted',
          actor: user, now,
          metadata: { productId: review.productId, helpfulCount },
        });
      }
      return {
        reviewId: id,
        productId: review.productId,
        helpfulCount,
        votedByMe: vote,
        alreadyVoted: vote && !changed,
        alreadyRemoved: !vote && !changed,
      };
    }, TX_OPTIONS);
  }

  /**
   * الدفعة 135: إلغاء العميل كل تصويتات
   * «مفيد» الخاصة به دفعة واحدة (تنظيف
   * خصوصية). فحص الكود: تصويت/إلغاء واحد
   * (65) قائم، وإلغاء الكل غائب فبُني.
   * العميل وحده لتصويتاته بجسم صارم فارغ،
   * وكل تصويتاته تُزال ولو صارت المراجعة
   * مخفية أو منتجها غير منشور أو بائعها
   * موقوفاً (لا حبس لتصويت خلف حالة لا
   * يراها)، وتصويتات عملاء آخرين
   * والمراجعات وتقييمها لا تُمسّ، ولا
   * قائمة مصوّتين لأي دور. تدقيق لكل
   * مراجعة بعدّادها بعد الإزالة فقط،
   * وفراغ alreadyApplied بلا أثر وبلا
   * تدقيق ثانٍ، ولا إشعار. قفل إلغاء-الكل
   * وقفل صفوف التصويتات مرتبة يسلسلان
   * التزامن، وفشل منتصف المعاملة rollback
   * للإزالة وتدقيقها.
   */
  async removeAllHelpfulVotes(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, []);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'customer-helpful-votes-delete-all:' + user.userId}))`;
      const locked = await tx.$queryRaw<{ seq: number }[]>`
        SELECT "seq" FROM "review_helpful_votes"
        WHERE "customer_id" = ${user.userId}
        ORDER BY "seq" ASC FOR UPDATE`;
      if (locked.length === 0) {
        return { deletedCount: 0, items: [], alreadyApplied: true };
      }
      const votes = await tx.reviewHelpfulVote.findMany({
        where: { customerId: user.userId },
        orderBy: { seq: 'asc' },
        select: {
          reviewId: true,
          review: { select: { productId: true, status: true } },
        },
      });
      await tx.reviewHelpfulVote.deleteMany({
        where: { customerId: user.userId },
      });
      const items: { reviewId: string; outcome: string }[] = [];
      for (const vote of votes) {
        const helpfulCount = await tx.reviewHelpfulVote.count({
          where: { reviewId: vote.reviewId },
        });
        await auditAfterSales(tx, {
          entityType: 'review', entityId: vote.reviewId,
          action: 'review_helpful_unvoted_all',
          actor: user, now,
          metadata: {
            productId: vote.review.productId,
            reviewStatus: vote.review.status,
            helpfulCount, bulk: true,
          },
        });
        items.push({ reviewId: vote.reviewId, outcome: 'removed' });
      }
      return {
        deletedCount: votes.length, items, alreadyApplied: false,
      };
    }, TX_OPTIONS);
  }

  /** مراجعات منتج صوّت لها العميل الحالي، لحالة الزر فقط. */
  async listMyHelpfulVotesForProduct(user: AuthPrincipal, productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true, status: true, deletedAt: true,
        seller: { select: { status: true } },
      },
    });
    if (!product || product.status !== 'published' || product.deletedAt
      || product.seller.status !== 'active') {
      throw notFound('PRODUCT_NOT_FOUND', 'المنتج غير موجود',
        'Product not found');
    }
    const rows = await this.prisma.reviewHelpfulVote.findMany({
      where: {
        customerId: user.userId,
        review: { productId, status: 'published' },
      },
      select: { reviewId: true },
      orderBy: { seq: 'asc' },
    });
    return { productId, reviewIds: rows.map((r) => r.reviewId) };
  }

  async listAdminReviewReports(query: Record<string, string | undefined>) {
    const where: Prisma.ReviewReportWhereInput = {};
    if (query.status) {
      if (!['open', 'actioned', 'dismissed'].includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة بلاغ غير صالحة', 'Invalid report status');
      }
      where.status = query.status;
    }
    const rows = await this.prisma.reviewReport.findMany({
      where,
      include: { review: { include: reviewInclude } },
      orderBy: { seq: 'desc' }, take: 200,
    });
    return rows.map((r) => ({
      id: r.id, category: r.category, details: r.details, status: r.status,
      reporterRole: r.reporterRole,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionReason: r.decisionReason,
      review: this.presentReview(r.review, 'admin'),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private async setReviewVisibility(
    user: AuthPrincipal, id: string, body: unknown, hide: boolean,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "product_reviews" WHERE "id" = ${id} FOR UPDATE`;
      const review = await tx.productReview.findUnique({ where: { id }, include: reviewInclude });
      if (!review) throw notFound('REVIEW_NOT_FOUND', 'المراجعة غير موجودة', 'Review not found');
      if (review.status === 'deleted') {
        throw conflict('REVIEW_DELETED',
          'مراجعة حذفها عميلها لا تُخفى ولا تُستعاد',
          'A review deleted by its customer cannot be hidden or restored');
      }
      const target = hide ? 'hidden' : 'published';
      if (review.status === target) {
        throw conflict(hide ? 'REVIEW_ALREADY_HIDDEN' : 'REVIEW_ALREADY_PUBLISHED',
          hide ? 'المراجعة مخفية أصلاً' : 'المراجعة منشورة أصلاً',
          hide ? 'Review is already hidden' : 'Review is already published');
      }
      const updated = await tx.productReview.update({
        where: { id },
        data: hide
          ? {
              status: 'hidden', hiddenByUserId: user.userId,
              hiddenReason: reason, hiddenAt: now,
              version: { increment: 1 }, updatedAt: now,
            }
          : {
              status: 'published', hiddenByUserId: null,
              hiddenReason: null, hiddenAt: null,
              version: { increment: 1 }, updatedAt: now,
            },
        include: reviewInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'review', entityId: id,
        action: hide ? 'review_hidden' : 'review_restored',
        actor: user, fromStatus: review.status, toStatus: target, reason, now,
      });
      const recipients = await caseRecipients(tx, {
        customerId: review.customerId, sellerId: review.sellerId,
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'review', aggregateId: id,
        type: hide ? 'product_review_hidden' : 'product_review_restored',
        titleAr: hide ? 'أخفت الإدارة مراجعة بسبب موثق' : 'استعادت الإدارة مراجعة',
        titleEn: hide ? 'Admin hid a review with a documented reason' : 'Admin restored a review',
        recipients, orderId: review.orderId,
        dedupeSuffix: `${hide ? 'hidden' : 'restored'}-${updated.version}`, now,
      });
      return updated;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentReview(saved, 'admin');
  }

  hideReview(user: AuthPrincipal, id: string, body: unknown) {
    return this.setReviewVisibility(user, id, body, true);
  }

  restoreReview(user: AuthPrincipal, id: string, body: unknown) {
    return this.setReviewVisibility(user, id, body, false);
  }

  async decideReviewReport(
    user: AuthPrincipal, id: string, body: unknown, actioned: boolean,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "review_reports" WHERE "id" = ${id} FOR UPDATE`;
      const report = await tx.reviewReport.findUnique({
        where: { id }, include: { review: true },
      });
      if (!report) throw notFound('REPORT_NOT_FOUND', 'البلاغ غير موجود', 'Report not found');
      if (report.status !== 'open') {
        throw conflict('REPORT_ALREADY_DECIDED', 'حُسم هذا البلاغ من قبل', 'Report already decided');
      }
      const updated = await tx.reviewReport.update({
        where: { id },
        data: {
          status: actioned ? 'actioned' : 'dismissed',
          decidedByUserId: user.userId, decidedAt: now, decisionReason: reason,
          updatedAt: now,
        },
      });
      await auditAfterSales(tx, {
        entityType: 'review_report', entityId: id,
        action: actioned ? 'review_report_actioned' : 'review_report_dismissed',
        actor: user, fromStatus: 'open', toStatus: updated.status, reason, now,
        metadata: { reviewId: report.reviewId },
      });
      if (actioned && report.review.status === 'published') {
        await tx.productReview.update({
          where: { id: report.reviewId },
          data: {
            status: 'hidden', hiddenByUserId: user.userId,
            hiddenReason: reason, hiddenAt: now,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await auditAfterSales(tx, {
          entityType: 'review', entityId: report.reviewId, action: 'review_hidden',
          actor: user, fromStatus: 'published', toStatus: 'hidden', reason, now,
          metadata: { reportId: id },
        });
      }
      return updated;
    }, TX_OPTIONS);
    return {
      id: saved.id, reviewId: saved.reviewId, status: saved.status,
      decisionReason: saved.decisionReason,
      decidedAt: saved.decidedAt?.toISOString() ?? null,
    };
  }

  // ---------- أدلة صور آمنة لمنازعة/إرجاع ----------

  private async evidenceFor(
    entityType: string, entityId: string,
    audience: 'customer' | 'seller' | 'admin' | 'driver',
  ) {
    const rows = await this.prisma.evidenceFile.findMany({
      where: { entityType, entityId, status: 'uploaded' },
      orderBy: { seq: 'asc' },
    });
    return rows.map((e) => ({
      id: e.id,
      uploaderRole: e.uploaderRole,
      mimeType: e.mimeType,
      sizeBytes: e.sizeBytes,
      width: e.width,
      height: e.height,
      url: this.signing.viewUrl({
        evidenceId: e.id, entityType, entityId, audience,
      }),
      uploadedAt: e.uploadedAt?.toISOString() ?? null,
    }));
  }

  /** تحقق مشارك في قضية: عميل صاحبها أو بائعها أو إدارة. */
  private async caseAccess(
    tx: Tx, user: AuthPrincipal,
    entityType: 'dispute' | 'return' | 'return_pickup', entityId: string,
  ): Promise<{ orderId: string; customerId: string; sellerId: string; status: string }> {
    if (entityType === 'return_pickup') {
      const task = await tx.returnPickupTask.findUnique({
        where: { id: entityId },
        include: {
          returnRequest: {
            select: { orderId: true, customerId: true, sellerId: true, status: true },
          },
        },
      });
      if (!task || (user.role === 'driver' && task.driverUserId !== user.userId)) {
        throw notFound('RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      }
      if (user.role !== 'driver') {
        this.assertCaseParticipant(user, task.returnRequest,
          'RETURN_PICKUP_NOT_FOUND', 'مهمة الاستلام غير موجودة', 'Pickup task not found');
      }
      return { ...task.returnRequest, status: task.status };
    }
    if (entityType === 'dispute') {
      const row = await tx.dispute.findUnique({
        where: { id: entityId },
        select: { orderId: true, customerId: true, sellerId: true, status: true },
      });
      if (!row) throw notFound('DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
      this.assertCaseParticipant(user, row, 'DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
      return row;
    }
    const row = await tx.returnRequest.findUnique({
      where: { id: entityId },
      select: { orderId: true, customerId: true, sellerId: true, status: true },
    });
    if (!row) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
    this.assertCaseParticipant(user, row, 'RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
    return row;
  }

  private assertCaseParticipant(
    user: AuthPrincipal,
    row: { customerId: string; sellerId: string },
    code: string, ar: string, en: string,
  ): void {
    const ok = user.role === 'admin'
      || (user.role === 'customer' && row.customerId === user.userId)
      || (user.role === 'seller' && !!user.sellerId && row.sellerId === user.sellerId);
    if (!ok) throw notFound(code, ar, en);
  }

  async createEvidenceIntent(
    user: AuthPrincipal,
    entityType: 'dispute' | 'return' | 'return_pickup',
    entityId: string, body: unknown,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['declaredSizeBytes', 'declaredMimeType']);
    const declaredSizeBytes = intOf(dto.declaredSizeBytes, 'INVALID_EVIDENCE_SIZE',
      'حجم الدليل المعلن غير صالح', 'Declared evidence size is invalid');
    if (declaredSizeBytes <= 0 || declaredSizeBytes > MAX_IMAGE_BYTES) {
      throw bad('EVIDENCE_TOO_LARGE',
        `حجم الدليل يتجاوز الحد الأقصى ${MAX_IMAGE_BYTES / (1024 * 1024)} ميغابايت`,
        `Evidence exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`,
        HttpStatus.PAYLOAD_TOO_LARGE);
    }
    const declaredMimeType = requiredText(dto.declaredMimeType, 1, 64,
      'INVALID_EVIDENCE_TYPE', 'نوع الدليل مطلوب', 'Evidence type is required');
    if (!(ALLOWED_IMAGE_MIME as readonly string[]).includes(declaredMimeType)) {
      throw bad('UNSUPPORTED_IMAGE_TYPE',
        'أدلة الصور المسموحة JPEG وPNG وWebP فقط',
        'Only JPEG, PNG and WebP evidence images are allowed');
    }
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      const access = await this.caseAccess(tx, user, entityType, entityId);
      const terminal = entityType === 'dispute'
        ? ['RESOLVED', 'REJECTED', 'CLOSED'].includes(access.status)
        : entityType === 'return_pickup'
          ? ['rejected', 'cancelled', 'delivered_to_inspection'].includes(access.status)
          : ['REJECTED', 'COMPLETED', 'CANCELLED'].includes(access.status);
      if (terminal) {
        throw conflict('CASE_CLOSED_FOR_EVIDENCE',
          'القضية محسومة فلا أدلة جديدة عليها',
          'Case is decided; no new evidence is accepted');
      }
      const count = await tx.evidenceFile.count({
        where: { entityType, entityId, status: { in: ['pending_upload', 'uploaded'] } },
      });
      if (count >= MAX_EVIDENCE_PER_CASE) {
        throw conflict('EVIDENCE_LIMIT_REACHED',
          `الحد الأقصى ${MAX_EVIDENCE_PER_CASE} أدلة للقضية`,
          `At most ${MAX_EVIDENCE_PER_CASE} evidence files per case`);
      }
      const evidenceId = randomUUID();
      const signed = this.signing.signUpload({
        evidenceId, entityType, entityId, orderId: access.orderId,
        uploaderUserId: user.userId, declaredSizeBytes, declaredMimeType,
      });
      await tx.evidenceFile.create({
        data: {
          id: evidenceId, entityType, entityId, orderId: access.orderId,
          uploaderUserId: user.userId, uploaderRole: user.role,
          status: 'pending_upload', declaredSizeBytes, declaredMimeType,
          expiresAt: signed.expiresAt, createdAt: now, updatedAt: now,
        },
      });
      return { evidenceId, ...signed };
    }, TX_OPTIONS);
    return {
      evidenceId: created.evidenceId,
      uploadUrl: `/after-sales-evidence/upload/${encodeURIComponent(created.token)}`,
      expiresAt: created.expiresAt.toISOString(),
      maxSizeBytes: MAX_IMAGE_BYTES,
    };
  }

  async completeEvidenceUpload(token: string, buffer: Buffer, contentType?: string) {
    const payload = this.signing.verifyUpload(token);
    if (buffer.length !== payload.declaredSizeBytes) {
      throw bad('EVIDENCE_SIZE_MISMATCH',
        'حجم الملف المرفوع لا يطابق الحجم المعلن',
        'Uploaded file size does not match the declared size');
    }
    if (contentType && contentType.split(';')[0].trim() !== payload.declaredMimeType) {
      throw bad('IMAGE_MIME_MISMATCH',
        'نوع الصورة المعلن لا يطابق محتواها الحقيقي',
        'Declared image type does not match its real content');
    }
    const existing = await this.prisma.evidenceFile.findUnique({
      where: { id: payload.evidenceId },
    });
    if (!existing || existing.uploaderUserId !== payload.uploaderUserId
      || existing.entityId !== payload.entityId) {
      throw notFound('EVIDENCE_NOT_FOUND', 'الدليل غير موجود', 'Evidence not found');
    }
    if (existing.status === 'uploaded') {
      return { id: existing.id, status: existing.status, alreadyUploaded: true };
    }
    if (existing.status !== 'pending_upload' || existing.expiresAt.getTime() <= Date.now()) {
      throw conflict('EVIDENCE_INTENT_EXPIRED',
        'انتهت نية رفع الدليل، اطلب رابطاً جديداً',
        'Evidence upload intent expired; request a new link');
    }
    const quarantineKey = `quarantine/${randomUUID()}.bin`;
    await this.storage.put(quarantineKey, buffer);
    try {
      const processed = await processProductImage(buffer, payload.declaredMimeType);
      const originalSha256 = createHash('sha256').update(buffer).digest('hex');
      const storageKey = `evidence/${randomUUID()}.${processed.extension}`;
      await this.storage.put(storageKey, processed.original);
      const now = new Date();
      try {
        const saved = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT "id" FROM "evidence_files" WHERE "id" = ${payload.evidenceId} FOR UPDATE`;
          const row = await tx.evidenceFile.findUniqueOrThrow({
            where: { id: payload.evidenceId },
          });
          if (row.status === 'uploaded') return row;
          if (row.status !== 'pending_upload') {
            throw conflict('EVIDENCE_INTENT_EXPIRED',
              'انتهت نية رفع الدليل', 'Evidence upload intent expired');
          }
          const duplicate = await tx.evidenceFile.findFirst({
            where: {
              entityType: row.entityType, entityId: row.entityId,
              originalSha256, status: 'uploaded', id: { not: row.id },
            },
            select: { id: true },
          });
          if (duplicate) {
            throw conflict('EVIDENCE_DUPLICATE',
              'هذا الدليل مرفوع أصلاً في القضية نفسها',
              'This evidence is already uploaded to the same case');
          }
          const updated = await tx.evidenceFile.update({
            where: { id: row.id },
            data: {
              status: 'uploaded', storageKey, mimeType: processed.mimeType,
              sizeBytes: processed.original.length,
              width: processed.width, height: processed.height,
              originalSha256, sha256: processed.sha256,
              uploadedAt: now, updatedAt: now,
            },
          });
          await auditAfterSales(tx, {
            entityType: 'evidence', entityId: row.id, action: 'evidence_uploaded',
            actor: { userId: row.uploaderUserId, role: row.uploaderRole },
            toStatus: 'uploaded', now,
            metadata: {
              caseType: row.entityType, caseId: row.entityId,
              mimeType: processed.mimeType, sizeBytes: processed.original.length,
            },
          });
          return updated;
        }, TX_OPTIONS);
        if (saved.storageKey !== storageKey) {
          await this.storage.delete(storageKey).catch(() => undefined);
        }
        return {
          id: saved.id, status: saved.status,
          mimeType: saved.mimeType, sizeBytes: saved.sizeBytes,
          width: saved.width, height: saved.height,
        };
      } catch (error) {
        await this.storage.delete(storageKey).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      const code = (error as { response?: { code?: string } })?.response?.code;
      if (code && ['INVALID_IMAGE_CONTENT', 'UNSUPPORTED_IMAGE_TYPE',
        'IMAGE_MIME_MISMATCH', 'ANIMATED_IMAGE_NOT_ALLOWED',
        'IMAGE_DIMENSIONS_TOO_LARGE', 'EMPTY_IMAGE'].includes(code)) {
        await this.prisma.evidenceFile.updateMany({
          where: { id: payload.evidenceId, status: 'pending_upload' },
          data: { status: 'scan_rejected', updatedAt: new Date() },
        }).catch(() => undefined);
      }
      throw error;
    } finally {
      await this.storage.delete(quarantineKey).catch(() => undefined);
    }
  }

  async getEvidenceContent(evidenceId: string, token: string) {
    const payload = this.signing.verifyView(token);
    if (payload.evidenceId !== evidenceId) {
      throw bad('INVALID_EVIDENCE_TOKEN', 'رابط الدليل غير صالح', 'Evidence link is invalid',
        HttpStatus.FORBIDDEN);
    }
    const row = await this.prisma.evidenceFile.findUnique({ where: { id: evidenceId } });
    if (!row || row.status !== 'uploaded' || !row.storageKey
      || row.entityType !== payload.entityType || row.entityId !== payload.entityId) {
      throw notFound('EVIDENCE_NOT_FOUND', 'الدليل غير موجود', 'Evidence not found');
    }
    const data = await this.storage.get(row.storageKey);
    return { data, mimeType: row.mimeType ?? 'application/octet-stream' };
  }

  // ---------- المنازعات ----------

  private async presentDispute(
    row: DisputeRow, audience: 'customer' | 'seller' | 'admin', withDetail = false,
  ) {
    const items = row.order.items.filter((i) => i.sellerId === row.sellerId);
    return {
      id: row.id,
      orderId: row.orderId,
      orderNumber: row.order.orderNumber,
      orderStatus: row.order.status,
      paymentMethod: row.order.paymentMethod,
      sellerId: row.sellerId,
      sellerNameAr: row.seller.nameAr, sellerNameEn: row.seller.nameEn,
      ...(audience !== 'seller'
        ? { customerName: row.order.customerName }
        : {}),
      ...(audience === 'admin' ? { customerPhone: row.order.phone } : {}),
      category: row.category,
      reason: row.reason,
      description: row.description,
      claimedAmountYer: row.claimedAmountYer,
      currency: 'YER' as const,
      status: row.status,
      frozenYer: row.frozenYer,
      paidAtRiskYer: row.paidAtRiskYer,
      responseDueAt: row.responseDueAt.toISOString(),
      responseOverdue: ['OPEN', 'WAITING_SELLER', 'WAITING_CUSTOMER'].includes(row.status)
        && row.responseDueAt.getTime() < Date.now(),
      outcome: row.outcome,
      decisionReason: row.decisionReason,
      decidedByUserId: audience === 'admin' ? row.decidedByUserId : undefined,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      closedAt: row.closedAt?.toISOString() ?? null,
      items: items.map((i) => ({
        orderItemId: i.id, productId: i.productId, variantId: i.variantId,
        productNameAr: i.productNameAr, productNameEn: i.productNameEn,
        variantNameAr: i.variantNameAr, variantNameEn: i.variantNameEn,
        quantity: i.quantity, unitPriceYer: i.unitPriceYer,
        lineTotalYer: i.lineTotalYer,
      })),
      messages: row.messages.map((m) => ({
        id: m.id, authorRole: m.authorRole, kind: m.kind, body: m.body,
        createdAt: m.createdAt.toISOString(),
      })),
      refunds: row.refunds.map((r) => ({
        id: r.id, amountYer: r.amountYer,
        itemsAmountYer: r.itemsAmountYer,
        deliveryFeeAmountYer: r.deliveryFeeAmountYer,
        deliveryFeeBearer: r.deliveryFeeBearer,
        status: r.status,
        paymentMethod: r.paymentMethod,
        executedAt: r.executedAt?.toISOString() ?? null,
        executionReference: audience === 'seller' ? undefined : r.executionReference,
      })),
      ...(withDetail
        ? {
            evidence: await this.evidenceFor('dispute', row.id, audience),
            auditLog: await this.auditTrail('dispute', row.id),
          }
        : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async createDispute(user: AuthPrincipal, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'orderId', 'sellerId', 'category', 'reason', 'description',
      'claimedAmountYer', 'idempotencyKey',
    ]);
    const orderId = requiredText(dto.orderId, 1, 128, 'ORDER_REQUIRED',
      'الطلب مطلوب', 'Order is required');
    const sellerId = requiredText(dto.sellerId, 1, 128, 'SELLER_REQUIRED',
      'البائع مطلوب لعزل المنازعة لكل بائع', 'Seller is required to isolate the dispute');
    const category = enumOf(dto.category,
      ['damaged', 'not_as_described', 'missing_item', 'not_delivered', 'payment', 'delivery'] as const,
      'INVALID_DISPUTE_CATEGORY', 'فئة المنازعة غير صالحة', 'Invalid dispute category');
    const reason = requiredText(dto.reason, 3, 200, 'REASON_REQUIRED',
      'سبب المنازعة مطلوب', 'Dispute reason is required');
    const description = requiredText(dto.description, 3, 2000, 'DESCRIPTION_REQUIRED',
      'وصف المنازعة مطلوب', 'Dispute description is required');
    const claimedAmountYer = dto.claimedAmountYer === undefined ? undefined
      : intOf(dto.claimedAmountYer, 'INVALID_CLAIMED_AMOUNT',
        'المبلغ المطالب به غير صالح', 'Claimed amount is invalid');
    if (claimedAmountYer !== undefined && claimedAmountYer <= 0) {
      throw bad('INVALID_CLAIMED_AMOUNT', 'المبلغ المطالب به يجب أن يكون موجباً',
        'Claimed amount must be positive');
    }
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      if (key) {
        const existing = await tx.dispute.findUnique({
          where: { createIdempotencyKey: key },
          include: disputeInclude,
        });
        if (existing) {
          if (existing.customerId !== user.userId || existing.orderId !== orderId
            || existing.sellerId !== sellerId) {
            throw conflict('IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لمنازعة مختلفة',
              'Idempotency key was used for a different dispute');
          }
          return existing;
        }
      }
      const order = await this.lockOrder(tx, orderId);
      if (!order || order.customer_id !== user.userId) {
        throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      }
      const sellerItems = await tx.orderItem.findMany({
        where: { orderId, sellerId },
      });
      if (sellerItems.length === 0) {
        throw conflict('SELLER_NOT_IN_ORDER',
          'هذا البائع ليس في طلبك فلا منازعة معزولة له',
          'This seller is not in your order');
      }
      const sellerGrossYer = sellerItems.reduce((a, i) => a + i.lineTotalYer, 0);
      const claimShares = await couponRefundShares(tx, {
        orderId, sellerId, priorItemsNetYer: 0, itemsNetYer: 0,
      });
      if (claimedAmountYer !== undefined
        && claimedAmountYer > claimShares.customerItemsValueYer) {
        throw bad('CLAIMED_EXCEEDS_SELLER_GROSS',
          'المبلغ المطالب به يتجاوز ما دفعته عن منتجات هذا البائع بعد الخصم',
          'Claimed amount exceeds what you paid for this seller items after discount');
      }
      const policy = await loadPolicy(tx);
      if (category === 'not_delivered') {
        if (order.status === 'delivered') {
          throw conflict('ORDER_ALREADY_DELIVERED',
            'الطلب مسلّم أصلاً؛ اختر فئة منازعة أخرى',
            'Order is already delivered; choose another dispute category');
        }
        if (order.status !== 'out_for_delivery') {
          throw conflict('ORDER_NOT_SHIPPED',
            'منازعة عدم الوصول بعد خروج الطلب للتوصيل فقط',
            'Not-delivered disputes require an out-for-delivery order');
        }
      } else {
        if (order.status !== 'delivered') {
          throw conflict('DISPUTE_REQUIRES_DELIVERED_ORDER',
            'المنازعة على طلب مسلّم، أو فئة لم يصل لطلب خرج للتوصيل',
            'Disputes require a delivered order, or not-delivered for a shipped order');
        }
        const deliveredAt = await this.deliveredAt(tx, orderId);
        if (deliveredAt
          && now.getTime() - deliveredAt.getTime() > policy.disputeWindowDays * 86_400_000) {
          throw conflict('DISPUTE_WINDOW_CLOSED',
            `انتهت مهلة المنازعة (${policy.disputeWindowDays} أيام من التسليم)`,
            `Dispute window (${policy.disputeWindowDays} days from delivery) has closed`);
        }
      }
      const openExisting = await tx.dispute.findFirst({
        where: {
          orderId, sellerId, category,
          status: { in: ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW'] },
        },
        select: { id: true },
      });
      if (openExisting) {
        throw conflict('DISPUTE_ALREADY_OPEN',
          'لديك منازعة مفتوحة لهذا البائع والفئة في الطلب نفسه',
          'An open dispute already exists for this seller and category');
      }
      const disputeId = randomUUID();
      const responseDueAt = new Date(now.getTime() + policy.sellerResponseHours * 3_600_000);
      await tx.dispute.create({
        data: {
          id: disputeId, orderId, customerId: user.userId, sellerId,
          category, reason, description,
          claimedAmountYer: claimedAmountYer ?? null,
          status: 'OPEN', responseDueAt,
          createIdempotencyKey: key ?? null,
          createdAt: now, updatedAt: now,
        },
      });
      await tx.disputeMessage.create({
        data: {
          id: randomUUID(), disputeId, authorUserId: user.userId,
          authorRole: 'customer', kind: 'message', body: description,
          createdAt: now,
        },
      });
      // تجميد مستحق البائع المرتبط بقدر المطالبة صافياً.
      let frozenYer = 0;
      let paidAtRiskYer = 0;
      const payable = await lockPayableForOrderSeller(tx, orderId, sellerId);
      if (payable) {
        const freezeShares = claimedAmountYer !== undefined
          ? await couponRefundShares(tx, {
              orderId, sellerId, priorItemsNetYer: 0,
              itemsNetYer: claimedAmountYer,
            })
          : null;
        const claimedGross = Math.min(
          freezeShares?.grossReversedYer ?? payable.gross_yer,
          payable.gross_yer);
        const commissionShare = payable.gross_yer > 0
          ? Math.floor((claimedGross * payable.commission_yer) / payable.gross_yer) : 0;
        const frozen = await freezePayableAmount(tx, {
          payable, targetNetYer: claimedGross - commissionShare,
          actor: user, reason, now, orderNumber: order.order_number, disputeId,
        });
        frozenYer = frozen.frozenYer;
        paidAtRiskYer = frozen.paidAtRiskYer;
        await tx.dispute.update({
          where: { id: disputeId },
          data: { payableId: payable.id, frozenYer, paidAtRiskYer, updatedAt: now },
        });
      }
      await auditAfterSales(tx, {
        entityType: 'dispute', entityId: disputeId, action: 'dispute_opened',
        actor: user, toStatus: 'OPEN', reason, now,
        metadata: {
          orderId, sellerId, category, claimedAmountYer: claimedAmountYer ?? null,
          frozenYer, paidAtRiskYer, responseDueAt: responseDueAt.toISOString(),
          disputeWindowDays: policy.disputeWindowDays,
        },
      });
      const recipients = await caseRecipients(tx, { sellerId, includeAdmins: true });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'dispute', aggregateId: disputeId, type: 'dispute_opened',
        titleAr: 'منازعة جديدة على طلب وتجميد مستحق مرتبط حتى الحسم',
        titleEn: 'A new order dispute was opened and the related payable frozen',
        recipients, orderId, orderNumber: order.order_number,
        dedupeSuffix: 'opened', now,
      });
      return tx.dispute.findUniqueOrThrow({ where: { id: disputeId }, include: disputeInclude });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentDispute(saved, 'customer', true);
  }

  async listDisputes(user: AuthPrincipal, query: Record<string, string | undefined>) {
    const where: Prisma.DisputeWhereInput = {};
    if (user.role === 'customer') where.customerId = user.userId;
    else if (user.role === 'seller') {
      if (!user.sellerId) return [];
      where.sellerId = user.sellerId;
    } else if (query.sellerId) where.sellerId = query.sellerId;
    if (query.status) {
      const valid = ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW',
        'RESOLVED', 'REJECTED', 'CLOSED'];
      if (!valid.includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة منازعة غير صالحة', 'Invalid dispute status');
      }
      where.status = query.status;
    }
    const rows = await this.prisma.dispute.findMany({
      where, include: disputeInclude, orderBy: { seq: 'desc' }, take: 200,
    });
    const audience = user.role as 'customer' | 'seller' | 'admin';
    return Promise.all(rows.map((r) => this.presentDispute(r, audience)));
  }

  async getDispute(user: AuthPrincipal, id: string) {
    const row = await this.prisma.dispute.findUnique({ where: { id }, include: disputeInclude });
    if (!row) throw notFound('DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
    this.assertCaseParticipant(user, row, 'DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
    return this.presentDispute(row, user.role as 'customer' | 'seller' | 'admin', true);
  }

  async addDisputeMessage(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['body', 'idempotencyKey']);
    const text = requiredText(dto.body, 1, 2000, 'MESSAGE_REQUIRED',
      'نص الرسالة مطلوب', 'Message body is required');
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "disputes" WHERE "id" = ${id} FOR UPDATE`;
      const dispute = await tx.dispute.findUnique({ where: { id }, include: disputeInclude });
      if (!dispute) throw notFound('DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
      this.assertCaseParticipant(user, dispute, 'DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
      if (['RESOLVED', 'REJECTED', 'CLOSED'].includes(dispute.status)) {
        throw conflict('DISPUTE_DECIDED', 'المنازعة محسومة فلا رسائل جديدة', 'Dispute is decided');
      }
      await tx.disputeMessage.create({
        data: {
          id: randomUUID(), disputeId: id, authorUserId: user.userId,
          authorRole: user.role, kind: 'message', body: text, createdAt: now,
        },
      });
      const policy = await loadPolicy(tx);
      let nextStatus = dispute.status;
      if (dispute.status !== 'UNDER_REVIEW') {
        if (user.role === 'seller') nextStatus = 'WAITING_CUSTOMER';
        else if (user.role === 'customer') nextStatus = 'WAITING_SELLER';
      }
      const updated = await tx.dispute.update({
        where: { id },
        data: {
          status: nextStatus,
          responseDueAt: new Date(now.getTime() + policy.sellerResponseHours * 3_600_000),
          version: { increment: 1 }, updatedAt: now,
        },
        include: disputeInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'dispute', entityId: id, action: 'dispute_message_added',
        actor: user, fromStatus: dispute.status, toStatus: nextStatus, now,
      });
      const recipients = await caseRecipients(tx, {
        customerId: user.role === 'customer' ? undefined : dispute.customerId,
        sellerId: user.role === 'seller' ? undefined : dispute.sellerId,
        includeAdmins: user.role !== 'admin',
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'dispute', aggregateId: id, type: 'dispute_message',
        titleAr: 'رسالة جديدة في منازعة طلب',
        titleEn: 'A new message in an order dispute',
        recipients, orderId: dispute.orderId,
        orderNumber: dispute.order.orderNumber,
        dedupeSuffix: `message-${updated.version}`, now,
      });
      return updated;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentDispute(saved, user.role as 'customer' | 'seller' | 'admin', true);
  }

  /** انتقال إدارة/سحب عميل مع فك تجميد عند الحسم بلا استرداد معلق. */
  async transitionDispute(
    user: AuthPrincipal, id: string, body: unknown,
    action: 'start_review' | 'request_customer' | 'request_seller'
      | 'resolve' | 'reject' | 'close' | 'withdraw',
    headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'outcome', 'refundAmountYer', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const outcome = action === 'resolve'
      ? enumOf(dto.outcome, ['customer', 'seller'] as const,
        'INVALID_OUTCOME', 'نتيجة الحسم لصالح العميل أو البائع مطلوبة',
        'Resolution outcome customer or seller is required')
      : undefined;
    const refundAmountYer = dto.refundAmountYer === undefined ? undefined
      : intOf(dto.refundAmountYer, 'INVALID_REFUND_AMOUNT',
        'مبلغ الاسترداد غير صالح', 'Refund amount is invalid');
    if (refundAmountYer !== undefined
      && (action !== 'resolve' || outcome !== 'customer' || refundAmountYer <= 0)) {
      throw bad('INVALID_REFUND_AMOUNT',
        'مبلغ الاسترداد مع حسم لصالح العميل فقط وبمبلغ موجب',
        'Refund amount only with a customer resolution and must be positive');
    }
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "disputes" WHERE "id" = ${id} FOR UPDATE`;
      const dispute = await tx.dispute.findUnique({ where: { id }, include: disputeInclude });
      if (!dispute) throw notFound('DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
      if (action === 'withdraw') {
        if (dispute.customerId !== user.userId) {
          throw notFound('DISPUTE_NOT_FOUND', 'المنازعة غير موجودة', 'Dispute not found');
        }
      }
      const auditAction = `dispute_${action}`;
      if (await idempotentReplay(tx, key, 'dispute', id, auditAction)) return dispute;
      const open = ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW']
        .includes(dispute.status);
      let nextStatus: string;
      if (action === 'start_review') {
        if (!open || dispute.status === 'UNDER_REVIEW') {
          throw conflict('DISPUTE_NOT_OPEN', 'المنازعة ليست مفتوحة للمراجعة', 'Dispute is not open for review');
        }
        nextStatus = 'UNDER_REVIEW';
      } else if (action === 'request_customer' || action === 'request_seller') {
        if (!open) throw conflict('DISPUTE_NOT_OPEN', 'المنازعة محسومة', 'Dispute is decided');
        nextStatus = action === 'request_customer' ? 'WAITING_CUSTOMER' : 'WAITING_SELLER';
      } else if (action === 'resolve') {
        if (!open) throw conflict('DISPUTE_NOT_OPEN', 'المنازعة محسومة أصلاً', 'Dispute already decided');
        nextStatus = 'RESOLVED';
      } else if (action === 'reject') {
        if (!open) throw conflict('DISPUTE_NOT_OPEN', 'المنازعة محسومة أصلاً', 'Dispute already decided');
        nextStatus = 'REJECTED';
      } else if (action === 'withdraw') {
        if (!open) throw conflict('DISPUTE_NOT_OPEN', 'المنازعة محسومة أصلاً', 'Dispute already decided');
        nextStatus = 'CLOSED';
      } else {
        if (!['RESOLVED', 'REJECTED'].includes(dispute.status)) {
          throw conflict('DISPUTE_NOT_DECIDED',
            'لا تُغلق المنازعة قبل حسمها أو رفضها أو سحب العميل لها',
            'Dispute cannot close before resolution, rejection, or withdrawal');
        }
        nextStatus = 'CLOSED';
      }
      const policy = await loadPolicy(tx);
      const decided = ['resolve', 'reject'].includes(action);
      let refundId: string | undefined;
      if (action === 'resolve' && outcome === 'customer' && refundAmountYer !== undefined) {
        refundId = await this.createRefundRecord(tx, {
          actor: user, orderId: dispute.orderId, customerId: dispute.customerId,
          sellerId: dispute.sellerId, disputeId: id,
          amountYer: refundAmountYer, reason, now,
          orderNumber: dispute.order.orderNumber,
        });
      }
      const shouldUnfreeze = (action === 'reject' || action === 'withdraw'
        || (action === 'resolve' && (outcome === 'seller' || refundAmountYer === undefined)));
      if (shouldUnfreeze && dispute.payableId && dispute.frozenYer > 0) {
        await unfreezePayableAmount(tx, {
          payableId: dispute.payableId, amountYer: dispute.frozenYer,
          actor: user, reason, now,
          orderNumber: dispute.order.orderNumber, disputeId: id,
        });
      }
      await tx.disputeMessage.create({
        data: {
          id: randomUUID(), disputeId: id, authorUserId: user.userId,
          authorRole: user.role, kind: decided ? 'decision' : 'system',
          body: reason, createdAt: now,
        },
      });
      const updated = await tx.dispute.update({
        where: { id },
        data: {
          status: nextStatus,
          ...(shouldUnfreeze ? { frozenYer: 0 } : {}),
          ...(action === 'resolve' ? { outcome } : {}),
          ...(decided
            ? {
                decisionReason: reason, decidedByUserId: user.userId, decidedAt: now,
              }
            : {}),
          ...(nextStatus === 'CLOSED' ? { closedAt: now } : {}),
          responseDueAt: new Date(now.getTime() + policy.sellerResponseHours * 3_600_000),
          version: { increment: 1 }, updatedAt: now,
        },
        include: disputeInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'dispute', entityId: id, action: auditAction,
        actor: user, fromStatus: dispute.status, toStatus: nextStatus,
        reason, idempotencyKey: key, now,
        metadata: {
          ...(outcome ? { outcome } : {}),
          ...(refundId ? { refundId, refundAmountYer } : {}),
          unfrozenYer: shouldUnfreeze ? dispute.frozenYer : 0,
        },
      });
      await this.testHooks?.afterDecisionWritten?.();
      const recipients = await caseRecipients(tx, {
        customerId: dispute.customerId, sellerId: dispute.sellerId,
        includeAdmins: action === 'withdraw',
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'dispute', aggregateId: id, type: `dispute_${action}`,
        titleAr: 'تحديث حالة منازعة طلبك',
        titleEn: 'Your order dispute status was updated',
        recipients, orderId: dispute.orderId,
        orderNumber: dispute.order.orderNumber,
        dedupeSuffix: `${action}-${updated.version}`, now,
      });
      return updated;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentDispute(
      saved, user.role as 'customer' | 'seller' | 'admin', true);
  }

  // ---------- الإرجاعات ----------

  private async presentReturn(
    row: ReturnRow, audience: 'customer' | 'seller' | 'admin', withDetail = false,
  ) {
    const totalYer = row.items.reduce((a, i) => a + i.lineAmountYer, 0);
    const pickupRow = await this.prisma.returnPickupTask.findFirst({
      where: { returnId: row.id }, include: pickupInclude,
      orderBy: { seq: 'desc' },
    });
    const pickup = pickupRow
      ? presentPickupTask(pickupRow, audience,
        withDetail
          ? await this.evidenceFor('return_pickup', pickupRow.id, audience)
          : [])
      : null;
    return {
      id: row.id,
      orderId: row.orderId,
      orderNumber: row.order.orderNumber,
      orderStatus: row.order.status,
      paymentMethod: row.order.paymentMethod,
      sellerId: row.sellerId,
      sellerNameAr: row.seller.nameAr, sellerNameEn: row.seller.nameEn,
      ...(audience !== 'seller' ? { customerName: row.order.customerName } : {}),
      ...(audience === 'admin' ? { customerPhone: row.order.phone } : {}),
      reasonCategory: row.reasonCategory,
      description: row.description,
      status: row.status,
      policyWindowDays: row.policyWindowDays,
      deliveryFee: {
        bearer: row.deliveryFeeBearer,
        chargedFeeYer: row.deliveryFeeChargedYer,
        policyVersion: row.deliveryFeePolicyVersion,
        refundedFeeYer: row.refunds
          .filter((r) => ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED'].includes(r.status))
          .reduce((a, r) => a + r.deliveryFeeAmountYer, 0),
        noteAr: row.deliveryFeeBearer === 'customer'
          ? 'بحسب لقطة سياسة الطلب يتحمل العميل رسم التوصيل فلا يُرد مع الاسترداد'
          : row.deliveryFeeBearer === 'seller'
            ? 'بحسب لقطة سياسة الطلب يتحمل البائع رسم التوصيل؛ يُرد للعميل بمكوّن منفصل في الاسترداد ويُخصم من مستحق البائع بحركة دفتر'
            : row.deliveryFeeBearer === 'platform'
              ? 'بحسب لقطة سياسة الطلب تتحمل المنصة رسم التوصيل؛ يُرد للعميل بمكوّن منفصل وتتحمله المنصة بحركة دفتر'
              : 'لا لقطة سياسة رسم لهذا الإرجاع',
      },
      pickupFee: {
        amountYer: row.pickupFeeAmountYer,
        bearer: row.pickupFeeBearer,
        settlementMethod: row.pickupFeeSettlementMethod,
        settlementStatus: row.pickupFeeSettlementStatus,
        collectedYer: row.pickupFeeCollectedYer,
        remainingYer: row.pickupFeeRemainingYer,
        currency: 'YER' as const,
      },
      frozenYer: audience === 'customer' ? undefined : row.frozenYer,
      paidAtRiskYer: audience === 'customer' ? undefined : row.paidAtRiskYer,
      pickup,
      totalYer,
      currency: 'YER' as const,
      items: row.items.map((i) => ({
        id: i.id,
        orderItemId: i.orderItemId,
        productId: i.productId,
        variantId: i.variantId,
        productNameAr: i.orderItem.productNameAr,
        productNameEn: i.orderItem.productNameEn,
        variantNameAr: i.orderItem.variantNameAr,
        variantNameEn: i.orderItem.variantNameEn,
        purchasedQuantity: i.orderItem.quantity,
        quantity: i.quantity,
        unitPriceYer: i.unitPriceYer,
        lineAmountYer: i.lineAmountYer,
        receivedQuantity: i.receivedQuantity,
        inspectionStatus: i.inspectionStatus,
        inspectionNote: i.inspectionNote,
        restockedQuantity: i.restockedQuantity,
        restockableQuantity: i.restockableQuantity,
        damagedQuantity: i.damagedQuantity,
        missingQuantity: i.missingQuantity,
        needsInspectionQuantity: i.needsInspectionQuantity,
        inspectedByRole: i.inspectedByRole,
      })),
      decidedByRole: row.decidedByRole,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      decisionReason: row.decisionReason,
      receivedAt: row.receivedAt?.toISOString() ?? null,
      inspectedAt: row.inspectedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      completionReason: row.completionReason,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
      refunds: row.refunds.map((r) => ({
        id: r.id, amountYer: r.amountYer, status: r.status,
        paymentMethod: r.paymentMethod,
        approvedAt: r.approvedAt?.toISOString() ?? null,
        executedAt: r.executedAt?.toISOString() ?? null,
        executionReference: audience === 'seller' ? undefined : r.executionReference,
      })),
      ...(withDetail
        ? {
            evidence: await this.evidenceFor('return', row.id, audience),
            auditLog: await this.auditTrail('return', row.id),
          }
        : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      noteAr: 'قبول الإرجاع لا يعني أن أموالاً أُعيدت؛ الاسترداد اعتماد وتنفيذ منفصلان موثقان',
    };
  }

  async createReturn(user: AuthPrincipal, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'orderId', 'reasonCategory', 'description', 'items', 'idempotencyKey',
    ]);
    const orderId = requiredText(dto.orderId, 1, 128, 'ORDER_REQUIRED',
      'الطلب مطلوب', 'Order is required');
    const reasonCategory = enumOf(dto.reasonCategory,
      ['damaged', 'not_as_described', 'missing_item', 'wrong_item', 'changed_mind', 'other'] as const,
      'INVALID_RETURN_CATEGORY', 'فئة سبب الإرجاع غير صالحة', 'Invalid return reason category');
    const description = requiredText(dto.description, 3, 2000, 'DESCRIPTION_REQUIRED',
      'وصف سبب الإرجاع مطلوب', 'Return description is required');
    if (!Array.isArray(dto.items) || dto.items.length === 0 || dto.items.length > 50) {
      throw bad('INVALID_RETURN_ITEMS', 'عناصر الإرجاع مطلوبة', 'Return items are required');
    }
    const requested = dto.items.map((raw) => {
      if (!isRecord(raw)) throw bad('INVALID_RETURN_ITEMS', 'عنصر إرجاع غير صالح', 'Invalid return item');
      rejectUnknown(raw, ['orderItemId', 'quantity']);
      const orderItemId = requiredText(raw.orderItemId, 1, 128, 'ORDER_ITEM_REQUIRED',
        'عنصر الطلب مطلوب', 'Order item is required');
      const quantity = intOf(raw.quantity, 'INVALID_RETURN_QUANTITY',
        'كمية الإرجاع غير صالحة', 'Return quantity is invalid');
      if (quantity <= 0) {
        throw bad('INVALID_RETURN_QUANTITY', 'كمية الإرجاع يجب أن تكون موجبة',
          'Return quantity must be positive');
      }
      return { orderItemId, quantity };
    });
    if (new Set(requested.map((r) => r.orderItemId)).size !== requested.length) {
      throw bad('DUPLICATE_RETURN_ITEM', 'عنصر الطلب مكرر في الإرجاع', 'Order item duplicated in return');
    }
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      if (key) {
        const existing = await tx.returnRequest.findUnique({
          where: { createIdempotencyKey: key },
          include: returnInclude,
        });
        if (existing) {
          if (existing.customerId !== user.userId || existing.orderId !== orderId) {
            throw conflict('IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لإرجاع مختلف',
              'Idempotency key was used for a different return');
          }
          return existing;
        }
      }
      const order = await this.lockOrder(tx, orderId);
      if (!order || order.customer_id !== user.userId) {
        throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      }
      if (order.status !== 'delivered') {
        throw conflict('RETURN_REQUIRES_DELIVERED_ORDER',
          'الإرجاع لطلب مسلّم فقط', 'Returns require a delivered order');
      }
      const policy = await loadPolicy(tx);
      const deliveredAt = await this.deliveredAt(tx, orderId);
      if (deliveredAt
        && now.getTime() - deliveredAt.getTime() > policy.returnWindowDays * 86_400_000) {
        throw conflict('RETURN_WINDOW_CLOSED',
          `انتهت مهلة الإرجاع (${policy.returnWindowDays} أيام من التسليم)`,
          `Return window (${policy.returnWindowDays} days from delivery) has closed`);
      }
      const orderItems = await tx.orderItem.findMany({
        where: { id: { in: requested.map((r) => r.orderItemId) }, orderId },
        include: { product: { select: { categoryId: true } } },
      });
      if (orderItems.length !== requested.length) {
        throw conflict('ORDER_ITEM_NOT_IN_ORDER',
          'عنصر إرجاع لا يخص هذا الطلب', 'A return item does not belong to this order');
      }
      const sellerIds = [...new Set(orderItems.map((i) => i.sellerId).filter(Boolean))];
      if (sellerIds.length !== 1) {
        throw conflict('RETURN_SINGLE_SELLER_REQUIRED',
          'طلب الإرجاع لبائع واحد؛ أنشئ طلباً منفصلاً لكل بائع في الطلب متعدد البائعين',
          'A return is for one seller; create a separate return per seller');
      }
      const sellerId = sellerIds[0] as string;
      const excludedCategories = stringArray(policy.excludedCategoryIds);
      const excludedProducts = stringArray(policy.excludedProductIds);
      for (const item of orderItems) {
        if (excludedProducts.includes(item.productId)
          || excludedCategories.includes(item.product.categoryId)) {
          throw conflict('PRODUCT_NOT_RETURNABLE',
            'منتج مستثنى من الإرجاع بسياسة الإدارة المعلنة',
            'A product is excluded from returns by admin policy');
        }
      }
      // كمية لا تتجاوز المشتراة ناقص مرتجع سابق نشط (قفل الطلب يحسم التزامن).
      for (const req of requested) {
        const item = orderItems.find((i) => i.id === req.orderItemId)!;
        const prior = await tx.returnItem.aggregate({
          where: {
            orderItemId: req.orderItemId,
            returnRequest: { status: { notIn: ['REJECTED', 'CANCELLED'] } },
          },
          _sum: { quantity: true },
        });
        const already = prior._sum.quantity ?? 0;
        if (already + req.quantity > item.quantity) {
          throw conflict('RETURN_QUANTITY_EXCEEDS_PURCHASED',
            'كمية الإرجاع تتجاوز المشتراة ناقص مرتجع سابق',
            'Return quantity exceeds purchased minus prior returns');
        }
      }
      // لقطة تحمّل رسم التوصيل من سياسة الطلب وقت إنشائه؛ طلب
      // قديم بلا لقطة يأخذ السياسة الحالية وتُسجَّل في الإرجاع.
      const feePolicy = order.return_fee_bearer_default
        ? {
            version: order.return_fee_policy_version ?? 0,
            customerFaultBearer: (order.return_fee_bearer_customer_fault ?? 'customer') as never,
            sellerFaultBearer: (order.return_fee_bearer_seller_fault ?? 'seller') as never,
            platformFaultBearer: (order.return_fee_bearer_platform_fault ?? 'platform') as never,
            defaultBearer: order.return_fee_bearer_default as never,
          }
        : await loadReturnFeePolicy(tx);
      const deliveryFeeBearer = bearerForReturnReason(feePolicy, reasonCategory);
      const returnId = randomUUID();
      await tx.returnRequest.create({
        data: {
          id: returnId, orderId, customerId: user.userId, sellerId,
          reasonCategory, description, status: 'REQUESTED',
          policyWindowDays: policy.returnWindowDays,
          deliveryFeeBearer,
          deliveryFeeChargedYer: order.delivery_fee_yer,
          deliveryFeePolicyVersion: feePolicy.version,
          createIdempotencyKey: key ?? null,
          createdAt: now, updatedAt: now,
        },
      });
      await tx.returnItem.createMany({
        data: requested.map((req) => {
          const item = orderItems.find((i) => i.id === req.orderItemId)!;
          return {
            id: randomUUID(), returnId, orderItemId: item.id,
            productId: item.productId, variantId: item.variantId,
            quantity: req.quantity, unitPriceYer: item.unitPriceYer,
            lineAmountYer: req.quantity * item.unitPriceYer,
            createdAt: now, updatedAt: now,
          };
        }),
      });
      await auditAfterSales(tx, {
        entityType: 'return', entityId: returnId, action: 'return_requested',
        actor: user, toStatus: 'REQUESTED', reason: description, now,
        metadata: {
          orderId, sellerId, reasonCategory,
          items: requested, policyWindowDays: policy.returnWindowDays,
          deliveryFeeBearer, deliveryFeeChargedYer: order.delivery_fee_yer,
          deliveryFeePolicyVersion: feePolicy.version,
        },
      });
      const recipients = await caseRecipients(tx, { sellerId, includeAdmins: true });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'return', aggregateId: returnId, type: 'return_requested',
        titleAr: 'طلب إرجاع جديد يحتاج قراراً',
        titleEn: 'A new return request needs a decision',
        recipients, orderId, orderNumber: order.order_number,
        dedupeSuffix: 'requested', now,
      });
      return tx.returnRequest.findUniqueOrThrow({
        where: { id: returnId }, include: returnInclude,
      });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentReturn(saved, 'customer', true);
  }

  async listReturns(user: AuthPrincipal, query: Record<string, string | undefined>) {
    const where: Prisma.ReturnRequestWhereInput = {};
    if (user.role === 'customer') where.customerId = user.userId;
    else if (user.role === 'seller') {
      if (!user.sellerId) return [];
      where.sellerId = user.sellerId;
    } else if (query.sellerId) where.sellerId = query.sellerId;
    if (query.status) {
      const valid = ['REQUESTED', 'APPROVED', 'REJECTED', 'PICKUP_PENDING',
        'PICKED_UP', 'RECEIVED', 'INSPECTED', 'COMPLETED', 'CANCELLED'];
      if (!valid.includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة إرجاع غير صالحة', 'Invalid return status');
      }
      where.status = query.status;
    }
    const rows = await this.prisma.returnRequest.findMany({
      where, include: returnInclude, orderBy: { seq: 'desc' }, take: 200,
    });
    const audience = user.role as 'customer' | 'seller' | 'admin';
    return Promise.all(rows.map((r) => this.presentReturn(r, audience)));
  }

  async getReturn(user: AuthPrincipal, id: string) {
    const row = await this.prisma.returnRequest.findUnique({
      where: { id }, include: returnInclude,
    });
    if (!row) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
    this.assertCaseParticipant(user, row, 'RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
    return this.presentReturn(row, user.role as 'customer' | 'seller' | 'admin', true);
  }

  async transitionReturn(
    user: AuthPrincipal, id: string, body: unknown,
    action: 'approve' | 'reject' | 'pickup_pending' | 'received'
      | 'inspect' | 'complete' | 'cancel',
    headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'items', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "return_requests" WHERE "id" = ${id} FOR UPDATE`;
      const row = await tx.returnRequest.findUnique({
        where: { id }, include: returnInclude,
      });
      if (!row) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
      this.assertCaseParticipant(user, row, 'RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
      const auditAction = `return_${action}`;
      if (await idempotentReplay(tx, key, 'return', id, auditAction)) return row;
      let nextStatus: string;
      const data: Prisma.ReturnRequestUpdateInput = {
        version: { increment: 1 }, updatedAt: now,
      };
      if (action === 'approve' || action === 'reject') {
        if (row.status !== 'REQUESTED') {
          throw conflict('RETURN_NOT_REQUESTED',
            'لا قرار قبول/رفض إلا على طلب إرجاع جديد', 'Return is not awaiting a decision');
        }
        nextStatus = action === 'approve' ? 'APPROVED' : 'REJECTED';
        data.status = nextStatus;
        data.decidedByUserId = user.userId;
        data.decidedByRole = user.role;
        data.decidedAt = now;
        data.decisionReason = reason;
      } else if (action === 'pickup_pending') {
        if (row.status !== 'APPROVED') {
          throw conflict('RETURN_NOT_APPROVED',
            'الاستلام بعد قبول الإرجاع فقط', 'Pickup requires an approved return');
        }
        nextStatus = 'PICKUP_PENDING';
        data.status = nextStatus;
        data.pickupPendingAt = now;
      } else if (action === 'received') {
        if (!['APPROVED', 'PICKUP_PENDING', 'PICKED_UP'].includes(row.status)) {
          throw conflict('RETURN_NOT_AWAITING_RECEIPT',
            'الاستلام بعد القبول وانتظار الاستلام فقط',
            'Receipt requires an approved return awaiting pickup');
        }
        const activeTask = await tx.returnPickupTask.findFirst({
          where: {
            returnId: id,
            status: { in: ['assigned', 'accepted', 'on_the_way', 'arrived', 'pickup_failed', 'collected'] },
          },
          orderBy: { seq: 'desc' },
        });
        if (activeTask && activeTask.status !== 'collected') {
          throw conflict('RETURN_PICKUP_NOT_COLLECTED',
            'مهمة استلام نشطة لم تُستلم بعد؛ لا تجاوز لها إلا بإلغاء التعيين أو تجاوز استلام موثق',
            'An active pickup task is not collected yet; cancel assignment or use documented override');
        }
        if (activeTask?.status === 'collected') {
          await tx.returnPickupTask.update({
            where: { id: activeTask.id },
            data: {
              status: 'delivered_to_inspection', handedOverAt: now,
              handoverType: 'inspection_center',
              handoverNote: 'أكّدت الإدارة الاستلام للفحص',
              version: { increment: 1 }, updatedAt: now,
            },
          });
          data.handoverType = 'inspection_center';
          data.handedOverAt = now;
        }
        nextStatus = 'RECEIVED';
        data.status = nextStatus;
        data.receivedByUserId = user.userId;
        data.receivedAt = now;
        // كميات مستلمة افتراضياً كاملة ما لم يحددها الفحص لاحقاً.
        await tx.returnItem.updateMany({
          where: { returnId: id },
          data: { updatedAt: now },
        });
        for (const item of row.items) {
          await tx.returnItem.update({
            where: { id: item.id },
            data: { receivedQuantity: item.quantity, updatedAt: now },
          });
        }
      } else if (action === 'inspect') {
        // فحص بائع مالك أو إدارة بعد الاستلام/التسليم للفحص فقط،
        // بعنصر وكمية وحالة صالح/تالف/ناقص/فحص إضافي. المخزون
        // للصالح فقط مرة واحدة؛ التالف والناقص لا يعودان.
        if (row.status !== 'RECEIVED') {
          throw conflict('RETURN_NOT_RECEIVED',
            'الفحص بعد استلام المرتجع وتسليمه للفحص فعلياً فقط، ولا مخزون قبل الفحص',
            'Inspection requires physical receipt and handover; no restock before inspection');
        }
        if (user.role === 'seller') {
          const sellerEvidence = await tx.evidenceFile.count({
            where: {
              entityType: 'return', entityId: id, status: 'uploaded',
              uploaderUserId: user.userId,
            },
          });
          if (sellerEvidence < 1) {
            throw conflict('INSPECTION_EVIDENCE_REQUIRED',
              'صورة دليل فحص خاصة واحدة على الأقل مطلوبة قبل فحص البائع',
              'At least one private inspection evidence photo is required before seller inspection');
          }
        }
        if (!Array.isArray(dto.items) || dto.items.length === 0) {
          throw bad('INSPECTION_ITEMS_REQUIRED',
            'نتائج فحص العناصر مطلوبة', 'Inspection item results are required');
        }
        type Outcome = 'restockable' | 'damaged' | 'missing'
          | 'needs_further_inspection';
        const inspections = dto.items.map((raw) => {
          if (!isRecord(raw)) throw bad('INVALID_INSPECTION', 'نتيجة فحص غير صالحة', 'Invalid inspection');
          rejectUnknown(raw, [
            'returnItemId', 'outcome', 'quantity', 'receivedQuantity', 'note',
          ]);
          const returnItemId = requiredText(raw.returnItemId, 1, 128,
            'RETURN_ITEM_REQUIRED', 'عنصر الإرجاع مطلوب', 'Return item is required');
          const outcome = enumOf(raw.outcome,
            ['restockable', 'damaged', 'missing', 'needs_further_inspection'] as const,
            'INVALID_INSPECTION_OUTCOME',
            'نتيجة الفحص: صالح أو تالف أو ناقص أو فحص إضافي',
            'Inspection outcome: restockable, damaged, missing, or needs further inspection') as Outcome;
          const explicitQuantity = raw.quantity === undefined ? undefined
            : intOf(raw.quantity, 'INVALID_INSPECTION_QUANTITY',
              'كمية الفحص غير صالحة', 'Inspection quantity is invalid');
          const legacyQuantity = raw.receivedQuantity === undefined ? undefined
            : intOf(raw.receivedQuantity, 'INVALID_RECEIVED_QUANTITY',
              'الكمية المستلمة غير صالحة', 'Received quantity is invalid');
          const note = optionalText(raw.note, 500, 'INVALID_INSPECTION_NOTE',
            'ملاحظة الفحص طويلة', 'Inspection note is too long');
          return {
            returnItemId, outcome, explicitQuantity, legacyQuantity, note,
          };
        });
        // تجميع بحسب العنصر: كميات صريحة متعددة الحالات مسموحة،
        // وصيغة receivedQuantity القديمة نتيجة نهائية للعنصر
        // (باقيها ناقص) حفاظاً على سلوك الدفعة 13.
        // دفعة 53: لقطة قبل إعادة مخزون الصالح بقفل منتجات العناصر.
        const favoriteBefore = await captureFavoriteStockBefore(
          tx, row.items.map((i) => i.productId));
        const restockOperationParts: string[] = [];
        const byItem = new Map<string, typeof inspections>();
        for (const entry of inspections) {
          const list = byItem.get(entry.returnItemId) ?? [];
          list.push(entry);
          byItem.set(entry.returnItemId, list);
        }
        for (const [returnItemId, entries] of byItem) {
          const item = row.items.find((i) => i.id === returnItemId);
          if (!item) {
            throw conflict('RETURN_ITEM_NOT_IN_RETURN',
              'عنصر فحص لا يخص هذا الإرجاع', 'Inspection item is not in this return');
          }
          const accountedBefore = item.restockableQuantity
            + item.damagedQuantity + item.missingQuantity;
          const openQuantity = item.quantity - accountedBefore;
          if (openQuantity <= 0) {
            throw conflict('RETURN_ITEM_ALREADY_INSPECTED',
              'عنصر مفحوص نهائياً أصلاً فلا فحص ثانٍ يكرر المخزون',
              'Item already finally inspected; a second inspection cannot duplicate stock');
          }
          let restockable = item.restockableQuantity;
          let damaged = item.damagedQuantity;
          let missing = item.missingQuantity;
          let needs = 0;
          let inspectedNow = 0;
          const notes: string[] = [];
          for (const entry of entries) {
            const quantity = entry.explicitQuantity ?? entry.legacyQuantity
              ?? openQuantity;
            if (quantity <= 0 || quantity > openQuantity - inspectedNow) {
              throw bad('INVALID_INSPECTION_QUANTITY',
                'كمية الفحص بين واحد والكمية المفتوحة للعنصر',
                'Inspection quantity must be within the open item quantity');
            }
            inspectedNow += quantity;
            if (entry.outcome === 'restockable') restockable += quantity;
            else if (entry.outcome === 'damaged') damaged += quantity;
            else if (entry.outcome === 'missing') missing += quantity;
            else needs += quantity;
            if (entry.note) notes.push(entry.note);
            // صيغة قديمة بنتيجة نهائية وكمية أقل: الباقي ناقص.
            if (entry.explicitQuantity === undefined
              && entry.legacyQuantity !== undefined
              && entry.outcome !== 'needs_further_inspection'
              && entries.length === 1 && inspectedNow < openQuantity) {
              missing += openQuantity - inspectedNow;
              inspectedNow = openQuantity;
            }
          }
          const uninspected = openQuantity - inspectedNow;
          needs += uninspected;
          if ((damaged > item.damagedQuantity || missing > item.missingQuantity)
            && notes.length === 0 && !reason) {
            throw bad('INSPECTION_REASON_REQUIRED',
              'سبب الفحص مطلوب عند التالف أو الناقص',
              'Inspection reason is required for damaged or missing items');
          }
          // مخزون الصالح الجديد فقط، مرة واحدة بحركة مرجعها العنصر
          // وكمية الحركة هي الزيادة الصالحة في هذا الفحص.
          const newRestockable = restockable - item.restockableQuantity;
          let restockedQuantity = item.restockedQuantity;
          if (newRestockable > 0) {
            const variantRows = await tx.$queryRaw<{ stock: number }[]>`
              SELECT "stock" FROM "product_variants"
              WHERE "id" = ${item.variantId} FOR UPDATE`;
            if (variantRows.length === 0) {
              throw conflict('VARIANT_NOT_FOUND', 'متغير المنتج غير موجود', 'Variant not found');
            }
            const stockAfter = variantRows[0].stock + newRestockable;
            await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: stockAfter, updatedAt: now },
            });
            await tx.product.update({
              where: { id: item.productId },
              data: { version: { increment: 1 }, updatedAt: now },
            });
            await tx.stockMovement.create({
              data: {
                id: randomUUID(), productId: item.productId,
                variantId: item.variantId, sellerId: row.sellerId,
                type: 'return_restock', quantityDelta: newRestockable,
                stockBefore: variantRows[0].stock,
                stockAfter, referenceType: 'return_item',
                referenceId: item.id, createdAt: now,
                reasonAr: 'عودة مخزون صالح بعد فحص إرجاع',
                actorUserId: user.userId, actorRole: user.role,
              },
            });
            await applyStockAlertTransitions(
              tx, [item.variantId], `return-restock:${item.id}:${restockedQuantity + newRestockable}`, now);
            restockedQuantity += newRestockable;
            restockOperationParts.push(`${item.id}:${restockedQuantity}`);
          }
          const inspectionStatus = needs > 0
            ? 'needs_further_inspection'
            : damaged > 0 && restockable === 0 && missing === 0 ? 'damaged'
            : missing > 0 && restockable === 0 && damaged === 0 ? 'missing'
            : restockable > 0 && damaged === 0 && missing === 0
              ? 'restockable' : 'mixed';
          await tx.returnItem.update({
            where: { id: item.id },
            data: {
              receivedQuantity: restockable + damaged + needs,
              inspectionStatus,
              inspectionNote: notes.join('؛ ') || reason,
              restockedQuantity,
              restockableQuantity: restockable,
              damagedQuantity: damaged,
              missingQuantity: missing,
              needsInspectionQuantity: needs,
              inspectedByUserId: user.userId,
              inspectedByRole: user.role,
              updatedAt: now,
            },
          });
        }
        // تنبيه مفضلة واحد لكل منتج عاد من صفر بفحص صالح (53).
        if (restockOperationParts.length > 0) {
          await enqueueFavoriteBackInStockTransitions(
            tx, favoriteBefore,
            `return-restock:${id}:${restockOperationParts.sort().join(',')}`, now);
        }
        const freshItems = await tx.returnItem.findMany({ where: { returnId: id } });
        const allInspected = freshItems.every(
          (i) => i.needsInspectionQuantity === 0
            && i.restockableQuantity + i.damagedQuantity
              + i.missingQuantity === i.quantity);
        nextStatus = allInspected ? 'INSPECTED' : 'RECEIVED';
        data.status = nextStatus;
        if (allInspected) {
          data.inspectedByUserId = user.userId;
          data.inspectedAt = now;
        }
      } else if (action === 'complete') {
        if (row.status !== 'INSPECTED') {
          throw conflict('RETURN_NOT_INSPECTED',
            'الإكمال بعد الفحص فقط', 'Completion requires inspection');
        }
        const activeRefund = await tx.refund.findFirst({
          where: { returnId: id, status: { in: ['PENDING_APPROVAL', 'APPROVED'] } },
          select: { id: true },
        });
        if (activeRefund) {
          throw conflict('REFUND_STILL_ACTIVE',
            'استرداد نشط لم يُنفذ بعد؛ أكمله أو ارفضه قبل إكمال الإرجاع',
            'An active refund is not executed yet; finish it before completing the return');
        }
        nextStatus = 'COMPLETED';
        data.status = nextStatus;
        data.completedAt = now;
        data.completionReason = reason;
        // إكمال بلا استرداد نشط يفك ما تبقى من تجميد البائع.
        await unfreezeReturnPayable(tx, {
          returnId: id, actor: user, reason, now,
          orderNumber: row.order.orderNumber,
        });
      } else {
        if (!['REQUESTED', 'APPROVED', 'PICKUP_PENDING'].includes(row.status)) {
          throw conflict('RETURN_NOT_CANCELLABLE',
            'لا إلغاء بعد استلام المرتجع', 'Return cannot be cancelled after receipt');
        }
        await tx.returnPickupTask.updateMany({
          where: {
            returnId: id,
            status: { in: ['assigned', 'accepted', 'on_the_way', 'arrived', 'pickup_failed'] },
          },
          data: {
            status: 'cancelled', cancelledAt: now,
            cancelReason: `أُلغي مع إلغاء الإرجاع: ${reason}`,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await unfreezeReturnPayable(tx, {
          returnId: id, actor: user, reason, now,
          orderNumber: row.order.orderNumber,
        });
        nextStatus = 'CANCELLED';
        data.status = nextStatus;
        data.cancelledByUserId = user.userId;
        data.cancelledAt = now;
        data.cancelReason = reason;
      }
      const updated = await tx.returnRequest.update({
        where: { id }, data, include: returnInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'return', entityId: id, action: auditAction,
        actor: user, fromStatus: row.status, toStatus: nextStatus,
        reason, idempotencyKey: key, now,
        metadata: {
          items: updated.items.map((i) => ({
            returnItemId: i.id, inspectionStatus: i.inspectionStatus,
            receivedQuantity: i.receivedQuantity,
            restockedQuantity: i.restockedQuantity,
          })),
        },
      });
      await this.testHooks?.afterDecisionWritten?.();
      const recipients = await caseRecipients(tx, {
        customerId: user.role === 'customer' ? undefined : row.customerId,
        sellerId: user.role === 'seller' ? undefined : row.sellerId,
        includeAdmins: user.role === 'customer' || action === 'inspect',
      });
      if (action === 'inspect' || action === 'cancel') {
        const latestTask = await tx.returnPickupTask.findFirst({
          where: { returnId: id }, orderBy: { seq: 'desc' },
          select: { driverUserId: true },
        });
        if (latestTask) recipients.set(latestTask.driverUserId, 'driver');
      }
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'return', aggregateId: id, type: `return_${action}`,
        titleAr: 'تحديث حالة طلب إرجاع',
        titleEn: 'Return request status updated',
        recipients, orderId: row.orderId, orderNumber: row.order.orderNumber,
        dedupeSuffix: `${action}-${updated.version}`, now,
      });
      return updated;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentReturn(saved, user.role as 'customer' | 'seller' | 'admin', true);
  }

  // ---------- الاستردادات المنفصلة ----------

  private presentRefund(row: RefundRow, audience: 'customer' | 'seller' | 'admin') {
    return {
      id: row.id,
      orderId: row.orderId,
      orderNumber: row.order.orderNumber,
      returnId: row.returnId,
      disputeId: row.disputeId,
      paymentId: audience === 'seller' ? undefined : row.paymentId,
      paymentMethod: row.paymentMethod,
      sellerId: row.sellerId,
      sellerNameAr: row.seller.nameAr, sellerNameEn: row.seller.nameEn,
      amountYer: row.amountYer,
      itemsAmountYer: row.itemsAmountYer,
      deliveryFeeAmountYer: row.deliveryFeeAmountYer,
      deliveryFeeBearer: row.deliveryFeeBearer,
      couponDiscountReversedYer: row.couponDiscountReversedYer,
      grossReversedYer: row.grossReversedYer,
      pickupFeeDeductedYer: row.pickupFeeDeductedYer,
      walletAmountYer: audience === 'seller' ? undefined : row.walletAmountYer,
      grossAmountYer: row.amountYer + row.pickupFeeDeductedYer,
      currency: 'YER' as const,
      status: row.status,
      reason: row.reason,
      createdByUserId: audience === 'admin' ? row.createdByUserId : undefined,
      approvedByUserId: audience === 'admin' ? row.approvedByUserId : undefined,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      approvalReason: row.approvalReason,
      rejectedAt: row.rejectedAt?.toISOString() ?? null,
      rejectionReason: row.rejectionReason,
      executedByUserId: audience === 'admin' ? row.executedByUserId : undefined,
      executedAt: row.executedAt?.toISOString() ?? null,
      executionMethod: row.executionMethod,
      executionReference: audience === 'seller' ? undefined : row.executionReference,
      executionReason: row.executionReason,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      noteAr: 'الاعتماد لا يعني أن أموالاً أُعيدت؛ التنفيذ توثيق تسليم أو مرجع تحويل بمسؤول وتاريخ',
    };
  }

  /**
   * إنشاء سجل استرداد بانتظار الاعتماد داخل معاملة المستدعي،
   * بسقف المدفوع فعلياً تراكمياً وسقف إجمالي بائع الطلب.
   */
  private async createRefundRecord(
    tx: Tx,
    input: {
      actor: Actor; orderId: string; customerId: string; sellerId: string;
      returnId?: string; disputeId?: string;
      amountYer: number; reason: string; now: Date; orderNumber: string;
      /** مكوّن رسم توصيل منفصل (إرجاع فقط) ومن يتحمله بلقطة السياسة. */
      deliveryFeeAmountYer?: number;
      deliveryFeeBearer?: string | null;
      pickupFeeDeductedYer?: number;
    },
  ): Promise<string> {
    const order = await this.lockOrder(tx, input.orderId);
    if (!order) throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
    const activeExisting = await tx.refund.findFirst({
      where: {
        status: { in: ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED'] },
        ...(input.returnId ? { returnId: input.returnId } : { disputeId: input.disputeId }),
      },
      select: { id: true },
    });
    if (activeExisting) {
      throw conflict('REFUND_ALREADY_EXISTS',
        'يوجد استرداد نشط لهذه القضية؛ لا رد مكرر',
        'An active refund already exists for this case');
    }
    const { paidYer, paymentId } = await this.paidActualYer(
      tx, input.orderId, order.payment_method);
    if (paidYer <= 0 && input.amountYer > 0) {
      throw conflict('NOTHING_PAID_TO_REFUND',
        'لا مبلغ مدفوع فعلياً لردّه (تحصيل COD أو تحويل معتمد)',
        'Nothing was actually paid to refund');
    }
    const prior = await tx.refund.aggregate({
      where: {
        orderId: input.orderId,
        status: { in: ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED'] },
      },
      _sum: { amountYer: true },
    });
    if ((prior._sum.amountYer ?? 0) + input.amountYer > paidYer) {
      throw conflict('REFUND_EXCEEDS_PAID_ACTUAL',
        'مجموع الاستردادات يتجاوز المدفوع فعلياً',
        'Total refunds exceed the amount actually paid');
    }
    const deliveryFeeAmountYer = input.deliveryFeeAmountYer ?? 0;
    // مبلغ العناصر قبل خصم رسم الاستلام: عكس خصم الكوبون التناسبي
    // يُحسب منه، والخصم مكوّن منفصل لا ينقص قيمة العناصر المردودة.
    const itemsAmountYer = input.amountYer
      + (input.pickupFeeDeductedYer ?? 0) - deliveryFeeAmountYer;
    if (deliveryFeeAmountYer < 0 || itemsAmountYer < 0) {
      throw bad('INVALID_REFUND_COMPONENTS',
        'مكوّنا الاسترداد (عناصر + رسم توصيل) غير صالحين',
        'Invalid refund components (items + delivery fee)');
    }
    if (deliveryFeeAmountYer > 0
      && !['seller', 'platform'].includes(input.deliveryFeeBearer ?? '')) {
      throw conflict('DELIVERY_FEE_BEARER_CUSTOMER',
        'بحسب لقطة سياسة الطلب يتحمل العميل رسم التوصيل فلا يُرد مع الاسترداد',
        'Per the order policy snapshot the customer bears the delivery fee, so it is not refunded');
    }
    if (deliveryFeeAmountYer > 0) {
      const priorFee = await tx.refund.aggregate({
        where: {
          orderId: input.orderId,
          status: { in: ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED'] },
        },
        _sum: { deliveryFeeAmountYer: true },
      });
      if ((priorFee._sum.deliveryFeeAmountYer ?? 0) + deliveryFeeAmountYer
        > order.delivery_fee_yer) {
        throw conflict('DELIVERY_FEE_REFUND_EXCEEDS_CHARGED',
          'مجموع رد رسم التوصيل يتجاوز الرسم المحصّل في الطلب',
          'Delivery fee refunds exceed the fee charged on the order');
      }
    }
    const priorSeller = await tx.refund.findMany({
      where: {
        orderId: input.orderId, sellerId: input.sellerId,
        status: { in: ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED'] },
      },
      select: { amountYer: true, itemsAmountYer: true, deliveryFeeAmountYer: true },
    });
    const priorItemsYer = priorSeller.reduce(
      (a, r) => a + (r.itemsAmountYer ?? r.amountYer - r.deliveryFeeAmountYer), 0);
    const shares = await couponRefundShares(tx, {
      orderId: input.orderId, sellerId: input.sellerId,
      priorItemsNetYer: priorItemsYer, itemsNetYer: itemsAmountYer,
    });
    if (priorItemsYer + itemsAmountYer > shares.customerItemsValueYer) {
      throw conflict('REFUND_EXCEEDS_SELLER_GROSS',
        'مجموع استردادات عناصر هذا البائع يتجاوز ما دفعه العميل عنها بعد الخصم',
        'Item refunds for this seller exceed what the customer paid for them after discount');
    }
    const payable = await tx.sellerPayable.findUnique({
      where: { orderId_sellerId: { orderId: input.orderId, sellerId: input.sellerId } },
      select: { id: true },
    });
    const refundId = randomUUID();
    await tx.refund.create({
      data: {
        id: refundId, orderId: input.orderId, customerId: input.customerId,
        sellerId: input.sellerId, payableId: payable?.id ?? null,
        returnId: input.returnId ?? null, disputeId: input.disputeId ?? null,
        paymentId, paymentMethod: order.payment_method,
        amountYer: input.amountYer,
        itemsAmountYer,
        deliveryFeeAmountYer,
        couponDiscountReversedYer: shares.couponDiscountReversedYer,
        grossReversedYer: shares.grossReversedYer,
        pickupFeeDeductedYer: input.pickupFeeDeductedYer ?? 0,
        deliveryFeeBearer: deliveryFeeAmountYer > 0
          ? input.deliveryFeeBearer ?? null : null,
        status: 'PENDING_APPROVAL',
        reason: input.reason, createdByUserId: input.actor.userId,
        createdAt: input.now, updatedAt: input.now,
      },
    });
    await auditAfterSales(tx, {
      entityType: 'refund', entityId: refundId, action: 'refund_created',
      actor: input.actor, toStatus: 'PENDING_APPROVAL', reason: input.reason,
      now: input.now,
      metadata: {
        orderId: input.orderId, sellerId: input.sellerId,
        returnId: input.returnId ?? null, disputeId: input.disputeId ?? null,
        amountYer: input.amountYer, itemsAmountYer,
        deliveryFeeAmountYer,
        deliveryFeeBearer: input.deliveryFeeBearer ?? null,
        paidActualYer: paidYer,
        paymentMethod: order.payment_method,
      },
    });
    const recipients = await caseRecipients(tx, {
      customerId: input.customerId, sellerId: input.sellerId, includeAdmins: true,
    });
    await enqueueAfterSalesNotifications(tx, {
      aggregateType: 'refund', aggregateId: refundId, type: 'refund_created',
      titleAr: 'استرداد بانتظار اعتماد إدارة منفصل عن قبول الإرجاع',
      titleEn: 'A refund awaits admin approval, separate from return acceptance',
      recipients, orderId: input.orderId, orderNumber: input.orderNumber,
      dedupeSuffix: 'created', now: input.now,
    });
    return refundId;
  }

  async createRefundForReturn(
    user: AuthPrincipal, returnId: string, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['amountYer', 'deliveryFeeAmountYer', 'reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const amountYer = intOf(dto.amountYer, 'INVALID_REFUND_AMOUNT',
      'مبلغ استرداد العناصر غير صالح', 'Items refund amount is invalid');
    if (amountYer < 0) {
      throw bad('INVALID_REFUND_AMOUNT', 'مبلغ استرداد العناصر لا يكون سالباً',
        'Items refund amount cannot be negative');
    }
    const deliveryFeeAmountYer = dto.deliveryFeeAmountYer === undefined
      ? 0
      : intOf(dto.deliveryFeeAmountYer, 'INVALID_DELIVERY_FEE_REFUND',
        'مبلغ رد رسم التوصيل غير صالح', 'Delivery fee refund amount is invalid');
    if (deliveryFeeAmountYer < 0) {
      throw bad('INVALID_DELIVERY_FEE_REFUND',
        'مبلغ رد رسم التوصيل لا يكون سالباً',
        'Delivery fee refund cannot be negative');
    }
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "return_requests" WHERE "id" = ${returnId} FOR UPDATE`;
      const row = await tx.returnRequest.findUnique({
        where: { id: returnId }, include: returnInclude,
      });
      if (!row) throw notFound('RETURN_NOT_FOUND', 'طلب الإرجاع غير موجود', 'Return not found');
      if (key && await idempotentReplay(tx, key, 'return', returnId, 'refund_created_for_return')) {
        const existing = await tx.refund.findFirst({
          where: { returnId }, orderBy: { seq: 'desc' }, include: refundInclude,
        });
        if (existing) return existing;
      }
      if (row.status !== 'INSPECTED') {
        throw conflict('RETURN_NOT_INSPECTED',
          'لا استرداد قبل استلام المرتجع وفحصه؛ القبول وحده لا يعني أموالاً أُعيدت',
          'No refund before receipt and inspection; acceptance alone is not money back');
      }
      const returnTotalYer = row.items.reduce((a, i) => a + i.lineAmountYer, 0);
      if (amountYer > returnTotalYer) {
        throw bad('REFUND_EXCEEDS_RETURN_TOTAL',
          'مبلغ الاسترداد يتجاوز قيمة عناصر الإرجاع',
          'Refund exceeds the returned items value');
      }
      // خصم رسم الاستلام من الاسترداد مرة واحدة إن اختيرت طريقته؛
      // إن كان الاسترداد أصغر من الرسم خُصم كله وبقي الباقي مستحقاً
      // نقداً موثقاً، ولا تحصيل نقدي وخصم معاً لنفس الرسم.
      const grossRefundYer = amountYer + deliveryFeeAmountYer;
      const pickupFeeDeductedYer =
        row.pickupFeeSettlementStatus === 'deduction_pending'
          ? Math.min(row.pickupFeeRemainingYer, grossRefundYer)
          : 0;
      const refundId = await this.createRefundRecord(tx, {
        actor: user, orderId: row.orderId, customerId: row.customerId,
        sellerId: row.sellerId, returnId,
        amountYer: grossRefundYer - pickupFeeDeductedYer,
        deliveryFeeAmountYer,
        deliveryFeeBearer: row.deliveryFeeBearer,
        pickupFeeDeductedYer,
        reason, now,
        orderNumber: row.order.orderNumber,
      });
      if (key) {
        await auditAfterSales(tx, {
          entityType: 'return', entityId: returnId,
          action: 'refund_created_for_return', actor: user,
          reason, idempotencyKey: key, now, metadata: { refundId, amountYer },
        });
      }
      return tx.refund.findUniqueOrThrow({ where: { id: refundId }, include: refundInclude });
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentRefund(saved, 'admin');
  }

  async listRefunds(user: AuthPrincipal, query: Record<string, string | undefined>) {
    const where: Prisma.RefundWhereInput = {};
    if (user.role === 'customer') where.customerId = user.userId;
    else if (user.role === 'seller') {
      if (!user.sellerId) return [];
      where.sellerId = user.sellerId;
    } else if (query.sellerId) where.sellerId = query.sellerId;
    if (query.status) {
      const valid = ['PENDING_APPROVAL', 'APPROVED', 'EXECUTED', 'REJECTED', 'CANCELLED'];
      if (!valid.includes(query.status)) {
        throw bad('INVALID_STATUS', 'حالة استرداد غير صالحة', 'Invalid refund status');
      }
      where.status = query.status;
    }
    const rows = await this.prisma.refund.findMany({
      where, include: refundInclude, orderBy: { seq: 'desc' }, take: 200,
    });
    return rows.map((r) => this.presentRefund(r, user.role as 'customer' | 'seller' | 'admin'));
  }

  async getRefund(user: AuthPrincipal, id: string) {
    const row = await this.prisma.refund.findUnique({ where: { id }, include: refundInclude });
    if (!row) throw notFound('REFUND_NOT_FOUND', 'الاسترداد غير موجود', 'Refund not found');
    this.assertCaseParticipant(user, row, 'REFUND_NOT_FOUND', 'الاسترداد غير موجود', 'Refund not found');
    return {
      ...this.presentRefund(row, user.role as 'customer' | 'seller' | 'admin'),
      auditLog: await this.auditTrail('refund', id),
    };
  }

  /**
   * اعتماد استرداد: دفتر مستحق ردّ وعكس بائع وتجميد مستهلك وحالة
   * دفع تحويل، كلها معاملة واحدة. الاعتماد لا يعني تنفيذ الرد.
   */
  async approveRefund(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "refunds" WHERE "id" = ${id} FOR UPDATE`;
      const refund = await tx.refund.findUnique({ where: { id }, include: refundInclude });
      if (!refund) throw notFound('REFUND_NOT_FOUND', 'الاسترداد غير موجود', 'Refund not found');
      if (await idempotentReplay(tx, key, 'refund', id, 'refund_approved')) return refund;
      if (refund.status !== 'PENDING_APPROVAL') {
        throw conflict('REFUND_NOT_PENDING_APPROVAL',
          'الاسترداد ليس بانتظار الاعتماد', 'Refund is not pending approval');
      }
      await assertSeparation(tx, user, refund.createdByUserId,
        'منشئ الاسترداد أو حاسم المنازعة لا يعتمده بنفسه متى وُجدت إدارة أخرى',
        'Refund creator cannot approve it when another admin exists');
      if (refund.returnId) {
        const ret = await tx.returnRequest.findUnique({
          where: { id: refund.returnId },
          select: { decidedByUserId: true, status: true },
        });
        if (ret?.status !== 'INSPECTED') {
          throw conflict('RETURN_NOT_INSPECTED',
            'الإرجاع ليس مفحوصاً فلا اعتماد استرداد',
            'Return is not inspected; refund cannot be approved');
        }
        await assertSeparation(tx, user, ret.decidedByUserId,
          'قابل الإرجاع لا يعتمد استرداده بنفسه متى وُجدت إدارة أخرى',
          'Return approver cannot approve its refund when another admin exists');
      }
      const order = await this.lockOrder(tx, refund.orderId);
      if (!order) throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      // إعادة تحقق سقف المدفوع فعلياً داخل المعاملة المقفلة.
      const { paidYer } = await this.paidActualYer(tx, refund.orderId, refund.paymentMethod);
      const priorApproved = await tx.refund.aggregate({
        where: {
          orderId: refund.orderId, id: { not: id },
          status: { in: ['APPROVED', 'EXECUTED'] },
        },
        _sum: { amountYer: true },
      });
      if ((priorApproved._sum.amountYer ?? 0) + refund.amountYer > paidYer) {
        throw conflict('REFUND_EXCEEDS_PAID_ACTUAL',
          'مجموع الاستردادات المعتمدة يتجاوز المدفوع فعلياً',
          'Approved refunds exceed the amount actually paid');
      }
      // حصة المحفظة من هذا الاسترداد (الدفعة 46): هدف تراكمي
      // تناسبي مع حصة المحفظة من الإجمالي، لا يتجاوز المدفوع
      // منها، وتُحفظ على الاسترداد لتُقيد عكسياً عند التنفيذ؛
      // الباقي رد خارجي (نقد COD/مرجع تحويل) كما كان.
      const priorWallet = await tx.refund.aggregate({
        where: {
          orderId: refund.orderId, id: { not: id },
          status: { in: ['APPROVED', 'EXECUTED'] },
        },
        _sum: { walletAmountYer: true },
      });
      const walletAmountYer = walletRefundShare({
        walletPaidYer: order.wallet_paid_yer,
        totalYer: order.total_yer,
        priorApprovedRefundYer: priorApproved._sum.amountYer ?? 0,
        priorWalletShareYer: priorWallet._sum.walletAmountYer ?? 0,
        refundAmountYer: refund.amountYer,
      });
      const externalAmountYer = refund.amountYer - walletAmountYer;
      // مستحق ردّ للعميل مرتبط بالدفعة/التحصيل الأصلي عبر الدفتر.
      let originalEntryId: string | null = null;
      if (refund.paymentMethod === 'manual_transfer' && refund.paymentId) {
        const received = await tx.financialLedgerEntry.findFirst({
          where: { paymentId: refund.paymentId, entryType: 'manual_transfer_received' },
          orderBy: { seq: 'asc' },
        });
        if (!received) throw new Error('Manual transfer received ledger entry missing');
        originalEntryId = received.id;
        if (externalAmountYer > 0) {
          await tx.financialLedgerEntry.create({
            data: {
              id: randomUUID(), entryType: 'reversal',
              partyType: 'platform', partyId: 'platform',
              customerId: refund.customerId, orderId: refund.orderId,
              paymentId: refund.paymentId, returnId: refund.returnId,
              disputeId: refund.disputeId, refundId: id,
              reversalOfId: received.id, amountYer: -externalAmountYer,
              currency: 'YER',
              idempotencyKey: `financial:reversal:${received.id}:refund:${id}`,
              metadata: {
                originalEntryType: 'manual_transfer_received', reason,
                orderNumber: refund.order.orderNumber, refundId: id,
                walletAmountYer,
              },
              createdAt: now,
            },
          });
        }
      } else {
        const collection = await tx.codCollection.findFirst({
          where: { orderId: refund.orderId, outcome: { in: ['full', 'partial'] } },
          orderBy: { seq: 'asc' },
        });
        const collectionEntry = collection
          ? await tx.financialLedgerEntry.findFirst({
              where: { collectionId: collection.id, entryType: 'cod_collection' },
              orderBy: { seq: 'asc' },
            })
          : null;
        originalEntryId = collectionEntry?.id ?? null;
      }
      const dueEntry = await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(), entryType: 'customer_refund_due',
          partyType: 'customer', partyId: refund.customerId,
          customerId: refund.customerId, orderId: refund.orderId,
          paymentId: refund.paymentId, returnId: refund.returnId,
          disputeId: refund.disputeId, refundId: id,
          amountYer: refund.amountYer, currency: 'YER',
          idempotencyKey: `financial:customer-refund-due:${id}`,
          metadata: {
            reason, orderNumber: refund.order.orderNumber, refundId: id,
            originalEntryId, paymentMethod: refund.paymentMethod,
          },
          createdAt: now,
        },
      });
      if (refund.pickupFeeDeductedYer > 0 && refund.returnId) {
        await tx.financialLedgerEntry.create({
          data: {
            id: randomUUID(),
            entryType: 'return_pickup_fee_refund_deduction',
            partyType: 'customer', partyId: refund.customerId,
            customerId: refund.customerId, sellerId: refund.sellerId,
            orderId: refund.orderId, returnId: refund.returnId,
            refundId: id,
            amountYer: -refund.pickupFeeDeductedYer, currency: 'YER',
            idempotencyKey: `financial:return-pickup-fee-deduction:${id}`,
            metadata: {
              reason, orderNumber: refund.order.orderNumber, refundId: id,
            },
            createdAt: now,
          },
        });
        const retFee = await tx.returnRequest.findUniqueOrThrow({
          where: { id: refund.returnId },
          select: { pickupFeeAmountYer: true, pickupFeeRemainingYer: true },
        });
        const remaining = Math.max(
          0, retFee.pickupFeeRemainingYer - refund.pickupFeeDeductedYer);
        await tx.returnRequest.update({
          where: { id: refund.returnId },
          data: {
            pickupFeeSettlementStatus: remaining > 0
              ? 'partially_deducted' : 'deducted_from_refund',
            pickupFeeRemainingYer: remaining,
            pickupFeeSettledAt: remaining > 0 ? null : now,
            updatedAt: now,
          },
        });
      }
      // عكس مستحق البائع بمكوّن العناصر فقط؛ رسم التوصيل مكوّن
      // منفصل يتحمله من تعيّنه لقطة السياسة بحركة دفتر موثقة.
      let sellerNetYer = 0;
      let debitYer = 0;
      const itemsAmountYer = refund.itemsAmountYer
        ?? refund.amountYer - refund.deliveryFeeAmountYer;
      // عكس الخصم تناسبياً: الصافي للعميل يتحول إلى إجمالي مستحق
      // معكوس وحصة خصم معكوسة بتراكم الاستردادات المعتمدة فقط.
      const priorApprovedSeller = await tx.refund.findMany({
        where: {
          orderId: refund.orderId, sellerId: refund.sellerId,
          id: { not: id }, status: { in: ['APPROVED', 'EXECUTED'] },
        },
        select: { amountYer: true, itemsAmountYer: true, deliveryFeeAmountYer: true },
      });
      const priorApprovedItemsYer = priorApprovedSeller.reduce(
        (a, r) => a + (r.itemsAmountYer ?? r.amountYer - r.deliveryFeeAmountYer), 0);
      const refundShares = await couponRefundShares(tx, {
        orderId: refund.orderId, sellerId: refund.sellerId,
        priorItemsNetYer: priorApprovedItemsYer,
        itemsNetYer: itemsAmountYer,
      });
      if (refund.payableId && refundShares.grossReversedYer > 0) {
        const payable = await lockPayableById(tx, refund.payableId);
        if (payable) {
          const applied = await applySellerRefund(tx, {
            payable, grossAmountYer: refundShares.grossReversedYer,
            actor: user,
            reason, now, orderNumber: refund.order.orderNumber,
            refundId: id, returnId: refund.returnId ?? undefined,
            disputeId: refund.disputeId ?? undefined,
            paymentId: refund.paymentId ?? undefined,
            platformDiscountReversedYer:
              refundShares.platformDiscountReversedYer,
            couponDiscountReversedYer:
              refundShares.couponDiscountReversedYer,
          });
          sellerNetYer = applied.netYer;
          debitYer = applied.debitYer;
        }
      }
      if (refund.deliveryFeeAmountYer > 0
        && refund.deliveryFeeBearer === 'seller' && refund.payableId) {
        const charged = await applySellerDeliveryFeeCharge(tx, {
          payableId: refund.payableId,
          amountYer: refund.deliveryFeeAmountYer,
          actor: user, reason, now,
          orderNumber: refund.order.orderNumber,
          refundId: id, returnId: refund.returnId ?? undefined,
          paymentId: refund.paymentId ?? undefined,
        });
        debitYer += charged.debitYer;
      } else if (refund.deliveryFeeAmountYer > 0
        && refund.deliveryFeeBearer === 'platform') {
        await tx.financialLedgerEntry.create({
          data: {
            id: randomUUID(),
            entryType: 'delivery_fee_platform_cost',
            partyType: 'platform', partyId: 'platform',
            customerId: refund.customerId, orderId: refund.orderId,
            paymentId: refund.paymentId, returnId: refund.returnId,
            disputeId: refund.disputeId, refundId: id,
            amountYer: -refund.deliveryFeeAmountYer,
            currency: 'YER',
            idempotencyKey: `financial:delivery-fee-platform-cost:${id}`,
            metadata: {
              reason, orderNumber: refund.order.orderNumber,
              refundId: id, bearer: 'platform',
            },
            createdAt: now,
          },
        });
      }
      // حالة دفع التحويل: REFUND_PENDING عند اكتمال المعتمد كاملاً.
      if (refund.paymentMethod === 'manual_transfer' && refund.paymentId) {
        const payment = await tx.orderPayment.findUniqueOrThrow({
          where: { id: refund.paymentId },
        });
        const cumulativeApproved = (priorApproved._sum.amountYer ?? 0) + refund.amountYer;
        const cumulativeExternal = cumulativeApproved
          - ((priorWallet._sum.walletAmountYer ?? 0) + walletAmountYer);
        if (cumulativeExternal >= payment.amountYer && payment.status === 'APPROVED') {
          await tx.orderPayment.update({
            where: { id: payment.id },
            data: {
              status: 'REFUND_PENDING', refundReason: reason,
              refundRequestedByUserId: user.userId, refundDueAt: now,
              version: { increment: 1 }, updatedAt: now,
            },
          });
          await tx.paymentAuditLog.create({
            data: {
              id: randomUUID(), paymentId: payment.id, orderId: refund.orderId,
              action: 'refund_pending', actorUserId: user.userId,
              actorRole: user.role, fromStatus: 'APPROVED',
              toStatus: 'REFUND_PENDING', reason,
              metadata: { amountYer: cumulativeApproved, refundId: id },
              at: now,
            },
          });
        }
      }
      const updated = await tx.refund.update({
        where: { id },
        data: {
          couponDiscountReversedYer: refundShares.couponDiscountReversedYer,
          grossReversedYer: refundShares.grossReversedYer,
          walletAmountYer,
          status: 'APPROVED', approvedByUserId: user.userId,
          approvedAt: now, approvalReason: reason,
          version: { increment: 1 }, updatedAt: now,
        },
        include: refundInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'refund', entityId: id, action: 'refund_approved',
        actor: user, fromStatus: 'PENDING_APPROVAL', toStatus: 'APPROVED',
        reason, idempotencyKey: key, now,
        metadata: {
          amountYer: refund.amountYer, walletAmountYer, sellerNetYer, debitYer,
          dueEntryId: dueEntry.id, originalEntryId,
        },
      });
      await this.testHooks?.afterRefundLedgerWritten?.();
      const recipients = await caseRecipients(tx, {
        customerId: refund.customerId, sellerId: refund.sellerId,
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'refund', aggregateId: id, type: 'refund_approved',
        titleAr: 'اعتُمد استردادك وبانتظار تنفيذ الرد الموثق',
        titleEn: 'Your refund was approved and awaits documented execution',
        recipients, orderId: refund.orderId,
        orderNumber: refund.order.orderNumber,
        dedupeSuffix: 'approved', now,
      });
      return updated;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentRefund(saved, 'admin');
  }

  async rejectRefund(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "refunds" WHERE "id" = ${id} FOR UPDATE`;
      const refund = await tx.refund.findUnique({ where: { id }, include: refundInclude });
      if (!refund) throw notFound('REFUND_NOT_FOUND', 'الاسترداد غير موجود', 'Refund not found');
      if (await idempotentReplay(tx, key, 'refund', id, 'refund_rejected')) return refund;
      if (refund.status !== 'PENDING_APPROVAL') {
        throw conflict('REFUND_NOT_PENDING_APPROVAL',
          'لا رفض إلا لاسترداد بانتظار الاعتماد', 'Only a pending refund can be rejected');
      }
      if (refund.pickupFeeDeductedYer > 0 && refund.returnId) {
        const retFee = await tx.returnRequest.findUnique({
          where: { id: refund.returnId },
          select: { pickupFeeAmountYer: true },
        });
        if (retFee) {
          await tx.returnRequest.update({
            where: { id: refund.returnId },
            data: {
              pickupFeeSettlementStatus: 'deduction_pending',
              pickupFeeRemainingYer: retFee.pickupFeeAmountYer,
              updatedAt: now,
            },
          });
        }
      }
      // رفض استرداد منازعة يفك تجميدها المحفوظ له.
      if (refund.disputeId) {
        const dispute = await tx.dispute.findUnique({ where: { id: refund.disputeId } });
        if (dispute?.payableId && dispute.frozenYer > 0) {
          await unfreezePayableAmount(tx, {
            payableId: dispute.payableId, amountYer: dispute.frozenYer,
            actor: user, reason, now,
            orderNumber: refund.order.orderNumber, disputeId: dispute.id,
          });
          await tx.dispute.update({
            where: { id: dispute.id },
            data: { frozenYer: 0, updatedAt: now },
          });
        }
      }
      const updated = await tx.refund.update({
        where: { id },
        data: {
          status: 'REJECTED', rejectedByUserId: user.userId,
          rejectedAt: now, rejectionReason: reason,
          version: { increment: 1 }, updatedAt: now,
        },
        include: refundInclude,
      });
      await auditAfterSales(tx, {
        entityType: 'refund', entityId: id, action: 'refund_rejected',
        actor: user, fromStatus: 'PENDING_APPROVAL', toStatus: 'REJECTED',
        reason, idempotencyKey: key, now,
        metadata: { amountYer: refund.amountYer },
      });
      const recipients = await caseRecipients(tx, {
        customerId: refund.customerId, sellerId: refund.sellerId,
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'refund', aggregateId: id, type: 'refund_rejected',
        titleAr: 'رُفض استرداد بسبب موثق',
        titleEn: 'A refund was rejected with a documented reason',
        recipients, orderId: refund.orderId,
        orderNumber: refund.order.orderNumber,
        dedupeSuffix: 'rejected', now,
      });
      return updated;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentRefund(saved, 'admin');
  }

  /**
   * تنفيذ الرد: توثيق تسليم نقدي COD أو مرجع تحويل، بمسؤول
   * وتاريخ وسبب. لا تحويل بنكي آلي؛ النظام يسجّل ما نُفّذ خارجياً.
   */
  async executeRefund(user: AuthPrincipal, id: string, body: unknown, headerKey?: string) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason', 'executionMethod', 'executionReference', 'idempotencyKey']);
    const reason = reasonOf(dto);
    const executionMethod = enumOf(
      dto.executionMethod, ['cash', 'transfer', 'wallet'] as const,
      'INVALID_EXECUTION_METHOD', 'وسيلة تنفيذ الرد: نقدي أو تحويل أو محفظة',
      'Execution method must be cash, transfer or wallet');
    const executionReference = requiredText(dto.executionReference, 3, 120,
      'EXECUTION_REFERENCE_REQUIRED',
      'مرجع/إقرار تنفيذ الرد مطلوب', 'Refund execution reference is required');
    const key = idempotencyOf(dto, headerKey);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "refunds" WHERE "id" = ${id} FOR UPDATE`;
      const refund = await tx.refund.findUnique({ where: { id }, include: refundInclude });
      if (!refund) throw notFound('REFUND_NOT_FOUND', 'الاسترداد غير موجود', 'Refund not found');
      if (await idempotentReplay(tx, key, 'refund', id, 'refund_executed')) return refund;
      if (refund.status !== 'APPROVED') {
        throw conflict('REFUND_NOT_APPROVED',
          'لا تنفيذ إلا لاسترداد معتمد؛ الاعتماد وحده لا يعني أموالاً أُعيدت',
          'Only an approved refund can be executed');
      }
      await assertSeparation(tx, user, refund.approvedByUserId,
        'معتمِد الاسترداد لا ينفذ ردّه بنفسه متى وُجدت إدارة أخرى',
        'Refund approver cannot execute it when another admin exists');
      await assertSeparation(tx, user, refund.createdByUserId,
        'منشئ الاسترداد لا ينفذ ردّه بنفسه متى وُجدت إدارة أخرى',
        'Refund creator cannot execute it when another admin exists');
      // حصة محفظة كاملة: التنفيذ قيد عكسي للمحفظة وحده بلا
      // نقد/تحويل خارجي؛ حصة جزئية: الوسيلة توثق الباقي الخارجي
      // وحصة المحفظة تُقيد تلقائياً في المعاملة نفسها (الدفعة 46).
      const walletAmountYer = refund.walletAmountYer;
      const externalAmountYer = refund.amountYer - walletAmountYer;
      if (externalAmountYer === 0 && walletAmountYer > 0
        && executionMethod !== 'wallet') {
        throw bad('WALLET_REFUND_MUST_USE_WALLET',
          'هذا الاسترداد كاملاً من المحفظة ويُنفذ بقيد عكسي إليها',
          'This refund is fully from the wallet and executes as a wallet reversal');
      }
      if (externalAmountYer > 0 && refund.paymentMethod === 'cod'
        && executionMethod !== 'cash') {
        throw bad('COD_REFUND_MUST_BE_CASH_DOCUMENTED',
          'رد COD توثيق تسليم مبلغ نقدي للعميل بمرجع/إقرار',
          'COD refunds document cash handed to the customer');
      }
      if (externalAmountYer > 0 && refund.paymentMethod === 'manual_transfer'
        && executionMethod !== 'transfer') {
        throw bad('TRANSFER_REFUND_MUST_HAVE_REFERENCE',
          'رد التحويل اليدوي بمرجع تحويل موثق',
          'Manual transfer refunds require a transfer reference');
      }
      const dueEntry = await tx.financialLedgerEntry.findUnique({
        where: { idempotencyKey: `financial:customer-refund-due:${id}` },
      });
      if (!dueEntry) throw new Error('Customer refund due ledger entry missing');
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: refund.paymentMethod === 'manual_transfer'
            ? 'manual_transfer_refund_paid' : 'customer_refund_paid',
          partyType: 'customer', partyId: refund.customerId,
          customerId: refund.customerId, orderId: refund.orderId,
          paymentId: refund.paymentId, returnId: refund.returnId,
          disputeId: refund.disputeId, refundId: id,
          reversalOfId: dueEntry.id, amountYer: -refund.amountYer,
          currency: 'YER',
          idempotencyKey: `financial:customer-refund-paid:${id}`,
          metadata: {
            reason, executionMethod, executionReference,
            orderNumber: refund.order.orderNumber, refundId: id,
            walletAmountYer, externalAmountYer,
          },
          createdAt: now,
        },
      });
      // دفع تحويل مكتمل الرد كاملاً يصبح REFUNDED.
      if (refund.paymentMethod === 'manual_transfer' && refund.paymentId) {
        const payment = await tx.orderPayment.findUniqueOrThrow({
          where: { id: refund.paymentId },
        });
        const executed = await tx.refund.aggregate({
          where: { paymentId: refund.paymentId, status: 'EXECUTED' },
          _sum: { amountYer: true, walletAmountYer: true },
        });
        const executedExternal = (executed._sum.amountYer ?? 0)
          - (executed._sum.walletAmountYer ?? 0) + externalAmountYer;
        if (executedExternal >= payment.amountYer
          && payment.status === 'REFUND_PENDING') {
          await tx.orderPayment.update({
            where: { id: payment.id },
            data: {
              status: 'REFUNDED', refundedByUserId: user.userId,
              refundedAt: now, refundReference: executionReference,
              version: { increment: 1 }, updatedAt: now,
            },
          });
          await tx.paymentAuditLog.create({
            data: {
              id: randomUUID(), paymentId: payment.id, orderId: refund.orderId,
              action: 'refunded', actorUserId: user.userId, actorRole: user.role,
              fromStatus: 'REFUND_PENDING', toStatus: 'REFUNDED', reason,
              metadata: { amountYer: payment.amountYer, refundId: id, executionReference },
              at: now,
            },
          });
        }
      }
      const updated = await tx.refund.update({
        where: { id },
        data: {
          status: 'EXECUTED', executedByUserId: user.userId, executedAt: now,
          executionMethod, executionReference, executionReason: reason,
          version: { increment: 1 }, updatedAt: now,
        },
        include: refundInclude,
      });
      // ولاء الاسترداد داخل معاملة التنفيذ نفسها (الدفعة 39):
      // كسب يُعكس ونقاط مستبدلة تعود تناسبياً تراكمياً بلا تكرار.
      await adjustLoyaltyForRefund(tx, {
        orderId: refund.orderId,
        refundId: id,
        refundItemsYer: refund.itemsAmountYer
          ?? Math.max(0, refund.amountYer - refund.deliveryFeeAmountYer),
        now,
        actorUserId: user.userId,
        actorRole: user.role,
        reason: 'نُفّذ استرداد فعُدّل كسب النقاط وأُعيد المستبدل تناسبياً',
      });
      // عكس مكافأة إحالة إن هبط صافي الطلب المؤهل تحت حد
      // لقطة الاستحقاق بعد الاسترداد المنفذ (الدفعة 45).
      await reverseReferralForRefund(tx, {
        orderId: refund.orderId,
        refundId: id,
        now,
        actorUserId: user.userId,
        actorRole: user.role,
      });
      // حصة المحفظة تعود بقيد عكسي مرة واحدة بسقف المدفوع منها
      // داخل معاملة التنفيذ نفسها (الدفعة 46).
      await creditWalletRefund(tx, {
        orderId: refund.orderId,
        refundId: id,
        walletAmountYer,
        actorUserId: user.userId,
        actorRole: user.role,
        now,
      });
      await auditAfterSales(tx, {
        entityType: 'refund', entityId: id, action: 'refund_executed',
        actor: user, fromStatus: 'APPROVED', toStatus: 'EXECUTED',
        reason, idempotencyKey: key, now,
        metadata: {
          amountYer: refund.amountYer, walletAmountYer, externalAmountYer,
          executionMethod, executionReference,
        },
      });
      await this.testHooks?.afterRefundLedgerWritten?.();
      // إكمال الإرجاع وإغلاق المنازعة بعد تنفيذ الرد فعلياً.
      if (refund.returnId) {
        const ret = await tx.returnRequest.findUnique({ where: { id: refund.returnId } });
        if (ret?.status === 'INSPECTED') {
          await tx.returnRequest.update({
            where: { id: ret.id },
            data: {
              status: 'COMPLETED', completedAt: now,
              completionReason: `اكتمل بتنفيذ الاسترداد الموثق: ${reason}`,
              version: { increment: 1 }, updatedAt: now,
            },
          });
          await auditAfterSales(tx, {
            entityType: 'return', entityId: ret.id, action: 'return_complete',
            actor: user, fromStatus: 'INSPECTED', toStatus: 'COMPLETED',
            reason, now, metadata: { refundId: id },
          });
          await unfreezeReturnPayable(tx, {
            returnId: ret.id, actor: user, reason, now,
            orderNumber: refund.order.orderNumber,
          });
        }
      }
      if (refund.disputeId) {
        const dispute = await tx.dispute.findUnique({ where: { id: refund.disputeId } });
        if (dispute?.status === 'RESOLVED') {
          await tx.dispute.update({
            where: { id: dispute.id },
            data: {
              status: 'CLOSED', closedAt: now, frozenYer: 0,
              version: { increment: 1 }, updatedAt: now,
            },
          });
          await auditAfterSales(tx, {
            entityType: 'dispute', entityId: dispute.id, action: 'dispute_close',
            actor: user, fromStatus: 'RESOLVED', toStatus: 'CLOSED',
            reason, now, metadata: { refundId: id },
          });
        }
      }
      const recipients = await caseRecipients(tx, {
        customerId: refund.customerId, sellerId: refund.sellerId,
      });
      await enqueueAfterSalesNotifications(tx, {
        aggregateType: 'refund', aggregateId: id, type: 'refund_executed',
        titleAr: 'نُفّذ رد مبلغك بتوثيق مرجع',
        titleEn: 'Your refund was executed with a documented reference',
        recipients, orderId: refund.orderId,
        orderNumber: refund.order.orderNumber,
        dedupeSuffix: 'executed', now,
      });
      return updated;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentRefund(saved, 'admin');
  }

  // ---------- تقرير مطابقة ما بعد البيع ----------

  async adminReport() {
    const [reviews, disputes, returns, refunds, ledger, payables] = await Promise.all([
      this.prisma.productReview.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.dispute.findMany({}),
      this.prisma.returnRequest.findMany({ include: { items: true } }),
      this.prisma.refund.findMany({}),
      this.prisma.financialLedgerEntry.findMany({
        where: {
          OR: [
            { refundId: { not: null } },
            { entryType: { in: ['customer_refund_due', 'customer_refund_paid', 'manual_transfer_refund_paid'] } },
          ],
        },
        orderBy: { seq: 'asc' },
      }),
      this.prisma.sellerPayable.findMany({}),
    ]);
    const byStatus = (rows: { status: string }[]) => Object.fromEntries(
      [...new Set(rows.map((r) => r.status))].sort().map((status) => [
        status, rows.filter((r) => r.status === status).length,
      ]));
    const approvedYer = refunds
      .filter((r) => ['APPROVED', 'EXECUTED'].includes(r.status))
      .reduce((a, r) => a + r.amountYer, 0);
    const executedYer = refunds
      .filter((r) => r.status === 'EXECUTED')
      .reduce((a, r) => a + r.amountYer, 0);
    const dueYer = ledger
      .filter((e) => e.entryType === 'customer_refund_due' && e.refundId)
      .reduce((a, e) => a + e.amountYer, 0);
    const paidYer = ledger
      .filter((e) => ['customer_refund_paid', 'manual_transfer_refund_paid'].includes(e.entryType)
        && e.refundId)
      .reduce((a, e) => a - e.amountYer, 0);
    const frozenDisputesYer = disputes
      .filter((d) => ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW', 'RESOLVED'].includes(d.status))
      .reduce((a, d) => a + d.frozenYer, 0);
    const frozenPayablesYer = payables.reduce((a, p) => a + p.frozenYer, 0);
    const restockedUnits = returns.flatMap((r) => r.items)
      .reduce((a, i) => a + i.restockedQuantity, 0);
    const stockMovements = await this.prisma.stockMovement.aggregate({
      where: { type: 'return_restock' },
      _sum: { quantityDelta: true },
    });
    return {
      reviewsByStatus: Object.fromEntries(
        reviews.map((r) => [r.status, r._count._all])),
      disputesByStatus: byStatus(disputes),
      returnsByStatus: byStatus(returns),
      refundsByStatus: byStatus(refunds),
      totals: {
        refundApprovedYer: approvedYer,
        refundExecutedYer: executedYer,
        refundOutstandingYer: approvedYer - executedYer,
        frozenDisputesYer,
        frozenPayablesYer,
        restockedUnits,
        currency: 'YER' as const,
      },
      reconciliation: {
        refundDueMatchesApproved: dueYer === approvedYer,
        refundPaidMatchesExecuted: paidYer === executedYer,
        frozenDisputesMatchPayables: frozenDisputesYer === frozenPayablesYer,
        restockedMatchesStockMovements:
          restockedUnits === (stockMovements._sum.quantityDelta ?? 0),
        refundsWithinPaidActualPerOrder: await this.refundsWithinPaidActual(refunds),
      },
      noteAr: 'الاعتماد لا يعني تنفيذ الرد، والتجميد منفصل عن المحتجز والمصروف، والعمولة 0% افتراض صريح',
    };
  }

  private async refundsWithinPaidActual(
    refunds: { orderId: string; amountYer: number; status: string; paymentMethod: string }[],
  ): Promise<boolean> {
    const byOrder = new Map<string, number>();
    for (const r of refunds) {
      if (!['APPROVED', 'EXECUTED'].includes(r.status)) continue;
      byOrder.set(r.orderId, (byOrder.get(r.orderId) ?? 0) + r.amountYer);
    }
    for (const [orderId, total] of byOrder) {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId }, select: { paymentMethod: true },
      });
      if (!order) return false;
      const { paidYer } = await this.paidActualYer(
        this.prisma as unknown as Tx, orderId, order.paymentMethod);
      if (total > paidYer) return false;
    }
    return true;
  }
}
