import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { toCsv } from '../inventory/csv';

/**
 * الدفعة 28: تقارير بائع وسائق متقدمة قابلة للتدقيق.
 *
 * كل رقم من سجلات PostgreSQL القائمة (طلبات/عناصر/مستحقات/تسويات/
 * دفتر مالي/تحصيل/حالات شحنة واستلام) — لا رقم تقديري ولا مؤشر بلا
 * مصدر: لا موقع ولا مسافة ولا سرعة سائق. الفترة بتوقيت عدن
 * (Asia/Aden = UTC+3 ثابتاً) وكل قسم يُصفّى بتاريخ حدثه (طلب: إنشاء،
 * مستحق: تسليم، تسوية/تحصيل/مراجعة/منازعة/إرجاع/حركة مخزون: إنشاء،
 * شحنة/استلام: إنشاء) عدا لقطة المخزون الحالية الموسومة صراحة.
 * التجريبي/المختلط مفصول عن الحقيقي في كل قسم: حقيقي = بائع وسائق
 * وعميل غير تجريبيين جميعاً، وغيره تجريبي/مختلط لا يُحتسب حقيقياً.
 * العزل خادمي: البائع لمتجره من جلسته فقط والسائق لمهامه فقط، وأي
 * sellerId/driverId في استعلامهما مرفوض، والإدارة وحدها ترى الكل أو
 * بفلتر. التصدير بلا اسم/هاتف/عنوان عميل، بحد صفوف وحماية حقن صيغ.
 */

const bad = (code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) =>
  bilingualError(status, code, ar, en);

export const MAX_EXPORT_ROWS = 1000;
const MAX_PERIOD_DAYS = 366;
const DAY_MS = 86_400_000;

export type ReportScope = 'all' | 'real' | 'demo';

export type ReportGranularity = 'daily' | 'weekly' | 'monthly';

export interface ReportFilters {
  from?: Date;
  to?: Date;
  fromDate: string | null;
  toDate: string | null;
  scope: ReportScope;
  granularity: ReportGranularity;
  page: number;
  pageSize: number;
  productId?: string;
  categoryId?: string;
  governorate?: string;
  district?: string;
}

function adenDayStart(date: string): Date {
  return new Date(`${date}T00:00:00.000+03:00`);
}

/** يوم عدن بصيغة YYYY-MM-DD لأي لحظة. */
export function adenDayOf(at: Date): string {
  return new Date(at.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}

export function parseReportFilters(
  query: Record<string, string | undefined>,
  extraAllowed: string[] = [],
): ReportFilters {
  const allowed = ['from', 'to', 'scope', 'granularity', 'page', 'pageSize', ...extraAllowed];
  for (const key of Object.keys(query)) {
    if (!allowed.includes(key)) {
      throw bad('INVALID_FILTER', `فلتر غير معروف: ${key}`, `Unknown filter: ${key}`);
    }
  }
  const dateOk = (v?: string) => {
    if (v === undefined) return true;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = adenDayStart(v);
    return !Number.isNaN(d.getTime()) && adenDayOf(d) === v;
  };
  if (!dateOk(query.from) || !dateOk(query.to)) {
    throw bad('INVALID_DATE', 'التاريخ بصيغة YYYY-MM-DD صالحة', 'Date must be a valid YYYY-MM-DD');
  }
  const from = query.from ? adenDayStart(query.from) : undefined;
  const to = query.to ? new Date(adenDayStart(query.to).getTime() + DAY_MS) : undefined;
  if (from && to && from >= to) {
    throw bad('INVALID_PERIOD', 'بداية الفترة بعد نهايتها', 'Period start is after its end');
  }
  if (from && to && (to.getTime() - from.getTime()) / DAY_MS > MAX_PERIOD_DAYS) {
    throw bad('PERIOD_TOO_LONG', `الفترة تتجاوز ${MAX_PERIOD_DAYS} يوماً`, `Period exceeds ${MAX_PERIOD_DAYS} days`);
  }
  const scope = (query.scope ?? 'all') as ReportScope;
  if (!['all', 'real', 'demo'].includes(scope)) {
    throw bad('INVALID_SCOPE', 'نطاق البيانات: all أو real أو demo', 'Scope must be all, real or demo');
  }
  const granularity = (query.granularity ?? 'daily') as ReportGranularity;
  if (!['daily', 'weekly', 'monthly'].includes(granularity)) {
    throw bad('INVALID_GRANULARITY', 'التجميع: daily أو weekly أو monthly', 'Granularity must be daily, weekly or monthly');
  }
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 50 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1 || page > 10000) {
    throw bad('INVALID_PAGE', 'رقم الصفحة غير صالح', 'Invalid page');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw bad('INVALID_PAGE_SIZE', 'حجم الصفحة بين 1 و100', 'Page size must be 1..100');
  }
  return {
    from, to, fromDate: query.from ?? null, toDate: query.to ?? null, scope,
    granularity, page, pageSize,
    productId: query.productId || undefined,
    categoryId: query.categoryId || undefined,
    governorate: query.governorate || undefined,
    district: query.district || undefined,
  };
}

