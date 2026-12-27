-- الدفعة 40: تهيئة بائع وسائق وتدريب تشغيلي.
-- مسارات بخطوات مرتبة ومستندات وصفية فقط (بلا ملفات وبلا
-- أرقام هوية/جواز/رخصة) ودروس واختبار قصير وشهادة داخلية.
-- المحتوى المزروع تجريبي موسوم، ولا تقدم/شهادات مزروعة،
-- والتهيئة ليست شرط تفعيل بعد (قرار شهاب) وقائمة الإطلاق 0/13.

CREATE TABLE "onboarding_tracks" (
    "id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "title_ar" TEXT NOT NULL,
    "title_en" TEXT NOT NULL,
    "description_ar" TEXT NOT NULL,
    "pass_score_percent" INTEGER NOT NULL DEFAULT 70,
    "max_quiz_attempts" INTEGER NOT NULL DEFAULT 3,
    "certificate_validity_days" INTEGER DEFAULT 365,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_demo" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by_user_id" TEXT,
    "updated_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_tracks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_tracks_role_valid" CHECK ("role" IN ('seller', 'driver')),
    CONSTRAINT "onboarding_tracks_values_valid" CHECK (
        "pass_score_percent" BETWEEN 1 AND 100
        AND "max_quiz_attempts" BETWEEN 1 AND 20
        AND ("certificate_validity_days" IS NULL
             OR "certificate_validity_days" BETWEEN 1 AND 3650)
        AND "version" >= 0)
);
CREATE UNIQUE INDEX "onboarding_tracks_role_key" ON "onboarding_tracks"("role");

CREATE TABLE "onboarding_steps" (
    "id" TEXT NOT NULL,
    "track_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "title_ar" TEXT NOT NULL,
    "description_ar" TEXT NOT NULL,
    "is_demo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_steps_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_steps_kind_valid" CHECK (
        "kind" IN ('profile', 'documents', 'training', 'quiz', 'review')),
    CONSTRAINT "onboarding_steps_sort_valid" CHECK ("sort_order" BETWEEN 1 AND 50)
);
CREATE UNIQUE INDEX "onboarding_steps_track_id_sort_order_key"
    ON "onboarding_steps"("track_id", "sort_order");
CREATE UNIQUE INDEX "onboarding_steps_track_id_kind_key"
    ON "onboarding_steps"("track_id", "kind");

CREATE TABLE "onboarding_document_requirements" (
    "id" TEXT NOT NULL,
    "track_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "title_ar" TEXT NOT NULL,
    "title_en" TEXT NOT NULL,
    "description_ar" TEXT NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT true,
    "is_demo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_document_requirements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_document_requirements_sort_valid"
        CHECK ("sort_order" BETWEEN 1 AND 50)
);
CREATE UNIQUE INDEX "onboarding_document_requirements_track_id_code_key"
    ON "onboarding_document_requirements"("track_id", "code");
CREATE UNIQUE INDEX "onboarding_document_requirements_track_id_sort_order_key"
    ON "onboarding_document_requirements"("track_id", "sort_order");

CREATE TABLE "onboarding_lessons" (
    "id" TEXT NOT NULL,
    "track_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "title_ar" TEXT NOT NULL,
    "body_ar" TEXT NOT NULL,
    "is_demo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_lessons_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_lessons_sort_valid" CHECK ("sort_order" BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX "onboarding_lessons_track_id_sort_order_key"
    ON "onboarding_lessons"("track_id", "sort_order");

CREATE TABLE "onboarding_quiz_questions" (
    "id" TEXT NOT NULL,
    "track_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "question_ar" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "correct_index" INTEGER NOT NULL,
    "is_demo" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_quiz_questions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_quiz_questions_shape_valid" CHECK (
        "sort_order" BETWEEN 1 AND 100
        AND jsonb_typeof("options") = 'array'
        AND jsonb_array_length("options") BETWEEN 2 AND 6
        AND "correct_index" >= 0
        AND "correct_index" < jsonb_array_length("options"))
);
CREATE UNIQUE INDEX "onboarding_quiz_questions_track_id_sort_order_key"
    ON "onboarding_quiz_questions"("track_id", "sort_order");

CREATE TABLE "onboarding_enrollments" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "track_id" TEXT NOT NULL,
    "seller_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'not_started',
    "is_demo" BOOLEAN NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "submitted_at" TIMESTAMPTZ(6),
    "submission_count" INTEGER NOT NULL DEFAULT 0,
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "decision_reason" TEXT,
    "approved_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "quiz_reset_at" TIMESTAMPTZ(6),
    "enroll_idempotency_key" TEXT,
    "submit_idempotency_key" TEXT,
    "complete_idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_enrollments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_enrollments_role_valid"
        CHECK ("role" IN ('seller', 'driver')),
    CONSTRAINT "onboarding_enrollments_status_valid" CHECK ("status" IN (
        'not_started', 'in_progress', 'submitted', 'approved',
        'resubmission_required', 'completed')),
    CONSTRAINT "onboarding_enrollments_shape_valid" CHECK (
        "version" >= 0 AND "submission_count" >= 0
        AND ("role" <> 'seller' OR "seller_id" IS NOT NULL)
        AND ("role" <> 'driver' OR "seller_id" IS NULL)
        AND ("status" NOT IN ('approved', 'completed')
             OR "approved_at" IS NOT NULL)
        AND ("status" <> 'completed' OR "completed_at" IS NOT NULL)
        AND ("status" <> 'resubmission_required'
             OR "decision_reason" IS NOT NULL))
);
CREATE UNIQUE INDEX "onboarding_enrollments_seq_key"
    ON "onboarding_enrollments"("seq");
