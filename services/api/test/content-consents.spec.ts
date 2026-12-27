import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 29: محتوى عربي بإصدارات ونشر مجدول وتراجع وتنقية HTML
 * وصلاحيات فرعية، وموافقات شروط/خصوصية/تسويق تمنع الإتمام دون
 * موافقة على الإصدار الساري وتلتقطه في الطلب — ضد PostgreSQL
 * معزول. السياسات المزروعة مسودات تحتاج مراجعة قانونية.
 */
describe('Content, policies and consents (batch 29)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customer: string;
  let customer2: string;
  let seller: string;
  let admin: string;
  let driver: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function inviteAndLogin(phone: string, staffRole: string): Promise<string> {
    await http().post('/admin/staff/invite').set(bearer(admin))
      .send({ phone, staffRole, nameAr: `موظف ${staffRole}` }).expect(200);
    return login(phone);
  }

  async function adminItem(slug: string, token = admin) {
    const res = await http().get('/admin/content').set(bearer(token)).expect(200);
    const item = res.body.data.find((i: { slug: string }) => i.slug === slug);
    expect(item).toBeTruthy();
    return item;
  }

  async function publishPolicy(slug: string) {
    const item = await adminItem(slug);
    const version = item.versions[0];
    await http().post(`/admin/content/${item.id}/versions/${version.id}/publish`)
      .set(bearer(admin))
      .send({ legalReviewConfirmed: true, reason: 'مراجعة قانونية اختبارية موثقة' })
      .expect(200);
    return { item, version };
  }

  async function consentMe(token = customer) {
    const res = await http().get('/consents/me').set(bearer(token)).expect(200);
    return res.body.data;
  }

  async function grantAll(token = customer) {
    const me = await consentMe(token);
    for (const c of me.consents) {
      if (!c.currentVersionId) continue;
      await http().post('/consents/me').set(bearer(token))
        .send({ type: c.type, versionId: c.currentVersionId, accepted: true, source: 'store' })
        .expect(200);
    }
    return consentMe(token);
  }

  async function cartAndAddress(token = customer) {
    const addr = await http().post('/customer/addresses').set(bearer(token)).send({
      label: 'المنزل', recipientName: 'عميل اختبار', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      neighborhood: 'حي الجامعة', street: 'شارع التحرير',
    }).expect(201);
    await http().post('/cart/items').set(bearer(token))
      .send({ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 })
      .expect(201);
    return addr.body.data;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    customer = await login('770000001');
    customer2 = await login('770000002');
    seller = await login('770000003');
    admin = await login('770000004');
    driver = await login('770000005');
  });

  afterAll(async () => { await app.close(); });

  it('مسودات سياسات مزروعة موسومة لا تظهر عاماً ولا تُلزم ولا تمنع الإتمام', async () => {
    for (const slug of ['terms', 'privacy', 'marketing']) {
      await http().get(`/content/${slug}`).expect(404);
      const item = await adminItem(slug);
      expect(item.kind).toBe('policy');
      expect(item.legalReviewPending).toBe(true);
      expect(item.effectiveVersion).toBeNull();
      expect(item.versions[0].status).toBe('draft');
      expect(item.versions[0].legalReviewRequired).toBe(true);
      expect(item.versions[0].titleAr).toContain('مسودة');
    }
    const me = await consentMe();
    expect(me.checkoutAllowed).toBe(true);
    expect(me.consents.every((c: { legalReviewPending: boolean }) => c.legalReviewPending)).toBe(true);
    const address = await cartAndAddress();
    const order = await http().post('/checkout').set(bearer(customer))
      .send({ addressId: address.id }).expect(201);
    expect(order.body.data.consents).toBeUndefined();
  });

  it('محتوى تجريبي منشور: صفحة وبنر وسؤال شائع وبحث عربي وSEO وخريطة موقع', async () => {
    const about = await http().get('/content/about').expect(200);
    expect(about.body.data.isDemo).toBe(true);
    expect(about.body.data.seo.canonicalPath).toBe('/content/about');
    expect(about.body.data.seo.titleAr).toContain('متجر اليمن');
    const banners = await http().get('/content/banners?placement=home&audience=store').expect(200);
    expect(banners.body.data.items).toHaveLength(1);
    expect(banners.body.data.items[0].linkUrl).toBe('/');
    const faqs = await http().get('/content/faqs').expect(200);
    expect(faqs.body.data.items[0].slug).toBe('faq-cash-on-delivery');
    // بحث بلا همزة/تشكيل يطابق النص المطبّع.
    const search = await http().get('/content/search?q=' + encodeURIComponent('ادفع عند الاستلام')).expect(200);
    expect(search.body.data.items.some((i: { slug: string }) => i.slug === 'faq-cash-on-delivery')).toBe(true);
    const sitemap = await http().get('/content/sitemap').expect(200);
    expect(sitemap.body.data.some((i: { slug: string }) => i.slug === 'about')).toBe(true);
    expect(sitemap.body.data.some((i: { slug: string }) => i.slug === 'terms')).toBe(false);
    await http().get('/content?kind=page&evil=1').expect(400);
  });

  it('صلاحيات فرعية: دعم يكتب مسودة ولا ينشر، عمليات تنشر صفحة لا سياسة، مالية وتقارير 403', async () => {
    const support = await inviteAndLogin('770000101', 'support');
    const operations = await inviteAndLogin('770000102', 'operations');
    const finance = await inviteAndLogin('770000103', 'finance');
    const readonly = await inviteAndLogin('770000104', 'readonly');
    const reviewer = await inviteAndLogin('770000105', 'reviewer');

    const created = await http().post('/admin/content').set(bearer(support)).send({
      slug: 'help-page', kind: 'page', placement: 'footer',
      titleAr: 'صفحة مساعدة', bodyAr: '<p>نص مساعدة</p>',
    }).expect(201);
    const versionId = created.body.data.versions[0].id;
    await http().post(`/admin/content/${created.body.data.id}/versions/${versionId}/publish`)
      .set(bearer(support)).send({}).expect(403);
    await http().post(`/admin/content/${created.body.data.id}/versions/${versionId}/publish`)
      .set(bearer(operations)).send({}).expect(200);
    await http().get('/content/help-page').expect(200);

    const terms = await adminItem('terms');
    await http().post(`/admin/content/${terms.id}/versions/${terms.versions[0].id}/publish`)
      .set(bearer(operations))
      .send({ legalReviewConfirmed: true, reason: 'محاولة عمليات' }).expect(403);
    // المالك بلا تأكيد مراجعة قانونية يُرفض أيضاً.
    await http().post(`/admin/content/${terms.id}/versions/${terms.versions[0].id}/publish`)
      .set(bearer(admin)).send({ reason: 'بلا تأكيد' }).expect(400);

    await http().get('/admin/content').set(bearer(finance)).expect(403);
    await http().get('/admin/content').set(bearer(readonly)).expect(403);
    await http().get('/admin/content').set(bearer(reviewer)).expect(200);
    await http().post('/admin/content').set(bearer(reviewer)).send({
      slug: 'reviewer-page', kind: 'page', titleAr: 'صفحة', bodyAr: '<p>نص</p>',
    }).expect(403);
    for (const token of [customer, seller, driver]) {
      await http().get('/admin/content').set(bearer(token)).expect(403);
    }
    await http().get('/admin/content').expect(401);
  });

  it('تنقية HTML وحقن: سكربت وأحداث وروابط خطرة لا تُحفظ ولا تُعاد', async () => {
    const created = await http().post('/admin/content').set(bearer(admin)).send({
      slug: 'xss-page', kind: 'page',
      titleAr: '<script>alert(1)</script>عنوان آمن',
      bodyAr: '<p onclick="alert(1)">مرحباً <strong>بالعالم</strong></p>' +
        '<script>alert(2)</script><img src=x onerror=alert(3)>' +
        '<a href="javascript:alert(4)">رابط خطر</a>' +
        '<a href="https://example.com" onclick="x()">رابط آمن</a>' +
        '<iframe src="https://evil.example"></iframe>' +
        '<a href="//evil.example">بروتوكول نسبي</a>',
    }).expect(201);
    const versionId = created.body.data.versions[0].id;
    await http().post(`/admin/content/${created.body.data.id}/versions/${versionId}/publish`)
      .set(bearer(admin)).send({}).expect(200);
    const page = await http().get('/content/xss-page').expect(200);
    const html = page.body.data.bodyHtmlAr as string;
    expect(html).toContain('<strong>بالعالم</strong>');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer"');
    for (const bad of ['script', 'onerror', 'onclick', 'javascript:', 'iframe', 'evil.example', 'alert']) {
      expect(html.toLowerCase()).not.toContain(bad);
    }
    expect(page.body.data.titleAr).not.toContain('<script');
    const row = await prisma.contentVersion.findUnique({ where: { id: versionId } });
    expect(row!.bodyHtmlAr.toLowerCase()).not.toContain('script');
    // رابط بنر خطر مرفوض صراحة قبل الحفظ.
    await http().post('/admin/content').set(bearer(admin)).send({
      slug: 'bad-banner', kind: 'banner', titleAr: 'بنر', bodyAr: '<p>نص</p>',
      linkUrl: 'javascript:alert(1)',
    }).expect(400);
    await http().post('/admin/content').set(bearer(admin)).send({
      slug: 'bad-banner-2', kind: 'banner', titleAr: 'بنر', bodyAr: '<p>نص</p>',
      linkUrl: 'data:text/html;base64,PHNjcmlwdD4=',
    }).expect(400);
  });

  it('إصدارات: منشور لا يُعدَّل، إصدار جديد ونشر مجدول وتراجع وأرشفة تكشف السابق', async () => {
    const created = await http().post('/admin/content').set(bearer(admin)).send({
      slug: 'versioned', kind: 'page', titleAr: 'إصدار أول', bodyAr: '<p>أول</p>',
    }).expect(201);
    const id = created.body.data.id;
    const v1 = created.body.data.versions[0];
    await http().post(`/admin/content/${id}/versions/${v1.id}/publish`)
      .set(bearer(admin)).send({}).expect(200);
    await http().patch(`/admin/content/${id}/versions/${v1.id}`).set(bearer(admin))
      .send({ revision: 1, titleAr: 'تعديل ممنوع' }).expect(409);

    const withV2 = await http().post(`/admin/content/${id}/versions`).set(bearer(admin))
      .send({ titleAr: 'إصدار ثانٍ', bodyAr: '<p>ثانٍ</p>' }).expect(201);
    const v2 = withV2.body.data.versions.find((v: { version: number }) => v.version === 2);
    // تعديل مسودة بمراجعة قديمة يتعارض.
    await http().patch(`/admin/content/${id}/versions/${v2.id}`).set(bearer(admin))
      .send({ revision: 99, titleAr: 'متعارض' }).expect(409);
    await http().patch(`/admin/content/${id}/versions/${v2.id}`).set(bearer(admin))
      .send({ revision: v2.revision, excerptAr: 'وصف ثانٍ' }).expect(200);

    // نشر مجدول مستقبلي لا يظهر حتى يحين وقته.
    const future = new Date(Date.now() + 3600_000).toISOString();
    await http().post(`/admin/content/${id}/versions/${v2.id}/publish`)
      .set(bearer(admin)).send({ publishAt: future }).expect(200);
    let page = await http().get('/content/versioned').expect(200);
    expect(page.body.data.version).toBe(1);
    // محاكاة مرور الوقت في قاعدة الاختبار المعزولة.
    await prisma.contentVersion.update({
      where: { id: v2.id },
      data: { publishAt: new Date(Date.now() - 1000), publishedAt: new Date(Date.now() - 1000) },
    });
    page = await http().get('/content/versioned').expect(200);
    expect(page.body.data.version).toBe(2);

    // تراجع لإصدار أول ينشئ إصداراً ثالثاً منسوخاً منشوراً.
    const rolled = await http().post(`/admin/content/${id}/rollback`).set(bearer(admin))
      .send({ toVersion: 1, reason: 'تراجع اختباري' }).expect(200);
    expect(rolled.body.data.effectiveVersion).toBe(3);
    page = await http().get('/content/versioned').expect(200);
    expect(page.body.data.titleAr).toBe('إصدار أول');
    // أرشفة الثالث تكشف الثاني السابق.
    const v3 = rolled.body.data.versions.find((v: { version: number }) => v.version === 3);
    await http().post(`/admin/content/${id}/versions/${v3.id}/archive`)
      .set(bearer(admin)).send({ reason: 'أرشفة اختبارية' }).expect(200);
    page = await http().get('/content/versioned').expect(200);
    expect(page.body.data.version).toBe(2);

    const audit = await http().get(`/admin/content/audit?itemId=${id}`)
      .set(bearer(admin)).expect(200);
    const actions = audit.body.data.map((a: { action: string }) => a.action);
    expect(actions).toContain('version_rollback');
    expect(actions).toContain('version_archived');
    expect(JSON.stringify(audit.body.data)).not.toContain('accessToken');
  });

  it('تزامن إنشاء إصدارات ونشرها: أرقام فريدة وسارٍ واحد أعلى', async () => {
    const created = await http().post('/admin/content').set(bearer(admin)).send({
      slug: 'concurrent-page', kind: 'page', titleAr: 'أساس', bodyAr: '<p>أساس</p>',
    }).expect(201);
    const id = created.body.data.id;
    const results = await Promise.all([1, 2, 3].map((n) =>
      http().post(`/admin/content/${id}/versions`).set(bearer(admin))
        .send({ titleAr: `نسخة ${n}`, bodyAr: `<p>نسخة ${n}</p>` })));
    for (const r of results) expect(r.status).toBe(201);
    const item = await adminItem('concurrent-page');
    const numbers = item.versions.map((v: { version: number }) => v.version).sort();
    expect(numbers).toEqual([1, 2, 3, 4]);
    const drafts = item.versions.filter((v: { status: string }) => v.status === 'draft');
    const publishes = await Promise.all(drafts.map((v: { id: string }) =>
      http().post(`/admin/content/${id}/versions/${v.id}/publish`)
        .set(bearer(admin)).send({})));
    for (const r of publishes) expect(r.status).toBe(200);
    const page = await http().get('/content/concurrent-page').expect(200);
    expect(page.body.data.version).toBe(4);
    expect(await prisma.contentVersion.count({ where: { itemId: id } })).toBe(4);
  });

  it('موافقة لازمة: نشر شروط وخصوصية يمنع الإتمام والمباشر حتى الموافقة ولقطة في الطلب', async () => {
    await publishPolicy('terms');
    await publishPolicy('privacy');
    const me = await consentMe();
    expect(me.checkoutAllowed).toBe(false);
    const address = await cartAndAddress();
    const blocked = await http().post('/checkout').set(bearer(customer))
      .send({ addressId: address.id }).expect(409);
    expect(blocked.body.code).toBe('CONSENT_REQUIRED');
    expect(blocked.body.missingConsents.sort()).toEqual(['privacy', 'terms']);
    // السلة والمخزون لم يُمسّا.
    const cart = await http().get('/cart').set(bearer(customer)).expect(200);
    expect(cart.body.data.items).toHaveLength(1);
    await http().post('/orders').set(bearer(customer)).send({
      customerName: 'عميل اختبار', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
      paymentMethod: 'cod',
    }).expect(409);

    const granted = await grantAll();
    expect(granted.checkoutAllowed).toBe(true);
    const order = await http().post('/checkout').set(bearer(customer))
      .send({ addressId: address.id }).expect(201);
    expect(order.body.data.consents.termsVersion).toBe(1);
    expect(order.body.data.consents.privacyVersion).toBe(1);
    expect(order.body.data.consents.termsVersionId).toBeTruthy();
    const row = await prisma.order.findUnique({ where: { id: order.body.data.id } });
    expect(row!.termsVersion).toBe(1);
    expect(row!.privacyVersion).toBe(1);
  });

  it('إصدار سياسة جديد يعيد طلب الموافقة ولقطة الطلب القديم لا تتغير', async () => {
    await publishPolicy('terms');
    await publishPolicy('privacy');
    await grantAll();
    const address = await cartAndAddress();
    const first = await http().post('/checkout').set(bearer(customer))
      .send({ addressId: address.id }).expect(201);
    expect(first.body.data.consents.termsVersion).toBe(1);

    const terms = await adminItem('terms');
    const withV2 = await http().post(`/admin/content/${terms.id}/versions`)
      .set(bearer(admin))
      .send({ titleAr: 'الشروط — إصدار اختباري ثانٍ', bodyAr: '<p>نص اختباري ثانٍ</p>' })
      .expect(201);
    const v2 = withV2.body.data.versions.find((v: { version: number }) => v.version === 2);
    await http().post(`/admin/content/${terms.id}/versions/${v2.id}/publish`)
      .set(bearer(admin))
      .send({ legalReviewConfirmed: true, reason: 'إصدار ثانٍ اختباري' }).expect(200);

    const me = await consentMe();
    expect(me.checkoutAllowed).toBe(false);
    const termsConsent = me.consents.find((c: { type: string }) => c.type === 'terms');
    expect(termsConsent.currentVersion).toBe(2);
    expect(termsConsent.granted).toBe(false);
    // موافقة على إصدار قديم مرفوضة كإصدار متقادم.
    const oldVersionId = terms.versions[0].id;
    await http().post('/consents/me').set(bearer(customer))
      .send({ type: 'terms', versionId: oldVersionId, accepted: true }).expect(409);
    const oldOrder = await http().get(`/orders/${first.body.data.id}`)
      .set(bearer(customer)).expect(200);
    expect(oldOrder.body.data.consents.termsVersion).toBe(1);
  });

  it('تسويق اختياري: منح وإلغاء وإعادة منح بلا منع إتمام وتاريخ معزول', async () => {
    await publishPolicy('terms');
    await publishPolicy('privacy');
    await publishPolicy('marketing');
    // موافقة الشروط والخصوصية فقط تكفي للإتمام.
    const me = await consentMe();
    for (const type of ['terms', 'privacy']) {
      const c = me.consents.find((x: { type: string }) => x.type === type);
      await http().post('/consents/me').set(bearer(customer))
        .send({ type, versionId: c.currentVersionId, accepted: true }).expect(200);
    }
    const address = await cartAndAddress();
    const order = await http().post('/checkout').set(bearer(customer))
      .send({ addressId: address.id }).expect(201);
    expect(order.body.data.consents.marketingConsented).toBe(false);

    const marketing = (await consentMe()).consents
      .find((c: { type: string }) => c.type === 'marketing');
    await http().post('/consents/me').set(bearer(customer))
      .send({ type: 'marketing', versionId: marketing.currentVersionId, accepted: true })
      .expect(200);
    expect((await consentMe()).consents
      .find((c: { type: string }) => c.type === 'marketing').granted).toBe(true);
    const revoked = await http().post('/consents/me/marketing/revoke')
      .set(bearer(customer)).send({}).expect(200);
    expect(revoked.body.data.consented).toBe(false);
    const revokedAgain = await http().post('/consents/me/marketing/revoke')
      .set(bearer(customer)).send({}).expect(200);
    expect(revokedAgain.body.data.alreadyRevoked).toBe(true);
    expect(await prisma.userConsentEvent.count({
      where: { consentType: 'marketing', action: 'revoked' },
    })).toBe(1);
    // إعادة منح بعد إلغاء حدث جديد.
    await http().post('/consents/me').set(bearer(customer))
      .send({ type: 'marketing', versionId: marketing.currentVersionId, accepted: true })
      .expect(200);
    const history = await http().get('/consents/me/history').set(bearer(customer)).expect(200);
    expect(history.body.data.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(history.body.data)).not.toContain('770000001');
    // عزل حساب: العميل الثاني لا يرى موافقات الأول.
    const other = await consentMe(customer2);
    expect(other.checkoutAllowed).toBe(false);
    const otherHistory = await http().get('/consents/me/history')
      .set(bearer(customer2)).expect(200);
    expect(otherHistory.body.data).toHaveLength(0);
    // ملخص إدارة عدّادات فقط بلا معرّفات.
    const summary = await http().get('/admin/content/consents/summary')
      .set(bearer(admin)).expect(200);
    expect(summary.body.data.marketing.grantedUsers).toBe(1);
    expect(JSON.stringify(summary.body.data)).not.toContain('user-demo');
  });

  it('تزامن موافقة وعدم تكرار بمفتاح: حدث واحد ونتيجة واحدة', async () => {
    await publishPolicy('terms');
    const me = await consentMe();
    const terms = me.consents.find((c: { type: string }) => c.type === 'terms');
    const payload = {
      type: 'terms', versionId: terms.currentVersionId, accepted: true,
      idempotencyKey: 'consent-key-0001',
    };
    const results = await Promise.all([1, 2, 3].map(() =>
      http().post('/consents/me').set(bearer(customer)).send(payload)));
    for (const r of results) expect(r.status).toBe(200);
    const ids = new Set(results.map((r) => r.body.data.id));
    expect(ids.size).toBe(1);
    expect(await prisma.userConsentEvent.count({ where: { consentType: 'terms' } })).toBe(1);
    // مفتاح نفسه لطلب مختلف تعارض.
    await publishPolicy('privacy');
    const privacy = (await consentMe()).consents
      .find((c: { type: string }) => c.type === 'privacy');
    await http().post('/consents/me').set(bearer(customer)).send({
      type: 'privacy', versionId: privacy.currentVersionId, accepted: true,
      idempotencyKey: 'consent-key-0001',
    }).expect(409);
    // بلا قبول صريح أو بلا دخول مرفوض.
    await http().post('/consents/me').set(bearer(customer))
      .send({ type: 'privacy', versionId: privacy.currentVersionId, accepted: false })
      .expect(400);
    await http().get('/consents/me').expect(401);
  });

  it('تدقيق محتوى وموافقات بلا بيانات حساسة زائدة', async () => {
    await publishPolicy('terms');
    await grantAll();
    const audit = await http().get('/admin/content/audit').set(bearer(admin)).expect(200);
    const published = audit.body.data.find(
      (a: { action: string }) => a.action === 'version_published');
    expect(published).toBeTruthy();
    expect(published.reason).toContain('مراجعة قانونية');
    const serialized = JSON.stringify(audit.body.data);
    expect(serialized).not.toContain('770000004');
    expect(serialized).not.toContain('accessToken');
    const events = await prisma.userConsentEvent.findMany();
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.source).toBeTruthy();
      expect(event.versionNumber).toBe(1);
    }
  });
});
