import { describe, expect, it } from 'vitest';
import {
  canTransitionSellerOrder,
  deliveryFeeBearerLabel,
  guardSellerPrivacy,
  PAYMENT_STATUS_LABEL,
  paymentBlocksSellerTransition,
  sellerPaymentHint,
  PAYABLE_STATUS_LABEL,
  SETTLEMENT_STATUS_LABEL,
  DISPUTE_STATUS_LABEL,
  RETURN_STATUS_LABEL,
  imageSrc,
  productImageSrc,
  validateImageFile,
  minPrice,
  overviewStats,
  productShareUrl,
  totalStock,
  validateProductForm,
  variantPrice,
  type ManagedProduct,
  type ProductFormInput,
  type SellerOrder,
  SUPPORT_STATUS_LABEL,
  supportWaitingLabel,
  buildSupportConversationsQuery,
  validateSupportImage,contentPath,isSafeContentLink,missingRequiredConsents,consentStatusLabel,type ConsentState, selectableCategories, categoryOptionLabel, PROPOSAL_STATUS_LABEL } from './logic';
import { ACCOUNT_STATUS_LABEL, exportStatusLabel, isValidOtpCode, sessionDeviceLabel } from './logic';

function product(over: Partial<ManagedProduct>): ManagedProduct {
  return {
    id: 'p1',
    sku: 'SKU-1',
    categoryId: 'c1',
    sellerId: 's1',
    nameAr: 'عسل يمني',
    nameEn: 'Honey',
    descriptionAr: 'وصف',
    priceYer: 10000,
    variants: [
      { id: 'v1', sku: 'SKU-1-A', nameAr: 'صغير', nameEn: '', priceDeltaYer: 0, stock: 3, attributes: {} },
      { id: 'v2', sku: 'SKU-1-B', nameAr: 'كبير', nameEn: '', priceDeltaYer: 5000, stock: 0, attributes: {} },
    ],
    tags: [],
    images: [],
    lowStockThreshold: 5,
    status: 'published',
    stockSummary: {
      totalStock: 3,
      purchasableVariantCount: 1,
      lowStock: true,
      lowStockVariantIds: ['v1', 'v2'],
      outOfStockVariantIds: ['v2'],
    },
    isDemo: false,
    ...over,
  };
}

function order(over: Partial<SellerOrder>): SellerOrder {
  return {
    id: 'o1',
    orderNumber: 'YM-1',
    status: 'pending_confirmation',
    governorateCode: 'sanaa-city',
    districtCode: 'sanaa-city-1',
    items: [],
    sellerSubtotalYer: 10000,
    currency: 'YER',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    shipmentStatus: null,
    ...over,
  };
}

describe('overviewStats', () => {
  it('يحسب الحالات والمخزون المنخفض والطلبات ومبيعات COD بلا الملغاة', () => {
    const products = [
      product({ id: 'p1', status: 'published' }),
      product({
        id: 'p2',
        status: 'draft',
        stockSummary: { totalStock: 50, purchasableVariantCount: 2, lowStock: false, lowStockVariantIds: [], outOfStockVariantIds: [] },
      }),
      product({ id: 'p3', status: 'suspended', suspendedBy: 'admin' }),
    ];
    const orders = [
      order({ id: 'o1', status: 'pending_confirmation', sellerSubtotalYer: 10000 }),
      order({ id: 'o2', status: 'preparing', sellerSubtotalYer: 20000 }),
      order({ id: 'o3', status: 'cancelled', sellerSubtotalYer: 99000 }),
      order({ id: 'o4', status: 'delivered', sellerSubtotalYer: 5000 }),
    ];
    const s = overviewStats(products, orders);
    expect(s).toMatchObject({
      totalProducts: 3,
      publishedCount: 1,
      draftCount: 1,
      suspendedCount: 1,
      lowStockCount: 2,
      totalOrders: 4,
      newOrdersCount: 1,
      preparingOrdersCount: 1,
      codSalesYer: 35000,
    });
  });

  it('قوائم فارغة تعطي أصفاراً', () => {
    expect(overviewStats([], []).codSalesYer).toBe(0);
    expect(overviewStats([], []).publishedCount).toBe(0);
  });
});

