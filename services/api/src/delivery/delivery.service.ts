import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { AuthService } from '../auth/auth.service';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { normalizeYemeniPhone } from '../common/phone';
import { PrismaService } from '../database/prisma.service';
import {
  deliveryAdminRecipients, recordAssignmentBlocked,
} from '../driver-availability/availability-notifications';
import { OrdersService } from '../orders/orders.service';
import { ORDER_STATUSES, Order, OrderStatus } from '../orders/orders.types';
import {
  REGIONS_REPOSITORY,
  RegionsRepository,
} from '../regions/regions.repository';
import { DELIVERY_PROVIDER, DeliveryProvider } from './delivery.adapter';
import {
  DELIVERY_REPOSITORY,
  DeliveryCommitInput,
  DeliveryCommitResult,
  DeliveryRepository,
  NotificationDraft,
} from './delivery.repository';
import {
  CodCollection,
  CodOutcome,
  CodSettlement,
  FinancialLedgerEntry,
  SHIPMENT_STATUSES,
  Shipment,
  ShipmentAuditEntry,
  ShipmentStatus,
} from './delivery.types';

/**
 * جدول انتقالات الشحنة الصريح (DB-6): لا انتقال خارج هذه الخريطة.
 * التسليم ليس انتقالاً مباشراً بل نقطة إثبات OTP/تأكيد إدارة،
 * والإلغاء يقوده إلغاء الطلب قبل الاستلام فقط.
 */
export const SHIPMENT_TRANSITIONS: Readonly<
  Record<ShipmentStatus, readonly ShipmentStatus[]>
> = {
  assigned: ['picked_up'],
  picked_up: ['on_the_way'],
  on_the_way: ['arrived', 'delivery_failed'],
  arrived: ['delivery_failed'],
  delivery_failed: ['on_the_way', 'returned'],
  delivered: [],
  returned: [],
  cancelled: [],
};

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}
function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}
function requiredReason(value: unknown, code = 'REASON_REQUIRED'): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < 3 || reason.length > 500) {
    throw bad(code, 'السبب مطلوب ويجب أن يكون واضحاً', 'A clear reason is required');
  }
  return reason;
}
function optionalText(value: unknown, max = 500): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max) {
    throw bad('INVALID_TEXT', 'نص غير صالح', 'Invalid text');
  }
  return value.trim() || undefined;
}
function proofKey(value: unknown): string | undefined {
  const key = optionalText(value, 200);
  if (key && !/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(key)) {
    throw bad('INVALID_PROOF_KEY', 'مفتاح إثبات التسليم غير صالح', 'Invalid proof storage key');
  }
  return key;
}
function idempotencyKey(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(value.trim())
  ) {
    throw bad(
      'INVALID_IDEMPOTENCY_KEY',
      'مفتاح عدم التكرار غير صالح',
      'Invalid idempotency key',
    );
  }
  return value.trim();
}
function parsePagination(query: { page?: string; pageSize?: string }) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw bad('INVALID_PAGINATION', 'تصفح الصفحات غير صالح', 'Invalid pagination');
  }
  return { page, pageSize };
}
function paginate<T>(items: T[], page: number, pageSize: number) {
  const total = items.length;
  return {
    data: items.slice((page - 1) * pageSize, page * pageSize),
    meta: { count: Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize)), total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}
