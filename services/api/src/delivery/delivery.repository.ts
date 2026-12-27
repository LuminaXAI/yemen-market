import { randomUUID } from 'node:crypto';
import { Order, OrderStatus } from '../orders/orders.types';
import {
  CodCollection,
  CodSettlement,
  CommissionRule,
  FinancialLedgerEntry,
  NotificationEvent,
  OutboxEvent,
  Shipment,
  ShipmentAuditEntry,
} from './delivery.types';

export const DELIVERY_REPOSITORY = 'DELIVERY_REPOSITORY';

/**
 * حدّ مستودع التوصيل/COD/الإشعارات بعملية التزام ذرية واحدة:
 * التنفيذ الوحيد PostgreSQL/Prisma (DB-7). كل عملية توصيل (تعيين/
 * قبول/رفض/انتقال/تحصيل/تسليم/تجديد رمز/تسوية) حزمة واحدة في معاملة
 * قاعدة بقفل عميل استشاري وصفّي الطلب والشحنة وإعادة تحقق من الشحنة
 * النشطة والسائق والمبالغ، ففشل أي جزء يرجع بالكل. تعارض نسخة متزامن
 * يرجع `version_conflict` فتعيد الخدمة المحاولة على الحالة الطازجة.
 * إلغاء الطلب يكتب آثار الشحنة/المال/Outbox داخل معاملة الإلغاء نفسها.
 */

export interface DeliveryActor {
  userId: string;
  role: string;
}

/** إشعار جاهز للإدراج داخل معاملة الحدث، بمفتاح منع تكرار للعملية. */
export interface NotificationDraft extends NotificationEvent {
  dedupeKey: string;
}

export interface OrderSyncDraft {
  orderId: string;
  nextStatus: OrderStatus;
  allowedFrom: readonly OrderStatus[];
  actor: DeliveryActor;
  at: string;
}

export interface DeliveryTxTestHooks {
  afterShipmentWritten?: () => void | Promise<void>;
  afterLedgerWritten?: () => void | Promise<void>;
  afterOrderSynced?: () => void | Promise<void>;
  beforeNotifications?: () => void | Promise<void>;
}

export interface DeliveryCommitInput {
  operationId: string;
  /** null عند إنشاء شحنة التعيين، وإلا نسخة الشحنة التي قرأتها الخدمة. */
  expectedVersion: number | null;
  shipment: Shipment;
  auditEntries: ShipmentAuditEntry[];
  collection?: CodCollection;
  settlement?: CodSettlement;
  notifications: NotificationDraft[];
  orderSync?: OrderSyncDraft;
  /** عند اكتمال التسليم: إثبات إجمالي البائع والعمولة وصافي المستحق
   * في الدفتر المالي داخل المعاملة نفسها بقاعدة عمولة القاعدة. */
  recognizeSellerFinancials?: boolean;
  /** حركات مالية إضافية (ردّ عميل/عكس) داخل الالتزام نفسه. */
  extraFinancialEntries?: FinancialLedgerEntry[];
  /** خطافات اختبار فقط داخل المعاملة: رمي أي منها (أو قطع اتصال
   * القاعدة منها) يثبت الرجوع الكامل. الخدمة لا تمرّرها أبداً. */
  testHooks?: DeliveryTxTestHooks;
}

export type DeliveryCommitResult =
  | { kind: 'ok'; shipment: Shipment; order: Order; outboxEventIds: string[] }
  | { kind: 'replay_collection'; collection: CodCollection; shipment: Shipment; order: Order }
  | { kind: 'replay_settlement'; settlement: CodSettlement; shipment: Shipment; order: Order }
  | { kind: 'idempotency_conflict' }
  | { kind: 'version_conflict' }
  | { kind: 'shipment_not_found' }
  | { kind: 'active_shipment_exists' }
  | { kind: 'order_not_found' }
  | { kind: 'order_not_ready' }
  | { kind: 'invalid_driver' }
  | { kind: 'driver_unavailable' }
  | { kind: 'money_conflict' }
  | { kind: 'order_sync_conflict'; currentStatus: OrderStatus };

