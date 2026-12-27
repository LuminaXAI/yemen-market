import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 22: دعم ومحادثات طلب ضد PostgreSQL حقيقي معزول.
 * خصوصية بائع، ملاحظات داخلية، صور موقعة، سبام، تزامن، تصعيد،
 * صلاحيات فرعية، وحقن فشل منتصف معاملة بتريغر قاعدة.
 */

let imageSeq = 0;
async function makePng(): Promise<Buffer> {
  imageSeq += 1;
  return sharp({
    create: {
      width: 24, height: 24, channels: 3,
      background: { r: 30 + imageSeq, g: 110, b: 70 },
    },
  }).png().toBuffer();
}

describe('Support conversations (batch 22)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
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

  async function createOrder(token = customerToken) {
    const res = await http().post('/orders').set(bearer(token)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [
        { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 },
        { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l', quantity: 1 },
      ],
      paymentMethod: 'cod',
    }).expect(201);
    return res.body.data;
  }

  let convSeq = 0;
  async function createConversation(
    overrides: Record<string, unknown> = {}, token = customerToken,
  ) {
    convSeq += 1;
    const res = await http().post('/customer/support/conversations')
      .set(bearer(token))
      .send({
        subject: `استفسار دعم ${convSeq}`,
        message: `رسالة أولى رقم ${convSeq} عن طلبي`,
        ...overrides,
      }).expect(201);
    return res.body.data;
  }

  async function notificationsOf(token: string, type: string) {
    const res = await http().get('/notifications?pageSize=50')
      .set(bearer(token)).expect(200);
    return (res.body.data as Array<{ type: string }>)
      .filter((n) => n.type === type);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
  });

  afterAll(async () => {
    await app.close();
  });

  it('customer opens order conversation, admin replies, states and read markers move', async () => {
    const order = await createOrder();
    const conv = await createConversation({ orderId: order.id });
    expect(conv.status).toBe('OPEN');
    expect(conv.awaitingRole).toBe('admin');
    expect(conv.orderNumber).toBe(order.orderNumber);
    expect(conv.messages).toHaveLength(1);
    expect(await notificationsOf(adminToken, 'support_new')).toHaveLength(1);

    // عميل آخر لا يرى المحادثة (404) وسائق ممنوع (403).
    await http().get(`/customer/support/conversations/${conv.id}`)
      .set(bearer(customer2Token)).expect(404);
    await http().get('/customer/support/conversations')
      .set(bearer(driverToken)).expect(403);

    const adminList = await http().get('/admin/support/conversations?status=OPEN')
      .set(bearer(adminToken)).expect(200);
    expect(adminList.body.data).toHaveLength(1);
    expect(adminList.body.data[0].unreadCount).toBe(1);
    expect(adminList.body.data[0].customer.phone).toBeTruthy();

    const reply = await http()
      .post(`/admin/support/conversations/${conv.id}/messages`)
      .set(bearer(adminToken))
      .send({ body: 'أهلاً بك، نفحص طلبك الآن' }).expect(201);
    expect(reply.body.data.conversation.status).toBe('WAITING_CUSTOMER');
    expect(await notificationsOf(customerToken, 'support_message')).toHaveLength(1);

    const customerView = await http()
      .get(`/customer/support/conversations/${conv.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(customerView.body.data.unreadCount).toBe(1);
    expect(customerView.body.data.messages).toHaveLength(2);
    expect(customerView.body.data.messages[1].readBy).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: 'admin' })]));
    await http().post(`/customer/support/conversations/${conv.id}/read`)
      .set(bearer(customerToken)).send({}).expect(200);
    const afterRead = await http()
      .get(`/customer/support/conversations/${conv.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(afterRead.body.data.unreadCount).toBe(0);

    const back = await http()
      .post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken))
      .send({ body: 'شكراً، بانتظار التحديث' }).expect(201);
    expect(back.body.data.conversation.status).toBe('WAITING_ADMIN');
  });

  it('order of another customer and general seller invite by customer are rejected', async () => {
    const order = await createOrder();
    await http().post('/customer/support/conversations')
      .set(bearer(customer2Token))
      .send({ subject: 'طلب غيري', message: 'أريد تفاصيل هذا الطلب', orderId: order.id })
      .expect(404);
    await http().post('/customer/support/conversations')
      .set(bearer(customerToken))
      .send({
        subject: 'محادثة عامة', message: 'أدعو بائعاً',
        inviteSellerId: 'seller-alnoor-demo',
      }).expect(400);
    // بائع ليس من بائعي الطلب.
    await http().post('/customer/support/conversations')
      .set(bearer(customerToken))
      .send({
        subject: 'بائع غريب', message: 'أدعو بائعاً آخر', orderId: order.id,
        inviteSellerId: 'seller-taiz-demo',
      }).expect(400);
  });

  it('invited seller replies without customer phone, address, name or other seller items', async () => {
    const order = await createOrder();
    const conv = await createConversation({
      orderId: order.id, inviteSellerId: 'seller-alnoor-demo',
    });
    expect(await notificationsOf(sellerToken, 'support_new')).toHaveLength(1);

    const sellerView = await http()
      .get(`/seller/support/conversations/${conv.id}`)
      .set(bearer(sellerToken)).expect(200);
    const raw = JSON.stringify(sellerView.body.data);
    expect(raw).not.toContain('0771234567');
    expect(raw).not.toContain('+967770000001');
    expect(raw).not.toContain('شارع التحرير');
    expect(raw).not.toContain('عميل تجريبي');
    expect(sellerView.body.data.customer).toEqual({ labelAr: 'عميل المنصة' });
    expect(sellerView.body.data.order.items).toHaveLength(1);
    expect(sellerView.body.data.order.items[0].sellerId).toBe('seller-alnoor-demo');
    expect(sellerView.body.data.order.totalYer).toBeUndefined();

    // بائع غير مدعو لا يرى شيئاً.
    await http().get(`/seller/support/conversations/${conv.id}`)
      .set(bearer(seller2Token)).expect(404);
    const sellerList = await http().get('/seller/support/conversations')
      .set(bearer(seller2Token)).expect(200);
    expect(sellerList.body.data).toHaveLength(0);

    await http().post(`/admin/support/conversations/${conv.id}/request-seller`)
      .set(bearer(adminToken)).send({}).expect(200);
    const sellerReply = await http()
      .post(`/seller/support/conversations/${conv.id}/messages`)
      .set(bearer(sellerToken))
      .send({ body: 'جهّزنا منتجك وسلّمناه للتوصيل' }).expect(201);
    expect(sellerReply.body.data.conversation.status).toBe('WAITING_CUSTOMER');

    // إزالة البائع تقطع وصوله فوراً.
    await http().post(`/admin/support/conversations/${conv.id}/remove-seller`)
      .set(bearer(adminToken)).send({ reason: 'اكتمل رد البائع' }).expect(200);
    await http().get(`/seller/support/conversations/${conv.id}`)
      .set(bearer(sellerToken)).expect(404);
  });

  it('admin invites seller to general conversation; second seller conflicts', async () => {
    const conv = await createConversation();
    const invited = await http()
      .post(`/admin/support/conversations/${conv.id}/invite-seller`)
      .set(bearer(adminToken))
      .send({ sellerId: 'seller-aden-demo', reason: 'يحتاج رد المتجر' })
      .expect(200);
    expect(invited.body.data.invitedSeller.id).toBe('seller-aden-demo');
    await http().post(`/admin/support/conversations/${conv.id}/invite-seller`)
      .set(bearer(adminToken))
      .send({ sellerId: 'seller-alnoor-demo' }).expect(409);
    const sellerView = await http()
      .get(`/seller/support/conversations/${conv.id}`)
      .set(bearer(seller2Token)).expect(200);
    expect(sellerView.body.data.order).toBeNull();
  });

  it('internal notes and templates are admin-only server-side', async () => {
    const order = await createOrder();
    const conv = await createConversation({
      orderId: order.id, inviteSellerId: 'seller-alnoor-demo',
    });
    await http().post(`/admin/support/conversations/${conv.id}/messages`)
      .set(bearer(adminToken))
      .send({ body: 'ملاحظة داخلية: تحقق من المخزون', internalNote: true })
      .expect(201);
    const customerView = await http()
      .get(`/customer/support/conversations/${conv.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(JSON.stringify(customerView.body.data)).not.toContain('ملاحظة داخلية');
    const sellerView = await http()
      .get(`/seller/support/conversations/${conv.id}`)
      .set(bearer(sellerToken)).expect(200);
    expect(JSON.stringify(sellerView.body.data)).not.toContain('ملاحظة داخلية');
    const adminView = await http()
      .get(`/admin/support/conversations/${conv.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(adminView.body.data.messages.some(
      (m: { kind: string }) => m.kind === 'internal_note')).toBe(true);
    // ملاحظة داخلية لا تغيّر الحالة ولا تُشعر العميل.
    expect(adminView.body.data.status).toBe('OPEN');
    expect(await notificationsOf(customerToken, 'support_message')).toHaveLength(0);

    await http().post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken))
      .send({ body: 'محاولة ملاحظة', internalNote: true }).expect(403);

    const templates = await http().get('/admin/support/templates?active=true')
      .set(bearer(adminToken)).expect(200);
    expect(templates.body.data.length).toBeGreaterThanOrEqual(3);
    expect(templates.body.data[0].isDemo).toBe(true);
    const greeting = templates.body.data[0];
    const sent = await http()
      .post(`/admin/support/conversations/${conv.id}/messages`)
      .set(bearer(adminToken))
      .send({ templateId: greeting.id }).expect(201);
    expect(sent.body.data.message.body).toBe(greeting.bodyAr);
    const customerAfter = await http()
      .get(`/customer/support/conversations/${conv.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(JSON.stringify(customerAfter.body.data)).not.toContain('templateTitleAr');

    const created = await http().post('/admin/support/templates')
      .set(bearer(adminToken))
      .send({ titleAr: 'رد سريع اختبار', bodyAr: 'نص قالب اختبار للدعم', category: 'order' })
      .expect(201);
    await http().patch(`/admin/support/templates/${created.body.data.id}`)
      .set(bearer(adminToken))
      .send({ bodyAr: 'نص قالب محدّث للدعم', reason: 'تحسين الصياغة' }).expect(200);
    await http().post(`/admin/support/templates/${created.body.data.id}/deactivate`)
      .set(bearer(adminToken)).send({ reason: 'لم يعد مستخدماً' }).expect(200);
    await http().post(`/admin/support/conversations/${conv.id}/messages`)
      .set(bearer(adminToken))
      .send({ templateId: created.body.data.id }).expect(404);
  });

  it('resolve close reopen lifecycle with window and explicit reopen before messaging', async () => {
    const conv = await createConversation();
    await http().post(`/admin/support/conversations/${conv.id}/resolve`)
      .set(bearer(adminToken)).send({}).expect(400); // سبب إلزامي للإدارة
    const resolved = await http()
      .post(`/admin/support/conversations/${conv.id}/resolve`)
      .set(bearer(adminToken)).send({ reason: 'تم الرد وحل المشكلة' }).expect(200);
    expect(resolved.body.data.status).toBe('RESOLVED');
    await http().post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken)).send({ body: 'ما زالت المشكلة' }).expect(409);
    const reopened = await http()
      .post(`/customer/support/conversations/${conv.id}/reopen`)
      .set(bearer(customerToken)).send({ reason: 'المشكلة عادت' }).expect(200);
    expect(reopened.body.data.status).toBe('OPEN');
    expect(reopened.body.data.reopenedCount).toBe(1);
    await http().post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken)).send({ body: 'هذه تفاصيل إضافية' }).expect(201);
    await http().post(`/admin/support/conversations/${conv.id}/close`)
      .set(bearer(adminToken)).send({ reason: 'أُغلقت بعد المتابعة' }).expect(200);
    // انتهاء مهلة إعادة الفتح.
    await prisma.supportConversation.update({
      where: { id: conv.id },
      data: { closedAt: new Date(Date.now() - 20 * 86400_000) },
    });
    const late = await http()
      .post(`/customer/support/conversations/${conv.id}/reopen`)
      .set(bearer(customerToken)).send({}).expect(409);
    expect(late.body.code).toBe('REOPEN_WINDOW_EXPIRED');
  });

  it('signed image evidence: quarantine scan, EXIF strip, duplicate and hidden message withholding', async () => {
    const conv = await createConversation();
    const file = await makePng();
    const intent = await http()
      .post(`/customer/support/conversations/${conv.id}/attachments/upload-intent`)
      .set(bearer(customerToken))
      .send({ declaredSizeBytes: file.length, declaredMimeType: 'image/png' })
      .expect(201);
    const uploaded = await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(file).expect(200);
    expect(uploaded.body.data.status).toBe('uploaded');
    // إعادة الرفع نفسه لا تكرار.
    const again = await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(file).expect(200);
    expect(again.body.data.alreadyUploaded).toBe(true);

    const sent = await http()
      .post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken))
      .send({ body: 'صورة المنتج عند الاستلام', attachmentIds: [intent.body.data.attachmentId] })
      .expect(201);
    const attachment = sent.body.data.message.attachments[0];
    expect(attachment.url).toContain('/support-attachments/');
    expect(JSON.stringify(sent.body.data)).not.toMatch(/support\/[0-9a-f-]{36}\.(jpg|png|webp)/);
    const content = await http().get(attachment.url).expect(200);
    expect(content.headers['content-type']).toContain('image/png');
    expect(content.headers['cache-control']).toContain('no-store');
    // بلا رمز موقّع لا عرض.
    await http().get(`/support-attachments/${attachment.id}/content`).expect(403);

    // محتوى خبيث متنكر كصورة يُرفض ويُحجر.
    const evil = Buffer.from('<svg onload=alert(1)></svg>');
    const evilIntent = await http()
      .post(`/customer/support/conversations/${conv.id}/attachments/upload-intent`)
      .set(bearer(customerToken))
      .send({ declaredSizeBytes: evil.length, declaredMimeType: 'image/png' })
      .expect(201);
    await http().put(evilIntent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(evil).expect(400);
    const rejected = await prisma.supportAttachment.findUniqueOrThrow({
      where: { id: evilIntent.body.data.attachmentId },
    });
    expect(rejected.status).toBe('scan_rejected');

    // صورة مكررة في المحادثة نفسها تُرفض.
    const dupIntent = await http()
      .post(`/customer/support/conversations/${conv.id}/attachments/upload-intent`)
      .set(bearer(customerToken))
      .send({ declaredSizeBytes: file.length, declaredMimeType: 'image/png' })
      .expect(201);
    const dup = await http().put(dupIntent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(file).expect(409);
    expect(dup.body.code).toBe('ATTACHMENT_DUPLICATE');

    // إخفاء الرسالة يحجب صورتها عن العميل حتى بالرابط القديم.
    const messageId = sent.body.data.message.id;
    await http()
      .post(`/admin/support/conversations/${conv.id}/messages/${messageId}/hide`)
      .set(bearer(adminToken)).send({ reason: 'محتوى مخالف للسياسة' }).expect(200);
    await http().get(attachment.url).expect(404);
    const customerView = await http()
      .get(`/customer/support/conversations/${conv.id}`)
      .set(bearer(customerToken)).expect(200);
    const hidden = customerView.body.data.messages.find(
      (m: { id: string }) => m.id === messageId);
    expect(hidden.hidden).toBe(true);
    expect(hidden.body).toBeNull();
    expect(hidden.attachments).toHaveLength(0);
    // الجسم يبقى في القاعدة والتدقيق بلا محو صامت.
    const stored = await prisma.supportMessage.findUniqueOrThrow({
      where: { id: messageId },
    });
    expect(stored.body).toBe('صورة المنتج عند الاستلام');
    const audit = await prisma.supportAuditLog.findFirst({
      where: { entityId: conv.id, action: 'message_hidden' },
    });
    expect(audit?.reason).toBe('محتوى مخالف للسياسة');
    // استعادة تعيد العرض.
    await http()
      .post(`/admin/support/conversations/${conv.id}/messages/${messageId}/restore`)
      .set(bearer(adminToken)).send({ reason: 'تبين أنها سليمة' }).expect(200);
    await http().get(attachment.url).expect(200);
  });

  it('spam limits: duplicate, rate, open cap, length and attachment caps', async () => {
    const conv = await createConversation();
    await http().post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken)).send({ body: 'نص مكرر للفحص' }).expect(201);
    const dup = await http()
      .post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken)).send({ body: 'نص مكرر للفحص' }).expect(409);
    expect(dup.body.code).toBe('DUPLICATE_MESSAGE');
    await http().post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken)).send({ body: 'x'.repeat(2001) }).expect(400);
    // حد معدل مضبوط في السياسة.
    await http().patch('/admin/support/policy').set(bearer(adminToken))
      .send({ messagesPerMinute: 2, reason: 'اختبار حد المعدل' }).expect(200);
    const limited = await http()
      .post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken)).send({ body: 'رسالة فوق الحد' }).expect(429);
    expect(limited.body.code).toBe('SUPPORT_RATE_LIMITED');
    // حد المحادثات المفتوحة.
    await http().patch('/admin/support/policy').set(bearer(adminToken))
      .send({ messagesPerMinute: 60, maxOpenPerCustomer: 1, reason: 'اختبار حد الفتح' })
      .expect(200);
    const capped = await http().post('/customer/support/conversations')
      .set(bearer(customerToken))
      .send({ subject: 'محادثة ثانية', message: 'أفتح أخرى' }).expect(409);
    expect(capped.body.code).toBe('SUPPORT_OPEN_LIMIT');
  });

  it('search and filters by status, order, seller, text and date', async () => {
    const order = await createOrder();
    const a = await createConversation({
      orderId: order.id, subject: 'تأخر توصيل صنعاء',
      message: 'الطلب تأخر عن موعده', inviteSellerId: 'seller-alnoor-demo',
    });
    const b = await createConversation({
      subject: 'استفسار حساب', message: 'كيف أغير رقم هاتفي',
    });
    await http().post(`/admin/support/conversations/${b.id}/resolve`)
      .set(bearer(adminToken)).send({ reason: 'أُجيب العميل' }).expect(200);

    const byText = await http()
      .get('/admin/support/conversations?q=' + encodeURIComponent('تأخر'))
      .set(bearer(adminToken)).expect(200);
    expect(byText.body.data.map((c: { id: string }) => c.id)).toEqual([a.id]);
    const byOrder = await http()
      .get(`/admin/support/conversations?orderId=${order.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(byOrder.body.data).toHaveLength(1);
    const bySeller = await http()
      .get('/admin/support/conversations?sellerId=seller-alnoor-demo')
      .set(bearer(adminToken)).expect(200);
    expect(bySeller.body.data).toHaveLength(1);
    const byStatus = await http()
      .get('/admin/support/conversations?status=RESOLVED')
      .set(bearer(adminToken)).expect(200);
    expect(byStatus.body.data.map((c: { id: string }) => c.id)).toEqual([b.id]);
    const future = new Date(Date.now() + 86400_000).toISOString();
    const byDate = await http()
      .get(`/admin/support/conversations?from=${encodeURIComponent(future)}`)
      .set(bearer(adminToken)).expect(200);
    expect(byDate.body.data).toHaveLength(0);
    const customerSearch = await http()
      .get('/customer/support/conversations?q=' + encodeURIComponent('هاتفي'))
      .set(bearer(customerToken)).expect(200);
    expect(customerSearch.body.data).toHaveLength(1);
  });

  it('overdue escalation is internal, once per cycle, and policy hours are adjustable', async () => {
    const policy = await http().patch('/admin/support/policy')
      .set(bearer(adminToken))
      .send({ adminResponseHours: 2, reason: 'مهلة دعم أسرع' }).expect(200);
    expect(policy.body.data.adminResponseHours).toBe(2);
    const conv = await createConversation();
    const due = new Date(conv.responseDueAt).getTime();
    expect(due - Date.now()).toBeGreaterThan(1.9 * 3600_000);
    expect(due - Date.now()).toBeLessThan(2.1 * 3600_000);

    await prisma.supportConversation.update({
      where: { id: conv.id },
      data: { responseDueAt: new Date(Date.now() - 3600_000) },
    });
    const list = await http().get('/admin/support/conversations?escalated=true')
      .set(bearer(adminToken)).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].escalated).toBe(true);
    expect(list.body.data[0].priority).toBe('high');
    expect(list.body.data[0].responseOverdue).toBe(true);
    expect(await notificationsOf(adminToken, 'support_escalated')).toHaveLength(1);
    // تشغيل ثانٍ لا يكرر التصعيد في الدورة نفسها.
    const sweep = await http().post('/admin/support/escalations/run')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(sweep.body.data.escalatedCount).toBe(0);
    // العميل لا يرى مستوى التصعيد الداخلي.
    const customerView = await http()
      .get(`/customer/support/conversations/${conv.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(customerView.body.data.escalationLevel).toBeUndefined();
  });

  it('staff sub-roles: support writes, finance reads only, others denied direct API', async () => {
    const conv = await createConversation();
    const support = await inviteAndLogin('770000201', 'support');
    const finance = await inviteAndLogin('770000202', 'finance');
    const operations = await inviteAndLogin('770000203', 'operations');
    const reviewer = await inviteAndLogin('770000204', 'reviewer');
    const readonly = await inviteAndLogin('770000205', 'readonly');

    await http().get('/admin/support/conversations')
      .set(bearer(support)).expect(200);
    await http().post(`/admin/support/conversations/${conv.id}/messages`)
      .set(bearer(support)).send({ body: 'رد موظف الدعم' }).expect(201);
    await http().get('/admin/support/conversations')
      .set(bearer(finance)).expect(200);
    await http().post(`/admin/support/conversations/${conv.id}/messages`)
      .set(bearer(finance)).send({ body: 'محاولة مالية' }).expect(403);
    await http().post('/admin/support/templates').set(bearer(finance))
      .send({ titleAr: 'قالب مالية', bodyAr: 'نص قالب مالية' }).expect(403);
    for (const token of [operations, reviewer, readonly]) {
      await http().get('/admin/support/conversations')
        .set(bearer(token)).expect(403);
      await http().get(`/admin/support/conversations/${conv.id}`)
        .set(bearer(token)).expect(403);
      await http().patch('/admin/support/policy').set(bearer(token))
        .send({ adminResponseHours: 5, reason: 'محاولة تجاوز' }).expect(403);
    }
    // إسناد لموظف دعم يعمل، ولمالية يُرفض.
    const supportUser = await prisma.user.findUniqueOrThrow({
      where: { phone: '+967770000201' },
    });
    await http().post(`/admin/support/conversations/${conv.id}/assign`)
      .set(bearer(adminToken))
      .send({ adminUserId: supportUser.id }).expect(200);
    const financeUser = await prisma.user.findUniqueOrThrow({
      where: { phone: '+967770000202' },
    });
    await http().post(`/admin/support/conversations/${conv.id}/assign`)
      .set(bearer(adminToken))
      .send({ adminUserId: financeUser.id }).expect(400);
    // التدقيق الموحد يعرض أفعال الدعم للمالك.
    const audit = await http().get('/admin/audit?source=support')
      .set(bearer(adminToken)).expect(200);
    expect(audit.body.data.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.body.data)).not.toContain('رد موظف الدعم');
  });

  it('concurrent messages all persist once; concurrent closes serialize', async () => {
    const conv = await createConversation();
    const sends = await Promise.all([1, 2, 3, 4, 5].map((n) =>
      http().post(`/customer/support/conversations/${conv.id}/messages`)
        .set(bearer(customerToken))
        .send({ body: `رسالة متزامنة ${n}`, idempotencyKey: `conc-msg-${n}-0001` }),
    ));
    expect(sends.every((r) => r.status === 201)).toBe(true);
    // إعادة إرسال بالمفاتيح نفسها لا تكرار.
    const replays = await Promise.all([1, 2, 3].map((n) =>
      http().post(`/customer/support/conversations/${conv.id}/messages`)
        .set(bearer(customerToken))
        .send({ body: `رسالة متزامنة ${n}`, idempotencyKey: `conc-msg-${n}-0001` }),
    ));
    expect(replays.every((r) => r.body.data.alreadySent === true)).toBe(true);
    const count = await prisma.supportMessage.count({
      where: { conversationId: conv.id, kind: 'message' },
    });
    expect(count).toBe(6);

    const [closeRes, close2Res] = await Promise.all([
      http().post(`/admin/support/conversations/${conv.id}/close`)
        .set(bearer(adminToken)).send({ reason: 'إغلاق متزامن' }),
      http().post(`/admin/support/conversations/${conv.id}/close`)
        .set(bearer(adminToken)).send({ reason: 'إغلاق متزامن ثانٍ' }),
    ]);
    // قفل الصف يسلسلهما: واحد ينجح والآخر يُرفض، والحالة النهائية متسقة.
    const statuses = [closeRes.status, close2Res.status].sort();
    expect(statuses[0]).toBe(200);
    expect([400, 409]).toContain(statuses[1]);
    const final = await prisma.supportConversation.findUniqueOrThrow({
      where: { id: conv.id },
    });
    expect(final.status).toBe('CLOSED');
    const reopened = await http()
      .post(`/customer/support/conversations/${conv.id}/reopen`)
      .set(bearer(customerToken)).send({}).expect(200);
    expect(reopened.body.data.status).toBe('OPEN');
  });

  it('mid-transaction failure rolls back message, state and audit together', async () => {
    const conv = await createConversation();
    const client = new Client({ connectionString: process.env.DIRECT_URL });
    await client.connect();
    try {
      await client.query(`
        CREATE OR REPLACE FUNCTION fail_support_audit() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'injected support failure'; END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER fail_support_audit_trg
          BEFORE INSERT ON support_audit_log
          FOR EACH ROW EXECUTE FUNCTION fail_support_audit();
      `);
      const failed = await http()
        .post(`/customer/support/conversations/${conv.id}/messages`)
        .set(bearer(customerToken))
        .send({ body: 'رسالة ستفشل معاملتها' });
      expect(failed.status).toBeGreaterThanOrEqual(500);
    } finally {
      await client.query(`
        DROP TRIGGER IF EXISTS fail_support_audit_trg ON support_audit_log;
        DROP FUNCTION IF EXISTS fail_support_audit();
      `);
      await client.end();
    }
    const messages = await prisma.supportMessage.count({
      where: { conversationId: conv.id, body: 'رسالة ستفشل معاملتها' },
    });
    expect(messages).toBe(0);
    const after = await prisma.supportConversation.findUniqueOrThrow({
      where: { id: conv.id },
    });
    expect(after.status).toBe('OPEN');
    // بعد إزالة الحقن تنجح الرسالة نفسها.
    await http().post(`/customer/support/conversations/${conv.id}/messages`)
      .set(bearer(customerToken))
      .send({ body: 'رسالة ستفشل معاملتها' }).expect(201);
  });

  it('create idempotency replays same conversation and conflicts across customers', async () => {
    const first = await http().post('/customer/support/conversations')
      .set(bearer(customerToken))
      .send({
        subject: 'محادثة بمفتاح', message: 'رسالة بمفتاح عدم تكرار',
        idempotencyKey: 'support-create-0001',
      }).expect(201);
    const replay = await http().post('/customer/support/conversations')
      .set(bearer(customerToken))
      .send({
        subject: 'محادثة بمفتاح', message: 'رسالة بمفتاح عدم تكرار',
        idempotencyKey: 'support-create-0001',
      }).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.data.alreadyCreated).toBe(true);
    await http().post('/customer/support/conversations')
      .set(bearer(customer2Token))
      .send({
        subject: 'سرقة مفتاح', message: 'محاولة عميل آخر',
        idempotencyKey: 'support-create-0001',
      }).expect(409);
    const count = await prisma.supportConversation.count();
    expect(count).toBe(1);
  });
});
