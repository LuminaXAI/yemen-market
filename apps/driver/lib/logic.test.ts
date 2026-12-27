import { describe, expect, it } from 'vitest';
import {
  allowedTransitions, canCollect, canDeliver, collectionPayload, guardDriverPrivacy,
  overviewStats, transitionNeedsReason, validateCollection, validateDeliveryCode,
  validateReason, type CodSummary, type DriverShipment,contentPath,isSafeContentLink,missingRequiredConsents,consentStatusLabel,type ConsentState} from './logic';
import { ACCOUNT_STATUS_LABEL, exportStatusLabel, isValidOtpCode, sessionDeviceLabel } from './logic';

function shipment(patch: Partial<DriverShipment> = {}): DriverShipment {
  return {
    id: 'sh1', orderId: 'o1', orderNumber: 'YM-20261219-0001',
    providerCode: 'manual', isDemoProvider: false,
    assignmentStatus: 'accepted', status: 'arrived', statusTimestamps: {},
    paymentMethod: 'cod', customerName: 'عميل', customerPhone: '••••••67',
    contactRevealed: true, governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
    items: [], codDueYer: 20000, codCollectedYer: 0, codOutstandingYer: 20000,
    codSettledYer: 0, codUnsettledYer: 0, codSettlementStatus: 'pending',
    deliveryCodeAttempts: 0, deliveryCodeMaxAttempts: 5, currency: 'YER',
    createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z',
    ...patch,
  };
}

