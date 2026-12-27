import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 122: نشر البائع كل مسوداته القابلة
 * للنشر — تخطي معلن وإشعار أول نشر وعزل
 * وأدوار وجسم صارم وعدم تكرار وتزامن وحقن
 * فشل rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', driver: '770000005',
};
describe('Seller publish all drafts (batch 122)', () => {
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
    // عزل عدّادات البائع عن منتجات البذرة التجريبية.
    const seller = await userOf('seller');
    await prisma.product.updateMany({
      where: { sellerId: seller.sellerId! },
      data: { deletedAt: new Date() },
    });
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  let seq = 0;
  async function createProduct(status = 'draft', stock = 5) {
    seq++;
    const sku = `B122-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج نشر ${seq}`,
        nameEn: `Publish Product ${seq}`,
        descriptionAr: 'وصف تجريبي موسوم',
        priceYer: 10000, status, lowStockThreshold: 1,
        variants: [{
          sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
          priceDeltaYer: 0, stock, attributes: {},
        }],
        tags: [], images: [],
      }).expect(201);
    return res.body.data;
  }
  const userOf = (role: string) => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  const publishAll = (body: object = { reason: 'إطلاق كتالوج تجريبي' },
    role = 'seller') =>
    http().post('/seller/products/publish-all')
      .set(as(role)).send(body);
  const audits = async () => {
    const seller = await userOf('seller');
    return prisma.productAuditLog.count({
      where: {
        sellerId: seller.sellerId!, action: 'published',
        reasonAr: 'إطلاق كتالوج تجريبي',
      },
    });
  };
  const statusOf = async (id: string) =>
    (await prisma.product.findUniqueOrThrow({ where: { id } })).status;

  it('publishes publishable, skips with reasons, first-publish notifies once', async () => {
    const draft = await createProduct('draft');
    const noStock = await createProduct('draft');
    await prisma.productVariant.updateMany({
      where: { productId: noStock.id }, data: { stock: 0 },
    });
    const already = await createProduct('published');
    const archived = await createProduct('draft');
    await prisma.product.update({
      where: { id: archived.id }, data: { archivedAt: new Date() },
    });
    const adminSuspended = await createProduct('draft');
    await prisma.product.update({
      where: { id: adminSuspended.id },
      data: { status: 'suspended', suspendedBy: 'admin' },
    });
    const sellerSuspended = await createProduct('draft');
    await prisma.product.update({
      where: { id: sellerSuspended.id },
      data: { status: 'suspended', suspendedBy: 'seller' },
    });
    const seller = await userOf('seller');
    const customer = await userOf('customer');
    const store = await prisma.seller.findUniqueOrThrow({
      where: { id: seller.sellerId! },
    });
    await prisma.customerStoreFollow.create({
      data: {
        customerId: customer.id, sellerId: seller.sellerId!,
        sellerNameAr: store.nameAr,
      },
    });

    const res = await publishAll().expect(200);
    expect(res.body.data).toMatchObject({
      totalCount: 6, publishedCount: 2,
      alreadyPublishedCount: 1, skippedCount: 3,
      unpublishedCountAfter: 3, alreadyApplied: false,
    });
    const outcomeOf = (id: string) =>
      res.body.data.items.find((i: any) => i.productId === id).outcome;
    expect(outcomeOf(draft.id)).toBe('published');
    expect(outcomeOf(sellerSuspended.id)).toBe('published');
    expect(outcomeOf(already.id)).toBe('already_published');
    expect(outcomeOf(noStock.id)).toBe('skipped_not_publishable');
    expect(outcomeOf(archived.id)).toBe('skipped_archived');
    expect(outcomeOf(adminSuspended.id))
      .toBe('skipped_admin_suspended');
    expect(await statusOf(draft.id)).toBe('published');
    expect(await statusOf(noStock.id)).toBe('draft');
    expect(await statusOf(adminSuspended.id)).toBe('suspended');
    expect(await audits()).toBe(2);
    // إشعار أول نشر للمتابع مرة واحدة لكل منتج جديد.
    expect(await prisma.outboxEvent.count({
      where: {
        eventType: 'store_new_product',
        recipientUserId: customer.id,
        aggregateId: { in: [draft.id, sellerSuspended.id] },
      },
    })).toBe(2);

    const again = await publishAll().expect(200);
    expect(again.body.data).toMatchObject({
      publishedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
    expect(await prisma.outboxEvent.count({
      where: {
        eventType: 'store_new_product',
        recipientUserId: customer.id,
        aggregateId: { in: [draft.id, sellerSuspended.id] },
      },
    })).toBe(2);
  });

  it('isolation, roles, strict body and reason required', async () => {
    const draft = await createProduct('draft');
    for (const role of ['customer', 'admin', 'driver']) {
      await publishAll({ reason: 'سبب صالح' }, role).expect(403);
    }
    await http().post('/seller/products/publish-all')
      .send({ reason: 'سبب صالح' }).expect(401);
    await publishAll({}).expect(400);
    await publishAll({ reason: 'ab' }).expect(400);
    await publishAll({ reason: 'سبب صالح', hacker: true }).expect(400);
    expect(await statusOf(draft.id)).toBe('draft');
    expect(await audits()).toBe(0);
  });

  it('concurrent publish-all applies once; failure rolls back', async () => {
    const p1 = await createProduct('draft');
    const p2 = await createProduct('draft');
    const [a, b] = await Promise.all([publishAll(), publishAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.publishedCount, b.body.data.publishedCount]
        .sort(),
    ).toEqual([0, 2]);
    expect(await audits()).toBe(2);

    const p3 = await createProduct('draft');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b122_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b122 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b122_fail_trigger
      BEFORE INSERT ON product_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'published')
      EXECUTE FUNCTION b122_fail()`);
    await publishAll().expect(500);
    expect(await statusOf(p3.id)).toBe('draft');
    expect(await audits()).toBe(2);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b122_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b122_fail()');
    const res = await publishAll().expect(200);
    expect(res.body.data.publishedCount).toBe(1);
    expect(await statusOf(p3.id)).toBe('published');
    expect(await statusOf(p1.id)).toBe('published');
    expect(await statusOf(p2.id)).toBe('published');
    expect(await audits()).toBe(3);
  });
});
