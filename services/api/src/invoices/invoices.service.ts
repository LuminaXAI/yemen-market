import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { deliveryAdminRecipients } from '../driver-availability/availability-notifications';
import { csvCell } from '../inventory/csv';
import { ensureSuborders } from './suborder-ledger';

/**
 * الدفعة 44: طلبات فرعية لكل بائع وفواتير وإشعارات دائنة.
 * عزل خادمي صارم: عميل آخر 404، بائع آخر 403، إدارة بصلاحية
 * مالية مصنفة في خريطة الصلاحيات (فشل مغلق لغير المصنف).
 * إصدار الفاتورة مرة واحدة لكل فرعي برقم متسلسل ذري داخل
 * معاملة مقفلة على الفرعي؛ تزامن/إعادة إرسال يعيدان الفاتورة
 * نفسها. لا حذف ولا تعديل صامت: إبطال بسبب وتدقيق، وتصحيح
 * مالي بإشعار دائن لا يتجاوز إجمالي الفاتورة ولا يتكرر.
 */

type Tx = Prisma.TransactionClient;

const CREDIT_SOURCES = [
  'cancellation', 'return', 'refund', 'manual_correction',
] as const;

function err(status: HttpStatus, code: string, ar: string, en: string) {
  return bilingualError(status, code, ar, en);
}
function notFound() {
  return err(HttpStatus.NOT_FOUND, 'NOT_FOUND',
    'غير موجود', 'Not found');
}
function forbidden() {
  return err(HttpStatus.FORBIDDEN, 'FORBIDDEN',
    'ليست لديك صلاحية لهذا الإجراء',
    'You do not have permission for this action');
}

function maskPhone(phone: string): string {
  if (phone.length <= 6) return '•••';
  return `${phone.slice(0, 6)}•••${phone.slice(-3)}`;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function adenYear(date: Date): number {
  return Number(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Aden', year: 'numeric',
    }).format(date),
  );
}

interface SuborderRow {
  id: string; orderId: string; sellerId: string;
  suborderNumber: string; orderNumber: string;
  sellerNameAr: string | null; sellerNameEn: string | null;
  itemsSubtotalYer: number; couponDiscountShareYer: number;
  couponBearer: string | null; deliveryDiscountShareYer: number;
  loyaltyDiscountShareYer: number; deliveryFeeShareYer: number;
  totalYer: number; commissionRuleId: string | null;
  commissionPercentBps: number; commissionFixedYer: number;
  commissionYer: number; netPayableYer: number;
  paymentMethod: string; currency: string; isDemo: boolean;
  packedAt: Date | null; packedByUserId: string | null;
  packedItemCount: number | null; packedUnitCount: number | null;
  shortageReportedAt: Date | null;
  shortageItemCount: number | null; shortageUnitCount: number | null;
  handedOverAt: Date | null; handedOverByUserId: string | null;
  handedOverParcelCount: number | null;
  handedOverDriverUserId: string | null;
  readyForPickupAt: Date | null;
  readyForPickupByUserId: string | null;
  handlingCodes: string | null; handlingNote: string | null;
  handlingUpdatedAt: Date | null;
  handlingUpdatedByUserId: string | null;
  preparationDelayMinutes: number | null;
  preparationDelayReason: string | null;
  preparationDelayNote: string | null;
  preparationDelayCount: number;
  preparationDelayUpdatedAt: Date | null;
  preparationDelayByUserId: string | null;
  parcelWeightGrams: number | null;
  parcelLengthCm: number | null;
  parcelWidthCm: number | null;
  parcelHeightCm: number | null;
  parcelDimensionsUpdatedAt: Date | null;
  parcelDimensionsByUserId: string | null;
  parcelSealCode: string | null;
  parcelSealUpdatedAt: Date | null;
  parcelSealByUserId: string | null;
  createdAt: Date;
}

