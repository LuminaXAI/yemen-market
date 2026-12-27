import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  calculateCommissionYer,
  selectCommissionRule,
} from '../delivery/delivery.repository';
import { CommissionRule } from '../delivery/delivery.types';

/**
 * الدفعة 44: إنشاء الطلبات الفرعية لكل بائع بلقطات مالية.
 * يُستدعى داخل معاملة إنشاء الطلب للطلبات الجديدة، وداخل
 * معاملة مقفلة على صف الطلب عند أول وصول لطلب سابق للدفعة
 * (استكمال كسول مرة واحدة، لا تكرار عند التزامن).
 * التوزيع تناسبي بأكبر باقٍ حتمي (ترتيب أول عنصر للبائع)
 * فمجموع الفرعيات يساوي إجمالي الطلب بالضبط دائماً.
 */

type Tx = Prisma.TransactionClient;

/** توزيع مبلغ صحيح على أوزان بأكبر باقٍ؛ المجموع = المبلغ بالضبط. */
export function allocateProportional(
  amountYer: number,
  weights: number[],
): number[] {
  if (weights.length === 0) return [];
  if (amountYer <= 0) return weights.map(() => 0);
  const totalWeight = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (totalWeight <= 0) {
    // لا وزن موجب: كامل المبلغ على الأول حتمياً (لا فقدان مال).
    return weights.map((_, i) => (i === 0 ? amountYer : 0));
  }
  const exact = weights.map(
    (w) => (amountYer * Math.max(0, w)) / totalWeight,
  );
  const shares = exact.map((v) => Math.floor(v));
  let remainder = amountYer - shares.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remainder <= 0) break;
    shares[i] += 1;
    remainder -= 1;
  }
  return shares;
}

export interface EnsuredSuborder {
  id: string;
  sellerId: string;
  suborderNumber: string;
  isDemo: boolean;
}

/**
 * يضمن وجود طلب فرعي لكل بائع في الطلب ويربط عناصره به.
 * آمن عند إعادة الاستدعاء والتزامن بشرط قفل صف الطلب من
 * المستدعي عند الاستكمال الكسول (أو كونه داخل معاملة الإنشاء).
 * يرجع null إن لم يوجد الطلب.
 */
