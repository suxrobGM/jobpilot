import {
  applicationEventKindSchema,
  applicationEventSourceSchema,
  applicationFilterSchema,
  applicationSourceSchema,
  statusSchema,
} from "@jobpilot/contracts/application";
import { jobSchema } from "@jobpilot/contracts/feed";
import { boardRefSchema } from "@jobpilot/contracts/job-board";
import { paginatedSchema, paginationQuerySchema, queryText } from "@jobpilot/contracts/pagination";
import { z } from "zod/v4";
import { contactSchema } from "@/modules/contact/contact.schema";
import { emailMessageSchema } from "@/modules/email/email.schema";
import { resumeSummarySchema } from "@/modules/resume/resume.schema";
import { variantSummarySchema } from "@/modules/resume/variants/variant.schema";

export const applicationListQuerySchema = paginationQuerySchema.extend(
  applicationFilterSchema.shape,
);

export const applicationQuerySchema = z.object({
  url: queryText.optional(),
  title: queryText.optional(),
  company: queryText.optional(),
});

/** Append a free-text note, or a generated interview prep sheet, to an application's timeline. */
export const appendNoteSchema = z.object({
  kind: z.enum(["note", "interview_prep"]),
  notes: z.string().min(1),
});

// Response schemas

/** A full applied-job row (mirrors the `Application` Prisma model with dates stringified). */
const applicationSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  url: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string().nullable(),
  board: boardRefSchema.nullable(),
  source: applicationSourceSchema,
  appliedAt: z.date(),
  status: statusSchema,
  matchScore: z.number().int().nullable(),
  matchReason: z.string().nullable(),
  feedId: z.string().nullable(),
});

export const applicationListSchema = paginatedSchema(applicationSchema);

/**
 * Per-status totals across every application matching the filters *except* `status` - the funnel
 * tiles and the workspace stat tiles read these, so their counts are not page-scoped.
 */
export const applicationSummarySchema = z.object({
  total: z.number().int(),
  byStatus: z.record(statusSchema, z.number().int()),
});

/** An activity-timeline event (mirrors the `ApplicationEvent` Prisma model with dates stringified). */
export const applicationEventSchema = z.object({
  id: z.uuid(),
  applicationId: z.uuid(),
  kind: applicationEventKindSchema,
  fromStatus: statusSchema.nullable(),
  toStatus: statusSchema.nullable(),
  note: z.string().nullable(),
  source: applicationEventSourceSchema.nullable(),
  createdAt: z.date(),
});

// The variant carries `resumeId` because the web links to the base's page; a variant has none.
const applicationTailoredVariantSchema = variantSummarySchema
  .pick({ id: true, resumeId: true, label: true, createdAt: true, updatedAt: true })
  .extend({ changeNotes: z.string().nullable() });

/** The base resume the application went out with, tailored or not. */
const applicationResumeSchema = resumeSummarySchema.pick({
  id: true,
  label: true,
  updatedAt: true,
});

/** The tailored variant submitted, when one was. Null means the base PDF went out as-is. */
const applicationSubmittedVariantSchema = applicationTailoredVariantSchema.omit({
  createdAt: true,
});

const applicationCoverLetterSchema = z.object({
  id: z.uuid(),
  createdAt: z.date(),
});

// Picked from the owning modules' schemas: a column rename breaks the build instead of splitting the wire shape.
const applicationEmailSchema = emailMessageSchema.pick({
  id: true,
  subject: true,
  fromName: true,
  receivedAt: true,
  classification: true,
});

const applicationContactSchema = contactSchema.pick({
  id: true,
  name: true,
  title: true,
  company: true,
  email: true,
  linkedinUrl: true,
});

/** The feed job this application came from, for its posting text. */
const applicationJobSchema = jobSchema.pick({
  description: true,
  salary: true,
  employmentType: true,
});

/** A single application with the documents sent, the posting, and everything that came back. */
export const applicationDetailSchema = applicationSchema.extend({
  events: z.array(applicationEventSchema),
  resume: applicationResumeSchema.nullable(),
  resumeVariant: applicationSubmittedVariantSchema.nullable(),
  tailoredVariants: z.array(applicationTailoredVariantSchema),
  coverLetters: z.array(applicationCoverLetterSchema),
  emailMessages: z.array(applicationEmailSchema),
  contacts: z.array(applicationContactSchema),
  job: applicationJobSchema.nullable(),
});

/** The application summary embedded in a duplicate-check match. */
const duplicateMatchApplicationSchema = z.object({
  id: z.uuid(),
  url: z.string(),
  title: z.string(),
  company: z.string(),
  appliedAt: z.date(),
  status: statusSchema,
});

/** Result of a duplicate check - `applied` flag with the matching application when found. */
export const applicationCheckSchema = z.union([
  z.object({
    applied: z.literal(true),
    match: z.union([
      z.object({
        kind: z.literal("url"),
        application: duplicateMatchApplicationSchema,
      }),
      z.object({
        kind: z.literal("fuzzy"),
        score: z.number(),
        application: duplicateMatchApplicationSchema,
      }),
    ]),
  }),
  z.object({
    applied: z.literal(false),
    match: z.null(),
  }),
]);

/** Result of a status transition - id and the new status (`unchanged` when already in that status). */
export const statusTransitionResultSchema = z.object({
  id: z.uuid(),
  status: statusSchema,
  unchanged: z.boolean().optional(),
});

export const applicationImportResultSchema = z.object({
  imported: z.number(),
  skipped: z.number(),
});
