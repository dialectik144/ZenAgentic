# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Current state — Phase 3: Mission Control UI + Persistent Workspace (complete)

ZenAgentic is now a multi-view Mission Control dashboard with a zero-runtime-dependency Node server and durable SQLite workspace storage.

### What works (verified)
- **Branding**: ZenAgentic everywhere (title, sidebar brand, welcome screen, health endpoint, console log, package name, docs). No Prompt Studio. No AgentFoundry branding in visible UI.
- **Mission Control UI** (`public/index.html`, `public/styles.css`, `public/app.js`): dark near-black theme with purple/blue gradients, glass surfaces, compact sidebar, mobile slide-out menu, responsive breakpoints (820px / 480px). Navigation:
  1. Dashboard
  2. Chat
  3. Projects
  4. Agents
  5. Memory
  6. Inbox
  7. Settings
- **Dashboard** (`GET /api/dashboard` + `POST /api/providers/status`): real counts and cards for:
  - providers with live status (Connected / Authenticated / Inference ready / Disconnected / Error / Not configured)
  - configured model names and server addresses
  - recent conversations, recent tasks, active projects, recent errors
  - request count, error count, tokens (prompt/completion/total), estimated API spend only when pricing is configured (otherwise "Pricing not configured")
  - Local/Cloud segmented switch changes the selected provider category and lists that category's providers with live status; selecting a provider never implies availability
  - helpful empty states; no invented stats
  - Usage by model table
- **Chat** view: existing chat functionality preserved (provider select, Test Connection, Test Prompt, checklist, conversation select/new/delete, messages, Enter-to-send). On failure the failed turn is not saved; after success status becomes inference-ready.
- **Projects & Tasks** view (`/api/projects`, `/api/tasks`):
  - create/rename/delete projects with descriptions
  - create tasks with project + agent assignment
  - enforced lifecycle: PENDING → ACTIVE → REVIEW → COMPLETED or FAILED (with allowed reopen/retry transitions); invalid transitions return 400
  - task history events (`created`, `status_changed`, `status_review`, `status_completed`, `status_failed`, `updated`) viewable per task
  - filters by project/status
  - deleting a project cascades its tasks; deleting an agent unassigns tasks
- **Agents** view (`/api/agents`): four seeded roles (Planner, Builder, Researcher, Reviewer) plus create/view/edit/delete. Stores name, role, description, providerId, optional model override, permissions (string array). Enriched with `providerLabel` and `effectiveModel`. Clear UI notice: **agent execution is not yet implemented**; no browser terminal or delegation.
- **Memory** view (`/api/memories`): create/edit/delete notes, tags, source metadata, optional project; server-side search by text (`q`), tag, and project.
- **Inbox** view (`/api/inbox`): entries only from real events:
  - task moved to REVIEW → `approval`
  - task COMPLETED → `task_completed`
  - task FAILED → `task_failed`
  - provider error on chat/inference → `error`
  - backup downloaded → `system`
  - mark read, mark all read, delete; unread badge in sidebar
- **Settings** view: read-only provider summary (never API keys), storage/backup info, usage & estimated cost, recent errors, Export JSON button, Download SQLite backup button.
- **Persistent storage** (`src/store.ts`, `ConversationStore`, `node:sqlite`):
  - Database: `data/zenagentic.db` by default (`DATA_DIR` env var), WAL mode, foreign keys, busy timeout.
  - Tables: `conversations`, `messages`, `projects`, `agents`, `tasks`, `task_events`, `memories`, `inbox`, `provider_configs`, `usage_events`, `error_records`, `meta`.
  - Provider configs are synced non-secret fields only (`apiKey` never stored; `publicProviders()` exposes `hasApiKey` boolean only).
  - Export: `GET /api/export` → JSON snapshot (no secrets). Backup: `GET /api/backup` → consistent `VACUUM INTO` SQLite snapshot (temp file cleaned up).
  - `appendTurn()` persists only successful chat turns atomically; failed turns are not saved.
- **Usage/cost data structures** (`src/pricing.ts`): `MODEL_PRICING` optional JSON `{"model":{"inputPer1M":n,"outputPer1M":n}}` (USD per 1M tokens). Provider token usage is read from OpenAI-compatible `usage.prompt_tokens/completion_tokens/total_tokens` and Anthropic `usage.input_tokens/output_tokens`. Cost is `null` unless pricing exists. No paid calls were made.
- **Error records**: provider chat/inference failures are stored with provider id, HTTP status and sanitized message (`Bearer ...` and `sk-...` redacted), and also create an inbox error entry.

