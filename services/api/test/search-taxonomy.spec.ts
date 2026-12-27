import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 38: بحث عربي بمرادفات شفافة وتصحيح إملائي ونتائج صفرية
 * وترتيب معلن وفلاتر تشمل أحفاد التصنيف وفصل تجريبي/حقيقي،
 * وتصنيفات شجرية بإدارة وصلاحيات فرعية وتدقيق ومنع دورات وأرشفة
 * لا تكسر منتجات، واقتراح بائع ضمن المسموح، وصفحة تصنيف SEO
 * للمنشور فقط — كلها ضد PostgreSQL معزول وبيانات تجريبية موسومة.
 */
describe('Advanced search and category taxonomy (batch 38)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let customerToken: string;
  let sellerToken: string;
  let seller2Token: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  async function inviteAndLogin(phone: string, staffRole: string): Promise<string> {
    await http().post('/admin/staff/invite').set(bearer(adminToken))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` }).expect(200);
    return login(phone);
  }
  async function createCategory(body: Record<string, unknown>) {
    const res = await http().post('/admin/catalog/categories')
      .set(bearer(adminToken))
      .send({ reason: 'إنشاء تصنيف اختبار موثق', ...body }).expect(201);
    return res.body.data;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    adminToken = await login('770000004');
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    driverToken = await login('770000005');
  });

  afterAll(async () => { await app.close(); });

  it('Seed: مرادفات تجريبية موسومة وصفر اقتراحات وتصنيفات منشورة بشجرة', async () => {
    expect(await prisma.searchSynonym.count({ where: { isDemo: true } })).toBe(5);
    expect(await prisma.categoryProposal.count()).toBe(0);
    const cats = await http().get('/catalog/categories').expect(200);
    expect(cats.body.data).toHaveLength(6);
    expect(cats.body.data[0]).toMatchObject({
      status: 'published', depth: 0, sellerSelectable: true,
    });
    expect(cats.body.data[0].productCount).toBeGreaterThan(0);
    expect(cats.body.data[0].pathAr).toHaveLength(1);
  });

  it('مرادف شفاف: بحث «بن» يجد قهوة ويعلن المرادف ومعايير الترتيب', async () => {
    const res = await http().get('/catalog/products')
      .query({ q: 'بن', pageSize: 50 }).expect(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data.some(
      (p: { nameAr: string }) => p.nameAr.includes('قهوة'),
    )).toBe(true);
    expect(res.body.meta.search.appliedSynonyms).toEqual([
      { termAr: 'بن', expansionAr: 'قهوة' },
    ]);
    expect(res.body.meta.search.ranking.criteriaAr.join(' '))
      .toContain('لا دفع مقابل ترتيب');
    // إيقاف المرادف من الإدارة يوقف التوسعة فوراً.
    const syns = await http().get('/admin/catalog/synonyms')
      .set(bearer(adminToken)).expect(200);
    const syn = syns.body.data.synonyms.find(
      (x: { termAr: string }) => x.termAr === 'بن');
    await http().patch(`/admin/catalog/synonyms/${syn.id}`)
      .set(bearer(adminToken))
      .send({ isActive: false, version: syn.version, reason: 'إيقاف اختبار' })
      .expect(200);
    const after = await http().get('/catalog/products')
      .query({ q: 'بن', pageSize: 50 }).expect(200);
    expect(after.body.meta.search.appliedSynonyms).toEqual([]);
  });

  it('تصحيح إملائي ونتائج صفرية: «قهوو» يقترح قهوة وتصنيفات بديلة', async () => {
    const res = await http().get('/catalog/products')
      .query({ q: 'قهوو' }).expect(200);
    expect(res.body.data).toHaveLength(0);
    expect(res.body.meta.search.zeroResult.correctedQuery).toBe('قهوه');
    expect(res.body.meta.search.zeroResult.messageAr).toContain('هل تقصد');
    expect(res.body.meta.search.zeroResult.suggestions.length).toBeGreaterThan(0);
    expect(res.body.meta.search.zeroResult.categories.length).toBeGreaterThan(0);
    const suggest = await http().get('/catalog/suggest')
      .query({ q: 'قهوو' }).expect(200);
    expect(suggest.body.data.length).toBeGreaterThan(0);
    expect(suggest.body.data[0].matchedVia).toBe('correction');
  });

  it('اقتراحات أثناء الكتابة بالمرادف موسومة matchedVia', async () => {
    const res = await http().get('/catalog/suggest')
      .query({ q: 'موبايل' }).expect(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data.some(
      (x: { matchedVia?: string }) => x.matchedVia === 'synonym',
    )).toBe(true);
    // بلا بيانات تواصل بائع في الاقتراحات.
    expect(JSON.stringify(res.body)).not.toContain('contactPhone');
  });

  it('شجرة: فلتر أب يشمل الأحفاد وعدّادات تترحل للأسلاف', async () => {
    const child = await createCategory({
      nameAr: 'قهوة مختصة تجريبية', nameEn: 'Specialty Coffee Demo',
      slug: 'specialty-coffee-demo', parentId: 'cat-coffee-honey',
      status: 'published', isDemo: true,
    });
    expect(child.parentId).toBe('cat-coffee-honey');
    // انقل منتج قهوة تجريبياً للابن مباشرة في القاعدة المعزولة.
    await prisma.product.update({
      where: { id: 'prod-yemeni-coffee' }, data: { categoryId: child.id },
    });
    const byParent = await http().get('/catalog/products')
      .query({ categoryId: 'cat-coffee-honey', pageSize: 50 }).expect(200);
    expect(byParent.body.data.some(
      (p: { id: string }) => p.id === 'prod-yemeni-coffee',
    )).toBe(true);
    const bySlug = await http().get('/catalog/products')
      .query({ categoryId: 'yemeni-coffee-honey', pageSize: 50 }).expect(200);
    expect(bySlug.body.meta.total).toBe(byParent.body.meta.total);
    const facet = byParent.body.meta.facets.categories.find(
      (f: { id: string }) => f.id === 'cat-coffee-honey');
    expect(facet.count).toBeGreaterThanOrEqual(byParent.body.meta.total);
    const cats = await http().get('/catalog/categories').expect(200);
    const childPublic = cats.body.data.find(
      (c: { id: string }) => c.id === child.id);
    expect(childPublic.depth).toBe(1);
    expect(childPublic.pathAr).toEqual(['قهوة وعسل يمني', 'قهوة مختصة تجريبية']);
    expect(childPublic.productCount).toBe(1);
  });

  it('صفحة تصنيف SEO للمنشور فقط ومسودة/مؤرشف 404', async () => {
    const page = await http().get('/catalog/categories/yemeni-coffee-honey')
      .expect(200);
    expect(page.body.data.seo.canonicalPath).toBe('/categories/yemeni-coffee-honey');
    expect(page.body.data.seo.titleAr).toContain('قهوة وعسل يمني');
    expect(page.body.data.productCount).toBeGreaterThan(0);
    const draft = await createCategory({
      nameAr: 'مسودة سرية تجريبية', slug: 'secret-draft-demo',
      status: 'draft', isDemo: true,
    });
    await http().get(`/catalog/categories/${draft.slug}`).expect(404);
    const cats = await http().get('/catalog/categories').expect(200);
    expect(cats.body.data.some((c: { id: string }) => c.id === draft.id)).toBe(false);
    await http().get('/catalog/categories/no-such-category').expect(404);
  });

  it('منع دورات ونقل وترتيب وإصدار تفاؤلي وتدقيق موحد', async () => {
    const a = await createCategory({
      nameAr: 'أب تجريبي', slug: 'parent-demo', status: 'published', isDemo: true,
    });
    const b = await createCategory({
      nameAr: 'ابن تجريبي', slug: 'child-demo', parentId: a.id,
      status: 'published', isDemo: true,
    });
    // نقل الأب تحت ابنه = دورة.
    await http().patch(`/admin/catalog/categories/${a.id}`)
      .set(bearer(adminToken))
      .send({ parentId: b.id, version: a.version, reason: 'نقل دورة' })
      .expect(409);
    // إصدار قديم.
    await http().patch(`/admin/catalog/categories/${b.id}`)
      .set(bearer(adminToken))
      .send({ nameAr: 'ابن محدث', version: 99, reason: 'إصدار قديم' })
      .expect(409);
    // حقل مجهول وبلا سبب.
    await http().patch(`/admin/catalog/categories/${b.id}`)
      .set(bearer(adminToken))
      .send({ version: b.version, reason: 'x', hacker: true }).expect(400);
    await http().patch(`/admin/catalog/categories/${b.id}`)
      .set(bearer(adminToken)).send({ version: b.version }).expect(400);
    const reordered = await http().post('/admin/catalog/categories/reorder')
      .set(bearer(adminToken))
      .send({
        items: [
          { id: b.id, sortOrder: 5, version: b.version },
          { id: a.id, sortOrder: 6, version: a.version },
        ],
        reason: 'ترتيب اختبار موثق',
      }).expect(200);
    expect(reordered.body.data.reordered).toBe(2);
    const audit = await http().get('/admin/catalog/audit')
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data.audit.some(
      (x: { action: string }) => x.action === 'reordered')).toBe(true);
    const unified = await http().get('/admin/audit')
      .set(bearer(adminToken))
      .query({ source: 'catalog_taxonomy' }).expect(200);
    expect(JSON.stringify(unified.body)).toContain('catalog_taxonomy');
  });

  it('أرشفة لا تكسر منتجات وحذف مستخدم ممنوع وحذف غير مستخدم ينجح', async () => {
    const adminCats = await http().get('/admin/catalog/categories')
      .set(bearer(adminToken)).expect(200);
    const coffee = adminCats.body.data.categories.find(
      (c: { id: string }) => c.id === 'cat-coffee-honey');
    await http().post('/admin/catalog/categories/cat-coffee-honey/archive')
      .set(bearer(adminToken))
      .send({ version: coffee.version, reason: 'أرشفة ممنوعة' }).expect(409);
    await http().delete('/admin/catalog/categories/cat-coffee-honey')
      .set(bearer(adminToken)).query({ reason: 'حذف ممنوع' }).expect(409);
    const empty = await createCategory({
      nameAr: 'فارغ تجريبي', slug: 'empty-demo', status: 'draft', isDemo: true,
    });
    const archived = await http()
      .post(`/admin/catalog/categories/${empty.id}/archive`)
      .set(bearer(adminToken))
      .send({ version: empty.version, reason: 'أرشفة فارغ' }).expect(200);
    expect(archived.body.data.status).toBe('archived');
    const restored = await http()
      .post(`/admin/catalog/categories/${empty.id}/restore`)
      .set(bearer(adminToken))
      .send({
        version: archived.body.data.version, reason: 'استعادة مسودة',
        status: 'draft',
      }).expect(200);
    expect(restored.body.data.status).toBe('draft');
    await http().delete(`/admin/catalog/categories/${empty.id}`)
      .set(bearer(adminToken)).query({ reason: 'حذف غير مستخدم' }).expect(200);
    expect(await prisma.category.findUnique({ where: { id: empty.id } })).toBeNull();
  });

  it('صلاحيات فرعية: عمليات/مراجعة تكتب ومالية/دعم تقرأ وتقارير بلا وصول', async () => {
    await http().get('/admin/catalog/categories').expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/catalog/categories').set(bearer(token)).expect(403);
      await http().post('/admin/catalog/categories').set(bearer(token))
        .send({ nameAr: 'ممنوع', reason: 'ممنوع' }).expect(403);
    }
    const readonly = await inviteAndLogin('770000131', 'readonly');
    await http().get('/admin/catalog/categories').set(bearer(readonly)).expect(403);
    const finance = await inviteAndLogin('770000132', 'finance');
    await http().get('/admin/catalog/categories').set(bearer(finance)).expect(200);
    await http().post('/admin/catalog/synonyms').set(bearer(finance))
      .send({ termAr: 'اختبار', expansionAr: 'قهوة', reason: 'مالية لا تكتب' })
      .expect(403);
    const support = await inviteAndLogin('770000133', 'support');
    await http().get('/admin/catalog/synonyms').set(bearer(support)).expect(200);
    await http().post('/admin/catalog/categories').set(bearer(support))
      .send({ nameAr: 'دعم لا يكتب', reason: 'دعم لا يكتب' }).expect(403);
    const reviewer = await inviteAndLogin('770000134', 'reviewer');
    await http().post('/admin/catalog/synonyms').set(bearer(reviewer))
      .send({ termAr: 'تمر', expansionAr: 'عسل', reason: 'مراجعة تكتب قاموساً' })
      .expect(201);
    const operations = await inviteAndLogin('770000135', 'operations');
    await http().post('/admin/catalog/categories').set(bearer(operations))
      .send({
        nameAr: 'عمليات تجريبي', slug: 'ops-demo', status: 'draft',
        isDemo: true, reason: 'عمليات تكتب تصنيفاً',
      }).expect(201);
  });

  it('بائع يختار المسموح فقط ويقترح ولا ينشئ وعزل اقتراحاته', async () => {
    const hidden = await createCategory({
      nameAr: 'غير قابل لاختيار بائع', slug: 'not-selectable-demo',
      status: 'published', sellerSelectable: false, isDemo: true,
    });
    // إنشاء منتج بتصنيف غير قابل للاختيار مرفوض خادمياً.
    const productBody = {
      sku: 'DEMO-TAX-001', categoryId: hidden.id,
      nameAr: 'منتج اختبار تصنيف', nameEn: 'Taxonomy Test Product',
      descriptionAr: 'تجريبي', descriptionEn: 'Demo', priceYer: 1000,
      variants: [{
        sku: 'DEMO-TAX-001-A', nameAr: 'افتراضي', nameEn: 'Default',
        priceDeltaYer: 0, stock: 1, attributes: {},
      }],
    };
    await http().post('/seller/products').set(bearer(sellerToken))
      .send(productBody).expect(400);
    // اقتراح بائع ثم اعتماد إدارة ينشئ تصنيفاً موسوماً تجريبي البائع.
    const proposal = await http().post('/seller/category-proposals')
      .set(bearer(sellerToken))
      .send({
        nameAr: 'بهارات يمنية تجريبية', nameEn: 'Yemeni Spices Demo',
        parentId: 'cat-food', reason: 'منتجاتي بهارات ولا تصنيف مناسب',
      }).expect(201);
    expect(proposal.body.data.status).toBe('pending');
    // تكرار معلق بنفس الاسم.
    await http().post('/seller/category-proposals').set(bearer(sellerToken))
      .send({ nameAr: 'بهارات يمنية تجريبية', reason: 'تكرار' }).expect(409);
    // بائع آخر لا يرى اقتراح غيره.
    const other = await http().get('/seller/category-proposals')
      .set(bearer(seller2Token)).expect(200);
    expect(other.body.data.proposals).toHaveLength(0);
    // عميل لا يقترح.
    await http().post('/seller/category-proposals').set(bearer(customerToken))
      .send({ nameAr: 'ممنوع', reason: 'ممنوع' }).expect(403);
    const approved = await http()
      .post(`/admin/catalog/category-proposals/${proposal.body.data.id}/approve`)
      .set(bearer(adminToken))
      .send({ version: proposal.body.data.version, reason: 'اعتماد موثق' })
      .expect(200);
    expect(approved.body.data.status).toBe('approved');
    expect(approved.body.data.category.isDemo).toBe(true);
    expect(approved.body.data.category.parentId).toBe('cat-food');
    // حسم ثانٍ مرفوض.
    await http()
      .post(`/admin/catalog/category-proposals/${proposal.body.data.id}/reject`)
      .set(bearer(adminToken))
      .send({ version: approved.body.data.version, reason: 'حسم ثانٍ' })
      .expect(409);
  });

  it('رفض اقتراح بسبب واقتراح أب غير مسموح مرفوض', async () => {
    const draft = await createCategory({
      nameAr: 'أب مسودة', slug: 'draft-parent-demo', status: 'draft', isDemo: true,
    });
    await http().post('/seller/category-proposals').set(bearer(sellerToken))
      .send({ nameAr: 'ابن مسودة', parentId: draft.id, reason: 'أب غير منشور' })
      .expect(400);
    const proposal = await http().post('/seller/category-proposals')
      .set(bearer(sellerToken))
      .send({ nameAr: 'تصنيف مرفوض تجريبي', reason: 'اختبار رفض' }).expect(201);
    const rejected = await http()
      .post(`/admin/catalog/category-proposals/${proposal.body.data.id}/reject`)
      .set(bearer(adminToken))
      .send({ version: proposal.body.data.version, reason: 'لا يناسب الشجرة' })
      .expect(200);
    expect(rejected.body.data.status).toBe('rejected');
    expect(rejected.body.data.decisionReason).toBe('لا يناسب الشجرة');
  });

  it('فلاتر منطقة وسعر وتوفر وتقييم وفصل تجريبي/حقيقي وعدّ مديريات', async () => {
    const sanaa = await http().get('/catalog/products')
      .query({ governorateCode: 'sanaa-city', pageSize: 50 }).expect(200);
    expect(sanaa.body.data.length).toBeGreaterThan(0);
    expect(sanaa.body.meta.facets.districts.length).toBeGreaterThan(0);
    const district = await http().get('/catalog/products')
      .query({
        governorateCode: 'sanaa-city', districtCode: 'al-thawrah', pageSize: 50,
      }).expect(200);
    expect(district.body.data.length).toBeGreaterThan(0);
    expect(district.body.data.every(
      (p: { sellerId: string }) => p.sellerId === 'seller-alnoor-demo',
    )).toBe(true);
    const priced = await http().get('/catalog/products')
      .query({ minPriceYer: 100000, inStockOnly: 'true' }).expect(200);
    expect(priced.body.data).toHaveLength(0);
    const rated = await http().get('/catalog/products')
      .query({ minRating: 4 }).expect(200);
    expect(rated.body.data.every(
      (p: { ratingAverage: number | null }) => (p.ratingAverage ?? 0) >= 4,
    )).toBe(true);
    const demoOnly = await http().get('/catalog/products')
      .query({ dataScope: 'demo', pageSize: 50 }).expect(200);
    expect(demoOnly.body.data.every(
      (p: { isDemo: boolean }) => p.isDemo)).toBe(true);
    const realOnly = await http().get('/catalog/products')
      .query({ dataScope: 'real', pageSize: 50 }).expect(200);
    expect(realOnly.body.data).toHaveLength(0);
    expect(realOnly.body.meta.search.dataScope).toBe('real');
    await http().get('/catalog/products')
      .query({ dataScope: 'everything' }).expect(400);
  });

  it('مرادف مكرر/فاسد وحذف بلا سبب وإصدار قديم', async () => {
    await http().post('/admin/catalog/synonyms').set(bearer(adminToken))
      .send({ termAr: 'بن', expansionAr: 'قهوة', reason: 'مكرر' }).expect(409);
    await http().post('/admin/catalog/synonyms').set(bearer(adminToken))
      .send({ termAr: 'قهوة', expansionAr: 'قهوه', reason: 'نفسه مطبّعاً' })
      .expect(400);
    const created = await http().post('/admin/catalog/synonyms')
      .set(bearer(adminToken))
      .send({ termAr: 'شاي', expansionAr: 'قهوة', reason: 'مرادف اختبار' })
      .expect(201);
    await http().delete(`/admin/catalog/synonyms/${created.body.data.id}`)
      .set(bearer(adminToken)).expect(400);
    await http().patch(`/admin/catalog/synonyms/${created.body.data.id}`)
      .set(bearer(adminToken))
      .send({ isActive: false, version: 99, reason: 'قديم' }).expect(409);
    await http().delete(`/admin/catalog/synonyms/${created.body.data.id}`)
      .set(bearer(adminToken)).query({ reason: 'حذف موثق' }).expect(200);
  });

  it('منتج تصنيف مسودة لا يظهر عاماً ولو كان منشوراً', async () => {
    const draft = await createCategory({
      nameAr: 'تصنيف مسودة بمنتج', slug: 'draft-with-product-demo',
      status: 'draft', isDemo: true,
    });
    await prisma.product.update({
      where: { id: 'prod-yemeni-coffee' }, data: { categoryId: draft.id },
    });
    const search = await http().get('/catalog/products')
      .query({ q: 'قهوة يمنية', pageSize: 50 }).expect(200);
    expect(search.body.data.some(
      (p: { id: string }) => p.id === 'prod-yemeni-coffee',
    )).toBe(false);
    const suggest = await http().get('/catalog/suggest')
      .query({ q: 'قهوة يمنية' }).expect(200);
    expect(suggest.body.data.some(
      (x: { id: string }) => x.id === 'prod-yemeni-coffee',
    )).toBe(false);
  });
});
