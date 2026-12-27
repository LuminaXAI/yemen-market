import { dataText, formatDateTime, formatYer, localizedLabels, tt, type Language } from './i18n';
export type OrderStatus='pending_confirmation'|'confirmed'|'preparing'|'out_for_delivery'|'delivered'|'cancelled';
export type ShipmentStatus='assigned'|'picked_up'|'on_the_way'|'arrived'|'delivered'|'delivery_failed'|'returned';
export interface ShipmentSummary{id:string;status:ShipmentStatus;assignmentStatus:string;driverUserId:string;providerCode:string;isDemoProvider:boolean;codDueYer:number;codCollectedYer:number;codOutstandingYer:number;codSettlementStatus:string;statusTimestamps:Record<string,string>}
export interface Order{id:string;orderNumber:string;customerName:string;phone:string;governorateCode:string;districtCode:string;address:string;notes?:string;items:{productId:string;variantId:string;productNameAr?:string; productNameEn?: string | null;variantNameAr?:string; variantNameEn?: string | null;quantity:number;unitPriceYer:number;lineTotalYer:number}[];status:OrderStatus;subtotalYer:number;discountYer:number;couponCode?:string;deliveryFeeYer:number;deliveryFee?:{ruleId:string;scope:string;baseFeeYer:number;chargedFeeYer:number;freeThresholdYer:number|null;isFree:boolean;isDemo:boolean;zoneNameAr:string|null; zoneNameEn?: string | null;explanationAr:string|null; explanationEn?: string | null;returnPolicy:{customerFaultBearer:string|null;sellerFaultBearer:string|null;platformFaultBearer:string|null;defaultBearer:string|null}};totalYer:number;currency:'YER';auditLog:{action:string;fromStatus:string|null;toStatus:string;at:string;actorRole?:string}[];addressSnapshot?:{recipientName:string;phone:string;neighborhood?:string;street:string;landmark?:string;notes?:string};shipment:ShipmentSummary|null;createdAt:string;updatedAt:string;paymentMethod?:PaymentMethod;paymentId?:string;paymentStatus?:PaymentStatus;receiptCondition?:string|null;receiptConditionNote?:string|null;receiptConditionTaskId?:string|null}
export interface Driver{id:string;nameAr?:string; nameEn?: string | null;phone:string;isDemo:boolean;activeTasks:number}
export interface Product{id:string;sku:string;nameAr:string; nameEn:string;status:'draft'|'published'|'suspended';suspendedBy?:string;suspensionReasonAr?:string; suspensionReasonEn?: string | null;sellerId:string;categoryId:string;priceYer:number;isDemo:boolean;variants:{id:string;nameAr:string; nameEn?: string | null;stock:number;isActive?:boolean}[];stockSummary:{totalStock:number;lowStock:boolean;outOfStockVariantIds:string[]};images?:ProductImage[]}
export interface CodRow{driverUserId:string;date:string;shipments:number;dueYer:number;collectedYer:number;outstandingYer:number;settledYer:number;currency:'YER'}
export interface NotificationItem{id:string;type:string;titleAr:string; titleEn?: string | null;orderNumber?:string;readAt?:string;createdAt:string}
export const ORDER_LABEL:Record<OrderStatus,string>=localizedLabels({pending_confirmation:'admin.labels.pending-confirmation',confirmed:'admin.labels.confirmed',preparing:'admin.labels.preparing',out_for_delivery:'admin.labels.out-for-delivery',delivered:'admin.labels.delivered',cancelled:'admin.labels.cancelled'});
export const SHIPMENT_LABEL:Record<ShipmentStatus,string>=localizedLabels({assigned:'admin.labels.assigned',picked_up:'admin.labels.courier-picked-it-up',on_the_way:'admin.labels.on-the-way',arrived:'admin.labels.arrived-at-customer',delivered:'admin.labels.delivered',delivery_failed:'admin.labels.delivery-failed',returned:'admin.labels.returned'});
export const PRODUCT_LABEL=localizedLabels({draft:'admin.labels.draft',published:'admin.labels.published',suspended:'admin.labels.suspended'});
export const COD_LABEL:Record<string,string>=localizedLabels({pending:'admin.labels.awaiting-collection',partially_collected:'admin.labels.partly-collected',collected:'admin.labels.collected',refused:'admin.labels.payment-refused',settled:'admin.labels.settled',not_applicable:'admin.labels.no-collection-paid-by-transfer'});
/** انتقالات الإدارة المباشرة فقط؛ الخروج والتسليم عبر الشحنة حصراً. */
export function allowedAdminTransitions(s:OrderStatus):OrderStatus[]{return s==='pending_confirmation'?['confirmed','cancelled']:s==='confirmed'?['preparing','cancelled']:s==='preparing'?['cancelled']:[]}
export function canAssignDriver(o:Order):boolean{return (o.status==='confirmed'||o.status==='preparing')&&(!o.shipment||o.shipment.assignmentStatus==='rejected'||o.shipment.status==='returned')&&!(o.paymentMethod==='manual_transfer'&&o.paymentStatus!=='APPROVED')}
/** طلب تحويل غير معتمد لا يُؤكَّد ولا يُجهَّز ولا يُعيَّن له مندوب (الخادم يفرضه أيضاً). */
export const paymentBlocksFulfilment=(o:Pick<Order,'paymentMethod'|'paymentStatus'>)=>o.paymentMethod==='manual_transfer'&&o.paymentStatus!=='APPROVED';
export const yer=(n:number,language?:Language)=>formatYer(n,language);
export const dateTime=(iso:string,language?:Language)=>formatDateTime(iso,language);
export interface Metrics{total:number;pending:number;active:number;delivered:number;revenueYer:number;codDueYer:number;codCollectedYer:number;codOutstandingYer:number}
export function computeMetrics(orders:Order[]):Metrics{const live=orders.filter(o=>o.status!=='cancelled');return{total:orders.length,pending:orders.filter(o=>o.status==='pending_confirmation').length,active:orders.filter(o=>['confirmed','preparing','out_for_delivery'].includes(o.status)).length,delivered:orders.filter(o=>o.status==='delivered').length,revenueYer:live.reduce((s,o)=>s+o.totalYer,0),codDueYer:orders.reduce((s,o)=>s+(o.shipment?.codDueYer??0),0),codCollectedYer:orders.reduce((s,o)=>s+(o.shipment?.codCollectedYer??0),0),codOutstandingYer:orders.reduce((s,o)=>s+(o.shipment?.codOutstandingYer??0),0)}}
/** دفاع إضافي: لا يصل رمز تسليم العميل إلى اللوحة أبداً حتى لو تغيّر الـAPI. */
export function stripDeliveryOtp<T>(value:T):T{if(Array.isArray(value))return value.map(stripDeliveryOtp) as T;if(value&&typeof value==='object'){const out:Record<string,unknown>={};for(const[k,v]of Object.entries(value as Record<string,unknown>)){if(k==='deliveryOtp'||k==='deliveryOtpPlainForCustomer'||k==='deliveryOtpHash'||k==='deliveryOtpAttempts'||k==='deliveryOtpMaxAttempts'||k==='pickupCode'||k==='codeHash'||k==='codeCipher')continue;out[k]=stripDeliveryOtp(v)}return out as T}return value}
export function apiErrorMessage(body:unknown,fallback=tt('admin.labels.an-unexpected-error-occurred-please-try-again')):string{if(body&&typeof body==='object'){const b=body as Record<string,unknown>;const inner=(b.message&&typeof b.message==='object'?b.message:b) as Record<string,unknown>;if(typeof inner.messageAr==='string')return inner.messageAr;if(typeof b.messageAr==='string')return b.messageAr;if(typeof b.message==='string')return b.message}return fallback}

/** طلبات الانضمام كبائع واعتماد الإدارة — مطابقة لعقد API. */
export type SellerApplicationStatus='pending'|'approved'|'rejected'|'suspended';
export interface SellerApplication{id:string;userId:string;storeNameAr:string; storeNameEn:string|null;slug:string;governorateCode:string;districtCode:string;contactName:string|null;contactPhone:string;descriptionAr:string|null; descriptionEn:string|null;categoryId:string|null;status:SellerApplicationStatus;sellerId:string|null;decisionReasonAr:string|null; decisionReasonEn:string|null;reviewedAt:string|null;createdAt:string;updatedAt:string;audit?:{action:string;actorRole:string;fromStatus:string|null;toStatus:string;reasonAr:string|null;at:string}[]}
export const SELLER_APPLICATION_LABEL:Record<SellerApplicationStatus,string>=localizedLabels({pending:'admin.labels.awaiting-review',approved:'admin.labels.accepted',rejected:'admin.labels.rejected',suspended:'admin.labels.suspended'});
export type SellerApplicationAction='approve'|'reject'|'suspend'|'reactivate';
export const SELLER_APPLICATION_ACTION_LABEL:Record<SellerApplicationAction,string>=localizedLabels({approve:'admin.labels.approve-seller',reject:'admin.labels.reject-application',suspend:'admin.labels.suspend-seller',reactivate:'admin.labels.reactivate'});
/** الإجراءات المسموحة حسب الحالة؛ المرفوض لا إجراء إداري عليه (يعيد التقديم بنفسه). */
export function allowedSellerApplicationActions(s:SellerApplicationStatus):SellerApplicationAction[]{
  return s==='pending'?['approve','reject']:s==='approved'?['suspend']:s==='suspended'?['reactivate']:[];
}
/** الرفض والإيقاف بسبب عربي إلزامي يصل البائع؛ الاعتماد وإعادة التفعيل بلا سبب. */
export const sellerApplicationActionNeedsReason=(a:SellerApplicationAction)=>a==='reject'||a==='suspend';

export interface ProductImage{id?:string;url?:string;variants?:{thumb:string;medium:string;large:string};storageKey?:string;altAr?:string;altEn?:string;status?:string;mimeType?:string;isDemo:boolean}
export function imageSrc(url?:string):string|undefined{if(!url)return undefined;return url.startsWith('/product-images/')?`/api${url}`:url}
export function productImageSrc(image:ProductImage,variant:'thumb'|'medium'|'large'|'original'='thumb'):string|undefined{return imageSrc(variant==='original'?image.url:image.variants?.[variant]??image.url)}

