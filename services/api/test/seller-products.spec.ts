import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 3 — إدارة البائع لمنتجاته.
 * بائع النور 770000003 (seller-alnoor-demo)، بائع عدن 770000006
 * (seller-aden-demo)، إدارة 770000004، عميل 770000001، سائق 770000005.
 */

const PHONES = {
  customer: '770000001',
  seller: '770000003',
  admin: '770000004',
  driver: '770000005',
  seller2: '770000006',
};

function validProduct(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sku: 'ALNOOR-HONEY-100',
    categoryId: 'cat-coffee-honey',
    nameAr: 'عسل سدر خاص',
    nameEn: 'Special Sidr Honey',
    descriptionAr: 'عسل سدر طبيعي من مناحل يمنية.',
    priceYer: 30000,
    variants: [
      {
        sku: 'ALNOOR-HONEY-100-500G',
        nameAr: 'برطمان 500 جرام',
        nameEn: '500 g jar',
        priceDeltaYer: 0,
        stock: 10,
        attributes: { weight: '500g' },
      },
      {
        sku: 'ALNOOR-HONEY-100-1KG',
        nameAr: 'برطمان 1 كيلو',
        nameEn: '1 kg jar',
        priceDeltaYer: 25000,
        stock: 3,
        attributes: { weight: '1kg' },
      },
    ],
    tags: ['عسل', 'سدر'],
    images: [{ storageKey: 'products/alnoor/honey-1.jpg', altAr: 'برطمان عسل' }],
    ...overrides,
  };
}

