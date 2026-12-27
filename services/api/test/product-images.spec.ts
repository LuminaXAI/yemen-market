import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { ImageSigningService } from '../src/product-images/image-signing';

/**
 * الدفعة 10: رفع صور منتجات حقيقي آمن ضد PostgreSQL معزول وتخزين
 * محلي خاص مؤقت: توقيع مربوط بالمالك/المنتج/الحجم/النوع، حجر وفحص
 * توقيع وبنية وفك ترميز وإعادة ترميز مجرّدة من EXIF ونسخ محسنة،
 * عزل بائع، تزامن، انقطاع، تنظيف يتامى، ولا عرض عام قبل النشر.
 */

const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDkKKKK8U/TD//Z',
  'base64',
);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGM8ISfHwMDAxMDAgKAAFEoBCqHkTQMAAAAASUVORK5CYII=',
  'base64',
);
const WEBP = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAYAAAAdQjyLXo/+BiOh/AAA=', 'base64');

function jpegWithExif(): Buffer {
  const exif = Buffer.from('Exif\0\0GPS-SECRET-LOCATION-DATA', 'latin1');
  const segment = Buffer.alloc(4 + exif.length);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment.writeUInt16BE(exif.length + 2, 2);
  exif.copy(segment, 4);
  return Buffer.concat([JPEG.subarray(0, 2), segment, JPEG.subarray(2)]);
}

const RUN = randomUUID().slice(0, 8).toLowerCase();
let skuSeq = 0;

