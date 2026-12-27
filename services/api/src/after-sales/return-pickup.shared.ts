import { Prisma } from '@prisma/client';
import {
  createCipheriv, createDecipheriv, createHash, createHmac,
  randomBytes, randomInt, randomUUID, timingSafeEqual,
} from 'node:crypto';
import {
  applySellerDeliveryFeeCharge, freezePayableAmount,
  lockPayableForOrderSeller, unfreezePayableAmount,
} from './after-sales.finance';
import {
  Actor, Tx, auditAfterSales, caseRecipients, conflict,
  enqueueAfterSalesNotifications,
} from './after-sales.shared';

/**
 * الدفعة 20: أدوات استلام الإرجاع الميداني المشتركة بين خدمة
 * الاستلام وخدمة ما بعد البيع (فحص/استرداد/إكمال): رمز عميل
 * منفصل، خصوصية سائق مقلّصة، تجميد مستحق، وتسوية رسم استلام
 * مرة واحدة. مبلغ الرسم لقطة الرسم المحصّل في الطلب ومتحمله
 * لقطة سياسة الطلب؛ لا تعرفة جديدة ولا قيم حقيقية مفترضة.
 */

export const ACTIVE_PICKUP_STATUSES = [
  'assigned', 'accepted', 'on_the_way', 'arrived', 'pickup_failed', 'collected',
] as const;
export const REVEAL_PICKUP_STATUSES = ['accepted', 'on_the_way', 'arrived'] as const;

export const pickupInclude = {
  returnRequest: {
    include: {
      order: {
        select: {
          id: true, orderNumber: true, status: true, paymentMethod: true,
          customerId: true, customerName: true, phone: true,
          governorateCode: true, districtCode: true, address: true, notes: true,
          snapshotRecipientName: true, snapshotPhone: true,
          snapshotGovernorateCode: true, snapshotDistrictCode: true,
          snapshotNeighborhood: true, snapshotStreet: true,
          snapshotLandmark: true, snapshotNotes: true,
        },
      },
      seller: { select: { id: true, nameAr: true, nameEn: true } },
      items: {
        orderBy: { seq: 'asc' },
        include: {
          orderItem: {
            select: {
              id: true, productNameAr: true, productNameEn: true,
              variantNameAr: true, variantNameEn: true, quantity: true,
            },
          },
        },
      },
    },
  },
  driver: { select: { id: true, nameAr: true, isDemo: true } },
} satisfies Prisma.ReturnPickupTaskInclude;
export type PickupRow = Prisma.ReturnPickupTaskGetPayload<{
  include: typeof pickupInclude;
}>;

// ---------- رمز استلام العميل ----------

function codeKey(): Buffer {
  const secret =
    process.env.RETURN_PICKUP_CODE_SECRET ??
    process.env.DELIVERY_OTP_ENCRYPTION_KEY ??
    process.env.DELIVERY_OTP_SECRET ??
    'dev-only-return-pickup-code-secret';
  if (
    process.env.NODE_ENV === 'production'
    && (secret.startsWith('dev-only') || secret.length < 32)
  ) {
    throw new Error(
      'RETURN_PICKUP_CODE_SECRET (32+ chars) is required in production',
    );
  }
  return createHash('sha256')
    .update(`yemen-market:return-pickup-code:${secret}`)
    .digest();
}

export function hashPickupCode(taskId: string, plain: string): string {
  return createHmac('sha256', codeKey())
    .update(`return-pickup:${taskId}:${plain}`)
    .digest('hex');
}

