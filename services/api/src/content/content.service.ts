import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { effectiveVersion, lockKey } from './consent-snapshot';
import {
  htmlToText,
  normalizeArabicSearch,
  plainText,
  safeLinkUrl,
  sanitizeHtml,
} from './html-sanitize';

/**
 * الدفعة 29: إدارة محتوى عربي (صفحات/بنرات/أسئلة شائعة/سياسات
 * مسودة) بإصدارات ونشر مجدول وتراجع وتدقيق وصلاحيات فرعية
 * مصنّفة في حارس الدفعة 18. المنشور لا يُعدَّل: التعديل إصدار
 * جديد. نشر سياسة للمالك وحده مع تأكيد مراجعة قانونية وسبب،
 * فلا نص قانوني نهائي يظهر دون قرار صريح. HTML يُنقّى خادمياً
 * والروابط الخطرة مرفوضة قبل الحفظ.
 */

export const CONTENT_KINDS = ['page', 'banner', 'faq', 'policy'] as const;
export const CONTENT_AUDIENCES = ['all', 'store', 'seller', 'driver', 'admin'] as const;
export const CONTENT_PLACEMENTS = [
  'none', 'home', 'checkout', 'footer', 'seller_home', 'driver_home', 'admin',
] as const;

type Tx = Prisma.TransactionClient;
type ItemRow = Prisma.ContentItemGetPayload<{ include: { versions: true } }>;
type VersionRow = Prisma.ContentVersionGetPayload<Record<string, never>>;

function bad(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function forbidden(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}
function notFound(): HttpException {
  return bilingualError(HttpStatus.NOT_FOUND, 'CONTENT_NOT_FOUND', 'المحتوى غير موجود', 'Content not found');
}

function assertObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_CONTENT', 'بيانات المحتوى غير صالحة', 'Invalid content data');
  }
  return input as Record<string, unknown>;
}
function rejectUnknown(dto: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(dto)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function enumField<T extends readonly string[]>(
  value: unknown, allowed: T, fallback: T[number] | undefined, code: string,
): T[number] {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw bad(code, 'قيمة غير مسموحة', 'Value not allowed');
  }
  return value as T[number];
}
function textField(
  value: unknown, min: number, max: number, code: string, required = true,
): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw bad(code, 'حقل مطلوب مفقود أو قصير', 'Required field missing or too short');
    return undefined;
  }
  if (typeof value !== 'string') throw bad(code, 'حقل نصي غير صالح', 'Invalid text field');
  const text = plainText(value, max);
  if (text.length < min) throw bad(code, 'حقل مطلوب مفقود أو قصير', 'Required field missing or too short');
  return text;
}
function bodyField(value: unknown, required = true): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw bad('INVALID_CONTENT_BODY', 'نص المحتوى مطلوب', 'Content body is required');
    return undefined;
  }
  if (typeof value !== 'string' || value.length > 60_000) {
    throw bad('INVALID_CONTENT_BODY', 'نص المحتوى غير صالح أو طويل', 'Invalid or too long content body');
  }
  const html = sanitizeHtml(value);
  if (htmlToText(html).length < 2) {
    throw bad('INVALID_CONTENT_BODY', 'نص المحتوى فارغ بعد التنقية', 'Content body is empty after sanitizing');
  }
  return html;
}
function linkField(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const url = safeLinkUrl(value);
  if (!url) {
    throw bad('UNSAFE_LINK', 'الرابط غير آمن أو غير مدعوم', 'Unsafe or unsupported link');
  }
  return url;
}
function dateField(value: unknown, code = 'INVALID_DATE'): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw bad(code, 'تاريخ غير صالح', 'Invalid date');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw bad(code, 'تاريخ غير صالح', 'Invalid date');
  return date;
}
function intField(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw bad('INVALID_CONTENT', 'رقم غير صالح', 'Invalid number');
  }
  return value;
}

interface VersionFields {
  titleAr: string;
  titleEn: string | null;
  bodyHtmlAr: string;
  bodyHtmlEn: string | null;
  bodyTextAr: string;
  excerptAr: string | null;
  seoTitleAr: string | null;
  seoDescriptionAr: string | null;
  linkUrl: string | null;
  linkLabelAr: string | null;
  searchText: string;
}

