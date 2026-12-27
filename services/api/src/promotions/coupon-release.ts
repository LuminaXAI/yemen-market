import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * تحرير استخدام كوبون عند إلغاء طلب أو انتهاء دفع (الدفعة 19)
 * داخل معاملة الحدث نفسها ومرة واحدة فقط: تحديث شرطي على حالة
 * redeemed، فتكرار الإلغاء/الانتهاء لا يحرر ثانية ولا يكتب
 * تدقيقاً ثانياً. المحرَّر لا يُحتسب في حدود الاستخدام.
 */
export async function releaseCouponForOrder(
  tx: Prisma.TransactionClient,
  input: {
    orderId: string;
    source: 'order_cancel' | 'payment_expire';
    reason: string;
    now: Date;
  },
): Promise<boolean> {
  const redemption = await tx.couponRedemption.findFirst({
    where: { orderId: input.orderId, status: 'redeemed' },
    select: { id: true, customerId: true, couponCode: true, discountYer: true },
  });
  if (!redemption) return false;
  const updated = await tx.couponRedemption.updateMany({
    where: { id: redemption.id, status: 'redeemed' },
    data: {
      status: 'released',
      releasedAt: input.now,
      releaseReason: input.reason,
      updatedAt: input.now,
    },
  });
  if (updated.count !== 1) return false;
  await tx.couponAuditLog.create({
    data: {
      id: randomUUID(),
      action: 'coupon_released',
      customerId: redemption.customerId,
      code: redemption.couponCode,
      orderId: input.orderId,
      discountYer: redemption.discountYer,
      reasonCode: input.source,
      source: input.source,
      at: input.now,
    },
  });
  return true;
}
