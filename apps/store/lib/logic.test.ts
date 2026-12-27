import{describe,expect,it}from'vitest';
import{buildCheckoutBody,buildProductsQuery,canChooseManualTransfer,imageSrc,PAYMENT_STATUS_LABEL,paymentStatusHint,productImageSrc,receiptSrc,validateReceiptFile,buildSellerApplicationBody,canApplyAsSeller,canCancelOrder,guardDeliveryOtp,isValidSellerSlug,isValidYemeniPhone,minPriceYer,purchasableVariants,SELLER_APPLICATION_LABEL,stockLabel,trackingStepIndex,whatsAppShareUrl,DISPUTE_STATUS_LABEL,RETURN_STATUS_LABEL,REFUND_STATUS_LABEL,ratingLabel,stars,type Product,deliveryFeeLine,productPath,storePath,toggleCompareIds,compareAttributeKeys,SUPPORT_STATUS_LABEL,supportWaitingLabel,buildSupportConversationsQuery,validateSupportImage,contentPath,isSafeContentLink,missingRequiredConsents,consentStatusLabel,type ConsentState,categoryPath,categoryChipLabel,loyaltyRedeemHint,loyaltyScopeLabel,LOYALTY_ENTRY_LABEL,type LoyaltyCartPreview}from'./logic';
const product:Product={id:'p 1',sku:'S1',categoryId:'c1',sellerId:'s1',nameAr:'عسل يمني',nameEn:'Honey',descriptionAr:'وصف',descriptionEn:'Desc',priceYer:10000,tags:[],isDemo:true,images:[],variants:[
 {id:'v1',sku:'S1-A',nameAr:'صغير',nameEn:'Small',priceDeltaYer:0,stock:3,attributes:{}},
 {id:'v2',sku:'S1-B',nameAr:'كبير',nameEn:'Large',priceDeltaYer:5000,stock:0,attributes:{}},
 {id:'v3',isActive:false,sku:'S1-C',nameAr:'معطل',nameEn:'Off',priceDeltaYer:-9000,stock:9,attributes:{}}]};
describe('store logic',()=>{
 it('سعر أدنى من المتغيرات القابلة للشراء فقط',()=>{expect(purchasableVariants(product).map(v=>v.id)).toEqual(['v1']);expect(minPriceYer(product)).toBe(10000);expect(stockLabel(product)).toBe('بقي 3 فقط')});
 it('رابط واتساب يحمل الاسم والسعر ورابط المنتج مرمزاً',()=>{const u=whatsAppShareUrl(product,'https://shop.example/');expect(u.startsWith('https://wa.me/?text=')).toBe(true);expect(decodeURIComponent(u)).toContain('عسل يمني');expect(decodeURIComponent(u)).toContain('/products/p%201')});
 it('إلغاء قبل الشحن فقط وخطوات التتبع',()=>{expect(canCancelOrder('preparing')).toBe(true);expect(canCancelOrder('out_for_delivery')).toBe(false);expect(canCancelOrder('delivered')).toBe(false);expect(trackingStepIndex('out_for_delivery')).toBe(3)});
 it('رمز التسليم يمر في التتبع فقط ويُحذف من غيره مع البصمة دائماً',()=>{
   const body={data:{shipment:{deliveryOtp:'123456',deliveryOtpHash:'x',deliveryOtpPlainForCustomer:'123456'}}};
   expect(JSON.stringify(guardDeliveryOtp(body,'orders/o1/tracking'))).toContain('123456');
   expect(JSON.stringify(guardDeliveryOtp(body,'orders/o1/tracking'))).not.toContain('deliveryOtpHash');
   expect(JSON.stringify(guardDeliveryOtp(body,'orders'))).not.toContain('123456');});
 it('بناء استعلام منتجات بفلاتر نظيفة',()=>{const q=buildProductsQuery({q:' عسل ',categoryId:'c1',inStockOnly:true,sort:'price_asc',page:2});expect(q).toContain('q=%D8%B9%D8%B3%D9%84');expect(q).toContain('inStockOnly=true');expect(q).toContain('page=2');expect(q).not.toContain('sellerId')});
 it('تحقق رابط المتجر: صغير وأرقام وشرطات مفردة فقط',()=>{
   expect(isValidSellerSlug('sanaa-honey-2')).toBe(true);expect(isValidSellerSlug('honey')).toBe(true);
   expect(isValidSellerSlug('Sanaa')).toBe(false);expect(isValidSellerSlug('-honey')).toBe(false);
   expect(isValidSellerSlug('honey-')).toBe(false);expect(isValidSellerSlug('honey--shop')).toBe(false);
   expect(isValidSellerSlug('متجر')).toBe(false);expect(isValidSellerSlug('honey shop')).toBe(false);expect(isValidSellerSlug('')).toBe(false);});
 it('هاتف تواصل يمني بمفتاح أو دونه',()=>{
   expect(isValidYemeniPhone('771234567')).toBe(true);expect(isValidYemeniPhone('+967 73 123 4567')).toBe(true);
   expect(isValidYemeniPhone('00967781234567')).toBe(true);expect(isValidYemeniPhone('77123456')).toBe(false);
   expect(isValidYemeniPhone('791234567')).toBe(false);expect(isValidYemeniPhone('012345678')).toBe(false);});
 it('نموذج البائع بلا طلب أو بعد رفض فقط، وتسميات الحالات عربية',()=>{
   expect(canApplyAsSeller(null)).toBe(true);expect(canApplyAsSeller('rejected')).toBe(true);
   expect(canApplyAsSeller('pending')).toBe(false);expect(canApplyAsSeller('approved')).toBe(false);expect(canApplyAsSeller('suspended')).toBe(false);
   expect(SELLER_APPLICATION_LABEL.pending).toContain('بانتظار');expect(SELLER_APPLICATION_LABEL.suspended).toContain('موقوف');});
 it('جسم طلب البائع يقصّ ويحذف الاختياري الفارغ',()=>{
   const b=buildSellerApplicationBody({storeNameAr:' عسل صنعاء ',storeNameEn:' ',slug:'sanaa-honey',governorateCode:'sanaa-city',districtCode:'althawra',contactName:'',contactPhone:' 771234567 ',descriptionAr:' عسل طبيعي ',categoryId:'cat-coffee-honey'});
   expect(b).toEqual({storeNameAr:'عسل صنعاء',slug:'sanaa-honey',governorateCode:'sanaa-city',districtCode:'althawra',contactPhone:'771234567',categoryId:'cat-coffee-honey',descriptionAr:'عسل طبيعي'});});
});

