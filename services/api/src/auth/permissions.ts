/**
 * الدفعة 18: أدوار إدارة فرعية وصلاحيات دقيقة مفروضة خادمياً.
 *
 * المالك كل شيء. العمليات: طلبات وتوصيل. المالية: تسويات واسترداد
 * وتقارير مالية. المراجعة: بائعون ودفع ومنتجات. الدعم: منازعات
 * وإرجاعات ومراجعات. التقارير: قراءة تقارير فقط، لا كتابة إطلاقاً.
 * إدارة الموظفين والتدقيق الموحد للمالك فقط.
 */

export type StaffRole =
  | 'owner'
  | 'operations'
  | 'finance'
  | 'reviewer'
  | 'support'
  | 'readonly';

export const STAFF_ROLES: readonly StaffRole[] = [
  'owner',
  'operations',
  'finance',
  'reviewer',
  'support',
  'readonly',
] as const;

export type StaffStatus = 'active' | 'suspended';

export type Permission =
  | 'orders:read'
  | 'orders:write'
  | 'delivery:read'
  | 'delivery:write'
  | 'delivery_fees:read'
  | 'delivery_fees:write'
  | 'finance:read'
  | 'finance:write'
  | 'payments:read'
  | 'payments:review'
  | 'payments:refund'
  | 'sellers:read'
  | 'sellers:write'
  | 'products:read'
  | 'products:write'
  | 'inventory:read'
  | 'inventory:write'
  | 'support:read'
  | 'support:write'
  | 'reports:read'
  | 'launch:read'
  | 'launch:write'
  | 'promotions:read'
  | 'promotions:write'
  | 'staff:manage'
  | 'security:read'
  | 'security:write'
  | 'notifications:read'
  | 'notifications:write'
  | 'regions:read'
  | 'regions:write'
  | 'ops:read'
  | 'ops:write'
  | 'content:read'
  | 'content:write'
  | 'content:publish'
  | 'audit:read'
  | 'audit:export'
  | 'risk:read'
  | 'risk:write'
  | 'risk:decide'
  | 'tasks:read'
  | 'tasks:write'
  | 'tasks:assign'
  | 'tasks:export'
  | 'scheduler:read'
  | 'scheduler:write'
  | 'catalog:read'
  | 'catalog:write'
  | 'loyalty:read'
  | 'loyalty:write'
  | 'loyalty:adjust'
  | 'onboarding:read'
  | 'onboarding:write'
  | 'onboarding:review'
  | 'referrals:read'
  | 'referrals:write'
  | 'wallet:read'
  | 'wallet:write';

export const ALL_PERMISSIONS: readonly Permission[] = [
  'orders:read', 'orders:write', 'delivery:read', 'delivery:write',
  'delivery_fees:read', 'delivery_fees:write', 'finance:read',
  'finance:write', 'payments:read', 'payments:review', 'payments:refund',
  'sellers:read', 'sellers:write', 'products:read', 'products:write',
  'inventory:read', 'inventory:write',
  'support:read', 'support:write', 'reports:read', 'launch:read',
  'launch:write', 'promotions:read', 'promotions:write',
  'staff:manage', 'security:read', 'security:write',
  'notifications:read', 'notifications:write', 'regions:read', 'regions:write',
  'ops:read', 'ops:write', 'content:read', 'content:write',
  'content:publish',
  'audit:read', 'audit:export', 'risk:read', 'risk:write', 'risk:decide',
  'tasks:read', 'tasks:write', 'tasks:assign', 'tasks:export',
  'scheduler:read', 'scheduler:write', 'catalog:read', 'catalog:write',
  'loyalty:read', 'loyalty:write', 'loyalty:adjust',
  'onboarding:read', 'onboarding:write', 'onboarding:review',
  'referrals:read', 'referrals:write',
  'wallet:read', 'wallet:write',
] as const;

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  owner: ALL_PERMISSIONS,
  operations: [
    'orders:read', 'orders:write', 'delivery:read', 'delivery:write',
    'delivery_fees:read', 'launch:read', 'promotions:read',
    'inventory:read', 'notifications:read', 'notifications:write',
    'regions:read', 'regions:write',
    'content:read', 'content:write', 'content:publish',
    'risk:read', 'risk:write',
    'tasks:read', 'tasks:write', 'tasks:assign', 'tasks:export',
    'scheduler:read', 'scheduler:write', 'catalog:read', 'catalog:write',
    'loyalty:read', 'referrals:read',
    'onboarding:read', 'onboarding:write', 'onboarding:review',
  ],
  finance: [
    'orders:read', 'finance:read', 'finance:write', 'payments:read',
    'payments:refund', 'delivery:read', 'delivery_fees:read',
    'reports:read', 'support:read', 'launch:read',
    'promotions:read', 'promotions:write', 'notifications:read', 'regions:read',
    'risk:read', 'risk:write', 'risk:decide',
    'tasks:read', 'tasks:write', 'tasks:assign', 'tasks:export',
    'scheduler:read', 'catalog:read',
    'loyalty:read', 'loyalty:write', 'loyalty:adjust',
    'referrals:read', 'referrals:write',
    'wallet:read', 'wallet:write',
  ],
  reviewer: [
    'sellers:read', 'sellers:write', 'payments:read', 'payments:review',
    'products:read', 'products:write', 'inventory:read', 'inventory:write',
    'notifications:read', 'regions:read', 'content:read',
    'risk:read', 'risk:write', 'risk:decide',
    'tasks:read', 'tasks:write', 'scheduler:read',
    'catalog:read', 'catalog:write',
    'onboarding:read', 'onboarding:review',
  ],
  support: [
    'orders:read', 'payments:read', 'support:read', 'support:write',
    'launch:read', 'inventory:read', 'notifications:read', 'regions:read',
    'content:read', 'content:write', 'risk:read', 'risk:write',
    'tasks:read', 'tasks:write', 'scheduler:read', 'catalog:read',
    'loyalty:read', 'referrals:read', 'onboarding:read',
  ],
  readonly: ['reports:read', 'launch:read'],
};

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as readonly string[]).includes(value);
}

