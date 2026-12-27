/**
 * الدفعة 43 — إعداد لغة فعلي (عربي RTL افتراضياً، إنجليزي LTR
 * اختياري) بقاموس مركزي واحد مكرر في الواجهات الأربع (لا حزمة
 * مشتركة قائمة في المشروع). النطاق المترجم بصدق: واجهة إعدادات
 * اللغة، التنقل الرئيسي لكل دور، العناصر الأساسية (بحث/سلة/
 * إشعارات/دخول/خروج/تحميل/خطأ/إعادة محاولة)، إرشاد تثبيت PWA
 * وتحديثها، وشريط وصفحة الانقطاع. الشاشات العميقة ونصوص
 * المحتوى والسياسات والبيانات (أسماء منتجات/بائعين) تبقى عربية
 * في هذه الدفعة ولا تُدّعى ترجمة كاملة لكل شاشة.
 *
 * الدفعة 49: شاشات السائق العميقة مترجمة بمفاتيح driver.*
 * في قاموس السائق وحده (اختلاف مقصود محروس باختبار: المفاتيح
 * المشتركة متطابقة في الواجهات الأربع، وstore.* للمتجر وحده
 * وseller.* للبائع وحده). نصوص المحتوى والسياسات المسودة
 * وأسماء المنتجات والبائعين والبيانات ورسائل الخادم تبقى
 * عربية كما هي موثقة، مع تنبيه صريح عند الإنجليزية.
 *
 * الحفظ: للمستخدم المسجل في PostgreSQL عبر
 * GET/PUT /account/language-preference (يفرضه الخادم ويعزله)،
 * وللزائر/الجهاز كوكي غير حساس `ym_lang` + localStorage.
 * أولوية الحسم: خادم الحساب ثم كوكي الجهاز ثم localStorage ثم
 * العربية افتراضياً. قيم مقيدة ar/en فقط في كل طبقة.
 */

export type Language = 'ar' | 'en';
export type Direction = 'rtl' | 'ltr';
export type AppRole = 'store' | 'seller' | 'driver' | 'admin';

export const SUPPORTED_LANGUAGES: readonly Language[] = ['ar', 'en'];
export const DEFAULT_LANGUAGE: Language = 'ar';
/** كوكي جهاز غير حساس (قيمة لغة فقط، لا جلسة ولا بيانات). */
export const LANGUAGE_COOKIE = 'ym_lang';
export const LANGUAGE_STORAGE_KEY = 'ym-lang';
export const LANGUAGE_PREFERENCE_PATH = 'account/language-preference';

export function isSupportedLanguage(value: unknown): value is Language {
  return value === 'ar' || value === 'en';
}

export function dirForLanguage(language: Language): Direction {
  return language === 'en' ? 'ltr' : 'rtl';
}

/** استخراج ym_lang من سلسلة كوكيز المتصفح؛ قيمة غير مدعومة = null. */
export function parseLanguageCookie(
  cookieHeader: string | null | undefined,
): Language | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== LANGUAGE_COOKIE) continue;
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      /* قيمة مشوهة تُرفض أدناه */
    }
    return isSupportedLanguage(value) ? value : null;
  }
  return null;
}

/** حسم اللغة: حساب مسجل أولاً، ثم جهاز، ثم عربي افتراضي. */
export function resolveLanguage(input: {
  server?: unknown;
  cookie?: unknown;
  local?: unknown;
}): Language {
  if (isSupportedLanguage(input.server)) return input.server;
  if (isSupportedLanguage(input.cookie)) return input.cookie;
  if (isSupportedLanguage(input.local)) return input.local;
  return DEFAULT_LANGUAGE;
}

type Entry = { ar: string; en: string };

