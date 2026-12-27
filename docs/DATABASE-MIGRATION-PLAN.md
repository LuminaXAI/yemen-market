# خطة نقل Yemen Market إلى PostgreSQL + Prisma

> **اكتملت الخطة (18 ديسمبر 2026):** نُفّذت DB-0..DB-7 كلها؛
> أُزيلت التنفيذات الذاكرية ومفتاح التبديل وصار PostgreSQL/Prisma
> مصدر الحقيقة الوحيد. هذه الوثيقة سجل تاريخي للخطة كما كُتبت،
> والحالة الحالية في `docs/DATABASE.md` وتقرير الإغلاق
> `docs/DB-7-REPORT.md`.

التاريخ: 18 ديسمبر 2026. الحالة: **خطة وفحص فقط — لم يُغيَّر كود التطبيق
ولم يبدأ أي ترحيل بعد.** الأولوية الجديدة بقرار صاحب المشروع: قاعدة بيانات
دائمة قبل أي ميزة ذاكرية جديدة (تسجيل البائع واعتماده مؤجل حتى اكتمال
النقل)، لأن كل البيانات الحالية تختفي عند إعادة تشغيل الـAPI.

المنجز حتى الآن: **8 دفعات** (تأسيس، مديريات/كتالوج/طلب COD، هوية،
منتجات بائع، سلة/عناوين/إتمام/كوبون، توصيل/COD، لوحة إدارة، متجر عميل،
بوابة بائع) فوق API واحد وثلاث واجهات ويب.

---

## 1) الوضع الحالي — كل البيانات الذاكرية وملفاتها

لا توجد قاعدة بيانات ولا Prisma ولا Docker Compose في المشروع بعد
(لا `schema.prisma` ولا ملف compose؛ `.env.example` يذكر `DATABASE_URL`
كقيمة وهمية فقط). كل حالة الـAPI داخل ذاكرة العملية:

| النطاق | الملفات | ما يُخزَّن ذاكرياً | يختفي عند إعادة التشغيل |
|---|---|---|---|
| الهوية | `services/api/src/auth/auth.repository.ts`، `auth.types.ts`، `auth.service.ts` | `users` (Map)، `otpChallenges` (مصفوفة)، `refreshSessions` (Map)، `auditLog`؛ بذرة 7 مستخدمين تجريبيين موسومين | كل الحسابات المسجلة، جلسات Refresh، تحديات OTP، سجل التدقيق |
| الكتالوج | `catalog/catalog.repository.ts`، `catalog.types.ts`، `catalog.service.ts`، `seller-products/seller-products.service.ts` | `categories` (6)، `sellers` (5 تجريبيين)، `products` (18 منتجاً بمتغيرات ومخزون وصور ووسوم)، `productAudit` | منتجات البائعين الحقيقية وتعديلاتها والمخزون الحالي وسجل تدقيقها |
| الطلبات | `orders/orders.service.ts` (المستودع داخل ملف الخدمة)، `orders.types.ts` | `orders` (Map) بعناصر ولقطات عنوان وسجل تدقيق مضمّن؛ رقم الطلب يُشتق من عدد الطلبات | كل الطلبات وسجلاتها، ويُعاد ترقيم الطلبات من الصفر |
| السلة والإتمام | `checkout/checkout.repository.ts`، `checkout.types.ts`، `checkout.service.ts` | `carts`، `addresses`، `redemptions`، `couponAudit`، `idempotency` (Maps/مصفوفات) + قفل إتمام لكل عميل `locks` داخل الخدمة | السلال والعناوين واستخدامات الكوبون ومفاتيح عدم التكرار |
| التوصيل وCOD | `delivery/delivery.repository.ts`، `delivery.types.ts`، `delivery.service.ts` | `shipments`، `collections`، `notifications`؛ سجل تدقيق الشحنة وحقول تحصيل/تسوية مضمّنة في الشحنة | الشحنات والتحصيلات والتسويات والإشعارات |
| المناطق | `regions/governorates.data.ts` (22 محافظة)، `regions/districts.data.ts` (26 مديرية عيّنة موسومة)، `regions.service.ts` | بيانات مرجعية ثابتة في الكود (لا حالة مستخدم) | لا شيء — لكن لا يمكن استكمال المديريات من الإدارة |
| واجهات الويب | `apps/admin|store|seller/app/api/[...path]/route.ts` | مجموعة `revokedAccess` ذاكرية لإبطال رمز الوصول عند الخروج في كل BFF | يعود رمز وصول مُبطَل صالحاً حتى انتهاء عمره القصير (15 دقيقة) |

