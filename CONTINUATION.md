# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Current state — Phase 5: Universal AI Orchestration foundations + Architecture

ZenAgentic is a Mission Control workspace with:
- Chat across modular provider adapters (Local Qwen via OpenAI-compatible endpoint, DeepSeek, OpenAI, Claude/Anthropic).
- A real, OpenCode-backed **Coding Agent** harness (verified live with OpenCode v2.7.0 and a free model).
- Persistent SQLite workspace storage (projects, tasks, agents, memory, inbox, usage, errors, conversations, coding sessions, registries).
- Separate persisted registries for providers, models, runtimes, agents/routing, tools/plugins/MCP and verification policies, plus orchestration limits.
- Full architecture documentation in **`ARCHITECTURE.md`**.

Authoritative architecture doc: [ARCHITECTURE.md](ARCHITECTURE.md). Read it alongside this file before changing the model/orchestration layer.

### Environment (unchanged)
- Working dir: `/data/data/com.termux/files/home/projects/ZenAgentic`
- Platform: Android Termux with Ubuntu 26.04 proot (`detectEnvironment()` → `termux-proot`), aarch64
- Node v26.15.1, npm 11.21.3
- Existing OpenCode service: `opencode v2.7.0`, PID 23189, `http://127.0.0.1:49374`, registration `/root/.local/state/opencode/service.json`. **Not modified.**
- No DeepSeek/OpenAI/Anthropic API keys in `.env` or environment; OpenCode credentials are not reused by ZenAgentic's Chat provider layer.
- Git branch `master`; no remote configured; nothing pushed.

## Phase 5 implemented (this milestone, committed locally)

### Registries (SQLite via `node:sqlite`, `src/store.ts`)
1. **Providers** — existing `provider_configs` extended with `category` (`local`/`cloud`), `description`, `api_key_env`, `runtime_id`; `enabled` flag persists across startup sync; no secret values stored.
2. **Models** — new `models` table: `provider_id`, `model_id`, `label`, `enabled`, `capabilities` JSON, `settings` JSON, `tags` JSON, `input_price_per_1m`, `output_price_per_1m`, `runtime_id`, timestamps. Built-in models seeded from config as `<providerId>:<modelId>` with `INSERT OR IGNORE` so user toggles/edits survive restarts.
3. **Runtimes** — new `runtimes` table: `name`, `kind` (`local`/`lan`/`cloud-api`/`self-hosted-gpu`/`opencode`), `address`, `enabled`, `notes`. Seeded `runtime-local`, `runtime-opencode`, `runtime-cloud`.
4. **Agents / routing / orchestration**:
   - existing `agents` table (4 seeded roles; per-agent `provider_id` + `model` override)
   - new `routing_rules` table (`taskType`, `agentId`, `modelRegistryId`, `enabled`, `notes`); seeded `planning`, `coding`, `research`, `review`
   - new `orchestration_settings` single row: `max_parallel_sessions` default 1, `default_timeout_ms` default 120000, `spending_limit_usd` nullable
5. **Tools / plugins / MCP** — new `tools` table: `name`, `kind` (`builtin`/`plugin`/`mcp`), `enabled`, `permissions` JSON, `config` JSON, `description`. 13 built-ins seeded to mirror `CODING_PERMISSIONS` (read/glob/grep allow; edit/shell/webfetch/websearch ask; subagent/browser/skill/question/execute/generate_image disabled+deny).
6. **Verification policies** — new `verification_policies` table: `name`, `enabled`, `trigger` (`on_request`/`on_code_change`/`always`), `model_registry_id`, `reviewer_agent_id`, `evidence_required`, `allow_remote_review`, `timeout_ms`, `notes`. Default `verify-default` is disabled, no model, remote review not allowed.

Additional schema:
- `memories.visibility` (`private`/`project`/`global`) with migration for existing rows (project-linked rows become `project`, others `private`).
- `coding_sessions.timeout_ms` and `run_started_at` (migration added).
- `seedModelsFromConfig(providers, pricing)` called from `createApp` after `syncProviderConfigs`.

### Server API (`src/server.ts`)
- `GET /api/registry` — snapshot: providers, models, runtimes, tools, verificationPolicies, routingRules, orchestration.
- `PATCH /api/registry/providers/:id` `{ enabled }`
- `GET/POST /api/registry/models`, `GET/PATCH/DELETE /api/registry/models/:id`
- `GET/POST /api/registry/runtimes`, `PATCH/DELETE /api/registry/runtimes/:id`
- `GET/POST /api/registry/tools`, `PATCH/DELETE /api/registry/tools/:id`
- `GET/POST /api/registry/verification-policies`, `PATCH/DELETE /api/registry/verification-policies/:id`
- `GET/POST /api/registry/routing-rules`, `PATCH/DELETE /api/registry/routing-rules/:id`
- `GET/PATCH /api/registry/orchestration`
- `GET /api/routing/resolve?taskType=...` — resolves enabled rule → agent/model/provider + `local` flag + `usable`/`reasons`.
- `GET /api/memories/context?projectId=...&target=local|remote` — privacy-filtered memory selection.
- `/api/providers` and `/api/dashboard` now include provider `enabled`; `/api/dashboard` includes `orchestration`.
- Memory create/update accept `visibility`; invalid values → 400.