export const DICTIONARY: Record<string, Entry> = {
  'app.store': { ar: 'متجر اليمن', en: 'Yemen Market' },
  'app.seller': { ar: 'لوحة البائع', en: 'Seller Dashboard' },
  'app.driver': { ar: 'واجهة السائق', en: 'Driver App' },
  'app.admin': { ar: 'إدارة متجر اليمن', en: 'Yemen Market Admin' },

  'common.skip': { ar: 'تخطَّ إلى المحتوى', en: 'Skip to content' },
  'common.settings': { ar: 'الإعدادات', en: 'Settings' },
  'common.language': { ar: 'اللغة', en: 'Language' },
  'common.languageHint': {
    ar: 'العربية هي الافتراضية. اختيارك يُحفظ في حسابك عند تسجيل الدخول، وعلى هذا الجهاز عند التصفح كزائر.',
    en: 'Arabic is the default. Your choice is saved to your account when signed in, and on this device when browsing as a guest.',
  },
  'common.languageScope': {
    ar: 'نطاق الترجمة الحالي: شاشات الأدوار الأربعة العميقة مترجمة إنجليزياً (متجر العميل والبائع والسائق والإدارة)، وبيانات المنتجات والمتغيرات والبائعين والتصنيفات والمحافظات والمديريات والأحياء والعناوين ولقطات الطلب والكوبونات والعروض والإشعارات والمهام والجدولة والتهيئة ومناطق التوصيل تظهر بالإنجليزية عند وجود حقل إنجليزي فعلي في البيانات وترجع للعربية صراحة عند غيابه أو فراغه، وعنوان المحتوى يتبع عنوانه الإنجليزي إن وجد، وبيان تثبيت PWA واختصاراته يتبعان لغة الجهاز أو الحساب (قد لا يحدّث المتصفح اسم الأيقونة المثبتة فوراً بعد تغيير اللغة). نصوص المحتوى والسياسات المسودة، ورسائل الخادم وأسباب التدقيق والبيانات أحادية اللغة تبقى بالعربية.',
    en: 'Current translation scope: deep screens for all four roles are translated into English (customer store, seller, driver and admin: overview, orders, products, categories, fees, offers, tasks, scheduler, onboarding and notifications), and product, variant, seller, category, governorate, district, neighborhood, address, order-snapshot, coupon, offer, notification, task, scheduler, onboarding and delivery-zone data is shown in English when an actual English field exists in the data, explicitly falling back to Arabic when it is missing or empty; a content title follows its English title when present, and the PWA install manifest and its shortcuts follow the device or account language (the browser may not update an installed icon name immediately after a language change). Draft content and policy text, server messages, audit reasons and single-language data remain in Arabic.',
  },
  'common.arabic': { ar: 'العربية', en: 'Arabic' },
  'common.english': { ar: 'English', en: 'English' },
  'common.saving': { ar: 'جارٍ الحفظ…', en: 'Saving…' },
  'common.savedAccount': {
    ar: 'حُفظت اللغة في حسابك.',
    en: 'Language saved to your account.',
  },
  'common.savedDevice': {
    ar: 'حُفظت اللغة على هذا الجهاز.',
    en: 'Language saved on this device.',
  },
  'common.saveFailed': {
    ar: 'تعذّر حفظ اللغة في حسابك الآن؛ طُبّقت على هذا الجهاز وحاول لاحقاً.',
    en: 'Could not save the language to your account now; it was applied on this device, please retry later.',
  },
  'common.loading': { ar: 'جارٍ التحميل…', en: 'Loading…' },
  'common.loadingSection': { ar: 'جارٍ تحميل القسم…', en: 'Loading section…' },
  'common.checkingSession': {
    ar: 'جارٍ التحقق من الجلسة…',
    en: 'Checking your session…',
  },
  'common.loadingOps': {
    ar: 'جارٍ تحميل بيانات التشغيل…',
    en: 'Loading operations data…',
  },
  'common.error': { ar: 'حدث خطأ', en: 'Something went wrong' },
  'common.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  'common.refresh': { ar: 'تحديث', en: 'Refresh' },
  'common.logout': { ar: 'تسجيل الخروج', en: 'Log out' },
  'common.logoutShort': { ar: 'خروج', en: 'Log out' },
  'common.loginPhone': {
    ar: 'دخول برقم الهاتف',
    en: 'Log in with phone number',
  },
  'common.search': { ar: 'بحث', en: 'Search' },
  'common.searchLabel': { ar: 'ابحث عن منتج', en: 'Search for a product' },
  'common.searchPlaceholder': {
    ar: 'ابحث عن عسل، قهوة، بهارات…',
    en: 'Search honey, coffee, spices…',
  },
  'common.cart': { ar: 'السلة', en: 'Cart' },
  'common.notifications': { ar: 'الإشعارات', en: 'Notifications' },
  'common.demo': { ar: 'تجريبي', en: 'Demo' },
  'common.demoAccount': { ar: 'حساب تجريبي موسوم', en: 'Labelled demo account' },
  'common.yourAccount': { ar: 'حسابك', en: 'Your account' },
  'common.hello': { ar: 'أهلاً', en: 'Hello' },
  'common.brandTagline': {
    ar: 'صنعاء أولاً · دفع عند الاستلام أو تحويل يدوي',
    en: 'Sanaa first · Cash on delivery or manual transfer',
  },
  'common.sanaaFirst': { ar: 'صنعاء أولاً 🇾🇪', en: 'Sanaa first 🇾🇪' },
  'common.adminTagline': { ar: 'لوحة تشغيل الإدارة', en: 'Admin operations console' },
  'common.adminSubtitle': {
    ar: 'تشغيل إطلاق صنعاء التجريبي: طلبات، توصيل يدوي، تحصيل عند الاستلام، ومراجعة إيصالات التحويل اليدوي — بيانات حية من خادم المتجر.',
    en: 'Sanaa pilot operations: orders, manual delivery, cash on delivery, and manual-transfer receipt review — live data from the market server.',
  },
  'common.adminFallback': { ar: 'الإدارة', en: 'Admin' },
  'common.driverFallback': { ar: 'سائق', en: 'Driver' },
  'common.driverTagline': {
    ar: 'متجر اليمن — مهامك وتحصيلك',
    en: 'Yemen Market — your tasks and collections',
  },
  'common.unread': { ar: 'غير مقروء', en: 'unread' },
  'common.newOrders': { ar: 'طلب جديد', en: 'new orders' },

  'nav.store.label': { ar: 'أقسام المتجر', en: 'Store sections' },
  'nav.store.home': { ar: 'الرئيسية', en: 'Home' },
  'nav.store.cart': { ar: 'سلتي', en: 'My cart' },
  'nav.store.orders': { ar: 'طلباتي', en: 'My orders' },
  'nav.store.invoices': { ar: 'فواتيري وطلباتي الفرعية', en: 'My invoices & suborders' },
  'nav.store.afterSales': { ar: 'منازعاتي وإرجاعاتي', en: 'My disputes & returns' },
  'nav.store.support': { ar: 'الدعم', en: 'Support' },
  'nav.store.addresses': { ar: 'عناويني', en: 'My addresses' },
  'nav.store.favorites': { ar: 'مفضلتي', en: 'My favorites' },
  'nav.store.compare': { ar: 'مقارنتي', en: 'My comparison' },
  'nav.store.notifications': { ar: 'إشعاراتي', en: 'My notifications' },
  'nav.store.loyalty': { ar: 'نقاطي', en: 'My points' },
  'nav.store.wallet': { ar: 'محفظتي', en: 'My wallet' },
  'nav.store.referrals': { ar: 'إحالاتي', en: 'My referrals' },
  'nav.store.security': { ar: 'جلستي وأماني', en: 'My session & security' },
  'nav.store.seller': { ar: 'انضم كبائع', en: 'Join as a seller' },

  'nav.seller.label': { ar: 'أقسام لوحة البائع', en: 'Seller dashboard sections' },
  'nav.seller.overview': { ar: 'نظرة عامة', en: 'Overview' },
  'nav.seller.products': { ar: 'منتجاتي', en: 'My products' },
  'nav.seller.inventory': { ar: 'المخزون والاستيراد', en: 'Inventory & import' },
  'nav.seller.orders': { ar: 'طلباتي', en: 'My orders' },
  'nav.seller.finance': { ar: 'مستحقاتي', en: 'My earnings' },
  'nav.seller.invoices': { ar: 'فواتيري وطلباتي الفرعية', en: 'My invoices & suborders' },
  'nav.seller.reports': { ar: 'تقاريري', en: 'My reports' },
  'nav.seller.promotions': { ar: 'عروضي', en: 'My offers' },
  'nav.seller.afterSales': { ar: 'منازعات وإرجاعات', en: 'Disputes & returns' },
  'nav.seller.support': { ar: 'الدعم', en: 'Support' },
  'nav.seller.notifications': { ar: 'إشعارات', en: 'Notifications' },
  'nav.seller.content': { ar: 'المحتوى والسياسات', en: 'Content & policies' },
  'nav.seller.categoryProposals': { ar: 'اقتراح تصنيف', en: 'Suggest a category' },
  'nav.seller.onboarding': { ar: 'التهيئة والتدريب', en: 'Onboarding & training' },
  'nav.seller.security': { ar: 'جلستي وأماني', en: 'My session & security' },
  'nav.seller.storeSettings': { ar: 'إعدادات المتجر', en: 'Store settings' },

  'nav.driver.label': { ar: 'أقسام واجهة السائق', en: 'Driver app sections' },
  'nav.driver.overview': { ar: 'نظرة عامة', en: 'Overview' },
  'nav.driver.shipments': { ar: 'مهام التوصيل', en: 'Delivery tasks' },
  'nav.driver.returns': { ar: 'استلام الإرجاعات', en: 'Return pickups' },
  'nav.driver.cash': { ar: 'نقدي وتسويتي', en: 'My cash & settlement' },
  'nav.driver.reports': { ar: 'تقاريري', en: 'My reports' },
  'nav.driver.onboarding': { ar: 'التهيئة والتدريب', en: 'Onboarding & training' },
  'nav.driver.notifications': { ar: 'إشعاراتي', en: 'My notifications' },
  'nav.driver.content': { ar: 'المحتوى والسياسات', en: 'Content & policies' },
  'nav.driver.security': { ar: 'جلستي وأماني', en: 'My session & security' },

  'nav.admin.opsReadiness': { ar: 'جاهزية التشغيل والنسخ', en: 'Ops readiness & backups' },
  'nav.admin.operations': { ar: 'تشغيل وإطلاق صنعاء', en: 'Operations & Sanaa launch' },
  'nav.admin.reports': { ar: 'تقارير بائعين وسائقين', en: 'Seller & driver reports' },
  'nav.admin.risk': { ar: 'المخاطر وكشف الاحتيال', en: 'Risk & fraud signals' },
  'nav.admin.tasks': { ar: 'مهام التشغيل', en: 'Operations tasks' },
  'nav.admin.scheduler': { ar: 'الجدولة والأعمال الداخلية', en: 'Scheduler & internal jobs' },
  'nav.admin.catalogTaxonomy': { ar: 'التصنيفات ومرادفات البحث', en: 'Categories & search synonyms' },
  'nav.admin.content': { ar: 'المحتوى والسياسات', en: 'Content & policies' },
  'nav.admin.deliveryFees': { ar: 'رسوم التوصيل', en: 'Delivery fees' },
  'nav.admin.promotions': { ar: 'العروض والكوبونات', en: 'Offers & coupons' },
  'nav.admin.loyalty': { ar: 'الولاء والنقاط', en: 'Loyalty & points' },
  'nav.admin.wallet': { ar: 'المحفظة النقدية', en: 'Cash wallet' },
  'nav.admin.referrals': { ar: 'الإحالات', en: 'Referrals' },
  'nav.admin.onboarding': { ar: 'تهيئة البائعين والسائقين', en: 'Seller & driver onboarding' },
  'nav.admin.inventory': { ar: 'مخزون البائعين', en: 'Seller inventory' },
  'nav.admin.overview': { ar: 'نظرة عامة', en: 'Overview' },
  'nav.admin.orders': { ar: 'الطلبات', en: 'Orders' },
  'nav.admin.payments': { ar: 'مدفوعات التحويل', en: 'Transfer payments' },
  'nav.admin.sellerSettlements': { ar: 'تسويات البائعين', en: 'Seller settlements' },
  'nav.admin.invoices': { ar: 'الطلبات الفرعية والفواتير', en: 'Suborders & invoices' },
  'nav.admin.afterSales': { ar: 'منازعات وإرجاعات', en: 'Disputes & returns' },
  'nav.admin.support': { ar: 'الدعم ومحادثات الطلب', en: 'Support & order chats' },
  'nav.admin.shipments': { ar: 'الشحنات', en: 'Shipments' },
  'nav.admin.cod': { ar: 'تحصيل COD', en: 'COD collection' },
  'nav.admin.products': { ar: 'المنتجات', en: 'Products' },
  'nav.admin.sellerApplications': { ar: 'طلبات البائعين', en: 'Seller applications' },
  'nav.admin.staff': { ar: 'الموظفون والصلاحيات', en: 'Staff & permissions' },
  'nav.admin.audit': { ar: 'سجل التدقيق', en: 'Audit log' },
  'nav.admin.notifications': { ar: 'الإشعارات', en: 'Notifications' },
  'nav.admin.regions': { ar: 'المناطق المرجعية', en: 'Reference regions' },
  'nav.admin.accountSecurity': { ar: 'جلستي وأماني', en: 'My session & security' },
  'nav.store.questions': { ar: 'أسئلتي عن المنتجات', en: 'My product questions' },
  'nav.seller.questions': { ar: 'أسئلة المنتجات', en: 'Product questions' },
  'nav.admin.productQuestions': { ar: 'إشراف أسئلة المنتجات', en: 'Product question moderation' },
  'nav.admin.storeClosures': { ar: 'إغلاقات المتاجر', en: 'Store closures' },
  'nav.driver.availability': { ar: "إتاحتي", en: "My availability" },
  'nav.seller.announcements': { ar: "إعلانات متجري", en: "Store announcements" },
  'nav.admin.driverAvailability': { ar: "إتاحة السائقين", en: "Driver availability" },
  'nav.admin.sellerAnnouncements': { ar: "إعلانات المتاجر", en: "Store announcements" },
  'driver.availability.title': { ar: "إتاحتي للمهام", en: "My task availability" },
  'driver.availability.intro': { ar: "أعلن متاحاً أو غير متاح؛ غير المتاح السارية تمنع تعيين مهام جديدة ولا تمس مهامك القائمة، والمحافظة المفضلة معلومة للإدارة فقط. يصل الإدارة إشعار داخلي عند تغيّر إتاحتك ويصلك إشعار إن مُنع تعيينك وعند انتهاء مدة عدم إتاحتك.", en: "Declare available or unavailable; active unavailability blocks new assignments and never touches current tasks. Preferred governorate is information for admin only. Admin gets an in-app notice when your availability changes, and you get one if an assignment is blocked and when your unavailability ends." },
  'driver.availability.status': { ar: "الحالة", en: "Status" },
  'driver.availability.available': { ar: "متاح", en: "Available" },
  'driver.availability.unavailable': { ar: "غير متاح", en: "Unavailable" },
  'driver.availability.unknown': { ar: "غير معلنة", en: "Not declared" },
  'driver.availability.until': { ar: "غير متاح حتى (اختياري)", en: "Unavailable until (optional)" },
  'driver.availability.governorate': { ar: "محافظة مفضلة (رمز اختياري)", en: "Preferred governorate (optional code)" },
  'driver.availability.save': { ar: "حفظ الإتاحة", en: "Save availability" },
  'driver.availability.saved': { ar: "حُفظت إتاحتك.", en: "Availability saved." },
  'driver.availability.already': { ar: "إتاحتك كما هي أصلاً.", en: "Availability already set." },
  'driver.availability.loading': { ar: "جارٍ التحميل…", en: "Loading…" },
  'driver.availability.failed': { ar: "تعذر تحميل الإتاحة.", en: "Could not load availability." },
  'driver.availability.current': { ar: "حالتك الحالية", en: "Your current status" },
  'driver.availability.window': { ar: "نافذة توصيل العميل المفضلة", en: "Customer preferred delivery window" },
  'driver.availability.windowNote': { ar: "تفضيل عميل معلن لا وعد موعد مضمون", en: "Customer preference, not a guaranteed time promise" },
  'driver.issue.title': { ar: "بلاغ عائق توصيل للإدارة", en: "Report a delivery issue to admin" },
  'driver.parcelReceipt.title': { ar: "تأكيد استلام الطرود", en: "Confirm parcel receipt" },
  'driver.parcelReceipt.help': { ar: "بعد تسليم البائعين طرودهم أكّد عدد ما استلمته فعلاً؛ يُقارن بمجموع تسليماتهم واختلافه ينشئ مهمة تحقق للإدارة، وانتقال الاستلام يبقى خطوتك.", en: "After sellers hand over their parcels, confirm the count you actually received; it is compared with their handover total and a mismatch creates an admin checking task. Shipment pickup remains your step." },
  'driver.parcelReceipt.count': { ar: "عدد الطرود المستلمة", en: "Received parcel count" },
  'driver.parcelReceipt.submit': { ar: "تأكيد استلام الطرود", en: "Confirm parcel receipt" },
  'driver.parcelReceipt.done': { ar: "أُكّد استلام الطرود", en: "Parcel receipt confirmed" },
  'driver.parcelReceipt.mismatch': { ar: "اختلاف عدد عن مجموع تسليمات البائعين — أُنشئت مهمة تحقق للإدارة", en: "Count differs from the sellers handover total — an admin checking task was created" },
  'driver.meetingPoint.title': { ar: "نقطة لقاء العميل", en: "Customer meeting point" },
  'driver.customerReady.title': { ar: "العميل جاهز للقاء", en: "Customer is ready to meet" },
  'driver.handling.title': { ar: "تعليمات مناولة الطرود", en: "Parcel handling instructions" },
  'driver.handling.fragile': { ar: "قابل للكسر", en: "Fragile" },
  'driver.handling.keep_upright': { ar: "يبقى عمودياً", en: "Keep upright" },
  'driver.handling.cold_chain': { ar: "يحتاج تبريداً", en: "Cold chain" },
  'driver.handling.heavy': { ar: "ثقيل", en: "Heavy" },
  'driver.handling.no_stack': { ar: "لا تكديس فوقه", en: "Do not stack" },
  'driver.addressCorrection.title': { ar: "صحّح العميل عنوان التوصيل قبل الاستلام", en: "Customer corrected the delivery address before pickup" },
  'driver.waitRequest.title': { ar: "طلب العميل انتظاراً", en: "Customer wait request" },
  'driver.waitRequest.minutes': { ar: "دقائق — طلب لا وعد", en: "minutes — a request, not a promise" },
  'driver.prepDelay.title': { ar: "تأخير تجهيز متوقع من البائع", en: "Expected seller preparation delay" },
  'driver.prepDelay.minutes': { ar: "دقيقة تقريباً — تقدير لا وعد", en: "minutes approximately — an estimate, not a promise" },
  'driver.prepDelay.stock_check': { ar: "فحص مخزون", en: "Stock check" },
  'driver.prepDelay.supplier_wait': { ar: "انتظار مورّد", en: "Waiting for supplier" },
  'driver.prepDelay.staff_busy': { ar: "ازدحام تجهيز", en: "Preparation backlog" },
  'driver.prepDelay.power_outage': { ar: "انقطاع كهرباء", en: "Power outage" },
  'driver.prepDelay.other': { ar: "سبب آخر", en: "Other reason" },
  'driver.parcelDims.title': { ar: "وزن الطرود وأبعاد أكبر طرد", en: "Parcel weight and largest-parcel dimensions" },
  'driver.parcelDims.grams': { ar: "غرام", en: "g" },
  'driver.parcelDims.cm': { ar: "سم", en: "cm" },
  'driver.codChange.title': { ar: "نقد العميل والباقي المطلوب", en: "Customer cash and change needed" },
  'driver.codChange.tendered': { ar: "سيدفع العميل", en: "Customer will pay" },
  'driver.codChange.change': { ar: "الباقي الذي تحمله له", en: "Change to carry for them" },
  'driver.parcelSeal.title': { ar: "رمز ختم الطرود للتحقق عند التسليم", en: "Parcel seal code to verify at handover" },
  'driver.gift.hidePrices': { ar: "هدية: أخفِ الأسعار عن المستلم", en: "Gift: hide prices from the recipient" },
  'driver.arrivalEta.title': { ar: "إعلان الوصول المتوقع", en: "Announce arrival ETA" },
  'driver.arrivalEta.help': { ar: "أثناء الطريق أعلن دقائق وصولك المتوقعة ليستعد العميل؛ تقدير معلن لا وعد موعد وبلا تغيير حالة أو رسم.", en: "While on the way, announce your expected arrival minutes so the customer can get ready; a declared estimate, not a promise, with no status or fee change." },
  'driver.arrivalEta.minutes': { ar: "دقائق الوصول المتوقعة", en: "Expected arrival minutes" },
  'driver.arrivalEta.current': { ar: "آخر إعلان وصول", en: "Last arrival announcement" },
  'driver.arrivalEta.submit': { ar: "إعلان الوصول المتوقع", en: "Announce arrival ETA" },
  'driver.arrivalEta.done': { ar: "أُعلن الوصول المتوقع", en: "Arrival ETA announced" },
  'driver.contactChannel.title': { ar: "قناة التواصل المفضلة للعميل", en: "Customer preferred contact channel" },
  'driver.contactChannel.phone_call': { ar: "مكالمة هاتفية", en: "Phone call" },
  'driver.contactChannel.whatsapp': { ar: "واتساب", en: "WhatsApp" },
  'driver.contactChannel.sms': { ar: "رسالة SMS", en: "SMS" },
  'driver.contactChannel.in_app_only': { ar: "داخل التطبيق فقط", en: "In-app only" },
  'driver.contactAttempt.title': { ar: "تسجيل محاولة تواصل مع العميل", en: "Record a customer contact attempt" },
  'driver.contactAttempt.help': { ar: "أثناء الطريق أو عند الوصول سجّل نتيجة تواصلك؛ يصل للإدارة والعميل داخلياً بلا تغيير حالة الشحنة أو الرسم.", en: "While on the way or arrived, record your contact outcome; admin and customer see it in-app with no shipment or fee change." },
  'driver.contactAttempt.outcome': { ar: "نتيجة التواصل", en: "Contact outcome" },
  'driver.contactAttempt.no_answer': { ar: "لا رد", en: "No answer" },
  'driver.contactAttempt.busy': { ar: "مشغول", en: "Busy" },
  'driver.contactAttempt.unreachable': { ar: "غير متاح", en: "Unreachable" },
  'driver.contactAttempt.answered_coming': { ar: "ردّ: قادم للقاء", en: "Answered: coming to meet" },
  'driver.contactAttempt.answered_delayed': { ar: "ردّ: سيتأخر", en: "Answered: will be delayed" },
  'driver.contactAttempt.submit': { ar: "تسجيل محاولة التواصل", en: "Record contact attempt" },
  'driver.contactAttempt.done': { ar: "سُجّلت محاولة التواصل", en: "Contact attempt recorded" },
  'driver.contactAttempt.count': { ar: "محاولات التواصل المسجلة", en: "Recorded contact attempts" },
  'driver.contactAttempt.last': { ar: "آخر نتيجة", en: "Last outcome" },
  'driver.issue.help': { ar: "ينشئ مهمة تشغيل مرتبطة بالطلب دون تغيير حالة الشحنة أو النقد. لا تكتب رقم هاتف أو رابطاً.", en: "Creates an ops task linked to the order without changing shipment or cash. Do not write a phone number or link." },
  'driver.issue.category': { ar: "فئة العائق", en: "Issue category" },
  'driver.issue.customer_unreachable': { ar: "العميل لا يرد", en: "Customer unreachable" },
  'driver.issue.address_unclear': { ar: "العنوان غير واضح", en: "Address unclear" },
  'driver.issue.vehicle_issue': { ar: "عطل مركبة", en: "Vehicle issue" },
  'driver.issue.road_blocked': { ar: "الطريق مقطوع", en: "Road blocked" },
  'driver.issue.package_damaged': { ar: "الطرد تالف", en: "Package damaged" },
  'driver.issue.other': { ar: "عائق آخر", en: "Other issue" },
  'driver.issue.note': { ar: "ملاحظة اختيارية للإدارة (حتى 500 حرف)", en: "Optional note for admin (up to 500 chars)" },
  'driver.issue.submit': { ar: "إرسال البلاغ وإنشاء مهمة", en: "Send report and create task" },
  'driver.issue.done': { ar: "أُنشئت مهمة عائق التوصيل للإدارة", en: "Delivery issue task created for admin" },
  'driver.issue.invalid': { ar: "الملاحظة حتى 500 حرف وبلا HTML أو رابط أو رقم هاتف", en: "Note is up to 500 chars, no HTML, link or phone" },

  'invoices.title': { ar: 'الطلبات الفرعية والفواتير', en: 'Suborders & invoices' },
  'invoices.hint': {
    ar: 'طلب فرعي لكل بائع بلقطات مبالغه، وفاتورة واحدة لكل فرعي برقم متسلسل؛ التجريبي موسوم صراحة والتصحيح بإشعار دائن لا بتعديل الفاتورة.',
    en: 'One suborder per seller with amount snapshots and one invoice per suborder with a sequential number; demo records are explicitly labelled and corrections use credit notes.',
  },
  'invoices.suborders': { ar: 'الطلبات الفرعية', en: 'Suborders' },
  'invoices.list': { ar: 'الفواتير الصادرة', en: 'Issued invoices' },
  'referrals.title': { ar: 'برنامج الإحالات', en: 'Referral program' },
  'referrals.hint': {
    ar: 'رمز فريد ومشاركة واتساب وحالة مجملة بلا بيانات من أحلتهم؛ المكافأة نقاط داخل النظام فقط ومعطّلة أو تجريبية موسومة حتى قرار المالك.',
    en: 'Unique code, WhatsApp sharing, and aggregate status without referee data; reward is in-system points only, disabled or labeled demo until the owner decision.',
  },

  'pwa.offline.store': {
    ar: 'أنت دون اتصال الآن. تصفح آخر كتالوج عام محفوظ موسوماً بتوقيته، وإضافات المفضلة والسلة تُحفظ محلياً وتُزامَن عند عودة الاتصال. إتمام الطلب والدفع يتطلبان اتصالاً.',
    en: 'You are offline. Browse the last saved public catalog (labelled with its time); favorites and cart additions are kept locally and synced when you reconnect. Checkout and payment require a connection.',
  },
  'pwa.offline.seller': {
    ar: 'أنت دون اتصال الآن. لا نشر ولا تعديل سعر أو مخزون ولا تسوية دون اتصال؛ أي تعديل حساس يتطلب اتصالاً وحسماً خادمياً.',
    en: 'You are offline. No publishing, price or stock changes, or settlements offline; sensitive changes require a connection and server confirmation.',
  },
  'pwa.offline.driver': {
    ar: 'أنت دون اتصال الآن. مهامك وإثبات التسليم وتحصيل النقد تتطلب اتصالاً حتى لا يضيع أو يتكرر إجراء.',
    en: 'You are offline. Your tasks, delivery proof and cash collection require a connection so nothing is lost or duplicated.',
  },
  'pwa.offline.admin': {
    ar: 'أنت دون اتصال الآن. عمليات الإدارة الحساسة تتطلب اتصالاً وصلاحيات خادمية حاكمة؛ لا إجراء إداري يُنفذ دون اتصال.',
    en: 'You are offline. Sensitive admin operations require a connection and server-enforced permissions; no admin action runs offline.',
  },
  'pwa.updateAvailable': {
    ar: 'يتوفر إصدار جديد من {app}. حدّث عندما يناسبك؛ جلستك وبياناتك المحفوظة لا تُمسح بالتحديث.',
    en: 'A new version of {app} is available. Update when it suits you; your session and saved data are not cleared by updating.',
  },
  'pwa.updateNow': { ar: 'تحديث الآن', en: 'Update now' },
  'pwa.later': { ar: 'لاحقاً', en: 'Later' },
  'pwa.installPrompt': {
    ar: 'ثبّت {app} على شاشتك الرئيسية لفتحه كتطبيق ويب مستقل.',
    en: 'Install {app} on your home screen to open it as a standalone web app.',
  },
  'pwa.installTitle': { ar: 'تثبيت {app} على هاتفك:', en: 'Install {app} on your phone:' },
  'pwa.installButton': { ar: 'تثبيت التطبيق', en: 'Install app' },
  'pwa.notNow': { ar: 'ليس الآن', en: 'Not now' },
  'pwa.understoodNotNow': { ar: 'فهمت، ليس الآن', en: 'Got it, not now' },
  'pwa.steps.android-manual': {
    ar: 'على Android في Chrome: افتح قائمة المتصفح (⋮) ثم اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»، ثم أكّد التثبيت. إن لم يظهر الخيار فأعد تحميل الصفحة بعد ثوانٍ أو تحقق أن الرابط HTTPS.',
    en: 'On Android in Chrome: open the browser menu (⋮), choose “Install app” or “Add to Home screen”, then confirm. If the option does not appear, reload after a few seconds or check that the link is HTTPS.',
  },
  'pwa.steps.ios-manual': {
    ar: 'على iPhone/iPad في Safari: اضغط زر المشاركة ثم «إضافة إلى الشاشة الرئيسية» ثم «إضافة». حدود iOS: لا زر تثبيت تلقائي، وإشعارات Push والتخزين أضيق من Android وقد تُمسح بيانات الموقع عند عدم الاستخدام مدة طويلة.',
    en: 'On iPhone/iPad in Safari: tap Share, then “Add to Home Screen”, then “Add”. iOS limits: no automatic install button, push notifications and storage are narrower than Android, and site data may be cleared after long inactivity.',
  },
  'pwa.steps.generic-manual': {
    ar: 'من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية» إن توفرت. التثبيت الكامل يحتاج رابط HTTPS (أو localhost للتجربة المحلية).',
    en: 'From the browser menu choose “Install app” or “Add to Home screen” if available. Full installation needs an HTTPS link (or localhost for local testing).',
  },
  'pwa.steps.insecure': {
    ar: 'تنبيه: هذا الرابط ليس HTTPS، فالتثبيت الكامل والخدمة العاملة غير متاحين هنا. افتح المنصة من رابط HTTPS الرسمي عند توفره (أو localhost للتجربة المحلية فقط) ثم ثبّتها.',
    en: 'Note: this link is not HTTPS, so full installation and the service worker are unavailable here. Open the platform from the official HTTPS link when available (or localhost for local testing only), then install it.',
  },

  'offline.title': { ar: 'أنت دون اتصال الآن', en: 'You are offline now' },
  'offline.body.store': {
    ar: 'أنت دون اتصال الآن. تصفح آخر كتالوج عام محفوظ موسوماً بتوقيته، وإضافات المفضلة والسلة تُحفظ محلياً وتُزامَن عند عودة الاتصال. إتمام الطلب والدفع يتطلبان اتصالاً.',
    en: 'You are offline. Browse the last saved public catalog (labelled with its time); favorites and cart additions are kept locally and synced when you reconnect. Checkout and payment require a connection.',
  },
  'offline.body.seller': {
    ar: 'أنت دون اتصال الآن. لا نشر ولا تعديل سعر أو مخزون ولا تسوية دون اتصال؛ أي تعديل حساس يتطلب اتصالاً وحسماً خادمياً، ولا مسودات محلية محفوظة.',
    en: 'You are offline. No publishing, price or stock changes, or settlements offline; sensitive changes require a connection and server confirmation, and no local drafts are kept.',
  },
  'offline.body.driver': {
    ar: 'أنت دون اتصال الآن. مهامك وحالاتها وإثبات التسليم وتحصيل النقد تتطلب اتصالاً حتى لا يضيع أو يتكرر إجراء. تنبيه: تتبع الموقع في الخلفية باستمرار غير مضمون عبر PWA ولا ندّعيه.',
    en: 'You are offline. Your tasks, their states, delivery proof and cash collection require a connection so nothing is lost or duplicated. Note: continuous background location tracking is not guaranteed via PWA and is not claimed.',
  },
  'offline.body.admin': {
    ar: 'أنت دون اتصال الآن. عمليات الإدارة الحساسة تتطلب اتصالاً وصلاحيات خادمية حاكمة؛ لا إجراء إداري يُنفذ دون اتصال.',
    en: 'You are offline. Sensitive admin operations require a connection and server-enforced permissions; no admin action runs offline.',
  },
  'offline.stale': {
    ar: 'أي بيانات عامة تراها دون اتصال قديمة موسومة بتوقيت حفظها وتحذيرها، والأسعار والمخزون يُحسمان خادمياً عند عودة الاتصال وقبل أي إتمام.',
    en: 'Any public data you see offline is stale and labelled with its saved time and warning; prices and stock are confirmed by the server when you reconnect and before any checkout.',
  },
  'offline.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  // driver.app
  'driver.app.accept-or-reject-the-task': { ar: 'قبول المهمة أو رفضها', en: 'Accept or reject the task' },
  'driver.app.accept-task': { ar: 'قبول المهمة', en: 'Accept task' },
  'driver.app.accept-the-task-to-see-the-contact': { ar: 'اقبل المهمة لترى بيانات التواصل اللازمة للتوصيل، حدّث حالتك خطوة خطوة، حصّل النقد عند الاستلام، وأثبت التسليم برمز العميل. تسوية النقد تسجّلها الإدارة عند توريدك المبلغ.', en: 'Accept the task to see the contact details needed for delivery, update your status step by step, collect cash on delivery, and prove delivery with the customer code. Admin records cash settlement when you hand over the amount.' },
  'driver.app.active-tasks-you-accepted': { ar: 'مهام نشطة قبلتها', en: 'Active tasks you accepted' },
  'driver.app.all-statuses': { ar: 'كل الحالات', en: 'All statuses' },
  'driver.app.ask-the-customer-for-the-delivery-code': { ar: 'اطلب من العميل رمز التسليم الظاهر في تتبع طلبه؛ لا يظهر الرمز لك هنا أبداً. المحاولات الخاطئة', en: 'Ask the customer for the delivery code shown in their order tracking; the code never appears here for you. Wrong attempts' },
  'driver.app.assignment-note': { ar: 'ملاحظة التعيين:', en: 'Assignment note:' },
  'driver.app.back-to-tasks': { ar: 'عودة للمهام', en: 'Back to tasks' },
  'driver.app.cash-in-hand-awaiting-settlement-with-admin': { ar: 'نقد بيدك بانتظار التسوية مع الإدارة', en: 'Cash in hand awaiting settlement with admin' },
  'driver.app.cash-on-delivery': { ar: 'النقد عند الاستلام', en: 'Cash on delivery' },
  'driver.app.checking-your-session': { ar: 'جارٍ التحقق من الجلسة…', en: 'Checking your session…' },
  'driver.app.code-request-failed': { ar: 'فشل طلب الرمز', en: 'Code request failed' },
  'driver.app.collect': { ar: 'تحصيل:', en: 'Collect:' },
  'driver.app.collected': { ar: '· محصّل', en: '· Collected' },
  'driver.app.collected-2': { ar: '· حصّلت', en: '· Collected' },
  'driver.app.collected-amount-yer': { ar: 'المبلغ المحصّل (ريال)', en: 'Collected amount (YER)' },
  'driver.app.collected-from-customers': { ar: 'حصّلته من العملاء', en: 'Collected from customers' },
  'driver.app.collection-outcome': { ar: 'نتيجة التحصيل', en: 'Collection outcome' },
  'driver.app.collection-recorded': { ar: 'سُجّل التحصيل', en: 'Collection recorded' },
  'driver.app.confirm-delivery-with-code': { ar: 'تأكيد التسليم بالرمز', en: 'Confirm delivery with code' },
  'driver.app.contact-details-and-the-detailed-address-appear': { ar: 'بيانات التواصل والعنوان التفصيلي تظهر بعد قبولك المهمة وأثناء تنفيذها فقط، وتُخفى بعد انتهائها.', en: 'Contact details and the detailed address appear only after you accept the task and while you carry it out, and are hidden after it ends.' },
  'driver.app.could-not-load': { ar: 'تعذر التحميل', en: 'Could not load' },
  'driver.app.customer-and-address': { ar: 'العميل والعنوان', en: 'Customer and address' },
  'driver.app.customer-refused-payment': { ar: 'رفض العميل الدفع', en: 'Customer refused payment' },
  'driver.app.d': { ar: 'س', en: 'D' },
  'driver.app.delivered': { ar: 'سلّمتها', en: 'Delivered' },
  'driver.app.delivery-code-6-digits': { ar: 'رمز التسليم (6 أرقام)', en: 'Delivery code (6 digits)' },
  'driver.app.delivery-failure-reason': { ar: 'سبب تعذر التسليم:', en: 'Delivery failure reason:' },
  'driver.app.delivery-proof-with-the-customer-code': { ar: 'إثبات التسليم برمز العميل', en: 'Delivery proof with the customer code' },
  'driver.app.delivery-tasks-assigned-to-you': { ar: 'مهام التوصيل المعيّنة لك', en: 'Delivery tasks assigned to you' },
  'driver.app.delivery-will-not-complete-before-collecting-the': { ar: ' لن يكتمل التسليم قبل تحصيل المبلغ أو تسجيل سبب موثق للنقص.', en: ' Delivery will not complete before collecting the amount or recording a documented shortfall reason.' },
  'driver.app.demo-code-development-only-no-real-sms': { ar: 'رمز تجريبي (تطوير فقط — لا SMS حقيقي)', en: 'Demo code (development only — no real SMS)' },
  'driver.app.demo-delivery-provider': { ar: 'مزود توصيل تجريبي', en: 'Demo delivery provider' },
  'driver.app.demo-verification-code': { ar: 'رمز تحقق تجريبي', en: 'Demo verification code' },
  'driver.app.documented-shortfall-reason': { ar: ' · سبب النقص الموثق: {v0}', en: ' · Documented shortfall reason: {v0}' },
  'driver.app.done-successfully': { ar: 'تم بنجاح', en: 'Done successfully' },
  'driver.app.driver-app-yemen-market': { ar: 'واجهة السائق — متجر اليمن', en: 'Driver App — Yemen Market' },
  'driver.app.driver-sign-in': { ar: 'دخول السائق', en: 'Driver sign-in' },
  'driver.app.due': { ar: 'مستحق', en: 'Due' },
  'driver.app.due-2': { ar: 'المستحق', en: 'Due' },
  'driver.app.example-area-is-outside-my-range-today': { ar: 'مثال: المنطقة خارج نطاقي اليوم', en: 'Example: area is outside my range today' },
  'driver.app.example-customer-does-not-answer-calls': { ar: 'مثال: العميل لا يرد على الاتصال', en: 'Example: customer does not answer calls' },
  'driver.app.example-customer-paid-partly-and-promised-the': { ar: 'مثال: العميل دفع جزئياً ووعد بالباقي', en: 'Example: customer paid partly and promised the rest' },
  'driver.app.full': { ar: 'كامل —', en: 'Full —' },
  'driver.app.in-hand': { ar: 'بيدك', en: 'In hand' },
  'driver.app.in-your-hand-now-awaiting-handover': { ar: 'بيدك الآن بانتظار التوريد', en: 'In your hand now, awaiting handover' },
  'driver.app.my-account-is-deactivated-or-pending-deletion': { ar: 'حسابي معطّل أو بانتظار حذف وأريد إعادة تفعيله وإلغاء الحذف', en: 'My account is deactivated or pending deletion and I want to reactivate it and cancel the deletion' },
  'driver.app.my-cash-and-settlement': { ar: 'نقدي وتسويتي', en: 'My cash and settlement' },
  'driver.app.my-cash-shipments': { ar: 'شحناتي النقدية', en: 'My cash shipments' },
  'driver.app.no-active-tasks-now-they-will-appear': { ar: 'لا مهام نشطة الآن؛ ستظهر هنا فور تعيين الإدارة مهمة لك.', en: 'No active tasks now; they will appear here as soon as admin assigns you a task.' },
  'driver.app.no-cash-collection': { ar: 'لا تحصيل نقدي', en: 'No cash collection' },
  'driver.app.no-cash-shipments-yet': { ar: 'لا شحنات نقدية بعد.', en: 'No cash shipments yet.' },
  'driver.app.no-real-sms-sending-yet-in-development': { ar: 'لا إرسال SMS حقيقي بعد؛ في وضع التطوير يظهر الرمز التجريبي هنا موسوماً بوضوح. هذه الواجهة للسائقين فقط، وغير السائق يُرفض وتُبطل جلسته.', en: 'No real SMS sending yet; in development the demo code appears here clearly labelled. This app is for drivers only; a non-driver is rejected and their session revoked.' },
  'driver.app.no-shipments-assigned-to-you-with-this': { ar: 'لا شحنات معيّنة لك بهذا الفلتر.', en: 'No shipments assigned to you with this filter.' },
  'driver.app.notes': { ar: 'ملاحظات:', en: 'Notes:' },
  'driver.app.of': { ar: 'من', en: 'of' },
  'driver.app.open-task': { ar: 'فتح المهمة', en: 'Open task' },
  'driver.app.operation-failed': { ar: 'فشلت العملية', en: 'Operation failed' },
  'driver.app.order-contents': { ar: 'محتويات الطلب', en: 'Order contents' },
  'driver.app.outstanding-of': { ar: 'متبقٍ من', en: 'outstanding of' },
  'driver.app.outstanding-with-customer': { ar: '· متبقٍ عند العميل', en: '· Outstanding with customer' },
  'driver.app.outstanding-with-customers': { ar: 'متبقٍ عند العملاء', en: 'Outstanding with customers' },
  'driver.app.partial-with-documented-reason': { ar: 'جزئي بسبب موثق', en: 'Partial with documented reason' },
  'driver.app.reason-required-for-delivery-failure-or-return': { ar: 'سبب (إلزامي عند تعذر التسليم أو الإرجاع)', en: 'Reason (required for delivery failure or return)' },
  'driver.app.record-cash-collection': { ar: 'تسجيل تحصيل النقد', en: 'Record cash collection' },
  'driver.app.record-collection': { ar: 'تسجيل التحصيل', en: 'Record collection' },
  'driver.app.reject-task-with-reason': { ar: 'رفض المهمة بسبب', en: 'Reject task with reason' },
  'driver.app.rejection-reason-required': { ar: 'سبب الرفض (إلزامي)', en: 'Rejection reason (required)' },
  'driver.app.request-a-new-code': { ar: 'إعادة طلب الرمز', en: 'Request a new code' },
  'driver.app.request-verification-code': { ar: 'طلب رمز التحقق', en: 'Request verification code' },
  'driver.app.settled': { ar: '· مسوّى', en: '· Settled' },
  'driver.app.settled-with-admin': { ar: 'سوّيته مع الإدارة', en: 'Settled with admin' },
  'driver.app.settled-with-admin-2': { ar: 'سوّيت مع الإدارة', en: 'Settled with admin' },
  'driver.app.settlement-is-an-admin-only-action-when': { ar: 'التسوية إجراء إدارة فقط عند استلامها النقد منك؛ لا يمكنك تأكيدها من هنا.', en: 'Settlement is an admin-only action when they receive the cash from you; you cannot confirm it here.' },
  'driver.app.shipment-status': { ar: 'حالة الشحنة', en: 'Shipment status' },
  'driver.app.shortfall-reason': { ar: ' · سبب النقص: {v0}', en: ' · Shortfall reason: {v0}' },
  'driver.app.shortfall-refusal-reason-required-and-documented': { ar: 'سبب النقص/الرفض (إلزامي وموثق)', en: 'Shortfall/refusal reason (required and documented)' },
  'driver.app.sign-in': { ar: 'دخول', en: 'Sign in' },
  'driver.app.sign-in-failed': { ar: 'فشل تسجيل الدخول', en: 'Sign-in failed' },
  'driver.app.still-to-collect-from-customers': { ar: 'متبقٍ تحصيله من العملاء', en: 'Still to collect from customers' },
  'driver.app.task': { ar: 'مهمة', en: 'Task' },
  'driver.app.tasks-awaiting-your-acceptance': { ar: 'مهام بانتظار قبولك', en: 'Tasks awaiting your acceptance' },
  'driver.app.then-it-locks': { ar: 'ثم يُقفل.', en: 'then it locks.' },
  'driver.app.this-order-is-paid-by-approved-manual': { ar: 'الطلب مدفوع بتحويل يدوي معتمد؛ لا تحصّل نقداً من العميل.', en: 'This order is paid by approved manual transfer; do not collect cash from the customer.' },
  'driver.app.total-due-to-collect': { ar: 'إجمالي المستحق تحصيله', en: 'Total due to collect' },
  'driver.app.update-delivery-status': { ar: 'تحديث حالة التوصيل', en: 'Update delivery status' },
  'driver.app.verification-code': { ar: 'رمز التحقق', en: 'Verification code' },
  'driver.app.verification-code-requested': { ar: 'طُلب رمز التحقق', en: 'Verification code requested' },
  'driver.app.welcome-to-the-driver-app': { ar: 'أهلاً بك في واجهة السائق', en: 'Welcome to the Driver App' },
  'driver.app.yemen-market-driver-app-your-data-and': { ar: 'واجهة سائق متجر اليمن — بياناتك ومهامك وحدك، وبيانات العميل بقدر ما يلزم التوصيل فقط.', en: 'Yemen Market Driver App — your data and tasks only, and customer data only as needed for delivery.' },
  'driver.app.you-are-signed-out-and-the-session': { ar: 'سُجّل خروجك وأُبطلت الجلسة', en: 'You are signed out and the session was revoked' },
  'driver.app.your-assigned-tasks-delivery-statuses-cash-on': { ar: 'مهامك المعيّنة، حالات التوصيل، تحصيل النقد عند الاستلام، وإثبات التسليم برمز العميل.', en: 'Your assigned tasks, delivery statuses, cash-on-delivery collection, and delivery proof with the customer code.' },
  'driver.app.your-rejection-reason': { ar: 'سبب رفضك:', en: 'Your rejection reason:' },
  'driver.app.your-yemeni-phone-number': { ar: 'رقم هاتفك اليمني', en: 'Your Yemeni phone number' },

  // driver.common
  'driver.common.app-name': { ar: 'سائق اليمن', en: 'Yemen Driver' },
  'driver.common.content-arabic-note': { ar: 'ملاحظة: نص المحتوى والسياسات يبقى بالعربية حتى اعتماد ترجمة نهائية بعد المراجعة القانونية وقرار صاحب المشروع.', en: 'Note: content and policy text remains in Arabic until a final translation is approved after legal review and the project owner decision.' },
  'driver.common.data-arabic-note': { ar: 'أسماء المنتجات والبائعين والبيانات ورسائل الخادم تبقى كما هي بالعربية.', en: 'Product and seller names, data and server messages remain as they are in Arabic.' },
  'driver.common.meta-description': { ar: 'واجهة سائق متجر اليمن: مهام التوصيل المعيّنة، تحصيل النقد عند الاستلام، إثبات التسليم برمز العميل، وحالة التسوية مع الإدارة.', en: 'Yemen Market driver app: assigned delivery tasks, cash-on-delivery collection, delivery proof with the customer code, and settlement status with admin.' },
  'driver.common.meta-template': { ar: '%s | واجهة السائق', en: '%s | Driver App' },
  'driver.common.offline-title': { ar: 'دون اتصال — واجهة السائق', en: 'Offline — Driver App' },
  'driver.common.meta-title': { ar: 'واجهة السائق — متجر اليمن', en: 'Driver App — Yemen Market' },

  // driver.content
  'driver.content.agree': { ar: 'موافق', en: 'Agree' },
  'driver.content.agree-to-the-current-version-of-the': { ar: '⚠️ وافق على الإصدار الحالي من الشروط والخصوصية قبل إتمام الطلب؛ الخادم يمنع الإتمام دونها.', en: '⚠️ Agree to the current version of the terms and privacy policy before checkout; the server blocks checkout without it.' },
  'driver.content.agreed': { ar: '✅ موافق', en: '✅ Agreed' },
  'driver.content.back-to-home': { ar: 'عودة للرئيسية', en: 'Back to home' },
  'driver.content.content-not-published-yet': { ar: 'محتوى غير منشور بعد', en: 'Content not published yet' },
  'driver.content.content-policy-links': { ar: 'روابط المحتوى والسياسات', en: 'Content & policy links' },
  'driver.content.could-not-load-content': { ar: 'تعذّر تحميل المحتوى', en: 'Could not load content' },
  'driver.content.could-not-load-faqs': { ar: 'تعذّر تحميل الأسئلة الشائعة', en: 'Could not load FAQs' },
  'driver.content.could-not-load-your-consents': { ar: 'تعذّر تحميل موافقاتك', en: 'Could not load your consents' },
  'driver.content.could-not-record-consent': { ar: 'تعذّرت الموافقة', en: 'Could not record consent' },
  'driver.content.could-not-withdraw-it': { ar: 'تعذّر الإلغاء', en: 'Could not withdraw it' },
  'driver.content.demo': { ar: ' (تجريبي)', en: ' (demo)' },
  'driver.content.direct-link-to-the-question': { ar: 'رابط مباشر للسؤال', en: 'Direct link to the question' },
  'driver.content.draft-legal-review': { ar: 'مسودة — مراجعة قانونية', en: 'Draft — legal review' },
  'driver.content.frequently-asked-questions': { ar: 'الأسئلة الشائعة', en: 'Frequently asked questions' },
  'driver.content.i-agree-to-version': { ar: 'أوافق على الإصدار', en: 'I agree to version' },
  'driver.content.labelled-demo-content': { ar: 'محتوى تجريبي موسوم', en: 'Labelled demo content' },
  'driver.content.labelled-demo-content-before-the-real-launch': { ar: 'محتوى تجريبي موسوم قبل الإطلاق الحقيقي', en: 'Labelled demo content before the real launch' },
  'driver.content.learn-more': { ar: 'اعرف المزيد', en: 'Learn more' },
  'driver.content.loading-terms-and-consents': { ar: 'جارٍ تحميل الشروط والموافقات…', en: 'Loading terms and consents…' },
  'driver.content.marketing-consent': { ar: 'موافقة التسويق', en: 'Marketing consent' },
  'driver.content.marketing-consent-is-optional-and-does-not': { ar: 'موافقة التسويق اختيارية ولا تمنع الطلب، ويمكنك إلغاؤها أي وقت. تُحفظ لقطة إصدار الشروط والخصوصية مع طلبك.', en: 'Marketing consent is optional and does not block ordering; you can withdraw it any time. A snapshot of the terms and privacy version is saved with your order.' },
  'driver.content.marketing-consent-withdrawn-you-will-not-receive': { ar: 'أُلغيت موافقة التسويق؛ لن تصلك رسائل تسويقية بناءً عليها', en: 'Marketing consent withdrawn; you will not receive marketing messages based on it' },
  'driver.content.privacy-policy': { ar: 'سياسة الخصوصية', en: 'Privacy policy' },
  'driver.content.published': { ar: ' · نُشر {v0}', en: ' · Published {v0}' },
  'driver.content.read-the-text': { ar: 'اقرأ النص', en: 'Read the text' },
  'driver.content.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  'driver.content.store-announcements': { ar: 'إعلانات المتجر', en: 'Store announcements' },
  'driver.content.terms-conditions': { ar: 'الشروط والأحكام', en: 'Terms & conditions' },
  'driver.content.terms-privacy-marketing-consent': { ar: 'الشروط والخصوصية وموافقة التسويق', en: 'Terms, privacy & marketing consent' },
  'driver.content.this-content-is-not-published-yet-or': { ar: 'هذا المحتوى غير منشور بعد أو مسودة تحتاج مراجعة قانونية وقرار صاحب المشروع.', en: 'This content is not published yet, or is a draft needing legal review and the project owner\'s decision.' },
  'driver.content.this-policy-is-a-draft-needing-legal': { ar: 'هذه السياسة مسودة تحتاج مراجعة قانونية وقرار صاحب المشروع قبل النشر؛ لا نص قانوني نهائي منشور بعد ولا تُلزمك أي مسودة.', en: 'This policy is a draft needing legal review and the project owner\'s decision before publishing; no final legal text is published yet and no draft binds you.' },
  'driver.content.version': { ar: '— إصدار', en: '— version' },
  'driver.content.version-2': { ar: 'إصدار', en: 'Version' },
  'driver.content.withdraw-marketing-consent': { ar: 'إلغاء موافقة التسويق', en: 'Withdraw marketing consent' },
  'driver.content.your-consent-to-version-was-recorded': { ar: 'سُجّلت موافقتك على {v0} إصدار {v1}', en: 'Your consent to {v0} version {v1} was recorded' },

  // driver.labels
  'driver.labels.a-clear-reason-is-required-at-least': { ar: 'السبب مطلوب ويجب أن يكون واضحاً (3 أحرف على الأقل)', en: 'A clear reason is required (at least 3 characters)' },
  'driver.labels.a-condition-note-is-required-for-damaged': { ar: 'ملاحظة الحالة إلزامية عند تلف التغليف أو النقص الظاهر أو أخرى', en: 'A condition note is required for damaged packaging, visible missing parts, or other' },
  'driver.labels.accepted': { ar: 'قبلتها', en: 'Accepted' },
  'driver.labels.active': { ar: 'نشط', en: 'Active' },
  'driver.labels.all-demo-real-separated': { ar: 'الكل (مفصول تجريبي/حقيقي)', en: 'All (demo/real separated)' },
  'driver.labels.an-unexpected-error-occurred-please-try-again': { ar: 'حدث خطأ غير متوقع، حاول مرة أخرى', en: 'An unexpected error occurred, please try again' },
  'driver.labels.approved-complete-to-issue-the-certificate': { ar: 'معتمدة — أكمل لإصدار الشهادة', en: 'Approved — complete to issue the certificate' },
  'driver.labels.approved-manual-transfer-no-cash-collection': { ar: 'تحويل يدوي معتمد — لا تحصيل نقدي', en: 'Approved manual transfer — no cash collection' },
  'driver.labels.arrived-at-customer': { ar: 'وصلت عند العميل', en: 'Arrived at customer' },
  'driver.labels.assigned-to-you': { ar: 'معيّنة لك', en: 'Assigned to you' },
  'driver.labels.assigned-to-you-awaiting-your-acceptance': { ar: 'معيّنة لك — بانتظار قبولك', en: 'Assigned to you — awaiting your acceptance' },
  'driver.labels.assignment-cancelled': { ar: 'تعيين ملغى', en: 'Assignment cancelled' },
  'driver.labels.awaiting-collection': { ar: 'بانتظار التحصيل', en: 'Awaiting collection' },
  'driver.labels.awaiting-your-acceptance': { ar: 'بانتظار قبولك', en: 'Awaiting your acceptance' },
  'driver.labels.banner': { ar: 'بنر', en: 'Banner' },
  'driver.labels.cancelled': { ar: 'ملغاة', en: 'Cancelled' },
  'driver.labels.cash-on-delivery': { ar: 'الدفع عند الاستلام', en: 'Cash on delivery' },
  'driver.labels.collect-the-pickup-fee-in-cash-from': { ar: 'حصّل رسم الاستلام نقداً من العميل ({v0}) وأكّد التحصيل', en: 'Collect the pickup fee in cash from the customer ({v0}) and confirm collection' },
  'driver.labels.collected-from-customer': { ar: 'استلمتها من العميل', en: 'Collected from customer' },
  'driver.labels.collection-amount-must-be-a-whole-number': { ar: 'مبلغ التحصيل يجب أن يكون عدداً صحيحاً بالريال', en: 'Collection amount must be a whole number of rials' },
  'driver.labels.collection-cannot-be-recorded-in-the-current': { ar: 'لا يُسجَّل التحصيل في حالة الشحنة الحالية', en: 'Collection cannot be recorded in the current shipment status' },
  'driver.labels.completed': { ar: 'مكتملة', en: 'Completed' },
  'driver.labels.completed-with-an-internal-certificate': { ar: 'مكتملة بشهادة داخلية', en: 'Completed with an internal certificate' },
  'driver.labels.confirm-the-external-condition-of-every-item': { ar: 'أكّد الحالة الخارجية لكل عنصر قبل الاستلام', en: 'Confirm the external condition of every item before pickup' },
  'driver.labels.customer-refused-payment': { ar: 'رفض العميل الدفع', en: 'Customer refused payment' },
  'driver.labels.deleted': { ar: 'محذوف', en: 'Deleted' },
  'driver.labels.delivered': { ar: 'سُلّمت', en: 'Delivered' },
  'driver.labels.delivery': { ar: 'توصيل', en: 'Delivery' },
  'driver.labels.delivery-failed': { ar: 'تعذر التسليم', en: 'Delivery failed' },
  'driver.labels.demo-mixed-only': { ar: 'تجريبي/مختلط فقط', en: 'Demo/mixed only' },
  'driver.labels.desktop': { ar: 'حاسوب', en: 'Desktop' },
  'driver.labels.disabled': { ar: 'معطّل', en: 'Disabled' },
  'driver.labels.draft-needing-legal-review-unpublished-and-does': { ar: 'مسودة تحتاج مراجعة قانونية — غير منشورة ولا تُلزمك بعد', en: 'Draft needing legal review — unpublished and does not bind you yet' },
  'driver.labels.expired': { ar: 'منتهٍ', en: 'Expired' },
  'driver.labels.failed': { ar: 'فشل', en: 'Failed' },
  'driver.labels.faq': { ar: 'سؤال شائع', en: 'FAQ' },
  'driver.labels.full-collection-must-equal-the-outstanding-due': { ar: 'التحصيل الكامل يجب أن يساوي المستحق المتبقي {v0}', en: 'Full collection must equal the outstanding due {v0}' },
  'driver.labels.fully-collected-awaiting-settlement': { ar: 'محصّل كاملاً، بانتظار التسوية', en: 'Fully collected, awaiting settlement' },
  'driver.labels.handed-to-inspection': { ar: 'سلّمتها للفحص', en: 'Handed to inspection' },
  'driver.labels.in-progress': { ar: 'قيد التقدم', en: 'In progress' },
  'driver.labels.in-progress-2': { ar: 'جارية', en: 'In progress' },
  'driver.labels.inspection-point': { ar: 'جهة الفحص', en: 'Inspection point' },
  'driver.labels.inventory': { ar: 'مخزون', en: 'Inventory' },
  'driver.labels.labelled-demo': { ar: 'تجريبي موسوم', en: 'Labelled demo' },
  'driver.labels.marketing-consent-optional': { ar: 'موافقة التسويق (اختيارية)', en: 'Marketing consent (optional)' },
  'driver.labels.mobile': { ar: 'جوال', en: 'Mobile' },
  'driver.labels.network': { ar: '· شبكة {v0}', en: '· network {v0}' },
  'driver.labels.no-collection-paid-by-transfer': { ar: 'لا تحصيل (مدفوع بتحويل)', en: 'No collection (paid by transfer)' },
  'driver.labels.not-started': { ar: 'لم تبدأ', en: 'Not started' },
  'driver.labels.not-started-yet': { ar: 'لم تبدأ بعد', en: 'Not started yet' },
  'driver.labels.on-the-way-to-customer': { ar: 'في الطريق للعميل', en: 'On the way to customer' },
  'driver.labels.on-your-way-to-the-customer': { ar: 'خرجت في الطريق للعميل', en: 'On your way to the customer' },
  'driver.labels.open': { ar: 'مفتوح', en: 'Open' },
  'driver.labels.orders': { ar: 'طلبات', en: 'Orders' },
  'driver.labels.other-condition-with-note': { ar: 'حالة أخرى (بملاحظة)', en: 'Other condition (with note)' },
  'driver.labels.page': { ar: 'صفحة', en: 'Page' },
  'driver.labels.partial-collection-must-be-greater-than-zero': { ar: 'التحصيل الجزئي يجب أن يكون أكبر من صفر وأقل من المستحق المتبقي', en: 'Partial collection must be greater than zero and less than the outstanding due' },
  'driver.labels.partly-collected': { ar: 'محصّل جزئياً', en: 'Partly collected' },
  'driver.labels.payment-money': { ar: 'دفع ومال', en: 'Payment & money' },
  'driver.labels.pending-deletion': { ar: 'بانتظار الحذف', en: 'Pending deletion' },
  'driver.labels.picked-up-from-seller': { ar: 'استلمتها من البائع', en: 'Picked up from seller' },
  'driver.labels.picked-up-the-order-from-the-seller': { ar: 'استلمت الطلب من البائع', en: 'Picked up the order from the seller' },
  'driver.labels.pickup-failed': { ar: 'تعذر الاستلام', en: 'Pickup failed' },
  'driver.labels.pickup-only-after-arriving-at-the-customer': { ar: 'الاستلام بعد الوصول عند العميل فقط', en: 'Pickup only after arriving at the customer' },
  'driver.labels.policy': { ar: 'سياسة', en: 'Policy' },
  'driver.labels.preparing': { ar: 'قيد التجهيز', en: 'Preparing' },
  'driver.labels.privacy-policy': { ar: 'سياسة الخصوصية', en: 'Privacy policy' },
  'driver.labels.ready-to-download': { ar: 'جاهز للتنزيل', en: 'Ready to download' },
  'driver.labels.real': { ar: 'حقيقي', en: 'Real' },
  'driver.labels.real-only': { ar: 'حقيقي فقط', en: 'Real only' },
  'driver.labels.reason-is-too-long-500-characters-maximum': { ar: 'السبب طويل جداً (500 حرف كحد أقصى)', en: 'Reason is too long (500 characters maximum)' },
  'driver.labels.refused-payment-is-recorded-with-a-zero': { ar: 'رفض الدفع يُسجَّل بمبلغ صفر', en: 'Refused payment is recorded with a zero amount' },
  'driver.labels.rejected': { ar: 'رفضتها', en: 'Rejected' },
  'driver.labels.resubmission-required': { ar: 'مطلوب إعادة تقديم', en: 'Resubmission required' },
  'driver.labels.returned-the-order-to-the-seller': { ar: 'أعدت الطلب للبائع', en: 'Returned the order to the seller' },
  'driver.labels.returned-to-seller': { ar: 'أُعيدت للبائع', en: 'Returned to seller' },
  'driver.labels.sealed-as-is': { ar: 'مغلّف كما هو', en: 'Sealed as-is' },
  'driver.labels.security': { ar: 'أمان', en: 'Security' },
  'driver.labels.seller': { ar: 'البائع', en: 'Seller' },
  'driver.labels.seller-store': { ar: 'بائع ومتجر', en: 'Seller & store' },
  'driver.labels.settled-with-admin': { ar: 'سوّيت مع الإدارة', en: 'Settled with admin' },
  'driver.labels.submitted-awaiting-admin-review': { ar: 'مقدّمة بانتظار مراجعة الإدارة', en: 'Submitted, awaiting admin review' },
  'driver.labels.support': { ar: 'دعم', en: 'Support' },
  'driver.labels.tablet': { ar: 'لوحي', en: 'Tablet' },
  'driver.labels.terms-conditions': { ar: 'الشروط والأحكام', en: 'Terms & conditions' },
  'driver.labels.the-6-digit-delivery-code-the-customer': { ar: 'رمز التسليم 6 أرقام يعطيك إياه العميل عند الاستلام', en: 'The 6-digit delivery code the customer gives you on receipt' },
  'driver.labels.the-6-digit-pickup-code-the-customer': { ar: 'رمز الاستلام 6 أرقام يعطيك إياه العميل من واجهته؛ لا يظهر لك هنا', en: 'The 6-digit pickup code the customer gives you from their app; it does not appear here' },
  'driver.labels.unknown-device': { ar: 'جهاز غير معروف', en: 'Unknown device' },
  'driver.labels.upload-at-least-one-evidence-photo-before': { ar: 'ارفع صورة دليل واحدة على الأقل قبل الاستلام', en: 'Upload at least one evidence photo before pickup' },
  'driver.labels.visible-missing-parts': { ar: 'نقص ظاهر في الأجزاء', en: 'Visible missing parts' },
  'driver.labels.visible-packaging-damage': { ar: 'تلف ظاهر في التغليف', en: 'Visible packaging damage' },
  'driver.labels.warehouse': { ar: 'المستودع', en: 'Warehouse' },
  'driver.labels.yer': { ar: '{v0} ر.ي', en: '{v0} YER' },
  'driver.labels.you-consented-to-version': { ar: 'وافقت على الإصدار {v0}', en: 'You consented to version {v0}' },
  'driver.labels.you-have-not-agreed-yet-optional': { ar: 'لم توافق بعد (اختياري)', en: 'You have not agreed yet (optional)' },
  'driver.labels.your-consent-to-version-is-required-before': { ar: 'موافقتك على الإصدار {v0} لازمة قبل إتمام الطلب', en: 'Your consent to version {v0} is required before checkout' },

  // driver.notifications
  'driver.notifications.a-dead-message-is-not-silently-deleted': { ar: '— الرسالة الميتة لا تُحذف صامتاً وإعادة محاولتها بسبب مدقّق.', en: '— a dead message is not silently deleted, and retrying it needs an audited reason.' },
  'driver.notifications.all': { ar: 'الكل', en: 'All' },
  'driver.notifications.all-marked-as-read': { ar: 'عُلّم الكل مقروءاً', en: 'All marked as read' },
  'driver.notifications.archive': { ar: 'أرشفة', en: 'Archive' },
  'driver.notifications.unarchiveAll': { ar: 'إلغاء أرشفة الكل', en: 'Unarchive all' },
  'driver.notifications.unarchivedAll': { ar: 'أُلغيت أرشفة إشعاراتك المؤرشفة', en: 'Your archived notifications were unarchived' },
  'driver.notifications.unarchiveAllNote': { ar: 'إلغاء أرشفة الكل يعيد إشعاراتك المؤرشفة الظاهرة (بفئة مختارة إن اخترتها) دون تغيير حالة قراءتها، وداخلي فقط بلا SMS.', en: 'Unarchive all restores your visible archived notifications (in the selected category if any) without changing their read state, in-app only with no SMS.' },
  'driver.notifications.deleteArchived': { ar: 'حذف المؤرشفة كلها', en: 'Delete all archived' },
  'driver.notifications.deleteArchivedNote': { ar: 'يحذف إشعاراتك المؤرشفة الظاهرة نهائياً (بفئة مختارة إن اخترتها)؛ غير المؤرشفة والمحتجَزة لا تُمسّ، وداخلي فقط بلا SMS.', en: 'Permanently deletes your visible archived notifications (in the selected category if any); unarchived and held ones are untouched, in-app only with no SMS.' },
  'driver.notifications.deleteArchivedConfirm': { ar: 'حذف إشعاراتك المؤرشفة نهائياً؟', en: 'Permanently delete your archived notifications?' },
  'driver.notifications.deletedArchived': { ar: 'حُذفت إشعاراتك المؤرشفة.', en: 'Your archived notifications were deleted.' },
  'driver.notifications.deleteOne': { ar: 'حذف الإشعار', en: 'Delete notification' },
  'driver.notifications.deleteOneNote': { ar: 'يحذف هذا الإشعار الظاهر وحده نهائياً؛ المحتجَز لا يُحذف حتى يظهر، وداخلي فقط بلا SMS.', en: 'Permanently deletes this visible notification only; held ones cannot be deleted until they appear, in-app only with no SMS.' },
  'driver.notifications.deleteOneConfirm': { ar: 'حذف هذا الإشعار نهائياً؟', en: 'Permanently delete this notification?' },
  'driver.notifications.deletedOne': { ar: 'حُذف الإشعار.', en: 'Notification deleted.' },
  'driver.notifications.archiveAll': { ar: 'أرشفة الكل', en: 'Archive all' },
  'driver.notifications.archivedAll': { ar: 'أُرشفت إشعاراتك الظاهرة', en: 'Your visible notifications were archived' },
  'driver.notifications.archiveAllNote': { ar: 'أرشفة الكل تؤرشف إشعاراتك الظاهرة مقروءة وغير مقروءة (بفئة مختارة إن اخترتها) دون تغيير حالة قراءتها، وداخلي فقط بلا SMS.', en: 'Archive all archives your visible notifications, read and unread (in the selected category if any) without changing their read state, in-app only with no SMS.' },
  'driver.notifications.archiveUnread': { ar: 'أرشفة غير المقروء', en: 'Archive unread' },
  'driver.notifications.archivedUnread': { ar: 'أُرشفت إشعاراتك غير المقروءة الظاهرة', en: 'Your visible unread notifications were archived' },
  'driver.notifications.archiveUnreadNote': { ar: 'أرشفة غير المقروء تؤرشف إشعاراتك الظاهرة غير المقروءة وحدها (بفئة مختارة إن اخترتها) وتبقي المقروءة ظاهرة، دون تغيير حالة قراءتها، وداخلي فقط بلا SMS.', en: 'Archive unread archives only your visible unread notifications (in the selected category if any) and keeps read ones visible, without changing their read state, in-app only with no SMS.' },
  'driver.notifications.unreadAll': { ar: 'تعليم الكل غير مقروء', en: 'Mark all as unread' },
  'driver.notifications.unreadAllDone': { ar: 'عُلّمت إشعاراتك الظاهرة غير مقروءة', en: 'Your visible notifications were marked as unread' },
  'driver.notifications.unreadAllNote': { ar: 'تعليم الكل غير مقروء يمسّ إشعاراتك الظاهرة غير المؤرشفة المقروءة (بفئة مختارة إن اخترتها) دون تغيير أرشفتها، والمؤرشف والمحتجَز لا يُمسّان، وداخلي فقط بلا SMS.', en: 'Mark all as unread affects your visible unarchived read notifications (in the selected category if any) without changing archiving; archived and held ones are untouched, in-app only with no SMS.' },
  'driver.notifications.archive-read': { ar: 'أرشفة المقروء', en: 'Archive read' },
  'driver.notifications.archived': { ar: 'المؤرشف', en: 'Archived' },
  'driver.notifications.attempts': { ar: 'محاولات', en: 'Attempts' },
  'driver.notifications.cannot-be-muted': { ar: ' (لا يُكتم)', en: ' (cannot be muted)' },
  'driver.notifications.checking-web-push-status-current-notifications-are': { ar: 'جارٍ فحص حالة إشعارات الويب… الإشعارات الحالية داخل التطبيق فقط.', en: 'Checking web-push status… Current notifications are in-app only.' },
  'driver.notifications.could-not-complete-it': { ar: 'تعذّر التنفيذ', en: 'Could not complete it' },
  'driver.notifications.could-not-complete-the-request': { ar: 'تعذّر تنفيذ الطلب', en: 'Could not complete the request' },
  'driver.notifications.could-not-load-notifications': { ar: 'تعذّر تحميل الإشعارات', en: 'Could not load notifications' },
  'driver.notifications.could-not-subscribe': { ar: 'تعذّر الاشتراك', en: 'Could not subscribe' },
  'driver.notifications.could-not-unsubscribe': { ar: 'تعذّر إلغاء الاشتراك', en: 'Could not unsubscribe' },
  'driver.notifications.critical': { ar: 'حرج', en: 'Critical' },
  'driver.notifications.daily': { ar: 'يومي', en: 'Daily' },
  'driver.notifications.daily-digest-for-non-critical-notifications': { ar: 'تجميع ملخص يومي لغير الحرج', en: 'Daily digest for non-critical notifications' },
  'driver.notifications.dead': { ar: '· ميت', en: '· Dead' },
  'driver.notifications.digest-hour': { ar: 'ساعة الملخص', en: 'Digest hour' },
  'driver.notifications.disabled': { ar: ' · معطّل', en: ' · disabled' },
  'driver.notifications.event-retry-queued': { ar: 'أُعيدت محاولة الحدث', en: 'Event retry queued' },
  'driver.notifications.in-system-only-no-real-sms-or': { ar: 'داخل النظام فقط — لا SMS ولا FCM حقيقي بعد', en: 'In-system only — no real SMS or FCM yet' },
  'driver.notifications.internal-notification-preferences': { ar: 'تفضيلات الإشعارات الداخلية', en: 'Internal notification preferences' },
  'driver.notifications.labelled-demo': { ar: ' · تجريبي موسوم', en: ' · labelled demo' },
  'driver.notifications.loading': { ar: 'جارٍ التحميل…', en: 'Loading…' },
  'driver.notifications.mark-all-as-read': { ar: 'تعليم الكل مقروءاً', en: 'Mark all as read' },
  'driver.notifications.mark-as-read': { ar: 'تعليم كمقروء', en: 'Mark as read' },
  'driver.notifications.marked-as-read': { ar: 'عُلّم مقروءاً', en: 'Marked as read' },
  'driver.notifications.marked-unread-again': { ar: 'أُعيد غير مقروء', en: 'Marked unread again' },
  'driver.notifications.muted': { ar: ' — مكتوم', en: ' — muted' },
  'driver.notifications.my-preferences': { ar: 'تفضيلاتي', en: 'My preferences' },
  'driver.notifications.new': { ar: 'جديد', en: 'New' },
  'driver.notifications.next': { ar: 'التالي', en: 'Next' },
  'driver.notifications.no-dead-messages': { ar: 'لا رسائل ميتة.', en: 'No dead messages.' },
  'driver.notifications.no-matching-notifications': { ar: 'لا إشعارات مطابقة.', en: 'No matching notifications.' },
  'driver.notifications.notification-archived': { ar: 'أُرشف الإشعار', en: 'Notification archived' },
  'driver.notifications.notification-center': { ar: 'مركز الإشعارات', en: 'Notification center' },
  'driver.notifications.notification-failures-outbox': { ar: 'فشل الإشعارات (Outbox)', en: 'Notification failures (Outbox)' },
  'driver.notifications.notification-preferences-saved': { ar: 'حُفظت تفضيلات الإشعارات', en: 'Notification preferences saved' },
  'driver.notifications.notification-templates': { ar: 'قوالب الإشعارات', en: 'Notification templates' },
  'driver.notifications.of': { ar: 'من', en: 'of' },
  'driver.notifications.off': { ar: 'إيقاف', en: 'Off' },
  'driver.notifications.open': { ar: 'فتح', en: 'Open' },
  'driver.notifications.page': { ar: 'صفحة', en: 'Page' },
  'driver.notifications.pending': { ar: 'بانتظار', en: 'Pending' },
  'driver.notifications.previous': { ar: 'السابق', en: 'Previous' },
  'driver.notifications.processed': { ar: '· معالَج', en: '· Processed' },
  'driver.notifications.quiet-hours-aden-time-defer-non-critical': { ar: 'هدوء ليلي (بتوقيت عدن) يؤجل غير الحرج', en: 'Quiet hours (Aden time) defer non-critical notifications' },
  'driver.notifications.read-ones-archived': { ar: 'أُرشف المقروء', en: 'Read ones archived' },
  'driver.notifications.retry': { ar: 'إعادة محاولة', en: 'Retry' },
  'driver.notifications.retry-reason': { ar: 'سبب إعادة المحاولة', en: 'Retry reason' },
  'driver.notifications.retry-reason-required': { ar: 'سبب إعادة المحاولة (إلزامي)', en: 'Retry reason (required)' },
  'driver.notifications.search-notifications': { ar: 'بحث في الإشعارات', en: 'Search notifications' },
  'driver.notifications.search-your-notifications': { ar: 'ابحث في إشعاراتك…', en: 'Search your notifications…' },
  'driver.notifications.security-cannot-be-muted': { ar: 'الأمان لا يُكتم', en: 'Security cannot be muted' },
  'driver.notifications.subscribe-this-device-preparation-no-sending-yet': { ar: 'اشترك بهذا الجهاز (تجهيز، بلا إرسال بعد)', en: 'Subscribe this device (preparation, no sending yet)' },
  'driver.notifications.subscription-not-available-yet-preparation-only': { ar: 'الاشتراك غير متاح بعد — تجهيز فقط', en: 'Subscription not available yet — preparation only' },
  'driver.notifications.text': { ar: '، ', en: ', ' },
  'driver.notifications.the-mute-and-quiet-hours-preferences-above': { ar: 'تفضيلات الكتم والهدوء الليلي أعلاه ستحكم أي إرسال مستقبلي، ولا SMS أو FCM حقيقي.', en: 'The mute and quiet-hours preferences above will govern any future sending; no real SMS or FCM.' },
  'driver.notifications.this-device-s-subscription-was-saved-as': { ar: 'حُفظ اشتراك هذا الجهاز تجهيزاً فقط؛ الإرسال غير مفعّل بعد.', en: 'This device\'s subscription was saved as preparation only; sending is not enabled yet.' },
  'driver.notifications.to': { ar: 'إلى', en: 'To' },
  'driver.notifications.unarchive': { ar: 'إلغاء الأرشفة', en: 'Unarchive' },
  'driver.notifications.unarchived': { ar: 'أُلغيت الأرشفة', en: 'Unarchived' },
  'driver.notifications.unread': { ar: 'غير مقروء', en: 'unread' },
  'driver.notifications.unread-only': { ar: 'غير المقروء فقط', en: 'Unread only' },
  'driver.notifications.unsubscribe-this-device': { ar: 'إلغاء اشتراك هذا الجهاز', en: 'Unsubscribe this device' },
  'driver.notifications.variables': { ar: ' · متغيرات: {v0}', en: ' · Variables: {v0}' },
  'driver.notifications.web-push-notifications': { ar: 'إشعارات الويب (Web Push)', en: 'Web push notifications' },
  'driver.notifications.web-push-subscription-for-this-device-was': { ar: 'أُلغي اشتراك إشعارات الويب لهذا الجهاز.', en: 'Web-push subscription for this device was cancelled.' },

  // driver.onboarding
  'driver.onboarding.admin-note': { ar: 'ملاحظة الإدارة:', en: 'Admin note:' },
  'driver.onboarding.and-expires': { ar: ' وتنتهي {v0}', en: ' and expires {v0}' },
  'driver.onboarding.announced-pass-mark': { ar: 'درجة النجاح المعلنة', en: 'Announced pass mark' },
  'driver.onboarding.answer-all-questions-before-submitting-the-quiz': { ar: 'أجب عن كل الأسئلة قبل إرسال الاختبار', en: 'Answer all questions before submitting the quiz' },
  'driver.onboarding.attempt': { ar: 'محاولة', en: 'Attempt' },
  'driver.onboarding.attempts-used': { ar: '%، المحاولات المستخدمة', en: '%, attempts used' },
  'driver.onboarding.best-score': { ar: ' أفضل درجة {v0}%.', en: ' Best score {v0}%.' },
  'driver.onboarding.complete-onboarding-and-issue-my-internal-certificate': { ar: 'إكمال التهيئة وإصدار شهادتي الداخلية', en: 'Complete onboarding and issue my internal certificate' },
  'driver.onboarding.completed': { ar: 'مكتمل', en: 'Completed' },
  'driver.onboarding.correct-answers-are-not-revealed': { ar: 'لا تُكشف الإجابات الصحيحة.', en: 'Correct answers are not revealed.' },
  'driver.onboarding.could-not-complete-the-action': { ar: 'تعذّر تنفيذ الإجراء', en: 'Could not complete the action' },
  'driver.onboarding.could-not-load-onboarding-and-training': { ar: 'تعذّر تحميل التهيئة والتدريب', en: 'Could not load onboarding and training' },
  'driver.onboarding.descriptive-document-submitted-for-admin-review': { ar: 'قُدّم المستند الوصفي لمراجعة الإدارة', en: 'Descriptive document submitted for admin review' },
  'driver.onboarding.descriptive-documents': { ar: 'المستندات الوصفية', en: 'Descriptive documents' },
  'driver.onboarding.document-description-in-text': { ar: 'وصف المستند نصياً', en: 'Document description in text' },
  'driver.onboarding.i-read-and-completed-the-lesson': { ar: 'قرأت الدرس وأكملته', en: 'I read and completed the lesson' },
  'driver.onboarding.issued': { ar: 'صدرت', en: 'Issued' },
  'driver.onboarding.labelled-demo': { ar: ' (تجريبي موسوم)', en: ' (labelled demo)' },
  'driver.onboarding.last-submission': { ar: 'آخر تقديم:', en: 'Last submission:' },
  'driver.onboarding.lesson-completed': { ar: 'أُكمل الدرس', en: 'Lesson completed' },
  'driver.onboarding.loading-onboarding-and-training': { ar: 'جارٍ تحميل التهيئة والتدريب…', en: 'Loading onboarding and training…' },
  'driver.onboarding.non-sensitive-external-reference-optional': { ar: 'مرجع خارجي غير حساس (اختياري)', en: 'Non-sensitive external reference (optional)' },
  'driver.onboarding.not-passed': { ar: 'غير ناجحة', en: 'not passed' },
  'driver.onboarding.of': { ar: 'من', en: 'of' },
  'driver.onboarding.on': { ar: ' في {v0}', en: ' on {v0}' },
  'driver.onboarding.onboarding-path-is-currently-disabled': { ar: 'مسار التهيئة معطّل حالياً', en: 'Onboarding path is currently disabled' },
  'driver.onboarding.onboarding-training': { ar: 'التهيئة والتدريب', en: 'Onboarding & training' },
  'driver.onboarding.optional': { ar: ' (اختياري)', en: ' (optional)' },
  'driver.onboarding.passed': { ar: 'ناجحة', en: 'passed' },
  'driver.onboarding.quiz-submitted-and-your-attempt-recorded': { ar: 'أُرسل الاختبار وسُجّلت محاولتك', en: 'Quiz submitted and your attempt recorded' },
  'driver.onboarding.rejection-reason': { ar: 'سبب الرفض:', en: 'Rejection reason:' },
  'driver.onboarding.remaining': { ar: '(المتبقية', en: '(remaining' },
  'driver.onboarding.required': { ar: ' (مطلوب)', en: ' (required)' },
  'driver.onboarding.resubmit-document': { ar: 'إعادة تقديم المستند', en: 'Resubmit document' },
  'driver.onboarding.resubmit-onboarding-to-admin': { ar: 'إعادة تقديم التهيئة للإدارة', en: 'Resubmit onboarding to admin' },
  'driver.onboarding.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  'driver.onboarding.short-quiz': { ar: 'الاختبار القصير', en: 'Short quiz' },
  'driver.onboarding.start-onboarding-and-training': { ar: 'ابدأ التهيئة والتدريب', en: 'Start onboarding and training' },
  'driver.onboarding.status': { ar: 'الحالة:', en: 'Status:' },
  'driver.onboarding.step-progress': { ar: ' — تقدم الخطوات {v0}%', en: ' — step progress {v0}%' },
  'driver.onboarding.submission-and-internal-certificate': { ar: 'التقديم والشهادة الداخلية', en: 'Submission and internal certificate' },
  'driver.onboarding.submit-descriptive-document': { ar: 'تقديم المستند الوصفي', en: 'Submit descriptive document' },
  'driver.onboarding.submit-onboarding-to-admin': { ar: 'تقديم التهيئة للإدارة', en: 'Submit onboarding to admin' },
  'driver.onboarding.submit-quiz': { ar: 'إرسال الاختبار', en: 'Submit quiz' },
  'driver.onboarding.text-description-and-non-sensitive-external-reference': { ar: 'وصف نصي ومرجع خارجي غير حساس فقط — لا ملفات ولا أرقام هوية أو جواز أو رخصة.', en: 'Text description and non-sensitive external reference only — no files and no ID, passport or licence numbers.' },
  'driver.onboarding.training-lessons': { ar: 'دروس التدريب', en: 'Training lessons' },
  'driver.onboarding.with-no-expiry-date': { ar: ' وبلا تاريخ انتهاء', en: ' with no expiry date' },
  'driver.onboarding.you-passed-the-quiz': { ar: 'اجتزت الاختبار.', en: 'You passed the quiz.' },
  'driver.onboarding.you-passed-with': { ar: 'نجحت بدرجة {v0}%', en: 'You passed with {v0}%' },
  'driver.onboarding.your-internal-certificate': { ar: 'شهادتك الداخلية:', en: 'Your internal certificate:' },
  'driver.onboarding.your-onboarding-is-awaiting-admin-review-their': { ar: 'تهيئتك بانتظار مراجعة الإدارة؛ ستظهر ملاحظتها هنا وعبر الإشعارات.', en: 'Your onboarding is awaiting admin review; their note will appear here and via notifications.' },
  'driver.onboarding.your-onboarding-is-complete-and-your-internal': { ar: 'اكتملت تهيئتك وصدرت شهادتك الداخلية', en: 'Your onboarding is complete and your internal certificate was issued' },
  'driver.onboarding.your-onboarding-started-complete-the-descriptive-documents': { ar: 'بدأت تهيئتك؛ أكمل المستندات الوصفية والدروس والاختبار', en: 'Your onboarding started; complete the descriptive documents, lessons and quiz' },
  'driver.onboarding.your-onboarding-was-submitted-for-admin-review': { ar: 'قُدّمت تهيئتك لمراجعة الإدارة', en: 'Your onboarding was submitted for admin review' },
  'driver.onboarding.your-score-is-below-the-pass-mark': { ar: 'درجتك {v0}% دون درجة النجاح؛ راجع الدروس وحاول مجدداً', en: 'Your score {v0}% is below the pass mark; review the lessons and try again' },

  // driver.reports
  'driver.reports.0-matching': { ar: '0 — متطابق', en: '0 — matching' },
  'driver.reports.a-file-with-no-sensitive-customer-data': { ar: 'ملف بلا بيانات عميل حساسة، بحد 1000 صف وحماية من حقن صيغ الجداول.', en: 'A file with no sensitive customer data, up to 1000 rows, protected against spreadsheet formula injection.' },
  'driver.reports.amount': { ar: 'المبلغ', en: 'Amount' },
  'driver.reports.apply-filters': { ar: 'تطبيق الفلاتر', en: 'Apply filters' },
  'driver.reports.area': { ar: 'المنطقة', en: 'Area' },
  'driver.reports.average-assignment-to-delivery': { ar: 'متوسط تعيين إلى تسليم', en: 'Average assignment to delivery' },
  'driver.reports.average-minutes': { ar: 'متوسط دقائق', en: 'Average minutes' },
  'driver.reports.bar-chart-of-collections-for-days-highest': { ar: 'رسم أعمدة تحصيل {v0} يوم، أعلاه {v1}', en: 'Bar chart of collections for {v0} days, highest {v1}' },
  'driver.reports.cash-settlement': { ar: 'تسوية النقد', en: 'Cash settlement' },
  'driver.reports.cod-shortfall-cod-overage': { ar: 'عجز COD / زيادة COD', en: 'COD shortfall / COD overage' },
  'driver.reports.collected': { ar: 'محصّل', en: 'Collected' },
  'driver.reports.collected-cod': { ar: 'حصّلته COD', en: 'Collected COD' },
  'driver.reports.collections': { ar: 'التحصيل', en: 'Collections' },
  'driver.reports.collections-2': { ar: 'تحصيل', en: 'collections' },
  'driver.reports.collections-3': { ar: 'عمليات', en: 'Collections' },
  'driver.reports.could-not-load-the-report': { ar: 'تعذّر تحميل التقرير', en: 'Could not load the report' },
  'driver.reports.counterpart': { ar: 'المقابل', en: 'Counterpart' },
  'driver.reports.daily': { ar: 'يومي', en: 'Daily' },
  'driver.reports.daily-collections-aden-time': { ar: 'التحصيل اليومي (عدن)', en: 'Daily collections (Aden time)' },
  'driver.reports.data-scope': { ar: 'نطاق البيانات', en: 'Data scope' },
  'driver.reports.data-type': { ar: 'نوع البيانات', en: 'Data type' },
  'driver.reports.day': { ar: 'اليوم', en: 'Day' },
  'driver.reports.delivered': { ar: 'سلّمتها', en: 'Delivered' },
  'driver.reports.delivered-2': { ar: 'سلّم', en: 'Delivered' },
  'driver.reports.delivery-failed-returned-cancelled': { ar: 'فشل توصيل / مرتجع / ملغي', en: 'Delivery failed / returned / cancelled' },
  'driver.reports.demo': { ar: 'تجريبي', en: 'Demo' },
  'driver.reports.demo-mixed': { ar: '· تجريبي/مختلط', en: '· demo/mixed' },
  'driver.reports.difference': { ar: 'الفرق', en: 'Difference' },
  'driver.reports.district-code-optional': { ar: 'رمز مديرية (اختياري)', en: 'District code (optional)' },
  'driver.reports.download-export': { ar: 'تنزيل التصدير', en: 'Download export' },
  'driver.reports.due': { ar: 'مستحق', en: 'Due' },
  'driver.reports.failed': { ar: 'تعثر', en: 'Failed' },
  'driver.reports.format': { ar: 'الصيغة', en: 'Format' },
  'driver.reports.from-date-aden': { ar: 'من تاريخ (عدن)', en: 'From date (Aden)' },
  'driver.reports.governorate-code-optional': { ar: 'رمز محافظة (اختياري)', en: 'Governorate code (optional)' },
  'driver.reports.in-hand-awaiting-handover': { ar: 'بيدك بانتظار التوريد', en: 'In hand awaiting handover' },
  'driver.reports.item': { ar: 'البند', en: 'Item' },
  'driver.reports.keyboard-horizontally-scrollable-table': { ar: 'جدول قابل للتمرير أفقياً بلوحة المفاتيح', en: 'Keyboard horizontally scrollable table' },
  'driver.reports.ledger-reconciliation': { ar: 'مطابقة الدفتر', en: 'Ledger reconciliation' },
  'driver.reports.loading-report': { ar: 'جارٍ تحميل التقرير', en: 'Loading report' },
  'driver.reports.manual-transfer-tasks-no-driver-cash': { ar: 'مهام تحويل يدوي (بلا نقد سائق)', en: 'Manual-transfer tasks (no driver cash)' },
  'driver.reports.matched': { ar: '— متطابقة', en: '— matched' },
  'driver.reports.minutes-median-from-deliveries': { ar: '{v0} دقيقة (وسيط {v1}، من {v2} تسليم)', en: '{v0} minutes (median {v1}, from {v2} deliveries)' },
  'driver.reports.monthly': { ar: 'شهري', en: 'Monthly' },
  'driver.reports.my-reports': { ar: 'تقاريري', en: 'My reports' },
  'driver.reports.my-task-and-cash-indicators': { ar: 'مؤشرات مهامي ونقدي', en: 'My task and cash indicators' },
  'driver.reports.no-collections-in-this-period-yet': { ar: 'لا تحصيل في الفترة بعد.', en: 'No collections in this period yet.' },
  'driver.reports.no-finished-tasks': { ar: 'لا مهام منتهية', en: 'No finished tasks' },
  'driver.reports.no-pickups': { ar: 'لا استلامات', en: 'No pickups' },
  'driver.reports.no-tasks': { ar: 'لا مهام.', en: 'No tasks.' },
  'driver.reports.no-tasks-in-this-period-and-scope': { ar: 'لا مهام في هذه الفترة والنطاق.', en: 'No tasks in this period and scope.' },
  'driver.reports.no-timestamped-deliveries-yet': { ar: 'لا تسليمات بطوابع بعد', en: 'No timestamped deliveries yet' },
  'driver.reports.only-your-tasks-collections-cash-settlement-and': { ar: 'مهامك وتحصيلك وتسوية نقدك واستلامات الإرجاع فقط، بفترة بتوقيت عدن وفصل تجريبي/حقيقي ومطابقة دفتر. الأداء الزمني من طوابع حالات الشحنة الفعلية — لا تتبع موقع ولا مسافة ولا سرعة.', en: 'Only your tasks, collections, cash settlement and return pickups, with an Aden-time period, demo/real separation and ledger reconciliation. Timing performance comes from actual shipment status timestamps — no location, distance or speed tracking.' },
  'driver.reports.order': { ar: 'الطلب', en: 'Order' },
  'driver.reports.outstanding-with-customers': { ar: 'متبقٍ عند العملاء', en: 'Outstanding with customers' },
  'driver.reports.pdf-summary': { ar: 'PDF ملخص', en: 'PDF summary' },
  'driver.reports.period-tasks': { ar: 'مهام الفترة', en: 'Period tasks' },
  'driver.reports.period-tasks-real': { ar: 'مهام الفترة (حقيقي', en: 'Period tasks (real' },
  'driver.reports.real': { ar: 'حقيقي', en: 'Real' },
  'driver.reports.rejected-an-assignment-received-after-another-driver': { ar: 'رفضت تعييناً / استلمت بعد سائق آخر', en: 'Rejected an assignment / received after another driver' },
  'driver.reports.report': { ar: 'التقرير', en: 'Report' },
  'driver.reports.report-collections-and-settlement-versus-the-ledger': { ar: 'تحصيل وتسوية التقرير مقابل الدفتر وفروقهما', en: 'Report collections and settlement versus the ledger and their differences' },
  'driver.reports.report-file-download-started': { ar: 'بدأ تنزيل ملف التقرير', en: 'Report file download started' },
  'driver.reports.report-filters': { ar: 'فلاتر التقرير', en: 'Report filters' },
  'driver.reports.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  'driver.reports.return-fees-due-collected-remaining': { ar: 'رسوم إرجاع: مستحقة / محصلة / متبقية', en: 'Return fees: due / collected / remaining' },
  'driver.reports.return-pickup-within-window': { ar: 'استلام إرجاع داخل النافذة', en: 'Return pickup within window' },
  'driver.reports.return-pickups': { ar: 'استلامات الإرجاع', en: 'Return pickups' },
  'driver.reports.return-pickups-all-collected-handed-to-inspection': { ar: 'استلامات إرجاع: كلها / استلمت / سلّمت للفحص / فشلت', en: 'Return pickups: all / collected / handed to inspection / failed' },
  'driver.reports.safe-export': { ar: 'تصدير آمن', en: 'Safe export' },
  'driver.reports.section': { ar: 'القسم', en: 'Section' },
  'driver.reports.settled': { ar: 'مسوّى', en: 'Settled' },
  'driver.reports.settled-with-admin': { ar: 'سوّيته مع الإدارة', en: 'Settled with admin' },
  'driver.reports.status': { ar: 'الحالة', en: 'Status' },
  'driver.reports.success-differences-and-areas': { ar: 'نجاح وفروقات ومناطق', en: 'Success, differences and areas' },
  'driver.reports.success-rate': { ar: 'نسبة نجاح', en: 'Success rate' },
  'driver.reports.tasks': { ar: 'المهام', en: 'Tasks' },
  'driver.reports.tasks-2': { ar: 'مهام', en: 'Tasks' },
  'driver.reports.text-alternative-to-the-chart-collections-per': { ar: 'بديل نصي للرسم: تحصيل كل يوم', en: 'Text alternative to the chart: collections per day' },
  'driver.reports.time-grouping': { ar: 'تجميع زمني', en: 'Time grouping' },
  'driver.reports.timing-performance-and-return-pickups': { ar: 'الأداء الزمني واستلامات الإرجاع', en: 'Timing performance and return pickups' },
  'driver.reports.to-date-aden': { ar: 'إلى تاريخ (عدن)', en: 'To date (Aden)' },
  'driver.reports.weekly-starts-saturday': { ar: 'أسبوعي (يبدأ السبت)', en: 'Weekly (starts Saturday)' },
  'driver.reports.whole-period': { ar: 'كل الفترة', en: 'Whole period' },
  'driver.reports.with-shown-differences': { ar: '— فيها فروق معروضة', en: '— with shown differences' },
  'driver.reports.your-account-is-a-labelled-demo': { ar: ' حسابك تجريبي موسوم.', en: ' Your account is a labelled demo.' },
  'driver.reports.your-tasks-by-order-snapshot-governorate-and': { ar: 'مهامك حسب محافظة ومديرية لقطة الطلب', en: 'Your tasks by order-snapshot governorate and district' },
  'driver.reports.your-tasks-without-sensitive-customer-data': { ar: 'مهامك بلا بيانات عميل حساسة', en: 'Your tasks without sensitive customer data' },

  // driver.returns
  'driver.returns.accept-or-reject-the-task': { ar: 'قبول المهمة أو رفضها', en: 'Accept or reject the task' },
  'driver.returns.accept-pickup-task': { ar: 'قبول مهمة الاستلام', en: 'Accept pickup task' },
  'driver.returns.accepted-the-pickup-task': { ar: 'قبلت مهمة الاستلام', en: 'Accepted the pickup task' },
  'driver.returns.arrived-at-customer': { ar: 'وصلت عند العميل', en: 'Arrived at customer' },
  'driver.returns.ask-the-customer-for-the-pickup-code': { ar: 'اطلب رمز الاستلام من العميل في واجهته؛ لا يظهر الرمز لك هنا أبداً، والمحاولات الخاطئة محدودة ومدققة.', en: 'Ask the customer for the pickup code from their app; the code never appears here for you, and wrong attempts are limited and audited.' },
  'driver.returns.attempt': { ar: 'محاولة', en: 'Attempt' },
  'driver.returns.back-to-tasks': { ar: 'عودة للمهام', en: 'Back to tasks' },
  'driver.returns.checked-evidence-photo': { ar: 'صورة دليل مفحوصة (', en: 'Checked evidence photo (' },
  'driver.returns.choose-the-external-condition': { ar: 'اختر الحالة الخارجية…', en: 'Choose the external condition…' },
  'driver.returns.collect-pickup-fee-in-cash': { ar: 'تحصيل رسم استلام نقداً:', en: 'Collect pickup fee in cash:' },
  'driver.returns.collected-the-return-from-the-customer': { ar: 'استلمت الإرجاع من العميل', en: 'Collected the return from the customer' },
  'driver.returns.confirm-handover-to-inspection': { ar: 'تأكيد التسليم للفحص', en: 'Confirm handover to inspection' },
  'driver.returns.confirm-pickup-with-code': { ar: 'تأكيد الاستلام بالرمز', en: 'Confirm pickup with code' },
  'driver.returns.contact-details-and-the-detailed-address-appear': { ar: 'بيانات التواصل والعنوان التفصيلي تظهر بعد قبولك المهمة وأثناء تنفيذها فقط، وتُخفى بعد انتهائها.', en: 'Contact details and the detailed address appear only after you accept the task and while you carry it out, and are hidden after it ends.' },
  'driver.returns.could-not-complete-it': { ar: 'تعذّر التنفيذ', en: 'Could not complete it' },
  'driver.returns.could-not-load-pickup-tasks': { ar: 'تعذّر تحميل مهام الاستلام', en: 'Could not load pickup tasks' },
  'driver.returns.customer-and-address': { ar: 'العميل والعنوان', en: 'Customer and address' },
  'driver.returns.deducted-from-the-customer-refund': { ar: 'يُخصم من استرداد العميل', en: 'Deducted from the customer refund' },
  'driver.returns.done-successfully': { ar: 'تم بنجاح', en: 'Done successfully' },
  'driver.returns.driver': { ar: 'سائق', en: 'Driver' },
  'driver.returns.due-from-the-customer-in-cash-at': { ar: 'على العميل نقداً عند الاستلام:', en: 'Due from the customer in cash at pickup:' },
  'driver.returns.evidence-photo-uploaded-and-checked': { ar: 'رُفعت صورة الدليل وفُحصت', en: 'Evidence photo uploaded and checked' },
  'driver.returns.example-customer-is-not-there-and-does': { ar: 'مثال: العميل غير موجود ولا يرد', en: 'Example: customer is not there and does not answer' },
  'driver.returns.external-condition': { ar: 'الحالة الخارجية:', en: 'External condition:' },
  'driver.returns.external-condition-of-each-item': { ar: 'الحالة الخارجية لكل عنصر', en: 'External condition of each item' },
  'driver.returns.failure-reason': { ar: 'سبب التعذر:', en: 'Failure reason:' },
  'driver.returns.failure-reason-required-admin-reschedules-or-reassigns': { ar: 'سبب التعذر (إلزامي — تعيد الإدارة الجدولة أو التعيين)', en: 'Failure reason (required — admin reschedules or reassigns)' },
  'driver.returns.hand-it-to-admin-afterwards-and-finance': { ar: '— تورّده للإدارة بعدها وتسجّله المالية.', en: '— hand it to admin afterwards and finance records it.' },
  'driver.returns.hand-the-return-to-inspection': { ar: 'تسليم الإرجاع للفحص', en: 'Hand the return to inspection' },
  'driver.returns.handed-the-return-to-inspection': { ar: 'سلّمت الإرجاع لجهة الفحص', en: 'Handed the return to inspection' },
  'driver.returns.handover-destination': { ar: 'جهة التسليم', en: 'Handover destination' },
  'driver.returns.handover-note-optional': { ar: 'ملاحظة تسليم (اختيارية)', en: 'Handover note (optional)' },
  'driver.returns.i-collected-the-full-pickup-fee-in': { ar: 'حصّلت رسم الاستلام نقداً كاملاً (', en: 'I collected the full pickup fee in cash (' },
  'driver.returns.inspection-point': { ar: 'جهة الفحص', en: 'Inspection point' },
  'driver.returns.inspection-stock-and-refund-are-separate-later': { ar: '؛ الفحص والمخزون والاسترداد خطوات لاحقة منفصلة.', en: '; inspection, stock and refund are separate later steps.' },
  'driver.returns.is-not-collected-from-you-in-cash': { ar: 'لا يُحصَّل منك نقداً (', en: 'is not collected from you in cash (' },
  'driver.returns.no-pickup-fee-on-this-return-free': { ar: 'لا رسم استلام على هذا الإرجاع (مجاني بلقطة الطلب).', en: 'No pickup fee on this return (free per the order snapshot).' },
  'driver.returns.no-return-pickup-tasks-assigned-to-you': { ar: 'لا مهام استلام إرجاع معيّنة لك الآن.', en: 'No return pickup tasks assigned to you now.' },
  'driver.returns.note-required-for-damage-missing-other': { ar: 'ملاحظة (إلزامية عند التلف/النقص/أخرى)', en: 'Note (required for damage/missing/other)' },
  'driver.returns.notes': { ar: 'ملاحظات:', en: 'Notes:' },
  'driver.returns.on-the-platform': { ar: 'على المنصة', en: 'On the platform' },
  'driver.returns.on-the-seller': { ar: 'على البائع', en: 'On the seller' },
  'driver.returns.on-your-way-to-the-customer': { ar: 'خرجت في الطريق للعميل', en: 'On your way to the customer' },
  'driver.returns.open-pickup-task': { ar: 'فتح مهمة الاستلام', en: 'Open pickup task' },
  'driver.returns.photograph-the-items-as-you-received-them': { ar: 'صوّر العناصر كما استلمتها؛ تُفحص الصورة وتُزال بيانات EXIF ولا تُعرض إلا برابط موقّع قصير.', en: 'Photograph the items as you received them; the photo is checked, EXIF data is removed, and it is shown only via a short signed link.' },
  'driver.returns.picking-up-returns-from-customers': { ar: 'استلام الإرجاعات من العملاء', en: 'Picking up returns from customers' },
  'driver.returns.pickup-code-6-digits': { ar: 'رمز الاستلام (6 أرقام)', en: 'Pickup code (6 digits)' },
  'driver.returns.pickup-evidence-photos-private-signed-links-only': { ar: 'صور أدلة الاستلام (خاصة — روابط موقّعة فقط)', en: 'Pickup evidence photos (private — signed links only)' },
  'driver.returns.pickup-failed': { ar: 'تعذر الاستلام', en: 'Pickup failed' },
  'driver.returns.pickup-failure-recorded-with-a-documented-reason': { ar: 'سُجّل تعذر الاستلام بسبب موثق', en: 'Pickup failure recorded with a documented reason' },
  'driver.returns.pickup-fee': { ar: 'رسم الاستلام', en: 'Pickup fee' },
  'driver.returns.pickup-proof-with-the-customer-code': { ar: 'إثبات الاستلام برمز العميل', en: 'Pickup proof with the customer code' },
  'driver.returns.pickup-tasks-are-separate-from-order-delivery': { ar: 'مهام استلام منفصلة عن توصيل الطلبات: اقبل المهمة لترى بيانات العميل بقدر الاستلام، احضر في النافذة الزمنية، صوّر الحالة الخارجية، واطلب رمز الاستلام من العميل نفسه.', en: 'Pickup tasks are separate from order delivery: accept the task to see customer details only as needed for pickup, arrive within the time window, photograph the external condition, and ask the customer themselves for the pickup code.' },
  'driver.returns.pickup-window': { ar: 'نافذة الاستلام:', en: 'Pickup window:' },
  'driver.returns.record-failure': { ar: 'تسجيل التعذر', en: 'Record failure' },
  'driver.returns.reject-with-reason': { ar: 'رفض بسبب', en: 'Reject with reason' },
  'driver.returns.rejected-the-task-with-a-documented-reason': { ar: 'رفضت المهمة بسبب موثق', en: 'Rejected the task with a documented reason' },
  'driver.returns.rejection-reason-required-frees-reassignment-to-another': { ar: 'سبب الرفض (إلزامي — يحرر إعادة التعيين لسائق آخر)', en: 'Rejection reason (required — frees reassignment to another driver)' },
  'driver.returns.return-items': { ar: 'عناصر الإرجاع', en: 'Return items' },
  'driver.returns.return-items-attempt': { ar: 'عنصر إرجاع · محاولة', en: 'return items · attempt' },
  'driver.returns.return-pickup': { ar: 'استلام إرجاع', en: 'Return pickup' },
  'driver.returns.return-reason': { ar: '· سبب الإرجاع:', en: '· Return reason:' },
  'driver.returns.scheduled': { ar: 'الموعد:', en: 'Scheduled:' },
  'driver.returns.upload-evidence-photo': { ar: 'رفع صورة دليل', en: 'Upload evidence photo' },
  'driver.returns.view': { ar: 'عرض', en: 'View' },
  'driver.returns.you-are-on-your-way-to-the': { ar: 'أنت في الطريق للعميل', en: 'You are on your way to the customer' },
  'driver.returns.you-handed-the-return-to': { ar: 'سلّمت الإرجاع إلى', en: 'You handed the return to' },
  'driver.returns.your-arrival-at-the-customer-was-recorded': { ar: 'سُجّل وصولك عند العميل', en: 'Your arrival at the customer was recorded' },
  'driver.returns.your-rejection-reason': { ar: 'سبب رفضك:', en: 'Your rejection reason:' },

  // driver.security
  'driver.security.a-json-or-csv-file-with-your': { ar: 'ملف JSON أو CSV ببياناتك وطلباتك وعناوينك ومفضلتك ودعمك، بلا بيانات آخرين أو رموز أو إيصالات. رابط تنزيل موقّع قصير وملف مؤقت ينتهي ويُحذف تلقائياً (تخزين محلي خاص حالياً). الحد 3 تصديرات يومياً.', en: 'A JSON or CSV file with your data, orders, addresses, favorites and support, without other people\'s data, codes or receipts. A short signed download link and a temporary file that expires and is deleted automatically (private local storage for now). Limit: 3 exports per day.' },
  'driver.security.absolute-expiry': { ar: '· ونهائياً', en: '· Absolute expiry' },
  'driver.security.account-deletion-cancelled': { ar: 'أُلغي حذف الحساب', en: 'Account deletion cancelled' },
  'driver.security.account-security-administration': { ar: 'إدارة أمن الحسابات', en: 'Account security administration' },
  'driver.security.account-security-administration-explicit-permission': { ar: 'إدارة أمن الحسابات (صلاحية صريحة)', en: 'Account security administration (explicit permission)' },
  'driver.security.active-sessions': { ar: '· جلسات نشطة:', en: '· Active sessions:' },
  'driver.security.active-sessions-2': { ar: '· جلسات نشطة', en: '· Active sessions' },
  'driver.security.all-sessions-signed-out': { ar: 'أُخرجت كل الجلسات', en: 'All sessions signed out' },
  'driver.security.cancel-deletion': { ar: 'إلغاء الحذف', en: 'Cancel deletion' },
  'driver.security.cancel-request': { ar: 'إلغاء الطلب', en: 'Cancel request' },
  'driver.security.change-phone-number': { ar: 'تغيير رقم الهاتف', en: 'Change phone number' },
  'driver.security.clean-up-expired-exports': { ar: 'تنظيف التصديرات المنتهية', en: 'Clean up expired exports' },
  'driver.security.cleaned-expired-exports': { ar: 'نُظّف {v0} تصدير منتهٍ', en: 'Cleaned {v0} expired exports' },
  'driver.security.code-for-your-current-number': { ar: 'رمز رقمك الحالي', en: 'Code for your current number' },
  'driver.security.code-for-your-new-number': { ar: 'رمز رقمك الجديد', en: 'Code for your new number' },
  'driver.security.confirm-number-change': { ar: 'تأكيد تغيير الرقم', en: 'Confirm number change' },
  'driver.security.confirm-signing-out-all-other-sessions': { ar: 'تأكيد إخراج كل الجلسات الأخرى؟', en: 'Confirm signing out all other sessions?' },
  'driver.security.confirm-signing-out-all-sessions-including-the': { ar: 'تأكيد إخراج كل الجلسات بما فيها الحالية؟', en: 'Confirm signing out all sessions, including the current one?' },
  'driver.security.confirm-signing-out-this-session': { ar: 'تأكيد إخراج هذه الجلسة؟', en: 'Confirm signing out this session?' },
  'driver.security.could-not-complete-the-action': { ar: 'تعذّر تنفيذ الإجراء', en: 'Could not complete the action' },
  'driver.security.could-not-complete-the-security-admin-action': { ar: 'تعذّر إجراء إدارة الأمن', en: 'Could not complete the security admin action' },
  'driver.security.could-not-load-account-security': { ar: 'تعذّر تحميل أمان الحساب', en: 'Could not load account security' },
  'driver.security.create-export': { ar: 'إنشاء تصدير', en: 'Create export' },
  'driver.security.days-and-cannot-proceed-with-money-active': { ar: 'يوماً، ولا يتم مع مال أو طلبات نشطة أو متجر نشط أو كونك آخر مالك إدارة. بعد التنفيذ تُحذف بياناتك الشخصية وتبقى سجلات المال والطلبات والتدقيق القانونية مقنّعة بلا بيانات زائدة.', en: 'days, and cannot proceed with money, active orders, an active store, or if you are the last admin owner. After it runs, your personal data is deleted and legal money, order and audit records remain masked without excess data.' },
  'driver.security.deactivate-and-delete-account': { ar: 'تعطيل وحذف الحساب', en: 'Deactivate and delete account' },
  'driver.security.deactivate-my-account': { ar: 'تعطيل حسابي', en: 'Deactivate my account' },
  'driver.security.deactivate-or-delete-the-account': { ar: 'تعطيل أو حذف الحساب', en: 'Deactivate or delete the account' },
  'driver.security.deactivation-stops-sign-in-and-sessions-immediately': { ar: 'التعطيل يوقف الدخول والجلسات فوراً ويمكن إعادة التفعيل عند الدخول برمز وتأكيد. الحذف بمهلة إلغاء', en: 'Deactivation stops sign-in and sessions immediately and can be reversed by signing in with a code and confirming. Deletion has a cancellation grace period of' },
  'driver.security.download': { ar: 'تنزيل', en: 'Download' },
  'driver.security.example-customer-reported-a-suspicious-sign-in': { ar: 'مثال: بلاغ دخول مشبوه من العميل', en: 'Example: customer reported a suspicious sign-in' },
  'driver.security.expires': { ar: 'ينتهي', en: 'Expires' },
  'driver.security.export-format': { ar: 'صيغة التصدير', en: 'Export format' },
  'driver.security.export-my-data': { ar: 'تصدير بياناتي', en: 'Export my data' },
  'driver.security.i-understand-the-impact-and-confirm-this': { ar: 'أفهم الأثر وأؤكد الإجراء', en: 'I understand the impact and confirm this action' },
  'driver.security.idle-expiry': { ar: '· تنتهي بالخمول', en: '· Idle expiry' },
  'driver.security.internal-security-alerts': { ar: 'تنبيهات أمان داخلية', en: 'Internal security alerts' },
  'driver.security.labelled-demo-account': { ar: ' · حساب تجريبي موسوم', en: ' · labelled demo account' },
  'driver.security.labelled-demo-double-verification-a-code-for': { ar: 'تحقق مزدوج تجريبي موسوم: رمز لرقمك الحالي ورمز للجديد، ولا SMS حقيقي بعد. إتمام التغيير يُخرج كل جلساتك وتسجّل الدخول بالرقم الجديد، وطلباتك ومتجرك يبقيان مربوطين بحسابك.', en: 'Labelled demo double verification: a code for your current number and a code for the new one; no real SMS yet. Completing the change signs out all your sessions and you sign in with the new number; your orders and store stay linked to your account.' },
  'driver.security.last-activity': { ar: '· آخر نشاط', en: '· Last activity' },
  'driver.security.latest-security-events': { ar: 'أحدث أحداث الأمن', en: 'Latest security events' },
  'driver.security.loading': { ar: 'جارٍ التحميل…', en: 'Loading…' },
  'driver.security.my-active-sessions': { ar: 'جلساتي النشطة', en: 'My active sessions' },
  'driver.security.my-session-security': { ar: 'جلستي وأماني', en: 'My session & security' },
  'driver.security.my-session-security-2': { ar: 'جلستي وأماني 🔐', en: 'My session & security 🔐' },
  'driver.security.new': { ar: '· الجديد', en: '· new' },
  'driver.security.new-number': { ar: 'الرقم الجديد:', en: 'New number:' },
  'driver.security.no-active-sessions-are-shown-sign-in': { ar: 'لا جلسات نشطة ظاهرة؛ سجّل الدخول من جديد إن انقطعت جلستك.', en: 'No active sessions are shown; sign in again if your session was interrupted.' },
  'driver.security.no-exports-yet': { ar: 'لا تصديرات بعد.', en: 'No exports yet.' },
  'driver.security.no-security-alerts-yet-they-will-appear': { ar: 'لا تنبيهات أمان بعد؛ ستظهر هنا عند دخول جهاز جديد أو إبطال جلسة.', en: 'No security alerts yet; they will appear here when a new device signs in or a session is revoked.' },
  'driver.security.phone-change-request-cancelled': { ar: 'أُلغي طلب تغيير الرقم', en: 'Phone-change request cancelled' },
  'driver.security.processed-due-deletions': { ar: 'عولج {v0} حذف مستحق', en: 'Processed {v0} due deletions' },
  'driver.security.reason-for-inspection-or-action-required': { ar: 'سبب الفحص أو الإجراء (إلزامي)', en: 'Reason for inspection or action (required)' },
  'driver.security.request-deletion-of-my-account': { ar: 'طلب حذف حسابي', en: 'Request deletion of my account' },
  'driver.security.request-the-two-verification-codes': { ar: 'طلب رمزي التحقق', en: 'Request the two verification codes' },
  'driver.security.retry': { ar: 'إعادة المحاولة', en: 'Retry' },
  'driver.security.revoke-all-their-sessions': { ar: 'إبطال كل جلساته', en: 'Revoke all their sessions' },
  'driver.security.revoked-user-sessions': { ar: 'أُبطلت {v0} جلسة للمستخدم', en: 'Revoked {v0} user sessions' },
  'driver.security.run-due-deletions': { ar: 'تنفيذ الحذوف المستحقة', en: 'Run due deletions' },
  'driver.security.security-alerts': { ar: 'تنبيهات الأمان', en: 'Security alerts' },
  'driver.security.session-signed-out': { ar: 'أُخرجت الجلسة', en: 'Session signed out' },
  'driver.security.sign-out-all-other-sessions': { ar: 'إخراج كل الجلسات الأخرى', en: 'Sign out all other sessions' },
  'driver.security.sign-out-all-sessions': { ar: 'إخراج كل الجلسات', en: 'Sign out all sessions' },
  'driver.security.sign-out-this-session': { ar: 'إخراج هذه الجلسة', en: 'Sign out this session' },
  'driver.security.signed-out-other-sessions': { ar: 'أُخرجت {v0} جلسة أخرى', en: 'Signed out {v0} other sessions' },
  'driver.security.started': { ar: 'بدأت', en: 'Started' },
  'driver.security.the-device-description-is-approximate-only-with': { ar: '. وصف الجهاز تقريبي فقط، بلا بصمة حساسة ولا عنوان شبكة كامل.', en: '. The device description is approximate only, with no sensitive fingerprint or full network address.' },
  'driver.security.the-two-demo-verification-codes-were-requested': { ar: 'طُلب رمزا التحقق التجريبيان', en: 'The two demo verification codes were requested' },
  'driver.security.two-demo-codes-development-only-current': { ar: 'رمزان تجريبيان (تطوير فقط): الحالي', en: 'Two demo codes (development only): current' },
  'driver.security.undo': { ar: 'تراجع', en: 'Undo' },
  'driver.security.user': { ar: 'مستخدم', en: 'User' },
  'driver.security.user-id': { ar: 'معرّف المستخدم', en: 'User ID' },
  'driver.security.view-the-user-s-sessions': { ar: 'عرض جلسات المستخدم', en: 'View the user\'s sessions' },
  'driver.security.yes': { ar: 'نعم', en: 'Yes' },
  'driver.security.yes-sign-it-out': { ar: 'نعم، أخرجها', en: 'Yes, sign it out' },
  'driver.security.yes-sign-out-all': { ar: 'نعم، أخرج الكل', en: 'Yes, sign out all' },
  'driver.security.you-can-cancel-it-now-or-by': { ar: '؛ يمكنك إلغاؤه الآن أو بإعادة التفعيل عند الدخول قبل الموعد.', en: '; you can cancel it now or by reactivating when you sign in before that date.' },
  'driver.security.you-only-see-a-user-s-sessions': { ar: 'لا ترى جلسات مستخدم إلا بصلاحية security وسبب واضح يُدقَّق. الهواتف مقنّعة ولا رموز جلسات أبداً.', en: 'You only see a user\'s sessions with the security permission and a clear audited reason. Phones are masked and session codes are never shown.' },
  'driver.security.your-account': { ar: 'حسابك', en: 'Your account' },
  'driver.security.your-account-deletion-is-scheduled-for': { ar: 'حذف حسابك مجدول في', en: 'Your account deletion is scheduled for' },
  'driver.security.your-account-deletion-was-requested-it-runs': { ar: 'طُلب حذف حسابك؛ التنفيذ بعد {v0} ما لم تُلغِه', en: 'Your account deletion was requested; it runs after {v0} unless you cancel it' },
  'driver.security.your-account-was-deactivated-and-your-sessions': { ar: 'عُطّل حسابك وأُبطلت جلساتك', en: 'Your account was deactivated and your sessions revoked' },
  'driver.security.your-current-session': { ar: 'جلستك الحالية', en: 'Your current session' },
  'driver.security.your-current-session-was-signed-out': { ar: 'أُخرجت جلستك الحالية', en: 'Your current session was signed out' },
  'driver.security.your-data-export-is-ready': { ar: 'جهز تصدير بياناتك', en: 'Your data export is ready' },
  'driver.security.your-data-export-was-downloaded': { ar: 'نُزّل تصدير بياناتك', en: 'Your data export was downloaded' },
  'driver.security.your-new-yemeni-number': { ar: 'رقمك الجديد اليمني', en: 'Your new Yemeni number' },
  'driver.security.your-number-changed-sign-in-with-the': { ar: 'تغيّر رقمك؛ سجّل الدخول بالرقم الجديد', en: 'Your number changed; sign in with the new number' },
  'driver.security.your-phone': { ar: '· هاتفك', en: '· your phone' },
};

