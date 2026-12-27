import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import {
  TX_OPTIONS, Tx, bad, conflict, enqueueAfterSalesNotifications,
  enumOf, idempotencyOf, intOf, isRecord, notFound, optionalText,
  reasonOf, rejectUnknown, requiredText,
} from '../after-sales/after-sales.shared';
import {
  AuthPrincipal, SYSTEM_SCHEDULER_ACTOR_ROLE, SYSTEM_SCHEDULER_USER_ID,
} from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import {
  DELIVERY_REPOSITORY, DeliveryRepository,
} from '../delivery/delivery.repository';
import {
  ALLOWED_IMAGE_MIME, MAX_IMAGE_BYTES, processProductImage,
} from '../product-images/image-processing';
import { StorageAdapter } from '../product-images/storage.adapter';
import { SupportSigningService } from './support-signing';

export const SUPPORT_STORAGE_ADAPTER = Symbol('SUPPORT_STORAGE_ADAPTER');

export const SUPPORT_CATEGORIES = [
  'general', 'order', 'payment', 'delivery', 'product', 'account', 'other',
] as const;
export const SUPPORT_STATUSES = [
  'OPEN', 'WAITING_CUSTOMER', 'WAITING_ADMIN', 'WAITING_SELLER',
  'RESOLVED', 'CLOSED',
] as const;
const OPEN_STATUSES = ['OPEN', 'WAITING_CUSTOMER', 'WAITING_ADMIN', 'WAITING_SELLER'];
const MAX_BODY = 2000;
const DUPLICATE_WINDOW_MS = 30_000;

export type Audience = 'customer' | 'seller' | 'admin';

const conversationInclude = {
  customer: { select: { id: true, nameAr: true, phone: true, isDemo: true } },
  order: {
    select: {
      id: true, orderNumber: true, status: true, paymentMethod: true,
      totalYer: true, currency: true, createdAt: true,
      items: {
        orderBy: { seq: 'asc' as const },
        select: {
          id: true, productId: true, sellerId: true, productNameAr: true,
          productNameEn: true, variantNameAr: true, variantNameEn: true,
          sellerNameAr: true, sellerNameEn: true, quantity: true,
          unitPriceYer: true, lineTotalYer: true,
        },
      },
    },
  },
  invitedSeller: { select: { id: true, nameAr: true, nameEn: true, status: true, isDemo: true } },
  assignedAdmin: { select: { id: true, nameAr: true, adminRole: true } },
} satisfies Prisma.SupportConversationInclude;
type ConversationRow = Prisma.SupportConversationGetPayload<{
  include: typeof conversationInclude;
}>;
type MessageRow = Prisma.SupportMessageGetPayload<{
  include: { attachments: true };
}>;

/**
 * دعم ومحادثات طلب (الدفعة 22) على PostgreSQL.
 * عميل يفتح محادثة عامة أو مرتبطة بطلبه، إدارة دعم ترد بقوالب
 * وملاحظات داخلية، وبائع مدعو (من الإدارة أو العميل لبائعي طلبه)
 * يرد بلا هاتف/عنوان/اسم عميل أبداً. حالات ومهل رد قابلة للضبط
 * وتصعيد داخلي عند تجاوز المهلة، صور أدلة خاصة موقعة مفحوصة
 * مجردة EXIF، علامات قراءة، بحث وتصفية، منع سبام خادمي، إخفاء
 * رسالة بسبب بلا محو، وإشعارات Outbox داخلية فقط (لا SMS/FCM).
 */
