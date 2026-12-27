import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 14: تقارير تشغيل وإطلاق تجريبي صنعاء.
 * المؤشرات والتنبيهات قراءة حيّة من PostgreSQL (مصدر الحقيقة
 * الوحيد) بلا نسخ أرقام وبلا تعديل أي سجل مالي. التجريبي موسوم
 * ومفصول عن التشغيلي الحقيقي في كل قسم: طلب حقيقي = عميل غير
 * تجريبي وكل بائعي عناصره غير تجريبيين، وغيره تجريبي/مختلط.
 * قائمة الإطلاق قرار إدارة صريح مدقّق؛ الأدلة تُحسب من القاعدة
 * ولا يُقبل «جاهز» لبند دليله غير مستوفٍ، فلا تُعلَّم جاهزة
 * ببيانات تجريبية أبداً.
 */

const bad = (code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) =>
  bilingualError(status, code, ar, en);

export const SANAAGOVERNORATES = ['sanaa-city', 'sanaa'] as const;

export interface ChecklistDefinition {
  key: string;
  titleAr: string;
  titleEn: string;
  /** evidence: دليل قاعدة يمنع ready عند عدم استيفائه؛ external: إقرار إدارة موثق. */
  kind: 'evidence' | 'external';
  ownerAr: string;
}

export const LAUNCH_CHECKLIST: readonly ChecklistDefinition[] = [
  { key: 'transfer_accounts', titleAr: 'حسابات تحويل حقيقية مضافة من الإدارة', titleEn: 'Real transfer accounts added by admin', kind: 'evidence', ownerAr: 'شهاب يضيف حساباته الحقيقية صراحة من اللوحة' },
  { key: 'commission', titleAr: 'نسبة عمولة مقررة من صاحب المشروع', titleEn: 'Commission rate decided by owner', kind: 'evidence', ownerAr: 'شهاب يقرّ النسبة (أو 0% صراحة للإطلاق التجريبي)' },
  { key: 'return_policy', titleAr: 'سياسة إرجاع ومنازعات مضبوطة من الإدارة', titleEn: 'Return/dispute policy configured by admin', kind: 'evidence', ownerAr: 'شهاب/الإدارة يضبطان المهل والاستثناءات' },
  { key: 'delivery_fees', titleAr: 'رسوم توصيل صنعاء مقررة في جدول إدارة', titleEn: 'Sanaa delivery fees in an admin table', kind: 'evidence', ownerAr: 'شهاب يقرّ رسوماً حقيقية في جدول الإدارة؛ التجريبي المزروع لا يُحتسب' },
  { key: 'sanaa_districts', titleAr: 'مديريات صنعاء مكتملة غير عيّنة', titleEn: 'Sanaa districts complete, not sample', kind: 'evidence', ownerAr: 'مصدر رسمي/إدخال إدارة لمديريات أمانة العاصمة وصنعاء' },
  { key: 'drivers', titleAr: 'سائقون حقيقيون مسجلون', titleEn: 'Real drivers registered', kind: 'evidence', ownerAr: 'تسجيل سائقين حقيقيين واتفاق تشغيل' },
  { key: 'sellers', titleAr: 'بائعون حقيقيون نشطون في صنعاء', titleEn: 'Real active sellers in Sanaa', kind: 'evidence', ownerAr: 'اعتماد بائعين حقيقيين في أمانة العاصمة/صنعاء' },
  { key: 'products', titleAr: 'منتجات حقيقية منشورة بمخزون في صنعاء', titleEn: 'Real published in-stock products in Sanaa', kind: 'evidence', ownerAr: 'نشر منتجات حقيقية بصور وأسعار ومخزون' },
  { key: 'hosting', titleAr: 'استضافة إنتاج وقاعدة مدارة وTLS ومراقبة خادم', titleEn: 'Production hosting, managed DB, TLS, monitoring', kind: 'external', ownerAr: 'قرار وإنفاق صريحان من شهاب' },
  { key: 'backups', titleAr: 'نسخ احتياطية مجدولة مشفرة واستعادة مجربة', titleEn: 'Scheduled encrypted backups and tested restore', kind: 'external', ownerAr: 'إعداد خارجي وتمرين استعادة موثق' },
  { key: 'sms', titleAr: 'مزود SMS حقيقي لرموز التحقق', titleEn: 'Real SMS provider for OTP', kind: 'external', ownerAr: 'حساب وعقد ومفاتيح مزود رسمي' },
  { key: 'fcm', titleAr: 'إشعارات FCM حقيقية', titleEn: 'Real FCM push notifications', kind: 'external', ownerAr: 'مشروع Firebase ومفاتيح وتطبيق' },
  { key: 'delivery_company', titleAr: 'شركة توصيل بعقد وWebhooks موقعة', titleEn: 'Delivery company contract and signed webhooks', kind: 'external', ownerAr: 'حساب وعقد ومفاتيح شركة توصيل' },
] as const;

const HOUR = 3_600_000;

function adenDayStart(date: string): Date {
  // Asia/Aden = UTC+3 ثابتاً بلا توقيت صيفي.
  return new Date(`${date}T00:00:00.000+03:00`);
}

function parseFilters(query: Record<string, string | undefined>) {
  const allowed = ['from', 'to', 'governorate', 'sellerId', 'paymentMethod'];
  for (const key of Object.keys(query)) {
    if (!allowed.includes(key)) {
      throw bad('INVALID_FILTER', `فلتر غير معروف: ${key}`, `Unknown filter: ${key}`);
    }
  }
  const dateOk = (v?: string) => v === undefined || /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (!dateOk(query.from) || !dateOk(query.to)) {
    throw bad('INVALID_DATE', 'التاريخ بصيغة YYYY-MM-DD', 'Date must be YYYY-MM-DD');
  }
  const from = query.from ? adenDayStart(query.from) : undefined;
  const to = query.to
    ? new Date(adenDayStart(query.to).getTime() + 24 * HOUR)
    : undefined;
  if (from && to && from >= to) {
    throw bad('INVALID_PERIOD', 'بداية الفترة بعد نهايتها', 'Period start is after its end');
  }
  if (query.paymentMethod && !['cod', 'manual_transfer'].includes(query.paymentMethod)) {
    throw bad('INVALID_PAYMENT_METHOD', 'طريقة دفع غير صالحة', 'Invalid payment method');
  }
  return {
    from, to,
    fromDate: query.from ?? null,
    toDate: query.to ?? null,
    governorate: query.governorate || undefined,
    sellerId: query.sellerId || undefined,
    paymentMethod: query.paymentMethod || undefined,
  };
}

