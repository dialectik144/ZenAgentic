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
8. **Interfaces reflect real state** — every Mission Control surface must show genuine capabilities and genuine application state. Planned integrations are labelled planned and never fabricated.

## 1a. Mission Control product surfaces (complete vision)

The Mission Control interface must eventually present all of these surfaces from one polished dark command-centre UI. Each surface must state its real implementation status and never show invented data.

| Surface | Purpose | Current status |
| --- | --- | --- |
| Dashboard | System status, connected/disconnected providers, active/recent tasks, agents, pending approvals/failures, model readiness, integration health, verification status, usage/spend gauges, relationship map | Implemented with real backend state; visual/responsive layout unverified in headless browser |
| Projects | Project metadata, descriptions, tasks, explicit delegation, dependencies, run/cancel/retry, history and results | Implemented & tested (API/orchestration); visual layout unverified |
| Chat | Provider-based chat with connection diagnostics and saved conversations | Implemented & tested (fake upstream); live cloud Chat blocked on credentials |
| Coding Agent | Real OpenCode-backed coding sessions, approvals, diffs, test output, resume, cancel, and manual task review (deterministic checks + explicit model review) | Implemented & verified live with OpenCode v2.7.0; task review tested with disposable project |
| Agents | Persistent profiles: purpose, instructions, provider/model/registered model, runtime, tool permissions, project/memory scope, budgets, verification policy, concurrency | Implemented & tested; profile-driven execution works for OpenCode runtime |
| Models | Dedicated view: providers/endpoints (built-in + custom), model profiles (enable/disable, capabilities, limits, pricing, observations), runtimes, free connection checks | Implemented & tested via API; visual layout unverified |
| Integrations | Unified MCP/OpenCode/local-executable/service/remote-api/plugin/custom registry with lifecycle flags, state checks and graph | Implemented & tested via API; visual layout unverified; non-OpenCode runtime execution planned |
| Usage gauges | Requests, errors, tokens, model breakdown, latency, throughput, estimated vs reported cost, unknown-cost count, budget limits | Implemented & tested; displayed in Dashboard/Models/Settings |
| Local/cloud controls | Switch selected model category/source; local-only and privacy-restricted routing | Implemented on Dashboard and routing engine |
| Task activity | Persistent projects/tasks, lifecycle states, history, parent/child trees, runtime reconciliation, retry, cancellation | Implemented & tested; recovery UI remains planned |
| Memory & relationships | Scoped persistent memory, project filter, provenance/source, visibility; explicit Chat memory picker/API; task-scoped memory selection; interactive relationship map from real data | Explicit Chat memory selection + project/private scoping and task history visibility implemented & tested; ranked retrieval/context budgets/selection audit remain planned |
| Tools / plugins / MCP | Independent enable state, permissions and configuration per tool | Tool registry + unified integration registry implemented; plugin/MCP runtime execution planned |
| Inbox | Approvals, task completion/failure, errors, system notifications; mark read | Implemented (real application events) |
| Verification | Optional independent writer–checker review using evidence/tests | Manual Coding Agent review implemented & tested (deterministic checks + explicit model review from an enabled policy); automatic verification triggers / `POST /api/verify` still planned (milestone 4) |
| Calendar / integrations | Real task activity timeline; external calendar integrations later | Task activity calendar implemented; external calendar integration planned — no simulated calendar data |

**Rule:** an item may be shown as available only when the underlying endpoint/engine actually supports it. Empty states and "planned" notices are preferred over decorative mock data.

## 1b. Authoritative capability matrix

This table is the single authoritative status list for ZenAgentic. Other documents must reference it instead of maintaining separate status lists.

**Status legend (one primary label per row):**
- **Implemented** — code exists and is used in the application; not necessarily covered by a dedicated automated test.
- **Tested** — code exists and is covered by automated tests that pass (`npm test`); live evidence is noted where it exists.
- **Simulated** — fixture/mock behavior used only inside tests; never presented as operational.
- **Unverified** — implemented in code but not validated in the target environment (e.g. real browser/Windows); must not be claimed as verified there.
- **Planned** — specified requirement, not implemented yet; no fake execution.
- **Blocked** — cannot be completed until an external prerequisite is supplied/approved (credentials, push approval, hardware).

