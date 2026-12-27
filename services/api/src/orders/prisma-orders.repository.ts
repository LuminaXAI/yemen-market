import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ensureSuborders } from '../invoices/suborder-ledger';
import { lockSellersAndFindClosed } from '../seller-closure/closure-shared';
import { presentDeliveryWindow } from '../delivery-window/delivery-window-shared';
import { PrismaService } from '../database/prisma.service';
import { applyRefundPending } from '../payments/payment-ledger';
import { reversePayablesForOrder } from '../seller-finance/seller-finance-ledger';
import {
  CheckoutAtomicInput,
  CheckoutAtomicResult,
  CreateOrderAtomicInput,
  CreateOrderAtomicResult,
  OrderPlacementFailure,
  OrdersRepository,
  TransitionAtomicInput,
  TransitionAtomicResult,
} from './orders.repository';
import {
  loadReturnFeePolicy,
  resolveDeliveryFee,
} from '../delivery-fees/delivery-fee-resolver';
import { releaseCouponForOrder } from '../promotions/coupon-release';
import {
  LoyaltyReject,
  appendLoyaltyEntry,
  evaluateRedeem,
  lockLoyaltyAccount,
  lockLoyaltyRulesShare,
  loyaltyBalances,
  loyaltySnapshotOf,
  reverseLoyaltyForCancelledOrder,
  scopeAppliesToCustomer,
} from '../loyalty/loyalty-ledger';
import { applyStockAlertTransitions } from '../inventory/stock-alerts';
import {
  captureFavoriteStockBefore,
  enqueueFavoriteBackInStockTransitions,
} from '../discovery/favorite-alerts';
import { reverseReferralForCancelledOrder } from '../referrals/referral-ledger';
import {
  WalletReject,
  evaluateWalletSpend,
  holdWalletForOrder,
  lockWalletAccount,
  lockWalletRulesShare,
  releaseWalletHoldForOrder,
  walletBalances,
} from '../wallet/wallet-ledger';
import {
  ConsentSnapshot,
  resolveConsentGate,
} from '../content/consent-snapshot';
import {
  allocateDeliveryDiscount,
  CouponAllocation,
  CouponRow,
  evaluateCoupon,
} from '../promotions/promotions.types';
import {
  ListOrdersFilter,
  ManualPaymentStatus,
  Order,
  OrderItem,
  OrderStatus,
  PaymentMethod,
} from './orders.types';

/**
 * DB-5: الطلبات والإتمام في PostgreSQL بمعاملة واحدة.
 *
 * إتمام السلة معاملة واحدة تشمل: قفل عميل استشاري، فحص مفتاح عدم
 * التكرار (replay/تعارض بصمة/processing انتقالي)، العنوان والسلة،
 * إعادة تحقق نشر/نشاط/مخزون/سعر، تقييم الكوبون من صف coupons،
 * حجز مخزون شرطي بترتيب ثابت للمتغيرات مع دفتر حركات، عدّاد رقم
 * طلب ذري، إنشاء الطلب وعناصره بلقطات وتدقيقه، ربط استخدام الكوبون
 * وتدقيقه، تفريغ السلة، وإكمال مفتاح عدم التكرار مربوطاً بالطلب.
 * أي فشل يرمي فيرجع بالكل: لا حجز جزئي، لا كوبون مستهلَك بلا طلب،
 * لا سلة مفرغة بلا طلب، لا مفتاح مكتمل بلا طلب.
 *
 * إنشاء الطلب المباشر بنفس الضمانات دون سلة/كوبون/مفتاح.
 * الانتقال/الإلغاء: قفل صف الطلب وفحص الحالة المسموحة عليه،
 * والإلغاء يحرّر المخزون مرة واحدة داخل المعاملة نفسها ولا يحرّر
 * الكوبون، وإلغاء الطلب يلغي شحنته النشطة ويكتب الردّ/العكس وOutbox داخل المعاملة نفسها.
 */

type Tx = Prisma.TransactionClient;

export const prismaOrderInclude = {
  items: { orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }] },
  couponAllocations: { orderBy: { seq: 'asc' } },
  auditLogs: { orderBy: { seq: 'asc' } },
  payment: { select: { id: true, status: true } },
  sellerSuborders: {
    orderBy: { seq: 'asc' },
    select: {
      id: true, suborderNumber: true, sellerId: true,
      handlingCodes: true, handlingNote: true,
      handlingUpdatedAt: true,
      preparationDelayMinutes: true, preparationDelayReason: true,
      preparationDelayCount: true, preparationDelayUpdatedAt: true,
      parcelWeightGrams: true, parcelLengthCm: true,
      parcelWidthCm: true, parcelHeightCm: true,
      parcelDimensionsUpdatedAt: true,
      parcelSealCode: true, parcelSealUpdatedAt: true,
    },
  },
} satisfies Prisma.OrderInclude;

/** مهلة دفع التحويل اليدوي قبل الانتهاء (ساعات، قابلة للضبط بالبيئة). */
export function manualPaymentDeadlineHours(): number {
  const raw = Number(process.env.MANUAL_PAYMENT_DEADLINE_HOURS ?? 48);
  return Number.isFinite(raw) && raw >= 1 && raw <= 24 * 30 ? raw : 48;
}

type OrderRow = Prisma.OrderGetPayload<{ include: typeof prismaOrderInclude }>;

const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };

/** رفض متوقع بعد كتابات جزئية داخل المعاملة: الرمي يرجع بالكل. */
class PlacementRollback extends Error {
  constructor(readonly result: OrderPlacementFailure) {
    super(result.kind);
  }
}

class TransitionRollback extends Error {
  constructor(readonly result: TransitionAtomicResult) {
    super(result.kind);
  }
}