describe('صور موقعة',()=>{it('تمر عبر BFF',()=>{expect(imageSrc('/product-images/i/content?token=x')).toBe('/api/product-images/i/content?token=x');expect(productImageSrc({url:'/product-images/i/content?token=a',variants:{thumb:'/product-images/i/content?token=b&variant=thumb',medium:'',large:''},isDemo:false},'thumb')).toContain('variant=thumb')})});

describe('دفع التحويل اليدوي (الدفعة 11)',()=>{
 it('حالات الدفع الثماني عربية والرفع لا يعني اعتماداً',()=>{
   expect(Object.keys(PAYMENT_STATUS_LABEL)).toHaveLength(8);
   expect(PAYMENT_STATUS_LABEL.APPROVED).toContain('اعتُمد');
   expect(paymentStatusHint('PENDING_PAYMENT')).toContain('لا يعني اعتماد');
   expect(paymentStatusHint('RECEIPT_SUBMITTED')).toContain('لم يُعتمد بعد');});
 it('جسم إتمام: حساب التحويل مع التحويل فقط',()=>{
   expect(buildCheckoutBody({addressId:'a1',paymentMethod:'cod',transferAccountId:'t1'})).toEqual({addressId:'a1',paymentMethod:'cod'});
   expect(buildCheckoutBody({addressId:'a1',paymentMethod:'manual_transfer',transferAccountId:'t1',couponCode:' FIRST10 ',notes:' اتصل '})).toEqual({addressId:'a1',paymentMethod:'manual_transfer',transferAccountId:'t1',couponCode:'FIRST10',notes:'اتصل'});});
 it('لا تحويل بلا حساب نشط، وفحص ملف الإيصال أولياً',()=>{
   expect(canChooseManualTransfer([])).toBe(false);
   expect(canChooseManualTransfer([{id:'t',code:'x',providerNameAr:'ب',providerNameEn:null,accountHolderName:'ح',accountNumberDisplay:'1',instructionsAr:'ت',instructionsEn:null,isActive:false,isDemo:true,sortOrder:1}])).toBe(false);
   expect(validateReceiptFile({size:100,type:'image/png'})).toBeNull();
   expect(validateReceiptFile({size:6*1024*1024,type:'image/png'})).toContain('5 ميغابايت');
   expect(validateReceiptFile({size:100,type:'image/svg+xml'})).toContain('JPEG');
   expect(validateReceiptFile({size:0,type:'image/png'})).toContain('فارغ');});
 it('رابط الإيصال الموقّع يمر عبر BFF',()=>{
   expect(receiptSrc('/payment-receipts/r1/content?token=x')).toBe('/api/payment-receipts/r1/content?token=x');
   expect(receiptSrc(undefined)).toBeUndefined();});
});
describe('ما بعد البيع (الدفعة 13)',()=>{
 it('حالات حرفية عربية ومتوسط منشور فقط',()=>{
   expect(Object.keys(DISPUTE_STATUS_LABEL)).toEqual(['OPEN','WAITING_CUSTOMER','WAITING_SELLER','UNDER_REVIEW','RESOLVED','REJECTED','CLOSED']);
   expect(Object.keys(RETURN_STATUS_LABEL)).toHaveLength(9);
   expect(REFUND_STATUS_LABEL.APPROVED).toContain('بانتظار تنفيذ');
   expect(ratingLabel(null,0)).toContain('لا مراجعات');
   expect(ratingLabel(4.5,2)).toContain('موثقة الشراء');
   expect(stars(5)).toBe('★★★★★');});
 it('سطر رسم التوصيل يوضح الحد والتجريبي وغياب القاعدة',()=>{
   expect(deliveryFeeLine(null)).toContain('قاعدة رسم نشطة');
   expect(deliveryFeeLine({chargedFeeYer:0,freeThresholdYer:50000,isDemo:true,explanationAr:'قاعدة محافظة'})).toContain('مجاني');
   expect(deliveryFeeLine({chargedFeeYer:1000,freeThresholdYer:null,isDemo:false,explanationAr:null})).toContain('بلا حد');});
});

