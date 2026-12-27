import { HttpException, HttpStatus } from '@nestjs/common';

/** خطأ ثنائي اللغة موحّد الجسم: {code, messageAr, messageEn}. */
export function bilingualError(
  status: HttpStatus,
  code: string,
  messageAr: string,
  messageEn: string,
): HttpException {
  return new HttpException({ code, messageAr, messageEn }, status);
}
