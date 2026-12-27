import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SellerOnboardingService } from './seller-onboarding.service';

/**
 * انضمام البائع ذاتياً: عميل مسجل يقدّم طلب فتح متجر ويتابع حالته.
 * بعد الاعتماد يصير دوره بائعاً فتبقى حالة طلبه مقروءة له هنا.
 */
@Controller('seller-applications')
@UseGuards(AuthGuard, RolesGuard)
export class SellerApplicationsController {
  constructor(private readonly service: SellerOnboardingService) {}

  @Post()
  @Roles('customer')
  async submit(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.submit(user, body) };
  }

  @Patch('me')
  @Roles('customer')
  async updateMe(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.updateMine(user, body) };
  }

  @Get('me')
  @Roles('customer', 'seller')
  async me(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.myApplication(user) };
  }
}

/** اعتماد الإدارة: قائمة ومراجعة واعتماد/رفض/إيقاف/إعادة تفعيل موثقة. */
@Controller('admin/seller-applications')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminSellerApplicationsController {
  constructor(private readonly service: SellerOnboardingService) {}

  @Get()
  async list(@Query('status') status?: string) {
    const data = await this.service.listApplications(status);
    return { data, meta: { count: data.length } };
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    return { data: await this.service.getApplication(id) };
  }

  @Post(':id/approve')
  @HttpCode(200)
  async approve(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.approve(user, id) };
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.reject(user, id, body) };
  }

  @Post(':id/suspend')
  @HttpCode(200)
  async suspend(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.suspend(user, id, body) };
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  async reactivate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.service.reactivate(user, id) };
  }
}
