import { HttpStatus, Injectable } from '@nestjs/common';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';

/**
 * الدفعة 43 — تفضيل لغة الواجهة لكل مستخدم مسجل في PostgreSQL:
 * عربي RTL افتراضياً عند غياب صف، إنجليزي LTR اختياري محفوظ.
 * فرض خادمي صارم: قيم ar/en فقط، جسم {language} وحده، وعزل
 * كامل بمفتاح المستخدم من الجلسة (لا معرّف مستخدم في الطلب
 * أصلاً فلا يغيّر أحد لغة غيره). آخر كتابة آمنة عند التزامن
 * بقفل صف داخل معاملة، وإعادة إرسال بمفتاح عدم تكرار وقيمة
 * نفسيهما إعادة بلا رفع إصدار، وبقيمة مختلفة 409 صريح.
 * انقطاع القاعدة يصعد لمرشح 503 العام بلا fallback صامت.
 */

export type SupportedLanguage = 'ar' | 'en';

export interface LanguagePreferenceView {
  language: SupportedLanguage;
  dir: 'rtl' | 'ltr';
  /** true عند غياب صف محفوظ: الافتراضي العربي لا اختيار صريح. */
  isDefault: boolean;
  version: number;
  updatedAt: string | null;
  replayed?: boolean;
}

const SUPPORTED: readonly string[] = ['ar', 'en'];

function view(row: {
  language: string;
  version: number;
  updatedAt: Date;
} | null, replayed = false): LanguagePreferenceView {
  if (!row) {
    return {
      language: 'ar', dir: 'rtl', isDefault: true, version: 0,
      updatedAt: null, ...(replayed ? { replayed } : {}),
    };
  }
  const language = row.language as SupportedLanguage;
  return {
    language,
    dir: language === 'en' ? 'ltr' : 'rtl',
    isDefault: false,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    ...(replayed ? { replayed } : {}),
  };
}

@Injectable()
export class LanguagePreferenceService {
  constructor(private readonly prisma: PrismaService) {}

  async get(user: AuthPrincipal): Promise<LanguagePreferenceView> {
    const row = await this.prisma.userLanguagePreference.findUnique({
      where: { userId: user.userId },
    });
    return view(row);
  }

  async update(
    user: AuthPrincipal,
    body: unknown,
    idempotencyKey?: string,
  ): Promise<LanguagePreferenceView> {
    const language = this.parseBody(body);
    const key = this.parseIdempotencyKey(idempotencyKey);
    return this.prisma.$transaction(async (tx) => {
      // إنشاء صف افتراضي عند الغياب ثم قفله: كتّاب متزامنون
      // لنفس المستخدم يتسلسلون على الصف، وآخر كتابة تفوز
      // بإصدار متزايد بلا فقدان أو تكرار أثر.
      await tx.$executeRaw`
        INSERT INTO "user_language_preferences" ("user_id", "language")
        VALUES (${user.userId}, 'ar')
        ON CONFLICT ("user_id") DO NOTHING`;
      const rows = await tx.$queryRaw<Array<{
        language: string;
        version: number;
        last_idempotency_key: string | null;
        updated_at: Date;
      }>>`
        SELECT "language", "version", "last_idempotency_key", "updated_at"
        FROM "user_language_preferences"
        WHERE "user_id" = ${user.userId}
        FOR UPDATE`;
      const current = rows[0];
      if (!current) {
        // لا يحدث بعد الإدراج أعلاه إلا بحذف مستخدم متزامن.
        throw bilingualError(
          HttpStatus.NOT_FOUND, 'USER_NOT_FOUND',
          'الحساب غير موجود', 'Account not found',
        );
      }
      if (key && current.last_idempotency_key === key) {
        if (current.language === language) {
          return view(
            {
              language: current.language,
              version: current.version,
              updatedAt: new Date(current.updated_at),
            },
            true,
          );
        }
        throw bilingualError(
          HttpStatus.CONFLICT, 'IDEMPOTENCY_KEY_REUSED',
          'مفتاح عدم التكرار مستخدم بقيمة لغة مختلفة',
          'Idempotency key already used with a different language',
        );
      }
      const updated = await tx.userLanguagePreference.update({
        where: { userId: user.userId },
        data: {
          language,
          version: { increment: 1 },
          lastIdempotencyKey: key,
        },
      });
      return view(updated);
    });
  }

  private parseBody(body: unknown): SupportedLanguage {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw this.invalid();
    }
    const keys = Object.keys(body as Record<string, unknown>);
    if (keys.length !== 1 || keys[0] !== 'language') throw this.invalid();
    const language = (body as { language?: unknown }).language;
    if (typeof language !== 'string' || !SUPPORTED.includes(language)) {
      throw this.invalid();
    }
    return language as SupportedLanguage;
  }

  private parseIdempotencyKey(raw?: string): string | null {
    if (raw === undefined) return null;
    const key = raw.trim();
    if (!key || key.length > 200) {
      throw bilingualError(
        HttpStatus.BAD_REQUEST, 'IDEMPOTENCY_KEY_INVALID',
        'مفتاح عدم التكرار غير صالح', 'Invalid idempotency key',
      );
    }
    return key;
  }

  private invalid() {
    return bilingualError(
      HttpStatus.BAD_REQUEST, 'LANGUAGE_INVALID',
      'اللغة يجب أن تكون ar أو en فقط',
      'Language must be ar or en only',
    );
  }
}
