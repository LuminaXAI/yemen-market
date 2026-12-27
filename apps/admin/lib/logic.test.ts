import{describe,expect,it}from'vitest';
import{allowedAdminTransitions,allowedPaymentActions,buildTransferAccountBody,imageSrc,isValidAccountCode,PAYMENT_STATUS_LABEL,paymentActionNeedsReason,paymentBlocksFulfilment,productImageSrc,receiptSrc,reconciliationAllTrue,allowedSellerApplicationActions,apiErrorMessage,canAssignDriver,computeMetrics,sellerApplicationActionNeedsReason,SELLER_APPLICATION_LABEL,stripDeliveryOtp,allowedSettlementActions,settlementActionNeedsReason,SETTLEMENT_STATUS_LABEL,PAYABLE_STATUS_LABEL,DISPUTE_STATUS_LABEL,RETURN_STATUS_LABEL,REFUND_STATUS_LABEL,deliveryFeeScopeLabel,DELIVERY_FEE_BEARER_LABEL,canSeeSection,hasPerm,STAFF_ROLE_LABEL,type Order,SUPPORT_STATUS_LABEL,supportWaitingLabel,buildSupportConversationsQuery,validateSupportImage,contentPath,isSafeContentLink,missingRequiredConsents,consentStatusLabel,type ConsentState,buildRiskCasesQuery,RISK_ENTITY_LABEL,RISK_STATUS_LABEL,riskScopeLabel,buildTasksQuery,allowedTaskTransitions,taskTransitionNeedsReason,taskScopeLabel,taskDueLabel,TASK_ENTITY_LABEL,TASK_STATUS_LABEL,buildSchedulerRunsQuery,isValidSchedulerInterval,schedulerIntervalLabel,canControlSchedulerJob,schedulerRunRetryable,schedulerResultLabel,SCHEDULER_RUN_STATUS_LABEL,SCHEDULER_SCOPE_LABEL,buildCategoryBody,categoryTreeLabel,isValidCategorySlug,CATEGORY_STATUS_LABEL,buildLoyaltyRulesBody,loyaltyFormFromRules,loyaltyScopeLabel,type LoyaltyRulesView}from'./logic';
const order=(p:Partial<Order>):Order=>({id:'1',orderNumber:'YM-1',customerName:'عميل',phone:'+967770000001',governorateCode:'sanaa-city',districtCode:'x',address:'صنعاء',items:[],status:'confirmed',subtotalYer:10000,discountYer:0,deliveryFeeYer:1000,totalYer:11000,currency:'YER',auditLog:[],shipment:null,createdAt:'2026-12-18T00:00:00Z',updatedAt:'2026-12-18T00:00:00Z',...p});
describe('منطق لوحة الإدارة',()=>{
 it('الانتقالات المباشرة لا تتجاوز مسار الشحنة',()=>{expect(allowedAdminTransitions('pending_confirmation')).toEqual(['confirmed','cancelled']);expect(allowedAdminTransitions('preparing')).toEqual(['cancelled']);expect(allowedAdminTransitions('out_for_delivery')).toEqual([])});
 it('تعيين السائق لطلب مؤكد/قيد تجهيز بلا شحنة نشطة',()=>{expect(canAssignDriver(order({}))).toBe(true);expect(canAssignDriver(order({status:'pending_confirmation'}))).toBe(false)});
 it('المؤشرات من الطلبات وCOD',()=>{const m=computeMetrics([order({}),order({id:'2',status:'delivered',shipment:{id:'s',status:'delivered',assignmentStatus:'accepted',driverUserId:'d',providerCode:'manual',isDemoProvider:false,codDueYer:11000,codCollectedYer:11000,codOutstandingYer:0,codSettlementStatus:'collected',statusTimestamps:{}}})]);expect(m).toMatchObject({total:2,active:1,delivered:1,revenueYer:22000,codCollectedYer:11000})});
 it('يحذف رمز تسليم العميل دفاعياً',()=>{expect(JSON.stringify(stripDeliveryOtp({a:{deliveryOtp:'123456',ok:1}}))).not.toContain('123456')});
 it('رسالة خطأ عربية من الـAPI',()=>{expect(apiErrorMessage({messageAr:'الطلب غير موجود'})).toBe('الطلب غير موجود')});
 it('إجراءات طلبات البائعين حسب الحالة',()=>{
   expect(allowedSellerApplicationActions('pending')).toEqual(['approve','reject']);
   expect(allowedSellerApplicationActions('approved')).toEqual(['suspend']);
   expect(allowedSellerApplicationActions('suspended')).toEqual(['reactivate']);
   expect(allowedSellerApplicationActions('rejected')).toEqual([]);});
 it('سبب إلزامي للرفض والإيقاف فقط وتسميات عربية',()=>{
   expect(sellerApplicationActionNeedsReason('reject')).toBe(true);
   expect(sellerApplicationActionNeedsReason('suspend')).toBe(true);
   expect(sellerApplicationActionNeedsReason('approve')).toBe(false);
   expect(sellerApplicationActionNeedsReason('reactivate')).toBe(false);
   expect(SELLER_APPLICATION_LABEL.pending).toContain('بانتظار');expect(SELLER_APPLICATION_LABEL.approved).toBe('مقبول');});
});

