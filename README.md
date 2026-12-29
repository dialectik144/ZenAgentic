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
- [docs/LOCAL_INFERENCE.md](docs/LOCAL_INFERENCE.md) — Windows readiness, hardware-aware local inference planning and the benchmark framework.

## Current capabilities

### Mission Control interface
A dark, responsive, glass-surface dashboard with a compact sidebar and mobile slide-out navigation:

1. **Dashboard** — Mission Control operational overview: local/cloud model source switch, live provider status, real workspace statistics, active/recent tasks, agent execution status, pending approvals/failures, model readiness, integration health, manual task review outcomes (automatic verification execution still unavailable), recent events/alerts, usage/cost/latency/throughput by model, and an interactive relationship map.
2. **Chat** — modular provider chat with live connection diagnostics (`Connected` / `Authenticated` / `Inference ready` / `Disconnected` / `Error` / `Not configured`), Test Connection, Test Prompt and saved conversations.
3. **Coding Agent** — real OpenCode-backed coding sessions with permissions, diffs, test output, cancel, resume, and manual task review (deterministic checks + optional explicit model review).
4. **Projects** — projects, tasks, explicit parent-child delegation, handoffs, dependencies, depth inheritance, run/cancel/retry, live history and results.
5. **Agents** — persistent agent profiles: purpose, instructions, provider/model/registered model, runtime, tool permissions, project/memory scope, context/spending budgets, verification policy and concurrency.
6. **Models** — provider registry (built-in + custom endpoints), model profiles (capabilities, limits, pricing, observations), runtimes, enable/disable, free connection checks and manual test selection.
7. **Memory** — searchable notes with tags, source metadata, project filter, visibility (`private` / `project` / `global`), edit/delete and context filtering; Chat has an explicit Memory context picker (nothing included unless checked, project/private scoped) and coding tasks record selected memory titles/visibility.
8. **Integrations** — unified MCP/OpenCode/local-executable/service/remote-api/plugin/custom registry with independent lifecycle state, test checks and the interactive relationship map.
9. **Inbox** — real application events: approvals, task completion/failure, model errors, system notices; mark read/read all/delete.
10. **Calendar** — real persisted task activity timeline grouped by date (external calendar integrations are not configured yet and are labelled as planned).
11. **Settings** — orchestration and budget limits, routing rules/preview, full registry controls, storage/export/backup/restore, usage/cost, errors and provider/integration controls.

There is intentionally no Prompt Studio or prompting-template subsystem.

### Operational transparency
Every surface distinguishes configured vs connected providers, idle/busy/unavailable agents, estimated vs reported vs unknown spending, real OpenCode execution vs fixture tests, manual vs automatic verification (manual Coding Agent review is implemented; automatic verification execution is not), successful vs interrupted/failed tasks, and authorised vs blocked actions. Unknown values are shown as unknown rather than zero. Empty states are preferred over simulated data.

### Interactive relationship map
A lightweight SVG view (no external graph library) renders real stored relationships between agents, models, providers, runtimes, tools, projects, tasks, memories and integrations. It supports focusing by type, selecting a node to inspect its links, and jumping to the relevant configuration view. Links are derived from `GET /api/relationships` (persisted configuration and execution data only).

