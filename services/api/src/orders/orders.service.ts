import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../auth/auth.types';
import { normalizeYemeniPhone } from '../common/phone';
import { couponRejectMessage } from '../promotions/promotions.types';
import { formatClosureMoment } from '../seller-closure/closure-shared';
import { parseDeliveryWindow } from '../delivery-window/delivery-window-shared';

export { normalizeYemeniPhone };
import {
  REGIONS_REPOSITORY,
  RegionsRepository,
} from '../regions/regions.repository';
import {
  ORDERS_REPOSITORY,
  OrderPlacementFailure,
  OrdersRepository,
} from './orders.repository';
import {
  AuditAction,
  CreateOrderInput,
  CreateOrderItemInput,
  ListOrdersFilter,
  ORDER_STATUSES,
  Order,
  OrderAddressSnapshot,
  OrderItem,
  OrderStatus,
} from './orders.types';

/**
 * خيارات داخلية لإتمام الطلب من السلة — لا تأتي من جسم طلب العميل
 * أبداً حتى لا يمرّر العميل خصماً بنفسه؛ وحدة checkout وحدها تحسبها.
 * الإنشاء بمعاملة قاعدة واحدة في المستودع (DB-7: المسار الوحيد).
 */
export interface CreateOrderInternalOptions {
  discountYer?: number;
  couponCode?: string;
  addressSnapshot?: OrderAddressSnapshot;
}

/**
 * جدول الانتقالات الصالحة بين حالات الطلب.
 * الإلغاء ممكن فقط قبل الخروج للتوصيل، والحالتان delivered/cancelled نهائيتان.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending_confirmation: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['out_for_delivery', 'cancelled'],
  out_for_delivery: ['delivered'],
  delivered: [],
  cancelled: [],
};

/**
 * انتقالات يسمح بها للبائع صاحب عناصر الطلب: تأكيد وتجهيز فقط.
 * الخروج للتوصيل والتسليم يقودهما مسار الشحنة (الدفعة 5) حتى لا يُتجاوز
 * تعيين السائق وإثبات التسليم وتحصيل COD.
 */
const SELLER_TRANSITIONS: Readonly<Partial<Record<OrderStatus, readonly OrderStatus[]>>> = {
  pending_confirmation: ['confirmed'],
  confirmed: ['preparing'],
};

function bilingualError(
  status: HttpStatus,
  code: string,
  messageAr: string,
  messageEn: string,
): HttpException {
  return new HttpException({ code, messageAr, messageEn }, status);
}

function badRequest(code: string, messageAr: string, messageEn: string): HttpException {
  return bilingualError(HttpStatus.BAD_REQUEST, code, messageAr, messageEn);
}

export type OrderCancellationHandler = (input: {
  actor: AuthPrincipal;
  order: Order;
}) => Promise<void>;
/** معالج ما بعد إنشاء طلب (معالجة Outbox فورياً لتنبيهات المخزون). */
export type OrderCreatedHandler = (input: { order: Order }) => Promise<void>;

@Injectable()
export class OrdersService {
  private cancellationHandler?: OrderCancellationHandler;
  private createdHandler?: OrderCreatedHandler;

  constructor(
    @Inject(ORDERS_REPOSITORY)
    private readonly repository: OrdersRepository,
    @Inject(REGIONS_REPOSITORY)
    private readonly regions: RegionsRepository,
  ) {}

  /**
   * خدمة التوصيل تسجّل معالج ما بعد الإلغاء دون دورة وحدات: آثار
   * الشحنة/المال/Outbox كُتبت داخل معاملة إلغاء الطلب نفسها،
   * والمعالج يعالج Outbox فورياً فقط.
   */
  setOrderCancellationHandler(handler: OrderCancellationHandler): void {
    this.cancellationHandler = handler;
  }

  setOrderCreatedHandler(handler: OrderCreatedHandler): void {
    this.createdHandler = handler;
  }

  /** يعالج Outbox بعد التزام إنشاء طلب (تنبيهات مخزون الدفعة 21). */
  async notifyOrderCreated(order: Order): Promise<void> {
    if (!this.createdHandler) return;
    await this.createdHandler({ order }).catch(() => undefined);
  }

  private async notifyOrderCancelled(
    actor: AuthPrincipal,
    order: Order,
  ): Promise<void> {
    if (!this.cancellationHandler) return;
    await this.cancellationHandler({ actor, order });
  }