export type TranslationKey = keyof typeof DICTIONARY;

/** ترجمة بمفتاح مع بديل عربي عند غياب الإنجليزية ومتغيرات {name}. */
export function translate(
  language: Language,
  key: string,
  vars?: Record<string, string>,
): string {
  const entry = DICTIONARY[key];
  let text = entry ? entry[language] || entry.ar : key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(value);
    }
  }
  return text;
}

/** مفاتيح ناقصة ترجمة في أي لغة (يجب أن تكون فارغة دائماً). */
export function missingTranslationKeys(): string[] {
  return Object.entries(DICTIONARY)
    .filter(([, e]) => !e.ar.trim() || !e.en.trim())
    .map(([key]) => key);
}

/** مفاتيح شاشات السائق العميقة (الدفعة 49) — للفحص الآلي الكامل. */
export const DRIVER_DEEP_KEYS: readonly string[] = Object.keys(DICTIONARY)
  .filter((key) => key.startsWith('driver.'))
  .sort();

/**
 * لغة العرض الحالية للعميل (يضبطها LanguageProvider عند كل تبديل
 * وإقلاع). تتيح لمكونات السائق العميقة ولمنطق التسميات في
 * lib/logic.ts الترجمة عبر tt دون تمرير اللغة في كل توقيع،
 * وإعادة الرسم يقودها مزوّد اللغة في جذر الواجهة. على الخادم
 * تُستخدم translate بلغة كوكي صريحة لصفحات المحتوى، لا هذه الحالة.
 */
