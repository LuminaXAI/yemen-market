import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/**
 * تخزين صور خاص خلف Adapter (الدفعة 10): التنفيذ الحالي محلي خاص
 * (مجلد خارج الكود، صلاحيات 0700/0600، لا عرض عام مباشر — العرض
 * بروابط موقّعة قصيرة فقط). الواجهة put/get/delete/list/sign جاهزة
 * لاستبدالها بـS3/MinIO خاص عند توفر حساب ومفاتيح رسمية؛ لا ادعاء
 * S3 إنتاجي قبل ذلك.
 */
export interface StorageAdapter {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
  listDetailed(prefix: string): Promise<Array<{ key: string; modifiedAtMs: number }>>;
}

/** مفاتيح مولّدة خادمياً فقط؛ أي مفتاح من العميل/مسار متلاعب يُرفض. */
export const STORAGE_KEY_RE =
  /^(products|receipts|quarantine|evidence|support)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(_thumb|_medium|_large)?\.(jpg|png|webp|bin)$/;

export function assertStorageKey(key: string): void {
  if (!STORAGE_KEY_RE.test(key)) {
    throw new Error(`Invalid storage key: ${key}`);
  }
}

@Injectable()
export class LocalStorageAdapter implements StorageAdapter {
  readonly root: string;

  constructor(
    envName = 'PRODUCT_IMAGE_STORAGE_DIR',
    defaultDir = 'product-images',
  ) {
    this.root = process.env[envName]
      ? path.resolve(process.env[envName] as string)
      : path.resolve(__dirname, '../../../..', '.local', defaultDir);
  }

  private resolveKey(key: string): string {
    assertStorageKey(key);
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) {
      throw new Error(`Storage key escapes root: ${key}`);
    }
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolveKey(key);
    await fs.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
    // كتابة ذرية: ملف مؤقت في المجلد نفسه ثم rename، فلا ملف نصف مكتوب.
    const tmp = `${full}.tmp-${randomUUID()}`;
    await fs.writeFile(tmp, data, { mode: 0o600 });
    const handle = await fs.open(tmp, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, full);
  }

  async get(key: string): Promise<Buffer> {
    return fs.readFile(this.resolveKey(key));
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(this.resolveKey(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.resolveKey(key));
      return true;
    } catch {
      return false;
    }
  }

  async listDetailed(prefix: string): Promise<Array<{ key: string; modifiedAtMs: number }>> {
    const keys = await this.list(prefix);
    const out: Array<{ key: string; modifiedAtMs: number }> = [];
    for (const key of keys) {
      try {
        const stat = await fs.stat(this.resolveKey(key));
        out.push({ key, modifiedAtMs: stat.mtimeMs });
      } catch { /* اختفى أثناء الفحص */ }
    }
    return out;
  }

  async list(prefix: string): Promise<string[]> {
    const dir = path.resolve(this.root, prefix);
    if (!dir.startsWith(path.resolve(this.root))) return [];
    try {
      const names = await fs.readdir(dir);
      return names
        .map((n) => `${prefix}/${n}`)
        .filter((k) => STORAGE_KEY_RE.test(k))
        .sort();
    } catch {
      return [];
    }
  }
}

export const STORAGE_ADAPTER = Symbol('STORAGE_ADAPTER');