describe('أسعار ومخزون', () => {
  it('variantPrice وminPrice وtotalStock', () => {
    const p = product({});
    expect(variantPrice(p, p.variants[1])).toBe(15000);
    expect(minPrice(p)).toBe(10000);
    expect(totalStock(p)).toBe(3);
    expect(minPrice(product({ variants: [] }))).toBe(10000);
  });
});

describe('canTransitionSellerOrder', () => {
  it('تأكيد ثم تجهيز فقط', () => {
    expect(canTransitionSellerOrder('pending_confirmation')).toBe('confirmed');
    expect(canTransitionSellerOrder('confirmed')).toBe('preparing');
    expect(canTransitionSellerOrder('preparing')).toBeNull();
    expect(canTransitionSellerOrder('out_for_delivery')).toBeNull();
    expect(canTransitionSellerOrder('delivered')).toBeNull();
    expect(canTransitionSellerOrder('cancelled')).toBeNull();
  });
});

const validForm: ProductFormInput = {
  sku: 'HONEY-1',
  categoryId: 'c1',
  nameAr: 'عسل سدر يمني',
  nameEn: 'Honey',
  descriptionAr: 'عسل طبيعي',
  priceYer: '10000',
  lowStockThreshold: '5',
  tags: 'عسل, سدر',
  images: 'https://example.com/a.jpg\nproducts/honey/1.jpg',
  variants: [
    { sku: 'HONEY-1-A', nameAr: 'صغير', priceDeltaYer: '0', stock: '10', isActive: true },
  ],
  status: 'published',
};

describe('validateProductForm', () => {
  it('نموذج صالح للنشر بلا أخطاء', () => {
    expect(validateProductForm(validForm)).toEqual([]);
  });

  it('اسم عربي بلا حروف عربية وSKU عربي وسعر غير موجب', () => {
    const errors = validateProductForm({
      ...validForm,
      sku: 'عسل-1',
      nameAr: 'Honey only',
      priceYer: '0',
    });
    expect(errors.some((e) => e.includes('SKU'))).toBe(true);
    expect(errors.some((e) => e.includes('حروفاً عربية'))).toBe(true);
    expect(errors.some((e) => e.includes('عدداً صحيحاً موجباً'))).toBe(true);
  });

  it('النشر بلا متغير قابل للشراء مرفوض، والمسودة مقبولة', () => {
    const noStock: ProductFormInput = {
      ...validForm,
      variants: [{ sku: 'HONEY-1-A', nameAr: 'صغير', priceDeltaYer: 0, stock: 0, isActive: true }],
    };
    expect(validateProductForm(noStock).some((e) => e.includes('للنشر'))).toBe(true);
    expect(validateProductForm({ ...noStock, status: 'draft' })).toEqual([]);
    expect(
      validateProductForm({ ...validForm, variants: [] }).some((e) => e.includes('للنشر')),
    ).toBe(true);
  });

  it('SKU متغيرات مكررة ومخزون/فرق سعر غير صحيحين وصورة غير صالحة', () => {
    const errors = validateProductForm({
      ...validForm,
      images: 'ftp://example.com/a.jpg',
      variants: [
        { sku: 'HONEY-1-A', nameAr: 'صغير', priceDeltaYer: '1.5', stock: '-2', isActive: true },
        { sku: 'honey-1-a', nameAr: 'كبير', priceDeltaYer: 0, stock: 5, isActive: true },
      ],
    });
    expect(errors.some((e) => e.includes('مكرر'))).toBe(true);
    expect(errors.some((e) => e.includes('فرق السعر'))).toBe(true);
    expect(errors.some((e) => e.includes('المخزون'))).toBe(true);
    expect(errors.some((e) => e.includes('صورة غير صالحة'))).toBe(true);
  });

  it('سعر وحدة غير موجب بسبب فرق سالب كبير', () => {
    const errors = validateProductForm({
      ...validForm,
      variants: [
        { sku: 'HONEY-1-A', nameAr: 'صغير', priceDeltaYer: -10000, stock: 5, isActive: true },
      ],
    });
    expect(errors.some((e) => e.includes('سعر الوحدة'))).toBe(true);
  });
});

