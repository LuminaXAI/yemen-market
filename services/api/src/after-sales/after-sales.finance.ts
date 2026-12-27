import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  auditFinance,
  payableRemainingYer,
  payableStatusOf,
} from '../seller-finance/seller-finance-ledger';
import { Actor, Tx, conflict } from './after-sales.shared';

/**
 * أثر المنازعة والاسترداد على مستحق البائع (الدفعة 13) داخل
 * معاملة القرار نفسها:
 * - تجميد مبلغ منفصل لا يكسر المحتجز في تسوية ولا المصروف،
 *   ويُستبعد من القابل للتسوية. المحتجز في تسوية غير مصروفة
 *   يُحرَّر جزئياً/كلياً وتُعاد مجاميع التسوية وإعادة اعتمادها
 *   إن كانت معتمدة/قيد صرف، والفارغة تُلغى بسبب موثق.
 * - المصروف أصلاً لا يُجمَّد وهمياً: يُسجَّل معرّضاً للخطر، وعند
 *   الاسترداد يصبح دين بائع بحركة مرتبطة، بلا حذف أي قيد سابق.
 * - الاسترداد الجزئي يعكس حصة إجمالي/عمولة/صافي تراكمية دقيقة
 *   بحركات عكسية جديدة مرتبطة بالأصل وبسجل الاسترداد.
 */

export interface PayableLock {
  id: string; seller_id: string; order_id: string; shipment_id: string | null;
  payment_method: string; status: string;
  gross_yer: number; commission_yer: number; net_yer: number;
  paid_yer: number; held_yer: number; frozen_yer: number;
  refunded_yer: number; refunded_gross_yer: number;
  refunded_commission_yer: number;
  delivery_fee_charge_yer: number;
  coupon_delivery_charge_yer: number;
  coupon_discount_yer: number;
  platform_coupon_discount_yer: number;
}

export interface CouponRefundShares {
  /** إجمالي مستحق البائع المعكوس بهذا الاسترداد. */
  grossReversedYer: number;
  /** حصة خصم الكوبون المعكوسة تناسبياً. */
  couponDiscountReversedYer: number;
  platformDiscountReversedYer: number;
  /** ما دفعه العميل فعلياً عن عناصر هذا البائع بعد الخصم. */
  customerItemsValueYer: number;
  lineGrossYer: number;
}

/**
 * تحويل مبلغ استرداد عناصر صافٍ للعميل إلى إجمالي مستحق معكوس
 * وحصة خصم معكوسة بتناسب تراكمي دقيق (الدفعة 19): خصم منصة لا
 * ينقص مستحق البائع عند البيع فيُعكس إجماليه كاملاً عند الرد
 * الكلي وكلفة المنصة تناسبياً؛ خصم بائع أصلاً خارج إجماليه.
 * بلا توزيع كوبون: الإجمالي = الصافي كما كان.
 */
export async function couponRefundShares(
  tx: Tx,
  input: {
    orderId: string; sellerId: string;
    priorItemsNetYer: number; itemsNetYer: number;
  },
): Promise<CouponRefundShares> {
  const items = await tx.orderItem.findMany({
    where: { orderId: input.orderId, sellerId: input.sellerId },
    select: { lineTotalYer: true },
  });
  const lineGrossYer = items.reduce((a, i) => a + i.lineTotalYer, 0);
  const allocation = await tx.orderCouponAllocation.findUnique({
    where: { orderId_sellerId: { orderId: input.orderId, sellerId: input.sellerId } },
  });
  if (!allocation || allocation.discountShareYer <= 0) {
    return {
      grossReversedYer: input.itemsNetYer,
      couponDiscountReversedYer: 0,
      platformDiscountReversedYer: 0,
      customerItemsValueYer: lineGrossYer,
      lineGrossYer,
    };
  }
  const customerItemsValueYer = lineGrossYer - allocation.discountShareYer;
  const grossBasisYer = allocation.bearer === 'seller'
    ? lineGrossYer - allocation.discountShareYer
    : lineGrossYer;
  const cumulative = (netYer: number, basisYer: number) =>
    customerItemsValueYer > 0
      ? Math.floor((Math.min(netYer, customerItemsValueYer) * basisYer)
          / customerItemsValueYer)
      : basisYer;
  const priorNet = input.priorItemsNetYer;
  const cumNet = priorNet + input.itemsNetYer;
  const grossReversedYer = cumulative(cumNet, grossBasisYer)
    - cumulative(priorNet, grossBasisYer);
  const couponDiscountReversedYer = cumulative(cumNet, allocation.discountShareYer)
    - cumulative(priorNet, allocation.discountShareYer);
  return {
    grossReversedYer,
    couponDiscountReversedYer,
    platformDiscountReversedYer: allocation.bearer === 'platform'
      ? couponDiscountReversedYer : 0,
    customerItemsValueYer,
    lineGrossYer,
  };
}

