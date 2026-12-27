import { HttpStatus } from '@nestjs/common';
import { bilingualError } from './errors';

/**
 * الدفعة 77: ترقيم خادمي صارم لقوائم الإدارة. page/pageSize
 * أعداد صحيحة عشرية فقط (لا كسور ولا إشارة ولا فراغات)،
 * وحجم الصفحة الأقصى معلن 100؛ الفلترة والعدّ والترقيم
 * في PostgreSQL فلا سقف 500 ولا تحميل الكل في الذاكرة.
 */
export const MAX_PAGE_SIZE = 100;

export function parsePagination(
  query: Record<string, string | undefined>,
  defaultPageSize = 50,
): { page: number; pageSize: number; skip: number } {
  const parse = (value: string | undefined, fallback: number) => {
    if (value === undefined) return fallback;
    if (!/^[0-9]{1,9}$/.test(value)) return Number.NaN;
    return Number(value);
  };
  const page = parse(query.page, 1);
  const pageSize = parse(query.pageSize, defaultPageSize);
  if (!Number.isInteger(page) || page < 1
    || !Number.isInteger(pageSize) || pageSize < 1
    || pageSize > MAX_PAGE_SIZE) {
    throw bilingualError(
      HttpStatus.BAD_REQUEST, 'INVALID_PAGINATION',
      `تصفح الصفحات غير صالح؛ حجم الصفحة 1–${MAX_PAGE_SIZE}`,
      `Invalid pagination; page size must be 1-${MAX_PAGE_SIZE}`,
    );
  }
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function totalPages(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}