### Enforcement (real, not decorative)
- **Provider disabled** → `/api/chat` and `/api/providers/:id/infer` return 400 ("disabled in the provider registry").
- **Model disabled** → `/api/chat` and `/api/providers/:id/infer` return 400 ("disabled in the model registry").
- **Concurrency limit** → creating a coding session counts stored ZenAgentic sessions currently active in OpenCode; `activeCount >= maxParallelSessions` → HTTP 429.
- **Timeout** → coding sessions store `timeoutMs` from orchestration settings at creation; when polled past timeout, server interrupts OpenCode, rejects pending permissions, records a system inbox entry `"Coding agent stopped: ..."` with timeout message, and reports interrupted.
- **Spending limit** → before `/api/chat`, `/api/providers/:id/infer`, coding session creation and follow-up prompts; if recorded estimated spend `>= spendingLimitUsd` → HTTP 402 with explicit message.
- **Tool registry overlay** → new coding sessions get `CODING_PERMISSIONS` plus appended rules for built-ins whose registry state differs (disabling `edit` appends `{action:"edit",resource:"*",effect:"deny"}`, last match wins).
- **Verification remote consent** → creating/updating a policy with a remote/cloud reviewer model (`isModelRemote`) without `allowRemoteReview: true` → HTTP 400.
- **Memory privacy** → `selectMemoryContext()`: `global` always; `project` only same project; `private` never for `remote`, only for `local` same project or no project.

### UI (`public/`)
- Memory view: visibility selector (Private / Project / Global) and visibility badge on cards.
- Settings view: "Universal orchestration foundation" section with:
  - Execution limits form (max parallel sessions, default timeout ms, spending limit USD) → `PATCH /api/registry/orchestration`
  - Registry summary counts
  - Model registry list with Enable/Disable buttons + "Add model" form
  - Tools/plugins/MCP registry list with Enable/Disable buttons + "Add tool / plugin" form (kind, permission effect, description)
  - Verification policies list with Enable/Disable buttons + "Add verification policy" form (trigger, reviewer model, remote consent)
  - Runtimes and routing rules list
- Coding Agent view unchanged functionally, but now respects concurrency limit, timeouts, spending limit and tool registry overlay.
- Sidebar/nav still 8 views: Dashboard, Chat, Coding Agent, Projects, Agents, Memory, Inbox, Settings. No Prompt Studio.
- CSS additions for registry controls; existing responsive breakpoints retained.

### Tests
- `npm run typecheck` → clean.
- `npm test` → **33/33 pass**.
  - New `test/orchestration.test.ts` (2 tests):
    - store registries: seeding counts, model sync/pricing/tags, provider & model toggles, model/runtime/tool CRUD, 4 verification/routing seeds, memory privacy scoping, orchestration settings, export keys, reopen persistence.
    - API integration with minimal fake OpenCode + fake chat upstream: registry snapshot, provider/model disable blocks chat, chat usage/cost, model/runtime/tool CRUD + validation, verification remote consent guard, routing resolve usable/unusable/missing, memory visibility + context endpoint + visibility patch, spending limit 402 + clear, concurrency limit 429, timeout interrupt + inbox, tool toggle deny overlay in OpenCode create body, export has registries and no secrets.
  - Existing 31 tests all still pass (including full OpenCode-backed coding agent workflow).

### Live verification in Termux
Main server restarted on `http://127.0.0.1:3000` with the new build and existing `data/zenagentic.db` (migration succeeded):
- `GET /api/health` → `{"ok":true,"name":"ZenAgentic","version":"0.1.0"}`.
- `GET /api/registry` → 4 providers, 4 models (all enabled), 3 runtimes, 13 tools, 1 verification policy, 4 routing rules (`coding`, `planning`, `research`, `review`), orchestration `{maxParallelSessions: 1, defaultTimeoutMs: 120000, spendingLimitUsd: null}`.
- Existing completed demo coding session `ses_d3eab581cffe7r1j0wrvEpMY99` remains in the database (`status: completed`, `timeoutMs: 120000`).
- Operational enforcement verified live:
  - memory context `target=remote` returned only `Smoke global`, `Smoke project`; `target=local` also returned `Smoke private`.
  - disabling model `local-qwen:qwen2.5-7b-instruct` made `POST /api/chat` return HTTP 400 `Model "local-qwen/qwen2.5-7b-instruct" is disabled in the model registry.`; re-enabling restored it.
  - setting `spendingLimitUsd: 0` made `POST /api/chat` return HTTP 402 `Spending limit reached ...`; clearing restored `null`.
  - temporary smoke project/memories were deleted afterwards (`projects: 0`, `memories: 0`).
