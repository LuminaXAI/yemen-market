# Yemen Market | متجر اليمن

![Yemen Market interface showcase](docs/interface-showcase.svg)

**A multi-vendor e-commerce platform built for Yemen by Shihap Wahan (شهاب وهان).**

Yemen Market brings customers, sellers, drivers and administrators into one Arabic-first platform designed for cash-on-delivery, WhatsApp-friendly commerce, lightweight pages and delivery across Sana'a neighborhoods.

**منصة تجارة إلكترونية متعددة البائعين صُممت لليمن بواسطة شهاب وهان**، تجمع العميل والبائع والسائق والإدارة في نظام واحد، مع دفع عند الاستلام وتجربة عربية RTL وإنجليزية LTR وصفحات خفيفة تناسب الإنترنت الضعيف.

## Interfaces | الواجهات

- **Customer storefront:** dense product discovery, search, categories, offers, prices, favorites, cart, checkout and order tracking.
- **Seller center:** products, inventory, orders, offers, returns, settlements and reports.
- **Driver app:** assigned shipments, pickup and delivery confirmation, cash collection and delivery notes.
- **Admin console:** marketplace operations, sellers, drivers, fees, support, content, risk review and audit logs.
- **واجهة العميل:** بحث وتصنيفات وعروض ومنتجات وأسعار ومفضلة وسلة وإتمام وتتبع طلب.
- **واجهة البائع:** منتجات ومخزون وطلبات وعروض وإرجاعات وتسويات وتقارير.
- **واجهة السائق:** شحنات واستلام وتسليم وتحصيل نقدي وملاحظات توصيل.
- **واجهة الإدارة:** تشغيل السوق والبائعين والسائقين والرسوم والدعم والمحتوى والمخاطر والتدقيق.


## Screenshots | لقطات الواجهات

Real interface screenshots after the 27 December 2026 redesign (demo data is labeled in the app).

| Customer storefront | Products | Seller center |
|---|---|---|
| ![Customer storefront](docs/screenshots/store-430-ar.svg) | ![Products](docs/screenshots/store-products-430-ar.svg) | ![Seller center](docs/screenshots/seller-430-ar.svg) |

| Driver app | Admin console | English storefront |
|---|---|---|
| ![Driver app](docs/screenshots/driver-430-ar.svg) | ![Admin console](docs/screenshots/admin-430-ar.svg) | ![English storefront](docs/screenshots/store-430-en.svg) |

## Technology

- NestJS API with PostgreSQL and Prisma as the source of truth
- Four Next.js interfaces: store, seller, driver and admin
- Arabic RTL by default, English LTR selectable
- PWA support for all four roles
- Transactional outbox, idempotency, audit trails and role-based access control
- Docker and production-hardening guides under `infra/` and `docs/`

## Project status

This is an actively developed platform, not a claim of a live commercial launch. Demo data is clearly labeled, payment and delivery integrations remain behind adapters until real contracts and credentials exist, and the Sana'a launch checklist still requires owner decisions. Interface tests passed **558/558** after the 27 December 2026 redesign.

هذا مشروع قيد التطوير وليس إعلان إطلاق تجاري. البيانات التجريبية موسومة، وربط الدفع والتوصيل الحقيقي يبقى خلف محولات حتى تتوفر العقود والمفاتيح الرسمية. اختبارات الواجهات بعد إعادة تصميم 27 ديسمبر 2026: **558/558**.

## Repository guide

- `apps/store` — customer storefront
- `apps/seller` — seller center
- `apps/driver` — driver interface
- `apps/admin` — administration console
- `services/api` — NestJS API and Prisma schema/migrations
- `docs/API.md` — API documentation
- `docs/DECISIONS.md` — architecture and product decisions
- `docs/PROJECT-HISTORY.md` — full development history
- `docs/SANAA-PILOT-LAUNCH.md` — Sana'a pilot launch checklist

## Author

**Shihap Wahan — شهاب وهان**  
Artificial Intelligence undergraduate, Al-Razi University, Yemen.  
GitHub: [@LuminaXAI](https://github.com/LuminaXAI)

## Security

No real credentials, customer data or production secrets belong in this repository. Copy `.env.example` files for local configuration and never commit a real `.env`.