نقاط قوة تُسهّل النقل: كل نطاق خلف واجهة Repository
(`AuthRepository`، `CatalogRepository`، `OrdersRepository`،
`CheckoutRepository`، `DeliveryRepository`) بعقود API ثابتة، والخدمات
لا تعرف مصدر البيانات. الاستثناءان: مستودع الطلبات داخل
`orders.service.ts` ومستودع التوصيل يُحقن بكلاسه مباشرة لا برمز واجهة —
يُوحَّدان أثناء النقل. المعرفات نصية (`prod-…`، `seller-…-demo`)،
والمال أعداد صحيحة بالريال، والأوقات ISO — كلها تنتقل كما هي دون كسر عقد.

الاختبارات الحالية (أُعيد تشغيلها في هذا الفحص): **134/134** في
`services/api/test/` (8 ملفات: app، auth، catalog، checkout، delivery،
districts، orders، seller-products) + 23 اختبار واجهات
(إدارة 5، متجر 5، بائع 13). هذه هي شبكة الأمان: يجب أن تمر كما هي
على تنفيذ PostgreSQL دون تغيير توقعاتها إلا ما يخص الاستمرارية.

## 2) توفر الأدوات في البيئة — فحص فعلي 18 ديسمبر 2026

- نظام Ubuntu 24.04.5، Node v24.22.1، npm 10.9.4، git 2.43 — متاحة.
- **PostgreSQL غير مثبت**: لا `psql` ولا `postgres` ولا `initdb` ولا
  `pg_dump`. **Docker وPodman غير متاحين** أيضاً.
- `apt`/`apt-get` موجودان ونعمل بصلاحية root، لكن قوائم الحزم فارغة
  (`apt-cache` لا يعيد شيئاً): التثبيت يحتاج `apt-get update` أولاً
  ولم يُنفَّذ في خطوة الخطة هذه، فلا ادعاء أن التثبيت نجح أو سينجح.
- شبكة npm تعمل فعلياً (استُعلم عن الحزم): `prisma` أحدث وسم `latest`
  هو `8.0.0-rc.45` (مرشّح إصدار لا مستقر!) بينما `@prisma/client`
  الأحدث `7.10.1` ووسم `prev` لأداة CLI هو `7.10.1` أيضاً —
  **يجب تثبيت زوج متطابق مستقر (7.10.1/7.10.1) وعدم أخذ `latest`
  الأعمى**، مع `@prisma/adapter-pg` و`pg` بنفس الجيل عند الحاجة.
- `@electric-sql/pglite` 0.6.3 متاح على npm: PostgreSQL حقيقي مجمّع
  WASM يعمل داخل Node دون تثبيت، مع حفظ على القرص اختيارياً.
- `embedded-postgres` أحدثه `19.0.0-beta.20`: ينزّل ثنائيات PostgreSQL
  حقيقية ويشغّلها من Node — لكنه بيتا برقم إصدار PostgreSQL مستقبلي،
  فيحتاج تثبيت إصدار مجرَّب فعلياً قبل الاعتماد.
- مساحة قرص وفيرة (147GB حرة)، ذاكرة 7.8GB أغلبها مستخدم وقت الفحص.

### خيارات التشغيل المحلي الحقيقية (دون إنفاق)

