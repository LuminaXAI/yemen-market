import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 17: اكتشاف المتجر — بحث مطبّع واقتراحات وفلاتر موقع/تقييم
 * وترتيب وعدّادات، صفحة متجر ومنتج برابط نظيف بلا بيانات حساسة،
 * مفضلة ومقارنة بعزل حساب وتزامن، وتنبيه داخلي عند تغيّر سعر/عودة
 * مخزون عبر Outbox. كلها ضد PostgreSQL حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002',
  seller: '770000003', admin: '770000004',
};

describe('Discovery — search, storefront, favorites, compare (batch 17)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function sql(text: string, params: unknown[] = []) {
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DIRECT_URL });
    await client.connect();
    try { return await client.query(text, params as never[]); }
    finally { await client.end(); }
  }

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    for (const [role, phone] of Object.entries(PHONES)) tokens[role] = await login(phone);
  });
  afterEach(async () => { await app.close(); });

  it('normalized Arabic search, suggestions, relevance and clean slug', async () => {
    // قهوه بلا تاء مربوطة تجد قهوة؛ والاقتراحات منشورة فقط.
    const search = await http().get('/catalog/products')
      .query({ q: 'قهوه' }).expect(200);
    const names = search.body.data.map((p: { nameAr: string }) => p.nameAr);
    expect(names.some((n: string) => n.includes('قهوة'))).toBe(true);
    expect(search.body.data[0].slug).toBeTruthy();

    const suggest = await http().get('/catalog/suggest')
      .query({ q: 'قهو' }).expect(200);
    expect(suggest.body.data.some(
      (s: { type: string }) => s.type === 'product')).toBe(true);
    const short = await http().get('/catalog/suggest').query({ q: 'ق' }).expect(200);
    expect(short.body.data).toEqual([]);
    await http().get('/catalog/suggest').query({ q: 'قهوة', limit: 99 }).expect(400);

    const bySlug = await http().get('/catalog/products/yemeni-coffee').expect(200);
    expect(bySlug.body.data.id).toBe('prod-yemeni-coffee');
    expect(bySlug.body.data.seller.nameAr).toContain('تجريبي');
    expect(JSON.stringify(bySlug.body)).not.toContain('contactPhone');
    expect(JSON.stringify(bySlug.body)).not.toContain('deliveryOtp');
    const related = await http().get('/catalog/products/yemeni-coffee/related').expect(200);
    expect(related.body.data.every(
      (p: { id: string }) => p.id !== 'prod-yemeni-coffee')).toBe(true);
  });

  it('governorate/district/rating filters, sorts, facets and validation', async () => {
    const sanaa = await http().get('/catalog/products')
      .query({ governorateCode: 'sanaa-city', pageSize: 50 }).expect(200);
    expect(sanaa.body.meta.total).toBeGreaterThan(0);
    expect(sanaa.body.data.every((p: { sellerId: string }) =>
      ['seller-alnoor-demo', 'seller-perfume-demo'].includes(p.sellerId))).toBe(true);
    expect(sanaa.body.meta.facets.governorates.length).toBeGreaterThan(1);
    expect(sanaa.body.meta.facets.categories.length).toBeGreaterThan(0);

    const district = await http().get('/catalog/products')
      .query({ governorateCode: 'sanaa-city', districtCode: 'al-sabeen' }).expect(200);
    expect(district.body.data.length).toBeGreaterThan(0);
    expect(district.body.data.every((p: { sellerId: string }) =>
      p.sellerId === 'seller-perfume-demo')).toBe(true);

    // مراجعة منشورة مباشرة في القاعدة لاختبار فلتر التقييم وترتيبه.
    await sql(`INSERT INTO orders (id, customer_id, order_number, customer_name, phone,
        governorate_code, district_code, address, subtotal_yer, discount_yer,
        delivery_fee_yer, total_yer, currency, status, created_at, updated_at)
      SELECT 'ord-disc-1', id, 'YM-20261219-9001', 'عميل', phone, 'sanaa-city', 'al-tahrir',
        'عنوان', 9500, 0, 1000, 10500, 'YER', 'delivered', now(), now()
      FROM users WHERE id = 'user-demo-customer'`);
    await sql(`INSERT INTO order_items (id, order_id, product_id, variant_id, seller_id,
        product_name_ar, product_name_en, variant_name_ar, variant_name_en,
        unit_price_yer, quantity, line_total_yer, created_at)
      VALUES ('oi-disc-1', 'ord-disc-1', 'prod-basmati-rice', 'var-rice-5kg',
        'seller-alnoor-demo', 'أرز', 'Rice', '5كجم', '5kg', 9500, 1, 9500, now())`);
    await sql(`INSERT INTO product_reviews (id, customer_id, product_id, seller_id,
        order_id, order_item_id, rating, comment, status, created_at, updated_at)
      VALUES ('rev-disc-1', 'user-demo-customer', 'prod-basmati-rice',
        'seller-alnoor-demo', 'ord-disc-1', 'oi-disc-1', 5, 'ممتاز', 'published', now(), now())`);
    const rated = await http().get('/catalog/products')
      .query({ minRating: 4, sort: 'rating_desc' }).expect(200);
    expect(rated.body.data.map((p: { id: string }) => p.id)).toEqual(['prod-basmati-rice']);
    expect(rated.body.data[0].ratingAverage).toBe(5);

    const newest = await http().get('/catalog/products')
      .query({ sort: 'newest', pageSize: 3 }).expect(200);
    expect(newest.body.data).toHaveLength(3);
    await http().get('/catalog/products').query({ minRating: 9 }).expect(400);
    await http().get('/catalog/products').query({ governorateCode: 'Bad Code' }).expect(400);
    await http().get('/catalog/products').query({ sort: 'magic' }).expect(400);
    const empty = await http().get('/catalog/products')
      .query({ q: 'منتج-غير-موجود-أبداً' }).expect(200);
    expect(empty.body.data).toEqual([]);
    expect(empty.body.meta.total).toBe(0);
  });

  it('hidden product and suspended seller never leak in search, suggest, storefront or favorites', async () => {
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: 'prod-oud-oil' }).expect(201);
    await sql(`UPDATE sellers SET status = 'suspended' WHERE id = 'seller-perfume-demo'`);
    await sql(`UPDATE products SET status = 'draft' WHERE id = 'prod-basmati-rice'`);

    const search = await http().get('/catalog/products')
      .query({ q: 'عود', pageSize: 50 }).expect(200);
    expect(search.body.data.map((p: { id: string }) => p.id))
      .not.toContain('prod-oud-oil');
    const suggest = await http().get('/catalog/suggest').query({ q: 'عود' }).expect(200);
    expect(JSON.stringify(suggest.body)).not.toContain('prod-oud-oil');
    await http().get('/catalog/sellers/perfume-demo').expect(404);
    await http().get('/catalog/products/oud-oil').expect(404);
    await http().get('/catalog/products/basmati-rice').expect(404);
    // حفظ مخفي جديد مرفوض كغير موجود، والمحفوظ سابقاً «غير متاح» بلا سعر.
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: 'prod-basmati-rice' }).expect(404);
    const favorites = await http().get('/customer/favorites').set(as('customer')).expect(200);
    const hidden = favorites.body.data.items.find(
      (i: { productId: string }) => i.productId === 'prod-oud-oil');
    expect(hidden.available).toBe(false);
    expect(hidden.minPriceYer).toBeUndefined();
    expect(hidden.seller).toBeUndefined();
  });

  it('storefront by slug: stats, no contact data, demo labeled', async () => {
    const store = await http().get('/catalog/sellers/alnoor-demo').expect(200);
    expect(store.body.data.seller.isDemo).toBe(true);
    expect(store.body.data.seller.districtCode).toBe('al-thawrah');
    expect(store.body.data.productCount).toBeGreaterThan(0);
    expect(JSON.stringify(store.body)).not.toContain('contactPhone');
    expect(JSON.stringify(store.body)).not.toContain('contactName');
    await http().get('/catalog/sellers/no-such-store').expect(404);
  });

  it('favorites and compare: isolation, roles, concurrency and compare limit', async () => {
    await http().get('/customer/favorites').expect(401);
    await http().get('/customer/favorites').set(as('seller')).expect(403);
    await http().post('/customer/favorites').set(as('admin'))
      .send({ productId: 'prod-basmati-rice' }).expect(403);

    // إضافة متزامنة مكررة: صف واحد.
    await Promise.all([1, 2, 3].map(() => http().post('/customer/favorites')
      .set(as('customer')).send({ productId: 'prod-basmati-rice' }).expect(201)));
    let favorites = await http().get('/customer/favorites').set(as('customer')).expect(200);
    expect(favorites.body.data.items).toHaveLength(1);
    // عزل: عميل آخر لا يرى ولا يحذف مفضلة غيره.
    const other = await http().get('/customer/favorites').set(as('customer2')).expect(200);
    expect(other.body.data.items).toEqual([]);
    await http().delete('/customer/favorites/prod-basmati-rice')
      .set(as('customer2')).expect(200);
    favorites = await http().get('/customer/favorites').set(as('customer')).expect(200);
    expect(favorites.body.data.items).toHaveLength(1);

    // مقارنة: 4 كحد أقصى حتى عند التزامن على المقعد الأخير.
    for (const id of ['prod-basmati-rice', 'prod-sunflower-oil', 'prod-white-sugar']) {
      await http().post('/customer/compare').set(as('customer'))
        .send({ productId: id }).expect(201);
    }
    const race = await Promise.all([
      http().post('/customer/compare').set(as('customer')).send({ productId: 'prod-smartphone' }),
      http().post('/customer/compare').set(as('customer')).send({ productId: 'prod-power-bank' }),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    const compare = await http().get('/customer/compare').set(as('customer')).expect(200);
    expect(compare.body.data.items).toHaveLength(4);
    expect(compare.body.data.items[0].variants.length).toBeGreaterThan(0);
    const otherCompare = await http().get('/customer/compare').set(as('customer2')).expect(200);
    expect(otherCompare.body.data.items).toEqual([]);
    await http().delete('/customer/compare').set(as('customer')).expect(200);
    const cleared = await http().get('/customer/compare').set(as('customer')).expect(200);
    expect(cleared.body.data.items).toEqual([]);
  });

  it('price change and restock notify favoriters in-app via outbox, once', async () => {
    // منتج البائع التجريبي (النور): أرز. مفضلة ثم تغيير سعر من البائع.
    await http().post('/customer/favorites').set(as('customer'))
      .send({ productId: 'prod-basmati-rice' }).expect(201);
    const before = await http().get('/seller/products/prod-basmati-rice')
      .set(as('seller')).expect(200);
    await http().patch('/seller/products/prod-basmati-rice').set(as('seller'))
      .send({ priceYer: before.body.data.priceYer + 500 }).expect(200);

    // منتج نافد (قشر) في المفضلة ثم إعادة مخزون بائع المزرعة عبر القاعدة
    // لا تكفي: التنبيه من مسار كتابة المنتج، فنحرّكه ببائع النور على الأرز
    // بعد تصفير مخزونه من واجهة البائع ثم رفعه.
    const variants = (before.body.data.variants as Record<string, unknown>[])
      .map((v) => ({
        id: v.id, sku: v.sku, nameAr: v.nameAr, nameEn: v.nameEn,
        priceDeltaYer: v.priceDeltaYer, attributes: v.attributes,
        isActive: v.isActive,
      }));
    // نفاد كامل كما يحدث بالبيع (البائع لا يصفّر منشوراً من واجهته).
    await sql(`UPDATE product_variants SET stock = 0
      WHERE product_id = 'prod-basmati-rice'`);
    await http().patch('/seller/products/prod-basmati-rice').set(as('seller'))
      .send({ variants: variants.map((v) => ({ ...v, stock: 7 })) })
      .expect(200);

    // عامل Outbox يعالج دورياً؛ ننتظر ظهور الإشعارين الداخليين.
    let types: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const res = await http().get('/notifications?pageSize=50')
        .set(as('customer')).expect(200);
      types = (res.body.data as { type: string }[]).map((n) => n.type);
      if (types.includes('favorite_price_changed')
        && types.includes('favorite_back_in_stock')) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(types).toContain('favorite_price_changed');
    expect(types).toContain('favorite_back_in_stock');
    expect(types.filter((t) => t === 'favorite_price_changed')).toHaveLength(1);
    // عميل آخر بلا مفضلة: لا إشعار.
    const other = await http().get('/notifications?pageSize=50')
      .set(as('customer2')).expect(200);
    expect(JSON.stringify(other.body)).not.toContain('favorite_');
  });
});
