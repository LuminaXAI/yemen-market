import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { OnboardingTrainingService } from './onboarding-training.service';

/** الدفعة 40: تهيئة البائع وتدريبه — تقدمه وحده، مستندات وصفية فقط. */
@Controller('seller/onboarding')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerOnboardingTrainingController {
  constructor(private readonly onboarding: OnboardingTrainingService) {}

  @Get()
  async mine(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.onboarding.mine(user, 'seller') };
  }

  @Post('enroll')
  @HttpCode(200)
  async enroll(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.enroll(user, 'seller', body) };
  }

  @Post('documents/:requirementId')
  @HttpCode(200)
  async submitDocument(
    @CurrentUser() user: AuthPrincipal,
    @Param('requirementId') requirementId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.onboarding.submitDocument(
        user, 'seller', requirementId, body,
      ),
    };
  }

  @Post('lessons/:lessonId/complete')
  @HttpCode(200)
  async completeLesson(
    @CurrentUser() user: AuthPrincipal,
    @Param('lessonId') lessonId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.onboarding.completeLesson(user, 'seller', lessonId, body),
    };
  }

  @Post('quiz/submit')
  @HttpCode(200)
  async submitQuiz(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.submitQuiz(user, 'seller', body) };
  }

  @Post('submit')
  @HttpCode(200)
  async submit(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.submitEnrollment(user, 'seller', body) };
  }

  @Post('complete')
  @HttpCode(200)
  async complete(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.complete(user, 'seller', body) };
  }
}

/** الدفعة 40: تهيئة السائق وتدريبه — تقدمه وحده، مستندات وصفية فقط. */
@Controller('driver/onboarding')
@UseGuards(AuthGuard, RolesGuard)
@Roles('driver')
export class DriverOnboardingTrainingController {
  constructor(private readonly onboarding: OnboardingTrainingService) {}

  @Get()
  async mine(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.onboarding.mine(user, 'driver') };
  }

  @Post('enroll')
  @HttpCode(200)
  async enroll(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.enroll(user, 'driver', body) };
  }

  @Post('documents/:requirementId')
  @HttpCode(200)
  async submitDocument(
    @CurrentUser() user: AuthPrincipal,
    @Param('requirementId') requirementId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.onboarding.submitDocument(
        user, 'driver', requirementId, body,
      ),
    };
  }

  @Post('lessons/:lessonId/complete')
  @HttpCode(200)
  async completeLesson(
    @CurrentUser() user: AuthPrincipal,
    @Param('lessonId') lessonId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.onboarding.completeLesson(user, 'driver', lessonId, body),
    };
  }

  @Post('quiz/submit')
  @HttpCode(200)
  async submitQuiz(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.submitQuiz(user, 'driver', body) };
  }

  @Post('submit')
  @HttpCode(200)
  async submit(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.submitEnrollment(user, 'driver', body) };
  }

  @Post('complete')
  @HttpCode(200)
  async complete(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.onboarding.complete(user, 'driver', body) };
  }
}

/** الدفعة 40: إدارة تهيئة البائعين والسائقين — صلاحيات فرعية مصنّفة. */
@Controller('admin/onboarding')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminOnboardingTrainingController {
  constructor(private readonly onboarding: OnboardingTrainingService) {}

  @Get('tracks')
  async tracks() {
    return { data: await this.onboarding.adminTracks() };
  }

  @Patch('tracks/:id')
  async updateTrack(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.onboarding.adminUpdateTrack(user, id, body) };
  }

  @Get('report')
  async report(@Query() query: Record<string, unknown>) {
    return { data: await this.onboarding.adminReport(query) };
  }

  @Get('enrollments')
  async enrollments(@Query() query: Record<string, unknown>) {
    const data = await this.onboarding.adminEnrollments(query);
    return { data: data.enrollments, meta: data };
  }

  @Get('enrollments/:id')
  async enrollment(@Param('id') id: string) {
    return { data: await this.onboarding.adminEnrollment(id) };
  }

  @Post('enrollments/:id/documents/:submissionId/review')
  @HttpCode(200)
  async reviewDocument(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('submissionId') submissionId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.onboarding.adminReviewDocument(
        user, id, submissionId, body,
      ),
    };
  }

  @Post('enrollments/:id/approve')
  @HttpCode(200)
  async approve(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.onboarding.adminApprove(user, id, body) };
  }

  @Post('enrollments/:id/reject')
  @HttpCode(200)
  async reject(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.onboarding.adminReject(user, id, body) };
  }

  @Post('enrollments/:id/reset-quiz')
  @HttpCode(200)
  async resetQuiz(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.onboarding.adminResetQuiz(user, id, body) };
  }

  @Get('certificates')
  async certificates(@Query() query: Record<string, unknown>) {
    const data = await this.onboarding.adminCertificates(query);
    return { data: data.certificates, meta: data };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, unknown>) {
    const data = await this.onboarding.adminAudit(query);
    return { data: data.entries, meta: data };
  }
}
