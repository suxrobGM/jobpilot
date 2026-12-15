// T140: the documented V280 sequence exercised end to end against a mock external backend that
// implements the real contract — envelope wrapping, variant-clone semantics, marker-mismatch
// 400s, auth on every call including exports. The agent's curl steps are plain fetches; the
// JobPilot-side steps run through the real service layer.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ResumeStorage } from "@/common/storage/resume.storage";
import type { PrismaClient } from "@/generated/prisma/client";
import type { ResumeService } from "./resume.service";
import { ResumeService as RealResumeService } from "./resume.service";
import { ResumeVariantService } from "./variants/variant.service";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";

const TOKEN = "test-external-token";
const BASE_ID = crypto.randomUUID();

const BASE_MARKDOWN = `---
resume_id: "${BASE_ID}"
---
# Jane Doe
- Email: jane@example.com
- Visibility: private

## Skills

- Rust - 0% [order: 0]

## Work Experience

### Senior Engineer - Tech Corp (Jan 2020 - Present) [order: 0]
- Led team of 5
`;

/** Minimal faithful contract: envelope JSON, clone-on-variant, marker rules — and the real auth
 * shape: reads degrade anonymous (private rows 404), writes are strict-auth 401, /auth/me strict. */
function startMock() {
  const variants = new Map<string, { markdown: string | null; base: string }>();
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const authed = req.headers.get("authorization") === `Bearer ${TOKEN}`;
      const parts = url.pathname.split("/").filter(Boolean);

      // GET /api/auth/me — strict auth, the doc's token probe
      if (req.method === "GET" && parts.length === 3 && parts[1] === "auth" && parts[2] === "me") {
        if (!authed) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        return Response.json({ body: { id: "user-1" } });
      }

      // Reads degrade to anonymous: every mock row is private, so unauthenticated reads 404.
      const isWrite =
        req.method === "POST" &&
        (parts[3] === "variants" || (parts[3] === "import" && parts[4] === "markdown"));
      if (!authed) {
        if (isWrite) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      }

      // GET /api/resume/:id — ownership + variant flags
      if (
        req.method === "GET" &&
        parts.length === 3 &&
        parts[0] === "api" &&
        parts[1] === "resume"
      ) {
        const id = parts[2];
        if (id === BASE_ID) {
          return Response.json({
            body: { id, is_variant: false, base_resume_id: null, show_variant_tag: "base-tag" },
          });
        }
        const variant = variants.get(id);
        if (variant) {
          return Response.json({
            body: {
              id,
              is_variant: true,
              base_resume_id: variant.base,
              show_variant_tag: "base-tag",
            },
          });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      }

      // GET /api/resume/:id/export/markdown
      if (req.method === "GET" && parts[3] === "export" && parts[4] === "markdown") {
        const id = parts[2];
        if (id === BASE_ID) {
          return new Response(BASE_MARKDOWN, { headers: { "content-type": "text/markdown" } });
        }
        const variant = variants.get(id);
        if (variant?.markdown) {
          return new Response(variant.markdown, {
            headers: { "content-type": "text/markdown" },
          });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      }

      // GET /api/resume/:id/export/pdf
      if (req.method === "GET" && parts[3] === "export" && parts[4] === "pdf") {
        const id = parts[2];
        if (id === BASE_ID || variants.has(id)) {
          return new Response(Buffer.from("%PDF-1.7 mock bytes"), {
            headers: { "content-type": "application/pdf" },
          });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      }

      // POST /api/resume/:id/variants — clones the base; variant-of-variant is a 400
      if (req.method === "POST" && parts[3] === "variants") {
        const base = parts[2];
        if (variants.has(base)) {
          return Response.json({ error: "variant of variant" }, { status: 400 });
        }
        if (base !== BASE_ID) {
          return Response.json({ error: "not found" }, { status: 404 });
        }
        const id = crypto.randomUUID();
        variants.set(id, { markdown: null, base });
        return Response.json(
          { body: { id, is_variant: true, base_resume_id: base } },
          { status: 201 },
        );
      }

      // POST /api/resume/:id/import/markdown — a front-matter id disagreeing with the route 400s
      if (req.method === "POST" && parts[3] === "import" && parts[4] === "markdown") {
        const id = parts[2];
        if (!variants.has(id) && id !== BASE_ID) {
          return Response.json({ error: "not found" }, { status: 404 });
        }
        const text = await req.text();
        const marker = /resume_id:\s*"([^"]+)"/.exec(text);
        if (marker && marker[1] !== id) {
          return Response.json({ error: "resume_id disagrees with target" }, { status: 400 });
        }
        const variant = variants.get(id);
        if (variant) {
          variant.markdown = text;
        }
        return Response.json({ body: { id } });
      }

      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
}

let server: ReturnType<typeof startMock>;
let root: string;
let externalBase: string;

beforeAll(async () => {
  server = startMock();
  externalBase = `http://localhost:${server.port}`;
  root = await mkdtemp(path.join(tmpdir(), "jobpilot-ext-flow-"));
});

afterAll(async () => {
  server.stop(true);
  await rm(root, { recursive: true, force: true });
});

function authed(path: string, init?: RequestInit) {
  return fetch(`${externalBase}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, ...init?.headers },
  });
}

function makeVariantService() {
  const rows = new Map<string, Record<string, unknown>>();
  const prisma = {
    resumeVariant: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const id = crypto.randomUUID();
        rows.set(id, { id, ...data });
        return { id, ...data };
      },
      findFirst: async ({ where }: { where: { id: string } }) => {
        const row = rows.get(where.id);
        return row
          ? { ...row, updatedAt: new Date(), createdAt: new Date(), resume: { label: "Base" } }
          : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        rows.set(where.id, { ...rows.get(where.id), ...data });
        return rows.get(where.id);
      },
    },
    application: { findFirst: async () => null },
  } as unknown as PrismaClient;
  const resumes = { findOwned: async () => ({}) } as unknown as ResumeService;
  return new ResumeVariantService(prisma, resumes, new ResumeStorage(root));
}

describe("V280 external flow against the mock contract", () => {
  it("runs the documented sequence end to end", async () => {
    // step 2: verify a mapping candidate — base flag + owner-only field
    const lookup = (await (await authed(`/api/resume/${BASE_ID}`)).json()) as {
      body: { is_variant: boolean } & Record<string, unknown>;
    };
    expect(lookup.body.is_variant).toBe(false);
    expect(lookup.body).toHaveProperty("show_variant_tag");

    // step 3: fetch the base markdown
    const baseMarkdown = await (await authed(`/api/resume/${BASE_ID}/export/markdown`)).text();
    expect(baseMarkdown).toContain("# Jane Doe");

    // step 4: strip front matter — the base marker would 400 the variant import
    const tailored = baseMarkdown
      .replace(/^---\n[\s\S]*?---\n/, "")
      .replace("- Led team of 5", "- Led team of 5 through the platform rewrite");
    expect(tailored).not.toContain("resume_id");

    // step 5: create the variant off the base
    const created = await authed(`/api/resume/${BASE_ID}/variants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        company_name: "Acme",
        role_title: "Dev",
        variant_label: "Acme - Dev",
      }),
    });
    expect(created.status).toBe(201);
    const variantId = ((await created.json()) as { body: { id: string } }).body.id;

    // step 6: overwrite-import the tailored markdown
    const imported = await authed(`/api/resume/${variantId}/import/markdown`, {
      method: "POST",
      headers: { "content-type": "text/markdown" },
      body: tailored,
    });
    expect(imported.status).toBe(200);

    // step 7: export the PDF — first bytes must be %PDF-
    const pdf = Buffer.from(
      await (await authed(`/api/resume/${variantId}/export/pdf`)).arrayBuffer(),
    );
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");

    // step 8: mirror — parse the exported markdown through the real parser, create + upload
    const exported = await (await authed(`/api/resume/${variantId}/export/markdown`)).text();
    const resumesService = new RealResumeService({} as PrismaClient, new ResumeStorage(root));
    const parsed = resumesService.parseExternal(exported);
    expect(parsed.experience[0].bullets).toContain("Led team of 5 through the platform rewrite");

    const variants = makeVariantService();
    const mirror = await variants.createVariant("u1", "r1", {
      label: "Acme - Dev",
      content: parsed,
      source: "external",
    });
    await variants.uploadVariantPdf("u1", mirror.id, pdf);
    const served = await variants.renderVariantPdf("u1", mirror.id);
    expect(Buffer.from(await served.arrayBuffer()).equals(pdf)).toBe(true);
  });

  it("degrades bearer-less reads to anonymous 404 while writes and the auth probe stay strict 401", async () => {
    // The real backend's MaybeAuthSession read routes treat a missing or dead token as anonymous;
    // the private base then reads as not-found. Strict-auth writes and /auth/me answer 401 —
    // the asymmetry the doc's dead-token probe relies on.
    const read = await fetch(`${externalBase}/api/resume/${BASE_ID}/export/markdown`);
    expect(read.status).toBe(404);
    const write = await fetch(`${externalBase}/api/resume/${BASE_ID}/variants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variant_label: "x" }),
    });
    expect(write.status).toBe(401);
    const probe = await fetch(`${externalBase}/api/auth/me`);
    expect(probe.status).toBe(401);
    const authedProbe = await authed("/api/auth/me");
    expect(authedProbe.status).toBe(200);
  });

  it("marker mismatch on variant import is a 400", async () => {
    const created = await authed(`/api/resume/${BASE_ID}/variants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variant_label: "x" }),
    });
    const variantId = ((await created.json()) as { body: { id: string } }).body.id;
    const response = await authed(`/api/resume/${variantId}/import/markdown`, {
      method: "POST",
      headers: { "content-type": "text/markdown" },
      body: BASE_MARKDOWN, // still carries the base resume_id marker
    });
    expect(response.status).toBe(400);
  });

  it("stale-mapping primitives: a deleted base 404s on read, export and variant creation", async () => {
    // V289 keys its recovery on these statuses — a deleted external row is indistinguishable
    // from an unknown id, and the doc clears the mapping rather than recreating anything.
    const gone = crypto.randomUUID();
    expect((await authed(`/api/resume/${gone}`)).status).toBe(404);
    expect((await authed(`/api/resume/${gone}/export/markdown`)).status).toBe(404);
    const create = await authed(`/api/resume/${gone}/variants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variant_label: "x" }),
    });
    expect(create.status).toBe(404);
  });

  it("variant-of-variant creation is a 400 — a mapped id must be a base", async () => {
    const created = await authed(`/api/resume/${BASE_ID}/variants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variant_label: "x" }),
    });
    const variantId = ((await created.json()) as { body: { id: string } }).body.id;
    const nested = await authed(`/api/resume/${variantId}/variants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variant_label: "y" }),
    });
    expect(nested.status).toBe(400);
  });
});
