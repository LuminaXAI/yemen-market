import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { priorityTier, scopeLabel } from './delivery-fee-resolver';

/**
 * إدارة جدول رسوم التوصيل (الدفعة 15): مناطق/نطاقات مسافة وربط
 * مديريات وقواعد رسم وسياسة تحمّل عند الإرجاع — إدارة فقط، كل
 * إنشاء/تعديل/تفعيل/تعطيل مدقّق بالفاعل والسبب والقيم قبل/بعد.
 * لا رسوم حقيقية مفترضة: isDemo صريح والتجريبي لا يُحتسب إطلاقاً.
 * تعارض قاعدتين نشطتين لنفس النطاق والفترة يمنعه قيد استبعاد في
 * القاعدة ويرجع 409 عربياً/إنجليزياً.
 */

const bad = (code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) =>
  bilingualError(status, code, ar, en);

type Tx = Prisma.TransactionClient;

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

function reqText(dto: Record<string, unknown>, key: string, min: number, max: number, code: string, ar: string, en: string): string {
  const value = typeof dto[key] === 'string' ? (dto[key] as string).trim() : '';
  if (value.length < min || value.length > max) throw bad(code, ar, en);
  return value;
}

function optText(dto: Record<string, unknown>, key: string, max: number): string | null | undefined {
  if (dto[key] === undefined) return undefined;
  if (dto[key] === null) return null;
  if (typeof dto[key] !== 'string' || (dto[key] as string).trim().length > max) {
    throw bad('INVALID_TEXT', `حقل ${key} غير صالح`, `Invalid ${key}`);
  }
  return (dto[key] as string).trim() || null;
}

function optInt(dto: Record<string, unknown>, key: string, min: number, max: number, code: string, ar: string, en: string): number | null | undefined {
  if (dto[key] === undefined) return undefined;
  if (dto[key] === null) return null;
  const value = dto[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw bad(code, ar, en);
  }
  return value;
}

function reqInt(dto: Record<string, unknown>, key: string, min: number, max: number, code: string, ar: string, en: string): number {
  const value = optInt(dto, key, min, max, code, ar, en);
  if (value === undefined || value === null) throw bad(code, ar, en);
  return value;
}

function optBool(dto: Record<string, unknown>, key: string): boolean | undefined {
  if (dto[key] === undefined) return undefined;
  if (typeof dto[key] !== 'boolean') {
    throw bad('INVALID_BOOLEAN', `حقل ${key} يجب أن يكون صحيحاً أو خطأ`, `${key} must be a boolean`);
  }
  return dto[key] as boolean;
}

function optDate(dto: Record<string, unknown>, key: string): Date | null | undefined {
  if (dto[key] === undefined) return undefined;
  if (dto[key] === null) return null;
  const value = typeof dto[key] === 'string' ? new Date(dto[key] as string) : new Date(NaN);
  if (Number.isNaN(value.getTime())) {
    throw bad('INVALID_DATE', `تاريخ ${key} غير صالح (ISO 8601)`, `Invalid ${key} date (ISO 8601)`);
  }
  return value;
}

function reasonOf(dto: Record<string, unknown>): string {
  return reqText(dto, 'reason', 3, 1000, 'REASON_REQUIRED',
    'سبب/ملاحظة التعديل مطلوب للتدقيق', 'A reason/note is required for audit');
}

const BEARERS = ['customer', 'seller', 'platform'] as const;

function isExclusionConflict(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes('delivery_fee_rules_no_active_overlap')
    || text.includes('23P01');
}

@Injectable()
export class DeliveryFeesService {
  constructor(private readonly prisma: PrismaService) {}

