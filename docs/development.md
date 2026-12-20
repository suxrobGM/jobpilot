# Development guide

Technical reference for contributors. For a plain-language overview, read
[architecture.md](architecture.md) first.

## Local setup

```bash
git clone https://github.com/suxrobgm/jobpilot.git
cd jobpilot
bun install
```

The repo doesn't start a database for you. Use the [API](../apps/api/.env.example)
and [web](../apps/web/.env.example) examples to configure `apps/api/.env` and
`apps/web/.env.local`. Set `DATABASE_URL` to a reachable PostgreSQL instance.
If you already run PostgreSQL locally (often on `5432`), you don't need Docker
or an SSH tunnel. Check what's listening before assuming the example's `5433`
points at the right database. When preparing a dev database, `bun run db:setup`
generates the Prisma client, applies migrations, and seeds default data. It isn't
required on every restart.

Run `bun run dev` to start all three apps together, or start them separately as
shown below. Open [http://localhost:4100](http://localhost:4100), not
`http://127.0.0.1:4100`. With the default configuration, the API only allows the
`http://localhost:4100` origin for credentialed browser requests, and the terminal
host also allows that origin. `127.0.0.1` can serve the page but still show
**Failed to fetch** on login. Keep the web and API URLs on `localhost` so they
share the session cookie's host.

### Start services one at a time

On a machine that freezes during startup, start only what you need. Run each
service in a separate shell from the repo root and check it before starting the
next one:

1. **API:** `bun run dev:api`, then `curl -fsS http://localhost:4101/api/health`.
2. **Web:** `bun run dev:web`, then open `http://localhost:4100`. Next.js compiles
   routes on first access; a listening port doesn't mean the first page has
   finished compiling. If the page times out but the log still shows compilation,
   give it time before restarting.
3. **Terminal host:** Only needed for the agent, not for signing in. Run
   `bun run dev:terminal`, then `curl -fsS http://localhost:4102/healthz`.
   For Linux CPU or PTY startup errors, see
   [Linux terminal troubleshooting](../apps/terminal/README.md#linux-startup-troubleshooting).

Stop a foreground service with Ctrl+C in its shell. On Linux with systemd, you
can also run an individual service with resource limits. For example, start the
API in a transient user service instead of starting it in the foreground:

```bash
systemd-run --user --collect --unit=jobpilot-dev-api --working-directory="$PWD" \
  --property=CPUQuota=100% --property=MemoryMax=768M --property=MemorySwapMax=256M \
  --setenv="PATH=$PATH" --setenv=BIND_HOST=127.0.0.1 "$(command -v bun)" run dev:api
journalctl --user -u jobpilot-dev-api -f
# Stop the service when done (Ctrl+C above only stops following the log):
systemctl --user stop jobpilot-dev-api
```

`CPUQuota=100%` means one logical CPU's worth of time. `MemoryMax` is a hard
limit, not the app's normal usage. Don't reuse the API's limit for the web
compiler or agent; they can need more memory.

On Linux, check what is already running and whether the machine is short on RAM
or waiting on disk before retrying a startup:

```bash
ss -ltnp '( sport = :4100 or sport = :4101 or sport = :4102 or sport = :5432 or sport = :5433 )'
free -h
swapon --show
df -h .
vmstat 1 5
journalctl -b -u systemd-oomd --no-pager
```

Use the **available** RAM column in `free`. In `vmstat`, skip the first sample and
look at `wa` (I/O wait) alongside CPU use. A busy disk or an indexer competing
with swap can make the desktop feel frozen without maxing out the CPU. The
`systemd-oomd` journal can confirm a memory-pressure kill; use `-b -1` instead of
`-b` if the machine rebooted. Wait for heavy background disk work to settle
before retrying. Don't stop an existing database or other service just to free
a port without checking what uses it.

### Remote database over SSH

To use a remote PostgreSQL, open an SSH tunnel and point the API at the local
end. Fill in the `SSH_TUNNEL_*`, `REMOTE_DB_*`, and `LOCAL_DB_PORT` variables
in [apps/api/.env](../apps/api/.env) (see
[apps/api/.env.example](../apps/api/.env.example) for the full list), then
run:

```bash
bun run db:tunnel   # forwards localhost:5433 to the remote database; Ctrl+C closes it
```

While the tunnel is open, set
`DATABASE_URL=postgresql://<user>:<pass>@localhost:5433/<db>` in
[apps/api/.env](../apps/api/.env). `db:setup`, `db:studio`, and the API then
all talk to the remote database.

Set `REMOTE_DB_HOST` to `127.0.0.1` if PostgreSQL runs on the SSH server
itself. If you're going through a bastion host, set it to the database's
private address instead.

## Repository layout

- [apps/web/](../apps/web/): the hosted Next.js dashboard (dev `:4100`).
- [apps/api/](../apps/api/): the hosted Bun + Elysia + Prisma API. It owns
  all state (dev `:4101`, Swagger at `/swagger`).
- [apps/terminal/](../apps/terminal/): a .NET host that runs on each user's
  machine and connects one Claude Code or Codex terminal session to the
  dashboard (dev `:4102`).
- [plugin/](../plugin/): one plugin shared by Claude Code and Codex. It holds
  the skills, worker subagents, and Playwright MCP config. There's no build
  step.
- [packages/](../packages/): shared Zod contracts and the typed Eden Treaty
  API client.

## Tech stack

| Layer              | Choice                                         |
| ------------------ | ---------------------------------------------- |
| Runtime            | Bun 1.4                                        |
| Web                | Next.js 16 (App Router, RSC, typed routes)     |
| UI                 | MUI 9                                          |
| Forms              | TanStack Form 1 + Zod v4                       |
| Server state       | TanStack Query 5                               |
| API                | Elysia + Eden Treaty (end-to-end types)        |
| Database           | PostgreSQL via Prisma 7 + `@prisma/adapter-pg` |
| Realtime           | In-process SSE channels                        |
| Terminal host      | .NET 10 ASP.NET Core, ConPTY via Quick.PtyNet  |
| Browser automation | Playwright via the Playwright MCP server       |

## How the pieces fit

The web app and API are hosted and shared by all users. Each user runs a
terminal host and the provider plugin on their own machine. The local agent
calls the API as the signed-in user, using a terminal token that the
terminal host puts into the session's environment.

### Topology

```mermaid
flowchart LR
    subgraph Cloud [Hosted]
        WEB["Next.js web (:4100 dev)"]
        API["Elysia API (:4101 dev)"]
        DB[(PostgreSQL)]
    end
    subgraph Local [User's machine]
        T["JobPilot.Terminal :4102"]
        P["Claude Code / Codex<br/>+ jobpilot plugin"]
        B["Browser (Playwright MCP)"]
    end
    WEB -- "HTTP + SSE" --> API
    API --> DB
    WEB -- "xterm.js WS + POST /sessions/*" --> T
    T -- "PTY stdin/stdout" --> P
    P -- "jobpilot-api, Bearer JOBPILOT_API_TOKEN" --> API
    P --> B
```

### Web

[apps/web/](../apps/web/) is the Next.js UI: the Pilot home (thread, chat,
needs-you, notices), the pipeline with live per-job progress, inbox,
networking, the resume studio, Upwork (proposals, profile, inbox), analytics,
settings, and the agent drawer. The drawer has an Activity tab (temporary steps streamed from
the API, plus recent run summaries) and a Terminal tab, an xterm.js panel that installs, starts,
and monitors the local agent. The Activity browser switch sets the local host's mode for the next
provider session; it doesn't interrupt the current session.

Both the browser and the Next.js server call the API directly through
`API_BASE_URL`. Nothing proxies data in between.

### API

[apps/api/](../apps/api/) is Elysia + Prisma and owns all state. It serves a
typed `/api/*` surface, with Swagger at `/swagger`. The Prisma schema is split
by domain under `apps/api/prisma/schema/`.

### Terminal host

[apps/terminal/](../apps/terminal/) is an ASP.NET Core minimal API that owns
one provider PTY (ConPTY via Quick.PtyNet). It streams that PTY to the web's
xterm.js over a WebSocket.

Endpoints: `POST /sessions/start`, `DELETE /sessions/current`,
`PUT /pilot/pairing`, `DELETE /pilot/pairing`, `DELETE /pilot/hold`,
`POST /v1/logs` (the CLI's OTLP log export, read for token usage and live
steps), `GET /healthz`, `GET /ws`.

`/sessions/start` takes the user's terminal token and starts the provider
with these environment variables:

- `JOBPILOT_API_TOKEN`, `JOBPILOT_API`, and `JOBPILOT_WEB`
- `JOBPILOT_SKILLS_ROOT` and `JOBPILOT_WORKSPACE_ROOT`, for wrappers
- `plugin/bin` at the front of `PATH`

That's what lets skills call the API through `jobpilot-api` with no manual
setup.

Each terminal host owns one PTY, and the session outlives the browser tab.
When the panel reopens, it reconnects a WebSocket to the running session and
replays the most recent output (`TerminalRelay`, 512 KB, cleared when a new
session starts). Switching providers restarts the PTY.

The web never types into the PTY. Buttons create pilot requests
(`POST /api/pilot/requests`), and the paired host's pilot loop runs them as
normal runs, typing the pilot skill with the run id (`/jobpilot:pilot` for
Claude, `$pilot` for Codex). When a new release is out, the agent drawer shows
an update banner. The guided
update replaces the host and plugin and, on Claude, finishes with
`/reload-plugins`.

### Plugin loading

[plugin/](../plugin/) is a single tree used by both providers, with no
generation step:

- `skills/<name>/SKILL.md`: one workflow per folder. Shared docs live in
  `skills/_shared/`, which has no `SKILL.md`, so neither provider lists it as
  a skill. Skills refer to each other by name and to shared docs by relative
  path (`../_shared/<doc>.md`), so the same text works for both providers.
- `agents/*.md`: worker subagents (`job-scorer`, `job-applier`,
  `job-searcher`, `job-researcher`, `networking-worker`). Job skills hand
  them one item at a time so heavy browser output stays out of the main session. Each worker
  includes the rules it needs instead of reading shared docs, and uses the
  session's model. Claude finds them on its own; the host writes Codex copies
  (see below). Runtimes without subagents do the work inline.
- `.mcp.json`: the Playwright MCP server.
- `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`: the provider
  manifests. Codex ignores Claude-only frontmatter like `allowed-tools`.
- `settings/claude.json` and `settings/codex.json`: agent settings shipped
  with the plugin. They aren't named `settings.json` at the plugin root
  because that name is reserved and only honors the `agent` and
  `subagentStatusLine` keys.

The terminal host starts the providers like this:

```text
claude --permission-mode auto --settings plugin/settings/claude.json --plugin-dir plugin
codex --no-alt-screen --approve-for-me -c <override>
```

Both run with automatic approval review, so a blocked action shows up as a
prompt in the dashboard terminal. `settings/claude.json` pins Sonnet and
describes the JobPilot API under `autoMode.environment`.

Codex has no `--settings` flag, and it only loads a project
`.codex/config.toml` for trusted projects. So
[CodexConfig](../apps/terminal/Providers/Codex/CodexConfig.cs) turns
`settings/codex.json` into `-c` arguments. If the file is missing, it logs a
warning and starts anyway.

Codex has no `--plugin-dir` either. Before each launch the host:

- copies the skill tree into `<root>/.agents/skills`, where Codex looks for
  repository skills (leaving out the marketplace-owned `setup` skill),
- turns the bundled `.mcp.json` into `-c mcp_servers.*` overrides,
- writes `<root>/.codex/agents/*.toml` from `plugin/agents/*.md`, with each
  body inlined as `developer_instructions`, so Codex gets the same workers. The repo's copies are
  checked in so Codex run straight from the repo has them too, and a terminal
  test fails when they drift from `plugin/agents`.

Both provider marketplaces contain only `setup`. The full skill tree comes
from the host. The marketplace copies are published to
[claude-plugins](https://github.com/suxrobGM/claude-plugins) and
[codex-plugins](https://github.com/suxrobGM/codex-plugins), synced from
`plugin/` on each release tag. The root `.claude/settings.json` only sets
trust policy for this repo; behavior belongs to the plugin.

### Apply lifecycle

```mermaid
sequenceDiagram
    participant W as Web (Pipeline)
    participant API as API :4101
    participant T as Terminal :4102 (pilot loop)
    participant S as pilot skill (PTY)
    participant B as Browser (Playwright MCP)

    W->>API: POST /pilot/requests {taskType: "job.apply"}
    API-->>T: SSE request.created (wake)
    T->>API: POST /pilot/tasks/refresh, POST /pilot/runs
    T->>S: PTY stdin: /jobpilot:pilot <runId>
    S->>API: GET /health, /user, /credentials/resolve, /applications/duplicates
    S->>B: navigate, login, fill, submit
    T->>API: POST /pilot/runs/[id]/steps (from the CLI's OTLP logs)
    S->>API: PATCH /feeds/[id]/jobs/[jobKey], POST /pilot/runs/[id]/result
    API-->>W: SSE run.steps, run.finished → query invalidation → refetch
```

### Live updates

Skills write through `/api/feeds/*`. The web opens one `EventSource` per channel
(`workspace`, `inbox`, `resume`, `upwork`, `pilot`) and, on each event, invalidates
the TanStack Query cache so the page refetches the real state from PostgreSQL. The pilot channel also carries the host's control events
(`run.interrupt`, `run.steer`) and live `run.steps`. They're defined in `packages/contracts/src/sse/channels/`.

### Skills

`plugin/skills/_shared/setup.md` is the one place that defines how skills
load config:

1. `/api/health`
2. `GET /api/user` (the payload comes back bare, with no `data.` wrapper)
3. `GET /api/credentials/resolve?domain=…`
4. Resumes through `GET /api/resumes/[id]` (content), `/pdf` (rendered), or
   `/source` (the uploaded file)

The other shared docs cover browser behavior that many skills need:
`auth.md` and `browser-tips.md`. `feed-flow.md` holds the steps every job
skill shares (searching through the pilot's agents, the applied check, result
writes, worker input, and rules). `apps/api/src/plugin-links.test.ts` fails when
a skill calls an API route or links a web page that doesn't exist. Skills that write text call the `humanizer` skill by
name in **embedded mode**, so only the final text comes back.

The resume skills form a chain, and each has one rule:

- `extract-resume` copies the PDF into `ResumeData` word for word. It doesn't
  improve anything or invent fields. On a *first* extraction it then runs
  `review-resume`. `--force` skips that step, because the user asked for
  exactly what the PDF says.
- `review-resume` writes one `Suggested rewrite` variant whose `changeNotes`
  list every change. It never edits a base resume. The dashboard's Apply
  button does that through `POST /api/resumes/variants/[id]/apply`, which
  copies the content onto the base and deletes the variant in one
  transaction, so a suggestion can't be applied and still be on offer. The
  stored source PDF is always there to go back to.
- `tailor-resume` owns per-job variants: choosing the base, deciding whether to
  reuse a variant or make a new one, rewording entries, and `structure`
  (reordering, dropping, merging, and promoting projects).

The server guards live in `apps/api/src/modules/resume/tailoring/`, and they
are the core of the design. In `structure.ts` the model only chooses *which*
entries to combine. The server works out every date and only accepts known
umbrella employer names, so no request can add an employer or stretch a date
range.

The wording checks are split by concern:

- `facts.ts` knows what the resume actually states: its numbers and its tech
  names.
- `guards.ts` checks reworded bullets against their originals, checks the
  summary and headline against the base, and rejects stock phrasing that
  reads as machine-written.
- `entries.ts` handles merges and promotions, including retitling.

Anything a check can prove wrong returns a 422 instead of a warning. A
warning is something the agent repeats and moves past, which means a made-up
claim the user never sees. The one warning left is for a new job title that
shares no word with the old one, because that test is only a guess. "SWE II"
to "Software Engineer" is an honest expansion with no shared word, and
rejecting it would do more harm than flagging it.
