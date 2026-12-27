import {
  Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { ProductQuestionsService } from './product-questions.service';

/** أسئلة مجابة غير مخفية على صفحة منتج عام: قراءة بلا مصادقة. */
@Controller()
export class PublicProductQuestionsController {
  constructor(private readonly service: ProductQuestionsService) {}

  @Get('catalog/products/:id/questions')
  async publicQuestions(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.service.listPublic(id, query) };
  }
}

/**
 * الدفعة 56 — أسئلة المنتج قبل الشراء: عميل يسأل ويعدّل/يحذف
 * قبل الإجابة ويتابع أسئلته، بائع المنتج وحده يجيب ويعدّل
 * إجابته، بلاغ عميل/بائع، وإشراف إدارة بصلاحيات support
 * المصنفة خادمياً (إخفاء/استعادة/حسم بلاغ بسبب موثق).
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class ProductQuestionsController {
  constructor(private readonly service: ProductQuestionsService) {}

  @Post('customer/product-questions')
  @HttpCode(201)
  @Roles('customer')
  async create(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.createQuestion(user, body) };
  }

  @Get('customer/product-questions')
  @Roles('customer')
  async mine(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.service.listMine(user, query) };
  }

  @Patch('customer/product-questions/:id')
  @Roles('customer')
  async editMine(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.editQuestion(user, id, body) };
  }

  /** الدفعة 113: حذف كل أسئلتي المعلقة قبل الإجابة. */
  @Delete('customer/product-questions/pending')
  @HttpCode(200)
  @Roles('customer')
  async deleteAllPending(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return {
      data: await this.service.deleteAllPendingQuestions(user, body),
    };
  }

  @Delete('customer/product-questions/:id')
  @HttpCode(200)
  @Roles('customer')
  async deleteMine(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.deleteQuestion(user, id, body) };
  }

  @Get('seller/product-questions')
  @Roles('seller')
  async sellerList(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.service.listSeller(user, query) };
  }

  @Post('seller/product-questions/:id/answer')
  @HttpCode(201)
  @Roles('seller')
  async answer(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.answer(user, id, body) };
  }

  @Patch('seller/product-questions/:id/answer')
  @Roles('seller')
  async editAnswer(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.editAnswer(user, id, body) };
  }

  // الدفعة 134: حذف كل إجاباتي على أسئلة منتجاتي.
  @Delete('seller/product-questions/answers')
  @HttpCode(200)
  @Roles('seller')
  async deleteAllAnswers(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.deleteAllAnswers(user, body) };
  }

  // الدفعة 93: حذف إجابتي على سؤال منتجي بعدم تكرار.
  @Delete('seller/product-questions/:id/answer')
  @HttpCode(200)
  @Roles('seller')
  async deleteAnswer(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.deleteAnswer(user, id, body) };
  }

  @Post('product-questions/:id/report')
  @HttpCode(201)
  @Roles('customer', 'seller')
  async report(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.report(user, id, body) };
  }

  @Get('admin/product-questions')
  @Roles('admin')
  async adminList(@Query() query: Record<string, string | undefined>) {
    return { data: await this.service.listAdmin(query) };
  }

  @Post('admin/product-questions/:id/hide')
  @HttpCode(200)
  @Roles('admin')
  async hide(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.hide(user, id, body) };
  }

  @Post('admin/product-questions/:id/restore')
  @HttpCode(200)
  @Roles('admin')
  async restore(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.restore(user, id, body) };
  }

  @Get('admin/product-question-reports')
  @Roles('admin')
  async adminReports(@Query() query: Record<string, string | undefined>) {
    return { data: await this.service.listAdminReports(query) };
  }

  @Post('admin/product-question-reports/:id/action')
  @HttpCode(200)
  @Roles('admin')
  async actionReport(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.decideReport(user, id, body, true) };
  }

  @Post('admin/product-question-reports/:id/dismiss')
  @HttpCode(200)
  @Roles('admin')
  async dismissReport(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.service.decideReport(user, id, body, false) };
  }
}
