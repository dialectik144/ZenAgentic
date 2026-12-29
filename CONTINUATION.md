# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Current state — Phase 4: Agent Harness Integration (OpenCode-backed Coding Agent) complete + verified

ZenAgentic now runs real coding-agent sessions through the **existing authenticated OpenCode v2.7.0 service** using its documented HTTP API. No fake execution, no copied secrets, no new npm dependencies.

### Environment inspected (this milestone)
- OS: Ubuntu 26.04.1 proot inside Android Termux (`/data/data/com.termux` exists, `$PREFIX` empty, `uname` shows `PRoot-Distro`, `/etc/os-release` Ubuntu). Detected by `detectEnvironment()` as `termux-proot`.
- Node v26.15.1, npm 11.21.3, aarch64.
- OpenCode CLI: `/root/.opencode/bin/opencode`, version **v2.7.0**.
- Running OpenCode service: `opencode serve --service`, PID 23189, HTTP at `http://127.0.0.1:49374` (loopback only).
- Existing service registration: `/root/.local/state/opencode/service.json` (contains `url`, `password`, `pid`, `version`). **Not modified.** OpenCode's own CLI/current session was not touched, restarted, or reconfigured.
- OpenCode API auth: HTTP Basic, username `opencode`, password from the service registration file. OpenAPI spec fetched via `opencode api GET /openapi.json` (v2.7.0, OpenAPI 3.1).
- DeepSeek/OpenAI/Anthropic API keys in ZenAgentic's `.env`: none found; OpenCode credentials are not reused by ZenAgentic's own Chat provider layer.

### Implemented
- **`src/opencode.ts`** (new, zero dependencies):
  - `discoverOpenCodeService()`: checks `OPENCODE_SERVER_URL` (+ `OPENCODE_PASSWORD`/`OPENCODE_SERVER_PASSWORD`), `OPENCODE_SERVICE_FILE`, then OpenCode state dirs (`$XDG_STATE_HOME/opencode`, `~/.local/state/opencode`, Windows `%LOCALAPPDATA%\opencode\state`, `%LOCALAPPDATA%\opencode`, `%APPDATA%\opencode`, legacy `~/.config/opencode`) for `service.json` / `service-*.json`. Validates with `GET /api/info` (2.5 s timeout). Rejects non-loopback URLs. Never starts or restarts OpenCode.
  - `OpenCodeClient`: Basic auth `opencode:<password>` read at runtime; never logged/exposed. Methods for `info`, `project.list`, `agent.list`, `model.list`, `model.default`, `session.create`, `session.get`, `session.active`, `session.prompt`, `session.message.list`, `session.permission.list`, `session.permission.reply`, `session.interrupt`, `session.diff`, `vcs.status`, `vcs.diff`, `provider.list`.
  - `CODING_PERMISSIONS` session ruleset (applied on top of OpenCode agent rules; last match wins): allow `read`/`glob`/`grep`, allow `git status|diff|log|show`, **ask** for `edit`, `shell`, `.env` reads, `webfetch`/`websearch`; **deny** everything else (including `external_directory`, `subagent`, `question`, `skill`, `browser`, `execute`, `generate_image`).
  - `assessPermission()`: advisory risk classification for approval UI (high risk for sensitive paths, external directory, destructive/external shell commands, image generation; normal for edits/shell/tests/read/web).
  - `detectEnvironment()`: reports `windows | termux | termux-proot | linux | macos`.
- **`src/store.ts`**:
  - New table `coding_sessions` (id = OpenCode session id, title, directory, agent, provider_id, model_id, status, latest_prompt, timestamps, recorded input/output/cost totals).
  - New table `coding_permission_notices` (dedupe inbox approval entries per permission request).
  - Methods: `createCodingSession`, `getCodingSession`, `listCodingSessions`, `updateCodingSession`, `hasPermissionNotice`, `markPermissionNotice`.
  - Included in `exportData()` as `codingSessions`; no secrets stored.