| Capability | Status | Evidence / notes |
| --- | --- | --- |
| Core server, `.env` config, static UI serving, health endpoint | **Tested** | `test/server.test.ts`, `test/config.test.ts` |
| SQLite workspace persistence + JSON export/restore + SQLite backup + schema versioning | **Tested** | `test/store.test.ts`, `test/workspace.test.ts`, `test/foundation.test.ts` (schema guard/migration, WAL-consistent backup, incompatible export 400); live restart/restore validation |
| Mission Control UI shell with navigation (Dashboard, Chat, Coding Agent, Projects, Agents, Models, Memory, Integrations, Inbox, Calendar, Settings, Devices) | **Unverified** (visual rendering) / **Tested** (route inventory + HTTP) | Implemented; `node --check`, DOM ID checks, static HTTP/UI tests pass (`test/mission-control.test.ts`); `test/frontend-routes.test.ts` inventories all 78 frontend method+path pairs against real handlers and source-checks the mobile rules (table-wrap scroll, ≤820px stacking of forms/provider cards, full-width primary actions, separate model-state labels, collapsed advanced settings); live HTTP verified after restarting onto the current build (2026-12-29 — the previous long-running process was a stale build whose in-memory routes lagged the on-disk UI); main user flow (dashboard → model choice → coding session → completed with model shown and diff review) live-verified via the same APIs the UI calls, incl. Chat registry-model selection (2026-12-29). No headless browser or screenshots available, so visual/responsive rendering is **not** verified at any viewport |
| Legacy database startup migration (pre-`parent_task_id` and other early schemas) | **Tested** | Regression found when restarting onto the current build against the real Android DB: `idx_tasks_parent` was created before its column existed. Index creation moved after `ensureColumn` migrations (+ defensive agents column guards); covered by `test/audit-fixes.test.ts` with a legacy-shaped DB |
| Dashboard operational overview API | **Tested** | `test/mission-control.test.ts`: active/failed tasks, agents, models, integrations, verification policies, pending approvals, recent inbox, usage/cost |
| Mission Control Models / Integrations / Calendar views | **Unverified** (rendered UI) / **Tested** (backing APIs) | Implemented on real APIs (`/api/registry`, `/api/models`, `/api/integrations`, `/api/tasks`); static checks in `test/mission-control.test.ts`; no browser automation |
| Interactive SVG relationship map | **Unverified** (rendering) / **Tested** (data) | `GET /api/relationships` tested in `test/multi-agent.test.ts`; graph rendering is dependency-free SVG with focus/selection/jump-to-view, not visually automated |
| Task tree retry (`POST /api/tasks/:id/retry`) | **Tested** | `test/mission-control.test.ts`: failed tree resets to PENDING; completed → 400; active → 409 |
| Provider adapters (OpenAI-compatible, Anthropic, Ollama config), custom provider registry, connection check, model availability, Test Prompt endpoint | **Tested** | `test/providers.test.ts`, `test/server.test.ts`, `test/workspace.test.ts`, `test/model-management.test.ts` with fake upstreams |
| Dynamic model discovery (`GET /api/providers/:id/discovered-models`, `GET /api/opencode/models?directory=`) with distinct discovered/configured/inference-tested states, Models-view refresh/search/add-to-registry | **Tested** (fixtures) + **live OpenCode listing verified** | `test/model-discovery.test.ts` (fixture upstreams/OpenCode, labelled as such); live OpenCode returned 81 models 2026-12-29; Local Qwen honestly disconnected/empty. Manual model entry remains for providers without listing |
| Real Chat inference with DeepSeek / OpenAI / Claude / local Qwen | **Blocked** | Blocked on user-supplied cloud API key or a running local model server; no credentials in this environment. Registry-selected chat now preflights provider listing/connection and rejects unavailable selections clearly (no substitution) — `test/model-selection.test.ts` (fixtures) + live disconnected check 2026-12-29 |
| Truthful model selection in execution (chat preflight; Chat Test/Test Prompt/readiness against selected registry model; agent registry/override pinning vs recorded fallback; reviewer model resolution/preflight; coding session validation against live OpenCode list) | **Tested** (fixtures + live OpenCode free agent execution and honest disconnected probes) | `test/model-selection.test.ts`, `test/review.test.ts`; provider test/infer/readiness accept `modelRegistryId` and validate ownership/enabled; shared agent resolver precedence override > registry > provider default used by display, execution and reviewer resolution; task review preflights exact reviewer model before inference; Coding Agent offers only live-listed models (`getCodingOptions` + server-side revalidation on session create); either execution fallback recorded in task history; Agents UI shows model source/readiness |
| OpenCode Coding Agent session workflow (create, prompt, tools, diffs, tests, outcome) | **Tested** | Automated fake OpenCode v2 tests + live verification with OpenCode v2.7.0 and free model `opencode/deepseek-v4.1-flash-free` |
| Manual coding-task review (`POST /api/coding/sessions/:id/checks`, `/model-review`): changed-files snapshot + deterministic test/typecheck/lint runs + explicit independent model review | **Tested** (fixtures + real disposable project scripts + live OpenCode free/checks) / **Unverified** (rendered UI) | `test/review.test.ts`: real failing/passing `npm run test` child processes on a disposable project, diff snapshot, persisted review state, no reviewer configured message, explicit-only model call, exact reviewer request model, reviewer-agent override resolution, evidence validation, failed-check contradiction rejection, reviewer readiness preflight, cost/usage recording, stale-review reset after re-check; UI source checks only |
| Coding Agent permission handling (approve once, reject, `always` refused, workspace isolation, credential non-exposure) | **Tested** | `test/coding.test.ts`, `test/orchestration.test.ts`; live approve/reject checks, 403 outside `WORKSPACE_ROOTS`, password-absence checks |
| Coding Agent cancellation and concurrency limit | **Tested** | `test/coding.test.ts`, `test/orchestration.test.ts`; live interrupt returned `{interrupted:true}` |
| Coding Agent session persistence and resume across restart | **Tested** | Live: stopped/restarted temp server, session detail survived, follow-up prompt returned `RESUMED`; store tests |
| Persistent task lifecycle (`PENDING→ACTIVE→REVIEW→COMPLETED\|FAILED`) + history | **Tested** | `test/workspace.test.ts`, `test/orchestration.test.ts` |
| Coding session list reconciliation (stale stored status vs OpenCode) | **Tested** | `test/security.test.ts`: stale `running` becomes `completed`/`interrupted` from OpenCode outcome/404; still-active sessions stay `running` |
| Unified integration registry (MCP/OpenCode/local executable/service/remote API/plugin) with lifecycle state, free test checks and honest execution availability | **Tested** | `test/multi-agent.test.ts` (OpenCode test, disabled blocks coding, executable discovery, remote endpoint, disabled makes no request, provider-backed check, validation, secret non-exposure) + `test/integrations.test.ts` (enabled/disabled switch persists across SQLite restart, disabled OpenCode blocks status/workspaces/options/models/sessions/task execute with zero OpenCode requests, re-enable resets state, non-OpenCode kinds report `executionSupported:false`/`executionAvailable:false` with no tool adapter; execution chip/line in Integrations/dashboard UI source-checked) |
| Agent profiles (purpose, instructions, runtime, model, tool permissions, project/memory scope, budgets, verification policy, concurrency) + persistence | **Tested** | `test/multi-agent.test.ts`: CRUD/validation, tool-policy intersection, memory scope narrowing, reopen persistence. Execution effects verified in `test/agent-profile-execution.test.ts` (fixture: prompt instructions, session deny rules, pinned model, per-agent `maxConcurrency` enforcement) and live against real OpenCode with a disposable profile (2026-12-29, $0 free model). Verification policy assignment and permission labels are stored/descriptive only — labelled unavailable in the UI, not executed |
| Controlled parent-child task tree: explicit delegation, handoff, results, dependencies, depth limits, budget/context inheritance | **Tested** | `test/multi-agent.test.ts`; live workflow with OpenCode v2.7.0 (3 agents, 3 sessions, all completed) |
| Cancellation and failure propagation across task trees | **Tested** | `test/multi-agent.test.ts`: parent failure and dependency failure mark descendants failed; cancel interrupts session and cancels descendants |
| Restart reconciliation of active tasks + interrupted-task recovery UI | **Tested** (reconciliation) / **Planned** (UI recovery actions) | `test/multi-agent.test.js`: stale ACTIVE task with interrupted session reconciled to FAILED and child propagated; dedicated recovery UI planned |
| Orchestration registries (providers, models, runtimes, tools/plugins/MCP, verification policies, routing rules) | **Tested** | `test/orchestration.test.ts`, `test/model-management.test.ts`; browser UI supports provider/model/runtime/tool/policy add, enable/disable, connection checks and routing preview |
| Model/provider enable-disable enforcement | **Tested** | `test/orchestration.test.ts`, `test/model-management.test.ts` (HTTP 400 on disabled) |
| Model registry profiles (capabilities, limits, tool/structured support, pricing/currency/source, observed metrics, verification state) | **Tested** | `test/model-management.test.ts`: CRUD, unknown stays null, observations from usage/errors, verified `chat` after real reply, persistence across reopen |
| Intelligent routing engine (manual, low-cost, low-latency, local-only, privacy, capability/context gates, fallback, escalation, explanations) | **Tested** | `src/routing.ts`; `test/model-management.test.ts` pure + API tests, including `/api/chat` `routeTaskType`. Coding latency recorded since 2026-12-30 (`test/coding-latency.test.ts`): terminal coding usage carries wall-clock latency from prompt start (`runStartedAt`, reset per prompt) to observed completion plus derived throughput; legacy sessions without a start stay missing. Advisory recommendations (`appliesAutomatically: false`, ≥3 measured outcomes) are surfaced in the Projects new-task form hint as well as Settings preview — never auto-applied |
| Image input in Chat (attachment gated on declared `supportsImageInput`, transient, provenance-only storage) | **Tested** (fake upstreams) | `test/image-input.test.ts`: OpenAI `image_url` + Anthropic base64 blocks, unknown/false support rejected with zero provider calls, privacy-blocked destination, disconnected/failed errors; audio/video input **Planned** follow-up (no fields, no claims) |
| Spending limit against recorded usage + per-task limits | **Tested** | `test/orchestration.test.ts`, `test/model-management.test.ts` (HTTP 402) |
| Concurrent budget enforcement (pending in-flight reservations, reconciliation with reported usage, unknown-pricing policy) | **Tested** | `test/model-management.test.ts`: two concurrent $0.01 reservations under $0.015 limit → one 200, one 402; per-task limit; unknown pricing blocked while limit active; unknown-cost history blocks enforcement until cleared; reservation released after completion. Tree-aggregated since 2026-12-30 (`test/resource-governance.test.ts`): per-task recorded usage + in-flight reservations aggregate over the whole task tree under the root ancestor, so a parent allowance is shared across siblings (reviewer spend attributed to the project task); execution failures carry typed classes from `src/failure.ts` (only `transient_provider` auto-retries) and the poll loop interrupts no-progress stalls (`waiting_approval` exempt) |
| Scoped memory storage, project isolation, visibility filter for local/remote targets | **Tested** | `test/store.test.ts`, `test/orchestration.test.ts`, `test/foundation.test.ts` |
| Memory provenance display, selective ranked retrieval, context budgets, selection audit UI | **Tested** | Source/date/scope shown per note; relevance-ranked retrieval (project/private notes need task-text overlap, global always available; budget + access gates unchanged); stale (>90d) and conflicting-title flags computed on read; selection recorded in task history with model destination; `test/memory-trust.test.ts`, `test/memory-workflow.test.ts`. Epistemic kind + derivation since 2026-12-30 (`test/context-memory-integrity.test.ts`): optional `kind` (`user_statement|external_fact|agent_observation|task_outcome|summary|hypothesis|procedure`, null = unspecified/legacy, never inferred) and `derivedFrom` provenance, validated on create/PATCH, preserved through export/import, stamped `task_outcome` on proposals, and labelled in model-facing context (hypotheses marked unconfirmed; derived notes marked not-independent-corroboration). Context bounding: parent result/handoff insertions capped at 4000 chars with visible truncation markers (`boundContextSection`); chat history sent to models bounded by declared context limit (default 200k chars) preserving system+first-user+recent turns with an explicit omission marker, saved conversation untouched |
| Agent-proposed memory updates (task-outcome proposals, never silently active) | **Tested** | `status: proposed` memories excluded from retrieval/Chat until approved in Memory view; credential-like content refused on create/edit/propose; deduped per task outcome |
| Verification policies + remote-review consent validation | **Tested** | `test/orchestration.test.ts` |
| Manual task review (deterministic checks + explicit model review) | **Tested** | `test/review.test.ts`, `test/task-review.test.ts`, `test/verification-integrity.test.ts`; `src/review.ts`; enabled policy with reviewer model/agent selects the reviewer; no automatic/paid calls. Completion integrity (2026-12-30): the PATCH completion gate evaluates the *stored* contract (same-request contract change + COMPLETED is rejected; two-step user corrections preserved), re-establishes diff freshness live at final acceptance (stale/unavailable blocks), and requires assigned-policy reviewer verdicts bound by `taskContractFingerprint` to the current contract+policy (shared `reviewerGateOutcome` with the work-stages summary); delayed reviews superseded by newer evidence are discarded (409), never saved over it; create-as-COMPLETED cannot bypass checks/clarification/assigned reviewer; memory proposals are created only on a completion transition, not from an unverified REVIEW park |
| Automatic verification execution / `POST /api/verify` / automatic triggers | **Planned** | Milestone 4; not implemented (manual Coding Agent review exists) |
| Task routing resolution (`/api/routing/resolve`) | **Tested** | `test/orchestration.test.ts`; automatic dispatch is Planned |
| Automatic task routing / dispatch | **Planned** | Manual task-tree execution implemented; routing-rule-driven dispatch is planned |
| MCP runtime execution (stdio) | **Tested** (fixture server) | `src/mcp.ts` stdio JSON-RPC client: real initialize/tools/list handshake in Test, permission-gated `POST /api/integrations/:id/call` with timeout/kill; `test/mcp-integration.test.ts` | Plugin runtime execution remains **Planned** (no adapter) |
| Controlled multi-agent execution and explicit delegation | **Tested** | `test/multi-agent.test.ts` with deterministic fake OpenCode; live workflow with OpenCode v2.7.0 free model (Lead → Coder → Reviewer) |
| Unrestricted autonomous agent hierarchies / recursive spawning | **Planned** (intentionally not implemented) | Hard depth limit (`maxDelegationDepth` default 2), explicit delegation only |
| Untrusted external content boundaries (server-enforced permissions, one-time approvals, escaped UI output) | **Tested** | `test/coding.test.ts`, `test/orchestration.test.ts`; prompt-injection wrappers for future verification/plugin/tool loops are Planned |
| Loopback-only binding guard, Host allowlist, Origin/Sec-Fetch-Site rejection, security headers | **Tested** | `test/security.test.ts`: `createApp` refuses non-loopback HOST without `ALLOW_NON_LOOPBACK=true`; non-loopback Host and cross-origin/cross-site mutating requests return 403; `nosniff`/`DENY`/`no-referrer` headers |
| Optional server authentication for `/api/*` (`ZENAGENTIC_AUTH_TOKEN`) | **Tested** | `test/security.test.ts`: 401 without/wrong token, Bearer and `X-ZenAgentic-Token` accepted, static UI still loads; UI prompts and sends token. Single-user token only (no multi-user accounts/roles) |
| Workspace symlink isolation, outside-path approval blocking and static file containment | **Tested** + live OpenCode boundary checks | `test/security.test.ts`: realpath canonicalisation, workspace selection symlink escape → 403, **workspace containing escaping symlink rejected** (403), internal symlinks allowed, static symlink escape → 403, encoded traversal blocked. `test/coding.test.ts`: `assessPermission(..., workspace)` blocks outside-path shell/`..`/symlink/external-directory requests; permission `once` reply returns 403 without reaching OpenCode; reject reaches OpenCode and records tool error; live disposable-project trace confirmed inside read/shell allowed, outside read denied, symlink escape found and closed, denied approvals left files unchanged |
| Windows 11 live operation | **Unverified** | No live Windows run yet; Windows CI jobs ran once (run 52520150723 on `070988a`) and failed — see CI row |
| GitHub Actions CI (Ubuntu + Windows, Node 22/24/26) | **Blocked** | Workflow `.github/workflows/ci.yml`; run **52520150723** on pushed `070988a` failed 5/6 jobs (only Ubuntu+Node 26 passed): Node 22/24 test discovery (`node --test dist/test` → Cannot find module; fixed locally by `scripts/run-tests.mjs`, unpushed) and 3 Windows-26 test failures (coding 400≠403, schema EPERM cleanup, platform XDG dirs). Green CI blocked on push approval + those Windows fixes |
| Test-only fake OpenAI-compatible / OpenCode upstreams | **Simulated** | Used only in `test/*.test.ts`; never exposed as production functionality |
| Local inference provider support (Ollama built-in, llama.cpp-compatible/OpenAI-compatible endpoints, custom self-hosted/rented GPU endpoints) | **Tested** (adapter contract with fakes) / **Unverified** (real local model on Windows) | `test/providers.test.ts`, `test/model-management.test.ts`, `test/benchmark.test.ts`; no local model server is running in this environment |
| Explicit local-only / privacy-restricted chat and task flags blocking cloud providers and remote OpenCode models | **Tested** | `test/benchmark.test.ts` (cloud provider blocked before request, local route succeeds, task flag inherited) and `test/multi-agent.test.ts` (local-only task blocked before OpenCode session creation) |
| Local inference benchmark framework (`npm run benchmark`) | **Tested** (framework with deterministic fake server) / **Blocked** (real local model benchmark on Windows) | `test/benchmark.test.ts`: loadMs, TTFT streaming, fallback non-streaming, latency, tokens/sec, quality scoring, retries/timeouts, concurrency cap, loopback guard, peak memory/CPU when available, energy unavailable, no API key in report. Real measurements require a running local model endpoint/hardware |
| Windows CI (Ubuntu + Windows, Node 22/24/26) | **Blocked** | Workflow `.github/workflows/ci.yml`; run 52520150723 (on `070988a`) failed Windows jobs (22/24 discovery — fixed locally, unpushed; 26 ran with 3 test failures — since addressed in code/tests: DB-handle leak on schema-guard throw, POSIX-path assertions, `/tmp` literal; still unverified on Windows). Latest local commits not pushed yet. Physical Windows 11 runtime remains **Unverified**; handoff guide in `docs/WINDOWS.md` |
| Calendar integrations, real memory-relationship graph | **Planned** | Milestone 5; not implemented |
| Remote worker protocol: registration (admin-created or enrolment-token pending→approved), per-worker hashed tokens, revocation, capability-scoped leasing, heartbeat/latency, persistent events, cancellation, timeouts, result/evidence as untrusted data | **Tested** (local) | `src/worker.ts`, `src/worker-cli.ts` (`npm run worker`), `test/distributed.test.ts` incl. spawned CLI process over loopback; real network deployment **Blocked** on user infrastructure |
| Distributed reliability: idempotent submission, lease expiry, `uncertain` outcomes with explicit bounded requeue (never silent rerun), disconnect recovery, preserved evidence | **Tested** (local) | `test/distributed.test.ts` with shortened real lease; simulated conditions only |
| Private-remote inference location classes (`local`/`private-remote`/`public-cloud`), privacy-aware routing incl. explicit `allowPrivateRemote`, provider readiness with measured latency | **Tested** (adapter/routing) / fake upstreams | `effectiveLocationClass` in `src/store.ts`, `src/routing.ts`, `GET /api/providers/:id/readiness`; real GPU endpoint **Blocked** on user hardware |
| Tailscale/private-network profile, Hostinger VPS orchestration profile | **Planned** (documented) | `docs/DISTRIBUTED.md`; no infrastructure provisioned, no firewall/public-exposure changes |
| Devices & Remote Execution Mission Control view (workers, tasks, placement, revocation, reconciliation) | **Unverified** (rendering) / **Tested** (backing APIs) | Implemented in `public/app.js`; DOM/static checks only, no browser automation |