function adenDay(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aden', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

@Injectable()
export class DeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryService.name);
  private outboxTimer?: NodeJS.Timeout;
  private readonly workerId = `delivery-outbox-${randomUUID()}`;

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly auth: AuthService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly repository: DeliveryRepository,
    @Inject(DELIVERY_PROVIDER) private readonly provider: DeliveryProvider,
    @Inject(REGIONS_REPOSITORY)
    private readonly regions: RegionsRepository,
  ) {
    this.orders.setOrderCancellationHandler(async () => {
      await this.handleOrderCancelled();
    });
    this.orders.setOrderCreatedHandler(async () => {
      await this.processOutboxInline();
    });
  }

  /**
   * عامل Outbox: يعالج المتراكم عند بدء الخادم ثم دورياً، فلا يضيع
   * إشعار كُتب في معاملة عملية ثم توقف الخادم قبل معالجته.
   */
  async onModuleInit(): Promise<void> {
    if (process.env.OUTBOX_WORKER_ENABLED === 'false') return;
    await this.processOutboxNow().catch((error: unknown) => {
      this.logger.warn(
        `Outbox startup processing deferred: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    });
    const intervalMs = Number(process.env.OUTBOX_WORKER_INTERVAL_MS ?? 5000);
    if (Number.isFinite(intervalMs) && intervalMs > 0) {
      this.outboxTimer = setInterval(() => {
        void this.processOutboxNow().catch((error: unknown) => {
          this.logger.warn(
            `Outbox processing deferred: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        });
      }, intervalMs);
      this.outboxTimer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.outboxTimer) clearInterval(this.outboxTimer);
  }

  async processOutboxNow(limit = 50) {
    return this.repository.processOutbox({
      limit,
      workerId: this.workerId,
      nowMs: Date.now(),
    });
  }

  private async processOutboxInline(): Promise<void> {
    if (process.env.OUTBOX_INLINE_PROCESSING === 'false') return;
    await this.processOutboxNow().catch((error: unknown) => {
      // العملية ملتزمة وأحداثها محفوظة؛ العامل الدوري/إعادة التشغيل
      // سيعالجها بلا تكرار، فلا نفشل عملية نجحت في قاعدة البيانات.
      this.logger.warn(
        `Outbox inline processing deferred: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    });
  }

  private async commit(
    input: DeliveryCommitInput,
  ): Promise<DeliveryCommitResult> {
    const result = await this.repository.commit(input);
    if (result.kind === 'ok') await this.processOutboxInline();
    return result;
  }

  private isRetryable(result: DeliveryCommitResult): boolean {
    return result.kind === 'version_conflict' || result.kind === 'money_conflict';
  }

  private throwCommitFailure(result: DeliveryCommitResult): never {
    switch (result.kind) {
      case 'active_shipment_exists':
        throw conflict('ACTIVE_SHIPMENT_EXISTS', 'لهذا الطلب شحنة نشطة بالفعل', 'This order already has an active shipment');
      case 'order_not_found':
        throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
      case 'order_not_ready':
        throw conflict('ORDER_NOT_READY_FOR_DELIVERY', 'لا يُعيَّن سائق إلا لطلب مؤكد أو قيد التجهيز', 'Driver can only be assigned to a confirmed or preparing order');
      case 'invalid_driver':
        throw bad('INVALID_DRIVER', 'المستخدم المختار ليس سائقاً', 'Selected user is not a driver');
      case 'driver_unavailable':
        throw conflict('DRIVER_UNAVAILABLE', 'السائق أعلن عدم إتاحته حالياً؛ اختر سائقاً آخر', 'Driver declared unavailable; choose another driver');
      case 'shipment_not_found':
        throw notFound('SHIPMENT_NOT_FOUND', 'الشحنة غير موجودة', 'Shipment not found');
      case 'idempotency_conflict':
        throw conflict('IDEMPOTENCY_KEY_REUSED', 'مفتاح عدم التكرار مستخدم لعملية مختلفة', 'Idempotency key was used for a different operation');
      case 'order_sync_conflict':
        throw conflict('INVALID_STATUS_TRANSITION', 'انتقال حالة الطلب من مسار التوصيل غير مسموح', 'Invalid order status transition from the delivery flow');
      default:
        throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
    }
  }

  private audit(
    shipment: Shipment,
    actor: AuthPrincipal,
    action: string,
    from: ShipmentStatus | null,
    to: ShipmentStatus,
    reason?: string,
  ): ShipmentAuditEntry {
    const now = new Date().toISOString();
    const entry: ShipmentAuditEntry = {
      action,
      actorUserId: actor.userId,
      actorRole: actor.role,
      fromStatus: from,
      toStatus: to,
      ...(reason ? { reason } : {}),
      at: now,
    };
    shipment.auditLog.push(entry);
    shipment.updatedAt = now;
    return entry;
  }

  private draft(
    operationId: string,
    userId: string,
    role: string,
    type: string,
    titleAr: string,
    titleEn: string,
    order: Order,
    shipment: Shipment,
  ): NotificationDraft {
    return {
      id: randomUUID(),
      userId,
      role,
      type,
      titleAr,
      titleEn,
      orderId: order.id,
      orderNumber: order.orderNumber,
      shipmentId: shipment.id,
      channel: 'in_app',
      fcmStatus: 'not_configured',
      dedupeKey: `outbox:${operationId}:${userId}:${type}`,
      createdAt: new Date().toISOString(),
    };
  }

  private async adminDrafts(
    operationId: string,
    type: string,
    ar: string,
    en: string,
    order: Order,
    shipment: Shipment,
  ): Promise<NotificationDraft[]> {
    const admins = await this.auth.listUsersByRoleInternal('admin');
    return admins.map((admin) =>
      this.draft(operationId, admin.id, 'admin', type, ar, en, order, shipment),
    );
  }

  private async sellerDrafts(
    operationId: string,
    order: Order,
    type: string,
    ar: string,
    en: string,
    shipment: Shipment,
  ): Promise<NotificationDraft[]> {
    const sellerIds = [...new Set(order.items.map((i) => i.sellerId).filter(Boolean))] as string[];
    const sellers = await this.auth.listUsersByRoleInternal('seller');
    return sellers
      .filter((u) => u.sellerId && sellerIds.includes(u.sellerId))
      .map((seller) =>
        this.draft(operationId, seller.id, 'seller', type, ar, en, order, shipment),
      );
  }


  /**
   * ما بعد إلغاء الطلب: الشحنة الملغاة والردّ/العكس المالي وأحداث
   * Outbox كُتبت داخل معاملة إلغاء الطلب نفسها في القاعدة، فهنا
   * معالجة Outbox فورية فقط (والعامل الدوري/إعادة التشغيل ضمانها).
   */
  private async handleOrderCancelled(): Promise<void> {
    await this.processOutboxInline();
  }

  private assertOrderNotCancelled(order: Order): void {
    if (order.status === 'cancelled') {
      throw conflict('ORDER_CANCELLED', 'هذا الطلب ملغي', 'This order is cancelled');
    }
  }

  // ---------- قوائم الطلبات للإدارة والبائع ----------
  async listAdminOrders(query: Record<string, string | undefined>) {
    const orders = await this.filterOrders(query, true);
    const { page, pageSize } = parsePagination(query);
    const views = [];
    for (const order of orders) views.push(await this.adminOrderView(order));
    return paginate(views, page, pageSize);
  }

  async listSellerOrders(actor: AuthPrincipal, query: Record<string, string | undefined>) {
    if (!actor.sellerId) throw bilingualError(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'ليست لديك صلاحية', 'Forbidden');
    const orders = (await this.filterOrders(query, false)).filter((o) =>
      o.items.some((i) => i.sellerId === actor.sellerId),
    );
    const { page, pageSize } = parsePagination(query);
    const views = [];
    for (const order of orders) views.push(await this.sellerOrderView(order, actor.sellerId));
    return paginate(views, page, pageSize);
  }

  private async filterOrders(query: Record<string, string | undefined>, allowPhoneSearch: boolean): Promise<Order[]> {
    let orders = await this.orders.listOrdersInternal();
    if (query.status !== undefined) {
      if (!ORDER_STATUSES.includes(query.status as OrderStatus)) {
        throw bad('INVALID_ORDER_STATUS', 'حالة الطلب غير صالحة', 'Invalid order status');
      }
      orders = orders.filter((o) => o.status === query.status);
    }
    if (query.governorate !== undefined) {
      if (!(await this.regions.getGovernorate(query.governorate))) {
        throw bad('INVALID_GOVERNORATE', 'المحافظة غير موجودة', 'Governorate not found');
      }
      orders = orders.filter((o) => o.governorateCode === query.governorate);
    }
    if (query.q !== undefined && query.q.trim()) {
      const q = query.q.trim().toLowerCase();
      const phone = allowPhoneSearch ? normalizeYemeniPhone(query.q.trim()) : undefined;
      const digits = query.q.replace(/\D/g, '');
      orders = orders.filter(
        (o) =>
          o.orderNumber.toLowerCase().includes(q) ||
          (allowPhoneSearch && ((phone && o.phone === phone) || (digits.length >= 7 && o.phone.replace(/\D/g, '').includes(digits)))),
      );
    }
    return orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async latestShipment(orderId: string): Promise<Shipment | undefined> {
    const shipments = await this.repository.findShipmentsByOrderId(orderId);
    return shipments[shipments.length - 1];
  }
  private isActive(s: Shipment): boolean {
    return (
      s.assignmentStatus !== 'rejected' &&
      s.assignmentStatus !== 'cancelled' &&
      s.status !== 'delivered' &&
      s.status !== 'returned' &&
      s.status !== 'cancelled'
    );
  }

  private shipmentSummary(s?: Shipment) {
    if (!s) return null;
    return {
      id: s.id, status: s.status, assignmentStatus: s.assignmentStatus,
      driverUserId: s.driverUserId, providerCode: s.providerCode, isDemoProvider: s.isDemoProvider,
      codDueYer: s.codDueYer, codCollectedYer: s.codCollectedYer,
      codOutstandingYer: Math.max(0, s.codDueYer - s.codCollectedYer),
      codSettledYer: s.codSettledYer,
      codSettlementStatus: s.codSettlementStatus, statusTimestamps: s.statusTimestamps,
      driverRating: s.driverRating ?? null,
      driverRatingTags: s.driverRatingTags ?? [],
      driverRatingAt: s.driverRatingAt ?? null,
    };
  }

  private async adminOrderView(order: Order) {
    const shipment = await this.latestShipment(order.id);
    return { ...order, shipment: this.shipmentSummary(shipment) };
  }
  // order.paymentMethod/paymentStatus في العرض: حالة دفع فقط،
  // بلا إيصال أو بيانات حساب أو عميل للبائع.

  private async sellerOrderView(order: Order, sellerId: string) {
    const items = order.items.filter((i) => i.sellerId === sellerId);
    const shipment = await this.latestShipment(order.id);
    return {
      id: order.id, orderNumber: order.orderNumber, status: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus ?? null,
      governorateCode: order.governorateCode, districtCode: order.districtCode,
      items, sellerSubtotalYer: items.reduce((sum, i) => sum + i.lineTotalYer, 0),
      // لقطة رسم توصيل الطلب وسياسة تحمّله ذات الصلة بالبائع فقط
      // (الدفعة 15)؛ الرسم مكوّن طلب لا يدخل إجمالي البائع/عمولته.
      deliveryFee: order.deliveryFee
        ? {
            chargedFeeYer: order.deliveryFee.chargedFeeYer,
            baseFeeYer: order.deliveryFee.baseFeeYer,
            freeThresholdYer: order.deliveryFee.freeThresholdYer,
            isFree: order.deliveryFee.isFree,
            scope: order.deliveryFee.scope,
            isDemo: order.deliveryFee.isDemo,
            returnFeeBearerSellerFault:
              order.deliveryFee.returnPolicy.sellerFaultBearer,
            noteAr: 'رسم التوصيل مكوّن على مستوى الطلب لا يُوزع على إجمالي منتجاتك أو عمولتك؛ عند إرجاع بخطأ بائع يتحمله من تعيّنه لقطة سياسة الطلب',
          }
        : null,
      // نافذة توصيل العميل المفضلة (الدفعة 72): تفضيل لا وعد.
      deliveryWindow: order.deliveryWindow ?? null,
      currency: order.currency, createdAt: order.createdAt, updatedAt: order.updatedAt,
      shipmentStatus: shipment?.status ?? null,
    };
  }

  // ---------- تعيين السائق ----------
  async listDrivers() {
    const drivers = await this.auth.listUsersByRoleInternal('driver');
    const shipments = await this.repository.listShipments();
    return drivers.map((d) => ({
      id: d.id, nameAr: d.nameAr, phone: d.phone, isDemo: d.isDemo,
      activeTasks: shipments.filter((s) => s.driverUserId === d.id && this.isActive(s)).length,
    }));
  }

  async assignDriver(actor: AuthPrincipal, orderId: string, input: unknown) {
    const dto = asObject(input);
    const driverUserId = typeof dto.driverUserId === 'string' ? dto.driverUserId.trim() : '';
    const order = await this.orders.getOrderInternal(orderId);
    if (!order) throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
    if (order.status !== 'confirmed' && order.status !== 'preparing') {
      throw conflict('ORDER_NOT_READY_FOR_DELIVERY', 'لا يُعيَّن سائق إلا لطلب مؤكد أو قيد التجهيز', 'Driver can only be assigned to a confirmed or preparing order');
    }
    if (
      order.paymentMethod === 'manual_transfer' &&
      order.paymentStatus !== 'APPROVED'
    ) {
      throw conflict('PAYMENT_NOT_APPROVED', 'لا يُعيَّن سائق قبل اعتماد دفع التحويل اليدوي', 'Driver cannot be assigned before the manual transfer payment is approved');
    }
    const driver = driverUserId ? await this.auth.findUserByIdInternal(driverUserId) : undefined;
    if (!driver || driver.role !== 'driver') {
      throw bad('INVALID_DRIVER', 'المستخدم المختار ليس سائقاً', 'Selected user is not a driver');
    }
    const existing = await this.repository.findShipmentsByOrderId(orderId);
    if (existing.some((s) => this.isActive(s))) {
      throw conflict('ACTIVE_SHIPMENT_EXISTS', 'لهذا الطلب شحنة نشطة بالفعل', 'This order already has an active shipment');
    }
    const ref = await this.provider.createShipment({
      orderId: order.id, orderNumber: order.orderNumber,
      governorateCode: order.governorateCode, districtCode: order.districtCode,
      // مستحق COD هو باقي ما بعد المحفظة فقط (الدفعة 46).
      codDueYer: order.paymentMethod === 'manual_transfer'
        ? 0 : order.amountDueYer,
    });
    const operationId = randomUUID();
    const now = new Date().toISOString();
    const otp = String(randomInt(100000, 1000000));
    const shipment: Shipment = {
      id: randomUUID(), orderId: order.id, orderNumber: order.orderNumber,
      providerCode: ref.providerCode, providerRef: ref.providerRef, isDemoProvider: ref.isDemoProvider,
      driverUserId: driver.id, assignmentStatus: 'pending',
      assignmentNote: optionalText(dto.note), status: ref.initialStatus,
      statusTimestamps: { assigned: now },
      deliveryOtpHash: this.hashOtp(otp), deliveryOtpPlainForCustomer: otp,
      deliveryOtpAttempts: 0, deliveryOtpMaxAttempts: 5,
      codDueYer: order.paymentMethod === 'manual_transfer'
        ? 0 : order.amountDueYer,
      codCollectedYer: 0, codSettledYer: 0,
      codSettlementStatus:
        order.paymentMethod === 'manual_transfer' || order.amountDueYer === 0
          ? 'not_applicable' : 'pending',
      currency: 'YER', version: 0,
      auditLog: [{ action: 'assigned', actorUserId: actor.userId, actorRole: actor.role, fromStatus: null, toStatus: 'assigned', at: now }],
      createdAt: now, updatedAt: now,
    };
    const result = await this.commit({
      operationId,
      expectedVersion: null,
      shipment,
      auditEntries: shipment.auditLog,
      notifications: [
        this.draft(operationId, driver.id, 'driver', 'shipment_assigned', 'مهمة توصيل جديدة', 'New delivery task', order, shipment),
        this.draft(operationId, order.customerId, 'customer', 'driver_assigned', 'تم تعيين مندوب توصيل لطلبك', 'A delivery driver was assigned to your order', order, shipment),
      ],
    });
    if (result.kind === 'driver_unavailable') {
      // الدفعة 73: إشعار السائق بمنع التعيين يُسجَّل بعد
      // تراجع معاملة التعيين وبعدم تكرار لكل طلب/إصدار
      // إتاحة؛ فشله لا يحجب رفض 409 الصريح.
      await recordAssignmentBlocked(this.prisma, {
        driverUserId: driver.id,
        contextType: 'shipment_assignment',
        contextId: order.id,
      }).catch((error: unknown) => {
        this.logger.warn(
          `assignment-blocked notice deferred: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
      // لا تصريف فوري هنا: معالج Outbox المتزامن مع محاولات
      // تعيين متوازية قد يدخل دورة قفل (مطالبة حدث وإدراج
      // إشعار FK لسائق مقفل بمعاملة تعيين)؛ العامل الدوري
      // يسلّم الإشعار المحفوظ خلال ثوانٍ بلا تكرار.
    }
    if (result.kind !== 'ok') this.throwCommitFailure(result);
    return this.adminShipmentView(result.shipment, result.order);
  }

  async listDriverShipments(actor: AuthPrincipal, query: Record<string, string | undefined>) {
    let shipments = await this.repository.findShipmentsByDriver(actor.userId);
    if (query.status !== undefined) {
      if (!SHIPMENT_STATUSES.includes(query.status as ShipmentStatus)) {
        throw bad('INVALID_SHIPMENT_STATUS', 'حالة الشحنة غير صالحة', 'Invalid shipment status');
      }
      shipments = shipments.filter((s) => s.status === query.status);
    }
    const { page, pageSize } = parsePagination(query);
    const views = [];
    for (const s of shipments) {
      const order = await this.orders.getOrderInternal(s.orderId);
      if (order) views.push(this.driverShipmentView(s, order));
    }
    return paginate(views, page, pageSize);
  }

  private async ownShipment(actor: AuthPrincipal, id: string): Promise<{ shipment: Shipment; order: Order }> {
    const shipment = await this.repository.findShipmentById(id);
    if (!shipment || shipment.driverUserId !== actor.userId) {
      throw notFound('SHIPMENT_NOT_FOUND', 'الشحنة غير موجودة', 'Shipment not found');
    }
    const order = await this.orders.getOrderInternal(shipment.orderId);
    if (!order) throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
    return { shipment, order };
  }

  private async anyShipment(id: string): Promise<{ shipment: Shipment; order: Order }> {
    const shipment = await this.repository.findShipmentById(id);
    if (!shipment) throw notFound('SHIPMENT_NOT_FOUND', 'الشحنة غير موجودة', 'Shipment not found');
    const order = await this.orders.getOrderInternal(shipment.orderId);
    if (!order) throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
    return { shipment, order };
  }

  async getDriverShipment(actor: AuthPrincipal, id: string) {
    const { shipment, order } = await this.ownShipment(actor, id);
    return this.driverShipmentView(shipment, order);
  }

  async acceptAssignment(actor: AuthPrincipal, id: string) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { shipment, order } = await this.ownShipment(actor, id);
      this.assertOrderNotCancelled(order);
      if (shipment.assignmentStatus !== 'pending' || shipment.status !== 'assigned') {
        throw conflict('ASSIGNMENT_NOT_PENDING', 'هذا التعيين ليس بانتظار القبول', 'Assignment is not pending');
      }
      const operationId = randomUUID();
      const expectedVersion = shipment.version;
      shipment.assignmentStatus = 'accepted';
      const entry = this.audit(shipment, actor, 'assignment_accepted', shipment.status, shipment.status);
      const result = await this.commit({
        operationId,
        expectedVersion,
        shipment,
        auditEntries: [entry],
        notifications: await this.adminDrafts(operationId, 'assignment_accepted', 'قبل السائق مهمة التوصيل', 'Driver accepted the delivery task', order, shipment),
      });
      if (result.kind === 'ok') return this.driverShipmentView(result.shipment, result.order);
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }

  async rejectAssignment(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input ?? {});
    const reason = requiredReason(dto.reason);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { shipment, order } = await this.ownShipment(actor, id);
      this.assertOrderNotCancelled(order);
      if (shipment.assignmentStatus !== 'pending' || shipment.status !== 'assigned') {
        throw conflict('ASSIGNMENT_NOT_PENDING', 'هذا التعيين ليس بانتظار القبول أو الرفض', 'Assignment is not pending');
      }
      const operationId = randomUUID();
      const expectedVersion = shipment.version;
      shipment.assignmentStatus = 'rejected';
      shipment.rejectionReason = reason;
      const entry = this.audit(shipment, actor, 'assignment_rejected', shipment.status, shipment.status, reason);
      const result = await this.commit({
        operationId,
        expectedVersion,
        shipment,
        auditEntries: [entry],
        notifications: await this.adminDrafts(operationId, 'assignment_rejected', 'رفض السائق مهمة التوصيل، يلزم تعيين بديل', 'Driver rejected the task; reassign needed', order, shipment),
      });
      if (result.kind === 'ok') return this.driverShipmentView(result.shipment, result.order);
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }

  // ---------- انتقالات الشحنة ----------
  async transitionShipment(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    const next = dto.status;
    if (typeof next !== 'string' || !SHIPMENT_STATUSES.includes(next as ShipmentStatus)) {
      throw bad('INVALID_SHIPMENT_STATUS', 'حالة الشحنة غير صالحة', 'Invalid shipment status');
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { shipment, order } = await this.ownShipment(actor, id);
      this.assertOrderNotCancelled(order);
      if (shipment.assignmentStatus !== 'accepted') {
        throw conflict('ASSIGNMENT_NOT_ACCEPTED', 'اقبل التعيين أولاً قبل أي انتقال', 'Accept the assignment first');
      }
      if (next === 'delivered') {
        throw conflict('DELIVERY_PROOF_REQUIRED', 'التسليم يتم بنقطة إثبات التسليم مع رمز العميل، لا بانتقال مباشر', 'Delivery requires the proof endpoint with the customer code');
      }
      const allowed = SHIPMENT_TRANSITIONS[shipment.status] ?? [];
      if (!allowed.includes(next as ShipmentStatus)) {
        throw conflict('INVALID_SHIPMENT_TRANSITION', 'انتقال حالة الشحنة غير مسموح', 'Invalid shipment status transition');
      }
      const reason = next === 'delivery_failed' || next === 'returned' ? requiredReason(dto.reason) : optionalText(dto.reason);
      const photo = proofKey(dto.proofPhotoKey);
      const signature = proofKey(dto.signatureKey);
      const operationId = randomUUID();
      const expectedVersion = shipment.version;
      if (photo) shipment.proofPhotoKey = photo;
      if (signature) shipment.signatureKey = signature;
      if (photo || signature) shipment.proofIsDemo = true;
      if (next === 'delivery_failed') shipment.failureReason = reason;
      const from = shipment.status;
      shipment.status = next as ShipmentStatus;
      shipment.statusTimestamps[shipment.status] = new Date().toISOString();
      const entry = this.audit(shipment, actor, 'status_changed', from, shipment.status, reason);
      const titles: Partial<Record<ShipmentStatus, [string, string]>> = {
        picked_up: ['استلم المندوب طلبك وخرج للتوصيل', 'Driver picked up your order'],
        on_the_way: ['طلبك في الطريق إليك', 'Your order is on the way'],
        arrived: ['وصل المندوب، جهّز رمز التسليم والمبلغ', 'Driver arrived; prepare the delivery code and payment'],
        delivery_failed: ['تعذر تسليم طلبك، سنعيد المحاولة أو نتواصل معك', 'Delivery could not be completed'],
        returned: ['أُعيد طلبك إلى البائع', 'Your order was returned to the seller'],
      };
      const notifications: NotificationDraft[] = [];
      const title = titles[shipment.status];
      if (title) {
        notifications.push(this.draft(operationId, order.customerId, 'customer', `shipment_${shipment.status}`, title[0], title[1], order, shipment));
      }
      if (next === 'delivery_failed' || next === 'returned') {
        notifications.push(...await this.adminDrafts(operationId, `shipment_${next}`, next === 'returned' ? 'أُعيدت شحنة إلى البائع' : 'تعذر تسليم شحنة', 'Shipment needs attention', order, shipment));
      }
      const result = await this.commit({
        operationId,
        expectedVersion,
        shipment,
        auditEntries: [entry],
        notifications,
        orderSync:
          next === 'picked_up'
            ? { orderId: order.id, nextStatus: 'out_for_delivery', allowedFrom: ['confirmed', 'preparing'], actor: { userId: actor.userId, role: actor.role }, at: entry.at }
            : next === 'returned'
              ? { orderId: order.id, nextStatus: 'preparing', allowedFrom: ['out_for_delivery'], actor: { userId: actor.userId, role: actor.role }, at: entry.at }
              : undefined,
      });
      if (result.kind === 'ok') return this.driverShipmentView(result.shipment, result.order);
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }



  /**
   * الدفعة 161: تأكيد استلام السائق الطرود بعددها.
   * فحص الكود: تسليم البائع الطرود بعددها (159)
   * وانتقال picked_up قائمان، لكن تأكيد السائق
   * عدد ما استلمه فعلاً ومقارنته بمجموع تسليمات
   * البائعين لم يكن موجوداً. سائق الشحنة المعيّنة
   * المقبولة وحده (غيره/الغائب 404 موحد)، جسم
   * صارم {parcelCount} من 1 إلى 10000، قبل
   * الاستلام وبعد تسليم كل فرعيات الطلب طرودها.
   * اختلاف العدد عن المجموع ينشئ مهمة تشغيل
   * delivery عالية الأولوية وتدقيقي مهمة وشحنة
   * وإشعار Outbox داخلي لإدارة delivery:read
   * داخل معاملة واحدة بقفل صف الشحنة؛ المطابقة
   * تدقيق وإشعار بلا مهمة. لا تغيير حالة شحنة
   * أو طلب أو مخزون أو مال، والاستلام picked_up
   * يبقى خطوة السائق. إعادة بعدد مطابق
   * alreadyReceived بلا أثر ثانٍ ولو بعد
   * الاستلام؛ عدد مختلف بعدها 409.
   */
  async confirmParcelReceipt(
    actor: AuthPrincipal, id: string, input: unknown,
  ) {
    const dto = asObject(input);
    for (const key of Object.keys(dto)) {
      if (key !== 'parcelCount') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.parcelCount !== 'number'
      || !Number.isInteger(dto.parcelCount)
      || dto.parcelCount < 1 || dto.parcelCount > 10000) {
      throw bad('INVALID_PARCEL_COUNT',
        'عدد الطرود المستلمة صحيح من 1 إلى 10000',
        'Received parcel count must be an integer from 1 to 10000');
    }
    const parcelCount = dto.parcelCount;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; order_id: string; order_number: string;
        driver_user_id: string; assignment_status: string;
        status: string; is_demo_provider: boolean;
        parcel_received_at: Date | null;
        parcel_received_count: number | null;
        parcel_expected_count: number | null;
      }[]>`SELECT "id", "order_id", "order_number",
              "driver_user_id", "assignment_status",
              "status", "is_demo_provider",
              "parcel_received_at", "parcel_received_count",
              "parcel_expected_count"
            FROM "shipments"
            WHERE "id" = ${id}
              AND "driver_user_id" = ${actor.userId}
            FOR UPDATE`;
      const shipment = rows[0];
      if (!shipment) {
        throw notFound('SHIPMENT_NOT_FOUND',
          'الشحنة غير موجودة', 'Shipment not found');
      }
      if (shipment.parcel_received_at) {
        if (shipment.parcel_received_count !== parcelCount) {
          throw conflict('PARCEL_ALREADY_RECEIVED',
            'الطرود مؤكد استلامها أصلاً بعدد مختلف',
            'Parcels already confirmed received with a different count');
        }
        return {
          shipmentId: shipment.id,
          orderId: shipment.order_id,
          orderNumber: shipment.order_number,
          parcelReceived: true,
          parcelReceivedAt: shipment.parcel_received_at.toISOString(),
          parcelCount: shipment.parcel_received_count,
          expectedParcelCount: shipment.parcel_expected_count,
          mismatch: shipment.parcel_received_count
            !== shipment.parcel_expected_count,
          alreadyReceived: true,
        };
      }
      if (shipment.assignment_status !== 'accepted'
        || shipment.status !== 'assigned') {
        throw conflict('PARCEL_RECEIPT_NOT_ALLOWED',
          'تأكيد استلام الطرود لشحنة معيّنة مقبولة قبل الاستلام فقط',
          'Parcel receipt is only for an accepted assigned shipment before pickup');
      }
      const subs = await tx.sellerSuborder.findMany({
        where: { orderId: shipment.order_id },
        select: { handedOverParcelCount: true },
      });
      if (subs.length === 0
        || subs.some((s) => s.handedOverParcelCount === null)) {
        throw conflict('PARCEL_RECEIPT_NOT_READY',
          'لم يسلّم كل بائعو الطلب طرودهم بعد',
          'Not every seller of the order has handed over parcels yet');
      }
      const expected = subs.reduce(
        (a, s) => a + (s.handedOverParcelCount ?? 0), 0);
      const mismatch = parcelCount !== expected;
      await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          parcelReceivedAt: now,
          parcelReceivedByUserId: actor.userId,
          parcelReceivedCount: parcelCount,
          parcelExpectedCount: expected,
        },
      });
      let taskId: string | null = null;
      if (mismatch) {
        const order = await tx.order.findUnique({
          where: { id: shipment.order_id },
          select: { customer: { select: { isDemo: true } } },
        });
        const task = await tx.opsTask.create({
          data: {
            id: randomUUID(),
            title:
              `اختلاف عدد طرود مستلمة — طلب ${shipment.order_number}`,
            description:
              `سلّم البائعون ${expected} طرداً وأكّد السائق `
              + `استلام ${parcelCount}. يلزم تحقق تشغيلي بشري؛ `
              + 'لا تغيير حالة أو مال تلقائياً.',
            category: 'delivery',
            priority: 'high',
            status: 'open',
            entityType: 'order',
            entityId: shipment.order_id,
            entityRef: shipment.order_number,
            isDemo: shipment.is_demo_provider
              || (order?.customer.isDemo ?? false),
            createdByUserId: actor.userId,
            createdAt: now,
            updatedAt: now,
          },
        });
        taskId = task.id;
        await tx.opsTaskAuditLog.create({
          data: {
            id: randomUUID(),
            taskId: task.id,
            action: 'task_created',
            actorUserId: actor.userId,
            actorRole: 'driver',
            fromStatus: null,
            toStatus: 'open',
            metadata: {
              category: 'delivery', priority: 'high',
              entityType: 'order',
              entityRef: shipment.order_number,
              isDemo: task.isDemo,
              shipmentId: shipment.id,
              expectedParcelCount: expected,
              receivedParcelCount: parcelCount,
            },
            at: now,
          },
        });
      }
      const auditId = `shiplog-${randomUUID()}`;
      await tx.shipmentAuditLog.create({
        data: {
          id: auditId,
          shipmentId: shipment.id,
          action: 'parcel_receipt_confirmed',
          actorUserId: actor.userId,
          actorRole: 'driver',
          fromStatus: shipment.status,
          toStatus: shipment.status,
          reason: mismatch
            ? `mismatch expected:${expected} received:${parcelCount}`
            : `match count:${parcelCount}`,
          at: now,
        },
      });
      const recipients = await deliveryAdminRecipients(tx);
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:parcel_receipt_confirmed:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'shipment',
              aggregateId: shipment.id,
              eventType: 'parcel_receipt_confirmed',
              recipientUserId: r.id,
              recipientRole: 'admin',
              orderId: shipment.order_id,
              shipmentId: shipment.id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: 'admin',
                type: 'parcel_receipt_confirmed',
                titleAr: mismatch
                  ? `اختلاف عدد طرود مستلمة — طلب ${shipment.order_number}`
                  : `أكّد السائق استلام طرود طلب ${shipment.order_number} (${parcelCount})`,
                titleEn: mismatch
                  ? `Parcel count mismatch — order ${shipment.order_number}`
                  : `Driver confirmed parcel receipt for order ${shipment.order_number} (${parcelCount})`,
                bodyAr: mismatch
                  ? 'اختلف عدد ما أكّد السائق استلامه عن مجموع '
                    + 'تسليمات البائعين؛ أُنشئت مهمة تشغيل للتحقق '
                    + 'البشري بلا تغيير حالة أو مال.'
                  : 'طابق عدد ما أكّد السائق استلامه مجموع '
                    + 'تسليمات البائعين؛ انتقال الاستلام يبقى '
                    + 'خطوة السائق.',
                bodyEn: mismatch
                  ? 'The driver-confirmed count differs from the '
                    + 'sellers handover total; an ops task was '
                    + 'created for human checking, with no status '
                    + 'or money change.'
                  : 'The driver-confirmed count matches the sellers '
                    + 'handover total; shipment pickup remains the '
                    + 'driver step.',
                orderId: shipment.order_id,
                orderNumber: shipment.order_number,
                shipmentId: shipment.id,
                linkPath: '/orders',
                entityType: 'shipment',
                entityId: shipment.id,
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
      return {
        shipmentId: shipment.id,
        orderId: shipment.order_id,
        orderNumber: shipment.order_number,
        parcelReceived: true,
        parcelReceivedAt: now.toISOString(),
        parcelCount,
        expectedParcelCount: expected,
        mismatch,
        taskId,
        alreadyReceived: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 155: بلاغ عائق توصيل من السائق صاحب
   * الشحنة المقبولة. فحص الكود: انتقالات الشحنة
   * وسبب تعذر التسليم قائمة، لكن بلاغ عائق لا
   * يغيّر الحالة وينشئ مهمة تشغيل للإدارة لم
   * يكن موجوداً. جسم صارم {category, note?,
   * idempotencyKey}، مهمة delivery مرتبطة
   * بالطلب وتدقيقا مهمة وشحنة وإشعار Outbox
   * لإدارة delivery:read داخل معاملة واحدة،
   * بلا هاتف أو نص ملاحظة في التدقيق/الإشعار
   * وبلا تغيير حالة أو نقد. إعادة بالمفتاح
   * نفسه ترجع المهمة الأصلية، ومفتاح لبلاغ
   * مختلف 409، وقفل استشاري + قفل شحنة
   * يسلسلان التزامن.
   */
  async reportShipmentIssue(
    actor: AuthPrincipal, id: string, input: unknown,
  ) {
    const dto = asObject(input);
    for (const key of Object.keys(dto)) {
      if (!['category', 'note', 'idempotencyKey'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const categories = {
      customer_unreachable: ['العميل لا يرد', 'Customer unreachable'],
      address_unclear: ['العنوان غير واضح', 'Address unclear'],
      vehicle_issue: ['عطل مركبة', 'Vehicle issue'],
      road_blocked: ['الطريق مقطوع', 'Road blocked'],
      package_damaged: ['الطرد تالف', 'Package damaged'],
      other: ['عائق آخر', 'Other issue'],
    } as const;
    type IssueCategory = keyof typeof categories;
    if (typeof dto.category !== 'string'
      || !(dto.category in categories)) {
      throw bad('INVALID_ISSUE_CATEGORY',
        'فئة عائق التوصيل غير صالحة',
        'Invalid delivery issue category');
    }
    const category = dto.category as IssueCategory;
    let note: string | null = null;
    if (dto.note !== undefined && dto.note !== null) {
      if (typeof dto.note !== 'string') {
        throw bad('INVALID_ISSUE_NOTE',
          'ملاحظة العائق نص أو null',
          'Issue note must be text or null');
      }
      const trimmed = dto.note.trim();
      if (trimmed.length > 500
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw bad('INVALID_ISSUE_NOTE',
          'ملاحظة العائق حتى 500 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Issue note is up to 500 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    }
    const key = idempotencyKey(dto.idempotencyKey);
    if (!key) {
      throw bad('INVALID_IDEMPOTENCY_KEY',
        'مفتاح عدم التكرار مطلوب لبلاغ العائق',
        'Idempotency key is required for an issue report');
    }
    const namespacedKey =
      `driver-shipment-issue:${actor.userId}:${key}`;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([id, category, note]))
      .digest('hex').slice(0, 32);
    const priority = category === 'package_damaged'
      || category === 'vehicle_issue' ? 'high' : 'normal';
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${namespacedKey}))`;
      const existing = await tx.opsTask.findUnique({
        where: { createIdempotencyKey: namespacedKey },
      });
      if (existing) {
        if (existing.createdByUserId !== actor.userId
          || existing.createFingerprint !== fingerprint) {
          throw conflict('IDEMPOTENCY_KEY_REUSED',
            'مفتاح عدم التكرار مستخدم لبلاغ مختلف',
            'Idempotency key was used for a different report');
        }
        return { task: existing, alreadyReported: true };
      }
      const rows = await tx.$queryRaw<{
        id: string; order_id: string; order_number: string;
        driver_user_id: string; assignment_status: string;
        status: string; is_demo_provider: boolean;
      }[]>`SELECT "id", "order_id", "order_number",
              "driver_user_id", "assignment_status",
              "status", "is_demo_provider"
            FROM "shipments"
            WHERE "id" = ${id}
              AND "driver_user_id" = ${actor.userId}
            FOR UPDATE`;
      const shipment = rows[0];
      if (!shipment) {
        throw notFound('SHIPMENT_NOT_FOUND',
          'الشحنة غير موجودة', 'Shipment not found');
      }
      const active = ['assigned', 'picked_up', 'on_the_way',
        'arrived', 'delivery_failed'];
      if (shipment.assignment_status !== 'accepted'
        || !active.includes(shipment.status)) {
        throw conflict('SHIPMENT_ISSUE_NOT_ALLOWED',
          'بلاغ العائق لشحنة مقبولة نشطة فقط',
          'Issue reports are for accepted active shipments only');
      }
      const order = await tx.order.findUnique({
        where: { id: shipment.order_id },
        select: {
          status: true,
          customer: { select: { isDemo: true } },
        },
      });
      if (!order || order.status === 'cancelled') {
        throw conflict('SHIPMENT_ISSUE_NOT_ALLOWED',
          'بلاغ العائق لشحنة مقبولة نشطة فقط',
          'Issue reports are for accepted active shipments only');
      }
      const [labelAr, labelEn] = categories[category];
      const task = await tx.opsTask.create({
        data: {
          id: randomUUID(),
          title: `عائق توصيل: ${labelAr} — طلب ${shipment.order_number}`,
          description: note
            ? `${labelAr}. ملاحظة السائق: ${note}`
            : `${labelAr}. بلاغ سائق بلا ملاحظة إضافية.`,
          category: 'delivery',
          priority,
          status: 'open',
          entityType: 'order',
          entityId: shipment.order_id,
          entityRef: shipment.order_number,
          isDemo: shipment.is_demo_provider || order.customer.isDemo,
          createdByUserId: actor.userId,
          createIdempotencyKey: namespacedKey,
          createFingerprint: fingerprint,
          createdAt: now,
          updatedAt: now,
        },
      });
      await tx.opsTaskAuditLog.create({
        data: {
          id: randomUUID(),
          taskId: task.id,
          action: 'task_created',
          actorUserId: actor.userId,
          actorRole: 'driver',
          fromStatus: null,
          toStatus: 'open',
          metadata: {
            category: 'delivery', priority,
            entityType: 'order',
            entityRef: shipment.order_number,
            isDemo: task.isDemo,
            shipmentId: shipment.id,
            issueCategory: category,
          },
          at: now,
        },
      });
      await tx.shipmentAuditLog.create({
        data: {
          id: `shiplog-${randomUUID()}`,
          shipmentId: shipment.id,
          action: 'issue_reported',
          actorUserId: actor.userId,
          actorRole: 'driver',
          fromStatus: shipment.status,
          toStatus: shipment.status,
          reason: category,
          at: now,
        },
      });
      const recipients = await deliveryAdminRecipients(tx);
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:driver_shipment_issue:${task.id}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'ops_task',
              aggregateId: task.id,
              eventType: 'driver_shipment_issue',
              recipientUserId: r.id,
              recipientRole: 'admin',
              orderId: shipment.order_id,
              shipmentId: shipment.id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: 'admin',
                type: 'driver_shipment_issue',
                titleAr:
                  `بلاغ عائق توصيل: ${labelAr} — طلب ${shipment.order_number}`,
                titleEn:
                  `Delivery issue: ${labelEn} — order ${shipment.order_number}`,
                bodyAr:
                  'أنشأ السائق مهمة تشغيل مرتبطة بالطلب '
                  + 'دون تغيير حالة الشحنة أو النقد.',
                bodyEn:
                  'The driver created an ops task linked '
                  + 'to the order; shipment and cash are unchanged.',
                orderId: shipment.order_id,
                orderNumber: shipment.order_number,
                shipmentId: shipment.id,
                linkPath: '/tasks',
                entityType: 'ops_task',
                entityId: task.id,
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
      return { task, alreadyReported: false };
    }, { maxWait: 30_000, timeout: 30_000 });
    if (!result.alreadyReported) await this.processOutboxInline();
    return {
      taskId: result.task.id,
      shipmentId: id,
      orderId: result.task.entityId,
      orderNumber: result.task.entityRef,
      category,
      priority: result.task.priority,
      status: result.task.status,
      isDemo: result.task.isDemo,
      alreadyReported: result.alreadyReported,
      createdAt: result.task.createdAt.toISOString(),
    };
  }


  /**
   * الدفعة 163: سجل محاولة تواصل السائق بالعميل.
   * فحص الكود: بلاغ عائق (155) ونقطة لقاء (162)
   * قائمان، لكن سجل محاولة تواصل بنتيجة معلنة
   * أثناء الخروج لم يكن موجوداً. سائق الشحنة
   * المقبولة وحده (غيره/الغائب 404 موحد)، جسم
   * صارم {outcome, idempotencyKey} بنتائج معلنة،
   * شحنة on_the_way/arrived فقط. سجل إلحاقي
   * وتدقيق شحنة وإشعار Outbox داخلي لإدارة
   * delivery:read وللعميل (نتيجة فقط بلا هاتف)
   * داخل معاملة واحدة بقفل استشاري وصف الشحنة،
   * بلا تغيير حالة أو مال. إعادة بالمفتاح نفسه
   * ترجع الأصلية ولو بعد التسليم، ومفتاح لمحتوى
   * مختلف 409.
   */
  async recordContactAttempt(
    actor: AuthPrincipal, id: string, input: unknown,
  ) {
    const dto = asObject(input);
    for (const key of Object.keys(dto)) {
      if (!['outcome', 'idempotencyKey'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const outcomes = {
      no_answer: ['لا رد', 'No answer'],
      busy: ['مشغول', 'Busy'],
      unreachable: ['غير متاح', 'Unreachable'],
      answered_coming: ['ردّ: قادم للقاء', 'Answered: coming to meet'],
      answered_delayed: ['ردّ: سيتأخر', 'Answered: will be delayed'],
    } as const;
    type ContactOutcome = keyof typeof outcomes;
    if (typeof dto.outcome !== 'string'
      || !(dto.outcome in outcomes)) {
      throw bad('INVALID_CONTACT_OUTCOME',
        'نتيجة محاولة التواصل غير صالحة',
        'Invalid contact attempt outcome');
    }
    const outcome = dto.outcome as ContactOutcome;
    const key = idempotencyKey(dto.idempotencyKey);
    if (!key) {
      throw bad('INVALID_IDEMPOTENCY_KEY',
        'مفتاح عدم التكرار مطلوب لمحاولة التواصل',
        'Idempotency key is required for a contact attempt');
    }
    const namespacedKey =
      `driver-contact-attempt:${actor.userId}:${key}`;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([id, outcome]))
      .digest('hex').slice(0, 32);
    const [labelAr, labelEn] = outcomes[outcome];
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${namespacedKey}))`;
      const existing = await tx.shipmentContactAttempt.findUnique({
        where: { idempotencyKey: namespacedKey },
      });
      if (existing) {
        if (existing.driverUserId !== actor.userId
          || existing.fingerprint !== fingerprint) {
          throw conflict('IDEMPOTENCY_KEY_REUSED',
            'مفتاح عدم التكرار مستخدم لمحاولة مختلفة',
            'Idempotency key was used for a different attempt');
        }
        const count = await tx.shipmentContactAttempt.count({
          where: { shipmentId: existing.shipmentId },
        });
        const order = await tx.order.findUnique({
          where: { id: existing.orderId },
          select: { orderNumber: true },
        });
        return {
          attempt: existing, count,
          orderNumber: order?.orderNumber ?? '',
          alreadyRecorded: true,
        };
      }
      const rows = await tx.$queryRaw<{
        id: string; order_id: string; order_number: string;
        driver_user_id: string; assignment_status: string;
        status: string;
      }[]>`SELECT "id", "order_id", "order_number",
              "driver_user_id", "assignment_status", "status"
            FROM "shipments"
            WHERE "id" = ${id}
              AND "driver_user_id" = ${actor.userId}
            FOR UPDATE`;
      const shipment = rows[0];
      if (!shipment) {
        throw notFound('SHIPMENT_NOT_FOUND',
          'الشحنة غير موجودة', 'Shipment not found');
      }
      if (shipment.assignment_status !== 'accepted'
        || !['on_the_way', 'arrived'].includes(shipment.status)) {
        throw conflict('CONTACT_ATTEMPT_NOT_ALLOWED',
          'محاولة التواصل لشحنة مقبولة في الطريق أو واصلة فقط',
          'Contact attempts are only for an accepted shipment on the way or arrived');
      }
      const order = await tx.order.findUnique({
        where: { id: shipment.order_id },
        select: { status: true, customerId: true },
      });
      if (!order || order.status !== 'out_for_delivery') {
        throw conflict('CONTACT_ATTEMPT_NOT_ALLOWED',
          'محاولة التواصل لشحنة مقبولة في الطريق أو واصلة فقط',
          'Contact attempts are only for an accepted shipment on the way or arrived');
      }
      const attempt = await tx.shipmentContactAttempt.create({
        data: {
          id: randomUUID(),
          shipmentId: shipment.id,
          orderId: shipment.order_id,
          driverUserId: actor.userId,
          outcome,
          idempotencyKey: namespacedKey,
          fingerprint,
          createdAt: now,
        },
      });
      const auditId = `shiplog-${randomUUID()}`;
      await tx.shipmentAuditLog.create({
        data: {
          id: auditId,
          shipmentId: shipment.id,
          action: 'contact_attempt_recorded',
          actorUserId: actor.userId,
          actorRole: 'driver',
          fromStatus: shipment.status,
          toStatus: shipment.status,
          reason: outcome,
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        { id: order.customerId, role: 'customer' },
      ];
      await tx.outboxEvent.createMany({
        data: recipients.map((r) => {
          const dedupeKey =
            `outbox:contact_attempt_recorded:${attempt.id}:${r.id}`;
          return {
            id: randomUUID(),
            aggregateType: 'shipment',
            aggregateId: shipment.id,
            eventType: 'contact_attempt_recorded',
            recipientUserId: r.id,
            recipientRole: r.role,
            orderId: shipment.order_id,
            shipmentId: shipment.id,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: r.id,
              role: r.role,
              type: 'contact_attempt_recorded',
              titleAr:
                `محاولة تواصل سائق — طلب ${shipment.order_number}: ${labelAr}`,
              titleEn:
                `Driver contact attempt — order ${shipment.order_number}: ${labelEn}`,
              bodyAr:
                'سجّل السائق نتيجة محاولة تواصله أثناء '
                + 'التوصيل؛ حالة الشحنة والرسم بلا تغيير.',
              bodyEn:
                'The driver recorded a contact attempt '
                + 'outcome during delivery; shipment and '
                + 'fee are unchanged.',
              orderId: shipment.order_id,
              orderNumber: shipment.order_number,
              shipmentId: shipment.id,
              linkPath: r.role === 'admin' ? '/orders' : '/orders',
              entityType: 'shipment',
              entityId: shipment.id,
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
      const count = await tx.shipmentContactAttempt.count({
        where: { shipmentId: shipment.id },
      });
      return {
        attempt, count,
        orderNumber: shipment.order_number,
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
    return {
      attemptId: result.attempt.id,
      shipmentId: result.attempt.shipmentId,
      orderId: result.attempt.orderId,
      orderNumber: result.orderNumber,
      outcome: result.attempt.outcome,
      contactAttemptCount: result.count,
      recordedAt: result.attempt.createdAt.toISOString(),
      alreadyRecorded: result.alreadyRecorded,
    };
  }


  /**
   * الدفعة 172: إعلان السائق دقائق الوصول المتوقعة
   * أثناء الطريق. فحص الكود: محاولة تواصل (163)
   * وجاهزية عميل (164) وطلب انتظار (165) قائمة،
   * لكن إعلان ETA من السائق للعميل غائب. سائق
   * الشحنة المقبولة وحده (غيره/الغائب 404 موحد)،
   * جسم صارم {minutes} من 5/10/15/30/45/60،
   * شحنة on_the_way وطلب out_for_delivery فقط.
   * تقدير معلن لا وعد ولا خرائط ولا رسم؛ تدقيق
   * شحنة وإشعار Outbox داخلي للعميل وإدارة
   * delivery:read داخل معاملة واحدة بقفل صف
   * الشحنة، والبائع لا يراه. إعادة مطابقة
   * alreadyRecorded بلا أثر ثانٍ، وتحديثه مسموح
   * أثناء الطريق بعدّاد.
   */
  async announceArrivalEta(
    actor: AuthPrincipal, id: string, input: unknown,
  ) {
    const dto = asObject(input);
    for (const key of Object.keys(dto)) {
      if (key !== 'minutes') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const allowed = [5, 10, 15, 30, 45, 60];
    if (typeof dto.minutes !== 'number'
      || !allowed.includes(dto.minutes)) {
      throw bad('INVALID_ARRIVAL_ETA',
        'دقائق الوصول المتوقعة واحدة من 5/10/15/30/45/60',
        'Arrival ETA minutes must be one of 5/10/15/30/45/60');
    }
    const minutes = dto.minutes;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; order_id: string; order_number: string;
        assignment_status: string; status: string;
        arrival_eta_minutes: number | null;
        arrival_eta_updated_at: Date | null;
        arrival_eta_count: number;
      }[]>`SELECT "id", "order_id", "order_number",
              "assignment_status", "status",
              "arrival_eta_minutes", "arrival_eta_updated_at",
              "arrival_eta_count"
            FROM "shipments"
            WHERE "id" = ${id}
              AND "driver_user_id" = ${actor.userId}
            FOR UPDATE`;
      const shipment = rows[0];
      if (!shipment) {
        throw notFound('SHIPMENT_NOT_FOUND',
          'الشحنة غير موجودة', 'Shipment not found');
      }
      if (shipment.arrival_eta_minutes === minutes) {
        return {
          shipmentId: shipment.id,
          orderId: shipment.order_id,
          orderNumber: shipment.order_number,
          minutes,
          arrivalEtaUpdatedAt:
            shipment.arrival_eta_updated_at?.toISOString() ?? null,
          arrivalEtaCount: shipment.arrival_eta_count,
          alreadyRecorded: true,
        };
      }
      const order = await tx.order.findUnique({
        where: { id: shipment.order_id },
        select: { status: true, customerId: true },
      });
      if (shipment.assignment_status !== 'accepted'
        || shipment.status !== 'on_the_way'
        || !order || order.status !== 'out_for_delivery') {
        throw conflict('ARRIVAL_ETA_NOT_ALLOWED',
          'إعلان الوصول المتوقع لشحنة مقبولة في الطريق فقط',
          'Arrival ETA is only for an accepted shipment on the way');
      }
      const count = shipment.arrival_eta_count + 1;
      await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          arrivalEtaMinutes: minutes,
          arrivalEtaUpdatedAt: now,
          arrivalEtaByUserId: actor.userId,
          arrivalEtaCount: count,
        },
      });
      const auditId = `shiplog-${randomUUID()}`;
      await tx.shipmentAuditLog.create({
        data: {
          id: auditId,
          shipmentId: shipment.id,
          action: 'arrival_eta_announced',
          actorUserId: actor.userId,
          actorRole: 'driver',
          fromStatus: shipment.status,
          toStatus: shipment.status,
          reason: String(minutes),
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        { id: order.customerId, role: 'customer' },
      ];
      await tx.outboxEvent.createMany({
        data: recipients.map((r) => {
          const dedupeKey =
            `outbox:arrival_eta_announced:${auditId}:${r.id}`;
          return {
            id: randomUUID(),
            aggregateType: 'shipment',
            aggregateId: shipment.id,
            eventType: 'arrival_eta_announced',
            recipientUserId: r.id,
            recipientRole: r.role,
            orderId: shipment.order_id,
            shipmentId: shipment.id,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: r.id,
              role: r.role,
              type: 'arrival_eta_announced',
              titleAr:
                `الوصول المتوقع — طلب ${shipment.order_number}: نحو ${minutes} دقيقة`,
              titleEn:
                `Arrival ETA — order ${shipment.order_number}: about ${minutes} minutes`,
              bodyAr:
                'أعلن السائق دقائق وصول متوقعة أثناء '
                + 'الطريق؛ تقدير معلن لا وعد موعد ولا '
                + 'تغيير حالة أو رسم.',
              bodyEn:
                'The driver announced an arrival ETA '
                + 'while on the way; a declared estimate, '
                + 'not a promise, with no status or fee change.',
              orderId: shipment.order_id,
              orderNumber: shipment.order_number,
              shipmentId: shipment.id,
              linkPath: '/orders',
              entityType: 'shipment',
              entityId: shipment.id,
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
      return {
        shipmentId: shipment.id,
        orderId: shipment.order_id,
        orderNumber: shipment.order_number,
        minutes,
        arrivalEtaUpdatedAt: now.toISOString(),
        arrivalEtaCount: count,
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 177: تقييم العميل للسائق بعد التسليم.
   * فحص الكود: مراجعات منتج موثقة وإعلان حالة
   * الاستلام (168) قائمان، لكن تقييم تجربة
   * التوصيل والسائق نفسه غائب. عميل مالك وحده
   * (غيره/الغائب 404 موحد)، جسم صارم
   * {rating, tags?} تقييم 1-5 ووسوم معلنة بلا
   * تكرار، لطلب وشحنة أخيرة delivered فقط.
   * إشارة جودة مدققة لا أجر أو عقوبة أو حظر
   * تلقائي ولا تغيير حالة أو مال؛ تدقيق شحنة
   * driver_rated بالتقييم فقط وإشعار Outbox
   * داخلي لإدارة delivery:read داخل معاملة
   * واحدة بقفل صف الشحنة، والسائق لا يرى
   * تقييمه الفردي والبائع لا يراه. إعادة مطابقة
   * alreadyRecorded بلا أثر ثانٍ، وتحديثه
   * مسموح بعدّاد.
   */
  async rateDriver(
    actor: AuthPrincipal, orderId: string, input: unknown,
  ) {
    const dto = asObject(input);
    for (const key of Object.keys(dto)) {
      if (!['rating', 'tags'].includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.rating !== 'number'
      || !Number.isInteger(dto.rating)
      || dto.rating < 1 || dto.rating > 5) {
      throw bad('INVALID_DRIVER_RATING',
        'تقييم السائق صحيح من 1 إلى 5',
        'Driver rating must be an integer from 1 to 5');
    }
    const allowedTags = [
      'punctual', 'polite', 'careful', 'clear_communication',
    ];
    let tags: string[] = [];
    if (dto.tags !== undefined) {
      if (!Array.isArray(dto.tags) || dto.tags.length > 4
        || dto.tags.some((t) => typeof t !== 'string'
          || !allowedTags.includes(t))
        || new Set(dto.tags).size !== dto.tags.length) {
        throw bad('INVALID_DRIVER_RATING_TAGS',
          'وسوم التقييم من القائمة المعلنة بلا تكرار',
          'Rating tags must be from the declared list, no duplicates');
      }
      tags = [...dto.tags].sort(
        (a, b) => allowedTags.indexOf(a) - allowedTags.indexOf(b));
    }
    const rating = dto.rating;
    const tagsText = tags.length ? tags.join(',') : null;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{
        id: string; order_id: string; order_number: string;
        status: string; order_status: string;
        driver_rating: number | null;
        driver_rating_tags: string | null;
        driver_rating_at: Date | null;
        driver_rating_count: number;
      }[]>`SELECT s."id", s."order_id", s."order_number",
              s."status", o."status" AS "order_status",
              s."driver_rating", s."driver_rating_tags",
              s."driver_rating_at", s."driver_rating_count"
            FROM "shipments" s
            JOIN "orders" o ON o."id" = s."order_id"
            WHERE s."order_id" = ${orderId}
              AND o."customer_id" = ${actor.userId}
            ORDER BY s."seq" DESC
            LIMIT 1
            FOR UPDATE OF s`;
      const shipment = rows[0];
      if (!shipment) {
        throw notFound('ORDER_NOT_FOUND',
          'الطلب غير موجود', 'Order not found');
      }
      if (shipment.driver_rating === rating
        && shipment.driver_rating_tags === tagsText) {
        return {
          orderId: shipment.order_id,
          orderNumber: shipment.order_number,
          shipmentId: shipment.id,
          rating,
          tags,
          driverRatingAt:
            shipment.driver_rating_at?.toISOString() ?? null,
          driverRatingCount: shipment.driver_rating_count,
          alreadyRecorded: true,
        };
      }
      if (shipment.status !== 'delivered'
        || shipment.order_status !== 'delivered') {
        throw conflict('DRIVER_RATING_NOT_ALLOWED',
          'تقييم السائق بعد تسليم الطلب فقط',
          'Driver rating is only after the order is delivered');
      }
      const count = shipment.driver_rating_count + 1;
      await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          driverRating: rating,
          driverRatingTags: tagsText,
          driverRatingAt: now,
          driverRatingByCustomerId: actor.userId,
          driverRatingCount: count,
        },
      });
      const auditId = `shiplog-${randomUUID()}`;
      await tx.shipmentAuditLog.create({
        data: {
          id: auditId,
          shipmentId: shipment.id,
          action: 'driver_rated',
          actorUserId: actor.userId,
          actorRole: 'customer',
          fromStatus: shipment.status,
          toStatus: shipment.status,
          reason: String(rating),
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      if (admins.length > 0) {
        await tx.outboxEvent.createMany({
          data: admins.map((a) => {
            const dedupeKey =
              `outbox:driver_rated:${auditId}:${a.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'shipment',
              aggregateId: shipment.id,
              eventType: 'driver_rated',
              recipientUserId: a.id,
              recipientRole: 'admin',
              orderId: shipment.order_id,
              shipmentId: shipment.id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: a.id,
                role: 'admin',
                type: 'driver_rated',
                titleAr:
                  `تقييم سائق — طلب ${shipment.order_number}: ${rating}/5`,
                titleEn:
                  `Driver rating — order ${shipment.order_number}: ${rating}/5`,
                bodyAr:
                  'قيّم العميل تجربة التوصيل بعد التسليم؛ '
                  + 'إشارة جودة بلا أجر أو عقوبة تلقائية.',
                bodyEn:
                  'The customer rated the delivery experience '
                  + 'after delivery; a quality signal with no '
                  + 'automatic pay or penalty.',
                orderId: shipment.order_id,
                orderNumber: shipment.order_number,
                shipmentId: shipment.id,
                linkPath: '/orders',
                entityType: 'shipment',
                entityId: shipment.id,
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
      return {
        orderId: shipment.order_id,
        orderNumber: shipment.order_number,
        shipmentId: shipment.id,
        rating,
        tags,
        driverRatingAt: now.toISOString(),
        driverRatingCount: count,
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  // ---------- تحصيل COD ----------
  async recordCollection(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    const key = idempotencyKey(dto.idempotencyKey);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { shipment, order } =
        actor.role === 'driver'
          ? await this.ownShipment(actor, id)
          : await this.anyShipment(id);
      if (key) {
        const existing = await this.repository.findCollectionByIdempotencyKey(key);
        if (existing) {
          const reason =
            dto.outcome === 'full' ? undefined : optionalText(dto.reason);
          const same =
            existing.shipmentId === shipment.id &&
            existing.orderId === order.id &&
            existing.driverUserId === shipment.driverUserId &&
            existing.outcome === dto.outcome &&
            existing.amountYer === dto.amountYer &&
            (existing.reason ?? undefined) === reason &&
            existing.recordedByUserId === actor.userId;
          if (!same) {
            throw conflict('IDEMPOTENCY_KEY_REUSED', 'مفتاح عدم التكرار مستخدم لعملية مختلفة', 'Idempotency key was used for a different operation');
          }
          return { collection: existing, shipment: this.shipmentSummary(shipment) };
        }
      }
      this.assertOrderNotCancelled(order);
      if (order.paymentMethod === 'manual_transfer') {
        throw conflict('NO_COD_FOR_MANUAL_TRANSFER', 'هذا الطلب مدفوع بتحويل يدوي معتمد، لا تحصيل COD له', 'This order is paid by approved manual transfer; no COD collection applies');
      }
      if (shipment.codDueYer === 0) {
        throw conflict('NO_COD_DUE', 'لا مبلغ COD مستحق على هذا الطلب؛ دُفع كاملاً من المحفظة', 'No COD amount is due on this order; it was fully paid from the wallet');
      }
      // بعد التسليم بنقص موثق يبقى تحصيل المتبقي ممكناً حتى يكتمل
      // فيُفعَّل مستحق البائع المعلق (الدفعة 12)؛ قبل الاستلام ممنوع.
      if (!['picked_up', 'on_the_way', 'arrived', 'delivered'].includes(shipment.status)) {
        throw conflict('COLLECTION_NOT_ALLOWED_YET', 'لا يُسجَّل التحصيل قبل استلام الشحنة من البائع', 'Collection cannot be recorded before pickup');
      }
      const outcome = dto.outcome;
      if (outcome !== 'full' && outcome !== 'partial' && outcome !== 'refused') {
        throw bad('INVALID_COD_OUTCOME', 'نتيجة التحصيل غير صالحة', 'Invalid collection outcome');
      }
      const remaining = shipment.codDueYer - shipment.codCollectedYer;
      if (remaining <= 0) throw conflict('COD_ALREADY_COLLECTED', 'المبلغ محصّل بالكامل بالفعل', 'Amount already fully collected');
      const amount = dto.amountYer;
      if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0) {
        throw bad('INVALID_COD_AMOUNT', 'مبلغ التحصيل غير صالح', 'Invalid collection amount');
      }
      let reason: string | undefined;
      if (outcome === 'full' && amount !== remaining) {
        throw bad('COD_FULL_AMOUNT_MISMATCH', `التحصيل الكامل يجب أن يساوي المستحق المتبقي ${remaining} ريال`, `Full collection must equal the remaining due ${remaining} YER`);
      }
      if (outcome === 'partial') {
        if (amount <= 0 || amount >= remaining) {
          throw bad('INVALID_COD_AMOUNT', 'التحصيل الجزئي يجب أن يكون أكبر من صفر وأقل من المستحق المتبقي', 'Partial collection must be between zero and the remaining due');
        }
        reason = requiredReason(dto.reason, 'COD_SHORTFALL_REASON_REQUIRED');
      }
      if (outcome === 'refused') {
        if (amount !== 0) throw bad('INVALID_COD_AMOUNT', 'رفض الدفع يُسجَّل بمبلغ صفر', 'Refused payment is recorded with zero amount');
        reason = requiredReason(dto.reason, 'COD_SHORTFALL_REASON_REQUIRED');
      }
      const operationId = randomUUID();
      const expectedVersion = shipment.version;
      const collection: CodCollection = {
        id: randomUUID(), shipmentId: shipment.id, orderId: order.id,
        driverUserId: shipment.driverUserId, outcome: outcome as CodOutcome,
        amountYer: amount, currency: 'YER', reason,
        recordedByUserId: actor.userId, recordedByRole: actor.role,
        ...(key ? { idempotencyKey: key } : {}),
        createdAt: new Date().toISOString(),
      };
      shipment.codCollectedYer += amount;
      if (reason) shipment.codShortfallReason = reason;
      shipment.codSettlementStatus =
        shipment.codCollectedYer >= shipment.codDueYer ? 'collected'
        : outcome === 'refused' && shipment.codCollectedYer === 0 ? 'refused'
        : 'partially_collected';
      const entry = this.audit(shipment, actor, `cod_${outcome}`, shipment.status, shipment.status, reason);
      const result = await this.commit({
        operationId,
        expectedVersion,
        shipment,
        auditEntries: [entry],
        collection,
        notifications: await this.adminDrafts(operationId, 'cod_recorded', 'سُجّل تحصيل نقدي لشحنة', 'COD collection recorded', order, shipment),
      });
      if (result.kind === 'ok') {
        return { collection, shipment: this.shipmentSummary(result.shipment) };
      }
      if (result.kind === 'replay_collection') {
        return { collection: result.collection, shipment: this.shipmentSummary(result.shipment) };
      }
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }

  // ---------- إثبات التسليم ----------
  private hashOtp(code: string): string {
    const secret =
      process.env.DELIVERY_OTP_ENCRYPTION_KEY ??
      process.env.DELIVERY_OTP_SECRET ??
      'dev-only-delivery-otp-secret';
    if (
      process.env.NODE_ENV === 'production' &&
      (secret === 'dev-only-delivery-otp-secret' || secret.length < 32)
    ) {
      throw new Error(
        'DELIVERY_OTP_ENCRYPTION_KEY or DELIVERY_OTP_SECRET (32+ chars) is required in production',
      );
    }
    return createHash('sha256').update(`${secret}:${code}`).digest('hex');
  }
  private otpMatches(code: string, hash: string): boolean {
    const a = Buffer.from(this.hashOtp(code));
    const b = Buffer.from(hash);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  private assertCodGate(shipment: Shipment, overrideReason?: string) {
    if (shipment.codCollectedYer >= shipment.codDueYer) return;
    if (shipment.codShortfallReason || overrideReason) return;
    throw conflict(
      'COD_COLLECTION_REQUIRED',
      'لا يكتمل التسليم دون تحصيل المبلغ أو تسجيل سبب موثق للنقص/رفض الدفع',
      'Delivery cannot complete without collection or a documented shortfall reason',
    );
  }

  private async completeDeliveryCommit(
    actor: AuthPrincipal,
    shipment: Shipment,
    order: Order,
    expectedVersion: number,
    entry: ShipmentAuditEntry,
  ): Promise<DeliveryCommitResult> {
    const operationId = randomUUID();
    const notifications: NotificationDraft[] = [
      this.draft(operationId, order.customerId, 'customer', 'order_delivered', 'تم تسليم طلبك، شكراً لك', 'Your order was delivered', order, shipment),
      ...await this.sellerDrafts(operationId, order, 'order_delivered', 'سُلّم طلب فيه منتجاتك', 'An order with your products was delivered', shipment),
      ...await this.adminDrafts(operationId, 'order_delivered', 'اكتمل تسليم طلب', 'Order delivery completed', order, shipment),
    ];
    return this.commit({
      operationId,
      expectedVersion,
      shipment,
      auditEntries: [entry],
      notifications,
      recognizeSellerFinancials: true,
      orderSync: {
        orderId: order.id,
        nextStatus: 'delivered',
        allowedFrom: ['out_for_delivery'],
        actor: { userId: actor.userId, role: actor.role },
        at: entry.at,
      },
    });
  }

  async deliverWithOtp(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    const code = typeof dto.otp === 'string' ? dto.otp.trim() : '';
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const { shipment, order } = await this.ownShipment(actor, id);
      this.assertOrderNotCancelled(order);
      if (shipment.status !== 'arrived') {
        throw conflict('SHIPMENT_NOT_ARRIVED', 'لا يُثبَت التسليم قبل وصول المندوب', 'Delivery proof requires arrived status');
      }
      if (shipment.deliveryOtpAttempts >= shipment.deliveryOtpMaxAttempts) {
        throw conflict('DELIVERY_OTP_LOCKED', 'قُفل رمز التسليم بعد محاولات خاطئة، اطلب من الإدارة إعادة توليده أو تأكيد التسليم', 'Delivery code locked; ask admin to regenerate or confirm');
      }
      const expectedVersion = shipment.version;
      if (!/^\d{6}$/.test(code) || !this.otpMatches(code, shipment.deliveryOtpHash)) {
        shipment.deliveryOtpAttempts += 1;
        const entry = this.audit(shipment, actor, 'delivery_otp_failed', shipment.status, shipment.status);
        const result = await this.commit({
          operationId: randomUUID(),
          expectedVersion,
          shipment,
          auditEntries: [entry],
          notifications: [],
        });
        if (result.kind === 'ok') {
          throw bad('INVALID_DELIVERY_OTP', 'رمز التسليم غير صحيح', 'Invalid delivery code');
        }
        if (!this.isRetryable(result)) this.throwCommitFailure(result);
        continue;
      }
      this.assertCodGate(shipment);
      const photo = proofKey(dto.proofPhotoKey);
      const signature = proofKey(dto.signatureKey);
      if (photo) shipment.proofPhotoKey = photo;
      if (signature) shipment.signatureKey = signature;
      if (photo || signature) shipment.proofIsDemo = true;
      shipment.deliveryOtpVerifiedAt = new Date().toISOString();
      shipment.deliveryProofMethod = 'otp';
      const from = shipment.status;
      shipment.status = 'delivered';
      shipment.statusTimestamps.delivered = new Date().toISOString();
      const entry = this.audit(shipment, actor, 'delivered', from, 'delivered');
      const result = await this.completeDeliveryCommit(actor, shipment, order, expectedVersion, entry);
      if (result.kind === 'ok') return this.driverShipmentView(result.shipment, result.order);
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }

  async adminConfirmDelivery(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input ?? {});
    const reason = requiredReason(dto.reason, 'ADMIN_CONFIRMATION_REASON_REQUIRED');
    const codOverrideReason = optionalText(dto.codOverrideReason);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { shipment, order } = await this.anyShipment(id);
      this.assertOrderNotCancelled(order);
      if (shipment.status !== 'arrived') {
        throw conflict('SHIPMENT_NOT_ARRIVED', 'لا تؤكد الإدارة التسليم قبل وصول المندوب', 'Admin confirmation requires arrived status');
      }
      this.assertCodGate(shipment, codOverrideReason);
      const expectedVersion = shipment.version;
      if (codOverrideReason) shipment.codShortfallReason = codOverrideReason;
      shipment.deliveryProofMethod = 'admin_confirmation';
      shipment.deliveryProofNote = reason;
      const from = shipment.status;
      shipment.status = 'delivered';
      shipment.statusTimestamps.delivered = new Date().toISOString();
      const entry = this.audit(shipment, actor, 'delivered', from, 'delivered', reason);
      const result = await this.completeDeliveryCommit(actor, shipment, order, expectedVersion, entry);
      if (result.kind === 'ok') return this.adminShipmentView(result.shipment, result.order);
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }

  async regenerateOtp(actor: AuthPrincipal, id: string) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { shipment, order } = await this.anyShipment(id);
      if (!this.isActive(shipment)) throw notFound('SHIPMENT_NOT_FOUND', 'الشحنة النشطة غير موجودة', 'Active shipment not found');
      this.assertOrderNotCancelled(order);
      const operationId = randomUUID();
      const expectedVersion = shipment.version;
      const otp = String(randomInt(100000, 1000000));
      shipment.deliveryOtpHash = this.hashOtp(otp);
      shipment.deliveryOtpPlainForCustomer = otp;
      shipment.deliveryOtpAttempts = 0;
      const entry = this.audit(shipment, actor, 'delivery_otp_regenerated', shipment.status, shipment.status);
      const result = await this.commit({
        operationId,
        expectedVersion,
        shipment,
        auditEntries: [entry],
        notifications: [
          this.draft(operationId, order.customerId, 'customer', 'delivery_otp_regenerated', 'جُدّد رمز تسليم طلبك، تجده في تتبع الطلب', 'Your delivery code was regenerated; see order tracking', order, shipment),
        ],
      });
      if (result.kind === 'ok') {
        return { regenerated: true, shipment: this.shipmentSummary(result.shipment) };
      }
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }

  // ---------- التسوية والتقارير ----------
  async settleCod(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input ?? {});
    const key = idempotencyKey(dto.idempotencyKey);
    const note = optionalText(dto.note);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { shipment, order } = await this.anyShipment(id);
      if (key) {
        const existing = await this.repository.findSettlementByIdempotencyKey(key);
        if (existing) {
          const same =
            existing.shipmentId === shipment.id &&
            existing.orderId === order.id &&
            existing.driverUserId === shipment.driverUserId &&
            (dto.amountYer === undefined || existing.amountYer === dto.amountYer) &&
            (existing.note ?? undefined) === note &&
            existing.recordedByUserId === actor.userId;
          if (!same) {
            throw conflict('IDEMPOTENCY_KEY_REUSED', 'مفتاح عدم التكرار مستخدم لعملية مختلفة', 'Idempotency key was used for a different operation');
          }
          return { ...this.adminShipmentView(shipment, order), settlement: existing };
        }
      }
      const unsettled = shipment.codCollectedYer - shipment.codSettledYer;
      if (unsettled <= 0) throw conflict('NOTHING_TO_SETTLE', 'لا مبلغ محصّل بانتظار التسوية', 'No collected amount awaiting settlement');
      const amount = dto.amountYer === undefined ? unsettled : dto.amountYer;
      if (typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0 || amount > unsettled) {
        throw bad('INVALID_SETTLEMENT_AMOUNT', 'مبلغ التسوية غير صالح', 'Invalid settlement amount');
      }
      const operationId = randomUUID();
      const expectedVersion = shipment.version;
      const settlement: CodSettlement = {
        id: randomUUID(),
        shipmentId: shipment.id,
        orderId: order.id,
        driverUserId: shipment.driverUserId,
        amountYer: amount,
        currency: 'YER',
        ...(note ? { note } : {}),
        recordedByUserId: actor.userId,
        recordedByRole: actor.role,
        ...(key ? { idempotencyKey: key } : {}),
        createdAt: new Date().toISOString(),
      };
      shipment.codSettledYer += amount;
      if (shipment.codSettledYer >= shipment.codCollectedYer) shipment.codSettlementStatus = 'settled';
      const entry = this.audit(shipment, actor, 'cod_settled', shipment.status, shipment.status, note);
      const result = await this.commit({
        operationId,
        expectedVersion,
        shipment,
        auditEntries: [entry],
        settlement,
        notifications: [
          this.draft(operationId, shipment.driverUserId, 'driver', 'cod_settled', 'سُوّي مبلغ نقدي من تحصيلك', 'COD cash settlement recorded', order, shipment),
        ],
      });
      if (result.kind === 'ok') {
        return { ...this.adminShipmentView(result.shipment, result.order), settlement };
      }
      if (result.kind === 'replay_settlement') {
        return { ...this.adminShipmentView(result.shipment, result.order), settlement: result.settlement };
      }
      if (!this.isRetryable(result)) this.throwCommitFailure(result);
    }
    throw conflict('CONCURRENT_UPDATE', 'تغيّرت البيانات أثناء العملية، أعد المحاولة', 'Data changed during the operation; retry');
  }

  async codReport(query: Record<string, string | undefined>) {
    if (query.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
      throw bad('INVALID_DATE', 'التاريخ غير صالح', 'Invalid date');
    }
    const shipments = await this.repository.listShipments();
    const collections = await this.repository.listCollections();
    const settlements = await this.repository.listSettlements();
    const shipmentById = new Map(shipments.map((s) => [s.id, s]));
    const rows = new Map<string, Record<string, unknown>>();
    const rowFor = (driverUserId: string, date: string) => {
      const key = `${driverUserId}::${date}`;
      if (!rows.has(key)) {
        rows.set(key, { driverUserId, date, shipments: 0, dueYer: 0, collectedYer: 0, outstandingYer: 0, settledYer: 0, currency: 'YER' });
      }
      return rows.get(key)!;
    };
    for (const s of shipments) {
      const date = adenDay(s.createdAt);
      if (query.date && date !== query.date) continue;
      if (query.driverUserId && s.driverUserId !== query.driverUserId) continue;
      const row = rowFor(s.driverUserId, date);
      row.shipments = (row.shipments as number) + 1;
      row.dueYer = (row.dueYer as number) + s.codDueYer;
      row.outstandingYer = (row.outstandingYer as number) + Math.max(0, s.codDueYer - s.codCollectedYer);
    }
    for (const c of collections) {
      const date = adenDay(c.createdAt);
      if (query.date && date !== query.date) continue;
      if (query.driverUserId && c.driverUserId !== query.driverUserId) continue;
      const row = rowFor(c.driverUserId, date);
      row.collectedYer = (row.collectedYer as number) + c.amountYer;
    }
    // التسوية من دفترها الصريح، مجمّعة بتاريخ إنشاء شحنتها حفاظاً
    // على دلالة التقرير الحالية ومطابقةً لمجموع الشحنة الكاش.
    for (const settlement of settlements) {
      const shipment = shipmentById.get(settlement.shipmentId);
      const date = adenDay(shipment?.createdAt ?? settlement.createdAt);
      if (query.date && date !== query.date) continue;
      if (query.driverUserId && settlement.driverUserId !== query.driverUserId) continue;
      const row = rowFor(settlement.driverUserId, date);
      row.settledYer = (row.settledYer as number) + settlement.amountYer;
    }
    const data = [...rows.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const totals = data.reduce<{ dueYer: number; collectedYer: number; outstandingYer: number; settledYer: number }>(
      (acc, r) => ({
        dueYer: acc.dueYer + (r.dueYer as number),
        collectedYer: acc.collectedYer + (r.collectedYer as number),
        outstandingYer: acc.outstandingYer + (r.outstandingYer as number),
        settledYer: acc.settledYer + (r.settledYer as number),
      }),
      { dueYer: 0, collectedYer: 0, outstandingYer: 0, settledYer: 0 },
    );
    return { data, totals: { ...totals, currency: 'YER' } };
  }

  /**
   * تقرير مالي قابل للمطابقة: مستحق الطلبات من أحدث شحنة لكل طلب،
   * والتحصيل/التسوية من دفتريهما، وإجمالي البائع وعمولته وصافيه
   * وردّ العميل والعكسيات من الدفتر المالي الموحّد.
   */
  async financialReport(query: Record<string, string | undefined>) {
    if (query.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(query.date)) {
      throw bad('INVALID_DATE', 'التاريخ غير صالح', 'Invalid date');
    }
    const [orders, shipments, collections, settlements, ledger] =
      await Promise.all([
        this.orders.listOrdersInternal(),
        this.repository.listShipments(),
        this.repository.listCollections(),
        this.repository.listSettlements(),
        this.repository.listFinancialLedger(),
      ]);
    const inDate = (iso: string) => !query.date || adenDay(iso) === query.date;
    const orderById = new Map(orders.map((o) => [o.id, o]));
    const latestByOrder = new Map<string, Shipment>();
    for (const shipment of shipments) {
      if (!latestByOrder.has(shipment.orderId)) {
        latestByOrder.set(shipment.orderId, shipment);
      }
    }
    const collectedByOrder = new Map<string, number>();
    for (const c of collections) {
      collectedByOrder.set(c.orderId, (collectedByOrder.get(c.orderId) ?? 0) + c.amountYer);
    }

    let ordersDueYer = 0;
    let outstandingYer = 0;
    let collectedForDueOrdersYer = 0;
    let deliveredSubtotalYer = 0;
    let deliveredDiscountYer = 0;
    let deliveredDeliveryFeeYer = 0;
    let deliveredTotalYer = 0;
    let deliveredSellerSubtotalYer = 0;
    const byDriver = new Map<string, Record<string, unknown>>();
    const driverRow = (driverUserId: string) => {
      if (!byDriver.has(driverUserId)) {
        byDriver.set(driverUserId, {
          driverUserId, dueYer: 0, collectedYer: 0, outstandingYer: 0,
          settledYer: 0, unsettledCollectedYer: 0, currency: 'YER',
        });
      }
      return byDriver.get(driverUserId)!;
    };
    for (const [orderId, shipment] of latestByOrder.entries()) {
      const order = orderById.get(orderId);
      if (!order || order.status === 'cancelled') continue;
      if (!inDate(shipment.createdAt)) continue;
      if (query.driverUserId && shipment.driverUserId !== query.driverUserId) continue;
      const collected = collectedByOrder.get(orderId) ?? 0;
      const outstanding = Math.max(0, shipment.codDueYer - collected);
      ordersDueYer += shipment.codDueYer;
      collectedForDueOrdersYer += collected;
      outstandingYer += outstanding;
      if (order.status === 'delivered') {
        deliveredSubtotalYer += order.subtotalYer;
        deliveredDiscountYer += order.discountYer;
        deliveredDeliveryFeeYer += order.deliveryFeeYer;
        deliveredTotalYer += order.totalYer;
        deliveredSellerSubtotalYer += order.items
          .filter((item) => !query.sellerId || item.sellerId === query.sellerId)
          .reduce((sum, item) => sum + item.lineTotalYer, 0);
      }
      const row = driverRow(shipment.driverUserId);
      row.dueYer = (row.dueYer as number) + shipment.codDueYer;
      row.outstandingYer = (row.outstandingYer as number) + outstanding;
    }
    let collectedYer = 0;
    for (const c of collections) {
      if (!inDate(c.createdAt)) continue;
      if (query.driverUserId && c.driverUserId !== query.driverUserId) continue;
      collectedYer += c.amountYer;
      const row = driverRow(c.driverUserId);
      row.collectedYer = (row.collectedYer as number) + c.amountYer;
    }
    let settledYer = 0;
    for (const s of settlements) {
      if (!inDate(s.createdAt)) continue;
      if (query.driverUserId && s.driverUserId !== query.driverUserId) continue;
      settledYer += s.amountYer;
      const row = driverRow(s.driverUserId);
      row.settledYer = (row.settledYer as number) + s.amountYer;
    }
    for (const row of byDriver.values()) {
      row.unsettledCollectedYer =
        (row.collectedYer as number) - (row.settledYer as number);
    }

    const bySeller = new Map<string, Record<string, unknown>>();
    const sellerRow = (sellerId: string) => {
      if (!bySeller.has(sellerId)) {
        bySeller.set(sellerId, {
          sellerId, grossYer: 0, commissionYer: 0, netPayableYer: 0,
          couponDiscountYer: 0, platformCouponDiscountYer: 0,
          couponDeliveryChargeYer: 0, platformCouponDeliveryCostYer: 0,
          currency: 'YER',
        });
      }
      return bySeller.get(sellerId)!;
    };
    let sellerGrossYer = 0;
    let commissionYer = 0;
    let sellerNetPayableYer = 0;
    let customerRefundDueYer = 0;
    let reversalsYer = 0;
    let ledgerCollectedYer = 0;
    let ledgerSettledYer = 0;
    let manualTransferReceivedYer = 0;
    let manualTransferReversedYer = 0;
    let manualTransferRefundPaidYer = 0;
    let customerRefundPaidYer = 0;
    let platformCouponDiscountCostYer = 0;
    let platformCouponDeliveryCostYer = 0;
    let sellerCouponDeliveryChargeYer = 0;
    for (const entry of ledger) {
      if (!inDate(entry.createdAt)) continue;
      const sellerScoped =
        entry.entryType === 'seller_gross_sale' ||
        entry.entryType === 'platform_commission' ||
        entry.entryType === 'seller_net_payable' ||
        (entry.entryType === 'reversal' && !!entry.sellerId);
      if (query.sellerId && sellerScoped && entry.sellerId !== query.sellerId) continue;
      if (
        query.driverUserId &&
        !sellerScoped &&
        entry.driverUserId !== query.driverUserId
      ) {
        continue;
      }
      if (
        query.driverUserId &&
        sellerScoped &&
        entry.driverUserId &&
        entry.driverUserId !== query.driverUserId
      ) {
        continue;
      }
      const originalType = String(entry.metadata.originalEntryType ?? '');
      if (entry.entryType === 'cod_collection') ledgerCollectedYer += entry.amountYer;
      if (entry.entryType === 'cod_settlement') ledgerSettledYer += -entry.amountYer;
      if (entry.entryType === 'customer_refund_due') customerRefundDueYer += entry.amountYer;
      if (entry.entryType === 'manual_transfer_received') manualTransferReceivedYer += entry.amountYer;
      if (entry.entryType === 'reversal' && originalType === 'manual_transfer_received') manualTransferReversedYer += -entry.amountYer;
      if (entry.entryType === 'manual_transfer_refund_paid') manualTransferRefundPaidYer += -entry.amountYer;
      if (entry.entryType === 'customer_refund_paid') customerRefundPaidYer += -entry.amountYer;
      if (entry.entryType === 'reversal') reversalsYer += entry.amountYer;
      if (entry.sellerId) {
        const row = sellerRow(entry.sellerId);
        if (entry.entryType === 'seller_gross_sale' || originalType === 'seller_gross_sale') {
          sellerGrossYer += entry.amountYer;
          row.grossYer = (row.grossYer as number) + entry.amountYer;
        }
        if (entry.entryType === 'platform_commission' || originalType === 'platform_commission') {
          commissionYer += entry.amountYer;
          row.commissionYer = (row.commissionYer as number) + entry.amountYer;
        }
        if (entry.entryType === 'seller_net_payable' || originalType === 'seller_net_payable') {
          sellerNetPayableYer += entry.amountYer;
          row.netPayableYer = (row.netPayableYer as number) + entry.amountYer;
        }
        if (entry.entryType === 'platform_coupon_discount' || originalType === 'platform_coupon_discount') {
          platformCouponDiscountCostYer += -entry.amountYer;
          row.platformCouponDiscountYer =
            (row.platformCouponDiscountYer as number) + -entry.amountYer;
        }
        if (entry.entryType === 'platform_coupon_delivery_cost' || originalType === 'platform_coupon_delivery_cost') {
          platformCouponDeliveryCostYer += -entry.amountYer;
          row.platformCouponDeliveryCostYer =
            (row.platformCouponDeliveryCostYer as number) + -entry.amountYer;
        }
        if (entry.entryType === 'coupon_delivery_fee_seller_charge' || originalType === 'coupon_delivery_fee_seller_charge') {
          sellerCouponDeliveryChargeYer += -entry.amountYer;
          row.couponDeliveryChargeYer =
            (row.couponDeliveryChargeYer as number) + -entry.amountYer;
        }
      }
    }

    let sellerCouponDiscountYer = 0;
    for (const order of orderById.values()) {
      if (order.status !== 'delivered' || !order.coupon) continue;
      if (!inDate(order.createdAt)) continue;
      for (const allocation of order.coupon.allocations) {
        if (allocation.bearer !== 'seller') continue;
        if (query.sellerId && allocation.sellerId !== query.sellerId) continue;
        sellerCouponDiscountYer += allocation.discountShareYer;
        const row = sellerRow(allocation.sellerId);
        row.couponDiscountYer =
          (row.couponDiscountYer as number) + allocation.discountShareYer;
      }
    }

    return {
      totals: {
        ordersDueYer,
        collectedYer,
        outstandingYer,
        settledYer,
        unsettledCollectedYer: collectedYer - settledYer,
        sellerGrossYer,
        commissionYer,
        sellerNetPayableYer,
        customerRefundDueYer,
        reversalsYer,
        collectedForDueOrdersYer,
        deliveredSubtotalYer,
        deliveredDiscountYer,
        deliveredDeliveryFeeYer,
        deliveredTotalYer,
        deliveredSellerSubtotalYer,
        manualTransferReceivedYer,
        manualTransferReversedYer,
        manualTransferRefundPaidYer,
        manualTransferHeldYer:
          manualTransferReceivedYer - manualTransferReversedYer,
        customerRefundPaidYer,
        platformCouponDiscountCostYer,
        platformCouponDeliveryCostYer,
        sellerCouponDeliveryChargeYer,
        sellerCouponDiscountYer,
        manualTransferRefundOutstandingYer:
          customerRefundDueYer - manualTransferRefundPaidYer - customerRefundPaidYer,
        currency: 'YER',
      },
      bySeller: [...bySeller.values()].sort((a, b) =>
        String(a.sellerId).localeCompare(String(b.sellerId)),
      ),
      byDriver: [...byDriver.values()].sort((a, b) =>
        String(a.driverUserId).localeCompare(String(b.driverUserId)),
      ),
      reconciliation: {
        ledgerCollectedMatchesCollections: ledgerCollectedYer === collectedYer,
        ledgerSettledMatchesSettlements: ledgerSettledYer === settledYer,
        sellerNetMatchesGrossMinusCommission:
          sellerNetPayableYer === sellerGrossYer - commissionYer,
        collectedPlusOutstandingMatchesDue:
          collectedForDueOrdersYer + outstandingYer === ordersDueYer,
        deliveredTotalMatchesComponents:
          deliveredSubtotalYer - deliveredDiscountYer + deliveredDeliveryFeeYer ===
          deliveredTotalYer,
        // بعد استرداد جزئي يقل إجمالي الدفتر الفعّال عن مسلّم أصلاً؛
        // لا يتجاوزه أبداً، والفرق هو إجمالي المردود الموثق.
        sellerGrossMatchesDeliveredSellerSubtotal:
          sellerGrossYer <= deliveredSellerSubtotalYer,
        manualTransferRefundPaidWithinDue:
          manualTransferRefundPaidYer + customerRefundPaidYer <= customerRefundDueYer,
        manualTransferReversedWithinReceived:
          manualTransferReversedYer <= manualTransferReceivedYer,
      },
      commissionAssumption:
        'Commission is configurable in commission_rules; seeded default is 0% and 0 YER until the owner approves a commercial rate. Since batch 19 coupon discount is allocated per seller in the order snapshot: a seller-borne discount reduces that seller gross and commission base, a platform-borne discount is a separate platform cost and never reduces seller payable; coupon free delivery is charged to its bearer. A fixed commission, when configured, is charged once per seller per delivered order.',
    };
  }

  // ---------- تتبع العميل والإشعارات ----------
  async customerTracking(actor: AuthPrincipal, orderId: string) {
    const order = await this.orders.getOrderInternal(orderId);
    if (!order || order.customerId !== actor.userId) {
      throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
    }
    const shipment = await this.latestShipment(order.id);
    let driverDisplayName: string | undefined;
    if (shipment) {
      const driver = await this.auth.findUserByIdInternal(shipment.driverUserId);
      driverDisplayName = driver?.nameAr?.split(' ')[0];
    }
    return {
      orderId: order.id, orderNumber: order.orderNumber, orderStatus: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus ?? null,
      governorateCode: order.governorateCode, districtCode: order.districtCode,
      totalYer: order.totalYer, currency: order.currency,
      timeline: order.auditLog.map((e) => ({ status: e.toStatus, at: e.at })),
      shipment: shipment
        ? {
            status: shipment.status, assignmentStatus: shipment.assignmentStatus,
            driverDisplayName, statusTimestamps: shipment.statusTimestamps,
            codDueYer: shipment.codDueYer, codCollectedYer: shipment.codCollectedYer,
            codOutstandingYer: Math.max(0, shipment.codDueYer - shipment.codCollectedYer),
            arrivalEtaMinutes: shipment.arrivalEtaMinutes ?? null,
            arrivalEtaUpdatedAt: shipment.arrivalEtaUpdatedAt ?? null,
            driverRating: shipment.driverRating ?? null,
            driverRatingTags: shipment.driverRatingTags ?? [],
            driverRatingAt: shipment.driverRatingAt ?? null,
            deliveryOtp: this.isActive(shipment) ? shipment.deliveryOtpPlainForCustomer : undefined,
          }
        : null,
    };
  }

  // ---------- عروض آمنة لكل دور ----------
  /**
   * عرض السائق بخصوصية مقلّصة (الدفعة 16): قبل قبول التعيين وبعد
   * انتهاء المهمة (تسليم/إرجاع/إلغاء/رفض) لا هاتف كامل ولا عنوان
   * تفصيلي ولا ملاحظات عميل — اسم أول وهاتف مقنّع وحيّ/مديرية فقط.
   * أثناء مهمة مقبولة نشطة يظهر ما يلزم التوصيل فعلياً وحده: هاتف
   * العميل وشارعه ومعلمه وملاحظاته. رمز التسليم لا يظهر أبداً،
   * ولا بيانات دفع/إيصال. عرض الإدارة كامل كما كان.
   */
  private driverShipmentView(shipment: Shipment, order: Order, fullContact = false) {
    const activeTask =
      shipment.assignmentStatus === 'accepted' &&
      !['delivered', 'returned', 'cancelled'].includes(shipment.status);
    const reveal = fullContact || activeTask;
    const fullName = order.addressSnapshot?.recipientName ?? order.customerName;
    const fullPhone = order.addressSnapshot?.phone ?? order.phone;
    const snap = order.addressSnapshot;
    return {
      id: shipment.id, orderId: order.id, orderNumber: order.orderNumber,
      providerCode: shipment.providerCode, isDemoProvider: shipment.isDemoProvider,
      assignmentStatus: shipment.assignmentStatus, assignmentNote: shipment.assignmentNote,
      rejectionReason: shipment.rejectionReason, status: shipment.status,
      statusTimestamps: shipment.statusTimestamps, failureReason: shipment.failureReason,
      paymentMethod: order.paymentMethod,
      deliveryWindow: order.deliveryWindow ?? null,
      customerName: reveal ? fullName : fullName.split(' ')[0],
      customerPhone: reveal ? fullPhone : maskPhone(fullPhone),
      contactRevealed: reveal,
      governorateCode: order.governorateCode, districtCode: order.districtCode,
      neighborhood: snap?.neighborhood,
      ...(reveal
        ? {
            address: order.address,
            addressSnapshot: snap
              ? {
                  recipientName: snap.recipientName, phone: snap.phone,
                  governorateCode: snap.governorateCode, districtCode: snap.districtCode,
                  neighborhood: snap.neighborhood, street: snap.street,
                  landmark: snap.landmark, notes: snap.notes,
                }
              : undefined,
            notes: order.notes,
            deliveryRetryPreference:
              order.deliveryRetryPreference ?? null,
            deliveryRetryNote: order.deliveryRetryNote ?? null,
            meetingPointNote: order.meetingPointNote ?? null,
            customerReadyAt: order.customerReadyAt ?? null,
            waitRequestMinutes: order.waitRequestMinutes ?? null,
            waitRequestNote: order.waitRequestNote ?? null,
            addressCorrectionUpdatedAt:
              order.addressCorrectionUpdatedAt ?? null,
            addressCorrectionLandmark:
              order.addressCorrectionLandmark ?? null,
            handlingInstructions: order.handlingInstructions ?? [],
            preparationDelays: order.preparationDelays ?? [],
            parcelDimensions: order.parcelDimensions ?? [],
            parcelSeals: order.parcelSeals ?? [],
            codTenderedYer: order.codTenderedYer ?? null,
            codChangeYer: order.codChangeYer ?? null,
            codAmountDueSnapshotYer:
              order.codAmountDueSnapshotYer ?? null,
            giftHidePrices: order.giftHidePrices ?? false,
            contactChannelPreference:
              order.contactChannelPreference ?? null,
          }
        : {}),
      items: order.items.map((i) => ({
        productId: i.productId, variantId: i.variantId, quantity: i.quantity,
        productNameAr: i.productNameAr, productNameEn: i.productNameEn,
        variantNameAr: i.variantNameAr, variantNameEn: i.variantNameEn,
      })),
      codDueYer: shipment.codDueYer, codCollectedYer: shipment.codCollectedYer,
      codOutstandingYer: Math.max(0, shipment.codDueYer - shipment.codCollectedYer),
      codSettledYer: shipment.codSettledYer,
      codUnsettledYer: Math.max(0, shipment.codCollectedYer - shipment.codSettledYer),
      codSettlementStatus: shipment.codSettlementStatus,
      codShortfallReason: shipment.codShortfallReason,
      parcelReceived: shipment.parcelReceivedAt !== undefined,
      parcelReceivedAt: shipment.parcelReceivedAt ?? null,
      parcelReceivedCount: shipment.parcelReceivedCount ?? null,
      parcelExpectedCount: shipment.parcelExpectedCount ?? null,
      parcelMismatch: shipment.parcelReceivedAt !== undefined
        && shipment.parcelReceivedCount !== shipment.parcelExpectedCount,
      arrivalEtaMinutes: shipment.arrivalEtaMinutes ?? null,
      arrivalEtaUpdatedAt: shipment.arrivalEtaUpdatedAt ?? null,
      arrivalEtaCount: shipment.arrivalEtaCount ?? 0,
      contactAttemptCount: shipment.contactAttemptCount ?? 0,
      lastContactOutcome: shipment.lastContactOutcome ?? null,
      lastContactAttemptAt: shipment.lastContactAttemptAt ?? null,
      deliveryCodeAttempts: shipment.deliveryOtpAttempts,
      deliveryCodeMaxAttempts: shipment.deliveryOtpMaxAttempts,
      currency: shipment.currency,
      proofPhotoKey: shipment.proofPhotoKey, signatureKey: shipment.signatureKey,
      proofStorage: shipment.proofPhotoKey || shipment.signatureKey ? 'demo_key_only' : undefined,
      createdAt: shipment.createdAt, updatedAt: shipment.updatedAt,
    };
  }

  private adminShipmentView(shipment: Shipment, order: Order) {
    return {
      ...this.driverShipmentView(shipment, order, true),
      driverUserId: shipment.driverUserId, providerRef: shipment.providerRef,
      driverRating: shipment.driverRating ?? null,
      driverRatingTags: shipment.driverRatingTags ?? [],
      driverRatingAt: shipment.driverRatingAt ?? null,
      driverRatingCount: shipment.driverRatingCount ?? 0,
      deliveryProofMethod: shipment.deliveryProofMethod, deliveryProofNote: shipment.deliveryProofNote,
      auditLog: shipment.auditLog,
    };
  }

  /**
   * ملخص نقد السائق لنفسه فقط (الدفعة 16) — عرض لا إجراء: التسوية
   * (توريد النقد للإدارة) إجراء إدارة فقط في
   * POST /admin/shipments/:id/settle، والسائق يرى مستحقه للتحصيل
   * ومحصّله والمسوّى والمتبقي بيده دون أي صلاحية تأكيد.
   * المرفوض/الملغي لا يدخل المجاميع.
   */
  async driverCodSummary(actor: AuthPrincipal) {
    const shipments = (await this.repository.findShipmentsByDriver(actor.userId))
      .filter((s) => s.assignmentStatus !== 'rejected' && s.assignmentStatus !== 'cancelled' && s.status !== 'cancelled')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const rows = shipments.map((s) => ({
      shipmentId: s.id, orderId: s.orderId, orderNumber: s.orderNumber,
      status: s.status, assignmentStatus: s.assignmentStatus,
      codDueYer: s.codDueYer, codCollectedYer: s.codCollectedYer,
      codOutstandingYer: Math.max(0, s.codDueYer - s.codCollectedYer),
      codSettledYer: s.codSettledYer,
      codUnsettledYer: Math.max(0, s.codCollectedYer - s.codSettledYer),
      codSettlementStatus: s.codSettlementStatus,
      codShortfallReason: s.codShortfallReason,
      createdAt: s.createdAt, updatedAt: s.updatedAt,
    }));
    const sum = (pick: (r: (typeof rows)[number]) => number) =>
      rows.reduce((acc, r) => acc + pick(r), 0);
    return {
      totals: {
        shipments: rows.length,
        activeTasks: shipments.filter((s) => this.isActive(s)).length,
        codDueYer: sum((r) => r.codDueYer),
        codCollectedYer: sum((r) => r.codCollectedYer),
        codOutstandingYer: sum((r) => r.codOutstandingYer),
        codSettledYer: sum((r) => r.codSettledYer),
        codUnsettledYer: sum((r) => r.codUnsettledYer),
        currency: 'YER' as const,
      },
      settlementBy: 'admin_only' as const,
      noteAr: 'تسوية النقد (توريد ما حصّلته للإدارة) تسجّلها الإدارة عند استلامها المبلغ؛ هنا ترى حالتك فقط ولا يمكنك تأكيد تسوية بنفسك',
      rows,
    };
  }
}

/** تقنيع هاتف: يبقى آخر رقمين فقط للتعرف، لا الرقم الكامل. */
function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const tail = digits.slice(-2);
  return `••••••${tail}`;
}
