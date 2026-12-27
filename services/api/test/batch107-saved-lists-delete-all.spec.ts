import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 107: حذف كل القوائم غير الافتراضية —
 * الافتراضية محمية وأسطر/روابط المحذوفة تزول
 * وعزل وأدوار وجسم صارم وعدم تكرار عند الفراغ
 * وتدقيق بعدّادات بلا أسماء وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Saved lists delete all (batch 107)', () => {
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

  const create = (name: string, role = 'customer') =>
    http().post('/customer/saved-lists').set(as(role)).send({ name });
  const deleteAll = (role = 'customer') =>
    http().delete('/customer/saved-lists').set(as(role));
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'lists_deleted_all' },
  });
  const listNames = async (role = 'customer') => {
    const user = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
    });
    return (await prisma.customerSavedList.findMany({
      where: { customerId: user.id },
      orderBy: { seq: 'asc' }, select: { name: true, isDefault: true },
    }));
  };
  async function seedDefaultWithLine(role = 'customer') {
    const user = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
    });
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { deletedAt: null },
      select: { id: true, productId: true },
    });
    const list = await prisma.customerSavedList.create({
      data: {
        id: randomUUID(), customerId: user.id,
        name: 'الحفظ لاحقاً', isDefault: true,
      },
    });
    await prisma.customerSavedListItem.create({
      data: {
        listId: list.id, customerId: user.id,
        productId: variant.productId, variantId: variant.id,
        quantity: 2, unitPriceAtAddYer: 1000,
      },
    });
    return list;
  }

  it('deletes non-default with lines/links, default kept, repeat no-op', async () => {
    const def = await seedDefaultWithLine();
    const a = (await create('قائمة أولى سرية').expect(201)).body.data;
    await create('قائمة ثانية').expect(201);
    const customer = await prisma.user.findFirstOrThrow({
      where: { phone: { endsWith: PHONES.customer } },
    });
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { deletedAt: null },
      select: { id: true, productId: true },
    });
    await prisma.customerSavedListItem.create({
      data: {
        listId: a.id, customerId: customer.id,
        productId: variant.productId, variantId: variant.id,
        quantity: 1, unitPriceAtAddYer: 1000,
      },
    });
    await prisma.customerSavedListShareLink.create({
      data: {
        id: randomUUID(), listId: a.id, customerId: customer.id,
        tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });

    const res = await deleteAll().expect(200);
    expect(res.body.data).toEqual({
      deletedCount: 2, deletedLineCount: 1,
      deletedShareLinkCount: 1, keptDefault: true,
      alreadyApplied: false,
    });
    expect(await listNames()).toEqual([
      { name: 'الحفظ لاحقاً', isDefault: true },
    ]);
    // سطر الافتراضية باقٍ، وأسطر/روابط المحذوفة زالت.
    expect(await prisma.customerSavedListItem.count({
      where: { listId: def.id },
    })).toBe(1);
    expect(await prisma.customerSavedListItem.count()).toBe(1);
    expect(await prisma.customerSavedListShareLink.count()).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.customerSavedListOperation
      .findFirstOrThrow({ where: { action: 'lists_deleted_all' } });
    expect(audit.listIdSnapshot).toBeNull();
    expect(JSON.stringify(audit.result)).not.toContain('سرية');

    const again = await deleteAll().expect(200);
    expect(again.body.data).toEqual({
      deletedCount: 0, deletedLineCount: 0,
      deletedShareLinkCount: 0, keptDefault: true,
      alreadyApplied: true,
    });
    expect(await audits()).toBe(1);
  });

  it('empty no-op; isolation, roles and strict body', async () => {
    const empty = await deleteAll('customer2').expect(200);
    expect(empty.body.data).toEqual({
      deletedCount: 0, deletedLineCount: 0,
      deletedShareLinkCount: 0, keptDefault: false,
      alreadyApplied: true,
    });
    await create('قائمتي').expect(201);
    await create('قائمة غيري', 'customer2').expect(201);
    await deleteAll().expect(200);
    expect((await listNames('customer2')).map((l) => l.name))
      .toEqual(['قائمة غيري']);
    for (const role of ['seller', 'admin', 'driver']) {
      await deleteAll(role).expect(403);
    }
    await http().delete('/customer/saved-lists').expect(401);
    await http().delete('/customer/saved-lists').set(as('customer2'))
      .send({ hacker: true }).expect(400);
    await http().delete('/customer/saved-lists').set(as('customer2'))
      .send(['x']).expect(400);
    expect((await listNames('customer2')).length).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('concurrent delete-all once; race with create consistent', async () => {
    await create('قائمة تزامن').expect(201);
    await create('قائمة تزامن ثانية').expect(201);
    const [a, b] = await Promise.all([deleteAll(), deleteAll()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.data.deletedCount, b.body.data.deletedCount]
      .sort()).toEqual([0, 2]);
    expect(await audits()).toBe(1);
    expect(await listNames()).toEqual([]);

    const [c, d] = await Promise.all([
      create('قائمة سباق'), deleteAll(),
    ]);
    expect(c.status).toBe(201);
    expect(d.status).toBe(200);
    const remaining = (await listNames()).map((l) => l.name);
    expect(remaining.length === 0
      || (remaining.length === 1 && remaining[0] === 'قائمة سباق'))
      .toBe(true);
  });

  it('mid-transaction failure rolls back delete and audit', async () => {
    await create('قائمة فشل').expect(201);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b107_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b107 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b107_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW
      WHEN (NEW.action = 'lists_deleted_all')
      EXECUTE FUNCTION b107_fail()`);
    await deleteAll().expect(500);
    expect((await listNames()).map((l) => l.name)).toEqual(['قائمة فشل']);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b107_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b107_fail()');
    const res = await deleteAll().expect(200);
    expect(res.body.data.deletedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
