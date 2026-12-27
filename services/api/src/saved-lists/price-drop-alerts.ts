import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * الدفعة 62: تنبيه انخفاض سعر أسطر القوائم المحفوظة.
 *
 * القاعدة المعلنة غير المزعجة (حالة مطالبة لكل سطر):
 * - السعر الفعلي للمتغير = سعر المنتج + فرق المتغير وحده؛
 *   الكوبونات والعروض الترويجية ليست سعراً أساسياً ولا تنبّه.
 * - إشعار داخلي واحد لكل عميل/متغير محفوظ عند انخفاض سعره
 *   الفعلي إلى أقل من لقطة حفظ سطر له، لمنتج قابل للبيع
 *   وحده (منشور غير محذوف/مؤرشف، بائع نشط، متغير نشط غير
 *   محذوف). قوائم عدة بلقطات مختلفة: إشعار واحد بأعلى لقطة
 *   مرشحة، فلا إشعار لكل قائمة.
 * - `price_drop_last_alerted_yer` لكل سطر: انخفاض لاحق أدنى
 *   من آخر سعر مُنبّه به يرسل من جديد، وثبات السعر أو
 *   انخفاض لا يتجاوز آخر مُنبّه لا يرسل، وارتفاع السعر إلى
 *   لقطة السطر أو فوقها يعيد تسليحه (NULL) فيرسل انخفاضه
 *   التالي دون اللقطة. عملية تغيير سعر واحدة إشعار واحد
 *   كحد أقصى لكل عميل/متغير مهما تعددت الأسطر.
 * - لا أثر رجعي: ترحيلة 53 تطالب صامتاً بسعر التعبئة أسطراً
 *   قائمة سعرها منخفض أصلاً، وانخفاض أثناء عدم قابلية
 *   للبيع (مسودة/موقوف/متغير غير نشط) يُطالب صامتاً بسعره
 *   فإعادة النشر بالسعر نفسه لا تنبّه وانخفاض جديد أدنى
 *   ينبّه. نسخ/نقل سطر يرث حالة مطالبته، وحفظ لاحقاً بسعر
 *   منخفض عن لقطة السلة يُطالب صامتاً عند إنشائه.
 *
 * يُستدعى داخل معاملة تغيير السعر نفسها من كل مسار كتابة سعر
 * فعلي (حفظ منتج/متغير بائع أو إدارة عبر writeProduct،
 * واستيراد CSV) تحت قفل منتج D70 الاستشاري نفسه، فتزامن
 * تغييري سعر يتسلسل وإعادة إرسال/معالجة Outbox لا تكرر
 * (dedupe بمعرّف العملية والمتغير والمستلم + حالة المطالبة)،
 * وفشل منتصف المعاملة يرجع بالسعر والحالة والإشعار معاً.
 * النوع saved_list_price_drop فئته القائمة inventory
 * (كمفضلة السعر) فيحترم المعالج كتم/هدوء/ملخص العميل،
 * ثنائي اللغة بالسعر الجديد واللقطة ورابط داخلي آمن لصفحة
 * المنتج (أو قوائمي عند غياب الرابط النظيف)، بلا SMS/FCM
 * وبلا هويات/هواتف. جرد كتابات السعر: لا مسار آخر يكتب
 * price_yer/price_delta_yer (نسخ منتج ينشئ منتجاً جديداً
 * بلا أسطر، وإيقاف إدارة لا يغير سعراً، والعروض/الكوبونات
 * لا تمس السعر الأساسي).
 */
export const SAVED_LIST_PRICE_DROP_TYPE = 'saved_list_price_drop';

interface SavedItemRow {
  seq: number;
  list_id: string;
  customer_id: string;
  variant_id: string;
  unit_price_at_add_yer: number;
  price_drop_last_alerted_yer: number | null;
}

