# JobPilot terminal host

A local .NET process that runs one Claude Code or Codex PTY for the web app and drives the pilot
loop. It holds no cloud state.

## Linux startup troubleshooting

If the dashboard can't connect, first run `curl -fsS http://localhost:4102/healthz`.
A healthy host can still fail to start a provider session. In that case, check
its logs and confirm `claude --version` or `codex --version` works on the host's
`PATH`. The dashboard's generic install hint also appears for PTY failures; it
doesn't necessarily mean the CLI is missing.

- **`CPU ISA level is lower than required`:** The native executable may require
  `x86-64-v3`, which older x86-64 CPUs don't support. Check the executable with
  `readelf -n ~/.jobpilot/jobpilot`. Reinstalling the same binary won't help.
  Run a managed build from the checkout instead.
- **`You must set enviroment: DOTNET_EnableWriteXorExecute=0`:** Start the
  managed host with `DOTNET_EnableWriteXorExecute=0` in its environment before
  .NET starts. Scope it to the host launch; don't set it globally or in the
  provider's settings.

### Run an isolated managed host

Use the .NET 10 SDK (`dotnet --list-sdks`). Before launching, check whether a
host already owns port `4102`. Restarting it ends any active session, and
reusing its saved `pilot.json` can resume queued work. For troubleshooting,
use a fresh directory so the existing installation and pairing are untouched.
Run this from the repo root once `4102` is free:

```bash
run_dir=$(mktemp -d /tmp/jobpilot-dev-terminal.XXXXXX)
ln -s "$PWD/plugin" "$run_dir/plugin"
dotnet build apps/terminal/JobPilot.Terminal.csproj -p:PublishAot=false -m:1 -o "$run_dir/host" &&
  DOTNET_EnableWriteXorExecute=0 dotnet "$run_dir/host/jobpilot.dll"
```

From another shell, check `curl -fsS http://localhost:4102/healthz`. The managed
host starts unpaired and does not auto-update the installed release. Connect it
from [http://localhost:4100](http://localhost:4100) when you're ready for the
agent to run. Stop this foreground host with Ctrl+C.

## Layout

One folder per feature; namespaces match folders.

| Folder | What it does |
| --- | --- |
| `Hosting/` | DI, middleware, `/healthz`, `/shutdown`, origin allowlist, AOT JSON context. |
| `Install/` | Install layout and the `jobpilot://` scheme. |
| `Install/Updates/` | `HostUpdater` installs a release, `HostRelaunch` restarts on the same port, `HostSelfUpdate` updates on a 426. |
| `Providers/` | Per-CLI launch arguments: `ClaudeProvider`, `Codex/`. |
| `Sessions/` | `TerminalSession` owns the live session; `Pty/` spawns it, `Relay/` bridges WebSockets. |
| `Pilot/` | `PilotLoop` runs cycles, `CycleRunner` runs one, `PilotEventListener` routes API events. |
| `Pilot/Pairing/` | `PairingStore` keeps the paired account in `pilot.json`; `TokenProtection` wraps its token. |
| `Pilot/Agent/` | `PilotAgent` types into the session for a run; `StuckDetector` spots a stuck agent. |
| `Pilot/Api/` | JobPilot API calls and wire records. |
| `Pilot/Telemetry/` | `/v1/logs`: token usage and run steps from the CLI's OTLP logs. |

## Flows

- **Session.** `/sessions/start` prepares the provider workspace, builds the child environment
  (`SessionEnvironment`) and spawns a `PtyProcess`. `TerminalRelay` fans output to every WebSocket
  and keeps a 512 KB replay.
- **Pilot.** While paired, each cycle probes `/api/pilot/activity`, refreshes the task list, and
  either sleeps (no tasks, or the user typed in the last 3 minutes) or starts a run: `/clear`, then
  the pilot skill with the run id, until `run.finished`. Stuck runs escalate check-in → skip →
  restart; three stuck runs or early exits in a row pause for 30 minutes. After a run the host
  posts token usage (`UsageMeter`) and reports the cycle. `StepRecorder` posts short step labels
  every 2 seconds; they never carry typed values, page text, query strings or full commands.
- **Update.** `HostUpdater` swaps the executable and `plugin/` (the rest of the install root may be
  user state), then `HostRelaunch` starts the new host. A 426 from the API triggers the same update.

## Shared state

- `TerminalSession.sync` guards the process and provider. A replaced process never reports an exit,
  so a stale exit can't stop a newer session.
- `TerminalRelay.sync` orders replay writes against client registration.
- `PairingStore.sync` guards the pairing and the atomic `pilot.json` replace.
- `PilotLoop.sync` guards the cycle's cancellation source, published before reading settings so an
  unpair either cancels the cycle or is seen by it.

## Invariants

- A requested stop raises one exit and never shows a crash banner.
- `PilotApi` probes and reports never throw except on the caller's cancellation.
- A wake that keeps the pairing never interrupts the agent mid-turn; an unpair does.
- Terminal typing holds new runs, never the one in flight.
- `pilot.json` is DPAPI-protected on Windows and mode `0600` on Unix.
