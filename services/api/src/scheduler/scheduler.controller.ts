import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SchedulerService } from './scheduler.service';

/**
 * الدفعة 37: جدولة أعمال داخلية آمنة إدارة فقط، مصنّفة في حارس
 * الصلاحيات الفرعية (scheduler:read لعمليات/مالية/مراجعة/دعم،
 * scheduler:write لعمليات/مالك) والتحكم بعمل حساس يتطلب صلاحيته
 * الإضافية خادمياً في الخدمة. كتالوج ثابت بلا أعمال حرة ولا
 * أعمال مالية تلقائية، وكل تحكم بسبب موثق ومدقَّق.
 */
@Controller('admin/scheduler')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class SchedulerController {
  constructor(private readonly scheduler: SchedulerService) {}

  @Get('jobs')
  async jobs() {
    return { data: await this.scheduler.listJobs() };
  }

  @Get('jobs/:key')
  async job(@Param('key') key: string) {
    return { data: await this.scheduler.getJob(key) };
  }

  @Patch('jobs/:key')
  async updateJob(
    @CurrentUser() user: AuthPrincipal,
    @Param('key') key: string,
    @Body() body: unknown,
  ) {
    return { data: await this.scheduler.updateJob(user, key, body) };
  }

  @Post('jobs/:key/run')
  @HttpCode(200)
  async runJob(
    @CurrentUser() user: AuthPrincipal,
    @Param('key') key: string,
    @Body() body: unknown,
  ) {
    return { data: await this.scheduler.runJobNow(user, key, body) };
  }

  @Get('runs')
  async runs(@Query() query: Record<string, string | undefined>) {
    return this.scheduler.listRuns(query);
  }

  @Get('runs/:id')
  async run(@Param('id') id: string) {
    return { data: await this.scheduler.getRun(id) };
  }

  @Post('runs/:id/retry')
  @HttpCode(200)
  async retryRun(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.scheduler.retryRun(user, id, body) };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, string | undefined>) {
    return this.scheduler.listAudit(query);
  }

  @Post('tick')
  @HttpCode(200)
  async tick(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.scheduler.tickManual(user, body) };
  }
}
