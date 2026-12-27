import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { reversePayablesForOrder } from '../seller-finance/seller-finance-ledger';

/**
 * حركات مال التحويل اليدوي وOutbox داخل معاملة العملية نفسها
 * (الدفعة 11): لا تعديل أو حذف قيود سابقة، الردّ حركات عكسية
 * جديدة مرتبطة بالأصل، ولا إشعار قبل نجاح المعاملة.
 */
type Tx = Prisma.TransactionClient;

export interface PaymentActor {
  userId: string;
  role: string;
}

export async function enqueuePaymentNotifications(
  tx: Tx,
  input: {
    paymentId: string;
    orderId: string;
    orderNumber: string;
    type: string;
    titleAr: string;
    titleEn: string;
    recipients: Map<string, string>;
    now: Date;
    dedupeSuffix: string;
  },
): Promise<void> {
  if (input.recipients.size === 0) return;
  await tx.outboxEvent.createMany({
    data: [...input.recipients.entries()].map(([userId, role]) => {
      const dedupeKey = `outbox:${input.type}:${input.paymentId}:${input.dedupeSuffix}:${userId}`;
      return {
        id: randomUUID(),
        aggregateType: 'payment',
        aggregateId: input.paymentId,
        eventType: input.type,
        recipientUserId: userId,
        recipientRole: role,
        orderId: input.orderId,
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId,
          role,
          type: input.type,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          orderId: input.orderId,
          orderNumber: input.orderNumber,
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

export async function adminAndSellerRecipients(
  tx: Tx,
  orderId: string,
  includeSellers: boolean,
): Promise<Map<string, string>> {
  const recipients = new Map<string, string>();
  const admins = await tx.user.findMany({
    where: { role: 'admin' },
    select: { id: true },
  });
  for (const admin of admins) recipients.set(admin.id, 'admin');
  if (includeSellers) {
    const items = await tx.orderItem.findMany({
      where: { orderId },
      select: { sellerId: true },
    });
    const sellerIds = [
      ...new Set(items.map((i) => i.sellerId).filter(Boolean)),
    ] as string[];
    if (sellerIds.length > 0) {
      const sellers = await tx.user.findMany({
        where: { role: 'seller', sellerId: { in: sellerIds } },
        select: { id: true },
      });
      for (const seller of sellers) recipients.set(seller.id, 'seller');
    }
  }
  return recipients;
}

/**
 * تحويل دفع معتمد إلى REFUND_PENDING بحركات عكسية: عكس حركة
 * الاستلام الأصلية + مستحق ردّ للعميل، وتدقيق وOutbox — كلها في
 * معاملة المستدعي. يُستدعى وصف الدفع مقفل وحالته APPROVED.
 */
export async function applyRefundPending(
  tx: Tx,
  input: {
    payment: {
      id: string;
      orderId: string;
      customerId: string;
      amountYer: number;
      status: string;
    };
    orderNumber: string;
    actor: PaymentActor;
    reason: string;
    now: Date;
    idempotencyKey?: string;
    reverseSellerFinancials: boolean;
  },
): Promise<void> {
  const { payment, now } = input;
  const received = await tx.financialLedgerEntry.findFirst({
    where: { paymentId: payment.id, entryType: 'manual_transfer_received' },
    orderBy: { seq: 'asc' },
  });
  if (!received || received.amountYer !== payment.amountYer) {
    throw new Error('Manual transfer received ledger entry missing');
  }
  const priorReversals = await tx.financialLedgerEntry.aggregate({
    where: { reversalOfId: received.id, entryType: 'reversal' },
    _sum: { amountYer: true },
  });
  const remainingReceived = received.amountYer + (priorReversals._sum.amountYer ?? 0);
  if (remainingReceived > 0) {
    await tx.financialLedgerEntry.create({
      data: {
        id: randomUUID(),
        entryType: 'reversal',
        partyType: 'platform',
        partyId: 'platform',
        customerId: payment.customerId,
        orderId: payment.orderId,
        paymentId: payment.id,
        reversalOfId: received.id,
        amountYer: -remainingReceived,
        currency: 'YER',
        idempotencyKey: `financial:reversal:${received.id}:refund-pending`,
        metadata: {
          originalEntryType: 'manual_transfer_received',
          reason: input.reason,
          orderNumber: input.orderNumber,
        },
        createdAt: now,
      },
    });
  }
  const priorDue = await tx.financialLedgerEntry.aggregate({
    where: { paymentId: payment.id, entryType: 'customer_refund_due' },
    _sum: { amountYer: true },
  });
  const remainingDue = payment.amountYer - (priorDue._sum.amountYer ?? 0);
  await tx.financialLedgerEntry.createMany({
    data: remainingDue > 0 ? [
      {
        id: randomUUID(),
        entryType: 'customer_refund_due',
        partyType: 'customer',
        partyId: payment.customerId,
        customerId: payment.customerId,
        orderId: payment.orderId,
        paymentId: payment.id,
        amountYer: remainingDue,
        currency: 'YER',
        idempotencyKey: `financial:manual-transfer:${payment.id}:refund-due`,
        metadata: {
          reason: input.reason,
          orderNumber: input.orderNumber,
          receivedEntryId: received.id,
        },
        createdAt: now,
      },
    ] : [],
    skipDuplicates: true,
  });
  if (input.reverseSellerFinancials) {
    // عكس مستحقات البائعين أولاً (تحرير محتجز/دين مصروف/عكس دفتر)؛
    // الحلقة التالية شبكة أمان لحركات قديمة بلا مستحق وتتخطى المعكوس.
    await reversePayablesForOrder(tx, {
      orderId: payment.orderId,
      orderNumber: input.orderNumber,
      actor: input.actor,
      reason: input.reason,
      now,
      paymentId: payment.id,
    });
    const sellerEntries = await tx.financialLedgerEntry.findMany({
      where: {
        orderId: payment.orderId,
        entryType: {
          in: [
            'seller_gross_sale',
            'platform_commission',
            'seller_net_payable',
            'platform_coupon_discount',
            'platform_coupon_delivery_cost',
            'coupon_delivery_fee_seller_charge',
          ],
        },
      },
      orderBy: { seq: 'asc' },
    });
    for (const original of sellerEntries) {
      if (original.amountYer === 0) continue;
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
          driverUserId: original.driverUserId,
          customerId: original.customerId,
          orderId: original.orderId,
          shipmentId: original.shipmentId,
          paymentId: payment.id,
          reversalOfId: original.id,
          amountYer: -remainingAmount,
          currency: 'YER',
          idempotencyKey: `financial:reversal:${original.id}:refund-pending`,
          metadata: {
            originalEntryType: original.entryType,
            reason: input.reason,
            orderNumber: input.orderNumber,
          },
          createdAt: now,
        },
      });
    }
  }
  await tx.orderPayment.update({
    where: { id: payment.id },
    data: {
      status: 'REFUND_PENDING',
      refundReason: input.reason,
      refundRequestedByUserId: input.actor.userId,
      refundDueAt: now,
      version: { increment: 1 },
      updatedAt: now,
    },
  });
  await tx.paymentAuditLog.create({
    data: {
      id: randomUUID(),
      paymentId: payment.id,
      orderId: payment.orderId,
      action: 'refund_pending',
      actorUserId: input.actor.userId,
      actorRole: input.actor.role,
      fromStatus: payment.status,
      toStatus: 'REFUND_PENDING',
      reason: input.reason,
      idempotencyKey: input.idempotencyKey ?? null,
      metadata: { amountYer: payment.amountYer },
      at: now,
    },
  });
  const recipients = await adminAndSellerRecipients(tx, payment.orderId, true);
  recipients.set(payment.customerId, 'customer');
  await enqueuePaymentNotifications(tx, {
    paymentId: payment.id,
    orderId: payment.orderId,
    orderNumber: input.orderNumber,
    type: 'payment_refund_pending',
    titleAr: 'أصبح مبلغ تحويلك مستحق الردّ',
    titleEn: 'Your transfer amount is due for refund',
    recipients,
    now,
    dedupeSuffix: 'refund-pending',
  });
}
