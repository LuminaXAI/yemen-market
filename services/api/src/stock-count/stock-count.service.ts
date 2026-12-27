import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { DeliveryService } from '../delivery/delivery.service';
import { applyStockAlertTransitions } from '../inventory/stock-alerts';
import {
  captureFavoriteStockBefore,
  enqueueFavoriteBackInStockTransitions,
} from '../discovery/favorite-alerts';

/**
 * الدفعة 58: جرد مخزون البائع وتسوية الفروقات (cycle count).
 *
 * جلسة بلقطة نظامية ثابتة لكل سطر (منتج/متغير/SKU/أسماء/مخزون
 * نظامي) وقت الإنشاء، عدّ فعلي جزئي آمن، فروقات محسوبة خادمياً،
 * وحالات صارمة draft/counting/ready/applied/cancelled. التطبيق
 * معاملة PostgreSQL واحدة: قفل جلسة ← قفل بائع ← لقطة مفضلة
 * (D70) ← صفوف متغيرات مرتبة؛ أي تغيّر مخزون أو حذف/أرشفة/
 * تعطيل منذ اللقطة يرفض التطبيق كاملاً 409 بقائمة تعارضات بلا
 * أي أثر، فلا تُطمس حركة وسيطة (طلب/إلغاء/تعديل) صامتاً.
 * إعادة لقطة صريحة تحدّث الأساس وتحفظ المعدود بالمتغير.
 * عند النجاح يُضبط المخزون إلى المعدود وتُكتب حركات مدققة
 * بمرجع الجلسة لكل فرق غير صفري، وتدقيق يدخل الموحد، وتنبيهات
 * انخفاض/نفاد/عودة ومفضلة 0 إلى >0 بآلياتها القائمة بلا تكرار.
 * حدود تشغيلية معلنة (500 سطر، 5 جلسات مفتوحة، عدّ حتى مليون)
 * ليست أرقاماً تجارية. لا fallback ذاكري.
 */

const TX = { maxWait: 30_000, timeout: 30_000 };
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
export const STOCK_COUNT_MAX_LINES = 500;
export const STOCK_COUNT_MAX_OPEN = 5;
export const STOCK_COUNT_MAX_QUANTITY = 1_000_000;
const OPEN_STATUSES = ['draft', 'counting', 'ready'];
const ALL_STATUSES = [...OPEN_STATUSES, 'applied', 'cancelled'];

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string, extra?: object) {
  return new HttpException(
    { code, messageAr: ar, messageEn: en, ...(extra ?? {}) },
    HttpStatus.CONFLICT,
  );
}
function forbidden(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}
function notFound() {
  return bilingualError(
    HttpStatus.NOT_FOUND, 'STOCK_COUNT_NOT_FOUND',
    'جلسة الجرد غير موجودة', 'Stock count session not found',
  );
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function bodyObject(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) return {};
  if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
  return body;
}
function rejectUnknown(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function optKey(body: Record<string, unknown>): string | undefined {
  const v = body.idempotencyKey;
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !IDEMPOTENCY_PATTERN.test(v)) {
    throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار غير صالح', 'Invalid idempotency key');
  }
  return v;
}
function optText(
  body: Record<string, unknown>, field: string,
): string | undefined {
  const v = body[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v.trim().length === 0
    || v.trim().length > 500 || /[<>]/.test(v)) {
    throw bad('INVALID_TEXT', `${field} نص حتى 500 حرف بلا وسوم`, `${field} must be text up to 500 chars without tags`);
  }
  return v.trim();
}
function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
function isQuantity(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 0
    && (v as number) <= STOCK_COUNT_MAX_QUANTITY;
}

interface SnapshotRow {
  variant_id: string; product_id: string; product_sku: string;
  variant_sku: string; product_name_ar: string; product_name_en: string;
  variant_name_ar: string; variant_name_en: string; stock: number;
}
interface CurrentRow {
  variant_id: string; stock: number; is_active: boolean;
  variant_deleted_at: Date | null; product_deleted_at: Date | null;
  product_archived_at: Date | null;
}
type Db = Prisma.TransactionClient | PrismaService;

function conflictReason(row: CurrentRow | undefined, systemQuantity: number): string | null {
  if (!row) return 'variant_missing';
  if (row.variant_deleted_at) return 'variant_deleted';
  if (row.product_deleted_at) return 'product_deleted';
  if (row.product_archived_at) return 'product_archived';
  if (!row.is_active) return 'variant_inactive';
  if (row.stock !== systemQuantity) return 'stock_changed';
  return null;
}

