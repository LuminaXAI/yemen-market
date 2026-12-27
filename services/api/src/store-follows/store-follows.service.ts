import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { loadPublicClosures } from '../seller-closure/closure-shared';
import { lockStoreFollow } from './first-publish';

/**
 * الدفعة 60: متابعة عميل مسجل لمتجر بائع نشط في PostgreSQL بعزل
 * حساب صارم. متابعة مكررة وإلغاء غير موجود عدم تكرار آمن بنتيجة
 * صريحة (alreadyFollowing/alreadyUnfollowed) وتدقيق موحد بمصدر
 * store_follow عند الأثر الفعلي وحده. بائع موقوف/غير موجود 404
 * كغير الموجود بلا تسريب عند المتابعة والحالة، لكن إلغاء متابعة
 * قائمة لبائع أُوقف لاحقاً يبقى ممكناً، وقائمتي تعرضه «غير متاح»
 * بلقطة أسماء فقط. العدد العام مجمل فقط؛ لا قائمة متابعين ولا
 * هويات ولا هواتف لأي دور. حد تشغيلي معلن: 200 متجر للعميل
 * (كحد المفضلة) ليس رقماً تجارياً.
 */
export const MAX_STORE_FOLLOWS = 200;

function bad(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}
function sellerNotFound() {
  return bad('SELLER_NOT_FOUND', 'المتجر غير موجود', 'Store not found',
    HttpStatus.NOT_FOUND);
}

const SELLER_SELECT = {
  id: true, slug: true, nameAr: true, nameEn: true, status: true,
  cityAr: true, cityEn: true, governorateCode: true,
  districtCode: true, isDemo: true,
} as const;

@Injectable()
export class StoreFollowsService {
  constructor(private readonly prisma: PrismaService) {}

