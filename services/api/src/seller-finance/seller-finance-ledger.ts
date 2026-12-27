import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { FinancialLedgerEntry } from '../delivery/delivery.types';
import { Order } from '../orders/orders.types';

/**
 * حركات مستحقات البائعين داخل معاملة الحدث نفسها (الدفعة 12):
 * إنشاء مستحق عند التسليم، تفعيله عند اكتمال تحصيل COD، وعكسه
 * عند إلغاء/استرداد بحركات عكسية مرتبطة بالأصل ودين بائع إن كان
 * قد صُرف. لا تعديل أو حذف قيود سابقة، ولا إشعار قبل نجاح المعاملة.
 */
type Tx = Prisma.TransactionClient;

export interface FinanceActor {
  userId: string;
  role: string;
}

export async function sellerAndAdminRecipients(
  tx: Tx,
  sellerId: string,
  includeAdmins: boolean,
): Promise<Map<string, string>> {
  const recipients = new Map<string, string>();
  const sellers = await tx.user.findMany({
    where: { role: 'seller', sellerId },
    select: { id: true },
  });
  for (const s of sellers) recipients.set(s.id, 'seller');
  if (includeAdmins) {
    const admins = await tx.user.findMany({
      where: { role: 'admin' },
      select: { id: true },
    });
    for (const a of admins) recipients.set(a.id, 'admin');
  }
  return recipients;
}

export async function enqueueFinanceNotifications(
  tx: Tx,
  input: {
    aggregateType: 'seller_payable' | 'seller_settlement';
    aggregateId: string;
    type: string;
    titleAr: string;
    titleEn: string;
    recipients: Map<string, string>;
    orderId?: string;
    orderNumber?: string;
    dedupeSuffix: string;
    now: Date;
  },
): Promise<void> {
  if (input.recipients.size === 0) return;
  await tx.outboxEvent.createMany({
    data: [...input.recipients.entries()].map(([userId, role]) => {
      const dedupeKey =
        `outbox:${input.type}:${input.aggregateId}:${input.dedupeSuffix}:${userId}`;
      return {
        id: randomUUID(),
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        eventType: input.type,
        recipientUserId: userId,
        recipientRole: role,
        orderId: input.orderId ?? null,
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId,
          role,
          type: input.type,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          ...(input.orderId ? { orderId: input.orderId } : {}),
          ...(input.orderNumber ? { orderNumber: input.orderNumber } : {}),
          channel: 'in_app',
          fcmStatus: 'not_configured',
          dedupeKey,
          createdAt: input.now.toISOString(),
        },
        status: 'pending',
        attempts: 0,
        availableAt: input.now,
        createdAt: input.now,
        updatedAt: input.now,
      };
    }),
    skipDuplicates: true,
  });
}