export function pickupCodeMatches(
  taskId: string, plain: string, hash: string,
): boolean {
  if (!/^\d{6}$/.test(plain)) return false;
  const expected = Buffer.from(hashPickupCode(taskId, plain), 'hex');
  const actual = Buffer.from(hash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function newPickupCode(taskId: string): {
  plain: string; hash: string; ciphertext: string;
} {
  const plain = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', codeKey(), iv);
  cipher.setAAD(Buffer.from(`return-pickup:${taskId}`));
  const encrypted = Buffer.concat([
    cipher.update(plain, 'utf8'), cipher.final(),
  ]);
  const ciphertext = [
    'v1', iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
  return { plain, hash: hashPickupCode(taskId, plain), ciphertext };
}

/** فك رمز العميل لعرضه لصاحب الإرجاع وحده أثناء مهمة نشطة. */
export function decryptPickupCode(taskId: string, ciphertext: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid return pickup code ciphertext format');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm', codeKey(), Buffer.from(parts[1], 'base64url'),
  );
  decipher.setAAD(Buffer.from(`return-pickup:${taskId}`));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

// ---------- عرض بخصوصية مقلّصة ----------

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return `••••••${digits.slice(-2)}`;
}

export type PickupAudience = 'customer' | 'driver' | 'seller' | 'admin';

export function presentPickupTask(
  row: PickupRow,
  audience: PickupAudience,
  evidence: unknown[] = [],
) {
  const ret = row.returnRequest;
  const order = ret.order;
  const active = (ACTIVE_PICKUP_STATUSES as readonly string[]).includes(row.status);
  const reveal: boolean = audience === 'admin' || audience === 'customer'
    || (audience === 'driver'
      && (REVEAL_PICKUP_STATUSES as readonly string[]).includes(row.status));
  const fullName = order.snapshotRecipientName ?? order.customerName;
  const fullPhone = order.snapshotPhone ?? order.phone;
  return {
    id: row.id,
    returnId: row.returnId,
    orderId: ret.orderId,
    orderNumber: order.orderNumber,
    returnStatus: ret.status,
    reasonCategory: ret.reasonCategory,
    sellerId: ret.sellerId,
    sellerNameAr: ret.seller.nameAr, sellerNameEn: ret.seller.nameEn,
    driverUserId: audience === 'driver' ? undefined : row.driverUserId,
    driverNameAr: row.driver.nameAr?.split(' ')[0],
    driverIsDemo: row.driver.isDemo,
    status: row.status,
    attemptNumber: row.attemptNumber,
    scheduledFrom: row.scheduledFrom.toISOString(),
    scheduledTo: row.scheduledTo.toISOString(),
    assignmentNote: audience === 'seller' ? undefined : row.assignmentNote,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    rejectedAt: row.rejectedAt?.toISOString() ?? null,
    rejectionReason: row.rejectionReason,
    onTheWayAt: row.onTheWayAt?.toISOString() ?? null,
    arrivedAt: row.arrivedAt?.toISOString() ?? null,
    failedAt: row.failedAt?.toISOString() ?? null,
    failureReason: row.failureReason,
    collectedAt: row.collectedAt?.toISOString() ?? null,
    collectionMethod: row.collectionMethod,
    externalCondition: row.externalCondition,
    handedOverAt: row.handedOverAt?.toISOString() ?? null,
    handoverType: row.handoverType,
    handoverNote: row.handoverNote,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    // خصوصية العميل: قبل قبول السائق وبعد انتهاء المهمة اسم أول
    // وهاتف مقنّع وحي/مديرية/محافظة فقط؛ وأثناء مهمة مقبولة نشطة
    // ما يلزم الاستلام وحده. البائع لا يرى بيانات عميل حساسة أبداً.
    customerName: audience === 'seller'
      ? undefined
      : reveal ? fullName : fullName.split(' ')[0],
    customerPhone: audience === 'seller'
      ? undefined
      : reveal ? fullPhone : maskPhone(fullPhone),
    contactRevealed: audience === 'driver' ? reveal : undefined,
    governorateCode: order.snapshotGovernorateCode ?? order.governorateCode,
    districtCode: order.snapshotDistrictCode ?? order.districtCode,
    neighborhood: order.snapshotNeighborhood,
    ...(reveal && audience !== 'seller'
      ? {
          address: order.address,
          street: order.snapshotStreet,
          landmark: order.snapshotLandmark,
          notes: order.snapshotNotes ?? order.notes,
        }
      : {}),
    items: ret.items.map((i) => ({
      id: i.id,
      orderItemId: i.orderItemId,
      productNameAr: i.orderItem.productNameAr,
      productNameEn: i.orderItem.productNameEn,
      variantNameAr: i.orderItem.variantNameAr,
      variantNameEn: i.orderItem.variantNameEn,
      quantity: i.quantity,
      receivedQuantity: i.receivedQuantity,
      inspectionStatus: i.inspectionStatus,
    })),
    pickupFee: {
      amountYer: ret.pickupFeeAmountYer,
      bearer: ret.pickupFeeBearer,
      settlementMethod: ret.pickupFeeSettlementMethod,
      settlementStatus: ret.pickupFeeSettlementStatus,
      collectedYer: ret.pickupFeeCollectedYer,
      remainingYer: ret.pickupFeeRemainingYer,
      currency: 'YER' as const,
      noteAr: ret.pickupFeeAmountYer <= 0
        ? 'رسم الاستلام صفر بحسب لقطة الطلب فلا حركة مالية'
        : ret.pickupFeeBearer === 'customer'
          ? ret.pickupFeeSettlementMethod === 'deduct_from_refund'
            ? 'يتحمل العميل رسم الاستلام ويُخصم من الاسترداد مرة واحدة لا نقداً'
            : 'يتحمل العميل رسم الاستلام نقداً عند الاستلام مرة واحدة'
          : ret.pickupFeeBearer === 'seller'
            ? 'يتحمل البائع رسم الاستلام خصماً موثقاً من مستحقه'
            : 'تتحمل المنصة رسم الاستلام كلفة منصة موثقة',
    },
    frozenYer: audience === 'customer' || audience === 'driver'
      ? undefined : ret.frozenYer,
    codeAttempts: row.codeAttempts,
    codeMaxAttempts: row.codeMaxAttempts,
    codeLocked: row.codeAttempts >= row.codeMaxAttempts && !row.codeVerifiedAt,
    // رمز العميل وحده، وأثناء مهمة نشطة فقط؛ لا يظهر للسائق أو
    // البائع أو الإدارة في أي عرض.
    ...(audience === 'customer' && active && !row.codeVerifiedAt
      ? { pickupCode: decryptPickupCode(row.id, row.codeCiphertext) }
      : {}),
    evidence,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    noteAr: 'استلام المرتجع لا يعني قبول حالته أو رد أموال؛ الفحص والاسترداد منفصلان',
  };
}

// ---------- تجميد مستحق البائع للإرجاع ----------

/**
 * تجميد قيمة عناصر الإرجاع من مستحق البائع عند أول تعيين استلام.
 * المصروف أصلاً لا يُجمّد وهمياً بل يُسجَّل معرّضاً للخطر. التجميد
 * يبقى عبر الرفض/التعذر/إعادة التعيين والاستلام والتسليم والفحص،
 * ويستهلكه الاسترداد المعتمد أو يُفك عند الإكمال/الإلغاء.
 */
export async function freezeReturnPayable(
  tx: Tx,
  input: {
    returnId: string; orderId: string; sellerId: string;
    itemsTotalYer: number; actor: Actor; reason: string;
    now: Date; orderNumber: string;
  },
): Promise<{ frozenYer: number; paidAtRiskYer: number; payableId: string | null }> {
  const payable = await lockPayableForOrderSeller(tx, input.orderId, input.sellerId);
  if (!payable) return { frozenYer: 0, paidAtRiskYer: 0, payableId: null };
  const targetNetYer = payable.gross_yer > 0
    ? Math.min(
        payable.net_yer,
        Math.floor((input.itemsTotalYer * payable.net_yer) / payable.gross_yer),
      )
    : Math.min(payable.net_yer, input.itemsTotalYer);
  const frozen = await freezePayableAmount(tx, {
    payable, targetNetYer, actor: input.actor, reason: input.reason,
    now: input.now, orderNumber: input.orderNumber, returnId: input.returnId,
  });
  await tx.returnRequest.update({
    where: { id: input.returnId },
    data: {
      payableId: payable.id,
      frozenYer: { increment: frozen.frozenYer },
      paidAtRiskYer: { increment: frozen.paidAtRiskYer },
      updatedAt: input.now,
    },
  });
  return { ...frozen, payableId: payable.id };
}

/** فك ما تبقى من تجميد إرجاع عند إكماله/إلغائه بلا استرداد نشط. */
export async function unfreezeReturnPayable(
  tx: Tx,
  input: {
    returnId: string; actor: Actor; reason: string;
    now: Date; orderNumber: string;
  },
): Promise<number> {
  const ret = await tx.returnRequest.findUnique({
    where: { id: input.returnId },
    select: { payableId: true, frozenYer: true },
  });
  if (!ret || ret.frozenYer <= 0) return 0;
  if (ret.payableId) {
    await unfreezePayableAmount(tx, {
      payableId: ret.payableId, amountYer: ret.frozenYer,
      actor: input.actor, reason: input.reason, now: input.now,
      orderNumber: input.orderNumber, returnId: input.returnId,
    });
  }
  await tx.returnRequest.update({
    where: { id: input.returnId },
    data: { frozenYer: 0, updatedAt: input.now },
  });
  return ret.frozenYer;
}

// ---------- تسوية رسم الاستلام عند الاستلام ----------

/**
 * تسوية رسم الاستلام مرة واحدة داخل معاملة الاستلام نفسها بحسب
 * المتحمل في لقطة الطلب: نقد عميل بيد السائق، أو خصم لاحق من
 * الاسترداد (لا نقد)، أو خصم مستحق بائع، أو كلفة منصة. صفر =
 * لا حركة مالية وهمية. مفاتيح دفتر فريدة تمنع التكرار عند
 * إعادة المحاولة/التزامن/إعادة التشغيل.
 */
export async function settlePickupFeeOnCollect(
  tx: Tx,
  input: {
    task: PickupRow; actor: Actor; reason: string; now: Date;
    feeCollectedYer?: number;
  },
): Promise<string> {
  const ret = input.task.returnRequest;
  const amount = ret.pickupFeeAmountYer;
  if (amount <= 0 || ret.pickupFeeSettlementStatus === 'no_fee') {
    await tx.returnRequest.update({
      where: { id: ret.id },
      data: {
        pickupFeeSettlementStatus: 'no_fee',
        pickupFeeSettlementMethod: 'no_fee',
        pickupFeeRemainingYer: 0, updatedAt: input.now,
      },
    });
    return 'no_fee';
  }
  if (!['pending', 'deduction_pending'].includes(ret.pickupFeeSettlementStatus)) {
    throw conflict('PICKUP_FEE_ALREADY_SETTLED',
      'رسم الاستلام مسوّى أصلاً فلا تحصيل أو خصم ثانٍ',
      'Pickup fee is already settled; no second collection or deduction');
  }
  const bearer = ret.pickupFeeBearer ?? 'customer';
  const method = ret.pickupFeeSettlementMethod
    ?? (bearer === 'customer' ? 'cash_at_pickup'
      : bearer === 'seller' ? 'seller_payable' : 'platform_cost');
  let status: string;
  if (bearer === 'customer' && method === 'deduct_from_refund') {
    if ((input.feeCollectedYer ?? 0) !== 0) {
      throw conflict('PICKUP_FEE_DEDUCTION_NOT_CASH',
        'رسم الاستلام سيُخصم من الاسترداد فلا يُحصَّل نقداً أيضاً',
        'Pickup fee will be deducted from the refund; do not also collect cash');
    }
    status = 'deduction_pending';
    await tx.returnRequest.update({
      where: { id: ret.id },
      data: {
        pickupFeeSettlementStatus: status,
        pickupFeeRemainingYer: amount, updatedAt: input.now,
      },
    });
    return status;
  }
  if (bearer === 'customer') {
    if (input.feeCollectedYer !== amount) {
      throw conflict('PICKUP_FEE_CASH_REQUIRED',
        `رسم الاستلام على العميل نقداً ${amount} ريال عند الاستلام`,
        `Customer pickup fee of ${amount} YER must be collected in cash at pickup`);
    }
    await tx.financialLedgerEntry.create({
      data: {
        id: randomUUID(),
        entryType: 'return_pickup_fee_cash_collected',
        partyType: 'driver', partyId: input.task.driverUserId,
        driverUserId: input.task.driverUserId,
        customerId: ret.customerId, sellerId: ret.sellerId,
        orderId: ret.orderId, returnId: ret.id,
        returnPickupTaskId: input.task.id,
        amountYer: amount, currency: 'YER',
        idempotencyKey: `financial:return-pickup-fee-cash:${ret.id}`,
        metadata: {
          reason: input.reason, orderNumber: ret.order.orderNumber,
          bearer, method,
        },
        createdAt: input.now,
      },
    });
    status = 'cash_collected_by_driver';
    await tx.returnRequest.update({
      where: { id: ret.id },
      data: {
        pickupFeeSettlementStatus: status,
        pickupFeeCollectedYer: amount, pickupFeeRemainingYer: 0,
        pickupFeeDriverUserId: input.task.driverUserId,
        pickupFeeSettledAt: input.now, updatedAt: input.now,
      },
    });
    return status;
  }
  if ((input.feeCollectedYer ?? 0) !== 0) {
    throw conflict('PICKUP_FEE_NOT_CUSTOMER_CASH',
      'رسم الاستلام ليس على العميل فلا تحصيل نقدي منه',
      'Pickup fee is not borne by the customer; do not collect cash from them');
  }
  if (bearer === 'seller') {
    const payable = await tx.sellerPayable.findUnique({
      where: { orderId_sellerId: { orderId: ret.orderId, sellerId: ret.sellerId } },
      select: { id: true },
    });
    if (!payable) {
      throw conflict('SELLER_PAYABLE_NOT_FOUND',
        'لا مستحق بائع لهذا الطلب لخصم رسم الاستلام منه',
        'No seller payable exists to charge the pickup fee against');
    }
    await applySellerDeliveryFeeCharge(tx, {
      payableId: payable.id, amountYer: amount, actor: input.actor,
      reason: input.reason, now: input.now,
      orderNumber: ret.order.orderNumber,
      returnId: ret.id, returnPickupTaskId: input.task.id,
      entryType: 'return_pickup_fee_seller_charge',
      idempotencyKey: `financial:return-pickup-fee-seller:${ret.id}`,
    });
    status = 'charged_to_seller';
  } else {
    await tx.financialLedgerEntry.create({
      data: {
        id: randomUUID(),
        entryType: 'return_pickup_fee_platform_cost',
        partyType: 'platform', partyId: 'platform',
        customerId: ret.customerId, sellerId: ret.sellerId,
        orderId: ret.orderId, returnId: ret.id,
        returnPickupTaskId: input.task.id,
        amountYer: -amount, currency: 'YER',
        idempotencyKey: `financial:return-pickup-fee-platform:${ret.id}`,
        metadata: {
          reason: input.reason, orderNumber: ret.order.orderNumber,
          bearer, method,
        },
        createdAt: input.now,
      },
    });
    status = 'platform_cost';
  }
  await tx.returnRequest.update({
    where: { id: ret.id },
    data: {
      pickupFeeSettlementStatus: status,
      pickupFeeRemainingYer: 0, pickupFeeSettledAt: input.now,
      updatedAt: input.now,
    },
  });
  return status;
}

// ---------- إشعارات وتدقيق مهمة ----------

export async function notifyPickup(
  tx: Tx,
  input: {
    taskId: string; returnId: string; orderId: string; orderNumber: string;
    type: string; titleAr: string; titleEn: string;
    customerId?: string; sellerId?: string; driverUserId?: string;
    includeAdmins?: boolean; dedupeSuffix: string; now: Date;
  },
): Promise<void> {
  const recipients = await caseRecipients(tx, {
    customerId: input.customerId, sellerId: input.sellerId,
    includeAdmins: input.includeAdmins,
  });
  if (input.driverUserId) recipients.set(input.driverUserId, 'driver');
  await enqueueAfterSalesNotifications(tx, {
    aggregateType: 'return_pickup', aggregateId: input.taskId,
    type: input.type, titleAr: input.titleAr, titleEn: input.titleEn,
    recipients, orderId: input.orderId, orderNumber: input.orderNumber,
    dedupeSuffix: input.dedupeSuffix, now: input.now,
  });
}

export async function auditPickup(
  tx: Tx,
  input: {
    taskId: string; action: string; actor: Actor;
    fromStatus?: string | null; toStatus?: string | null;
    reason?: string; idempotencyKey?: string;
    metadata?: Record<string, unknown>; now: Date;
  },
): Promise<void> {
  await auditAfterSales(tx, {
    entityType: 'return_pickup', entityId: input.taskId,
    action: input.action, actor: input.actor,
    fromStatus: input.fromStatus, toStatus: input.toStatus,
    reason: input.reason, idempotencyKey: input.idempotencyKey,
    metadata: input.metadata, now: input.now,
  });
}
