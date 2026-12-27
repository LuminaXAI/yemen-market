import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { ConsentsService } from './consents.service';
import { ContentService } from './content.service';

/**
 * الدفعة 29: محتوى عام منشور فقط (مسودات السياسات لا تظهر)،
 * إدارة محتوى مصنّفة الصلاحيات، وموافقات مستخدم معزولة بالحساب.
 */

@Controller('content')
export class PublicContentController {
  constructor(private readonly content: ContentService) {}

  @Get()
  async list(@Query() query: Record<string, string | undefined>) {
    return { data: await this.content.listPublic(query) };
  }

  @Get('search')
  async search(@Query() query: Record<string, string | undefined>) {
    return { data: await this.content.listPublic(query) };
  }

  @Get('sitemap')
  async sitemap() {
    return { data: await this.content.sitemap() };
  }

  @Get('banners')
  async banners(@Query() query: Record<string, string | undefined>) {
    return { data: await this.content.listPublic({ ...query, kind: 'banner' }) };
  }

  @Get('faqs')
  async faqs(@Query() query: Record<string, string | undefined>) {
    return { data: await this.content.listPublic({ ...query, kind: 'faq' }) };
  }

  @Get(':slug')
  async get(@Param('slug') slug: string) {
    return { data: await this.content.getPublic(slug) };
  }
}

@Controller('admin/content')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminContentController {
  constructor(
    private readonly content: ContentService,
    private readonly consents: ConsentsService,
  ) {}

  @Get()
  async list(@Query() query: Record<string, string | undefined>) {
    const data = await this.content.listAdmin(query);
    return { data, meta: { count: data.length } };
  }

  @Post()
  async create(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.content.createItem(user, body) };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, string | undefined>) {
    return { data: await this.content.listAudit(query) };
  }

  @Get('consents/summary')
  async consentsSummary() {
    return { data: await this.consents.summary() };
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    return { data: await this.content.getAdmin(id) };
  }

  @Patch(':id')
  async patch(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.content.patchItem(user, id, body) };
  }

  /** الدفعة 145: نسخ عنصر محتوى غير سياسة بمعرّف جديد مسودة. */
  @Post(':id/duplicate')
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.content.duplicateItem(user, id, body) };
  }

  @Post(':id/versions')
  async createVersion(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.content.createVersion(user, id, body) };
  }

  @Patch(':id/versions/:versionId')
  async patchVersion(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
  ) {
    return { data: await this.content.patchVersion(user, id, versionId, body) };
  }

  @Post(':id/versions/:versionId/publish')
  @HttpCode(200)
  async publish(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
  ) {
    return { data: await this.content.publishVersion(user, id, versionId, body) };
  }

  @Post(':id/versions/:versionId/archive')
  @HttpCode(200)
  async archive(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
  ) {
    return { data: await this.content.archiveVersion(user, id, versionId, body) };
  }

  @Post(':id/rollback')
  @HttpCode(200)
  async rollback(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.content.rollback(user, id, body) };
  }
}

@Controller('consents')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer', 'seller', 'driver', 'admin')
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  @Get('me')
  async me(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.consents.me(user) };
  }

  @Post('me')
  @HttpCode(200)
  async grant(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.consents.grant(user, body) };
  }

  @Post('me/marketing/revoke')
  @HttpCode(200)
  async revokeMarketing(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.consents.revokeMarketing(user, body) };
  }

  @Get('me/history')
  async history(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.consents.history(user) };
  }
}
