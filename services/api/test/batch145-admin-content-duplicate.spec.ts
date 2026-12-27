import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/** الدفعة 145: نسخ محتوى إدارة غير سياسة مسودة — PostgreSQL معزول. */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Admin content duplicate as draft (batch 145)', () => {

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
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const duplicate = (id: string, body: object, role = 'admin') =>
    http().post(`/admin/content/${id}/duplicate`).set(as(role)).send(body);
  const audits = () => prisma.contentAuditLog.count({
    where: { action: 'content_duplicated' },
  });
  async function sourcePage(): Promise<string> {
    const created = await http().post('/admin/content').set(as('admin')).send({
      slug: 'seasonal-page', kind: 'page', audience: 'store',
      placement: 'footer', sortOrder: 7, isDemo: true,
      titleAr: 'صفحة موسمية سرية', titleEn: 'Seasonal page',
      bodyAr: '<p>نص موسمي سري للنسخ</p>', excerptAr: 'ملخص سري',
    }).expect(201);
    const id = created.body.data.id as string;
    const v1 = created.body.data.versions[0];
    await http().post(`/admin/content/${id}/versions/${v1.id}/publish`)
      .set(as('admin')).send({}).expect(200);
    return id;
  }

  it('duplicates non-policy as draft v1, public hidden, audit clean, resend 409', async () => {
    const id = await sourcePage();
    const res = await duplicate(id, {
      newSlug: 'seasonal-page-copy', reason: 'تجديد موسمي',
    }).expect(201);
    const item = res.body.data.item;
    expect(res.body.data.sourceId).toBe(id);
    expect(item).toMatchObject({
      slug: 'seasonal-page-copy', kind: 'page', audience: 'store',
      placement: 'footer', sortOrder: 7, isDemo: true,
      consentType: null, effectiveVersion: null,
    });
    expect(item.versions).toHaveLength(1);
    expect(item.versions[0]).toMatchObject({
      version: 1, status: 'draft', titleAr: 'صفحة موسمية سرية',
      publishAt: null, legalReviewRequired: false,
      legalReviewConfirmedAt: null,
    });
    // المسودة لا تظهر عاماً والمصدر المنشور باقٍ.
    await http().get('/content/seasonal-page-copy').expect(404);
    await http().get('/content/seasonal-page').expect(200);
    expect(await audits()).toBe(1);
    const audit = await prisma.contentAuditLog.findFirstOrThrow({
      where: { action: 'content_duplicated' },
    });
    expect(JSON.stringify(audit)).not.toContain('نص موسمي سري');
    expect(JSON.stringify(audit)).not.toContain('صفحة موسمية سرية');
    await duplicate(id, { newSlug: 'seasonal-page-copy' }).expect(409);
    expect(await prisma.contentItem.count({
      where: { slug: 'seasonal-page-copy' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('policy 409, roles, strict body, slug rules', async () => {
    const id = await sourcePage();
    const terms = await prisma.contentItem.findFirstOrThrow({
      where: { kind: 'policy' },
    });
    await duplicate(terms.id, { newSlug: 'terms-copy' }).expect(409);
    await duplicate('nope', { newSlug: 'x-copy' }).expect(404);
    for (const role of ['customer', 'seller', 'driver']) {
      await duplicate(id, { newSlug: 'role-copy' }, role).expect(403);
    }
    await http().post(`/admin/content/${id}/duplicate`)
      .send({ newSlug: 'anon-copy' }).expect(401);
    await duplicate(id, {}).expect(400);
    await duplicate(id, { newSlug: 'Bad Slug!' }).expect(400);
    await duplicate(id, { newSlug: 'seasonal-page' }).expect(409);
    await duplicate(id, { newSlug: 'ok-copy', hacker: true }).expect(400);
    await duplicate(id, { newSlug: 'ok-copy', reason: 'x' }).expect(400);
    expect(await prisma.contentItem.count({
      where: { slug: { in: ['terms-copy', 'role-copy', 'ok-copy'] } },
    })).toBe(0);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const id = await sourcePage();
    const [a, b] = await Promise.all([
      duplicate(id, { newSlug: 'race-copy' }),
      duplicate(id, { newSlug: 'race-copy' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.contentItem.count({
      where: { slug: 'race-copy' },
    })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit', async () => {
    const id = await sourcePage();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b145_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b145 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b145_fail_trigger
      BEFORE INSERT ON content_audit_logs
      FOR EACH ROW WHEN (NEW.action = 'content_duplicated')
      EXECUTE FUNCTION b145_fail()`);
    await duplicate(id, { newSlug: 'fail-copy' }).expect(500);
    expect(await prisma.contentItem.count({
      where: { slug: 'fail-copy' },
    })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b145_fail_trigger ON content_audit_logs');
    await prisma.$executeRawUnsafe('DROP FUNCTION b145_fail()');
    await duplicate(id, { newSlug: 'fail-copy' }).expect(201);
    expect(await audits()).toBe(1);
  });
});
