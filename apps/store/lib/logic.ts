import { dataText, dataTextFor, formatDateTime, formatYer, getCurrentLanguage, localeForLanguage, localizedLabels, translate, tt, type Language } from './i18n';
/** منطق واجهة العميل القابل للاختبار — أنواع مطابقة لعقود API الحالية. */
export interface Category{id:string;slug:string;nameAr:string; nameEn:string;isDemo:boolean;parentId?:string|null;status?:string;descriptionAr?:string; descriptionEn?: string | null;seoTitleAr?:string;seoDescriptionAr?:string;sellerSelectable?:boolean;depth?:number;pathAr?:string[];pathEn?:string[];childCount?:number;productCount?:number}
/** الدفعة 38: شفافية بحث ونتائج صفرية من API. */
export interface SearchMeta{query:string;normalizedQuery:string;dataScope:'all'|'demo'|'real';appliedSynonyms:{termAr:string;expansionAr:string}[];correctedQuery?:string;ranking:{sort:string;criteriaAr:string[]};zeroResult?:{messageAr:string;correctedQuery?:string;suggestions:Suggestion[];categories:Category[]}}
export const categoryPath=(c:Pick<Category,'slug'>)=>`/categories/${encodeURIComponent(c.slug)}`;
export const categoryChipLabel=(c:Category,language:Language=getCurrentLanguage())=>`${'↳ '.repeat(c.depth??0)}${dataTextFor(language,c.nameAr,c.nameEn)}${c.productCount!==undefined?` (${c.productCount})`:''}${c.isDemo?translate(language,'store.app.demo'):''}`;
/** الدفعة 55: إغلاق متجر مؤقت عام (نشط/مجدول) بلا إخفاء منتجات. */
export interface PublicSellerClosure{state:'scheduled'|'active';startsAt:string;endsAt:string;messageAr:string|null;messageEn:string|null;timezone:string}
export interface Seller{id:string;slug?:string;nameAr:string; nameEn:string;governorateCode:string;districtCode?:string;descriptionAr?:string; descriptionEn?: string | null;categoryId?:string;cityAr:string; cityEn:string;isDemo:boolean;closure?:PublicSellerClosure|null}
export interface Variant{id:string;isActive?:boolean;sku:string;nameAr:string; nameEn:string;priceDeltaYer:number;stock:number;attributes:Record<string,string>}
export interface Product{id:string;slug?:string;sku:string;categoryId:string;sellerId:string;nameAr:string; nameEn:string;descriptionAr:string; descriptionEn:string;priceYer:number;variants:Variant[];tags:string[];isDemo:boolean;ratingAverage?:number|null;ratingCount?:number;images:{id?:string;url?:string;variants?:{thumb:string;medium:string;large:string};storageKey?:string;altAr?:string;altEn?:string;isDemo:boolean}[];seller?:Seller;category?:Category;sellerClosure?:PublicSellerClosure|null}
export interface Governorate{code:string;nameAr:string; nameEn:string}
export interface District{code:string;governorateCode:string;nameAr:string; nameEn:string;isSample?:boolean}
export interface Neighborhood{id:string;code:string;governorateCode:string;districtCode:string;nameAr:string; nameEn:string;isSample?:boolean}
export interface User{id:string;phone:string;nameAr?:string; nameEn?: string | null;role:string;isDemo?:boolean}
export interface CartLine{productId:string;variantId:string;sellerId?:string;productNameAr?:string; productNameEn?: string | null;variantNameAr?:string; variantNameEn?: string | null;quantity:number;unitPriceAtAddYer:number;currentUnitPriceYer:number|null;priceChanged:boolean;availableStock:number|null;status:string;lineTotalYer:number;warnings:{code:string;messageAr:string;messageEn?:string}[];sellerNameAr?:string;sellerNameEn?:string;sellerClosure?:PublicSellerClosure|null}
export interface CartSummary{items:CartLine[];itemCount:number;totalQuantity:number;subtotalYer:number;discountYer:number;coupon?:{code:string;titleAr?:string|null; titleEn?: string | null;discountType?:string;percentOff:number;fixedDiscountYer?:number;maxDiscountYer?:number|null;minSubtotalYer?:number;eligibleSubtotalYer?:number;discountYer:number;freeDelivery?:boolean;discountBearer?:string;isDemo?:boolean};couponDeliveryDiscountYer?:number;loyaltyDiscountYer?:number;loyalty?:LoyaltyCartPreview;wallet?:WalletCartPreview;deliveryFeeEstimateYer:number|null;deliveryFee?:{ruleId:string;scope:string;baseFeeYer:number;chargedFeeYer:number;freeThresholdYer:number|null;isFree:boolean;isDemo:boolean;zoneNameAr:string|null; zoneNameEn?: string | null;explanationAr:string|null; explanationEn?: string | null}|null;deliveryAddressId?:string;totalEstimateYer:number;currency:'YER';canCheckout:boolean;checkoutBlockers:{code:string;messageAr:string;messageEn?:string}[];closedSellers?:{sellerId:string;sellerNameAr?:string;sellerNameEn?:string;closure:PublicSellerClosure}[];deliveryWindow?:{date:string;code:string;labelAr:string;labelEn:string;noteAr:string;noteEn:string}|null}
export interface Address{id:string;label?:string;recipientName:string;phone:string;governorateCode:string;districtCode:string;neighborhood?:string;neighborhoodId?:string;street:string;landmark?:string;notes?:string;isDefault:boolean;deliveryZoneId?:string|null}
export type OrderStatus='pending_confirmation'|'confirmed'|'preparing'|'out_for_delivery'|'delivered'|'cancelled';
export interface Order{id:string;orderNumber:string;status:OrderStatus;items:{id?:string;sellerId?:string;sellerNameAr?:string; sellerNameEn?: string | null;productId:string;variantId:string;productNameAr?:string; productNameEn?: string | null;variantNameAr?:string; variantNameEn?: string | null;quantity:number;unitPriceYer:number;lineTotalYer:number}[];subtotalYer:number;discountYer:number;loyaltyDiscountYer?:number;loyaltyPointsRedeemed?:number;couponCode?:string;deliveryFeeYer:number;deliveryFee?:{chargedFeeYer:number;baseFeeYer:number;freeThresholdYer:number|null;isFree:boolean;isDemo:boolean;zoneNameAr:string|null; zoneNameEn?: string | null;explanationAr:string|null; explanationEn?: string | null};totalYer:number;currency:'YER';governorateCode:string;districtCode:string;address:string;createdAt:string;paymentMethod?:PaymentMethod;paymentId?:string;paymentStatus?:PaymentStatus;walletPaidYer?:number;amountDueYer?:number;wallet?:{scope:string;isDemo:boolean};notes?:string;deliveryNoteUpdatedAt?:string|null;deliveryRetryPreference?:string|null;deliveryRetryNote?:string|null;deliveryRetryUpdatedAt?:string|null;meetingPointNote?:string|null;meetingPointUpdatedAt?:string|null;customerReady?:boolean;customerReadyAt?:string|null;waitRequestMinutes?:number|null;waitRequestNote?:string|null;waitRequestUpdatedAt?:string|null;addressCorrectionCount?:number;addressCorrectionUpdatedAt?:string|null;addressCorrectionLandmark?:string|null;receiptCondition?:string|null;receiptConditionNote?:string|null;receiptConditionAt?:string|null;receiptConditionTaskId?:string|null;codTenderedYer?:number|null;codChangeYer?:number|null;codAmountDueSnapshotYer?:number|null;codChangeRequestedAt?:string|null;giftMessage?:string|null;giftHidePrices?:boolean;giftMessageUpdatedAt?:string|null;substitutionPreference?:string|null;substitutionPreferenceUpdatedAt?:string|null;contactChannelPreference?:string|null;contactChannelPreferenceUpdatedAt?:string|null;preparationDelays?:Array<{suborderNumber:string;minutes:number;reasonCode:string;count:number;updatedAt:string|null}>;deliveryWindow?:{date:string;code:string;labelAr:string;labelEn:string;noteAr:string;noteEn:string}}
export interface Tracking{orderId:string;orderNumber:string;orderStatus:OrderStatus;paymentMethod?:PaymentMethod;paymentStatus?:PaymentStatus|null;totalYer:number;currency:'YER';timeline:{status:string;at:string}[];shipment:null|{status:string;assignmentStatus:string;driverDisplayName?:string;statusTimestamps:Record<string,string>;codDueYer:number;codCollectedYer:number;codOutstandingYer:number;arrivalEtaMinutes?:number|null;arrivalEtaUpdatedAt?:string|null;driverRating?:number|null;driverRatingTags?:string[];driverRatingAt?:string|null;deliveryOtp?:string}}
export interface NotificationItem{id:string;type:string;titleAr:string; titleEn?: string | null;orderId?:string;orderNumber?:string;readAt?:string;createdAt:string}
export interface CouponStatus{code:string;percentOff:number;maxDiscountYer:number;minSubtotalYer:number;eligible:boolean;alreadyUsed:boolean;hasPreviousOrders:boolean;messageAr:string}