@Injectable()
export class InvoicesService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- عزل ونطاق ----------

  private assertCanAccess(
    user: AuthPrincipal,
    owner: { customerId: string; sellerId: string },
  ): void {
    if (user.role === 'admin') return;
    if (user.role === 'customer') {
      if (owner.customerId !== user.userId) throw notFound();
      return;
    }
    if (user.role === 'seller') {
      if (!user.sellerId || owner.sellerId !== user.sellerId) {
        throw forbidden();
      }
      return;
    }
    throw forbidden();
  }

  /** استكمال فرعيات طلب سابق للدفعة مرة واحدة بقفل صف الطلب. */
  private async ensureForOrder(orderId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
      if (rows.length === 0) return;
      await ensureSuborders(tx, orderId, new Date());
    });
  }

  /** استكمال محدود لطلبات النطاق بلا فرعيات (طلبات سابقة للدفعة). */
  private async ensureForScope(user: AuthPrincipal): Promise<void> {
    const where: Prisma.OrderWhereInput =
      user.role === 'customer'
        ? { customerId: user.userId }
        : user.role === 'seller'
          ? { items: { some: { sellerId: user.sellerId ?? '__none__' } } }
          : {};
    const orders = await this.prisma.order.findMany({
      where: { ...where, sellerSuborders: { none: {} } },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    for (const order of orders) await this.ensureForOrder(order.id);
  }

  // ---------- عروض ----------

  private async suborderView(
    row: SuborderRow,
    user: AuthPrincipal,
  ) {
    const [order, items, invoice, shipment, payment, refunds] =
      await Promise.all([
        this.prisma.order.findUnique({
          where: { id: row.orderId },
          select: {
            status: true, customerId: true, totalYer: true,
            createdAt: true, giftMessage: true,
            giftHidePrices: true, giftMessageUpdatedAt: true,
            substitutionPreference: true,
            substitutionPreferenceUpdatedAt: true,
          },
        }),
        this.prisma.orderItem.findMany({
          where: { suborderId: row.id },
          orderBy: { sortOrder: 'asc' },
        }),
        this.prisma.invoice.findUnique({
          where: { suborderId: row.id },
          select: { id: true, invoiceNumber: true, status: true },
        }),
        this.prisma.shipment.findFirst({
          where: { orderId: row.orderId },
          orderBy: { seq: 'desc' },
          select: {
            status: true, assignmentStatus: true,
            codCollectedYer: true, codDueYer: true,
          },
        }),
        this.prisma.orderPayment.findUnique({
          where: { orderId: row.orderId },
          select: { status: true },
        }),
        this.prisma.refund.aggregate({
          where: {
            orderId: row.orderId, sellerId: row.sellerId,
            status: { in: ['APPROVED', 'EXECUTED'] },
          },
          _sum: { amountYer: true },
        }),
      ]);
    const refundedYer = refunds._sum.amountYer ?? 0;
    const orderStatus = order?.status ?? 'pending_confirmation';
    // حالة فرعية مشتقة: لا آلة حالات جديدة ولا كسر لقائمة الطلب.
    let status: string = orderStatus;
    if (orderStatus !== 'cancelled' && refundedYer > 0) {
      status = refundedYer >= row.totalYer
        ? 'fully_refunded' : 'partially_refunded';
    }
    let paymentStatus: string;
    if (orderStatus === 'cancelled') paymentStatus = 'not_due';
    else if (row.paymentMethod === 'manual_transfer') {
      paymentStatus = payment?.status ?? 'PENDING_PAYMENT';
    } else if (
      shipment && shipment.codDueYer > 0
      && shipment.codCollectedYer >= shipment.codDueYer
    ) paymentStatus = 'paid';
    else if (shipment && shipment.codCollectedYer > 0) {
      paymentStatus = 'partially_paid';
    } else paymentStatus = 'unpaid';
    return {
      id: row.id,
      orderId: row.orderId,
      orderNumber: row.orderNumber,
      suborderNumber: row.suborderNumber,
      sellerId: row.sellerId,
      sellerNameAr: row.sellerNameAr,
      sellerNameEn: row.sellerNameEn,
      status,
      orderStatus,
      shipmentStatus: shipment?.status ?? null,
      paymentMethod: row.paymentMethod,
      paymentStatus,
      items: items.map((i) => ({
        id: i.id, productId: i.productId, variantId: i.variantId,
        productNameAr: i.productNameAr, productNameEn: i.productNameEn,
        variantNameAr: i.variantNameAr, variantNameEn: i.variantNameEn,
        quantity: i.quantity, unitPriceYer: i.unitPriceYer,
        lineTotalYer: i.lineTotalYer,
      })),
      itemsSubtotalYer: row.itemsSubtotalYer,
      couponDiscountShareYer: row.couponDiscountShareYer,
      couponBearer: row.couponBearer,
      deliveryDiscountShareYer: row.deliveryDiscountShareYer,
      loyaltyDiscountShareYer: row.loyaltyDiscountShareYer,
      deliveryFeeShareYer: row.deliveryFeeShareYer,
      totalYer: row.totalYer,
      commissionRuleId: row.commissionRuleId,
      commissionPercentBps: row.commissionPercentBps,
      commissionFixedYer: row.commissionFixedYer,
      commissionYer: row.commissionYer,
      netPayableYer: row.netPayableYer,
      refundedYer,
      packed: row.packedAt !== null,
      packedAt: row.packedAt?.toISOString() ?? null,
      packedItemCount: row.packedItemCount,
      packedUnitCount: row.packedUnitCount,
      shortageReportedAt:
        row.shortageReportedAt?.toISOString() ?? null,
      shortageItemCount: row.shortageItemCount,
      shortageUnitCount: row.shortageUnitCount,
      handedOver: row.handedOverAt !== null,
      handedOverAt: row.handedOverAt?.toISOString() ?? null,
      handedOverParcelCount: row.handedOverParcelCount,
      readyForPickup: row.readyForPickupAt !== null,
      readyForPickupAt: row.readyForPickupAt?.toISOString() ?? null,
      handlingCodes: row.handlingCodes
        ? row.handlingCodes.split(',').filter(Boolean) : [],
      handlingNote: row.handlingNote,
      handlingUpdatedAt: row.handlingUpdatedAt?.toISOString() ?? null,
      preparationDelayMinutes: row.preparationDelayMinutes,
      preparationDelayReason: row.preparationDelayReason,
      // خصوصية ملاحظة التأخير (169): العميل يرى المدة والسبب فقط.
      preparationDelayNote: user.role === 'customer'
        ? null : row.preparationDelayNote,
      preparationDelayCount: row.preparationDelayCount,
      preparationDelayUpdatedAt:
        row.preparationDelayUpdatedAt?.toISOString() ?? null,
      // خصوصية أبعاد الطرود (171): العميل لا يراها.
      parcelWeightGrams: user.role === 'customer'
        ? null : row.parcelWeightGrams,
      parcelLengthCm: user.role === 'customer'
        ? null : row.parcelLengthCm,
      parcelWidthCm: user.role === 'customer'
        ? null : row.parcelWidthCm,
      parcelHeightCm: user.role === 'customer'
        ? null : row.parcelHeightCm,
      parcelDimensionsUpdatedAt: user.role === 'customer'
        ? null
        : row.parcelDimensionsUpdatedAt?.toISOString() ?? null,
      // خصوصية ختم الطرود (174): العميل لا يراه.
      parcelSealCode: user.role === 'customer'
        ? null : row.parcelSealCode,
      parcelSealUpdatedAt: user.role === 'customer'
        ? null
        : row.parcelSealUpdatedAt?.toISOString() ?? null,
      giftMessage: order?.giftMessage ?? null,
      giftHidePrices: order?.giftHidePrices ?? false,
      giftMessageUpdatedAt:
        order?.giftMessageUpdatedAt?.toISOString() ?? null,
      substitutionPreference:
        order?.substitutionPreference ?? null,
      substitutionPreferenceUpdatedAt:
        order?.substitutionPreferenceUpdatedAt?.toISOString() ?? null,
      currency: row.currency,
      isDemo: row.isDemo,
      demoLabelAr: row.isDemo ? 'تجريبي موسوم — ليس بيعاً حقيقياً' : null,
      invoice: invoice
        ? {
            id: invoice.id, invoiceNumber: invoice.invoiceNumber,
            status: invoice.status,
          }
        : null,
      createdAt: row.createdAt.toISOString(),
      orderCreatedAt: order?.createdAt.toISOString() ?? null,
      viewerRole: user.role,
    };
  }

  private invoiceView(
    invoice: Prisma.InvoiceGetPayload<{
      include: { lines: true; creditNotes: true };
    }>,
    user: AuthPrincipal,
    replayed = false,
  ) {
    const creditedYer = invoice.creditNotes.reduce(
      (a, c) => a + c.amountYer, 0,
    );
    const isSeller = user.role === 'seller';
    return {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      suborderId: invoice.suborderId,
      orderId: invoice.orderId,
      orderNumber: invoice.orderNumber,
      suborderNumber: invoice.suborderNumber,
      sellerId: invoice.sellerId,
      sellerNameAr: invoice.sellerNameAr,
      sellerNameEn: invoice.sellerNameEn,
      customerName: invoice.customerName,
      // خصوصية: البائع لا يرى هاتف العميل ولا عنوانه التفصيلي.
      customerPhone: isSeller
        ? maskPhone(invoice.customerPhone) : invoice.customerPhone,
      governorateCode: invoice.governorateCode,
      districtCode: invoice.districtCode,
      address: isSeller ? null : invoice.address,
      status: invoice.status,
      paymentMethod: invoice.paymentMethod,
      lines: [...invoice.lines]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((l) => ({
          id: l.id, productId: l.productId, variantId: l.variantId,
          productNameAr: l.productNameAr,
          productNameEn: l.productNameEn,
          variantNameAr: l.variantNameAr,
          variantNameEn: l.variantNameEn,
          quantity: l.quantity, unitPriceYer: l.unitPriceYer,
          lineTotalYer: l.lineTotalYer,
        })),
      itemsSubtotalYer: invoice.itemsSubtotalYer,
      couponDiscountShareYer: invoice.couponDiscountShareYer,
      couponBearer: invoice.couponBearer,
      deliveryDiscountShareYer: invoice.deliveryDiscountShareYer,
      loyaltyDiscountShareYer: invoice.loyaltyDiscountShareYer,
      deliveryFeeShareYer: invoice.deliveryFeeShareYer,
      totalYer: invoice.totalYer,
      commissionRuleId: invoice.commissionRuleId,
      commissionPercentBps: invoice.commissionPercentBps,
      commissionFixedYer: invoice.commissionFixedYer,
      commissionYer: invoice.commissionYer,
      netPayableYer: invoice.netPayableYer,
      creditedYer,
      balanceYer: invoice.totalYer - creditedYer,
      currency: invoice.currency,
      isDemo: invoice.isDemo,
      demoLabelAr: invoice.isDemo
        ? 'فاتورة تجريبية موسومة — ليست فاتورة بيع حقيقي' : null,
      issuedByRole: invoice.issuedByRole,
      issuedAt: invoice.issuedAt.toISOString(),
      voidReason: invoice.voidReason,
      voidedAt: invoice.voidedAt?.toISOString() ?? null,
      creditNotes: invoice.creditNotes.map((c) => ({
        id: c.id, creditNoteNumber: c.creditNoteNumber,
        amountYer: c.amountYer, reason: c.reason,
        sourceType: c.sourceType, sourceRef: c.sourceRef,
        isDemo: c.isDemo,
        demoLabelAr: c.isDemo ? 'إشعار دائن تجريبي موسوم' : null,
        issuedByRole: c.issuedByRole,
        createdAt: c.createdAt.toISOString(),
      })),
      ...(replayed ? { replayed: true } : {}),
    };
  }

  private async loadInvoice(id: string) {
    return this.prisma.invoice.findUnique({
      where: { id },
      include: {
        lines: { orderBy: { sortOrder: 'asc' } },
        creditNotes: { orderBy: { seq: 'asc' } },
      },
    });
  }

  // ---------- طلبات فرعية ----------

  async listSuborders(
    user: AuthPrincipal,
    query: { orderId?: string; sellerId?: string; isDemo?: string },
  ) {
    if (query.orderId) {
      const order = await this.prisma.order.findUnique({
        where: { id: query.orderId },
        select: { customerId: true },
      });
      if (!order) throw notFound();
      if (user.role === 'customer' && order.customerId !== user.userId) {
        throw notFound();
      }
      await this.ensureForOrder(query.orderId);
    } else {
      await this.ensureForScope(user);
    }
    const where: Prisma.SellerSuborderWhereInput = {};
    if (query.orderId) where.orderId = query.orderId;
    if (user.role === 'customer') {
      where.order = { customerId: user.userId };
    } else if (user.role === 'seller') {
      where.sellerId = user.sellerId ?? '__none__';
    } else if (query.sellerId) {
      where.sellerId = query.sellerId;
    }
    if (query.isDemo === 'true') where.isDemo = true;
    if (query.isDemo === 'false') where.isDemo = false;
    const rows = await this.prisma.sellerSuborder.findMany({
      where, orderBy: { seq: 'desc' }, take: 200,
    });
    // بائع يطلب فرعيات طلب لا يملك فيه شيئاً: قائمة فارغة بعزل،
    // وطلب فرعي محدد لبائع آخر 403 في getSuborder.
    return Promise.all(rows.map((r) => this.suborderView(r, user)));
  }

  async getSuborder(user: AuthPrincipal, id: string) {
    let row = await this.prisma.sellerSuborder.findUnique({
      where: { id },
    });
    if (!row) throw notFound();
    const order = await this.prisma.order.findUnique({
      where: { id: row.orderId }, select: { customerId: true },
    });
    this.assertCanAccess(user, {
      customerId: order?.customerId ?? '', sellerId: row.sellerId,
    });
    row = await this.prisma.sellerSuborder.findUniqueOrThrow({
      where: { id },
    });
    return this.suborderView(row, user);
  }


  /**
   * الدفعة 156: تأكيد تعبئة البائع لفرعيه بكميات
   * مطابقة تماماً قبل خروج الشحنة. فحص الكود:
   * فرعيات وفواتير قائمة بلا حالة تعبئة. بائع
   * مالك نشط وحده (غيره/الغائب 404 موحد في هذا
   * المسار)، جسم صارم يغطي كل عناصر الفرعي مرة
   * واحدة وبكمية الطلب نفسها، طلب confirmed/
   * preparing وشحنة قبل الاستلام. إعادة مطابقة
   * alreadyPacked بلا تدقيق ثانٍ، وقفل صف
   * الفرعي يسلسل التزامن. سجل تشغيلي فقط:
   * لا بوابة إلزامية لتعيين السائق في هذه
   * الدفعة حتى لا تُكسر التدفقات القائمة.
   */
  async packSuborder(user: AuthPrincipal, id: string, body: unknown) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PACKING_BODY',
        'جسم التعبئة كائن {items}', 'Packing body must be {items}');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'items') {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    if (!Array.isArray(dto.items) || dto.items.length === 0
      || dto.items.length > 200) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PACKING_ITEMS',
        'عناصر التعبئة قائمة غير فارغة حتى 200 عنصر',
        'Packing items must be a non-empty list up to 200');
    }
    const packed = new Map<string, number>();
    for (const raw of dto.items) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_PACKING_ITEM',
          'عنصر التعبئة كائن', 'Packing item must be an object');
      }
      const item = raw as Record<string, unknown>;
      for (const key of Object.keys(item)) {
        if (!['orderItemId', 'packedQuantity'].includes(key)) {
          throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
            `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
        }
      }
      if (typeof item.orderItemId !== 'string'
        || !item.orderItemId.trim()
        || item.orderItemId.length > 200
        || typeof item.packedQuantity !== 'number'
        || !Number.isInteger(item.packedQuantity)
        || item.packedQuantity < 0
        || item.packedQuantity > 100000) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_PACKING_ITEM',
          'معرف عنصر وكمية صحيحة غير سالبة مطلوبان',
          'Item id and a non-negative integer quantity are required');
      }
      if (packed.has(item.orderItemId)) {
        throw err(HttpStatus.BAD_REQUEST, 'DUPLICATE_PACKING_ITEM',
          'عنصر تعبئة مكرر', 'Duplicate packing item');
      }
      packed.set(item.orderItemId, item.packedQuantity);
    }
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; packed_at: Date | null;
        packed_item_count: number | null;
        packed_unit_count: number | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "packed_at",
              "packed_item_count", "packed_unit_count"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      const items = await tx.orderItem.findMany({
        where: { suborderId: sub.id },
        select: { id: true, quantity: true },
        orderBy: { sortOrder: 'asc' },
      });
      const exact = items.length === packed.size
        && items.every((i) => packed.get(i.id) === i.quantity);
      if (sub.packed_at) {
        if (!exact) {
          throw err(HttpStatus.CONFLICT, 'SUBORDER_ALREADY_PACKED',
            'الفرعي معبأ أصلاً بكميات مختلفة',
            'Suborder is already packed with different quantities');
        }
        return {
          suborderId: sub.id,
          suborderNumber: sub.suborder_number,
          packed: true,
          packedAt: sub.packed_at.toISOString(),
          packedItemCount: sub.packed_item_count,
          packedUnitCount: sub.packed_unit_count,
          alreadyPacked: true,
        };
      }
      if (!exact) {
        throw err(HttpStatus.BAD_REQUEST, 'PACKING_QUANTITY_MISMATCH',
          'كميات التعبئة يجب أن تغطي كل عناصر الفرعي مرة واحدة وتساوي كميات الطلب تماماً',
          'Packed quantities must cover every suborder item once and exactly match ordered quantities');
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id }, select: { status: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' }, select: { status: true },
      });
      const shipped = shipment && ['picked_up', 'on_the_way',
        'arrived', 'delivered', 'returned'].includes(shipment.status);
      if (!order
        || !['confirmed', 'preparing'].includes(order.status)
        || shipped) {
        throw err(HttpStatus.CONFLICT, 'SUBORDER_PACKING_LOCKED',
          'التعبئة لطلب مؤكد أو قيد التجهيز قبل استلام الشحنة فقط',
          'Packing is only for confirmed/preparing orders before pickup');
      }
      const unitCount = items.reduce((a, i) => a + i.quantity, 0);
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          packedAt: now,
          packedByUserId: user.userId,
          packedItemCount: items.length,
          packedUnitCount: unitCount,
        },
      });
      await tx.invoiceAuditLog.create({
        data: {
          id: randomUUID(),
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_packed',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            itemCount: items.length,
            unitCount,
          },
          at: now,
        },
      });
      return {
        suborderId: sub.id,
        suborderNumber: sub.suborder_number,
        packed: true,
        packedAt: now.toISOString(),
        packedItemCount: items.length,
        packedUnitCount: unitCount,
        alreadyPacked: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
    return result;
  }

  /**
   * الدفعة 157: بلاغ نقص عنصر من البائع قبل التعبئة.
   * فحص الكود: التعبئة (156) تشترط كميات مطابقة،
   * فبائع تنقصه كمية لا قناة له إلا الدعم العام.
   * بائع مالك نشط وحده (غيره/الغائب 404 موحد)،
   * جسم صارم {items:[{orderItemId,
   * availableQuantity}], note?, idempotencyKey}،
   * كل عنصر مذكور متاحه أقل من المطلوب فعلاً.
   * ينشئ مهمة تشغيل operations مرتبطة بالطلب
   * وتدقيقي مهمة وفرعي بعدّادات فقط وإشعار
   * Outbox لإدارة delivery:read داخل معاملة
   * واحدة، بلا تغيير طلب أو مخزون أو مال أو
   * إلغاء تلقائي. إعادة بالمفتاح نفسه ترجع
   * المهمة الأصلية، ومفتاح لبلاغ مختلف 409.
   */
  async reportSuborderShortage(
    user: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_SHORTAGE_BODY',
        'جسم بلاغ النقص كائن {items, note?, idempotencyKey}',
        'Shortage body must be {items, note?, idempotencyKey}');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!['items', 'note', 'idempotencyKey'].includes(key)) {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    if (!Array.isArray(dto.items) || dto.items.length === 0
      || dto.items.length > 200) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_SHORTAGE_ITEMS',
        'عناصر النقص قائمة غير فارغة حتى 200 عنصر',
        'Shortage items must be a non-empty list up to 200');
    }
    const available = new Map<string, number>();
    for (const raw of dto.items) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_SHORTAGE_ITEM',
          'عنصر النقص كائن', 'Shortage item must be an object');
      }
      const item = raw as Record<string, unknown>;
      for (const key of Object.keys(item)) {
        if (!['orderItemId', 'availableQuantity'].includes(key)) {
          throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
            `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
        }
      }
      if (typeof item.orderItemId !== 'string'
        || !item.orderItemId.trim()
        || item.orderItemId.length > 200
        || typeof item.availableQuantity !== 'number'
        || !Number.isInteger(item.availableQuantity)
        || item.availableQuantity < 0
        || item.availableQuantity > 100000) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_SHORTAGE_ITEM',
          'معرف عنصر وكمية متاحة صحيحة غير سالبة مطلوبان',
          'Item id and a non-negative integer available quantity are required');
      }
      if (available.has(item.orderItemId)) {
        throw err(HttpStatus.BAD_REQUEST, 'DUPLICATE_SHORTAGE_ITEM',
          'عنصر نقص مكرر', 'Duplicate shortage item');
      }
      available.set(item.orderItemId, item.availableQuantity);
    }
    let note: string | null = null;
    if (dto.note !== undefined && dto.note !== null) {
      if (typeof dto.note !== 'string') {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_SHORTAGE_NOTE',
          'ملاحظة النقص نص أو null',
          'Shortage note must be text or null');
      }
      const trimmed = dto.note.trim();
      if (trimmed.length > 500
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_SHORTAGE_NOTE',
          'ملاحظة النقص حتى 500 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Shortage note is up to 500 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    }
    if (typeof dto.idempotencyKey !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/
        .test(dto.idempotencyKey.trim())) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_IDEMPOTENCY_KEY',
        'مفتاح عدم تكرار صالح مطلوب لبلاغ النقص',
        'A valid idempotency key is required for a shortage report');
    }
    const key = dto.idempotencyKey.trim();
    const namespacedKey =
      `seller-suborder-shortage:${user.userId}:${key}`;
    const sortedItems = [...available.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]));
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([id, sortedItems, note]))
      .digest('hex').slice(0, 32);
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${namespacedKey}))`;
      const existing = await tx.opsTask.findUnique({
        where: { createIdempotencyKey: namespacedKey },
      });
      if (existing) {
        if (existing.createdByUserId !== user.userId
          || existing.createFingerprint !== fingerprint) {
          throw err(HttpStatus.CONFLICT, 'IDEMPOTENCY_KEY_REUSED',
            'مفتاح عدم التكرار مستخدم لبلاغ مختلف',
            'Idempotency key was used for a different report');
        }
        return { task: existing, alreadyReported: true };
      }
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; order_number: string;
        is_demo: boolean; packed_at: Date | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "order_number",
              "is_demo", "packed_at"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      const items = await tx.orderItem.findMany({
        where: { suborderId: sub.id },
        select: {
          id: true, quantity: true,
          productNameAr: true, productNameEn: true,
        },
        orderBy: { sortOrder: 'asc' },
      });
      const byId = new Map(items.map((i) => [i.id, i]));
      const lines: Array<{
        name: string; ordered: number; availableQty: number;
      }> = [];
      for (const [itemId, qty] of sortedItems) {
        const item = byId.get(itemId);
        if (!item || qty >= item.quantity) {
          throw err(HttpStatus.BAD_REQUEST,
            'SHORTAGE_QUANTITY_INVALID',
            'كل عنصر مذكور يجب أن يكون من الفرعي ومتاحه أقل من المطلوب فعلاً',
            'Every listed item must belong to the suborder with available below ordered');
        }
        lines.push({
          name: item.productNameAr ?? item.productNameEn ?? 'منتج',
          ordered: item.quantity, availableQty: qty,
        });
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id }, select: { status: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' }, select: { status: true },
      });
      const shipped = shipment && ['picked_up', 'on_the_way',
        'arrived', 'delivered', 'returned'].includes(shipment.status);
      if (!order
        || !['confirmed', 'preparing'].includes(order.status)
        || sub.packed_at || shipped) {
        throw err(HttpStatus.CONFLICT, 'SHORTAGE_REPORT_LOCKED',
          'بلاغ النقص لطلب مؤكد أو قيد التجهيز قبل التعبئة والاستلام فقط',
          'Shortage reports are only before packing and pickup');
      }
      const shortageUnits = lines.reduce(
        (a, l) => a + (l.ordered - l.availableQty), 0);
      const detail = lines.map((l) =>
        `${l.name}: مطلوب ${l.ordered}، متاح ${l.availableQty}`)
        .join('؛ ');
      const task = await tx.opsTask.create({
        data: {
          id: randomUUID(),
          title: `نقص عنصر عند البائع — طلب ${sub.order_number}`,
          description: note
            ? `${detail}. ملاحظة البائع: ${note}`
            : `${detail}. بلاغ بائع بلا ملاحظة إضافية.`,
          category: 'operations',
          priority: 'high',
          status: 'open',
          entityType: 'order',
          entityId: sub.order_id,
          entityRef: sub.order_number,
          isDemo: sub.is_demo,
          createdByUserId: user.userId,
          createIdempotencyKey: namespacedKey,
          createFingerprint: fingerprint,
          createdAt: now,
          updatedAt: now,
        },
      });
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          shortageReportedAt: now,
          shortageItemCount: lines.length,
          shortageUnitCount: shortageUnits,
        },
      });
      await tx.opsTaskAuditLog.create({
        data: {
          id: randomUUID(),
          taskId: task.id,
          action: 'task_created',
          actorUserId: user.userId,
          actorRole: 'seller',
          fromStatus: null,
          toStatus: 'open',
          metadata: {
            category: 'operations', priority: 'high',
            entityType: 'order', entityRef: sub.order_number,
            isDemo: task.isDemo, suborderId: sub.id,
            shortageItemCount: lines.length,
            shortageUnitCount: shortageUnits,
          },
          at: now,
        },
      });
      await tx.invoiceAuditLog.create({
        data: {
          id: randomUUID(),
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_shortage_reported',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            shortageItemCount: lines.length,
            shortageUnitCount: shortageUnits,
            taskId: task.id,
          },
          at: now,
        },
      });
      const recipients = await deliveryAdminRecipients(tx);
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:seller_suborder_shortage:${task.id}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'ops_task',
              aggregateId: task.id,
              eventType: 'seller_suborder_shortage',
              recipientUserId: r.id,
              recipientRole: 'admin',
              orderId: sub.order_id,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: 'admin',
                type: 'seller_suborder_shortage',
                titleAr:
                  `بلاغ نقص عنصر عند البائع — طلب ${sub.order_number}`,
                titleEn:
                  `Seller item shortage — order ${sub.order_number}`,
                bodyAr:
                  'أنشأ البائع مهمة تشغيل مرتبطة بالطلب '
                  + 'دون تغيير حالة الطلب أو المخزون أو المال.',
                bodyEn:
                  'The seller created an ops task linked '
                  + 'to the order; order, stock and money are unchanged.',
                orderId: sub.order_id,
                orderNumber: sub.order_number,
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
    return {
      taskId: result.task.id,
      suborderId: id,
      orderId: result.task.entityId,
      orderNumber: result.task.entityRef,
      priority: result.task.priority,
      status: result.task.status,
      isDemo: result.task.isDemo,
      alreadyReported: result.alreadyReported,
      createdAt: result.task.createdAt.toISOString(),
    };
  }


  /**
   * الدفعة 160: إشارة جاهزية البائع للاستلام بعد
   * التعبئة. فحص الكود: تعبئة (156) وتسليم طرود
   * لسائق معيّن مقبول (159) قائمان، لكن لا إشارة
   * من البائع أنه جاهز للاستلام قبل تعيين/قبول
   * سائق تصل الإدارة لتعيين سائق. بائع مالك نشط
   * وحده (غيره/الغائب 404 موحد)، جسم صارم {}
   * فارغ، فرعي معبأ وطلب confirmed/preparing
   * قبل التسليم والاستلام. تدقيق فرعي بعدّادات
   * وإشعار Outbox داخلي لإدارة delivery:read
   * وللسائق المعيّن المقبول إن وجد داخل معاملة
   * واحدة بقفل صف الفرعي. إشارة فقط: لا تعيين
   * سائق ولا تغيير حالة أو مخزون أو مال. إعادة
   * alreadyReady بلا أثر ثانٍ ولو بعد التسليم.
   */
  async markReadyForPickup(user: AuthPrincipal, id: string, body: unknown) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_READY_BODY',
        'جسم إشارة الجاهزية كائن فارغ {}',
        'Ready body must be an empty object {}');
    }
    for (const key of Object.keys(body as Record<string, unknown>)) {
      throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
        `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; order_number: string;
        packed_at: Date | null; packed_unit_count: number | null;
        handed_over_at: Date | null;
        ready_for_pickup_at: Date | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "order_number", "packed_at",
              "packed_unit_count", "handed_over_at",
              "ready_for_pickup_at"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      if (sub.ready_for_pickup_at) {
        return {
          suborderId: sub.id,
          suborderNumber: sub.suborder_number,
          readyForPickup: true,
          readyForPickupAt: sub.ready_for_pickup_at.toISOString(),
          alreadyReady: true,
        };
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id }, select: { status: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      const shipped = shipment && ['picked_up', 'on_the_way',
        'arrived', 'delivery_failed', 'delivered', 'returned']
        .includes(shipment.status);
      if (!sub.packed_at || sub.handed_over_at || !order
        || !['confirmed', 'preparing'].includes(order.status)
        || shipped) {
        throw err(HttpStatus.CONFLICT, 'READY_NOT_ALLOWED',
          'إشارة الجاهزية لفرعي معبأ قبل تسليم الطرود واستلام الشحنة فقط',
          'Ready signal is only for a packed suborder before handover and pickup');
      }
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          readyForPickupAt: now,
          readyForPickupByUserId: user.userId,
        },
      });
      const auditId = randomUUID();
      await tx.invoiceAuditLog.create({
        data: {
          id: auditId,
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_ready_for_pickup',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            packedUnitCount: sub.packed_unit_count,
            shipmentId: shipment?.id ?? null,
          },
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          && shipment.status === 'assigned'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:suborder_ready_for_pickup:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'seller_suborder',
              aggregateId: sub.id,
              eventType: 'suborder_ready_for_pickup',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: sub.order_id,
              shipmentId: shipment?.id ?? null,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'suborder_ready_for_pickup',
                titleAr:
                  `فرعي جاهز للاستلام — طلب ${sub.order_number}`,
                titleEn:
                  `Suborder ready for pickup — order ${sub.order_number}`,
                bodyAr:
                  'أعلن البائع جاهزية فرعيه المعبأ للاستلام؛ '
                  + 'إشارة تشغيل لا تعيين سائق ولا تغيير حالة.',
                bodyEn:
                  'The seller signalled a packed suborder is '
                  + 'ready for pickup; an operational signal, '
                  + 'not a driver assignment or status change.',
                orderId: sub.order_id,
                orderNumber: sub.order_number,
                shipmentId: shipment?.id ?? null,
                linkPath: r.role === 'admin' ? '/orders' : '/shipments',
                entityType: 'seller_suborder',
                entityId: sub.id,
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
        suborderId: sub.id,
        suborderNumber: sub.suborder_number,
        readyForPickup: true,
        readyForPickupAt: now.toISOString(),
        alreadyReady: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 167: تعليمات مناولة البائع لطرود
   * فرعيه قبل تسليمها. فحص الكود: تعبئة (156)
   * وتسليم طرود (159) قائمان، لكن إعلان قابلية
   * الكسر/الوضع العمودي/التبريد/الثقل/منع
   * التكديس للسائق لم يكن موجوداً. بائع مالك
   * نشط وحده (غيره/الغائب 404 موحد)، جسم صارم
   * {codes, note?} برموز معلنة بلا تكرار وملاحظة
   * اختيارية حتى 300 حرف بلا HTML أو رابط أو
   * هاتف، طلب confirmed/preparing قبل تسليم
   * الطرود واستلام الشحنة. تدقيق فرعي برموز فقط
   * بلا نص ملاحظة وإشعار Outbox داخلي لإدارة
   * delivery:read وللسائق المعيّن المقبول إن وجد
   * داخل معاملة واحدة بقفل صف الفرعي. إرشاد فقط:
   * لا رسم ولا تغيير حالة أو مخزون أو مال. إعادة
   * مطابقة alreadyRecorded بلا أثر ثانٍ، وتغييرها
   * مسموح قبل التسليم.
   */
  async setHandlingInstructions(
    user: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_HANDLING_BODY',
        'جسم تعليمات المناولة كائن {codes, note?}',
        'Handling body must be {codes, note?}');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!['codes', 'note'].includes(key)) {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const allowed = [
      'fragile', 'keep_upright', 'cold_chain', 'heavy', 'no_stack',
    ];
    if (!Array.isArray(dto.codes) || dto.codes.length === 0
      || dto.codes.length > allowed.length
      || dto.codes.some((c) => typeof c !== 'string'
        || !allowed.includes(c))
      || new Set(dto.codes).size !== dto.codes.length) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_HANDLING_CODES',
        'رموز المناولة قائمة غير فارغة بلا تكرار من الرموز المعلنة',
        'Handling codes must be a non-empty duplicate-free list of declared codes');
    }
    const codes = allowed.filter((c) =>
      (dto.codes as string[]).includes(c));
    let note: string | null = null;
    if (dto.note !== undefined && dto.note !== null) {
      if (typeof dto.note !== 'string') {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_HANDLING_NOTE',
          'ملاحظة المناولة نص أو null',
          'Handling note must be text or null');
      }
      const trimmed = dto.note.trim();
      if (trimmed.length > 300
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_HANDLING_NOTE',
          'ملاحظة المناولة حتى 300 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Handling note is up to 300 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    }
    const codesText = codes.join(',');
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; order_number: string;
        handed_over_at: Date | null;
        handling_codes: string | null;
        handling_note: string | null;
        handling_updated_at: Date | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "order_number",
              "handed_over_at", "handling_codes",
              "handling_note", "handling_updated_at"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      if (sub.handling_codes === codesText
        && (sub.handling_note ?? null) === note) {
        return {
          suborderId: sub.id,
          suborderNumber: sub.suborder_number,
          codes,
          note,
          handlingUpdatedAt:
            sub.handling_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id }, select: { status: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      const shipped = shipment && ['picked_up', 'on_the_way',
        'arrived', 'delivery_failed', 'delivered', 'returned']
        .includes(shipment.status);
      if (!order || sub.handed_over_at
        || !['confirmed', 'preparing'].includes(order.status)
        || shipped) {
        throw err(HttpStatus.CONFLICT, 'HANDLING_LOCKED',
          'تعليمات المناولة لطلب مؤكد أو قيد التجهيز قبل تسليم الطرود والاستلام فقط',
          'Handling instructions are only before parcel handover and pickup');
      }
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          handlingCodes: codesText,
          handlingNote: note,
          handlingUpdatedAt: now,
          handlingUpdatedByUserId: user.userId,
        },
      });
      const auditId = randomUUID();
      await tx.invoiceAuditLog.create({
        data: {
          id: auditId,
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_handling_instructions',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            codes,
            shipmentId: shipment?.id ?? null,
          },
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:suborder_handling:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'seller_suborder',
              aggregateId: sub.id,
              eventType: 'suborder_handling_instructions',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: sub.order_id,
              shipmentId: shipment?.id ?? null,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'suborder_handling_instructions',
                titleAr:
                  `تعليمات مناولة طرود — طلب ${sub.order_number}`,
                titleEn:
                  `Parcel handling instructions — order ${sub.order_number}`,
                bodyAr:
                  'أعلن البائع تعليمات مناولة لطرود فرعيه قبل '
                  + 'التسليم؛ تظهر في عرض الطلب/المهمة، بلا '
                  + 'رسم أو تغيير حالة.',
                bodyEn:
                  'The seller declared parcel handling '
                  + 'instructions before handover; they show '
                  + 'on the order/task view, with no fee or '
                  + 'status change.',
                orderId: sub.order_id,
                orderNumber: sub.order_number,
                shipmentId: shipment?.id ?? null,
                linkPath: r.role === 'admin' ? '/orders' : '/shipments',
                entityType: 'seller_suborder',
                entityId: sub.id,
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
        suborderId: sub.id,
        suborderNumber: sub.suborder_number,
        codes,
        note,
        handlingUpdatedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 169: إشعار تأخير تجهيز البائع قبل
   * التعبئة. فحص الكود: تعبئة (156) وبلاغ نقص
   * (157) وجاهزية (160) قائمة، لكن إعلان مدة
   * تأخير متوقعة وسببها للعميل والإدارة لم يكن
   * موجوداً. بائع مالك نشط وحده (غيره/الغائب
   * 404 موحد)، جسم صارم {minutes, reasonCode,
   * note?} بدقائق 30/60/120/240 وسبب معلن
   * وملاحظة آمنة حتى 300 حرف، طلب مؤكد/قيد
   * التجهيز قبل التعبئة والتسليم والاستلام.
   * تقدير معلن لا وعد موعد ولا رسم ولا تغيير
   * حالة؛ تدقيق فرعي بمدة وسبب بلا نص ملاحظة
   * وإشعار Outbox داخلي للعميل وإدارة
   * delivery:read والسائق المقبول إن وجد داخل
   * معاملة واحدة بقفل صف الفرعي. العميل يرى
   * المدة والسبب لا الملاحظة. إعادة مطابقة
   * alreadyRecorded بلا أثر ثانٍ، وتحديثه مسموح
   * قبل التعبئة بعدّاد.
   */
  async reportPreparationDelay(
    user: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PREPARATION_DELAY_BODY',
        'جسم إشعار التأخير كائن {minutes, reasonCode, note?}',
        'Preparation delay body must be {minutes, reasonCode, note?}');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!['minutes', 'reasonCode', 'note'].includes(key)) {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const reasons = {
      stock_check: ['فحص مخزون', 'Stock check'],
      supplier_wait: ['انتظار مورّد', 'Waiting for supplier'],
      staff_busy: ['ازدحام تجهيز', 'Preparation backlog'],
      power_outage: ['انقطاع كهرباء', 'Power outage'],
      other: ['سبب آخر', 'Other reason'],
    } as const;
    type DelayReason = keyof typeof reasons;
    if (typeof dto.minutes !== 'number'
      || ![30, 60, 120, 240].includes(dto.minutes)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PREPARATION_DELAY_MINUTES',
        'مدة التأخير المتوقعة 30 أو 60 أو 120 أو 240 دقيقة',
        'Expected delay must be 30, 60, 120 or 240 minutes');
    }
    if (typeof dto.reasonCode !== 'string'
      || !(dto.reasonCode in reasons)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PREPARATION_DELAY_REASON',
        'سبب التأخير غير صالح', 'Invalid preparation delay reason');
    }
    const minutes = dto.minutes;
    const reasonCode = dto.reasonCode as DelayReason;
    let note: string | null = null;
    if (dto.note !== undefined && dto.note !== null) {
      if (typeof dto.note !== 'string') {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_PREPARATION_DELAY_NOTE',
          'ملاحظة التأخير نص أو null',
          'Preparation delay note must be text or null');
      }
      const trimmed = dto.note.trim();
      if (trimmed.length > 300
        || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)
        || /[<>]/.test(trimmed)
        || /(?:https?:\/\/|www\.)/i.test(trimmed)
        || /(?:\+?967[\s-]?)?7\d(?:[\s-]?\d){7}/.test(trimmed)) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_PREPARATION_DELAY_NOTE',
          'ملاحظة التأخير حتى 300 حرف وبلا HTML أو رابط أو رقم هاتف',
          'Preparation delay note is up to 300 chars, no HTML, link or phone');
      }
      note = trimmed || null;
    }
    const [reasonAr, reasonEn] = reasons[reasonCode];
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; order_number: string;
        packed_at: Date | null; handed_over_at: Date | null;
        preparation_delay_minutes: number | null;
        preparation_delay_reason: string | null;
        preparation_delay_note: string | null;
        preparation_delay_count: number;
        preparation_delay_updated_at: Date | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "order_number",
              "packed_at", "handed_over_at",
              "preparation_delay_minutes",
              "preparation_delay_reason",
              "preparation_delay_note",
              "preparation_delay_count",
              "preparation_delay_updated_at"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      if (sub.preparation_delay_minutes === minutes
        && sub.preparation_delay_reason === reasonCode
        && (sub.preparation_delay_note ?? null) === note) {
        return {
          suborderId: sub.id,
          suborderNumber: sub.suborder_number,
          minutes, reasonCode, note,
          preparationDelayCount: sub.preparation_delay_count,
          preparationDelayUpdatedAt:
            sub.preparation_delay_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id },
        select: { status: true, customerId: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      const shipped = shipment && ['picked_up', 'on_the_way',
        'arrived', 'delivery_failed', 'delivered', 'returned']
        .includes(shipment.status);
      if (!order || sub.packed_at || sub.handed_over_at
        || !['confirmed', 'preparing'].includes(order.status)
        || shipped) {
        throw err(HttpStatus.CONFLICT, 'PREPARATION_DELAY_LOCKED',
          'إشعار التأخير لطلب مؤكد أو قيد التجهيز قبل التعبئة والتسليم والاستلام فقط',
          'Preparation delay is only before packing, handover and pickup');
      }
      const count = sub.preparation_delay_count + 1;
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          preparationDelayMinutes: minutes,
          preparationDelayReason: reasonCode,
          preparationDelayNote: note,
          preparationDelayCount: count,
          preparationDelayUpdatedAt: now,
          preparationDelayByUserId: user.userId,
        },
      });
      const auditId = randomUUID();
      await tx.invoiceAuditLog.create({
        data: {
          id: auditId,
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_preparation_delay',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            minutes, reasonCode,
            shipmentId: shipment?.id ?? null,
          },
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        { id: order.customerId, role: 'customer' },
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      await tx.outboxEvent.createMany({
        data: recipients.map((r) => {
          const dedupeKey =
            `outbox:suborder_preparation_delay:${auditId}:${r.id}`;
          return {
            id: randomUUID(),
            aggregateType: 'seller_suborder',
            aggregateId: sub.id,
            eventType: 'suborder_preparation_delay',
            recipientUserId: r.id,
            recipientRole: r.role,
            orderId: sub.order_id,
            shipmentId: shipment?.id ?? null,
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: r.id,
              role: r.role,
              type: 'suborder_preparation_delay',
              titleAr:
                `تأخير تجهيز متوقع — طلب ${sub.order_number}`,
              titleEn:
                `Expected preparation delay — order ${sub.order_number}`,
              bodyAr:
                `أعلن البائع تأخير تجهيز متوقعاً نحو ${minutes} `
                + `دقيقة (${reasonAr}) قبل التعبئة؛ تقدير معلن `
                + 'لا وعد موعد ولا تغيير حالة أو رسم.',
              bodyEn:
                `The seller declared an expected preparation `
                + `delay of about ${minutes} minutes `
                + `(${reasonEn}) before packing; a declared `
                + 'estimate, not a time promise, status or fee change.',
              orderId: sub.order_id,
              orderNumber: sub.order_number,
              shipmentId: shipment?.id ?? null,
              linkPath: r.role === 'driver' ? '/shipments' : '/orders',
              entityType: 'seller_suborder',
              entityId: sub.id,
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
        suborderId: sub.id,
        suborderNumber: sub.suborder_number,
        minutes, reasonCode, note,
        preparationDelayCount: count,
        preparationDelayUpdatedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 171: إعلان البائع وزن طرود فرعيه
   * الكلي وأبعاد أكبر طرد بعد التعبئة. فحص
   * الكود: عدد الطرود عند التسليم (159)
   * وتعليمات المناولة (167) قائمان، لكن الوزن
   * والأبعاد لاختيار وسيلة النقل لم يكونا
   * موجودين. بائع مالك نشط وحده (غيره/الغائب
   * 404 موحد)، جسم صارم {weightGrams,
   * lengthCm, widthCm, heightCm} بأعداد صحيحة
   * محدودة، فرعي معبأ قبل تسليم الطرود
   * والاستلام. إعلان تشغيل لا رسم وزن ولا
   * تغيير حالة؛ تدقيق فرعي بالأرقام وإشعار
   * Outbox داخلي لإدارة delivery:read
   * وللسائق المقبول إن وجد داخل معاملة واحدة
   * بقفل صف الفرعي، والعميل لا يراها. إعادة
   * مطابقة alreadyRecorded بلا أثر ثانٍ،
   * وتحديثها مسموح قبل التسليم.
   */
  async setParcelDimensions(
    user: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PARCEL_DIMENSIONS_BODY',
        'جسم أبعاد الطرود كائن {weightGrams, lengthCm, widthCm, heightCm}',
        'Parcel dimensions body must be {weightGrams, lengthCm, widthCm, heightCm}');
    }
    const dto = body as Record<string, unknown>;
    const fields = [
      'weightGrams', 'lengthCm', 'widthCm', 'heightCm',
    ] as const;
    for (const key of Object.keys(dto)) {
      if (!(fields as readonly string[]).includes(key)) {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const limits: Record<(typeof fields)[number], number> = {
      weightGrams: 200_000, lengthCm: 300, widthCm: 300,
      heightCm: 300,
    };
    for (const field of fields) {
      const value = dto[field];
      if (typeof value !== 'number' || !Number.isInteger(value)
        || value < 1 || value > limits[field]) {
        throw err(HttpStatus.BAD_REQUEST, 'INVALID_PARCEL_DIMENSIONS',
          'الوزن بالغرام 1-200000 وكل بعد بالسنتيمتر 1-300، أعداد صحيحة',
          'Weight 1-200000 grams and each dimension 1-300 cm, integers');
      }
    }
    const weightGrams = dto.weightGrams as number;
    const lengthCm = dto.lengthCm as number;
    const widthCm = dto.widthCm as number;
    const heightCm = dto.heightCm as number;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; order_number: string;
        packed_at: Date | null; handed_over_at: Date | null;
        parcel_weight_grams: number | null;
        parcel_length_cm: number | null;
        parcel_width_cm: number | null;
        parcel_height_cm: number | null;
        parcel_dimensions_updated_at: Date | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "order_number",
              "packed_at", "handed_over_at",
              "parcel_weight_grams", "parcel_length_cm",
              "parcel_width_cm", "parcel_height_cm",
              "parcel_dimensions_updated_at"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      if (sub.parcel_weight_grams === weightGrams
        && sub.parcel_length_cm === lengthCm
        && sub.parcel_width_cm === widthCm
        && sub.parcel_height_cm === heightCm) {
        return {
          suborderId: sub.id,
          suborderNumber: sub.suborder_number,
          weightGrams, lengthCm, widthCm, heightCm,
          parcelDimensionsUpdatedAt:
            sub.parcel_dimensions_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id }, select: { status: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      const shipped = shipment && ['picked_up', 'on_the_way',
        'arrived', 'delivery_failed', 'delivered', 'returned']
        .includes(shipment.status);
      if (!order || !sub.packed_at || sub.handed_over_at
        || !['confirmed', 'preparing'].includes(order.status)
        || shipped) {
        throw err(HttpStatus.CONFLICT, 'PARCEL_DIMENSIONS_LOCKED',
          'أبعاد الطرود لفرعي معبأ قبل تسليم الطرود والاستلام فقط',
          'Parcel dimensions are only for a packed suborder before handover and pickup');
      }
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          parcelWeightGrams: weightGrams,
          parcelLengthCm: lengthCm,
          parcelWidthCm: widthCm,
          parcelHeightCm: heightCm,
          parcelDimensionsUpdatedAt: now,
          parcelDimensionsByUserId: user.userId,
        },
      });
      const auditId = randomUUID();
      await tx.invoiceAuditLog.create({
        data: {
          id: auditId,
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_parcel_dimensions',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            weightGrams, lengthCm, widthCm, heightCm,
            shipmentId: shipment?.id ?? null,
          },
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:suborder_parcel_dimensions:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'seller_suborder',
              aggregateId: sub.id,
              eventType: 'suborder_parcel_dimensions',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: sub.order_id,
              shipmentId: shipment?.id ?? null,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'suborder_parcel_dimensions',
                titleAr:
                  `وزن وأبعاد طرود — طلب ${sub.order_number}`,
                titleEn:
                  `Parcel weight and dimensions — order ${sub.order_number}`,
                bodyAr:
                  `أعلن البائع وزناً كلياً ${weightGrams} غرام `
                  + `وأكبر طرد ${lengthCm}×${widthCm}×${heightCm} `
                  + 'سم بعد التعبئة؛ إعلان تشغيل بلا رسم وزن '
                  + 'أو تغيير حالة.',
                bodyEn:
                  `The seller declared total weight `
                  + `${weightGrams} g and largest parcel `
                  + `${lengthCm}x${widthCm}x${heightCm} cm after `
                  + 'packing; an operational declaration with '
                  + 'no weight fee or status change.',
                orderId: sub.order_id,
                orderNumber: sub.order_number,
                shipmentId: shipment?.id ?? null,
                linkPath: r.role === 'admin' ? '/orders' : '/shipments',
                entityType: 'seller_suborder',
                entityId: sub.id,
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
        suborderId: sub.id,
        suborderNumber: sub.suborder_number,
        weightGrams, lengthCm, widthCm, heightCm,
        parcelDimensionsUpdatedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 174: رمز ختم طرود فرعي البائع بعد
   * التعبئة. فحص الكود: عدد الطرود (159) ووزنها
   * وأبعادها (171) قائمان، لكن رمز ختم فريد
   * يتحقق منه السائق عند التسليم غائب. بائع مالك
   * نشط وحده (غيره/الغائب 404 موحد)، جسم صارم
   * {sealCode} بأحرف كبيرة وأرقام وشرطات 4-32،
   * فرعي معبأ في طلب confirmed/preparing قبل
   * تسليم الطرود واستلام الشحنة، ورمز فريد عبر
   * الفرعيات بقفل استشاري وفهرس فريد جزئي.
   * تدقيق فرعي وإشعار Outbox داخلي لإدارة
   * delivery:read وللسائق المقبول إن وجد داخل
   * معاملة واحدة بقفل صف الفرعي، والعميل لا يراه.
   * إعادة مطابقة alreadyRecorded بلا أثر ثانٍ،
   * واستبداله برمز جديد فريد مسموح قبل التسليم.
   * سجل تحقق تشغيلي لا إثبات إغلاق فعلي ولا مال.
   */
  async setParcelSeal(
    user: AuthPrincipal, id: string, body: unknown,
  ) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PARCEL_SEAL_BODY',
        'جسم ختم الطرود كائن {sealCode}',
        'Parcel seal body must be {sealCode}');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'sealCode') {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    if (typeof dto.sealCode !== 'string'
      || !/^[A-Z0-9][A-Z0-9-]{3,31}$/.test(dto.sealCode)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PARCEL_SEAL',
        'رمز الختم 4-32 حرفاً كبيراً أو رقماً أو شرطة',
        'Seal code is 4-32 uppercase letters, digits or hyphens');
    }
    const sealCode = dto.sealCode;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(
          hashtext(${'parcel-seal:' + sealCode}))`;
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; order_number: string;
        packed_at: Date | null; handed_over_at: Date | null;
        parcel_seal_code: string | null;
        parcel_seal_updated_at: Date | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "order_number",
              "packed_at", "handed_over_at",
              "parcel_seal_code", "parcel_seal_updated_at"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      if (sub.parcel_seal_code === sealCode) {
        return {
          suborderId: sub.id,
          suborderNumber: sub.suborder_number,
          sealCode,
          parcelSealUpdatedAt:
            sub.parcel_seal_updated_at?.toISOString() ?? null,
          alreadyRecorded: true,
        };
      }
      const duplicate = await tx.sellerSuborder.findFirst({
        where: { parcelSealCode: sealCode, id: { not: sub.id } },
        select: { id: true },
      });
      if (duplicate) {
        throw err(HttpStatus.CONFLICT, 'PARCEL_SEAL_DUPLICATE',
          'رمز الختم مستخدم لفرعي آخر',
          'Seal code is already used by another suborder');
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id }, select: { status: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      const shipped = shipment && ['picked_up', 'on_the_way',
        'arrived', 'delivery_failed', 'delivered', 'returned']
        .includes(shipment.status);
      if (!order || !sub.packed_at || sub.handed_over_at
        || !['confirmed', 'preparing'].includes(order.status)
        || shipped) {
        throw err(HttpStatus.CONFLICT, 'PARCEL_SEAL_LOCKED',
          'ختم الطرود لفرعي معبأ قبل تسليم الطرود والاستلام فقط',
          'Parcel seal is only for a packed suborder before handover and pickup');
      }
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          parcelSealCode: sealCode,
          parcelSealUpdatedAt: now,
          parcelSealByUserId: user.userId,
        },
      });
      const auditId = randomUUID();
      await tx.invoiceAuditLog.create({
        data: {
          id: auditId,
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_parcel_seal',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            sealCode,
            shipmentId: shipment?.id ?? null,
          },
          at: now,
        },
      });
      const admins = await deliveryAdminRecipients(tx);
      const recipients = [
        ...admins.map((a) => ({ id: a.id, role: 'admin' })),
        ...(shipment && shipment.assignmentStatus === 'accepted'
          ? [{ id: shipment.driverUserId, role: 'driver' }]
          : []),
      ];
      if (recipients.length > 0) {
        await tx.outboxEvent.createMany({
          data: recipients.map((r) => {
            const dedupeKey =
              `outbox:suborder_parcel_seal:${auditId}:${r.id}`;
            return {
              id: randomUUID(),
              aggregateType: 'seller_suborder',
              aggregateId: sub.id,
              eventType: 'suborder_parcel_seal',
              recipientUserId: r.id,
              recipientRole: r.role,
              orderId: sub.order_id,
              shipmentId: shipment?.id ?? null,
              dedupeKey,
              payload: {
                id: randomUUID(),
                userId: r.id,
                role: r.role,
                type: 'suborder_parcel_seal',
                titleAr:
                  `ختم طرود — طلب ${sub.order_number}`,
                titleEn:
                  `Parcel seal — order ${sub.order_number}`,
                bodyAr:
                  `سجّل البائع رمز ختم طرود ${sealCode} `
                  + 'بعد التعبئة للتحقق عند التسليم؛ '
                  + 'سجل تشغيلي بلا تغيير حالة أو مال.',
                bodyEn:
                  `The seller recorded parcel seal code `
                  + `${sealCode} after packing for handover `
                  + 'verification; an operational record '
                  + 'with no status or money change.',
                orderId: sub.order_id,
                orderNumber: sub.order_number,
                shipmentId: shipment?.id ?? null,
                linkPath: r.role === 'admin' ? '/orders' : '/shipments',
                entityType: 'seller_suborder',
                entityId: sub.id,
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
        suborderId: sub.id,
        suborderNumber: sub.suborder_number,
        sealCode,
        parcelSealUpdatedAt: now.toISOString(),
        alreadyRecorded: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 159: تأكيد تسليم البائع طرود فرعيه
   * للسائق بعددها. فحص الكود: تعبئة البائع
   * (156) وانتقال الشحنة picked_up بيد السائق
   * قائمان، لكن سجل عهدة من البائع بعدد الطرود
   * المسلمة فعلياً لم يكن موجوداً. بائع مالك
   * نشط وحده (غيره/الغائب 404 موحد)، جسم صارم
   * {parcelCount} من 1 إلى 1000، فرعي معبأ
   * وشحنة معيّنة مقبولة لم تُستلم بعد. تدقيق
   * فرعي بعدّاد فقط وإشعار Outbox داخلي للسائق
   * داخل معاملة واحدة. سجل عهدة فقط: لا تغيير
   * حالة شحنة أو طلب أو مخزون أو مال، وانتقال
   * الاستلام يبقى بيد السائق. إعادة بعدد مطابق
   * alreadyHandedOver بلا أثر ثانٍ ولو بعد
   * الاستلام؛ عدد مختلف بعدها 409.
   */
  async handoverSuborder(user: AuthPrincipal, id: string, body: unknown) {
    if (!user.sellerId) throw notFound();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_HANDOVER_BODY',
        'جسم التسليم كائن {parcelCount}',
        'Handover body must be {parcelCount}');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'parcelCount') {
        throw err(HttpStatus.BAD_REQUEST, 'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    if (typeof dto.parcelCount !== 'number'
      || !Number.isInteger(dto.parcelCount)
      || dto.parcelCount < 1 || dto.parcelCount > 1000) {
      throw err(HttpStatus.BAD_REQUEST, 'INVALID_PARCEL_COUNT',
        'عدد الطرود صحيح من 1 إلى 1000',
        'Parcel count must be an integer from 1 to 1000');
    }
    const parcelCount = dto.parcelCount;
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; order_id: string; seller_id: string;
        suborder_number: string; order_number: string;
        packed_at: Date | null;
        handed_over_at: Date | null;
        handed_over_parcel_count: number | null;
        handed_over_driver_user_id: string | null;
      }>>`SELECT "id", "order_id", "seller_id",
              "suborder_number", "order_number", "packed_at",
              "handed_over_at", "handed_over_parcel_count",
              "handed_over_driver_user_id"
            FROM "seller_suborders"
            WHERE "id" = ${id} AND "seller_id" = ${user.sellerId}
            FOR UPDATE`;
      const sub = rows[0];
      if (!sub) throw notFound();
      const seller = await tx.seller.findUnique({
        where: { id: sub.seller_id }, select: { status: true },
      });
      if (!seller || seller.status !== 'active') {
        throw err(HttpStatus.CONFLICT, 'SELLER_NOT_ACTIVE',
          'البائع غير نشط', 'Seller is not active');
      }
      if (sub.handed_over_at) {
        if (sub.handed_over_parcel_count !== parcelCount) {
          throw err(HttpStatus.CONFLICT,
            'SUBORDER_ALREADY_HANDED_OVER',
            'الفرعي مسلّم أصلاً بعدد طرود مختلف',
            'Suborder already handed over with a different parcel count');
        }
        return {
          suborderId: sub.id,
          suborderNumber: sub.suborder_number,
          handedOver: true,
          handedOverAt: sub.handed_over_at.toISOString(),
          parcelCount: sub.handed_over_parcel_count,
          alreadyHandedOver: true,
        };
      }
      const order = await tx.order.findUnique({
        where: { id: sub.order_id }, select: { status: true },
      });
      const shipment = await tx.shipment.findFirst({
        where: { orderId: sub.order_id },
        orderBy: { seq: 'desc' },
        select: {
          id: true, status: true,
          assignmentStatus: true, driverUserId: true,
        },
      });
      if (!sub.packed_at || !order
        || !['confirmed', 'preparing'].includes(order.status)
        || !shipment
        || shipment.status !== 'assigned'
        || shipment.assignmentStatus !== 'accepted') {
        throw err(HttpStatus.CONFLICT, 'HANDOVER_NOT_ALLOWED',
          'تسليم الطرود لفرعي معبأ وشحنة معيّنة مقبولة قبل الاستلام فقط',
          'Handover is only for a packed suborder with an accepted assigned shipment before pickup');
      }
      await tx.sellerSuborder.update({
        where: { id: sub.id },
        data: {
          handedOverAt: now,
          handedOverByUserId: user.userId,
          handedOverParcelCount: parcelCount,
          handedOverDriverUserId: shipment.driverUserId,
        },
      });
      const auditId = randomUUID();
      await tx.invoiceAuditLog.create({
        data: {
          id: auditId,
          entityType: 'seller_suborder',
          entityId: sub.id,
          invoiceId: null,
          action: 'suborder_handed_over',
          actorUserId: user.userId,
          actorRole: 'seller',
          reason: null,
          metadata: {
            suborderNumber: sub.suborder_number,
            parcelCount,
            driverUserId: shipment.driverUserId,
            shipmentId: shipment.id,
          },
          at: now,
        },
      });
      const dedupeKey =
        `outbox:suborder_handed_over:${auditId}:${shipment.driverUserId}`;
      await tx.outboxEvent.create({
        data: {
          id: randomUUID(),
          aggregateType: 'seller_suborder',
          aggregateId: sub.id,
          eventType: 'suborder_handed_over',
          recipientUserId: shipment.driverUserId,
          recipientRole: 'driver',
          orderId: sub.order_id,
          shipmentId: shipment.id,
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId: shipment.driverUserId,
            role: 'driver',
            type: 'suborder_handed_over',
            titleAr:
              `سلّم البائع طرود طلب ${sub.order_number} (${parcelCount})`,
            titleEn:
              `Seller handed over parcels for order ${sub.order_number} (${parcelCount})`,
            bodyAr:
              'أكّد البائع تسليم الطرود بعددها؛ انتقال '
              + 'استلام الشحنة يبقى بخطوتك أنت.',
            bodyEn:
              'The seller confirmed parcel handover with '
              + 'its count; shipment pickup remains your step.',
            orderId: sub.order_id,
            orderNumber: sub.order_number,
            shipmentId: shipment.id,
            linkPath: '/shipments',
            entityType: 'seller_suborder',
            entityId: sub.id,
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
        },
      });
      return {
        suborderId: sub.id,
        suborderNumber: sub.suborder_number,
        handedOver: true,
        handedOverAt: now.toISOString(),
        parcelCount,
        alreadyHandedOver: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  // ---------- فواتير ----------

  async listInvoices(
    user: AuthPrincipal,
    query: { status?: string; isDemo?: string; sellerId?: string },
  ) {
    const where: Prisma.InvoiceWhereInput = {};
    if (user.role === 'customer') where.customerId = user.userId;
    else if (user.role === 'seller') {
      where.sellerId = user.sellerId ?? '__none__';
    } else if (query.sellerId) where.sellerId = query.sellerId;
    if (query.status === 'issued' || query.status === 'void') {
      where.status = query.status;
    } else if (query.status) {
      throw err(HttpStatus.BAD_REQUEST, 'INVOICE_STATUS_INVALID',
        'حالة الفاتورة يجب أن تكون issued أو void',
        'Invoice status must be issued or void');
    }
    if (query.isDemo === 'true') where.isDemo = true;
    if (query.isDemo === 'false') where.isDemo = false;
    const rows = await this.prisma.invoice.findMany({
      where,
      include: {
        lines: { orderBy: { sortOrder: 'asc' } },
        creditNotes: { orderBy: { seq: 'asc' } },
      },
      orderBy: { seq: 'desc' },
      take: 200,
    });
    return rows.map((r) => this.invoiceView(r, user));
  }

  async getInvoice(user: AuthPrincipal, id: string) {
    const invoice = await this.loadInvoice(id);
    if (!invoice) throw notFound();
    this.assertCanAccess(user, invoice);
    return this.invoiceView(invoice, user);
  }

  private parseIdempotencyKey(raw?: string): string | null {
    if (raw === undefined) return null;
    const key = raw.trim();
    if (!key || key.length > 200) {
      throw err(HttpStatus.BAD_REQUEST, 'IDEMPOTENCY_KEY_INVALID',
        'مفتاح عدم التكرار غير صالح', 'Invalid idempotency key');
    }
    return key;
  }

  private async nextNumber(
    tx: Tx,
    kind: 'invoice' | 'credit_note',
    isDemo: boolean,
    now: Date,
  ): Promise<string> {
    const scope = `${kind}:${isDemo ? 'demo' : 'real'}`;
    const rows = await tx.$queryRaw<Array<{ last_value: number }>>`
      INSERT INTO "invoice_number_counters" ("scope", "last_value", "updated_at")
      VALUES (${scope}, 1, ${now})
      ON CONFLICT ("scope") DO UPDATE
        SET "last_value" = "invoice_number_counters"."last_value" + 1,
            "updated_at" = ${now}
      RETURNING "last_value"`;
    const value = rows[0].last_value;
    const prefix = kind === 'invoice' ? 'INV' : 'CN';
    const demo = isDemo ? '-DEMO' : '';
    return `${prefix}${demo}-${adenYear(now)}-${String(value).padStart(6, '0')}`;
  }

  private async audit(
    tx: Tx,
    input: {
      entityType: string; entityId: string; invoiceId?: string;
      action: string; user: AuthPrincipal; reason?: string;
      metadata?: Record<string, unknown>; now: Date;
    },
  ) {
    await tx.invoiceAuditLog.create({
      data: {
        id: randomUUID(),
        entityType: input.entityType,
        entityId: input.entityId,
        invoiceId: input.invoiceId ?? null,
        action: input.action,
        actorUserId: input.user.userId,
        actorRole: input.user.adminRole
          ? `admin/${input.user.adminRole}` : input.user.role,
        reason: input.reason ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        at: input.now,
      },
    });
  }

  /** إصدار فاتورة فرعي مرة واحدة؛ التكرار يعيد الفاتورة نفسها. */
  async issueInvoice(
    user: AuthPrincipal,
    suborderId: string,
    idempotencyKeyRaw?: string,
  ) {
    const key = this.parseIdempotencyKey(idempotencyKeyRaw);
    const pre = await this.prisma.sellerSuborder.findUnique({
      where: { id: suborderId },
      include: { order: { select: { customerId: true } } },
    });
    if (!pre) throw notFound();
    this.assertCanAccess(user, {
      customerId: pre.order.customerId, sellerId: pre.sellerId,
    });
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      // قفل الفرعي يسلسل الإصدار المتزامن: رقم واحد وفاتورة واحدة.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "seller_suborders"
        WHERE "id" = ${suborderId} FOR UPDATE`;
      if (locked.length === 0) throw notFound();
      if (key) {
        const byKey = await tx.invoice.findUnique({
          where: { idempotencyKey: key },
        });
        if (byKey) {
          if (byKey.suborderId !== suborderId) {
            throw err(HttpStatus.CONFLICT, 'IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لفاتورة طلب فرعي آخر',
              'Idempotency key already used for another suborder invoice');
          }
          return { id: byKey.id, replayed: true };
        }
      }
      const existing = await tx.invoice.findUnique({
        where: { suborderId },
      });
      if (existing) return { id: existing.id, replayed: true };

      const sub = await tx.sellerSuborder.findUniqueOrThrow({
        where: { id: suborderId },
        include: {
          order: true,
          items: { orderBy: { sortOrder: 'asc' } },
        },
      });
      const invoiceNumber = await this.nextNumber(
        tx, 'invoice', sub.isDemo, now,
      );
      const id = randomUUID();
      await tx.invoice.create({
        data: {
          id,
          invoiceNumber,
          suborderId: sub.id,
          orderId: sub.orderId,
          sellerId: sub.sellerId,
          customerId: sub.order.customerId,
          status: 'issued',
          orderNumber: sub.orderNumber,
          suborderNumber: sub.suborderNumber,
          sellerNameAr: sub.sellerNameAr,
          sellerNameEn: sub.sellerNameEn,
          customerName: sub.order.customerName,
          customerPhone: sub.order.phone,
          governorateCode: sub.order.governorateCode,
          districtCode: sub.order.districtCode,
          address: sub.order.address,
          paymentMethod: sub.paymentMethod,
          itemsSubtotalYer: sub.itemsSubtotalYer,
          couponDiscountShareYer: sub.couponDiscountShareYer,
          couponBearer: sub.couponBearer,
          deliveryDiscountShareYer: sub.deliveryDiscountShareYer,
          loyaltyDiscountShareYer: sub.loyaltyDiscountShareYer,
          deliveryFeeShareYer: sub.deliveryFeeShareYer,
          totalYer: sub.totalYer,
          commissionRuleId: sub.commissionRuleId,
          commissionPercentBps: sub.commissionPercentBps,
          commissionFixedYer: sub.commissionFixedYer,
          commissionYer: sub.commissionYer,
          netPayableYer: sub.netPayableYer,
          currency: sub.currency,
          isDemo: sub.isDemo,
          issuedByUserId: user.userId,
          issuedByRole: user.role,
          issuedAt: now,
          idempotencyKey: key,
          createdAt: now,
          updatedAt: now,
        },
      });
      await tx.invoiceLine.createMany({
        data: sub.items.map((item, index) => ({
          id: randomUUID(),
          invoiceId: id,
          orderItemId: item.id,
          productId: item.productId,
          variantId: item.variantId,
          productNameAr: item.productNameAr,
          productNameEn: item.productNameEn,
          variantNameAr: item.variantNameAr,
          variantNameEn: item.variantNameEn,
          quantity: item.quantity,
          unitPriceYer: item.unitPriceYer,
          lineTotalYer: item.lineTotalYer,
          sortOrder: index,
          createdAt: now,
        })),
      });
      await this.audit(tx, {
        entityType: 'invoice', entityId: id, invoiceId: id,
        action: 'invoice_issued', user, now,
        metadata: {
          invoiceNumber, suborderNumber: sub.suborderNumber,
          totalYer: sub.totalYer, isDemo: sub.isDemo,
        },
      });
      return { id, replayed: false };
    });
    const invoice = await this.loadInvoice(result.id);
    return this.invoiceView(invoice!, user, result.replayed);
  }

  /** إبطال فاتورة بسبب إلزامي وتدقيق؛ لا حذف ولا إعادة إصدار. */
  async voidInvoice(
    user: AuthPrincipal,
    id: string,
    body: unknown,
  ) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body))
      ? body as Record<string, unknown> : {};
    const reason = typeof dto.reason === 'string'
      ? dto.reason.trim() : '';
    if (!reason || reason.length > 500
      || Object.keys(dto).some((k) => k !== 'reason')) {
      throw err(HttpStatus.BAD_REQUEST, 'VOID_REASON_REQUIRED',
        'سبب إبطال الفاتورة إلزامي (حتى 500 حرف) ولا حقول إضافية',
        'A void reason is required (up to 500 chars), no extra fields');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status" FROM "invoices" WHERE "id" = ${id} FOR UPDATE`;
      if (locked.length === 0) throw notFound();
      if (locked[0].status === 'void') {
        throw err(HttpStatus.CONFLICT, 'INVOICE_ALREADY_VOID',
          'الفاتورة مبطلة أصلاً ولا تُبطل مرتين',
          'Invoice is already void');
      }
      await tx.invoice.update({
        where: { id },
        data: {
          status: 'void', voidReason: reason,
          voidedByUserId: user.userId, voidedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit(tx, {
        entityType: 'invoice', entityId: id, invoiceId: id,
        action: 'invoice_voided', user, reason, now,
      });
    });
    const invoice = await this.loadInvoice(id);
    return this.invoiceView(invoice!, user);
  }

  /** إشعار دائن لا يتجاوز الفاتورة ولا يتكرر بمفتاح أو مصدر. */
  async createCreditNote(
    user: AuthPrincipal,
    invoiceId: string,
    body: unknown,
    idempotencyKeyRaw?: string,
  ) {
    const key = this.parseIdempotencyKey(idempotencyKeyRaw);
    const dto = (body && typeof body === 'object' && !Array.isArray(body))
      ? body as Record<string, unknown> : null;
    const allowed = ['amountYer', 'reason', 'sourceType', 'sourceRef'];
    if (!dto || Object.keys(dto).some((k) => !allowed.includes(k))) {
      throw err(HttpStatus.BAD_REQUEST, 'CREDIT_NOTE_INVALID',
        'جسم الإشعار الدائن غير صالح', 'Invalid credit note body');
    }
    const amountYer = dto.amountYer;
    const reason = typeof dto.reason === 'string'
      ? dto.reason.trim() : '';
    const sourceType = dto.sourceType;
    const sourceRef = dto.sourceRef === undefined
      || dto.sourceRef === null
      ? null
      : typeof dto.sourceRef === 'string' && dto.sourceRef.trim()
        && dto.sourceRef.trim().length <= 200
        ? dto.sourceRef.trim() : undefined;
    if (
      typeof amountYer !== 'number' || !Number.isInteger(amountYer)
      || amountYer <= 0 || !reason || reason.length > 500
      || typeof sourceType !== 'string'
      || !(CREDIT_SOURCES as readonly string[]).includes(sourceType)
      || sourceRef === undefined
      || (sourceType !== 'manual_correction' && !sourceRef)
    ) {
      throw err(HttpStatus.BAD_REQUEST, 'CREDIT_NOTE_INVALID',
        'مبلغ صحيح موجب وسبب ومصدر صالح (ومرجع مصدر لغير التصحيح اليدوي) إلزامية',
        'A positive integer amount, reason and valid source (with sourceRef except manual correction) are required');
    }
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{
        status: string; total_yer: number; is_demo: boolean;
      }>>`
        SELECT "status", "total_yer", "is_demo" FROM "invoices"
        WHERE "id" = ${invoiceId} FOR UPDATE`;
      if (locked.length === 0) throw notFound();
      const invoice = locked[0];
      if (key) {
        const byKey = await tx.creditNote.findUnique({
          where: { idempotencyKey: key },
        });
        if (byKey) {
          if (
            byKey.invoiceId !== invoiceId
            || byKey.amountYer !== amountYer
            || byKey.sourceType !== sourceType
            || byKey.sourceRef !== sourceRef
          ) {
            throw err(HttpStatus.CONFLICT, 'IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لإشعار دائن مختلف',
              'Idempotency key already used for a different credit note');
          }
          return { id: byKey.id, replayed: true };
        }
      }
      if (sourceRef) {
        const bySource = await tx.creditNote.findFirst({
          where: { invoiceId, sourceType, sourceRef },
        });
        if (bySource) {
          if (bySource.amountYer !== amountYer) {
            throw err(HttpStatus.CONFLICT, 'CREDIT_NOTE_SOURCE_CONFLICT',
              'مصدر الإشعار الدائن مسجل أصلاً بمبلغ مختلف',
              'Credit note source already recorded with a different amount');
          }
          return { id: bySource.id, replayed: true };
        }
      }
      if (invoice.status === 'void') {
        throw err(HttpStatus.CONFLICT, 'INVOICE_VOID',
          'لا إشعار دائن على فاتورة مبطلة',
          'Cannot credit a void invoice');
      }
      const agg = await tx.creditNote.aggregate({
        where: { invoiceId }, _sum: { amountYer: true },
      });
      const credited = agg._sum.amountYer ?? 0;
      if (credited + amountYer > invoice.total_yer) {
        throw err(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'CREDIT_NOTE_EXCEEDS_INVOICE',
          'مجموع الإشعارات الدائنة يتجاوز إجمالي الفاتورة',
          'Credit notes would exceed the invoice total',
        );
      }
      const creditNoteNumber = await this.nextNumber(
        tx, 'credit_note', invoice.is_demo, now,
      );
      const id = randomUUID();
      await tx.creditNote.create({
        data: {
          id, creditNoteNumber, invoiceId, amountYer, reason,
          sourceType, sourceRef, isDemo: invoice.is_demo,
          issuedByUserId: user.userId, issuedByRole: user.role,
          idempotencyKey: key, createdAt: now,
        },
      });
      await this.audit(tx, {
        entityType: 'credit_note', entityId: id, invoiceId,
        action: 'credit_note_issued', user, reason, now,
        metadata: {
          creditNoteNumber, amountYer, sourceType, sourceRef,
          isDemo: invoice.is_demo,
        },
      });
      return { id, replayed: false };
    });
    const note = await this.prisma.creditNote.findUniqueOrThrow({
      where: { id: result.id },
    });
    const invoice = await this.loadInvoice(invoiceId);
    return {
      creditNote: {
        id: note.id, creditNoteNumber: note.creditNoteNumber,
        invoiceId: note.invoiceId, amountYer: note.amountYer,
        reason: note.reason, sourceType: note.sourceType,
        sourceRef: note.sourceRef, isDemo: note.isDemo,
        demoLabelAr: note.isDemo ? 'إشعار دائن تجريبي موسوم' : null,
        createdAt: note.createdAt.toISOString(),
        ...(result.replayed ? { replayed: true } : {}),
      },
      invoice: this.invoiceView(invoice!, user),
    };
  }

  // ---------- تصدير وطباعة ----------

  async exportInvoice(
    user: AuthPrincipal,
    id: string,
    formatRaw?: string,
  ): Promise<{ content: string; contentType: string; filename: string }> {
    const format = formatRaw ?? 'json';
    if (!['json', 'csv', 'html'].includes(format)) {
      throw err(HttpStatus.BAD_REQUEST, 'EXPORT_FORMAT_INVALID',
        'صيغة التصدير json أو csv أو html فقط',
        'Export format must be json, csv or html');
    }
    const invoice = await this.loadInvoice(id);
    if (!invoice) throw notFound();
    this.assertCanAccess(user, invoice);
    const view = this.invoiceView(invoice, user);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.audit(tx, {
        entityType: 'invoice', entityId: id, invoiceId: id,
        action: 'invoice_exported', user, now,
        metadata: { format, isDemo: invoice.isDemo },
      });
    });
    const base = invoice.invoiceNumber.toLowerCase();
    if (format === 'json') {
      return {
        content: JSON.stringify({
          exportedAt: now.toISOString(),
          noteAr: invoice.isDemo
            ? 'فاتورة تجريبية موسومة — ليست فاتورة بيع حقيقي'
            : 'فاتورة بلقطة إصدارها؛ التصحيح بإشعار دائن لا بتعديلها',
          invoice: view,
        }, null, 2),
        contentType: 'application/json; charset=utf-8',
        filename: `${base}.json`,
      };
    }
    if (format === 'csv') {
      const headers = [
        'record_type', 'invoice_number', 'suborder_number',
        'order_number', 'status', 'is_demo', 'demo_label_ar',
        'seller_name_ar', 'customer_name', 'product_name_ar',
        'variant_name_ar', 'quantity', 'unit_price_yer',
        'line_total_yer', 'items_subtotal_yer',
        'coupon_discount_share_yer', 'loyalty_discount_share_yer',
        'delivery_fee_share_yer', 'total_yer', 'commission_yer',
        'net_payable_yer', 'credit_note_number', 'credit_amount_yer',
        'credit_reason', 'currency', 'issued_at',
      ];
      const rows: Array<Record<string, unknown>> = [{
        record_type: 'invoice',
        invoice_number: view.invoiceNumber,
        suborder_number: view.suborderNumber,
        order_number: view.orderNumber,
        status: view.status,
        is_demo: view.isDemo,
        demo_label_ar: view.demoLabelAr ?? '',
        seller_name_ar: view.sellerNameAr ?? '',
        customer_name: view.customerName,
        items_subtotal_yer: view.itemsSubtotalYer,
        coupon_discount_share_yer: view.couponDiscountShareYer,
        loyalty_discount_share_yer: view.loyaltyDiscountShareYer,
        delivery_fee_share_yer: view.deliveryFeeShareYer,
        total_yer: view.totalYer,
        commission_yer: view.commissionYer,
        net_payable_yer: view.netPayableYer,
        currency: view.currency,
        issued_at: view.issuedAt,
      }];
      for (const line of view.lines) {
        rows.push({
          record_type: 'line',
          invoice_number: view.invoiceNumber,
          is_demo: view.isDemo,
          demo_label_ar: view.demoLabelAr ?? '',
          product_name_ar: line.productNameAr ?? '',
          variant_name_ar: line.variantNameAr ?? '',
          quantity: line.quantity,
          unit_price_yer: line.unitPriceYer,
          line_total_yer: line.lineTotalYer,
          currency: view.currency,
        });
      }
      for (const note of view.creditNotes) {
        rows.push({
          record_type: 'credit_note',
          invoice_number: view.invoiceNumber,
          is_demo: note.isDemo,
          demo_label_ar: note.demoLabelAr ?? '',
          credit_note_number: note.creditNoteNumber,
          credit_amount_yer: note.amountYer,
          credit_reason: note.reason,
          currency: view.currency,
        });
      }
      const lines = [
        headers.map(csvCell).join(','),
        ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(',')),
      ];
      return {
        content: `\uFEFF${lines.join('\r\n')}\r\n`,
        contentType: 'text/csv; charset=utf-8',
        filename: `${base}.csv`,
      };
    }
    // نسخة طباعة HTML نظيفة عربية RTL؛ لا ادعاء PDF عربي كامل.
    const yer = (n: number) => `${n.toLocaleString('ar-YE')} ر.ي`;
    const lineRows = view.lines.map((l) => `<tr>
      <td>${escapeHtml(l.productNameAr ?? l.productNameEn ?? '')}
      ${l.variantNameAr ? ` — ${escapeHtml(l.variantNameAr)}` : ''}</td>
      <td>${l.quantity}</td><td>${yer(l.unitPriceYer)}</td>
      <td>${yer(l.lineTotalYer)}</td></tr>`).join('');
    const creditRows = view.creditNotes.map((c) => `<tr>
      <td>${escapeHtml(c.creditNoteNumber)}</td>
      <td>${escapeHtml(c.reason)}</td>
      <td>${yer(c.amountYer)}</td></tr>`).join('');
    const content = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>فاتورة ${escapeHtml(view.invoiceNumber)}</title>