### Modular model providers and unified model management
- **Local Qwen** — any OpenAI-compatible server (llama.cpp, LM Studio, vLLM, etc.).
- **Ollama (local)** — built-in OpenAI-compatible provider at `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434/v1`).
- **DeepSeek** — OpenAI-compatible cloud API; can point to a cloud-hosted abliterated DeepSeek endpoint via `DEEPSEEK_BASE_URL`.
- **OpenAI** (optional) and **Claude / Anthropic** (optional, Messages API).
- **Custom providers** — add any OpenAI-compatible or Anthropic endpoint (self-hosted GPU, rented GPU, LAN server) in Models/Settings; API keys are referenced by environment variable name and never stored.
- **Model registry** — per-model enabled flag, provider, model id, display label, runtime/deployment, declared vs. verified capabilities, context/output limits, tool-calling and structured-output support, input/output USD pricing + currency + source, overlapping tags (`open-weight`, `abliterated`, `frontier`, `local`, `cloud`), and observed latency, throughput, requests, failures and cost. Unknown values stay explicitly unknown.
- **Intelligent deterministic routing** (`src/routing.ts`, `POST /api/routing/select`, Settings preview): manual selection, per-agent model assignment, task-specific policies, capability/context eligibility, low-cost-first, latency-sensitive, local-only/privacy-restricted, explicit escalation recommendations, and configurable fallbacks. Gates run before cost/latency optimisation; every model gets an explicit selected/excluded/recommended reason. No extra AI call is used to pick a model.
- **Budgets and usage** — recorded request/task identifiers, tokens, estimated vs. reported cost, latency, throughput, retries and failures; aggregate and per-task spending limits with in-flight reservations, reconciliation against actual usage and safe handling of unknown pricing.
- **Local inference & benchmarking** — Ollama, llama.cpp-compatible, generic OpenAI-compatible endpoints and future remote GPU endpoints; explicit `localOnly`/`privacyRestricted` chat and task flags that block cloud providers and remote OpenCode models before execution; a deterministic benchmark CLI measuring load/warm-up, TTFT, tokens/sec, per-task latency/completion time, peak memory (where the OS exposes it), CPU and fixed-task output quality, with unavailable measurements recorded as `null` rather than assumed. See [docs/LOCAL_INFERENCE.md](docs/LOCAL_INFERENCE.md).
- **Distributed execution (optional)** — remote workers (`npm run worker`) with per-worker hashed tokens, admin approval/revocation, capability-scoped leased tasks with persisted events, cancellation/timeouts and `uncertain`-outcome reconciliation (never silent rerun); explicit `local` / `private-remote` / `public-cloud` inference location classes with privacy-aware routing and measured readiness; Devices view for worker/task management. Designed for private networking (e.g. Tailscale) — membership alone grants nothing, and local operation is unaffected when all remote services are off. See [docs/DISTRIBUTED.md](docs/DISTRIBUTED.md).
- Runtime dependencies: **none** — Node.js built-ins only (`node:http`, `fetch`, `node:sqlite`, `node:test`). Dev deps: `typescript`, `@types/node`.

