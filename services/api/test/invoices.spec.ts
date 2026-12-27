import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 44: طلبات فرعية لكل بائع وفواتير وإشعارات دائنة ضد
 * PostgreSQL حقيقي معزول — إصدار متزامن برقم واحد، إعادة
 * إرسال بمفتاح، فشل منتصف معاملة بلا فاتورة جزئية، إشعار
 * مكرر/متجاوز، عزل عميل/بائع/إدارة فرعية، لقطة لا تتغير،
 * قطع قاعدة 503 وعودة، بقاء بعد إعادة تشغيل API وبذرة متكررة.
 */
describe('Seller suborders, invoices and credit notes (batch 44)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customerToken: string;
  let customer2Token: string;
  let sellerToken: string; // seller-alnoor-demo
  let seller2Token: string; // seller-aden-demo
  let adminToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken;
  }

  async function createApp(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const created = moduleRef.createNestApplication();
    await created.init();
    return created;
  }

  /** طلب متعدد البائعين: أرز النور 9500 + زيت عدن 4200. */
  async function multiSellerOrder(customerName = 'عميل اختبار') {
    const res = await http().post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName,
        phone: '771234567',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير، عمارة 5',
        items: [
          { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 },
          { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l', quantity: 2 },
        ],
        paymentMethod: 'cod',
      })
      .expect(201);
    return res.body.data;
  }

  async function subordersOf(orderId: string, token = customerToken) {
    const res = await http().get(`/orders/${orderId}/suborders`)
      .set(bearer(token)).expect(200);
    return res.body.data as Array<Record<string, any>>;
  }

  async function issue(suborderId: string, token = customerToken, key?: string) {
    let req = http().post(`/suborders/${suborderId}/invoice`)
      .set(bearer(token));
    if (key) req = req.set('idempotency-key', key);
    return req.expect(200);
  }

  beforeAll(async () => {
    app = await createApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    adminToken = await login('770000004');
  });

  afterAll(async () => { await app.close(); });

  it('creates one suborder per seller in the order transaction with exact sums', async () => {
    const order = await multiSellerOrder();
    expect(order.subtotalYer).toBe(9500 + 8400);
    const subs = await subordersOf(order.id);
    expect(subs).toHaveLength(2);
    const alnoor = subs.find((s) => s.sellerId === 'seller-alnoor-demo')!;
    const aden = subs.find((s) => s.sellerId === 'seller-aden-demo')!;
    expect(alnoor.itemsSubtotalYer).toBe(9500);
    expect(aden.itemsSubtotalYer).toBe(8400);
    expect(alnoor.suborderNumber).toBe(`${order.orderNumber}-S1`);
    expect(aden.suborderNumber).toBe(`${order.orderNumber}-S2`);
    // مجموع الفرعيات = إجمالي الطلب بالضبط (رسم موزع بلا فقدان).
    expect(alnoor.totalYer + aden.totalYer).toBe(order.totalYer);
    expect(alnoor.deliveryFeeShareYer + aden.deliveryFeeShareYer)
      .toBe(order.deliveryFeeYer);
    // عمولة 0% افتراضاً صريحاً وصافي = مجموع العناصر.
    expect(alnoor.commissionYer).toBe(0);
    expect(alnoor.netPayableYer).toBe(9500);
    expect(alnoor.isDemo).toBe(true);
    expect(alnoor.demoLabelAr).toContain('تجريبي');
    expect(alnoor.status).toBe('pending_confirmation');
    expect(alnoor.paymentStatus).toBe('unpaid');
    expect(alnoor.items).toHaveLength(1);
    expect(await prisma.sellerSuborder.count()).toBe(2);
    const linked = await prisma.orderItem.count({
      where: { orderId: order.id, suborderId: { not: null } },
    });
    expect(linked).toBe(2);
  });

  it('isolates customer, seller and admin views server-side', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const alnoor = subs.find((s) => s.sellerId === 'seller-alnoor-demo')!;
    const aden = subs.find((s) => s.sellerId === 'seller-aden-demo')!;

    // عميل آخر: 404 لا كشف وجود.
    await http().get(`/orders/${order.id}/suborders`)
      .set(bearer(customer2Token)).expect(404);
    await http().get(`/suborders/${alnoor.id}`)
      .set(bearer(customer2Token)).expect(404);
    await http().post(`/suborders/${alnoor.id}/invoice`)
      .set(bearer(customer2Token)).expect(404);

    // بائع يرى فرعيه وحده؛ فرعي بائع آخر 403.
    const sellerView = await subordersOf(order.id, sellerToken);
    expect(sellerView).toHaveLength(1);
    expect(sellerView[0].sellerId).toBe('seller-alnoor-demo');
    await http().get(`/suborders/${aden.id}`)
      .set(bearer(sellerToken)).expect(403);
    await http().post(`/suborders/${aden.id}/invoice`)
      .set(bearer(sellerToken)).expect(403);
    const sellerList = await http().get('/suborders')
      .set(bearer(seller2Token)).expect(200);
    expect(sellerList.body.data).toHaveLength(1);
    expect(sellerList.body.data[0].sellerId).toBe('seller-aden-demo');

    // إدارة ترى الكل؛ بلا جلسة 401.
    expect(await subordersOf(order.id, adminToken)).toHaveLength(2);
    await http().get('/suborders').expect(401);
    await http().get('/invoices').expect(401);

    // فاتورة: بائع آخر 403 وعميل آخر 404 وهاتف مقنّع للبائع.
    const issued = await issue(alnoor.id);
    const invoiceId = issued.body.data.id;
    await http().get(`/invoices/${invoiceId}`)
      .set(bearer(seller2Token)).expect(403);
    await http().get(`/invoices/${invoiceId}`)
      .set(bearer(customer2Token)).expect(404);
    const sellerInvoice = await http().get(`/invoices/${invoiceId}`)
      .set(bearer(sellerToken)).expect(200);
    expect(sellerInvoice.body.data.customerPhone).toContain('•••');
    expect(sellerInvoice.body.data.address).toBeNull();
    const customerInvoice = await http().get(`/invoices/${invoiceId}`)
      .set(bearer(customerToken)).expect(200);
    expect(customerInvoice.body.data.customerPhone).toBe('+967771234567');
  });

  it('issues once under concurrency and idempotent replay with one number', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const target = subs[0];
    const key = randomUUID();
    const results = await Promise.all([
      ...Array.from({ length: 5 }, () =>
        http().post(`/suborders/${target.id}/invoice`)
          .set(bearer(customerToken)).set('idempotency-key', key)),
      ...Array.from({ length: 5 }, () =>
        http().post(`/suborders/${target.id}/invoice`)
          .set(bearer(adminToken)).set('idempotency-key', randomUUID())),
    ]);
    for (const res of results) expect(res.status).toBe(200);
    const numbers = new Set(results.map((r) => r.body.data.invoiceNumber));
    expect(numbers.size).toBe(1);
    expect([...numbers][0]).toMatch(/^INV-DEMO-\d{4}-000001$/);
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.invoiceLine.count()).toBe(1);
    const counter = await prisma.invoiceNumberCounter.findUnique({
      where: { scope: 'invoice:demo' },
    });
    expect(counter?.lastValue).toBe(1);

    // إعادة بالمفتاح نفسه: الفاتورة نفسها replayed بلا رقم جديد.
    const replay = await issue(target.id, customerToken, key);
    expect(replay.body.data.replayed).toBe(true);
    expect(replay.body.data.invoiceNumber).toBe([...numbers][0]);
    // مفتاح مستخدم لفرعي آخر: 409.
    const conflict = await http()
      .post(`/suborders/${subs[1].id}/invoice`)
      .set(bearer(customerToken)).set('idempotency-key', key)
      .expect(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    // فرعي ثانٍ برقم تالٍ متسلسل.
    const second = await issue(subs[1].id);
    expect(second.body.data.invoiceNumber)
      .toMatch(/^INV-DEMO-\d{4}-000002$/);
  });

  it('snapshot does not change after price, fee and commission changes', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const alnoor = subs.find((x) => x.sellerId === 'seller-alnoor-demo')!;
    const issued = await issue(alnoor.id);
    const before = issued.body.data;
    await prisma.product.update({
      where: { id: 'prod-basmati-rice' },
      data: { priceYer: 99999, nameAr: 'اسم متغير لاحقاً' },
    });
    await prisma.deliveryFeeRule.updateMany({
      data: { feeYer: 7777 },
    });
    await prisma.commissionRule.create({
      data: {
        id: `batch44-commission-${randomUUID().slice(0, 8)}`,
        sellerId: null, percentBps: 1000, fixedYer: 500,
        isActive: true, effectiveFrom: new Date(Date.now() - 1000),
        assumptionNote: 'batch44 test only',
      },
    });
    const after = await http().get(`/invoices/${before.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(after.body.data.totalYer).toBe(before.totalYer);
    expect(after.body.data.commissionYer).toBe(0);
    expect(after.body.data.lines[0].unitPriceYer).toBe(9500);
    expect(after.body.data.lines[0].productNameAr)
      .not.toBe('اسم متغير لاحقاً');
    const subAfter = await http().get(`/suborders/${alnoor.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(subAfter.body.data.totalYer).toBe(alnoor.totalYer);
    expect(subAfter.body.data.commissionYer).toBe(0);
  });

  it('credit notes: partial, duplicate source/key replay, exceed rejected', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const issued = await issue(subs[0].id);
    const invoice = issued.body.data;
    const key = randomUUID();
    const first = await http()
      .post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(adminToken)).set('idempotency-key', key)
      .send({
        amountYer: 1000, reason: 'استرداد جزئي موثق',
        sourceType: 'refund', sourceRef: 'refund-test-1',
      }).expect(200);
    expect(first.body.data.creditNote.creditNoteNumber)
      .toMatch(/^CN-DEMO-\d{4}-000001$/);
    expect(first.body.data.invoice.creditedYer).toBe(1000);
    expect(first.body.data.invoice.balanceYer)
      .toBe(invoice.totalYer - 1000);

    // تكرار بالمفتاح وبالمصدر: الإشعار نفسه بلا ازدواج.
    const replayKey = await http()
      .post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(adminToken)).set('idempotency-key', key)
      .send({
        amountYer: 1000, reason: 'استرداد جزئي موثق',
        sourceType: 'refund', sourceRef: 'refund-test-1',
      }).expect(200);
    expect(replayKey.body.data.creditNote.replayed).toBe(true);
    const replaySource = await http()
      .post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(adminToken)).set('idempotency-key', randomUUID())
      .send({
        amountYer: 1000, reason: 'إعادة بمفتاح جديد',
        sourceType: 'refund', sourceRef: 'refund-test-1',
      }).expect(200);
    expect(replaySource.body.data.creditNote.id)
      .toBe(first.body.data.creditNote.id);
    expect(await prisma.creditNote.count()).toBe(1);

    // مصدر نفسه بمبلغ مختلف 409، وتجاوز الإجمالي 422 بلا أثر.
    await http().post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(adminToken))
      .send({
        amountYer: 2000, reason: 'مبلغ مختلف',
        sourceType: 'refund', sourceRef: 'refund-test-1',
      }).expect(409);
    const exceed = await http()
      .post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(adminToken))
      .send({
        amountYer: invoice.totalYer, reason: 'تجاوز',
        sourceType: 'manual_correction',
      }).expect(422);
    expect(exceed.body.code).toBe('CREDIT_NOTE_EXCEEDS_INVOICE');
    expect(await prisma.creditNote.count()).toBe(1);

    // إكمال حتى الإجمالي بالضبط مسموح، وأي زيادة بعدها مرفوضة.
    await http().post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(adminToken))
      .send({
        amountYer: invoice.totalYer - 1000, reason: 'إكمال الاسترداد',
        sourceType: 'return', sourceRef: 'return-test-1',
      }).expect(200);
    await http().post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(adminToken))
      .send({
        amountYer: 1, reason: 'زيادة',
        sourceType: 'manual_correction',
      }).expect(422);
    // عميل/بائع لا ينشئان إشعاراً دائناً.
    await http().post(`/admin/invoices/${invoice.id}/credit-notes`)
      .set(bearer(customerToken))
      .send({ amountYer: 1, reason: 'x', sourceType: 'manual_correction' })
      .expect(403);
  });

  it('void requires reason, is audited, and blocks credit notes', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const issued = await issue(subs[1].id);
    const id = issued.body.data.id;
    await http().post(`/admin/invoices/${id}/void`)
      .set(bearer(adminToken)).send({}).expect(400);
    await http().post(`/admin/invoices/${id}/void`)
      .set(bearer(customerToken)).send({ reason: 'محاولة عميل' })
      .expect(403);
    const voided = await http().post(`/admin/invoices/${id}/void`)
      .set(bearer(adminToken))
      .send({ reason: 'صدرت لفرعي ملغي قبل التسليم' }).expect(200);
    expect(voided.body.data.status).toBe('void');
    expect(voided.body.data.voidReason)
      .toBe('صدرت لفرعي ملغي قبل التسليم');
    const again = await http().post(`/admin/invoices/${id}/void`)
      .set(bearer(adminToken)).send({ reason: 'مرة ثانية' })
      .expect(409);
    expect(again.body.code).toBe('INVOICE_ALREADY_VOID');
    await http().post(`/admin/invoices/${id}/credit-notes`)
      .set(bearer(adminToken))
      .send({ amountYer: 1, reason: 'x', sourceType: 'manual_correction' })
      .expect(409);
    // لا حذف ولا إعادة إصدار: الفرعي يعيد الفاتورة المبطلة نفسها.
    const reissue = await issue(subs[1].id);
    expect(reissue.body.data.id).toBe(id);
    expect(reissue.body.data.status).toBe('void');
    const audits = await prisma.invoiceAuditLog.findMany({
      where: { invoiceId: id }, orderBy: { seq: 'asc' },
    });
    expect(audits.map((a) => a.action))
      .toEqual(['invoice_issued', 'invoice_voided']);
    // تدقيق موحد بمصدر invoices.
    const unified = await http()
      .get('/admin/audit?source=invoices')
      .set(bearer(adminToken)).expect(200);
    expect(unified.body.data.length).toBeGreaterThanOrEqual(2);
    expect(unified.body.data[0].source).toBe('invoices');
  });

  it('exports JSON, formula-safe CSV and RTL print HTML with demo label', async () => {
    const order = await multiSellerOrder('=2+2 عميل صيغة');
    const subs = await subordersOf(order.id);
    const issued = await issue(subs[0].id);
    const id = issued.body.data.id;

    const json = await http().get(`/invoices/${id}/export?format=json`)
      .set(bearer(customerToken)).expect(200);
    const parsed = JSON.parse(json.text);
    expect(parsed.invoice.isDemo).toBe(true);
    expect(parsed.noteAr).toContain('تجريبية');

    const csv = await http().get(`/invoices/${id}/export?format=csv`)
      .set(bearer(customerToken)).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('INV-DEMO');
    expect(csv.text).toContain('فاتورة تجريبية موسومة');
    // حقن صيغ: اسم يبدأ بـ= يُسبق بعلامة اقتباس مفردة.
    expect(csv.text).toContain("'=2+2");
    expect(csv.text).not.toMatch(/,=2\+2/);

    const html = await http().get(`/invoices/${id}/export?format=html`)
      .set(bearer(customerToken)).expect(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.text).toContain('dir="rtl"');
    expect(html.text).toContain('فاتورة تجريبية موسومة');
    expect(html.text).toContain('ليست PDF');

    await http().get(`/invoices/${id}/export?format=pdf`)
      .set(bearer(customerToken)).expect(400);
    await http().get(`/invoices/${id}/export?format=json`)
      .set(bearer(customer2Token)).expect(404);
    const exportAudits = await prisma.invoiceAuditLog.count({
      where: { invoiceId: id, action: 'invoice_exported' },
    });
    expect(exportAudits).toBe(3);
  });

  it('staff sub-roles: finance writes, support denied (fail-closed)', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    async function invite(phone: string, staffRole: string) {
      await http().post('/admin/staff/invite')
        .set(bearer(adminToken))
        .send({ phone, staffRole, nameAr: `موظف ${staffRole}` })
        .expect(200);
      return login(phone);
    }
    const financeToken = await invite('771111111', 'finance');
    const supportToken = await invite('772222222', 'support');
    const issued = await issue(subs[0].id, financeToken);
    expect(issued.body.data.invoiceNumber).toContain('INV-DEMO');
    await http().get('/invoices').set(bearer(supportToken)).expect(403);
    await http().post(`/admin/invoices/${issued.body.data.id}/void`)
      .set(bearer(supportToken)).send({ reason: 'دعم' }).expect(403);
    await http().post(`/admin/invoices/${issued.body.data.id}/void`)
      .set(bearer(financeToken)).send({ reason: 'مالية تبطل بسبب' })
      .expect(200);
  });

  it('legacy order suborders materialize once under concurrency', async () => {
    const order = await multiSellerOrder();
    // محاكاة طلب سابق للدفعة: حذف الفرعيات وفك ربط العناصر.
    await prisma.orderItem.updateMany({
      where: { orderId: order.id }, data: { suborderId: null },
    });
    await prisma.sellerSuborder.deleteMany({
      where: { orderId: order.id },
    });
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        http().get(`/orders/${order.id}/suborders`)
          .set(bearer(customerToken))),
    );
    for (const res of results) {
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
    }
    expect(await prisma.sellerSuborder.count({
      where: { orderId: order.id },
    })).toBe(2);
  });

  it('mid-transaction failure leaves no partial invoice or consumed number', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const directUrl = process.env.DIRECT_URL as string;
    const admin = new Client({ connectionString: directUrl });
    await admin.connect();
    try {
      await admin.query(`
        CREATE OR REPLACE FUNCTION batch44_fail_invoice_line()
        RETURNS trigger AS $$ BEGIN
          RAISE EXCEPTION 'batch44 injected failure';
        END; $$ LANGUAGE plpgsql`);
      await admin.query(`
        CREATE TRIGGER batch44_fail_invoice_line
        BEFORE INSERT ON invoice_lines
        FOR EACH ROW EXECUTE FUNCTION batch44_fail_invoice_line()`);
      const failed = await http()
        .post(`/suborders/${subs[0].id}/invoice`)
        .set(bearer(customerToken));
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await prisma.invoice.count()).toBe(0);
      expect(await prisma.invoiceLine.count()).toBe(0);
      expect(await prisma.invoiceNumberCounter.count()).toBe(0);
      expect(await prisma.invoiceAuditLog.count()).toBe(0);
    } finally {
      await admin.query(
        'DROP TRIGGER IF EXISTS batch44_fail_invoice_line ON invoice_lines',
      );
      await admin.query(
        'DROP FUNCTION IF EXISTS batch44_fail_invoice_line()',
      );
      await admin.end();
    }
    // بعد إزالة الفشل: أول رقم هو 000001 (لم يُستهلك رقم بالتراجع).
    const issued = await issue(subs[0].id);
    expect(issued.body.data.invoiceNumber)
      .toMatch(/^INV-DEMO-\d{4}-000001$/);
  });

  it('survives API restart; repeated seed plants no invoices', async () => {
    expect(await prisma.invoice.count()).toBe(0);
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const issued = await issue(subs[0].id);
    await app.close();
    app = await createApp();
    prisma = app.get(PrismaService);
    const after = await http()
      .get(`/invoices/${issued.body.data.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(after.body.data.invoiceNumber)
      .toBe(issued.body.data.invoiceNumber);
    const { seedDatabase } = await import('../prisma/seed');
    await seedDatabase(prisma as never);
    await seedDatabase(prisma as never);
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.sellerSuborder.count()).toBe(2);
  });

  it('database outage is explicit 503 and recovers with data intact', async () => {
    const order = await multiSellerOrder();
    const subs = await subordersOf(order.id);
    const issued = await issue(subs[0].id);
    const directUrl = process.env.DIRECT_URL as string;
    const database = new URL(directUrl).pathname.replace(/^\//, '');
    expect(database).toMatch(/^yemen_market_test(_[a-z0-9_]+)?$/);
    const admin = new Client({
      connectionString: (() => {
        const url = new URL(directUrl);
        url.pathname = '/postgres';
        return url.toString();
      })(),
    });
    await admin.connect();
    try {
      await admin.query(
        `ALTER DATABASE "${database}" WITH ALLOW_CONNECTIONS false`,
      );
      await prisma.$disconnect();
      const res = await http().get('/invoices')
        .set(bearer(customerToken));
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      await admin.query(
        `ALTER DATABASE "${database}" WITH ALLOW_CONNECTIONS true`,
      );
      await admin.end();
    }
    let recovered: request.Response | undefined;
    for (let i = 0; i < 20; i += 1) {
      recovered = await http()
        .get(`/invoices/${issued.body.data.id}`)
        .set(bearer(customerToken));
      if (recovered.status === 200) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(recovered?.status).toBe(200);
    expect(recovered?.body.data.invoiceNumber)
      .toBe(issued.body.data.invoiceNumber);
  });
});