| الخيار | الحقيقة | الصالح له | غير الصالح له |
|---|---|---|---|
| PostgreSQL عبر apt (Ubuntu 24.04) | خادم حقيقي كامل؛ يحتاج `apt-get update` ثم تثبيت، والثنائيات خارج `~/workspace` قد تختفي عند استبدال بيئة البناء، بينما مجلد البيانات يوضع داخل مساحة العمل ليبقى | تطوير واختبار ترحيلات Prisma كاملاً (migrate + shadow DB) | بيئة إنتاج؛ الاعتماد على بقاء الثنائيات |
| `embedded-postgres` (devDependency) | ثنائيات PostgreSQL حقيقية داخل `node_modules` في مساحة العمل، تشغيل/إيقاف من سكربت | اختبارات تكامل وCI محلي قابل للتكرار دون Docker | إنتاج؛ وإصداره الحالي بيتا فيُثبَّت ويُجرَّب |
| PGlite (WASM) | PostgreSQL داخل عملية Node، حفظ قرصي ممكن، اتصال واحد فعلياً | اختبارات وحدة/تكامل سريعة وفحص مخطط | محاكاة تزامن متعدد الاتصالات، تشغيل خادم API إنتاجي، ترحيلات Prisma القياسية دون محوّل مثبت |
| قاعدة مستضافة مدارة | الأصح إنتاجياً (نسخ احتياطي/PITR جاهز) | الإطلاق الحقيقي | الآن: يحتاج حساباً وربما إنفاقاً — خارج تصريح هذه الخطوة |

**التوصية:** خطوة تنفيذية أولى صغيرة تثبت الطريق على PostgreSQL حقيقي
محلي (apt إن نجح التثبيت، وإلا `embedded-postgres` مثبّت الإصدار)
للتطوير والاختبارات، وPGlite خيار مسرّع لاختبارات لاحقة لا أساساً.
الإنتاج لاحقاً على PostgreSQL مدار أو خادم مخصص بقرار وإنفاق منفصلين.

## 3) مخطط قاعدة البيانات المقترح

مبادئ: معرفات نصية كما هي (`text` PK) حفاظاً على عقود API والبذرة؛
`created_at/updated_at timestamptz`؛ مال `integer` بالريال مع
`currency char(3)` وقيد `= 'YER'` حالياً؛ حالات `text` مع قيود
`CHECK` (أو enums Prisma) تطابق الأنواع الحالية حرفياً؛ حذف منطقي
حيث هو موجود اليوم؛ لقطات الطلب تبقى أعمدة/JSONB موثقة لا علاقات
حية حتى لا يتغير طلب قديم بتغيّر الكتالوج.

### الجداول والعلاقات

- **المناطق:** `governorates(code PK, name_ar, name_en)`،
  `districts(code, governorate_code FK, name_ar, name_en, is_sample,
  PK(governorate_code, code))`.
- **الهوية:** `users(id PK, phone unique, name_ar, role, seller_id FK
  nullable, is_demo, …)`، `otp_challenges(id, phone, code_hash,
  attempts, max_attempts, expires_at, consumed_at)`،
  `refresh_sessions(id, user_id FK, token_hash unique, expires_at,
  revoked_at, revoke_reason)`،
  `auth_audit_log(id, action, phone, user_id, role, at)`.
- **الكتالوج:** `sellers(id, name_ar, name_en, governorate_code FK,
  city_ar, city_en, is_demo)`، `categories(id, slug unique, name_ar,
  name_en, is_demo)`، `products(id, sku, category_id FK, seller_id FK,
  name_ar/en, description_ar/en, price_yer, status, suspended_by,
  suspension_reason_ar/en, low_stock_threshold, is_demo, deleted_at,
  …)`، `product_variants(id, product_id FK, sku, name_ar/en,
  price_delta_yer, stock, attributes jsonb, is_active)`،
  `product_images(id, product_id FK, url, storage_key, alt_ar, is_demo,
  sort_order)`، `product_tags(product_id FK, tag, PK(product_id, tag))`،
  `product_audit_log(id, product_id FK, seller_id, action, actor_user_id,
  actor_role, reason_ar/en, at)`.
- **السلة والعناوين:** `carts(customer_id PK/FK users, updated_at)`،
  `cart_items(customer_id FK, product_id, variant_id, quantity,
  unit_price_at_add_yer, snapshot names/seller, added_at, updated_at,
  PK(customer_id, product_id, variant_id))`،
  `customer_addresses(id, customer_id FK, label, recipient_name, phone,
  governorate_code, district_code, neighborhood, street, landmark,
  notes, is_default, …)`.