  async createOrder(
    actor: AuthPrincipal,
    input: unknown,
    internal: CreateOrderInternalOptions = {},
  ): Promise<Order> {
    const dto = await this.validateCreateInput(input);
    const discountYer = internal.discountYer ?? 0;
    if (!Number.isInteger(discountYer) || discountYer < 0) {
      throw badRequest('INVALID_DISCOUNT', 'قيمة الخصم غير صالحة', 'Invalid discount');
    }
    // تحقق وحجز مخزون وعدّاد وإنشاء طلب وعناصره وتدقيقه بمعاملة
    // قاعدة واحدة؛ فشل أي جزء يرجع بالكل (لا حجز جزئي ولا بيع زائد).
    const result = await this.repository.createOrderAtomically({
      actor: { userId: actor.userId, role: actor.role },
      customerName: dto.customerName,
      phone: dto.phone,
      governorateCode: dto.governorateCode,
      districtCode: dto.districtCode,
      address: dto.address,
      notes: dto.notes,
      items: dto.items,
      discountYer,
      couponCode: internal.couponCode,
      addressSnapshot: internal.addressSnapshot,
      paymentMethod: dto.paymentMethod,
      transferAccountId: dto.transferAccountId,
      deliveryZoneId: dto.deliveryZoneId,
      neighborhoodId: dto.neighborhoodId,
      loyaltyPointsToRedeem: dto.loyaltyPointsToRedeem,
      walletAmountYer: dto.walletAmountYer,
      deliveryWindow: dto.deliveryWindow,
      nowMs: Date.now(),
    });
    if (result.kind === 'created') {
      await this.notifyOrderCreated(result.order);
      return result.order;
    }
    throwOrderPlacementFailure(result);
  }

  /** عدد طلبات العميل غير الملغاة — أساس أهلية كوبون أول طلب (الدفعة 4). */
  async countActiveOrdersForCustomer(customerId: string): Promise<number> {
    return this.repository.countActiveOrdersForCustomer(customerId);
  }

  /** وصول داخلي بين الوحدات (وحدة التوصيل) — الصلاحيات تُفرض هناك قبل الاستدعاء. */
  async getOrderInternal(id: string): Promise<Order | undefined> {
    return this.repository.findById(id);
  }

  async listOrdersInternal(): Promise<Order[]> {
    return this.repository.findAll({});
  }