  private async audit(tx: Tx, input: {
    entityType: 'zone' | 'rule' | 'return_policy';
    entityId: string;
    action: 'created' | 'updated' | 'activated' | 'deactivated' | 'duplicated';
    actor: AuthPrincipal;
    reason: string;
    before?: unknown;
    after?: unknown;
  }) {
    await tx.deliveryFeeAuditLog.create({
      data: {
        id: randomUUID(),
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        reason: input.reason,
        before: (input.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (input.after ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }

  // ---------- المناطق ----------

  private presentZone(row: Prisma.DeliveryZoneGetPayload<{ include: { districts: true } }>) {
    return {
      id: row.id, code: row.code, nameAr: row.nameAr, nameEn: row.nameEn,
      governorateCode: row.governorateCode,
      minDistanceKm: row.minDistanceM === null ? null : row.minDistanceM / 1000,
      maxDistanceKm: row.maxDistanceM === null ? null : row.maxDistanceM / 1000,
      isActive: row.isActive, isDemo: row.isDemo, note: row.note,
      districts: row.districts.map((d) => ({
        governorateCode: d.governorateCode, districtCode: d.districtCode,
      })),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      distanceNoteAr: 'حدود كم تضبطها الإدارة؛ المسافة الفعلية لا تُحسب من خدمة خرائط خارجية',
    };
  }

  async listPublicZones(governorateCode?: string) {
    const zones = await this.prisma.deliveryZone.findMany({
      where: {
        isActive: true,
        ...(governorateCode ? { governorateCode } : {}),
      },
      orderBy: [{ governorateCode: 'asc' }, { code: 'asc' }],
    });
    return zones.map((z) => ({
      id: z.id,
      code: z.code,
      nameAr: z.nameAr,
      nameEn: z.nameEn,
      governorateCode: z.governorateCode,
      minDistanceKm: z.minDistanceM === null ? null : z.minDistanceM / 1000,
      maxDistanceKm: z.maxDistanceM === null ? null : z.maxDistanceM / 1000,
      isDemo: z.isDemo,
    }));
  }

  async listZones() {
    const rows = await this.prisma.deliveryZone.findMany({
      include: { districts: true },
      orderBy: [{ governorateCode: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((r) => this.presentZone(r));
  }

  private async validateZoneDistricts(
    tx: Tx, governorateCode: string, districts: unknown,
  ): Promise<string[]> {
    if (districts === undefined) return [];
    if (!Array.isArray(districts) || districts.length > 100
      || districts.some((d) => typeof d !== 'string')) {
      throw bad('INVALID_ZONE_DISTRICTS', 'مديريات المنطقة غير صالحة', 'Invalid zone districts');
    }
    const codes = [...new Set(districts as string[])];
    for (const code of codes) {
      const district = await tx.district.findUnique({
        where: { governorateCode_code: { governorateCode, code } },
      });
      if (!district) {
        throw bad('INVALID_DISTRICT',
          `المديرية ${code} لا تتبع المحافظة المختارة`,
          `District ${code} does not belong to the selected governorate`);
      }
    }
    return codes;
  }

  async createZone(actor: AuthPrincipal, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['code', 'nameAr', 'nameEn', 'governorateCode',
      'minDistanceKm', 'maxDistanceKm', 'isActive', 'isDemo', 'note',
      'districtCodes', 'reason']);
    const reason = reasonOf(dto);
    const code = reqText(dto, 'code', 2, 64, 'INVALID_ZONE_CODE', 'كود المنطقة غير صالح', 'Invalid zone code');
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(code)) {
      throw bad('INVALID_ZONE_CODE', 'كود المنطقة أحرف إنجليزية صغيرة وشرطات', 'Zone code must be lowercase letters, digits and dashes');
    }
    const minKm = optInt(dto, 'minDistanceKm', 0, 100000, 'INVALID_DISTANCE', 'حد المسافة الأدنى غير صالح', 'Invalid minimum distance');
    const maxKm = optInt(dto, 'maxDistanceKm', 1, 100000, 'INVALID_DISTANCE', 'حد المسافة الأعلى غير صالح', 'Invalid maximum distance');
    if (minKm != null && maxKm != null && minKm >= maxKm) {
      throw bad('INVALID_DISTANCE_RANGE', 'حد المسافة الأدنى يجب أن يكون أقل من الأعلى', 'Minimum distance must be below maximum');
    }
    const governorateCode = reqText(dto, 'governorateCode', 2, 64, 'INVALID_GOVERNORATE', 'المحافظة مطلوبة', 'Governorate is required');
    const data = {
      id: `zone-${randomUUID()}`,
      code,
      nameAr: reqText(dto, 'nameAr', 2, 120, 'INVALID_ZONE_NAME', 'اسم المنطقة العربي غير صالح', 'Invalid Arabic zone name'),
      nameEn: reqText(dto, 'nameEn', 2, 120, 'INVALID_ZONE_NAME', 'اسم المنطقة الإنجليزي غير صالح', 'Invalid English zone name'),
      governorateCode,
      minDistanceM: minKm == null ? null : minKm * 1000,
      maxDistanceM: maxKm == null ? null : maxKm * 1000,
      isActive: optBool(dto, 'isActive') ?? true,
      isDemo: optBool(dto, 'isDemo') ?? false,
      note: optText(dto, 'note', 1000) ?? null,
      createdByUserId: actor.userId,
      updatedByUserId: actor.userId,
    };
    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        const gov = await tx.governorate.findUnique({ where: { code: governorateCode } });
        if (!gov || !gov.isActive) throw bad('INVALID_GOVERNORATE', 'المحافظة غير موجودة أو معطلة', 'Governorate not found or inactive');
        const districtCodes = await this.validateZoneDistricts(tx, governorateCode, dto.districtCodes);
        const zone = await tx.deliveryZone.create({ data });
        for (const districtCode of districtCodes) {
          await tx.deliveryZoneDistrict.upsert({
            where: { governorateCode_districtCode: { governorateCode, districtCode } },
            create: { zoneId: zone.id, governorateCode, districtCode },
            update: { zoneId: zone.id },
          });
        }
        const full = await tx.deliveryZone.findUniqueOrThrow({
          where: { id: zone.id }, include: { districts: true },
        });
        await this.audit(tx, {
          entityType: 'zone', entityId: zone.id, action: 'created',
          actor, reason, after: this.presentZone(full),
        });
        return full;
      });
      return this.presentZone(saved);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw bad('ZONE_CODE_EXISTS', 'كود المنطقة مستخدم أصلاً', 'Zone code already exists', HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  /**
   * الدفعة 153: نسخ منطقة توصيل معطَّلة بكود
   * واسمين جدد وبلا مديريات. فحص الكود:
   * إنشاء/تعديل منطقة قائمة ونسخها غائب
   * فبُني لتجهيز منطقة قريبة بلا إعادة إدخال
   * نطاق المسافة. جسم صارم {code, nameAr,
   * nameEn, reason} بسبب إلزامي وكود مختلف
   * غير مستخدم واسم عربي مختلف عن المصدر
   * فإعادة الإرسال 409 بلا نسخة ثانية.
   * النسخة معطَّلة دائماً بنفس المحافظة بعد
   * إعادة التحقق من نشاطها ونطاق المسافة
   * والملاحظة ووسم التجريبي، وبلا مديريات
   * منقولة لأن المديرية تنتمي لمنطقة واحدة
   * فقط فلا سرقة ربط صامتة، وتدقيق
   * duplicated بمعرّف المصدر وسبب موثق بلا
   * اسم أو ملاحظة، داخل معاملة النسخ وقفل
   * مناطق يسلسل التزامن.
   */
  async duplicateZone(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['code', 'nameAr', 'nameEn', 'reason']);
    const reason = reasonOf(dto);
    const code = reqText(dto, 'code', 2, 64, 'INVALID_ZONE_CODE', 'كود المنطقة غير صالح', 'Invalid zone code');
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(code)) {
      throw bad('INVALID_ZONE_CODE', 'كود المنطقة أحرف إنجليزية صغيرة وشرطات', 'Zone code must be lowercase letters, digits and dashes');
    }
    const nameAr = reqText(dto, 'nameAr', 2, 120, 'INVALID_ZONE_NAME', 'اسم المنطقة العربي غير صالح', 'Invalid Arabic zone name');
    const nameEn = reqText(dto, 'nameEn', 2, 120, 'INVALID_ZONE_NAME', 'اسم المنطقة الإنجليزي غير صالح', 'Invalid English zone name');
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'delivery-zones'}))`;
      const source = await tx.deliveryZone.findUnique({ where: { id } });
      if (!source) {
        throw bad('ZONE_NOT_FOUND', 'منطقة التوصيل غير موجودة', 'Delivery zone not found', HttpStatus.NOT_FOUND);
      }
      if (nameAr === source.nameAr) {
        throw bad('ZONE_NAME_TAKEN', 'اسم النسخة يجب أن يختلف عن المصدر', 'Copy name must differ from the source', HttpStatus.CONFLICT);
      }
      const taken = await tx.deliveryZone.findUnique({
        where: { code }, select: { id: true },
      });
      if (taken) {
        throw bad('ZONE_CODE_EXISTS', 'كود المنطقة مستخدم أصلاً', 'Zone code already exists', HttpStatus.CONFLICT);
      }
      const gov = await tx.governorate.findUnique({
        where: { code: source.governorateCode },
      });
      if (!gov || !gov.isActive) {
        throw bad('INVALID_GOVERNORATE', 'المحافظة غير موجودة أو معطلة', 'Governorate not found or inactive');
      }
      const zone = await tx.deliveryZone.create({
        data: {
          id: `zone-${randomUUID()}`, code, nameAr, nameEn,
          governorateCode: source.governorateCode,
          minDistanceM: source.minDistanceM,
          maxDistanceM: source.maxDistanceM,
          isActive: false, isDemo: source.isDemo, note: source.note,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
        },
      });
      const full = await tx.deliveryZone.findUniqueOrThrow({
        where: { id: zone.id }, include: { districts: true },
      });
      await this.audit(tx, {
        entityType: 'zone', entityId: zone.id, action: 'duplicated',
        actor, reason,
        after: {
          sourceZoneId: source.id,
          governorateCode: source.governorateCode,
          isDemo: source.isDemo, districtCount: 0,
        },
      });
      return full;
    });
    return { zone: this.presentZone(saved), sourceId: id };
  }

  async updateZone(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['nameAr', 'nameEn', 'minDistanceKm', 'maxDistanceKm',
      'isActive', 'isDemo', 'note', 'districtCodes', 'reason']);
    const reason = reasonOf(dto);
    const saved = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "delivery_zones" WHERE "id" = ${id} FOR UPDATE`;
      if (!rows[0]) {
        throw bad('ZONE_NOT_FOUND', 'منطقة التوصيل غير موجودة', 'Delivery zone not found', HttpStatus.NOT_FOUND);
      }
      const current = await tx.deliveryZone.findUniqueOrThrow({
        where: { id }, include: { districts: true },
      });
      const minKm = dto.minDistanceKm === undefined
        ? (current.minDistanceM === null ? null : current.minDistanceM / 1000)
        : optInt(dto, 'minDistanceKm', 0, 100000, 'INVALID_DISTANCE', 'حد المسافة الأدنى غير صالح', 'Invalid minimum distance');
      const maxKm = dto.maxDistanceKm === undefined
        ? (current.maxDistanceM === null ? null : current.maxDistanceM / 1000)
        : optInt(dto, 'maxDistanceKm', 1, 100000, 'INVALID_DISTANCE', 'حد المسافة الأعلى غير صالح', 'Invalid maximum distance');
      if (minKm != null && maxKm != null && minKm >= maxKm) {
        throw bad('INVALID_DISTANCE_RANGE', 'حد المسافة الأدنى يجب أن يكون أقل من الأعلى', 'Minimum distance must be below maximum');
      }
      const isActive = optBool(dto, 'isActive');
      await tx.deliveryZone.update({
        where: { id },
        data: {
          ...(dto.nameAr !== undefined
            ? { nameAr: reqText(dto, 'nameAr', 2, 120, 'INVALID_ZONE_NAME', 'اسم المنطقة العربي غير صالح', 'Invalid Arabic zone name') } : {}),
          ...(dto.nameEn !== undefined
            ? { nameEn: reqText(dto, 'nameEn', 2, 120, 'INVALID_ZONE_NAME', 'اسم المنطقة الإنجليزي غير صالح', 'Invalid English zone name') } : {}),
          minDistanceM: minKm == null ? null : minKm * 1000,
          maxDistanceM: maxKm == null ? null : maxKm * 1000,
          ...(isActive !== undefined ? { isActive } : {}),
          ...(dto.isDemo !== undefined ? { isDemo: optBool(dto, 'isDemo') } : {}),
          ...('note' in dto ? { note: optText(dto, 'note', 1000) ?? null } : {}),
          updatedByUserId: actor.userId,
          version: { increment: 1 },
        },
      });
      if (dto.districtCodes !== undefined) {
        const districtCodes = await this.validateZoneDistricts(
          tx, current.governorateCode, dto.districtCodes);
        await tx.deliveryZoneDistrict.deleteMany({ where: { zoneId: id } });
        for (const districtCode of districtCodes) {
          await tx.deliveryZoneDistrict.upsert({
            where: {
              governorateCode_districtCode: {
                governorateCode: current.governorateCode, districtCode,
              },
            },
            create: {
              zoneId: id, governorateCode: current.governorateCode, districtCode,
            },
            update: { zoneId: id },
          });
        }
      }
      const full = await tx.deliveryZone.findUniqueOrThrow({
        where: { id }, include: { districts: true },
      });
      const action = isActive === undefined || isActive === current.isActive
        ? 'updated' : isActive ? 'activated' : 'deactivated';
      await this.audit(tx, {
        entityType: 'zone', entityId: id, action, actor, reason,
        before: this.presentZone(current), after: this.presentZone(full),
      });
      return full;
    });
    return this.presentZone(saved);
  }