export async function ensureSuborders(
  tx: Tx,
  orderId: string,
  now: Date,
): Promise<EnsuredSuborder[] | null> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: {
      items: { orderBy: { sortOrder: 'asc' } },
      couponAllocations: true,
      customer: { select: { isDemo: true } },
    },
  });
  if (!order) return null;

  const existing = await tx.sellerSuborder.findMany({
    where: { orderId },
    orderBy: { seq: 'asc' },
  });

  // تجميع عناصر كل بائع بترتيب أول ظهور في الطلب.
  const sellerOrder: string[] = [];
  const bySeller = new Map<string, typeof order.items>();
  for (const item of order.items) {
    if (!item.sellerId) continue;
    if (!bySeller.has(item.sellerId)) {
      bySeller.set(item.sellerId, []);
      sellerOrder.push(item.sellerId);
    }
    bySeller.get(item.sellerId)!.push(item);
  }
  const missing = sellerOrder.filter(
    (sellerId) => !existing.some((s) => s.sellerId === sellerId),
  );
  if (missing.length === 0) {
    return existing.map((s) => ({
      id: s.id, sellerId: s.sellerId,
      suborderNumber: s.suborderNumber, isDemo: s.isDemo,
    }));
  }

  const sellers = await tx.seller.findMany({
    where: { id: { in: sellerOrder } },
    select: { id: true, nameAr: true, nameEn: true, isDemo: true },
  });
  const sellerById = new Map(sellers.map((s) => [s.id, s]));
  const allocationBySeller = new Map(
    order.couponAllocations.map((a) => [a.sellerId, a]),
  );
  const lineGross = sellerOrder.map((sellerId) =>
    bySeller.get(sellerId)!.reduce((a, i) => a + i.lineTotalYer, 0),
  );

  // خصم الكوبون: من توزيع الطلب المحفوظ إن وجد، وإلا تناسبي
  // (طلبات سابقة لتوزيع الدفعة 19) بلا اختراع تحمّل.
  const hasAllocations = order.couponAllocations.length > 0;
  const couponShares = hasAllocations
    ? sellerOrder.map(
        (id) => allocationBySeller.get(id)?.discountShareYer ?? 0,
      )
    : allocateProportional(order.discountYer, lineGross);
  const deliveryDiscountShares = hasAllocations
    ? sellerOrder.map(
        (id) => allocationBySeller.get(id)?.deliveryDiscountShareYer ?? 0,
      )
    : sellerOrder.map(() => 0);
  const loyaltyShares = allocateProportional(
    order.loyaltyDiscountYer, lineGross,
  );
  // رسم التوصيل: قاعدة بائع محدد تحمّل بائعها كاملاً كما في
  // لقطة الطلب، وإلا توزيع تناسبي على مجموع عناصر كل بائع.
  const feeSellerId = order.deliveryFeeSellerId;
  const deliveryShares =
    feeSellerId && sellerOrder.includes(feeSellerId)
      ? sellerOrder.map((id) =>
          id === feeSellerId ? order.deliveryFeeYer : 0,
        )
      : allocateProportional(order.deliveryFeeYer, lineGross);

  const ruleRows = await tx.commissionRule.findMany({
    where: { isActive: true },
    orderBy: [{ effectiveFrom: 'desc' }, { seq: 'desc' }],
  });
  const rules: CommissionRule[] = ruleRows.map((row) => ({
    id: row.id,
    ...(row.sellerId ? { sellerId: row.sellerId } : {}),
    percentBps: row.percentBps,
    fixedYer: row.fixedYer,
    isActive: row.isActive,
    effectiveFrom: row.effectiveFrom.toISOString(),
    ...(row.effectiveUntil
      ? { effectiveUntil: row.effectiveUntil.toISOString() }
      : {}),
    ...(row.assumptionNote ? { assumptionNote: row.assumptionNote } : {}),
  }));

  const created: EnsuredSuborder[] = [];
  for (const [index, sellerId] of sellerOrder.entries()) {
    if (!missing.includes(sellerId)) continue;
    const items = bySeller.get(sellerId)!;
    const allocation = allocationBySeller.get(sellerId);
    const bearer = allocation?.bearer ?? order.couponBearer ?? null;
    const sellerCouponDiscount =
      bearer === 'seller' ? couponShares[index] : 0;
    const sellerDeliveryCharge =
      bearer === 'seller' ? deliveryDiscountShares[index] : 0;
    const grossYer = lineGross[index] - sellerCouponDiscount;
    const rule = selectCommissionRule(rules, sellerId, now.getTime());
    const commissionYer =
      grossYer > 0 ? calculateCommissionYer(grossYer, rule) : 0;
    const netPayableYer = Math.max(
      0, grossYer - commissionYer - sellerDeliveryCharge,
    );
    const totalYer =
      lineGross[index] - couponShares[index] - loyaltyShares[index]
      + deliveryShares[index];
    const seller = sellerById.get(sellerId);
    const isDemo = Boolean(
      order.customer.isDemo || seller?.isDemo
      || order.deliveryFeeIsDemo || order.couponIsDemo,
    );
    const id = randomUUID();
    const suborderNumber = `${order.orderNumber}-S${index + 1}`;
    await tx.sellerSuborder.create({
      data: {
        id,
        orderId,
        sellerId,
        suborderNumber,
        orderNumber: order.orderNumber,
        sellerNameAr: items[0]?.sellerNameAr ?? seller?.nameAr ?? null,
        sellerNameEn: items[0]?.sellerNameEn ?? seller?.nameEn ?? null,
        itemsSubtotalYer: lineGross[index],
        couponDiscountShareYer: couponShares[index],
        couponBearer: bearer,
        deliveryDiscountShareYer: deliveryDiscountShares[index],
        loyaltyDiscountShareYer: loyaltyShares[index],
        deliveryFeeShareYer: deliveryShares[index],
        totalYer,
        commissionRuleId:
          rule.id === 'commission-default-zero' ? null : rule.id,
        commissionPercentBps: rule.percentBps,
        commissionFixedYer: rule.fixedYer,
        commissionYer,
        netPayableYer,
        paymentMethod: order.paymentMethod,
        currency: order.currency,
        isDemo,
        createdAt: now,
      },
    });
    await tx.orderItem.updateMany({
      where: { id: { in: items.map((i) => i.id) } },
      data: { suborderId: id },
    });
    created.push({ id, sellerId, suborderNumber, isDemo });
  }
  const all = [...existing.map((s) => ({
    id: s.id, sellerId: s.sellerId,
    suborderNumber: s.suborderNumber, isDemo: s.isDemo,
  })), ...created];
  return sellerOrder
    .map((sellerId) => all.find((s) => s.sellerId === sellerId)!)
    .filter(Boolean);
}