describe('صور موقعة',()=>{it('تمر عبر BFF',()=>{expect(imageSrc('/product-images/i/content?token=x')).toBe('/api/product-images/i/content?token=x');expect(productImageSrc({url:'/product-images/i/content?token=a',variants:{thumb:'/product-images/i/content?token=b&variant=thumb',medium:'',large:''},isDemo:false},'thumb')).toContain('variant=thumb')})});

describe('مدفوعات التحويل اليدوي (الدفعة 11)',()=>{
 it('إجراءات الإدارة حسب حالة الدفع وسبب إلزامي للرفض والردّ',()=>{
   expect(allowedPaymentActions('RECEIPT_SUBMITTED')).toEqual(['start-review']);
   expect(allowedPaymentActions('UNDER_REVIEW')).toEqual(['approve','reject']);
   expect(allowedPaymentActions('APPROVED')).toEqual(['refund-pending']);
   expect(allowedPaymentActions('REFUND_PENDING')).toEqual(['refund-paid']);
   expect(allowedPaymentActions('PENDING_PAYMENT')).toEqual([]);
   expect(allowedPaymentActions('REFUNDED')).toEqual([]);
   expect(paymentActionNeedsReason('reject')).toBe(true);
   expect(paymentActionNeedsReason('approve')).toBe(false);
   expect(Object.keys(PAYMENT_STATUS_LABEL)).toHaveLength(8);});
 it('طلب تحويل غير معتمد يقفل التجهيز وتعيين المندوب',()=>{
   expect(paymentBlocksFulfilment(order({paymentMethod:'manual_transfer',paymentStatus:'RECEIPT_SUBMITTED'}))).toBe(true);
   expect(paymentBlocksFulfilment(order({paymentMethod:'manual_transfer',paymentStatus:'APPROVED'}))).toBe(false);
   expect(paymentBlocksFulfilment(order({paymentMethod:'cod'}))).toBe(false);
   expect(canAssignDriver(order({paymentMethod:'manual_transfer',paymentStatus:'UNDER_REVIEW'}))).toBe(false);
   expect(canAssignDriver(order({paymentMethod:'manual_transfer',paymentStatus:'APPROVED'}))).toBe(true);});
 it('حساب تحويل بلا أسرار ورمز صارم ورابط إيصال عبر BFF',()=>{
   expect(isValidAccountCode('sanaa-bank-1')).toBe(true);
   expect(isValidAccountCode('Sanaa Bank')).toBe(false);
   const b=buildTransferAccountBody({code:' demo-bank ',providerNameAr:' بنك تجريبي ',providerNameEn:'Demo Bank',accountHolderName:'حساب تجريبي',accountNumberDisplay:'DEMO-1',instructionsAr:'لا تحوّل مالاً حقيقياً',instructionsEn:'Demo only',isDemo:true,isActive:true,sortOrder:'2'});
   expect(b).toMatchObject({code:'demo-bank',isDemo:true,sortOrder:2});
   expect(Object.keys(b)).not.toContain('password');
   expect(receiptSrc('/payment-receipts/r/content?token=x')).toBe('/api/payment-receipts/r/content?token=x');
   expect(reconciliationAllTrue({byStatus:{},receiptsByStatus:{},totals:{receivedYer:0,reversedReceivedYer:0,heldYer:0,refundDueYer:0,refundPaidYer:0,refundOutstandingYer:0,approvedOrBeyondYer:0,refundPendingYer:0,refundedYer:0,currency:'YER'},reconciliation:{a:true,b:true},noteAr:''})).toBe(true);});
});

