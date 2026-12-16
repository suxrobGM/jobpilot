// T135: externally-produced PDF bytes are user data, not cache — stored outside the prune
// sweep, served verbatim, cleaned on every delete path.

import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ResumeStorage } from "@/common/storage/resume.storage";
import type { PrismaClient } from "@/generated/prisma/client";
import type { ResumeService } from "../resume.service";
import { ResumeVariantService } from "./variant.service";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "jobpilot-ext-pdf-"));
  await mkdir(path.join(root, "resumes"), { recursive: true });
  await mkdir(path.join(root, "resumes-generated"), { recursive: true });
});

afterEach(() => rm(root, { recursive: true, force: true }));

const PDF_BYTES = Buffer.concat([Buffer.from("%PDF-1.7 fake"), Buffer.alloc(64, 1)]);

interface VariantRow {
  id: string;
  resumeId: string;
  userId?: string;
  label: string;
  source: string;
  content: unknown;
  updatedAt: Date;
  createdAt: Date;
  resume: { label: string };
}

function makeService(variant: VariantRow | null) {
  const updates: unknown[] = [];
  const prisma = {
    resumeVariant: {
      findFirst: async () => variant,
      update: async (args: { data: { updatedAt?: Date } }) => {
        updates.push(args);
        return { ...variant, ...args.data };
      },
    },
  } as unknown as PrismaClient;
  const resumes = {} as ResumeService;
  const storage = new ResumeStorage(root);
  return { svc: new ResumeVariantService(prisma, resumes, storage), storage, updates };
}

function externalVariant(): VariantRow {
  return {
    id: "v-ext",
    resumeId: "r1",
    label: "Acme - Dev",
    source: "external",
    content: {},
    updatedAt: new Date("2026-01-01"),
    createdAt: new Date("2026-01-01"),
    resume: { label: "Base" },
  };
}

describe("uploadVariantPdf", () => {
  it("stores %PDF- bytes and bumps updatedAt", async () => {
    const { svc, storage, updates } = makeService(externalVariant());
    await svc.uploadVariantPdf("u1", "v-ext", PDF_BYTES);
    const stored = await stat(storage.externalVariantPdfPath("v-ext"));
    expect(stored.size).toBe(PDF_BYTES.length);
    expect(updates).toHaveLength(1);
  });

  it("422s when the magic bytes are missing", async () => {
    const { svc } = makeService(externalVariant());
    await expect(
      svc.uploadVariantPdf("u1", "v-ext", Buffer.from("not a pdf at all")),
    ).rejects.toMatchObject({
      status: 422,
    });
  });

  it("422s on an internal variant — those render from content", async () => {
    const { svc } = makeService({ ...externalVariant(), source: "internal" });
    await expect(svc.uploadVariantPdf("u1", "v-ext", PDF_BYTES)).rejects.toMatchObject({
      status: 422,
    });
  });

  it("422s past the 10MB cap", async () => {
    const { svc } = makeService(externalVariant());
    const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024 + 1, 0)]);
    await expect(svc.uploadVariantPdf("u1", "v-ext", big)).rejects.toMatchObject({ status: 422 });
  });
});

describe("renderVariantPdf external branch", () => {
  it("serves stored bytes verbatim", async () => {
    const { svc } = makeService(externalVariant());
    await svc.uploadVariantPdf("u1", "v-ext", PDF_BYTES);
    const response = await svc.renderVariantPdf("u1", "v-ext");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(PDF_BYTES)).toBe(true);
  });

  it("404s named when no bytes were ever uploaded — never a 500", async () => {
    const { svc } = makeService(externalVariant());
    await expect(svc.renderVariantPdf("u1", "v-ext")).rejects.toMatchObject({ status: 404 });
  });
});

describe("storage classes", () => {
  it("the prune sweep never touches the external directory", async () => {
    const storage = new ResumeStorage(root);
    const dir = path.join(root, "resumes-external");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "variant-v-ext.pdf");
    await writeFile(file, PDF_BYTES);
    // ancient mtime — TTL eviction would kill it in the cache dir
    await utimes(file, new Date("2020-01-01"), new Date("2020-01-01"));
    await storage.pruneGeneratedCache({ ttlMs: 1, maxBytes: 1 });
    expect(await stat(file)).toBeTruthy();
  });

  it("deleteGeneratedVariantFiles leaves external files alone, deleteExternalVariantFiles removes them", async () => {
    const storage = new ResumeStorage(root);
    await mkdir(storage.externalDir, { recursive: true });
    await writeFile(path.join(root, "resumes-generated", "variant-v1-1.pdf"), PDF_BYTES);
    await writeFile(storage.externalVariantPdfPath("v1"), PDF_BYTES);
    await storage.deleteGeneratedVariantFiles("v1");
    expect(await stat(storage.externalVariantPdfPath("v1"))).toBeTruthy();
    await storage.deleteExternalVariantFiles("v1");
    await expect(stat(storage.externalVariantPdfPath("v1"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("deleteAllResumeArtifacts cleans external variant files", async () => {
    const storage = new ResumeStorage(root);
    await mkdir(storage.externalDir, { recursive: true });
    await writeFile(storage.externalVariantPdfPath("v1"), PDF_BYTES);
    await storage.deleteAllResumeArtifacts([
      { id: "r1", sourceFilename: null, variants: [{ id: "v1" }] },
    ]);
    await expect(stat(storage.externalVariantPdfPath("v1"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