describe('guardSellerPrivacy', () => {
  it('يحذف رمز التسليم وبصمته والرموز من كل استجابة', () => {
    const body = {
      data: {
        shipment: {
          deliveryOtp: '123456',
          deliveryOtpHash: 'h',
          deliveryOtpPlainForCustomer: '123456',
          status: 'assigned',
        },
        tokens: { accessToken: 'a', refreshToken: 'r' },
      },
    };
    const out = JSON.stringify(guardSellerPrivacy(body, 'seller/products'));
    expect(out).not.toContain('123456');
    expect(out).not.toContain('deliveryOtp');
    expect(out).not.toContain('accessToken');
    expect(out).toContain('assigned');
  });

  it('يحذف بيانات العميل من طلبات البائع ومن تغيير الحالة، ويبقي عناصر البائع', () => {
    const body = {
      data: [
        {
          id: 'o1',
          orderNumber: 'YM-1',
          phone: '777000000',
          address: 'شارع حدة',
          customerId: 'u1',
          recipientName: 'فلان',
          street: 'حدة',
          landmark: 'قرب السوق',
          notes: 'اتصل قبل الوصول',
          sellerSubtotalYer: 10000,
          items: [{ productNameAr: 'عسل', quantity: 1 }],
        },
      ],
    };
    for (const path of ['seller/orders', 'orders/o1/status']) {
      const out = JSON.stringify(guardSellerPrivacy(body, path));
      expect(out).not.toContain('777000000');
      expect(out).not.toContain('customerId');
      expect(out).not.toContain('recipientName');
      expect(out).not.toContain('اتصل قبل الوصول');
      expect(out).toContain('YM-1');
      expect(out).toContain('عسل');
    }
  });

  it('لا يحذف هاتف البائع نفسه من auth/me', () => {
    const body = { data: { id: 'u9', phone: '777111222', role: 'seller' } };
    expect(JSON.stringify(guardSellerPrivacy(body, 'auth/me'))).toContain('777111222');
  });
});

describe('productShareUrl', () => {
  it('يبني رابط متجر مرمزاً بلا شرطة زائدة', () => {
    expect(productShareUrl('p 1', 'http://localhost:3002/')).toBe(
      'http://localhost:3002/products/p%201',
    );
    expect(productShareUrl('p1', 'https://shop.example')).toBe(
      'https://shop.example/products/p1',
    );
  });
});

describe('صور المنتجات الموقعة (الدفعة 10)', () => {
  it('رابط API الموقّع يمر عبر BFF والخارجي كما هو', () => {
    expect(imageSrc('/product-images/img-1/content?token=x')).toBe(
      '/api/product-images/img-1/content?token=x',
    );
    expect(imageSrc('https://example.com/a.jpg')).toBe('https://example.com/a.jpg');
    expect(
      productImageSrc(
        { url: '/product-images/i/content?token=a', variants: { thumb: '/product-images/i/content?token=b&variant=thumb', medium: '', large: '' }, isDemo: false },
        'thumb',
      ),
    ).toContain('variant=thumb');
  });
  it('تحقق عميل أولي من نوع وحجم الصورة', () => {
    expect(validateImageFile({ type: 'image/png', size: 1000 })).toBeNull();
    expect(validateImageFile({ type: 'image/svg+xml', size: 1000 })).toContain('غير مدعوم');
    expect(validateImageFile({ type: 'image/jpeg', size: 6 * 1024 * 1024 })).toContain('5 ميغابايت');
  });
});

