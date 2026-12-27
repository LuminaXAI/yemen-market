import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * تنبيهات مفضلة داخلية (الدفعة 17): تُكتب في Transactional Outbox
 * داخل معاملة تغيّر السعر/المخزون نفسها، فيعالجها عامل الإشعارات
 * القائم إلى إشعار داخل النظام. لا SMS ولا FCM مدّعى (not_configured).
 * dedupe فريد لكل عملية ومستلم فلا تكرار عند إعادة المعالجة.
 */
export async function enqueueFavoriteAlerts(
  tx: Prisma.TransactionClient,
  input: {
    productId: string;
    productNameAr: string;
    type: 'favorite_price_changed' | 'favorite_back_in_stock';
    titleAr: string;
    titleEn: string;
    operationId: string;
    now?: Date;
  },
): Promise<number> {
  const favorites = await tx.customerFavorite.findMany({
    where: { productId: input.productId },
    select: { customerId: true },
  });
  if (favorites.length === 0) return 0;
  const now = input.now ?? new Date();
  const result = await tx.outboxEvent.createMany({
    data: favorites.map(({ customerId }) => {
      const dedupeKey =
        `outbox:${input.type}:${input.productId}:${input.operationId}:${customerId}`;
      return {
        id: randomUUID(),
        aggregateType: 'product',
        aggregateId: input.productId,
        eventType: input.type,
        recipientUserId: customerId,
        recipientRole: 'customer',
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId: customerId,
          role: 'customer',
          type: input.type,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          channel: 'in_app',
          fcmStatus: 'not_configured',
          dedupeKey,
          createdAt: now.toISOString(),
        },
        status: 'pending',
        attempts: 0,
        availableAt: now,
        createdAt: now,
        updatedAt: now,
      };
    }),
    skipDuplicates: true,
  });
  return result.count;
}

/**
 * الدفعة 61: تنبيه عودة مخزون أسطر القوائم المحفوظة — إشعار داخلي
 * واحد لكل عميل/متغير محفوظ عند انتقال مخزون المتغير نفسه فعلياً
 * من 0 إلى >0 والمنتج قابل للبيع بعد الانتقال (منشور غير
 * محذوف/مؤرشف، بائع نشط، متغير نشط غير محذوف)، حتى لو كان متغير
 * آخر متوفراً قبلاً. عميل حافظ المتغير نفسه في قوائم عدة يصله
 * إشعار واحد (تمييز بالمستلم). النوع saved_list_back_in_stock
 * فئته القائمة inventory (مخزون) فيحترم المعالج كتم/هدوء/ملخص
 * العميل، ثنائي اللغة برابط داخلي آمن لصفحة المنتج (أو قوائمي
 * عند غياب الرابط النظيف)، بلا SMS/FCM وبلا هويات/هواتف.
 */
export const SAVED_LIST_BACK_IN_STOCK_TYPE = 'saved_list_back_in_stock';

async function enqueueSavedListBackInStock(
  tx: Prisma.TransactionClient,
  input: {
    productId: string;
    productNameAr: string;
    productNameEn: string;
    slug: string | null;
    variantId: string;
    variantNameAr: string;
    variantNameEn: string;
    operationId: string;
    now?: Date;
  },
): Promise<number> {
  const items = await tx.customerSavedListItem.findMany({
    where: { productId: input.productId, variantId: input.variantId },
    select: { customerId: true },
    distinct: ['customerId'],
  });
  if (items.length === 0) return 0;
  const now = input.now ?? new Date();
  const linkPath = input.slug && /^[a-z0-9][a-z0-9-]*$/.test(input.slug)
    ? `/products/${input.slug}`
    : '/saved-lists';
  const result = await tx.outboxEvent.createMany({
    data: items.map(({ customerId }) => {
      const dedupeKey =
        `outbox:${SAVED_LIST_BACK_IN_STOCK_TYPE}:${input.variantId}:`
        + `${input.operationId}:${customerId}`;
      return {
        id: randomUUID(),
        aggregateType: 'product',
        aggregateId: input.productId,
        eventType: SAVED_LIST_BACK_IN_STOCK_TYPE,
        recipientUserId: customerId,
        recipientRole: 'customer',
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId: customerId,
          role: 'customer',
          type: SAVED_LIST_BACK_IN_STOCK_TYPE,
          titleAr:
            `عاد «${input.productNameAr}» (${input.variantNameAr}) `
            + 'إلى المخزون في قائمتك المحفوظة',
          titleEn:
            `Back in stock in your saved list: `
            + `${input.productNameEn || input.productNameAr}`
            + (input.variantNameEn ? ` (${input.variantNameEn})` : ''),
          bodyAr:
            'المتغير الذي حفظته صار متوفراً؛ افتح المنتج لإضافته '
            + 'للسلة بالسعر الحالي. لا يُحجز مخزون.',
          bodyEn:
            'The variant you saved is available again; open the '
            + 'product to add it to your cart at the current price. '
            + 'No stock is reserved.',
          linkPath,
          entityType: 'product',
          entityId: input.productId,
          channel: 'in_app',
          fcmStatus: 'not_configured',
          dedupeKey,
          createdAt: now.toISOString(),
        },
        status: 'pending',
        attempts: 0,
        availableAt: now,
        createdAt: now,
        updatedAt: now,
      };
    }),
    skipDuplicates: true,
  });
  return result.count;
}

