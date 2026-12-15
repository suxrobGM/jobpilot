// T134: owner-scoped decrypted service-key resolve — the agent reads the external backend token
// through here, never through the list payload.

import type { CryptoService } from "@/common/crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import type { JobBoardService } from "@/modules/job-board/job-board.service";
import { CredentialService } from "./credential.service";
import { describe, expect, it } from "bun:test";

interface ServiceRow {
  userId: string;
  provider: string | null;
  apiKey: string | null;
}

function makeService(rows: ServiceRow[]) {
  const db = {
    credential: {
      findFirst: async ({ where }: { where: { userId: string; provider?: string } }) =>
        rows.find(
          (r) => r.userId === where.userId && r.provider === where.provider && r.apiKey !== null,
        ) ?? null,
    },
  } as unknown as PrismaClient;
  const crypto = {
    decryptFor: async (_user: string, _ctx: string, blob: string) => blob.replace("enc:", ""),
  } as unknown as CryptoService;
  return new CredentialService(db, crypto, {} as JobBoardService);
}

describe("CredentialService.resolveServiceCredential", () => {
  it("returns the decrypted key for an owned service credential", async () => {
    const svc = makeService([
      { userId: "u1", provider: "external-resume-backend", apiKey: "enc:tok-abc" },
    ]);
    expect(await svc.resolveServiceCredential("u1", "external-resume-backend")).toEqual({
      provider: "external-resume-backend",
      apiKey: "tok-abc",
    });
  });

  it("returns null when no credential exists for the provider", async () => {
    const svc = makeService([]);
    expect(await svc.resolveServiceCredential("u1", "external-resume-backend")).toBeNull();
  });

  it("never returns another user's key", async () => {
    const svc = makeService([
      { userId: "u2", provider: "external-resume-backend", apiKey: "enc:tok-other" },
    ]);
    expect(await svc.resolveServiceCredential("u1", "external-resume-backend")).toBeNull();
  });

  it("returns null when the credential has no key stored", async () => {
    const svc = makeService([{ userId: "u1", provider: "external-resume-backend", apiKey: null }]);
    expect(await svc.resolveServiceCredential("u1", "external-resume-backend")).toBeNull();
  });
});