describe('حالة دفع التحويل للبائع (الدفعة 11)', () => {
  it('لا تأكيد ولا تجهيز قبل اعتماد الإدارة', () => {
    expect(paymentBlocksSellerTransition({ paymentMethod: 'manual_transfer', paymentStatus: 'RECEIPT_SUBMITTED' })).toBe(true);
    expect(paymentBlocksSellerTransition({ paymentMethod: 'manual_transfer', paymentStatus: 'UNDER_REVIEW' })).toBe(true);
    expect(paymentBlocksSellerTransition({ paymentMethod: 'manual_transfer', paymentStatus: 'APPROVED' })).toBe(false);
    expect(paymentBlocksSellerTransition({ paymentMethod: 'cod', paymentStatus: null })).toBe(false);
    expect(sellerPaymentHint({ paymentMethod: 'manual_transfer', paymentStatus: 'PENDING_PAYMENT' })).toContain('مقفلان');
    expect(sellerPaymentHint({ paymentMethod: 'cod' })).toBeNull();
    expect(Object.keys(PAYMENT_STATUS_LABEL)).toHaveLength(8);
  });
  it('حارس الخصوصية يحذف الإيصال وبيانات الحساب من طلبات البائع', () => {
    const body = { data: [{ id: 'o1', paymentMethod: 'manual_transfer', paymentStatus: 'APPROVED',
      instructions: { accountNumberDisplay: 'SECRET-1' }, receipts: [{ url: '/payment-receipts/x' }],
      transferReference: 'REF-1', customerPhone: '770000001', phone: '770000001' }] };
    const out = JSON.stringify(guardSellerPrivacy(body, 'seller/orders'));
    expect(out).toContain('APPROVED');
    expect(out).not.toContain('SECRET-1');
    expect(out).not.toContain('payment-receipts');
    expect(out).not.toContain('REF-1');
    expect(out).not.toContain('770000001');
  });
});

describe('مستحقات البائع وتسوياته (الدفعة 12)', () => {
  it('حالات معلق/متاح/محتجز/مدفوع/معكوس ودورة تسوية كاملة بالعربية', () => {
    expect(Object.keys(PAYABLE_STATUS_LABEL)).toEqual(
      ['PENDING', 'AVAILABLE', 'HELD', 'FROZEN', 'PAID', 'REVERSED']);
    expect(SETTLEMENT_STATUS_LABEL.APPROVED).toContain('الصرف خطوة منفصلة');
    expect(SETTLEMENT_STATUS_LABEL.PAID).toContain('مرجع');
    expect(Object.keys(SETTLEMENT_STATUS_LABEL)).toHaveLength(8);
  });
  it('حارس الخصوصية لا يحذف مبالغ كشف المستحقات', () => {
    const body = { data: { totals: { netPayableYer: 9500 },
      payables: [{ orderNumber: 'YM-1', netYer: 9500, status: 'AVAILABLE' }] } };
    const out = JSON.stringify(guardSellerPrivacy(body, 'seller/finance/statement'));
    expect(out).toContain('9500');
    expect(out).toContain('AVAILABLE');
  });
});

describe('ما بعد البيع للبائع (الدفعة 13)', () => {
  it('حالات حرفية وخصوصية عميل محذوفة من قضايا البائع', () => {
    expect(Object.keys(DISPUTE_STATUS_LABEL)).toHaveLength(7);
    expect(Object.keys(RETURN_STATUS_LABEL)).toHaveLength(9);
    expect(PAYABLE_STATUS_LABEL.FROZEN).toContain('لا يُسوّى');
    const body = { data: { customerName: 'عميل', customerPhone: '770000001',
      address: 'صنعاء', storageKey: 'evidence/x.png', frozenYer: 9500 } };
    const out = JSON.stringify(guardSellerPrivacy(body, 'seller/disputes/abc'));
    expect(out).not.toContain('770000001');
    expect(out).not.toContain('evidence/x.png');
    expect(out).toContain('9500');
  });
  it('من يتحمل رسم التوصيل عند خطأ بائع من لقطة الطلب', () => {
    expect(deliveryFeeBearerLabel('seller')).toBe('البائع');
    expect(deliveryFeeBearerLabel('platform')).toBe('المنصة');
    expect(deliveryFeeBearerLabel(null)).toContain('لقطة قديمة');
  });
});

