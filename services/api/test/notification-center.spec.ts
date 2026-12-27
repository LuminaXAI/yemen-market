import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import {
  DELIVERY_REPOSITORY, DeliveryRepository,
} from '../src/delivery/delivery.repository';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 24: مركز إشعارات وتفضيلات ضد PostgreSQL حقيقي معزول —
 * فئات وبحث وتصفية وأرشفة وعداد وروابط آمنة وعزل، كتم وهدوء وملخص
 * مع حرج لا يُكتم، قوالب بمتغيرات آمنة ومنع حقن، Outbox إعادة
 * محاولة وتراجع وميت وتدقيق وعدم تكرار وتزامن، وصلاحيات إدارة.
 * داخلي فقط: لا SMS/FCM مدّعى.
 */
describe('Notification center (batch 24)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: DeliveryRepository;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string;
  let adminToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken;
  }

  /** حدث Outbox مباشر بمحاكاة كاتب حدث حقيقي داخل معاملته. */
  async function enqueue(input: {
    userId: string; role: string; type: string; titleAr: string;
    orderId?: string; orderNumber?: string; availableAt?: Date;
    payloadOverride?: Record<string, unknown>;
  }): Promise<string> {
    const id = randomUUID();
    const dedupeKey = `outbox:test24:${id}:${input.userId}`;
    const now = new Date();
    await prisma.outboxEvent.create({
      data: {
        id, aggregateType: 'test', aggregateId: id,
        eventType: input.type, recipientUserId: input.userId,
        recipientRole: input.role,
        orderId: input.orderId ?? null, dedupeKey,
        payload: {
          id: randomUUID(), userId: input.userId, role: input.role,
          type: input.type, titleAr: input.titleAr,
          titleEn: 'Test notification',
          ...(input.orderId ? { orderId: input.orderId } : {}),
          ...(input.orderNumber
            ? { orderNumber: input.orderNumber } : {}),
          createdAt: now.toISOString(),
          ...(input.payloadOverride ?? {}),
        },
        status: 'pending', attempts: 0,
        availableAt: input.availableAt ?? now,
        createdAt: now, updatedAt: now,
      },
    });
    return id;
  }

  async function processOutbox(nowMs = Date.now()) {
    return repository.processOutbox({
      limit: 50, workerId: `test24-${randomUUID()}`, nowMs,
    });
  }

  async function list(token: string, qs = '') {
    const res = await http().get(`/notifications${qs}`)
      .set(bearer(token)).expect(200);
    return res.body;
  }

  beforeAll(async () => {
    process.env.NOTIFICATION_OUTBOX_BACKOFF_MS = '0';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    repository = moduleRef.get(DELIVERY_REPOSITORY);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
    // تنبيهات جهاز جديد عند دخول الاختبار ليست موضوع الدفعة؛
    // نبدأ كل اختبار بمركز فارغ وطابور فارغ.
    await prisma.notification.deleteMany();
    await prisma.outboxEvent.deleteMany();
  });

  afterAll(async () => {
    delete process.env.NOTIFICATION_OUTBOX_BACKOFF_MS;
    delete process.env.NOTIFICATION_OUTBOX_MAX_ATTEMPTS;
    await app.close();
  });

  it('categorizes, searches, filters, counts unread and archives with isolation', async () => {
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'تحديث طلب القهوة',
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'payment_approved', titleAr: 'اعتُمد دفعك',
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'support_message', titleAr: 'رد دعم جديد',
    });
    await processOutbox();
    const all = await list(customerToken, '?pageSize=50');
    expect(all.meta.unreadCount).toBe(3);
    expect(all.meta.unreadByCategory.order).toBe(1);
    expect(all.meta.unreadByCategory.payment).toBe(1);
    expect(all.meta.unreadByCategory.support).toBe(1);
    const payment = all.data.find(
      (n: { category: string }) => n.category === 'payment',
    );
    expect(payment.priority).toBe('critical');
    expect(payment.linkPath).toBe('/notifications');
    const searched = await list(
      customerToken, `?q=${encodeURIComponent('القهوة')}`,
    );
    expect(searched.data).toHaveLength(1);
    const filtered = await list(customerToken, '?category=support');
    expect(filtered.data).toHaveLength(1);
    await http().get('/notifications?category=bogus')
      .set(bearer(customerToken)).expect(400);
    // قراءة وأرشفة وعزل حساب آخر.
    const orderNote = all.data.find(
      (n: { category: string }) => n.category === 'order',
    );
    await http().get(`/notifications/${orderNote.id}`)
      .set(bearer(customer2Token)).expect(404);
    await http().post(`/notifications/${orderNote.id}/read`)
      .set(bearer(customer2Token)).expect(404);
    await http().post(`/notifications/${orderNote.id}/read`)
      .set(bearer(customerToken)).expect(200);
    await http().post(`/notifications/${orderNote.id}/archive`)
      .set(bearer(customerToken)).expect(200);
    const after = await list(customerToken, '?pageSize=50');
    expect(after.data).toHaveLength(2);
    expect(after.meta.unreadCount).toBe(2);
    const archived = await list(customerToken, '?archived=true');
    expect(archived.data).toHaveLength(1);
    await http().post(`/notifications/${orderNote.id}/unarchive`)
      .set(bearer(customerToken)).expect(200);
    await http().post(`/notifications/${orderNote.id}/unread`)
      .set(bearer(customerToken)).expect(200);
    const count = await http().get('/notifications/unread-count')
      .set(bearer(customerToken)).expect(200);
    expect(count.body.data.unreadCount).toBe(3);
    // قراءة الكل بفئة ثم الكل.
    const readPayment = await http().post('/notifications/read-all')
      .set(bearer(customerToken)).send({ category: 'payment' })
      .expect(200);
    expect(readPayment.body.data.updated).toBe(1);
    const readAll = await http().post('/notifications/read-all')
      .set(bearer(customerToken)).send({}).expect(200);
    expect(readAll.body.data.unreadCount).toBe(0);
    const archiveRead = await http()
      .post('/notifications/archive-read')
      .set(bearer(customerToken)).send({}).expect(200);
    expect(archiveRead.body.data.updated).toBe(3);
  });

  it('serves every role its own center and rejects anonymous', async () => {
    await enqueue({
      userId: 'user-demo-seller', role: 'seller',
      type: 'stock_low', titleAr: 'مخزون منخفض',
    });
    await enqueue({
      userId: 'user-demo-driver', role: 'driver',
      type: 'shipment_assigned', titleAr: 'شحنة جديدة لك',
    });
    await enqueue({
      userId: 'user-demo-admin', role: 'admin',
      type: 'seller_application_submitted', titleAr: 'طلب بائع جديد',
    });
    await processOutbox();
    const seller = await list(sellerToken);
    expect(seller.data[0].category).toBe('inventory');
    expect(seller.data[0].linkPath).toBe('/inventory');
    const driver = await list(driverToken);
    expect(driver.data[0].category).toBe('delivery');
    const admin = await list(adminToken);
    expect(admin.data[0].category).toBe('seller');
    await http().get('/notifications').expect(401);
    await http().get('/notifications/preferences').expect(401);
  });

  it('mutes categories but never security or critical money', async () => {
    const pref = await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({ mutedCategories: ['order', 'payment'] }).expect(200);
    expect(pref.body.data.mutedCategories).toEqual(['order', 'payment']);
    await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({ mutedCategories: ['security'] }).expect(400);
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'طلب مكبوت',
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'payment_approved', titleAr: 'دفع حرج لا يُكتم',
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'security_new_device', titleAr: 'تنبيه أمان',
    });
    await processOutbox();
    const body = await list(customerToken, '?pageSize=50');
    const titles = body.data.map((n: { titleAr: string }) => n.titleAr);
    expect(titles).not.toContain('طلب مكبوت');
    expect(titles).toContain('دفع حرج لا يُكتم');
    expect(titles).toContain('تنبيه أمان');
    const count = await http().get('/notifications/unread-count')
      .set(bearer(customerToken)).expect(200);
    expect(count.body.data.suppressedCount).toBe(1);
    // إلغاء الكتم لا يبعث المكبوت رجعياً.
    await http().put('/notifications/preferences')
      .set(bearer(customerToken)).send({ mutedCategories: [] })
      .expect(200);
    const after = await list(customerToken, '?pageSize=50');
    expect(
      after.data.map((n: { titleAr: string }) => n.titleAr),
    ).not.toContain('طلب مكبوت');
  });

  it('holds non-critical during quiet hours and releases after', async () => {
    // نافذة هدوء تغطي كل اليوم تقريباً عدا دقيقة: نضبطها حول الآن.
    const adenMinute = (new Date().getUTCHours() * 60
      + new Date().getUTCMinutes() + 180) % 1440;
    await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({
        quietEnabled: true,
        quietStartMinute: (adenMinute + 1439) % 1440,
        quietEndMinute: (adenMinute + 60) % 1440,
      }).expect(200);
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'طلب ليلي مؤجل',
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'payment_rejected', titleAr: 'رفض دفع حرج فوري',
    });
    await processOutbox();
    let body = await list(customerToken, '?pageSize=50');
    let titles = body.data.map((n: { titleAr: string }) => n.titleAr);
    expect(titles).not.toContain('طلب ليلي مؤجل');
    expect(titles).toContain('رفض دفع حرج فوري');
    const held = await prisma.notification.findFirst({
      where: { titleAr: 'طلب ليلي مؤجل' },
    });
    expect(held?.deliveryState).toBe('quiet_held');
    expect(held?.availableAt).toBeTruthy();
    // محاكاة مرور الوقت: تقديم الاستحقاق ثم قراءة المركز تطلقه.
    await prisma.notification.update({
      where: { id: held!.id },
      data: { availableAt: new Date(Date.now() - 1000) },
    });
    body = await list(customerToken, '?pageSize=50');
    titles = body.data.map((n: { titleAr: string }) => n.titleAr);
    expect(titles).toContain('طلب ليلي مؤجل');
  });

  it('groups daily digest, releases once with one summary, critical bypasses', async () => {
    await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({ digestMode: 'daily', digestHour: 9 }).expect(200);
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'طلب للملخص',
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'support_message', titleAr: 'دعم للملخص',
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'security_refresh_reuse', titleAr: 'أمان فوري',
    });
    await processOutbox();
    let body = await list(customerToken, '?pageSize=50');
    expect(body.data).toHaveLength(1);
    expect(body.data[0].titleAr).toBe('أمان فوري');
    const digest = await http().get('/notifications/digest')
      .set(bearer(customerToken)).expect(200);
    expect(digest.body.data.pendingTotal).toBe(2);
    expect(digest.body.data.nextDigestAt).toBeTruthy();
    // قبل الاستحقاق لا إطلاق.
    const early = await http().post('/notifications/digest/run')
      .set(bearer(customerToken)).send({}).expect(200);
    expect(early.body.data.released).toBe(0);
    await prisma.notification.updateMany({
      where: { deliveryState: 'digest_pending' },
      data: { availableAt: new Date(Date.now() - 1000) },
    });
    const run = await http().post('/notifications/digest/run')
      .set(bearer(customerToken)).send({}).expect(200);
    expect(run.body.data.released).toBe(2);
    expect(run.body.data.summaryCreated).toBe(true);
    const again = await http().post('/notifications/digest/run')
      .set(bearer(customerToken)).send({}).expect(200);
    expect(again.body.data.released).toBe(0);
    body = await list(customerToken, '?pageSize=50');
    const summaries = body.data.filter(
      (n: { type: string }) => n.type === 'digest_summary',
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0].titleAr).toContain('2');
    expect(body.meta.unreadCount).toBe(4);
  });

  it('validates preferences strictly', async () => {
    await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({ quietStartMinute: 100, quietEndMinute: 100 }).expect(400);
    await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({ digestMode: 'weekly' }).expect(400);
    await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({ smsEnabled: true }).expect(400);
    await http().put('/notifications/preferences')
      .set(bearer(customerToken))
      .send({ mutedCategories: ['bogus'] }).expect(400);
    const pref = await http().get('/notifications/preferences')
      .set(bearer(customer2Token)).expect(200);
    expect(pref.body.data.digestMode).toBe('off');
    expect(pref.body.data.criticalNoteAr).toContain('لا تُكتم');
  });

  it('retries failed outbox with backoff record, then succeeds without duplicate', async () => {
    process.env.NOTIFICATION_OUTBOX_MAX_ATTEMPTS = '3';
    process.env.NOTIFICATION_OUTBOX_BACKOFF_MS = '60000';
    const eventId = await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'حدث يفشل أولاً',
    });
    let fail = true;
    const first = await repository.processOutbox({
      limit: 5, workerId: 'test24-fail', nowMs: Date.now(),
      testHooks: {
        beforeMarkProcessed: () => {
          if (fail) throw new Error('injected failure token=abc123');
        },
      },
    });
    expect(first.failed).toBe(1);
    expect(first.processed).toBe(0);
    let row = await prisma.outboxEvent.findUnique({
      where: { id: eventId },
    });
    expect(row?.status).toBe('pending');
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toContain('injected failure');
    expect(row?.lastError).not.toContain('abc123');
    // التراجع الأسي يؤجل الاستحقاق فلا دوران فوري.
    expect(row!.availableAt.getTime()).toBeGreaterThan(Date.now());
    expect(await prisma.notification.count({
      where: { titleAr: 'حدث يفشل أولاً' },
    })).toBe(0);
    fail = false;
    process.env.NOTIFICATION_OUTBOX_BACKOFF_MS = '0';
    await prisma.outboxEvent.update({
      where: { id: eventId },
      data: { availableAt: new Date(Date.now() - 1000) },
    });
    const second = await processOutbox();
    expect(second.processed).toBe(1);
    row = await prisma.outboxEvent.findUnique({ where: { id: eventId } });
    expect(row?.status).toBe('processed');
    expect(await prisma.notification.count({
      where: { titleAr: 'حدث يفشل أولاً' },
    })).toBe(1);
    // إعادة معالجة لا تكرر.
    await processOutbox();
    expect(await prisma.notification.count({
      where: { titleAr: 'حدث يفشل أولاً' },
    })).toBe(1);
  });

  it('dead-letters poison events without blocking others; admin retries with reason and audit', async () => {
    process.env.NOTIFICATION_OUTBOX_MAX_ATTEMPTS = '2';
    const poisonId = await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'سام',
      payloadOverride: { titleAr: '' },
    });
    await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'حدث سليم بعد السام',
    });
    const result = await processOutbox();
    expect(result.dead).toBe(1);
    expect(result.processed).toBe(1);
    const poison = await prisma.outboxEvent.findUnique({
      where: { id: poisonId },
    });
    expect(poison?.status).toBe('dead');
    expect(poison?.deadAt).toBeTruthy();
    expect(poison?.attempts).toBe(2);
    const body = await list(customerToken, '?pageSize=50');
    expect(
      body.data.map((n: { titleAr: string }) => n.titleAr),
    ).toContain('حدث سليم بعد السام');
    // إدارة ترى الفشل بلا حمولة، وإعادة المحاولة بسبب إلزامي.
    const adminList = await http()
      .get('/admin/notifications/outbox?status=dead')
      .set(bearer(adminToken)).expect(200);
    expect(adminList.body.meta.byStatus.dead).toBe(1);
    expect(JSON.stringify(adminList.body)).not.toContain('"payload":');
    expect(JSON.stringify(adminList.body)).not.toContain('dedupeKey');
    await http().post(`/admin/notifications/outbox/${poisonId}/retry`)
      .set(bearer(adminToken)).send({}).expect(400);
    await http().post(`/admin/notifications/outbox/${poisonId}/retry`)
      .set(bearer(customerToken))
      .send({ reason: 'محاولة عميل' }).expect(403);
    // إصلاح الحمولة ثم إعادة محاولة ناجحة مدققة.
    const fixed = await prisma.outboxEvent.findUnique({
      where: { id: poisonId },
    });
    await prisma.outboxEvent.update({
      where: { id: poisonId },
      data: {
        payload: {
          ...(fixed!.payload as Record<string, unknown>),
          titleAr: 'أُصلح الحدث السام',
        },
      },
    });
    const retry = await http()
      .post(`/admin/notifications/outbox/${poisonId}/retry`)
      .set(bearer(adminToken))
      .send({ reason: 'أُصلحت الحمولة بعد مراجعة' }).expect(200);
    expect(retry.body.data.status).toBe('processed');
    expect(retry.body.data.previousStatus).toBe('dead');
    const audit = await http().get('/admin/notifications/audit')
      .set(bearer(adminToken)).expect(200);
    const actions = audit.body.data.map(
      (a: { action: string }) => a.action,
    );
    expect(actions).toContain('outbox_dead');
    expect(actions).toContain('outbox_retry');
    // إعادة محاولة معالَج تتعارض.
    await http().post(`/admin/notifications/outbox/${poisonId}/retry`)
      .set(bearer(adminToken))
      .send({ reason: 'مرة أخرى' }).expect(409);
  });

  it('concurrent workers process each event once', async () => {
    for (let i = 0; i < 10; i += 1) {
      await enqueue({
        userId: 'user-demo-customer', role: 'customer',
        type: 'order_status_changed', titleAr: `متزامن ${i}`,
      });
    }
    const [a, b] = await Promise.all([
      repository.processOutbox({
        limit: 50, workerId: 'test24-a', nowMs: Date.now(),
      }),
      repository.processOutbox({
        limit: 50, workerId: 'test24-b', nowMs: Date.now(),
      }),
    ]);
    expect(a.processed + b.processed).toBe(10);
    expect(await prisma.notification.count({
      where: { userId: 'user-demo-customer' },
    })).toBe(10);
  });

  it('templates: seeded demo, safe variables, injection rejected, preview and self-test', async () => {
    const listRes = await http().get('/admin/notifications/templates')
      .set(bearer(adminToken)).expect(200);
    expect(listRes.body.data.length).toBeGreaterThanOrEqual(8);
    expect(listRes.body.data.every(
      (t: { isDemo: boolean }) => t.isDemo,
    )).toBe(true);
    const orderTemplate = listRes.body.data.find(
      (t: { key: string }) => t.key === 'order_status',
    );
    const preview = await http()
      .post(`/admin/notifications/templates/${orderTemplate.id}/preview`)
      .set(bearer(adminToken))
      .send({
        values: {
          orderNumber: 'YM-1<script>alert(1)</script>',
          status: '{{orderNumber}} جاهز',
        },
      }).expect(200);
    expect(preview.body.data.titleAr).not.toContain('<script>');
    expect(preview.body.data.bodyAr).not.toContain('{{');
    await http()
      .post(`/admin/notifications/templates/${orderTemplate.id}/preview`)
      .set(bearer(adminToken))
      .send({ values: { orderNumber: 'YM-1' } }).expect(400);
    await http()
      .post(`/admin/notifications/templates/${orderTemplate.id}/preview`)
      .set(bearer(adminToken))
      .send({
        values: { orderNumber: 'YM-1', status: 'جاهز', evil: 'x' },
      }).expect(400);
    // إنشاء قالب بحقن HTML أو متغير غير معلن مرفوض.
    await http().post('/admin/notifications/templates')
      .set(bearer(adminToken))
      .send({
        key: 'evil_template', category: 'order',
        titleAr: '<b>{{name}}</b>', bodyAr: 'نص {{name}}',
        titleEn: 'Hi {{name}}', bodyEn: 'Body {{name}}',
        variables: ['name'], reason: 'اختبار حقن',
      }).expect(400);
    await http().post('/admin/notifications/templates')
      .set(bearer(adminToken))
      .send({
        key: 'undeclared_template', category: 'order',
        titleAr: 'مرحباً {{name}}', bodyAr: 'نص {{other}}',
        titleEn: 'Hi {{name}}', bodyEn: 'Body',
        variables: ['name'], reason: 'اختبار متغير',
      }).expect(400);
    const created = await http().post('/admin/notifications/templates')
      .set(bearer(adminToken))
      .send({
        key: 'welcome_note', category: 'support',
        titleAr: 'أهلاً {{name}}', bodyAr: 'مرحباً بك في متجر اليمن',
        titleEn: 'Welcome {{name}}', bodyEn: 'Welcome to Yemen Market',
        variables: ['name'], reason: 'قالب ترحيب جديد',
      }).expect(201);
    expect(created.body.data.isDemo).toBe(false);
    await http().post('/admin/notifications/templates')
      .set(bearer(adminToken))
      .send({
        key: 'welcome_note', category: 'support',
        titleAr: 'أهلاً {{name}}', bodyAr: 'نص',
        titleEn: 'Welcome {{name}}', bodyEn: 'Body',
        variables: ['name'], reason: 'تكرار مفتاح',
      }).expect(409);
    // إرسال تجريبي للذات فقط يصل مركز الإدارة لا العميل.
    const sent = await http()
      .post(
        `/admin/notifications/templates/${created.body.data.id}/send-test`,
      )
      .set(bearer(adminToken))
      .send({ values: { name: 'شهاب' }, reason: 'تجربة قالب' })
      .expect(200);
    expect(sent.body.data.titleAr).toBe('أهلاً شهاب');
    const adminCenter = await list(adminToken, '?pageSize=50');
    expect(
      adminCenter.data.map((n: { titleAr: string }) => n.titleAr),
    ).toContain('أهلاً شهاب');
    const customerCenter = await list(customerToken, '?pageSize=50');
    expect(
      customerCenter.data.map((n: { titleAr: string }) => n.titleAr),
    ).not.toContain('أهلاً شهاب');
    // تعطيل ثم منع الإرسال.
    await http()
      .patch(`/admin/notifications/templates/${created.body.data.id}`)
      .set(bearer(adminToken))
      .send({ isActive: false, reason: 'تعطيل مؤقت' }).expect(200);
    await http()
      .post(
        `/admin/notifications/templates/${created.body.data.id}/send-test`,
      )
      .set(bearer(adminToken))
      .send({ values: { name: 'شهاب' }, reason: 'تجربة معطّل' })
      .expect(409);
  });

  it('admin sub-permissions: readonly denied, operations retries, finance reads only', async () => {
    async function inviteAndLogin(phone: string, staffRole: string) {
      await http().post('/admin/staff/invite')
        .set(bearer(adminToken))
        .send({ phone, staffRole, nameAr: `موظف ${staffRole}` })
        .expect(200);
      return login(phone);
    }
    const ops = await inviteAndLogin('771111111', 'operations');
    const finance = await inviteAndLogin('772222222', 'finance');
    const readonly = await inviteAndLogin('773333333', 'readonly');
    await http().get('/admin/notifications/outbox')
      .set(bearer(readonly)).expect(403);
    await http().get('/admin/notifications/templates')
      .set(bearer(readonly)).expect(403);
    await http().get('/admin/notifications/outbox')
      .set(bearer(finance)).expect(200);
    await http().get('/admin/notifications/outbox')
      .set(bearer(ops)).expect(200);
    const eventId = await enqueue({
      userId: 'user-demo-customer', role: 'customer',
      type: 'order_status_changed', titleAr: 'لإعادة عمليات',
    });
    await prisma.outboxEvent.update({
      where: { id: eventId },
      data: { status: 'dead', attempts: 5, deadAt: new Date() },
    });
    await http().post(`/admin/notifications/outbox/${eventId}/retry`)
      .set(bearer(finance))
      .send({ reason: 'مالية تحاول' }).expect(403);
    const retried = await http()
      .post(`/admin/notifications/outbox/${eventId}/retry`)
      .set(bearer(ops))
      .send({ reason: 'عمليات تعيد المحاولة' }).expect(200);
    expect(retried.body.data.status).toBe('processed');
    await http().post('/admin/notifications/templates')
      .set(bearer(finance))
      .send({
        key: 'finance_template', category: 'order',
        titleAr: 'عنوان', bodyAr: 'نص', titleEn: 'Title',
        bodyEn: 'Body', variables: [], reason: 'مالية تحاول',
      }).expect(403);
  });

  it('order notifications carry a safe internal link only', async () => {
    const order = await http().post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName: 'عميل إشعارات', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير',
        items: [{
          productId: 'prod-basmati-rice', variantId: 'var-rice-5kg',
          quantity: 1,
        }],
        paymentMethod: 'cod',
      }).expect(201);
    await enqueue({
      userId: 'user-demo-seller', role: 'seller',
      type: 'order_status_changed', titleAr: 'طلب جديد في متجرك',
      orderId: order.body.data.id,
      orderNumber: order.body.data.orderNumber,
    });
    await processOutbox();
    const sellerCenter = await list(sellerToken, '?pageSize=50');
    const orderNotes = sellerCenter.data.filter(
      (n: { orderId?: string }) => n.orderId === order.body.data.id,
    );
    expect(orderNotes.length).toBeGreaterThan(0);
    for (const note of orderNotes) {
      expect(note.linkPath).toBe(`/orders/${order.body.data.id}`);
      expect(note.linkPath).not.toContain('http');
    }
    const raw = JSON.stringify(sellerCenter);
    expect(raw).not.toContain('0771234567');
    expect(raw).not.toContain('شارع التحرير');
  });
});