- **الكوبونات وعدم التكرار:** `coupons(code PK, percent_off,
  max_discount_yer, min_subtotal_yer, first_order_only, valid_from,
  valid_until)` (قاعدة FIRST10 تنتقل من الكود إلى صف)،
  `coupon_redemptions(id, customer_id FK, code FK, order_id FK unique,
  discount_yer, at)`، `coupon_audit_log(…)`،
  `idempotency_keys(customer_id, key, fingerprint, status, order_id FK,
  created_at, expires_at, PK(customer_id, key))`.
- **الطلبات:** `orders(id, customer_id FK, order_number unique,
  customer_name, phone, governorate_code, district_code, address,
  address_snapshot jsonb, notes, payment_method, status, subtotal_yer,
  discount_yer, coupon_code, delivery_fee_yer, total_yer, currency,
  …)`، `order_items(id, order_id FK, product_id, variant_id, seller_id,
  snapshot names, quantity, unit_price_yer, line_total_yer)`،
  `order_audit_log(id, order_id FK, action, actor_user_id, actor_role,
  from_status, to_status, at)`.
- **التوصيل وCOD:** `shipments(id, order_id FK, provider_code,
  provider_ref, is_demo_provider, driver_user_id FK, assignment_status,
  assignment_note, rejection_reason, status, failure_reason,
  proof_photo_key, signature_key, proof_is_demo, delivery_proof_method,
  delivery_proof_note, delivery_otp_hash, delivery_otp_ciphertext,
  delivery_otp_attempts, delivery_otp_max_attempts,
  delivery_otp_verified_at, cod_due_yer, currency, …)`،
  `shipment_audit_log(id, shipment_id FK, action, actor…, from_status,
  to_status, reason, at)` (طوابع الحالات تُشتق منه أو أعمدة
  `status_timestamps jsonb` موثقة)،
  `cod_collections(id, shipment_id FK, order_id FK, driver_user_id,
  outcome, amount_yer, reason, recorded_by_user_id/role, created_at)`،
  `cod_settlements(id, shipment_id FK, driver_user_id, amount_yer,
  note, recorded_by_user_id, created_at)` — دفتر تسويات صريح بدل
  عدّاد مضمّن فقط، ومجاميع الشحنة تُحسب/تُخزَّن كاشاً متسقاً داخل
  المعاملة نفسها.
- **الإشعارات:** `notifications(id, user_id FK, role, type, title_ar/en,
  order_id, order_number, shipment_id, channel, fcm_status, read_at,
  created_at)`، ولاحقاً `outbox_events` لأي إرسال خارجي موثوق.

### قيود وفهارس إلزامية

- فريد: `users.phone`، `categories.slug`،
  `products(seller_id, sku)` للغير محذوف (فهرس جزئي
  `WHERE deleted_at IS NULL`)، `product_variants` SKU فريد داخل
  منتجات البائع (يُفرض بفهرس على `(seller_id, sku)` بعد إضافة
  `seller_id` مكرراً موثقاً أو بفحص معاملة)، `orders.order_number`،
  `refresh_sessions.token_hash`، `coupon_redemptions(customer_id, code)`
  (مرة واحدة لكل عميل)، `idempotency_keys(customer_id, key)`،
  عنوان افتراضي واحد لكل عميل (فهرس جزئي `WHERE is_default`)،
  شحنة نشطة واحدة لكل طلب (فهرس جزئي على `order_id` حيث
  `assignment_status <> 'rejected' AND status NOT IN
  ('delivered','returned')`).
- قيود فحص: `stock >= 0`، `quantity > 0`، كل المبالغ `>= 0`،
  `discount_yer <= subtotal_yer`،
  `total_yer = subtotal_yer - discount_yer + delivery_fee_yer`،
  `line_total_yer = quantity * unit_price_yer`، حالات ضمن القوائم
  الحالية، `attempts <= max_attempts`.
