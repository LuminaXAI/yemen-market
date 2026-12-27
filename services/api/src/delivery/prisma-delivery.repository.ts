import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import {
  categoryOfType, decideDelivery, isSafeLinkPath, linkForNotification,
  priorityOfType, sanitizeOutboxError,
} from '../notifications/notification-shared';
import {
  mapPrismaOrder,
  prismaOrderInclude,
} from '../orders/prisma-orders.repository';
import { Order } from '../orders/orders.types';
import { earnLoyaltyForOrder } from '../loyalty/loyalty-ledger';
import { captureWalletForOrder } from '../wallet/wallet-ledger';
import { earnReferralForOrder } from '../referrals/referral-ledger';
import {
  activatePayablesOnFullCollection,
  recognizeSellerPayables,
} from '../seller-finance/seller-finance-ledger';
import {
  buildSellerFinancialEntries,
  DeliveryCommitInput,
  DeliveryCommitResult,
  DeliveryRepository,
  NotificationDraft,
  OutboxProcessInput,
  OutboxProcessResult,
} from './delivery.repository';
import {
  CodCollection,
  CodOutcome,
  CodSettlement,
  CodSettlementStatus,
  CommissionRule,
  FinancialLedgerEntry,
  NotificationEvent,
  OutboxEvent,
  Shipment,
  ShipmentStatus,
} from './delivery.types';

/**
 * DB-6: التوصيل وCOD والإشعارات في PostgreSQL بمعاملة واحدة لكل عملية.
 *
 * حزمة الالتزام من الخدمة (شحنة + تدقيق + دفتر تحصيل/تسوية + مزامنة
 * طلب + إشعارات) تُنفَّذ هنا في معاملة قاعدة واحدة: قفل عميل استشاري
 * بنفس مفتاح مستودع الطلبات، ثم قفل صف الطلب فالشحنة، وإعادة تحقق
 * من جاهزية الطلب ودور السائق والشحنة النشطة الواحدة ومبالغ COD
 * وحالة مزامنة الطلب على الصفوف المقفلة. فشل أي جزء (بما فيه حقن
 * فشل أو قطع اتصال منتصف المعاملة في الاختبارات) يرجع بالكل.
 *
 * الإشعارات أحداث Transactional Outbox في المعاملة نفسها، وعامل
 * المعالجة ينشئ الإشعار بمفتاح منع تكرار ويعلّم الحدث معالَجاً ذرياً.
 * التحصيل/التسوية بمفاتيح عدم تكرار اختيارية ودفتر مالي وعمولة
 * قابلة للضبط يثبتان في المعاملة نفسها.
 * رمز تسليم العميل: بصمة HMAC للتحقق ونص مشفّر AES-256-GCM بمفتاح
 * مشتق من سرّ خارج القاعدة (DELIVERY_OTP_ENCRYPTION_KEY أو
 * DELIVERY_OTP_SECRET) لعرضه لصاحب الطلب وحده — لا نص صريح في
 * القاعدة أو السجلات. لا شركة توصيل حقيقية ولا FCM/SMS هنا.
 */

type Tx = Prisma.TransactionClient;

const shipmentInclude = {
  auditLogs: { orderBy: { seq: 'asc' } },
  contactAttempts: {
    orderBy: { seq: 'desc' }, take: 1,
    select: { outcome: true, createdAt: true },
  },
  _count: { select: { contactAttempts: true } },
} satisfies Prisma.ShipmentInclude;

type ShipmentRow = Prisma.ShipmentGetPayload<{
  include: typeof shipmentInclude;
}>;

const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };

class CommitRollback extends Error {
  constructor(readonly result: DeliveryCommitResult) {
    super(result.kind);
  }
}

function deliveryOtpKey(): Buffer {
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
  return createHash('sha256')
    .update(`yemen-market:delivery-otp-encryption:${secret}`)
    .digest();
}

function encryptDeliveryOtp(shipmentId: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deliveryOtpKey(), iv);
  cipher.setAAD(Buffer.from(`shipment:${shipmentId}`));
  const encrypted = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    'v1',
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

function decryptDeliveryOtp(shipmentId: string, ciphertext: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid delivery OTP ciphertext format');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deliveryOtpKey(),
    Buffer.from(parts[1], 'base64url'),
  );
  decipher.setAAD(Buffer.from(`shipment:${shipmentId}`));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

