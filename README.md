# ZenAgentic

Lightweight, local-first AI **Mission Control** workspace with a built-in **Coding Agent** backed by the OpenCode engine. Runs on Node.js with a polished dark browser dashboard and supports multiple model backends through a modular, configurable provider layer:

- **Local Qwen** (any OpenAI-compatible server: llama.cpp, Ollama, LM Studio, vLLM) — for local abliterated Qwen models
- **DeepSeek** (OpenAI-compatible cloud API) — can point at a cloud-hosted abliterated DeepSeek endpoint via `DEEPSEEK_BASE_URL`
- **OpenAI** (optional)
- **Claude / Anthropic** (optional, Messages API)

Main areas: Dashboard, Chat, **Coding Agent**, Projects, Agents, Memory, Inbox, Settings (no Prompt Studio).

The architecture for universal AI orchestration is documented in [ARCHITECTURE.md](ARCHITECTURE.md).

## Requirements

- Node.js **22.5+** (tested on Node 26.15.1, Android Termux aarch64 / Ubuntu proot). Required for the built-in `node:sqlite` module.
- npm
- **For the Coding Agent:** an existing OpenCode installation (tested with OpenCode v2.7.0, HTTP API v2) that is already authenticated. ZenAgentic connects to the running OpenCode service through its documented HTTP API. It does not start, restart, or modify OpenCode or its credentials.
- No Docker, no paid services required, no database server, no external runtime dependencies

Runtime dependencies: **none**. Only dev dependencies are `typescript` and `@types/node`.

## Quick start (Termux on Android)

```sh
pkg update
pkg install nodejs-lts git        # if not already installed
cd ~/projects/ZenAgentic
npm install --no-audit --no-fund
cp .env.example .env              # optional; defaults work without it
npm run build
npm start
```

Then open `http://127.0.0.1:3000` in the phone browser.

To expose it to another device on the same Wi-Fi, set `HOST=0.0.0.0` in `.env` (there is no authentication yet — trusted networks only, and never expose the agent control surface publicly).

Keep it running while Termux is backgrounded:

```sh
termux-wake-lock
npm start
# Ctrl+C to stop, then: termux-wake-unlock
```

### Windows 11

Copy the project folder (excluding `node_modules/`, `dist/` and `data/`), install Node.js LTS (22.5+), then in PowerShell:

```powershell
npm install
npm run build
npm start
```

All scripts are cross-platform; `.env` loading is built in. OpenCode service discovery checks the Windows registration paths as well as `~/.local/state/opencode`.

## Coding Agent (OpenCode integration)

The **Coding Agent** section runs real coding tasks through your existing authenticated OpenCode service. It is not a mock or a dashboard-only feature.

### How it connects

- ZenAgentic discovers the already-running OpenCode service from:
  1. `OPENCODE_SERVER_URL` (+ `OPENCODE_PASSWORD` / `OPENCODE_SERVER_PASSWORD`), or
  2. the OpenCode registration file (`service.json` / `service-*.json`) in `$XDG_STATE_HOME/opencode`, `~/.local/state/opencode`, and on Windows `%LOCALAPPDATA%\opencode\state`, `%LOCALAPPDATA%\opencode`, `%APPDATA%\opencode`.
- It authenticates with HTTP Basic (`opencode` + the password from the registration file) using the documented OpenCode v2 API (`/api/info`, `/api/session`, `/api/session/:id/prompt`, `/api/session/:id/message`, `/api/session/:id/permission/:requestId/reply`, `/api/session/:id/interrupt`, `/api/session/:id/diff`, `/api/vcs/*`, `/api/agent`, `/api/model`).
- Only loopback OpenCode URLs are accepted.
- The OpenCode password is read at runtime, kept in memory only, and is **never sent to the browser, written to the ZenAgentic database, logged, or committed**. OpenCode's `service.json` and its authentication are left untouched.
- If no running OpenCode service is found, ZenAgentic shows a clear notice and returns HTTP 503 for live Coding Agent actions; it does not start or restart OpenCode.

### Workflow