<style>body{font-family:system-ui,sans-serif;margin:32px;color:#111}
table{width:100%;border-collapse:collapse;margin:16px 0}
th,td{border:1px solid #ccc;padding:8px;text-align:start}
.demo{background:#fff3cd;border:2px solid #d39e00;padding:12px;
font-weight:700;text-align:center}
.void{background:#f8d7da;border:2px solid #c82333;padding:12px;
font-weight:700;text-align:center}
@media print{body{margin:12px}}</style></head><body>
<h1>فاتورة ${escapeHtml(view.invoiceNumber)}</h1>
${view.isDemo ? `<p class="demo">${escapeHtml(view.demoLabelAr)}</p>` : ''}
${view.status === 'void'
    ? `<p class="void">فاتورة مبطلة — ${escapeHtml(view.voidReason ?? '')}</p>`
    : ''}
<p>الطلب: ${escapeHtml(view.orderNumber)} ·
الطلب الفرعي: ${escapeHtml(view.suborderNumber)} ·
البائع: ${escapeHtml(view.sellerNameAr ?? '')} ·
العميل: ${escapeHtml(view.customerName)} ·
تاريخ الإصدار: ${escapeHtml(view.issuedAt)}</p>
<table><thead><tr><th>المنتج</th><th>الكمية</th>
<th>سعر الوحدة</th><th>الإجمالي</th></tr></thead>
<tbody>${lineRows}</tbody></table>
<table><tbody>
<tr><td>مجموع العناصر</td><td>${yer(view.itemsSubtotalYer)}</td></tr>
<tr><td>خصم كوبون</td><td>${yer(view.couponDiscountShareYer)}</td></tr>
<tr><td>خصم نقاط ولاء</td><td>${yer(view.loyaltyDiscountShareYer)}</td></tr>
<tr><td>حصة رسم التوصيل</td><td>${yer(view.deliveryFeeShareYer)}</td></tr>
<tr><td><b>الإجمالي</b></td><td><b>${yer(view.totalYer)}</b></td></tr>
<tr><td>عمولة المنصة (لقطة)</td><td>${yer(view.commissionYer)}</td></tr>
<tr><td>صافي مستحق البائع</td><td>${yer(view.netPayableYer)}</td></tr>
<tr><td>إشعارات دائنة</td><td>${yer(view.creditedYer)}</td></tr>
<tr><td>الرصيد بعد الإشعارات</td><td>${yer(view.balanceYer)}</td></tr>
</tbody></table>
${view.creditNotes.length
    ? `<h2>إشعارات دائنة</h2><table><thead><tr><th>الرقم</th>
<th>السبب</th><th>المبلغ</th></tr></thead>
<tbody>${creditRows}</tbody></table>` : ''}
<p>لقطة إصدار ثابتة؛ أي تصحيح مالي بإشعار دائن مرتبط لا بتعديل
هذه الفاتورة. نسخة طباعة HTML — ليست PDF.</p>
</body></html>`;
    return {
      content,
      contentType: 'text/html; charset=utf-8',
      filename: `${base}.html`,
    };
  }
}