export const ORDER_LABEL:Record<OrderStatus,string>=localizedLabels({pending_confirmation:'store.invoices.pending-confirmation',confirmed:'store.invoices.confirmed',preparing:'store.invoices.preparing',out_for_delivery:'store.invoices.out-for-delivery',delivered:'store.invoices.delivered',cancelled:'store.invoices.cancelled'});
export const SHIPMENT_LABEL:Record<string,string>=localizedLabels({assigned:'store.labels.courier-assigned',picked_up:'store.labels.courier-picked-it-up',on_the_way:'store.labels.on-its-way-to-you',arrived:'store.labels.courier-arrived',delivered:'store.invoices.delivered',delivery_failed:'store.labels.delivery-failed',returned:'store.labels.shipment-returned'});
/** مبلغ ريال بتنسيق لغة العرض (الدفعة 47) دون تغيير القيمة. */
export const yer=(n:number,language?:Language)=>formatYer(n,language);
/** تاريخ ووقت عدن بتنسيق لغة العرض (الدفعة 47) دون تغيير القيمة. */
export const dateTime=(iso:string,language?:Language)=>formatDateTime(iso,language);
/** الدفعة 55: نص تنبيه إغلاق متجر مؤقت بلغة العرض وfallback رسالة. */
export function closureNoticeText(closure:PublicSellerClosure|null|undefined,language:Language=getCurrentLanguage()):string{
  if(!closure)return '';
  const message=dataTextFor(language,closure.messageAr,closure.messageEn);
  const base=closure.state==='active'
    ? translate(language,'store.closure.closedUntil',{v0:dateTime(closure.endsAt,language)})
    : translate(language,'store.closure.scheduledWindow',{v0:dateTime(closure.startsAt,language),v1:dateTime(closure.endsAt,language)});
  return message?`${base} — ${message}`:base;
}
export const variantPrice=(p:Product,v:Variant)=>p.priceYer+v.priceDeltaYer;
export const purchasableVariants=(p:Product)=>p.variants.filter(v=>v.isActive!==false&&v.stock>0&&variantPrice(p,v)>0);
export const minPriceYer=(p:Product)=>{const vs=purchasableVariants(p);return vs.length?Math.min(...vs.map(v=>variantPrice(p,v))):null};
export const totalStock=(p:Product)=>p.variants.filter(v=>v.isActive!==false).reduce((s,v)=>s+Math.max(0,v.stock),0);
export const stockLabel=(p:Product,language:Language=getCurrentLanguage())=>{const t=totalStock(p);return t===0?translate(language,'store.labels.out-of-stock'):t<=5?translate(language,'store.labels.only-left',{v0:String(t)}):translate(language,'store.app.in-stock-2')};
export function whatsAppShareUrl(product:Product,origin:string):string{
  const price=minPriceYer(product);
  const text=`${dataText(product.nameAr,product.nameEn)}${price!==null?` — ${yer(price)}`:''}\n${origin.replace(/\/$/,'')}/products/${encodeURIComponent(product.id)}`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
export const productUrl=(id:string,origin:string)=>`${origin.replace(/\/$/,'')}/products/${encodeURIComponent(id)}`;
/** رابط منتج نظيف بالـslug إن وجد (الدفعة 17). */
export const productPath=(p:Pick<Product,'id'|'slug'>)=>`/products/${encodeURIComponent(p.slug??p.id)}`;
export const storePath=(s:Pick<Seller,'id'|'slug'>)=>`/stores/${encodeURIComponent(s.slug??s.id)}`;
/** الإلغاء من العميل قبل الخروج للتوصيل فقط (الـAPI يفرضه أيضاً). */
export const canCancelOrder=(s:OrderStatus)=>s==='pending_confirmation'||s==='confirmed'||s==='preparing';
export const TRACKING_STEPS=['pending_confirmation','confirmed','preparing','out_for_delivery','delivered'] as const;
export function trackingStepIndex(status:OrderStatus):number{const i=(TRACKING_STEPS as readonly string[]).indexOf(status);return i<0?0:i}
export function apiErrorMessage(body:unknown,fallback=tt('store.labels.an-unexpected-error-occurred-please-try')):string{
  if(body&&typeof body==='object'){const b=body as Record<string,unknown>;const inner=(b.message&&typeof b.message==='object'?b.message:b) as Record<string,unknown>;
    if(typeof inner.messageAr==='string')return inner.messageAr;
    if(typeof b.messageAr==='string')return b.messageAr;
    if(typeof b.message==='string')return b.message;}
  return fallback;
}
/**
 * دفاع إضافي في BFF المتجر: رمز تسليم العميل يمر فقط في مسار تتبع صاحب
 * الطلب (الـAPI يعزل غيره بـ404)؛ يُحذف من أي استجابة أخرى.
 */
export function guardDeliveryOtp<T>(value:T,path:string):T{
  const isTracking=/^orders\/[^/]+\/tracking$/.test(path);
  const isOwnPickup=path==='customer/returns'||/^customer\/returns\/[^/]+$/.test(path)
    ||/^returns\/[^/]+\/pickup$/.test(path)
    ||/^customer\/return-pickups\/[^/]+\/regenerate-code$/.test(path);
  const strip=(v:unknown):unknown=>{
    if(Array.isArray(v))return v.map(strip);
    if(v&&typeof v==='object'){const out:Record<string,unknown>={};
      for(const[k,val]of Object.entries(v as Record<string,unknown>)){
        if(k==='deliveryOtpHash'||k==='deliveryOtpPlainForCustomer')continue;
        if(k==='deliveryOtp'&&!isTracking)continue;
        if(k==='codeHash'||k==='codeCipher')continue;
        if(k==='pickupCode'&&!isOwnPickup)continue;
        out[k]=strip(val);}
      return out;}
    return v;};
  return strip(value) as T;
}
export function buildProductsQuery(f:{q?:string;categoryId?:string;sellerId?:string;governorateCode?:string;districtCode?:string;neighborhoodId?:string;minRating?:string;minPriceYer?:string;maxPriceYer?:string;inStockOnly?:boolean;dataScope?:string;sort?:string;page?:number;pageSize?:number}):string{
  const p=new URLSearchParams();
  if(f.q?.trim())p.set('q',f.q.trim());
  if(f.categoryId)p.set('categoryId',f.categoryId);
  if(f.sellerId)p.set('sellerId',f.sellerId);
  if(f.governorateCode)p.set('governorateCode',f.governorateCode);
  if(f.districtCode)p.set('districtCode',f.districtCode);
  if(f.neighborhoodId)p.set('neighborhoodId',f.neighborhoodId);
  if(f.minRating)p.set('minRating',f.minRating);
  if(f.minPriceYer)p.set('minPriceYer',f.minPriceYer);
  if(f.maxPriceYer)p.set('maxPriceYer',f.maxPriceYer);
  if(f.inStockOnly)p.set('inStockOnly','true');
  if(f.dataScope&&f.dataScope!=='all')p.set('dataScope',f.dataScope);
  if(f.sort)p.set('sort',f.sort);
  p.set('page',String(f.page??1));p.set('pageSize',String(f.pageSize??12));
  return p.toString();
}

/** طلب الانضمام كبائع (تسجيل ذاتي ثم اعتماد الإدارة) — مطابق لعقد API. */
export type SellerApplicationStatus='pending'|'approved'|'rejected'|'suspended';
export interface SellerApplication{id:string;userId:string;storeNameAr:string; storeNameEn:string|null;slug:string;governorateCode:string;districtCode:string;neighborhoodId?:string|null;contactName:string|null;contactPhone:string;descriptionAr:string|null; descriptionEn:string|null;categoryId:string|null;status:SellerApplicationStatus;sellerId:string|null;decisionReasonAr:string|null; decisionReasonEn:string|null;reviewedAt:string|null;createdAt:string;updatedAt:string;audit?:{action:string;actorRole:string;fromStatus:string|null;toStatus:string;reasonAr:string|null;at:string}[]}
export const SELLER_APPLICATION_LABEL:Record<SellerApplicationStatus,string>=localizedLabels({pending:'store.labels.pending-admin-review',approved:'store.labels.accepted-you-are-a-seller-now',rejected:'store.labels.rejected',suspended:'store.labels.suspended-by-admin'});
/** رابط المتجر: حروف إنجليزية صغيرة وأرقام وشرطات مفردة بين المقاطع فقط. */
export const isValidSellerSlug=(slug:string)=>/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug.trim());
/** هاتف جوال يمني: 9 أرقام تبدأ 70/71/73/77/78، مع أو دون مفتاح +967. */
export function isValidYemeniPhone(phone:string):boolean{
  const digits=phone.replace(/[\s-]/g,'').replace(/^\+/,'');
  const local=digits.startsWith('00967')?digits.slice(5):digits.startsWith('967')&&digits.length===12?digits.slice(3):digits;
  return /^7[01378]\d{7}$/.test(local);
}
/** النموذج يظهر فقط بلا طلب سابق أو بعد رفض؛ بقية الحالات عرض حالة فقط. */
export const canApplyAsSeller=(status:SellerApplicationStatus|null|undefined)=>!status||status==='rejected';
export interface SellerApplicationForm{storeNameAr:string; storeNameEn:string;slug:string;governorateCode:string;districtCode:string;neighborhoodId?:string;contactName:string;contactPhone:string;descriptionAr:string; descriptionEn?: string | null;categoryId:string}
/** جسم الإرسال: قصّ الفراغات وحذف الاختياري الفارغ بدل إرساله نصاً خالياً. */
export function buildSellerApplicationBody(f:SellerApplicationForm):Record<string,string>{
  const body:Record<string,string>={storeNameAr:f.storeNameAr.trim(),slug:f.slug.trim(),governorateCode:f.governorateCode,districtCode:f.districtCode,contactPhone:f.contactPhone.trim(),categoryId:f.categoryId};
  if(f.storeNameEn.trim())body.storeNameEn=f.storeNameEn.trim();
  if(f.contactName.trim())body.contactName=f.contactName.trim();
  if(f.descriptionAr.trim())body.descriptionAr=f.descriptionAr.trim();
  if(f.neighborhoodId)body.neighborhoodId=f.neighborhoodId;
  return body;
}

