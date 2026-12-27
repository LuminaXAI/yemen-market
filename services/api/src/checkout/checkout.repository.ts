import {
  Cart,
  CartItem,
  CouponAuditEntry,
  CouponRedemption,
  CouponRule,
  CustomerAddress,
} from './checkout.types';

export const CHECKOUT_REPOSITORY = 'CHECKOUT_REPOSITORY';

/**
 * حدّ مستودع السلة/العناوين/الكوبون: التنفيذ الوحيد PostgreSQL/Prisma
 * (DB-7) بعمليات ذرية: دمج سطر سلة وحدود 20/50/100 داخل العملية،
 * وعناوين بحد 10 وافتراضي واحد وترقية أقدم. استهلاك الكوبون ومفتاح
 * عدم التكرار يحدثان داخل معاملة إتمام الطلب نفسها (مستودع الطلبات)،
 * فلا مطالبات منفصلة ولا مسار تعويضي.
 */

export type CartMutationResult =
  | { ok: true; cart: Cart }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'invalid_quantity'
        | 'quantity_limit'
        | 'line_limit'
        | 'total_limit'
        | 'out_of_stock'
        | 'insufficient_stock';
      stock?: number;
    };

export interface AddCartItemInput {
  customerId: string;
  item: Omit<CartItem, 'quantity' | 'addedAt' | 'updatedAt'>;
  quantity: number;
  /** مخزون حي وقت الفحص؛ يُفرض داخل العملية الذرية على الكمية المدمجة. */
  stockLimit: number;
  nowMs: number;
}

export interface SetCartItemQuantityInput {
  customerId: string;
  productId: string;
  variantId: string;
  quantity: number;
  /** عند الزيادة فقط كما اليوم؛ الإنقاص مسموح حتى لو أُخفي المنتج. */
  stockLimit?: number;
  nowMs: number;
}

export type CreateAddressResult =
  | { ok: true; address: CustomerAddress }
  | { ok: false; reason: 'limit' };

export interface CreateAddressInput {
  address: Omit<CustomerAddress, 'isDefault' | 'createdAt' | 'updatedAt'>;
  wantDefault: boolean;
  nowMs: number;
}

export interface UpdateAddressInput {
  customerId: string;
  id: string;
  fields: Partial<
    Omit<CustomerAddress, 'id' | 'customerId' | 'isDefault' | 'createdAt' | 'updatedAt'>
  >;
  makeDefault: boolean;
  nowMs: number;
}

export interface CheckoutRepository {
  getCart(customerId: string): Promise<Cart | undefined>;
  addCartItem(input: AddCartItemInput): Promise<CartMutationResult>;
  setCartItemQuantity(input: SetCartItemQuantityInput): Promise<CartMutationResult>;
  removeCartItem(
    customerId: string,
    productId: string,
    variantId: string,
    nowMs: number,
  ): Promise<CartMutationResult>;
  clearCart(customerId: string, nowMs: number): Promise<Cart>;

  listAddresses(customerId: string): Promise<CustomerAddress[]>;
  getAddress(customerId: string, id: string): Promise<CustomerAddress | undefined>;
  createAddress(input: CreateAddressInput): Promise<CreateAddressResult>;
  updateAddress(input: UpdateAddressInput): Promise<CustomerAddress | undefined>;
  setDefaultAddress(
    customerId: string,
    id: string,
    nowMs: number,
  ): Promise<CustomerAddress | undefined>;
  /** undefined عند عدم الوجود/ملك عميل آخر؛ وإلا القائمة بعد الحذف والترقية. */
  deleteAddress(
    customerId: string,
    id: string,
    nowMs: number,
  ): Promise<CustomerAddress[] | undefined>;

  /** قاعدة الكوبون من صف coupons في القاعدة فقط؛ غيابه = غير متاح. */
  getCouponRule(code: string): Promise<CouponRule | undefined>;
  /** استخدام فعّال: مستهلَك، أو مطالبة لم تنتهِ مهلتها بعد. */
  findRedemption(
    customerId: string,
    code: string,
    nowMs: number,
  ): Promise<CouponRedemption | undefined>;
  /** عدّ استخدامات redeemed غير المحررة (كلي ولهذا العميل). */
  couponUsageCounts(
    code: string,
    customerId: string,
  ): Promise<{ total: number; customer: number }>;
  appendCouponAudit(entry: CouponAuditEntry): Promise<void>;
  listCouponAudit(): Promise<CouponAuditEntry[]>;

}