- **`src/server.ts`**:
  - New `/api/system` (environment detection).
  - Coding endpoints: `GET /api/coding/status`, `GET /api/coding/workspaces`, `GET /api/coding/options?directory=...`, `GET/POST /api/coding/sessions`, `GET /api/coding/sessions/:id`, `POST /api/coding/sessions/:id/prompt`, `POST /api/coding/sessions/:id/permissions/:requestId`, `POST /api/coding/sessions/:id/interrupt`, `GET .../diff`, `GET .../git/status`, `GET .../git/diff?mode=working|branch|committed`.
  - Workspace validation: directory must exist; optional `WORKSPACE_ROOTS` allowlist (403 outside). Only loopback OpenCode service.
  - Session creation sends `permissions: CODING_PERMISSIONS`, `location.directory`, `agent`, `model {providerID, id}`, `metadata {zenagentic:true}`. Validates chosen model/agent against live OpenCode lists for that directory.
  - Status derivation from OpenCode active map + last idle message outcome / session outcome: `starting | running | waiting_approval | completed | failed | interrupted | idle`.
  - Sync integration: new pending permissions create `approval` inbox entries; terminal status transitions create `task_completed` / `task_failed` / `system` inbox entries and error records for failures; token/cost deltas from OpenCode session info are recorded as usage events (`source: "opencode-coding-agent"`).
  - OpenCode errors mapped without leaking credentials; permission decisions limited to `once` | `reject` (never `always`); interrupt also rejects any leftover pending permissions as a fallback.
  - Model list lazy-init retry (500 ms) for brand-new directories (OpenCode can return an empty model snapshot on the first call for a new location).
- **`public/` UI**:
  - New sidebar nav item **Coding Agent** (8 views total).
  - New coding task form: known project directory select + editable workspace path + Load button, model select grouped by provider (free models marked `· free` and preferred by default), agent select, prompt textarea.
  - Saved coding sessions list (resume by clicking).
  - Live session panel: status chip, workspace, agent, model, cost/tokens, Refresh / Cancel run, outcome banner.
  - Approval cards with action, resources, risk badge, reason, proposed edit patches (`metadata.files`), **Approve once** / **Reject** buttons.
  - Transcript showing user messages, assistant text, tool calls with status/input/output, shell output, idle outcomes.
  - File changes section with per-file diff patches + on-demand Git status / Git diff.
  - Follow-up composer to resume the same OpenCode session.
  - Polls every 1.5 s only while status is `running`, `waiting_approval` or `starting`; stops when leaving the view or reaching a terminal state.
  - Styles added for tool cards, code blocks, permission cards, diff entries, policy list; responsive existing layout preserved.
- **Tests** (`npm test` → **31/31 pass**; `npm run typecheck` clean):
  - New `test/coding.test.ts`: 7 tests (permission risk assessment, coding ruleset, environment detection, OpenCode discovery + loopback rejection, coding session store persistence across reopen, full Coding Agent API workflow with a fake authenticated OpenCode v2 server, unavailable-OpenCode behavior).
  - Full workflow test verifies: auth header, model/agent filtering, free flag, default model, workspace restriction 403/400, session create body (permissions/location/model/agent/metadata), proposed patch in pending permission, invalid `always` decision rejected 400, approve once, tool output + assistant reply + diff + cost, usage + inbox notifications, git status/diff proxy, follow-up resume with cumulative usage delta, rejection path (tool error, empty diff), cancellation path (interrupt + reject pending permission), saved sessions, export without OpenCode password, 404 unknown session.
  - Existing 24 tests still pass.

### Live verification on Android Termux (real OpenCode + free model, no paid calls)
- Started the real ZenAgentic server on `http://127.0.0.1:3000`; coding status: `available: true, version: "2.7.0", source: "service registration", environment: "termux-proot"`.
- Created disposable git repo `/tmp/opencode/zenagentic-demo` with `greet()` missing a trailing `!` and a failing test.
- Ran task through ZenAgentic API on port 3000 with:
  - model `opencode/deepseek-v4.1-flash-free` (cost 0 per OpenCode model list)
  - agent `build`
  - session id `ses_d3eab581cffe7r1j0wrvEpMY99`