/** رابط صورة موقّع من API يمر عبر BFF المتجر؛ الخارجي كما هو. */
export function imageSrc(url?:string):string|undefined{if(!url)return undefined;return url.startsWith('/product-images/')?`/api${url}`:url}
export function productImageSrc(image:Product['images'][number],variant:'thumb'|'medium'|'large'|'original'='medium'):string|undefined{return imageSrc(variant==='original'?image.url:image.variants?.[variant]??image.url)}

/** الدفعة 11: دفع تحويل يدوي بإيصال واعتماد إدارة بجانب COD. */
export type PaymentMethod='cod'|'manual_transfer';
export type PaymentStatus='PENDING_PAYMENT'|'RECEIPT_SUBMITTED'|'UNDER_REVIEW'|'APPROVED'|'REJECTED'|'EXPIRED'|'REFUND_PENDING'|'REFUNDED';
export const PAYMENT_METHOD_LABEL:Record<PaymentMethod,string>=localizedLabels({cod:'store.app.cash-on-delivery-2',manual_transfer:'store.app.manual-transfer-with-receipt'});
export const PAYMENT_STATUS_LABEL:Record<PaymentStatus,string>=localizedLabels({PENDING_PAYMENT:'store.labels.pending-transfer-and-receipt-upload',RECEIPT_SUBMITTED:'store.labels.receipt-received-pending-review',UNDER_REVIEW:'store.labels.under-admin-review',APPROVED:'store.labels.payment-approved',REJECTED:'store.labels.receipt-rejected-resubmit',EXPIRED:'store.labels.payment-deadline-expired',REFUND_PENDING:'store.labels.refund-due-being-executed',REFUNDED:'store.labels.amount-refunded'});
export const paymentStatusHint=(s:PaymentStatus):string=>({
 PENDING_PAYMENT:tt('store.labels.transfer-the-exact-amount-to-the'),
 RECEIPT_SUBMITTED:tt('store.labels.your-receipt-reached-admin-and-is'),
 UNDER_REVIEW:tt('store.labels.admin-is-reviewing-your-receipt-now'),
 APPROVED:tt('store.labels.your-payment-was-approved-your-order'),
 REJECTED:tt('store.labels.the-receipt-was-rejected-for-the'),
 EXPIRED:tt('store.labels.the-payment-deadline-expired-so-the'),
 REFUND_PENDING:tt('store.labels.the-order-was-cancelled-after-payment'),
 REFUNDED:tt('store.labels.your-refund-was-executed-with-a'),
}[s]);
export interface TransferAccount{id:string;code:string;providerNameAr:string; providerNameEn:string|null;accountHolderName:string;accountNumberDisplay:string;instructionsAr:string; instructionsEn:string|null;isActive:boolean;isDemo:boolean;sortOrder:number;createdAt?:string;updatedAt?:string}
export interface PaymentInstructions{accountId:string|null;code:string;providerNameAr:string; providerNameEn:string|null;accountHolderName:string;accountNumberDisplay:string;instructionsAr:string; instructionsEn:string|null;isDemo:boolean}
export interface PaymentReceipt{id:string;attemptNumber:number;status:string;declaredAmountYer:number;senderName?:string;transferReference?:string;mimeType?:string;sizeBytes?:number;width?:number;height?:number;url?:string;uploadedAt?:string;rejectionReason?:string;createdAt:string}
export const RECEIPT_STATUS_LABEL:Record<string,string>=localizedLabels({pending_upload:'store.labels.upload-intent-not-completed',uploaded:'store.labels.submitted-for-review',rejected:'store.labels.rejected',superseded:'store.labels.replaced-by-a-newer-attempt',scan_rejected:'store.labels.rejected-by-file-check',expired_intent:'store.labels.upload-intent-expired'});
export interface OrderPayment{id:string;orderId:string;orderNumber:string;orderStatus:OrderStatus;method:PaymentMethod;status:PaymentStatus;amountYer:number;currency:'YER';declaredAmountYer:number|null;amountMatches:boolean|null;senderName?:string;transferReference?:string;instructions:PaymentInstructions;currentReceiptId:string|null;receipts:PaymentReceipt[];attemptsUsed:number;maxAttempts:number;canSubmitReceipt:boolean;expiresAt:string;submittedAt?:string;reviewedAt?:string;rejectionReason?:string;refundReason?:string;refundReference?:string;refundedAt?:string;auditLog:{id:string;action:string;actorRole:string;fromStatus:string|null;toStatus:string;reason?:string;at:string}[];createdAt:string;updatedAt:string}
/** رابط إيصال موقّع قصير يمر عبر BFF المتجر؛ لا مفاتيح تخزين في الواجهة. */
export function receiptSrc(url?:string):string|undefined{if(!url)return undefined;return url.startsWith('/payment-receipts/')?`/api${url}`:url}
export const MAX_RECEIPT_BYTES=5*1024*1024;
export const RECEIPT_MIME_TYPES=['image/jpeg','image/png','image/webp'] as const;
/** فحص واجهة أولي فقط؛ الخادم يفحص التوقيع والبنية ويعيد الترميز. */
export function validateReceiptFile(f:{size:number;type:string}):string|null{
 if(f.size<=0)return tt('store.labels.the-file-is-empty-choose-a');
 if(f.size>MAX_RECEIPT_BYTES)return tt('store.labels.receipt-size-is-larger-than-5');
 if(!(RECEIPT_MIME_TYPES as readonly string[]).includes(f.type))return tt('store.labels.the-receipt-must-be-a-jpeg');
 return null;
}
export interface CheckoutChoice{addressId:string;paymentMethod:PaymentMethod;transferAccountId?:string;couponCode?:string;notes?:string;loyaltyPointsToRedeem?:number;walletAmountYer?:number;deliveryWindow?:{date:string;code:string}}
/** جسم إتمام: حساب التحويل يرسل فقط مع التحويل اليدوي. */
export function buildCheckoutBody(c:CheckoutChoice):Record<string,unknown>{
 const body:Record<string,unknown>={addressId:c.addressId,paymentMethod:c.paymentMethod};
 if(c.deliveryWindow)body.deliveryWindow=c.deliveryWindow;
 if(c.loyaltyPointsToRedeem&&c.loyaltyPointsToRedeem>0)body.loyaltyPointsToRedeem=c.loyaltyPointsToRedeem;
 if(c.walletAmountYer&&c.walletAmountYer>0)body.walletAmountYer=c.walletAmountYer;
 if(c.paymentMethod==='manual_transfer'&&c.transferAccountId)body.transferAccountId=c.transferAccountId;
 if(c.couponCode?.trim())body.couponCode=c.couponCode.trim();
 if(c.notes?.trim())body.notes=c.notes.trim();
 return body;
}
/** التحويل اليدوي بلا حساب نشط لا يُختار؛ COD يبقى متاحاً. */
export const canChooseManualTransfer=(accounts:TransferAccount[])=>accounts.some(a=>a.isActive);