  // ---------- قواعد الرسم ----------

  private presentRule(row: Prisma.DeliveryFeeRuleGetPayload<Record<string, never>>) {
    const scope = scopeLabel({
      seller_id: row.sellerId, category_id: row.categoryId,
      district_code: row.districtCode, neighborhood_id: row.neighborhoodId, zone_id: row.zoneId,
      governorate_code: row.governorateCode,
    } as never);
    return {
      id: row.id,
      governorateCode: row.governorateCode,
      districtCode: row.districtCode,
      neighborhoodId: row.neighborhoodId,
      zoneId: row.zoneId,
      sellerId: row.sellerId,
      categoryId: row.categoryId,
      scope,
      priorityTier: priorityTier({
        seller_id: row.sellerId, category_id: row.categoryId,
        district_code: row.districtCode, neighborhood_id: row.neighborhoodId, zone_id: row.zoneId,
        governorate_code: row.governorateCode,
      }),
      feeYer: row.feeYer,
      freeThresholdYer: row.freeThresholdYer,
      currency: 'YER' as const,
      isActive: row.isActive,
      isDemo: row.isDemo,
      effectiveFrom: row.effectiveFrom.toISOString(),
      effectiveUntil: row.effectiveUntil?.toISOString() ?? null,
      note: row.note,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listRules(query: Record<string, string | undefined>) {
    const where: Prisma.DeliveryFeeRuleWhereInput = {};
    if (query.governorate) where.governorateCode = query.governorate;
    if (query.active === 'true') where.isActive = true;
    if (query.active === 'false') where.isActive = false;
    if (query.demo === 'true') where.isDemo = true;
    if (query.demo === 'false') where.isDemo = false;
    const rows = await this.prisma.deliveryFeeRule.findMany({
      where, orderBy: [{ governorateCode: 'asc' }, { seq: 'asc' }],
    });
    return rows.map((r) => this.presentRule(r));
  }

  private async validateRuleRefs(tx: Tx, scope: {
    governorateCode: string | null; districtCode: string | null;
    neighborhoodId: string | null;
    zoneId: string | null; sellerId: string | null; categoryId: string | null;
  }) {
    if (scope.neighborhoodId && (!scope.governorateCode || !scope.districtCode)) {
      throw bad('NEIGHBORHOOD_REQUIRES_DISTRICT',
        'قاعدة حي تحتاج محافظة ومديرية', 'A neighborhood rule requires governorate and district');
    }
    if (scope.districtCode && !scope.governorateCode) {
      throw bad('DISTRICT_REQUIRES_GOVERNORATE',
        'قاعدة مديرية تحتاج محافظة', 'A district rule requires a governorate');
    }
    if (scope.governorateCode) {
      const gov = await tx.governorate.findUnique({ where: { code: scope.governorateCode } });
      if (!gov || !gov.isActive) throw bad('INVALID_GOVERNORATE', 'المحافظة غير موجودة أو معطلة', 'Governorate not found or inactive');
    }
    if (scope.governorateCode && scope.districtCode) {
      const district = await tx.district.findUnique({
        where: {
          governorateCode_code: {
            governorateCode: scope.governorateCode, code: scope.districtCode,
          },
        },
      });
      if (!district || !district.isActive) {
        throw bad('INVALID_DISTRICT', 'المديرية لا تتبع المحافظة المختارة أو معطلة',
          'District does not belong to the selected governorate or is inactive');
      }
    }
    if (scope.neighborhoodId) {
      const nbh = await tx.neighborhood.findUnique({ where: { id: scope.neighborhoodId } });
      if (!nbh || !nbh.isActive
        || nbh.governorateCode !== scope.governorateCode
        || nbh.districtCode !== scope.districtCode) {
        throw bad('INVALID_NEIGHBORHOOD',
          'الحي غير موجود أو معطل أو لا يتبع المديرية المختارة',
          'Neighborhood not found, inactive, or outside the selected district');
      }
    }
    if (scope.zoneId) {
      const zone = await tx.deliveryZone.findUnique({ where: { id: scope.zoneId } });
      if (!zone) throw bad('ZONE_NOT_FOUND', 'منطقة التوصيل غير موجودة', 'Delivery zone not found');
      if (scope.governorateCode && zone.governorateCode !== scope.governorateCode) {
        throw bad('ZONE_GOVERNORATE_MISMATCH',
          'المنطقة لا تتبع محافظة القاعدة', 'Zone does not belong to the rule governorate');
      }
    }
    if (scope.sellerId) {
      const seller = await tx.seller.findUnique({ where: { id: scope.sellerId } });
      if (!seller) throw bad('SELLER_NOT_FOUND', 'البائع غير موجود', 'Seller not found');
    }
    if (scope.categoryId) {
      const category = await tx.category.findUnique({ where: { id: scope.categoryId } });
      if (!category) throw bad('CATEGORY_NOT_FOUND', 'الفئة غير موجودة', 'Category not found');
    }
  }

  async createRule(actor: AuthPrincipal, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['governorateCode', 'districtCode', 'neighborhoodId', 'zoneId',
      'sellerId', 'categoryId', 'feeYer', 'freeThresholdYer', 'isActive',
      'isDemo', 'effectiveFrom', 'effectiveUntil', 'note', 'reason']);
    const reason = reasonOf(dto);
    const effectiveFrom = optDate(dto, 'effectiveFrom') ?? new Date();
    const effectiveUntil = optDate(dto, 'effectiveUntil') ?? null;
    if (effectiveUntil && effectiveUntil <= effectiveFrom) {
      throw bad('INVALID_EFFECTIVE_PERIOD',
        'نهاية السريان يجب أن تكون بعد بدايته',
        'Effective until must be after effective from');
    }
    const scope = {
      governorateCode: optText(dto, 'governorateCode', 64) ?? null,
      districtCode: optText(dto, 'districtCode', 64) ?? null,
      neighborhoodId: optText(dto, 'neighborhoodId', 128) ?? null,
      zoneId: optText(dto, 'zoneId', 128) ?? null,
      sellerId: optText(dto, 'sellerId', 128) ?? null,
      categoryId: optText(dto, 'categoryId', 128) ?? null,
    };
    const data = {
      id: `dfr-${randomUUID()}`,
      ...scope,
      feeYer: reqInt(dto, 'feeYer', 0, 100000000, 'INVALID_FEE',
        'رسم التوصيل عدد صحيح غير سالب بالريال', 'Delivery fee must be a non-negative integer YER'),
      freeThresholdYer: optInt(dto, 'freeThresholdYer', 1, 1000000000,
        'INVALID_FREE_THRESHOLD',
        'حد التوصيل المجاني موجب أو فارغ لتعطيله',
        'Free-delivery threshold must be positive or null to disable') ?? null,
      isActive: optBool(dto, 'isActive') ?? true,
      isDemo: optBool(dto, 'isDemo') ?? false,
      effectiveFrom,
      effectiveUntil,
      note: optText(dto, 'note', 1000) ?? null,
      createdByUserId: actor.userId,
      updatedByUserId: actor.userId,
    };
    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        await this.validateRuleRefs(tx, scope);
        const rule = await tx.deliveryFeeRule.create({ data });
        await this.audit(tx, {
          entityType: 'rule', entityId: rule.id, action: 'created',
          actor, reason, after: this.presentRule(rule),
        });
        return rule;
      });
      return this.presentRule(saved);
    } catch (error) {
      if (isExclusionConflict(error)) {
        throw bad('DELIVERY_FEE_RULE_OVERLAP',
          'توجد قاعدة نشطة متداخلة لنفس النطاق والفترة؛ عطّلها أو غيّر مدة السريان',
          'An active rule already overlaps this scope and period; deactivate it or change the period',
          HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  /**
   * الدفعة 150: نسخ قاعدة رسم توصيل معطَّلة.
   * فحص الكود: إنشاء/تعديل/تفعيل/تعطيل قاعدة
   * قائمة ونسخها غائب فبُني لتجهيز قاعدة
   * مديرية/منطقة قريبة بلا إعادة إدخال النطاق.
   * جسم صارم {reason, effectiveFrom?,
   * effectiveUntil?} بسبب إلزامي ومدة بديلة
   * اختيارية (الافتراض مدة المصدر نفسها).
   * النسخة معطَّلة دائماً بنفس النطاق والرسم
   * وحد المجاني ووسم التجريبي والملاحظة بعد
   * إعادة التحقق من مراجع النطاق، فلا رقم
   * جديد مخترع ولا تفعيل صامت ولا احتساب
   * إطلاق؛ تعديلها وتفعيلها خطوتان صريحتان
   * قائمتان وبقرار شهاب للأرقام الحقيقية.
   * نسخة معطَّلة مطابقة موجودة وإعادة
   * الإرسال 409 بلا نسخة ثانية، وقفل جدول
   * الرسوم يسلسل التزامن، وتدقيق duplicated
   * بمعرّف المصدر وقيم النسخة كما تدقيق
   * الإنشاء، داخل معاملة النسخ نفسها.
   */
  async duplicateRule(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['reason', 'effectiveFrom', 'effectiveUntil']);
    const reason = reasonOf(dto);
    const fromInput = optDate(dto, 'effectiveFrom');
    const untilInput = optDate(dto, 'effectiveUntil');
    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'delivery-fee-rules'}))`;
        const source = await tx.deliveryFeeRule.findUnique({ where: { id } });
        if (!source) {
          throw bad('DELIVERY_FEE_RULE_NOT_FOUND', 'قاعدة رسم التوصيل غير موجودة',
            'Delivery fee rule not found', HttpStatus.NOT_FOUND);
        }
        const effectiveFrom = fromInput ?? source.effectiveFrom;
        const effectiveUntil = dto.effectiveUntil === undefined
          ? source.effectiveUntil : untilInput ?? null;
        if (effectiveUntil && effectiveUntil <= effectiveFrom) {
          throw bad('INVALID_EFFECTIVE_PERIOD',
            'نهاية السريان يجب أن تكون بعد بدايته',
            'Effective until must be after effective from');
        }
        const scope = {
          governorateCode: source.governorateCode,
          districtCode: source.districtCode,
          neighborhoodId: source.neighborhoodId,
          zoneId: source.zoneId,
          sellerId: source.sellerId,
          categoryId: source.categoryId,
        };
        await this.validateRuleRefs(tx, scope);
        const identical = await tx.deliveryFeeRule.findFirst({
          where: {
            id: { not: source.id }, isActive: false, ...scope,
            feeYer: source.feeYer,
            freeThresholdYer: source.freeThresholdYer,
            isDemo: source.isDemo, note: source.note,
            effectiveFrom, effectiveUntil,
          },
          select: { id: true },
        });
        if (identical) {
          throw bad('DELIVERY_FEE_RULE_DUPLICATE_EXISTS',
            'توجد نسخة معطَّلة مطابقة لهذه القاعدة والمدة؛ عدّلها أو غيّر المدة',
            'An identical disabled copy of this rule and period already exists; edit it or change the period',
            HttpStatus.CONFLICT);
        }
        const rule = await tx.deliveryFeeRule.create({
          data: {
            id: `dfr-${randomUUID()}`, ...scope,
            feeYer: source.feeYer,
            freeThresholdYer: source.freeThresholdYer,
            currency: source.currency,
            isActive: false, isDemo: source.isDemo,
            effectiveFrom, effectiveUntil, note: source.note,
            createdByUserId: actor.userId,
            updatedByUserId: actor.userId,
          },
        });
        await this.audit(tx, {
          entityType: 'rule', entityId: rule.id, action: 'duplicated',
          actor, reason,
          before: { sourceRuleId: source.id },
          after: this.presentRule(rule),
        });
        return rule;
      });
      return { rule: this.presentRule(saved), sourceId: id };
    } catch (error) {
      if (isExclusionConflict(error)) {
        throw bad('DELIVERY_FEE_RULE_OVERLAP',
          'توجد قاعدة نشطة متداخلة لنفس النطاق والفترة؛ عطّلها أو غيّر مدة السريان',
          'An active rule already overlaps this scope and period; deactivate it or change the period',
          HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  async updateRule(actor: AuthPrincipal, id: string, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['governorateCode', 'districtCode', 'neighborhoodId', 'zoneId',
      'sellerId', 'categoryId', 'feeYer', 'freeThresholdYer', 'isActive',
      'isDemo', 'effectiveFrom', 'effectiveUntil', 'note', 'reason']);
    const reason = reasonOf(dto);
    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "delivery_fee_rules" WHERE "id" = ${id} FOR UPDATE`;
        if (!rows[0]) {
          throw bad('DELIVERY_FEE_RULE_NOT_FOUND', 'قاعدة رسم التوصيل غير موجودة',
            'Delivery fee rule not found', HttpStatus.NOT_FOUND);
        }
        const current = await tx.deliveryFeeRule.findUniqueOrThrow({ where: { id } });
        const scope = {
          governorateCode: 'governorateCode' in dto
            ? optText(dto, 'governorateCode', 64) ?? null : current.governorateCode,
          districtCode: 'districtCode' in dto
            ? optText(dto, 'districtCode', 64) ?? null : current.districtCode,
          neighborhoodId: 'neighborhoodId' in dto
            ? optText(dto, 'neighborhoodId', 128) ?? null : current.neighborhoodId,
          zoneId: 'zoneId' in dto
            ? optText(dto, 'zoneId', 128) ?? null : current.zoneId,
          sellerId: 'sellerId' in dto
            ? optText(dto, 'sellerId', 128) ?? null : current.sellerId,
          categoryId: 'categoryId' in dto
            ? optText(dto, 'categoryId', 128) ?? null : current.categoryId,
        };
        await this.validateRuleRefs(tx, scope);
        const effectiveFrom = dto.effectiveFrom === undefined
          ? current.effectiveFrom
          : optDate(dto, 'effectiveFrom') ?? current.effectiveFrom;
        const effectiveUntil = dto.effectiveUntil === undefined
          ? current.effectiveUntil
          : optDate(dto, 'effectiveUntil') ?? null;
        if (effectiveUntil && effectiveUntil <= effectiveFrom) {
          throw bad('INVALID_EFFECTIVE_PERIOD',
            'نهاية السريان يجب أن تكون بعد بدايته',
            'Effective until must be after effective from');
        }
        const isActive = optBool(dto, 'isActive');
        const rule = await tx.deliveryFeeRule.update({
          where: { id },
          data: {
            ...scope,
            ...(dto.feeYer !== undefined
              ? { feeYer: reqInt(dto, 'feeYer', 0, 100000000, 'INVALID_FEE', 'رسم التوصيل عدد صحيح غير سالب بالريال', 'Delivery fee must be a non-negative integer YER') } : {}),
            ...('freeThresholdYer' in dto
              ? { freeThresholdYer: optInt(dto, 'freeThresholdYer', 1, 1000000000, 'INVALID_FREE_THRESHOLD', 'حد التوصيل المجاني موجب أو فارغ لتعطيله', 'Free-delivery threshold must be positive or null to disable') ?? null } : {}),
            ...(isActive !== undefined ? { isActive } : {}),
            ...(dto.isDemo !== undefined ? { isDemo: optBool(dto, 'isDemo') } : {}),
            effectiveFrom,
            effectiveUntil,
            ...('note' in dto ? { note: optText(dto, 'note', 1000) ?? null } : {}),
            updatedByUserId: actor.userId,
            version: { increment: 1 },
          },
        });
        const action = isActive === undefined || isActive === current.isActive
          ? 'updated' : isActive ? 'activated' : 'deactivated';
        await this.audit(tx, {
          entityType: 'rule', entityId: id, action, actor, reason,
          before: this.presentRule(current), after: this.presentRule(rule),
        });
        return rule;
      });
      return this.presentRule(saved);
    } catch (error) {
      if (isExclusionConflict(error)) {
        throw bad('DELIVERY_FEE_RULE_OVERLAP',
          'توجد قاعدة نشطة متداخلة لنفس النطاق والفترة؛ عطّلها أو غيّر مدة السريان',
          'An active rule already overlaps this scope and period; deactivate it or change the period',
          HttpStatus.CONFLICT);
      }
      throw error;
    }
  }

  async listAudit(query: Record<string, string | undefined>) {
    const where: Prisma.DeliveryFeeAuditLogWhereInput = {};
    if (query.entityType) where.entityType = query.entityType;
    if (query.entityId) where.entityId = query.entityId;
    const rows = await this.prisma.deliveryFeeAuditLog.findMany({
      where, orderBy: { seq: 'desc' }, take: 200,
    });
    return rows.map((r) => ({
      id: r.id, entityType: r.entityType, entityId: r.entityId,
      action: r.action, actorUserId: r.actorUserId, actorRole: r.actorRole,
      reason: r.reason, before: r.before, after: r.after,
      at: r.at.toISOString(),
    }));
  }

  // ---------- سياسة تحمّل الرسم عند الإرجاع ----------

  private presentPolicy(row: Prisma.DeliveryFeeReturnPolicyGetPayload<Record<string, never>>) {
    return {
      customerFaultBearer: row.customerFaultBearer,
      sellerFaultBearer: row.sellerFaultBearer,
      platformFaultBearer: row.platformFaultBearer,
      defaultBearer: row.defaultBearer,
      updatedByUserId: row.updatedByUserId,
      updateReason: row.updateReason,
      version: row.version,
      ownerApproved: Boolean(row.updatedByUserId),
      noteAr: row.updatedByUserId
        ? 'سياسة مضبوطة من الإدارة وتُلتقط في كل طلب جديد'
        : 'افتراضي مزروع لم يقرّه صاحب المشروع بعد؛ يتحمل العميل عند تغيير رأيه والبائع عند خطئه والمنصة عند خطئها حتى يضبطها شهاب',
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getReturnPolicy() {
    const row = await this.prisma.deliveryFeeReturnPolicy.upsert({
      where: { id: 'default' }, create: { id: 'default' }, update: {},
    });
    return this.presentPolicy(row);
  }

  async updateReturnPolicy(actor: AuthPrincipal, body: unknown) {
    const dto = asObject(body);
    rejectUnknown(dto, ['customerFaultBearer', 'sellerFaultBearer',
      'platformFaultBearer', 'defaultBearer', 'reason']);
    const reason = reasonOf(dto);
    const bearer = (key: string) => {
      if (dto[key] === undefined) return undefined;
      if (!BEARERS.includes(dto[key] as never)) {
        throw bad('INVALID_BEARER',
          'من يتحمل الرسم: customer أو seller أو platform',
          'Bearer must be customer, seller or platform');
      }
      return dto[key] as string;
    };
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.deliveryFeeReturnPolicy.upsert({
        where: { id: 'default' }, create: { id: 'default' }, update: {},
      });
      await tx.$queryRaw`
        SELECT "id" FROM "delivery_fee_return_policy"
        WHERE "id" = 'default' FOR UPDATE`;
      const current = await tx.deliveryFeeReturnPolicy.findUniqueOrThrow({
        where: { id: 'default' },
      });
      const row = await tx.deliveryFeeReturnPolicy.update({
        where: { id: 'default' },
        data: {
          ...(bearer('customerFaultBearer')
            ? { customerFaultBearer: bearer('customerFaultBearer') } : {}),
          ...(bearer('sellerFaultBearer')
            ? { sellerFaultBearer: bearer('sellerFaultBearer') } : {}),
          ...(bearer('platformFaultBearer')
            ? { platformFaultBearer: bearer('platformFaultBearer') } : {}),
          ...(bearer('defaultBearer')
            ? { defaultBearer: bearer('defaultBearer') } : {}),
          updatedByUserId: actor.userId,
          updateReason: reason,
          version: { increment: 1 },
        },
      });
      await this.audit(tx, {
        entityType: 'return_policy', entityId: 'default', action: 'updated',
        actor, reason,
        before: this.presentPolicy(current), after: this.presentPolicy(row),
      });
      return row;
    });
    return this.presentPolicy(saved);
  }
}
