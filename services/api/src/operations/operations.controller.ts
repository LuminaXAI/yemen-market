import {
  Body, Controller, Get, Param, Patch, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { OperationsService } from './operations.service';

/**
 * تقارير تشغيل وإطلاق صنعاء (الدفعة 14): إدارة فقط، قراءة مؤشرات
 * وتنبيهات ومطابقة من PostgreSQL، وقرار قائمة إطلاق مدقّق.
 * لا تعديل تقارير مالية ولا حذف آثار عمليات من هذه المسارات.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class OperationsController {
  constructor(private readonly operations: OperationsService) {}

  @Get('admin/reports/operations')
  async dashboard(@Query() query: Record<string, string | undefined>) {
    return { data: await this.operations.dashboard(query) };
  }

  @Get('admin/launch-checklist/sanaa')
  async checklist() {
    return { data: await this.operations.launchChecklist() };
  }

  @Patch('admin/launch-checklist/sanaa/:key')
  async decide(
    @CurrentUser() user: AuthPrincipal,
    @Param('key') key: string,
    @Body() body: unknown,
  ) {
    return { data: await this.operations.decideChecklistItem(user, key, body) };
  }
}