  /**
   * مزامنة حالة الطلب من مسار الشحنة فقط: تجهيز→خروج للتوصيل عند الاستلام
   * من البائع، خروج→تسليم عند إثبات التسليم والتحصيل، خروج→تجهيز عند الإعادة.
   */
  async syncStatusFromDelivery(
    actor: AuthPrincipal,
    id: string,
    nextStatus: OrderStatus,
  ): Promise<Order> {
    const allowed: Partial<Record<OrderStatus, OrderStatus[]>> = {
      confirmed: ['out_for_delivery'],
      preparing: ['out_for_delivery'],
      out_for_delivery: ['delivered', 'preparing'],
    };
    const invalid = () =>
      bilingualError(
        HttpStatus.CONFLICT,
        'INVALID_STATUS_TRANSITION',
        'انتقال حالة الطلب من مسار التوصيل غير مسموح',
        'Invalid order status transition from the delivery flow',
      );
    // انتقال شرطي على صف مقفل؛ تعارض متزامن يعيد القراءة والتقييم.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const order = await this.repository.findById(id);
      if (!order) {
        throw bilingualError(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      }
      if (order.status === nextStatus) return order;
      if (!(allowed[order.status] ?? []).includes(nextStatus)) throw invalid();
      const result = await this.repository.transitionAtomically({
        actor: { userId: actor.userId, role: actor.role },
        orderId: id,
        nextStatus,
        allowedFrom: [order.status],
        nowMs: Date.now(),
      });
      if (result.kind === 'ok') {
        if (nextStatus === 'cancelled') {
          await this.notifyOrderCancelled(actor, result.order);
        }
        return result.order;
      }
      if (result.kind === 'not_found') {
        throw bilingualError(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      }
      if (result.kind === 'stock_reference_conflict') {
        throw bilingualError(
          HttpStatus.CONFLICT,
          'STOCK_REFERENCE_CONFLICT',
          'مرجع عملية المخزون متعارض مع عملية سابقة',
          'Stock operation reference conflicts with a previous operation',
        );
      }
      if (result.kind === 'payment_not_approved') {
        throw bilingualError(
          HttpStatus.CONFLICT,
          'PAYMENT_NOT_APPROVED',
          'لا يُجهَّز الطلب قبل اعتماد دفع التحويل اليدوي',
          'Order cannot be prepared before the manual transfer payment is approved',
        );
      }
    }
    throw invalid();
  }

  /** رؤية الطلب: مالكه العميل، أو بائع له عنصر فيه، أو الإدارة. غيرهم كأنه غير موجود. */
  private canView(actor: AuthPrincipal, order: Order): boolean {
    if (actor.role === 'admin') return true;
    if (actor.role === 'customer') return order.customerId === actor.userId;
    if (actor.role === 'seller') {
      return !!actor.sellerId && order.items.some((item) => item.sellerId === actor.sellerId);
    }
    return false;
  }

  /**
   * خصوصية الكوبون (الدفعة 19): البائع يرى أثر الخصم على حصته
   * ومتحمله، ولا يرى رمز أو عنوان كوبون ليس عرضه (خاص بالمنصة
   * أو ببائع آخر) ولا توزيعات بائعين آخرين.
   */
  private maskCouponForSeller(actor: AuthPrincipal, order: Order): Order {
    // خصوصية أبعاد الطرود (171): تشغيل إدارة/سائق/بائع، لا عميل.
    if (actor.role === 'customer') {
      order = { ...order, parcelDimensions: [], parcelSeals: [] };
    }
    // خصوصية محفظة (الدفعة 46): البائع لا يرى مبلغ محفظة العميل
    // ولا لقطتها؛ يرى طريقة وحالة دفع الباقي وإجمالي الطلب فقط.
    if (actor.role === 'seller') {
      order = {
        ...order, walletPaidYer: 0, wallet: undefined,
        amountDueYer: order.totalYer,
        // خصوصية تفضيل إعادة المحاولة (158): البائع لا يراه.
        deliveryRetryPreference: null,
        deliveryRetryNote: null,
        deliveryRetryUpdatedAt: null,
        // خصوصية نقطة اللقاء (162): البائع لا يراها.
        meetingPointNote: null,
        meetingPointUpdatedAt: null,
        // خصوصية جاهزية العميل (164): البائع لا يراها.
        customerReady: false,
        customerReadyAt: null,
        // خصوصية طلب الانتظار (165): البائع لا يراه.
        waitRequestMinutes: null,
        waitRequestNote: null,
        waitRequestUpdatedAt: null,
        // خصوصية تصحيح العنوان (166): البائع لا يرى عدّاده/وقته.
        addressCorrectionCount: 0,
        addressCorrectionUpdatedAt: null,
        addressCorrectionLandmark: null,
        // خصوصية تعليمات المناولة (167): البائع يرى فرعيه وحده.
        handlingInstructions: (order.handlingInstructions ?? [])
          .filter((h) => h.sellerId === actor.sellerId),
        // خصوصية حالة الاستلام (168): البائع يرى الفئة فقط.
        receiptConditionNote: null,
        receiptConditionTaskId: null,
        // خصوصية قناة التواصل (176): البائع لا يراها.
        contactChannelPreference: null,
        contactChannelPreferenceUpdatedAt: null,
        // خصوصية نقد العميل (170): البائع لا يرى مبلغه ولا باقيه.
        codTenderedYer: null,
        codChangeYer: null,
        codAmountDueSnapshotYer: null,
        codChangeRequestedAt: null,
        // خصوصية تأخير/أبعاد (169/171): البائع يرى فرعيه وحده.
        preparationDelays: (order.preparationDelays ?? [])
          .filter((d) => d.sellerId === actor.sellerId),
        parcelDimensions: (order.parcelDimensions ?? [])
          .filter((d) => d.sellerId === actor.sellerId),
        parcelSeals: (order.parcelSeals ?? [])
          .filter((d) => d.sellerId === actor.sellerId),
      };
    }
    if (actor.role !== 'seller' || !order.coupon) return order;
    const own = order.coupon.ownerSellerId === actor.sellerId;
    return {
      ...order,
      couponCode: own ? order.couponCode : undefined,
      coupon: {
        ...order.coupon,
        code: own ? order.coupon.code : '•••',
        titleAr: own ? order.coupon.titleAr : null,
        titleEn: own ? order.coupon.titleEn : null,
        allocations: order.coupon.allocations.filter(
          (a) => a.sellerId === actor.sellerId),
      },
    };
  }

  async getOrder(actor: AuthPrincipal, id: string): Promise<Order> {
    const order = await this.repository.findById(id);
    if (!order || !this.canView(actor, order)) {
      throw bilingualError(
        HttpStatus.NOT_FOUND,
        'ORDER_NOT_FOUND',
        'الطلب غير موجود',
        'Order not found',
      );
    }
    return this.maskCouponForSeller(actor, order);
  }

  async listOrders(actor: AuthPrincipal, filter: { status?: string; phone?: string }): Promise<Order[]> {
    const normalized: ListOrdersFilter = {};
    if (filter.status !== undefined) {
      if (!ORDER_STATUSES.includes(filter.status as OrderStatus)) {
        throw badRequest('INVALID_ORDER_STATUS', 'حالة الطلب غير صالحة', 'Invalid order status');
      }
      normalized.status = filter.status as OrderStatus;
    }
    if (filter.phone !== undefined) {
      const phone = normalizeYemeniPhone(filter.phone);
      if (!phone) {
        throw badRequest('INVALID_PHONE', 'رقم الهاتف غير صالح', 'Invalid phone number');
      }
      normalized.phone = phone;
    }
    // نطاق القائمة حسب الدور: العميل طلباته، البائع طلبات متجره، الإدارة الكل.
    if (actor.role === 'customer') normalized.customerId = actor.userId;
    if (actor.role === 'seller') normalized.sellerId = actor.sellerId ?? '__no_seller__';
    const orders = await this.repository.findAll(normalized);
    return orders.map((o) => this.maskCouponForSeller(actor, o));
  }

  async updateStatus(actor: AuthPrincipal, id: string, nextStatus: unknown): Promise<Order> {
    if (
      typeof nextStatus !== 'string' ||
      !ORDER_STATUSES.includes(nextStatus as OrderStatus)
    ) {
      throw badRequest('INVALID_ORDER_STATUS', 'حالة الطلب غير صالحة', 'Invalid order status');
    }
    return this.transition(actor, id, nextStatus as OrderStatus, true);
  }

  async cancelOrder(actor: AuthPrincipal, id: string): Promise<Order> {
    return this.transition(actor, id, 'cancelled', false);
  }

  /**
   * تقييم انتقال على لقطة طلب: رؤية/صلاحية بائع/جدول انتقالات،
   * بنفس الأخطاء حرفياً. يُعاد بعد تعارض متزامن على الحالة الجديدة
   * فالخاسر يأخذ خطأ الحالة الفعلية كما لو جاء متأخراً بالتتابع.
   */
  private assertTransitionAllowed(
    actor: AuthPrincipal,
    order: Order,
    nextStatus: OrderStatus,
    viaStatusEndpoint: boolean,
  ): void {
    if (!this.canView(actor, order)) {
      throw bilingualError(
        HttpStatus.NOT_FOUND,
        'ORDER_NOT_FOUND',
        'الطلب غير موجود',
        'Order not found',
      );
    }
    if (
      viaStatusEndpoint &&
      (nextStatus === 'out_for_delivery' || nextStatus === 'delivered')
    ) {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'DELIVERY_VIA_SHIPMENT_REQUIRED',
        'الخروج للتوصيل والتسليم يتم عبر مسار الشحنة وتعيين السائق، لا بتغيير حالة الطلب مباشرة',
        'Out-for-delivery and delivered are driven by the shipment flow, not direct order status changes',
      );
    }
    if (viaStatusEndpoint && actor.role === 'seller') {
      const allowedForSeller = SELLER_TRANSITIONS[order.status] ?? [];
      if (!allowedForSeller.includes(nextStatus)) {
        throw bilingualError(
          HttpStatus.FORBIDDEN,
          'FORBIDDEN_TRANSITION',
          'هذا الانتقال ليس من صلاحية البائع',
          'This status transition is not allowed for sellers',
        );
      }
    }
    // لا تأكيد ولا تجهيز قبل اعتماد دفع التحويل اليدوي (يُعاد
    // فرضه على الصف المقفل في المستودع ضد التزامن).
    if (
      order.paymentMethod === 'manual_transfer' &&
      (nextStatus === 'confirmed' || nextStatus === 'preparing') &&
      order.paymentStatus !== 'APPROVED'
    ) {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'PAYMENT_NOT_APPROVED',
        'لا يُؤكَّد الطلب ولا يُجهَّز قبل اعتماد إدارة لدفع التحويل اليدوي',
        'Order cannot be confirmed or prepared before admin approves the manual transfer payment',
      );
    }
    if (!ALLOWED_TRANSITIONS[order.status].includes(nextStatus)) {
      if (nextStatus === 'cancelled') {
        throw bilingualError(
          HttpStatus.CONFLICT,
          'ORDER_CANNOT_BE_CANCELLED',
          'لا يمكن إلغاء الطلب في حالته الحالية',
          'Order cannot be cancelled in its current status',
        );
      }
      throw bilingualError(
        HttpStatus.CONFLICT,
        'INVALID_STATUS_TRANSITION',
        'انتقال حالة الطلب غير مسموح',
        'Invalid order status transition',
      );
    }
  }

  /**
   * انتقال واحد محكوم بجدول الانتقالات: شرطي ذري على صف طلب مقفل،
   * والإلغاء يحرّر المخزون مرة واحدة ولا يحرّر الكوبون أبداً.
   * تعارض متزامن يعيد القراءة والتقييم فالخاسر يأخذ خطأ الحالة الفعلية.
   */
  private async transition(
    actor: AuthPrincipal,
    id: string,
    nextStatus: OrderStatus,
    viaStatusEndpoint: boolean,
  ): Promise<Order> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const order = await this.repository.findById(id);
      if (!order) {
        throw bilingualError(
          HttpStatus.NOT_FOUND,
          'ORDER_NOT_FOUND',
          'الطلب غير موجود',
          'Order not found',
        );
      }
      this.assertTransitionAllowed(actor, order, nextStatus, viaStatusEndpoint);
      const result = await this.repository.transitionAtomically({
        actor: { userId: actor.userId, role: actor.role },
        orderId: id,
        nextStatus,
        allowedFrom: [order.status],
        nowMs: Date.now(),
      });
      if (result.kind === 'ok') {
        if (nextStatus === 'cancelled') {
          await this.notifyOrderCancelled(actor, result.order);
        }
        return result.order;
      }
      if (result.kind === 'not_found') {
        throw bilingualError(
          HttpStatus.NOT_FOUND,
          'ORDER_NOT_FOUND',
          'الطلب غير موجود',
          'Order not found',
        );
      }
      if (result.kind === 'stock_reference_conflict') {
        throw bilingualError(
          HttpStatus.CONFLICT,
          'STOCK_REFERENCE_CONFLICT',
          'مرجع عملية المخزون متعارض مع عملية سابقة',
          'Stock operation reference conflicts with a previous operation',
        );
      }
      if (result.kind === 'payment_not_approved') {
        throw bilingualError(
          HttpStatus.CONFLICT,
          'PAYMENT_NOT_APPROVED',
          'لا يُؤكَّد الطلب ولا يُجهَّز قبل اعتماد إدارة لدفع التحويل اليدوي',
          'Order cannot be confirmed or prepared before admin approves the manual transfer payment',
        );
      }
      // conflict: تغيّرت الحالة بالتزامن — أعد القراءة والتقييم.
    }
    const fresh = await this.repository.findById(id);
    if (fresh) {
      this.assertTransitionAllowed(actor, fresh, nextStatus, viaStatusEndpoint);
    }
    throw bilingualError(
      HttpStatus.CONFLICT,
      'INVALID_STATUS_TRANSITION',
      'انتقال حالة الطلب غير مسموح',
      'Invalid order status transition',
    );
  }

  /** تحقق يدوي كامل من مدخلات الإنشاء — بلا مكتبات تحقق خارجية. */
  private async validateCreateInput(input: unknown): Promise<CreateOrderInput> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw badRequest('INVALID_ORDER', 'بيانات الطلب غير صالحة', 'Invalid order data');
    }
    const dto = input as Record<string, unknown>;

    const customerName = typeof dto.customerName === 'string' ? dto.customerName.trim() : '';
    if (customerName.length < 2 || customerName.length > 100) {
      throw badRequest(
        'INVALID_CUSTOMER_NAME',
        'اسم العميل غير صالح',
        'Invalid customer name',
      );
    }

    const phone = normalizeYemeniPhone(dto.phone);
    if (!phone) {
      throw badRequest(
        'INVALID_PHONE',
        'رقم الهاتف اليمني غير صالح',
        'Invalid Yemeni phone number',
      );
    }

    const governorateCode = dto.governorateCode;
    if (
      typeof governorateCode !== 'string' ||
      !(await this.regions.getGovernorate(governorateCode))
    ) {
      throw badRequest(
        'INVALID_GOVERNORATE',
        'المحافظة غير موجودة',
        'Governorate not found',
      );
    }

    const districtCode = dto.districtCode;
    if (
      typeof districtCode !== 'string' ||
      !districtCode ||
      !(await this.regions.getDistrict(governorateCode, districtCode))
    ) {
      throw badRequest(
        'INVALID_DISTRICT',
        'المديرية غير موجودة أو لا تتبع المحافظة المختارة',
        'District not found or does not belong to the selected governorate',
      );
    }

    const address = typeof dto.address === 'string' ? dto.address.trim() : '';
    if (address.length < 3 || address.length > 500) {
      throw badRequest('INVALID_ADDRESS', 'العنوان غير صالح', 'Invalid address');
    }

    let notes: string | undefined;
    if (dto.notes !== undefined) {
      if (typeof dto.notes !== 'string' || dto.notes.length > 500) {
        throw badRequest('INVALID_NOTES', 'الملاحظات غير صالحة', 'Invalid notes');
      }
      notes = dto.notes.trim() || undefined;
    }

    if (dto.paymentMethod !== 'cod' && dto.paymentMethod !== 'manual_transfer') {
      throw badRequest(
        'UNSUPPORTED_PAYMENT_METHOD',
        'طريقة الدفع غير مدعومة؛ المتاح الدفع عند الاستلام أو التحويل اليدوي بإيصال',
        'Unsupported payment method; use cash on delivery or manual transfer with receipt',
      );
    }
    const transferAccountId =
      dto.transferAccountId === undefined || dto.transferAccountId === null
        ? undefined
        : typeof dto.transferAccountId === 'string' &&
            dto.transferAccountId.trim().length >= 1 &&
            dto.transferAccountId.trim().length <= 100
          ? dto.transferAccountId.trim()
          : (() => {
              throw badRequest(
                'INVALID_TRANSFER_ACCOUNT',
                'حساب التحويل غير صالح',
                'Invalid transfer account',
              );
            })();
    if (dto.paymentMethod === 'cod' && transferAccountId) {
      throw badRequest(
        'INVALID_TRANSFER_ACCOUNT',
        'حساب التحويل لا ينطبق على الدفع عند الاستلام',
        'Transfer account does not apply to cash on delivery',
      );
    }

    const deliveryZoneId =
      dto.deliveryZoneId === undefined || dto.deliveryZoneId === null
        ? undefined
        : typeof dto.deliveryZoneId === 'string' &&
            dto.deliveryZoneId.trim().length >= 1 &&
            dto.deliveryZoneId.trim().length <= 128
          ? dto.deliveryZoneId.trim()
          : (() => {
              throw badRequest(
                'INVALID_DELIVERY_ZONE',
                'منطقة التوصيل غير صالحة',
                'Invalid delivery zone',
              );
            })();

    const neighborhoodId =
      dto.neighborhoodId === undefined || dto.neighborhoodId === null
        ? undefined
        : typeof dto.neighborhoodId === 'string'
            && dto.neighborhoodId.trim().length >= 1
            && dto.neighborhoodId.trim().length <= 128
          ? dto.neighborhoodId.trim()
          : (() => {
              throw badRequest('INVALID_NEIGHBORHOOD',
                'الحي المرجعي غير صالح', 'Invalid neighborhood');
            })();
    if (neighborhoodId) {
      const active = await this.regions.listNeighborhoods(
        governorateCode, districtCode);
      if (!active.some((n) => n.id === neighborhoodId)) {
        throw badRequest('INVALID_NEIGHBORHOOD',
          'الحي غير موجود أو معطل أو لا يتبع المديرية المختارة',
          'Neighborhood not found, inactive, or outside the selected district');
      }
    }

    if (!Array.isArray(dto.items) || dto.items.length === 0) {
      throw badRequest(
        'INVALID_ORDER_ITEMS',
        'يجب أن يحتوي الطلب على منتج واحد على الأقل',
        'Order must contain at least one item',
      );
    }

    // دمج العناصر المكررة (نفس المنتج والمتغير) قبل حجز المخزون
    // حتى يُحجز المجموع مرة واحدة ويُفحص ضد المخزون دفعة واحدة.
    const merged = new Map<string, CreateOrderItemInput>();
    for (const rawItem of dto.items) {
      if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
        throw badRequest('INVALID_ORDER_ITEMS', 'عنصر طلب غير صالح', 'Invalid order item');
      }
      const item = rawItem as Record<string, unknown>;
      const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
      const variantId = typeof item.variantId === 'string' ? item.variantId.trim() : '';
      const quantity = item.quantity;
      if (
        !productId ||
        !variantId ||
        typeof quantity !== 'number' ||
        !Number.isInteger(quantity) ||
        quantity <= 0 ||
        quantity > 10_000
      ) {
        throw badRequest(
          'INVALID_ORDER_ITEMS',
          'عنصر طلب غير صالح: تحقق من المنتج والمتغير والكمية',
          'Invalid order item: check product, variant and quantity',
        );
      }
      const key = `${productId}::${variantId}`;
      const existing = merged.get(key);
      if (existing) existing.quantity += quantity;
      else merged.set(key, { productId, variantId, quantity });
    }

    let loyaltyPointsToRedeem: number | undefined;
    if (dto.loyaltyPointsToRedeem !== undefined
      && dto.loyaltyPointsToRedeem !== null
      && dto.loyaltyPointsToRedeem !== 0) {
      if (!Number.isInteger(dto.loyaltyPointsToRedeem)
        || (dto.loyaltyPointsToRedeem as number) < 0
        || (dto.loyaltyPointsToRedeem as number) > 1_000_000_000) {
        throw badRequest(
          'LOYALTY_POINTS_INVALID',
          'عدد نقاط الولاء المطلوب استبدالها غير صالح',
          'Requested loyalty points to redeem are invalid',
        );
      }
      loyaltyPointsToRedeem = dto.loyaltyPointsToRedeem as number;
    }
    let walletAmountYer: number | undefined;
    if (dto.walletAmountYer !== undefined
      && dto.walletAmountYer !== null
      && dto.walletAmountYer !== 0) {
      if (!Number.isInteger(dto.walletAmountYer)
        || (dto.walletAmountYer as number) < 0
        || (dto.walletAmountYer as number) > 1_000_000_000) {
        throw badRequest(
          'WALLET_AMOUNT_INVALID',
          'مبلغ الدفع من المحفظة غير صالح',
          'Requested wallet amount is invalid',
        );
      }
      walletAmountYer = dto.walletAmountYer as number;
    }
    const deliveryWindow = parseDeliveryWindow(dto.deliveryWindow);
    return {
      customerName,
      phone,
      governorateCode,
      districtCode,
      address,
      notes,
      deliveryWindow,
      items: [...merged.values()],
      paymentMethod: dto.paymentMethod,
      transferAccountId,
      deliveryZoneId,
      neighborhoodId,
      loyaltyPointsToRedeem,
      walletAmountYer,
    };
  }
}

