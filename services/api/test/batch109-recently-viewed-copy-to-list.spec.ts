import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 109: نسخ شاهدته مؤخراً كله إلى قائمة
 * محفوظة — أرخص متغير ودمج وعدم تكرار وعزل
 * وأدوار وجسم صارم وتخطي غير متاح/بلا متغير/حد
 * كمية وتزامن وحقن فشل rollback والمشاهدات
 * وإيقاف التسجيل لا يُمسّان — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Recently viewed copy to saved list (batch 109)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  let seq = 0;
  async function createProduct(priceYer = 10000, twoVariants = false) {
    seq++;
    const sku = `B109-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const variants = [{
      sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
      priceDeltaYer: 0, stock: 50, attributes: {},
    }];
    if (twoVariants) {
      variants.push({
        sku: `${sku}-V2`, nameAr: 'عبوة صغيرة', nameEn: 'Small pack',
        priceDeltaYer: -3000, stock: 50, attributes: {},
      });
    }
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج مشاهدة ${seq}`,
        nameEn: `Viewed Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer, status: 'published', lowStockThreshold: 1,
        variants, tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const view = (productId: string, role = 'customer') =>
    http().post('/customer/recently-viewed').set(as(role))
      .send({ productId });
  const copy = (body: object = {}, role = 'customer') =>
    http().post('/customer/recently-viewed/copy-to-saved-list')
      .set(as(role)).send(body);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'recently_viewed_copied_to_list' },
  });
  const userOf = (role = 'customer') => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  const viewedIds = async (role = 'customer') => {
    const user = await userOf(role);
    return (await prisma.customerRecentlyViewed.findMany({
      where: { customerId: user.id },
      orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
      select: { productId: true },
    })).map((r) => r.productId);
  };

  it('copies cheapest variant with merge, viewed untouched, replay safe', async () => {
    const p1 = await createProduct(10000, true);
    const p2 = await createProduct(20000);
    await view(p1.id).expect(200);
    await view(p2.id).expect(200);
    const cheapest = p1.variants.find(
      (v: { priceDeltaYer: number }) => v.priceDeltaYer === -3000);
    const list = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمة هدف' }).expect(201)).body.data;
    await http().post(`/customer/saved-lists/${list.id}/items`)
      .set(as('customer'))
      .send({ productId: p1.id, variantId: cheapest.id, quantity: 4 })
      .expect(201);
    // إيقاف التسجيل لا يمنع النسخ ولا يتغير به.
    await http().patch('/customer/recently-viewed/preference')
      .set(as('customer')).send({ isPaused: true }).expect(200);

    const res = await copy({
      targetListId: list.id, idempotencyKey: 'b109-copy-key-1',
    }).expect(200);
    expect(res.body.data).toMatchObject({
      targetListId: list.id, recentlyViewedCount: 2,
      addedLines: 1, mergedLines: 1, skippedLines: 0,
      alreadyApplied: false,
    });
    expect(res.body.data.items).toEqual([
      expect.objectContaining({
        productId: p2.id, outcome: 'added', quantityAfter: 1,
      }),
      expect.objectContaining({
        productId: p1.id, variantId: cheapest.id,
        outcome: 'merged', quantityAfter: 5,
      }),
    ]);
    const line = await prisma.customerSavedListItem.findFirstOrThrow({
      where: { listId: list.id, productId: p2.id },
    });
    expect(line.unitPriceAtAddYer).toBe(20000);
    expect(await viewedIds()).toEqual([p2.id, p1.id]);
    const pref = await prisma.customerRecentlyViewedPreference
      .findFirstOrThrow({});
    expect(pref.isPaused).toBe(true);
    expect(await audits()).toBe(1);

    const replay = await copy({
      targetListId: list.id, idempotencyKey: 'b109-copy-key-1',
    }).expect(200);
    expect(replay.body.data.alreadyApplied).toBe(true);
    expect(replay.body.data.items).toEqual(res.body.data.items);
    const merged = await prisma.customerSavedListItem.findFirstOrThrow({
      where: { listId: list.id, productId: p1.id },
    });
    expect(merged.quantity).toBe(5);
    expect(await audits()).toBe(1);
    // مفتاح مستخدم لعملية مختلفة يتعارض.
    await http().post('/customer/compare/copy-to-saved-list')
      .set(as('customer'))
      .send({ idempotencyKey: 'b109-copy-key-1' }).expect(409);
  });

  it('default lazy target, skips unavailable/no-variant, empty explicit', async () => {
    const empty = await copy({}, 'customer2').expect(200);
    expect(empty.body.data).toMatchObject({
      recentlyViewedCount: 0, addedLines: 0, isDefault: true,
    });
    const ok = await createProduct(5000);
    const hidden = await createProduct(6000);
    const noVariant = await createProduct(7000);
    await view(ok.id).expect(200);
    const user = await userOf();
    // مشاهدات لمنتج صار غير متاح وآخر بلا متغير نشط (صفوف مباشرة).
    await prisma.product.update({
      where: { id: hidden.id }, data: { status: 'draft' },
    });
    await prisma.productVariant.updateMany({
      where: { productId: noVariant.id }, data: { isActive: false },
    });
    for (const p of [hidden, noVariant]) {
      await prisma.customerRecentlyViewed.create({
        data: {
          customerId: user.id, productId: p.id,
          productNameAr: 'لقطة اسم', productNameEn: 'Snapshot',
          lastViewedAt: new Date(Date.now() + 1000),
        },
      });
    }
    const res = await copy({}).expect(200);
    expect(res.body.data.isDefault).toBe(true);
    expect(res.body.data.addedLines).toBe(1);
    expect(res.body.data.skippedLines).toBe(2);
    const outcomes = Object.fromEntries(res.body.data.items.map(
      (i: { productId: string; outcome: string }) => [i.productId, i.outcome],
    ));
    expect(outcomes[ok.id]).toBe('added');
    expect(outcomes[hidden.id]).toBe('skipped_unavailable');
    expect(outcomes[noVariant.id]).toBe('skipped_no_variant');
    // لا تسريب سعر حالي لغير المتاح في النتيجة.
    expect(JSON.stringify(res.body.data.items)).not.toContain('6000');
    expect((await viewedIds()).length).toBe(3);
  });

  it('isolation, roles, strict body and quantity limit skip', async () => {
    const p = await createProduct(8000);
    await view(p.id).expect(200);
    const mine = (await http().post('/customer/saved-lists')
      .set(as('customer')).send({ name: 'قائمتي' }).expect(201)).body.data;
    const theirs = (await http().post('/customer/saved-lists')
      .set(as('customer2')).send({ name: 'قائمة غيري' }).expect(201)).body.data;
    await copy({ targetListId: theirs.id }).expect(404);
    for (const role of ['seller', 'admin', 'driver']) {
      await copy({ targetListId: mine.id }, role).expect(403);
    }
    await http().post('/customer/recently-viewed/copy-to-saved-list')
      .send({}).expect(401);
    await copy({ targetListId: mine.id, hacker: true }).expect(400);
    await copy({ targetListId: 42 }).expect(400);
    // حد كمية السطر: موجود 99 فيُتخطى صراحة بلا كمية ثانية.
    const variant = p.variants[0];
    const user = await userOf();
    await prisma.customerSavedListItem.create({
      data: {
        listId: mine.id, customerId: user.id,
        productId: p.id, variantId: variant.id,
        quantity: 99, unitPriceAtAddYer: 8000,
      },
    });
    const res = await copy({ targetListId: mine.id }).expect(200);
    expect(res.body.data.items).toEqual([
      expect.objectContaining({
        outcome: 'skipped_quantity_limit', quantityAfter: 99,
      }),
    ]);
    // عزل: نسخ عميل آخر لا يرى مشاهداتي.
    const other = await copy({}, 'customer2').expect(200);
    expect(other.body.data.recentlyViewedCount).toBe(0);
  });

  it('concurrent same key applies once', async () => {
    const p = await createProduct(9000);
    await view(p.id).expect(200);
    const body = { idempotencyKey: 'b109-concurrent-1' };
    const [a, b] = await Promise.all([copy(body), copy(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.alreadyApplied, b.body.data.alreadyApplied]
      .sort()).toEqual([false, true]);
    expect(await audits()).toBe(1);
    const lines = await prisma.customerSavedListItem.findMany({
      where: { productId: p.id },
    });
    expect(lines.length).toBe(1);
    expect(lines[0].quantity).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    const p = await createProduct(9000);
    await view(p.id).expect(200);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b109_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b109 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b109_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW
      WHEN (NEW.action = 'recently_viewed_copied_to_list')
      EXECUTE FUNCTION b109_fail()`);
    await copy({}).expect(500);
    expect(await prisma.customerSavedListItem.count({
      where: { productId: p.id },
    })).toBe(0);
    expect(await audits()).toBe(0);
    expect(await viewedIds()).toEqual([p.id]);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b109_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b109_fail()');
    const res = await copy({}).expect(200);
    expect(res.body.data.addedLines).toBe(1);
    expect(await audits()).toBe(1);
  });
});