1. **Select an existing project directory** — pick a known OpenCode project or type a path (validated to exist and be a directory).
2. **Choose a model and agent** — models are loaded from OpenCode for that directory; free models are labelled `· free` and are selected by default when available. Agents are the primary agents exposed by OpenCode (e.g. `build`, `plan`).
3. **Submit a coding task** — creates a new OpenCode session bound to that workspace.
4. **Watch progress and tool execution** — the UI polls every 1.5 s while the session is running, showing assistant text, every tool call (read/edit/shell/etc.), inputs and outputs.
5. **Review proposed file changes** — edit approval cards include the proposed patch from OpenCode; the session Diff section shows per-file patches; Git status and Git diff buttons show repository changes.
6. **Approve or reject sensitive operations** — pending OpenCode permission requests appear with **Approve once** / **Reject** buttons (never “always”).
7. **View test results and final outcomes** — shell tool output (e.g. `npm test`) is shown in the transcript; the final assistant answer and OpenCode outcome (`succeeded` / `failed` / `interrupted`) are shown.
8. **Resume previous sessions** — sessions are stored in ZenAgentic's SQLite database and in OpenCode; select one and send a follow-up prompt to continue it, even after restarting ZenAgentic.

### Tool permissions (enforced via OpenCode session ruleset)

| Action | Policy |
| --- | --- |
| Read / search project files (`read`, `glob`, `grep`) | Allowed inside the selected workspace |
| `git status`, `git diff`, `git log`, `git show` | Allowed |
| Edit/write project files (`edit`) | **Ask** (approval required, proposed patch shown) |
| Run commands and tests (`shell`) | **Ask** (approval required; destructive/external commands flagged High risk) |
| Sensitive files (`.env`, keys, credentials, `.ssh`, keystores) | **Ask** with High risk warning |
| Web fetch / search | **Ask** |
| Anything outside selected workspace (`external_directory`) | **Denied** |
| Subagents, browser, skills, questions, Code Mode, image generation | **Denied** by default |

Additional safeguards:
- Edits and shell commands always pause for approval; nothing is auto-approved.
- `WORKSPACE_ROOTS` (optional, comma-separated) restricts which directories can be selected.
- ZenAgentic itself binds to `127.0.0.1` by default and never returns OpenCode credentials to the browser.
- Approvals apply once. Destructive commands such as `rm`, `sudo`, `git push`, deployment CLIs and network tools are highlighted as High risk in the approval card.
- Note: OpenCode shell directory inference is best effort (see OpenCode docs); for stronger isolation run OpenCode in a VM/container.

### Coding Agent API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/system` | Detected platform/environment (Termux, Termux proot, Windows, Linux, macOS) |
| `GET` | `/api/coding/status` | OpenCode availability, version, pid, source; never a password |
| `GET` | `/api/coding/workspaces` | Known project directories + default directory |
| `GET` | `/api/coding/options?directory=...` | Available models, primary agents and default model for a workspace |
| `GET` | `/api/coding/sessions` | Saved coding sessions (resume list) |
| `POST` | `/api/coding/sessions` | `{ directory, providerID, modelId, agent?, prompt }` → creates OpenCode session + prompt |
| `GET` | `/api/coding/sessions/:id` | Live session detail: status, messages/tools, permissions, diff, cost/tokens |
| `POST` | `/api/coding/sessions/:id/prompt` | Send a follow-up prompt (resume) |
| `POST` | `/api/coding/sessions/:id/permissions/:requestId` | `{ decision: "once" | "reject", message? }` |
| `POST` | `/api/coding/sessions/:id/interrupt` | Cancel the running agent |
| `GET` | `/api/coding/sessions/:id/diff` | Per-file patches from the session |
| `GET` | `/api/coding/sessions/:id/git/status` | Git status of the workspace |
| `GET` | `/api/coding/sessions/:id/git/diff?mode=working` | Git diff of the workspace |

Each coding session also feeds the Inbox (approval requests, completion/failure/system entries), the error log (failed coding runs), and the usage tracker (tokens and cost reported by OpenCode). Scheduled `status` transitions are idempotent so repeated polls don't duplicate notifications.

Environment detection (shown in Coding Agent/Settings): this workspace was developed on **Android Termux (Ubuntu proot)**, aarch64, Node v26.15.1, with OpenCode v2.7.0 running as a background service.

## Mission Control interface

Responsive dark dashboard (near-black with purple/blue accents, glass-like cards, compact sidebar). Mobile uses a slide-out sidebar; desktop uses a fixed sidebar. Navigation:

1. **Dashboard** — local/cloud provider switch, live provider status, real workspace statistics, recent conversations/tasks/projects/errors, usage by model.
2. **Chat** — chat UI with provider selection, connection diagnostics, Test Connection / Test Prompt, saved conversations.
3. **Coding Agent** — real OpenCode-backed coding sessions (above).
4. **Projects** — create/rename/delete projects, create tasks, assign tasks to projects/agents, move tasks through the lifecycle, view task history.
5. **Agents** — configure the four roles (Planner, Builder, Researcher, Reviewer): create, view, edit, delete; shows provider/model each agent would use. **Agent execution is not implemented yet.**
6. **Memory** — saved notes and project-specific knowledge, searchable by text/tag, with tags, source metadata, project link, edit and delete.
7. **Inbox** — real application notifications (task approval/completion/failure, model/coding errors, system notices such as backup or coding-agent stop); mark read / mark all read / delete.
8. **Settings** — read-only provider summary (never secrets), storage/export/backup, usage and estimated cost, recent errors, app info.

