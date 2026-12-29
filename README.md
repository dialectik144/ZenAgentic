# ZenAgentic

ZenAgentic is a lightweight, local-first **universal AI operating environment and Mission Control** for managing models, agents, tools, projects, persistent memory and AI-assisted workflows.

It aims to support open-weight, abliterated, frontier, local, cloud and self-hosted GPU models as overlapping attributes, with independently configurable providers, models, runtimes, agents, tools/plugins and verification policies. **OpenCode is an important coding execution backend, not the entire product or a permanent dependency for every AI workflow.**

**Product direction (complete Mission Control vision):** Dashboard and system status, Projects, Chat, Agents, Model management, Usage gauges, Local/Cloud controls, Task activity, Memory and relationships, Tools/plugins, Inbox, Calendar integrations (as real integrations mature), and optional independent Verification. Every surface must show genuine capabilities and real application state; planned surfaces are labelled planned and never populated with fabricated data. The **authoritative capability matrix** (implemented, tested, simulated, unverified, planned, blocked) is in [ARCHITECTURE.md](ARCHITECTURE.md) §1b; milestones are in [ROADMAP.md](ROADMAP.md).

## Documentation map

- [CONTINUATION.md](CONTINUATION.md) — verified current state, tests, limitations and exact next task.
- [ARCHITECTURE.md](ARCHITECTURE.md) — system boundaries, registries, data model, invariants and accepted decisions.
- [ROADMAP.md](ROADMAP.md) — ordered milestones, dependencies and acceptance criteria.
- [AGENTS.md](AGENTS.md) — permanent instructions for coding agents working in this repository.
- [docs/SETUP.md](docs/SETUP.md) — Android/Termux, Windows 11, configuration, backup, restore and migration.
- [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) — providers, OpenCode integration, tools/plugins/MCP and future deployments.

## Current capabilities

### Mission Control interface
A dark, responsive, glass-surface dashboard with a compact sidebar and mobile slide-out navigation:

1. **Dashboard** — local/cloud model source switch, live provider status, real workspace statistics, recent conversations/tasks/projects/errors, usage by model.
2. **Chat** — modular provider chat with live connection diagnostics (`Connected` / `Authenticated` / `Inference ready` / `Disconnected` / `Error` / `Not configured`), Test Connection, Test Prompt and saved conversations.
3. **Coding Agent** — real OpenCode-backed coding sessions (see below).
4. **Projects** — projects with descriptions, tasks, assignment, enforced task lifecycle and history.
5. **Agents** — Planner, Builder, Researcher and Reviewer definitions with provider/model selection and permissions (definitions only; no autonomous execution yet).
6. **Memory** — searchable notes with tags, source metadata, project link and visibility (`private` / `project` / `global`).
7. **Inbox** — real application events: approvals, task completion/failure, model errors, system notices; mark read/read all/delete.
8. **Settings** — provider summary (never secrets), storage/export/backup/restore, usage/cost, errors, and the universal orchestration foundation (registries, model/tool/policy toggles, execution limits).

There is intentionally no Prompt Studio or prompting-template subsystem.

### Modular model providers and unified model management
- **Local Qwen** — any OpenAI-compatible server (llama.cpp, LM Studio, vLLM, etc.).
- **Ollama (local)** — built-in OpenAI-compatible provider at `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434/v1`).
- **DeepSeek** — OpenAI-compatible cloud API; can point to a cloud-hosted abliterated DeepSeek endpoint via `DEEPSEEK_BASE_URL`.
- **OpenAI** (optional) and **Claude / Anthropic** (optional, Messages API).
- **Custom providers** — add any OpenAI-compatible or Anthropic endpoint (self-hosted GPU, rented GPU, LAN server) in Settings; API keys are referenced by environment variable name and never stored.
- **Model registry** — per-model enabled flag, provider, model id, display label, runtime/deployment, declared vs. verified capabilities, context/output limits, tool-calling and structured-output support, input/output USD pricing + currency + source, overlapping tags (`open-weight`, `abliterated`, `frontier`, `local`, `cloud`), and observed latency, throughput, requests, failures and cost. Unknown values stay explicitly unknown.
- **Intelligent deterministic routing** (`src/routing.ts`, `POST /api/routing/select`, Settings preview): manual selection, per-agent model assignment, task-specific policies, capability/context eligibility, low-cost-first, latency-sensitive, local-only/privacy-restricted, explicit escalation recommendations, and configurable fallbacks. Gates run before cost/latency optimisation; every model gets an explicit selected/excluded/recommended reason. No extra AI call is used to pick a model.
- **Budgets and usage** — recorded request/task identifiers, tokens, estimated vs. reported cost, latency, throughput, retries and failures; aggregate and per-task spending limits with in-flight reservations, reconciliation against actual usage and safe handling of unknown pricing.
- Runtime dependencies: **none** — Node.js built-ins only (`node:http`, `fetch`, `node:sqlite`, `node:test`). Dev deps: `typescript`, `@types/node`.

