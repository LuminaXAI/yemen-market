-- DB-1: توحيد اسم عمود الوسوم snake_case دون فقد بيانات
ALTER TABLE "product_tags" RENAME COLUMN "productId" TO "product_id";