### Testing (24/24 passing)
- `npm run typecheck` → clean
- `npm test` → 24/24 pass
  - Existing 21 tests preserved (config, providers, inference checks, server e2e, conversations, store)
  - New `test/workspace.test.ts`:
    - store: seeded agent roles, projects/tasks/agents/memory/inbox CRUD, invalid transitions, persistence across reopen on disk, provider config secret exclusion
    - store: usage summary with/without pricing, errors, export, SQLite backup header
    - API integration with fake upstream: dashboard initial state, project CRUD, agent CRUD/validation/enrichment, task lifecycle + history + inbox events, inbox read/read-all, memory search/CRUD, chat usage + cost estimate, failing chat records error + inbox, export JSON has no secrets, SQLite backup download + system inbox entry, deletes/cascades, dashboard aggregates
    - static UI test asserts ZenAgentic branding, all 7 nav views, no Prompt Studio, Test Connection/Test Prompt in app.js, responsive CSS breakpoints

### Live verification in this environment (Termux, Node v26.15.1)
- Main server running on `http://127.0.0.1:3000` with new build.
- `GET /api/health` → `{"ok":true,"name":"ZenAgentic","version":"0.1.0"}`
- `/`, `/styles.css`, `/app.js` → HTTP 200 with correct content types.
- `/api/dashboard` → counts `{conversations:0, projects:0, tasks:0, agents:4, memories:0, inbox:0, unreadInbox:0}`, providers `local-qwen:local, deepseek:cloud, openai:cloud, claude:cloud`.
- `/api/agents` → 4 seeded roles with effective model `qwen2.5-7b-instruct`.
- `POST /api/providers/status` → `local-qwen=disconnected, deepseek=unconfigured, openai=unconfigured, claude=unconfigured`.
- Persistence across real process restart verified on a temporary port/data dir: created project, renamed it, created task → ACTIVE, memory, agent; killed and restarted server; all data, task history, project link and dashboard counts survived.
- `node --check public/app.js` → OK; static check confirmed all 63 `getElementById` ids exist in `index.html` or generated HTML.
- No `.env` exists; no API keys in env or repo; `data/` and `.env` are gitignored.

### Real model status
- Still **no real model connected**. No DeepSeek/OpenAI/Anthropic credentials were found in the environment or home directories; OpenCode's own runtime credentials are not reused.
- `https://api.deepseek.com/models` returns HTTP 401 without a key (network reachable; credential missing).
- Code paths for `inference-ready` are tested with a local fake OpenAI-compatible upstream and via `/api/providers/:id/infer`, but no live cloud/local model reply has been obtained yet.
- To connect DeepSeek: add `DEEPSEEK_API_KEY=...` to `~/projects/ZenAgentic/.env`, restart `npm start`, select DeepSeek, click Test Connection then Test Prompt.
- To connect local Qwen: run an OpenAI-compatible server on `http://127.0.0.1:8080/v1` and use provider `local-qwen`.

### Not implemented / explicit limitations
- Real model connection & live inference (blocked on credentials/local server).
- Agent execution, tool calling, terminal command execution from browser, automatic delegation, multi-agent orchestration.
- Streaming responses (SSE).
- Browser UI for editing provider settings (currently `.env` + restart).
- Visual memory graph (intentionally skipped; only real stored relationships are shown).
- Restore/import UI for exports/backups (backup files can be copied over `data/zenagentic.db` while stopped).
- Authentication on server.
- Visual browser testing of responsive layout (no headless browser installed; CSS breakpoints and DOM ids verified statically and via tests).

## Environment / repo facts
- Working dir: `/data/data/com.termux/files/home/projects/ZenAgentic`
- Git branch: `master`
- Commits:
  1. `9db8e8b` Initial AgentFoundry v0.1 foundation
  2. `d17701c` Rebrand to ZenAgentic and add provider connection status
  3. `306eb6e` Add model availability/inference checks and persistent conversation history
  4. Phase 3 commit: Mission Control UI + persistent workspace (this milestone)
- Git user: Matthew Wellings (email placeholder `YOUR_GITHUB_EMAIL`)
- Platform: Termux on Android (aarch64), Node v26.15.1, npm 11.21.3
- No remote push performed (per instructions).

## Suggested next steps
1. Connect a real model (DeepSeek key in `.env` or local llama.cpp/Ollama server) and verify `inference-ready`.
2. Optional: browser settings editor for provider base URL / model / key (store server-side, never return secrets).
3. Streaming chat responses (SSE) and cancel button.
4. Agent execution layer: tools, tool-call loop per provider, approval gates, audit log.
5. Multi-agent orchestration and cost-aware routing using `usage_events`.
6. Memory graph if real relations (e.g. memory ↔ project ↔ tags) are added.
7. Import/restore from exported JSON or SQLite backup.
8. Windows 11 smoke test in PowerShell.

## How to resume
```sh
cd ~/projects/ZenAgentic
npm run typecheck
npm test
npm start     # http://127.0.0.1:3000, data in ./data/zenagentic.db
```
Key backend files: `src/store.ts`, `src/providers.ts`, `src/server.ts`, `src/pricing.ts`. UI: `public/index.html`, `public/styles.css`, `public/app.js`.