describe('تسويات البائعين (الدفعة 12)',()=>{
 it('دورة صارمة: اعتماد لا يعني دفعاً، والمصروفة تُعكس فقط',()=>{
   expect(allowedSettlementActions('DRAFT')).toEqual(['submit','cancel']);
   expect(allowedSettlementActions('PENDING_APPROVAL')).toEqual(['approve','reject','cancel']);
   expect(allowedSettlementActions('APPROVED')).toEqual(['process','pay','cancel']);
   expect(allowedSettlementActions('PAID')).toEqual(['reverse']);
   expect(allowedSettlementActions('REJECTED')).toEqual([]);
   expect(settlementActionNeedsReason('pay')).toBe(true);
   expect(settlementActionNeedsReason('approve')).toBe(false);
   expect(Object.keys(SETTLEMENT_STATUS_LABEL)).toHaveLength(8);
   expect(Object.keys(PAYABLE_STATUS_LABEL)).toHaveLength(6);});
});

describe('ما بعد البيع للإدارة (الدفعة 13)',()=>{
 it('حالات حرفية كاملة والمجمّد لا يُسوّى',()=>{
   expect(Object.keys(DISPUTE_STATUS_LABEL)).toEqual(['OPEN','WAITING_CUSTOMER','WAITING_SELLER','UNDER_REVIEW','RESOLVED','REJECTED','CLOSED']);
   expect(Object.keys(RETURN_STATUS_LABEL)).toHaveLength(9);
   expect(REFUND_STATUS_LABEL.APPROVED).toContain('بانتظار تنفيذ');
   expect(PAYABLE_STATUS_LABEL.FROZEN).toContain('لا يُسوّى');});
 it('نطاق قاعدة رسم التوصيل ومن يتحملها بالعربية',()=>{
   expect(deliveryFeeScopeLabel('seller+category+district')).toBe('بائع + فئة + مديرية');
   expect(deliveryFeeScopeLabel('zone')).toBe('منطقة');
   expect(DELIVERY_FEE_BEARER_LABEL).toEqual({customer:'العميل',seller:'البائع',platform:'المنصة'});});
});

describe('صلاحيات إدارة فرعية (الدفعة 18)',()=>{
 it('التنقل يُخفى بلا صلاحية ويظهر بالمجال',()=>{
  const ops=['orders:read','orders:write','delivery:read','delivery:write','delivery_fees:read','launch:read'];
  expect(canSeeSection(ops,'orders')).toBe(true);
  expect(canSeeSection(ops,'sellerSettlements')).toBe(false);
  expect(canSeeSection(ops,'staff')).toBe(false);
  expect(canSeeSection(ops,'audit')).toBe(false);
  const readonly=['reports:read','launch:read'];
  expect(canSeeSection(readonly,'operations')).toBe(true);
  expect(canSeeSection(readonly,'orders')).toBe(false);
  expect(canSeeSection(readonly,'notifications')).toBe(true);
  expect(hasPerm(readonly,'orders:write')).toBe(false);
 });
 it('تسميات أدوار عربية كاملة',()=>{
  expect(Object.keys(STAFF_ROLE_LABEL)).toHaveLength(6);
  expect(STAFF_ROLE_LABEL.readonly).toContain('قراءة فقط');
 });
});