- UI: `/` serves the 8-view nav including Coding Agent; `/app.js` contains the orchestration settings section, model/tool/policy toggles and memory visibility controls; `node --check public/app.js` passes and all 102 `getElementById` ids exist in static or generated markup.

## Phase 0–4 features (preserved, previously verified)
- **Phase 0**: minimal zero-dependency TS/Node stack, browser chat, `.env` parser, provider adapters (OpenAI-compatible + Anthropic), tests.
- **Phase 1**: rebrand to ZenAgentic; connection checks (`connected`/`disconnected`/`error`/`unconfigured`); Test Connection.
- **Phase 2**: model availability check via `/models`; Test Prompt (`inference-ready`); conversation history.
- **Phase 3**: Mission Control UI + persistent SQLite workspace: Dashboard, Chat, Projects/Tasks (lifecycle + history), Agents (4 roles), Memory, Inbox (real events), Settings, export/backup, usage/cost, errors.
- **Phase 4**: OpenCode-backed Coding Agent: discovery of running OpenCode service via registration file/env (loopback only), Basic auth `opencode:<password>` in memory only, real session create/prompt, live polling of messages/tools, permission approval cards with proposed patches, approve once/reject, interrupt, diff + git status/diff, resume saved sessions.
  - Live verified with disposable repo `/tmp/opencode/zenagentic-demo`, free model `opencode/deepseek-v4.1-flash-free`, session `ses_d3eab581cffe7r1j0wrvEpMY99`: read files, found bug, edit approved, `npm test` approved and passed, final outcome succeeded, session survives restart.
  - Rejection verified live (edit rejected, file unchanged, diff empty).
  - Cancellation verified live (interrupt returned `{interrupted:true}`, run ended interrupted).
  - Secret checks confirmed OpenCode password not in DB/log/frontend/export.

## Not implemented / explicitly planned (do not present as working)
- Real model connection for Chat (no cloud API keys; no local model server running).
- Automatic verification execution (`POST /api/verify` or similar) — policies/consent/model selection exist, execution does not.
- Automatic task routing / dispatch using `routing_rules` — resolution endpoint exists, execution does not.
- Plugin/MCP execution runtime — registry stores state/permissions/config only.
- Multi-agent orchestration, delegation, parallel scheduling beyond the hard concurrency limit.
- Streaming responses for Chat/Coding Agent (polling used).
- Browser CRUD for runtimes/routing rules (API works; UI lists them only).
- Backup restore/import UI.
- Server authentication.
- Windows 11 live test (portable code paths and discovery locations are in place; not yet run on Windows).

## Exact continuation instructions
1. Start from the architecture doc: read `ARCHITECTURE.md` sections 3 (registries), 4 (state invariants), 11 (implementation order).
2. Run `npm run typecheck && npm test` (expect 33/33 pass) before changing anything.
3. Next recommended increment: **connect one real model** (DeepSeek key in `.env` or local Qwen server on 8080), then implement **verification execution** (`POST /api/verify`) using `verification_policies` + `models` and the existing provider adapters, ensuring remote consent is honored and private memories are filtered via `selectMemoryContext`.
4. Then wire `routing_rules` into agent/task dispatch, keeping every action approval-gated in Coding Agent.
5. Keep `ARCHITECTURE.md` and this file updated; never mark a planned feature as complete without real tests.

## Git history
- Branch: `master`; remote: none configured; do not push until approved.
- Commits:
  1. `9db8e8b` Initial AgentFoundry v0.1 foundation
  2. `d17701c` Rebrand to ZenAgentic and add provider connection status
  3. `306eb6e` Add model availability/inference checks and persistent conversation history
  4. `704be02` Build Mission Control UI and persistent workspace
  5. `bf4e031` Add OpenCode-backed coding agent harness
  6. Phase 5: Universal orchestration registries + architecture foundations (this milestone, local commit)

## How to run
```sh
cd ~/projects/ZenAgentic
npm run typecheck
npm test
npm start     # http://127.0.0.1:3000, SQLite data/zenagentic.db
```
Key files: `ARCHITECTURE.md`, `src/store.ts`, `src/server.ts`, `src/opencode.ts`, `src/providers.ts`, `src/pricing.ts`, `public/app.js`, `test/orchestration.test.ts`.
