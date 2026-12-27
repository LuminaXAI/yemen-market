/**
 * بيانات Seed قاعدة البيانات فقط (DB-7): محافظات/مديريات عيّنة موسومة،
 * وكتالوج ومستخدمون تجريبيون موسومون isDemo، وقاعدة كوبون FIRST10.
 * لا يستوردها كود التشغيل إطلاقاً؛ مصدر الحقيقة وقت التشغيل هو
 * PostgreSQL وحده، وهذه البيانات تُزرع بـprisma/seed.ts فقط وتُرفض
 * في الإنتاج دون ALLOW_REFERENCE_SEED=true صراحة.
 */
import { User } from '../src/auth/auth.types';
import {
  Category,
  Product,
  ProductVariant,
  Seller,
} from '../src/catalog/catalog.types';
import { CouponRule } from '../src/checkout/checkout.types';
import { District, Governorate } from '../src/regions/regions.types';

export const GOVERNORATES: readonly Governorate[] = [
  { code: 'sanaa-city', nameAr: 'أمانة العاصمة', nameEn: 'Sanaa City' },
  { code: 'sanaa', nameAr: 'صنعاء', nameEn: 'Sanaa' },
  { code: 'aden', nameAr: 'عدن', nameEn: 'Aden' },
  { code: 'taiz', nameAr: 'تعز', nameEn: 'Taiz' },
  { code: 'hodeidah', nameAr: 'الحديدة', nameEn: 'Al Hudaydah' },
  { code: 'ibb', nameAr: 'إب', nameEn: 'Ibb' },
  { code: 'dhamar', nameAr: 'ذمار', nameEn: 'Dhamar' },
  { code: 'hadramawt', nameAr: 'حضرموت', nameEn: 'Hadramawt' },
  { code: 'hajjah', nameAr: 'حجة', nameEn: 'Hajjah' },
  { code: 'saada', nameAr: 'صعدة', nameEn: 'Saada' },
  { code: 'amran', nameAr: 'عمران', nameEn: 'Amran' },
  { code: 'al-mahwit', nameAr: 'المحويت', nameEn: 'Al Mahwit' },
  { code: 'raymah', nameAr: 'ريمة', nameEn: 'Raymah' },
  { code: 'al-bayda', nameAr: 'البيضاء', nameEn: 'Al Bayda' },
  { code: 'marib', nameAr: 'مأرب', nameEn: "Ma'rib" },
  { code: 'al-jawf', nameAr: 'الجوف', nameEn: 'Al Jawf' },
  { code: 'shabwah', nameAr: 'شبوة', nameEn: 'Shabwah' },
  { code: 'abyan', nameAr: 'أبين', nameEn: 'Abyan' },
  { code: 'lahj', nameAr: 'لحج', nameEn: 'Lahij' },
  { code: 'al-dhale', nameAr: 'الضالع', nameEn: "Ad Dali'" },
  { code: 'al-mahrah', nameAr: 'المهرة', nameEn: 'Al Mahrah' },
  { code: 'socotra', nameAr: 'سقطرى', nameEn: 'Socotra' },
] as const;

export const DISTRICTS: readonly District[] = [
  // أمانة العاصمة (sanaa-city) — عيّنة
  { code: 'al-tahrir', governorateCode: 'sanaa-city', nameAr: 'التحرير', nameEn: 'Al Tahrir', isSample: true },
  { code: 'maeen', governorateCode: 'sanaa-city', nameAr: 'معين', nameEn: 'Maeen', isSample: true },
  { code: 'shaoub', governorateCode: 'sanaa-city', nameAr: 'شعوب', nameEn: 'Shaoub', isSample: true },
  { code: 'al-sabeen', governorateCode: 'sanaa-city', nameAr: 'السبعين', nameEn: 'Al Sabeen', isSample: true },
  { code: 'al-wehdah', governorateCode: 'sanaa-city', nameAr: 'الوحدة', nameEn: 'Al Wehdah', isSample: true },
  { code: 'azal', governorateCode: 'sanaa-city', nameAr: 'آزال', nameEn: 'Azal', isSample: true },
  { code: 'al-safiyah', governorateCode: 'sanaa-city', nameAr: 'الصافية', nameEn: 'Al Safiyah', isSample: true },
  { code: 'al-thawrah', governorateCode: 'sanaa-city', nameAr: 'الثورة', nameEn: 'Al Thawrah', isSample: true },
  { code: 'bani-al-harith', governorateCode: 'sanaa-city', nameAr: 'بني الحارث', nameEn: 'Bani Al Harith', isSample: true },
  { code: 'old-sanaa', governorateCode: 'sanaa-city', nameAr: 'صنعاء القديمة', nameEn: 'Old Sanaa', isSample: true },

  // عدن (aden) — عيّنة
  { code: 'sira', governorateCode: 'aden', nameAr: 'صيرة', nameEn: 'Sira', isSample: true },
  { code: 'al-mualla', governorateCode: 'aden', nameAr: 'المعلا', nameEn: 'Al Mualla', isSample: true },
  { code: 'al-tawahi', governorateCode: 'aden', nameAr: 'التواهي', nameEn: 'Al Tawahi', isSample: true },
  { code: 'khor-maksar', governorateCode: 'aden', nameAr: 'خور مكسر', nameEn: 'Khor Maksar', isSample: true },
  { code: 'al-mansoura', governorateCode: 'aden', nameAr: 'المنصورة', nameEn: 'Al Mansoura', isSample: true },
  { code: 'sheikh-othman', governorateCode: 'aden', nameAr: 'الشيخ عثمان', nameEn: 'Sheikh Othman', isSample: true },
  { code: 'dar-saad', governorateCode: 'aden', nameAr: 'دار سعد', nameEn: 'Dar Saad', isSample: true },
  { code: 'al-buraiqah', governorateCode: 'aden', nameAr: 'البريقة', nameEn: 'Al Buraiqah', isSample: true },

  // تعز (taiz) — عيّنة
  { code: 'al-qahirah', governorateCode: 'taiz', nameAr: 'القاهرة', nameEn: 'Al Qahirah', isSample: true },
  { code: 'al-mudhaffar', governorateCode: 'taiz', nameAr: 'المظفر', nameEn: 'Al Mudhaffar', isSample: true },
  { code: 'salah', governorateCode: 'taiz', nameAr: 'صالة', nameEn: 'Salah', isSample: true },
  { code: 'sabir-al-mawadim', governorateCode: 'taiz', nameAr: 'صبر الموادم', nameEn: 'Sabir Al Mawadim', isSample: true },
  { code: 'al-taiziyah', governorateCode: 'taiz', nameAr: 'التعزية', nameEn: 'Al Taiziyah', isSample: true },
  { code: 'khadir', governorateCode: 'taiz', nameAr: 'خدير', nameEn: 'Khadir', isSample: true },
  { code: 'sharab-al-salam', governorateCode: 'taiz', nameAr: 'شرعب السلام', nameEn: 'Sharab Al Salam', isSample: true },
  { code: 'al-mawasit', governorateCode: 'taiz', nameAr: 'المواسط', nameEn: 'Al Mawasit', isSample: true },
] as const;

