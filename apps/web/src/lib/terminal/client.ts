import type { PilotCycleStatus } from "@jobpilot/contracts/pilot";

const TERMINAL_HTTP_URL = process.env.NEXT_PUBLIC_TERMINAL_URL ?? "http://localhost:4102";

export const TERMINAL_WS_URL = `${TERMINAL_HTTP_URL.replace(/^http/, "ws")}/ws`;

/** URL scheme the host registers on Windows; opening it relaunches an offline host from the browser. */
export const TERMINAL_PROTOCOL_URL = "jobpilot://start";

export type TerminalProviderId = "claude" | "codex" | "devin";

export interface TerminalProviderInfo {
  id: TerminalProviderId;
  displayName: string;
  /** The CLI version the host read; null when it could not, or the provider declares no range. */
  version?: string | null;
  /** Absent on hosts older than the version probe, and for providers without a declared range. */
  versionStatus?: "supported" | "tooOld" | "tooNew" | "unknown" | null;
  versionFloor?: string | null;
  versionCeiling?: string | null;
}

/** Autonomous pilot-mode health from the host's /healthz. Additive; absent on older hosts. */
export interface PilotHealth {
  paired: boolean;
  /** The account the host is paired to; a different one means it needs pairing again. */
  userId?: string | null;
  /** Set while the user's typing in the terminal holds new runs back. */
  heldUntil?: string | null;
  lastCycleAt?: string | null;
  lastCycleStatus?: PilotCycleStatus | null;
}

export interface SessionStatus {
  /** "ok", or "degraded" when the host runs but sessions can't start (e.g. plugin tree missing). */
  status: string;
  session: "running" | "stopped";
  provider: TerminalProviderId;
  providers: TerminalProviderInfo[];
  /** Host binary version, for the dashboard's "update available" prompt (the plugin self-updates). */
  hostVersion: string;
  /** Human-readable reason when status is "degraded". */
  detail?: string | null;
  /** True when the host registered the jobpilot:// scheme, so the browser can relaunch it when offline. */
  canRelaunch: boolean;
  /** True when this is a published install, so the dashboard can offer a one-click self-update. */
  canUpdate: boolean;
  /** Pilot loop state; null/absent on older hosts. */
  pilot?: PilotHealth | null;
}

/** Outcome of a dashboard-triggered host self-update (POST /update). */
export interface UpdateResult {
  /** True when the host swapped + relaunched and is shutting down; the health poll rides it back to reachable. */
  updating: boolean;
  fromVersion: string;
  toVersion?: string | null;
  /** Why nothing happened: the host is current, a dev checkout, already updating, or missing a build for this platform. */
  reason?: "up-to-date" | "dev-checkout" | "in-progress" | "no-asset" | null;
}

export class TerminalApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "TerminalApiError";
  }
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${TERMINAL_HTTP_URL}${path}`, {
    method,
    headers: body != null ? { "content-type": "application/json" } : undefined,
    body: body != null ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    // The host answers errors as ProblemDetails; surface its detail instead of a bare status.
    let message = `JobPilot.Terminal ${method} ${path} -> ${response.status}`;
    try {
      const problem = (await response.json()) as { detail?: string; title?: string } | null;
      message = problem?.detail ?? problem?.title ?? message;
    } catch {
      // empty or non-JSON body (older host) - keep the fallback
    }
    throw new TerminalApiError(response.status, message);
  }
  if (response.headers.get("content-length") === "0") {
    return null as T;
  }
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : (null as T);
}

export function getTerminalHostStatus(): Promise<SessionStatus> {
  return send<SessionStatus>("GET", "/healthz");
}

interface StartOptions {
  cols: number;
  rows: number;
  provider: TerminalProviderId;
  /** Per-user agent PAT, injected into the PTY as JOBPILOT_API_TOKEN. */
  apiToken: string;
  /** Web app origin (this browser's location), injected into the PTY as JOBPILOT_WEB for user-facing links. */
  webUrl: string;
  /** Backend base URL the web talks to, injected into the PTY as JOBPILOT_API so the agent hits the same (possibly remote) API. */
  apiUrl: string;
  /** Playwright Extension token for this session only; "" clears a stale cached copy on the host. */
  browserExtensionToken?: string;
}

export function startSession(options: StartOptions): Promise<SessionStatus> {
  return send<SessionStatus>("POST", "/sessions/start", options);
}

export function killSession(): Promise<SessionStatus> {
  return send<SessionStatus>("DELETE", "/sessions/current");
}

/** Stops the session and the pilot loop, then exits the host app entirely (the pairing survives for the next launch). */
export function shutdownHost(): Promise<void> {
  return send<void>("POST", "/shutdown");
}

interface PairPilotOptions {
  provider: TerminalProviderId;
  /** Per-user agent PAT the pilot loop authenticates with. */
  apiToken: string;
  /** Backend base URL injected into the pilot PTY as JOBPILOT_API. */
  apiUrl: string;
  /** Web origin injected as JOBPILOT_WEB for user-facing links. */
  webUrl: string;
  /** The signed-in account, so a host paired to someone else gets re-paired. */
  userId: string;
  /** Playwright Extension token cached into pilot.json; "" clears, absent leaves the stored value. */
  browserExtensionToken?: string;
}

/** Pairs the host with this account; its loop runs whenever it is paired. */
export function pairPilot(options: PairPilotOptions): Promise<SessionStatus> {
  return send<SessionStatus>("PUT", "/pilot/pairing", options);
}

/** Ends the hold the user's typing put on new pilot runs. */
export function endPilotHold(): Promise<SessionStatus> {
  return send<SessionStatus>("DELETE", "/pilot/hold");
}

/** Ask the running host to self-update and relaunch; on `updating: true` poll health to see it return on the new version. */
export function triggerUpdate(): Promise<UpdateResult> {
  return send<UpdateResult>("POST", "/update");
}

const SKILL_PREFIX: Record<TerminalProviderId, string> = {
  claude: "/jobpilot:",
  codex: "$",
  devin: "/",
};

const PROVIDER_LABELS: Record<TerminalProviderId, string> = {
  claude: "Claude Code",
  codex: "Codex",
  devin: "Devin",
};

export function providerDisplayName(provider: TerminalProviderId): string {
  return PROVIDER_LABELS[provider];
}

export function formatSkillCommand(
  provider: TerminalProviderId,
  skill: string,
  args?: string,
): string {
  const suffix = args?.trim();
  const command = SKILL_PREFIX[provider] + skill;
  return suffix ? `${command} ${suffix}` : command;
}
