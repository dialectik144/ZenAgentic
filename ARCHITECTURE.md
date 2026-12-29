# ZenAgentic Architecture

ZenAgentic is a local-first, lightweight **universal AI operating environment and Mission Control**. It is not just an OpenCode wrapper or a chat app: the long-term goal is one Mission Control workspace that can manage any combination of open-weight, abliterated, frontier, local, cloud, and self-hosted GPU models; multiple concurrently active agents; independently enabled plugins/tools; optional independent verification; and shared project memory. OpenCode is an important coding execution backend, not the entire product or a permanent dependency for every AI workflow.

Companion documents: [AGENTS.md](AGENTS.md) (agent rules), [CONTINUATION.md](CONTINUATION.md) (verified current state), [ROADMAP.md](ROADMAP.md) (milestones), [docs/SETUP.md](docs/SETUP.md), [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

This document describes the intended architecture, the registries that separate concerns, the invariants that must hold, and the order in which components are implemented. Items marked **implemented** exist in the codebase with tests; items marked **planned** are documented foundations only and must not be presented as operational.

## 1. Design principles

1. **Local-first and zero-runtime-dependency** — Node.js >= 22.13 built-ins only (`node:http`, `fetch`, `node:sqlite`, `node:test`). Dev dependencies are only `typescript` and `@types/node`. No Docker, no paid hosting, no model downloads required.
2. **Modular registries** — providers/endpoints, models, runtimes, agents/policies, tools/plugins/MCP, and verification policies are separate persisted registries joined by IDs, never collapsed into one model list.
3. **Attributes are overlapping, not exclusive** — a model can be local + open-weight + abliterated, or cloud + open-weight, or cloud + frontier. They are stored as independent tags/fields rather than mutually exclusive provider types.
4. **State truthfulness** — availability, authentication, inference readiness and actual running state are separate values. No UI or API ever assumes a model is usable just because it was selected or configured.
5. **Permissions and privacy by default** — coding sessions are bound to one workspace; writes/shell/sensitive reads/web access require explicit one-time approval; private/project memory is never silently forwarded to remote providers or reviewers.
6. **Incremental delivery** — every phase adds real, tested behaviour. Planned features are documented as planned; they are never faked.
7. **Android-first, Windows-portable** — paths use `node:path`, storage is a single SQLite file, scripts are cross-platform, and OpenCode discovery probes both Unix and Windows registration locations.

## 2. Runtime and module map

```
Browser (public/index.html, styles.css, app.js)
   │  same-origin JSON API
   ▼
ZenAgentic server (src/server.ts, node:http, default 127.0.0.1:3000)
   ├── config.ts       .env loader, provider definitions, workspace roots, MODEL_PRICING
   ├── pricing.ts     MODEL_PRICING parser + USD cost estimator
   ├── providers.ts   Backend registry: openai-compatible + anthropic (chat + check)
   ├── store.ts       SQLite persistence (node:sqlite)
   ├── opencode.ts    OpenCode v2 HTTP client, service discovery, permissions, env detection
   └── types.ts       Shared types (ChatMessage, ProviderConfig, ProviderStatus, ...)
   │
   ├── local SQLite: data/zenagentic.db (DATA_DIR configurable)
   └── existing authenticated OpenCode service (loopback only, discovered at runtime)
         └── Anthropic / OpenAI / DeepSeek / Local Qwen / other configured endpoints
```

### Module responsibilities

| Module | Responsibility | State |
| --- | --- | --- |
| `src/config.ts` | Load `.env` + process env; define 4 built-in providers; parse `WORKSPACE_ROOTS` and `MODEL_PRICING` | Implemented |
| `src/pricing.ts` | Parse `MODEL_PRICING` JSON; estimate USD cost from prompt/completion tokens | Implemented |
| `src/providers.ts` | `Backend` interface + registry (`registerBackend`, `getBackend`); OpenAI-compatible and Anthropic chat and connection checks; model-availability verification; minimal inference test | Implemented |
| `src/opencode.ts` | Discover running OpenCode service via env or `service.json`/`service-*.json`; Basic auth `opencode:<password>` in memory only; typed wrapper for OpenCode v2 API; `CODING_PERMISSIONS`; permission risk assessment; environment detection; never starts/restarts OpenCode | Implemented (tested with OpenCode v2.7.0) |
| `src/store.ts` | SQLite schema, migrations, conversation + workspace CRUD, registries, usage/cost/error records, export/backup | Implemented |
| `src/server.ts` | HTTP server, static file serving with traversal guard, JSON API, validation, orchestration enforcement | Implemented |

## 3. The six registries

All registries are persisted in SQLite and exported by `GET /api/registry` (no secrets). They are deliberately separate:

### 3.1 Provider and inference endpoint registry (`provider_configs`)
- Fields: `id`, `label`, `kind` (`openai-compatible` | `anthropic`), `category` (`local` | `cloud`), `base_url`, `model` (default), `requires_api_key`, `enabled`, `description`, `api_key_env`, `runtime_id`, timestamps.
- Built-in providers: `local-qwen`, `deepseek`, `openai`, `claude`.
- API keys are **never stored**. Only the environment variable name (`api_key_env`) and a runtime boolean (`hasApiKey` in `GET /api/providers`) are exposed.
- Built-in providers are synced from config on startup; the `enabled` flag survives restarts (`ON CONFLICT` deliberately does not reset it).
- API: `GET /api/providers`, `PATCH /api/registry/providers/:id { enabled }`, `GET /api/registry`.

### 3.2 Model registry (`models`)
- One row per individually controllable model; multiple models per provider are allowed.
- Fields: `id`, `provider_id`, `model_id`, `label`, `enabled`, `capabilities` JSON (e.g. `{ "tools": true }`), `settings` JSON (e.g. temperature/max tokens for the future), `tags` JSON (`open-weight`, `abliterated`, `frontier`, `local`, `cloud`, …), `input_price_per_1m`, `output_price_per_1m`, `runtime_id`, timestamps.
- Built-in models are seeded from provider config with deterministic IDs `<providerId>:<modelId>` and `INSERT OR IGNORE` so user enable/disable choices and edits survive restarts.
- Disabling a model blocks new `/api/chat` and `/api/providers/:id/infer` calls for that provider/model.
- API: `GET/POST /api/registry/models`, `GET/PATCH/DELETE /api/registry/models/:id`.

### 3.3 Deployment location / execution runtime registry (`runtimes`)
- Fields: `id`, `name`, `kind` (`local` | `lan` | `cloud-api` | `self-hosted-gpu` | `opencode`), `address`, `enabled`, `notes`, timestamps.
- Seeded: `runtime-local` (this device/OpenAI-compatible), `runtime-opencode` (discovered OpenCode service), `runtime-cloud` (hosted APIs).
- Models may reference a runtime; provider records also carry a runtime link. Custom self-hosted GPU/VPS endpoints can be registered now; actual remote deployment provisioning is out of scope.
- API: `GET/POST /api/registry/runtimes`, `PATCH/DELETE /api/registry/runtimes/:id`.

### 3.4 Agents, roles and orchestration policies (`agents`, `routing_rules`, `orchestration_settings`)
- Existing `agents` table: name, role (`planner` | `builder` | `researcher` | `reviewer`), description, `provider_id`, `model` override, permissions, timestamps. Four default roles are seeded once. This is per-agent model selection today (provider + optional model override; effective model shown in UI).
- `routing_rules`: `task_type` (seeded `planning`, `coding`, `research`, `review`) → optional `agent_id`, optional `model_registry_id`, `enabled`, notes. API: `GET/POST /api/registry/routing-rules`, `PATCH/DELETE /api/registry/routing-rules/:id`, plus `GET /api/routing/resolve?taskType=...` which resolves the rule, agent, model, provider, locality and explains why a route is unusable (missing/disabled refs).
- `orchestration_settings` (single `default` row): `max_parallel_sessions` (1–32, default 1), `default_timeout_ms` (100–86,400,000, default 120000), `spending_limit_usd` (nullable). API: `GET/PATCH /api/registry/orchestration`.
- **Agent execution** (autonomous agents, delegation) remains **planned**; definitions are real stored data, not running processes.

### 3.5 Tools, plugins and MCP integrations (`tools`)
- Fields: `id`, `name`, `kind` (`builtin` | `plugin` | `mcp`), `enabled`, `permissions` JSON, `config` JSON, `description`, timestamps.
- Seeded built-ins mirror the OpenCode coding ruleset: read/glob/grep (allow), edit/shell/webfetch/websearch (ask), subagent/browser/skill/question/execute/generate_image (disabled, deny).
- Each entry has its own enabled state, permissions and configuration. API: `GET/POST /api/registry/tools`, `PATCH/DELETE /api/registry/tools/:id`.
- Effective coding permissions: `CODING_PERMISSIONS` baseline plus an appended rule for each built-in whose enabled state/effect differs (last-match-wins in OpenCode), so toggling a built-in off adds `{ action: name, resource: "*", effect: "deny" }` to new coding sessions.
- Plugin/MCP registry entries are persisted configuration only; there is no plugin runtime execution yet.

### 3.6 Verification models and review policies (`verification_policies`)
- Fields: `id`, `name`, `enabled`, `trigger` (`on_request` | `on_code_change` | `always`), `model_registry_id`, `reviewer_agent_id`, `evidence_required`, `allow_remote_review`, `timeout_ms`, `notes`, timestamps.
- Seeded default policy `verify-default` is **disabled** and requires no model. Verification is optional and does not require a frontier model.
- Remote reviewer guard: selecting a cloud/remote model for review is rejected unless `allowRemoteReview: true` is explicitly set.
- API: `GET/POST /api/registry/verification-policies`, `PATCH/DELETE /api/registry/verification-policies/:id`.
- Actual automatic verification calls are **planned** (the policy storage, consent invariant and evidence fields are implemented).

## 4. State invariants

The following must always remain distinct and are represented separately in APIs and UI:

| Concept | Where represented | Values |
| --- | --- | --- |
| Provider configured | `provider_configs` + `getProviderConfig` | record exists / `enabled` |
| Model enabled | `models.enabled` | `true` / `false` |
| Network reachability | `ProviderStatus.connected` | `true` / `false` |
| Credentials accepted | `ProviderStatus.authenticated` | `true` / `false` |
| Inference readiness | `ProviderStatus.inferenceReady` / `status: "inference-ready"` | only after a real reply |
| Coding run state | `coding_sessions.status` derived from OpenCode active map + last idle outcome | `starting`, `running`, `waiting_approval`, `completed`, `failed`, `interrupted`, `idle` |
| Pending approval | OpenCode permission requests for the session | list, each with risk assessment |

`Test Connection` checks reachability, authentication and model listing without spending tokens. `Test Prompt` sends `"Reply with the single word: OK"` (max 8 tokens) and only then reports inference-ready.

## 5. Parallel execution, cancellation, timeouts and isolation

- **Isolated workspaces**: every coding session is created at `location.directory` (validated existing directory; optional `WORKSPACE_ROOTS` allowlist). OpenCode session ruleset denies `external_directory`.
- **Concurrency limit**: creating a coding session counts ZenAgentic sessions that are currently active in the OpenCode service and rejects with HTTP 429 when `activeCount >= max_parallel_sessions`.
- **Cancellation**: `POST /api/coding/sessions/:id/interrupt` calls OpenCode `session.interrupt`; leftover pending permissions are rejected as a fallback. Verified live against OpenCode v2.7.0 (`interrupted: true`, run ended immediately).
- **Timeouts**: each coding session stores `timeout_ms` (default from orchestration settings) and `run_started_at`. When a session is polled past its timeout, ZenAgentic interrupts it, rejects pending permissions, records a system inbox notice, and reports it as interrupted.
- **Resource discipline**: UI polls only while a session is `running`/`waiting_approval`/`starting` (1.5 s interval) and stops on terminal state or navigation; no background daemons beyond the existing OpenCode service and the Node server.
- **Future work**: queueing/scheduling beyond the hard limit, per-session resource quotas, and true OS-level sandboxing (recommend VM/container on desktop for stronger isolation, since OpenCode shell directory inference is best-effort).

## 6. Shared memory and privacy scoping

- `memories` fields: `title`, `content`, `tags`, `source`, `project_id`, `visibility` (`private` | `project` | `global`), timestamps.
- Visibility semantics:
  - `global` — shared context, eligible for any task.
  - `project` — only eligible when the task's project matches the memory's `projectId`.
  - `private` — never eligible for remote targets; only eligible for local targets and only when project matches (or has no project).
- `GET /api/memories/context?projectId=...&target=local|remote` returns the filtered set and is the intended input for future agent prompts/verification. Private or other-project data is never silently forwarded.
- UI includes visibility selection, badges, and project/source/tag search. Defaults: `project` when a project is selected, otherwise `private`.
- Verification policies additionally require explicit `allowRemoteReview: true` before a remote reviewer model can be selected.

## 7. Usage, cost and spending limits

- `usage_events` stores provider, model, source (`chat`, `inference-test`, `opencode-coding-agent`), prompt/completion/total tokens, optional estimated USD cost, timestamp.
- Chat / Test Prompt usage comes from provider `usage` fields (OpenAI-compatible `prompt_tokens`/`completion_tokens`/`total_tokens`; Anthropic `input_tokens`/`output_tokens`). Coding agent usage/cost deltas come from OpenCode session `tokens`/`cost` at terminal transitions.
- Optional `MODEL_PRICING` JSON in `.env` supplies USD per 1M tokens per model. Without pricing, `estimatedCostUsd` is `null` and the UI says pricing is not configured; no fake cost is shown.
- Spending limit: if `spendingLimitUsd` is set and recorded estimated spend is `>= limit`, new `/api/chat`, `/api/providers/:id/infer`, and coding-session creation/follow-up return HTTP 402 with a clear message.
- `error_records` stores provider, HTTP status and sanitized error message (Bearer/`sk-` secrets redacted); errors are also added to Inbox.

## 8. API surface (current)

Existing: `/api/health`, `/api/providers*`, `/api/dashboard`, `/api/projects*`, `/api/tasks*`, `/api/agents*`, `/api/memories*`, `/api/inbox*`, `/api/usage`, `/api/errors`, `/api/export`, `/api/backup`, `/api/conversations*`, `/api/chat`, `/api/system`, `/api/coding/*`.

Added for orchestration: `/api/registry`, `/api/registry/providers/:id`, `/api/registry/models*`, `/api/registry/runtimes*`, `/api/registry/tools*`, `/api/registry/verification-policies*`, `/api/registry/routing-rules*`, `/api/registry/orchestration`, `/api/routing/resolve`, `/api/memories/context`.

## 9. Security boundaries

- ZenAgentic binds to `127.0.0.1` by default and has no authentication; do not expose publicly.
- OpenCode credentials are read from its runtime registration file / environment, held in memory only, never logged, returned, stored in SQLite, or included in exports. Only loopback OpenCode URLs are accepted.
- Coding sessions are limited to the selected workspace, require explicit one-time approval for edits/shell/sensitive reads/web access, and disable subagents/browser/skills/Code Mode/image generation by default. `always` approval is not offered.
- Export JSON and SQLite backups contain workspace data and should be handled as sensitive local files.

## 10. Dependencies

Runtime: none (Node >= 22.13.0 built-ins only). Dev: `typescript` (^7.x), `@types/node` (^26). External optional services: an existing authenticated OpenCode v2 service (tested with v2.7.0) and any OpenAI-compatible/Anthropic provider endpoints the user configures.

## 10a. Backup, export and restore

- `GET /api/export` produces a JSON snapshot of all workspace data (conversations/messages, projects, tasks + history, agents, memories with visibility, inbox, coding sessions, usage events, error records, non-secret provider configs and registries). It never includes API keys or the OpenCode password.
- `GET /api/backup` writes a consistent SQLite snapshot using `VACUUM INTO` and returns it as a `.db` download.
- `POST /api/restore` accepts `{ export: <exported JSON>, mode?: "merge" | "replace", confirm?: "REPLACE" }`. It imports inside one SQLite transaction and never replaces the active database file. `merge` keeps existing rows and inserts missing ones by id; `replace` clears workspace data first and requires `confirm: "REPLACE"`. Invalid payloads return HTTP 400 and roll back. Imported data never contains secrets because none are stored or exported.
- The browser Settings page exposes JSON export, SQLite backup download and merge restore. SQLite file restore is a documented offline procedure (`docs/SETUP.md`).
- Automated tests in `test/foundation.test.ts` verify merge, replace, rollback on invalid data, preservation of existing rows and absence of secrets using disposable databases.

## 11. Implementation order

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Termux environment inspection, minimal TS stack, browser chat, provider adapters | Done |
| 1 | Rebrand to ZenAgentic, live connection checks, Test Connection | Done |
| 2 | Model-availability / inference checks, persistent conversation history | Done |
| 3 | Mission Control UI + SQLite workspace (projects, tasks, agents, memory, inbox, usage, errors, export/backup) | Done |
| 4 | OpenCode-backed Coding Agent harness (real sessions, approvals, diffs, resume, cancel) | Done & verified live with OpenCode v2.7.0 |
| 5 | Universal orchestration foundations: separate registries, model enable/disable, tool/plugin registry, verification policies + remote consent, routing rules, memory privacy scoping, concurrency limit, timeout, spending limit | Done |
| 5.5 | Foundation & repository intelligence: audit, Node >= 22.13 + cross-platform test script, Windows/Ubuntu CI, hardening `.gitignore`, safe JSON export/restore, documentation consolidation (AGENTS/README/ARCHITECTURE/ROADMAP/CONTINUATION/docs) | Done (this milestone) |
| 6 | Browser settings CRUD for all registries, routing editor, verification execution endpoint, task→agent→model selection | Planned |
| 7 | Agent execution and tool loop (OpenCode/own providers), per-agent model routing, independent verification with evidence and test results | Planned |
| 8 | Multi-agent orchestration, parallel scheduling, shared project memory injection with privacy checks, cost-aware selection | Planned |
| 9 | Optional self-hosted VPS/rented GPU runtimes and Windows 11 verification | Planned |

Each planned phase must keep all previous tests passing and add real automated tests before being marked done.