export interface OutboxProcessInput {
  limit: number;
  workerId: string;
  nowMs: number;
  leaseMs?: number;
  testHooks?: {
    afterClaim?: () => void | Promise<void>;
    beforeMarkProcessed?: () => void | Promise<void>;
  };
}

export interface OutboxProcessResult {
  claimed: number;
  processed: number;
  duplicatesSkipped: number;
  /** الدفعة 24: فشل مسجل بتراجع، وميت بعد حد المحاولات. */
  failed: number;
  dead: number;
}

/** اختيار قاعدة عمولة: بائع محدد قبل العامة، والأحدث سرياناً أولاً. */
export function selectCommissionRule(
  rules: CommissionRule[],
  sellerId: string,
  nowMs: number,
): CommissionRule {
  const eligible = rules
    .filter(
      (r) =>
        r.isActive &&
        Date.parse(r.effectiveFrom) <= nowMs &&
        (!r.effectiveUntil || Date.parse(r.effectiveUntil) > nowMs) &&
        (r.sellerId === sellerId || !r.sellerId),
    )
    .sort((a, b) => {
      const specificity = Number(b.sellerId === sellerId) - Number(a.sellerId === sellerId);
      return specificity || Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom);
    });
  return (
    eligible[0] ?? {
      id: 'commission-default-zero',
      percentBps: 0,
      fixedYer: 0,
      isActive: true,
      effectiveFrom: new Date(0).toISOString(),
      assumptionNote: 'No commission until owner approves a commercial rate',
    }
  );
}

export function calculateCommissionYer(
  grossYer: number,
  rule: CommissionRule,
): number {
  const percent = Math.floor((grossYer * rule.percentBps) / 10_000);
  return Math.min(grossYer, percent + rule.fixedYer);
}

/**
 * حركات إثبات بيع البائع عند التسليم بمفاتيح عدم تكرار حتمية.
 * الدفعة 19: خصم يتحمله البائع ينقص إجماليه وقاعدة عمولته؛ خصم
 * المنصة لا ينقص مستحق البائع ويُسجَّل كلفة منصة منفصلة. توصيل
 * مجاني يتحمله البائع خصم من قابله للتسوية (والزائد عن صافيه دين)،
 * وتتحمله المنصة كلفة منصة. بلا كوبون السلوك كما كان حرفياً.
 */