const VERSION_INPUT_FIELDS = [
  'titleAr', 'titleEn', 'bodyAr', 'bodyEn', 'excerptAr', 'seoTitleAr',
  'seoDescriptionAr', 'linkUrl', 'linkLabelAr',
] as const;

function versionFields(
  dto: Record<string, unknown>,
  base?: VersionRow,
): VersionFields {
  const titleAr = textField(dto.titleAr, 2, 200, 'INVALID_CONTENT_TITLE', !base) ?? base!.titleAr;
  const bodyHtmlAr = bodyField(dto.bodyAr, !base) ?? base!.bodyHtmlAr;
  const bodyEnRaw = dto.bodyEn === undefined ? undefined : bodyField(dto.bodyEn, false);
  const fields: VersionFields = {
    titleAr,
    titleEn: dto.titleEn === undefined ? base?.titleEn ?? null
      : textField(dto.titleEn, 0, 200, 'INVALID_CONTENT_TITLE', false) ?? null,
    bodyHtmlAr,
    bodyHtmlEn: dto.bodyEn === undefined ? base?.bodyHtmlEn ?? null : bodyEnRaw ?? null,
    bodyTextAr: htmlToText(bodyHtmlAr),
    excerptAr: dto.excerptAr === undefined ? base?.excerptAr ?? null
      : textField(dto.excerptAr, 0, 400, 'INVALID_CONTENT', false) ?? null,
    seoTitleAr: dto.seoTitleAr === undefined ? base?.seoTitleAr ?? null
      : textField(dto.seoTitleAr, 0, 200, 'INVALID_CONTENT', false) ?? null,
    seoDescriptionAr: dto.seoDescriptionAr === undefined ? base?.seoDescriptionAr ?? null
      : textField(dto.seoDescriptionAr, 0, 400, 'INVALID_CONTENT', false) ?? null,
    linkUrl: dto.linkUrl === undefined ? base?.linkUrl ?? null : linkField(dto.linkUrl) ?? null,
    linkLabelAr: dto.linkLabelAr === undefined ? base?.linkLabelAr ?? null
      : textField(dto.linkLabelAr, 0, 120, 'INVALID_CONTENT', false) ?? null,
    searchText: '',
  };
  fields.searchText = normalizeArabicSearch(
    [fields.titleAr, fields.titleEn ?? '', fields.excerptAr ?? '', fields.bodyTextAr].join(' '),
  ).slice(0, 8000);
  return fields;
}

export function publicVersion(item: { slug: string; kind: string; consentType: string | null; audience: string; placement: string; sortOrder: number; isDemo: boolean }, v: VersionRow) {
  return {
    slug: item.slug,
    kind: item.kind,
    consentType: item.consentType,
    audience: item.audience,
    placement: item.placement,
    sortOrder: item.sortOrder,
    isDemo: item.isDemo,
    versionId: v.id,
    version: v.version,
    titleAr: v.titleAr,
    titleEn: v.titleEn,
    bodyHtmlAr: v.bodyHtmlAr,
    bodyHtmlEn: v.bodyHtmlEn,
    bodyTextAr: v.bodyTextAr,
    excerptAr: v.excerptAr,
    seo: {
      titleAr: v.seoTitleAr ?? v.titleAr,
      // الدفعة 51: عنوان المحتوى الإنجليزي فقط؛ الوصف/الجسم مسودة عربية.
      titleEn: v.titleEn,
      descriptionAr: v.seoDescriptionAr ?? v.excerptAr ?? v.bodyTextAr.slice(0, 200),
      canonicalPath: `/content/${item.slug}`,
    },
    linkUrl: v.linkUrl,
    linkLabelAr: v.linkLabelAr,
    legalReviewRequired: v.legalReviewRequired,
    publishedAt: v.publishedAt?.toISOString() ?? null,
    expireAt: v.expireAt?.toISOString() ?? null,
    updatedAt: v.updatedAt.toISOString(),
  };
}

