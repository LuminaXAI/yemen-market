import {
  Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { OpsTasksService } from './ops-tasks.service';

/**
 * الدفعة 36: مهام تشغيل داخلية إدارة فقط، مصنّفة في حارس
 * الصلاحيات الفرعية (tasks:read/write/assign/export) مع عزل
 * رؤية خادمي في الخدمة. لا هاتف/عنوان عميل/رموز في أي استجابة،
 * والتصدير ملف مرفق بحد واقتطاع معلن في الترويسة.
 */
@Controller('admin/tasks')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class OpsTasksController {
  constructor(private readonly tasks: OpsTasksService) {}

  @Get('summary')
  async summary(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.tasks.summary(user, query) };
  }

  @Get('assignees')
  async assignees() {
    return { data: await this.tasks.assignees() };
  }

  @Get('export')
  async export(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const result = await this.tasks.exportTasks(user, query);
    res.status(200);
    res.setHeader('content-type', result.contentType);
    res.setHeader(
      'content-disposition', `attachment; filename="${result.filename}"`,
    );
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-export-rows', String(result.rowCount));
    res.setHeader('x-export-truncated', result.truncated ? 'true' : 'false');
    res.send(result.body);
  }

  @Get()
  async list(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.tasks.list(user, query);
  }

  @Post()
  async create(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.tasks.create(user, body, idempotencyKey);
    return {
      data: result.task,
      ...(result.idempotentReplay
        ? { meta: { idempotentReplay: true } }
        : {}),
    };
  }

  /** الدفعة 148: نسخ مهمة مرئية لمفتوحة جديدة بمهلة مستقبلية. */
  @Post(':id/duplicate')
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const result = await this.tasks.duplicate(user, id, body);
    return {
      data: { task: result.task, sourceId: result.sourceId },
      ...(result.idempotentReplay
        ? { meta: { idempotentReplay: true } }
        : {}),
    };
  }

  @Post('deadline-check')
  @HttpCode(200)
  async deadlineCheck(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.tasks.deadlineCheck(user, body) };
  }

  @Get(':id')
  async get(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.tasks.get(user, id) };
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.tasks.update(user, id, body) };
  }

  @Post(':id/assign')
  @HttpCode(200)
  async assign(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.tasks.assign(user, id, body) };
  }

  @Post(':id/status')
  @HttpCode(200)
  async status(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.tasks.changeStatus(user, id, body) };
  }

  @Post(':id/escalate')
  @HttpCode(200)
  async escalate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.tasks.escalate(user, id, body) };
  }

  @Get(':id/comments')
  async comments(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.tasks.listComments(user, id, query);
  }

  @Post(':id/comments')
  async addComment(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.tasks.addComment(user, id, body) };
  }

  @Post(':id/comments/:commentId/hide')
  @HttpCode(200)
  async hideComment(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('commentId') commentId: string,
    @Body() body: unknown,
  ) {
    return { data: await this.tasks.hideComment(user, id, commentId, body) };
  }

  @Get(':id/audit')
  async audit(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.tasks.auditTrail(user, id, query);
  }
}
