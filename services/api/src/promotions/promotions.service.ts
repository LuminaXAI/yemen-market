import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { normalizeYemeniPhone } from '../common/phone';
import { PrismaService } from '../database/prisma.service';
import { COUPON_CODE_PATTERN, CouponRow } from './promotions.types';

/**
 * إدارة العروض والكوبونات (الدفعة 19) خادمياً:
 * - الإدارة (مالك/مالية بصلاحية promotions:write في حارس
 *   الصلاحيات): عروض منصة بأي نطاق، ولا تفرض تحمّل بائع أبداً.
 * - البائع النشط: عروضه على متجره/منتجاته فقط وبتحمّله هو فقط؛
 *   عرض بائع آخر غير موجود له (404) في كل مسار.
 * كل إنشاء/تعديل/تعطيل/تفعيل بمعاملة وتدقيق إدارة، وتعديل عرض
 * مستخدم لا يغيّر لقطات الطلبات القديمة.
 */

function bad(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(ar = 'الكوبون غير موجود', en = 'Coupon not found'): HttpException {
  return bilingualError(HttpStatus.NOT_FOUND, 'COUPON_NOT_FOUND', ar, en);
}
function forbidden(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.FORBIDDEN, code, ar, en);
}

type Tx = Prisma.TransactionClient;

interface CouponInput {
  code?: string;
  titleAr: string;
  titleEn: string;
  discountType: string;
  percentOff: number;
  fixedDiscountYer: number;
  maxDiscountYer: number | null;
  minSubtotalYer: number;
  firstOrderOnly: boolean;
  freeDelivery: boolean;
  discountBearer: string;
  visibility: string;
  targetCustomerId: string | null;
  scopeSellerId: string | null;
  scopeCategoryId: string | null;
  scopeProductId: string | null;
  usageLimitTotal: number | null;
  usageLimitPerCustomer: number | null;
  isActive: boolean;
  validFrom: Date;
  validUntil: Date;
}

const FIELDS = [
  'code', 'titleAr', 'titleEn', 'discountType', 'percentOff',
  'fixedDiscountYer', 'maxDiscountYer', 'minSubtotalYer',
  'firstOrderOnly', 'freeDelivery', 'discountBearer', 'visibility',
  'targetCustomerId', 'targetCustomerPhone', 'scopeSellerId',
  'scopeCategoryId', 'scopeProductId', 'usageLimitTotal',
  'usageLimitPerCustomer', 'isActive', 'validFrom', 'validUntil',
  'reason',
] as const;

function assertObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw bad('INVALID_COUPON', 'بيانات الكوبون غير صالحة', 'Invalid coupon data');
  }
  const dto = input as Record<string, unknown>;
  for (const key of Object.keys(dto)) {
    if (!(FIELDS as readonly string[]).includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
  return dto;
}

function optInt(
  value: unknown, field: string, min: number, max: number,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)
    || value < min || value > max) {
    throw bad('INVALID_COUPON', `قيمة ${field} غير صالحة`, `Invalid ${field}`);
  }
  return value;
}

function optBool(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw bad('INVALID_COUPON', `قيمة ${field} غير صالحة`, `Invalid ${field}`);
  }
  return value;
}

function optStr(value: unknown, field: string, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > max) {
    throw bad('INVALID_COUPON', `قيمة ${field} غير صالحة`, `Invalid ${field}`);
  }
  return value.trim();
}

function optDate(value: unknown, field: string): Date | undefined {
  if (value === undefined) return undefined;
  const date = typeof value === 'string' ? new Date(value) : new Date(NaN);
  if (Number.isNaN(date.getTime())) {
    throw bad('INVALID_COUPON', `تاريخ ${field} غير صالح`, `Invalid ${field} date`);
  }
  return date;
}