/** الدفعة 11: مدفوعات التحويل اليدوي ومراجعة الإدارة. */
export type PaymentMethod='cod'|'manual_transfer';
export type PaymentStatus='PENDING_PAYMENT'|'RECEIPT_SUBMITTED'|'UNDER_REVIEW'|'APPROVED'|'REJECTED'|'EXPIRED'|'REFUND_PENDING'|'REFUNDED';
export const PAYMENT_METHOD_LABEL:Record<PaymentMethod,string>=localizedLabels({cod:'admin.labels.on-delivery',manual_transfer:'admin.labels.manual-transfer'});
export const PAYMENT_STATUS_LABEL:Record<PaymentStatus,string>=localizedLabels({PENDING_PAYMENT:'admin.labels.awaiting-transfer-receipt',RECEIPT_SUBMITTED:'admin.labels.receipt-received-awaiting-review',UNDER_REVIEW:'admin.labels.under-review',APPROVED:'admin.labels.approved',REJECTED:'admin.labels.rejected-awaiting-resubmission',EXPIRED:'admin.labels.expired',REFUND_PENDING:'admin.labels.refund-due',REFUNDED:'admin.labels.refunded'});
export const PAYMENT_AUDIT_LABEL:Record<string,string>=localizedLabels({created:'admin.labels.payment-created',account_changed:'admin.labels.transfer-account-changed',receipt_upload_intent:'admin.labels.receipt-upload-intent',receipt_submitted:'admin.labels.receipt-submitted',receipt_scan_rejected:'admin.labels.file-scan-rejected',review_started:'admin.labels.review-started',approved:'admin.labels.payment-approved',rejected:'admin.labels.receipt-rejected',expired:'admin.labels.deadline-expired',refund_pending:'admin.labels.refund-became-due',refunded:'admin.labels.refund-executed',order_cancelled:'admin.labels.order-cancelled'});
export interface TransferAccount{id:string;code:string;providerNameAr:string; providerNameEn:string|null;accountHolderName:string;accountNumberDisplay:string;instructionsAr:string; instructionsEn:string|null;isActive:boolean;isDemo:boolean;sortOrder:number;createdAt:string;updatedAt:string}
export interface PaymentReceipt{id:string;attemptNumber:number;status:string;declaredAmountYer:number;senderName?:string;transferReference?:string;mimeType?:string;sizeBytes?:number;width?:number;height?:number;url?:string;uploadedAt?:string;rejectionReason?:string;createdAt:string}
export const RECEIPT_STATUS_LABEL:Record<string,string>=localizedLabels({pending_upload:'admin.labels.upload-intent-not-completed',uploaded:'admin.labels.submitted',rejected:'admin.labels.rejected',superseded:'admin.labels.superseded',scan_rejected:'admin.labels.rejected-by-scan',expired_intent:'admin.labels.expired-intent'});
export interface AdminPayment{id:string;orderId:string;orderNumber:string;orderStatus:OrderStatus;customerId?:string;customerName?:string;customerPhone?:string;method:PaymentMethod;status:PaymentStatus;amountYer:number;currency:'YER';declaredAmountYer:number|null;amountMatches:boolean|null;senderName?:string;transferReference?:string;instructions:{accountId:string|null;code:string;providerNameAr:string; providerNameEn:string|null;accountHolderName:string;accountNumberDisplay:string;instructionsAr:string; instructionsEn:string|null;isDemo:boolean};currentReceiptId:string|null;receipts:PaymentReceipt[];attemptsUsed:number;maxAttempts:number;canSubmitReceipt:boolean;expiresAt:string;submittedAt?:string;reviewStartedByUserId?:string;reviewedByUserId?:string;reviewedAt?:string;approvalNote?:string;rejectionReason?:string;refundReason?:string;refundDueAt?:string;refundedAt?:string;refundReference?:string;auditLog:{id:string;action:string;actorUserId:string;actorRole:string;fromStatus:string|null;toStatus:string;reason?:string;at:string}[];createdAt:string;updatedAt:string}
export type PaymentAction='start-review'|'approve'|'reject'|'refund-pending'|'refund-paid';
export const PAYMENT_ACTION_LABEL:Record<PaymentAction,string>=localizedLabels({'start-review':'admin.labels.start-review',approve:'admin.labels.approve-payment',reject:'admin.labels.reject-receipt','refund-pending':'admin.labels.make-it-a-due-refund','refund-paid':'admin.labels.confirm-refund-execution'});
/** انتقالات الإدارة المسموحة حسب الحالة؛ الخادم يفرضها ذرياً أيضاً. */
export function allowedPaymentActions(s:PaymentStatus):PaymentAction[]{
 return s==='RECEIPT_SUBMITTED'?['start-review']:s==='UNDER_REVIEW'?['approve','reject']:s==='APPROVED'?['refund-pending']:s==='REFUND_PENDING'?['refund-paid']:[];
}
export const paymentActionNeedsReason=(a:PaymentAction)=>a==='reject'||a==='refund-pending'||a==='refund-paid';
export function receiptSrc(url?:string):string|undefined{if(!url)return undefined;return url.startsWith('/payment-receipts/')?`/api${url}`:url}
export const isValidAccountCode=(code:string)=>/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(code.trim());
export interface TransferAccountForm{code:string;providerNameAr:string; providerNameEn:string;accountHolderName:string;accountNumberDisplay:string;instructionsAr:string; instructionsEn:string;isDemo:boolean;isActive:boolean;sortOrder:string}
/** جسم حساب تحويل: بلا أي أسرار، واختياري فارغ يُحذف. */
export function buildTransferAccountBody(f:TransferAccountForm):Record<string,unknown>{
 return {code:f.code.trim(),providerNameAr:f.providerNameAr.trim(),providerNameEn:f.providerNameEn.trim(),accountHolderName:f.accountHolderName.trim(),accountNumberDisplay:f.accountNumberDisplay.trim(),instructionsAr:f.instructionsAr.trim(),instructionsEn:f.instructionsEn.trim(),isDemo:f.isDemo,isActive:f.isActive,sortOrder:Number(f.sortOrder||0)};
}
export interface ManualTransferReport{byStatus:Record<string,{count:number;amountYer:number}>;receiptsByStatus:Record<string,number>;totals:{receivedYer:number;reversedReceivedYer:number;heldYer:number;refundDueYer:number;refundPaidYer:number;refundOutstandingYer:number;approvedOrBeyondYer:number;refundPendingYer:number;refundedYer:number;currency:'YER'};reconciliation:Record<string,boolean>;noteAr:string; noteEn?: string | null}
export const reconciliationAllTrue=(r:ManualTransferReport)=>Object.values(r.reconciliation).every(Boolean);
export const RECONCILIATION_LABEL:Record<string,string>=localizedLabels({receivedMatchesApprovedPayments:'admin.labels.received-approved-or-beyond',refundDueMatchesPendingAndRefunded:'admin.labels.refund-due-due-refunded',refundPaidMatchesRefunded:'admin.labels.executed-refund-refunded',refundOutstandingMatchesPending:'admin.labels.refund-remaining-current-due',heldMatchesApprovedOnly:'admin.labels.held-current-approved-only'});

/** الدفعة 12: مستحقات البائعين وتسوياتهم وعمولاتهم. */
export type PayableStatus='PENDING'|'AVAILABLE'|'HELD'|'FROZEN'|'PAID'|'REVERSED';
export const PAYABLE_STATUS_LABEL:Record<PayableStatus,string>=localizedLabels({PENDING:'admin.labels.pending-awaiting-collection-completion',AVAILABLE:'admin.labels.available-for-settlement',HELD:'admin.labels.held-in-a-settlement',FROZEN:'admin.labels.frozen-for-a-dispute-not-settled',PAID:'admin.labels.paid',REVERSED:'admin.labels.reversed'});
export type SettlementStatus='DRAFT'|'PENDING_APPROVAL'|'APPROVED'|'PROCESSING'|'PAID'|'REJECTED'|'CANCELLED'|'REVERSED';
export const SETTLEMENT_STATUS_LABEL:Record<SettlementStatus,string>=localizedLabels({DRAFT:'admin.labels.draft',PENDING_APPROVAL:'admin.labels.awaiting-approval',APPROVED:'admin.labels.approved-not-paid-out-yet',PROCESSING:'admin.labels.payout-in-progress',PAID:'admin.labels.paid-out-with-a-documented-reference',REJECTED:'admin.labels.rejected-2',CANCELLED:'admin.labels.cancelled-2',REVERSED:'admin.labels.reversed-after-payout'});
export interface SellerPayable{id:string;sellerId:string;sellerNameAr:string; sellerNameEn?: string | null;sellerIsDemo:boolean;orderId:string;orderNumber:string;paymentMethod:PaymentMethod;grossYer:number;commissionYer:number;netYer:number;paidYer:number;heldYer:number;frozenYer?:number;refundedYer?:number;remainingYer:number;currency:'YER';commissionPercentBps:number;commissionFixedYer:number;status:PayableStatus;deliveredAt:string;reversalReason?:string;auditLog:{id:string;action:string;actorRole:string;fromStatus:string|null;toStatus:string|null;reason?:string;at:string}[]}
export interface SellerSettlementItem{id:string;payableId:string;orderNumber:string;paymentMethod:PaymentMethod;payableStatus:PayableStatus;grossYer:number;commissionYer:number;netYer:number;amountYer:number;grossShareYer:number;commissionShareYer:number;status:string}
export interface SellerSettlement{id:string;sellerId:string;sellerNameAr:string; sellerNameEn?: string | null;sellerIsDemo:boolean;status:SettlementStatus;grossYer:number;commissionYer:number;netYer:number;currency:'YER';periodFrom:string|null;periodTo:string|null;createdByUserId:string;approvedByUserId:string|null;approvedAt:string|null;rejectionReason:string|null;paidByUserId:string|null;paidAt:string|null;payoutReference:string|null;cancelReason:string|null;reversalReason:string|null;items:SellerSettlementItem[];auditLog:{id:string;action:string;actorUserId:string;actorRole:string;fromStatus:string|null;toStatus:string|null;reason?:string;at:string}[];createdAt:string}
export type SettlementAction='submit'|'approve'|'reject'|'process'|'pay'|'cancel'|'reverse';
export const SETTLEMENT_ACTION_LABEL:Record<SettlementAction,string>=localizedLabels({submit:'admin.labels.submit-for-approval',approve:'admin.labels.approve-settlement',reject:'admin.labels.reject-settlement',process:'admin.labels.start-payout',pay:'admin.labels.record-payout-with-reference',cancel:'admin.labels.cancel-settlement',reverse:'admin.labels.reverse-paid-settlement'});
/** انتقالات الإدارة حسب الحالة؛ الخادم يفرضها وفصل الأشخاص ذرياً أيضاً. */
export function allowedSettlementActions(s:SettlementStatus):SettlementAction[]{
 return s==='DRAFT'?['submit','cancel']:s==='PENDING_APPROVAL'?['approve','reject','cancel']:s==='APPROVED'?['process','pay','cancel']:s==='PROCESSING'?['pay','cancel']:s==='PAID'?['reverse']:[];
}
export const settlementActionNeedsReason=(a:SettlementAction)=>a==='reject'||a==='pay'||a==='cancel'||a==='reverse';
export interface CommissionRule{id:string;sellerId:string|null;percentBps:number;percent:number;fixedYer:number;isActive:boolean;effectiveFrom:string;effectiveUntil:string|null;assumptionNote:string|null}
export interface SellerFinanceTotals{payables:number;grossSalesYer:number;commissionYer:number;netPayableYer:number;pendingYer:number;availableYer:number;heldYer:number;paidYer:number;reversedGrossYer:number;reversedNetYer:number;debitDueYer:number;debitRepaidYer:number;debitOutstandingYer:number;byMethod:{cod:{count:number;grossYer:number;commissionYer:number;netYer:number;paidYer:number};manualTransfer:{count:number;grossYer:number;commissionYer:number;netYer:number;paidYer:number}};currency:'YER'}
export interface SellerFinanceReport{totals:SellerFinanceTotals;perSeller:(SellerFinanceTotals&{sellerId:string;sellerNameAr:string; sellerNameEn?: string | null;sellerIsDemo:boolean})[];settlementsByStatus:Record<string,{count:number;netYer:number}>;platform:{commissionYer:number;codCollectedYer:number;transferReceivedYer:number;approvedPaymentsYer:number;noteAr:string; noteEn?: string | null};reconciliation:Record<string,boolean>;noteAr:string; noteEn?: string | null}
export const SETTLEMENT_RECONCILIATION_LABEL:Record<string,string>=localizedLabels({ledgerGrossMatchesPayables:'admin.labels.gross-ledger-seller-payables',ledgerCommissionMatchesPayables:'admin.labels.commission-ledger-payable-commissions',ledgerNetMatchesPayables:'admin.labels.net-ledger-payable-net',netEqualsGrossMinusCommission:'admin.labels.net-gross-commission',balancesSumToNet:'admin.labels.pending-available-held-paid-net',heldMatchesUnpaidSettlementItems:'admin.labels.held-unpaid-settlement-items',paidMatchesPaidSettlementItems:'admin.labels.paid-paid-settlement-items',ledgerPayoutMatchesPaid:'admin.labels.payout-ledger-paid',transferReceivedMatchesApproved:'admin.labels.transfer-received-approved',debitOutstandingNonNegative:'admin.labels.seller-debt-non-negative'});
export const financeReconciliationAllTrue=(r:SellerFinanceReport)=>Object.values(r.reconciliation).every(Boolean);