## 2. Runtime and module map

```
Browser (public/index.html, styles.css, app.js)
   │  same-origin JSON API
   ▼
ZenAgentic server (src/server.ts, node:http, default 127.0.0.1:3000)
   ├── config.ts       .env loader, provider definitions, workspace roots, MODEL_PRICING
   ├── pricing.ts     MODEL_PRICING parser, model price resolution, reservation estimate, USD cost estimator
   ├── providers.ts   Backend registry: openai-compatible + anthropic (chat + check, bounded retries)
   ├── routing.ts     Deterministic eligibility/strategy routing engine (no AI call)
   ├── budget.ts      In-flight budget reservations + spending-limit checks
   ├── orchestrator.ts Agent-chain tool-policy intersection, scoped memory selection, delegated prompt builder
   ├── benchmark.ts   Local inference benchmark runner (load/warm-up, TTFT, latency, tokens/sec, memory/CPU, fixed-task quality)
   ├── benchmark-cli.ts `npm run benchmark` CLI
   ├── version.ts     Application version constant
   ├── store.ts       SQLite persistence (node:sqlite): workspace, conversations, coding sessions, registries, usage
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
| `src/review.ts` | Deterministic task-review checks (fixed `npm run test/typecheck/lint` allowlist, no shell, bounded timeout/output), review prompt construction, strict evidence-validating response parser | Implemented & tested (`test/review.test.ts`) |
| `src/routing.ts` | Pure deterministic routing: gates (enabled, provider availability/live status, privacy/local-only, declared capabilities, context limit, budget) before cost/latency optimisation; manual/low_cost/low_latency/local_only/privacy_restricted strategies; fallbacks; escalation recommendations; per-candidate explanations; opt-in recorded-evidence tier (`useEvidence`, ≥3 measured outcomes, pass-rate ranked — advisory recommendations endpoint never changes defaults) | Implemented & tested (`test/model-management.test.ts`, `test/routing-evidence.test.ts`) |
| `src/budget.ts` | `BudgetTracker` in-flight reservations + `checkBudgetOrThrow` aggregate/per-task limits, pending spend, unknown-pricing blocking | Implemented & tested |
| `src/opencode.ts` | Discover running OpenCode service via env or `service.json`/`service-*.json`; Basic auth `opencode:<password>` in memory only; typed wrapper for OpenCode v2 API; `CODING_PERMISSIONS`; permission risk assessment; never starts/restarts OpenCode | Implemented (tested with OpenCode v2.7.0) |
| `src/platform.ts` | Lightweight platform adapter: Termux / proot / Windows / Linux / macOS detection and cross-platform OpenCode state directory candidates (`XDG_STATE_HOME`, `~/.local/state/opencode`, `%LOCALAPPDATA%`, `%APPDATA%`) | Implemented & tested |
| `src/security.ts` | Lightweight HTTP security adapter: loopback Host allowlist, Origin/Sec-Fetch-Site checks, optional constant-time bearer-token auth, security headers; worker-auth paths exempt from the single-user token (per-worker auth in server) | Implemented & tested (`test/security.test.ts`, `test/distributed.test.ts`) |
| `src/worker.ts` | Reference remote worker: per-worker-token client, heartbeat/lease/events/result protocol, scoped filesystem tasks, worker-local inference, bounded-backoff loop | Implemented & tested locally (`test/distributed.test.ts`) |
| `src/mcp.ts` | MCP stdio client: shell-free spawn of the configured command, initialize/tools/list/tools/call JSON-RPC, per-request timeouts with child kill | Implemented & tested (`test/mcp-integration.test.ts`, fixture server) |
| `src/worker-cli.ts` | Standalone worker process (`npm run worker`) configured purely by worker-machine env vars | Implemented & tested (spawned process) |
| `src/store.ts` | SQLite schema, migrations, conversation + workspace CRUD, registries, usage/cost/error records, export/backup | Implemented |
| `src/server.ts` | HTTP server, static file serving with traversal guard, JSON API, validation, orchestration enforcement | Implemented |

## 3. The six registries

All registries are persisted in SQLite and exported by `GET /api/registry` (no secrets). They are deliberately separate:

### 3.1 Provider and inference endpoint registry (`provider_configs`)
- Fields: `id`, `label`, `kind` (`openai-compatible` | `anthropic`), `category` (`local` | `cloud`), `base_url`, `model` (default), `requires_api_key`, `enabled`, `description`, `api_key_env`, `runtime_id`, `is_builtin`, timestamps.
- Built-in providers: `local-qwen`, `ollama`, `deepseek`, `openai`, `claude`.
- Custom providers (self-hosted/rented GPU, LAN, extra cloud endpoints) can be created via `POST /api/registry/providers`; their non-secret configuration persists. API keys are **never stored** — only the environment variable name (`api_key_env`) is stored; `GET /api/providers` returns `hasApiKey`/`available` booleans only.
- Built-in providers are synced from config on startup; the `enabled` flag survives restarts (`ON CONFLICT` deliberately does not reset it). Built-ins can be toggled but not deleted; custom providers can be updated/deleted when no model profiles reference them.
- API: `GET /api/providers`, `GET/POST /api/registry/providers`, `PATCH/DELETE /api/registry/providers/:id`, `GET /api/registry`.

### 3.2 Model registry (`models`)
- One row per individually controllable model; multiple models per provider are allowed.
- Fields: `id`, `provider_id`, `model_id`, `label`, `enabled`, `capabilities` JSON (declared), `verified_capabilities` JSON (only set from real verification, e.g. `chat: true` after a successful reply), `last_verified_at`, `settings` JSON, `tags` JSON (`open-weight`, `abliterated`, `frontier`, `local`, `cloud`, …), `context_limit`, `output_limit`, `supports_tools`, `supports_structured_output` (nullable = explicitly unknown), `input_price_per_1m`, `output_price_per_1m`, `pricing_currency`, `pricing_source`, `runtime_id`, timestamps.
- Built-in models are seeded from provider config with deterministic IDs `<providerId>:<modelId>` and `INSERT OR IGNORE` so user enable/disable choices and edits survive restarts. Unknown limits, capabilities, prices and measurements remain `null`/empty and are never inferred from model names.
- Observed metrics (`getModelObservations`) are computed from real `usage_events` / `error_records`: requests, failures, average latency ms, average throughput tok/s, estimated/reported/total cost, unknown-cost request count.
- Disabling a model blocks new `/api/chat`, `/api/chat routeTaskType` and `/api/providers/:id/infer` calls for that provider/model and marks it ineligible in routing.
- API: `GET/POST /api/registry/models`, `GET/PATCH/DELETE /api/registry/models/:id`, `GET /api/models`, `GET /api/models/:id`, `POST /api/models/:id/check` (free connection check only).

### 3.3 Deployment location / execution runtime registry (`runtimes`)
- Fields: `id`, `name`, `kind` (`local` | `lan` | `cloud-api` | `self-hosted-gpu` | `opencode`), `address`, `enabled`, `notes`, timestamps.
- Seeded: `runtime-local` (this device/OpenAI-compatible), `runtime-opencode` (discovered OpenCode service), `runtime-cloud` (hosted APIs).
- Models may reference a runtime; provider records also carry a runtime link. Custom self-hosted GPU/VPS endpoints can be registered now; actual remote deployment provisioning is out of scope.
- API: `GET/POST /api/registry/runtimes`, `PATCH/DELETE /api/registry/runtimes/:id`.

### 3.4 Agents, roles and orchestration policies (`agents`, `routing_rules`, `orchestration_settings`)
- Existing `agents` table: name, role (`planner` | `builder` | `researcher` | `reviewer`), description, `provider_id`, `model` override, permissions, timestamps. Four default roles are seeded once. This is per-agent model selection today (provider + optional model override; effective model shown in UI).
- `routing_rules`: `task_type` (seeded `planning`, `coding`, `research`, `review`) → optional `agent_id`, optional `model_registry_id`, `strategy` (`manual` | `low_cost` | `low_latency` | `local_only` | `privacy_restricted`), `requirements` JSON (`needsTools`, `needsStructuredOutput`, `minContextTokens`, `localOnly`, `privacyRestricted`), `fallback_model_ids` JSON, `enabled`, notes. API: `GET/POST /api/registry/routing-rules`, `PATCH/DELETE /api/registry/routing-rules/:id`, plus `GET /api/routing/resolve?taskType=...` (simple config resolution) and `POST/GET /api/routing/select` (full deterministic selection with explanations). When multiple enabled rules share a task type, the most recently updated one wins.
- `orchestration_settings` (single `default` row): `max_parallel_sessions` (1–32, default 1), `default_timeout_ms` (100–86,400,000, default 120000), `spending_limit_usd` (nullable), `per_task_spending_limit_usd` (nullable). API: `GET/PATCH /api/registry/orchestration`.
- **Agent execution** (autonomous agents, delegation) remains **planned**; definitions are real stored data, not running processes.

### 3.5 Tools, plugins and MCP integrations (`tools`)
- Fields: `id`, `name`, `kind` (`builtin` | `plugin` | `mcp`), `enabled`, `permissions` JSON, `config` JSON, `description`, timestamps.
- Seeded built-ins mirror the OpenCode coding ruleset: read/glob/grep (allow), edit/shell/webfetch/websearch (ask), subagent/browser/skill/question/execute/generate_image (disabled, deny).
- Each entry has its own enabled state, permissions and configuration. API: `GET/POST /api/registry/tools`, `PATCH/DELETE /api/registry/tools/:id`.
- Effective coding permissions: `CODING_PERMISSIONS` baseline plus an appended rule for each built-in whose enabled state/effect differs (last-match-wins in OpenCode), so toggling a built-in off adds `{ action: name, resource: "*", effect: "deny" }` to new coding sessions.
- Plugin/MCP registry entries are persisted configuration only; there is no plugin runtime execution yet.

### 3.0 Agent profiles (`agents`)
Each persistent agent profile (`/api/agents`) can independently configure:
- `name`, `role` (`planner`/`builder`/`researcher`/`reviewer`), `purpose`, `description`, `instructions`
- `providerId`, `model`, `modelRegistryId` (registered model assignment; validated)
- `runtimeId` (execution runtime; defaults to `runtime-opencode` in orchestration)
- `toolPermissions` JSON (`toolName: "allow" | "ask" | "deny"`) — can only narrow the global tool registry and ancestor agents; never widen
- `permissions` labels (legacy descriptive labels)
- `projectIds` JSON (allowed projects for project context; empty = any), `memoryAccess` (`none` | `project` | `all`, default `project`)
- `contextBudget` (tokens, approx. chars × 4), `spendingLimitUsd`, `maxConcurrency`, `verificationPolicyId`

Effective orchestration applies the most restrictive policy across the root→task agent chain: tool effects, memory access, project scope and context budget. Changes persist in SQLite across restarts.

### 3.6 Verification models and review policies (`verification_policies`)
- Fields: `id`, `name`, `enabled`, `trigger` (`on_request` | `on_code_change` | `always`), `model_registry_id`, `reviewer_agent_id`, `evidence_required`, `allow_remote_review`, `timeout_ms`, `notes`, timestamps.
- Seeded default policy `verify-default` is **disabled** and requires no model. Verification is optional and does not require a frontier model.
- Remote reviewer guard: selecting a cloud/remote model for review is rejected unless `allowRemoteReview: true` is explicitly set.
- API: `GET/POST /api/registry/verification-policies`, `PATCH/DELETE /api/registry/verification-policies/:id`.
- **Manual review (implemented):** Coding Agent (`POST /api/coding/sessions/:id/checks` then `/model-review`) runs available deterministic `test`/`typecheck`/`lint` npm scripts first without a shell/timeout bounded, snapshots the changed-files diff, and only then allows an explicit model review request. The reviewer is the first enabled policy with a reviewer model (or reviewer agent model); no enabled policy means the UI says plainly that no reviewer is configured. Model review is a pure chat call (no tools/file edits), wrapped untrusted diff/check evidence, must return JSON issues each with specific evidence, and is rejected if it omits evidence or claims tests passed while deterministic checks failed. Paid/remote calls require explicit click + `allowRemoteReview`; usage is recorded (`source: review`). Review state persists in `coding_sessions.review_json` (schema v5).
- **Completion integrity (2026-12-30):** one stored-contract rule governs every completion path. PATCH→COMPLETED rejects a request that changes contract-bearing fields (`successChecks`, `successCondition`, `agentId`) in the same request (400 `completion_blocked`; legitimate corrections apply first as recorded `user_corrected` events, then complete under the new contract). Where completion relies on recorded evidence (stated checks verified and/or an assigned reviewer pass), the gate re-fetches the live OpenCode diff and requires an exact snapshot match at final acceptance — stale mismatches and unavailable OpenCode both block, they never pass silently. Task reviewer verdicts carry `taskContractFingerprint` (SHA-256 of goal + success condition + checks + policy id, computed in `performSessionModelReview`); the gate and the work-stages summary share `reviewerGateOutcome`, so a verdict from another policy, an unbound legacy/direct-session verdict, or a verdict predating a contract edit does not satisfy an assigned reviewer (`test/verification-integrity.test.ts`). While a review call is in flight, re-run checks / a newer review / artifact drift supersede it: its result is discarded with 409 and never overwrites newer stored evidence (usage/cost already spent is still recorded). Create-as-COMPLETED is likewise blocked with stated checks, a merely-proposed clarification, or an enabled assigned reviewer policy. `completeTaskSafely` no longer proposes a memory from a parked REVIEW (unverified) result; outcome-memory proposals happen only on a completion transition, with the current verification state shown in the work-stages improvement summary.
- **Still planned:** automatic verification triggers (`always`/`on_code_change`) and `POST /api/verify` writer–checker execution for arbitrary tasks.

### 3.7 Unified integration registry (`integrations`)
Persistent registry for MCP servers/tools, OpenCode, local executables and services, remote APIs, plugins and future custom adapters (`/api/integrations`, `/api/integrations/:id`, `/api/integrations/:id/test`):
- Identity and connection settings: `id`, `name`, `kind` (`mcp` | `opencode` | `local-executable` | `service` | `remote-api` | `plugin` | `custom`), `transport`, `endpoint`, `command`, `authType`, `authEnv` (environment variable name only; values are never stored or returned), `capabilities` JSON, `permissions` JSON, `config` JSON.
- Lifecycle flags: `installed`, `configured`, `enabled`; plus persisted last check results `lastState`, `lastMessage`, `lastCheckedAt`.
- Test endpoint distinguishes all requested states in its `status` object: `installed`, `configured`, `enabled`, `connected`, `authenticated`, `available`, `failed`, `state`, `message`, `checkedAt`.
  - `opencode` / `opencode-service`: discovers the existing loopback OpenCode service and calls `/api/info`; never starts/restarts it; uses no credentials beyond the runtime registration file already documented in `docs/INTEGRATIONS.md`.
  - `local-executable` / stdio-style MCP with `command`: locates the executable (`findExecutable`, cross-platform PATH) without executing it.
  - `remote-api`/`plugin`/`custom` with `config.providerId`: uses the provider connection check (`GET /models` or `/v1/models`; never inference).
  - `mcp`/`service`/`remote-api` with `endpoint`: performs a 3-second HTTP GET (optional `Authorization: Bearer` resolved from `authEnv` at runtime) and maps HTTP/network results to connected/authenticated/available/failed.
  - Disabled integrations return `state: "disabled"` and no check/request is made. Disabling the `opencode` integration blocks Coding Agent status/workspaces/options/models/new sessions/task execution and orchestration actions (`400 OpenCode integration is disabled`), with zero OpenCode requests, and the disabled state persists across restart. Integration views expose `executionSupported`/`executionAvailable`/`executionStatus`/`executionMessage`; non-OpenCode kinds are explicitly unavailable for tool execution (configuration/discovery/test only).
- Runtime execution through integration protocols: only OpenCode is executed today (via the documented OpenCode HTTP API). MCP/plugin/local-executable entries are discovery/configuration records only until their adapters are implemented.

### 3.8 Distributed execution: workers, remote tasks and location classes

Full protocol and deployment profiles: [docs/DISTRIBUTED.md](docs/DISTRIBUTED.md).

- **Workers** (`workers` table, `/api/workers*`): identity, status (`pending|active|revoked`), SHA-256 token hash (token shown once, never exported), advertised capabilities (fixed task kinds), tool permissions, advertised workspace roots, authorised data classes, advertised private-network info (informational only), concurrency cap, last-seen + measured heartbeat latency, self-reported resources. Registration is admin-created (active) or enrolment-token self-registration (pending until admin approval). Heartbeats cannot change capabilities — workers cannot expand their own permissions.
- **Remote tasks** (`remote_tasks` + `remote_task_events`, `/api/remote-tasks*`): persistent IDs, optional idempotency key (unique), kind (`echo|workspace-list|workspace-read|inference`), explicit worker assignment or capability pool, linked project task, timeout, attempt bounds, lease owner/expiry, cancel-request flag, untrusted result/evidence/usage, estimated cost reservation. Lifecycle: `queued → leased → running → completed|failed|cancelled|timed_out`, plus `uncertain`.
- **Reliability invariants:** lease expiry before a start event safely requeues; expiry after start yields `uncertain` and is **never silently rerun** — only explicit operator requeue (bounded by `maxAttempts`, audited) or mark-failed resolves it. Cancellation propagates via a persisted flag the worker polls. Reconciliation runs on worker/task/dashboard reads; evidence survives worker loss and JSON export (workers themselves are excluded from exports and re-register).
- **Reference worker** (`src/worker.ts`, `npm run worker`): same-process library + standalone CLI process. Executes only the fixed kinds, filesystem confined to its configured roots (secret basenames and symlink escapes refused), inference via its own endpoint/key. Arbitrary remote shell is intentionally not a control mechanism.
- **Location classes:** `effectiveLocationClass(provider, runtime)` in `src/store.ts` — explicit provider override, else `lan`/`self-hosted-gpu` runtime ⇒ `private-remote`, else category (`local` ⇒ local, otherwise public-cloud). Routing and chat privacy gates use it; `localOnly`/`privacyRestricted` admit only `local`, `allowPrivateRemote` additionally admits `private-remote`.
- **Privacy gates for remote tasks:** linked local-only/privacy-restricted project tasks are rejected; `containsPrivateData` requires explicit `allowRemoteData` plus a worker authorised for `private-project`; both are re-checked at lease time.
- **Budget:** submission reserves `estimatedCostUsd` in the shared `BudgetTracker` (402 semantics identical to chat); worker-reported usage is recorded under source `remote-worker` and treated as untrusted self-report.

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

## 4a. Task lifecycle, runtime reconciliation and interrupted-task recovery

There are two separate concepts that must never be conflated:

1. **Persistent task state** (`tasks.status` in SQLite), for project work:
   `PENDING → ACTIVE → REVIEW → COMPLETED` or `FAILED`.
   Allowed transitions are enforced in `ConversationStore.updateTask` / `src/store.ts`; every transition is recorded as a `task_events` history row.
2. **Actual process/runtime activity**, which belongs to an execution backend (currently OpenCode sessions):
   `starting | running | waiting_approval | completed | failed | interrupted | idle`, derived from OpenCode's active-session map and last idle outcome. A stored `ACTIVE` task does **not** prove a process is running, and an idle session does not automatically complete a task.

**Reconciliation requirements (partially implemented 2026-12-29 — coding-session restart truth, missing-session inspection, real follow-up resume, cancelled-session persistence; task-level recovery UI actions remain planned):**
- On every poll/restart, reconcile stored execution records against the backend's active map and latest session state rather than trusting a persisted "running" flag.
- When ZenAgentic restarts while a coding session is running, the UI must show the truth: either still `running` (if OpenCode reports it active), a terminal outcome, or `unknown/interrupted` requiring attention. Never display stale activity as live.
- Interrupted or orphaned tasks must be recoverable: an interrupted session leaves the task in its last verified state with an explicit recovery action (retry/resume, mark failed, or return to pending), never silently marked completed.
- Task activity UI and Inbox events must come from persisted task transitions and real backend events.
- The Coding Agent concurrency limit must count actual active sessions in the backend (already implemented for creation) and future multi-agent scheduling must do the same.

### 4b. Controlled task-tree orchestration (implemented foundation)

The server provides bounded, deterministic parent→child execution via `POST /api/tasks/:id/execute` (plus explicit delegation via `POST /api/tasks/:id/delegate` or `POST /api/tasks` with `parentTaskId`):

- **Task fields added:** `parentTaskId`, `workspace` (validated/canonicalised), `handoff`, `result`, `resultData` JSON, `error`, `executionSessionId` (OpenCode session), `startedAt`, `completedAt`, `cancelled`, `budgetLimitUsd`, `contextBudget`, `depth`; dependencies are stored in `task_dependencies` (cycle-checked).
- **Delegation inheritance:** child inherits parent project/workspace when omitted; child `budgetLimitUsd` and `contextBudget` cannot exceed the parent's (omitted = inherit); `localOnly`/`privacyRestricted` flags are inherited and cannot be cleared by children; global `maxDelegationDepth` (default 2) prevents recursive spawning; tool policy is the most restrictive intersection across the root→task agent chain; memory access/project scope/context budget are similarly narrowed along the chain. `executeTaskNode` blocks remote/cloud OpenCode models for local-only/privacy-restricted tasks before creating a session.
- **Execution flow per task:** resolve agent → compute effective tool policy → resolve runtime (OpenCode supported) → select model (must match configured OpenCode provider/model, or deterministic free/default fallback when unspecified) → select scoped memory and build delegated prompt (parent result + handoff + authorised memory, all marked untrusted data) → create OpenCode session with the computed permission ruleset → wait while polling (approvals handled through the existing permission UI; cancellation and timeouts interrupt the session) → persist result/resultData and task history.
- **Graph rules:** a task runs only when its parent is `COMPLETED` and all `dependsOn` tasks are `COMPLETED`; a failed parent or dependency marks descendants `FAILED` with `blocked_by_parent_failure` / `blocked_by_dependency_failure` events; cancellation (`POST /api/tasks/:id/cancel`) interrupts active OpenCode sessions and marks the task + descendants `FAILED` with `cancelled: true`. `POST /api/tasks/:id/retry` resets a failed task tree back to `PENDING` (completed tasks are rejected with 400; active tasks with 409).
- **Concurrency:** tasks inside one tree run sequentially; separate task trees are limited by `maxParallelSessions` (HTTP 429). Agents may configure `maxConcurrency` for future schedulers.
- **Restart reconciliation:** `GET /api/tasks` / `GET /api/tasks/:id` reconcile `ACTIVE` tasks that have an `executionSessionId` against OpenCode's active map and outcome: still-active stays `ACTIVE`; completed becomes `COMPLETED`; interrupted/failed/missing becomes `FAILED` with a `reconciled_interrupted` event and failure propagation.
- **Not implemented:** recursive/automatic agent spawning (explicit delegation only), parallel execution inside one tree, automatic verification, and MCP/plugin adapters. These remain planned.

## 5. Parallel execution, cancellation, timeouts and isolation

- **Isolated workspaces**: every coding session is created at `location.directory` (validated existing directory; optional `WORKSPACE_ROOTS` allowlist). OpenCode session ruleset denies `external_directory`.
- **Concurrency limit**: creating a coding session counts ZenAgentic sessions that are currently active in the OpenCode service and rejects with HTTP 429 when `activeCount >= max_parallel_sessions`.
- **Cancellation**: `POST /api/coding/sessions/:id/interrupt` calls OpenCode `session.interrupt`; leftover pending permissions are rejected as a fallback. Verified live against OpenCode v2.7.0 (`interrupted: true`, run ended immediately).
- **Timeouts**: each coding session stores `timeout_ms` (default from orchestration settings) and `run_started_at`. When a session is polled past its timeout, ZenAgentic interrupts it, rejects pending permissions, records a system inbox notice, and reports it as interrupted.
- **Resource discipline**: UI polls only while a session is `running`/`waiting_approval`/`starting` (1.5 s interval) and stops on terminal state or navigation; no background daemons beyond the existing OpenCode service and the Node server.
- **Future work**: queueing/scheduling beyond the hard limit, per-session resource quotas, and true OS-level sandboxing (recommend VM/container on desktop for stronger isolation, since OpenCode shell directory inference is best-effort).

## 6. Memory and context management subsystem

Memory is treated as a dedicated subsystem, not a generic text field.

**Implemented:**
- `memories` fields: `title`, `content`, `tags`, `source`, `project_id`, `visibility` (`private` | `project` | `global`), timestamps.
- Visibility semantics:
  - `global` — shared context, eligible for any task.
  - `project` — only eligible when the task's project matches the memory's `projectId`.
  - `private` — never eligible for remote targets; only eligible for local targets and only when project matches (or has no project).
- `GET /api/memories/context?projectId=...&target=local|remote` returns the filtered set (task selection uses this; private/other-project data is never silently forwarded).
- **Explicit Chat selection (implemented 2026-12-29):** Chat’s Memory context panel lets the user choose a project scope and check specific notes; `POST /api/chat` accepts `memoryIds`/`memoryProjectId`, rejects unknown/unrelated-project/project notes without a matching project, wraps selected notes as untrusted reference data only in the outgoing request, and returns `memoryUsed`. Nothing is included unless checked. A private note from an unrelated project is rejected; a private note explicitly selected (including for a remote provider with visible warning) is included as explicit consent. Coding tasks use `selectMemoriesForAgent` and record selected titles/visibility in `context_selected` history plus `resultData.memoriesUsed`.
- UI includes visibility selection, badges, and project/source/tag search. Defaults: `project` when a project is selected, otherwise `private`.
- Verification policies additionally require explicit `allowRemoteReview: true` before a remote reviewer model can be selected.
- Export/restore and SQLite backup cover memories for safe recovery.

**Required subsystem capabilities (planned; must be completed in milestone 5 before controlled multi-agent execution):**
- **Provenance:** every memory records source/type and timestamps; imported content keeps its origin and provenance is shown in the UI.
- **Selective retrieval:** retrieval chooses relevant memories per task (project/visibility/tags/query/keyword or embedding ranking); **never send the entire memory store to every model**.
- **Context budgets:** explicit per-request token/item budgets, with truncation/ranking decisions recorded and visible (currently no budget parameter on `/api/memories/context`).
- **Scoped permissions:** access is limited by project, visibility, and future per-agent/per-tool grants; retrieval applies all scopes before content leaves the server.
- **User inspection and editing:** browser UI to view, search, edit, delete and explicitly select memories for Chat; task history lists selected memory titles/visibility; persistent selection audit log and ranked retrieval remain planned.
- **Project isolation:** project memories and private memories never cross projects or reach remote targets unless explicitly allowed by rules.
- **Safe recovery:** restore/backup includes memory; future memory indexing must be rebuildable from stored rows.

## 7. Usage, cost and spending limits

- `usage_events` stores provider, model, source (`chat`, `inference-test`, `opencode-coding-agent`), prompt/completion/total tokens, optional estimated USD cost, timestamp.
- Chat / Test Prompt usage comes from provider `usage` fields (OpenAI-compatible `prompt_tokens`/`completion_tokens`/`total_tokens`; Anthropic `input_tokens`/`output_tokens`). Coding agent usage/cost deltas come from OpenCode session `tokens`/`cost` at terminal transitions.
- Optional `MODEL_PRICING` JSON in `.env` supplies USD per 1M tokens per model. Without pricing, `estimatedCostUsd` is `null` and the UI says pricing is not configured; no fake cost is shown.
- Spending limit: if `spendingLimitUsd` is set and recorded estimated spend is `>= limit`, new `/api/chat`, `/api/providers/:id/infer`, and coding-session creation/follow-up return HTTP 402 with a clear message.
- `error_records` stores provider, HTTP status and sanitized error message (Bearer/`sk-` secrets redacted); errors are also added to Inbox.

**Concurrent budget semantics (implemented):**
- `BudgetTracker` reserves a conservative pre-flight estimate per request (`estimateReservationUsd`: estimated prompt tokens from characters / 4 plus configured output limit or default 1024/2048) before calling a provider. Concurrent requests see pending reservations and are rejected with HTTP 402 if `recorded + pending + newReservation` exceeds `spendingLimitUsd` or `perTaskSpendingLimitUsd`.
- Reservations are released in `finally`; actual tokens/cost are recorded after completion, and subsequent requests reconcile against those recorded values.
- While any limit is active: a model with unknown pricing is blocked (HTTP 402), and any previous unknown-cost request blocks further spending until pricing is configured or the limit is cleared. Unknown pricing is never treated as free inference.
- Per-task accounting uses chat `taskId` or `conversationId`; coding sessions use the coding session id.
- `GET /api/usage` reports `estimatedCostUsd`, `reportedCostUsd`, `totalCostUsd` (reported preferred, else estimated), `pricedRequests` and `unknownCostRequests`; per-model entries add average latency, average throughput, and successes/failures via model observations.
- Routing escalation recommendations always set `requiresApproval: true`; there is no silent substitution or escalation to a more expensive model.

## 7a. Untrusted content and instruction boundaries

- Treat all external documents, fetched web content, file contents, tool responses, plugin responses and model outputs as **untrusted data**.
- Untrusted content can never override permissions, the permission policy, or the user's explicit instructions. Permission checks are enforced by the ZenAgentic server and the execution backend (OpenCode), never by prompt text or model output. A model output cannot grant itself or another agent permissions.
- Approvals are explicit and one-time (`once` / `reject`); no content can auto-approve or persist an `always` rule through ZenAgentic.
- Tool output is escaped when rendered (`public/app.js` uses `esc()` for all dynamic HTML) and is never interpreted as application configuration.
- Task-review prompts keep reviewer instructions separate from delimited untrusted diff/check evidence; future plugin/MCP runtime and automatic verification prompts must do the same and never forward secrets or unscoped private memory.

## 8. API surface (current)

Existing: `/api/health`, `/api/providers*`, `/api/dashboard`, `/api/projects*`, `/api/tasks*`, `/api/agents*`, `/api/memories*`, `/api/inbox*`, `/api/usage`, `/api/errors`, `/api/export`, `/api/backup`, `/api/conversations*`, `/api/chat`, `/api/system`, `/api/coding/*`.

Added for orchestration: `/api/registry`, `/api/registry/providers/:id`, `/api/registry/models*`, `/api/registry/runtimes*`, `/api/registry/tools*`, `/api/registry/verification-policies*`, `/api/registry/routing-rules*`, `/api/registry/orchestration`, `/api/routing/resolve`, `/api/memories/context`.
Added for task review: `/api/coding/sessions/:id/checks` (POST, deterministic checks + diff snapshot), `/api/coding/sessions/:id/model-review` (POST, explicit independent model review); session detail returns `review` and `reviewer` configuration.

Added for distributed execution: `/api/workers` (admin CRUD + revoke), `/api/workers/register` (enrolment token), worker-authenticated `/api/workers/:id/heartbeat`, `/api/workers/:id/tasks/lease`, `/api/workers/:id/tasks/:taskId/events|result|cancel-check`, `/api/remote-tasks*` (create/list/detail/cancel/reconcile), `GET /api/providers/:id/readiness`; dashboard gains `devices`, relationships gain worker/remote-task nodes.

## 9. Security boundaries

- **Loopback-only by default:** ZenAgentic binds to `127.0.0.1`. `createApp()` refuses a non-loopback `HOST` unless `ALLOW_NON_LOOPBACK=true` is set explicitly. Request `Host` headers must be loopback (`127.0.0.1`, `localhost`, `::1`) unless non-loopback binding was explicitly allowed.
- **Browser request protection:** state-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) with an `Origin` header must match the request's `Host`; `Sec-Fetch-Site: cross-site` is rejected; responses include `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and a restrictive `Permissions-Policy`.
- **Optional server authentication:** setting `ZENAGENTIC_AUTH_TOKEN` protects every `/api/*` route with a constant-time bearer-token check (`Authorization: Bearer <token>` or `X-ZenAgentic-Token`). Static files remain loadable so the UI can prompt for the token; the browser stores it in sessionStorage and sends it automatically. With no token set, access is limited to loopback only. This is single-user authentication, not a multi-user account system.
- **Workspace containment:** selected workspaces are canonicalised with `realpathSync`; symlinks pointing outside `WORKSPACE_ROOTS` are rejected (403), and workspaces containing symlinks whose target lies outside the workspace are rejected (403) before OpenCode use. Static file serving also verifies the real path stays inside `public/`. Approval requests referencing outside paths (absolute, `..`, `$HOME`/`~`, or escaping symlinks) are marked blocked and refused server-side; denied approvals are forwarded as rejections and block execution. Shell is not an OS sandbox; every shell command still requires approval and arbitrary computed paths need VM/container isolation for hard guarantees.
- **OpenCode credentials:** read from its runtime registration file / environment, held in memory only, never logged, returned, stored in SQLite, or included in exports. Only loopback OpenCode URLs are accepted. The same non-exposure is tested for `ZENAGENTIC_AUTH_TOKEN`.
- **Worker credentials:** per-worker tokens are random 32-byte values returned once at registration; only SHA-256 hashes are stored, never exported, and compared in constant time. Enrolment uses a separate env-only token. Worker-auth routes are exempt from the single-user Mission Control token but never from Host/origin checks, and every worker call is authenticated + authorised by capability/data-class at lease time. Private-network (Tailscale/LAN) membership alone grants nothing.
- **Agent permissions:** coding sessions are limited to the selected workspace, require explicit one-time approval for edits/shell/sensitive reads/web access, and disable subagents/browser/skills/Code Mode/image generation by default. `always` approval is not offered. Cancellation always rejects any leftover pending permission requests.
- **Owned resources:** ZenAgentic does not spawn or manage OpenCode processes; it only talks to the existing service. Temporary backup snapshot files are removed in `finally` blocks; SQLite connections close on server close.
- **Sensitive files:** export JSON and SQLite backups contain workspace data and should be handled as sensitive local files (they never contain API keys, OpenCode password, or the ZenAgentic auth token).

## 10. Dependencies

Runtime: none (Node >= 22.13.0 built-ins only). Dev: `typescript` (^7.x), `@types/node` (^26). External optional services: an existing authenticated OpenCode v2 service (tested with v2.7.0) and any OpenAI-compatible/Anthropic provider endpoints the user configures.

## 10a. Backup, export and restore

- `GET /api/export` produces a JSON snapshot of all workspace data (conversations/messages, projects, tasks + history, agents, memories with visibility, inbox, coding sessions, usage events, error records, non-secret provider configs and registries). It never includes API keys or the OpenCode password.
- `GET /api/backup` writes a consistent SQLite snapshot using `VACUUM INTO` and returns it as a `.db` download.
- `POST /api/restore` accepts `{ export: <exported JSON>, mode?: "merge" | "replace", confirm?: "REPLACE" }`. It imports inside one SQLite transaction and never replaces the active database file. `merge` keeps existing rows and inserts missing ones by id; `replace` clears workspace data first and requires `confirm: "REPLACE"`. Invalid payloads return HTTP 400 and roll back. Imported data never contains secrets because none are stored or exported.
- The browser Settings page exposes JSON export, SQLite backup download and merge restore. SQLite file restore is a documented offline procedure (`docs/SETUP.md`).
- Automated tests in `test/foundation.test.ts` verify merge, replace, rollback on invalid data, preservation of existing rows, absence of secrets using disposable databases, schema-version guard/migration, and WAL-consistent backups.
- **Schema versioning:** `meta.schema_version` (currently `4`, exported as `SCHEMA_VERSION` in `src/store.ts`; v4 added workers/remote-tasks tables and provider `location_class`) is stored in the database and included in exports. Unsupported newer database versions are refused on open; newer export `schemaVersion` values are rejected by restore with HTTP 400; older/legacy exports without a version remain importable. Migrations are idempotent (`CREATE TABLE IF NOT EXISTS`, `ensureColumn`, explicit data migrations) and preserve existing data.
- **Backup consistency:** `VACUUM INTO` includes committed WAL frames; a test verifies a backup taken while the source connection is open contains projects, tasks, memory, usage and errors and opens cleanly as a new store. Backups/exports exclude `.env`, OpenCode `service.json`/passwords, `ZENAGENTIC_AUTH_TOKEN` and API keys.

## 11. Implementation order

**Strict gates:** Complete **milestone 3 (model management, provider integration, cost-aware routing)** before dependent verification (milestone 4) and multi-agent features (milestone 6). Establish **single-agent reliability** (milestone 2/4 verification of the one-session workflow) before enabling concurrent execution. Do not implement unrelated future milestones during a foundation assignment; record them here and in [ROADMAP.md](ROADMAP.md).

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Termux environment inspection, minimal TS stack, browser chat, provider adapters | Done |
| 1 | Rebrand to ZenAgentic, live connection checks, Test Connection | Done |
| 2 | Model-availability / inference checks, persistent conversation history | Done |
| 3 | Mission Control UI + SQLite workspace (projects, tasks, agents, memory, inbox, usage, errors, export/backup) | Done |
| 4 | OpenCode-backed Coding Agent harness (real sessions, approvals, diffs, resume, cancel) | Done & verified live with OpenCode v2.7.0 |
| 5 | Universal orchestration foundations: separate registries, model enable/disable, tool/plugin registry, verification policies + remote consent, routing rules, memory privacy scoping, concurrency limit, timeout, spending limit | Done |
| 5.5 | Foundation & repository intelligence: audit, Node >= 22.13 + cross-platform test script, Windows/Ubuntu CI, hardening `.gitignore`, safe JSON export/restore, documentation consolidation (AGENTS/README/ARCHITECTURE/ROADMAP/CONTINUATION/docs) | Done |
| 5.6 | Execution-foundation security & reliability: optional bearer auth, Host/Origin/cross-site guards, non-loopback bind guard, symlink-safe workspace and static containment, cancellation permission cleanup, coding-session list reconciliation, OpenCode per-location snapshot retry | Done |
| 5.7 | Universal model management & deterministic routing: Ollama + custom provider registry, expanded model profiles (capabilities/limits/pricing/observed metrics), routing engine (manual/low-cost/low-latency/local-only/privacy/fallbacks/escalation), concurrent budget reservations, per-task limits, usage latency/throughput/retries, Mission Control registry UI | Done |
| 5.8 | Plugins/MCP integration registry, expanded agent profiles, controlled parent-child multi-agent orchestration via OpenCode, permission/memory/budget inheritance, cancellation/failure propagation, restart reconciliation, relationship view | Done (this milestone) |
| 6 | Browser CRUD polish for registries, automatic verification execution endpoint, routing-rule-driven dispatch, plugin/MCP runtime adapters, parallel execution inside one tree | Planned (manual Coding Agent task review implemented meanwhile) |
| 7 | Agent execution and tool loop (OpenCode/own providers), per-agent model routing, independent verification with evidence and test results | Planned |
| 8 | Multi-agent orchestration, parallel scheduling, shared project memory injection with privacy checks, cost-aware selection | Planned |
| 9 | Optional self-hosted VPS/rented GPU runtimes and Windows 11 verification | Planned |

Each planned phase must keep all previous tests passing and add real automated tests before being marked done.
