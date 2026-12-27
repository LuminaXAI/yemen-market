import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ProductImagesService } from '../src/product-images/product-images.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 54: نسخ صور المنتج عند نسخ المنتج بأمان ضد PostgreSQL
 * معزول وتخزين محلي حقيقي: كائنات مستقلة بمفاتيح جديدة (حذف طرف
 * لا يكسر الآخر)، ترتيب وalt وبيانات وصفية، معتمدة سليمة فقط،
 * فشل منتصف النسخ بلا منتج نصف منسوخ ولا يتيم، إعادة إرسال بمفتاح
 * عدم تكرار، تزامن نسخين، وعزل بائع آخر 404.
 */
const PHONES = {
  seller: '770000003', seller2: '770000006', admin: '770000004',
};

async function makePng(seed: number): Promise<Buffer> {
  return sharp({
    create: {
      width: 30 + seed, height: 24 + seed, channels: 3,
      background: { r: 30 + seed * 40, g: 100, b: 160 },
    },
  }).png().toBuffer();
}

describe('Duplicate product copies images safely (batch 54)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  const storageRoot = () => process.env.PRODUCT_IMAGE_STORAGE_DIR as string;

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct() {
    seq++;
    const sku = `B54-${seq}-MAIN`;
    const res = await http().post('/seller/products').set(as('seller')).send({
      sku, categoryId: 'cat-food', nameAr: `منتج صور ${seq}`,
      nameEn: `Image Copy Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: 5000, status: 'published', lowStockThreshold: 5,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
        priceDeltaYer: 0, stock: 5, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }

  async function uploadImage(productId: string, seed: number, altAr: string) {
    const buffer = await makePng(seed);
    const intent = (await http().post('/seller/product-images/upload-intent')
      .set(as('seller'))
      .send({
        productId, altAr, altEn: `English ${altAr}`,
        declaredSizeBytes: buffer.length, declaredMimeType: 'image/png',
      }).expect(201)).body.data;
    const res = await http()
      .put(`/seller/product-images/upload/${intent.uploadToken}`)
      .set('content-type', 'image/png').send(buffer).expect(200);
    return res.body.data;
  }

  async function imagesOf(productId: string) {
    return prisma.productImage.findMany({
      where: { productId, status: 'ready' },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
  }

  async function fileExists(key: string | null) {
    if (!key) return false;
    try {
      await fs.access(path.join(storageRoot(), key));
      return true;
    } catch {
      return false;
    }
  }

  it('copies uploaded images as independent objects with order, alt and metadata', async () => {
    const p = await createProduct();
    const img1 = await uploadImage(p.id, 1, 'صورة أولى');
    const img2 = await uploadImage(p.id, 2, 'صورة ثانية');
    const sourceImages = await imagesOf(p.id);
    expect(sourceImages.map((i) => i.id)).toEqual([img1.id, img2.id]);

    const copy = (await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller')).send({ copyStock: false }).expect(201)).body.data;
    expect(copy).toMatchObject({
      status: 'draft', imagesCopied: 2, uploadedImagesCopied: 2,
      uploadedImagesSkipped: 0, alreadyApplied: false,
    });
    expect(copy.noteAr).toContain('مستقلة');
    expect(copy.noteEn).toContain('independent');

    const copyImages = await imagesOf(copy.id);
    expect(copyImages).toHaveLength(2);
    for (const [i, copied] of copyImages.entries()) {
      const source = sourceImages[i];
      expect(copied.id).not.toBe(source.id);
      expect(copied.sellerId).toBe(source.sellerId);
      expect(copied.altAr).toBe(source.altAr);
      expect(copied.altEn).toBe(source.altEn);
      expect(copied.altEn).toContain('English');
      expect(copied.sortOrder).toBe(i);
      expect(copied.mimeType).toBe(source.mimeType);
      expect(copied.width).toBe(source.width);
      expect(copied.sha256).toBe(source.sha256);
      expect(copied.url).toBeNull();
      // مفاتيح جديدة مستقلة لكل النسخ الأربع وبمحتوى مطابق.
      for (const role of ['storageKey', 'thumbKey', 'mediumKey', 'largeKey'] as const) {
        expect(copied[role]).toBeTruthy();
        expect(copied[role]).not.toBe(source[role]);
        expect(await fileExists(copied[role])).toBe(true);
        const [a, b] = await Promise.all([
          fs.readFile(path.join(storageRoot(), source[role] as string)),
          fs.readFile(path.join(storageRoot(), copied[role] as string)),
        ]);
        expect(b.equals(a)).toBe(true);
      }
      const copiedOriginal = await fs.readFile(
        path.join(storageRoot(), copied.storageKey as string));
      expect(createHash('sha256').update(copiedOriginal).digest('hex'))
        .toBe(copied.sha256);
    }
    // تدقيق نسخ لكل صورة.
    expect(await prisma.productImageAuditLog.count({
      where: { productId: copy.id, action: 'duplicated' },
    })).toBe(2);
  });

  it('deleting source image does not break the copy, and vice versa', async () => {
    const p = await createProduct();
    const img = await uploadImage(p.id, 3, 'قابلة للحذف');
    const copy = (await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller')).send({}).expect(201)).body.data;
    const [sourceImage] = await imagesOf(p.id);
    const [copyImage] = await imagesOf(copy.id);

    await http().delete(`/seller/product-images/${img.id}`)
      .set(as('seller')).expect(200);
    expect(await fileExists(sourceImage.storageKey)).toBe(false);
    expect(await fileExists(copyImage.storageKey)).toBe(true);
    expect(await fileExists(copyImage.thumbKey)).toBe(true);
    expect((await imagesOf(copy.id))).toHaveLength(1);

    // والعكس: حذف صورة النسخة لا يمس صورة مصدر جديدة.
    const img2 = await uploadImage(p.id, 4, 'مصدر ثانٍ');
    await http().delete(`/seller/product-images/${copyImage.id}`)
      .set(as('seller')).expect(200);
    expect(await fileExists(copyImage.storageKey)).toBe(false);
    const [source2] = await imagesOf(p.id);
    expect(source2.id).toBe(img2.id);
    expect(await fileExists(source2.storageKey)).toBe(true);
  });

  it('idempotency key replay returns the same copy without duplicating product or files; conflict on different request', async () => {
    const p = await createProduct();
    await uploadImage(p.id, 5, 'عدم تكرار');
    const first = (await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller'))
      .send({ copyStock: true, idempotencyKey: 'b54-dup-0001' })
      .expect(201)).body.data;
    const filesAfterFirst = await fs.readdir(
      path.join(storageRoot(), 'products'));
    const replay = (await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller'))
      .send({ copyStock: true, idempotencyKey: 'b54-dup-0001' })
      .expect(201)).body.data;
    expect(replay.id).toBe(first.id);
    expect(replay.alreadyApplied).toBe(true);
    expect(await prisma.product.count({
      where: { sku: { startsWith: `${p.sku}-COPY` } },
    })).toBe(1);
    expect(await fs.readdir(path.join(storageRoot(), 'products')))
      .toEqual(filesAfterFirst);
    await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller'))
      .send({ copyStock: false, idempotencyKey: 'b54-dup-0001' })
      .expect(409);
  });

  it('concurrent duplicates with distinct keys both succeed with separate copies and files', async () => {
    const p = await createProduct();
    await uploadImage(p.id, 6, 'تزامن');
    const [a, b] = await Promise.all([
      http().post(`/seller/products/${p.id}/duplicate`).set(as('seller'))
        .send({ idempotencyKey: 'b54-race-a1' }),
      http().post(`/seller/products/${p.id}/duplicate`).set(as('seller'))
        .send({ idempotencyKey: 'b54-race-b1' }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.data.id).not.toBe(b.body.data.id);
    expect(a.body.data.sku).not.toBe(b.body.data.sku);
    const keys = new Set<string>();
    for (const copyId of [a.body.data.id, b.body.data.id]) {
      const [img] = await imagesOf(copyId);
      expect(await fileExists(img.storageKey)).toBe(true);
      keys.add(img.storageKey as string);
    }
    expect(keys.size).toBe(2);
  });

  it('another seller cannot duplicate (404) and pending/rejected images are not copied', async () => {
    const p = await createProduct();
    await uploadImage(p.id, 7, 'جاهزة');
    await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller2')).send({}).expect(404);
    // صورة معلقة مرتبطة شكلياً وصورة محذوفة/مرفوضة لا تُنسخان.
    const sellerRow = await prisma.product.findUniqueOrThrow({
      where: { id: p.id }, select: { sellerId: true },
    });
    await prisma.productImage.createMany({
      data: [
        {
          id: `img-${randomUUID()}`, productId: null,
          sellerId: sellerRow.sellerId, status: 'pending', sortOrder: 9,
          expiresAt: new Date(Date.now() + 3600_000),
        },
        {
          id: `img-${randomUUID()}`, productId: p.id,
          sellerId: sellerRow.sellerId, status: 'deleted', sortOrder: 10,
          deletedAt: new Date(), fileDeletedAt: new Date(),
        },
      ],
    });
    const copy = (await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller')).send({}).expect(201)).body.data;
    expect(copy.imagesCopied).toBe(1);
    expect(copy.imagesSkippedNotReady).toBe(0);
    expect(await imagesOf(copy.id)).toHaveLength(1);
    expect(await prisma.productImage.count({
      where: { productId: copy.id, status: { not: 'ready' } },
    })).toBe(0);
  });

  it('missing source file aborts the whole duplicate: no half copy, no orphan files', async () => {
    const p = await createProduct();
    await uploadImage(p.id, 8, 'سليمة');
    await uploadImage(p.id, 9, 'ستفقد ملفها');
    const sourceImages = await imagesOf(p.id);
    await fs.unlink(path.join(
      storageRoot(), sourceImages[1].storageKey as string));
    const filesBefore = (await fs.readdir(
      path.join(storageRoot(), 'products'))).sort();
    const res = await http().post(`/seller/products/${p.id}/duplicate`)
      .set(as('seller')).send({ idempotencyKey: 'b54-missing-1' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('IMAGE_FILE_MISSING');
    expect(await prisma.product.count({
      where: { sku: { startsWith: `${p.sku}-COPY` } },
    })).toBe(0);
    expect((await fs.readdir(path.join(storageRoot(), 'products'))).sort())
      .toEqual(filesBefore);
    // لا سجل عدم تكرار عالق: إعادة المحاولة بعد إصلاح المصدر ممكنة.
    expect(await prisma.productBulkOperation.count({
      where: { idempotencyKey: 'b54-missing-1' },
    })).toBe(0);
  });

  it('orphan product files older than an hour are cleaned, referenced files kept', async () => {
    const p = await createProduct();
    await uploadImage(p.id, 10, 'مرجعية');
    const orphanKey = `products/${randomUUID()}.png`;
    const orphanPath = path.join(storageRoot(), orphanKey);
    await fs.writeFile(orphanPath, Buffer.from('orphan'));
    const old = new Date(Date.now() - 2 * 3600_000);
    await fs.utimes(orphanPath, old, old);
    const service = app.get(ProductImagesService);
    const result = await service.cleanup({ userId: 'system', role: 'system' });
    expect(result.cleanedOrphanProductFiles).toBeGreaterThanOrEqual(1);
    expect(await fileExists(orphanKey)).toBe(false);
    const [img] = await imagesOf(p.id);
    expect(await fileExists(img.storageKey)).toBe(true);
  });
});