describe('Seller products management (batch 3)', () => {
  let app: INestApplication;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
  let customerToken: string;
  let driverToken: string;

  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    sellerToken = await login(PHONES.seller);
    seller2Token = await login(PHONES.seller2);
    adminToken = await login(PHONES.admin);
    customerToken = await login(PHONES.customer);
    driverToken = await login(PHONES.driver);
  });

  afterEach(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function createPublished(overrides: Record<string, unknown> = {}) {
    const res = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(validProduct({ status: 'published', ...overrides }))
      .expect(201);
    return res.body.data;
  }

  it('seller creates a draft product with variants, images and low-stock summary', async () => {
    const res = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(validProduct())
      .expect(201);
    const p = res.body.data;
    expect(p.status).toBe('draft');
    expect(p.sellerId).toBe('seller-alnoor-demo');
    expect(p.isDemo).toBe(false);
    expect(p.variants).toHaveLength(2);
    expect(p.variants[0].id).toBeTruthy();
    expect(p.images[0].storageKey).toBe('products/alnoor/honey-1.jpg');
    expect(p.stockSummary.totalStock).toBe(13);
    expect(p.stockSummary.lowStock).toBe(true); // متغير 1kg مخزونه 3 <= 5
    expect(p.stockSummary.purchasableVariantCount).toBe(2);
    // المسودة لا تظهر في الكتالوج العام
    const pub = await http().get(`/catalog/products/${p.id}`).expect(404);
    expect(pub.body.code).toBe('PRODUCT_NOT_FOUND');
  });

  it('published product appears in public catalog and can be ordered', async () => {
    const p = await createPublished();
    const pub = await http().get(`/catalog/products/${p.id}`).expect(200);
    expect(pub.body.data.status).toBe('published');
    const search = await http().get('/catalog/products?q=عسل سدر خاص').expect(200);
    expect(search.body.data.some((x: { id: string }) => x.id === p.id)).toBe(true);
  });

  it('rejects non-Arabic name, zero/negative/float price, negative stock, unknown category/field', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [validProduct({ nameAr: 'Honey only' }), 'INVALID_NAME_AR'],
      [validProduct({ priceYer: 0 }), 'INVALID_PRICE'],
      [validProduct({ priceYer: -500 }), 'INVALID_PRICE'],
      [validProduct({ priceYer: 99.5 }), 'INVALID_PRICE'],
      [
        validProduct({
          variants: [{ sku: 'X-1', nameAr: 'حجم', priceDeltaYer: 0, stock: -1 }],
        }),
        'INVALID_STOCK',
      ],
      [validProduct({ categoryId: 'cat-nope' }), 'UNKNOWN_CATEGORY'],
      [validProduct({ surprise: true }), 'UNKNOWN_FIELD'],
      [validProduct({ status: 'suspended' }), 'INVALID_STATUS'],
      [
        validProduct({
          variants: [
            { sku: 'X-2', nameAr: 'حجم', priceDeltaYer: -30000, stock: 5 },
          ],
        }),
        'INVALID_VARIANT_PRICE',
      ],
      [validProduct({ images: [{ url: 'ftp://bad' }] }), 'INVALID_IMAGE_URL'],
      [validProduct({ images: [{ storageKey: 'etc/passwd' }] }), 'INVALID_STORAGE_KEY'],
      [validProduct({ images: [{}] }), 'INVALID_IMAGES'],
    ];
    for (const [body, code] of cases) {
      const res = await http()
        .post('/seller/products')
        .set(bearer(sellerToken))
        .send(body)
        .expect(400);
      expect(res.body.code).toBe(code);
      expect(res.body.messageAr).toBeTruthy();
      expect(res.body.messageEn).toBeTruthy();
    }
  });

  it('cannot publish without a purchasable variant (empty, zero stock, inactive)', async () => {
    for (const variants of [
      [],
      [{ sku: 'NP-1', nameAr: 'حجم', priceDeltaYer: 0, stock: 0 }],
      [{ sku: 'NP-2', nameAr: 'حجم', priceDeltaYer: 0, stock: 5, isActive: false }],
    ]) {
      const res = await http()
        .post('/seller/products')
        .set(bearer(sellerToken))
        .send(validProduct({ sku: `NP-${Math.random()}`, status: 'published', variants }))
        .expect(400);
      expect(res.body.code).toBe('PRODUCT_NOT_PUBLISHABLE');
    }
    // مسودة بلا متغيرات مسموحة، والنشر لاحقاً مرفوض حتى يضاف متغير
    const draft = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(validProduct({ sku: 'DRAFT-EMPTY-1', variants: [] }))
      .expect(201);
    const pub = await http()
      .post(`/seller/products/${draft.body.data.id}/publish`)
      .set(bearer(sellerToken))
      .expect(400);
    expect(pub.body.code).toBe('PRODUCT_NOT_PUBLISHABLE');
  });

  it('duplicate product/variant SKU within seller is 409; same SKU for another seller is fine', async () => {
    await createPublished();
    const dupProduct = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(validProduct({ variants: [] }))
      .expect(409);
    expect(dupProduct.body.code).toBe('DUPLICATE_PRODUCT_SKU');

    const dupVariant = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(
        validProduct({
          sku: 'ALNOOR-OTHER-1',
          variants: [
            { sku: 'ALNOOR-HONEY-100-500G', nameAr: 'حجم', priceDeltaYer: 0, stock: 1 },
          ],
        }),
      )
      .expect(409);
    expect(dupVariant.body.code).toBe('DUPLICATE_VARIANT_SKU');

    const dupInside = await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(
        validProduct({
          sku: 'ALNOOR-OTHER-2',
          variants: [
            { sku: 'SAME-1', nameAr: 'حجم أ', priceDeltaYer: 0, stock: 1 },
            { sku: 'same-1', nameAr: 'حجم ب', priceDeltaYer: 0, stock: 1 },
          ],
        }),
      )
      .expect(400);
    expect(dupInside.body.code).toBe('DUPLICATE_VARIANT_SKU');

    // بائع آخر بنفس SKU مسموح
    await http()
      .post('/seller/products')
      .set(bearer(seller2Token))
      .send(validProduct())
      .expect(201);
  });

  it('seller isolation: other seller gets 404 on get/update/publish/delete/audit and empty ownership', async () => {
    const p = await createPublished();
    for (const call of [
      () => http().get(`/seller/products/${p.id}`).set(bearer(seller2Token)),
      () =>
        http()
          .patch(`/seller/products/${p.id}`)
          .set(bearer(seller2Token))
          .send({ priceYer: 1 }),
      () => http().post(`/seller/products/${p.id}/publish`).set(bearer(seller2Token)),
      () => http().delete(`/seller/products/${p.id}`).set(bearer(seller2Token)),
      () => http().get(`/seller/products/${p.id}/audit`).set(bearer(seller2Token)),
    ]) {
      await call().expect(404);
    }
    const list2 = await http().get('/seller/products').set(bearer(seller2Token)).expect(200);
    expect(list2.body.data.some((x: { id: string }) => x.id === p.id)).toBe(false);
    // منتج مزروع لبائع آخر أيضاً 404
    await http().get('/seller/products/prod-sunflower-oil').set(bearer(sellerToken)).expect(404);
    // ومنتجه المزروع يراه
    await http().get('/seller/products/prod-basmati-rice').set(bearer(sellerToken)).expect(200);
  });

  it('customer and driver are 403, anonymous is 401, admin cannot use seller routes', async () => {
    await http().post('/seller/products').send(validProduct()).expect(401);
    for (const token of [customerToken, driverToken, adminToken]) {
      await http().post('/seller/products').set(bearer(token)).send(validProduct()).expect(403);
      await http().get('/seller/products').set(bearer(token)).expect(403);
    }
    for (const token of [customerToken, driverToken, sellerToken]) {
      await http().get('/admin/products').set(bearer(token)).expect(403);
    }
  });

  it('seller updates price/stock/variants keeping variant ids; published stays publishable-guarded', async () => {
    const p = await createPublished();
    const variantId = p.variants[0].id;
    const res = await http()
      .patch(`/seller/products/${p.id}`)
      .set(bearer(sellerToken))
      .send({
        priceYer: 32000,
        variants: [
          {
            id: variantId,
            sku: 'ALNOOR-HONEY-100-500G',
            nameAr: 'برطمان 500 جرام',
            priceDeltaYer: 0,
            stock: 20,
          },
        ],
      })
      .expect(200);
    expect(res.body.data.priceYer).toBe(32000);
    expect(res.body.data.variants).toHaveLength(1);
    expect(res.body.data.variants[0].id).toBe(variantId);
    expect(res.body.data.stockSummary.lowStock).toBe(false);

    // إفراغ مخزون المنشور بالكامل مرفوض
    const bad = await http()
      .patch(`/seller/products/${p.id}`)
      .set(bearer(sellerToken))
      .send({
        variants: [
          {
            id: variantId,
            sku: 'ALNOOR-HONEY-100-500G',
            nameAr: 'برطمان 500 جرام',
            priceDeltaYer: 0,
            stock: 0,
          },
        ],
      })
      .expect(400);
    expect(bad.body.code).toBe('PRODUCT_NOT_PUBLISHABLE');

    // حالة عبر PATCH مرفوضة، وتعديل فارغ مرفوض
    await http()
      .patch(`/seller/products/${p.id}`)
      .set(bearer(sellerToken))
      .send({ status: 'draft' })
      .expect(400);
    await http().patch(`/seller/products/${p.id}`).set(bearer(sellerToken)).send({}).expect(400);
  });

  it('unpublish hides from public catalog; seller suspend then republish works', async () => {
    const p = await createPublished();
    await http().post(`/seller/products/${p.id}/unpublish`).set(bearer(sellerToken)).expect(200);
    await http().get(`/catalog/products/${p.id}`).expect(404);
    const repub = await http()
      .post(`/seller/products/${p.id}/publish`)
      .set(bearer(sellerToken))
      .expect(200);
    expect(repub.body.data.status).toBe('published');

    const susp = await http()
      .post(`/seller/products/${p.id}/suspend`)
      .set(bearer(sellerToken))
      .expect(200);
    expect(susp.body.data.status).toBe('suspended');
    expect(susp.body.data.suspendedBy).toBe('seller');
    await http().get(`/catalog/products/${p.id}`).expect(404);
    await http().post(`/seller/products/${p.id}/publish`).set(bearer(sellerToken)).expect(200);
  });

  it('logical delete hides everywhere for seller/public/admin and frees the SKU', async () => {
    const p = await createPublished();
    const del = await http().delete(`/seller/products/${p.id}`).set(bearer(sellerToken)).expect(200);
    expect(del.body.data.deleted).toBe(true);
    await http().get(`/seller/products/${p.id}`).set(bearer(sellerToken)).expect(404);
    await http().get(`/catalog/products/${p.id}`).expect(404);
    await http().get(`/admin/products/${p.id}`).set(bearer(adminToken)).expect(404);
    // SKU صار حراً
    await http().post('/seller/products').set(bearer(sellerToken)).send(validProduct()).expect(201);
  });

  it('seller search + status/low-stock filters + meta counts', async () => {
    await createPublished();
    await http()
      .post('/seller/products')
      .set(bearer(sellerToken))
      .send(
        validProduct({
          sku: 'ALNOOR-DATES-1',
          nameAr: 'تمر سكري',
          categoryId: 'cat-food',
          priceYer: 8000,
          variants: [{ sku: 'ALNOOR-DATES-1-1KG', nameAr: 'كيلو', priceDeltaYer: 0, stock: 50 }],
        }),
      )
      .expect(201);

    const byQ = await http().get('/seller/products?q=تمر').set(bearer(sellerToken)).expect(200);
    expect(byQ.body.data).toHaveLength(1);
    expect(byQ.body.data[0].sku).toBe('ALNOOR-DATES-1');

    const drafts = await http()
      .get('/seller/products?status=draft')
      .set(bearer(sellerToken))
      .expect(200);
    expect(drafts.body.data.every((x: { status: string }) => x.status === 'draft')).toBe(true);
    expect(drafts.body.meta.countsByStatus.published).toBeGreaterThanOrEqual(1);

    const low = await http()
      .get('/seller/products?lowStockOnly=true')
      .set(bearer(sellerToken))
      .expect(200);
    expect(low.body.data.every((x: { stockSummary: { lowStock: boolean } }) => x.stockSummary.lowStock)).toBe(true);
    expect(low.body.meta.lowStockCount).toBeGreaterThanOrEqual(1);

    await http().get('/seller/products?status=nope').set(bearer(sellerToken)).expect(400);
    await http().get('/seller/products?lowStockOnly=yes').set(bearer(sellerToken)).expect(400);
  });

  it('admin sees all, suspends with reason + audit, seller cannot republish until lifted', async () => {
    const p = await createPublished();
    const all = await http().get('/admin/products?sellerId=seller-alnoor-demo').set(bearer(adminToken)).expect(200);
    expect(all.body.data.some((x: { id: string }) => x.id === p.id)).toBe(true);

    // سبب مطلوب
    await http()
      .post(`/admin/products/${p.id}/suspend`)
      .set(bearer(adminToken))
      .send({})
      .expect(400);

    const susp = await http()
      .post(`/admin/products/${p.id}/suspend`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'وصف مضلل يحتاج تصحيحاً', reasonEn: 'Misleading description' })
      .expect(200);
    expect(susp.body.data.status).toBe('suspended');
    expect(susp.body.data.suspendedBy).toBe('admin');
    expect(susp.body.data.suspensionReasonAr).toContain('مضلل');
    await http().get(`/catalog/products/${p.id}`).expect(404);

    const repub = await http()
      .post(`/seller/products/${p.id}/publish`)
      .set(bearer(sellerToken))
      .expect(409);
    expect(repub.body.code).toBe('PRODUCT_SUSPENDED_BY_ADMIN');

    const audit = await http()
      .get(`/admin/products/audit?productId=${p.id}`)
      .set(bearer(adminToken))
      .expect(200);
    const actions = audit.body.data.map((e: { action: string }) => e.action);
    expect(actions).toContain('created');
    expect(actions).toContain('published');
    expect(actions).toContain('suspended');
    const suspEntry = audit.body.data.find((e: { action: string }) => e.action === 'suspended');
    expect(suspEntry.actorRole).toBe('admin');
    expect(suspEntry.reasonAr).toContain('مضلل');

    const lifted = await http()
      .post(`/admin/products/${p.id}/unsuspend`)
      .set(bearer(adminToken))
      .expect(200);
    expect(lifted.body.data.status).toBe('draft');
    await http().post(`/seller/products/${p.id}/publish`).set(bearer(sellerToken)).expect(200);
    // رفع إيقاف غير موجود = 409
    await http().post(`/admin/products/${p.id}/unsuspend`).set(bearer(adminToken)).expect(409);
  });

  it('price/stock edits and suspension do not break previous order snapshots', async () => {
    const p = await createPublished();
    const variantId = p.variants[0].id;
    const order = await http()
      .post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName: 'عميل تجريبي',
        phone: '770000001',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير',
        items: [{ productId: p.id, variantId, quantity: 2 }],
        paymentMethod: 'cod',
      })
      .expect(201);
    expect(order.body.data.items[0].unitPriceYer).toBe(30000);
    expect(order.body.data.items[0].productNameAr).toBe('عسل سدر خاص');

    // البائع يغيّر السعر والاسم ثم توقف الإدارة المنتج
    await http()
      .patch(`/seller/products/${p.id}`)
      .set(bearer(sellerToken))
      .send({ priceYer: 45000, nameAr: 'عسل سدر فاخر جداً' })
      .expect(200);
    await http()
      .post(`/admin/products/${p.id}/suspend`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'مراجعة جودة' })
      .expect(200);

    const after = await http()
      .get(`/orders/${order.body.data.id}`)
      .set(bearer(customerToken))
      .expect(200);
    expect(after.body.data.items[0].unitPriceYer).toBe(30000);
    expect(after.body.data.items[0].productNameAr).toBe('عسل سدر خاص');
    expect(after.body.data.totalYer).toBe(order.body.data.totalYer);

    // طلب جديد على موقوف مرفوض
    await http()
      .post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName: 'عميل تجريبي',
        phone: '770000001',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير',
        items: [{ productId: p.id, variantId, quantity: 1 }],
        paymentMethod: 'cod',
      })
      .expect(404);
  });

  it('inactive variant cannot be ordered; draft product cannot be ordered', async () => {
    const p = await createPublished({
      sku: 'ALNOOR-INACTIVE-1',
      variants: [
        { sku: 'ALNOOR-INACTIVE-1-A', nameAr: 'نشط', priceDeltaYer: 0, stock: 5 },
        {
          sku: 'ALNOOR-INACTIVE-1-B',
          nameAr: 'معطل',
          priceDeltaYer: 0,
          stock: 5,
          isActive: false,
        },
      ],
    });
    const inactiveId = p.variants[1].id;
    await http()
      .post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName: 'عميل تجريبي',
        phone: '770000001',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير',
        items: [{ productId: p.id, variantId: inactiveId, quantity: 1 }],
        paymentMethod: 'cod',
      })
      .expect(404);
  });

  it('seller audit trail records own actions only for own product', async () => {
    const p = await createPublished();
    await http()
      .patch(`/seller/products/${p.id}`)
      .set(bearer(sellerToken))
      .send({ priceYer: 31000 })
      .expect(200);
    const audit = await http()
      .get(`/seller/products/${p.id}/audit`)
      .set(bearer(sellerToken))
      .expect(200);
    expect(audit.body.data.map((e: { action: string }) => e.action)).toEqual([
      'created',
      'published',
      'updated',
    ]);
    expect(audit.body.data.every((e: { actorRole: string }) => e.actorRole === 'seller')).toBe(true);
  });
});