/** الدفعة 13: ما بعد البيع — مراجعات ومنازعات وإرجاعات واستردادات. */
export interface Review{id:string;sellerReply?:{text:string;repliedAt:string|null;editedCount:number}|null;helpfulCount?:number;productId:string;productNameAr?:string; productNameEn?: string | null;sellerId:string;orderId?:string;rating:number;comment?:string|null;status:string;editedCount?:number;verifiedPurchase?:boolean;createdAt:string}
export interface ProductReviews{sort?:string;ratingAverage:number|null;ratingCount:number;reviews:Review[]}
export interface AfterSalesPolicy{disputeWindowDays:number;returnWindowDays:number;sellerResponseHours:number;excludedCategoryIds:string[];excludedProductIds:string[]}
export interface CaseMessage{id:string;authorRole:string;kind:string;body:string;createdAt:string}
export interface EvidenceItem{id:string;uploaderRole:string;mimeType?:string;url?:string;uploadedAt?:string}
export interface Dispute{id:string;orderId:string;orderNumber:string;sellerId:string;sellerNameAr?:string; sellerNameEn?: string | null;category:string;reason:string;description:string;claimedAmountYer?:number|null;status:string;frozenYer:number;responseDueAt?:string;responseOverdue?:boolean;outcome?:string|null;decisionReason?:string|null;items:{orderItemId:string;productId:string;productNameAr?:string; productNameEn?: string | null;quantity:number;lineTotalYer:number}[];messages?:CaseMessage[];evidence?:EvidenceItem[];refunds?:Refund[];pickup?:CustomerReturnPickup|null;pickupFee?:CustomerReturnPickup['pickupFee']|null;createdAt:string}
export interface ReturnRequest{id:string;orderId:string;orderNumber:string;sellerId:string;sellerNameAr?:string; sellerNameEn?: string | null;reasonCategory:string;description:string;status:string;totalYer:number;items:{id:string;orderItemId:string;productId:string;productNameAr?:string; productNameEn?: string | null;quantity:number;lineAmountYer:number;inspectionStatus?:string|null;receivedQuantity?:number|null;restockedQuantity?:number}[];evidence?:EvidenceItem[];refunds?:Refund[];pickup?:CustomerReturnPickup|null;pickupFee?:CustomerReturnPickup['pickupFee']|null;createdAt:string}
export interface Refund{id:string;orderId:string;orderNumber:string;sellerId:string;amountYer:number;status:string;paymentMethod:string;executionMethod?:string|null;executionReference?:string|null;executedAt?:string|null;createdAt:string}
export const DISPUTE_STATUS_LABEL:Record<string,string>=localizedLabels({OPEN:'store.labels.open',WAITING_CUSTOMER:'store.labels.waiting-for-your-reply',WAITING_SELLER:'store.labels.waiting-for-the-seller-s-reply',UNDER_REVIEW:'store.labels.under-admin-review',RESOLVED:'store.labels.resolved',REJECTED:'store.labels.rejected-2',CLOSED:'store.labels.closed'});
export const DISPUTE_CATEGORY_LABEL:Record<string,string>=localizedLabels({damaged:'store.labels.damaged-product',not_as_described:'store.labels.not-as-described',missing_item:'store.labels.missing-item',not_delivered:'store.labels.not-delivered',payment:'store.labels.payment-problem',delivery:'store.labels.delivery-problem'});
export const RETURN_STATUS_LABEL:Record<string,string>=localizedLabels({REQUESTED:'store.labels.requested',APPROVED:'store.labels.accepted',REJECTED:'store.labels.rejected',PICKUP_PENDING:'store.labels.waiting-for-driver-pickup',PICKED_UP:'store.labels.driver-collected-it-from-you',RECEIVED:'store.labels.arrived-for-inspection',INSPECTED:'store.labels.inspected',COMPLETED:'store.labels.completed',CANCELLED:'store.invoices.cancelled'});
export const RETURN_REASON_LABEL:Record<string,string>=localizedLabels({damaged:'store.labels.damaged',not_as_described:'store.labels.not-as-described',missing_item:'store.labels.missing',wrong_item:'store.labels.wrong-item',changed_mind:'store.labels.changed-my-mind',other:'store.labels.another-reason'});
export const REFUND_STATUS_LABEL:Record<string,string>=localizedLabels({PENDING_APPROVAL:'store.labels.pending-admin-approval',APPROVED:'store.labels.approved-pending-refund-execution',EXECUTED:'store.labels.refund-executed',REJECTED:'store.labels.rejected',CANCELLED:'store.invoices.cancelled'});
export const stars=(rating:number)=>'★'.repeat(Math.max(0,Math.min(5,rating)))+'☆'.repeat(5-Math.max(0,Math.min(5,rating)));
export const ratingLabel=(avg:number|null,count:number,language:Language=getCurrentLanguage())=>count===0||avg===null?translate(language,'store.labels.no-published-reviews-yet'):translate(language,'store.labels.of-5-verified-purchase-reviews',{v0:String(avg.toFixed(1)),v1:String(count)});

/** الدفعة 15: سطر رسم التوصيل للعميل قبل الإتمام وفي فاتورة الطلب. */
export function deliveryFeeLine(fee:{chargedFeeYer:number;freeThresholdYer:number|null;isDemo:boolean;explanationAr:string|null; explanationEn?: string | null}|null|undefined):string{
  if(!fee)return tt('store.labels.delivery-fee-is-calculated-after-choosing');
  const base=fee.chargedFeeYer===0?tt('store.labels.delivery-is-free'):tt('store.labels.delivery-fee',{v0:String(yer(fee.chargedFeeYer))});
  const threshold=fee.freeThresholdYer!==null?tt('store.labels.free-at-or-more-after-discount',{v0:String(yer(fee.freeThresholdYer))}):tt('store.labels.no-free-delivery-threshold');
  const demo=fee.isDemo?tt('store.labels.labelled-demo-rule-for-local-testing'):'';
  const explanation=dataText(fee.explanationAr,fee.explanationEn);
  return `${base}${threshold}${demo}${explanation?` — ${explanation}`:''}`;
}


/** الدفعة 17: اكتشاف — اقتراحات ومفضلة ومقارنة وصفحة متجر. */
export interface Suggestion{type:'product'|'category'|'seller';id:string;slug?:string;nameAr:string; nameEn?:string;minPriceYer?:number|null;isDemo:boolean;matchedVia?:'direct'|'synonym'|'correction';matchedTermAr?:string;closure?:PublicSellerClosure|null}
export interface SavedItem{available:boolean;productId:string;slug?:string;nameAr:string; nameEn?: string | null;minPriceYer?:number|null;totalStock?:number;inStock?:boolean;isDemo?:boolean;ratingAverage?:number|null;ratingCount?:number;priceSnapshotYer?:number|null;imageUrl?:string;seller?:{id:string;slug?:string;nameAr:string; nameEn?: string | null;cityAr:string; cityEn?: string | null;isDemo:boolean;closure?:PublicSellerClosure|null};descriptionAr?:string; descriptionEn?: string | null;categoryId?:string;variants?:{nameAr:string; nameEn?: string | null;attributes:Record<string,string>;stock:number;unitPriceYer:number}[];savedAt:string}
export interface Storefront{seller:Seller;productCount:number;followerCount:number;ratingAverage:number|null;ratingCount:number;categoryIds:string[]}
/** الدفعة 60: متابعة متجر — عدد مجمل فقط بلا هويات متابعين. */
export interface StoreFollowItem{available:boolean;sellerId:string;slug?:string;nameAr:string;nameEn?:string|null;cityAr?:string;cityEn?:string|null;isDemo?:boolean;closure?:PublicSellerClosure|null;followerCount:number|null;notificationsMuted?:boolean;followedAt:string}
export interface StoreFollowsOverview{items:StoreFollowItem[];max:number}
export interface StoreFollowState{sellerId:string;slug?:string;following:boolean;alreadyFollowing?:boolean;alreadyUnfollowed?:boolean;notificationsMuted?:boolean;followerCount:number|null;max:number}
export interface SavedSearchItem{id:string;name:string;query:string;categoryId:string|null;categoryNameAr:string|null;categoryNameEn:string|null;governorateCode:string|null;governorateNameAr:string|null;governorateNameEn:string|null;districtCode:string|null;districtNameAr:string|null;districtNameEn:string|null;minPriceYer:number|null;maxPriceYer:number|null;minRating:number|null;inStockOnly:boolean;isActive:boolean;alertCount:number;lastAlertedAt:string|null;version:number;createdAt:string;updatedAt:string}
export interface SavedSearchesOverview{items:SavedSearchItem[];max:number;limits:{nameMaxLength:number;queryMaxLength:number};noteAr:string;noteEn:string}
export interface SavedSearchForm{name:string;query:string;categoryId:string;governorateCode:string;districtCode:string;minPriceYer:string;maxPriceYer:string;minRating:string;inStockOnly:boolean}
/** الدفعة 67: جسم بحث محفوظ من نموذج الواجهة؛ فارغ = بلا فلتر (null صريح عند التعديل). */
export function buildSavedSearchBody(f:SavedSearchForm):Record<string,unknown>{
  const num=(v:string)=>v.trim()===''?null:Number(v);
  return{name:f.name.trim(),query:f.query.trim(),categoryId:f.categoryId||null,governorateCode:f.governorateCode||null,districtCode:f.governorateCode?(f.districtCode||null):null,minPriceYer:num(f.minPriceYer),maxPriceYer:num(f.maxPriceYer),minRating:num(f.minRating),inStockOnly:f.inStockOnly};
}
export const MAX_COMPARE_UI=4;
/** تبديل مقارنة محلياً للعرض الفوري؛ الخادم يفرض الحد والعزل فعلياً. */
export function toggleCompareIds(ids:string[],productId:string):{ids:string[];error?:string}{
  if(ids.includes(productId))return{ids:ids.filter(id=>id!==productId)};
  if(ids.length>=MAX_COMPARE_UI)return{ids,error:tt('store.labels.comparison-is-full-limit-products-remove',{v0:String(MAX_COMPARE_UI)})};
  return{ids:[...ids,productId]};
}
/** مفاتيح خصائص المقارنة الموحدة مرتبة عربياً. */
export function compareAttributeKeys(items:SavedItem[]):string[]{
  const keys=new Set<string>();
  for(const item of items)for(const v of item.variants??[])for(const k of Object.keys(v.attributes))keys.add(k);
  return[...keys].sort((a,b)=>a.localeCompare(b,localeForLanguage(getCurrentLanguage())));
}
export const sortOptions=()=>[['',tt('store.labels.closest-to-your-search')],['rating_desc',tt('store.labels.highest-rated')],['newest',tt('store.labels.newest')],['price_asc',tt('store.labels.price-low-to-high')],['price_desc',tt('store.labels.price-high-to-low')],['name',tt('store.labels.name')]] as const;


