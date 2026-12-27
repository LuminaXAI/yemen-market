import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { District, Governorate, Neighborhood } from './regions.types';
import { normalizeText } from '../catalog/catalog.search';

export const REGIONS_REPOSITORY = 'REGIONS_REPOSITORY';

/**
 * عقد قراءة المناطق من PostgreSQL وحده (DB-7): لا بيانات مناطق في
 * الكود وقت التشغيل؛ Seed يزرع المحافظات ومديريات العيّنة الموسومة.
 */
export interface RegionsRepository {
  listGovernorates(): Promise<Governorate[]>;
  getGovernorate(code: string): Promise<Governorate | null>;
  listDistricts(governorateCode: string): Promise<District[]>;
  searchDistricts(
    governorateCode: string | undefined,
    query: string | undefined,
  ): Promise<District[]>;
  getDistrict(
    governorateCode: string,
    districtCode: string,
  ): Promise<District | null>;
  listNeighborhoods(
    governorateCode: string,
    districtCode: string,
  ): Promise<Neighborhood[]>;
  searchNeighborhoods(
    governorateCode: string | undefined,
    districtCode: string | undefined,
    query: string | undefined,
  ): Promise<Neighborhood[]>;
  searchTree(query: string): Promise<{
    governorates: Governorate[]; districts: District[];
    neighborhoods: Neighborhood[];
  }>;
}

@Injectable()
export class PrismaRegionsRepository implements RegionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listGovernorates(): Promise<Governorate[]> {
    const rows = await this.prisma.governorate.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: { code: true, nameAr: true, nameEn: true },
    });
    return rows;
  }

  async getGovernorate(code: string): Promise<Governorate | null> {
    return this.prisma.governorate.findFirst({
      where: { code, isActive: true },
      select: { code: true, nameAr: true, nameEn: true },
    });
  }

  async listDistricts(governorateCode: string): Promise<District[]> {
    const rows = await this.prisma.district.findMany({
      where: { governorateCode, isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: {
        code: true,
        governorateCode: true,
        nameAr: true,
        nameEn: true,
        isSample: true,
      },
    });
    return rows;
  }

  async searchDistricts(
    governorateCode: string | undefined,
    query: string | undefined,
  ): Promise<District[]> {
    const q = query?.trim() ? normalizeText(query).slice(0, 100) : '';
    if (!q) {
      return this.prisma.district.findMany({
        where: { isActive: true, ...(governorateCode ? { governorateCode } : {}) },
        orderBy: [{ governorate: { sortOrder: 'asc' } }, { sortOrder: 'asc' }],
        select: {
          code: true, governorateCode: true, nameAr: true,
          nameEn: true, isSample: true,
        },
      });
    }
    // بحث عربي مطبّع (ة/ه، أ/ا، ى/ي، تشكيل) بدالة القاعدة نفسها.
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    const rows = await this.prisma.$queryRaw<District[]>`
      SELECT d."code", d."governorate_code" AS "governorateCode",
             d."name_ar" AS "nameAr", d."name_en" AS "nameEn",
             d."is_sample" AS "isSample"
      FROM "districts" d
      JOIN "governorates" g ON g."code" = d."governorate_code" AND g."is_active"
      WHERE d."is_active"
        AND (${governorateCode ?? null}::text IS NULL
             OR d."governorate_code" = ${governorateCode ?? null})
        AND (normalize_search_text(d."name_ar") LIKE ${like} ESCAPE '\\'
             OR normalize_search_text(d."name_en") LIKE ${like} ESCAPE '\\'
             OR d."code" LIKE ${like} ESCAPE '\\')
      ORDER BY g."sort_order", d."sort_order"`;
    return rows;
  }

  async getDistrict(
    governorateCode: string,
    districtCode: string,
  ): Promise<District | null> {
    const row = await this.prisma.district.findFirst({
      where: { governorateCode, code: districtCode, isActive: true },
      select: {
        code: true,
        governorateCode: true,
        nameAr: true,
        nameEn: true,
        isSample: true,
      },
    });
    return row;
  }

  async listNeighborhoods(
    governorateCode: string, districtCode: string,
  ): Promise<Neighborhood[]> {
    return this.prisma.neighborhood.findMany({
      where: { governorateCode, districtCode, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
      select: {
        id: true, code: true, governorateCode: true, districtCode: true,
        nameAr: true, nameEn: true, isSample: true,
      },
    });
  }

  async searchNeighborhoods(
    governorateCode: string | undefined,
    districtCode: string | undefined,
    query: string | undefined,
  ): Promise<Neighborhood[]> {
    const q = query?.trim() ? normalizeText(query).slice(0, 100) : '';
    if (!q) {
      return this.prisma.neighborhood.findMany({
        where: {
          isActive: true,
          ...(governorateCode ? { governorateCode } : {}),
          ...(districtCode ? { districtCode } : {}),
        },
        orderBy: [{ governorateCode: 'asc' }, { districtCode: 'asc' }, { sortOrder: 'asc' }, { seq: 'asc' }],
        take: 500,
        select: {
          id: true, code: true, governorateCode: true, districtCode: true,
          nameAr: true, nameEn: true, isSample: true,
        },
      });
    }
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    return this.prisma.$queryRaw<Neighborhood[]>`
      SELECT n."id", n."code", n."governorate_code" AS "governorateCode",
             n."district_code" AS "districtCode", n."name_ar" AS "nameAr",
             n."name_en" AS "nameEn", n."is_sample" AS "isSample"
      FROM "neighborhoods" n
      WHERE n."is_active"
        AND (${governorateCode ?? null}::text IS NULL
             OR n."governorate_code" = ${governorateCode ?? null})
        AND (${districtCode ?? null}::text IS NULL
             OR n."district_code" = ${districtCode ?? null})
        AND (normalize_search_text(n."name_ar") LIKE ${like} ESCAPE '\\'
             OR normalize_search_text(n."name_en") LIKE ${like} ESCAPE '\\'
             OR n."code" LIKE ${like} ESCAPE '\\')
      ORDER BY n."governorate_code", n."district_code", n."sort_order", n."seq"
      LIMIT 500`;
  }

  async searchTree(query: string) {
    const q = normalizeText(query).slice(0, 100);
    if (!q) return { governorates: [], districts: [], neighborhoods: [] };
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    const [governorates, districts, neighborhoods] = await Promise.all([
      this.prisma.$queryRaw<Governorate[]>`
        SELECT "code", "name_ar" AS "nameAr", "name_en" AS "nameEn"
        FROM "governorates" WHERE "is_active"
          AND (normalize_search_text("name_ar") LIKE ${like} ESCAPE '\\'
               OR normalize_search_text("name_en") LIKE ${like} ESCAPE '\\'
               OR "code" LIKE ${like} ESCAPE '\\')
        ORDER BY "sort_order" LIMIT 50`,
      this.searchDistricts(undefined, query),
      this.searchNeighborhoods(undefined, undefined, query),
    ]);
    return { governorates, districts: districts.slice(0, 100), neighborhoods: neighborhoods.slice(0, 100) };
  }
}

export function regionsRepositoryProvider() {
  return {
    provide: REGIONS_REPOSITORY,
    useFactory: (prisma: PrismaService): RegionsRepository =>
      new PrismaRegionsRepository(prisma),
    inject: [PrismaService],
  };
}
