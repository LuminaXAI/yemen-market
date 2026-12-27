import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { normalizeText, slugifyProduct } from '../catalog/catalog.search';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 38: إدارة تصنيفات شجرية وقاموس مرادفات بحث واقتراحات بائع.
 * كل كتابة بسبب موثق وتدقيق إلحاقي داخل معاملة واحدة وقفل استشاري
 * واحد يسلسل نقل الشجرة فلا دورة عند التزامن، وإصدار تفاؤلي يمنع
 * الكتابة فوق تعديل متزامن. الأرشفة/الحذف لا يكسران منتجات:
 * أرشفة بوجود أبناء منشورين أو منتجات منشورة ممنوعة، وحذف مستخدم
 * ممنوع. البائع يقترح فقط ولا ينشئ تصنيفاً بنفسه.
 */

type Tx = Prisma.TransactionClient;
const MAX_DEPTH = 5;
const STATUSES = ['published', 'draft', 'archived'] as const;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code = 'CATEGORY_NOT_FOUND') {
  return bilingualError(HttpStatus.NOT_FOUND, code,
    'العنصر غير موجود', 'Item not found');
}

function asObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}
function rejectUnknown(dto: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(dto)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function reqText(dto: Record<string, unknown>, key: string, max: number): string {
  const value = dto[key];
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw bad('INVALID_TEXT', `حقل ${key} مطلوب وبحد ${max} حرفاً`,
      `${key} is required (max ${max} chars)`);
  }
  return value.trim();
}
function optText(
  dto: Record<string, unknown>, key: string, max: number,
): string | null | undefined {
  if (!(key in dto)) return undefined;
  const value = dto[key];
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > max) {
    throw bad('INVALID_TEXT', `حقل ${key} غير صالح`, `${key} is invalid`);
  }
  return value.trim();
}
function optBool(dto: Record<string, unknown>, key: string): boolean | undefined {
  if (!(key in dto)) return undefined;
  if (typeof dto[key] !== 'boolean') {
    throw bad('INVALID_BOOLEAN', `حقل ${key} يجب أن يكون منطقياً`, `${key} must be boolean`);
  }
  return dto[key] as boolean;
}
function optInt(
  dto: Record<string, unknown>, key: string, min: number, max: number,
): number | undefined {
  if (!(key in dto) || dto[key] === undefined) return undefined;
  const value = dto[key];
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw bad('INVALID_NUMBER', `حقل ${key} عدد صحيح بين ${min} و${max}`,
      `${key} must be an integer between ${min} and ${max}`);
  }
  return value as number;
}
function reasonOf(dto: Record<string, unknown>): string {
  return reqText(dto, 'reason', 500);
}
function versionOf(dto: Record<string, unknown>): number {
  const version = optInt(dto, 'version', 0, 1_000_000_000);
  if (version === undefined) {
    throw bad('VERSION_REQUIRED', 'إصدار العنصر مطلوب لمنع الكتابة فوق تعديل متزامن',
      'Item version is required');
  }
  return version;
}
function slugOf(value: unknown, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(value)) {
    throw bad('INVALID_SLUG', 'الرابط النظيف حروف إنجليزية صغيرة وأرقام وشرطات',
      'Slug must be lowercase letters, digits, and hyphens');
  }
  return value;
}
function statusOf(value: unknown, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !(STATUSES as readonly string[]).includes(value)) {
    throw bad('INVALID_CATEGORY_STATUS', 'حالة التصنيف: منشور أو مسودة أو مؤرشف',
      'Category status must be published, draft, or archived');
  }
  return value;
}

