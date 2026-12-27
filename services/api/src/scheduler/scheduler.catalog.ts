import { Permission } from '../auth/permissions';

/**
 * الدفعة 37: كتالوج أعمال داخلية آمنة ثابت في الكود.
 *
 * لا أعمال حرة من المستخدم أبداً: المشرف يفعّل/يوقف ويغيّر الفترة
 * والنطاق ويشغّل الآن فقط، والمعالج لكل مفتاح مكتوب هنا ومربوط
 * بخدمة قائمة مختبرة. لا عمل مالي تلقائي في الكتالوج: لا انتهاء
 * دفع تحويل، ولا تنفيذ حذف حساب، ولا تسويات أو استرداد. كل
 * المعالجات عديمة التكرار بطبيعتها (مفاتيح منع تكرار/حالات
 * صارمة/تنظيف منتهي فقط) فإعادة المحاولة آمنة.
 *
 * علاقة local_backup بجدولة النسخ القائمة في OpsService (مؤقّتها
 * كل دقيقة وإعداداتها في system_metadata/البيئة): قرار الدفعة 37
 * الأقل كسراً أن يبقى عمل الجدولة معطّلاً افتراضياً مع تحذير واضح
 * من تفعيل الجدولتين معاً، وقفل ملف النسخ القائم يمنع التزامن
 * أصلاً (نسخة ثانية متزامنة تُرفض BACKUP_IN_PROGRESS). لا توحيد
 * يكسر اختبارات الدفعة 26، والاختيار بين الجدولتين قرار شهاب.
 */

export type SchedulerScope = 'all' | 'demo' | 'real';

export interface SchedulerJobDefinition {
  key: string;
  titleAr: string;
  titleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  defaultIntervalMinutes: number;
  timeoutSeconds: number;
  maxAttempts: number;
  defaultScope: SchedulerScope;
  enabledByDefault: boolean;
  /** النطاق يغيّر سلوك المعالج فعلاً (وإلا يُسجَّل فقط). */
  scopeApplicable: boolean;
  /** صلاحية إضافية للتحكم (تفعيل/فترة/نطاق/تشغيل/إعادة) فوق scheduler:write. */
  requiredPermission?: Permission;
  warningAr?: string;
  warningEn?: string;
}

