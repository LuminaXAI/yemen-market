import {
  Body, Controller, Delete, Get, HttpCode, Param, Patch, Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SavedSearchesService } from './saved-searches.service';

/** بحوث العميل المحفوظة وحده (الدفعة 67): غير العميل 403 وبلا دخول 401. */
@Controller('customer/saved-searches')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class SavedSearchesController {
  constructor(private readonly searches: SavedSearchesService) {}

  @Get()
  async list(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.searches.list(user) };
  }

  @Post()
  async create(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.searches.create(user, body) };
  }

  /** الدفعة 101: تفعيل/إيقاف تنبيهات كل بحوثي جماعياً. */
  @Patch()
  async setAllActive(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.searches.setAllActive(user, body) };
  }

  /** الدفعة 104: حذف كل بحوثي المحفوظة جماعياً. */
  @Delete()
  @HttpCode(200)
  async removeAll(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.searches.removeAll(user, body) };
  }

  /** الدفعة 147: نسخ بحث محفوظ باسم جديد معطَّلاً. */
  @Post(':id/duplicate')
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.searches.duplicate(user, id, body) };
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.searches.update(user, id, body) };
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.searches.remove(user, id) };
  }
}