import { buildSellerCouponBody, couponValueLabel, emptySellerCouponForm } from './logic';
describe('عروض البائع (الدفعة 19)', () => {
  it('جسم عرض بائع بلا حقل تحمّل أو نطاق بائع آخر', () => {
    const body = buildSellerCouponBody(
      { ...emptySellerCouponForm(), code: 'myshop10', titleAr: 'عرضي', titleEn: 'Mine', scopeProductId: 'p1' },
      false,
    );
    expect(body).toMatchObject({ code: 'MYSHOP10', scopeProductId: 'p1', maxDiscountYer: null });
    expect(body).not.toHaveProperty('discountBearer');
    expect(body).not.toHaveProperty('scopeSellerId');
  });
  it('وصف قيمة العرض', () => {
    expect(couponValueLabel({ discountType: 'fixed', percentOff: 0, fixedDiscountYer: 2000, freeDelivery: false })).toContain('ر.ي');
  });
});

import {
  inspectionPayload, openInspectionQuantity, validateInspection,
  type SellerReturnDetail,
} from './logic';

describe('seller return inspection (batch 20)', () => {
  const ret: SellerReturnDetail = {
    id: 'r1', orderNumber: 'YM-1', reasonCategory: 'changed_mind',
    description: 'إرجاع', status: 'RECEIVED', totalYer: 19000,
    items: [{
      id: 'ri1', productId: 'p1', productNameAr: 'أرز', quantity: 2,
      lineAmountYer: 19000, restockableQuantity: 0, damagedQuantity: 0,
      missingQuantity: 0, needsInspectionQuantity: 2,
    }],
    createdAt: '2026-12-20T00:00:00.000Z',
  };
  it('mixed quantities validate and payload carries no customer data', () => {
    const lines = {
      ri1: [
        { quantity: '1', outcome: 'restockable' as const, note: '' },
        { quantity: '1', outcome: 'damaged' as const, note: 'كسر ظاهر' },
      ],
    };
    expect(openInspectionQuantity(ret.items[0])).toBe(2);
    expect(validateInspection(ret, lines, 'فحص موثق', 1)).toBeNull();
    expect(validateInspection(ret, lines, 'فحص موثق', 0)).toContain('صورة دليل');
    expect(validateInspection(ret, {
      ri1: [{ quantity: '3', outcome: 'restockable' as const, note: '' }],
    }, 'فحص', 1)).toContain('تتجاوز');
    expect(validateInspection(ret, {
      ri1: [{ quantity: '1', outcome: 'missing' as const, note: '' }],
    }, 'فحص', 1)).toContain('ملاحظة');
    const payload = inspectionPayload(ret, lines, 'فحص موثق');
    expect(payload.items).toHaveLength(2);
    expect(JSON.stringify(payload)).not.toMatch(/phone|pickupCode|address/);
  });
  it('privacy guard strips pickup code and customer contact on returns', () => {
    const guarded = guardSellerPrivacy({
      data: {
        pickupCode: '123456', customerPhone: '0771234567',
        address: 'شارع', status: 'RECEIVED',
        pickup: { status: 'collected', codeHash: 'x' },
      },
    }, 'seller/returns') as { data: Record<string, unknown> };
    expect(guarded.data).toEqual({
      status: 'RECEIVED', pickup: { status: 'collected' },
    });
  });
});

import {
  importPreviewSummary, stockLevelOf, validateStockAdjust,
} from './logic';

