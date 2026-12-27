import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AuthPrincipal } from '../auth/auth.types';
import { CheckoutService } from '../checkout/checkout.service';
import {
  BilingualWarning,
  MAX_CART_LINES,
  MAX_CART_TOTAL_QTY,
  MAX_QTY_PER_LINE,
} from '../checkout/checkout.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { ImageSigningService } from '../product-images/image-signing';
import { csvCell } from '../ops/log-sanitize';
import { cleanQuestionText } from '../product-questions/question-text';
import {
  formatClosureMoment,
  loadPublicClosures,
} from '../seller-closure/closure-shared';
import {
  DEFAULT_SAVED_LIST_NAME,
  MAX_SAVED_LISTS_PER_CUSTOMER,
  MAX_SAVED_LIST_LINES,
  MAX_FAVORITES_PER_CUSTOMER,
  MAX_COMPARE_PER_CUSTOMER,
  MAX_SAVED_LIST_QTY_PER_LINE,
  SAVED_LIST_NAME_MAX,
  SAVED_LIST_NAME_MIN,
  SaveForLaterResult,
  SaveForLaterStoredResult,
  SavedListAddToCartItemResult,
  SavedListAddToCartReason,
  SavedListAddToCartResult,
  SavedListAddToCartStoredResult,
  SavedListDetail,
  SavedListDuplicateResult,
  SavedListDuplicateStoredResult,
  SavedListCompareCopyItemResult,
  SavedListCompareCopyResult,
  SavedListCompareCopyStoredResult,
  SavedListRecentlyViewedCopyResult,
  SavedListRecentlyViewedCopyStoredResult,
  CompareAddToCartItemResult,
  CompareAddToCartResult,
  CompareAddToCartStoredResult,
  FavoritesAddToCartResult,
  FavoritesAddToCartStoredResult,
  RecentlyViewedAddToCartResult,
  RecentlyViewedAddToCartStoredResult,
  SavedListCartCopyItemResult,
  SavedListCartCopyResult,
  SavedListCartCopyStoredResult,
  SavedListFavoritesCopyItemResult,
  SavedListFavoritesCopyResult,
  SavedListFavoritesCopyStoredResult,
  SavedListToFavoritesItemResult,
  SavedListToFavoritesResult,
  SavedListToFavoritesStoredResult,
  CartToFavoritesItemResult,
  CartToFavoritesResult,
  CartToFavoritesStoredResult,
  CompareToFavoritesItemResult,
  CompareToFavoritesResult,
  CompareToFavoritesStoredResult,
  RecentlyViewedToFavoritesItemResult,
  RecentlyViewedToFavoritesResult,
  RecentlyViewedToFavoritesStoredResult,
  FavoritesToCompareItemResult,
  FavoritesToCompareResult,
  FavoritesToCompareStoredResult,
  CartToCompareItemResult,
  CartToCompareResult,
  CartToCompareStoredResult,
  RecentlyViewedToCompareItemResult,
  RecentlyViewedToCompareResult,
  RecentlyViewedToCompareStoredResult,
  SavedListToCompareItemResult,
  SavedListToCompareResult,
  SavedListToCompareStoredResult,
  SavedListMergeResult,
  SavedListMergeStoredResult,
  SavedListLineView,
  SavedListsOverview,
  SavedListSummary,
  MAX_ACTIVE_SHARE_LINKS_PER_LIST,
  SHARE_LINK_DEFAULT_EXPIRES_DAYS,
  SHARE_LINK_MAX_EXPIRES_DAYS,
  SHARE_LINK_MIN_EXPIRES_DAYS,
  SavedListShareLinkIssued,
  SavedListShareLinksOverview,
  SavedListShareLinkView,
  SharedListCopyItemResult,
  SharedListCopyReason,
  SharedListCopyResult,
  SharedListCopyStoredResult,
  SharedSavedListPreview,
  SavedListUnavailableReason,
} from './saved-lists.types';

