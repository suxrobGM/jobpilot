-- CreateEnum: the closed internal|external set is a real enum so drift fails at the database.
CREATE TYPE "variant_source" AS ENUM ('internal', 'external');

-- AlterTable: values already conform, so the cast is total.
ALTER TABLE "resume_variants"
  ALTER COLUMN "source" DROP DEFAULT,
  ALTER COLUMN "source" TYPE "variant_source" USING "source"::"variant_source",
  ALTER COLUMN "source" SET DEFAULT 'internal';
