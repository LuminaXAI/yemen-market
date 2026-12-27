import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { requiredPermission } from '../src/auth/permissions';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 56: أسئلة المنتج قبل الشراء وإجابات البائع ضد
 * PostgreSQL معزول — سؤال على منشور لبائع نشط (حتى مع إغلاق
 * مؤقت)، منع تواصل/HTML/سبام، تعديل/حذف قبل الإجابة فقط،
 * عزل بائع/عميل وخصوصية اسم عرض آمن، إجابة وتعديلها بإصدار
 * وعدم تكرار وتزامن إجابتين، عام مجاب فقط ببحث وترقيم،
 * بلاغات وإشراف إدارة بصلاحيات مصنفة وإخفاء/استعادة،
 * أرشفة/إيقاف بعد السؤال، إشعارات Outbox وتدقيق موحد،
 * وحقن فشل منتصف معاملة يرجع بكل شيء.
 */
const PHONES = {
  customer: '770000001', customer2: '770000002', seller: '770000003',
  seller2: '770000006', admin: '770000004', driver: '770000005',
};

describe('Product questions before purchase (batch 56)', () => {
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
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  let seq = 0;
  async function createProduct(role = 'seller', status = 'published') {
    seq++;
    const sku = `B56-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const res = await http().post('/seller/products').set(as(role)).send({
      sku, categoryId: 'cat-food', nameAr: `منتج أسئلة ${seq}`,
      nameEn: `Question Product ${seq}`, descriptionAr: 'وصف تجريبي موسوم',
      priceYer: 15000, status, lowStockThreshold: 1,
      variants: [{
        sku: `${sku}-V1`, nameAr: 'عبوة واحدة', nameEn: 'One pack',
        priceDeltaYer: 0, stock: 5, attributes: {},
      }],
      tags: [], images: [],
    }).expect(201);
    return res.body.data;
  }

  function ask(productId: string, text: string, extra: object = {}, role = 'customer') {
    return http().post('/customer/product-questions').set(as(role))
      .send({ productId, questionText: text, ...extra });
  }

  async function askOk(productId: string, text: string, extra: object = {}, role = 'customer') {
    const res = await ask(productId, text, extra, role).expect(201);
    return res.body.data;
  }

  async function answerOk(id: string, text: string, extra: object = {}, role = 'seller') {
    const res = await http().post(`/seller/product-questions/${id}/answer`)
      .set(as(role)).send({ answerText: text, ...extra }).expect(201);
    return res.body.data;
  }

  it('ask during temporary closure, seller answers, public sees answered only, audit and outbox', async () => {
    const product = await createProduct();
    // إغلاق مؤقت نشط لا يمنع السؤال (ليس شراءً).
    await http().post('/seller/store-closure').set(as('seller')).send({
      endsAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
      messageAr: 'إجازة قصيرة',
    }).expect(201);

    const q = await askOk(product.id, 'هل العبوة تكفي شهراً كاملاً؟');
    expect(q.status).toBe('pending');
    expect(q.answerText).toBeNull();

    // المعلّق لا يظهر عاماً.
    const pub0 = await http().get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub0.body.data.answeredCount).toBe(0);
    expect(pub0.body.data.questions).toHaveLength(0);

    // البائع يراه باسم عرض آمن فقط: لا هاتف ولا معرّف عميل.
    const sellerList = await http().get('/seller/product-questions').set(as('seller')).expect(200);
    expect(sellerList.body.data.pendingCount).toBe(1);
    const seen = sellerList.body.data.items[0];
    expect(seen.id).toBe(q.id);
    expect(seen.customerId).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain('770000001');
    expect(seen.customerDisplayName).toBeTruthy();
    expect(String(seen.customerDisplayName)).not.toContain(' ');

    const answered = await answerOk(q.id, 'نعم، تكفي شهراً للاستخدام اليومي المعتاد');
    expect(answered.status).toBe('answered');
    expect(answered.answeredAt).toBeTruthy();

    const pub = await http().get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub.body.data.answeredCount).toBe(1);
    expect(pub.body.data.questions[0].questionText).toContain('تكفي شهراً');
    expect(pub.body.data.questions[0].answerText).toContain('تكفي شهراً للاستخدام');
    expect(pub.body.data.questions[0].customerId).toBeUndefined();
    expect(JSON.stringify(pub.body)).not.toContain('770000001');

    // تعديل إجابة البائع بتاريخ وعدّاد، والعام يرى الجديد.
    const edited = await http().patch(`/seller/product-questions/${q.id}/answer`)
      .set(as('seller'))
      .send({ answerText: 'تكفي نحو شهر، وتختلف بحسب الاستخدام', expectedVersion: answered.version })
      .expect(200);
    expect(edited.body.data.answerEditedCount).toBe(1);
    const pub2 = await http().get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub2.body.data.questions[0].answerText).toContain('نحو شهر');

    // تدقيق خاص وموحد وإشعارا بائع/عميل داخليان بلا FCM مدّعى.
    const actions = await prisma.productQuestionAuditLog.findMany({
      where: { questionId: q.id }, orderBy: { seq: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'question_created', 'answer_created', 'answer_edited',
    ]);
    const unified = await http()
      .get('/admin/audit?source=product_question&pageSize=50')
      .set(as('admin')).expect(200);
    expect(JSON.stringify(unified.body)).toContain('answer_created');
    const outbox = await prisma.outboxEvent.findMany({
      where: { aggregateType: 'product_question', aggregateId: q.id },
    });
    expect(outbox.map((o) => o.eventType).sort()).toEqual([
      'product_question_answer_edited', 'product_question_answered',
      'product_question_created',
    ]);
    for (const o of outbox) {
      expect((o.payload as any).fcmStatus).toBe('not_configured');
      expect((o.payload as any).channel).toBe('in_app');
    }
    expect(outbox.find((o) => o.eventType === 'product_question_created')
      ?.recipientRole).toBe('seller');
    expect(outbox.find((o) => o.eventType === 'product_question_answered')
      ?.recipientRole).toBe('customer');
  });

  it('rejects contact info, HTML, bad lengths, unknown fields and non-public products', async () => {
    const product = await createProduct();
    const draft = await createProduct('seller', 'draft');
    for (const text of [
      'راسلني على test@example.com للسعر',
      'اتصل بي 770123456 بسرعة',
      'رقمي ٧٧٠١٢٣٤٥٦ واتساب',
      'شاهد https://example.com/product',
      'زر www.example.com الآن',
      'حسابي @my_shop_name للطلب',
      '<b>هل يوجد توصيل؟</b>',
    ]) {
      const res = await ask(product.id, text);
      expect(res.status).toBe(400);
    }
    await ask(product.id, '؟').expect(400);
    await ask(product.id, 'س'.repeat(501)).expect(400);
    await http().post('/customer/product-questions').set(as('customer'))
      .send({ productId: product.id, questionText: 'سؤال صالح؟', phone: '770000001' })
      .expect(400);
    // مسودة وغير موجود: 404 بلا كشف.
    await ask(draft.id, 'هل هذا متاح؟').expect(404);
    await ask('no-such-product', 'هل هذا متاح؟').expect(404);
    await http().get(`/catalog/products/${draft.id}/questions`).expect(404);
    expect(await prisma.productQuestion.count()).toBe(0);

    // إجابة ببيانات تواصل مرفوضة أيضاً، والسعر الطويل المشروع يمر.
    const q = await askOk(product.id, 'هل السعر 1000000 ريال نهائي؟');
    await http().post(`/seller/product-questions/${q.id}/answer`)
      .set(as('seller')).send({ answerText: 'كلمني 770123456' }).expect(400);
    await http().post(`/seller/product-questions/${q.id}/answer`)
      .set(as('seller')).send({ answerText: '<i>نعم</i> نهائي' }).expect(400);
    const ok = await answerOk(q.id, 'نعم، السعر نهائي داخل صنعاء');
    expect(ok.status).toBe('answered');
  });

  it('customer edits and deletes only before answer; duplicates and pending limit blocked', async () => {
    const product = await createProduct();
    const q = await askOk(product.id, 'ما مدة الصلاحية؟');
    const edited = await http().patch(`/customer/product-questions/${q.id}`)
      .set(as('customer'))
      .send({ questionText: 'ما مدة صلاحية العبوة بعد الفتح؟', expectedVersion: q.version })
      .expect(200);
    expect(edited.body.data.questionEditedCount).toBe(1);
    // إصدار قديم مرفوض.
    await http().patch(`/customer/product-questions/${q.id}`)
      .set(as('customer'))
      .send({ questionText: 'صياغة أخرى؟', expectedVersion: q.version })
      .expect(409);
    // عميل آخر لا يعدل ولا يحذف (404).
    await http().patch(`/customer/product-questions/${q.id}`)
      .set(as('customer2')).send({ questionText: 'عبث؟' }).expect(404);
    await http().delete(`/customer/product-questions/${q.id}`)
      .set(as('customer2')).send({}).expect(404);
    // تكرار نفس السؤال مرفوض.
    await ask(product.id, 'ما مدة صلاحية العبوة بعد الفتح؟').expect(409);

    await answerOk(q.id, 'ثلاثة أشهر بعد الفتح');
    await http().patch(`/customer/product-questions/${q.id}`)
      .set(as('customer')).send({ questionText: 'تعديل بعد إجابة؟' }).expect(409);
    await http().delete(`/customer/product-questions/${q.id}`)
      .set(as('customer')).send({}).expect(409);

    // حذف معلّق من صاحبه، وإعادة حذف عديمة الأثر، ولا يراه البائع.
    const q2 = await askOk(product.id, 'هل يوجد لون آخر؟');
    const del = await http().delete(`/customer/product-questions/${q2.id}`)
      .set(as('customer')).send({}).expect(200);
    expect(del.body.data.status).toBe('deleted');
    const del2 = await http().delete(`/customer/product-questions/${q2.id}`)
      .set(as('customer')).send({}).expect(200);
    expect(del2.body.data.replayed).toBe(true);
    const sellerList = await http().get('/seller/product-questions').set(as('seller')).expect(200);
    expect(sellerList.body.data.items.map((i: any) => i.id)).not.toContain(q2.id);
    const mine = await http().get('/customer/product-questions').set(as('customer')).expect(200);
    expect(mine.body.data.items.map((i: any) => i.id)).not.toContain(q2.id);
    expect(mine.body.data.pendingCount).toBe(0);

    // حد المعلّق على منتج واحد: 3.
    const p2 = await createProduct();
    await askOk(p2.id, 'سؤال أول عن هذا؟');
    await askOk(p2.id, 'سؤال ثانٍ عن هذا؟');
    await askOk(p2.id, 'سؤال ثالث عن هذا؟');
    await ask(p2.id, 'سؤال رابع عن هذا؟').expect(409);
  });

  it('idempotent create and answer replays have no second effect; key reuse conflicts', async () => {
    const product = await createProduct();
    const body = {
      productId: product.id, questionText: 'هل التوصيل داخل صنعاء؟',
      idempotencyKey: 'b56-ask-key-0001',
    };
    const first = await http().post('/customer/product-questions')
      .set(as('customer')).send(body).expect(201);
    const replay = await http().post('/customer/product-questions')
      .set(as('customer')).send(body).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.data.replayed).toBe(true);
    expect(await prisma.productQuestion.count()).toBe(1);
    expect(await prisma.productQuestionAuditLog.count({
      where: { action: 'question_created' },
    })).toBe(1);
    await http().post('/customer/product-questions').set(as('customer'))
      .send({ ...body, questionText: 'سؤال مختلف تماماً؟' }).expect(409);

    const answerBody = {
      answerText: 'نعم، داخل صنعاء', idempotencyKey: 'b56-answer-key-1',
    };
    const a1 = await http()
      .post(`/seller/product-questions/${first.body.data.id}/answer`)
      .set(as('seller')).send(answerBody).expect(201);
    const a2 = await http()
      .post(`/seller/product-questions/${first.body.data.id}/answer`)
      .set(as('seller')).send(answerBody).expect(201);
    expect(a2.body.data.replayed).toBe(true);
    expect(a2.body.data.version).toBe(a1.body.data.version);
    await http().post(`/seller/product-questions/${first.body.data.id}/answer`)
      .set(as('seller'))
      .send({ answerText: 'إجابة مختلفة', idempotencyKey: 'b56-answer-key-1' })
      .expect(409);
    // إجابة ثانية بمفتاح جديد: تعارض صريح لا استبدال صامت.
    await http().post(`/seller/product-questions/${first.body.data.id}/answer`)
      .set(as('seller')).send({ answerText: 'إجابة ثانية' }).expect(409);
    expect(await prisma.productQuestionAuditLog.count({
      where: { action: 'answer_created' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'product_question_answered' },
    })).toBe(1);
  });

  it('concurrent answers: one wins, other conflicts or replays by key, nothing duplicated', async () => {
    const product = await createProduct();
    const q = await askOk(product.id, 'هل المنتج أصلي؟');
    const results = await Promise.all([
      http().post(`/seller/product-questions/${q.id}/answer`).set(as('seller'))
        .send({ answerText: 'أصلي مع ضمان المتجر', idempotencyKey: 'b56-race-key-a1' }),
      http().post(`/seller/product-questions/${q.id}/answer`).set(as('seller'))
        .send({ answerText: 'أصلي ومختوم', idempotencyKey: 'b56-race-key-b1' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const row = await prisma.productQuestion.findUniqueOrThrow({ where: { id: q.id } });
    expect(row.status).toBe('answered');
    expect(row.version).toBe(1);
    expect(await prisma.productQuestionAuditLog.count({
      where: { questionId: q.id, action: 'answer_created' },
    })).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: q.id, eventType: 'product_question_answered' },
    })).toBe(1);

    // نفس المفتاح والنص تزامناً: كلاهما ينجح بسجل واحد.
    const q2 = await askOk(product.id, 'هل توجد عبوة أكبر؟');
    const same = {
      answerText: 'توجد عبوة أكبر قريباً', idempotencyKey: 'b56-race-same-1',
    };
    const both = await Promise.all([
      http().post(`/seller/product-questions/${q2.id}/answer`).set(as('seller')).send(same),
      http().post(`/seller/product-questions/${q2.id}/answer`).set(as('seller')).send(same),
    ]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await prisma.productQuestionAuditLog.count({
      where: { questionId: q2.id, action: 'answer_created' },
    })).toBe(1);
  });

  it('isolation across sellers, customers, driver and staff permissions', async () => {
    const product = await createProduct();
    const q = await askOk(product.id, 'سؤال للبائع الأول فقط؟');
    const otherSeller = await http().get('/seller/product-questions')
      .set(as('seller2')).expect(200);
    expect(otherSeller.body.data.total).toBe(0);
    await http().post(`/seller/product-questions/${q.id}/answer`)
      .set(as('seller2')).send({ answerText: 'أنا بائع آخر' }).expect(404);
    await http().get('/seller/product-questions').set(as('customer')).expect(403);
    await ask(product.id, 'بائع يسأل؟', {}, 'seller').expect(403);
    await http().post(`/product-questions/${q.id}/report`).set(as('driver'))
      .send({ category: 'spam', details: 'بلاغ سائق' }).expect(403);
    await http().get('/customer/product-questions').set(as('seller')).expect(403);

    expect(requiredPermission('GET', '/admin/product-questions'))
      .toEqual({ permission: 'support:read', shared: false });
    expect(requiredPermission('POST', '/admin/product-questions/x/hide'))
      .toEqual({ permission: 'support:write', shared: false });
    expect(requiredPermission('POST', '/admin/product-question-reports/x/action'))
      .toEqual({ permission: 'support:write', shared: false });

    // موظف دعم يقرأ ويخفي؛ تقارير قراءة فقط لا يصل.
    for (const [role, phone] of [['support', '770000201'], ['readonly', '770000202']] as const) {
      await prisma.user.create({
        data: {
          id: `user-b56-${role}`, phone: `+967${phone}`,
          nameAr: `موظف ${role}`, role: 'admin', adminRole: role,
          adminStatus: 'active', isDemo: true,
        },
      });
      tokens[role] = await login(phone);
    }
    await http().get('/admin/product-questions').set(as('support')).expect(200);
    await http().get('/admin/product-questions').set(as('readonly')).expect(403);
    await http().post(`/admin/product-questions/${q.id}/hide`).set(as('readonly'))
      .send({ reason: 'محاولة بلا صلاحية' }).expect(403);
    await http().get('/admin/product-questions').set(as('customer')).expect(403);
  });

  it('admin hide and restore keep prior state; hidden blocks answer edits', async () => {
    const product = await createProduct();
    const pending = await askOk(product.id, 'سؤال معلّق سيُخفى؟');
    const answeredQ = await askOk(product.id, 'سؤال مجاب سيُخفى؟');
    await answerOk(answeredQ.id, 'إجابة ظاهرة أولاً');

    await http().post(`/admin/product-questions/${answeredQ.id}/hide`)
      .set(as('admin')).send({}).expect(400);
    const hidden = await http().post(`/admin/product-questions/${answeredQ.id}/hide`)
      .set(as('admin')).send({ reason: 'محتوى مخالف لسياسة الأسئلة' }).expect(200);
    expect(hidden.body.data.status).toBe('hidden');
    expect(hidden.body.data.hiddenFromStatus).toBe('answered');
    await http().post(`/admin/product-questions/${answeredQ.id}/hide`)
      .set(as('admin')).send({ reason: 'إخفاء مكرر' }).expect(409);

    const pub = await http().get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub.body.data.answeredCount).toBe(0);
    const mine = await http().get('/customer/product-questions?status=hidden')
      .set(as('customer')).expect(200);
    expect(mine.body.data.items[0].hiddenReason).toContain('مخالف');
    await http().patch(`/seller/product-questions/${answeredQ.id}/answer`)
      .set(as('seller')).send({ answerText: 'تعديل أثناء إخفاء' }).expect(409);

    const restored = await http()
      .post(`/admin/product-questions/${answeredQ.id}/restore`)
      .set(as('admin')).send({ reason: 'رُوجع وتبيّن سلامته' }).expect(200);
    expect(restored.body.data.status).toBe('answered');
    const pub2 = await http().get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub2.body.data.answeredCount).toBe(1);

    // إخفاء معلّق ثم استعادته يرجع معلّقاً قابلاً للإجابة.
    await http().post(`/admin/product-questions/${pending.id}/hide`)
      .set(as('admin')).send({ reason: 'فحص مؤقت' }).expect(200);
    await http().post(`/seller/product-questions/${pending.id}/answer`)
      .set(as('seller')).send({ answerText: 'إجابة أثناء إخفاء' }).expect(409);
    const back = await http().post(`/admin/product-questions/${pending.id}/restore`)
      .set(as('admin')).send({ reason: 'انتهى الفحص' }).expect(200);
    expect(back.body.data.status).toBe('pending');
    await answerOk(pending.id, 'إجابة بعد الاستعادة');
  });

  it('reports by customer and seller do not hide alone; admin action hides, dismiss keeps', async () => {
    const product = await createProduct();
    const q = await askOk(product.id, 'سؤال سيُبلَّغ عنه؟');
    await answerOk(q.id, 'إجابة عادية');
    // عميل آخر يبلّغ عن مجاب عام؛ التكرار مرفوض؛ لا إخفاء تلقائي.
    const rep = await http().post(`/product-questions/${q.id}/report`)
      .set(as('customer2'))
      .send({ category: 'abusive', details: 'فيه إساءة في الصياغة' }).expect(201);
    await http().post(`/product-questions/${q.id}/report`).set(as('customer2'))
      .send({ category: 'spam', details: 'بلاغ مكرر' }).expect(409);
    let pub = await http().get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub.body.data.answeredCount).toBe(1);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'product_question_reported', recipientRole: 'admin' },
    })).toBeGreaterThan(0);

    const decided = await http()
      .post(`/admin/product-question-reports/${rep.body.data.id}/action`)
      .set(as('admin')).send({ reason: 'ثبتت المخالفة' }).expect(200);
    expect(decided.body.data.status).toBe('actioned');
    expect(decided.body.data.question.status).toBe('hidden');
    pub = await http().get(`/catalog/products/${product.id}/questions`).expect(200);
    expect(pub.body.data.answeredCount).toBe(0);
    await http().post(`/admin/product-question-reports/${rep.body.data.id}/dismiss`)
      .set(as('admin')).send({ reason: 'حسم مكرر' }).expect(409);

    // بائع يبلّغ عن سؤال منتجه المعلّق، والإدارة ترفض البلاغ فيبقى.
    const q2 = await askOk(product.id, 'سؤال ثانٍ للبلاغ؟', {}, 'customer2');
    const rep2 = await http().post(`/product-questions/${q2.id}/report`)
      .set(as('seller'))
      .send({ category: 'spam', details: 'تكرار مزعج من نفس الحساب' }).expect(201);
    const dismissed = await http()
      .post(`/admin/product-question-reports/${rep2.body.data.id}/dismiss`)
      .set(as('admin')).send({ reason: 'سؤال مشروع لا سبام فيه' }).expect(200);
    expect(dismissed.body.data.question.status).toBe('pending');
    // بائع آخر لا يبلّغ عن سؤال ليس له؛ وعميل لا يبلّغ عن معلّق غيره.
    await http().post(`/product-questions/${q2.id}/report`).set(as('seller2'))
      .send({ category: 'spam', details: 'ليس منتجي' }).expect(404);
    await http().post(`/product-questions/${q2.id}/report`).set(as('customer'))
      .send({ category: 'spam', details: 'معلّق غيري' }).expect(404);
    const reports = await http().get('/admin/product-question-reports?status=open')
      .set(as('admin')).expect(200);
    expect(reports.body.data.total).toBe(0);
  });

  it('archived, suspended product or suspended seller after question hides public and blocks answers', async () => {
    const product = await createProduct();
    const answeredQ = await askOk(product.id, 'سؤال أُجيب قبل الأرشفة؟');
    await answerOk(answeredQ.id, 'إجابة قبل الأرشفة');
    const pendingQ = await askOk(product.id, 'سؤال معلّق قبل الأرشفة؟');
    await prisma.product.update({
      where: { id: product.id },
      data: { status: 'draft', archivedAt: new Date() },
    });
    await http().get(`/catalog/products/${product.id}/questions`).expect(404);
    const blocked = await http().post(`/seller/product-questions/${pendingQ.id}/answer`)
      .set(as('seller')).send({ answerText: 'إجابة بعد أرشفة' }).expect(409);
    expect(blocked.body.code ?? blocked.body.data?.code ?? JSON.stringify(blocked.body))
      .toContain('PRODUCT_NOT_ANSWERABLE');
    // التاريخ باقٍ للعميل والبائع والإدارة.
    const mine = await http().get('/customer/product-questions').set(as('customer')).expect(200);
    expect(mine.body.data.total).toBe(2);
    const adminList = await http().get('/admin/product-questions').set(as('admin')).expect(200);
    expect(adminList.body.data.total).toBe(2);

    // بائع موقوف بعد سؤال: لا إجابة ولا عام.
    const p2 = await createProduct('seller2');
    const q2 = await askOk(p2.id, 'سؤال لبائع سيُوقف؟');
    await prisma.seller.update({
      where: { id: p2.sellerId }, data: { status: 'suspended' },
    });
    await http().get(`/catalog/products/${p2.id}/questions`).expect(404);
    await http().post(`/seller/product-questions/${q2.id}/answer`)
      .set(as('seller2')).send({ answerText: 'إجابة موقوف' }).expect(409);
    await ask(p2.id, 'سؤال جديد لموقوف؟').expect(404);
  });

  it('public search, sort and pagination over answered questions', async () => {
    const product = await createProduct();
    const texts = [
      'هل يوجد ضمان استبدال؟', 'ما وزن العبوة؟', 'هل الضمان يشمل الكسر؟',
    ];
    for (const [i, text] of texts.entries()) {
      const q = await askOk(product.id, text, {}, i === 1 ? 'customer2' : 'customer');
      await answerOk(q.id, `إجابة رقم ${i + 1} عن المنتج`);
    }
    const all = await http()
      .get(`/catalog/products/${product.id}/questions?pageSize=2&page=1`).expect(200);
    expect(all.body.data.total).toBe(3);
    expect(all.body.data.totalPages).toBe(2);
    expect(all.body.data.questions).toHaveLength(2);
    expect(all.body.data.questions[0].questionText).toContain('الكسر');
    const page2 = await http()
      .get(`/catalog/products/${product.id}/questions?pageSize=2&page=2`).expect(200);
    expect(page2.body.data.questions).toHaveLength(1);
    const oldest = await http()
      .get(`/catalog/products/${product.id}/questions?sort=oldest`).expect(200);
    expect(oldest.body.data.questions[0].questionText).toContain('ضمان استبدال');
    const search = await http()
      .get(`/catalog/products/${product.id}/questions?q=${encodeURIComponent('ضمان')}`)
      .expect(200);
    expect(search.body.data.total).toBe(2);
    expect(search.body.data.answeredCount).toBe(3);
    await http().get(`/catalog/products/${product.id}/questions?pageSize=99`).expect(400);
    await http().get(`/catalog/products/${product.id}/questions?sort=random`).expect(400);
  });

  it('daily spam limit applies across products', async () => {
    const product = await createProduct();
    const customer = await prisma.user.findFirstOrThrow({
      where: { phone: '+967770000001' },
    });
    await prisma.productQuestion.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        id: randomUUID(), productId: product.id, sellerId: product.sellerId,
        customerId: customer.id, questionText: `سؤال سابق ${i}`,
        status: 'deleted', deletedAt: new Date(),
      })),
    });
    const res = await ask(product.id, 'سؤال بعد الحد اليومي؟');
    expect(res.status).toBe(429);
  });

  it('mid-transaction audit failure rolls back question, audit and notification', async () => {
    const product = await createProduct();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b56_fail_question_audit() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b56 injected audit failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b56_fail_question_audit_trigger
      BEFORE INSERT ON "product_question_audit_log"
      FOR EACH ROW EXECUTE FUNCTION b56_fail_question_audit()`);
    const body = {
      productId: product.id, questionText: 'سؤال سيفشل تدقيقه؟',
      idempotencyKey: 'b56-fail-key-001',
    };
    try {
      const res = await http().post('/customer/product-questions')
        .set(as('customer')).send(body);
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.productQuestion.count()).toBe(0);
      expect(await prisma.productQuestionAuditLog.count()).toBe(0);
      expect(await prisma.outboxEvent.count({
        where: { aggregateType: 'product_question' },
      })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b56_fail_question_audit_trigger ON "product_question_audit_log"',
      );
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION IF EXISTS b56_fail_question_audit()',
      );
    }
    const retry = await http().post('/customer/product-questions')
      .set(as('customer')).send(body).expect(201);
    expect(retry.body.data.status).toBe('pending');
    expect(await prisma.productQuestion.count()).toBe(1);
  });
});