/** الدفعة 19: عروض متاحة للعميل (عامة + خاصة مستهدفة له وحده من الخادم). */
export interface AvailableCoupon{code:string;titleAr:string|null; titleEn:string|null;discountType:'percent'|'fixed'|'free_delivery';percentOff:number;fixedDiscountYer:number;maxDiscountYer:number|null;minSubtotalYer:number;firstOrderOnly:boolean;freeDelivery:boolean;discountBearer:'platform'|'seller';visibility:'public'|'private';scopeSellerId:string|null;scopeCategoryId:string|null;scopeProductId:string|null;usageLimitTotal:number|null;usageLimitPerCustomer:number|null;redeemedCount:number;isDemo:boolean;validUntil:string}
export function availableCouponLabel(c:AvailableCoupon):string{
 const base=c.discountType==='percent'?tt('store.labels.off',{v0:String(c.percentOff)}):c.discountType==='fixed'?tt('store.labels.off-2',{v0:String(yer(c.fixedDiscountYer))}):tt('store.labels.free-delivery');
 const ship=c.freeDelivery&&c.discountType!=='free_delivery'?tt('store.labels.free-delivery-2'):'';
 const cap=c.maxDiscountYer!==null&&c.discountType==='percent'?tt('store.labels.up-to',{v0:String(yer(c.maxDiscountYer))}):'';
 const min=c.minSubtotalYer>0?tt('store.labels.at-or-more-of-eligible-items',{v0:String(yer(c.minSubtotalYer))}):'';
 const scope=c.scopeProductId?tt('store.labels.on-a-specific-product'):c.scopeCategoryId?tt('store.labels.on-a-specific-category'):c.scopeSellerId?tt('store.labels.on-a-specific-store'):'';
 return `${base}${ship}${cap}${min}${scope}${c.firstOrderOnly?tt('store.labels.first-order-only'):''}${c.visibility==='private'?tt('store.labels.private-offer-for-you'):''}${c.isDemo?tt('store.app.demo'):''}`;
}

/** استلام الإرجاع ميدانياً للعميل (الدفعة 20): الرمز له وحده. */
export interface CustomerReturnPickup{
  id:string;status:string;attempt:number;
  scheduledFrom:string;scheduledTo:string;driverNameAr?:string;
  pickupCode?:string;codeAttempts?:number;codeMaxAttempts?:number;codeLocked?:boolean;
  pickupFee:{amountYer:number;bearer:string|null;settlementMethod:string|null;
    settlementStatus:string;collectedYer:number;remainingYer:number;noteAr?:string; noteEn?: string | null};
  handoverType?:string|null;
}
export const PICKUP_STATUS_LABEL:Record<string,string>=localizedLabels({assigned:'store.labels.driver-assigned-waiting-for-acceptance',accepted:'store.labels.driver-accepted-the-pickup-task',rejected:'store.labels.waiting-to-assign-another-driver',on_the_way:'store.labels.driver-is-on-the-way-to',arrived:'store.labels.driver-has-arrived',pickup_failed:'store.labels.pickup-failed-it-will-be-rescheduled',collected:'store.labels.driver-collected-the-return-from-you',delivered_to_inspection:'store.labels.return-delivered-for-inspection',cancelled:'store.labels.driver-assignment-cancelled'});
export function pickupFeeExplanation(fee:CustomerReturnPickup['pickupFee']):string{
  if(fee.amountYer===0)return tt('store.labels.no-pickup-fee-on-your-return');
  if(fee.bearer==='seller')return tt('store.labels.the-pickup-fee-is-on-the',{v0:String(yer(fee.amountYer))});
  if(fee.bearer==='platform')return tt('store.labels.the-pickup-fee-is-on-the-2',{v0:String(yer(fee.amountYer))});
  if(fee.settlementMethod==='deduct_from_refund'){
    return tt('store.labels.the-pickup-fee-is-on-you',{v0:String(yer(fee.amountYer))});
  }
  return tt('store.labels.the-pickup-fee-is-on-you-2',{v0:String(yer(fee.amountYer))});
}