- Observed:
  - Read tool read `src/greet.js` and `test/greet.test.js`.
  - Status `waiting_approval` with `edit ["src/greet.js"]` (risk normal, save `["*"]`) → approved once via ZenAgentic.
  - Edit applied: `` `Hello, ${name}` `` → `` `Hello, ${name}!` ``.
  - Status `waiting_approval` with `shell ["npm test"]` → approved once via ZenAgentic.
  - `npm test` output captured: `tests 1 / pass 1 / fail 0`.
  - Final status `completed`, outcome `succeeded`, cost `0`, tokens `{input: 3143, output: 388, reasoning: 30}`.
  - Session diff: `src/greet.js` (+1 −1, modified); Git status showed `M src/greet.js`.
  - Inbox received `approval` entries and `task_completed`; usage recorded 1 request / 3531 tokens / $0.
  - Restarted ZenAgentic; session list and full detail (messages, diff, outcome) still loaded from SQLite + OpenCode.
- Permission rejection verified live on temp server 3212: rejecting an `edit` request returned tool error "Rejected by user in test", left `README.md` unchanged, and diff stayed empty.
- Cancellation verified live on temp server 3212: approving `sleep 25`, calling interrupt returned `{"interrupted":true,...}`, and the run ended `interrupted` without waiting 25 s.
- Additional real OpenCode probe confirmed interrupt while a permission is pending clears the pending permission and ends the session as `idle: interrupted`.
- Secret check: OpenCode password was not found in `data/zenagentic.db`, server logs, or frontend code; export JSON test asserts it is excluded. No `.env` was created in the repo.

### Git
- Branch `master`. Commit history:
  1. `9db8e8b` Initial AgentFoundry v0.1 foundation
  2. `d17701c` Rebrand to ZenAgentic and add provider connection status
  3. `306eb6e` Add model availability/inference checks and persistent conversation history
  4. `704be02` Build Mission Control UI and persistent workspace
  5. (this milestone) `Add OpenCode-backed coding agent harness` — commit locally, not pushed.

### Remaining limitations / next steps
1. No multi-agent delegation yet (single OpenCode session workflow implemented first, as instructed).
2. Coding Agent requires an already-running OpenCode v2 service; ZenAgentic does not start one. Other OpenCode versions may need adapter adjustments.
3. No streaming events from OpenCode; UI polls every 1.5 s while running.
4. No UI to delete/archive saved coding sessions.
5. Agents page definitions are still separate from OpenCode sessions; wiring ZenAgentic Agents into delegation is future work.
6. No restore/import UI for backups.
7. No server authentication on ZenAgentic itself (bind 127.0.0.1; never expose publicly).
8. Visual browser testing still not automated (no headless browser available); DOM IDs (80), JS syntax and HTTP endpoints verified statically/live.

## Suggested next steps
1. Use Coding Agent UI on phone browser (`http://127.0.0.1:3000` → Coding Agent) and confirm visual layout.
2. Implement agent delegation: map ZenAgentic agent roles to OpenCode sessions/subagents under user approval.
3. Add streaming progress via OpenCode `GET /api/event` proxy (optional).
4. Add session archive/delete controls.
5. Windows 11 smoke test (PowerShell `npm install`, `npm run build`, `npm start`; OpenCode state discovery covers `%LOCALAPPDATA%` and `%USERPROFILE%\.local\state`).
6. Connect a real Chat model (DeepSeek key in `.env` or local Qwen server).

## How to resume
```sh
cd ~/projects/ZenAgentic
npm run typecheck
npm test
npm start     # http://127.0.0.1:3000, data in ./data/zenagentic.db
```
Key backend files: `src/opencode.ts`, `src/store.ts`, `src/server.ts`, `src/providers.ts`, `src/pricing.ts`. UI: `public/index.html`, `public/styles.css`, `public/app.js`.
