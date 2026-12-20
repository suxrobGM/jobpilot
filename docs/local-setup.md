# Local JobPilot setup (Linux)

Run these commands from the JobPilot checkout. Use a **regular terminal** for anything that prompts for a password: Claude Code’s `!` shell cannot prompt for `sudo` credentials. This setup uses native PostgreSQL on `127.0.0.1:5432`; it does not use the production SSH tunnel.

## Daily startup (after one-time setup)

```bash
pg_lsclusters; pg_isready -h 127.0.0.1 -p 5432; ss -ltn '( sport = :4100 or sport = :4101 or sport = :4102 )'
```

If `18 main` is `down`, start it. If `pg_lsclusters` shows a different version or cluster name, use the values it reports:

```bash
sudo pg_ctlcluster 18 main start
```

Once PostgreSQL is accepting connections and the three dev ports are free, start the web app, API, and terminal host with:

```bash
PATH="$HOME/.dotnet:$HOME/.bun/bin:$HOME/.local/bin:$PATH" DOTNET_EnableWriteXorExecute=0 bun run dev
```

Keep that terminal open. To restart, stop the stack with `Ctrl+C` and rerun the same launch command. If Claude Code started it as a background task, stop that task via `/tasks` instead of starting a second copy. Restart after changing `apps/api/.env`.

### Restart after a stale Turbopack cache error

If `next dev` logs a stale task reference or a task missing from memory or persistent storage, stop the dev stack first. Run the commands below from the checkout root. The `ss` output should show no listeners before you move the generated cache; skip the `backup=...` command if `apps/web/.next/dev` does not exist.

```bash
ss -ltn '( sport = :4100 or sport = :4101 or sport = :4102 )'
backup=$(mktemp -d /tmp/jobpilot-next-cache.XXXXXX) && mv apps/web/.next/dev "$backup/dev" && printf 'Saved previous dev cache in %s\n' "$backup"
PATH="$HOME/.dotnet:$HOME/.bun/bin:$HOME/.local/bin:$PATH" DOTNET_EnableWriteXorExecute=0 bun run dev
```

Next.js rebuilds the cache on startup. Once the web app responds, hard-refresh the browser to clear the old error overlay.

## One-time setup

### 1. Install the runtimes and dependencies

Skip installers for runtimes you already have. JobPilot uses Bun 1.4 and the **.NET 10 SDK** (not just the runtime). The user-local .NET install can coexist with the system SDK.

```bash
installer_dir=$(mktemp -d)
curl -fsSL https://bun.sh/install -o "$installer_dir/bun-install.sh" &&
  bash "$installer_dir/bun-install.sh"
curl -fsSL https://dot.net/v1/dotnet-install.sh -o "$installer_dir/dotnet-install.sh" &&
  bash "$installer_dir/dotnet-install.sh" --channel 10.0 --install-dir "$HOME/.dotnet"

export PATH="$HOME/.dotnet:$HOME/.bun/bin:$PATH"
bun --version
dotnet --version  # should start with 10.
bun install
```

The Bun installer requires `unzip` (`sudo apt install unzip` on Debian/Kali). Putting `~/.dotnet` first prevents an older system SDK from taking precedence. An SDK error `NETSDK1045` is a sign to check `command -v dotnet` and `dotnet --list-sdks`. The combined launcher stops all three services if one exits.

### 2. Start PostgreSQL and check for existing data

On Debian/Kali, if PostgreSQL is not installed, use `sudo apt install postgresql postgresql-client`. Check the cluster and port before starting or creating anything:

```bash
pg_lsclusters
ss -ltn '( sport = :5432 or sport = :5433 or sport = :5434 )'
sudo pg_ctlcluster 18 main start  # only if this cluster is down
sudo -u postgres psql -p 5432 -d postgres -Atqc \
  "SELECT datname FROM pg_database WHERE NOT datistemplate;"
```

If `jobpilot` exists, reuse it. If it does not and you need old accounts or applications, check `docker ps -a`, other local clusters, and local database backups before creating a fresh one. In the setup this guide records, `5433` belonged to another app and the old `5434` copy was absent. An open port alone does not identify the right database.

### 3. Create a fresh database only if needed

Run each command as written in a regular terminal. Both commands need their own `sudo -u postgres`.

```bash
sudo -u postgres createuser -p 5432 --pwprompt jobpilot
sudo -u postgres createdb -p 5432 --template=template0 --owner=jobpilot jobpilot
```

Choose a local-only password. If the role already exists, skip `createuser` and use its password. For a dedicated dev role that you own, you can reset a forgotten password with `sudo -u postgres psql -p 5432 -d postgres -c '\password jobpilot'`.

Using `template0` avoids the `template1` collation-version error encountered after a system update. A warning about the `postgres` database can still print; verify the new database rather than changing any existing database’s collation:

```bash
psql -h 127.0.0.1 -p 5432 -U jobpilot -d jobpilot -W -c 'SELECT current_database(), inet_server_port();'
```

### 4. Configure the app, migrate, and seed

Only copy the templates if the destination files do not already exist:

```bash
[ -f apps/api/.env ] || cp apps/api/.env.example apps/api/.env
[ -f apps/web/.env.local ] || cp apps/web/.env.example apps/web/.env.local
```

Set the active `DATABASE_URL` in `apps/api/.env` to the local instance. Replace `YOUR_PASSWORD` with the role’s password, percent-encoding URL-special characters. Never commit `.env` or paste the URL into chat.

```dotenv
DATABASE_URL=postgresql://jobpilot:YOUR_PASSWORD@127.0.0.1:5432/jobpilot
```

For a new API config, generate `SECRET_MASTER_KEY` with `openssl rand -base64 32` and save it in `apps/api/.env`. Keep an existing key when reusing an existing database. In `apps/web/.env.local`, set `NEXT_PUBLIC_API_URL=http://localhost:4101`. Leave `RESEND_API_KEY` unset or empty for local development to have verification and reset links logged by the API instead of emailed.

After confirming the URL is local and that no exported `DATABASE_URL` overrides it, run:

```bash
unset DATABASE_URL
bun run db:setup
PATH="$HOME/.dotnet:$HOME/.bun/bin:$HOME/.local/bin:$PATH" DOTNET_EnableWriteXorExecute=0 bun run dev
```

`db:setup` generates Prisma Client, applies pending migrations, and seeds default data. It is not part of daily startup. Never run setup or reset against the production tunnel.

## Verify and connect the agent

In a second terminal:

```bash
curl -fsS http://localhost:4101/api/health       # API liveness
curl -fsS http://localhost:4101/api/public/stats # API can query PostgreSQL
curl -fsS http://localhost:4102/healthz         # terminal host health
curl -fsSL -o /dev/null -w 'Web: HTTP %{http_code}\n' http://localhost:4100
```

Open [http://localhost:4100](http://localhost:4100). On a fresh database, create a new account and use the verification link from the API log if local email delivery is disabled. Then open the agent drawer and connect. A healthy terminal host can still report `session: stopped` before an agent session starts.

If the terminal says to sign in but includes Prisma `P1001` or “Can’t reach database server,” fix the database connection first. Check the cluster, the URL’s port, and that the API was restarted after editing `.env`. For `28P01`, check that the role password matches `.env` and that URL-special characters are encoded.

If the terminal fails to start and specifically asks for `DOTNET_EnableWriteXorExecute=0`, stop the existing dev stack and rerun the [daily startup command](#daily-startup-after-one-time-setup). Keep this setting on the launch command, not in your shell profile. Reopen the agent terminal after the host restarts.
