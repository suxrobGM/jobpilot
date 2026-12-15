import {
  PROTECTED_VARIANT_LABELS,
  resumeVariantCreateSchema,
  resumeVariantPatchSchema,
} from "@jobpilot/contracts/resume";
import { idParam } from "@jobpilot/contracts/shared";
import { Elysia } from "elysia";
import { container } from "@/common/di/container";
import { authGuard } from "@/common/middleware";
import {
  deletedCountResponseSchema,
  deletedResponseSchema,
  idResponseSchema,
} from "@/types/response";
import { resumeUpdatedSchema } from "../resume.schema";
import {
  pruneVariantsQuerySchema,
  tailoredVariantSchema,
  tailorResumeSchema,
  variantDetailSchema,
  variantListSchema,
} from "./variant.schema";
import { ResumeVariantService } from "./variant.service";

const svc = container.get(ResumeVariantService);

export const resumeVariantController = new Elysia({
  name: "resume-variants",
  prefix: "/resumes",
  detail: { tags: ["Resumes"] },
})
  .use(authGuard)
  .put(
    "/variants/:id/pdf",
    async ({ user, params, request }) => {
      const bytes = Buffer.from(await request.arrayBuffer());
      return svc.uploadVariantPdf(user.id, params.id, bytes);
    },
    {
      params: idParam,
      response: idResponseSchema,
      detail: {
        summary: "Upload external variant PDF",
        description:
          "Stores externally-produced PDF bytes as the variant's served document. Only valid for variants mirrored from the external backend; 422 otherwise or when the bytes are not a PDF.",
      },
    },
  )
  .get("/variants/:id/pdf", ({ user, params }) => svc.renderVariantPdf(user.id, params.id), {
    params: idParam,
    detail: {
      summary: "Render variant PDF",
      description:
        "Streams a tailored resume variant as a cached PDF, rendering it from the variant's structured content on first request.",
    },
  })
  .get("/:id/variants", ({ user, params }) => svc.listVariants(user.id, params.id), {
    params: idParam,
    response: variantListSchema,
    detail: {
      summary: "List resume variants",
      description:
        "Returns all tailored variants belonging to the given master resume, ordered by most recently updated.",
    },
  })
  .post("/:id/variants", ({ user, params, body }) => svc.createVariant(user.id, params.id, body), {
    params: idParam,
    body: resumeVariantCreateSchema,
    response: idResponseSchema,
    detail: {
      summary: "Create resume variant",
      description:
        "Creates a tailored variant under the given master resume from explicit structured content and returns the new variant's id.",
    },
  })
  .post(
    "/:id/tailor",
    ({ user, params, body }) => svc.createTailoredVariant(user.id, params.id, body),
    {
      params: idParam,
      body: tailorResumeSchema,
      response: tailoredVariantSchema,
      detail: {
        summary: "Create tailored variant",
        description:
          "Deterministically tailors the master resume from model-authored hints (summary, emphasized tech, validated bullet rewrites) and returns the new variant's id, PDF URL, reworded bullet count, and flags.",
      },
    },
  )
  .get("/variants/:id", ({ user, params }) => svc.getVariant(user.id, params.id), {
    params: idParam,
    response: variantDetailSchema,
    detail: {
      summary: "Get resume variant",
      description:
        "Returns a single tailored variant owned by the user, including its parsed content, diff notes, and rewrite audit.",
    },
  })
  .patch("/variants/:id", ({ user, params, body }) => svc.updateVariant(user.id, params.id, body), {
    params: idParam,
    body: resumeVariantPatchSchema,
    response: idResponseSchema,
    detail: {
      summary: "Update resume variant",
      description:
        "Partially updates a tailored variant's label, job URL, application link, content, or diff notes and returns the variant id.",
    },
  })
  .delete("/variants/:id", ({ user, params }) => svc.removeVariant(user.id, params.id), {
    params: idParam,
    response: deletedResponseSchema,
    detail: {
      summary: "Delete resume variant",
      description:
        "Deletes a tailored variant owned by the user and returns the deleted variant id.",
    },
  })
  .post("/variants/:id/apply", ({ user, params }) => svc.applyVariant(user.id, params.id), {
    params: idParam,
    response: resumeUpdatedSchema,
    detail: {
      summary: "Apply resume variant",
      description:
        "Writes the variant's content onto its master resume in one transaction, bumping the resume's version and deleting the variant. Returns the resume id and new version.",
    },
  })
  // Registered after /variants/:id so the static segment cannot shadow it.
  .delete(
    "/:id/variants",
    ({ user, params, query }) => svc.pruneVariants(user.id, params.id, query),
    {
      params: idParam,
      query: pruneVariantsQuerySchema,
      response: deletedCountResponseSchema,
      detail: {
        summary: "Prune resume variants",
        description: `Bulk-deletes accumulated variants under a master resume and returns how many were removed. Filters: \`before\` (created before an instant), \`keep\` (retain the N newest matches), \`unlinkedOnly\` (default true - skip variants linked to an application). Variants labelled ${PROTECTED_VARIANT_LABELS.map((label) => `'${label}'`).join(" or ")} are never pruned.`,
      },
    },
  );
