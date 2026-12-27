import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { normalizeYemeniPhone } from '../common/phone';
import { DeliveryService } from '../delivery/delivery.service';
import {
  DecisionOutcome,
  SELLER_ONBOARDING_REPOSITORY,
  SellerOnboardingRepository,
} from './seller-onboarding.repository';
import {
  SELLER_APPLICATION_STATUSES,
  SellerApplication,
  SellerApplicationStatus,
  SubmitSellerApplicationInput,
} from './seller-onboarding.types';

/**
 * تسجيل البائع ذاتياً واعتماد الإدارة (الدفعة 9).
 * عميل مسجل يطلب فتح متجر، والإدارة تعتمد/ترفض بسبب/توقف/تعيد
 * تفعيل. البائع غير المعتمد يبقى عميلاً فلا يصل لبوابة البائع أصلاً،
 * والمعتمد يدير منتجات متجره فقط بعزل الدفعة 3، والموقوف لا ينشر
 * ومنتجاته مخفية من الكتالوج العام.
 */

const ARABIC = /[\u0600-\u06FF]/;
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$/;
const CODE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseBody(
  body: unknown,
  allowed: string[],
): Record<string, unknown> {
  if (!isRecord(body)) {
    throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
  }
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
  return body;
}

function reqString(
  body: Record<string, unknown>,
  key: string,
  code: string,
  ar: string,
  en: string,
  max: number,
  min = 2,
): string {
  const v = body[key];
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) {
    throw bad(code, ar, en);
  }
  return v.trim();
}

function optString(
  body: Record<string, unknown>,
  key: string,
  code: string,
  ar: string,
  en: string,
  max: number,
): string {
  const v = body[key];
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string' || v.trim().length > max) throw bad(code, ar, en);
  return v.trim();
}

@Injectable()
export class SellerOnboardingService {
  constructor(
    @Inject(SELLER_ONBOARDING_REPOSITORY)
    private readonly repository: SellerOnboardingRepository,
    private readonly delivery: DeliveryService,
  ) {}

  async submit(
    user: AuthPrincipal,
    body: unknown,
  ): Promise<SellerApplication> {
    const input = this.parseSubmitBody(body);
    const outcome = await this.repository.submit(user.userId, input);
    switch (outcome.status) {
      case 'ok':
        await this.processOutboxInline();
        return outcome.application;
      case 'already_seller':
        throw conflict(
          'ALREADY_SELLER',
          'حسابك بائع أصلاً أو ليس حساب عميل',
          'Your account is already a seller or is not a customer account',
        );
      case 'active_exists':
        throw conflict(
          'SELLER_APPLICATION_EXISTS',
          'لديك طلب انضمام نشط أصلاً، تابع حالته بدل طلب جديد',
          'You already have an active seller application',
        );
      case 'slug_taken':
        throw conflict(
          'STORE_SLUG_TAKEN',
          'رابط المتجر مستخدم، اختر رابطاً آخر',
          'Store link is already taken, choose another',
        );
      case 'name_taken':
        throw conflict(
          'STORE_NAME_TAKEN',
          'اسم المتجر مستخدم، اختر اسماً آخر',
          'Store name is already taken, choose another',
        );
      case 'category_not_found':
        throw bad(
          'INVALID_CATEGORY',
          'تصنيف المتجر غير موجود',
          'Store category does not exist',
        );
      case 'district_not_found':
        throw bad(
          'INVALID_DISTRICT',
          'المديرية غير موجودة في هذه المحافظة أو غير متاحة بعد',
          'District does not exist in this governorate or is not available yet',
        );
    }
  }

  async myApplication(
    user: AuthPrincipal,
  ): Promise<SellerApplication | null> {
    return this.repository.latestForUser(user.userId);
  }

  /** تعديل الطلب المعلق قبل قرار الإدارة؛ بعد القرار لا تعديل. */
  async updateMine(
    user: AuthPrincipal,
    body: unknown,
  ): Promise<SellerApplication> {
    const input = this.parseSubmitBody(body);
    const outcome = await this.repository.updatePending(user.userId, input);
    if (outcome.status === 'not_pending') {
      throw conflict(
        'INVALID_APPLICATION_STATE',
        'لا يوجد طلب معلق قابل للتعديل؛ التعديل قبل قرار الإدارة فقط',
        'No pending application to edit; editing is allowed only before the admin decision',
      );
    }
    if (outcome.status === 'ok') return outcome.application;
    // بقية النتائج نفس أخطاء التقديم
    return this.submitOutcomeError(outcome.status);
  }

