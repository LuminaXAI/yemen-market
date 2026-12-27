import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SavedListsService } from './saved-lists.service';

/**
 * الدفعة 59 — قوائم تسوق العميل المحفوظة والحفظ لاحقاً: خاصة
 * بالعميل المسجل وحده، قائمة غيره 404 وأدوار خاطئة 403 وبلا
 * جلسة 401. الدفعة 63 تضيف مشاركة خاصة برابط منتهٍ قابل
 * للإلغاء والتدوير يديره المالك وحده، ومعاينة رابط آمنة
 * للزائر/المسجل ونسخاً لقائمة الناسخ، بلا جعل القائمة عامة.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class SavedListsController {
  constructor(private readonly savedLists: SavedListsService) {}

  @Get('customer/saved-lists')
  async overview(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.savedLists.overview(user) };
  }

  @Post('customer/saved-lists')
  async create(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.savedLists.createList(user, body) };
  }

  @Get('customer/saved-lists/:id')
  async detail(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.savedLists.detail(user, id) };
  }

  @Patch('customer/saved-lists/:id')
  async rename(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.savedLists.renameList(user, id, body) };
  }

  /** الدفعة 107: حذف كل قائمي غير الافتراضية. */
  @Delete('customer/saved-lists')
  @HttpCode(200)
  async removeAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.savedLists.deleteAllLists(user, body) };
  }

  @Delete('customer/saved-lists/:id')
  async remove(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.savedLists.deleteList(user, id) };
  }

  @Post('customer/saved-lists/:id/duplicate')
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.duplicateList(user, id, body),
    };
  }

  @Post('customer/saved-lists/:id/merge')
  async merge(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.mergeList(user, id, body),
    };
  }

  /** الدفعة 89: نسخ مفضلتي كلها إلى قائمة أملكها. */
  @Post('customer/favorites/copy-to-saved-list')
  @HttpCode(200)
  async copyFavorites(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyFavoritesToList(user, body),
    };
  }

  /** الدفعة 114: نسخ قائمتي كاملة إلى مفضلتي دون مساس بها. */
  @Post('customer/saved-lists/:id/copy-to-favorites')
  @HttpCode(200)
  async copyToFavorites(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyListToFavorites(user, id, body),
    };
  }

  /** الدفعة 115: نسخ سلتي كلها إلى مفضلتي دون مساس بالسلة. */
  @Post('customer/cart/copy-to-favorites')
  @HttpCode(200)
  async copyCartToFavorites(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyCartToFavorites(user, body),
    };
  }

  /** الدفعة 119: نسخ مقارنتي كلها إلى مفضلتي دون مساس بها. */
  @Post('customer/compare/copy-to-favorites')
  @HttpCode(200)
  async copyCompareToFavorites(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyCompareToFavorites(user, body),
    };
  }

  /** الدفعة 120: نسخ شاهدته مؤخراً كله إلى مفضلتي دون مساس به. */
  @Post('customer/recently-viewed/copy-to-favorites')
  @HttpCode(200)
  async copyRecentlyViewedToFavorites(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyRecentlyViewedToFavorites(
        user, body),
    };
  }

  /** الدفعة 121: نسخ مفضلتي كلها إلى مقارنتي دون مساس بها. */
  @Post('customer/favorites/copy-to-compare')
  @HttpCode(200)
  async copyFavoritesToCompare(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyFavoritesToCompare(user, body),
    };
  }

  /** الدفعة 124: نسخ سلتي كلها إلى مقارنتي دون مساس بالسلة. */
  @Post('customer/cart/copy-to-compare')
  @HttpCode(200)
  async copyCartToCompare(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyCartToCompare(user, body),
    };
  }

  /** الدفعة 127: نسخ شاهدته مؤخراً كله إلى مقارنتي دون مساس به. */
  @Post('customer/recently-viewed/copy-to-compare')
  @HttpCode(200)
  async copyRecentlyViewedToCompare(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.savedLists.copyRecentlyViewedToCompare(user, body) };
  }

  /** الدفعة 128: نسخ قائمتي كاملة إلى مقارنتي دون مساس بها. */
  @Post('customer/saved-lists/:id/copy-to-compare')
  @HttpCode(200)
  async copyListToCompare(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.savedLists.copyListToCompare(user, id, body) };
  }

  /** الدفعة 95: نسخ سلتي كلها إلى قائمة أملكها دون مساس بالسلة. */
  @Post('customer/cart/copy-to-saved-list')
  @HttpCode(200)
  async copyCart(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyCartToList(user, body),
    };
  }

  /** الدفعة 98: نسخ مقارنتي كلها إلى قائمة أملكها دون مساس بها. */
  @Post('customer/compare/copy-to-saved-list')
  @HttpCode(200)
  async copyCompare(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyCompareToList(user, body),
    };
  }

  /** الدفعة 109: نسخ شاهدته مؤخراً كله إلى قائمة دون مساس به. */
  @Post('customer/recently-viewed/copy-to-saved-list')
  @HttpCode(200)
  async copyRecentlyViewed(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.copyRecentlyViewedToList(user, body),
    };
  }

  /** الدفعة 100: إضافة مقارنتي كلها إلى سلتي دون مساس بها. */
  @Post('customer/compare/add-to-cart')
  @HttpCode(200)
  async addCompareToCart(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.addCompareToCart(user, body),
    };
  }

  /** الدفعة 103: إضافة مفضلتي كلها إلى سلتي دون مساس بها. */
  @Post('customer/favorites/add-to-cart')
  @HttpCode(200)
  async addFavoritesToCart(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.addFavoritesToCart(user, body),
    };
  }

  /** الدفعة 108: إضافة شاهدته مؤخراً كله إلى سلتي دون مساس به. */
  @Post('customer/recently-viewed/add-to-cart')
  @HttpCode(200)
  async addRecentlyViewedToCart(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.addRecentlyViewedToCart(user, body),
    };
  }

  @Post('customer/saved-lists/:id/items')
  async addItem(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.savedLists.addItem(user, id, body) };
  }

  @Patch('customer/saved-lists/:id/items/:productId/:variantId')
  async updateItem(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.updateItemQuantity(
        user, id, productId, variantId, body,
      ),
    };
  }

  @Delete('customer/saved-lists/:id/items/:productId/:variantId')
  async removeItem(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
  ) {
    return {
      data: await this.savedLists.removeItem(user, id, productId, variantId),
    };
  }

  @Post('customer/saved-lists/:id/items/:productId/:variantId/move')
  @HttpCode(200)
  async moveItem(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.moveItem(
        user, id, productId, variantId, body,
      ),
    };
  }

  /**
   * نقل سطر سلة ذرياً إلى الحفظ لاحقاً (افتراضية كسولة) أو قائمة
   * محددة؛ مفتاح عدم تكرار اختياري في الجسم.
   */
  @Post('cart/items/:productId/:variantId/save-for-later')
  @HttpCode(200)
  async saveForLater(
    @CurrentUser() user: AuthPrincipal,
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.saveForLater(user, productId, variantId, body),
    };
  }

  /**
   * إضافة كل القائمة أو أسطر منها إلى السلة بنتيجة لكل سطر؛
   * الإبقاء افتراضياً والنقل الصريح يحذف ما أُضيف كاملاً فقط.
   */
  @Post('customer/saved-lists/:id/add-to-cart')
  @HttpCode(200)
  async addToCart(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.savedLists.addToCart(user, id, body) };
  }

  /** الدفعة 66: تصدير قائمتي CSV أو صفحة طباعة، للمالك وحده. */
  @Get('customer/saved-lists/:id/export')
  async exportList(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const file = await this.savedLists.exportList(user, id, query);
    res.status(200);
    res.setHeader('content-type', file.contentType);
    res.setHeader(
      'content-disposition',
      `${file.disposition}; filename="${file.filename}"`,
    );
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(file.body);
  }

  /** روابط مشاركة قائمتي: حالة/انتهاء فقط، بلا رابط خام أبداً. */
  @Get('customer/saved-lists/:id/share-links')
  async shareLinks(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.savedLists.listShareLinks(user, id) };
  }

  /** الدفعة 110: إلغاء كل روابط مشاركة قوائمي مع بقاء القوائم. */
  @Post('customer/saved-lists/share-links/revoke-all')
  @HttpCode(200)
  async revokeAllShareLinks(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.revokeAllShareLinks(user, body),
    };
  }

  /** إنشاء رابط مشاركة منتهٍ؛ الخام يظهر في هذه الاستجابة مرة واحدة. */
  @Post('customer/saved-lists/:id/share-links')
  async createShareLink(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.savedLists.createShareLink(user, id, body) };
  }

  /** إلغاء فوري لرابط مشاركة قائمتي. */
  @Delete('customer/saved-lists/:id/share-links/:linkId')
  async revokeShareLink(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('linkId') linkId: string,
  ) {
    return {
      data: await this.savedLists.revokeShareLink(user, id, linkId),
    };
  }

  /** تدوير رابط: جديد يظهر مرة واحدة والقديم يبطل ذرياً. */
  @Post('customer/saved-lists/:id/share-links/:linkId/rotate')
  @HttpCode(200)
  async rotateShareLink(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('linkId') linkId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.savedLists.rotateShareLink(user, id, linkId, body),
    };
  }

  /** نسخ أسطر رابط مشاركة إلى قائمة جديدة أو قائمة أملكها. */
  @Post('customer/shared-saved-lists/:token/copy')
  @HttpCode(200)
  async copySharedList(
    @CurrentUser() user: AuthPrincipal,
    @Param('token') token: string,
    @Body() body: unknown,
  ) {
    return { data: await this.savedLists.copySharedList(user, token, body) };
  }
}

/**
 * الدفعة 63 — معاينة رابط مشاركة قائمة للزائر/المسجل بلا جلسة:
 * اسم القائمة وأسطرها الآمنة فقط، وانتهاء/إلغاء/رابط غير صحيح
 * 404 موحد بلا تسريب وجود القائمة أو مالكها.
 */
@Controller()
export class SharedSavedListsController {
  constructor(private readonly savedLists: SavedListsService) {}

  @Get('shared-saved-lists/:token')
  async preview(@Param('token') token: string) {
    return { data: await this.savedLists.previewSharedList(token) };
  }
}