/**
 * الدفعة 59 — قوائم تسوق العميل المحفوظة والحفظ لاحقاً بمعاملات
 * PostgreSQL واحدة، بلا fallback ذاكري.
 *
 * ترتيب الأقفال الثابت: قفل قوائم العميل الاستشاري
 * (saved-lists:customer) ← قفل سلة العميل الاستشاري عند لمس
 * السلة (checkout:cart كما كل تعديلات السلة) ← صفوف بائعين
 * مرتبة FOR UPDATE ← صفوف متغيرات مرتبة FOR UPDATE (كما إعادة
 * الطلب D74 والإتمام، فلا دورة أقفال معهما). سجل العملية/
 * التدقيق يُكتب آخراً بمعاملة العملية نفسها: فشل منتصف المعاملة
 * يرجع بالقائمة والسلة والسجل معاً.
 *
 * القائمة الافتراضية «الحفظ لاحقاً» تُنشأ كسولاً عند أول نقل من
 * السلة بلا قائمة محددة، ولا تُعاد تسميتها ولا تُحذف. النقل من
 * السلة والنقل/النسخ بين القوائم يقبلان سطراً صار غير متاح
 * (الحفظ هو الغرض)، بينما الإضافة المباشرة من منتج/مفضلة تشترط
 * متغيراً منشوراً قابلاً للشراء حالياً وبمخزون موجب.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}

function asObject(input: unknown, allowEmpty = false): Record<string, unknown> {
  if (input === undefined || input === null) {
    if (allowEmpty) return {};
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}

function strictKeys(dto: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(dto)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}

function idField(value: unknown, code: string): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 128) {
    throw bad(code, 'المعرّف مطلوب وصالح', 'A valid id is required');
  }
  return id;
}

function quantityField(
  value: unknown,
  options: { required?: boolean; max?: number } = {},
): number | undefined {
  if (value === undefined || value === null) {
    if (options.required) {
      throw bad('INVALID_QUANTITY', 'الكمية مطلوبة', 'Quantity is required');
    }
    return undefined;
  }
  const max = options.max ?? MAX_SAVED_LIST_QTY_PER_LINE;
  if (
    typeof value !== 'number'
    || !Number.isInteger(value)
    || value < 1
    || value > max
  ) {
    throw bad(
      'INVALID_QUANTITY',
      `الكمية عدد صحيح بين 1 و${max}`,
      `Quantity must be an integer between 1 and ${max}`,
    );
  }
  return value;
}

function idempotencyKeyField(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw bad(
      'INVALID_IDEMPOTENCY_KEY',
      'مفتاح عدم التكرار غير صالح',
      'Invalid idempotency key',
    );
  }
  return value;
}

function listNameField(value: unknown): string {
  const cleaned = cleanQuestionText(
    value,
    SAVED_LIST_NAME_MIN,
    SAVED_LIST_NAME_MAX,
  );
  if ('problem' in cleaned) {
    if (cleaned.problem === 'html') {
      throw bad(
        'HTML_NOT_ALLOWED',
        'اسم القائمة نص عادي بلا وسوم HTML',
        'List name must be plain text without HTML tags',
      );
    }
    if (cleaned.problem === 'contact') {
      throw bad(
        'CONTACT_NOT_ALLOWED',
        'اسم القائمة بلا بيانات تواصل (هاتف أو بريد أو رابط)',
        'List name must not contain contact details (phone, email or links)',
      );
    }
    throw bad(
      'INVALID_LIST_NAME',
      `اسم القائمة بين ${SAVED_LIST_NAME_MIN} و${SAVED_LIST_NAME_MAX} حرفاً`,
      `List name must be ${SAVED_LIST_NAME_MIN}–${SAVED_LIST_NAME_MAX} characters`,
    );
  }
  return cleaned.text;
}

function hashRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

interface ProductLike {
  status: string;
  archivedAt: Date | null;
  deletedAt: Date | null;
  seller: { status: string };
}
interface VariantLike {
  productId: string;
  isActive: boolean;
  deletedAt: Date | null;
}

function unavailableReason(
  product: ProductLike | null | undefined,
  variant: VariantLike | null | undefined,
  productId: string,
): SavedListUnavailableReason | null {
  if (!product || product.deletedAt) return 'product_deleted';
  if (product.archivedAt) return 'product_archived';
  if (product.status !== 'published') return 'product_unpublished';
  if (product.seller.status !== 'active') return 'seller_suspended';
  if (!variant || variant.productId !== productId || variant.deletedAt) {
    return 'variant_deleted';
  }
  if (!variant.isActive) return 'variant_inactive';
  return null;
}

@Injectable()
export class SavedListsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly checkout: CheckoutService,
    private readonly imageSigning: ImageSigningService,
  ) {}

  private async lockLists(tx: Tx, customerId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`saved-lists:customer:${customerId}`}))`;
  }

  private async lockCart(tx: Tx, customerId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:cart:${customerId}`}))`;
  }

  private async lockSellersAndVariants(
    tx: Tx,
    sellerIds: string[],
    variantIds: string[],
  ): Promise<void> {
    const sellers = [...new Set(sellerIds)].sort();
    if (sellers.length > 0) {
      await tx.$queryRaw`
        SELECT "id" FROM "sellers"
        WHERE "id" IN (${Prisma.join(sellers)})
        ORDER BY "id" ASC FOR UPDATE`;
    }
    const variants = [...new Set(variantIds)].sort();
    if (variants.length > 0) {
      await tx.$queryRaw`
        SELECT "id" FROM "product_variants"
        WHERE "id" IN (${Prisma.join(variants)})
        ORDER BY "id" ASC FOR UPDATE`;
    }
  }

  private async audit(
    tx: Tx,
    customerId: string,
    listId: string | null,
    action: string,
    result: Record<string, unknown>,
    idempotencyKey?: string,
    requestHash?: string,
  ): Promise<void> {
    await tx.customerSavedListOperation.create({
      data: {
        id: randomUUID(),
        customerId,
        listIdSnapshot: listId,
        action,
        idempotencyKey: idempotencyKey ?? null,
        requestHash: requestHash ?? hashRequest({ action, listId, result }),
        result: result as Prisma.InputJsonValue,
      },
    });
  }

  /** إعادة سابقة بنفس المفتاح: النتيجة المخزنة أو 409 لطلب مختلف. */
  private async replay<T>(
    tx: Tx,
    customerId: string,
    idempotencyKey: string | undefined,
    requestHash: string,
  ): Promise<T | null> {
    if (!idempotencyKey) return null;
    const prior = await tx.customerSavedListOperation.findUnique({
      where: {
        customerId_idempotencyKey: { customerId, idempotencyKey },
      },
    });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) {
      throw conflict(
        'SAVED_LIST_IDEMPOTENCY_CONFLICT',
        'مفتاح عدم التكرار مستخدم لطلب مختلف',
        'Idempotency key already used for a different request',
      );
    }
    return prior.result as unknown as T;
  }

  private async ownList(db: Db, customerId: string, listId: string) {
    const list = await db.customerSavedList.findFirst({
      where: { id: listId, customerId },
    });
    if (!list) {
      throw notFound(
        'SAVED_LIST_NOT_FOUND',
        'القائمة المحفوظة غير موجودة',
        'Saved list not found',
      );
    }
    return list;
  }

  private summaryOf(
    list: {
      id: string; name: string; isDefault: boolean;
      createdAt: Date; updatedAt: Date;
    },
    lineCount: number,
    totalQuantity: number,
  ): SavedListSummary {
    return {
      id: list.id,
      name: list.name,
      isDefault: list.isDefault,
      lineCount,
      totalQuantity,
      createdAt: list.createdAt.toISOString(),
      updatedAt: list.updatedAt.toISOString(),
    };
  }

  async overview(actor: AuthPrincipal): Promise<SavedListsOverview> {
    const lists = await this.prisma.customerSavedList.findMany({
      where: { customerId: actor.userId },
      orderBy: [{ isDefault: 'desc' }, { seq: 'asc' }],
    });
    const counts = lists.length
      ? await this.prisma.customerSavedListItem.groupBy({
          by: ['listId'],
          where: { customerId: actor.userId },
          _count: { _all: true },
          _sum: { quantity: true },
        })
      : [];
    const countOf = new Map(counts.map((c) => [c.listId, c]));
    return {
      lists: lists.map((list) =>
        this.summaryOf(
          list,
          countOf.get(list.id)?._count._all ?? 0,
          countOf.get(list.id)?._sum.quantity ?? 0,
        ),
      ),
      limits: {
        maxLists: MAX_SAVED_LISTS_PER_CUSTOMER,
        maxLinesPerList: MAX_SAVED_LIST_LINES,
        maxQuantityPerLine: MAX_SAVED_LIST_QTY_PER_LINE,
        nameMaxLength: SAVED_LIST_NAME_MAX,
      },
    };
  }

  /** عرض قائمة بأسطرها بالحالة/السعر/المخزون/الإغلاق الحاليين. */
  async detail(
    actor: AuthPrincipal,
    listId: string,
    db: Db = this.prisma,
  ): Promise<SavedListDetail> {
    const list = await this.ownList(db, actor.userId, listId);
    const rows = await db.customerSavedListItem.findMany({
      where: { listId: list.id, customerId: actor.userId },
      orderBy: { seq: 'asc' },
    });
    const now = new Date();
    const productIds = [...new Set(rows.map((r) => r.productId))];
    const variantIds = [...new Set(rows.map((r) => r.variantId))];
    const products = productIds.length
      ? await db.product.findMany({
          where: { id: { in: productIds } },
          select: {
            id: true, sellerId: true, nameAr: true, nameEn: true,
            priceYer: true, status: true, archivedAt: true, deletedAt: true,
            seller: {
              select: { id: true, nameAr: true, nameEn: true, status: true },
            },
          },
        })
      : [];
    const variants = variantIds.length
      ? await db.productVariant.findMany({
          where: { id: { in: variantIds } },
          select: {
            id: true, productId: true, nameAr: true, nameEn: true,
            priceDeltaYer: true, stock: true, isActive: true, deletedAt: true,
          },
        })
      : [];
    const productOf = new Map(products.map((p) => [p.id, p]));
    const variantOf = new Map(variants.map((v) => [v.id, v]));
    const closures = await loadPublicClosures(
      db as never,
      products
        .filter((p) => p.seller.status === 'active')
        .map((p) => p.sellerId),
      now,
    );

    const items: SavedListLineView[] = rows.map((row) => {
      const product = productOf.get(row.productId);
      const variant = variantOf.get(row.variantId);
      const reason = unavailableReason(product, variant, row.productId);
      const base = {
        productId: row.productId,
        variantId: row.variantId,
        quantity: row.quantity,
        unitPriceAtAddYer: row.unitPriceAtAddYer,
        addedAt: row.addedAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
      if (reason || !product || !variant) {
        // غير متاح: لقطة الأسماء فقط، لا سعر/مخزون حالي يُسرَّب.
        return {
          ...base,
          sellerId: row.sellerId,
          productNameAr: row.productNameAr,
          productNameEn: row.productNameEn,
          variantNameAr: row.variantNameAr,
          variantNameEn: row.variantNameEn,
          sellerNameAr: row.sellerNameAr,
          sellerNameEn: row.sellerNameEn,
          currentUnitPriceYer: null,
          priceChanged: false,
          availableStock: null,
          status: 'unavailable' as const,
          reason: reason ?? 'product_deleted',
          canAddToCart: false,
          sellerClosure: null,
          warnings: [],
        };
      }
      const currentUnitPriceYer = product.priceYer + variant.priceDeltaYer;
      const priceChanged = currentUnitPriceYer !== row.unitPriceAtAddYer;
      const sellerClosure = closures.get(product.sellerId) ?? null;
      const warnings: BilingualWarning[] = [];
      if (priceChanged) {
        warnings.push({
          code: 'PRICE_CHANGED',
          messageAr: `تغيّر السعر من ${row.unitPriceAtAddYer} إلى ${currentUnitPriceYer} ريال؛ السعر الحالي هو المعتمد عند الإضافة للسلة`,
          messageEn: `Price changed from ${row.unitPriceAtAddYer} to ${currentUnitPriceYer} YER; the current price applies when adding to cart`,
        });
      }
      if (sellerClosure?.state === 'active') {
        warnings.push({
          code: 'SELLER_TEMPORARILY_CLOSED',
          messageAr: `متجر ${product.seller.nameAr} مغلق مؤقتاً حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن؛ يمكن الإضافة للسلة ولا يمكن إتمام طلب يشمله الآن`,
          messageEn: `Store ${product.seller.nameEn} is temporarily closed until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time; it can be added to cart but checkout including it is unavailable now`,
        });
      } else if (sellerClosure?.state === 'scheduled') {
        warnings.push({
          code: 'SELLER_CLOSURE_SCHEDULED',
          messageAr: `متجر ${product.seller.nameAr} سيغلق مؤقتاً من ${formatClosureMoment(sellerClosure.startsAt, 'ar')} حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن`,
          messageEn: `Store ${product.seller.nameEn} will close temporarily from ${formatClosureMoment(sellerClosure.startsAt, 'en')} until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time`,
        });
      }
      const outOfStock = variant.stock <= 0;
      return {
        ...base,
        sellerId: product.sellerId,
        productNameAr: product.nameAr,
        productNameEn: product.nameEn,
        variantNameAr: variant.nameAr,
        variantNameEn: variant.nameEn,
        sellerNameAr: product.seller.nameAr,
        sellerNameEn: product.seller.nameEn,
        currentUnitPriceYer,
        priceChanged,
        availableStock: variant.stock,
        status: outOfStock ? ('out_of_stock' as const) : ('available' as const),
        reason: outOfStock ? ('out_of_stock' as const) : null,
        canAddToCart: !outOfStock,
        sellerClosure,
        warnings,
      };
    });

    return {
      ...this.summaryOf(
        list,
        items.length,
        items.reduce((sum, i) => sum + i.quantity, 0),
      ),
      items,
    };
  }

  async createList(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<SavedListDetail> {
    const dto = asObject(input);
    strictKeys(dto, ['name']);
    const name = listNameField(dto.name);
    const listId = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const count = await tx.customerSavedList.count({
        where: { customerId: actor.userId },
      });
      if (count >= MAX_SAVED_LISTS_PER_CUSTOMER) {
        throw conflict(
          'SAVED_LIST_LIMIT',
          `بلغت حد القوائم المحفوظة (${MAX_SAVED_LISTS_PER_CUSTOMER})`,
          `Saved list limit reached (${MAX_SAVED_LISTS_PER_CUSTOMER})`,
        );
      }
      const list = await tx.customerSavedList.create({
        data: { id: randomUUID(), customerId: actor.userId, name },
      });
      await this.audit(tx, actor.userId, list.id, 'list_created', {
        listId: list.id, name,
      });
      return list.id;
    });
    return this.detail(actor, listId);
  }

  async renameList(
    actor: AuthPrincipal,
    listId: string,
    input: unknown,
  ): Promise<SavedListDetail> {
    const dto = asObject(input);
    strictKeys(dto, ['name']);
    const name = listNameField(dto.name);
    await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      if (list.isDefault) {
        throw conflict(
          'DEFAULT_LIST_PROTECTED',
          'القائمة الافتراضية «الحفظ لاحقاً» لا تُعاد تسميتها ولا تُحذف',
          'The default Save for later list cannot be renamed or deleted',
        );
      }
      await tx.customerSavedList.update({
        where: { id: list.id },
        data: { name, version: { increment: 1 } },
      });
      await this.audit(tx, actor.userId, list.id, 'list_renamed', {
        listId: list.id, fromName: list.name, name,
      });
    });
    return this.detail(actor, listId);
  }

  async deleteList(
    actor: AuthPrincipal,
    listId: string,
  ): Promise<SavedListsOverview> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      if (list.isDefault) {
        throw conflict(
          'DEFAULT_LIST_PROTECTED',
          'القائمة الافتراضية «الحفظ لاحقاً» لا تُعاد تسميتها ولا تُحذف',
          'The default Save for later list cannot be renamed or deleted',
        );
      }
      const lineCount = await tx.customerSavedListItem.count({
        where: { listId: list.id },
      });
      await tx.customerSavedList.delete({ where: { id: list.id } });
      await this.audit(tx, actor.userId, list.id, 'list_deleted', {
        listId: list.id, name: list.name, lineCount,
      });
    });
    return this.overview(actor);
  }


  /**
   * الدفعة 107: حذف كل قوائم العميل المحفوظة غير
   * الافتراضية دفعة واحدة. فحص الكود: حذف قائمة
   * واحدة (59، والافتراضية محمية) وحذف كل البحوث
   * (104) ومسح المفضلة (92) قائمة، وحذف كل
   * القوائم غائب. العميل وحده لقوائمه بجسم صارم
   * فارغ؛ الافتراضية «الحفظ لاحقاً» وأسطرها لا
   * تُمسّ أبداً، وأسطر المحذوفة وروابط مشاركتها
   * تزول معها (Cascade) فتبطل روابطها فوراً، ولا
   * مساس بمفضلة أو سلة أو متابعات أو بحوث. فراغ
   * عدم تكرار alreadyApplied بلا أثر وبلا تدقيق
   * ثانٍ، وحذف فعلي بتدقيق lists_deleted_all
   * بعدّادات القوائم والأسطر والروابط وبلا أسماء
   * قوائم في التدقيق. قفل قوائم العميل يسلسل مع
   * إنشاء/حذف/نسخ/دمج متزامن فأثر واحد، وفشل
   * منتصف المعاملة rollback للحذف وتدقيقه.
   */
  async deleteAllLists(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input, true);
    strictKeys(dto, []);
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const lists = await tx.customerSavedList.findMany({
        where: { customerId: actor.userId, isDefault: false },
        select: { id: true },
      });
      const ids = lists.map((l) => l.id);
      const keptDefault = await tx.customerSavedList.count({
        where: { customerId: actor.userId, isDefault: true },
      }) > 0;
      if (ids.length === 0) {
        return {
          deletedCount: 0, deletedLineCount: 0,
          deletedShareLinkCount: 0, keptDefault,
          alreadyApplied: true,
        };
      }
      const deletedLineCount = await tx.customerSavedListItem.count({
        where: { listId: { in: ids } },
      });
      const deletedShareLinkCount =
        await tx.customerSavedListShareLink.count({
          where: { listId: { in: ids } },
        });
      const deleted = await tx.customerSavedList.deleteMany({
        where: { customerId: actor.userId, isDefault: false },
      });
      const result = {
        deletedCount: deleted.count, deletedLineCount,
        deletedShareLinkCount, keptDefault,
        alreadyApplied: false,
      };
      await this.audit(
        tx, actor.userId, null, 'lists_deleted_all', { ...result },
      );
      return result;
    });
    return outcome;
  }

  /**
   * الدفعة 84: نسخ قائمة كاملة يملكها العميل إلى قائمة
   * جديدة غير افتراضية. القائم قبلها: نقل/نسخ سطر بين
   * قائمتين (59) ونسخ قائمة مشتركة برابط (63)؛ نسخ
   * قائمتي كاملة لم يكن موجوداً. كل الأسطر تُنسخ كما هي
   * (كمية ولقطة سعر وأسماء وحالة مطالبة انخفاض السعر،
   * بما فيها غير المتاح فالحفظ هو الغرض) بترتيبها،
   * وروابط المشاركة لا تُنسخ أبداً. الاسم اختياري
   * وإلا «<الاسم> — نسخة» مقصوصاً لحد الاسم. حد
   * القوائم 20 يرفض صراحة، ومفتاح عدم تكرار اختياري
   * يعيد النسخة نفسها بلا قائمة ثانية (ولو بلغ الحد
   * بعدها)، وقفل قوائم العميل يسلسل النسخ المتزامن.
   */
  async duplicateList(
    actor: AuthPrincipal,
    listId: string,
    input: unknown,
  ): Promise<SavedListDuplicateResult> {
    const dto = asObject(input, true);
    strictKeys(dto, ['name', 'idempotencyKey']);
    const requestedName = dto.name === undefined || dto.name === null
      ? null : listNameField(dto.name);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action: 'list_duplicated', sourceListId: listId,
      name: requestedName,
    });
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const prior = await this.replay<SavedListDuplicateStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const source = await this.ownList(tx, actor.userId, listId);
      const count = await tx.customerSavedList.count({
        where: { customerId: actor.userId },
      });
      if (count >= MAX_SAVED_LISTS_PER_CUSTOMER) {
        throw conflict(
          'SAVED_LIST_LIMIT',
          `بلغت حد القوائم المحفوظة (${MAX_SAVED_LISTS_PER_CUSTOMER})؛ احذف قائمة أولاً قبل النسخ`,
          `Saved list limit reached (${MAX_SAVED_LISTS_PER_CUSTOMER}); delete a list before duplicating`,
        );
      }
      const suffix = ' — نسخة';
      const name = requestedName ?? (
        source.name.length + suffix.length <= SAVED_LIST_NAME_MAX
          ? `${source.name}${suffix}`
          : `${source.name.slice(
            0, SAVED_LIST_NAME_MAX - suffix.length).trimEnd()}${suffix}`
      );
      const rows = await tx.customerSavedListItem.findMany({
        where: { listId: source.id, customerId: actor.userId },
        orderBy: { seq: 'asc' },
      });
      const list = await tx.customerSavedList.create({
        data: {
          id: randomUUID(), customerId: actor.userId, name,
          isDefault: false, createdAt: now, updatedAt: now,
        },
      });
      for (const row of rows) {
        await tx.customerSavedListItem.create({
          data: {
            listId: list.id, customerId: actor.userId,
            productId: row.productId, variantId: row.variantId,
            sellerId: row.sellerId, quantity: row.quantity,
            unitPriceAtAddYer: row.unitPriceAtAddYer,
            priceDropLastAlertedYer: row.priceDropLastAlertedYer,
            productNameAr: row.productNameAr,
            productNameEn: row.productNameEn,
            variantNameAr: row.variantNameAr,
            variantNameEn: row.variantNameEn,
            sellerNameAr: row.sellerNameAr,
            sellerNameEn: row.sellerNameEn,
            addedAt: now, updatedAt: now,
          },
        });
      }
      const stored: SavedListDuplicateStoredResult = {
        sourceListId: source.id, listId: list.id, name,
        lineCount: rows.length,
      };
      await this.audit(
        tx, actor.userId, list.id, 'list_duplicated',
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
      list: await this.detail(actor, outcome.stored.listId),
    };
  }


  /**
   * الدفعة 87: دمج قائمة كاملة يملكها العميل في قائمة
   * أخرى يملكها. القائم قبلها: نقل/نسخ سطر (59) ونسخ
   * قائمة كاملة (84)؛ دمج قائمتين لم يكن موجوداً.
   * أسطر المصدر كلها تدخل الهدف: الموجود تُجمع كميته
   * وتبقى لقطة هدفه الأولى، والجديد يُنسخ بلقطاته
   * وحالة مطالبة انخفاض سعره بما فيه غير المتاح.
   * كل-أو-لا-شيء: تجاوز حد أسطر الهدف أو كمية سطر
   * يرفض الدمج كاملاً بلا نصف دمج. المصدر يبقى إلا
   * deleteSource صريحاً (الافتراضية محمية من الحذف،
   * وروابط مشاركة مصدر محذوف تُحذف معه)، ومفتاح عدم
   * تكرار اختياري يعيد النتيجة نفسها بلا كمية ثانية،
   * وقفل قوائم العميل يسلسل الدمج المتزامن.
   */
  async mergeList(
    actor: AuthPrincipal,
    listId: string,
    input: unknown,
  ): Promise<SavedListMergeResult> {
    const dto = asObject(input);
    strictKeys(dto, ['targetListId', 'deleteSource', 'idempotencyKey']);
    const targetListId = idField(dto.targetListId, 'INVALID_TARGET_LIST');
    if (dto.deleteSource !== undefined
      && typeof dto.deleteSource !== 'boolean') {
      throw bad('INVALID_DELETE_SOURCE',
        'حذف المصدر بعد الدمج قيمة منطقية فقط',
        'deleteSource must be a boolean');
    }
    const deleteSource = dto.deleteSource === true;
    if (targetListId === listId) {
      throw bad('SAVED_LIST_MERGE_SELF',
        'لا تُدمج القائمة في نفسها',
        'A saved list cannot be merged into itself');
    }
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action: 'list_merged', sourceListId: listId,
      targetListId, deleteSource,
    });
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const prior = await this.replay<SavedListMergeStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const source = await this.ownList(tx, actor.userId, listId);
      const target = await this.ownList(tx, actor.userId, targetListId);
      if (deleteSource && source.isDefault) {
        throw conflict(
          'DEFAULT_LIST_PROTECTED',
          'القائمة الافتراضية «الحفظ لاحقاً» لا تُحذف بعد الدمج',
          'The default Save for later list cannot be deleted '
          + 'after merging',
        );
      }
      const rows = await tx.customerSavedListItem.findMany({
        where: { listId: source.id, customerId: actor.userId },
        orderBy: { seq: 'asc' },
      });
      let mergedLines = 0;
      let addedLines = 0;
      for (const row of rows) {
        const result = await this.mergeLine(
          tx, actor.userId, target.id, row, now,
        );
        if (result.merged) mergedLines += 1;
        else addedLines += 1;
      }
      if (rows.length > 0) await this.touchList(tx, target.id, now);
      if (deleteSource) {
        await tx.customerSavedList.delete({ where: { id: source.id } });
      }
      const stored: SavedListMergeStoredResult = {
        sourceListId: source.id,
        targetListId: target.id,
        mergedLines,
        addedLines,
        sourceLineCount: rows.length,
        sourceDeleted: deleteSource,
      };
      await this.audit(
        tx, actor.userId, target.id, 'list_merged',
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
      list: await this.detail(actor, outcome.stored.targetListId),
    };
  }

  /**
   * الدفعة 89: نسخ مفضلة العميل كلها إلى قائمة محفوظة
   * يملكها. القائم إضافة منتج مفضّل واحد بمتغير يختاره
   * (59) ودمج/نسخ قوائم (84/87)؛ نسخ المفضلة كلها
   * دفعة واحدة لم يكن موجوداً. المفضلة على مستوى
   * المنتج فالخادم يختار أرخص متغير نشط غير محذوف
   * (تعادل: ترتيب العرض ثم المعرّف) ولو نافداً،
   * بلقطة سعر حالي وكمية 1، والموجود في الهدف
   * بالمتغير نفسه تُجمع كميته +1 وتبقى لقطته الأولى.
   * نتيجة صريحة لكل مفضّل: غير المتاح (غير منشور/
   * مؤرشف/محذوف/بائع موقوف) أو بلا متغير نشط أو عند
   * حد أسطر الهدف (100) أو كمية سطر (99) يُتخطى
   * بسبب معلن بلا إيقاف الباقي وبلا تسريب سعر/مخزون
   * حالي لغير المتاح. المفضلة نفسها لا تُمسّ. مفتاح
   * عدم تكرار اختياري يعيد النتيجة نفسها بلا كمية
   * ثانية ومفتاح لطلب مختلف 409، وقفل قوائم العميل
   * وقفل مفضلته يسلسلان النسخ المتزامن مع إضافتها.
   */
  async copyFavoritesToList(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<SavedListFavoritesCopyResult> {
    const dto = asObject(input);
    strictKeys(dto, ['targetListId', 'idempotencyKey']);
    const targetListId = idField(dto.targetListId, 'INVALID_TARGET_LIST');
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action: 'favorites_copied_to_list', targetListId,
    });
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`favorites:${actor.userId}`}))`;
      const prior = await this.replay<SavedListFavoritesCopyStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const target = await this.ownList(tx, actor.userId, targetListId);
      const favorites = await tx.customerFavorite.findMany({
        where: { customerId: actor.userId },
        orderBy: { seq: 'asc' },
        select: { productId: true },
      });
      const productIds = favorites.map((f) => f.productId);
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, sellerId: true, nameAr: true, nameEn: true,
              priceYer: true, status: true, archivedAt: true,
              deletedAt: true,
              seller: {
                select: {
                  id: true, nameAr: true, nameEn: true, status: true,
                },
              },
              variants: {
                where: { deletedAt: null, isActive: true },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
                select: {
                  id: true, nameAr: true, nameEn: true,
                  priceDeltaYer: true, sortOrder: true,
                },
              },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const items: SavedListFavoritesCopyItemResult[] = [];
      let addedLines = 0;
      let mergedLines = 0;
      let changed = false;
      for (const favorite of favorites) {
        const product = productOf.get(favorite.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: favorite.productId, variantId: null,
            outcome: 'skipped_unavailable', quantityAfter: null,
          });
          continue;
        }
        const variant = [...product.variants].sort((a, b) =>
          (product.priceYer + a.priceDeltaYer)
            - (product.priceYer + b.priceDeltaYer)
          || a.sortOrder - b.sortOrder
          || a.id.localeCompare(b.id))[0];
        if (!variant) {
          items.push({
            productId: favorite.productId, variantId: null,
            outcome: 'skipped_no_variant', quantityAfter: null,
          });
          continue;
        }
        const existing = await tx.customerSavedListItem.findUnique({
          where: {
            listId_productId_variantId: {
              listId: target.id, productId: product.id,
              variantId: variant.id,
            },
          },
        });
        if (existing
          && existing.quantity + 1 > MAX_SAVED_LIST_QTY_PER_LINE) {
          items.push({
            productId: product.id, variantId: variant.id,
            outcome: 'skipped_quantity_limit',
            quantityAfter: existing.quantity,
          });
          continue;
        }
        if (!existing) {
          const lineCount = await tx.customerSavedListItem.count({
            where: { listId: target.id },
          });
          if (lineCount >= MAX_SAVED_LIST_LINES) {
            items.push({
              productId: product.id, variantId: variant.id,
              outcome: 'skipped_line_limit', quantityAfter: null,
            });
            continue;
          }
        }
        const merged = await this.mergeLine(
          tx, actor.userId, target.id, {
            productId: product.id, variantId: variant.id,
            sellerId: product.sellerId, quantity: 1,
            unitPriceAtAddYer: product.priceYer + variant.priceDeltaYer,
            productNameAr: product.nameAr, productNameEn: product.nameEn,
            variantNameAr: variant.nameAr, variantNameEn: variant.nameEn,
            sellerNameAr: product.seller.nameAr,
            sellerNameEn: product.seller.nameEn,
          }, now,
        );
        changed = true;
        if (merged.merged) mergedLines += 1;
        else addedLines += 1;
        items.push({
          productId: product.id, variantId: variant.id,
          outcome: merged.merged ? 'merged' : 'added',
          quantityAfter: merged.quantityAfter,
        });
      }
      if (changed) await this.touchList(tx, target.id, now);
      const stored: SavedListFavoritesCopyStoredResult = {
        targetListId: target.id,
        favoriteCount: favorites.length,
        addedLines, mergedLines,
        skippedLines: items.length - addedLines - mergedLines,
        items,
      };
      await this.audit(
        tx, actor.userId, target.id, 'favorites_copied_to_list',
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
      list: await this.detail(actor, outcome.stored.targetListId),
    };
  }


  /**
   * الدفعة 114: نسخ قائمة محفوظة كاملة إلى
   * المفضلة. فحص الكود: نسخ المفضلة/السلة/
   * المقارنة/المشاهدات كلها إلى قائمة (89/95/
   * 98/109) وإضافة المفضلة للسلة (103) قائمة،
   * وعكس القائمة إلى المفضلة غائب، فبُني.
   * العميل وحده لقائمته (غيره 404) بجسم صارم
   * {idempotencyKey?} يعيد النتيجة نفسها بلا
   * أثر ثانٍ ومفتاح لطلب مختلف 409، وتدقيق
   * saved_list_copied_to_favorites بالنتيجة.
   * المفضلة على مستوى المنتج: أسطر متغيرات
   * المنتج نفسه تُختصر لأول سطر والباقي
   * duplicate_in_list، والموجود أصلاً
   * already_favorite بلقطته الأولى، والجديد
   * يُضاف بلقطة اسم وأرخص سعر متغير نشط حالي
   * (أو null بلا متغير نشط، والنافد يُضاف
   * لتنبيه العودة)، وغير المتاح (غير منشور/
   * مؤرشف/محذوف/بائع موقوف) يُتخطى بسبب معلن
   * بلا تسريب سعر حالي، وعند حد المفضلة
   * (200) يُتخطى الجديد بسبب معلن بلا إيقاف
   * الباقي. القائمة المصدر لا تُمسّ ولا حجز
   * مخزون ولا طلب أو دفع. قفلا قوائم العميل
   * ومفضلته (ترتيب 89) يسلسلان التزامن مع
   * إضافة/مسح المفضلة ونسخها، وفشل منتصف
   * المعاملة rollback للإضافة وتدقيقها.
   */
  async copyListToFavorites(
    actor: AuthPrincipal,
    listIdInput: string,
    input: unknown,
  ): Promise<SavedListToFavoritesResult> {
    const listId = idField(listIdInput, 'INVALID_LIST');
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action: 'saved_list_copied_to_favorites', sourceListId: listId,
    });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`favorites:${actor.userId}`}))`;
      const prior = await this.replay<SavedListToFavoritesStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const source = await this.ownList(tx, actor.userId, listId);
      const rows = await tx.customerSavedListItem.findMany({
        where: { listId: source.id, customerId: actor.userId },
        orderBy: { seq: 'asc' },
        select: { productId: true, variantId: true },
      });
      const productIds = [...new Set(rows.map((r) => r.productId))];
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, nameAr: true, priceYer: true, status: true,
              archivedAt: true, deletedAt: true,
              seller: { select: { status: true } },
              variants: {
                where: { deletedAt: null, isActive: true },
                select: { priceDeltaYer: true },
              },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const existing = await tx.customerFavorite.findMany({
        where: { customerId: actor.userId },
        select: { productId: true },
      });
      const favoriteIds = new Set(existing.map((f) => f.productId));
      let favoriteCount = existing.length;
      const seen = new Set<string>();
      const items: SavedListToFavoritesItemResult[] = [];
      let addedCount = 0;
      let alreadyFavoriteCount = 0;
      for (const row of rows) {
        if (seen.has(row.productId)) {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'duplicate_in_list',
          });
          continue;
        }
        seen.add(row.productId);
        if (favoriteIds.has(row.productId)) {
          alreadyFavoriteCount += 1;
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'already_favorite',
          });
          continue;
        }
        const product = productOf.get(row.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_unavailable',
          });
          continue;
        }
        if (favoriteCount >= MAX_FAVORITES_PER_CUSTOMER) {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_favorites_limit',
          });
          continue;
        }
        const prices = product.variants.map(
          (v) => product.priceYer + v.priceDeltaYer,
        );
        await tx.customerFavorite.create({
          data: {
            customerId: actor.userId, productId: product.id,
            nameSnapshotAr: product.nameAr,
            priceSnapshotYer: prices.length
              ? Math.min(...prices) : null,
          },
        });
        favoriteIds.add(product.id);
        favoriteCount += 1;
        addedCount += 1;
        items.push({
          productId: row.productId, variantId: row.variantId,
          outcome: 'added',
        });
      }
      const stored: SavedListToFavoritesStoredResult = {
        sourceListId: source.id,
        lineCount: rows.length,
        addedCount,
        alreadyFavoriteCount,
        skippedCount: items.length - addedCount - alreadyFavoriteCount,
        favoriteCountAfter: favoriteCount,
        items,
      };
      await this.audit(
        tx, actor.userId, source.id,
        'saved_list_copied_to_favorites',
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
      list: await this.detail(actor, outcome.stored.sourceListId),
    };
  }


  /**
   * الدفعة 115: نسخ سلة العميل كلها إلى المفضلة.
   * فحص الكود: نسخ السلة إلى قائمة (95) ونسخ
   * قائمة إلى المفضلة (114) وإضافة المفضلة إلى
   * السلة (103) قائمة، ونسخ السلة إلى المفضلة
   * غائب، فبُني. العميل وحده لسلته بجسم صارم
   * {idempotencyKey?} يعيد النتيجة نفسها بلا
   * أثر ثانٍ ومفتاح لطلب مختلف 409، وتدقيق
   * cart_copied_to_favorites بالنتيجة. المفضلة
   * على مستوى المنتج: أسطر متغيرات المنتج نفسه
   * تُختصر لأول سطر والباقي duplicate_in_cart،
   * والموجود already_favorite بلقطته الأولى،
   * والجديد بلقطة اسم وأرخص سعر متغير نشط
   * حالي (أو null، والنافد يُضاف لتنبيه
   * العودة)، وغير المتاح يُتخطى بسبب معلن بلا
   * تسريب سعر حالي، وعند حد 200 يُتخطى الجديد
   * بلا إيقاف الباقي. السلة لا تُمسّ ولا حجز
   * مخزون ولا طلب أو دفع. أقفال القوائم ثم
   * السلة ثم المفضلة (ترتيب 103) تسلسل
   * التزامن، وفشل منتصف المعاملة rollback
   * للإضافة وتدقيقها.
   */
  async copyCartToFavorites(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<CartToFavoritesResult> {
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action: 'cart_copied_to_favorites',
    });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await this.lockCart(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`favorites:${actor.userId}`}))`;
      const prior = await this.replay<CartToFavoritesStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const rows = await tx.cartItem.findMany({
        where: { customerId: actor.userId },
        orderBy: { seq: 'asc' },
        select: { productId: true, variantId: true },
      });
      const productIds = [...new Set(rows.map((r) => r.productId))];
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, nameAr: true, priceYer: true, status: true,
              archivedAt: true, deletedAt: true,
              seller: { select: { status: true } },
              variants: {
                where: { deletedAt: null, isActive: true },
                select: { priceDeltaYer: true },
              },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const existing = await tx.customerFavorite.findMany({
        where: { customerId: actor.userId },
        select: { productId: true },
      });
      const favoriteIds = new Set(existing.map((f) => f.productId));
      let favoriteCount = existing.length;
      const seen = new Set<string>();
      const items: CartToFavoritesItemResult[] = [];
      let addedCount = 0;
      let alreadyFavoriteCount = 0;
      for (const row of rows) {
        if (seen.has(row.productId)) {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'duplicate_in_cart',
          });
          continue;
        }
        seen.add(row.productId);
        if (favoriteIds.has(row.productId)) {
          alreadyFavoriteCount += 1;
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'already_favorite',
          });
          continue;
        }
        const product = productOf.get(row.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_unavailable',
          });
          continue;
        }
        if (favoriteCount >= MAX_FAVORITES_PER_CUSTOMER) {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_favorites_limit',
          });
          continue;
        }
        const prices = product.variants.map(
          (v) => product.priceYer + v.priceDeltaYer,
        );
        await tx.customerFavorite.create({
          data: {
            customerId: actor.userId, productId: product.id,
            nameSnapshotAr: product.nameAr,
            priceSnapshotYer: prices.length
              ? Math.min(...prices) : null,
          },
        });
        favoriteIds.add(product.id);
        favoriteCount += 1;
        addedCount += 1;
        items.push({
          productId: row.productId, variantId: row.variantId,
          outcome: 'added',
        });
      }
      const stored: CartToFavoritesStoredResult = {
        cartLineCount: rows.length,
        addedCount,
        alreadyFavoriteCount,
        skippedCount: items.length - addedCount - alreadyFavoriteCount,
        favoriteCountAfter: favoriteCount,
        items,
      };
      await this.audit(
        tx, actor.userId, null,
        'cart_copied_to_favorites',
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
    };
  }

  /**
   * الدفعة 119: نسخ مقارنة العميل كلها إلى
   * المفضلة. فحص الكود: نسخ المقارنة إلى
   * قائمة (98) وإضافتها للسلة (100) ونسخ
   * السلة/قائمة إلى المفضلة (114/115)
   * قائمة، ونسخ المقارنة إلى المفضلة غائب،
   * فبُني. العميل وحده لمقارنته بجسم صارم
   * {idempotencyKey?} يعيد النتيجة نفسها
   * بلا أثر ثانٍ ومفتاح لطلب مختلف 409،
   * وتدقيق compare_copied_to_favorites
   * بالنتيجة. المقارنة والمفضلة على مستوى
   * المنتج: الموجود already_favorite بلقطته
   * الأولى، والجديد بلقطة اسم وأرخص سعر
   * متغير نشط حالي (أو null بلا متغير نشط،
   * والنافد يُضاف لتنبيه العودة)، وغير
   * المتاح يُتخطى بسبب معلن بلا تسريب سعر
   * حالي، وعند حد 200 يُتخطى الجديد بلا
   * إيقاف الباقي. المقارنة لا تُمسّ ولا
   * حجز مخزون ولا طلب أو دفع. أقفال
   * القوائم ثم المقارنة ثم المفضلة تسلسل
   * التزامن، وفشل منتصف المعاملة rollback
   * للإضافة وتدقيقها.
   */
  async copyCompareToFavorites(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<CompareToFavoritesResult> {
    return this.copyProductSetToFavorites(
      actor, input, 'compare',
    ) as Promise<CompareToFavoritesResult>;
  }

  /**
   * الدفعة 120: نسخ «شاهدته مؤخراً» كله إلى
   * المفضلة. فحص الكود: نسخ المشاهدات إلى
   * قائمة (109) وإضافتها للسلة (108) ونسخ
   * المقارنة إلى المفضلة (119) قائمة، ونسخ
   * المشاهدات إلى المفضلة غائب، فبُني. نفس
   * قواعد 119 حرفياً بترتيب الأحدث مشاهدة
   * أولاً: موجود بلقطته وجديد بأرخص سعر
   * متغير نشط أو null والنافد يُضاف وغير
   * المتاح وعند حد 200 يُتخطى بسبب معلن
   * بلا تسريب سعر حالي، وقائمة المشاهدات
   * وحالة إيقاف التسجيل لا تُمسّ ولا حجز
   * أو طلب أو دفع، ومفتاح عدم تكرار
   * اختياري وتدقيق
   * recently_viewed_copied_to_favorites،
   * وأقفال القوائم ثم المشاهدات ثم
   * المفضلة، وفشل منتصف المعاملة rollback.
   */
  async copyRecentlyViewedToFavorites(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<RecentlyViewedToFavoritesResult> {
    return this.copyProductSetToFavorites(
      actor, input, 'recently-viewed',
    ) as Promise<RecentlyViewedToFavoritesResult>;
  }


  /**
   * الدفعة 121: نسخ مفضلة العميل كلها إلى
   * المقارنة. فحص الكود: نسخ المفضلة إلى
   * قائمة (89) وإضافتها للسلة (103) ونسخ
   * المقارنة إلى المفضلة (119) قائمة، ونسخ
   * المفضلة إلى المقارنة غائب، فبُني. العميل
   * وحده لمفضلته بترتيب الأحدث حفظاً أولاً
   * بجسم صارم {idempotencyKey?} يعيد النتيجة
   * نفسها بلا أثر ثانٍ ومفتاح لطلب مختلف
   * 409، وتدقيق favorites_copied_to_compare
   * بالنتيجة. الموجود already_in_compare
   * بلقطته الأولى، والجديد بلقطة اسم حالي
   * (النافد يُضاف للمقارنة)، وغير المتاح أو
   * عند حد المقارنة (4) يُتخطى بسبب معلن
   * بلا تسريب سعر حالي وبلا إيقاف الباقي.
   * المفضلة لا تُمسّ ولا حجز مخزون ولا طلب
   * أو دفع. أقفال القوائم ثم المفضلة ثم
   * المقارنة تسلسل التزامن مع إضافة/مسح
   * المفضلة وإضافة/حذف المقارنة، وفشل
   * منتصف المعاملة rollback للإضافة
   * وتدقيقها.
   */
  async copyFavoritesToCompare(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<FavoritesToCompareResult> {
    const action = 'favorites_copied_to_compare';
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({ action });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorites:' + actor.userId}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'compare:' + actor.userId}))`;
      const prior = await this.replay<FavoritesToCompareStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const entries = await tx.customerFavorite.findMany({
        where: { customerId: actor.userId },
        orderBy: { seq: 'desc' },
        select: { productId: true },
      });
      const productIds = entries.map((e) => e.productId);
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, nameAr: true, status: true,
              archivedAt: true, deletedAt: true,
              seller: { select: { status: true } },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const existing = await tx.customerComparisonItem.findMany({
        where: { customerId: actor.userId },
        select: { productId: true },
      });
      const compareIds = new Set(existing.map((c) => c.productId));
      let compareCount = existing.length;
      const items: FavoritesToCompareItemResult[] = [];
      let addedCount = 0;
      let alreadyInCompareCount = 0;
      for (const entry of entries) {
        if (compareIds.has(entry.productId)) {
          alreadyInCompareCount += 1;
          items.push({
            productId: entry.productId,
            outcome: 'already_in_compare',
          });
          continue;
        }
        const product = productOf.get(entry.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: entry.productId,
            outcome: 'skipped_unavailable',
          });
          continue;
        }
        if (compareCount >= MAX_COMPARE_PER_CUSTOMER) {
          items.push({
            productId: entry.productId,
            outcome: 'skipped_compare_limit',
          });
          continue;
        }
        await tx.customerComparisonItem.create({
          data: {
            customerId: actor.userId, productId: product.id,
            nameSnapshotAr: product.nameAr,
          },
        });
        compareIds.add(product.id);
        compareCount += 1;
        addedCount += 1;
        items.push({ productId: entry.productId, outcome: 'added' });
      }
      const stored: FavoritesToCompareStoredResult = {
        favoriteCount: entries.length,
        addedCount,
        alreadyInCompareCount,
        skippedCount:
          items.length - addedCount - alreadyInCompareCount,
        compareCountAfter: compareCount,
        items,
      };
      await this.audit(
        tx, actor.userId, null, action,
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
    };
  }

  /**
   * الدفعة 124: نسخ سلة العميل كلها إلى
   * المقارنة. فحص الكود: نسخ السلة إلى
   * قائمة (95) وإلى المفضلة (115) ونسخ
   * المفضلة إلى المقارنة (121) قائمة،
   * ونسخ السلة إلى المقارنة غائب، فبُني.
   * العميل وحده لسلته بترتيب أسطرها بجسم
   * صارم {idempotencyKey?} يعيد النتيجة
   * نفسها بلا أثر ثانٍ ومفتاح لطلب مختلف
   * 409، وتدقيق cart_copied_to_compare
   * بالنتيجة. المقارنة على مستوى المنتج:
   * متغيرات المنتج نفسه تُختصر لأول سطر
   * والباقي duplicate_in_cart، والموجود
   * already_in_compare بلقطته الأولى،
   * والجديد بلقطة اسم حالي (النافد يُضاف
   * للمقارنة)، وغير المتاح أو عند حد
   * المقارنة (4) يُتخطى بسبب معلن بلا
   * تسريب سعر حالي وبلا إيقاف الباقي.
   * السلة لا تُمسّ ولا حجز مخزون ولا طلب
   * أو دفع. أقفال القوائم ثم السلة ثم
   * المقارنة تسلسل التزامن، وفشل منتصف
   * المعاملة rollback للإضافة وتدقيقها.
   */
  async copyCartToCompare(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<CartToCompareResult> {
    const action = 'cart_copied_to_compare';
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({ action });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await this.lockCart(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'compare:' + actor.userId}))`;
      const prior = await this.replay<CartToCompareStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const rows = await tx.cartItem.findMany({
        where: { customerId: actor.userId },
        orderBy: { seq: 'asc' },
        select: { productId: true, variantId: true },
      });
      const productIds = [...new Set(rows.map((r) => r.productId))];
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, nameAr: true, status: true,
              archivedAt: true, deletedAt: true,
              seller: { select: { status: true } },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const existing = await tx.customerComparisonItem.findMany({
        where: { customerId: actor.userId },
        select: { productId: true },
      });
      const compareIds = new Set(existing.map((c) => c.productId));
      let compareCount = existing.length;
      const seen = new Set<string>();
      const items: CartToCompareItemResult[] = [];
      let addedCount = 0;
      let alreadyInCompareCount = 0;
      for (const row of rows) {
        if (seen.has(row.productId)) {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'duplicate_in_cart',
          });
          continue;
        }
        seen.add(row.productId);
        if (compareIds.has(row.productId)) {
          alreadyInCompareCount += 1;
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'already_in_compare',
          });
          continue;
        }
        const product = productOf.get(row.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_unavailable',
          });
          continue;
        }
        if (compareCount >= MAX_COMPARE_PER_CUSTOMER) {
          items.push({
            productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_compare_limit',
          });
          continue;
        }
        await tx.customerComparisonItem.create({
          data: {
            customerId: actor.userId, productId: product.id,
            nameSnapshotAr: product.nameAr,
          },
        });
        compareIds.add(product.id);
        compareCount += 1;
        addedCount += 1;
        items.push({
          productId: row.productId, variantId: row.variantId,
          outcome: 'added',
        });
      }
      const stored: CartToCompareStoredResult = {
        cartLineCount: rows.length,
        addedCount,
        alreadyInCompareCount,
        skippedCount:
          items.length - addedCount - alreadyInCompareCount,
        compareCountAfter: compareCount,
        items,
      };
      await this.audit(
        tx, actor.userId, null, action,
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
    };
  }


  /**
   * الدفعة 127: نسخ «شاهدته مؤخراً» كله إلى المقارنة.
   * فحص الكود: نسخ المشاهدات إلى قائمة (109) وإلى
   * المفضلة (120) وإضافتها للسلة (108) ونسخ
   * المفضلة/السلة إلى المقارنة (121/124) قائمة،
   * ونسخ المشاهدات إلى المقارنة غائب، فبُني. العميل
   * وحده بترتيب الأحدث مشاهدة أولاً بجسم صارم
   * {idempotencyKey?} يعيد النتيجة نفسها بلا أثر
   * ثانٍ ومفتاح لطلب مختلف 409، وتدقيق
   * recently_viewed_copied_to_compare بالنتيجة.
   * الموجود already_in_compare بلقطته الأولى،
   * والجديد بلقطة اسم حالي (النافد يُضاف)، وغير
   * المتاح أو عند حد المقارنة (4) يُتخطى بسبب معلن
   * بلا تسريب سعر حالي وبلا إيقاف الباقي. المشاهدات
   * وحالة إيقاف التسجيل لا تُمسّ ولا حجز أو طلب أو
   * دفع. أقفال القوائم ثم المشاهدات ثم المقارنة
   * تسلسل التزامن، وفشل منتصف المعاملة rollback.
   */
  async copyRecentlyViewedToCompare(
    actor: AuthPrincipal, input: unknown,
  ): Promise<RecentlyViewedToCompareResult> {
    const action = 'recently_viewed_copied_to_compare';
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({ action });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'recently-viewed:' + actor.userId}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'compare:' + actor.userId}))`;
      const prior = await this.replay<RecentlyViewedToCompareStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash);
      if (prior) return { stored: prior, alreadyApplied: true };
      const entries = await tx.customerRecentlyViewed.findMany({
        where: { customerId: actor.userId },
        orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
        select: { productId: true },
      });
      const productIds = entries.map((e) => e.productId);
      const products = productIds.length ? await tx.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, nameAr: true, status: true, archivedAt: true,
          deletedAt: true, seller: { select: { status: true } } },
      }) : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const existing = await tx.customerComparisonItem.findMany({
        where: { customerId: actor.userId }, select: { productId: true } });
      const compareIds = new Set(existing.map((c) => c.productId));
      let compareCount = existing.length;
      const items: RecentlyViewedToCompareItemResult[] = [];
      let addedCount = 0; let alreadyInCompareCount = 0;
      for (const entry of entries) {
        if (compareIds.has(entry.productId)) {
          alreadyInCompareCount += 1;
          items.push({ productId: entry.productId, outcome: 'already_in_compare' });
          continue;
        }
        const product = productOf.get(entry.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published' || product.seller.status !== 'active') {
          items.push({ productId: entry.productId, outcome: 'skipped_unavailable' });
          continue;
        }
        if (compareCount >= MAX_COMPARE_PER_CUSTOMER) {
          items.push({ productId: entry.productId, outcome: 'skipped_compare_limit' });
          continue;
        }
        await tx.customerComparisonItem.create({ data: {
          customerId: actor.userId, productId: product.id,
          nameSnapshotAr: product.nameAr } });
        compareIds.add(product.id); compareCount += 1; addedCount += 1;
        items.push({ productId: entry.productId, outcome: 'added' });
      }
      const stored: RecentlyViewedToCompareStoredResult = {
        recentlyViewedCount: entries.length, addedCount,
        alreadyInCompareCount,
        skippedCount: items.length - addedCount - alreadyInCompareCount,
        compareCountAfter: compareCount, items };
      await this.audit(tx, actor.userId, null, action,
        { ...stored }, idempotencyKey, requestHash);
      return { stored, alreadyApplied: false };
    });
    return { ...outcome.stored, alreadyApplied: outcome.alreadyApplied };
  }

  /**
   * الدفعة 128: نسخ قائمة محفوظة كاملة إلى المقارنة.
   * فحص الكود: نسخ القائمة إلى المفضلة (114)
   * وإضافتها للسلة ونسخ المفضلة/السلة/المشاهدات
   * إلى المقارنة (121/124/127) قائمة، ونسخ قائمة
   * إلى المقارنة غائب، فبُني. العميل وحده لقائمته
   * (غيره 404) بترتيب أسطرها بجسم صارم
   * {idempotencyKey?} يعيد النتيجة نفسها بلا أثر
   * ثانٍ ومفتاح لطلب مختلف 409، وتدقيق
   * saved_list_copied_to_compare بالنتيجة. المقارنة
   * على مستوى المنتج: متغيرات المنتج نفسه تُختصر
   * لأول سطر والباقي duplicate_in_list، والموجود
   * already_in_compare بلقطته الأولى، والجديد
   * بلقطة اسم حالي (النافد يُضاف)، وغير المتاح أو
   * عند حد المقارنة (4) يُتخطى بسبب معلن بلا
   * تسريب سعر حالي وبلا إيقاف الباقي. القائمة لا
   * تُمسّ ولا حجز أو طلب أو دفع. أقفال القوائم ثم
   * المقارنة تسلسل التزامن، وفشل منتصف المعاملة
   * rollback للإضافة وتدقيقها.
   */
  async copyListToCompare(
    actor: AuthPrincipal, listIdInput: string, input: unknown,
  ): Promise<SavedListToCompareResult> {
    const listId = idField(listIdInput, 'INVALID_LIST');
    const action = 'saved_list_copied_to_compare';
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({ action, sourceListId: listId });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'compare:' + actor.userId}))`;
      const prior = await this.replay<SavedListToCompareStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash);
      if (prior) return { stored: prior, alreadyApplied: true };
      const source = await this.ownList(tx, actor.userId, listId);
      const rows = await tx.customerSavedListItem.findMany({
        where: { listId: source.id, customerId: actor.userId },
        orderBy: { seq: 'asc' },
        select: { productId: true, variantId: true } });
      const productIds = [...new Set(rows.map((r) => r.productId))];
      const products = productIds.length ? await tx.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, nameAr: true, status: true, archivedAt: true,
          deletedAt: true, seller: { select: { status: true } } },
      }) : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const existing = await tx.customerComparisonItem.findMany({
        where: { customerId: actor.userId }, select: { productId: true } });
      const compareIds = new Set(existing.map((c) => c.productId));
      let compareCount = existing.length;
      const seen = new Set<string>();
      const items: SavedListToCompareItemResult[] = [];
      let addedCount = 0; let alreadyInCompareCount = 0;
      for (const row of rows) {
        if (seen.has(row.productId)) {
          items.push({ productId: row.productId, variantId: row.variantId,
            outcome: 'duplicate_in_list' }); continue;
        }
        seen.add(row.productId);
        if (compareIds.has(row.productId)) {
          alreadyInCompareCount += 1;
          items.push({ productId: row.productId, variantId: row.variantId,
            outcome: 'already_in_compare' }); continue;
        }
        const product = productOf.get(row.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published' || product.seller.status !== 'active') {
          items.push({ productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_unavailable' }); continue;
        }
        if (compareCount >= MAX_COMPARE_PER_CUSTOMER) {
          items.push({ productId: row.productId, variantId: row.variantId,
            outcome: 'skipped_compare_limit' }); continue;
        }
        await tx.customerComparisonItem.create({ data: {
          customerId: actor.userId, productId: product.id,
          nameSnapshotAr: product.nameAr } });
        compareIds.add(product.id); compareCount += 1; addedCount += 1;
        items.push({ productId: row.productId, variantId: row.variantId,
          outcome: 'added' });
      }
      const stored: SavedListToCompareStoredResult = {
        sourceListId: source.id, lineCount: rows.length, addedCount,
        alreadyInCompareCount,
        skippedCount: items.length - addedCount - alreadyInCompareCount,
        compareCountAfter: compareCount, items };
      await this.audit(tx, actor.userId, source.id, action,
        { ...stored }, idempotencyKey, requestHash);
      return { stored, alreadyApplied: false };
    });
    return { ...outcome.stored, alreadyApplied: outcome.alreadyApplied,
      list: await this.detail(actor, outcome.stored.sourceListId) };
  }

  private async copyProductSetToFavorites(
    actor: AuthPrincipal,
    input: unknown,
    kind: 'compare' | 'recently-viewed',
  ): Promise<
    CompareToFavoritesResult | RecentlyViewedToFavoritesResult
  > {
    const action = kind === 'compare'
      ? 'compare_copied_to_favorites'
      : 'recently_viewed_copied_to_favorites';
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({ action });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${kind}:${actor.userId}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`favorites:${actor.userId}`}))`;
      const prior = await this.replay<
        CompareToFavoritesStoredResult
        | RecentlyViewedToFavoritesStoredResult
      >(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      const entries = kind === 'compare'
        ? await tx.customerComparisonItem.findMany({
            where: { customerId: actor.userId },
            orderBy: { seq: 'asc' },
            select: { productId: true },
          })
        : await tx.customerRecentlyViewed.findMany({
            where: { customerId: actor.userId },
            orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
            select: { productId: true },
          });
      const productIds = entries.map((e) => e.productId);
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, nameAr: true, priceYer: true, status: true,
              archivedAt: true, deletedAt: true,
              seller: { select: { status: true } },
              variants: {
                where: { deletedAt: null, isActive: true },
                select: { priceDeltaYer: true },
              },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const existing = await tx.customerFavorite.findMany({
        where: { customerId: actor.userId },
        select: { productId: true },
      });
      const favoriteIds = new Set(existing.map((f) => f.productId));
      let favoriteCount = existing.length;
      const items: (
        CompareToFavoritesItemResult
        | RecentlyViewedToFavoritesItemResult
      )[] = [];
      let addedCount = 0;
      let alreadyFavoriteCount = 0;
      for (const entry of entries) {
        if (favoriteIds.has(entry.productId)) {
          alreadyFavoriteCount += 1;
          items.push({
            productId: entry.productId, outcome: 'already_favorite',
          });
          continue;
        }
        const product = productOf.get(entry.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: entry.productId, outcome: 'skipped_unavailable',
          });
          continue;
        }
        if (favoriteCount >= MAX_FAVORITES_PER_CUSTOMER) {
          items.push({
            productId: entry.productId,
            outcome: 'skipped_favorites_limit',
          });
          continue;
        }
        const prices = product.variants.map(
          (v) => product.priceYer + v.priceDeltaYer,
        );
        await tx.customerFavorite.create({
          data: {
            customerId: actor.userId, productId: product.id,
            nameSnapshotAr: product.nameAr,
            priceSnapshotYer: prices.length
              ? Math.min(...prices) : null,
          },
        });
        favoriteIds.add(product.id);
        favoriteCount += 1;
        addedCount += 1;
        items.push({ productId: entry.productId, outcome: 'added' });
      }
      const stored = {
        ...(kind === 'compare'
          ? { compareCount: entries.length }
          : { recentlyViewedCount: entries.length }),
        addedCount,
        alreadyFavoriteCount,
        skippedCount: items.length - addedCount - alreadyFavoriteCount,
        favoriteCountAfter: favoriteCount,
        items,
      } as CompareToFavoritesStoredResult
        | RecentlyViewedToFavoritesStoredResult;
      await this.audit(
        tx, actor.userId, null, action,
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
    };
  }

  /**
   * الدفعة 95: نسخ سلة العميل كلها إلى قائمة محفوظة
   * يملكها (أو الافتراضية كسولاً بلا هدف) دون مساس
   * بالسلة. فحص الكود: نقل سطر سلة واحد لاحقاً (59)
   * ونسخ المفضلة كلها (89) قائمان، ونسخ السلة كلها
   * غائب. كل سطر بمتغيره وكميته الدقيقين، والموجود
   * في الهدف تُجمع كميته وتبقى لقطته الأولى، وغير
   * المتاح يُنسخ بلقطات السلة كما الحفظ لاحقاً بلا
   * تسريب سعر/مخزون حالي، وعند حدي الأسطر (100)
   * وكمية السطر (99) يُتخطى السطر كاملاً بسبب معلن
   * بلا إيقاف الباقي وبلا نسخ جزئي. السلة لا تُمسّ
   * ولا حجز مخزون ولا طلب أو دفع. مفتاح عدم تكرار
   * اختياري يعيد النتيجة نفسها بلا كمية ثانية
   * ومفتاح لطلب مختلف 409، وقفلا قوائم العميل
   * وسلته (ترتيب 59) يسلسلان النسخ المتزامن.
   */
  async copyCartToList(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<SavedListCartCopyResult> {
    const dto = asObject(input, true);
    strictKeys(dto, ['targetListId', 'idempotencyKey']);
    const targetListId = dto.targetListId === undefined
      || dto.targetListId === null
      ? null
      : idField(dto.targetListId, 'INVALID_TARGET_LIST');
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action: 'cart_copied_to_list', targetListId,
    });
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await this.lockCart(tx, actor.userId);
      const prior = await this.replay<SavedListCartCopyStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, alreadyApplied: true };
      let target = targetListId
        ? await this.ownList(tx, actor.userId, targetListId)
        : await tx.customerSavedList.findFirst({
            where: { customerId: actor.userId, isDefault: true },
          });
      if (!target) {
        const count = await tx.customerSavedList.count({
          where: { customerId: actor.userId },
        });
        if (count >= MAX_SAVED_LISTS_PER_CUSTOMER) {
          throw conflict(
            'SAVED_LIST_LIMIT',
            `بلغت حد القوائم المحفوظة (${MAX_SAVED_LISTS_PER_CUSTOMER})؛ احذف قائمة أولاً`,
            `Saved list limit reached (${MAX_SAVED_LISTS_PER_CUSTOMER}); delete a list first`,
          );
        }
        target = await tx.customerSavedList.create({
          data: {
            id: randomUUID(), customerId: actor.userId,
            name: DEFAULT_SAVED_LIST_NAME, isDefault: true,
          },
        });
      }
      const cartLines = await tx.cartItem.findMany({
        where: { customerId: actor.userId },
        orderBy: { seq: 'asc' },
      });
      const productIds = [...new Set(cartLines.map((l) => l.productId))];
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, sellerId: true, nameAr: true, nameEn: true,
              priceYer: true, status: true, archivedAt: true,
              deletedAt: true,
              seller: {
                select: {
                  id: true, nameAr: true, nameEn: true, status: true,
                },
              },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      await this.lockSellersAndVariants(
        tx,
        products.map((p) => p.sellerId),
        cartLines.map((l) => l.variantId),
      );
      const variants = cartLines.length
        ? await tx.productVariant.findMany({
            where: { id: { in: cartLines.map((l) => l.variantId) } },
            select: {
              id: true, productId: true, nameAr: true, nameEn: true,
              priceDeltaYer: true, isActive: true, deletedAt: true,
            },
          })
        : [];
      const variantOf = new Map(variants.map((v) => [v.id, v]));
      const items: SavedListCartCopyItemResult[] = [];
      let addedLines = 0;
      let mergedLines = 0;
      let changed = false;
      for (const line of cartLines) {
        const product = productOf.get(line.productId);
        const variant = variantOf.get(line.variantId);
        const reason = unavailableReason(product, variant, line.productId);
        const available = !reason && !!product && !!variant;
        const existing = await tx.customerSavedListItem.findUnique({
          where: {
            listId_productId_variantId: {
              listId: target.id, productId: line.productId,
              variantId: line.variantId,
            },
          },
        });
        if (existing
          && existing.quantity + line.quantity
            > MAX_SAVED_LIST_QTY_PER_LINE) {
          items.push({
            productId: line.productId, variantId: line.variantId,
            outcome: 'skipped_quantity_limit',
            quantity: line.quantity,
            quantityAfter: existing.quantity, available,
          });
          continue;
        }
        if (!existing) {
          const lineCount = await tx.customerSavedListItem.count({
            where: { listId: target.id },
          });
          if (lineCount >= MAX_SAVED_LIST_LINES) {
            items.push({
              productId: line.productId, variantId: line.variantId,
              outcome: 'skipped_line_limit',
              quantity: line.quantity, quantityAfter: null, available,
            });
            continue;
          }
        }
        const currentPrice = product && variant
          ? product.priceYer + variant.priceDeltaYer : null;
        const snapshotPrice = available && currentPrice !== null
          ? currentPrice : line.unitPriceAtAddYer;
        const merged = await this.mergeLine(
          tx, actor.userId, target.id, {
            productId: line.productId, variantId: line.variantId,
            sellerId: product?.sellerId ?? line.sellerId,
            quantity: line.quantity,
            unitPriceAtAddYer: snapshotPrice,
            priceDropLastAlertedYer: currentPrice !== null
              && currentPrice < snapshotPrice ? currentPrice : null,
            productNameAr: available
              ? product!.nameAr : line.productNameAr,
            productNameEn: available
              ? product!.nameEn : line.productNameEn,
            variantNameAr: available
              ? variant!.nameAr : line.variantNameAr,
            variantNameEn: available
              ? variant!.nameEn : line.variantNameEn,
            sellerNameAr: product?.seller.nameAr ?? null,
            sellerNameEn: product?.seller.nameEn ?? null,
          }, now,
        );
        changed = true;
        if (merged.merged) mergedLines += 1;
        else addedLines += 1;
        items.push({
          productId: line.productId, variantId: line.variantId,
          outcome: merged.merged ? 'merged' : 'added',
          quantity: line.quantity,
          quantityAfter: merged.quantityAfter, available,
        });
      }
      if (changed) await this.touchList(tx, target.id, now);
      const stored: SavedListCartCopyStoredResult = {
        targetListId: target.id,
        listName: target.name, isDefault: target.isDefault,
        cartLineCount: cartLines.length,
        addedLines, mergedLines,
        skippedLines: items.length - addedLines - mergedLines,
        items,
      };
      await this.audit(
        tx, actor.userId, target.id, 'cart_copied_to_list',
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
      list: await this.detailOrEmpty(
        actor, outcome.stored.targetListId, outcome.stored),
    };
  }

  /**
   * الدفعة 98: نسخ مقارنة العميل كلها إلى قائمة
   * محفوظة يملكها (أو الافتراضية كسولاً بلا هدف)
   * دون مساس بالمقارنة. فحص الكود: نسخ المفضلة
   * كلها (89) ونسخ السلة كلها (95) ومسح المقارنة
   * قائمة، ونسخ المقارنة كلها غائب. المقارنة على
   * مستوى المنتج (حدها 4) فالخادم يختار أرخص
   * متغير نشط غير محذوف (تعادل: ترتيب العرض ثم
   * المعرّف) ولو نافداً، بلقطة سعر حالي وكمية 1،
   * والموجود في الهدف بالمتغير نفسه تُجمع كميته
   * +1 وتبقى لقطته الأولى. نتيجة صريحة لكل منتج:
   * غير المتاح (غير منشور/مؤرشف/محذوف/بائع موقوف)
   * أو بلا متغير نشط أو عند حدي أسطر الهدف (100)
   * وكمية السطر (99) يُتخطى بسبب معلن بلا إيقاف
   * الباقي وبلا تسريب سعر/مخزون حالي لغير المتاح.
   * المقارنة نفسها لا تُمسّ ولا حجز مخزون أو طلب
   * أو دفع. مفتاح عدم تكرار اختياري يعيد النتيجة
   * نفسها بلا كمية ثانية ومفتاح لطلب مختلف 409،
   * وقفلا قوائم العميل ومقارنته يسلسلان النسخ
   * المتزامن مع إضافة المقارنة ومسحها.
   */
  async copyCompareToList(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<SavedListCompareCopyResult> {
    return this.copyProductSetToList(
      actor, input, 'compare',
    ) as Promise<SavedListCompareCopyResult>;
  }

  /**
   * الدفعة 109: نسخ «شاهدته مؤخراً» كله إلى قائمة
   * محفوظة يملكها العميل (أو الافتراضية كسولاً بلا
   * هدف) دون مساس بالمشاهدات. فحص الكود: نسخ
   * المفضلة (89) والسلة (95) والمقارنة (98) كلها
   * إلى قائمة وإضافة المشاهدات للسلة (108) ومسحها
   * (68) قائمة، ونسخ المشاهدات كلها إلى قائمة غائب.
   * نفس قواعد 98 حرفياً بترتيب الأحدث مشاهدة أولاً:
   * أرخص متغير نشط وكمية 1 ولقطة سعر حالي ودمج
   * موجود وتخطي صريح لغير المتاح/بلا متغير/عند
   * حدود الأسطر والكمية بلا تسريب حالي لغير
   * المتاح، وقائمة المشاهدات وحالة إيقاف التسجيل
   * لا تُمسّ ولا حجز أو طلب أو دفع، ومفتاح عدم
   * تكرار اختياري وتدقيق
   * recently_viewed_copied_to_list، وقفلا قوائم
   * العميل ومشاهداته (قفل 68 نفسه) يسلسلان النسخ
   * المتزامن مع تسجيل مشاهدة ومسحها.
   */
  async copyRecentlyViewedToList(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<SavedListRecentlyViewedCopyResult> {
    return this.copyProductSetToList(
      actor, input, 'recently-viewed',
    ) as Promise<SavedListRecentlyViewedCopyResult>;
  }

  private async copyProductSetToList(
    actor: AuthPrincipal,
    input: unknown,
    kind: 'compare' | 'recently-viewed',
  ): Promise<
    SavedListCompareCopyResult | SavedListRecentlyViewedCopyResult
  > {
    const action = kind === 'compare'
      ? 'compare_copied_to_list'
      : 'recently_viewed_copied_to_list';
    const dto = asObject(input, true);
    strictKeys(dto, ['targetListId', 'idempotencyKey']);
    const targetListId = dto.targetListId === undefined
      || dto.targetListId === null
      ? null
      : idField(dto.targetListId, 'INVALID_TARGET_LIST');
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action, targetListId,
    });
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${kind}:${actor.userId}`}))`;
      const prior = await this.replay<
        SavedListCompareCopyStoredResult
        | SavedListRecentlyViewedCopyStoredResult
      >(tx, actor.userId, idempotencyKey, requestHash);
      if (prior) return { stored: prior, alreadyApplied: true };
      let target = targetListId
        ? await this.ownList(tx, actor.userId, targetListId)
        : await tx.customerSavedList.findFirst({
            where: { customerId: actor.userId, isDefault: true },
          });
      if (!target) {
        const count = await tx.customerSavedList.count({
          where: { customerId: actor.userId },
        });
        if (count >= MAX_SAVED_LISTS_PER_CUSTOMER) {
          throw conflict(
            'SAVED_LIST_LIMIT',
            `بلغت حد القوائم المحفوظة (${MAX_SAVED_LISTS_PER_CUSTOMER})؛ احذف قائمة أولاً`,
            `Saved list limit reached (${MAX_SAVED_LISTS_PER_CUSTOMER}); delete a list first`,
          );
        }
        target = await tx.customerSavedList.create({
          data: {
            id: randomUUID(), customerId: actor.userId,
            name: DEFAULT_SAVED_LIST_NAME, isDefault: true,
          },
        });
      }
      const entries = kind === 'compare'
        ? await tx.customerComparisonItem.findMany({
            where: { customerId: actor.userId },
            orderBy: { seq: 'asc' },
            select: { productId: true },
          })
        : await tx.customerRecentlyViewed.findMany({
            where: { customerId: actor.userId },
            orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
            select: { productId: true },
          });
      const productIds = entries.map((c) => c.productId);
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, sellerId: true, nameAr: true, nameEn: true,
              priceYer: true, status: true, archivedAt: true,
              deletedAt: true,
              seller: {
                select: {
                  id: true, nameAr: true, nameEn: true, status: true,
                },
              },
              variants: {
                where: { deletedAt: null, isActive: true },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
                select: {
                  id: true, nameAr: true, nameEn: true,
                  priceDeltaYer: true, sortOrder: true,
                },
              },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const items: SavedListCompareCopyItemResult[] = [];
      let addedLines = 0;
      let mergedLines = 0;
      let changed = false;
      for (const entry of entries) {
        const product = productOf.get(entry.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: entry.productId, variantId: null,
            outcome: 'skipped_unavailable', quantityAfter: null,
          });
          continue;
        }
        const variant = [...product.variants].sort((a, b) =>
          (product.priceYer + a.priceDeltaYer)
            - (product.priceYer + b.priceDeltaYer)
          || a.sortOrder - b.sortOrder
          || a.id.localeCompare(b.id))[0];
        if (!variant) {
          items.push({
            productId: entry.productId, variantId: null,
            outcome: 'skipped_no_variant', quantityAfter: null,
          });
          continue;
        }
        const existing = await tx.customerSavedListItem.findUnique({
          where: {
            listId_productId_variantId: {
              listId: target.id, productId: product.id,
              variantId: variant.id,
            },
          },
        });
        if (existing
          && existing.quantity + 1 > MAX_SAVED_LIST_QTY_PER_LINE) {
          items.push({
            productId: product.id, variantId: variant.id,
            outcome: 'skipped_quantity_limit',
            quantityAfter: existing.quantity,
          });
          continue;
        }
        if (!existing) {
          const lineCount = await tx.customerSavedListItem.count({
            where: { listId: target.id },
          });
          if (lineCount >= MAX_SAVED_LIST_LINES) {
            items.push({
              productId: product.id, variantId: variant.id,
              outcome: 'skipped_line_limit', quantityAfter: null,
            });
            continue;
          }
        }
        const merged = await this.mergeLine(
          tx, actor.userId, target.id, {
            productId: product.id, variantId: variant.id,
            sellerId: product.sellerId, quantity: 1,
            unitPriceAtAddYer: product.priceYer + variant.priceDeltaYer,
            productNameAr: product.nameAr, productNameEn: product.nameEn,
            variantNameAr: variant.nameAr, variantNameEn: variant.nameEn,
            sellerNameAr: product.seller.nameAr,
            sellerNameEn: product.seller.nameEn,
          }, now,
        );
        changed = true;
        if (merged.merged) mergedLines += 1;
        else addedLines += 1;
        items.push({
          productId: product.id, variantId: variant.id,
          outcome: merged.merged ? 'merged' : 'added',
          quantityAfter: merged.quantityAfter,
        });
      }
      if (changed) await this.touchList(tx, target.id, now);
      const stored = {
        targetListId: target.id,
        listName: target.name, isDefault: target.isDefault,
        ...(kind === 'compare'
          ? { compareCount: entries.length }
          : { recentlyViewedCount: entries.length }),
        addedLines, mergedLines,
        skippedLines: items.length - addedLines - mergedLines,
        items,
      } as SavedListCompareCopyStoredResult
        | SavedListRecentlyViewedCopyStoredResult;
      await this.audit(
        tx, actor.userId, target.id, action,
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return {
      ...outcome.stored,
      alreadyApplied: outcome.alreadyApplied,
      list: await this.detailOrEmpty(
        actor, outcome.stored.targetListId, outcome.stored),
    };
  }


  /**
   * الدفعة 100: إضافة مقارنة العميل كلها إلى سلته.
   * فحص الكود: نسخ المقارنة إلى قائمة (98) وإضافة
   * قائمة محفوظة للسلة ومسح المقارنة قائمة، وإضافة
   * المقارنة كلها للسلة غائبة. كل منتج بأرخص متغير
   * نشط غير محذوف وكمية 1 بلقطة سعر حالي، والموجود
   * في السلة بالمتغير نفسه تُجمع كميته +1 وتبقى
   * لقطته الأولى. نتيجة صريحة لكل منتج: غير المتاح
   * أو بلا متغير نشط أو نافد أو عند حدود السلة
   * (سطر/كمية سطر/إجمالي) أو مخزون لا يكفي فوق
   * الموجود يُتخطى بسبب معلن بلا إيقاف الباقي وبلا
   * تسريب سعر/مخزون حالي لغير المتاح. المقارنة لا
   * تُمسّ ولا حجز مخزون أو طلب أو دفع. مفتاح عدم
   * تكرار اختياري يعيد النتيجة نفسها بلا كمية ثانية
   * ومفتاح لطلب مختلف 409، وأقفال القوائم/السلة/
   * المقارنة ثم بائعين/متغيرات مرتبة تسلسل التزامن.
   */
  async addCompareToCart(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<CompareAddToCartResult> {
    return this.addProductSetToCart(actor, input, 'compare') as Promise<
      CompareAddToCartResult
    >;
  }

  /**
   * الدفعة 103: إضافة مفضلة العميل كلها إلى سلته.
   * فحص الكود: نسخ المفضلة إلى قائمة (89) وإضافة
   * المقارنة كلها للسلة (100) ومسح المفضلة (92)
   * قائمة، وإضافة المفضلة كلها للسلة غائبة. نفس
   * قواعد 100 حرفياً: أرخص متغير نشط وكمية 1
   * ودمج موجود وتخطي صريح لغير المتاح/النافد وعند
   * حدود السلة/المخزون بلا تسريب حالي لغير المتاح،
   * والمفضلة لا تُمسّ ولا حجز أو طلب أو دفع،
   * ومفتاح عدم تكرار اختياري وتدقيق
   * favorites_added_to_cart، وأقفال القوائم/السلة/
   * المفضلة ثم بائعين/متغيرات مرتبة.
   */
  async addFavoritesToCart(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<FavoritesAddToCartResult> {
    return this.addProductSetToCart(actor, input, 'favorites') as Promise<
      FavoritesAddToCartResult
    >;
  }

  /**
   * الدفعة 108: إضافة «شاهدته مؤخراً» كله إلى
   * سلة العميل. فحص الكود: إضافة المقارنة (100)
   * والمفضلة (103) كلها للسلة ومسح المشاهدات
   * (68) قائمة، وإضافة المشاهدات كلها للسلة
   * غائبة. نفس قواعد 100 حرفياً بترتيب الأحدث
   * مشاهدة أولاً: أرخص متغير نشط وكمية 1 ودمج
   * موجود وتخطي صريح لغير المتاح/النافد وعند
   * حدود السلة/المخزون بلا تسريب حالي لغير
   * المتاح، وقائمة المشاهدات وحالة إيقاف التسجيل
   * لا تُمسّ ولا حجز أو طلب أو دفع، ومفتاح عدم
   * تكرار اختياري وتدقيق
   * recently_viewed_added_to_cart، وأقفال
   * القوائم/السلة/المشاهدات (قفل 68 نفسه) ثم
   * بائعين/متغيرات مرتبة.
   */
  async addRecentlyViewedToCart(
    actor: AuthPrincipal,
    input: unknown,
  ): Promise<RecentlyViewedAddToCartResult> {
    return this.addProductSetToCart(
      actor, input, 'recently-viewed',
    ) as Promise<RecentlyViewedAddToCartResult>;
  }

  private async addProductSetToCart(
    actor: AuthPrincipal,
    input: unknown,
    kind: 'compare' | 'favorites' | 'recently-viewed',
  ): Promise<
    CompareAddToCartResult | FavoritesAddToCartResult
    | RecentlyViewedAddToCartResult
  > {
    const action = kind === 'compare'
      ? 'compare_added_to_cart'
      : kind === 'favorites'
        ? 'favorites_added_to_cart'
        : 'recently_viewed_added_to_cart';
    const dto = asObject(input, true);
    strictKeys(dto, ['idempotencyKey']);
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({ action });
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await this.lockCart(tx, actor.userId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${kind}:${actor.userId}`}))`;
      const prior = await this.replay<
        CompareAddToCartStoredResult | FavoritesAddToCartStoredResult
        | RecentlyViewedAddToCartStoredResult
      >(tx, actor.userId, idempotencyKey, requestHash);
      if (prior) return { stored: prior, alreadyApplied: true };
      const entries = kind === 'compare'
        ? await tx.customerComparisonItem.findMany({
            where: { customerId: actor.userId },
            orderBy: { seq: 'asc' },
            select: { productId: true },
          })
        : kind === 'favorites'
          ? await tx.customerFavorite.findMany({
              where: { customerId: actor.userId },
              orderBy: { seq: 'asc' },
              select: { productId: true },
            })
          : await tx.customerRecentlyViewed.findMany({
              where: { customerId: actor.userId },
              orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
              select: { productId: true },
            });
      const productIds = entries.map((c) => c.productId);
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, sellerId: true, nameAr: true, nameEn: true,
              priceYer: true, status: true, archivedAt: true,
              deletedAt: true,
              seller: {
                select: {
                  id: true, nameAr: true, nameEn: true, status: true,
                },
              },
              variants: {
                where: { deletedAt: null, isActive: true },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
                select: {
                  id: true, nameAr: true, nameEn: true,
                  priceDeltaYer: true, sortOrder: true, stock: true,
                },
              },
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const chosen = new Map<string, (typeof products)[number]['variants'][number]>();
      for (const product of products) {
        const variant = [...product.variants].sort((a, b) =>
          (product.priceYer + a.priceDeltaYer)
            - (product.priceYer + b.priceDeltaYer)
          || a.sortOrder - b.sortOrder
          || a.id.localeCompare(b.id))[0];
        if (variant) chosen.set(product.id, variant);
      }
      await this.lockSellersAndVariants(
        tx,
        products.map((p) => p.sellerId),
        [...chosen.values()].map((v) => v.id),
      );
      // إعادة قراءة مخزون المتغيرات المختارة بعد القفل.
      const lockedVariants = chosen.size
        ? await tx.productVariant.findMany({
            where: { id: { in: [...chosen.values()].map((v) => v.id) } },
            select: { id: true, stock: true, isActive: true, deletedAt: true },
          })
        : [];
      const lockedOf = new Map(lockedVariants.map((v) => [v.id, v]));
      await tx.cart.upsert({
        where: { customerId: actor.userId },
        create: { customerId: actor.userId, updatedAt: now },
        update: {},
      });
      const cartItems = await tx.cartItem.findMany({
        where: { customerId: actor.userId },
      });
      const cartOf = new Map(
        cartItems.map((i) => [`${i.productId}::${i.variantId}`, i]),
      );
      let lineCount = cartItems.length;
      let totalQty = cartItems.reduce((sum, i) => sum + i.quantity, 0);
      const items: CompareAddToCartItemResult[] = [];
      let addedLines = 0;
      let mergedLines = 0;
      for (const entry of entries) {
        const product = productOf.get(entry.productId);
        if (!product || product.deletedAt || product.archivedAt
          || product.status !== 'published'
          || product.seller.status !== 'active') {
          items.push({
            productId: entry.productId, variantId: null,
            outcome: 'skipped_unavailable',
            quantityAfter: null, unitPriceYer: null,
          });
          continue;
        }
        const variant = chosen.get(product.id);
        const locked = variant ? lockedOf.get(variant.id) : undefined;
        if (!variant || !locked || locked.deletedAt || !locked.isActive) {
          items.push({
            productId: product.id, variantId: null,
            outcome: 'skipped_no_variant',
            quantityAfter: null, unitPriceYer: null,
          });
          continue;
        }
        const unitPriceYer = product.priceYer + variant.priceDeltaYer;
        const existing = cartOf.get(`${product.id}::${variant.id}`);
        const existingQty = existing?.quantity ?? 0;
        const skip = (
          outcomeName: CompareAddToCartItemResult['outcome'],
        ) => items.push({
          productId: product.id, variantId: variant.id,
          outcome: outcomeName,
          quantityAfter: existing ? existingQty : null,
          unitPriceYer,
        });
        if (locked.stock <= 0) { skip('skipped_out_of_stock'); continue; }
        if (existingQty + 1 > locked.stock) {
          skip('skipped_insufficient_stock'); continue;
        }
        if (existingQty + 1 > MAX_QTY_PER_LINE) {
          skip('skipped_cart_quantity_limit'); continue;
        }
        if (totalQty + 1 > MAX_CART_TOTAL_QTY) {
          skip('skipped_cart_total_limit'); continue;
        }
        if (!existing && lineCount >= MAX_CART_LINES) {
          skip('skipped_cart_line_limit'); continue;
        }
        if (existing) {
          await tx.cartItem.update({
            where: {
              customerId_productId_variantId: {
                customerId: actor.userId,
                productId: product.id, variantId: variant.id,
              },
            },
            data: { quantity: existingQty + 1, updatedAt: now },
          });
          existing.quantity = existingQty + 1;
          mergedLines += 1;
          items.push({
            productId: product.id, variantId: variant.id,
            outcome: 'merged', quantityAfter: existingQty + 1,
            unitPriceYer,
          });
        } else {
          const created = await tx.cartItem.create({
            data: {
              customerId: actor.userId,
              productId: product.id, variantId: variant.id,
              sellerId: product.sellerId, quantity: 1,
              unitPriceAtAddYer: unitPriceYer,
              productNameAr: product.nameAr,
              productNameEn: product.nameEn,
              variantNameAr: variant.nameAr,
              variantNameEn: variant.nameEn,
              addedAt: now, updatedAt: now,
            },
          });
          cartOf.set(`${product.id}::${variant.id}`, created);
          lineCount += 1;
          addedLines += 1;
          items.push({
            productId: product.id, variantId: variant.id,
            outcome: 'added', quantityAfter: 1, unitPriceYer,
          });
        }
        totalQty += 1;
      }
      if (addedLines + mergedLines > 0) {
        await tx.cart.update({
          where: { customerId: actor.userId },
          data: { updatedAt: now },
        });
      }
      const stored = {
        ...(kind === 'compare'
          ? { compareCount: entries.length }
          : kind === 'favorites'
            ? { favoriteCount: entries.length }
            : { recentlyViewedCount: entries.length }),
        addedLines, mergedLines,
        skippedLines: items.length - addedLines - mergedLines,
        items,
      } as CompareAddToCartStoredResult
        | FavoritesAddToCartStoredResult
        | RecentlyViewedAddToCartStoredResult;
      await this.audit(
        tx, actor.userId, null, action,
        { ...stored }, idempotencyKey, requestHash,
      );
      return { stored, alreadyApplied: false };
    });
    return { ...outcome.stored, alreadyApplied: outcome.alreadyApplied };
  }

  /** دمج سطر في قائمة داخل معاملة قائمة: حدود سطر/كمية صريحة. */
  private async mergeLine(
    tx: Tx,
    customerId: string,
    listId: string,
    line: {
      productId: string; variantId: string; sellerId: string | null;
      quantity: number; unitPriceAtAddYer: number;
      priceDropLastAlertedYer?: number | null;
      productNameAr: string | null; productNameEn: string | null;
      variantNameAr: string | null; variantNameEn: string | null;
      sellerNameAr: string | null; sellerNameEn: string | null;
    },
    now: Date,
  ): Promise<{ quantityAfter: number; merged: boolean }> {
    const existing = await tx.customerSavedListItem.findUnique({
      where: {
        listId_productId_variantId: {
          listId, productId: line.productId, variantId: line.variantId,
        },
      },
    });
    if (existing) {
      const quantityAfter = existing.quantity + line.quantity;
      if (quantityAfter > MAX_SAVED_LIST_QTY_PER_LINE) {
        throw conflict(
          'SAVED_LIST_QUANTITY_LIMIT',
          `كمية السطر في القائمة لا تتجاوز ${MAX_SAVED_LIST_QTY_PER_LINE}`,
          `Saved line quantity cannot exceed ${MAX_SAVED_LIST_QTY_PER_LINE}`,
        );
      }
      // لقطة السعر الأولى تبقى لإعلان التغيّر منذ أول حفظ.
      await tx.customerSavedListItem.update({
        where: {
          listId_productId_variantId: {
            listId, productId: line.productId, variantId: line.variantId,
          },
        },
        data: { quantity: quantityAfter, updatedAt: now },
      });
      return { quantityAfter, merged: true };
    }
    const lineCount = await tx.customerSavedListItem.count({
      where: { listId },
    });
    if (lineCount >= MAX_SAVED_LIST_LINES) {
      throw conflict(
        'SAVED_LIST_LINE_LIMIT',
        `القائمة ممتلئة (الحد ${MAX_SAVED_LIST_LINES} سطراً)`,
        `Saved list is full (max ${MAX_SAVED_LIST_LINES} lines)`,
      );
    }
    await tx.customerSavedListItem.create({
      data: {
        listId, customerId,
        productId: line.productId, variantId: line.variantId,
        sellerId: line.sellerId, quantity: line.quantity,
        unitPriceAtAddYer: line.unitPriceAtAddYer,
        // الدفعة 62: نسخ/نقل يرث حالة مطالبة تنبيه الانخفاض
        // فلا إشعار ثانٍ عن الانخفاض نفسه لقائمة أخرى.
        priceDropLastAlertedYer: line.priceDropLastAlertedYer ?? null,
        productNameAr: line.productNameAr, productNameEn: line.productNameEn,
        variantNameAr: line.variantNameAr, variantNameEn: line.variantNameEn,
        sellerNameAr: line.sellerNameAr, sellerNameEn: line.sellerNameEn,
        addedAt: now, updatedAt: now,
      },
    });
    return { quantityAfter: line.quantity, merged: false };
  }

  private async touchList(tx: Tx, listId: string, now: Date): Promise<void> {
    await tx.customerSavedList.update({
      where: { id: listId },
      data: { version: { increment: 1 }, updatedAt: now },
    });
  }

  /**
   * إضافة متغير منشور قابل للشراء حالياً (من صفحة منتج أو من
   * المفضلة بمصدر صريح يتحقق منه) بكمية مرغوبة ودمج تكرار.
   * غير المنشور/الموقوف 404 كغير الموجود بلا تسريب، والنافد 409.
   */
  async addItem(
    actor: AuthPrincipal,
    listId: string,
    input: unknown,
  ): Promise<SavedListDetail> {
    const dto = asObject(input);
    strictKeys(dto, ['productId', 'variantId', 'quantity', 'source']);
    const productId = idField(dto.productId, 'PRODUCT_REQUIRED');
    const variantId = idField(dto.variantId, 'VARIANT_REQUIRED');
    const quantity = quantityField(dto.quantity) ?? 1;
    const source = dto.source;
    if (source !== undefined && source !== 'favorite' && source !== 'product') {
      throw bad('INVALID_SOURCE', 'مصدر الإضافة غير صالح', 'Invalid add source');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      if (source === 'favorite') {
        const favorite = await tx.customerFavorite.findUnique({
          where: {
            customerId_productId: { customerId: actor.userId, productId },
          },
        });
        if (!favorite) {
          throw notFound(
            'FAVORITE_NOT_FOUND',
            'المنتج غير موجود في مفضلتك',
            'Product is not in your favorites',
          );
        }
      }
      const product = await tx.product.findUnique({
        where: { id: productId },
        select: {
          id: true, sellerId: true, nameAr: true, nameEn: true,
          priceYer: true, status: true, archivedAt: true, deletedAt: true,
          seller: {
            select: { id: true, nameAr: true, nameEn: true, status: true },
          },
        },
      });
      await this.lockSellersAndVariants(
        tx,
        product ? [product.sellerId] : [],
        [variantId],
      );
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
        select: {
          id: true, productId: true, nameAr: true, nameEn: true,
          priceDeltaYer: true, stock: true, isActive: true, deletedAt: true,
        },
      });
      const reason = unavailableReason(product, variant, productId);
      if (reason || !product || !variant) {
        throw notFound(
          'PRODUCT_NOT_FOUND',
          'المنتج غير موجود',
          'Product not found',
        );
      }
      if (variant.stock <= 0) {
        throw conflict(
          'OUT_OF_STOCK',
          'نفد مخزون هذا المتغير حالياً',
          'This variant is currently out of stock',
        );
      }
      const merged = await this.mergeLine(tx, actor.userId, list.id, {
        productId, variantId, sellerId: product.sellerId, quantity,
        unitPriceAtAddYer: product.priceYer + variant.priceDeltaYer,
        productNameAr: product.nameAr, productNameEn: product.nameEn,
        variantNameAr: variant.nameAr, variantNameEn: variant.nameEn,
        sellerNameAr: product.seller.nameAr, sellerNameEn: product.seller.nameEn,
      }, now);
      await this.touchList(tx, list.id, now);
      await this.audit(tx, actor.userId, list.id, 'item_added', {
        listId: list.id, productId, variantId, quantity,
        quantityAfter: merged.quantityAfter, merged: merged.merged,
        source: source ?? 'product',
      });
    });
    return this.detail(actor, listId);
  }

  async updateItemQuantity(
    actor: AuthPrincipal,
    listId: string,
    productId: string,
    variantId: string,
    input: unknown,
  ): Promise<SavedListDetail> {
    const dto = asObject(input);
    strictKeys(dto, ['quantity']);
    const quantity = quantityField(dto.quantity, { required: true })!;
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      const existing = await tx.customerSavedListItem.findUnique({
        where: {
          listId_productId_variantId: { listId: list.id, productId, variantId },
        },
      });
      if (!existing) {
        throw notFound(
          'SAVED_LIST_ITEM_NOT_FOUND',
          'سطر القائمة غير موجود',
          'Saved list line not found',
        );
      }
      await tx.customerSavedListItem.update({
        where: {
          listId_productId_variantId: { listId: list.id, productId, variantId },
        },
        data: { quantity, updatedAt: now },
      });
      await this.touchList(tx, list.id, now);
      await this.audit(tx, actor.userId, list.id, 'item_updated', {
        listId: list.id, productId, variantId,
        fromQuantity: existing.quantity, quantity,
      });
    });
    return this.detail(actor, listId);
  }

  async removeItem(
    actor: AuthPrincipal,
    listId: string,
    productId: string,
    variantId: string,
  ): Promise<SavedListDetail> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      const existing = await tx.customerSavedListItem.findUnique({
        where: {
          listId_productId_variantId: { listId: list.id, productId, variantId },
        },
      });
      if (!existing) {
        throw notFound(
          'SAVED_LIST_ITEM_NOT_FOUND',
          'سطر القائمة غير موجود',
          'Saved list line not found',
        );
      }
      await tx.customerSavedListItem.delete({
        where: {
          listId_productId_variantId: { listId: list.id, productId, variantId },
        },
      });
      await this.touchList(tx, list.id, now);
      await this.audit(tx, actor.userId, list.id, 'item_removed', {
        listId: list.id, productId, variantId, quantity: existing.quantity,
      });
    });
    return this.detail(actor, listId);
  }

  /** نقل/نسخ سطر (كاملاً أو جزئياً) بين قائمتين للعميل نفسه. */
  async moveItem(
    actor: AuthPrincipal,
    listId: string,
    productId: string,
    variantId: string,
    input: unknown,
  ): Promise<{ source: SavedListDetail; target: SavedListDetail }> {
    const dto = asObject(input);
    strictKeys(dto, ['targetListId', 'mode', 'quantity']);
    const targetListId = idField(dto.targetListId, 'TARGET_LIST_REQUIRED');
    const mode = dto.mode ?? 'move';
    if (mode !== 'move' && mode !== 'copy') {
      throw bad('INVALID_MODE', 'وضع النقل غير صالح', 'Invalid move mode');
    }
    const requested = quantityField(dto.quantity);
    if (targetListId === listId) {
      throw bad(
        'SAME_LIST',
        'القائمة الهدف هي نفسها المصدر',
        'Target list is the same as the source',
      );
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const source = await this.ownList(tx, actor.userId, listId);
      const target = await this.ownList(tx, actor.userId, targetListId);
      const line = await tx.customerSavedListItem.findUnique({
        where: {
          listId_productId_variantId: {
            listId: source.id, productId, variantId,
          },
        },
      });
      if (!line) {
        throw notFound(
          'SAVED_LIST_ITEM_NOT_FOUND',
          'سطر القائمة غير موجود',
          'Saved list line not found',
        );
      }
      const quantity = requested ?? line.quantity;
      if (quantity > line.quantity) {
        throw bad(
          'INVALID_QUANTITY',
          'الكمية أكبر من كمية السطر المحفوظة',
          'Quantity exceeds the saved line quantity',
        );
      }
      const merged = await this.mergeLine(tx, actor.userId, target.id, {
        productId, variantId, sellerId: line.sellerId, quantity,
        unitPriceAtAddYer: line.unitPriceAtAddYer,
        priceDropLastAlertedYer: line.priceDropLastAlertedYer,
        productNameAr: line.productNameAr, productNameEn: line.productNameEn,
        variantNameAr: line.variantNameAr, variantNameEn: line.variantNameEn,
        sellerNameAr: line.sellerNameAr, sellerNameEn: line.sellerNameEn,
      }, now);
      if (mode === 'move') {
        if (quantity === line.quantity) {
          await tx.customerSavedListItem.delete({
            where: {
              listId_productId_variantId: {
                listId: source.id, productId, variantId,
              },
            },
          });
        } else {
          await tx.customerSavedListItem.update({
            where: {
              listId_productId_variantId: {
                listId: source.id, productId, variantId,
              },
            },
            data: { quantity: line.quantity - quantity, updatedAt: now },
          });
        }
        await this.touchList(tx, source.id, now);
      }
      await this.touchList(tx, target.id, now);
      await this.audit(
        tx, actor.userId, source.id,
        mode === 'move' ? 'item_moved' : 'item_copied',
        {
          listId: source.id, targetListId: target.id, productId, variantId,
          quantity, targetQuantityAfter: merged.quantityAfter,
          merged: merged.merged,
        },
      );
    });
    return {
      source: await this.detail(actor, listId),
      target: await this.detail(actor, targetListId),
    };
  }

  /**
   * نقل سطر سلة إلى الحفظ لاحقاً (الافتراضية كسولاً) أو قائمة
   * محددة: عملية ذرية تزيل سطر السلة وتضيف/تدمج في القائمة،
   * وتقبل سطراً صار غير متاح. مفتاح عدم تكرار اختياري.
   */
  async saveForLater(
    actor: AuthPrincipal,
    productId: string,
    variantId: string,
    input: unknown,
  ): Promise<SaveForLaterResult> {
    const dto = asObject(input, true);
    strictKeys(dto, ['listId', 'idempotencyKey']);
    const listId = dto.listId === undefined || dto.listId === null
      ? null
      : idField(dto.listId, 'SAVED_LIST_REQUIRED');
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const requestHash = hashRequest({
      action: 'cart_saved_for_later', productId, variantId, listId,
    });
    const now = new Date();

    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await this.lockCart(tx, actor.userId);
      const prior = await this.replay<SaveForLaterStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, replayed: true };

      let list = listId
        ? await this.ownList(tx, actor.userId, listId)
        : await tx.customerSavedList.findFirst({
            where: { customerId: actor.userId, isDefault: true },
          });
      if (!list) {
        const count = await tx.customerSavedList.count({
          where: { customerId: actor.userId },
        });
        if (count >= MAX_SAVED_LISTS_PER_CUSTOMER) {
          throw conflict(
            'SAVED_LIST_LIMIT',
            `بلغت حد القوائم المحفوظة (${MAX_SAVED_LISTS_PER_CUSTOMER})؛ احذف قائمة أولاً`,
            `Saved list limit reached (${MAX_SAVED_LISTS_PER_CUSTOMER}); delete a list first`,
          );
        }
        list = await tx.customerSavedList.create({
          data: {
            id: randomUUID(), customerId: actor.userId,
            name: DEFAULT_SAVED_LIST_NAME, isDefault: true,
          },
        });
      }

      const cartLine = await tx.cartItem.findUnique({
        where: {
          customerId_productId_variantId: {
            customerId: actor.userId, productId, variantId,
          },
        },
      });
      if (!cartLine) {
        throw notFound(
          'CART_ITEM_NOT_FOUND',
          'سطر السلة غير موجود',
          'Cart line not found',
        );
      }

      const product = await tx.product.findUnique({
        where: { id: productId },
        select: {
          id: true, sellerId: true, nameAr: true, nameEn: true,
          priceYer: true, status: true, archivedAt: true, deletedAt: true,
          seller: {
            select: { id: true, nameAr: true, nameEn: true, status: true },
          },
        },
      });
      await this.lockSellersAndVariants(
        tx,
        product ? [product.sellerId] : [],
        [variantId],
      );
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
        select: {
          id: true, productId: true, nameAr: true, nameEn: true,
          priceDeltaYer: true, stock: true, isActive: true, deletedAt: true,
        },
      });
      const reason = unavailableReason(product, variant, productId);
      const available = !reason && product && variant;
      const merged = await this.mergeLine(tx, actor.userId, list.id, {
        productId, variantId,
        sellerId: product?.sellerId ?? cartLine.sellerId,
        quantity: cartLine.quantity,
        unitPriceAtAddYer: available
          ? product.priceYer + variant.priceDeltaYer
          : cartLine.unitPriceAtAddYer,
        // الدفعة 62: حفظ لاحقاً بسعر منخفض أصلاً عن لقطة
        // السلة يُطالب صامتاً فلا تنبيه بأثر رجعي.
        priceDropLastAlertedYer: product && variant
          && product.priceYer + variant.priceDeltaYer
            < (available
              ? product.priceYer + variant.priceDeltaYer
              : cartLine.unitPriceAtAddYer)
          ? product.priceYer + variant.priceDeltaYer
          : null,
        productNameAr: available ? product.nameAr : cartLine.productNameAr,
        productNameEn: available ? product.nameEn : cartLine.productNameEn,
        variantNameAr: available ? variant.nameAr : cartLine.variantNameAr,
        variantNameEn: available ? variant.nameEn : cartLine.variantNameEn,
        sellerNameAr: product?.seller.nameAr ?? null,
        sellerNameEn: product?.seller.nameEn ?? null,
      }, now);
      await tx.cartItem.delete({
        where: {
          customerId_productId_variantId: {
            customerId: actor.userId, productId, variantId,
          },
        },
      });
      await tx.cart.updateMany({
        where: { customerId: actor.userId },
        data: { updatedAt: now },
      });
      await this.touchList(tx, list.id, now);
      const stored: SaveForLaterStoredResult = {
        listId: list.id,
        listName: list.name,
        isDefault: list.isDefault,
        productId, variantId,
        movedQuantity: cartLine.quantity,
        listQuantityAfter: merged.quantityAfter,
        merged: merged.merged,
      };
      await this.audit(
        tx, actor.userId, list.id, 'cart_saved_for_later',
        stored as unknown as Record<string, unknown>,
        idempotencyKey, requestHash,
      );
      return { stored, replayed: false };
    });

    return {
      ...outcome.stored,
      replayed: outcome.replayed,
      cart: await this.checkout.getCart(actor),
      list: await this.detailOrEmpty(actor, outcome.stored.listId, outcome.stored),
    };
  }

  private async detailOrEmpty(
    actor: AuthPrincipal,
    listId: string,
    stored: { listName?: string; isDefault?: boolean },
  ): Promise<SavedListDetail> {
    const exists = await this.prisma.customerSavedList.findFirst({
      where: { id: listId, customerId: actor.userId },
      select: { id: true },
    });
    if (exists) return this.detail(actor, listId);
    // إعادة إرسال بعد حذف القائمة: النتيجة الأصلية وقائمة فارغة.
    const now = new Date().toISOString();
    return {
      id: listId,
      name: stored.listName ?? DEFAULT_SAVED_LIST_NAME,
      isDefault: stored.isDefault ?? false,
      lineCount: 0, totalQuantity: 0,
      createdAt: now, updatedAt: now, items: [],
    };
  }

  /**
   * إضافة كل القائمة أو أسطر محددة منها إلى السلة الحالية:
   * حدود السلة 20/50/100 والمخزون الحالي ونتيجة صريحة لكل سطر،
   * بلا حجز وبلا طلب/دفع. الإبقاء في القائمة افتراضياً؛ النقل
   * الصريح يخفّض/يحذف فقط ما أُضيف كاملاً. مفتاح عدم تكرار
   * اختياري بسجل عملية وتدقيق موحد.
   */
  async addToCart(
    actor: AuthPrincipal,
    listId: string,
    input: unknown,
  ): Promise<SavedListAddToCartResult> {
    const dto = asObject(input, true);
    strictKeys(dto, ['mode', 'items', 'idempotencyKey']);
    const mode = dto.mode ?? 'keep';
    if (mode !== 'keep' && mode !== 'move') {
      throw bad('INVALID_MODE', 'وضع الإضافة غير صالح', 'Invalid add mode');
    }
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    let requested: Array<{
      productId: string; variantId: string; quantity?: number;
    }> | null = null;
    if (dto.items !== undefined && dto.items !== null) {
      if (!Array.isArray(dto.items) || dto.items.length === 0
        || dto.items.length > MAX_SAVED_LIST_LINES) {
        throw bad(
          'INVALID_ITEMS',
          'أسطر الإضافة قائمة غير فارغة ضمن حد القائمة',
          'Items must be a non-empty list within the list limit',
        );
      }
      const seen = new Set<string>();
      requested = dto.items.map((entry) => {
        const item = asObject(entry);
        strictKeys(item, ['productId', 'variantId', 'quantity']);
        const productId = idField(item.productId, 'PRODUCT_REQUIRED');
        const variantId = idField(item.variantId, 'VARIANT_REQUIRED');
        const key = `${productId}::${variantId}`;
        if (seen.has(key)) {
          throw bad(
            'DUPLICATE_ITEM',
            'سطر مكرر في طلب الإضافة',
            'Duplicate line in add request',
          );
        }
        seen.add(key);
        return {
          productId, variantId,
          quantity: quantityField(item.quantity),
        };
      });
    }
    const requestHash = hashRequest({
      action: 'list_added_to_cart', listId, mode,
      items: requested
        ? [...requested].sort((a, b) =>
            `${a.productId}::${a.variantId}`
              .localeCompare(`${b.productId}::${b.variantId}`))
        : null,
    });
    const now = new Date();

    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      await this.lockCart(tx, actor.userId);
      const prior = await this.replay<SavedListAddToCartStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, replayed: true };

      const list = await this.ownList(tx, actor.userId, listId);
      const rows = await tx.customerSavedListItem.findMany({
        where: { listId: list.id, customerId: actor.userId },
        orderBy: { seq: 'asc' },
      });
      const rowOf = new Map(
        rows.map((r) => [`${r.productId}::${r.variantId}`, r]),
      );
      const lines = requested
        ? requested.map((req) => {
            const row = rowOf.get(`${req.productId}::${req.variantId}`);
            if (!row) {
              throw notFound(
                'SAVED_LIST_ITEM_NOT_FOUND',
                'سطر القائمة غير موجود',
                'Saved list line not found',
              );
            }
            const quantity = req.quantity ?? row.quantity;
            if (quantity > row.quantity) {
              throw bad(
                'INVALID_QUANTITY',
                'الكمية أكبر من كمية السطر المحفوظة',
                'Quantity exceeds the saved line quantity',
              );
            }
            return { row, quantity };
          })
        : rows.map((row) => ({ row, quantity: row.quantity }));

      const productIds = [...new Set(lines.map((l) => l.row.productId))];
      const variantIds = [...new Set(lines.map((l) => l.row.variantId))];
      const products = productIds.length
        ? await tx.product.findMany({
            where: { id: { in: productIds } },
            select: {
              id: true, sellerId: true, nameAr: true, nameEn: true,
              priceYer: true, status: true, archivedAt: true, deletedAt: true,
              seller: {
                select: { id: true, nameAr: true, nameEn: true, status: true },
              },
            },
          })
        : [];
      await this.lockSellersAndVariants(
        tx,
        products.map((p) => p.sellerId),
        variantIds,
      );
      const variants = variantIds.length
        ? await tx.productVariant.findMany({
            where: { id: { in: variantIds } },
            select: {
              id: true, productId: true, nameAr: true, nameEn: true,
              priceDeltaYer: true, stock: true, isActive: true,
              deletedAt: true,
            },
          })
        : [];
      const productOf = new Map(products.map((p) => [p.id, p]));
      const variantOf = new Map(variants.map((v) => [v.id, v]));
      const closures = await loadPublicClosures(
        tx as never,
        products.map((p) => p.sellerId),
        now,
      );

      await tx.cart.upsert({
        where: { customerId: actor.userId },
        create: { customerId: actor.userId, updatedAt: now },
        update: {},
      });
      const cartItems = await tx.cartItem.findMany({
        where: { customerId: actor.userId },
        orderBy: { seq: 'asc' },
      });
      const cartOf = new Map(
        cartItems.map((i) => [`${i.productId}::${i.variantId}`, i]),
      );
      let lineCount = cartItems.length;
      let totalQty = cartItems.reduce((sum, i) => sum + i.quantity, 0);

      const items: SavedListAddToCartItemResult[] = [];
      for (const { row, quantity } of lines) {
        const product = productOf.get(row.productId);
        const variant = variantOf.get(row.variantId);
        const existing = cartOf.get(`${row.productId}::${row.variantId}`);
        const existingQty = existing?.quantity ?? 0;
        const reason = unavailableReason(product, variant, row.productId);
        const available = !reason && product && variant;
        const currentUnitPriceYer = available
          ? product.priceYer + variant.priceDeltaYer
          : null;
        const priceChanged = currentUnitPriceYer !== null
          && currentUnitPriceYer !== row.unitPriceAtAddYer;
        const sellerClosure = available
          ? closures.get(product.sellerId) ?? null
          : null;
        const warnings: BilingualWarning[] = [];
        if (priceChanged) {
          warnings.push({
            code: 'PRICE_CHANGED',
            messageAr: `تغيّر السعر من ${row.unitPriceAtAddYer} إلى ${currentUnitPriceYer} ريال؛ السعر الحالي هو المعتمد في السلة`,
            messageEn: `Price changed from ${row.unitPriceAtAddYer} to ${currentUnitPriceYer} YER; the current price applies in the cart`,
          });
        }
        if (sellerClosure?.state === 'active' && product) {
          warnings.push({
            code: 'SELLER_TEMPORARILY_CLOSED',
            messageAr: `متجر ${product.seller.nameAr} مغلق مؤقتاً حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن؛ أُضيف للسلة ولا يمكن إتمام طلب يشمله الآن`,
            messageEn: `Store ${product.seller.nameEn} is temporarily closed until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time; added to cart but checkout including it is unavailable now`,
          });
        } else if (sellerClosure?.state === 'scheduled' && product) {
          warnings.push({
            code: 'SELLER_CLOSURE_SCHEDULED',
            messageAr: `متجر ${product.seller.nameAr} سيغلق مؤقتاً من ${formatClosureMoment(sellerClosure.startsAt, 'ar')} حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن`,
            messageEn: `Store ${product.seller.nameEn} will close temporarily from ${formatClosureMoment(sellerClosure.startsAt, 'en')} until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time`,
          });
        }
        const base = {
          productId: row.productId,
          variantId: row.variantId,
          productNameAr: available ? product.nameAr : row.productNameAr,
          productNameEn: available ? product.nameEn : row.productNameEn,
          variantNameAr: available ? variant.nameAr : row.variantNameAr,
          variantNameEn: available ? variant.nameEn : row.variantNameEn,
          sellerId: available ? product.sellerId : row.sellerId,
          sellerNameAr: available ? product.seller.nameAr : row.sellerNameAr,
          sellerNameEn: available ? product.seller.nameEn : row.sellerNameEn,
          requestedQuantity: quantity,
          previousUnitPriceYer: row.unitPriceAtAddYer,
          currentUnitPriceYer,
          priceChanged,
          sellerClosure,
          warnings,
        };

        if (!available) {
          items.push({
            ...base, addedQuantity: 0, cartQuantityAfter: existingQty,
            status: 'skipped', reason: reason!, reasons: [reason!],
            availableStock: null, removedFromListQuantity: 0,
          });
          continue;
        }
        const stock = variant.stock;
        if (stock <= 0) {
          items.push({
            ...base, addedQuantity: 0, cartQuantityAfter: existingQty,
            status: 'skipped', reason: 'out_of_stock',
            reasons: ['out_of_stock'], availableStock: stock,
            removedFromListQuantity: 0,
          });
          continue;
        }
        const caps: Array<{ reason: SavedListAddToCartReason; cap: number }> = [
          { reason: 'insufficient_stock', cap: stock - existingQty },
          { reason: 'cart_quantity_limit', cap: MAX_QTY_PER_LINE - existingQty },
          { reason: 'cart_total_limit', cap: MAX_CART_TOTAL_QTY - totalQty },
        ];
        if (!existing && lineCount >= MAX_CART_LINES) {
          caps.push({ reason: 'cart_line_limit', cap: 0 });
        }
        const added = Math.max(
          0, Math.min(quantity, ...caps.map((c) => c.cap)),
        );
        const reasons = added < quantity
          ? caps.filter((c) => c.cap < quantity).map((c) => c.reason)
          : [];
        if (added > 0) {
          if (existing) {
            await tx.cartItem.update({
              where: {
                customerId_productId_variantId: {
                  customerId: actor.userId,
                  productId: row.productId, variantId: row.variantId,
                },
              },
              data: { quantity: existingQty + added, updatedAt: now },
            });
            existing.quantity = existingQty + added;
          } else {
            const created = await tx.cartItem.create({
              data: {
                customerId: actor.userId,
                productId: row.productId, variantId: row.variantId,
                sellerId: product.sellerId, quantity: added,
                unitPriceAtAddYer: currentUnitPriceYer!,
                productNameAr: product.nameAr, productNameEn: product.nameEn,
                variantNameAr: variant.nameAr, variantNameEn: variant.nameEn,
                addedAt: now, updatedAt: now,
              },
            });
            cartOf.set(`${row.productId}::${row.variantId}`, created);
            lineCount += 1;
          }
          totalQty += added;
        }
        let removedFromListQuantity = 0;
        if (mode === 'move' && added === quantity) {
          removedFromListQuantity = quantity;
          if (quantity === row.quantity) {
            await tx.customerSavedListItem.delete({
              where: {
                listId_productId_variantId: {
                  listId: list.id,
                  productId: row.productId, variantId: row.variantId,
                },
              },
            });
          } else {
            await tx.customerSavedListItem.update({
              where: {
                listId_productId_variantId: {
                  listId: list.id,
                  productId: row.productId, variantId: row.variantId,
                },
              },
              data: { quantity: row.quantity - quantity, updatedAt: now },
            });
          }
        }
        items.push({
          ...base,
          addedQuantity: added,
          cartQuantityAfter: existingQty + added,
          status: added === quantity
            ? 'added'
            : added > 0 ? 'partial' : 'skipped',
          reason: reasons[0] ?? null,
          reasons,
          availableStock: stock,
          removedFromListQuantity,
        });
      }

      const stored: SavedListAddToCartStoredResult = {
        listId: list.id,
        mode,
        items,
        summary: {
          requestedLines: items.length,
          addedLines: items.filter((i) => i.status === 'added').length,
          partialLines: items.filter((i) => i.status === 'partial').length,
          skippedLines: items.filter((i) => i.status === 'skipped').length,
          requestedUnits: items.reduce((s, i) => s + i.requestedQuantity, 0),
          addedUnits: items.reduce((s, i) => s + i.addedQuantity, 0),
        },
      };
      if (stored.summary.addedUnits > 0) {
        await tx.cart.update({
          where: { customerId: actor.userId },
          data: { updatedAt: now },
        });
      }
      if (mode === 'move' && items.some((i) => i.removedFromListQuantity > 0)) {
        await this.touchList(tx, list.id, now);
      }
      await this.audit(
        tx, actor.userId, list.id, 'list_added_to_cart',
        stored as unknown as Record<string, unknown>,
        idempotencyKey, requestHash,
      );
      return { stored, replayed: false };
    });

    return {
      ...outcome.stored,
      replayed: outcome.replayed,
      cart: await this.checkout.getCart(actor),
      list: await this.detailOrEmpty(actor, outcome.stored.listId, {}),
    };
  }

  /**
   * الدفعة 66: تصدير قائمة المالك CSV أو صفحة طباعة HTML.
   * لقطة قراءة لحظة الطلب داخل معاملة واحدة مع تدقيق
   * list_exported: متاح/نافد بالسعر والمخزون الحاليين، وغير
   * المتاح بلقطة أسماء وحالة فقط بلا سعر/مخزون حالي كعرض
   * القائمة. لا حجز مخزون ولا طلب ولا دفع، وCSV آمن من حقن
   * الصيغ وHTML مهربّ بالكامل، واسم ملف عام بلا بيانات.
   */
  async exportList(
    actor: AuthPrincipal,
    listId: string,
    query: Record<string, string | undefined>,
  ): Promise<{
    filename: string; contentType: string; disposition: string; body: string;
  }> {
    const format = query.format ?? 'csv';
    if (format !== 'csv' && format !== 'print') {
      throw bad('INVALID_EXPORT_FORMAT',
        'صيغة التصدير csv أو print فقط',
        'Export format must be csv or print');
    }
    const lang = query.lang ?? 'ar';
    if (lang !== 'ar' && lang !== 'en') {
      throw bad('INVALID_EXPORT_LANG', 'لغة التصدير ar أو en فقط',
        'Export language must be ar or en');
    }
    const exportedAt = new Date();
    const detail = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const view = await this.detail(actor, listId, tx);
      await this.audit(tx, actor.userId, view.id, 'list_exported', {
        listId: view.id, format, lang,
        lineCount: view.items.length,
        exportedAt: exportedAt.toISOString(),
      });
      return view;
    });
    const statusAr: Record<string, string> = {
      available: 'متاح', out_of_stock: 'نافد', unavailable: 'غير متاح',
    };
    const statusEn: Record<string, string> = {
      available: 'Available', out_of_stock: 'Out of stock',
      unavailable: 'Unavailable',
    };
    const lineTotal = (i: SavedListLineView) =>
      i.currentUnitPriceYer === null
        ? null : i.currentUnitPriceYer * i.quantity;
    const availableTotal = detail.items.reduce(
      (sum, i) => sum + (lineTotal(i) ?? 0), 0,
    );
    if (format === 'csv') {
      const headers = [
        'product_ar', 'product_en', 'variant_ar', 'variant_en',
        'seller_ar', 'seller_en', 'quantity', 'status_ar', 'status_en',
        'reason', 'snapshot_unit_price_yer', 'current_unit_price_yer',
        'available_stock', 'line_total_yer',
      ];
      const rows = detail.items.map((i) => [
        i.productNameAr ?? '', i.productNameEn ?? '',
        i.variantNameAr ?? '', i.variantNameEn ?? '',
        i.sellerNameAr ?? '', i.sellerNameEn ?? '',
        i.quantity, statusAr[i.status], statusEn[i.status],
        i.reason ?? '', i.unitPriceAtAddYer,
        i.currentUnitPriceYer ?? '', i.availableStock ?? '',
        lineTotal(i) ?? '',
      ]);
      const lines = [
        ['saved_list_export', detail.name, exportedAt.toISOString()]
          .map(csvCell).join(','),
        headers.map(csvCell).join(','),
        ...rows.map((r) => r.map(csvCell).join(',')),
        ['available_total_yer', availableTotal].map(csvCell).join(','),
        ['note_ar', 'لقطة أسعار ومخزون لحظة التصدير؛ لا حجز مخزون ولا طلب ولا دفع، والسعر الحالي يعتمد عند الإضافة للسلة']
          .map(csvCell).join(','),
        ['note_en', 'Price and stock snapshot at export time; no stock reserved, no order or payment, current price applies when adding to cart']
          .map(csvCell).join(','),
      ];
      return {
        filename: 'saved-list-export.csv',
        contentType: 'text/csv; charset=utf-8',
        disposition: 'attachment',
        body: '\uFEFF' + lines.join('\r\n') + '\r\n',
      };
    }
    const esc = (v: unknown) => String(v ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const ar = lang === 'ar';
    const name = (a: string | null, e: string | null) =>
      esc(ar ? (a ?? e ?? '') : (e ?? a ?? ''));
    const rowsHtml = detail.items.map((i) => `<tr>
      <td>${name(i.productNameAr, i.productNameEn)}</td>
      <td>${name(i.variantNameAr, i.variantNameEn)}</td>
      <td>${name(i.sellerNameAr, i.sellerNameEn)}</td>
      <td>${i.quantity}</td>
      <td>${esc(ar ? statusAr[i.status] : statusEn[i.status])}</td>
      <td>${i.unitPriceAtAddYer}</td>
      <td>${i.currentUnitPriceYer ?? '—'}</td>
      <td>${i.availableStock ?? '—'}</td>
      <td>${lineTotal(i) ?? '—'}</td>
    </tr>`).join('');
    const body = `<!doctype html>
<html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8">
<title>${esc(detail.name)}</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#111}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:6px;text-align:start}
@media print{button{display:none}}</style></head>
<body>
<h1>${esc(detail.name)}</h1>
<p>${ar ? 'صُدّرت في' : 'Exported at'} ${esc(exportedAt.toISOString())} ·
${ar ? 'إجمالي المتاح الحالي' : 'Current available total'}: ${availableTotal} ${ar ? 'ر.ي' : 'YER'}</p>
<p>${ar
  ? 'لقطة أسعار ومخزون لحظة التصدير؛ لا حجز مخزون ولا طلب ولا دفع، والسعر الحالي يعتمد عند الإضافة للسلة. غير المتاح بأسمائه وحالته فقط.'
  : 'Price and stock snapshot at export time; no stock reserved, no order or payment, and the current price applies when adding to cart. Unavailable lines show names and status only.'}</p>
<button onclick="window.print()">${ar ? 'طباعة' : 'Print'}</button>
<table><thead><tr>
<th>${ar ? 'المنتج' : 'Product'}</th><th>${ar ? 'المتغير' : 'Variant'}</th>
<th>${ar ? 'البائع' : 'Seller'}</th><th>${ar ? 'الكمية' : 'Qty'}</th>
<th>${ar ? 'الحالة' : 'Status'}</th>
<th>${ar ? 'سعر الحفظ (ر.ي)' : 'Saved price (YER)'}</th>
<th>${ar ? 'السعر الحالي (ر.ي)' : 'Current price (YER)'}</th>
<th>${ar ? 'المخزون' : 'Stock'}</th>
<th>${ar ? 'إجمالي السطر (ر.ي)' : 'Line total (YER)'}</th>
</tr></thead><tbody>${rowsHtml}</tbody></table>
</body></html>`;
    return {
      filename: 'saved-list-export.html',
      contentType: 'text/html; charset=utf-8',
      disposition: 'inline',
      body,
    };
  }

  // ===== الدفعة 63: مشاركة خاصة برابط منتهٍ قابل للإلغاء والتدوير =====
  // الرابط الخام عشوائي قوي (32 بايت) يظهر مرة واحدة عند
  // الإنشاء/التدوير فقط؛ القاعدة تحفظ بصمة SHA-256 وحدها، ولا
  // يظهر الخام أو البصمة الكاملة في القوائم أو التدقيق أو
  // السجلات (وسيط السجلات يحجب مقطع الرابط من المسار).
  // انتهاء/إلغاء/رابط غير صحيح = 404 موحد بلا تسريب وجود
  // القائمة أو مالكها. ترتيب الأقفال: قفل قوائم الفاعل ← صف
  // الرابط FOR UPDATE (نسخ/إلغاء/تدوير) ← بائعون ← متغيرات،
  // فإلغاء ملتزم قبل النسخ يمنعه، ونسخ ملتزم قبل الإلغاء لقطة
  // لحظته، وفشل منتصف المعاملة يرجع بالكل وسجل التدقيق آخراً.

  private shareLinkView(
    row: {
      id: string; createdAt: Date; expiresAt: Date; revokedAt: Date | null;
      previewCount: number; copyCount: number;
      lastPreviewedAt: Date | null; lastCopiedAt: Date | null;
    },
    now: Date,
  ): SavedListShareLinkView {
    return {
      id: row.id,
      status: row.revokedAt
        ? 'revoked'
        : row.expiresAt.getTime() <= now.getTime()
          ? 'expired'
          : 'active',
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      previewCount: row.previewCount,
      copyCount: row.copyCount,
      lastPreviewedAt: row.lastPreviewedAt
        ? row.lastPreviewedAt.toISOString() : null,
      lastCopiedAt: row.lastCopiedAt ? row.lastCopiedAt.toISOString() : null,
    };
  }

  private async shareLinksOverview(
    db: Db,
    listId: string,
    now: Date,
  ): Promise<SavedListShareLinksOverview> {
    const rows = await db.customerSavedListShareLink.findMany({
      where: { listId },
      orderBy: { seq: 'desc' },
    });
    const links = rows.map((row) => this.shareLinkView(row, now));
    const latest = (values: (Date | null)[]) => {
      const times = values.filter((v): v is Date => !!v)
        .map((v) => v.getTime());
      return times.length ? new Date(Math.max(...times)).toISOString() : null;
    };
    return {
      listId,
      links,
      activeCount: links.filter((l) => l.status === 'active').length,
      stats: {
        totalPreviews: rows.reduce((sum, r) => sum + r.previewCount, 0),
        totalCopies: rows.reduce((sum, r) => sum + r.copyCount, 0),
        lastPreviewedAt: latest(rows.map((r) => r.lastPreviewedAt)),
        lastCopiedAt: latest(rows.map((r) => r.lastCopiedAt)),
      },
      limits: {
        maxActiveLinks: MAX_ACTIVE_SHARE_LINKS_PER_LIST,
        minExpiresInDays: SHARE_LINK_MIN_EXPIRES_DAYS,
        maxExpiresInDays: SHARE_LINK_MAX_EXPIRES_DAYS,
        defaultExpiresInDays: SHARE_LINK_DEFAULT_EXPIRES_DAYS,
      },
    };
  }

  private expiresInDaysField(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (
      typeof value !== 'number'
      || !Number.isInteger(value)
      || value < SHARE_LINK_MIN_EXPIRES_DAYS
      || value > SHARE_LINK_MAX_EXPIRES_DAYS
    ) {
      throw bad(
        'INVALID_EXPIRES_IN_DAYS',
        `مدة الرابط عدد صحيح بين ${SHARE_LINK_MIN_EXPIRES_DAYS} و${SHARE_LINK_MAX_EXPIRES_DAYS} يوماً`,
        `Link lifetime must be an integer between ${SHARE_LINK_MIN_EXPIRES_DAYS} and ${SHARE_LINK_MAX_EXPIRES_DAYS} days`,
      );
    }
    return value;
  }

  /** رابط خام جديد وبصمته؛ الخام لا يُحفظ ولا يُدقَّق ولا يُسجَّل. */
  private issueShareToken(): { token: string; tokenHash: string } {
    const token = `sl_${randomBytes(32).toString('base64url')}`;
    return { token, tokenHash: createHash('sha256').update(token).digest('hex') };
  }

  private shareTokenHash(token: string): string | null {
    if (!/^sl_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    return createHash('sha256').update(token).digest('hex');
  }

  /** 404 موحد لانتهاء/إلغاء/رابط غير صحيح بلا تسريب وجود أو مالك. */
  private sharedListNotFound() {
    return notFound(
      'SHARED_LIST_NOT_FOUND',
      'رابط القائمة غير صالح أو منتهٍ أو ملغى',
      'This list link is invalid, expired or revoked',
    );
  }

  async listShareLinks(
    actor: AuthPrincipal,
    listId: string,
  ): Promise<SavedListShareLinksOverview> {
    const list = await this.ownList(this.prisma, actor.userId, listId);
    return this.shareLinksOverview(this.prisma, list.id, new Date());
  }

  async createShareLink(
    actor: AuthPrincipal,
    listId: string,
    input: unknown,
  ): Promise<SavedListShareLinkIssued> {
    const dto = asObject(input, true);
    strictKeys(dto, ['expiresInDays']);
    const expiresInDays = this.expiresInDaysField(dto.expiresInDays)
      ?? SHARE_LINK_DEFAULT_EXPIRES_DAYS;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000);
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      const activeCount = await tx.customerSavedListShareLink.count({
        where: { listId: list.id, revokedAt: null, expiresAt: { gt: now } },
      });
      if (activeCount >= MAX_ACTIVE_SHARE_LINKS_PER_LIST) {
        throw conflict(
          'SHARE_LINK_LIMIT',
          `بلغت حد روابط المشاركة النشطة لهذه القائمة (${MAX_ACTIVE_SHARE_LINKS_PER_LIST})؛ ألغِ رابطاً أولاً`,
          `Active share link limit reached for this list (${MAX_ACTIVE_SHARE_LINKS_PER_LIST}); revoke a link first`,
        );
      }
      let issued = this.issueShareToken();
      while (await tx.customerSavedListShareLink.findUnique({
        where: { tokenHash: issued.tokenHash }, select: { id: true },
      })) {
        issued = this.issueShareToken();
      }
      const row = await tx.customerSavedListShareLink.create({
        data: {
          id: randomUUID(), listId: list.id, customerId: actor.userId,
          tokenHash: issued.tokenHash, expiresAt,
          createdAt: now, updatedAt: now,
        },
      });
      await this.audit(tx, actor.userId, list.id, 'share_link_created', {
        listId: list.id, linkId: row.id, expiresInDays,
        expiresAt: expiresAt.toISOString(),
      });
      return {
        row,
        token: issued.token,
        links: await this.shareLinksOverview(tx, list.id, now),
      };
    });
    return {
      link: this.shareLinkView(outcome.row, now),
      token: outcome.token,
      sharePath: `/shared-list/${outcome.token}`,
      links: outcome.links,
    };
  }

  /** صف رابط المالك مقفلاً داخل معاملة؛ غيره/غير الموجود 404 واحد. */
  private async ownShareLinkLocked(
    tx: Tx,
    actor: AuthPrincipal,
    listId: string,
    linkId: string,
  ) {
    await tx.$queryRaw`
      SELECT "id" FROM "customer_saved_list_share_links"
      WHERE "id" = ${linkId} AND "list_id" = ${listId}
        AND "customer_id" = ${actor.userId}
      FOR UPDATE`;
    const row = await tx.customerSavedListShareLink.findFirst({
      where: { id: linkId, listId, customerId: actor.userId },
    });
    if (!row) {
      throw notFound(
        'SHARE_LINK_NOT_FOUND',
        'رابط المشاركة غير موجود',
        'Share link not found',
      );
    }
    return row;
  }

  async revokeShareLink(
    actor: AuthPrincipal,
    listId: string,
    linkId: string,
  ): Promise<{ link: SavedListShareLinkView; links: SavedListShareLinksOverview }> {
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      const row = await this.ownShareLinkLocked(tx, actor, list.id, linkId);
      let current = row;
      if (!row.revokedAt) {
        current = await tx.customerSavedListShareLink.update({
          where: { id: row.id },
          data: { revokedAt: now, updatedAt: now },
        });
        await this.audit(tx, actor.userId, list.id, 'share_link_revoked', {
          listId: list.id, linkId: row.id,
          wasExpired: row.expiresAt.getTime() <= now.getTime(),
        });
      }
      return {
        row: current,
        links: await this.shareLinksOverview(tx, list.id, now),
      };
    });
    return { link: this.shareLinkView(outcome.row, now), links: outcome.links };
  }

  /**
   * الدفعة 110: إلغاء كل روابط مشاركة قوائم العميل
   * دفعة واحدة. فحص الكود: إلغاء رابط واحد وتدويره
   * (63) وحذف كل القوائم غير الافتراضية بروابطها
   * (107) قائمة، وإلغاء كل الروابط مع بقاء القوائم
   * وأسطرها غائب. العميل وحده لروابطه بكل قوائمه
   * (الافتراضية أيضاً) بجسم صارم فارغ؛ كل رابط غير
   * ملغى يُلغى الآن (نشطاً كان أو منتهياً كما إلغاء
   * الواحد) فتبطل معاينته ونسخه فوراً بـ404 الموحد،
   * والملغى أصلاً وعدّادات المعاينة/النسخ التاريخية
   * والقوائم وأسطرها لا تُمسّ ولا تُحذف صفوف
   * الروابط. فراغ عدم تكرار alreadyApplied بلا أثر
   * وبلا تدقيق ثانٍ، وإلغاء فعلي بتدقيق
   * share_links_revoked_all بعدّادات فقط (بلا روابط
   * خام أو بصمات أو أسماء قوائم). قفل قوائم العميل
   * يسلسل مع إنشاء/إلغاء/تدوير متزامن، وتحديث ذري
   * واحد يسلسل مع معاينة/نسخ رابط (صف مقفل أو شرط
   * بقاء نشطاً لحظة الكتابة)، وفشل منتصف المعاملة
   * rollback للإلغاء وتدقيقه.
   */
  async revokeAllShareLinks(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input, true);
    strictKeys(dto, []);
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const pending = await tx.customerSavedListShareLink.findMany({
        where: { customerId: actor.userId, revokedAt: null },
        select: { listId: true, expiresAt: true },
      });
      const alreadyRevokedCount =
        await tx.customerSavedListShareLink.count({
          where: { customerId: actor.userId, revokedAt: { not: null } },
        });
      if (pending.length === 0) {
        return {
          revokedCount: 0, activeRevokedCount: 0,
          expiredRevokedCount: 0, alreadyRevokedCount,
          affectedListCount: 0, alreadyApplied: true,
        };
      }
      const activeRevokedCount = pending.filter(
        (l) => l.expiresAt.getTime() > now.getTime(),
      ).length;
      const updated = await tx.customerSavedListShareLink.updateMany({
        where: { customerId: actor.userId, revokedAt: null },
        data: { revokedAt: now, updatedAt: now },
      });
      const result = {
        revokedCount: updated.count,
        activeRevokedCount,
        expiredRevokedCount: updated.count - activeRevokedCount,
        alreadyRevokedCount,
        affectedListCount: new Set(pending.map((l) => l.listId)).size,
        alreadyApplied: false,
      };
      await this.audit(
        tx, actor.userId, null, 'share_links_revoked_all',
        { ...result },
      );
      return result;
    });
    return outcome;
  }

  /**
   * تدوير: بصمة جديدة في الصف نفسه بمعاملة واحدة فيبطل الرابط
   * القديم ذرياً. بلا مدة جديدة يبقى الانتهاء الحالي كما هو؛
   * ملغى/منتهٍ لا يُدوَّر (أنشئ رابطاً جديداً).
   */
  async rotateShareLink(
    actor: AuthPrincipal,
    listId: string,
    linkId: string,
    input: unknown,
  ): Promise<SavedListShareLinkIssued> {
    const dto = asObject(input, true);
    strictKeys(dto, ['expiresInDays']);
    const expiresInDays = this.expiresInDaysField(dto.expiresInDays);
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const list = await this.ownList(tx, actor.userId, listId);
      const row = await this.ownShareLinkLocked(tx, actor, list.id, linkId);
      if (row.revokedAt) {
        throw conflict(
          'SHARE_LINK_REVOKED',
          'الرابط ملغى ولا يمكن تدويره؛ أنشئ رابطاً جديداً',
          'This link is revoked and cannot be rotated; create a new link',
        );
      }
      if (row.expiresAt.getTime() <= now.getTime()) {
        throw conflict(
          'SHARE_LINK_EXPIRED',
          'الرابط منتهٍ ولا يمكن تدويره؛ أنشئ رابطاً جديداً',
          'This link is expired and cannot be rotated; create a new link',
        );
      }
      let issued = this.issueShareToken();
      while (await tx.customerSavedListShareLink.findUnique({
        where: { tokenHash: issued.tokenHash }, select: { id: true },
      })) {
        issued = this.issueShareToken();
      }
      const expiresAt = expiresInDays
        ? new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000)
        : row.expiresAt;
      const updated = await tx.customerSavedListShareLink.update({
        where: { id: row.id },
        data: {
          tokenHash: issued.tokenHash, expiresAt, updatedAt: now,
          // الدفعة 64: رابط خام جديد فعدّاداته تبدأ من صفر،
          // ولا تُنسب معاينات/نسخ الرابط القديم إلى الجديد.
          previewCount: 0, copyCount: 0,
          lastPreviewedAt: null, lastCopiedAt: null,
          lastCopyNotifiedAt: null,
        },
      });
      await this.audit(tx, actor.userId, list.id, 'share_link_rotated', {
        listId: list.id, linkId: row.id,
        ...(expiresInDays ? { expiresInDays } : {}),
        expiresAt: expiresAt.toISOString(),
      });
      return {
        row: updated,
        token: issued.token,
        links: await this.shareLinksOverview(tx, list.id, now),
      };
    });
    return {
      link: this.shareLinkView(outcome.row, now),
      token: outcome.token,
      sharePath: `/shared-list/${outcome.token}`,
      links: outcome.links,
    };
  }

  /** أسطر قائمة مشتركة بالحالة الحالية الآمنة للمعاينة والنسخ معاً. */
  private async sharedLines(db: Db, listId: string) {
    const rows = await db.customerSavedListItem.findMany({
      where: { listId },
      orderBy: { seq: 'asc' },
    });
    const productIds = [...new Set(rows.map((r) => r.productId))];
    const variantIds = [...new Set(rows.map((r) => r.variantId))];
    const products = productIds.length
      ? await db.product.findMany({
          where: { id: { in: productIds } },
          select: {
            id: true, slug: true, sellerId: true, nameAr: true, nameEn: true,
            priceYer: true, status: true, archivedAt: true, deletedAt: true,
            seller: {
              select: { id: true, nameAr: true, nameEn: true, status: true },
            },
          },
        })
      : [];
    const variants = variantIds.length
      ? await db.productVariant.findMany({
          where: { id: { in: variantIds } },
          select: {
            id: true, productId: true, nameAr: true, nameEn: true,
            priceDeltaYer: true, stock: true, isActive: true, deletedAt: true,
          },
        })
      : [];
    const images = productIds.length
      ? await db.productImage.findMany({
          where: { productId: { in: productIds }, status: 'ready' },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: {
            id: true, productId: true, sellerId: true, url: true,
            storageKey: true, mimeType: true, altAr: true, altEn: true,
            isDemo: true,
          },
        })
      : [];
    return {
      rows,
      productOf: new Map(products.map((p) => [p.id, p])),
      variantOf: new Map(variants.map((v) => [v.id, v])),
      imageOf: new Map(
        images.filter((img) => img.productId).map((img) => [img.productId!, img]),
      ),
    };
  }

  /**
   * معاينة زائر/مسجل: اسم القائمة وعدد الأسطر والأسطر الحالية
   * الآمنة فقط. غير المتاح بلقطة أسماء وحالة فقط بلا سعر/مخزون
   * حالي ولا كمية، ولا اسم مالك/هاتف/معرّف مالك/قوائم أخرى.
   * لا حجز مخزون ولا طلب ولا دفع.
   */
  async previewSharedList(token: string): Promise<SharedSavedListPreview> {
    const tokenHash = this.shareTokenHash(token);
    if (!tokenHash) throw this.sharedListNotFound();
    const now = new Date();
    const link = await this.prisma.customerSavedListShareLink.findUnique({
      where: { tokenHash },
      include: { list: { select: { id: true, name: true, isDefault: true } } },
    });
    if (!link || link.revokedAt || link.expiresAt.getTime() <= now.getTime()) {
      throw this.sharedListNotFound();
    }
    // الدفعة 64: عدّ معاينة ناجحة ذرياً بشرط بقاء الرابط نشطاً
    // لحظة الكتابة، فإلغاء/تدوير ملتزم قبلها يعطي 404 الموحد
    // بلا عدّ. عدّاد مجمل فقط: لا هوية زائر ولا IP ولا جهاز.
    const counted = await this.prisma.customerSavedListShareLink.updateMany({
      where: {
        id: link.id, tokenHash, revokedAt: null, expiresAt: { gt: now },
      },
      data: {
        previewCount: { increment: 1 }, lastPreviewedAt: now,
        updatedAt: now,
      },
    });
    if (counted.count === 0) throw this.sharedListNotFound();
    const { rows, productOf, variantOf, imageOf } = await this.sharedLines(
      this.prisma, link.list.id,
    );
    const items = rows.map((row) => {
      const product = productOf.get(row.productId);
      const variant = variantOf.get(row.variantId);
      const reason = unavailableReason(product, variant, row.productId);
      if (reason || !product || !variant) {
        return {
          productId: row.productId,
          variantId: row.variantId,
          productNameAr: row.productNameAr,
          productNameEn: row.productNameEn,
          variantNameAr: row.variantNameAr,
          variantNameEn: row.variantNameEn,
          sellerNameAr: row.sellerNameAr,
          sellerNameEn: row.sellerNameEn,
          quantity: null,
          status: 'unavailable' as const,
          reason: reason ?? ('product_deleted' as const),
          currentUnitPriceYer: null,
          availableStock: null,
          productSlug: null,
          image: null,
        };
      }
      const img = imageOf.get(product.id);
      const uploaded = !!img?.mimeType && !!img?.storageKey;
      const imageUrl = img
        ? uploaded
          ? this.imageSigning.viewUrl({
              imageId: img.id, sellerId: img.sellerId,
              productId: img.productId, variant: 'medium', audience: 'public',
            })
          : img.url
        : null;
      const outOfStock = variant.stock <= 0;
      return {
        productId: row.productId,
        variantId: row.variantId,
        productNameAr: product.nameAr,
        productNameEn: product.nameEn,
        variantNameAr: variant.nameAr,
        variantNameEn: variant.nameEn,
        sellerNameAr: product.seller.nameAr,
        sellerNameEn: product.seller.nameEn,
        quantity: row.quantity,
        status: outOfStock ? ('out_of_stock' as const) : ('available' as const),
        reason: outOfStock ? ('out_of_stock' as const) : null,
        currentUnitPriceYer: product.priceYer + variant.priceDeltaYer,
        availableStock: variant.stock,
        productSlug: product.slug,
        image: imageUrl
          ? {
              url: imageUrl,
              altAr: img?.altAr ?? null,
              altEn: img?.altEn ?? null,
              isDemo: img?.isDemo ?? false,
            }
          : null,
      };
    });
    return {
      name: link.list.name,
      isDefault: link.list.isDefault,
      lineCount: items.length,
      totalQuantity: items.reduce((sum, i) => sum + (i.quantity ?? 0), 0),
      expiresAt: link.expiresAt.toISOString(),
      items,
    };
  }

  /**
   * نسخ أسطر رابط إلى قائمة جديدة أو قائمة يملكها الناسخ، بدمج
   * متغير وحدود 20 قائمة/100 سطر/كمية 99 ونتيجة لكل سطر.
   * لقطة سعر سطر جديد هي السعر الحالي للمتاح/النافد القابل
   * للبيع، وغير المتاح يُتخطى صراحة، والمدمج يبقي لقطته الأولى
   * كدمج القوائم القائم. لا يغيّر قائمة المصدر ولا يحجز مخزوناً.
   * مفتاح عدم تكرار اختياري: إعادة بنفس المفتاح والطلب ترجع
   * النتيجة المخزنة بلا كمية ثانية، ومفتاح لطلب مختلف 409.
   */
  async copySharedList(
    actor: AuthPrincipal,
    token: string,
    input: unknown,
  ): Promise<SharedListCopyResult> {
    const dto = asObject(input, true);
    strictKeys(dto, ['targetListId', 'newListName', 'idempotencyKey']);
    const targetListId = dto.targetListId === undefined || dto.targetListId === null
      ? null
      : idField(dto.targetListId, 'TARGET_LIST_REQUIRED');
    const newListName = dto.newListName === undefined || dto.newListName === null
      ? null
      : listNameField(dto.newListName);
    if ((targetListId === null) === (newListName === null)) {
      throw bad(
        'COPY_TARGET_REQUIRED',
        'اختر قائمة تملكها أو اسم قائمة جديدة، واحداً منهما فقط',
        'Choose exactly one of an owned target list or a new list name',
      );
    }
    const idempotencyKey = idempotencyKeyField(dto.idempotencyKey);
    const tokenHash = this.shareTokenHash(token);
    if (!tokenHash) throw this.sharedListNotFound();
    const requestHash = hashRequest({
      action: 'shared_list_copied', tokenHash, targetListId, newListName,
    });
    const now = new Date();

    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lockLists(tx, actor.userId);
      const prior = await this.replay<SharedListCopyStoredResult>(
        tx, actor.userId, idempotencyKey, requestHash,
      );
      if (prior) return { stored: prior, replayed: true };

      // قفل صف الرابط ثم إعادة فحصه: إلغاء/تدوير ملتزم قبل
      // النسخ يعطي 404 الموحد، ولا نسخ بعد إلغاء ملتزم.
      const found = await tx.customerSavedListShareLink.findUnique({
        where: { tokenHash }, select: { id: true },
      });
      if (!found) throw this.sharedListNotFound();
      await tx.$queryRaw`
        SELECT "id" FROM "customer_saved_list_share_links"
        WHERE "id" = ${found.id} FOR UPDATE`;
      const link = await tx.customerSavedListShareLink.findUnique({
        where: { id: found.id },
      });
      if (
        !link || link.tokenHash !== tokenHash || link.revokedAt
        || link.expiresAt.getTime() <= now.getTime()
      ) {
        throw this.sharedListNotFound();
      }
      let target: { id: string; name: string; isDefault: boolean };
      let createdNewList = false;
      if (targetListId) {
        // الملكية أولاً: هدف غير مملوك 404 حتى لو كان قائمة
        // الرابط نفسها، فلا يتسرب أنها المصدر.
        target = await this.ownList(tx, actor.userId, targetListId);
        if (target.id === link.listId) {
          throw bad(
            'SAME_LIST',
            'القائمة الهدف هي نفسها قائمة الرابط',
            'Target list is the shared list itself',
          );
        }
      } else {
        const count = await tx.customerSavedList.count({
          where: { customerId: actor.userId },
        });
        if (count >= MAX_SAVED_LISTS_PER_CUSTOMER) {
          throw conflict(
            'SAVED_LIST_LIMIT',
            `بلغت حد القوائم المحفوظة (${MAX_SAVED_LISTS_PER_CUSTOMER})؛ انسخ إلى قائمة تملكها أو احذف قائمة أولاً`,
            `Saved list limit reached (${MAX_SAVED_LISTS_PER_CUSTOMER}); copy into an owned list or delete a list first`,
          );
        }
        target = await tx.customerSavedList.create({
          data: { id: randomUUID(), customerId: actor.userId, name: newListName! },
        });
        createdNewList = true;
      }

      const { rows, productOf, variantOf } = await this.sharedLines(tx, link.listId);
      await this.lockSellersAndVariants(
        tx,
        [...productOf.values()].map((p) => p.sellerId),
        rows.map((r) => r.variantId),
      );
      // إعادة قراءة الأسعار/المخزون بعد أقفال البائعين/المتغيرات
      // حتى تكون لقطة النسخ حالية لحظة الالتزام.
      const fresh = await this.sharedLines(tx, link.listId);

      const existingRows = await tx.customerSavedListItem.findMany({
        where: { listId: target.id, customerId: actor.userId },
      });
      const existingOf = new Map(
        existingRows.map((r) => [`${r.productId}::${r.variantId}`, r]),
      );
      let lineCount = existingRows.length;

      const items: SharedListCopyItemResult[] = [];
      for (const row of fresh.rows) {
        const product = fresh.productOf.get(row.productId);
        const variant = fresh.variantOf.get(row.variantId);
        const existing = existingOf.get(`${row.productId}::${row.variantId}`);
        const reason = unavailableReason(product, variant, row.productId);
        const base = {
          productId: row.productId,
          variantId: row.variantId,
          requestedQuantity: row.quantity,
        };
        if (reason || !product || !variant) {
          items.push({
            ...base,
            productNameAr: row.productNameAr,
            productNameEn: row.productNameEn,
            variantNameAr: row.variantNameAr,
            variantNameEn: row.variantNameEn,
            sellerNameAr: row.sellerNameAr,
            sellerNameEn: row.sellerNameEn,
            addedQuantity: 0,
            targetQuantityAfter: existing?.quantity ?? 0,
            status: 'skipped',
            reason,
            reasons: [reason!],
            currentUnitPriceYer: null,
            snapshotUnitPriceYer: existing?.unitPriceAtAddYer ?? null,
            availableStock: null,
          });
          continue;
        }
        const currentUnitPriceYer = product.priceYer + variant.priceDeltaYer;
        const names = {
          productNameAr: product.nameAr,
          productNameEn: product.nameEn,
          variantNameAr: variant.nameAr,
          variantNameEn: variant.nameEn,
          sellerNameAr: product.seller.nameAr,
          sellerNameEn: product.seller.nameEn,
        };
        if (existing) {
          const added = Math.max(
            0,
            Math.min(row.quantity, MAX_SAVED_LIST_QTY_PER_LINE - existing.quantity),
          );
          if (added > 0) {
            await tx.customerSavedListItem.update({
              where: {
                listId_productId_variantId: {
                  listId: target.id, productId: row.productId, variantId: row.variantId,
                },
              },
              data: { quantity: existing.quantity + added, updatedAt: now },
            });
            existing.quantity += added;
          }
          const reasons: SharedListCopyReason[] = added < row.quantity
            ? ['quantity_limit']
            : [];
          items.push({
            ...base, ...names,
            addedQuantity: added,
            targetQuantityAfter: existing.quantity,
            status: added === row.quantity
              ? 'added'
              : added > 0 ? 'partial' : 'skipped',
            reason: reasons[0] ?? null,
            reasons,
            currentUnitPriceYer,
            snapshotUnitPriceYer: existing.unitPriceAtAddYer,
            availableStock: variant.stock,
          });
          continue;
        }
        if (lineCount >= MAX_SAVED_LIST_LINES) {
          items.push({
            ...base, ...names,
            addedQuantity: 0,
            targetQuantityAfter: 0,
            status: 'skipped',
            reason: 'line_limit',
            reasons: ['line_limit'],
            currentUnitPriceYer,
            snapshotUnitPriceYer: null,
            availableStock: variant.stock,
          });
          continue;
        }
        const created = await tx.customerSavedListItem.create({
          data: {
            listId: target.id, customerId: actor.userId,
            productId: row.productId, variantId: row.variantId,
            sellerId: product.sellerId, quantity: row.quantity,
            unitPriceAtAddYer: currentUnitPriceYer,
            priceDropLastAlertedYer: null,
            ...names,
            addedAt: now, updatedAt: now,
          },
        });
        existingOf.set(`${row.productId}::${row.variantId}`, created);
        lineCount += 1;
        items.push({
          ...base, ...names,
          addedQuantity: row.quantity,
          targetQuantityAfter: row.quantity,
          status: 'added',
          reason: null,
          reasons: [],
          currentUnitPriceYer,
          snapshotUnitPriceYer: currentUnitPriceYer,
          availableStock: variant.stock,
        });
      }

      if (items.some((i) => i.addedQuantity > 0) || createdNewList) {
        await this.touchList(tx, target.id, now);
      }
      const stored: SharedListCopyStoredResult = {
        targetListId: target.id,
        targetListName: target.name,
        createdNewList,
        items,
        summary: {
          requestedLines: items.length,
          addedLines: items.filter((i) => i.status === 'added').length,
          partialLines: items.filter((i) => i.status === 'partial').length,
          skippedLines: items.filter((i) => i.status === 'skipped').length,
          requestedUnits: items.reduce((s, i) => s + i.requestedQuantity, 0),
          addedUnits: items.reduce((s, i) => s + i.addedQuantity, 0),
        },
      };
      // الدفعة 64: عدّ النسخ الملتزم وإشعار مالك القائمة
      // داخلياً بلا أي هوية للناسخ (لا اسم/هاتف/معرّف في
      // الإشعار أو العدّاد). صف الرابط مقفل أصلاً فيتسلسل
      // العدّ ومطالبة الإشعار: إشعار واحد كحد أقصى لكل رابط
      // كل 24 ساعة ضد الإزعاج، والعدّاد يبقى كاملاً. نسخ
      // المالك قائمته يُعدّ ولا يُشعره ولا يستهلك نافذة الإشعار.
      // إعادة idempotency ترجع قبل هنا فلا عدّ/إشعار ثانٍ،
      // وفشل لاحق في المعاملة يرجع بالنسخ والعدّ والإشعار معاً.
      const notifyOwner = actor.userId !== link.customerId
        && (!link.lastCopyNotifiedAt
          || link.lastCopyNotifiedAt.getTime()
            <= now.getTime() - 24 * 60 * 60 * 1000);
      const countedLink = await tx.customerSavedListShareLink.update({
        where: { id: link.id },
        data: {
          copyCount: { increment: 1 }, lastCopiedAt: now,
          ...(notifyOwner ? { lastCopyNotifiedAt: now } : {}),
          updatedAt: now,
        },
      });
      if (notifyOwner) {
        const sourceList = await tx.customerSavedList.findUnique({
          where: { id: link.listId }, select: { name: true },
        });
        const listName = sourceList?.name ?? '';
        const dedupeKey =
          `outbox:saved_list_copied:${link.id}:${randomUUID()}`;
        await tx.outboxEvent.create({
          data: {
            id: randomUUID(),
            aggregateType: 'saved_list',
            aggregateId: link.listId,
            eventType: 'saved_list_copied',
            recipientUserId: link.customerId,
            recipientRole: 'customer',
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: link.customerId,
              role: 'customer',
              type: 'saved_list_copied',
              titleAr: `نُسخت قائمتك المشتركة «${listName}»`,
              titleEn: `Your shared list "${listName}" was copied`,
              bodyAr:
                `نسخ شخص يملك رابط المشاركة قائمتك إلى قائمته `
                + `(أُضيف ${stored.summary.addedUnits} وحدة من `
                + `${stored.summary.addedLines + stored.summary.partialLines} سطراً؛ `
                + `إجمالي مرات نسخ هذا الرابط ${countedLink.copyCount}). `
                + 'لا نكشف هوية الناسخ، ولم يُحجز مخزون ولم يُنشأ طلب.',
              bodyEn:
                'Someone with your share link copied your list into '
                + `their own (${stored.summary.addedUnits} units from `
                + `${stored.summary.addedLines + stored.summary.partialLines} lines added; `
                + `this link has been copied ${countedLink.copyCount} time(s) in total). `
                + 'The copier identity is not disclosed, and no stock '
                + 'was reserved and no order was created.',
              linkPath: '/saved-lists',
              entityType: 'saved_list',
              entityId: link.listId,
              channel: 'in_app',
              fcmStatus: 'not_configured',
              dedupeKey,
              createdAt: now.toISOString(),
            },
            status: 'pending',
            attempts: 0,
            availableAt: now,
            createdAt: now,
            updatedAt: now,
          },
        });
      }
      await this.audit(
        tx, actor.userId, target.id, 'shared_list_copied',
        stored as unknown as Record<string, unknown>,
        idempotencyKey, requestHash,
      );
      return { stored, replayed: false };
    });

    return {
      ...outcome.stored,
      replayed: outcome.replayed,
      targetList: await this.detailOrEmpty(actor, outcome.stored.targetListId, {
        listName: outcome.stored.targetListName,
      }),
    };
  }
}
