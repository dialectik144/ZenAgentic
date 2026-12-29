# ZenAgentic on Windows 11 — short handoff

For the Dell Latitude 5421 (Windows 11, i5‑11500H, 16 GB RAM, 256 GB SSD).
Full detail lives in [SETUP.md](SETUP.md); this is the short path.

> **Verification status: NOT verified on a physical Windows 11 machine.**
> GitHub CI on `windows-latest` runners is green — run 52599372480 on
> `d4fa5cf` passed all 6 jobs (Ubuntu+Windows × Node 22/24/26, including the
> Windows build step). That supersedes the earlier failed run 52520150723
> (5 of 6 jobs) and the CRLF-only test failure in run 52594287961, both since
> fixed and pushed. CI runners are not a user's PC: no physical Windows 11
> run, real-browser/accessibility pass, or live Windows OpenCode/MCP launch
> has happened yet. Treat the first Windows run as a smoke test, not a
> formality.

## 1. Prerequisites (target machine)

- Windows 11, PowerShell.
- Node.js **≥ 22.13.0** (required for built-in `node:sqlite`) — check with
  `node -v`. No other runtime dependencies are installed by the project
  (`npm ci` installs only TypeScript tooling as devDependencies).
- Optional: Git (for the bundle transfer below); Ollama for local models;
  OpenCode desktop/CLI if you want the Coding Agent.

## 2. Bring the source over from Android/Termux

Preferred — Git bundle (preserves history, excludes `data/` and `.env`):

```powershell
# On Android/Termux (in the repo):
git bundle create zenagentic.bundle master

# Copy zenagentic.bundle to the Dell, then in PowerShell:
git clone zenagentic.bundle ZenAgentic
cd ZenAgentic
```

Or copy a zip of the repo **excluding** `data/`, `.env`, `node_modules/`,
and `dist/` (all recreated on Windows).

**Never copy `.env`** (contains API keys/tokens) and never overwrite an
existing Windows `data/` folder with an Android one without reading §4.

## 3. First setup on Windows

```powershell
npm ci            # or: npm install
Copy-Item .env.example .env
notepad .env      # set keys; keep HOST=127.0.0.1 for local-only use
                  # optional: PLAYBOOK_DIR=C:\path\to\playbooks (outside this repo)
npm run typecheck
npm test
npm run build
npm start         # http://127.0.0.1:3000
```

Verify: open `http://127.0.0.1:3000` and check `/api/health` returns
`{"ok":true,...}`. If port 3000 is taken, set `PORT=3001` in `.env`.

Keep `ALLOW_NON_LOOPBACK=false` (default). Binding beyond loopback now
**requires** `ZENAGENTIC_AUTH_TOKEN` to be set — the server refuses to
start otherwise. Do not expose port 3000 to the network/firewall.

## 4. Moving your data (pick one)

**Preferred: JSON export/import (safe, credential-free)**
1. Android: Settings → **Export JSON** (or `GET /api/export`).
2. Windows: fresh install running → Settings → **Restore JSON (merge)**.
Exports never contain API keys, the auth token, OpenCode passwords, or
worker tokens. Workers re-register after a move (by design).

**Alternative: SQLite file copy (server stopped on both sides)**
1. Stop ZenAgentic on Android; copy `data/zenagentic.db` **and** any
   `-wal`/`-shm` siblings together.
2. Place them in the Windows `DATA_DIR` **only if that folder is new/empty**
   (never overwrite live Windows data blindly). Start the server; schema
   migrates automatically (currently v6).
Treat the `.db` file as sensitive: it contains worker token *hashes*.

Full procedure, WAL caveats, and disposable-data testing: SETUP.md §Restore
and §Migration.

## 5. Source / data / credentials separation

| What | Where | In Git? |
| --- | --- | --- |
| Source code | repo folder | yes |
| App data (SQLite, backups) | `DATA_DIR` (default `.\data`, gitignored) | no |
| Secrets (API keys, `ZENAGENTIC_AUTH_TOKEN`, OpenCode password) | `.env` only (gitignored), referenced by env-var name in the UI | never |
| Personal playbooks | a folder **outside** this repo, pointed to by `PLAYBOOK_DIR` in `.env` (e.g. `PLAYBOOK_DIR=C:\Users\<you>\Documents\ZenAgentic-Playbooks`) | never — a root `playbooks/` folder is also gitignored as a guard |

Nothing in the app writes secrets to the database, exports, logs, or the
browser. Provider keys are referenced by environment-variable *name* only.

## 6. OpenCode and local models on Windows

- ZenAgentic **never starts or reconfigures OpenCode**. It discovers an
  already-running service via its registration files
  (`%LOCALAPPDATA%\opencode\state`, `%LOCALAPPDATA%\opencode`,
  `%APPDATA%\opencode`, plus XDG paths) or via `OPENCODE_SERVER_URL` +
  `OPENCODE_PASSWORD` in `.env`. Credentials stay in OpenCode's files.
- Local inference is optional: install Ollama on Windows
  (`http://127.0.0.1:11434/v1`) or any OpenAI-compatible server, then
  configure it under Models. **No models are downloaded by this project.**
  With no local server running, providers correctly show
  “configured, disconnected”.

## 7. First-run checklist

- [ ] `node -v` ≥ 22.13.0
- [ ] `npm run typecheck`, `npm test`, `npm run build` all pass
- [ ] `npm start` → `/api/health` OK → UI loads at `127.0.0.1:3000`
- [ ] Dashboard shows real provider states (disconnected is fine)
- [ ] Coding Agent shows OpenCode connected *or* an honest not-found notice
- [ ] Data restored (§4) and visible (projects/tasks/agents)
- [ ] Record actual results (versions, test count, failures) in
      `CONTINUATION.md` — do not claim Windows support until this is done