describe('driver logic (batch 16)', () => {
  it('transitions mirror the API table and need acceptance', () => {
    expect(allowedTransitions(shipment({ status: 'assigned' }))).toEqual(['picked_up']);
    expect(allowedTransitions(shipment({ status: 'on_the_way' }))).toEqual(['arrived', 'delivery_failed']);
    expect(allowedTransitions(shipment({ status: 'delivery_failed' }))).toEqual(['on_the_way', 'returned']);
    expect(allowedTransitions(shipment({ status: 'delivered' }))).toEqual([]);
    expect(allowedTransitions(shipment({ assignmentStatus: 'pending', status: 'assigned' }))).toEqual([]);
    expect(transitionNeedsReason('delivery_failed')).toBe(true);
    expect(transitionNeedsReason('returned')).toBe(true);
    expect(transitionNeedsReason('arrived')).toBe(false);
  });

  it('collect/deliver gates follow status and payment method', () => {
    expect(canCollect(shipment())).toBe(true);
    expect(canCollect(shipment({ status: 'assigned' }))).toBe(false);
    expect(canCollect(shipment({ paymentMethod: 'manual_transfer', codDueYer: 0, codOutstandingYer: 0 }))).toBe(false);
    expect(canCollect(shipment({ codCollectedYer: 20000, codOutstandingYer: 0 }))).toBe(false);
    expect(canCollect(shipment({ status: 'delivered', codCollectedYer: 15000, codOutstandingYer: 5000 }))).toBe(true);
    expect(canDeliver(shipment())).toBe(true);
    expect(canDeliver(shipment({ status: 'on_the_way' }))).toBe(false);
  });

  it('collection validation: full equals outstanding, partial/refused need reason', () => {
    const s = shipment();
    expect(validateCollection(s, { outcome: 'full', amountYer: '20000', reason: '' })).toBeNull();
    expect(validateCollection(s, { outcome: 'full', amountYer: '19000', reason: '' })).toContain('المستحق المتبقي');
    expect(validateCollection(s, { outcome: 'partial', amountYer: '15000', reason: '' })).toContain('السبب مطلوب');
    expect(validateCollection(s, { outcome: 'partial', amountYer: '15000', reason: 'دفع جزئي موثق' })).toBeNull();
    expect(validateCollection(s, { outcome: 'partial', amountYer: '20000', reason: 'سبب واضح' })).toContain('أقل من المستحق');
    expect(validateCollection(s, { outcome: 'refused', amountYer: '0', reason: 'رفض عند الباب' })).toBeNull();
    expect(validateCollection(s, { outcome: 'refused', amountYer: '100', reason: 'رفض عند الباب' })).toContain('صفر');
    expect(collectionPayload(s, { outcome: 'full', amountYer: '1', reason: 'x' }, 'key-12345678'))
      .toEqual({ outcome: 'full', amountYer: 20000, idempotencyKey: 'key-12345678' });
    expect(collectionPayload(s, { outcome: 'partial', amountYer: '5000', reason: ' جزئي ' }, 'key-12345678'))
      .toEqual({ outcome: 'partial', amountYer: 5000, reason: 'جزئي', idempotencyKey: 'key-12345678' });
  });

  it('reason and delivery code validation', () => {
    expect(validateReason('ab')).toContain('السبب مطلوب');
    expect(validateReason('سبب واضح')).toBeNull();
    expect(validateDeliveryCode('123456')).toBeNull();
    expect(validateDeliveryCode('12345')).toContain('6 أرقام');
    expect(validateDeliveryCode('abcdef')).toContain('6 أرقام');
  });

  it('overview stats count pending/active/delivered and cash in hand', () => {
    const summary = {
      totals: { shipments: 3, activeTasks: 1, codDueYer: 60000, codCollectedYer: 20000, codOutstandingYer: 40000, codSettledYer: 5000, codUnsettledYer: 15000, currency: 'YER' },
      settlementBy: 'admin_only', noteAr: '', rows: [],
    } as CodSummary;
    const stats = overviewStats([
      shipment({ assignmentStatus: 'pending', status: 'assigned' }),
      shipment({ status: 'on_the_way' }),
      shipment({ status: 'delivered' }),
    ], summary);
    expect(stats).toEqual({ pending: 1, active: 1, delivered: 1, cashInHandYer: 15000, outstandingYer: 40000 });
  });

  it('privacy guard strips session/delivery-code/receipt fields recursively', () => {
    const guarded = guardDriverPrivacy({
      data: {
        deliveryOtp: '123456', deliveryOtpHash: 'h', accessToken: 'a', refreshToken: 'r',
        customerPhone: '••••••67', nested: [{ receipts: [1], orderNumber: 'YM-1', customerId: 'c1' }],
      },
    }) as { data: Record<string, unknown> };
    expect(JSON.stringify(guarded)).not.toContain('123456');
    expect(guarded.data.customerPhone).toBe('••••••67');
    expect(JSON.stringify(guarded)).not.toContain('receipts');
    expect(JSON.stringify(guarded)).toContain('YM-1');
  });
});

import {
  pickupActions, pickupCollectPayload, validatePickupCollect,
  type ReturnPickupTask,
} from './logic';

function pickup(patch: Partial<ReturnPickupTask> = {}): ReturnPickupTask {
  return {
    id: 'rp1', returnId: 'r1', orderId: 'o1', orderNumber: 'YM-1',
    attemptNumber: 1, status: 'arrived',
    scheduledFrom: '2026-12-20T07:00:00.000Z', scheduledTo: '2026-12-20T09:00:00.000Z',
    reasonCategory: 'changed_mind', returnStatus: 'PICKUP_PENDING',
    customerName: 'عميل', customerPhone: '0771234567', contactRevealed: true,
    governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
    items: [{ id: 'ri1', quantity: 2 }],
    pickupFee: {
      amountYer: 1000, bearer: 'customer', settlementMethod: 'cash_at_pickup',
      settlementStatus: 'pending', collectedYer: 0, remainingYer: 1000,
    },
    evidence: [{ id: 'e1', url: '/after-sales-evidence/e1/content?sig=x' }],
    currency: 'YER',
    createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
    ...patch,
  };
}

