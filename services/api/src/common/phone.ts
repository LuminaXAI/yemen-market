/** هاتف يمني: 7xxxxxxxx (9 أرقام، الصيغة الشائعة) أو 07xxxxxxxx أو +9677xxxxxxxx. */
const BARE_PHONE_PATTERN = /^(7\d{8})$/;
const LOCAL_PHONE_PATTERN = /^0(7\d{8})$/;
const INTL_PHONE_PATTERN = /^\+967(7\d{8})$/;

/** يطبّع رقم الهاتف إلى +9677xxxxxxxx أو يعيد undefined إن لم يكن صالحاً. */
export function normalizeYemeniPhone(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const compact = raw.replace(/[\s-]/g, '');
  const match =
    BARE_PHONE_PATTERN.exec(compact) ??
    LOCAL_PHONE_PATTERN.exec(compact) ??
    INTL_PHONE_PATTERN.exec(compact);
  return match ? `+967${match[1]}` : undefined;
}
