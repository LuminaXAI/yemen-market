import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from './auth.guard';
import { AuthRequestContext, AuthService } from './auth.service';
import { AuthPrincipal } from './auth.types';
import { requestIpPrefix } from './security-shared';

function ctxOf(req: {
  headers: Record<string, unknown>;
  socket?: { remoteAddress?: string };
}): AuthRequestContext {
  const ua = req.headers['user-agent'];
  return {
    userAgent: typeof ua === 'string' ? ua : undefined,
    ipPrefix: requestIpPrefix(req),
  };
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /** طلب رمز تحقق تجريبي موسوم برقم هاتف يمني (لا SMS حقيقي بعد). */
  @Post('otp/request')
  @HttpCode(200)
  async requestOtp(@Body() body: unknown, @Req() req: never) {
    return { data: await this.authService.requestOtp(body, ctxOf(req)) };
  }

  /** التحقق من الرمز وإصدار JWT + Refresh؛ رقم جديد = عميل جديد. */
  @Post('otp/verify')
  @HttpCode(200)
  async verifyOtp(@Body() body: unknown, @Req() req: never) {
    return { data: await this.authService.verifyOtp(body, ctxOf(req)) };
  }

  /** تدوير Refresh وإصدار زوج رموز جديد في عائلة الجلسة نفسها. */
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Body() body: unknown, @Req() req: never) {
    return { data: await this.authService.refresh(body, ctxOf(req)) };
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async logout(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : undefined;
    return { data: await this.authService.logout(user, body, accessToken) };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async me(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.authService.me(user) };
  }

  /** الدفعة 23: جلساتي النشطة بوصف جهاز تقريبي آمن والحالية مميزة. */
  @Get('sessions')
  @UseGuards(AuthGuard)
  async sessions(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.authService.listSessions(user) };
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async revokeOthers(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.authService.revokeOtherSessions(user) };
  }

  @Post('sessions/revoke-all')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async revokeAll(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.authService.revokeAllSessions(user) };
  }

  @Post('sessions/:familyId/revoke')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async revokeOne(
    @CurrentUser() user: AuthPrincipal,
    @Param('familyId') familyId: string,
  ) {
    return { data: await this.authService.revokeSession(user, familyId) };
  }

  /** سجل تدقيق الهوية للإدارة فقط، وبلا أي رموز وهواتف مقنّعة. */
  @Get('audit')
  @Roles('admin')
  @UseGuards(AuthGuard, RolesGuard)
  async audit() {
    const data = await this.authService.listAudit();
    return { data, meta: { count: data.length } };
  }
}