/** الدفعة 22: دعم ومحادثات طلب (الفرض والخصوصية خادمياً). */
export const SUPPORT_STATUS_LABEL:Record<string,string>=localizedLabels({OPEN:'store.labels.open-2',WAITING_CUSTOMER:'store.labels.waiting-for-customer',WAITING_ADMIN:'store.labels.waiting-for-admin',WAITING_SELLER:'store.labels.waiting-for-seller',RESOLVED:'store.labels.resolved-2',CLOSED:'store.labels.closed-2'});
export const SUPPORT_CATEGORY_LABEL:Record<string,string>=localizedLabels({general:'store.labels.general',order:'store.afterSales.order',payment:'store.labels.payment',delivery:'store.labels.delivery',product:'store.app.product',account:'store.labels.account',other:'store.labels.other'});
export interface SupportAttachment{id:string;mimeType:string|null;sizeBytes:number|null;width:number|null;height:number|null;url:string;uploadedAt:string|null}
export interface SupportMessage{id:string;seq:number;authorRole:string;authorLabelAr:string;kind:string;body:string|null;hidden:boolean;hiddenAt:string|null;hiddenReason?:string|null;templateTitleAr?:string|null;attachments:SupportAttachment[];readBy:{role:string;readAt:string}[];createdAt:string}
export interface SupportConversation{
  id:string;subject:string;category:string;status:string;priority:string;
  orderId:string|null;orderNumber:string|null;
  order:{id:string;orderNumber:string;status:string;paymentMethod:string;totalYer?:number;currency:string;items:{orderItemId:string;productNameAr:string|null; productNameEn?: string | null;variantNameAr:string|null; variantNameEn?: string | null;sellerNameAr:string|null; sellerNameEn?: string | null;quantity:number;unitPriceYer:number;lineTotalYer:number}[]}|null;
  customer:{id?:string;nameAr?:string|null; nameEn?: string | null;phone?:string;isDemo?:boolean;labelAr?:string; labelEn?: string | null};
  invitedSeller:{id:string;nameAr:string; nameEn:string;status:string;isDemo:boolean}|null;
  assignedAdmin?:{id:string;nameAr:string|null; nameEn?: string | null;adminRole:string|null}|null;
  awaitingRole:string|null;responseDueAt:string|null;responseOverdue:boolean;
  escalated:boolean;escalatedAt?:string|null;escalationLevel?:number;
  lastMessageAt:string|null;lastMessageByRole:string|null;unreadCount:number;
  reopenedCount:number;resolvedAt:string|null;closedAt:string|null;
  createdAt:string;updatedAt:string;
  messages?:SupportMessage[];hasMoreMessages?:boolean;
  audit?:{id:string;action:string;actorRole:string;fromStatus:string|null;toStatus:string|null;reason:string|null;at:string}[];
}
export interface SupportTemplate{id:string;titleAr:string; titleEn?: string | null;bodyAr:string; bodyEn?: string | null;category:string|null;isActive:boolean;isDemo:boolean;sortOrder:number;version:number}
export interface SupportPolicy{adminResponseHours:number;customerResponseHours:number;sellerResponseHours:number;reopenWindowDays:number;maxOpenPerCustomer:number;messagesPerMinute:number;maxAttachmentsPerMessage:number;maxAttachmentsPerConversation:number;maxMessageChars:number;version:number}
export function buildSupportConversationsQuery(f:{status?:string;category?:string;q?:string;orderId?:string;sellerId?:string;escalated?:boolean;page?:number;pageSize?:number}):string{
  const p=new URLSearchParams();
  if(f.status)p.set('status',f.status);
  if(f.category)p.set('category',f.category);
  if(f.q?.trim())p.set('q',f.q.trim());
  if(f.orderId)p.set('orderId',f.orderId);
  if(f.sellerId)p.set('sellerId',f.sellerId);
  if(f.escalated)p.set('escalated','true');
  p.set('page',String(f.page??1));p.set('pageSize',String(f.pageSize??20));
  return p.toString();
}
export function supportWaitingLabel(c:Pick<SupportConversation,'status'|'responseOverdue'|'escalated'>):string{
  const base=SUPPORT_STATUS_LABEL[c.status]??c.status;
  if(c.escalated)return tt('store.labels.escalated-internally-for-exceeding-the-response',{v0:String(base)});
  if(c.responseOverdue)return tt('store.labels.exceeded-the-response-deadline',{v0:String(base)});
  return base;
}
export function validateSupportImage(file:{size:number;type:string}):string|null{
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))return tt('store.labels.allowed-images-are-jpeg-png-and');
  if(file.size<=0)return tt('store.labels.the-image-file-is-empty');
  if(file.size>5*1024*1024)return tt('store.labels.image-size-exceeds-5-mb');
  return null;
}

/** الدفعة 23: «جلستي وأماني» — جلسات وجهاز تقريبي وحالة حساب. */
export interface SessionFamily{familyId:string;deviceType:string;browser:string;os:string;ipPrefix:string|null;createdAt:string;lastSeenAt:string;idleExpiresAt:string;absoluteExpiresAt:string;isCurrent:boolean}
export interface SecurityOverview{accountStatus:string;phoneMasked:string;role:string;isDemo:boolean;deletionScheduledAt:string|null;deletionGraceDays:number;activeSessionFamilies:number;pendingPhoneChange:{id:string;newPhoneMasked:string;expiresAt:string}|null;exports:DataExportItem[];securityAlerts:{id:string;type:string;titleAr:string; titleEn?: string | null;readAt:string|null;createdAt:string}[];otpNoteAr:string}
export interface DataExportItem{id:string;format:string;status:string;sha256:string|null;sizeBytes:number|null;downloadCount:number;expiresAt:string;createdAt:string;storageNoteAr:string}
export const ACCOUNT_STATUS_LABEL:Record<string,string>=localizedLabels({active:'store.labels.active',deactivated:'store.loyalty.disabled',deletion_pending:'store.labels.pending-deletion',deleted:'store.labels.deleted'});
export const DEVICE_TYPE_LABEL:Record<string,string>=localizedLabels({mobile:'store.labels.mobile',tablet:'store.labels.tablet',desktop:'store.labels.desktop',unknown:'store.labels.unknown-device'});
export const sessionDeviceLabel=(s:SessionFamily):string=>`${DEVICE_TYPE_LABEL[s.deviceType]??s.deviceType} · ${s.browser} · ${s.os}${s.ipPrefix?tt('store.labels.network',{v0:String(s.ipPrefix)}):''}`;
export const isValidOtpCode=(code:string):boolean=>/^\d{6}$/.test(code.trim());
export const exportStatusLabel=(status:string):string=>({ready:tt('store.labels.ready-to-download'),expired:tt('store.labels.expired'),pending:tt('store.invoices.preparing'),failed:tt('store.labels.failed')}[status]??status);