- فهارس بحث: منتجات `(status, category_id)` و`(seller_id, status)`
  وفهرس نصي عربي/إنجليزي (`pg_trgm` على الاسمين لاحقاً بعد قياس)،
  طلبات `(customer_id, created_at desc)` و`(status, created_at)` و
  `(phone)`، عناصر طلب `(seller_id)` لطلبات البائع، شحنات
  `(driver_user_id, status)` و`(order_id)`، إشعارات
  `(user_id, read_at, created_at desc)`، OTP `(phone, created_at desc)`،
  تدقيقات `(entity_id, at)`.
- رقم الطلب: تسلسل/عدّاد يومي داخل معاملة
  (`order_number_counters(day PK, last_value)`) بدل الاشتقاق من عدد
  الطلبات، فيبقى `YM-YYYYMMDD-NNNN` فريداً بعد إعادة التشغيل والتزامن.

## 4) خطة ترحيل الخدمات على مراحل صغيرة (API ثابت)

كل مرحلة: تنفيذ Prisma خلف واجهة Repository نفسها، تشغيل مجموعة
الاختبارات الحالية كاملة عليها، تقرير قصير، ولا حذف للتنفيذ الذاكري
حتى تنجح مرحلته. مفتاح تبديل بيئة واحد أثناء الانتقال فقط
(`REPOSITORY_DRIVER=memory|prisma`) يُزال بعد اكتمال النقل حتى لا
يبقى مساران للأبد.

1. **DB-0 إثبات الطريق:** تثبيت/تشغيل PostgreSQL محلي حقيقي (apt أو
   embedded مثبّت)، Prisma زوج مستقر متطابق، `prisma/schema.prisma`
   بجدول صحة/مناطق فقط، ترحيلة أولى، Seed محافظات، واختبار إعادة
   تشغيل يثبت بقاء صف. لا لمس منطق التطبيق بعد.
2. **DB-1 المناطق والكتالوج قراءة:** `governorates/districts/
   categories/sellers/products/variants/images/tags` + Seed تجريبي
   موسوم مطابق للبذرة الحالية، وبحث/فلاتر SQL بنفس العقد.
3. **DB-2 الهوية:** users/OTP/Refresh/تدقيق؛ ترحيل المستخدمين
   التجريبيين الموسومين؛ إثبات بقاء جلسة Refresh بعد إعادة التشغيل
   وكشف إعادة الاستخدام.
4. **DB-3 منتجات البائع والمخزون:** كتابة المنتجات وحالاتها وتدقيقها،
   وحجز/تحرير مخزون شرطي ذري (انظر §5).
5. **DB-4 السلة والعناوين والكوبون وعدم التكرار:** carts/addresses/
   coupons/redemptions/idempotency بقيودها الفريدة.
6. **DB-5 الطلبات والإتمام:** orders/items/audit وعدّاد رقم الطلب،
   وإتمام شراء بمعاملة واحدة تشمل الحجز والكوبون والسلة وعدم التكرار.
7. **DB-6 التوصيل وCOD والإشعارات:** shipments/audit/collections/
   settlements/notifications بقيود الشحنة النشطة ودفتر التسوية.
8. **DB-7 إغلاق الذاكري:** إزالة التنفيذات الذاكرية ومفتاح التبديل
   وقفل الإتمام داخل العملية (تحل محله معاملات/قيود)، تحديث
   README/ROADMAP/DECISIONS، وتشغيل رحلات الويب الثلاث حية بعد
   إعادة تشغيل الـAPI والتحقق أن الحساب والمنتج والطلب باقون.

لا ترحيل بيانات حقيقية قائمة لأن لا بيانات إنتاج بعد؛ البذرة الحالية
تجريبية موسومة وتُعاد زراعتها، ولا يُدّعى نقل طلبات/حسابات وهمية
كأنها حقيقية.

## 5) المعاملات الحساسة — الضمان المطلوب لكل واحدة

- **إنشاء طلب وحجز مخزون:** معاملة واحدة: قفل صفوف المتغيرات بترتيب
  ثابت (منع deadlock) أو تحديث شرطي
  `UPDATE … SET stock = stock - qty WHERE id = ? AND stock >= qty`
  والتحقق من عدد الصفوف؛ فشل أي عنصر يُلغي الكل، فلا حجز جزئي ولا
  بيع زائد عند تزامن آخر قطعة.
