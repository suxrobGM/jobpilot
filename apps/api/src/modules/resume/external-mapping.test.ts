// T133 pins: external variants refuse content patches, the mapping write conflicts on a shared
// external id, and null unbinds without touching content.

import type { ResumeStorage } from "@/common/storage/resume.storage";
import type { PrismaClient } from "@/generated/prisma/client";
import { ResumeService } from "./resume.service";
import { ResumeVariantService } from "./variants/variant.service";
import { describe, expect, it } from "bun:test";

function makeVariantService(variant: { source: string }) {
  const db = {
    resumeVariant: {
      findFirst: async () => ({ ...variant, id: "v1", resumeId: "r1", resume: { label: "Base" } }),
      update: async () => ({ id: "v1" }),
    },
    application: { findFirst: async () => null },
  } as unknown as PrismaClient;
  return new ResumeVariantService(db, {} as never, {} as never);
}

describe("ResumeVariantService.updateVariant source guards", () => {
  it("rejects a content patch on an external variant", async () => {
    const svc = makeVariantService({ source: "external" });
    const patch = svc.updateVariant("u1", "v1", {
      content: {
        basics: { name: "X" },
        summary: "",
        experience: [],
        projects: [],
        skills: [],
        education: [],
        publications: [],
        awards: [],
        certifications: [],
        sections: [],
      },
    });
    await expect(patch).rejects.toThrow("externally-mirrored");
  });

  it("accepts a content patch on an internal variant", async () => {
    const svc = makeVariantService({ source: "internal" });
    const result = await svc.updateVariant("u1", "v1", {
      content: {
        basics: { name: "X" },
        summary: "",
        experience: [],
        projects: [],
        skills: [],
        education: [],
        publications: [],
        awards: [],
        certifications: [],
        sections: [],
      },
    });
    expect(result).toEqual({ id: "v1" });
  });
});

function makeResumeService(updateImpl: (data: unknown) => Promise<{ version: number }>) {
  const db = {
    resume: {
      findFirst: async () => ({ id: "r1" }),
      update: async ({ data }: { data: unknown }) => updateImpl(data),
    },
    user: { findUnique: async () => null },
  } as unknown as PrismaClient;
  return new ResumeService(db, {} as ResumeStorage);
}

describe("ResumeService.update externalResumeId", () => {
  it("requires at least one writable key", async () => {
    const svc = makeResumeService(async () => ({ version: 1 }));
    await expect(svc.update("u1", "r1", {})).rejects.toThrow(
      "label, content or externalResumeId required",
    );
  });

  it("writes a null unbind without touching content", async () => {
    let written: unknown;
    const svc = makeResumeService(async (data) => {
      written = data;
      return { version: 3 };
    });
    await svc.update("u1", "r1", { externalResumeId: null });
    expect(written).toEqual({ label: undefined, externalResumeId: null });
  });

  it("maps a unique violation to a named 409", async () => {
    const svc = makeResumeService(async () => {
      const error = new Error("unique") as Error & { code: string };
      error.code = "P2002";
      throw error;
    });
    await expect(svc.update("u1", "r1", { externalResumeId: crypto.randomUUID() })).rejects.toThrow(
      "already mapped",
    );
  });
});

function makeContentService(content: unknown) {
  const db = {
    resume: {
      findFirst: async () => ({ id: "r1", content }),
    },
  } as unknown as PrismaClient;
  return new ResumeService(db, {} as ResumeStorage);
}

describe("ResumeService external-markdown surfaces", () => {
  it("export 422s with the exact actionable message on contentless resumes", async () => {
    const svc = makeContentService(null);
    await expect(svc.exportExternalMarkdown("u1", "r1")).rejects.toThrow(
      "Base resume has no structured content. Run extract-resume first.",
    );
  });

  it("compatibility reports rather than gating on contentless resumes", async () => {
    const svc = makeContentService(null);
    const report = await svc.externalCompatibility("u1", "r1");
    expect(report.missingEmail).toBe(true);
    expect(report.unsupportedSections).toEqual([]);
    expect(report.unparseableDates).toEqual([]);
  });
});