describe('اكتشاف (الدفعة 17)',()=>{
 it('روابط نظيفة بالـslug وفلاتر موقع وتقييم في الاستعلام',()=>{
   expect(productPath({id:'prod-x',slug:'yemeni-coffee'})).toBe('/products/yemeni-coffee');
   expect(productPath({id:'prod-x'})).toBe('/products/prod-x');
   expect(storePath({id:'s1',slug:'alnoor-demo'})).toBe('/stores/alnoor-demo');
   const q=buildProductsQuery({governorateCode:'sanaa-city',districtCode:'al-sabeen',minRating:'4',sort:'rating_desc'});
   expect(q).toContain('governorateCode=sanaa-city');
   expect(q).toContain('districtCode=al-sabeen');
   expect(q).toContain('minRating=4');
   expect(q).toContain('sort=rating_desc');});
 it('حد المقارنة 4 وخصائص موحدة',()=>{
   expect(toggleCompareIds(['a','b','c','d'],'e').error).toContain('ممتلئة');
   expect(toggleCompareIds(['a','b'],'a').ids).toEqual(['b']);
   expect(toggleCompareIds(['a'],'b').ids).toEqual(['a','b']);
   const keys=compareAttributeKeys([
     {available:true,productId:'1',nameAr:'أ',savedAt:'',variants:[{nameAr:'v',attributes:{الوزن:'1كجم',اللون:'أحمر'},stock:1,unitPriceYer:1}]},
     {available:true,productId:'2',nameAr:'ب',savedAt:'',variants:[{nameAr:'v',attributes:{الحجم:'كبير'},stock:1,unitPriceYer:1}]}]);
   expect(keys).toHaveLength(3);});
});

import { availableCouponLabel, type AvailableCoupon } from './logic';
import { ACCOUNT_STATUS_LABEL, exportStatusLabel, isValidOtpCode, sessionDeviceLabel } from './logic';
describe('عروض متاحة للعميل (الدفعة 19)', () => {
  const base: AvailableCoupon = {
    code: 'X10', titleAr: 'عرض', titleEn: 'Offer', discountType: 'percent',
    percentOff: 10, fixedDiscountYer: 0, maxDiscountYer: 5000,
    minSubtotalYer: 10000, firstOrderOnly: true, freeDelivery: true,
    discountBearer: 'platform', visibility: 'private', scopeSellerId: null,
    scopeCategoryId: 'cat-food', scopeProductId: null, usageLimitTotal: null,
    usageLimitPerCustomer: 1, redeemedCount: 0, isDemo: true,
    validUntil: '2027-01-01T00:00:00Z',
  };
  it('وصف عربي كامل بشروط العرض وخصوصيته وتجريبيته', () => {
    const label = availableCouponLabel(base);
    expect(label).toContain('خصم 10%');
    expect(label).toContain('توصيل مجاني');
    expect(label).toContain('تصنيف محدد');
    expect(label).toContain('أول طلب فقط');
    expect(label).toContain('عرض خاص لك');
    expect(label).toContain('تجريبي');
  });
});