/** DB-6: تحويل صف طلب واحد يشاركه مستودع التوصيل داخل معاملته. */
export function mapPrismaOrder(row: OrderRow): Order {
  return {
    id: row.id,
    customerId: row.customerId,
    orderNumber: row.orderNumber,
    customerName: row.customerName,
    phone: row.phone,
    governorateCode: row.governorateCode,
    districtCode: row.districtCode,
    address: row.address,
    ...(row.notes ? { notes: row.notes } : {}),
    deliveryNoteUpdatedAt:
      row.deliveryNoteUpdatedAt?.toISOString() ?? null,
    deliveryRetryPreference: row.deliveryRetryPreference ?? null,
    deliveryRetryNote: row.deliveryRetryNote ?? null,
    deliveryRetryUpdatedAt:
      row.deliveryRetryUpdatedAt?.toISOString() ?? null,
    meetingPointNote: row.meetingPointNote ?? null,
    meetingPointUpdatedAt:
      row.meetingPointUpdatedAt?.toISOString() ?? null,
    customerReady: row.customerReadyAt !== null,
    customerReadyAt: row.customerReadyAt?.toISOString() ?? null,
    waitRequestMinutes: row.waitRequestMinutes ?? null,
    waitRequestNote: row.waitRequestNote ?? null,
    waitRequestUpdatedAt:
      row.waitRequestUpdatedAt?.toISOString() ?? null,
    addressCorrectionCount: row.addressCorrectionCount,
    addressCorrectionUpdatedAt:
      row.addressCorrectionUpdatedAt?.toISOString() ?? null,
    addressCorrectionLandmark: row.addressCorrectionLandmark ?? null,
    receiptCondition: row.receiptCondition ?? null,
    receiptConditionNote: row.receiptConditionNote ?? null,
    receiptConditionAt: row.receiptConditionAt?.toISOString() ?? null,
    receiptConditionTaskId: row.receiptConditionTaskId ?? null,
    codTenderedYer: row.codTenderedYer ?? null,
    codChangeYer: row.codChangeYer ?? null,
    codAmountDueSnapshotYer: row.codAmountDueSnapshotYer ?? null,
    codChangeRequestedAt:
      row.codChangeRequestedAt?.toISOString() ?? null,
    giftMessage: row.giftMessage ?? null,
    giftHidePrices: row.giftHidePrices,
    giftMessageUpdatedAt:
      row.giftMessageUpdatedAt?.toISOString() ?? null,
    substitutionPreference: row.substitutionPreference ?? null,
    substitutionPreferenceUpdatedAt:
      row.substitutionPreferenceUpdatedAt?.toISOString() ?? null,
    contactChannelPreference: row.contactChannelPreference ?? null,
    contactChannelPreferenceUpdatedAt:
      row.contactChannelPreferenceUpdatedAt?.toISOString() ?? null,
    preparationDelays: row.sellerSuborders
      .filter((s) => s.preparationDelayMinutes !== null
        && s.preparationDelayReason !== null)
      .map((s) => ({
        suborderId: s.id,
        suborderNumber: s.suborderNumber,
        sellerId: s.sellerId,
        minutes: s.preparationDelayMinutes as number,
        reasonCode: s.preparationDelayReason as string,
        count: s.preparationDelayCount,
        updatedAt: s.preparationDelayUpdatedAt?.toISOString() ?? null,
      })),
    parcelDimensions: row.sellerSuborders
      .filter((s) => s.parcelWeightGrams !== null)
      .map((s) => ({
        suborderId: s.id,
        suborderNumber: s.suborderNumber,
        sellerId: s.sellerId,
        weightGrams: s.parcelWeightGrams as number,
        lengthCm: s.parcelLengthCm as number,
        widthCm: s.parcelWidthCm as number,
        heightCm: s.parcelHeightCm as number,
        updatedAt: s.parcelDimensionsUpdatedAt?.toISOString() ?? null,
      })),
    parcelSeals: row.sellerSuborders
      .filter((s) => s.parcelSealCode !== null)
      .map((s) => ({
        suborderId: s.id,
        suborderNumber: s.suborderNumber,
        sellerId: s.sellerId,
        sealCode: s.parcelSealCode as string,
        updatedAt: s.parcelSealUpdatedAt?.toISOString() ?? null,
      })),
    handlingInstructions: row.sellerSuborders
      .filter((s) => s.handlingCodes)
      .map((s) => ({
        suborderId: s.id,
        suborderNumber: s.suborderNumber,
        sellerId: s.sellerId,
        codes: (s.handlingCodes ?? '').split(',').filter(Boolean),
        note: s.handlingNote ?? null,
        updatedAt: s.handlingUpdatedAt?.toISOString() ?? null,
      })),
    ...(presentDeliveryWindow(row.deliveryWindowDate, row.deliveryWindowCode)
      ? {
          deliveryWindow: presentDeliveryWindow(
            row.deliveryWindowDate, row.deliveryWindowCode),
        }
      : {}),
    items: row.items.map(
      (item): OrderItem => ({
        id: item.id,
        productId: item.productId,
        variantId: item.variantId,
        ...(item.sellerId ? { sellerId: item.sellerId } : {}),
        ...(item.productNameAr ? { productNameAr: item.productNameAr } : {}),
        ...(item.productNameEn ? { productNameEn: item.productNameEn } : {}),
        ...(item.variantNameAr ? { variantNameAr: item.variantNameAr } : {}),
        ...(item.variantNameEn ? { variantNameEn: item.variantNameEn } : {}),
        quantity: item.quantity,
        unitPriceYer: item.unitPriceYer,
        lineTotalYer: item.lineTotalYer,
      }),
    ),
    paymentMethod: row.paymentMethod as PaymentMethod,
    ...(row.payment
      ? {
          paymentId: row.payment.id,
          paymentStatus: row.payment.status as ManualPaymentStatus,
        }
      : {}),
    status: row.status as OrderStatus,
    subtotalYer: row.subtotalYer,
    discountYer: row.discountYer,
    ...(row.couponCode ? { couponCode: row.couponCode } : {}),
    ...(row.couponCode
      ? {
          coupon: {
            code: row.couponCode,
            titleAr: row.couponTitleAr,
            titleEn: row.couponTitleEn,
            discountType: row.couponDiscountType,
            percentOff: row.couponPercentOff,
            fixedDiscountYer: row.couponFixedDiscountYer,
            maxDiscountYer: row.couponMaxDiscountYer,
            minSubtotalYer: row.couponMinSubtotalYer,
            eligibleSubtotalYer: row.couponEligibleSubtotalYer,
            bearer: row.couponBearer,
            freeDelivery: row.couponFreeDelivery,
            deliveryDiscountYer: row.couponDeliveryDiscountYer,
            scopeSellerId: row.couponScopeSellerId,
            scopeCategoryId: row.couponScopeCategoryId,
            scopeProductId: row.couponScopeProductId,
            ownerType: row.couponOwnerType,
            ownerSellerId: row.couponOwnerSellerId,
            firstOrderOnly: row.couponFirstOrderOnly,
            usageLimitTotal: row.couponUsageLimitTotal,
            usageLimitPerCustomer: row.couponUsageLimitPerCustomer,
            isDemo: row.couponIsDemo,
            validFrom: row.couponValidFrom?.toISOString() ?? null,
            validUntil: row.couponValidUntil?.toISOString() ?? null,
            allocations: row.couponAllocations.map((a) => ({
              sellerId: a.sellerId,
              lineGrossYer: a.lineGrossYer,
              eligibleGrossYer: a.eligibleGrossYer,
              discountShareYer: a.discountShareYer,
              deliveryDiscountShareYer: a.deliveryDiscountShareYer,
              bearer: a.bearer,
            })),
          },
        }
      : {}),
    ...(row.snapshotRecipientName &&
    row.snapshotPhone &&
    row.snapshotGovernorateCode &&
    row.snapshotDistrictCode &&
    row.snapshotStreet
      ? {
          addressSnapshot: {
            ...(row.snapshotAddressId
              ? { addressId: row.snapshotAddressId }
              : {}),
            recipientName: row.snapshotRecipientName,
            phone: row.snapshotPhone,
            governorateCode: row.snapshotGovernorateCode,
            districtCode: row.snapshotDistrictCode,
            ...(row.snapshotNeighborhood
              ? { neighborhood: row.snapshotNeighborhood }
              : {}),
            ...(row.snapshotNeighborhoodId
              ? { neighborhoodId: row.snapshotNeighborhoodId } : {}),
            ...(row.snapshotGovernorateNameAr
              ? { governorateNameAr: row.snapshotGovernorateNameAr } : {}),
            ...(row.snapshotGovernorateNameEn
              ? { governorateNameEn: row.snapshotGovernorateNameEn } : {}),
            ...(row.snapshotDistrictNameAr
              ? { districtNameAr: row.snapshotDistrictNameAr } : {}),
            ...(row.snapshotDistrictNameEn
              ? { districtNameEn: row.snapshotDistrictNameEn } : {}),
            ...(row.snapshotNeighborhoodCode
              ? { neighborhoodCode: row.snapshotNeighborhoodCode } : {}),
            ...(row.snapshotNeighborhoodNameAr
              ? { neighborhoodNameAr: row.snapshotNeighborhoodNameAr } : {}),
            ...(row.snapshotNeighborhoodNameEn
              ? { neighborhoodNameEn: row.snapshotNeighborhoodNameEn } : {}),
            street: row.snapshotStreet,
            ...(row.snapshotLandmark
              ? { landmark: row.snapshotLandmark }
              : {}),
            ...(row.snapshotNotes ? { notes: row.snapshotNotes } : {}),
          },
        }
      : {}),
    walletPaidYer: row.walletPaidYer,
    amountDueYer: row.totalYer - row.walletPaidYer,
    ...(row.walletScope
      ? {
          wallet: {
            paidYer: row.walletPaidYer,
            scope: row.walletScope,
            isDemo: row.walletIsDemo,
            rulesVersion: row.walletRulesVersion,
          },
        }
      : {}),
    loyaltyDiscountYer: row.loyaltyDiscountYer,
    loyaltyPointsRedeemed: row.loyaltyPointsRedeemed,
    ...(row.loyaltyScope
      ? {
          loyalty: {
            pointsRedeemed: row.loyaltyPointsRedeemed,
            discountYer: row.loyaltyDiscountYer,
            scope: row.loyaltyScope,
            isDemo: row.loyaltyIsDemo,
            earnPerYer: row.loyaltyEarnPerYer,
            redeemYerPerPoint: row.loyaltyRedeemYerPerPoint,
            expiryDays: row.loyaltyExpiryDays,
            maxEarnPoints: row.loyaltyMaxEarnPoints,
            rulesVersion: row.loyaltyRulesVersion,
            earnOnCod: row.loyaltyEarnOnCod,
            earnOnManualTransfer: row.loyaltyEarnOnManualTransfer,
          },
        }
      : {}),
    deliveryFeeYer: row.deliveryFeeYer,
    ...(row.deliveryFeeRuleId
      ? {
          deliveryFee: {
            ruleId: row.deliveryFeeRuleId,
            scope: row.deliveryFeeScope ?? 'governorate',
            priorityTier: row.deliveryFeePriorityTier ?? null,
            baseFeeYer: row.deliveryFeeBaseYer ?? row.deliveryFeeYer,
            chargedFeeYer: row.deliveryFeeYer,
            freeThresholdYer: row.deliveryFreeThresholdYer,
            isFree: row.deliveryFeeYer === 0
              && (row.deliveryFeeBaseYer ?? 0) > 0,
            isDemo: row.deliveryFeeIsDemo ?? false,
            governorateCode: row.deliveryFeeGovernorateCode,
            districtCode: row.deliveryFeeDistrictCode,
            neighborhoodId: row.deliveryFeeNeighborhoodId,
            zoneId: row.deliveryFeeZoneId,
            zoneCode: row.deliveryFeeZoneCode,
            zoneNameAr: row.deliveryFeeZoneNameAr,
            sellerId: row.deliveryFeeSellerId,
            categoryId: row.deliveryFeeCategoryId,
            effectiveFrom: row.deliveryFeeEffectiveFrom?.toISOString() ?? null,
            effectiveUntil: row.deliveryFeeEffectiveUntil?.toISOString() ?? null,
            explanationAr: row.deliveryFeeExplanationAr,
            explanationEn: row.deliveryFeeExplanationEn,
            returnPolicy: {
              version: row.returnFeePolicyVersion,
              customerFaultBearer: row.returnFeeBearerCustomerFault,
              sellerFaultBearer: row.returnFeeBearerSellerFault,
              platformFaultBearer: row.returnFeeBearerPlatformFault,
              defaultBearer: row.returnFeeBearerDefault,
            },
          },
        }
      : {}),
    ...((row.termsVersion !== null || row.privacyVersion !== null ||
    row.marketingConsented !== null)
      ? {
          consents: {
            termsVersionId: row.termsContentVersionId,
            termsVersion: row.termsVersion,
            privacyVersionId: row.privacyContentVersionId,
            privacyVersion: row.privacyVersion,
            marketingConsented: row.marketingConsented,
            marketingVersion: row.marketingVersion,
          },
        }
      : {}),
    totalYer: row.totalYer,
    currency: 'YER',
    auditLog: row.auditLogs.map((entry) => ({
      action: entry.action as Order['auditLog'][number]['action'],
      ...(entry.actorUserId ? { actorUserId: entry.actorUserId } : {}),
      ...(entry.actorRole ? { actorRole: entry.actorRole } : {}),
      fromStatus: entry.fromStatus as OrderStatus | null,
      toStatus: entry.toStatus as OrderStatus,
      at: entry.at.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

interface ResolvedItem {
  productId: string;
  variantId: string;
  sellerId: string;
  categoryId: string;
  sellerNameAr: string;
  sellerNameEn: string;
  productNameAr: string;
  productNameEn: string;
  variantNameAr: string;
  variantNameEn: string;
  quantity: number;
  unitPriceYer: number;
  lineTotalYer: number;
  stock: number;
}

@Injectable()
export class PrismaOrdersRepository implements OrdersRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- قراءة ----------

  private async readOrder(
    client: Tx | PrismaService,
    id: string,
  ): Promise<Order | undefined> {
    const row = await client.order.findUnique({
      where: { id },
      include: prismaOrderInclude,
    });
    return row ? mapPrismaOrder(row) : undefined;
  }

  async findById(id: string): Promise<Order | undefined> {
    return this.readOrder(this.prisma, id);
  }

  async findAll(filter: ListOrdersFilter): Promise<Order[]> {
    const rows = await this.prisma.order.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.phone ? { phone: filter.phone } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        ...(filter.sellerId
          ? { items: { some: { sellerId: filter.sellerId } } }
          : {}),
      },
      include: prismaOrderInclude,
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    });
    return rows.map(mapPrismaOrder);
  }

  async countActiveOrdersForCustomer(customerId: string): Promise<number> {
    return this.prisma.order.count({
      where: { customerId, status: { not: 'cancelled' } },
    });
  }

  // ---------- أدوات المعاملة ----------

  private async lockCustomer(tx: Tx, customerId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`orders:customer:${customerId}`}))`;
  }

  /**
   * حلّ عناصر الطلب المباشر بنفس دلالات getVariant: منتج غير موجود/
   * غير منشور/محذوف = product_not_found، ومتغير غير موجود/محذوف/
   * معطّل = variant_not_found.
   */
  private async resolveDirectItems(
    tx: Tx,
    items: CreateOrderAtomicInput['items'],
  ): Promise<ResolvedItem[]> {
    const resolved: ResolvedItem[] = [];
    for (const item of items) {
      const product = await tx.product.findUnique({
        where: { id: item.productId },
        select: {
          id: true,
          sellerId: true,
          categoryId: true,
          nameAr: true,
          nameEn: true,
          priceYer: true,
          status: true,
          deletedAt: true,
          seller: { select: { nameAr: true, nameEn: true, status: true } },
        },
      });
      if (!product || product.status !== 'published' || product.deletedAt || product.seller.status !== 'active') {
        throw new PlacementRollback({ kind: 'product_not_found' });
      }
      const variant = await tx.productVariant.findFirst({
        where: { id: item.variantId, productId: item.productId },
        select: {
          id: true,
          nameAr: true,
          nameEn: true,
          priceDeltaYer: true,
          stock: true,
          isActive: true,
          deletedAt: true,
        },
      });
      if (!variant || variant.deletedAt || !variant.isActive) {
        throw new PlacementRollback({ kind: 'variant_not_found' });
      }
      const unitPriceYer = product.priceYer + variant.priceDeltaYer;
      if (!Number.isFinite(unitPriceYer) || unitPriceYer < 0) {
        throw new PlacementRollback({ kind: 'catalog_price_invalid' });
      }
      resolved.push({
        productId: item.productId,
        variantId: item.variantId,
        sellerId: product.sellerId,
        categoryId: product.categoryId,
        sellerNameAr: product.seller.nameAr,
        sellerNameEn: product.seller.nameEn,
        productNameAr: product.nameAr,
        productNameEn: product.nameEn,
        variantNameAr: variant.nameAr,
        variantNameEn: variant.nameEn,
        quantity: item.quantity,
        unitPriceYer,
        lineTotalYer: unitPriceYer * item.quantity,
        stock: variant.stock,
      });
    }
    return resolved;
  }

  /**
   * حجز مخزون شرطي لكل عنصر بترتيب ثابت (منع deadlock بين طلبات
   * متعددة العناصر): إنقاص فقط لمنتج منشور ومتغير نشط ومخزون كافٍ،
   * ودفتر حركة وإصدار منتج بنفس المعاملة. فشل أي عنصر يرمي فيرجع
   * بحجز ما قبله — لا حجز جزئي.
   */
  private async reserveStock(
    tx: Tx,
    orderId: string,
    items: ResolvedItem[],
  ): Promise<void> {
    const sorted = [...items].sort((a, b) =>
      a.variantId === b.variantId
        ? a.productId.localeCompare(b.productId)
        : a.variantId.localeCompare(b.variantId),
    );
    for (const item of sorted) {
      const rows = await tx.$queryRaw<{ stock: number; seller_id: string }[]>`
        UPDATE "product_variants" v
        SET "stock" = v."stock" - ${item.quantity}, "updated_at" = now()
        WHERE v."id" = ${item.variantId}
          AND v."product_id" = ${item.productId}
          AND v."deleted_at" IS NULL
          AND v."is_active"
          AND v."stock" >= ${item.quantity}
          AND EXISTS (
            SELECT 1 FROM "products" p
            JOIN "sellers" s ON s."id" = p."seller_id" AND s."status" = 'active'
            WHERE p."id" = v."product_id"
              AND p."status" = 'published'
              AND p."deleted_at" IS NULL
              AND p."archived_at" IS NULL
          )
        RETURNING v."stock", v."seller_id"`;
      if (rows.length === 0) {
        // تمييز سبب الفشل كما في حجز DB-3 حرفياً.
        const product = await tx.product.findUnique({
          where: { id: item.productId },
          select: {
            status: true,
            deletedAt: true,
            seller: { select: { status: true } },
          },
        });
        if (
          !product ||
          product.status !== 'published' ||
          product.deletedAt ||
          product.seller.status !== 'active'
        ) {
          throw new PlacementRollback({ kind: 'product_not_found' });
        }
        const variant = await tx.productVariant.findFirst({
          where: { id: item.variantId, productId: item.productId },
          select: { isActive: true, deletedAt: true },
        });
        if (!variant || variant.deletedAt || !variant.isActive) {
          throw new PlacementRollback({ kind: 'variant_not_found' });
        }
        throw new PlacementRollback({ kind: 'insufficient_stock' });
      }
      await tx.stockMovement.create({
        data: {
          id: `smov-${randomUUID()}`,
          productId: item.productId,
          variantId: item.variantId,
          sellerId: rows[0].seller_id,
          type: 'reserve',
          quantityDelta: -item.quantity,
          stockBefore: rows[0].stock + item.quantity,
          stockAfter: rows[0].stock,
          referenceType: 'order',
          referenceId: orderId,
          reasonAr: 'حجز مخزون لطلب',
        },
      });
      await tx.product.update({
        where: { id: item.productId },
        data: { version: { increment: 1 } },
      });
    }
    // تنبيهات منخفض/نفاد للبائع والإدارة داخل معاملة الطلب (الدفعة 21).
    await applyStockAlertTransitions(
      tx, sorted.map((i) => i.variantId), `order-reserve:${orderId}`);
  }

  /** رقم طلب من عدّاد يومي ذري داخل المعاملة (بتاريخ اليمن). */
  private async nextOrderNumber(tx: Tx, nowMs: number): Promise<string> {
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Aden',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(new Date(nowMs))
      .replace(/-/g, '');
    const rows = await tx.$queryRaw<{ last_value: number }[]>`
      INSERT INTO "order_number_counters" ("day", "last_value", "updated_at")
      VALUES (${day}, 1, now())
      ON CONFLICT ("day") DO UPDATE
        SET "last_value" = "order_number_counters"."last_value" + 1,
            "updated_at" = now()
      RETURNING "last_value"`;
    return `YM-${day}-${String(rows[0].last_value).padStart(4, '0')}`;
  }

  /**
   * حسم ولاء داخل معاملة إنشاء الطلب: قفل مشاركة على القواعد
   * وقفل حساب العميل، لقطة قواعد إن كانت مفعّلة وتنطبق على
   * الحساب، وتقييم استبدال صريح يرفض معلناً لا يعدّل صامتاً.
   * حركة الاستبدال تُكتب بعد إنشاء الطلب بالمعاملة نفسها.
   */
  private async resolveLoyalty(
    tx: Tx,
    input: {
      customerId: string;
      requestedPoints?: number;
      itemsAfterCouponYer: number;
    },
  ): Promise<{
    pointsRedeemed: number;
    discountYer: number;
    snapshot: ReturnType<typeof loyaltySnapshotOf>;
  } | undefined> {
    const rules = await lockLoyaltyRulesShare(tx);
    const customer = await tx.user.findUnique({
      where: { id: input.customerId },
      select: { isDemo: true },
    });
    const customerIsDemo = customer?.isDemo ?? false;
    const requested = input.requestedPoints ?? 0;
    if (!rules.isEnabled
      || !scopeAppliesToCustomer(rules.scope, customerIsDemo)) {
      if (requested > 0) {
        try {
          evaluateRedeem({
            rules,
            customerIsDemo,
            requestedPoints: requested,
            itemsAfterCouponYer: input.itemsAfterCouponYer,
            balance: 0,
          });
        } catch (error) {
          if (error instanceof LoyaltyReject) {
            throw new PlacementRollback({
              kind: 'loyalty_rejected',
              code: error.code,
              messageAr: error.messageAr,
              messageEn: error.messageEn,
              status: error.status,
            });
          }
          throw error;
        }
      }
      return undefined;
    }
    const snapshot = loyaltySnapshotOf(rules);
    if (requested <= 0) {
      return { pointsRedeemed: 0, discountYer: 0, snapshot };
    }
    await lockLoyaltyAccount(tx, input.customerId);
    const balances = await loyaltyBalances(tx, input.customerId);
    const balance = snapshot.loyaltyIsDemo ? balances.demo : balances.real;
    try {
      const evaluated = evaluateRedeem({
        rules,
        customerIsDemo,
        requestedPoints: requested,
        itemsAfterCouponYer: input.itemsAfterCouponYer,
        balance,
      });
      return {
        pointsRedeemed: evaluated.points,
        discountYer: evaluated.discountYer,
        snapshot,
      };
    } catch (error) {
      if (error instanceof LoyaltyReject) {
        throw new PlacementRollback({
          kind: 'loyalty_rejected',
          code: error.code,
          messageAr: error.messageAr,
          messageEn: error.messageEn,
          status: error.status,
        });
      }
      throw error;
    }
  }

  /** حركة استبدال نقاط مربوطة بالطلب داخل معاملة إنشائه نفسها. */
  private async writeLoyaltyRedemption(
    tx: Tx,
    input: {
      customerId: string;
      orderId: string;
      orderNumber: string;
      loyalty: {
        pointsRedeemed: number;
        discountYer: number;
        snapshot: ReturnType<typeof loyaltySnapshotOf>;
      };
      actorRole: string;
      nowMs: number;
    },
  ): Promise<void> {
    if (input.loyalty.pointsRedeemed <= 0) return;
    await appendLoyaltyEntry(tx, {
      customerId: input.customerId,
      entryType: 'redeem',
      points: -input.loyalty.pointsRedeemed,
      isDemo: input.loyalty.snapshot.loyaltyIsDemo,
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      discountYer: input.loyalty.discountYer,
      actorUserId: input.customerId,
      actorRole: input.actorRole,
      reason: input.loyalty.snapshot.loyaltyIsDemo
        ? 'استبدال نقاط تجريبية موسومة خصماً عند الإتمام'
        : 'استبدال نقاط ولاء خصماً عند الإتمام',
      idempotencyKey: `loyalty:redeem:${input.orderId}`,
      metadata: { scope: input.loyalty.snapshot.loyaltyScope },
      now: new Date(input.nowMs),
    });
  }

  private async insertOrder(
    tx: Tx,
    input: {
      orderId: string;
      orderNumber: string;
      actor: { userId: string; role: string };
      customerName: string;
      phone: string;
      governorateCode: string;
      districtCode: string;
      address: string;
      notes?: string;
      items: ResolvedItem[];
      subtotalYer: number;
      discountYer: number;
      couponCode?: string;
      /** لقطة كوبون وتوزيعه (الدفعة 19) من تقييم معاملة الإتمام. */
      coupon?: {
        row: CouponRow;
        eligibleSubtotalYer: number;
        allocations: CouponAllocation[];
      };
      addressSnapshot?: CreateOrderAtomicInput['addressSnapshot'];
      paymentMethod?: PaymentMethod;
      transferAccountId?: string;
      deliveryZoneId?: string;
      neighborhoodId?: string;
      consentSnapshot?: ConsentSnapshot;
      /** لقطة ولاء واستبدال محسومان داخل معاملة الإتمام (الدفعة 39). */
      loyalty?: {
        pointsRedeemed: number;
        discountYer: number;
        snapshot: ReturnType<typeof loyaltySnapshotOf>;
      };
      /** مبلغ محفظة مطلوب (الدفعة 46) يُقيَّم على الإجمالي داخل المعاملة. */
      walletAmountYer?: number;
      deliveryWindow?: { date: string; code: string };
      nowMs: number;
    },
  ): Promise<Order> {
    // رسم التوصيل من جدول إدارة PostgreSQL داخل معاملة الطلب
    // نفسها وبقفل مشاركة على القاعدة المطبقة؛ غياب قاعدة مطابقة
    // يرجع بالمعاملة كلها (لا حجز ولا طلب) بخطأ صريح.
    const fee = await resolveDeliveryFee(tx, {
      governorateCode: input.governorateCode,
      districtCode: input.districtCode,
      explicitZoneId: input.deliveryZoneId
        ?? input.addressSnapshot?.deliveryZoneId ?? null,
      neighborhoodId: input.neighborhoodId
        ?? input.addressSnapshot?.neighborhoodId ?? null,
      sellerIds: [...new Set(input.items.map((i) => i.sellerId))],
      categoryIds: [...new Set(input.items.map((i) => i.categoryId))],
      subtotalAfterDiscountYer: input.subtotalYer - input.discountYer,
      now: new Date(input.nowMs),
    }, { lockForShare: true });
    if (!fee) {
      throw new PlacementRollback({ kind: 'delivery_fee_rule_missing' });
    }
    const returnPolicy = await loadReturnFeePolicy(tx);
    // ترتيب موثق: خصم العناصر، حد التوصيل المجاني على
    // (المجموع − الخصم) داخل حلّ الرسم، ثم إعفاء كوبون التوصيل
    // المجاني للرسم المحصّل المتبقي فقط.
    const couponDeliveryDiscountYer = input.coupon?.row.freeDelivery
      ? fee.chargedFeeYer
      : 0;
    const allocations = input.coupon
      ? allocateDeliveryDiscount(
          input.coupon.row, input.coupon.allocations,
          couponDeliveryDiscountYer,
        )
      : [];
    const deliveryFeeYer = fee.chargedFeeYer - couponDeliveryDiscountYer;
    const now = new Date(input.nowMs);
    const snapshot = input.addressSnapshot;
    // لقطة أسماء المناطق وقت الطلب (الدفعة 25) داخل المعاملة:
    // دمج/نقل/إعادة تسمية لاحقاً لا يغيّرها.
    const [govRow, distRow, nbhRow] = await Promise.all([
      tx.governorate.findUnique({ where: { code: input.governorateCode } }),
      tx.district.findUnique({
        where: {
          governorateCode_code: {
            governorateCode: input.governorateCode, code: input.districtCode,
          },
        },
      }),
      (input.neighborhoodId ?? snapshot?.neighborhoodId)
        ? tx.neighborhood.findUnique({
            where: { id: (input.neighborhoodId ?? snapshot?.neighborhoodId)! },
          })
        : Promise.resolve(null),
    ]);
    const totalYer = input.subtotalYer - input.discountYer
      - (input.loyalty?.discountYer ?? 0) + deliveryFeeYer;
    // محفظة نقدية (الدفعة 46): تقييم صريح على الإجمالي الفعلي
    // داخل معاملة الإنشاء بقفل قواعد مشاركة وقفل حساب العميل،
    // فلا إنفاق فوق الرصيد أو الحد أو الإجمالي ولا نطاق مختلط.
    // الحجز نفسه يُكتب بعد إنشاء الطلب بالمعاملة نفسها.
    let wallet: ReturnType<typeof evaluateWalletSpend> | undefined;
    if (input.walletAmountYer && input.walletAmountYer > 0) {
      const rules = await lockWalletRulesShare(tx);
      const customer = await tx.user.findUnique({
        where: { id: input.actor.userId },
        select: { isDemo: true },
      });
      await lockWalletAccount(tx, input.actor.userId);
      const balances = await walletBalances(tx, input.actor.userId);
      const availableYer = rules.scope === 'demo'
        ? balances.demo.availableYer : balances.real.availableYer;
      try {
        wallet = evaluateWalletSpend({
          rules,
          customerIsDemo: customer?.isDemo ?? false,
          requestedYer: input.walletAmountYer,
          totalYer,
          availableYer,
        });
      } catch (error) {
        if (error instanceof WalletReject) {
          throw new PlacementRollback({
            kind: 'wallet_rejected', code: error.code,
            messageAr: error.messageAr, messageEn: error.messageEn,
            status: error.status,
          });
        }
        throw error;
      }
    }
    const walletPaidYer = wallet?.amountYer ?? 0;
    const amountDueYer = totalYer - walletPaidYer;
    // محفظة تغطي الإجمالي كاملاً: لا باقي COD/تحويل، فطريقة
    // الباقي المخزنة COD بمستحق صفر ولا سجل تحويل يُنشأ.
    const paymentMethod = amountDueYer === 0 && walletPaidYer > 0
      ? 'cod' as const
      : input.paymentMethod ?? 'cod';
    // حساب التحويل يُحسم ويُلتقط داخل معاملة إنشاء الطلب نفسها:
    // لا طلب تحويل بلا حساب نشط، ولقطة التعليمات لا تتغير لاحقاً.
    let transferAccount: Awaited<
      ReturnType<Tx['manualTransferAccount']['findFirst']>
    > = null;
    if (paymentMethod === 'manual_transfer') {
      transferAccount = input.transferAccountId
        ? await tx.manualTransferAccount.findFirst({
            where: { id: input.transferAccountId, isActive: true },
          })
        : await tx.manualTransferAccount.findFirst({
            where: { isActive: true },
            orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
          });
      if (!transferAccount) {
        throw new PlacementRollback({
          kind: 'transfer_account_unavailable',
        });
      }
    }
    await tx.order.create({
      data: {
        id: input.orderId,
        customerId: input.actor.userId,
        orderNumber: input.orderNumber,
        customerName: input.customerName,
        phone: input.phone,
        governorateCode: input.governorateCode,
        districtCode: input.districtCode,
        address: input.address,
        notes: input.notes ?? null,
        deliveryWindowDate: input.deliveryWindow?.date ?? null,
        deliveryWindowCode: input.deliveryWindow?.code ?? null,
        deliveryWindowUpdatedAt: input.deliveryWindow ? new Date() : null,
        paymentMethod,
        status: 'pending_confirmation',
        subtotalYer: input.subtotalYer,
        discountYer: input.discountYer,
        couponCode: input.couponCode ?? null,
        couponTitleAr: input.coupon?.row.titleAr ?? null,
        couponTitleEn: input.coupon?.row.titleEn ?? null,
        couponDiscountType: input.coupon?.row.discountType ?? null,
        couponPercentOff: input.coupon?.row.percentOff ?? null,
        couponFixedDiscountYer: input.coupon?.row.fixedDiscountYer ?? null,
        couponMaxDiscountYer: input.coupon?.row.maxDiscountYer ?? null,
        couponMinSubtotalYer: input.coupon?.row.minSubtotalYer ?? null,
        couponEligibleSubtotalYer: input.coupon?.eligibleSubtotalYer ?? null,
        couponBearer: input.coupon?.row.discountBearer ?? null,
        couponFreeDelivery: input.coupon?.row.freeDelivery ?? false,
        couponDeliveryDiscountYer,
        couponScopeSellerId: input.coupon?.row.scopeSellerId ?? null,
        couponScopeCategoryId: input.coupon?.row.scopeCategoryId ?? null,
        couponScopeProductId: input.coupon?.row.scopeProductId ?? null,
        couponOwnerType: input.coupon?.row.ownerType ?? null,
        couponOwnerSellerId: input.coupon?.row.ownerSellerId ?? null,
        couponFirstOrderOnly: input.coupon?.row.firstOrderOnly ?? null,
        couponUsageLimitTotal: input.coupon?.row.usageLimitTotal ?? null,
        couponUsageLimitPerCustomer:
          input.coupon?.row.usageLimitPerCustomer ?? null,
        couponIsDemo: input.coupon?.row.isDemo ?? null,
        couponValidFrom: input.coupon?.row.validFrom ?? null,
        couponValidUntil: input.coupon?.row.validUntil ?? null,
        loyaltyPointsRedeemed: input.loyalty?.pointsRedeemed ?? 0,
        loyaltyDiscountYer: input.loyalty?.discountYer ?? 0,
        loyaltyScope: input.loyalty?.snapshot.loyaltyScope ?? null,
        loyaltyIsDemo: input.loyalty?.snapshot.loyaltyIsDemo ?? null,
        loyaltyEarnPerYer: input.loyalty?.snapshot.loyaltyEarnPerYer ?? null,
        loyaltyRedeemYerPerPoint:
          input.loyalty?.snapshot.loyaltyRedeemYerPerPoint ?? null,
        loyaltyExpiryDays: input.loyalty?.snapshot.loyaltyExpiryDays ?? null,
        loyaltyMaxEarnPoints:
          input.loyalty?.snapshot.loyaltyMaxEarnPoints ?? null,
        loyaltyRulesVersion:
          input.loyalty?.snapshot.loyaltyRulesVersion ?? null,
        loyaltyEarnOnCod: input.loyalty?.snapshot.loyaltyEarnOnCod ?? null,
        loyaltyEarnOnManualTransfer:
          input.loyalty?.snapshot.loyaltyEarnOnManualTransfer ?? null,
        walletPaidYer,
        walletScope: wallet?.scope ?? null,
        walletIsDemo: wallet?.isDemo ?? null,
        walletRulesVersion: wallet?.rulesVersion ?? null,
        deliveryFeeYer,
        deliveryFeeRuleId: fee.ruleId,
        deliveryFeeBaseYer: fee.baseFeeYer,
        deliveryFreeThresholdYer: fee.freeThresholdYer,
        deliveryFeeScope: fee.scope,
        deliveryFeePriorityTier: fee.priorityTier,
        deliveryFeeGovernorateCode: fee.governorateCode,
        deliveryFeeDistrictCode: fee.districtCode,
        deliveryFeeNeighborhoodId: fee.neighborhoodId,
        deliveryFeeZoneId: fee.zone?.id ?? fee.zoneId,
        deliveryFeeZoneCode: fee.zone?.code ?? null,
        deliveryFeeZoneNameAr: fee.zone?.nameAr ?? null,
        deliveryFeeSellerId: fee.sellerId,
        deliveryFeeCategoryId: fee.categoryId,
        deliveryFeeIsDemo: fee.isDemo,
        deliveryFeeEffectiveFrom: new Date(fee.effectiveFrom),
        deliveryFeeEffectiveUntil: fee.effectiveUntil
          ? new Date(fee.effectiveUntil) : null,
        deliveryFeeExplanationAr: fee.explanationAr,
        deliveryFeeExplanationEn: fee.explanationEn,
        returnFeePolicyVersion: returnPolicy.version,
        returnFeeBearerCustomerFault: returnPolicy.customerFaultBearer,
        returnFeeBearerSellerFault: returnPolicy.sellerFaultBearer,
        returnFeeBearerPlatformFault: returnPolicy.platformFaultBearer,
        returnFeeBearerDefault: returnPolicy.defaultBearer,
        totalYer,
        currency: 'YER',
        snapshotAddressId: snapshot?.addressId ?? null,
        snapshotRecipientName: snapshot?.recipientName ?? null,
        snapshotPhone: snapshot?.phone ?? null,
        snapshotGovernorateCode: snapshot?.governorateCode ?? null,
        snapshotDistrictCode: snapshot?.districtCode ?? null,
        snapshotNeighborhood: snapshot?.neighborhood
          ?? nbhRow?.nameAr ?? null,
        snapshotGovernorateNameAr: govRow?.nameAr ?? null,
        snapshotGovernorateNameEn: govRow?.nameEn ?? null,
        snapshotDistrictNameAr: distRow?.nameAr ?? null,
        snapshotDistrictNameEn: distRow?.nameEn ?? null,
        snapshotNeighborhoodId: nbhRow?.id ?? null,
        snapshotNeighborhoodCode: nbhRow?.code ?? null,
        snapshotNeighborhoodNameAr: nbhRow?.nameAr ?? null,
        snapshotNeighborhoodNameEn: nbhRow?.nameEn ?? null,
        snapshotStreet: snapshot?.street ?? null,
        snapshotLandmark: snapshot?.landmark ?? null,
        snapshotNotes: snapshot?.notes ?? null,
        termsContentVersionId: input.consentSnapshot?.termsContentVersionId ?? null,
        termsVersion: input.consentSnapshot?.termsVersion ?? null,
        privacyContentVersionId: input.consentSnapshot?.privacyContentVersionId ?? null,
        privacyVersion: input.consentSnapshot?.privacyVersion ?? null,
        marketingConsented: input.consentSnapshot?.marketingConsented ?? null,
        marketingVersion: input.consentSnapshot?.marketingVersion ?? null,
        createdAt: now,
        updatedAt: now,
      },
    });
    await tx.orderItem.createMany({
      data: input.items.map((item, index) => ({
        id: randomUUID(),
        orderId: input.orderId,
        productId: item.productId,
        variantId: item.variantId,
        sellerId: item.sellerId,
        productNameAr: item.productNameAr,
        productNameEn: item.productNameEn,
        variantNameAr: item.variantNameAr,
        variantNameEn: item.variantNameEn,
        sellerNameAr: item.sellerNameAr,
        sellerNameEn: item.sellerNameEn,
        quantity: item.quantity,
        unitPriceYer: item.unitPriceYer,
        lineTotalYer: item.lineTotalYer,
        sortOrder: index,
        createdAt: now,
      })),
    });
    if (allocations.length > 0) {
      await tx.orderCouponAllocation.createMany({
        data: allocations.map((a) => ({
          id: randomUUID(),
          orderId: input.orderId,
          sellerId: a.sellerId,
          lineGrossYer: a.lineGrossYer,
          eligibleGrossYer: a.eligibleGrossYer,
          discountShareYer: a.discountShareYer,
          deliveryDiscountShareYer: a.deliveryDiscountShareYer,
          bearer: a.bearer,
          createdAt: now,
        })),
      });
    }
    // الدفعة 44: طلب فرعي لكل بائع بلقطاته داخل معاملة إنشاء
    // الطلب نفسها؛ فشل أي جزء يرجع بالطلب كله بلا فرعي يتيم.
    await ensureSuborders(tx, input.orderId, now);
    await tx.orderAuditLog.create({
      data: {
        id: randomUUID(),
        orderId: input.orderId,
        action: 'created',
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        fromStatus: null,
        toStatus: 'pending_confirmation',
        at: now,
      },
    });
    if (paymentMethod === 'manual_transfer' && transferAccount) {
      const paymentId = `pay-${randomUUID()}`;
      const expiresAt = new Date(
        input.nowMs + manualPaymentDeadlineHours() * 3600_000,
      );
      await tx.orderPayment.create({
        data: {
          id: paymentId,
          orderId: input.orderId,
          customerId: input.actor.userId,
          method: 'manual_transfer',
          status: 'PENDING_PAYMENT',
          amountYer: amountDueYer,
          currency: 'YER',
          transferAccountId: transferAccount.id,
          snapshotAccountCode: transferAccount.code,
          snapshotProviderNameAr: transferAccount.providerNameAr,
          snapshotProviderNameEn: transferAccount.providerNameEn,
          snapshotAccountHolderName: transferAccount.accountHolderName,
          snapshotAccountNumberDisplay:
            transferAccount.accountNumberDisplay,
          snapshotInstructionsAr: transferAccount.instructionsAr,
          snapshotInstructionsEn: transferAccount.instructionsEn,
          snapshotIsDemo: transferAccount.isDemo,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        },
      });
      await tx.paymentAuditLog.create({
        data: {
          id: randomUUID(),
          paymentId,
          orderId: input.orderId,
          action: 'created',
          actorUserId: input.actor.userId,
          actorRole: input.actor.role,
          fromStatus: null,
          toStatus: 'PENDING_PAYMENT',
          metadata: {
            accountCode: transferAccount.code,
            isDemo: transferAccount.isDemo,
            amountYer: amountDueYer,
            walletPaidYer,
            totalYer,
          },
          at: now,
        },
      });
      const admins = await tx.user.findMany({
        where: { role: 'admin' },
        select: { id: true },
      });
      const recipients = new Map<string, string>([
        [input.actor.userId, 'customer'],
        ...admins.map((a) => [a.id, 'admin'] as [string, string]),
      ]);
      await tx.outboxEvent.createMany({
        data: [...recipients.entries()].map(([userId, role]) => {
          const dedupeKey = `outbox:payment-created:${paymentId}:${userId}`;
          return {
            id: randomUUID(),
            aggregateType: 'payment',
            aggregateId: paymentId,
            eventType: 'payment_pending',
            recipientUserId: userId,
            recipientRole: role,
            orderId: input.orderId,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId,
              role,
              type: 'payment_pending',
              titleAr:
                role === 'customer'
                  ? 'طلبك بانتظار التحويل ورفع الإيصال'
                  : 'طلب تحويل يدوي جديد بانتظار الإيصال',
              titleEn:
                role === 'customer'
                  ? 'Your order awaits transfer and receipt upload'
                  : 'New manual-transfer order awaits receipt',
              orderId: input.orderId,
              orderNumber: input.orderNumber,
              channel: 'in_app',
              fcmStatus: 'not_configured',
              dedupeKey,
              createdAt: now.toISOString(),
            },
            status: 'pending',
            attempts: 0,
            availableAt: now,
            createdAt: now,
            updatedAt: now,
          };
        }),
        skipDuplicates: true,
      });
    }
    const order = await this.readOrder(tx, input.orderId);
    return order as Order;
  }

  // ---------- إنشاء طلب مباشر ----------

  async createOrderAtomically(
    input: CreateOrderAtomicInput,
  ): Promise<CreateOrderAtomicResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockCustomer(tx, input.actor.userId);
        const consentGate = await resolveConsentGate(
          tx, input.actor.userId, new Date(input.nowMs),
        );
        if (!consentGate.ok) {
          throw new PlacementRollback({
            kind: 'consent_required', missing: consentGate.missing,
          });
        }
        const items = await this.resolveDirectItems(tx, input.items);
        // الدفعة 55: قفل صفوف البائعين وفحص إغلاق نشط قبل ولاء/
        // محفظة/حجز مخزون — رفض ذري بلا أي أثر، وسباق الإغلاق
        // يتسلسل على قفل صف البائع نفسه (انظر closure-shared).
        const closedDirect = await lockSellersAndFindClosed(
          tx, items.map((i) => i.sellerId), new Date(input.nowMs),
        );
        if (closedDirect.length > 0) {
          throw new PlacementRollback({
            kind: 'seller_temporarily_closed', sellers: closedDirect,
          });
        }
        const subtotalYer = items.reduce((sum, i) => sum + i.lineTotalYer, 0);
        if (input.discountYer > subtotalYer) {
          throw new PlacementRollback({ kind: 'discount_exceeds_subtotal' });
        }
        const loyalty = await this.resolveLoyalty(tx, {
          customerId: input.actor.userId,
          requestedPoints: input.loyaltyPointsToRedeem,
          itemsAfterCouponYer: subtotalYer - input.discountYer,
        });
        const orderId = randomUUID();
        await this.reserveStock(tx, orderId, items);
        await input.testHooks?.afterStockReserved?.();
        const orderNumber = await this.nextOrderNumber(tx, input.nowMs);
        const order = await this.insertOrder(tx, {
          orderId,
          orderNumber,
          actor: input.actor,
          customerName: input.customerName,
          phone: input.phone,
          governorateCode: input.governorateCode,
          districtCode: input.districtCode,
          address: input.address,
          notes: input.notes,
          deliveryWindow: input.deliveryWindow,
          items,
          subtotalYer,
          discountYer: input.discountYer,
          couponCode: input.couponCode,
          addressSnapshot: input.addressSnapshot,
          paymentMethod: input.paymentMethod,
          transferAccountId: input.transferAccountId,
          deliveryZoneId: input.deliveryZoneId,
          neighborhoodId: input.neighborhoodId,
          consentSnapshot: consentGate.snapshot,
          loyalty,
          walletAmountYer: input.walletAmountYer,
          nowMs: input.nowMs,
        });
        if (loyalty) {
          await this.writeLoyaltyRedemption(tx, {
            customerId: input.actor.userId,
            orderId, orderNumber, loyalty,
            actorRole: input.actor.role, nowMs: input.nowMs,
          });
        }
        if (order.walletPaidYer > 0) {
          await holdWalletForOrder(tx, {
            customerId: input.actor.userId, orderId, orderNumber,
            amountYer: order.walletPaidYer,
            isDemo: order.wallet?.isDemo ?? false,
            actorUserId: input.actor.userId,
            actorRole: input.actor.role,
            now: new Date(input.nowMs),
          });
        }
        await input.testHooks?.afterOrderCreated?.();
        return { kind: 'created', order } as CreateOrderAtomicResult;
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof PlacementRollback) return error.result;
      throw error;
    }
  }

  // ---------- إتمام السلة ----------

  async checkoutAtomically(
    input: CheckoutAtomicInput,
  ): Promise<CheckoutAtomicResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const customerId = input.actor.userId;
        const now = new Date(input.nowMs);
        await this.lockCustomer(tx, customerId);

        // مفتاح عدم التكرار أولاً كما اليوم: replay يرجع الطلب نفسه
        // من القاعدة (لا حد انتقالي)، وبصمة مختلفة تعارض، وprocessing
        // انتقالي قائم يُنتظر، والمنتهي يُستبدل عند الإكمال أدناه.
        let expiredKey: { claimToken: string } | undefined;
        if (input.idempotency) {
          const existing = await tx.idempotencyKey.findUnique({
            where: {
              customerId_key: {
                customerId,
                key: input.idempotency.key,
              },
            },
          });
          if (existing) {
            if (existing.expiresAt.getTime() <= input.nowMs) {
              expiredKey = { claimToken: existing.claimToken };
            } else if (existing.fingerprint !== input.idempotency.fingerprint) {
              throw new PlacementRollback({
                kind: 'idempotency_fingerprint_conflict',
              });
            } else if (existing.status === 'completed' && existing.orderId) {
              const order = await this.readOrder(tx, existing.orderId);
              if (order) return { kind: 'replay', order } as CheckoutAtomicResult;
              throw new PlacementRollback({
                kind: 'idempotency_in_progress',
              });
            } else {
              throw new PlacementRollback({
                kind: 'idempotency_in_progress',
              });
            }
          }
        }

        const address = await tx.customerAddress.findFirst({
          where: { id: input.addressId, customerId },
        });
        if (!address) {
          throw new PlacementRollback({ kind: 'address_not_found' });
        }

        const cartItems = await tx.cartItem.findMany({
          where: { customerId },
          orderBy: { seq: 'asc' },
        });
        if (cartItems.length === 0) {
          throw new PlacementRollback({ kind: 'empty_cart' });
        }

        // إعادة تحقق كاملة: أي سطر غير منشور/معطّل/نافد/ناقص مخزون
        // يوقف الإتمام بـcart_changed كما ملخص السلة اليوم.
        const items: ResolvedItem[] = [];
        for (const line of cartItems) {
          const product = await tx.product.findUnique({
            where: { id: line.productId },
            select: {
              sellerId: true,
              categoryId: true,
              nameAr: true,
              nameEn: true,
              priceYer: true,
              status: true,
              deletedAt: true,
              seller: { select: { nameAr: true, nameEn: true, status: true } },
            },
          });
          const variant = product
            ? await tx.productVariant.findFirst({
                where: { id: line.variantId, productId: line.productId },
                select: {
                  nameAr: true,
                  nameEn: true,
                  priceDeltaYer: true,
                  stock: true,
                  isActive: true,
                  deletedAt: true,
                },
              })
            : null;
          if (
            !product ||
            product.status !== 'published' ||
            product.deletedAt ||
            product.seller.status !== 'active' ||
            !variant ||
            variant.deletedAt ||
            !variant.isActive ||
            variant.stock < line.quantity
          ) {
            throw new PlacementRollback({ kind: 'cart_changed' });
          }
          const unitPriceYer = product.priceYer + variant.priceDeltaYer;
          if (!Number.isFinite(unitPriceYer) || unitPriceYer < 0) {
            throw new PlacementRollback({ kind: 'catalog_price_invalid' });
          }
          items.push({
            productId: line.productId,
            variantId: line.variantId,
            sellerId: product.sellerId,
            categoryId: product.categoryId,
            sellerNameAr: product.seller.nameAr,
            sellerNameEn: product.seller.nameEn,
            productNameAr: product.nameAr,
            productNameEn: product.nameEn,
            variantNameAr: variant.nameAr,
            variantNameEn: variant.nameEn,
            quantity: line.quantity,
            unitPriceYer,
            lineTotalYer: unitPriceYer * line.quantity,
            stock: variant.stock,
          });
        }
        const subtotalYer = items.reduce((sum, i) => sum + i.lineTotalYer, 0);

        // الدفعة 55: قفل صفوف البائعين وفحص إغلاق نشط قبل تقييم
        // الكوبون والولاء والمحفظة وحجز المخزون — رفض ذري بلا
        // استهلاك كوبون/نقاط/محفظة ولا نقص مخزون ولا طلب، والسلة
        // تبقى كما هي. Replay مفتاح مكتمل أعلاه يرجع طلبه القائم
        // ولا يتأثر بإغلاق لاحق.
        const closedCart = await lockSellersAndFindClosed(
          tx, items.map((i) => i.sellerId), now,
        );
        if (closedCart.length > 0) {
          throw new PlacementRollback({
            kind: 'seller_temporarily_closed', sellers: closedCart,
          });
        }

        // تقييم الكوبون (الدفعة 19) بقفل صف الكوبون FOR UPDATE:
        // إتمامان متزامنان على آخر استخدام (كلي أو لكل عميل)
        // يتسلسلان، والخاسر يرى العدّ بعد الفائز فيُرفض صراحة.
        // تدقيق الرفض تكتبه الخدمة بعد رجوع المعاملة.
        let coupon:
          | {
              code: string;
              discountYer: number;
              row: CouponRow;
              eligibleSubtotalYer: number;
              allocations: CouponAllocation[];
            }
          | undefined;
        if (input.couponCode) {
          const code = input.couponCode.trim().toUpperCase();
          const reject = (
            reasonCode: string,
            extra: { minSubtotalYer?: number; eligibleSubtotalYer?: number } = {},
          ): never => {
            throw new PlacementRollback({
              kind: 'coupon_rejected',
              code: code || input.couponCode!.trim(),
              reasonCode,
              minSubtotalYer: extra.minSubtotalYer,
              subtotalYer: extra.eligibleSubtotalYer,
            });
          };
          if (!COUPON_CODE_PATTERN.test(code)) reject('COUPON_NOT_FOUND');
          await tx.$queryRaw`
            SELECT "code" FROM "coupons" WHERE "code" = ${code} FOR UPDATE`;
          const rule = await tx.coupon.findUnique({ where: { code } });
          const [totalRedeemed, customerRedeemed, previous] = rule
            ? await Promise.all([
                tx.couponRedemption.count({
                  where: {
                    couponCode: code,
                    OR: [
                      { status: 'redeemed' },
                      { status: 'claimed', claimExpiresAt: { gt: now } },
                    ],
                  },
                }),
                tx.couponRedemption.count({
                  where: {
                    couponCode: code, customerId,
                    OR: [
                      { status: 'redeemed' },
                      { status: 'claimed', claimExpiresAt: { gt: now } },
                    ],
                  },
                }),
                rule.firstOrderOnly
                  ? tx.order.count({
                      where: { customerId, status: { not: 'cancelled' } },
                    })
                  : Promise.resolve(0),
              ])
            : [0, 0, 0];
          const result = evaluateCoupon(
            rule as CouponRow | null,
            items.map((i) => ({
              productId: i.productId,
              categoryId: i.categoryId,
              sellerId: i.sellerId,
              lineTotalYer: i.lineTotalYer,
            })),
            {
              customerId,
              nowMs: input.nowMs,
              customerRedeemedCount: customerRedeemed,
              totalRedeemedCount: totalRedeemed,
              previousActiveOrders: previous,
            },
          );
          if (!result.ok) {
            reject(result.reasonCode, {
              minSubtotalYer: result.minSubtotalYer,
              eligibleSubtotalYer: result.eligibleSubtotalYer,
            });
          } else coupon = {
            code,
            discountYer: result.discountYer,
            row: rule as CouponRow,
            eligibleSubtotalYer: result.eligibleSubtotalYer,
            allocations: result.allocations,
          };
        }

        const loyalty = await this.resolveLoyalty(tx, {
          customerId,
          requestedPoints: input.loyaltyPointsToRedeem,
          itemsAfterCouponYer: subtotalYer - (coupon?.discountYer ?? 0),
        });
        const consentGate = await resolveConsentGate(tx, customerId, now);
        if (!consentGate.ok) {
          throw new PlacementRollback({
            kind: 'consent_required', missing: consentGate.missing,
          });
        }
        const orderId = randomUUID();
        await this.reserveStock(tx, orderId, items);
        await input.testHooks?.afterStockReserved?.();
        const orderNumber = await this.nextOrderNumber(tx, input.nowMs);
        const composedAddress = [
          address.neighborhood,
          address.street,
          address.landmark,
        ]
          .filter(Boolean)
          .join('، ');
        const order = await this.insertOrder(tx, {
          orderId,
          orderNumber,
          actor: input.actor,
          customerName: address.recipientName,
          phone: address.phone,
          governorateCode: address.governorateCode,
          districtCode: address.districtCode,
          address: composedAddress,
          notes: input.notes ?? address.notes ?? undefined,
          deliveryWindow: input.deliveryWindow,
          items,
          subtotalYer,
          discountYer: coupon?.discountYer ?? 0,
          couponCode: coupon?.code,
          coupon: coupon
            ? {
                row: coupon.row,
                eligibleSubtotalYer: coupon.eligibleSubtotalYer,
                allocations: coupon.allocations,
              }
            : undefined,
          addressSnapshot: {
            addressId: address.id,
            recipientName: address.recipientName,
            phone: address.phone,
            governorateCode: address.governorateCode,
            districtCode: address.districtCode,
            deliveryZoneId: address.deliveryZoneId ?? undefined,
            neighborhood: address.neighborhood ?? undefined,
            neighborhoodId: address.neighborhoodId ?? undefined,
            street: address.street,
            landmark: address.landmark ?? undefined,
            notes: address.notes ?? undefined,
          },
          paymentMethod: input.paymentMethod,
          transferAccountId: input.transferAccountId,
          consentSnapshot: consentGate.snapshot,
          loyalty,
          walletAmountYer: input.walletAmountYer,
          nowMs: input.nowMs,
        });
        if (loyalty) {
          await this.writeLoyaltyRedemption(tx, {
            customerId,
            orderId, orderNumber, loyalty,
            actorRole: input.actor.role, nowMs: input.nowMs,
          });
        }
        if (order.walletPaidYer > 0) {
          await holdWalletForOrder(tx, {
            customerId, orderId, orderNumber,
            amountYer: order.walletPaidYer,
            isDemo: order.wallet?.isDemo ?? false,
            actorUserId: input.actor.userId,
            actorRole: input.actor.role,
            now,
          });
        }
        await input.testHooks?.afterOrderCreated?.();

        if (coupon) {
          // استخدام مستهلَك مربوط بالطلب بـFK داخل المعاملة نفسها
          // وتحت قفل صف الكوبون؛ المحرَّر سابقاً لا يُحتسب.
          const claimExpiresAt = new Date(input.nowMs + 15 * 60_000);
          await tx.couponRedemption.create({
            data: {
              id: randomUUID(),
              customerId,
              couponCode: coupon.code,
              status: 'redeemed',
              operationId: input.operationId,
              discountYer: coupon.discountYer,
              deliveryDiscountYer: order.coupon?.deliveryDiscountYer ?? 0,
              eligibleSubtotalYer: coupon.eligibleSubtotalYer,
              orderId,
              orderNumber,
              claimedAt: now,
              claimExpiresAt,
              redeemedAt: now,
              createdAt: now,
              updatedAt: now,
            },
          });
          await tx.couponAuditLog.create({
            data: {
              id: randomUUID(),
              action: 'coupon_applied',
              customerId,
              code: coupon.code,
              orderId,
              discountYer: coupon.discountYer,
              source: 'checkout',
              at: now,
            },
          });
        }

        if (coupon) await input.testHooks?.afterCouponRedeemed?.();
        await input.testHooks?.beforeCartClearAndIdempotency?.();
        await tx.cartItem.deleteMany({ where: { customerId } });
        await tx.cart.update({
          where: { customerId },
          data: { updatedAt: now },
        });

        if (input.idempotency) {
          const expiresAt = new Date(
            input.nowMs + input.idempotencyCompletedTtlMs,
          );
          if (expiredKey) {
            await tx.idempotencyKey.update({
              where: {
                customerId_key: {
                  customerId,
                  key: input.idempotency.key,
                },
              },
              data: {
                fingerprint: input.idempotency.fingerprint,
                status: 'completed',
                claimToken: input.operationId,
                orderId,
                createdAt: now,
                updatedAt: now,
                expiresAt,
              },
            });
          } else {
            await tx.idempotencyKey.create({
              data: {
                customerId,
                key: input.idempotency.key,
                fingerprint: input.idempotency.fingerprint,
                status: 'completed',
                claimToken: input.operationId,
                orderId,
                createdAt: now,
                updatedAt: now,
                expiresAt,
              },
            });
          }
        }

        return { kind: 'created', order } as CheckoutAtomicResult;
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof PlacementRollback) return error.result;
      throw error;
    }
  }

  // ---------- انتقال حالة / إلغاء ----------


  /**
   * DB-6: أثر إلغاء الطلب على التوصيل والمال داخل معاملة الإلغاء
   * نفسها. شحنة نشطة قبل الاستلام تُلغى صراحة بتدقيق، والتحصيلات
   * والتسويات السابقة لا تُعدَّل: مبلغ محصّل يصبح مستحق ردّ للعميل
   * بحركة جديدة، وأي إثبات بائع سابق يُعكس بحركة عكسية مرتبطة
   * بالأصل. الإشعارات أحداث Outbox في المعاملة نفسها.
   */
  private async handleOrderCancellationDelivery(
    tx: Tx,
    input: TransitionAtomicInput,
    customerId: string,
    now: Date,
  ): Promise<void> {
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { orderNumber: true, customerId: true, paymentMethod: true },
    });
    if (!order) return;
    // دفع التحويل اليدوي عند إلغاء الطلب (معاملة الإلغاء نفسها):
    // غير المعتمد ينتهي EXPIRED بلا مال، والمعتمد يصبح
    // REFUND_PENDING بحركات عكسية مرتبطة بالأصل.
    if (order.paymentMethod === 'manual_transfer') {
      const lockedPayments = await tx.$queryRaw<
        {
          id: string;
          status: string;
          amount_yer: number;
          customer_id: string;
        }[]
      >`SELECT "id", "status", "amount_yer", "customer_id"
        FROM "order_payments" WHERE "order_id" = ${input.orderId}
        FOR UPDATE`;
      const payment = lockedPayments[0];
      if (payment) {
        if (payment.status === 'APPROVED') {
          await applyRefundPending(tx, {
            payment: {
              id: payment.id,
              orderId: input.orderId,
              customerId: payment.customer_id,
              amountYer: payment.amount_yer,
              status: payment.status,
            },
            orderNumber: order.orderNumber,
            actor: input.actor,
            reason: 'أُلغي الطلب بعد اعتماد التحويل، المبلغ مستحق الردّ',
            now,
            reverseSellerFinancials: true,
          });
        } else if (
          ['PENDING_PAYMENT', 'RECEIPT_SUBMITTED', 'UNDER_REVIEW', 'REJECTED'].includes(
            payment.status,
          )
        ) {
          await tx.orderPayment.update({
            where: { id: payment.id },
            data: {
              status: 'EXPIRED',
              expiredAt: now,
              version: { increment: 1 },
              updatedAt: now,
            },
          });
          await tx.paymentAuditLog.create({
            data: {
              id: randomUUID(),
              paymentId: payment.id,
              orderId: input.orderId,
              action: 'order_cancelled',
              actorUserId: input.actor.userId,
              actorRole: input.actor.role,
              fromStatus: payment.status,
              toStatus: 'EXPIRED',
              reason: 'أُلغي الطلب قبل اعتماد الدفع',
              metadata: {},
              at: now,
            },
          });
        }
      }
    }
    const shipments = await tx.$queryRaw<
      {
        id: string;
        status: string;
        assignment_status: string;
        driver_user_id: string;
        status_timestamps: Record<string, string>;
      }[]
    >`SELECT "id", "status", "assignment_status", "driver_user_id",
        "status_timestamps"
      FROM "shipments" WHERE "order_id" = ${input.orderId}
      ORDER BY "seq" ASC FOR UPDATE`;

    let cancelledShipmentId: string | undefined;
    let cancelledDriverId: string | undefined;
    for (const shipment of shipments) {
      const active =
        shipment.assignment_status !== 'rejected' &&
        shipment.assignment_status !== 'cancelled' &&
        !['delivered', 'returned', 'cancelled'].includes(shipment.status);
      if (!active) continue;
      if (shipment.status !== 'assigned') {
        // طلب قابل للإلغاء مع شحنة خرجت فعلياً تناقض لا يُخفى صامتاً:
        // تراجع المعاملة كلها بدل إلغاء طلب في الطريق.
        throw new TransitionRollback({
          kind: 'conflict',
          currentStatus: 'out_for_delivery',
        });
      }
      await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          status: 'cancelled',
          assignmentStatus: 'cancelled',
          statusTimestamps: {
            ...(shipment.status_timestamps ?? {}),
            cancelled: now.toISOString(),
          },
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      await tx.shipmentAuditLog.create({
        data: {
          id: randomUUID(),
          shipmentId: shipment.id,
          action: 'order_cancelled',
          actorUserId: input.actor.userId,
          actorRole: input.actor.role,
          fromStatus: 'assigned',
          toStatus: 'cancelled',
          reason: 'أُلغي الطلب قبل استلام الشحنة',
          at: now,
        },
      });
      cancelledShipmentId = shipment.id;
      cancelledDriverId = shipment.driver_user_id;
    }

    const collections = await tx.codCollection.findMany({
      where: { orderId: input.orderId },
      orderBy: { seq: 'asc' },
    });
    const collectedYer = collections.reduce((sum, c) => sum + c.amountYer, 0);
    if (collectedYer > 0) {
      await tx.financialLedgerEntry.createMany({
        data: [
          {
            id: randomUUID(),
            entryType: 'customer_refund_due',
            partyType: 'customer',
            partyId: customerId,
            customerId,
            orderId: input.orderId,
            shipmentId:
              collections[collections.length - 1]?.shipmentId ??
              cancelledShipmentId ??
              null,
            amountYer: collectedYer,
            currency: 'YER',
            idempotencyKey: `financial:order:${input.orderId}:customer-refund-due`,
            metadata: {
              orderNumber: order.orderNumber,
              reason: 'order_cancelled_after_collection',
              collectionIds: collections.map((c) => c.id),
            },
            createdAt: now,
          },
        ],
        skipDuplicates: true,
      });
    }

    // عكس مستحقات البائعين إن وُجدت (إلغاء بعد احتساب)؛ الحلقة
    // التالية شبكة أمان لحركات قديمة بلا مستحق وتتخطى المعكوس.
    await reversePayablesForOrder(tx, {
      orderId: input.orderId,
      orderNumber: order.orderNumber,
      actor: input.actor,
      reason: 'أُلغي الطلب بعد احتساب مستحق البائع',
      now,
    });
    const sellerEntries = await tx.financialLedgerEntry.findMany({
      where: {
        orderId: input.orderId,
        entryType: {
          in: ['seller_gross_sale', 'platform_commission', 'seller_net_payable',
            'platform_coupon_discount', 'platform_coupon_delivery_cost',
            'coupon_delivery_fee_seller_charge'],
        },
      },
      orderBy: { seq: 'asc' },
    });
    for (const original of sellerEntries) {
      if (original.amountYer === 0) continue;
      const existingReversal = await tx.financialLedgerEntry.findFirst({
        where: { reversalOfId: original.id, entryType: 'reversal' },
        select: { id: true },
      });
      if (existingReversal) continue;
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: 'reversal',
          partyType: original.partyType,
          partyId: original.partyId,
          sellerId: original.sellerId,
          driverUserId: original.driverUserId,
          customerId: original.customerId,
          orderId: original.orderId,
          shipmentId: original.shipmentId,
          reversalOfId: original.id,
          amountYer: -original.amountYer,
          currency: 'YER',
          idempotencyKey: `financial:reversal:${original.id}:order-cancelled`,
          metadata: {
            originalEntryType: original.entryType,
            reason: 'order_cancelled',
            orderNumber: order.orderNumber,
          },
          createdAt: now,
        },
      });
    }

    const items = await tx.orderItem.findMany({
      where: { orderId: input.orderId },
      select: { sellerId: true },
    });
    const sellerIds = [
      ...new Set(items.map((i) => i.sellerId).filter(Boolean)),
    ] as string[];
    const recipients = new Map<string, string>();
    recipients.set(customerId, 'customer');
    if (cancelledDriverId) recipients.set(cancelledDriverId, 'driver');
    const admins = await tx.user.findMany({
      where: { role: 'admin' },
      select: { id: true },
    });
    for (const admin of admins) recipients.set(admin.id, 'admin');
    if (sellerIds.length > 0) {
      const sellers = await tx.user.findMany({
        where: { role: 'seller', sellerId: { in: sellerIds } },
        select: { id: true },
      });
      for (const seller of sellers) recipients.set(seller.id, 'seller');
    }
    const shipmentId =
      cancelledShipmentId ?? shipments[shipments.length - 1]?.id ?? null;
    await tx.outboxEvent.createMany({
      data: [...recipients.entries()].map(([userId, role]) => {
        const dedupeKey = `outbox:order-cancelled:${input.orderId}:${userId}:order_cancelled`;
        return {
          id: randomUUID(),
          aggregateType: 'order',
          aggregateId: input.orderId,
          eventType: 'order_cancelled',
          recipientUserId: userId,
          recipientRole: role,
          orderId: input.orderId,
          shipmentId,
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId,
            role,
            type: 'order_cancelled',
            titleAr: 'أُلغي الطلب',
            titleEn: 'Order was cancelled',
            orderId: input.orderId,
            orderNumber: order.orderNumber,
            ...(shipmentId ? { shipmentId } : {}),
            channel: 'in_app',
            fcmStatus: 'not_configured',
            dedupeKey,
            createdAt: now.toISOString(),
          },
          status: 'pending',
          attempts: 0,
          availableAt: now,
          createdAt: now,
          updatedAt: now,
        };
      }),
      skipDuplicates: true,
    });
  }

  async transitionAtomically(
    input: TransitionAtomicInput,
  ): Promise<TransitionAtomicResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.order.findUnique({
          where: { id: input.orderId },
          select: { customerId: true },
        });
        if (!existing) return { kind: 'not_found' } as TransitionAtomicResult;
        await this.lockCustomer(tx, existing.customerId);
        // قفل صف الطلب: انتقالان/إلغاءان متزامنان يتسلسلان، والخاسر
        // يرى الحالة الجديدة فيُرفض بلا تحرير مخزون ثانٍ.
        const locked = await tx.$queryRaw<
          { status: string; payment_method: string }[]
        >`
          SELECT "status", "payment_method" FROM "orders"
          WHERE "id" = ${input.orderId} FOR UPDATE`;
        if (locked.length === 0) {
          return { kind: 'not_found' } as TransitionAtomicResult;
        }
        const currentStatus = locked[0].status as OrderStatus;
        if (!input.allowedFrom.includes(currentStatus)) {
          return {
            kind: 'conflict',
            currentStatus,
          } as TransitionAtomicResult;
        }
        // لا تأكيد ولا تجهيز لطلب تحويل يدوي قبل اعتماد الدفع،
        // يُفحص على صف الدفع المقفل داخل المعاملة نفسها حتى لا
        // يتسابق الاعتماد مع التجهيز.
        if (
          locked[0].payment_method === 'manual_transfer' &&
          (input.nextStatus === 'confirmed' ||
            input.nextStatus === 'preparing')
        ) {
          const payments = await tx.$queryRaw<{ status: string }[]>`
            SELECT "status" FROM "order_payments"
            WHERE "order_id" = ${input.orderId} FOR UPDATE`;
          if (payments.length === 0 || payments[0].status !== 'APPROVED') {
            return {
              kind: 'payment_not_approved',
            } as TransitionAtomicResult;
          }
        }
        const now = new Date(input.nowMs);
        await tx.order.update({
          where: { id: input.orderId },
          data: { status: input.nextStatus, updatedAt: now },
        });

        if (input.nextStatus === 'cancelled') {
          // تحرير مخزون مرة واحدة: قفل الصف + قيد حركة فريد
          // بالمرجع. واستخدام الكوبون يُحرَّر مرة واحدة أيضاً
          // (الدفعة 19) فلا يُحتسب في حدود الاستخدام.
          const items = await tx.orderItem.findMany({
            where: { orderId: input.orderId },
            orderBy: { seq: 'asc' },
          });
          // دفعة 53: لقطة قبل تحرير مخزون الإلغاء بقفل كل منتج.
          const favoriteBefore = await captureFavoriteStockBefore(
            tx, items.map((i) => i.productId));
          for (const item of items) {
            const existingRelease = await tx.stockMovement.findUnique({
              where: {
                type_referenceType_referenceId_variantId: {
                  type: 'release',
                  referenceType: 'order',
                  referenceId: input.orderId,
                  variantId: item.variantId,
                },
              },
            });
            if (existingRelease) continue;
            const reserve = await tx.stockMovement.findUnique({
              where: {
                type_referenceType_referenceId_variantId: {
                  type: 'reserve',
                  referenceType: 'order',
                  referenceId: input.orderId,
                  variantId: item.variantId,
                },
              },
            });
            if (
              !reserve ||
              reserve.quantityDelta !== -item.quantity ||
              reserve.productId !== item.productId
            ) {
              throw new TransitionRollback({
                kind: 'stock_reference_conflict',
              });
            }
            const variant = await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: { increment: item.quantity } },
              select: { stock: true, sellerId: true },
            });
            await tx.stockMovement.create({
              data: {
                id: `smov-${randomUUID()}`,
                productId: item.productId,
                variantId: item.variantId,
                sellerId: variant.sellerId,
                type: 'release',
                quantityDelta: item.quantity,
                stockBefore: variant.stock - item.quantity,
                stockAfter: variant.stock,
                referenceType: 'order',
                referenceId: input.orderId,
                reasonAr: 'تحرير حجز طلب ملغي',
                actorUserId: input.actor.userId,
                actorRole: input.actor.role,
              },
            });
            await tx.product.update({
              where: { id: item.productId },
              data: { version: { increment: 1 } },
            });
          }
          await applyStockAlertTransitions(
            tx, items.map((i) => i.variantId),
            `order-release:${input.orderId}`);
          // تنبيه مفضلة عند عودة منتج نافد كلياً بتحرير الإلغاء (53).
          await enqueueFavoriteBackInStockTransitions(
            tx, favoriteBefore, `order-release:${input.orderId}`);
        }

        if (input.nextStatus === 'cancelled') {
          await releaseCouponForOrder(tx, {
            orderId: input.orderId,
            source: 'order_cancel',
            reason: 'أُلغي الطلب فحُرّر استخدام الكوبون مرة واحدة',
            now,
          });
          // نقاط مستبدلة تعود كاملة وأي كسب يُعكس، مرة واحدة
          // بمفاتيح حتمية داخل معاملة الإلغاء نفسها (الدفعة 39).
          await reverseLoyaltyForCancelledOrder(tx, {
            orderId: input.orderId,
            now,
            actorUserId: input.actor.userId,
            actorRole: input.actor.role,
            reason: 'أُلغي الطلب فعادت النقاط المستبدلة وعُكس أي كسب',
          });
          // عكس مكافأة إحالة الطلب المؤهل الملغي بقيود عكسية
          // داخل معاملة الإلغاء نفسها (الدفعة 45).
          await reverseReferralForCancelledOrder(tx, {
            orderId: input.orderId,
            now,
            actorUserId: input.actor.userId,
            actorRole: input.actor.role,
            reason: 'أُلغي الطلب المؤهل فعُكست مكافأة الإحالة بقيود عكسية',
          });
          // حجز محفظة الطلب الملغي يعود متاحاً مرة واحدة داخل
          // معاملة الإلغاء نفسها (الدفعة 46).
          await releaseWalletHoldForOrder(tx, {
            orderId: input.orderId,
            actorUserId: input.actor.userId,
            actorRole: input.actor.role,
            reason: 'أُلغي الطلب فحُرّر حجز المحفظة وعاد الرصيد متاحاً',
            now,
          });
          await this.handleOrderCancellationDelivery(
            tx,
            input,
            existing.customerId,
            now,
          );
        }

        await tx.orderAuditLog.create({
          data: {
            id: randomUUID(),
            orderId: input.orderId,
            action:
              input.nextStatus === 'cancelled'
                ? 'cancelled'
                : 'status_changed',
            actorUserId: input.actor.userId,
            actorRole: input.actor.role,
            fromStatus: currentStatus,
            toStatus: input.nextStatus,
            at: now,
          },
        });
        const order = await this.readOrder(tx, input.orderId);
        return { kind: 'ok', order: order as Order } as TransitionAtomicResult;
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof TransitionRollback) return error.result;
      throw error;
    }
  }
}
