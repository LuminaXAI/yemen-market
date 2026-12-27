import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 64: إحصاءات مجملة لروابط مشاركة القوائم وإشعار مالك
 * عند النسخ ضد PostgreSQL حقيقي معزول — عدّ معاينة ناجحة ونسخ
 * ملتزم فقط، بلا هوية زائر/ناسخ في عدّاد أو إشعار، إشعار واحد
 * كحد أقصى كل 24 ساعة لكل رابط، إعادة بلا عدّ ثانٍ، تزامن
 * بعدّ دقيق، تدوير يصفّر، وحقن فشل يرجع بالكل.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
const TYPE = 'saved_list_copied';

describe('Saved-list share link stats and owner copy notice (batch 64)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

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
  async function listWithProduct(quantity = 2) {
    seq++;
    const sku = `B64-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const product = (await http().post('/seller/products').set(as('seller')).send({
      sku, categoryId: 'cat-food', nameAr: `منتج إحصاء ${seq}`,
      nameEn: `Stats Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: 10000, status: 'published', lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة', nameEn: 'Pack',
        priceDeltaYer: 0, stock: 20, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201)).body.data;
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمة إحصاء' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer')).send({
        productId: product.id, variantId: product.variants[0].id, quantity,
      }).expect(201);
    const issued = (await http()
      .post(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('customer')).send({}).expect(201)).body.data;
    return { product, list, issued };
  }
  const overview = async (listId: string, role = 'customer') =>
    (await http().get(`/customer/saved-lists/${listId}/share-links`)
      .set(as(role)).expect(200)).body.data;
  const preview = (token: string) =>
    http().get(`/shared-saved-lists/${encodeURIComponent(token)}`);
  const copy = (token: string, body: any, role = 'customer2') =>
    http().post(`/customer/shared-saved-lists/${encodeURIComponent(token)}/copy`)
      .set(as(role)).send(body);
  const events = () => prisma.outboxEvent.findMany({
    where: { eventType: TYPE }, orderBy: { seq: 'asc' },
  });
  async function processOutbox() {
    const repo = new PrismaDeliveryRepository(app.get(PrismaService));
    await repo.processOutbox({ limit: 100, workerId: 'b64', nowMs: Date.now() });
  }

  it('counts successful previews and committed copies; owner notified without copier identity', async () => {
    const { list, issued } = await listWithProduct(2);
    expect(issued.link).toMatchObject({
      previewCount: 0, copyCount: 0,
      lastPreviewedAt: null, lastCopiedAt: null,
    });
    expect(issued.links.stats).toEqual({
      totalPreviews: 0, totalCopies: 0,
      lastPreviewedAt: null, lastCopiedAt: null,
    });

    await preview(issued.token).expect(200);
    await preview(issued.token).expect(200);
    const copied = (await copy(issued.token, { newListName: 'نسختي' })
      .expect(200)).body.data;
    expect(copied.summary.addedUnits).toBe(2);

    const seen = await overview(list.id);
    expect(seen.links[0]).toMatchObject({ previewCount: 2, copyCount: 1 });
    expect(seen.links[0].lastPreviewedAt).toBeTruthy();
    expect(seen.links[0].lastCopiedAt).toBeTruthy();
    expect(seen.stats.totalPreviews).toBe(2);
    expect(seen.stats.totalCopies).toBe(1);
    expect(seen.stats.lastCopiedAt).toBe(seen.links[0].lastCopiedAt);

    const ev = await events();
    expect(ev).toHaveLength(1);
    const owner = await prisma.user.findUniqueOrThrow({
      where: { phone: `+967${PHONES.customer}` },
    });
    const copier = await prisma.user.findUniqueOrThrow({
      where: { phone: `+967${PHONES.customer2}` },
    });
    expect(ev[0].recipientUserId).toBe(owner.id);
    const payloadJson = JSON.stringify(ev[0].payload);
    expect(payloadJson).not.toContain(copier.id);
    expect(payloadJson).not.toContain(PHONES.customer2);
    expect(payloadJson).not.toContain(`+967${PHONES.customer2}`);
    expect(payloadJson).not.toContain(issued.token);
    expect(payloadJson).toContain('قائمة إحصاء');

    await processOutbox();
    const notes = await prisma.notification.findMany({ where: { type: TYPE } });
    expect(notes).toHaveLength(1);
    expect(notes[0].userId).toBe(owner.id);
    expect(notes[0].category).toBe('inventory');
    expect(notes[0].linkPath).toBe('/saved-lists');
    expect(JSON.stringify(notes[0])).not.toContain(copier.id);
    // معالجة ثانية لا تكرر الإشعار.
    await processOutbox();
    expect(await prisma.notification.count({ where: { type: TYPE } })).toBe(1);
    // الناسخ لا يصله إشعار نسخ.
    expect(await prisma.notification.count({
      where: { type: TYPE, userId: copier.id },
    })).toBe(0);
  });

  it('invalid, revoked and expired links never count; stats are owner-only', async () => {
    const { list, issued } = await listWithProduct();
    await preview('sl_' + 'A'.repeat(43)).expect(404);
    await copy('sl_' + 'A'.repeat(43), { newListName: 'x' }).expect(404);

    // انتهاء: قدّم الانتهاء إلى الماضي مباشرة في القاعدة.
    await prisma.customerSavedListShareLink.update({
      where: { id: issued.link.id },
      data: {
        createdAt: new Date(Date.now() - 2 * 86400000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    await preview(issued.token).expect(404);
    await copy(issued.token, { newListName: 'x' }).expect(404);
    let seen = await overview(list.id);
    expect(seen.links[0]).toMatchObject({
      status: 'expired', previewCount: 0, copyCount: 0,
    });
    expect(await events()).toHaveLength(0);

    // رابط ثانٍ يُلغى بعد معاينة واحدة: العدّ يبقى ولا يزيد بعد الإلغاء.
    const second = (await http()
      .post(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('customer')).send({}).expect(201)).body.data;
    await preview(second.token).expect(200);
    await http().delete(
      `/customer/saved-lists/${list.id}/share-links/${second.link.id}`,
    ).set(as('customer')).expect(200);
    await preview(second.token).expect(404);
    await copy(second.token, { newListName: 'x' }).expect(404);
    seen = await overview(list.id);
    const revoked = seen.links.find((l: any) => l.id === second.link.id);
    expect(revoked).toMatchObject({
      status: 'revoked', previewCount: 1, copyCount: 0,
    });
    expect(seen.stats).toMatchObject({ totalPreviews: 1, totalCopies: 0 });

    // عزل: عميل آخر 404، بائع 403، بلا جلسة 401.
    await http().get(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('customer2')).expect(404);
    await http().get(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('seller')).expect(403);
    await http().get(`/customer/saved-lists/${list.id}/share-links`)
      .expect(401);
  });

  it('replay does not recount; notice throttled 24h per link; self-copy counts silently', async () => {
    const { list, issued } = await listWithProduct(1);
    const body = { newListName: 'نسخة أولى', idempotencyKey: 'b64-copy-key-1' };
    await copy(issued.token, body).expect(200);
    const replay = (await copy(issued.token, body).expect(200)).body.data;
    expect(replay.replayed).toBe(true);
    let seen = await overview(list.id);
    expect(seen.links[0].copyCount).toBe(1);
    expect(await events()).toHaveLength(1);

    // نسخ ثانٍ حقيقي داخل 24 ساعة: يُعدّ ولا إشعار ثانٍ.
    await copy(issued.token, { newListName: 'نسخة ثانية' }).expect(200);
    seen = await overview(list.id);
    expect(seen.links[0].copyCount).toBe(2);
    expect(await events()).toHaveLength(1);

    // بعد مرور النافذة (تقديم آخر إشعار 25 ساعة) يعود الإشعار.
    await prisma.customerSavedListShareLink.update({
      where: { id: issued.link.id },
      data: { lastCopyNotifiedAt: new Date(Date.now() - 25 * 3600 * 1000) },
    });
    await copy(issued.token, { newListName: 'نسخة ثالثة' }).expect(200);
    seen = await overview(list.id);
    expect(seen.links[0].copyCount).toBe(3);
    expect(await events()).toHaveLength(2);

    // نسخ المالك قائمته إلى قائمة أخرى يملكها: يُعدّ بلا إشعار.
    const own = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'هدف المالك' }).expect(201)).body.data;
    await copy(issued.token, { targetListId: own.id }, 'customer').expect(200);
    seen = await overview(list.id);
    expect(seen.links[0].copyCount).toBe(4);
    expect(await events()).toHaveLength(2);
  });

  it('concurrent previews and copies count exactly once each, one notice', async () => {
    const { list, issued } = await listWithProduct(1);
    const previews = await Promise.all(
      Array.from({ length: 10 }, () => preview(issued.token)),
    );
    expect(previews.map((r) => r.status)).toEqual(Array(10).fill(200));
    const copies = await Promise.all([
      copy(issued.token, { newListName: 'متزامنة أ' }),
      copy(issued.token, { newListName: 'متزامنة ب' }),
    ]);
    expect(copies.map((r) => r.status)).toEqual([200, 200]);
    const seen = await overview(list.id);
    expect(seen.links[0]).toMatchObject({ previewCount: 10, copyCount: 2 });
    expect(seen.stats).toMatchObject({ totalPreviews: 10, totalCopies: 2 });
    expect(await events()).toHaveLength(1);
  });

  it('rotation resets counters and notice window; old token counts nothing', async () => {
    const { list, issued } = await listWithProduct(1);
    await preview(issued.token).expect(200);
    await copy(issued.token, { newListName: 'قبل التدوير' }).expect(200);
    const rotated = (await http().post(
      `/customer/saved-lists/${list.id}/share-links/${issued.link.id}/rotate`,
    ).set(as('customer')).send({}).expect(200)).body.data;
    expect(rotated.link).toMatchObject({
      previewCount: 0, copyCount: 0,
      lastPreviewedAt: null, lastCopiedAt: null,
    });
    await preview(issued.token).expect(404);
    await copy(issued.token, { newListName: 'قديم' }).expect(404);
    await preview(rotated.token).expect(200);
    // إشعار جديد مسموح بعد التدوير رغم نسخ قبل أقل من 24 ساعة.
    await copy(rotated.token, { newListName: 'بعد التدوير' }).expect(200);
    const seen = await overview(list.id);
    expect(seen.links[0]).toMatchObject({ previewCount: 1, copyCount: 1 });
    expect(await events()).toHaveLength(2);
  });

  it('mid-transaction failure rolls back copy, counter and notice together', async () => {
    const { list, issued } = await listWithProduct(2);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b64_fail_op() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'shared_list_copied' THEN
          RAISE EXCEPTION 'b64 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b64_fail_op_trg BEFORE INSERT
      ON customer_saved_list_operations
      FOR EACH ROW EXECUTE FUNCTION b64_fail_op()`);
    try {
      const failed = await copy(issued.token, {
        newListName: 'نسخة فاشلة', idempotencyKey: 'b64-copy-fail-1',
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const seen = await overview(list.id);
      expect(seen.links[0]).toMatchObject({
        copyCount: 0, lastCopiedAt: null,
      });
      expect(await events()).toHaveLength(0);
      const copierLists = (await http().get('/customer/saved-lists')
        .set(as('customer2')).expect(200)).body.data;
      expect(copierLists.lists.map((l: any) => l.name))
        .not.toContain('نسخة فاشلة');
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b64_fail_op_trg ON customer_saved_list_operations',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b64_fail_op()');
    }
    // إعادة بنفس المفتاح بعد زوال الفشل تنجح مرة واحدة وتُعدّ مرة.
    const ok = (await copy(issued.token, {
      newListName: 'نسخة فاشلة', idempotencyKey: 'b64-copy-fail-1',
    }).expect(200)).body.data;
    expect(ok.summary.addedUnits).toBe(2);
    const seen = await overview(list.id);
    expect(seen.links[0].copyCount).toBe(1);
    expect(await events()).toHaveLength(1);
  });
});