/** الدفعة 13: ما بعد البيع للإدارة. */
export interface AdminReview{id:string;sellerReply?:{text:string;repliedAt:string|null;editedCount:number}|null;productId:string;productNameAr?:string; productNameEn?: string | null;sellerId:string;customerName?:string;rating:number;comment?:string|null;status:string;createdAt:string}
export interface ReviewReport{id:string;reviewId:string;category:string;details:string;status:string;createdAt:string}
export interface AfterSalesPolicy{disputeWindowDays:number;returnWindowDays:number;sellerResponseHours:number;excludedCategoryIds:string[];excludedProductIds:string[]}
export interface CaseMessage{id:string;authorRole:string;kind:string;body:string;createdAt:string}
export interface EvidenceItem{id:string;uploaderRole:string;mimeType?:string;url?:string;uploadedAt?:string}
export interface AdminDispute{id:string;orderId:string;orderNumber:string;sellerId:string;sellerNameAr?:string; sellerNameEn?: string | null;customerName?:string;customerPhone?:string;category:string;reason:string;description:string;claimedAmountYer?:number|null;status:string;frozenYer:number;paidAtRiskYer?:number;responseOverdue?:boolean;outcome?:string|null;items:{productId:string;productNameAr?:string; productNameEn?: string | null;quantity:number;lineTotalYer:number}[];messages?:CaseMessage[];evidence?:EvidenceItem[];refunds?:AdminRefund[];createdAt:string}
export interface AdminReturn{id:string;orderId:string;orderNumber:string;sellerId:string;sellerNameAr?:string; sellerNameEn?: string | null;customerName?:string;customerPhone?:string;reasonCategory:string;description:string;status:string;totalYer:number;deliveryFee?:{chargedYer:number;bearer:string|null;refundedOrPendingYer:number;explanationAr:string; explanationEn?: string | null};items:{id:string;productId:string;productNameAr?:string; productNameEn?: string | null;quantity:number;lineAmountYer:number;inspectionStatus?:string|null;receivedQuantity?:number|null;restockedQuantity?:number}[];evidence?:EvidenceItem[];refunds?:AdminRefund[];createdAt:string}
export interface AdminRefund{id:string;orderId:string;orderNumber:string;sellerId:string;amountYer:number;itemsAmountYer?:number;deliveryFeeAmountYer?:number;deliveryFeeBearer?:string|null;status:string;paymentMethod:string;executionMethod?:string|null;executionReference?:string|null;createdAt:string}
export interface AfterSalesReport{totals:Record<string,number>;reconciliation:Record<string,boolean>}
export const DISPUTE_STATUS_LABEL:Record<string,string>=localizedLabels({OPEN:'admin.labels.open',WAITING_CUSTOMER:'admin.labels.waiting-for-customer',WAITING_SELLER:'admin.labels.waiting-for-seller',UNDER_REVIEW:'admin.labels.under-review',RESOLVED:'admin.labels.resolved',REJECTED:'admin.labels.rejected-2',CLOSED:'admin.labels.closed'});
export const DISPUTE_CATEGORY_LABEL:Record<string,string>=localizedLabels({damaged:'admin.labels.damaged',not_as_described:'admin.labels.not-as-described',missing_item:'admin.labels.missing',not_delivered:'admin.labels.not-delivered',payment:'admin.labels.payment',delivery:'admin.labels.delivery'});
export const RETURN_STATUS_LABEL:Record<string,string>=localizedLabels({REQUESTED:'admin.labels.requested',APPROVED:'admin.labels.accepted',REJECTED:'admin.labels.rejected',PICKUP_PENDING:'admin.labels.waiting-for-driver-pickup',PICKED_UP:'admin.labels.driver-collected-it',RECEIVED:'admin.labels.arrived-for-inspection',INSPECTED:'admin.labels.inspected',COMPLETED:'admin.labels.completed',CANCELLED:'admin.labels.cancelled'});
export const REFUND_STATUS_LABEL:Record<string,string>=localizedLabels({PENDING_APPROVAL:'admin.labels.awaiting-approval',APPROVED:'admin.labels.approved-awaiting-refund-execution',EXECUTED:'admin.labels.executed',REJECTED:'admin.labels.rejected',CANCELLED:'admin.labels.cancelled'});
export const INSPECTION_LABEL:Record<string,string>=localizedLabels({restockable:'admin.labels.restockable-returns-to-stock',damaged:'admin.labels.damaged-no-stock',missing:'admin.labels.missing-no-stock',mixed:'admin.labels.mixed-restockable-damaged-missing',needs_further_inspection:'admin.labels.further-inspection'});

/** الدفعة 15: وصف نطاق قاعدة رسم التوصيل ومن يتحملها عند الإرجاع. */
export const DELIVERY_FEE_SCOPE_LABEL:Record<string,string>=localizedLabels({seller:'admin.labels.seller',category:'admin.labels.category',district:'admin.labels.district',neighborhood:'admin.labels.neighborhood',zone:'admin.labels.zone',governorate:'admin.labels.governorate',global:'admin.labels.general'});
/** الدفعة 25: عيّنة موسومة لا تُحتسب رسمية أبداً. */
export const regionSampleLabel=(isSample:boolean)=>isSample?tt('admin.labels.labelled-sample'):tt('admin.labels.non-sample-with-documented-source');
export const deliveryFeeScopeLabel=(scope:string)=>scope.split('+').map(p=>DELIVERY_FEE_SCOPE_LABEL[p]??p).join(' + ');
export const DELIVERY_FEE_BEARER_LABEL:Record<string,string>=localizedLabels({customer:'admin.labels.customer',seller:'admin.labels.seller-2',platform:'admin.labels.the-platform'});


/** الدفعة 18: أدوار إدارة فرعية وصلاحياتها (الفرض خادمي، والواجهة تخفي فقط). */
export type StaffRole='owner'|'operations'|'finance'|'reviewer'|'support'|'readonly';
export const STAFF_ROLE_LABEL:Record<StaffRole,string>=localizedLabels({owner:'admin.labels.owner-everything',operations:'admin.labels.order-delivery-operations',finance:'admin.labels.finance-settlements-refunds',reviewer:'admin.labels.seller-payment-review',support:'admin.labels.support-disputes',readonly:'admin.labels.read-only-reports'});
export const STAFF_STATUS_LABEL:Record<string,string>=localizedLabels({active:'admin.labels.active',suspended:'admin.labels.suspended-2',pending:'admin.labels.pending-invitation',revoked:'admin.labels.revoked'});
export interface StaffMember{id:string;phone:string;nameAr?:string; nameEn?: string | null;staffRole:StaffRole;status:string;permissions:string[];isDemo:boolean;isSelf:boolean;createdAt:string}
export interface StaffInvitation{id:string;phone:string;nameAr?:string; nameEn?: string | null;staffRole:StaffRole;status:string;expiresAt:string;createdAt:string;activationAr:string}
export interface AuditEntry{source:string;id:string;action:string;actorUserId:string|null;actorRole:string|null;targetType:string;targetId:string|null;reason:string|null;at:string}
export const AUDIT_SOURCE_LABEL:Record<string,string>=localizedLabels({auth:'admin.labels.identity',seller_application:'admin.labels.seller-applications',product:'admin.labels.products',product_image:'admin.labels.product-images',coupon:'admin.labels.coupons',coupon_management:'admin.labels.offers-coupons-management',order:'admin.labels.orders',shipment:'admin.labels.shipments',payment:'admin.labels.payments',seller_finance:'admin.labels.seller-finance',after_sales:'admin.labels.after-sales',launch_checklist:'admin.labels.launch-checklist',delivery_fee:'admin.labels.delivery-fees',admin_staff:'admin.labels.staff-audit',regions:'admin.labels.reference-region-data',support:'admin.labels.support-conversations',account_security:'admin.labels.account-security',notifications:'admin.labels.notifications',ops:'admin.labels.ops-backups-local-monitoring',risk:'admin.labels.defensive-operational-risk',tasks:'admin.labels.internal-operations-tasks',scheduler:'admin.labels.internal-job-scheduling',catalog_taxonomy:'admin.labels.categories-search-synonyms',onboarding_training:'admin.labels.seller-driver-onboarding-training',loyalty:'admin.labels.loyalty-points',invoices:'admin.labels.suborders-invoices',referrals:'admin.labels.referrals',wallet:'admin.labels.cash-wallet'});
/** أقسام اللوحة وصلاحية ظهورها (أيٌّ منها يكفي)؛ بلا صلاحية يُخفى القسم. */
export const SECTION_PERMISSIONS:Record<string,string[]|null>={
 operations:['reports:read'],deliveryFees:['delivery_fees:read'],
 overview:['orders:read'],orders:['orders:read'],payments:['payments:read'],
 sellerSettlements:['finance:read'],invoices:['finance:read'],afterSales:['support:read'],support:['support:read'],productQuestions:['support:read'],promotions:['promotions:read'],
 shipments:['delivery:read'],cod:['delivery:read','reports:read'],
 products:['products:read'],inventory:['inventory:read'],sellerApplications:['sellers:read'],storeClosures:['sellers:read'],driverAvailability:['delivery:read'],sellerAnnouncements:['sellers:read'],
 staff:['staff:manage'],audit:['audit:read'],notifications:null,accountSecurity:null,regions:['regions:read'],opsReadiness:['ops:read'],reports:['finance:read','reports:read','delivery:read'],content:['content:read'],risk:['risk:read'],tasks:['tasks:read'],scheduler:['scheduler:read'],catalogTaxonomy:['catalog:read'],loyalty:['loyalty:read'],wallet:['wallet:read'],referrals:['referrals:read'],onboarding:['onboarding:read'],
};
export const canSeeSection=(permissions:string[]|undefined,section:string):boolean=>{
 const needed=SECTION_PERMISSIONS[section];
 if(needed===null)return true;
 if(!needed||!permissions)return false;
 return needed.some(p=>permissions.includes(p));
};
export const hasPerm=(permissions:string[]|undefined,permission:string):boolean=>!!permissions?.includes(permission);

