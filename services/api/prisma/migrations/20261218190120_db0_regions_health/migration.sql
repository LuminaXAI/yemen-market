-- CreateTable
CREATE TABLE "system_metadata" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_metadata_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "governorates" (
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "governorates_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "districts" (
    "code" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "is_sample" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "districts_pkey" PRIMARY KEY ("governorate_code","code")
);

-- CreateIndex
CREATE UNIQUE INDEX "governorates_sort_order_key" ON "governorates"("sort_order");

-- CreateIndex
CREATE INDEX "governorates_name_ar_idx" ON "governorates"("name_ar");

-- CreateIndex
CREATE INDEX "governorates_name_en_idx" ON "governorates"("name_en");

-- CreateIndex
CREATE INDEX "districts_name_ar_idx" ON "districts"("name_ar");

-- CreateIndex
CREATE INDEX "districts_name_en_idx" ON "districts"("name_en");

-- CreateIndex
CREATE INDEX "districts_governorate_code_is_sample_idx" ON "districts"("governorate_code", "is_sample");

-- CreateIndex
CREATE UNIQUE INDEX "districts_governorate_code_sort_order_key" ON "districts"("governorate_code", "sort_order");

-- AddForeignKey
ALTER TABLE "districts" ADD CONSTRAINT "districts_governorate_code_fkey" FOREIGN KEY ("governorate_code") REFERENCES "governorates"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