/** مفتاح فترة عدن: يوم، أو أسبوع يبدأ السبت، أو شهر. */
export function adenBucketOf(at: Date, granularity: ReportGranularity): string {
  const day = adenDayOf(at);
  if (granularity === 'monthly') return day.slice(0, 7);
  if (granularity === 'daily') return day;
  const d = new Date(`${day}T00:00:00.000Z`);
  // getUTCDay: السبت=6؛ نرجع لأقرب سبت سابق أو اليوم نفسه.
  const back = (d.getUTCDay() + 1) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

function bucketSeries<T>(
  rows: T[], at: (r: T) => Date, amount: (r: T) => number,
  granularity: ReportGranularity,
) {
  const map = new Map<string, { period: string; count: number; amountYer: number }>();
  for (const r of rows) {
    const period = adenBucketOf(at(r), granularity);
    const row = map.get(period) ?? { period, count: 0, amountYer: 0 };
    row.count++;
    row.amountYer += amount(r);
    map.set(period, row);
  }
  return [...map.values()].sort((a, b) => a.period.localeCompare(b.period));
}

/** فترة سابقة مساوية الطول مباشرة قبل الحالية، أو null بلا حدود كاملة. */
function previousPeriod(f: ReportFilters): { from: Date; to: Date } | null {
  if (!f.from || !f.to) return null;
  const len = f.to.getTime() - f.from.getTime();
  return { from: new Date(f.from.getTime() - len), to: f.from };
}

function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

function paginate<T>(rows: T[], f: ReportFilters) {
  const totalRows = rows.length;
  const start = (f.page - 1) * f.pageSize;
  return {
    rows: rows.slice(start, start + f.pageSize),
    pagination: {
      page: f.page, pageSize: f.pageSize, totalRows,
      totalPages: Math.max(1, Math.ceil(totalRows / f.pageSize)),
    },
  };
}

function periodWhere(f: ReportFilters, field = 'createdAt') {
  if (!f.from && !f.to) return {};
  return {
    [field]: {
      ...(f.from ? { gte: f.from } : {}),
      ...(f.to ? { lt: f.to } : {}),
    },
  };
}

const sum = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((a, r) => a + pick(r), 0);

function byStatus<T extends { status: string }>(rows: T[], amount?: (r: T) => number) {
  const out: Record<string, { count: number; amountYer: number }> = {};
  for (const r of rows) {
    out[r.status] ??= { count: 0, amountYer: 0 };
    out[r.status].count++;
    if (amount) out[r.status].amountYer += amount(r);
  }
  return out;
}

/** سلسلة يومية بتوقيت عدن لقيم مبيعات/تحصيل — بديل نصي للرسم في الواجهة. */
function dailySeries<T>(rows: T[], at: (r: T) => Date, amount: (r: T) => number) {
  const map = new Map<string, { date: string; count: number; amountYer: number }>();
  for (const r of rows) {
    const date = adenDayOf(at(r));
    const row = map.get(date) ?? { date, count: 0, amountYer: 0 };
    row.count++;
    row.amountYer += amount(r);
    map.set(date, row);
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

interface ReconLine {
  key: string;
  labelAr: string;
  reportYer: number;
  ledgerYer: number;
  differenceYer: number;
  match: boolean;
}

function reconLine(key: string, labelAr: string, reportYer: number, ledgerYer: number): ReconLine {
  return {
    key, labelAr, reportYer, ledgerYer,
    differenceYer: reportYer - ledgerYer,
    match: reportYer === ledgerYer,
  };
}

/** مجموع دفتر لنوع قيد مع عكسياته (metadata.originalEntryType). */
function ledgerSum(
  entries: Array<{ entryType: string; amountYer: number; metadata: unknown }>,
  type: string,
): number {
  return sum(
    entries.filter((e) => {
      if (e.entryType === type) return true;
      if (e.entryType !== 'reversal') return false;
      const meta = (e.metadata ?? {}) as Record<string, unknown>;
      return meta.originalEntryType === type;
    }),
    (e) => e.amountYer,
  );
}

export interface ExportResult {
  format: 'csv' | 'json' | 'pdf';
  section: string;
  filename: string;
  contentType: string;
  body: string;
  rowCount: number;
  truncated: boolean;
}

/**
 * PDF ملخص آمن بلا مكتبة: أرقام ومعرفات وحالات فقط (ASCII) حتى لا
 * يُدّعى تشكيل عربي بلا خط مضمّن؛ العربية الكاملة في الواجهة وCSV/JSON.
 * لا بيانات عميل حساسة، والنص يُهرب من أقواس PDF.
 */
export function buildReportPdf(
  title: string, rows: Array<Record<string, unknown>>, truncated: boolean,
): string {
  const ascii = (v: unknown) => String(v ?? '')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    .slice(0, 110);
  const lines = [
    `Yemen Market report: ${ascii(title)}`,
    'Demo/real scope is in is_demo column; amounts in YER.',
    truncated ? `Truncated at ${MAX_EXPORT_ROWS} rows.` : `Rows: ${rows.length}`,
    '',
    ...rows.slice(0, 400).map((r) =>
      Object.entries(r).map(([k, v]) => `${k}=${ascii(v)}`).join(' | ').slice(0, 110)),
  ];
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += 45) pages.push(lines.slice(i, i + 45));
  if (!pages.length) pages.push([]);
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((pageLines, i) => {
    const contentId = 5 + i * 2;
    const stream = [
      'BT /F1 8 Tf 36 806 Td 11 TL',
      ...pageLines.map((l) => `(${ascii(l)}) Tj T*`),
      'ET',
    ].join('\n');
    objects[pageIds[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  const maxId = Math.max(...Object.keys(objects).map(Number));
  for (let id = 1; id <= maxId; id++) {
    offsets[id] = pdf.length;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefAt = pdf.length;
  pdf += `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id++) {
    pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return pdf;
}

const AUDIT_FILTER_KEYS = [
  'from', 'to', 'scope', 'granularity', 'page', 'pageSize', 'section',
  'format', 'sellerId', 'driverId', 'productId', 'categoryId',
  'governorate', 'district',
] as const;

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * تدقيق وصول/تصدير تقرير حساس: فاعل ودور وفلاتر معروفة منقّاة
   * ووقت وعدد صفوف، بلا بيانات عميل أو رموز. فشل التدقيق يوقف
   * التصدير/العرض صراحة فلا وصول حساس بلا أثر.
   */
  async audit(
    actor: AuthPrincipal,
    action: 'report_view' | 'report_export',
    reportKind: string,
    query: Record<string, string | undefined>,
    rowCount?: number,
  ): Promise<void> {
    const filters: Record<string, string> = {};
    for (const key of AUDIT_FILTER_KEYS) {
      if (query[key] !== undefined) filters[key] = String(query[key]).slice(0, 100);
    }
    await this.prisma.reportAuditLog.create({
      data: {
        id: randomUUID(),
        actorUserId: actor.userId,
        actorRole: actor.role,
        adminRole: actor.adminRole ?? null,
        action,
        reportKind,
        filters,
        rowCount: rowCount ?? null,
      },
    });
  }

  async listAudit(query: Record<string, string | undefined>) {
    const allowed = ['page', 'pageSize', 'action', 'reportKind'];
    for (const key of Object.keys(query)) {
      if (!allowed.includes(key)) {
        throw bad('INVALID_FILTER', `فلتر غير معروف: ${key}`, `Unknown filter: ${key}`);
      }
    }
    const f = parseReportFilters({ page: query.page, pageSize: query.pageSize });
    const where = {
      ...(query.action ? { action: query.action } : {}),
      ...(query.reportKind ? { reportKind: query.reportKind } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.reportAuditLog.count({ where }),
      this.prisma.reportAuditLog.findMany({
        where, orderBy: { seq: 'desc' },
        skip: (f.page - 1) * f.pageSize, take: f.pageSize,
      }),
    ]);
    return {
      rows: rows.map((r) => ({
        id: r.id, actorUserId: r.actorUserId, actorRole: r.actorRole,
        adminRole: r.adminRole, action: r.action, reportKind: r.reportKind,
        filters: r.filters, rowCount: r.rowCount,
        createdAt: r.createdAt.toISOString(),
      })),
      pagination: {
        page: f.page, pageSize: f.pageSize, totalRows: total,
        totalPages: Math.max(1, Math.ceil(total / f.pageSize)),
      },
    };
  }

  // ---------------- بائع ----------------

  private async sellerOr404(sellerId: string | undefined) {
    if (!sellerId) {
      throw bad('SELLER_NOT_LINKED', 'حساب البائع غير مرتبط بمتجر', 'Seller account is not linked to a store', HttpStatus.FORBIDDEN);
    }
    const seller = await this.prisma.seller.findUnique({ where: { id: sellerId } });
    if (!seller) {
      throw bad('SELLER_NOT_FOUND', 'المتجر غير موجود', 'Store not found', HttpStatus.NOT_FOUND);
    }
    return seller;
  }

  /**
   * تقرير بائع واحد (ذاته أو إدارة بفلتر). sellerId يأتي من الجلسة أو
   * من فلتر إدارة متحقق منه — لا من استعلام البائع نفسه أبداً.
   */
  async sellerReport(sellerId: string | undefined, query: Record<string, string | undefined>) {
    const f = parseReportFilters(query, ['productId', 'categoryId', 'governorate', 'district']);
    const seller = await this.sellerOr404(sellerId);
    await this.validateSellerFilters(seller.id, f);
    return this.buildSellerReport(seller, f);
  }

  private async validateSellerFilters(sellerId: string, f: ReportFilters) {
    if (f.productId) {
      const product = await this.prisma.product.findUnique({
        where: { id: f.productId }, select: { sellerId: true },
      });
      if (!product || product.sellerId !== sellerId) {
        throw bad('INVALID_PRODUCT_FILTER', 'منتج الفلتر ليس من متجرك', 'Filter product is not from your store');
      }
    }
    if (f.categoryId) {
      const category = await this.prisma.category.findUnique({ where: { id: f.categoryId } });
      if (!category) throw bad('INVALID_CATEGORY_FILTER', 'تصنيف غير موجود', 'Category not found');
    }
    await this.validateRegionFilters(f);
  }

  private async validateRegionFilters(f: ReportFilters) {
    if (f.governorate) {
      const gov = await this.prisma.governorate.findUnique({ where: { code: f.governorate } });
      if (!gov) throw bad('INVALID_GOVERNORATE', 'محافظة غير موجودة', 'Governorate not found');
    }
    if (f.district) {
      const district = await this.prisma.district.findFirst({
        where: {
          code: f.district,
          ...(f.governorate ? { governorateCode: f.governorate } : {}),
        },
      });
      if (!district) {
        throw bad('INVALID_DISTRICT', 'مديرية غير موجودة في المحافظة المختارة', 'District not found in selected governorate');
      }
    }
  }

  private async buildSellerReport(
    seller: { id: string; nameAr: string; nameEn: string; isDemo: boolean; status: string },
    f: ReportFilters,
  ) {
    const sellerId = seller.id;
    const [items, payables, settlements, reviews, disputes, returns, products, movements, ledger, allocations, refunds, followerCount] =
      await Promise.all([
        this.prisma.orderItem.findMany({
          where: {
            sellerId,
            ...(f.productId ? { productId: f.productId } : {}),
            ...(f.categoryId ? { product: { categoryId: f.categoryId } } : {}),
            order: {
              ...periodWhere(f),
              ...(f.governorate ? { governorateCode: f.governorate } : {}),
              ...(f.district ? { districtCode: f.district } : {}),
            },
          },
          include: {
            order: {
              select: {
                id: true, orderNumber: true, status: true, paymentMethod: true,
                governorateCode: true, districtCode: true,
                createdAt: true, customer: { select: { isDemo: true } },
              },
            },
            product: { select: { categoryId: true } },
          },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.sellerPayable.findMany({
          where: { sellerId, ...periodWhere(f, 'deliveredAt') },
          include: { order: { select: { governorateCode: true, districtCode: true, customer: { select: { isDemo: true } } } } },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.sellerSettlement.findMany({
          where: { sellerId, ...periodWhere(f) },
          include: { items: { select: { amountYer: true, status: true, payable: { select: { orderId: true } } } } },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.productReview.findMany({
          where: { sellerId, ...periodWhere(f) },
          include: {
            customer: { select: { isDemo: true } },
            product: { select: { categoryId: true } },
            order: { select: { governorateCode: true, districtCode: true } },
          },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.dispute.findMany({
          where: { sellerId, ...periodWhere(f) },
          include: {
            customer: { select: { isDemo: true } },
            order: { select: { governorateCode: true, districtCode: true } },
          },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.returnRequest.findMany({
          where: { sellerId, ...periodWhere(f) },
          include: {
            customer: { select: { isDemo: true } },
            items: { select: { productId: true, quantity: true, lineAmountYer: true } },
            order: { select: { governorateCode: true, districtCode: true } },
          },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.product.findMany({
          where: { sellerId, deletedAt: null },
          include: { variants: { where: { deletedAt: null } } },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.stockMovement.findMany({
          where: { sellerId, ...periodWhere(f) },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.financialLedgerEntry.findMany({
          where: { sellerId, ...periodWhere(f) },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.orderCouponAllocation.findMany({
          where: { sellerId, order: periodWhere(f) },
          include: {
            order: {
              select: {
                governorateCode: true, districtCode: true, status: true,
                customer: { select: { isDemo: true } },
              },
            },
          },
          orderBy: { seq: 'asc' },
        }),
        this.prisma.refund.findMany({
          where: { sellerId, ...periodWhere(f) },
          include: {
            customer: { select: { isDemo: true } },
            order: { select: { governorateCode: true, districtCode: true } },
          },
          orderBy: { seq: 'asc' },
        }),
        // الدفعة 60: عدد متابعين مجمل فقط بلا قائمة أو بيانات تواصل.
        this.prisma.customerStoreFollow.count({ where: { sellerId } }),
      ]);

    const isReal = (customerDemo: boolean) => !seller.isDemo && !customerDemo;
    const inScope = (real: boolean) =>
      f.scope === 'all' || (f.scope === 'real') === real;

    // مبيعات: عناصر طلبات هذا البائع فقط، مجمّعة بالطلب.
    const orderMap = new Map<string, {
      orderId: string; orderNumber: string; status: string; paymentMethod: string;
      createdAt: Date; real: boolean; itemsCount: number; quantity: number; grossYer: number;
    }>();
    for (const item of items) {
      const row = orderMap.get(item.orderId) ?? {
        orderId: item.orderId, orderNumber: item.order.orderNumber,
        status: item.order.status, paymentMethod: item.order.paymentMethod,
        createdAt: item.order.createdAt, real: isReal(item.order.customer.isDemo),
        itemsCount: 0, quantity: 0, grossYer: 0,
      };
      row.itemsCount++;
      row.quantity += item.quantity;
      row.grossYer += item.lineTotalYer;
      orderMap.set(item.orderId, row);
    }
    const allOrders = [...orderMap.values()];
    const orders = allOrders.filter((o) => inScope(o.real));
    const deliveredOrders = orders.filter((o) => o.status === 'delivered');
    // الملغى ليس مبيعة: الإجمالي لعناصر غير الملغاة فقط، والملغى منفصل.
    const salesTotals = (rows: typeof allOrders) => {
      const live = rows.filter((o) => o.status !== 'cancelled');
      const cancelled = rows.filter((o) => o.status === 'cancelled');
      return {
        orders: live.length,
        allOrders: rows.length,
        quantity: sum(live, (o) => o.quantity),
        grossYer: sum(live, (o) => o.grossYer),
        deliveredOrders: rows.filter((o) => o.status === 'delivered').length,
        deliveredGrossYer: sum(rows.filter((o) => o.status === 'delivered'), (o) => o.grossYer),
        cancelledOrders: cancelled.length,
        cancelledGrossYer: sum(cancelled, (o) => o.grossYer),
      };
    };

    // منتجات: مبيعات الفترة لكل منتج + لقطة مخزون حالية.
    const productSales = new Map<string, { quantity: number; grossYer: number; orders: Set<string> }>();
    for (const item of items) {
      if (item.order.status === 'cancelled') continue;
      if (!inScope(isReal(item.order.customer.isDemo))) continue;
      const row = productSales.get(item.productId) ?? { quantity: 0, grossYer: 0, orders: new Set() };
      row.quantity += item.quantity;
      row.grossYer += item.lineTotalYer;
      row.orders.add(item.orderId);
      productSales.set(item.productId, row);
    }
    const productRows = products
      .filter((p) => inScope(!seller.isDemo && !p.isDemo))
      .filter((p) => !f.productId || p.id === f.productId)
      .filter((p) => !f.categoryId || p.categoryId === f.categoryId)
      .map((p) => {
        const sold = productSales.get(p.id);
        const stock = sum(p.variants.filter((v) => v.isActive), (v) => v.stock);
        const lowVariants = p.variants.filter(
          (v) => v.isActive && v.stock > 0 && v.stock <= (v.lowStockThreshold ?? p.lowStockThreshold),
        ).length;
        const outVariants = p.variants.filter((v) => v.isActive && v.stock <= 0).length;
        return {
          productId: p.id, sku: p.sku, nameAr: p.nameAr, status: p.status,
          isDemo: seller.isDemo || p.isDemo,
          priceYer: p.priceYer,
          soldQuantity: sold?.quantity ?? 0,
          soldGrossYer: sold?.grossYer ?? 0,
          soldOrders: sold?.orders.size ?? 0,
          stock, variants: p.variants.length, lowStockVariants: lowVariants,
          outOfStockVariants: outVariants,
        };
      })
      .sort((a, b) => b.soldGrossYer - a.soldGrossYer || a.nameAr.localeCompare(b.nameAr));

    const hasItemFilter = !!(f.productId || f.categoryId);
    const matchingOrderIds = new Set(items.map((i) => i.orderId));
    const regionOk = (o: { governorateCode: string; districtCode: string }) =>
      (!f.governorate || o.governorateCode === f.governorate)
      && (!f.district || o.districtCode === f.district);
    const orderFilterOk = (
      orderId: string,
      o: { governorateCode: string; districtCode: string },
    ) => regionOk(o) && (!hasItemFilter || matchingOrderIds.has(orderId));
    const scopedPayables = payables.filter(
      (p) => inScope(isReal(p.order.customer.isDemo)) && orderFilterOk(p.orderId, p.order),
    );
    const scopedReviews = reviews.filter(
      (r) => inScope(isReal(r.customer.isDemo)) && orderFilterOk(r.orderId, r.order)
        && (!f.productId || r.productId === f.productId)
        && (!f.categoryId || r.product.categoryId === f.categoryId),
    );
    const scopedDisputes = disputes.filter(
      (d) => inScope(isReal(d.customer.isDemo)) && orderFilterOk(d.orderId, d.order),
    );
    const scopedReturns = returns.filter(
      (r) => inScope(isReal(r.customer.isDemo)) && orderFilterOk(r.orderId, r.order),
    );
    const scopedRefunds = refunds.filter(
      (r) => inScope(isReal(r.customer.isDemo)) && orderFilterOk(r.orderId, r.order),
    );
    const scopedAllocations = allocations.filter(
      (a) => inScope(isReal(a.order.customer.isDemo)) && a.order.status !== 'cancelled'
        && orderFilterOk(a.orderId, a.order),
    );
    // تسويات/حركات/دفتر بلا عميل مباشر: تصنيفها بائعاً فقط، موسوم.
    // عند فلتر منتج/منطقة تُصفّى بنود التسوية والدفتر بطلبات مطابقة
    // حتى لا تختلط مجاميع خارج الفلتر.
    const sellerScopeOk = inScope(!seller.isDemo);
    const hasOrderFilter = hasItemFilter || !!f.governorate || !!f.district;
    const scopedSettlements = !sellerScopeOk ? [] : settlements
      .map((st) => ({
        ...st,
        items: hasOrderFilter
          ? st.items.filter((i) => matchingOrderIds.has(i.payable.orderId))
          : st.items,
      }))
      .filter((st) => !hasOrderFilter || st.items.length > 0);
    const scopedMovements = sellerScopeOk
      ? movements.filter((m) => !f.productId || m.productId === f.productId)
      : [];
    const scopedLedger = sellerScopeOk
      ? ledger.filter((e) => !hasOrderFilter || (e.orderId && matchingOrderIds.has(e.orderId)))
      : [];

    const publishedReviews = scopedReviews.filter((r) => r.status === 'published');
    const payablesTotals = {
      count: scopedPayables.length,
      grossYer: sum(scopedPayables, (p) => p.grossYer),
      commissionYer: sum(scopedPayables, (p) => p.commissionYer),
      netYer: sum(scopedPayables, (p) => p.netYer),
      paidYer: sum(scopedPayables, (p) => p.paidYer),
      heldYer: sum(scopedPayables, (p) => p.heldYer),
      frozenYer: sum(scopedPayables, (p) => p.frozenYer),
      refundedYer: sum(scopedPayables, (p) => p.refundedYer),
      byStatus: byStatus(scopedPayables, (p) => p.netYer),
      byPaymentMethod: byStatus(
        scopedPayables.map((p) => ({ status: p.paymentMethod, netYer: p.netYer })),
        (p) => p.netYer,
      ),
    };
    const settlementPaidYer = sum(
      scopedSettlements.filter((s) => s.status.toUpperCase() === 'PAID'),
      (s) => sum(s.items.filter((i) => i.status === 'included'), (i) => i.amountYer),
    );

    // مطابقة: مستحقات الفترة (بتاريخ التسليم) مقابل قيود دفتر الفترة
    // (بتاريخ القيد) — فروق صريحة، والفرق قد يكون توقيتاً بين تسليم
    // وقيد أو صرفاً لاحقاً، فيُعرض ولا يُخفى ولا يُسوّى تلقائياً.
    const reconciliation = [
      reconLine('seller_gross', 'إجمالي مبيعات المستحقات مقابل دفتر seller_gross_sale',
        payablesTotals.grossYer, ledgerSum(scopedLedger, 'seller_gross_sale')),
      reconLine('platform_commission', 'عمولة المستحقات مقابل دفتر platform_commission',
        payablesTotals.commissionYer, ledgerSum(scopedLedger, 'platform_commission')),
      reconLine('seller_net', 'صافي المستحقات مقابل دفتر seller_net_payable',
        payablesTotals.netYer, ledgerSum(scopedLedger, 'seller_net_payable')),
      reconLine('seller_payout', 'مصروف تسويات مدفوعة مقابل دفتر seller_payout_paid',
        settlementPaidYer, -ledgerSum(scopedLedger, 'seller_payout_paid')),
    ];

    // --- مواصفة تفصيلية: خصومات واستردادات وديون وترتيب وسلاسل ---
    const sellerDiscountYer = sum(
      scopedAllocations.filter((a) => a.bearer === 'seller'), (a) => a.discountShareYer);
    const platformDiscountYer = sum(
      scopedAllocations.filter((a) => a.bearer === 'platform'), (a) => a.discountShareYer);
    const sellerDeliveryDiscountYer = sum(
      scopedAllocations.filter((a) => a.bearer === 'seller'), (a) => a.deliveryDiscountShareYer);
    const platformDeliveryDiscountYer = sum(
      scopedAllocations.filter((a) => a.bearer === 'platform'), (a) => a.deliveryDiscountShareYer);
    const executedRefunds = scopedRefunds.filter((r) => r.status.toUpperCase() === 'EXECUTED');
    const refundsExecutedYer = sum(executedRefunds, (r) => r.amountYer);
    const refundsItemsYer = sum(executedRefunds, (r) => r.itemsAmountYer ?? r.amountYer);
    const netSalesYer = salesTotals(orders).deliveredGrossYer - sellerDiscountYer - refundsItemsYer;
    const payableRemaining = (pay: (typeof scopedPayables)[number]) => Math.max(0,
      pay.netYer - pay.refundedYer - pay.deliveryFeeChargeYer
      - pay.couponDeliveryChargeYer - pay.paidYer);
    const payableBuckets = {
      pendingYer: sum(scopedPayables.filter((x) => x.status === 'PENDING'), payableRemaining),
      availableYer: sum(
        scopedPayables.filter((x) => ['AVAILABLE', 'HELD', 'FROZEN'].includes(x.status)),
        payableRemaining),
      heldYer: payablesTotals.heldYer,
      frozenYer: payablesTotals.frozenYer,
      paidYer: payablesTotals.paidYer,
      definitionAr: 'المعلق مستحق لم يُحصَّل بعد، والمتاح متبقٍ بعد الاسترداد والرسوم والمدفوع للمستحقات المتاحة/المحتجز/المجمدة، والمحتجز والمجمد أجزاء منه لا تُجمع فوقه',
    };
    const debitDueYer = ledgerSum(scopedLedger, 'seller_debit_due');
    const debitRepaidYer = -ledgerSum(scopedLedger, 'seller_debit_repaid');
    const returnedQtyByProduct = new Map<string, number>();
    for (const ret of scopedReturns) {
      if (['REJECTED', 'CANCELLED'].includes(ret.status.toUpperCase())) continue;
      for (const ri of ret.items) {
        returnedQtyByProduct.set(ri.productId, (returnedQtyByProduct.get(ri.productId) ?? 0) + ri.quantity);
      }
    }
    const productRowsWithReturns = productRows.map((row) => {
      const returnedQuantity = returnedQtyByProduct.get(row.productId) ?? 0;
      return {
        ...row, returnedQuantity,
        returnRatePercent: row.soldQuantity > 0
          ? Math.round((returnedQuantity / row.soldQuantity) * 1000) / 10 : null,
      };
    });
    const soldRows = productRowsWithReturns.filter((r) => r.soldQuantity > 0);
    const totalSoldQty = sum(productRowsWithReturns, (r) => r.soldQuantity);
    const totalReturnedQty = sum(productRowsWithReturns, (r) => r.returnedQuantity);
    const series = bucketSeries(
      orders.filter((o) => o.status !== 'cancelled'),
      (o) => o.createdAt, (o) => o.grossYer, f.granularity);
    const prev = previousPeriod(f);
    let previous: Record<string, unknown> | null = null;
    if (prev) {
      const prevItems = await this.prisma.orderItem.findMany({
        where: {
          sellerId,
          ...(f.productId ? { productId: f.productId } : {}),
          ...(f.categoryId ? { product: { categoryId: f.categoryId } } : {}),
          order: {
            createdAt: { gte: prev.from, lt: prev.to },
            ...(f.governorate ? { governorateCode: f.governorate } : {}),
            ...(f.district ? { districtCode: f.district } : {}),
          },
        },
        include: { order: { select: { status: true, customer: { select: { isDemo: true } } } } },
      });
      const prevLive = prevItems.filter(
        (i) => i.order.status !== 'cancelled' && inScope(isReal(i.order.customer.isDemo)));
      const prevOrders = new Set(prevLive.map((i) => i.orderId)).size;
      const prevGross = sum(prevLive, (i) => i.lineTotalYer);
      const cur = salesTotals(orders);
      previous = {
        from: adenDayOf(prev.from),
        to: adenDayOf(new Date(prev.to.getTime() - DAY_MS)),
        orders: prevOrders, grossYer: prevGross,
        ordersChangePercent: pctChange(cur.orders, prevOrders),
        grossChangePercent: pctChange(cur.grossYer, prevGross),
        definitionAr: 'فترة سابقة مساوية الطول مباشرة قبل الحالية بتوقيت عدن؛ نسبة التغير فارغة عند صفر السابق',
      };
    }
    const salesRowsAll = orders
      .slice()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((o) => ({
        orderNumber: o.orderNumber, date: adenDayOf(o.createdAt), status: o.status,
        paymentMethod: o.paymentMethod, itemsCount: o.itemsCount,
        quantity: o.quantity, grossYer: o.grossYer, isDemo: !o.real,
      }));
    const salesPage = paginate(salesRowsAll, f);


    return {
      seller: { id: seller.id, nameAr: seller.nameAr, nameEn: seller.nameEn, isDemo: seller.isDemo, status: seller.status },
      followerCount,
      period: { from: f.fromDate, to: f.toDate, timezone: 'Asia/Aden', scope: f.scope, granularity: f.granularity, productId: f.productId ?? null, categoryId: f.categoryId ?? null, governorate: f.governorate ?? null, district: f.district ?? null },
      currency: 'YER' as const,
      sales: {
        totals: salesTotals(orders),
        real: salesTotals(allOrders.filter((o) => o.real)),
        demoOrMixed: salesTotals(allOrders.filter((o) => !o.real)),
        byStatus: byStatus(orders, (o) => o.grossYer),
        byPaymentMethod: byStatus(
          orders.map((o) => ({ status: o.paymentMethod, grossYer: o.grossYer })),
          (o) => o.grossYer,
        ),
        daily: dailySeries(
          orders.filter((o) => o.status !== 'cancelled'),
          (o) => o.createdAt, (o) => o.grossYer),
        series,
        granularity: f.granularity,
        previousPeriod: previous,
        completedOrders: salesTotals(orders).deliveredOrders,
        cancelledOrders: salesTotals(orders).cancelledOrders,
        returnedOrders: new Set(
          scopedReturns.filter((r) => r.status.toUpperCase() === 'COMPLETED')
            .map((r) => r.orderId)).size,
        netSalesYer,
        definitions: {
          grossAr: 'إجمالي عناصر متجرك في طلبات غير ملغاة قبل خصومات وعمولة',
          deliveredGrossAr: 'إجمالي عناصر الطلبات المسلّمة فقط',
          netSalesAr: 'إجمالي مسلّم ناقص خصم كوبون تحمّله البائع وناقص قيمة عناصر استردادات منفذة',
          cancelledAr: 'الملغى ليس مبيعة ولا يدخل الإجمالي أو الصافي',
        },
        rows: salesPage.rows,
        pagination: salesPage.pagination,
      },
      products: {
        count: productRowsWithReturns.length,
        published: productRowsWithReturns.filter((p) => p.status === 'published').length,
        rows: productRowsWithReturns.slice(0, 100),
        mostSold: soldRows.slice().sort((a, b) => b.soldQuantity - a.soldQuantity).slice(0, 5),
        leastSold: soldRows.slice().sort((a, b) => a.soldQuantity - b.soldQuantity).slice(0, 5),
        noSales: productRowsWithReturns.filter((r) => r.soldQuantity === 0).slice(0, 20),
        returnRate: {
          returnedQuantity: totalReturnedQty,
          soldQuantity: totalSoldQty,
          percent: totalSoldQty > 0
            ? Math.round((totalReturnedQty / totalSoldQty) * 1000) / 10 : null,
          definitionAr: 'معدل الإرجاع = كمية بنود إرجاع غير مرفوضة/ملغاة في الفترة ÷ كمية مباعة غير ملغاة في الفترة نفسها؛ لكل منتج بالمقام نفسه لمنتجه',
        },
      },
      discounts: {
        sellerCouponYer: sellerDiscountYer,
        platformCouponYer: platformDiscountYer,
        sellerDeliveryDiscountYer,
        platformDeliveryDiscountYer,
        definitionAr: 'من تخصيصات كوبون الطلب لكل بائع حسب المتحمّل، لطلبات غير ملغاة؛ خصم المنصة لا يُخصم من صافي البائع',
      },
      finance: {
        payableBuckets,
        commissionYer: payablesTotals.commissionYer,
        deliveryFeeChargeYer: sum(scopedPayables, (x) => x.deliveryFeeChargeYer),
        couponDeliveryChargeYer: sum(scopedPayables, (x) => x.couponDeliveryChargeYer),
        refunds: {
          count: scopedRefunds.length,
          executedCount: executedRefunds.length,
          executedYer: refundsExecutedYer,
          executedItemsYer: refundsItemsYer,
          pendingYer: sum(
            scopedRefunds.filter((r) => !['EXECUTED', 'REJECTED'].includes(r.status.toUpperCase())),
            (r) => r.amountYer),
          byStatus: byStatus(scopedRefunds, (r) => r.amountYer),
          byPaymentMethod: byStatus(
            scopedRefunds.map((r) => ({ status: r.paymentMethod, amountYer: r.amountYer })),
            (r) => r.amountYer),
          rows: scopedRefunds.slice(0, 100).map((r) => ({
            id: r.id, date: adenDayOf(r.createdAt), orderId: r.orderId,
            status: r.status, paymentMethod: r.paymentMethod, amountYer: r.amountYer,
            executionReference: r.executionReference, isDemo: !isReal(r.customer.isDemo),
          })),
        },
        debts: {
          debitDueYer, debitRepaidYer,
          outstandingYer: debitDueYer - debitRepaidYer,
          definitionAr: 'دين بائع بعد صرف ثم استرداد، من قيود seller_debit_due/seller_debit_repaid في الدفتر',
        },
        statement: {
          payables: scopedPayables.slice(0, 100).map((x) => ({
            id: x.id, orderId: x.orderId, deliveredDate: adenDayOf(x.deliveredAt),
            status: x.status, paymentMethod: x.paymentMethod, grossYer: x.grossYer,
            commissionYer: x.commissionYer, netYer: x.netYer, paidYer: x.paidYer,
            remainingYer: payableRemaining(x),
          })),
          settlements: scopedSettlements.slice(0, 100).map((x) => ({
            id: x.id, date: adenDayOf(x.createdAt), status: x.status,
            netYer: x.netYer, payoutReference: x.payoutReference,
            paidDate: x.paidAt ? adenDayOf(x.paidAt) : null,
          })),
        },
      },
      inventory: {
        snapshotNoteAr: 'لقطة مخزون حالية وقت التقرير، لا مخزون نهاية الفترة',
        totalStock: sum(productRows, (p) => p.stock),
        lowStockVariants: sum(productRows, (p) => p.lowStockVariants),
        outOfStockVariants: sum(productRows, (p) => p.outOfStockVariants),
        movements: {
          count: scopedMovements.length,
          byType: byStatus(
            scopedMovements.map((m) => ({ status: m.type, delta: m.quantityDelta })),
            (m) => m.delta,
          ),
          netDelta: sum(scopedMovements, (m) => m.quantityDelta),
        },
      },
      reviews: {
        count: scopedReviews.length,
        published: publishedReviews.length,
        averageRating: publishedReviews.length
          ? Math.round((sum(publishedReviews, (r) => r.rating) / publishedReviews.length) * 100) / 100
          : null,
        byRating: byStatus(publishedReviews.map((r) => ({ status: String(r.rating) }))),
        byStatus: byStatus(scopedReviews),
      },
      disputes: {
        count: scopedDisputes.length,
        open: scopedDisputes.filter((d) => !['RESOLVED', 'REJECTED', 'CLOSED'].includes(d.status.toUpperCase())).length,
        frozenYer: sum(scopedDisputes, (d) => d.frozenYer),
        byStatus: byStatus(scopedDisputes, (d) => d.frozenYer),
      },
      returns: {
        count: scopedReturns.length,
        byStatus: byStatus(scopedReturns),
        frozenYer: sum(scopedReturns, (r) => r.frozenYer),
      },
      payables: payablesTotals,
      settlements: {
        count: scopedSettlements.length,
        byStatus: byStatus(scopedSettlements, (s) => s.netYer),
        netYer: sum(scopedSettlements, (s) => s.netYer),
        paidYer: settlementPaidYer,
        rows: scopedSettlements.slice(0, 100).map((s) => ({
          id: s.id, date: adenDayOf(s.createdAt), status: s.status,
          grossYer: s.grossYer, commissionYer: s.commissionYer, netYer: s.netYer,
          paidAt: s.paidAt ? adenDayOf(s.paidAt) : null,
          isDemo: seller.isDemo,
        })),
      },
      reconciliation: {
        lines: reconciliation,
        allMatch: reconciliation.every((l) => l.match),
        noteAr: 'المستحقات بتاريخ التسليم والدفتر بتاريخ القيد؛ أي فرق معروض كما هو وقد يكون توقيت قيد/صرف، ولا يُسوّى تلقائياً',
      },
      // صفوف تصدير كاملة (محدودة عند التصدير) بلا بيانات عميل حساسة.
      _export: {
        sales: orders.map((o) => ({
          order_number: o.orderNumber, date_aden: adenDayOf(o.createdAt), status: o.status,
          payment_method: o.paymentMethod, items: o.itemsCount, quantity: o.quantity,
          gross_yer: o.grossYer, is_demo: !o.real,
        })),
        products: productRowsWithReturns.map((p) => ({
          product_id: p.productId, sku: p.sku, name_ar: p.nameAr, status: p.status,
          price_yer: p.priceYer, sold_quantity: p.soldQuantity, sold_gross_yer: p.soldGrossYer,
          sold_orders: p.soldOrders, stock_now: p.stock,
          returned_quantity: p.returnedQuantity, return_rate_percent: p.returnRatePercent,
          is_demo: p.isDemo,
        })),
        inventory: scopedMovements.map((m) => ({
          date_aden: adenDayOf(m.createdAt), product_id: m.productId, variant_id: m.variantId,
          type: m.type, quantity_delta: m.quantityDelta, stock_after: m.stockAfter,
          reference_type: m.referenceType, is_demo: seller.isDemo,
        })),
        reviews: scopedReviews.map((r) => ({
          date_aden: adenDayOf(r.createdAt), product_id: r.productId, rating: r.rating,
          status: r.status, is_demo: !isReal(r.customer.isDemo),
        })),
        disputes: scopedDisputes.map((d) => ({
          date_aden: adenDayOf(d.createdAt), category: d.category, status: d.status,
          claimed_yer: d.claimedAmountYer, frozen_yer: d.frozenYer,
          is_demo: !isReal(d.customer.isDemo),
        })),
        payables: scopedPayables.map((p) => ({
          delivered_date_aden: adenDayOf(p.deliveredAt), order_id: p.orderId,
          payment_method: p.paymentMethod, status: p.status, gross_yer: p.grossYer,
          commission_yer: p.commissionYer, net_yer: p.netYer, paid_yer: p.paidYer,
          held_yer: p.heldYer, frozen_yer: p.frozenYer, refunded_yer: p.refundedYer,
          is_demo: !isReal(p.order.customer.isDemo),
        })),
        settlements: scopedSettlements.map((s) => ({
          date_aden: adenDayOf(s.createdAt), settlement_id: s.id, status: s.status,
          gross_yer: s.grossYer, commission_yer: s.commissionYer, net_yer: s.netYer,
          payout_reference: s.payoutReference, is_demo: seller.isDemo,
        })),
        refunds: scopedRefunds.map((r) => ({
          date_aden: adenDayOf(r.createdAt), refund_id: r.id, order_id: r.orderId,
          status: r.status, payment_method: r.paymentMethod, amount_yer: r.amountYer,
          execution_reference: r.executionReference,
          is_demo: !isReal(r.customer.isDemo),
        })),
      },
    };
  }

  // ---------------- سائق ----------------

  private async driverOr404(driverUserId: string) {
    const driver = await this.prisma.user.findUnique({
      where: { id: driverUserId },
      select: { id: true, nameAr: true, role: true, isDemo: true },
    });
    if (!driver || driver.role !== 'driver') {
      throw bad('DRIVER_NOT_FOUND', 'السائق غير موجود', 'Driver not found', HttpStatus.NOT_FOUND);
    }
    return driver;
  }

  async driverReport(driverUserId: string, query: Record<string, string | undefined>) {
    const f = parseReportFilters(query, ['governorate', 'district']);
    const driver = await this.driverOr404(driverUserId);
    await this.validateRegionFilters(f);
    return this.buildDriverReport(driver, f);
  }

  private async buildDriverReport(
    driver: { id: string; nameAr: string | null; isDemo: boolean },
    f: ReportFilters,
  ) {
    const driverUserId = driver.id;
    const [shipments, collections, settlements, pickups, ledger, returnFees, siblingShipments] = await Promise.all([
      this.prisma.shipment.findMany({
        where: { driverUserId, ...periodWhere(f) },
        include: {
          order: {
            select: {
              paymentMethod: true, governorateCode: true, districtCode: true,
              snapshotGovernorateNameAr: true, snapshotDistrictNameAr: true,
              customer: { select: { isDemo: true } },
              items: { select: { sellerId: true } },
            },
          },
        },
        orderBy: { seq: 'asc' },
      }),
      this.prisma.codCollection.findMany({
        where: { driverUserId, ...periodWhere(f) },
        include: {
          order: {
            select: {
              paymentMethod: true, governorateCode: true, districtCode: true,
              customer: { select: { isDemo: true } },
            },
          },
        },
        orderBy: { seq: 'asc' },
      }),
      this.prisma.codSettlement.findMany({
        where: { driverUserId, ...periodWhere(f) },
        orderBy: { seq: 'asc' },
      }),
      this.prisma.returnPickupTask.findMany({
        where: { driverUserId, ...periodWhere(f) },
        orderBy: { seq: 'asc' },
      }),
      this.prisma.financialLedgerEntry.findMany({
        where: { driverUserId, ...periodWhere(f) },
        orderBy: { seq: 'asc' },
      }),
      this.prisma.returnRequest.findMany({
        where: { pickupFeeDriverUserId: driverUserId, ...periodWhere(f) },
        select: {
          id: true, status: true, pickupFeeAmountYer: true,
          pickupFeeBearer: true, pickupFeeSettlementStatus: true,
          pickupFeeCollectedYer: true, pickupFeeRemainingYer: true,
          pickupFeeSettledAt: true, pickupFeeRemittedAt: true, createdAt: true,
          customer: { select: { isDemo: true } },
        },
        orderBy: { seq: 'asc' },
      }),
      // شحنات أخرى لطلبات الفترة لكشف إعادة التعيين من السجلات.
      this.prisma.shipment.findMany({
        where: { ...periodWhere(f) },
        select: { id: true, orderId: true, driverUserId: true, seq: true },
        orderBy: { seq: 'asc' },
      }),
    ]);
    const sellerIds = [...new Set(shipments.flatMap((s) => s.order.items.map((i) => i.sellerId).filter(Boolean) as string[]))];
    const sellersById = new Map(
      (await this.prisma.seller.findMany({
        where: { id: { in: sellerIds } },
        select: { id: true, isDemo: true },
      })).map((s) => [s.id, s.isDemo]),
    );
    const shipmentReal = (s: (typeof shipments)[number]) =>
      !driver.isDemo && !s.order.customer.isDemo
      && s.order.items.every((i) => i.sellerId && sellersById.get(i.sellerId) === false);
    const inScope = (real: boolean) => f.scope === 'all' || (f.scope === 'real') === real;
    const regionOk = (o: { governorateCode: string; districtCode: string }) =>
      (!f.governorate || o.governorateCode === f.governorate)
      && (!f.district || o.districtCode === f.district);
    const scopedShipments = shipments.filter(
      (s) => inScope(shipmentReal(s)) && regionOk(s.order));
    const scopedOrderIds = new Set(scopedShipments.map((s) => s.orderId));
    const hasRegionFilter = !!(f.governorate || f.district);
    // تحصيل بعميله ومنطقته من طلبته؛ تسوية/استلام/دفتر تصنيفها سائقاً
    // فقط موسوم، وتُصفّى بطلبات المنطقة عند فلتر منطقة.
    const driverScopeOk = inScope(!driver.isDemo);
    const scopedCollections = collections.filter(
      (c) => inScope(!driver.isDemo && !c.order.customer.isDemo) && regionOk(c.order));
    const scopedSettlements = driverScopeOk
      ? settlements.filter((x) => !hasRegionFilter || scopedOrderIds.has(x.orderId))
      : [];
    const scopedPickups = driverScopeOk ? pickups : [];
    const scopedLedger = driverScopeOk
      ? ledger.filter((e) => !hasRegionFilter || (e.orderId && scopedOrderIds.has(e.orderId)))
      : [];
    const scopedReturnFees = returnFees.filter(
      (r) => inScope(!driver.isDemo && !r.customer.isDemo));

    const collectedYer = sum(scopedCollections, (c) => c.amountYer);
    const settledYer = sum(scopedSettlements, (s) => s.amountYer);
    const dueYer = sum(scopedShipments, (s) => s.codDueYer);
    const shipmentCollectedYer = sum(scopedShipments, (s) => s.codCollectedYer);
    const shipmentSettledYer = sum(scopedShipments, (s) => s.codSettledYer);

    // أداء زمني من طوابع الحالات الفعلية فقط (assigned->delivered).
    const durations: number[] = [];
    for (const s of scopedShipments) {
      const ts = (s.statusTimestamps ?? {}) as Record<string, string>;
      if (ts.assigned && ts.delivered) {
        const ms = new Date(ts.delivered).getTime() - new Date(ts.assigned).getTime();
        if (Number.isFinite(ms) && ms >= 0) durations.push(ms / 60_000);
      }
    }
    durations.sort((a, b) => a - b);
    const median = durations.length
      ? durations.length % 2
        ? durations[(durations.length - 1) / 2]
        : (durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2
      : null;

    const reconciliation = [
      reconLine('cod_collected', 'تحصيل COD من سجل التحصيل مقابل دفتر cod_collection',
        collectedYer, ledgerSum(scopedLedger, 'cod_collection')),
      reconLine('cod_settled', 'تسوية نقد السائق مقابل دفتر cod_settlement',
        settledYer, -ledgerSum(scopedLedger, 'cod_settlement')),
      reconLine('shipment_collected', 'محصّل الشحنات المجمّع مقابل سجل تحصيل الفترة',
        shipmentCollectedYer, collectedYer),
      reconLine('shipment_settled', 'مسوّى الشحنات المجمّع مقابل سجل تسوية الفترة',
        shipmentSettledYer, settledYer),
    ];


    // --- مواصفة تفصيلية سائق ---
    const terminal = scopedShipments.filter(
      (x) => ['delivered', 'delivery_failed', 'returned', 'cancelled'].includes(x.status));
    const successRate = {
      delivered: scopedShipments.filter((x) => x.status === 'delivered').length,
      denominator: terminal.length,
      percent: terminal.length
        ? Math.round((scopedShipments.filter((x) => x.status === 'delivered').length / terminal.length) * 1000) / 10
        : null,
      definitionAr: 'نسبة النجاح = مسلّمة ÷ مهام منتهية الحالة (مسلّمة أو فشل توصيل حالي أو مرتجعة أو ملغاة) في الفترة؛ النشطة خارج المقام',
    };
    const byOrderSiblings = new Map<string, typeof siblingShipments>();
    for (const sib of siblingShipments) {
      const arr = byOrderSiblings.get(sib.orderId) ?? [];
      arr.push(sib);
      byOrderSiblings.set(sib.orderId, arr);
    }
    const reassignments = {
      rejectedByMe: scopedShipments.filter((x) => x.assignmentStatus === 'rejected').length,
      receivedAfterOther: scopedShipments.filter((x) => {
        const sibs = byOrderSiblings.get(x.orderId) ?? [];
        return sibs.some((sib) => sib.seq < x.seq && sib.driverUserId !== driverUserId);
      }).length,
      definitionAr: 'مرفوضة مني من حالة تعيين شحناتي، ومستلمة بعد سائق آخر من شحنات سابقة للطلب نفسه في الفترة',
    };
    const codShipments = scopedShipments.filter((x) => x.order.paymentMethod === 'cod');
    const manualShipments = scopedShipments.filter(
      (x) => x.order.paymentMethod === 'manual_transfer');
    const shortfallYer = sum(codShipments, (x) => Math.max(0, x.codDueYer - x.codCollectedYer));
    const overageYer = sum(codShipments, (x) => Math.max(0, x.codCollectedYer - x.codDueYer));
    const unsettledShipments = codShipments.filter((x) => x.codCollectedYer > x.codSettledYer);
    const agingBucket = (days: number) => sum(
      unsettledShipments.filter((x) => {
        const age = (Date.now() - x.createdAt.getTime()) / DAY_MS;
        return days === 7 ? age <= 7 : days === 30 ? age > 7 && age <= 30 : age > 30;
      }),
      (x) => x.codCollectedYer - x.codSettledYer);
    const pickupWindow = (() => {
      const collected = scopedPickups.filter((x) => x.collectedAt);
      const within = collected.filter(
        (x) => x.collectedAt! >= x.scheduledFrom && x.collectedAt! <= x.scheduledTo);
      const arrived = scopedPickups.filter((x) => x.arrivedAt);
      const arrivedWithin = arrived.filter(
        (x) => x.arrivedAt! >= x.scheduledFrom && x.arrivedAt! <= x.scheduledTo);
      return {
        collected: collected.length,
        collectedWithinWindow: within.length,
        collectedWithinPercent: collected.length
          ? Math.round((within.length / collected.length) * 1000) / 10 : null,
        arrived: arrived.length,
        arrivedWithinWindow: arrivedWithin.length,
        deliveryWindowNoteAr: 'لا نافذة توصيل مجدولة محفوظة على الشحنة في البيانات الحالية، فالتزام موعد التوصيل غير محسوب ولا مدّعى؛ نوافذ الاستلام أعلاه من مهام الإرجاع الفعلية',
      };
    })();
    const regionMap = new Map<string, {
      governorateCode: string; districtCode: string; governorateNameAr: string | null;
      districtNameAr: string | null; tasks: number; delivered: number; failed: number;
      durations: number[];
    }>();
    for (const sh of scopedShipments) {
      const key = `${sh.order.governorateCode}/${sh.order.districtCode}`;
      const row = regionMap.get(key) ?? {
        governorateCode: sh.order.governorateCode, districtCode: sh.order.districtCode,
        governorateNameAr: sh.order.snapshotGovernorateNameAr,
        districtNameAr: sh.order.snapshotDistrictNameAr,
        tasks: 0, delivered: 0, failed: 0, durations: [],
      };
      row.tasks++;
      if (sh.status === 'delivered') row.delivered++;
      if (sh.status === 'delivery_failed' || sh.status === 'returned') row.failed++;
      const ts = (sh.statusTimestamps ?? {}) as Record<string, string>;
      if (ts.assigned && ts.delivered) {
        const ms = new Date(ts.delivered).getTime() - new Date(ts.assigned).getTime();
        if (Number.isFinite(ms) && ms >= 0) row.durations.push(ms / 60_000);
      }
      regionMap.set(key, row);
    }
    const regions = [...regionMap.values()]
      .map((r) => ({
        governorateCode: r.governorateCode, districtCode: r.districtCode,
        governorateNameAr: r.governorateNameAr, districtNameAr: r.districtNameAr,
        tasks: r.tasks, delivered: r.delivered, failed: r.failed,
        failurePercent: r.tasks ? Math.round((r.failed / r.tasks) * 1000) / 10 : null,
        averageMinutes: r.durations.length
          ? Math.round((sum(r.durations, (d) => d) / r.durations.length) * 10) / 10 : null,
      }))
      .sort((a, b) => b.tasks - a.tasks);
    const series = bucketSeries(
      scopedCollections, (c) => c.createdAt, (c) => c.amountYer, f.granularity);
    const prev = previousPeriod(f);
    let previous: Record<string, unknown> | null = null;
    if (prev) {
      const prevCollections = await this.prisma.codCollection.findMany({
        where: {
          driverUserId,
          createdAt: { gte: prev.from, lt: prev.to },
          ...(f.governorate || f.district
            ? { order: {
              ...(f.governorate ? { governorateCode: f.governorate } : {}),
              ...(f.district ? { districtCode: f.district } : {}),
            } } : {}),
        },
        include: { order: { select: { customer: { select: { isDemo: true } } } } },
      });
      const prevScoped = prevCollections.filter(
        (c) => inScope(!driver.isDemo && !c.order.customer.isDemo));
      const prevCollected = sum(prevScoped, (c) => c.amountYer);
      previous = {
        from: adenDayOf(prev.from),
        to: adenDayOf(new Date(prev.to.getTime() - DAY_MS)),
        collections: prevScoped.length, collectedYer: prevCollected,
        collectedChangePercent: pctChange(collectedYer, prevCollected),
        definitionAr: 'فترة سابقة مساوية الطول مباشرة قبل الحالية بتوقيت عدن',
      };
    }
    const taskRowsAll = scopedShipments.slice().reverse().map((x) => ({
      orderNumber: x.orderNumber, date: adenDayOf(x.createdAt), status: x.status,
      assignmentStatus: x.assignmentStatus, paymentMethod: x.order.paymentMethod,
      governorateCode: x.order.governorateCode, districtCode: x.order.districtCode,
      codDueYer: x.codDueYer, codCollectedYer: x.codCollectedYer,
      codSettledYer: x.codSettledYer, codSettlementStatus: x.codSettlementStatus,
      isDemo: !shipmentReal(x),
    }));
    const taskPage = paginate(taskRowsAll, f);

    const taskTotals = (rows: typeof shipments) => ({
      tasks: rows.length,
      delivered: rows.filter((s) => s.status === 'delivered').length,
      failed: rows.filter((s) => s.status === 'delivery_failed').length,
      returned: rows.filter((s) => s.status === 'returned').length,
      cancelled: rows.filter((s) => s.status === 'cancelled').length,
      codDueYer: sum(rows, (s) => s.codDueYer),
    });

    return {
      driver: { id: driver.id, nameAr: driver.nameAr, isDemo: driver.isDemo },
      period: { from: f.fromDate, to: f.toDate, timezone: 'Asia/Aden', scope: f.scope, granularity: f.granularity, productId: f.productId ?? null, categoryId: f.categoryId ?? null, governorate: f.governorate ?? null, district: f.district ?? null },
      currency: 'YER' as const,
      tasks: {
        totals: taskTotals(scopedShipments),
        real: taskTotals(shipments.filter((s) => shipmentReal(s))),
        demoOrMixed: taskTotals(shipments.filter((s) => !shipmentReal(s))),
        byStatus: byStatus(scopedShipments, (s) => s.codDueYer),
        byAssignment: byStatus(
          scopedShipments.map((s) => ({ status: s.assignmentStatus })),
        ),
        daily: dailySeries(scopedShipments, (s) => s.createdAt, (s) => s.codDueYer),
        successRate,
        reassignments,
        series,
        granularity: f.granularity,
        previousPeriod: previous,
        rows: taskPage.rows,
        pagination: taskPage.pagination,
      },
      timing: {
        noteAr: 'من طوابع حالات الشحنة الفعلية (تعيين إلى تسليم) فقط؛ لا موقع ولا مسافة ولا سرعة',
        deliveredWithTimestamps: durations.length,
        averageMinutes: durations.length
          ? Math.round((sum(durations, (d) => d) / durations.length) * 10) / 10
          : null,
        medianMinutes: median === null ? null : Math.round(median * 10) / 10,
      },
      cod: {
        dueYer,
        collectedYer,
        outstandingYer: Math.max(0, dueYer - shipmentCollectedYer),
        settledYer,
        unsettledCollectedYer: collectedYer - settledYer,
        collections: scopedCollections.length,
        byOutcome: byStatus(
          scopedCollections.map((c) => ({ status: c.outcome, amountYer: c.amountYer })),
          (c) => c.amountYer,
        ),
        dailyCollected: dailySeries(scopedCollections, (c) => c.createdAt, (c) => c.amountYer),
      },
      codDetail: {
        shortfallYer,
        overageYer,
        definitionAr: 'العجز مجموع مستحق ناقص محصّل لكل شحنة COD، والزيادة مجموع محصّل فوق المستحق لكل شحنة ولا يلغيان بعضهما؛ قيد القاعدة يمنع الزيادة أصلاً فتظهر صفراً ما لم توجد سجلات قديمة',
        unsettledAging: {
          upTo7DaysYer: agingBucket(7),
          days8To30Yer: agingBucket(30),
          over30DaysYer: agingBucket(31),
          definitionAr: 'نقد محصّل غير مسوّى لكل شحنة بعمر إنشائها؛ تقادم تشغيلي لا موعد تعاقدي محفوظ',
        },
        manualTransfer: {
          tasks: manualShipments.length,
          delivered: manualShipments.filter((x) => x.status === 'delivered').length,
          codDueYer: sum(manualShipments, (x) => x.codDueYer),
          noteAr: 'مهام التحويل اليدوي مفصولة كلياً عن COD: لا نقد يستلمه السائق منها ولا يدخل تحصيله أو تسويته',
        },
        codTasks: codShipments.length,
      },
      returnFees: {
        count: scopedReturnFees.length,
        dueYer: sum(scopedReturnFees, (r) => r.pickupFeeAmountYer),
        collectedYer: sum(scopedReturnFees, (r) => r.pickupFeeCollectedYer),
        remainingYer: sum(scopedReturnFees, (r) => r.pickupFeeRemainingYer),
        remittedCount: scopedReturnFees.filter((r) => r.pickupFeeRemittedAt).length,
        bySettlementStatus: byStatus(
          scopedReturnFees.map((r) => ({
            status: r.pickupFeeSettlementStatus, amountYer: r.pickupFeeAmountYer,
          })),
          (r) => r.amountYer),
      },
      regions,
      pickupWindow,
      pickups: {
        count: scopedPickups.length,
        byStatus: byStatus(scopedPickups),
        collected: scopedPickups.filter((p) => p.collectedAt).length,
        handedOver: scopedPickups.filter((p) => p.handedOverAt).length,
        failed: scopedPickups.filter((p) => p.failedAt).length,
      },
      reconciliation: {
        lines: reconciliation,
        allMatch: reconciliation.every((l) => l.match),
        noteAr: 'سجلات الفترة بتاريخ إنشائها والدفتر بتاريخ قيده، ومجاميع الشحنات تراكمية لشحنات الفترة؛ أي فرق معروض كما هو ولا يُسوّى تلقائياً',
      },
      _export: {
        tasks: scopedShipments.map((s) => ({
          order_number: s.orderNumber, date_aden: adenDayOf(s.createdAt), status: s.status,
          assignment_status: s.assignmentStatus, cod_due_yer: s.codDueYer,
          cod_collected_yer: s.codCollectedYer, cod_settled_yer: s.codSettledYer,
          cod_settlement_status: s.codSettlementStatus, is_demo: !shipmentReal(s),
        })),
        collections: scopedCollections.map((c) => ({
          date_aden: adenDayOf(c.createdAt), order_id: c.orderId, outcome: c.outcome,
          amount_yer: c.amountYer, is_demo: driver.isDemo,
        })),
        settlements: scopedSettlements.map((s) => ({
          date_aden: adenDayOf(s.createdAt), order_id: s.orderId,
          amount_yer: s.amountYer, is_demo: driver.isDemo,
        })),
        pickups: scopedPickups.map((p) => ({
          date_aden: adenDayOf(p.createdAt), return_id: p.returnId, status: p.status,
          attempt: p.attemptNumber,
          collected_date_aden: p.collectedAt ? adenDayOf(p.collectedAt) : null,
          handed_over_date_aden: p.handedOverAt ? adenDayOf(p.handedOverAt) : null,
          is_demo: driver.isDemo,
        })),
      },
    };
  }

  // ---------------- إدارة ----------------

  async adminSellersReport(query: Record<string, string | undefined>) {
    const f = parseReportFilters(query, ['sellerId', 'productId', 'categoryId', 'governorate', 'district']);
    if (query.sellerId) {
      const seller = await this.sellerOr404(query.sellerId);
      await this.validateSellerFilters(seller.id, f);
      const report = await this.buildSellerReport(seller, f);
      return { mode: 'single' as const, ...this.stripExport(report) };
    }
    await this.validateRegionFilters(f);
    const sellers = await this.prisma.seller.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, nameAr: true, nameEn: true, isDemo: true, status: true },
    });
    const rows = [];
    for (const seller of sellers) {
      const r = await this.buildSellerReport(seller, f);
      rows.push({
        sellerId: seller.id, nameAr: seller.nameAr, isDemo: seller.isDemo, status: seller.status,
        orders: r.sales.totals.orders, grossYer: r.sales.totals.grossYer,
        deliveredOrders: r.sales.totals.deliveredOrders,
        realGrossYer: r.sales.real.grossYer, demoOrMixedGrossYer: r.sales.demoOrMixed.grossYer,
        payablesNetYer: r.payables.netYer, settlementsPaidYer: r.settlements.paidYer,
        reviews: r.reviews.count, averageRating: r.reviews.averageRating,
        followerCount: r.followerCount,
        openDisputes: r.disputes.open, lowStockVariants: r.inventory.lowStockVariants,
        unsettledYer: r.finance.payableBuckets.pendingYer + r.finance.payableBuckets.availableYer,
        frozenYer: r.finance.payableBuckets.frozenYer,
        debtOutstandingYer: r.finance.debts.outstandingYer,
        refundsExecutedYer: r.finance.refunds.executedYer,
        reconciliationAllMatch: r.reconciliation.allMatch,
      });
    }
    return {
      mode: 'all' as const,
      period: { from: f.fromDate, to: f.toDate, timezone: 'Asia/Aden', scope: f.scope, granularity: f.granularity, productId: f.productId ?? null, categoryId: f.categoryId ?? null, governorate: f.governorate ?? null, district: f.district ?? null },
      currency: 'YER' as const,
      rankingCriteriaAr: 'ترتيب البائعين: إجمالي مبيعات غير ملغاة تنازلياً ثم عدد الطلبات تنازلياً ثم الاسم؛ التجريبي موسوم ولا يُقارن كحقيقي',
      sellers: paginate(
        rows.slice()
          .sort((a, b) => b.grossYer - a.grossYer || b.orders - a.orders
            || a.nameAr.localeCompare(b.nameAr))
          .map((r, i) => ({ rank: i + 1, ...r })),
        f).rows,
      pagination: paginate(rows, f).pagination,
      unsettled: {
        sellersWithUnsettled: rows.filter((r) => r.unsettledYer > 0).length,
        unsettledYer: sum(rows, (r) => r.unsettledYer),
        frozenYer: sum(rows, (r) => r.frozenYer),
        debtOutstandingYer: sum(rows, (r) => r.debtOutstandingYer),
        definitionAr: 'غير مسوّى = معلق + متاح متبقٍ من المستحقات؛ لا موعد صرف تعاقدي محفوظ فلا وصف تأخر تعاقدي',
      },
      totals: {
        sellers: rows.length,
        realSellers: rows.filter((r) => !r.isDemo).length,
        demoSellers: rows.filter((r) => r.isDemo).length,
        orders: sum(rows, (r) => r.orders),
        grossYer: sum(rows, (r) => r.grossYer),
        realGrossYer: sum(rows, (r) => r.realGrossYer),
        demoOrMixedGrossYer: sum(rows, (r) => r.demoOrMixedGrossYer),
      },
      _rows: rows.slice()
        .sort((a, b) => b.grossYer - a.grossYer || b.orders - a.orders)
        .map((r, i) => ({ rank: i + 1, ...r })),
    };
  }

  async adminDriversReport(query: Record<string, string | undefined>) {
    const f = parseReportFilters(query, ['driverId', 'governorate', 'district']);
    if (query.driverId) {
      const driver = await this.driverOr404(query.driverId);
      await this.validateRegionFilters(f);
      const report = await this.buildDriverReport(driver, f);
      return { mode: 'single' as const, ...this.stripExport(report) };
    }
    await this.validateRegionFilters(f);
    const drivers = await this.prisma.user.findMany({
      where: { role: 'driver' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, nameAr: true, isDemo: true },
    });
    const rows = [];
    for (const driver of drivers) {
      const r = await this.buildDriverReport(driver, f);
      rows.push({
        driverId: driver.id, nameAr: driver.nameAr, isDemo: driver.isDemo,
        tasks: r.tasks.totals.tasks, delivered: r.tasks.totals.delivered,
        failed: r.tasks.totals.failed, codDueYer: r.cod.dueYer,
        collectedYer: r.cod.collectedYer, settledYer: r.cod.settledYer,
        unsettledCollectedYer: r.cod.unsettledCollectedYer,
        pickups: r.pickups.count, averageMinutes: r.timing.averageMinutes,
        successPercent: r.tasks.successRate.percent,
        shortfallYer: r.codDetail.shortfallYer,
        overageYer: r.codDetail.overageYer,
        unsettledOver30DaysYer: r.codDetail.unsettledAging.over30DaysYer,
        reconciliationAllMatch: r.reconciliation.allMatch,
      });
    }
    return {
      mode: 'all' as const,
      period: { from: f.fromDate, to: f.toDate, timezone: 'Asia/Aden', scope: f.scope, granularity: f.granularity, productId: f.productId ?? null, categoryId: f.categoryId ?? null, governorate: f.governorate ?? null, district: f.district ?? null },
      currency: 'YER' as const,
      rankingCriteriaAr: 'ترتيب السائقين: مهام مسلّمة تنازلياً ثم محصّل COD تنازلياً ثم الاسم؛ التجريبي موسوم ولا يُقارن كحقيقي',
      drivers: paginate(
        rows.slice()
          .sort((a, b) => b.delivered - a.delivered || b.collectedYer - a.collectedYer
            || String(a.nameAr ?? '').localeCompare(String(b.nameAr ?? '')))
          .map((r, i) => ({ rank: i + 1, ...r })),
        f).rows,
      pagination: paginate(rows, f).pagination,
      unsettled: {
        driversWithUnsettled: rows.filter((r) => r.unsettledCollectedYer > 0).length,
        unsettledCollectedYer: sum(rows, (r) => r.unsettledCollectedYer),
        shortfallYer: sum(rows, (r) => r.shortfallYer),
        overageYer: sum(rows, (r) => r.overageYer),
        definitionAr: 'غير مسوّى نقد محصّل لم يُسلَّم للإدارة بعد؛ العجز والزيادة منفصلان لكل شحنة',
      },
      totals: {
        drivers: rows.length,
        realDrivers: rows.filter((r) => !r.isDemo).length,
        demoDrivers: rows.filter((r) => r.isDemo).length,
        tasks: sum(rows, (r) => r.tasks),
        delivered: sum(rows, (r) => r.delivered),
        collectedYer: sum(rows, (r) => r.collectedYer),
        settledYer: sum(rows, (r) => r.settledYer),
      },
      _rows: rows.slice()
        .sort((a, b) => b.delivered - a.delivered || b.collectedYer - a.collectedYer)
        .map((r, i) => ({ rank: i + 1, ...r })),
    };
  }

  private stripExport<T extends Record<string, unknown>>(report: T): Omit<T, '_export'> {
    const { _export, ...rest } = report as T & { _export?: unknown };
    return rest as Omit<T, '_export'>;
  }

  /** نسخة عامة بلا صفوف تصدير داخلية. */
  publicSellerReport(report: Awaited<ReturnType<ReportsService['sellerReport']>>) {
    return this.stripExport(report);
  }

  publicDriverReport(report: Awaited<ReturnType<ReportsService['driverReport']>>) {
    return this.stripExport(report);
  }

  // ---------------- تصدير ----------------

  private makeExport(
    kind: string,
    section: string,
    rows: Array<Record<string, unknown>>,
    query: Record<string, string | undefined>,
    meta: Record<string, unknown>,
  ): ExportResult {
    const format = (query.format ?? 'csv') as 'csv' | 'json' | 'pdf';
    if (!['csv', 'json', 'pdf'].includes(format)) {
      throw bad('INVALID_FORMAT', 'صيغة التصدير: csv أو json أو pdf', 'Export format must be csv, json or pdf');
    }
    const truncated = rows.length > MAX_EXPORT_ROWS;
    const capped = rows.slice(0, MAX_EXPORT_ROWS);
    const filename = `yemen-market-${kind}-${section}-report.${format}`;
    if (format === 'json') {
      return {
        format, section, filename, contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          ...meta, section, rowCount: capped.length, truncated,
          maxRows: MAX_EXPORT_ROWS, rows: capped,
        }, null, 2),
        rowCount: capped.length, truncated,
      };
    }
    if (format === 'pdf') {
      return {
        format, section, filename, contentType: 'application/pdf',
        body: buildReportPdf(`${kind}-${section}`, capped, truncated),
        rowCount: capped.length, truncated,
      };
    }
    const headers = capped.length ? Object.keys(capped[0]) : ['empty'];
    return {
      format, section, filename, contentType: 'text/csv; charset=utf-8',
      body: toCsv(headers, capped.length ? capped : [{ empty: '' }]),
      rowCount: capped.length, truncated,
    };
  }

  async sellerExport(
    sellerId: string | undefined,
    query: Record<string, string | undefined>,
  ): Promise<ExportResult> {
    const { format, section, ...filters } = query;
    const report = await this.sellerReport(sellerId, filters);
    const sections = report._export as Record<string, Array<Record<string, unknown>>>;
    const name = section ?? 'sales';
    if (!sections[name]) {
      throw bad('INVALID_SECTION', `قسم تصدير غير معروف: ${name}`, `Unknown export section: ${name}`);
    }
    return this.makeExport('seller', name, sections[name], { format }, {
      sellerId: report.seller.id, sellerIsDemo: report.seller.isDemo, period: report.period,
    });
  }

  async driverExport(
    driverUserId: string,
    query: Record<string, string | undefined>,
  ): Promise<ExportResult> {
    const { format, section, ...filters } = query;
    const report = await this.driverReport(driverUserId, filters);
    const sections = report._export as Record<string, Array<Record<string, unknown>>>;
    const name = section ?? 'tasks';
    if (!sections[name]) {
      throw bad('INVALID_SECTION', `قسم تصدير غير معروف: ${name}`, `Unknown export section: ${name}`);
    }
    return this.makeExport('driver', name, sections[name], { format }, {
      driverId: report.driver.id, driverIsDemo: report.driver.isDemo, period: report.period,
    });
  }

  async adminSellersExport(query: Record<string, string | undefined>): Promise<ExportResult> {
    const { format, section, sellerId, ...filters } = query;
    if (sellerId) {
      return this.sellerExport(sellerId, { format, section, ...filters });
    }
    const report = await this.adminSellersReport(filters);
    const rows = (report as { _rows?: Array<Record<string, unknown>> })._rows ?? [];
    return this.makeExport('admin-sellers', 'summary', rows, { format }, {
      period: (report as { period: unknown }).period,
    });
  }

  async adminDriversExport(query: Record<string, string | undefined>): Promise<ExportResult> {
    const { format, section, driverId, ...filters } = query;
    if (driverId) {
      return this.driverExport(driverId, { format, section, ...filters });
    }
    const report = await this.adminDriversReport(filters);
    const rows = (report as { _rows?: Array<Record<string, unknown>> })._rows ?? [];
    return this.makeExport('admin-drivers', 'summary', rows, { format }, {
      period: (report as { period: unknown }).period,
    });
  }
}
