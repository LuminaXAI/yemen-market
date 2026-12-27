import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { requestIpPrefix } from '../src/auth/security-shared';
import { csvCell as auditCsvCell } from '../src/admin-staff/admin-staff.service';
import { csvCell as regionsCsvCell } from '../src/regions/regions-admin.service';
import { csvCell as inventoryCsvCell } from '../src/inventory/csv';

/**
 * الدفعة 33 — مراجعة أمان وخصوصية دفاعية: اختبارات انحدار دائمة
 * للإصلاحات (ترويسات أمان API، ثقة بادئة IP، حقن صيغ CSV بمسافة
 * بادئة، JSON مشوّه 400 لا 500). كل البيانات تجريبية موسومة.
 */
describe('Security hardening (batch 33)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    // كما في main.ts: حد جسم JSON حتى يُختبر 413/400 الحقيقي.
    const expressApp = app as unknown as {
      useBodyParser: (type: string, opts: { limit: string }) => void;
    };
    expressApp.useBodyParser('json', { limit: '1mb' });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('ترويسات أمان على استجابة عامة وبلا X-Powered-By', async () => {
    const res = await http().get('/health/live').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['cross-origin-resource-policy']).toBe('same-site');
    expect(res.headers['permissions-policy']).toContain('camera=()');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('استجابة موثّقة لا تُخزّن مؤقتاً (no-store)', async () => {
    const req = await http()
      .post('/auth/otp/request')
      .send({ phone: '770000001' })
      .expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone: '770000001', code: req.body.data.devOtp })
      .expect(200);
    const token = verify.body.data.tokens.accessToken as string;
    const me = await http()
      .get('/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(me.headers['cache-control']).toContain('no-store');
    expect(me.headers['x-content-type-options']).toBe('nosniff');
  });

  it('JSON مشوّه يرجع 400 ثنائياً لا 500 ولا يكشف داخليات', async () => {
    const res = await http()
      .post('/auth/otp/request')
      .set('content-type', 'application/json')
      .send('{"phone":')
      .expect(400);
    expect(res.body.code).toBe('INVALID_JSON');
    expect(JSON.stringify(res.body)).not.toMatch(/SyntaxError|at .*\(|node_modules/);
  });

  it('بادئة IP: عميل عام لا يزوّر ترويسة BFF، والمحلي/الخاص يثق بها', () => {
    const spoofed = { 'x-ym-client-ip-prefix': '1.2.3.0/24' };
    // مقبس عام: تُتجاهل الترويسة ويُستخدم عنوان المقبس مقنّعاً.
    expect(
      requestIpPrefix({ headers: spoofed, socket: { remoteAddress: '8.8.4.4' } }),
    ).toBe('8.8.4.0/24');
    // BFF على نفس الجهاز/شبكة داخلية: الترويسة المقنّعة موثوقة.
    expect(
      requestIpPrefix({ headers: spoofed, socket: { remoteAddress: '127.0.0.1' } }),
    ).toBe('1.2.3.0/24');
    expect(
      requestIpPrefix({ headers: spoofed, socket: { remoteAddress: '172.18.0.5' } }),
    ).toBe('1.2.3.0/24');
    expect(
      requestIpPrefix({ headers: spoofed, socket: { remoteAddress: '::1' } }),
    ).toBe('1.2.3.0/24');
    // بلا ترويسة: تقنيع المقبس كما كان.
    expect(requestIpPrefix({ headers: {}, socket: { remoteAddress: '8.8.4.4' } })).toBe(
      '8.8.4.0/24',
    );
  });

  it('حقن صيغ CSV: مسافة/Tab بادئة قبل = + - @ تُهرب في كل المصدّرات', () => {
    for (const cell of [auditCsvCell, regionsCsvCell, inventoryCsvCell]) {
      expect(cell(' =2+2')).toContain("' =2+2");
      expect(cell('\t=2+2')).toContain("'\t=2+2");
      expect(cell('  @SUM(1)')).toContain("'  @SUM(1)");
      expect(cell('=2+2')).toContain("'=2+2");
      expect(cell('عسل يمني')).toContain('عسل يمني');
      expect(cell('عسل يمني')).not.toContain("'");
    }
  });
});
