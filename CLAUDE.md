# JobPilot

Multi-user AI job-application app. The web UI and API are cloud-hosted and shared. The API owns
all state. Each user runs the agent locally: Claude Code or Codex in a .NET PTY host, plus
Playwright. Dev ports: web `:4100`, API `:4101`, PTY host `:4102`.

Auth: the web signs in with an opaque session (httpOnly `session` cookie, a row in `auth_tokens`).
It fetches the user's terminal token via `POST /api/auth/tokens/terminal` and hands
it to the PTY host, which sets `JOBPILOT_API_TOKEN`. Skills call the API through
`plugin/bin/jobpilot-api`, which sends it as `Authorization: Bearer`. Every bearer call (host and
skills) also sends `x-jobpilot-version`; the API answers 426 below `MIN_AGENT_VERSION`
(`apps/api/src/common/middleware/agent-version.ts`). Raise it when a release removes a route.

## Layout

| Path | What it is |
| --- | --- |
| `apps/web/` | Next.js 16 + MUI 9 on Bun. Talks to the API over HTTP only. `src/proxy.ts` is auth middleware, not a data proxy. |
| `apps/api/` | Elysia + Prisma 7 on Bun. Owns all persistence. Exports `type App` for Eden. Swagger at `:4101/swagger`. |
| `apps/terminal/` | .NET 10 PTY host. Tests in `tests/JobPilot.Terminal.Tests/`, solution `JobPilot.slnx`. |
| `packages/contracts/` | `@jobpilot/contracts`: shared Zod schemas. |
| `packages/api-client/` | `@jobpilot/api-client`: Eden client. |
| `plugin/` | One skill tree for Claude and Codex. Edit skills here directly. |
| `docs/`, `deploy/` | User docs. Production stack. |

## Commands (`bun run <name>`)

| Command | What it does |
| --- | --- |
| `dev` | Start all three apps. `dev:api` / `dev:web` / `dev:terminal` for one. |
| `db:tunnel` | SSH tunnel to remote PostgreSQL on `localhost:5433`. |
| `db:setup` | Prisma generate + migrate + seed. |
| `test` | API tests + contracts tests. |
| `build:web` / `build:terminal` | Production builds. The API runs from source. |
| `check` | Biome format + lint + import sort. Writes. |
| `ci` | `biome ci --error-on-warnings`. |
| `knip` | Dead files, exports, and dependencies. |
| `verify` | The CI gate: `ci`, `knip`, API and web typechecks, `test`. |

For local sign-in, use `http://localhost:4100`, not `127.0.0.1`; the default CORS
allowlist and session cookie depend on the hostname. On machines that freeze at
startup, [start API and web separately](docs/development.md#start-services-one-at-a-time)
and leave the terminal host off until the agent is needed. For CPU or PTY errors,
see [Linux terminal troubleshooting](apps/terminal/README.md#linux-startup-troubleshooting).

Check what's listening on `5432` and `5433` before assuming which database
`DATABASE_URL` hits. The SSH tunnel defaults to `5433`; it isn't needed when
using an existing local PostgreSQL instance.

Never run `biome check --write --unsafe`. It rewrites `cookie[KEY]!.set(…)` to `?.set(…)` and
drops auth cookie writes.

Run `bun run verify` before committing, plus `dotnet test` when `apps/terminal/` or `tests/`
changed. Commit with the `commit` skill.

## Code style

- Comment only a non-obvious why (constraint, trap, rejected alternative). One line, four max.
- No IIFEs. No fallback or compat shims; write a data migration.
- No nested ternaries. Everyday names over jargon.
- Export only what another file imports. `bun run knip` fails otherwise.
- A barrel is allowed only for a directory's public API with several outside importers, using
  named re-exports. `export *` only for a `package.json` `exports` target.
- Add a test only when it guards behavior that could realistically break. No redundant, duplicate,
  or meaningless tests (restating the implementation, re-testing what another test covers).
- Split a test file past a few hundred lines by domain. Shared fixtures go in `fakes.ts` or
  `builders.ts`.