/**
 * الدفعة 53: آلية انتقال مخزون موحدة لكل مسارات الزيادة (إلغاء طلب،
 * انتهاء دفع تحويل، فحص إرجاع صالح، تعديل يدوي، استيراد CSV، كتابة
 * منتج/متغير، تحرير حجز كتالوج، جرد مخزون 58). قبل أي زيادة يستدعي
 * المسار captureFavoriteStockBefore داخل معاملته نفسها: قفل استشاري
 * لكل منتج (مرتباً منعاً للجمود) يبقى حتى نهاية المعاملة، ثم لقطة
 * مجموع مخزون المتغيرات النشطة غير المحذوفة لمنتج قابل للبيع
 * فعلياً (منشور، غير محذوف/مؤرشف، بائع نشط — قواعد العرض/الحجز
 * الحالية) ولقطة مخزون كل متغير على حدة (الدفعة 61). بعد الزيادة
 * يستدعي enqueueFavoriteBackInStockTransitions فيعيد الحساب تحت
 * القفل نفسه: تنبيه مفضلة واحد لكل مفضّل عند انتقال المجموع
 * 0 إلى >0، وتنبيه قائمة محفوظة واحد لكل عميل/متغير عند انتقال
 * مخزون المتغير نفسه 0 إلى >0 وهو قابل للبيع بعدها. تزامن عمليتين
 * تعيدان المخزون يتسلسل على القفل، فالثانية ترى مخزوناً >0 في
 * لقطتها فلا تنبيه مزدوج، وإعادة إرسال المسار نفسه يحرسها dedupe
 * الـOutbox بمعرّف العملية. فشل منتصف المعاملة يرجع بالمخزون
 * والتنبيه معاً؛ لا fallback ولا SMS/FCM. قراءة أسطر القوائم بلا
 * قفل صفوفها فلا تنعكس أقفال مع مسارات القوائم (قفل قوائم عميل ←
 * بائعون ← متغيرات) ولا جمود جديد.
 */
export interface FavoriteStockSnapshot {
  /** مجموع مخزون قابل للبيع، أو null إن لم يكن المنتج قابلاً للبيع. */
  sellableStock: number | null;
  nameAr: string;
  nameEn: string;
  slug: string | null;
  /** مخزون كل متغير خام قبل الزيادة (الدفعة 61)، بمفتاح معرّفه. */
  variantStock: Map<string, number>;
}

export type FavoriteStockBefore = Map<string, FavoriteStockSnapshot>;

async function sellableStockOf(
  tx: Prisma.TransactionClient,
  productId: string,
): Promise<FavoriteStockSnapshot> {
  const rows = await tx.$queryRaw<Array<{
    name_ar: string; name_en: string; slug: string | null;
    sellable: boolean; total: number;
  }>>`
    SELECT p."name_ar" AS name_ar, p."name_en" AS name_en,
           p."slug" AS slug,
           (p."status" = 'published' AND p."deleted_at" IS NULL
            AND p."archived_at" IS NULL AND s."status" = 'active') AS sellable,
           COALESCE(SUM(CASE WHEN v."is_active" AND v."deleted_at" IS NULL
                             THEN GREATEST(v."stock", 0) ELSE 0 END), 0)::int AS total
    FROM "products" p
    JOIN "sellers" s ON s."id" = p."seller_id"
    LEFT JOIN "product_variants" v ON v."product_id" = p."id"
    WHERE p."id" = ${productId}
    GROUP BY p."id", p."name_ar", p."name_en", p."slug", p."status",
             p."deleted_at", p."archived_at", s."status"`;
  if (rows.length === 0) {
    return {
      sellableStock: null, nameAr: '', nameEn: '', slug: null,
      variantStock: new Map(),
    };
  }
  const variants = await tx.productVariant.findMany({
    where: { productId },
    select: { id: true, stock: true },
  });
  return {
    sellableStock: rows[0].sellable ? Number(rows[0].total) : null,
    nameAr: rows[0].name_ar,
    nameEn: rows[0].name_en,
    slug: rows[0].slug,
    variantStock: new Map(variants.map((v) => [v.id, v.stock])),
  };
}

