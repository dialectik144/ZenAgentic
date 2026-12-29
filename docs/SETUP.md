# ZenAgentic Setup, Backup, Restore and Migration

This guide covers installation and operation on Android (Termux) and Windows 11, plus safe backup, restore and migration procedures.

## Requirements

- **Node.js >= 22.13.0** (the built-in `node:sqlite` module is unflagged from v22.13.0 / v23.4.0).
  - Tested on Node v26.15.1 (Android Termux, aarch64, Ubuntu proot).
  - Node 22 emits an `ExperimentalWarning` for `node:sqlite`; it still works.
- npm
- No runtime npm dependencies. Dev dependencies: `typescript`, `@types/node`.
- Coding Agent only: an existing, authenticated **OpenCode v2** service (tested with OpenCode v2.7.0). ZenAgentic connects to it; it does not install, start, restart or reconfigure OpenCode.

## Android / Termux

```sh
cd ~/projects/ZenAgentic
npm install --no-audit --no-fund
cp .env.example .env        # optional
npm run build
npm start                   # http://127.0.0.1:3000
```

Keep it running while Termux is backgrounded:

```sh
termux-wake-lock
npm start                   # Ctrl+C to stop
termux-wake-unlock
```

- In Ubuntu proot, `$PREFIX` may be empty and `/etc/os-release` says Ubuntu; `detectEnvironment()` reports `termux-proot`. Application logic does not depend on Termux paths except environment detection.
- The server binds `127.0.0.1` by default. Setting a non-loopback `HOST` requires `ALLOW_NON_LOOPBACK=true`; even then, configure `ZENAGENTIC_AUTH_TOKEN` before exposing it to any network. Never expose the OpenCode control surface publicly.
- Health check:
  ```sh
  curl -s http://127.0.0.1:3000/api/health
  # {"ok":true,"name":"ZenAgentic","version":"0.1.0"}
  ```

## Windows 11 (PowerShell)

```powershell
cd C:\path\to\ZenAgentic
npm ci
Copy-Item .env.example .env   # optional
npm run typecheck
npm test
npm run build
npm start                      # http://127.0.0.1:3000
```

- Install Node.js LTS 22.13+ (26.x is the tested version line).
- `npm test` uses `node --test dist/test` (no shell glob), so it works in PowerShell/cmd as well as POSIX shells.
- OpenCode service discovery checks `%LOCALAPPDATA%\opencode\state`, `%LOCALAPPDATA%\opencode`, `%APPDATA%\opencode`, `%USERPROFILE%\.local\state\opencode`, and `$XDG_STATE_HOME/opencode` for `service.json` / `service-*.json`. Override with `OPENCODE_SERVICE_FILE` or `OPENCODE_SERVER_URL` + `OPENCODE_PASSWORD` if needed.
- Keep the processes in a terminal you control; no Windows service installation is required.

## Configuration (`.env`)

