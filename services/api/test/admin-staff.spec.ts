import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 18: صلاحيات إدارة فرعية وموظفون وتدقيق موحد ضد PostgreSQL
 * حقيقي معزول. الفرض خادمي على API مباشرة، لا واجهة فقط.
 */
describe('Admin staff roles, permissions and audit (batch 18)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ownerToken: string;
  let customerToken: string;
  let sellerToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function loginRaw(phone: string) {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data as {
      user: Record<string, unknown>;
      tokens: { accessToken: string; refreshToken: string };
    };
  }
  async function login(phone: string): Promise<string> {
    return (await loginRaw(phone)).tokens.accessToken;
  }

  /** دعوة مالك ثم أول دخول OTP يفعّل الدعوة المعلقة. */
  async function inviteAndLogin(phone: string, staffRole: string) {
    const invited = await http().post('/admin/staff/invite')
      .set(bearer(ownerToken))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` })
      .expect(200);
    expect(invited.body.data.mode).toBe('pending_invitation');
    const session = await loginRaw(phone);
    expect(session.user.role).toBe('admin');
    expect(session.user.adminRole).toBe(staffRole);
    expect(session.user.adminStatus).toBe('active');
    return session;
  }

  async function staffIdByPhone(phone: string): Promise<string> {
    const row = await prisma.user.findUniqueOrThrow({
      where: { phone: `+967${phone}` },
    });
    return row.id;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    ownerToken = await login('770000004');
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    driverToken = await login('770000005');
  });

  afterAll(async () => { await app.close(); });

  it('الإدارة المزروعة مالك نشط بكل الصلاحيات، وقائمة الموظفين للمالك فقط', async () => {
    const me = await http().get('/auth/me').set(bearer(ownerToken)).expect(200);
    expect(me.body.data.adminRole).toBe('owner');
    expect(me.body.data.permissions).toContain('staff:manage');
    expect(me.body.data.permissions).toContain('audit:export');
    const list = await http().get('/admin/staff').set(bearer(ownerToken)).expect(200);
    expect(list.body.data.staff).toHaveLength(1);
    expect(list.body.data.staff[0]).toMatchObject({
      id: 'user-demo-admin', staffRole: 'owner', status: 'active', isDemo: true,
    });
    expect(list.body.data.roles).toHaveLength(6);
    await http().get('/admin/staff').expect(401);
    for (const token of [customerToken, sellerToken, driverToken]) {
      await http().get('/admin/staff').set(bearer(token)).expect(403);
      await http().get('/admin/audit').set(bearer(token)).expect(403);
    }
  });

  it('مصفوفة صلاحيات: كل دور يصل لمجاله فقط و403 لغيره مباشرة عبر API', async () => {
    const ops = (await inviteAndLogin('770000101', 'operations')).tokens.accessToken;
    const finance = (await inviteAndLogin('770000102', 'finance')).tokens.accessToken;
    const reviewer = (await inviteAndLogin('770000103', 'reviewer')).tokens.accessToken;
    const support = (await inviteAndLogin('770000104', 'support')).tokens.accessToken;
    const readonly = (await inviteAndLogin('770000105', 'readonly')).tokens.accessToken;

    const reads: Array<[string, string[], string[]]> = [
      // [token, allowed, denied]
      [ops,
        ['/admin/orders', '/admin/drivers', '/admin/delivery-fee-rules', '/admin/reports/cod'],
        ['/admin/seller-payables', '/admin/seller-applications', '/admin/disputes',
         '/admin/reports/operations', '/admin/staff', '/admin/audit', '/admin/payments']],
      [finance,
        ['/admin/seller-payables', '/admin/payments', '/admin/reports/manual-transfer',
         '/admin/reports/seller-settlements', '/admin/orders', '/admin/refunds'],
        ['/admin/seller-applications', '/admin/products', '/admin/staff',
         '/admin/audit']],
      [reviewer,
        ['/admin/seller-applications', '/admin/payments', '/admin/products',
         '/admin/product-images'],
        ['/admin/orders', '/admin/seller-payables', '/admin/disputes',
         '/admin/reports/operations', '/admin/staff']],
      [support,
        ['/admin/disputes', '/admin/returns', '/admin/reviews', '/admin/orders',
         '/admin/refunds'],
        ['/admin/seller-payables', '/admin/seller-applications', '/admin/products',
         '/admin/staff', '/admin/audit']],
      [readonly,
        ['/admin/reports/operations', '/admin/launch-checklist/sanaa',
         '/admin/reports/cod', '/admin/reports/after-sales'],
        ['/admin/orders', '/admin/seller-payables', '/admin/disputes',
         '/admin/payments', '/admin/staff', '/admin/audit']],
    ];
    for (const [token, allowed, denied] of reads) {
      for (const path of allowed) {
        await http().get(path).set(bearer(token)).expect(200);
      }
      for (const path of denied) {
        const res = await http().get(path).set(bearer(token)).expect(403);
        expect(res.body.code).toBe('STAFF_PERMISSION_DENIED');
      }
    }

    // كتابات ممنوعة لكل دور خارج مجاله (تجاوز API مباشرة بلا واجهة)
    const writes: Array<[string, string, string]> = [
      [ops, 'post', '/admin/seller-settlements'],
      [ops, 'post', '/admin/staff/invite'],
      [ops, 'post', '/admin/payments/x/approve'],
      [ops, 'patch', '/admin/launch-checklist/sanaa/hosting'],
      [finance, 'post', '/admin/orders/x/assign-driver'],
      [finance, 'post', '/admin/seller-applications/x/approve'],
      [finance, 'post', '/admin/disputes/x/resolve'],
      [finance, 'post', '/admin/commission-rules'],
      [finance, 'post', '/admin/manual-transfer/accounts'],
      [reviewer, 'post', '/admin/orders/x/assign-driver'],
      [reviewer, 'post', '/admin/seller-settlements'],
      [reviewer, 'post', '/admin/disputes/x/resolve'],
      [support, 'post', '/admin/seller-settlements'],
      [support, 'post', '/admin/payments/x/approve'],
      [support, 'post', '/admin/seller-applications/x/approve'],
      // قراءة فقط لا يكتب شيئاً إطلاقاً
      [readonly, 'patch', '/orders/x/status'],
      [readonly, 'post', '/admin/orders/x/assign-driver'],
      [readonly, 'post', '/admin/seller-settlements'],
      [readonly, 'patch', '/admin/launch-checklist/sanaa/hosting'],
      [readonly, 'post', '/admin/disputes/x/resolve'],
    ];
    for (const [token, method, path] of writes) {
      const req = method === 'patch' ? http().patch(path) : http().post(path);
      const res = await req.set(bearer(token))
        .send({ reason: 'محاولة تجاوز', status: 'confirmed', staffRole: 'owner', phone: '770000199' })
        .expect(403);
      expect(res.body.code).toBe('STAFF_PERMISSION_DENIED');
    }

    // كتابات مسموحة في المجال تصل للمعالج (404 لمعرّف وهمي، لا 403)
    for (const [token, path] of [
      [finance, '/admin/shipments/x/settle'],
      [reviewer, '/admin/seller-applications/x/approve'],
      [support, '/admin/disputes/x/start-review'],
    ] as Array<[string, string]>) {
      const res = await http().post(path).set(bearer(token)).send({ reason: 'فحص' });
      expect(res.status).not.toBe(403);
    }
    // عمليات يؤكد طلباً حقيقياً
    const order = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
      paymentMethod: 'cod',
    }).expect(201);
    await http().patch(`/orders/${order.body.data.id}/status`)
      .set(bearer(ops)).send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.body.data.id}/status`)
      .set(bearer(readonly)).send({ status: 'preparing' }).expect(403);
  });

  it('دعوة: عميل قائم يُرقّى وتُبطل جلساته، بائع يُرفض، ومعلقة تُفعَّل بأول OTP', async () => {
    const customerSession = await loginRaw('770000002');
    const promoted = await http().post('/admin/staff/invite')
      .set(bearer(ownerToken))
      .send({ phone: '770000002', staffRole: 'support', reason: 'دعم صنعاء' })
      .expect(200);
    expect(promoted.body.data.mode).toBe('activated_existing_account');
    // جلسة العميل القديمة مبطلة التجديد
    await http().post('/auth/refresh')
      .send({ refreshToken: customerSession.tokens.refreshToken }).expect(401);
    const relogin = await loginRaw('770000002');
    expect(relogin.user.adminRole).toBe('support');

    await http().post('/admin/staff/invite').set(bearer(ownerToken))
      .send({ phone: '770000003', staffRole: 'finance' })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('STAFF_ROLE_CONFLICT'));
    await http().post('/admin/staff/invite').set(bearer(ownerToken))
      .send({ phone: '770000004', staffRole: 'finance' }).expect(409);
    await http().post('/admin/staff/invite').set(bearer(ownerToken))
      .send({ phone: '123', staffRole: 'finance' }).expect(400);
    await http().post('/admin/staff/invite').set(bearer(ownerToken))
      .send({ phone: '770000110', staffRole: 'superuser' }).expect(400);

    // إلغاء دعوة معلقة: الرقم يدخل عميلاً لا إدارة
    const invited = await http().post('/admin/staff/invite')
      .set(bearer(ownerToken))
      .send({ phone: '770000111', staffRole: 'finance' }).expect(200);
    await http().post(
      `/admin/staff/invitations/${invited.body.data.invitation.id}/revoke`,
    ).set(bearer(ownerToken)).send({ reason: 'تغيّرت الخطة' }).expect(200);
    const asCustomer = await loginRaw('770000111');
    expect(asCustomer.user.role).toBe('customer');
  });

  it('تعليق يبطل الجلسة فوراً ويمنع الدخول، وإعادة تفعيل تعيده، وإلغاء يعيده عميلاً', async () => {
    const session = await inviteAndLogin('770000120', 'operations');
    const id = await staffIdByPhone('770000120');
    await http().get('/admin/orders').set(bearer(session.tokens.accessToken)).expect(200);

    await http().post(`/admin/staff/${id}/suspend`).set(bearer(ownerToken))
      .send({ reason: 'إجازة تحقيق' }).expect(200);
    // رمز الوصول القائم يُرفض فوراً والتجديد مبطل
    await http().get('/admin/orders').set(bearer(session.tokens.accessToken)).expect(401);
    await http().post('/auth/refresh')
      .send({ refreshToken: session.tokens.refreshToken }).expect(401);
    // دخول OTP جديد ممنوع أثناء التعليق
    const req = await http().post('/auth/otp/request').send({ phone: '770000120' }).expect(200);
    await http().post('/auth/otp/verify')
      .send({ phone: '770000120', code: req.body.data.devOtp })
      .expect(403)
      .expect((res) => expect(res.body.code).toBe('STAFF_SUSPENDED'));

    await http().post(`/admin/staff/${id}/reactivate`).set(bearer(ownerToken))
      .send({ reason: 'انتهى التحقيق' }).expect(200);
    const back = await loginRaw('770000120');
    await http().get('/admin/orders').set(bearer(back.tokens.accessToken)).expect(200);

    await http().post(`/admin/staff/${id}/revoke`).set(bearer(ownerToken))
      .send({ reason: 'انتهت الخدمة' }).expect(200);
    // الدفعة 23: إبطال عائلة الجلسة يرفض رمز الوصول فوراً 401
    // (قبلها كان يعيش حتى انتهائه فيرد 403 لدور العميل).
    await http().get('/admin/orders').set(bearer(back.tokens.accessToken)).expect(401);
    const asCustomer = await loginRaw('770000120');
    expect(asCustomer.user.role).toBe('customer');
    await http().get('/admin/orders')
      .set(bearer(asCustomer.tokens.accessToken)).expect(403);
  });

  it('آخر مالك: لا خفض ولا تعليق ولا إلغاء للذات، وتغيير دور يسري فوراً على الجلسة', async () => {
    const ownerId = 'user-demo-admin';
    for (const attempt of [
      () => http().patch(`/admin/staff/${ownerId}/role`).set(bearer(ownerToken))
        .send({ staffRole: 'finance', reason: 'خفض ذاتي' }),
      () => http().post(`/admin/staff/${ownerId}/suspend`).set(bearer(ownerToken))
        .send({ reason: 'تعليق ذاتي' }),
      () => http().post(`/admin/staff/${ownerId}/revoke`).set(bearer(ownerToken))
        .send({ reason: 'إلغاء ذاتي' }),
    ]) {
      const res = await attempt().expect(409);
      expect(res.body.code).toBe('LAST_ACTIVE_OWNER');
    }

    const ops = await inviteAndLogin('770000130', 'operations');
    const opsId = await staffIdByPhone('770000130');
    await http().get('/admin/seller-payables')
      .set(bearer(ops.tokens.accessToken)).expect(403);
    await http().patch(`/admin/staff/${opsId}/role`).set(bearer(ownerToken))
      .send({ staffRole: 'finance', reason: 'نقل للمالية' }).expect(200);
    // نفس رمز الوصول: الصلاحية من القاعدة كل طلب
    await http().get('/admin/seller-payables')
      .set(bearer(ops.tokens.accessToken)).expect(200);
    await http().post('/admin/orders/x/assign-driver')
      .set(bearer(ops.tokens.accessToken))
      .send({ driverUserId: 'user-demo-driver' }).expect(403);
    const me = await http().get('/auth/me')
      .set(bearer(ops.tokens.accessToken)).expect(200);
    expect(me.body.data.adminRole).toBe('finance');
  });

  it('تزامن خفض مالكين أخيرين لا يترك صفر مالك نشط', async () => {
    const second = await inviteAndLogin('770000140', 'owner');
    const secondId = await staffIdByPhone('770000140');
    const [a, b] = await Promise.all([
      http().patch(`/admin/staff/${secondId}/role`).set(bearer(ownerToken))
        .send({ staffRole: 'finance', reason: 'خفض متزامن أ' }),
      http().patch('/admin/staff/user-demo-admin/role')
        .set(bearer(second.tokens.accessToken))
        .send({ staffRole: 'finance', reason: 'خفض متزامن ب' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const owners = await prisma.user.count({
      where: { role: 'admin', adminRole: 'owner', adminStatus: 'active' },
    });
    expect(owners).toBe(1);
  });

  it('فصل مهام مال: معدّ التسوية لا يعتمد ولا يصرف، والمعتمِد لا يصرف، وثالث يصرف', async () => {
    const finance1 = (await inviteAndLogin('770000150', 'finance')).tokens.accessToken;
    const finance2 = (await inviteAndLogin('770000151', 'finance')).tokens.accessToken;
    // طلب COD مسلّم محصّل يولّد مستحقاً متاحاً
    const orderRes = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 2 }],
      paymentMethod: 'cod',
    }).expect(201);
    const order = orderRes.body.data;
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'preparing' }).expect(200);
    const assigned = await http().post(`/admin/orders/${order.id}/assign-driver`)
      .set(bearer(ownerToken)).send({ driverUserId: 'user-demo-driver' }).expect(201);
    const shipment = assigned.body.data;
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(bearer(driverToken)).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: order.totalYer }).expect(201);
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(customerToken)).expect(200);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp }).expect(200);

    const payables = await http().get('/admin/seller-payables')
      .set(bearer(finance1)).expect(200);
    expect(payables.body.data).toHaveLength(1);
    const settlement = await http().post('/admin/seller-settlements')
      .set(bearer(finance1))
      .send({ sellerId: 'seller-alnoor-demo', items: [{ payableId: payables.body.data[0].id }] })
      .expect(201);
    const id = settlement.body.data.id;
    await http().post(`/admin/seller-settlements/${id}/submit`)
      .set(bearer(finance1)).send({}).expect(200);
    await http().post(`/admin/seller-settlements/${id}/approve`)
      .set(bearer(finance1)).send({})
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('SETTLEMENT_SEPARATION_REQUIRED'));
    await http().post(`/admin/seller-settlements/${id}/approve`)
      .set(bearer(ownerToken)).send({ note: 'مطابق' }).expect(200);
    const payBody = {
      payoutReference: 'PAYOUT-B18-1', reason: 'صرف موثق',
      amountYer: settlement.body.data.netYer, currency: 'YER',
    };
    await http().post(`/admin/seller-settlements/${id}/pay`)
      .set(bearer(ownerToken)).send(payBody).expect(409);
    await http().post(`/admin/seller-settlements/${id}/pay`)
      .set(bearer(finance1)).send(payBody).expect(409);
    const paid = await http().post(`/admin/seller-settlements/${id}/pay`)
      .set(bearer(finance2)).send(payBody).expect(200);
    expect(paid.body.data.status).toBe('PAID');
  });

  it('تدقيق موحد: بحث بفاعل وإجراء وهدف ووقت، وتصدير آمن بلا أسرار ومدقّق نفسه', async () => {
    const finance = await inviteAndLogin('770000160', 'finance');
    const financeId = await staffIdByPhone('770000160');
    await http().patch(`/admin/staff/${financeId}/role`).set(bearer(ownerToken))
      .send({ staffRole: 'readonly', reason: '=2+5 رمز التحقق 123456 هاتف +967770000160' })
      .expect(200);
    await http().post(`/admin/staff/${financeId}/suspend`).set(bearer(ownerToken))
      .send({ reason: 'فحص تدقيق' }).expect(200);

    const bySource = await http()
      .get('/admin/audit?source=admin_staff&pageSize=100')
      .set(bearer(ownerToken)).expect(200);
    const actions = bySource.body.data.map((r: { action: string }) => r.action);
    expect(actions).toContain('staff_invited');
    expect(actions).toContain('staff_invitation_accepted');
    expect(actions).toContain('staff_role_changed');
    expect(actions).toContain('staff_suspended');
    const roleChange = bySource.body.data.find(
      (r: { action: string }) => r.action === 'staff_role_changed',
    );
    expect(roleChange.actorUserId).toBe('user-demo-admin');
    expect(roleChange.targetId).toBe(financeId);
    expect(roleChange.reason).not.toContain('123456');
    expect(roleChange.reason).not.toContain('770000160');

    const byActor = await http()
      .get('/admin/audit?actorUserId=user-demo-admin&action=staff_suspended')
      .set(bearer(ownerToken)).expect(200);
    expect(byActor.body.meta.total).toBe(1);
    const byTarget = await http()
      .get(`/admin/audit?targetId=${financeId}`)
      .set(bearer(ownerToken)).expect(200);
    expect(byTarget.body.meta.total).toBeGreaterThanOrEqual(3);
    const future = await http()
      .get('/admin/audit?from=2999-01-01T00:00:00Z')
      .set(bearer(ownerToken)).expect(200);
    expect(future.body.meta.total).toBe(0);
    await http().get('/admin/audit?from=not-a-date')
      .set(bearer(ownerToken)).expect(400);
    // مصادر قائمة أخرى في العرض نفسه (هوية على الأقل)
    const authRows = await http().get('/admin/audit?source=auth&action=otp_verified')
      .set(bearer(ownerToken)).expect(200);
    expect(authRows.body.meta.total).toBeGreaterThan(0);
    expect(JSON.stringify(authRows.body)).not.toContain('devOtp');

    // غير المالك لا بحث ولا تصدير
    await http().post(`/admin/staff/${financeId}/reactivate`)
      .set(bearer(ownerToken)).send({}).expect(200);
    const financeToken = await login('770000160');
    await http().get('/admin/audit').set(bearer(financeToken)).expect(403);
    await http().get('/admin/audit/export?format=csv')
      .set(bearer(financeToken)).expect(403);
    void finance;

    const csv = await http().get('/admin/audit/export?format=csv&source=admin_staff')
      .set(bearer(ownerToken)).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('staff_role_changed');
    expect(csv.text).toContain(`"'=2+5`);
    expect(csv.text).not.toContain('123456');
    expect(csv.text).not.toContain('+967770000160');

    const json = await http().get('/admin/audit/export?format=json&limit=5')
      .set(bearer(ownerToken)).expect(200);
    const parsed = JSON.parse(json.text);
    expect(parsed.rows.length).toBeLessThanOrEqual(5);

    // التصدير نفسه مدقّق
    const exportsAudit = await http()
      .get('/admin/audit?action=audit_exported')
      .set(bearer(ownerToken)).expect(200);
    expect(exportsAudit.body.meta.total).toBe(2);
  });
});
