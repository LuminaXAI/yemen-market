import {
  CreateOrderItemInput,
  ListOrdersFilter,
  Order,
  OrderAddressSnapshot,
  OrderStatus,
  PaymentMethod,
} from './orders.types';

export const ORDERS_REPOSITORY = 'ORDERS_REPOSITORY';

/**
 * حدّ مستودع الطلبات بعمليات ذرية: التنفيذ الوحيد PostgreSQL/Prisma
 * (DB-7). إنشاء الطلب المباشر وإتمام السلة وانتقال الحالة كلٌّ في
 * معاملة قاعدة واحدة: التحقق وحجز المخزون والكوبون وإنشاء الطلب
 * وعناصره وتفريغ السلة وإكمال عدم التكرار وتدقيق الطلب وعدّاد رقم
 * الطلب — فشل أي جزء يرجع بالكل، فلا حجز جزئي ولا كوبون مستهلَك بلا
 * طلب ولا سلة مفرغة بلا طلب ولا مفتاح مكتمل بلا طلب. لا fallback
 * ذاكري عند تعطل القاعدة؛ الفشل صريح.
 */

export interface OrderActor {
  userId: string;
  role: string;
}

/** أسباب رفض ذرية تترجمها الخدمة إلى أخطاء API نفسها حرفياً. */
export type OrderPlacementFailure =
  | {
      kind: 'seller_temporarily_closed';
      sellers: Array<{
        sellerId: string;
        sellerNameAr: string;
        sellerNameEn: string;
        startsAt: string;
        endsAt: string;
        messageAr: string | null;
        messageEn: string | null;
      }>;
    }
  | { kind: 'product_not_found' }
  | { kind: 'variant_not_found' }
  | { kind: 'insufficient_stock' }
  | { kind: 'discount_exceeds_subtotal' }
  | { kind: 'catalog_price_invalid' }
  | { kind: 'address_not_found' }
  | { kind: 'empty_cart' }
  | { kind: 'cart_changed' }
  | {
      kind: 'coupon_rejected';
      code: string;
      reasonCode: string;
      minSubtotalYer?: number;
      subtotalYer?: number;
    }
  | { kind: 'idempotency_fingerprint_conflict' }
  | { kind: 'idempotency_in_progress' }
  | { kind: 'transfer_account_unavailable' }
  | { kind: 'delivery_fee_rule_missing' }
  | { kind: 'consent_required'; missing: string[] }
  | {
      kind: 'loyalty_rejected';
      code: string;
      messageAr: string;
      messageEn: string;
      status: number;
    }
  | {
      kind: 'wallet_rejected';
      code: string;
      messageAr: string;
      messageEn: string;
      status: number;
    };

export type CreateOrderAtomicResult =
  | { kind: 'created'; order: Order }
  | OrderPlacementFailure;

export type CheckoutAtomicResult =
  | { kind: 'created'; order: Order }
  | { kind: 'replay'; order: Order }
  | OrderPlacementFailure;

export interface OrderTxTestHooks {
  afterStockReserved?: () => void | Promise<void>;
  afterOrderCreated?: () => void | Promise<void>;
  afterCouponRedeemed?: () => void | Promise<void>;
  beforeCartClearAndIdempotency?: () => void | Promise<void>;
}

export interface CreateOrderAtomicInput {
  actor: OrderActor;
  customerName: string;
  phone: string;
  governorateCode: string;
  districtCode: string;
  address: string;
  notes?: string;
  items: CreateOrderItemInput[];
  /** خيار داخلي من إتمام السلة فقط — لا يأتي من جسم العميل أبداً. */
  discountYer: number;
  couponCode?: string;
  paymentMethod?: PaymentMethod;
  transferAccountId?: string;
  /** منطقة توصيل مختارة صراحة في طلب مباشر (اختيارية). */
  deliveryZoneId?: string;
  neighborhoodId?: string;
  loyaltyPointsToRedeem?: number;
  walletAmountYer?: number;
  deliveryWindow?: { date: string; code: string };
  addressSnapshot?: OrderAddressSnapshot;
  nowMs: number;
  /** خطافات اختبار فقط داخل المعاملة: رمي أي منها (أو قطع اتصال
   * القاعدة منها) يثبت الرجوع الكامل. الخدمة لا تمرّرها أبداً. */
  testHooks?: OrderTxTestHooks;
}

export interface CheckoutAtomicInput {
  actor: OrderActor;
  addressId: string;
  couponCode?: string;
  notes?: string;
  paymentMethod?: PaymentMethod;
  transferAccountId?: string;
  loyaltyPointsToRedeem?: number;
  walletAmountYer?: number;
  deliveryWindow?: { date: string; code: string };
  idempotency?: { key: string; fingerprint: string };
  operationId: string;
  nowMs: number;
  idempotencyCompletedTtlMs: number;
  testHooks?: OrderTxTestHooks;
}

export type TransitionAtomicResult =
  | { kind: 'ok'; order: Order }
  | { kind: 'not_found' }
  | { kind: 'conflict'; currentStatus: OrderStatus }
  | { kind: 'stock_reference_conflict' }
  | { kind: 'payment_not_approved' };

export interface TransitionAtomicInput {
  actor: OrderActor;
  orderId: string;
  nextStatus: OrderStatus;
  /** الحالات التي يجوز الانتقال منها؛ تُفحص على الصف المقفل داخل المعاملة. */
  allowedFrom: readonly OrderStatus[];
  nowMs: number;
}

export interface OrdersRepository {
  findById(id: string): Promise<Order | undefined>;
  findAll(filter: ListOrdersFilter): Promise<Order[]>;
  countActiveOrdersForCustomer(customerId: string): Promise<number>;
  createOrderAtomically(
    input: CreateOrderAtomicInput,
  ): Promise<CreateOrderAtomicResult>;
  checkoutAtomically(
    input: CheckoutAtomicInput,
  ): Promise<CheckoutAtomicResult>;
  transitionAtomically(
    input: TransitionAtomicInput,
  ): Promise<TransitionAtomicResult>;
}