CREATE UNIQUE INDEX "onboarding_enrollments_user_id_track_id_key"
    ON "onboarding_enrollments"("user_id", "track_id");
CREATE UNIQUE INDEX "onboarding_enrollments_enroll_idempotency_key_key"
    ON "onboarding_enrollments"("enroll_idempotency_key");
CREATE INDEX "onboarding_enrollments_role_status_seq_idx"
    ON "onboarding_enrollments"("role", "status", "seq");
CREATE INDEX "onboarding_enrollments_is_demo_status_seq_idx"
    ON "onboarding_enrollments"("is_demo", "status", "seq");
CREATE INDEX "onboarding_enrollments_seller_id_idx"
    ON "onboarding_enrollments"("seller_id");

CREATE TABLE "onboarding_step_progress" (
    "id" TEXT NOT NULL,
    "enrollment_id" TEXT NOT NULL,
    "step_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'not_started',
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_step_progress_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_step_progress_status_valid" CHECK (
        "status" IN ('not_started', 'in_progress', 'completed')),
    CONSTRAINT "onboarding_step_progress_shape_valid" CHECK (
        "status" <> 'completed' OR "completed_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "onboarding_step_progress_enrollment_id_step_id_key"
    ON "onboarding_step_progress"("enrollment_id", "step_id");

CREATE TABLE "onboarding_document_submissions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "enrollment_id" TEXT NOT NULL,
    "requirement_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "description" TEXT NOT NULL,
    "external_ref" TEXT,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL,
    "submission_count" INTEGER NOT NULL DEFAULT 1,
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_document_submissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_document_submissions_status_valid" CHECK (
        "status" IN ('submitted', 'approved', 'rejected')),
    CONSTRAINT "onboarding_document_submissions_shape_valid" CHECK (
        "submission_count" >= 1 AND "version" >= 0
        AND char_length("description") BETWEEN 3 AND 1000
        AND ("external_ref" IS NULL
             OR char_length("external_ref") BETWEEN 3 AND 64)
        AND ("status" <> 'rejected' OR "rejection_reason" IS NOT NULL))
);
CREATE UNIQUE INDEX "onboarding_document_submissions_seq_key"
    ON "onboarding_document_submissions"("seq");
CREATE UNIQUE INDEX "onboarding_document_submissions_enrollment_id_requirement_id_key"
    ON "onboarding_document_submissions"("enrollment_id", "requirement_id");
CREATE INDEX "onboarding_document_submissions_status_seq_idx"
    ON "onboarding_document_submissions"("status", "seq");

CREATE TABLE "onboarding_lesson_progress" (
    "id" TEXT NOT NULL,
    "enrollment_id" TEXT NOT NULL,
    "lesson_id" TEXT NOT NULL,
    "completed_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_lesson_progress_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "onboarding_lesson_progress_enrollment_id_lesson_id_key"
    ON "onboarding_lesson_progress"("enrollment_id", "lesson_id");

CREATE TABLE "onboarding_quiz_attempts" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "enrollment_id" TEXT NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "answers" JSONB NOT NULL,
    "correct_count" INTEGER NOT NULL,
    "total_questions" INTEGER NOT NULL,
    "score_percent" INTEGER NOT NULL,
    "pass_score_percent" INTEGER NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_quiz_attempts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_quiz_attempts_shape_valid" CHECK (
        "attempt_number" >= 1
        AND "total_questions" >= 1
        AND "correct_count" BETWEEN 0 AND "total_questions"
        AND "score_percent" BETWEEN 0 AND 100
        AND "pass_score_percent" BETWEEN 1 AND 100
        AND "passed" = ("score_percent" >= "pass_score_percent")
        AND jsonb_typeof("answers") = 'array')
);
CREATE UNIQUE INDEX "onboarding_quiz_attempts_seq_key"
    ON "onboarding_quiz_attempts"("seq");