## Universal orchestration foundation

ZenAgentic keeps separate, persistent registries so providers, models, runtimes, agents, tools/plugins and verification policies are configured independently (see `GET /api/registry` and Settings):

- **Providers / inference endpoints** (`provider_configs`): id, label, kind, category (`local`/`cloud`), base URL, default model, enabled flag, runtime link. API keys are never stored — only the env var name.
- **Models** (`models`): each model has its own `enabled` flag, capabilities/settings JSON, tags (`open-weight`, `abliterated`, `frontier`, `local`, `cloud`, …), optional USD input/output price per 1M tokens, and optional runtime. Disabling a model blocks new Chat/Test Prompt calls that use it; built-in models are seeded from provider config without overwriting your toggles.
- **Runtimes / deployment locations** (`runtimes`): local, LAN, cloud API, self-hosted GPU, OpenCode. Seeded with local, OpenCode and cloud; custom runtimes can be created via API/UI.
- **Agents & orchestration** (`agents`, `routing_rules`, `orchestration_settings`): per-agent provider/model selection (existing Agents page), task-specific routing rules (`planning`, `coding`, `research`, `review`, plus custom; `GET /api/routing/resolve?taskType=...`), and execution limits:
  - `maxParallelSessions` (default 1, enforced for coding agent sessions — HTTP 429 when reached)
  - `defaultTimeoutMs` (default 120000, enforced for coding agent sessions — interrupted when exceeded)
  - `spendingLimitUsd` (nullable; enforced before Chat, Test Prompt and coding prompts — HTTP 402 when reached)
- **Tools / plugins / MCP** (`tools`): each entry has its own `enabled` state, `permissions` JSON and `config` JSON. Built-in tool toggles affect new OpenCode coding sessions (disabled built-in → appended deny rule). Plugin/MCP execution is not wired to a runtime yet.
- **Verification policies** (`verification_policies`): optional, independently switchable policies with trigger, reviewer model, evidence requirement and `allowRemoteReview` consent. Selecting a remote reviewer model requires explicit `allowRemoteReview: true`. Automatic verification execution is not implemented yet.

**Memory privacy scoping:** memory entries have `visibility` = `private` | `project` | `global`. `GET /api/memories/context?projectId=...&target=local|remote` returns only entries that may be shared with a model: remote targets never receive `private` entries, and `project` entries are only included for their own project. Defaults: `project` if a project is selected, otherwise `private`.

**State is never conflated:** provider configured ≠ model enabled ≠ network connected ≠ authenticated ≠ inference-ready ≠ currently running. See `ARCHITECTURE.md` for the full invariant table.

## Dashboard and model source switch

- **Local / Cloud switch** changes the selected provider category and lists providers in that category with their live status:
  - **Local** — `local-qwen` (your machine/LAN, no API key).
  - **Cloud** — `deepseek`, `openai`, `claude` (require API keys in `.env`).
- Selecting a provider never implies it is available.
- **Test Connection** checks reachability, credentials and whether the configured model is listed (no tokens spent).
- **Test Prompt** sends a tiny real prompt (`"Reply with the single word: OK"`, max 8 tokens) and verifies an actual reply.
- States: **Connected**, **Authenticated**, **Inference ready**, **Disconnected**, **Error**, **Not configured**, with a checklist for Network / Credentials / Model available / Inference verified.

## Persistent storage

Built on Node's built-in `node:sqlite` (`DatabaseSync`) — no native build step, no npm dependency, single file, cross-platform (Termux, Windows 11, Linux, macOS).

- Default database: `data/zenagentic.db` (gitignored). Change the folder with `DATA_DIR` in `.env`.
- Stored:
  - Conversation sessions and messages (with provider/model per assistant message)
  - Project metadata (name, description, timestamps)
  - Agent definitions and permissions (4 default roles seeded on first run)
  - Tasks, status, project/agent assignment and task history events
  - Memory notes (title, content, tags, source, optional project)
  - Inbox notifications (task completed/failed, approval, error, system)
  - Provider configurations **excluding secrets**
  - Usage events (provider, model, source, prompt/completion/total tokens, optional estimated USD cost)
  - Error records (provider, HTTP status, sanitized message)
  - Coding agent session records (OpenCode session id, workspace, agent, provider/model, status, recorded token/cost totals, timeout, run start)
  - Orchestration registries: runtimes, models, tools/plugins/MCP, verification policies, routing rules, orchestration settings
  - Memory visibility (`private` / `project` / `global`)
