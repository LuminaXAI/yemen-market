import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 110: إلغاء كل روابط مشاركة قوائم العميل
 * — بقاء القوائم والأسطر والعدّادات، نشط ومنتهٍ
 * وملغى أصلاً، معاينة 404 بعدها، عزل وأدوار
 * وجسم صارم وعدم تكرار عند الفراغ وتدقيق
 * بعدّادات بلا خام/بصمة/أسماء وتزامن وحقن فشل
 * rollback — PostgreSQL معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Share links revoke all (batch 110)', () => {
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

  const createList = (name: string, role = 'customer') =>
    http().post('/customer/saved-lists').set(as(role)).send({ name });
  const revokeAll = (role = 'customer', body: unknown = {}) =>
    http().post('/customer/saved-lists/share-links/revoke-all')
      .set(as(role)).send(body as object);
  const audits = () => prisma.customerSavedListOperation.count({
    where: { action: 'share_links_revoked_all' },
  });
  const userOf = (role = 'customer') => prisma.user.findFirstOrThrow({
    where: { phone: { endsWith: PHONES[role as keyof typeof PHONES] } },
  });
  async function seedLink(
    listId: string, role: string,
    opts: { expired?: boolean; revoked?: boolean; previews?: number } = {},
  ) {
    const user = await userOf(role);
    const row = await prisma.customerSavedListShareLink.create({
      data: {
        id: randomUUID(), listId, customerId: user.id,
        tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
        createdAt: new Date(Date.now() - 2 * 86_400_000),
        expiresAt: new Date(
          Date.now() + (opts.expired ? -86_400_000 : 86_400_000)),
        revokedAt: opts.revoked ? new Date() : null,
        previewCount: opts.previews ?? 0,
        lastPreviewedAt: opts.previews ? new Date() : null,
      },
    });
    return row;
  }

  it('revokes active+expired across lists, lists/lines/counters kept', async () => {
    const a = (await createList('قائمة أولى سرية').expect(201)).body.data;
    const b = (await createList('قائمة ثانية').expect(201)).body.data;
    const user = await userOf();
    const variant = await prisma.productVariant.findFirstOrThrow({
      where: { deletedAt: null },
      select: { id: true, productId: true },
    });
    await prisma.customerSavedListItem.create({
      data: {
        listId: a.id, customerId: user.id,
        productId: variant.productId, variantId: variant.id,
        quantity: 2, unitPriceAtAddYer: 1000,
      },
    });
    // رابط نشط حقيقي عبر API لفحص المعاينة قبل/بعد.
    const issued = (await http()
      .post(`/customer/saved-lists/${a.id}/share-links`)
      .set(as('customer')).send({ expiresInDays: 7 }).expect(201)).body.data;
    const rawToken = issued.sharePath.split('/').pop() as string;
    await http().get(`/shared-saved-lists/${rawToken}`).expect(200);
    await seedLink(b.id, 'customer', { previews: 3 });
    await seedLink(b.id, 'customer', { expired: true });
    const already = await seedLink(a.id, 'customer', { revoked: true });

    const res = await revokeAll().expect(200);
    expect(res.body.data).toEqual({
      revokedCount: 3, activeRevokedCount: 2,
      expiredRevokedCount: 1, alreadyRevokedCount: 1,
      affectedListCount: 2, alreadyApplied: false,
    });
    // المعاينة تبطل فوراً بـ404 الموحد.
    await http().get(`/shared-saved-lists/${rawToken}`).expect(404);
    // القوائم والأسطر وصفوف الروابط وعدّاداتها باقية.
    expect(await prisma.customerSavedList.count({
      where: { customerId: user.id },
    })).toBe(2);
    expect(await prisma.customerSavedListItem.count({
      where: { listId: a.id },
    })).toBe(1);
    const links = await prisma.customerSavedListShareLink.findMany({
      where: { customerId: user.id },
    });
    expect(links.length).toBe(4);
    expect(links.every((l) => l.revokedAt !== null)).toBe(true);
    expect(links.reduce((s, l) => s + l.previewCount, 0)).toBe(4);
    const alreadyAfter = links.find((l) => l.id === already.id)!;
    expect(alreadyAfter.revokedAt!.getTime())
      .toBe(already.revokedAt!.getTime());
    expect(await audits()).toBe(1);
    const audit = await prisma.customerSavedListOperation
      .findFirstOrThrow({ where: { action: 'share_links_revoked_all' } });
    expect(audit.listIdSnapshot).toBeNull();
    const auditText = JSON.stringify(audit.result);
    expect(auditText).not.toContain('سرية');
    expect(auditText).not.toContain(rawToken);
    for (const l of links) expect(auditText).not.toContain(l.tokenHash);

    const again = await revokeAll().expect(200);
    expect(again.body.data).toEqual({
      revokedCount: 0, activeRevokedCount: 0,
      expiredRevokedCount: 0, alreadyRevokedCount: 4,
      affectedListCount: 0, alreadyApplied: true,
    });
    expect(await audits()).toBe(1);
  });

  it('empty no-op; isolation, roles and strict body', async () => {
    const empty = await revokeAll('customer2').expect(200);
    expect(empty.body.data).toMatchObject({
      revokedCount: 0, alreadyApplied: true,
    });
    const mine = (await createList('قائمتي').expect(201)).body.data;
    const theirs = (await createList('قائمة غيري', 'customer2')
      .expect(201)).body.data;
    await seedLink(mine.id, 'customer');
    const theirLink = await seedLink(theirs.id, 'customer2');
    await revokeAll().expect(200);
    const theirAfter = await prisma.customerSavedListShareLink
      .findUniqueOrThrow({ where: { id: theirLink.id } });
    expect(theirAfter.revokedAt).toBeNull();
    for (const role of ['seller', 'admin', 'driver']) {
      await revokeAll(role).expect(403);
    }
    await http().post('/customer/saved-lists/share-links/revoke-all')
      .send({}).expect(401);
    await revokeAll('customer2', { hacker: true }).expect(400);
    await revokeAll('customer2', ['x']).expect(400);
    const still = await prisma.customerSavedListShareLink
      .findUniqueOrThrow({ where: { id: theirLink.id } });
    expect(still.revokedAt).toBeNull();
    expect(await audits()).toBe(1);
  });

  it('concurrent revoke-all once; race with create consistent', async () => {
    const a = (await createList('قائمة تزامن').expect(201)).body.data;
    await seedLink(a.id, 'customer');
    await seedLink(a.id, 'customer');
    const [x, y] = await Promise.all([revokeAll(), revokeAll()]);
    expect([x.status, y.status]).toEqual([200, 200]);
    expect([x.body.data.revokedCount, y.body.data.revokedCount]
      .sort()).toEqual([0, 2]);
    expect(await audits()).toBe(1);

    const [created, revoked] = await Promise.all([
      http().post(`/customer/saved-lists/${a.id}/share-links`)
        .set(as('customer')).send({ expiresInDays: 7 }),
      revokeAll(),
    ]);
    expect(created.status).toBe(201);
    expect(revoked.status).toBe(200);
    // إما أُنشئ قبل الإلغاء فأُلغي، أو بعده فبقي نشطاً وحده.
    const active = await prisma.customerSavedListShareLink.count({
      where: { listId: a.id, revokedAt: null },
    });
    expect([0, 1]).toContain(active);
    expect(revoked.body.data.revokedCount).toBe(active === 0 ? 1 : 0);
  });

  it('mid-transaction failure rolls back revoke and audit', async () => {
    const a = (await createList('قائمة فشل').expect(201)).body.data;
    const link = await seedLink(a.id, 'customer');
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b110_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b110 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b110_fail_trigger
      BEFORE INSERT ON customer_saved_list_operations
      FOR EACH ROW
      WHEN (NEW.action = 'share_links_revoked_all')
      EXECUTE FUNCTION b110_fail()`);
    await revokeAll().expect(500);
    const after = await prisma.customerSavedListShareLink
      .findUniqueOrThrow({ where: { id: link.id } });
    expect(after.revokedAt).toBeNull();
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b110_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b110_fail()');
    const res = await revokeAll().expect(200);
    expect(res.body.data.revokedCount).toBe(1);
    expect(await audits()).toBe(1);
  });
});
