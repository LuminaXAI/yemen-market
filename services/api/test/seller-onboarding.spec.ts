import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  SELLER_ONBOARDING_REPOSITORY,
  SellerOnboardingRepository,
} from '../src/seller-onboarding/seller-onboarding.repository';

/**
 * الدفعة 9: تسجيل البائع ذاتياً واعتماد الإدارة في PostgreSQL.
 * لا تجاوز للاعتماد باستدعاء API مباشرة: المعلق/المرفوض عميل لا
 * يصل لمنتجات البائع، والموقوف لا ينشر ولا يُشترى منه، وكل قرار
 * بتدقيق وإشعار Outbox محفوظين في القاعدة.
 */

const RUN = randomUUID().slice(0, 8).toLowerCase();
let phoneSeq = 0;

describe('Seller onboarding (batch 9)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: SellerOnboardingRepository;
  let adminToken: string;
  let driverToken: string;
  let demoSellerToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string) {
    await prisma.otpChallenge.deleteMany({
      where: { phone: `+967${phone}` },
    });
    const req = await http()
      .post('/auth/otp/request')
      .send({ phone })
      .expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return {
      token: verify.body.data.tokens.accessToken as string,
      user: verify.body.data.user,
    };
  }

  async function newCustomer() {
    phoneSeq += 1;
    const phone = `77${String(1000000 + phoneSeq).slice(-7)}`;
    return login(phone);
  }

  function applicationBody(
    slug: string,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      storeNameAr: `متجر اختبار ${slug}`,
      storeNameEn: `Test Store ${slug}`,
      slug,
      governorateCode: 'sanaa-city',
      districtCode: 'al-tahrir',
      contactName: 'مسؤول المتجر',
      contactPhone: '771234567',
      descriptionAr: 'متجر اختبار للدفعة التاسعة',
      categoryId: 'cat-coffee-honey',
      ...overrides,
    };
  }

  async function submitAs(token: string, slug: string, overrides = {}) {
    const res = await http()
      .post('/seller-applications')
      .set(bearer(token))
      .send(applicationBody(slug, overrides))
      .expect(201);
    return res.body.data;
  }

  async function approveAsAdmin(id: string) {
    const res = await http()
      .post(`/admin/seller-applications/${id}/approve`)
      .set(bearer(adminToken))
      .send({})
      .expect(200);
    return res.body.data;
  }

  function productBody(sku: string) {
    return {
      sku,
      categoryId: 'cat-coffee-honey',
      nameAr: 'عسل متجر جديد',
      nameEn: 'New Store Honey',
      descriptionAr: 'منتج رحلة الاعتماد',
      priceYer: 15000,
      status: 'published',
      variants: [
        {
          sku: `${sku}-A`,
          nameAr: 'برطمان',
          nameEn: 'Jar',
          priceDeltaYer: 0,
          stock: 4,
          attributes: {},
        },
      ],
      tags: ['عسل'],
      images: [],
    };
  }

  beforeAll(async () => {
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
    repository = moduleRef.get(SELLER_ONBOARDING_REPOSITORY);
    adminToken = (await login('770000004')).token;
    driverToken = (await login('770000005')).token;
    demoSellerToken = (await login('770000003')).token;
  });

  afterAll(async () => {
    await app.close();
  });

  it('pending application: audited, admin notified via outbox, cannot publish or administer via direct API', async () => {
    const customer = await newCustomer();
    const slug = `pending-${RUN}`;
    const application = await submitAs(customer.token, slug);
    expect(application).toMatchObject({
      status: 'pending',
      slug,
      categoryId: 'cat-coffee-honey',
      sellerId: null,
      userId: customer.user.id,
    });
    expect(application.audit.map((a: { action: string }) => a.action)).toEqual([
      'submitted',
    ]);

    const me = await http()
      .get('/seller-applications/me')
      .set(bearer(customer.token))
      .expect(200);
    expect(me.body.data.id).toBe(application.id);

    // إشعار إدارة محفوظ في القاعدة عبر Outbox ومعالَج
    const admin = await prisma.user.findFirstOrThrow({
      where: { role: 'admin' },
    });
    const notification = await prisma.notification.findFirst({
      where: {
        userId: admin.id,
        type: 'seller_application_submitted',
      },
      orderBy: { seq: 'desc' },
    });
    expect(notification).toBeTruthy();
    const outbox = await prisma.outboxEvent.findFirst({
      where: { aggregateId: application.id },
    });
    expect(outbox?.status).toBe('processed');

    // تجاوز مباشر: المعلق عميل، لا منتجات بائع ولا إدارة اعتماد
    await http()
      .post('/seller/products')
      .set(bearer(customer.token))
      .send(productBody(`B9-${RUN}-PENDING`))
      .expect(403);
    await http()
      .get('/seller/products')
      .set(bearer(customer.token))
      .expect(403);
    await http()
      .get('/admin/seller-applications')
      .set(bearer(customer.token))
      .expect(403);
    await http()
      .post(`/admin/seller-applications/${application.id}/approve`)
      .set(bearer(customer.token))
      .send({})
      .expect(403);
    await http()
      .post(`/admin/seller-applications/${application.id}/approve`)
      .set(bearer(driverToken))
      .send({})
      .expect(403);
    await http().get('/seller-applications/me').expect(401);

    // طلب نشط ثانٍ لنفس المستخدم مرفوض
    const dup = await http()
      .post('/seller-applications')
      .set(bearer(customer.token))
      .send(applicationBody(`pending2-${RUN}`))
      .expect(409);
    expect(dup.body.code).toBe('SELLER_APPLICATION_EXISTS');
  });

  it('validates slug/district/category/phone and slug/name conflicts with stores and active applications', async () => {
    const customer = await newCustomer();
    const bad = async (overrides: Record<string, unknown>, code: string) => {
      const res = await http()
        .post('/seller-applications')
        .set(bearer(customer.token))
        .send(applicationBody(`valid-${RUN}`, overrides))
        .expect(400);
      expect(res.body.code).toBe(code);
    };
    await bad({ slug: 'Bad Slug!' }, 'INVALID_SLUG');
    await bad({ districtCode: 'sira' }, 'INVALID_DISTRICT');
    await bad({ categoryId: 'cat-nope' }, 'INVALID_CATEGORY');
    await bad({ contactPhone: '12345' }, 'INVALID_CONTACT_PHONE');
    await bad({ storeNameAr: 'English Only' }, 'INVALID_STORE_NAME_AR');

    // تعارض مع متجر تجريبي قائم (slug واسم مطبّع)
    const slugTaken = await http()
      .post('/seller-applications')
      .set(bearer(customer.token))
      .send(applicationBody('alnoor-demo'))
      .expect(409);
    expect(slugTaken.body.code).toBe('STORE_SLUG_TAKEN');
    const nameTaken = await http()
      .post('/seller-applications')
      .set(bearer(customer.token))
      .send(
        applicationBody(`name-conflict-${RUN}`, {
          storeNameAr: 'متجر النور التجريبي',
        }),
      )
      .expect(409);
    expect(nameTaken.body.code).toBe('STORE_NAME_TAKEN');

    // تعارض مع طلب نشط لعميل آخر
    const first = await newCustomer();
    await submitAs(first.token, `conflict-${RUN}`);
    const second = await newCustomer();
    const res = await http()
      .post('/seller-applications')
      .set(bearer(second.token))
      .send(applicationBody(`conflict-${RUN}`, { storeNameAr: 'متجر آخر تماماً' }))
      .expect(409);
    expect(res.body.code).toBe('STORE_SLUG_TAKEN');
  });

  it('pending application can be edited by owner with audit; others cannot see or edit it', async () => {
    const customer = await newCustomer();
    const other = await newCustomer();
    const application = await submitAs(customer.token, `edit-${RUN}`);

    const edited = await http()
      .patch('/seller-applications/me')
      .set(bearer(customer.token))
      .send(
        applicationBody(`edit-${RUN}`, {
          storeNameAr: 'متجر معدّل قبل القرار',
          descriptionAr: 'وصف معدّل',
        }),
      )
      .expect(200);
    expect(edited.body.data.storeNameAr).toBe('متجر معدّل قبل القرار');
    expect(
      edited.body.data.audit.map((a: { action: string }) => a.action),
    ).toEqual(['submitted', 'updated']);

    // عزل: عميل آخر لا يرى طلب غيره ولا يعدّله
    const otherMe = await http()
      .get('/seller-applications/me')
      .set(bearer(other.token))
      .expect(200);
    expect(otherMe.body.data).toBeNull();
    await http()
      .patch('/seller-applications/me')
      .set(bearer(other.token))
      .send(applicationBody(`edit-${RUN}`))
      .expect(409);

    // بعد الرفض لا تعديل للطلب القديم
    await http()
      .post(`/admin/seller-applications/${application.id}/reject`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'بيانات غير مكتملة' })
      .expect(200);
    await http()
      .patch('/seller-applications/me')
      .set(bearer(customer.token))
      .send(applicationBody(`edit-${RUN}`))
      .expect(409);
  });

  it('rejection requires documented reason, notifies applicant, and reapplying with same slug/name is allowed (policy)', async () => {
    const customer = await newCustomer();
    const slug = `reapply-${RUN}`;
    const application = await submitAs(customer.token, slug);

    await http()
      .post(`/admin/seller-applications/${application.id}/reject`)
      .set(bearer(adminToken))
      .send({})
      .expect(400);

    const rejected = await http()
      .post(`/admin/seller-applications/${application.id}/reject`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'صور المنتجات غير واضحة', reasonEn: 'Unclear photos' })
      .expect(200);
    expect(rejected.body.data).toMatchObject({
      status: 'rejected',
      decisionReasonAr: 'صور المنتجات غير واضحة',
    });
    expect(rejected.body.data.reviewedByUserId).toBeTruthy();
    expect(rejected.body.data.reviewedAt).toBeTruthy();
    expect(
      rejected.body.data.audit.map((a: { action: string }) => a.action),
    ).toEqual(['submitted', 'rejected']);

    const notification = await prisma.notification.findFirst({
      where: {
        userId: customer.user.id,
        type: 'seller_application_rejected',
      },
    });
    expect(notification?.titleAr).toContain('صور المنتجات غير واضحة');

    // المرفوض لا ينشر، ويعيد التقديم بنفس الرابط والاسم (سياسة موثقة)
    await http()
      .post('/seller/products')
      .set(bearer(customer.token))
      .send(productBody(`B9-${RUN}-REJECTED`))
      .expect(403);
    const reapplied = await submitAs(customer.token, slug);
    expect(reapplied.id).not.toBe(application.id);
    expect(reapplied.status).toBe('pending');
  });

  it('full journey: approve links store+role atomically, seller publishes, customer buys, order visible to seller only', async () => {
    const applicant = await newCustomer();
    const slug = `journey-${RUN}`;
    const application = await submitAs(applicant.token, slug);
    const approved = await approveAsAdmin(application.id);
    expect(approved.status).toBe('approved');
    expect(approved.sellerId).toBeTruthy();

    const sellerRow = await prisma.seller.findUniqueOrThrow({
      where: { id: approved.sellerId },
    });
    expect(sellerRow).toMatchObject({
      slug,
      status: 'active',
      categoryId: 'cat-coffee-honey',
      isDemo: false,
    });
    const userRow = await prisma.user.findUniqueOrThrow({
      where: { id: applicant.user.id },
    });
    expect(userRow).toMatchObject({
      role: 'seller',
      sellerId: approved.sellerId,
    });

    // الدور يسري فوراً بنفس رمز الوصول (يُقرأ من القاعدة)
    const me = await http()
      .get('/auth/me')
      .set(bearer(applicant.token))
      .expect(200);
    expect(me.body.data).toMatchObject({
      role: 'seller',
      sellerId: approved.sellerId,
    });

    const product = await http()
      .post('/seller/products')
      .set(bearer(applicant.token))
      .send(productBody(`B9-${RUN}-JOURNEY`))
      .expect(201);
    const publicProduct = await http()
      .get(`/catalog/products/${product.body.data.id}`)
      .expect(200);
    expect(publicProduct.body.data.sellerId).toBe(approved.sellerId);
    const sellers = await http().get('/catalog/sellers').expect(200);
    expect(
      sellers.body.data.some(
        (s: { id: string; slug?: string }) =>
          s.id === approved.sellerId && s.slug === slug,
      ),
    ).toBe(true);

    const buyer = await newCustomer();
    const variant = product.body.data.variants[0];
    const order = await http()
      .post('/orders')
      .set(bearer(buyer.token))
      .send({
        customerName: 'عميل الرحلة',
        phone: '771234567',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير، صنعاء',
        paymentMethod: 'cod',
        items: [
          { productId: product.body.data.id, variantId: variant.id, quantity: 1 },
        ],
      })
      .expect(201);

    const sellerOrders = await http()
      .get('/seller/orders')
      .set(bearer(applicant.token))
      .expect(200);
    expect(
      sellerOrders.body.data.some(
        (o: { id: string }) => o.id === order.body.data.id,
      ),
    ).toBe(true);

    // عزل: بائع آخر لا يرى منتج هذا البائع في إدارته ولا طلبه
    await http()
      .get(`/seller/products/${product.body.data.id}`)
      .set(bearer(demoSellerToken))
      .expect(404);
    const demoOrders = await http()
      .get('/seller/orders?pageSize=100')
      .set(bearer(demoSellerToken))
      .expect(200);
    expect(
      demoOrders.body.data.some(
        (o: { id: string }) => o.id === order.body.data.id,
      ),
    ).toBe(false);

    const notification = await prisma.notification.findFirst({
      where: {
        userId: applicant.user.id,
        type: 'seller_application_approved',
      },
    });
    expect(notification).toBeTruthy();
  });

  it('suspended seller cannot publish or be bought from (server-side, all paths); reactivation restores', async () => {
    const applicant = await newCustomer();
    const slug = `suspend-${RUN}`;
    const application = await submitAs(applicant.token, slug);
    const approved = await approveAsAdmin(application.id);
    const product = await http()
      .post('/seller/products')
      .set(bearer(applicant.token))
      .send(productBody(`B9-${RUN}-SUSPEND`))
      .expect(201);
    const variant = product.body.data.variants[0];

    await http()
      .post(`/admin/seller-applications/${application.id}/suspend`)
      .set(bearer(adminToken))
      .send({})
      .expect(400);
    const suspended = await http()
      .post(`/admin/seller-applications/${application.id}/suspend`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'شكاوى متكررة قيد التحقق' })
      .expect(200);
    expect(suspended.body.data.status).toBe('suspended');
    expect(
      (await prisma.seller.findUniqueOrThrow({
        where: { id: approved.sellerId },
      })).status,
    ).toBe('suspended');

    // لا إنشاء/نشر/تعديل مباشرة عبر API
    const blocked = await http()
      .post('/seller/products')
      .set(bearer(applicant.token))
      .send(productBody(`B9-${RUN}-SUSPEND2`))
      .expect(403);
    expect(blocked.body.code).toBe('SELLER_SUSPENDED');
    await http()
      .post(`/seller/products/${product.body.data.id}/publish`)
      .set(bearer(applicant.token))
      .send({})
      .expect(403);

    // مخفي من العام ولا يُشترى: تفاصيل وبحث وطلب مباشر وسلة
    await http().get(`/catalog/products/${product.body.data.id}`).expect(404);
    const search = await http()
      .get(`/catalog/products?sellerId=${approved.sellerId}`)
      .expect(200);
    expect(search.body.data).toHaveLength(0);
    const sellers = await http().get('/catalog/sellers').expect(200);
    expect(
      sellers.body.data.some((s: { id: string }) => s.id === approved.sellerId),
    ).toBe(false);

    const buyer = await newCustomer();
    await http()
      .post('/orders')
      .set(bearer(buyer.token))
      .send({
        customerName: 'عميل محظور الشراء',
        phone: '771234567',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير، صنعاء',
        paymentMethod: 'cod',
        items: [
          { productId: product.body.data.id, variantId: variant.id, quantity: 1 },
        ],
      })
      .expect(404);
    await http()
      .post('/cart/items')
      .set(bearer(buyer.token))
      .send({ productId: product.body.data.id, variantId: variant.id, quantity: 1 })
      .expect(404);

    const notification = await prisma.notification.findFirst({
      where: {
        userId: applicant.user.id,
        type: 'seller_application_suspended',
      },
    });
    expect(notification?.titleAr).toContain('شكاوى متكررة');

    const reactivated = await http()
      .post(`/admin/seller-applications/${application.id}/reactivate`)
      .set(bearer(adminToken))
      .send({})
      .expect(200);
    expect(reactivated.body.data.status).toBe('approved');
    expect(
      reactivated.body.data.audit.map((a: { action: string }) => a.action),
    ).toEqual(['submitted', 'approved', 'suspended', 'reactivated']);
    await http().get(`/catalog/products/${product.body.data.id}`).expect(200);
    await http()
      .post('/seller/products')
      .set(bearer(applicant.token))
      .send(productBody(`B9-${RUN}-SUSPEND3`))
      .expect(201);
  });

  it('concurrent submits and approvals: exactly one wins, one store created', async () => {
    const customer = await newCustomer();
    const slug = `race-${RUN}`;
    const submits = await Promise.all([
      http()
        .post('/seller-applications')
        .set(bearer(customer.token))
        .send(applicationBody(slug)),
      http()
        .post('/seller-applications')
        .set(bearer(customer.token))
        .send(applicationBody(slug)),
    ]);
    expect(submits.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(
      await prisma.sellerApplication.count({
        where: { userId: customer.user.id, status: 'pending' },
      }),
    ).toBe(1);
    const applicationId = submits.find((r) => r.status === 201)!.body.data.id;

    const otherA = await newCustomer();
    const otherB = await newCustomer();
    const slugRace = await Promise.all([
      http()
        .post('/seller-applications')
        .set(bearer(otherA.token))
        .send(applicationBody(`slug-race-${RUN}`, { storeNameAr: 'متجر سباق أول' })),
      http()
        .post('/seller-applications')
        .set(bearer(otherB.token))
        .send(applicationBody(`slug-race-${RUN}`, { storeNameAr: 'متجر سباق ثانٍ' })),
    ]);
    expect(slugRace.map((r) => r.status).sort()).toEqual([201, 409]);

    const approvals = await Promise.all([
      http()
        .post(`/admin/seller-applications/${applicationId}/approve`)
        .set(bearer(adminToken))
        .send({}),
      http()
        .post(`/admin/seller-applications/${applicationId}/approve`)
        .set(bearer(adminToken))
        .send({}),
    ]);
    expect(approvals.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.seller.count({ where: { slug } })).toBe(1);
    expect(
      await prisma.sellerApplicationAuditLog.count({
        where: { applicationId, action: 'approved' },
      }),
    ).toBe(1);
  });

  it.each(['afterSellerCreated', 'afterUserLinked', 'beforeOutbox'] as const)(
    'failure injected at %s during approval rolls back store, role, audit and outbox',
    async (hookPoint) => {
      const customer = await newCustomer();
      const slug = `fail-${hookPoint.toLowerCase()}-${RUN}`;
      const application = await submitAs(customer.token, slug);
      const admin = await prisma.user.findFirstOrThrow({
        where: { role: 'admin' },
      });

      await expect(
        repository.approve(application.id, admin.id, {
          [hookPoint]: () => {
            throw new Error(`injected failure at ${hookPoint}`);
          },
        }),
      ).rejects.toThrow(`injected failure at ${hookPoint}`);

      const row = await prisma.sellerApplication.findUniqueOrThrow({
        where: { id: application.id },
      });
      expect(row.status).toBe('pending');
      expect(row.sellerId).toBeNull();
      expect(await prisma.seller.count({ where: { slug } })).toBe(0);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: customer.user.id },
      });
      expect(user).toMatchObject({ role: 'customer', sellerId: null });
      expect(
        await prisma.sellerApplicationAuditLog.count({
          where: { applicationId: application.id, action: 'approved' },
        }),
      ).toBe(0);
      expect(
        await prisma.outboxEvent.count({
          where: {
            aggregateId: application.id,
            eventType: 'seller_application_approved',
          },
        }),
      ).toBe(0);

      // إعادة المحاولة تنجح مرة واحدة
      const approved = await approveAsAdmin(application.id);
      expect(approved.status).toBe('approved');
      expect(await prisma.seller.count({ where: { slug } })).toBe(1);
    },
  );

  it('database constraints reject duplicate active slug and invalid status directly', async () => {
    const customer = await newCustomer();
    const slug = `constraint-${RUN}`;
    await submitAs(customer.token, slug);
    const other = await newCustomer();
    await expect(
      prisma.sellerApplication.create({
        data: {
          id: `sapp-${randomUUID()}`,
          userId: other.user.id,
          storeNameAr: 'متجر قيد مباشر',
          slug,
          governorateCode: 'sanaa-city',
          districtCode: 'al-tahrir',
          contactPhone: '+967771234567',
          categoryId: 'cat-coffee-honey',
          status: 'pending',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE "seller_applications" SET "status" = 'bogus' WHERE "slug" = ${slug}`,
    ).rejects.toThrow();
  });

  it('admin list filters by status and invalid transitions are 409', async () => {
    const customer = await newCustomer();
    const application = await submitAs(customer.token, `list-${RUN}`);
    const pending = await http()
      .get('/admin/seller-applications?status=pending')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      pending.body.data.some((a: { id: string }) => a.id === application.id),
    ).toBe(true);
    await http()
      .get('/admin/seller-applications?status=bogus')
      .set(bearer(adminToken))
      .expect(400);
    // إيقاف معلق وإعادة تفعيل معلق انتقالان غير مسموحين
    await http()
      .post(`/admin/seller-applications/${application.id}/suspend`)
      .set(bearer(adminToken))
      .send({ reasonAr: 'سبب' })
      .expect(409);
    await http()
      .post(`/admin/seller-applications/${application.id}/reactivate`)
      .set(bearer(adminToken))
      .send({})
      .expect(409);
    await http()
      .post(`/admin/seller-applications/${randomUUID()}/approve`)
      .set(bearer(adminToken))
      .send({})
      .expect(404);
  });
});