/** الدفعة 19: عروض وكوبونات الإدارة (الفرض خادمي، الواجهة تخفي فقط). */
export interface CouponOffer{code:string;titleAr:string|null; titleEn:string|null;discountType:'percent'|'fixed'|'free_delivery';percentOff:number;fixedDiscountYer:number;maxDiscountYer:number|null;minSubtotalYer:number;firstOrderOnly:boolean;freeDelivery:boolean;discountBearer:'platform'|'seller';visibility:'public'|'private';hasTargetCustomer:boolean;ownerType:'admin'|'seller';ownerSellerId:string|null;scopeSellerId:string|null;scopeCategoryId:string|null;scopeProductId:string|null;usageLimitTotal:number|null;usageLimitPerCustomer:number|null;redeemedCount:number;isDemo:boolean;isActive:boolean;validFrom:string;validUntil:string}
export const COUPON_TYPE_LABEL:Record<string,string>=localizedLabels({percent:'admin.labels.percentage',fixed:'admin.labels.fixed-amount',free_delivery:'admin.labels.free-delivery'});
export const COUPON_BEARER_LABEL:Record<string,string>=localizedLabels({platform:'admin.labels.the-platform',seller:'admin.labels.seller-2'});
export function couponValueLabel(c:Pick<CouponOffer,'discountType'|'percentOff'|'fixedDiscountYer'|'freeDelivery'>):string{
 const base=c.discountType==='percent'?`${c.percentOff}%`:c.discountType==='fixed'?yer(c.fixedDiscountYer):tt('admin.labels.free-delivery');
 return c.freeDelivery&&c.discountType!=='free_delivery'?tt('admin.labels.free-delivery-2', { v0: String(base) }):base;
}
export interface CouponForm{code:string;titleAr:string; titleEn:string;discountType:string;percentOff:string;fixedDiscountYer:string;maxDiscountYer:string;minSubtotalYer:string;freeDelivery:boolean;firstOrderOnly:boolean;visibility:string;targetCustomerPhone:string;scopeSellerId:string;scopeCategoryId:string;scopeProductId:string;usageLimitTotal:string;usageLimitPerCustomer:string;validFrom:string;validUntil:string;reason:string}
export const emptyCouponForm=():CouponForm=>({code:'',titleAr:'',titleEn:'',discountType:'percent',percentOff:'10',fixedDiscountYer:'',maxDiscountYer:'',minSubtotalYer:'0',freeDelivery:false,firstOrderOnly:false,visibility:'public',targetCustomerPhone:'',scopeSellerId:'',scopeCategoryId:'',scopeProductId:'',usageLimitTotal:'',usageLimitPerCustomer:'',validFrom:'',validUntil:'',reason:''});
const optNum=(v:string)=>v.trim()===''?null:Number(v);
/** جسم إنشاء/تعديل عرض إدارة: تحمّل منصة دائماً (لا فرض على بائع)، وفارغ اختياري = null صريح. */
export function buildAdminCouponBody(f:CouponForm,editing:boolean):Record<string,unknown>{
 const body:Record<string,unknown>={
  titleAr:f.titleAr.trim(),titleEn:f.titleEn.trim(),discountType:f.discountType,
  percentOff:f.discountType==='percent'?Number(f.percentOff||0):0,
  fixedDiscountYer:f.discountType==='fixed'?Number(f.fixedDiscountYer||0):0,
  maxDiscountYer:optNum(f.maxDiscountYer),minSubtotalYer:Number(f.minSubtotalYer||0),
  freeDelivery:f.discountType==='free_delivery'?true:f.freeDelivery,
  firstOrderOnly:f.firstOrderOnly,visibility:f.visibility,
  scopeSellerId:f.scopeSellerId.trim()||null,
  scopeCategoryId:f.scopeCategoryId.trim()||null,
  scopeProductId:f.scopeProductId.trim()||null,
  usageLimitTotal:optNum(f.usageLimitTotal),
  usageLimitPerCustomer:optNum(f.usageLimitPerCustomer),
 };
 if(!editing)body.code=f.code.trim().toUpperCase();
 if(f.visibility==='private'&&f.targetCustomerPhone.trim())body.targetCustomerPhone=f.targetCustomerPhone.trim();
 if(f.validFrom)body.validFrom=new Date(f.validFrom).toISOString();
 if(f.validUntil)body.validUntil=new Date(f.validUntil).toISOString();
 if(f.reason.trim())body.reason=f.reason.trim();
 return body;
}
export function couponFormFromOffer(c:CouponOffer):CouponForm{
 const local=(iso:string)=>{const d=new Date(iso);const pad=(n:number)=>String(n).padStart(2,'0');return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`};
 return {code:c.code,titleAr:c.titleAr??'',titleEn:c.titleEn??'',discountType:c.discountType,percentOff:String(c.percentOff),fixedDiscountYer:String(c.fixedDiscountYer||''),maxDiscountYer:c.maxDiscountYer===null?'':String(c.maxDiscountYer),minSubtotalYer:String(c.minSubtotalYer),freeDelivery:c.freeDelivery,firstOrderOnly:c.firstOrderOnly,visibility:c.visibility,targetCustomerPhone:'',scopeSellerId:c.scopeSellerId??'',scopeCategoryId:c.scopeCategoryId??'',scopeProductId:c.scopeProductId??'',usageLimitTotal:c.usageLimitTotal===null?'':String(c.usageLimitTotal),usageLimitPerCustomer:c.usageLimitPerCustomer===null?'':String(c.usageLimitPerCustomer),validFrom:local(c.validFrom),validUntil:local(c.validUntil),reason:''};
}

/** استلام الإرجاعات ميدانياً وفحصها (الدفعة 20) — إخفاء أزرار فقط، الفرض خادمي. */
export interface AdminReturnPickup{
  id:string;returnId:string;orderId:string;orderNumber:string;attemptNumber:number;
  status:string;scheduledFrom:string;scheduledTo:string;reasonCategory:string;
  returnStatus:string;driverUserId:string;driverNameAr?:string;
  customerName:string;customerPhone:string;contactRevealed:boolean;
  governorateCode:string;districtCode:string;neighborhood?:string;
  items:{id:string;quantity:number;productNameAr?:string; productNameEn?: string | null;variantNameAr?:string; variantNameEn?: string | null}[];
  externalCondition?:{returnItemId:string;quantityCollected:number;
    externalCondition:string;note?:string}[]|null;
  pickupFee:{amountYer:number;bearer:string|null;settlementMethod:string|null;
    settlementStatus:string;collectedYer:number;remainingYer:number;noteAr?:string; noteEn?: string | null};
  evidence:{id:string;uploaderRole?:string;url?:string}[];
  rejectionReason?:string|null;failureReason?:string|null;handoverType?:string|null;
  codeAttempts?:number;codeMaxAttempts?:number;codeLocked?:boolean;
  createdAt:string;updatedAt:string;
}
export const PICKUP_STATUS_LABEL:Record<string,string>=localizedLabels({assigned:'admin.labels.assigned-awaiting-driver-acceptance',accepted:'admin.labels.driver-accepted-it',rejected:'admin.labels.driver-rejected-it',on_the_way:'admin.labels.driver-on-the-way',arrived:'admin.labels.driver-is-at-the-customer',pickup_failed:'admin.labels.pickup-failed',collected:'admin.labels.driver-collected-it-2',delivered_to_inspection:'admin.labels.handed-to-inspection',cancelled:'admin.labels.assignment-cancelled'});
export const PICKUP_FEE_BEARER_LABEL:Record<string,string>=localizedLabels({customer:'admin.labels.customer',seller:'admin.labels.seller-2',platform:'admin.labels.the-platform'});
export const PICKUP_FEE_METHOD_LABEL:Record<string,string>=localizedLabels({cash_at_pickup:'admin.labels.cash-at-pickup',deduct_from_refund:'admin.labels.deducted-from-refund',seller_payable:'admin.labels.deducted-from-seller-payable',platform_cost:'admin.labels.platform-cost',no_fee:'admin.labels.no-fee'});
/** تعيين/إعادة تعيين/إلغاء/جدولة/إعادة توليد رمز: عمليات أو دعم (أو مالك بكل الصلاحيات). */
export const canManagePickup=(permissions:string[]|undefined):boolean=>
  !permissions||permissions.includes('delivery:write')||permissions.includes('support:write');
/** تجاوز الاستلام بلا رمز العميل: دعم فقط. */
export const canOverridePickup=(permissions:string[]|undefined):boolean=>
  !permissions||permissions.includes('support:write');
/** توريد نقد رسم الاستلام وتحصيل باقيه: مالية فقط. */
export const canSettlePickupFee=(permissions:string[]|undefined):boolean=>
  !permissions||permissions.includes('finance:write');
export function validatePickupWindow(from:string,to:string,now=new Date()):string|null{
  const f=new Date(from),t=new Date(to);
  if(!from||!to||Number.isNaN(f.getTime())||Number.isNaN(t.getTime()))return tt('admin.labels.set-the-pickup-window-start-and-end');
  if(t<=f)return tt('admin.labels.window-end-must-be-after-its-start');
  const mins=(t.getTime()-f.getTime())/60000;
  if(mins<15)return tt('admin.labels.pickup-window-at-least-15-minutes');
  if(mins>12*60)return tt('admin.labels.pickup-window-at-most-12-hours');
  if(t.getTime()<=now.getTime())return tt('admin.labels.pickup-window-expired-in-the-past');
  if(f.getTime()>now.getTime()+30*24*3600*1000)return tt('admin.labels.window-start-within-30-days-at-most');
  return null;
}

/** الدفعة 21: مخزون الإدارة بصلاحيات فرعية. */
export const STOCK_LEVEL_LABEL:Record<string,string>=localizedLabels({ok:'admin.labels.healthy-stock',low:'admin.labels.low-stock',out:'admin.labels.out-of-stock'});
export const STOCK_MOVEMENT_LABEL:Record<string,string>=localizedLabels({reserve:'admin.labels.order-reservation',release:'admin.labels.hold-release',adjust:'admin.labels.edit',manual_adjust:'admin.labels.audited-manual-adjustment',return_restock:'admin.labels.restockable-return-back'});
export const canReadInventory=(permissions:string[]|undefined):boolean=>
  !permissions||permissions.includes('inventory:read');
export const canWriteInventory=(permissions:string[]|undefined):boolean=>
  !permissions||permissions.includes('inventory:write');
export function validateAdminStockAdjust(value:string,reasonAr:string,currentStock:number):string|null{
  const n=Number(value);
  if(!Number.isInteger(n)||n===0)return tt('admin.labels.adjustment-must-be-a-non-zero-whole-number');
  if(currentStock+n<0)return tt('admin.labels.current-stock-is-not-enough-to-decrease-by', { v0: String(currentStock), v1: String(-n) });
  if(reasonAr.trim().length<3)return tt('admin.labels.admin-adjustment-reason-in-arabic-is-required-and');
  return null;
}

/** الدفعة 22: دعم ومحادثات طلب (الفرض والخصوصية خادمياً). */
export const SUPPORT_STATUS_LABEL:Record<string,string>=localizedLabels({OPEN:'admin.labels.open-2',WAITING_CUSTOMER:'admin.labels.waiting-for-customer',WAITING_ADMIN:'admin.labels.waiting-for-admin',WAITING_SELLER:'admin.labels.waiting-for-seller',RESOLVED:'admin.labels.resolved-2',CLOSED:'admin.labels.closed-2'});
export const SUPPORT_CATEGORY_LABEL:Record<string,string>=localizedLabels({general:'admin.labels.general-2',order:'admin.labels.order',payment:'admin.labels.payment',delivery:'admin.labels.delivery',product:'admin.labels.product',account:'admin.labels.account',other:'admin.labels.other'});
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
  if(c.escalated)return tt('admin.labels.escalated-internally-for-exceeding-the-response-deadline', { v0: String(base) });
  if(c.responseOverdue)return tt('admin.labels.exceeded-the-response-deadline', { v0: String(base) });
  return base;
}
export function validateSupportImage(file:{size:number;type:string}):string|null{
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))return tt('admin.labels.allowed-images-are-jpeg-png-and-webp-only');
  if(file.size<=0)return tt('admin.labels.the-image-file-is-empty');
  if(file.size>5*1024*1024)return tt('admin.labels.image-size-exceeds-5-mb');
  return null;
}

/** الدفعة 23: «جلستي وأماني» — جلسات وجهاز تقريبي وحالة حساب. */
export interface SessionFamily{familyId:string;deviceType:string;browser:string;os:string;ipPrefix:string|null;createdAt:string;lastSeenAt:string;idleExpiresAt:string;absoluteExpiresAt:string;isCurrent:boolean}
export interface SecurityOverview{accountStatus:string;phoneMasked:string;role:string;isDemo:boolean;deletionScheduledAt:string|null;deletionGraceDays:number;activeSessionFamilies:number;pendingPhoneChange:{id:string;newPhoneMasked:string;expiresAt:string}|null;exports:DataExportItem[];securityAlerts:{id:string;type:string;titleAr:string; titleEn?: string | null;readAt:string|null;createdAt:string}[];otpNoteAr:string}
export interface DataExportItem{id:string;format:string;status:string;sha256:string|null;sizeBytes:number|null;downloadCount:number;expiresAt:string;createdAt:string;storageNoteAr:string}
export const ACCOUNT_STATUS_LABEL:Record<string,string>=localizedLabels({active:'admin.labels.active',deactivated:'admin.labels.disabled',deletion_pending:'admin.labels.pending-deletion',deleted:'admin.labels.deleted'});
export const DEVICE_TYPE_LABEL:Record<string,string>=localizedLabels({mobile:'admin.labels.mobile',tablet:'admin.labels.tablet',desktop:'admin.labels.desktop',unknown:'admin.labels.unknown-device'});
export const sessionDeviceLabel=(s:SessionFamily):string=>`${DEVICE_TYPE_LABEL[s.deviceType]??s.deviceType} · ${s.browser} · ${s.os}${s.ipPrefix?tt('admin.labels.network', { v0: String(s.ipPrefix) }):''}`;
export const isValidOtpCode=(code:string):boolean=>/^\d{6}$/.test(code.trim());
export const exportStatusLabel=(status:string):string=>({ready:tt('admin.labels.ready-to-download'),expired:tt('admin.labels.expired-2'),pending:tt('admin.labels.preparing'),failed:tt('admin.labels.failed')}[status]??status);

/** الدفعة 24: مركز إشعارات وتفضيلات داخلية فقط (لا SMS/FCM). */
export const NOTIFICATION_CATEGORY_LABEL: Record<string, string> = localizedLabels({order:'admin.labels.orders',payment:'admin.labels.payment-money',delivery:'admin.labels.delivery',seller:'admin.labels.seller-store',support:'admin.labels.support',security:'admin.labels.security',inventory:'admin.labels.inventory'});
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

/** الدفعة 26: جاهزية تشغيل ونسخ ومراقبة محلية (مالك فقط). */
export type OpsHealthStatus = 'ok' | 'degraded' | 'down' | 'not_configured';
export const OPS_HEALTH_LABEL: Record<string, string> = localizedLabels({ok:'admin.labels.sound',degraded:'admin.labels.degraded',down:'admin.labels.down',not_configured:'admin.labels.not-configured-in-this-environment'});
export function opsHealthLabel(status: string): string {
  return OPS_HEALTH_LABEL[status] ?? status;
}
export interface OpsComponent {
  key: string;
  titleAr: string; titleEn?: string | null;
  status: OpsHealthStatus;
  checkedAt: string;
  latencyMs: number | null;
  detailAr: string;
  metrics: Record<string, unknown>;
}
export interface OpsBackup {
  backupId: string;
  createdAt: string;
  kind: string;
  databaseName: string;
  sha256: string;
  sizeBytes: number;
  keyId: string;
  isDemoKey: boolean;
  verified: boolean;
  noteAr: string; noteEn?: string | null;
}
export interface OpsAlert {
  id: string;
  alertKey: string;
  kind: string;
  severity: string;
  status: string;
  titleAr: string; titleEn?: string | null;
  detailAr: string;
  occurrences: number;
  lastSeenAt: string;
  acknowledgedAt: string | null;
}
export function backupKindLabel(kind: string): string {
  return kind === 'scheduled'
    ? tt('admin.labels.scheduled')
    : kind === 'pre_migration'
      ? tt('admin.labels.before-migration')
      : tt('admin.labels.manual');
}
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes < 1024) return tt('admin.labels.bytes', { v0: String(bytes) });
  if (bytes < 1024 * 1024) return tt('admin.labels.kb', { v0: String((bytes / 1024).toFixed(1)) });
  if (bytes < 1024 * 1024 * 1024) return tt('admin.labels.mb', { v0: String((bytes / 1024 / 1024).toFixed(1)) });
  return tt('admin.labels.gb', { v0: String((bytes / 1024 / 1024 / 1024).toFixed(2)) });
}
/** أزرار الكتابة تختفي بلا ops:write؛ الفرض الحاسم خادمي 403. */
export function canRunOpsAction(permissions: string[] | undefined): boolean {
  return hasPerm(permissions, 'ops:write');
}
export function buildBackupScheduleBody(input: {
  enabled: boolean;
  intervalHours: string;
  retentionCount: string;
  reason: string;
}): Record<string, unknown> {
  return {
    enabled: input.enabled,
    intervalHours: Number(input.intervalHours || 24),
    retentionCount: Number(input.retentionCount || 7),
    reason: input.reason.trim(),
  };
}

/** الدفعة 28: فلاتر تقارير بائع/سائق/إدارة — فترة عدن ونطاق تجريبي/حقيقي. */
export interface ReportFilter { from: string; to: string; scope: 'all' | 'real' | 'demo' }
export function reportQuery(f: ReportFilter, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (f.from) params.set('from', f.from);
  if (f.to) params.set('to', f.to);
  if (f.scope !== 'all') params.set('scope', f.scope);
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  const q = params.toString();
  return q ? `?${q}` : '';
}
export function barPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.min(100, Math.round((value / max) * 100));
}
export const REPORT_SCOPE_LABEL: Record<ReportFilter['scope'], string> = localizedLabels({all:'admin.labels.all-demo-real-separated',real:'admin.labels.real-only',demo:'admin.labels.demo-mixed-only'});

/** الدفعة 29: محتوى عربي مُدار وموافقات سياسات (الفرض خادمي). */
export interface PublicContent{slug:string;kind:string;consentType:string|null;audience:string;placement:string;sortOrder:number;isDemo:boolean;versionId:string;version:number;titleAr:string; titleEn:string|null;bodyHtmlAr:string;bodyTextAr:string;excerptAr:string|null;seo:{titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;canonicalPath:string};linkUrl:string|null;linkLabelAr:string|null;legalReviewRequired:boolean;publishedAt:string|null;updatedAt:string}
export interface ConsentState{type:'terms'|'privacy'|'marketing';slug:string;requiredForCheckout:boolean;legalReviewPending:boolean;currentVersionId:string|null;currentVersion:number|null;titleAr:string|null; titleEn?: string | null;granted:boolean;grantedAt:string|null}
export const CONTENT_KIND_LABEL:Record<string,string>=localizedLabels({page:'admin.labels.page',banner:'admin.labels.banner',faq:'admin.labels.faq',policy:'admin.labels.policy'});
export const CONSENT_LABEL:Record<string,string>=localizedLabels({terms:'admin.labels.terms-conditions',privacy:'admin.labels.privacy-policy',marketing:'admin.labels.marketing-consent-optional'});
export const contentPath=(slug:string)=>`/content/${encodeURIComponent(slug)}`;
export function missingRequiredConsents(consents:ConsentState[]):ConsentState[]{return consents.filter(c=>c.requiredForCheckout&&!c.granted)}
export function isSafeContentLink(url:string|null|undefined):boolean{
  if(!url)return false;
  if(/[\u0000-\u0020\u007f]/.test(url)||url.startsWith('//'))return false;
  if(/^(javascript|data|vbscript|file|blob):/i.test(url))return false;
  return /^https?:\/\/[^\s<>"']+$/i.test(url)||/^(mailto|tel):[^\s<>"']+$/i.test(url)||/^\/[^\s<>"']*$/.test(url)||/^#[A-Za-z0-9_-]*$/.test(url);
}
export function consentStatusLabel(c:ConsentState):string{
  if(c.legalReviewPending)return tt('admin.labels.draft-needing-legal-review-unpublished-and-does-not');
  if(c.granted)return tt('admin.labels.you-agreed-to-version', { v0: String(c.currentVersion) });
  if(c.requiredForCheckout)return tt('admin.labels.your-agreement-to-version-is-required-before-checkout', { v0: String(c.currentVersion) });
  return tt('admin.labels.you-have-not-agreed-yet-optional');
}

/** الدفعة 35: مخاطر تشغيلية دفاعية — إشارات مراجعة بشرية فقط. */
export const RISK_ENTITY_LABEL:Record<string,string>=localizedLabels({order:'admin.labels.order',account:'admin.labels.customer-account',seller:'admin.labels.seller',driver:'admin.labels.driver',collection:'admin.labels.cod-collection',return:'admin.labels.return',coupon:'admin.labels.coupon'});
export const RISK_LEVEL_LABEL:Record<string,string>=localizedLabels({low:'admin.labels.low',medium:'admin.labels.medium',high:'admin.labels.high',critical:'admin.labels.critical'});
export const RISK_STATUS_LABEL:Record<string,string>=localizedLabels({open:'admin.labels.open',under_review:'admin.labels.under-review',confirmed_risk:'admin.labels.human-confirmed-risk',dismissed:'admin.labels.dismissed-after-review',false_positive:'admin.labels.false-positive',appealed:'admin.labels.appeal-open',closed:'admin.labels.closed'});
export const RISK_DECISION_LABEL:Record<string,string>=localizedLabels({confirmed_risk:'admin.labels.confirm-risk-record-only',dismissed:'admin.labels.dismiss-signal',false_positive:'admin.labels.false-positive',closed:'admin.labels.close'});
export interface RiskHit{ruleCode:string;points:number;observed:number;observedUnit:string;windowDays:number;explanationAr:string; explanationEn?: string | null}
export interface RiskCase{id:string;entityType:string;entityId:string;entityRef:string|null;isDemo:boolean;score:number;level:string;status:string;hits:RiskHit[];evaluationCount:number;decisionReason:string|null;version:number;lastEvaluatedAt:string}
export interface RiskFilter{entityType:string;status:string;level:string;scope:string;page:number}
export function buildRiskCasesQuery(f:RiskFilter):string{
  const p=new URLSearchParams();
  if(f.entityType)p.set('entityType',f.entityType);
  if(f.status)p.set('status',f.status);
  if(f.level)p.set('level',f.level);
  p.set('scope',f.scope||'all');
  p.set('page',String(Math.max(1,f.page||1)));
  p.set('pageSize','20');
  return `?${p.toString()}`;
}
export const riskScopeLabel=(isDemo:boolean)=>isDemo?tt('admin.labels.labelled-demo'):tt('admin.labels.real');

/** الدفعة 36: مهام تشغيل داخلية ومتابعة موظفين (الفرض خادمي). */
export const TASK_CATEGORY_LABEL:Record<string,string>=localizedLabels({operations:'admin.labels.collections',support:'admin.labels.support',review:'admin.labels.review',finance:'admin.labels.finance',delivery:'admin.labels.delivery',general:'admin.labels.general'});
export const TASK_PRIORITY_LABEL:Record<string,string>=localizedLabels({low:'admin.labels.low-2',normal:'admin.labels.normal',high:'admin.labels.high-2',critical:'admin.labels.critical-2'});
export const TASK_STATUS_LABEL:Record<string,string>=localizedLabels({open:'admin.labels.open',in_progress:'admin.labels.in-progress',waiting:'admin.labels.pending',done:'admin.labels.done',cancelled:'admin.labels.cancelled-2'});
export const TASK_ENTITY_LABEL:Record<string,string>=localizedLabels({order:'admin.labels.order',seller:'admin.labels.seller-store-2',driver:'admin.labels.driver',support_conversation:'admin.labels.support-conversation',risk_case:'admin.labels.risk-case',seller_settlement:'admin.labels.seller-settlement',none:'admin.labels.general-with-no-entity'});
export const TASK_ACTION_LABEL:Record<string,string>=localizedLabels({task_created:'admin.labels.create',task_assigned:'admin.labels.assignment',task_reassigned:'admin.labels.reassignment',task_unassigned:'admin.labels.unassignment',task_status_changed:'admin.labels.status-change',task_cancelled:'admin.labels.cancel',task_reopened:'admin.labels.reopen',task_escalated:'admin.labels.escalation',task_commented:'admin.labels.suspend',task_comment_hidden:'admin.labels.hide-comment',task_updated:'admin.labels.refresh',task_deadline_alerted:'admin.labels.deadline-alert-by-supervisor-check',task_duplicated:'admin.tasks.duplicatedLabel'});
export interface TaskPerson{id:string;nameAr:string|null; nameEn?: string | null;adminRole:string|null;isDemo:boolean}
export interface OpsTask{id:string;seq:number;title:string;description:string|null;category:string;priority:string;status:string;entityType:string|null;entityId:string|null;entityRef:string|null;isDemo:boolean;createdBy:TaskPerson|null;assignedTo:TaskPerson|null;dueAt:string|null;overdue:boolean;escalationLevel:number;escalatedAt:string|null;escalationReason:string|null;escalatedTo:TaskPerson|null;completedAt:string|null;cancelledAt:string|null;cancelReason:string|null;reopenedCount:number;commentCount:number;version:number;createdAt:string;updatedAt:string}
export interface TaskFilter{status:string;priority:string;category:string;entityType:string;assignedTo:string;scope:string;overdueOnly:boolean;q:string;page:number}
export function buildTasksQuery(f:TaskFilter):string{
  const p=new URLSearchParams();
  if(f.status)p.set('status',f.status);
  if(f.priority)p.set('priority',f.priority);
  if(f.category)p.set('category',f.category);
  if(f.entityType)p.set('entityType',f.entityType);
  if(f.assignedTo)p.set('assignedTo',f.assignedTo);
  p.set('scope',f.scope||'all');
  if(f.overdueOnly)p.set('overdueOnly','true');
  if(f.q.trim())p.set('q',f.q.trim());
  p.set('page',String(Math.max(1,f.page||1)));
  p.set('pageSize','20');
  return `?${p.toString()}`;
}
/** انتقالات الحالة الصارمة كما يفرضها الخادم (الواجهة تعرض فقط). */
export function allowedTaskTransitions(status:string):string[]{
  const map:Record<string,string[]>={open:['in_progress','waiting','done','cancelled'],in_progress:['open','waiting','done','cancelled'],waiting:['open','in_progress','done','cancelled'],done:['open'],cancelled:['open']};
  return map[status]??[];
}
export function taskTransitionNeedsReason(from:string,to:string):boolean{
  return to==='cancelled'||(to==='open'&&(from==='done'||from==='cancelled'));
}
export const taskScopeLabel=(isDemo:boolean)=>isDemo?tt('admin.labels.labelled-demo'):tt('admin.labels.real');
export function taskDueLabel(task:Pick<OpsTask,'dueAt'|'overdue'|'status'>):string{
  if(!task.dueAt)return tt('admin.labels.no-deadline');
  const when=formatDateTime(task.dueAt);
  return task.overdue?tt('admin.labels.overdue-was', { v0: String(when) }):when;
}

/** الدفعة 37: جدولة أعمال داخلية آمنة (الفرض خادمي، الواجهة تخفي فقط). */
export const SCHEDULER_SCOPE_LABEL:Record<string,string>=localizedLabels({all:'admin.labels.all',demo:'admin.labels.labelled-demo',real:'admin.labels.real'});
export const SCHEDULER_RUN_STATUS_LABEL:Record<string,string>=localizedLabels({queued:'admin.labels.queued',running:'admin.labels.running',succeeded:'admin.labels.succeeded',failed:'admin.labels.failed-retry-scheduled',dead:'admin.labels.dead-attempts-exhausted',skipped:'admin.labels.skipped-because-one-is-active'});
export const SCHEDULER_TRIGGER_LABEL:Record<string,string>=localizedLabels({scheduled:'admin.labels.scheduled-2',manual:'admin.labels.manual-2',retry:'admin.labels.retry'});
export const SCHEDULER_ACTION_LABEL:Record<string,string>=localizedLabels({job_updated:'admin.labels.job-settings-changed',run_manual_requested:'admin.labels.manual-run-requested',run_manual_reused_active:'admin.labels.manual-run-returned-the-existing-active-run',run_retry_requested:'admin.labels.retry-requested',run_retry_queued:'admin.labels.automatic-retry-queued',run_retry_skipped_active_exists:'admin.labels.retry-skipped-because-one-is-active',run_succeeded:'admin.labels.run-succeeded',run_failed:'admin.labels.run-failed',run_dead:'admin.labels.run-died-after-attempts',run_skipped_active_exists:'admin.labels.due-run-skipped-because-one-is-active',run_lease_recovered:'admin.labels.expired-lease-recovered',tick_manual:'admin.labels.full-manual-tick'});
export interface SchedulerJob{key:string;titleAr:string; titleEn:string;descriptionAr:string; descriptionEn?: string | null;enabled:boolean;intervalMinutes:number;defaultIntervalMinutes:number;scope:string;scopeApplicable:boolean;timeoutSeconds:number;maxAttempts:number;sensitive:boolean;requiredPermission:string|null;warningAr:string|null; warningEn?: string | null;nextRunAt:string|null;lastRunAt:string|null;lastStatus:string|null;activeRunId:string|null;activeRunStatus:string|null;version:number}
export interface SchedulerRun{id:string;seq:number;jobKey:string;trigger:string;status:string;attempt:number;maxAttempts:number;scope:string;scheduledFor:string|null;availableAt:string;startedAt:string|null;finishedAt:string|null;durationMs:number|null;result:Record<string,unknown>|null;errorCode:string|null;errorMessage:string|null;actorUserId:string|null;actorRole:string|null;reason:string|null;createdAt:string}
export interface SchedulerRunFilter{jobKey:string;status:string;trigger:string;scope:string;page:number}
export function buildSchedulerRunsQuery(f:SchedulerRunFilter):string{
  const p=new URLSearchParams();
  if(f.jobKey)p.set('jobKey',f.jobKey);
  if(f.status)p.set('status',f.status);
  if(f.trigger)p.set('trigger',f.trigger);
  if(f.scope)p.set('scope',f.scope);
  p.set('page',String(Math.max(1,f.page||1)));
  p.set('pageSize','20');
  return `?${p.toString()}`;
}
/** فترة صالحة كما يفرضها الخادم: عدد صحيح 5..43200 دقيقة. */
export function isValidSchedulerInterval(value:string):boolean{
  const n=Number(value);
  return Number.isInteger(n)&&n>=5&&n<=43200;
}
export function schedulerIntervalLabel(minutes:number):string{
  if(minutes<60)return tt('admin.labels.every-minutes', { v0: String(minutes) });
  if(minutes===60)return tt('admin.labels.every-hour');
  if(minutes<1440)return tt('admin.labels.every-hours', { v0: String(Math.round(minutes/60*10)/10) });
  if(minutes===1440)return tt('admin.labels.every-day');
  return tt('admin.labels.every-days', { v0: String(Math.round(minutes/1440*10)/10) });
}
/** تحكم بعمل حساس يحتاج صلاحيته الإضافية فوق scheduler:write. */
export function canControlSchedulerJob(permissions:string[]|undefined,job:Pick<SchedulerJob,'requiredPermission'>):boolean{
  if(!hasPerm(permissions,'scheduler:write'))return false;
  return !job.requiredPermission||hasPerm(permissions,job.requiredPermission);
}
export function schedulerRunRetryable(status:string):boolean{
  return status==='failed'||status==='dead';
}
/** نتيجة عدّادات منقّاة في سطر عربي مقروء بلا رموز أو أسرار. */
export function schedulerResultLabel(result:Record<string,unknown>|null):string{
  if(!result)return '—';
  const parts=Object.entries(result)
    .filter(([,v])=>typeof v==='number'||typeof v==='boolean')
    .map(([k,v])=>`${k}: ${v===true?tt('admin.labels.yes'):v===false?tt('admin.labels.no'):v}`);
  return parts.length?parts.join(tt('admin.labels.text')):tt('admin.labels.completed-with-no-counters');
}

/** الدفعة 38: تصنيفات شجرية ومرادفات بحث واقتراحات بائع (الفرض خادمي). */
export interface TaxonomyCategory{id:string;slug:string;nameAr:string; nameEn:string;descriptionAr?:string; descriptionEn?: string | null;seoTitleAr?:string;seoDescriptionAr?:string;parentId:string|null;status:string;sellerSelectable:boolean;isDemo:boolean;sortOrder:number;version:number;depth:number;pathAr:string[];pathEn?:string[];childCount:number;productCount:number;publishedProductCount:number}
export interface SearchSynonym{id:string;termAr:string;expansionAr:string;isActive:boolean;isDemo:boolean;version:number}
export interface CategoryProposal{id:string;sellerId:string;sellerNameAr?:string; sellerNameEn?: string | null;sellerIsDemo?:boolean;nameAr:string; nameEn:string;parentId:string|null;reason:string;status:string;decisionReason?:string;createdCategoryId?:string;version:number;createdAt:string}
export const CATEGORY_STATUS_LABEL:Record<string,string>=localizedLabels({published:'admin.labels.published',draft:'admin.labels.draft',archived:'admin.labels.archived'});
export const PROPOSAL_STATUS_LABEL:Record<string,string>=localizedLabels({pending:'admin.labels.awaiting-decision',approved:'admin.labels.approved',rejected:'admin.labels.rejected'});
export const categoryTreeLabel=(c:Pick<TaxonomyCategory,'nameAr'|'depth'|'isDemo'|'status'>&{nameEn?:string|null})=>`${'↳ '.repeat(c.depth)}${dataText(c.nameAr,c.nameEn)} · ${CATEGORY_STATUS_LABEL[c.status]??c.status}${c.isDemo?tt('admin.labels.demo'):''}`;
export function buildCategoryBody(f:{nameAr:string; nameEn:string;slug:string;parentId:string;status:string;descriptionAr:string; descriptionEn?: string | null;seoTitleAr:string;seoDescriptionAr:string;sellerSelectable:boolean;isDemo:boolean;sortOrder:string;reason:string}):Record<string,unknown>{
  const body:Record<string,unknown>={nameAr:f.nameAr.trim(),status:f.status,parentId:f.parentId||null,sellerSelectable:f.sellerSelectable,isDemo:f.isDemo,reason:f.reason.trim()};
  if(f.nameEn.trim())body.nameEn=f.nameEn.trim();
  if(f.slug.trim())body.slug=f.slug.trim();
  if(f.descriptionAr.trim())body.descriptionAr=f.descriptionAr.trim();
  if(f.seoTitleAr.trim())body.seoTitleAr=f.seoTitleAr.trim();
  if(f.seoDescriptionAr.trim())body.seoDescriptionAr=f.seoDescriptionAr.trim();
  if(f.sortOrder.trim())body.sortOrder=Number(f.sortOrder);
  return body;
}
export const isValidCategorySlug=(slug:string)=>slug.trim()===''||/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug.trim());


/** الدفعة 39: ولاء ونقاط الإدارة — الفرض خادمي، الواجهة تخفي فقط. */
export interface LoyaltyRulesView{isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;earnPerYer:number;redeemYerPerPoint:number;minRedeemPoints:number;redeemStepPoints:number;maxRedeemPercent:number;maxEarnPointsPerOrder:number;expiryDays:number;earnOnCod:boolean;earnOnManualTransfer:boolean;version:number;updatedReason:string|null;updatedAt:string;roundingAr:string;roundingEn?:string;disclaimerAr:string; disclaimerEn?: string | null}
export interface LoyaltyReport{rules:LoyaltyRulesView;scope:string;outstandingDemoPoints:number;outstandingRealPoints:number;byType:{scope:string;isDemo:boolean;entryType:string;entries:number;points:number;discountYer:number}[];expiringWithin30Days:{lots:number;points:number};platformLoyaltyDiscountCostYer:number;platformLoyaltyDiscountEntries:number;ordersWithRedemption:number;pointsRedeemedOnOrders:number;loyaltyDiscountOnOrdersYer:number;noteAr:string; noteEn?: string | null}
export interface LoyaltyAccountRow{customerId:string;nameAr:string|null; nameEn?: string | null;phoneMasked:string;isDemo:boolean;balanceDemoPoints:number;balanceRealPoints:number;entries:number;lastEntryAt:string|null}
export interface LoyaltyEntryRow{id:string;entryType:string;labelAr:string; labelEn?: string | null;points:number;isDemo:boolean;orderNumber:string|null;discountYer:number|null;reason:string|null;actorRole:string|null;expiresAt:string|null;createdAt:string}
export interface LoyaltyRulesForm{isEnabled:boolean;scope:string;earnPerYer:string;redeemYerPerPoint:string;minRedeemPoints:string;redeemStepPoints:string;maxRedeemPercent:string;maxEarnPointsPerOrder:string;expiryDays:string;earnOnCod:boolean;earnOnManualTransfer:boolean;confirmRealActivation:boolean;reason:string}
export const loyaltyFormFromRules=(r:LoyaltyRulesView):LoyaltyRulesForm=>({isEnabled:r.isEnabled,scope:r.scope,earnPerYer:String(r.earnPerYer),redeemYerPerPoint:String(r.redeemYerPerPoint),minRedeemPoints:String(r.minRedeemPoints),redeemStepPoints:String(r.redeemStepPoints),maxRedeemPercent:String(r.maxRedeemPercent),maxEarnPointsPerOrder:String(r.maxEarnPointsPerOrder),expiryDays:String(r.expiryDays),earnOnCod:r.earnOnCod,earnOnManualTransfer:r.earnOnManualTransfer,confirmRealActivation:false,reason:''});
/** جسم تعديل قواعد: تأكيد التفعيل الحقيقي يرسل فقط عند تفعيل نطاق حقيقي. */
export function buildLoyaltyRulesBody(f:LoyaltyRulesForm,version:number):Record<string,unknown>{
 const body:Record<string,unknown>={isEnabled:f.isEnabled,scope:f.scope,earnPerYer:Number(f.earnPerYer),redeemYerPerPoint:Number(f.redeemYerPerPoint),minRedeemPoints:Number(f.minRedeemPoints),redeemStepPoints:Number(f.redeemStepPoints),maxRedeemPercent:Number(f.maxRedeemPercent),maxEarnPointsPerOrder:Number(f.maxEarnPointsPerOrder),expiryDays:Number(f.expiryDays),earnOnCod:f.earnOnCod,earnOnManualTransfer:f.earnOnManualTransfer,version,reason:f.reason.trim()};
 if(f.isEnabled&&f.scope==='real')body.confirmRealActivation=f.confirmRealActivation;
 return body;
}
export const loyaltyScopeLabel=(isDemo:boolean)=>isDemo?tt('admin.labels.labelled-demo'):tt('admin.labels.real');

/** الدفعة 40: إدارة تهيئة البائعين والسائقين (الفرض خادمي، الواجهة تخفي فقط). */
export interface OnboardingTrackView{id:string;role:string;titleAr:string; titleEn?: string | null;descriptionAr:string; descriptionEn?: string | null;passScorePercent:number;maxQuizAttempts:number;certificateValidityDays:number|null;isActive:boolean;isDemo:boolean;version:number;disclaimerAr:string; disclaimerEn?: string | null;stepsCount?:number;documentsCount?:number;requiredDocumentsCount?:number;lessonsCount?:number;quizQuestionsCount?:number}
export interface OnboardingEnrollmentRow{id:string;userId:string;role:string;sellerNameAr:string|null; sellerNameEn?: string | null;userNameAr:string|null;phoneMasked?:string;status:string;statusLabelAr:string; statusLabelEn?: string | null;isDemo:boolean;version:number;submissionCount:number;decisionReason:string|null;documentsApproved:number;documentsRequired:number;lessonsCompleted:number;lessonsTotal:number;quiz:{passed:boolean;bestScorePercent:number|null;attemptsUsed:number;attemptsRemaining:number};certificateCode:string|null}
export interface OnboardingAdminDetail{
  track:OnboardingTrackView;status:string;statusLabelAr:string; statusLabelEn?: string | null;
  enrollment:{id:string;role:string;sellerNameAr:string|null; sellerNameEn?: string | null;userNameAr:string|null;phoneMasked?:string;status:string;isDemo:boolean;version:number;submissionCount:number;decisionReason:string|null}|null;
  steps:{id:string;kind:string;titleAr:string; titleEn?: string | null;status:string}[];
  documents:{requirementId:string;code:string;titleAr:string; titleEn?: string | null;isRequired:boolean;status:string;statusLabelAr:string; statusLabelEn?: string | null;submission:{id:string;description:string;externalRef:string|null;submittedAt:string;submissionCount:number;rejectionReason:string|null;version:number}|null}[];
  lessons:{id:string;titleAr:string; titleEn?: string | null;completed:boolean}[];
  quiz:{passScorePercent:number;maxAttempts:number;attemptsUsed:number;attemptsRemaining:number;passed:boolean;bestScorePercent:number|null;attempts:{id:string;attemptNumber:number;scorePercent:number;passed:boolean;createdAt:string}[]};
  certificate:{code:string;isDemo:boolean;issuedAt:string;expiresAt:string|null;noteAr:string; noteEn?: string | null}|null;
  readiness:{documentsApproved:boolean;lessonsReady:boolean;quizPassed:boolean;blockersAr:string[]};
  audit:{id:string;action:string;actorRole:string|null;reason:string|null;at:string}[];
}
export interface OnboardingCertificateRow{id:string;enrollmentId:string;userNameAr:string|null;phoneMasked:string;sellerNameAr:string|null; sellerNameEn?: string | null;role:string;code:string;isDemo:boolean;issuedAt:string;expiresAt:string|null}
export const ONBOARDING_ROLE_LABEL:Record<string,string>=localizedLabels({seller:'admin.labels.seller',driver:'admin.labels.driver'});
export const ONBOARDING_STATUS_LABEL:Record<string,string>=localizedLabels({not_started:'admin.labels.not-started',in_progress:'admin.labels.in-progress-2',submitted:'admin.labels.awaiting-review',approved:'admin.labels.approved-2',resubmission_required:'admin.labels.resubmission-required',completed:'admin.labels.completed-with-certificate'});
export const onboardingScopeLabel=(isDemo:boolean)=>isDemo?tt('admin.labels.labelled-demo'):tt('admin.labels.real');
export interface OnboardingListFilter{role:string;status:string;scope:string;search:string;page:number;pageSize:number}
export function buildOnboardingEnrollmentsQuery(f:OnboardingListFilter):string{
  const q=new URLSearchParams();
  if(f.role)q.set('role',f.role);
  if(f.status)q.set('status',f.status);
  if(f.scope&&f.scope!=='all')q.set('scope',f.scope);
  if(f.search.trim())q.set('search',f.search.trim());
  q.set('page',String(f.page));q.set('pageSize',String(f.pageSize));
  return q.toString();
}

/** الدفعة 45: إدارة الإحالات (الفرض خادمي، الواجهة تخفي فقط). */
export interface ReferralRulesView{isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;referrerRewardPoints:number;refereeRewardPoints:number;minQualifyingOrderYer:number;attributionExpiryDays:number;rewardExpiryDays:number;version:number;updatedReason:string|null;updatedAt:string;disclaimerAr:string; disclaimerEn?: string | null;defaultsNoteAr:string; defaultsNoteEn?: string | null;qualifyingNoteAr:string; qualifyingNoteEn?: string | null}
export interface ReferralRow{id:string;status:string;statusLabelAr:string; statusLabelEn?: string | null;scope:string;isDemo:boolean;demoLabelAr:string|null;code:string;referrer:{customerId:string;nameAr:string|null; nameEn?: string | null;phoneMasked:string;isDemo:boolean};referee:{customerId:string;nameAr:string|null; nameEn?: string | null;phoneMasked:string;isDemo:boolean};attributedAt:string;expiresAt:string;qualifyingOrderNumber:string|null;earnedAt:string|null;reversedAt:string|null;reversalReason:string|null;snapshot:{referrerPoints:number;refereePoints:number;minQualifyingOrderYer:number;rulesVersion:number}|null;riskSignals:{code:string;labelAr:string; labelEn?: string | null}[];reviewStatus:string;reviewReason:string|null}
export interface ReferralReport{rules:ReferralRulesView;scope:string;byStatus:{scope:string;isDemo:boolean;status:string;referrals:number}[];ledgerByType:{scope:string;isDemo:boolean;entryType:string;entries:number;points:number;creditedPoints:number}[];needsReview:number;noteAr:string; noteEn?: string | null}
export interface ReferralRulesForm{isEnabled:boolean;scope:string;referrerRewardPoints:string;refereeRewardPoints:string;minQualifyingOrderYer:string;attributionExpiryDays:string;rewardExpiryDays:string;confirmRealActivation:boolean;reason:string}
export const referralFormFromRules=(r:ReferralRulesView):ReferralRulesForm=>({isEnabled:r.isEnabled,scope:r.scope,referrerRewardPoints:String(r.referrerRewardPoints),refereeRewardPoints:String(r.refereeRewardPoints),minQualifyingOrderYer:String(r.minQualifyingOrderYer),attributionExpiryDays:String(r.attributionExpiryDays),rewardExpiryDays:String(r.rewardExpiryDays),confirmRealActivation:false,reason:''});
export function buildReferralRulesBody(f:ReferralRulesForm,version:number):Record<string,unknown>{
 const body:Record<string,unknown>={isEnabled:f.isEnabled,scope:f.scope,referrerRewardPoints:Number(f.referrerRewardPoints),refereeRewardPoints:Number(f.refereeRewardPoints),minQualifyingOrderYer:Number(f.minQualifyingOrderYer),attributionExpiryDays:Number(f.attributionExpiryDays),rewardExpiryDays:Number(f.rewardExpiryDays),version,reason:f.reason.trim()};
 if(f.isEnabled&&f.scope==='real')body.confirmRealActivation=f.confirmRealActivation;
 return body;
}
export const REFERRAL_STATUS_LABEL:Record<string,string>=localizedLabels({pending:'admin.labels.waiting-for-the-first-completed-qualifying-order',earned:'admin.labels.earned',reversed:'admin.labels.reversed-with-reversing-entries',expired:'admin.labels.expired-with-no-qualifying-order'});
export const REFERRAL_REVIEW_LABEL:Record<string,string>=localizedLabels({none:'admin.labels.no-signal',needs_review:'admin.labels.needs-human-review',reviewed:'admin.labels.human-reviewed',dismissed:'admin.labels.closed-after-review'});
export const referralScopeLabel=(isDemo:boolean)=>isDemo?tt('admin.labels.labelled-demo'):tt('admin.labels.real');

/** الدفعة 46: محفظة عميل نقدية داخلية — معطّلة افتراضياً بنطاق تجريبي موسوم. */
export interface WalletRulesView{isEnabled:boolean;scope:'demo'|'real';isDemo:boolean;minTopupYer:number;maxTopupYer:number;maxBalanceYer:number;maxSpendPerOrderYer:number;topupDeadlineHours:number;version:number;disclaimerAr:string; disclaimerEn?: string | null;defaultsNoteAr:string; defaultsNoteEn?: string | null;cashoutAvailable:boolean;customerTransfersAvailable:boolean}
export interface WalletScopeReport{isDemo:boolean;scope:string;customers:number;entries:number;availableYer:number;heldYer:number;totalYer:number;creditedYer:number;capturedYer:number;refundedToWalletYer:number;topupsByStatus:Record<string,number>;topupsApprovedYer:number;reconciliation:{liabilityMatchesLedger:boolean;approvedTopupsMatchCredits:boolean;noNegativeAvailableOrHeld:boolean}}
export interface WalletReport{rules:WalletRulesView;demo:WalletScopeReport;real:WalletScopeReport;noteAr:string; noteEn?: string | null}
export interface WalletAccountRow{customerId:string;customerName:string|null;customerPhoneMasked:string|null;customerIsDemo:boolean|null;demo:{availableYer:number;heldYer:number;totalYer:number;entries:number};real:{availableYer:number;heldYer:number;totalYer:number;entries:number}}
export interface WalletEntryRow{id:string;customerId:string;entryType:string;entryTypeLabelAr:string; entryTypeLabelEn?: string | null;amountYer:number;heldDeltaYer:number;isDemo:boolean;scope:'demo'|'real';orderNumber:string|null;topupId:string|null;refundId:string|null;reason:string|null;createdAt:string}
export interface WalletTopupRow{id:string;customerId?:string;customerName?:string;customerPhoneMasked?:string;customerIsDemo?:boolean;amountYer:number;scope:'demo'|'real';isDemo:boolean;status:string;statusLabelAr:string; statusLabelEn?: string | null;declaredAmountYer:number|null;amountMatches:boolean|null;senderName?:string;transferReference?:string;instructions:{accountId:string;code:string;providerNameAr:string; providerNameEn?: string | null;accountHolderName:string;accountNumberDisplay:string;instructionsAr:string; instructionsEn?: string | null;isDemo:boolean;warningAr?:string; warningEn?: string | null};receipts:{id:string;attemptNumber:number;status:string;declaredAmountYer:number;url?:string;rejectionReason?:string}[];attemptsUsed:number;maxAttempts:number;expiresAt:string;rejectionReason?:string;createdAt:string;noteAr:string; noteEn?: string | null}
export const WALLET_ENTRY_LABEL:Record<string,string>=localizedLabels({credit:'admin.labels.approved-top-up',debit:'admin.labels.spend-captured-on-delivery',hold:'admin.labels.hold-for-an-order',release:'admin.labels.hold-release',reversal:'admin.labels.refund-reversal-to-the-wallet'});
export const WALLET_TOPUP_LABEL:Record<string,string>=localizedLabels({PENDING_RECEIPT:'admin.labels.waiting-for-receipt-upload',RECEIPT_SUBMITTED:'admin.labels.receipt-submitted-pending-review',UNDER_REVIEW:'admin.labels.under-admin-review',APPROVED:'admin.labels.approved-and-added-to-balance',REJECTED:'admin.labels.rejected-with-a-documented-reason',EXPIRED:'admin.labels.deadline-expired-without-approval'});
export interface WalletRulesForm{isEnabled:boolean;scope:'demo'|'real';minTopupYer:string;maxTopupYer:string;maxBalanceYer:string;maxSpendPerOrderYer:string;topupDeadlineHours:string;confirmRealActivation:boolean;reason:string}
export const walletFormFromRules=(r:WalletRulesView):WalletRulesForm=>({isEnabled:r.isEnabled,scope:r.scope,minTopupYer:String(r.minTopupYer),maxTopupYer:String(r.maxTopupYer),maxBalanceYer:String(r.maxBalanceYer),maxSpendPerOrderYer:String(r.maxSpendPerOrderYer),topupDeadlineHours:String(r.topupDeadlineHours),confirmRealActivation:false,reason:''});
export function buildWalletRulesBody(form:WalletRulesForm,version:number):Record<string,unknown>|{error:string}{
 const num=(v:string,label:string)=>{const n=Number(v);return Number.isInteger(n)&&n>0?n:null};
 const minTopupYer=num(form.minTopupYer,tt('admin.labels.minimum-top-up-limit'));
 const maxTopupYer=num(form.maxTopupYer,tt('admin.labels.maximum-top-up-limit'));
 const maxBalanceYer=num(form.maxBalanceYer,tt('admin.labels.balance-limit'));
 const maxSpendPerOrderYer=num(form.maxSpendPerOrderYer,tt('admin.labels.spending-limit'));
 const topupDeadlineHours=num(form.topupDeadlineHours,tt('admin.labels.top-up-deadline'));
 if(!minTopupYer||!maxTopupYer||!maxBalanceYer||!maxSpendPerOrderYer||!topupDeadlineHours)return{error:tt('admin.labels.all-limits-are-positive-whole-numbers')};
 if(maxTopupYer<minTopupYer||maxBalanceYer<maxTopupYer)return{error:tt('admin.labels.limits-are-inconsistent-maximum-top-up-must-not')};
 if(form.reason.trim().length<3)return{error:tt('admin.labels.a-documented-reason-is-required-to-change-wallet')};
 return{isEnabled:form.isEnabled,scope:form.scope,minTopupYer,maxTopupYer,maxBalanceYer,maxSpendPerOrderYer,topupDeadlineHours,version,reason:form.reason.trim(),...(form.confirmRealActivation?{confirmRealActivation:true}:{})};
}

/** الدفعة 56: سؤال منتج قبل الشراء لإشراف الإدارة وبلاغاته. */
export interface ProductQuestion{id:string;productId:string;product:{id:string;slug?:string;nameAr:string;nameEn:string;isDemo:boolean;status?:string;archived?:boolean;deleted?:boolean};sellerId:string;seller:{id:string;slug?:string;nameAr:string;nameEn:string;isDemo:boolean;status?:string};customerId?:string;customerDisplayName:string|null;questionText:string;status:'pending'|'answered'|'hidden'|'deleted';answerText:string|null;answeredAt:string|null;answerEditedCount:number;answerDeletedCount?:number;answerLastDeletedAt?:string|null;questionEditedCount:number;hiddenReason?:string|null;hiddenFromStatus?:string|null;openReports?:number;version:number;createdAt:string;updatedAt:string}
export interface ProductQuestionReport{id:string;category:string;details:string;status:string;reporterRole:string;decidedAt:string|null;decisionReason:string|null;question:ProductQuestion;createdAt:string}
export function questionStatusLabel(status:ProductQuestion['status']):string{
  return tt(status==='pending'?'admin.questions.statusPending':status==='answered'?'admin.questions.statusAnswered':status==='hidden'?'admin.questions.statusHidden':'admin.questions.statusDeleted');
}

export interface AdminStoreClosure {
  id: string; sellerId: string;
  state: 'scheduled' | 'active' | 'ended' | 'cancelled';
  startsAt: string; endsAt: string; effectiveEndsAt: string;
  messageAr: string | null; messageEn: string | null;
  version: number;
  seller: { id: string; nameAr: string; nameEn: string;
    slug?: string; status: string; isDemo: boolean };
}
export interface AdminStoreClosuresOverview {
  items: AdminStoreClosure[]; page: number; pageSize: number;
  total: number; totalPages: number; maxPageSize: number;
  counts: { scheduled: number; active: number; ended: number;
    cancelled: number; total: number };
  serverNow: string; timezone: string;
}
