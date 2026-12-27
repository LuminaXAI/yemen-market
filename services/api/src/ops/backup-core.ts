import { execFile } from 'node:child_process';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { isDemoBackupKey } from './env-validation';
import { sanitizeText } from './log-sanitize';

/**
 * الدفعة 26: نواة نسخ احتياطي محلي مشفر.
 *
 * الحزمة: pg_dump (custom) + أرشيف تخزين خاص + بيان محتويات
 * ببصمات SHA-256 لكل ملف ولقطة عدّادات/مجاميع مال ومخزون
 * وطلبات، تُضغط ثم تُشفَّر AES-256-GCM بمفتاح من البيئة فقط.
 * المفتاح المحلي الحالي تجريبي موسوم صراحة ولا يُكتب في كود أو
 * تقرير أو Drive. النسخ محلية على الخادم نفسه — ليست بديلاً عن
 * نسخ مشفر خارج الخادم، ولا رفع خارجي مدّعى.
 *
 * صيغة الملف المشفر: MAGIC(8) || IV(12) || ciphertext || TAG(16)
 */

export const BACKUP_MAGIC = Buffer.from('YMBK0001', 'utf8');

export interface StorageDirSpec {
  name: string;
  envName: string;
  defaultRelative: string;
}

export const STORAGE_DIRS: readonly StorageDirSpec[] = [
  { name: 'product-images', envName: 'PRODUCT_IMAGE_STORAGE_DIR', defaultRelative: '.local/product-images' },
  { name: 'payment-receipts', envName: 'PAYMENT_RECEIPT_STORAGE_DIR', defaultRelative: '.local/payment-receipts' },
  { name: 'evidence', envName: 'EVIDENCE_STORAGE_DIR', defaultRelative: '.local/evidence' },
  { name: 'support', envName: 'SUPPORT_STORAGE_DIR', defaultRelative: '.local/support' },
  { name: 'account-exports', envName: 'ACCOUNT_EXPORT_STORAGE_DIR', defaultRelative: 'services/api/.local/account-exports' },
] as const;

/** جذر المشروع من موقع هذا الملف (src/ops أو dist/ops). */
export function projectRoot(): string {
  return path.resolve(__dirname, '..', '..', '..', '..');
}

export function storageDirPath(spec: StorageDirSpec): string {
  const fromEnv = process.env[spec.envName];
  return fromEnv
    ? path.resolve(fromEnv)
    : path.join(projectRoot(), spec.defaultRelative);
}

export function backupRoot(): string {
  return process.env.BACKUP_DIR
    ? path.resolve(process.env.BACKUP_DIR)
    : path.join(projectRoot(), '.local', 'backups-encrypted');
}

export interface BackupKeyInfo {
  key: Buffer;
  keyId: string;
  isDemoKey: boolean;
}

export function loadBackupKey(): BackupKeyInfo {
  const raw = process.env.BACKUP_ENCRYPTION_KEY;
  if (!raw || raw.trim().length < 16) {
    throw Object.assign(
      new Error('BACKUP_ENCRYPTION_KEY is required (environment only)'),
      { code: 'BACKUP_KEY_MISSING' },
    );
  }
  const value = raw.trim();
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex');
  } else if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    key = Buffer.from(value, 'base64');
    if (key.length !== 32) key = createHash('sha256').update(value).digest();
  } else {
    key = createHash('sha256').update(value).digest();
  }
  return {
    key,
    keyId: createHash('sha256')
      .update(`ym-backup-key:${value}`)
      .digest('hex')
      .slice(0, 12),
    isDemoKey:
      isDemoBackupKey(value) || process.env.BACKUP_KEY_IS_DEMO === 'true',
  };
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), async (source) => {
    for await (const chunk of source) hash.update(chunk as Buffer);
  });
  return hash.digest('hex');
}

export async function encryptFile(
  plain: string,
  encrypted: string,
  key: Buffer,
): Promise<void> {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const out = createWriteStream(encrypted, { mode: 0o600 });
  out.write(BACKUP_MAGIC);
  out.write(iv);
  await pipeline(createReadStream(plain), cipher, out, { end: false });
  out.end(cipher.getAuthTag());
  await new Promise<void>((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
  });
}