export async function evaluateSavedListPriceDrops(
  tx: Prisma.TransactionClient,
  productIds: string[],
  operationId: string,
  now?: Date,
): Promise<number> {
  const at = now ?? new Date();
  let written = 0;
  for (const productId of [...new Set(productIds)].sort()) {
    // قفل منتج D70 نفسه: تسلسل مع مسارات المخزون/السعر فلا
    // سباق مطالبة، وترتيب أقفال واحد (منتج ← أسطر مرتبة).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorite-stock:' + productId}))`;
    const product = await tx.product.findUnique({
      where: { id: productId },
      select: {
        id: true, slug: true, nameAr: true, nameEn: true,
        priceYer: true, status: true, deletedAt: true, archivedAt: true,
        seller: { select: { status: true } },
        variants: {
          select: {
            id: true, nameAr: true, nameEn: true,
            priceDeltaYer: true, isActive: true, deletedAt: true,
          },
        },
      },
    });
    if (!product) continue;
    const items = await tx.$queryRaw<SavedItemRow[]>`
      SELECT "seq", "list_id", "customer_id", "variant_id",
             "unit_price_at_add_yer", "price_drop_last_alerted_yer"
      FROM "customer_saved_list_items"
      WHERE "product_id" = ${productId}
      ORDER BY "seq" ASC
      FOR UPDATE`;
    if (items.length === 0) continue;
    const sellableProduct = product.status === 'published'
      && !product.deletedAt && !product.archivedAt
      && product.seller.status === 'active';
    const variants = new Map(product.variants.map((v) => [v.id, v]));
    // مرشحون مجمعون لكل عميل/متغير: أعلى لقطة مرشحة للعنوان.
    const candidates = new Map<string, {
      customerId: string; variantId: string;
      snapshotYer: number; currentYer: number;
      variantNameAr: string; variantNameEn: string;
    }>();
    for (const item of items) {
      const variant = variants.get(item.variant_id);
      if (!variant) continue;
      const currentYer = product.priceYer + variant.priceDeltaYer;
      const snapshotYer = item.unit_price_at_add_yer;
      const lastAlerted = item.price_drop_last_alerted_yer;
      const setState = async (value: number | null) => {
        if (value === lastAlerted) return;
        await tx.customerSavedListItem.update({
          where: {
            listId_productId_variantId: {
              listId: item.list_id, productId, variantId: item.variant_id,
            },
          },
          data: { priceDropLastAlertedYer: value, updatedAt: at },
        });
      };
      if (currentYer >= snapshotYer) {
        // ارتفاع إلى اللقطة أو فوقها يعيد التسليح.
        await setState(null);
        continue;
      }
      const sellableVariant = sellableProduct
        && variant.isActive && !variant.deletedAt;
      if (!sellableVariant) {
        // انخفاض غير قابل للبيع يُطالب صامتاً: لا تنبيه الآن
        // ولا بأثر رجعي عند عودة القابلية بالسعر نفسه.
        await setState(currentYer);
        continue;
      }
      if (lastAlerted !== null && currentYer >= lastAlerted) continue;
      await setState(currentYer);
      const key = `${item.customer_id}:${item.variant_id}`;
      const existing = candidates.get(key);
      if (!existing || snapshotYer > existing.snapshotYer) {
        candidates.set(key, {
          customerId: item.customer_id, variantId: item.variant_id,
          snapshotYer, currentYer,
          variantNameAr: variant.nameAr, variantNameEn: variant.nameEn,
        });
      }
    }
    if (candidates.size === 0) continue;
    const linkPath = product.slug
      && /^[a-z0-9][a-z0-9-]*$/.test(product.slug)
      ? `/products/${product.slug}`
      : '/saved-lists';
    const result = await tx.outboxEvent.createMany({
      data: [...candidates.values()]
        .sort((a, b) => `${a.customerId}:${a.variantId}`
          .localeCompare(`${b.customerId}:${b.variantId}`))
        .map((c) => {
          const dedupeKey =
            `outbox:${SAVED_LIST_PRICE_DROP_TYPE}:${c.variantId}:`
            + `${operationId}:${c.customerId}`;
          return {
            id: randomUUID(),
            aggregateType: 'product',
            aggregateId: productId,
            eventType: SAVED_LIST_PRICE_DROP_TYPE,
            recipientUserId: c.customerId,
            recipientRole: 'customer',
            dedupeKey,
            payload: {
              id: randomUUID(),
              userId: c.customerId,
              role: 'customer',
              type: SAVED_LIST_PRICE_DROP_TYPE,
              titleAr:
                `انخفض سعر «${product.nameAr}» (${c.variantNameAr}) `
                + `في قائمتك المحفوظة إلى ${c.currentYer} ر.ي`,
              titleEn:
                `Price drop in your saved list: `
                + `${product.nameEn || product.nameAr}`
                + (c.variantNameEn ? ` (${c.variantNameEn})` : '')
                + ` now ${c.currentYer} YER`,
              bodyAr:
                `كان السعر عند الحفظ ${c.snapshotYer} ر.ي وصار `
                + `${c.currentYer} ر.ي؛ السعر الحالي هو المعتمد `
                + 'عند الإضافة للسلة ولا يُحجز مخزون.',
              bodyEn:
                `It was ${c.snapshotYer} YER when saved and is now `
                + `${c.currentYer} YER; the current price applies `
                + 'when adding to cart and no stock is reserved.',
              linkPath,
              entityType: 'product',
              entityId: productId,
              channel: 'in_app',
              fcmStatus: 'not_configured',
              dedupeKey,
              createdAt: at.toISOString(),
            },
            status: 'pending',
            attempts: 0,
            availableAt: at,
            createdAt: at,
            updatedAt: at,
          };
        }),
      skipDuplicates: true,
    });
    written += result.count;
  }
  return written;
}