CREATE UNIQUE INDEX "onboarding_quiz_attempts_enrollment_id_attempt_number_key"
    ON "onboarding_quiz_attempts"("enrollment_id", "attempt_number");
CREATE UNIQUE INDEX "onboarding_quiz_attempts_idempotency_key_key"
    ON "onboarding_quiz_attempts"("idempotency_key");
CREATE INDEX "onboarding_quiz_attempts_enrollment_id_seq_idx"
    ON "onboarding_quiz_attempts"("enrollment_id", "seq");

CREATE TABLE "onboarding_certificates" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "enrollment_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "track_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "is_demo" BOOLEAN NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_certificates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "onboarding_certificates_shape_valid" CHECK (
        "role" IN ('seller', 'driver')
        AND ("expires_at" IS NULL OR "expires_at" > "issued_at"))
);
CREATE UNIQUE INDEX "onboarding_certificates_seq_key"
    ON "onboarding_certificates"("seq");
CREATE UNIQUE INDEX "onboarding_certificates_enrollment_id_key"
    ON "onboarding_certificates"("enrollment_id");
CREATE UNIQUE INDEX "onboarding_certificates_code_key"
    ON "onboarding_certificates"("code");
CREATE INDEX "onboarding_certificates_is_demo_seq_idx"
    ON "onboarding_certificates"("is_demo", "seq");
CREATE INDEX "onboarding_certificates_role_seq_idx"
    ON "onboarding_certificates"("role", "seq");

CREATE TABLE "onboarding_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "onboarding_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "onboarding_audit_log_seq_key"
    ON "onboarding_audit_log"("seq");
CREATE INDEX "onboarding_audit_log_entity_type_entity_id_seq_idx"
    ON "onboarding_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "onboarding_audit_log_action_at_idx"
    ON "onboarding_audit_log"("action", "at");

ALTER TABLE "onboarding_steps" ADD CONSTRAINT "onboarding_steps_track_id_fkey"
    FOREIGN KEY ("track_id") REFERENCES "onboarding_tracks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_document_requirements"
    ADD CONSTRAINT "onboarding_document_requirements_track_id_fkey"
    FOREIGN KEY ("track_id") REFERENCES "onboarding_tracks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_lessons" ADD CONSTRAINT "onboarding_lessons_track_id_fkey"
    FOREIGN KEY ("track_id") REFERENCES "onboarding_tracks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_quiz_questions"
    ADD CONSTRAINT "onboarding_quiz_questions_track_id_fkey"
    FOREIGN KEY ("track_id") REFERENCES "onboarding_tracks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_enrollments"
    ADD CONSTRAINT "onboarding_enrollments_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_enrollments"
    ADD CONSTRAINT "onboarding_enrollments_track_id_fkey"
    FOREIGN KEY ("track_id") REFERENCES "onboarding_tracks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_enrollments"
    ADD CONSTRAINT "onboarding_enrollments_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_step_progress"
    ADD CONSTRAINT "onboarding_step_progress_enrollment_id_fkey"
    FOREIGN KEY ("enrollment_id") REFERENCES "onboarding_enrollments"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "onboarding_step_progress"
    ADD CONSTRAINT "onboarding_step_progress_step_id_fkey"
    FOREIGN KEY ("step_id") REFERENCES "onboarding_steps"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_document_submissions"
    ADD CONSTRAINT "onboarding_document_submissions_enrollment_id_fkey"
    FOREIGN KEY ("enrollment_id") REFERENCES "onboarding_enrollments"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "onboarding_document_submissions"
    ADD CONSTRAINT "onboarding_document_submissions_requirement_id_fkey"
    FOREIGN KEY ("requirement_id")
    REFERENCES "onboarding_document_requirements"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_lesson_progress"
    ADD CONSTRAINT "onboarding_lesson_progress_enrollment_id_fkey"
    FOREIGN KEY ("enrollment_id") REFERENCES "onboarding_enrollments"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "onboarding_lesson_progress"
    ADD CONSTRAINT "onboarding_lesson_progress_lesson_id_fkey"
    FOREIGN KEY ("lesson_id") REFERENCES "onboarding_lessons"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_quiz_attempts"
    ADD CONSTRAINT "onboarding_quiz_attempts_enrollment_id_fkey"
    FOREIGN KEY ("enrollment_id") REFERENCES "onboarding_enrollments"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "onboarding_certificates"
    ADD CONSTRAINT "onboarding_certificates_enrollment_id_fkey"
    FOREIGN KEY ("enrollment_id") REFERENCES "onboarding_enrollments"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_certificates"
    ADD CONSTRAINT "onboarding_certificates_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "onboarding_certificates"
    ADD CONSTRAINT "onboarding_certificates_track_id_fkey"
    FOREIGN KEY ("track_id") REFERENCES "onboarding_tracks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