- Backup/export in Settings:
  - **Export JSON** → `GET /api/export` (human-readable snapshot, no secrets, includes coding session records)
  - **Download SQLite backup** → `GET /api/backup` (consistent `VACUUM INTO` snapshot)
- Restore/import is not implemented yet.

## Projects, tasks and agents

Task lifecycle (enforced):

```
PENDING → ACTIVE → REVIEW → COMPLETED
                     ↘ COMPLETED
   ↘ FAILED (any non-completed state can be retried)
```

Allowed transitions: `PENDING→ACTIVE|FAILED`, `ACTIVE→REVIEW|PENDING|FAILED`, `REVIEW→COMPLETED|ACTIVE|FAILED`, `COMPLETED→ACTIVE`, `FAILED→ACTIVE|PENDING`. Every status change is recorded in the task's history. Automatic delegation is not implemented.

Agents are stored definitions and permissions for future orchestration:
- Planner, Builder, Researcher, Reviewer
- Each stores a provider and optional model override; the UI shows the effective model.
- **No agent execution exists in this Agents page** (the separate Coding Agent view runs real OpenCode sessions instead).

## Configuration

Copy `.env.example` to `.env` and edit. Environment variables override `.env`. API keys are never sent to the browser.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address |
| `PORT` | `3000` | Listen port |
| `DEFAULT_PROVIDER` | `local-qwen` | Provider selected by default |
| `DATA_DIR` | `./data` | Folder for the SQLite database |
| `LOCAL_BASE_URL` | `http://127.0.0.1:8080/v1` | OpenAI-compatible local server |
| `LOCAL_MODEL` | `qwen2.5-7b-instruct` | Local model name |
| `LOCAL_API_KEY` | `not-needed` | Local API key (most local servers ignore it) |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek base URL |
| `DEEPSEEK_MODEL` | `deepseek-chat` | DeepSeek model |
| `DEEPSEEK_API_KEY` | *(empty)* | Required to enable DeepSeek |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI base URL |
| `OPENAI_MODEL` | `gpt-4o-mini` | OpenAI model |
| `OPENAI_API_KEY` | *(empty)* | Required to enable OpenAI |
| `CLAUDE_BASE_URL` | `https://api.anthropic.com` | Anthropic base URL |
| `CLAUDE_MODEL` | `claude-3-5-haiku-latest` | Claude model |
| `CLAUDE_API_KEY` | *(empty)* | Required to enable Claude |
| `MODEL_PRICING` | *(empty)* | Optional JSON USD per 1M tokens for estimated spend, e.g. `{"deepseek-chat":{"inputPer1M":0.27,"outputPer1M":1.10}}` (example only) |
| `WORKSPACE_ROOTS` | *(empty)* | Optional comma/semicolon separated allowlist of directories the Coding Agent may use |
| `OPENCODE_SERVICE_FILE` | *(auto)* | Optional override path to OpenCode's `service.json` |
| `OPENCODE_SERVER_URL` | *(auto)* | Optional loopback URL of an OpenCode server |
| `OPENCODE_PASSWORD` / `OPENCODE_SERVER_PASSWORD` | *(auto)* | Optional OpenCode Basic-auth password (prefer discovery; never commit) |

## Connecting a real model (Chat)

No external model API key is configured in this workspace. Chat's provider layer supports:
- **DeepSeek** (cheapest cloud option): add `DEEPSEEK_API_KEY=sk-...` to `.env`, restart, select DeepSeek, Test Connection → Test Prompt.
- **Local Qwen** (free): start an OpenAI-compatible server on `http://127.0.0.1:8080/v1` (llama.cpp, Ollama, LM Studio) and use provider `local-qwen`.

The **Coding Agent** uses the models already authenticated in your running OpenCode installation (in this environment: OpenCode v2.7.0 with free models available, e.g. `opencode/deepseek-v4.1-flash-free`).

## Development

```sh
npm run build      # compile TypeScript to dist/
npm run typecheck  # type-check only
npm test           # build + run node:test suite (33 tests)
npm run dev        # build + start
```