/**
 * ترجمة رفض الإنشاء/الإتمام الذري إلى أخطاء API (الحالة والكود
 * والرسالتان) — عقد ثابت لا يتغير بإزالة الذاكري في DB-7.
 */
export function throwOrderPlacementFailure(
  result: OrderPlacementFailure,
): never {
  switch (result.kind) {
    case 'seller_temporarily_closed': {
      // الدفعة 55: رفض واضح ثنائي اللغة ببيانات آمنة فقط (اسم
      // متجر ونهاية إغلاق ورسالة البائع العامة)، بلا طلب أو حجز.
      const first = result.sellers[0];
      const namesAr = result.sellers.map((s) => s.sellerNameAr).join('، ');
      const namesEn = result.sellers.map((s) => s.sellerNameEn).join(', ');
      throw new HttpException(
        {
          code: 'SELLER_TEMPORARILY_CLOSED',
          messageAr: `المتجر مغلق مؤقتاً (${namesAr}) حتى ${formatClosureMoment(first.endsAt, 'ar')} بتوقيت عدن؛ لم يُنشأ الطلب ولم يُحجز مخزون أو كوبون. حاول بعد عودة المتجر أو احذف عناصره من السلة${first.messageAr ? ` — رسالة المتجر: ${first.messageAr}` : ''}`,
          messageEn: `Store temporarily closed (${namesEn}) until ${formatClosureMoment(first.endsAt, 'en')} Aden time; no order was created and no stock or coupon was reserved. Retry after it reopens or remove its items from your cart${first.messageEn ? ` — store message: ${first.messageEn}` : ''}`,
          closedSellers: result.sellers,
        },
        HttpStatus.CONFLICT,
      );
    }
    case 'product_not_found':
      throw bilingualError(
        HttpStatus.NOT_FOUND,
        'PRODUCT_NOT_FOUND',
        'المنتج غير موجود',
        'Product not found',
      );
    case 'variant_not_found':
      throw bilingualError(
        HttpStatus.NOT_FOUND,
        'VARIANT_NOT_FOUND',
        'متغير المنتج غير موجود',
        'Product variant not found',
      );
    case 'insufficient_stock':
      throw bilingualError(
        HttpStatus.CONFLICT,
        'INSUFFICIENT_STOCK',
        'المخزون غير كافٍ لهذا المنتج',
        'Insufficient stock for this product',
      );
    case 'discount_exceeds_subtotal':
      throw badRequest(
        'DISCOUNT_EXCEEDS_SUBTOTAL',
        'الخصم أكبر من مجموع المنتجات',
        'Discount exceeds the items subtotal',
      );
    case 'catalog_price_invalid':
      throw bilingualError(
        HttpStatus.INTERNAL_SERVER_ERROR,
        'CATALOG_PRICE_INVALID',
        'سعر المنتج غير صالح',
        'Invalid product price',
      );
    case 'address_not_found':
      throw bilingualError(
        HttpStatus.NOT_FOUND,
        'ADDRESS_NOT_FOUND',
        'العنوان غير موجود',
        'Address not found',
      );
    case 'empty_cart':
      throw badRequest('EMPTY_CART', 'سلتك فارغة', 'Your cart is empty');
    case 'cart_changed':
      throw bilingualError(
        HttpStatus.CONFLICT,
        'CHECKOUT_CART_CHANGED',
        'تغيّرت بعض عناصر السلة (نفاد أو إخفاء) — راجع سلتك ثم أعد المحاولة',
        'Some cart items changed (out of stock or unavailable) — review your cart and retry',
      );
    case 'idempotency_fingerprint_conflict':
      throw bilingualError(
        HttpStatus.CONFLICT,
        'IDEMPOTENCY_KEY_REUSED',
        'مفتاح عدم التكرار مستخدم لطلب مختلف',
        'Idempotency-Key was already used for a different request',
      );
    case 'delivery_fee_rule_missing':
      throw bilingualError(
        HttpStatus.CONFLICT,
        'DELIVERY_FEE_RULE_MISSING',
        'لا توجد قاعدة رسم توصيل نشطة لمنطقتك حالياً؛ لم يُنشأ الطلب ولم يُحجز مخزون. حاول لاحقاً أو تواصل مع الإدارة',
        'No active delivery fee rule covers your area; the order was not created and no stock was reserved. Try later or contact support',
      );
    case 'consent_required':
      throw new HttpException(
        {
          code: 'CONSENT_REQUIRED',
          messageAr: 'وافق على إصدار الشروط والخصوصية الحالي قبل إتمام الطلب',
          messageEn: 'Consent to the current terms and privacy versions before placing the order',
          missingConsents: result.missing,
        },
        HttpStatus.CONFLICT,
      );
    case 'transfer_account_unavailable':
      throw bilingualError(
        HttpStatus.CONFLICT,
        'TRANSFER_ACCOUNT_UNAVAILABLE',
        'لا حساب تحويل يدوي نشط متاح حالياً؛ اختر الدفع عند الاستلام أو حاول لاحقاً',
        'No active manual transfer account is available; choose cash on delivery or try later',
      );
    case 'idempotency_in_progress':
      throw bilingualError(
        HttpStatus.CONFLICT,
        'IDEMPOTENCY_IN_PROGRESS',
        'إتمام بنفس مفتاح عدم التكرار ما يزال جارياً — أعد المحاولة بعد قليل بالمفتاح نفسه',
        'A checkout with the same Idempotency-Key is still in progress — retry shortly with the same key',
      );
    case 'loyalty_rejected':
      throw bilingualError(
        result.status as HttpStatus,
        result.code,
        result.messageAr,
        result.messageEn,
      );
    case 'wallet_rejected':
      throw bilingualError(
        result.status as HttpStatus,
        result.code,
        result.messageAr,
        result.messageEn,
      );
    case 'coupon_rejected': {
      const message = couponRejectMessage(result.reasonCode, {
        minSubtotalYer: result.minSubtotalYer,
        eligibleSubtotalYer: result.subtotalYer,
      });
      throw new HttpException(
        { code: message.code, messageAr: message.messageAr, messageEn: message.messageEn },
        message.status,
      );
    }
  }
}