describe('return pickup driver logic (batch 20)', () => {
  it('actions follow strict field transitions, no skipping', () => {
    expect(pickupActions(pickup({ status: 'assigned' }))).toEqual(['accept', 'reject']);
    expect(pickupActions(pickup({ status: 'accepted' }))).toEqual(['on-the-way']);
    expect(pickupActions(pickup({ status: 'on_the_way' }))).toEqual(['arrived', 'fail']);
    expect(pickupActions(pickup({ status: 'arrived' }))).toEqual(['collect', 'fail']);
    expect(pickupActions(pickup({ status: 'collected' }))).toEqual(['handover']);
    expect(pickupActions(pickup({ status: 'pickup_failed' }))).toEqual([]);
    expect(pickupActions(pickup({ status: 'delivered_to_inspection' }))).toEqual([]);
  });
  it('collect needs customer code, every condition, evidence and cash fee', () => {
    const t = pickup();
    const ok = {
      code: '123456', feeCollected: true,
      conditions: { ri1: { condition: 'sealed' as const, note: '' } },
    };
    expect(validatePickupCollect(t, ok)).toBeNull();
    expect(validatePickupCollect(t, { ...ok, code: '123' })).toContain('6 أرقام');
    expect(validatePickupCollect(t, { ...ok, conditions: {} })).toContain('لكل عنصر');
    expect(validatePickupCollect(t, {
      ...ok,
      conditions: { ri1: { condition: 'damaged_packaging' as const, note: '' } },
    })).toContain('ملاحظة');
    expect(validatePickupCollect(pickup({ evidence: [] }), ok)).toContain('صورة دليل');
    expect(validatePickupCollect(t, { ...ok, feeCollected: false })).toContain('حصّل رسم');
    const payload = pickupCollectPayload(t, ok, 'k1');
    expect(payload).toMatchObject({ code: '123456', feeCollectedYer: 1000, idempotencyKey: 'k1' });
    expect(JSON.stringify(payload)).not.toContain('pickupCode');
  });
  it('privacy guard strips pickup code and session tokens', () => {
    const guarded = guardDriverPrivacy({
      data: { pickupCode: '123456', codeHash: 'x', accessToken: 'y', status: 'assigned' },
    }) as { data: Record<string, unknown> };
    expect(guarded.data).toEqual({ status: 'assigned' });
  });
});

describe('account security logic (batch 23)', () => {
  it('labels sessions with approximate device only', () => {
    const label = sessionDeviceLabel({
      familyId: 'f1', deviceType: 'mobile', browser: 'Chrome', os: 'Android',
      ipPrefix: '203.0.113.0/24', createdAt: '', lastSeenAt: '',
      idleExpiresAt: '', absoluteExpiresAt: '', isCurrent: true,
    });
    expect(label).toContain('جوال');
    expect(label).toContain('Chrome');
    expect(label).toContain('203.0.113.0/24');
  });
  it('validates OTP codes and account/export labels', () => {
    expect(isValidOtpCode('123456')).toBe(true);
    expect(isValidOtpCode('12345')).toBe(false);
    expect(isValidOtpCode('abcdef')).toBe(false);
    expect(ACCOUNT_STATUS_LABEL.deletion_pending).toBe('بانتظار الحذف');
    expect(exportStatusLabel('ready')).toBe('جاهز للتنزيل');
    expect(exportStatusLabel('expired')).toBe('منتهٍ');
  });
});

import {
  buildNotificationsQuery, minuteToTime, timeToMinute,
  toggleMutedCategory,
} from './logic';
describe('notification center logic (batch 24)', () => {
  it('builds a clean center query with filters', () => {
    const q = buildNotificationsQuery({
      q: ' طلب ', category: 'payment', unreadOnly: true, page: 2,
    });
    expect(q).toContain('category=payment');
    expect(q).toContain('unreadOnly=true');
    expect(q).toContain('page=2');
    expect(q).not.toContain('archived');
  });
  it('never mutes security and converts quiet times', () => {
    expect(toggleMutedCategory([], 'security')).toEqual([]);
    expect(toggleMutedCategory([], 'order')).toEqual(['order']);
    expect(toggleMutedCategory(['order'], 'order')).toEqual([]);
    expect(minuteToTime(1320)).toBe('22:00');
    expect(timeToMinute('07:30')).toBe(450);
    expect(timeToMinute('25:00')).toBeNull();
  });
});