Test files:
- `test/config.test.ts`, `test/providers.test.ts`, `test/server.test.ts`, `test/store.test.ts`, `test/workspace.test.ts` — core config, provider adapters, inference checks, workspace CRUD, persistence, export/backup
- `test/coding.test.ts` — permission assessment, coding ruleset, environment detection, OpenCode service discovery (loopback only), coding-session persistence, full Coding Agent API workflow against a fake OpenCode v2 server (models/agents, create session with permissions, approval once, rejection, invalid decision, resume, cancellation, usage/inbox integration, Git proxy, secret non-exposure), and unavailable-OpenCode behavior
- `test/orchestration.test.ts` — registry seeding/CRUD/persistence, model & provider enable/disable enforcement, tool/plugin registry, verification-policy remote-consent guard, routing resolution, memory visibility scoping, spending limit (402), coding concurrency limit (429), coding timeout enforcement, tool toggle overlay on OpenCode session permissions, export without secrets.

## API

Existing Mission Control endpoints: `/api/health`, `/api/providers*`, `/api/dashboard`, `/api/projects*`, `/api/tasks*`, `/api/agents*`, `/api/memories*`, `/api/inbox*`, `/api/usage`, `/api/errors`, `/api/export`, `/api/backup`, `/api/conversations*`, `/api/chat`. Coding Agent endpoints are listed above.

Universal orchestration registry endpoints:
- `GET /api/registry` — full registry snapshot (providers, models, runtimes, tools, verification policies, routing rules, orchestration settings)
- `PATCH /api/registry/providers/:id` — `{ enabled }`
- `GET/POST /api/registry/models`, `GET/PATCH/DELETE /api/registry/models/:id`
- `GET/POST /api/registry/runtimes`, `PATCH/DELETE /api/registry/runtimes/:id`
- `GET/POST /api/registry/tools`, `PATCH/DELETE /api/registry/tools/:id`
- `GET/POST /api/registry/verification-policies`, `PATCH/DELETE /api/registry/verification-policies/:id`
- `GET/POST /api/registry/routing-rules`, `PATCH/DELETE /api/registry/routing-rules/:id`
- `GET/PATCH /api/registry/orchestration` — `{ maxParallelSessions, defaultTimeoutMs, spendingLimitUsd }`
- `GET /api/routing/resolve?taskType=...` — resolves routing rule → agent/model/provider and reports usability
- `GET /api/memories/context?projectId=...&target=local|remote` — privacy-filtered memory selection

Static files are served from `public/`.

## Project structure

```
ZenAgentic/
├── public/            # Mission Control UI (plain HTML/CSS/ES module, no build step)
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── src/
│   ├── types.ts      # Shared types, ProviderError, ProviderStatus
│   ├── config.ts     # .env loader + provider definitions
│   ├── pricing.ts    # Optional MODEL_PRICING parser + cost estimator
│   ├── providers.ts  # Backend registry + OpenAI-compatible/Anthropic clients
│   ├── opencode.ts   # OpenCode v2 API client, discovery, permissions, env detection
│   ├── store.ts      # SQLite workspace, coding-session and registry persistence
│   └── server.ts     # HTTP server, static files, JSON API
├── test/
│   ├── config.test.ts
│   ├── providers.test.ts
│   ├── server.test.ts
│   ├── store.test.ts
│   ├── workspace.test.ts
│   ├── coding.test.ts
│   └── orchestration.test.ts
├── .env.example
├── tsconfig.json
├── package.json
├── README.md
├── ARCHITECTURE.md
└── CONTINUATION.md
```

## Known limitations / not yet implemented

- Multi-agent delegation and agent execution in the Agents page are not implemented; Coding Agent runs one OpenCode session at a time.
- Automatic verification execution (sending evidence/test results to a separate reviewer model) is not implemented yet; only policies, consent rules and model selection storage exist.
- Routing rules resolve configuration (`/api/routing/resolve`) but do not yet dispatch tasks automatically.
- Plugin/MCP registry entries are stored configuration only (no plugin runtime execution yet).
- No streaming of coding-agent events; the UI polls every 1.5 s while a session runs.
- Browser settings UI supports model/tool/policy toggles, orchestration limits and add forms for models, tools and policies; full browser CRUD for runtimes/routing rules is available through the API but not yet in the UI.
- No browser UI for editing provider settings (edit `.env` and restart).
- Coding Agent requires an already-running OpenCode service with compatible v2 API (tested with v2.7.0); it does not start OpenCode for you.
- OpenCode shell directory inference is best effort; approvals still gate every shell command.
- No delete/archive for saved coding sessions (sessions remain in OpenCode and ZenAgentic's list).
- Restore/import UI for backups is not implemented.
- No authentication on the ZenAgentic server; bind to `127.0.0.1` outside trusted networks.
- No headless browser is installed, so responsive layout is verified by CSS/DOM checks rather than visual browser automation.

See [CONTINUATION.md](CONTINUATION.md) for the current state and exact next steps.