async function lockTaxonomy(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('catalog-taxonomy'))`;
}

async function audit(
  tx: Tx,
  input: {
    entityType: 'category' | 'search_synonym' | 'category_proposal';
    entityId: string;
    action: string;
    actor: AuthPrincipal;
    reason?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await tx.catalogTaxonomyAuditLog.create({
    data: {
      id: randomUUID(),
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      actorUserId: input.actor.userId,
      actorRole: input.actor.role === 'admin'
        ? `admin/${input.actor.adminRole ?? 'owner'}`
        : input.actor.role,
      reason: input.reason ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}

type CategoryRow = Prisma.CategoryGetPayload<Record<string, never>>;

function presentCategory(
  row: CategoryRow,
  extra: {
    depth?: number; pathAr?: string[]; pathEn?: string[]; childCount?: number;
    productCount?: number; publishedProductCount?: number;
  } = {},
) {
  return {
    id: row.id, slug: row.slug, nameAr: row.nameAr, nameEn: row.nameEn,
    descriptionAr: row.descriptionAr ?? undefined,
    descriptionEn: row.descriptionEn ?? undefined,
    seoTitleAr: row.seoTitleAr ?? undefined,
    seoDescriptionAr: row.seoDescriptionAr ?? undefined,
    parentId: row.parentId, status: row.status,
    sellerSelectable: row.sellerSelectable, isDemo: row.isDemo,
    sortOrder: row.sortOrder, version: row.version,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...extra,
  };
}

/** أسلاف تصنيف من خريطة آباء؛ يرمي عند دورة قائمة دفاعياً. */
function ancestorsOf(id: string, parentOf: Map<string, string | null>): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  let current = parentOf.get(id) ?? null;
  while (current) {
    if (seen.has(current)) {
      throw conflict('CATEGORY_CYCLE', 'شجرة التصنيفات فيها دورة، أصلحها أولاً',
        'Category tree contains a cycle');
    }
    seen.add(current);
    out.push(current);
    current = parentOf.get(current) ?? null;
  }
  return out;
}

@Injectable()
export class TaxonomyService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- تصنيفات: قراءة إدارة ----------
  async listCategoriesAdmin() {
    const rows = await this.prisma.category.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const [published, all] = await Promise.all([
      this.prisma.product.groupBy({
        by: ['categoryId'],
        where: { status: 'published', deletedAt: null, archivedAt: null },
        _count: { _all: true },
      }),
      this.prisma.product.groupBy({
        by: ['categoryId'],
        where: { deletedAt: null },
        _count: { _all: true },
      }),
    ]);
    const pubDirect = new Map(published.map((r) => [r.categoryId, r._count._all]));
    const allDirect = new Map(all.map((r) => [r.categoryId, r._count._all]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const parentOf = new Map(rows.map((r) => [r.id, r.parentId]));
    const childrenOf = new Map<string, string[]>();
    for (const row of rows) {
      if (row.parentId) {
        childrenOf.set(row.parentId, [...(childrenOf.get(row.parentId) ?? []), row.id]);
      }
    }
    const subtree = (id: string, direct: Map<string, number>, seen = new Set<string>()): number => {
      if (seen.has(id)) return 0;
      seen.add(id);
      return (direct.get(id) ?? 0)
        + (childrenOf.get(id) ?? []).reduce((sum, c) => sum + subtree(c, direct, seen), 0);
    };
    const ordered: CategoryRow[] = [];
    const visit = (parentId: string | null, seen: Set<string>) => {
      for (const row of rows.filter((r) => r.parentId === parentId)) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        ordered.push(row);
        visit(row.id, seen);
      }
    };
    visit(null, new Set());
    for (const row of rows) if (!ordered.includes(row)) ordered.push(row);
    return {
      categories: ordered.map((row) => {
        const ancestors = ancestorsOf(row.id, parentOf).reverse();
        return presentCategory(row, {
          depth: ancestors.length,
          pathAr: [...ancestors.map((id) => byId.get(id)?.nameAr ?? id), row.nameAr],
          pathEn: [...ancestors.map((id) => { const a = byId.get(id); return a?.nameEn?.trim() ? a.nameEn : a?.nameAr ?? id; }), row.nameEn?.trim() ? row.nameEn : row.nameAr],
          childCount: (childrenOf.get(row.id) ?? []).length,
          productCount: subtree(row.id, allDirect),
          publishedProductCount: subtree(row.id, pubDirect),
        });
      }),
      noteAr: 'العام وSEO للمنشور فقط؛ الأرشفة ممنوعة بوجود أبناء منشورين أو منتجات منشورة حتى لا تنكسر منتجات',
    };
  }

  private async assertParent(
    tx: Tx,
    parentId: string | null,
    status: string,
    selfId?: string,
  ): Promise<void> {
    if (!parentId) return;
    if (selfId && parentId === selfId) {
      throw conflict('CATEGORY_CYCLE', 'لا يمكن أن يكون التصنيف أباً لنفسه',
        'A category cannot be its own parent');
    }
    const rows = await tx.category.findMany({ select: { id: true, parentId: true, status: true } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const parent = byId.get(parentId);
    if (!parent) throw notFound();
    if (parent.status === 'archived') {
      throw conflict('CATEGORY_PARENT_ARCHIVED',
        'لا يمكن وضع تصنيف تحت تصنيف مؤرشف', 'Parent category is archived');
    }
    if (status === 'published' && parent.status !== 'published') {
      throw conflict('CATEGORY_PARENT_NOT_PUBLISHED',
        'تصنيف منشور يحتاج أباً منشوراً أو بلا أب حتى لا ينكسر مساره العام',
        'A published category needs a published parent or none');
    }
    const parentOf = new Map(rows.map((r) => [r.id, r.parentId]));
    const ancestors = ancestorsOf(parentId, parentOf);
    if (selfId && ancestors.includes(selfId)) {
      throw conflict('CATEGORY_CYCLE',
        'النقل يصنع دورة: الهدف من أحفاد التصنيف نفسه',
        'Move would create a cycle');
    }
    if (ancestors.length + 1 > MAX_DEPTH) {
      throw bad('CATEGORY_TOO_DEEP',
        `عمق الشجرة بحد ${MAX_DEPTH} مستويات`, `Category depth is limited to ${MAX_DEPTH}`);
    }
  }

  async createCategory(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, [
      'nameAr', 'nameEn', 'slug', 'descriptionAr', 'descriptionEn',
      'seoTitleAr', 'seoDescriptionAr', 'parentId', 'status',
      'sellerSelectable', 'isDemo', 'sortOrder', 'reason',
    ]);
    const nameAr = reqText(dto, 'nameAr', 120);
    const nameEn = optText(dto, 'nameEn', 120) ?? nameAr;
    const status = statusOf(dto.status, 'draft');
    const parentId = optText(dto, 'parentId', 128) ?? null;
    const reason = reasonOf(dto);
    const slug = slugOf(dto.slug, slugifyProduct(nameEn || nameAr));
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      await this.assertParent(tx, parentId, status);
      const clash = await tx.category.findUnique({ where: { slug } });
      if (clash) {
        throw conflict('CATEGORY_SLUG_TAKEN', 'الرابط النظيف مستخدم لتصنيف آخر',
          'Category slug is already used');
      }
      const maxSort = await tx.category.aggregate({
        where: { parentId }, _max: { sortOrder: true },
      });
      const row = await tx.category.create({
        data: {
          id: `cat-${randomUUID().slice(0, 12)}`,
          slug, nameAr, nameEn,
          descriptionAr: optText(dto, 'descriptionAr', 1000) ?? null,
          descriptionEn: optText(dto, 'descriptionEn', 1000) ?? null,
          seoTitleAr: optText(dto, 'seoTitleAr', 160) ?? null,
          seoDescriptionAr: optText(dto, 'seoDescriptionAr', 320) ?? null,
          parentId, status,
          sellerSelectable: optBool(dto, 'sellerSelectable') ?? true,
          isDemo: optBool(dto, 'isDemo') ?? false,
          sortOrder: optInt(dto, 'sortOrder', 0, 100000)
            ?? ((maxSort._max.sortOrder ?? -1) + 1),
          archivedAt: status === 'archived' ? new Date() : null,
        },
      });
      await audit(tx, {
        entityType: 'category', entityId: row.id, action: 'created',
        actor, reason, metadata: { slug: row.slug, status, parentId },
      });
      return presentCategory(row);
    });
  }

  /**
   * الدفعة 152: نسخ تصنيف مسودة برابط واسمين
   * جدد. فحص الكود: إنشاء/تعديل/أرشفة/
   * استعادة/حذف تصنيف قائمة ونسخه غائب فبُني
   * لتجهيز تصنيف قريب بلا إعادة إدخال وصفه
   * وSEO. جسم صارم {slug, nameAr, nameEn,
   * reason} بسبب إلزامي ورابط مختلف غير
   * مستخدم واسم عربي مختلف عن المصدر فإعادة
   * الإرسال 409 بلا نسخة ثانية. النسخة
   * مسودة دائماً وغير قابلة لاختيار البائع
   * بنفس الوصف وSEO والأب غير المؤرشف
   * (وإلا بلا أب) ووسم التجريبي، وبلا
   * منتجات أو أبناء أو اقتراحات منقولة فلا
   * ظهور عام صامت، وتدقيق duplicated
   * بمعرّف المصدر وسبب موثق بلا اسم أو
   * وصف، داخل معاملة النسخ وقفل التصنيفات
   * يسلسل التزامن.
   */
  async duplicateCategory(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['slug', 'nameAr', 'nameEn', 'reason']);
    const slug = slugOf(dto.slug, '');
    if (!slug) {
      throw bad('INVALID_SLUG', 'الرابط النظيف الجديد مطلوب',
        'New slug is required');
    }
    const nameAr = reqText(dto, 'nameAr', 120);
    const nameEn = reqText(dto, 'nameEn', 120);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const source = await tx.category.findUnique({ where: { id } });
      if (!source) throw notFound();
      if (nameAr === source.nameAr) {
        throw conflict('CATEGORY_NAME_TAKEN',
          'اسم النسخة يجب أن يختلف عن المصدر',
          'Copy name must differ from the source');
      }
      const clash = await tx.category.findUnique({ where: { slug } });
      if (clash) {
        throw conflict('CATEGORY_SLUG_TAKEN', 'الرابط النظيف مستخدم لتصنيف آخر',
          'Category slug is already used');
      }
      let parentId = source.parentId;
      if (parentId) {
        const parent = await tx.category.findUnique({
          where: { id: parentId }, select: { status: true },
        });
        if (!parent || parent.status === 'archived') parentId = null;
      }
      const maxSort = await tx.category.aggregate({
        where: { parentId }, _max: { sortOrder: true },
      });
      const row = await tx.category.create({
        data: {
          id: `cat-${randomUUID().slice(0, 12)}`,
          slug, nameAr, nameEn,
          descriptionAr: source.descriptionAr,
          descriptionEn: source.descriptionEn,
          seoTitleAr: source.seoTitleAr,
          seoDescriptionAr: source.seoDescriptionAr,
          parentId, status: 'draft',
          sellerSelectable: false, isDemo: source.isDemo,
          sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
          archivedAt: null,
        },
      });
      await audit(tx, {
        entityType: 'category', entityId: row.id, action: 'duplicated',
        actor, reason,
        metadata: {
          sourceCategoryId: source.id, status: 'draft',
          parentId, isDemo: source.isDemo,
        },
      });
      return { category: presentCategory(row), sourceId: id };
    });
  }

  async updateCategory(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, [
      'nameAr', 'nameEn', 'slug', 'descriptionAr', 'descriptionEn',
      'seoTitleAr', 'seoDescriptionAr', 'parentId', 'status',
      'sellerSelectable', 'isDemo', 'sortOrder', 'version', 'reason',
    ]);
    const version = versionOf(dto);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const current = await tx.category.findUnique({ where: { id } });
      if (!current) throw notFound();
      if (current.version !== version) {
        throw conflict('CATEGORY_CHANGED',
          'تغيّر التصنيف منذ فتحه، حدّث الصفحة وحاول مجدداً',
          'Category changed since it was opened');
      }
      const status = statusOf(dto.status, current.status);
      const parentId = 'parentId' in dto
        ? optText(dto, 'parentId', 128) ?? null
        : current.parentId;
      await this.assertParent(tx, parentId, status, id);
      if (status === 'archived' && current.status !== 'archived') {
        await this.assertArchivable(tx, id);
      }
      if (status !== 'published' && current.status === 'published') {
        // خفض منشور لمسودة/أرشفة بأبناء منشورين يكسر مسارهم العام.
        const publishedChildren = await tx.category.count({
          where: { parentId: id, status: 'published' },
        });
        if (publishedChildren > 0) {
          throw conflict('CATEGORY_HAS_PUBLISHED_CHILDREN',
            'انقل أو اخفض الأبناء المنشورين أولاً',
            'Move or unpublish published children first');
        }
        if (status === 'archived') await this.assertArchivable(tx, id);
      }
      const slug = slugOf(dto.slug, current.slug);
      if (slug !== current.slug) {
        const clash = await tx.category.findUnique({ where: { slug } });
        if (clash) {
          throw conflict('CATEGORY_SLUG_TAKEN', 'الرابط النظيف مستخدم لتصنيف آخر',
            'Category slug is already used');
        }
      }
      const row = await tx.category.update({
        where: { id },
        data: {
          ...(dto.nameAr !== undefined ? { nameAr: reqText(dto, 'nameAr', 120) } : {}),
          ...(dto.nameEn !== undefined ? { nameEn: optText(dto, 'nameEn', 120) ?? current.nameAr } : {}),
          slug,
          ...(dto.descriptionAr !== undefined
            ? { descriptionAr: optText(dto, 'descriptionAr', 1000) ?? null } : {}),
          ...(dto.descriptionEn !== undefined
            ? { descriptionEn: optText(dto, 'descriptionEn', 1000) ?? null } : {}),
          ...(dto.seoTitleAr !== undefined
            ? { seoTitleAr: optText(dto, 'seoTitleAr', 160) ?? null } : {}),
          ...(dto.seoDescriptionAr !== undefined
            ? { seoDescriptionAr: optText(dto, 'seoDescriptionAr', 320) ?? null } : {}),
          parentId, status,
          ...(dto.sellerSelectable !== undefined
            ? { sellerSelectable: optBool(dto, 'sellerSelectable') } : {}),
          ...(dto.isDemo !== undefined ? { isDemo: optBool(dto, 'isDemo') } : {}),
          ...(dto.sortOrder !== undefined
            ? { sortOrder: optInt(dto, 'sortOrder', 0, 100000) } : {}),
          archivedAt: status === 'archived'
            ? (current.archivedAt ?? new Date()) : null,
          version: { increment: 1 },
        },
      });
      await audit(tx, {
        entityType: 'category', entityId: id,
        action: parentId !== current.parentId ? 'moved' : 'updated',
        actor, reason,
        metadata: {
          fromParentId: current.parentId, toParentId: parentId,
          fromStatus: current.status, toStatus: status, slug,
        },
      });
      return presentCategory(row);
    });
  }

  private async assertArchivable(tx: Tx, id: string): Promise<void> {
    const [publishedChildren, publishedProducts] = await Promise.all([
      tx.category.count({ where: { parentId: id, status: 'published' } }),
      tx.product.count({
        where: { categoryId: id, status: 'published', deletedAt: null },
      }),
    ]);
    if (publishedChildren > 0) {
      throw conflict('CATEGORY_HAS_PUBLISHED_CHILDREN',
        'لا أرشفة بوجود أبناء منشورين؛ انقلهم أو أرشفهم أولاً',
        'Cannot archive with published children');
    }
    if (publishedProducts > 0) {
      throw conflict('CATEGORY_HAS_PUBLISHED_PRODUCTS',
        'لا أرشفة بوجود منتجات منشورة؛ انقلها لتصنيف آخر أولاً حتى لا تنكسر',
        'Cannot archive with published products; move them first');
    }
  }

  async archiveCategory(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['version', 'reason']);
    const version = versionOf(dto);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const current = await tx.category.findUnique({ where: { id } });
      if (!current) throw notFound();
      if (current.version !== version) {
        throw conflict('CATEGORY_CHANGED', 'تغيّر التصنيف منذ فتحه',
          'Category changed since it was opened');
      }
      if (current.status === 'archived') return presentCategory(current);
      await this.assertArchivable(tx, id);
      const row = await tx.category.update({
        where: { id },
        data: { status: 'archived', archivedAt: new Date(), version: { increment: 1 } },
      });
      await audit(tx, {
        entityType: 'category', entityId: id, action: 'archived',
        actor, reason, metadata: { fromStatus: current.status },
      });
      return presentCategory(row);
    });
  }

  async restoreCategory(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['version', 'reason', 'status']);
    const version = versionOf(dto);
    const reason = reasonOf(dto);
    const status = statusOf(dto.status, 'draft');
    if (status === 'archived') {
      throw bad('INVALID_CATEGORY_STATUS', 'الاستعادة لمسودة أو منشور',
        'Restore target must be draft or published');
    }
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const current = await tx.category.findUnique({ where: { id } });
      if (!current) throw notFound();
      if (current.version !== version) {
        throw conflict('CATEGORY_CHANGED', 'تغيّر التصنيف منذ فتحه',
          'Category changed since it was opened');
      }
      await this.assertParent(tx, current.parentId, status, id);
      const row = await tx.category.update({
        where: { id },
        data: { status, archivedAt: null, version: { increment: 1 } },
      });
      await audit(tx, {
        entityType: 'category', entityId: id, action: 'restored',
        actor, reason, metadata: { toStatus: status },
      });
      return presentCategory(row);
    });
  }

  async deleteCategory(actor: AuthPrincipal, id: string, reasonRaw?: string) {
    const reason = (reasonRaw ?? '').trim();
    if (!reason || reason.length > 500) {
      throw bad('REASON_REQUIRED', 'سبب الحذف مطلوب وموثق في التدقيق',
        'A documented reason is required');
    }
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const current = await tx.category.findUnique({ where: { id } });
      if (!current) throw notFound();
      const [children, products, sellers, applications, coupons, feeRules, proposals] =
        await Promise.all([
          tx.category.count({ where: { parentId: id } }),
          tx.product.count({ where: { categoryId: id } }),
          tx.seller.count({ where: { categoryId: id } }),
          tx.sellerApplication.count({ where: { categoryId: id } }),
          tx.coupon.count({ where: { scopeCategoryId: id } }),
          tx.deliveryFeeRule.count({ where: { categoryId: id } }),
          tx.categoryProposal.count({
            where: { OR: [{ parentId: id }, { createdCategoryId: id }] },
          }),
        ]);
      const used = children + products + sellers + applications + coupons
        + feeRules + proposals;
      if (used > 0) {
        throw conflict('CATEGORY_IN_USE',
          'التصنيف مستخدم (أبناء/منتجات/متاجر/عروض/رسوم/اقتراحات) فلا حذف؛ الأرشفة بديل آمن',
          'Category is in use and cannot be deleted; archive instead');
      }
      await audit(tx, {
        entityType: 'category', entityId: id, action: 'deleted',
        actor, reason, metadata: { slug: current.slug, nameAr: current.nameAr },
      });
      await tx.category.delete({ where: { id } });
      return { id, deleted: true };
    });
  }

  async reorderCategories(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['items', 'reason']);
    const reason = reasonOf(dto);
    if (!Array.isArray(dto.items) || dto.items.length === 0 || dto.items.length > 100) {
      throw bad('INVALID_ITEMS', 'قائمة ترتيب بين 1 و100 عنصر',
        'Reorder items must be 1..100');
    }
    const items = dto.items.map((raw) => {
      const item = asObject(raw);
      rejectUnknown(item, ['id', 'sortOrder', 'version']);
      return {
        id: reqText(item, 'id', 128),
        sortOrder: optInt(item, 'sortOrder', 0, 100000) ?? (() => {
          throw bad('INVALID_NUMBER', 'sortOrder مطلوب', 'sortOrder is required');
        })(),
        version: versionOf(item),
      };
    });
    if (new Set(items.map((i) => i.id)).size !== items.length) {
      throw bad('INVALID_ITEMS', 'عناصر مكررة في الترتيب', 'Duplicate reorder items');
    }
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      for (const item of items) {
        const current = await tx.category.findUnique({ where: { id: item.id } });
        if (!current) throw notFound();
        if (current.version !== item.version) {
          throw conflict('CATEGORY_CHANGED',
            'تغيّر تصنيف منذ فتحه، حدّث الصفحة وحاول مجدداً',
            'A category changed since it was opened');
        }
      }
      for (const item of items) {
        await tx.category.update({
          where: { id: item.id },
          data: { sortOrder: item.sortOrder, version: { increment: 1 } },
        });
      }
      await audit(tx, {
        entityType: 'category', entityId: items[0].id, action: 'reordered',
        actor, reason, metadata: { items },
      });
      return { reordered: items.length };
    });
  }

  // ---------- مرادفات بحث ----------
  async listSynonyms() {
    const rows = await this.prisma.searchSynonym.findMany({
      orderBy: [{ isActive: 'desc' }, { normalizedTerm: 'asc' }],
    });
    return {
      synonyms: rows.map((r) => ({
        id: r.id, termAr: r.termAr, expansionAr: r.expansionAr,
        normalizedTerm: r.normalizedTerm,
        normalizedExpansion: r.normalizedExpansion,
        isActive: r.isActive, isDemo: r.isDemo, version: r.version,
        createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
      })),
      noteAr: 'قاموس شفاف: المرادف المفعّل يُعلن للعميل في استجابة البحث عند تطبيقه',
    };
  }

  private synonymData(dto: Record<string, unknown>, current?: {
    termAr: string; expansionAr: string;
  }) {
    const termAr = dto.termAr !== undefined
      ? reqText(dto, 'termAr', 80) : current?.termAr;
    const expansionAr = dto.expansionAr !== undefined
      ? reqText(dto, 'expansionAr', 80) : current?.expansionAr;
    if (!termAr || !expansionAr) {
      throw bad('INVALID_SYNONYM', 'المصطلح وتوسعته مطلوبان',
        'Synonym term and expansion are required');
    }
    const normalizedTerm = normalizeText(termAr);
    const normalizedExpansion = normalizeText(expansionAr);
    if (normalizedTerm.length < 2 || normalizedExpansion.length < 2
      || normalizedTerm === normalizedExpansion) {
      throw bad('INVALID_SYNONYM',
        'المصطلح وتوسعته مختلفان وبحد حرفين بعد التطبيع',
        'Term and expansion must differ and be at least 2 chars normalized');
    }
    return { termAr, expansionAr, normalizedTerm, normalizedExpansion };
  }

  async createSynonym(actor: AuthPrincipal, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['termAr', 'expansionAr', 'isActive', 'isDemo', 'reason']);
    const reason = reasonOf(dto);
    const data = this.synonymData(dto);
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const clash = await tx.searchSynonym.findUnique({
        where: { normalizedTerm: data.normalizedTerm },
      });
      if (clash) {
        throw conflict('SYNONYM_TAKEN', 'المصطلح موجود في القاموس أصلاً',
          'Synonym term already exists');
      }
      const row = await tx.searchSynonym.create({
        data: {
          id: `syn-${randomUUID().slice(0, 12)}`, ...data,
          isActive: optBool(dto, 'isActive') ?? true,
          isDemo: optBool(dto, 'isDemo') ?? false,
        },
      });
      await audit(tx, {
        entityType: 'search_synonym', entityId: row.id, action: 'created',
        actor, reason, metadata: { termAr: row.termAr, expansionAr: row.expansionAr },
      });
      return row;
    });
  }

  async updateSynonym(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = asObject(input);
    rejectUnknown(dto, ['termAr', 'expansionAr', 'isActive', 'isDemo', 'version', 'reason']);
    const version = versionOf(dto);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const current = await tx.searchSynonym.findUnique({ where: { id } });
      if (!current) throw notFound('SYNONYM_NOT_FOUND');
      if (current.version !== version) {
        throw conflict('SYNONYM_CHANGED', 'تغيّر المرادف منذ فتحه',
          'Synonym changed since it was opened');
      }
      const data = this.synonymData(dto, current);
      const clash = await tx.searchSynonym.findUnique({
        where: { normalizedTerm: data.normalizedTerm },
      });
      if (clash && clash.id !== id) {
        throw conflict('SYNONYM_TAKEN', 'المصطلح موجود في القاموس أصلاً',
          'Synonym term already exists');
      }
      const row = await tx.searchSynonym.update({
        where: { id },
        data: {
          ...data,
          ...(dto.isActive !== undefined ? { isActive: optBool(dto, 'isActive') } : {}),
          ...(dto.isDemo !== undefined ? { isDemo: optBool(dto, 'isDemo') } : {}),
          version: { increment: 1 },
        },
      });
      await audit(tx, {
        entityType: 'search_synonym', entityId: id, action: 'updated',
        actor, reason,
        metadata: { termAr: row.termAr, expansionAr: row.expansionAr, isActive: row.isActive },
      });
      return row;
    });
  }

  async deleteSynonym(actor: AuthPrincipal, id: string, reasonRaw?: string) {
    const reason = (reasonRaw ?? '').trim();
    if (!reason || reason.length > 500) {
      throw bad('REASON_REQUIRED', 'سبب الحذف مطلوب وموثق في التدقيق',
        'A documented reason is required');
    }
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const current = await tx.searchSynonym.findUnique({ where: { id } });
      if (!current) throw notFound('SYNONYM_NOT_FOUND');
      await audit(tx, {
        entityType: 'search_synonym', entityId: id, action: 'deleted',
        actor, reason,
        metadata: { termAr: current.termAr, expansionAr: current.expansionAr },
      });
      await tx.searchSynonym.delete({ where: { id } });
      return { id, deleted: true };
    });
  }

  // ---------- اقتراحات بائع ----------
  private presentProposal(row: Prisma.CategoryProposalGetPayload<{
    include: { seller: { select: { nameAr: true; nameEn: true; isDemo: true } } };
  }>) {
    return {
      id: row.id, sellerId: row.sellerId,
      sellerNameAr: row.seller?.nameAr, sellerNameEn: row.seller?.nameEn, sellerIsDemo: row.seller?.isDemo,
      nameAr: row.nameAr, nameEn: row.nameEn, parentId: row.parentId,
      reason: row.reason, status: row.status,
      decisionReason: row.decisionReason ?? undefined,
      createdCategoryId: row.createdCategoryId ?? undefined,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async proposeCategory(actor: AuthPrincipal, input: unknown) {
    if (!actor.sellerId) {
      throw bilingualError(HttpStatus.FORBIDDEN, 'SELLER_REQUIRED',
        'اقتراح التصنيف لبائع مسجل فقط', 'Only a registered seller can propose');
    }
    const dto = asObject(input);
    rejectUnknown(dto, ['nameAr', 'nameEn', 'parentId', 'reason']);
    const nameAr = reqText(dto, 'nameAr', 120);
    const nameEn = optText(dto, 'nameEn', 120) ?? nameAr;
    const parentId = optText(dto, 'parentId', 128) ?? null;
    const reason = reasonOf(dto);
    const sellerId = actor.sellerId;
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const seller = await tx.seller.findUnique({ where: { id: sellerId } });
      if (!seller || seller.status !== 'active') {
        throw bilingualError(HttpStatus.FORBIDDEN, 'SELLER_SUSPENDED',
          'متجرك غير نشط فلا اقتراح تصنيف الآن', 'Your store is not active');
      }
      if (parentId) {
        const parent = await tx.category.findUnique({ where: { id: parentId } });
        if (!parent || parent.status !== 'published' || !parent.sellerSelectable) {
          throw bad('UNKNOWN_CATEGORY',
            'الأب المقترح يجب أن يكون تصنيفاً منشوراً قابلاً لاختيار البائع',
            'Proposed parent must be a published seller-selectable category');
        }
      }
      const normalized = normalizeText(nameAr);
      const existing = await tx.category.findMany({
        where: { status: 'published' }, select: { nameAr: true },
      });
      if (existing.some((c) => normalizeText(c.nameAr) === normalized)) {
        throw conflict('CATEGORY_EXISTS',
          'تصنيف منشور بهذا الاسم موجود أصلاً، اختره من القائمة',
          'A published category with this name already exists');
      }
      const pending = await tx.categoryProposal.count({
        where: { sellerId, status: 'pending' },
      });
      if (pending >= 10) {
        throw conflict('PROPOSAL_LIMIT',
          'لديك 10 اقتراحات معلقة، انتظر حسمها أولاً',
          'You already have 10 pending proposals');
      }
      const row = await tx.categoryProposal.create({
        data: {
          id: `cprop-${randomUUID().slice(0, 12)}`,
          sellerId, proposedByUserId: actor.userId,
          nameAr, nameEn, parentId, reason,
        },
        include: { seller: { select: { nameAr: true, nameEn: true, isDemo: true } } },
      }).catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError
          && error.code === 'P2002') {
          throw conflict('PROPOSAL_DUPLICATE',
            'اقتراح معلق بنفس الاسم موجود عندك أصلاً',
            'A pending proposal with this name already exists');
        }
        throw error;
      });
      await audit(tx, {
        entityType: 'category_proposal', entityId: row.id, action: 'proposed',
        actor, reason, metadata: { nameAr, parentId, sellerId },
      });
      return this.presentProposal(row);
    });
  }

  async listOwnProposals(actor: AuthPrincipal) {
    if (!actor.sellerId) return { proposals: [] };
    const rows = await this.prisma.categoryProposal.findMany({
      where: { sellerId: actor.sellerId },
      orderBy: { seq: 'desc' }, take: 50,
      include: { seller: { select: { nameAr: true, nameEn: true, isDemo: true } } },
    });
    return { proposals: rows.map((r) => this.presentProposal(r)) };
  }

  async listProposalsAdmin(status?: string) {
    if (status !== undefined && !['pending', 'approved', 'rejected'].includes(status)) {
      throw bad('INVALID_STATUS', 'حالة الاقتراح غير صالحة', 'Invalid proposal status');
    }
    const rows = await this.prisma.categoryProposal.findMany({
      where: status ? { status } : undefined,
      orderBy: { seq: 'desc' }, take: 100,
      include: { seller: { select: { nameAr: true, nameEn: true, isDemo: true } } },
    });
    return { proposals: rows.map((r) => this.presentProposal(r)) };
  }

  async decideProposal(
    actor: AuthPrincipal, id: string, input: unknown, approve: boolean,
  ) {
    const dto = asObject(input);
    rejectUnknown(dto, approve
      ? ['version', 'reason', 'status', 'slug', 'sellerSelectable']
      : ['version', 'reason']);
    const version = versionOf(dto);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await lockTaxonomy(tx);
      const current = await tx.categoryProposal.findUnique({
        where: { id },
        include: { seller: { select: { nameAr: true, nameEn: true, isDemo: true } } },
      });
      if (!current) throw notFound('PROPOSAL_NOT_FOUND');
      if (current.version !== version) {
        throw conflict('PROPOSAL_CHANGED', 'تغيّر الاقتراح منذ فتحه',
          'Proposal changed since it was opened');
      }
      if (current.status !== 'pending') {
        throw conflict('PROPOSAL_DECIDED', 'الاقتراح محسوم أصلاً',
          'Proposal was already decided');
      }
      if (!approve) {
        const row = await tx.categoryProposal.update({
          where: { id },
          data: {
            status: 'rejected', reviewedByUserId: actor.userId,
            decisionReason: reason, version: { increment: 1 },
          },
          include: { seller: { select: { nameAr: true, nameEn: true, isDemo: true } } },
        });
        await audit(tx, {
          entityType: 'category_proposal', entityId: id, action: 'rejected',
          actor, reason, metadata: { nameAr: current.nameAr },
        });
        return this.presentProposal(row);
      }
      const status = statusOf(dto.status, 'published');
      if (status === 'archived') {
        throw bad('INVALID_CATEGORY_STATUS', 'اعتماد الاقتراح لمنشور أو مسودة',
          'Approved category must be published or draft');
      }
      await this.assertParent(tx, current.parentId, status);
      let slug = slugOf(dto.slug,
        slugifyProduct(current.nameEn || current.nameAr));
      if (await tx.category.findUnique({ where: { slug } })) {
        slug = `${slug}-${id.slice(-6)}`.slice(0, 80);
      }
      const maxSort = await tx.category.aggregate({
        where: { parentId: current.parentId }, _max: { sortOrder: true },
      });
      const category = await tx.category.create({
        data: {
          id: `cat-${randomUUID().slice(0, 12)}`,
          slug, nameAr: current.nameAr, nameEn: current.nameEn || current.nameAr,
          parentId: current.parentId, status,
          sellerSelectable: optBool(dto, 'sellerSelectable') ?? true,
          // موسوم تجريبي البائع المقترح حتى لا يظهر تجريبي كحقيقي.
          isDemo: current.seller.isDemo,
          sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
        },
      });
      const row = await tx.categoryProposal.update({
        where: { id },
        data: {
          status: 'approved', reviewedByUserId: actor.userId,
          decisionReason: reason, createdCategoryId: category.id,
          version: { increment: 1 },
        },
        include: { seller: { select: { nameAr: true, nameEn: true, isDemo: true } } },
      });
      await audit(tx, {
        entityType: 'category_proposal', entityId: id, action: 'approved',
        actor, reason,
        metadata: { nameAr: current.nameAr, createdCategoryId: category.id, slug },
      });
      await audit(tx, {
        entityType: 'category', entityId: category.id, action: 'created_from_proposal',
        actor, reason, metadata: { proposalId: id, slug, status },
      });
      return { ...this.presentProposal(row), category: presentCategory(category) };
    });
  }

  async listAudit(query: Record<string, string | undefined>) {
    const limitRaw = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
      throw bad('INVALID_LIMIT', 'حد التدقيق بين 1 و100', 'Audit limit must be 1..100');
    }
    const rows = await this.prisma.catalogTaxonomyAuditLog.findMany({
      where: {
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.entityId ? { entityId: query.entityId } : {}),
      },
      orderBy: { seq: 'desc' }, take: limitRaw,
    });
    return {
      audit: rows.map((r) => ({
        id: r.id, entityType: r.entityType, entityId: r.entityId,
        action: r.action, actorUserId: r.actorUserId, actorRole: r.actorRole,
        reason: r.reason ?? undefined, metadata: r.metadata,
        at: r.at.toISOString(),
      })),
    };
  }
}
