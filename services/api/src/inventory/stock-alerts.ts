import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * الدفعة 21: تنبيهات مخزون منخفض/نفاد/عودة للبائع والإدارة.
 *
 * تُستدعى داخل معاملة تغيير المخزون نفسها (بيع/إلغاء/انتهاء دفع/
 * إرجاع/تعديل يدوي/استيراد/كتابة منتج) بعد كتابة حركة المخزون،
 * فإما يثبت المخزون والتنبيه معاً أو يرجعان معاً. حالة لكل متغير
 * (ok/low/out) بقفل صف: الانتقال وحده يُشعر، فلا إزعاج عند كل
 * حركة داخل المستوى نفسه، وإعادة الإرسال لا تكرر. الإشعار داخلي
 * عبر Transactional Outbox القائم؛ لا SMS/FCM مدّعى.
 * حد المتغير الخاص يسبق حد المنتج (null = وراثة).
 */

export type StockLevel = 'ok' | 'low' | 'out';

export function stockLevel(stock: number, threshold: number): StockLevel {
  if (stock <= 0) return 'out';
  if (stock <= threshold) return 'low';
  return 'ok';
}

const ADMIN_ALERT_ROLES = ['owner', 'operations', 'reviewer', 'support'];

interface VariantRow {
  id: string;
  product_id: string;
  seller_id: string;
  sku: string;
  name_ar: string;
  stock: number;
  is_active: boolean;
  deleted_at: Date | null;
  threshold: number;
  product_name_ar: string;
  product_status: string;
  product_deleted_at: Date | null;
  product_archived_at: Date | null;
}

/**
 * يقيّم انتقالات المستوى للمتغيرات المعطاة ويكتب إشعارات Outbox
 * للبائع مالك المتجر وللإدارة ذات صلاحية المخزون. operationId
 * فريد لكل عملية تغيير (معرّف حركة/طلب/عملية) لأجل dedupe.
 * يعيد عدد الإشعارات المكتوبة.
 */
export async function applyStockAlertTransitions(
  tx: Prisma.TransactionClient,
  variantIds: string[],
  operationId: string,
  now: Date = new Date(),
): Promise<number> {
  const ids = [...new Set(variantIds)].sort();
  if (ids.length === 0) return 0;
  let written = 0;
  for (const variantId of ids) {
    const rows = await tx.$queryRaw<VariantRow[]>`
      SELECT v."id", v."product_id", v."seller_id", v."sku", v."name_ar",
             v."stock", v."is_active", v."deleted_at",
             COALESCE(v."low_stock_threshold", p."low_stock_threshold") AS "threshold",
             p."name_ar" AS "product_name_ar", p."status" AS "product_status",
             p."deleted_at" AS "product_deleted_at",
             p."archived_at" AS "product_archived_at"
      FROM "product_variants" v
      JOIN "products" p ON p."id" = v."product_id"
      WHERE v."id" = ${variantId}`;
    if (rows.length === 0) continue;
    const v = rows[0];
    const eligible =
      v.is_active && !v.deleted_at && !v.product_deleted_at && !v.product_archived_at;
    const level: StockLevel = eligible ? stockLevel(v.stock, v.threshold) : 'ok';

    // حالة مقفلة: إدراج عند غيابها ثم قفل صفها حتى نهاية المعاملة،
    // فتزامن حركتين على المتغير نفسه يتسلسل ولا يكرر تنبيهاً.
    await tx.$executeRaw`
      INSERT INTO "stock_alert_states"
        ("variant_id", "product_id", "seller_id", "level", "stock",
         "threshold", "created_at", "updated_at")
      VALUES (${v.id}, ${v.product_id}, ${v.seller_id}, 'ok', ${v.stock},
              ${v.threshold}, ${now}, ${now})
      ON CONFLICT ("variant_id") DO NOTHING`;
    const states = await tx.$queryRaw<{ level: string }[]>`
      SELECT "level" FROM "stock_alert_states"
      WHERE "variant_id" = ${v.id} FOR UPDATE`;
    const previous = (states[0]?.level ?? 'ok') as StockLevel;

    let type: string | null = null;
    let titleAr = '';
    let titleEn = '';
    if (eligible && previous !== level) {
      if (level === 'out') {
        type = 'stock_out';
        titleAr = `نفد مخزون «${v.product_name_ar}» (${v.name_ar} — ${v.sku})`;
        titleEn = `Out of stock: ${v.sku}`;
      } else if (level === 'low' && previous === 'ok') {
        type = 'stock_low';
        titleAr = `مخزون منخفض: «${v.product_name_ar}» (${v.name_ar} — ${v.sku}) بقي ${v.stock} (الحد ${v.threshold})`;
        titleEn = `Low stock: ${v.sku} has ${v.stock} left (threshold ${v.threshold})`;
      } else if (previous === 'out' && (level === 'low' || level === 'ok')) {
        type = 'stock_back';
        titleAr = `عاد مخزون «${v.product_name_ar}» (${v.name_ar} — ${v.sku}) إلى ${v.stock}`;
        titleEn = `Back in stock: ${v.sku} now has ${v.stock}`;
      } else if (previous === 'low' && level === 'ok') {
        type = 'stock_recovered';
        titleAr = `تجاوز مخزون «${v.product_name_ar}» (${v.name_ar} — ${v.sku}) حد التنبيه: ${v.stock}`;
        titleEn = `Stock recovered above threshold: ${v.sku} has ${v.stock}`;
      }
    }

    await tx.stockAlertState.update({
      where: { variantId: v.id },
      data: {
        productId: v.product_id,
        sellerId: v.seller_id,
        level,
        stock: v.stock,
        threshold: v.threshold,
        ...(type ? { lastNotifiedAt: now } : {}),
        updatedAt: now,
      },
    });
    if (!type) continue;

    const recipients = new Map<string, string>();
    const sellerUsers = await tx.user.findMany({
      where: { role: 'seller', sellerId: v.seller_id },
      select: { id: true },
    });
    for (const u of sellerUsers) recipients.set(u.id, 'seller');
    const admins = await tx.user.findMany({
      where: {
        role: 'admin',
        adminStatus: 'active',
        adminRole: { in: ADMIN_ALERT_ROLES },
      },
      select: { id: true },
    });
    for (const u of admins) recipients.set(u.id, 'admin');
    if (recipients.size === 0) continue;

    const result = await tx.outboxEvent.createMany({
      data: [...recipients.entries()].map(([userId, role]) => {
        const dedupeKey =
          `outbox:${type}:${v.id}:${operationId}:${userId}`;
        return {
          id: randomUUID(),
          aggregateType: 'product_variant',
          aggregateId: v.id,
          eventType: type!,
          recipientUserId: userId,
          recipientRole: role,
          dedupeKey,
          payload: {
            id: randomUUID(),
            userId,
            role,
            type: type!,
            titleAr,
            titleEn,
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
    written += result.count;
  }
  return written;
}