function toShipment(row: ShipmentRow): Shipment {
  return {
    id: row.id,
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    providerCode: row.providerCode,
    ...(row.providerRef ? { providerRef: row.providerRef } : {}),
    isDemoProvider: row.isDemoProvider,
    driverUserId: row.driverUserId,
    assignmentStatus: row.assignmentStatus as Shipment['assignmentStatus'],
    ...(row.assignmentNote ? { assignmentNote: row.assignmentNote } : {}),
    ...(row.rejectionReason ? { rejectionReason: row.rejectionReason } : {}),
    status: row.status as ShipmentStatus,
    statusTimestamps: (row.statusTimestamps ?? {}) as Shipment['statusTimestamps'],
    ...(row.failureReason ? { failureReason: row.failureReason } : {}),
    ...(row.proofPhotoKey ? { proofPhotoKey: row.proofPhotoKey } : {}),
    ...(row.signatureKey ? { signatureKey: row.signatureKey } : {}),
    ...(row.proofIsDemo !== null ? { proofIsDemo: row.proofIsDemo } : {}),
    ...(row.deliveryProofMethod
      ? {
          deliveryProofMethod: row.deliveryProofMethod as
            | 'otp'
            | 'admin_confirmation',
        }
      : {}),
    ...(row.deliveryProofNote
      ? { deliveryProofNote: row.deliveryProofNote }
      : {}),
    deliveryOtpHash: row.deliveryOtpHash,
    deliveryOtpPlainForCustomer: decryptDeliveryOtp(
      row.id,
      row.deliveryOtpCiphertext,
    ),
    deliveryOtpAttempts: row.deliveryOtpAttempts,
    deliveryOtpMaxAttempts: row.deliveryOtpMaxAttempts,
    ...(row.deliveryOtpVerifiedAt
      ? { deliveryOtpVerifiedAt: row.deliveryOtpVerifiedAt.toISOString() }
      : {}),
    codDueYer: row.codDueYer,
    codCollectedYer: row.codCollectedYer,
    codSettledYer: row.codSettledYer,
    codSettlementStatus: row.codSettlementStatus as CodSettlementStatus,
    ...(row.codShortfallReason
      ? { codShortfallReason: row.codShortfallReason }
      : {}),
    ...(row.parcelReceivedAt
      ? {
          parcelReceivedAt: row.parcelReceivedAt.toISOString(),
          parcelReceivedCount: row.parcelReceivedCount ?? undefined,
          parcelExpectedCount: row.parcelExpectedCount ?? undefined,
        }
      : {}),
    arrivalEtaMinutes: row.arrivalEtaMinutes ?? null,
    arrivalEtaUpdatedAt: row.arrivalEtaUpdatedAt?.toISOString() ?? null,
    arrivalEtaCount: row.arrivalEtaCount,
    driverRating: row.driverRating ?? null,
    driverRatingTags: row.driverRatingTags
      ? row.driverRatingTags.split(',').filter(Boolean) : [],
    driverRatingAt: row.driverRatingAt?.toISOString() ?? null,
    driverRatingCount: row.driverRatingCount,
    contactAttemptCount: row._count.contactAttempts,
    ...(row.contactAttempts[0]
      ? {
          lastContactOutcome: row.contactAttempts[0].outcome,
          lastContactAttemptAt:
            row.contactAttempts[0].createdAt.toISOString(),
        }
      : {}),
    currency: 'YER',
    version: row.version,
    auditLog: row.auditLogs.map((entry) => ({
      action: entry.action,
      ...(entry.actorUserId ? { actorUserId: entry.actorUserId } : {}),
      ...(entry.actorRole ? { actorRole: entry.actorRole } : {}),
      fromStatus: entry.fromStatus as ShipmentStatus | null,
      toStatus: entry.toStatus as ShipmentStatus,
      ...(entry.reason ? { reason: entry.reason } : {}),
      at: entry.at.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function shipmentData(shipment: Shipment, version: number) {
  return {
    orderId: shipment.orderId,
    orderNumber: shipment.orderNumber,
    providerCode: shipment.providerCode,
    providerRef: shipment.providerRef ?? null,
    isDemoProvider: shipment.isDemoProvider,
    driverUserId: shipment.driverUserId,
    assignmentStatus: shipment.assignmentStatus,
    assignmentNote: shipment.assignmentNote ?? null,
    rejectionReason: shipment.rejectionReason ?? null,
    status: shipment.status,
    statusTimestamps: shipment.statusTimestamps as Prisma.InputJsonValue,
    failureReason: shipment.failureReason ?? null,
    proofPhotoKey: shipment.proofPhotoKey ?? null,
    signatureKey: shipment.signatureKey ?? null,
    proofIsDemo: shipment.proofIsDemo ?? null,
    deliveryProofMethod: shipment.deliveryProofMethod ?? null,
    deliveryProofNote: shipment.deliveryProofNote ?? null,
    deliveryOtpHash: shipment.deliveryOtpHash,
    deliveryOtpCiphertext: encryptDeliveryOtp(
      shipment.id,
      shipment.deliveryOtpPlainForCustomer,
    ),
    deliveryOtpAttempts: shipment.deliveryOtpAttempts,
    deliveryOtpMaxAttempts: shipment.deliveryOtpMaxAttempts,
    deliveryOtpVerifiedAt: shipment.deliveryOtpVerifiedAt
      ? new Date(shipment.deliveryOtpVerifiedAt)
      : null,
    codDueYer: shipment.codDueYer,
    codCollectedYer: shipment.codCollectedYer,
    codSettledYer: shipment.codSettledYer,
    codSettlementStatus: shipment.codSettlementStatus,
    codShortfallReason: shipment.codShortfallReason ?? null,
    currency: 'YER',
    version,
    createdAt: new Date(shipment.createdAt),
    updatedAt: new Date(shipment.updatedAt),
  };
}

@Injectable()
export class PrismaDeliveryRepository implements DeliveryRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- قراءة ----------

  private async readShipment(
    client: Tx | PrismaService,
    id: string,
  ): Promise<Shipment | undefined> {
    const row = await client.shipment.findUnique({
      where: { id },
      include: shipmentInclude,
    });
    return row ? toShipment(row) : undefined;
  }

  async findShipmentById(id: string): Promise<Shipment | undefined> {
    return this.readShipment(this.prisma, id);
  }

  async findShipmentsByOrderId(orderId: string): Promise<Shipment[]> {
    const rows = await this.prisma.shipment.findMany({
      where: { orderId },
      include: shipmentInclude,
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    });
    return rows.map(toShipment);
  }

  async findShipmentsByDriver(driverUserId: string): Promise<Shipment[]> {
    const rows = await this.prisma.shipment.findMany({
      where: { driverUserId },
      include: shipmentInclude,
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
    });
    return rows.map(toShipment);
  }

  async listShipments(): Promise<Shipment[]> {
    const rows = await this.prisma.shipment.findMany({
      include: shipmentInclude,
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
    });
    return rows.map(toShipment);
  }

  async listCollections(): Promise<CodCollection[]> {
    const rows = await this.prisma.codCollection.findMany({
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      shipmentId: row.shipmentId,
      orderId: row.orderId,
      driverUserId: row.driverUserId,
      outcome: row.outcome as CodOutcome,
      amountYer: row.amountYer,
      currency: 'YER',
      ...(row.reason ? { reason: row.reason } : {}),
      recordedByUserId: row.recordedByUserId,
      recordedByRole: row.recordedByRole,
      ...(row.idempotencyKey ? { idempotencyKey: row.idempotencyKey } : {}),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async listSettlements(): Promise<CodSettlement[]> {
    const rows = await this.prisma.codSettlement.findMany({
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      shipmentId: row.shipmentId,
      orderId: row.orderId,
      driverUserId: row.driverUserId,
      amountYer: row.amountYer,
      currency: 'YER',
      ...(row.note ? { note: row.note } : {}),
      recordedByUserId: row.recordedByUserId,
      recordedByRole: row.recordedByRole,
      ...(row.idempotencyKey ? { idempotencyKey: row.idempotencyKey } : {}),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async findCollectionByIdempotencyKey(
    key: string,
  ): Promise<CodCollection | undefined> {
    const row = await this.prisma.codCollection.findUnique({
      where: { idempotencyKey: key },
    });
    if (!row) return undefined;
    return {
      id: row.id,
      shipmentId: row.shipmentId,
      orderId: row.orderId,
      driverUserId: row.driverUserId,
      outcome: row.outcome as CodOutcome,
      amountYer: row.amountYer,
      currency: 'YER',
      ...(row.reason ? { reason: row.reason } : {}),
      recordedByUserId: row.recordedByUserId,
      recordedByRole: row.recordedByRole,
      idempotencyKey: key,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async findSettlementByIdempotencyKey(
    key: string,
  ): Promise<CodSettlement | undefined> {
    const row = await this.prisma.codSettlement.findUnique({
      where: { idempotencyKey: key },
    });
    if (!row) return undefined;
    return {
      id: row.id,
      shipmentId: row.shipmentId,
      orderId: row.orderId,
      driverUserId: row.driverUserId,
      amountYer: row.amountYer,
      currency: 'YER',
      ...(row.note ? { note: row.note } : {}),
      recordedByUserId: row.recordedByUserId,
      recordedByRole: row.recordedByRole,
      idempotencyKey: key,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listFinancialLedger(): Promise<FinancialLedgerEntry[]> {
    const rows = await this.prisma.financialLedgerEntry.findMany({
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      entryType: row.entryType as FinancialLedgerEntry['entryType'],
      partyType: row.partyType as FinancialLedgerEntry['partyType'],
      partyId: row.partyId,
      ...(row.sellerId ? { sellerId: row.sellerId } : {}),
      ...(row.driverUserId ? { driverUserId: row.driverUserId } : {}),
      ...(row.customerId ? { customerId: row.customerId } : {}),
      ...(row.orderId ? { orderId: row.orderId } : {}),
      ...(row.shipmentId ? { shipmentId: row.shipmentId } : {}),
      ...(row.collectionId ? { collectionId: row.collectionId } : {}),
      ...(row.paymentId ? { paymentId: row.paymentId } : {}),
      ...(row.settlementId ? { settlementId: row.settlementId } : {}),
      ...(row.sellerPayableId ? { sellerPayableId: row.sellerPayableId } : {}),
      ...(row.sellerSettlementId
        ? { sellerSettlementId: row.sellerSettlementId }
        : {}),
      ...(row.reversalOfId ? { reversalOfId: row.reversalOfId } : {}),
      amountYer: row.amountYer,
      currency: 'YER',
      idempotencyKey: row.idempotencyKey,
      metadata: (row.metadata ?? {}) as Record<string, unknown>,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async listOutboxEvents(): Promise<OutboxEvent[]> {
    const rows = await this.prisma.outboxEvent.findMany({
      orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      eventType: row.eventType,
      recipientUserId: row.recipientUserId,
      recipientRole: row.recipientRole,
      ...(row.orderId ? { orderId: row.orderId } : {}),
      ...(row.shipmentId ? { shipmentId: row.shipmentId } : {}),
      dedupeKey: row.dedupeKey,
      status: row.status as OutboxEvent['status'],
      attempts: row.attempts,
      ...(row.processedAt
        ? { processedAt: row.processedAt.toISOString() }
        : {}),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /**
   * معالج Outbox (الدفعة 24): مطالبة SKIP LOCKED وإنشاء إشعار
   * بمفتاح منع تكرار وتعليم معالَج في معاملة واحدة، مع تصنيف
   * وأولوية ورابط داخلي وتطبيق تفضيلات المستلم (كتم/هدوء/ملخص،
   * والحرج يتجاوز). فشل حدث لا يحجب غيره: يُسجَّل في معاملة
   * مستقلة بمحاولة وتراجع أسي ورسالة خطأ منقّاة، وبعد حد
   * المحاولات يصير ميتاً (dead) بتدقيق — لا حذف ولا تكرار إشعار.
   */
  async processOutbox(
    input: OutboxProcessInput,
  ): Promise<OutboxProcessResult> {
    let claimed = 0;
    let processed = 0;
    let duplicatesSkipped = 0;
    let failed = 0;
    let dead = 0;
    const maxAttempts = Math.max(
      1,
      Number(process.env.NOTIFICATION_OUTBOX_MAX_ATTEMPTS ?? 5) || 5,
    );
    const backoffBaseMs = Math.max(
      0,
      Number(process.env.NOTIFICATION_OUTBOX_BACKOFF_MS ?? 30_000) || 0,
    );
    for (let i = 0; i < input.limit; i += 1) {
      let eventId: string | null = null;
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          const leaseBefore = new Date(input.nowMs - (input.leaseMs ?? 30_000));
          const rows = await tx.$queryRaw<
            {
              id: string;
              dedupe_key: string;
              payload: Record<string, unknown>;
              attempts: number;
            }[]
          >`SELECT "id", "dedupe_key", "payload", "attempts" FROM "outbox_events"
            WHERE "available_at" <= ${new Date(input.nowMs)}
              AND ("status" = 'pending'
                OR ("status" = 'processing' AND "locked_at" <= ${leaseBefore}))
            ORDER BY "seq" ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED`;
          if (rows.length === 0) return null;
          const event = rows[0];
          eventId = event.id;
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: 'processing',
              attempts: { increment: 1 },
              lockedAt: new Date(input.nowMs),
              lockedBy: input.workerId,
              updatedAt: new Date(input.nowMs),
            },
          });
          await input.testHooks?.afterClaim?.();
          const payload = event.payload as {
            id?: unknown; userId?: unknown; role?: unknown;
            type?: unknown; titleAr?: unknown; titleEn?: unknown;
            bodyAr?: unknown; bodyEn?: unknown;
            orderId?: unknown; orderNumber?: unknown;
            shipmentId?: unknown; createdAt?: unknown;
            templateKey?: unknown;
            linkPath?: unknown; entityType?: unknown; entityId?: unknown;
          };
          const str = (v: unknown): string | null =>
            typeof v === 'string' && v.length > 0 ? v : null;
          const id = str(payload.id);
          const userId = str(payload.userId);
          const role = str(payload.role);
          const type = str(payload.type);
          const titleAr = str(payload.titleAr);
          const titleEn = str(payload.titleEn);
          if (!id || !userId || !role || !type || !titleAr || !titleEn) {
            throw new Error('invalid_outbox_payload');
          }
          const category = categoryOfType(type);
          const priority = priorityOfType(type);
          const pref = await tx.notificationPreference.findUnique({
            where: { userId },
          });
          const decision = decideDelivery({
            category, priority, pref,
            at: new Date(input.nowMs),
          });
          const orderId = str(payload.orderId);
          const shipmentId = str(payload.shipmentId);
          const derived = linkForNotification({ orderId, shipmentId, category });
          // الدفعة 36: رابط داخلي صريح من الحمولة (مهام تشغيل /tasks)
          // يُقبل فقط إن كان آمناً بالفحص القائم، وإلا الرابط المشتق.
          const payloadLink = str(payload.linkPath);
          const link = payloadLink && isSafeLinkPath(payloadLink)
            ? {
                linkPath: payloadLink,
                entityType: str(payload.entityType)?.slice(0, 50) ?? derived.entityType,
                entityId: str(payload.entityId)?.slice(0, 200) ?? derived.entityId,
              }
            : derived;
          const createdAtRaw = str(payload.createdAt);
          const createdAt = createdAtRaw
            && !Number.isNaN(Date.parse(createdAtRaw))
            ? new Date(createdAtRaw)
            : new Date(input.nowMs);
          const inserted = await tx.notification.createMany({
            data: [
              {
                id, userId, role, type, titleAr, titleEn,
                bodyAr: str(payload.bodyAr), bodyEn: str(payload.bodyEn),
                orderId, orderNumber: str(payload.orderNumber),
                shipmentId,
                category, priority,
                linkPath: link.linkPath,
                entityType: link.entityType, entityId: link.entityId,
                templateKey: str(payload.templateKey),
                deliveryState: decision.state,
                availableAt: decision.availableAt,
                channel: 'in_app',
                fcmStatus: 'not_configured',
                dedupeKey: event.dedupe_key,
                createdAt,
              },
            ],
            skipDuplicates: true,
          });
          await input.testHooks?.beforeMarkProcessed?.();
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: 'processed',
              processedAt: new Date(input.nowMs),
              lockedAt: null,
              lockedBy: null,
              lastError: null,
              updatedAt: new Date(input.nowMs),
            },
          });
          return { duplicate: inserted.count === 0 };
        }, TX_OPTIONS);
        if (!result) break;
        claimed += 1;
        processed += 1;
        if (result.duplicate) duplicatesSkipped += 1;
      } catch (error) {
        // فشل المعاملة رجع بالمطالبة أيضاً؛ نسجّل الفشل مستقلاً
        // حتى لا يحجب الحدث السام بقية الطابور ولا يدور بلا حد.
        if (!eventId) throw error;
        claimed += 1;
        failed += 1;
        const becameDead = await this.recordOutboxFailure(
          eventId, error, input.nowMs, maxAttempts, backoffBaseMs,
        );
        if (becameDead) dead += 1;
      }
    }
    // إطلاق المحتجَز بهدوء/ملخص حان وقته (ظهور بلا إشعار جديد).
    await this.prisma.notification.updateMany({
      where: {
        deliveryState: { in: ['quiet_held', 'digest_pending'] },
        availableAt: { lte: new Date(input.nowMs) },
      },
      data: { deliveryState: 'delivered', availableAt: null },
    }).catch(() => undefined);
    return { claimed, processed, duplicatesSkipped, failed, dead };
  }

  /** يسجّل فشل حدث: محاولة وتراجع أسي أو موت بتدقيق. يعيد هل مات. */
  private async recordOutboxFailure(
    eventId: string,
    error: unknown,
    nowMs: number,
    maxAttempts: number,
    backoffBaseMs: number,
  ): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<
          { attempts: number; status: string }[]
        >`SELECT "attempts", "status" FROM "outbox_events"
          WHERE "id" = ${eventId} FOR UPDATE`;
        if (rows.length === 0 || rows[0].status === 'processed') {
          return false;
        }
        const attempts = rows[0].attempts + 1;
        const isDead = attempts >= maxAttempts;
        const backoff = Math.min(
          backoffBaseMs * 2 ** Math.min(attempts - 1, 10),
          60 * 60_000,
        );
        await tx.outboxEvent.update({
          where: { id: eventId },
          data: {
            status: isDead ? 'dead' : 'pending',
            attempts,
            availableAt: new Date(nowMs + (isDead ? 0 : backoff)),
            lockedAt: null,
            lockedBy: null,
            deadAt: isDead ? new Date(nowMs) : null,
            lastError: sanitizeOutboxError(error),
            updatedAt: new Date(nowMs),
          },
        });
        if (isDead) {
          await tx.notificationAuditLog.create({
            data: {
              id: randomUUID(),
              action: 'outbox_dead',
              actorRole: 'system',
              entityType: 'outbox_event',
              entityId: eventId,
              reason: sanitizeOutboxError(error),
              metadata: { attempts, maxAttempts },
              at: new Date(nowMs),
            },
          });
        }
        return isDead;
      }, TX_OPTIONS);
    } catch {
      // القاعدة نفسها متعطلة: الحدث يبقى pending كما كان وسيُعاد.
      return false;
    }
  }

  private toNotification(row: {
    id: string;
    userId: string;
    role: string;
    type: string;
    titleAr: string;
    titleEn: string;
    orderId: string | null;
    orderNumber: string | null;
    shipmentId: string | null;
    readAt: Date | null;
    createdAt: Date;
  }): NotificationEvent {
    return {
      id: row.id,
      userId: row.userId,
      role: row.role,
      type: row.type,
      titleAr: row.titleAr,
      titleEn: row.titleEn,
      ...(row.orderId ? { orderId: row.orderId } : {}),
      ...(row.orderNumber ? { orderNumber: row.orderNumber } : {}),
      ...(row.shipmentId ? { shipmentId: row.shipmentId } : {}),
      channel: 'in_app',
      fcmStatus: 'not_configured',
      ...(row.readAt ? { readAt: row.readAt.toISOString() } : {}),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listNotificationsForUser(
    userId: string,
  ): Promise<NotificationEvent[]> {
    const rows = await this.prisma.notification.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { seq: 'desc' }],
    });
    return rows.map((row) => this.toNotification(row));
  }

  async findNotificationById(
    id: string,
  ): Promise<NotificationEvent | undefined> {
    const row = await this.prisma.notification.findUnique({ where: { id } });
    return row ? this.toNotification(row) : undefined;
  }

  async markNotificationRead(
    userId: string,
    id: string,
    readAt: string,
  ): Promise<NotificationEvent | undefined> {
    return this.prisma.$transaction(async (tx) => {
      await tx.notification.updateMany({
        where: { id, userId, readAt: null },
        data: { readAt: new Date(readAt) },
      });
      const row = await tx.notification.findFirst({ where: { id, userId } });
      return row ? this.toNotification(row) : undefined;
    }, TX_OPTIONS);
  }

  // ---------- الالتزام الذري ----------

  private async lockCustomer(tx: Tx, customerId: string): Promise<void> {
    // نفس مفتاح مستودع الطلبات: انتقال طلب/إلغاء وتوصيل يتسلسلان.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`orders:customer:${customerId}`}))`;
  }

  async commit(input: DeliveryCommitInput): Promise<DeliveryCommitResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const orderRef = await tx.order.findUnique({
          where: { id: input.shipment.orderId },
          select: { customerId: true },
        });
        if (!orderRef) {
          throw new CommitRollback({ kind: 'order_not_found' });
        }
        await this.lockCustomer(tx, orderRef.customerId);
        const lockedOrders = await tx.$queryRaw<
          {
            id: string;
            status: string;
            total_yer: number;
            wallet_paid_yer: number;
            order_number: string;
            payment_method: string;
          }[]
        >`SELECT "id", "status", "total_yer", "wallet_paid_yer", "order_number", "payment_method"
          FROM "orders" WHERE "id" = ${input.shipment.orderId} FOR UPDATE`;
        if (lockedOrders.length === 0) {
          throw new CommitRollback({ kind: 'order_not_found' });
        }
        const lockedOrder = lockedOrders[0];

        if (input.collection?.idempotencyKey) {
          const existing = await tx.codCollection.findUnique({
            where: { idempotencyKey: input.collection.idempotencyKey },
          });
          if (existing) {
            const same =
              existing.shipmentId === input.collection.shipmentId &&
              existing.orderId === input.collection.orderId &&
              existing.driverUserId === input.collection.driverUserId &&
              existing.outcome === input.collection.outcome &&
              existing.amountYer === input.collection.amountYer &&
              (existing.reason ?? undefined) === input.collection.reason &&
              existing.recordedByUserId ===
                input.collection.recordedByUserId;
            if (!same) {
              throw new CommitRollback({ kind: 'idempotency_conflict' });
            }
            const shipment = await this.readShipment(tx, existing.shipmentId);
            const orderRow = await tx.order.findUnique({
              where: { id: existing.orderId },
              include: prismaOrderInclude,
            });
            if (!shipment || !orderRow) {
              throw new CommitRollback({ kind: 'shipment_not_found' });
            }
            return {
              kind: 'replay_collection',
              collection: {
                id: existing.id,
                shipmentId: existing.shipmentId,
                orderId: existing.orderId,
                driverUserId: existing.driverUserId,
                outcome: existing.outcome as CodOutcome,
                amountYer: existing.amountYer,
                currency: 'YER',
                ...(existing.reason ? { reason: existing.reason } : {}),
                recordedByUserId: existing.recordedByUserId,
                recordedByRole: existing.recordedByRole,
                idempotencyKey: input.collection.idempotencyKey,
                createdAt: existing.createdAt.toISOString(),
              },
              shipment,
              order: mapPrismaOrder(orderRow),
            } as DeliveryCommitResult;
          }
        }
        if (input.settlement?.idempotencyKey) {
          const existing = await tx.codSettlement.findUnique({
            where: { idempotencyKey: input.settlement.idempotencyKey },
          });
          if (existing) {
            const same =
              existing.shipmentId === input.settlement.shipmentId &&
              existing.orderId === input.settlement.orderId &&
              existing.driverUserId === input.settlement.driverUserId &&
              existing.amountYer === input.settlement.amountYer &&
              (existing.note ?? undefined) === input.settlement.note &&
              existing.recordedByUserId ===
                input.settlement.recordedByUserId;
            if (!same) {
              throw new CommitRollback({ kind: 'idempotency_conflict' });
            }
            const shipment = await this.readShipment(tx, existing.shipmentId);
            const orderRow = await tx.order.findUnique({
              where: { id: existing.orderId },
              include: prismaOrderInclude,
            });
            if (!shipment || !orderRow) {
              throw new CommitRollback({ kind: 'shipment_not_found' });
            }
            return {
              kind: 'replay_settlement',
              settlement: {
                id: existing.id,
                shipmentId: existing.shipmentId,
                orderId: existing.orderId,
                driverUserId: existing.driverUserId,
                amountYer: existing.amountYer,
                currency: 'YER',
                ...(existing.note ? { note: existing.note } : {}),
                recordedByUserId: existing.recordedByUserId,
                recordedByRole: existing.recordedByRole,
                idempotencyKey: input.settlement.idempotencyKey,
                createdAt: existing.createdAt.toISOString(),
              },
              shipment,
              order: mapPrismaOrder(orderRow),
            } as DeliveryCommitResult;
          }
        }

        if (input.expectedVersion === null) {
          // تعيين: إعادة تحقق كاملة على الصفوف المقفلة.
          if (
            lockedOrder.status !== 'confirmed' &&
            lockedOrder.status !== 'preparing'
          ) {
            throw new CommitRollback({ kind: 'order_not_ready' });
          }
          const drivers = await tx.$queryRaw<{ id: string; role: string }[]>`
            SELECT "id", "role" FROM "users"
            WHERE "id" = ${input.shipment.driverUserId} FOR UPDATE`;
          if (drivers.length === 0 || drivers[0].role !== 'driver') {
            throw new CommitRollback({ kind: 'invalid_driver' });
          }
          // الدفعة 70: «غير متاح» السارية تمنع تعييناً جديداً
          // داخل المعاملة نفسها وتحت قفل صف السائق أعلاه،
          // وهو القفل نفسه الذي يأخذه تغيير الإتاحة.
          const availability = await tx.driverAvailability.findUnique({
            where: { driverUserId: input.shipment.driverUserId },
            select: { status: true, unavailableUntil: true },
          });
          if (
            availability?.status === 'unavailable'
            && (!availability.unavailableUntil
              || availability.unavailableUntil.getTime() > Date.now())
          ) {
            throw new CommitRollback({ kind: 'driver_unavailable' });
          }
          const expectedCodDue =
            lockedOrder.payment_method === 'manual_transfer'
              ? 0
              : lockedOrder.total_yer - lockedOrder.wallet_paid_yer;
          if (
            input.shipment.codDueYer !== expectedCodDue ||
            input.shipment.orderNumber !== lockedOrder.order_number
          ) {
            throw new CommitRollback({ kind: 'money_conflict' });
          }
          if (lockedOrder.payment_method === 'manual_transfer') {
            const payments = await tx.$queryRaw<{ status: string }[]>`
              SELECT "status" FROM "order_payments"
              WHERE "order_id" = ${input.shipment.orderId} FOR UPDATE`;
            if (payments.length === 0 || payments[0].status !== 'APPROVED') {
              throw new CommitRollback({ kind: 'order_not_ready' });
            }
          }
          const active = await tx.shipment.findFirst({
            where: {
              orderId: input.shipment.orderId,
              assignmentStatus: { not: 'rejected' },
              status: { notIn: ['delivered', 'returned'] },
            },
            select: { id: true },
          });
          if (active) {
            throw new CommitRollback({ kind: 'active_shipment_exists' });
          }
        } else {
          const lockedShipments = await tx.$queryRaw<
            {
              id: string;
              order_id: string;
              version: number;
              cod_due_yer: number;
              cod_collected_yer: number;
              cod_settled_yer: number;
            }[]
          >`SELECT "id", "order_id", "version", "cod_due_yer",
              "cod_collected_yer", "cod_settled_yer"
            FROM "shipments" WHERE "id" = ${input.shipment.id} FOR UPDATE`;
          if (lockedShipments.length === 0) {
            throw new CommitRollback({ kind: 'shipment_not_found' });
          }
          const current = lockedShipments[0];
          if (current.version !== input.expectedVersion) {
            throw new CommitRollback({ kind: 'version_conflict' });
          }
          if (current.order_id !== input.shipment.orderId) {
            throw new CommitRollback({ kind: 'money_conflict' });
          }
          if (input.collection) {
            const duplicate = await tx.codCollection.findUnique({
              where: { id: input.collection.id },
              select: { id: true },
            });
            if (
              duplicate ||
              input.collection.shipmentId !== input.shipment.id ||
              input.collection.orderId !== input.shipment.orderId ||
              input.collection.driverUserId !== input.shipment.driverUserId ||
              input.shipment.codCollectedYer !==
                current.cod_collected_yer + input.collection.amountYer ||
              input.shipment.codCollectedYer > current.cod_due_yer
            ) {
              throw new CommitRollback({ kind: 'money_conflict' });
            }
          }
          if (input.settlement) {
            const duplicate = await tx.codSettlement.findUnique({
              where: { id: input.settlement.id },
              select: { id: true },
            });
            if (
              duplicate ||
              input.settlement.shipmentId !== input.shipment.id ||
              input.settlement.orderId !== input.shipment.orderId ||
              input.settlement.driverUserId !== input.shipment.driverUserId ||
              input.shipment.codSettledYer !==
                current.cod_settled_yer + input.settlement.amountYer ||
              input.shipment.codSettledYer > current.cod_collected_yer
            ) {
              throw new CommitRollback({ kind: 'money_conflict' });
            }
          }
        }

        if (input.orderSync) {
          if (
            lockedOrder.status !== input.orderSync.nextStatus &&
            !input.orderSync.allowedFrom.includes(
              lockedOrder.status as Order['status'],
            )
          ) {
            throw new CommitRollback({
              kind: 'order_sync_conflict',
              currentStatus: lockedOrder.status as Order['status'],
            });
          }
        }

        const nextVersion =
          input.expectedVersion === null ? 0 : input.expectedVersion + 1;
        if (input.expectedVersion === null) {
          await tx.shipment.create({
            data: {
              id: input.shipment.id,
              ...shipmentData(input.shipment, nextVersion),
            },
          });
        } else {
          await tx.shipment.update({
            where: { id: input.shipment.id },
            data: shipmentData(input.shipment, nextVersion),
          });
        }
        if (input.auditEntries.length > 0) {
          await tx.shipmentAuditLog.createMany({
            data: input.auditEntries.map((entry) => ({
              id: randomUUID(),
              shipmentId: input.shipment.id,
              action: entry.action,
              actorUserId: entry.actorUserId ?? null,
              actorRole: entry.actorRole ?? null,
              fromStatus: entry.fromStatus,
              toStatus: entry.toStatus,
              reason: entry.reason ?? null,
              at: new Date(entry.at),
            })),
          });
        }
        await input.testHooks?.afterShipmentWritten?.();

        if (input.collection) {
          await tx.codCollection.create({
            data: {
              id: input.collection.id,
              shipmentId: input.collection.shipmentId,
              orderId: input.collection.orderId,
              driverUserId: input.collection.driverUserId,
              outcome: input.collection.outcome,
              amountYer: input.collection.amountYer,
              currency: 'YER',
              reason: input.collection.reason ?? null,
              recordedByUserId: input.collection.recordedByUserId,
              recordedByRole: input.collection.recordedByRole,
              idempotencyKey: input.collection.idempotencyKey ?? null,
              createdAt: new Date(input.collection.createdAt),
            },
          });
        }
        if (input.settlement) {
          await tx.codSettlement.create({
            data: {
              id: input.settlement.id,
              shipmentId: input.settlement.shipmentId,
              orderId: input.settlement.orderId,
              driverUserId: input.settlement.driverUserId,
              amountYer: input.settlement.amountYer,
              currency: 'YER',
              note: input.settlement.note ?? null,
              recordedByUserId: input.settlement.recordedByUserId,
              recordedByRole: input.settlement.recordedByRole,
              idempotencyKey: input.settlement.idempotencyKey ?? null,
              createdAt: new Date(input.settlement.createdAt),
            },
          });
        }
        const financialEntries: FinancialLedgerEntry[] = [];
        if (input.collection && input.collection.amountYer > 0) {
          financialEntries.push({
            id: randomUUID(),
            entryType: 'cod_collection',
            partyType: 'driver',
            partyId: input.collection.driverUserId,
            driverUserId: input.collection.driverUserId,
            customerId: orderRef.customerId,
            orderId: input.collection.orderId,
            shipmentId: input.collection.shipmentId,
            collectionId: input.collection.id,
            amountYer: input.collection.amountYer,
            currency: 'YER',
            idempotencyKey: `financial:collection:${input.collection.id}`,
            metadata: { outcome: input.collection.outcome },
            createdAt: input.collection.createdAt,
          });
        }
        if (input.settlement) {
          financialEntries.push({
            id: randomUUID(),
            entryType: 'cod_settlement',
            partyType: 'driver',
            partyId: input.settlement.driverUserId,
            driverUserId: input.settlement.driverUserId,
            customerId: orderRef.customerId,
            orderId: input.settlement.orderId,
            shipmentId: input.settlement.shipmentId,
            settlementId: input.settlement.id,
            amountYer: -input.settlement.amountYer,
            currency: 'YER',
            idempotencyKey: `financial:settlement:${input.settlement.id}`,
            metadata: {},
            createdAt: input.settlement.createdAt,
          });
        }
        let deferredSellerReversals: Record<string, unknown>[] = [];
        if (input.recognizeSellerFinancials) {
          const orderRow = await tx.order.findUnique({
            where: { id: input.shipment.orderId },
            include: prismaOrderInclude,
          });
          if (!orderRow) {
            throw new CommitRollback({ kind: 'order_not_found' });
          }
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
            ...(row.assumptionNote
              ? { assumptionNote: row.assumptionNote }
              : {}),
          }));
          financialEntries.push(
            ...buildSellerFinancialEntries(
              mapPrismaOrder(orderRow),
              input.shipment,
              rules,
              input.shipment.updatedAt,
            ).filter(
              (entry) =>
                entry.amountYer !== 0 ||
                entry.entryType === 'platform_commission',
            ),
          );
        }
        if (input.recognizeSellerFinancials) {
          const orderRow = await tx.order.findUnique({
            where: { id: input.shipment.orderId },
            include: prismaOrderInclude,
          });
          if (orderRow) {
            deferredSellerReversals = await recognizeSellerPayables(tx, {
              order: mapPrismaOrder(orderRow),
              shipmentId: input.shipment.id,
              entries: financialEntries,
              codCollectedYer: input.shipment.codCollectedYer,
              codDueYer: input.shipment.codDueYer,
              actor: input.orderSync
                ? {
                    userId: input.orderSync.actor.userId,
                    role: input.orderSync.actor.role,
                  }
                : { userId: input.shipment.driverUserId, role: 'driver' },
              now: new Date(input.shipment.updatedAt),
            });
          }
        }
        if (financialEntries.length > 0) {
          await tx.financialLedgerEntry.createMany({
            data: financialEntries.map((entry) => ({
              id: entry.id,
              entryType: entry.entryType,
              partyType: entry.partyType,
              partyId: entry.partyId,
              sellerId: entry.sellerId ?? null,
              driverUserId: entry.driverUserId ?? null,
              customerId: entry.customerId ?? null,
              orderId: entry.orderId ?? null,
              shipmentId: entry.shipmentId ?? null,
              collectionId: entry.collectionId ?? null,
              settlementId: entry.settlementId ?? null,
              sellerPayableId: entry.sellerPayableId ?? null,
              sellerSettlementId: entry.sellerSettlementId ?? null,
              reversalOfId: entry.reversalOfId ?? null,
              amountYer: entry.amountYer,
              currency: 'YER',
              idempotencyKey: entry.idempotencyKey,
              metadata: entry.metadata as Prisma.InputJsonValue,
              createdAt: new Date(entry.createdAt),
            })),
            skipDuplicates: true,
          });
        }
        if (deferredSellerReversals.length > 0) {
          await tx.financialLedgerEntry.createMany({
            data: deferredSellerReversals as never[],
            skipDuplicates: true,
          });
        }
        if (input.extraFinancialEntries?.length) {
          await tx.financialLedgerEntry.createMany({
            data: input.extraFinancialEntries.map((entry) => ({
              id: entry.id,
              entryType: entry.entryType,
              partyType: entry.partyType,
              partyId: entry.partyId,
              sellerId: entry.sellerId ?? null,
              driverUserId: entry.driverUserId ?? null,
              customerId: entry.customerId ?? null,
              orderId: entry.orderId ?? null,
              shipmentId: entry.shipmentId ?? null,
              collectionId: entry.collectionId ?? null,
              settlementId: entry.settlementId ?? null,
              sellerPayableId: entry.sellerPayableId ?? null,
              sellerSettlementId: entry.sellerSettlementId ?? null,
              reversalOfId: entry.reversalOfId ?? null,
              amountYer: entry.amountYer,
              currency: 'YER',
              idempotencyKey: entry.idempotencyKey,
              metadata: entry.metadata as never,
              createdAt: new Date(entry.createdAt),
            })),
            skipDuplicates: true,
          });
        }
        await input.testHooks?.afterLedgerWritten?.();
        if (input.collection) {
          await activatePayablesOnFullCollection(tx, {
            orderId: input.shipment.orderId,
            orderNumber: input.shipment.orderNumber,
            codCollectedYer: input.shipment.codCollectedYer,
            codDueYer: input.shipment.codDueYer,
            actor: {
              userId: input.collection.recordedByUserId,
              role: input.collection.recordedByRole,
            },
            now: new Date(input.collection.createdAt),
          });
        }

        if (
          input.orderSync &&
          lockedOrder.status !== input.orderSync.nextStatus
        ) {
          await tx.order.update({
            where: { id: input.orderSync.orderId },
            data: {
              status: input.orderSync.nextStatus,
              updatedAt: new Date(input.orderSync.at),
            },
          });
          await tx.orderAuditLog.create({
            data: {
              id: randomUUID(),
              orderId: input.orderSync.orderId,
              action: 'status_changed',
              actorUserId: input.orderSync.actor.userId,
              actorRole: input.orderSync.actor.role,
              fromStatus: lockedOrder.status,
              toStatus: input.orderSync.nextStatus,
              at: new Date(input.orderSync.at),
            },
          });
        }
        // كسب نقاط الولاء داخل معاملة التسليم/التحصيل نفسها
        // (الدفعة 39): تحويل معتمد كاملاً، وCOD تناسبي مع المحصّل
        // فعلياً والباقي عند اكتمال التحصيل، بهدف تراكمي لا يتكرر.
        // التقاط حجز المحفظة داخل معاملة التسليم نفسها قبل كسب
        // الولاء/الإحالة (الدفعة 46): release ثم debit مرة واحدة.
        if (input.recognizeSellerFinancials) {
          await captureWalletForOrder(tx, {
            orderId: input.shipment.orderId,
            actorUserId: input.orderSync?.actor.userId ?? null,
            actorRole: input.orderSync?.actor.role ?? null,
            now: new Date(input.shipment.updatedAt),
          });
        }
        if (input.recognizeSellerFinancials || input.collection) {
          await earnLoyaltyForOrder(tx, {
            orderId: input.shipment.orderId,
            now: new Date(input.shipment.updatedAt),
            actorUserId: input.orderSync?.actor.userId
              ?? input.collection?.recordedByUserId ?? null,
            actorRole: input.orderSync?.actor.role
              ?? input.collection?.recordedByRole ?? null,
          });
          // استحقاق إحالة داخل معاملة التسليم/التحصيل نفسها
          // (الدفعة 45): مسلّم وCOD محصّل كاملاً أو تحويل معتمد
          // وحد أدنى معلن، مرة واحدة بلا ازدواج عند التزامن.
          await earnReferralForOrder(tx, {
            orderId: input.shipment.orderId,
            now: new Date(input.shipment.updatedAt),
            actorUserId: input.orderSync?.actor.userId
              ?? input.collection?.recordedByUserId ?? null,
            actorRole: input.orderSync?.actor.role
              ?? input.collection?.recordedByRole ?? null,
          });
        }
        await input.testHooks?.afterOrderSynced?.();
        await input.testHooks?.beforeNotifications?.();

        let outboxEventIds: string[] = [];
        if (input.notifications.length > 0) {
          await tx.outboxEvent.createMany({
            data: input.notifications.map((draft) => ({
              id: randomUUID(),
              aggregateType: 'shipment',
              aggregateId: input.shipment.id,
              eventType: draft.type,
              recipientUserId: draft.userId,
              recipientRole: draft.role,
              orderId: draft.orderId ?? null,
              shipmentId: draft.shipmentId ?? null,
              dedupeKey: draft.dedupeKey,
              payload: draft as unknown as Prisma.InputJsonValue,
              status: 'pending',
              attempts: 0,
              availableAt: new Date(draft.createdAt),
              createdAt: new Date(draft.createdAt),
              updatedAt: new Date(draft.createdAt),
            })),
            skipDuplicates: true,
          });
          const events = await tx.outboxEvent.findMany({
            where: {
              dedupeKey: { in: input.notifications.map((n) => n.dedupeKey) },
            },
            select: { id: true },
            orderBy: { seq: 'asc' },
          });
          outboxEventIds = events.map((e) => e.id);
        }

        const shipment = await this.readShipment(tx, input.shipment.id);
        const orderRow = await tx.order.findUnique({
          where: { id: input.shipment.orderId },
          include: prismaOrderInclude,
        });
        if (!shipment || !orderRow) {
          throw new Error('Delivery commit read-back failed');
        }
        return {
          kind: 'ok',
          outboxEventIds,
          shipment,
          order: mapPrismaOrder(orderRow),
        } as DeliveryCommitResult;
      }, TX_OPTIONS);
    } catch (error) {
      if (error instanceof CommitRollback) return error.result;
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const target = JSON.stringify(error.meta?.target ?? '');
        if (target.includes('shipments_one_active_per_order')) {
          return { kind: 'active_shipment_exists' };
        }
        if (
          target.includes('cod_collections_idempotency_key') ||
          target.includes('cod_settlements_idempotency_key')
        ) {
          return { kind: 'idempotency_conflict' };
        }
      }
      throw error;
    }
  }
}