describe('Product images (batch 10)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sellerToken: string;
  let otherSellerToken: string;
  let adminToken: string;
  let customerToken: string;
  let driverToken: string;
  const storageRoot = () => process.env.PRODUCT_IMAGE_STORAGE_DIR as string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    await prisma.otpChallenge.deleteMany({ where: { phone: `+967${phone}` } });
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function createProduct(
    token: string,
    status: 'draft' | 'published' = 'published',
  ): Promise<string> {
    skuSeq += 1;
    const res = await http()
      .post('/seller/products')
      .set(bearer(token))
      .send({
        sku: `IMG-${RUN}-${skuSeq}`,
        categoryId: 'cat-coffee-honey',
        nameAr: `منتج صورة ${skuSeq}`,
        nameEn: `Image Product ${skuSeq}`,
        descriptionAr: 'منتج لاختبار رفع الصور',
        priceYer: 10000,
        status,
        variants: [
          { sku: `IMG-${RUN}-${skuSeq}-V1`, nameAr: 'أساسي', nameEn: 'Basic', priceDeltaYer: 0, stock: 5, attributes: {} },
        ],
      })
      .expect(201);
    return res.body.data.id as string;
  }

  async function intent(
    token: string,
    buffer: Buffer,
    mime: string,
    productId?: string,
  ) {
    const res = await http()
      .post('/seller/product-images/upload-intent')
      .set(bearer(token))
      .send({
        declaredSizeBytes: buffer.length,
        declaredMimeType: mime,
        ...(productId ? { productId } : {}),
      })
      .expect(201);
    return res.body.data as { image: { id: string }; uploadToken: string; uploadUrl: string };
  }

  async function upload(
    token: string,
    buffer: Buffer,
    mime: string,
    productId?: string,
  ) {
    const { uploadToken } = await intent(token, buffer, mime, productId);
    const res = await http()
      .put(`/seller/product-images/upload/${uploadToken}`)
      .set('content-type', mime)
      .send(buffer)
      .expect(200);
    return res.body.data;
  }

  async function quarantineFiles(): Promise<string[]> {
    try {
      return await fs.readdir(path.join(storageRoot(), 'quarantine'));
    } catch {
      return [];
    }
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    sellerToken = await login('770000003');
    otherSellerToken = await login('770000006');
    adminToken = await login('770000004');
    customerToken = await login('770000001');
    driverToken = await login('770000005');
  });

  afterAll(async () => {
    await app.close();
  });

  it('رحلة: بائع يرفع JPEG بـEXIF فيُجرّد ويُعاد ترميزه بنسخ محسنة ويظهر للعميل موقّعاً', async () => {
    const productId = await createProduct(sellerToken);
    const image = await upload(sellerToken, jpegWithExif(), 'image/jpeg', productId);
    expect(image.status).toBe('ready');
    expect(image.productId).toBe(productId);
    expect(image.url).toContain(`/product-images/${image.id}/content?token=`);
    expect(image.variants.thumb).toContain('variant=thumb');
    expect(image.storageKey).toBeUndefined();

    const catalog = await http().get(`/catalog/products/${productId}`).expect(200);
    const publicImage = catalog.body.data.images[0];
    expect(publicImage.id).toBe(image.id);
    const content = await http().get(publicImage.url).expect(200);
    expect(content.headers['content-type']).toContain('image/jpeg');
    expect(content.headers['x-content-type-options']).toBe('nosniff');
    const bytes = Buffer.from(content.body as Buffer);
    expect(bytes.toString('latin1')).not.toContain('GPS-SECRET');
    const meta = await sharp(bytes).metadata();
    expect(meta.exif).toBeUndefined();
    const thumb = await http().get(publicImage.variants.thumb).expect(200);
    expect(thumb.headers['content-type']).toContain('image/webp');

    const row = await prisma.productImage.findUniqueOrThrow({ where: { id: image.id } });
    expect(row.sellerId).toBe('seller-alnoor-demo');
    expect(row.sha256).toMatch(/^[a-f0-9]{64}$/);
    for (const key of [row.storageKey, row.thumbKey, row.mediumKey, row.largeKey]) {
      await expect(fs.stat(path.join(storageRoot(), key as string))).resolves.toBeTruthy();
    }
    expect(await quarantineFiles()).toEqual([]);
    const audit = await http()
      .get(`/admin/product-images/${image.id}/audit`)
      .set(bearer(adminToken))
      .expect(200);
    expect(audit.body.data.map((a: { action: string }) => a.action)).toEqual([
      'upload_intent',
      'uploaded',
      'attached',
    ]);
  });

  it('PNG وWebP ينجحان، والمعلقة تُربط لاحقاً وتُرتّب وتُحذف مع إعادة ترقيم', async () => {
    const productId = await createProduct(sellerToken, 'draft');
    const png = await upload(sellerToken, PNG, 'image/png');
    expect(png.status).toBe('pending');
    expect(png.productId).toBeNull();
    const webp = await upload(sellerToken, WEBP, 'image/webp', productId);
    const attached = await http()
      .post(`/seller/product-images/${png.id}/attach`)
      .set(bearer(sellerToken))
      .send({ productId })
      .expect(200);
    expect(attached.body.data.status).toBe('ready');
    expect(attached.body.data.sortOrder).toBe(1);

    const reordered = await http()
      .post(`/seller/products/${productId}/images/reorder`)
      .set(bearer(sellerToken))
      .send({ imageIds: [png.id, webp.id] })
      .expect(200);
    expect(reordered.body.data.map((i: { id: string }) => i.id)).toEqual([png.id, webp.id]);

    const deleted = await http()
      .delete(`/seller/product-images/${png.id}`)
      .set(bearer(sellerToken))
      .expect(200);
    expect(deleted.body.data.fileDeletionPending).toBe(false);
    const remaining = await prisma.productImage.findMany({
      where: { productId, status: 'ready' },
    });
    expect(remaining).toHaveLength(1);
    expect(remaining[0].sortOrder).toBe(0);
    const deletedRow = await prisma.productImage.findUniqueOrThrow({ where: { id: png.id } });
    expect(deletedRow.fileDeletedAt).toBeTruthy();
    await expect(
      fs.stat(path.join(storageRoot(), deletedRow.storageKey as string)),
    ).rejects.toThrow();
  });

  it('عزل بائع: منتج/صورة بائع آخر 404 رفعاً وربطاً وحذفاً وترتيباً ولا تظهر في قائمته', async () => {
    const productId = await createProduct(sellerToken);
    const image = await upload(sellerToken, PNG, 'image/png', productId);
    await http()
      .post('/seller/product-images/upload-intent')
      .set(bearer(otherSellerToken))
      .send({ declaredSizeBytes: PNG.length, declaredMimeType: 'image/png', productId })
      .expect(404);
    const pending = await upload(otherSellerToken, PNG, 'image/png');
    await http()
      .post(`/seller/product-images/${pending.id}/attach`)
      .set(bearer(otherSellerToken))
      .send({ productId })
      .expect(404);
    await http()
      .post(`/seller/product-images/${image.id}/attach`)
      .set(bearer(otherSellerToken))
      .send({ productId })
      .expect(404);
    await http()
      .delete(`/seller/product-images/${image.id}`)
      .set(bearer(otherSellerToken))
      .expect(404);
    await http()
      .post(`/seller/products/${productId}/images/reorder`)
      .set(bearer(otherSellerToken))
      .send({ imageIds: [image.id] })
      .expect(404);
    const list = await http()
      .get('/seller/product-images')
      .set(bearer(otherSellerToken))
      .expect(200);
    expect(list.body.data.some((i: { id: string }) => i.id === image.id)).toBe(false);
  });

  it('صلاحيات: عميل/سائق/معلق 403 وبلا دخول 401 والموقوف 403 خادمياً', async () => {
    for (const token of [customerToken, driverToken]) {
      await http()
        .post('/seller/product-images/upload-intent')
        .set(bearer(token))
        .send({ declaredSizeBytes: PNG.length, declaredMimeType: 'image/png' })
        .expect(403);
    }
    await http()
      .post('/seller/product-images/upload-intent')
      .send({ declaredSizeBytes: PNG.length, declaredMimeType: 'image/png' })
      .expect(401);
    await prisma.seller.update({
      where: { id: 'seller-alnoor-demo' },
      data: { status: 'suspended' },
    });
    try {
      const res = await http()
        .post('/seller/product-images/upload-intent')
        .set(bearer(sellerToken))
        .send({ declaredSizeBytes: PNG.length, declaredMimeType: 'image/png' })
        .expect(403);
      expect(res.body.code).toBe('SELLER_SUSPENDED');
    } finally {
      await prisma.seller.update({
        where: { id: 'seller-alnoor-demo' },
        data: { status: 'active' },
      });
    }
  });

  it('ملفات مزيفة/ضارة تُرفض من التوقيع والبنية وفك الترميز ولا تترك ملفاً', async () => {
    const cases: Array<[Buffer, string]> = [
      [Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200)]), 'image/jpeg'],
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/png'],
      [Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(100)]), 'image/png'],
      [PNG, 'image/jpeg'],
      [Buffer.concat([JPEG, Buffer.from('<script>alert(1)</script>')]), 'image/jpeg'],
      [WEBP.subarray(0, WEBP.length - 5), 'image/webp'],
    ];
    const corruptPng = Buffer.from(PNG);
    corruptPng[corruptPng.length - 6] ^= 0xff;
    cases.push([corruptPng, 'image/png']);
    for (const [buffer, mime] of cases) {
      const { uploadToken, image } = await intent(sellerToken, buffer, mime);
      await http()
        .put(`/seller/product-images/upload/${uploadToken}`)
        .set('content-type', mime)
        .send(buffer)
        .expect(400);
      const row = await prisma.productImage.findUniqueOrThrow({ where: { id: image.id } });
      expect(row.status).toBe('deleted');
      expect(row.storageKey).toBeNull();
    }
    expect(await quarantineFiles()).toEqual([]);
  });

  it('حدود حجم وأبعاد وعدد: معلن ضخم 413 وحجم مختلف وأبعاد زائدة و11 صورة', async () => {
    await http()
      .post('/seller/product-images/upload-intent')
      .set(bearer(sellerToken))
      .send({ declaredSizeBytes: 6 * 1024 * 1024, declaredMimeType: 'image/png' })
      .expect(413);
    const { uploadToken } = await intent(sellerToken, PNG, 'image/png');
    await http()
      .put(`/seller/product-images/upload/${uploadToken}`)
      .set('content-type', 'image/png')
      .send(Buffer.concat([PNG, Buffer.from('x')]))
      .expect(400);
    const huge = await sharp({
      create: { width: 7000, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();
    const hugeIntent = await intent(sellerToken, huge, 'image/png');
    const res = await http()
      .put(`/seller/product-images/upload/${hugeIntent.uploadToken}`)
      .set('content-type', 'image/png')
      .send(huge)
      .expect(400);
    expect(res.body.code).toBe('IMAGE_DIMENSIONS_TOO_LARGE');

    const productId = await createProduct(sellerToken, 'draft');
    for (let i = 0; i < 10; i++) {
      await upload(sellerToken, PNG, 'image/png', productId);
    }
    await http()
      .post('/seller/product-images/upload-intent')
      .set(bearer(sellerToken))
      .send({ declaredSizeBytes: PNG.length, declaredMimeType: 'image/png', productId })
      .expect(409);
  });

  it('توقيع معدّل/منتهٍ ونسخة مختلفة ولا عرض عام قبل النشر أو بعد الإخفاء', async () => {
    const productId = await createProduct(sellerToken, 'draft');
    const image = await upload(sellerToken, PNG, 'image/png', productId);
    // معاينة البائع تعمل للمسودة، والعام لا يرى المنتج أصلاً.
    await http().get(image.url).expect(200);
    await http().get(`/catalog/products/${productId}`).expect(404);
    const tampered = image.url.replace(/token=([^.]+)\./, 'token=$1x.');
    await http().get(tampered).expect(403);
    await http().get(`${image.url}&variant=thumb`).expect(403);

    const signing = app.get(ImageSigningService) as unknown as {
      sign: (payload: object) => string;
    };
    const expired = signing.sign({
      v: 1, purpose: 'upload', imageId: image.id, sellerId: 'seller-alnoor-demo',
      productId, declaredSizeBytes: PNG.length, declaredMimeType: 'image/png',
      exp: Math.floor(Date.now() / 1000) - 10, nonce: randomUUID(),
    });
    await http()
      .put(`/seller/product-images/upload/${expired}`)
      .set('content-type', 'image/png')
      .send(PNG)
      .expect(403);

    await http()
      .post(`/seller/products/${productId}/publish`)
      .set(bearer(sellerToken))
      .send({})
      .expect(200);
    const catalog = await http().get(`/catalog/products/${productId}`).expect(200);
    const publicUrl = catalog.body.data.images[0].url as string;
    await http().get(publicUrl).expect(200);
    await http()
      .post(`/seller/products/${productId}/unpublish`)
      .set(bearer(sellerToken))
      .send({})
      .expect(200);
    await http().get(publicUrl).expect(404);
  });

  it('لا كتابة فوق صورة ولا مسار من العميل: إعادة الرفع 409 وحقول مفتاح/اسم مرفوضة', async () => {
    const { uploadToken, image } = await intent(sellerToken, PNG, 'image/png');
    await http()
      .put(`/seller/product-images/upload/${uploadToken}`)
      .set('content-type', 'image/png')
      .send(PNG)
      .expect(200);
    await http()
      .put(`/seller/product-images/upload/${uploadToken}`)
      .set('content-type', 'image/png')
      .send(WEBP)
      .expect(409);
    for (const extra of [
      { storageKey: '../../etc/passwd' },
      { filename: '../../evil.png' },
      { path: 'products/other.jpg' },
    ]) {
      await http()
        .post('/seller/product-images/upload-intent')
        .set(bearer(sellerToken))
        .send({ declaredSizeBytes: PNG.length, declaredMimeType: 'image/png', ...extra })
        .expect(400);
    }
    const row = await prisma.productImage.findUniqueOrThrow({ where: { id: image.id } });
    expect(row.storageKey).toMatch(/^products\/[0-9a-f-]{36}\.png$/);
  });

  it('تزامن: نفس رابط الرفع فائز واحد، ورفع متوازٍ لمنتج واحد بترتيب فريد', async () => {
    const { uploadToken } = await intent(sellerToken, PNG, 'image/png');
    const put = () =>
      http()
        .put(`/seller/product-images/upload/${uploadToken}`)
        .set('content-type', 'image/png')
        .send(PNG);
    const results = await Promise.all([put(), put()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const productId = await createProduct(sellerToken, 'draft');
    const intents = await Promise.all(
      Array.from({ length: 6 }, () => intent(sellerToken, PNG, 'image/png', productId)),
    );
    const uploads = await Promise.all(
      intents.map((i) =>
        http()
          .put(`/seller/product-images/upload/${i.uploadToken}`)
          .set('content-type', 'image/png')
          .send(PNG),
      ),
    );
    expect(uploads.every((r) => r.status === 200)).toBe(true);
    const rows = await prisma.productImage.findMany({
      where: { productId, status: 'ready' },
      orderBy: { sortOrder: 'asc' },
    });
    expect(rows.map((r) => r.sortOrder)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('انقطاع اتصال منتصف الرفع لا يترك صورة جاهزة ولا ملفاً', async () => {
    const server = app.getHttpServer() as net.Server;
    if (!server.listening) await app.listen(0);
    const address = server.address() as net.AddressInfo;
    const { uploadToken, image } = await intent(sellerToken, JPEG, 'image/jpeg');
    await new Promise<void>((resolve) => {
      const socket = net.connect(address.port, '127.0.0.1', () => {
        socket.write(
          `PUT /seller/product-images/upload/${uploadToken} HTTP/1.1\r\n` +
            `Host: localhost\r\nContent-Type: image/jpeg\r\n` +
            `Content-Length: ${JPEG.length}\r\nConnection: close\r\n\r\n`,
        );
        socket.write(JPEG.subarray(0, 40));
        setTimeout(() => {
          socket.destroy();
          resolve();
        }, 150);
      });
      socket.on('error', () => resolve());
    });
    await new Promise((r) => setTimeout(r, 300));
    const row = await prisma.productImage.findUniqueOrThrow({ where: { id: image.id } });
    expect(row.status).toBe('pending');
    expect(row.storageKey).toBeNull();
    expect(await quarantineFiles()).toEqual([]);
  });

  it('تنظيف: معلقة منتهية وحجر يتيم وإعادة حذف ملف فشل حذفه', async () => {
    const pending = await upload(sellerToken, PNG, 'image/png');
    await prisma.productImage.update({
      where: { id: pending.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const quarantineDir = path.join(storageRoot(), 'quarantine');
    await fs.mkdir(quarantineDir, { recursive: true });
    const orphan = path.join(quarantineDir, `${randomUUID()}.bin`);
    await fs.writeFile(orphan, 'orphan');
    const old = new Date(Date.now() - 2 * 3600_000);
    await fs.utimes(orphan, old, old);

    // صورة يُستبدل ملفها بمجلد فيفشل الحذف ويُسجّل ثم يُعاد.
    const productId = await createProduct(sellerToken, 'draft');
    const image = await upload(sellerToken, PNG, 'image/png', productId);
    const row = await prisma.productImage.findUniqueOrThrow({ where: { id: image.id } });
    const filePath = path.join(storageRoot(), row.storageKey as string);
    await fs.unlink(filePath);
    await fs.mkdir(filePath);
    const deleted = await http()
      .delete(`/seller/product-images/${image.id}`)
      .set(bearer(sellerToken))
      .expect(200);
    expect(deleted.body.data.fileDeletionPending).toBe(true);
    const failed = await prisma.productImage.findUniqueOrThrow({ where: { id: image.id } });
    expect(failed.deleteAttempts).toBeGreaterThan(0);
    expect(failed.lastDeleteError).toBeTruthy();
    await fs.rmdir(filePath);

    const cleanup = await http()
      .post('/admin/product-images/cleanup')
      .set(bearer(adminToken))
      .send({})
      .expect(200);
    expect(cleanup.body.data.cleanedPending).toBeGreaterThanOrEqual(1);
    expect(cleanup.body.data.cleanedQuarantine).toBeGreaterThanOrEqual(1);
    const pendingRow = await prisma.productImage.findUniqueOrThrow({
      where: { id: pending.id },
    });
    expect(pendingRow.status).toBe('deleted');
    expect(pendingRow.fileDeletedAt).toBeTruthy();
    const retried = await prisma.productImage.findUniqueOrThrow({ where: { id: image.id } });
    expect(retried.fileDeletedAt).toBeTruthy();
    await expect(fs.stat(orphan)).rejects.toThrow();
  });

  it('حذف منتج يحذف صوره وملفاتها فقط ولا يمس صور منتج آخر، وإدارة تحذف بسبب وتدقيق', async () => {
    const productA = await createProduct(sellerToken);
    const productB = await createProduct(sellerToken);
    const imageA = await upload(sellerToken, PNG, 'image/png', productA);
    const imageB = await upload(sellerToken, PNG, 'image/png', productB);
    const rowA = await prisma.productImage.findUniqueOrThrow({ where: { id: imageA.id } });
    const rowB = await prisma.productImage.findUniqueOrThrow({ where: { id: imageB.id } });

    await http()
      .delete(`/seller/products/${productA}`)
      .set(bearer(sellerToken))
      .expect(200);
    const afterA = await prisma.productImage.findUniqueOrThrow({ where: { id: imageA.id } });
    expect(afterA.status).toBe('deleted');
    expect(afterA.fileDeletedAt).toBeTruthy();
    await expect(fs.stat(path.join(storageRoot(), rowA.storageKey as string))).rejects.toThrow();
    await expect(fs.stat(path.join(storageRoot(), rowB.storageKey as string))).resolves.toBeTruthy();
    await http().get(imageB.url).expect(200);

    await http()
      .delete(`/admin/product-images/${imageB.id}`)
      .set(bearer(adminToken))
      .send({})
      .expect(400);
    await http()
      .delete(`/admin/product-images/${imageB.id}`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'صورة مخالفة لسياسة المتجر' })
      .expect(200);
    const audit = await http()
      .get(`/admin/product-images/${imageB.id}/audit`)
      .set(bearer(adminToken))
      .expect(200);
    const deleteEntry = audit.body.data.find(
      (a: { action: string }) => a.action === 'deleted',
    );
    expect(deleteEntry.reasonAr).toContain('مخالفة');
    expect(deleteEntry.actorRole).toBe('admin');
    const catalog = await http().get(`/catalog/products/${productB}`).expect(200);
    expect(catalog.body.data.images).toEqual([]);
  });

  it('حفظ منتج لا يمسح صوره المرفوعة، وقيود القاعدة ترفض ready بلا منتج وحالة غريبة', async () => {
    const productId = await createProduct(sellerToken);
    const image = await upload(sellerToken, PNG, 'image/png', productId);
    await http()
      .patch(`/seller/products/${productId}`)
      .set(bearer(sellerToken))
      .send({ descriptionAr: 'وصف محدث بعد رفع الصورة' })
      .expect(200);
    const catalog = await http().get(`/catalog/products/${productId}`).expect(200);
    expect(catalog.body.data.images[0].id).toBe(image.id);

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO product_images (id, status, created_at, updated_at)
         VALUES ('img-bad-ready-${RUN}', 'ready', now(), now())`,
      ),
    ).rejects.toThrow();
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO product_images (id, product_id, status, url, created_at, updated_at)
         VALUES ('img-bad-status-${RUN}', '${productId}', 'weird', 'https://example.com/a.jpg', now(), now())`,
      ),
    ).rejects.toThrow();
  });
});
