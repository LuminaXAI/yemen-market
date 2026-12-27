import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 58: جرد مخزون البائع وتسوية الفروقات ضد PostgreSQL
 * معزول — لقطة ثابتة، عدّ جزئي وفروقات خادمية، تطبيق ذري
 * يرفض كاملاً عند تعارض وسيط بلا أثر، إعادة لقطة تحفظ
 * المعدود، عدم تكرار إنشاء/تطبيق وتزامن، حقن فشل منتصف
 * المعاملة، عزل بائع وأدوار وموقوف وتحقق جسم، محذوف/مؤرشف
 * بعد اللقطة، مفضلة 0 إلى >0 وتنبيهات نفاد/انخفاض بلا تكرار،
 * وحدود جلسات مفتوحة ونطاق all.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};

describe('Seller stock count (batch 58)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  const base = '/seller/inventory/stock-counts';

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
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(
    role = 'seller',
    stocks: number[] = [10],
    options: { threshold?: number; status?: string } = {},
  ) {
    seq++;
    const sku = `B58-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج جرد ${seq}`,
      nameEn: `Count Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: 10000, status: options.status ?? 'published',
      lowStockThreshold: options.threshold ?? 1,
      variants: stocks.map((stock, i) => ({
        sku: `${sku}-V${i + 1}`, nameAr: `عبوة ${i + 1}`,
        nameEn: `Pack ${i + 1}`, priceDeltaYer: 0, stock, attributes: {},
      })),
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }

  async function createCount(productIds: string[], extra: object = {}, role = 'seller') {
    const res = await http().post(base).set(as(role))
      .send({ scope: 'products', productIds, ...extra }).expect(201);
    return res.body.data;
  }

  async function countLines(
    session: any, quantities: Record<string, number | null>, role = 'seller',
  ) {
    const lines = session.lines
      .filter((l: any) => l.variantId in quantities)
      .map((l: any) => ({ lineId: l.id, countedQuantity: quantities[l.variantId] }));
    const res = await http().patch(`${base}/${session.id}/counts`)
      .set(as(role)).send({ lines, expectedVersion: session.version }).expect(200);
    return res.body.data;
  }

  async function stockOf(variantId: string): Promise<number> {
    return (await prisma.productVariant.findUniqueOrThrow({
      where: { id: variantId },
    })).stock;
  }

  it('snapshot, partial count, summary, apply with audited movements and unified audit', async () => {
    const p1 = await createProduct('seller', [10, 4]);
    const p2 = await createProduct('seller', [7]);
    const session = await createCount([p1.id, p2.id], { note: 'جرد أسبوعي' });
    expect(session.status).toBe('draft');
    expect(session.summary).toMatchObject({
      totalLines: 3, countedLines: 0, uncountedLines: 3, conflictLines: 0,
    });
    const line0 = session.lines.find((l: any) => l.variantId === p1.variants[0].id);
    expect(line0).toMatchObject({
      productSku: p1.sku, variantSku: p1.variants[0].sku,
      productNameEn: p1.nameEn, systemQuantity: 10,
      countedQuantity: null, difference: null, currentStock: 10,
    });

    // تطبيق قبل اكتمال العدّ مرفوض.
    const early = await http().post(`${base}/${session.id}/apply`)
      .set(as('seller')).send({}).expect(409);
    expect(early.body.code).toBe('STOCK_COUNT_NOT_READY');
    expect(early.body.uncountedLines).toBe(3);

    let current = await countLines(session, { [p1.variants[0].id]: 8 });
    expect(current.status).toBe('counting');
    expect(current.summary).toMatchObject({
      countedLines: 1, shortageLines: 1, shortageUnits: 2,
    });
    current = await countLines(current, {
      [p1.variants[1].id]: 4, [p2.variants[0].id]: 9,
    });
    expect(current.status).toBe('ready');
    expect(current.summary).toMatchObject({
      matchedLines: 1, shortageLines: 1, surplusLines: 1,
      netDifferenceUnits: 0,
    });

    const applied = await http().post(`${base}/${session.id}/apply`)
      .set(as('seller')).send({ idempotencyKey: 'b58-apply-happy-1' }).expect(200);
    expect(applied.body.data).toMatchObject({
      status: 'applied', replayed: false,
    });
    expect(applied.body.data.movements).toHaveLength(2);
    expect(await stockOf(p1.variants[0].id)).toBe(8);
    expect(await stockOf(p1.variants[1].id)).toBe(4);
    expect(await stockOf(p2.variants[0].id)).toBe(9);
    const movements = await prisma.stockMovement.findMany({
      where: { referenceType: 'stock_count', referenceId: session.id },
      orderBy: { seq: 'asc' },
    });
    expect(movements.map((m) => [m.type, m.quantityDelta, m.stockBefore, m.stockAfter]))
      .toEqual(expect.arrayContaining([
        ['stock_count_adjust', -2, 10, 8],
        ['stock_count_adjust', 2, 7, 9],
      ]));
    const unified = await http()
      .get('/admin/audit?source=stock_count&pageSize=50')
      .set(as('admin')).expect(200);
    expect(JSON.stringify(unified.body)).toContain(session.id);
    expect(JSON.stringify(unified.body)).toContain('applied');
    const list = await http().get(`${base}?status=applied`)
      .set(as('seller')).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].summary.totalLines).toBe(3);
  });

  it('intermediate stock change rejects whole apply, refresh keeps counted and then applies', async () => {
    const p = await createProduct('seller', [10, 6]);
    let session = await createCount([p.id]);
    session = await countLines(session, {
      [p.variants[0].id]: 9, [p.variants[1].id]: 5,
    });
    // حركة وسيطة: تعديل يدوي مدقق بعد اللقطة.
    await http().post(`/seller/inventory/variants/${p.variants[0].id}/adjust`)
      .set(as('seller'))
      .send({ delta: -3, reasonAr: 'بيع نقدي موثق', idempotencyKey: 'b58-mid-adjust-1' })
      .expect(200);
    expect(await stockOf(p.variants[0].id)).toBe(7);

    const detail = await http().get(`${base}/${session.id}`)
      .set(as('seller')).expect(200);
    // اللقطة ثابتة والتعارض ظاهر حياً.
    const conflictLine = detail.body.data.lines
      .find((l: any) => l.variantId === p.variants[0].id);
    expect(conflictLine.systemQuantity).toBe(10);
    expect(conflictLine.conflict).toMatchObject({
      reason: 'stock_changed', currentStock: 7,
    });
    expect(detail.body.data.summary.conflictLines).toBe(1);

    const rejected = await http().post(`${base}/${session.id}/apply`)
      .set(as('seller')).send({ idempotencyKey: 'b58-apply-conflict-1' }).expect(409);
    expect(rejected.body.code).toBe('STOCK_COUNT_CONFLICT');
    expect(rejected.body.conflicts).toHaveLength(1);
    // لا أثر: السطر الثاني لم يتغير ولا حركات جرد.
    expect(await stockOf(p.variants[0].id)).toBe(7);
    expect(await stockOf(p.variants[1].id)).toBe(6);
    expect(await prisma.stockMovement.count({
      where: { referenceType: 'stock_count', referenceId: session.id },
    })).toBe(0);
    const after = await prisma.stockCountSession.findUniqueOrThrow({
      where: { id: session.id },
    });
    expect(after.status).toBe('ready');
    expect(await prisma.stockCountAuditLog.count({
      where: { sessionId: session.id, action: 'apply_conflict' },
    })).toBe(1);

    // إعادة لقطة صريحة: الأساس 7 والمعدود محفوظ 9/5.
    const refreshed = await http()
      .post(`${base}/${session.id}/refresh-snapshot`)
      .set(as('seller')).send({ expectedVersion: after.version }).expect(200);
    expect(refreshed.body.data.status).toBe('ready');
    expect(refreshed.body.data.summary.conflictLines).toBe(0);
    const refreshedLine = refreshed.body.data.lines
      .find((l: any) => l.variantId === p.variants[0].id);
    expect(refreshedLine).toMatchObject({ systemQuantity: 7, countedQuantity: 9 });

    await http().post(`${base}/${session.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-apply-conflict-1' }).expect(200);
    expect(await stockOf(p.variants[0].id)).toBe(9);
    expect(await stockOf(p.variants[1].id)).toBe(5);
  });

  it('create and apply idempotency: replay original, different request 409', async () => {
    const p = await createProduct('seller', [5]);
    const p2 = await createProduct('seller', [3]);
    const first = await createCount([p.id], { idempotencyKey: 'b58-create-key-1' });
    const replay = await http().post(base).set(as('seller')).send({
      scope: 'products', productIds: [p.id], idempotencyKey: 'b58-create-key-1',
    }).expect(201);
    expect(replay.body.data.id).toBe(first.id);
    expect(replay.body.data.replayed).toBe(true);
    expect(await prisma.stockCountSession.count()).toBe(1);
    const clash = await http().post(base).set(as('seller')).send({
      scope: 'products', productIds: [p2.id], idempotencyKey: 'b58-create-key-1',
    }).expect(409);
    expect(clash.body.code).toBe('IDEMPOTENCY_CONFLICT');

    const ready = await countLines(first, { [p.variants[0].id]: 6 });
    expect(ready.status).toBe('ready');
    const applied = await http().post(`${base}/${first.id}/apply`)
      .set(as('seller')).send({ idempotencyKey: 'b58-apply-key-1' }).expect(200);
    const appliedReplay = await http().post(`${base}/${first.id}/apply`)
      .set(as('seller')).send({ idempotencyKey: 'b58-apply-key-1' }).expect(200);
    expect(appliedReplay.body.data.replayed).toBe(true);
    expect(appliedReplay.body.data.movements)
      .toEqual(applied.body.data.movements);
    expect(await stockOf(p.variants[0].id)).toBe(6);
    expect(await prisma.stockMovement.count({
      where: { referenceType: 'stock_count', referenceId: first.id },
    })).toBe(1);
    // بلا مفتاح بعد التطبيق: لا أثر ثانٍ.
    await http().post(`${base}/${first.id}/apply`).set(as('seller'))
      .send({}).expect(409);
    // نفس مفتاح التطبيق لجلسة مختلفة: 409.
    let second = await createCount([p2.id]);
    second = await countLines(second, { [p2.variants[0].id]: 3 });
    const clash2 = await http().post(`${base}/${second.id}/apply`)
      .set(as('seller')).send({ idempotencyKey: 'b58-apply-key-1' }).expect(409);
    expect(clash2.body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await stockOf(p2.variants[0].id)).toBe(3);
  });

  it('concurrent applies have one effect; apply vs cancel resolves to one state', async () => {
    const p = await createProduct('seller', [10]);
    let session = await createCount([p.id]);
    session = await countLines(session, { [p.variants[0].id]: 12 });
    const [a, b] = await Promise.all([
      http().post(`${base}/${session.id}/apply`).set(as('seller'))
        .send({ idempotencyKey: 'b58-apply-race-1' }),
      http().post(`${base}/${session.id}/apply`).set(as('seller'))
        .send({ idempotencyKey: 'b58-apply-race-1' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.replayed, b.body.data.replayed].sort())
      .toEqual([false, true]);
    expect(await stockOf(p.variants[0].id)).toBe(12);
    expect(await prisma.stockMovement.count({
      where: { referenceType: 'stock_count', referenceId: session.id },
    })).toBe(1);

    const p2 = await createProduct('seller', [4]);
    let s2 = await createCount([p2.id]);
    s2 = await countLines(s2, { [p2.variants[0].id]: 1 });
    const [applyRes, cancelRes] = await Promise.all([
      http().post(`${base}/${s2.id}/apply`).set(as('seller'))
        .send({ idempotencyKey: 'b58-apply-race-2' }),
      http().post(`${base}/${s2.id}/cancel`).set(as('seller'))
        .send({ reason: 'إلغاء متزامن' }),
    ]);
    expect([applyRes.status, cancelRes.status].sort()).toEqual([200, 409]);
    const final = await prisma.stockCountSession.findUniqueOrThrow({
      where: { id: s2.id },
    });
    if (final.status === 'applied') {
      expect(await stockOf(p2.variants[0].id)).toBe(1);
      expect(await prisma.stockMovement.count({
        where: { referenceType: 'stock_count', referenceId: s2.id },
      })).toBe(1);
    } else {
      expect(final.status).toBe('cancelled');
      expect(await stockOf(p2.variants[0].id)).toBe(4);
      expect(await prisma.stockMovement.count({
        where: { referenceType: 'stock_count', referenceId: s2.id },
      })).toBe(0);
    }
  });

  it('mid-transaction failure rolls back stock, movements and session state', async () => {
    const p = await createProduct('seller', [10, 6]);
    let session = await createCount([p.id]);
    session = await countLines(session, {
      [p.variants[0].id]: 8, [p.variants[1].id]: 9,
    });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b58_fail_movement() RETURNS trigger AS $$
      BEGIN
        IF NEW.type = 'stock_count_adjust' THEN
          RAISE EXCEPTION 'b58 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b58_fail_movement_trg BEFORE INSERT ON stock_movements
      FOR EACH ROW EXECUTE FUNCTION b58_fail_movement()`);
    try {
      await http().post(`${base}/${session.id}/apply`).set(as('seller'))
        .send({ idempotencyKey: 'b58-apply-fail-1' }).expect(500);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b58_fail_movement_trg ON stock_movements');
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b58_fail_movement()');
    }
    expect(await stockOf(p.variants[0].id)).toBe(10);
    expect(await stockOf(p.variants[1].id)).toBe(6);
    expect(await prisma.stockMovement.count({
      where: { referenceType: 'stock_count', referenceId: session.id },
    })).toBe(0);
    const after = await prisma.stockCountSession.findUniqueOrThrow({
      where: { id: session.id },
    });
    expect(after.status).toBe('ready');
    expect(after.appliedAt).toBeNull();
    expect(await prisma.stockCountAuditLog.count({
      where: { sessionId: session.id, action: 'applied' },
    })).toBe(0);
    // إعادة بنفس المفتاح تنجح مرة واحدة.
    await http().post(`${base}/${session.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-apply-fail-1' }).expect(200);
    expect(await stockOf(p.variants[0].id)).toBe(8);
    expect(await stockOf(p.variants[1].id)).toBe(9);
  });

  it('isolation, roles, strict body and suspended seller', async () => {
    const p = await createProduct('seller', [5]);
    const other = await createProduct('seller2', [5]);
    const session = await createCount([p.id]);
    // بائع آخر: 404 بلا تسريب في كل مسار.
    await http().get(`${base}/${session.id}`).set(as('seller2')).expect(404);
    await http().patch(`${base}/${session.id}/counts`).set(as('seller2'))
      .send({ lines: [{ lineId: session.lines[0].id, countedQuantity: 1 }] })
      .expect(404);
    await http().post(`${base}/${session.id}/apply`).set(as('seller2'))
      .send({}).expect(404);
    await http().post(`${base}/${session.id}/cancel`).set(as('seller2'))
      .send({}).expect(404);
    const otherList = await http().get(base).set(as('seller2')).expect(200);
    expect(otherList.body.data).toHaveLength(0);
    // نطاق فيه منتج بائع آخر: 404.
    await http().post(base).set(as('seller'))
      .send({ scope: 'products', productIds: [other.id] }).expect(404);
    // أدوار خاطئة وبلا جلسة.
    for (const role of ['customer', 'admin', 'driver']) {
      await http().post(base).set(as(role)).send({ scope: 'all' }).expect(403);
      await http().get(base).set(as(role)).expect(403);
    }
    await http().get(base).expect(401);
    await http().post(base).send({ scope: 'all' }).expect(401);
    // جسم صارم.
    await http().post(base).set(as('seller'))
      .send({ scope: 'all', surprise: 1 }).expect(400);
    await http().post(base).set(as('seller'))
      .send({ scope: 'warehouse' }).expect(400);
    await http().post(base).set(as('seller'))
      .send({ scope: 'products', productIds: [] }).expect(400);
    const lineId = session.lines[0].id;
    for (const countedQuantity of [-1, 1.5, 1_000_001, '3']) {
      await http().patch(`${base}/${session.id}/counts`).set(as('seller'))
        .send({ lines: [{ lineId, countedQuantity }] }).expect(400);
    }
    await http().patch(`${base}/${session.id}/counts`).set(as('seller'))
      .send({
        lines: [
          { lineId, countedQuantity: 1 },
          { lineId, countedQuantity: 2 },
        ],
      }).expect(400);
    await http().patch(`${base}/${session.id}/counts`).set(as('seller'))
      .send({ lines: [{ lineId, countedQuantity: 1, extra: true }] })
      .expect(400);
    await http().post(`${base}/${session.id}/apply`).set(as('seller'))
      .send({ force: true }).expect(400);
    // إصدار قديم.
    const stale = await http().patch(`${base}/${session.id}/counts`)
      .set(as('seller'))
      .send({ lines: [{ lineId, countedQuantity: 5 }], expectedVersion: 99 })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    // بائع موقوف: لا إنشاء ولا تطبيق.
    const ready = await countLines(session, { [p.variants[0].id]: 4 });
    expect(ready.status).toBe('ready');
    await prisma.seller.update({
      where: { id: 'seller-alnoor-demo' }, data: { status: 'suspended' },
    });
    const suspendedCreate = await http().post(base).set(as('seller'))
      .send({ scope: 'products', productIds: [p.id] }).expect(403);
    expect(suspendedCreate.body.code).toBe('SELLER_SUSPENDED');
    await http().post(`${base}/${session.id}/apply`).set(as('seller'))
      .send({}).expect(403);
    expect(await stockOf(p.variants[0].id)).toBe(5);
  });

  it('deleted/archived/inactive after snapshot conflict, refresh drops them without reviving', async () => {
    const p1 = await createProduct('seller', [5]);
    const p2 = await createProduct('seller', [6]);
    const p3 = await createProduct('seller', [7]);
    let session = await createCount([p1.id, p2.id, p3.id]);
    session = await countLines(session, {
      [p1.variants[0].id]: 5,
      [p2.variants[0].id]: 8,
      [p3.variants[0].id]: 2,
    });
    const now = new Date();
    await prisma.productVariant.update({
      where: { id: p1.variants[0].id }, data: { deletedAt: now },
    });
    await prisma.product.update({
      where: { id: p2.id },
      data: { archivedAt: now, status: 'draft' },
    });
    await prisma.productVariant.update({
      where: { id: p3.variants[0].id }, data: { isActive: false },
    });
    const rejected = await http().post(`${base}/${session.id}/apply`)
      .set(as('seller')).send({}).expect(409);
    expect(rejected.body.code).toBe('STOCK_COUNT_CONFLICT');
    expect(rejected.body.conflicts.map((c: any) => c.reason).sort())
      .toEqual(['product_archived', 'variant_deleted', 'variant_inactive']);
    expect(await stockOf(p2.variants[0].id)).toBe(6);
    // إعادة لقطة: كل الأسطر سقطت فالنطاق فارغ واللقطة تبقى.
    const empty = await http().post(`${base}/${session.id}/refresh-snapshot`)
      .set(as('seller')).send({}).expect(409);
    expect(empty.body.code).toBe('STOCK_COUNT_EMPTY_SCOPE');
    // إعادة تفعيل متغير واحد ثم إعادة لقطة تبقيه وحده بمعدوده.
    await prisma.productVariant.update({
      where: { id: p3.variants[0].id }, data: { isActive: true },
    });
    const refreshed = await http().post(`${base}/${session.id}/refresh-snapshot`)
      .set(as('seller')).send({}).expect(200);
    expect(refreshed.body.data.lines).toHaveLength(1);
    expect(refreshed.body.data.lines[0]).toMatchObject({
      variantId: p3.variants[0].id, systemQuantity: 7, countedQuantity: 2,
    });
    await http().post(`${base}/${session.id}/apply`).set(as('seller'))
      .send({}).expect(200);
    expect(await stockOf(p3.variants[0].id)).toBe(2);
    // المحذوف/المؤرشف لم يُحييا ولم يتغير مخزونهما.
    const v1 = await prisma.productVariant.findUniqueOrThrow({
      where: { id: p1.variants[0].id },
    });
    expect(v1.deletedAt).not.toBeNull();
    expect(v1.stock).toBe(5);
    const prod2 = await prisma.product.findUniqueOrThrow({ where: { id: p2.id } });
    expect(prod2.archivedAt).not.toBeNull();
    expect(await stockOf(p2.variants[0].id)).toBe(6);
  });

  it('favorite back-in-stock 0 to positive once, low/out alerts without duplicates', async () => {
    const p = await createProduct('seller', [1], { threshold: 2 });
    // النشر يشترط مخزوناً؛ النفاد بعد النشر بتعديل مدقق.
    await http().post(`/seller/inventory/variants/${p.variants[0].id}/adjust`)
      .set(as('seller'))
      .send({ setTo: 0, reasonAr: 'نفاد موثق قبل الجرد', idempotencyKey: 'b58-fav-zero-1' })
      .expect(200);
    await http().post('/customer/favorites').set(as('customer2'))
      .send({ productId: p.id }).expect(201);
    let session = await createCount([p.id]);
    session = await countLines(session, { [p.variants[0].id]: 1 });
    await http().post(`${base}/${session.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-fav-apply-1' }).expect(200);
    expect(await stockOf(p.variants[0].id)).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: p.id, eventType: 'favorite_back_in_stock' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: p.variants[0].id, eventType: 'stock_back' },
    })).toBeGreaterThan(0);
    const lowCount = await prisma.outboxEvent.count({
      where: { aggregateId: p.variants[0].id, eventType: 'stock_back' },
    });
    // إعادة تطبيق بنفس المفتاح: لا تنبيه ثانٍ.
    await http().post(`${base}/${session.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-fav-apply-1' }).expect(200);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: p.id, eventType: 'favorite_back_in_stock' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: p.variants[0].id, eventType: 'stock_back' },
    })).toBe(lowCount);
    // جرد ثانٍ إلى صفر: نفاد مرة واحدة.
    let s2 = await createCount([p.id]);
    s2 = await countLines(s2, { [p.variants[0].id]: 0 });
    await http().post(`${base}/${s2.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-fav-apply-2' }).expect(200);
    const outCount = await prisma.outboxEvent.count({
      where: { aggregateId: p.variants[0].id, eventType: 'stock_out' },
    });
    expect(outCount).toBeGreaterThan(0);
    await http().post(`${base}/${s2.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-fav-apply-2' }).expect(200);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: p.variants[0].id, eventType: 'stock_out' },
    })).toBe(outCount);
    // انخفاض: منتج آخر من 5 إلى حد 2 بتنبيه stock_low مرة واحدة.
    const low = await createProduct('seller', [5], { threshold: 2 });
    let s3 = await createCount([low.id]);
    s3 = await countLines(s3, { [low.variants[0].id]: 2 });
    await http().post(`${base}/${s3.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-low-apply-1' }).expect(200);
    const lowAlerts = await prisma.outboxEvent.count({
      where: { aggregateId: low.variants[0].id, eventType: 'stock_low' },
    });
    expect(lowAlerts).toBeGreaterThan(0);
    await http().post(`${base}/${s3.id}/apply`).set(as('seller'))
      .send({ idempotencyKey: 'b58-low-apply-1' }).expect(200);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: low.variants[0].id, eventType: 'stock_low' },
    })).toBe(lowAlerts);
  });

  it('open-session limit, cancel with reason frees slot, cancelled is terminal', async () => {
    const p = await createProduct('seller', [5]);
    const sessions: any[] = [];
    for (let i = 0; i < 5; i++) sessions.push(await createCount([p.id]));
    const limited = await http().post(base).set(as('seller'))
      .send({ scope: 'products', productIds: [p.id] }).expect(409);
    expect(limited.body.code).toBe('STOCK_COUNT_OPEN_LIMIT');
    const cancelled = await http().post(`${base}/${sessions[0].id}/cancel`)
      .set(as('seller')).send({ reason: 'تأجل الجرد' }).expect(200);
    expect(cancelled.body.data).toMatchObject({
      status: 'cancelled', cancelReason: 'تأجل الجرد',
    });
    await createCount([p.id]);
    // الملغاة نهائية.
    await http().post(`${base}/${sessions[0].id}/cancel`).set(as('seller'))
      .send({}).expect(409);
    await http().post(`${base}/${sessions[0].id}/apply`).set(as('seller'))
      .send({}).expect(409);
    await http().patch(`${base}/${sessions[0].id}/counts`).set(as('seller'))
      .send({
        lines: [{ lineId: sessions[0].lines[0].id, countedQuantity: 5 }],
      }).expect(409);
    expect(await prisma.stockCountAuditLog.count({
      where: { sessionId: sessions[0].id, action: 'cancelled' },
    })).toBe(1);
  });

  it('scope all snapshots only eligible variants of the seller', async () => {
    const p = await createProduct('seller', [3, 2]);
    const archived = await createProduct('seller', [9]);
    await http().post(`/seller/products/${archived.id}/archive`)
      .set(as('seller')).send({ reasonAr: 'أرشفة اختبار جرد' }).expect(200);
    const eligible = await prisma.productVariant.count({
      where: {
        sellerId: 'seller-alnoor-demo', isActive: true, deletedAt: null,
        product: { deletedAt: null, archivedAt: null },
      },
    });
    const res = await http().post(base).set(as('seller'))
      .send({ scope: 'all' }).expect(201);
    expect(res.body.data.scope).toBe('all');
    expect(res.body.data.summary.totalLines).toBe(eligible);
    const variantIds = res.body.data.lines.map((l: any) => l.variantId);
    expect(variantIds).toContain(p.variants[0].id);
    expect(variantIds).not.toContain(archived.variants[0].id);
  });
});
