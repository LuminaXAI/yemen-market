import { Prisma } from '@prisma/client';

/**
 * الدفعة 29: حسم موافقات السياسات داخل معاملة إنشاء الطلب نفسها.
 * لا إتمام دون موافقة على الإصدار الساري من الشروط والخصوصية
 * متى وُجد إصدار منشور معتمد؛ المسودة غير المنشورة (تحتاج
 * مراجعة قانونية) لا تُلزم ولا تمنع. لقطة الإصدار تُحفظ في
 * الطلب فلا يغيّرها نشر لاحق. الأقفال الاستشارية بترتيب ثابت
 * (عناصر السياسات ثم موافقات العميل) تسلسل النشر والمنح والإتمام.
 */

type Tx = Prisma.TransactionClient;
export type ConsentType = 'terms' | 'privacy' | 'marketing';
export const CONSENT_TYPES: readonly ConsentType[] = ['terms', 'privacy', 'marketing'];
export const REQUIRED_CONSENT_TYPES: readonly ConsentType[] = ['terms', 'privacy'];

export interface ConsentSnapshot {
  termsContentVersionId: string | null;
  termsVersion: number | null;
  privacyContentVersionId: string | null;
  privacyVersion: number | null;
  marketingConsented: boolean | null;
  marketingVersion: number | null;
}

export type ConsentGateResult =
  | { ok: true; snapshot: ConsentSnapshot }
  | { ok: false; missing: ConsentType[] };

export async function lockKey(tx: Tx, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/** الإصدار الساري: منشور/مجدول حان وقته ولم ينتهِ، الأعلى رقماً. */
export async function effectiveVersion(tx: Tx, itemId: string, now: Date) {
  return tx.contentVersion.findFirst({
    where: {
      itemId,
      status: { in: ['published', 'scheduled'] },
      publishAt: { lte: now },
      OR: [{ expireAt: null }, { expireAt: { gt: now } }],
    },
    orderBy: { version: 'desc' },
  });
}

export async function resolveConsentGate(
  tx: Tx,
  customerId: string,
  now: Date,
): Promise<ConsentGateResult> {
  const items = await tx.contentItem.findMany({
    where: { kind: 'policy', consentType: { in: [...CONSENT_TYPES] } },
    select: { id: true, consentType: true, slug: true },
  });
  const byType = new Map(items.map((i) => [i.consentType as ConsentType, i]));
  for (const type of CONSENT_TYPES) {
    const item = byType.get(type);
    if (item) await lockKey(tx, `content:item:${item.id}`);
  }
  for (const type of CONSENT_TYPES) {
    await lockKey(tx, `consent:${customerId}:${type}`);
  }
  const snapshot: ConsentSnapshot = {
    termsContentVersionId: null,
    termsVersion: null,
    privacyContentVersionId: null,
    privacyVersion: null,
    marketingConsented: null,
    marketingVersion: null,
  };
  const missing: ConsentType[] = [];
  for (const type of CONSENT_TYPES) {
    const item = byType.get(type);
    const effective = item ? await effectiveVersion(tx, item.id, now) : null;
    const latest = await tx.userConsentEvent.findFirst({
      where: { userId: customerId, consentType: type },
      orderBy: { seq: 'desc' },
    });
    const grantedCurrent = !!effective && latest?.action === 'granted' &&
      latest.contentVersionId === effective.id;
    if (type === 'marketing') {
      snapshot.marketingConsented = effective ? grantedCurrent : null;
      snapshot.marketingVersion = effective?.version ?? null;
      continue;
    }
    if (!effective) continue; // لا سياسة منشورة معتمدة بعد: لا إلزام
    if (!grantedCurrent) {
      missing.push(type);
      continue;
    }
    if (type === 'terms') {
      snapshot.termsContentVersionId = effective.id;
      snapshot.termsVersion = effective.version;
    } else {
      snapshot.privacyContentVersionId = effective.id;
      snapshot.privacyVersion = effective.version;
    }
  }
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, snapshot };
}