let currentLanguage: Language = DEFAULT_LANGUAGE;
export function setCurrentLanguage(language: Language): void {
  if (isSupportedLanguage(language)) currentLanguage = language;
}
export function getCurrentLanguage(): Language {
  return currentLanguage;
}
/** ترجمة بلغة العرض الحالية (شاشات السائق العميقة). */
export function tt(key: string, vars?: Record<string, string>): string {
  return translate(currentLanguage, key, vars);
}

/**
 * الدفعة 51 — عرض بيانات ثنائية اللغة موجودة فعلياً: عند الإنجليزية
 * يُعرض الحقل الإنجليزي إن وُجد غير فارغ، وإلا fallback عربي صريح
 * (لا ترجمة آلية ولا اختراع nameEn). العربية تعرض الحقل العربي
 * دائماً، وغيابه يرجع للإنجليزي الموجود حتى لا يختفي الاسم.
 * صفحات الخادم تستخدم dataTextFor بلغة كوكي صريحة، ومكونات
 * العميل dataText بلغة العرض الحالية التي يضبطها المزوّد.
 */
export function dataTextFor(
  language: Language,
  ar: string | null | undefined,
  en: string | null | undefined,
): string {
  const arText = typeof ar === 'string' ? ar : '';
  const enText = typeof en === 'string' ? en : '';
  if (language === 'en' && enText.trim()) return enText;
  if (arText.trim()) return arText;
  return enText;
}
export function dataText(
  ar: string | null | undefined,
  en: string | null | undefined,
): string {
  return dataTextFor(currentLanguage, ar, en);
}

