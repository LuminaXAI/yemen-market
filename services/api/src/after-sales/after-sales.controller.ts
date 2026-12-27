import {
  Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param,
  Patch, Post, Put, Query, Req, Res, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { MAX_IMAGE_BYTES } from '../product-images/image-processing';
import { AfterSalesService } from './after-sales.service';
import { ReturnPickupService } from './return-pickup.service';

/** قراءة جسم ثنائي بحد صارم لرفع الأدلة الموقّع. */
async function readRawBody(req: Request): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      total += buf.length;
      if (total > MAX_IMAGE_BYTES) {
        throw bilingualError(
          HttpStatus.PAYLOAD_TOO_LARGE,
          'EVIDENCE_TOO_LARGE',
          `حجم الدليل يتجاوز الحد الأقصى ${MAX_IMAGE_BYTES / (1024 * 1024)} ميغابايت`,
          `Evidence exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`,
        );
      }
      chunks.push(buf);
    }
  } catch (error) {
    if (error instanceof Error && 'getStatus' in error) throw error;
    throw bilingualError(
      HttpStatus.BAD_REQUEST,
      'EVIDENCE_UPLOAD_INTERRUPTED',
      'انقطع رفع الدليل؛ حاول مجدداً برابط رفع جديد',
      'Evidence upload was interrupted; retry with a new upload link',
    );
  }
  return Buffer.concat(chunks);
}

/** مراجعات منتج منشورة ومتوسطها: قراءة عامة بلا بيانات حساسة. */
@Controller()
export class PublicReviewsController {
  constructor(private readonly afterSales: AfterSalesService) {}

  @Get('catalog/products/:id/reviews')
  async productReviews(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.afterSales.listPublicReviews(id, query) };
  }
}