export async function decryptFile(
  encrypted: string,
  plain: string,
  key: Buffer,
): Promise<void> {
  const stat = await fs.stat(encrypted);
  const headerLen = BACKUP_MAGIC.length + 12;
  if (stat.size <= headerLen + 16) {
    throw Object.assign(new Error('Backup file is truncated'), {
      code: 'BACKUP_FILE_TRUNCATED',
    });
  }
  const handle = await fs.open(encrypted, 'r');
  try {
    const header = Buffer.alloc(headerLen);
    await handle.read(header, 0, headerLen, 0);
    if (!header.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
      throw Object.assign(new Error('Backup file format is not recognized'), {
        code: 'BACKUP_FORMAT_INVALID',
      });
    }
    const iv = header.subarray(BACKUP_MAGIC.length);
    const tag = Buffer.alloc(16);
    await handle.read(tag, 0, 16, stat.size - 16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    try {
      await pipeline(
        createReadStream(encrypted, {
          start: headerLen,
          end: stat.size - 17,
        }),
        decipher,
        createWriteStream(plain, { mode: 0o600 }),
      );
    } catch {
      // مفتاح خاطئ أو بصمة/محتوى تالف: فشل صريح بلا ملف جزئي صالح.
      await fs.unlink(plain).catch(() => undefined);
      throw Object.assign(
        new Error('Backup decryption failed: wrong key or corrupted file'),
        { code: 'BACKUP_DECRYPT_FAILED' },
      );
    }
  } finally {
    await handle.close();
  }
}

export function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { env, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            Object.assign(
              new Error(
                sanitizeText(
                  `${path.basename(command)} failed: ${stderr || error.message}`,
                ),
              ),
              { code: 'BACKUP_COMMAND_FAILED' },
            ),
          );
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

export function pgBinary(name: string): string {
  const dir = process.env.PGBIN ?? '/usr/lib/postgresql/16/bin';
  return path.join(dir, name);
}

/** رابط قاعدة نظيف لـpg_dump/pg_restore (بلا معامل schema الخاص بـPrisma). */
export function cleanDatabaseUrl(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

export function databaseNameOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

export function withDatabaseName(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

export interface StorageFileEntry {
  area: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
}

export async function listStorageFiles(
  root: string,
  area: string,
): Promise<StorageFileEntry[]> {
  const entries: StorageFileEntry[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    let items;
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return; // مجلد غائب = منطقة فارغة موثقة في البيان
    }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, item.name);
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        await walk(full, rel);
      } else if (item.isFile()) {
        const stat = await fs.stat(full);
        entries.push({
          area,
          relativePath: rel,
          sizeBytes: stat.size,
          sha256: await sha256File(full),
        });
      }
      // روابط رمزية لا تُنسخ ولا تُتبع.
    }
  }
  await walk(root, '');
  return entries;
}

export interface BackupSidecar {
  format: 'yemen-market-backup-v1';
  backupId: string;
  createdAt: string;
  kind: string;
  databaseName: string;
  sha256: string;
  sizeBytes: number;
  keyId: string;
  isDemoKey: boolean;
  verified: boolean;
  noteAr: string;
}

export const BACKUP_ID_RE = /^ym-backup-\d{8}T\d{6}Z-[0-9a-f]{8}$/;

export async function listBackupSidecars(
  root: string,
): Promise<BackupSidecar[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(root);
  } catch {
    return [];
  }
  const sidecars: BackupSidecar[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(
        await fs.readFile(path.join(root, name), 'utf8'),
      ) as BackupSidecar;
      if (
        parsed.format === 'yemen-market-backup-v1' &&
        BACKUP_ID_RE.test(parsed.backupId)
      ) {
        sidecars.push(parsed);
      }
    } catch {
      // بيان جانبي تالف يُتجاهل في القائمة ولا يُحذف تلقائياً.
    }
  }
  return sidecars.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * احتفاظ آمن: يُبقي أحدث N نسخ صالحة موثقة، ولا يحذف آخر نسخة
 * صالحة أبداً، ولا يمس ملفات لا تطابق نمط النسخ المعروف.
 */
export async function applyRetention(
  root: string,
  keepCount: number,
): Promise<number> {
  const keep = Math.max(1, Math.floor(keepCount) || 1);
  const sidecars = await listBackupSidecars(root);
  const valid: BackupSidecar[] = [];
  for (const sidecar of sidecars) {
    const file = path.join(root, `${sidecar.backupId}.ymbk.enc`);
    try {
      const stat = await fs.stat(file);
      if (stat.size === sidecar.sizeBytes && sidecar.verified) {
        valid.push(sidecar);
      }
    } catch {
      // ملف مفقود: لا يُحتسب صالحاً ولا يُحذف بيانه هنا.
    }
  }
  let deleted = 0;
  for (const sidecar of valid.slice(keep)) {
    // valid[0] أحدث صالحة ولا تُحذف لأن keep >= 1 دائماً.
    await fs
      .unlink(path.join(root, `${sidecar.backupId}.ymbk.enc`))
      .catch(() => undefined);
    await fs
      .unlink(path.join(root, `${sidecar.backupId}.json`))
      .catch(() => undefined);
    deleted++;
  }
  return deleted;
}