describe('batch 21 seller inventory logic', () => {
  it('stock level respects per-variant threshold boundaries', () => {
    expect(stockLevelOf(0, 3)).toBe('out');
    expect(stockLevelOf(3, 3)).toBe('low');
    expect(stockLevelOf(4, 3)).toBe('ok');
  });
  it('adjust validation prevents negative and requires reason', () => {
    expect(validateStockAdjust('delta', '-11', 'جرد موثق', 10)).toContain('لا يكفي');
    expect(validateStockAdjust('delta', '0', 'جرد موثق', 10)).toContain('صفر');
    expect(validateStockAdjust('setTo', '-1', 'جرد موثق', 10)).toContain('سالب');
    expect(validateStockAdjust('delta', '5', '', 10)).toContain('إلزامي');
    expect(validateStockAdjust('delta', '-4', 'تلف موثق', 10)).toBeNull();
  });
  it('import preview summary is explicit about no-write and rejection', () => {
    expect(importPreviewSummary({
      valid: true, rowCount: 2, createCount: 1, updateCount: 1, errors: [],
    })).toContain('لم يُكتب شيء بعد');
    expect(importPreviewSummary({
      valid: false, rowCount: 2, createCount: 0, updateCount: 0,
      errors: [{ line: 2, field: 'stock', messageAr: 'خطأ' }],
    })).toContain('لن يُكتب شيء');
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

describe('support privacy guard (batch 22)', () => {
  it('strips customer phone and address on seller support paths', () => {
    const body = { data: { customer: { phone: '+967770000001', address: 'صنعاء' }, subject: 'دعم' } };
    const out = JSON.stringify(guardSellerPrivacy(body, 'seller/support/conversations/x'));
    expect(out).not.toContain('770000001');
    expect(out).not.toContain('صنعاء');
    expect(out).toContain('دعم');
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

describe('اختيار تصنيف بائع واقتراحه (الدفعة 38)', () => {
  it('القابل للاختيار فقط ووسم مسار شجري', () => {
    const cats = [
      { id: 'a', slug: 'a', nameAr: 'غذائية', nameEn: 'Food', isDemo: true, sellerSelectable: true, depth: 0, pathAr: ['غذائية'] },
      { id: 'b', slug: 'b', nameAr: 'بهارات', nameEn: 'Spices', isDemo: true, sellerSelectable: true, depth: 1, pathAr: ['غذائية', 'بهارات'] },
      { id: 'c', slug: 'c', nameAr: 'داخلي', nameEn: 'Internal', isDemo: false, sellerSelectable: false, depth: 0, pathAr: ['داخلي'] },
    ];
    expect(selectableCategories(cats).map((c) => c.id)).toEqual(['a', 'b']);
    expect(categoryOptionLabel(cats[1])).toContain('غذائية ← بهارات');
    expect(PROPOSAL_STATUS_LABEL.pending).toContain('الإدارة');
  });
});

import {
  buildQuizAnswersBody, onboardingEditable, onboardingProgressPercent,
  onboardingScopeLabel, ONBOARDING_STATUS_LABEL,
  type OnboardingDetail,
} from './logic';

describe('تهيئة وتدريب البائع (الدفعة 40)', () => {
  const detail = {
    steps: [
      { status: 'completed' }, { status: 'completed' },
      { status: 'in_progress' }, { status: 'not_started' },
      { status: 'not_started' },
    ],
  } as unknown as OnboardingDetail;
  it('تقدم الخطوات ونطاق تجريبي/حقيقي وحالات قابلة للتحرير', () => {
    expect(onboardingProgressPercent(detail)).toBe(40);
    expect(onboardingScopeLabel(true)).toContain('تجريبي');
    expect(onboardingScopeLabel(false)).toBe('حقيقي');
    expect(onboardingEditable('resubmission_required')).toBe(true);
    expect(onboardingEditable('submitted')).toBe(false);
    expect(onboardingEditable('completed')).toBe(false);
    expect(ONBOARDING_STATUS_LABEL.completed).toContain('شهادة');
  });
  it('جسم الاختبار يتطلب إجابة كل سؤال ضمن الخيارات', () => {
    const questions = [
      { id: 'q1', sortOrder: 1, questionAr: 'س١', options: ['أ', 'ب'], isDemo: true },
      { id: 'q2', sortOrder: 2, questionAr: 'س٢', options: ['أ', 'ب', 'ج'], isDemo: true },
    ];
    expect(buildQuizAnswersBody(questions, { q1: 1 }, 'quiz-key-1')).toBeNull();
    expect(buildQuizAnswersBody(questions, { q1: 5, q2: 0 }, 'quiz-key-1')).toBeNull();
    expect(buildQuizAnswersBody(questions, { q1: 1, q2: 2 }, 'quiz-key-1'))
      .toEqual({
        answers: [
          { questionId: 'q1', optionIndex: 1 },
          { questionId: 'q2', optionIndex: 2 },
        ],
        idempotencyKey: 'quiz-key-1',
      });
  });
});