- **الكوبون:** إدراج `coupon_redemptions` بقيد فريد
  `(customer_id, code)` داخل معاملة الإتمام نفسها؛ التزامن الثاني
  يفشل بالقيد لا بفحص سابق، وإلغاء الطلب لا يحذف الاستخدام (منع إساءة
  كما اليوم).
- **Idempotency:** مطالبة ذرية بإدراج صف `processing` بالمفتاح
  والبصمة قبل العمل أو داخل المعاملة؛ إعادة بنفس البصمة ترجع الطلب
  نفسه، وببصمة مختلفة 409، وانتهاء صلاحية موثق للمفاتيح القديمة.
  لا طلبان من ضغطتين متزامنتين.
- **الإلغاء:** انتقال حالة شرطي (`WHERE status IN (…قابلة للإلغاء)`)
  وتحرير مخزون مرة واحدة داخل المعاملة نفسها؛ إلغاءان متزامنان أو
  إلغاء ضد خروج للتوصيل: واحد فقط ينجح.
- **تعيين سائق:** فهرس جزئي شحنة نشطة واحدة لكل طلب + فحص حالة
  الطلب داخل المعاملة؛ تعيينان متزامنان: واحد ينجح والآخر 409.
  قبول/رفض وانتقالات الشحنة تحديثات شرطية بالحالة المتوقعة.
- **تحصيل وتسوية COD:** قفل صف الشحنة، إعادة حساب المستحق/المحصّل/
  المسوّى من الدفتر داخل المعاملة، إدراج تحصيل/تسوية وتحديث المجاميع
  ذرياً؛ لا تحصيل فوق المستحق ولا تسوية فوق المحصّل غير المسوّى عند
  التزامن. التسليم بوابة تحصيل/سبب نقص كما اليوم.
- **OTP وRefresh:** محاولات OTP تحديث شرطي ذري؛ تدوير Refresh
  تحديث شرطي `WHERE revoked_at IS NULL` وإدراج الجلسة الجديدة بمعاملة
  واحدة، وإعادة استخدام مُبطَل تُبطل كل جلسات المستخدم ذرياً.
  الرموز بصمات فقط كما اليوم.
- **رمز تسليم العميل:** اليوم يُخزَّن نصه داخلياً لعرضه لصاحب الطلب؛
  في قاعدة البيانات يُخزَّن مشفّراً (AES-GCM بمفتاح خارج القاعدة في
  البيئة) مع بصمته للتحقق، ولا يظهر في سجلات أو نسخ احتياطية مكشوفة.
- **الإشعارات:** تُكتب داخل معاملة الحدث نفسه؛ أي إرسال خارجي لاحق
  (FCM/SMS) عبر Outbox لا داخل المعاملة.

## 6) حماية البيانات والنسخ الاحتياطي والاستعادة

- `DATABASE_URL` سرّي في `.env`/مدير أسرار فقط، لا في الكود أو
  Drive أو التقارير؛ مستخدم قاعدة بأقل صلاحيات للتطبيق ومستخدم
  ترحيل منفصل، وTLS عند أي اتصال شبكي، وشبكة خاصة للإنتاج.
- ترحيلات Prisma مرقّمة في Git، `migrate deploy` في النشر، ولا
  `db push` إنتاجياً؛ كل ترحيلة قابلة للمراجعة ومتوافقة رجعياً خطوة
  واحدة (expand/contract) عند تغيير أعمدة حية.
- نسخ احتياطي: `pg_dump` مجدول محلياً للتجريبي، وإنتاجياً نسخ
  يومية + PITR (WAL) عند المزوّد، تشفير النسخ ونسخة خارج الخادم،
  و**تمرين استعادة فعلي** على قاعدة فارغة قبل الإطلاق وبعده دورياً —
  نسخة لم تُستعد ليست نسخة.
