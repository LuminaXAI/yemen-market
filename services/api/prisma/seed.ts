/**
 * Seed حتمي لقاعدة PostgreSQL (DB-7: مصدر الحقيقة الوحيد):
 * محافظات اليمن الـ22 + عيّنة مديريات موسومة isSample، وتصنيفات/
 * بائعون/منتجات ومستخدمون تجريبيون موسومون isDemo، وكوبون FIRST10،
 * وقاعدة عمولة افتراضية صفرية صريحة. لا حسابات تحويل يدوي مزروعة: الإدارة تضيفها صراحة (الدفعة 11). البيانات من prisma/seed-data.ts
 * (Seed فقط، لا يستوردها كود التشغيل). Upsert بمعرفات ثابتة: تشغيله
 * مرتين لا يكرر شيئاً، ويعيد قيم الكتالوج التجريبي (بما فيها
 * المخزون) إلى قيم البذرة، ولا يصفّر قاعدة عمولة عدّلها المالك.
 *
 * حماية إنتاج: يُرفض في NODE_ENV=production ما لم يُضبط صراحة
 * ALLOW_REFERENCE_SEED=true (عيّنة وتجريبي، لا بيانات نهائية/حقيقية).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  DEMO_CATEGORIES,
  DEMO_PRODUCTS,
  DEMO_SEARCH_SYNONYMS,
  DEMO_SELLERS,
  DEMO_USERS,
  DISTRICTS,
  FIRST_ORDER_COUPON,
  GOVERNORATES,
  ONBOARDING_CATALOG,
} from './seed-data';
import { normalizeText } from '../src/catalog/catalog.search';
import {
  htmlToText,
  normalizeArabicSearch,
  sanitizeHtml,
} from '../src/content/html-sanitize';

export interface SeedCounts {
  governorates: number;
  districts: number;
  categories: number;
  sellers: number;
  products: number;
  variants: number;
  demoUsers: number;
  coupons: number;
  orders: number;
  shipments: number;
  commissionRules: number;
  deliveryFeeRules: number;
  contentItems: number;
}

/** زرع داخل عميل معطى (CLI أو اختبارات)؛ يعيد العدّادات بعد الزرع. */
export async function seedDatabase(
  prisma: PrismaClient,
): Promise<SeedCounts> {
  await prisma.$transaction(async (tx) => {
      for (const [index, g] of GOVERNORATES.entries()) {
        await tx.governorate.upsert({
          where: { code: g.code },
          create: {
            code: g.code,
            nameAr: g.nameAr,
            nameEn: g.nameEn,
            sortOrder: index,
            sourceName: 'seed-reference-22',
          },
          // إعادة Seed لا تمس حالة/مصدر عدّلته الإدارة (الدفعة 25).
          update: { nameAr: g.nameAr, nameEn: g.nameEn, sortOrder: index },
        });
      }
      const perGovernorate = new Map<string, number>();
      for (const d of DISTRICTS) {
        const sortOrder = perGovernorate.get(d.governorateCode) ?? 0;
        perGovernorate.set(d.governorateCode, sortOrder + 1);
        await tx.district.upsert({
          where: {
            governorateCode_code: {
              governorateCode: d.governorateCode,
              code: d.code,
            },
          },
          create: {
            code: d.code,
            governorateCode: d.governorateCode,
            nameAr: d.nameAr,
            nameEn: d.nameEn,
            isSample: d.isSample,
            sortOrder,
            sourceName: 'sample-seed',
          },
          // لا تصفير لعيّنة حوّلتها الإدارة لبيانات موثقة المصدر.
          update: {
            nameAr: d.nameAr,
            nameEn: d.nameEn,
            sortOrder,
          },
        });
      }

      // كتالوج تجريبي موسوم isDemo.
      for (const [index, c] of DEMO_CATEGORIES.entries()) {
        const data = {
          slug: c.slug, nameAr: c.nameAr, nameEn: c.nameEn,
          isDemo: c.isDemo, sortOrder: index,
        };
        await tx.category.upsert({
          where: { id: c.id },
          create: {
            id: c.id, ...data,
            descriptionAr: c.descriptionAr ?? null, status: 'published',
          },
          // إعادة Seed لا تمسح شجرة/حالة/وصف عدّلته الإدارة (الدفعة 38).
          update: data,
        });
      }
      // مرادفات بحث تجريبية موسومة؛ تعديل إدارة عليها لا يُصفَّر.
      for (const syn of DEMO_SEARCH_SYNONYMS) {
        await tx.searchSynonym.upsert({
          where: { id: syn.id },
          create: {
            id: syn.id, termAr: syn.termAr, expansionAr: syn.expansionAr,
            normalizedTerm: normalizeText(syn.termAr),
            normalizedExpansion: normalizeText(syn.expansionAr),
            isActive: true, isDemo: true,
          },
          update: {},
        });
      }
      for (const [index, seller] of DEMO_SELLERS.entries()) {
        const data = {
          nameAr: seller.nameAr, nameEn: seller.nameEn, slug: seller.slug ?? null,
          governorateCode: seller.governorateCode,
          districtCode: seller.districtCode ?? null,
          cityAr: seller.cityAr, cityEn: seller.cityEn,
          isDemo: seller.isDemo, sortOrder: index,
        };
        await tx.seller.upsert({
          where: { id: seller.id },
          create: { id: seller.id, ...data }, update: data,
        });
      }
      for (const [index, product] of DEMO_PRODUCTS.entries()) {
        const data = {
          slug: product.slug ?? product.id.replace(/^prod-/, ''),
          sku: product.sku, categoryId: product.categoryId,
          sellerId: product.sellerId, nameAr: product.nameAr,
          nameEn: product.nameEn, descriptionAr: product.descriptionAr,
          descriptionEn: product.descriptionEn, priceYer: product.priceYer,
          currency: 'YER', status: product.status,
          suspendedBy: product.suspendedBy ?? null,
          suspensionReasonAr: product.suspensionReasonAr ?? null,
          suspensionReasonEn: product.suspensionReasonEn ?? null,
          lowStockThreshold: product.lowStockThreshold,
          // الدفعة 60: منتج مزروع قائم لا إشعار «جديد» له بأثر رجعي.
          newProductAlertClaimedAt: new Date(product.createdAt),
          isDemo: product.isDemo, sortOrder: index,
          deletedAt: product.deletedAt ? new Date(product.deletedAt) : null,
          createdAt: new Date(product.createdAt),
          updatedAt: new Date(product.updatedAt),
        };
        await tx.product.upsert({
          where: { id: product.id },
          create: { id: product.id, ...data },
          // إعادة Seed تعيد التجريبي لبذرته كاملة بما فيها الإصدار.
          update: { ...data, version: 0 },
        });
        for (const [vIndex, v] of product.variants.entries()) {
          const vData = {
            productId: product.id, sellerId: product.sellerId, sku: v.sku,
            nameAr: v.nameAr, nameEn: v.nameEn,
            priceDeltaYer: v.priceDeltaYer, stock: v.stock,
            attributes: v.attributes, isActive: v.isActive ?? true,
            sortOrder: vIndex, deletedAt: null,
          };
          await tx.productVariant.upsert({
            where: { id: v.id }, create: { id: v.id, ...vData }, update: vData,
          });
        }
        // متغيرات أضافها بائع لمنتج تجريبي: حذف منطقي لا فيزيائي،
        // حتى لا تنكسر حركات مخزونها المرتبطة بها (DB-3).
        await tx.productVariant.updateMany({
          where: {
            productId: product.id,
            id: { notIn: product.variants.map((v) => v.id) },
            deletedAt: null,
          },
          data: { deletedAt: new Date() },
        });
        for (const [iIndex, image] of product.images.entries()) {
          const imageId = `${product.id}-img-${iIndex}`;
          const iData = {
            productId: product.id, sellerId: product.sellerId, status: 'ready', url: image.url ?? null,
            storageKey: image.storageKey ?? null,
            altAr: image.altAr ?? null, isDemo: image.isDemo,
            sortOrder: iIndex,
          };
          await tx.productImage.upsert({
            where: { id: imageId },
            create: { id: imageId, ...iData }, update: iData,
          });
        }
        await tx.productImage.deleteMany({
          where: {
            productId: product.id,
            id: {
              notIn: product.images.map((_, i) => `${product.id}-img-${i}`),
            },
          },
        });
        for (const [tIndex, tag] of product.tags.entries()) {
          await tx.productTag.upsert({
            where: { productId_tag: { productId: product.id, tag } },
            create: { productId: product.id, tag, sortOrder: tIndex },
            update: { sortOrder: tIndex },
          });
        }
        await tx.productTag.deleteMany({
          where: { productId: product.id, tag: { notIn: product.tags } },
        });
      }
      // مستخدمون تجريبيون موسومون لكل دور، والبائعان مربوطان
      // بمتجري الكتالوج التجريبيين (FK).
      // Upsert يعيد قيم التجريبي لبذرته ولا يمس جلسات/OTP قائمة.
      for (const user of DEMO_USERS) {
        const adminRole = 'adminRole' in user ? user.adminRole : null;
        const adminStatus = 'adminStatus' in user ? user.adminStatus : null;
        const data = {
          phone: user.phone,
          nameAr: user.nameAr ?? null,
          role: user.role,
          sellerId: user.sellerId ?? null,
          isDemo: user.isDemo,
          createdAt: new Date(user.createdAt),
          updatedAt: new Date(user.updatedAt),
        };
        await tx.user.upsert({
          where: { id: user.id },
          // الدفعة 18: الإدارة التجريبية المزروعة مالك نشط عند الإنشاء؛
          // إعادة Seed لا ترفع دوراً خُفّض ولا تفعّل معلّقاً (حتمي متكرر).
          create: { id: user.id, ...data, adminRole, adminStatus },
          update: data,
        });
        if (adminRole) {
          await tx.user.updateMany({
            where: { id: user.id, adminRole: null },
            data: { adminRole, adminStatus },
          });
        }
      }
      // كوبون FIRST10 صفاً حتمياً في coupons. لا بيانات عملاء تجريبية:
      // السلال والعناوين والاستخدامات والطلبات والشحنات والتحصيلات
      // والتسويات والإشعارات بيانات عمل حقيقية فقط، فلا طلبات/شحنات
      // تجريبية مزروعة ولا عدّاد رقم طلب مُصفَّر.
      const couponData = {
        titleAr: FIRST_ORDER_COUPON.titleAr,
        titleEn: FIRST_ORDER_COUPON.titleEn,
        discountType: FIRST_ORDER_COUPON.discountType,
        percentOff: FIRST_ORDER_COUPON.percentOff,
        fixedDiscountYer: FIRST_ORDER_COUPON.fixedDiscountYer,
        maxDiscountYer: FIRST_ORDER_COUPON.maxDiscountYer,
        minSubtotalYer: FIRST_ORDER_COUPON.minSubtotalYer,
        firstOrderOnly: FIRST_ORDER_COUPON.firstOrderOnly,
        freeDelivery: FIRST_ORDER_COUPON.freeDelivery,
        discountBearer: FIRST_ORDER_COUPON.discountBearer,
        visibility: FIRST_ORDER_COUPON.visibility,
        targetCustomerId: null,
        ownerType: FIRST_ORDER_COUPON.ownerType,
        ownerSellerId: null,
        scopeSellerId: null,
        scopeCategoryId: null,
        scopeProductId: null,
        usageLimitTotal: FIRST_ORDER_COUPON.usageLimitTotal,
        usageLimitPerCustomer: FIRST_ORDER_COUPON.usageLimitPerCustomer,
        isDemo: true,
        isActive: true,
        validFrom: new Date(FIRST_ORDER_COUPON.validFrom),
        validUntil: new Date(FIRST_ORDER_COUPON.validUntil),
      };
      await tx.coupon.upsert({
        where: { code: FIRST_ORDER_COUPON.code },
        create: { code: FIRST_ORDER_COUPON.code, ...couponData },
        update: couponData,
      });
      // قاعدة عمولة افتراضية صريحة قابلة للضبط. الافتراض 0%
      // و0 ريال بلا ادعاء نسبة تجارية نهائية؛ لا عمولة حتى يقرّ
      // صاحب المشروع نسبة ويسجّلها في commission_rules.
      const commissionData = {
        sellerId: null,
        percentBps: 0,
        fixedYer: 0,
        isActive: true,
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        effectiveUntil: null,
        assumptionNote:
          'Placeholder: no commission until owner approves a commercial rate',
      };
      // إنشاء عند الغياب فقط: Seed لاحق لا يصفّر قاعدة عدّلها صاحب
      // المشروع ولا يغيّر نسبة تجارية أقرّها.
      await tx.commissionRule.upsert({
        where: { id: 'commission-default-zero' },
        create: { id: 'commission-default-zero', ...commissionData },
        update: {},
      });
      // قواعد ولاء معطّلة افتراضياً بنطاق تجريبي موسوم (الدفعة 39)؛
      // إعادة Seed لا تصفّر تفعيلاً أو قيماً ضبطتها الإدارة/المالك،
      // ولا نقاط أو حسابات ولاء مزروعة.
      await tx.loyaltyRules.upsert({
        where: { id: 'default' },
        create: {
          id: 'default', isEnabled: false, scope: 'demo',
          earnPerYer: 1000, redeemYerPerPoint: 10,
          minRedeemPoints: 100, redeemStepPoints: 10,
          maxRedeemPercent: 20, maxEarnPointsPerOrder: 10000,
          expiryDays: 365, earnOnCod: true, earnOnManualTransfer: true,
        },
        update: {},
      });
      // قواعد إحالات معطّلة افتراضياً بنطاق تجريبي موسوم
      // (الدفعة 45)؛ إعادة Seed لا تصفّر تفعيلاً أو قيماً ضبطتها
      // الإدارة/المالك، ولا رموز أو إحالات مزروعة أبداً.
      await tx.referralRules.upsert({
        where: { id: 'default' },
        create: {
          id: 'default', isEnabled: false, scope: 'demo',
          referrerRewardPoints: 100, refereeRewardPoints: 50,
          minQualifyingOrderYer: 5000, attributionExpiryDays: 90,
          rewardExpiryDays: 365,
        },
        update: {},
      });
      // قواعد محفظة نقدية معطّلة افتراضياً بنطاق تجريبي موسوم
      // (الدفعة 46)؛ إعادة Seed لا تصفّر تفعيلاً أو حدوداً ضبطها
      // المالك، ولا حسابات محفظة ولا أرصدة ولا طلبات شحن مزروعة.
      await tx.walletRules.upsert({
        where: { id: 'default' },
        create: {
          id: 'default', isEnabled: false, scope: 'demo',
          minTopupYer: 500, maxTopupYer: 100000,
          maxBalanceYer: 200000, maxSpendPerOrderYer: 100000,
          topupDeadlineHours: 48,
        },
        update: {},
      });
      // سياسة ما بعد البيع الافتراضية عند الغياب فقط؛ Seed لاحق لا
      // يصفّر مهلاً أو استثناءات ضبطتها الإدارة.
      await tx.afterSalesPolicy.upsert({
        where: { id: 'default' },
        create: { id: 'default' },
        update: {},
      });
      // قائمة إطلاق صنعاء: بنود ناقصة عند الغياب فقط؛ Seed لاحق
      // لا يصفّر قرار جاهزية أقرّته الإدارة ولا يعلّم بنداً جاهزاً.
      await tx.launchChecklistItem.createMany({
        data: [
          'transfer_accounts', 'commission', 'return_policy',
          'delivery_fees', 'sanaa_districts', 'drivers', 'sellers',
          'products', 'hosting', 'backups', 'sms', 'fcm',
          'delivery_company',
        ].map((key) => ({ key })),
        skipDuplicates: true,
      });
      // قواعد رسم توصيل تجريبية موسومة isDemo (الدفعة 15) تحفظ
      // سلوك القاعدة التجريبية القديمة في الكود حتى يقرّ شهاب
      // رسوماً حقيقية: أمانة 1000، صنعاء 1500، عدن/تعز 2000،
      // بقية المحافظات 3000، مجاني عند 50000 بعد الخصم. إنشاء
      // عند الغياب فقط: Seed لاحق لا يعيد تفعيل ما عطّلته الإدارة
      // ولا يصفّر قاعدة عدّلتها، والتجريبي لا يُحتسب دليل إطلاق.
      const demoFeeByGovernorate: Record<string, number> = {
        'sanaa-city': 1000, sanaa: 1500, aden: 2000, taiz: 2000,
      };
      for (const g of GOVERNORATES) {
        await tx.deliveryFeeRule.upsert({
          where: { id: `demo-delivery-fee-${g.code}` },
          create: {
            id: `demo-delivery-fee-${g.code}`,
            governorateCode: g.code,
            feeYer: demoFeeByGovernorate[g.code] ?? 3000,
            freeThresholdYer: 50000,
            isActive: true,
            isDemo: true,
            effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
            note: 'Demo delivery fee rule (seeded); not an owner-approved real fee',
          },
          update: {},
        });
      }
      // سياسة تحمّل رسم عند الإرجاع افتراضية عند الغياب فقط؛
      // لم يقرّها صاحب المشروع بعد (updatedByUserId فارغ).
      await tx.deliveryFeeReturnPolicy.upsert({
        where: { id: 'default' },
        create: { id: 'default' },
        update: {},
      });
      // سياسة دعم افتراضية عند الغياب فقط (الدفعة 22)؛ Seed لاحق لا
      // يصفّر مهلاً أو حدوداً ضبطتها الإدارة. قوالب رد عربية تجريبية
      // موسومة isDemo قابلة للتعديل/التعطيل من لوحة الإدارة، وإعادة
      // Seed لا تعيد تفعيل ما عطّلته الإدارة ولا تمس تعديلاتها.
      await tx.supportPolicy.upsert({
        where: { id: 'default' },
        create: { id: 'default' },
        update: {},
      });
      for (const [index, template] of [
        {
          id: 'support-template-demo-greeting',
          titleAr: 'ترحيب وطلب تفاصيل',
          bodyAr: 'أهلاً بك في متجر اليمن، شكراً لتواصلك معنا. حتى نساعدك بسرعة، أرسل لنا تفاصيل المشكلة ورقم الطلب إن وجد وصورة توضيحية عند الحاجة.',
          category: 'general',
        },
        {
          id: 'support-template-demo-order-check',
          titleAr: 'فحص حالة الطلب',
          bodyAr: 'نفحص حالة طلبك الآن مع فريق التجهيز والتوصيل، وسنرد عليك هنا بالتحديث فور وصوله. شكراً لصبرك.',
          category: 'order',
        },
        {
          id: 'support-template-demo-resolved',
          titleAr: 'تأكيد الحل',
          bodyAr: 'تمت معالجة طلبك. إذا استمرت المشكلة أو احتجت أي مساعدة إضافية، رد علينا هنا وسنعيد فتح المحادثة ومتابعتها.',
          category: 'general',
        },
      ].entries()) {
        await tx.supportTemplate.upsert({
          where: { id: template.id },
          create: {
            id: template.id, titleAr: template.titleAr,
            bodyAr: template.bodyAr, category: template.category,
            isActive: true, isDemo: true, sortOrder: index,
          },
          update: {},
        });
      }
      // الدفعة 24: قوالب إشعارات عربية تجريبية موسومة بمتغيرات
      // آمنة، عند الغياب فقط — إعادة Seed لا تمس تعديلات الإدارة
      // ولا تعيد تفعيل معطّل. لا محتوى إطلاق حقيقي بعد.
      for (const template of [
        { key: 'order_status', category: 'order',
          titleAr: 'تحديث طلبك {{orderNumber}}',
          bodyAr: 'حالة طلبك الآن: {{status}}',
          titleEn: 'Order {{orderNumber}} update',
          bodyEn: 'Your order status is now: {{status}}',
          variables: ['orderNumber', 'status'] },
        { key: 'payment_update', category: 'payment',
          titleAr: 'تحديث دفع طلبك {{orderNumber}}',
          bodyAr: 'حالة الدفع: {{status}}',
          titleEn: 'Payment update for {{orderNumber}}',
          bodyEn: 'Payment status: {{status}}',
          variables: ['orderNumber', 'status'] },
        { key: 'delivery_update', category: 'delivery',
          titleAr: 'تحديث توصيل طلبك {{orderNumber}}',
          bodyAr: 'حالة التوصيل: {{status}}',
          titleEn: 'Delivery update for {{orderNumber}}',
          bodyEn: 'Delivery status: {{status}}',
          variables: ['orderNumber', 'status'] },
        { key: 'seller_update', category: 'seller',
          titleAr: 'تحديث متجرك {{storeName}}',
          bodyAr: '{{message}}',
          titleEn: 'Store update {{storeName}}',
          bodyEn: '{{message}}',
          variables: ['storeName', 'message'] },
        { key: 'support_reply', category: 'support',
          titleAr: 'رد جديد في محادثة الدعم',
          bodyAr: 'وصل رد جديد بخصوص {{topic}}',
          titleEn: 'New support reply',
          bodyEn: 'A new reply about {{topic}}',
          variables: ['topic'] },
        { key: 'security_alert', category: 'security',
          titleAr: 'تنبيه أمان لحسابك',
          bodyAr: '{{message}} — إن لم تكن أنت أخرج كل الجلسات من «جلستي وأماني»',
          titleEn: 'Account security alert',
          bodyEn: '{{message}}',
          variables: ['message'] },
        { key: 'stock_alert', category: 'inventory',
          titleAr: 'تنبيه مخزون: {{productName}}',
          bodyAr: 'المخزون المتبقي {{stock}}',
          titleEn: 'Stock alert: {{productName}}',
          bodyEn: 'Remaining stock {{stock}}',
          variables: ['productName', 'stock'] },
        { key: 'digest_daily', category: 'order',
          titleAr: 'ملخص إشعاراتك: {{count}} إشعاراً',
          bodyAr: '{{summary}}',
          titleEn: 'Your notification digest: {{count}}',
          bodyEn: '{{summary}}',
          variables: ['count', 'summary'] },
      ]) {
        await tx.notificationTemplate.upsert({
          where: { key: template.key },
          create: {
            id: `notification-template-demo-${template.key}`,
            ...template, isActive: true, isDemo: true,
          },
          update: {},
        });
      }

      // الدفعة 29: محتوى تجريبي موسوم منشور (صفحة/بنر/سؤال شائع)
      // وسياسات مسودة موسومة تحتاج مراجعة قانونية وقرار صاحب
      // المشروع — لا نص قانوني نهائي ولا نشر ولا إلزام. إنشاء عند
      // الغياب فقط: إعادة Seed لا تمس تعديلات الإدارة ولا تنشر مسودة.
      const draftPolicyBody = (title: string) =>
        `<h2>${title} — مسودة داخلية</h2>` +
        '<p>هذه مسودة هيكلية تحتاج مراجعة قانونية وقرار صاحب المشروع قبل أي نشر. ' +
        'لا تُعرض للعملاء ولا تُلزم أحداً ولا تُعد نصاً قانونياً نهائياً.</p>' +
        '<ul><li>تُستكمل البنود بعد المراجعة القانونية.</li>' +
        '<li>يُنشر الإصدار النهائي من المالك وحده مع تأكيد المراجعة وسبب موثق.</li></ul>';
      for (const content of [
        {
          id: 'content-demo-about', slug: 'about', kind: 'page',
          consentType: null, audience: 'all', placement: 'footer',
          sortOrder: 10, isDemo: true, status: 'published',
          titleAr: 'عن متجر اليمن (تجريبي)',
          bodyAr: '<p>منصة متجر إلكتروني يمني متعددة البائعين تبدأ من صنعاء، ' +
            'بدفع عند الاستلام وتحويل يدوي بإيصال واعتماد إدارة. هذا محتوى تجريبي موسوم.</p>',
          excerptAr: 'تعريف تجريبي موسوم بمنصة متجر اليمن.',
        },
        {
          id: 'content-demo-home-banner', slug: 'home-welcome', kind: 'banner',
          consentType: null, audience: 'store', placement: 'home',
          sortOrder: 1, isDemo: true, status: 'published',
          titleAr: 'أهلاً بك في متجر اليمن (تجريبي)',
          bodyAr: '<p>تسوّق منتجات يمنية وادفع عند الاستلام. بنر تجريبي موسوم.</p>',
          excerptAr: 'بنر ترحيب تجريبي موسوم.',
          linkUrl: '/', linkLabelAr: 'ابدأ التسوق',
        },
        {
          id: 'content-demo-faq-cod', slug: 'faq-cash-on-delivery', kind: 'faq',
          consentType: null, audience: 'all', placement: 'footer',
          sortOrder: 20, isDemo: true, status: 'published',
          titleAr: 'كيف أدفع عند الاستلام؟ (تجريبي)',
          bodyAr: '<p>اختر الدفع عند الاستلام عند إتمام الطلب، وادفع للمندوب عند تسليم طلبك. ' +
            'سؤال شائع تجريبي موسوم.</p>',
          excerptAr: 'شرح تجريبي للدفع عند الاستلام.',
        },
        {
          id: 'content-policy-terms', slug: 'terms', kind: 'policy',
          consentType: 'terms', audience: 'all', placement: 'footer',
          sortOrder: 30, isDemo: false, status: 'draft',
          titleAr: 'الشروط والأحكام — مسودة تحتاج مراجعة قانونية',
          bodyAr: draftPolicyBody('الشروط والأحكام'),
          excerptAr: 'مسودة تحتاج مراجعة قانونية وقرار صاحب المشروع.',
        },
        {
          id: 'content-policy-privacy', slug: 'privacy', kind: 'policy',
          consentType: 'privacy', audience: 'all', placement: 'footer',
          sortOrder: 31, isDemo: false, status: 'draft',
          titleAr: 'سياسة الخصوصية — مسودة تحتاج مراجعة قانونية',
          bodyAr: draftPolicyBody('سياسة الخصوصية'),
          excerptAr: 'مسودة تحتاج مراجعة قانونية وقرار صاحب المشروع.',
        },
        {
          id: 'content-policy-marketing', slug: 'marketing', kind: 'policy',
          consentType: 'marketing', audience: 'all', placement: 'footer',
          sortOrder: 32, isDemo: false, status: 'draft',
          titleAr: 'موافقة التسويق — مسودة تحتاج مراجعة قانونية',
          bodyAr: draftPolicyBody('موافقة التسويق'),
          excerptAr: 'مسودة تحتاج مراجعة قانونية وقرار صاحب المشروع.',
        },
      ]) {
        const item = await tx.contentItem.upsert({
          where: { slug: content.slug },
          create: {
            id: content.id, slug: content.slug, kind: content.kind,
            consentType: content.consentType, audience: content.audience,
            placement: content.placement, sortOrder: content.sortOrder,
            isDemo: content.isDemo,
          },
          update: {},
        });
        const bodyHtmlAr = sanitizeHtml(content.bodyAr);
        const now = new Date();
        await tx.contentVersion.upsert({
          where: { itemId_version: { itemId: item.id, version: 1 } },
          create: {
            id: `${content.id}-v1`, itemId: item.id, version: 1,
            titleAr: content.titleAr, bodyHtmlAr,
            bodyTextAr: htmlToText(bodyHtmlAr),
            excerptAr: content.excerptAr,
            seoTitleAr: content.titleAr,
            seoDescriptionAr: content.excerptAr,
            linkUrl: 'linkUrl' in content ? content.linkUrl : null,
            linkLabelAr: 'linkLabelAr' in content ? content.linkLabelAr : null,
            status: content.status,
            publishAt: content.status === 'published' ? now : null,
            publishedAt: content.status === 'published' ? now : null,
            legalReviewRequired: content.kind === 'policy',
            searchText: normalizeArabicSearch(
              `${content.titleAr} ${content.excerptAr} ${htmlToText(bodyHtmlAr)}`,
            ).slice(0, 8000),
          },
          update: {},
        });
      }
      // تهيئة بائع وسائق وتدريب (الدفعة 40): كتالوج تجريبي موسوم
      // إنشاء عند الغياب فقط — إعادة Seed لا تصفّر ضبط إدارة
      // (درجة نجاح/محاولات/مدة شهادة/تفعيل/محتوى عدّلته) ولا
      // تزرع تقدماً أو محاولات أو شهادات.
      for (const track of ONBOARDING_CATALOG) {
        await tx.onboardingTrack.upsert({
          where: { id: track.id },
          create: {
            id: track.id, role: track.role, titleAr: track.titleAr,
            titleEn: track.titleEn, descriptionAr: track.descriptionAr,
            passScorePercent: 70, maxQuizAttempts: 3,
            certificateValidityDays: 365, isActive: true, isDemo: true,
          },
          update: {},
        });
        for (const [index, step] of track.steps.entries()) {
          await tx.onboardingStep.upsert({
            where: { id: step.id },
            create: {
              id: step.id, trackId: track.id, sortOrder: index + 1,
              kind: step.kind, titleAr: step.titleAr,
              descriptionAr: step.descriptionAr, isDemo: true,
            },
            update: {},
          });
        }
        for (const [index, doc] of track.documents.entries()) {
          await tx.onboardingDocumentRequirement.upsert({
            where: { id: doc.id },
            create: {
              id: doc.id, trackId: track.id, sortOrder: index + 1,
              code: doc.code, titleAr: doc.titleAr, titleEn: doc.titleEn,
              descriptionAr: doc.descriptionAr, isRequired: doc.isRequired,
              isDemo: true,
            },
            update: {},
          });
        }
        for (const [index, lesson] of track.lessons.entries()) {
          await tx.onboardingLesson.upsert({
            where: { id: lesson.id },
            create: {
              id: lesson.id, trackId: track.id, sortOrder: index + 1,
              titleAr: lesson.titleAr, bodyAr: lesson.bodyAr, isDemo: true,
            },
            update: {},
          });
        }
        for (const [index, question] of track.questions.entries()) {
          await tx.onboardingQuizQuestion.upsert({
            where: { id: question.id },
            create: {
              id: question.id, trackId: track.id, sortOrder: index + 1,
              questionAr: question.questionAr,
              options: [...question.options],
              correctIndex: question.correctIndex, isDemo: true,
            },
            update: {},
          });
        }
      }
      await tx.systemMetadata.upsert({
        where: { key: 'schema_stage' },
        create: { key: 'schema_stage', value: 'BATCH-15' },
        update: { value: 'BATCH-15' },
      });
    // الدفعة 174: Seed كامل بمعاملة واحدة؛ مهلة صريحة
    // حتى لا تنتهي المعاملة افتراضياً (5 ثوانٍ) على
    // بيئة بطيئة فتفشل إعادة ضبط اختبار بلا عيب منطق.
    }, { maxWait: 30_000, timeout: 60_000 });
  const [governorates, districts, categories, sellers, products, variants, demoUsers, coupons, orders, shipments, commissionRules, deliveryFeeRules, contentItems] =
    await Promise.all([
      prisma.governorate.count(),
      prisma.district.count(),
      prisma.category.count(),
      prisma.seller.count(),
      prisma.product.count(),
      prisma.productVariant.count(),
      prisma.user.count({ where: { isDemo: true } }),
      prisma.coupon.count(),
      prisma.order.count(),
      prisma.shipment.count(),
      prisma.commissionRule.count(),
      prisma.deliveryFeeRule.count(),
      prisma.contentItem.count(),
    ]);
  return {
    governorates,
    districts,
    categories,
    sellers,
    products,
    variants,
    demoUsers,
    coupons,
    orders,
    shipments,
    commissionRules,
    deliveryFeeRules,
    contentItems,
  };
}

async function main(): Promise<void> {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.ALLOW_REFERENCE_SEED !== 'true'
  ) {
    throw new Error(
      'Refusing to seed sample reference data in production. ' +
        'Set ALLOW_REFERENCE_SEED=true only for an intentional reference-data seed.',
    );
  }
  // Seed عملية ترحيل: بمستخدم الترحيل عند توفره، لا بمستخدم التطبيق الأقل صلاحيات.
  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DIRECT_URL or DATABASE_URL is required to seed');
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
  try {
    const c = await seedDatabase(prisma);
    // eslint-disable-next-line no-console
    console.log(
      `Seed done: ${c.governorates} governorates, ${c.districts} sample districts, ` +
        `${c.categories} categories, ${c.sellers} demo sellers, ` +
        `${c.products} demo products, ${c.variants} variants, ${c.demoUsers} demo users, ${c.coupons} coupons, ${c.orders} orders, ${c.shipments} shipments, ${c.commissionRules} commission rules, ${c.deliveryFeeRules} delivery fee rules (demo-seeded), ${c.contentItems} content items (demo published + policy drafts pending legal review)`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
