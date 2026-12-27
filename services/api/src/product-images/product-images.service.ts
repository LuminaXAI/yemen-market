import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  ALLOWED_IMAGE_MIME,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_PRODUCT,
  processProductImage,
} from './image-processing';
import { ImageSigningService, ImageVariantName } from './image-signing';
import { STORAGE_ADAPTER, StorageAdapter } from './storage.adapter';

/**
 * دورة حياة صور المنتجات (الدفعة 10):
 * نية رفع موقّعة (مالك/منتج/حجم/نوع/انتهاء) ← ملف في الحجر ←
 * فحص توقيع وبنية وفك ترميز وإعادة ترميز مجرّدة من EXIF ونسخ
 * محسنة ← ترقية لمفاتيح مولّدة خادمياً وربط ذري بمنتج البائع أو
 * بقاء pending بمهلة تنظيف. الحذف منطقي أولاً ثم حذف ملف مسجّل
 * قابل لإعادة المحاولة، فلا ملف يتيم بلا سجل ولا ready بلا ملف.
 */

export interface ProductImageView {
  id: string;
  productId: string | null;
  sellerId: string | null;
  status: string;
  url?: string;
  variants?: { thumb: string; medium: string; large: string };
  storageKey?: string;
  altAr?: string;
  altEn?: string;
  isDemo: boolean;
  mimeType?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  sortOrder: number;
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
  fileDeletionPending?: boolean;
}

type ImageRow = Prisma.ProductImageGetPayload<Record<string, never>>;

const MAX_PENDING_PER_SELLER = 30;

