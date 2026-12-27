import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { notifySavedSearchMatches } from '../saved-searches/saved-search-alerts';

/**
 * الدفعة 60: إشعار «منتج جديد» داخلي لمتابعي المتجر عند أول نشر
 * فعلي فقط. يُستدعى داخل معاملة النشر نفسها من كل مسار انتقال
 * إلى published (إنشاء منشور، نشر مسودة، استيراد CSV منشوراً)
 * ولا يُستدعى عند مسودة/تعديل منشور/نسخ مسودة/استيراد مسودة.
 *
 * عدم التكرار بثلاث طبقات: مطالبة ذرية على المنتج
 * (new_product_alert_claimed_at من NULL مرة واحدة، ومُعبأة لكل
 * منتج قائم قبل الدفعة 60) فإعادة نشر بعد إخفاء لا ترسل ثانياً،
 * وdedupe Outbox ثابت لكل منتج ومستلم فإعادة معالجة أو إرسال لا
 * تكرر، وقفل استشاري لكل متجر يشاركه المتابعة/الإلغاء فيتسلسل
 * من تابع/ألغى مع النشر: من ألغى قبل النشر لا يصله ومن تابع
 * بعده لا يصله بأثر رجعي. فشل منتصف المعاملة يرجع بالمنتج
 * والمطالبة والأحداث معاً؛ لا fallback ولا SMS/FCM.
 *
 * الدفعة 67: بعد نجاح المطالبة نفسها تُطابَق البحوث المحفوظة
 * النشطة (notifySavedSearchMatches) في المعاملة ذاتها، فتنبيه
 * البحث المحفوظ مرة واحدة عند أول نشر فعلي وحده كالمتابعين.
 *
 * الفئة القائمة seller (بائع ومتجر) عبر نوع store_new_product،
 * فيحترم المعالج تفضيلات العميل (كتم/هدوء/ملخص) دون مساس
 * بحرج الأمان والمال. رابط داخلي آمن لصفحة المنتج.
 */
export const STORE_NEW_PRODUCT_TYPE = 'store_new_product';

export async function lockStoreFollow(
  tx: Prisma.TransactionClient,
  sellerId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'store-follow:' + sellerId}))`;
}

export interface FirstPublishInput {
  productId: string;
  sellerId: string;
  now?: Date;
}

/**
 * يطالب بأول نشر ويرسل Outbox واحداً لكل متابع حالي للمتجر
 * النشط. يعيد عدد الأحداث المكتوبة (0 إن طُولب قبلاً أو البائع
 * غير نشط أو المنتج لم يعد منشوراً فعلياً داخل المعاملة).
 */
export async function claimFirstPublishAndNotifyFollowers(
  tx: Prisma.TransactionClient,
  input: FirstPublishInput,
): Promise<number> {
  const now = input.now ?? new Date();
  await lockStoreFollow(tx, input.sellerId);
  // تحقق حي داخل المعاملة: منشور غير محذوف/مؤرشف وبائع نشط.
  const product = await tx.product.findUnique({
    where: { id: input.productId },
    select: {
      id: true, slug: true, nameAr: true, nameEn: true,
      status: true, deletedAt: true, archivedAt: true, sellerId: true,
      seller: { select: { status: true, nameAr: true, nameEn: true, slug: true } },
    },
  });
  if (
    !product || product.sellerId !== input.sellerId
    || product.status !== 'published' || product.deletedAt
    || product.archivedAt || product.seller.status !== 'active'
  ) {
    return 0;
  }
  // مطالبة ذرية مرة واحدة في عمر المنتج.
  const claimed = await tx.product.updateMany({
    where: { id: product.id, newProductAlertClaimedAt: null },
    data: { newProductAlertClaimedAt: now },
  });
  if (claimed.count === 0) return 0;

  // الدفعة 67: مطابقة بحوث محفوظة داخل معاملة النشر نفسها؛
  // فشلها يرجع بالنشر والمطالبة وإشعارات المتابعين معاً.
  const savedSearchAlerts = await notifySavedSearchMatches(
    tx, product.id, now);

  // الدفعة 83: المكتوم لا يُشعَر ويبقى متابعاً في العدد.
  const followers = await tx.customerStoreFollow.findMany({
    where: { sellerId: input.sellerId, notificationsMuted: false },
    select: { customerId: true },
    orderBy: { seq: 'asc' },
  });
  if (followers.length === 0) return savedSearchAlerts;

  const linkPath = `/products/${product.slug ?? product.id}`;
  const result = await tx.outboxEvent.createMany({
    data: followers.map(({ customerId }) => {
      const dedupeKey =
        `outbox:${STORE_NEW_PRODUCT_TYPE}:${product.id}:${customerId}`;
      return {
        id: randomUUID(),
        aggregateType: 'product',
        aggregateId: product.id,
        eventType: STORE_NEW_PRODUCT_TYPE,
        recipientUserId: customerId,
        recipientRole: 'customer',
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId: customerId,
          role: 'customer',
          type: STORE_NEW_PRODUCT_TYPE,
          titleAr:
            `منتج جديد في «${product.seller.nameAr}»: «${product.nameAr}»`,
          titleEn: product.nameEn
            ? `New product at ${product.seller.nameEn || product.seller.nameAr}: ${product.nameEn}`
            : `New product at ${product.seller.nameEn || product.seller.nameAr}`,
          bodyAr: 'نشر متجر تتابعه منتجاً جديداً؛ افتحه لعرض التفاصيل.',
          bodyEn: 'A store you follow published a new product; open it for details.',
          linkPath,
          entityType: 'product',
          entityId: product.id,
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
  return result.count + savedSearchAlerts;
}