export const SCHEDULER_JOBS: readonly SchedulerJobDefinition[] = [
  {
    key: 'outbox_process',
    titleAr: 'تصريف Outbox الإشعارات',
    titleEn: 'Process notification outbox',
    descriptionAr:
      'يعالج أحداث Outbox المعلقة عبر DeliveryService كما يفعل ' +
      'العامل الدوري القائم؛ شبكة أمان مجدولة موثقة بلا تكرار إشعار.',
    descriptionEn:
      'Processes pending outbox events via DeliveryService, like the ' +
      'existing periodic worker; a documented scheduled safety net.',
    defaultIntervalMinutes: 5,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
  },
  {
    key: 'tasks_deadline_check',
    titleAr: 'فحص مهل مهام التشغيل',
    titleEn: 'Ops tasks deadline check',
    descriptionAr:
      'ينبّه المسند إليهم عن مهام اقتربت مهلتها أو تجاوزتها عبر ' +
      'Outbox بمفتاح منع تكرار، بنطاق تجريبي/حقيقي/الكل.',
    descriptionEn:
      'Alerts assignees about due-soon or overdue ops tasks via ' +
      'outbox with dedupe keys, scoped demo/real/all.',
    defaultIntervalMinutes: 60,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: true,
  },
  {
    key: 'support_escalations',
    titleAr: 'تصعيد محادثات الدعم المتجاوزة',
    titleEn: 'Support escalation sweep',
    descriptionAr:
      'يصعّد داخلياً محادثات الدعم التي تجاوزت مهلة الرد المضبوطة ' +
      'وينبّه الإدارة، بنطاق تجريبي/حقيقي/الكل.',
    descriptionEn:
      'Internally escalates support conversations past their reply ' +
      'deadline and alerts admins, scoped demo/real/all.',
    defaultIntervalMinutes: 30,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: true,
  },
  {
    key: 'risk_evaluate',
    titleAr: 'تقييم إشارات المخاطر التشغيلية',
    titleEn: 'Operational risk evaluation',
    descriptionAr:
      'يحدّث حالات المخاطر بقواعد معلنة بنطاق العمل؛ إشارة مراجعة ' +
      'بشرية فقط بلا حظر أو تجميد أو إلغاء تلقائي أبداً.',
    descriptionEn:
      'Refreshes risk cases with declared rules in the job scope; ' +
      'a human-review signal only, never an automatic action.',
    defaultIntervalMinutes: 360,
    timeoutSeconds: 600,
    maxAttempts: 2,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: true,
  },
  {
    key: 'ops_alerts_evaluate',
    titleAr: 'تقييم تنبيهات التشغيل',
    titleEn: 'Operations alerts evaluation',
    descriptionAr:
      'يقيّم شروط تنبيهات التشغيل الداخلية (نسخ/Outbox/أخطاء) ' +
      'ويفتح أو يغلق التنبيهات الداخلية القائمة.',
    descriptionEn:
      'Evaluates internal operations alert conditions (backup, ' +
      'outbox, errors) and opens or clears existing alerts.',
    defaultIntervalMinutes: 60,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
  },
  {
    key: 'daily_operations_report',
    titleAr: 'تقرير العمليات اليومي الداخلي',
    titleEn: 'Daily internal operations report',
    descriptionAr:
      'ملخص عدّادات تشغيل (طلبات اليوم والمعلقة، مهام متأخرة، ' +
      'مخاطر مفتوحة عالية/حرجة، دعم متجاوز، Outbox معلق/ميت) ' +
      'مفصول تجريبي/حقيقي، يُرسل إشعاراً داخلياً لحاملي ' +
      'scheduler:read بمفتاح منع تكرار يومي. مفعّل افتراضياً لكن ' +
      'أول تشغيل بعد فترة كاملة من إنشاء العمل فلا يفاجئ أحداً.',
    descriptionEn:
      'Operations counters summary (today and pending orders, ' +
      'overdue tasks, open high/critical risk, overdue support, ' +
      'pending/dead outbox) split demo/real, sent as an internal ' +
      'notification to scheduler:read holders with a daily dedupe ' +
      'key. Enabled by default, first run after a full interval.',
    defaultIntervalMinutes: 1440,
    timeoutSeconds: 300,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: true,
  },
  {
    key: 'sessions_cleanup',
    titleAr: 'تنظيف الجلسات والرموز المنتهية',
    titleEn: 'Expired sessions cleanup',
    descriptionAr:
      'يحذف المنتهي فقط: رموز وصول مبطلة منتهية، جلسات Refresh ' +
      'منتهية أو مبطلة أقدم من 30 يوماً، تحديات OTP منتهية أو ' +
      'مستهلكة أقدم من 7 أيام. لا يمس جلسة نشطة ولا ينفّذ حذف حساب.',
    descriptionEn:
      'Deletes expired rows only: expired revoked access tokens, ' +
      'refresh sessions expired or revoked over 30 days ago, OTP ' +
      'challenges expired or consumed over 7 days ago. Never ' +
      'touches an active session or executes account deletion.',
    defaultIntervalMinutes: 1440,
    timeoutSeconds: 300,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
    requiredPermission: 'security:write',
  },
  {
    key: 'signed_links_cleanup',
    titleAr: 'تنظيف الروابط الموقعة والملفات المنتهية',
    titleEn: 'Signed links and expired files cleanup',
    descriptionAr:
      'ينظّف صور منتجات معلقة منتهية وحجراً يتيماً ونوايا إيصالات ' +
      'ومرفقات دعم منتهية وتصديرات بيانات منتهية عبر خدماتها ' +
      'القائمة، بفاعل نظام موثق.',
    descriptionEn:
      'Cleans expired pending product images, orphan quarantine, ' +
      'expired receipt and support attachment intents and expired ' +
      'data exports via their existing services, as system actor.',
    defaultIntervalMinutes: 360,
    timeoutSeconds: 600,
    maxAttempts: 2,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
  },
  {
    key: 'local_backup',
    titleAr: 'نسخة احتياطية محلية مجدولة',
    titleEn: 'Scheduled local backup',
    descriptionAr:
      'نسخة محلية مشفرة عبر OpsService بفاعل نظام. معطّل ' +
      'افتراضياً: جدولة النسخ القائمة في OpsService تعمل بمؤقّتها ' +
      'وإعداداتها، فلا تفعّل الجدولتين معاً؛ قفل ملف النسخ يمنع ' +
      'التزامن لكنه لا يمنع نسخاً زائدة متقاربة. اختر جدولاً ' +
      'واحداً بقرار موثق.',
    descriptionEn:
      'Encrypted local backup via OpsService as system actor. ' +
      'Disabled by default: the existing OpsService backup ' +
      'schedule runs on its own timer and settings, so do not ' +
      'enable both schedules; the backup file lock prevents ' +
      'concurrency but not extra near-duplicate backups.',
    defaultIntervalMinutes: 1440,
    timeoutSeconds: 1800,
    maxAttempts: 2,
    defaultScope: 'all',
    enabledByDefault: false,
    scopeApplicable: false,
    requiredPermission: 'ops:write',
    warningAr:
      'تحذير: لا تفعّل هذا العمل مع جدولة النسخ القائمة في ' +
      '«جاهزية التشغيل» معاً؛ اختر جدولاً واحداً فقط.',
    warningEn:
      'Warning: do not enable this job together with the existing ' +
      'backup schedule in Ops Readiness; choose only one schedule.',
  },
  {
    key: 'loyalty_points_expiry',
    titleAr: 'انتهاء صلاحية نقاط الولاء',
    titleEn: 'Loyalty points expiry',
    descriptionAr:
      'ينهي دفعات نقاط الولاء المستحقة فقط بحركة دفتر إلحاقية ' +
      'لكل دفعة وبنطاق تجريبي/حقيقي/الكل، بلا أي مال يتحرك. ' +
      'معطّل افتراضياً (الدفعة 39): فعّله بقرار موثق أو شغّله ' +
      'يدوياً من قسم الولاء، والتحكم به يتطلب loyalty:write.',
    descriptionEn:
      'Expires due loyalty point lots only, one append-only ledger ' +
      'entry per lot, scoped demo/real/all, with no money moving. ' +
      'Disabled by default (batch 39); enable by documented ' +
      'decision or run manually from the loyalty section. ' +
      'Control requires loyalty:write.',
    defaultIntervalMinutes: 1440,
    timeoutSeconds: 300,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: false,
    scopeApplicable: true,
    requiredPermission: 'loyalty:write',
    warningAr:
      'انتهاء النقاط لا يحرّك مالاً؛ النقاط التجريبية الموسومة ' +
      'ليست مالاً حقيقياً، والتفعيل الحقيقي قرار مالك موثق.',
    warningEn:
      'Points expiry moves no money; labeled demo points are not ' +
      'real money, and real activation is a documented owner decision.',
  },
  {
    key: 'seller_announcements_due',
    titleAr: 'تفعيل إعلانات متاجر مجدولة وإشعار انتهائها',
    titleEn: 'Activate scheduled store announcements and expiry notice',
    descriptionAr:
      'يُشعر متابعي كل إعلان متجر مجدول بدأ فعلياً إشعاراً ' +
      'داخلياً واحداً بمطالبة ذرية بلا تكرار (الدفعة 74)، ' +
      'ويشعر البائع مرة واحدة عند انتهاء إعلانه النشط ' +
      'طبيعياً (الدفعة 80)؛ لا SMS/FCM ولا إشعار لإعلان ' +
      'انتهى قبل بدئه أو أُلغي أو أُخفي.',
    descriptionEn:
      'Notifies followers of each scheduled store announcement ' +
      'that has started, one in-app notice with an atomic claim ' +
      'and no duplicates (batch 74), and the seller once when ' +
      'an active announcement expires naturally (batch 80); ' +
      'no SMS/FCM.',
    defaultIntervalMinutes: 5,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
  },
  {
    key: 'delivery_window_missed_check',
    titleAr: 'تنبيه فوات نافذة توصيل مفضلة',
    titleEn: 'Missed preferred delivery window check',
    descriptionAr:
      'ينبّه العميل وإدارة التوصيل داخلياً مرة واحدة لكل طلب ' +
      'ونافذة فات تاريخها قبل الإرسال (الدفعة 75)؛ النافذة ' +
      'تفضيل لا وعد ولا تعويض ولا رسم.',
    descriptionEn:
      'Notifies the customer and delivery admins in-app once ' +
      'per order and window whose date passed before dispatch ' +
      '(batch 75); a preference, not a promise or compensation.',
    defaultIntervalMinutes: 60,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
  },
  {
    key: 'driver_availability_expiry_check',
    titleAr: 'إشعار انتهاء عدم إتاحة سائق',
    titleEn: 'Driver unavailability expiry notice',
    descriptionAr:
      'يشعر السائق وإدارة التوصيل داخلياً مرة واحدة عند انتهاء ' +
      'مدة عدم إتاحة معلنة (الدفعة 76) بمطالبة ذرية؛ لا SMS/FCM.',
    descriptionEn:
      'Notifies the driver and delivery admins in-app once when ' +
      'declared unavailability ends (batch 76), atomic claim; ' +
      'no SMS/FCM.',
    defaultIntervalMinutes: 5,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
  },
  {
    key: 'seller_closure_transitions_check',
    titleAr: 'إشعار بدء/انتهاء إغلاق متجر مؤقت',
    titleEn: 'Temporary store closure start/end notice',
    descriptionAr:
      'يشعر البائع وإدارة sellers:read داخلياً مرة واحدة عند بدء ' +
      'إغلاق متجر مجدول وعند انتهائه طبيعياً (الدفعة 79) ' +
      'بمطالبة ذرية؛ لا SMS/FCM ولا إشعار لملغي أو منتهٍ مبكراً.',
    descriptionEn:
      'Notifies the seller and sellers:read admins in-app once ' +
      'when a scheduled store closure starts and when it ends ' +
      'naturally (batch 79), atomic claim; no SMS/FCM.',
    defaultIntervalMinutes: 5,
    timeoutSeconds: 120,
    maxAttempts: 3,
    defaultScope: 'all',
    enabledByDefault: true,
    scopeApplicable: false,
  },
] as const;


export const SCHEDULER_JOB_KEYS: readonly string[] =
  SCHEDULER_JOBS.map((job) => job.key);

export function schedulerJobDefinition(
  key: string,
): SchedulerJobDefinition | undefined {
  return SCHEDULER_JOBS.find((job) => job.key === key);
}