/** الدفعة 24: مركز إشعارات وتفضيلات داخلية فقط (لا SMS/FCM). */
export const NOTIFICATION_CATEGORY_LABEL: Record<string, string> = localizedLabels({order:'store.labels.orders',payment:'store.labels.payment-money',delivery:'store.labels.delivery',seller:'store.labels.seller-store',support:'store.labels.support',security:'store.labels.security',inventory:'store.labels.inventory'});
export interface NotificationCenterItem {
  id: string; type: string; category: string; categoryLabelAr: string; categoryLabelEn?: string | null;
  priority: string; titleAr: string; titleEn: string; bodyAr?: string; bodyEn?: string | null;
  orderId?: string; orderNumber?: string; shipmentId?: string;
  linkPath: string | null; archivedAt: string | null;
  readAt?: string; createdAt: string;
}
export interface NotificationPreferences {
  mutedCategories: string[]; quietEnabled: boolean;
  quietStartMinute: number; quietEndMinute: number;
  quietStart: string; quietEnd: string; timezone: string;
  digestMode: string; digestHour: number;
  categories: { key: string; labelAr: string; labelEn?: string | null; mutable: boolean; muted: boolean }[];
  criticalNoteAr: string; channelNoteAr: string;
}
export function buildNotificationsQuery(input: {
  q?: string; category?: string; unreadOnly?: boolean;
  archived?: boolean; page?: number; pageSize?: number;
}): string {
  const params = new URLSearchParams();
  if (input.q?.trim()) params.set('q', input.q.trim());
  if (input.category) params.set('category', input.category);
  if (input.unreadOnly) params.set('unreadOnly', 'true');
  if (input.archived) params.set('archived', 'true');
  params.set('page', String(input.page ?? 1));
  params.set('pageSize', String(input.pageSize ?? 30));
  return params.toString();
}
/** الأمان لا يُكتم في الواجهة أيضاً؛ الفرض الحاسم خادمي. */
export function toggleMutedCategory(
  muted: string[], category: string,
): string[] {
  if (category === 'security') return muted;
  return muted.includes(category)
    ? muted.filter((c) => c !== category)
    : [...muted, category];
}
export function minuteToTime(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
export function timeToMinute(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

/** الدفعة 29: محتوى عربي مُدار وموافقات سياسات (الفرض خادمي). */
export interface PublicContent{slug:string;kind:string;consentType:string|null;audience:string;placement:string;sortOrder:number;isDemo:boolean;versionId:string;version:number;titleAr:string; titleEn:string|null;bodyHtmlAr:string;bodyTextAr:string;excerptAr:string|null;seo:{titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;canonicalPath:string};linkUrl:string|null;linkLabelAr:string|null;legalReviewRequired:boolean;publishedAt:string|null;updatedAt:string}
export interface ConsentState{type:'terms'|'privacy'|'marketing';slug:string;requiredForCheckout:boolean;legalReviewPending:boolean;currentVersionId:string|null;currentVersion:number|null;titleAr:string|null; titleEn?: string | null;granted:boolean;grantedAt:string|null}
export const CONTENT_KIND_LABEL:Record<string,string>=localizedLabels({page:'store.notifications.page',banner:'store.labels.banner',faq:'store.labels.faq',policy:'store.labels.policy'});
export const CONSENT_LABEL:Record<string,string>=localizedLabels({terms:'store.content.terms-conditions',privacy:'store.content.privacy-policy',marketing:'store.labels.marketing-consent-optional'});
export const contentPath=(slug:string)=>`/content/${encodeURIComponent(slug)}`;
export function missingRequiredConsents(consents:ConsentState[]):ConsentState[]{return consents.filter(c=>c.requiredForCheckout&&!c.granted)}
export function isSafeContentLink(url:string|null|undefined):boolean{
  if(!url)return false;
  if(/[\u0000-\u0020\u007f]/.test(url)||url.startsWith('//'))return false;
  if(/^(javascript|data|vbscript|file|blob):/i.test(url))return false;
  return /^https?:\/\/[^\s<>"']+$/i.test(url)||/^(mailto|tel):[^\s<>"']+$/i.test(url)||/^\/[^\s<>"']*$/.test(url)||/^#[A-Za-z0-9_-]*$/.test(url);
}
export function consentStatusLabel(c:ConsentState):string{
  if(c.legalReviewPending)return tt('store.labels.draft-needing-legal-review-unpublished-and');
  if(c.granted)return tt('store.labels.you-agreed-to-version',{v0:String(c.currentVersion)});
  if(c.requiredForCheckout)return tt('store.labels.your-agreement-to-version-is-required',{v0:String(c.currentVersion)});
  return tt('store.labels.you-have-not-agreed-yet-optional');
}


/** الدفعة 39: ولاء ونقاط — دفتر إلحاقي ورصيد مشتق، فصل تجريبي/حقيقي. */
export interface LoyaltyRulesView{isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;earnPerYer:number;redeemYerPerPoint:number;minRedeemPoints:number;redeemStepPoints:number;maxRedeemPercent:number;maxEarnPointsPerOrder:number;expiryDays:number;earnOnCod:boolean;earnOnManualTransfer:boolean;disclaimerAr:string; disclaimerEn?: string | null}
export interface LoyaltyCartPreview{appliesToYou:boolean;isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;balancePoints:number;maxPoints:number;maxDiscountYer:number;requestedPoints:number;discountYer:number;minRedeemPoints:number;redeemStepPoints:number;redeemYerPerPoint:number;maxRedeemPercent:number;balanceDemoPoints:number;balanceRealPoints:number;disclaimerAr:string; disclaimerEn?: string | null}
export interface LoyaltyWallet{rules:LoyaltyRulesView;appliesToYou:boolean;customerIsDemo:boolean;balanceDemoPoints:number;balanceRealPoints:number;balancePoints:number;expiringSoonPoints:number;nextExpiryAt:string|null;lots:{points:number;isDemo:boolean;expiresAt:string|null}[];noteAr:string; noteEn?: string | null}
export interface LoyaltyEntry{id:string;entryType:string;labelAr:string; labelEn?: string | null;points:number;scope:'demo'|'real';isDemo:boolean;orderId:string|null;orderNumber:string|null;discountYer:number|null;reason:string|null;expiresAt:string|null;createdAt:string}
export const LOYALTY_ENTRY_LABEL:Record<string,string>=localizedLabels({earn:'store.labels.earned-from-an-order',redeem:'store.labels.redeemed-at-checkout',expire:'store.labels.expiry',reversal:'store.labels.reversal-return',admin_adjust:'store.labels.documented-admin-adjustment'});
export const loyaltyScopeLabel=(isDemo:boolean)=>isDemo?tt('store.loyalty.labelled-demo'):tt('store.loyalty.real');
/** تحقق محلي إرشادي فقط؛ الحسم دائماً خادمياً عند المعاينة والإتمام. */
export function loyaltyRedeemHint(points:number,preview:LoyaltyCartPreview):string|null{
 if(!preview.isEnabled)return tt('store.labels.the-points-program-is-currently-disabled');
 if(!preview.appliesToYou)return tt('store.labels.the-program-s-current-scope-does');
 if(points<=0)return null;
 if(points<preview.minRedeemPoints)return tt('store.labels.minimum-redemption-is-points',{v0:String(preview.minRedeemPoints)});
 if(points%preview.redeemStepPoints!==0)return tt('store.labels.redemption-is-in-multiples-of-points',{v0:String(preview.redeemStepPoints)});
 if(points>preview.balancePoints)return tt('store.labels.your-balance-is-not-enough-for');
 if(points>preview.maxPoints)return tt('store.labels.maximum-redemption-for-this-order-is',{v0:String(preview.maxPoints)});
 return null;
}

/** الدفعة 45: إحالات العميل — رمز ومشاركة وحالة مجملة بخصوصية. */
export interface ReferralRulesView{isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;referrerRewardPoints:number;refereeRewardPoints:number;minQualifyingOrderYer:number;attributionExpiryDays:number;rewardExpiryDays:number;disclaimerAr:string; disclaimerEn?: string | null;qualifyingNoteAr:string; qualifyingNoteEn?: string | null}
export interface CustomerReferrals{rules:ReferralRulesView;appliesToYou:boolean;customerIsDemo:boolean;code:string;sharePath:string;shareTextAr:string;counts:{pending:number;earned:number;reversed:number;expired:number;total:number;demo:number;real:number};earnedCreditedPoints:number;receivedReferral:{status:string;statusLabelAr:string; statusLabelEn?: string | null;isDemo:boolean;expiresAt:string;rewardPoints:number|null}|null;privacyNoteAr:string; privacyNoteEn?: string | null}
export const REFERRAL_STATUS_LABEL:Record<string,string>=localizedLabels({pending:'store.labels.waiting-for-the-first-completed-qualifying',earned:'store.labels.earned',reversed:'store.labels.reversed-with-reversing-entries',expired:'store.labels.expired-with-no-qualifying-order'});
export const referralShareUrl=(code:string,origin:string)=>`${origin.replace(/\/$/,'')}/?ref=${encodeURIComponent(code)}`;
export function whatsAppReferralUrl(code:string,origin:string,shareTextAr:string):string{
 return `https://wa.me/?text=${encodeURIComponent(`${shareTextAr}\n${referralShareUrl(code,origin)}`)}`;
}
export const isValidReferralCode=(code:string)=>/^YM-[A-Z2-9]{10}$/.test(code.trim().toUpperCase());

/** الدفعة 46: محفظة عميل نقدية داخلية — معطّلة افتراضياً بنطاق تجريبي موسوم. */
export interface WalletRulesView{isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;minTopupYer:number;maxTopupYer:number;maxBalanceYer:number;maxSpendPerOrderYer:number;topupDeadlineHours:number;version:number;disclaimerAr:string; disclaimerEn?: string | null;defaultsNoteAr:string; defaultsNoteEn?: string | null;cashoutAvailable:boolean;customerTransfersAvailable:boolean}
export interface WalletBalance{availableYer:number;heldYer:number;totalYer:number}
export interface WalletTransferAccount{id:string;code:string;providerNameAr:string; providerNameEn:string;accountHolderName:string;accountNumberDisplay:string;instructionsAr:string; instructionsEn:string;isDemo:boolean;warningAr?:string; warningEn?: string | null}
export interface WalletEntry{id:string;entryType:string;entryTypeLabelAr:string; entryTypeLabelEn?: string | null;amountYer:number;heldDeltaYer:number;isDemo:boolean;scope:'demo'|'real';orderNumber:string|null;reason:string|null;createdAt:string}
export interface WalletTopup{id:string;amountYer:number;scope:'demo'|'real';isDemo:boolean;status:string;statusLabelAr:string; statusLabelEn?: string | null;declaredAmountYer:number|null;amountMatches:boolean|null;instructions:WalletTransferAccount&{accountId:string};canSubmitReceipt:boolean;attemptsUsed:number;maxAttempts:number;expiresAt:string;rejectionReason?:string;createdAt:string;noteAr:string; noteEn?: string | null}
export interface WalletView{rules:WalletRulesView;appliesToYou:boolean;balances:{demo:WalletBalance;real:WalletBalance;availableYer:number;heldYer:number};transferAccounts:WalletTransferAccount[];topupAvailable:boolean;topupUnavailableReasonAr:string|null;entries:WalletEntry[];topups:WalletTopup[];cashoutAvailable:boolean;customerTransfersAvailable:boolean;noteAr:string; noteEn?: string | null}
export interface WalletCartPreview{isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;appliesToYou:boolean;availableYer:number;availableDemoYer:number;availableRealYer:number;heldDemoYer:number;heldRealYer:number;maxSpendPerOrderYer:number;maxWalletYer:number;requestedYer:number;amountDueEstimateYer:number;disclaimerAr:string; disclaimerEn?: string | null}
export const WALLET_ENTRY_LABEL:Record<string,string>=localizedLabels({credit:'store.labels.approved-top-up',debit:'store.labels.spend-captured-on-delivery',hold:'store.labels.hold-for-an-order',release:'store.labels.hold-release',reversal:'store.labels.refund-reversal-to-the-wallet'});
export const WALLET_TOPUP_LABEL:Record<string,string>=localizedLabels({PENDING_RECEIPT:'store.labels.waiting-for-receipt-upload',RECEIPT_SUBMITTED:'store.labels.receipt-submitted-pending-review',UNDER_REVIEW:'store.labels.under-admin-review',APPROVED:'store.labels.approved-and-added-to-balance',REJECTED:'store.labels.rejected-with-a-documented-reason',EXPIRED:'store.labels.deadline-expired-without-approval'});
/** تحقق محلي إرشادي فقط؛ الحسم دائماً خادمياً عند المعاينة والإتمام. */
export function walletSpendHint(amountYer:number,preview:WalletCartPreview):string|null{
 if(!preview.isEnabled)return tt('store.labels.the-cash-wallet-is-currently-disabled');
 if(!preview.appliesToYou)return tt('store.labels.the-wallet-s-current-scope-does');
 if(amountYer<=0)return null;
 if(amountYer>preview.maxWalletYer)return tt('store.labels.maximum-wallet-payment-for-this-order',{v0:String(yer(preview.maxWalletYer))});
 return null;
}

/** الدفعة 56: سؤال منتج قبل الشراء — نصه كما كتبه صاحبه بلا ترجمة. */
export interface ProductQuestion{id:string;productId:string;product:{id:string;slug?:string;nameAr:string;nameEn:string;isDemo:boolean};sellerId:string;seller:{id:string;slug?:string;nameAr:string;nameEn:string;isDemo:boolean};customerDisplayName:string|null;questionText:string;status:'pending'|'answered'|'hidden'|'deleted';answerText:string|null;answeredAt:string|null;answerEditedCount:number;questionEditedCount:number;hiddenReason?:string|null;version:number;createdAt:string;updatedAt:string;replayed?:boolean}
export interface PublicProductQuestions{productId:string;answeredCount:number;questions:ProductQuestion[];total:number;page:number;pageSize:number;totalPages:number}
export function questionStatusLabel(status:ProductQuestion['status']):string{
  return tt(status==='pending'?'store.questions.pending':status==='answered'?'store.questions.answered':'store.questions.hidden');
}

/** الدفعة 57: إعادة الطلب إلى السلة — نتيجة صريحة لكل عنصر. */
export type ReorderItemStatus='added'|'partial'|'skipped';
export interface ReorderItemResult{productId:string;variantId:string;productNameAr:string|null;productNameEn:string|null;variantNameAr:string|null;variantNameEn:string|null;sellerId:string|null;sellerNameAr:string|null;sellerNameEn:string|null;requestedQuantity:number;addedQuantity:number;cartQuantityAfter:number;status:ReorderItemStatus;reason:string|null;reasons:string[];previousUnitPriceYer:number;currentUnitPriceYer:number|null;priceChanged:boolean;availableStock:number|null;sellerClosure:PublicSellerClosure|null;warnings:{code:string;messageAr:string;messageEn:string}[]}
export interface ReorderResult{orderId:string;orderNumber:string;replayed:boolean;items:ReorderItemResult[];summary:{requestedLines:number;addedLines:number;partialLines:number;skippedLines:number;requestedUnits:number;addedUnits:number};cart:CartSummary}
export function reorderStatusLabel(status:ReorderItemStatus):string{
  return tt(status==='added'?'store.reorder.added':status==='partial'?'store.reorder.partial':'store.reorder.skipped');
}
export function reorderReasonLabel(reason:string):string{
  const key=`store.reorder.reason.${reason}`;
  const label=tt(key);
  return label===key?reason:label;
}

/** الدفعة 59: قوائم تسوق العميل المحفوظة والحفظ لاحقاً. */
export interface SavedListSummary{id:string;name:string;isDefault:boolean;lineCount:number;totalQuantity:number;createdAt:string;updatedAt:string}
export interface SavedListLine{productId:string;variantId:string;sellerId:string|null;productNameAr:string|null;productNameEn:string|null;variantNameAr:string|null;variantNameEn:string|null;sellerNameAr:string|null;sellerNameEn:string|null;quantity:number;unitPriceAtAddYer:number;currentUnitPriceYer:number|null;priceChanged:boolean;availableStock:number|null;status:'available'|'out_of_stock'|'unavailable';reason:string|null;canAddToCart:boolean;sellerClosure:PublicSellerClosure|null;warnings:{code:string;messageAr:string;messageEn:string}[];addedAt:string;updatedAt:string}
export interface SavedListDetail extends SavedListSummary{items:SavedListLine[]}
export interface SavedListsOverview{lists:SavedListSummary[];limits:{maxLists:number;maxLinesPerList:number;maxQuantityPerLine:number;nameMaxLength:number}}
export interface SavedListAddToCartItem{productId:string;variantId:string;productNameAr:string|null;productNameEn:string|null;variantNameAr:string|null;variantNameEn:string|null;sellerId:string|null;sellerNameAr:string|null;sellerNameEn:string|null;requestedQuantity:number;addedQuantity:number;cartQuantityAfter:number;status:'added'|'partial'|'skipped';reason:string|null;reasons:string[];previousUnitPriceYer:number;currentUnitPriceYer:number|null;priceChanged:boolean;availableStock:number|null;sellerClosure:PublicSellerClosure|null;warnings:{code:string;messageAr:string;messageEn:string}[];removedFromListQuantity:number}
export interface SavedListAddToCartResult{listId:string;mode:'keep'|'move';replayed:boolean;items:SavedListAddToCartItem[];summary:{requestedLines:number;addedLines:number;partialLines:number;skippedLines:number;requestedUnits:number;addedUnits:number};cart:CartSummary;list:SavedListDetail}
export function savedListDisplayName(list:{name:string;isDefault:boolean}):string{
  return list.isDefault?tt('store.savedLists.defaultName'):list.name;
}
export function savedListStatusLabel(status:SavedListLine['status']):string{
  return tt(`store.savedLists.status.${status}`);
}
export function savedListReasonLabel(reason:string):string{
  const key=`store.savedLists.reason.${reason}`;
  const label=tt(key);
  return label===key?reason:label;
}
export function savedListAddStatusLabel(status:SavedListAddToCartItem['status']):string{
  return tt(status==='added'?'store.savedLists.added':status==='partial'?'store.savedLists.partial':'store.savedLists.skipped');
}

/** الدفعة 63: مشاركة خاصة لقائمة محفوظة برابط منتهٍ قابل للإلغاء والتدوير. */
export interface SavedListShareLink{id:string;status:'active'|'revoked'|'expired';createdAt:string;expiresAt:string;revokedAt:string|null;previewCount:number;copyCount:number;lastPreviewedAt:string|null;lastCopiedAt:string|null}
export interface SavedListShareStats{totalPreviews:number;totalCopies:number;lastPreviewedAt:string|null;lastCopiedAt:string|null}
export interface SavedListShareLinksOverview{listId:string;links:SavedListShareLink[];activeCount:number;stats:SavedListShareStats;limits:{maxActiveLinks:number;minExpiresInDays:number;maxExpiresInDays:number;defaultExpiresInDays:number}}
export interface SavedListShareLinkIssued{link:SavedListShareLink;token:string;sharePath:string;links:SavedListShareLinksOverview}
export interface SharedSavedListPreviewLine{productId:string;variantId:string;productNameAr:string|null;productNameEn:string|null;variantNameAr:string|null;variantNameEn:string|null;sellerNameAr:string|null;sellerNameEn:string|null;quantity:number|null;status:'available'|'out_of_stock'|'unavailable';reason:string|null;currentUnitPriceYer:number|null;availableStock:number|null;productSlug:string|null;image:{url:string;altAr:string|null;altEn:string|null;isDemo:boolean}|null}
export interface SharedSavedListPreview{name:string;isDefault:boolean;lineCount:number;totalQuantity:number;expiresAt:string;items:SharedSavedListPreviewLine[]}
export interface SharedListCopyItem{productId:string;variantId:string;productNameAr:string|null;productNameEn:string|null;variantNameAr:string|null;variantNameEn:string|null;sellerNameAr:string|null;sellerNameEn:string|null;requestedQuantity:number;addedQuantity:number;targetQuantityAfter:number;status:'added'|'partial'|'skipped';reason:string|null;reasons:string[];currentUnitPriceYer:number|null;snapshotUnitPriceYer:number|null;availableStock:number|null}
export interface SharedListCopyResult{targetListId:string;targetListName:string;createdNewList:boolean;replayed:boolean;items:SharedListCopyItem[];summary:{requestedLines:number;addedLines:number;partialLines:number;skippedLines:number;requestedUnits:number;addedUnits:number};targetList:SavedListDetail}
export function savedListShareStatusLabel(status:SavedListShareLink['status']):string{
  return tt(`store.savedLists.share.status.${status}`);
}

export interface RecentlyViewedItem {
  available: boolean; productId: string; slug?: string;
  nameAr: string; nameEn: string; minPriceYer?: number | null;
  totalStock?: number; inStock?: boolean; isDemo?: boolean;
  ratingAverage?: number | null; ratingCount?: number;
  seller?: { id: string; slug?: string; nameAr: string;
    nameEn: string; closure?: unknown };
  imageUrl?: string; viewCount: number; lastViewedAt: string;
}
export interface RecentlyViewedOverview {
  items: RecentlyViewedItem[]; max: number; isPaused: boolean;
  noteAr: string; noteEn: string;
}
