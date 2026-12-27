import { HttpStatus } from '@nestjs/common';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { bilingualError } from '../common/errors';

/**
 * فحص ومعالجة صور المنتجات (الدفعة 10):
 * - النوع من توقيع الملف (magic bytes) لا الامتداد ولا Content-Type.
 * - JPEG/PNG/WebP فقط؛ SVG وGIF والتنفيذي والمتحرك مرفوضة.
 * - تحقق بنيوي (نهاية الملف، CRC لـPNG، حجم RIFF لـWebP، لا ذيل ملحق)
 *   ومسح سلاسل سكربت، ثم فك ترميز كامل بـsharp (libvips).
 * - إعادة ترميز تجرّد EXIF وكل البيانات الوصفية، مع تدوير حسب EXIF
 *   قبل التجريد، ونسخ محسنة thumb/medium/large بصيغة WebP.
 * حد صادق: لا محرك مضاد فيروسات حقيقي في هذه البيئة؛ الفحص أعلاه
 * بنيوي/محتوى وفك ترميز فعلي، ولا يُدّعى فحص AV لم يحدث.
 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 6000;
export const MAX_IMAGE_PIXELS = 25_000_000;
export const MAX_IMAGES_PER_PRODUCT = 10;
export const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageMime = (typeof ALLOWED_IMAGE_MIME)[number];

export interface ProcessedImage {
  mimeType: ImageMime;
  extension: 'jpg' | 'png' | 'webp';
  width: number;
  height: number;
  original: Buffer;
  thumb: Buffer;
  medium: Buffer;
  large: Buffer;
  sha256: string;
}

function reject(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}

export function detectImageMime(buf: Buffer): ImageMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** بنية صارمة: لا ذيل ملحق (polyglot) ولا قطع ناقصة/فاسدة CRC. */
function assertStructure(buf: Buffer, mime: ImageMime): void {
  const bad = () =>
    reject(
      'INVALID_IMAGE_CONTENT',
      'محتوى الصورة غير سليم أو تالف',
      'Image content is malformed or corrupted',
    );
  if (mime === 'image/jpeg') {
    if (buf.length < 4 || buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) {
      throw bad();
    }
  } else if (mime === 'image/png') {
    let offset = 8;
    let sawIhdr = false;
    let sawIdat = false;
    let sawIend = false;
    while (offset + 12 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      const end = offset + 12 + length;
      if (end > buf.length) throw bad();
      const expectedCrc = buf.readUInt32BE(offset + 8 + length);
      if (crc32(buf.subarray(offset + 4, offset + 8 + length)) !== expectedCrc) throw bad();
      if (!sawIhdr && type !== 'IHDR') throw bad();
      if (type === 'IHDR') sawIhdr = true;
      if (type === 'IDAT') sawIdat = true;
      if (type === 'IEND') {
        sawIend = true;
        if (end !== buf.length) throw bad();
      }
      offset = end;
    }
    if (!sawIhdr || !sawIdat || !sawIend || offset !== buf.length) throw bad();
  } else {
    if (buf.readUInt32LE(4) + 8 !== buf.length) throw bad();
    let offset = 12;
    while (offset + 8 <= buf.length) {
      const size = buf.readUInt32LE(offset + 4);
      offset += 8 + size + (size % 2);
      if (offset > buf.length) throw bad();
    }
    if (offset !== buf.length) throw bad();
  }
  const text = buf.toString('latin1').toLowerCase();
  for (const needle of ['<svg', '<script', '<?php', '<html', '<!doctype html']) {
    if (text.includes(needle)) throw bad();
  }
}

export async function processProductImage(
  buf: Buffer,
  declaredMimeType: string,
): Promise<ProcessedImage> {
  if (buf.length === 0) {
    throw reject('EMPTY_IMAGE', 'ملف الصورة فارغ', 'Image file is empty');
  }
  if (buf.length > MAX_IMAGE_BYTES) {
    throw reject(
      'IMAGE_TOO_LARGE',
      `حجم الصورة يتجاوز الحد الأقصى ${MAX_IMAGE_BYTES / (1024 * 1024)} ميغابايت`,
      `Image exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`,
      HttpStatus.PAYLOAD_TOO_LARGE,
    );
  }
  const mime = detectImageMime(buf);
  if (!mime) {
    throw reject(
      'UNSUPPORTED_IMAGE_TYPE',
      'نوع الملف غير مدعوم؛ الصور المسموحة JPEG وPNG وWebP فقط',
      'Unsupported file type; only JPEG, PNG and WebP images are allowed',
    );
  }
  if (declaredMimeType !== mime) {
    throw reject(
      'IMAGE_MIME_MISMATCH',
      'نوع الصورة المعلن لا يطابق محتواها الحقيقي',
      'Declared image type does not match its real content',
    );
  }
  assertStructure(buf, mime);

  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(buf, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: 'error',
    }).metadata();
  } catch {
    throw reject(
      'INVALID_IMAGE_CONTENT',
      'محتوى الصورة غير سليم أو تالف',
      'Image content is malformed or corrupted',
    );
  }
  const formatMime: Record<string, ImageMime> = {
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
  };
  if (!metadata.format || formatMime[metadata.format] !== mime) {
    throw reject(
      'INVALID_IMAGE_CONTENT',
      'محتوى الصورة غير سليم أو تالف',
      'Image content is malformed or corrupted',
    );
  }
  if ((metadata.pages ?? 1) > 1) {
    throw reject(
      'ANIMATED_IMAGE_NOT_ALLOWED',
      'الصور المتحركة غير مسموحة لصور المنتجات',
      'Animated images are not allowed for product images',
    );
  }
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw reject(
      'IMAGE_DIMENSIONS_TOO_LARGE',
      `أبعاد الصورة تتجاوز الحد الأقصى ${MAX_IMAGE_DIMENSION}×${MAX_IMAGE_DIMENSION}`,
      `Image dimensions exceed the ${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION} limit`,
    );
  }

  try {
    // فك ترميز كامل للبكسلات قبل القبول (لا رأس ملف فقط).
    await sharp(buf, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error' })
      .rotate()
      .raw()
      .toBuffer();
    const base = () =>
      sharp(buf, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error' }).rotate();
    // إعادة ترميز بلا withMetadata = تجريد EXIF وكل البيانات الوصفية.
    const original =
      mime === 'image/jpeg'
        ? await base().jpeg({ quality: 85, mozjpeg: true }).toBuffer()
        : mime === 'image/png'
          ? await base().png({ compressionLevel: 9 }).toBuffer()
          : await base().webp({ quality: 85 }).toBuffer();
    const variant = (w: number) =>
      base()
        .resize({ width: w, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
    const [thumb, medium, large] = await Promise.all([
      variant(320),
      variant(800),
      variant(1600),
    ]);
    const outMeta = await sharp(original).metadata();
    return {
      mimeType: mime,
      extension: mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp',
      width: outMeta.width ?? width,
      height: outMeta.height ?? height,
      original,
      thumb,
      medium,
      large,
      sha256: createHash('sha256').update(original).digest('hex'),
    };
  } catch (error) {
    if (error instanceof Error && 'getStatus' in error) throw error;
    throw reject(
      'INVALID_IMAGE_CONTENT',
      'محتوى الصورة غير سليم أو تالف',
      'Image content is malformed or corrupted',
    );
  }
}
