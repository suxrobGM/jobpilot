import { CREDENTIAL_KINDS, SERVICE_PROVIDERS } from "@jobpilot/contracts/credential";

export const serviceProviderParam = z.object({ provider: z.enum(SERVICE_PROVIDERS) });

import { boardRefSchema } from "@jobpilot/contracts/job-board";
import { z } from "zod/v4";

export const domainResolveQuery = z.object({ domain: z.string().trim().min(1) });

/** A stored credential without its secrets: the agent reads those through `/resolve` only. */
export const credentialRecordSchema = z.object({
  id: z.uuid(),
  kind: z.enum(CREDENTIAL_KINDS),
  board: boardRefSchema.nullable(),
  provider: z.enum(SERVICE_PROVIDERS).nullable(),
  email: z.string().nullable(),
  hasPassword: z.boolean(),
  hasApiKey: z.boolean(),
});

export const credentialListSchema = z.array(credentialRecordSchema);

/** Effective login resolved for a board domain (mirrors `ResolvedCredential`), or null. */
export const resolvedCredentialSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    password: z.string(),
    kind: z.enum(["board", "default"]),
  })
  .nullable();

/** The decrypted service key for one provider, owner-scoped — the only path that exposes it. */
export const resolvedServiceCredentialSchema = z
  .object({ provider: z.enum(SERVICE_PROVIDERS), apiKey: z.string() })
  .nullable();