/** الدفعة 51 — مسار تصنيف ثنائي: pathEn الفعلي عند الإنجليزية وفاصل LTR، وإلا pathAr. */
export function dataListTextFor(
  language: Language,
  arList: readonly string[] | null | undefined,
  enList: readonly string[] | null | undefined,
): string {
  if (language === 'en' && enList && enList.some((x) => x.trim())) {
    return enList.join(' → ');
  }
  return (arList ?? []).join(' ← ');
}
export function dataListText(
  arList: readonly string[] | null | undefined,
  enList: readonly string[] | null | undefined,
): string {
  return dataListTextFor(currentLanguage, arList, enList);
}

/**
 * الدفعة 51 — بيان PWA بلغة المستخدم: بيان عربي افتراضي وبيان
 * إنجليزي بنفس id/start_url/scope والأيقونات حتى لا تنكسر هوية
 * التثبيت؛ الصفحة تختاره بكوكي اللغة خادمياً ويحدّثه المزوّد
 * عند تبديل اللغة. تغيير اللغة بعد التثبيت قد لا يحدّث اسم
 * الأيقونة فوراً بحسب المتصفح (لا ادعاء هاتف حقيقي).
 */
export function manifestPathForLanguage(language: Language): string {
  return language === 'en' ? '/manifest.en.webmanifest' : '/manifest.webmanifest';
}

