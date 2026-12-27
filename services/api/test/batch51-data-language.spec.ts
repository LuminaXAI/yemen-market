import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 51: حقول إنجليزية موجودة في DB تصل للواجهة بعقد موثق
 * ضد PostgreSQL حقيقي معزول — مسار/SEO تصنيف مع fallback عند
 * فراغ الإنجليزي، مفضلة/مقارنة بائع ووصف ومتغير مع عزل وعدم
 * تسريب منتج غير متاح، منطقة توصيل في معاينة إتمام، تحذير جدولة
 * ومستويات مخاطر، عنوان محتوى فقط، وتنبيهات مخزون بائع معزولة.
 * لا ترجمة آلية ولا إعادة كتابة لقطات تاريخية.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004',
};

describe('Batch 51 bilingual data fields', () => {
  let app: INestApplication;
  let prisma: PrismaService;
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
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => { await app.close(); });

  it('category pathEn and SEO English only from actual fields, description derived only from nameEn', async () => {
    const list = await http().get('/catalog/categories').expect(200);
    const food = list.body.data.find((c: { slug: string }) => c.slug === 'food');
    expect(food.pathAr).toEqual(['مواد غذائية']);
    expect(food.pathEn).toEqual(['Food & Groceries']);

    const page = await http().get('/catalog/categories/food').expect(200);
    expect(page.body.data.seo.titleEn).toContain('Food & Groceries');
    // وصف التصنيف الإنجليزي غائب في البذرة: قالب مشتق من nameEn فقط.
    expect(page.body.data.seo.descriptionEn).toContain('Food & Groceries');
    expect(page.body.data.seo.titleAr).toContain('مواد غذائية');

    await prisma.category.create({
      data: {
        id: 'cat-batch51-empty-en', slug: 'batch51-empty-en',
        nameAr: 'تصنيف اختبار 51', nameEn: 'Batch51 Category', descriptionAr: 'وصف عربي فقط',
        descriptionEn: null, status: 'published', isDemo: true,
      },
    });
    const empty = await http().get('/catalog/categories/batch51-empty-en').expect(200);
    // قيد DB يمنع nameEn فارغاً للتصنيف؛ غياب descriptionEn يُشتق
    // قالبه من nameEn الفعلي فقط ولا يُترجم الوصف العربي.
    expect(empty.body.data.seo.titleEn).toContain('Batch51 Category');
    expect(empty.body.data.seo.descriptionEn).toContain('Batch51 Category');
    expect(empty.body.data.seo.descriptionEn).not.toContain('وصف عربي');
    expect(empty.body.data.seo.titleAr).toContain('تصنيف اختبار 51');
    const emptyList = await http().get('/catalog/categories').expect(200);
    const row = emptyList.body.data.find(
      (c: { slug: string }) => c.slug === 'batch51-empty-en');
    expect(row.pathEn).toEqual(['Batch51 Category']);
  });

  it('favorites/compare expose seller/description/variant English with isolation', async () => {
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: 'prod-basmati-rice' }).expect(201);
    await http().post('/customer/compare').set(as('customer'))
      .send({ productId: 'prod-basmati-rice' }).expect(201);

    const favorites = await http().get('/customer/favorites').set(as('customer')).expect(200);
    const fav = favorites.body.data.items[0];
    expect(fav.nameEn).toBe('Premium Basmati Rice');
    expect(fav.seller.nameEn).toBe('Al-Noor Demo Store');
    expect(fav.seller.cityEn).toBe('Sanaa');

    const compare = await http().get('/customer/compare').set(as('customer')).expect(200);
    const item = compare.body.data.items[0];
    expect(item.descriptionEn).toContain('Long-grain basmati rice');
    expect(item.variants[0].nameEn).toBe('5 kg bag');
    expect(item.seller.nameEn).toBe('Al-Noor Demo Store');

    const other = await http().get('/customer/favorites').set(as('customer2')).expect(200);
    expect(other.body.data.items).toEqual([]);
    await http().get('/customer/favorites').set(as('seller')).expect(403);

    // منتج يصبح غير متاح: لقطة اسم عربية فقط بلا تسريب حالي.
    await prisma.product.update({
      where: { id: 'prod-basmati-rice' }, data: { status: 'draft' },
    });
    const after = await http().get('/customer/favorites').set(as('customer')).expect(200);
    const hidden = after.body.data.items[0];
    expect(hidden.available).toBe(false);
    expect(hidden.nameAr).toBeTruthy();
    expect(hidden.nameEn).toBeUndefined();
    expect(hidden.seller).toBeUndefined();
    expect(hidden.minPriceYer).toBeUndefined();
  });

  it('checkout preview exposes delivery zone English name before order creation', async () => {
    const zone = await http().post('/admin/delivery-zones').set(as('admin'))
      .send({
        code: 'batch51-zone', nameAr: 'منطقة اختبار 51',
        nameEn: 'Batch 51 Zone', governorateCode: 'sanaa-city',
        minDistanceKm: 10, maxDistanceKm: 25, districtCodes: [],
        reason: 'منطقة اختبار موثقة',
      }).expect(201);
    await http().post('/admin/delivery-fee-rules').set(as('admin'))
      .send({
        reason: 'ضبط رسم اختبار موثق', governorateCode: 'sanaa-city',
        zoneId: zone.body.data.id, feeYer: 1800, freeThresholdYer: 30000,
      }).expect(201);
    const address = await http().post('/customer/addresses').set(as('customer'))
      .send({
        recipientName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        deliveryZoneId: zone.body.data.id, street: 'شارع رئيسي',
      }).expect(201);
    await http().post('/cart/items').set(as('customer'))
      .send({ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 })
      .expect(201);
    const preview = await http().post('/checkout/preview').set(as('customer'))
      .send({ addressId: address.body.data.id }).expect(200);
    expect(preview.body.data.deliveryFee).toMatchObject({
      zoneNameAr: 'منطقة اختبار 51', zoneNameEn: 'Batch 51 Zone',
    });
    expect(preview.body.data.deliveryFee.explanationEn).toContain('Batch 51 Zone');
  });

  it('scheduler warning and risk levels carry English labels, admin only', async () => {
    const jobs = await http().get('/admin/scheduler/jobs').set(as('admin')).expect(200);
    const warned = jobs.body.data.jobs.filter(
      (j: { warningEn?: string | null }) => j.warningEn);
    expect(warned.length).toBeGreaterThan(0);
    for (const job of warned) {
      expect(job.warningAr).toBeTruthy();
      expect(job.warningEn).not.toMatch(/[\u0600-\u06FF]/);
    }
    await http().get('/admin/scheduler/jobs').set(as('customer')).expect(403);

    const rules = await http().get('/admin/risk/rules').set(as('admin')).expect(200);
    const levels = rules.body.data.levels ?? rules.body.data.riskLevels;
    expect(levels.map((l: { labelEn: string }) => l.labelEn))
      .toEqual(['Low', 'Medium', 'High', 'Critical']);
    await http().get('/admin/risk/rules').set(as('seller')).expect(403);
  });

  it('content SEO title follows titleEn only; body stays Arabic draft field', async () => {
    const before = await http().get('/content/about').expect(200);
    expect(before.body.data.seo.titleEn).toBeNull();
    expect(before.body.data.bodyHtmlAr).toContain('تجريبي');

    await prisma.contentVersion.updateMany({
      where: { itemId: 'content-demo-about' },
      data: { titleEn: 'About Yemen Market (demo)' },
    });
    const after = await http().get('/content/about').expect(200);
    expect(after.body.data.titleEn).toBe('About Yemen Market (demo)');
    expect(after.body.data.seo.titleEn).toBe('About Yemen Market (demo)');
    expect(after.body.data.seo.descriptionAr).toBeTruthy();
    expect(after.body.data.seo.descriptionEn).toBeUndefined();
  });

  it('seller inventory alerts/movements expose English names without other sellers', async () => {
    const alerts = await http().get('/seller/inventory/alerts').set(as('seller')).expect(200);
    for (const alert of alerts.body.data) {
      expect(alert.sellerNameEn).toBeTruthy();
      expect(alert.productNameEn).toBeTruthy();
      expect(alert.variantNameEn).toBeTruthy();
    }
    const movements = await http().get('/seller/inventory/movements')
      .set(as('seller')).expect(200);
    for (const movement of movements.body.data.items ?? movements.body.data) {
      expect(movement.productNameEn).toBeTruthy();
      expect(movement.variantNameEn).toBeTruthy();
    }
    await http().get('/seller/inventory/alerts').set(as('customer')).expect(403);
  });
});