function bad(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}
function notFound() {
  return bad('IMAGE_NOT_FOUND', 'الصورة غير موجودة', 'Image not found', HttpStatus.NOT_FOUND);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function rejectUnknown(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}

@Injectable()
export class ProductImagesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProductImagesService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
    private readonly signing: ImageSigningService,
  ) {}

  onModuleInit(): void {
    if (process.env.PRODUCT_IMAGE_CLEANUP_ENABLED === 'false') return;
    const interval = Math.max(
      60_000,
      Number(process.env.PRODUCT_IMAGE_CLEANUP_INTERVAL_MS ?? 3_600_000) || 3_600_000,
    );
    this.timer = setInterval(() => {
      void this.cleanup({ userId: 'system', role: 'system' }).catch((error) =>
        this.logger.warn(`image cleanup failed: ${String(error)}`),
      );
    }, interval);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- عرض ----------

  present(row: ImageRow, audience: 'public' | 'preview'): ProductImageView {
    const uploaded = !!row.mimeType && !!row.storageKey && row.status !== 'deleted';
    return {
      id: row.id,
      productId: row.productId,
      sellerId: row.sellerId,
      status: row.status,
      ...(uploaded
        ? {
            url: this.signing.viewUrl({
              imageId: row.id,
              sellerId: row.sellerId,
              productId: row.productId,
              variant: 'original',
              audience,
            }),
            variants: {
              thumb: this.signing.viewUrl({
                imageId: row.id, sellerId: row.sellerId, productId: row.productId,
                variant: 'thumb', audience,
              }),
              medium: this.signing.viewUrl({
                imageId: row.id, sellerId: row.sellerId, productId: row.productId,
                variant: 'medium', audience,
              }),
              large: this.signing.viewUrl({
                imageId: row.id, sellerId: row.sellerId, productId: row.productId,
                variant: 'large', audience,
              }),
            },
          }
        : row.url
          ? { url: row.url }
          : {}),
      ...(!row.mimeType && row.storageKey ? { storageKey: row.storageKey } : {}),
      ...(row.altAr ? { altAr: row.altAr } : {}),
      ...(row.altEn ? { altEn: row.altEn } : {}),
      isDemo: row.isDemo,
      ...(row.mimeType ? { mimeType: row.mimeType } : {}),
      ...(row.sizeBytes !== null ? { sizeBytes: row.sizeBytes } : {}),
      ...(row.width !== null ? { width: row.width } : {}),
      ...(row.height !== null ? { height: row.height } : {}),
      sortOrder: row.sortOrder,
      ...(row.expiresAt ? { expiresAt: row.expiresAt.toISOString() } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      ...(row.status === 'deleted' && !row.fileDeletedAt
        ? { fileDeletionPending: true }
        : {}),
    };
  }

  // ---------- بائع: نية رفع ورفع ----------

  async createUploadIntent(user: AuthPrincipal, body: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['productId', 'altAr', 'altEn', 'declaredSizeBytes', 'declaredMimeType']);
    const declaredSizeBytes = body.declaredSizeBytes;
    const declaredMimeType = body.declaredMimeType;
    if (
      !Number.isInteger(declaredSizeBytes) ||
      (declaredSizeBytes as number) < 1 ||
      (declaredSizeBytes as number) > MAX_IMAGE_BYTES
    ) {
      throw bad(
        'IMAGE_TOO_LARGE',
        `حجم الصورة يجب أن يكون بين 1 و${MAX_IMAGE_BYTES} بايت`,
        `Image size must be between 1 and ${MAX_IMAGE_BYTES} bytes`,
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }
    if (
      typeof declaredMimeType !== 'string' ||
      !(ALLOWED_IMAGE_MIME as readonly string[]).includes(declaredMimeType)
    ) {
      throw bad(
        'UNSUPPORTED_IMAGE_TYPE',
        'نوع الصورة غير مدعوم؛ المسموح JPEG وPNG وWebP فقط',
        'Unsupported image type; only JPEG, PNG and WebP are allowed',
      );
    }
    const productId =
      body.productId === undefined || body.productId === null
        ? null
        : typeof body.productId === 'string' && body.productId.trim()
          ? body.productId.trim()
          : (() => { throw bad('INVALID_PRODUCT', 'معرّف المنتج غير صالح', 'Invalid product id'); })();
    const altAr =
      body.altAr === undefined
        ? null
        : typeof body.altAr === 'string' && body.altAr.trim().length <= 200
          ? body.altAr.trim() || null
          : (() => { throw bad('INVALID_ALT', 'النص البديل غير صالح', 'Invalid alt text'); })();
    const altEn =
      body.altEn === undefined
        ? null
        : typeof body.altEn === 'string' && body.altEn.trim().length <= 200
          ? body.altEn.trim() || null
          : (() => { throw bad('INVALID_ALT', 'النص البديل الإنجليزي غير صالح', 'Invalid English alt text'); })();
    if (productId) {
      await this.ownProduct(sellerId, productId);
      const ready = await this.prisma.productImage.count({
        where: { productId, status: 'ready' },
      });
      if (ready >= MAX_IMAGES_PER_PRODUCT) throw this.imageLimit();
    }
    const pending = await this.prisma.productImage.count({
      where: { sellerId, status: 'pending' },
    });
    if (pending >= MAX_PENDING_PER_SELLER) {
      throw bad(
        'TOO_MANY_PENDING_IMAGES',
        'لديك صور معلقة كثيرة، اربطها أو احذفها أولاً',
        'Too many pending images; attach or delete some first',
        HttpStatus.CONFLICT,
      );
    }
    const imageId = `img-${randomUUID()}`;
    const { token, expiresAt } = this.signing.signUpload({
      imageId,
      sellerId,
      productId,
      declaredSizeBytes: declaredSizeBytes as number,
      declaredMimeType,
    });
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.productImage.create({
        data: {
          id: imageId, sellerId, productId: null, altAr, altEn,
          status: 'pending', expiresAt, sortOrder: 0, isDemo: false,
        },
      });
      await this.audit(tx, created, 'upload_intent', user);
      return created;
    });
    return {
      image: this.present(row, 'preview'),
      uploadUrl: `/seller/product-images/upload/${token}`,
      uploadToken: token,
      expiresAt: expiresAt.toISOString(),
      maxBytes: MAX_IMAGE_BYTES,
      allowedMimeTypes: [...ALLOWED_IMAGE_MIME],
    };
  }

  async completeUpload(
    token: string,
    buffer: Buffer,
    claimedContentType?: string,
  ): Promise<ProductImageView> {
    const payload = this.signing.verifyUpload(token);
    const row = await this.prisma.productImage.findUnique({
      where: { id: payload.imageId },
    });
    if (!row || row.sellerId !== payload.sellerId) throw notFound();
    if (row.status !== 'pending' || row.storageKey) {
      throw bad(
        'IMAGE_ALREADY_UPLOADED',
        'هذه الصورة رُفعت من قبل ولا يمكن الكتابة فوقها',
        'This image was already uploaded and cannot be overwritten',
        HttpStatus.CONFLICT,
      );
    }
    await this.requireActiveSellerId(payload.sellerId);
    if (payload.productId) await this.ownProduct(payload.sellerId, payload.productId);
    if (buffer.length !== payload.declaredSizeBytes) {
      throw bad(
        'IMAGE_SIZE_MISMATCH',
        'حجم الملف المرفوع لا يطابق الحجم المعلن في رابط الرفع',
        'Uploaded file size does not match the size declared for the upload link',
      );
    }
    if (
      claimedContentType &&
      claimedContentType !== 'application/octet-stream' &&
      claimedContentType.split(';')[0].trim() !== payload.declaredMimeType
    ) {
      throw bad(
        'IMAGE_MIME_MISMATCH',
        'نوع الصورة المعلن لا يطابق محتواها الحقيقي',
        'Declared image type does not match its real content',
      );
    }
    const actor = { userId: `seller:${payload.sellerId}`, role: 'seller' };
    const quarantineKey = `quarantine/${randomUUID()}.bin`;
    await this.storage.put(quarantineKey, buffer);
    let processed;
    try {
      processed = await processProductImage(buffer, payload.declaredMimeType);
    } catch (error) {
      // فشل الفحص: يُحذف الحجر وتُغلق النية فلا تبقى صورة قابلة للعرض.
      await this.storage.delete(quarantineKey).catch(() => undefined);
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.productImage.updateMany({
          where: { id: row.id, status: 'pending', storageKey: null },
          data: {
            status: 'deleted', deletedAt: new Date(), fileDeletedAt: new Date(),
            expiresAt: null,
          },
        });
        if (updated.count === 1) {
          await this.audit(tx, row, 'cleanup_deleted', actor, 'رفض محتوى الصورة عند الفحص', 'Image content rejected at scan');
        }
      }).catch(() => undefined);
      throw error;
    }
    const base = randomUUID();
    const keys = {
      original: `products/${base}.${processed.extension}`,
      thumb: `products/${base}_thumb.webp`,
      medium: `products/${base}_medium.webp`,
      large: `products/${base}_large.webp`,
    };
    try {
      await this.storage.put(keys.original, processed.original);
      await this.storage.put(keys.thumb, processed.thumb);
      await this.storage.put(keys.medium, processed.medium);
      await this.storage.put(keys.large, processed.large);
      await this.storage.delete(quarantineKey);
      const pendingTtlHours = Math.min(
        168,
        Math.max(1, Number(process.env.PRODUCT_IMAGE_PENDING_TTL_HOURS ?? 24) || 24),
      );
      const saved = await this.prisma.$transaction(async (tx) => {
        let sortOrder = 0;
        let status = 'pending';
        let expiresAt: Date | null = new Date(Date.now() + pendingTtlHours * 3600_000);
        if (payload.productId) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'product-images:' + payload.productId}))`;
          const ready = await tx.productImage.findMany({
            where: { productId: payload.productId, status: 'ready' },
            select: { sortOrder: true },
          });
          if (ready.length >= MAX_IMAGES_PER_PRODUCT) throw this.imageLimit();
          sortOrder = ready.length ? Math.max(...ready.map((r) => r.sortOrder)) + 1 : 0;
          status = 'ready';
          expiresAt = null;
        }
        const updated = await tx.productImage.updateMany({
          where: { id: row.id, status: 'pending', storageKey: null },
          data: {
            productId: payload.productId, status, sortOrder, expiresAt,
            storageKey: keys.original, thumbKey: keys.thumb,
            mediumKey: keys.medium, largeKey: keys.large,
            mimeType: processed.mimeType, sizeBytes: processed.original.length,
            width: processed.width, height: processed.height,
            sha256: processed.sha256,
          },
        });
        if (updated.count === 0) {
          throw bad(
            'IMAGE_ALREADY_UPLOADED',
            'هذه الصورة رُفعت من قبل ولا يمكن الكتابة فوقها',
            'This image was already uploaded and cannot be overwritten',
            HttpStatus.CONFLICT,
          );
        }
        const fresh = await tx.productImage.findUniqueOrThrow({ where: { id: row.id } });
        await this.audit(tx, fresh, 'uploaded', actor);
        if (payload.productId) await this.audit(tx, fresh, 'attached', actor);
        return fresh;
      });
      return this.present(saved, 'preview');
    } catch (error) {
      // أي فشل بعد كتابة الملفات: تُحذف كلها فلا يتيم ولا ready بلا ملف.
      await Promise.allSettled([
        this.storage.delete(keys.original),
        this.storage.delete(keys.thumb),
        this.storage.delete(keys.medium),
        this.storage.delete(keys.large),
        this.storage.delete(quarantineKey),
      ]);
      throw error;
    }
  }

  // ---------- بائع: قائمة وربط وترتيب وحذف ----------

  async listSellerImages(
    user: AuthPrincipal,
    params: { productId?: string; status?: string },
  ): Promise<ProductImageView[]> {
    const sellerId = this.requireSeller(user);
    const status = params.status;
    if (status && !['pending', 'ready', 'deleted'].includes(status)) {
      throw bad('INVALID_STATUS', 'حالة صورة غير صالحة', 'Invalid image status');
    }
    const rows = await this.prisma.productImage.findMany({
      where: {
        sellerId,
        ...(params.productId ? { productId: params.productId } : {}),
        ...(status ? { status } : { status: { in: ['pending', 'ready'] } }),
      },
      orderBy: [{ productId: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => this.present(r, 'preview'));
  }

  async attach(user: AuthPrincipal, imageId: string, body: unknown): Promise<ProductImageView> {
    const sellerId = await this.requireActiveSeller(user);
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['productId']);
    const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
    if (!productId) throw bad('INVALID_PRODUCT', 'معرّف المنتج مطلوب', 'Product id is required');
    await this.ownProduct(sellerId, productId);
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'product-images:' + productId}))`;
      const row = await tx.productImage.findUnique({ where: { id: imageId } });
      if (!row || row.sellerId !== sellerId) throw notFound();
      if (row.status !== 'pending' || !row.storageKey) {
        throw bad(
          'IMAGE_NOT_PENDING',
          'الصورة ليست معلقة قابلة للربط',
          'Image is not pending and attachable',
          HttpStatus.CONFLICT,
        );
      }
      const ready = await tx.productImage.findMany({
        where: { productId, status: 'ready' },
        select: { sortOrder: true },
      });
      if (ready.length >= MAX_IMAGES_PER_PRODUCT) throw this.imageLimit();
      const sortOrder = ready.length ? Math.max(...ready.map((r) => r.sortOrder)) + 1 : 0;
      const updated = await tx.productImage.updateMany({
        where: { id: imageId, sellerId, status: 'pending' },
        data: { productId, status: 'ready', sortOrder, expiresAt: null },
      });
      if (updated.count === 0) throw notFound();
      const fresh = await tx.productImage.findUniqueOrThrow({ where: { id: imageId } });
      await this.audit(tx, fresh, 'attached', user);
      return fresh;
    });
    return this.present(saved, 'preview');
  }

  async reorder(user: AuthPrincipal, productId: string, body: unknown): Promise<ProductImageView[]> {
    const sellerId = await this.requireActiveSeller(user);
    await this.ownProduct(sellerId, productId);
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['imageIds']);
    const imageIds = body.imageIds;
    if (
      !Array.isArray(imageIds) ||
      imageIds.length > MAX_IMAGES_PER_PRODUCT ||
      imageIds.some((i) => typeof i !== 'string' || !i) ||
      new Set(imageIds).size !== imageIds.length
    ) {
      throw bad('INVALID_IMAGE_ORDER', 'ترتيب الصور غير صالح', 'Invalid image order');
    }
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'product-images:' + productId}))`;
      const current = await tx.productImage.findMany({
        where: { productId, status: 'ready' },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      });
      if (current.some((r) => r.sellerId !== sellerId)) throw notFound();
      const currentIds = new Set(current.map((r) => r.id));
      if (
        imageIds.length !== current.length ||
        imageIds.some((id) => !currentIds.has(id as string))
      ) {
        throw bad(
          'IMAGE_ORDER_MISMATCH',
          'قائمة الترتيب يجب أن تضم صور المنتج الجاهزة كلها دون غيرها',
          'Order list must contain exactly the product ready images',
          HttpStatus.CONFLICT,
        );
      }
      // إعادة ترقيم ذرية بمرحلتين حتى لا يصطدم الفهرس الفريد.
      for (const [index, id] of (imageIds as string[]).entries()) {
        await tx.productImage.update({ where: { id }, data: { sortOrder: 10000 + index } });
      }
      const out: ImageRow[] = [];
      for (const [index, id] of (imageIds as string[]).entries()) {
        const fresh = await tx.productImage.update({
          where: { id },
          data: { sortOrder: index },
        });
        await this.audit(tx, fresh, 'reordered', user);
        out.push(fresh);
      }
      return out;
    });
    return rows.map((r) => this.present(r, 'preview'));
  }

  async deleteSellerImage(user: AuthPrincipal, imageId: string) {
    const sellerId = await this.requireActiveSeller(user);
    const row = await this.prisma.productImage.findUnique({ where: { id: imageId } });
    if (!row || row.sellerId !== sellerId) throw notFound();
    return this.deleteImage(row, user, 'deleted');
  }

  // ---------- إدارة ----------

  async listAdminImages(params: { productId?: string; sellerId?: string; status?: string }) {
    if (params.status && !['pending', 'ready', 'deleted'].includes(params.status)) {
      throw bad('INVALID_STATUS', 'حالة صورة غير صالحة', 'Invalid image status');
    }
    const rows = await this.prisma.productImage.findMany({
      where: {
        ...(params.productId ? { productId: params.productId } : {}),
        ...(params.sellerId ? { sellerId: params.sellerId } : {}),
        ...(params.status ? { status: params.status } : {}),
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
    });
    return rows.map((r) => this.present(r, 'preview'));
  }

  async deleteAdminImage(user: AuthPrincipal, imageId: string, body: unknown) {
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['reasonAr', 'reasonEn']);
    const reasonAr = typeof body.reasonAr === 'string' ? body.reasonAr.trim() : '';
    if (reasonAr.length < 2) {
      throw bad('REASON_REQUIRED', 'سبب حذف الصورة بالعربية مطلوب', 'Arabic deletion reason is required');
    }
    const reasonEn = typeof body.reasonEn === 'string' ? body.reasonEn.trim() : undefined;
    const row = await this.prisma.productImage.findUnique({ where: { id: imageId } });
    if (!row) throw notFound();
    return this.deleteImage(row, user, 'deleted', reasonAr, reasonEn);
  }

  async adminAudit(imageId: string) {
    const row = await this.prisma.productImage.findUnique({ where: { id: imageId } });
    if (!row) throw notFound();
    const entries = await this.prisma.productImageAuditLog.findMany({
      where: { imageId },
      orderBy: [{ seq: 'asc' }],
    });
    return entries.map((e) => ({
      id: e.id, imageId: e.imageId, productId: e.productId, sellerId: e.sellerId,
      action: e.action, actorUserId: e.actorUserId, actorRole: e.actorRole,
      ...(e.reasonAr ? { reasonAr: e.reasonAr } : {}),
      ...(e.reasonEn ? { reasonEn: e.reasonEn } : {}),
      at: e.at.toISOString(),
    }));
  }

  // ---------- حذف وتنظيف ودورة حياة ----------

  private async deleteImage(
    row: ImageRow,
    actor: { userId: string; role: string },
    action: 'deleted' | 'product_deleted' | 'cleanup_deleted',
    reasonAr?: string,
    reasonEn?: string,
  ) {
    if (row.status === 'deleted') {
      const pending = await this.tryDeleteFiles(row, actor);
      return { id: row.id, deleted: true, fileDeletionPending: pending };
    }
    const marked = await this.prisma.$transaction(async (tx) => {
      if (row.productId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'product-images:' + row.productId}))`;
      }
      const updated = await tx.productImage.updateMany({
        where: { id: row.id, status: { in: ['pending', 'ready'] } },
        data: { status: 'deleted', deletedAt: new Date(), expiresAt: null },
      });
      const fresh = await tx.productImage.findUniqueOrThrow({ where: { id: row.id } });
      if (updated.count === 1) {
        await this.audit(tx, fresh, action, actor, reasonAr, reasonEn);
        if (row.productId) await this.renumberTx(tx, row.productId);
      }
      return fresh;
    });
    const pending = await this.tryDeleteFiles(marked, actor);
    return { id: row.id, deleted: true, fileDeletionPending: pending };
  }

  /** حذف ملفات صورة محذوفة؛ الفشل يُسجّل ويبقى قابلاً لإعادة المحاولة. */
  private async tryDeleteFiles(
    row: ImageRow,
    actor: { userId: string; role: string },
  ): Promise<boolean> {
    if (row.fileDeletedAt) return false;
    const keys = row.mimeType
      ? [row.storageKey, row.thumbKey, row.mediumKey, row.largeKey].filter(
          (k): k is string => !!k,
        )
      : [];
    try {
      for (const key of keys) await this.storage.delete(key);
      await this.prisma.$transaction(async (tx) => {
        await tx.productImage.update({
          where: { id: row.id },
          data: { fileDeletedAt: new Date(), lastDeleteError: null },
        });
        await this.audit(tx, row, 'file_deleted', actor);
      });
      return false;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'delete failed';
      await this.prisma.$transaction(async (tx) => {
        await tx.productImage.update({
          where: { id: row.id },
          data: { deleteAttempts: { increment: 1 }, lastDeleteError: message },
        });
        await this.audit(tx, row, 'delete_failed', actor, 'فشل حذف ملف الصورة وسيُعاد', 'Image file deletion failed and will be retried');
      }).catch(() => undefined);
      return true;
    }
  }

  private async renumberTx(tx: Prisma.TransactionClient, productId: string): Promise<void> {
    const ready = await tx.productImage.findMany({
      where: { productId, status: 'ready' },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    for (const [index, r] of ready.entries()) {
      await tx.productImage.update({ where: { id: r.id }, data: { sortOrder: 10000 + index } });
    }
    for (const [index, r] of ready.entries()) {
      await tx.productImage.update({ where: { id: r.id }, data: { sortOrder: index } });
    }
  }

  /** عند حذف منتج: صورته فقط تُحذف منطقياً وملفاتها، دون مساس بغيرها. */
  async deleteProductImages(
    productId: string,
    actor: { userId: string; role: string },
  ): Promise<{ deleted: number; fileDeletionPending: number }> {
    const rows = await this.prisma.productImage.findMany({
      where: { productId, status: { in: ['pending', 'ready'] } },
    });
    let pending = 0;
    for (const row of rows) {
      const result = await this.deleteImage(row, actor, 'product_deleted');
      if (result.fileDeletionPending) pending++;
    }
    return { deleted: rows.length, fileDeletionPending: pending };
  }

  /**
   * تنظيف قابل للتشغيل والاختبار: pending منتهية، إعادة حذف ملفات
   * محذوفة فشل حذفها، وحجر يتيم أقدم من ساعة. لا يحذف صورة مستخدمة.
   */
  async cleanup(actor: { userId: string; role: string }) {
    const now = new Date();
    const expired = await this.prisma.productImage.findMany({
      where: { status: 'pending', expiresAt: { lt: now } },
      take: 200,
    });
    let cleanedPending = 0;
    let fileDeletionPending = 0;
    for (const row of expired) {
      const result = await this.deleteImage(row, actor, 'cleanup_deleted', 'انتهت مهلة الصورة المعلقة', 'Pending image expired');
      cleanedPending++;
      if (result.fileDeletionPending) fileDeletionPending++;
    }
    const retry = await this.prisma.productImage.findMany({
      where: { status: 'deleted', fileDeletedAt: null },
      take: 200,
    });
    let retriedDeletes = 0;
    for (const row of retry) {
      retriedDeletes++;
      if (await this.tryDeleteFiles(row, actor)) fileDeletionPending++;
    }
    const quarantine = await this.storage.listDetailed('quarantine');
    let cleanedQuarantine = 0;
    for (const item of quarantine) {
      if (item.modifiedAtMs < Date.now() - 3600_000) {
        await this.storage.delete(item.key).catch(() => undefined);
        cleanedQuarantine++;
      }
    }
    const ready = await this.prisma.productImage.findMany({
      where: { status: 'ready', mimeType: { not: null } },
      select: { id: true, storageKey: true },
      take: 1000,
    });
    let missingReadyFiles = 0;
    for (const row of ready) {
      if (row.storageKey && !(await this.storage.exists(row.storageKey))) {
        missingReadyFiles++;
      }
    }
    // دفعة 54: يتامى نسخ منتج فشل تعويضها — كائنات products بلا أي
    // صف مرجعي وأقدم من ساعة (مهلة عملية نسخ/رفع جارية) تُحذف.
    let cleanedOrphanProductFiles = 0;
    const referenced = new Set<string>();
    const allRows = await this.prisma.productImage.findMany({
      select: {
        storageKey: true, thumbKey: true, mediumKey: true, largeKey: true,
      },
    });
    for (const row of allRows) {
      for (const k of [row.storageKey, row.thumbKey, row.mediumKey, row.largeKey]) {
        if (k) referenced.add(k);
      }
    }
    for (const item of await this.storage.listDetailed('products')) {
      if (!referenced.has(item.key)
        && item.modifiedAtMs < Date.now() - 3600_000) {
        await this.storage.delete(item.key).catch(() => undefined);
        cleanedOrphanProductFiles++;
      }
    }
    return {
      cleanedPending, retriedDeletes, cleanedQuarantine,
      fileDeletionPending, missingReadyFiles, cleanedOrphanProductFiles,
    };
  }

  // ---------- عرض موقّع ----------

  async getContent(
    imageId: string,
    token: string,
    variantParam?: string,
  ): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
    const payload = this.signing.verifyView(token);
    const variant = (variantParam ?? 'original') as ImageVariantName;
    if (
      payload.imageId !== imageId ||
      payload.variant !== variant ||
      !['original', 'thumb', 'medium', 'large'].includes(variant)
    ) {
      throw bad('INVALID_IMAGE_TOKEN', 'رابط الصورة غير صالح أو منتهٍ', 'Image link is invalid or expired', HttpStatus.FORBIDDEN);
    }
    const row = await this.prisma.productImage.findUnique({ where: { id: imageId } });
    if (!row || row.status === 'deleted' || !row.mimeType || !row.storageKey) throw notFound();
    if (row.sellerId !== payload.sellerId || row.productId !== payload.productId) {
      throw bad('INVALID_IMAGE_TOKEN', 'رابط الصورة غير صالح أو منتهٍ', 'Image link is invalid or expired', HttpStatus.FORBIDDEN);
    }
    if (payload.audience === 'public') {
      // لا عرض للعميل قبل نشر المنتج واعتماد/نشاط المتجر.
      if (row.status !== 'ready' || !row.productId) throw notFound();
      const product = await this.prisma.product.findUnique({
        where: { id: row.productId },
        include: { seller: { select: { status: true } } },
      });
      if (
        !product || product.deletedAt || product.status !== 'published' ||
        product.seller.status !== 'active'
      ) {
        throw notFound();
      }
    }
    const key =
      variant === 'original' ? row.storageKey
      : variant === 'thumb' ? row.thumbKey
      : variant === 'medium' ? row.mediumKey
      : row.largeKey;
    if (!key) throw notFound();
    let buffer: Buffer;
    try {
      buffer = await this.storage.get(key);
    } catch {
      throw notFound();
    }
    return {
      buffer,
      mimeType: variant === 'original' ? row.mimeType : 'image/webp',
      filename: `${row.id}${variant === 'original' ? '' : `-${variant}`}.${variant === 'original' ? (row.mimeType === 'image/jpeg' ? 'jpg' : row.mimeType.split('/')[1]) : 'webp'}`,
    };
  }

  // ---------- داخلي ----------

  private imageLimit() {
    return bad(
      'IMAGE_LIMIT_REACHED',
      `الحد الأقصى ${MAX_IMAGES_PER_PRODUCT} صور لكل منتج`,
      `Maximum ${MAX_IMAGES_PER_PRODUCT} images per product`,
      HttpStatus.CONFLICT,
    );
  }

  private requireSeller(user: AuthPrincipal): string {
    if (!user.sellerId) {
      throw bad('SELLER_STORE_MISSING', 'حساب البائع غير مرتبط بمتجر', 'Seller account is not linked to a store', HttpStatus.FORBIDDEN);
    }
    return user.sellerId;
  }

  private async requireActiveSellerId(sellerId: string): Promise<void> {
    const seller = await this.prisma.seller.findUnique({
      where: { id: sellerId },
      select: { status: true },
    });
    if (!seller || seller.status !== 'active') {
      throw bad(
        'SELLER_SUSPENDED',
        'متجرك موقوف مؤقتاً من الإدارة، لا يمكن رفع أو تعديل صور المنتجات حتى إعادة التفعيل',
        'Your store is suspended by admin; product image changes are blocked until reactivation',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async requireActiveSeller(user: AuthPrincipal): Promise<string> {
    const sellerId = this.requireSeller(user);
    await this.requireActiveSellerId(sellerId);
    return sellerId;
  }

  private async ownProduct(sellerId: string, productId: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product || product.deletedAt || product.sellerId !== sellerId) {
      throw bad('PRODUCT_NOT_FOUND', 'المنتج غير موجود', 'Product not found', HttpStatus.NOT_FOUND);
    }
    return product;
  }

  private async audit(
    tx: Prisma.TransactionClient,
    row: ImageRow,
    action: string,
    actor: { userId: string; role: string },
    reasonAr?: string,
    reasonEn?: string,
  ): Promise<void> {
    await tx.productImageAuditLog.create({
      data: {
        id: `piaudit-${randomUUID()}`,
        imageId: row.id,
        productId: row.productId,
        sellerId: row.sellerId,
        action,
        actorUserId: actor.userId,
        actorRole: actor.role,
        reasonAr: reasonAr ?? null,
        reasonEn: reasonEn ?? null,
      },
    });
  }
}
