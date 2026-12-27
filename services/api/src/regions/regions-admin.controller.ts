import {
  Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { RegionsAdminService } from './regions-admin.service';

/** الدفعة 25: إدارة مناطق مرجعية — صلاحيات فرعية مصنّفة في
 *  permissions.ts (regions:read/write)، حذف بجسم سبب. */
@Controller('admin/regions')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class RegionsAdminController {
  constructor(private readonly regions: RegionsAdminService) {}

  @Get()
  async overview(@Query() query: Record<string, string | undefined>) {
    return { data: await this.regions.overview(query) };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, string | undefined>) {
    return { data: await this.regions.auditList(query) };
  }

  @Get('export')
  async exportCsv() {
    return { data: await this.regions.exportCsv() };
  }

  @Post('import/preview')
  @HttpCode(200)
  async importPreview(@Body() body: unknown) {
    return { data: await this.regions.importPreview(body) };
  }

  @Post('import')
  async importCommit(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.regions.importCommit(user, body) };
  }

  @Post('governorates')
  async createGovernorate(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.regions.createGovernorate(user, body) };
  }

  @Patch('governorates/:code')
  async updateGovernorate(
    @CurrentUser() user: AuthPrincipal, @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.regions.updateGovernorate(user, code, body) };
  }

  @Delete('governorates/:code')
  async deleteGovernorate(
    @CurrentUser() user: AuthPrincipal, @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.regions.deleteGovernorate(user, code, body) };
  }

  @Post('districts')
  async createDistrict(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.regions.createDistrict(user, body) };
  }

  @Patch('districts/:gov/:code')
  async updateDistrict(
    @CurrentUser() user: AuthPrincipal, @Param('gov') gov: string,
    @Param('code') code: string, @Body() body: unknown,
  ) {
    return { data: await this.regions.updateDistrict(user, gov, code, body) };
  }

  @Post('districts/:gov/:code/merge')
  @HttpCode(200)
  async mergeDistrict(
    @CurrentUser() user: AuthPrincipal, @Param('gov') gov: string,
    @Param('code') code: string, @Body() body: unknown,
  ) {
    return { data: await this.regions.mergeDistrict(user, gov, code, body) };
  }

  @Post('districts/:gov/:code/move')
  @HttpCode(200)
  async moveDistrict(
    @CurrentUser() user: AuthPrincipal, @Param('gov') gov: string,
    @Param('code') code: string, @Body() body: unknown,
  ) {
    return { data: await this.regions.moveDistrict(user, gov, code, body) };
  }

  @Delete('districts/:gov/:code')
  async deleteDistrict(
    @CurrentUser() user: AuthPrincipal, @Param('gov') gov: string,
    @Param('code') code: string, @Body() body: unknown,
  ) {
    return { data: await this.regions.deleteDistrict(user, gov, code, body) };
  }

  @Post('neighborhoods')
  async createNeighborhood(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.regions.createNeighborhood(user, body) };
  }

  @Patch('neighborhoods/:id')
  async updateNeighborhood(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.regions.updateNeighborhood(user, id, body) };
  }

  @Post('neighborhoods/:id/merge')
  @HttpCode(200)
  async mergeNeighborhood(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.regions.mergeNeighborhood(user, id, body) };
  }

  @Post('neighborhoods/:id/move')
  @HttpCode(200)
  async moveNeighborhood(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.regions.moveNeighborhood(user, id, body) };
  }

  @Delete('neighborhoods/:id')
  async deleteNeighborhood(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.regions.deleteNeighborhood(user, id, body) };
  }
}
