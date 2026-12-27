import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { normalizeText } from '../catalog/catalog.search';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { cleanQuestionText } from '../product-questions/question-text';
import { lockSavedSearchMatch } from './saved-search-alerts';

/**
 * الدفعة 67: بحوث عميل مسجل المحفوظة بعزل حساب صارم.
 * فلاتر آمنة محدودة مرآة الكتالوج القائم فقط، حدود تشغيلية
 * معلنة ليست تجارية: 20 بحثاً للعميل واسم 1–60 ونص حتى 100.
 * إنشاء البحث لا يفحص منتجات قائمة فلا تنبيه بأثر رجعي؛
 * التنبيه عند أول نشر فعلي مطابق وحده (saved-search-alerts).
 * كل كتابة تحت قفل المطابقة الاستشاري نفسه فتتسلسل مع النشر،
 * وتدقيق موحد بمصدر saved_search عند الأثر الفعلي وحده وبلا
 * نص بحث في التدقيق. بحث عميل آخر 404 كغير الموجود.
 */
export const MAX_SAVED_SEARCHES = 20;
export const SAVED_SEARCH_NAME_MAX = 60;
export const SAVED_SEARCH_QUERY_MAX = 100;

function bad(code: string, ar: string, en: string,
  status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}
function notFound() {
  return bad('SAVED_SEARCH_NOT_FOUND', 'البحث المحفوظ غير موجود',
    'Saved search not found', HttpStatus.NOT_FOUND);
}

const ALLOWED = [
  'name', 'query', 'categoryId', 'governorateCode', 'districtCode',
  'minPriceYer', 'maxPriceYer', 'minRating', 'inStockOnly', 'isActive',
] as const;

interface SearchInput {
  name?: string;
  queryText?: string;
  categoryId?: string | null;
  governorateCode?: string | null;
  districtCode?: string | null;
  minPriceYer?: number | null;
  maxPriceYer?: number | null;
  minRating?: number | null;
  inStockOnly?: boolean;
  isActive?: boolean;
}

type SearchRow = Prisma.CustomerSavedSearchGetPayload<Record<string, never>>;

