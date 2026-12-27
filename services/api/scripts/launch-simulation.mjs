#!/usr/bin/env node
/**
 * الدفعة 41 — محاكاة يوم تشغيل كامل ومراجعة جاهزية إطلاق صنعاء
 * ضد API يعمل على قاعدة اختبار معزولة تماماً
 * (اسمها yemen_market_test_* حصراً؛ أي اسم آخر يُرفض فوراً).
 *
 * كل الفاعلين والبيانات تجريبية موسومة من Seed (عميلان وبائع
 * وسائق ومالك)؛ موظفا مالية يُدعوان عبر API ثم يُوسمان
 * is_demo صراحة في قاعدة المحاكاة المعزولة وحدها حتى لا يُحتسبا
 * حقيقيين في أي دليل. حساب التحويل تجريبي موسوم isDemo ولا
 * يُحوَّل إليه مال حقيقي. العمولة 0% افتراض صريح ورسوم التوصيل
 * تجريبية موسومة. لا SMS/FCM/دفع/توصيل حقيقي، وقائمة إطلاق
 * صنعاء تبقى 0/13 ولا يُعلَّم أي بند جاهزاً في هذه المحاكاة.
 *
 * الاستخدام (قاعدة فارغة مُرحَّلة ومزروعة Seed مرتين أولاً):
 *   SIM_API_URL=http://127.0.0.1:3100 \
 *   SIM_DIRECT_URL=postgresql://.../yemen_market_test_sim41 \
 *   node scripts/launch-simulation.mjs [main|verify|checklist]
 *
 * main: يوم كامل (COD بتحصيل جزئي ثم كامل وتسوية نقد سائق،
 * تحويل يدوي بإيصال واعتماد، إلغاء بكوبون وتحريره، إرجاع
 * وفحص واسترداد بفصل أشخاص، تسوية بائع وصرف بمرجع، دعم،
 * مهمة تشغيل، مخاطر، جدولة، تقارير أدوار، قائمة إطلاق).
 * verify: بعد إعادة تشغيل الخدمات — بقاء الطلبات والمال
 * والقائمة 0/13. checklist: طباعة بنود القائمة بأدلتها فقط.
 * أي ثابِت مكسور = رمز خروج 1. يطبع JSON واحداً بالأرقام.
 */
import { Client } from 'pg';
import sharp from 'sharp';