/**
 * ما بعد البيع (الدفعة 13): عميل يراجع ويفتح منازعة وإرجاعاً
 * ويتابع، بائع يرد على قضايا منتجاته فقط ولا يحسم نزاعه ولا
 * يحذف مراجعة، وإدارة تخفي وتحسم وتفحص وتعتمد وتنفذ بفصل
 * أشخاص قدر الإمكان. سائق ممنوع من كل هذه المسارات.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class AfterSalesController {
  constructor(
    private readonly afterSales: AfterSalesService,
    private readonly returnPickup: ReturnPickupService,
  ) {}

  // سياسة
  @Get('after-sales/policy')
  @Roles('customer', 'seller', 'admin')
  async policy() {
    return { data: await this.afterSales.getPolicy() };
  }

  @Patch('admin/after-sales/policy')
  @Roles('admin')
  async updatePolicy(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.afterSales.updatePolicy(user, body) };
  }

  // مراجعات
  @Post('customer/reviews')
  @HttpCode(201)
  @Roles('customer')
  async createReview(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.afterSales.createReview(user, body) };
  }

  @Get('customer/reviews')
  @Roles('customer')
  async myReviews(@CurrentUser() user: AuthPrincipal) {
    const data = await this.afterSales.listMyReviews(user);
    return { data, meta: { count: data.length } };
  }

  @Patch('customer/reviews/:id')
  @Roles('customer')
  async editReview(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.editReview(user, id, body) };
  }

  // الدفعة 65: تصويت «مفيد» — عميل فقط، صوت واحد، بلا ذات.
  @Post('customer/reviews/:id/helpful')
  @HttpCode(200)
  @Roles('customer')
  async voteHelpful(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.setReviewHelpfulVote(user, id, body, true) };
  }

  // الدفعة 135: إلغاء كل تصويتات «مفيد» للعميل.
  @Delete('customer/reviews/helpful-votes')
  @HttpCode(200)
  @Roles('customer')
  async unvoteAllHelpful(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.removeAllHelpfulVotes(user, body) };
  }

  // الدفعة 139: حذف العميل كل مراجعاته حذفاً ناعماً.
  @Delete('customer/reviews')
  @HttpCode(200)
  @Roles('customer')
  async deleteAllReviews(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.deleteAllMyReviews(user, body) };
  }

  // الدفعة 136: حذف العميل لمراجعته حذفاً ناعماً.
  @Delete('customer/reviews/:id')
  @HttpCode(200)
  @Roles('customer')
  async deleteReview(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.deleteReview(user, id, body) };
  }

  @Delete('customer/reviews/:id/helpful')
  @Roles('customer')
  async unvoteHelpful(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.setReviewHelpfulVote(user, id, body, false) };
  }

  @Get('customer/products/:id/review-helpful-votes')
  @Roles('customer')
  async myHelpfulVotes(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return {
      data: await this.afterSales.listMyHelpfulVotesForProduct(user, id),
    };
  }

  @Get('seller/reviews')
  @Roles('seller')
  async sellerReviews(@CurrentUser() user: AuthPrincipal) {
    const data = await this.afterSales.listSellerReviews(user);
    return { data, meta: { count: data.length } };
  }

  // الدفعة 86: رد بائع واحد على مراجعة منشورة لمنتجه وتعديله.
  @Put('seller/reviews/:id/reply')
  @Roles('seller')
  async replyToReview(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.replyToReview(user, id, body) };
  }

  // الدفعة 133: حذف كل ردود البائع على مراجعاته المنشورة.
  @Delete('seller/reviews/replies')
  @HttpCode(200)
  @Roles('seller')
  async deleteAllReviewReplies(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.deleteAllReviewReplies(user, body) };
  }

  // الدفعة 88: حذف بائع المنتج لرده على مراجعة موثقة.
  @Delete('seller/reviews/:id/reply')
  @Roles('seller')
  async deleteReviewReply(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.deleteReviewReply(user, id, body) };
  }

  @Post('reviews/:id/report')
  @HttpCode(201)
  @Roles('customer', 'seller')
  async reportReview(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.reportReview(user, id, body) };
  }

  @Get('admin/reviews')
  @Roles('admin')
  async adminReviews(@Query() query: Record<string, string | undefined>) {
    const data = await this.afterSales.listAdminReviews(query);
    return { data, meta: { count: data.length } };
  }

  @Post('admin/reviews/:id/hide')
  @HttpCode(200)
  @Roles('admin')
  async hideReview(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.hideReview(user, id, body) };
  }

  @Post('admin/reviews/:id/restore')
  @HttpCode(200)
  @Roles('admin')
  async restoreReview(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.restoreReview(user, id, body) };
  }

  @Get('admin/review-reports')
  @Roles('admin')
  async reviewReports(@Query() query: Record<string, string | undefined>) {
    const data = await this.afterSales.listAdminReviewReports(query);
    return { data, meta: { count: data.length } };
  }

  @Post('admin/review-reports/:id/action')
  @HttpCode(200)
  @Roles('admin')
  async actionReport(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.decideReviewReport(user, id, body, true) };
  }

  @Post('admin/review-reports/:id/dismiss')
  @HttpCode(200)
  @Roles('admin')
  async dismissReport(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.decideReviewReport(user, id, body, false) };
  }

  // منازعات
  @Post('customer/disputes')
  @HttpCode(201)
  @Roles('customer')
  async createDispute(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.createDispute(user, body, key) };
  }

  @Get('customer/disputes')
  @Roles('customer')
  async customerDisputes(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listDisputes(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('customer/disputes/:id')
  @Roles('customer')
  async customerDispute(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.afterSales.getDispute(user, id) };
  }

  @Post('customer/disputes/:id/messages')
  @HttpCode(201)
  @Roles('customer')
  async customerDisputeMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.addDisputeMessage(user, id, body) };
  }

  @Post('customer/disputes/:id/withdraw')
  @HttpCode(200)
  @Roles('customer')
  async withdrawDispute(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionDispute(user, id, body, 'withdraw', key) };
  }

  @Get('seller/disputes')
  @Roles('seller')
  async sellerDisputes(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listDisputes(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('seller/disputes/:id')
  @Roles('seller')
  async sellerDispute(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.afterSales.getDispute(user, id) };
  }

  @Post('seller/disputes/:id/messages')
  @HttpCode(201)
  @Roles('seller')
  async sellerDisputeMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.addDisputeMessage(user, id, body) };
  }

  @Get('admin/disputes')
  @Roles('admin')
  async adminDisputes(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listDisputes(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('admin/disputes/:id')
  @Roles('admin')
  async adminDispute(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.afterSales.getDispute(user, id) };
  }

  @Post('admin/disputes/:id/messages')
  @HttpCode(201)
  @Roles('admin')
  async adminDisputeMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.addDisputeMessage(user, id, body) };
  }

  @Post('admin/disputes/:id/start-review')
  @HttpCode(200)
  @Roles('admin')
  async startReview(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionDispute(user, id, body, 'start_review', key) };
  }

  @Post('admin/disputes/:id/request-customer')
  @HttpCode(200)
  @Roles('admin')
  async requestCustomer(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionDispute(user, id, body, 'request_customer', key) };
  }

  @Post('admin/disputes/:id/request-seller')
  @HttpCode(200)
  @Roles('admin')
  async requestSeller(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionDispute(user, id, body, 'request_seller', key) };
  }

  @Post('admin/disputes/:id/resolve')
  @HttpCode(200)
  @Roles('admin')
  async resolveDispute(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionDispute(user, id, body, 'resolve', key) };
  }

  @Post('admin/disputes/:id/reject')
  @HttpCode(200)
  @Roles('admin')
  async rejectDispute(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionDispute(user, id, body, 'reject', key) };
  }

  @Post('admin/disputes/:id/close')
  @HttpCode(200)
  @Roles('admin')
  async closeDispute(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionDispute(user, id, body, 'close', key) };
  }

  // إرجاعات
  @Post('customer/returns')
  @HttpCode(201)
  @Roles('customer')
  async createReturn(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.createReturn(user, body, key) };
  }

  @Get('customer/returns')
  @Roles('customer')
  async customerReturns(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listReturns(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('customer/returns/:id')
  @Roles('customer')
  async customerReturn(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.afterSales.getReturn(user, id) };
  }

  @Post('customer/returns/:id/cancel')
  @HttpCode(200)
  @Roles('customer')
  async cancelReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'cancel', key) };
  }

  @Get('seller/returns')
  @Roles('seller')
  async sellerReturns(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listReturns(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('seller/returns/:id')
  @Roles('seller')
  async sellerReturn(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.afterSales.getReturn(user, id) };
  }

  @Post('seller/returns/:id/approve')
  @HttpCode(200)
  @Roles('seller')
  async sellerApproveReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'approve', key) };
  }

  @Post('seller/returns/:id/reject')
  @HttpCode(200)
  @Roles('seller')
  async sellerRejectReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'reject', key) };
  }

  @Post('seller/returns/:id/receive-for-inspection')
  @HttpCode(200)
  @Roles('seller')
  async sellerReceiveReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.sellerReceive(user, id, body, key) };
  }

  @Post('seller/returns/:id/inspect')
  @HttpCode(200)
  @Roles('seller')
  async sellerInspectReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'inspect', key) };
  }

  // استلام إرجاع ميداني (الدفعة 20)
  @Get('returns/:id/pickup')
  @Roles('customer', 'seller', 'admin')
  async returnPickupForReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.returnPickup.getForReturn(user, id) };
  }

  @Post('admin/returns/:id/assign-pickup')
  @HttpCode(201)
  @Roles('admin')
  async assignPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.assign(user, id, body, key) };
  }

  @Post('admin/returns/:id/reassign-pickup')
  @HttpCode(201)
  @Roles('admin')
  async reassignPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.reassign(user, id, body, key) };
  }

  @Post('admin/returns/:id/pickup-fee-cash')
  @HttpCode(200)
  @Roles('admin')
  async pickupFeeCash(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.recordFeeCash(user, id, body, key) };
  }

  @Get('admin/return-pickups')
  @Roles('admin')
  async adminPickups(@Query() query: Record<string, string | undefined>) {
    const data = await this.returnPickup.listAdmin(query);
    return { data, meta: { count: data.length } };
  }

  @Get('admin/return-pickups/:id')
  @Roles('admin')
  async adminPickup(@Param('id') id: string) {
    return { data: await this.returnPickup.getAdmin(id) };
  }

  @Post('admin/return-pickups/:id/cancel-assignment')
  @HttpCode(200)
  @Roles('admin')
  async cancelPickupAssignment(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.cancelAssignment(user, id, body, key) };
  }

  @Post('admin/return-pickups/:id/reschedule')
  @HttpCode(200)
  @Roles('admin')
  async reschedulePickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.reschedule(user, id, body, key) };
  }

  @Post('admin/return-pickups/:id/regenerate-code')
  @HttpCode(200)
  @Roles('admin')
  async adminRegeneratePickupCode(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.regenerateCode(user, id, body, key) };
  }

  @Post('admin/return-pickups/:id/override-collect')
  @HttpCode(200)
  @Roles('admin')
  async overrideCollectPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.adminOverrideCollect(user, id, body, key) };
  }

  @Post('admin/return-pickups/:id/fee-remitted')
  @HttpCode(200)
  @Roles('admin')
  async pickupFeeRemitted(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.feeRemitted(user, id, body, key) };
  }

  @Get('driver/return-pickups')
  @Roles('driver')
  async driverPickups(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.returnPickup.listDriver(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('driver/return-pickups/:id')
  @Roles('driver')
  async driverPickup(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.returnPickup.getDriver(user, id) };
  }

  @Post('driver/return-pickups/:id/accept')
  @HttpCode(200)
  @Roles('driver')
  async driverAcceptPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.driverAction(user, id, 'accept', body, key) };
  }

  @Post('driver/return-pickups/:id/reject')
  @HttpCode(200)
  @Roles('driver')
  async driverRejectPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.driverAction(user, id, 'reject', body, key) };
  }

  @Post('driver/return-pickups/:id/on-the-way')
  @HttpCode(200)
  @Roles('driver')
  async driverOnTheWayPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.driverAction(user, id, 'on_the_way', body, key) };
  }

  @Post('driver/return-pickups/:id/arrived')
  @HttpCode(200)
  @Roles('driver')
  async driverArrivedPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.driverAction(user, id, 'arrived', body, key) };
  }

  @Post('driver/return-pickups/:id/fail')
  @HttpCode(200)
  @Roles('driver')
  async driverFailPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.driverAction(user, id, 'fail', body, key) };
  }

  @Post('driver/return-pickups/:id/collect')
  @HttpCode(200)
  @Roles('driver')
  async driverCollectPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.driverAction(user, id, 'collect', body, key) };
  }

  @Post('driver/return-pickups/:id/handover')
  @HttpCode(200)
  @Roles('driver')
  async driverHandoverPickup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.driverAction(user, id, 'handover', body, key) };
  }

  @Post('driver/return-pickups/:id/evidence/upload-intent')
  @HttpCode(201)
  @Roles('driver')
  async driverPickupEvidenceIntent(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.createEvidenceIntent(user, 'return_pickup', id, body) };
  }

  @Post('customer/return-pickups/:id/regenerate-code')
  @HttpCode(200)
  @Roles('customer')
  async customerRegeneratePickupCode(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.returnPickup.regenerateCode(user, id, body, key) };
  }

  @Get('admin/returns')
  @Roles('admin')
  async adminReturns(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listReturns(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('admin/returns/:id')
  @Roles('admin')
  async adminReturn(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.afterSales.getReturn(user, id) };
  }

  @Post('admin/returns/:id/approve')
  @HttpCode(200)
  @Roles('admin')
  async adminApproveReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'approve', key) };
  }

  @Post('admin/returns/:id/reject')
  @HttpCode(200)
  @Roles('admin')
  async adminRejectReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'reject', key) };
  }

  @Post('admin/returns/:id/pickup-pending')
  @HttpCode(200)
  @Roles('admin')
  async pickupPending(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'pickup_pending', key) };
  }

  @Post('admin/returns/:id/received')
  @HttpCode(200)
  @Roles('admin')
  async receivedReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'received', key) };
  }

  @Post('admin/returns/:id/inspect')
  @HttpCode(200)
  @Roles('admin')
  async inspectReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'inspect', key) };
  }

  @Post('admin/returns/:id/complete')
  @HttpCode(200)
  @Roles('admin')
  async completeReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'complete', key) };
  }

  @Post('admin/returns/:id/cancel')
  @HttpCode(200)
  @Roles('admin')
  async adminCancelReturn(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.transitionReturn(user, id, body, 'cancel', key) };
  }

  // أدلة
  @Post('disputes/:id/evidence/upload-intent')
  @HttpCode(201)
  @Roles('customer', 'seller', 'admin')
  async disputeEvidenceIntent(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.createEvidenceIntent(user, 'dispute', id, body) };
  }

  @Post('returns/:id/evidence/upload-intent')
  @HttpCode(201)
  @Roles('customer', 'seller', 'admin')
  async returnEvidenceIntent(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.afterSales.createEvidenceIntent(user, 'return', id, body) };
  }

  // استردادات
  @Post('admin/returns/:id/refunds')
  @HttpCode(201)
  @Roles('admin')
  async createRefund(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.createRefundForReturn(user, id, body, key) };
  }

  @Get('customer/refunds')
  @Roles('customer')
  async customerRefunds(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listRefunds(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('seller/refunds')
  @Roles('seller')
  async sellerRefunds(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listRefunds(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('admin/refunds')
  @Roles('admin')
  async adminRefunds(
    @CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.afterSales.listRefunds(user, query);
    return { data, meta: { count: data.length } };
  }

  @Get('admin/refunds/:id')
  @Roles('admin')
  async adminRefund(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.afterSales.getRefund(user, id) };
  }

  @Post('admin/refunds/:id/approve')
  @HttpCode(200)
  @Roles('admin')
  async approveRefund(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.approveRefund(user, id, body, key) };
  }

  @Post('admin/refunds/:id/reject')
  @HttpCode(200)
  @Roles('admin')
  async rejectRefund(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.rejectRefund(user, id, body, key) };
  }

  @Post('admin/refunds/:id/execute')
  @HttpCode(200)
  @Roles('admin')
  async executeRefund(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.afterSales.executeRefund(user, id, body, key) };
  }

  @Get('admin/reports/after-sales')
  @Roles('admin')
  async afterSalesReport() {
    return { data: await this.afterSales.adminReport() };
  }
}

/** رفع دليل برابط موقّع قصير؛ التوقيع هو التفويض. */
@Controller('after-sales-evidence/upload')
export class SignedEvidenceUploadController {
  constructor(private readonly afterSales: AfterSalesService) {}

  @Put(':token')
  async upload(@Param('token') token: string, @Req() req: Request) {
    const buffer = await readRawBody(req);
    const data = await this.afterSales.completeEvidenceUpload(
      token, buffer, req.headers['content-type'],
    );
    return { data };
  }
}

/** عرض دليل خاص برابط موقّع قصير فقط؛ لا مسار عام ولا مفتاح تخزين. */
@Controller('after-sales-evidence')
export class EvidenceContentController {
  constructor(private readonly afterSales: AfterSalesService) {}

  @Get(':id/content')
  async content(
    @Param('id') id: string,
    @Query('token') token: string,
    @Res() res: Response,
  ): Promise<void> {
    const { data, mimeType } = await this.afterSales.getEvidenceContent(id, token ?? '');
    res
      .status(HttpStatus.OK)
      .setHeader('Content-Type', mimeType)
      .setHeader('Content-Length', String(data.length))
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .send(data);
  }
}
