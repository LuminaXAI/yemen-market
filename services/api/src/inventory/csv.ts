/**
 * الدفعة 21: CSV آمن للاستيراد والتصدير.
 * - تحليل RFC 4180 (اقتباس وفواصل وأسطر داخل الحقل) بحدود صريحة.
 * - تصدير يحمي من حقن الصيغ: حقل يبدأ بـ = + - @ أو Tab/CR يُسبق
 *   بعلامة اقتباس مفردة فلا ينفّذه Excel/Sheets كصيغة.
 */

export const MAX_CSV_BYTES = 512 * 1024;
export const MAX_CSV_ROWS = 500;
export const MAX_CSV_FIELD = 2000;

export interface ParsedCsv {
  headers: string[];
  rows: Array<{ line: number; cells: Record<string, string> }>;
}

/** يحلّل CSV؛ يرمي Error برسالة عربية عند بنية مكسورة أو تجاوز حد. */
export function parseCsv(text: string): ParsedCsv {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('ملف CSV فارغ');
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_CSV_BYTES) {
    throw new Error(`حجم CSV يتجاوز الحد ${MAX_CSV_BYTES} بايت`);
  }
  const src = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  let line = 1;
  const recordLines: number[] = [];
  let recordStartLine = 1;
  const pushField = () => {
    if (field.length > MAX_CSV_FIELD) {
      throw new Error(`حقل أطول من الحد ${MAX_CSV_FIELD} حرفاً عند السطر ${recordStartLine}`);
    }
    record.push(field);
    field = '';
  };
  const pushRecord = () => {
    pushField();
    // سطر فارغ كلياً يُتجاهل.
    if (!(record.length === 1 && record[0].trim() === '')) {
      records.push(record);
      recordLines.push(recordStartLine);
      if (records.length > MAX_CSV_ROWS + 1) {
        throw new Error(`عدد صفوف CSV يتجاوز الحد ${MAX_CSV_ROWS}`);
      }
    }
    record = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      pushField();
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      pushRecord();
      line++;
      recordStartLine = line;
    } else if (ch === '\n') {
      pushRecord();
      line++;
      recordStartLine = line;
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('علامة اقتباس غير مغلقة في CSV');
  if (field !== '' || record.length > 0) pushRecord();
  if (records.length === 0) throw new Error('ملف CSV فارغ');
  const headers = records[0].map((h) => h.trim().toLowerCase());
  if (headers.some((h) => h === '') || new Set(headers).size !== headers.length) {
    throw new Error('ترويسة CSV غير صالحة أو مكررة');
  }
  const rows = records.slice(1).map((cells, idx) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = (cells[i] ?? '').trim();
    });
    if (cells.length > headers.length) {
      obj.__extra_cells = String(cells.length - headers.length);
    }
    return { line: recordLines[idx + 1] ?? idx + 2, cells: obj };
  });
  return { headers, rows };
}

/** خلية تصدير آمنة: اقتباس عند الحاجة وحماية حقن الصيغ. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  // حماية حقن الصيغ: أول حرف غير مسافة من = + - @ أو Tab/CR في البداية.
  if (/^[\t\r]/.test(s) || /^\s*[=+\-@|%]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    s = `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function toCsv(headers: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(','));
  }
  // BOM ليتعرف Excel على العربية UTF-8.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