- احتفاظ/حذف: OTP وجلسات منتهية ومفاتيح عدم تكرار تُنظَّف مجدولاً؛
  سجلات التدقيق والطلبات والتحصيلات لا تُحذف؛ بيانات شخصية بأقل قدر
  (لا وثائق هوية في هذه المرحلة) وحق حذف/تصدير يُصمَّم قبل الإطلاق.
- بذرة تجريبية موسومة `is_demo=true` بمعرفات ثابتة وUpsert حتمي،
  محروسة بمتغير بيئة صريح وتُرفض في الإنتاج؛ لا حسابات تجريبية في
  قاعدة حقيقية.

## 7) المخاطر

- إصدارات Prisma: `latest` الحالي مرشّح إصدار (8.0.0-rc.45) لا يطابق
  العميل المستقر — تثبيت زوج متطابق وترقية مقصودة فقط.
- بيئة البناء: لا Docker ولا PostgreSQL مثبت؛ ثنائيات apt خارج مساحة
  العمل قد تختفي مع استبدال البيئة، و`embedded-postgres` بيتا،
  وPGlite اتصال واحد لا يحاكي التزامن — اختيار DB-0 يجب أن يثبت
  إعادة التشغيل والتزامن فعلياً لا نظرياً.
- تحويل أشكال مضمّنة (متغيرات/صور/وسوم/لقطات/تدقيق داخل الكائن) إلى
  جداول دون كسر عقد API أو ترتيب العناصر أو لقطات الطلبات.
- سباقات كانت مخفية بذاكرة عملية واحدة (قفل إتمام، حجز مخزون،
  ترقيم طلب) ستظهر مع اتصالات متعددة إن لم تُبنَ القيود والمعاملات
  من أول مرحلة.
- أداء بحث عربي وفهارس، ونمو جداول التدقيق/الإشعارات، وكلفة تشغيل
  قاعدة إنتاجية ونسخها — قرارات إطلاق لاحقة بلا إنفاق الآن.

## 8) اختبارات إلزامية قبل اعتبار النقل منجزاً

1. كل اختبارات API الحالية 134 واختبارات الواجهات 23 خضراء على
   تنفيذ PostgreSQL، دون إضعاف توقعات.
2. ترحيلة من قاعدة فارغة + Seed مرتين (حتمي بلا تكرار) + رفض Seed
   تجريبي في وضع إنتاج.
3. **إعادة تشغيل الخادم وبقاء البيانات:** حساب جديد ومنتج منشور وسلة
   وعنوان وطلب وشحنة وتحصيل وإشعار وجلسة Refresh — كلها موجودة
   بعد إعادة التشغيل، ورقم الطلب التالي لا يصطدم.
4. تزامن فعلي باتصالات متوازية: آخر قطعة مخزون، كوبون مرتين،
   إتمام بمفتاح عدم تكرار واحد، إلغاء ضد إلغاء/شحن، تعيين سائقين،
   تحصيلان/تسويتان، تدوير Refresh واحد مرتين، محاولات OTP متوازية.
5. فشل منتصف معاملة (حقن خطأ) لا يترك حجزاً أو خصماً أو طلباً جزئياً.
6. نسخ احتياطي واستعادة فعلية على قاعدة فارغة ومقارنة عدّادات
   وطلب معروف، وتمرين ترحيلة للأمام على نسخة من بيانات البذرة.
7. رحلات الويب الحية الثلاث (عميل/بائع/إدارة) بعد إعادة تشغيل
   الـAPI، بنفس سيناريوهات الدفعات 6–8.

## الخطوة التنفيذية الأولى بعد هذه الخطة

**DB-0 فقط:** إثبات PostgreSQL حقيقي محلي (محاولة apt أولاً وتوثيق
نتيجتها، وإلا `embedded-postgres` مثبّت الإصدار كاعتماد تطوير)،
تثبيت Prisma زوجاً مستقراً متطابقاً، مخطط مناطق/صحة وترحيلة أولى
وSeed محافظات، واختبار إعادة تشغيل يثبت بقاء البيانات — ثم تقرير
قبل لمس أي خدمة أعمال. تسجيل البائع واعتماده ينتظر اكتمال النقل.