import { pickupFeeExplanation } from './logic';

describe('customer return pickup (batch 20)', () => {
  it('pickup code passes only on the owner return paths', () => {
    const body = { data: { pickup: { pickupCode: '654321', codeHash: 'x' } } };
    expect(JSON.stringify(guardDeliveryOtp(body, 'customer/returns'))).toContain('654321');
    expect(JSON.stringify(guardDeliveryOtp(body, 'returns/r1/pickup'))).toContain('654321');
    expect(JSON.stringify(guardDeliveryOtp(body, 'orders'))).not.toContain('654321');
    expect(JSON.stringify(guardDeliveryOtp(body, 'customer/returns'))).not.toContain('codeHash');
  });
  it('fee explanation names bearer and settlement once', () => {
    const base = {
      amountYer: 1000, settlementStatus: 'cash_pending',
      collectedYer: 0, remainingYer: 1000,
    };
    expect(pickupFeeExplanation({ ...base, bearer: 'customer', settlementMethod: 'cash_at_pickup' }))
      .toContain('نقداً عند الاستلام');
    expect(pickupFeeExplanation({ ...base, bearer: 'customer', settlementMethod: 'deduct_from_refund' }))
      .toContain('يُخصم من استردادك مرة واحدة');
    expect(pickupFeeExplanation({ ...base, bearer: 'seller', settlementMethod: 'seller_payable' }))
      .toContain('لا تدفعه أنت');
    expect(pickupFeeExplanation({ ...base, amountYer: 0, bearer: 'customer', settlementMethod: 'no_fee' }))
      .toContain('لا رسم');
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

describe('reference regions cascade (batch 25)', () => {
  it('adds neighborhood filter to products query only when chosen', () => {
    const q = buildProductsQuery({
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      neighborhoodId: 'nbh-1',
    });
    expect(q).toContain('neighborhoodId=nbh-1');
    expect(buildProductsQuery({})).not.toContain('neighborhoodId');
  });
  it('carries neighborhood into seller application body only when chosen', () => {
    const base = {
      storeNameAr: 'متجر', storeNameEn: '', slug: 'store-x',
      governorateCode: 'sanaa-city', districtCode: 'al-tahrir',
      contactName: '', contactPhone: '771234567', descriptionAr: '',
      categoryId: 'cat-food',
    };
    expect(buildSellerApplicationBody({ ...base, neighborhoodId: 'nbh-1' })
      .neighborhoodId).toBe('nbh-1');
    expect(buildSellerApplicationBody(base).neighborhoodId).toBeUndefined();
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

describe('بحث وتصنيفات شجرية (الدفعة 38)',()=>{
  it('رابط تصنيف مباشر ووسم شجري بعدّ وتجريبي',()=>{
    expect(categoryPath({slug:'yemeni-coffee-honey'})).toBe('/categories/yemeni-coffee-honey');
    expect(categoryChipLabel({id:'c1',slug:'x',nameAr:'قهوة مختصة',nameEn:'',isDemo:true,depth:1,productCount:3})).toContain('↳');
    expect(categoryChipLabel({id:'c1',slug:'x',nameAr:'قهوة مختصة',nameEn:'',isDemo:true,depth:1,productCount:3})).toContain('تجريبي');
  });
  it('فصل تجريبي/حقيقي في استعلام المنتجات',()=>{
    expect(buildProductsQuery({dataScope:'real'})).toContain('dataScope=real');
    expect(buildProductsQuery({dataScope:'all'})).not.toContain('dataScope');
  });
});

describe('ولاء ونقاط المتجر (الدفعة 39)',()=>{
  const preview:LoyaltyCartPreview={appliesToYou:true,isEnabled:true,scope:'demo',isDemo:true,balancePoints:500,maxPoints:380,maxDiscountYer:3800,requestedPoints:0,discountYer:0,minRedeemPoints:100,redeemStepPoints:10,redeemYerPerPoint:10,maxRedeemPercent:20,balanceDemoPoints:500,balanceRealPoints:0,disclaimerAr:'تجريبي'};
  it('تلميح استبدال بحد أدنى وخطوة وسقف ورصيد',()=>{
    expect(loyaltyRedeemHint(200,preview)).toBeNull();
    expect(loyaltyRedeemHint(50,preview)).toContain('الحد الأدنى');
    expect(loyaltyRedeemHint(105,preview)).toContain('مضاعفات');
    expect(loyaltyRedeemHint(400,preview)).toContain('أقصى');
    expect(loyaltyRedeemHint(600,preview)).toContain('رصيدك');
    expect(loyaltyRedeemHint(200,{...preview,isEnabled:false})).toContain('معطّل');
    expect(loyaltyRedeemHint(200,{...preview,appliesToYou:false})).toContain('لا ينطبق');
  });
  it('جسم إتمام يحمل النقاط فقط عند طلبها ووسم تجريبي صريح',()=>{
    expect(buildCheckoutBody({addressId:'a1',paymentMethod:'cod',loyaltyPointsToRedeem:200})).toMatchObject({loyaltyPointsToRedeem:200});
    expect(buildCheckoutBody({addressId:'a1',paymentMethod:'cod'})).not.toHaveProperty('loyaltyPointsToRedeem');
    expect(loyaltyScopeLabel(true)).toContain('تجريبي');
    expect(LOYALTY_ENTRY_LABEL.admin_adjust).toContain('موثق');
  });
});

import{REFERRAL_STATUS_LABEL,isValidReferralCode,referralShareUrl,whatsAppReferralUrl}from'./logic';
describe('إحالات العميل (الدفعة 45)',()=>{
  it('رابط مشاركة وواتساب يحملان الرمز فقط بلا هاتف أو معرّف حساس',()=>{
    expect(referralShareUrl('YM-ABCDEFGHJK','https://shop.example/')).toBe('https://shop.example/?ref=YM-ABCDEFGHJK');
    const u=whatsAppReferralUrl('YM-ABCDEFGHJK','https://shop.example','جرّب المتجر');
    expect(u.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(u)).toContain('YM-ABCDEFGHJK');
    expect(decodeURIComponent(u)).not.toContain('+967');
  });
  it('صيغة رمز صارمة وحالات مجملة',()=>{
    expect(isValidReferralCode('YM-ABCDEFGHJK')).toBe(true);
    expect(isValidReferralCode('YM-7770000000')).toBe(false);
    expect(isValidReferralCode('YM-SHORT')).toBe(false);
    expect(REFERRAL_STATUS_LABEL.earned).toContain('مستحقة');
    expect(REFERRAL_STATUS_LABEL.reversed).toContain('عكسية');
  });
});

import{walletSpendHint,WALLET_ENTRY_LABEL,WALLET_TOPUP_LABEL,type WalletCartPreview}from'./logic';
describe('محفظة عميل نقدية (الدفعة 46)',()=>{
  const preview:WalletCartPreview={isEnabled:true,scope:'demo',isDemo:true,appliesToYou:true,availableYer:30000,availableDemoYer:30000,availableRealYer:0,heldDemoYer:0,heldRealYer:0,maxSpendPerOrderYer:100000,maxWalletYer:20000,requestedYer:0,amountDueEstimateYer:20000,disclaimerAr:'تجريبية موسومة'};
  it('جسم إتمام يحمل مبلغ المحفظة فقط عند طلبه',()=>{
    expect(buildCheckoutBody({addressId:'a1',paymentMethod:'cod',walletAmountYer:5000})).toEqual({addressId:'a1',paymentMethod:'cod',walletAmountYer:5000});
    expect(buildCheckoutBody({addressId:'a1',paymentMethod:'cod',walletAmountYer:0})).toEqual({addressId:'a1',paymentMethod:'cod'});
  });
  it('تلميح إنفاق إرشادي: معطّل/لا ينطبق/أقصى',()=>{
    expect(walletSpendHint(5000,preview)).toBeNull();
    expect(walletSpendHint(25000,preview)).toContain('أقصى');
    expect(walletSpendHint(5000,{...preview,isEnabled:false})).toContain('معطّلة');
    expect(walletSpendHint(5000,{...preview,appliesToYou:false})).toContain('لا ينطبق');
    expect(WALLET_ENTRY_LABEL.hold).toContain('حجز');
    expect(WALLET_TOPUP_LABEL.APPROVED).toContain('معتمد');
  });
});
