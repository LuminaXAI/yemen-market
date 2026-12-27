-- DB-0: قيود سلامة بيانات المناطق (Prisma لا يعبّر عن CHECK في المخطط)
ALTER TABLE "governorates"
  ADD CONSTRAINT "governorates_code_format"
    CHECK ("code" ~ '^[a-z][a-z-]{1,29}$'),
  ADD CONSTRAINT "governorates_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("name_en")) > 0),
  ADD CONSTRAINT "governorates_sort_order_nonnegative"
    CHECK ("sort_order" >= 0);

ALTER TABLE "districts"
  ADD CONSTRAINT "districts_code_format"
    CHECK ("code" ~ '^[a-z][a-z-]{1,29}$'),
  ADD CONSTRAINT "districts_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("name_en")) > 0),
  ADD CONSTRAINT "districts_sort_order_nonnegative"
    CHECK ("sort_order" >= 0);
