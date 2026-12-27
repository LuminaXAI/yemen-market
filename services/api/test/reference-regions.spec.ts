import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Client } from 'pg';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 25: بيانات مناطق مرجعية ضد PostgreSQL حقيقي معزول —
 * إدارة محافظات/مديريات/أحياء بمصدر موثق وعينة موسومة، تعطيل
 * ودمج ونقل وحذف ممنوع عند الاستخدام، استيراد CSV معاينة وكل-أو-
 * لا-شيء وعدم تكرار وتصدير آمن، بحث عربي مطبّع واختيار متسلسل
 * في عناوين وبائعين ورسوم، لقطات طلب لا تتغير، صلاحيات فرعية،
 * تزامن دمج وحقن فشل منتصف معاملة. لا بيانات جغرافية مخترعة:
 * أسماء الاختبار موسومة عيّنة/اختبار صراحة.
 */
describe('Reference regions (batch 25)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let customerToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const R = 'سبب اختبار موثق للدفعة 25';

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken;
  }

  async function createDistrict(code: string, extra: Record<string, unknown> = {}) {
    const res = await http().post('/admin/regions/districts')
      .set(bearer(adminToken))
      .send({
        governorateCode: 'sanaa-city', code,
        nameAr: `مديرية اختبار ${code}`, nameEn: `Test District ${code}`,
        isSample: true, reason: R, ...extra,
      }).expect(201);
    return res.body.data;
  }

  async function createNeighborhood(
    districtCode: string, code: string, extra: Record<string, unknown> = {},
  ) {
    const res = await http().post('/admin/regions/neighborhoods')
      .set(bearer(adminToken))
      .send({
        governorateCode: 'sanaa-city', districtCode, code,
        nameAr: `حي اختبار ${code}`, nameEn: `Test Neighborhood ${code}`,
        isSample: true, reason: R, ...extra,
      }).expect(201);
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
  });

  afterAll(async () => { await app.close(); });

  it('overview separates sample from official and requires source for non-sample', async () => {
    const res = await http().get('/admin/regions')
      .set(bearer(adminToken)).expect(200);
    expect(res.body.data.summary).toMatchObject({
      governorates: 22, districts: 26, sampleDistricts: 26,
      officialDistricts: 0, neighborhoods: 0,
    });
    // غير عيّنة بلا مصدر موثق مرفوضة.
    await http().post('/admin/regions/districts').set(bearer(adminToken))
      .send({
        governorateCode: 'sanaa-city', code: 'official-x',
        nameAr: 'مديرية رسمية اختبار', nameEn: 'Official Test',
        isSample: false, reason: R,
      }).expect(400);
    const ok = await createDistrict('official-x', {
      isSample: false, sourceName: 'مصدر اختبار موثق',
      sourceRef: 'test-doc-25',
    });
    expect(ok.isSample).toBe(false);
    expect(ok.sourceRef).toBe('test-doc-25');
    // تحويل عيّنة لغير عيّنة بلا مصدر كامل مرفوض.
    await http().patch('/admin/regions/districts/sanaa-city/al-tahrir')
      .set(bearer(adminToken))
      .send({ isSample: false, reason: R }).expect(400);
    const audit = await http().get('/admin/regions/audit')
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data[0]).toMatchObject({
      entityType: 'district', action: 'created',
    });
  });

  it('deactivate hides from public selection and blocks new address, existing stays', async () => {
    await createDistrict('deact-test');
    const pub = await http()
      .get('/regions/governorates/sanaa-city/districts').expect(200);
    expect(pub.body.data.map((d: { code: string }) => d.code))
      .toContain('deact-test');
    await http().patch('/admin/regions/districts/sanaa-city/deact-test')
      .set(bearer(adminToken))
      .send({ isActive: false, reason: R }).expect(200);
    const pub2 = await http()
      .get('/regions/governorates/sanaa-city/districts').expect(200);
    expect(pub2.body.data.map((d: { code: string }) => d.code))
      .not.toContain('deact-test');
    await http().post('/customer/addresses').set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'deact-test',
        street: 'شارع اختبار طويل',
      }).expect(400);
    // إعادة تفعيل تعيد الاختيار.
    await http().patch('/admin/regions/districts/sanaa-city/deact-test')
      .set(bearer(adminToken))
      .send({ isActive: true, reason: R }).expect(200);
    await http().post('/customer/addresses').set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'deact-test',
        street: 'شارع اختبار طويل',
      }).expect(201);
  });

  it('neighborhood cascade in address and normalized Arabic search', async () => {
    const nbh = await createNeighborhood('al-tahrir', 'qahwa-test', {
      nameAr: 'حي القهوة الاختباري', nameEn: 'Coffee Test Quarter',
    });
    const list = await http()
      .get('/regions/governorates/sanaa-city/districts/al-tahrir/neighborhoods')
      .expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.meta.hasSample).toBe(true);
    // بحث مطبّع: قهوه تجد القهوة، وتحريـر بالتطويل تجد التحرير.
    const search = await http().get('/regions/search')
      .query({ q: 'قهوه' }).expect(200);
    expect(search.body.data.neighborhoods.map((n: { id: string }) => n.id))
      .toContain(nbh.id);
    const distSearch = await http().get('/regions/districts')
      .query({ q: 'التحريـر' }).expect(200);
    expect(distSearch.body.data.map((d: { code: string }) => d.code))
      .toContain('al-tahrir');
    // عنوان بحي من مديرية أخرى مرفوض، وبالحي الصحيح يُحفظ مرجعاً ونصاً.
    const other = await createNeighborhood('maeen', 'other-test');
    await http().post('/customer/addresses').set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        neighborhoodId: other.id, street: 'شارع اختبار طويل',
      }).expect(400);
    const addr = await http().post('/customer/addresses')
      .set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        neighborhoodId: nbh.id, street: 'شارع اختبار طويل',
      }).expect(201);
    expect(addr.body.data.neighborhoodId).toBe(nbh.id);
    expect(addr.body.data.neighborhood).toBe('حي القهوة الاختباري');
  });

  it('delete is blocked when used by address/seller/fee/order, allowed when unused', async () => {
    await createDistrict('used-test');
    const nbh = await createNeighborhood('used-test', 'used-nbh');
    await http().post('/customer/addresses').set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'used-test',
        neighborhoodId: nbh.id, street: 'شارع اختبار طويل',
      }).expect(201);
    const delN = await http()
      .delete(`/admin/regions/neighborhoods/${nbh.id}`)
      .set(bearer(adminToken)).send({ reason: R }).expect(409);
    expect(delN.body.code).toBe('REGION_IN_USE');
    await http().delete('/admin/regions/districts/sanaa-city/used-test')
      .set(bearer(adminToken)).send({ reason: R }).expect(409);
    await createDistrict('unused-test');
    await http().delete('/admin/regions/districts/sanaa-city/unused-test')
      .set(bearer(adminToken)).send({ reason: R }).expect(200);
    // محافظة مستخدمة لا تُحذف.
    await http().delete('/admin/regions/governorates/sanaa-city')
      .set(bearer(adminToken)).send({ reason: R }).expect(409);
  });

  it('merge district repoints live references, order snapshot unchanged', async () => {
    await createDistrict('merge-src');
    await createDistrict('merge-dst');
    const nbh = await createNeighborhood('merge-src', 'merge-nbh');
    const addr = await http().post('/customer/addresses')
      .set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'merge-src',
        neighborhoodId: nbh.id, street: 'شارع اختبار طويل',
        isDefault: true,
      }).expect(201);
    // طلب مباشر من مديرية المصدر قبل الدمج.
    const order = await http().post('/orders').set(bearer(customerToken))
      .send({
        customerName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'merge-src',
        neighborhoodId: nbh.id, address: 'عنوان اختبار طويل',
        items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
        paymentMethod: 'cod',
      }).expect(201);
    const before = await prisma.order.findUniqueOrThrow({
      where: { id: order.body.data.id },
    });
    expect(before.snapshotDistrictNameAr).toBe('مديرية اختبار merge-src');
    expect(before.snapshotNeighborhoodNameAr).toBe('حي اختبار merge-nbh');

    const merged = await http()
      .post('/admin/regions/districts/sanaa-city/merge-src/merge')
      .set(bearer(adminToken))
      .send({
        targetGovernorateCode: 'sanaa-city',
        targetDistrictCode: 'merge-dst', reason: R,
      }).expect(200);
    expect(merged.body.data.moved.addresses).toBe(1);
    expect(merged.body.data.moved.neighborhoods).toBe(1);
    const addrAfter = await prisma.customerAddress.findUniqueOrThrow({
      where: { id: addr.body.data.id },
    });
    expect(addrAfter.districtCode).toBe('merge-dst');
    const orderAfter = await prisma.order.findUniqueOrThrow({
      where: { id: order.body.data.id },
    });
    // لقطات الطلب لا تتغير بالدمج.
    expect(orderAfter.snapshotDistrictCode ?? 'merge-src').toBe('merge-src');
    expect(orderAfter.snapshotDistrictNameAr).toBe('مديرية اختبار merge-src');
    expect(orderAfter.snapshotNeighborhoodNameAr).toBe('حي اختبار merge-nbh');
    expect(orderAfter.districtCode).toBe('merge-src');
    // المصدر معطّل بهدف ولا يُفعَّل ولا يُدمج ثانية.
    await http().patch('/admin/regions/districts/sanaa-city/merge-src')
      .set(bearer(adminToken))
      .send({ isActive: true, reason: R }).expect(409);
    await http().post('/admin/regions/districts/sanaa-city/merge-src/merge')
      .set(bearer(adminToken))
      .send({
        targetGovernorateCode: 'sanaa-city',
        targetDistrictCode: 'merge-dst', reason: R,
      }).expect(409);
  });

  it('move district and neighborhood keep references consistent, snapshot intact', async () => {
    await createDistrict('move-test');
    const nbh = await createNeighborhood('move-test', 'move-nbh');
    await http().post('/customer/addresses').set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'move-test',
        neighborhoodId: nbh.id, street: 'شارع اختبار طويل',
      }).expect(201);
    const moved = await http()
      .post('/admin/regions/districts/sanaa-city/move-test/move')
      .set(bearer(adminToken))
      .send({ targetGovernorateCode: 'sanaa', reason: R }).expect(200);
    expect(moved.body.data.governorateCode).toBe('sanaa');
    const addr = await prisma.customerAddress.findFirstOrThrow({
      where: { neighborhoodId: nbh.id },
    });
    expect(addr.governorateCode).toBe('sanaa');
    expect(addr.districtCode).toBe('move-test');
    // نقل الحي لمديرية أخرى ينقل العنوان معه.
    await http().post(`/admin/regions/neighborhoods/${nbh.id}/move`)
      .set(bearer(adminToken))
      .send({
        targetGovernorateCode: 'sanaa-city',
        targetDistrictCode: 'al-tahrir', reason: R,
      }).expect(200);
    const addr2 = await prisma.customerAddress.findUniqueOrThrow({
      where: { id: addr.id },
    });
    expect(addr2.governorateCode).toBe('sanaa-city');
    expect(addr2.districtCode).toBe('al-tahrir');
  });

  it('CSV import preview errors, all-or-nothing, idempotent replay, safe export', async () => {
    const header = 'level,governorate_code,district_code,code,name_ar,name_en,is_sample,source_name,source_ref';
    const badCsv = [header,
      'district,sanaa-city,,csv-a,مديرية CSV أ,CSV A,true,sample-test,',
      'district,sanaa-city,,csv-b,مديرية CSV ب,CSV B,false,,',
      'district,sanaa-city,,csv-a,مكررة,Duplicate,true,sample-test,',
      'neighborhood,sanaa-city,nowhere,csv-n,حي CSV,CSV N,true,sample-test,',
    ].join('\n');
    const preview = await http().post('/admin/regions/import/preview')
      .set(bearer(adminToken)).send({ csv: badCsv }).expect(200);
    expect(preview.body.data.valid).toBe(false);
    expect(preview.body.data.errors.length).toBeGreaterThanOrEqual(3);
    await http().post('/admin/regions/import').set(bearer(adminToken))
      .send({ csv: badCsv, idempotencyKey: 'import-bad-25', reason: R })
      .expect(400);
    // كل-أو-لا-شيء: حتى الصف السليم لم يُكتب.
    expect(await prisma.district.count({
      where: { code: { in: ['csv-a', 'csv-b'] } },
    })).toBe(0);

    const goodCsv = [header,
      'district,sanaa-city,,csv-a,مديرية CSV أ,CSV A,true,sample-test,',
      'neighborhood,sanaa-city,csv-a,csv-n,حي CSV,CSV N,false,مصدر اختبار,doc-25',
    ].join('\n');
    const committed = await http().post('/admin/regions/import')
      .set(bearer(adminToken))
      .send({ csv: goodCsv, idempotencyKey: 'import-good-25', reason: R })
      .expect(201);
    expect(committed.body.data).toMatchObject({
      createdCount: 2, updatedCount: 0, replayed: false,
    });
    const replay = await http().post('/admin/regions/import')
      .set(bearer(adminToken))
      .send({ csv: goodCsv, idempotencyKey: 'import-good-25', reason: R })
      .expect(201);
    expect(replay.body.data.replayed).toBe(true);
    expect(await prisma.neighborhood.count({ where: { code: 'csv-n' } })).toBe(1);
    // نفس المفتاح بملف مختلف تعارض.
    await http().post('/admin/regions/import').set(bearer(adminToken))
      .send({
        csv: `${goodCsv}\n`, idempotencyKey: 'import-good-25', reason: R,
      }).expect(409);

    const exported = await http().get('/admin/regions/export')
      .set(bearer(adminToken)).expect(200);
    expect(exported.body.data.csv).toContain('csv-a');
    expect(exported.body.data.csv).toContain('sample-seed');
    expect(exported.body.data.rowCount).toBe(22 + 27 + 1);
  });

  it('neighborhood fee rule applies only with that neighborhood selected', async () => {
    const nbh = await createNeighborhood('al-tahrir', 'fee-nbh');
    await http().post('/admin/delivery-fee-rules').set(bearer(adminToken))
      .send({
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        neighborhoodId: nbh.id, feeYer: 111, isDemo: true,
        reason: R,
      }).expect(201);
    // قاعدة حي بلا مديرية مرفوضة، وحي مديرية أخرى مرفوض.
    await http().post('/admin/delivery-fee-rules').set(bearer(adminToken))
      .send({ neighborhoodId: nbh.id, feeYer: 1, isDemo: true, reason: R })
      .expect(400);
    const orderBody = {
      customerName: 'عميل اختبار', phone: '770000001',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'عنوان اختبار طويل',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
      paymentMethod: 'cod',
    };
    const withNbh = await http().post('/orders').set(bearer(customerToken))
      .send({ ...orderBody, neighborhoodId: nbh.id }).expect(201);
    expect(withNbh.body.data.deliveryFeeYer).toBe(111);
    expect(withNbh.body.data.deliveryFee.scope).toContain('neighborhood');
    const without = await http().post('/orders').set(bearer(customerToken))
      .send(orderBody).expect(201);
    expect(without.body.data.deliveryFeeYer).not.toBe(111);
  });

  it('seller application carries neighborhood to approved store', async () => {
    const nbh = await createNeighborhood('al-tahrir', 'seller-nbh');
    const applicant = await login('770000201');
    const categories = await http().get('/catalog/categories').expect(200);
    const appRes = await http().post('/seller-applications')
      .set(bearer(applicant))
      .send({
        storeNameAr: 'متجر حي اختبار', storeNameEn: 'Nbh Test Store',
        slug: 'nbh-test-store', governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir', neighborhoodId: nbh.id,
        contactPhone: '770000201',
        categoryId: categories.body.data[0].id,
      }).expect(201);
    expect(appRes.body.data.neighborhoodId).toBe(nbh.id);
    await http()
      .post(`/admin/seller-applications/${appRes.body.data.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    const seller = await prisma.seller.findFirstOrThrow({
      where: { slug: 'nbh-test-store' },
    });
    expect(seller.neighborhoodId).toBe(nbh.id);
    // كتالوج بفلتر حي يعيد منتجات بائع الحي فقط (لا منتجات بعد = فارغ
    // بلا خطأ) وبفلتر حي آخر فارغ أيضاً.
    const filtered = await http().get('/catalog/products')
      .query({ neighborhoodId: nbh.id }).expect(200);
    expect(filtered.body.data).toEqual([]);
  });

  it('sub-permissions: readonly denied, operations writes, finance reads only', async () => {
    async function invite(phone: string, role: string) {
      await http().post('/admin/staff/invite').set(bearer(adminToken))
        .send({ phone, staffRole: role, reason: R }).expect(200);
      return login(phone);
    }
    const readonly = await invite('770000301', 'readonly');
    const finance = await invite('770000302', 'finance');
    const ops = await invite('770000303', 'operations');
    await http().get('/admin/regions').set(bearer(readonly)).expect(403);
    await http().get('/admin/regions').set(bearer(finance)).expect(200);
    await http().post('/admin/regions/districts').set(bearer(finance))
      .send({
        governorateCode: 'sanaa-city', code: 'fin-test',
        nameAr: 'مديرية مالية', nameEn: 'Finance Test',
        isSample: true, reason: R,
      }).expect(403);
    await http().post('/admin/regions/districts').set(bearer(ops))
      .send({
        governorateCode: 'sanaa-city', code: 'ops-test',
        nameAr: 'مديرية عمليات', nameEn: 'Ops Test',
        isSample: true, reason: R,
      }).expect(201);
    await http().get('/admin/regions').set(bearer(customerToken)).expect(403);
    await http().get('/admin/regions').expect(401);
  });

  it('concurrent merges of same source: one wins, references moved once', async () => {
    await createDistrict('conc-src');
    await createDistrict('conc-dst-a');
    await createDistrict('conc-dst-b');
    await http().post('/customer/addresses').set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'conc-src',
        street: 'شارع اختبار طويل',
      }).expect(201);
    const merge = (target: string) => http()
      .post('/admin/regions/districts/sanaa-city/conc-src/merge')
      .set(bearer(adminToken))
      .send({
        targetGovernorateCode: 'sanaa-city',
        targetDistrictCode: target, reason: R,
      });
    const [a, b] = await Promise.all([merge('conc-dst-a'), merge('conc-dst-b')]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const addr = await prisma.customerAddress.findFirstOrThrow({
      where: { customerId: 'user-demo-customer' },
    });
    expect(['conc-dst-a', 'conc-dst-b']).toContain(addr.districtCode);
    expect(await prisma.regionAuditLog.count({
      where: { action: 'merged', entityKey: 'sanaa-city/conc-src' },
    })).toBe(1);
  });

  it('mid-transaction failure rolls back merge fully (trigger injection)', async () => {
    await createDistrict('fail-src');
    await createDistrict('fail-dst');
    await http().post('/customer/addresses').set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '770000001',
        governorateCode: 'sanaa-city', districtCode: 'fail-src',
        street: 'شارع اختبار طويل',
      }).expect(201);
    const client = new Client({ connectionString: process.env.DIRECT_URL });
    await client.connect();
    try {
      await client.query(`
        CREATE OR REPLACE FUNCTION fail_region_audit() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'injected region audit failure'; END;
        $$ LANGUAGE plpgsql`);
      await client.query(`
        CREATE TRIGGER fail_region_audit_trg BEFORE INSERT ON region_audit_log
        FOR EACH ROW EXECUTE FUNCTION fail_region_audit()`);
      const res = await http()
        .post('/admin/regions/districts/sanaa-city/fail-src/merge')
        .set(bearer(adminToken))
        .send({
          targetGovernorateCode: 'sanaa-city',
          targetDistrictCode: 'fail-dst', reason: R,
        });
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      await client.query(
        'DROP TRIGGER IF EXISTS fail_region_audit_trg ON region_audit_log');
      await client.query('DROP FUNCTION IF EXISTS fail_region_audit()');
      await client.end();
    }
    const addr = await prisma.customerAddress.findFirstOrThrow({
      where: { customerId: 'user-demo-customer' },
    });
    expect(addr.districtCode).toBe('fail-src');
    const src = await prisma.district.findUniqueOrThrow({
      where: {
        governorateCode_code: { governorateCode: 'sanaa-city', code: 'fail-src' },
      },
    });
    expect(src.isActive).toBe(true);
    expect(src.mergedIntoDistrictCode).toBeNull();
  });

  it('version conflict and governorate create/deactivate with audit trail', async () => {
    const gov = await http().post('/admin/regions/governorates')
      .set(bearer(adminToken))
      .send({
        code: 'test-gov', nameAr: 'محافظة اختبار', nameEn: 'Test Gov',
        sourceName: 'مصدر اختبار', sourceRef: 'doc-25', reason: R,
      }).expect(201);
    expect(gov.body.data.version).toBe(0);
    await http().patch('/admin/regions/governorates/test-gov')
      .set(bearer(adminToken))
      .send({ nameAr: 'محافظة اختبار معدلة', expectedVersion: 5, reason: R })
      .expect(409);
    await http().patch('/admin/regions/governorates/test-gov')
      .set(bearer(adminToken))
      .send({ isActive: false, expectedVersion: 0, reason: R }).expect(200);
    const pub = await http().get('/regions/governorates').expect(200);
    expect(pub.body.data.map((g: { code: string }) => g.code))
      .not.toContain('test-gov');
    expect(pub.body.data).toHaveLength(22);
    await http().delete('/admin/regions/governorates/test-gov')
      .set(bearer(adminToken)).send({ reason: R }).expect(200);
    const audit = await prisma.regionAuditLog.findMany({
      where: { entityType: 'governorate', entityKey: 'test-gov' },
      orderBy: { seq: 'asc' },
    });
    expect(audit.map((a) => a.action))
      .toEqual(['created', 'deactivated', 'deleted']);
  });

  it('launch evidence stays unsatisfied with sample districts remaining', async () => {
    const res = await http().get('/admin/launch-checklist/sanaa')
      .set(bearer(adminToken)).expect(200);
    const items = res.body.data.items ?? res.body.data;
    const sanaaDistricts = items.find(
      (i: { key: string }) => i.key === 'sanaa_districts');
    expect(sanaaDistricts.evidenceSatisfied).toBe(false);
    expect(sanaaDistricts.status).toBe('missing');
    expect(items.filter((i: { status: string }) => i.status === 'ready'))
      .toHaveLength(0);
  });
});