### Coding Agent through OpenCode
- Discovers the already-running authenticated OpenCode v2 service (env or `service.json`/`service-*.json` across Termux/Linux/macOS/Windows); never starts, restarts or reconfigures it. Per-location model/agent snapshots are retried briefly for brand-new project directories.
- Credentials stay in OpenCode; the password is read at runtime and never written to ZenAgentic's DB, logs, exports or browser.
- Select a workspace directory, choose an available model and agent, submit a coding task, watch progress and tool execution, review proposed patches and diffs, approve once or reject sensitive operations, inspect test output and outcomes, cancel, and resume saved sessions.
- Workspace-bound session permissions: read/search/git inspection allowed; edits, shell/test commands, sensitive reads and web access require one-time approval; external directories, subagents, browser, skills, Code Mode and image generation are denied by default.
- Verified live with OpenCode v2.7.0 and a free model: read file → find bug → approve edit → approve `npm test` → tests pass → session persisted across restart.

### Universal orchestration foundation
- Separate registries for **providers/endpoints**, **models**, **runtimes/deployment locations**, **agents/routing/orchestration settings**, **tools/plugins/MCP**, and **verification policies**.
- Per-model and per-provider `enabled` flags enforced on Chat/Test Prompt.
- Model registry supports capabilities, settings, tags (`open-weight`, `abliterated`, `frontier`, `local`, `cloud`, …), optional USD pricing and runtime links.
- Enforced execution controls: `maxParallelSessions` (HTTP 429), per-session timeout, cancellation, `spendingLimitUsd` (HTTP 402) when pricing/cost data is available, and optional `WORKSPACE_ROOTS` allowlist.
- **Unified integration registry** (`/api/integrations`): MCP servers/tools, OpenCode, local executables/services, remote APIs, plugins and custom adapters, each with identity, transport/endpoint/command, auth env reference (never a value), capabilities, permissions, config, installed/configured/enabled flags and persisted last state. Enabled integrations can be tested without inference charges; disabled integrations cannot execute (disabling OpenCode blocks new coding/orchestration runs).
- **Controlled multi-agent task trees**: explicit delegation (`/api/tasks/:id/delegate`), parent/child tasks, handoffs/results, dependencies, depth limit, per-task workspace, and execution via OpenCode (`/api/tasks/:id/execute`). Children inherit or narrow project/workspace, budgets/context, tool permissions, memory access and privacy. Parent/dependency failure and cancellation propagate; active tasks reconcile on restart. One tree runs deterministically (sequential tasks); separate trees respect `maxParallelSessions`. No recursive agent spawning or unrestricted autonomy.
- **Agent profiles**: name, role, purpose, description, instructions, provider/model/registered model, runtime, tool permissions (`name=allow|ask|deny`), project ids, memory access (`none`/`project`/`all`), context budget, spending limit, verification policy and concurrency.
- Verification policies are optional and off by default; selecting a remote reviewer model requires explicit `allowRemoteReview: true`. Automatic verification execution is planned, not implemented.
- Memory scoping: `GET /api/memories/context` returns only memories safe for the target (`private` never goes to remote targets; `project` only within its project).
- Safe JSON **export and restore** in Settings/API (transactional, merge or confirmed replace, never replaces the active database file).

### Persistent storage
SQLite via Node's built-in `node:sqlite` (`data/zenagentic.db`, configurable with `DATA_DIR`), storing conversations/messages, projects, tasks + history, agents, memory notes, inbox, coding sessions, usage events, error records, non-secret provider configuration and orchestration registries. `.env` and `data/` are gitignored.

