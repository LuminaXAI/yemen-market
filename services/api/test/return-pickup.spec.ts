import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ReturnPickupService } from '../src/after-sales/return-pickup.service';
import { PrismaService } from '../src/database/prisma.service';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 20: استلام إرجاعات ميداني وفحص بائع ضد PostgreSQL معزول.
 * رسم الاستلام بلقطة رسم الطلب التجريبي الموسوم (أمانة العاصمة
 * 1000) ومتحمله بلقطة السياسة؛ لا قيم حقيقية جديدة.
 */
const RUN = randomUUID().slice(0, 8).toLowerCase();
let imageSeq = 0;
async function makePng(): Promise<Buffer> {
  imageSeq += 1;
  return sharp({
    create: {
      width: 24, height: 24, channels: 3,
      background: { r: 60 + imageSeq, g: 80, b: 120 },
    },
  }).png().toBuffer();
}

describe('Return pickup and seller inspection (batch 20)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let pickup: ReturnPickupService;
  let customerToken: string;
  let sellerToken: string;
  let seller2Token: string;
  let adminToken: string;
  let admin2Token: string;
  let admin3Token: string;
  let operationsToken: string;
  let supportToken: string;
  let readonlyToken: string;
  let driverToken: string;
  let driver2Token: string;

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const window = () => ({
    scheduledFrom: new Date(Date.now() + 3600_000).toISOString(),
    scheduledTo: new Date(Date.now() + 3 * 3600_000).toISOString(),
  });

  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }

  async function deliveredOrder(quantity = 2, extra: Record<string, unknown> = {}) {
    if (extra.couponCode) {
      const address = await http().post('/customer/addresses')
        .set(bearer(customerToken)).send({
          label: 'المنزل', recipientName: 'عميل اختبار كامل',
          phone: '771234567', governorateCode: 'sanaa-city',
          districtCode: 'al-tahrir', neighborhood: 'حي الجامعة',
          street: 'شارع التحرير',
        }).expect(201);
      await http().post('/cart/items').set(bearer(customerToken)).send({
        productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity,
      }).expect(201);
      const checkout = await http().post('/checkout').set(bearer(customerToken))
        .send({ addressId: address.body.data.id, couponCode: extra.couponCode })
        .expect(201);
      const order = checkout.body.data;
      await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
        .send({ status: 'confirmed' }).expect(200);
      await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
        .send({ status: 'preparing' }).expect(200);
      const assigned = await http()
        .post(`/admin/orders/${order.id}/assign-driver`).set(bearer(adminToken))
        .send({ driverUserId: 'user-demo-driver' }).expect(201);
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
      const item = await prisma.orderItem.findFirstOrThrow({
        where: { orderId: order.id },
      });
      return { order, item };
    }
    const orderRes = await http().post('/orders').set(bearer(customerToken)).send({
      customerName: 'عميل اختبار كامل', phone: '0771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      address: 'شارع التحرير، قرب الجامعة',
      items: [{ productId: 'prod-basmati-rice', variantId: 'var-rice-5kg', quantity }],
      paymentMethod: 'cod', ...extra,
    }).expect(201);
    const order = orderRes.body.data;
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'confirmed' }).expect(200);
    await http().patch(`/orders/${order.id}/status`).set(bearer(sellerToken))
      .send({ status: 'preparing' }).expect(200);
    const assigned = await http()
      .post(`/admin/orders/${order.id}/assign-driver`).set(bearer(adminToken))
      .send({ driverUserId: 'user-demo-driver' }).expect(201);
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
    const item = await prisma.orderItem.findFirstOrThrow({
      where: { orderId: order.id },
    });
    return { order, item };
  }

  async function approvedReturn(
    orderId: string, orderItemId: string, quantity: number,
    reasonCategory = 'changed_mind',
  ) {
    const created = await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId, reasonCategory, description: 'سبب إرجاع موثق للاختبار',
        items: [{ orderItemId, quantity }],
      }).expect(201);
    await http().post(`/seller/returns/${created.body.data.id}/approve`)
      .set(bearer(sellerToken)).send({ reason: 'نقبل الإرجاع للاستلام والفحص' })
      .expect(200);
    return created.body.data;
  }

  async function assignPickup(
    returnId: string, extra: Record<string, unknown> = {},
    token = adminToken, driverUserId = 'user-demo-driver',
  ) {
    const res = await http().post(`/admin/returns/${returnId}/assign-pickup`)
      .set(bearer(token))
      .send({ driverUserId, ...window(), reason: 'تعيين استلام إرجاع', ...extra })
      .expect(201);
    return res.body.data;
  }

  async function customerCode(returnId: string): Promise<string> {
    const res = await http().get(`/returns/${returnId}/pickup`)
      .set(bearer(customerToken)).expect(200);
    return res.body.data.pickupCode as string;
  }

  async function uploadEvidence(path: string, token: string) {
    const file = await makePng();
    const intent = await http().post(path).set(bearer(token))
      .send({ declaredSizeBytes: file.length, declaredMimeType: 'image/png' })
      .expect(201);
    const uploaded = await http().put(intent.body.data.uploadUrl)
      .set('content-type', 'image/png').send(file).expect(200);
    return { intent: intent.body.data, uploaded: uploaded.body.data, file };
  }

  async function driverToArrived(taskId: string, token = driverToken) {
    await http().post(`/driver/return-pickups/${taskId}/accept`)
      .set(bearer(token)).send({}).expect(200);
    await http().post(`/driver/return-pickups/${taskId}/on-the-way`)
      .set(bearer(token)).send({}).expect(200);
    await http().post(`/driver/return-pickups/${taskId}/arrived`)
      .set(bearer(token)).send({}).expect(200);
  }

  function collectBody(
    returnItemId: string, quantity: number, code: string,
    extra: Record<string, unknown> = {},
  ) {
    return {
      code,
      items: [{
        returnItemId, quantityCollected: quantity,
        externalCondition: 'sealed',
      }],
      ...extra,
    };
  }

  async function stock(): Promise<number> {
    return (await prisma.productVariant.findUniqueOrThrow({
      where: { id: 'var-rice-5kg' }, select: { stock: true },
    })).stock;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    pickup = app.get(ReturnPickupService);
  });

  beforeEach(async () => {
    await resetTestDatabase();
    pickup.testHooks = undefined;
    customerToken = await login('770000001');
    sellerToken = await login('770000003');
    seller2Token = await login('770000006');
    adminToken = await login('770000004');
    driverToken = await login('770000005');
    driver2Token = await login('770000007');
    const staff: [string, string, string][] = [
      ['user-test-admin-2', '+967770000099', 'owner'],
      ['user-test-admin-3', '+967770000098', 'finance'],
      ['user-test-operations', '+967770000097', 'operations'],
      ['user-test-support', '+967770000096', 'support'],
      ['user-test-readonly', '+967770000095', 'readonly'],
    ];
    for (const [id, phone, adminRole] of staff) {
      await prisma.user.create({
        data: {
          id, phone, nameAr: `إدارة اختبار ${adminRole}`, role: 'admin',
          adminRole, adminStatus: 'active', isDemo: true,
        },
      });
    }
    admin2Token = await login('770000099');
    admin3Token = await login('770000098');
    operationsToken = await login('770000097');
    supportToken = await login('770000096');
    readonlyToken = await login('770000095');
  });

  afterAll(async () => { await app.close(); });

  it('تعيين لمعتمد فقط بنافذة صالحة وخصوصية ورمز عميل وحده وعزل سائق وانتقالات صارمة', async () => {
    const { order, item } = await deliveredOrder(1);
    const created = await http().post('/customer/returns').set(bearer(customerToken))
      .send({
        orderId: order.id, reasonCategory: 'changed_mind',
        description: 'غيّرت رأيي', items: [{ orderItemId: item.id, quantity: 1 }],
      }).expect(201);
    const returnId = created.body.data.id;
    await http().post(`/admin/returns/${returnId}/assign-pickup`)
      .set(bearer(adminToken))
      .send({ driverUserId: 'user-demo-driver', ...window() }).expect(409);
    await http().post(`/seller/returns/${returnId}/approve`)
      .set(bearer(sellerToken)).send({ reason: 'قبول' }).expect(200);
    await http().post(`/admin/returns/${returnId}/assign-pickup`)
      .set(bearer(adminToken)).send({
        driverUserId: 'user-demo-driver',
        scheduledFrom: new Date(Date.now() - 7200_000).toISOString(),
        scheduledTo: new Date(Date.now() - 3600_000).toISOString(),
      }).expect(400);
    const task = await assignPickup(returnId);
    expect(task).toMatchObject({
      status: 'assigned', returnStatus: 'PICKUP_PENDING',
      pickupFee: {
        amountYer: 1000, bearer: 'customer',
        settlementMethod: 'cash_at_pickup', settlementStatus: 'pending',
      },
    });
    const driverView = await http().get(`/driver/return-pickups/${task.id}`)
      .set(bearer(driverToken)).expect(200);
    expect(driverView.body.data).toMatchObject({
      customerName: 'عميل', contactRevealed: false,
    });
    expect(driverView.body.data.customerPhone).not.toContain('7712345');
    expect(driverView.body.data.address).toBeUndefined();
    expect(driverView.body.data.pickupCode).toBeUndefined();
    const code = await customerCode(returnId);
    expect(code).toMatch(/^\d{6}$/);
    const adminView = await http().get(`/admin/return-pickups/${task.id}`)
      .set(bearer(adminToken)).expect(200);
    expect(JSON.stringify(adminView.body)).not.toContain('"pickupCode"');
    const sellerView = await http().get(`/returns/${returnId}/pickup`)
      .set(bearer(sellerToken)).expect(200);
    expect(sellerView.body.data.customerPhone).toBeUndefined();
    expect(JSON.stringify(sellerView.body)).not.toContain('"pickupCode"');
    // سائق آخر لا يرى ولا يتصرف
    await http().get(`/driver/return-pickups/${task.id}`)
      .set(bearer(driver2Token)).expect(404);
    await http().post(`/driver/return-pickups/${task.id}/accept`)
      .set(bearer(driver2Token)).send({}).expect(404);
    // لا قفز حالات
    await http().post(`/driver/return-pickups/${task.id}/arrived`)
      .set(bearer(driverToken)).send({}).expect(409);
    await http().post(`/driver/return-pickups/${task.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(created.body.data.items[0].id, 1, code)).expect(409);
    const accepted = await http().post(`/driver/return-pickups/${task.id}/accept`)
      .set(bearer(driverToken)).send({}).expect(200);
    expect(accepted.body.data).toMatchObject({
      status: 'accepted', contactRevealed: true,
      customerName: 'عميل اختبار كامل',
    });
    expect(accepted.body.data.customerPhone).toContain('771234567');
    expect(accepted.body.data.address).toContain('التحرير');
    // تعيين ثانٍ نشط ممنوع
    await http().post(`/admin/returns/${returnId}/assign-pickup`)
      .set(bearer(adminToken))
      .send({ driverUserId: 'user-demo-driver-2', ...window() }).expect(409);
  });

  it('تزامن تعيين لفائز واحد وإعادة إرسال idempotent بلا مهمة ثانية', async () => {
    const { order, item } = await deliveredOrder(1);
    const ret = await approvedReturn(order.id, item.id, 1);
    const results = await Promise.all([
      http().post(`/admin/returns/${ret.id}/assign-pickup`)
        .set(bearer(adminToken))
        .send({ driverUserId: 'user-demo-driver', ...window() }),
      http().post(`/admin/returns/${ret.id}/assign-pickup`)
        .set(bearer(admin2Token))
        .send({ driverUserId: 'user-demo-driver-2', ...window() }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.returnPickupTask.count({ where: { returnId: ret.id } })).toBe(1);

    const second = await deliveredOrder(1);
    const ret2 = await approvedReturn(second.order.id, second.item.id, 1);
    const key = `pickup-assign-${RUN}-1`;
    const first = await http().post(`/admin/returns/${ret2.id}/assign-pickup`)
      .set(bearer(adminToken)).set('idempotency-key', key)
      .send({ driverUserId: 'user-demo-driver', ...window() }).expect(201);
    const replay = await http().post(`/admin/returns/${ret2.id}/assign-pickup`)
      .set(bearer(adminToken)).set('idempotency-key', key)
      .send({ driverUserId: 'user-demo-driver', ...window() }).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await prisma.returnPickupTask.count({ where: { returnId: ret2.id } })).toBe(1);
  });

  it('رحلة كاملة: رفض وإعادة تعيين وتعذر وجدولة واستلام نقدي وصور وتسليم وفحص بائع مختلط واسترداد منفصل', async () => {
    const { order, item } = await deliveredOrder(2);
    const stockBefore = await stock();
    const ret = await approvedReturn(order.id, item.id, 2, 'changed_mind');
    const returnItemId = ret.items[0].id;
    const task = await assignPickup(ret.id);
    // تجميد مستحق البائع عند التعيين
    const payable = await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(payable.frozenYer).toBe(19000);
    await http().post(`/driver/return-pickups/${task.id}/reject`)
      .set(bearer(driverToken)).send({}).expect(400);
    const rejected = await http().post(`/driver/return-pickups/${task.id}/reject`)
      .set(bearer(driverToken)).send({ reason: 'خارج منطقة عملي اليوم' }).expect(200);
    expect(rejected.body.data.status).toBe('rejected');
    expect(rejected.body.data.customerPhone).not.toContain('7712345');
    const task2 = await assignPickup(ret.id, {}, adminToken, 'user-demo-driver-2');
    expect(task2.attemptNumber).toBe(2);
    await driverToArrived(task2.id, driver2Token);
    await http().post(`/driver/return-pickups/${task2.id}/fail`)
      .set(bearer(driver2Token)).send({ reason: 'العميل غير موجود' }).expect(200);
    const rescheduled = await http()
      .post(`/admin/return-pickups/${task2.id}/reschedule`)
      .set(bearer(operationsToken))
      .send({ ...window(), reason: 'إعادة محاولة بموعد جديد' }).expect(200);
    expect(rescheduled.body.data.status).toBe('assigned');
    await driverToArrived(task2.id, driver2Token);
    const code = await customerCode(ret.id);
    // رمز خاطئ يعدّ محاولة مدققة
    await http().post(`/driver/return-pickups/${task2.id}/collect`)
      .set(bearer(driver2Token))
      .send(collectBody(returnItemId, 2, '000000', { feeCollectedYer: 1000 }))
      .expect(400);
    const afterWrong = await prisma.returnPickupTask.findUniqueOrThrow({
      where: { id: task2.id },
    });
    expect(afterWrong.codeAttempts).toBe(1);
    // بلا صورة دليل لا استلام، وبلا رسم نقدي كامل لا استلام
    await http().post(`/driver/return-pickups/${task2.id}/collect`)
      .set(bearer(driver2Token))
      .send(collectBody(returnItemId, 2, code, { feeCollectedYer: 1000 }))
      .expect(409);
    const evidence = await uploadEvidence(
      `/driver/return-pickups/${task2.id}/evidence/upload-intent`, driver2Token,
    );
    expect(JSON.stringify(evidence)).not.toContain('storageKey');
    await http().post(`/driver/return-pickups/${task2.id}/collect`)
      .set(bearer(driver2Token))
      .send(collectBody(returnItemId, 2, code, { feeCollectedYer: 500 }))
      .expect(409);
    const collected = await http().post(`/driver/return-pickups/${task2.id}/collect`)
      .set(bearer(driver2Token))
      .set('idempotency-key', `collect-${RUN}-1`)
      .send(collectBody(returnItemId, 2, code, { feeCollectedYer: 1000 }))
      .expect(200);
    expect(collected.body.data).toMatchObject({
      status: 'collected', returnStatus: 'PICKED_UP', contactRevealed: false,
      pickupFee: { settlementStatus: 'cash_collected_by_driver', collectedYer: 1000 },
    });
    expect(await stock()).toBe(stockBefore);
    // إعادة إرسال الاستلام بنفس المفتاح لا تكرر الرسم
    await http().post(`/driver/return-pickups/${task2.id}/collect`)
      .set(bearer(driver2Token))
      .set('idempotency-key', `collect-${RUN}-1`)
      .send(collectBody(returnItemId, 2, code, { feeCollectedYer: 1000 }))
      .expect(200);
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: ret.id, entryType: 'return_pickup_fee_cash_collected' },
    })).toBe(1);
    const handed = await http().post(`/driver/return-pickups/${task2.id}/handover`)
      .set(bearer(driver2Token))
      .send({ handoverType: 'seller', handoverNote: 'سلّمت للمتجر' }).expect(200);
    expect(handed.body.data).toMatchObject({
      status: 'delivered_to_inspection', returnStatus: 'RECEIVED',
    });
    await http().post(`/seller/returns/${ret.id}/receive-for-inspection`)
      .set(bearer(sellerToken)).send({ reason: 'استلمت المرتجع للفحص' }).expect(200);
    // فحص بائع بلا صورة ممنوع، وبائع آخر 404
    await http().post(`/seller/returns/${ret.id}/inspect`)
      .set(bearer(seller2Token))
      .send({
        reason: 'فحص غيري',
        items: [{ returnItemId, outcome: 'restockable', quantity: 2 }],
      }).expect(404);
    await http().post(`/seller/returns/${ret.id}/inspect`)
      .set(bearer(sellerToken))
      .send({
        reason: 'فحص بلا صورة',
        items: [{ returnItemId, outcome: 'restockable', quantity: 2 }],
      }).expect(409);
    await uploadEvidence(`/returns/${ret.id}/evidence/upload-intent`, sellerToken);
    const inspected = await http().post(`/seller/returns/${ret.id}/inspect`)
      .set(bearer(sellerToken))
      .send({
        reason: 'فحص البائع بصورة وسبب',
        items: [
          { returnItemId, outcome: 'restockable', quantity: 1, note: 'سليم مغلق' },
          { returnItemId, outcome: 'damaged', quantity: 1, note: 'كيس ممزق' },
        ],
      }).expect(200);
    expect(inspected.body.data.status).toBe('INSPECTED');
    expect(inspected.body.data.items[0]).toMatchObject({
      inspectionStatus: 'mixed', restockableQuantity: 1,
      damagedQuantity: 1, restockedQuantity: 1, receivedQuantity: 2,
    });
    expect(await stock()).toBe(stockBefore + 1);
    // فحص ثانٍ لا يكرر المخزون
    await http().post(`/admin/returns/${ret.id}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص مكرر',
        items: [{ returnItemId, outcome: 'restockable', quantity: 1 }],
      }).expect(409);
    expect(await stock()).toBe(stockBefore + 1);
    // استرداد منفصل باعتماد وتنفيذ وفصل أشخاص؛ رسم العميل نقدي فلا خصم
    const refund = await http().post(`/admin/returns/${ret.id}/refunds`)
      .set(bearer(adminToken))
      .send({ amountYer: 9500, reason: 'رد قيمة الصالح فقط' }).expect(201);
    expect(refund.body.data).toMatchObject({
      amountYer: 9500, pickupFeeDeductedYer: 0, status: 'PENDING_APPROVAL',
    });
    await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(adminToken)).send({ reason: 'اعتماد ذاتي' }).expect(409);
    await http().post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'راجعت الفحص' }).expect(200);
    await http().post(`/admin/refunds/${refund.body.data.id}/execute`)
      .set(bearer(admin3Token))
      .send({
        reason: 'سلّمنا نقداً بإقرار', executionMethod: 'cash',
        executionReference: `CASH-${RUN}-pickup`,
      }).expect(200);
    const done = await http().get(`/customer/returns/${ret.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(done.body.data.status).toBe('COMPLETED');
    const payableAfter = await prisma.sellerPayable.findUniqueOrThrow({
      where: { id: payable.id },
    });
    expect(payableAfter.frozenYer).toBe(0);
    expect(payableAfter.refundedYer).toBe(9500);
    // توريد نقد الرسم مالية فقط
    await http().post(`/admin/return-pickups/${task2.id}/fee-remitted`)
      .set(bearer(operationsToken))
      .send({ reason: 'توريد', reference: `REMIT-${RUN}` }).expect(403);
    const remitted = await http()
      .post(`/admin/return-pickups/${task2.id}/fee-remitted`)
      .set(bearer(admin3Token))
      .send({ reason: 'استلمت نقد الرسم من السائق', reference: `REMIT-${RUN}` })
      .expect(200);
    expect(remitted.body.data.pickupFee.settlementStatus).toBe('cash_remitted');
    const notifications = await prisma.notification.findMany({
      where: { type: { startsWith: 'return_pickup' } },
    });
    expect(notifications.length).toBeGreaterThan(3);
    expect(new Set(notifications.map((n) => n.dedupeKey)).size)
      .toBe(notifications.length);
  });

  it('رسم بائع ومنصة خصم/كلفة بلا نقد عميل، وفحص ناقص لا يعيد مخزوناً', async () => {
    const sellerCase = await deliveredOrder(1);
    const stockBefore = await stock();
    const retSeller = await approvedReturn(
      sellerCase.order.id, sellerCase.item.id, 1, 'damaged',
    );
    const taskSeller = await assignPickup(retSeller.id);
    expect(taskSeller.pickupFee).toMatchObject({
      amountYer: 1000, bearer: 'seller', settlementMethod: 'seller_payable',
    });
    await driverToArrived(taskSeller.id);
    await uploadEvidence(
      `/driver/return-pickups/${taskSeller.id}/evidence/upload-intent`, driverToken,
    );
    await http().post(`/driver/return-pickups/${taskSeller.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(retSeller.items[0].id, 1, await customerCode(retSeller.id),
        { feeCollectedYer: 1000 })).expect(409);
    const collectedSeller = await http()
      .post(`/driver/return-pickups/${taskSeller.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(retSeller.items[0].id, 1, await customerCode(retSeller.id)))
      .expect(200);
    expect(collectedSeller.body.data.pickupFee.settlementStatus)
      .toBe('charged_to_seller');
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: retSeller.id, entryType: 'return_pickup_fee_seller_charge' },
    })).toBe(1);
    await http().post(`/driver/return-pickups/${taskSeller.id}/handover`)
      .set(bearer(driverToken)).send({ handoverType: 'warehouse' }).expect(200);
    const inspected = await http().post(`/admin/returns/${retSeller.id}/inspect`)
      .set(bearer(supportToken))
      .send({
        reason: 'العلبة فارغة عند الفحص',
        items: [{
          returnItemId: retSeller.items[0].id, outcome: 'missing',
          quantity: 1, note: 'لا منتج داخل التغليف',
        }],
      }).expect(200);
    expect(inspected.body.data.items[0]).toMatchObject({
      inspectionStatus: 'missing', missingQuantity: 1,
      restockedQuantity: 0, receivedQuantity: 0,
    });
    expect(await stock()).toBe(stockBefore);

    // منصة: ضبط سياسة الافتراضي قبل إنشاء الطلب (لقطة الطلب)
    await http().patch('/admin/delivery-fee-return-policy')
      .set(bearer(adminToken))
      .send({
        customerFaultBearer: 'customer', sellerFaultBearer: 'seller',
        platformFaultBearer: 'platform', defaultBearer: 'platform',
        reason: 'اختبار تحمّل منصة للسبب العام',
      }).expect(200);
    const platformCase = await deliveredOrder(1);
    const retPlatform = await approvedReturn(
      platformCase.order.id, platformCase.item.id, 1, 'other',
    );
    const taskPlatform = await assignPickup(retPlatform.id);
    expect(taskPlatform.pickupFee).toMatchObject({
      bearer: 'platform', settlementMethod: 'platform_cost',
    });
    await driverToArrived(taskPlatform.id);
    await uploadEvidence(
      `/driver/return-pickups/${taskPlatform.id}/evidence/upload-intent`, driverToken,
    );
    const collectedPlatform = await http()
      .post(`/driver/return-pickups/${taskPlatform.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(
        retPlatform.items[0].id, 1, await customerCode(retPlatform.id),
      )).expect(200);
    expect(collectedPlatform.body.data.pickupFee.settlementStatus)
      .toBe('platform_cost');
    expect(await prisma.financialLedgerEntry.count({
      where: {
        returnId: retPlatform.id,
        entryType: 'return_pickup_fee_platform_cost', amountYer: -1000,
      },
    })).toBe(1);
  });

  it('خصم رسم من الاسترداد مع عكس خصم كوبون تناسبياً بلا نقد ولا تكرار', async () => {
    const { order, item } = await deliveredOrder(2, { couponCode: 'FIRST10' });
    expect(order.discountYer).toBe(1900);
    const ret = await approvedReturn(order.id, item.id, 1, 'changed_mind');
    const task = await assignPickup(ret.id, {
      feeSettlementMethod: 'deduct_from_refund',
    });
    expect(task.pickupFee).toMatchObject({
      settlementMethod: 'deduct_from_refund',
      settlementStatus: 'deduction_pending',
    });
    await driverToArrived(task.id);
    await uploadEvidence(
      `/driver/return-pickups/${task.id}/evidence/upload-intent`, driverToken,
    );
    await http().post(`/driver/return-pickups/${task.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(ret.items[0].id, 1, await customerCode(ret.id),
        { feeCollectedYer: 1000 })).expect(409);
    await http().post(`/driver/return-pickups/${task.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(ret.items[0].id, 1, await customerCode(ret.id)))
      .expect(200);
    await http().post(`/driver/return-pickups/${task.id}/handover`)
      .set(bearer(driverToken)).send({ handoverType: 'inspection_center' })
      .expect(200);
    await http().post(`/admin/returns/${ret.id}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص صالح',
        items: [{ returnItemId: ret.items[0].id, outcome: 'restockable', quantity: 1 }],
      }).expect(200);
    // صافي عنصر واحد بعد خصم 10% = 8550؛ خصم رسم 1000 => 7550
    const refund = await http().post(`/admin/returns/${ret.id}/refunds`)
      .set(bearer(adminToken))
      .send({ amountYer: 8550, reason: 'رد صافي العنصر بعد الخصم' }).expect(201);
    expect(refund.body.data).toMatchObject({
      amountYer: 7550, pickupFeeDeductedYer: 1000, grossAmountYer: 8550,
    });
    const approved = await http()
      .post(`/admin/refunds/${refund.body.data.id}/approve`)
      .set(bearer(admin2Token)).send({ reason: 'راجعت الخصم والرسم' }).expect(200);
    expect(approved.body.data).toMatchObject({
      grossReversedYer: 9500, couponDiscountReversedYer: 950,
    });
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: ret.id, entryType: 'return_pickup_fee_refund_deduction' },
    })).toBe(1);
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: ret.id, entryType: 'return_pickup_fee_cash_collected' },
    })).toBe(0);
    const retAfter = await prisma.returnRequest.findUniqueOrThrow({
      where: { id: ret.id },
    });
    expect(retAfter.pickupFeeSettlementStatus).toBe('deducted_from_refund');
    expect(retAfter.pickupFeeRemainingYer).toBe(0);
  });

  it('قفل رمز بعد 5 محاولات وإعادة توليد تبطل القديم وتجاوز إدارة مضبوط بصلاحية دعم', async () => {
    const { order, item } = await deliveredOrder(1);
    const ret = await approvedReturn(order.id, item.id, 1);
    const task = await assignPickup(ret.id);
    await driverToArrived(task.id);
    await uploadEvidence(
      `/driver/return-pickups/${task.id}/evidence/upload-intent`, driverToken,
    );
    const oldCode = await customerCode(ret.id);
    const wrong = oldCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      await http().post(`/driver/return-pickups/${task.id}/collect`)
        .set(bearer(driverToken))
        .send(collectBody(ret.items[0].id, 1, wrong, { feeCollectedYer: 1000 }))
        .expect(400);
    }
    await http().post(`/driver/return-pickups/${task.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(ret.items[0].id, 1, oldCode, { feeCollectedYer: 1000 }))
      .expect(409);
    const regenerated = await http()
      .post(`/customer/return-pickups/${task.id}/regenerate-code`)
      .set(bearer(customerToken)).send({}).expect(200);
    const newCode = regenerated.body.data.pickupCode as string;
    expect(newCode).toMatch(/^\d{6}$/);
    if (newCode !== oldCode) {
      await http().post(`/driver/return-pickups/${task.id}/collect`)
        .set(bearer(driverToken))
        .send(collectBody(ret.items[0].id, 1, oldCode, { feeCollectedYer: 1000 }))
        .expect(400);
    }
    // عمليات لا تتجاوز الرمز؛ دعم يتجاوز بسبب مدقّق
    await http().post(`/admin/return-pickups/${task.id}/override-collect`)
      .set(bearer(operationsToken))
      .send({
        reason: 'تجاوز عمليات', feeCollectedYer: 1000,
        items: [{
          returnItemId: ret.items[0].id, quantityCollected: 1,
          externalCondition: 'opened', note: 'فتح أمام السائق',
        }],
      }).expect(403);
    const overridden = await http()
      .post(`/admin/return-pickups/${task.id}/override-collect`)
      .set(bearer(supportToken))
      .send({
        reason: 'العميل سلّم فعلياً وتعذر إدخال الرمز',
        feeCollectedYer: 1000,
        items: [{
          returnItemId: ret.items[0].id, quantityCollected: 1,
          externalCondition: 'opened', note: 'فتح أمام السائق',
        }],
      }).expect(200);
    expect(overridden.body.data).toMatchObject({
      status: 'collected', collectionMethod: 'admin_override',
    });
    expect(JSON.stringify(overridden.body)).not.toContain('"pickupCode"');
  });

  it('إلغاء تعيين يفك التجميد وإعادة تعيين تحفظه ورسم صفر بلا حركة مالية', async () => {
    const { order, item } = await deliveredOrder(1);
    const ret = await approvedReturn(order.id, item.id, 1);
    const task = await assignPickup(ret.id);
    const reassigned = await http()
      .post(`/admin/returns/${ret.id}/reassign-pickup`)
      .set(bearer(adminToken))
      .send({
        driverUserId: 'user-demo-driver-2', ...window(),
        reason: 'السائق الأول غير متاح',
      }).expect(201);
    expect(reassigned.body.data.driverUserId).toBe('user-demo-driver-2');
    expect((await prisma.returnPickupTask.findUniqueOrThrow({
      where: { id: task.id },
    })).status).toBe('cancelled');
    expect((await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    })).frozenYer).toBe(9500);
    await http()
      .post(`/admin/return-pickups/${reassigned.body.data.id}/cancel-assignment`)
      .set(bearer(adminToken)).send({ reason: 'تأجيل الاستلام بقرار إدارة' })
      .expect(200);
    expect((await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    })).frozenYer).toBe(0);
    const retAfter = await http().get(`/customer/returns/${ret.id}`)
      .set(bearer(customerToken)).expect(200);
    expect(retAfter.body.data.status).toBe('APPROVED');

    // رسم صفر بلقطة الطلب: لا حركة مالية وهمية
    const rules = await http()
      .get('/admin/delivery-fee-rules?governorate=sanaa-city')
      .set(bearer(adminToken)).expect(200);
    const cityRule = rules.body.data.find(
      (r: { scope: string }) => r.scope === 'governorate',
    );
    await http().patch(`/admin/delivery-fee-rules/${cityRule.id}`)
      .set(bearer(adminToken))
      .send({ freeThresholdYer: 1, reason: 'اختبار توصيل مجاني بالحد' })
      .expect(200);
    const zero = await deliveredOrder(1);
    expect(zero.order.deliveryFeeYer).toBe(0);
    const retZero = await approvedReturn(zero.order.id, zero.item.id, 1);
    const taskZero = await assignPickup(retZero.id);
    expect(taskZero.pickupFee).toMatchObject({
      amountYer: 0, settlementStatus: 'no_fee',
    });
    await driverToArrived(taskZero.id);
    await uploadEvidence(
      `/driver/return-pickups/${taskZero.id}/evidence/upload-intent`, driverToken,
    );
    await http().post(`/driver/return-pickups/${taskZero.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(retZero.items[0].id, 1, await customerCode(retZero.id)))
      .expect(200);
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: retZero.id, entryType: { startsWith: 'return_pickup_fee' } },
    })).toBe(0);
  });

  it('صلاحيات فرعية: عمليات تعيّن وتقرأ، تقارير ومالية لا تعيّنان، ودليل موقّع فقط', async () => {
    const { order, item } = await deliveredOrder(1);
    const ret = await approvedReturn(order.id, item.id, 1);
    await http().post(`/admin/returns/${ret.id}/assign-pickup`)
      .set(bearer(readonlyToken))
      .send({ driverUserId: 'user-demo-driver', ...window() }).expect(403);
    await http().post(`/admin/returns/${ret.id}/assign-pickup`)
      .set(bearer(admin3Token))
      .send({ driverUserId: 'user-demo-driver', ...window() }).expect(403);
    const task = await assignPickup(ret.id, {}, operationsToken);
    await http().get('/admin/return-pickups').set(bearer(supportToken)).expect(200);
    await http().get('/admin/return-pickups').set(bearer(readonlyToken)).expect(403);
    await driverToArrived(task.id);
    const evidence = await uploadEvidence(
      `/driver/return-pickups/${task.id}/evidence/upload-intent`, driverToken,
    );
    const detail = await http().get(`/driver/return-pickups/${task.id}`)
      .set(bearer(driverToken)).expect(200);
    expect(detail.body.data.evidence).toHaveLength(1);
    const url = detail.body.data.evidence[0].url as string;
    expect(url).toContain('/after-sales-evidence/');
    expect(url).not.toContain('storageKey');
    expect(detail.body.data.evidence[0].storageKey).toBeUndefined();
    const content = await http().get(url).expect(200);
    expect(content.headers['content-type']).toContain('image/png');
    expect(content.headers['cache-control']).toContain('no-store');
    await http().get(url.replace(/token=.+/, 'token=invalid.token')).expect(403);
    expect(evidence.uploaded.status).toBe('uploaded');
  });

  it('تزامن استلام وفحص: فائز واحد ورسم ومخزون مرة واحدة', async () => {
    const { order, item } = await deliveredOrder(1);
    const stockBefore = await stock();
    const ret = await approvedReturn(order.id, item.id, 1);
    const task = await assignPickup(ret.id);
    await driverToArrived(task.id);
    await uploadEvidence(
      `/driver/return-pickups/${task.id}/evidence/upload-intent`, driverToken,
    );
    const code = await customerCode(ret.id);
    const collects = await Promise.all([
      http().post(`/driver/return-pickups/${task.id}/collect`)
        .set(bearer(driverToken))
        .send(collectBody(ret.items[0].id, 1, code, { feeCollectedYer: 1000 })),
      http().post(`/driver/return-pickups/${task.id}/collect`)
        .set(bearer(driverToken))
        .send(collectBody(ret.items[0].id, 1, code, { feeCollectedYer: 1000 })),
    ]);
    expect(collects.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: ret.id, entryType: 'return_pickup_fee_cash_collected' },
    })).toBe(1);
    await http().post(`/driver/return-pickups/${task.id}/handover`)
      .set(bearer(driverToken)).send({ handoverType: 'seller' }).expect(200);
    const inspections = await Promise.all([
      http().post(`/admin/returns/${ret.id}/inspect`).set(bearer(adminToken))
        .send({
          reason: 'فحص أول',
          items: [{ returnItemId: ret.items[0].id, outcome: 'restockable', quantity: 1 }],
        }),
      http().post(`/admin/returns/${ret.id}/inspect`).set(bearer(admin2Token))
        .send({
          reason: 'فحص ثانٍ',
          items: [{ returnItemId: ret.items[0].id, outcome: 'restockable', quantity: 1 }],
        }),
    ]);
    expect(inspections.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await stock()).toBe(stockBefore + 1);
    expect(await prisma.stockMovement.count({
      where: { type: 'return_restock', referenceId: ret.items[0].id },
    })).toBe(1);
  });

  it('حقن فشل بعد دفتر رسم الاستلام يرجع بالكل ثم إعادة محاولة ناجحة بلا تكرار', async () => {
    const { order, item } = await deliveredOrder(1);
    const ret = await approvedReturn(order.id, item.id, 1);
    const task = await assignPickup(ret.id);
    await driverToArrived(task.id);
    await uploadEvidence(
      `/driver/return-pickups/${task.id}/evidence/upload-intent`, driverToken,
    );
    const code = await customerCode(ret.id);
    pickup.testHooks = {
      afterPickupFeeLedgerWritten: () => {
        throw new Error('injected failure after pickup fee ledger');
      },
    };
    await http().post(`/driver/return-pickups/${task.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(ret.items[0].id, 1, code, { feeCollectedYer: 1000 }))
      .expect(500);
    pickup.testHooks = undefined;
    const taskAfter = await prisma.returnPickupTask.findUniqueOrThrow({
      where: { id: task.id },
    });
    expect(taskAfter.status).toBe('arrived');
    expect(taskAfter.codeVerifiedAt).toBeNull();
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: ret.id, entryType: 'return_pickup_fee_cash_collected' },
    })).toBe(0);
    const retAfter = await prisma.returnRequest.findUniqueOrThrow({
      where: { id: ret.id },
    });
    expect(retAfter.status).toBe('PICKUP_PENDING');
    expect(retAfter.pickupFeeSettlementStatus).toBe('pending');
    await http().post(`/driver/return-pickups/${task.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(ret.items[0].id, 1, code, { feeCollectedYer: 1000 }))
      .expect(200);
    expect(await prisma.financialLedgerEntry.count({
      where: { returnId: ret.id, entryType: 'return_pickup_fee_cash_collected' },
    })).toBe(1);
  });

  it('فحص إضافي ثم نهائي، وإكمال بلا استرداد يفك التجميد', async () => {
    const { order, item } = await deliveredOrder(2);
    const ret = await approvedReturn(order.id, item.id, 2, 'damaged');
    const task = await assignPickup(ret.id);
    await driverToArrived(task.id);
    await uploadEvidence(
      `/driver/return-pickups/${task.id}/evidence/upload-intent`, driverToken,
    );
    await http().post(`/driver/return-pickups/${task.id}/collect`)
      .set(bearer(driverToken))
      .send(collectBody(ret.items[0].id, 2, await customerCode(ret.id)))
      .expect(200);
    await http().post(`/driver/return-pickups/${task.id}/handover`)
      .set(bearer(driverToken)).send({ handoverType: 'inspection_center' })
      .expect(200);
    const further = await http().post(`/admin/returns/${ret.id}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص أولي جزئي',
        items: [
          { returnItemId: ret.items[0].id, outcome: 'damaged', quantity: 1, note: 'تالف' },
          { returnItemId: ret.items[0].id, outcome: 'needs_further_inspection', quantity: 1, note: 'يحتاج فتحاً' },
        ],
      }).expect(200);
    expect(further.body.data.status).toBe('RECEIVED');
    expect(further.body.data.items[0]).toMatchObject({
      damagedQuantity: 1, needsInspectionQuantity: 1,
    });
    const final = await http().post(`/admin/returns/${ret.id}/inspect`)
      .set(bearer(adminToken))
      .send({
        reason: 'فحص نهائي',
        items: [{
          returnItemId: ret.items[0].id, outcome: 'missing',
          quantity: 1, note: 'الثاني ناقص',
        }],
      }).expect(200);
    expect(final.body.data.status).toBe('INSPECTED');
    expect(final.body.data.items[0]).toMatchObject({
      damagedQuantity: 1, missingQuantity: 1, needsInspectionQuantity: 0,
    });
    await http().post(`/admin/returns/${ret.id}/complete`)
      .set(bearer(adminToken))
      .send({ reason: 'إكمال بلا استرداد بعد فحص تالف وناقص' }).expect(200);
    expect((await prisma.sellerPayable.findFirstOrThrow({
      where: { orderId: order.id },
    })).frozenYer).toBe(0);
  });
});
