import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { OfflineSyncService } from './offline-sync.service';

/** مزامنة إجراءات عدم اتصال العميل وحده (الدفعة 27): مفضلة وسلة فقط. */
@Controller('customer/sync')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class OfflineSyncController {
  constructor(private readonly sync: OfflineSyncService) {}

  @Post('actions')
  @HttpCode(200)
  async actions(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.sync.syncActions(user, body) };
  }
}
