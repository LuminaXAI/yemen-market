import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { ExportResult, ReportsService } from './reports.service';

/**
 * الدفعة 28: تقارير بائع/سائق ذاتية معزولة خادمياً (هوية المتجر/السائق
 * من الجلسة فقط، وأي فلتر هوية في استعلامهما مرفوض كفلتر غير معروف)،
 * وتقارير إدارة لكل البائعين/السائقين أو بفلتر، مصنّفة في حارس
 * الصلاحيات الفرعية (الدفعة 18). التصدير ملف مرفق بلا رموز جلسة وبلا
 * بيانات عميل حساسة، وبحد صفوف معلن في الترويسة وجسم JSON.
 */

function sendExport(res: Response, result: ExportResult): void {
  res.status(200);
  res.setHeader('content-type', result.contentType);
  res.setHeader('content-disposition', `attachment; filename="${result.filename}"`);
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-export-rows', String(result.rowCount));
  res.setHeader('x-export-truncated', result.truncated ? 'true' : 'false');
  res.send(result.body);
}

@Controller('seller')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('reports')
  async report(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    const report = await this.reports.sellerReport(user.sellerId, query);
    await this.reports.audit(user, 'report_view', 'seller', query);
    return { data: this.reports.publicSellerReport(report) };
  }

  @Get('reports/export')
  async export(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const result = await this.reports.sellerExport(user.sellerId, query);
    await this.reports.audit(user, 'report_export', `seller:${result.section}`, query, result.rowCount);
    sendExport(res, result);
  }
}

@Controller('driver')
@UseGuards(AuthGuard, RolesGuard)
@Roles('driver')
export class DriverReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('reports')
  async report(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    const report = await this.reports.driverReport(user.userId, query);
    await this.reports.audit(user, 'report_view', 'driver', query);
    return { data: this.reports.publicDriverReport(report) };
  }

  @Get('reports/export')
  async export(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const result = await this.reports.driverExport(user.userId, query);
    await this.reports.audit(user, 'report_export', `driver:${result.section}`, query, result.rowCount);
    sendExport(res, result);
  }
}

@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('reports/sellers')
  async sellers(@CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>) {
    const report = await this.reports.adminSellersReport(query) as Record<string, unknown>;
    const { _rows, ...data } = report;
    await this.reports.audit(user, 'report_view', 'admin-sellers', query);
    return { data };
  }

  @Get('reports/audit')
  async audit(@Query() query: Record<string, string | undefined>) {
    return { data: await this.reports.listAudit(query) };
  }

  @Get('reports/sellers/export')
  async sellersExport(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const result = await this.reports.adminSellersExport(query);
    await this.reports.audit(user, 'report_export', `admin-sellers:${result.section}`, query, result.rowCount);
    sendExport(res, result);
  }

  @Get('reports/drivers')
  async drivers(@CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>) {
    const report = await this.reports.adminDriversReport(query) as Record<string, unknown>;
    const { _rows, ...data } = report;
    await this.reports.audit(user, 'report_view', 'admin-drivers', query);
    return { data };
  }

  @Get('reports/drivers/export')
  async driversExport(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const result = await this.reports.adminDriversExport(query);
    await this.reports.audit(user, 'report_export', `admin-drivers:${result.section}`, query, result.rowCount);
    sendExport(res, result);
  }
}