  private submitOutcomeError(status: string): never {
    switch (status) {
      case 'slug_taken':
        throw conflict('STORE_SLUG_TAKEN', 'رابط المتجر مستخدم، اختر رابطاً آخر', 'Store link is already taken, choose another');
      case 'name_taken':
        throw conflict('STORE_NAME_TAKEN', 'اسم المتجر مستخدم، اختر اسماً آخر', 'Store name is already taken, choose another');
      case 'category_not_found':
        throw bad('INVALID_CATEGORY', 'تصنيف المتجر غير موجود', 'Store category does not exist');
      case 'district_not_found':
        throw bad('INVALID_DISTRICT', 'المديرية غير موجودة في هذه المحافظة أو غير متاحة بعد', 'District does not exist in this governorate or is not available yet');
      default:
        throw conflict('SELLER_APPLICATION_EXISTS', 'لديك طلب انضمام نشط أصلاً', 'You already have an active seller application');
    }
  }

  async listApplications(
    status?: string,
  ): Promise<SellerApplication[]> {
    if (
      status !== undefined &&
      status !== '' &&
      !SELLER_APPLICATION_STATUSES.includes(
        status as SellerApplicationStatus,
      )
    ) {
      throw bad(
        'INVALID_STATUS',
        'حالة طلب غير صالحة',
        'Invalid application status',
      );
    }
    return this.repository.list(
      status ? (status as SellerApplicationStatus) : undefined,
    );
  }

  async getApplication(id: string): Promise<SellerApplication> {
    const application = await this.repository.getById(id);
    if (!application) throw this.notFound();
    return application;
  }

  async approve(
    admin: AuthPrincipal,
    id: string,
  ): Promise<SellerApplication> {
    return this.decision(
      await this.repository.approve(id, admin.userId),
    );
  }

  async reject(
    admin: AuthPrincipal,
    id: string,
    body: unknown,
  ): Promise<SellerApplication> {
    const { reasonAr, reasonEn } = this.parseReason(body);
    return this.decision(
      await this.repository.reject(id, admin.userId, reasonAr, reasonEn),
    );
  }

  async suspend(
    admin: AuthPrincipal,
    id: string,
    body: unknown,
  ): Promise<SellerApplication> {
    const { reasonAr, reasonEn } = this.parseReason(body);
    return this.decision(
      await this.repository.suspend(id, admin.userId, reasonAr, reasonEn),
    );
  }

  async reactivate(
    admin: AuthPrincipal,
    id: string,
  ): Promise<SellerApplication> {
    return this.decision(
      await this.repository.reactivate(id, admin.userId),
    );
  }

  private async decision(
    outcome: DecisionOutcome,
  ): Promise<SellerApplication> {
    switch (outcome.status) {
      case 'ok':
        await this.processOutboxInline();
        return outcome.application;
      case 'not_found':
        throw this.notFound();
      case 'invalid_state':
        throw conflict(
          'INVALID_APPLICATION_STATE',
          `لا يمكن تنفيذ هذا القرار وطلب الانضمام بحالة: ${outcome.current}`,
          `This decision is not allowed while the application is: ${outcome.current}`,
        );
      case 'slug_taken':
        throw conflict(
          'STORE_SLUG_TAKEN',
          'رابط المتجر صار مستخدماً، لا يمكن الاعتماد الآن',
          'Store link became taken; cannot approve now',
        );
      case 'name_taken':
        throw conflict(
          'STORE_NAME_TAKEN',
          'اسم المتجر صار مستخدماً، لا يمكن الاعتماد الآن',
          'Store name became taken; cannot approve now',
        );
      case 'user_not_customer':
        throw conflict(
          'USER_NOT_CUSTOMER',
          'حساب مقدم الطلب لم يعد عميلاً، لا يمكن ربط متجر به',
          'Applicant account is no longer a customer',
        );
    }
  }

  private notFound() {
    return bilingualError(
      HttpStatus.NOT_FOUND,
      'SELLER_APPLICATION_NOT_FOUND',
      'طلب الانضمام غير موجود',
      'Seller application not found',
    );
  }

  /** معالجة فورية أفضل جهد؛ العامل الدوري وإعادة التشغيل ضمان Outbox. */
  private async processOutboxInline(): Promise<void> {
    await this.delivery.processOutboxNow().catch(() => undefined);
  }