const API = process.env.SIM_API_URL ?? 'http://127.0.0.1:3100';
const DIRECT = process.env.SIM_DIRECT_URL;
const PHASE = process.argv[2] ?? 'main';
if (!DIRECT) throw new Error('SIM_DIRECT_URL is required (isolated test DB)');
const dbName = new URL(DIRECT).pathname.replace(/^\//, '');
if (!/^yemen_market_test(_[a-z0-9_]+)?$/.test(dbName)) {
  throw new Error(`Refusing non-test database: ${dbName}`);
}

const results = { phase: PHASE, db: dbName, day: {}, invariants: {}, checklist: null };
let failures = 0;
function invariant(name, ok, detail) {
  results.invariants[name] = { ok: Boolean(ok), detail };
  if (!ok) failures += 1;
}
function expect(name, cond, detail) {
  invariant(name, cond, detail);
  if (!cond) throw new Error(`Invariant failed: ${name} ${JSON.stringify(detail)?.slice(0, 300)}`);
}

async function req(method, path, { token, body, key, raw, contentType } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(raw ? { 'content-type': contentType ?? 'application/octet-stream' }
        : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { status: res.status, body: json, data: json?.data };
}

async function login(phone) {
  const r = await req('POST', '/auth/otp/request', { body: { phone } });
  if (r.status !== 200 || !r.data?.devOtp) {
    throw new Error(`OTP request failed for demo phone: ${r.status}`);
  }
  const v = await req('POST', '/auth/otp/verify', {
    body: { phone, code: r.data.devOtp },
  });
  if (v.status !== 200) throw new Error(`OTP verify failed: ${v.status}`);
  return v.data.tokens.accessToken;
}

const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
const EARBUDS = { productId: 'prod-wireless-earbuds', variantId: 'var-earbuds-white' };

async function address(token, label) {
  const r = await req('POST', '/customer/addresses', {
    token,
    body: {
      label, recipientName: 'عميل محاكاة تجريبي', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      neighborhood: 'حي محاكاة تجريبي', street: 'شارع محاكاة تجريبي',
    },
  });
  expect(`address_${label}`, r.status === 201, r.status);
  return r.data.id;
}

async function deliverOrder({ admin, seller, driver, customer, order, collect }) {
  for (const status of ['confirmed', 'preparing']) {
    const r = await req('PATCH', `/orders/${order.id}/status`, {
      token: seller, body: { status },
    });
    expect(`seller_${status}_${order.orderNumber}`, r.status === 200, r.status);
  }
  const assigned = await req('POST', `/admin/orders/${order.id}/assign-driver`, {
    token: admin, body: { driverUserId: 'user-demo-driver' },
  });
  expect(`assign_${order.orderNumber}`, assigned.status === 201, assigned.status);
  const shipment = assigned.data;
  const accepted = await req('POST', `/driver/shipments/${shipment.id}/accept`, {
    token: driver, body: {},
  });
  expect(`driver_accept_${order.orderNumber}`, accepted.status === 200, accepted.status);
  for (const status of ['picked_up', 'on_the_way', 'arrived']) {
    const r = await req('POST', `/driver/shipments/${shipment.id}/transition`, {
      token: driver, body: { status },
    });
    expect(`driver_${status}_${order.orderNumber}`, r.status === 200, r.status);
  }
  if (collect) await collect(shipment);
  const tracking = await req('GET', `/orders/${order.id}/tracking`, { token: customer });
  const otp = tracking.data?.shipment?.deliveryOtp;
  expect(`delivery_otp_${order.orderNumber}`, Boolean(otp), tracking.status);
  const delivered = await req('POST', `/driver/shipments/${shipment.id}/deliver`, {
    token: driver, body: { otp },
  });
  expect(`delivered_${order.orderNumber}`, delivered.status === 200, delivered.status);
  return shipment;
}

async function checklist(admin) {
  const r = await req('GET', '/admin/launch-checklist/sanaa', { token: admin });
  expect('checklist_read', r.status === 200, r.status);
  results.checklist = {
    readyCount: r.data.readyCount,
    totalCount: r.data.totalCount,
    launchReady: r.data.launchReady,
    items: r.data.items.map((i) => ({
      key: i.key, status: i.status, evidenceSatisfied: i.evidenceSatisfied,
      realCount: i.realCount, demoCount: i.demoCount, evidenceAr: i.evidenceAr,
    })),
  };
  return r.data;
}

async function main() {
  const pg = new Client({ connectionString: DIRECT });
  await pg.connect();
  const q = async (sql, params) => (await pg.query(sql, params)).rows;
  try {
    const admin = await login('770000004');
    const seller = await login('770000003');
    const driver = await login('770000005');
    const customer = await login('770000001');
    const customer2 = await login('770000002');

    // موظفان تجريبيان لفصل أشخاص المال: دعوة API ثم وسم is_demo
    // في قاعدة المحاكاة المعزولة وحدها.
    const staff = {};
    for (const [name, phone, staffRole] of [
      ['finance', '770000102', 'finance'],
      ['operations', '770000106', 'finance'],
    ]) {
      const invited = await req('POST', '/admin/staff/invite', {
        token: admin,
        body: { phone, staffRole, nameAr: `موظف محاكاة تجريبي ${staffRole}` },
      });
      expect(`invite_${name}`, invited.status === 200, invited.status);
      staff[name] = await login(phone);
      await pg.query(
        `UPDATE users SET is_demo = true, name_ar = $2 WHERE phone = $1`,
        [`+967${phone}`, `موظف محاكاة تجريبي ${staffRole}`],
      );
    }
    const finance = staff.finance;
    const operations = staff.operations;

    const stock = async (variantId) => Number((await q(
      'SELECT stock FROM product_variants WHERE id = $1', [variantId],
    ))[0].stock);
    const riceStart = await stock('var-rice-5kg');
    const earbudsStart = await stock('var-earbuds-white');
    results.day.stockStart = { rice: riceStart, earbuds: earbudsStart };

    // 1) طلب COD: أرز ×2 عبر سلة وإتمام بلا تكرار عند إعادة الإرسال.
    const addr1 = await address(customer, 'منزل محاكاة');
    const cart1 = await req('POST', '/cart/items', {
      token: customer, body: { ...RICE, quantity: 2 },
    });
    expect('cart_cod', cart1.status === 201, cart1.status);
    const checkout1 = await req('POST', '/checkout', {
      token: customer, body: { addressId: addr1 }, key: 'sim41-cod-order',
    });
    expect('checkout_cod_201', checkout1.status === 201, checkout1.status);
    const codOrder = checkout1.data;
    const replay1 = await req('POST', '/checkout', {
      token: customer, body: { addressId: addr1 }, key: 'sim41-cod-order',
    });
    invariant('cod_checkout_replay_same_order',
      replay1.data?.id === codOrder.id, { replay: replay1.status });
    results.day.codOrder = {
      orderNumber: codOrder.orderNumber, subtotalYer: codOrder.subtotalYer,
      deliveryFeeYer: codOrder.deliveryFeeYer, totalYer: codOrder.totalYer,
    };

    // تحصيل جزئي ثم باقٍ، وإعادة تحصيل بالمفتاح نفسه بلا تكرار.
    const partial = Math.floor(codOrder.totalYer / 2);
    const codShipment = await deliverOrder({
      admin, seller, driver, customer, order: codOrder,
      collect: async (shipment) => {
        const first = await req('POST', `/driver/shipments/${shipment.id}/cod-collection`, {
          token: driver,
          body: {
            outcome: 'partial', amountYer: partial,
            reason: 'دفع جزئي محاكاة تجريبي وسيكمل الباقي',
            idempotencyKey: 'sim41-collect-partial',
          },
        });
        expect('cod_collect_partial', first.status === 201, first.status);
        const firstReplay = await req('POST', `/driver/shipments/${shipment.id}/cod-collection`, {
          token: driver,
          body: {
            outcome: 'partial', amountYer: partial,
            reason: 'دفع جزئي محاكاة تجريبي وسيكمل الباقي',
            idempotencyKey: 'sim41-collect-partial',
          },
        });
        invariant('cod_collect_replay_no_duplicate',
          [200, 201, 409].includes(firstReplay.status), firstReplay.status);
        const rest = await req('POST', `/driver/shipments/${shipment.id}/cod-collection`, {
          token: driver,
          body: {
            outcome: 'full', amountYer: codOrder.totalYer - partial,
            idempotencyKey: 'sim41-collect-rest',
          },
        });
        expect('cod_collect_rest', rest.status === 201, rest.status);
      },
    });
    // توريد نقد السائق للإدارة مرة واحدة؛ الثانية تعارض.
    const settleCod = await req('POST', `/admin/shipments/${codShipment.id}/settle`, {
      token: admin,
      body: { amountYer: codOrder.totalYer, note: 'توريد نقد محاكاة تجريبي' },
    });
    expect('cod_cash_settled', settleCod.status === 200, settleCod.status);
    const settleCodAgain = await req('POST', `/admin/shipments/${codShipment.id}/settle`, {
      token: admin, body: { amountYer: codOrder.totalYer, note: 'تكرار' },
    });
    invariant('cod_cash_settle_once_409', settleCodAgain.status === 409,
      settleCodAgain.status);

    // 2) طلب تحويل يدوي: حساب تجريبي موسوم وإيصال واعتماد إدارة.
    const account = await req('POST', '/admin/manual-transfer/accounts', {
      token: admin,
      body: {
        code: 'sim41-demo-bank', providerNameAr: 'بنك محاكاة تجريبي',
        providerNameEn: 'Simulation Demo Bank',
        accountHolderName: 'حساب محاكاة — لا تحوّل إليه',
        accountNumberDisplay: 'DEMO-SIM41-001',
        instructionsAr: 'حساب محاكاة تجريبي موسوم، لا تحوّل إليه مالاً حقيقياً',
        instructionsEn: 'Labeled simulation demo account; do not send real money',
        isDemo: true, isActive: true, sortOrder: 1,
      },
    });
    expect('demo_transfer_account', account.status === 201, account.status);
    const manualOrderRes = await req('POST', '/orders', {
      token: customer,
      body: {
        customerName: 'عميل محاكاة تجريبي', phone: '0771234567',
        governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
        address: 'شارع محاكاة تجريبي',
        items: [{ ...EARBUDS, quantity: 1 }],
        paymentMethod: 'manual_transfer',
        transferAccountId: account.data.id,
      },
    });
    expect('manual_order_201', manualOrderRes.status === 201, manualOrderRes.status);
    const manualOrder = manualOrderRes.data;
    const receiptPng = await sharp({
      create: {
        width: 64, height: 48, channels: 3,
        background: { r: 40, g: 90, b: 140 },
      },
    }).png().toBuffer();
    const intent = await req('POST', `/orders/${manualOrder.id}/payment/receipt/upload-intent`, {
      token: customer,
      body: {
        declaredSizeBytes: receiptPng.length, declaredMimeType: 'image/png',
        declaredAmountYer: manualOrder.totalYer, senderName: 'عميل محاكاة تجريبي',
      },
    });
    expect('receipt_intent', intent.status === 201, intent.status);
    const uploaded = await req('PUT', intent.data.uploadUrl, {
      raw: receiptPng, contentType: 'image/png',
    });
    expect('receipt_uploaded', uploaded.status === 200, uploaded.status);
    const payment = await req('GET', `/orders/${manualOrder.id}/payment`, { token: customer });
    const paymentId = payment.data.id;
    const review = await req('POST', `/admin/payments/${paymentId}/start-review`, {
      token: admin, body: {},
    });
    expect('payment_review_started', review.status === 200, review.status);
    const approved = await req('POST', `/admin/payments/${paymentId}/approve`, {
      token: admin, body: {},
    });
    expect('payment_approved', approved.status === 200, approved.status);
    await deliverOrder({
      admin, seller, driver, customer, order: manualOrder, collect: null,
    });
    results.day.manualOrder = {
      orderNumber: manualOrder.orderNumber, totalYer: manualOrder.totalYer,
      paymentStatus: approved.data.status,
    };

    // 3) طلب ملغى بكوبون أول طلب: مخزون يعود واستخدام يتحرر.
    const addr2 = await address(customer2, 'منزل محاكاة ثانٍ');
    await req('POST', '/cart/items', { token: customer2, body: { ...RICE, quantity: 2 } });
    const cancelCheckout = await req('POST', '/checkout', {
      token: customer2, key: 'sim41-cancel-order',
      body: { addressId: addr2, couponCode: 'FIRST10' },
    });
    expect('cancel_order_created', cancelCheckout.status === 201, cancelCheckout.status);
    const cancelledOrder = cancelCheckout.data;
    const cancelled = await req('POST', `/orders/${cancelledOrder.id}/cancel`, {
      token: customer2, body: { reason: 'إلغاء محاكاة تجريبي قبل الشحن' },
    });
    expect('order_cancelled', cancelled.status === 200, cancelled.status);
    results.day.cancelledOrder = {
      orderNumber: cancelledOrder.orderNumber,
      discountYer: cancelledOrder.discountYer ?? cancelledOrder.couponDiscountYer ?? null,
      totalYer: cancelledOrder.totalYer,
    };

    // 4) دعم على طلب COD: عميل وإدارة وبائع مدعو ثم حسم وإغلاق.
    const conversation = await req('POST', '/customer/support/conversations', {
      token: customer,
      body: {
        subject: 'استفسار محاكاة تجريبي عن الطلب',
        message: 'رسالة دعم محاكاة تجريبية عن حالة الطلب',
        orderId: codOrder.id, inviteSellerId: 'seller-alnoor-demo',
      },
    });
    expect('support_created', conversation.status === 201, conversation.status);
    const convId = conversation.data.id;
    const adminReply = await req('POST', `/admin/support/conversations/${convId}/messages`, {
      token: admin, body: { body: 'رد دعم محاكاة تجريبي من الإدارة' },
    });
    expect('support_admin_reply', [200, 201].includes(adminReply.status), adminReply.status);
    const sellerReply = await req('POST', `/seller/support/conversations/${convId}/messages`, {
      token: seller, body: { body: 'رد بائع محاكاة تجريبي بلا بيانات عميل' },
    });
    expect('support_seller_reply', [200, 201].includes(sellerReply.status), sellerReply.status);
    const resolved = await req('POST', `/admin/support/conversations/${convId}/resolve`, {
      token: admin, body: { reason: 'حسم محاكاة تجريبي' },
    });
    expect('support_resolved', resolved.status === 200, resolved.status);
    results.day.support = { conversationId: convId, status: resolved.data.status };

    // 5) إرجاع كيس أرز واحد وفحص صالح واسترداد بفصل أشخاص.
    const codDetail = await req('GET', `/orders/${codOrder.id}`, { token: customer });
    const riceItem = codDetail.data.items[0];
    const returnRes = await req('POST', '/customer/returns', {
      token: customer, key: 'sim41-return-1',
      body: {
        orderId: codOrder.id, reasonCategory: 'damaged',
        description: 'كيس أرز تالف في محاكاة تجريبية',
        items: [{ orderItemId: riceItem.id, quantity: 1 }],
      },
    });
    expect('return_created', returnRes.status === 201, returnRes.status);
    const returnId = returnRes.data.id;
    const returnItemId = returnRes.data.items[0].id;
    const returnApproved = await req('POST', `/seller/returns/${returnId}/approve`, {
      token: seller, body: { reason: 'قبول إرجاع محاكاة تجريبي' },
    });
    expect('return_approved', returnApproved.status === 200, returnApproved.status);
    await req('POST', `/admin/returns/${returnId}/pickup-pending`, {
      token: admin, body: { reason: 'بانتظار استلام محاكاة' },
    });
    const received = await req('POST', `/admin/returns/${returnId}/received`, {
      token: admin, body: { reason: 'استلام مرتجع محاكاة فعلياً' },
    });
    expect('return_received', received.status === 200, received.status);
    const inspected = await req('POST', `/admin/returns/${returnId}/inspect`, {
      token: admin,
      body: {
        reason: 'فحص محاكاة تجريبي',
        items: [{
          returnItemId, outcome: 'restockable', receivedQuantity: 1,
          note: 'سليم قابل للبيع في المحاكاة',
        }],
      },
    });
    expect('return_inspected', inspected.status === 200, inspected.status);
    const refund = await req('POST', `/admin/returns/${returnId}/refunds`, {
      token: admin, body: { amountYer: 9500, reason: 'رد قيمة كيس محاكاة' },
    });
    expect('refund_created', refund.status === 201, refund.status);
    const refundId = refund.data.id;
    const refundSelfApprove = await req('POST', `/admin/refunds/${refundId}/approve`, {
      token: admin, body: { reason: 'اعتماد ذاتي ممنوع' },
    });
    invariant('refund_separation_creator_cannot_approve',
      refundSelfApprove.status === 409, refundSelfApprove.status);
    const refundApproved = await req('POST', `/admin/refunds/${refundId}/approve`, {
      token: finance, body: { reason: 'مراجعة مالية محاكاة تجريبية' },
    });
    expect('refund_approved_by_finance', refundApproved.status === 200, refundApproved.status);
    const refundExecuted = await req('POST', `/admin/refunds/${refundId}/execute`, {
      token: operations,
      body: {
        reason: 'تنفيذ نقدي محاكاة تجريبي بإقرار',
        executionMethod: 'cash', executionReference: 'SIM41-CASH-REFUND-1',
      },
    });
    expect('refund_executed_by_operations', refundExecuted.status === 200, refundExecuted.status);
    results.day.returnRefund = {
      returnId, refundYer: 9500, status: refundExecuted.data.status,
    };

    // 6) تسوية بائع للمستحقات المتاحة وصرف بمرجع بفصل أشخاص.
    const payables = await req('GET', '/admin/seller-payables?status=AVAILABLE', { token: admin });
    const rows = (payables.data ?? []).filter((p) => p.sellerId === 'seller-alnoor-demo');
    expect('payables_available', rows.length >= 1, rows.length);
    const settlementRes = await req('POST', '/admin/seller-settlements', {
      token: admin, key: 'sim41-settlement',
      body: {
        sellerId: 'seller-alnoor-demo',
        items: rows.map((p) => ({ payableId: p.id })),
      },
    });
    expect('settlement_created', settlementRes.status === 201, settlementRes.status);
    const settlement = settlementRes.data;
    const submitted = await req('POST', `/admin/seller-settlements/${settlement.id}/submit`, {
      token: admin, body: {},
    });
    expect('settlement_submitted', submitted.status === 200, submitted.status);
    const settlementApproved = await req('POST', `/admin/seller-settlements/${settlement.id}/approve`, {
      token: finance, body: { note: 'مراجعة مالية محاكاة تجريبية' },
    });
    expect('settlement_approved', settlementApproved.status === 200, settlementApproved.status);
    await req('POST', `/admin/seller-settlements/${settlement.id}/process`, {
      token: admin, body: {},
    });
    const paid = await req('POST', `/admin/seller-settlements/${settlement.id}/pay`, {
      token: operations, key: 'sim41-settlement-pay',
      body: {
        payoutReference: 'SIM41-PAYOUT-1', reason: 'صرف تسوية محاكاة تجريبي بمرجع',
        amountYer: settlement.netYer, currency: 'YER',
      },
    });
    expect('settlement_paid', paid.status === 200, paid.status);
    const paidReplay = await req('POST', `/admin/seller-settlements/${settlement.id}/pay`, {
      token: operations, key: 'sim41-settlement-pay',
      body: {
        payoutReference: 'SIM41-PAYOUT-1', reason: 'صرف تسوية محاكاة تجريبي بمرجع',
        amountYer: settlement.netYer, currency: 'YER',
      },
    });
    invariant('settlement_pay_replay_no_duplicate',
      paidReplay.status === 200 && paidReplay.data.status === 'PAID', paidReplay.status);
    results.day.settlement = {
      id: settlement.id, grossYer: settlement.grossYer,
      commissionYer: settlement.commissionYer, netYer: settlement.netYer,
      payables: rows.length, status: paid.data.status,
    };

    // 7) مهمة تشغيل مرتبطة بالطلب وإسناد وإنجاز.
    const assignees = await req('GET', '/admin/tasks/assignees', { token: admin });
    const ownerStaff = (assignees.data.staff ?? []).find((s) => s.isDemo)
      ?? assignees.data.staff?.[0];
    const taskRes = await req('POST', '/admin/tasks', {
      token: admin,
      body: {
        title: 'متابعة محاكاة تجريبية لطلب COD', category: 'operations',
        priority: 'high', entityType: 'order', entityId: codOrder.id,
        assignedToUserId: ownerStaff?.id, idempotencyKey: 'sim41-task-1',
      },
    });
    expect('task_created', taskRes.status === 201, taskRes.status);
    const task = taskRes.data;
    const taskReplay = await req('POST', '/admin/tasks', {
      token: admin,
      body: {
        title: 'متابعة محاكاة تجريبية لطلب COD', category: 'operations',
        priority: 'high', entityType: 'order', entityId: codOrder.id,
        assignedToUserId: ownerStaff?.id, idempotencyKey: 'sim41-task-1',
      },
    });
    invariant('task_create_replay_same', taskReplay.data?.id === task.id, taskReplay.status);
    let taskVersion = task.version;
    for (const status of ['in_progress', 'done']) {
      const r = await req('POST', `/admin/tasks/${task.id}/status`, {
        token: admin, body: { status, expectedVersion: taskVersion },
      });
      expect(`task_${status}`, r.status === 200, r.status);
      taskVersion = r.data.version;
    }
    results.day.task = { id: task.id, isDemo: task.isDemo, status: 'done' };

    // 8) مخاطر وجدولة: تقييم بنطاق تجريبي وتشغيل أعمال آمنة.
    const risk = await req('POST', '/admin/risk/evaluate', {
      token: admin, body: { scope: 'demo' },
    });
    expect('risk_evaluated', [200, 201].includes(risk.status), risk.status);
    const riskSummary = await req('GET', '/admin/risk/summary', { token: admin });
    expect('risk_summary', riskSummary.status === 200, riskSummary.status);
    results.day.risk = risk.data;
    for (const job of ['ops_alerts_evaluate', 'daily_operations_report', 'outbox_process']) {
      const run = await req('POST', `/admin/scheduler/jobs/${job}/run`, {
        token: admin, body: { reason: `تشغيل محاكاة تجريبي ${job}` },
      });
      expect(`scheduler_${job}`, run.status === 200 && run.data.status === 'succeeded',
        { status: run.status, runStatus: run.data?.status });
      results.day[`scheduler_${job}`] = run.data.result ?? null;
    }

    // 9) تقارير بائع وسائق وإدارة.
    const reports = [
      ['seller', '/seller/reports', seller],
      ['driver', '/driver/reports', driver],
      ['admin_sellers', '/admin/reports/sellers', admin],
      ['admin_drivers', '/admin/reports/drivers', admin],
      ['admin_operations', '/admin/reports/operations', admin],
      ['admin_financial', '/admin/reports/financial', admin],
      ['admin_cod', '/admin/reports/cod', admin],
      ['admin_manual_transfer', '/admin/reports/manual-transfer', admin],
      ['admin_settlements', '/admin/reports/seller-settlements', admin],
      ['admin_after_sales', '/admin/reports/after-sales', admin],
    ];
    results.day.reports = {};
    for (const [name, path, token] of reports) {
      const r = await req('GET', path, { token });
      expect(`report_${name}`, r.status === 200, r.status);
      results.day.reports[name] = '200';
    }
    const ops = await req('GET', '/admin/reports/operations', { token: admin });
    invariant('operations_reconciliation_match',
      ops.data?.reconciliation?.allMatch === true, ops.data?.reconciliation);

    // 10) قائمة إطلاق: 0/13 ومحاولات تعليم جاهز بلا دليل تُرفض.
    const list = await checklist(admin);
    invariant('checklist_zero_of_13',
      list.readyCount === 0 && list.totalCount === 13 && list.launchReady === false,
      { ready: list.readyCount, total: list.totalCount });
    for (const key of ['delivery_fees', 'sellers', 'drivers', 'products',
      'transfer_accounts', 'sanaa_districts', 'return_policy']) {
      const r = await req('PATCH', `/admin/launch-checklist/sanaa/${key}`, {
        token: admin, body: { status: 'ready', note: 'محاولة محاكاة بلا دليل حقيقي' },
      });
      invariant(`checklist_${key}_refused_409`, r.status === 409, r.status);
    }
    const hostingNoNote = await req('PATCH', '/admin/launch-checklist/sanaa/hosting', {
      token: admin, body: { status: 'ready' },
    });
    invariant('checklist_external_needs_note_400', hostingNoNote.status === 400,
      hostingNoNote.status);

    // ثوابت قاعدة مباشرة: مال ومخزون وعدم تكرار وفصل تجريبي.
    const orders = (await q(
      `SELECT count(*)::int AS n, count(DISTINCT order_number)::int AS distinct_n,
              coalesce(sum(total_yer),0)::int AS total_yer FROM orders`,
    ))[0];
    invariant('db_orders_3_unique_numbers',
      orders.n === 3 && orders.distinct_n === 3, orders);
    const collections = (await q(
      `SELECT count(*)::int AS n, coalesce(sum(amount_yer),0)::int AS sum_yer
       FROM cod_collections`,
    ))[0];
    invariant('db_cod_collections_match_order_total',
      collections.n === 2 && collections.sum_yer === codOrder.totalYer, collections);
    const codSettlements = (await q(
      `SELECT count(*)::int AS n, coalesce(sum(amount_yer),0)::int AS sum_yer
       FROM cod_settlements`,
    ))[0];
    invariant('db_cod_settlement_once_full',
      codSettlements.n === 1 && codSettlements.sum_yer === codOrder.totalYer,
      codSettlements);
    const riceEnd = await stock('var-rice-5kg');
    const earbudsEnd = await stock('var-earbuds-white');
    // أرز: ‎-2 طلب COD، إلغاء ‎+2 بعد حجز ‎-2، إرجاع صالح ‎+1.
    invariant('db_rice_stock_exact', riceEnd === riceStart - 1,
      { riceStart, riceEnd });
    invariant('db_earbuds_stock_exact', earbudsEnd === earbudsStart - 1,
      { earbudsStart, earbudsEnd });
    const negative = (await q(
      'SELECT count(*)::int AS n FROM product_variants WHERE stock < 0',
    ))[0];
    invariant('db_no_negative_stock', negative.n === 0, negative);
    const commission = (await q(
      `SELECT percent_bps, fixed_yer FROM commission_rules
       WHERE seller_id IS NULL AND is_active
         AND effective_from <= now()
         AND (effective_until IS NULL OR effective_until > now())
       ORDER BY seq DESC LIMIT 1`,
    ))[0];
    invariant('db_commission_zero_assumption',
      commission?.percent_bps === 0 && commission?.fixed_yer === 0, commission);
    const payablesDb = (await q(
      `SELECT count(*)::int AS n, coalesce(sum(commission_yer),0)::int AS commission_yer,
              coalesce(sum(net_yer),0)::int AS net_yer,
              coalesce(sum(refunded_yer),0)::int AS refunded_yer
       FROM seller_payables`,
    ))[0];
    invariant('db_payables_commission_zero', payablesDb.commission_yer === 0, payablesDb);
    const settlementDb = (await q(
      `SELECT count(*)::int AS n FROM seller_settlements WHERE status = 'PAID'`,
    ))[0];
    invariant('db_one_paid_settlement', settlementDb.n === 1, settlementDb);
    const refundsDb = (await q(
      `SELECT count(*)::int AS n, coalesce(sum(amount_yer),0)::int AS sum_yer
       FROM refunds WHERE status = 'EXECUTED'`,
    ))[0];
    invariant('db_one_executed_refund_9500',
      refundsDb.n === 1 && refundsDb.sum_yer === 9500, refundsDb);
    const ledger = (await q(
      'SELECT count(*)::int AS n FROM financial_ledger_entries',
    ))[0];
    invariant('db_ledger_entries_present', ledger.n > 0, ledger);
    const notifDup = (await q(
      `SELECT count(*)::int AS dup_groups FROM (
         SELECT dedupe_key FROM notifications WHERE dedupe_key IS NOT NULL
         GROUP BY dedupe_key HAVING count(*) > 1) d`,
    ))[0];
    invariant('db_no_duplicate_notifications', notifDup.dup_groups === 0, notifDup);
    const realActors = (await q(
      `SELECT
         (SELECT count(*)::int FROM users WHERE role='driver' AND NOT is_demo
            AND account_status='active') AS real_drivers,
         (SELECT count(*)::int FROM sellers WHERE status='active' AND NOT is_demo
            AND governorate_code IN ('sanaa-city','sanaa')) AS real_sellers,
         (SELECT count(*)::int FROM manual_transfer_accounts
            WHERE is_active AND NOT is_demo) AS real_transfer_accounts`,
    ))[0];
    invariant('db_no_real_launch_actors',
      realActors.real_drivers === 0 && realActors.real_sellers === 0
        && realActors.real_transfer_accounts === 0, realActors);
    results.day.db = {
      orders, collections, codSettlements, payablesDb, ledger,
      stockEnd: { rice: riceEnd, earbuds: earbudsEnd },
    };
  } finally {
    await pg.end();
  }
}

async function verify() {
  const pg = new Client({ connectionString: DIRECT });
  await pg.connect();
  try {
    const admin = await login('770000004');
    const health = await req('GET', '/health/ready');
    invariant('verify_health_ready', health.status === 200, health.status);
    const orders = (await pg.query(
      `SELECT count(*)::int AS n, coalesce(sum(total_yer),0)::int AS total_yer
       FROM orders`,
    )).rows[0];
    invariant('verify_orders_persist', orders.n === 3, orders);
    const paid = (await pg.query(
      `SELECT count(*)::int AS n FROM seller_settlements WHERE status='PAID'`,
    )).rows[0];
    invariant('verify_settlement_persist', paid.n === 1, paid);
    const list = await checklist(admin);
    invariant('verify_checklist_still_0_of_13',
      list.readyCount === 0 && list.totalCount === 13,
      { ready: list.readyCount, total: list.totalCount });
    results.day = { orders, paidSettlements: paid.n };
  } finally {
    await pg.end();
  }
}

async function checklistOnly() {
  const admin = await login('770000004');
  const list = await checklist(admin);
  invariant('checklist_zero_of_13',
    list.readyCount === 0 && list.totalCount === 13,
    { ready: list.readyCount, total: list.totalCount });
}

if (PHASE === 'main') await main();
else if (PHASE === 'verify') await verify();
else if (PHASE === 'checklist') await checklistOnly();
else throw new Error(`Unknown phase ${PHASE}`);

console.log(JSON.stringify(results, null, 2));
process.exit(failures === 0 ? 0 : 1);
