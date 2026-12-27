import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/** الدفعة 152: نسخ تصنيف مسودة — PostgreSQL معزول. */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', driver: '770000005',
};
describe('Category duplicate draft (batch 152)', () => {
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
    await http().post('/admin/staff/invite').set(as('admin'))
      .send({ phone: '770000106', staffRole: 'readonly', nameAr: 'موظف تقارير' })
      .expect(200);
    tokens.readonly = await login('770000106');
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const duplicate = (id: string, body: object, role = 'admin') =>
    http().post(`/admin/catalog/categories/${id}/duplicate`)
      .set(as(role)).send(body);
  const audits = () => prisma.catalogTaxonomyAuditLog.count({
    where: { action: 'duplicated', entityType: 'category' },
  });
  async function sourceCategory(): Promise<string> {
    const created = await http().post('/admin/catalog/categories')
      .set(as('admin')).send({
        nameAr: 'تصنيف سري مصدر', nameEn: 'Secret Source',
        slug: 'b152-source', status: 'published',
        descriptionAr: 'وصف لا يظهر في التدقيق',
        seoTitleAr: 'عنوان SEO سري', reason: 'إنشاء مصدر اختبار',
      }).expect(201);
    return created.body.data.id as string;
  }

  it('duplicates draft with same description, clean audit, resend 409, then explicit publish', async () => {
    const id = await sourceCategory();
    const body = {
      slug: 'b152-copy', nameAr: 'تصنيف منسوخ جديد',
      nameEn: 'Copied Category', reason: 'تجهيز تصنيف قريب',
    };
    const res = await duplicate(id, body).expect(201);
    const category = res.body.data.category;
    expect(res.body.data.sourceId).toBe(id);
    expect(category).toMatchObject({
      slug: 'b152-copy', nameAr: 'تصنيف منسوخ جديد',
      descriptionAr: 'وصف لا يظهر في التدقيق',
      status: 'draft', sellerSelectable: false,
    });
    expect(await prisma.product.count({
      where: { categoryId: category.id },
    })).toBe(0);
    expect(await prisma.category.count({
      where: { parentId: category.id },
    })).toBe(0);
    expect(await audits()).toBe(1);
    const audit = await prisma.catalogTaxonomyAuditLog.findFirstOrThrow({
      where: { action: 'duplicated' },
    });
    expect(JSON.stringify(audit)).not.toContain('تصنيف منسوخ جديد');
    expect(JSON.stringify(audit)).not.toContain('وصف لا يظهر');
    await duplicate(id, body).expect(409);
    expect(await prisma.category.count({ where: { slug: 'b152-copy' } })).toBe(1);
    expect(await audits()).toBe(1);
    await http().patch(`/admin/catalog/categories/${category.id}`)
      .set(as('admin')).send({
        status: 'published', sellerSelectable: true,
        version: category.version, reason: 'نشر بعد مراجعة',
      }).expect(200);
  });

  it('roles, strict body, slug, name and reason rules', async () => {
    const id = await sourceCategory();
    const body = {
      slug: 'b152-other', nameAr: 'تصنيف آخر جديد',
      nameEn: 'Other Category', reason: 'سبب موثق',
    };
    await duplicate('nope', body).expect(404);
    for (const role of ['customer', 'seller', 'driver', 'readonly']) {
      await duplicate(id, body, role).expect(403);
    }
    await http().post(`/admin/catalog/categories/${id}/duplicate`)
      .send(body).expect(401);
    await duplicate(id, { nameAr: 'x جديد', nameEn: 'X', reason: 'سبب موثق' }).expect(400);
    await duplicate(id, { slug: 'b152-other', nameEn: 'X', reason: 'سبب موثق' }).expect(400);
    await duplicate(id, { slug: 'Bad Slug', nameAr: 'جديد', nameEn: 'X', reason: 'سبب موثق' }).expect(400);
    await duplicate(id, { ...body, slug: 'b152-source' }).expect(409);
    await duplicate(id, { ...body, nameAr: 'تصنيف سري مصدر' }).expect(409);
    await duplicate(id, { ...body, hacker: true }).expect(400);
    expect(await audits()).toBe(0);
  });

  it('concurrent duplicates create one copy and one audit', async () => {
    const id = await sourceCategory();
    const body = {
      slug: 'b152-race', nameAr: 'تصنيف سباق جديد',
      nameEn: 'Race Category', reason: 'سبب موثق',
    };
    const [a, b] = await Promise.all([duplicate(id, body), duplicate(id, body)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await prisma.category.count({ where: { slug: 'b152-race' } })).toBe(1);
    expect(await audits()).toBe(1);
  });

  it('mid-transaction failure rolls back copy and audit, then succeeds', async () => {
    const id = await sourceCategory();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b152_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b152 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b152_fail_trigger
      BEFORE INSERT ON catalog_taxonomy_audit_log
      FOR EACH ROW WHEN (NEW.action = 'duplicated')
      EXECUTE FUNCTION b152_fail()`);
    const body = {
      slug: 'b152-office', nameAr: 'تصنيف مكتب جديد',
      nameEn: 'Office Category', reason: 'سبب موثق',
    };
    await duplicate(id, body).expect(500);
    expect(await prisma.category.count({ where: { slug: 'b152-office' } })).toBe(0);
    expect(await audits()).toBe(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b152_fail_trigger ON catalog_taxonomy_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b152_fail()');
    await duplicate(id, body).expect(201);
    expect(await audits()).toBe(1);
  });
});