/** لغة تنسيق الأرقام والتواريخ بحسب لغة العرض (القيم لا تتغير). */
export function localeForLanguage(language: Language): string {
  return language === 'en' ? 'en-US' : 'ar-YE';
}
export function formatNumber(
  value: number,
  language: Language = currentLanguage,
): string {
  return new Intl.NumberFormat(localeForLanguage(language)).format(value);
}
/** مبلغ ريال يمني منسقاً بحسب اللغة دون تغيير القيمة. */
export function formatYer(
  value: number,
  language: Language = currentLanguage,
): string {
  return translate(language, 'driver.labels.yer', {
    v0: formatNumber(value, language),
  });
}
/** تاريخ ووقت بتوقيت عدن منسقاً بحسب اللغة دون تغيير القيمة. */
export function formatDateTime(
  iso: string,
  language: Language = currentLanguage,
): string {
  return new Intl.DateTimeFormat(localeForLanguage(language), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Aden',
  }).format(new Date(iso));
}
export function formatDate(
  iso: string,
  language: Language = currentLanguage,
): string {
  return new Intl.DateTimeFormat(localeForLanguage(language), {
    dateStyle: 'medium',
    timeZone: 'Asia/Aden',
  }).format(new Date(iso));
}

/**
 * خريطة تسميات حالة مترجمة عند القراءة (لا عند تحميل الوحدة)،
 * حتى يبدّل تغيير اللغة التسميات فوراً. القيم مفاتيح قاموس.
 */
export function localizedLabels(
  keys: Record<string, string>,
): Record<string, string> {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined;
        const key = keys[prop];
        return key ? tt(key) : undefined;
      },
      has(_target, prop) {
        return typeof prop === 'string' && prop in keys;
      },
      ownKeys() {
        return Object.keys(keys);
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (typeof prop === 'string' && prop in keys) {
          return { enumerable: true, configurable: true, value: tt(keys[prop]) };
        }
        return undefined;
      },
    },
  );
}
