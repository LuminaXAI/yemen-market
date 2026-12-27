import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { sanitizeText } from '../src/ops/log-sanitize';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 63: مشاركة خاصة لقائمة محفوظة برابط منتهٍ قابل للإلغاء
 * والتدوير ضد PostgreSQL حقيقي معزول — ملكية/عزل/أدوار/جسم
 * صارم، بصمة فقط بلا خام في قاعدة/قوائم/تدقيق/سجلات، انتهاء/
 * إلغاء/تدوير و404 موحد، معاينة متاح/نافد/غير متاح بخصوصية،
 * نسخ جديد/قائم/دمج/حدود/جزئي، عدم تكرار وتزامن وسباق إلغاء،
 * حقن فشل وrollback، وSeed بلا روابط مشاركة.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};

describe('Saved-list private share links (batch 63)', () => {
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
  async function createProduct(
    role = 'seller',
    options: { priceYer?: number; stock?: number; variantCount?: number } = {},
  ) {
    seq++;
    const sku = `B63-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const count = options.variantCount ?? 1;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج مشاركة ${seq}`,
      nameEn: `Share Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: options.priceYer ?? 10000, status: 'published',
      lowStockThreshold: 1,
      variants: Array.from({ length: count }, (_, i) => ({
        sku: `${sku}-V${i + 1}`, nameAr: `عبوة ${i + 1}`,
        nameEn: `Pack ${i + 1}`, priceDeltaYer: 0,
        stock: options.stock ?? 20, attributes: {},
      })),
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }

  const createList = async (name: string, role = 'customer') =>
    (await http().post('/customer/saved-lists').set(as(role))
      .send({ name }).expect(201)).body.data;
  const addItem = (listId: string, product: any, quantity = 1, variantIndex = 0) =>
    http().post(`/customer/saved-lists/${listId}/items`).set(as('customer'))
      .send({
        productId: product.id,
        variantId: product.variants[variantIndex].id, quantity,
      }).expect(201);
  const detail = async (listId: string, role = 'customer') =>
    (await http().get(`/customer/saved-lists/${listId}`).set(as(role))
      .expect(200)).body.data;
  const createLink = (listId: string, body: any = {}, role = 'customer') =>
    http().post(`/customer/saved-lists/${listId}/share-links`)
      .set(as(role)).send(body);
  const preview = (token: string) =>
    http().get(`/shared-saved-lists/${encodeURIComponent(token)}`);
  const copy = (token: string, body: any, role = 'customer2') =>
    http().post(`/customer/shared-saved-lists/${encodeURIComponent(token)}/copy`)
      .set(as(role)).send(body);

  async function listWithProduct(quantity = 2, priceYer = 10000, stock = 20) {
    const product = await createProduct('seller', { priceYer, stock });
    const list = await createList('مشتريات مشتركة');
    await addItem(list.id, product, quantity);
    return { product, list };
  }

  it('creates once-shown token, stores hash only, revokes and rotates atomically', async () => {
    expect(await prisma.customerSavedListShareLink.count()).toBe(0);
    const { list } = await listWithProduct();
    const issued = (await createLink(list.id).expect(201)).body.data;
    expect(issued.token).toMatch(/^sl_[A-Za-z0-9_-]{43}$/);
    expect(issued.sharePath).toBe(`/shared-list/${issued.token}`);
    expect(issued.link.status).toBe('active');
    // افتراضي معلن 7 أيام.
    const days = (new Date(issued.link.expiresAt).getTime() - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    const row = await prisma.customerSavedListShareLink.findUniqueOrThrow({
      where: { id: issued.link.id },
    });
    expect(row.tokenHash).toBe(
      createHash('sha256').update(issued.token).digest('hex'),
    );
    expect(JSON.stringify(row)).not.toContain(issued.token);

    const listed = (await http()
      .get(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('customer')).expect(200)).body.data;
    expect(listed.activeCount).toBe(1);
    expect(listed.limits).toEqual({
      maxActiveLinks: 5, minExpiresInDays: 1,
      maxExpiresInDays: 30, defaultExpiresInDays: 7,
    });
    expect(JSON.stringify(listed)).not.toContain(issued.token);
    expect(JSON.stringify(listed)).not.toContain(row.tokenHash);

    const seen = (await preview(issued.token).expect(200)).body.data;
    expect(seen.name).toBe('مشتريات مشتركة');
    expect(seen.lineCount).toBe(1);
    expect(seen.items[0]).toMatchObject({
      quantity: 2, status: 'available',
      currentUnitPriceYer: 10000, availableStock: 20,
    });

    // تدوير بلا مدة: انتهاء حالي يبقى، قديم يبطل فوراً، جديد مرة واحدة.
    const rotated = (await http()
      .post(`/customer/saved-lists/${list.id}/share-links/${issued.link.id}/rotate`)
      .set(as('customer')).send({}).expect(200)).body.data;
    expect(rotated.token).not.toBe(issued.token);
    expect(rotated.link.id).toBe(issued.link.id);
    expect(rotated.link.expiresAt).toBe(issued.link.expiresAt);
    await preview(issued.token).expect(404);
    await preview(rotated.token).expect(200);

    const revoked = (await http()
      .delete(`/customer/saved-lists/${list.id}/share-links/${issued.link.id}`)
      .set(as('customer')).expect(200)).body.data;
    expect(revoked.link.status).toBe('revoked');
    expect(revoked.links.activeCount).toBe(0);
    const gone = await preview(rotated.token).expect(404);
    expect(gone.body.code).toBe('SHARED_LIST_NOT_FOUND');
    // إلغاء مكرر عدم تكرار آمن بلا تدقيق ثانٍ، وتدوير ملغى 409.
    await http()
      .delete(`/customer/saved-lists/${list.id}/share-links/${issued.link.id}`)
      .set(as('customer')).expect(200);
    await http()
      .post(`/customer/saved-lists/${list.id}/share-links/${issued.link.id}/rotate`)
      .set(as('customer')).send({}).expect(409);

    const audit = await http()
      .get('/admin/audit?source=saved_list&pageSize=100')
      .set(as('admin')).expect(200);
    const actions = audit.body.data.map((i: any) => i.action);
    expect(actions).toContain('share_link_created');
    expect(actions).toContain('share_link_rotated');
    expect(actions.filter((a: string) => a === 'share_link_revoked'))
      .toHaveLength(1);
    const ops = await prisma.customerSavedListOperation.findMany();
    const opsJson = JSON.stringify(ops);
    expect(opsJson).not.toContain(issued.token);
    expect(opsJson).not.toContain(rotated.token);
    expect(opsJson).not.toContain(row.tokenHash);
    // السجلات المنقاة تحجب الخام والمسار.
    expect(sanitizeText(`GET /shared-saved-lists/${issued.token} 200`))
      .not.toContain(issued.token);
    expect(sanitizeText(`token ${rotated.token}`)).not.toContain(rotated.token);
  });

  it('enforces ownership, roles, strict body, expiry bounds and active limit', async () => {
    const { list } = await listWithProduct();
    const issued = (await createLink(list.id, { expiresInDays: 30 })
      .expect(201)).body.data;
    // قائمة غيره 404 في كل إدارة، بلا تسريب.
    await createLink(list.id, {}, 'customer2').expect(404);
    await http().get(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('customer2')).expect(404);
    await http().delete(
      `/customer/saved-lists/${list.id}/share-links/${issued.link.id}`,
    ).set(as('customer2')).expect(404);
    await http().post(
      `/customer/saved-lists/${list.id}/share-links/${issued.link.id}/rotate`,
    ).set(as('customer2')).send({}).expect(404);
    // رابط غير موجود في قائمتي 404.
    await http().delete(
      `/customer/saved-lists/${list.id}/share-links/${randomUUID()}`,
    ).set(as('customer')).expect(404);
    // أدوار خاطئة 403 وبلا جلسة 401.
    for (const role of ['seller', 'admin', 'driver']) {
      await createLink(list.id, {}, role).expect(403);
      await copy(issued.token, { newListName: 'نسخة' }, role).expect(403);
    }
    await http().post(`/customer/saved-lists/${list.id}/share-links`)
      .send({}).expect(401);
    await http().post(
      `/customer/shared-saved-lists/${issued.token}/copy`,
    ).send({ newListName: 'نسخة' }).expect(401);
    // جسم صارم وحدود مدة.
    await createLink(list.id, { expiresInDays: 0 }).expect(400);
    await createLink(list.id, { expiresInDays: 31 }).expect(400);
    await createLink(list.id, { expiresInDays: 1.5 }).expect(400);
    await createLink(list.id, { expiresInDays: '7' }).expect(400);
    await createLink(list.id, { token: 'x' }).expect(400);
    await http().post(
      `/customer/saved-lists/${list.id}/share-links/${issued.link.id}/rotate`,
    ).set(as('customer')).send({ expiresInDays: 99 }).expect(400);

    // حد 5 نشطة: واحد قائم + 4 = 5، السادس 409، وبعد إلغاء يقبل.
    for (let i = 0; i < 4; i++) await createLink(list.id).expect(201);
    const over = await createLink(list.id).expect(409);
    expect(over.body.code).toBe('SHARE_LINK_LIMIT');
    await http().delete(
      `/customer/saved-lists/${list.id}/share-links/${issued.link.id}`,
    ).set(as('customer')).expect(200);
    await createLink(list.id).expect(201);
    // منتهٍ لا يحسب نشطاً ولا يُدوَّر.
    const anyLink = await prisma.customerSavedListShareLink.findFirstOrThrow({
      where: { listId: list.id, revokedAt: null },
    });
    await prisma.customerSavedListShareLink.update({
      where: { id: anyLink.id },
      data: {
        createdAt: new Date(Date.now() - 86400000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    await createLink(list.id).expect(201);
    await http().post(
      `/customer/saved-lists/${list.id}/share-links/${anyLink.id}/rotate`,
    ).set(as('customer')).send({}).expect(409);
    const listed = (await http()
      .get(`/customer/saved-lists/${list.id}/share-links`)
      .set(as('customer')).expect(200)).body.data;
    expect(listed.links.some((l: any) => l.status === 'expired')).toBe(true);
    expect(listed.activeCount).toBe(5);
  });

  it('preview shows safe current lines only and unavailable as name/status', async () => {
    const available = await createProduct('seller', { priceYer: 12000, stock: 9 });
    const oos = await createProduct('seller', { priceYer: 8000, stock: 5 });
    const gone = await createProduct('seller', { priceYer: 7000, stock: 5 });
    const list = await createList('معاينة آمنة');
    await addItem(list.id, available, 3);
    await addItem(list.id, oos, 2);
    await addItem(list.id, gone, 4);
    await prisma.productImage.create({
      data: {
        id: randomUUID(), productId: available.id,
        sellerId: available.sellerId,
        url: 'https://example.invalid/demo.jpg', isDemo: true,
        status: 'ready', altAr: 'صورة تجريبية', altEn: 'Demo image',
      },
    });
    await prisma.productVariant.update({
      where: { id: oos.variants[0].id }, data: { stock: 0 },
    });
    await prisma.product.update({
      where: { id: gone.id },
      data: { status: 'draft', archivedAt: new Date(), priceYer: 777777 },
    });
    const issued = (await createLink(list.id).expect(201)).body.data;
    const seen = (await preview(issued.token).expect(200)).body.data;
    expect(seen.lineCount).toBe(3);
    expect(seen.totalQuantity).toBe(5);
    const byProduct = new Map<string, any>(seen.items.map((i: any) => [i.productId, i]));
    expect(byProduct.get(available.id)).toMatchObject({
      quantity: 3, status: 'available', currentUnitPriceYer: 12000,
      availableStock: 9,
      image: { url: 'https://example.invalid/demo.jpg', isDemo: true },
    });
    expect(byProduct.get(available.id).productSlug).toBeTruthy();
    expect(byProduct.get(oos.id)).toMatchObject({
      quantity: 2, status: 'out_of_stock', reason: 'out_of_stock',
      currentUnitPriceYer: 8000, availableStock: 0,
    });
    expect(byProduct.get(gone.id)).toMatchObject({
      quantity: null, status: 'unavailable', reason: 'product_archived',
      currentUnitPriceYer: null, availableStock: null,
      productSlug: null, image: null,
    });
    expect(byProduct.get(gone.id).productNameAr).toBeTruthy();
    const json = JSON.stringify(seen);
    expect(json).not.toContain('777777');
    expect(json).not.toContain(PHONES.customer);
    for (const key of ['customerId', 'owner', 'phone', 'listId', 'tokenHash']) {
      expect(json).not.toContain(`"${key}"`);
    }
    // مسجل أيضاً يرى المعاينة نفسها.
    const asCustomer = await http()
      .get(`/shared-saved-lists/${issued.token}`)
      .set(as('customer2')).expect(200);
    expect(asCustomer.body.data.name).toBe('معاينة آمنة');
  });

  it('invalid, expired and revoked links share one unified 404', async () => {
    const { list } = await listWithProduct();
    const issued = (await createLink(list.id).expect(201)).body.data;
    const bodies: any[] = [];
    bodies.push((await preview('garbage').expect(404)).body);
    bodies.push((await preview(`sl_${'A'.repeat(43)}`).expect(404)).body);
    await prisma.customerSavedListShareLink.update({
      where: { id: issued.link.id },
      data: {
        createdAt: new Date(Date.now() - 86400000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    bodies.push((await preview(issued.token).expect(404)).body);
    bodies.push((await copy(issued.token, { newListName: 'نسخة' })
      .expect(404)).body);
    const second = (await createLink(list.id).expect(201)).body.data;
    await http().delete(
      `/customer/saved-lists/${list.id}/share-links/${second.link.id}`,
    ).set(as('customer')).expect(200);
    bodies.push((await preview(second.token).expect(404)).body);
    for (const body of bodies) {
      expect(body.code).toBe('SHARED_LIST_NOT_FOUND');
      expect(body.messageAr).toBe(bodies[0].messageAr);
      expect(JSON.stringify(body)).not.toContain(list.id);
      expect(JSON.stringify(body)).not.toContain('مشتريات مشتركة');
    }
  });

  it('copies into a new list with current snapshot and explicit skips', async () => {
    const available = await createProduct('seller', { priceYer: 10000, stock: 9 });
    const oos = await createProduct('seller', { priceYer: 8000, stock: 5 });
    const gone = await createProduct('seller', { priceYer: 7000, stock: 5 });
    const list = await createList('مصدر النسخ');
    await addItem(list.id, available, 3);
    await addItem(list.id, oos, 2);
    await addItem(list.id, gone, 4);
    await prisma.productVariant.update({
      where: { id: oos.variants[0].id }, data: { stock: 0 },
    });
    await prisma.product.update({
      where: { id: gone.id }, data: { status: 'draft' },
    });
    // سعر حالي مختلف عن لقطة المصدر: لقطة النسخ هي الحالي.
    await prisma.product.update({
      where: { id: available.id }, data: { priceYer: 11000 },
    });
    const issued = (await createLink(list.id).expect(201)).body.data;
    const result = (await copy(issued.token, { newListName: 'نسختي' })
      .expect(200)).body.data;
    expect(result.createdNewList).toBe(true);
    expect(result.replayed).toBe(false);
    expect(result.summary).toEqual({
      requestedLines: 3, addedLines: 2, partialLines: 0, skippedLines: 1,
      requestedUnits: 9, addedUnits: 5,
    });
    const byProduct = new Map<string, any>(result.items.map((i: any) => [i.productId, i]));
    expect(byProduct.get(available.id)).toMatchObject({
      status: 'added', addedQuantity: 3, currentUnitPriceYer: 11000,
      snapshotUnitPriceYer: 11000,
    });
    expect(byProduct.get(oos.id)).toMatchObject({
      status: 'added', addedQuantity: 2, availableStock: 0,
    });
    expect(byProduct.get(gone.id)).toMatchObject({
      status: 'skipped', addedQuantity: 0, reason: 'product_unpublished',
      currentUnitPriceYer: null,
    });
    const target = await detail(result.targetListId, 'customer2');
    expect(target.items).toHaveLength(2);
    expect(target.items.find((i: any) => i.productId === available.id)
      .unitPriceAtAddYer).toBe(11000);
    // المصدر لم يتغير.
    const source = await detail(list.id);
    expect(source.items).toHaveLength(3);
    expect(source.items.find((i: any) => i.productId === available.id)
      .quantity).toBe(3);
    // تدقيق نسخ بلا خام/بصمة.
    const ops = await prisma.customerSavedListOperation.findMany({
      where: { action: 'shared_list_copied' },
    });
    expect(ops).toHaveLength(1);
    expect(JSON.stringify(ops)).not.toContain(issued.token);
  });

  it('copies into owned list with merge cap, line limit and list limit', async () => {
    const product = await createProduct('seller', { stock: 500 });
    const list = await createList('مصدر دمج');
    await addItem(list.id, product, 5);
    const issued = (await createLink(list.id).expect(201)).body.data;

    const mine = await createList('قائمتي', 'customer2');
    await http().post(`/customer/saved-lists/${mine.id}/items`)
      .set(as('customer2'))
      .send({
        productId: product.id, variantId: product.variants[0].id, quantity: 97,
      }).expect(201);
    const merged = (await copy(issued.token, { targetListId: mine.id })
      .expect(200)).body.data;
    expect(merged.items[0]).toMatchObject({
      status: 'partial', addedQuantity: 2, targetQuantityAfter: 99,
      reason: 'quantity_limit',
    });
    const again = (await copy(issued.token, { targetListId: mine.id })
      .expect(200)).body.data;
    expect(again.items[0]).toMatchObject({
      status: 'skipped', addedQuantity: 0, targetQuantityAfter: 99,
    });

    // هدف غير مملوك 404، هدفان/لا هدف 400، نفس القائمة 400، اسم خطر 400.
    await copy(issued.token, { targetListId: list.id }).expect(404);
    await copy(issued.token, {
      targetListId: mine.id, newListName: 'أخرى',
    }).expect(400);
    await copy(issued.token, {}).expect(400);
    await copy(issued.token, { newListName: '<b>خطر</b>' }).expect(400);
    await copy(issued.token, { targetListId: list.id }, 'customer')
      .expect(400);

    // حد 100 سطر: هدف فيه 99 سطراً، مصدر بسطرين جديدين.
    const many = await createProduct('seller', { stock: 5 });
    // 98 متغيراً إضافياً مباشرة في القاعدة لبلوغ 99 سطراً في الهدف.
    const extraVariants = Array.from({ length: 98 }, (_, i) => ({
      id: randomUUID(), productId: many.id, sellerId: many.sellerId,
      sku: `${many.sku}-X${i + 1}`, nameAr: `عبوة إضافية ${i + 1}`,
      nameEn: `Extra pack ${i + 1}`, priceDeltaYer: 0, stock: 5,
    }));
    await prisma.productVariant.createMany({ data: extraVariants });
    many.variants = [...many.variants, ...extraVariants];
    const full = await createList('ممتلئة', 'customer2');
    const copier = await prisma.user.findFirstOrThrow({
      where: { phone: { contains: PHONES.customer2 } },
    });
    await prisma.customerSavedListItem.createMany({
      data: many.variants.map((v: any) => ({
        listId: full.id, customerId: copier.id, productId: many.id,
        variantId: v.id, sellerId: many.sellerId, quantity: 1,
        unitPriceAtAddYer: 10000,
        productNameAr: many.nameAr, productNameEn: many.nameEn,
        variantNameAr: v.nameAr, variantNameEn: v.nameEn,
      })),
    });
    const two = await createProduct('seller', { stock: 5, variantCount: 2 });
    const source2 = await createList('مصدر سطرين');
    await addItem(source2.id, two, 1, 0);
    await addItem(source2.id, two, 1, 1);
    const issued2 = (await createLink(source2.id).expect(201)).body.data;
    const lineResult = (await copy(issued2.token, { targetListId: full.id })
      .expect(200)).body.data;
    expect(lineResult.items.map((i: any) => i.status))
      .toEqual(['added', 'skipped']);
    expect(lineResult.items[1].reason).toBe('line_limit');
    expect((await detail(full.id, 'customer2')).items).toHaveLength(100);

    // حد 20 قائمة: نسخ لقائمة جديدة 409 والقائمة القائمة تعمل.
    const current = await prisma.customerSavedList.count({
      where: { customerId: copier.id },
    });
    for (let i = current; i < 20; i++) {
      await prisma.customerSavedList.create({
        data: { id: randomUUID(), customerId: copier.id, name: `قائمة ${i}` },
      });
    }
    const over = await copy(issued2.token, { newListName: 'زائدة' }).expect(409);
    expect(over.body.code).toBe('SAVED_LIST_LIMIT');
    await copy(issued2.token, { targetListId: mine.id }).expect(200);
  });

  it('idempotency replay, conflict and concurrent same key copy once', async () => {
    const { list } = await listWithProduct(4);
    const issued = (await createLink(list.id).expect(201)).body.data;
    const body = { newListName: 'نسخة واحدة', idempotencyKey: 'copy-key-0001' };
    const first = (await copy(issued.token, body).expect(200)).body.data;
    const replay = (await copy(issued.token, body).expect(200)).body.data;
    expect(replay.replayed).toBe(true);
    expect(replay.targetListId).toBe(first.targetListId);
    expect(replay.summary).toEqual(first.summary);
    expect((await detail(first.targetListId, 'customer2')).items[0].quantity)
      .toBe(4);
    await copy(issued.token, {
      newListName: 'طلب مختلف', idempotencyKey: 'copy-key-0001',
    }).expect(409);

    const concurrentBody = {
      newListName: 'نسخة متزامنة', idempotencyKey: 'copy-key-0002',
    };
    const [a, b] = await Promise.all([
      copy(issued.token, concurrentBody),
      copy(issued.token, concurrentBody),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.data.targetListId).toBe(b.body.data.targetListId);
    expect([a.body.data.replayed, b.body.data.replayed].sort())
      .toEqual([false, true]);
    expect((await detail(a.body.data.targetListId, 'customer2'))
      .items[0].quantity).toBe(4);
  });

  it('concurrent copies respect quantity cap and concurrent creates respect limit', async () => {
    const { list, product } = await listWithProduct(60, 10000, 500);
    const issued = (await createLink(list.id).expect(201)).body.data;
    const mine = await createList('هدف متزامن', 'customer2');
    const results = await Promise.all([
      copy(issued.token, { targetListId: mine.id }),
      copy(issued.token, { targetListId: mine.id }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const added = results.reduce(
      (sum, r) => sum + r.body.data.summary.addedUnits, 0,
    );
    expect(added).toBe(99);
    const target = await detail(mine.id, 'customer2');
    expect(target.items).toHaveLength(1);
    expect(target.items[0].quantity).toBe(99);
    expect(target.items[0].productId).toBe(product.id);

    const fresh = await createList('حد متزامن');
    const creates = await Promise.all(
      Array.from({ length: 7 }, () => createLink(fresh.id)),
    );
    expect(creates.filter((r) => r.status === 201)).toHaveLength(5);
    expect(creates.filter((r) => r.status === 409)).toHaveLength(2);
  });

  it('revoke race never copies after a committed revoke', async () => {
    const { list } = await listWithProduct(3);
    const issued = (await createLink(list.id).expect(201)).body.data;
    const mine = await createList('هدف سباق', 'customer2');
    const [copyRes, revokeRes] = await Promise.all([
      copy(issued.token, { targetListId: mine.id }),
      http().delete(
        `/customer/saved-lists/${list.id}/share-links/${issued.link.id}`,
      ).set(as('customer')),
    ]);
    expect(revokeRes.status).toBe(200);
    const target = await detail(mine.id, 'customer2');
    if (copyRes.status === 200) {
      // النسخ التزم قبل الإلغاء: لقطة كاملة مرة واحدة.
      expect(target.items).toHaveLength(1);
      expect(target.items[0].quantity).toBe(3);
    } else {
      expect(copyRes.status).toBe(404);
      expect(copyRes.body.code).toBe('SHARED_LIST_NOT_FOUND');
      expect(target.items).toHaveLength(0);
    }
    // بعد الإلغاء الملتزم لا نسخ ولا معاينة.
    await copy(issued.token, { targetListId: mine.id }).expect(404);
    await preview(issued.token).expect(404);
  });

  it('mid-transaction failure rolls back copy and rotation fully', async () => {
    const { list } = await listWithProduct(2);
    const issued = (await createLink(list.id).expect(201)).body.data;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b63_fail_op() RETURNS trigger AS $$
      BEGIN
        IF NEW.action IN ('shared_list_copied', 'share_link_rotated') THEN
          RAISE EXCEPTION 'b63 injected failure';
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b63_fail_op_trg BEFORE INSERT
      ON customer_saved_list_operations
      FOR EACH ROW EXECUTE FUNCTION b63_fail_op()`);
    try {
      const body = {
        newListName: 'نسخة فاشلة', idempotencyKey: 'copy-key-fail1',
      };
      const failed = await copy(issued.token, body);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      // لا قائمة هدف ولا أسطر ولا سجل عملية بعد rollback.
      const copierLists = (await http().get('/customer/saved-lists')
        .set(as('customer2')).expect(200)).body.data;
      expect(copierLists.lists.map((l: any) => l.name))
        .not.toContain('نسخة فاشلة');
      expect(await prisma.customerSavedListOperation.count({
        where: { action: 'shared_list_copied' },
      })).toBe(0);

      const rotateFailed = await http().post(
        `/customer/saved-lists/${list.id}/share-links/${issued.link.id}/rotate`,
      ).set(as('customer')).send({});
      expect(rotateFailed.status).toBeGreaterThanOrEqual(500);
      // الرابط القديم ما يزال يعمل بعد rollback التدوير.
      await preview(issued.token).expect(200);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b63_fail_op_trg ON customer_saved_list_operations',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b63_fail_op()');
    }
    // إعادة بنفس المفتاح بعد زوال الفشل تنجح مرة واحدة.
    const body = {
      newListName: 'نسخة فاشلة', idempotencyKey: 'copy-key-fail1',
    };
    const ok = (await copy(issued.token, body).expect(200)).body.data;
    expect(ok.summary.addedUnits).toBe(2);
    const replay = (await copy(issued.token, body).expect(200)).body.data;
    expect(replay.replayed).toBe(true);
    const rotated = (await http().post(
      `/customer/saved-lists/${list.id}/share-links/${issued.link.id}/rotate`,
    ).set(as('customer')).send({ expiresInDays: 1 }).expect(200)).body.data;
    await preview(issued.token).expect(404);
    await preview(rotated.token).expect(200);
  });

  it('deleting the list kills its links; empty list shares and copies as zero', async () => {
    const empty = await createList('فارغة مشتركة');
    const issued = (await createLink(empty.id).expect(201)).body.data;
    const seen = (await preview(issued.token).expect(200)).body.data;
    expect(seen).toMatchObject({ lineCount: 0, totalQuantity: 0, items: [] });
    const result = (await copy(issued.token, { newListName: 'نسخة فارغة' })
      .expect(200)).body.data;
    expect(result.summary).toEqual({
      requestedLines: 0, addedLines: 0, partialLines: 0, skippedLines: 0,
      requestedUnits: 0, addedUnits: 0,
    });
    await http().delete(`/customer/saved-lists/${empty.id}`)
      .set(as('customer')).expect(200);
    await preview(issued.token).expect(404);
    expect(await prisma.customerSavedListShareLink.count({
      where: { listId: empty.id },
    })).toBe(0);
  });
});
