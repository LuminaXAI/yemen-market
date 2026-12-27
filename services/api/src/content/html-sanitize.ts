/**
 * الدفعة 29: تنقية HTML خادمية بقائمة بيضاء بلا مكتبة خارجية.
 * النص الخام لا يُحفظ: يُحفظ الناتج المنقّى فقط، فلا سكربت ولا
 * معالج حدث ولا رابط javascript:/data: يصل أي واجهة. الروابط
 * المسموحة: https/http/mailto/tel وداخلية تبدأ بـ/ واحد أو #.
 */

const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li',
  'h2', 'h3', 'h4', 'blockquote', 'a', 'span',
]);
/** وسوم يُحذف محتواها كاملاً لا الوسم فقط. */
const DROP_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'textarea',
  'title', 'noscript', 'svg', 'math', 'template', 'select', 'button',
]);

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replace(/&#(\d+);/g, (_, dec) =>
      String.fromCodePoint(Math.min(parseInt(dec, 10), 0x10ffff)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

/** رابط آمن أو null: يرفض المخططات الخطرة والبروتوكول النسبي. */
export function safeLinkUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = decodeEntities(raw).trim();
  if (!url || url.length > 500) return null;
  // أحرف تحكم أو مسافات داخل الرابط قد تخفي مخططاً خطراً.
  if (/[\u0000-\u0020\u007f]/.test(url)) return null;
  if (url.startsWith('//') || url.startsWith('\\\\')) return null;
  if (/^(javascript|data|vbscript|file|blob|about):/i.test(url)) return null;
  if (/^https?:\/\/[^\s<>"']+$/i.test(url)) return url;
  if (/^(mailto|tel):[^\s<>"']+$/i.test(url)) return url;
  if (/^\/[^\s<>"']*$/.test(url)) return url;
  if (/^#[A-Za-z0-9_-]*$/.test(url)) return url;
  return null;
}

function parseAttributes(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = /([a-zA-Z][a-zA-Z0-9-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** تنقية HTML إلى قائمة بيضاء؛ كل ما عداها يُجرَّد أو يُحذف. */
export function sanitizeHtml(input: string): string {
  const withoutComments = input.replace(/<!--[\s\S]*?-->/g, '');
  let out = '';
  let dropDepth = 0;
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)|</g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(withoutComments)) !== null) {
    if (m[5] !== undefined) {
      if (dropDepth === 0) out += escapeHtml(decodeEntities(m[5]));
      continue;
    }
    if (m[2] === undefined) {
      if (dropDepth === 0) out += '&lt;';
      continue;
    }
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const selfClosing = m[4] === '/';
    if (DROP_CONTENT_TAGS.has(tag)) {
      if (!closing && !selfClosing) dropDepth += 1;
      else if (closing && dropDepth > 0) dropDepth -= 1;
      continue;
    }
    if (dropDepth > 0) continue;
    if (!ALLOWED_TAGS.has(tag)) continue; // يُجرَّد الوسم ويبقى النص
    if (tag === 'br') {
      if (!closing) out += '<br>';
      continue;
    }
    if (closing) {
      out += `</${tag}>`;
      continue;
    }
    if (tag === 'a') {
      const attrs = parseAttributes(m[3] ?? '');
      const href = safeLinkUrl(attrs.get('href') ?? '');
      const title = attrs.get('title');
      if (!href) {
        out += '<a>';
      } else {
        const external = /^https?:\/\//i.test(href);
        out += `<a href="${escapeHtml(href)}"` +
          (title ? ` title="${escapeHtml(decodeEntities(title).slice(0, 200))}"` : '') +
          (external ? ' rel="noopener noreferrer" target="_blank"' : '') +
          '>';
      }
      continue;
    }
    out += `<${tag}>`;
  }
  return out.trim();
}

/** نص عادي من HTML منقّى للبحث والوصف. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|li|h2|h3|h4|blockquote)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** حقل نصي عادي: تُجرَّد الوسوم كاملة وتُطوى المسافات. */
export function plainText(input: string, maxLength: number): string {
  return htmlToText(sanitizeHtml(input)).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/** تطبيع عربي للبحث: تشكيل وهمزات وتاء مربوطة وألف مقصورة. */
export function normalizeArabicSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064b-\u0652\u0670\u0640]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
