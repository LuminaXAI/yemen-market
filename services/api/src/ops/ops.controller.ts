import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { OpsService } from './ops.service';

/**
 * الدفعة 26: واجهة تشغيل ونسخ للمالك فقط (ops:read/write في
 * خريطة الصلاحيات؛ لا دور فرعي آخر يملكها). الاستعادة تجريبية
 * معزولة فقط — لا مسار استعادة فوق الأصل من الواجهة.
 */
@Controller('admin/ops')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class OpsController {
  constructor(private readonly ops: OpsService) {}

  @Get('health')
  async health() {
    return { data: await this.ops.deepHealth() };
  }

  @Get('metrics')
  async metrics() {
    return { data: await this.ops.metrics() };
  }

  @Get('backups')
  async backups() {
    return { data: await this.ops.listBackups() };
  }

  @Post('backups/run')
  async runBackup(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: { reason?: string },
  ) {
    const reason =
      typeof body?.reason === 'string' && body.reason.trim().length >= 3
        ? body.reason.trim()
        : '';
    if (!reason) {
      throw bilingualError(
        400,
        'REASON_REQUIRED',
        'سبب النسخة اليدوية مطلوب',
        'A reason is required for a manual backup',
      );
    }
    return {
      data: await this.ops.runBackup({ kind: 'manual', actor: user, reason }),
    };
  }

  @Post('backups/pre-migration')
  async preMigrationBackup(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: { reason?: string },
  ) {
    const reason =
      typeof body?.reason === 'string' && body.reason.trim().length >= 3
        ? body.reason.trim()
        : '';
    if (!reason) {
      throw bilingualError(
        400,
        'REASON_REQUIRED',
        'سبب نسخة قبل الترحيل مطلوب',
        'A reason is required for a pre-migration backup',
      );
    }
    return {
      data: await this.ops.runBackup({
        kind: 'pre_migration',
        actor: user,
        reason,
      }),
    };
  }

  @Patch('backup-schedule')
  async updateSchedule(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.ops.updateBackupSchedule(user, body) };
  }

  @Post('restore-drill')
  async restoreDrill(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.ops.runRestoreDrill(user, body) };
  }

  @Get('alerts')
  async alerts() {
    return { data: await this.ops.listAlerts() };
  }

  @Post('alerts/evaluate')
  async evaluateAlerts() {
    return { data: await this.ops.evaluateAlerts() };
  }

  @Post('alerts/:id/acknowledge')
  async acknowledge(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.ops.acknowledgeAlert(user, id, body) };
  }

  @Get('logs')
  logs(@Query() query: Record<string, string | undefined>) {
    return { data: this.ops.logs(query) };
  }

  @Get('logs/export')
  exportLogs(
    @Query() query: Record<string, string | undefined>,
    @Res() response: Response,
  ): void {
    const exported = this.ops.exportLogs(query);
    response
      .status(200)
      .setHeader('content-type', exported.contentType)
      .setHeader(
        'content-disposition',
        `attachment; filename="${exported.filename}"`,
      )
      .setHeader('cache-control', 'private, no-store')
      .setHeader('x-content-type-options', 'nosniff')
      .send(exported.body);
  }

  @Get('audit')
  async audit() {
    return { data: await this.ops.auditTrail() };
  }
}
