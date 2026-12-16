import { resumeDataSchema } from "@jobpilot/contracts/resume";
import { z } from "zod/v4";

export const createResumeSchema = z.object({
  label: z.string().min(1),
  content: resumeDataSchema.optional(),
});

// Not createResumeSchema.partial(): the mapping key must not be settable at create time — it is
// agent-recorded against the user's external backend after the row exists (V283/V294).
export const updateResumeSchema = z.object({
  label: z.string().min(1).optional(),
  content: resumeDataSchema.optional(),
  externalResumeId: z.uuid().nullish(),
});

export const resumeSummarySchema = z.object({
  id: z.uuid(),
  label: z.string(),
  sourceFilename: z.string().nullable(),
  hasData: z.boolean(),
  variantCount: z.number().int(),
  isPrimary: z.boolean(),
  updatedAt: z.date(),
});

export const resumeListSchema = z.array(resumeSummarySchema);

/** A resume contact field that disagrees with the profile the form-filler submits. */
export const profileMismatchSchema = z.object({
  field: z.enum(["location", "email", "phone", "linkedin", "github", "website"]),
  resume: z.string(),
  profile: z.string(),
});

export const resumeDetailSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  label: z.string(),
  content: resumeDataSchema.nullable(),
  version: z.number().int(),
  sourceFilename: z.string().nullable(),
  sourceMimeType: z.string().nullable(),
  sourceSizeBytes: z.number().int().nullable(),
  isPrimary: z.boolean(),
  externalResumeId: z.uuid().nullable(),
  profileMismatches: z.array(profileMismatchSchema),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export const externalCompatibilitySchema = z.object({
  unsupportedSections: z.array(z.string()),
  missingEmail: z.boolean(),
  unparseableDates: z.array(z.string()),
  droppedBasics: z.array(z.string()),
});

export const resumeUpdatedSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
});

export const resumeUploadSchema = z.object({
  file: z.file(),
  label: z.string().optional(),
});

export const sourceUploadSchema = resumeUploadSchema.pick({ file: true });

export const sourceUploadedSchema = z.object({
  id: z.uuid(),
  sourceFilename: z.string(),
});