export async function auditFinance(
  tx: Tx,
  input: {
    payableId?: string;
    settlementId?: string;
    action: string;
    actor: FinanceActor;
    fromStatus?: string | null;
    toStatus?: string | null;
    reason?: string;
    idempotencyKey?: string;
    metadata?: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  await tx.sellerFinanceAuditLog.create({
    data: {
      id: randomUUID(),
      payableId: input.payableId ?? null,
      settlementId: input.settlementId ?? null,
      action: input.action,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      fromStatus: input.fromStatus ?? null,
      toStatus: input.toStatus ?? null,
      reason: input.reason ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
      at: input.now,
    },
  });
}

/** حالة المستحق من مجاميعه: مدفوع كاملاً، محتجز، متاح، أو معلق. */
export function payableStatusOf(input: {
  netYer: number;
  paidYer: number;
  heldYer: number;
  frozenYer?: number;
  refundedYer?: number;
  /** رسم توصيل تحمّله البائع عند إرجاع (الدفعة 15). */
  deliveryFeeChargeYer?: number;
  /** توصيل مجاني تحمّله البائع في عرضه (الدفعة 19). */
  couponDeliveryChargeYer?: number;
  collected: boolean;
}): string {
  const frozenYer = input.frozenYer ?? 0;
  const refundedYer = input.refundedYer ?? 0;
  const effectiveNetYer = input.netYer - refundedYer
    - (input.deliveryFeeChargeYer ?? 0)
    - (input.couponDeliveryChargeYer ?? 0);
  if (input.heldYer > 0) return 'HELD';
  if (frozenYer > 0 && input.paidYer + frozenYer >= effectiveNetYer) return 'FROZEN';
  if (input.paidYer > 0 && input.paidYer >= effectiveNetYer && refundedYer < input.netYer) {
    return 'PAID';
  }
  if (!input.collected && input.paidYer === 0) return 'PENDING';
  return 'AVAILABLE';
}

/** الباقي القابل للتسوية: يستبعد المصروف والمحتجز والمجمّد والمردود. */
export function payableRemainingYer(input: {
  netYer: number; paidYer: number; heldYer: number;
  frozenYer?: number; refundedYer?: number;
  deliveryFeeChargeYer?: number;
  couponDeliveryChargeYer?: number;
}): number {
  return Math.max(0, input.netYer - (input.refundedYer ?? 0)
    - (input.deliveryFeeChargeYer ?? 0)
    - (input.couponDeliveryChargeYer ?? 0)
    - input.paidYer - input.heldYer - (input.frozenYer ?? 0));
}

/**
 * إنشاء مستحقات البائعين عند التسليم من حركات الدفتر المبنية
 * (إجمالي/عمولة/صافي لكل بائع) وربط الحركات بالمستحق. COD غير
 * مكتمل التحصيل يبدأ معلقاً، والتحويل المعتمد والمحصّل كاملاً
 * متاح. يُستدعى داخل معاملة التسليم وصف الطلب مقفل.
 */
export async function recognizeSellerPayables(
  tx: Tx,
  input: {
    order: Order;
    shipmentId: string;
    entries: FinancialLedgerEntry[];
    codCollectedYer: number;
    codDueYer: number;
    actor: FinanceActor;
    now: Date;
  },
): Promise<Record<string, unknown>[]> {
  // حركات عكسية لاسترداد سابق على التسليم: تُعاد ليُدخلها المستدعي
  // بعد إدخال الحركات الأصلية في المعاملة نفسها (مفتاح أجنبي).
  const deferredReversals: Record<string, unknown>[] = [];
  const bySeller = new Map<string, FinancialLedgerEntry[]>();
  for (const entry of input.entries) {
    if (!entry.sellerId) continue;
    if (
      !['seller_gross_sale', 'platform_commission', 'seller_net_payable']
        .includes(entry.entryType)
    ) continue;
    const list = bySeller.get(entry.sellerId) ?? [];
    list.push(entry);
    bySeller.set(entry.sellerId, list);
  }
  const collected =
    input.order.paymentMethod === 'manual_transfer' ||
    input.codDueYer === 0 ||
    input.codCollectedYer >= input.codDueYer;
  for (const [sellerId, entries] of [...bySeller.entries()].sort()) {
    const gross = entries.find((e) => e.entryType === 'seller_gross_sale');
    if (!gross || gross.amountYer <= 0) continue;
    const commission =
      entries.find((e) => e.entryType === 'platform_commission');
    const commissionYer = commission?.amountYer ?? 0;
    const netYer = gross.amountYer - commissionYer;
    const meta = (commission?.metadata ?? {}) as Record<string, unknown>;
    const grossMeta = (gross.metadata ?? {}) as Record<string, unknown>;
    const couponDiscountYer = typeof grossMeta.sellerCouponDiscountYer === 'number'
      ? grossMeta.sellerCouponDiscountYer : 0;
    const platformCouponDiscountYer =
      typeof grossMeta.platformCouponDiscountYer === 'number'
        ? grossMeta.platformCouponDiscountYer : 0;
    const couponDeliveryChargeYer =
      typeof grossMeta.couponDeliveryChargeYer === 'number'
        ? grossMeta.couponDeliveryChargeYer : 0;
    const existing = await tx.sellerPayable.findUnique({
      where: { orderId_sellerId: { orderId: input.order.id, sellerId } },
      select: { id: true },
    });
    const payableId = existing?.id ?? randomUUID();
    if (!existing) {
      // منازعة «لم يصل» مفتوحة قبل التسليم: يُجمَّد مستحقها فور
      // استحقاقه فلا يُسوّى قبل الحسم (الدفعة 13).
      const openDisputes = await tx.dispute.findMany({
        where: {
          orderId: input.order.id, sellerId,
          status: { in: ['OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW'] },
        },
        orderBy: { seq: 'asc' },
      });
      // استرداد معتمد قبل التسليم (منازعة «لم يصل» على تحويل معتمد):
      // يُخصم من المستحق فور استحقاقه فلا يُسوّى مبلغ رُدّ للعميل.
      const priorRefunds = await tx.refund.findMany({
        where: {
          orderId: input.order.id, sellerId, payableId: null,
          status: { in: ['APPROVED', 'EXECUTED'] },
        },
        orderBy: { seq: 'asc' },
      });
      let refundedGrossYer = 0;
      let refundedCommissionYer = 0;
      const priorShares: {
        prior: (typeof priorRefunds)[number];
        shareGross: number; commissionShare: number;
      }[] = [];
      for (const prior of priorRefunds) {
        const priorGross = prior.grossReversedYer > 0
          ? prior.grossReversedYer : prior.amountYer;
        const shareGross = Math.min(priorGross, gross.amountYer - refundedGrossYer);
        if (shareGross <= 0) continue;
        const commissionShare = gross.amountYer > 0
          ? Math.floor(((refundedGrossYer + shareGross) * commissionYer) / gross.amountYer)
            - Math.floor((refundedGrossYer * commissionYer) / gross.amountYer)
          : 0;
        refundedGrossYer += shareGross;
        refundedCommissionYer += commissionShare;
        priorShares.push({ prior, shareGross, commissionShare });
      }
      const refundedYer = refundedGrossYer - refundedCommissionYer;
      let frozenYer = 0;
      const disputeFreezes: { id: string; freezeNow: number }[] = [];
      for (const dispute of openDisputes) {
        const claimedGross = Math.min(
          dispute.claimedAmountYer ?? gross.amountYer, gross.amountYer);
        const commissionShare = gross.amountYer > 0
          ? Math.floor((claimedGross * commissionYer) / gross.amountYer) : 0;
        const freezeTarget = Math.max(0, claimedGross - commissionShare);
        const freezeNow = Math.min(freezeTarget, Math.max(0, netYer - refundedYer - frozenYer - couponDeliveryChargeYer));
        frozenYer += freezeNow;
        disputeFreezes.push({ id: dispute.id, freezeNow });
      }
      const status = refundedGrossYer >= gross.amountYer
        ? 'REVERSED'
        : payableStatusOf({
          netYer, paidYer: 0, heldYer: 0, frozenYer, refundedYer,
          couponDeliveryChargeYer, collected,
        });
      await tx.sellerPayable.create({
        data: {
          id: payableId,
          sellerId,
          orderId: input.order.id,
          shipmentId: input.shipmentId,
          paymentMethod: input.order.paymentMethod,
          grossYer: gross.amountYer,
          commissionYer,
          netYer,
          currency: 'YER',
          commissionRuleId:
            typeof meta.commissionRuleId === 'string'
              ? meta.commissionRuleId
              : null,
          commissionPercentBps:
            typeof meta.percentBps === 'number' ? meta.percentBps : 0,
          commissionFixedYer:
            typeof meta.fixedYer === 'number' ? meta.fixedYer : 0,
          frozenYer,
          refundedYer, refundedGrossYer, refundedCommissionYer,
          couponDiscountYer, platformCouponDiscountYer,
          couponDeliveryChargeYer,
          ...(status === 'REVERSED'
            ? {
              reversedAt: input.now,
              reversalReason: 'استرداد كامل معتمد قبل التسليم',
            }
            : {}),
          status,
          deliveredAt: input.now,
          createdAt: input.now,
          updatedAt: input.now,
        },
      });
      for (const freeze of disputeFreezes) {
        await tx.dispute.update({
          where: { id: freeze.id },
          data: {
            payableId, frozenYer: freeze.freezeNow,
            paidAtRiskYer: 0, updatedAt: input.now,
          },
        });
      }
      for (const { prior, shareGross, commissionShare } of priorShares) {
        const shareByType: Record<string, number> = {
          seller_gross_sale: shareGross,
          platform_commission: commissionShare,
          seller_net_payable: shareGross - commissionShare,
        };
        for (const original of entries) {
          const share = shareByType[original.entryType] ?? 0;
          if (share === 0) continue;
          deferredReversals.push({
            id: randomUUID(), entryType: 'reversal',
            partyType: original.partyType, partyId: original.partyId,
            sellerId, customerId: original.customerId,
            orderId: input.order.id, shipmentId: input.shipmentId,
            paymentId: prior.paymentId, sellerPayableId: payableId,
            returnId: prior.returnId, disputeId: prior.disputeId,
            refundId: prior.id, reversalOfId: original.id,
            amountYer: -share, currency: 'YER',
            idempotencyKey: `financial:reversal:${original.id}:refund:${prior.id}`,
            metadata: {
              originalEntryType: original.entryType,
              reason: 'استرداد معتمد قبل التسليم خُصم عند استحقاق المستحق',
              orderNumber: input.order.orderNumber, refundId: prior.id,
            },
            createdAt: input.now,
          });
        }
        await tx.refund.update({
          where: { id: prior.id },
          data: { payableId, updatedAt: input.now },
        });
      }
      await auditFinance(tx, {
        payableId,
        action: 'payable_recognized',
        actor: input.actor,
        toStatus: status,
        metadata: {
          orderNumber: input.order.orderNumber,
          paymentMethod: input.order.paymentMethod,
          grossYer: gross.amountYer,
          commissionYer,
          netYer,
          couponDiscountYer,
          platformCouponDiscountYer,
          couponDeliveryChargeYer,
        },
        now: input.now,
      });
      const recipients = await sellerAndAdminRecipients(tx, sellerId, false);
      await enqueueFinanceNotifications(tx, {
        aggregateType: 'seller_payable',
        aggregateId: payableId,
        type: 'seller_payable_recognized',
        titleAr: collected
          ? 'أصبح مستحق طلب مسلّم متاحاً للتسوية'
          : 'سُجّل مستحق طلب مسلّم بانتظار اكتمال التحصيل',
        titleEn: collected
          ? 'A delivered order payable is available for settlement'
          : 'A delivered order payable is pending full collection',
        recipients,
        orderId: input.order.id,
        orderNumber: input.order.orderNumber,
        dedupeSuffix: 'recognized',
        now: input.now,
      });
    }
    for (const entry of entries) entry.sellerPayableId = payableId;
    for (const entry of input.entries) {
      if (entry.sellerId === sellerId
        && ['platform_coupon_discount', 'coupon_delivery_fee_seller_charge']
          .includes(entry.entryType)) {
        entry.sellerPayableId = payableId;
      }
    }
  }
  return deferredReversals;
}

/**
 * تفعيل مستحقات معلقة لطلب COD اكتمل تحصيله بعد التسليم، داخل
 * معاملة التحصيل نفسها. لا تفعيل قبل اكتمال التحصيل أبداً.
 */
export async function activatePayablesOnFullCollection(
  tx: Tx,
  input: {
    orderId: string;
    orderNumber: string;
    codCollectedYer: number;
    codDueYer: number;
    actor: FinanceActor;
    now: Date;
  },
): Promise<void> {
  if (input.codDueYer <= 0 || input.codCollectedYer < input.codDueYer) return;
  const pending = await tx.$queryRaw<{
    id: string; seller_id: string; net_yer: number; paid_yer: number;
    delivery_fee_charge_yer: number; coupon_delivery_charge_yer: number;
    held_yer: number; frozen_yer: number; refunded_yer: number;
  }[]>`
    SELECT "id", "seller_id", "net_yer", "paid_yer", "held_yer",
      "frozen_yer", "refunded_yer", "delivery_fee_charge_yer",
      "coupon_delivery_charge_yer" FROM "seller_payables"
    WHERE "order_id" = ${input.orderId} AND "status" = 'PENDING'
    ORDER BY "id" ASC FOR UPDATE`;
  for (const row of pending) {
    const status = payableStatusOf({
      netYer: row.net_yer, paidYer: row.paid_yer, heldYer: row.held_yer,
      frozenYer: row.frozen_yer, refundedYer: row.refunded_yer,
      deliveryFeeChargeYer: row.delivery_fee_charge_yer,
      couponDeliveryChargeYer: row.coupon_delivery_charge_yer,
      collected: true,
    });
    await tx.sellerPayable.update({
      where: { id: row.id },
      data: { status, version: { increment: 1 }, updatedAt: input.now },
    });
    await auditFinance(tx, {
      payableId: row.id,
      action: 'payable_available',
      actor: input.actor,
      fromStatus: 'PENDING',
      toStatus: 'AVAILABLE',
      metadata: { orderNumber: input.orderNumber, reason: 'cod_fully_collected' },
      now: input.now,
    });
    const recipients = await sellerAndAdminRecipients(tx, row.seller_id, false);
    await enqueueFinanceNotifications(tx, {
      aggregateType: 'seller_payable',
      aggregateId: row.id,
      type: 'seller_payable_available',
      titleAr: 'اكتمل تحصيل طلبك المسلّم وأصبح مستحقه متاحاً',
      titleEn: 'Your delivered order was fully collected; its payable is available',
      recipients,
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      dedupeSuffix: 'available',
      now: input.now,
    });
  }
}

/**
 * عكس مستحقات طلب عند إلغاء/استرداد، داخل معاملة الحدث:
 * - محتجز في تسوية غير مصروفة: يُحرَّر البند وتُعاد مجاميع
 *   التسوية بتدقيق، والمعتمدة/قيد الصرف تعود بانتظار اعتماد.
 * - مصروف كلياً/جزئياً: دين بائع بالمصروف يُسدَّد لاحقاً بمرجع.
 * - حركات الدفتر الأصلية تُعكس بحركات جديدة مرتبطة بالأصل.
 * يُستدعى وصف الطلب مقفل؛ ترتيب الأقفال تسويات ثم مستحقات.
 */
export async function reversePayablesForOrder(
  tx: Tx,
  input: {
    orderId: string;
    orderNumber: string;
    actor: FinanceActor;
    reason: string;
    now: Date;
    paymentId?: string;
  },
): Promise<void> {
  const payableRefs = await tx.sellerPayable.findMany({
    where: { orderId: input.orderId, status: { not: 'REVERSED' } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  if (payableRefs.length === 0) return;
  const payableIds = payableRefs.map((p) => p.id);
  const heldItems = await tx.sellerSettlementItem.findMany({
    where: { payableId: { in: payableIds }, status: 'included' },
    select: { settlementId: true },
  });
  const settlementIds = [...new Set(heldItems.map((i) => i.settlementId))].sort();
  if (settlementIds.length > 0) {
    await tx.$queryRaw`
      SELECT "id" FROM "seller_settlements"
      WHERE "id" IN (${Prisma.join(settlementIds)})
      ORDER BY "id" ASC FOR UPDATE`;
  }
  const locked = await tx.$queryRaw<
    {
      id: string; seller_id: string; status: string;
      gross_yer: number; commission_yer: number; net_yer: number;
      paid_yer: number; held_yer: number; frozen_yer: number;
      refunded_yer: number; shipment_id: string | null;
    }[]
  >`SELECT "id", "seller_id", "status", "gross_yer", "commission_yer",
      "net_yer", "paid_yer", "held_yer", "shipment_id"
    FROM "seller_payables"
    WHERE "id" IN (${Prisma.join(payableIds)})
    ORDER BY "id" ASC FOR UPDATE`;

  for (const payable of locked) {
    if (payable.status === 'REVERSED') continue;
    // تحرير المحتجز من تسويات غير مصروفة وإعادة مجاميعها بتدقيق.
    const items = await tx.sellerSettlementItem.findMany({
      where: { payableId: payable.id, status: 'included' },
      include: { settlement: true },
      orderBy: { seq: 'asc' },
    });
    for (const item of items) {
      const settlement = item.settlement;
      if (['PAID', 'REVERSED'].includes(settlement.status)) continue;
      await tx.sellerSettlementItem.update({
        where: { id: item.id },
        data: { status: 'reversed', updatedAt: input.now },
      });
      const remaining = await tx.sellerSettlementItem.findMany({
        where: { settlementId: settlement.id, status: 'included' },
        select: { amountYer: true, grossShareYer: true, commissionShareYer: true },
      });
      const totals = remaining.reduce(
        (acc, r) => ({
          grossYer: acc.grossYer + r.grossShareYer,
          commissionYer: acc.commissionYer + r.commissionShareYer,
          netYer: acc.netYer + r.amountYer,
        }),
        { grossYer: 0, commissionYer: 0, netYer: 0 },
      );
      if (remaining.length === 0) {
        // المجاميع تبقى لقطة تاريخية لبندها المعكوس لا التزاماً حياً؛
        // البنود النشطة صفر فلا مبلغ قابلاً للصرف منها.
        await tx.sellerSettlement.update({
          where: { id: settlement.id },
          data: {
            status: 'CANCELLED',
            approvedByUserId: null, approvedAt: null, approvalNote: null,
            cancelledByUserId: input.actor.userId,
            cancelledAt: input.now,
            cancelReason: `أُلغيت تلقائياً لعكس مستحقها الوحيد: ${input.reason}`,
            version: { increment: 1 },
            updatedAt: input.now,
          },
        });
        await auditFinance(tx, {
          settlementId: settlement.id,
          payableId: payable.id,
          action: 'settlement_cancelled_empty',
          actor: input.actor,
          fromStatus: settlement.status,
          toStatus: 'CANCELLED',
          reason: input.reason,
          metadata: { orderNumber: input.orderNumber },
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
                  approvedByUserId: null,
                  approvedAt: null,
                  approvalNote: null,
                  processingByUserId: null,
                  processingAt: null,
                }
              : {}),
            version: { increment: 1 },
            updatedAt: input.now,
          },
        });
        await auditFinance(tx, {
          settlementId: settlement.id,
          payableId: payable.id,
          action: needsReapproval
            ? 'settlement_reapproval_required'
            : 'settlement_item_reversed',
          actor: input.actor,
          fromStatus: settlement.status,
          toStatus: needsReapproval ? 'PENDING_APPROVAL' : settlement.status,
          reason: input.reason,
          metadata: { orderNumber: input.orderNumber, ...totals },
          now: input.now,
        });
      }
    }

    // عكس حركات الدفتر الأصلية بحركات جديدة مرتبطة بالأصل.
    const originals = await tx.financialLedgerEntry.findMany({
      where: {
        orderId: input.orderId,
        sellerId: payable.seller_id,
        entryType: {
          in: ['seller_gross_sale', 'platform_commission', 'seller_net_payable',
          'platform_coupon_discount', 'coupon_delivery_fee_seller_charge'],
        },
      },
      orderBy: { seq: 'asc' },
    });
    for (const original of originals) {
      if (original.amountYer === 0) continue;
      // استرداد جزئي سابق عكس جزءاً؛ يُعكس المتبقي فقط لا الكل ثانية.
      const prior = await tx.financialLedgerEntry.aggregate({
        where: { reversalOfId: original.id, entryType: 'reversal' },
        _sum: { amountYer: true },
      });
      const remainingAmount = original.amountYer + (prior._sum.amountYer ?? 0);
      if (remainingAmount === 0) continue;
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
          reversalOfId: original.id,
          amountYer: -remainingAmount,
          currency: 'YER',
          idempotencyKey: `financial:reversal:${original.id}:payable-reversed`,
          metadata: {
            originalEntryType: original.entryType,
            reason: input.reason,
            orderNumber: input.orderNumber,
          },
          createdAt: input.now,
        },
      });
    }

    // المصروف قبل العكس دين على البائع حتى يسدّده بمرجع موثق،
    // ناقص دين استرداد جزئي سابق حتى لا يتضاعف الدين.
    const priorDebit = await tx.financialLedgerEntry.aggregate({
      where: { sellerPayableId: payable.id, entryType: 'seller_debit_due' },
      _sum: { amountYer: true },
    });
    const additionalDebit = payable.paid_yer - (priorDebit._sum.amountYer ?? 0);
    if (additionalDebit > 0) {
      await tx.financialLedgerEntry.createMany({
        data: [{
          id: randomUUID(),
          entryType: 'seller_debit_due',
          partyType: 'seller',
          partyId: payable.seller_id,
          sellerId: payable.seller_id,
          orderId: input.orderId,
          shipmentId: payable.shipment_id,
          paymentId: input.paymentId ?? null,
          sellerPayableId: payable.id,
          amountYer: additionalDebit,
          currency: 'YER',
          idempotencyKey: (priorDebit._sum.amountYer ?? 0) === 0
            ? `financial:seller-debit:${payable.id}`
            : `financial:seller-debit:${payable.id}:full-reversal`,
          metadata: { reason: input.reason, orderNumber: input.orderNumber },
          createdAt: input.now,
        }],
        skipDuplicates: true,
      });
    }
    // تجميد منازعة مفتوحة يُحرَّر بعكس المستحق كاملاً وموثقاً هنا.
    if (payable.frozen_yer > 0) {
      await tx.dispute.updateMany({
        where: { payableId: payable.id, frozenYer: { gt: 0 } },
        data: { frozenYer: 0, updatedAt: input.now },
      });
    }

    await tx.sellerPayable.update({
      where: { id: payable.id },
      data: {
        status: 'REVERSED',
        heldYer: 0,
        frozenYer: 0,
        refundedYer: payable.net_yer,
        refundedGrossYer: payable.gross_yer,
        refundedCommissionYer: payable.commission_yer,
        reversedAt: input.now,
        reversalReason: input.reason,
        version: { increment: 1 },
        updatedAt: input.now,
      },
    });
    await auditFinance(tx, {
      payableId: payable.id,
      action: 'payable_reversed',
      actor: input.actor,
      fromStatus: payable.status,
      toStatus: 'REVERSED',
      reason: input.reason,
      metadata: {
        orderNumber: input.orderNumber,
        grossYer: payable.gross_yer,
        commissionYer: payable.commission_yer,
        netYer: payable.net_yer,
        paidYer: payable.paid_yer,
        debitDueYer: payable.paid_yer,
      },
      now: input.now,
    });
    const recipients = await sellerAndAdminRecipients(tx, payable.seller_id, true);
    await enqueueFinanceNotifications(tx, {
      aggregateType: 'seller_payable',
      aggregateId: payable.id,
      type: 'seller_payable_reversed',
      titleAr: payable.paid_yer > 0
        ? 'عُكس مستحق مصروف وأصبح مبلغه ديناً مستحق السداد'
        : 'عُكس مستحق طلب بسبب إلغاء أو استرداد',
      titleEn: payable.paid_yer > 0
        ? 'A paid payable was reversed; its amount is now a debit due'
        : 'An order payable was reversed due to cancellation or refund',
      recipients,
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      dedupeSuffix: 'reversed',
      now: input.now,
    });
  }
}