type Filters = ReturnType<typeof parseFilters>;

function byStatus<T extends { status: string }>(rows: T[], amount?: (r: T) => number) {
  const out: Record<string, { count: number; amountYer: number }> = {};
  for (const r of rows) {
    out[r.status] ??= { count: 0, amountYer: 0 };
    out[r.status].count++;
    if (amount) out[r.status].amountYer += amount(r);
  }
  return out;
}

const sum = <T,>(rows: T[], pick: (r: T) => number) =>
  rows.reduce((a, r) => a + pick(r), 0);

@Injectable()
export class OperationsService {
  constructor(private readonly prisma: PrismaService) {}

  private async validateFilterRefs(f: Filters) {
    if (f.governorate) {
      const gov = await this.prisma.governorate.findUnique({ where: { code: f.governorate } });
      if (!gov) throw bad('INVALID_GOVERNORATE', 'محافظة غير موجودة', 'Governorate not found');
    }
    if (f.sellerId) {
      const seller = await this.prisma.seller.findUnique({ where: { id: f.sellerId } });
      if (!seller) throw bad('INVALID_SELLER', 'بائع غير موجود', 'Seller not found');
    }
  }

  /** لوحة مؤشرات تشغيل واحدة بفلاتر، مع فصل تجريبي/حقيقي ومطابقة دفتر. */
  async dashboard(query: Record<string, string | undefined>) {
    const f = parseFilters(query);
    await this.validateFilterRefs(f);
    const period = f.from || f.to
      ? { createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) } }
      : {};
    const orders = await this.prisma.order.findMany({
      where: {
        ...period,
        ...(f.governorate ? { governorateCode: f.governorate } : {}),
        ...(f.paymentMethod ? { paymentMethod: f.paymentMethod } : {}),
        ...(f.sellerId ? { items: { some: { sellerId: f.sellerId } } } : {}),
      },
      include: {
        items: { select: { sellerId: true, lineTotalYer: true, quantity: true } },
        customer: { select: { isDemo: true } },
      },
      orderBy: { seq: 'asc' },
    });
    const orderIds = orders.map((o) => o.id);
    const sellerIds = [...new Set(orders.flatMap((o) => o.items.map((i) => i.sellerId).filter(Boolean) as string[]))];
    const sellersById = new Map(
      (await this.prisma.seller.findMany({
        where: { id: { in: sellerIds } },
        select: { id: true, isDemo: true, governorateCode: true, status: true, nameAr: true },
      })).map((s) => [s.id, s]),
    );
    const isRealOrder = (o: (typeof orders)[number]) =>
      !o.customer.isDemo
      && o.items.every((i) => i.sellerId && sellersById.get(i.sellerId)?.isDemo === false);
    const realOrders = orders.filter(isRealOrder);
    const demoOrders = orders.filter((o) => !isRealOrder(o));
    const scopedItemTotal = (o: (typeof orders)[number]) =>
      sum(o.items.filter((i) => !f.sellerId || i.sellerId === f.sellerId), (i) => i.lineTotalYer);
    const orderTotals = (rows: typeof orders) => ({
      count: rows.length,
      grossItemsYer: sum(rows, scopedItemTotal),
      subtotalYer: sum(rows, (o) => o.subtotalYer),
      discountYer: sum(rows, (o) => o.discountYer),
      deliveryFeeYer: sum(rows, (o) => o.deliveryFeeYer),
      totalYer: sum(rows, (o) => o.totalYer),
      currency: 'YER' as const,
    });
    const delivered = orders.filter((o) => o.status === 'delivered');
    const cancelled = orders.filter((o) => o.status === 'cancelled');

    const [shipments, payments, payables, disputes, returns, refunds] = await Promise.all([
      this.prisma.shipment.findMany({ where: { orderId: { in: orderIds } } }),
      this.prisma.orderPayment.findMany({ where: { orderId: { in: orderIds } } }),
      this.prisma.sellerPayable.findMany({
        where: { orderId: { in: orderIds }, ...(f.sellerId ? { sellerId: f.sellerId } : {}) },
      }),
      this.prisma.dispute.findMany({
        where: { orderId: { in: orderIds }, ...(f.sellerId ? { sellerId: f.sellerId } : {}) },
      }),
      this.prisma.returnRequest.findMany({
        where: { orderId: { in: orderIds }, ...(f.sellerId ? { sellerId: f.sellerId } : {}) },
        include: { items: { select: { lineAmountYer: true, restockedQuantity: true } } },
      }),
      this.prisma.refund.findMany({
        where: { orderId: { in: orderIds }, ...(f.sellerId ? { sellerId: f.sellerId } : {}) },
      }),
    ]);
    const returnPickups = await this.prisma.returnPickupTask.findMany({
      where: { returnId: { in: returns.map((r) => r.id) } },
    });
    const shipmentIds = shipments.map((s) => s.id);
    const [collections, codSettlements, ledger] = await Promise.all([
      this.prisma.codCollection.findMany({ where: { shipmentId: { in: shipmentIds } } }),
      this.prisma.codSettlement.findMany({ where: { shipmentId: { in: shipmentIds } } }),
      this.prisma.financialLedgerEntry.findMany({
        where: { orderId: { in: orderIds } },
        orderBy: { seq: 'asc' },
      }),
    ]);
    // تسويات: بنطاق بائع/فترة إنشاء، وبنودها تُصفّى بمحافظة/طريقة
    // طلب المستحق حتى لا تختلط أرقام خارج الفلتر.
    const settlementsAll = await this.prisma.sellerSettlement.findMany({
      where: {
        ...(f.sellerId ? { sellerId: f.sellerId } : {}),
        ...(f.from || f.to ? { createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) } } : {}),
      },
      include: {
        items: {
          include: {
            payable: { select: { orderId: true, paymentMethod: true, sellerId: true } },
          },
        },
      },
    });
    const orderGov = new Map(orders.map((o) => [o.id, o.governorateCode]));
    const settlements = settlementsAll
      .map((s) => ({
        ...s,
        scopedItems: s.items.filter((i) =>
          i.status === 'included'
          && (!f.governorate || orderGov.get(i.payable.orderId) === f.governorate)
          && (!f.paymentMethod || i.payable.paymentMethod === f.paymentMethod)
          && (!f.from && !f.to ? true : orderIds.includes(i.payable.orderId) || true)),
      }))
      .filter((s) => s.scopedItems.length > 0 || (!f.governorate && !f.paymentMethod));

    const [catalogSellers, catalogProducts] = await Promise.all([
      this.prisma.seller.findMany({
        where: {
          ...(f.governorate ? { governorateCode: f.governorate } : {}),
          ...(f.sellerId ? { id: f.sellerId } : {}),
        },
        select: { id: true, status: true, isDemo: true },
      }),
      this.prisma.product.findMany({
        where: {
          deletedAt: null,
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
          ...(f.governorate ? { seller: { governorateCode: f.governorate } } : {}),
        },
        select: {
          id: true, status: true, isDemo: true, lowStockThreshold: true,
          variants: { where: { deletedAt: null, isActive: true }, select: { stock: true, lowStockThreshold: true } },
        },
      }),
    ]);
    const lowStockProducts = catalogProducts.filter((p) =>
      p.status === 'published'
      && p.variants.some((v) => v.stock <= (v.lowStockThreshold ?? p.lowStockThreshold)));

    // مطابقة دفتر: نفس منطق تقارير المال القائمة، على نطاق الفلتر.
    const originalType = new Map<string, string>();
    for (const e of ledger) if (e.entryType !== 'reversal') originalType.set(e.id, e.entryType);
    const ledgerSum = (type: string) => sum(
      ledger.filter((e) => {
        const effective = e.entryType === 'reversal' && e.reversalOfId
          ? originalType.get(e.reversalOfId)
          : e.entryType;
        if (effective !== type) return false;
        if (f.sellerId && e.sellerId && e.sellerId !== f.sellerId) return false;
        return true;
      }),
      (e) => e.amountYer,
    );
    const livePayables = payables.filter((p) => p.status !== 'REVERSED');
    const payableGross = sum(livePayables, (p) => p.grossYer - p.refundedGrossYer);
    const payableCommission = sum(livePayables, (p) => p.commissionYer - p.refundedCommissionYer);
    const payableNet = sum(livePayables, (p) => p.netYer - p.refundedYer);
    const codCollectedCache = sum(shipments, (s) => s.codCollectedYer);
    const codCollectedRows = sum(collections, (c) => c.amountYer);
    const codSettledCache = sum(shipments, (s) => s.codSettledYer);
    const codSettledRows = sum(codSettlements, (s) => s.amountYer);
    const manualApprovedOrBeyond = sum(
      payments.filter((p) => ['APPROVED', 'REFUND_PENDING', 'REFUNDED'].includes(p.status)),
      (p) => p.amountYer,
    );
    const manualReceivedLedger = ledgerSum('manual_transfer_received');
    const refundApproved = sum(
      refunds.filter((r) => ['APPROVED', 'EXECUTED'].includes(r.status)), (r) => r.amountYer);
    const refundExecuted = sum(
      refunds.filter((r) => r.status === 'EXECUTED'), (r) => r.amountYer);
    const refundDueLedger = sum(
      ledger.filter((e) => e.entryType === 'customer_refund_due' && e.refundId),
      (e) => e.amountYer);
    const refundPaidLedger = -sum(
      ledger.filter((e) => ['customer_refund_paid', 'manual_transfer_refund_paid'].includes(e.entryType) && e.refundId),
      (e) => e.amountYer);
    const reconciliationLines = [
      { key: 'cod_collected_cache_vs_collections', labelAr: 'محصّل COD في الشحنات مقابل دفتر التحصيل', leftYer: codCollectedCache, rightYer: codCollectedRows },
      { key: 'cod_settled_cache_vs_settlements', labelAr: 'مسوّى COD في الشحنات مقابل دفتر التسوية', leftYer: codSettledCache, rightYer: codSettledRows },
      { key: 'manual_approved_vs_ledger_received', labelAr: 'مدفوعات تحويل معتمدة مقابل دفتر الاستلام', leftYer: manualApprovedOrBeyond, rightYer: manualReceivedLedger },
      { key: 'payables_gross_vs_ledger', labelAr: 'إجمالي مستحقات البائعين مقابل دفتر المبيعات', leftYer: payableGross, rightYer: ledgerSum('seller_gross_sale') },
      { key: 'payables_commission_vs_ledger', labelAr: 'عمولة المستحقات مقابل دفتر العمولة', leftYer: payableCommission, rightYer: ledgerSum('platform_commission') },
      { key: 'payables_net_vs_ledger', labelAr: 'صافي المستحقات مقابل دفتر صافي البائع', leftYer: payableNet, rightYer: ledgerSum('seller_net_payable') },
      { key: 'refund_approved_vs_ledger_due', labelAr: 'استردادات معتمدة مقابل مستحق الرد في الدفتر', leftYer: refundApproved, rightYer: refundDueLedger },
      { key: 'refund_executed_vs_ledger_paid', labelAr: 'استردادات منفذة مقابل مدفوع الرد في الدفتر', leftYer: refundExecuted, rightYer: refundPaidLedger },
    ].map((l) => ({ ...l, differenceYer: l.leftYer - l.rightYer, match: l.leftYer === l.rightYer }));

    return {
      generatedAt: new Date().toISOString(),
      filters: {
        from: f.fromDate, to: f.toDate,
        governorate: f.governorate ?? null,
        sellerId: f.sellerId ?? null,
        paymentMethod: f.paymentMethod ?? null,
        timezone: 'Asia/Aden',
      },
      scopeNoteAr:
        'الأرقام حيّة من PostgreSQL. «حقيقي» طلب عميله وبائعوه غير تجريبيين، و«تجريبي/مختلط» غير ذلك؛ لا تُقدَّم أرقام تجريبية على أنها تشغيل فعلي. عند فلتر بائع تكون المبيعات بعناصره فقط، وCOD/الشحنة بإجمالي الطلب.',
      orders: {
        ...orderTotals(orders),
        byStatus: byStatus(orders, (o) => o.totalYer),
        byPaymentMethod: {
          cod: orderTotals(orders.filter((o) => o.paymentMethod === 'cod')),
          manualTransfer: orderTotals(orders.filter((o) => o.paymentMethod === 'manual_transfer')),
        },
        real: orderTotals(realOrders),
        demoOrMixed: orderTotals(demoOrders),
        cancellations: {
          count: cancelled.length,
          totalYer: sum(cancelled, (o) => o.totalYer),
          ratePercent: orders.length ? Math.round((cancelled.length / orders.length) * 1000) / 10 : 0,
        },
        delivered: {
          count: delivered.length,
          grossItemsYer: sum(delivered, scopedItemTotal),
          totalYer: sum(delivered, (o) => o.totalYer),
          realCount: delivered.filter(isRealOrder).length,
          demoOrMixedCount: delivered.filter((o) => !isRealOrder(o)).length,
        },
        averageOrderTotalYer: orders.length
          ? Math.round(sum(orders, (o) => o.totalYer) / orders.length) : 0,
      },
      delivery: {
        shipments: shipments.length,
        byStatus: byStatus(shipments),
        delivered: shipments.filter((s) => s.status === 'delivered').length,
        failedOrReturned: shipments.filter((s) => ['delivery_failed', 'returned'].includes(s.status)).length,
        active: shipments.filter((s) => ['assigned', 'picked_up', 'on_the_way', 'arrived'].includes(s.status)).length,
      },
      cod: {
        dueYer: sum(shipments, (s) => s.codDueYer),
        collectedYer: codCollectedRows,
        outstandingYer: sum(shipments, (s) => Math.max(0, s.codDueYer - s.codCollectedYer)),
        settledYer: codSettledRows,
        unsettledCollectedYer: codCollectedRows - codSettledRows,
        collections: collections.length,
        currency: 'YER' as const,
      },
      manualTransfer: {
        payments: payments.length,
        byStatus: byStatus(payments, (p) => p.amountYer),
        approvedOrBeyondYer: manualApprovedOrBeyond,
        awaitingReview: payments.filter((p) => ['RECEIPT_SUBMITTED', 'UNDER_REVIEW'].includes(p.status)).length,
        expired: payments.filter((p) => p.status === 'EXPIRED').length,
        currency: 'YER' as const,
      },
      sellerFinance: {
        payables: payables.length,
        byStatus: byStatus(payables, (p) => p.netYer - p.refundedYer),
        grossYer: payableGross,
        commissionYer: payableCommission,
        netYer: payableNet,
        heldYer: sum(livePayables, (p) => p.heldYer),
        frozenYer: sum(livePayables, (p) => p.frozenYer),
        paidYer: sum(livePayables, (p) => p.paidYer),
        refundedYer: sum(livePayables, (p) => p.refundedYer),
        settlements: settlements.length,
        settlementsByStatus: Object.fromEntries(
          [...new Set(settlements.map((s) => s.status))].sort().map((status) => {
            const rows = settlements.filter((s) => s.status === status);
            return [status, {
              count: rows.length,
              amountYer: sum(rows, (s) => sum(s.scopedItems, (i) => i.amountYer)),
            }];
          }),
        ),
        currency: 'YER' as const,
      },
      afterSales: {
        disputes: disputes.length,
        disputesByStatus: byStatus(disputes, (d) => d.claimedAmountYer ?? 0),
        frozenYer: sum(disputes, (d) => d.frozenYer),
        returns: returns.length,
        returnsByStatus: byStatus(returns, (r) => sum(r.items, (i) => i.lineAmountYer)),
        restockedUnits: sum(returns, (r) => sum(r.items, (i) => i.restockedQuantity)),
        refunds: refunds.length,
        refundsByStatus: byStatus(refunds, (r) => r.amountYer),
        refundApprovedYer: refundApproved,
        refundExecutedYer: refundExecuted,
        refundApprovedUnexecutedYer: refundApproved - refundExecuted,
        // استلام ميداني وفحص (الدفعة 20): مهام ورسم وتجميد إرجاع.
        returnPickups: returnPickups.length,
        returnPickupsByStatus: byStatus(returnPickups, () => 0),
        returnPickupFailed: returnPickups.filter((t) => t.status === 'pickup_failed').length,
        returnPickupOverdueWindow: returnPickups.filter((t) =>
          ['assigned', 'accepted', 'on_the_way', 'arrived'].includes(t.status)
          && t.scheduledTo < new Date()).length,
        returnPickupAwaitingInspection: returns.filter((r) =>
          ['PICKED_UP', 'RECEIVED'].includes(r.status)).length,
        returnPickupFeeCashWithDriversYer: sum(returns, (r) =>
          r.pickupFeeSettlementStatus === 'cash_collected_by_driver'
            ? r.pickupFeeAmountYer : 0),
        returnPickupFeeOutstandingYer: sum(returns, (r) =>
          r.pickupFeeRemainingYer),
        returnFrozenYer: sum(returns, (r) => r.frozenYer),
        currency: 'YER' as const,
      },
      catalog: {
        sellers: catalogSellers.length,
        sellersActive: catalogSellers.filter((s) => s.status === 'active').length,
        sellersSuspended: catalogSellers.filter((s) => s.status === 'suspended').length,
        sellersReal: catalogSellers.filter((s) => !s.isDemo).length,
        sellersDemo: catalogSellers.filter((s) => s.isDemo).length,
        products: catalogProducts.length,
        productsByStatus: byStatus(catalogProducts),
        productsReal: catalogProducts.filter((p) => !p.isDemo).length,
        productsDemo: catalogProducts.filter((p) => p.isDemo).length,
        publishedInStock: catalogProducts.filter((p) =>
          p.status === 'published' && p.variants.some((v) => v.stock > 0)).length,
        lowStockProducts: lowStockProducts.length,
      },
      reconciliation: {
        allMatch: reconciliationLines.every((l) => l.match),
        lines: reconciliationLines,
        noteAr:
          'مطابقة على نطاق الفلتر نفسه بين سجلات الأعمال والدفتر المالي؛ أي فرق يظهر برقمه ولا يُخفى. تقارير المال التفصيلية القائمة تبقى مصدر التفاصيل.',
      },
      alerts: await this.alerts(f),
    };
  }

  /** تنبيهات تشغيل حالية من القاعدة بعتبات موثقة، بلا إرسال خارجي. */
  async alerts(f: Filters) {
    const now = new Date();
    const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
    const orderScope = {
      ...(f.governorate ? { governorateCode: f.governorate } : {}),
      ...(f.paymentMethod ? { paymentMethod: f.paymentMethod } : {}),
      ...(f.sellerId ? { items: { some: { sellerId: f.sellerId } } } : {}),
    };
    const [
      stuckOrders, expiredPayments, awaitingReview, lateShipments,
      codShortfall, pendingSettlements, overdueDisputes, dueSoonDisputes,
      unexecutedRefunds, frozenPayables, lowStock, debitLedger,
    ] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          ...orderScope,
          status: { in: ['pending_confirmation', 'confirmed', 'preparing'] },
          updatedAt: { lt: ago(24) },
        },
        select: { id: true, orderNumber: true, status: true, updatedAt: true },
        orderBy: { updatedAt: 'asc' }, take: 100,
      }),
      this.prisma.orderPayment.findMany({
        where: {
          OR: [
            { status: 'EXPIRED' },
            { status: 'PENDING_PAYMENT', expiresAt: { lt: now } },
          ],
          order: orderScope,
        },
        select: { id: true, status: true, amountYer: true, expiresAt: true, order: { select: { orderNumber: true } } },
        orderBy: { expiresAt: 'asc' }, take: 100,
      }),
      this.prisma.orderPayment.findMany({
        where: {
          status: { in: ['RECEIPT_SUBMITTED', 'UNDER_REVIEW'] },
          submittedAt: { lt: ago(24) },
          order: orderScope,
        },
        select: { id: true, status: true, amountYer: true, submittedAt: true, order: { select: { orderNumber: true } } },
        orderBy: { submittedAt: 'asc' }, take: 100,
      }),
      this.prisma.shipment.findMany({
        where: {
          status: { in: ['assigned', 'picked_up', 'on_the_way', 'arrived'] },
          createdAt: { lt: ago(24) },
          order: orderScope,
        },
        select: { id: true, orderNumber: true, status: true, createdAt: true },
        orderBy: { createdAt: 'asc' }, take: 100,
      }),
      this.prisma.shipment.findMany({
        where: {
          status: 'delivered', codDueYer: { gt: 0 },
          order: orderScope,
        },
        select: { id: true, orderNumber: true, codDueYer: true, codCollectedYer: true, codShortfallReason: true },
        take: 500,
      }),
      this.prisma.sellerSettlement.findMany({
        where: {
          status: { in: ['PENDING_APPROVAL', 'APPROVED', 'PROCESSING'] },
          updatedAt: { lt: ago(48) },
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
        },
        select: { id: true, sellerId: true, status: true, netYer: true, updatedAt: true },
        orderBy: { updatedAt: 'asc' }, take: 100,
      }),
      this.prisma.dispute.findMany({
        where: {
          status: { in: ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW'] },
          responseDueAt: { lt: now },
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
          order: orderScope,
        },
        select: { id: true, status: true, responseDueAt: true, frozenYer: true, order: { select: { orderNumber: true } } },
        orderBy: { responseDueAt: 'asc' }, take: 100,
      }),
      this.prisma.dispute.findMany({
        where: {
          status: { in: ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW'] },
          responseDueAt: { gte: now, lt: new Date(now.getTime() + 12 * HOUR) },
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
          order: orderScope,
        },
        select: { id: true, status: true, responseDueAt: true, frozenYer: true, order: { select: { orderNumber: true } } },
        orderBy: { responseDueAt: 'asc' }, take: 100,
      }),
      this.prisma.refund.findMany({
        where: {
          status: 'APPROVED',
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
          order: orderScope,
        },
        select: { id: true, amountYer: true, approvedAt: true, order: { select: { orderNumber: true } } },
        orderBy: { approvedAt: 'asc' }, take: 100,
      }),
      this.prisma.sellerPayable.findMany({
        where: {
          frozenYer: { gt: 0 },
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
          order: orderScope,
        },
        select: { id: true, sellerId: true, frozenYer: true, order: { select: { orderNumber: true } } },
        take: 100,
      }),
      this.prisma.product.findMany({
        where: {
          status: 'published', deletedAt: null, archivedAt: null,
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
          ...(f.governorate ? { seller: { governorateCode: f.governorate } } : {}),
        },
        select: {
          id: true, nameAr: true, isDemo: true, lowStockThreshold: true,
          variants: { where: { deletedAt: null, isActive: true }, select: { stock: true, lowStockThreshold: true } },
        },
        take: 500,
      }),
      this.prisma.financialLedgerEntry.findMany({
        where: {
          entryType: { in: ['seller_debit_due', 'seller_debit_repaid'] },
          ...(f.sellerId ? { sellerId: f.sellerId } : {}),
        },
        select: { sellerId: true, entryType: true, amountYer: true },
      }),
    ]);
    const shortfall = codShortfall.filter((s) => s.codCollectedYer < s.codDueYer);
    const low = lowStock.filter((p) => p.variants.some((v) => v.stock <= (v.lowStockThreshold ?? p.lowStockThreshold)));
    const debitBySeller = new Map<string, number>();
    for (const e of debitLedger) {
      if (!e.sellerId) continue;
      debitBySeller.set(e.sellerId, (debitBySeller.get(e.sellerId) ?? 0) + e.amountYer);
    }
    const debtors = [...debitBySeller.entries()]
      .filter(([, v]) => v > 0)
      .map(([sellerId, amountYer]) => ({ sellerId, amountYer }));
    const alert = (
      key: string, labelAr: string, severity: 'high' | 'medium' | 'low',
      count: number, amountYer: number, thresholdAr: string,
      samples: unknown[],
    ) => ({ key, labelAr, severity, count, amountYer, currency: 'YER' as const, thresholdAr, samples: samples.slice(0, 5) });
    return [
      alert('stuck_orders', 'طلبات عالقة بلا تقدم', 'high', stuckOrders.length, 0,
        'بانتظار تأكيد/مؤكد/قيد تجهيز ولم يتحدث منذ 24 ساعة',
        stuckOrders.map((o) => ({ orderNumber: o.orderNumber, status: o.status, since: o.updatedAt.toISOString() }))),
      alert('expired_payments', 'دفع تحويل منتهي المهلة', 'high', expiredPayments.length,
        sum(expiredPayments, (p) => p.amountYer),
        'منتهٍ أو بانتظار دفع تجاوز مهلته',
        expiredPayments.map((p) => ({ orderNumber: p.order.orderNumber, status: p.status, amountYer: p.amountYer }))),
      alert('payments_awaiting_review', 'إيصالات بانتظار مراجعة', 'medium', awaitingReview.length,
        sum(awaitingReview, (p) => p.amountYer),
        'مقدَّم أو قيد مراجعة منذ أكثر من 24 ساعة',
        awaitingReview.map((p) => ({ orderNumber: p.order.orderNumber, status: p.status, amountYer: p.amountYer }))),
      alert('late_shipments', 'شحنات متأخرة', 'high', lateShipments.length, 0,
        'نشطة منذ أكثر من 24 ساعة دون تسليم',
        lateShipments.map((s) => ({ orderNumber: s.orderNumber, status: s.status, since: s.createdAt.toISOString() }))),
      alert('cod_shortfall', 'تحصيل COD ناقص بعد التسليم', 'high', shortfall.length,
        sum(shortfall, (s) => s.codDueYer - s.codCollectedYer),
        'مسلّم ومحصّله أقل من مستحقه',
        shortfall.map((s) => ({ orderNumber: s.orderNumber, dueYer: s.codDueYer, collectedYer: s.codCollectedYer, reason: s.codShortfallReason }))),
      alert('pending_settlements', 'تسويات بائعين معلقة', 'medium', pendingSettlements.length,
        sum(pendingSettlements, (s) => s.netYer),
        'بانتظار اعتماد/معتمدة/قيد صرف ولم تتحدث منذ 48 ساعة',
        pendingSettlements.map((s) => ({ id: s.id, sellerId: s.sellerId, status: s.status, netYer: s.netYer }))),
      alert('disputes_overdue', 'منازعات تجاوزت مهلة الرد', 'high', overdueDisputes.length,
        sum(overdueDisputes, (d) => d.frozenYer),
        'مهلة الرد انقضت والقضية مفتوحة',
        overdueDisputes.map((d) => ({ orderNumber: d.order.orderNumber, status: d.status, responseDueAt: d.responseDueAt.toISOString() }))),
      alert('disputes_due_soon', 'منازعات قريبة من انتهاء مهلة الرد', 'medium', dueSoonDisputes.length,
        sum(dueSoonDisputes, (d) => d.frozenYer),
        'مهلة الرد تنتهي خلال 12 ساعة',
        dueSoonDisputes.map((d) => ({ orderNumber: d.order.orderNumber, status: d.status, responseDueAt: d.responseDueAt.toISOString() }))),
      alert('refunds_approved_unexecuted', 'استردادات معتمدة لم تُنفذ', 'high', unexecutedRefunds.length,
        sum(unexecutedRefunds, (r) => r.amountYer),
        'معتمدة ولم يوثق تنفيذ ردها بعد',
        unexecutedRefunds.map((r) => ({ orderNumber: r.order.orderNumber, amountYer: r.amountYer, approvedAt: r.approvedAt?.toISOString() ?? null }))),
      alert('frozen_payables', 'مستحقات بائعين مجمدة بمنازعات', 'medium', frozenPayables.length,
        sum(frozenPayables, (p) => p.frozenYer),
        'مبلغ مجمد أكبر من صفر',
        frozenPayables.map((p) => ({ orderNumber: p.order.orderNumber, sellerId: p.sellerId, frozenYer: p.frozenYer }))),
      alert('seller_debt', 'أرصدة بائعين مدينة', 'high', debtors.length,
        sum(debtors, (d) => d.amountYer),
        'دين مستحق من استرداد بعد صرف لم يُسدد',
        debtors),
      alert('low_stock', 'منتجات منشورة بمخزون منخفض', 'low', low.length, 0,
        'متغير نشط عند حد التنبيه أو دونه',
        low.map((p) => ({ id: p.id, nameAr: p.nameAr, isDemo: p.isDemo, minStock: Math.min(...p.variants.map((v) => v.stock)) }))),
    ];
  }

  /** أدلة قائمة الإطلاق من القاعدة؛ التجريبي لا يُحتسب حقيقياً. */
  private async checklistEvidence() {
    const sanaa = [...SANAAGOVERNORATES];
    const [
      transferReal, transferDemo, commission, policy, districts,
      driversReal, driversDemo, sellersReal, sellersDemo,
      productsReal, productsDemo, deliveryFeeRules,
    ] = await Promise.all([
      this.prisma.manualTransferAccount.count({ where: { isActive: true, isDemo: false } }),
      this.prisma.manualTransferAccount.count({ where: { isActive: true, isDemo: true } }),
      // الدفعة 41: قاعدة سارية الآن فقط؛ مستقبلية السريان أو
      // منتهية لا تُحتسب دليل عمولة مقررة.
      this.prisma.commissionRule.findFirst({
        where: {
          sellerId: null, isActive: true,
          effectiveFrom: { lte: new Date() },
          OR: [
            { effectiveUntil: null },
            { effectiveUntil: { gt: new Date() } },
          ],
        },
        orderBy: { seq: 'desc' },
      }),
      this.prisma.afterSalesPolicy.findUnique({ where: { id: 'default' } }),
      this.prisma.district.groupBy({
        by: ['governorateCode', 'isSample'],
        where: { governorateCode: { in: sanaa }, isActive: true },
        _count: { _all: true },
      }),
      // الدفعة 41: سائق بحساب نشط فقط؛ المعطّل/المحذوف لا دليل.
      this.prisma.user.count({
        where: { role: 'driver', isDemo: false, accountStatus: 'active' },
      }),
      this.prisma.user.count({
        where: { role: 'driver', isDemo: true, accountStatus: 'active' },
      }),
      this.prisma.seller.count({ where: { status: 'active', isDemo: false, governorateCode: { in: sanaa } } }),
      this.prisma.seller.count({ where: { status: 'active', isDemo: true, governorateCode: { in: sanaa } } }),
      this.prisma.product.count({
        where: {
          status: 'published', deletedAt: null, archivedAt: null, isDemo: false,
          seller: { status: 'active', isDemo: false, governorateCode: { in: sanaa } },
          variants: { some: { deletedAt: null, isActive: true, stock: { gt: 0 } } },
        },
      }),
      this.prisma.product.count({
        where: {
          status: 'published', deletedAt: null, archivedAt: null,
          OR: [{ isDemo: true }, { seller: { isDemo: true } }],
          seller: { governorateCode: { in: sanaa } },
        },
      }),
      // قواعد رسم أساسية (محافظة/عامة بلا مديرية/منطقة/بائع/فئة)
      // نشطة وسارية الآن؛ التجريبي منفصل ولا يُحتسب.
      this.prisma.deliveryFeeRule.findMany({
        where: {
          isActive: true,
          districtCode: null, zoneId: null, sellerId: null, categoryId: null,
          OR: [{ governorateCode: null }, { governorateCode: { in: sanaa } }],
          effectiveFrom: { lte: new Date() },
          AND: [{
            OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: new Date() } }],
          }],
        },
        select: { governorateCode: true, isDemo: true, feeYer: true, freeThresholdYer: true },
      }),
    ]);
    const districtCount = (sample: boolean) => sum(
      districts.filter((d) => d.isSample === sample), (d) => d._count._all);
    const nonSampleDistricts = districtCount(false);
    const sampleDistricts = districtCount(true);
    // رسمي موثق المصدر في كل من أمانة العاصمة وصنعاء (الدفعة 25):
    // غير عيّنة بلا source_ref لا يُحتسب دليلاً.
    const sourcedOfficial = await this.prisma.district.groupBy({
      by: ['governorateCode'],
      where: {
        governorateCode: { in: sanaa }, isActive: true, isSample: false,
        sourceName: { not: null }, sourceRef: { not: null },
      },
      _count: { _all: true },
    });
    const sourcedGovCount = sourcedOfficial.filter(
      (d) => d._count._all > 0).length;
    const evidence: Record<string, { satisfied: boolean; realCount: number; demoCount: number; detailAr: string }> = {
      transfer_accounts: {
        satisfied: transferReal > 0, realCount: transferReal, demoCount: transferDemo,
        detailAr: `${transferReal} حساب حقيقي نشط، ${transferDemo} تجريبي لا يُحتسب`,
      },
      commission: {
        // القاعدة موجودة دائماً مزروعة 0%؛ الإقرار الموثق بملاحظة
        // القرار هو ما يجعلها جاهزة، لا وجودها وحده (manualStatus).
        satisfied: Boolean(commission),
        realCount: commission ? 1 : 0, demoCount: 0,
        detailAr: commission
          ? `القاعدة العامة الحالية ${commission.percentBps / 100}% + ${commission.fixedYer} ر.ي؛ الجاهزية تتطلب إقرار شهاب النسبة أو 0% صراحة بملاحظة`
          : 'لا قاعدة عمولة عامة نشطة',
      },
      return_policy: {
        // الدفعة 41: السياسة المزروعة الافتراضية وحدها ليست
        // ضبطاً إدارياً؛ الدليل يشترط ضبط إدارة فعلياً موثقاً.
        satisfied: Boolean(policy?.updatedByUserId),
        realCount: policy?.updatedByUserId ? 1 : 0, demoCount: 0,
        detailAr: policy
          ? `مهلة منازعة ${policy.disputeWindowDays} يوماً وإرجاع ${policy.returnWindowDays} ورد ${policy.sellerResponseHours} ساعة${policy.updatedByUserId ? ' مضبوطة من إدارة' : ' افتراضية مزروعة لم تضبطها إدارة بعد فلا تُحتسب جاهزية'}`
          : 'لا سياسة ما بعد بيع',
      },
      delivery_fees: (() => {
        const covers = (demo: boolean, gov: string) => deliveryFeeRules.some(
          (r) => r.isDemo === demo
            && (r.governorateCode === gov || r.governorateCode === null));
        const realCovered = sanaa.filter((gov) => covers(false, gov)).length;
        const demoCovered = sanaa.filter((gov) => covers(true, gov)).length;
        return {
          satisfied: realCovered === sanaa.length,
          realCount: realCovered,
          demoCount: demoCovered,
          detailAr: realCovered === sanaa.length
            ? 'قواعد رسم حقيقية غير تجريبية نشطة تغطي أمانة العاصمة وصنعاء في جدول الإدارة؛ الجاهزية تتطلب إقرار شهاب القيم بملاحظة موثقة'
            : `جدول رسوم إدارة قائم بلقطة في الطلب، لكن التغطية الحقيقية غير التجريبية ${realCovered}/2 (أمانة العاصمة وصنعاء) والتجريبية المزروعة ${demoCovered}/2 لا تُحتسب؛ لا تُعلَّم جاهزة إلا بقرار شهاب وقيم حقيقية يقرّها`,
        };
      })(),
      sanaa_districts: {
        satisfied: sourcedGovCount === sanaa.length && sampleDistricts === 0,
        realCount: nonSampleDistricts, demoCount: sampleDistricts,
        detailAr: `${nonSampleDistricts} مديرية غير عيّنة نشطة (${sourcedGovCount}/2 محافظة بمصدر موثق) و${sampleDistricts} عيّنة موسومة متبقية في أمانة العاصمة وصنعاء؛ إدارة المناطق واستيراد CSV بمصدر جاهزان تقنياً في الدفعة 25 لكن لا بيانات رسمية مدخلة بعد`,
      },
      drivers: {
        satisfied: driversReal > 0, realCount: driversReal, demoCount: driversDemo,
        detailAr: `${driversReal} سائق حقيقي، ${driversDemo} تجريبي لا يُحتسب`,
      },
      sellers: {
        satisfied: sellersReal > 0, realCount: sellersReal, demoCount: sellersDemo,
        detailAr: `${sellersReal} بائع حقيقي نشط في صنعاء، ${sellersDemo} تجريبي لا يُحتسب`,
      },
      products: {
        satisfied: productsReal > 0, realCount: productsReal, demoCount: productsDemo,
        detailAr: `${productsReal} منتج حقيقي منشور بمخزون في صنعاء، ${productsDemo} تجريبي/لبائع تجريبي لا يُحتسب`,
      },
    };
    for (const def of LAUNCH_CHECKLIST.filter((d) => d.kind === 'external')) {
      // الدفعة 26: دليل محلي فقط لبندي الاستضافة والنسخ، ولا
      // يُحتسب جاهزية إنتاج؛ البندان ناقصان حتى إعداد خارجي
      // وقرار شهاب ومرجع موثق.
      const localDetail: Record<string, string> = {
        hosting:
          'صحة عميقة ومقاييس وسجلات وتنبيهات داخلية محلية منجزة في الدفعة 26، لكن لا استضافة إنتاج ولا قاعدة مدارة ولا TLS ولا مراقبة خارجية بعد فالبند ناقص',
        backups:
          'نسخ محلي مشفر مجدول ببصمات واحتفاظ واستعادة معزولة مجربة في الدفعة 26 بمفتاح تجريبي موسوم، لكن لا نسخ خارج الخادم ولا مفتاح إنتاجي بعد فالبند ناقص',
      };
      evidence[def.key] = {
        satisfied: false, realCount: 0, demoCount: 0,
        detailAr:
          localDetail[def.key] ??
          'إعداد خارجي لا تثبته قاعدة البيانات؛ يحتاج إقرار إدارة موثقاً بملاحظة ومرجع',
      };
    }
    return evidence;
  }

  async launchChecklist() {
    const [rows, evidence] = await Promise.all([
      this.prisma.launchChecklistItem.findMany(),
      this.checklistEvidence(),
    ]);
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const items = LAUNCH_CHECKLIST.map((def) => {
      const row = byKey.get(def.key);
      const ev = evidence[def.key];
      const manualStatus = row?.status ?? 'missing';
      // جاهز فعلياً = قرار إدارة + دليل مستوفٍ (أو إقرار خارجي موثق).
      const effectiveReady = manualStatus === 'ready'
        && (def.kind === 'external' ? Boolean(row?.note?.trim()) : ev.satisfied);
      return {
        key: def.key,
        titleAr: def.titleAr,
        titleEn: def.titleEn,
        kind: def.kind,
        ownerAr: def.ownerAr,
        status: effectiveReady ? 'ready' : 'missing',
        manualStatus,
        evidenceSatisfied: def.kind === 'external' ? null : ev.satisfied,
        realCount: ev.realCount,
        demoCount: ev.demoCount,
        evidenceAr: ev.detailAr,
        note: row?.note ?? null,
        decidedByUserId: row?.decidedByUserId ?? null,
        decidedAt: row?.decidedAt?.toISOString() ?? null,
        version: row?.version ?? 0,
      };
    });
    const ready = items.filter((i) => i.status === 'ready').length;
    return {
      cityAr: 'صنعاء (أمانة العاصمة ومحافظة صنعاء)',
      generatedAt: new Date().toISOString(),
      readyCount: ready,
      totalCount: items.length,
      launchReady: ready === items.length,
      noteAr:
        'لا إطلاق عام قبل اكتمال كل البنود ومراجعة النسخ الاحتياطية وأمن التخزين ومراقبة الخادم والاستعادة وحماية بيانات العملاء. البيانات التجريبية لا تُحتسب جاهزية.',
      items,
    };
  }

  async decideChecklistItem(
    user: AuthPrincipal, key: string, body: unknown,
  ) {
    const def = LAUNCH_CHECKLIST.find((d) => d.key === key);
    if (!def) throw bad('CHECKLIST_ITEM_NOT_FOUND', 'بند قائمة غير موجود', 'Checklist item not found', HttpStatus.NOT_FOUND);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    const raw = body as Record<string, unknown>;
    for (const k of Object.keys(raw)) {
      if (!['status', 'note'].includes(k)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${k}`, `Unknown field: ${k}`);
      }
    }
    const status = raw.status;
    if (status !== 'ready' && status !== 'missing') {
      throw bad('INVALID_STATUS', 'الحالة ready أو missing فقط', 'Status must be ready or missing');
    }
    const note = typeof raw.note === 'string' ? raw.note.trim() : '';
    if (note.length > 1000) {
      throw bad('NOTE_TOO_LONG', 'الملاحظة أطول من 1000 حرف', 'Note exceeds 1000 characters');
    }
    if (status === 'ready') {
      if (!note) {
        throw bad('DECISION_NOTE_REQUIRED',
          'إقرار الجاهزية يحتاج ملاحظة/مرجعاً موثقاً من شهاب أو الإدارة',
          'Marking ready requires a documented note/reference');
      }
      if (def.kind === 'evidence') {
        const ev = (await this.checklistEvidence())[key];
        if (!ev.satisfied) {
          throw bad('CHECKLIST_EVIDENCE_MISSING',
            `لا يمكن تعليم البند جاهزاً: ${ev.detailAr}`,
            'Checklist evidence is not satisfied; demo data does not count',
            HttpStatus.CONFLICT);
        }
      }
    }
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const current = await tx.launchChecklistItem.upsert({
        where: { key },
        create: { key },
        update: {},
      });
      const updated = await tx.launchChecklistItem.update({
        where: { key },
        data: status === 'ready'
          ? {
              status, note,
              decidedByUserId: user.userId, decidedAt: now,
              version: { increment: 1 },
            }
          : {
              status, note: note || current.note,
              decidedByUserId: null, decidedAt: null,
              version: { increment: 1 },
            },
      });
      await tx.launchChecklistAuditLog.create({
        data: {
          id: randomUUID(), itemKey: key,
          action: status === 'ready' ? 'marked_ready' : 'marked_missing',
          actorUserId: user.userId, actorRole: user.role,
          fromStatus: current.status, toStatus: status,
          reason: note || null, at: now,
        },
      });
      return updated;
    });
    void saved;
    const checklist = await this.launchChecklist();
    return checklist.items.find((i) => i.key === key);
  }
}
