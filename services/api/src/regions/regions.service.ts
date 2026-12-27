import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { District, Governorate, Neighborhood } from './regions.types';
import { REGIONS_REPOSITORY, RegionsRepository } from './regions.repository';

/** كود محافظة صالح: حروف إنجليزية صغيرة وشرطات فقط، 2–30 حرفاً. */
const CODE_PATTERN = /^[a-z][a-z-]{1,29}$/;

@Injectable()
export class RegionsService {
  constructor(
    @Inject(REGIONS_REPOSITORY)
    private readonly repository: RegionsRepository,
  ) {}

  async listGovernorates(): Promise<Governorate[]> {
    return this.repository.listGovernorates();
  }

  async getGovernorate(code: string): Promise<Governorate> {
    if (!CODE_PATTERN.test(code)) {
      throw new HttpException(
        {
          code: 'INVALID_GOVERNORATE_CODE',
          messageAr: 'كود المحافظة غير صالح',
          messageEn: 'Invalid governorate code',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const governorate = await this.repository.getGovernorate(code);
    if (!governorate) {
      throw new HttpException(
        {
          code: 'GOVERNORATE_NOT_FOUND',
          messageAr: 'المحافظة غير موجودة',
          messageEn: 'Governorate not found',
        },
        HttpStatus.NOT_FOUND,
      );
    }
    return governorate;
  }

  /**
   * عيّنة مديريات محافظة. محافظة موجودة بلا عيّنة ترجع قائمة فارغة (لا خطأ).
   * كود خاطئ الصيغة 400 ومحافظة غير موجودة 404 عبر getGovernorate.
   */
  async listDistricts(governorateCode: string): Promise<District[]> {
    await this.getGovernorate(governorateCode);
    return this.repository.listDistricts(governorateCode);
  }

  /** بحث في عيّنة المديريات بالعربي/الإنجليزي/الكود، مع فلتر محافظة اختياري. */
  async searchDistricts(
    governorateCode?: string,
    query?: string,
  ): Promise<District[]> {
    if (governorateCode !== undefined && governorateCode !== '') {
      await this.getGovernorate(governorateCode);
    }
    return this.repository.searchDistricts(
      governorateCode || undefined,
      query,
    );
  }

  async getDistrict(
    governorateCode: string,
    districtCode: string,
  ): Promise<District> {
    await this.getGovernorate(governorateCode);
    if (!CODE_PATTERN.test(districtCode)) {
      throw new HttpException(
        {
          code: 'INVALID_DISTRICT_CODE',
          messageAr: 'كود المديرية غير صالح',
          messageEn: 'Invalid district code',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const district = await this.repository.getDistrict(
      governorateCode,
      districtCode,
    );
    if (!district) {
      throw new HttpException(
        {
          code: 'DISTRICT_NOT_FOUND',
          messageAr: 'المديرية غير موجودة',
          messageEn: 'District not found',
        },
        HttpStatus.NOT_FOUND,
      );
    }
    return district;
  }

  async listNeighborhoods(
    governorateCode: string, districtCode: string,
  ): Promise<Neighborhood[]> {
    await this.getDistrict(governorateCode, districtCode);
    return this.repository.listNeighborhoods(governorateCode, districtCode);
  }

  async searchNeighborhoods(
    governorateCode?: string, districtCode?: string, query?: string,
  ): Promise<Neighborhood[]> {
    if (governorateCode) await this.getGovernorate(governorateCode);
    return this.repository.searchNeighborhoods(
      governorateCode || undefined, districtCode || undefined, query);
  }

  async searchTree(query?: string) {
    return this.repository.searchTree(query ?? '');
  }
}
