import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import {
  DecisionOutcome,
  SellerOnboardingRepository,
  SellerOnboardingTxTestHooks,
  SubmitOutcome,
} from './seller-onboarding.repository';
import {
  SellerApplication,
  SellerApplicationAction,
  SellerApplicationStatus,
  SubmitSellerApplicationInput,
} from './seller-onboarding.types';

const TX_OPTIONS = { maxWait: 30_000, timeout: 30_000 };
type Tx = Prisma.TransactionClient;

const ACTIVE_STATUSES: SellerApplicationStatus[] = [
  'pending',
  'approved',
  'suspended',
];

type ApplicationRow = Prisma.SellerApplicationGetPayload<{
  include: { auditLogs: true };
}>;

function toApplication(row: ApplicationRow): SellerApplication {
  return {
    id: row.id,
    userId: row.userId,
    storeNameAr: row.storeNameAr,
    storeNameEn: row.storeNameEn,
    slug: row.slug,
    governorateCode: row.governorateCode,
    districtCode: row.districtCode,
    ...(row.neighborhoodId ? { neighborhoodId: row.neighborhoodId } : {}),
    ...(row.contactName ? { contactName: row.contactName } : {}),
    contactPhone: row.contactPhone,
    descriptionAr: row.descriptionAr,
    descriptionEn: row.descriptionEn,
    categoryId: row.categoryId,
    status: row.status as SellerApplicationStatus,
    sellerId: row.sellerId,
    ...(row.decisionReasonAr
      ? { decisionReasonAr: row.decisionReasonAr }
      : {}),
    ...(row.decisionReasonEn
      ? { decisionReasonEn: row.decisionReasonEn }
      : {}),
    ...(row.reviewedByUserId
      ? { reviewedByUserId: row.reviewedByUserId }
      : {}),
    ...(row.reviewedAt ? { reviewedAt: row.reviewedAt.toISOString() } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    audit: [...row.auditLogs]
      .sort((a, b) => a.seq - b.seq)
      .map((entry) => ({
        action: entry.action as SellerApplicationAction,
        actorUserId: entry.actorUserId,
        actorRole: entry.actorRole,
        fromStatus: entry.fromStatus as SellerApplicationStatus | null,
        toStatus: entry.toStatus as SellerApplicationStatus,
        ...(entry.reasonAr ? { reasonAr: entry.reasonAr } : {}),
        ...(entry.reasonEn ? { reasonEn: entry.reasonEn } : {}),
        at: entry.at.toISOString(),
      })),
  };
}

const includeAudit = {
  include: { auditLogs: { orderBy: { seq: 'asc' as const } } },
};

interface OutboxDraft {
  userId: string;
  role: string;
  type: string;
  titleAr: string;
  titleEn: string;
}

/**
 * طلبات انضمام البائعين في PostgreSQL (الدفعة 9).
 * تعارض slug/الاسم بين الطلبات النشطة تحسمه فهارس جزئية فريدة،
 * وبين طلب ومتجر قائم يحسمه قفل استشاري على slug والاسم المطبّع
 * مع فحص داخل المعاملة نفسها — فلا يمرّ طلبان متزامنان بالاسم نفسه.
 */
@Injectable()
export class PrismaSellerOnboardingRepository
  implements SellerOnboardingRepository
{
  constructor(private readonly prisma: PrismaService) {}

  async submit(
    userId: string,
    input: SubmitSellerApplicationInput,
  ): Promise<SubmitOutcome> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockSlugAndName(tx, input.slug, input.storeNameAr);
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { role: true, sellerId: true },
        });
        if (!user || user.role !== 'customer' || user.sellerId) {
          return { status: 'already_seller' } as SubmitOutcome;
        }
        const district = await tx.district.findUnique({
          where: {
            governorateCode_code: {
              governorateCode: input.governorateCode,
              code: input.districtCode,
            },
          },
          select: { code: true, isActive: true },
        });
        if (!district || !district.isActive) return { status: 'district_not_found' } as SubmitOutcome;
        if (input.neighborhoodId) {
          const nbh = await tx.neighborhood.findUnique({
            where: { id: input.neighborhoodId },
            select: { governorateCode: true, districtCode: true, isActive: true },
          });
          if (!nbh || !nbh.isActive
            || nbh.governorateCode !== input.governorateCode
            || nbh.districtCode !== input.districtCode) {
            return { status: 'district_not_found' } as SubmitOutcome;
          }
        }
        const category = await tx.category.findUnique({
          where: { id: input.categoryId },
          select: { id: true, status: true, sellerSelectable: true },
        });
        if (!category || category.status !== 'published' || !category.sellerSelectable) {
          return { status: 'category_not_found' } as SubmitOutcome;
        }

        const active = await tx.sellerApplication.findFirst({
          where: { userId, status: { in: ACTIVE_STATUSES } },
          select: { id: true },
        });
        if (active) return { status: 'active_exists' } as SubmitOutcome;

        const conflict = await this.slugOrNameConflict(
          tx,
          input.slug,
          input.storeNameAr,
        );
        if (conflict) return { status: conflict } as SubmitOutcome;

        const application = await tx.sellerApplication.create({
          data: {
            id: `sapp-${randomUUID()}`,
            userId,
            storeNameAr: input.storeNameAr,
            storeNameEn: input.storeNameEn,
            slug: input.slug,
            governorateCode: input.governorateCode,
            districtCode: input.districtCode,
            neighborhoodId: input.neighborhoodId ?? null,
            contactName: input.contactName ?? null,
            contactPhone: input.contactPhone,
            descriptionAr: input.descriptionAr,
            descriptionEn: input.descriptionEn,
            categoryId: input.categoryId,
            status: 'pending',
          },
        });
        await this.writeAudit(tx, {
          applicationId: application.id,
          action: 'submitted',
          actorUserId: userId,
          actorRole: 'customer',
          fromStatus: null,
          toStatus: 'pending',
        });
        const admins = await tx.user.findMany({
          where: { role: 'admin' },
          select: { id: true },
        });
        await this.writeOutbox(
          tx,
          application.id,
          admins.map((admin) => ({
            userId: admin.id,
            role: 'admin',
            type: 'seller_application_submitted',
            titleAr: `طلب انضمام بائع جديد: ${input.storeNameAr}`,
            titleEn: `New seller application: ${input.storeNameAr}`,
          })),
        );
        const row = await tx.sellerApplication.findUniqueOrThrow({
          where: { id: application.id },
          ...includeAudit,
        });
        return { status: 'ok', application: toApplication(row) } as SubmitOutcome;
      }, TX_OPTIONS);
    } catch (error) {
      const mapped = this.mapUniqueViolation(error);
      if (mapped) return { status: mapped } as SubmitOutcome;
      throw error;
    }
  }

  async updatePending(
    userId: string,
    input: SubmitSellerApplicationInput,
  ): Promise<SubmitOutcome | { status: 'not_pending' }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "seller_applications"
          WHERE "user_id" = ${userId} AND "status" = 'pending'
          ORDER BY "seq" DESC LIMIT 1 FOR UPDATE`;
        if (rows.length === 0) return { status: 'not_pending' } as const;
        const applicationId = rows[0].id;
        await this.lockSlugAndName(tx, input.slug, input.storeNameAr);
        const district = await tx.district.findUnique({
          where: {
            governorateCode_code: {
              governorateCode: input.governorateCode,
              code: input.districtCode,
            },
          },
          select: { code: true, isActive: true },
        });
        if (!district || !district.isActive) return { status: 'district_not_found' } as SubmitOutcome;
        if (input.neighborhoodId) {
          const nbh = await tx.neighborhood.findUnique({
            where: { id: input.neighborhoodId },
            select: { governorateCode: true, districtCode: true, isActive: true },
          });
          if (!nbh || !nbh.isActive
            || nbh.governorateCode !== input.governorateCode
            || nbh.districtCode !== input.districtCode) {
            return { status: 'district_not_found' } as SubmitOutcome;
          }
        }
        const category = await tx.category.findUnique({
          where: { id: input.categoryId },
          select: { id: true, status: true, sellerSelectable: true },
        });
        if (!category || category.status !== 'published' || !category.sellerSelectable) {
          return { status: 'category_not_found' } as SubmitOutcome;
        }
        const conflict = await this.slugOrNameConflict(
          tx,
          input.slug,
          input.storeNameAr,
          applicationId,
        );
        if (conflict) return { status: conflict } as SubmitOutcome;
        await tx.sellerApplication.update({
          where: { id: applicationId },
          data: {
            storeNameAr: input.storeNameAr,
            storeNameEn: input.storeNameEn,
            slug: input.slug,
            governorateCode: input.governorateCode,
            districtCode: input.districtCode,
            neighborhoodId: input.neighborhoodId ?? null,
            contactName: input.contactName ?? null,
            contactPhone: input.contactPhone,
            descriptionAr: input.descriptionAr,
            descriptionEn: input.descriptionEn,
            categoryId: input.categoryId,
          },
        });
        await this.writeAudit(tx, {
          applicationId,
          action: 'updated',
          actorUserId: userId,
          actorRole: 'customer',
          fromStatus: 'pending',
          toStatus: 'pending',
        });
        const row = await tx.sellerApplication.findUniqueOrThrow({
          where: { id: applicationId },
          ...includeAudit,
        });
        return { status: 'ok', application: toApplication(row) } as SubmitOutcome;
      }, TX_OPTIONS);
    } catch (error) {
      const mapped = this.mapUniqueViolation(error);
      if (mapped) return { status: mapped } as SubmitOutcome;
      throw error;
    }
  }

  async latestForUser(userId: string): Promise<SellerApplication | null> {
    const row = await this.prisma.sellerApplication.findFirst({
      where: { userId },
      orderBy: { seq: 'desc' },
      ...includeAudit,
    });
    return row ? toApplication(row) : null;
  }

  async list(
    status?: SellerApplicationStatus,
  ): Promise<SellerApplication[]> {
    const rows = await this.prisma.sellerApplication.findMany({
      ...(status ? { where: { status } } : {}),
      orderBy: { seq: 'desc' },
      ...includeAudit,
    });
    return rows.map(toApplication);
  }

  async getById(id: string): Promise<SellerApplication | null> {
    const row = await this.prisma.sellerApplication.findUnique({
      where: { id },
      ...includeAudit,
    });
    return row ? toApplication(row) : null;
  }

  async approve(
    applicationId: string,
    adminUserId: string,
    testHooks?: SellerOnboardingTxTestHooks,
  ): Promise<DecisionOutcome> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const application = await this.lockApplication(tx, applicationId);
        if (!application) return { status: 'not_found' } as DecisionOutcome;
        if (application.status !== 'pending') {
          return {
            status: 'invalid_state',
            current: application.status as SellerApplicationStatus,
          } as DecisionOutcome;
        }
        await this.lockSlugAndName(
          tx,
          application.slug,
          application.storeNameAr,
        );
        const conflict = await this.slugOrNameConflict(
          tx,
          application.slug,
          application.storeNameAr,
          application.id,
        );
        if (conflict) return { status: conflict } as DecisionOutcome;

        const user = await tx.user.findUnique({
          where: { id: application.userId },
          select: { role: true, sellerId: true },
        });
        if (!user || user.role !== 'customer' || user.sellerId) {
          return { status: 'user_not_customer' } as DecisionOutcome;
        }
        const district = await tx.district.findUniqueOrThrow({
          where: {
            governorateCode_code: {
              governorateCode: application.governorateCode,
              code: application.districtCode,
            },
          },
          select: { nameAr: true, nameEn: true },
        });
        const maxSort = await tx.seller.aggregate({
          _max: { sortOrder: true },
        });
        const seller = await tx.seller.create({
          data: {
            id: `seller-${randomUUID()}`,
            nameAr: application.storeNameAr,
            nameEn: application.storeNameEn,
            slug: application.slug,
            status: 'active',
            governorateCode: application.governorateCode,
            districtCode: application.districtCode,
            neighborhoodId: application.neighborhoodId,
            cityAr: district.nameAr,
            cityEn: district.nameEn,
            contactName: application.contactName,
            contactPhone: application.contactPhone,
            descriptionAr: application.descriptionAr,
            descriptionEn: application.descriptionEn,
            categoryId: application.categoryId,
            isDemo: false,
            sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
          },
        });
        await testHooks?.afterSellerCreated?.();
        const linked = await tx.user.updateMany({
          where: {
            id: application.userId,
            role: 'customer',
            sellerId: null,
          },
          data: { role: 'seller', sellerId: seller.id },
        });
        if (linked.count !== 1) {
          // رجوع بالمعاملة كلها: لا متجر بلا مالك ولا دور بلا متجر.
          throw new Error('SELLER_APPLICATION_USER_LINK_CONFLICT');
        }
        await testHooks?.afterUserLinked?.();
        const updated = await tx.sellerApplication.update({
          where: { id: application.id },
          data: {
            status: 'approved',
            sellerId: seller.id,
            decisionReasonAr: null,
            decisionReasonEn: null,
            reviewedByUserId: adminUserId,
            reviewedAt: new Date(),
          },
        });
        await this.writeAudit(tx, {
          applicationId: application.id,
          action: 'approved',
          actorUserId: adminUserId,
          actorRole: 'admin',
          fromStatus: 'pending',
          toStatus: 'approved',
        });
        await testHooks?.beforeOutbox?.();
        await this.writeOutbox(tx, application.id, [
          {
            userId: application.userId,
            role: 'seller',
            type: 'seller_application_approved',
            titleAr: `تم اعتماد متجرك «${application.storeNameAr}»، يمكنك الآن إضافة منتجاتك من بوابة البائع`,
            titleEn: `Your store "${application.storeNameAr}" was approved; add products from the seller portal`,
          },
        ]);
        const row = await tx.sellerApplication.findUniqueOrThrow({
          where: { id: updated.id },
          ...includeAudit,
        });
        return { status: 'ok', application: toApplication(row) } as DecisionOutcome;
      }, TX_OPTIONS);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'SELLER_APPLICATION_USER_LINK_CONFLICT'
      ) {
        return { status: 'user_not_customer' };
      }
      const mapped = this.mapUniqueViolation(error);
      if (mapped === 'slug_taken' || mapped === 'name_taken') {
        return { status: mapped };
      }
      throw error;
    }
  }

  async reject(
    applicationId: string,
    adminUserId: string,
    reasonAr: string,
    reasonEn?: string,
  ): Promise<DecisionOutcome> {
    return this.decide(applicationId, adminUserId, {
      from: 'pending',
      to: 'rejected',
      action: 'rejected',
      reasonAr,
      reasonEn,
      notification: (application) => ({
        userId: application.userId,
        role: 'customer',
        type: 'seller_application_rejected',
        titleAr: `لم يُعتمد طلب متجرك «${application.storeNameAr}»: ${reasonAr}`,
        titleEn: `Your store application "${application.storeNameAr}" was not approved: ${reasonEn ?? reasonAr}`,
      }),
    });
  }

  async suspend(
    applicationId: string,
    adminUserId: string,
    reasonAr: string,
    reasonEn?: string,
  ): Promise<DecisionOutcome> {
    return this.decide(applicationId, adminUserId, {
      from: 'approved',
      to: 'suspended',
      action: 'suspended',
      reasonAr,
      reasonEn,
      sellerStatus: 'suspended',
      notification: (application) => ({
        userId: application.userId,
        role: 'seller',
        type: 'seller_application_suspended',
        titleAr: `تم إيقاف متجرك «${application.storeNameAr}» مؤقتاً: ${reasonAr}`,
        titleEn: `Your store "${application.storeNameAr}" was suspended: ${reasonEn ?? reasonAr}`,
      }),
    });
  }

  async reactivate(
    applicationId: string,
    adminUserId: string,
  ): Promise<DecisionOutcome> {
    return this.decide(applicationId, adminUserId, {
      from: 'suspended',
      to: 'approved',
      action: 'reactivated',
      sellerStatus: 'active',
      notification: (application) => ({
        userId: application.userId,
        role: 'seller',
        type: 'seller_application_reactivated',
        titleAr: `تمت إعادة تفعيل متجرك «${application.storeNameAr}»`,
        titleEn: `Your store "${application.storeNameAr}" was reactivated`,
      }),
    });
  }

  private async decide(
    applicationId: string,
    adminUserId: string,
    spec: {
      from: SellerApplicationStatus;
      to: SellerApplicationStatus;
      action: SellerApplicationAction;
      reasonAr?: string;
      reasonEn?: string;
      sellerStatus?: 'active' | 'suspended';
      notification: (application: {
        userId: string;
        storeNameAr: string;
      }) => OutboxDraft;
    },
  ): Promise<DecisionOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const application = await this.lockApplication(tx, applicationId);
      if (!application) return { status: 'not_found' } as DecisionOutcome;
      if (application.status !== spec.from) {
        return {
          status: 'invalid_state',
          current: application.status as SellerApplicationStatus,
        } as DecisionOutcome;
      }
      if (spec.sellerStatus && application.sellerId) {
        await tx.seller.update({
          where: { id: application.sellerId },
          data: { status: spec.sellerStatus },
        });
      }
      await tx.sellerApplication.update({
        where: { id: application.id },
        data: {
          status: spec.to,
          decisionReasonAr: spec.reasonAr ?? null,
          decisionReasonEn: spec.reasonEn ?? null,
          reviewedByUserId: adminUserId,
          reviewedAt: new Date(),
        },
      });
      await this.writeAudit(tx, {
        applicationId: application.id,
        action: spec.action,
        actorUserId: adminUserId,
        actorRole: 'admin',
        fromStatus: spec.from,
        toStatus: spec.to,
        reasonAr: spec.reasonAr,
        reasonEn: spec.reasonEn,
      });
      await this.writeOutbox(tx, application.id, [
        spec.notification(application),
      ]);
      const row = await tx.sellerApplication.findUniqueOrThrow({
        where: { id: application.id },
        ...includeAudit,
      });
      return { status: 'ok', application: toApplication(row) } as DecisionOutcome;
    }, TX_OPTIONS);
  }

  private async lockApplication(tx: Tx, id: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "seller_applications" WHERE "id" = ${id} FOR UPDATE`;
    if (rows.length === 0) return null;
    return tx.sellerApplication.findUniqueOrThrow({ where: { id } });
  }

  private async lockSlugAndName(
    tx: Tx,
    slug: string,
    storeNameAr: string,
  ): Promise<void> {
    const normalized = await this.normalizedName(tx, storeNameAr);
    // ترتيب أقفال ثابت (slug ثم اسم) منعاً للجمود بين طلبين متزامنين.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-slug:' + slug}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-name:' + normalized}))`;
  }

  private async normalizedName(tx: Tx, name: string): Promise<string> {
    const rows = await tx.$queryRaw<{ normalized: string }[]>`
      SELECT normalize_search_text(${name}) AS normalized`;
    return rows[0]?.normalized ?? name.trim().toLowerCase();
  }

  /** تعارض مع متجر قائم أو طلب نشط آخر (الطلب نفسه مستثنى عند الاعتماد). */
  private async slugOrNameConflict(
    tx: Tx,
    slug: string,
    storeNameAr: string,
    excludeApplicationId?: string,
  ): Promise<'slug_taken' | 'name_taken' | null> {
    const sellerBySlug = await tx.seller.findFirst({
      where: { slug },
      select: { id: true },
    });
    if (sellerBySlug) return 'slug_taken';
    const appBySlug = await tx.sellerApplication.findFirst({
      where: {
        slug,
        status: { in: ACTIVE_STATUSES },
        ...(excludeApplicationId
          ? { id: { not: excludeApplicationId } }
          : {}),
      },
      select: { id: true },
    });
    if (appBySlug) return 'slug_taken';

    const normalized = await this.normalizedName(tx, storeNameAr);
    const sellerByName = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "sellers"
      WHERE normalize_search_text("name_ar") = ${normalized} LIMIT 1`;
    if (sellerByName.length > 0) return 'name_taken';
    const appByName = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "seller_applications"
      WHERE normalize_search_text("store_name_ar") = ${normalized}
        AND "status" IN ('pending', 'approved', 'suspended')
        AND (${excludeApplicationId ?? null}::text IS NULL
             OR "id" <> ${excludeApplicationId ?? null})
      LIMIT 1`;
    if (appByName.length > 0) return 'name_taken';
    return null;
  }

  private async writeAudit(
    tx: Tx,
    entry: {
      applicationId: string;
      action: SellerApplicationAction;
      actorUserId: string;
      actorRole: string;
      fromStatus: SellerApplicationStatus | null;
      toStatus: SellerApplicationStatus;
      reasonAr?: string;
      reasonEn?: string;
    },
  ): Promise<void> {
    await tx.sellerApplicationAuditLog.create({
      data: {
        id: `sapp-audit-${randomUUID()}`,
        applicationId: entry.applicationId,
        action: entry.action,
        actorUserId: entry.actorUserId,
        actorRole: entry.actorRole,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        reasonAr: entry.reasonAr ?? null,
        reasonEn: entry.reasonEn ?? null,
      },
    });
  }

  /** حدث Outbox في معاملة القرار نفسها — لا ضياع ولا إشعار مكرر. */
  private async writeOutbox(
    tx: Tx,
    applicationId: string,
    drafts: OutboxDraft[],
  ): Promise<void> {
    if (drafts.length === 0) return;
    const now = new Date();
    await tx.outboxEvent.createMany({
      data: drafts.map((draft) => {
        const notificationId = `notif-${randomUUID()}`;
        const dedupeKey = `outbox:seller-application:${applicationId}:${draft.type}:${draft.userId}:${randomUUID()}`;
        return {
          id: `outbox-${randomUUID()}`,
          aggregateType: 'seller_application',
          aggregateId: applicationId,
          eventType: draft.type,
          recipientUserId: draft.userId,
          recipientRole: draft.role,
          dedupeKey,
          payload: {
            id: notificationId,
            userId: draft.userId,
            role: draft.role,
            type: draft.type,
            titleAr: draft.titleAr,
            titleEn: draft.titleEn,
            createdAt: now.toISOString(),
          },
          status: 'pending',
          availableAt: now,
        };
      }),
    });
  }

  private mapUniqueViolation(
    error: unknown,
  ): 'active_exists' | 'slug_taken' | 'name_taken' | null {
    const text = error instanceof Error ? error.message : String(error);
    if (text.includes('seller_applications_one_active_per_user')) {
      return 'active_exists';
    }
    if (
      text.includes('seller_applications_active_slug_key') ||
      text.includes('sellers_slug_key')
    ) {
      return 'slug_taken';
    }
    if (
      text.includes('seller_applications_active_name_key') ||
      text.includes('sellers_name_ar_normalized_key')
    ) {
      return 'name_taken';
    }
    return null;
  }
}