/**
 * مستخدمون تجريبيون موسومون لكل دور، لاختبار الصلاحيات محلياً.
 * الدخول لهم بنفس تدفق OTP التجريبي؛ لا كلمات سر ولا رموز ثابتة.
 * أرقامهم وهمية بصيغة يمنية صالحة الشكل فقط.
 */
export const DEMO_USERS: readonly User[] = [
  {
    id: 'user-demo-customer',
    phone: '+967770000001',
    nameAr: 'عميل تجريبي',
    role: 'customer',
    isDemo: true,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  {
    id: 'user-demo-customer-2',
    phone: '+967770000002',
    nameAr: 'عميل تجريبي ثانٍ',
    role: 'customer',
    isDemo: true,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  {
    id: 'user-demo-seller',
    phone: '+967770000003',
    nameAr: 'بائع تجريبي — متجر النور',
    role: 'seller',
    sellerId: 'seller-alnoor-demo',
    isDemo: true,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  {
    id: 'user-demo-seller-2',
    phone: '+967770000006',
    nameAr: 'بائع تجريبي ثانٍ — سوق عدن',
    role: 'seller',
    sellerId: 'seller-aden-demo',
    isDemo: true,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  {
    id: 'user-demo-admin',
    phone: '+967770000004',
    nameAr: 'إدارة تجريبية',
    role: 'admin',
    adminRole: 'owner',
    adminStatus: 'active',
    isDemo: true,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  {
    id: 'user-demo-driver',
    phone: '+967770000005',
    nameAr: 'سائق تجريبي',
    role: 'driver',
    isDemo: true,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  {
    id: 'user-demo-driver-2',
    phone: '+967770000007',
    nameAr: 'سائق تجريبي ثانٍ',
    role: 'driver',
    isDemo: true,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
] as const;


const DEMO_AR = 'منتج تجريبي للعرض فقط.';
const DEMO_EN = 'Demo product for display only.';

function variant(
  id: string,
  sku: string,
  nameAr: string,
  nameEn: string,
  priceDeltaYer: number,
  stock: number,
  attributes: Record<string, string>,
): ProductVariant {
  return { id, sku, nameAr, nameEn, priceDeltaYer, stock, attributes };
}

export const DEMO_CATEGORIES: Category[] = [
  { id: 'cat-food', slug: 'food', nameAr: 'مواد غذائية', nameEn: 'Food & Groceries', isDemo: true, descriptionAr: 'مواد غذائية أساسية من بائعين محليين (تصنيف تجريبي).' },
  { id: 'cat-electronics', slug: 'electronics', nameAr: 'إلكترونيات', nameEn: 'Electronics', isDemo: true, descriptionAr: 'هواتف وملحقات وإلكترونيات (تصنيف تجريبي).' },
  { id: 'cat-clothing', slug: 'clothing', nameAr: 'ملابس', nameEn: 'Clothing', isDemo: true, descriptionAr: 'ملابس وأحذية (تصنيف تجريبي).' },
  { id: 'cat-perfumes', slug: 'perfumes-bukhoor', nameAr: 'عطور وبخور', nameEn: 'Perfumes & Bukhoor', isDemo: true, descriptionAr: 'عطور وبخور ودهن عود (تصنيف تجريبي).' },
  { id: 'cat-coffee-honey', slug: 'yemeni-coffee-honey', nameAr: 'قهوة وعسل يمني', nameEn: 'Yemeni Coffee & Honey', isDemo: true, descriptionAr: 'قهوة وقشر وعسل يمني (تصنيف تجريبي).' },
  { id: 'cat-home', slug: 'home-appliances', nameAr: 'أدوات منزلية', nameEn: 'Home Appliances', isDemo: true, descriptionAr: 'أدوات مطبخ ومنزل (تصنيف تجريبي).' },
];

/**
 * مرادفات بحث تجريبية موسومة (الدفعة 38): قاموس شفاف تديره الإدارة،
 * تُعلن للعميل عند تطبيقها. إعادة Seed لا تمسح تعديل إدارة عليها.
 */
export const DEMO_SEARCH_SYNONYMS = [
  { id: 'syn-demo-qahwa', termAr: 'بن', expansionAr: 'قهوة' },
  { id: 'syn-demo-jawal', termAr: 'جوال', expansionAr: 'هاتف' },
  { id: 'syn-demo-mobile', termAr: 'موبايل', expansionAr: 'هاتف' },
  { id: 'syn-demo-sam3at', termAr: 'سماعات', expansionAr: 'سماعة' },
  { id: 'syn-demo-oud', termAr: 'عود', expansionAr: 'بخور' },
] as const;

// مديريات البائعين التجريبيين من مديريات العيّنة الموسومة لاختبار فلتر المديرية فقط.
export const DEMO_SELLERS: Seller[] = [
  { id: 'seller-alnoor-demo', slug: 'alnoor-demo', nameAr: 'متجر النور التجريبي', nameEn: 'Al-Noor Demo Store', governorateCode: 'sanaa-city', districtCode: 'al-thawrah', cityAr: 'صنعاء', cityEn: 'Sanaa', isDemo: true },
  { id: 'seller-aden-demo', slug: 'aden-demo', nameAr: 'سوق عدن التجريبي', nameEn: 'Aden Demo Market', governorateCode: 'aden', districtCode: 'al-mansoura', cityAr: 'عدن', cityEn: 'Aden', isDemo: true },
  { id: 'seller-taiz-demo', slug: 'taiz-demo', nameAr: 'متجر تعز التجريبي', nameEn: 'Taiz Demo Store', governorateCode: 'taiz', districtCode: 'al-mudhaffar', cityAr: 'تعز', cityEn: 'Taiz', isDemo: true },
  { id: 'seller-perfume-demo', slug: 'perfume-demo', nameAr: 'بيت العطور التجريبي', nameEn: 'Demo Perfume House', governorateCode: 'sanaa-city', districtCode: 'al-sabeen', cityAr: 'صنعاء', cityEn: 'Sanaa', isDemo: true },
  { id: 'seller-farm-demo', slug: 'farm-demo', nameAr: 'مزرعة اليمن التجريبية', nameEn: 'Yemen Demo Farm', governorateCode: 'taiz', districtCode: 'sabir-al-mawadim', cityAr: 'تعز', cityEn: 'Taiz', isDemo: true },
];

/**
 * 18 منتجاً تجريبياً بأسعار ريال يمني واقعية ومتغيرات حجم/لون/وزن.
 * بعض المتغيرات مخزونها صفر، ومنتج القشر نافد بالكامل، لاختبار النفاد.
 */
type SeedProduct = Omit<
  Product,
  | 'status'
  | 'images'
  | 'lowStockThreshold'
  | 'version'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
>;
const SEED_PRODUCTS: SeedProduct[] = [
  {
    id: 'prod-basmati-rice', sku: 'DEMO-FOOD-001', categoryId: 'cat-food', sellerId: 'seller-alnoor-demo',
    nameAr: 'أرز بسمتي فاخر', nameEn: 'Premium Basmati Rice',
    descriptionAr: `أرز بسمتي طويل الحبة للكبسة والمندي. ${DEMO_AR}`,
    descriptionEn: `Long-grain basmati rice. ${DEMO_EN}`,
    priceYer: 9500, tags: ['أرز', 'rice', 'كبسة'], isDemo: true,
    variants: [
      variant('var-rice-5kg', 'DEMO-FOOD-001-5KG', 'كيس 5 كيلو', '5 kg bag', 0, 40, { weight: '5kg' }),
      variant('var-rice-10kg', 'DEMO-FOOD-001-10KG', 'كيس 10 كيلو', '10 kg bag', 9000, 25, { weight: '10kg' }),
      variant('var-rice-20kg', 'DEMO-FOOD-001-20KG', 'كيس 20 كيلو', '20 kg bag', 17500, 0, { weight: '20kg' }),
    ],
  },
  {
    id: 'prod-sunflower-oil', sku: 'DEMO-FOOD-002', categoryId: 'cat-food', sellerId: 'seller-aden-demo',
    nameAr: 'زيت دوار الشمس', nameEn: 'Sunflower Oil',
    descriptionAr: `زيت طبخ خفيف للقلي والطبخ اليومي. ${DEMO_AR}`,
    descriptionEn: `Light cooking oil for daily use. ${DEMO_EN}`,
    priceYer: 4200, tags: ['زيت', 'oil', 'طبخ'], isDemo: true,
    variants: [
      variant('var-oil-1-5l', 'DEMO-FOOD-002-15L', 'عبوة 1.5 لتر', '1.5 L bottle', 0, 60, { size: '1.5L' }),
      variant('var-oil-3l', 'DEMO-FOOD-002-3L', 'عبوة 3 لتر', '3 L bottle', 3800, 30, { size: '3L' }),
    ],
  },
  {
    id: 'prod-white-sugar', sku: 'DEMO-FOOD-003', categoryId: 'cat-food', sellerId: 'seller-taiz-demo',
    nameAr: 'سكر أبيض', nameEn: 'White Sugar',
    descriptionAr: `سكر أبيض ناعم للشاي والحلويات. ${DEMO_AR}`,
    descriptionEn: `Fine white sugar for tea and sweets. ${DEMO_EN}`,
    priceYer: 3800, tags: ['سكر', 'sugar', 'شاي'], isDemo: true,
    variants: [
      variant('var-sugar-5kg', 'DEMO-FOOD-003-5KG', 'كيس 5 كيلو', '5 kg bag', 0, 50, { weight: '5kg' }),
      variant('var-sugar-10kg', 'DEMO-FOOD-003-10KG', 'كيس 10 كيلو', '10 kg bag', 3600, 20, { weight: '10kg' }),
    ],
  },
  {
    id: 'prod-smartphone', sku: 'DEMO-ELEC-001', categoryId: 'cat-electronics', sellerId: 'seller-aden-demo',
    nameAr: 'هاتف ذكي اقتصادي', nameEn: 'Budget Smartphone',
    descriptionAr: `هاتف بشاشة كبيرة وبطارية قوية بسعر مناسب. ${DEMO_AR}`,
    descriptionEn: `Smartphone with a large screen and strong battery. ${DEMO_EN}`,
    priceYer: 78000, tags: ['هاتف', 'جوال', 'phone', 'smartphone'], isDemo: true,
    variants: [
      variant('var-phone-128-black', 'DEMO-ELEC-001-128B', '128 جيجا - أسود', '128 GB - Black', 0, 12, { storage: '128GB', color: 'أسود' }),
      variant('var-phone-256-black', 'DEMO-ELEC-001-256B', '256 جيجا - أسود', '256 GB - Black', 18000, 5, { storage: '256GB', color: 'أسود' }),
      variant('var-phone-128-blue', 'DEMO-ELEC-001-128BL', '128 جيجا - أزرق', '128 GB - Blue', 0, 0, { storage: '128GB', color: 'أزرق' }),
    ],
  },
  {
    id: 'prod-wireless-earbuds', sku: 'DEMO-ELEC-002', categoryId: 'cat-electronics', sellerId: 'seller-alnoor-demo',
    nameAr: 'سماعات لاسلكية', nameEn: 'Wireless Earbuds',
    descriptionAr: `سماعات بلوتوث بعلبة شحن وصوت نقي. ${DEMO_AR}`,
    descriptionEn: `Bluetooth earbuds with charging case. ${DEMO_EN}`,
    priceYer: 6500, tags: ['سماعات', 'earbuds', 'بلوتوث'], isDemo: true,
    variants: [
      variant('var-earbuds-white', 'DEMO-ELEC-002-W', 'أبيض', 'White', 0, 35, { color: 'أبيض' }),
      variant('var-earbuds-black', 'DEMO-ELEC-002-B', 'أسود', 'Black', 0, 0, { color: 'أسود' }),
    ],
  },
  {
    id: 'prod-power-bank', sku: 'DEMO-ELEC-003', categoryId: 'cat-electronics', sellerId: 'seller-taiz-demo',
    nameAr: 'باور بانك سريع الشحن', nameEn: 'Fast-Charging Power Bank',
    descriptionAr: `شاحن متنقل يدعم الشحن السريع. ${DEMO_AR}`,
    descriptionEn: `Portable charger with fast charging. ${DEMO_EN}`,
    priceYer: 8500, tags: ['باور بانك', 'شاحن', 'power bank', 'charger'], isDemo: true,
    variants: [
      variant('var-powerbank-10k', 'DEMO-ELEC-003-10K', '10000 مللي أمبير', '10000 mAh', 0, 28, { capacity: '10000mAh' }),
      variant('var-powerbank-20k', 'DEMO-ELEC-003-20K', '20000 مللي أمبير', '20000 mAh', 5500, 14, { capacity: '20000mAh' }),
    ],
  },
  {
    id: 'prod-mens-thobe', sku: 'DEMO-CLOTH-001', categoryId: 'cat-clothing', sellerId: 'seller-alnoor-demo',
    nameAr: 'ثوب رجالي', nameEn: "Men's Thobe",
    descriptionAr: `ثوب رجالي قماش بارد ومريح. ${DEMO_AR}`,
    descriptionEn: `Men's thobe in cool, comfortable fabric. ${DEMO_EN}`,
    priceYer: 11500, tags: ['ثوب', 'thobe', 'رجالي'], isDemo: true,
    variants: [
      variant('var-thobe-m', 'DEMO-CLOTH-001-M', 'مقاس M - أبيض', 'Size M - White', 0, 18, { size: 'M', color: 'أبيض' }),
      variant('var-thobe-l', 'DEMO-CLOTH-001-L', 'مقاس L - أبيض', 'Size L - White', 500, 22, { size: 'L', color: 'أبيض' }),
      variant('var-thobe-xl', 'DEMO-CLOTH-001-XL', 'مقاس XL - أبيض', 'Size XL - White', 1000, 0, { size: 'XL', color: 'أبيض' }),
    ],
  },
  {
    id: 'prod-womens-abaya', sku: 'DEMO-CLOTH-002', categoryId: 'cat-clothing', sellerId: 'seller-taiz-demo',
    nameAr: 'عباية نسائية', nameEn: "Women's Abaya",
    descriptionAr: `عباية سوداء أنيقة بقماش خفيف. ${DEMO_AR}`,
    descriptionEn: `Elegant black abaya in light fabric. ${DEMO_EN}`,
    priceYer: 14800, tags: ['عباية', 'abaya', 'نسائية'], isDemo: true,
    variants: [
      variant('var-abaya-m', 'DEMO-CLOTH-002-M', 'مقاس M - أسود', 'Size M - Black', 0, 15, { size: 'M', color: 'أسود' }),
      variant('var-abaya-l', 'DEMO-CLOTH-002-L', 'مقاس L - أسود', 'Size L - Black', 700, 11, { size: 'L', color: 'أسود' }),
    ],
  },
  {
    id: 'prod-running-shoes', sku: 'DEMO-CLOTH-003', categoryId: 'cat-clothing', sellerId: 'seller-aden-demo',
    nameAr: 'حذاء رياضي', nameEn: 'Running Shoes',
    descriptionAr: `حذاء رياضي خفيف للمشي والجري. ${DEMO_AR}`,
    descriptionEn: `Light running shoes for walking and jogging. ${DEMO_EN}`,
    priceYer: 10900, tags: ['حذاء', 'shoes', 'رياضي'], isDemo: true,
    variants: [
      variant('var-shoes-41', 'DEMO-CLOTH-003-41', 'مقاس 41', 'Size 41', 0, 9, { size: '41' }),
      variant('var-shoes-42', 'DEMO-CLOTH-003-42', 'مقاس 42', 'Size 42', 0, 13, { size: '42' }),
      variant('var-shoes-43', 'DEMO-CLOTH-003-43', 'مقاس 43', 'Size 43', 0, 0, { size: '43' }),
    ],
  },
  {
    id: 'prod-oud-oil', sku: 'DEMO-PERF-001', categoryId: 'cat-perfumes', sellerId: 'seller-perfume-demo',
    nameAr: 'دهن عود فاخر', nameEn: 'Premium Oud Oil',
    descriptionAr: `دهن عود مركز برائحة ثابتة. ${DEMO_AR}`,
    descriptionEn: `Concentrated oud oil with long-lasting scent. ${DEMO_EN}`,
    priceYer: 24000, tags: ['عود', 'oud', 'دهن'], isDemo: true,
    variants: [
      variant('var-oud-3ml', 'DEMO-PERF-001-3ML', 'ربع تولة 3 مل', '3 ml', 0, 10, { size: '3ml' }),
      variant('var-oud-6ml', 'DEMO-PERF-001-6ML', 'نصف تولة 6 مل', '6 ml', 21000, 4, { size: '6ml' }),
    ],
  },
  {
    id: 'prod-yemeni-bukhoor', sku: 'DEMO-PERF-002', categoryId: 'cat-perfumes', sellerId: 'seller-perfume-demo',
    nameAr: 'بخور يمني معطر', nameEn: 'Scented Yemeni Bukhoor',
    descriptionAr: `بخور لتعطير البيت والملابس. ${DEMO_AR}`,
    descriptionEn: `Bukhoor incense for home and clothes. ${DEMO_EN}`,
    priceYer: 4500, tags: ['بخور', 'bukhoor', 'incense'], isDemo: true,
    variants: [
      variant('var-bukhoor-100g', 'DEMO-PERF-002-100G', 'علبة 100 جرام', '100 g box', 0, 45, { weight: '100g' }),
      variant('var-bukhoor-250g', 'DEMO-PERF-002-250G', 'علبة 250 جرام', '250 g box', 6000, 18, { weight: '250g' }),
    ],
  },
  {
    id: 'prod-oriental-perfume', sku: 'DEMO-PERF-003', categoryId: 'cat-perfumes', sellerId: 'seller-perfume-demo',
    nameAr: 'عطر شرقي', nameEn: 'Oriental Perfume',
    descriptionAr: `عطر شرقي بلمسات العنبر والمسك. ${DEMO_AR}`,
    descriptionEn: `Oriental perfume with amber and musk notes. ${DEMO_EN}`,
    priceYer: 17500, tags: ['عطر', 'perfume', 'مسك'], isDemo: true,
    variants: [
      variant('var-perfume-50ml', 'DEMO-PERF-003-50ML', '50 مل', '50 ml', 0, 16, { size: '50ml' }),
      variant('var-perfume-100ml', 'DEMO-PERF-003-100ML', '100 مل', '100 ml', 12000, 0, { size: '100ml' }),
    ],
  },
  {
    id: 'prod-sidr-honey', sku: 'DEMO-HONEY-001', categoryId: 'cat-coffee-honey', sellerId: 'seller-farm-demo',
    nameAr: 'عسل سدر يمني', nameEn: 'Yemeni Sidr Honey',
    descriptionAr: `عسل سدر طبيعي من مناحل يمنية. ${DEMO_AR}`,
    descriptionEn: `Natural Sidr honey from Yemeni apiaries. ${DEMO_EN}`,
    priceYer: 28500, tags: ['عسل', 'سدر', 'honey', 'sidr'], isDemo: true,
    variants: [
      variant('var-honey-500g', 'DEMO-HONEY-001-500G', 'برطمان 500 جرام', '500 g jar', 0, 15, { weight: '500g' }),
      variant('var-honey-1kg', 'DEMO-HONEY-001-1KG', 'برطمان 1 كيلو', '1 kg jar', 26000, 6, { weight: '1kg' }),
    ],
  },
  {
    id: 'prod-yemeni-coffee', sku: 'DEMO-COFFEE-001', categoryId: 'cat-coffee-honey', sellerId: 'seller-farm-demo',
    nameAr: 'حبوب بن يمني', nameEn: 'Yemeni Coffee Beans',
    descriptionAr: `بن يمني محمص طازج للقهوة العربية. ${DEMO_AR}`,
    descriptionEn: `Freshly roasted Yemeni coffee beans. ${DEMO_EN}`,
    priceYer: 11800, tags: ['قهوة', 'بن', 'coffee', 'beans'], isDemo: true,
    variants: [
      variant('var-coffee-500g', 'DEMO-COFFEE-001-500G', 'كيس 500 جرام', '500 g bag', 0, 32, { weight: '500g' }),
      variant('var-coffee-1kg', 'DEMO-COFFEE-001-1KG', 'كيس 1 كيلو', '1 kg bag', 10500, 20, { weight: '1kg' }),
    ],
  },
  {
    id: 'prod-coffee-qishr', sku: 'DEMO-COFFEE-002', categoryId: 'cat-coffee-honey', sellerId: 'seller-farm-demo',
    nameAr: 'قشر قهوة يمني', nameEn: 'Yemeni Coffee Qishr',
    descriptionAr: `قشر قهوة مجفف لمشروب القشر التقليدي. ${DEMO_AR}`,
    descriptionEn: `Dried coffee husks for traditional qishr drink. ${DEMO_EN}`,
    priceYer: 3200, tags: ['قشر', 'قهوة', 'qishr', 'coffee'], isDemo: true,
    variants: [
      variant('var-qishr-250g', 'DEMO-COFFEE-002-250G', 'كيس 250 جرام', '250 g bag', 0, 0, { weight: '250g' }),
      variant('var-qishr-500g', 'DEMO-COFFEE-002-500G', 'كيس 500 جرام', '500 g bag', 2800, 0, { weight: '500g' }),
    ],
  },
  {
    id: 'prod-cookware-set', sku: 'DEMO-HOME-001', categoryId: 'cat-home', sellerId: 'seller-alnoor-demo',
    nameAr: 'طقم قدور طبخ', nameEn: 'Cookware Pot Set',
    descriptionAr: `طقم قدور غير لاصقة بأغطية زجاجية. ${DEMO_AR}`,
    descriptionEn: `Non-stick cookware set with glass lids. ${DEMO_EN}`,
    priceYer: 21500, tags: ['قدور', 'طبخ', 'cookware', 'pots'], isDemo: true,
    variants: [
      variant('var-cookware-5pc', 'DEMO-HOME-001-5PC', '5 قطع', '5 pieces', 0, 9, { size: '5pc' }),
      variant('var-cookware-8pc', 'DEMO-HOME-001-8PC', '8 قطع', '8 pieces', 14000, 3, { size: '8pc' }),
    ],
  },
  {
    id: 'prod-electric-kettle', sku: 'DEMO-HOME-002', categoryId: 'cat-home', sellerId: 'seller-aden-demo',
    nameAr: 'غلاية كهربائية', nameEn: 'Electric Kettle',
    descriptionAr: `غلاية سريعة الغليان بسعة عائلية. ${DEMO_AR}`,
    descriptionEn: `Fast-boiling family-size kettle. ${DEMO_EN}`,
    priceYer: 6900, tags: ['غلاية', 'kettle', 'شاي'], isDemo: true,
    variants: [
      variant('var-kettle-white', 'DEMO-HOME-002-W', '1.7 لتر - أبيض', '1.7 L - White', 0, 21, { size: '1.7L', color: 'أبيض' }),
      variant('var-kettle-black', 'DEMO-HOME-002-B', '1.7 لتر - أسود', '1.7 L - Black', 300, 17, { size: '1.7L', color: 'أسود' }),
    ],
  },
  {
    id: 'prod-blender', sku: 'DEMO-HOME-003', categoryId: 'cat-home', sellerId: 'seller-taiz-demo',
    nameAr: 'خلاط كهربائي', nameEn: 'Electric Blender',
    descriptionAr: `خلاط قوي للعصائر والصلصات. ${DEMO_AR}`,
    descriptionEn: `Powerful blender for juices and sauces. ${DEMO_EN}`,
    priceYer: 15800, tags: ['خلاط', 'blender', 'عصير'], isDemo: true,
    variants: [
      variant('var-blender-basic', 'DEMO-HOME-003-BASIC', '1.5 لتر', '1.5 L', 0, 11, { size: '1.5L' }),
      variant('var-blender-grinder', 'DEMO-HOME-003-GRINDER', '1.5 لتر مع مطحنة', '1.5 L with grinder', 4500, 7, { size: '1.5L', accessory: 'مطحنة' }),
    ],
  },
];

const SEED_TIME = '2026-12-18T00:00:00.000Z';
export const DEMO_PRODUCTS: Product[] = SEED_PRODUCTS.map((seed) => ({
  ...seed,
  status: 'published' as const,
  images: [],
  lowStockThreshold: 5,
  version: 0,
  createdAt: SEED_TIME,
  updatedAt: SEED_TIME,
  deletedAt: null,
  variants: seed.variants.map((v) => ({ ...v, isActive: true })),
}));

/** قاعدة كوبون أول طلب المزروعة في جدول coupons؛ التشغيل يقرأ الصف فقط.
 * الدفعة 19: القيم نفسها، تحمّل منصة ومرة لكل عميل وموسوم تجريبي. */
export const FIRST_ORDER_COUPON: CouponRule = {
  code: 'FIRST10',
  titleAr: 'كوبون أول طلب (تجريبي)',
  titleEn: 'First-order coupon (demo)',
  discountType: 'percent',
  percentOff: 10,
  fixedDiscountYer: 0,
  maxDiscountYer: 5_000,
  minSubtotalYer: 10_000,
  firstOrderOnly: true,
  freeDelivery: false,
  discountBearer: 'platform',
  visibility: 'public',
  targetCustomerId: null,
  ownerType: 'admin',
  ownerSellerId: null,
  scopeSellerId: null,
  scopeCategoryId: null,
  scopeProductId: null,
  usageLimitTotal: null,
  usageLimitPerCustomer: 1,
  isDemo: true,
  validFrom: '2026-12-01T00:00:00.000Z',
  validUntil: '2027-12-31T23:59:59.999Z',
};

/**
 * الدفعة 40: كتالوج تهيئة بائع وسائق وتدريب تشغيلي — محتوى
 * تجريبي موسوم isDemo بانتظار محتوى حقيقي بقرار شهاب.
 * مستندات وصفية فقط: لا ملفات ولا أرقام هوية/جواز/رخصة.
 * Seed ينشئ عند الغياب فقط فلا يصفّر ضبط إدارة (درجة نجاح/
 * محاولات/مدة شهادة/تفعيل) ولا يزرع تقدماً أو شهادات.
 */
export interface OnboardingCatalogTrack {
  id: string;
  role: 'seller' | 'driver';
  titleAr: string;
  titleEn: string;
  descriptionAr: string;
  steps: { id: string; kind: string; titleAr: string; descriptionAr: string }[];
  documents: {
    id: string; code: string; titleAr: string; titleEn: string;
    descriptionAr: string; isRequired: boolean;
  }[];
  lessons: { id: string; titleAr: string; bodyAr: string }[];
  questions: {
    id: string; questionAr: string; options: string[]; correctIndex: number;
  }[];
}

const ONBOARDING_STEPS = (
  profileTitle: string,
  profileDesc: string,
): OnboardingCatalogTrack['steps'] => [
  { id: 'profile', kind: 'profile', titleAr: profileTitle, descriptionAr: profileDesc },
  {
    id: 'documents', kind: 'documents', titleAr: 'المستندات الوصفية',
    descriptionAr: 'قدّم وصفاً نصياً لكل مستند مطلوب ومرجعاً خارجياً غير حساس إن وجد — بلا ملفات وبلا أرقام هوية أو جواز أو رخصة.',
  },
  {
    id: 'training', kind: 'training', titleAr: 'التدريب التشغيلي',
    descriptionAr: 'اقرأ الدروس العربية القصيرة وأكملها كلها قبل الاختبار.',
  },
  {
    id: 'quiz', kind: 'quiz', titleAr: 'الاختبار القصير',
    descriptionAr: 'أسئلة اختيار من متعدد بدرجة نجاح معلنة ومحاولات محدودة مسجلة، ولا تُكشف الإجابات الصحيحة.',
  },
  {
    id: 'review', kind: 'review', titleAr: 'مراجعة الإدارة والشهادة',
    descriptionAr: 'تراجع الإدارة مستنداتك الوصفية وتقدمك؛ الاعتماد ثم الإكمال يصدران شهادة داخلية برمز تحقق.',
  },
];

export const ONBOARDING_CATALOG: readonly OnboardingCatalogTrack[] = [
  {
    id: 'onboarding-track-seller',
    role: 'seller',
    titleAr: 'تهيئة البائع وتدريبه التشغيلي (تجريبي موسوم)',
    titleEn: 'Seller onboarding and operational training (labeled demo)',
    descriptionAr:
      'مسار تهيئة بائع المتجر: مستندات وصفية وتدريب قصير واختبار ومراجعة إدارة وشهادة داخلية. المحتوى تجريبي موسوم بانتظار محتوى حقيقي بقرار صاحب المشروع، والتهيئة ليست شرط تفعيل للمتجر بعد.',
    steps: ONBOARDING_STEPS(
      'بيانات المتجر',
      'متجرك القائم مرتبط بحسابك؛ تأكد أن اسم المتجر وبيانات التواصل في طلب الانضمام صحيحة قبل التقديم.',
    ).map((s) => ({ ...s, id: `onb-step-seller-${s.id}` })),
    documents: [
      {
        id: 'onb-doc-seller-commercial-registration',
        code: 'commercial_registration',
        titleAr: 'سجل تجاري (وصفي فقط)',
        titleEn: 'Commercial registration (descriptive only)',
        descriptionAr: 'صف حالة سجلك التجاري نصياً (قائم/قيد الإصدار/لا يوجد بعد) ومرجعاً خارجياً غير حساس إن وجد — بلا رقم سجل وبلا ملف.',
        isRequired: true,
      },
      {
        id: 'onb-doc-seller-owner-identity',
        code: 'owner_identity',
        titleAr: 'إثبات هوية مالك المتجر (وصفي فقط)',
        titleEn: 'Store owner identity (descriptive only)',
        descriptionAr: 'أكّد وصفياً أن لديك إثبات هوية سارياً ستعرضه عند الطلب الرسمي — لا تكتب رقم الهوية ولا ترفع صورة هنا.',
        isRequired: true,
      },
      {
        id: 'onb-doc-seller-store-location',
        code: 'store_location',
        titleAr: 'موقع المتجر (وصفي)',
        titleEn: 'Store location (descriptive)',
        descriptionAr: 'صف موقع متجرك أو مخزنك بالمحافظة والمديرية والحي نصياً دون عنوان سكني دقيق.',
        isRequired: false,
      },
      {
        id: 'onb-doc-seller-tax-card',
        code: 'tax_card',
        titleAr: 'بطاقة ضريبية (وصفي، اختياري)',
        titleEn: 'Tax card (descriptive, optional)',
        descriptionAr: 'إن وجدت بطاقة ضريبية صف حالتها نصياً فقط — بلا رقم وبلا ملف.',
        isRequired: false,
      },
    ],
    lessons: [
      {
        id: 'onb-lesson-seller-products',
        titleAr: 'إدارة المنتجات والمخزون بصدق',
        bodyAr: 'انشر منتجاً بصورة وسعر ومخزون حقيقيين فقط، وحدّث المخزون فور نفاد أي متغير حتى لا يُباع ما لا تملكه. المنتج الموقوف أو المخفي لا يظهر للعميل، وتنبيه المخزون المنخفض يساعدك على التجهيز المبكر. (درس تجريبي موسوم)',
      },
      {
        id: 'onb-lesson-seller-orders',
        titleAr: 'تنفيذ الطلبات والتجهيز في الوقت',
        bodyAr: 'أكّد الطلب الجديد ثم جهّزه بعناية وراجع العناصر والكميات قبل الخروج للتوصيل. الدفع عند الاستلام والتحويل اليدوي المعتمد مساران منفصلان: لا تجهّز طلب تحويل قبل اعتماد الإدارة للإيصال. (درس تجريبي موسوم)',
      },
      {
        id: 'onb-lesson-seller-after-sales',
        titleAr: 'الإرجاع والمنازعات والتعامل مع العميل',
        bodyAr: 'رد على منازعات العميل بأدب ووقائع، وافحص الإرجاع المستلم عنصراً عنصراً: الصالح وحده يعود للمخزون. الاسترداد قرار منفصل باعتماد وتنفيذ موثقين، ولا تعد العميل برد نقدي فوري خارج النظام. (درس تجريبي موسوم)',
      },
    ],
    questions: [
      {
        id: 'onb-q-seller-1',
        questionAr: 'متى تجهّز طلباً دفعُه تحويل يدوي؟',
        options: [
          'فور رفع العميل الإيصال',
          'بعد اعتماد الإدارة للإيصال فقط',
          'قبل تأكيد الطلب',
          'عند وصول السائق',
        ],
        correctIndex: 1,
      },
      {
        id: 'onb-q-seller-2',
        questionAr: 'نفد مخزون متغير منشور، ما التصرف الصحيح؟',
        options: [
          'تركه منشوراً حتى يطلب العميل',
          'رفع سعره فقط',
          'تحديث المخزون أو إخفاؤه فوراً',
          'حذف المتجر',
        ],
        correctIndex: 2,
      },
      {
        id: 'onb-q-seller-3',
        questionAr: 'عند فحص إرجاع مستلم، ما الذي يعود إلى المخزون؟',
        options: [
          'كل العناصر مهما كانت حالتها',
          'العناصر الصالحة فقط بعد الفحص',
          'العناصر التالفة فقط',
          'لا شيء أبداً',
        ],
        correctIndex: 1,
      },
      {
        id: 'onb-q-seller-4',
        questionAr: 'ما الذي لا تكتبه أبداً في مستندات التهيئة الوصفية؟',
        options: [
          'وصف حالة السجل التجاري',
          'المحافظة والمديرية',
          'رقم الهوية أو صورة ملف',
          'مرجع خارجي غير حساس',
        ],
        correctIndex: 2,
      },
      {
        id: 'onb-q-seller-5',
        questionAr: 'عميل فتح منازعة على طلبك، أول خطوة؟',
        options: [
          'تجاهلها حتى تُغلق',
          'الرد بوقائع وأدلة داخل النظام',
          'طلب تحويل خارج المنصة',
          'إلغاء كل طلباته',
        ],
        correctIndex: 1,
      },
    ],
  },
  {
    id: 'onboarding-track-driver',
    role: 'driver',
    titleAr: 'تهيئة السائق وتدريبه التشغيلي (تجريبي موسوم)',
    titleEn: 'Driver onboarding and operational training (labeled demo)',
    descriptionAr:
      'مسار تهيئة سائق التوصيل: مستندات وصفية وتدريب قصير واختبار ومراجعة إدارة وشهادة داخلية. المحتوى تجريبي موسوم بانتظار محتوى حقيقي بقرار صاحب المشروع، والتهيئة ليست شرط تعيين مهام بعد.',
    steps: ONBOARDING_STEPS(
      'حساب السائق',
      'حسابك سائق قائم في المنصة؛ تأكد أن رقم هاتفك للتواصل صحيح قبل تقديم التهيئة.',
    ).map((s) => ({ ...s, id: `onb-step-driver-${s.id}` })),
    documents: [
      {
        id: 'onb-doc-driver-license',
        code: 'driving_license',
        titleAr: 'رخصة قيادة (وصفي فقط)',
        titleEn: 'Driving license (descriptive only)',
        descriptionAr: 'صف حالة رخصتك نصياً (سارية/قيد التجديد) وفئتها إن أردت — لا تكتب رقم الرخصة ولا ترفع صورة هنا.',
        isRequired: true,
      },
      {
        id: 'onb-doc-driver-identity',
        code: 'driver_identity',
        titleAr: 'إثبات هوية السائق (وصفي فقط)',
        titleEn: 'Driver identity (descriptive only)',
        descriptionAr: 'أكّد وصفياً أن لديك إثبات هوية سارياً ستعرضه عند الطلب الرسمي — لا تكتب رقم الهوية ولا ترفع صورة هنا.',
        isRequired: true,
      },
      {
        id: 'onb-doc-driver-vehicle',
        code: 'vehicle_ownership',
        titleAr: 'مركبة التوصيل (وصفي)',
        titleEn: 'Delivery vehicle (descriptive)',
        descriptionAr: 'صف مركبتك نوعاً وملكية أو تفويضاً نصياً دون رقم لوحة أو رقم هيكل.',
        isRequired: false,
      },
      {
        id: 'onb-doc-driver-insurance',
        code: 'vehicle_insurance',
        titleAr: 'تأمين المركبة (وصفي، اختياري)',
        titleEn: 'Vehicle insurance (descriptive, optional)',
        descriptionAr: 'إن وجد تأمين صف حالته نصياً فقط — بلا رقم وثيقة وبلا ملف.',
        isRequired: false,
      },
    ],
    lessons: [
      {
        id: 'onb-lesson-driver-tasks',
        titleAr: 'قبول المهام والتواصل الآمن',
        bodyAr: 'اقبل المهمة المعيّنة لك فقط أو ارفضها بسبب موثق، وبيانات العميل تظهر بقدر ما يلزم التوصيل أثناء مهمة مقبولة نشطة. حدّث حالة الشحنة خطوة خطوة بلا قفز. (درس تجريبي موسوم)',
      },
      {
        id: 'onb-lesson-driver-cod',
        titleAr: 'تحصيل النقد عند الاستلام وتسويته',
        bodyAr: 'حصّل مبلغ الطلب كاملاً أو سجّل الجزئي/الرفض بسبب موثق، ولا تسلّم قبل اكتمال التحصيل أو توثيق النقص. النقد بيدك أمانة تُسوّى مع الإدارة عند التوريد. (درس تجريبي موسوم)',
      },
      {
        id: 'onb-lesson-driver-delivery',
        titleAr: 'إثبات التسليم والسلامة على الطريق',
        bodyAr: 'التسليم يثبت برمز العميل وحده ولا تطلب الرمز قبل الوصول الفعلي. قد بهدوء وحافظ على الطرود من التلف، وأبلغ الإدارة فوراً عن أي تعذر بسبب واضح. (درس تجريبي موسوم)',
      },
    ],
    questions: [
      {
        id: 'onb-q-driver-1',
        questionAr: 'متى تظهر بيانات تواصل العميل كاملة للسائق؟',
        options: [
          'قبل قبول المهمة',
          'أثناء مهمة مقبولة نشطة بقدر التوصيل',
          'بعد انتهاء المهمة دائماً',
          'لأي سائق في المنصة',
        ],
        correctIndex: 1,
      },
      {
        id: 'onb-q-driver-2',
        questionAr: 'دفع العميل جزءاً من مبلغ COD فقط، ما التصرف؟',
        options: [
          'تسجيل تحصيل كامل',
          'رفض التسليم بلا توثيق',
          'تسجيل تحصيل جزئي بسبب موثق',
          'دفع الباقي من جيبك صامتاً',
        ],
        correctIndex: 2,
      },
      {
        id: 'onb-q-driver-3',
        questionAr: 'بمَ يثبت التسليم للعميل؟',
        options: [
          'بصورة الطرد فقط',
          'برمز التسليم الذي عند العميل وحده',
          'بمكالمة هاتفية',
          'بتوقيع البائع',
        ],
        correctIndex: 1,
      },
      {
        id: 'onb-q-driver-4',
        questionAr: 'ما الذي لا تكتبه أبداً في مستندات التهيئة الوصفية؟',
        options: [
          'وصف حالة الرخصة',
          'نوع المركبة',
          'رقم الرخصة أو رقم الهوية',
          'مرجع خارجي غير حساس',
        ],
        correctIndex: 2,
      },
      {
        id: 'onb-q-driver-5',
        questionAr: 'تعذّر الوصول إلى العميل، ما الخطوة الصحيحة؟',
        options: [
          'ترك الطرد عند الباب صامتاً',
          'تسجيل تعذر بسبب واضح وإبلاغ الإدارة',
          'تسليم الطرد لجار بلا توثيق',
          'إلغاء المهمة من عندك',
        ],
        correctIndex: 1,
      },
    ],
  },
] as const;
