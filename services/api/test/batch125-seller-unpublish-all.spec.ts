import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 125: إخفاء البائع كل منتجاته المنشورة —
 * منشور وحده وتخطي معلن وعزل وأدوار وجسم صارم
 * وعدم تكرار وتزامن وحقن فشل rollback —
 * PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004', driver: '770000005',
};
describe('Seller unpublish all (batch 125)', () => {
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
    const seller = await userOf('seller');
    await prisma.product.updateMany({
      where: { sellerId: seller.sellerId! },
      data: { deletedAt: new Date() },
    });
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  let seq = 0;
  async function createProduct(status = 'published', stock = 5) {
    seq++;
    const sku = `B125-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as('seller'))
      .send({
        sku, categoryId: 'cat-food', nameAr: `منتج إخفاء ${seq}`,
        nameEn: `Hide Product ${seq}`,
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
  const unpublishAll = (
    body: object = { reason: 'إيقاف كتالوج تجريبي' }, role = 'seller',
  ) => http().post('/seller/products/unpublish-all')
    .set(as(role)).send(body);
  const audits = async () => {
    const seller = await userOf('seller');
    return prisma.productAuditLog.count({
      where: {
        sellerId: seller.sellerId!, action: 'unpublished',
        reasonAr: 'إيقاف كتالوج تجريبي',
      },
    });
  };
  const productOf = (id: string) =>
    prisma.product.findUniqueOrThrow({ where: { id } });

  it('hides published only, skips with reasons, resend safe', async () => {
    const pub1 = await createProduct('published');
    const pub2 = await createProduct('published');
    const draft = await createProduct('draft');
    const archived = await createProduct('published');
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
    const stockBefore = await prisma.productVariant.findFirstOrThrow({
      where: { productId: pub1.id },
    });

    const res = await unpublishAll().expect(200);
    expect(res.body.data).toMatchObject({
      totalCount: 6, unpublishedCount: 2,
      alreadyUnpublishedCount: 2, skippedCount: 2,
      publishedCountAfter: 1, alreadyApplied: false,
    });
    const outcomeOf = (id: string) =>
      res.body.data.items.find((i: any) => i.productId === id).outcome;
    expect(outcomeOf(pub1.id)).toBe('unpublished');
    expect(outcomeOf(pub2.id)).toBe('unpublished');
    expect(outcomeOf(draft.id)).toBe('already_unpublished');
    expect(outcomeOf(sellerSuspended.id)).toBe('already_unpublished');
    expect(outcomeOf(archived.id)).toBe('skipped_archived');
    expect(outcomeOf(adminSuspended.id))
      .toBe('skipped_admin_suspended');
    expect((await productOf(pub1.id)).status).toBe('draft');
    expect((await productOf(pub2.id)).status).toBe('draft');
    expect((await productOf(adminSuspended.id)).status).toBe('suspended');
    expect((await productOf(sellerSuspended.id)).status).toBe('suspended');
    expect((await productOf(archived.id)).status).toBe('published');
    const stockAfter = await prisma.productVariant.findFirstOrThrow({
      where: { productId: pub1.id },
    });
    expect(stockAfter.stock).toBe(stockBefore.stock);
    expect(await audits()).toBe(2);

    const again = await unpublishAll().expect(200);
    expect(again.body.data).toMatchObject({
      unpublishedCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(2);
  });

  it('isolation, roles, strict body and reason required', async () => {
    const pub = await createProduct('published');
    for (const role of ['customer', 'admin', 'driver']) {
      await unpublishAll({ reason: 'سبب صالح' }, role).expect(403);
    }
    await http().post('/seller/products/unpublish-all')
      .send({ reason: 'سبب صالح' }).expect(401);
    await unpublishAll({}).expect(400);
    await unpublishAll({ reason: 'ab' }).expect(400);
    await unpublishAll({ reason: 'سبب صالح', hacker: true }).expect(400);
    expect((await productOf(pub.id)).status).toBe('published');
    expect(await audits()).toBe(0);
  });

  it('concurrent unpublish-all applies once; failure rolls back', async () => {
    const p1 = await createProduct('published');
    const p2 = await createProduct('published');
    const [a, b] = await Promise.all([unpublishAll(), unpublishAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(
      [a.body.data.unpublishedCount, b.body.data.unpublishedCount]
        .sort(),
    ).toEqual([0, 2]);
    expect(await audits()).toBe(2);

    const p3 = await createProduct('published');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b125_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b125 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b125_fail_trigger
      BEFORE INSERT ON product_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'unpublished')
      EXECUTE FUNCTION b125_fail()`);
    await unpublishAll().expect(500);
    expect((await productOf(p3.id)).status).toBe('published');
    expect(await audits()).toBe(2);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b125_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b125_fail()');
    const res = await unpublishAll().expect(200);
    expect(res.body.data.unpublishedCount).toBe(1);
    expect((await productOf(p3.id)).status).toBe('draft');
    expect((await productOf(p1.id)).status).toBe('draft');
    expect((await productOf(p2.id)).status).toBe('draft');
    expect(await audits()).toBe(3);
  });
});