Environment variables override `.env`. `.env` is gitignored and must never be committed.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address |
| `PORT` | `3000` | Listen port |
| `ZENAGENTIC_AUTH_TOKEN` | *(empty)* | Optional bearer token protecting `/api/*`; the browser UI prompts for it on HTTP 401 |
| `ALLOW_NON_LOOPBACK` | `false` | Must be `true` to bind `HOST` to a non-loopback address |
| `DEFAULT_PROVIDER` | `local-qwen` | Default Chat provider |
| `DATA_DIR` | `./data` | Folder for `zenagentic.db` |
| `LOCAL_BASE_URL` | `http://127.0.0.1:8080/v1` | Local OpenAI-compatible server |
| `LOCAL_MODEL` | `qwen2.5-7b-instruct` | Local model name |
| `LOCAL_API_KEY` | `not-needed` | Local API key (most servers ignore it) |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek base URL |
| `DEEPSEEK_MODEL` | `deepseek-chat` | DeepSeek model |
| `DEEPSEEK_API_KEY` | *(empty)* | Required to enable DeepSeek |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI base URL |
| `OPENAI_MODEL` | `gpt-4o-mini` | OpenAI model |
| `OPENAI_API_KEY` | *(empty)* | Required to enable OpenAI |
| `CLAUDE_BASE_URL` | `https://api.anthropic.com` | Anthropic base URL |
| `CLAUDE_MODEL` | `claude-3-5-haiku-latest` | Claude model |
| `CLAUDE_API_KEY` | *(empty)* | Required to enable Claude |
| `MODEL_PRICING` | *(empty)* | Optional JSON USD per 1M tokens, e.g. `{"deepseek-chat":{"inputPer1M":0.27,"outputPer1M":1.10}}` — example values only, check current provider prices |
| `WORKSPACE_ROOTS` | *(empty)* | Optional comma/semicolon-separated allowlist of directories for the Coding Agent |
| `OPENCODE_SERVICE_FILE` | *(auto)* | Optional path to OpenCode's `service.json` |
| `OPENCODE_SERVER_URL` | *(auto)* | Optional loopback URL of an OpenCode server |
| `OPENCODE_PASSWORD` / `OPENCODE_SERVER_PASSWORD` | *(auto)* | Optional OpenCode Basic-auth password |

## What is stored where

- **Application data:** `data/zenagentic.db` (SQLite, WAL mode; sidecar files `zenagentic.db-wal`, `zenagentic.db-shm`).
  - Conversations and messages, projects, tasks + history, agents, memory notes (with visibility), inbox, coding sessions, usage events, error records, non-secret provider configs and orchestration registries.
- **Credentials:** `.env` or your environment; OpenCode's own registration file (e.g. `~/.local/state/opencode/service.json`). API keys and OpenCode's password are never written into ZenAgentic's SQLite database, exports, logs or browser assets.
- **Source:** Git working tree. `node_modules/`, `dist/`, `data/`, `.env`, `*.log`, `*.db*`, `service*.json` are gitignored.

## Backup

From the browser (**Settings → Storage, export & backup**):
- **Export JSON** (`GET /api/export`) — human-readable snapshot of all workspace data, excluding secrets.
- **Download SQLite backup** (`GET /api/backup`) — consistent `VACUUM INTO` snapshot of the database.

From the command line:
```sh
curl -s http://127.0.0.1:3000/api/export -o zenagentic-export.json
curl -s http://127.0.0.1:3000/api/backup -o zenagentic-backup.db
```

PowerShell:
```powershell
Invoke-WebRequest http://127.0.0.1:3000/api/export -OutFile zenagentic-export.json
Invoke-WebRequest http://127.0.0.1:3000/api/backup -OutFile zenagentic-backup.db
```

Treat exports and backups as sensitive local files: they contain your conversations, projects, tasks, agents and memory notes (but no API keys or OpenCode passwords).

## Restore

**Never overwrite the active database file while the server is running.** There are two restore methods:

### A. JSON export restore (safe while running)

This imports records through the API inside one SQLite transaction; it never replaces the database file.

From the browser: **Settings → Storage, export & backup → choose JSON file → Restore JSON (merge)**.

API:
```sh
curl -s -X POST http://127.0.0.1:3000/api/restore \
  -H 'content-type: application/json' \
  --data-binary @<(printf '{"export":'; cat zenagentic-export.json; printf ',"mode":"merge"}')
```
(PowerShell: build the JSON body with `Get-Content -Raw zenagentic-export.json` and `ConvertTo-Json`.)

- `mode: "merge"` (default) keeps existing rows and inserts missing ones by id. Provider settings/registries in the export are upserted; existing conversations/projects/tasks/agents/memory are not replaced.
- `mode: "replace"` clears workspace data first and requires `"confirm": "REPLACE"`. It is available through the API only; use it only with a verified backup.
- Validation errors (wrong app name, missing collections, invalid enum values, foreign-key failures) return HTTP 400 and roll back the entire transaction.
- A system notification "Workspace restored" is added to the Inbox on success.

### B. SQLite backup restore (server must be stopped)

