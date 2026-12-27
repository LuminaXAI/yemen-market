import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 23: أمان حسابات وجلسات ضد PostgreSQL حقيقي معزول —
 * عائلات جلسات وخمول/مطلق وإعادة استخدام، حدود OTP وقفل متدرج
 * وأخطاء موحدة، تغيير هاتف مزدوج، تعطيل/حذف بمهلة وحواجز،
 * تصدير معزول منتهٍ، وصلاحيات إدارة أمن. OTP تجريبي موسوم فقط.
 */

const UA_ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';
const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';

describe('Account security (batch 23)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let exportDir: string;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string;
  let adminToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function loginFull(phone: string, ua = UA_DESKTOP, extra: Record<string, unknown> = {}) {
    const req = await http().post('/auth/otp/request')
      .set('User-Agent', ua).send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .set('User-Agent', ua)
      .send({ phone, code: req.body.data.devOtp, ...extra }).expect(200);
    return verify.body.data as {
      user: { id: string; role: string; phone: string };
      tokens: { accessToken: string; refreshToken: string };
      isNewUser: boolean;
    };
  }
  async function login(phone: string, ua = UA_DESKTOP): Promise<string> {
    return (await loginFull(phone, ua)).tokens.accessToken;
  }

  async function createOrder(token: string) {
    const res = await http().post('/orders').set(bearer(token)).send({
      customerName: 'عميل اختبار أمان', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
      paymentMethod: 'cod',
    }).expect(201);
    return res.body.data;
  }

  beforeAll(async () => {
    process.env.OTP_LOCKOUT_FAIL_THRESHOLD = '3';
    process.env.OTP_IP_MAX_REQUESTS_PER_HOUR = '12';
    exportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-exports-'));
    process.env.ACCOUNT_EXPORT_STORAGE_DIR = exportDir;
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
    adminToken = await login('770000004');
    driverToken = await login('770000005');
  });

  afterAll(async () => {
    delete process.env.OTP_LOCKOUT_FAIL_THRESHOLD;
    delete process.env.OTP_IP_MAX_REQUESTS_PER_HOUR;
    delete process.env.ACCOUNT_EXPORT_STORAGE_DIR;
    await fs.rm(exportDir, { recursive: true, force: true });
    await app.close();
  });

  it('lists session families with safe device info and current flag; revoke one kills only it', async () => {
    const a = await loginFull('770000001', UA_ANDROID);
    const b = await loginFull('770000001', UA_DESKTOP);
    const list = await http().get('/auth/sessions')
      .set(bearer(b.tokens.accessToken)).expect(200);
    const sessions = list.body.data.sessions;
    expect(sessions.length).toBeGreaterThanOrEqual(3);
    const current = sessions.find((s: { isCurrent: boolean }) => s.isCurrent);
    expect(current.browser).toBe('Chrome');
    expect(current.os).toBe('Windows');
    const android = sessions.find((s: { os: string }) => s.os === 'Android');
    expect(android.deviceType).toBe('mobile');
    expect(android.isCurrent).toBe(false);
    const raw = JSON.stringify(list.body);
    expect(raw).not.toContain('tokenHash');
    expect(raw).not.toContain(a.tokens.refreshToken);
    // عزل: عميل آخر لا يخرج جلسة ليست له.
    await http().post(`/auth/sessions/${android.familyId}/revoke`)
      .set(bearer(customer2Token)).expect(404);
    // إخراج جلسة الأندرويد يقتل Refresh ورمز وصولها فوراً.
    await http().post(`/auth/sessions/${android.familyId}/revoke`)
      .set(bearer(b.tokens.accessToken)).expect(200);
    await http().post('/auth/refresh')
      .send({ refreshToken: a.tokens.refreshToken }).expect(401);
    await http().get('/auth/me').set(bearer(a.tokens.accessToken)).expect(401);
    await http().get('/auth/me').set(bearer(b.tokens.accessToken)).expect(200);
  });

  it('revoke-others keeps current; revoke-all kills current too', async () => {
    const a = await loginFull('770000001', UA_ANDROID);
    const b = await loginFull('770000001', UA_DESKTOP);
    const res = await http().post('/auth/sessions/revoke-others')
      .set(bearer(b.tokens.accessToken)).expect(200);
    expect(res.body.data.revokedFamilies).toBeGreaterThanOrEqual(2);
    await http().post('/auth/refresh')
      .send({ refreshToken: a.tokens.refreshToken }).expect(401);
    const refreshed = await http().post('/auth/refresh')
      .send({ refreshToken: b.tokens.refreshToken }).expect(200);
    const current = refreshed.body.data.tokens;
    await http().post('/auth/sessions/revoke-all')
      .set(bearer(current.accessToken)).expect(200);
    await http().get('/auth/me').set(bearer(current.accessToken)).expect(401);
    await http().post('/auth/refresh')
      .send({ refreshToken: current.refreshToken }).expect(401);
  });

  it('refresh reuse revokes only its family; other family survives with alert', async () => {
    const a = await loginFull('770000001', UA_ANDROID);
    const b = await loginFull('770000001', UA_DESKTOP);
    const rotated = await http().post('/auth/refresh')
      .send({ refreshToken: a.tokens.refreshToken }).expect(200);
    const reuse = await http().post('/auth/refresh')
      .send({ refreshToken: a.tokens.refreshToken }).expect(401);
    expect(reuse.body.code).toBe('REFRESH_REUSE_DETECTED');
    await http().post('/auth/refresh')
      .send({ refreshToken: rotated.body.data.tokens.refreshToken }).expect(401);
    const bRefreshed = await http().post('/auth/refresh')
      .send({ refreshToken: b.tokens.refreshToken }).expect(200);
    const notes = await http().get('/notifications?pageSize=50')
      .set(bearer(bRefreshed.body.data.tokens.accessToken)).expect(200);
    expect(notes.body.data.some(
      (n: { type: string }) => n.type === 'security_refresh_reuse',
    )).toBe(true);
  });

  it('idle and absolute expiry revoke the family with explicit reasons', async () => {
    const a = await loginFull('771444555');
    await prisma.refreshSession.updateMany({
      where: { userId: a.user.id, revokedAt: null },
      data: {
        createdAt: new Date(Date.now() - 8 * 86400000),
        lastSeenAt: new Date(Date.now() - 8 * 86400000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const idle = await http().post('/auth/refresh')
      .send({ refreshToken: a.tokens.refreshToken }).expect(401);
    expect(idle.body.code).toBe('REFRESH_EXPIRED');
    const idleRow = await prisma.refreshSession.findFirst({
      where: { userId: a.user.id }, orderBy: { createdAt: 'desc' },
    });
    expect(idleRow?.revokeReason).toBe('idle_expired');

    const b = await loginFull('771444556');
    const past = new Date(Date.now() - 1000);
    await prisma.refreshSession.updateMany({
      where: { userId: b.user.id, revokedAt: null },
      data: {
        createdAt: new Date(Date.now() - 31 * 86400000),
        lastSeenAt: new Date(Date.now() - 31 * 86400000),
        expiresAt: past, absoluteExpiresAt: past,
      },
    });
    await http().post('/auth/refresh')
      .send({ refreshToken: b.tokens.refreshToken }).expect(401);
    const absRow = await prisma.refreshSession.findFirst({
      where: { userId: b.user.id }, orderBy: { createdAt: 'desc' },
    });
    expect(absRow?.revokeReason).toBe('absolute_expired');
  });

  it('new approximate device alerts internally; same device does not repeat', async () => {
    await loginFull('771555666', UA_DESKTOP);
    const second = await loginFull('771555666', UA_ANDROID);
    const notes1 = await http().get('/notifications?pageSize=50')
      .set(bearer(second.tokens.accessToken)).expect(200);
    const alerts1 = notes1.body.data.filter(
      (n: { type: string }) => n.type === 'security_new_device',
    );
    expect(alerts1).toHaveLength(1);
    const third = await loginFull('771555666', UA_ANDROID);
    const notes2 = await http().get('/notifications?pageSize=50')
      .set(bearer(third.tokens.accessToken)).expect(200);
    expect(notes2.body.data.filter(
      (n: { type: string }) => n.type === 'security_new_device',
    )).toHaveLength(1);
  });

  it('OTP verify errors are unified and audit phones are masked', async () => {
    const noChallenge = await http().post('/auth/otp/verify')
      .send({ phone: '771666777', code: '123456' }).expect(401);
    const req = await http().post('/auth/otp/request')
      .send({ phone: '771666778' }).expect(200);
    const wrongCode = req.body.data.devOtp === '000000' ? '111111' : '000000';
    const wrong = await http().post('/auth/otp/verify')
      .send({ phone: '771666778', code: wrongCode }).expect(401);
    await prisma.otpChallenge.updateMany({
      where: { phone: '+967771666778' },
      data: {
        createdAt: new Date(Date.now() - 10 * 60000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const expired = await http().post('/auth/otp/verify')
      .send({ phone: '771666778', code: req.body.data.devOtp }).expect(401);
    for (const res of [noChallenge, wrong, expired]) {
      expect(res.body.code).toBe('OTP_INVALID');
      expect(res.body.messageAr).toBe(noChallenge.body.messageAr);
    }
    const audit = await http().get('/auth/audit').set(bearer(adminToken)).expect(200);
    const raw = JSON.stringify(audit.body);
    expect(raw).not.toContain('+967771666778');
    expect(raw).toContain('•');
  });

  it('progressive OTP lockout: locks, blocks request, escalates, then recovers', async () => {
    const phone = '771333444';
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const wrong = req.body.data.devOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i += 1) {
      await http().post('/auth/otp/verify').send({ phone, code: wrong }).expect(401);
    }
    // مقفل الآن: حتى الرمز الصحيح وطلب جديد يُرفضان برسالة موحدة.
    const locked = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(429);
    expect(locked.body.code).toBe('OTP_RATE_LIMITED');
    await http().post('/auth/otp/request').send({ phone }).expect(429);
    const row1 = await prisma.otpLockout.findFirst();
    expect(row1?.lockLevel).toBe(1);
    const firstMinutes =
      (row1!.lockedUntil!.getTime() - Date.now()) / 60000;
    expect(firstMinutes).toBeGreaterThan(3);
    expect(firstMinutes).toBeLessThanOrEqual(5);
    // انتهاء القفل يعيد الإمكان (لا حبس دائم).
    await prisma.otpLockout.updateMany({
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    await prisma.otpChallenge.updateMany({
      where: { phone: `+967${phone}` },
      data: { createdAt: new Date(Date.now() - 2 * 60000) },
    });
    const req2 = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const wrong2 = req2.body.data.devOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i += 1) {
      await http().post('/auth/otp/verify').send({ phone, code: wrong2 }).expect(401);
    }
    const row2 = await prisma.otpLockout.findFirst();
    expect(row2?.lockLevel).toBe(2);
    const secondMinutes =
      (row2!.lockedUntil!.getTime() - Date.now()) / 60000;
    expect(secondMinutes).toBeGreaterThan(5); // متدرج: أطول من الأول
  });

  it('OTP request IP-prefix limit is enforced with a uniform message', async () => {
    const headers = { 'x-ym-client-ip-prefix': '203.0.113.0/24' };
    for (let i = 0; i < 12; i += 1) {
      await http().post('/auth/otp/request').set(headers)
        .send({ phone: `771888${String(100 + i)}` }).expect(200);
    }
    const limited = await http().post('/auth/otp/request').set(headers)
      .send({ phone: '771888999' }).expect(429);
    expect(limited.body.code).toBe('OTP_RATE_LIMITED');
    // بادئة أخرى لا تتأثر.
    await http().post('/auth/otp/request')
      .set({ 'x-ym-client-ip-prefix': '198.51.100.0/24' })
      .send({ phone: '771888999' }).expect(200);
  });

  it('phone change dual verification keeps orders/store links and revokes sessions', async () => {
    const order = await createOrder(customerToken);
    const req = await http().post('/account/phone-change/request')
      .set(bearer(customerToken)).send({ newPhone: '771222333' }).expect(200);
    expect(req.body.data.isDemoOtp).toBe(true);
    const wrong = await http().post('/account/phone-change/verify')
      .set(bearer(customerToken))
      .send({
        requestId: req.body.data.requestId,
        currentCode: '000000', newCode: req.body.data.devNewOtp,
      });
    // قد يصادف 000000 أن يكون الرمز نفسه نادراً؛ عندها النجاح مقبول.
    if (wrong.status !== 200) {
      expect(wrong.status).toBe(401);
      expect(wrong.body.code).toBe('OTP_INVALID');
      await http().post('/account/phone-change/verify')
        .set(bearer(customerToken))
        .send({
          requestId: req.body.data.requestId,
          currentCode: req.body.data.devCurrentOtp,
          newCode: req.body.data.devNewOtp,
        }).expect(200);
    }
    await http().get('/auth/me').set(bearer(customerToken)).expect(401);
    const relogin = await loginFull('771222333');
    expect(relogin.user.role).toBe('customer');
    const orders = await http().get('/orders')
      .set(bearer(relogin.tokens.accessToken)).expect(200);
    expect(JSON.stringify(orders.body)).toContain(order.orderNumber);
  });

  it('phone change rejects taken numbers and concurrent pending claims', async () => {
    const taken = await http().post('/account/phone-change/request')
      .set(bearer(customerToken)).send({ newPhone: '770000002' }).expect(409);
    expect(taken.body.code).toBe('PHONE_UNAVAILABLE');
    const first = await http().post('/account/phone-change/request')
      .set(bearer(customerToken)).send({ newPhone: '771999000' });
    const second = await http().post('/account/phone-change/request')
      .set(bearer(customer2Token)).send({ newPhone: '771999000' });
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    // بائع يغيّر رقمه ويبقى بائعاً بمتجره.
    const sellerReq = await http().post('/account/phone-change/request')
      .set(bearer(sellerToken)).send({ newPhone: '771999111' }).expect(200);
    await http().post('/account/phone-change/verify')
      .set(bearer(sellerToken))
      .send({
        requestId: sellerReq.body.data.requestId,
        currentCode: sellerReq.body.data.devCurrentOtp,
        newCode: sellerReq.body.data.devNewOtp,
      }).expect(200);
    const seller = await loginFull('771999111');
    expect(seller.user.role).toBe('seller');
    await http().get('/seller/products')
      .set(bearer(seller.tokens.accessToken)).expect(200);
  });

  it('deactivate blocks login until explicit reactivation with OTP', async () => {
    const data = await loginFull('771777888');
    await http().post('/account/deactivate')
      .set(bearer(data.tokens.accessToken)).send({}).expect(400);
    await http().post('/account/deactivate')
      .set(bearer(data.tokens.accessToken)).send({ confirm: true }).expect(200);
    await http().get('/auth/me').set(bearer(data.tokens.accessToken)).expect(401);
    await http().post('/auth/refresh')
      .send({ refreshToken: data.tokens.refreshToken }).expect(401);
    const req = await http().post('/auth/otp/request')
      .send({ phone: '771777888' }).expect(200);
    const blocked = await http().post('/auth/otp/verify')
      .send({ phone: '771777888', code: req.body.data.devOtp }).expect(403);
    expect(blocked.body.code).toBe('ACCOUNT_DEACTIVATED');
    const req2 = await http().post('/auth/otp/request')
      .send({ phone: '771777888' });
    // تهدئة إعادة الإرسال قد تمنع رمزاً فورياً؛ عندها نرجع بالتحدي زمنياً.
    let code = req2.body?.data?.devOtp as string | undefined;
    if (!code) {
      await prisma.otpChallenge.updateMany({
        where: { phone: '+967771777888' },
        data: { createdAt: new Date(Date.now() - 2 * 60000) },
      });
      const req3 = await http().post('/auth/otp/request')
        .send({ phone: '771777888' }).expect(200);
      code = req3.body.data.devOtp;
    }
    const back = await http().post('/auth/otp/verify')
      .send({ phone: '771777888', code, reactivate: true }).expect(200);
    expect(back.body.data.user.accountStatus).toBe('active');
  });

  it('deletion blockers: active order, active store, last owner', async () => {
    await createOrder(customerToken);
    const orderBlocked = await http().post('/account/deletion/request')
      .set(bearer(customerToken)).send({ confirm: true }).expect(409);
    expect(orderBlocked.body.code).toBe('ACCOUNT_DELETION_BLOCKED');
    expect(orderBlocked.body.messageAr).toContain('طلب');
    const sellerBlocked = await http().post('/account/deletion/request')
      .set(bearer(sellerToken)).send({ confirm: true }).expect(409);
    expect(sellerBlocked.body.messageAr).toContain('متجرك نشط');
    const ownerBlocked = await http().post('/account/deletion/request')
      .set(bearer(adminToken)).send({ confirm: true }).expect(409);
    expect(ownerBlocked.body.messageAr).toContain('آخر مالك');
    const driverBlocked = await http().post('/account/deactivate')
      .set(bearer(driverToken)).send({ confirm: true });
    // سائق بلا مهام نشطة يمكنه التعطيل؛ لا نفترض مهمة مزروعة.
    expect([200, 409]).toContain(driverBlocked.status);
  });

  it('deletion grace can be cancelled by reactivation; execution anonymizes', async () => {
    const data = await loginFull('771666000');
    const cancelledOrder = await createOrder(data.tokens.accessToken);
    await http().post(`/orders/${cancelledOrder.id}/cancel`)
      .set(bearer(data.tokens.accessToken)).send({}).expect(200);
    await http().post('/customer/addresses')
      .set(bearer(data.tokens.accessToken))
      .send({
        recipientName: 'اسم شخصي', phone: '771666000',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        street: 'شارع شخصي', isDefault: true,
      }).expect(201);
    const req = await http().post('/account/deletion/request')
      .set(bearer(data.tokens.accessToken)).send({ confirm: true }).expect(200);
    expect(req.body.data.deletionPending).toBe(true);
    await http().get('/auth/me').set(bearer(data.tokens.accessToken)).expect(401);
    // إلغاء ضمن المهلة بإعادة تفعيل صريحة.
    await prisma.otpChallenge.updateMany({
      where: { phone: '+967771666000' },
      data: { createdAt: new Date(Date.now() - 2 * 60000) },
    });
    const otp = await http().post('/auth/otp/request')
      .send({ phone: '771666000' }).expect(200);
    const back = await http().post('/auth/otp/verify')
      .send({ phone: '771666000', code: otp.body.data.devOtp, reactivate: true })
      .expect(200);
    expect(back.body.data.user.accountStatus).toBe('active');
    // طلب حذف ثانٍ ثم تنفيذ بعد المهلة (تقديم الموعد في القاعدة).
    await http().post('/account/deletion/request')
      .set(bearer(back.body.data.tokens.accessToken))
      .send({ confirm: true }).expect(200);
    await prisma.user.update({
      where: { id: data.user.id },
      data: { deletionScheduledAt: new Date(Date.now() - 1000) },
    });
    const run = await http().post('/admin/account-security/deletions/run-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(run.body.data.results).toEqual([
      { userId: data.user.id, status: 'deleted' },
    ]);
    const row = await prisma.user.findUnique({ where: { id: data.user.id } });
    expect(row?.accountStatus).toBe('deleted');
    expect(row?.phone.startsWith('deleted:')).toBe(true);
    expect(row?.nameAr).toBeNull();
    expect(await prisma.customerAddress.count({
      where: { customerId: data.user.id },
    })).toBe(0);
    const orderRow = await prisma.order.findUnique({
      where: { id: cancelledOrder.id },
    });
    expect(orderRow?.customerName).toBe('عميل محذوف');
    expect(orderRow?.phone).toContain('•');
    expect(orderRow?.totalYer).toBe(cancelledOrder.totalYer);
    // الرقم القديم صار حراً لحساب جديد لا يرث شيئاً.
    const fresh = await loginFull('771666000');
    expect(fresh.isNewUser).toBe(true);
    expect(fresh.user.id).not.toBe(data.user.id);
  });

  it('data export is isolated, signed, checksummed, expiring and rate limited', async () => {
    const orderA = await createOrder(customerToken);
    const orderB = await createOrder(customer2Token);
    const created = await http().post('/account/data-export')
      .set(bearer(customerToken)).send({ format: 'json' }).expect(201);
    expect(created.body.data.status).toBe('ready');
    expect(created.body.data.sha256).toHaveLength(64);
    const link = await http()
      .post(`/account/data-export/${created.body.data.id}/download-link`)
      .set(bearer(customerToken)).expect(200);
    const download = await http().get(`/${link.body.data.downloadPath}`)
      .set(bearer(customerToken)).expect(200);
    const text = JSON.stringify(download.body);
    expect(text).toContain(orderA.orderNumber);
    expect(text).not.toContain(orderB.orderNumber);
    expect(text).not.toContain('tokenHash');
    expect(text).not.toContain('refreshToken');
    expect(download.headers['cache-control']).toContain('no-store');
    // مستخدم آخر لا ينزّل برابط غيره ولو امتلكه.
    await http().get(`/${link.body.data.downloadPath}`)
      .set(bearer(customer2Token)).expect(403);
    await http().post(`/account/data-export/${created.body.data.id}/download-link`)
      .set(bearer(customer2Token)).expect(404);
    // CSV يعمل ويحمل الطلب نفسه.
    const csv = await http().post('/account/data-export')
      .set(bearer(customerToken)).send({ format: 'csv' }).expect(201);
    const csvLink = await http()
      .post(`/account/data-export/${csv.body.data.id}/download-link`)
      .set(bearer(customerToken)).expect(200);
    const csvDownload = await http().get(`/${csvLink.body.data.downloadPath}`)
      .set(bearer(customerToken)).expect(200);
    expect(csvDownload.text).toContain(orderA.orderNumber);
    // انتهاء: تقديم الموعد ثم القائمة تُظهر منتهياً والرابط يُرفض.
    await prisma.dataExportRequest.update({
      where: { id: created.body.data.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const list = await http().get('/account/data-export')
      .set(bearer(customerToken)).expect(200);
    expect(list.body.data.exports.find(
      (e: { id: string }) => e.id === created.body.data.id,
    ).status).toBe('expired');
    await http().post(`/account/data-export/${created.body.data.id}/download-link`)
      .set(bearer(customerToken)).expect(404);
    // حد يومي: أُنشئ تصديران، ثالث ينجح ورابع يُرفض.
    await http().post('/account/data-export')
      .set(bearer(customerToken)).send({ format: 'json' }).expect(201);
    await http().post('/account/data-export')
      .set(bearer(customerToken)).send({ format: 'json' }).expect(429);
  });

  it('admin security needs explicit permission and reason, audits and notifies', async () => {
    const customer = await loginFull('771444000');
    await http().post('/admin/staff/invite').set(bearer(adminToken))
      .send({ phone: '771444001', staffRole: 'finance', nameAr: 'مالية أمان' })
      .expect(200);
    const financeToken = await login('771444001');
    await http().get(
      `/admin/account-security/users/${customer.user.id}/sessions?reason=فحص أمني`,
    ).set(bearer(financeToken)).expect(403);
    await http().get(`/admin/account-security/users/${customer.user.id}/sessions`)
      .set(bearer(adminToken)).expect(400);
    const view = await http().get(
      `/admin/account-security/users/${customer.user.id}/sessions?reason=${encodeURIComponent('بلاغ دخول مشبوه')}`,
    ).set(bearer(adminToken)).expect(200);
    expect(view.body.data.user.phoneMasked).toContain('•');
    expect(JSON.stringify(view.body)).not.toContain('tokenHash');
    expect(view.body.data.sessions.length).toBeGreaterThanOrEqual(1);
    const revoked = await http()
      .post(`/admin/account-security/users/${customer.user.id}/revoke-sessions`)
      .set(bearer(adminToken)).send({ reason: 'بلاغ دخول مشبوه مؤكد' }).expect(200);
    expect(revoked.body.data.revokedFamilies).toBeGreaterThanOrEqual(1);
    await http().get('/auth/me').set(bearer(customer.tokens.accessToken)).expect(401);
    const events = await http().get('/admin/account-security/events')
      .set(bearer(adminToken)).expect(200);
    const actions = events.body.data.events.map((e: { action: string }) => e.action);
    expect(actions).toContain('admin_viewed_user_sessions');
    expect(actions).toContain('admin_revoked_user_sessions');
    const unified = await http()
      .get('/admin/audit?source=account_security&pageSize=50')
      .set(bearer(adminToken)).expect(200);
    expect(JSON.stringify(unified.body)).toContain('admin_revoked_user_sessions');
    const relogin = await loginFull('771444000');
    const notes = await http().get('/notifications?pageSize=50')
      .set(bearer(relogin.tokens.accessToken)).expect(200);
    expect(notes.body.data.some(
      (n: { type: string }) => n.type === 'security_admin_revoked_sessions',
    )).toBe(true);
  });

  it('overview exposes status, masked phone, sessions and alerts per role', async () => {
    for (const token of [customerToken, sellerToken, driverToken, adminToken]) {
      const res = await http().get('/account/security-overview')
        .set(bearer(token)).expect(200);
      expect(res.body.data.accountStatus).toBe('active');
      expect(res.body.data.phoneMasked).toContain('•');
      expect(res.body.data.activeSessionFamilies).toBeGreaterThanOrEqual(1);
      expect(res.body.data.otpNoteAr).toContain('تجريبية');
    }
    await http().get('/account/security-overview').expect(401);
  });
});