function adminVersion(v: VersionRow) {
  return {
    id: v.id,
    version: v.version,
    titleAr: v.titleAr,
    titleEn: v.titleEn,
    bodyHtmlAr: v.bodyHtmlAr,
    bodyHtmlEn: v.bodyHtmlEn,
    bodyTextAr: v.bodyTextAr,
    excerptAr: v.excerptAr,
    seoTitleAr: v.seoTitleAr,
    seoDescriptionAr: v.seoDescriptionAr,
    linkUrl: v.linkUrl,
    linkLabelAr: v.linkLabelAr,
    status: v.status,
    publishAt: v.publishAt?.toISOString() ?? null,
    expireAt: v.expireAt?.toISOString() ?? null,
    publishedAt: v.publishedAt?.toISOString() ?? null,
    archivedAt: v.archivedAt?.toISOString() ?? null,
    legalReviewRequired: v.legalReviewRequired,
    legalReviewConfirmedAt: v.legalReviewConfirmedAt?.toISOString() ?? null,
    revision: v.revision,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

@Injectable()
export class ContentService {
  constructor(private readonly prisma: PrismaService) {}

  private async audit(
    tx: Tx, actor: AuthPrincipal, action: string,
    itemId: string | null, versionId: string | null,
    reason?: string, metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await tx.contentAuditLog.create({
      data: {
        id: randomUUID(),
        itemId,
        versionId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        adminRole: actor.adminRole ?? null,
        action,
        reason: reason ? plainText(reason, 500) : null,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }

  // ---------- عام ----------

  async listPublic(query: Record<string, string | undefined>) {
    const allowed = ['kind', 'placement', 'audience', 'q', 'limit', 'offset'];
    for (const key of Object.keys(query)) {
      if (!allowed.includes(key)) throw bad('UNKNOWN_FIELD', `فلتر غير معروف: ${key}`, `Unknown filter: ${key}`);
    }
    const kind = query.kind ? enumField(query.kind, CONTENT_KINDS, undefined, 'INVALID_KIND') : undefined;
    const placement = query.placement
      ? enumField(query.placement, CONTENT_PLACEMENTS, undefined, 'INVALID_PLACEMENT') : undefined;
    const audience = query.audience
      ? enumField(query.audience, CONTENT_AUDIENCES, undefined, 'INVALID_AUDIENCE') : undefined;
    const limit = Math.min(Math.max(parseInt(query.limit ?? '50', 10) || 50, 1), 100);
    const offset = Math.max(parseInt(query.offset ?? '0', 10) || 0, 0);
    const now = new Date();
    const items = await this.prisma.contentItem.findMany({
      where: {
        ...(kind ? { kind } : {}),
        ...(placement ? { placement } : {}),
        ...(audience && audience !== 'all' ? { audience: { in: ['all', audience] } } : {}),
      },
      include: {
        versions: {
          where: {
            status: { in: ['published', 'scheduled'] },
            publishAt: { lte: now },
            OR: [{ expireAt: null }, { expireAt: { gt: now } }],
          },
          orderBy: { version: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
    });
    const q = query.q ? normalizeArabicSearch(query.q) : '';
    const rows = items
      .filter((item) => item.versions.length > 0)
      .filter((item) => !q || item.versions[0].searchText.includes(q) ||
        normalizeArabicSearch(item.slug).includes(q))
      .map((item) => publicVersion(item, item.versions[0]));
    return { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
  }

  async getPublic(slug: string) {
    if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(slug)) throw notFound();
    const item = await this.prisma.contentItem.findUnique({ where: { slug } });
    if (!item) throw notFound();
    const version = await effectiveVersion(this.prisma, item.id, new Date());
    if (!version) throw notFound();
    return publicVersion(item, version);
  }

  async sitemap() {
    const { items } = await this.listPublic({ limit: '100' });
    return items
      .filter((i) => i.kind === 'page' || i.kind === 'policy')
      .map((i) => ({
        slug: i.slug,
        path: i.seo.canonicalPath,
        titleAr: i.seo.titleAr,
        descriptionAr: i.seo.descriptionAr,
        updatedAt: i.updatedAt,
      }));
  }

  // ---------- إدارة ----------

  private adminItem(item: ItemRow, now: Date) {
    const effective = item.versions
      .filter((v) => ['published', 'scheduled'].includes(v.status) &&
        v.publishAt && v.publishAt <= now && (!v.expireAt || v.expireAt > now))
      .sort((a, b) => b.version - a.version)[0];
    return {
      id: item.id,
      slug: item.slug,
      kind: item.kind,
      consentType: item.consentType,
      audience: item.audience,
      placement: item.placement,
      sortOrder: item.sortOrder,
      isDemo: item.isDemo,
      effectiveVersion: effective?.version ?? null,
      effectiveVersionId: effective?.id ?? null,
      hasDraft: item.versions.some((v) => v.status === 'draft'),
      legalReviewPending: item.kind === 'policy' && !effective,
      versions: [...item.versions].sort((a, b) => b.version - a.version).map(adminVersion),
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    };
  }

  async listAdmin(query: Record<string, string | undefined>) {
    const allowed = ['kind', 'status', 'q'];
    for (const key of Object.keys(query)) {
      if (!allowed.includes(key)) throw bad('UNKNOWN_FIELD', `فلتر غير معروف: ${key}`, `Unknown filter: ${key}`);
    }
    const kind = query.kind ? enumField(query.kind, CONTENT_KINDS, undefined, 'INVALID_KIND') : undefined;
    const items = await this.prisma.contentItem.findMany({
      where: kind ? { kind } : {},
      include: { versions: { orderBy: { version: 'desc' } } },
      orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { seq: 'asc' }],
    });
    const now = new Date();
    const q = query.q ? normalizeArabicSearch(query.q) : '';
    return items
      .map((item) => this.adminItem(item, now))
      .filter((item) => !query.status || item.versions.some((v) => v.status === query.status))
      .filter((item) => !q || normalizeArabicSearch(item.slug).includes(q) ||
        item.versions.some((v) => normalizeArabicSearch(v.titleAr).includes(q)));
  }

  async getAdmin(id: string) {
    const item = await this.prisma.contentItem.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: 'desc' } } },
    });
    if (!item) throw notFound();
    return this.adminItem(item, new Date());
  }

  async createItem(actor: AuthPrincipal, input: unknown) {
    const dto = assertObject(input);
    rejectUnknown(dto, [
      'slug', 'kind', 'consentType', 'audience', 'placement', 'sortOrder',
      'isDemo', ...VERSION_INPUT_FIELDS,
    ]);
    const slug = typeof dto.slug === 'string' ? dto.slug.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(slug)) {
      throw bad('INVALID_SLUG', 'المعرّف الرابطي يجب أن يكون حروفاً إنجليزية صغيرة وأرقاماً وشرطات', 'Slug must be lowercase letters, digits and dashes');
    }
    const kind = enumField(dto.kind, CONTENT_KINDS, undefined, 'INVALID_KIND');
    let consentType: string | null = null;
    if (kind === 'policy') {
      consentType = enumField(dto.consentType, ['terms', 'privacy', 'marketing'] as const, undefined, 'INVALID_CONSENT_TYPE');
    } else if (dto.consentType !== undefined && dto.consentType !== null) {
      throw bad('INVALID_CONSENT_TYPE', 'نوع الموافقة للسياسات فقط', 'Consent type is for policies only');
    }
    const audience = enumField(dto.audience, CONTENT_AUDIENCES, 'all', 'INVALID_AUDIENCE');
    const placement = enumField(dto.placement, CONTENT_PLACEMENTS, 'none', 'INVALID_PLACEMENT');
    const fields = versionFields(dto);
    try {
      const item = await this.prisma.$transaction(async (tx) => {
        const created = await tx.contentItem.create({
          data: {
            id: randomUUID(), slug, kind, consentType, audience, placement,
            sortOrder: intField(dto.sortOrder, 0, -1000, 1000),
            isDemo: dto.isDemo === true,
            createdByUserId: actor.userId,
          },
        });
        const version = await tx.contentVersion.create({
          data: {
            id: randomUUID(), itemId: created.id, version: 1, ...fields,
            status: 'draft',
            legalReviewRequired: kind === 'policy',
            createdByUserId: actor.userId,
          },
        });
        await this.audit(tx, actor, 'content_created', created.id, version.id, undefined, { slug, kind });
        return created;
      });
      return this.getAdmin(item.id);
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        throw conflict('CONTENT_SLUG_TAKEN', 'المعرّف الرابطي أو نوع السياسة مستخدم', 'Slug or policy type already used');
      }
      throw error;
    }
  }

  async patchItem(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = assertObject(input);
    rejectUnknown(dto, ['audience', 'placement', 'sortOrder', 'isDemo']);
    const data: Prisma.ContentItemUpdateInput = {};
    if (dto.audience !== undefined) data.audience = enumField(dto.audience, CONTENT_AUDIENCES, undefined, 'INVALID_AUDIENCE');
    if (dto.placement !== undefined) data.placement = enumField(dto.placement, CONTENT_PLACEMENTS, undefined, 'INVALID_PLACEMENT');
    if (dto.sortOrder !== undefined) data.sortOrder = intField(dto.sortOrder, 0, -1000, 1000);
    if (dto.isDemo !== undefined) {
      if (typeof dto.isDemo !== 'boolean') throw bad('INVALID_CONTENT', 'قيمة تجريبي غير صالحة', 'Invalid demo flag');
      data.isDemo = dto.isDemo;
    }
    await this.prisma.$transaction(async (tx) => {
      const item = await tx.contentItem.findUnique({ where: { id } });
      if (!item) throw notFound();
      await tx.contentItem.update({ where: { id }, data });
      await this.audit(tx, actor, 'content_updated', id, null);
    });
    return this.getAdmin(id);
  }


  /**
   * الدفعة 145: نسخ الإدارة عنصر محتوى غير
   * سياسة (صفحة/بنر/سؤال شائع) بمعرّف رابطي
   * جديد مسودة إصدار أول. فحص الكود: إنشاء
   * عنصر وإصدار بنسخ إصدار سابق داخل العنصر
   * نفسه (copyFromVersion) وتراجع قائمة،
   * ونسخ العنصر كاملاً بمعرّف جديد غائب فبُني
   * لتجديد صفحة/بنر موسمي بلا إعادة إدخال.
   * إدارة content:write وحدها (مصنفة خادمياً،
   * أدوار خاطئة 403 وبلا دخول 401) بجسم صارم
   * {newSlug, reason?}. السياسة 409 صوناً
   * لنوع موافقة فريد ومراجعة قانونية، والنسخة
   * مسودة دائماً من أحدث إصدار مصدر بنفس
   * النوع والجمهور والموضع والترتيب ووسم
   * التجريبي وبلا مواعيد نشر/انتهاء أو تأكيد
   * قانوني منقول فلا ظهور عام صامت. معرّف
   * مأخوذ أو مساوٍ للمصدر وإعادة الإرسال 409
   * بلا نسخة ثانية؛ قفل المعرّف الجديد ثم
   * العنصر يسلسل التزامن فنسخة وتدقيق
   * واحدين، وفشل منتصف المعاملة rollback
   * كامل. تدقيق content_duplicated بمعرّفات
   * ونوع وإصدار مصدر وسبب اختياري بلا عنوان
   * أو نص محتوى، داخل معاملة النسخ نفسها.
   */
  async duplicateItem(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = assertObject(input);
    rejectUnknown(dto, ['newSlug', 'reason']);
    const newSlug = typeof dto.newSlug === 'string'
      ? dto.newSlug.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(newSlug)) {
      throw bad('INVALID_SLUG', 'المعرّف الرابطي يجب أن يكون حروفاً إنجليزية صغيرة وأرقاماً وشرطات', 'Slug must be lowercase letters, digits and dashes');
    }
    let reason: string | undefined;
    if (dto.reason !== undefined && dto.reason !== null && dto.reason !== '') {
      if (typeof dto.reason !== 'string'
        || plainText(dto.reason, 500).length < 3) {
        throw bad('INVALID_REASON', 'سبب النسخ 3–500 حرف', 'Duplicate reason must be 3-500 characters');
      }
      reason = plainText(dto.reason, 500);
    }
    const newId = await this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `content:duplicate:${newSlug}`);
      await lockKey(tx, `content:item:${id}`);
      const source = await tx.contentItem.findUnique({ where: { id } });
      if (!source) throw notFound();
      if (source.kind === 'policy') {
        throw conflict('POLICY_DUPLICATE_FORBIDDEN',
          'السياسات لا تُنسخ بمعرّف جديد صوناً لنوع الموافقة والمراجعة القانونية؛ أنشئ إصداراً جديداً داخلها',
          'Policies cannot be duplicated under a new slug; create a new version inside the policy');
      }
      if (newSlug === source.slug) {
        throw conflict('CONTENT_SLUG_TAKEN',
          'المعرّف الرابطي الجديد يجب أن يختلف عن المصدر',
          'New slug must differ from the source slug');
      }
      const taken = await tx.contentItem.findUnique({
        where: { slug: newSlug }, select: { id: true },
      });
      if (taken) {
        throw conflict('CONTENT_SLUG_TAKEN',
          'المعرّف الرابطي مستخدم', 'Slug already used');
      }
      const sourceVersion = await tx.contentVersion.findFirst({
        where: { itemId: id }, orderBy: { version: 'desc' },
      });
      if (!sourceVersion) {
        throw conflict('CONTENT_NO_VERSION',
          'لا إصدار في العنصر المصدر لنسخه',
          'Source content has no version to duplicate');
      }
      const created = await tx.contentItem.create({
        data: {
          id: randomUUID(), slug: newSlug, kind: source.kind,
          consentType: null, audience: source.audience,
          placement: source.placement, sortOrder: source.sortOrder,
          isDemo: source.isDemo, createdByUserId: actor.userId,
        },
      });
      const version = await tx.contentVersion.create({
        data: {
          id: randomUUID(), itemId: created.id, version: 1,
          titleAr: sourceVersion.titleAr, titleEn: sourceVersion.titleEn,
          bodyHtmlAr: sourceVersion.bodyHtmlAr,
          bodyHtmlEn: sourceVersion.bodyHtmlEn,
          bodyTextAr: sourceVersion.bodyTextAr,
          excerptAr: sourceVersion.excerptAr,
          seoTitleAr: sourceVersion.seoTitleAr,
          seoDescriptionAr: sourceVersion.seoDescriptionAr,
          linkUrl: sourceVersion.linkUrl,
          linkLabelAr: sourceVersion.linkLabelAr,
          searchText: sourceVersion.searchText,
          status: 'draft', publishAt: null, expireAt: null,
          publishedAt: null, archivedAt: null,
          legalReviewRequired: false,
          legalReviewConfirmedAt: null,
          legalReviewConfirmedByUserId: null,
          createdByUserId: actor.userId,
        },
      });
      await this.audit(tx, actor, 'content_duplicated', created.id,
        version.id, reason, {
          sourceItemId: source.id, sourceSlug: source.slug,
          slug: newSlug, kind: source.kind,
          sourceVersion: sourceVersion.version,
        });
      return created.id;
    }, { maxWait: 30_000, timeout: 30_000 });
    return { item: await this.getAdmin(newId), sourceId: id };
  }

  async createVersion(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = assertObject(input);
    rejectUnknown(dto, ['copyFromVersion', ...VERSION_INPUT_FIELDS]);
    await this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `content:item:${id}`);
      const item = await tx.contentItem.findUnique({ where: { id } });
      if (!item) throw notFound();
      let base: VersionRow | undefined;
      if (dto.copyFromVersion !== undefined) {
        const copyFrom = intField(dto.copyFromVersion, 0, 1, 100000);
        base = await tx.contentVersion.findUnique({
          where: { itemId_version: { itemId: id, version: copyFrom } },
        }) ?? undefined;
        if (!base) throw notFound();
      }
      const fields = versionFields(dto, base);
      const latest = await tx.contentVersion.findFirst({
        where: { itemId: id }, orderBy: { version: 'desc' }, select: { version: true },
      });
      const version = await tx.contentVersion.create({
        data: {
          id: randomUUID(), itemId: id, version: (latest?.version ?? 0) + 1,
          ...fields, status: 'draft',
          legalReviewRequired: item.kind === 'policy',
          createdByUserId: actor.userId,
        },
      });
      await this.audit(tx, actor, 'version_created', id, version.id, undefined, { version: version.version });
    });
    return this.getAdmin(id);
  }

  async patchVersion(actor: AuthPrincipal, id: string, versionId: string, input: unknown) {
    const dto = assertObject(input);
    rejectUnknown(dto, ['revision', 'publishAt', 'expireAt', ...VERSION_INPUT_FIELDS]);
    await this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `content:item:${id}`);
      const version = await tx.contentVersion.findFirst({ where: { id: versionId, itemId: id } });
      if (!version) throw notFound();
      if (!['draft', 'scheduled'].includes(version.status)) {
        throw conflict('VERSION_IMMUTABLE', 'الإصدار المنشور أو المؤرشف لا يُعدَّل؛ أنشئ إصداراً جديداً', 'Published or archived versions are immutable; create a new version');
      }
      const revision = intField(dto.revision, -1, 0, 1000000);
      if (revision !== version.revision) {
        throw conflict('VERSION_REVISION_CONFLICT', 'عُدّل الإصدار منذ فتحته؛ حدّث ثم حاول', 'Version changed since you opened it; refresh and retry');
      }
      const fields = versionFields(dto, version);
      const publishAt = dto.publishAt === undefined ? version.publishAt : dateField(dto.publishAt);
      const expireAt = dto.expireAt === undefined ? version.expireAt : dateField(dto.expireAt);
      if (publishAt && expireAt && expireAt <= publishAt) {
        throw bad('INVALID_CONTENT_WINDOW', 'وقت الانتهاء يجب أن يكون بعد وقت النشر', 'Expiry must be after publish time');
      }
      await tx.contentVersion.update({
        where: { id: versionId },
        data: { ...fields, publishAt, expireAt, revision: { increment: 1 } },
      });
      await this.audit(tx, actor, 'version_updated', id, versionId, undefined, { version: version.version });
    });
    return this.getAdmin(id);
  }

  private assertPolicyPublish(
    actor: AuthPrincipal, kind: string, dto: Record<string, unknown>,
  ): string | undefined {
    const reason = typeof dto.reason === 'string' ? plainText(dto.reason, 500) : '';
    if (kind !== 'policy') return reason || undefined;
    if (actor.adminRole !== 'owner') {
      throw forbidden('POLICY_OWNER_ONLY', 'نشر السياسات للمالك وحده', 'Only the owner can publish policies');
    }
    if (dto.legalReviewConfirmed !== true) {
      throw bad('LEGAL_REVIEW_REQUIRED', 'نشر سياسة يحتاج تأكيد مراجعة قانونية صريحاً', 'Publishing a policy requires explicit legal-review confirmation');
    }
    if (reason.length < 3) {
      throw bad('REASON_REQUIRED', 'سبب نشر السياسة مطلوب للتدقيق', 'A reason is required to publish a policy');
    }
    return reason;
  }

  async publishVersion(actor: AuthPrincipal, id: string, versionId: string, input: unknown) {
    const dto = assertObject(input ?? {});
    rejectUnknown(dto, ['publishAt', 'expireAt', 'reason', 'legalReviewConfirmed']);
    await this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `content:item:${id}`);
      const item = await tx.contentItem.findUnique({ where: { id } });
      if (!item) throw notFound();
      const version = await tx.contentVersion.findFirst({ where: { id: versionId, itemId: id } });
      if (!version) throw notFound();
      if (!['draft', 'scheduled'].includes(version.status)) {
        throw conflict('VERSION_NOT_PUBLISHABLE', 'هذا الإصدار ليس مسودة أو مجدولاً', 'Version is not a draft or scheduled');
      }
      const reason = this.assertPolicyPublish(actor, item.kind, dto);
      const now = new Date();
      const publishAt = dateField(dto.publishAt) ?? version.publishAt ?? now;
      const expireAt = dto.expireAt === undefined ? version.expireAt : dateField(dto.expireAt);
      if (expireAt && expireAt <= publishAt) {
        throw bad('INVALID_CONTENT_WINDOW', 'وقت الانتهاء يجب أن يكون بعد وقت النشر', 'Expiry must be after publish time');
      }
      const scheduled = publishAt.getTime() > now.getTime();
      await tx.contentVersion.update({
        where: { id: versionId },
        data: {
          status: scheduled ? 'scheduled' : 'published',
          publishAt,
          expireAt,
          publishedAt: publishAt,
          archivedAt: null,
          revision: { increment: 1 },
          ...(item.kind === 'policy'
            ? {
                legalReviewConfirmedAt: now,
                legalReviewConfirmedByUserId: actor.userId,
              }
            : {}),
        },
      });
      await this.audit(
        tx, actor, scheduled ? 'version_scheduled' : 'version_published',
        id, versionId, reason,
        { version: version.version, publishAt: publishAt.toISOString() },
      );
    });
    return this.getAdmin(id);
  }

  async archiveVersion(actor: AuthPrincipal, id: string, versionId: string, input: unknown) {
    const dto = assertObject(input ?? {});
    rejectUnknown(dto, ['reason']);
    const reason = typeof dto.reason === 'string' ? plainText(dto.reason, 500) : '';
    if (reason.length < 3) throw bad('REASON_REQUIRED', 'سبب الأرشفة مطلوب', 'Archive reason is required');
    await this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `content:item:${id}`);
      const item = await tx.contentItem.findUnique({ where: { id } });
      if (!item) throw notFound();
      if (item.kind === 'policy' && actor.adminRole !== 'owner') {
        throw forbidden('POLICY_OWNER_ONLY', 'أرشفة السياسات للمالك وحده', 'Only the owner can archive policies');
      }
      const version = await tx.contentVersion.findFirst({ where: { id: versionId, itemId: id } });
      if (!version) throw notFound();
      if (version.status === 'archived') {
        throw conflict('VERSION_ALREADY_ARCHIVED', 'الإصدار مؤرشف أصلاً', 'Version is already archived');
      }
      await tx.contentVersion.update({
        where: { id: versionId },
        data: { status: 'archived', archivedAt: new Date(), revision: { increment: 1 } },
      });
      await this.audit(tx, actor, 'version_archived', id, versionId, reason, { version: version.version });
    });
    return this.getAdmin(id);
  }

  /** تراجع: نسخ إصدار سابق إلى إصدار جديد منشور، بلا مسّ التاريخ. */
  async rollback(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = assertObject(input);
    rejectUnknown(dto, ['toVersion', 'reason', 'legalReviewConfirmed', 'publishAt']);
    const toVersion = intField(dto.toVersion, 0, 1, 100000);
    await this.prisma.$transaction(async (tx) => {
      await lockKey(tx, `content:item:${id}`);
      const item = await tx.contentItem.findUnique({ where: { id } });
      if (!item) throw notFound();
      const reason = this.assertPolicyPublish(actor, item.kind, dto);
      if (!reason || reason.length < 3) {
        throw bad('REASON_REQUIRED', 'سبب التراجع مطلوب', 'Rollback reason is required');
      }
      const source = await tx.contentVersion.findUnique({
        where: { itemId_version: { itemId: id, version: toVersion } },
      });
      if (!source) throw notFound();
      const latest = await tx.contentVersion.findFirst({
        where: { itemId: id }, orderBy: { version: 'desc' }, select: { version: true },
      });
      const now = new Date();
      const publishAt = dateField(dto.publishAt) ?? now;
      const scheduled = publishAt.getTime() > now.getTime();
      const version = await tx.contentVersion.create({
        data: {
          id: randomUUID(), itemId: id, version: (latest?.version ?? 0) + 1,
          titleAr: source.titleAr, titleEn: source.titleEn,
          bodyHtmlAr: source.bodyHtmlAr, bodyHtmlEn: source.bodyHtmlEn,
          bodyTextAr: source.bodyTextAr, excerptAr: source.excerptAr,
          seoTitleAr: source.seoTitleAr, seoDescriptionAr: source.seoDescriptionAr,
          linkUrl: source.linkUrl, linkLabelAr: source.linkLabelAr,
          searchText: source.searchText,
          status: scheduled ? 'scheduled' : 'published',
          publishAt, publishedAt: publishAt,
          legalReviewRequired: item.kind === 'policy',
          ...(item.kind === 'policy'
            ? { legalReviewConfirmedAt: now, legalReviewConfirmedByUserId: actor.userId }
            : {}),
          createdByUserId: actor.userId,
        },
      });
      await this.audit(tx, actor, 'version_rollback', id, version.id, reason, {
        fromVersion: toVersion, newVersion: version.version,
      });
    });
    return this.getAdmin(id);
  }

  async listAudit(query: Record<string, string | undefined>) {
    const allowed = ['itemId', 'action', 'limit'];
    for (const key of Object.keys(query)) {
      if (!allowed.includes(key)) throw bad('UNKNOWN_FIELD', `فلتر غير معروف: ${key}`, `Unknown filter: ${key}`);
    }
    const limit = Math.min(Math.max(parseInt(query.limit ?? '100', 10) || 100, 1), 200);
    const rows = await this.prisma.contentAuditLog.findMany({
      where: {
        ...(query.itemId ? { itemId: query.itemId } : {}),
        ...(query.action ? { action: query.action } : {}),
      },
      orderBy: { seq: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      itemId: r.itemId,
      versionId: r.versionId,
      actorUserId: r.actorUserId,
      actorRole: r.actorRole,
      adminRole: r.adminRole,
      action: r.action,
      reason: r.reason,
      metadata: r.metadata,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