  private parseReason(body: unknown): {
    reasonAr: string;
    reasonEn?: string;
  } {
    const dto = parseBody(body ?? {}, ['reasonAr', 'reasonEn']);
    const reasonAr = reqString(
      dto,
      'reasonAr',
      'REASON_REQUIRED',
      'سبب القرار مطلوب بالعربية',
      'Decision reason in Arabic is required',
      500,
      3,
    );
    const reasonEn = optString(
      dto,
      'reasonEn',
      'INVALID_REASON_EN',
      'سبب القرار بالإنجليزية طويل جداً',
      'English decision reason is too long',
      500,
    );
    return { reasonAr, ...(reasonEn ? { reasonEn } : {}) };
  }

  private parseSubmitBody(body: unknown): SubmitSellerApplicationInput {
    const dto = parseBody(body, [
      'storeNameAr',
      'storeNameEn',
      'slug',
      'governorateCode',
      'districtCode',
      'neighborhoodId',
      'contactName',
      'contactPhone',
      'descriptionAr',
      'descriptionEn',
      'categoryId',
    ]);
    const storeNameAr = reqString(
      dto,
      'storeNameAr',
      'INVALID_STORE_NAME_AR',
      'اسم المتجر بالعربية مطلوب ويجب أن يحتوي حروفاً عربية',
      'Arabic store name is required and must contain Arabic letters',
      120,
    );
    if (!ARABIC.test(storeNameAr)) {
      throw bad(
        'INVALID_STORE_NAME_AR',
        'اسم المتجر بالعربية يجب أن يحتوي حروفاً عربية',
        'Arabic store name must contain Arabic letters',
      );
    }
    const slugRaw = reqString(
      dto,
      'slug',
      'INVALID_SLUG',
      'رابط المتجر مطلوب بحروف إنجليزية صغيرة وأرقام وشرطات',
      'Store link is required using lowercase letters, digits and hyphens',
      63,
      3,
    );
    const slug = slugRaw.toLowerCase();
    if (!SLUG_PATTERN.test(slug) || slug.includes('--')) {
      throw bad(
        'INVALID_SLUG',
        'رابط المتجر: حروف إنجليزية صغيرة وأرقام وشرطات مفردة، يبدأ وينتهي بحرف أو رقم',
        'Store link: lowercase letters, digits and single hyphens, starting and ending with a letter or digit',
      );
    }
    const governorateCode = reqString(
      dto,
      'governorateCode',
      'INVALID_GOVERNORATE',
      'المحافظة مطلوبة',
      'Governorate is required',
      64,
      2,
    );
    const districtCode = reqString(
      dto,
      'districtCode',
      'INVALID_DISTRICT',
      'المديرية مطلوبة',
      'District is required',
      64,
      1,
    );
    if (!CODE_PATTERN.test(governorateCode) || !CODE_PATTERN.test(districtCode)) {
      throw bad(
        'INVALID_DISTRICT',
        'المحافظة أو المديرية غير صالحة',
        'Invalid governorate or district',
      );
    }
    const contactPhone = normalizeYemeniPhone(dto.contactPhone);
    if (!contactPhone) {
      throw bad(
        'INVALID_CONTACT_PHONE',
        'هاتف التواصل اليمني غير صالح',
        'Invalid Yemeni contact phone number',
      );
    }
    const contactName = optString(
      dto,
      'contactName',
      'INVALID_CONTACT_NAME',
      'اسم التواصل طويل جداً',
      'Contact name is too long',
      100,
    );
    const categoryId = reqString(
      dto,
      'categoryId',
      'INVALID_CATEGORY',
      'تصنيف المتجر الرئيسي مطلوب',
      'Main store category is required',
      64,
      2,
    );
    return {
      categoryId,
      storeNameAr,
      storeNameEn: optString(
        dto,
        'storeNameEn',
        'INVALID_STORE_NAME_EN',
        'اسم المتجر بالإنجليزية طويل جداً',
        'English store name is too long',
        120,
      ),
      slug,
      governorateCode,
      districtCode,
      ...(optString(dto, 'neighborhoodId', 'INVALID_NEIGHBORHOOD',
        'الحي المرجعي غير صالح', 'Invalid neighborhood', 128)
        ? { neighborhoodId: optString(dto, 'neighborhoodId',
            'INVALID_NEIGHBORHOOD', 'الحي المرجعي غير صالح',
            'Invalid neighborhood', 128) }
        : {}),
      ...(contactName ? { contactName } : {}),
      contactPhone,
      descriptionAr: optString(
        dto,
        'descriptionAr',
        'INVALID_DESCRIPTION',
        'وصف المتجر طويل جداً',
        'Store description is too long',
        2000,
      ),
      descriptionEn: optString(
        dto,
        'descriptionEn',
        'INVALID_DESCRIPTION',
        'وصف المتجر طويل جداً',
        'Store description is too long',
        2000,
      ),
    };
  }
}
