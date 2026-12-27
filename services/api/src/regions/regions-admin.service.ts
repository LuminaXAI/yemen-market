import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { normalizeText } from '../catalog/catalog.search';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 25: إدارة بيانات مناطق مرجعية (محافظات/مديريات/أحياء).
 * لا قائمة جغرافية مخترعة: كل إنشاء/استيراد بمصدر موثق لكل صف،
 * والعينة موسومة isSample منفصلة عن الرسمي (isSample=false لا
 * يُقبل بلا مصدر). تعطيل يمنع الاختيار الجديد ولا يمس القائم،
 * دمج يعيد ربط المراجع الحية ويعطّل المصدر بهدف موثق، نقل
 * يغيّر الأب بتدقيق، حذف ممنوع عند أي استخدام (عناوين/متاجر/
 * طلبات انضمام/رسوم/مناطق توصيل/أحياء/طلبات). لقطات الطلبات
 * أعمدة مستقلة بلا FK فلا تتغير أبداً. كل إجراء بسبب وتدقيق
 * وإصدار تفاؤلي، والتزامن يُسلسل بأقفال صفوف FOR UPDATE.
 */

const bad = (code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) =>
  bilingualError(status, code, ar, en);
const conflict = (code: string, ar: string, en: string) =>
  bad(code, ar, en, HttpStatus.CONFLICT);
const notFound = (ar: string, en: string) =>
  bad('REGION_NOT_FOUND', ar, en, HttpStatus.NOT_FOUND);

type Tx = Prisma.TransactionClient;
const CODE = /^[a-z][a-z0-9-]{1,39}$/;

function asObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
  }
  return input as Record<string, unknown>;
}
function rejectUnknown(dto: Record<string, unknown>, allowed: string[]) {
  for (const key of Object.keys(dto)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function reqText(dto: Record<string, unknown>, key: string, min: number, max: number, code = 'INVALID_TEXT'): string {
  const v = typeof dto[key] === 'string' ? (dto[key] as string).trim() : '';
  if (v.length < min || v.length > max) {
    throw bad(code, `حقل ${key} مطلوب (${min}–${max})`, `${key} is required (${min}-${max})`);
  }
  return v;
}
function optText(dto: Record<string, unknown>, key: string, max: number): string | null | undefined {
  if (dto[key] === undefined) return undefined;
  if (dto[key] === null) return null;
  if (typeof dto[key] !== 'string' || (dto[key] as string).trim().length > max) {
    throw bad('INVALID_TEXT', `حقل ${key} غير صالح`, `Invalid ${key}`);
  }
  return (dto[key] as string).trim() || null;
}
function optBool(dto: Record<string, unknown>, key: string): boolean | undefined {
  if (dto[key] === undefined) return undefined;
  if (typeof dto[key] !== 'boolean') throw bad('INVALID_BOOLEAN', `حقل ${key} يجب أن يكون صحيحاً أو خطأ`, `${key} must be a boolean`);
  return dto[key] as boolean;
}
function optInt(dto: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  if (dto[key] === undefined) return undefined;
  const v = dto[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw bad('INVALID_NUMBER', `حقل ${key} غير صالح`, `Invalid ${key}`);
  }
  return v;
}
const reasonOf = (dto: Record<string, unknown>) =>
  reqText(dto, 'reason', 3, 1000, 'REASON_REQUIRED');
function codeOf(dto: Record<string, unknown>, key = 'code'): string {
  const v = reqText(dto, key, 2, 40, 'INVALID_CODE');
  if (!CODE.test(v)) throw bad('INVALID_CODE', 'الكود حروف إنجليزية صغيرة وأرقام وشرطات', 'Code must be lowercase letters, digits and dashes');
  return v;
}
/** مصدر موثق إلزامي لأي صف غير عيّنة؛ العيّنة مصدرها sample صريح. */
function sourceOf(dto: Record<string, unknown>, isSample: boolean) {
  const sourceName = optText(dto, 'sourceName', 200);
  const sourceRef = optText(dto, 'sourceRef', 500);
  if (!isSample && (!sourceName || !sourceRef)) {
    throw bad('SOURCE_REQUIRED',
      'بيانات غير عيّنة تحتاج مصدراً موثقاً (sourceName وsourceRef)؛ لا بيانات جغرافية بلا مصدر',
      'Non-sample data requires a documented source (sourceName and sourceRef)');
  }
  return {
    sourceName: sourceName ?? (isSample ? 'sample-admin' : null),
    sourceRef: sourceRef ?? null,
  };
}
const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

/** هروب حقن الصيغ في CSV: خلية تبدأ بـ = + - @ تُسبق بفاصلة علوية. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[\t\r]/.test(s) || /^\s*[=+\-@|%]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** محلل CSV بسيط صارم: اقتباس مزدوج وفواصل وأسطر داخل اقتباس. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let cell = ''; let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      if (cell.length > 0) throw new Error('quote_mid_cell');
      quoted = true;
    } else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (quoted) throw new Error('unterminated_quote');
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export const IMPORT_HEADER = [
  'level', 'governorate_code', 'district_code', 'code',
  'name_ar', 'name_en', 'is_sample', 'source_name', 'source_ref',
] as const;

interface ImportRow {
  line: number; level: 'governorate' | 'district' | 'neighborhood';
  governorateCode: string; districtCode: string; code: string;
  nameAr: string; nameEn: string; isSample: boolean;
  sourceName: string; sourceRef: string;
}

@Injectable()
export class RegionsAdminService {
  constructor(private readonly prisma: PrismaService) {}

  private async audit(tx: Tx, actor: AuthPrincipal, entityType: string,
    entityKey: string, action: string, reason: string,
    before?: unknown, after?: unknown) {
    await tx.regionAuditLog.create({
      data: {
        id: randomUUID(), entityType, entityKey, action,
        actorUserId: actor.userId, actorRole: actor.role, reason,
        beforeJson: json(before), afterJson: json(after),
      },
    });
  }

  // ---------- قراءة إدارة + استخدام ----------
  async overview(query: Record<string, string | undefined>) {
    const q = query.q ? normalizeText(query.q).slice(0, 100) : '';
    const [governorates, districts, neighborhoods] = await Promise.all([
      this.prisma.governorate.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.prisma.district.findMany({
        orderBy: [{ governorate: { sortOrder: 'asc' } }, { sortOrder: 'asc' }],
      }),
      this.prisma.neighborhood.findMany({
        orderBy: [{ governorateCode: 'asc' }, { districtCode: 'asc' }, { sortOrder: 'asc' }, { seq: 'asc' }],
        take: 2000,
      }),
    ]);
    const match = (nameAr: string, nameEn: string, code: string) => !q
      || normalizeText(nameAr).includes(q)
      || normalizeText(nameEn).includes(q) || code.includes(q);
    const usage = await this.usageCounts();
    return {
      governorates: governorates.filter((g) => match(g.nameAr, g.nameEn, g.code))
        .map((g) => ({ ...g, usage: usage.governorates[g.code] ?? 0 })),
      districts: districts.filter((d) => match(d.nameAr, d.nameEn, d.code))
        .map((d) => ({ ...d, usage: usage.districts[`${d.governorateCode}/${d.code}`] ?? 0 })),
      neighborhoods: neighborhoods.filter((n) => match(n.nameAr, n.nameEn, n.code))
        .map((n) => ({ ...n, usage: usage.neighborhoods[n.id] ?? 0 })),
      summary: {
        governorates: governorates.length,
        districts: districts.length,
        sampleDistricts: districts.filter((d) => d.isSample).length,
        officialDistricts: districts.filter((d) => !d.isSample).length,
        neighborhoods: neighborhoods.length,
        sampleNeighborhoods: neighborhoods.filter((n) => n.isSample).length,
        officialNeighborhoods: neighborhoods.filter((n) => !n.isSample).length,
        noteAr: 'العيّنة موسومة ولا تُحتسب بيانات رسمية؛ الرسمي يحتاج مصدراً موثقاً لكل صف',
      },
    };
  }

  private async usageCounts() {
    const [addrD, sellD, appD, feeD, zoneD, orderD, addrN, sellN, appN, feeN, govDistricts] =
      await Promise.all([
        this.prisma.customerAddress.groupBy({ by: ['governorateCode', 'districtCode'], _count: { _all: true } }),
        this.prisma.seller.groupBy({ by: ['governorateCode', 'districtCode'], _count: { _all: true } }),
        this.prisma.sellerApplication.groupBy({ by: ['governorateCode', 'districtCode'], _count: { _all: true } }),
        this.prisma.deliveryFeeRule.groupBy({ by: ['governorateCode', 'districtCode'], _count: { _all: true } }),
        this.prisma.deliveryZoneDistrict.groupBy({ by: ['governorateCode', 'districtCode'], _count: { _all: true } }),
        this.prisma.order.groupBy({ by: ['governorateCode', 'districtCode'], _count: { _all: true } }),
        this.prisma.customerAddress.groupBy({ by: ['neighborhoodId'], _count: { _all: true } }),
        this.prisma.seller.groupBy({ by: ['neighborhoodId'], _count: { _all: true } }),
        this.prisma.sellerApplication.groupBy({ by: ['neighborhoodId'], _count: { _all: true } }),
        this.prisma.deliveryFeeRule.groupBy({ by: ['neighborhoodId'], _count: { _all: true } }),
        this.prisma.district.groupBy({ by: ['governorateCode'], _count: { _all: true } }),
      ]);
    const districts: Record<string, number> = {};
    for (const rows of [addrD, sellD, appD, feeD, zoneD, orderD]) {
      for (const r of rows) {
        if (!r.governorateCode || !r.districtCode) continue;
        const k = `${r.governorateCode}/${r.districtCode}`;
        districts[k] = (districts[k] ?? 0) + r._count._all;
      }
    }
    const neighborhoods: Record<string, number> = {};
    for (const rows of [addrN, sellN, appN, feeN]) {
      for (const r of rows) {
        if (!r.neighborhoodId) continue;
        neighborhoods[r.neighborhoodId] = (neighborhoods[r.neighborhoodId] ?? 0) + r._count._all;
      }
    }
    const governorates: Record<string, number> = {};
    for (const r of govDistricts) governorates[r.governorateCode] = r._count._all;
    return { districts, neighborhoods, governorates };
  }

  async auditList(query: Record<string, string | undefined>) {
    const take = Math.min(Math.max(Number(query.pageSize) || 50, 1), 200);
    const rows = await this.prisma.regionAuditLog.findMany({
      where: {
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.action ? { action: query.action } : {}),
      },
      orderBy: { seq: 'desc' }, take,
    });
    return rows;
  }

  // ---------- محافظات ----------
  async createGovernorate(actor: AuthPrincipal, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['code', 'nameAr', 'nameEn', 'sortOrder', 'sourceName', 'sourceRef', 'reason']);
    const code = codeOf(dto);
    const reason = reasonOf(dto);
    const source = sourceOf(dto, false);
    return this.prisma.$transaction(async (tx) => {
      if (await tx.governorate.findUnique({ where: { code } })) {
        throw conflict('REGION_EXISTS', 'محافظة بهذا الكود موجودة', 'Governorate code already exists');
      }
      const sortOrder = optInt(dto, 'sortOrder', 1, 10000)
        ?? ((await tx.governorate.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? 0) + 1;
      if (await tx.governorate.findUnique({ where: { sortOrder } })) {
        throw conflict('SORT_ORDER_TAKEN', 'ترتيب العرض مستخدم', 'Sort order already used');
      }
      const row = await tx.governorate.create({
        data: {
          code, nameAr: reqText(dto, 'nameAr', 2, 100), nameEn: reqText(dto, 'nameEn', 2, 100),
          sortOrder, ...source,
        },
      });
      await this.audit(tx, actor, 'governorate', code, 'created', reason, undefined, row);
      return row;
    });
  }

  async updateGovernorate(actor: AuthPrincipal, code: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['nameAr', 'nameEn', 'sortOrder', 'isActive', 'sourceName', 'sourceRef', 'expectedVersion', 'reason']);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT * FROM "governorates" WHERE "code" = ${code} FOR UPDATE`;
      if (!rows[0]) throw notFound('المحافظة غير موجودة', 'Governorate not found');
      const before = await tx.governorate.findUniqueOrThrow({ where: { code } });
      this.checkVersion(before.version, dto);
      const sortOrder = optInt(dto, 'sortOrder', 1, 10000);
      if (sortOrder !== undefined && sortOrder !== before.sortOrder
        && await tx.governorate.findUnique({ where: { sortOrder } })) {
        throw conflict('SORT_ORDER_TAKEN', 'ترتيب العرض مستخدم', 'Sort order already used');
      }
      const row = await tx.governorate.update({
        where: { code },
        data: {
          ...(optText(dto, 'nameAr', 100) ? { nameAr: optText(dto, 'nameAr', 100)! } : {}),
          ...(optText(dto, 'nameEn', 100) ? { nameEn: optText(dto, 'nameEn', 100)! } : {}),
          ...(sortOrder !== undefined ? { sortOrder } : {}),
          ...(optBool(dto, 'isActive') !== undefined ? { isActive: optBool(dto, 'isActive') } : {}),
          ...(dto.sourceName !== undefined ? { sourceName: optText(dto, 'sourceName', 200) } : {}),
          ...(dto.sourceRef !== undefined ? { sourceRef: optText(dto, 'sourceRef', 500) } : {}),
          version: { increment: 1 },
        },
      });
      const action = optBool(dto, 'isActive') === false && before.isActive ? 'deactivated'
        : optBool(dto, 'isActive') === true && !before.isActive ? 'activated' : 'updated';
      await this.audit(tx, actor, 'governorate', code, action, reason, before, row);
      return row;
    });
  }

  async deleteGovernorate(actor: AuthPrincipal, code: string, body: unknown) {
    const dto = asObject(body); rejectUnknown(dto, ['reason']);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.governorate.findUnique({ where: { code } });
      if (!before) throw notFound('المحافظة غير موجودة', 'Governorate not found');
      const [districts, sellers, zones, rules] = await Promise.all([
        tx.district.count({ where: { governorateCode: code } }),
        tx.seller.count({ where: { governorateCode: code } }),
        tx.deliveryZone.count({ where: { governorateCode: code } }),
        tx.deliveryFeeRule.count({ where: { governorateCode: code } }),
      ]);
      if (districts + sellers + zones + rules > 0) {
        throw conflict('REGION_IN_USE',
          `لا حذف لمحافظة مستخدمة (مديريات ${districts}، متاجر ${sellers}، مناطق توصيل ${zones}، رسوم ${rules})؛ عطّلها بدلاً من ذلك`,
          'Governorate in use cannot be deleted; deactivate instead');
      }
      await tx.governorate.delete({ where: { code } });
      await this.audit(tx, actor, 'governorate', code, 'deleted', reason, before, undefined);
      return { deleted: true, code };
    });
  }

  private checkVersion(current: number, dto: Record<string, unknown>) {
    const expected = optInt(dto, 'expectedVersion', 0, 1000000);
    if (expected !== undefined && expected !== current) {
      throw conflict('VERSION_CONFLICT', 'تغيّرت البيانات منذ قراءتها؛ أعد التحميل', 'Data changed since read; reload');
    }
  }

  // ---------- مديريات ----------
  async createDistrict(actor: AuthPrincipal, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['governorateCode', 'code', 'nameAr', 'nameEn', 'isSample', 'sortOrder', 'sourceName', 'sourceRef', 'reason']);
    const governorateCode = codeOf(dto, 'governorateCode');
    const code = codeOf(dto);
    const isSample = optBool(dto, 'isSample') ?? true;
    const source = sourceOf(dto, isSample);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      const gov = await tx.governorate.findUnique({ where: { code: governorateCode } });
      if (!gov) throw notFound('المحافظة غير موجودة', 'Governorate not found');
      if (await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode, code } },
      })) throw conflict('REGION_EXISTS', 'مديرية بهذا الكود موجودة في المحافظة', 'District code already exists in governorate');
      const sortOrder = optInt(dto, 'sortOrder', 1, 10000)
        ?? ((await tx.district.aggregate({
          where: { governorateCode }, _max: { sortOrder: true },
        }))._max.sortOrder ?? 0) + 1;
      if (await tx.district.findUnique({
        where: { governorateCode_sortOrder: { governorateCode, sortOrder } },
      })) throw conflict('SORT_ORDER_TAKEN', 'ترتيب العرض مستخدم في المحافظة', 'Sort order already used');
      const row = await tx.district.create({
        data: {
          governorateCode, code,
          nameAr: reqText(dto, 'nameAr', 2, 100), nameEn: reqText(dto, 'nameEn', 2, 100),
          isSample, sortOrder, ...source,
        },
      });
      await this.audit(tx, actor, 'district', `${governorateCode}/${code}`, 'created', reason, undefined, row);
      return row;
    });
  }

  async updateDistrict(actor: AuthPrincipal, gov: string, code: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['nameAr', 'nameEn', 'isSample', 'isActive', 'sortOrder', 'sourceName', 'sourceRef', 'expectedVersion', 'reason']);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "code" FROM "districts"
        WHERE "governorate_code" = ${gov} AND "code" = ${code} FOR UPDATE`;
      const before = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode: gov, code } },
      });
      if (!before) throw notFound('المديرية غير موجودة', 'District not found');
      this.checkVersion(before.version, dto);
      const isSample = optBool(dto, 'isSample') ?? before.isSample;
      const sourceName = dto.sourceName !== undefined ? optText(dto, 'sourceName', 200) : before.sourceName;
      const sourceRef = dto.sourceRef !== undefined ? optText(dto, 'sourceRef', 500) : before.sourceRef;
      if (!isSample && (!sourceName || !sourceRef)) {
        throw bad('SOURCE_REQUIRED', 'تحويل مديرية لغير عيّنة يحتاج مصدراً موثقاً كاملاً', 'Marking non-sample requires full documented source');
      }
      if (optBool(dto, 'isActive') === true && before.mergedIntoDistrictCode) {
        throw conflict('REGION_MERGED', 'مديرية مدمجة لا تُفعَّل؛ الهدف هو الساري', 'Merged district cannot be reactivated');
      }
      const sortOrder = optInt(dto, 'sortOrder', 1, 10000);
      if (sortOrder !== undefined && sortOrder !== before.sortOrder
        && await tx.district.findUnique({
          where: { governorateCode_sortOrder: { governorateCode: gov, sortOrder } },
        })) throw conflict('SORT_ORDER_TAKEN', 'ترتيب العرض مستخدم في المحافظة', 'Sort order already used');
      const row = await tx.district.update({
        where: { governorateCode_code: { governorateCode: gov, code } },
        data: {
          ...(optText(dto, 'nameAr', 100) ? { nameAr: optText(dto, 'nameAr', 100)! } : {}),
          ...(optText(dto, 'nameEn', 100) ? { nameEn: optText(dto, 'nameEn', 100)! } : {}),
          isSample, sourceName, sourceRef,
          ...(optBool(dto, 'isActive') !== undefined ? { isActive: optBool(dto, 'isActive') } : {}),
          ...(sortOrder !== undefined ? { sortOrder } : {}),
          version: { increment: 1 },
        },
      });
      const action = optBool(dto, 'isActive') === false && before.isActive ? 'deactivated'
        : optBool(dto, 'isActive') === true && !before.isActive ? 'activated' : 'updated';
      await this.audit(tx, actor, 'district', `${gov}/${code}`, action, reason, before, row);
      return row;
    });
  }

  /** دمج مديرية في أخرى: مراجع حية تنتقل، المصدر يعطَّل بهدف،
   *  الطلبات ولقطاتها لا تُمس (FK الطلب يبقى للمصدر المعطّل). */
  async mergeDistrict(actor: AuthPrincipal, gov: string, code: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['targetGovernorateCode', 'targetDistrictCode', 'reason']);
    const tGov = codeOf(dto, 'targetGovernorateCode');
    const tCode = codeOf(dto, 'targetDistrictCode');
    const reason = reasonOf(dto);
    if (gov === tGov && code === tCode) {
      throw bad('MERGE_SELF', 'لا دمج لمديرية في نفسها', 'Cannot merge a district into itself');
    }
    return this.prisma.$transaction(async (tx) => {
      // قفل بترتيب ثابت ضد دمجين متزامنين متعاكسين.
      const keys = [`${gov}/${code}`, `${tGov}/${tCode}`].sort();
      for (const k of keys) {
        const [g, c] = k.split('/');
        await tx.$queryRaw`SELECT "code" FROM "districts"
          WHERE "governorate_code" = ${g} AND "code" = ${c} FOR UPDATE`;
      }
      const source = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode: gov, code } },
      });
      const target = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode: tGov, code: tCode } },
      });
      if (!source || !target) throw notFound('مديرية المصدر أو الهدف غير موجودة', 'Source or target district not found');
      if (!target.isActive || target.mergedIntoDistrictCode) {
        throw conflict('MERGE_TARGET_INACTIVE', 'هدف الدمج معطّل أو مدمج', 'Merge target is inactive or merged');
      }
      if (source.mergedIntoDistrictCode) {
        throw conflict('REGION_MERGED', 'المصدر مدمج أصلاً', 'Source already merged');
      }
      const moved = {
        addresses: (await tx.customerAddress.updateMany({
          where: { governorateCode: gov, districtCode: code },
          data: { governorateCode: tGov, districtCode: tCode },
        })).count,
        sellers: (await tx.seller.updateMany({
          where: { governorateCode: gov, districtCode: code },
          data: { governorateCode: tGov, districtCode: tCode },
        })).count,
        applications: (await tx.sellerApplication.updateMany({
          where: { governorateCode: gov, districtCode: code },
          data: { governorateCode: tGov, districtCode: tCode },
        })).count,
        feeRules: (await tx.deliveryFeeRule.updateMany({
          where: { governorateCode: gov, districtCode: code },
          data: { governorateCode: tGov, districtCode: tCode },
        })).count,
        neighborhoods: (await tx.neighborhood.updateMany({
          where: { governorateCode: gov, districtCode: code },
          data: { governorateCode: tGov, districtCode: tCode },
        })).count,
      };
      // ربط منطقة التوصيل: الهدف قد يكون مربوطاً أصلاً (PK) فيُحذف ربط المصدر.
      const zoneLink = await tx.deliveryZoneDistrict.findUnique({
        where: { governorateCode_districtCode: { governorateCode: gov, districtCode: code } },
      });
      if (zoneLink) {
        const targetLink = await tx.deliveryZoneDistrict.findUnique({
          where: { governorateCode_districtCode: { governorateCode: tGov, districtCode: tCode } },
        });
        await tx.deliveryZoneDistrict.delete({
          where: { governorateCode_districtCode: { governorateCode: gov, districtCode: code } },
        });
        if (!targetLink) {
          await tx.deliveryZoneDistrict.create({
            data: { zoneId: zoneLink.zoneId, governorateCode: tGov, districtCode: tCode },
          });
        }
      }
      const row = await tx.district.update({
        where: { governorateCode_code: { governorateCode: gov, code } },
        data: {
          isActive: false, mergedIntoGovernorateCode: tGov,
          mergedIntoDistrictCode: tCode, version: { increment: 1 },
        },
      });
      await this.audit(tx, actor, 'district', `${gov}/${code}`, 'merged', reason,
        source, { ...row, moved, target: `${tGov}/${tCode}` });
      return { source: row, target, moved };
    });
  }

  /** نقل مديرية لمحافظة أخرى: FKs المركبة تنقل المراجع cascade،
   *  ولقطات الطلبات النصية لا تتغير. */
  async moveDistrict(actor: AuthPrincipal, gov: string, code: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['targetGovernorateCode', 'reason']);
    const tGov = codeOf(dto, 'targetGovernorateCode');
    const reason = reasonOf(dto);
    if (tGov === gov) throw bad('MOVE_SAME', 'المديرية في هذه المحافظة أصلاً', 'District already in this governorate');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "code" FROM "districts"
        WHERE "governorate_code" = ${gov} AND "code" = ${code} FOR UPDATE`;
      const before = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode: gov, code } },
      });
      if (!before) throw notFound('المديرية غير موجودة', 'District not found');
      if (before.mergedIntoDistrictCode) {
        throw conflict('REGION_MERGED', 'مديرية مدمجة لا تُنقل', 'Merged district cannot move');
      }
      const targetGov = await tx.governorate.findUnique({ where: { code: tGov } });
      if (!targetGov) throw notFound('محافظة الهدف غير موجودة', 'Target governorate not found');
      if (await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode: tGov, code } },
      })) throw conflict('REGION_EXISTS', 'كود المديرية مستخدم في محافظة الهدف', 'District code used in target governorate');
      const sortOrder = ((await tx.district.aggregate({
        where: { governorateCode: tGov }, _max: { sortOrder: true },
      }))._max.sortOrder ?? 0) + 1;
      // تحديث PK المركب: onUpdate Cascade ينقل العناوين والمتاجر
      // والرسوم والأحياء وFK الطلب؛ لقطات الطلب النصية ثابتة.
      await tx.$executeRaw`UPDATE "districts"
        SET "governorate_code" = ${tGov}, "sort_order" = ${sortOrder},
            "version" = "version" + 1, "updated_at" = NOW()
        WHERE "governorate_code" = ${gov} AND "code" = ${code}`;
      const row = await tx.district.findUniqueOrThrow({
        where: { governorateCode_code: { governorateCode: tGov, code } },
      });
      await this.audit(tx, actor, 'district', `${gov}/${code}`, 'moved', reason,
        before, { ...row, from: gov, to: tGov });
      return row;
    });
  }

  async deleteDistrict(actor: AuthPrincipal, gov: string, code: string, body: unknown) {
    const dto = asObject(body); rejectUnknown(dto, ['reason']);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode: gov, code } },
      });
      if (!before) throw notFound('المديرية غير موجودة', 'District not found');
      const counts = {
        addresses: await tx.customerAddress.count({ where: { governorateCode: gov, districtCode: code } }),
        sellers: await tx.seller.count({ where: { governorateCode: gov, districtCode: code } }),
        applications: await tx.sellerApplication.count({ where: { governorateCode: gov, districtCode: code } }),
        feeRules: await tx.deliveryFeeRule.count({ where: { governorateCode: gov, districtCode: code } }),
        zoneLinks: await tx.deliveryZoneDistrict.count({ where: { governorateCode: gov, districtCode: code } }),
        neighborhoods: await tx.neighborhood.count({ where: { governorateCode: gov, districtCode: code } }),
        orders: await tx.order.count({ where: { governorateCode: gov, districtCode: code } }),
      };
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      if (total > 0) {
        throw conflict('REGION_IN_USE',
          `لا حذف لمديرية مستخدمة ${JSON.stringify(counts)}؛ عطّلها أو ادمجها`,
          'District in use cannot be deleted; deactivate or merge');
      }
      await tx.district.delete({
        where: { governorateCode_code: { governorateCode: gov, code } },
      });
      await this.audit(tx, actor, 'district', `${gov}/${code}`, 'deleted', reason, before, undefined);
      return { deleted: true, governorateCode: gov, code };
    });
  }

  // ---------- أحياء ----------
  async createNeighborhood(actor: AuthPrincipal, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['governorateCode', 'districtCode', 'code', 'nameAr', 'nameEn', 'isSample', 'sortOrder', 'sourceName', 'sourceRef', 'reason']);
    const governorateCode = codeOf(dto, 'governorateCode');
    const districtCode = codeOf(dto, 'districtCode');
    const code = codeOf(dto);
    const isSample = optBool(dto, 'isSample') ?? true;
    const source = sourceOf(dto, isSample);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      const district = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode, code: districtCode } },
      });
      if (!district) throw notFound('المديرية غير موجودة', 'District not found');
      if (await tx.neighborhood.findUnique({
        where: { governorateCode_districtCode_code: { governorateCode, districtCode, code } },
      })) throw conflict('REGION_EXISTS', 'حي بهذا الكود موجود في المديرية', 'Neighborhood code already exists in district');
      const row = await tx.neighborhood.create({
        data: {
          id: `nbh-${randomUUID()}`, governorateCode, districtCode, code,
          nameAr: reqText(dto, 'nameAr', 2, 100), nameEn: reqText(dto, 'nameEn', 2, 100),
          isSample, sortOrder: optInt(dto, 'sortOrder', 0, 10000) ?? 0, ...source,
        },
      });
      await this.audit(tx, actor, 'neighborhood', row.id, 'created', reason, undefined, row);
      return row;
    });
  }

  async updateNeighborhood(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['nameAr', 'nameEn', 'isSample', 'isActive', 'sortOrder', 'sourceName', 'sourceRef', 'expectedVersion', 'reason']);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "neighborhoods" WHERE "id" = ${id} FOR UPDATE`;
      const before = await tx.neighborhood.findUnique({ where: { id } });
      if (!before) throw notFound('الحي غير موجود', 'Neighborhood not found');
      this.checkVersion(before.version, dto);
      const isSample = optBool(dto, 'isSample') ?? before.isSample;
      const sourceName = dto.sourceName !== undefined ? optText(dto, 'sourceName', 200) : before.sourceName;
      const sourceRef = dto.sourceRef !== undefined ? optText(dto, 'sourceRef', 500) : before.sourceRef;
      if (!isSample && (!sourceName || !sourceRef)) {
        throw bad('SOURCE_REQUIRED', 'تحويل حي لغير عيّنة يحتاج مصدراً موثقاً كاملاً', 'Marking non-sample requires full documented source');
      }
      if (optBool(dto, 'isActive') === true && before.mergedIntoId) {
        throw conflict('REGION_MERGED', 'حي مدمج لا يُفعَّل', 'Merged neighborhood cannot be reactivated');
      }
      const row = await tx.neighborhood.update({
        where: { id },
        data: {
          ...(optText(dto, 'nameAr', 100) ? { nameAr: optText(dto, 'nameAr', 100)! } : {}),
          ...(optText(dto, 'nameEn', 100) ? { nameEn: optText(dto, 'nameEn', 100)! } : {}),
          isSample, sourceName, sourceRef,
          ...(optBool(dto, 'isActive') !== undefined ? { isActive: optBool(dto, 'isActive') } : {}),
          ...(optInt(dto, 'sortOrder', 0, 10000) !== undefined
            ? { sortOrder: optInt(dto, 'sortOrder', 0, 10000) } : {}),
          version: { increment: 1 },
        },
      });
      const action = optBool(dto, 'isActive') === false && before.isActive ? 'deactivated'
        : optBool(dto, 'isActive') === true && !before.isActive ? 'activated' : 'updated';
      await this.audit(tx, actor, 'neighborhood', id, action, reason, before, row);
      return row;
    });
  }

  async mergeNeighborhood(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['targetNeighborhoodId', 'reason']);
    const targetId = reqText(dto, 'targetNeighborhoodId', 3, 100);
    const reason = reasonOf(dto);
    if (targetId === id) throw bad('MERGE_SELF', 'لا دمج لحي في نفسه', 'Cannot merge into itself');
    return this.prisma.$transaction(async (tx) => {
      for (const k of [id, targetId].sort()) {
        await tx.$queryRaw`SELECT "id" FROM "neighborhoods" WHERE "id" = ${k} FOR UPDATE`;
      }
      const source = await tx.neighborhood.findUnique({ where: { id } });
      const target = await tx.neighborhood.findUnique({ where: { id: targetId } });
      if (!source || !target) throw notFound('حي المصدر أو الهدف غير موجود', 'Source or target neighborhood not found');
      if (!target.isActive || target.mergedIntoId) {
        throw conflict('MERGE_TARGET_INACTIVE', 'هدف الدمج معطّل أو مدمج', 'Merge target inactive or merged');
      }
      if (source.mergedIntoId) throw conflict('REGION_MERGED', 'المصدر مدمج أصلاً', 'Source already merged');
      const moved = {
        addresses: (await tx.customerAddress.updateMany({
          where: { neighborhoodId: id }, data: { neighborhoodId: targetId },
        })).count,
        sellers: (await tx.seller.updateMany({
          where: { neighborhoodId: id }, data: { neighborhoodId: targetId },
        })).count,
        applications: (await tx.sellerApplication.updateMany({
          where: { neighborhoodId: id }, data: { neighborhoodId: targetId },
        })).count,
        feeRules: (await tx.deliveryFeeRule.updateMany({
          where: { neighborhoodId: id }, data: { neighborhoodId: targetId },
        })).count,
      };
      const row = await tx.neighborhood.update({
        where: { id },
        data: { isActive: false, mergedIntoId: targetId, version: { increment: 1 } },
      });
      await this.audit(tx, actor, 'neighborhood', id, 'merged', reason,
        source, { ...row, moved, target: targetId });
      return { source: row, target, moved };
    });
  }

  async moveNeighborhood(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['targetGovernorateCode', 'targetDistrictCode', 'reason']);
    const tGov = codeOf(dto, 'targetGovernorateCode');
    const tDist = codeOf(dto, 'targetDistrictCode');
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "neighborhoods" WHERE "id" = ${id} FOR UPDATE`;
      const before = await tx.neighborhood.findUnique({ where: { id } });
      if (!before) throw notFound('الحي غير موجود', 'Neighborhood not found');
      if (before.mergedIntoId) throw conflict('REGION_MERGED', 'حي مدمج لا يُنقل', 'Merged neighborhood cannot move');
      if (before.governorateCode === tGov && before.districtCode === tDist) {
        throw bad('MOVE_SAME', 'الحي في هذه المديرية أصلاً', 'Neighborhood already there');
      }
      const district = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode: tGov, code: tDist } },
      });
      if (!district) throw notFound('مديرية الهدف غير موجودة', 'Target district not found');
      if (await tx.neighborhood.findUnique({
        where: {
          governorateCode_districtCode_code: {
            governorateCode: tGov, districtCode: tDist, code: before.code,
          },
        },
      })) throw conflict('REGION_EXISTS', 'كود الحي مستخدم في مديرية الهدف', 'Neighborhood code used in target district');
      const row = await tx.neighborhood.update({
        where: { id },
        data: { governorateCode: tGov, districtCode: tDist, version: { increment: 1 } },
      });
      // عناوين/متاجر مرتبطة بالحي تنتقل معه لتبقى متسقة مع أبيه.
      await tx.customerAddress.updateMany({
        where: { neighborhoodId: id },
        data: { governorateCode: tGov, districtCode: tDist },
      });
      await tx.seller.updateMany({
        where: { neighborhoodId: id },
        data: { governorateCode: tGov, districtCode: tDist },
      });
      await tx.sellerApplication.updateMany({
        where: { neighborhoodId: id },
        data: { governorateCode: tGov, districtCode: tDist },
      });
      await this.audit(tx, actor, 'neighborhood', id, 'moved', reason, before, row);
      return row;
    });
  }

  async deleteNeighborhood(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body); rejectUnknown(dto, ['reason']);
    const reason = reasonOf(dto);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.neighborhood.findUnique({ where: { id } });
      if (!before) throw notFound('الحي غير موجود', 'Neighborhood not found');
      const counts = {
        addresses: await tx.customerAddress.count({ where: { neighborhoodId: id } }),
        sellers: await tx.seller.count({ where: { neighborhoodId: id } }),
        applications: await tx.sellerApplication.count({ where: { neighborhoodId: id } }),
        feeRules: await tx.deliveryFeeRule.count({ where: { neighborhoodId: id } }),
      };
      if (Object.values(counts).some((c) => c > 0)) {
        throw conflict('REGION_IN_USE',
          `لا حذف لحي مستخدم ${JSON.stringify(counts)}؛ عطّله أو ادمجه`,
          'Neighborhood in use cannot be deleted; deactivate or merge');
      }
      await tx.neighborhood.delete({ where: { id } });
      await this.audit(tx, actor, 'neighborhood', id, 'deleted', reason, before, undefined);
      return { deleted: true, id };
    });
  }

  // ---------- استيراد/تصدير CSV ----------
  private parseImport(csv: unknown): { rows: ImportRow[]; errors: { line: number; code: string; messageAr: string }[] } {
    if (typeof csv !== 'string' || csv.length < 10 || csv.length > 512_000) {
      throw bad('INVALID_CSV', 'CSV مطلوب بحد 512KB', 'CSV required, max 512KB');
    }
    let table: string[][];
    try { table = parseCsv(csv); } catch {
      throw bad('INVALID_CSV', 'CSV غير صالح البنية (اقتباس)', 'Malformed CSV quoting');
    }
    if (table.length < 2 || table.length > 1001) {
      throw bad('INVALID_CSV', 'CSV يحتاج ترويسة و1–1000 صف', 'CSV needs header and 1-1000 rows');
    }
    const header = table[0].map((c) => c.trim());
    if (header.join(',') !== IMPORT_HEADER.join(',')) {
      throw bad('INVALID_CSV_HEADER',
        `الترويسة يجب أن تكون: ${IMPORT_HEADER.join(',')}`,
        `Header must be: ${IMPORT_HEADER.join(',')}`);
    }
    const rows: ImportRow[] = [];
    const errors: { line: number; code: string; messageAr: string }[] = [];
    const seen = new Set<string>();
    table.slice(1).forEach((cells, idx) => {
      const line = idx + 2;
      const err = (code: string, messageAr: string) => errors.push({ line, code, messageAr });
      if (cells.length !== IMPORT_HEADER.length) {
        err('COLUMN_COUNT', `عدد أعمدة غير صحيح: ${cells.length}`); return;
      }
      const [level, governorateCode, districtCode, code, nameAr, nameEn, isSampleRaw, sourceName, sourceRef] =
        cells.map((c) => c.trim());
      if (!['governorate', 'district', 'neighborhood'].includes(level)) {
        err('INVALID_LEVEL', 'level يجب أن يكون governorate/district/neighborhood'); return;
      }
      if (!CODE.test(code)) { err('INVALID_CODE', 'code غير صالح'); return; }
      if (level !== 'governorate' && !CODE.test(governorateCode)) {
        err('INVALID_GOVERNORATE', 'governorate_code مطلوب صالح'); return;
      }
      if (level === 'neighborhood' && !CODE.test(districtCode)) {
        err('INVALID_DISTRICT', 'district_code مطلوب صالح للحي'); return;
      }
      if (nameAr.length < 2 || nameAr.length > 100 || nameEn.length < 2 || nameEn.length > 100) {
        err('INVALID_NAME', 'name_ar/name_en مطلوبان 2–100'); return;
      }
      if (!['true', 'false'].includes(isSampleRaw.toLowerCase())) {
        err('INVALID_IS_SAMPLE', 'is_sample يجب أن يكون true/false'); return;
      }
      const isSample = isSampleRaw.toLowerCase() === 'true';
      if (!sourceName || sourceName.length > 200) {
        err('SOURCE_REQUIRED', 'source_name موثق مطلوب لكل صف'); return;
      }
      if (!isSample && (!sourceRef || sourceRef.length > 500)) {
        err('SOURCE_REQUIRED', 'صف غير عيّنة يحتاج source_ref موثقاً'); return;
      }
      if (/^[=+\-@]/.test(nameAr) || /^[=+\-@]/.test(nameEn)) {
        err('FORMULA_INJECTION', 'اسم يبدأ برمز صيغة مرفوض'); return;
      }
      const key = level === 'governorate' ? `g:${code}`
        : level === 'district' ? `d:${governorateCode}/${code}`
        : `n:${governorateCode}/${districtCode}/${code}`;
      if (seen.has(key)) { err('DUPLICATE_ROW', 'صف مكرر داخل الملف'); return; }
      seen.add(key);
      rows.push({
        line, level: level as ImportRow['level'],
        governorateCode: level === 'governorate' ? code : governorateCode,
        districtCode, code, nameAr, nameEn, isSample,
        sourceName, sourceRef,
      });
    });
    return { rows, errors };
  }

  /** معاينة بلا كتابة: أخطاء صفوف وخطة إنشاء/تحديث مقابل القائم. */
  async importPreview(body: unknown) {
    const dto = asObject(body); rejectUnknown(dto, ['csv']);
    const { rows, errors } = this.parseImport(dto.csv);
    const plan = await this.planImport(this.prisma, rows);
    return {
      valid: errors.length === 0 && plan.errors.length === 0,
      rowCount: rows.length + errors.length,
      errors: [...errors, ...plan.errors],
      plan: plan.items,
      noteAr: 'المعاينة لا تكتب شيئاً؛ التنفيذ كل-أو-لا-شيء بمفتاح عدم تكرار',
    };
  }

  private async planImport(
    client: Tx | PrismaService, rows: ImportRow[],
  ) {
    const errors: { line: number; code: string; messageAr: string }[] = [];
    const items: { line: number; level: string; key: string; action: 'create' | 'update' }[] = [];
    const govInFile = new Set(rows.filter((r) => r.level === 'governorate').map((r) => r.code));
    const distInFile = new Set(rows.filter((r) => r.level === 'district')
      .map((r) => `${r.governorateCode}/${r.code}`));
    for (const r of rows) {
      if (r.level === 'governorate') {
        const existing = await client.governorate.findUnique({ where: { code: r.code } });
        items.push({ line: r.line, level: r.level, key: r.code, action: existing ? 'update' : 'create' });
      } else if (r.level === 'district') {
        const gov = govInFile.has(r.governorateCode)
          || await client.governorate.findUnique({ where: { code: r.governorateCode } });
        if (!gov) {
          errors.push({ line: r.line, code: 'GOVERNORATE_NOT_FOUND', messageAr: `محافظة ${r.governorateCode} غير موجودة ولا في الملف` });
          continue;
        }
        const existing = await client.district.findUnique({
          where: { governorateCode_code: { governorateCode: r.governorateCode, code: r.code } },
        });
        items.push({ line: r.line, level: r.level, key: `${r.governorateCode}/${r.code}`, action: existing ? 'update' : 'create' });
      } else {
        const dist = distInFile.has(`${r.governorateCode}/${r.districtCode}`)
          || await client.district.findUnique({
            where: { governorateCode_code: { governorateCode: r.governorateCode, code: r.districtCode } },
          });
        if (!dist) {
          errors.push({ line: r.line, code: 'DISTRICT_NOT_FOUND', messageAr: `مديرية ${r.governorateCode}/${r.districtCode} غير موجودة ولا في الملف` });
          continue;
        }
        const existing = await client.neighborhood.findUnique({
          where: {
            governorateCode_districtCode_code: {
              governorateCode: r.governorateCode, districtCode: r.districtCode, code: r.code,
            },
          },
        });
        items.push({ line: r.line, level: r.level, key: `${r.governorateCode}/${r.districtCode}/${r.code}`, action: existing ? 'update' : 'create' });
      }
    }
    return { errors, items };
  }

  /** تنفيذ كل-أو-لا-شيء: أي خطأ يلغي الكل؛ إعادة بنفس المفتاح
   *  والبصمة تعيد النتيجة، وببصمة مختلفة 409. */
  async importCommit(actor: AuthPrincipal, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['csv', 'idempotencyKey', 'reason']);
    const idempotencyKey = reqText(dto, 'idempotencyKey', 8, 120, 'IDEMPOTENCY_KEY_REQUIRED');
    const reason = reasonOf(dto);
    const { rows, errors } = this.parseImport(dto.csv);
    if (errors.length > 0) {
      throw bad('IMPORT_INVALID',
        `استيراد مرفوض كل-أو-لا-شيء: ${errors.map((e) => `سطر ${e.line} ${e.code}`).join('؛ ')}`,
        'Import rejected all-or-nothing; see preview errors');
    }
    const fingerprint = createHash('sha256').update(dto.csv as string).digest('hex');
    return this.prisma.$transaction(async (tx) => {
      const existingBatch = await tx.regionImportBatch.findUnique({
        where: { idempotencyKey },
      });
      if (existingBatch) {
        if (existingBatch.fingerprint !== fingerprint) {
          throw conflict('IDEMPOTENCY_CONFLICT', 'مفتاح عدم التكرار مستخدم بملف مختلف', 'Idempotency key reused with different file');
        }
        return { ...existingBatch, replayed: true };
      }
      const plan = await this.planImport(tx, rows);
      if (plan.errors.length > 0) {
        throw bad('IMPORT_INVALID',
          `استيراد مرفوض كل-أو-لا-شيء: ${plan.errors.map((e) => `سطر ${e.line} ${e.code}`).join('؛ ')}`,
          'Import rejected all-or-nothing; see preview errors');
      }
      let created = 0; let updated = 0;
      const order = { governorate: 0, district: 1, neighborhood: 2 } as const;
      for (const r of [...rows].sort((a, b) => order[a.level] - order[b.level])) {
        if (r.level === 'governorate') {
          const existing = await tx.governorate.findUnique({ where: { code: r.code } });
          if (existing) {
            await tx.governorate.update({
              where: { code: r.code },
              data: { nameAr: r.nameAr, nameEn: r.nameEn, sourceName: r.sourceName, sourceRef: r.sourceRef || null, version: { increment: 1 } },
            }); updated++;
          } else {
            const sortOrder = ((await tx.governorate.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? 0) + 1;
            await tx.governorate.create({
              data: { code: r.code, nameAr: r.nameAr, nameEn: r.nameEn, sortOrder, sourceName: r.sourceName, sourceRef: r.sourceRef || null },
            }); created++;
          }
        } else if (r.level === 'district') {
          const existing = await tx.district.findUnique({
            where: { governorateCode_code: { governorateCode: r.governorateCode, code: r.code } },
          });
          if (existing) {
            await tx.district.update({
              where: { governorateCode_code: { governorateCode: r.governorateCode, code: r.code } },
              data: {
                nameAr: r.nameAr, nameEn: r.nameEn, isSample: r.isSample,
                sourceName: r.sourceName, sourceRef: r.sourceRef || null,
                version: { increment: 1 },
              },
            }); updated++;
          } else {
            const sortOrder = ((await tx.district.aggregate({
              where: { governorateCode: r.governorateCode }, _max: { sortOrder: true },
            }))._max.sortOrder ?? 0) + 1;
            await tx.district.create({
              data: {
                governorateCode: r.governorateCode, code: r.code,
                nameAr: r.nameAr, nameEn: r.nameEn, isSample: r.isSample,
                sortOrder, sourceName: r.sourceName, sourceRef: r.sourceRef || null,
              },
            }); created++;
          }
        } else {
          const existing = await tx.neighborhood.findUnique({
            where: {
              governorateCode_districtCode_code: {
                governorateCode: r.governorateCode, districtCode: r.districtCode, code: r.code,
              },
            },
          });
          if (existing) {
            await tx.neighborhood.update({
              where: { id: existing.id },
              data: {
                nameAr: r.nameAr, nameEn: r.nameEn, isSample: r.isSample,
                sourceName: r.sourceName, sourceRef: r.sourceRef || null,
                version: { increment: 1 },
              },
            }); updated++;
          } else {
            await tx.neighborhood.create({
              data: {
                id: `nbh-${randomUUID()}`, governorateCode: r.governorateCode,
                districtCode: r.districtCode, code: r.code,
                nameAr: r.nameAr, nameEn: r.nameEn, isSample: r.isSample,
                sourceName: r.sourceName, sourceRef: r.sourceRef || null,
              },
            }); created++;
          }
        }
      }
      const batch = await tx.regionImportBatch.create({
        data: {
          id: `rimp-${randomUUID()}`, idempotencyKey, fingerprint,
          rowCount: rows.length, createdCount: created, updatedCount: updated,
          actorUserId: actor.userId, reason,
        },
      });
      await this.audit(tx, actor, 'import', batch.id, 'imported', reason,
        undefined, { rowCount: rows.length, created, updated, fingerprint });
      return { ...batch, replayed: false };
    });
  }

  /** تصدير آمن بنفس ترويسة الاستيراد مع عمودي حالة/عيّنة واضحين
   *  في القيم؛ حقن الصيغ مهرب. */
  async exportCsv() {
    const [governorates, districts, neighborhoods] = await Promise.all([
      this.prisma.governorate.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.prisma.district.findMany({
        orderBy: [{ governorate: { sortOrder: 'asc' } }, { sortOrder: 'asc' }],
      }),
      this.prisma.neighborhood.findMany({
        orderBy: [{ governorateCode: 'asc' }, { districtCode: 'asc' }, { seq: 'asc' }],
      }),
    ]);
    const lines = [IMPORT_HEADER.join(',')];
    for (const g of governorates) {
      lines.push(['governorate', g.code, '', g.code, g.nameAr, g.nameEn,
        'false', g.sourceName ?? '', g.sourceRef ?? ''].map(csvCell).join(','));
    }
    for (const d of districts) {
      lines.push(['district', d.governorateCode, '', d.code, d.nameAr, d.nameEn,
        String(d.isSample), d.sourceName ?? '', d.sourceRef ?? ''].map(csvCell).join(','));
    }
    for (const n of neighborhoods) {
      lines.push(['neighborhood', n.governorateCode, n.districtCode, n.code,
        n.nameAr, n.nameEn, String(n.isSample), n.sourceName ?? '',
        n.sourceRef ?? ''].map(csvCell).join(','));
    }
    return { csv: `${lines.join('\n')}\n`, rowCount: lines.length - 1 };
  }
}
