import {
  Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { TaxonomyService } from './taxonomy.service';

/** الدفعة 38: إدارة تصنيفات/مرادفات/اقتراحات — صلاحيات فرعية مصنّفة. */
@Controller('admin/catalog')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminTaxonomyController {
  constructor(private readonly taxonomy: TaxonomyService) {}

  @Get('categories')
  async categories() {
    return { data: await this.taxonomy.listCategoriesAdmin() };
  }

  @Post('categories')
  async createCategory(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.createCategory(user, body) };
  }

  @Post('categories/reorder')
  @HttpCode(200)
  async reorder(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.taxonomy.reorderCategories(user, body) };
  }

  /** الدفعة 152: نسخ تصنيف مسودة برابط واسمين جدد. */
  @Post('categories/:id/duplicate')
  async duplicateCategory(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.duplicateCategory(user, id, body) };
  }

  @Patch('categories/:id')
  async updateCategory(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.updateCategory(user, id, body) };
  }

  @Post('categories/:id/archive')
  @HttpCode(200)
  async archive(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.archiveCategory(user, id, body) };
  }

  @Post('categories/:id/restore')
  @HttpCode(200)
  async restore(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.restoreCategory(user, id, body) };
  }

  @Delete('categories/:id')
  async deleteCategory(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Query('reason') reason?: string,
  ) {
    return { data: await this.taxonomy.deleteCategory(user, id, reason) };
  }

  @Get('synonyms')
  async synonyms() {
    return { data: await this.taxonomy.listSynonyms() };
  }

  @Post('synonyms')
  async createSynonym(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.createSynonym(user, body) };
  }

  @Patch('synonyms/:id')
  async updateSynonym(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.updateSynonym(user, id, body) };
  }

  @Delete('synonyms/:id')
  async deleteSynonym(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Query('reason') reason?: string,
  ) {
    return { data: await this.taxonomy.deleteSynonym(user, id, reason) };
  }

  @Get('category-proposals')
  async proposals(@Query('status') status?: string) {
    return { data: await this.taxonomy.listProposalsAdmin(status) };
  }

  @Post('category-proposals/:id/approve')
  @HttpCode(200)
  async approve(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.decideProposal(user, id, body, true) };
  }

  @Post('category-proposals/:id/reject')
  @HttpCode(200)
  async reject(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.decideProposal(user, id, body, false) };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, string | undefined>) {
    return { data: await this.taxonomy.listAudit(query) };
  }
}

/** الدفعة 38: بائع يقترح تصنيفاً ويرى اقتراحاته فقط، بلا إنشاء مباشر. */
@Controller('seller/category-proposals')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerCategoryProposalsController {
  constructor(private readonly taxonomy: TaxonomyService) {}

  @Get()
  async list(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.taxonomy.listOwnProposals(user) };
  }

  @Post()
  async propose(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.taxonomy.proposeCategory(user, body) };
  }
}