@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SUPPORT_STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly signing: SupportSigningService,
    @Inject(DELIVERY_REPOSITORY)
    private readonly deliveryRepository: DeliveryRepository,
  ) {}

  private async processOutboxInline(): Promise<void> {
    if (process.env.OUTBOX_INLINE_PROCESSING === 'false') return;
    try {
      await this.deliveryRepository.processOutbox({
        limit: 50,
        workerId: `support-outbox-${randomUUID()}`,
        nowMs: Date.now(),
      });
    } catch (error) {
      this.logger.warn(`support outbox inline deferred: ${String(error)}`);
    }
  }

  // ---------- سياسة وتدقيق وإشعارات ----------

  private async loadPolicy(tx: Tx) {
    return tx.supportPolicy.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    });
  }

  async getPolicy() {
    const policy = await this.prisma.$transaction(
      (tx) => this.loadPolicy(tx), TX_OPTIONS);
    return this.presentPolicy(policy);
  }

  private presentPolicy(p: Awaited<ReturnType<SupportService['loadPolicy']>>) {
    return {
      adminResponseHours: p.adminResponseHours,
      customerResponseHours: p.customerResponseHours,
      sellerResponseHours: p.sellerResponseHours,
      reopenWindowDays: p.reopenWindowDays,
      maxOpenPerCustomer: p.maxOpenPerCustomer,
      messagesPerMinute: p.messagesPerMinute,
      maxAttachmentsPerMessage: p.maxAttachmentsPerMessage,
      maxAttachmentsPerConversation: p.maxAttachmentsPerConversation,
      maxMessageChars: MAX_BODY,
      version: p.version,
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  async updatePolicy(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'adminResponseHours', 'customerResponseHours', 'sellerResponseHours',
      'reopenWindowDays', 'maxOpenPerCustomer', 'messagesPerMinute',
      'maxAttachmentsPerMessage', 'maxAttachmentsPerConversation', 'reason',
    ]);
    const reason = reasonOf(dto);
    const range = (v: unknown, min: number, max: number, code: string, ar: string, en: string) => {
      const n = intOf(v, code, ar, en);
      if (n < min || n > max) throw bad(code, ar, en);
      return n;
    };
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const current = await this.loadPolicy(tx);
      const data: Prisma.SupportPolicyUpdateInput = {
        version: { increment: 1 }, updatedByUserId: user.userId,
        updateReason: reason, updatedAt: now,
      };
      if (dto.adminResponseHours !== undefined) data.adminResponseHours =
        range(dto.adminResponseHours, 1, 720, 'INVALID_POLICY', 'مهلة رد الإدارة بين 1 و720 ساعة', 'Admin response hours must be 1-720');
      if (dto.customerResponseHours !== undefined) data.customerResponseHours =
        range(dto.customerResponseHours, 1, 720, 'INVALID_POLICY', 'مهلة رد العميل بين 1 و720 ساعة', 'Customer response hours must be 1-720');
      if (dto.sellerResponseHours !== undefined) data.sellerResponseHours =
        range(dto.sellerResponseHours, 1, 720, 'INVALID_POLICY', 'مهلة رد البائع بين 1 و720 ساعة', 'Seller response hours must be 1-720');
      if (dto.reopenWindowDays !== undefined) data.reopenWindowDays =
        range(dto.reopenWindowDays, 1, 90, 'INVALID_POLICY', 'مهلة إعادة الفتح بين 1 و90 يوماً', 'Reopen window must be 1-90 days');
      if (dto.maxOpenPerCustomer !== undefined) data.maxOpenPerCustomer =
        range(dto.maxOpenPerCustomer, 1, 50, 'INVALID_POLICY', 'حد المحادثات المفتوحة بين 1 و50', 'Open conversation limit must be 1-50');
      if (dto.messagesPerMinute !== undefined) data.messagesPerMinute =
        range(dto.messagesPerMinute, 1, 60, 'INVALID_POLICY', 'حد الرسائل بالدقيقة بين 1 و60', 'Messages per minute must be 1-60');
      if (dto.maxAttachmentsPerMessage !== undefined) data.maxAttachmentsPerMessage =
        range(dto.maxAttachmentsPerMessage, 0, 10, 'INVALID_POLICY', 'صور الرسالة بين 0 و10', 'Attachments per message must be 0-10');
      if (dto.maxAttachmentsPerConversation !== undefined) data.maxAttachmentsPerConversation =
        range(dto.maxAttachmentsPerConversation, 0, 100, 'INVALID_POLICY', 'صور المحادثة بين 0 و100', 'Attachments per conversation must be 0-100');
      const updated = await tx.supportPolicy.update({
        where: { id: 'default' }, data,
      });
      await this.audit(tx, {
        entityType: 'support_policy', entityId: 'default',
        action: 'policy_updated', actor: user, reason, now,
        metadata: {
          fromVersion: current.version, toVersion: updated.version,
          adminResponseHours: updated.adminResponseHours,
          customerResponseHours: updated.customerResponseHours,
          sellerResponseHours: updated.sellerResponseHours,
        },
      });
      return updated;
    }, TX_OPTIONS);
    return this.presentPolicy(saved);
  }

  private async audit(
    tx: Tx,
    input: {
      entityType: string; entityId: string; action: string;
      actor: { userId: string; role: string };
      fromStatus?: string | null; toStatus?: string | null;
      reason?: string; idempotencyKey?: string;
      metadata?: Record<string, unknown>; now: Date;
    },
  ): Promise<void> {
    await tx.supportAuditLog.create({
      data: {
        id: randomUUID(),
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        actorUserId: input.actor.userId,
        actorRole: input.actor.userId === SYSTEM_SCHEDULER_USER_ID
          ? SYSTEM_SCHEDULER_ACTOR_ROLE
          : input.actor.role,
        fromStatus: input.fromStatus ?? null,
        toStatus: input.toStatus ?? null,
        reason: input.reason ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        at: input.now,
      },
    });
  }

  /** مستلمو إشعار: عميل/بائع مدعو/إدارة دعم نشطة (مالك/دعم). */
  private async recipients(
    tx: Tx,
    conv: { customerId: string; invitedSellerId: string | null },
    include: { customer?: boolean; seller?: boolean; admins?: boolean },
    excludeUserId?: string,
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (include.customer) map.set(conv.customerId, 'customer');
    if (include.seller && conv.invitedSellerId) {
      const sellers = await tx.user.findMany({
        where: { role: 'seller', sellerId: conv.invitedSellerId },
        select: { id: true },
      });
      for (const s of sellers) map.set(s.id, 'seller');
    }
    if (include.admins) {
      const admins = await tx.user.findMany({
        where: {
          role: 'admin', adminStatus: 'active',
          adminRole: { in: ['owner', 'support'] },
        },
        select: { id: true },
      });
      for (const a of admins) map.set(a.id, 'admin');
    }
    if (excludeUserId) map.delete(excludeUserId);
    return map;
  }

  private async notify(
    tx: Tx,
    conv: ConversationRow | { id: string; customerId: string; invitedSellerId: string | null; orderId: string | null; orderNumber: string | null },
    input: {
      type: string; titleAr: string; titleEn: string;
      recipients: Map<string, string>; dedupeSuffix: string; now: Date;
    },
  ): Promise<void> {
    await enqueueAfterSalesNotifications(tx, {
      aggregateType: 'support_conversation',
      aggregateId: conv.id,
      type: input.type,
      titleAr: input.titleAr,
      titleEn: input.titleEn,
      recipients: input.recipients,
      orderId: conv.orderId ?? undefined,
      orderNumber: conv.orderNumber ?? undefined,
      dedupeSuffix: input.dedupeSuffix,
      now: input.now,
    });
  }

  // ---------- وصول وعرض ----------

  private assertParticipant(
    user: AuthPrincipal,
    conv: { customerId: string; invitedSellerId: string | null },
  ): void {
    const ok = user.role === 'admin'
      || (user.role === 'customer' && conv.customerId === user.userId)
      || (user.role === 'seller' && !!user.sellerId
        && conv.invitedSellerId === user.sellerId);
    if (!ok) {
      throw notFound('SUPPORT_CONVERSATION_NOT_FOUND',
        'محادثة الدعم غير موجودة', 'Support conversation not found');
    }
  }

  private async lockConversation(tx: Tx, id: string): Promise<ConversationRow> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "support_conversations" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows[0]) {
      throw notFound('SUPPORT_CONVERSATION_NOT_FOUND',
        'محادثة الدعم غير موجودة', 'Support conversation not found');
    }
    return tx.supportConversation.findUniqueOrThrow({
      where: { id }, include: conversationInclude,
    });
  }

  private presentConversation(
    row: ConversationRow, audience: Audience, unreadCount = 0,
  ) {
    const now = Date.now();
    const overdue = OPEN_STATUSES.includes(row.status)
      && !!row.responseDueAt && row.responseDueAt.getTime() < now;
    const items = row.order
      ? row.order.items.filter(
          (i) => audience !== 'seller' || i.sellerId === row.invitedSellerId)
      : [];
    return {
      id: row.id,
      subject: row.subject,
      category: row.category,
      status: row.status,
      priority: row.priority,
      orderId: row.orderId,
      orderNumber: row.orderNumber,
      order: row.order ? {
        id: row.order.id,
        orderNumber: row.order.orderNumber,
        status: row.order.status,
        paymentMethod: row.order.paymentMethod,
        totalYer: audience === 'seller' ? undefined : row.order.totalYer,
        currency: row.order.currency,
        items: items.map((i) => ({
          orderItemId: i.id, productId: i.productId, sellerId: i.sellerId,
          productNameAr: i.productNameAr, productNameEn: i.productNameEn,
          variantNameAr: i.variantNameAr, variantNameEn: i.variantNameEn,
          sellerNameAr: i.sellerNameAr, sellerNameEn: i.sellerNameEn, quantity: i.quantity,
          unitPriceYer: i.unitPriceYer, lineTotalYer: i.lineTotalYer,
        })),
      } : null,
      // خصوصية: البائع لا يرى اسم/هاتف/عنوان العميل أبداً.
      customer: audience === 'admin'
        ? { id: row.customer.id, nameAr: row.customer.nameAr, phone: row.customer.phone, isDemo: row.customer.isDemo }
        : audience === 'customer'
          ? { id: row.customer.id, nameAr: row.customer.nameAr }
          : { labelAr: 'عميل المنصة' },
      invitedSeller: row.invitedSeller ? {
        id: row.invitedSeller.id, nameAr: row.invitedSeller.nameAr,
        nameEn: row.invitedSeller.nameEn, status: row.invitedSeller.status,
        isDemo: row.invitedSeller.isDemo,
      } : null,
      assignedAdmin: audience === 'admin' && row.assignedAdmin ? {
        id: row.assignedAdmin.id, nameAr: row.assignedAdmin.nameAr,
        adminRole: row.assignedAdmin.adminRole,
      } : null,
      awaitingRole: row.awaitingRole,
      responseDueAt: row.responseDueAt?.toISOString() ?? null,
      responseOverdue: overdue,
      escalated: !!row.escalatedAt,
      escalatedAt: audience === 'admin'
        ? row.escalatedAt?.toISOString() ?? null : undefined,
      escalationLevel: audience === 'admin' ? row.escalationLevel : undefined,
      lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
      lastMessageByRole: row.lastMessageByRole,
      unreadCount,
      reopenedCount: row.reopenedCount,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      closedAt: row.closedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private presentMessage(
    m: MessageRow, audience: Audience, conversationId: string,
    readBy: Array<{ userId: string; role: string; lastReadMessageSeq: number; lastReadAt: Date }>,
  ) {
    const hidden = !!m.hiddenAt;
    const hideBody = hidden && audience !== 'admin';
    return {
      id: m.id,
      seq: m.seq,
      authorRole: m.authorRole,
      authorLabelAr: m.authorRole === 'admin' ? 'إدارة الدعم'
        : m.authorRole === 'seller' ? 'البائع'
        : m.authorRole === 'customer' ? 'العميل' : 'النظام',
      kind: m.kind,
      body: hideBody ? null : m.body,
      hidden,
      hiddenAt: m.hiddenAt?.toISOString() ?? null,
      hiddenReason: audience === 'admin' ? m.hiddenReason : undefined,
      templateTitleAr: audience === 'admin' ? m.templateTitleAr : undefined,
      attachments: hideBody ? [] : m.attachments
        .filter((a) => a.status === 'uploaded')
        .map((a) => ({
          id: a.id, mimeType: a.mimeType, sizeBytes: a.sizeBytes,
          width: a.width, height: a.height,
          url: this.signing.viewUrl({
            attachmentId: a.id, conversationId, audience,
          }),
          uploadedAt: a.uploadedAt?.toISOString() ?? null,
        })),
      readBy: readBy
        .filter((r) => r.lastReadMessageSeq >= m.seq)
        .map((r) => ({ role: r.role, readAt: r.lastReadAt.toISOString() })),
      createdAt: m.createdAt.toISOString(),
    };
  }

  private async unreadCounts(
    user: AuthPrincipal, conversationIds: string[],
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (conversationIds.length === 0) return out;
    const markers = await this.prisma.supportReadMarker.findMany({
      where: { userId: user.userId, conversationId: { in: conversationIds } },
    });
    const markerOf = new Map(markers.map((m) => [m.conversationId, m.lastReadMessageSeq]));
    await Promise.all(conversationIds.map(async (id) => {
      const count = await this.prisma.supportMessage.count({
        where: {
          conversationId: id,
          kind: 'message',
          hiddenAt: null,
          authorUserId: { not: user.userId },
          seq: { gt: markerOf.get(id) ?? 0 },
        },
      });
      out.set(id, count);
    }));
    return out;
  }

  // ---------- قوائم وبحث وتفاصيل ----------

  private parseListQuery(query: Record<string, string | undefined>, audience: Audience) {
    const where: Prisma.SupportConversationWhereInput = {};
    if (query.status) {
      where.status = enumOf(query.status, SUPPORT_STATUSES,
        'INVALID_STATUS', 'حالة المحادثة غير صالحة', 'Invalid conversation status');
    }
    if (query.category) {
      where.category = enumOf(query.category, SUPPORT_CATEGORIES,
        'INVALID_CATEGORY', 'فئة المحادثة غير صالحة', 'Invalid conversation category');
    }
    if (query.orderId) where.orderId = query.orderId;
    if (audience === 'admin' && query.sellerId) where.invitedSellerId = query.sellerId;
    if (audience === 'admin' && query.assignedAdminUserId) {
      where.assignedAdminUserId = query.assignedAdminUserId;
    }
    if (query.escalated === 'true') where.escalatedAt = { not: null };
    const date = (v: string | undefined, code: string) => {
      if (!v) return undefined;
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) {
        throw bad(code, 'تاريخ غير صالح', 'Invalid date');
      }
      return d;
    };
    const from = date(query.from, 'INVALID_FROM_DATE');
    const to = date(query.to, 'INVALID_TO_DATE');
    if (from || to) {
      where.createdAt = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      };
    }
    const q = query.q?.trim();
    if (q) {
      if (q.length > 120) throw bad('QUERY_TOO_LONG', 'نص البحث طويل', 'Search text is too long');
      where.OR = [
        { subject: { contains: q, mode: 'insensitive' } },
        { orderNumber: { contains: q, mode: 'insensitive' } },
        {
          messages: {
            some: {
              body: { contains: q, mode: 'insensitive' },
              hiddenAt: null,
              kind: audience === 'admin'
                ? { in: ['message', 'internal_note'] } : 'message',
            },
          },
        },
      ];
    }
    const page = Math.max(1, Math.min(1000, Number(query.page ?? 1) || 1));
    const pageSize = Math.max(1, Math.min(50, Number(query.pageSize ?? 20) || 20));
    return { where, page, pageSize };
  }

  async listConversations(
    user: AuthPrincipal, query: Record<string, string | undefined>,
  ) {
    const audience = user.role as Audience;
    if (audience === 'admin') await this.runEscalationSweep(user).catch((e) => {
      this.logger.warn(`support escalation sweep deferred: ${String(e)}`);
    });
    const { where, page, pageSize } = this.parseListQuery(query, audience);
    if (audience === 'customer') where.customerId = user.userId;
    if (audience === 'seller') where.invitedSellerId = user.sellerId ?? '__none__';
    const [total, rows] = await Promise.all([
      this.prisma.supportConversation.count({ where }),
      this.prisma.supportConversation.findMany({
        where, include: conversationInclude,
        orderBy: [{ lastMessageAt: 'desc' }, { seq: 'desc' }],
        skip: (page - 1) * pageSize, take: pageSize,
      }),
    ]);
    const unread = await this.unreadCounts(user, rows.map((r) => r.id));
    return {
      data: rows.map((r) => this.presentConversation(r, audience, unread.get(r.id) ?? 0)),
      meta: { total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    };
  }

  async getConversation(user: AuthPrincipal, id: string, query: Record<string, string | undefined> = {}) {
    const audience = user.role as Audience;
    if (audience === 'admin') await this.runEscalationSweep(user).catch((e) => {
      this.logger.warn(`support escalation sweep deferred: ${String(e)}`);
    });
    const row = await this.prisma.supportConversation.findUnique({
      where: { id }, include: conversationInclude,
    });
    if (!row) {
      throw notFound('SUPPORT_CONVERSATION_NOT_FOUND',
        'محادثة الدعم غير موجودة', 'Support conversation not found');
    }
    this.assertParticipant(user, row);
    const limit = Math.max(1, Math.min(200, Number(query.messagesLimit ?? 100) || 100));
    const messageWhere: Prisma.SupportMessageWhereInput = {
      conversationId: id,
      ...(audience === 'admin' ? {} : { kind: { in: ['message', 'system'] } }),
    };
    const [totalMessages, latest, markers, auditRows] = await Promise.all([
      this.prisma.supportMessage.count({ where: messageWhere }),
      this.prisma.supportMessage.findMany({
        where: messageWhere, include: { attachments: true },
        orderBy: { seq: 'desc' }, take: limit,
      }),
      this.prisma.supportReadMarker.findMany({ where: { conversationId: id } }),
      audience === 'admin'
        ? this.prisma.supportAuditLog.findMany({
            where: { entityType: 'support_conversation', entityId: id },
            orderBy: { seq: 'asc' }, take: 200,
          })
        : Promise.resolve([]),
    ]);
    const unread = await this.unreadCounts(user, [id]);
    return {
      ...this.presentConversation(row, audience, unread.get(id) ?? 0),
      messages: latest.reverse().map((m) =>
        this.presentMessage(m, audience, id, markers)),
      hasMoreMessages: totalMessages > latest.length,
      audit: audience === 'admin' ? auditRows.map((a) => ({
        id: a.id, action: a.action, actorUserId: a.actorUserId,
        actorRole: a.actorRole, fromStatus: a.fromStatus,
        toStatus: a.toStatus, reason: a.reason, at: a.at.toISOString(),
      })) : undefined,
    };
  }

  // ---------- فتح محادثة (عميل) ----------

  private async validateSellerInvite(
    tx: Tx,
    input: { sellerId: string; orderId: string | null; byRole: string },
  ) {
    const seller = await tx.seller.findUnique({ where: { id: input.sellerId } });
    if (!seller || seller.status !== 'active') {
      throw notFound('SELLER_NOT_FOUND', 'البائع غير موجود أو موقوف', 'Seller not found or suspended');
    }
    if (input.byRole === 'customer') {
      if (!input.orderId) {
        throw bad('SELLER_INVITE_ORDER_ONLY',
          'دعوة البائع من العميل لبائعي طلبه فقط؛ اطلب من الإدارة دعوته في محادثة عامة',
          'Customers can invite only sellers of their order; ask support to invite a seller in a general conversation');
      }
      const item = await tx.orderItem.findFirst({
        where: { orderId: input.orderId, sellerId: input.sellerId },
        select: { id: true },
      });
      if (!item) {
        throw bad('SELLER_NOT_IN_ORDER',
          'هذا البائع ليس من بائعي الطلب المرتبط',
          'This seller is not a seller of the linked order');
      }
    }
    return seller;
  }

  async createConversation(
    user: AuthPrincipal, body: unknown, headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'subject', 'category', 'orderId', 'message', 'inviteSellerId',
      'idempotencyKey',
    ]);
    const subject = requiredText(dto.subject, 3, 160, 'INVALID_SUBJECT',
      'موضوع المحادثة مطلوب (3-160 حرفاً)', 'Subject is required (3-160 chars)');
    const message = requiredText(dto.message, 1, MAX_BODY, 'INVALID_MESSAGE',
      `نص الرسالة مطلوب وبحد أقصى ${MAX_BODY} حرف`, `Message is required, max ${MAX_BODY} chars`);
    const orderId = optionalText(dto.orderId, 80, 'INVALID_ORDER',
      'معرّف الطلب غير صالح', 'Invalid order id');
    const inviteSellerId = optionalText(dto.inviteSellerId, 80, 'INVALID_SELLER',
      'معرّف البائع غير صالح', 'Invalid seller id');
    const category = dto.category === undefined
      ? (orderId ? 'order' : 'general')
      : enumOf(dto.category, SUPPORT_CATEGORIES, 'INVALID_CATEGORY',
          'فئة المحادثة غير صالحة', 'Invalid conversation category');
    const idempotencyKey = idempotencyOf(dto, headerKey);
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      if (idempotencyKey) {
        const existing = await tx.supportConversation.findUnique({
          where: { createIdempotencyKey: idempotencyKey },
          include: conversationInclude,
        });
        if (existing) {
          if (existing.customerId !== user.userId) {
            throw conflict('IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لعملية مختلفة',
              'Idempotency key was used for a different operation');
          }
          return { row: existing, replay: true };
        }
      }
      // قفل صف العميل يسلسل حد المحادثات المفتوحة ومنع السبام.
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${user.userId} FOR UPDATE`;
      const policy = await this.loadPolicy(tx);
      const openCount = await tx.supportConversation.count({
        where: { customerId: user.userId, status: { in: OPEN_STATUSES } },
      });
      if (openCount >= policy.maxOpenPerCustomer) {
        throw conflict('SUPPORT_OPEN_LIMIT',
          `لديك ${policy.maxOpenPerCustomer} محادثات مفتوحة؛ أغلق واحدة أو تابع فيها قبل فتح جديدة`,
          `You have ${policy.maxOpenPerCustomer} open conversations; close or continue one first`);
      }
      const recent = await tx.supportMessage.count({
        where: {
          authorUserId: user.userId, kind: 'message',
          createdAt: { gte: new Date(now.getTime() - 60_000) },
        },
      });
      if (recent >= policy.messagesPerMinute) {
        throw bad('SUPPORT_RATE_LIMITED',
          'رسائل كثيرة في وقت قصير؛ انتظر دقيقة وحاول مجدداً',
          'Too many messages in a short time; wait a minute and retry',
          HttpStatus.TOO_MANY_REQUESTS);
      }
      let orderNumber: string | null = null;
      if (orderId) {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: { id: true, customerId: true, orderNumber: true },
        });
        if (!order || order.customerId !== user.userId) {
          throw notFound('ORDER_NOT_FOUND', 'الطلب غير موجود', 'Order not found');
        }
        orderNumber = order.orderNumber;
      }
      if (inviteSellerId) {
        await this.validateSellerInvite(tx, {
          sellerId: inviteSellerId, orderId: orderId ?? null, byRole: 'customer',
        });
      }
      const row = await tx.supportConversation.create({
        data: {
          id: randomUUID(), customerId: user.userId,
          orderId: orderId ?? null, orderNumber, subject, category,
          status: 'OPEN', awaitingRole: 'admin',
          responseDueAt: new Date(now.getTime() + policy.adminResponseHours * 3600_000),
          invitedSellerId: inviteSellerId ?? null,
          sellerInvitedByRole: inviteSellerId ? 'customer' : null,
          sellerInvitedAt: inviteSellerId ? now : null,
          lastMessageAt: now, lastMessageByRole: 'customer',
          createIdempotencyKey: idempotencyKey ?? null,
          createdAt: now, updatedAt: now,
        },
        include: conversationInclude,
      });
      const msg = await tx.supportMessage.create({
        data: {
          id: randomUUID(), conversationId: row.id,
          authorUserId: user.userId, authorRole: 'customer',
          kind: 'message', body: message, createdAt: now,
        },
      });
      await tx.supportReadMarker.upsert({
        where: { conversationId_userId: { conversationId: row.id, userId: user.userId } },
        create: {
          conversationId: row.id, userId: user.userId, role: 'customer',
          lastReadMessageSeq: msg.seq, lastReadAt: now,
        },
        update: { lastReadMessageSeq: msg.seq, lastReadAt: now },
      });
      await this.audit(tx, {
        entityType: 'support_conversation', entityId: row.id,
        action: 'conversation_created', actor: user, toStatus: 'OPEN', now,
        metadata: { category, orderId: orderId ?? null, invitedSellerId: inviteSellerId ?? null },
      });
      const recipients = await this.recipients(tx, row,
        { admins: true, seller: !!inviteSellerId }, user.userId);
      await this.notify(tx, row, {
        type: 'support_new',
        titleAr: inviteSellerId
          ? 'محادثة دعم جديدة دُعيت إليها'
          : 'محادثة دعم جديدة من عميل',
        titleEn: 'New support conversation',
        recipients, dedupeSuffix: `created:${msg.id}`, now,
      });
      return { row, replay: false };
    }, TX_OPTIONS);
    if (!created.replay) await this.processOutboxInline();
    return {
      ...await this.getConversation(user, created.row.id),
      alreadyCreated: created.replay,
    };
  }

  // ---------- إرسال رسالة ----------

  async sendMessage(
    user: AuthPrincipal, conversationId: string, body: unknown,
    headerKey?: string,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, [
      'body', 'attachmentIds', 'templateId', 'internalNote', 'idempotencyKey',
    ]);
    const internalNote = dto.internalNote === true;
    if (internalNote && user.role !== 'admin') {
      throw bad('INTERNAL_NOTE_ADMIN_ONLY',
        'الملاحظات الداخلية للإدارة فقط',
        'Internal notes are for admin only', HttpStatus.FORBIDDEN);
    }
    const templateId = optionalText(dto.templateId, 80, 'INVALID_TEMPLATE',
      'معرّف القالب غير صالح', 'Invalid template id');
    if (templateId && user.role !== 'admin') {
      throw bad('TEMPLATE_ADMIN_ONLY', 'قوالب الرد للإدارة فقط',
        'Reply templates are for admin only', HttpStatus.FORBIDDEN);
    }
    if (internalNote && (templateId || dto.attachmentIds !== undefined)) {
      throw bad('INTERNAL_NOTE_SHAPE',
        'الملاحظة الداخلية نص فقط بلا قالب أو صور',
        'Internal notes are text only, without templates or images');
    }
    const attachmentIds = dto.attachmentIds === undefined ? []
      : Array.isArray(dto.attachmentIds)
        && dto.attachmentIds.every((x) => typeof x === 'string' && x.length <= 80)
        ? [...new Set(dto.attachmentIds as string[])]
        : (() => { throw bad('INVALID_ATTACHMENTS', 'قائمة الصور غير صالحة', 'Invalid attachment list'); })();
    let text = typeof dto.body === 'string' ? dto.body.trim() : '';
    if (text.length > MAX_BODY) {
      throw bad('MESSAGE_TOO_LONG',
        `نص الرسالة يتجاوز ${MAX_BODY} حرف`, `Message exceeds ${MAX_BODY} chars`);
    }
    const idempotencyKey = idempotencyOf(dto, headerKey);
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      if (idempotencyKey) {
        const existing = await tx.supportMessage.findUnique({
          where: { idempotencyKey }, include: { attachments: true },
        });
        if (existing) {
          if (existing.conversationId !== conversationId
            || existing.authorUserId !== user.userId) {
            throw conflict('IDEMPOTENCY_KEY_REUSED',
              'مفتاح عدم التكرار مستخدم لعملية مختلفة',
              'Idempotency key was used for a different operation');
          }
          const conv = await tx.supportConversation.findUniqueOrThrow({
            where: { id: conversationId }, include: conversationInclude,
          });
          this.assertParticipant(user, conv);
          return { conv, msg: existing, replay: true };
        }
      }
      const conv = await this.lockConversation(tx, conversationId);
      this.assertParticipant(user, conv);
      if (!OPEN_STATUSES.includes(conv.status)) {
        throw conflict('CONVERSATION_NOT_OPEN',
          'المحادثة محلولة أو مغلقة؛ أعد فتحها قبل إرسال رسالة جديدة',
          'Conversation is resolved or closed; reopen it before sending');
      }
      const policy = await this.loadPolicy(tx);
      if (attachmentIds.length > policy.maxAttachmentsPerMessage) {
        throw bad('TOO_MANY_ATTACHMENTS',
          `الحد الأقصى ${policy.maxAttachmentsPerMessage} صور في الرسالة الواحدة`,
          `At most ${policy.maxAttachmentsPerMessage} images per message`);
      }
      let templateTitleAr: string | null = null;
      if (templateId) {
        const template = await tx.supportTemplate.findUnique({
          where: { id: templateId },
        });
        if (!template || !template.isActive) {
          throw notFound('TEMPLATE_NOT_FOUND', 'قالب الرد غير موجود أو معطّل',
            'Reply template not found or inactive');
        }
        templateTitleAr = template.titleAr;
        if (!text) text = template.bodyAr;
      }
      if (!text && attachmentIds.length === 0) {
        throw bad('INVALID_MESSAGE', 'نص الرسالة مطلوب',
          'Message text is required');
      }
      if (!text) text = 'صورة مرفقة';
      // قفل صف الكاتب يسلسل حد المعدل عبر محادثاته.
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${user.userId} FOR UPDATE`;
      const recent = await tx.supportMessage.count({
        where: {
          authorUserId: user.userId, kind: 'message',
          createdAt: { gte: new Date(now.getTime() - 60_000) },
        },
      });
      if (!internalNote && recent >= policy.messagesPerMinute) {
        throw bad('SUPPORT_RATE_LIMITED',
          'رسائل كثيرة في وقت قصير؛ انتظر دقيقة وحاول مجدداً',
          'Too many messages in a short time; wait a minute and retry',
          HttpStatus.TOO_MANY_REQUESTS);
      }
      if (!internalNote && !idempotencyKey) {
        const duplicate = await tx.supportMessage.findFirst({
          where: {
            conversationId, authorUserId: user.userId, kind: 'message',
            body: text, hiddenAt: null,
            createdAt: { gte: new Date(now.getTime() - DUPLICATE_WINDOW_MS) },
          },
          select: { id: true },
        });
        if (duplicate) {
          throw conflict('DUPLICATE_MESSAGE',
            'أرسلت النص نفسه قبل لحظات؛ انتظر قليلاً أو غيّر النص',
            'You sent the same text moments ago; wait or change it');
        }
      }
      if (attachmentIds.length > 0) {
        const rows = await tx.supportAttachment.findMany({
          where: { id: { in: attachmentIds } },
        });
        const valid = rows.length === attachmentIds.length && rows.every((a) =>
          a.conversationId === conversationId
          && a.uploaderUserId === user.userId
          && a.status === 'uploaded' && a.messageId === null);
        if (!valid) {
          throw bad('INVALID_ATTACHMENTS',
            'صورة مرفقة غير صالحة أو ليست لك أو رُبطت برسالة سابقة',
            'An attachment is invalid, not yours, or already attached');
        }
      }
      const msg = await tx.supportMessage.create({
        data: {
          id: randomUUID(), conversationId,
          authorUserId: user.userId, authorRole: user.role,
          kind: internalNote ? 'internal_note' : 'message',
          body: text, templateId: templateId ?? null, templateTitleAr,
          idempotencyKey: idempotencyKey ?? null, createdAt: now,
        },
      });
      if (attachmentIds.length > 0) {
        await tx.supportAttachment.updateMany({
          where: { id: { in: attachmentIds } },
          data: { messageId: msg.id, updatedAt: now },
        });
      }
      let updated = conv;
      if (!internalNote) {
        const next = user.role === 'customer'
          ? { status: 'WAITING_ADMIN', awaitingRole: 'admin',
              due: policy.adminResponseHours }
          : { status: 'WAITING_CUSTOMER', awaitingRole: 'customer',
              due: policy.customerResponseHours };
        updated = await tx.supportConversation.update({
          where: { id: conversationId },
          data: {
            status: next.status, awaitingRole: next.awaitingRole,
            responseDueAt: new Date(now.getTime() + next.due * 3600_000),
            escalatedAt: null,
            lastMessageAt: now, lastMessageByRole: user.role,
            version: { increment: 1 }, updatedAt: now,
          },
          include: conversationInclude,
        });
      }
      await tx.supportReadMarker.upsert({
        where: { conversationId_userId: { conversationId, userId: user.userId } },
        create: {
          conversationId, userId: user.userId, role: user.role,
          lastReadMessageSeq: msg.seq, lastReadAt: now,
        },
        update: { lastReadMessageSeq: msg.seq, lastReadAt: now },
      });
      await this.audit(tx, {
        entityType: 'support_conversation', entityId: conversationId,
        action: internalNote ? 'internal_note_added' : 'message_sent',
        actor: user, fromStatus: conv.status, toStatus: updated.status, now,
        metadata: {
          messageId: msg.id, attachmentCount: attachmentIds.length,
          templateId: templateId ?? null,
        },
      });
      if (!internalNote) {
        const recipients = await this.recipients(tx, updated, {
          customer: user.role !== 'customer',
          seller: user.role !== 'seller',
          admins: user.role !== 'admin',
        }, user.userId);
        await this.notify(tx, updated, {
          type: 'support_message',
          titleAr: 'رسالة دعم جديدة',
          titleEn: 'New support message',
          recipients, dedupeSuffix: `message:${msg.id}`, now,
        });
      }
      const full = await tx.supportMessage.findUniqueOrThrow({
        where: { id: msg.id }, include: { attachments: true },
      });
      return { conv: updated, msg: full, replay: false };
    }, TX_OPTIONS);
    if (!result.replay) await this.processOutboxInline();
    const markers = await this.prisma.supportReadMarker.findMany({
      where: { conversationId },
    });
    return {
      conversation: this.presentConversation(
        result.conv, user.role as Audience, 0),
      message: this.presentMessage(
        result.msg, user.role as Audience, conversationId, markers),
      alreadySent: result.replay,
    };
  }

  // ---------- إجراءات حالة ودعوة بائع وقراءة ----------

  async markRead(user: AuthPrincipal, conversationId: string) {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const conv = await tx.supportConversation.findUnique({
        where: { id: conversationId },
        select: { customerId: true, invitedSellerId: true },
      });
      if (!conv) {
        throw notFound('SUPPORT_CONVERSATION_NOT_FOUND',
          'محادثة الدعم غير موجودة', 'Support conversation not found');
      }
      this.assertParticipant(user, conv);
      const latest = await tx.supportMessage.aggregate({
        where: { conversationId, kind: 'message' },
        _max: { seq: true },
      });
      await tx.supportReadMarker.upsert({
        where: { conversationId_userId: { conversationId, userId: user.userId } },
        create: {
          conversationId, userId: user.userId, role: user.role,
          lastReadMessageSeq: latest._max.seq ?? 0, lastReadAt: now,
        },
        update: {
          lastReadMessageSeq: latest._max.seq ?? 0, lastReadAt: now,
        },
      });
    }, TX_OPTIONS);
    return { conversationId, unreadCount: 0, readAt: now.toISOString() };
  }


  /**
   * الدفعة 117: تعليم كل محادثات الدعم مقروءة
   * دفعة واحدة لصاحب النطاق. فحص الكود: قراءة
   * محادثة واحدة قائمة وقراءة الكل غائبة.
   * العميل لمحادثاته والبائع لمدعوّاته والإدارة
   * لكل المحادثات (صلاحية support:read في
   * الحارس) بجسم صارم فارغ. تُحدَّث علامة
   * القراءة للمحادثات ذات غير مقروء ظاهر وحده
   * (رسالة ظاهرة من غيري بعد علامتي، كما عدّاد
   * غير المقروء) إلى آخر رسالة كما القراءة
   * الواحدة، والمقروءة والملاحظات الداخلية
   * والمخفية ورسائلي لا تصنع تحديثاً، وحالة
   * المحادثة ومهلها لا تُمسّ. فراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ،
   * وأثر فعلي بتدقيق conversations_read_all
   * بعدّادي المحادثات والرسائل فقط بلا نص أو
   * موضوع. تحديث ذري واحد بلقطة واحدة: رسالة
   * متزامنة بعده تبقى غير مقروءة، وقفل
   * قراءة-الكل للفاعل يسلسل التزامن فأثر
   * واحد، وعلامة لا تتراجع أبداً (GREATEST)،
   * وفشل منتصف المعاملة rollback للعلامات
   * وتدقيقها.
   */
  async markAllRead(user: AuthPrincipal, body: unknown) {
    if (body !== undefined && body !== null) {
      if (!isRecord(body)) {
        throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة',
          'Invalid request body');
      }
      rejectUnknown(body, []);
    }
    const now = new Date();
    const scope = user.role === 'customer'
      ? Prisma.sql`c."customer_id" = ${user.userId}`
      : user.role === 'seller'
        ? Prisma.sql`c."invited_seller_id" = ${user.sellerId ?? '__none__'}`
        : Prisma.sql`TRUE`;
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-read-all:${user.userId}`}))`;
      const rows = await tx.$queryRaw<
        { updated: number; marked: number }[]
      >`
        WITH scope AS (
          SELECT c."id" FROM "support_conversations" c WHERE ${scope}
        ), calc AS (
          SELECT s."id",
            COALESCE((
              SELECT MAX(m."seq") FROM "support_messages" m
              WHERE m."conversation_id" = s."id"
                AND m."kind" = 'message'
            ), 0) AS latest,
            (
              SELECT COUNT(*) FROM "support_messages" m
              LEFT JOIN "support_read_markers" r
                ON r."conversation_id" = s."id"
               AND r."user_id" = ${user.userId}
              WHERE m."conversation_id" = s."id"
                AND m."kind" = 'message'
                AND m."hidden_at" IS NULL
                AND m."author_user_id" <> ${user.userId}
                AND m."seq" > COALESCE(r."last_read_message_seq", 0)
            ) AS marked
          FROM scope s
        ), targets AS (
          SELECT * FROM calc WHERE marked > 0
        ), upserted AS (
          INSERT INTO "support_read_markers"
            ("conversation_id", "user_id", "role",
             "last_read_message_seq", "last_read_at")
          SELECT "id", ${user.userId}, ${user.role}, latest, ${now}
          FROM targets
          ON CONFLICT ("conversation_id", "user_id") DO UPDATE SET
            "last_read_message_seq" = GREATEST(
              "support_read_markers"."last_read_message_seq",
              EXCLUDED."last_read_message_seq"),
            "last_read_at" = EXCLUDED."last_read_at",
            "role" = EXCLUDED."role"
          RETURNING "conversation_id"
        )
        SELECT
          (SELECT COUNT(*)::int FROM targets) AS updated,
          (SELECT COALESCE(SUM(marked), 0)::int FROM targets)
            AS marked`;
      const updated = rows[0]?.updated ?? 0;
      const marked = rows[0]?.marked ?? 0;
      if (updated === 0) {
        return {
          updatedConversations: 0, markedMessages: 0,
          unreadCountAfter: 0, alreadyApplied: true,
          readAt: now.toISOString(),
        };
      }
      await this.audit(tx, {
        entityType: 'support_read_all', entityId: user.userId,
        action: 'conversations_read_all', actor: user, now,
        metadata: {
          updatedConversations: updated, markedMessages: marked,
        },
      });
      return {
        updatedConversations: updated, markedMessages: marked,
        unreadCountAfter: 0, alreadyApplied: false,
        readAt: now.toISOString(),
      };
    }, TX_OPTIONS);
    return outcome;
  }

  /**
   * الدفعة 131: تعليم كل محادثات الدعم غير
   * مقروءة دفعة واحدة لصاحب النطاق (تذكير
   * متابعة). فحص الكود: قراءة الكل (117)
   * قائمة وتعليم الكل غير مقروء غائب، فبُني
   * عكساً منضبطاً: العميل لمحادثاته والبائع
   * لمدعوّاته والإدارة لكل المحادثات (صلاحية
   * support:read في الحارس) بجسم صارم فارغ.
   * المحادثة المقروءة تماماً ذات رسالة واردة
   * ظاهرة واحدة فأكثر تُرجع علامتها إلى ما قبل
   * آخر رسالة واردة ظاهرة فتصير رسالة واحدة
   * غير مقروءة بالضبط، والمحادثة ذات غير
   * مقروء قائم أو بلا وارد ظاهر (رسائلي
   * والمخفية والملاحظات الداخلية وحدها) لا
   * تُمسّ، وحالة المحادثة ومهلها لا تتغير،
   * وقراءة الكل بعدها تعيدها مقروءة. فراغ عدم
   * تكرار alreadyApplied بلا أثر وبلا تدقيق
   * ثانٍ، وأثر فعلي بتدقيق
   * conversations_unread_all بعدّادات فقط بلا
   * نص أو موضوع. تحديث ذري واحد بلقطة واحدة
   * وقفل قراءة-الكل نفسه للفاعل يسلسل التزامن
   * مع قراءة الكل فأثر واحد، وفشل منتصف
   * المعاملة rollback للعلامات وتدقيقها.
   */
  async markAllUnread(user: AuthPrincipal, body: unknown) {
    if (body !== undefined && body !== null) {
      if (!isRecord(body)) {
        throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة',
          'Invalid request body');
      }
      rejectUnknown(body, []);
    }
    const now = new Date();
    const scope = user.role === 'customer'
      ? Prisma.sql`c."customer_id" = ${user.userId}`
      : user.role === 'seller'
        ? Prisma.sql`c."invited_seller_id" = ${user.sellerId ?? '__none__'}`
        : Prisma.sql`TRUE`;
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-read-all:${user.userId}`}))`;
      const rows = await tx.$queryRaw<
        { updated: number; unread_before: number }[]
      >`
        WITH scope AS (
          SELECT c."id" FROM "support_conversations" c WHERE ${scope}
        ), calc AS (
          SELECT s."id",
            (SELECT MAX(m."seq") FROM "support_messages" m
              WHERE m."conversation_id" = s."id"
                AND m."kind" = 'message'
                AND m."hidden_at" IS NULL
                AND m."author_user_id" <> ${user.userId}) AS latest_incoming,
            COALESCE((
              SELECT r."last_read_message_seq"
              FROM "support_read_markers" r
              WHERE r."conversation_id" = s."id"
                AND r."user_id" = ${user.userId}), 0) AS marker,
            (SELECT COUNT(*) FROM "support_messages" m
              WHERE m."conversation_id" = s."id"
                AND m."kind" = 'message'
                AND m."hidden_at" IS NULL
                AND m."author_user_id" <> ${user.userId}
                AND m."seq" > COALESCE((
                  SELECT r."last_read_message_seq"
                  FROM "support_read_markers" r
                  WHERE r."conversation_id" = s."id"
                    AND r."user_id" = ${user.userId}), 0)) AS unread
          FROM scope s
        ), targets AS (
          SELECT c."id",
            COALESCE((
              SELECT MAX(m."seq") FROM "support_messages" m
              WHERE m."conversation_id" = c."id"
                AND m."kind" = 'message'
                AND m."hidden_at" IS NULL
                AND m."author_user_id" <> ${user.userId}
                AND m."seq" < c.latest_incoming), 0) AS new_marker
          FROM calc c
          WHERE c.latest_incoming IS NOT NULL
            AND c.unread = 0
            AND c.marker >= c.latest_incoming
        ), upserted AS (
          INSERT INTO "support_read_markers"
            ("conversation_id", "user_id", "role",
             "last_read_message_seq", "last_read_at")
          SELECT "id", ${user.userId}, ${user.role}, new_marker, ${now}
          FROM targets
          ON CONFLICT ("conversation_id", "user_id") DO UPDATE SET
            "last_read_message_seq" = EXCLUDED."last_read_message_seq",
            "last_read_at" = EXCLUDED."last_read_at",
            "role" = EXCLUDED."role"
          RETURNING "conversation_id"
        )
        SELECT
          (SELECT COUNT(*)::int FROM targets) AS updated,
          (SELECT COALESCE(SUM(unread), 0)::int FROM calc)
            AS unread_before`;
      const updated = rows[0]?.updated ?? 0;
      const unreadBefore = rows[0]?.unread_before ?? 0;
      if (updated === 0) {
        return {
          updatedConversations: 0, markedMessages: 0,
          unreadCountAfter: unreadBefore, alreadyApplied: true,
          unreadAt: now.toISOString(),
        };
      }
      await this.audit(tx, {
        entityType: 'support_unread_all', entityId: user.userId,
        action: 'conversations_unread_all', actor: user, now,
        metadata: {
          updatedConversations: updated, markedMessages: updated,
        },
      });
      return {
        updatedConversations: updated, markedMessages: updated,
        unreadCountAfter: unreadBefore + updated,
        alreadyApplied: false, unreadAt: now.toISOString(),
      };
    }, TX_OPTIONS);
    return outcome;
  }

  private async transition(
    user: AuthPrincipal, conversationId: string,
    action: 'resolve' | 'close' | 'reopen' | 'request_customer' | 'request_seller',
    body: unknown,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason']);
    const reason = action === 'resolve' || action === 'close'
      ? (user.role === 'admin'
          ? reasonOf(dto)
          : optionalText(dto.reason, 500, 'INVALID_REASON', 'السبب غير صالح', 'Invalid reason'))
      : optionalText(dto.reason, 500, 'INVALID_REASON', 'السبب غير صالح', 'Invalid reason');
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const conv = await this.lockConversation(tx, conversationId);
      this.assertParticipant(user, conv);
      const policy = await this.loadPolicy(tx);
      const data: Prisma.SupportConversationUpdateInput = {
        version: { increment: 1 }, updatedAt: now,
      };
      let auditAction = '';
      let notifyType = '';
      let titleAr = '';
      if (action === 'resolve') {
        if (user.role !== 'admin') throw bad('FORBIDDEN', 'الحل للإدارة فقط', 'Only admin can resolve', HttpStatus.FORBIDDEN);
        if (!OPEN_STATUSES.includes(conv.status)) {
          throw conflict('INVALID_TRANSITION', 'المحادثة ليست مفتوحة للحل', 'Conversation is not open to resolve');
        }
        Object.assign(data, {
          status: 'RESOLVED', awaitingRole: null, responseDueAt: null,
          escalatedAt: null, priority: 'normal',
          resolvedAt: now, resolvedByUserId: user.userId,
        });
        auditAction = 'conversation_resolved';
        notifyType = 'support_resolved'; titleAr = 'حُلّت محادثة الدعم';
      } else if (action === 'close') {
        if (conv.status === 'CLOSED') {
          throw conflict('INVALID_TRANSITION', 'المحادثة مغلقة أصلاً', 'Conversation is already closed');
        }
        Object.assign(data, {
          status: 'CLOSED', awaitingRole: null, responseDueAt: null,
          escalatedAt: null, priority: 'normal',
          closedAt: now, closedByUserId: user.userId,
        });
        auditAction = 'conversation_closed';
        notifyType = 'support_closed'; titleAr = 'أُغلقت محادثة الدعم';
      } else if (action === 'reopen') {
        if (!['RESOLVED', 'CLOSED'].includes(conv.status)) {
          throw conflict('INVALID_TRANSITION', 'المحادثة مفتوحة أصلاً', 'Conversation is already open');
        }
        const endedAt = conv.closedAt ?? conv.resolvedAt ?? conv.updatedAt;
        const deadline = endedAt.getTime() + policy.reopenWindowDays * 86400_000;
        if (now.getTime() > deadline) {
          throw conflict('REOPEN_WINDOW_EXPIRED',
            `انتهت مهلة إعادة الفتح (${policy.reopenWindowDays} أيام)؛ افتح محادثة جديدة`,
            `Reopen window (${policy.reopenWindowDays} days) expired; open a new conversation`);
        }
        Object.assign(data, {
          status: 'OPEN', awaitingRole: 'admin',
          responseDueAt: new Date(now.getTime() + policy.adminResponseHours * 3600_000),
          escalatedAt: null, resolvedAt: null, resolvedByUserId: null,
          closedAt: null, closedByUserId: null,
          reopenedCount: { increment: 1 },
        });
        auditAction = 'conversation_reopened';
        notifyType = 'support_reopened'; titleAr = 'أُعيد فتح محادثة الدعم';
      } else if (action === 'request_customer') {
        if (user.role !== 'admin') throw bad('FORBIDDEN', 'للإدارة فقط', 'Admin only', HttpStatus.FORBIDDEN);
        if (!OPEN_STATUSES.includes(conv.status)) {
          throw conflict('INVALID_TRANSITION', 'المحادثة ليست مفتوحة', 'Conversation is not open');
        }
        Object.assign(data, {
          status: 'WAITING_CUSTOMER', awaitingRole: 'customer',
          responseDueAt: new Date(now.getTime() + policy.customerResponseHours * 3600_000),
          escalatedAt: null,
        });
        auditAction = 'waiting_customer';
        notifyType = 'support_waiting_customer'; titleAr = 'الدعم بانتظار ردك';
      } else {
        if (user.role !== 'admin') throw bad('FORBIDDEN', 'للإدارة فقط', 'Admin only', HttpStatus.FORBIDDEN);
        if (!OPEN_STATUSES.includes(conv.status)) {
          throw conflict('INVALID_TRANSITION', 'المحادثة ليست مفتوحة', 'Conversation is not open');
        }
        if (!conv.invitedSellerId) {
          throw conflict('NO_SELLER_INVITED', 'لا بائع مدعو في المحادثة', 'No seller is invited to this conversation');
        }
        Object.assign(data, {
          status: 'WAITING_SELLER', awaitingRole: 'seller',
          responseDueAt: new Date(now.getTime() + policy.sellerResponseHours * 3600_000),
          escalatedAt: null,
        });
        auditAction = 'waiting_seller';
        notifyType = 'support_waiting_seller'; titleAr = 'الدعم بانتظار رد البائع';
      }
      const saved = await tx.supportConversation.update({
        where: { id: conversationId }, data, include: conversationInclude,
      });
      await this.audit(tx, {
        entityType: 'support_conversation', entityId: conversationId,
        action: auditAction, actor: user,
        fromStatus: conv.status, toStatus: saved.status,
        reason, now,
      });
      const recipients = await this.recipients(tx, saved, {
        customer: user.role !== 'customer',
        seller: user.role !== 'seller',
        admins: user.role !== 'admin',
      }, user.userId);
      await this.notify(tx, saved, {
        type: notifyType, titleAr, titleEn: 'Support conversation updated',
        recipients, dedupeSuffix: `${auditAction}:${saved.version}:${now.getTime()}`,
        now,
      });
      return saved;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    const unread = await this.unreadCounts(user, [conversationId]);
    return this.presentConversation(
      updated, user.role as Audience, unread.get(conversationId) ?? 0);
  }

  resolve(user: AuthPrincipal, id: string, body: unknown) {
    return this.transition(user, id, 'resolve', body);
  }
  close(user: AuthPrincipal, id: string, body: unknown) {
    return this.transition(user, id, 'close', body);
  }
  reopen(user: AuthPrincipal, id: string, body: unknown) {
    return this.transition(user, id, 'reopen', body);
  }
  requestCustomer(user: AuthPrincipal, id: string, body: unknown) {
    return this.transition(user, id, 'request_customer', body);
  }
  requestSeller(user: AuthPrincipal, id: string, body: unknown) {
    return this.transition(user, id, 'request_seller', body);
  }

  async assign(user: AuthPrincipal, conversationId: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['adminUserId', 'reason']);
    const adminUserId = optionalText(dto.adminUserId, 80, 'INVALID_ADMIN',
      'معرّف الموظف غير صالح', 'Invalid staff id') ?? user.userId;
    const reason = optionalText(dto.reason, 500, 'INVALID_REASON',
      'السبب غير صالح', 'Invalid reason');
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const conv = await this.lockConversation(tx, conversationId);
      const target = await tx.user.findUnique({ where: { id: adminUserId } });
      if (!target || target.role !== 'admin' || target.adminStatus !== 'active'
        || !['owner', 'support'].includes(target.adminRole ?? '')) {
        throw bad('INVALID_ASSIGNEE',
          'المسند إليه يجب أن يكون موظف دعم أو مالكاً نشطاً',
          'Assignee must be an active support staff member or owner');
      }
      const saved = await tx.supportConversation.update({
        where: { id: conversationId },
        data: {
          assignedAdminUserId: adminUserId,
          version: { increment: 1 }, updatedAt: now,
        },
        include: conversationInclude,
      });
      await this.audit(tx, {
        entityType: 'support_conversation', entityId: conversationId,
        action: 'conversation_assigned', actor: user, reason, now,
        metadata: { assignedAdminUserId: adminUserId },
      });
      if (adminUserId !== user.userId) {
        await this.notify(tx, saved, {
          type: 'support_assigned', titleAr: 'أُسندت إليك محادثة دعم',
          titleEn: 'A support conversation was assigned to you',
          recipients: new Map([[adminUserId, 'admin']]),
          dedupeSuffix: `assigned:${saved.version}`, now,
        });
      }
      void conv;
      return saved;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentConversation(updated, 'admin', 0);
  }

  async inviteSeller(user: AuthPrincipal, conversationId: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['sellerId', 'reason']);
    const sellerId = requiredText(dto.sellerId, 1, 80, 'INVALID_SELLER',
      'معرّف البائع مطلوب', 'Seller id is required');
    const reason = optionalText(dto.reason, 500, 'INVALID_REASON',
      'السبب غير صالح', 'Invalid reason');
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const conv = await this.lockConversation(tx, conversationId);
      this.assertParticipant(user, conv);
      if (!OPEN_STATUSES.includes(conv.status)) {
        throw conflict('CONVERSATION_NOT_OPEN',
          'المحادثة محلولة أو مغلقة؛ أعد فتحها أولاً',
          'Conversation is resolved or closed; reopen it first');
      }
      if (conv.invitedSellerId === sellerId) return conv;
      if (conv.invitedSellerId) {
        throw conflict('SELLER_ALREADY_INVITED',
          'يوجد بائع مدعو أصلاً؛ الإدارة تزيله قبل دعوة غيره',
          'A seller is already invited; admin must remove them first');
      }
      await this.validateSellerInvite(tx, {
        sellerId, orderId: conv.orderId, byRole: user.role,
      });
      const saved = await tx.supportConversation.update({
        where: { id: conversationId },
        data: {
          invitedSellerId: sellerId, sellerInvitedByRole: user.role,
          sellerInvitedAt: now, version: { increment: 1 }, updatedAt: now,
        },
        include: conversationInclude,
      });
      await this.audit(tx, {
        entityType: 'support_conversation', entityId: conversationId,
        action: 'seller_invited', actor: user, reason, now,
        metadata: { sellerId },
      });
      const recipients = await this.recipients(tx, saved,
        { seller: true, customer: user.role !== 'customer', admins: user.role !== 'admin' },
        user.userId);
      await this.notify(tx, saved, {
        type: 'support_seller_invited',
        titleAr: 'دُعي بائع إلى محادثة الدعم',
        titleEn: 'A seller was invited to the support conversation',
        recipients, dedupeSuffix: `invite:${sellerId}:${saved.version}`, now,
      });
      return saved;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentConversation(updated, user.role as Audience, 0);
  }

  async removeSeller(user: AuthPrincipal, conversationId: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason']);
    const reason = reasonOf(dto);
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const conv = await this.lockConversation(tx, conversationId);
      if (!conv.invitedSellerId) {
        throw conflict('NO_SELLER_INVITED', 'لا بائع مدعو في المحادثة',
          'No seller is invited to this conversation');
      }
      const removedSellerId = conv.invitedSellerId;
      const sellerRecipients = await this.recipients(tx, conv, { seller: true });
      const saved = await tx.supportConversation.update({
        where: { id: conversationId },
        data: {
          invitedSellerId: null, sellerInvitedByRole: null,
          sellerInvitedAt: null,
          ...(conv.status === 'WAITING_SELLER'
            ? { status: 'WAITING_ADMIN', awaitingRole: 'admin' } : {}),
          version: { increment: 1 }, updatedAt: now,
        },
        include: conversationInclude,
      });
      await this.audit(tx, {
        entityType: 'support_conversation', entityId: conversationId,
        action: 'seller_removed', actor: user, reason, now,
        metadata: { sellerId: removedSellerId },
      });
      const recipients = await this.recipients(tx, saved, { customer: true });
      for (const [uid, role] of sellerRecipients) recipients.set(uid, role);
      await this.notify(tx, saved, {
        type: 'support_seller_removed',
        titleAr: 'أُزيل البائع من محادثة الدعم',
        titleEn: 'The seller was removed from the support conversation',
        recipients, dedupeSuffix: `remove:${removedSellerId}:${saved.version}`,
        now,
      });
      return saved;
    }, TX_OPTIONS);
    await this.processOutboxInline();
    return this.presentConversation(updated, 'admin', 0);
  }

  async hideMessage(
    user: AuthPrincipal, conversationId: string, messageId: string,
    body: unknown, hide: boolean,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason']);
    const reason = reasonOf(dto);
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const conv = await this.lockConversation(tx, conversationId);
      const msg = await tx.supportMessage.findUnique({
        where: { id: messageId }, include: { attachments: true },
      });
      if (!msg || msg.conversationId !== conversationId) {
        throw notFound('SUPPORT_MESSAGE_NOT_FOUND', 'الرسالة غير موجودة',
          'Message not found');
      }
      if (msg.kind !== 'message') {
        throw bad('MESSAGE_NOT_HIDABLE',
          'الملاحظات الداخلية ورسائل النظام لا تُخفى بهذا المسار',
          'Internal notes and system messages cannot be hidden here');
      }
      if (hide && msg.hiddenAt) return { conv, msg, replay: true };
      if (!hide && !msg.hiddenAt) {
        throw conflict('MESSAGE_NOT_HIDDEN', 'الرسالة ليست مخفية',
          'Message is not hidden');
      }
      const saved = await tx.supportMessage.update({
        where: { id: messageId },
        data: hide
          ? { hiddenAt: now, hiddenByUserId: user.userId, hiddenReason: reason }
          : { hiddenAt: null, hiddenByUserId: null, hiddenReason: null },
        include: { attachments: true },
      });
      await this.audit(tx, {
        entityType: 'support_conversation', entityId: conversationId,
        action: hide ? 'message_hidden' : 'message_restored',
        actor: user, reason, now,
        metadata: { messageId, authorRole: msg.authorRole },
      });
      if (msg.authorUserId !== user.userId) {
        await this.notify(tx, conv, {
          type: hide ? 'support_message_hidden' : 'support_message_restored',
          titleAr: hide
            ? 'أخفت الإدارة رسالة في محادثة الدعم'
            : 'استعادت الإدارة رسالة في محادثة الدعم',
          titleEn: hide ? 'Admin hid a support message' : 'Admin restored a support message',
          recipients: new Map([[msg.authorUserId, msg.authorRole]]),
          dedupeSuffix: `${hide ? 'hide' : 'restore'}:${messageId}:${now.getTime()}`,
          now,
        });
      }
      return { conv, msg: saved, replay: false };
    }, TX_OPTIONS);
    if (!result.replay) await this.processOutboxInline();
    const markers = await this.prisma.supportReadMarker.findMany({
      where: { conversationId },
    });
    return this.presentMessage(result.msg, 'admin', conversationId, markers);
  }

  // ---------- تصعيد داخلي عند تجاوز المهلة ----------

  async runEscalationSweep(
    actor: AuthPrincipal,
    scope: 'all' | 'demo' | 'real' = 'all',
  ) {
    const now = new Date();
    const overdue = await this.prisma.supportConversation.findMany({
      where: {
        status: { in: OPEN_STATUSES },
        responseDueAt: { lt: now },
        // الدفعة 37: نطاق الجدولة بحسب تجريبية العميل صاحب المحادثة.
        ...(scope === 'all'
          ? {}
          : { customer: { isDemo: scope === 'demo' } }),
        OR: [
          { escalatedAt: null },
          { escalatedAt: { lt: this.prisma.supportConversation.fields.responseDueAt } },
        ],
      },
      select: { id: true },
      orderBy: { responseDueAt: 'asc' },
      take: 50,
    }).catch(async () => {
      // مقارنة عمود بعمود قد لا تدعمها نسخة Prisma؛ بديل صريح.
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT c."id" FROM "support_conversations" c
        JOIN "users" u ON u."id" = c."customer_id"
        WHERE c."status" IN ('OPEN','WAITING_CUSTOMER','WAITING_ADMIN','WAITING_SELLER')
          AND c."response_due_at" IS NOT NULL AND c."response_due_at" < ${now}
          AND (c."escalated_at" IS NULL OR c."escalated_at" < c."response_due_at")
          AND (${scope} = 'all' OR u."is_demo" = (${scope} = 'demo'))
        ORDER BY c."response_due_at" ASC LIMIT 50`;
      return rows;
    });
    const escalatedIds: string[] = [];
    for (const { id } of overdue) {
      const done = await this.prisma.$transaction(async (tx) => {
        const conv = await this.lockConversation(tx, id);
        if (!OPEN_STATUSES.includes(conv.status) || !conv.responseDueAt
          || conv.responseDueAt.getTime() >= now.getTime()) return false;
        if (conv.escalatedAt
          && conv.escalatedAt.getTime() >= conv.responseDueAt.getTime()) {
          return false;
        }
        const saved = await tx.supportConversation.update({
          where: { id },
          data: {
            escalatedAt: now, escalationLevel: { increment: 1 },
            priority: 'high', version: { increment: 1 }, updatedAt: now,
          },
          include: conversationInclude,
        });
        await this.audit(tx, {
          entityType: 'support_conversation', entityId: id,
          action: 'conversation_escalated', actor, now,
          fromStatus: conv.status, toStatus: saved.status,
          reason: 'تجاوز مهلة الرد المضبوطة في سياسة الدعم',
          metadata: {
            awaitingRole: conv.awaitingRole,
            responseDueAt: conv.responseDueAt.toISOString(),
            escalationLevel: saved.escalationLevel,
          },
        });
        const recipients = await this.recipients(tx, saved, { admins: true });
        await this.notify(tx, saved, {
          type: 'support_escalated',
          titleAr: 'تصعيد داخلي: محادثة دعم تجاوزت مهلة الرد',
          titleEn: 'Internal escalation: support conversation overdue',
          recipients,
          dedupeSuffix: `escalated:${conv.responseDueAt.getTime()}`,
          now,
        });
        return true;
      }, TX_OPTIONS);
      if (done) escalatedIds.push(id);
    }
    if (escalatedIds.length > 0) await this.processOutboxInline();
    return { escalatedCount: escalatedIds.length, conversationIds: escalatedIds, scope };
  }

  // ---------- قوالب رد ----------

  private presentTemplate(t: {
    id: string; titleAr: string; bodyAr: string; category: string | null;
    isActive: boolean; isDemo: boolean; sortOrder: number; version: number;
    createdAt: Date; updatedAt: Date;
  }) {
    return {
      id: t.id, titleAr: t.titleAr, bodyAr: t.bodyAr, category: t.category,
      isActive: t.isActive, isDemo: t.isDemo, sortOrder: t.sortOrder,
      version: t.version,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async listTemplates(query: Record<string, string | undefined>) {
    const where: Prisma.SupportTemplateWhereInput = {};
    if (query.active === 'true') where.isActive = true;
    if (query.active === 'false') where.isActive = false;
    if (query.category) where.category = query.category;
    const rows = await this.prisma.supportTemplate.findMany({
      where, orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }], take: 200,
    });
    return rows.map((t) => this.presentTemplate(t));
  }

  private templateFields(dto: Record<string, unknown>, partial: boolean) {
    const data: Prisma.SupportTemplateUpdateInput = {};
    if (!partial || dto.titleAr !== undefined) {
      data.titleAr = requiredText(dto.titleAr, 2, 120, 'INVALID_TEMPLATE_TITLE',
        'عنوان القالب مطلوب (2-120 حرفاً)', 'Template title is required (2-120 chars)');
    }
    if (!partial || dto.bodyAr !== undefined) {
      data.bodyAr = requiredText(dto.bodyAr, 2, MAX_BODY, 'INVALID_TEMPLATE_BODY',
        `نص القالب مطلوب وبحد أقصى ${MAX_BODY} حرف`, `Template body is required, max ${MAX_BODY} chars`);
    }
    if (dto.category !== undefined) {
      data.category = dto.category === null ? null
        : enumOf(dto.category, SUPPORT_CATEGORIES, 'INVALID_CATEGORY',
            'فئة القالب غير صالحة', 'Invalid template category');
    }
    if (dto.sortOrder !== undefined) {
      const n = intOf(dto.sortOrder, 'INVALID_SORT_ORDER',
        'ترتيب القالب غير صالح', 'Invalid sort order');
      if (n < 0 || n > 10000) throw bad('INVALID_SORT_ORDER', 'ترتيب القالب غير صالح', 'Invalid sort order');
      data.sortOrder = n;
    }
    return data;
  }

  async createTemplate(user: AuthPrincipal, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['titleAr', 'bodyAr', 'category', 'sortOrder']);
    const fields = this.templateFields(dto, false);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await tx.supportTemplate.create({
        data: {
          id: randomUUID(),
          titleAr: fields.titleAr as string,
          bodyAr: fields.bodyAr as string,
          category: (fields.category as string | null | undefined) ?? null,
          sortOrder: (fields.sortOrder as number | undefined) ?? 0,
          isActive: true, isDemo: false,
          createdByUserId: user.userId, updatedByUserId: user.userId,
          createdAt: now, updatedAt: now,
        },
      });
      await this.audit(tx, {
        entityType: 'support_template', entityId: row.id,
        action: 'template_created', actor: user, now,
        metadata: { titleAr: row.titleAr },
      });
      return row;
    }, TX_OPTIONS);
    return this.presentTemplate(saved);
  }

  /**
   * الدفعة 149: نسخ قالب رد دعم بعنوان جديد
   * معطَّلاً. فحص الكود: إنشاء/تعديل/تفعيل/
   * تعطيل قالب قائمة ونسخه غائب فبُني لتجديد
   * رد موسمي بلا إعادة إدخال. جسم صارم
   * {titleAr, reason} بسبب إلزامي وعنوان مختلف غير
   * مستخدم في أي قالب فإعادة الإرسال 409
   * بلا نسخة ثانية. النسخة معطَّلة دائماً
   * بنفس النص والفئة والترتيب ووسم
   * التجريبي فلا رد صامت قبل مراجعتها
   * وتفعيلها صراحة، وتدقيق
   * template_duplicated بمعرّف المصدر وسبب
   * موثق بلا عنوان أو نص، داخل معاملة
   * النسخ نفسها وقفل قوالب يسلسل التزامن.
   */
  async duplicateTemplate(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['titleAr', 'reason']);
    const titleAr = requiredText(dto.titleAr, 2, 120, 'INVALID_TEMPLATE_TITLE',
      'عنوان القالب مطلوب (2-120 حرفاً)', 'Template title is required (2-120 chars)');
    const reason = reasonOf(dto);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'support-templates'}))`;
      const source = await tx.supportTemplate.findUnique({ where: { id } });
      if (!source) throw notFound('TEMPLATE_NOT_FOUND', 'قالب الرد غير موجود', 'Reply template not found');
      const taken = await tx.supportTemplate.findFirst({
        where: { titleAr }, select: { id: true },
      });
      if (taken) {
        throw conflict('TEMPLATE_TITLE_TAKEN',
          'عنوان القالب مستخدم؛ اختر عنواناً مختلفاً',
          'Template title already used; choose a different title');
      }
      const row = await tx.supportTemplate.create({
        data: {
          id: randomUUID(), titleAr,
          bodyAr: source.bodyAr, category: source.category,
          sortOrder: source.sortOrder,
          isActive: false, isDemo: source.isDemo,
          createdByUserId: user.userId, updatedByUserId: user.userId,
          createdAt: now, updatedAt: now,
        },
      });
      await this.audit(tx, {
        entityType: 'support_template', entityId: row.id,
        action: 'template_duplicated', actor: user, reason, now,
        fromStatus: source.isActive ? 'active' : 'inactive',
        toStatus: 'inactive',
        metadata: {
          sourceTemplateId: source.id, category: source.category,
          isDemo: source.isDemo,
        },
      });
      return row;
    }, TX_OPTIONS);
    return { template: this.presentTemplate(saved), sourceId: id };
  }

  async updateTemplate(user: AuthPrincipal, id: string, body: unknown) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['titleAr', 'bodyAr', 'category', 'sortOrder', 'reason']);
    const reason = reasonOf(dto);
    const fields = this.templateFields(dto, true);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.supportTemplate.findUnique({ where: { id } });
      if (!existing) throw notFound('TEMPLATE_NOT_FOUND', 'قالب الرد غير موجود', 'Reply template not found');
      const row = await tx.supportTemplate.update({
        where: { id },
        data: {
          ...fields, isDemo: false, updatedByUserId: user.userId,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await this.audit(tx, {
        entityType: 'support_template', entityId: id,
        action: 'template_updated', actor: user, reason, now,
      });
      return row;
    }, TX_OPTIONS);
    return this.presentTemplate(saved);
  }

  async setTemplateActive(
    user: AuthPrincipal, id: string, body: unknown, active: boolean,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['reason']);
    const reason = reasonOf(dto);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.supportTemplate.findUnique({ where: { id } });
      if (!existing) throw notFound('TEMPLATE_NOT_FOUND', 'قالب الرد غير موجود', 'Reply template not found');
      const row = await tx.supportTemplate.update({
        where: { id },
        data: {
          isActive: active, updatedByUserId: user.userId,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await this.audit(tx, {
        entityType: 'support_template', entityId: id,
        action: active ? 'template_activated' : 'template_deactivated',
        actor: user, reason, now,
        fromStatus: existing.isActive ? 'active' : 'inactive',
        toStatus: active ? 'active' : 'inactive',
      });
      return row;
    }, TX_OPTIONS);
    return this.presentTemplate(saved);
  }

  // ---------- صور أدلة خاصة موقعة ----------

  async createAttachmentIntent(
    user: AuthPrincipal, conversationId: string, body: unknown,
  ) {
    const dto = isRecord(body) ? body : {};
    rejectUnknown(dto, ['declaredSizeBytes', 'declaredMimeType']);
    const declaredSizeBytes = intOf(dto.declaredSizeBytes,
      'INVALID_ATTACHMENT_SIZE', 'حجم الصورة المعلن غير صالح',
      'Declared image size is invalid');
    if (declaredSizeBytes <= 0 || declaredSizeBytes > MAX_IMAGE_BYTES) {
      throw bad('ATTACHMENT_TOO_LARGE',
        `حجم الصورة يتجاوز الحد الأقصى ${MAX_IMAGE_BYTES / (1024 * 1024)} ميغابايت`,
        `Image exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`,
        HttpStatus.PAYLOAD_TOO_LARGE);
    }
    const declaredMimeType = requiredText(dto.declaredMimeType, 1, 64,
      'INVALID_ATTACHMENT_TYPE', 'نوع الصورة مطلوب', 'Image type is required');
    if (!(ALLOWED_IMAGE_MIME as readonly string[]).includes(declaredMimeType)) {
      throw bad('UNSUPPORTED_IMAGE_TYPE',
        'صور الدعم المسموحة JPEG وPNG وWebP فقط',
        'Only JPEG, PNG and WebP support images are allowed');
    }
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      const conv = await this.lockConversation(tx, conversationId);
      this.assertParticipant(user, conv);
      if (!OPEN_STATUSES.includes(conv.status)) {
        throw conflict('CONVERSATION_NOT_OPEN',
          'المحادثة محلولة أو مغلقة؛ أعد فتحها قبل إرفاق صورة',
          'Conversation is resolved or closed; reopen it before attaching');
      }
      const policy = await this.loadPolicy(tx);
      const count = await tx.supportAttachment.count({
        where: {
          conversationId,
          status: { in: ['pending_upload', 'uploaded'] },
        },
      });
      if (count >= policy.maxAttachmentsPerConversation) {
        throw conflict('ATTACHMENT_LIMIT_REACHED',
          `الحد الأقصى ${policy.maxAttachmentsPerConversation} صورة في المحادثة`,
          `At most ${policy.maxAttachmentsPerConversation} images per conversation`);
      }
      const attachmentId = randomUUID();
      const signed = this.signing.signUpload({
        attachmentId, conversationId, uploaderUserId: user.userId,
        declaredSizeBytes, declaredMimeType,
      });
      await tx.supportAttachment.create({
        data: {
          id: attachmentId, conversationId,
          uploaderUserId: user.userId, uploaderRole: user.role,
          status: 'pending_upload', declaredSizeBytes, declaredMimeType,
          expiresAt: signed.expiresAt, createdAt: now, updatedAt: now,
        },
      });
      return { attachmentId, ...signed };
    }, TX_OPTIONS);
    return {
      attachmentId: created.attachmentId,
      uploadUrl: `/support-attachments/upload/${encodeURIComponent(created.token)}`,
      expiresAt: created.expiresAt.toISOString(),
      maxSizeBytes: MAX_IMAGE_BYTES,
    };
  }

  async completeAttachmentUpload(
    token: string, buffer: Buffer, contentType?: string,
  ) {
    const payload = this.signing.verifyUpload(token);
    if (buffer.length !== payload.declaredSizeBytes) {
      throw bad('ATTACHMENT_SIZE_MISMATCH',
        'حجم الملف المرفوع لا يطابق الحجم المعلن',
        'Uploaded file size does not match the declared size');
    }
    if (contentType
      && contentType.split(';')[0].trim() !== payload.declaredMimeType) {
      throw bad('IMAGE_MIME_MISMATCH',
        'نوع الصورة المعلن لا يطابق محتواها الحقيقي',
        'Declared image type does not match its real content');
    }
    const existing = await this.prisma.supportAttachment.findUnique({
      where: { id: payload.attachmentId },
    });
    if (!existing || existing.uploaderUserId !== payload.uploaderUserId
      || existing.conversationId !== payload.conversationId) {
      throw notFound('ATTACHMENT_NOT_FOUND', 'الصورة غير موجودة',
        'Attachment not found');
    }
    if (existing.status === 'uploaded') {
      return { id: existing.id, status: existing.status, alreadyUploaded: true };
    }
    if (existing.status !== 'pending_upload'
      || existing.expiresAt.getTime() <= Date.now()) {
      throw conflict('ATTACHMENT_INTENT_EXPIRED',
        'انتهت نية رفع الصورة، اطلب رابطاً جديداً',
        'Image upload intent expired; request a new link');
    }
    const quarantineKey = `quarantine/${randomUUID()}.bin`;
    await this.storage.put(quarantineKey, buffer);
    try {
      const processed = await processProductImage(buffer, payload.declaredMimeType);
      const originalSha256 = createHash('sha256').update(buffer).digest('hex');
      const storageKey = `support/${randomUUID()}.${processed.extension}`;
      await this.storage.put(storageKey, processed.original);
      const now = new Date();
      try {
        const saved = await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`
            SELECT "id" FROM "support_attachments"
            WHERE "id" = ${payload.attachmentId} FOR UPDATE`;
          const row = await tx.supportAttachment.findUniqueOrThrow({
            where: { id: payload.attachmentId },
          });
          if (row.status === 'uploaded') return row;
          if (row.status !== 'pending_upload') {
            throw conflict('ATTACHMENT_INTENT_EXPIRED',
              'انتهت نية رفع الصورة', 'Image upload intent expired');
          }
          const duplicate = await tx.supportAttachment.findFirst({
            where: {
              conversationId: row.conversationId, originalSha256,
              status: 'uploaded', id: { not: row.id },
            },
            select: { id: true },
          });
          if (duplicate) {
            throw conflict('ATTACHMENT_DUPLICATE',
              'هذه الصورة مرفوعة أصلاً في المحادثة نفسها',
              'This image is already uploaded to the same conversation');
          }
          const updated = await tx.supportAttachment.update({
            where: { id: row.id },
            data: {
              status: 'uploaded', storageKey,
              mimeType: processed.mimeType,
              sizeBytes: processed.original.length,
              width: processed.width, height: processed.height,
              originalSha256, sha256: processed.sha256,
              uploadedAt: now, updatedAt: now,
            },
          });
          await this.audit(tx, {
            entityType: 'support_conversation',
            entityId: row.conversationId,
            action: 'attachment_uploaded',
            actor: { userId: row.uploaderUserId, role: row.uploaderRole },
            now,
            metadata: {
              attachmentId: row.id, mimeType: processed.mimeType,
              sizeBytes: processed.original.length,
            },
          });
          return updated;
        }, TX_OPTIONS);
        if (saved.storageKey !== storageKey) {
          await this.storage.delete(storageKey).catch(() => undefined);
        }
        return {
          id: saved.id, status: saved.status, mimeType: saved.mimeType,
          sizeBytes: saved.sizeBytes, width: saved.width,
          height: saved.height,
        };
      } catch (error) {
        await this.storage.delete(storageKey).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      const code = (error as { response?: { code?: string } })?.response?.code;
      if (code && ['INVALID_IMAGE_CONTENT', 'UNSUPPORTED_IMAGE_TYPE',
        'IMAGE_MIME_MISMATCH', 'ANIMATED_IMAGE_NOT_ALLOWED',
        'IMAGE_DIMENSIONS_TOO_LARGE', 'EMPTY_IMAGE'].includes(code)) {
        await this.prisma.supportAttachment.updateMany({
          where: { id: payload.attachmentId, status: 'pending_upload' },
          data: { status: 'scan_rejected', updatedAt: new Date() },
        }).catch(() => undefined);
      }
      throw error;
    } finally {
      await this.storage.delete(quarantineKey).catch(() => undefined);
    }
  }

  async getAttachmentContent(attachmentId: string, token: string) {
    const payload = this.signing.verifyView(token);
    if (payload.attachmentId !== attachmentId) {
      throw bad('INVALID_SUPPORT_TOKEN', 'رابط صورة الدعم غير صالح',
        'Support image link is invalid', HttpStatus.FORBIDDEN);
    }
    const row = await this.prisma.supportAttachment.findUnique({
      where: { id: attachmentId },
      include: { message: { select: { hiddenAt: true } } },
    });
    if (!row || row.status !== 'uploaded' || !row.storageKey
      || row.conversationId !== payload.conversationId) {
      throw notFound('ATTACHMENT_NOT_FOUND', 'الصورة غير موجودة',
        'Attachment not found');
    }
    // رسالة مخفية: صورها لا تُعرض لغير الإدارة حتى برابط موقّع قديم.
    if (row.message?.hiddenAt && payload.audience !== 'admin') {
      throw notFound('ATTACHMENT_NOT_FOUND', 'الصورة غير موجودة',
        'Attachment not found');
    }
    const data = await this.storage.get(row.storageKey);
    return { data, mimeType: row.mimeType ?? 'application/octet-stream' };
  }

  async cleanupAttachments(user: AuthPrincipal) {
    const now = new Date();
    const expired = await this.prisma.supportAttachment.updateMany({
      where: { status: 'pending_upload', expiresAt: { lt: now } },
      data: { status: 'expired', updatedAt: now },
    });
    await this.prisma.$transaction(async (tx) => {
      await this.audit(tx, {
        entityType: 'support_attachment', entityId: 'cleanup',
        action: 'attachments_cleanup', actor: user, now,
        metadata: { expiredCount: expired.count },
      });
    }, TX_OPTIONS);
    return { expiredCount: expired.count };
  }
}