@Injectable()
export class PromotionsService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- عرض ----------

  private async usageCounts(codes: string[]) {
    const rows = codes.length
      ? await this.prisma.couponRedemption.groupBy({
          by: ['couponCode'],
          where: { couponCode: { in: codes }, status: 'redeemed' },
          _count: { _all: true },
        })
      : [];
    return new Map(rows.map((r) => [r.couponCode, r._count._all]));
  }

  present(row: CouponRow, redeemedCount = 0) {
    return {
      code: row.code,
      titleAr: row.titleAr,
      titleEn: row.titleEn,
      discountType: row.discountType,
      percentOff: row.percentOff,
      fixedDiscountYer: row.fixedDiscountYer,
      maxDiscountYer: row.maxDiscountYer,
      minSubtotalYer: row.minSubtotalYer,
      firstOrderOnly: row.firstOrderOnly,
      freeDelivery: row.freeDelivery,
      discountBearer: row.discountBearer,
      visibility: row.visibility,
      hasTargetCustomer: Boolean(row.targetCustomerId),
      ownerType: row.ownerType,
      ownerSellerId: row.ownerSellerId,
      scopeSellerId: row.scopeSellerId,
      scopeCategoryId: row.scopeCategoryId,
      scopeProductId: row.scopeProductId,
      usageLimitTotal: row.usageLimitTotal,
      usageLimitPerCustomer: row.usageLimitPerCustomer,
      redeemedCount,
      isDemo: row.isDemo,
      isActive: row.isActive,
      validFrom: row.validFrom.toISOString(),
      validUntil: row.validUntil.toISOString(),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** عروض متاحة للعميل: عامة سارية + خاصة مستهدفة له وحده. */
  async availableForCustomer(user: AuthPrincipal) {
    const now = new Date();
    const rows = await this.prisma.coupon.findMany({
      where: {
        isActive: true,
        validFrom: { lte: now },
        validUntil: { gte: now },
        OR: [
          { visibility: 'public' },
          { visibility: 'private', targetCustomerId: user.userId },
        ],
      },
      orderBy: { code: 'asc' },
      take: 100,
    });
    const counts = await this.usageCounts(rows.map((r) => r.code));
    return rows
      .filter((r) => r.usageLimitTotal === null
        || (counts.get(r.code) ?? 0) < r.usageLimitTotal)
      .map((r) => {
        const presented = this.present(r as CouponRow, counts.get(r.code) ?? 0);
        // لا معرّف عميل مستهدف ولا مالك داخلي في عرض العميل.
        const { ownerSellerId: _o, ...rest } = presented;
        return rest;
      });
  }

  async listAdmin(query: Record<string, string | undefined>) {
    const where: Prisma.CouponWhereInput = {};
    if (query.q) where.code = { contains: query.q.trim().toUpperCase() };
    if (query.ownerType === 'admin' || query.ownerType === 'seller') {
      where.ownerType = query.ownerType;
    }
    if (query.active === 'true') where.isActive = true;
    if (query.active === 'false') where.isActive = false;
    const rows = await this.prisma.coupon.findMany({
      where, orderBy: { code: 'asc' }, take: 200,
    });
    const counts = await this.usageCounts(rows.map((r) => r.code));
    return rows.map((r) => this.present(r as CouponRow, counts.get(r.code) ?? 0));
  }

  async getAdmin(code: string) {
    const row = await this.prisma.coupon.findUnique({
      where: { code: code.trim().toUpperCase() },
    });
    if (!row) throw notFound();
    const counts = await this.usageCounts([row.code]);
    return this.present(row as CouponRow, counts.get(row.code) ?? 0);
  }

  private async requireActiveSeller(user: AuthPrincipal): Promise<string> {
    if (!user.sellerId) {
      throw forbidden('SELLER_ONLY', 'هذا المسار للبائعين فقط', 'Sellers only');
    }
    const seller = await this.prisma.seller.findUnique({
      where: { id: user.sellerId }, select: { status: true },
    });
    if (!seller || seller.status !== 'active') {
      throw forbidden(
        'SELLER_NOT_ACTIVE',
        'متجرك غير نشط فلا إدارة عروض حتى يُفعَّل',
        'Your store is not active; offers are unavailable',
      );
    }
    return user.sellerId;
  }

  async listSeller(user: AuthPrincipal) {
    const sellerId = await this.requireActiveSeller(user);
    const rows = await this.prisma.coupon.findMany({
      where: { ownerType: 'seller', ownerSellerId: sellerId },
      orderBy: { code: 'asc' },
      take: 200,
    });
    const counts = await this.usageCounts(rows.map((r) => r.code));
    return rows.map((r) => this.present(r as CouponRow, counts.get(r.code) ?? 0));
  }

  private async ownSellerCoupon(user: AuthPrincipal, code: string) {
    const sellerId = await this.requireActiveSeller(user);
    const row = await this.prisma.coupon.findFirst({
      where: {
        code: code.trim().toUpperCase(),
        ownerType: 'seller',
        ownerSellerId: sellerId,
      },
    });
    if (!row) throw notFound();
    return { sellerId, row };
  }

  async getSeller(user: AuthPrincipal, code: string) {
    const { row } = await this.ownSellerCoupon(user, code);
    const counts = await this.usageCounts([row.code]);
    return this.present(row as CouponRow, counts.get(row.code) ?? 0);
  }

  // ---------- تحقق وبناء ----------

  private async parseInput(
    tx: Tx,
    dto: Record<string, unknown>,
    base: CouponRow | null,
    owner: { type: 'admin' | 'seller'; sellerId?: string },
  ): Promise<CouponInput> {
    const pick = <T,>(value: T | undefined, fallback: T): T =>
      value === undefined ? fallback : value;
    const titleAr = pick(optStr(dto.titleAr, 'titleAr', 120), base?.titleAr ?? null);
    const titleEn = pick(optStr(dto.titleEn, 'titleEn', 120), base?.titleEn ?? null);
    if (!titleAr || titleAr.length < 2 || !titleEn || titleEn.length < 2) {
      throw bad('INVALID_COUPON_TITLE', 'عنوان العرض بالعربية والإنجليزية مطلوب',
        'Arabic and English offer titles are required');
    }
    const discountType = pick(
      optStr(dto.discountType, 'discountType', 30), base?.discountType ?? 'percent',
    ) as string;
    if (!['percent', 'fixed', 'free_delivery'].includes(discountType)) {
      throw bad('INVALID_DISCOUNT_TYPE', 'نوع الخصم غير صالح', 'Invalid discount type');
    }
    let percentOff = pick(
      optInt(dto.percentOff, 'percentOff', 0, 100), base?.percentOff ?? 0,
    ) as number;
    let fixedDiscountYer = pick(
      optInt(dto.fixedDiscountYer, 'fixedDiscountYer', 0, 100_000_000),
      base?.fixedDiscountYer ?? 0,
    ) as number;
    let freeDelivery = pick(
      optBool(dto.freeDelivery, 'freeDelivery'), base?.freeDelivery ?? false,
    );
    if (discountType === 'percent') {
      fixedDiscountYer = 0;
      if (percentOff < 1) {
        throw bad('INVALID_PERCENT_OFF', 'نسبة الخصم بين 1 و100',
          'Percent off must be between 1 and 100');
      }
    } else if (discountType === 'fixed') {
      percentOff = 0;
      if (fixedDiscountYer <= 0) {
        throw bad('INVALID_FIXED_DISCOUNT', 'مبلغ الخصم الثابت يجب أن يكون موجباً',
          'Fixed discount must be positive');
      }
    } else {
      percentOff = 0;
      fixedDiscountYer = 0;
      freeDelivery = true;
    }
    const maxDiscountYer = pick(
      optInt(dto.maxDiscountYer, 'maxDiscountYer', 1, 100_000_000),
      base?.maxDiscountYer ?? null,
    );
    const minSubtotalYer = pick(
      optInt(dto.minSubtotalYer, 'minSubtotalYer', 0, 100_000_000),
      base?.minSubtotalYer ?? 0,
    ) as number;
    const firstOrderOnly = pick(
      optBool(dto.firstOrderOnly, 'firstOrderOnly'), base?.firstOrderOnly ?? false,
    );
    const discountBearer = pick(
      optStr(dto.discountBearer, 'discountBearer', 20),
      base?.discountBearer ?? (owner.type === 'seller' ? 'seller' : 'platform'),
    ) as string;
    if (!['platform', 'seller'].includes(discountBearer)) {
      throw bad('INVALID_DISCOUNT_BEARER', 'متحمل الخصم غير صالح',
        'Invalid discount bearer');
    }
    if (owner.type === 'admin' && discountBearer === 'seller') {
      throw bad(
        'COUPON_SELLER_BEARER_REQUIRES_SELLER',
        'البائع لا يتحمل خصماً إلا بقراره في عرض ينشئه بنفسه؛ عرض الإدارة تتحمله المنصة',
        'A seller bears a discount only in their own offer; admin offers are platform-borne',
      );
    }
    if (owner.type === 'seller' && discountBearer !== 'seller') {
      throw bad(
        'COUPON_PLATFORM_BEARER_REQUIRES_ADMIN',
        'عرض البائع يتحمله البائع؛ تحمّل المنصة قرار إدارة في عرضها',
        'Seller offers are seller-borne; platform bearing is an admin decision',
      );
    }
    const visibility = pick(
      optStr(dto.visibility, 'visibility', 20), base?.visibility ?? 'public',
    ) as string;
    if (!['public', 'private'].includes(visibility)) {
      throw bad('INVALID_VISIBILITY', 'ظهور الكوبون غير صالح', 'Invalid visibility');
    }
    let targetCustomerId = pick(
      optStr(dto.targetCustomerId, 'targetCustomerId', 100),
      base?.targetCustomerId ?? null,
    );
    const targetPhoneRaw = optStr(dto.targetCustomerPhone, 'targetCustomerPhone', 30);
    if (targetPhoneRaw) {
      const phone = normalizeYemeniPhone(targetPhoneRaw);
      if (!phone) {
        throw bad('INVALID_PHONE', 'رقم هاتف العميل المستهدف غير صالح',
          'Invalid target customer phone');
      }
      const target = await tx.user.findUnique({
        where: { phone }, select: { id: true, role: true },
      });
      if (!target || target.role !== 'customer') {
        throw bad('TARGET_CUSTOMER_NOT_FOUND',
          'لا حساب عميل بهذا الرقم لاستهدافه',
          'No customer account with this phone to target');
      }
      targetCustomerId = target.id;
    }
    if (visibility === 'private' && !targetCustomerId) {
      throw bad('PRIVATE_COUPON_NEEDS_TARGET',
        'الكوبون الخاص يحتاج عميلاً مستهدفاً برقم هاتفه',
        'A private coupon needs a target customer');
    }
    if (visibility === 'public') targetCustomerId = null;
    if (targetCustomerId) {
      const target = await tx.user.findUnique({
        where: { id: targetCustomerId }, select: { role: true },
      });
      if (!target || target.role !== 'customer') {
        throw bad('TARGET_CUSTOMER_NOT_FOUND', 'العميل المستهدف غير موجود',
          'Target customer not found');
      }
    }

    let scopeSellerId = pick(
      optStr(dto.scopeSellerId, 'scopeSellerId', 100), base?.scopeSellerId ?? null,
    );
    const scopeCategoryId = pick(
      optStr(dto.scopeCategoryId, 'scopeCategoryId', 100),
      base?.scopeCategoryId ?? null,
    );
    const scopeProductId = pick(
      optStr(dto.scopeProductId, 'scopeProductId', 100),
      base?.scopeProductId ?? null,
    );
    if (owner.type === 'seller') {
      if (scopeSellerId && scopeSellerId !== owner.sellerId) {
        throw forbidden('COUPON_SCOPE_OTHER_SELLER',
          'لا تدير عروضاً على متجر بائع آخر',
          'You cannot scope offers to another seller store');
      }
      scopeSellerId = owner.sellerId!;
    }
    if (scopeSellerId) {
      const seller = await tx.seller.findUnique({
        where: { id: scopeSellerId }, select: { id: true },
      });
      if (!seller) throw bad('SCOPE_SELLER_NOT_FOUND', 'بائع النطاق غير موجود', 'Scope seller not found');
    }
    if (scopeCategoryId) {
      const category = await tx.category.findUnique({
        where: { id: scopeCategoryId }, select: { id: true },
      });
      if (!category) throw bad('SCOPE_CATEGORY_NOT_FOUND', 'تصنيف النطاق غير موجود', 'Scope category not found');
    }
    if (scopeProductId) {
      const product = await tx.product.findUnique({
        where: { id: scopeProductId },
        select: { sellerId: true, deletedAt: true },
      });
      if (!product || product.deletedAt) {
        throw bad('SCOPE_PRODUCT_NOT_FOUND', 'منتج النطاق غير موجود', 'Scope product not found');
      }
      if (owner.type === 'seller' && product.sellerId !== owner.sellerId) {
        throw forbidden('COUPON_SCOPE_OTHER_SELLER_PRODUCT',
          'لا تدير عروضاً على منتج بائع آخر',
          'You cannot scope offers to another seller product');
      }
      if (scopeSellerId && product.sellerId !== scopeSellerId) {
        throw bad('COUPON_SCOPE_MISMATCH_INPUT',
          'منتج النطاق لا يتبع بائع النطاق',
          'Scope product does not belong to scope seller');
      }
    }
    const usageLimitTotal = pick(
      optInt(dto.usageLimitTotal, 'usageLimitTotal', 1, 1_000_000),
      base?.usageLimitTotal ?? null,
    );
    const usageLimitPerCustomer = pick(
      optInt(dto.usageLimitPerCustomer, 'usageLimitPerCustomer', 1, 10_000),
      base?.usageLimitPerCustomer ?? null,
    );
    const isActive = pick(
      optBool(dto.isActive, 'isActive'), base?.isActive ?? true,
    );
    const validFrom = pick(optDate(dto.validFrom, 'validFrom'), base?.validFrom ?? new Date());
    const validUntil = pick(
      optDate(dto.validUntil, 'validUntil'),
      base?.validUntil ?? new Date(Date.now() + 30 * 24 * 3600_000),
    );
    if (validUntil.getTime() <= validFrom.getTime()) {
      throw bad('INVALID_COUPON_WINDOW', 'نهاية السريان يجب أن تكون بعد بدايته',
        'validUntil must be after validFrom');
    }
    return {
      titleAr, titleEn, discountType, percentOff, fixedDiscountYer,
      maxDiscountYer, minSubtotalYer, firstOrderOnly, freeDelivery,
      discountBearer, visibility, targetCustomerId, scopeSellerId,
      scopeCategoryId, scopeProductId, usageLimitTotal,
      usageLimitPerCustomer, isActive, validFrom, validUntil,
    };
  }

  private snapshot(row: CouponRow | null) {
    if (!row) return null;
    const presented = this.present(row);
    return presented;
  }

  private async audit(
    tx: Tx,
    input: {
      code: string; action: string; actor: AuthPrincipal;
      reason?: string; before: CouponRow | null; after: CouponRow | null;
    },
  ) {
    await tx.couponManagementAuditLog.create({
      data: {
        id: randomUUID(),
        couponCode: input.code,
        action: input.action,
        actorUserId: input.actor.userId,
        actorRole: input.actor.role,
        reason: input.reason ?? null,
        before: this.snapshot(input.before) as Prisma.InputJsonValue,
        after: this.snapshot(input.after) as Prisma.InputJsonValue,
      },
    });
  }

  private reasonOf(dto: Record<string, unknown>, required: boolean): string | undefined {
    const reason = optStr(dto.reason, 'reason', 500) ?? undefined;
    if (required && (!reason || reason.length < 3)) {
      throw bad('REASON_REQUIRED', 'سبب التعديل/التعطيل مطلوب (3 أحرف فأكثر)',
        'A reason of at least 3 characters is required');
    }
    return reason;
  }

  // ---------- كتابة ----------


  /** الدفعة 116: قفل عروض بائع يسلسل التعطيل الجماعي مع إنشاء/تعديل/تفعيل عروضه. */
  private async lockSellerCoupons(tx: Tx, sellerId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`seller-coupons:${sellerId}`}))`;
  }

  /** الدفعة 123: قفل عروض الإدارة يسلسل التعطيل الجماعي مع إنشاء/تعديل/تفعيل عروض المنصة. */
  private async lockAdminCoupons(tx: Tx): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'admin-coupons'}))`;
  }

  private async create(
    user: AuthPrincipal,
    input: unknown,
    owner: { type: 'admin' | 'seller'; sellerId?: string },
  ) {
    const dto = assertObject(input);
    const rawCode = optStr(dto.code, 'code', 40);
    const code = rawCode?.trim().toUpperCase() ?? '';
    if (!COUPON_CODE_PATTERN.test(code)
      || ['AUDIT', 'AVAILABLE', 'FIRST-ORDER', 'DEACTIVATE-ALL', 'ACTIVATE-ALL'].includes(code)) {
      throw bad('INVALID_COUPON_CODE',
        'رمز الكوبون 3–32 حرفاً إنجليزياً كبيراً/رقماً/شرطة ويبدأ بحرف أو رقم، ولا يكون كلمة محجوزة لمسار قائم',
        'Coupon code must be 3-32 uppercase letters/digits/dashes and not a reserved route word');
    }
    const reason = this.reasonOf(dto, false);
    const saved = await this.prisma.$transaction(async (tx) => {
      if (owner.type === 'seller') {
        await this.lockSellerCoupons(tx, owner.sellerId!);
      } else {
        await this.lockAdminCoupons(tx);
      }
      const fields = await this.parseInput(tx, dto, null, owner);
      const existing = await tx.coupon.findUnique({
        where: { code }, select: { code: true },
      });
      if (existing) {
        throw conflict('COUPON_CODE_TAKEN', 'رمز الكوبون مستخدم من قبل',
          'Coupon code is already taken');
      }
      const row = await tx.coupon.create({
        data: {
          code,
          ...fields,
          ownerType: owner.type,
          ownerSellerId: owner.sellerId ?? null,
          isDemo: false,
          createdByUserId: user.userId,
        },
      });
      await this.audit(tx, {
        code, action: 'coupon_created', actor: user, reason,
        before: null, after: row as CouponRow,
      });
      return row;
    }).catch((error: unknown) => {
      // سباق إنشاء رمز واحد: القيد الفريد يحسم والخاسر 409 واضح.
      if (error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002') {
        throw conflict('COUPON_CODE_TAKEN', 'رمز الكوبون مستخدم من قبل',
          'Coupon code is already taken');
      }
      throw error;
    });
    return this.present(saved as CouponRow, 0);
  }

  async createAdmin(user: AuthPrincipal, input: unknown) {
    return this.create(user, input, { type: 'admin' });
  }

  async createSeller(user: AuthPrincipal, input: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    return this.create(user, input, { type: 'seller', sellerId });
  }

  private async update(
    user: AuthPrincipal,
    code: string,
    input: unknown,
    owner: { type: 'admin' | 'seller'; sellerId?: string },
  ) {
    const dto = assertObject(input);
    if (dto.code !== undefined
      && String(dto.code).trim().toUpperCase() !== code.trim().toUpperCase()) {
      throw bad('COUPON_CODE_IMMUTABLE', 'رمز الكوبون لا يتغير بعد إنشائه',
        'Coupon code cannot change after creation');
    }
    const reason = this.reasonOf(dto, true);
    const saved = await this.prisma.$transaction(async (tx) => {
      if (owner.type === 'seller') {
        await this.lockSellerCoupons(tx, owner.sellerId!);
      } else {
        await this.lockAdminCoupons(tx);
      }
      const rows = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT * FROM "coupons" WHERE "code" = ${code.trim().toUpperCase()}
        FOR UPDATE`;
      if (rows.length === 0) throw notFound();
      const before = await tx.coupon.findUniqueOrThrow({
        where: { code: code.trim().toUpperCase() },
      }) as CouponRow;
      if (owner.type === 'seller'
        && (before.ownerType !== 'seller' || before.ownerSellerId !== owner.sellerId)) {
        throw notFound();
      }
      const fields = await this.parseInput(tx, dto, before, owner);
      const row = await tx.coupon.update({
        where: { code: before.code },
        data: { ...fields, version: { increment: 1 } },
      });
      await this.audit(tx, {
        code: before.code, action: 'coupon_updated', actor: user, reason,
        before, after: row as CouponRow,
      });
      return row;
    });
    const counts = await this.usageCounts([saved.code]);
    return this.present(saved as CouponRow, counts.get(saved.code) ?? 0);
  }

  async updateAdmin(user: AuthPrincipal, code: string, input: unknown) {
    return this.update(user, code, input, { type: 'admin' });
  }

  async updateSeller(user: AuthPrincipal, code: string, input: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    return this.update(user, code, input, { type: 'seller', sellerId });
  }

  private async setActive(
    user: AuthPrincipal,
    code: string,
    input: unknown,
    active: boolean,
    owner: { type: 'admin' | 'seller'; sellerId?: string },
  ) {
    const dto = assertObject(input ?? {});
    const reason = this.reasonOf(dto, true);
    const saved = await this.prisma.$transaction(async (tx) => {
      if (owner.type === 'seller') {
        await this.lockSellerCoupons(tx, owner.sellerId!);
      } else {
        await this.lockAdminCoupons(tx);
      }
      await tx.$queryRaw`
        SELECT "code" FROM "coupons"
        WHERE "code" = ${code.trim().toUpperCase()} FOR UPDATE`;
      const before = await tx.coupon.findUnique({
        where: { code: code.trim().toUpperCase() },
      }) as CouponRow | null;
      if (!before) throw notFound();
      if (owner.type === 'seller'
        && (before.ownerType !== 'seller' || before.ownerSellerId !== owner.sellerId)) {
        throw notFound();
      }
      const row = await tx.coupon.update({
        where: { code: before.code },
        data: { isActive: active, version: { increment: 1 } },
      });
      await this.audit(tx, {
        code: before.code,
        action: active ? 'coupon_activated' : 'coupon_deactivated',
        actor: user, reason, before, after: row as CouponRow,
      });
      return row;
    });
    const counts = await this.usageCounts([saved.code]);
    return this.present(saved as CouponRow, counts.get(saved.code) ?? 0);
  }

  async deactivateAdmin(user: AuthPrincipal, code: string, input: unknown) {
    return this.setActive(user, code, input, false, { type: 'admin' });
  }

  async activateAdmin(user: AuthPrincipal, code: string, input: unknown) {
    return this.setActive(user, code, input, true, { type: 'admin' });
  }

  /**
   * الدفعة 141: نسخ البائع كوبونه برمز جديد.
   * فحص الكود: إنشاء/تعديل/تفعيل/تعطيل
   * قائمة ونسخ كوبون غائب فبُني لتجديد
   * عرض موسمي بلا إعادة إدخال. البائع
   * النشط وحده لكوبونه (غيره والإدارة
   * 404، أدوار خاطئة 403) بجسم صارم
   * {newCode, validFrom?, validUntil?,
   * reason?}؛ النسخة معطَّلة دائماً
   * (لا تفعيل صامت) وغير تجريبية وبنفس
   * الخصم والنطاق والحدود والظهور
   * والمستهدف والتحمّل، ونافذة سريان
   * المصدر أو بديل صريح مُتحقق منه،
   * وبلا استخدامات منقولة فعدّادها صفر
   * ولقطات طلبات المصدر لا تُمسّ. رمز
   * مأخوذ أو مساوٍ للمصدر أو محجوز
   * مرفوض، وقفل عروض البائع يسلسل
   * التزامن فنسخة وتدقيق coupon_duplicated
   * واحدين والخاسر 409، وفشل منتصف
   * المعاملة rollback للنسخة وتدقيقها.
   * تدقيق بلقطتين بلا هاتف مستهدف.
   */
  async duplicateSeller(
    user: AuthPrincipal, code: string, input: unknown,
  ) {
    const sellerId = await this.requireActiveSeller(user);
    return this.duplicate(user, code, input,
      { type: 'seller', sellerId });
  }

  /**
   * الدفعة 142: نسخ الإدارة كوبون منصتها برمز
   * جديد معطَّلاً. فحص الكود: نسخ البائع
   * كوبونه (141) وإنشاء/تعديل/تفعيل/تعطيل
   * الإدارة قائمة ونسخ كوبون المنصة غائب،
   * فبُني لتجديد عرض منصة موسمي بلا إعادة
   * إدخال. إدارة بصلاحية promotions:write
   * وحدها (حارس الصلاحيات) لكوبون منصة
   * (كوبون بائع 404، أدوار خاطئة 403، بلا
   * دخول 401) بجسم صارم كنسخ البائع؛
   * النسخة معطَّلة دائماً وغير تجريبية
   * وبنفس الخصم والنطاق والحدود والظهور
   * والمستهدف وتحمّل المنصة، ونافذة
   * المصدر أو بديل صريح، وبلا استخدامات
   * منقولة. قفل عروض الإدارة يسلسل
   * التزامن فنسخة وتدقيق واحدين والخاسر
   * 409، وفشل منتصف المعاملة rollback.
   */
  async duplicateAdmin(
    user: AuthPrincipal, code: string, input: unknown,
  ) {
    return this.duplicate(user, code, input, { type: 'admin' });
  }

  private async duplicate(
    user: AuthPrincipal, code: string, input: unknown,
    owner: { type: 'admin' | 'seller'; sellerId?: string },
  ) {
    if (typeof input !== 'object' || input === null
      || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة',
        'Invalid request body');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (!['newCode', 'validFrom', 'validUntil', 'reason']
        .includes(key)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const rawNew = optStr(dto.newCode, 'newCode', 40);
    const newCode = rawNew?.trim().toUpperCase() ?? '';
    if (!COUPON_CODE_PATTERN.test(newCode)
      || ['AUDIT', 'AVAILABLE', 'FIRST-ORDER', 'DEACTIVATE-ALL',
        'ACTIVATE-ALL', 'DUPLICATE'].includes(newCode)) {
      throw bad('INVALID_COUPON_CODE',
        'رمز الكوبون الجديد 3–32 حرفاً إنجليزياً كبيراً/رقماً/شرطة ويبدأ بحرف أو رقم، ولا يكون كلمة محجوزة',
        'New coupon code must be 3-32 uppercase letters/digits/dashes and not a reserved word');
    }
    const reason = this.reasonOf(dto, false);
    const sourceCode = code.trim().toUpperCase();
    if (newCode === sourceCode) {
      throw conflict('COUPON_CODE_TAKEN',
        'رمز النسخة يجب أن يختلف عن رمز المصدر',
        'Duplicate code must differ from the source code');
    }
    const saved = await this.prisma.$transaction(async (tx) => {
      if (owner.type === 'seller') {
        await this.lockSellerCoupons(tx, owner.sellerId!);
      } else {
        await this.lockAdminCoupons(tx);
      }
      await tx.$queryRaw`
        SELECT "code" FROM "coupons"
        WHERE "code" = ${sourceCode} FOR UPDATE`;
      const before = await tx.coupon.findUnique({
        where: { code: sourceCode },
      }) as CouponRow | null;
      if (!before || before.ownerType !== owner.type
        || (owner.type === 'seller'
          && before.ownerSellerId !== owner.sellerId)) {
        throw notFound();
      }
      const existing = await tx.coupon.findUnique({
        where: { code: newCode }, select: { code: true },
      });
      if (existing) {
        throw conflict('COUPON_CODE_TAKEN',
          'رمز الكوبون مستخدم من قبل',
          'Coupon code is already taken');
      }
      const fields = await this.parseInput(tx, {
        validFrom: dto.validFrom,
        validUntil: dto.validUntil,
        isActive: false,
      }, before, owner);
      const row = await tx.coupon.create({
        data: {
          code: newCode, ...fields, isActive: false,
          ownerType: owner.type,
          ownerSellerId: owner.type === 'seller'
            ? owner.sellerId : null,
          isDemo: false, createdByUserId: user.userId,
        },
      });
      await this.audit(tx, {
        code: newCode, action: 'coupon_duplicated',
        actor: user, reason, before, after: row as CouponRow,
      });
      return row;
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002') {
        throw conflict('COUPON_CODE_TAKEN',
          'رمز الكوبون مستخدم من قبل',
          'Coupon code is already taken');
      }
      throw error;
    });
    return {
      ...this.present(saved as CouponRow, 0),
      sourceCode, alreadyApplied: false,
    };
  }

  async deactivateSeller(user: AuthPrincipal, code: string, input: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    return this.setActive(user, code, input, false, { type: 'seller', sellerId });
  }

  async activateSeller(user: AuthPrincipal, code: string, input: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    return this.setActive(user, code, input, true, { type: 'seller', sellerId });
  }

  /**
   * الدفعة 116: تعطيل البائع كل كوبوناته النشطة
   * دفعة واحدة (إيقاف طارئ لعروضه). فحص الكود:
   * تعطيل كوبون واحد قائم وتعطيل الكل غائب.
   * البائع النشط وحده لعروضه (ownerType=seller)
   * بجسم صارم {reason} إلزامي كما التعطيل
   * الواحد، والنشط وحده (isActive) أياً كانت
   * نافذة سريانه يُعطَّل بزيادة إصدار وتدقيق
   * coupon_deactivated لكل كوبون بالسبب ولقطتي
   * قبل/بعد بلا هاتف مستهدف، والمعطَّل أصلاً
   * وعروض الإدارة وبائع آخر لا تُمسّ، ولقطات
   * الطلبات والاستخدامات السابقة باقية. فراغ
   * عدم تكرار alreadyApplied بلا أثر وبلا
   * تدقيق ثانٍ. قفل عروض البائع وقفل صفوف
   * النشطة مرتبة بالرمز يسلسلان التزامن مع
   * إنشاء/تعديل/تفعيل البائع ومع تعطيلين
   * جماعيين فأثر واحد، وفشل منتصف المعاملة
   * rollback للتعطيل وتدقيقه معاً.
   */
  async deactivateAllSeller(user: AuthPrincipal, input: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    if (typeof input !== 'object' || input === null
      || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة',
        'Invalid request body');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'reason') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const reason = this.reasonOf(dto, true)!;
    return this.prisma.$transaction(async (tx) => {
      await this.lockSellerCoupons(tx, sellerId);
      const locked = await tx.$queryRaw<{ code: string }[]>`
        SELECT "code" FROM "coupons"
        WHERE "owner_type" = 'seller'
          AND "owner_seller_id" = ${sellerId}
          AND "is_active" = true
        ORDER BY "code" ASC FOR UPDATE`;
      const codes = locked.map((r) => r.code);
      if (codes.length === 0) {
        return {
          deactivatedCount: 0, codes: [] as string[],
          activeCountAfter: 0, alreadyApplied: true,
        };
      }
      for (const code of codes) {
        const before = await tx.coupon.findUniqueOrThrow({
          where: { code },
        }) as CouponRow;
        const row = await tx.coupon.update({
          where: { code },
          data: { isActive: false, version: { increment: 1 } },
        });
        await this.audit(tx, {
          code, action: 'coupon_deactivated', actor: user, reason,
          before, after: row as CouponRow,
        });
      }
      return {
        deactivatedCount: codes.length, codes,
        activeCountAfter: 0, alreadyApplied: false,
      };
    });
  }

  /**
   * الدفعة 118: تفعيل البائع كل كوبوناته
   * المعطَّلة دفعة واحدة (استئناف عروضه بعد
   * إيقاف). فحص الكود: تفعيل كوبون واحد
   * وتعطيل الكل (116) قائمان وتفعيل الكل
   * غائب. البائع النشط وحده لعروضه بجسم
   * صارم {reason} إلزامي كما التفعيل
   * الواحد، والمعطَّل وحده (isActive=false)
   * أياً كانت نافذة سريانه يُفعَّل بزيادة
   * إصدار وتدقيق coupon_activated لكل
   * كوبون بالسبب ولقطتي قبل/بعد بلا هاتف
   * مستهدف، والنشط أصلاً وعروض الإدارة
   * وبائع آخر ولقطات الطلبات والاستخدامات
   * لا تُمسّ، ونافذة السريان لا تُمدَّد
   * فالمنتهي يبقى غير قابل للاستخدام رغم
   * التفعيل. فراغ عدم تكرار alreadyApplied
   * بلا أثر وبلا تدقيق ثانٍ. قفل عروض
   * البائع وقفل صفوف المعطَّلة مرتبة
   * بالرمز يسلسلان التزامن مع إنشاء/تعديل/
   * تعطيل البائع ومع تفعيلين جماعيين فأثر
   * واحد، وفشل منتصف المعاملة rollback
   * للتفعيل وتدقيقه معاً.
   */
  async activateAllSeller(user: AuthPrincipal, input: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    if (typeof input !== 'object' || input === null
      || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة',
        'Invalid request body');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'reason') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const reason = this.reasonOf(dto, true)!;
    return this.prisma.$transaction(async (tx) => {
      await this.lockSellerCoupons(tx, sellerId);
      const locked = await tx.$queryRaw<{ code: string }[]>`
        SELECT "code" FROM "coupons"
        WHERE "owner_type" = 'seller'
          AND "owner_seller_id" = ${sellerId}
          AND "is_active" = false
        ORDER BY "code" ASC FOR UPDATE`;
      const codes = locked.map((r) => r.code);
      if (codes.length === 0) {
        return {
          activatedCount: 0, codes: [] as string[],
          inactiveCountAfter: 0, alreadyApplied: true,
        };
      }
      for (const code of codes) {
        const before = await tx.coupon.findUniqueOrThrow({
          where: { code },
        }) as CouponRow;
        const row = await tx.coupon.update({
          where: { code },
          data: { isActive: true, version: { increment: 1 } },
        });
        await this.audit(tx, {
          code, action: 'coupon_activated', actor: user, reason,
          before, after: row as CouponRow,
        });
      }
      return {
        activatedCount: codes.length, codes,
        inactiveCountAfter: 0, alreadyApplied: false,
      };
    });
  }

  /**
   * الدفعة 123: تعطيل الإدارة كل كوبونات
   * المنصة النشطة دفعة واحدة (إيقاف طارئ
   * لعروض المنصة). فحص الكود: تعطيل كوبون
   * إدارة واحد وتعطيل/تفعيل كل عروض البائع
   * (116/118) قائمة، وتعطيل كل عروض
   * الإدارة غائب، فبُني. الإدارة وحدها
   * بصلاحية promotions:write لعروضها
   * (ownerType=admin) بجسم صارم {reason}
   * إلزامي كما التعطيل الواحد، والنشط وحده
   * أياً كانت نافذة سريانه يُعطَّل بزيادة
   * إصدار وتدقيق coupon_deactivated لكل
   * كوبون بالسبب ولقطتي قبل/بعد بلا هاتف
   * مستهدف، والمعطَّل أصلاً وعروض البائعين
   * ولقطات الطلبات والاستخدامات السابقة لا
   * تُمسّ. فراغ عدم تكرار alreadyApplied
   * بلا أثر وبلا تدقيق ثانٍ. رمز
   * DEACTIVATE-ALL محجوز لمسار أصلاً. قفل
   * عروض الإدارة وقفل صفوف النشطة مرتبة
   * بالرمز يسلسلان التزامن مع إنشاء/تعديل/
   * تفعيل الإدارة ومع تعطيلين جماعيين فأثر
   * واحد، وفشل منتصف المعاملة rollback
   * للتعطيل وتدقيقه معاً.
   */
  async deactivateAllAdmin(user: AuthPrincipal, input: unknown) {
    if (typeof input !== 'object' || input === null
      || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة',
        'Invalid request body');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'reason') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const reason = this.reasonOf(dto, true)!;
    return this.prisma.$transaction(async (tx) => {
      await this.lockAdminCoupons(tx);
      const locked = await tx.$queryRaw<{ code: string }[]>`
        SELECT "code" FROM "coupons"
        WHERE "owner_type" = 'admin'
          AND "is_active" = true
        ORDER BY "code" ASC FOR UPDATE`;
      const codes = locked.map((r) => r.code);
      if (codes.length === 0) {
        return {
          deactivatedCount: 0, codes: [] as string[],
          activeCountAfter: 0, alreadyApplied: true,
        };
      }
      for (const code of codes) {
        const before = await tx.coupon.findUniqueOrThrow({
          where: { code },
        }) as CouponRow;
        const row = await tx.coupon.update({
          where: { code },
          data: { isActive: false, version: { increment: 1 } },
        });
        await this.audit(tx, {
          code, action: 'coupon_deactivated', actor: user, reason,
          before, after: row as CouponRow,
        });
      }
      return {
        deactivatedCount: codes.length, codes,
        activeCountAfter: 0, alreadyApplied: false,
      };
    });
  }

  /**
   * الدفعة 126: تفعيل الإدارة كل كوبونات
   * المنصة المعطَّلة دفعة واحدة (استئناف
   * عروض المنصة بعد إيقاف). فحص الكود:
   * تفعيل كوبون إدارة واحد وتعطيل كل
   * عروض الإدارة (123) وتفعيل كل عروض
   * البائع (118) قائمة، وتفعيل كل عروض
   * الإدارة غائب، فبُني. الإدارة وحدها
   * بصلاحية promotions:write لعروضها
   * (ownerType=admin) بجسم صارم {reason}
   * إلزامي كما التفعيل الواحد، والمعطَّل
   * وحده أياً كانت نافذة سريانه يُفعَّل
   * بزيادة إصدار وتدقيق coupon_activated
   * لكل كوبون بالسبب ولقطتي قبل/بعد بلا
   * هاتف مستهدف، والنشط أصلاً وعروض
   * البائعين ولقطات الطلبات والاستخدامات
   * السابقة لا تُمسّ، ونافذة السريان لا
   * تُمدَّد فالمنتهي يبقى غير قابل
   * للاستخدام رغم التفعيل. فراغ عدم
   * تكرار alreadyApplied بلا أثر وبلا
   * تدقيق ثانٍ. رمز ACTIVATE-ALL محجوز
   * لمسار أصلاً. قفل عروض الإدارة وقفل
   * صفوف المعطَّلة مرتبة بالرمز يسلسلان
   * التزامن مع إنشاء/تعديل/تعطيل الإدارة
   * ومع تفعيلين جماعيين فأثر واحد، وفشل
   * منتصف المعاملة rollback للتفعيل
   * وتدقيقه معاً.
   */
  async activateAllAdmin(user: AuthPrincipal, input: unknown) {
    if (typeof input !== 'object' || input === null
      || Array.isArray(input)) {
      throw bad('INVALID_BODY', 'بيانات الطلب غير صالحة',
        'Invalid request body');
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'reason') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const reason = this.reasonOf(dto, true)!;
    return this.prisma.$transaction(async (tx) => {
      await this.lockAdminCoupons(tx);
      const locked = await tx.$queryRaw<{ code: string }[]>`
        SELECT "code" FROM "coupons"
        WHERE "owner_type" = 'admin'
          AND "is_active" = false
        ORDER BY "code" ASC FOR UPDATE`;
      const codes = locked.map((r) => r.code);
      if (codes.length === 0) {
        return {
          activatedCount: 0, codes: [] as string[],
          inactiveCountAfter: 0, alreadyApplied: true,
        };
      }
      for (const code of codes) {
        const before = await tx.coupon.findUniqueOrThrow({
          where: { code },
        }) as CouponRow;
        const row = await tx.coupon.update({
          where: { code },
          data: { isActive: true, version: { increment: 1 } },
        });
        await this.audit(tx, {
          code, action: 'coupon_activated', actor: user, reason,
          before, after: row as CouponRow,
        });
      }
      return {
        activatedCount: codes.length, codes,
        inactiveCountAfter: 0, alreadyApplied: false,
      };
    });
  }
}