import{buildAdminCouponBody,couponValueLabel,emptyCouponForm}from'./logic';
describe('عروض وكوبونات الإدارة (الدفعة 19)',()=>{
 it('جسم عرض إدارة بلا تحمّل بائع وفارغ اختياري null',()=>{
  const f={...emptyCouponForm(),code:'welcome10',titleAr:'ترحيبي',titleEn:'Welcome',percentOff:'15'};
  const body=buildAdminCouponBody(f,false);
  expect(body).toMatchObject({code:'WELCOME10',discountType:'percent',percentOff:15,maxDiscountYer:null,usageLimitTotal:null,scopeSellerId:null});
  expect(body).not.toHaveProperty('discountBearer');
  const edit=buildAdminCouponBody({...f,reason:'تعديل'},true);
  expect(edit).not.toHaveProperty('code');
  expect(edit.reason).toBe('تعديل');});
 it('وصف قيمة العرض وتوصيله المجاني',()=>{
  expect(couponValueLabel({discountType:'percent',percentOff:20,fixedDiscountYer:0,freeDelivery:true})).toContain('توصيل مجاني');
  expect(couponValueLabel({discountType:'free_delivery',percentOff:0,fixedDiscountYer:0,freeDelivery:true})).toBe('توصيل مجاني');});
 it('قسم العروض يظهر بصلاحية القراءة فقط',()=>{
  expect(canSeeSection(['promotions:read'],'promotions')).toBe(true);
  expect(canSeeSection(['orders:read'],'promotions')).toBe(false);
  expect(hasPerm(['promotions:read'],'promotions:write')).toBe(false);});
});

import {
  canManagePickup, canOverridePickup, canSettlePickupFee,
  validatePickupWindow,
} from './logic';
import { ACCOUNT_STATUS_LABEL, exportStatusLabel, isValidOtpCode, sessionDeviceLabel } from './logic';

describe('admin return pickup (batch 20)', () => {
  it('buttons follow sub-permissions: operations manage, support override, finance settle', () => {
    expect(canManagePickup(['delivery:write'])).toBe(true);
    expect(canManagePickup(['support:write'])).toBe(true);
    expect(canManagePickup(['finance:write'])).toBe(false);
    expect(canManagePickup(['reports:read'])).toBe(false);
    expect(canOverridePickup(['delivery:write'])).toBe(false);
    expect(canOverridePickup(['support:write'])).toBe(true);
    expect(canSettlePickupFee(['finance:write'])).toBe(true);
    expect(canSettlePickupFee(['support:write'])).toBe(false);
  });
  it('pickup window validation mirrors the server', () => {
    const now = new Date('2026-12-20T00:00:00.000Z');
    expect(validatePickupWindow('2026-12-20T07:00', '2026-12-20T09:00', now)).toBeNull();
    expect(validatePickupWindow('2026-12-20T09:00', '2026-12-20T07:00', now)).toContain('بعد بدايتها');
    expect(validatePickupWindow('2026-12-20T07:00', '2026-12-20T07:05', now)).toContain('15 دقيقة');
    expect(validatePickupWindow('2026-12-19T07:00', '2026-12-19T09:00', now)).toContain('الماضي');
  });
  it('privacy guard strips pickup code from admin responses', () => {
    expect(stripDeliveryOtp({ data: { pickupCode: '123456', status: 'assigned' } }))
      .toEqual({ data: { status: 'assigned' } });
  });
});

import {
  canReadInventory, canWriteInventory, validateAdminStockAdjust,
} from './logic';

describe('batch 21 admin inventory logic', () => {
  it('inventory permissions mirror server roles', () => {
    expect(canReadInventory(['inventory:read'])).toBe(true);
    expect(canReadInventory(['finance:read'])).toBe(false);
    expect(canWriteInventory(['inventory:read'])).toBe(false);
    expect(canWriteInventory(['inventory:write'])).toBe(true);
    expect(canSeeSection(['inventory:read'], 'inventory')).toBe(true);
    expect(canSeeSection(['reports:read'], 'inventory')).toBe(false);
  });
  it('admin adjust validation prevents negative and requires reason', () => {
    expect(validateAdminStockAdjust('-11', 'تصحيح موثق', 10)).toContain('لا يكفي');
    expect(validateAdminStockAdjust('5', '', 10)).toContain('إلزامي');
    expect(validateAdminStockAdjust('5', 'تصحيح موثق', 10)).toBeNull();
  });
});