## Requirements

- **Node.js >= 22.13.0** (tested on v26.15.1, Android Termux aarch64). Required for unflagged `node:sqlite`.
- npm
- Coding Agent only: an existing authenticated OpenCode v2 service (tested with v2.7.0).
- No Docker, no paid services required, no database server, no model downloads.

## Quick start

### Android / Termux
```sh
cd ~/projects/ZenAgentic
npm install --no-audit --no-fund
cp .env.example .env        # optional
npm run build
npm start                    # http://127.0.0.1:3000
```
Keep it alive in the background with `termux-wake-lock` / `termux-wake-unlock`.

### Windows 11 (PowerShell)
```powershell
cd C:\path\to\ZenAgentic
npm ci
Copy-Item .env.example .env   # optional
npm run typecheck
npm test
npm start                     # http://127.0.0.1:3000
```

Full instructions, configuration variables, backup/restore and migration procedure are in [docs/SETUP.md](docs/SETUP.md).

## Development

```sh
npm run typecheck   # tsc --noEmit
npm test              # build + node --test dist/test (50 tests)
npm run build       # compile TypeScript to dist/
npm run start       # node dist/src/server.js
```

CI: `.github/workflows/ci.yml` runs typecheck, tests and build on Ubuntu and Windows with Node 22 and 26 once the repository is pushed (push requires approval).

Project structure:
```
ZenAgentic/
├── AGENTS.md, README.md, ARCHITECTURE.md, ROADMAP.md, CONTINUATION.md
├── docs/SETUP.md, docs/INTEGRATIONS.md
├── public/             # Mission Control UI (index.html, styles.css, app.js)
├── src/
│   ├── types.ts       # Shared types, ProviderError, ProviderStatus
│   ├── config.ts      # .env loader + provider definitions
│   ├── pricing.ts     # MODEL_PRICING parser + cost estimator
│   ├── providers.ts   # Backend registry (OpenAI-compatible, Anthropic)
│   ├── opencode.ts    # OpenCode v2 client, discovery, permissions, env detection
│   ├── store.ts       # SQLite persistence, registries, export/restore
│   └── server.ts      # HTTP server, static files, JSON API
├── test/              # node:test suites
├── .github/workflows/ci.yml
└── .env.example, package.json, tsconfig.json
```

## Known limitations / not yet implemented

- No cloud API keys or local model server are configured in this workspace; live Chat inference is pending user credentials (Coding Agent live-tested through OpenCode with a free model).
- Controlled multi-agent execution is implemented for explicit parent-child task trees via OpenCode; there is no autonomous/recursive spawning, and tasks inside one tree run sequentially (separate trees respect `maxParallelSessions`).
- Automatic verification execution is not implemented (policy storage/consent only).
- Task routing can be previewed and used for Chat via `routeTaskType`; routing-rule-driven automatic dispatch of project tasks is not implemented yet.
- Plugin/MCP registry entries support configuration, discovery and safety checks only; no MCP/plugin tool execution loop yet.
- Local executables/services integrations are discovery-only; only OpenCode is executed as an agent runtime.
- Full interrupted-task recovery UI is not implemented; active tasks are reconciled on read against OpenCode.
- Coding Agent requires a running OpenCode v2 service; no streaming (UI polls every 1.5 s).
- Browser UI supports adding custom providers/models/runtimes/tools/policies and enabling/disabling models, tools, policies and providers; editing/deleting some registry entries is still API-only.
- No backup restore UI for the raw SQLite file (JSON restore is in the UI; SQLite restore is documented and offline).
- ZenAgentic defaults to loopback-only access (`127.0.0.1`); optional single-user bearer-token auth is available via `ZENAGENTIC_AUTH_TOKEN`. There are no multi-user accounts/roles. Non-loopback binding requires `ALLOW_NON_LOOPBACK=true`.
- Calendar integrations, real memory-relationship visualization, context budgets and full runtime task reconciliation/recovery UI are planned, not implemented.
- Visual browser testing is not automated (no headless browser installed).

See [CONTINUATION.md](CONTINUATION.md) and [ROADMAP.md](ROADMAP.md) for details and next steps.
