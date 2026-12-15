-- AlterTable: enum -> text keeps existing captcha provider values; app-level validation
-- (`SERVICE_PROVIDERS`) takes over so new integrations don't require a migration.
ALTER TABLE "credentials" ALTER COLUMN "provider" TYPE TEXT USING "provider"::text;

-- DropEnum: orphaned after the column type change.
DROP TYPE "captcha_provider";

-- AlterTable
ALTER TABLE "resume_variants" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'internal';

-- AlterTable
ALTER TABLE "resumes" ADD COLUMN "external_resume_id" UUID;

-- CreateIndex: Postgres unique indexes treat NULLs as distinct, so unmapped resumes coexist.
CREATE UNIQUE INDEX "resumes_user_id_external_resume_id_key" ON "resumes"("user_id", "external_resume_id");