describe('تقارير الدفعة 28', () => {
  it('reportQuery يبني فترة ونطاقاً ويحذف الفارغ', async () => {
    const { reportQuery, barPercent } = await import('./logic');
    expect(reportQuery({ from: '', to: '', scope: 'all' })).toBe('');
    expect(reportQuery({ from: '2026-12-01', to: '2026-12-19', scope: 'real' }))
      .toBe('?from=2026-12-01&to=2026-12-19&scope=real');
    expect(reportQuery({ from: '', to: '', scope: 'demo' }, { section: 'sales', format: '' }))
      .toBe('?scope=demo&section=sales');
    expect(barPercent(50, 200)).toBe(25);
    expect(barPercent(0, 0)).toBe(0);
    expect(barPercent(300, 200)).toBe(100);
  });
});

describe('محتوى وموافقات (الدفعة 29)',()=>{
  const consent=(over:Partial<ConsentState>):ConsentState=>({type:'terms',slug:'terms',requiredForCheckout:true,legalReviewPending:false,currentVersionId:'v1',currentVersion:1,titleAr:'الشروط',granted:false,grantedAt:null,...over});
  it('رابط محتوى مباشر مشفّر',()=>{expect(contentPath('about us')).toBe('/content/about%20us')});
  it('روابط خطرة مرفوضة وآمنة مقبولة',()=>{
    expect(isSafeContentLink('javascript:alert(1)')).toBe(false);
    expect(isSafeContentLink('data:text/html,x')).toBe(false);
    expect(isSafeContentLink('//evil.example')).toBe(false);
    expect(isSafeContentLink('/content/terms')).toBe(true);
    expect(isSafeContentLink('https://example.com')).toBe(true);
  });
  it('موافقات لازمة ناقصة فقط',()=>{
    const list=[consent({}),consent({type:'privacy',granted:true}),consent({type:'marketing',requiredForCheckout:false})];
    expect(missingRequiredConsents(list).map(c=>c.type)).toEqual(['terms']);
  });
  it('مسودة سياسة لا تُلزم وتُصرَّح',()=>{
    expect(consentStatusLabel(consent({legalReviewPending:true,requiredForCheckout:false}))).toContain('مراجعة قانونية');
  });
});

import {
  buildQuizAnswersBody, onboardingEditable, onboardingProgressPercent,
  onboardingScopeLabel, type OnboardingDetail,
} from './logic';

describe('تهيئة وتدريب السائق (الدفعة 40)', () => {
  it('تقدم ونطاق وتحرير وجسم اختبار كامل فقط', () => {
    const detail = {
      steps: [{ status: 'completed' }, { status: 'completed' },
        { status: 'completed' }, { status: 'completed' },
        { status: 'completed' }],
    } as unknown as OnboardingDetail;
    expect(onboardingProgressPercent(detail)).toBe(100);
    expect(onboardingScopeLabel(true)).toContain('تجريبي');
    expect(onboardingEditable('in_progress')).toBe(true);
    expect(onboardingEditable('approved')).toBe(false);
    const questions = [
      { id: 'q1', sortOrder: 1, questionAr: 'س', options: ['أ', 'ب'], isDemo: true },
    ];
    expect(buildQuizAnswersBody(questions, {}, 'quiz-key-1')).toBeNull();
    expect(buildQuizAnswersBody(questions, { q1: 0 }, 'quiz-key-1')?.answers)
      .toEqual([{ questionId: 'q1', optionIndex: 0 }]);
  });
});