describe('support logic (batch 22)', () => {
  it('labels waiting states and escalation in Arabic', () => {
    expect(SUPPORT_STATUS_LABEL.WAITING_SELLER).toBe('بانتظار البائع');
    expect(supportWaitingLabel({ status: 'WAITING_ADMIN', responseOverdue: true, escalated: true }))
      .toContain('مصعّدة داخلياً');
    expect(supportWaitingLabel({ status: 'OPEN', responseOverdue: false, escalated: false }))
      .toBe('مفتوح');
  });
  it('builds conversation query with filters only', () => {
    const q = buildSupportConversationsQuery({ status: 'OPEN', q: ' تأخر ', escalated: true });
    expect(q).toContain('status=OPEN');
    expect(q).toContain('escalated=true');
    expect(decodeURIComponent(q)).toContain('تأخر');
    expect(buildSupportConversationsQuery({})).not.toContain('status=');
  });
  it('validates support images client-side', () => {
    expect(validateSupportImage({ size: 100, type: 'image/png' })).toBeNull();
    expect(validateSupportImage({ size: 100, type: 'image/svg+xml' })).toContain('JPEG');
    expect(validateSupportImage({ size: 6 * 1024 * 1024, type: 'image/png' })).toContain('5');
  });
});

describe('support section permission (batch 22)', () => {
  it('support and finance see support section, operations does not', () => {
    expect(canSeeSection(['support:read', 'support:write'], 'support')).toBe(true);
    expect(canSeeSection(['support:read'], 'support')).toBe(true);
    expect(canSeeSection(['orders:read'], 'support')).toBe(false);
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

import { regionSampleLabel } from './logic';
describe('reference regions logic (batch 25)', () => {
  it('labels sample separately from sourced official', () => {
    expect(regionSampleLabel(true)).toContain('عيّنة');
    expect(regionSampleLabel(false)).toContain('مصدر');
  });
  it('shows regions section only with regions:read and labels neighborhood scope', () => {
    expect(canSeeSection(['regions:read'], 'regions')).toBe(true);
    expect(canSeeSection(['reports:read'], 'regions')).toBe(false);
    expect(deliveryFeeScopeLabel('neighborhood')).toBe('حي');
    expect(deliveryFeeScopeLabel('seller+neighborhood')).toBe('بائع + حي');
  });
});

import { backupKindLabel, buildBackupScheduleBody, canRunOpsAction, formatBytes, opsHealthLabel } from './logic';
describe('ops readiness logic (batch 26)', () => {
  it('shows ops section only to owner permission and hides write actions otherwise', () => {
    expect(canSeeSection(['ops:read'], 'opsReadiness')).toBe(true);
    expect(canSeeSection(['reports:read', 'launch:read'], 'opsReadiness')).toBe(false);
    expect(canRunOpsAction(['ops:read', 'ops:write'])).toBe(true);
    expect(canRunOpsAction(['ops:read'])).toBe(false);
    expect(canRunOpsAction(undefined)).toBe(false);
  });
  it('labels health and backup kinds in Arabic and formats bytes', () => {
    expect(opsHealthLabel('ok')).toBe('سليم');
    expect(opsHealthLabel('down')).toBe('متوقف');
    expect(opsHealthLabel('not_configured')).toContain('غير مكوَّن');
    expect(backupKindLabel('scheduled')).toBe('مجدولة');
    expect(backupKindLabel('pre_migration')).toBe('قبل ترحيل');
    expect(formatBytes(2048)).toContain('ك.ب');
    expect(formatBytes(null)).toBe('—');
  });
  it('builds schedule body with numeric fields and trimmed reason', () => {
    expect(buildBackupScheduleBody({
      enabled: true, intervalHours: '12', retentionCount: '5', reason: ' سبب ',
    })).toEqual({ enabled: true, intervalHours: 12, retentionCount: 5, reason: 'سبب' });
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
  it('مخاطر: قسم بصلاحية risk:read واستعلام فلاتر ووسم تجريبي',()=>{
    expect(canSeeSection(['risk:read'],'risk')).toBe(true);
    expect(canSeeSection(['reports:read'],'risk')).toBe(false);
    expect(buildRiskCasesQuery({entityType:'order',status:'open',level:'high',scope:'real',page:2}))
      .toBe('?entityType=order&status=open&level=high&scope=real&page=2&pageSize=20');
    expect(buildRiskCasesQuery({entityType:'',status:'',level:'',scope:'',page:0}))
      .toBe('?scope=all&page=1&pageSize=20');
    expect(RISK_ENTITY_LABEL.collection).toContain('COD');
    expect(RISK_STATUS_LABEL.false_positive).toContain('كاذب');
    expect(riskScopeLabel(true)).toContain('تجريبي');
    expect(riskScopeLabel(false)).toBe('حقيقي');
  });
});

describe('مهام تشغيل داخلية (الدفعة 36)',()=>{
  it('قسم بصلاحية tasks:read فقط واستعلام فلاتر آمن',()=>{
    expect(canSeeSection(['tasks:read'],'tasks')).toBe(true);
    expect(canSeeSection(['reports:read'],'tasks')).toBe(false);
    expect(buildTasksQuery({status:'open',priority:'critical',category:'finance',entityType:'order',assignedTo:'me',scope:'real',overdueOnly:true,q:'YM-1',page:2}))
      .toBe('?status=open&priority=critical&category=finance&entityType=order&assignedTo=me&scope=real&overdueOnly=true&q=YM-1&page=2&pageSize=20');
    expect(buildTasksQuery({status:'',priority:'',category:'',entityType:'',assignedTo:'',scope:'',overdueOnly:false,q:'  ',page:0}))
      .toBe('?scope=all&page=1&pageSize=20');
  });
  it('انتقالات صارمة وسبب إلزامي للإلغاء وإعادة الفتح',()=>{
    expect(allowedTaskTransitions('open')).toEqual(['in_progress','waiting','done','cancelled']);
    expect(allowedTaskTransitions('done')).toEqual(['open']);
    expect(allowedTaskTransitions('cancelled')).toEqual(['open']);
    expect(taskTransitionNeedsReason('open','cancelled')).toBe(true);
    expect(taskTransitionNeedsReason('done','open')).toBe(true);
    expect(taskTransitionNeedsReason('open','in_progress')).toBe(false);
    expect(TASK_ENTITY_LABEL.seller_settlement).toContain('تسوية');
    expect(TASK_STATUS_LABEL.in_progress).toContain('قيد');
    expect(taskScopeLabel(true)).toContain('تجريبي');
    expect(taskDueLabel({dueAt:null,overdue:false,status:'open'})).toBe('بلا مهلة');
    expect(taskDueLabel({dueAt:'2026-12-19T00:00:00Z',overdue:true,status:'open'})).toContain('متأخرة');
  });
});

describe('جدولة أعمال داخلية آمنة (الدفعة 37)',()=>{
  it('قسم بصلاحية scheduler:read فقط واستعلام تشغيلات آمن',()=>{
    expect(canSeeSection(['scheduler:read'],'scheduler')).toBe(true);
    expect(canSeeSection(['reports:read'],'scheduler')).toBe(false);
    expect(buildSchedulerRunsQuery({jobKey:'outbox_process',status:'dead',trigger:'retry',scope:'demo',page:2}))
      .toBe('?jobKey=outbox_process&status=dead&trigger=retry&scope=demo&page=2&pageSize=20');
    expect(buildSchedulerRunsQuery({jobKey:'',status:'',trigger:'',scope:'',page:0}))
      .toBe('?page=1&pageSize=20');
  });
  it('فترة بحدود الخادم وتحكم حساس بصلاحية إضافية',()=>{
    expect(isValidSchedulerInterval('5')).toBe(true);
    expect(isValidSchedulerInterval('43200')).toBe(true);
    expect(isValidSchedulerInterval('4')).toBe(false);
    expect(isValidSchedulerInterval('43201')).toBe(false);
    expect(isValidSchedulerInterval('1.5')).toBe(false);
    expect(schedulerIntervalLabel(5)).toContain('دقيقة');
    expect(schedulerIntervalLabel(1440)).toBe('كل يوم');
    expect(canControlSchedulerJob(['scheduler:write'],{requiredPermission:null})).toBe(true);
    expect(canControlSchedulerJob(['scheduler:write'],{requiredPermission:'ops:write'})).toBe(false);
    expect(canControlSchedulerJob(['scheduler:write','ops:write'],{requiredPermission:'ops:write'})).toBe(true);
    expect(canControlSchedulerJob(['scheduler:read'],{requiredPermission:null})).toBe(false);
    expect(schedulerRunRetryable('dead')).toBe(true);
    expect(schedulerRunRetryable('succeeded')).toBe(false);
    expect(SCHEDULER_RUN_STATUS_LABEL.dead).toContain('ميت');
    expect(SCHEDULER_SCOPE_LABEL.demo).toContain('تجريبي');
    expect(schedulerResultLabel({processed:3,failed:0})).toContain('processed: 3');
    expect(schedulerResultLabel(null)).toBe('—');
  });
});

describe('تصنيفات ومرادفات إدارة (الدفعة 38)',()=>{
  it('قسم التصنيفات بصلاحية catalog:read فقط',()=>{
    expect(canSeeSection(['catalog:read'],'catalogTaxonomy')).toBe(true);
    expect(canSeeSection(['reports:read'],'catalogTaxonomy')).toBe(false);
  });
  it('وسم شجري وجسم إنشاء بلا فارغ ورابط صالح',()=>{
    expect(categoryTreeLabel({nameAr:'قهوة',depth:2,isDemo:true,status:'draft'})).toContain('مسودة');
    const body=buildCategoryBody({nameAr:' بهارات ',nameEn:'',slug:'spices',parentId:'cat-food',status:'published',descriptionAr:'',seoTitleAr:'',seoDescriptionAr:'',sellerSelectable:true,isDemo:true,sortOrder:'3',reason:' سبب '});
    expect(body).toMatchObject({nameAr:'بهارات',slug:'spices',parentId:'cat-food',sortOrder:3,reason:'سبب'});
    expect(body.nameEn).toBeUndefined();
    expect(isValidCategorySlug('specialty-coffee')).toBe(true);
    expect(isValidCategorySlug('قهوة')).toBe(false);
    expect(CATEGORY_STATUS_LABEL.archived).toBe('مؤرشف');
  });
});

describe('ولاء ونقاط الإدارة (الدفعة 39)',()=>{
  const rules:LoyaltyRulesView={isEnabled:false,scope:'demo',isDemo:true,earnPerYer:1000,redeemYerPerPoint:10,minRedeemPoints:100,redeemStepPoints:10,maxRedeemPercent:20,maxEarnPointsPerOrder:10000,expiryDays:365,earnOnCod:true,earnOnManualTransfer:true,version:3,updatedReason:null,updatedAt:'2026-12-20T00:00:00Z',roundingAr:'',disclaimerAr:''};
  it('قسم الولاء بصلاحية loyalty:read فقط',()=>{
    expect(canSeeSection(['loyalty:read'],'loyalty')).toBe(true);
    expect(canSeeSection(['reports:read'],'loyalty')).toBe(false);
  });
  it('جسم قواعد بإصدار وسبب وتأكيد حقيقي فقط عند التفعيل الحقيقي',()=>{
    const demo=buildLoyaltyRulesBody({...loyaltyFormFromRules(rules),isEnabled:true,reason:' تفعيل تجريبي '},3);
    expect(demo).toMatchObject({isEnabled:true,scope:'demo',version:3,reason:'تفعيل تجريبي',earnPerYer:1000});
    expect(demo.confirmRealActivation).toBeUndefined();
    const real=buildLoyaltyRulesBody({...loyaltyFormFromRules(rules),isEnabled:true,scope:'real',confirmRealActivation:true,reason:'قرار مالك'},3);
    expect(real.confirmRealActivation).toBe(true);
    expect(loyaltyScopeLabel(true)).toContain('تجريبي');
  });
});

import{buildOnboardingEnrollmentsQuery,onboardingScopeLabel,ONBOARDING_ROLE_LABEL}from'./logic';
describe('إدارة تهيئة البائعين والسائقين (الدفعة 40)',()=>{
  it('قسم التهيئة بصلاحية onboarding:read فقط',()=>{
    expect(canSeeSection(['onboarding:read'],'onboarding')).toBe(true);
    expect(canSeeSection(['finance:read'],'onboarding')).toBe(false);
    expect(canSeeSection(['reports:read'],'onboarding')).toBe(false);
    expect(hasPerm(['onboarding:review'],'onboarding:review')).toBe(true);
    expect(hasPerm(['onboarding:read'],'onboarding:review')).toBe(false);
  });
  it('استعلام قائمة بفلاتر دور وحالة ونطاق وبحث وترقيم',()=>{
    const q=buildOnboardingEnrollmentsQuery({role:'driver',status:'submitted',scope:'demo',search:' النور ',page:2,pageSize:20});
    expect(q).toContain('role=driver');
    expect(q).toContain('status=submitted');
    expect(q).toContain('scope=demo');
    expect(q).toContain('page=2');
    expect(buildOnboardingEnrollmentsQuery({role:'',status:'',scope:'all',search:'',page:1,pageSize:20})).toBe('page=1&pageSize=20');
    expect(onboardingScopeLabel(true)).toContain('تجريبي');
    expect(ONBOARDING_ROLE_LABEL.seller).toBe('بائع');
  });
});

import{buildReferralRulesBody,referralFormFromRules,referralScopeLabel,REFERRAL_REVIEW_LABEL,type ReferralRulesView}from'./logic';
describe('إدارة الإحالات (الدفعة 45)',()=>{
  const rules:ReferralRulesView={isEnabled:false,scope:'demo',isDemo:true,referrerRewardPoints:100,refereeRewardPoints:50,minQualifyingOrderYer:5000,attributionExpiryDays:90,rewardExpiryDays:365,version:3,updatedReason:null,updatedAt:'2026-12-21T00:00:00Z',disclaimerAr:'تجريبي',defaultsNoteAr:'افتراضيات',qualifyingNoteAr:'طلب مؤهل'};
  it('قسم الإحالات بصلاحية referrals:read فقط',()=>{
    expect(canSeeSection(['referrals:read'],'referrals')).toBe(true);
    expect(canSeeSection(['finance:read'],'referrals')).toBe(false);
    expect(hasPerm(['referrals:write'],'referrals:write')).toBe(true);
  });
  it('جسم قواعد: تأكيد التفعيل الحقيقي فقط عند تفعيل حقيقي',()=>{
    const demo=buildReferralRulesBody({...referralFormFromRules(rules),isEnabled:true,reason:'تجربة'},3);
    expect(demo).toMatchObject({isEnabled:true,scope:'demo',referrerRewardPoints:100,version:3});
    expect(demo).not.toHaveProperty('confirmRealActivation');
    const real=buildReferralRulesBody({...referralFormFromRules(rules),isEnabled:true,scope:'real',confirmRealActivation:true,reason:'قرار مالك'},3);
    expect(real.confirmRealActivation).toBe(true);
    expect(referralScopeLabel(true)).toContain('تجريبي');
    expect(REFERRAL_REVIEW_LABEL.needs_review).toContain('بشرية');
  });
});

import{buildWalletRulesBody,walletFormFromRules,WALLET_TOPUP_LABEL,type WalletRulesView}from'./logic';
describe('محفظة نقدية إدارة (الدفعة 46)',()=>{
  const rules:WalletRulesView={isEnabled:false,scope:'demo',isDemo:true,minTopupYer:500,maxTopupYer:100000,maxBalanceYer:200000,maxSpendPerOrderYer:100000,topupDeadlineHours:48,version:3,disclaimerAr:'معطّلة تجريبية',defaultsNoteAr:'افتراضيات معلنة',cashoutAvailable:false,customerTransfersAvailable:false};
  it('قسم المحفظة للمالية فقط فشل-مغلق',()=>{
    expect(canSeeSection(['wallet:read'],'wallet')).toBe(true);
    expect(canSeeSection(['orders:read'],'wallet')).toBe(false);
    expect(canSeeSection(['loyalty:read'],'wallet')).toBe(false);
  });
  it('جسم قواعد بسبب وحدود متسقة وتأكيد حقيقي صريح فقط عند اختياره',()=>{
    const form={...walletFormFromRules(rules),reason:'تفعيل تجريبي موسوم',isEnabled:true};
    expect(buildWalletRulesBody(form,3)).toMatchObject({isEnabled:true,scope:'demo',version:3,minTopupYer:500});
    expect(buildWalletRulesBody({...form,reason:''},3)).toHaveProperty('error');
    expect(buildWalletRulesBody({...form,maxBalanceYer:'1000'},3)).toHaveProperty('error');
    const real=buildWalletRulesBody({...form,scope:'real',confirmRealActivation:true},3);
    expect(real).toMatchObject({scope:'real',confirmRealActivation:true});
    expect(WALLET_TOPUP_LABEL.REJECTED).toContain('مرفوض');
  });
});
