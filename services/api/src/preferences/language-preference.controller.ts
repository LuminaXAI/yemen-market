import {
  Body, Controller, Get, Headers, Put, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { LanguagePreferenceService } from './language-preference.service';

/**
 * الدفعة 43: تفضيل لغة حسابي وحده لكل دور مسجل (عميل/بائع/
 * سائق/إدارة بكل أدوارها الفرعية — تفضيل شخصي لا صلاحية
 * تشغيل). الزائر بلا حساب يحفظ على جهازه في الواجهة فقط.
 */
@Controller('account')
@UseGuards(AuthGuard, RolesGuard)
export class LanguagePreferenceController {
  constructor(private readonly service: LanguagePreferenceService) {}

  @Get('language-preference')
  @Roles('customer', 'seller', 'driver', 'admin')
  async get(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.get(user) };
  }

  @Put('language-preference')
  @Roles('customer', 'seller', 'driver', 'admin')
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return {
      data: await this.service.update(user, body, idempotencyKey),
    };
  }
}