function present(row: SearchRow) {
  return {
    id: row.id,
    name: row.name,
    query: row.queryText,
    categoryId: row.categoryId,
    categoryNameAr: row.categoryNameAr,
    categoryNameEn: row.categoryNameEn,
    governorateCode: row.governorateCode,
    governorateNameAr: row.governorateNameAr,
    governorateNameEn: row.governorateNameEn,
    districtCode: row.districtCode,
    districtNameAr: row.districtNameAr,
    districtNameEn: row.districtNameEn,
    minPriceYer: row.minPriceYer,
    maxPriceYer: row.maxPriceYer,
    minRating: row.minRating,
    inStockOnly: row.inStockOnly,
    isActive: row.isActive,
    alertCount: row.alertCount,
    lastAlertedAt: row.lastAlertedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class SavedSearchesService {
  constructor(private readonly prisma: PrismaService) {}

  private parse(input: unknown, partial: boolean): SearchInput {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات البحث غير صالحة', 'Invalid body');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!(ALLOWED as readonly string[]).includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const out: SearchInput = {};
    if (dto.name !== undefined || !partial) {
      const cleaned = cleanQuestionText(dto.name, 1, SAVED_SEARCH_NAME_MAX);
      if ('problem' in cleaned) {
        if (cleaned.problem === 'html') {
          throw bad('HTML_NOT_ALLOWED',
            'اسم البحث نص عادي بلا وسوم HTML',
            'Search name must be plain text without HTML');
        }
        if (cleaned.problem === 'contact') {
          throw bad('CONTACT_NOT_ALLOWED',
            'اسم البحث بلا بيانات تواصل (هاتف أو بريد أو رابط)',
            'Search name must not contain contact details');
        }
        throw bad('INVALID_SAVED_SEARCH_NAME',
          `اسم البحث بين 1 و${SAVED_SEARCH_NAME_MAX} حرفاً`,
          `Search name must be 1–${SAVED_SEARCH_NAME_MAX} characters`);
      }
      out.name = cleaned.text;
    }
    if (dto.query !== undefined) {
      if (dto.query === null) {
        out.queryText = '';
      } else {
        const cleaned = cleanQuestionText(
          dto.query, 0, SAVED_SEARCH_QUERY_MAX);
        if ('problem' in cleaned && cleaned.problem !== 'too_short') {
          if (cleaned.problem === 'html') {
            throw bad('HTML_NOT_ALLOWED',
              'نص البحث بلا وسوم HTML',
              'Search text must not contain HTML');
          }
          if (cleaned.problem === 'contact') {
            throw bad('CONTACT_NOT_ALLOWED',
              'نص البحث بلا بيانات تواصل (هاتف أو بريد أو رابط)',
              'Search text must not contain contact details');
          }
          throw bad('INVALID_SAVED_SEARCH_QUERY',
            `نص البحث حتى ${SAVED_SEARCH_QUERY_MAX} حرفاً`,
            `Search text is limited to ${SAVED_SEARCH_QUERY_MAX} characters`);
        }
        out.queryText = 'text' in cleaned ? cleaned.text : '';
      }
    }
    const codeField = (
      key: 'categoryId' | 'governorateCode' | 'districtCode',
    ) => {
      if (dto[key] === undefined) return;
      if (dto[key] === null || dto[key] === '') {
        out[key] = null;
        return;
      }
      const value = typeof dto[key] === 'string'
        ? (dto[key] as string).trim() : '';
      if (!value || value.length > 128
        || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) {
        throw bad('INVALID_SAVED_SEARCH_FILTER',
          'فلتر البحث غير صالح', 'Invalid saved-search filter');
      }
      out[key] = value;
    };
    codeField('categoryId');
    codeField('governorateCode');
    codeField('districtCode');
    const priceField = (key: 'minPriceYer' | 'maxPriceYer') => {
      if (dto[key] === undefined) return;
      if (dto[key] === null) {
        out[key] = null;
        return;
      }
      if (typeof dto[key] !== 'number'
        || !Number.isInteger(dto[key])
        || (dto[key] as number) < 0
        || (dto[key] as number) > 1_000_000_000) {
        throw bad('INVALID_SAVED_SEARCH_PRICE',
          'السعر عدد صحيح غير سالب بالريال اليمني',
          'Price must be a non-negative integer in YER');
      }
      out[key] = dto[key] as number;
    };
    priceField('minPriceYer');
    priceField('maxPriceYer');
    if (dto.minRating !== undefined) {
      if (dto.minRating === null) {
        out.minRating = null;
      } else if (typeof dto.minRating !== 'number'
        || !Number.isFinite(dto.minRating)
        || dto.minRating < 1 || dto.minRating > 5) {
        throw bad('INVALID_SAVED_SEARCH_RATING',
          'أقل تقييم بين 1 و5', 'Minimum rating must be between 1 and 5');
      } else {
        out.minRating = Math.round(dto.minRating * 10) / 10;
      }
    }
    for (const key of ['inStockOnly', 'isActive'] as const) {
      if (dto[key] !== undefined) {
        if (typeof dto[key] !== 'boolean') {
          throw bad('INVALID_SAVED_SEARCH_FLAG',
            'قيمة منطقية مطلوبة', 'A boolean value is required');
        }
        out[key] = dto[key] as boolean;
      }
    }
    return out;
  }

  /**
   * حل لقطات تصنيف/منطقة والتحقق من وجودها منشوراً/قائماً؛
   * مديرية بلا محافظة أو من محافظة أخرى مرفوضة صراحة.
   */
  private async resolveFilters(
    tx: Prisma.TransactionClient,
    merged: {
      categoryId: string | null;
      governorateCode: string | null;
      districtCode: string | null;
      minPriceYer: number | null;
      maxPriceYer: number | null;
    },
  ) {
    if (merged.minPriceYer !== null && merged.maxPriceYer !== null
      && merged.minPriceYer > merged.maxPriceYer) {
      throw bad('INVALID_SAVED_SEARCH_PRICE_RANGE',
        'الحد الأدنى للسعر أكبر من الحد الأقصى',
        'Minimum price is greater than maximum price');
    }
    let categoryNameAr: string | null = null;
    let categoryNameEn: string | null = null;
    if (merged.categoryId) {
      const category = await tx.category.findFirst({
        where: {
          OR: [{ id: merged.categoryId }, { slug: merged.categoryId }],
          status: 'published',
        },
        select: { id: true, nameAr: true, nameEn: true },
      });
      if (!category) {
        throw bad('SAVED_SEARCH_CATEGORY_NOT_FOUND',
          'التصنيف غير موجود أو غير منشور',
          'Category not found or not published',
          HttpStatus.NOT_FOUND);
      }
      merged.categoryId = category.id;
      categoryNameAr = category.nameAr;
      categoryNameEn = category.nameEn;
    }
    let governorateNameAr: string | null = null;
    let governorateNameEn: string | null = null;
    let districtNameAr: string | null = null;
    let districtNameEn: string | null = null;
    if (merged.districtCode && !merged.governorateCode) {
      throw bad('SAVED_SEARCH_DISTRICT_NEEDS_GOVERNORATE',
        'اختر المحافظة قبل المديرية',
        'Choose a governorate before a district');
    }
    if (merged.governorateCode) {
      const governorate = await tx.governorate.findUnique({
        where: { code: merged.governorateCode },
        select: { nameAr: true, nameEn: true },
      });
      if (!governorate) {
        throw bad('SAVED_SEARCH_GOVERNORATE_NOT_FOUND',
          'المحافظة غير موجودة', 'Governorate not found',
          HttpStatus.NOT_FOUND);
      }
      governorateNameAr = governorate.nameAr;
      governorateNameEn = governorate.nameEn;
    }
    if (merged.districtCode && merged.governorateCode) {
      const district = await tx.district.findUnique({
        where: {
          governorateCode_code: {
            governorateCode: merged.governorateCode,
            code: merged.districtCode,
          },
        },
        select: { nameAr: true, nameEn: true },
      });
      if (!district) {
        throw bad('SAVED_SEARCH_DISTRICT_NOT_FOUND',
          'المديرية غير موجودة في هذه المحافظة',
          'District not found in this governorate',
          HttpStatus.NOT_FOUND);
      }
      districtNameAr = district.nameAr;
      districtNameEn = district.nameEn;
    }
    return {
      categoryNameAr, categoryNameEn,
      governorateNameAr, governorateNameEn,
      districtNameAr, districtNameEn,
    };
  }

  private async audit(
    tx: Prisma.TransactionClient,
    customerId: string,
    searchId: string | null,
    action: string,
    affectedCount?: number,
  ) {
    await tx.customerSavedSearchAuditLog.create({
      data: {
        id: `ssearch-${randomUUID()}`,
        customerId,
        searchIdSnapshot: searchId,
        action,
        affectedCount: affectedCount ?? null,
      },
    });
  }

  /**
   * الدفعة 101: تفعيل/إيقاف تنبيهات كل بحوث العميل
   * المحفوظة جماعياً. فحص الكود: تفعيل/إيقاف بحث
   * واحد (67) وكتم كل المتاجر (99) قائمان، وتفعيل/
   * إيقاف كل البحوث دفعة واحدة غائب. العميل وحده
   * لبحوثه بجسم صارم {isActive}، وبلوغ الحالة كلها
   * أو لا بحوث عدم تكرار alreadyApplied بلا أثر وبلا
   * تدقيق ثانٍ، وتغيير فعلي يمسّ المخالفين وحدهم
   * (إصدار كل متأثر +1) بتدقيق بعدّاد متأثر وبلا
   * أثر رجعي: إعادة التفعيل لا تنبّه عن منتجات
   * نُشرت أثناء الإيقاف. قفل المطابقة نفسه ثم قفل
   * عميل البحوث يسلسلان مع إنشاء/تعديل/حذف بحث
   * ونشر منتج متزامن فأثر واحد وتدقيق واحد، وفشل
   * منتصف المعاملة rollback للتفعيل وتدقيقه. لا
   * إشعار داخلي به (فعل العميل نفسه) ولا مساس
   * بمطالبات مطابقة سابقة أو عدّادات تنبيه.
   */
  async setAllActive(user: AuthPrincipal, body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid body');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'isActive') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.isActive !== 'boolean') {
      throw bad('INVALID_SAVED_SEARCH_FLAG',
        'isActive قيمة منطقية مطلوبة',
        'isActive must be a boolean');
    }
    const isActive = dto.isActive;
    return this.prisma.$transaction(async (tx) => {
      await lockSavedSearchMatch(tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'saved-searches:' + user.userId}))`;
      const rows = await tx.customerSavedSearch.findMany({
        where: { customerId: user.userId },
        select: { id: true, isActive: true },
      });
      const differing = rows.filter((r) => r.isActive !== isActive);
      if (differing.length === 0) {
        return {
          isActive,
          affectedCount: 0,
          alreadyInStateCount: rows.length,
          totalCount: rows.length,
          alreadyApplied: true,
        };
      }
      await tx.customerSavedSearch.updateMany({
        where: {
          customerId: user.userId,
          id: { in: differing.map((r) => r.id) },
        },
        data: { isActive, version: { increment: 1 } },
      });
      await this.audit(
        tx, user.userId, null,
        isActive
          ? 'saved_searches_activated_all'
          : 'saved_searches_deactivated_all',
        differing.length,
      );
      return {
        isActive,
        affectedCount: differing.length,
        alreadyInStateCount: rows.length - differing.length,
        totalCount: rows.length,
        alreadyApplied: false,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  async list(user: AuthPrincipal) {
    const rows = await this.prisma.customerSavedSearch.findMany({
      where: { customerId: user.userId },
      orderBy: { seq: 'desc' },
    });
    return {
      items: rows.map(present),
      max: MAX_SAVED_SEARCHES,
      limits: {
        nameMaxLength: SAVED_SEARCH_NAME_MAX,
        queryMaxLength: SAVED_SEARCH_QUERY_MAX,
      },
      noteAr:
        'التنبيه داخلي عند أول نشر منتج جديد مطابق وحده، '
        + 'ويحترم كتم فئة «مخزون» والهدوء والملخص في تفضيلاتك؛ '
        + 'لا SMS ولا تنبيه عن منتجات منشورة قبل حفظ البحث.',
      noteEn:
        'In-app alerts fire only when a matching new product is '
        + 'first published, respecting your inventory-category '
        + 'mute, quiet hours and digest; no SMS and no alerts '
        + 'for products published before the search was saved.',
    };
  }

  async create(user: AuthPrincipal, body: unknown) {
    const input = this.parse(body, false);
    return this.prisma.$transaction(async (tx) => {
      await lockSavedSearchMatch(tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'saved-searches:' + user.userId}))`;
      const count = await tx.customerSavedSearch.count({
        where: { customerId: user.userId },
      });
      if (count >= MAX_SAVED_SEARCHES) {
        throw bad('SAVED_SEARCHES_FULL',
          `بحوثك المحفوظة ممتلئة (الحد ${MAX_SAVED_SEARCHES})`,
          `Saved searches are full (max ${MAX_SAVED_SEARCHES})`,
          HttpStatus.CONFLICT);
      }
      const merged = {
        categoryId: input.categoryId ?? null,
        governorateCode: input.governorateCode ?? null,
        districtCode: input.districtCode ?? null,
        minPriceYer: input.minPriceYer ?? null,
        maxPriceYer: input.maxPriceYer ?? null,
      };
      const names = await this.resolveFilters(tx, merged);
      const queryText = input.queryText ?? '';
      const row = await tx.customerSavedSearch.create({
        data: {
          id: `ssearch-${randomUUID()}`,
          customerId: user.userId,
          name: input.name as string,
          queryText,
          normalizedQuery: normalizeText(queryText),
          ...merged,
          ...names,
          minRating: input.minRating ?? null,
          inStockOnly: input.inStockOnly ?? false,
          isActive: input.isActive ?? true,
        },
      });
      await this.audit(tx, user.userId, row.id, 'saved_search_created');
      return present(row);
    }, { maxWait: 30_000, timeout: 30_000 });
  }


  /**
   * الدفعة 147: نسخ العميل بحثه المحفوظ
   * باسم جديد معطَّلاً. فحص الكود: إنشاء/
   * تعديل/تفعيل/إيقاف/حذف بحث وتفعيل الكل
   * وحذف الكل قائمة، ونسخ بحث قائم لفلاتر
   * قريبة غائب فبُني بلا إعادة إدخال.
   * العميل وحده لبحثه (غيره 404، أدوار
   * خاطئة 403، بلا دخول 401) بجسم صارم
   * {name} إلزامي مختلف عن أسماء بحوثه
   * الحالية. النسخة معطَّلة دائماً بنفس
   * النص والفلاتر بعد إعادة حل لقطات
   * التصنيف/المنطقة والتحقق منها، وعدّاد
   * تنبيه صفر وبلا مطالبات مطابقة منقولة
   * فلا تنبيه صامت ولا أثر رجعي؛ تفعيلها
   * خطوة صريحة قائمة. حد 20 بحثاً كما
   * الإنشاء، واسم مكرر وإعادة الإرسال
   * بنفس الاسم 409 بلا نسخة ثانية. قفل
   * المطابقة ثم قفل عميل البحوث يسلسلان
   * التزامن مع النشر فنسخة وتدقيق واحدين،
   * وفشل منتصف المعاملة rollback كامل.
   * تدقيق saved_search_duplicated بمعرّف
   * النسخة وبلا اسم أو نص بحث أو فلاتر،
   * داخل معاملة النسخ نفسها.
   */
  async duplicate(user: AuthPrincipal, id: string, body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw bad('INVALID_BODY', 'بيانات النسخ غير صالحة', 'Invalid body');
    }
    const dto = body as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'name') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const cleaned = cleanQuestionText(dto.name, 1, SAVED_SEARCH_NAME_MAX);
    if ('problem' in cleaned) {
      if (cleaned.problem === 'html') {
        throw bad('HTML_NOT_ALLOWED',
          'اسم البحث نص عادي بلا وسوم HTML',
          'Search name must be plain text without HTML');
      }
      if (cleaned.problem === 'contact') {
        throw bad('CONTACT_NOT_ALLOWED',
          'اسم البحث بلا بيانات تواصل (هاتف أو بريد أو رابط)',
          'Search name must not contain contact details');
      }
      throw bad('INVALID_SAVED_SEARCH_NAME',
        `اسم البحث بين 1 و${SAVED_SEARCH_NAME_MAX} حرفاً`,
        `Search name must be 1–${SAVED_SEARCH_NAME_MAX} characters`);
    }
    const name = cleaned.text;
    return this.prisma.$transaction(async (tx) => {
      await lockSavedSearchMatch(tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'saved-searches:' + user.userId}))`;
      const source = await tx.customerSavedSearch.findFirst({
        where: { id, customerId: user.userId },
      });
      if (!source) throw notFound();
      const rows = await tx.customerSavedSearch.findMany({
        where: { customerId: user.userId },
        select: { name: true },
      });
      if (rows.length >= MAX_SAVED_SEARCHES) {
        throw bad('SAVED_SEARCHES_FULL',
          `بحوثك المحفوظة ممتلئة (الحد ${MAX_SAVED_SEARCHES})`,
          `Saved searches are full (max ${MAX_SAVED_SEARCHES})`,
          HttpStatus.CONFLICT);
      }
      if (rows.some((r) => r.name === name)) {
        throw bad('SAVED_SEARCH_NAME_TAKEN',
          'اسم البحث مستخدم في بحوثك؛ اختر اسماً مختلفاً',
          'Search name already used; choose a different name',
          HttpStatus.CONFLICT);
      }
      const merged = {
        categoryId: source.categoryId,
        governorateCode: source.governorateCode,
        districtCode: source.districtCode,
        minPriceYer: source.minPriceYer,
        maxPriceYer: source.maxPriceYer,
      };
      const names = await this.resolveFilters(tx, merged);
      const row = await tx.customerSavedSearch.create({
        data: {
          id: `ssearch-${randomUUID()}`,
          customerId: user.userId, name,
          queryText: source.queryText,
          normalizedQuery: source.normalizedQuery,
          ...merged, ...names,
          minRating: source.minRating,
          inStockOnly: source.inStockOnly,
          isActive: false, alertCount: 0, lastAlertedAt: null,
        },
      });
      await this.audit(tx, user.userId, row.id, 'saved_search_duplicated');
      return { search: present(row), sourceId: source.id };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  async update(user: AuthPrincipal, id: string, body: unknown) {
    const input = this.parse(body, true);
    if (Object.keys(input).length === 0) {
      throw bad('SAVED_SEARCH_UPDATE_EMPTY',
        'لا تغيير مرسل', 'No change was sent');
    }
    return this.prisma.$transaction(async (tx) => {
      await lockSavedSearchMatch(tx);
      const row = await tx.customerSavedSearch.findFirst({
        where: { id, customerId: user.userId },
      });
      if (!row) throw notFound();
      const merged = {
        categoryId: input.categoryId !== undefined
          ? input.categoryId : row.categoryId,
        governorateCode: input.governorateCode !== undefined
          ? input.governorateCode : row.governorateCode,
        districtCode: input.districtCode !== undefined
          ? input.districtCode : row.districtCode,
        minPriceYer: input.minPriceYer !== undefined
          ? input.minPriceYer : row.minPriceYer,
        maxPriceYer: input.maxPriceYer !== undefined
          ? input.maxPriceYer : row.maxPriceYer,
      };
      // تغيير المحافظة دون مديرية صريحة يسقط مديرية المحافظة
      // القديمة حتى لا تبقى مديرية من محافظة أخرى صامتاً.
      if (input.governorateCode !== undefined
        && input.districtCode === undefined
        && input.governorateCode !== row.governorateCode) {
        merged.districtCode = null;
      }
      const names = await this.resolveFilters(tx, merged);
      const queryText = input.queryText ?? row.queryText;
      const next = {
        name: input.name ?? row.name,
        queryText,
        normalizedQuery: normalizeText(queryText),
        ...merged,
        ...names,
        minRating: input.minRating !== undefined
          ? input.minRating : row.minRating,
        inStockOnly: input.inStockOnly ?? row.inStockOnly,
        isActive: input.isActive ?? row.isActive,
      };
      const changed = (Object.keys(next) as Array<keyof typeof next>)
        .some((key) => next[key] !== row[key as keyof SearchRow]);
      if (!changed) return { ...present(row), alreadyApplied: true };
      const updated = await tx.customerSavedSearch.update({
        where: { id: row.id },
        data: { ...next, version: { increment: 1 } },
      });
      const action = next.isActive !== row.isActive
        && Object.keys(input).length === 1
        ? (next.isActive
            ? 'saved_search_activated' : 'saved_search_deactivated')
        : 'saved_search_updated';
      await this.audit(tx, user.userId, row.id, action);
      return { ...present(updated), alreadyApplied: false };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  /**
   * الدفعة 104: حذف كل بحوث العميل المحفوظة جماعياً.
   * فحص الكود: حذف بحث واحد (67) وتفعيل/إيقاف الكل
   * (101) ومسح المفضلة كلها (92) قائمة، وحذف كل
   * البحوث دفعة واحدة غائب. العميل وحده لبحوثه بجسم
   * صارم فارغ، وفراغ عدم تكرار alreadyApplied بلا
   * أثر وبلا تدقيق ثانٍ، وحذف فعلي يزيل بحوثه
   * ومطالبات مطابقتها (Cascade) بتدقيق
   * saved_searches_deleted_all بعدّاد المحذوف وبلا
   * نص بحث في التدقيق. قفل المطابقة ثم قفل عميل
   * البحوث يسلسلان مع إنشاء/تعديل/حذف ونشر منتج
   * متزامن فأثر واحد وتدقيق واحد، وفشل منتصف
   * المعاملة rollback للحذف وتدقيقه. لا إشعار
   * داخلي به (فعل العميل نفسه) ولا مساس بمفضلة أو
   * قوائم أو سلة أو متابعات.
   */
  async removeAll(user: AuthPrincipal, body: unknown) {
    if (body !== undefined && body !== null) {
      if (typeof body !== 'object' || Array.isArray(body)) {
        throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة', 'Invalid body');
      }
      for (const key of Object.keys(body as Record<string, unknown>)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    return this.prisma.$transaction(async (tx) => {
      await lockSavedSearchMatch(tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'saved-searches:' + user.userId}))`;
      const deletedCount = await tx.customerSavedSearch.count({
        where: { customerId: user.userId },
      });
      if (deletedCount === 0) {
        return { deletedCount: 0, alreadyApplied: true };
      }
      await tx.customerSavedSearch.deleteMany({
        where: { customerId: user.userId },
      });
      await this.audit(
        tx, user.userId, null,
        'saved_searches_deleted_all', deletedCount,
      );
      return { deletedCount, alreadyApplied: false };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  async remove(user: AuthPrincipal, id: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockSavedSearchMatch(tx);
      const row = await tx.customerSavedSearch.findFirst({
        where: { id, customerId: user.userId },
        select: { id: true },
      });
      if (!row) throw notFound();
      await tx.customerSavedSearch.delete({ where: { id: row.id } });
      await this.audit(tx, user.userId, row.id, 'saved_search_deleted');
      return { id: row.id, deleted: true };
    }, { maxWait: 30_000, timeout: 30_000 });
  }
}
