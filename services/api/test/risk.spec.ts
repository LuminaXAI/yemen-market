import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 35: مخاطر تشغيلية دفاعية بقواعد معلنة ضد PostgreSQL معزول.
 * إشارات من بيانات فعلية، مراجعة بشرية واعتراض وتدقيق، لا حظر أو
 * تجميد أو إلغاء تلقائي، منع ازدواج عند التزامن وإعادة التقييم،
 * صلاحيات فرعية وعزل وخصوصية وفصل تجريبي/حقيقي.
 */
describe('Operational risk signals (batch 35)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let customerToken: string;
  let sellerToken: string;
  let driverToken: string;
  let orderSeq = 0;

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

  async function makeOrder(input: {
    customerId?: string; status?: string; phone?: string;
    subtotalYer?: number; discountYer?: number; totalYer?: number;
    createdAt?: Date;
  } = {}) {
    orderSeq += 1;
    const subtotal = input.subtotalYer ?? 10000;
    return prisma.order.create({
      data: {
        id: randomUUID(),
        customerId: input.customerId ?? 'user-demo-customer',
        orderNumber: `YM-20261220-${String(9000 + orderSeq)}`,
        customerName: 'عميل اختبار مخاطر',
        phone: input.phone ?? '+967770000001',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'عنوان اختبار لا يظهر في المخاطر',
        status: input.status ?? 'delivered',
        subtotalYer: subtotal,
        discountYer: input.discountYer ?? 0,
        deliveryFeeYer: 1000,
        totalYer: input.totalYer ?? subtotal + 1000,
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      },
    });
  }

  async function evaluate(token = adminToken, scope = 'all') {
    const res = await http().post('/admin/risk/evaluate')
      .set(bearer(token)).send({ scope }).expect(201);
    return res.body.data;
  }

  async function listCases(query = '') {
    const res = await http().get(`/admin/risk/cases${query}`)
      .set(bearer(adminToken)).expect(200);
    return res.body;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    orderSeq = 0;
    adminToken = await login('770000004');
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    driverToken = await login('770000005');
  });

  afterAll(async () => { await app.close(); });

  it('قواعد معلنة وحدود مستويات ولا إجراء تلقائي، وعزل أدوار 401/403', async () => {
    await http().get('/admin/risk/rules').expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/risk/rules').set(bearer(token)).expect(403);
      await http().get('/admin/risk/cases').set(bearer(token)).expect(403);
      await http().post('/admin/risk/evaluate').set(bearer(token)).send({}).expect(403);
    }
    const res = await http().get('/admin/risk/rules').set(bearer(adminToken)).expect(200);
    const data = res.body.data;
    expect(data.automaticAction).toBe('none');
    expect(data.rules.length).toBeGreaterThanOrEqual(20);
    const types = new Set(data.rules.map((r: { entityType: string }) => r.entityType));
    expect([...types].sort()).toEqual(
      ['account', 'collection', 'coupon', 'driver', 'order', 'return', 'seller']);
    for (const rule of data.rules) {
      expect(rule.points).toBeGreaterThan(0);
      expect(rule.thresholdAr.length).toBeGreaterThan(5);
    }
    expect(data.levels.map((l: { level: string }) => l.level))
      .toEqual(['low', 'medium', 'high', 'critical']);
  });

  it('إشارات حساب وطلب من بيانات فعلية بدرجات وأسباب وخصوصية وفصل تجريبي', async () => {
    // عميل تجريبي: 4 طلبات نصفها ملغي = 30 نقطة متوسطة.
    await makeOrder({ status: 'cancelled' });
    await makeOrder({ status: 'cancelled' });
    await makeOrder({ status: 'delivered' });
    await makeOrder({ status: 'delivered' });
    // عميل حقيقي حديث: طلب عالي القيمة بهاتف مختلف وخصم كبير.
    await prisma.user.create({
      data: {
        id: 'user-risk-real', phone: '+967770000201', role: 'customer',
        isDemo: false, nameAr: 'عميل حقيقي اختبار',
      },
    });
    const big = await makeOrder({
      customerId: 'user-risk-real', status: 'pending_confirmation',
      phone: '+967770000999', subtotalYer: 400000, discountYer: 200000,
      totalYer: 201000,
    });

    const result = await evaluate();
    expect(result.automaticAction).toBe('none');
    expect(result.created).toBeGreaterThanOrEqual(2);

    const account = await listCases('?entityType=account&scope=demo');
    const demoAccount = account.data.find(
      (c: { entityId: string }) => c.entityId === 'user-demo-customer');
    expect(demoAccount.score).toBe(30);
    expect(demoAccount.level).toBe('medium');
    expect(demoAccount.isDemo).toBe(true);
    expect(demoAccount.hits[0].ruleCode).toBe('account_cancel_rate');
    expect(demoAccount.hits[0].observed).toBe(50);
    expect(demoAccount.hits[0].explanationAr).toContain('الحد');

    const orders = await listCases('?entityType=order&scope=real');
    const bigCase = orders.data.find(
      (c: { entityId: string }) => c.entityId === big.id);
    expect(bigCase.isDemo).toBe(false);
    expect(bigCase.score).toBe(25 + 20 + 15);
    expect(bigCase.level).toBe('high');
    expect(bigCase.hits.map((h: { ruleCode: string }) => h.ruleCode).sort())
      .toEqual(['order_coupon_share', 'order_high_value_new_account', 'order_phone_differs']);
    // خصوصية: لا هاتف ولا عنوان في أي استجابة مخاطر.
    const raw = JSON.stringify(orders) + JSON.stringify(account);
    expect(raw).not.toContain('770000999');
    expect(raw).not.toContain('770000001');
    expect(raw).not.toContain('عنوان اختبار');

    const summaryDemo = await http().get('/admin/risk/summary?scope=demo')
      .set(bearer(adminToken)).expect(200);
    const summaryReal = await http().get('/admin/risk/summary?scope=real')
      .set(bearer(adminToken)).expect(200);
    expect(summaryDemo.body.data.total).toBeGreaterThanOrEqual(1);
    expect(summaryReal.body.data.total).toBeGreaterThanOrEqual(1);
    expect(summaryReal.body.data.byEntityType.order).toBe(1);
  });

  it('إشارات بائع وإرجاع وكوبون وسائق وتحصيل', async () => {
    const order = await makeOrder({});
    for (let i = 0; i < 3; i += 1) {
      const disputeOrder = await makeOrder({});
      await prisma.dispute.create({
        data: {
          id: randomUUID(), orderId: disputeOrder.id,
          customerId: 'user-demo-customer', sellerId: 'seller-alnoor-demo',
          category: 'damaged', reason: 'اختبار', description: 'وصف اختبار',
          responseDueAt: new Date(Date.now() + 86400000),
        },
      });
      await prisma.returnRequest.create({
        data: {
          id: randomUUID(), orderId: order.id,
          customerId: 'user-demo-customer', sellerId: 'seller-alnoor-demo',
          reasonCategory: 'damaged', description: 'وصف إرجاع اختبار',
          policyWindowDays: 7,
        },
      });
    }
    // كوبون: 20 استخداماً مسترداً لعميل واحد خلال 24 ساعة.
    for (let i = 0; i < 20; i += 1) {
      const couponOrder = await makeOrder({
        customerId: 'user-demo-customer-2', phone: '+967770000002',
      });
      await prisma.couponRedemption.create({
        data: {
          id: randomUUID(), customerId: 'user-demo-customer-2',
          couponCode: 'FIRST10', status: 'redeemed',
          orderId: couponOrder.id, orderNumber: couponOrder.orderNumber,
          operationId: `risk-op-${i}`, discountYer: 1000,
          claimExpiresAt: new Date(Date.now() + 86400000),
          redeemedAt: new Date(),
        },
      });
    }
    // سائق: نقد غير مسوّى قديم + أسباب نقص + محاولات رمز؛ وتحصيل مرفوض.
    const old = new Date(Date.now() - 10 * 86400000);
    for (let i = 0; i < 2; i += 1) {
      const shipmentOrder = await makeOrder({});
      const shipment = await prisma.shipment.create({
        data: {
          id: randomUUID(), orderId: shipmentOrder.id, orderNumber: shipmentOrder.orderNumber,
          providerCode: 'manual', driverUserId: 'user-demo-driver',
          status: 'arrived', assignmentStatus: 'accepted', deliveryOtpHash: 'a'.repeat(64),
          deliveryOtpCiphertext: 'v1.testiv.testtag.testdata', codDueYer: 11000,
          codCollectedYer: 11000, codSettledYer: 0, codSettlementStatus: 'collected',
          codShortfallReason: 'نقص موثق اختبار', deliveryOtpAttempts: 4,
        },
      });
      await prisma.codCollection.create({
        data: {
          id: randomUUID(), shipmentId: shipment.id, orderId: shipmentOrder.id,
          driverUserId: 'user-demo-driver',
          outcome: i === 0 ? 'refused' : 'partial', amountYer: i === 0 ? 0 : 5000,
          reason: 'سبب تحصيل موثق اختبار',
          recordedByUserId: 'user-demo-driver', recordedByRole: 'driver',
          createdAt: old,
        },
      });
    }

    await evaluate();
    const all = await listCases('?pageSize=100');
    const byType = (type: string) => all.data.filter(
      (c: { entityType: string }) => c.entityType === type);

    const seller = byType('seller')[0];
    expect(seller.score).toBe(25 + 25);
    expect(seller.hits.map((h: { ruleCode: string }) => h.ruleCode).sort())
      .toEqual(['seller_dispute_rate', 'seller_return_rate']);

    const coupon = byType('coupon')[0];
    expect(coupon.entityId).toBe('FIRST10');
    expect(coupon.score).toBe(25 + 15);

    const driver = byType('driver')[0];
    expect(driver.score).toBe(30 + 25 + 20);
    expect(driver.level).toBe('high');

    const collection = byType('collection')
      .find((c: { hits: Array<{ ruleCode: string }> }) =>
        c.hits.some((h) => h.ruleCode === 'collection_refused'));
    expect(collection).toBeTruthy();

    const ret = byType('return')[0];
    expect(ret.hits.map((h: { ruleCode: string }) => h.ruleCode))
      .toContain('return_repeat_customer');
  });

  it('مراجعة وقرار بشري واعتراض وإعادة فتح وتدقيق بلا أي أثر تلقائي', async () => {
    await makeOrder({ status: 'cancelled' });
    await makeOrder({ status: 'cancelled' });
    await makeOrder({});
    await makeOrder({});
    await evaluate();
    const listed = await listCases('?entityType=account');
    const riskCase = listed.data[0];

    // قرار بلا سبب مرفوض، وانتقال غير صالح مرفوض.
    await http().post(`/admin/risk/cases/${riskCase.id}/decide`)
      .set(bearer(adminToken)).send({ decision: 'confirmed_risk' }).expect(400);
    await http().post(`/admin/risk/cases/${riskCase.id}/appeal`)
      .set(bearer(adminToken)).send({ reason: 'اعتراض مبكر' }).expect(409);

    const review = await http().post(`/admin/risk/cases/${riskCase.id}/review`)
      .set(bearer(adminToken)).send({ expectedVersion: riskCase.version }).expect(201);
    expect(review.body.data.status).toBe('under_review');
    expect(review.body.data.assignedToUserId).toBe('user-demo-admin');

    const decided = await http().post(`/admin/risk/cases/${riskCase.id}/decide`)
      .set(bearer(adminToken))
      .send({ decision: 'confirmed_risk', reason: 'راجعت الطلبات الملغاة يدوياً' })
      .expect(201);
    expect(decided.body.data.status).toBe('confirmed_risk');
    expect(decided.body.data.automaticAction).toBe('none');
    // لا حظر ولا تعطيل حساب ولا إلغاء طلب بناء على الدرجة/القرار.
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: 'user-demo-customer' },
    });
    expect(user.accountStatus).toBe('active');
    expect(await prisma.order.count({ where: { status: 'delivered' } })).toBe(2);

    // إعادة تقييم بنفس البيانات لا تفتح المحسوم.
    await evaluate();
    let current = await http().get(`/admin/risk/cases/${riskCase.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(current.body.data.status).toBe('confirmed_risk');

    // اعتراض ثم مراجعة ثم إيجابي كاذب.
    const appealed = await http().post(`/admin/risk/cases/${riskCase.id}/appeal`)
      .set(bearer(adminToken))
      .send({ reason: 'العميل أوضح أن الإلغاء بسبب نفاد مخزون' }).expect(201);
    expect(appealed.body.data.status).toBe('appealed');
    await http().post(`/admin/risk/cases/${riskCase.id}/review`)
      .set(bearer(adminToken)).send({}).expect(201);
    const cleared = await http().post(`/admin/risk/cases/${riskCase.id}/decide`)
      .set(bearer(adminToken))
      .send({ decision: 'false_positive', reason: 'اعتراض مقبول بعد فحص الأسباب' })
      .expect(201);
    expect(cleared.body.data.status).toBe('false_positive');

    // قاعدة جديدة بعد الحسم تعيد الفتح وتُدقَّق.
    const order = await makeOrder({});
    for (let i = 0; i < 3; i += 1) {
      const disputeOrder = await makeOrder({});
      await prisma.dispute.create({
        data: {
          id: randomUUID(), orderId: disputeOrder.id,
          customerId: 'user-demo-customer', sellerId: 'seller-alnoor-demo',
          category: 'damaged', reason: 'اختبار', description: 'وصف',
          responseDueAt: new Date(Date.now() + 86400000),
        },
      });
    }
    const reeval = await evaluate();
    expect(reeval.reopened).toBeGreaterThanOrEqual(1);
    current = await http().get(`/admin/risk/cases/${riskCase.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(current.body.data.status).toBe('open');
    // نسبة الإلغاء خفّت بطلبات المنازعات فزالت قاعدتها، وبقيت قاعدة
    // المنازعات الجديدة وحدها — الدرجة تعكس البيانات الفعلية لا التاريخ.
    expect(current.body.data.score).toBe(20);

    const audit = await http().get(`/admin/risk/cases/${riskCase.id}/audit`)
      .set(bearer(adminToken)).expect(200);
    const actions = audit.body.data.map((a: { action: string }) => a.action);
    expect(actions).toContain('case_opened');
    expect(actions).toContain('review_started');
    expect(actions).toContain('decision_confirmed_risk');
    expect(actions).toContain('appeal_recorded');
    expect(actions).toContain('decision_false_positive');
    expect(actions).toContain('reopened_by_reevaluation');
    // التدقيق الموحد يرى مصدر risk.
    const unified = await http().get('/admin/audit?source=risk')
      .set(bearer(adminToken)).expect(200);
    expect(unified.body.data.length).toBeGreaterThan(0);
    expect(unified.body.data[0].source).toBe('risk');
  });

  it('تزامن التقييم والقرار بلا ازدواج وإصدار متعارض 409', async () => {
    await makeOrder({ status: 'cancelled' });
    await makeOrder({ status: 'cancelled' });
    await makeOrder({});
    await makeOrder({});
    const results = await Promise.all([
      evaluate(), evaluate(), evaluate(), evaluate(), evaluate(),
    ]);
    expect(results.reduce((sum, r) => sum + r.created, 0)).toBe(1);
    expect(await prisma.riskCase.count()).toBe(1);
    const row = await prisma.riskCase.findFirstOrThrow();
    expect(row.evaluationCount).toBe(5);

    const decide = () => http().post(`/admin/risk/cases/${row.id}/decide`)
      .set(bearer(adminToken))
      .send({
        decision: 'dismissed', reason: 'قرار متزامن اختبار',
        expectedVersion: row.version,
      });
    const [a, b] = await Promise.all([decide(), decide()]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const after = await prisma.riskCase.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.status).toBe('dismissed');
    expect(await prisma.riskAuditLog.count({
      where: { caseId: row.id, action: 'decision_dismissed' },
    })).toBe(1);
  });

  it('صلاحيات فرعية: عمليات تقيّم ولا تحسم، مالية تحسم، دعم يعترض، تقارير ممنوعة', async () => {
    await makeOrder({ status: 'cancelled' });
    await makeOrder({ status: 'cancelled' });
    await makeOrder({});
    await makeOrder({});
    const operations = await inviteAndLogin('770000101', 'operations');
    const finance = await inviteAndLogin('770000102', 'finance');
    const support = await inviteAndLogin('770000103', 'support');
    const readonly = await inviteAndLogin('770000104', 'readonly');

    await evaluate(operations);
    const listed = await listCases('?entityType=account');
    const riskCase = listed.data[0];

    await http().post(`/admin/risk/cases/${riskCase.id}/decide`)
      .set(bearer(operations))
      .send({ decision: 'dismissed', reason: 'محاولة عمليات' }).expect(403);
    await http().get('/admin/risk/cases').set(bearer(readonly)).expect(403);
    await http().post('/admin/risk/evaluate').set(bearer(readonly))
      .send({}).expect(403);

    await http().post(`/admin/risk/cases/${riskCase.id}/decide`)
      .set(bearer(finance))
      .send({ decision: 'confirmed_risk', reason: 'حسم مالية موثق' }).expect(201);
    await http().post(`/admin/risk/cases/${riskCase.id}/decide`)
      .set(bearer(support))
      .send({ decision: 'dismissed', reason: 'محاولة دعم' }).expect(403);
    await http().post(`/admin/risk/cases/${riskCase.id}/appeal`)
      .set(bearer(support))
      .send({ reason: 'اعتراض وصل عبر الدعم' }).expect(201);
  });

  it('نطاق تجريبي فقط لا ينشئ حالات حقيقية، وإشارة زالت تُغلق وتُدقَّق', async () => {
    await prisma.user.create({
      data: {
        id: 'user-risk-real-2', phone: '+967770000202', role: 'customer',
        isDemo: false,
      },
    });
    for (let i = 0; i < 2; i += 1) {
      await makeOrder({ customerId: 'user-risk-real-2', status: 'cancelled', phone: '+967770000202' });
      await makeOrder({ customerId: 'user-risk-real-2', status: 'delivered', phone: '+967770000202' });
    }
    await evaluate(adminToken, 'demo');
    expect(await prisma.riskCase.count({ where: { isDemo: false } })).toBe(0);
    await evaluate(adminToken, 'real');
    const real = await prisma.riskCase.findFirstOrThrow({ where: { isDemo: false } });
    expect(real.score).toBe(30);

    // زوال الإشارة: الملغي صار مسلّماً في بيانات الاختبار.
    await prisma.order.updateMany({
      where: { customerId: 'user-risk-real-2', status: 'cancelled' },
      data: { status: 'delivered' },
    });
    const result = await evaluate(adminToken, 'real');
    expect(result.cleared).toBeGreaterThanOrEqual(1);
    const after = await prisma.riskCase.findUniqueOrThrow({ where: { id: real.id } });
    expect(after.score).toBe(0);
    expect(after.status).toBe('closed');
    expect(await prisma.riskAuditLog.count({
      where: { caseId: real.id, action: 'signals_cleared' },
    })).toBe(1);
  });

  it('تنبيه داخلي لحالة عالية بلا تكرار عند إعادة التقييم وفلاتر وترقيم', async () => {
    await prisma.user.create({
      data: {
        id: 'user-risk-alert', phone: '+967770000203', role: 'customer',
        isDemo: false,
      },
    });
    await makeOrder({
      customerId: 'user-risk-alert', status: 'pending_confirmation',
      phone: '+967770000998', subtotalYer: 400000, discountYer: 200000,
      totalYer: 201000,
    });
    const first = await evaluate();
    expect(first.alerts).toBeGreaterThanOrEqual(1);
    const countAfterFirst = await prisma.notification.count({
      where: { type: 'risk_case_alert' },
    });
    expect(countAfterFirst).toBeGreaterThanOrEqual(1);
    const note = await prisma.notification.findFirstOrThrow({
      where: { type: 'risk_case_alert' },
    });
    expect(note.linkPath).toBe('/risk');
    expect(JSON.stringify(note)).not.toContain('770000998');

    await evaluate();
    expect(await prisma.notification.count({
      where: { type: 'risk_case_alert' },
    })).toBe(countAfterFirst);

    const page = await listCases('?page=1&pageSize=1&minScore=60');
    expect(page.data).toHaveLength(1);
    expect(page.meta.total).toBeGreaterThanOrEqual(1);
    await http().get('/admin/risk/cases?bogus=1').set(bearer(adminToken)).expect(400);
    await http().get('/admin/risk/cases?level=extreme').set(bearer(adminToken)).expect(400);
    await http().get('/admin/risk/cases/not-found').set(bearer(adminToken)).expect(404);
    await http().post('/admin/risk/evaluate').set(bearer(adminToken))
      .send({ scope: 'everything' }).expect(400);
  });
});
