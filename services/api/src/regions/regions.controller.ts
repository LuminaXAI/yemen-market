import { Controller, Get, Param, Query } from '@nestjs/common';
import { District, Neighborhood } from './regions.types';
import { Governorate } from './regions.types';
import { RegionsService } from './regions.service';

@Controller('regions')
export class RegionsController {
  constructor(private readonly regionsService: RegionsService) {}

  @Get('governorates')
  async listGovernorates(): Promise<{ data: Governorate[]; meta: { count: number } }> {
    const data = await this.regionsService.listGovernorates();
    return { data, meta: { count: data.length } };
  }

  @Get('governorates/:code')
  async getGovernorate(@Param('code') code: string): Promise<{ data: Governorate }> {
    return { data: await this.regionsService.getGovernorate(code) };
  }

  @Get('governorates/:code/districts')
  async listDistricts(@Param('code') code: string): Promise<{
    data: District[];
    meta: {
      count: number;
      governorateCode: string;
      isSample: boolean;
      hasSample: boolean;
      noteAr?: string;
      noteEn?: string;
    };
  }> {
    const data = await this.regionsService.listDistricts(code);
    const meta: {
      count: number;
      governorateCode: string;
      isSample: boolean;
      hasSample: boolean;
      noteAr?: string;
      noteEn?: string;
    } = {
      count: data.length, governorateCode: code,
      // عيّنة فقط = true؛ مختلط/رسمي = false مع hasSample صريح.
      isSample: data.length === 0 || data.every((d) => d.isSample),
      hasSample: data.some((d) => d.isSample),
    };
    if (data.length === 0) {
      meta.noteAr = 'لا توجد عيّنة مديريات لهذه المحافظة بعد';
      meta.noteEn = 'No sample districts for this governorate yet';
    }
    return { data, meta };
  }

  @Get('governorates/:code/districts/:districtCode')
  async getDistrict(
    @Param('code') code: string,
    @Param('districtCode') districtCode: string,
  ): Promise<{ data: District }> {
    return { data: await this.regionsService.getDistrict(code, districtCode) };
  }

  @Get('districts')
  async searchDistricts(
    @Query('governorate') governorate?: string,
    @Query('q') q?: string,
  ): Promise<{
    data: District[];
    meta: {
      count: number;
      governorateCode: string | null;
      query: string | null;
      isSample: boolean;
      hasSample: boolean;
    };
  }> {
    const data = await this.regionsService.searchDistricts(governorate, q);
    return {
      data,
      meta: {
        count: data.length,
        governorateCode: governorate ?? null,
        query: q ?? null,
        isSample: data.length === 0 || data.every((d) => d.isSample),
        hasSample: data.some((d) => d.isSample),
      },
    };
  }

  @Get('governorates/:code/districts/:districtCode/neighborhoods')
  async listNeighborhoods(
    @Param('code') code: string,
    @Param('districtCode') districtCode: string,
  ): Promise<{ data: Neighborhood[]; meta: { count: number; hasSample: boolean } }> {
    const data = await this.regionsService.listNeighborhoods(code, districtCode);
    return { data, meta: { count: data.length, hasSample: data.some((n) => n.isSample) } };
  }

  @Get('neighborhoods')
  async searchNeighborhoods(
    @Query('governorate') governorate?: string,
    @Query('district') district?: string,
    @Query('q') q?: string,
  ): Promise<{ data: Neighborhood[]; meta: { count: number; hasSample: boolean } }> {
    const data = await this.regionsService.searchNeighborhoods(governorate, district, q);
    return { data, meta: { count: data.length, hasSample: data.some((n) => n.isSample) } };
  }

  /** بحث متسلسل مطبّع عبر المحافظات والمديريات والأحياء النشطة. */
  @Get('search')
  async searchTree(@Query('q') q?: string) {
    const data = await this.regionsService.searchTree(q);
    return {
      data,
      meta: {
        count: data.governorates.length + data.districts.length
          + data.neighborhoods.length,
        query: q ?? null,
      },
    };
  }
}
