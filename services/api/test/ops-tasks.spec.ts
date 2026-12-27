import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { DeliveryService } from '../src/delivery/delivery.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 36: مهام تشغيل داخلية ومتابعة موظفين ضد PostgreSQL معزول.
 * ارتباط بكيان متحقق منه بمرجع آمن ولقطة تجريبي، إسناد لموظف
 * إدارة نشط فقط، انتقالات صارمة وإصدار تفاؤلي وعدم تكرار إنشاء،
 * تعليقات إلحاقية، صلاحيات فرعية وعزل رؤية وتلاعب فلاتر، عدّادات
 * ومتأخرة وفصل تجريبي/حقيقي، تصدير آمن، تنبيه Outbox بلا تكرار،
 * وتدقيق موحد بمصدر tasks. لا هاتف/عنوان عميل في أي مخرج.
 */
describe('Internal ops tasks (batch 36)', () => {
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

  async function staffId(phone: string): Promise<string> {
    const user = await prisma.user.findUniqueOrThrow({
      where: { phone: `+967${phone}` }, select: { id: true },
    });
    return user.id;
  }

  async function makeOrder(customerId = 'user-demo-customer', phone = '+967770000001') {
    orderSeq += 1;
    return prisma.order.create({
      data: {
        id: randomUUID(),
        customerId,
        orderNumber: `YM-20261220-${String(8000 + orderSeq)}`,
        customerName: 'عميل اختبار مهام',
        phone,
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'عنوان اختبار لا يظهر في المهام',
        status: 'pending_confirmation',
        subtotalYer: 10000,
        deliveryFeeYer: 1000,
        totalYer: 11000,
      },
    });
  }

  async function createTask(
    token: string, body: Record<string, unknown>, status = 201,
  ) {
    const res = await http().post('/admin/tasks').set(bearer(token))
      .send(body).expect(status);
    return res;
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

  it('Seed بلا مهام، وعزل أدوار 401/403، وقائمة إسناد بلا هواتف', async () => {
    expect(await prisma.opsTask.count()).toBe(0);
    await http().get('/admin/tasks').expect(401);
    await http().get('/admin/tasks/summary').expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/tasks').set(bearer(token)).expect(403);
      await http().post('/admin/tasks').set(bearer(token))
        .send({ title: 'مهمة ممنوعة' }).expect(403);
      await http().get('/admin/tasks/export').set(bearer(token)).expect(403);
    }
    const readonlyToken = await inviteAndLogin('770000105', 'readonly');
    await http().get('/admin/tasks').set(bearer(readonlyToken)).expect(403);
    await http().get('/admin/tasks/summary').set(bearer(readonlyToken)).expect(403);

    const assignees = await http().get('/admin/tasks/assignees')
      .set(bearer(adminToken)).expect(200);
    expect(assignees.body.data.staff.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(assignees.body)).not.toContain('770000004');
    expect(assignees.body.data.staff[0]).not.toHaveProperty('phone');
    expect(assignees.body.data.noteAr).toContain('تجريبي');
  });

  it('إنشاء مرتبط بكل نوع كيان بمرجع آمن ولقطة تجريبي ورفض وهمي/مختلط', async () => {
    const order = await makeOrder();
    const conversation = await prisma.supportConversation.create({
      data: {
        id: randomUUID(), customerId: 'user-demo-customer',
        orderId: order.id, orderNumber: order.orderNumber,
        subject: 'موضوع دعم اختبار', category: 'general',
      },
    });
    const riskCase = await prisma.riskCase.create({
      data: {
        id: randomUUID(), entityType: 'order', entityId: order.id,
        entityRef: order.orderNumber, isDemo: true, score: 60,
        level: 'high', status: 'open', fingerprint: 'test-fingerprint',
      },
    });
    const settlement = await prisma.sellerSettlement.create({
      data: {
        id: randomUUID(), sellerId: 'seller-alnoor-demo', status: 'DRAFT',
        grossYer: 10000, commissionYer: 0, netYer: 10000,
        createdByUserId: 'user-demo-admin',
      },
    });

    const cases: Array<[string, string, string]> = [
      ['order', order.id, order.orderNumber],
      ['seller', 'seller-alnoor-demo', 'النور'],
      ['driver', 'user-demo-driver', 'سائق'],
      ['support_conversation', conversation.id, order.orderNumber],
      ['risk_case', riskCase.id, order.orderNumber],
      ['seller_settlement', settlement.id, 'تسوية'],
    ];
    for (const [entityType, entityId, refPart] of cases) {
      const res = await createTask(adminToken, {
        title: `متابعة ${entityType}`,
        category: 'operations', priority: 'high',
        entityType, entityId,
      });
      expect(res.body.data.entityType).toBe(entityType);
      expect(res.body.data.entityRef).toContain(refPart);
      expect(res.body.data.isDemo).toBe(true);
      expect(res.body.data.dataScope).toBe('demo');
      const raw = JSON.stringify(res.body);
      expect(raw).not.toContain('770000001');
      expect(raw).not.toContain('عنوان اختبار');
    }

    // مرجع وهمي ومختلط ونوع غير صالح مرفوضة.
    await createTask(adminToken, {
      title: 'مهمة وهمية', entityType: 'order', entityId: randomUUID(),
    }, 400);
    await createTask(adminToken, {
      title: 'مهمة مختلطة', entityType: 'order',
    }, 400);
    await createTask(adminToken, {
      title: 'مهمة مختلطة', entityId: order.id,
    }, 400);
    await createTask(adminToken, {
      title: 'سائق وهمي', entityType: 'driver', entityId: 'user-demo-customer',
    }, 400);
    expect(await prisma.opsTask.count()).toBe(6);
  });

  it('مهمة عامة موسومة بتصريح المنشئ وكيان حقيقي يبقى حقيقياً', async () => {
    // منشئ تجريبي: بلا تصريح تُوسم تجريبية، وادعاء حقيقية مرفوض.
    const general = await createTask(adminToken, { title: 'مهمة عامة داخلية' });
    expect(general.body.data.isDemo).toBe(true);
    expect(general.body.data.entityType).toBeNull();
    const rejected = await createTask(adminToken, {
      title: 'مهمة عامة مدعاة', isDemo: false,
    }, 400);
    expect(rejected.body.code).toBe('DEMO_CREATOR_REAL_TASK');

    // كيان حقيقي: لقطته تحكم ولو أنشأها مشرف تجريبي.
    await prisma.user.create({
      data: {
        id: 'user-task-real', phone: '+967770000301', role: 'customer',
        isDemo: false, nameAr: 'عميل حقيقي اختبار',
      },
    });
    const realOrder = await makeOrder('user-task-real', '+967770000301');
    const realTask = await createTask(adminToken, {
      title: 'متابعة طلب حقيقي', entityType: 'order', entityId: realOrder.id,
    });
    expect(realTask.body.data.isDemo).toBe(false);
    expect(realTask.body.data.dataScope).toBe('real');

    const demoList = await http().get('/admin/tasks?scope=demo')
      .set(bearer(adminToken)).expect(200);
    const realList = await http().get('/admin/tasks?scope=real')
      .set(bearer(adminToken)).expect(200);
    expect(demoList.body.data.map((t: { id: string }) => t.id))
      .toContain(general.body.data.id);
    expect(demoList.body.data.map((t: { id: string }) => t.id))
      .not.toContain(realTask.body.data.id);
    expect(realList.body.data).toHaveLength(1);
  });

  it('إسناد لموظف نشط فقط ورفض معلّق/غير إدارة/غير موجود وإعادة إسناد بسبب', async () => {
    const operationsToken = await inviteAndLogin('770000101', 'operations');
    const operationsId = await staffId('770000101');
    const financeToken = await inviteAndLogin('770000102', 'finance');
    const financeId = await staffId('770000102');
    void financeToken;

    const created = await createTask(adminToken, {
      title: 'مهمة إسناد', category: 'operations',
      assignedToUserId: operationsId,
    });
    const task = created.body.data;
    expect(task.assignedTo.id).toBe(operationsId);

    // إعادة إسناد بلا سبب مرفوضة، وبسبب تنجح وتدقَّق.
    await http().post(`/admin/tasks/${task.id}/assign`)
      .set(bearer(adminToken))
      .send({ assignedToUserId: financeId, expectedVersion: task.version })
      .expect(400);
    const reassigned = await http().post(`/admin/tasks/${task.id}/assign`)
      .set(bearer(adminToken))
      .send({
        assignedToUserId: financeId,
        reason: 'تحويل للمالية لمراجعة المستحق',
        expectedVersion: task.version,
      }).expect(200);
    expect(reassigned.body.data.assignedTo.id).toBe(financeId);
    expect(reassigned.body.data.version).toBe(task.version + 1);

    // غير إدارة وغير موجود.
    await http().post(`/admin/tasks/${task.id}/assign`)
      .set(bearer(adminToken))
      .send({
        assignedToUserId: 'user-demo-customer', reason: 'محاولة خاطئة',
        expectedVersion: reassigned.body.data.version,
      }).expect(400);
    await http().post(`/admin/tasks/${task.id}/assign`)
      .set(bearer(adminToken))
      .send({
        assignedToUserId: randomUUID(), reason: 'محاولة خاطئة',
        expectedVersion: reassigned.body.data.version,
      }).expect(400);

    // موظف معلّق مرفوض.
    await inviteAndLogin('770000106', 'support');
    const suspendedId = await staffId('770000106');
    await http().post(`/admin/staff/${suspendedId}/suspend`)
      .set(bearer(adminToken)).send({ reason: 'تعليق اختبار' }).expect(200);
    await http().post(`/admin/tasks/${task.id}/assign`)
      .set(bearer(adminToken))
      .send({
        assignedToUserId: suspendedId, reason: 'محاولة خاطئة',
        expectedVersion: reassigned.body.data.version,
      }).expect(400);
    void operationsToken;
  });

  it('انتقالات صارمة وسبب إلغاء/إعادة فتح وتصعيد بمستوى وحد أقصى', async () => {
    const created = await createTask(adminToken, { title: 'مهمة انتقالات' });
    let task = created.body.data;
    const status = (body: Record<string, unknown>, expectStatus = 200) =>
      http().post(`/admin/tasks/${task.id}/status`)
        .set(bearer(adminToken)).send(body).expect(expectStatus);

    // إلغاء بلا سبب مرفوض، وانتقال لنفس الحالة مرفوض.
    await status({ status: 'cancelled', expectedVersion: task.version }, 400);
    await status({ status: 'open', expectedVersion: task.version }, 409);

    let res = await status({ status: 'in_progress', expectedVersion: task.version });
    task = res.body.data;
    res = await status({ status: 'waiting', expectedVersion: task.version });
    task = res.body.data;

    // تصعيد بسبب ومستوى، حتى الحد الأقصى 3 ثم 409.
    for (let level = 1; level <= 3; level += 1) {
      const esc = await http().post(`/admin/tasks/${task.id}/escalate`)
        .set(bearer(adminToken))
        .send({ reason: `تصعيد مستوى ${level}`, expectedVersion: task.version })
        .expect(200);
      task = esc.body.data;
      expect(task.escalationLevel).toBe(level);
    }
    await http().post(`/admin/tasks/${task.id}/escalate`)
      .set(bearer(adminToken))
      .send({ reason: 'تصعيد زائد', expectedVersion: task.version })
      .expect(409);

    res = await status({ status: 'done', expectedVersion: task.version });
    task = res.body.data;
    expect(task.completedAt).toBeTruthy();
    // منجزة لا تنتقل إلا لإعادة فتح، وبسبب فقط.
    await status({ status: 'in_progress', expectedVersion: task.version }, 409);
    await status({ status: 'open', expectedVersion: task.version }, 400);
    res = await status({
      status: 'open', reason: 'ظهرت معلومة جديدة', expectedVersion: task.version,
    });
    task = res.body.data;
    expect(task.completedAt).toBeNull();
    expect(task.reopenedCount).toBe(1);

    res = await status({
      status: 'cancelled', reason: 'لم تعد مطلوبة', expectedVersion: task.version,
    });
    task = res.body.data;
    expect(task.cancelReason).toBe('لم تعد مطلوبة');
    await status({ status: 'waiting', expectedVersion: task.version }, 409);
    // تصعيد/إسناد مهمة منتهية مرفوض.
    await http().post(`/admin/tasks/${task.id}/escalate`)
      .set(bearer(adminToken))
      .send({ reason: 'تصعيد منتهية', expectedVersion: task.version })
      .expect(409);
  });

  it('تعليقات إلحاقية وإخفاء بسبب بلا محو ورفض HTML وهاتف', async () => {
    const supportToken = await inviteAndLogin('770000104', 'support');
    const created = await createTask(adminToken, {
      title: 'مهمة تعليقات', category: 'support',
    });
    const task = created.body.data;

    await http().post(`/admin/tasks/${task.id}/comments`)
      .set(bearer(adminToken))
      .send({ body: '<script>alert(1)</script>' }).expect(400);
    await http().post(`/admin/tasks/${task.id}/comments`)
      .set(bearer(adminToken))
      .send({ body: 'اتصل بالعميل على 771234567' }).expect(400);
    await createTask(adminToken, { title: 'هاتف 771234567 في العنوان' }, 400);

    const comment = await http().post(`/admin/tasks/${task.id}/comments`)
      .set(bearer(adminToken))
      .send({ body: 'راجعت المرجع الآمن وبانتظار رد البائع' }).expect(201);
    const commentId = comment.body.data.id;

    // دعم لا يخفي تعليق غيره، والمالك يخفيه بسبب فيختفي الجسم فقط.
    await http().post(`/admin/tasks/${task.id}/comments/${commentId}/hide`)
      .set(bearer(supportToken)).send({ reason: 'محاولة إخفاء' }).expect(403);
    const hidden = await http()
      .post(`/admin/tasks/${task.id}/comments/${commentId}/hide`)
      .set(bearer(adminToken)).send({ reason: 'معلومة داخلية حساسة' })
      .expect(200);
    expect(hidden.body.data.body).toBeNull();
    expect(hidden.body.data.hidden).toBe(true);
    await http().post(`/admin/tasks/${task.id}/comments/${commentId}/hide`)
      .set(bearer(adminToken)).send({ reason: 'إخفاء ثانٍ' }).expect(409);

    const list = await http().get(`/admin/tasks/${task.id}/comments`)
      .set(bearer(adminToken)).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain('راجعت المرجع');
    // الجسم باقٍ في القاعدة (لا حذف صامت).
    const stored = await prisma.opsTaskComment.findUniqueOrThrow({
      where: { id: commentId },
    });
    expect(stored.body).toContain('راجعت المرجع');
  });

  it('تزامن إصدار 409 بلا كتابة فوق ومنع ازدواج إنشاء بمفتاح عدم تكرار', async () => {
    const created = await createTask(adminToken, { title: 'مهمة تزامن' });
    const task = created.body.data;
    const patch = (title: string) => http().patch(`/admin/tasks/${task.id}`)
      .set(bearer(adminToken))
      .send({ title, expectedVersion: task.version });
    const [a, b] = await Promise.all([patch('عنوان أول'), patch('عنوان ثانٍ')]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const after = await http().get(`/admin/tasks/${task.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(after.body.data.version).toBe(task.version + 1);
    expect(['عنوان أول', 'عنوان ثانٍ']).toContain(after.body.data.title);

    // إنشاء بمفتاح: إعادة الإرسال نفسها تعيد المهمة نفسها.
    const body = {
      title: 'مهمة بمفتاح عدم تكرار', idempotencyKey: 'task-create-key-0001',
    };
    const first = await createTask(adminToken, body);
    const replay = await createTask(adminToken, body);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.meta.idempotentReplay).toBe(true);
    await createTask(adminToken, {
      title: 'عنوان مختلف', idempotencyKey: 'task-create-key-0001',
    }, 409);

    // تزامن إنشاء بالمفتاح نفسه: مهمة واحدة فقط.
    const raceBody = {
      title: 'مهمة سباق إنشاء', idempotencyKey: 'task-create-key-0002',
    };
    const [r1, r2] = await Promise.all([
      http().post('/admin/tasks').set(bearer(adminToken)).send(raceBody),
      http().post('/admin/tasks').set(bearer(adminToken)).send(raceBody),
    ]);
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect(r1.body.data.id).toBe(r2.body.data.id);
    expect(await prisma.opsTask.count({
      where: { createIdempotencyKey: 'task-create-key-0002' },
    })).toBe(1);
  });

  it('صلاحيات فرعية وعزل رؤية وتلاعب فلاتر لا يكشف غير المصرح', async () => {
    const financeToken = await inviteAndLogin('770000102', 'finance');
    const financeId = await staffId('770000102');
    const supportToken = await inviteAndLogin('770000104', 'support');
    const supportId = await staffId('770000104');
    const operationsToken = await inviteAndLogin('770000101', 'operations');

    const financeTask = (await createTask(adminToken, {
      title: 'مهمة مالية سرية داخلياً', category: 'finance',
      assignedToUserId: financeId,
    })).body.data;
    const poolSupport = (await createTask(adminToken, {
      title: 'مهمة دعم غير مسندة', category: 'support',
    })).body.data;
    const poolFinance = (await createTask(adminToken, {
      title: 'مهمة مالية غير مسندة', category: 'finance',
    })).body.data;

    // دعم: لا يرى مهمة المالية المسندة ولا بركة المالية، ويرى بركة الدعم.
    const supportList = await http().get('/admin/tasks?pageSize=100')
      .set(bearer(supportToken)).expect(200);
    const supportIds = supportList.body.data.map((t: { id: string }) => t.id);
    expect(supportIds).toContain(poolSupport.id);
    expect(supportIds).not.toContain(financeTask.id);
    expect(supportIds).not.toContain(poolFinance.id);
    await http().get(`/admin/tasks/${financeTask.id}`)
      .set(bearer(supportToken)).expect(404);
    // تلاعب فلتر المسند إليه لا يكشف.
    const tampered = await http()
      .get(`/admin/tasks?assignedTo=${financeId}`)
      .set(bearer(supportToken)).expect(200);
    expect(tampered.body.data).toHaveLength(0);

    // مالية ترى مهمتها وبركتها؛ عمليات إشرافية ترى الكل.
    const financeList = await http().get('/admin/tasks?pageSize=100')
      .set(bearer(financeToken)).expect(200);
    const financeIds = financeList.body.data.map((t: { id: string }) => t.id);
    expect(financeIds).toContain(financeTask.id);
    expect(financeIds).toContain(poolFinance.id);
    const opsList = await http().get('/admin/tasks?pageSize=100')
      .set(bearer(operationsToken)).expect(200);
    expect(opsList.body.data).toHaveLength(3);

    // دعم ينشئ ويدّعي لنفسه، ولا يسند لغيره ولا يصدّر ولا يفحص مهلة.
    await createTask(supportToken, {
      title: 'مهمة دعم مسندة لغيره', category: 'support',
      assignedToUserId: financeId,
    }, 403);
    const claimed = await http().post(`/admin/tasks/${poolSupport.id}/assign`)
      .set(bearer(supportToken))
      .send({ assignedToUserId: supportId, expectedVersion: poolSupport.version })
      .expect(200);
    expect(claimed.body.data.assignedTo.id).toBe(supportId);
    await http().post(`/admin/tasks/${poolSupport.id}/assign`)
      .set(bearer(supportToken))
      .send({
        assignedToUserId: financeId, reason: 'تحويل ممنوع',
        expectedVersion: claimed.body.data.version,
      }).expect(403);
    await http().get('/admin/tasks/export').set(bearer(supportToken)).expect(403);
    await http().post('/admin/tasks/deadline-check')
      .set(bearer(supportToken)).send({}).expect(403);
    await http().post('/admin/tasks/deadline-check')
      .set(bearer(operationsToken)).send({ withinHours: 24 }).expect(200);
  });

  it('متأخرة وعدّادات ملخص وفلاتر وبحث وترقيم من القاعدة الفعلية', async () => {
    const order = await makeOrder();
    const overdue = (await createTask(adminToken, {
      title: 'مهمة متأخرة حرجة', category: 'operations',
      priority: 'critical', entityType: 'order', entityId: order.id,
      dueAt: new Date(Date.now() - 3_600_000).toISOString(),
    })).body.data;
    expect(overdue.overdue).toBe(true);
    const done = (await createTask(adminToken, { title: 'مهمة ستُنجز' })).body.data;
    await http().post(`/admin/tasks/${done.id}/status`)
      .set(bearer(adminToken))
      .send({ status: 'done', expectedVersion: done.version }).expect(200);
    await createTask(adminToken, {
      title: 'مهمة مستقبلية', priority: 'low',
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const summary = await http().get('/admin/tasks/summary?scope=demo')
      .set(bearer(adminToken)).expect(200);
    expect(summary.body.data.total).toBe(3);
    expect(summary.body.data.open).toBe(2);
    expect(summary.body.data.overdue).toBe(1);
    expect(summary.body.data.criticalOpen).toBe(1);
    expect(summary.body.data.unassignedActive).toBe(2);
    expect(summary.body.data.doneToday).toBe(1);

    const overdueOnly = await http().get('/admin/tasks?overdueOnly=true')
      .set(bearer(adminToken)).expect(200);
    expect(overdueOnly.body.data).toHaveLength(1);
    expect(overdueOnly.body.data[0].id).toBe(overdue.id);

    const search = await http()
      .get(`/admin/tasks?q=${encodeURIComponent(order.orderNumber)}`)
      .set(bearer(adminToken)).expect(200);
    expect(search.body.data).toHaveLength(1);
    const page = await http().get('/admin/tasks?page=2&pageSize=2')
      .set(bearer(adminToken)).expect(200);
    expect(page.body.meta.total).toBe(3);
    expect(page.body.data).toHaveLength(1);
    await http().get('/admin/tasks?bogus=1').set(bearer(adminToken)).expect(400);
    await http().get('/admin/tasks?status=bogus').set(bearer(adminToken)).expect(400);
  });

  it('تصدير CSV/JSON آمن بحقن صيغ واقتطاع وخصوصية وتدقيق تصدير', async () => {
    await createTask(adminToken, {
      title: '=2+5+cmd', description: 'وصف داخلي لا يُصدَّر',
      category: 'operations',
    });
    await createTask(adminToken, {
      title: '@SUM(A1:A9)', category: 'operations',
    });

    const csv = await http().get('/admin/tasks/export?format=csv')
      .set(bearer(adminToken)).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['x-export-truncated']).toBe('false');
    expect(csv.text).toContain("'=2+5+cmd");
    expect(csv.text).toContain("'@SUM(A1:A9)");
    expect(csv.text).not.toContain('وصف داخلي لا يُصدَّر');
    expect(csv.text).not.toContain('770000001');

    const limited = await http().get('/admin/tasks/export?format=json&limit=1')
      .set(bearer(adminToken)).expect(200);
    expect(limited.headers['x-export-truncated']).toBe('true');
    const parsed = JSON.parse(limited.text);
    expect(parsed.truncated).toBe(true);
    expect(parsed.rowCount).toBe(1);
    expect(parsed.totalMatching).toBe(2);
    expect(parsed.rows[0]).not.toHaveProperty('description');

    expect(await prisma.reportAuditLog.count({
      where: { reportKind: 'ops_tasks', action: 'report_export' },
    })).toBe(2);
  });

  it('تنبيه Outbox عند إسناد وتصعيد ومهلة بلا تكرار ورابط داخلي آمن', async () => {
    const operationsToken = await inviteAndLogin('770000101', 'operations');
    const operationsId = await staffId('770000101');
    void operationsToken;
    const task = (await createTask(adminToken, {
      title: 'مهمة تنبيه متأخرة', category: 'operations',
      assignedToUserId: operationsId,
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    })).body.data;

    expect(await prisma.outboxEvent.count({
      where: { eventType: 'ops_task_assigned', recipientUserId: operationsId },
    })).toBe(1);

    // فحص مهلة مرتين: تنبيه واحد فقط بلا تكرار.
    const first = await http().post('/admin/tasks/deadline-check')
      .set(bearer(adminToken)).send({ withinHours: 24 }).expect(200);
    expect(first.body.data.overdue).toBe(1);
    expect(first.body.data.notified).toBe(1);
    expect(first.body.data.noteAr).toContain('لا جدولة');
    const second = await http().post('/admin/tasks/deadline-check')
      .set(bearer(adminToken)).send({ withinHours: 24 }).expect(200);
    expect(second.body.data.notified).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'ops_task_overdue', recipientUserId: operationsId },
    })).toBe(1);

    // تصعيد للمشرف نفسه مرفوض، وللموظف ينبّهه.
    const current = await http().get(`/admin/tasks/${task.id}`)
      .set(bearer(adminToken)).expect(200);
    await http().post(`/admin/tasks/${task.id}/escalate`)
      .set(bearer(adminToken))
      .send({
        reason: 'تصعيد للعمليات', escalatedToUserId: operationsId,
        expectedVersion: current.body.data.version,
      }).expect(200);
    expect(await prisma.outboxEvent.count({
      where: { eventType: 'ops_task_escalated', recipientUserId: operationsId },
    })).toBe(1);

    // معالجة Outbox تنتج إشعارات داخلية برابط /tasks وفئة support.
    await app.get(DeliveryService).processOutboxNow(50);
    const notes = await prisma.notification.findMany({
      where: { userId: operationsId, type: { startsWith: 'ops_task_' } },
    });
    expect(notes.length).toBe(3);
    for (const note of notes) {
      expect(note.linkPath).toBe('/tasks');
      expect(note.category).toBe('support');
      expect(note.entityType).toBe('ops_task');
      expect(JSON.stringify(note)).not.toContain('770000001');
    }
  });

  it('تدقيق مهمة وسجل موحد بمصدر tasks بفاعل ودور وسبب وبلا أسرار', async () => {
    const operationsId = await (async () => {
      await inviteAndLogin('770000101', 'operations');
      return staffId('770000101');
    })();
    const task = (await createTask(adminToken, {
      title: 'مهمة تدقيق', category: 'operations',
      assignedToUserId: operationsId,
    })).body.data;
    await http().post(`/admin/tasks/${task.id}/comments`)
      .set(bearer(adminToken)).send({ body: 'تعليق تدقيق داخلي' }).expect(201);
    const current = await http().get(`/admin/tasks/${task.id}`)
      .set(bearer(adminToken)).expect(200);
    await http().post(`/admin/tasks/${task.id}/status`)
      .set(bearer(adminToken))
      .send({
        status: 'cancelled', reason: 'أُلغيت بعد مراجعة',
        expectedVersion: current.body.data.version,
      }).expect(200);

    const trail = await http().get(`/admin/tasks/${task.id}/audit`)
      .set(bearer(adminToken)).expect(200);
    const actions = trail.body.data.map((r: { action: string }) => r.action);
    expect(actions).toContain('task_created');
    expect(actions).toContain('task_commented');
    expect(actions).toContain('task_cancelled');

    const unified = await http()
      .get(`/admin/audit?source=tasks&targetId=${task.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(unified.body.data.length).toBeGreaterThanOrEqual(3);
    for (const row of unified.body.data) {
      expect(row.source).toBe('tasks');
      expect(row.targetType).toBe('ops_task');
    }
    expect(JSON.stringify(unified.body)).not.toContain('770000001');
  });
});