export function buildSellerFinancialEntries(
  order: Order,
  shipment: Shipment,
  rules: CommissionRule[],
  nowIso: string,
): FinancialLedgerEntry[] {
  const lineGrossBySeller = new Map<string, number>();
  for (const item of order.items) {
    if (!item.sellerId) continue;
    lineGrossBySeller.set(
      item.sellerId,
      (lineGrossBySeller.get(item.sellerId) ?? 0) + item.lineTotalYer,
    );
  }
  const allocationBySeller = new Map(
    (order.coupon?.allocations ?? []).map((a) => [a.sellerId, a]),
  );
  const entries: FinancialLedgerEntry[] = [];
  for (const [sellerId, lineGrossYer] of [...lineGrossBySeller.entries()].sort()) {
    if (lineGrossYer <= 0) continue;
    const allocation = allocationBySeller.get(sellerId);
    const sellerCouponDiscountYer = allocation?.bearer === 'seller'
      ? allocation.discountShareYer : 0;
    const platformCouponDiscountYer = allocation?.bearer === 'platform'
      ? allocation.discountShareYer : 0;
    const grossYer = lineGrossYer - sellerCouponDiscountYer;
    const rule = selectCommissionRule(rules, sellerId, Date.parse(nowIso));
    const commissionYer = grossYer > 0
      ? calculateCommissionYer(grossYer, rule) : 0;
    const netYer = grossYer - commissionYer;
    const deliveryChargeYer = allocation?.bearer === 'seller'
      ? allocation.deliveryDiscountShareYer : 0;
    const base = {
      sellerId,
      customerId: order.customerId,
      orderId: order.id,
      shipmentId: shipment.id,
      currency: 'YER' as const,
      createdAt: nowIso,
    };
    if (grossYer > 0) {
      entries.push(
        {
          ...base,
          id: randomUUID(),
          entryType: 'seller_gross_sale',
          partyType: 'seller',
          partyId: sellerId,
          amountYer: grossYer,
          idempotencyKey: `financial:delivery:${shipment.id}:seller:${sellerId}:gross`,
          metadata: {
            orderNumber: order.orderNumber,
            orderSubtotalYer: order.subtotalYer,
            orderDiscountYer: order.discountYer,
            orderDeliveryFeeYer: order.deliveryFeeYer,
            orderTotalYer: order.totalYer,
            lineGrossYer,
            sellerCouponDiscountYer,
            platformCouponDiscountYer,
            couponDeliveryChargeYer: Math.min(deliveryChargeYer, netYer),
            couponCode: order.couponCode ?? null,
            couponBearer: order.coupon?.bearer ?? null,
            allocationAssumption: sellerCouponDiscountYer > 0
              ? 'Seller-borne coupon discount reduces seller gross and commission base'
              : 'Platform coupon discount and delivery fee do not reduce seller gross or commission base',
          },
        },
        {
          ...base,
          id: randomUUID(),
          entryType: 'platform_commission',
          partyType: 'platform',
          partyId: 'platform',
          amountYer: commissionYer,
          idempotencyKey: `financial:delivery:${shipment.id}:seller:${sellerId}:commission`,
          metadata: {
            orderNumber: order.orderNumber,
            commissionRuleId: rule.id,
            percentBps: rule.percentBps,
            fixedYer: rule.fixedYer,
            grossYer,
            lineGrossYer,
            sellerCouponDiscountYer,
            assumptionNote: rule.assumptionNote ?? null,
          },
        },
      );
      if (netYer > 0) {
        entries.push({
          ...base,
          id: randomUUID(),
          entryType: 'seller_net_payable',
          partyType: 'seller',
          partyId: sellerId,
          amountYer: netYer,
          idempotencyKey: `financial:delivery:${shipment.id}:seller:${sellerId}:net`,
          metadata: {
            orderNumber: order.orderNumber,
            grossYer,
            commissionYer,
            commissionRuleId: rule.id,
            sellerCouponDiscountYer,
            platformCouponDiscountYer,
          },
        });
      }
    }
    if (platformCouponDiscountYer > 0) {
      entries.push({
        ...base,
        id: randomUUID(),
        entryType: 'platform_coupon_discount',
        partyType: 'platform',
        partyId: 'platform',
        amountYer: -platformCouponDiscountYer,
        idempotencyKey: `financial:delivery:${shipment.id}:seller:${sellerId}:platform-coupon-discount`,
        metadata: {
          orderNumber: order.orderNumber,
          couponCode: order.couponCode ?? null,
          bearer: 'platform',
        },
      });
    }
    if (deliveryChargeYer > 0) {
      const chargeAgainstPayable = Math.min(deliveryChargeYer, Math.max(0, netYer));
      if (chargeAgainstPayable > 0) {
        entries.push({
          ...base,
          id: randomUUID(),
          entryType: 'coupon_delivery_fee_seller_charge',
          partyType: 'seller',
          partyId: sellerId,
          amountYer: -chargeAgainstPayable,
          idempotencyKey: `financial:delivery:${shipment.id}:seller:${sellerId}:coupon-delivery-charge`,
          metadata: {
            orderNumber: order.orderNumber,
            couponCode: order.couponCode ?? null,
            bearer: 'seller',
          },
        });
      }
      const excessDebitYer = deliveryChargeYer - chargeAgainstPayable;
      if (excessDebitYer > 0) {
        entries.push({
          ...base,
          id: randomUUID(),
          entryType: 'seller_debit_due',
          partyType: 'seller',
          partyId: sellerId,
          amountYer: excessDebitYer,
          idempotencyKey: `financial:delivery:${shipment.id}:seller:${sellerId}:coupon-delivery-debit`,
          metadata: {
            orderNumber: order.orderNumber,
            couponCode: order.couponCode ?? null,
            reason: 'coupon_free_delivery_seller_charge_exceeds_net',
          },
        });
      }
    }
  }
  // خصم نقاط الولاء تتحمله المنصة كلفة منفصلة ولا ينقص مستحق
  // بائع أو قاعدة عمولته (الدفعة 39)، كخصم كوبون المنصة.
  if (order.loyaltyDiscountYer > 0) {
    entries.push({
      customerId: order.customerId,
      orderId: order.id,
      shipmentId: shipment.id,
      currency: 'YER',
      createdAt: nowIso,
      id: randomUUID(),
      entryType: 'platform_loyalty_discount',
      partyType: 'platform',
      partyId: 'platform',
      amountYer: -order.loyaltyDiscountYer,
      idempotencyKey:
        `financial:delivery:${shipment.id}:platform-loyalty-discount`,
      metadata: {
        orderNumber: order.orderNumber,
        loyaltyPointsRedeemed: order.loyaltyPointsRedeemed,
        loyaltyScope: order.loyalty?.scope ?? null,
        loyaltyIsDemo: order.loyalty?.isDemo ?? null,
        bearer: 'platform',
      },
    });
  }
  const platformDeliveryCostYer = order.coupon?.bearer === 'platform'
    ? order.coupon.deliveryDiscountYer : 0;
  if (platformDeliveryCostYer > 0) {
    entries.push({
      sellerId: order.coupon?.ownerSellerId ?? undefined,
      customerId: order.customerId,
      orderId: order.id,
      shipmentId: shipment.id,
      currency: 'YER',
      createdAt: nowIso,
      id: randomUUID(),
      entryType: 'platform_coupon_delivery_cost',
      partyType: 'platform',
      partyId: 'platform',
      amountYer: -platformDeliveryCostYer,
      idempotencyKey: `financial:delivery:${shipment.id}:platform-coupon-delivery-cost`,
      metadata: {
        orderNumber: order.orderNumber,
        couponCode: order.couponCode ?? null,
        bearer: 'platform',
      },
    });
  }
  return entries;
}

export interface DeliveryRepository {
  commit(input: DeliveryCommitInput): Promise<DeliveryCommitResult>;
  findShipmentById(id: string): Promise<Shipment | undefined>;
  findShipmentsByOrderId(orderId: string): Promise<Shipment[]>;
  findShipmentsByDriver(driverUserId: string): Promise<Shipment[]>;
  listShipments(): Promise<Shipment[]>;
  listCollections(): Promise<CodCollection[]>;
  listSettlements(): Promise<CodSettlement[]>;
  findCollectionByIdempotencyKey(
    key: string,
  ): Promise<CodCollection | undefined>;
  findSettlementByIdempotencyKey(
    key: string,
  ): Promise<CodSettlement | undefined>;
  listFinancialLedger(): Promise<FinancialLedgerEntry[]>;
  listOutboxEvents(): Promise<OutboxEvent[]>;
  processOutbox(input: OutboxProcessInput): Promise<OutboxProcessResult>;
  listNotificationsForUser(userId: string): Promise<NotificationEvent[]>;
  findNotificationById(id: string): Promise<NotificationEvent | undefined>;
  markNotificationRead(
    userId: string,
    id: string,
    readAt: string,
  ): Promise<NotificationEvent | undefined>;
}