/**
 * يقفل المنتجات (مرتبة) ويأخذ لقطة ما قبل الزيادة. يجب أن يُستدعى
 * قبل قفل صفوف المتغيرات/كتابتها في المسار حتى يبقى ترتيب الأقفال
 * واحداً في كل المسارات فلا جمود بين تعديل يدوي وإلغاء طلب مثلاً.
 */
export async function captureFavoriteStockBefore(
  tx: Prisma.TransactionClient,
  productIds: string[],
): Promise<FavoriteStockBefore> {
  const before: FavoriteStockBefore = new Map();
  for (const productId of [...new Set(productIds)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorite-stock:' + productId}))`;
    before.set(productId, await sellableStockOf(tx, productId));
  }
  return before;
}

/**
 * بعد زيادة المخزون داخل المعاملة نفسها: تنبيه عودة مخزون مفضلة
 * واحد لكل مفضّل عند انتقال مجموع قابل للبيع 0 إلى >0، وتنبيه
 * قائمة محفوظة واحد لكل عميل/متغير محفوظ عند انتقال مخزون
 * المتغير نفسه 0 إلى >0 والمنتج قابل للبيع والمتغير نشط غير
 * محذوف بعدها (الدفعة 61). لا تنبيه قائمة إن كان المتغير >0 قبلاً
 * أو غير قابل للبيع بعدها أو أُزيل السطر قبل الانتقال، ولا بأثر
 * رجعي عند إضافة سطر متوفر (الإضافة لا تستدعي هذه الآلية).
 * operationId فريد لكل عملية زيادة لأجل dedupe. يعيد عدد
 * التنبيهات المكتوبة في الـOutbox (مفضلة وقوائم).
 */
export async function enqueueFavoriteBackInStockTransitions(
  tx: Prisma.TransactionClient,
  before: FavoriteStockBefore,
  operationId: string,
  now?: Date,
): Promise<number> {
  let written = 0;
  for (const [productId, snapshot] of before) {
    const after = await sellableStockOf(tx, productId);
    if (after.sellableStock === null || after.sellableStock <= 0) continue;
    if (snapshot.sellableStock === 0) {
      written += await enqueueFavoriteAlerts(tx, {
        productId,
        productNameAr: after.nameAr,
        type: 'favorite_back_in_stock',
        titleAr: `عاد «${after.nameAr}» إلى المخزون`,
        titleEn: 'A favorite product is back in stock',
        operationId: `${operationId}:${productId}`,
        now,
      });
    }
    // الدفعة 61: انتقال متغير محفوظ بعينه، ولو توفر متغير آخر قبلاً.
    const transitioned = [...after.variantStock.entries()]
      .filter(([variantId, stock]) =>
        stock > 0 && (snapshot.variantStock.get(variantId) ?? 1) <= 0)
      .map(([variantId]) => variantId)
      .sort();
    if (transitioned.length === 0) continue;
    const variants = await tx.productVariant.findMany({
      where: {
        id: { in: transitioned }, productId,
        isActive: true, deletedAt: null, stock: { gt: 0 },
      },
      select: { id: true, nameAr: true, nameEn: true },
      orderBy: { id: 'asc' },
    });
    for (const variant of variants) {
      written += await enqueueSavedListBackInStock(tx, {
        productId,
        productNameAr: after.nameAr,
        productNameEn: after.nameEn,
        slug: after.slug,
        variantId: variant.id,
        variantNameAr: variant.nameAr,
        variantNameEn: variant.nameEn,
        operationId,
        now,
      });
    }
  }
  return written;
}