1. Stop ZenAgentic (Ctrl+C) and confirm the process is gone.
2. Preserve the old database: `cp data/zenagentic.db data/zenagentic.db.before-restore` (and sidecars if desired).
3. Remove stale WAL/SHM sidecars and copy the backup:
   ```sh
   rm -f data/zenagentic.db-wal data/zenagentic.db-shm
   cp zenagentic-backup.db data/zenagentic.db
   ```
4. Start ZenAgentic again: `npm start`.
5. Verify via `GET /api/health` and the UI.

### Testing recovery with disposable data

Do not use your real database for restore tests. Example:
```sh
mkdir -p /tmp/zenagentic-restore-test
PORT=3213 DATA_DIR=/tmp/zenagentic-restore-test npm start
# exercise UI/API, export, then restore into another disposable DATA_DIR/port
```
Automated coverage: `test/foundation.test.ts` exports from one store and restores into a separate disposable database in both merge and replace modes, verifying rollback on invalid payloads and absence of secrets.

## Migration: Termux → Windows 11 (or reverse)

1. Stop the server on the source machine.
2. Copy the repository, excluding generated/local directories: `.git` (if you want history), `src/`, `public/`, `test/`, `docs/`, `AGENTS.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `README.md`, `CONTINUATION.md`, `package.json`, `package-lock.json`, `tsconfig.json`, `.env.example`, `.github/`.
   - Do **not** copy `node_modules/` or `dist/`; rebuild on the target.
   - Copy `.env` separately only if you intend to bring credentials (keep it out of Git).
3. To migrate workspace data, choose one:
   - Copy `data/zenagentic.db` while the source server is stopped, to `data/zenagentic.db` on the target (create `data/`), or
   - Move a JSON export and use **Restore JSON** on the target.
   - The SQLite database and JSON export are cross-platform.
4. On the target:
   ```sh
   npm ci
   npm run typecheck
   npm test
   npm run build
   npm start
   ```
5. If you set `WORKSPACE_ROOTS`, use the target's absolute paths (Windows paths like `C:\projects` are supported, semicolon or comma separated).
6. For the Coding Agent, ensure OpenCode is running and authenticated on the target, or set `OPENCODE_SERVICE_FILE` / `OPENCODE_SERVER_URL` + `OPENCODE_PASSWORD`.

## Troubleshooting

- **`No such built-in module: node:sqlite` or missing sqlite** → upgrade Node.js to >= 22.13.0.
- **`EADDRINUSE`** → another process is using the port; set `PORT=3001` in `.env` or stop the other server.
- **HTTP 401 `Authentication required`** → the server was started with `ZENAGENTIC_AUTH_TOKEN`; enter that token in the browser prompt (it is stored in sessionStorage and sent as `Authorization: Bearer ...`). API clients must send the same header or `X-ZenAgentic-Token`.
- **HTTP 403 `Host not allowed` / `Cross-origin request rejected`** → requests must use a loopback Host (`127.0.0.1`, `localhost`) and a same-origin browser Origin; cross-site requests are blocked by design.
- **`Refusing to bind to non-loopback HOST`** → set `ALLOW_NON_LOOPBACK=true` only if you intentionally bind a LAN address (and configure `ZENAGENTIC_AUTH_TOKEN`).
- **Coding Agent says OpenCode service not found** → make sure OpenCode is running (`opencode service status`), or set `OPENCODE_SERVICE_FILE` / `OPENCODE_SERVER_URL` + `OPENCODE_PASSWORD` in `.env`.
- **Connection statuses** → `Disconnected` = unreachable address; `Error` = server answered with an HTTP error (e.g. bad key, wrong model name); `Not configured` = missing cloud API key; `Authenticated` = address + credentials + model listing checked; `Inference ready` = a real test prompt succeeded.
- **Windows tests/gates** → CI workflow `.github/workflows/ci.yml` runs typecheck, tests and build on Ubuntu and Windows with Node 22 and 26 after the repository is pushed (push requires explicit approval).