export function permissionsOf(role: StaffRole | undefined): Permission[] {
  return role ? [...ROLE_PERMISSIONS[role]] : [];
}

export function hasPermission(
  role: StaffRole | undefined,
  permission: Permission,
): boolean {
  return !!role && ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * خريطة مسار -> صلاحية لكل مسارات الإدارة القائمة والمشتركة التي
 * يستخدمها الإدارة. أي مسار /admin/ غير موجود هنا يُرفض لغير المالك
 * (فشل مغلق) حتى لا يتسرب مسار جديد بلا تصنيف.
 */
interface RoutePermission {
  method: string;
  pattern: string;
  permission: Permission | Permission[];
  /** مسار مشترك مع أدوار أخرى: يُفرض على الإدارة فقط. */
  shared?: boolean;
}

const R = (
  method: string,
  pattern: string,
  permission: Permission | Permission[],
  shared = false,
): RoutePermission => ({ method, pattern, permission, shared });

export const ROUTE_PERMISSIONS: readonly RoutePermission[] = [
  // مشتركة: طلبات وتتبع ودفع طلب وأدلة ما بعد بيع
  R('GET', '/orders', 'orders:read', true),
  R('GET', '/orders/:id', 'orders:read', true),
  R('PATCH', '/orders/:id/status', 'orders:write', true),
  R('POST', '/orders/:id/cancel', 'orders:write', true),
  R('GET', '/orders/:id/tracking', 'orders:read', true),
  R('GET', '/orders/:id/payment', 'payments:read', true),
  // طلبات فرعية وفواتير (الدفعة 44): مشتركة عميل/بائع/إدارة،
  // وتُفرض على الإدارة مالية قراءة/كتابة؛ إبطال وإشعار دائن
  // كتابة مالية فقط. لا مسار فواتير غير مصنف.
  R('GET', '/orders/:id/suborders', ['finance:read', 'orders:read'], true),
  R('GET', '/suborders', 'finance:read', true),
  R('GET', '/suborders/:id', 'finance:read', true),
  R('POST', '/suborders/:id/invoice', 'finance:write', true),
  R('GET', '/invoices', 'finance:read', true),
  R('GET', '/invoices/:id', 'finance:read', true),
  R('GET', '/invoices/:id/export', 'finance:read', true),
  R('POST', '/admin/invoices/:id/void', 'finance:write'),
  R('POST', '/admin/invoices/:id/credit-notes', 'finance:write'),
  R('POST', '/disputes/:id/evidence/upload-intent', 'support:write', true),
  R('POST', '/returns/:id/evidence/upload-intent', 'support:write', true),
  R('GET', '/auth/audit', 'audit:read'),

  // طلبات وتوصيل (عمليات)
  R('GET', '/admin/orders', 'orders:read'),
  R('GET', '/admin/drivers', 'delivery:read'),
  // الدفعة 70: قائمة إتاحة السائقين قراءة توصيل.
  R('GET', '/admin/drivers/availability', 'delivery:read'),
  // الدفعة 71: إعلانات متجر قراءة/إخفاء بصلاحيات بائعين.
  R('GET', '/admin/seller-announcements', 'sellers:read'),
  R('POST', '/admin/seller-announcements/:id/hide', 'sellers:write'),
  R('POST', '/admin/orders/:id/assign-driver', 'delivery:write'),
  R('POST', '/admin/shipments/:id/confirm-delivery', 'delivery:write'),
  R('POST', '/admin/shipments/:id/regenerate-otp', 'delivery:write'),
  R('POST', '/admin/shipments/:id/cod-collection', 'delivery:write'),
  R('POST', '/admin/shipments/:id/settle', 'finance:write'),
  R('GET', '/admin/reports/cod', ['delivery:read', 'reports:read']),
  R('GET', '/admin/reports/financial', ['finance:read', 'reports:read']),
  R('GET', '/admin/coupons/audit', 'finance:read'),
  // عروض وكوبونات (الدفعة 19): كتابة مالية حساسة للمالك والمالية،
  // قراءة للعمليات أيضاً؛ مراجعة/دعم/تقارير بلا وصول.
  R('GET', '/admin/coupons', 'promotions:read'),
  R('POST', '/admin/coupons', 'promotions:write'),
  R('POST', '/admin/coupons/deactivate-all', 'promotions:write'),
  R('POST', '/admin/coupons/activate-all', 'promotions:write'),
  R('GET', '/admin/coupons/:code', 'promotions:read'),
  R('PATCH', '/admin/coupons/:code', 'promotions:write'),
  R('POST', '/admin/coupons/:code/deactivate', 'promotions:write'),
  R('POST', '/admin/coupons/:code/activate', 'promotions:write'),
  R('POST', '/admin/coupons/:code/duplicate', 'promotions:write'),

  // منتجات وصور (مراجعة)
  R('GET', '/admin/products', 'products:read'),
  R('GET', '/admin/products/audit', 'products:read'),
  R('GET', '/admin/products/:id', 'products:read'),
  R('POST', '/admin/products/:id/suspend', 'products:write'),
  R('POST', '/admin/products/:id/unsuspend', 'products:write'),
  // عمليات مخزون متقدمة (الدفعة 21): قراءة عمليات/دعم/مراجعة،
  // كتابة مراجعة/مالك؛ نسخ/أرشفة/جماعي بصلاحية منتجات.
  R('GET', '/admin/inventory/alerts', 'inventory:read'),
  R('GET', '/admin/inventory/movements', 'inventory:read'),
  R('POST', '/admin/inventory/variants/:id/adjust', 'inventory:write'),
  R('PATCH', '/admin/inventory/variants/:id/threshold', 'inventory:write'),
  R('GET', '/admin/catalog/export', 'inventory:read'),
  R('POST', '/admin/products/bulk', 'products:write'),
  R('POST', '/admin/products/:id/duplicate', 'products:write'),
  R('POST', '/admin/products/:id/archive', 'products:write'),
  R('POST', '/admin/products/:id/restore', 'products:write'),
  R('GET', '/admin/product-images', 'products:read'),
  R('POST', '/admin/product-images/cleanup', 'products:write'),
  R('GET', '/admin/product-images/:id/audit', 'products:read'),
  R('DELETE', '/admin/product-images/:id', 'products:write'),

  // بائعون (مراجعة)
  R('GET', '/admin/seller-applications', 'sellers:read'),
  R('GET', '/admin/seller-applications/:id', 'sellers:read'),
  R('POST', '/admin/seller-applications/:id/approve', 'sellers:write'),
  R('POST', '/admin/seller-applications/:id/reject', 'sellers:write'),
  R('POST', '/admin/seller-applications/:id/suspend', 'sellers:write'),
  R('POST', '/admin/seller-applications/:id/reactivate', 'sellers:write'),
  // الدفعة 55: قراءة إدارة لحالة إغلاق متجر مؤقت — مراجعة/مالك
  // بصلاحية بائعين قراءة؛ لا إلغاء إداري لإغلاق بائع في الدفعة.
  R('GET', '/admin/sellers/:id/store-closure', 'sellers:read'),
  // الدفعة 69: قائمة إغلاقات عبر البائعين وإلغاء إداري بسبب.
  R('GET', '/admin/store-closures', 'sellers:read'),
  R('POST', '/admin/sellers/:id/store-closure/:closureId/cancel', 'sellers:write'),

  // دفع تحويل يدوي: حسابات ومراجعة للمراجع/المالك، ردّ للمالية
  R('GET', '/admin/manual-transfer/accounts', 'payments:read'),
  R('POST', '/admin/manual-transfer/accounts', 'staff:manage'),
  R('PATCH', '/admin/manual-transfer/accounts/:id', 'staff:manage'),
  R('GET', '/admin/payments', 'payments:read'),
  R('GET', '/admin/payments/:id', 'payments:read'),
  R('POST', '/admin/payments/expire-due', 'payments:review'),
  R('POST', '/admin/payment-receipts/cleanup', 'payments:review'),
  R('POST', '/admin/payments/:id/start-review', 'payments:review'),
  R('POST', '/admin/payments/:id/approve', 'payments:review'),
  R('POST', '/admin/payments/:id/reject', 'payments:review'),
  R('POST', '/admin/payments/:id/refund-pending', 'payments:refund'),
  R('POST', '/admin/payments/:id/refund-paid', 'payments:refund'),
  R('GET', '/admin/reports/manual-transfer', ['finance:read', 'reports:read']),

  // مالية بائعين وتسويات وعمولة
  R('GET', '/admin/seller-payables', 'finance:read'),
  R('GET', '/admin/seller-settlements', 'finance:read'),
  R('GET', '/admin/seller-settlements/:id', 'finance:read'),
  R('POST', '/admin/seller-settlements', 'finance:write'),
  R('POST', '/admin/seller-settlements/:id/submit', 'finance:write'),
  R('POST', '/admin/seller-settlements/:id/approve', 'finance:write'),
  R('POST', '/admin/seller-settlements/:id/reject', 'finance:write'),
  R('POST', '/admin/seller-settlements/:id/process', 'finance:write'),
  R('POST', '/admin/seller-settlements/:id/pay', 'finance:write'),
  R('POST', '/admin/seller-settlements/:id/cancel', 'finance:write'),
  R('POST', '/admin/seller-settlements/:id/reverse', 'finance:write'),
  R('POST', '/admin/seller-payables/:id/debit-repayment', 'finance:write'),
  R('GET', '/admin/commission-rules', 'finance:read'),
  R('POST', '/admin/commission-rules', 'staff:manage'),
  R('GET', '/admin/reports/seller-settlements', ['finance:read', 'reports:read']),

  // ما بعد البيع: دعم ومنازعات وإرجاعات، واسترداد للمالية
  R('PATCH', '/admin/after-sales/policy', 'staff:manage'),
  R('GET', '/admin/reviews', 'support:read'),
  R('POST', '/admin/reviews/:id/hide', 'support:write'),
  R('POST', '/admin/reviews/:id/restore', 'support:write'),
  R('GET', '/admin/review-reports', 'support:read'),
  R('POST', '/admin/review-reports/:id/action', 'support:write'),
  R('POST', '/admin/review-reports/:id/dismiss', 'support:write'),
  // أسئلة منتج قبل الشراء (الدفعة 56): إشراف دعم كالمراجعات —
  // قراءة support:read وإخفاء/استعادة/حسم بلاغ support:write.
  R('GET', '/admin/product-questions', 'support:read'),
  R('POST', '/admin/product-questions/:id/hide', 'support:write'),
  R('POST', '/admin/product-questions/:id/restore', 'support:write'),
  R('GET', '/admin/product-question-reports', 'support:read'),
  R('POST', '/admin/product-question-reports/:id/action', 'support:write'),
  R('POST', '/admin/product-question-reports/:id/dismiss', 'support:write'),
  R('GET', '/admin/disputes', 'support:read'),
  R('GET', '/admin/disputes/:id', 'support:read'),
  R('POST', '/admin/disputes/:id/messages', 'support:write'),
  R('POST', '/admin/disputes/:id/start-review', 'support:write'),
  R('POST', '/admin/disputes/:id/request-customer', 'support:write'),
  R('POST', '/admin/disputes/:id/request-seller', 'support:write'),
  R('POST', '/admin/disputes/:id/resolve', 'support:write'),
  R('POST', '/admin/disputes/:id/reject', 'support:write'),
  R('POST', '/admin/disputes/:id/close', 'support:write'),
  R('GET', '/admin/returns', 'support:read'),
  R('GET', '/admin/returns/:id', 'support:read'),
  R('POST', '/admin/returns/:id/approve', 'support:write'),
  R('POST', '/admin/returns/:id/reject', 'support:write'),
  R('POST', '/admin/returns/:id/pickup-pending', 'support:write'),
  R('POST', '/admin/returns/:id/received', 'support:write'),
  R('POST', '/admin/returns/:id/inspect', 'support:write'),
  R('POST', '/admin/returns/:id/complete', 'support:write'),
  R('POST', '/admin/returns/:id/cancel', 'support:write'),
  // استلام إرجاع ميداني (الدفعة 20): تعيين/جدولة عمليات أو دعم،
  // تجاوز استلام دعم، توريد/تحصيل رسم مالية؛ لا مسار غير مصنّف.
  R('GET', '/admin/return-pickups', ['delivery:read', 'support:read']),
  R('GET', '/admin/return-pickups/:id', ['delivery:read', 'support:read']),
  R('POST', '/admin/returns/:id/assign-pickup', ['delivery:write', 'support:write']),
  R('POST', '/admin/returns/:id/reassign-pickup', ['delivery:write', 'support:write']),
  R('POST', '/admin/return-pickups/:id/cancel-assignment', ['delivery:write', 'support:write']),
  R('POST', '/admin/return-pickups/:id/reschedule', ['delivery:write', 'support:write']),
  R('POST', '/admin/return-pickups/:id/regenerate-code', ['delivery:write', 'support:write']),
  R('POST', '/admin/return-pickups/:id/override-collect', 'support:write'),
  R('POST', '/admin/return-pickups/:id/fee-remitted', 'finance:write'),
  R('POST', '/admin/returns/:id/pickup-fee-cash', 'finance:write'),
  R('POST', '/admin/returns/:id/refunds', 'finance:write'),
  R('GET', '/admin/refunds', ['finance:read', 'support:read']),
  R('GET', '/admin/refunds/:id', ['finance:read', 'support:read']),
  R('POST', '/admin/refunds/:id/approve', 'finance:write'),
  R('POST', '/admin/refunds/:id/reject', 'finance:write'),
  R('POST', '/admin/refunds/:id/execute', 'finance:write'),
  R('GET', '/admin/reports/after-sales', ['support:read', 'reports:read']),

  // دعم ومحادثات طلب (الدفعة 22): دعم يقرأ ويكتب، مالية قراءة فقط
  // (لديها support:read)، عمليات/مراجعة/تقارير بلا وصول؛ لا مسار
  // غير مصنّف. سياسة الدعم المشتركة تُفرض على الإدارة فقط.
  R('GET', '/support/policy', 'support:read', true),
  R('GET', '/admin/support/conversations', 'support:read'),
  R('GET', '/admin/support/conversations/:id', 'support:read'),
  R('POST', '/admin/support/conversations/:id/messages', 'support:write'),
  R('POST', '/admin/support/conversations/:id/read', 'support:read'),
  R('POST', '/admin/support/conversations/read-all', 'support:read'),
  R('POST', '/admin/support/conversations/unread-all', 'support:read'),
  R('POST', '/admin/support/conversations/:id/assign', 'support:write'),
  R('POST', '/admin/support/conversations/:id/request-customer', 'support:write'),
  R('POST', '/admin/support/conversations/:id/request-seller', 'support:write'),
  R('POST', '/admin/support/conversations/:id/resolve', 'support:write'),
  R('POST', '/admin/support/conversations/:id/close', 'support:write'),
  R('POST', '/admin/support/conversations/:id/reopen', 'support:write'),
  R('POST', '/admin/support/conversations/:id/invite-seller', 'support:write'),
  R('POST', '/admin/support/conversations/:id/remove-seller', 'support:write'),
  R('POST', '/admin/support/conversations/:id/messages/:messageId/hide', 'support:write'),
  R('POST', '/admin/support/conversations/:id/messages/:messageId/restore', 'support:write'),
  R('POST', '/admin/support/conversations/:id/attachments/upload-intent', 'support:write'),
  R('GET', '/admin/support/templates', 'support:read'),
  R('POST', '/admin/support/templates', 'support:write'),
  R('PATCH', '/admin/support/templates/:id', 'support:write'),
  R('POST', '/admin/support/templates/:id/deactivate', 'support:write'),
  R('POST', '/admin/support/templates/:id/activate', 'support:write'),
  R('POST', '/admin/support/templates/:id/duplicate', 'support:write'),
  R('GET', '/admin/support/policy', 'support:read'),
  R('PATCH', '/admin/support/policy', 'support:write'),
  R('POST', '/admin/support/escalations/run', 'support:write'),
  R('POST', '/admin/support/attachments/cleanup', 'support:write'),

  // تشغيل وإطلاق ورسوم توصيل
  R('GET', '/admin/reports/operations', 'reports:read'),
  // تقارير بائع/سائق متقدمة (الدفعة 28): عرض بائع مالي لمالية/تقارير،
  // عرض سائق لعمليات/مالية/تقارير؛ التصدير الجماعي أضيق (مالية للبائعين
  // وعمليات/مالية للسائقين) فلا تصدير لدور التقارير وحده. مراجعة/دعم 403.
  R('GET', '/admin/reports/sellers', ['finance:read', 'reports:read']),
  R('GET', '/admin/reports/sellers/export', 'finance:read'),
  R('GET', '/admin/reports/drivers', ['delivery:read', 'finance:read', 'reports:read']),
  R('GET', '/admin/reports/drivers/export', ['delivery:read', 'finance:read']),
  R('GET', '/admin/reports/audit', 'audit:read'),
  R('GET', '/admin/launch-checklist/sanaa', 'launch:read'),
  R('PATCH', '/admin/launch-checklist/sanaa/:key', 'launch:write'),
  R('GET', '/admin/delivery-zones', 'delivery_fees:read'),
  R('POST', '/admin/delivery-zones', 'delivery_fees:write'),
  R('POST', '/admin/delivery-zones/:id/duplicate', 'delivery_fees:write'),
  R('PATCH', '/admin/delivery-zones/:id', 'delivery_fees:write'),
  R('GET', '/admin/delivery-fee-rules', 'delivery_fees:read'),
  R('POST', '/admin/delivery-fee-rules', 'delivery_fees:write'),
  R('PATCH', '/admin/delivery-fee-rules/:id', 'delivery_fees:write'),
  R('POST', '/admin/delivery-fee-rules/:id/duplicate', 'delivery_fees:write'),
  R('GET', '/admin/delivery-fee-rules/audit', 'delivery_fees:read'),
  R('GET', '/admin/delivery-fee-return-policy', 'delivery_fees:read'),
  R('PATCH', '/admin/delivery-fee-return-policy', 'delivery_fees:write'),

  // موظفون وتدقيق (مالك فقط عبر staff:manage / audit:*)
  R('GET', '/admin/staff', 'staff:manage'),
  R('POST', '/admin/staff/invite', 'staff:manage'),
  R('POST', '/admin/staff/invitations/:id/revoke', 'staff:manage'),
  R('PATCH', '/admin/staff/:id/role', 'staff:manage'),
  R('POST', '/admin/staff/:id/suspend', 'staff:manage'),
  R('POST', '/admin/staff/:id/reactivate', 'staff:manage'),
  R('POST', '/admin/staff/:id/revoke', 'staff:manage'),
  // أمان حسابات (الدفعة 23): مالك فقط افتراضياً بصلاحية صريحة
  // وسبب إلزامي وتدقيق؛ لا موظف يرى جلسات مستخدم بلا security:*.
  R('GET', '/admin/account-security/users/:id/sessions', 'security:read'),
  R('POST', '/admin/account-security/users/:id/revoke-sessions', 'security:write'),
  R('GET', '/admin/account-security/events', 'security:read'),
  R('POST', '/admin/account-security/deletions/run-due', 'security:write'),
  R('POST', '/admin/account-security/exports/cleanup', 'security:write'),
  // مركز إشعارات (الدفعة 24): فشل Outbox وقوالب — قراءة لعمليات/
  // مالية/مراجعة/دعم، كتابة وإعادة محاولة لعمليات/مالك فقط.
  R('GET', '/admin/notifications/outbox', 'notifications:read'),
  R('POST', '/admin/notifications/outbox/:id/retry', 'notifications:write'),
  R('GET', '/admin/notifications/templates', 'notifications:read'),
  R('POST', '/admin/notifications/templates', 'notifications:write'),
  R('POST', '/admin/notifications/templates/:id/duplicate', 'notifications:write'),
  R('PATCH', '/admin/notifications/templates/:id', 'notifications:write'),
  R('POST', '/admin/notifications/templates/:id/preview', 'notifications:read'),
  R('POST', '/admin/notifications/templates/:id/send-test', 'notifications:write'),
  R('GET', '/admin/notifications/audit', 'notifications:read'),

  // مناطق مرجعية (الدفعة 25): قراءة لعمليات/مالية/مراجعة/دعم،
  // كتابة ودمج ونقل واستيراد لعمليات/مالك فقط؛ تقارير بلا وصول.
  R('GET', '/admin/regions', 'regions:read'),
  R('GET', '/admin/regions/audit', 'regions:read'),
  R('GET', '/admin/regions/export', 'regions:read'),
  R('POST', '/admin/regions/import/preview', 'regions:read'),
  R('POST', '/admin/regions/import', 'regions:write'),
  R('POST', '/admin/regions/governorates', 'regions:write'),
  R('PATCH', '/admin/regions/governorates/:code', 'regions:write'),
  R('DELETE', '/admin/regions/governorates/:code', 'regions:write'),
  R('POST', '/admin/regions/districts', 'regions:write'),
  R('PATCH', '/admin/regions/districts/:gov/:code', 'regions:write'),
  R('POST', '/admin/regions/districts/:gov/:code/merge', 'regions:write'),
  R('POST', '/admin/regions/districts/:gov/:code/move', 'regions:write'),
  R('DELETE', '/admin/regions/districts/:gov/:code', 'regions:write'),
  R('POST', '/admin/regions/neighborhoods', 'regions:write'),
  R('PATCH', '/admin/regions/neighborhoods/:id', 'regions:write'),
  R('POST', '/admin/regions/neighborhoods/:id/merge', 'regions:write'),
  R('POST', '/admin/regions/neighborhoods/:id/move', 'regions:write'),
  R('DELETE', '/admin/regions/neighborhoods/:id', 'regions:write'),
  // تشغيل ونسخ ومراقبة محلية (الدفعة 26): مالك فقط — لا دور
  // فرعي آخر يملك ops:*، وغير المصنّف مغلق أصلاً.
  R('GET', '/admin/ops/health', 'ops:read'),
  R('GET', '/admin/ops/metrics', 'ops:read'),
  R('GET', '/admin/ops/backups', 'ops:read'),
  R('POST', '/admin/ops/backups/run', 'ops:write'),
  R('POST', '/admin/ops/backups/pre-migration', 'ops:write'),
  R('PATCH', '/admin/ops/backup-schedule', 'ops:write'),
  R('POST', '/admin/ops/restore-drill', 'ops:write'),
  R('GET', '/admin/ops/alerts', 'ops:read'),
  R('POST', '/admin/ops/alerts/evaluate', 'ops:write'),
  R('POST', '/admin/ops/alerts/:id/acknowledge', 'ops:write'),
  R('GET', '/admin/ops/logs', 'ops:read'),
  R('GET', '/admin/ops/logs/export', 'ops:read'),
  R('GET', '/admin/ops/audit', 'ops:read'),

  // محتوى وسياسات وموافقات (الدفعة 29): قراءة عمليات/مراجعة/دعم،
  // كتابة مسودات عمليات/دعم، نشر عمليات/مالك؛ نشر سياسة للمالك
  // وحده خادمياً مع تأكيد مراجعة قانونية. مالية/تقارير بلا وصول.
  R('GET', '/admin/content', 'content:read'),
  R('POST', '/admin/content', 'content:write'),
  R('GET', '/admin/content/audit', 'content:read'),
  R('GET', '/admin/content/consents/summary', 'content:read'),
  R('GET', '/admin/content/:id', 'content:read'),
  R('PATCH', '/admin/content/:id', 'content:write'),
  R('POST', '/admin/content/:id/duplicate', 'content:write'),
  R('POST', '/admin/content/:id/versions', 'content:write'),
  R('PATCH', '/admin/content/:id/versions/:versionId', 'content:write'),
  R('POST', '/admin/content/:id/versions/:versionId/publish', 'content:publish'),
  R('POST', '/admin/content/:id/versions/:versionId/archive', 'content:publish'),
  R('POST', '/admin/content/:id/rollback', 'content:publish'),

  // مخاطر تشغيلية دفاعية (الدفعة 35): قراءة عمليات/مالية/مراجعة/دعم،
  // تقييم وبدء مراجعة وتسجيل اعتراض بكتابة، وحسم وإعادة فتح بقرار
  // مالية/مراجعة/مالك فقط (فصل مهام: العمليات تقيّم ولا تحسم).
  // تقارير قراءة فقط بلا وصول. لا مسار يحظر/يجمّد/يلغي تلقائياً.
  R('GET', '/admin/risk/rules', 'risk:read'),
  R('GET', '/admin/risk/summary', 'risk:read'),
  R('GET', '/admin/risk/cases', 'risk:read'),
  R('GET', '/admin/risk/cases/:id', 'risk:read'),
  R('GET', '/admin/risk/cases/:id/audit', 'risk:read'),
  R('POST', '/admin/risk/evaluate', 'risk:write'),
  R('POST', '/admin/risk/cases/:id/review', 'risk:write'),
  R('POST', '/admin/risk/cases/:id/decide', 'risk:decide'),
  R('POST', '/admin/risk/cases/:id/appeal', 'risk:write'),
  R('POST', '/admin/risk/cases/:id/reopen', 'risk:decide'),

  // مهام تشغيل داخلية (الدفعة 36): قراءة وكتابة لعمليات/مالية/
  // مراجعة/دعم بعزل رؤية خادمي (مسندة/منشأة/مصعَّدة إليّ أو غير
  // مسندة بتصنيفي، وحاملو tasks:assign يرون الكل إشرافياً)؛ إسناد
  // الغير وفحص المهلة لعمليات/مالية/مالك، والتصدير أضيق من
  // القراءة (عمليات/مالية/مالك). تقارير قراءة فقط بلا وصول.
  R('GET', '/admin/tasks/summary', 'tasks:read'),
  R('GET', '/admin/tasks/assignees', 'tasks:read'),
  R('GET', '/admin/tasks/export', 'tasks:export'),
  R('GET', '/admin/tasks', 'tasks:read'),
  R('POST', '/admin/tasks', 'tasks:write'),
  R('POST', '/admin/tasks/deadline-check', 'tasks:assign'),
  R('POST', '/admin/tasks/:id/duplicate', 'tasks:write'),
  R('GET', '/admin/tasks/:id', 'tasks:read'),
  R('PATCH', '/admin/tasks/:id', 'tasks:write'),
  R('POST', '/admin/tasks/:id/assign', 'tasks:write'),
  R('POST', '/admin/tasks/:id/status', 'tasks:write'),
  R('POST', '/admin/tasks/:id/escalate', 'tasks:write'),
  R('GET', '/admin/tasks/:id/comments', 'tasks:read'),
  R('POST', '/admin/tasks/:id/comments', 'tasks:write'),
  R('POST', '/admin/tasks/:id/comments/:commentId/hide', 'tasks:write'),
  R('GET', '/admin/tasks/:id/audit', 'tasks:read'),

  // جدولة أعمال داخلية آمنة (الدفعة 37): قراءة لعمليات/مالية/
  // مراجعة/دعم، وكتابة (تفعيل/فترة/نطاق/تشغيل/إعادة/tick) لعمليات/
  // مالك فقط؛ التحكم بعمل حساس يتطلب صلاحيته الإضافية خادمياً في
  // الخدمة (local_backup: ops:write، sessions_cleanup:
  // security:write). تقارير قراءة فقط بلا وصول، ولا عمل حر من
  // المستخدم ولا عمل مالي تلقائي في الكتالوج.
  R('GET', '/admin/scheduler/jobs', 'scheduler:read'),
  R('GET', '/admin/scheduler/jobs/:key', 'scheduler:read'),
  R('PATCH', '/admin/scheduler/jobs/:key', 'scheduler:write'),
  R('POST', '/admin/scheduler/jobs/:key/run', 'scheduler:write'),
  R('GET', '/admin/scheduler/runs', 'scheduler:read'),
  R('GET', '/admin/scheduler/runs/:id', 'scheduler:read'),
  R('POST', '/admin/scheduler/runs/:id/retry', 'scheduler:write'),
  R('GET', '/admin/scheduler/audit', 'scheduler:read'),
  R('POST', '/admin/scheduler/tick', 'scheduler:write'),

  // بحث وتصنيفات شجرية ومرادفات (الدفعة 38): قراءة لعمليات/مالية/
  // مراجعة/دعم، وكتابة (إنشاء/نقل/أرشفة/ترتيب/مرادفات/حسم اقتراح
  // بائع) لعمليات/مراجعة/مالك فقط. تقارير قراءة فقط بلا وصول.
  R('GET', '/admin/catalog/categories', 'catalog:read'),
  R('POST', '/admin/catalog/categories', 'catalog:write'),
  R('POST', '/admin/catalog/categories/reorder', 'catalog:write'),
  R('POST', '/admin/catalog/categories/:id/duplicate', 'catalog:write'),
  R('PATCH', '/admin/catalog/categories/:id', 'catalog:write'),
  R('POST', '/admin/catalog/categories/:id/archive', 'catalog:write'),
  R('POST', '/admin/catalog/categories/:id/restore', 'catalog:write'),
  R('DELETE', '/admin/catalog/categories/:id', 'catalog:write'),
  R('GET', '/admin/catalog/synonyms', 'catalog:read'),
  R('POST', '/admin/catalog/synonyms', 'catalog:write'),
  R('PATCH', '/admin/catalog/synonyms/:id', 'catalog:write'),
  R('DELETE', '/admin/catalog/synonyms/:id', 'catalog:write'),
  R('GET', '/admin/catalog/category-proposals', 'catalog:read'),
  R('POST', '/admin/catalog/category-proposals/:id/approve', 'catalog:write'),
  R('POST', '/admin/catalog/category-proposals/:id/reject', 'catalog:write'),
  R('GET', '/admin/catalog/audit', 'catalog:read'),
  // ولاء ونقاط (الدفعة 39): قراءة عمليات/مالية/دعم، قواعد وانتهاء
  // مالية/مالك، تعديل نقاط مالية/مالك والحقيقي للمالك خادمياً.
  // مراجعة/تقارير بلا وصول، ولا مسار غير مصنّف.
  R('GET', '/admin/loyalty/rules', 'loyalty:read'),
  R('PATCH', '/admin/loyalty/rules', 'loyalty:write'),
  R('GET', '/admin/loyalty/report', 'loyalty:read'),
  R('GET', '/admin/loyalty/accounts', 'loyalty:read'),
  R('GET', '/admin/loyalty/accounts/:customerId', 'loyalty:read'),
  R('POST', '/admin/loyalty/accounts/:customerId/adjust', 'loyalty:adjust'),
  R('POST', '/admin/loyalty/expire-due', 'loyalty:write'),
  R('GET', '/admin/loyalty/audit', 'loyalty:read'),
  // تهيئة بائع وسائق وتدريب (الدفعة 40): قراءة عمليات/مراجعة/دعم،
  // ضبط مسار عمليات/مالك، مراجعة مستندات واعتماد/رفض/تصفير محاولات
  // عمليات/مراجعة/مالك. مالية/تقارير بلا وصول، ولا مسار غير مصنّف.
  R('GET', '/admin/onboarding/tracks', 'onboarding:read'),
  R('PATCH', '/admin/onboarding/tracks/:id', 'onboarding:write'),
  R('GET', '/admin/onboarding/report', 'onboarding:read'),
  R('GET', '/admin/onboarding/enrollments', 'onboarding:read'),
  R('GET', '/admin/onboarding/enrollments/:id', 'onboarding:read'),
  R('POST', '/admin/onboarding/enrollments/:id/documents/:submissionId/review', 'onboarding:review'),
  R('POST', '/admin/onboarding/enrollments/:id/approve', 'onboarding:review'),
  R('POST', '/admin/onboarding/enrollments/:id/reject', 'onboarding:review'),
  R('POST', '/admin/onboarding/enrollments/:id/reset-quiz', 'onboarding:review'),
  R('GET', '/admin/onboarding/certificates', 'onboarding:read'),
  R('GET', '/admin/onboarding/audit', 'onboarding:read'),
  // إحالات (الدفعة 45): قراءة عمليات/مالية/دعم، قواعد ومراجعة
  // وعكس وتقييم وانتهاء وتصدير مالية/مالك، والحقيقي للمالك
  // خادمياً. مراجعة/تقارير بلا وصول، ولا مسار غير مصنّف.
  R('GET', '/admin/referrals/rules', 'referrals:read'),
  R('PATCH', '/admin/referrals/rules', 'referrals:write'),
  R('GET', '/admin/referrals/report', 'referrals:read'),
  R('GET', '/admin/referrals/export', 'referrals:write'),
  R('GET', '/admin/referrals', 'referrals:read'),
  R('POST', '/admin/referrals/:id/review', 'referrals:write'),
  R('POST', '/admin/referrals/:id/reverse', 'referrals:write'),
  R('POST', '/admin/referrals/evaluate-order', 'referrals:write'),
  R('POST', '/admin/referrals/expire-due', 'referrals:write'),
  R('GET', '/admin/referrals/audit', 'referrals:read'),
  // الدفعة 46: محفظة نقدية — مالية فقط، فشل-مغلق لكل مسار.
  R('GET', '/admin/wallet/rules', 'wallet:read'),
  R('PATCH', '/admin/wallet/rules', 'wallet:write'),
  R('GET', '/admin/wallet/report', 'wallet:read'),
  R('GET', '/admin/wallet/accounts', 'wallet:read'),
  R('GET', '/admin/wallet/accounts/:customerId', 'wallet:read'),
  R('GET', '/admin/wallet/entries', 'wallet:read'),
  R('GET', '/admin/wallet/topups', 'wallet:read'),
  R('GET', '/admin/wallet/topups/:id', 'wallet:read'),
  R('POST', '/admin/wallet/topups/:id/start-review', 'wallet:write'),
  R('POST', '/admin/wallet/topups/:id/approve', 'wallet:write'),
  R('POST', '/admin/wallet/topups/:id/reject', 'wallet:write'),
  R('POST', '/admin/wallet/topups/expire-due', 'wallet:write'),
  R('GET', '/admin/wallet/export', 'wallet:write'),
  R('GET', '/admin/wallet/audit', 'wallet:read'),
  R('GET', '/admin/audit', 'audit:read'),
  R('GET', '/admin/audit/export', 'audit:export'),
];

function patternMatches(pattern: string, path: string): boolean {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return false;
  return a.every((seg, i) => seg.startsWith(':') || seg === b[i]);
}

/** الصلاحية المطلوبة لمسار، أو undefined إن لم يكن مسار إدارة مصنّفاً. */
export function requiredPermission(
  method: string,
  path: string,
): { permission: Permission | Permission[]; shared: boolean } | undefined {
  const clean = path.split('?')[0].replace(/\/+$/, '') || '/';
  // الأطول/الأكثر تحديداً أولاً حتى لا يبتلع :id مساراً حرفياً.
  const sorted = [...ROUTE_PERMISSIONS].sort(
    (x, y) =>
      x.pattern.split(':').length - y.pattern.split(':').length ||
      y.pattern.length - x.pattern.length,
  );
  for (const route of sorted) {
    if (route.method === method && patternMatches(route.pattern, clean)) {
      return { permission: route.permission, shared: !!route.shared };
    }
  }
  return undefined;
}

export function isAdminPath(path: string): boolean {
  const clean = path.split('?')[0];
  return clean === '/admin' || clean.startsWith('/admin/');
}
