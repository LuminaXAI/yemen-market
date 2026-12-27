import {
  Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put,
  Query, Req, Res, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { MAX_IMAGE_BYTES } from './image-processing';
import { ProductImagesService } from './product-images.service';

/** قراءة جسم ثنائي بحد صارم؛ انقطاع الاتصال لا يترك صورة جاهزة. */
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
          'IMAGE_TOO_LARGE',
          `حجم الصورة يتجاوز الحد الأقصى ${MAX_IMAGE_BYTES / (1024 * 1024)} ميغابايت`,
          `Image exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`,
        );
      }
      chunks.push(buf);
    }
  } catch (error) {
    if (error instanceof Error && 'getStatus' in error) throw error;
    throw bilingualError(
      HttpStatus.BAD_REQUEST,
      'UPLOAD_INTERRUPTED',
      'انقطع رفع الصورة، حاول مجدداً برابط رفع جديد',
      'Image upload was interrupted; retry with a new upload link',
    );
  }
  return Buffer.concat(chunks);
}

@Controller('seller/product-images')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerProductImagesController {
  constructor(private readonly service: ProductImagesService) {}

  @Post('upload-intent')
  async intent(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.createUploadIntent(user, body) };
  }

  @Get()
  async list(
    @CurrentUser() user: AuthPrincipal,
    @Query('productId') productId?: string,
    @Query('status') status?: string,
  ) {
    const data = await this.service.listSellerImages(user, { productId, status });
    return { data, meta: { count: data.length } };
  }

  @Post(':id/attach')
  @HttpCode(200)
  async attach(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.attach(user, id, body) };
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.deleteSellerImage(user, id) };
  }
}

/** الرفع نفسه برابط موقّع قصير؛ التوقيع يحمل المالك/المنتج/الحجم/النوع. */
@Controller('seller/product-images/upload')
export class SignedUploadController {
  constructor(private readonly service: ProductImagesService) {}

  @Put(':token')
  async upload(@Param('token') token: string, @Req() req: Request) {
    const buffer = await readRawBody(req);
    const data = await this.service.completeUpload(
      token,
      buffer,
      req.headers['content-type'],
    );
    return { data };
  }
}

@Controller('seller/products')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerProductImageOrderController {
  constructor(private readonly service: ProductImagesService) {}

  @Post(':id/images/reorder')
  @HttpCode(200)
  async reorder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const data = await this.service.reorder(user, id, body);
    return { data, meta: { count: data.length } };
  }
}

@Controller('admin/product-images')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminProductImagesController {
  constructor(private readonly service: ProductImagesService) {}

  @Get()
  async list(
    @Query('productId') productId?: string,
    @Query('sellerId') sellerId?: string,
    @Query('status') status?: string,
  ) {
    const data = await this.service.listAdminImages({ productId, sellerId, status });
    return { data, meta: { count: data.length } };
  }

  @Post('cleanup')
  @HttpCode(200)
  async cleanup(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.cleanup(user) };
  }

  @Get(':id/audit')
  async audit(@Param('id') id: string) {
    const data = await this.service.adminAudit(id);
    return { data, meta: { count: data.length } };
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.deleteAdminImage(user, id, body) };
  }
}

/** عرض موقّع فقط؛ لا مسار عام لملفات التخزين ولا حاوية عامة. */
@Controller('product-images')
export class ProductImageContentController {
  constructor(private readonly service: ProductImagesService) {}

  @Get(':id/content')
  async content(
    @Param('id') id: string,
    @Query('token') token: string,
    @Query('variant') variant: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, mimeType, filename } = await this.service.getContent(
      id,
      token ?? '',
      variant,
    );
    res
      .status(200)
      .set({
        'content-type': mimeType,
        'content-length': String(buffer.length),
        'content-disposition': `inline; filename="${filename}"`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, max-age=600',
      })
      .send(buffer);
  }
}