export async function lockPayableById(tx: Tx, payableId: string): Promise<PayableLock | null> {
  const rows = await tx.$queryRaw<PayableLock[]>`
    SELECT "id", "seller_id", "order_id", "shipment_id", "payment_method",
      "status", "gross_yer", "commission_yer", "net_yer", "paid_yer",
      "held_yer", "frozen_yer", "refunded_yer", "refunded_gross_yer",
      "refunded_commission_yer", "delivery_fee_charge_yer",
      "coupon_delivery_charge_yer", "coupon_discount_yer",
      "platform_coupon_discount_yer"
    FROM "seller_payables" WHERE "id" = ${payableId} FOR UPDATE`;
  return rows[0] ?? null;
}

export async function lockPayableForOrderSeller(
  tx: Tx, orderId: string, sellerId: string,
): Promise<PayableLock | null> {
  const rows = await tx.$queryRaw<PayableLock[]>`
    SELECT "id", "seller_id", "order_id", "shipment_id", "payment_method",
      "status", "gross_yer", "commission_yer", "net_yer", "paid_yer",
      "held_yer", "frozen_yer", "refunded_yer", "refunded_gross_yer",
      "refunded_commission_yer", "delivery_fee_charge_yer",
      "coupon_delivery_charge_yer", "coupon_discount_yer",
      "platform_coupon_discount_yer"
    FROM "seller_payables"
    WHERE "order_id" = ${orderId} AND "seller_id" = ${sellerId} FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * تحرير مبلغ من بنود تسويات غير مصروفة (الأحدث أولاً) مع إعادة
 * مجاميع كل تسوية وإعادة اعتماد المعتمدة/قيد الصرف وإلغاء
 * الفارغة بسبب. يُرجع المحرَّر فعلياً. صفوف التسويات تُقفل قبل
 * المستحق اتساقاً مع ترتيب أقفال الدفعة 12؛ المستدعي قفل المستحق
 * أصلاً، فتُقفل التسويات هنا بترتيب معرف ثابت.
 */
export async function releaseHeldAmount(
  tx: Tx,
  input: {
    payableId: string; amountYer: number; actor: Actor;
    reason: string; now: Date; orderNumber: string;
  },
): Promise<number> {
  if (input.amountYer <= 0) return 0;
  const items = await tx.sellerSettlementItem.findMany({
    where: { payableId: input.payableId, status: 'included' },
    include: { settlement: true },
    orderBy: { seq: 'desc' },
  });
  const releasable = items.filter(
    (i) => !['PAID', 'REVERSED'].includes(i.settlement.status));
  const settlementIds = [...new Set(releasable.map((i) => i.settlementId))].sort();
  if (settlementIds.length > 0) {
    await tx.$queryRaw`
      SELECT "id" FROM "seller_settlements"
      WHERE "id" IN (${Prisma.join(settlementIds)})
      ORDER BY "id" ASC FOR UPDATE`;
  }
  let remainingToRelease = input.amountYer;
  let released = 0;
  for (const item of releasable) {
    if (remainingToRelease <= 0) break;
    // إعادة قراءة البند والتسوية بعد القفل.
    const freshItem = await tx.sellerSettlementItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    if (freshItem.status !== 'included') continue;
    const settlement = await tx.sellerSettlement.findUniqueOrThrow({
      where: { id: freshItem.settlementId },
    });
    if (['PAID', 'REVERSED', 'REJECTED', 'CANCELLED'].includes(settlement.status)) continue;
    const releaseNow = Math.min(remainingToRelease, freshItem.amountYer);
    // حصة عمولة/إجمالي المحرَّر متناسبة تراكمياً داخل البند.
    const commissionReleased = freshItem.amountYer > 0
      ? Math.floor(((freshItem.amountYer - releaseNow) * freshItem.commissionShareYer)
          / freshItem.amountYer)
      : 0;
    const keptCommission = commissionReleased;
    const releasedCommission = freshItem.commissionShareYer - keptCommission;
    if (releaseNow >= freshItem.amountYer) {
      await tx.sellerSettlementItem.update({
        where: { id: freshItem.id },
        data: { status: 'released', updatedAt: input.now },
      });
    } else {
      await tx.sellerSettlementItem.update({
        where: { id: freshItem.id },
        data: {
          amountYer: freshItem.amountYer - releaseNow,
          commissionShareYer: keptCommission,
          grossShareYer: (freshItem.amountYer - releaseNow) + keptCommission,
          updatedAt: input.now,
        },
      });
    }
    const remainingItems = await tx.sellerSettlementItem.findMany({
      where: { settlementId: settlement.id, status: 'included' },
      select: { amountYer: true, grossShareYer: true, commissionShareYer: true },
    });
    const totals = remainingItems.reduce(
      (acc, r) => ({
        grossYer: acc.grossYer + r.grossShareYer,
        commissionYer: acc.commissionYer + r.commissionShareYer,
        netYer: acc.netYer + r.amountYer,
      }),
      { grossYer: 0, commissionYer: 0, netYer: 0 },
    );
    if (remainingItems.length === 0) {
      await tx.sellerSettlement.update({
        where: { id: settlement.id },
        data: {
          status: 'CANCELLED',
          approvedByUserId: null, approvedAt: null, approvalNote: null,
          processingByUserId: null, processingAt: null,
          cancelledByUserId: input.actor.userId,
          cancelledAt: input.now,
          cancelReason: `أُلغيت تلقائياً لتحرير مستحقها لمنازعة/استرداد: ${input.reason}`,
          version: { increment: 1 },
          updatedAt: input.now,
        },
      });
      await auditFinance(tx, {
        settlementId: settlement.id, payableId: input.payableId,
        action: 'settlement_cancelled_empty', actor: input.actor,
        fromStatus: settlement.status, toStatus: 'CANCELLED',
        reason: input.reason,
        metadata: { orderNumber: input.orderNumber, releasedYer: releaseNow },
        now: input.now,
      });
    } else {
      const needsReapproval =
        settlement.status === 'APPROVED' || settlement.status === 'PROCESSING';
      await tx.sellerSettlement.update({
        where: { id: settlement.id },
        data: {
          ...totals,
          ...(needsReapproval
            ? {
                status: 'PENDING_APPROVAL',
                approvedByUserId: null, approvedAt: null, approvalNote: null,
                processingByUserId: null, processingAt: null,
              }
            : {}),
          version: { increment: 1 },
          updatedAt: input.now,
        },
      });
      await auditFinance(tx, {
        settlementId: settlement.id, payableId: input.payableId,
        action: needsReapproval
          ? 'settlement_reapproval_required' : 'settlement_item_released',
        actor: input.actor,
        fromStatus: settlement.status,
        toStatus: needsReapproval ? 'PENDING_APPROVAL' : settlement.status,
        reason: input.reason,
        metadata: {
          orderNumber: input.orderNumber, releasedYer: releaseNow,
          releasedCommissionYer: releasedCommission, ...totals,
        },
        now: input.now,
      });
    }
    remainingToRelease -= releaseNow;
    released += releaseNow;
  }
  return released;
}

async function writePayableBuckets(
  tx: Tx,
  payable: PayableLock,
  buckets: { heldYer: number; frozenYer: number; refundedYer: number;
    refundedGrossYer: number; refundedCommissionYer: number },
  now: Date,
  collected: boolean,
): Promise<string> {
  const status = payableStatusOf({
    netYer: payable.net_yer, paidYer: payable.paid_yer,
    heldYer: buckets.heldYer, frozenYer: buckets.frozenYer,
    refundedYer: buckets.refundedYer,
    deliveryFeeChargeYer: payable.delivery_fee_charge_yer,
    couponDeliveryChargeYer: payable.coupon_delivery_charge_yer, collected,
  });
  await tx.sellerPayable.update({
    where: { id: payable.id },
    data: { ...buckets, status, version: { increment: 1 }, updatedAt: now },
  });
  return status;
}

function collectedOf(payable: PayableLock): boolean {
  return payable.status !== 'PENDING';
}

/**
 * تجميد صافي مبلغ متنازع عليه: من الباقي أولاً ثم تحرير المحتجز.
 * المصروف لا يُجمَّد؛ يُرجع معرّضاً للخطر بقدر ما تجاوز التجميد.
 */
export async function freezePayableAmount(
  tx: Tx,
  input: {
    payable: PayableLock; targetNetYer: number; actor: Actor;
    reason: string; now: Date; orderNumber: string; disputeId?: string; returnId?: string;
  },
): Promise<{ frozenYer: number; paidAtRiskYer: number }> {
  const { payable } = input;
  if (payable.status === 'REVERSED' || input.targetNetYer <= 0) {
    return { frozenYer: 0, paidAtRiskYer: 0 };
  }
  const remaining = payableRemainingYer({
    netYer: payable.net_yer, paidYer: payable.paid_yer, heldYer: payable.held_yer,
    frozenYer: payable.frozen_yer, refundedYer: payable.refunded_yer,
    deliveryFeeChargeYer: payable.delivery_fee_charge_yer,
    couponDeliveryChargeYer: payable.coupon_delivery_charge_yer,
  });
  let toFreeze = Math.min(input.targetNetYer, remaining + payable.held_yer);
  const fromHeld = Math.max(0, toFreeze - remaining);
  let heldYer = payable.held_yer;
  if (fromHeld > 0) {
    const released = await releaseHeldAmount(tx, {
      payableId: payable.id, amountYer: fromHeld, actor: input.actor,
      reason: input.reason, now: input.now, orderNumber: input.orderNumber,
    });
    heldYer -= released;
    toFreeze = Math.min(toFreeze, remaining + released);
  }
  const frozenYer = payable.frozen_yer + toFreeze;
  const status = await writePayableBuckets(tx, payable, {
    heldYer, frozenYer,
    refundedYer: payable.refunded_yer,
    refundedGrossYer: payable.refunded_gross_yer,
    refundedCommissionYer: payable.refunded_commission_yer,
  }, input.now, collectedOf(payable));
  await auditFinance(tx, {
    payableId: payable.id, action: 'payable_frozen', actor: input.actor,
    fromStatus: payable.status, toStatus: status, reason: input.reason,
    metadata: {
      orderNumber: input.orderNumber,
      disputeId: input.disputeId ?? null, returnId: input.returnId ?? null,
      frozenYer: toFreeze, frozenTotalYer: frozenYer,
    },
    now: input.now,
  });
  const paidAtRiskYer = Math.max(0, Math.min(
    input.targetNetYer - toFreeze, payable.paid_yer));
  return { frozenYer: toFreeze, paidAtRiskYer };
}

/** فك تجميد مبلغ منازعة عند الحسم لصالح البائع أو الرفض أو الإغلاق. */
export async function unfreezePayableAmount(
  tx: Tx,
  input: {
    payableId: string; amountYer: number; actor: Actor;
    reason: string; now: Date; orderNumber: string; disputeId?: string; returnId?: string;
  },
): Promise<void> {
  if (input.amountYer <= 0) return;
  const payable = await lockPayableById(tx, input.payableId);
  if (!payable || payable.status === 'REVERSED') return;
  const release = Math.min(input.amountYer, payable.frozen_yer);
  if (release <= 0) return;
  const frozenYer = payable.frozen_yer - release;
  const status = await writePayableBuckets(tx, payable, {
    heldYer: payable.held_yer, frozenYer,
    refundedYer: payable.refunded_yer,
    refundedGrossYer: payable.refunded_gross_yer,
    refundedCommissionYer: payable.refunded_commission_yer,
  }, input.now, collectedOf(payable));
  await auditFinance(tx, {
    payableId: payable.id, action: 'payable_unfrozen', actor: input.actor,
    fromStatus: payable.status, toStatus: status, reason: input.reason,
    metadata: {
      orderNumber: input.orderNumber,
      disputeId: input.disputeId ?? null, returnId: input.returnId ?? null,
      unfrozenYer: release, frozenTotalYer: frozenYer,
    },
    now: input.now,
  });
}

/**
 * تطبيق استرداد معتمد على مستحق البائع: عكس حصة إجمالي/عمولة/
 * صافي بحركات مرتبطة بالأصل، واستهلاك المجمّد ثم الباقي ثم
 * المحتجز، والمصروف الزائد دين بائع. يُرجع حصة الصافي والدين.
 */
export async function applySellerRefund(
  tx: Tx,
  input: {
    payable: PayableLock; grossAmountYer: number; actor: Actor;
    reason: string; now: Date; orderNumber: string;
    refundId: string; returnId?: string; disputeId?: string; paymentId?: string;
    /** حصة كلفة خصم منصة تُعكس تناسبياً بحركة مرتبطة بالأصل. */
    platformDiscountReversedYer?: number;
    couponDiscountReversedYer?: number;
  },
): Promise<{ netYer: number; commissionYer: number; debitYer: number }> {
  const { payable } = input;
  if (payable.status === 'REVERSED') {
    throw conflict('PAYABLE_REVERSED',
      'مستحق البائع معكوس أصلاً فلا استرداد ثانٍ عليه',
      'Seller payable is already reversed; no second refund against it');
  }
  const grossAmountYer = input.grossAmountYer;
  if (grossAmountYer <= 0
    || payable.refunded_gross_yer + grossAmountYer > payable.gross_yer) {
    throw conflict('REFUND_EXCEEDS_SELLER_GROSS',
      'مبلغ الاسترداد يتجاوز إجمالي بيع هذا البائع في الطلب',
      'Refund exceeds this seller gross for the order');
  }
  const commissionYer = payable.gross_yer > 0
    ? Math.floor(((payable.refunded_gross_yer + grossAmountYer) * payable.commission_yer)
        / payable.gross_yer)
      - Math.floor((payable.refunded_gross_yer * payable.commission_yer) / payable.gross_yer)
    : 0;
  const netYer = grossAmountYer - commissionYer;

  // عكس حركات الأصل بحصص هذا الاسترداد فقط، مرتبطة بسجله.
  const originals = await tx.financialLedgerEntry.findMany({
    where: {
      orderId: payable.order_id, sellerId: payable.seller_id,
      entryType: { in: ['seller_gross_sale', 'platform_commission', 'seller_net_payable'] },
    },
    orderBy: { seq: 'asc' },
  });
  const shareByType: Record<string, number> = {
    seller_gross_sale: grossAmountYer,
    platform_commission: commissionYer,
    seller_net_payable: netYer,
  };
  for (const original of originals) {
    const share = shareByType[original.entryType] ?? 0;
    if (share === 0) continue;
    await tx.financialLedgerEntry.create({
      data: {
        id: randomUUID(),
        entryType: 'reversal',
        partyType: original.partyType,
        partyId: original.partyId,
        sellerId: original.sellerId,
        customerId: original.customerId,
        orderId: original.orderId,
        shipmentId: original.shipmentId,
        paymentId: input.paymentId ?? original.paymentId,
        sellerPayableId: payable.id,
        returnId: input.returnId ?? null,
        disputeId: input.disputeId ?? null,
        refundId: input.refundId,
        reversalOfId: original.id,
        amountYer: -share,
        currency: 'YER',
        idempotencyKey: `financial:reversal:${original.id}:refund:${input.refundId}`,
        metadata: {
          originalEntryType: original.entryType, reason: input.reason,
          orderNumber: input.orderNumber, refundId: input.refundId,
        },
        createdAt: input.now,
      },
    });
  }

  if ((input.platformDiscountReversedYer ?? 0) > 0) {
    const platformOriginal = await tx.financialLedgerEntry.findFirst({
      where: {
        orderId: payable.order_id, sellerId: payable.seller_id,
        entryType: 'platform_coupon_discount',
      },
      orderBy: { seq: 'asc' },
    });
    if (platformOriginal) {
      await tx.financialLedgerEntry.create({
        data: {
          id: randomUUID(),
          entryType: 'reversal',
          partyType: 'platform', partyId: 'platform',
          sellerId: payable.seller_id,
          customerId: platformOriginal.customerId,
          orderId: payable.order_id,
          shipmentId: payable.shipment_id,
          paymentId: input.paymentId ?? null,
          sellerPayableId: payable.id,
          returnId: input.returnId ?? null,
          disputeId: input.disputeId ?? null,
          refundId: input.refundId,
          reversalOfId: platformOriginal.id,
          amountYer: input.platformDiscountReversedYer!,
          currency: 'YER',
          idempotencyKey: `financial:reversal:${platformOriginal.id}:refund:${input.refundId}`,
          metadata: {
            originalEntryType: 'platform_coupon_discount',
            reason: input.reason, orderNumber: input.orderNumber,
            refundId: input.refundId,
            couponDiscountReversedYer: input.couponDiscountReversedYer ?? 0,
          },
          createdAt: input.now,
        },
      });
    }
  }

  // تخصيص الصافي: مجمّد ثم باقٍ ثم محتجز محرَّر ثم مصروف يصبح ديناً.
  let toAllocate = netYer;
  const fromFrozen = Math.min(toAllocate, payable.frozen_yer);
  toAllocate -= fromFrozen;
  const remaining = payableRemainingYer({
    netYer: payable.net_yer, paidYer: payable.paid_yer, heldYer: payable.held_yer,
    frozenYer: payable.frozen_yer, refundedYer: payable.refunded_yer,
    deliveryFeeChargeYer: payable.delivery_fee_charge_yer,
    couponDeliveryChargeYer: payable.coupon_delivery_charge_yer,
  });
  const fromRemaining = Math.min(toAllocate, remaining);
  toAllocate -= fromRemaining;
  let heldYer = payable.held_yer;
  if (toAllocate > 0 && heldYer > 0) {
    const released = await releaseHeldAmount(tx, {
      payableId: payable.id, amountYer: Math.min(toAllocate, heldYer),
      actor: input.actor, reason: input.reason, now: input.now,
      orderNumber: input.orderNumber,
    });
    heldYer -= released;
    toAllocate -= released;
  }
  const debitYer = toAllocate;
  if (input.disputeId && fromFrozen > 0) {
    await tx.dispute.updateMany({
      where: { id: input.disputeId, frozenYer: { gte: fromFrozen } },
      data: { frozenYer: { decrement: fromFrozen }, updatedAt: input.now },
    });
  }
  if (input.returnId && fromFrozen > 0) {
    await tx.returnRequest.updateMany({
      where: { id: input.returnId, frozenYer: { gte: fromFrozen } },
      data: { frozenYer: { decrement: fromFrozen }, updatedAt: input.now },
    });
  }
  const refundedYer = payable.refunded_yer + netYer;
  const refundedGrossYer = payable.refunded_gross_yer + grossAmountYer;
  const refundedCommissionYer = payable.refunded_commission_yer + commissionYer;
  const fullyRefunded = refundedGrossYer >= payable.gross_yer;
  if (fullyRefunded) {
    await tx.sellerPayable.update({
      where: { id: payable.id },
      data: {
        status: 'REVERSED', heldYer: 0, frozenYer: 0,
        refundedYer, refundedGrossYer, refundedCommissionYer,
        reversedAt: input.now,
        reversalReason: `استرداد كامل موثق: ${input.reason}`,
        version: { increment: 1 }, updatedAt: input.now,
      },
    });
    await tx.dispute.updateMany({
      where: { payableId: payable.id, frozenYer: { gt: 0 } },
      data: { frozenYer: 0, updatedAt: input.now },
    });
    if (input.returnId) {
      await tx.returnRequest.updateMany({
        where: { id: input.returnId, frozenYer: { gt: 0 } },
        data: { frozenYer: 0, updatedAt: input.now },
      });
    }
  } else {
    await writePayableBuckets(tx, payable, {
      heldYer,
      frozenYer: payable.frozen_yer - fromFrozen,
      refundedYer, refundedGrossYer, refundedCommissionYer,
    }, input.now, collectedOf(payable));
  }
  if (debitYer > 0) {
    await tx.financialLedgerEntry.create({
      data: {
        id: randomUUID(),
        entryType: 'seller_debit_due',
        partyType: 'seller',
        partyId: payable.seller_id,
        sellerId: payable.seller_id,
        orderId: payable.order_id,
        shipmentId: payable.shipment_id,
        paymentId: input.paymentId ?? null,
        sellerPayableId: payable.id,
        returnId: input.returnId ?? null,
        disputeId: input.disputeId ?? null,
        refundId: input.refundId,
        amountYer: debitYer,
        currency: 'YER',
        idempotencyKey: `financial:seller-debit:refund:${input.refundId}`,
        metadata: {
          reason: input.reason, orderNumber: input.orderNumber,
          refundId: input.refundId,
        },
        createdAt: input.now,
      },
    });
  }
  await auditFinance(tx, {
    payableId: payable.id,
    action: fullyRefunded ? 'payable_reversed' : 'payable_partially_refunded',
    actor: input.actor,
    fromStatus: payable.status,
    toStatus: fullyRefunded ? 'REVERSED' : undefined,
    reason: input.reason,
    metadata: {
      orderNumber: input.orderNumber, refundId: input.refundId,
      grossYer: grossAmountYer, commissionYer, netYer, debitYer,
      fromFrozenYer: fromFrozen,
    },
    now: input.now,
  });
  return { netYer, commissionYer, debitYer };
}

/**
 * رسم توصيل يتحمله البائع عند إرجاع (الدفعة 15): خصم موثق من
 * القابل للتسوية بحركة دفتر delivery_fee_seller_charge، من
 * الباقي ثم تحرير المحتجز، والزائد عن المصروف دين بائع. لا
 * خلط بإجمالي البائع أو عمولته ولا تعديل قيود سابقة.
 */
export async function applySellerDeliveryFeeCharge(
  tx: Tx,
  input: {
    payableId: string; amountYer: number; actor: Actor;
    reason: string; now: Date; orderNumber: string;
    refundId?: string; returnId?: string; paymentId?: string;
    returnPickupTaskId?: string;
    /** نوع/مفتاح حركة مخصصان (رسم استلام إرجاع الدفعة 20). */
    entryType?: string; idempotencyKey?: string;
  },
): Promise<{ debitYer: number }> {
  if (input.amountYer <= 0) return { debitYer: 0 };
  const payable = await lockPayableById(tx, input.payableId);
  if (!payable) return { debitYer: 0 };
  const remaining = payableRemainingYer({
    netYer: payable.net_yer, paidYer: payable.paid_yer,
    heldYer: payable.held_yer, frozenYer: payable.frozen_yer,
    refundedYer: payable.refunded_yer,
    deliveryFeeChargeYer: payable.delivery_fee_charge_yer,
    couponDeliveryChargeYer: payable.coupon_delivery_charge_yer,
  });
  let toAllocate = input.amountYer;
  toAllocate -= Math.min(toAllocate, remaining);
  let heldYer = payable.held_yer;
  if (toAllocate > 0 && heldYer > 0) {
    const released = await releaseHeldAmount(tx, {
      payableId: payable.id, amountYer: Math.min(toAllocate, heldYer),
      actor: input.actor, reason: input.reason, now: input.now,
      orderNumber: input.orderNumber,
    });
    heldYer -= released;
    toAllocate -= released;
  }
  const debitYer = toAllocate;
  const chargeYer = payable.delivery_fee_charge_yer + input.amountYer;
  const status = payable.status === 'REVERSED'
    ? 'REVERSED'
    : payableStatusOf({
        netYer: payable.net_yer, paidYer: payable.paid_yer, heldYer,
        frozenYer: payable.frozen_yer, refundedYer: payable.refunded_yer,
        deliveryFeeChargeYer: chargeYer,
        collected: collectedOf(payable),
      });
  await tx.sellerPayable.update({
    where: { id: payable.id },
    data: {
      heldYer, deliveryFeeChargeYer: chargeYer, status,
      version: { increment: 1 }, updatedAt: input.now,
    },
  });
  await tx.financialLedgerEntry.create({
    data: {
      id: randomUUID(),
      entryType: input.entryType ?? 'delivery_fee_seller_charge',
      partyType: 'seller', partyId: payable.seller_id,
      sellerId: payable.seller_id, orderId: payable.order_id,
      shipmentId: payable.shipment_id,
      paymentId: input.paymentId ?? null,
      sellerPayableId: payable.id,
      returnId: input.returnId ?? null,
      returnPickupTaskId: input.returnPickupTaskId ?? null,
      refundId: input.refundId ?? null,
      amountYer: -input.amountYer,
      currency: 'YER',
      idempotencyKey: input.idempotencyKey
        ?? `financial:delivery-fee-seller-charge:${input.refundId}`,
      metadata: {
        reason: input.reason, orderNumber: input.orderNumber,
        refundId: input.refundId ?? null,
        returnPickupTaskId: input.returnPickupTaskId ?? null,
        bearer: 'seller', debitYer,
      },
      createdAt: input.now,
    },
  });
  if (debitYer > 0) {
    await tx.financialLedgerEntry.create({
      data: {
        id: randomUUID(),
        entryType: 'seller_debit_due',
        partyType: 'seller', partyId: payable.seller_id,
        sellerId: payable.seller_id, orderId: payable.order_id,
        shipmentId: payable.shipment_id,
        paymentId: input.paymentId ?? null,
        sellerPayableId: payable.id,
        returnId: input.returnId ?? null,
        returnPickupTaskId: input.returnPickupTaskId ?? null,
        refundId: input.refundId ?? null,
        amountYer: debitYer,
        currency: 'YER',
        idempotencyKey: input.idempotencyKey
          ? `${input.idempotencyKey}:debit`
          : `financial:seller-debit:delivery-fee:${input.refundId}`,
        metadata: {
          reason: input.reason, orderNumber: input.orderNumber,
          refundId: input.refundId, deliveryFeeChargeYer: input.amountYer,
        },
        createdAt: input.now,
      },
    });
  }
  await auditFinance(tx, {
    payableId: payable.id,
    action: 'payable_delivery_fee_charged',
    actor: input.actor,
    fromStatus: payable.status, toStatus: status,
    reason: input.reason,
    metadata: {
      orderNumber: input.orderNumber, refundId: input.refundId,
      deliveryFeeChargeYer: input.amountYer, debitYer,
    },
    now: input.now,
  });
  return { debitYer };
}