@Injectable()
export class StockCountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: DeliveryService,
  ) {}

  private requireSeller(user: AuthPrincipal): string {
    if (!user.sellerId) {
      throw forbidden('SELLER_STORE_MISSING',
        'حساب البائع غير مرتبط بمتجر', 'Seller account is not linked to a store');
    }
    return user.sellerId;
  }

  private async lockSeller(tx: Prisma.TransactionClient, sellerId: string) {
    const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT "id", "status" FROM "sellers" WHERE "id" = ${sellerId} FOR UPDATE`;
    return rows[0] ?? null;
  }

  private requireActive(status: string | undefined): void {
    if (status !== 'active') {
      throw forbidden('SELLER_SUSPENDED',
        'متجرك موقوف مؤقتاً من الإدارة، لا يمكن إنشاء جرد أو تطبيقه حتى إعادة التفعيل',
        'Your store is suspended by admin; stock counts cannot be created or applied until reactivation');
    }
  }

  private async lockSession(tx: Prisma.TransactionClient, id: string, sellerId: string) {
    const rows = await tx.$queryRaw<Array<{ id: string; seller_id: string }>>`
      SELECT "id", "seller_id" FROM "stock_count_sessions"
      WHERE "id" = ${id} FOR UPDATE`;
    if (!rows[0] || rows[0].seller_id !== sellerId) throw notFound();
    return tx.stockCountSession.findUniqueOrThrow({ where: { id } });
  }

  /** لقطة المتغيرات القابلة للجرد مقفلة الصفوف ومرتبة بالمعرّف. */
  private async snapshotRows(
    tx: Prisma.TransactionClient,
    sellerId: string,
    scope: string,
    productIds: string[],
  ): Promise<SnapshotRow[]> {
    if (scope === 'products') {
      return tx.$queryRaw<SnapshotRow[]>`
        SELECT v."id" AS variant_id, v."product_id", p."sku" AS product_sku,
               v."sku" AS variant_sku, p."name_ar" AS product_name_ar,
               p."name_en" AS product_name_en, v."name_ar" AS variant_name_ar,
               v."name_en" AS variant_name_en, v."stock"
        FROM "product_variants" v
        JOIN "products" p ON p."id" = v."product_id"
        WHERE v."seller_id" = ${sellerId} AND v."is_active"
          AND v."deleted_at" IS NULL AND p."deleted_at" IS NULL
          AND p."archived_at" IS NULL
          AND v."product_id" IN (${Prisma.join(productIds)})
        ORDER BY v."id" ASC FOR UPDATE OF v`;
    }
    return tx.$queryRaw<SnapshotRow[]>`
      SELECT v."id" AS variant_id, v."product_id", p."sku" AS product_sku,
             v."sku" AS variant_sku, p."name_ar" AS product_name_ar,
             p."name_en" AS product_name_en, v."name_ar" AS variant_name_ar,
             v."name_en" AS variant_name_en, v."stock"
      FROM "product_variants" v
      JOIN "products" p ON p."id" = v."product_id"
      WHERE v."seller_id" = ${sellerId} AND v."is_active"
        AND v."deleted_at" IS NULL AND p."deleted_at" IS NULL
        AND p."archived_at" IS NULL
      ORDER BY v."id" ASC FOR UPDATE OF v`;
  }

  private async currentRows(db: Db, variantIds: string[]): Promise<Map<string, CurrentRow>> {
    if (variantIds.length === 0) return new Map();
    const rows = await db.$queryRaw<CurrentRow[]>`
      SELECT v."id" AS variant_id, v."stock", v."is_active",
             v."deleted_at" AS variant_deleted_at,
             p."deleted_at" AS product_deleted_at,
             p."archived_at" AS product_archived_at
      FROM "product_variants" v
      JOIN "products" p ON p."id" = v."product_id"
      WHERE v."id" IN (${Prisma.join(variantIds)})`;
    return new Map(rows.map((r) => [r.variant_id, r]));
  }

  private summaryOf(lines: Array<{ systemQuantity: number; countedQuantity: number | null }>) {
    let counted = 0; let matched = 0; let shortage = 0; let surplus = 0;
    let shortageUnits = 0; let surplusUnits = 0;
    for (const l of lines) {
      if (l.countedQuantity === null) continue;
      counted++;
      const diff = l.countedQuantity - l.systemQuantity;
      if (diff === 0) matched++;
      else if (diff < 0) { shortage++; shortageUnits += -diff; }
      else { surplus++; surplusUnits += diff; }
    }
    return {
      totalLines: lines.length,
      countedLines: counted,
      uncountedLines: lines.length - counted,
      matchedLines: matched,
      shortageLines: shortage,
      surplusLines: surplus,
      shortageUnits,
      surplusUnits,
      netDifferenceUnits: surplusUnits - shortageUnits,
    };
  }

  private statusOf(lines: Array<{ countedQuantity: number | null }>): string {
    const counted = lines.filter((l) => l.countedQuantity !== null).length;
    if (counted === 0) return 'draft';
    if (counted === lines.length) return 'ready';
    return 'counting';
  }

  private async present(db: Db, sessionId: string, replayed = false) {
    const session = await db.stockCountSession.findUniqueOrThrow({
      where: { id: sessionId },
      include: { lines: { orderBy: { seq: 'asc' } } },
    });
    const current = await this.currentRows(
      db, session.lines.map((l) => l.variantId));
    const open = OPEN_STATUSES.includes(session.status);
    const lines = session.lines.map((l) => {
      const cur = current.get(l.variantId);
      const reason = open ? conflictReason(cur, l.systemQuantity) : null;
      return {
        id: l.id, productId: l.productId, variantId: l.variantId,
        productSku: l.productSku, variantSku: l.variantSku,
        productNameAr: l.productNameAr, productNameEn: l.productNameEn,
        variantNameAr: l.variantNameAr, variantNameEn: l.variantNameEn,
        systemQuantity: l.systemQuantity,
        countedQuantity: l.countedQuantity,
        difference: l.countedQuantity === null
          ? null : l.countedQuantity - l.systemQuantity,
        countedAt: l.countedAt?.toISOString() ?? null,
        currentStock: cur ? cur.stock : null,
        conflict: reason
          ? { reason, currentStock: cur ? cur.stock : null }
          : null,
      };
    });
    return {
      id: session.id, sellerId: session.sellerId, scope: session.scope,
      productIds: session.productIds, status: session.status,
      note: session.note, version: session.version, replayed,
      snapshotAt: session.snapshotAt.toISOString(),
      summary: {
        ...this.summaryOf(session.lines),
        conflictLines: lines.filter((l) => l.conflict).length,
      },
      limits: {
        maxLines: STOCK_COUNT_MAX_LINES,
        maxOpenSessions: STOCK_COUNT_MAX_OPEN,
        maxQuantity: STOCK_COUNT_MAX_QUANTITY,
      },
      appliedAt: session.appliedAt?.toISOString() ?? null,
      appliedResult: session.appliedResult ?? null,
      cancelledAt: session.cancelledAt?.toISOString() ?? null,
      cancelReason: session.cancelReason,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
      lines,
    };
  }

  private async audit(
    tx: Prisma.TransactionClient,
    input: {
      sessionId: string; sellerId: string; action: string;
      user: AuthPrincipal; fromStatus?: string | null;
      toStatus?: string | null; reason?: string | null;
      metadata?: Record<string, unknown>; now: Date;
    },
  ) {
    await tx.stockCountAuditLog.create({
      data: {
        id: randomUUID(), sessionId: input.sessionId,
        sellerId: input.sellerId, action: input.action,
        actorUserId: input.user.userId, actorRole: input.user.role,
        fromStatus: input.fromStatus ?? null,
        toStatus: input.toStatus ?? null,
        reason: input.reason ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        at: input.now,
      },
    });
  }

  async create(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    const dto = bodyObject(body);
    rejectUnknown(dto, ['scope', 'productIds', 'note', 'idempotencyKey']);
    const scope = dto.scope ?? 'all';
    if (scope !== 'all' && scope !== 'products') {
      throw bad('INVALID_SCOPE', 'النطاق all أو products', 'Scope must be all or products');
    }
    let productIds: string[] = [];
    if (scope === 'products') {
      if (!Array.isArray(dto.productIds) || dto.productIds.length === 0
        || dto.productIds.length > 100
        || dto.productIds.some((p) => typeof p !== 'string' || !p || p.length > 128)) {
        throw bad('INVALID_PRODUCT_IDS',
          'productIds قائمة 1 إلى 100 معرّف منتج', 'productIds must be 1 to 100 product ids');
      }
      productIds = [...new Set(dto.productIds as string[])].sort();
      if (productIds.length !== (dto.productIds as string[]).length) {
        throw bad('INVALID_PRODUCT_IDS', 'معرّفات منتجات مكررة', 'Duplicate product ids');
      }
    } else if (dto.productIds !== undefined) {
      throw bad('INVALID_PRODUCT_IDS',
        'productIds مع نطاق products فقط', 'productIds only with products scope');
    }
    const note = optText(dto, 'note');
    const key = optKey(dto);
    const requestHash = sha256(JSON.stringify({ scope, productIds, note: note ?? null }));
    const now = new Date();
    const sessionId = await this.prisma.$transaction(async (tx) => {
      const seller = await this.lockSeller(tx, sellerId);
      this.requireActive(seller?.status);
      if (key) {
        const existing = await tx.stockCountSession.findUnique({
          where: { sellerId_createIdempotencyKey: { sellerId, createIdempotencyKey: key } },
        });
        if (existing) {
          if (existing.createRequestHash !== requestHash) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم لطلب إنشاء مختلف',
              'Idempotency key already used for a different create request');
          }
          return { id: existing.id, replayed: true };
        }
      }
      const openCount = await tx.stockCountSession.count({
        where: { sellerId, status: { in: OPEN_STATUSES } },
      });
      if (openCount >= STOCK_COUNT_MAX_OPEN) {
        throw conflict('STOCK_COUNT_OPEN_LIMIT',
          `لديك ${STOCK_COUNT_MAX_OPEN} جلسات جرد مفتوحة؛ طبّق أو ألغِ واحدة أولاً`,
          `You already have ${STOCK_COUNT_MAX_OPEN} open stock counts; apply or cancel one first`);
      }
      if (scope === 'products') {
        const products = await tx.product.findMany({
          where: { id: { in: productIds } },
          select: { id: true, sellerId: true, deletedAt: true, archivedAt: true },
        });
        if (products.length !== productIds.length
          || products.some((p) => p.sellerId !== sellerId)) {
          throw bilingualError(HttpStatus.NOT_FOUND, 'PRODUCT_NOT_FOUND',
            'منتج غير موجود', 'Product not found');
        }
        const ineligible = products
          .filter((p) => p.deletedAt || p.archivedAt).map((p) => p.id);
        if (ineligible.length > 0) {
          throw conflict('PRODUCT_NOT_COUNTABLE',
            'منتج محذوف أو مؤرشف لا يدخل الجرد',
            'Deleted or archived products cannot be counted',
            { productIds: ineligible });
        }
      }
      const rows = await this.snapshotRows(tx, sellerId, scope, productIds);
      if (rows.length === 0) {
        throw conflict('STOCK_COUNT_EMPTY_SCOPE',
          'لا متغيرات نشطة قابلة للجرد في هذا النطاق',
          'No active countable variants in this scope');
      }
      if (rows.length > STOCK_COUNT_MAX_LINES) {
        throw conflict('STOCK_COUNT_TOO_MANY_LINES',
          `النطاق فيه ${rows.length} سطراً والحد ${STOCK_COUNT_MAX_LINES}؛ اختر مجموعة منتجات أصغر`,
          `Scope has ${rows.length} lines, limit is ${STOCK_COUNT_MAX_LINES}; choose fewer products`,
          { lineCount: rows.length, maxLines: STOCK_COUNT_MAX_LINES });
      }
      const id = randomUUID();
      await tx.stockCountSession.create({
        data: {
          id, sellerId, createdByUserId: user.userId, scope,
          productIds: productIds as Prisma.InputJsonValue,
          status: 'draft', note: note ?? null, version: 0,
          snapshotAt: now, createIdempotencyKey: key ?? null,
          createRequestHash: key ? requestHash : null,
          createdAt: now, updatedAt: now,
        },
      });
      await tx.stockCountLine.createMany({
        data: rows.map((r) => ({
          id: randomUUID(), sessionId: id, productId: r.product_id,
          variantId: r.variant_id, productSku: r.product_sku,
          variantSku: r.variant_sku, productNameAr: r.product_name_ar,
          productNameEn: r.product_name_en, variantNameAr: r.variant_name_ar,
          variantNameEn: r.variant_name_en, systemQuantity: r.stock,
          createdAt: now, updatedAt: now,
        })),
      });
      await this.audit(tx, {
        sessionId: id, sellerId, action: 'created', user,
        toStatus: 'draft', reason: note ?? null,
        metadata: { scope, lineCount: rows.length }, now,
      });
      return { id, replayed: false };
    }, TX);
    return this.present(this.prisma, sessionId.id, sessionId.replayed);
  }

  async list(user: AuthPrincipal, query: { status?: string; limit?: string }) {
    const sellerId = this.requireSeller(user);
    if (query.status !== undefined && !ALL_STATUSES.includes(query.status)) {
      throw bad('INVALID_STATUS', 'حالة جرد غير صالحة', 'Invalid stock count status');
    }
    const limitRaw = query.limit ?? '20';
    if (!/^\d+$/.test(limitRaw)) {
      throw bad('INVALID_LIMIT', 'limit عدد صحيح', 'limit must be an integer');
    }
    const limit = Math.min(50, Math.max(1, Number(limitRaw)));
    const sessions = await this.prisma.stockCountSession.findMany({
      where: { sellerId, ...(query.status ? { status: query.status } : {}) },
      include: {
        lines: { select: { systemQuantity: true, countedQuantity: true } },
      },
      orderBy: { seq: 'desc' }, take: limit,
    });
    return {
      data: sessions.map((s) => ({
        id: s.id, scope: s.scope, productIds: s.productIds,
        status: s.status, note: s.note, version: s.version,
        snapshotAt: s.snapshotAt.toISOString(),
        summary: this.summaryOf(s.lines),
        appliedAt: s.appliedAt?.toISOString() ?? null,
        cancelledAt: s.cancelledAt?.toISOString() ?? null,
        cancelReason: s.cancelReason,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      })),
      meta: {
        count: sessions.length,
        limits: {
          maxLines: STOCK_COUNT_MAX_LINES,
          maxOpenSessions: STOCK_COUNT_MAX_OPEN,
          maxQuantity: STOCK_COUNT_MAX_QUANTITY,
        },
      },
    };
  }

  async get(user: AuthPrincipal, id: string) {
    const sellerId = this.requireSeller(user);
    const session = await this.prisma.stockCountSession.findUnique({
      where: { id }, select: { sellerId: true },
    });
    if (!session || session.sellerId !== sellerId) throw notFound();
    return this.present(this.prisma, id);
  }

  async updateCounts(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.requireSeller(user);
    const dto = bodyObject(body);
    rejectUnknown(dto, ['lines', 'expectedVersion']);
    if (!Array.isArray(dto.lines) || dto.lines.length === 0
      || dto.lines.length > STOCK_COUNT_MAX_LINES) {
      throw bad('INVALID_LINES',
        `lines قائمة 1 إلى ${STOCK_COUNT_MAX_LINES} سطر عدّ`,
        `lines must contain 1 to ${STOCK_COUNT_MAX_LINES} count lines`);
    }
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion) || (dto.expectedVersion as number) < 0)) {
      throw bad('INVALID_VERSION', 'expectedVersion عدد صحيح غير سالب', 'expectedVersion must be a non-negative integer');
    }
    const updates = new Map<string, number | null>();
    for (const raw of dto.lines) {
      if (!isRecord(raw)) throw bad('INVALID_LINES', 'سطر عدّ غير صالح', 'Invalid count line');
      rejectUnknown(raw, ['lineId', 'countedQuantity']);
      if (typeof raw.lineId !== 'string' || !raw.lineId || raw.lineId.length > 128) {
        throw bad('INVALID_LINES', 'lineId غير صالح', 'Invalid lineId');
      }
      if (raw.countedQuantity !== null && !isQuantity(raw.countedQuantity)) {
        throw bad('INVALID_QUANTITY',
          `العدّ الفعلي عدد صحيح 0 إلى ${STOCK_COUNT_MAX_QUANTITY} أو null لمسحه`,
          `Counted quantity must be an integer 0 to ${STOCK_COUNT_MAX_QUANTITY} or null to clear`);
      }
      if (updates.has(raw.lineId)) {
        throw bad('INVALID_LINES', 'سطر عدّ مكرر', 'Duplicate count line');
      }
      updates.set(raw.lineId, raw.countedQuantity as number | null);
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, id, sellerId);
      if (!OPEN_STATUSES.includes(session.status)) {
        throw conflict('STOCK_COUNT_INVALID_STATE',
          'لا يمكن إدخال عدّ في جلسة مطبّقة أو ملغاة',
          'Counts cannot be entered in an applied or cancelled session');
      }
      if (dto.expectedVersion !== undefined
        && dto.expectedVersion !== session.version) {
        throw conflict('VERSION_CONFLICT',
          'تغيّرت الجلسة منذ تحميلها؛ حدّث الصفحة وحاول مجدداً',
          'Session changed since it was loaded; refresh and retry',
          { currentVersion: session.version });
      }
      const lines = await tx.stockCountLine.findMany({
        where: { sessionId: id }, orderBy: { seq: 'asc' },
      });
      const byId = new Map(lines.map((l) => [l.id, l]));
      for (const lineId of updates.keys()) {
        if (!byId.has(lineId)) {
          throw bad('INVALID_LINES', 'سطر عدّ لا يتبع هذه الجلسة', 'Count line does not belong to this session');
        }
      }
      for (const [lineId, counted] of updates) {
        await tx.stockCountLine.update({
          where: { id: lineId },
          data: {
            countedQuantity: counted,
            countedAt: counted === null ? null : now,
            countedByUserId: counted === null ? null : user.userId,
            updatedAt: now,
          },
        });
        byId.get(lineId)!.countedQuantity = counted;
      }
      const nextStatus = this.statusOf([...byId.values()]);
      await tx.stockCountSession.update({
        where: { id },
        data: {
          status: nextStatus, version: { increment: 1 }, updatedAt: now,
        },
      });
      await this.audit(tx, {
        sessionId: id, sellerId, action: 'counts_updated', user,
        fromStatus: session.status, toStatus: nextStatus,
        metadata: {
          updatedLines: updates.size,
          ...this.summaryOf([...byId.values()]),
        },
        now,
      });
    }, TX);
    return this.present(this.prisma, id);
  }

  async refresh(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.requireSeller(user);
    const dto = bodyObject(body);
    rejectUnknown(dto, ['expectedVersion']);
    if (dto.expectedVersion !== undefined
      && (!Number.isInteger(dto.expectedVersion) || (dto.expectedVersion as number) < 0)) {
      throw bad('INVALID_VERSION', 'expectedVersion عدد صحيح غير سالب', 'expectedVersion must be a non-negative integer');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, id, sellerId);
      if (!OPEN_STATUSES.includes(session.status)) {
        throw conflict('STOCK_COUNT_INVALID_STATE',
          'لا إعادة لقطة لجلسة مطبّقة أو ملغاة',
          'Applied or cancelled sessions cannot be re-snapshotted');
      }
      if (dto.expectedVersion !== undefined
        && dto.expectedVersion !== session.version) {
        throw conflict('VERSION_CONFLICT',
          'تغيّرت الجلسة منذ تحميلها؛ حدّث الصفحة وحاول مجدداً',
          'Session changed since it was loaded; refresh and retry',
          { currentVersion: session.version });
      }
      const seller = await this.lockSeller(tx, sellerId);
      this.requireActive(seller?.status);
      const productIds = Array.isArray(session.productIds)
        ? (session.productIds as string[]) : [];
      const rows = await this.snapshotRows(tx, sellerId, session.scope, productIds);
      if (rows.length === 0) {
        throw conflict('STOCK_COUNT_EMPTY_SCOPE',
          'لا متغيرات نشطة قابلة للجرد الآن؛ بقيت اللقطة القديمة كما هي',
          'No active countable variants now; the old snapshot is unchanged');
      }
      if (rows.length > STOCK_COUNT_MAX_LINES) {
        throw conflict('STOCK_COUNT_TOO_MANY_LINES',
          `النطاق صار ${rows.length} سطراً والحد ${STOCK_COUNT_MAX_LINES}`,
          `Scope now has ${rows.length} lines, limit is ${STOCK_COUNT_MAX_LINES}`,
          { lineCount: rows.length, maxLines: STOCK_COUNT_MAX_LINES });
      }
      const oldLines = await tx.stockCountLine.findMany({ where: { sessionId: id } });
      const countedByVariant = new Map(
        oldLines.map((l) => [l.variantId, l]));
      const keepVariantIds = new Set(rows.map((r) => r.variant_id));
      const removed = oldLines.filter((l) => !keepVariantIds.has(l.variantId));
      if (removed.length > 0) {
        await tx.stockCountLine.deleteMany({
          where: { id: { in: removed.map((l) => l.id) } },
        });
      }
      let added = 0;
      for (const r of rows) {
        const old = countedByVariant.get(r.variant_id);
        if (old) {
          await tx.stockCountLine.update({
            where: { id: old.id },
            data: {
              productId: r.product_id, productSku: r.product_sku,
              variantSku: r.variant_sku, productNameAr: r.product_name_ar,
              productNameEn: r.product_name_en,
              variantNameAr: r.variant_name_ar,
              variantNameEn: r.variant_name_en,
              systemQuantity: r.stock, updatedAt: now,
            },
          });
        } else {
          added++;
          await tx.stockCountLine.create({
            data: {
              id: randomUUID(), sessionId: id, productId: r.product_id,
              variantId: r.variant_id, productSku: r.product_sku,
              variantSku: r.variant_sku, productNameAr: r.product_name_ar,
              productNameEn: r.product_name_en,
              variantNameAr: r.variant_name_ar,
              variantNameEn: r.variant_name_en, systemQuantity: r.stock,
              createdAt: now, updatedAt: now,
            },
          });
        }
      }
      const nextLines = rows.map((r) => ({
        countedQuantity: countedByVariant.get(r.variant_id)?.countedQuantity ?? null,
      }));
      const nextStatus = this.statusOf(nextLines);
      await tx.stockCountSession.update({
        where: { id },
        data: {
          status: nextStatus, snapshotAt: now,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await this.audit(tx, {
        sessionId: id, sellerId, action: 'snapshot_refreshed', user,
        fromStatus: session.status, toStatus: nextStatus,
        metadata: {
          lineCount: rows.length, addedLines: added,
          removedLines: removed.length,
          removedVariantIds: removed.map((l) => l.variantId),
        },
        now,
      });
    }, TX);
    return this.present(this.prisma, id);
  }

  async cancel(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.requireSeller(user);
    const dto = bodyObject(body);
    rejectUnknown(dto, ['reason']);
    const reason = optText(dto, 'reason');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, id, sellerId);
      if (!OPEN_STATUSES.includes(session.status)) {
        throw conflict('STOCK_COUNT_INVALID_STATE',
          'جلسة مطبّقة أو ملغاة لا تُلغى مجدداً',
          'Applied or cancelled sessions cannot be cancelled again');
      }
      await tx.stockCountSession.update({
        where: { id },
        data: {
          status: 'cancelled', cancelledAt: now,
          cancelledByUserId: user.userId, cancelReason: reason ?? null,
          version: { increment: 1 }, updatedAt: now,
        },
      });
      await this.audit(tx, {
        sessionId: id, sellerId, action: 'cancelled', user,
        fromStatus: session.status, toStatus: 'cancelled',
        reason: reason ?? null, now,
      });
    }, TX);
    return this.present(this.prisma, id);
  }

  async apply(user: AuthPrincipal, id: string, body: unknown) {
    const sellerId = this.requireSeller(user);
    const dto = bodyObject(body);
    rejectUnknown(dto, ['idempotencyKey', 'reasonAr', 'reasonEn']);
    const key = optKey(dto);
    const reasonAr = optText(dto, 'reasonAr')
      ?? 'تسوية فروقات جرد مخزون';
    const reasonEn = optText(dto, 'reasonEn')
      ?? 'Stock count variance adjustment';
    const requestHash = sha256(JSON.stringify({ sessionId: id, reasonAr, reasonEn }));
    const now = new Date();
    let result: Record<string, unknown>;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const session = await this.lockSession(tx, id, sellerId);
        const seller = await this.lockSeller(tx, sellerId);
        // إعادة تطبيق بنفس المفتاح ترجع الأصلية حتى لو أُوقف
        // المتجر بعدها؛ إنشاء أثر جديد وحده يحتاج بائعاً نشطاً.
        if (session.status === 'applied') {
          if (key && session.applyIdempotencyKey === key
            && session.applyRequestHash === requestHash) {
            return {
              ...(session.appliedResult as Record<string, unknown>),
              replayed: true,
            };
          }
          throw conflict('STOCK_COUNT_ALREADY_APPLIED',
            'هذه الجلسة مطبّقة أصلاً؛ لا أثر ثانٍ',
            'This session is already applied; no second effect');
        }
        this.requireActive(seller?.status);
        if (key) {
          const other = await tx.stockCountSession.findUnique({
            where: {
              sellerId_applyIdempotencyKey: {
                sellerId, applyIdempotencyKey: key,
              },
            },
            select: { id: true },
          });
          if (other && other.id !== id) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم لتطبيق جلسة مختلفة',
              'Idempotency key already used to apply a different session');
          }
        }
        if (session.status === 'cancelled') {
          throw conflict('STOCK_COUNT_INVALID_STATE',
            'جلسة ملغاة لا تُطبّق', 'Cancelled sessions cannot be applied');
        }
        const lines = await tx.stockCountLine.findMany({
          where: { sessionId: id }, orderBy: { seq: 'asc' },
        });
        const uncounted = lines.filter((l) => l.countedQuantity === null);
        if (session.status !== 'ready' || uncounted.length > 0) {
          throw conflict('STOCK_COUNT_NOT_READY',
            `بقي ${uncounted.length} سطر غير معدود؛ عدّ كل الأسطر قبل التطبيق`,
            `${uncounted.length} lines are still uncounted; count every line before applying`,
            { uncountedLines: uncounted.length });
        }
        // D70: لقطة مفضلة بقفل منتج قبل قفل صفوف المتغيرات.
        const favoriteBefore = await captureFavoriteStockBefore(
          tx, lines.map((l) => l.productId));
        const variantIds = lines.map((l) => l.variantId).sort();
        const locked = await tx.$queryRaw<CurrentRow[]>`
          SELECT v."id" AS variant_id, v."stock", v."is_active",
                 v."deleted_at" AS variant_deleted_at,
                 p."deleted_at" AS product_deleted_at,
                 p."archived_at" AS product_archived_at
          FROM "product_variants" v
          JOIN "products" p ON p."id" = v."product_id"
          WHERE v."id" IN (${Prisma.join(variantIds)})
          ORDER BY v."id" ASC FOR UPDATE OF v`;
        const current = new Map(locked.map((r) => [r.variant_id, r]));
        const conflicts = lines.flatMap((l) => {
          const cur = current.get(l.variantId);
          const reason = conflictReason(cur, l.systemQuantity);
          return reason ? [{
            lineId: l.id, productId: l.productId, variantId: l.variantId,
            variantSku: l.variantSku, reason,
            systemQuantity: l.systemQuantity,
            countedQuantity: l.countedQuantity,
            currentStock: cur ? cur.stock : null,
          }] : [];
        });
        if (conflicts.length > 0) {
          throw conflict('STOCK_COUNT_CONFLICT',
            `تغيّر ${conflicts.length} سطر منذ اللقطة؛ رُفض التطبيق كاملاً بلا أي أثر — راجع التعارضات وأعد اللقطة أو ألغِ الجلسة`,
            `${conflicts.length} lines changed since the snapshot; the whole apply was rejected with no effect — review conflicts and re-snapshot or cancel`,
            { conflicts });
        }
        const movements: Array<Record<string, unknown>> = [];
        const changedVariantIds: string[] = [];
        const changedProductIds = new Set<string>();
        for (const line of lines) {
          const counted = line.countedQuantity!;
          const delta = counted - line.systemQuantity;
          if (delta === 0) continue;
          await tx.productVariant.update({
            where: { id: line.variantId },
            data: { stock: counted, updatedAt: now },
          });
          const movement = await tx.stockMovement.create({
            data: {
              id: `smov-${randomUUID()}`, productId: line.productId,
              variantId: line.variantId, sellerId,
              type: 'stock_count_adjust',
              quantityDelta: delta, stockBefore: line.systemQuantity,
              stockAfter: counted, referenceType: 'stock_count',
              referenceId: id, reasonAr, reasonEn,
              actorUserId: user.userId, actorRole: user.role,
              createdAt: now,
            },
          });
          movements.push({
            lineId: line.id, productId: line.productId,
            variantId: line.variantId, variantSku: line.variantSku,
            quantityDelta: delta, stockBefore: line.systemQuantity,
            stockAfter: counted, movementId: movement.id,
          });
          changedVariantIds.push(line.variantId);
          changedProductIds.add(line.productId);
        }
        for (const productId of [...changedProductIds].sort()) {
          await tx.product.update({
            where: { id: productId },
            data: { version: { increment: 1 }, updatedAt: now },
          });
        }
        await applyStockAlertTransitions(tx, changedVariantIds, id, now);
        await enqueueFavoriteBackInStockTransitions(
          tx, favoriteBefore, `stock-count:${id}`, now);
        const appliedResult = {
          sessionId: id, status: 'applied', replayed: false,
          appliedAt: now.toISOString(),
          summary: this.summaryOf(lines),
          movements,
        };
        await tx.stockCountSession.update({
          where: { id },
          data: {
            status: 'applied', appliedAt: now,
            appliedByUserId: user.userId,
            applyIdempotencyKey: key ?? null,
            applyRequestHash: key ? requestHash : null,
            appliedResult: appliedResult as Prisma.InputJsonValue,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await this.audit(tx, {
          sessionId: id, sellerId, action: 'applied', user,
          fromStatus: session.status, toStatus: 'applied',
          reason: reasonAr,
          metadata: {
            ...this.summaryOf(lines), movementCount: movements.length,
          },
          now,
        });
        return appliedResult;
      }, TX);
    } catch (error) {
      // تعارض التطبيق: المعاملة رجعت بلا أثر؛ يُوثّق المحاولة
      // في تدقيق منفصل والجلسة تبقى قابلة للمراجعة/إعادة اللقطة.
      if (error instanceof HttpException
        && (error.getResponse() as { code?: string })?.code === 'STOCK_COUNT_CONFLICT') {
        const conflicts = (error.getResponse() as { conflicts?: unknown[] }).conflicts ?? [];
        await this.prisma.$transaction(async (tx) => {
          const session = await this.lockSession(tx, id, sellerId);
          if (OPEN_STATUSES.includes(session.status)) {
            await this.audit(tx, {
              sessionId: id, sellerId, action: 'apply_conflict', user,
              fromStatus: session.status, toStatus: session.status,
              metadata: { conflictLines: conflicts.length },
              now: new Date(),
            });
          }
        }, TX).catch(() => undefined);
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002') {
        throw conflict('IDEMPOTENCY_CONFLICT',
          'مفتاح عدم التكرار مستخدم لطلب مختلف',
          'Idempotency key already used for a different request');
      }
      throw error;
    }
    if (process.env.OUTBOX_INLINE_PROCESSING !== 'false') {
      await this.delivery.processOutboxNow().catch(() => undefined);
    }
    const session = await this.present(this.prisma, id);
    return { ...result, session };
  }
}
