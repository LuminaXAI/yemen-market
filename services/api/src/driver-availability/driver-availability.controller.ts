import {
  Body, Controller, Get, Put, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { DriverAvailabilityService } from './driver-availability.service';

/** إتاحة السائق الذاتية (الدفعة 70): سائق وحده، غيره 403 وبلا دخول 401. */
@Controller('driver/availability')
@UseGuards(AuthGuard, RolesGuard)
@Roles('driver')
export class DriverAvailabilityController {
  constructor(private readonly availability: DriverAvailabilityService) {}

  @Get()
  async mine(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.availability.mine(user) };
  }

  @Put()
  async setMine(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.availability.setMine(user, body) };
  }
}

/** قائمة إتاحة السائقين للإدارة بصلاحية delivery:read المصنفة. */
@Controller('admin/drivers/availability')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminDriverAvailabilityController {
  constructor(private readonly availability: DriverAvailabilityService) {}

  @Get()
  async list(@Query() query: Record<string, string | undefined>) {
    return { data: await this.availability.adminList(query) };
  }
}
