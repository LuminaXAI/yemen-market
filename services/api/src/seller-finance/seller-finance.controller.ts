import {
  Body, Controller, Get, Headers, HttpCode, Param, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SellerFinanceService } from './seller-finance.service';

/**
 * مستحقات البائعين وتسوياتهم (الدفعة 12): بائع يرى مستحقاته
 * وتسوياته وكشفه فقط ولا يعتمد أو يعدّل تسويته، وإدارة تجمّع
 * وتعتمد وتصرف بمرجع موثق. الاعتماد لا يعني تحويلاً بنكياً تم.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class SellerFinanceController {
  constructor(private readonly finance: SellerFinanceService) {}

  @Get('seller/payables')
  @Roles('seller')
  async sellerPayables(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.finance.listPayables(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('seller/payables/:id')
  @Roles('seller')
  async sellerPayable(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.finance.getPayable(user, id) };
  }

  @Get('seller/settlements')
  @Roles('seller')
  async sellerSettlements(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.finance.listSettlements(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('seller/settlements/:id')
  @Roles('seller')
  async sellerSettlement(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.finance.getSettlement(user, id) };
  }

  @Get('seller/finance/statement')
  @Roles('seller')
  async sellerStatement(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.finance.sellerStatement(user) };
  }

  @Get('admin/seller-payables')
  @Roles('admin')
  async adminPayables(@Query() query: Record<string, string | undefined>) {
    const data = await this.finance.listPayables(
      { userId: '', role: 'admin' } as AuthPrincipal, query,
    );
    return { data, meta: { count: data.length } };
  }

  @Get('admin/seller-settlements')
  @Roles('admin')
  async adminSettlements(@Query() query: Record<string, string | undefined>) {
    const data = await this.finance.listSettlements(
      { userId: '', role: 'admin' } as AuthPrincipal, query,
    );
    return { data, meta: { count: data.length } };
  }

  @Get('admin/seller-settlements/:id')
  @Roles('admin')
  async adminSettlement(@Param('id') id: string) {
    return {
      data: await this.finance.getSettlement(
        { userId: '', role: 'admin' } as AuthPrincipal, id,
      ),
    };
  }

  @Post('admin/seller-settlements')
  @HttpCode(201)
  @Roles('admin')
  async createSettlement(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.createSettlement(user, body, key) };
  }

  @Post('admin/seller-settlements/:id/submit')
  @HttpCode(200)
  @Roles('admin')
  async submit(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.submitSettlement(user, id, body, key) };
  }

  @Post('admin/seller-settlements/:id/approve')
  @HttpCode(200)
  @Roles('admin')
  async approve(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.approveSettlement(user, id, body, key) };
  }

  @Post('admin/seller-settlements/:id/reject')
  @HttpCode(200)
  @Roles('admin')
  async reject(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.rejectSettlement(user, id, body, key) };
  }

  @Post('admin/seller-settlements/:id/process')
  @HttpCode(200)
  @Roles('admin')
  async process(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.processSettlement(user, id, body, key) };
  }

  @Post('admin/seller-settlements/:id/pay')
  @HttpCode(200)
  @Roles('admin')
  async pay(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.paySettlement(user, id, body, key) };
  }

  @Post('admin/seller-settlements/:id/cancel')
  @HttpCode(200)
  @Roles('admin')
  async cancel(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.cancelSettlement(user, id, body, key) };
  }

  @Post('admin/seller-settlements/:id/reverse')
  @HttpCode(200)
  @Roles('admin')
  async reverse(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.reverseSettlement(user, id, body, key) };
  }

  @Post('admin/seller-payables/:id/debit-repayment')
  @HttpCode(200)
  @Roles('admin')
  async debitRepayment(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.finance.repaySellerDebit(user, id, body, key) };
  }

  @Get('admin/commission-rules')
  @Roles('admin')
  async commissionRules() {
    const data = await this.finance.listCommissionRules();
    return { data, meta: { count: data.length } };
  }

  @Post('admin/commission-rules')
  @HttpCode(201)
  @Roles('admin')
  async createCommissionRule(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.finance.createCommissionRule(user, body) };
  }

  @Get('admin/reports/seller-settlements')
  @Roles('admin')
  async report(@Query() query: Record<string, string | undefined>) {
    return { data: await this.finance.adminReport(query) };
  }
}
