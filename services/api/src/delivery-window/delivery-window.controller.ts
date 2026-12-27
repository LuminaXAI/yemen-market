import {
  Body, Controller, HttpCode, Param, Patch, Post, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { DeliveryWindowService } from './delivery-window.service';

/** نافذة وملاحظة وتفضيل إعادة محاولة ونقطة لقاء وجاهزية طلب العميل وحده (72 و154 و158 و162 و164). */
@Controller('customer/orders')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class DeliveryWindowController {
  constructor(private readonly windows: DeliveryWindowService) {}

  @Patch(':id/delivery-window')
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.windows.updateMine(user, id, body) };
  }

  @Patch(':id/delivery-note')
  async updateNote(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.updateDeliveryNote(user, id, body),
    };
  }

  @Post(':id/meeting-point')
  @HttpCode(200)
  async updateMeetingPoint(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.updateMeetingPoint(user, id, body),
    };
  }

  @Post(':id/customer-ready')
  @HttpCode(200)
  async customerReady(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.signalCustomerReady(user, id, body),
    };
  }

  @Post(':id/wait-request')
  @HttpCode(200)
  async waitRequest(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.requestWait(user, id, body),
    };
  }

  @Post(':id/address-correction')
  @HttpCode(200)
  async correctAddress(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.correctAddress(user, id, body),
    };
  }

  @Post(':id/receipt-condition')
  @HttpCode(200)
  async receiptCondition(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.reportReceiptCondition(user, id, body),
    };
  }

  @Post(':id/cod-change-request')
  @HttpCode(200)
  async codChangeRequest(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.requestCodChange(user, id, body),
    };
  }

  @Post(':id/gift-message')
  @HttpCode(200)
  async giftMessage(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.updateGiftMessage(user, id, body),
    };
  }

  @Post(':id/substitution-preference')
  @HttpCode(200)
  async substitutionPreference(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.updateSubstitutionPreference(
        user, id, body),
    };
  }

  @Post(':id/contact-channel')
  @HttpCode(200)
  async contactChannel(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.updateContactChannel(user, id, body),
    };
  }

  @Post(':id/delivery-retry-preference')
  @HttpCode(200)
  async requestRetry(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.windows.requestDeliveryRetry(user, id, body),
    };
  }
}