### Coding Agent through OpenCode
- Discovers the already-running authenticated OpenCode v2 service (env or `service.json`/`service-*.json` across Termux/Linux/macOS/Windows); never starts, restarts or reconfigures it. Per-location model/agent snapshots are retried briefly for brand-new project directories.
- Credentials stay in OpenCode; the password is read at runtime and never written to ZenAgentic's DB, logs, exports or browser.
- Select a workspace directory, choose an available model and agent, submit a coding task, watch progress and tool execution, review proposed patches and diffs, approve once or reject sensitive operations, inspect test output and outcomes, cancel, and resume saved sessions.
- Review step: a finished session shows changed files and test results together. Run deterministic checks (available `test`/`typecheck`/`lint` npm scripts, bounded, no shell) first; then, if an enabled verification policy configures a reviewer model/agent, explicitly request an independent model review. Reviewer calls are never automatic; the reviewer cannot edit files, must cite evidence per issue, and its report is rejected if it omits evidence or claims tests passed when checks failed. With no reviewer configured the UI says so plainly.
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
- Verification policies are optional and off by default; selecting a remote reviewer model requires explicit `allowRemoteReview: true`. Enabled policies configure the manual Coding Agent reviewer; automatic verification triggers and `POST /api/verify` are still planned, not implemented.
- Memory scoping: `GET /api/memories/context` returns only memories safe for the target (`private` never goes to remote targets for automatic task selection; `project` only within its project). Chat includes only explicitly checked notes via `memoryIds`/`memoryProjectId` (project mismatch rejected; selected private notes are an explicit, visibly warned exception).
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
npm test              # build + node scripts/run-tests.mjs (84 tests)
npm run build       # compile TypeScript to dist/
npm run start       # node dist/src/server.js
npm run benchmark -- --help   # local inference benchmark CLI (requires a running local endpoint)
```

CI: `.github/workflows/ci.yml` is configured for Ubuntu and Windows with Node 22, 24 and 26. Its only run so far (52520150723 on `070988a`) failed 5 of 6 jobs — Node 22/24 test discovery (fixed locally by `scripts/run-tests.mjs`, unpushed) plus three Windows-26 test failures. Push requires approval.

Project structure:
```
ZenAgentic/
├── AGENTS.md, README.md, ARCHITECTURE.md, ROADMAP.md, CONTINUATION.md
├── docs/SETUP.md, docs/INTEGRATIONS.md
├── public/             # Mission Control UI (index.html, styles.css, app.js)
├── src/
│   ├── types.ts       # Shared types, ProviderError, ProviderStatus
│   ├── config.ts      # .env loader + provider definitions
│   ├── pricing.ts     # MODEL_PRICING parser, price resolution, reservations
│   ├── providers.ts   # Backend registry (OpenAI-compatible, Anthropic)
│   ├── routing.ts     # Deterministic model eligibility/strategy routing
│   ├── budget.ts      # In-flight reservations + spend limits
│   ├── orchestrator.ts# Tool policy intersection, memory scoping, delegated prompts
│   ├── review.ts      # Deterministic checks + explicit model review helpers
│   ├── security.ts    # Host/Origin/bearer-token request guard
│   ├── platform.ts    # Cross-platform detection + OpenCode state dirs
│   ├── opencode.ts    # OpenCode v2 client, discovery, permissions
│   ├── benchmark.ts   # Local inference benchmark runner (latency/TTFT/tokens/memory/quality)
│   ├── benchmark-cli.ts # `npm run benchmark` CLI
│   ├── store.ts       # SQLite persistence, registries, export/restore
│   ├── server.ts      # HTTP server, static files, JSON API
├── benchmarks/eval-tasks.json
├── test/              # node:test suites
├── .github/workflows/ci.yml
└── .env.example, package.json, tsconfig.json
```

## Known limitations / not yet implemented

- No cloud API keys or local model server are configured in this workspace; live Chat inference is pending user credentials (Coding Agent live-tested through OpenCode with a free model).
- Controlled multi-agent execution is implemented for explicit parent-child task trees via OpenCode; there is no autonomous/recursive spawning, and tasks inside one tree run sequentially (separate trees respect `maxParallelSessions`).
- Automatic verification triggers / `POST /api/verify` are not implemented; manual Coding Agent review (deterministic checks + explicit model review) is implemented.
- Task routing can be previewed and used for Chat via `routeTaskType`; routing-rule-driven automatic dispatch of project tasks is not implemented yet.
- Plugin/MCP registry entries support configuration, discovery and safety checks only; no MCP/plugin tool execution loop yet.
- Local executables/services integrations are discovery-only; only OpenCode is executed as an agent runtime.
- Full interrupted-task recovery UI is not implemented; active tasks are reconciled on read against OpenCode, and `POST /api/tasks/:id/retry` resets failed trees to PENDING.
- Coding Agent requires a running OpenCode v2 service; no streaming (UI polls every 1.5 s).
- Browser UI supports adding custom providers/models/runtimes/tools/policies and enabling/disabling models, tools, policies and providers; editing/deleting some registry entries is still API-only.
- No backup restore UI for the raw SQLite file (JSON restore is in the UI; SQLite restore is documented and offline).
- ZenAgentic defaults to loopback-only access (`127.0.0.1`); optional single-user bearer-token auth is available via `ZENAGENTIC_AUTH_TOKEN`. There are no multi-user accounts/roles. Non-loopback binding requires `ALLOW_NON_LOOPBACK=true`.
- Calendar integrations, real memory-relationship visualization, context budgets and full runtime task reconciliation/recovery UI are planned, not implemented.
- Visual browser testing is not automated (no headless browser installed).

See [CONTINUATION.md](CONTINUATION.md) and [ROADMAP.md](ROADMAP.md) for details and next steps.
