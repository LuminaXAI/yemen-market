#!/usr/bin/env node
/**
 * الدفعة 32 — سيناريوهات ضغط وتزامن محلية آمنة ضد API يعمل على
 * قاعدة اختبار معزولة تماماً (اسمها yemen_market_test_* حصراً).
 * كل البيانات تجريبية موسومة من Seed؛ لا يلمس قاعدة تطوير/إنتاج.
 *
 * الاستخدام:
 *   LOAD_API_URL=http://127.0.0.1:3100 \
 *   LOAD_DIRECT_URL=postgresql://.../yemen_market_test_load32 \
 *   node scripts/load-concurrency.mjs [main|reports|verify]
 *
 * يطبع JSON واحداً بالمقاييس (متوسط/P50/P95/P99/أقصى/إنتاجية/حالات)
 * ونتائج ثوابت القاعدة. أي ثابِت مكسور = رمز خروج 1.
 */
import { Client } from 'pg';

const API = process.env.LOAD_API_URL ?? 'http://127.0.0.1:3100';
const DIRECT = process.env.LOAD_DIRECT_URL;
const PHASE = process.argv[2] ?? 'main';
if (!DIRECT) throw new Error('LOAD_DIRECT_URL is required (isolated test DB)');
const dbName = new URL(DIRECT).pathname.replace(/^\//, '');
if (!/^yemen_market_test(_[a-z0-9_]+)?$/.test(dbName)) {
  throw new Error(`Refusing non-test database: ${dbName}`);
}

const results = { phase: PHASE, db: dbName, scenarios: {}, invariants: {} };
let failures = 0;
function invariant(name, ok, detail) {
  results.invariants[name] = { ok: Boolean(ok), detail };
  if (!ok) failures += 1;
}
function stats(name, samples, statuses, wallMs) {
  const sorted = [...samples].sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
  const counts = {};
  for (const s of statuses) counts[s] = (counts[s] ?? 0) + 1;
  results.scenarios[name] = {
    n: samples.length,
    wallMs: Math.round(wallMs),
    throughputPerSec: Math.round((samples.length / (wallMs / 1000)) * 10) / 10,
    avgMs: Math.round((samples.reduce((a, b) => a + b, 0) / samples.length) * 10) / 10,
    p50Ms: Math.round(pct(50) * 10) / 10,
    p95Ms: Math.round(pct(95) * 10) / 10,
    p99Ms: Math.round(pct(99) * 10) / 10,
    maxMs: Math.round(sorted[sorted.length - 1] * 10) / 10,
    statuses: counts,
  };
  return results.scenarios[name];
}

async function req(method, path, { token, body, key } = {}) {
  const started = performance.now();
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'idempotency-key': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { status: res.status, body: json, ms: performance.now() - started };
}

async function concurrent(name, tasks) {
  const started = performance.now();
  const out = await Promise.all(tasks.map((t) => t()));
  const wall = performance.now() - started;
  stats(name, out.map((r) => r.ms), out.map((r) => r.status), wall);
  return out;
}

async function login(phone) {
  const r = await req('POST', '/auth/otp/request', { body: { phone } });
  if (r.status !== 200 || !r.body?.data?.devOtp) {
    throw new Error(`OTP request failed for ${phone}: ${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`);
  }
  const v = await req('POST', '/auth/otp/verify', {
    body: { phone, code: r.body.data.devOtp },
  });
  if (v.status !== 200) throw new Error(`OTP verify failed ${phone}: ${v.status}`);
  return v.body.data.tokens.accessToken;
}

const RICE = { productId: 'prod-basmati-rice', variantId: 'var-rice-5kg' };
const OIL = { productId: 'prod-sunflower-oil', variantId: 'var-oil-1-5l' };
const COFFEE = { productId: 'prod-yemeni-coffee', variantId: 'var-coffee-500g' };

async function makeCustomer(i, item, quantity = 1) {
  const phone = `77232${String(i).padStart(4, '0')}`;
  const token = await login(phone);
  const addr = await req('POST', '/customer/addresses', {
    token,
    body: {
      label: 'المنزل', recipientName: 'عميل ضغط تجريبي', phone: '771234567',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      neighborhood: 'حي اختبار', street: 'شارع اختبار',
    },
  });
  if (addr.status !== 201) throw new Error(`address ${i}: ${addr.status}`);
  const cart = await req('POST', '/cart/items', { token, body: { ...item, quantity } });
  if (cart.status !== 201) throw new Error(`cart ${i}: ${cart.status} ${JSON.stringify(cart.body)?.slice(0, 160)}`);
  return { token, addressId: addr.body.data.id, phone };
}

async function main() {
  const pg = new Client({ connectionString: DIRECT });
  await pg.connect();
  try {
    const admin = await login('770000004');
    const seller = await login('770000003');
    const driver = await login('770000005');

    // مخزون تجريبي موسع داخل قاعدة الاختبار المعزولة فقط.
    await pg.query(`UPDATE product_variants SET stock = 10000 WHERE id = 'var-rice-5kg'`);
    await pg.query(`UPDATE product_variants SET stock = 10000 WHERE id = 'var-yemeni-coffee-500g' OR id = 'var-coffee-500g'`);
    await pg.query(`UPDATE product_variants SET stock = 5 WHERE id = 'var-oil-1-5l'`);

    const coupon = await req('POST', '/admin/coupons', {
      token: admin,
      body: {
        code: 'LOAD32LAST', titleAr: 'كوبون ضغط تجريبي', titleEn: 'Load test coupon',
        discountType: 'percent', percentOff: 10, usageLimitTotal: 3,
      },
    });
    invariant('coupon_created', coupon.status === 201, coupon.status);

    // تجهيز عملاء على دفعات متسلسلة صغيرة (OTP) ثم ضغط الإتمام وحده.
    const prep = async (from, count, item) => {
      const out = [];
      for (let i = 0; i < count; i += 1) out.push(await makeCustomer(from + i, item));
      return out;
    };

    // A: 40 إتماماً متزامناً لعملاء مختلفين.
    const groupA = await prep(1, 40, RICE);
    const resA = await concurrent('A_checkout_40_customers', groupA.map((c, i) => () =>
      req('POST', '/checkout', { token: c.token, body: { addressId: c.addressId }, key: `load32-a-${i}` })));
    invariant('A_all_201', resA.every((r) => r.status === 201),
      resA.map((r) => r.status).join(','));
    const ordersA = resA.map((r) => r.body.data);

    // B: آخر 5 قطع زيت، 20 متنافساً.
    const groupB = await prep(101, 20, OIL);
    const resB = await concurrent('B_last_stock_20_for_5', groupB.map((c, i) => () =>
      req('POST', '/checkout', { token: c.token, body: { addressId: c.addressId }, key: `load32-b-${i}` })));
    const bOk = resB.filter((r) => r.status === 201).length;
    const bConflict = resB.filter((r) => r.status === 409).length;
    invariant('B_exactly_5_win_15_conflict', bOk === 5 && bConflict === 15, { bOk, bConflict });

    // C: آخر 3 استخدامات كوبون، 16 متنافساً.
    const groupC = await prep(201, 16, COFFEE);
    const resC = await concurrent('C_coupon_last_3_of_16', groupC.map((c, i) => () =>
      req('POST', '/checkout', {
        token: c.token, body: { addressId: c.addressId, couponCode: 'LOAD32LAST' }, key: `load32-c-${i}`,
      })));
    const cOk = resC.filter((r) => r.status === 201).length;
    invariant('C_exactly_3_coupon_wins', cOk === 3, { cOk, statuses: resC.map((r) => r.status) });

    // D: عاصفة إعادة إرسال بمفتاح عدم تكرار واحد (24 متزامناً).
    const [custD] = await prep(301, 1, RICE);
    const resD = await concurrent('D_idempotency_storm_24', Array.from({ length: 24 }, () => () =>
      req('POST', '/checkout', { token: custD.token, body: { addressId: custD.addressId }, key: 'load32-storm-key' })));
    const replay = await req('POST', '/checkout', {
      token: custD.token, body: { addressId: custD.addressId }, key: 'load32-storm-key',
    });
    const orderIdsD = new Set(resD.filter((r) => r.body?.data?.id).map((r) => r.body.data.id));
    if (replay.body?.data?.id) orderIdsD.add(replay.body.data.id);
    invariant('D_single_order_from_storm', orderIdsD.size === 1,
      { distinct: orderIdsD.size, statuses: resD.map((r) => r.status), replay: replay.status });

    // E: تحصيل COD مكرر متزامن على 10 شحنات (محاولتان لكل شحنة).
    const shipments = [];
    for (const order of ordersA.slice(0, 10)) {
      await req('PATCH', `/orders/${order.id}/status`, { token: seller, body: { status: 'confirmed' } });
      await req('PATCH', `/orders/${order.id}/status`, { token: seller, body: { status: 'preparing' } });
      const assigned = await req('POST', `/admin/orders/${order.id}/assign-driver`, {
        token: admin, body: { driverUserId: 'user-demo-driver' },
      });
      const shipment = assigned.body.data;
      await req('POST', `/driver/shipments/${shipment.id}/accept`, { token: driver, body: {} });
      for (const status of ['picked_up', 'on_the_way', 'arrived']) {
        await req('POST', `/driver/shipments/${shipment.id}/transition`, { token: driver, body: { status } });
      }
      shipments.push({ order, shipment });
    }
    const collectTasks = [];
    for (const { order, shipment } of shipments) {
      for (let k = 0; k < 2; k += 1) {
        collectTasks.push(() => req('POST', `/driver/shipments/${shipment.id}/cod-collection`, {
          token: driver, body: { outcome: 'full', amountYer: order.totalYer },
          key: `load32-collect-${shipment.id}-${k}`,
        }));
      }
    }
    const resE = await concurrent('E_cod_collect_duplicate_20', collectTasks);
    const eOk = resE.filter((r) => r.status === 201).length;
    invariant('E_exactly_10_collections', eOk === 10, { eOk, statuses: resE.map((r) => r.status) });

    // تسليم العشرة (رمز العميل من التتبع) لإنشاء مستحقات بائع.
    for (let i = 0; i < shipments.length; i += 1) {
      const { order, shipment } = shipments[i];
      const tracking = await req('GET', `/orders/${order.id}/tracking`, { token: groupA[i].token });
      const otp = tracking.body.data.shipment.deliveryOtp;
      const delivered = await req('POST', `/driver/shipments/${shipment.id}/deliver`, {
        token: driver, body: { otp },
      });
      if (delivered.status !== 200) throw new Error(`deliver ${i}: ${delivered.status}`);
    }

    // F: إنشاء تسوية بائع مكرر متزامن على المستحقات نفسها.
    const payables = await req('GET', '/admin/seller-payables?status=AVAILABLE', { token: admin });
    const rows = (payables.body.data ?? []).filter((p) => p.sellerId === 'seller-alnoor-demo');
    invariant('F_payables_available', rows.length >= 10, rows.length);
    const settlementBody = {
      sellerId: 'seller-alnoor-demo',
      items: rows.slice(0, 10).map((p) => ({ payableId: p.id })),
    };
    const resF = await concurrent('F_settlement_create_race_12', Array.from({ length: 12 }, (_, i) => () =>
      req('POST', '/admin/seller-settlements', {
        token: admin, body: settlementBody, key: `load32-settle-${i}`,
      })));
    const fOk = resF.filter((r) => r.status === 201).length;
    invariant('F_exactly_one_settlement', fOk === 1, { fOk, statuses: resF.map((r) => r.status) });

    // G: إرجاع مكرر متزامن لعنصر واحد من طلب مسلّم (10 محاولات).
    const deliveredOrder = ordersA[0];
    const orderDetail = await req('GET', `/orders/${deliveredOrder.id}`, { token: groupA[0].token });
    const itemId = orderDetail.body.data.items[0].id;
    const resG = await concurrent('G_return_create_race_10', Array.from({ length: 10 }, (_, i) => () =>
      req('POST', '/customer/returns', {
        token: groupA[0].token, key: `load32-return-${i}`,
        body: {
          orderId: deliveredOrder.id, reasonCategory: 'damaged',
          description: 'إرجاع ضغط تجريبي', items: [{ orderItemId: itemId, quantity: 1 }],
        },
      })));
    const gOk = resG.filter((r) => r.status === 201).length;
    invariant('G_exactly_one_return', gOk === 1, { gOk, statuses: resG.map((r) => r.status) });

    // H: كتالوج وبحث متزامن 60.
    const resH = await concurrent('H_catalog_search_60', Array.from({ length: 60 }, (_, i) => () =>
      req('GET', `/catalog/products?search=${encodeURIComponent(i % 2 ? 'أرز' : 'قهوة')}&page=1&pageSize=20`)));
    invariant('H_catalog_all_200', resH.every((r) => r.status === 200),
      resH.map((r) => r.status).join(','));

    // I: تقارير بائع/سائق/إدارة متزامنة 30 لكلٍّ.
    await reportsPhase(admin, seller, driver, 30);

    // ثوابت قاعدة مباشرة.
    const q = async (sql) => (await pg.query(sql)).rows[0];
    const stock = await q(`SELECT min(stock) AS min_stock,
      (SELECT stock FROM product_variants WHERE id='var-oil-1-5l') AS oil_stock
      FROM product_variants`);
    invariant('db_no_negative_stock', Number(stock.min_stock) >= 0 && Number(stock.oil_stock) === 0, stock);
    const couponDb = await q(`SELECT count(*)::int AS redeemed FROM coupon_redemptions
      WHERE coupon_code='LOAD32LAST' AND status='redeemed'`);
    invariant('db_coupon_redeemed_3', couponDb.redeemed === 3, couponDb);
    const orders = await q(`SELECT count(*)::int AS total,
      count(DISTINCT order_number)::int AS distinct_numbers FROM orders`);
    invariant('db_order_numbers_unique', orders.total === orders.distinct_numbers, orders);
    const collections = await q(`SELECT count(*)::int AS n, coalesce(sum(amount_yer),0)::int AS sum_yer
      FROM cod_collections`);
    invariant('db_collections_10', collections.n === 10, collections);
    const ledger = await q(`SELECT count(*)::int AS n FROM financial_ledger_entries`);
    results.invariants.db_ledger_entries = { ok: true, detail: ledger };
    const outbox = await q(`SELECT status, count(*)::int AS n FROM outbox_events GROUP BY status ORDER BY status`);
    results.outbox = outbox;
    const notifDup = await q(`SELECT count(*)::int AS dup_groups FROM (
      SELECT dedupe_key FROM notifications WHERE dedupe_key IS NOT NULL
      GROUP BY dedupe_key HAVING count(*) > 1) d`);
    invariant('db_no_duplicate_notifications', notifDup.dup_groups === 0, notifDup);
    const conns = await q(`SELECT count(*)::int AS connections,
      (SELECT setting::int FROM pg_settings WHERE name='max_connections') AS max_connections
      FROM pg_stat_activity WHERE datname = current_database()`);
    results.dbConnections = conns;
    const size = await q(`SELECT pg_database_size(current_database())::bigint AS bytes`);
    results.dbSizeBytes = Number(size.bytes);
  } finally {
    await pg.end();
  }
}

async function reportsPhase(admin, seller, driver, n) {
  const mk = (path, token) => Array.from({ length: n }, () => () => req('GET', path, { token }));
  const s = await concurrent(`I_seller_report_${n}`, mk('/seller/reports', seller));
  const d = await concurrent(`I_driver_report_${n}`, mk('/driver/reports', driver));
  const a = await concurrent(`I_admin_sellers_report_${n}`, mk('/admin/reports/sellers', admin));
  const o = await concurrent(`I_admin_outbox_${n}`, mk('/admin/notifications/outbox', admin));
  invariant('I_reports_all_200',
    [...s, ...d, ...a, ...o].every((r) => r.status === 200),
    { seller: s.map((r) => r.status), driver: d.map((r) => r.status) });
}

async function verify() {
  const pg = new Client({ connectionString: DIRECT });
  await pg.connect();
  try {
    const admin = await login('770000004');
    const health = await req('GET', '/health/ready');
    invariant('verify_health_ready', health.status === 200, health.status);
    const orders = (await pg.query(
      `SELECT count(*)::int AS total FROM orders`)).rows[0];
    invariant('verify_orders_persist', orders.total >= 40, orders);
    const list = await req('GET', '/admin/orders?page=1&pageSize=5', { token: admin });
    invariant('verify_admin_orders_list', list.status === 200, list.status);
    results.ordersTotal = orders.total;
  } finally {
    await pg.end();
  }
}

if (PHASE === 'main') await main();
else if (PHASE === 'reports') {
  const admin = await login('770000004');
  const seller = await login('770000003');
  const driver = await login('770000005');
  await reportsPhase(admin, seller, driver, 30);
  const cat = await concurrent('H_catalog_search_60', Array.from({ length: 60 }, (_, i) => () =>
    req('GET', `/catalog/products?search=${encodeURIComponent(i % 2 ? 'أرز' : 'قهوة')}&page=1&pageSize=20`)));
  invariant('H_catalog_all_200', cat.every((r) => r.status === 200), cat.length);
} else if (PHASE === 'verify') await verify();
else throw new Error(`Unknown phase ${PHASE}`);

console.log(JSON.stringify(results, null, 2));
process.exit(failures === 0 ? 0 : 1);
