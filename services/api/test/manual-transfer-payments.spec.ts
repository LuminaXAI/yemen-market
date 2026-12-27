import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaDeliveryRepository } from '../src/delivery/prisma-delivery.repository';
import { LocalStorageAdapter } from '../src/product-images/storage.adapter';
import { PaymentSigningService } from '../src/payments/payment-signing';
import { PaymentsService } from '../src/payments/payments.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 11: تحويل يدوي بإيصال واعتماد إدارة ضد PostgreSQL معزول
 * وتخزين إيصالات خاص مؤقت. حسابات الاختبار موسومة isDemo صراحة
 * وليست حسابات إنتاج. لا تحويل بنكي آلي ولا تحقق تلقائي من البنك.
 */

const RUN = randomUUID().slice(0, 8).toLowerCase();
let receiptSeq = 0;

async function makeReceiptPng(): Promise<Buffer> {
  receiptSeq += 1;
  return sharp({
    create: {
      width: 40 + receiptSeq,
      height: 30 + receiptSeq,
      channels: 3,
      background: {
        r: (receiptSeq * 37) % 255,
        g: (receiptSeq * 91) % 255,
        b: (receiptSeq * 53) % 255,
      },
    },
  }).png().toBuffer();
}

describe('Manual transfer payments (batch 11)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let payments: PaymentsService;
  let customerToken: string;
  let customer2Token: string;
  let adminToken: string;
  let sellerToken: string;
  let otherSellerToken: string;
  let driverToken: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const storageRoot = () => process.env.PAYMENT_RECEIPT_STORAGE_DIR as string;

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp })
      .expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function createAccount(code = `test-bank-${RUN}`) {
    const res = await http()
      .post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken))
      .send({
        code,
        providerNameAr: 'بنك اختباري تجريبي',
        providerNameEn: 'Demo Test Bank',
        accountHolderName: 'حساب اختباري — لا تحوّل إليه',
        accountNumberDisplay: 'DEMO-TEST-001',
        instructionsAr: 'حساب اختباري موسوم للتجربة فقط، لا تحوّل إليه مالاً حقيقياً',
        instructionsEn: 'Labeled demo test account only; do not send real money',
        isDemo: true,
        isActive: true,
        sortOrder: 1,
      })
      .expect(201);
    return res.body.data;
  }

  async function createManualOrder(
    token = customerToken,
    accountId?: string,
  ) {
    const res = await http()
      .post('/orders')
      .set(bearer(token))
      .send({
        customerName: 'عميل اختبار',
        phone: '0771234567',
        governorateCode: 'sanaa-city',
        districtCode: 'al-tahrir',
        address: 'شارع التحرير، قرب الجامعة',
        items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
        paymentMethod: 'manual_transfer',
        ...(accountId ? { transferAccountId: accountId } : {}),
      })
      .expect(201);
    return res.body.data;
  }

  async function getPayment(orderId: string, token = customerToken) {
    const res = await http()
      .get(`/orders/${orderId}/payment`)
      .set(bearer(token))
      .expect(200);
    return res.body.data;
  }

  async function intent(
    orderId: string,
    buffer: Buffer,
    declaredAmountYer: number,
    extra: Record<string, unknown> = {},
    token = customerToken,
    mime = 'image/png',
  ) {
    const res = await http()
      .post(`/orders/${orderId}/payment/receipt/upload-intent`)
      .set(bearer(token))
      .send({
        declaredSizeBytes: buffer.length,
        declaredMimeType: mime,
        declaredAmountYer,
        senderName: 'عميل اختبار',
        ...extra,
      })
      .expect(201);
    return res.body.data;
  }

  async function submitReceipt(
    orderId: string,
    declaredAmountYer: number,
    extra: Record<string, unknown> = {},
    buffer?: Buffer,
  ) {
    const file = buffer ?? (await makeReceiptPng());
    const created = await intent(orderId, file, declaredAmountYer, extra);
    const res = await http()
      .put(created.uploadUrl)
      .set('content-type', 'image/png')
      .send(file)
      .expect(200);
    return res.body.data;
  }

  async function approvePayment(paymentId: string) {
    await http()
      .post(`/admin/payments/${paymentId}/start-review`)
      .set(bearer(adminToken))
      .send({})
      .expect(200);
    const res = await http()
      .post(`/admin/payments/${paymentId}/approve`)
      .set(bearer(adminToken))
      .send({})
      .expect(200);
    return res.body.data;
  }

  async function stock(): Promise<number> {
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' },
      select: { stock: true },
    });
    return variant.stock;
  }

  async function report() {
    const res = await http()
      .get('/admin/reports/manual-transfer')
      .set(bearer(adminToken))
      .expect(200);
    return res.body.data;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    payments = app.get(PaymentsService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    customerToken = await login('770000001');
    customer2Token = await login('770000002');
    sellerToken = await login('770000003');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
    otherSellerToken = await login('770000006');
  });

  afterAll(async () => {
    await app.close();
  });

  it('لا حسابات مزروعة: التحويل بلا حساب نشط يُرفض وCOD يعمل، والإدارة تضيف حسابين موسومين ولقطة الطلب لا تتغير', async () => {
    const accounts = await http()
      .get('/payment-methods/manual-transfer/accounts')
      .set(bearer(customerToken))
      .expect(200);
    expect(accounts.body.data).toEqual([]);
    await http()
      .post('/orders')
      .set(bearer(customerToken))
      .send({
        customerName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع التحرير، قرب الجامعة',
        items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 }],
        paymentMethod: 'manual_transfer',
      })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('TRANSFER_ACCOUNT_UNAVAILABLE'));
    expect(await prisma.order.count()).toBe(0);

    const first = await createAccount();
    const second = await createAccount(`test-wallet-${RUN}`);
    expect(first.isDemo).toBe(true);
    const listed = await http()
      .get('/payment-methods/manual-transfer/accounts')
      .set(bearer(customerToken))
      .expect(200);
    expect(listed.body.data).toHaveLength(2);
    // أسرار ممنوعة في بيانات الحساب
    await http()
      .post('/admin/manual-transfer/accounts')
      .set(bearer(adminToken))
      .send({ code: `x-${RUN}`, password: 'secret' })
      .expect(400);

    const order = await createManualOrder(customerToken, first.id);
    expect(order.paymentMethod).toBe('manual_transfer');
    expect(order.paymentStatus).toBe('PENDING_PAYMENT');
    expect(order.totalYer).toBe(10500);
    let payment = await getPayment(order.id);
    expect(payment.instructions.accountNumberDisplay).toBe('DEMO-TEST-001');
    expect(payment.instructions.isDemo).toBe(true);
    expect(payment.canSubmitReceipt).toBe(true);

    // تعديل الحساب لاحقاً لا يغيّر لقطة الطلب القديم
    await http()
      .patch(`/admin/manual-transfer/accounts/${first.id}`)
      .set(bearer(adminToken))
      .send({ accountNumberDisplay: 'DEMO-TEST-CHANGED' })
      .expect(200);
    payment = await getPayment(order.id);
    expect(payment.instructions.accountNumberDisplay).toBe('DEMO-TEST-001');

    // تغيير الحساب قبل التقديم مسموح ومدقّق، وبعده ممنوع
    const changed = await http()
      .post(`/orders/${order.id}/payment/account`)
      .set(bearer(customerToken))
      .send({ transferAccountId: second.id })
      .expect(200);
    expect(changed.body.data.instructions.code).toBe(second.code);
    await submitReceipt(order.id, 10500);
    await http()
      .post(`/orders/${order.id}/payment/account`)
      .set(bearer(customerToken))
      .send({ transferAccountId: first.id })
      .expect(409);
  });

  it('رحلة كاملة: رفع لا يعني مدفوعاً، اعتماد إدارة، تجهيز وتوصيل بلا COD وتسليم ومطابقة', async () => {
    await createAccount();
    const order = await createManualOrder();
    const submitted = await submitReceipt(order.id, 10500, {
      transferReference: `REF-${RUN}-1`,
    });
    expect(submitted.payment.status).toBe('RECEIPT_SUBMITTED');
    expect(submitted.receipt.url).toContain('/payment-receipts/');
    const receiptRow = await prisma.paymentReceipt.findUniqueOrThrow({
      where: { id: submitted.receipt.id },
    });
    expect(JSON.stringify(submitted)).not.toContain(receiptRow.storageKey as string);
    expect(JSON.stringify(submitted)).not.toContain('storageKey');

    // لا تأكيد/تجهيز قبل الاعتماد، ولا اعتماد لعميل/بائع
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'confirmed' }).expect(409)
      .expect((res) => expect(res.body.code).toBe('PAYMENT_NOT_APPROVED'));
    const payment = await getPayment(order.id);
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(customerToken)).send({}).expect(403);
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(sellerToken)).send({}).expect(403);
    await http().post(`/admin/payments/${payment.id}/approve`).send({}).expect(401);
    // اعتماد بلا بدء مراجعة ممنوع
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(409);

    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    const approved = await http()
      .post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken))
      .set('Idempotency-Key', `approve-${RUN}-journey`)
      .send({ note: 'طابق الإيصال المبلغ والمرجع' })
      .expect(200);
    expect(approved.body.data.status).toBe('APPROVED');
    expect(approved.body.data.reviewedByUserId).toBe('user-demo-admin');
    // إعادة بنفس المفتاح ترجع الأصل بلا دفتر ثانٍ، وبمفتاح آخر تعارض
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken))
      .set('Idempotency-Key', `approve-${RUN}-journey`)
      .send({}).expect(200);
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(409);
    expect(await prisma.financialLedgerEntry.count({
      where: { paymentId: payment.id, entryType: 'manual_transfer_received' },
    })).toBe(1);

    // تجهيز ثم تعيين سائق: مستحق COD صفر ولا تحصيل
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'preparing' }).expect(200);
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`)
      .set(bearer(adminToken))
      .send({ driverUserId: 'user-demo-driver' })
      .expect(201);
    const shipment = assigned.body.data;
    expect(shipment.codDueYer).toBe(0);
    expect(shipment.codSettlementStatus).toBe('not_applicable');
    await http().post(`/driver/shipments/${shipment.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    for (const status of ['picked_up', 'on_the_way', 'arrived']) {
      await http().post(`/driver/shipments/${shipment.id}/transition`)
        .set(bearer(driverToken)).send({ status }).expect(200);
    }
    await http().post(`/driver/shipments/${shipment.id}/cod-collection`)
      .set(bearer(driverToken))
      .send({ outcome: 'full', amountYer: 10500 })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('NO_COD_FOR_MANUAL_TRANSFER'));
    const tracking = await http().get(`/orders/${order.id}/tracking`)
      .set(bearer(customerToken)).expect(200);
    expect(tracking.body.data.paymentStatus).toBe('APPROVED');
    expect(tracking.body.data.shipment.codOutstandingYer).toBe(0);
    await http().post(`/driver/shipments/${shipment.id}/deliver`)
      .set(bearer(driverToken))
      .send({ otp: tracking.body.data.shipment.deliveryOtp })
      .expect(200);
    const delivered = await http().get(`/orders/${order.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(delivered.body.data.status).toBe('delivered');

    const data = await report();
    expect(data.totals.receivedYer).toBe(10500);
    expect(data.totals.heldYer).toBe(10500);
    expect(Object.values(data.reconciliation)).toEqual(
      expect.arrayContaining([true]),
    );
    expect(Object.values(data.reconciliation).every(Boolean)).toBe(true);
    const notifications = await prisma.notification.findMany({
      where: { userId: 'user-demo-customer', type: 'payment_approved' },
    });
    expect(notifications).toHaveLength(1);
  });

  it('رفض بسبب إلزامي وإعادة تقديم بملف جديد ثم اعتماد، والسابق محفوظ بتدقيقه', async () => {
    await createAccount();
    const order = await createManualOrder();
    await submitReceipt(order.id, 10500);
    const payment = await getPayment(order.id);
    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${payment.id}/reject`)
      .set(bearer(adminToken)).send({}).expect(400);
    const rejected = await http()
      .post(`/admin/payments/${payment.id}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'الإيصال غير واضح، أعد رفعه بصورة أوضح' })
      .expect(200);
    expect(rejected.body.data.status).toBe('REJECTED');
    expect(rejected.body.data.rejectionReason).toContain('غير واضح');
    expect(rejected.body.data.canSubmitReceipt).toBe(true);

    const resubmitted = await submitReceipt(order.id, 10500);
    expect(resubmitted.payment.status).toBe('RECEIPT_SUBMITTED');
    expect(resubmitted.payment.receipts).toHaveLength(2);
    expect(resubmitted.payment.receipts[0].status).toBe('rejected');
    expect(resubmitted.payment.receipts[1].status).toBe('uploaded');
    const approved = await approvePayment(payment.id);
    expect(approved.status).toBe('APPROVED');
    expect(approved.auditLog.map((a: { action: string }) => a.action)).toEqual(
      expect.arrayContaining([
        'created', 'receipt_submitted', 'review_started', 'rejected',
        'receipt_submitted', 'review_started', 'approved',
      ]),
    );
  });

  it('ناقص وزائد لا يُعتمدان، وبعد تصحيح المبلغ بالضبط يُعتمد', async () => {
    await createAccount();
    const order = await createManualOrder();
    await submitReceipt(order.id, 10000);
    let payment = await getPayment(order.id);
    expect(payment.amountMatches).toBe(false);
    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(409)
      .expect((res) => expect(res.body.code).toBe('PAYMENT_AMOUNT_MISMATCH'));
    await http().post(`/admin/payments/${payment.id}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'المبلغ ناقص عن المطلوب' }).expect(200);

    await submitReceipt(order.id, 11000);
    payment = await getPayment(order.id);
    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    await http().post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(409);
    await http().post(`/admin/payments/${payment.id}/reject`)
      .set(bearer(adminToken))
      .send({ reason: 'المبلغ زائد عن المطلوب' }).expect(200);

    await submitReceipt(order.id, 10500);
    const approved = await approvePayment(payment.id);
    expect(approved.status).toBe('APPROVED');
    const data = await report();
    expect(data.totals.receivedYer).toBe(10500);
  });

  it('ملفات مزيفة ومنتهية ومكررة ولطلب آخر تُرفض، وعزل عميل وبائع عن الإيصال', async () => {
    await createAccount();
    const order = await createManualOrder();
    const fake = Buffer.from('MZ-this-is-not-an-image-at-all........');
    const fakeIntent = await intent(order.id, fake, 10500);
    await http().put(fakeIntent.uploadUrl)
      .set('content-type', 'image/png').send(fake).expect(400);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const svgIntent = await intent(order.id, svg, 10500);
    await http().put(svgIntent.uploadUrl)
      .set('content-type', 'image/png').send(svg).expect(400);
    // توقيع معدّل
    const good = await makeReceiptPng();
    const goodIntent = await intent(order.id, good, 10500);
    await http().put(`${goodIntent.uploadUrl}x`)
      .set('content-type', 'image/png').send(good).expect(403);
    // نوع معلن كاذب
    const mimeIntent = await intent(order.id, good, 10500, {}, customerToken, 'image/jpeg');
    await http().put(mimeIntent.uploadUrl)
      .set('content-type', 'image/jpeg').send(good).expect(400);

    const submitted = await submitReceipt(order.id, 10500, {
      transferReference: `DUP-${RUN}`,
    }, good);
    const receiptUrl = submitted.receipt.url as string;
    // عميل آخر وبائع آخر لا يريان الدفع، وبائع الطلب يرى الحالة فقط
    await http().get(`/orders/${order.id}/payment`)
      .set(bearer(customer2Token)).expect(404);
    await http().get(`/orders/${order.id}/payment`)
      .set(bearer(otherSellerToken)).expect(404);
    const sellerView = await http().get(`/orders/${order.id}/payment`)
      .set(bearer(sellerToken)).expect(200);
    expect(sellerView.body.data.status).toBe('RECEIPT_SUBMITTED');
    expect(sellerView.body.data.receipts).toBeUndefined();
    expect(sellerView.body.data.instructions).toBeUndefined();
    // رابط الإيصال الموقّع يعمل، وبدون توقيع/بتوقيع معدّل لا
    await http().get(receiptUrl).expect(200);
    await http().get(receiptUrl.split('?')[0]).expect(403);
    await http().get(`${receiptUrl}x`).expect(403);

    // نفس الملف لطلب عميل آخر: بصمة مكررة
    const order2 = await createManualOrder(customer2Token);
    const dupIntent = await intent(order2.id, good, 10500, {}, customer2Token);
    await http().put(dupIntent.uploadUrl)
      .set('content-type', 'image/png').send(good).expect(409)
      .expect((res) => expect(res.body.code).toBe('DUPLICATE_RECEIPT'));
    // ملف جديد لكن مرجع التحويل نفسه لطلب آخر
    const other = await makeReceiptPng();
    const refIntent = await intent(
      order2.id, other, 10500, { transferReference: `DUP-${RUN}` }, customer2Token,
    );
    await http().put(refIntent.uploadUrl)
      .set('content-type', 'image/png').send(other).expect(409)
      .expect((res) => expect(res.body.code).toBe('DUPLICATE_TRANSFER_REFERENCE'));
    expect(await fs.readdir(path.join(storageRoot(), 'quarantine'))).toEqual([]);
  });

  it('تزامن: رفعان واعتمادان، فائز واحد ودفتر واحد', async () => {
    await createAccount();
    const order = await createManualOrder();
    const fileA = await makeReceiptPng();
    const fileB = await makeReceiptPng();
    const intentA = await intent(order.id, fileA, 10500);
    const intentB = await intent(order.id, fileB, 10500);
    const uploads = await Promise.all([
      http().put(intentA.uploadUrl).set('content-type', 'image/png').send(fileA),
      http().put(intentB.uploadUrl).set('content-type', 'image/png').send(fileB),
    ]);
    expect(uploads.map((r) => r.status).sort()).toEqual([200, 409]);
    const payment = await getPayment(order.id);
    expect(payment.status).toBe('RECEIPT_SUBMITTED');
    expect(payment.receipts.filter((r: { status: string }) => r.status === 'uploaded')).toHaveLength(1);

    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);
    const approvals = await Promise.all([
      http().post(`/admin/payments/${payment.id}/approve`)
        .set(bearer(adminToken)).set('Idempotency-Key', `conc-a-${RUN}`).send({}),
      http().post(`/admin/payments/${payment.id}/approve`)
        .set(bearer(adminToken)).set('Idempotency-Key', `conc-b-${RUN}`).send({}),
    ]);
    expect(approvals.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.financialLedgerEntry.count({
      where: { paymentId: payment.id, entryType: 'manual_transfer_received' },
    })).toBe(1);
    const data = await report();
    expect(Object.values(data.reconciliation).every(Boolean)).toBe(true);
  });

  it('انقطاع قاعدة أثناء اعتماد لا يترك أثراً جزئياً، وإعادة المحاولة تنجح مرة واحدة', async () => {
    await createAccount();
    const order = await createManualOrder();
    await submitReceipt(order.id, 10500);
    const payment = await getPayment(order.id);
    await http().post(`/admin/payments/${payment.id}/start-review`)
      .set(bearer(adminToken)).send({}).expect(200);

    const appName = `batch11-fail-${RUN}`;
    const baseUrl = process.env.DATABASE_URL as string;
    const dedicated = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}application_name=${appName}`,
      }),
    });
    const dedicatedPayments = new PaymentsService(
      dedicated as unknown as PrismaService,
      new LocalStorageAdapter('PAYMENT_RECEIPT_STORAGE_DIR', 'payment-receipts'),
      new PaymentSigningService(),
      new PrismaDeliveryRepository(dedicated as unknown as PrismaService),
    );
    try {
      await expect(
        dedicatedPayments.approve(
          { userId: 'user-demo-admin', phone: '+967770000004', role: 'admin', isDemo: true },
          payment.id,
          {},
          undefined,
          {
            afterLedgerWritten: async () => {
              await prisma.$queryRaw`
                SELECT pg_terminate_backend(pid)
                FROM pg_stat_activity
                WHERE application_name = ${appName}
                  AND pid <> pg_backend_pid()`;
            },
          },
        ),
      ).rejects.toThrow();
    } finally {
      await dedicated.$disconnect().catch(() => undefined);
    }
    const after = await getPayment(order.id, adminToken);
    expect(after.status).toBe('UNDER_REVIEW');
    expect(await prisma.financialLedgerEntry.count({
      where: { paymentId: payment.id },
    })).toBe(0);
    expect(await prisma.paymentAuditLog.count({
      where: { paymentId: payment.id, action: 'approved' },
    })).toBe(0);
    expect(await prisma.outboxEvent.count({
      where: { aggregateId: payment.id, eventType: 'payment_approved' },
    })).toBe(0);

    const approved = await http()
      .post(`/admin/payments/${payment.id}/approve`)
      .set(bearer(adminToken)).send({}).expect(200);
    expect(approved.body.data.status).toBe('APPROVED');
    expect(await prisma.financialLedgerEntry.count({
      where: { paymentId: payment.id, entryType: 'manual_transfer_received' },
    })).toBe(1);
  });

  it('فشل/تأخر إشعار بعد اعتماد: إعادة معالجة Outbox بلا تكرار', async () => {
    await createAccount();
    const order = await createManualOrder();
    await submitReceipt(order.id, 10500);
    const payment = await getPayment(order.id);
    process.env.OUTBOX_INLINE_PROCESSING = 'false';
    try {
      await approvePayment(payment.id);
    } finally {
      delete process.env.OUTBOX_INLINE_PROCESSING;
    }
    // محاكاة عامل توقف بعد الالتزام: حدث معلق بلا إشعار بعد
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: {
        aggregateId: payment.id, eventType: 'payment_approved',
        recipientUserId: 'user-demo-customer',
      },
    });
    await prisma.notification.deleteMany({
      where: { dedupeKey: event.dedupeKey },
    });
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: { status: 'pending', processedAt: null, lockedAt: null, lockedBy: null },
    });
    const repo = new PrismaDeliveryRepository(prisma);
    await repo.processOutbox({ limit: 50, workerId: `t1-${RUN}`, nowMs: Date.now() });
    await repo.processOutbox({ limit: 50, workerId: `t2-${RUN}`, nowMs: Date.now() });
    expect(await prisma.notification.count({
      where: { dedupeKey: event.dedupeKey },
    })).toBe(1);
    const done = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(done.status).toBe('processed');
  });

  it('انتهاء مهلة: دفع EXPIRED وطلب ملغي ومخزون محرَّر مرة واحدة وإشعار', async () => {
    await createAccount();
    const before = await stock();
    const order = await createManualOrder();
    expect(await stock()).toBe(before - 1);
    const payment = await getPayment(order.id);
    await prisma.orderPayment.update({
      where: { id: payment.id },
      data: {
        createdAt: new Date(Date.now() - 2 * 24 * 3600_000),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const expired = await http().post('/admin/payments/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(expired.body.data.expired).toBe(1);
    const after = await getPayment(order.id);
    expect(after.status).toBe('EXPIRED');
    expect(after.orderStatus).toBe('cancelled');
    expect(await stock()).toBe(before);
    const again = await http().post('/admin/payments/expire-due')
      .set(bearer(adminToken)).send({}).expect(200);
    expect(again.body.data.expired).toBe(0);
    expect(await stock()).toBe(before);
    expect(await prisma.stockMovement.count({
      where: { referenceId: order.id, type: 'release' },
    })).toBe(1);
    expect(await prisma.notification.count({
      where: { userId: 'user-demo-customer', type: 'payment_expired' },
    })).toBe(1);
  });

  it('تزامن انتهاء مع تقديم إيصال: نتيجة واحدة متسقة بلا مال ولا مخزون مزدوج', async () => {
    await createAccount();
    const before = await stock();
    const order = await createManualOrder();
    const file = await makeReceiptPng();
    const created = await intent(order.id, file, 10500);
    const payment = await getPayment(order.id);
    await prisma.orderPayment.update({
      where: { id: payment.id },
      data: { expiresAt: new Date(Date.now() + 30_000) },
    });
    const [uploadRes, expireRes] = await Promise.all([
      http().put(created.uploadUrl).set('content-type', 'image/png').send(file),
      payments.expireDuePayments(
        { userId: 'system', role: 'system' },
        Date.now() + 60_000,
      ),
    ]);
    const after = await getPayment(order.id);
    if (uploadRes.status === 200) {
      expect(expireRes.expired).toBe(0);
      expect(after.status).toBe('RECEIPT_SUBMITTED');
      expect(after.orderStatus).toBe('pending_confirmation');
      expect(await stock()).toBe(before - 1);
    } else {
      expect(uploadRes.status).toBe(409);
      expect(expireRes.expired).toBe(1);
      expect(after.status).toBe('EXPIRED');
      expect(after.orderStatus).toBe('cancelled');
      expect(await stock()).toBe(before);
    }
    expect(await prisma.financialLedgerEntry.count({
      where: { paymentId: payment.id },
    })).toBe(0);
  });

  it('إلغاء قبل اعتماد ينتهي بلا دفتر، وإلغاء بعد اعتماد ردّ مستحق ثم منفَّذ بعكسيات', async () => {
    await createAccount();
    const order1 = await createManualOrder();
    await http().post(`/orders/${order1.id}/cancel`)
      .set(bearer(customerToken)).send({}).expect(200);
    let payment = await getPayment(order1.id);
    expect(payment.status).toBe('EXPIRED');
    expect(await prisma.financialLedgerEntry.count({
      where: { paymentId: payment.id },
    })).toBe(0);

    const order2 = await createManualOrder();
    await submitReceipt(order2.id, 10500);
    payment = await getPayment(order2.id);
    await approvePayment(payment.id);
    await http().post(`/orders/${order2.id}/cancel`)
      .set(bearer(customerToken)).send({}).expect(200);
    payment = await getPayment(order2.id);
    expect(payment.status).toBe('REFUND_PENDING');
    let data = await report();
    expect(data.totals.heldYer).toBe(0);
    expect(data.totals.refundOutstandingYer).toBe(10500);
    const entries = await prisma.financialLedgerEntry.findMany({
      where: { paymentId: payment.id },
      orderBy: { seq: 'asc' },
    });
    expect(entries.map((e) => e.entryType)).toEqual([
      'manual_transfer_received', 'reversal', 'customer_refund_due',
    ]);
    expect(entries[1].reversalOfId).toBe(entries[0].id);
    expect(entries[1].amountYer).toBe(-10500);

    const refunded = await http()
      .post(`/admin/payments/${payment.id}/refund-paid`)
      .set(bearer(adminToken))
      .set('Idempotency-Key', `refund-${RUN}-paid`)
      .send({ reason: 'رُدّ المبلغ للعميل', refundReference: `TEST-REFUND-${RUN}` })
      .expect(200);
    expect(refunded.body.data.status).toBe('REFUNDED');
    await http()
      .post(`/admin/payments/${payment.id}/refund-paid`)
      .set(bearer(adminToken))
      .set('Idempotency-Key', `refund-${RUN}-paid`)
      .send({ reason: 'رُدّ المبلغ للعميل', refundReference: `TEST-REFUND-${RUN}` })
      .expect(200);
    expect(await prisma.financialLedgerEntry.count({
      where: { paymentId: payment.id, entryType: 'manual_transfer_refund_paid' },
    })).toBe(1);
    data = await report();
    expect(data.totals.refundOutstandingYer).toBe(0);
    expect(Object.values(data.reconciliation).every(Boolean)).toBe(true);
  });

  it('إتمام سلة بتحويل يدوي بعدم تكرار: replay طلب ودفع واحد، وبصمة مختلفة تعارض', async () => {
    const account = await createAccount();
    await http().post('/cart/items').set(bearer(customerToken))
      .send({ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity: 1 })
      .expect(201);
    const address = await http().post('/customer/addresses')
      .set(bearer(customerToken))
      .send({
        recipientName: 'عميل اختبار', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        street: 'شارع التحرير', isDefault: true,
      })
      .expect(201);
    const key = `checkout-manual-${RUN}`;
    const body = {
      addressId: address.body.data.id,
      paymentMethod: 'manual_transfer',
      transferAccountId: account.id,
    };
    const first = await http().post('/checkout').set(bearer(customerToken))
      .set('Idempotency-Key', key).send(body).expect(201);
    const replay = await http().post('/checkout').set(bearer(customerToken))
      .set('Idempotency-Key', key).send(body).expect(200);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await prisma.orderPayment.count()).toBe(1);
    await http().post('/checkout').set(bearer(customerToken))
      .set('Idempotency-Key', key)
      .send({ addressId: address.body.data.id, paymentMethod: 'cod' })
      .expect(409);
  });

  it('قيود قاعدة مباشرة: حالة دفع وبصمة إيصال وشكل دفتر لا تُخترق', async () => {
    await createAccount();
    const order = await createManualOrder();
    await submitReceipt(order.id, 10500);
    const payment = await getPayment(order.id);
    await expect(
      prisma.$executeRaw`UPDATE "order_payments" SET "status" = 'PAID' WHERE "id" = ${payment.id}`,
    ).rejects.toThrow();
    const receipt = await prisma.paymentReceipt.findFirstOrThrow({
      where: { paymentId: payment.id },
    });
    await expect(
      prisma.paymentReceipt.create({
        data: {
          id: `rcpt-dup-${RUN}`, paymentId: payment.id, orderId: order.id,
          customerId: 'user-demo-customer', attemptNumber: 99,
          status: 'uploaded', declaredSizeBytes: 10,
          declaredMimeType: 'image/png', declaredAmountYer: 10500,
          storageKey: `receipts/${randomUUID()}.png`,
          mimeType: 'image/png', sizeBytes: 10, width: 10, height: 10,
          originalSha256: receipt.originalSha256,
          sha256: 'a'.repeat(64),
          expiresAt: new Date(Date.now() + 60_000),
          uploadedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
  });

  it('بقاء بعد إعادة تشغيل التطبيق: دفع وإيصال وحالة وعرض موقّع', async () => {
    await createAccount();
    const order = await createManualOrder();
    const submitted = await submitReceipt(order.id, 10500);
    const payment = await getPayment(order.id);
    await approvePayment(payment.id);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app2 = moduleRef.createNestApplication();
    await app2.init();
    try {
      const res = await request(app2.getHttpServer())
        .get(`/orders/${order.id}/payment`)
        .set(bearer(customerToken))
        .expect(200);
      expect(res.body.data.status).toBe('APPROVED');
      expect(res.body.data.receipts[0].id).toBe(submitted.receipt.id);
      await request(app2.getHttpServer())
        .get(res.body.data.receipts[0].url)
        .expect(200);
      const row = await prisma.paymentReceipt.findUniqueOrThrow({
        where: { id: submitted.receipt.id },
      });
      await expect(
        fs.stat(path.join(storageRoot(), row.storageKey as string)),
      ).resolves.toBeTruthy();
    } finally {
      await app2.close();
    }
  });
});