  private sellerIdOf(body: unknown): string {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : {}) as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'sellerId') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const id = typeof dto.sellerId === 'string' ? dto.sellerId.trim() : '';
    if (!id || id.length > 128) {
      throw bad('SELLER_REQUIRED', 'المتجر مطلوب', 'Store is required');
    }
    return id;
  }

  /** حل معرّف أو رابط متجر؛ النشط فقط عند requireActive وإلا 404. */
  private async resolveSeller(
    tx: Prisma.TransactionClient | PrismaService,
    idOrSlug: string,
    requireActive: boolean,
  ) {
    let row = await tx.seller.findUnique({
      where: { id: idOrSlug }, select: SELLER_SELECT,
    });
    if (!row) {
      row = await tx.seller.findUnique({
        where: { slug: idOrSlug }, select: SELLER_SELECT,
      });
    }
    if (!row || (requireActive && row.status !== 'active')) {
      throw sellerNotFound();
    }
    return row;
  }

  private async followerCount(
    tx: Prisma.TransactionClient | PrismaService,
    sellerId: string,
  ): Promise<number> {
    return tx.customerStoreFollow.count({ where: { sellerId } });
  }

  async listFollows(user: AuthPrincipal) {
    const rows = await this.prisma.customerStoreFollow.findMany({
      where: { customerId: user.userId },
      orderBy: { seq: 'desc' },
    });
    const sellers = rows.length
      ? await this.prisma.seller.findMany({
          where: { id: { in: rows.map((r) => r.sellerId) } },
          select: SELLER_SELECT,
        })
      : [];
    const byId = new Map(sellers.map((s) => [s.id, s]));
    const activeIds = sellers.filter((s) => s.status === 'active')
      .map((s) => s.id);
    const [counts, closures] = await Promise.all([
      activeIds.length
        ? this.prisma.customerStoreFollow.groupBy({
            by: ['sellerId'],
            where: { sellerId: { in: activeIds } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      loadPublicClosures(this.prisma as never, activeIds),
    ]);
    const countById = new Map(counts.map((c) => [c.sellerId, c._count._all]));
    return {
      items: rows.map((row) => {
        const seller = byId.get(row.sellerId);
        if (!seller || seller.status !== 'active') {
          // أُوقف بعد المتابعة: لقطة أسماء فقط بلا بيانات حالية،
          // وإلغاء المتابعة يبقى ممكناً من القائمة.
          return {
            available: false as const,
            sellerId: row.sellerId,
            slug: row.sellerSlug ?? undefined,
            nameAr: row.sellerNameAr,
            nameEn: row.sellerNameEn,
            followerCount: null,
            notificationsMuted: row.notificationsMuted,
            followedAt: row.createdAt.toISOString(),
          };
        }
        return {
          available: true as const,
          sellerId: seller.id,
          slug: seller.slug ?? undefined,
          nameAr: seller.nameAr,
          nameEn: seller.nameEn,
          cityAr: seller.cityAr,
          cityEn: seller.cityEn,
          governorateCode: seller.governorateCode,
          districtCode: seller.districtCode ?? undefined,
          isDemo: seller.isDemo,
          closure: closures.get(seller.id) ?? null,
          followerCount: countById.get(seller.id) ?? 0,
          notificationsMuted: row.notificationsMuted,
          followedAt: row.createdAt.toISOString(),
        };
      }),
      max: MAX_STORE_FOLLOWS,
    };
  }

  async followStatus(user: AuthPrincipal, sellerIdOrSlug: string) {
    const seller = await this.resolveSeller(
      this.prisma, sellerIdOrSlug, true);
    const [existing, followerCount] = await Promise.all([
      this.prisma.customerStoreFollow.findUnique({
        where: {
          customerId_sellerId: { customerId: user.userId, sellerId: seller.id },
        },
        select: { createdAt: true, notificationsMuted: true },
      }),
      this.followerCount(this.prisma, seller.id),
    ]);
    return {
      sellerId: seller.id,
      slug: seller.slug ?? undefined,
      following: !!existing,
      notificationsMuted: existing?.notificationsMuted ?? false,
      followedAt: existing?.createdAt.toISOString() ?? null,
      followerCount,
      max: MAX_STORE_FOLLOWS,
    };
  }

  async follow(user: AuthPrincipal, body: unknown) {
    const sellerIdOrSlug = this.sellerIdOf(body);
    return this.prisma.$transaction(async (tx) => {
      const seller = await this.resolveSeller(tx, sellerIdOrSlug, true);
      // قفل عميل لحد العدد ثم قفل متجر يشاركه
      // النشر/الإلغاء (ترتيب الدفعة 94 الموحد مع
      // إلغاء الكل: عميل ← متاجر مرتبة، بلا دورة).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'store-follows:' + user.userId}))`;
      await lockStoreFollow(tx, seller.id);
      // إعادة تحقق بعد القفل: إيقاف متزامن لا يُتابَع.
      const fresh = await tx.seller.findUnique({
        where: { id: seller.id }, select: SELLER_SELECT,
      });
      if (!fresh || fresh.status !== 'active') throw sellerNotFound();
      const existing = await tx.customerStoreFollow.findUnique({
        where: {
          customerId_sellerId: { customerId: user.userId, sellerId: fresh.id },
        },
      });
      if (existing) {
        return {
          sellerId: fresh.id, slug: fresh.slug ?? undefined,
          following: true, alreadyFollowing: true,
          notificationsMuted: existing.notificationsMuted,
          followedAt: existing.createdAt.toISOString(),
          followerCount: await this.followerCount(tx, fresh.id),
          max: MAX_STORE_FOLLOWS,
        };
      }
      const count = await tx.customerStoreFollow.count({
        where: { customerId: user.userId },
      });
      if (count >= MAX_STORE_FOLLOWS) {
        throw bad('STORE_FOLLOWS_FULL',
          `متابعاتك ممتلئة (الحد ${MAX_STORE_FOLLOWS} متجراً)`,
          `Store follows are full (max ${MAX_STORE_FOLLOWS})`,
          HttpStatus.CONFLICT);
      }
      const created = await tx.customerStoreFollow.create({
        data: {
          customerId: user.userId, sellerId: fresh.id,
          sellerNameAr: fresh.nameAr, sellerNameEn: fresh.nameEn,
          sellerSlug: fresh.slug,
        },
      });
      await tx.customerStoreFollowAuditLog.create({
        data: {
          id: `sfollow-${randomUUID()}`,
          customerId: user.userId, sellerIdSnapshot: fresh.id,
          action: 'store_followed',
        },
      });
      return {
        sellerId: fresh.id, slug: fresh.slug ?? undefined,
        following: true, alreadyFollowing: false,
        notificationsMuted: created.notificationsMuted,
        followedAt: created.createdAt.toISOString(),
        followerCount: await this.followerCount(tx, fresh.id),
        max: MAX_STORE_FOLLOWS,
      };
    });
  }


  /**
   * الدفعة 83: كتم/إلغاء كتم إشعارات متجر متابَع دون
   * إلغاء المتابعة. الكتم يوقف إشعاري منتج جديد (60)
   * وإعلان متجر (71/74) لهذا العميل وحده؛ المتابعة
   * والعدد العام باقيان ولا أثر رجعي عند إلغاء الكتم
   * (ما نُشر أثناء الكتم لا يُشعَر به لاحقاً). قفل
   * المتابعة نفسه الذي يقفله النشر/الإعلان فيتسلسل
   * الكتم معهما حتمياً. متابعة غير موجودة 404، وإعادة
   * الحالة نفسها alreadyApplied بلا تدقيق ثانٍ، وكتم
   * متابعة بائع أُوقف لاحقاً ممكن كإلغائها.
   */
  async setNotificationsMuted(
    user: AuthPrincipal,
    sellerIdOrSlug: string,
    body: unknown,
  ) {
    if (!sellerIdOrSlug || sellerIdOrSlug.length > 128) {
      throw sellerNotFound();
    }
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : {}) as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'notificationsMuted') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.notificationsMuted !== 'boolean') {
      throw bad('NOTIFICATIONS_MUTED_REQUIRED',
        'حالة الكتم مطلوبة (صح/خطأ)',
        'notificationsMuted boolean is required');
    }
    const muted = dto.notificationsMuted;
    return this.prisma.$transaction(async (tx) => {
      const seller = await this.resolveSeller(tx, sellerIdOrSlug, false);
      await lockStoreFollow(tx, seller.id);
      const existing = await tx.customerStoreFollow.findUnique({
        where: {
          customerId_sellerId: { customerId: user.userId, sellerId: seller.id },
        },
      });
      if (!existing) {
        throw bad('STORE_FOLLOW_NOT_FOUND',
          'أنت لا تتابع هذا المتجر', 'You do not follow this store',
          HttpStatus.NOT_FOUND);
      }
      if (existing.notificationsMuted === muted) {
        return {
          sellerId: seller.id, slug: seller.slug ?? undefined,
          following: true, notificationsMuted: muted,
          alreadyApplied: true,
          followedAt: existing.createdAt.toISOString(),
          followerCount: seller.status === 'active'
            ? await this.followerCount(tx, seller.id) : null,
          max: MAX_STORE_FOLLOWS,
        };
      }
      const now = new Date();
      const updated = await tx.customerStoreFollow.update({
        where: {
          customerId_sellerId: { customerId: user.userId, sellerId: seller.id },
        },
        data: {
          notificationsMuted: muted,
          notificationsMutedAt: muted ? now : null,
        },
      });
      await tx.customerStoreFollowAuditLog.create({
        data: {
          id: `sfollow-${randomUUID()}`,
          customerId: user.userId, sellerIdSnapshot: seller.id,
          action: muted ? 'store_follow_muted' : 'store_follow_unmuted',
        },
      });
      return {
        sellerId: seller.id, slug: seller.slug ?? undefined,
        following: true, notificationsMuted: muted,
        alreadyApplied: false,
        followedAt: updated.createdAt.toISOString(),
        followerCount: seller.status === 'active'
          ? await this.followerCount(tx, seller.id) : null,
        max: MAX_STORE_FOLLOWS,
      };
    });
  }

  async unfollow(user: AuthPrincipal, sellerIdOrSlug: string) {
    if (!sellerIdOrSlug || sellerIdOrSlug.length > 128) {
      throw sellerNotFound();
    }
    return this.prisma.$transaction(async (tx) => {
      // بلا شرط نشاط: إلغاء متابعة بائع أُوقف يبقى حقاً للعميل.
      const seller = await this.resolveSeller(tx, sellerIdOrSlug, false);
      await lockStoreFollow(tx, seller.id);
      const deleted = await tx.customerStoreFollow.deleteMany({
        where: { customerId: user.userId, sellerId: seller.id },
      });
      if (deleted.count > 0) {
        await tx.customerStoreFollowAuditLog.create({
          data: {
            id: `sfollow-${randomUUID()}`,
            customerId: user.userId, sellerIdSnapshot: seller.id,
            action: 'store_unfollowed',
          },
        });
      }
      return {
        sellerId: seller.id, slug: seller.slug ?? undefined,
        following: false,
        alreadyUnfollowed: deleted.count === 0,
        followerCount: seller.status === 'active'
          ? await this.followerCount(tx, seller.id)
          : null,
        max: MAX_STORE_FOLLOWS,
      };
    });
  }

  /**
   * الدفعة 94: إلغاء متابعة كل المتاجر دفعة واحدة.
   * فحص الكود: متابعة/إلغاء/كتم متجر واحد (60/83)
   * ومسح المفضلة كلها (92) قائمة، وإلغاء متابعة
   * الكل غائب. العميل وحده لمتابعاته بجسم صارم
   * فارغ، وإلغاء فارغ عدم تكرار alreadyApplied بلا
   * أثر وبلا تدقيق ثانٍ، وإلغاء فعلي بتدقيق
   * store_follows_cleared بعدّاد المحذوف. قفل عميل
   * المتابعة ثم أقفال المتاجر المتابَعة مرتبة (قفل
   * النشر/الإلغاء/الكتم نفسه) يسلسلان مع متابعة/
   * إلغاء/كتم/نشر متزامن فأثر واحد، وفشل
   * منتصف المعاملة rollback للإلغاء وتدقيقه. لا
   * مساس بمفضلة أو قوائم محفوظة أو سلة، ولا إشعار
   * (فعل العميل نفسه).
   */
  async unfollowAll(user: AuthPrincipal, body: unknown) {
    if (body !== undefined && body !== null) {
      if (typeof body !== 'object' || Array.isArray(body)) {
        throw bad('INVALID_BODY', 'جسم الطلب غير صالح',
          'Invalid request body');
      }
      for (const key of Object.keys(body as Record<string, unknown>)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'store-follows:' + user.userId}))`;
      const peek = await tx.customerStoreFollow.findMany({
        where: { customerId: user.userId },
        select: { sellerId: true },
        orderBy: { sellerId: 'asc' },
      });
      for (const row of peek) {
        await lockStoreFollow(tx, row.sellerId);
      }
      const clearedCount = await tx.customerStoreFollow.count({
        where: { customerId: user.userId },
      });
      if (clearedCount === 0) {
        return {
          clearedCount: 0, alreadyApplied: true,
          items: [], max: MAX_STORE_FOLLOWS,
        };
      }
      await tx.customerStoreFollow.deleteMany({
        where: { customerId: user.userId },
      });
      await tx.customerStoreFollowAuditLog.create({
        data: {
          id: `sfollow-${randomUUID()}`,
          customerId: user.userId, sellerIdSnapshot: null,
          action: 'store_follows_cleared', clearedCount,
        },
      });
      return {
        clearedCount, alreadyApplied: false,
        items: [], max: MAX_STORE_FOLLOWS,
      };
    });
  }

  /**
   * الدفعة 99: كتم/إلغاء كتم إشعارات كل المتاجر
   * المتابَعة دفعة واحدة. فحص الكود: كتم متجر واحد
   * (83) وإلغاء متابعة الكل (94) قائمان، وكتم الكل
   * غائب. العميل وحده لمتابعاته بجسم صارم
   * {notificationsMuted}، وبلوغ الحالة كلها (أو لا
   * متابعات) عدم تكرار alreadyApplied بلا أثر وبلا
   * تدقيق ثانٍ، وتغيير فعلي يمسّ المخالفين للحالة
   * وحدهم بتدقيق store_follows_muted_all/
   * unmuted_all بعدّاد المتأثر. المتابعات والعدد
   * العام باقيان وبلا أثر رجعي عند إلغاء الكتم،
   * ولا مساس بمفضلة أو قوائم أو سلة أو مقارنة، ولا
   * إشعار (فعل العميل نفسه). قفل عميل المتابعة ثم
   * أقفال المتاجر المتابَعة مرتبة (قفل النشر/
   * الإلغاء/الكتم نفسه) يسلسلان مع متابعة/إلغاء/
   * كتم واحد/نشر متزامن فأثر واحد، وفشل منتصف
   * المعاملة rollback للكتم وتدقيقه.
   */
  async setAllNotificationsMuted(user: AuthPrincipal, body: unknown) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : {}) as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'notificationsMuted') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.notificationsMuted !== 'boolean') {
      throw bad('NOTIFICATIONS_MUTED_REQUIRED',
        'حالة الكتم مطلوبة (صح/خطأ)',
        'notificationsMuted boolean is required');
    }
    const muted = dto.notificationsMuted;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'store-follows:' + user.userId}))`;
      const peek = await tx.customerStoreFollow.findMany({
        where: { customerId: user.userId },
        select: { sellerId: true },
        orderBy: { sellerId: 'asc' },
      });
      for (const row of peek) {
        await lockStoreFollow(tx, row.sellerId);
      }
      const totalCount = await tx.customerStoreFollow.count({
        where: { customerId: user.userId },
      });
      const affectedCount = await tx.customerStoreFollow.count({
        where: {
          customerId: user.userId,
          notificationsMuted: !muted,
        },
      });
      if (affectedCount === 0) {
        return {
          notificationsMuted: muted, affectedCount: 0,
          alreadyInStateCount: totalCount, totalCount,
          alreadyApplied: true, items: [], max: MAX_STORE_FOLLOWS,
        };
      }
      const now = new Date();
      const updated = await tx.customerStoreFollow.updateMany({
        where: {
          customerId: user.userId,
          notificationsMuted: !muted,
        },
        data: {
          notificationsMuted: muted,
          notificationsMutedAt: muted ? now : null,
        },
      });
      await tx.customerStoreFollowAuditLog.create({
        data: {
          id: `sfollow-${randomUUID()}`,
          customerId: user.userId, sellerIdSnapshot: null,
          action: muted
            ? 'store_follows_muted_all'
            : 'store_follows_unmuted_all',
          affectedCount: updated.count,
        },
      });
      return {
        notificationsMuted: muted,
        affectedCount: updated.count,
        alreadyInStateCount: totalCount - updated.count,
        totalCount, alreadyApplied: false,
        items: [], max: MAX_STORE_FOLLOWS,
      };
    });
  }
}
