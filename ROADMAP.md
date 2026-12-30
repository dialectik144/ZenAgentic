# ZenAgentic Roadmap

Ordered milestones, dependencies and measurable acceptance criteria. Status is updated at each milestone; planned work is never presented as operational.

**Document roles:** this file defines intended milestones, dependencies and acceptance criteria. [CONTINUATION.md](CONTINUATION.md) records verified implementation state, actual test results and the next actionable task. [ARCHITECTURE.md](ARCHITECTURE.md) defines boundaries, registries, data model and invariants. [AGENTS.md](AGENTS.md) is the short entry point for coding agents.

## Permanent requirements (apply to every milestone)

1. **Complete Mission Control product vision** must be preserved across: Dashboard, Projects, Chat, Agents, Model management, Usage gauges, Local/Cloud controls, Task activity, Memory relationships, Tools/plugins, Inbox, Calendar integrations (and optional verification). Every interface must reflect genuine capabilities and real application state; planned items are labelled planned.
2. **Memory and context management is a dedicated subsystem:** scoped persistent memory, provenance, selective retrieval, context budgets, user inspection and editing, project isolation and safe recovery. Never send the entire memory store to every model.
3. **Persistent task lifecycle + runtime reconciliation + interrupted-task recovery:** define persistent task states separately from actual process activity. Never confuse stored task state with a running process.
4. **Budget enforcement across concurrent requests:** include estimated pending spending in flight, reconcile with reported usage on completion, and define explicit behaviour when pricing is unknown.
5. **Untrusted content boundary:** external documents, tool responses, plugin responses and model outputs are untrusted data; they cannot override permissions or user instructions.
6. **Ordering gates:** complete model management (milestone 3) before dependent verification (milestone 4) and multi-agent work (milestone 6); establish single-agent reliability before concurrent execution; complete dedicated memory/context engineering (milestone 5) before controlled multi-agent execution (milestone 6).
7. **Authentication and security foundations before expanding model orchestration:** ZenAgentic server authentication/authorization, origin/CSRF protection, secret handling and untrusted-content boundaries must be designed and tested before adding more model-orchestration surface.
8. **No Prompt Studio** or prompting-template subsystem.
9. **One authoritative capability matrix:** status for every capability is centralised in [ARCHITECTURE.md](ARCHITECTURE.md) §1b. Do not maintain duplicate status lists elsewhere; this roadmap defines milestones and acceptance criteria.

## Requirement reconciliation (status after foundation milestone)

Status labels for each requirement come from the authoritative matrix in [ARCHITECTURE.md](ARCHITECTURE.md) §1b.

| Requirement | Verified today | Missing (not implemented) | Target milestone |
| --- | --- | --- | --- |
| Scoped memory | SQLite memory notes with tags, source, project link and `visibility` (`private`/`project`/`global`); `GET /api/memories/context` filters by project and local/remote target; memory included in export/restore | Per-request context budgets, ranked selective retrieval, selection audit UI, explicit provenance display beyond source field | 5 |
| Selective context retrieval | Visibility/project filtering prevents private or cross-project leakage; no ranking or budget parameter yet | Ranking by relevance, explicit item/token budget, truncation audit, tests for budgeted retrieval | 5 |
| Interrupted-task recovery | Coding sessions store status/timeout/run start; live status is derived from OpenCode active map + idle outcome; tasks have persistent history | Startup reconciliation of stored session/task state against backend activity, UI recovery actions for interrupted/orphaned runs, explicit link between project tasks and coding sessions | 6 |
| Concurrent budget enforcement | Recorded estimated spend checked before Chat, Test Prompt, coding create and follow-up (HTTP 402); `MODEL_PRICING` optional | In-flight pending-spend reservations across concurrent requests, reconciliation on completion, defined policy for unknown pricing while a limit is active | 3 (budget core), 6 (concurrency) |
| Untrusted external content, plugin responses and model outputs | Permissions enforced server-side/OpenCode; approvals are one-time only; HTML output escaped | Explicit untrusted-evidence wrapping in verification, plugin/MCP and future tool-loop prompts; tests proving external content/plugin responses/model outputs cannot override permissions or user instructions | 4, 5, 6 |
| Authentication and security foundations | Loopback-only binding (`127.0.0.1`), one-time approvals, secret redaction, no secrets in DB/exports/logs | ZenAgentic server authentication/authorization, origin/CSRF protection, rate/body limits, security tests | 3 (before expanding model orchestration) |
| Authoritative capability matrix | Single matrix in `ARCHITECTURE.md` §1b covering implemented, tested, simulated, unverified, planned and blocked items | Keep matrix updated after every milestone; no duplicate status lists elsewhere | Continuous |

## 1. Foundation, portability and repository intelligence — COMPLETE (local verification; CI run awaits approved push)
**Depends on:** nothing.

**Scope**
- Audit repository, Git state, dependencies, structure, persistence, tests, OpenCode integration, UI.
- Fix genuine foundation defects with minimal changes.
- Verify Node.js support range, startup scripts, config, health check, typecheck, tests, build.
- Remove hardcoded executable paths/ports/platform assumptions from application logic; isolate unavoidable platform differences.
- Add cross-platform CI validation (Ubuntu + Windows) where practical.
- Verify persistence across restarts.
- Implement/validate safe application-data export and restore using disposable data only.
- Consolidate repository documentation into AGENTS.md, README.md, ARCHITECTURE.md, ROADMAP.md, CONTINUATION.md, docs/SETUP.md, docs/INTEGRATIONS.md.

**Acceptance criteria**
- [x] `npm run typecheck` exits 0.
- [x] `npm test` exits 0 with no skipped tests (58 tests at milestone completion; 70 today).
- [x] `npm run build` exits 0.
- [x] `package.json` `engines.node` matches the actual `node:sqlite` requirement (`>=22.13.0`), and `package-lock.json` agrees.
- [x] `npm test` uses a shell-glob-free command that works in Windows cmd/PowerShell and POSIX shells.
- [x] GitHub Actions workflow runs typecheck, tests and build on Ubuntu and Windows with Node 22, 24 and 26 (run 52520150723 on `070988a` failed 5/6 jobs: Node 22/24 discovery — fixed locally via `scripts/run-tests.mjs`, unpushed — and three Windows-26 test failures).
- [x] JSON export excludes API keys and OpenCode passwords; restore works into a fresh/disposable database and never replaces the database file while running.
- [x] SQLite schema versioning/migration guard exists (`meta.schema_version = 3`); newer incompatible databases/exports are refused; older/legacy exports remain importable.
- [x] SQLite WAL-consistent backup verified (`VACUUM INTO` includes committed WAL data) and backups exclude credentials/auth files.
- [x] Restore is transactional: invalid export data returns HTTP 400 and leaves existing rows untouched.
- [x] Platform-specific detection and state-directory discovery are isolated in `src/platform.ts`; HTTP request security is isolated in `src/security.ts`; application code does not spawn child processes.
- [x] Existing live server/data left untouched during validation (disposable DATA_DIR/port used).
- [x] All previous tests (33) still pass, plus new foundation tests (2).

**Remaining for this milestone**
- Observe CI run after the repository is pushed (requires approval).
- Live Windows run of setup instructions (tracked under milestone 7).

## 2. One real OpenCode coding agent — COMPLETE (verified live)
**Depends on:** milestone 1 infrastructure (satisfied earlier).

**Scope**
- Discover existing OpenCode service (env or registration files across Linux/Termux/Windows); never start/restart/reconfigure it.
- Authenticate via runtime-only Basic auth; never copy OpenCode credentials into ZenAgentic.
- Create real OpenCode session bound to a selected workspace, with a per-session permission ruleset.
- Stream/poll progress, tool execution, permissions (approve once/reject), diffs, tests and outcomes.
- Resume saved sessions; cancel runs.
- Persist coding session records in ZenAgentic SQLite.

**Acceptance criteria**
- [x] Real OpenCode v2.7.0 session created on the existing service (`ses_d3eab581cffe7r1j0wrvEpMY99`).
- [x] Agent reads a file, identifies a bug, proposes an edit, waits for approval, applies it, runs `npm test`, reports result.
- [x] Rejecting an edit leaves the file unchanged and records the tool error.
- [x] Interrupt returns `interrupted: true` and stops the run promptly.
- [x] Session survives ZenAgentic restart and can be resumed.
- [x] OpenCode password is absent from DB, logs, export and browser assets.
- [x] Automated tests cover create/approve/reject/cancel/resume/diff/usage/inbox/unavailable service (in `test/coding.test.ts`).

## 3. Universal model management, provider integration and cost-aware routing — PARTIAL
**Depends on:** milestones 1–2.
**Hard gate:** milestones 4 (verification) and 6 (multi-agent) must not begin until this model-management milestone is complete.

**Implemented foundations**
- Separate persistent registries: providers/endpoints (including 5 built-ins with Ollama and custom provider CRUD), models (enabled flag, capabilities, verified capabilities, settings, tags, context/output limits, tool/structured-output support, pricing/currency/source, runtime), runtimes/deployment locations, routing rules (strategy, requirements, fallbacks), orchestration settings.
- Model/provider disable flags enforced on Chat, Test Prompt and routing eligibility.
- Usage events with request/task identifiers, model/provider, prompt/completion/total tokens, estimated vs. reported cost, cost source, latency, throughput, retries and failure records.
- Deterministic routing engine (`src/routing.ts`, `POST /api/routing/select`, `routeTaskType` on `/api/chat`) supporting manual, per-agent, low-cost, low-latency, local-only, privacy-restricted strategies with capability/context/budget gates, fallbacks, escalation recommendations and per-candidate explanations.
- Budget tracker with in-flight reservations, aggregate and per-task limits, unknown-pricing blocking (HTTP 402).
- Settings UI: provider/model/runtime/tool/policy registries with toggles and add forms, orchestration limits, routing preview, usage/latency/throughput indicators.

**Remaining acceptance criteria**
- [ ] All provider endpoints editable from browser (non-secret fields) without `.env` edits for built-ins (built-ins stay `.env`-authoritative; custom providers are editable via API, add/list/toggle in UI); API keys referenced by env var only.
- [x] Per-agent model assignment stored and validated against model registry IDs (`agents.modelRegistryId`), displayed in Agents UI.
- [ ] Per-agent model selection is enforced during actual agent execution (agent execution not implemented yet).
- [x] Cost/latency/capability-aware routing selection chooses among enabled models using recorded usage, pricing, latency and privacy requirements, and explains selection/exclusion/escalation (`test/model-management.test.ts`).
- [ ] Automatic dispatch of project tasks/agents using routing rules (multi-agent milestone 6).
- [x] OpenAI-compatible, Anthropic and Ollama provider configuration share the modular adapter contract and automated tests; custom GPU-style provider creation works.
- [ ] Real cloud provider connection verified with user-supplied credentials (not yet available in this environment).
- [x] Budgets enforced across concurrent requests: pending in-flight estimates are reserved, reported usage reconciles after completion, per-task/aggregate limits apply, and unknown pricing is explicitly blocked while a limit is active (`test/model-management.test.ts`).
- [x] Usage gauges (requests, tokens, latency, throughput, estimated/reported cost, model breakdown, unknown cost) reflect real recorded state in Dashboard/Settings/model cards.
- [x] Model/provider runtime availability, authentication, inference readiness and running state remain separate in API and UI.
- [x] Authentication and security foundations are designed, implemented and tested before expanding model orchestration: single-user optional bearer token (`ZENAGENTIC_AUTH_TOKEN`), loopback-only Host/bind guards, Origin/Sec-Fetch-Site checks, request limits, secret handling, symlink-safe workspace/static containment (`test/security.test.ts`). Multi-user accounts/roles are not required for the local-first single-user model.

## 4. Optional writer–checker verification — PARTIAL (manual coding review implemented; automatic execution planned)
**Depends on:** milestone 3.

**Implemented foundations**
- `verification_policies` table with enabled flag, trigger (`on_request`/`on_code_change`/`always`), optional reviewer model/agent, evidence requirement, `allowRemoteReview` explicit consent, timeout.
- Remote reviewer model requires explicit `allowRemoteReview: true`.
- UI list/toggle/add policy; default policy disabled and requires no frontier model.

**Implemented (manual coding-session review)**: deterministic `test`/`typecheck`/`lint` checks first + diff snapshot, explicit-only independent reviewer resolved from an enabled policy (no reviewer = plain message), evidence-required JSON findings, rejection of failed-check contradiction, persisted review state/usage (`test/review.test.ts`, schema v5).

**Phase 1 — verification & execution integrity (2026-12-30, implemented):** trustworthy completion and evidence handling across task creation, execution parking, PATCH completion, task review, and work-stage summaries (`test/verification-integrity.test.ts`, `test/work-stages.test.ts`):
- [x] Stored-contract completion rule: same-request contract downgrade (checks/success condition/agent) + COMPLETED rejected and audit-logged; two-step user corrections preserved.
- [x] Evidence freshness re-established at final acceptance (live diff vs recorded snapshot); stale/unavailable blocks completion.
- [x] Task reviewer verdicts bound to contract+policy (`taskContractFingerprint`); contract drift or unbound/legacy verdicts do not satisfy an assigned reviewer; gate and summary share one outcome interpretation.
- [x] Delayed reviewer responses superseded by newer checks/reviews/artifact changes are discarded (409), never overwriting newer evidence.
- [x] Create-as-COMPLETED blocked with stated checks, proposed clarification, or an enabled assigned reviewer policy.
- [x] No memory proposal from an unverified REVIEW park; proposals only on completion transitions, with verification state in provenance/summary.
- [ ] Next in this phase family: failure classification + progress/loop detection with bounded retry policy (Phase 2), then context/memory integrity (Phase 3).

**Remaining acceptance criteria**
- [ ] General `POST /api/verify` runs a separate reviewer model against arbitrary task statement/code/evidence/test results (manual coding-session review exists; automatic trigger paths do not).
- [ ] Reviewer model must differ from the producing model; no frontier model is required by default.
- [ ] Verification is skipped unless a matching enabled policy requests it.
- [ ] Private/project memory is filtered by `selectMemoryContext` before any remote reviewer prompt.
- [ ] Verification result is persisted and shown with evidence and cost.
- [ ] Automated tests cover enabled/disabled, local vs remote consent, privacy filtering, timeout and failure.
- [ ] External documents, tool outputs, plugin responses and model outputs are treated as untrusted evidence and can never override permissions or user instructions.

## 5. Scoped memory, plugin management and unified Mission Control — PARTIAL
**Depends on:** milestones 3–4.
**Hard prerequisite for:** milestone 6 (dedicated memory and context engineering before controlled multi-agent execution).

**Implemented foundations**
- Memory notes with tags, source, project link and `visibility` (`private`/`project`/`global`); `GET /api/memories/context` filters by project and local/remote target.
- Tools/plugins/MCP registry with per-entry enabled/permissions/config; built-in toggles affect new coding sessions.
- Mission Control UI with Dashboard, Chat, Coding Agent, Projects, Agents, Memory, Inbox, Settings; real inbox events; export/backup/restore.

**Remaining acceptance criteria — memory/context subsystem**
- [ ] Provenance recorded and displayed for every memory (source/type/time; preserved through export/restore).
- [ ] Selective retrieval ranks relevant memories per task (keywords/tags/project); it never sends the entire memory store to a model.
- [ ] Context budgets are explicit per request (item/token limits) and applied by `selectMemoryContext` (budget parameter), with truncation decisions visible.
- [ ] User can inspect, edit and delete memories and audit which memories were selected for a request.
- [ ] Project isolation and remote-privacy rules are enforced in retrieval and covered by automated tests.
- [ ] Memory data is included in backup/export/restore and remains recoverable; derived indexes are rebuildable.
- [ ] Plugin/MCP runtime execution wired to agent tool loop with per-plugin permissions and config (plugin responses treated as untrusted and never able to override permissions).
- [x] Interactive relationship map in Mission Control (lightweight SVG, focus by type, node inspection, jump to config view) built only from real stored configuration via `GET /api/relationships`; no fabricated graph data.
- [ ] Calendar/integration entries only from real configured integrations (no simulated calendar data).
- [x] Mission Control surfaces cover Dashboard, Projects, Chat, Coding Agent, Agents, Models, Memory, Integrations, Inbox, Calendar (task activity), Settings; each shows genuine state or an explicit empty/planned state (external calendar integrations remain planned).
- [x] Dashboard shows active/recent tasks, agent availability/execution status, provider/model readiness, usage/spend, pending approvals/failures, project activity, verification outcomes (explicitly unavailable), integration health, recent events/alerts and the relationship map.
- [x] Lightweight relationship graph is interactive without external graph libraries and remains mobile-friendly (horizontal-scroll SVG, capped nodes, focus filter, node detail panel).
- [ ] Full browser CRUD for runtimes, routing rules and verification policies; providers editing.
- [x] No Prompt Studio or prompting-template subsystem.

## 6. Controlled multi-agent execution — PARTIAL (controlled foundation implemented)
**Depends on:** milestones 3–5.
**Status:** bounded deterministic parent-child orchestration is implemented and verified (live and automated); routing-rule-driven automatic dispatch, parallel execution inside one tree and verification execution remain planned.

**Implemented foundations (verified in `test/multi-agent.test.ts` and live OpenCode run)**
- Unified integration registry (`/api/integrations`) for MCP/OpenCode/local-executable/service/remote-api/plugin/custom entries with separate installed/configured/enabled/connected/authenticated/available/failed states, non-secret auth env references and test checks.
- Agent profiles with purpose, instructions, runtime, provider/model/registered model, tool permissions, project ids, memory access, context budget, spending limit, verification policy and max concurrency; persisted across restarts.
- Explicit delegation (`POST /api/tasks/:id/delegate`, `parentTaskId`), parent/child task relationships, handoffs, structured results (`result`, `resultData`), dependencies (`task_dependencies`), depth limit (`maxDelegationDepth`, default 2), inherited/narrowed workspace, budget, context, tool policy and memory scope.
- Controlled task-tree execution (`POST /api/tasks/:id/execute`) through real OpenCode sessions; permission approvals remain manual; failure/dependency failure propagation and cancellation (`/api/tasks/:id/cancel`) mark descendants failed; restart reconciliation on task reads.
- `maxParallelSessions` (default 1) enforced for separate task trees and manual coding sessions (HTTP 429); per-session timeout enforced via interrupt; one tree executes tasks deterministically one at a time.
- Mission Control: Projects page delegation, task tree details/history/results/errors, run/cancel/open-session controls; Agents page full profile fields; Settings integration registry + relationship view.
- Live real workflow demonstrated with OpenCode v2.7.0 and free model: Lead (plan, read-only) → Coder (edit + shell approvals, fix bug, `npm test` pass 1) → Reviewer (read-only verification); all completed, persisted across restart, private memory excluded from Coder prompt.

**Remaining acceptance criteria**
- [ ] Task dispatch automatically assigns work to enabled agents according to routing rules (`POST /api/chat routeTaskType` and `/api/routing/select` are implemented; project-task dispatch is not).
- [x] Concurrency, timeout, cancellation and isolated workspace respect limits; no cross-session file leaks in the tested workflow.
- [x] Agent execution is permission-gated and audited; no browser-run arbitrary terminal without approval.
- [ ] Automatic verification runs only when its policy is enabled (verification execution is still planned).
- [x] Usage, cost and errors are recorded per agent/session; spending limit blocks new runs; pending reservations and unknown pricing are handled for chat/test/coding requests.
- [x] Persistent task lifecycle states are enforced separately from actual process/runtime state; stored state is never presented as live process activity.
- [x] Runtime reconciliation after restart/backend disconnect reconciles stored ACTIVE tasks against OpenCode; interrupted/orphaned tasks are marked FAILED with events and never silently completed.
- [ ] Dedicated recovery UI for interrupted tasks (retry/resume, mark failed, return to pending) and full task↔session recovery actions.
- [x] Untrusted content (external documents, tool responses, plugin responses, model outputs) is treated as data and cannot override server/OpenCode permissions.
- [x] Automated integration tests demonstrate a multi-agent workflow end-to-end, including failure propagation, cancellation and interrupted-task reconciliation.
- [ ] Parallel execution of multiple tasks inside one tree (currently deterministic sequential within a tree; multiple trees limited by `maxParallelSessions`).

## 7. Windows migration and measured local inference — PARTIAL (preparation complete, hardware/benchmark pending)
**Depends on:** milestones 1–6.

**Implemented foundations**
- Cross-platform Node path usage, SQLite single-file storage, Windows OpenCode service path probing/state directories, GitHub Actions Ubuntu/Windows matrix on Node 22/24/26.
- Reproducible Android/Termux → Windows 11 migration documentation (`docs/SETUP.md`), including repository/Git history transfer, dependency restore, JSON/SQLite export-restore, credential reconfiguration, OpenCode integration and startup/health validation.
- Local inference integration via the modular provider layer: built-in Ollama provider, generic OpenAI-compatible/llama.cpp-compatible endpoints, custom providers for self-hosted/rented GPU endpoints, local-only/privacy-restricted chat and task flags that block remote providers/models before execution.
- Lightweight benchmark framework (`src/benchmark.ts`, `src/benchmark-cli.ts`, `benchmarks/eval-tasks.json`, `npm run benchmark`) measuring load/warm-up time, TTFT (streaming), latency/task completion time, tokens/sec, peak memory/CPU when the OS provides them, fixed-task output quality, and recording hardware/OS/runtime/model/quantisation/test settings; unavailable measurements are explicit `null` entries.
- Hardware-aware planning and candidate model classes in `docs/LOCAL_INFERENCE.md`.

**Remaining acceptance criteria**
- [ ] `npm ci && npm run typecheck && npm test && npm run build` pass on Windows 11 (Dell Latitude 5421, Node >=22.13).
- [ ] `npm start` serves UI on `http://127.0.0.1:3000` on Windows; OpenCode discovery works or `OPENCODE_SERVICE_FILE` is documented.
- [ ] Backup/export/restore verified across Termux → Windows using disposable data.
- [ ] Measured local inference (quantised model via Ollama/llama.cpp/LM Studio) records load time, TTFT, tokens/sec, peak memory, latency and fixed-task quality on the Windows laptop; no large model downloads in this repository. (Benchmark framework is tested with deterministic fixtures; no real model benchmark run yet.)
- [x] Documentation reflects the Windows setup, migration procedure, hardware trade-offs and benchmark process.

## 8. Optional private remote orchestration and GPU inference — IMPLEMENTED LOCALLY (remote deployment unverified)
**Depends on:** milestones 3–7.

**Implemented foundations**
- Runtime registry includes `self-hosted-gpu` and `lan` kinds; model registry can reference runtimes; provider configs can point to any OpenAI-compatible base URL.
- Worker registry + protocol (`src/worker.ts`, `npm run worker`): admin/enrolment registration (pending→approved), hashed per-worker tokens, revocation, capability-scoped leasing, heartbeat/latency, persisted events, cancellation, timeouts, untrusted results/evidence.
- Distributed reliability: idempotent submission, leases with expiry, `uncertain` outcomes requiring explicit bounded requeue — never silent rerun — plus disconnect recovery and preserved evidence (`test/distributed.test.ts`).
- Provider location classes (`local`/`private-remote`/`public-cloud`) with privacy-aware routing (`localOnly`/`privacyRestricted` admit only local; explicit `allowPrivateRemote` for private endpoints), readiness endpoint with measured latency, shared budget enforcement for remote tasks.
- Mission Control Devices view: worker management, explicit task placement, status/latency/capabilities, cancel/reconcile/revoke controls; dashboard device summary; relationship graph worker/remote-task nodes.
- Documentation: `docs/DISTRIBUTED.md` (Tailscale profile, worker protocol, Hostinger VPS orchestration-only profile with backup/upgrade/rollback), INTEGRATIONS/ARCHITECTURE updates.

**Remaining acceptance criteria**
- [ ] Hostinger VPS + Tailscale access only when explicitly provisioned by the user (no infrastructure or spending in this repository); profile documented in `docs/DISTRIBUTED.md` §7.
- [x] Remote endpoints use private access by design (never publicly exposed by the app; no firewall changes); credentials remain in env/worker config, token hashes only in SQLite, never in Git/exports.
- [x] Rentable/private GPU endpoint can be registered as a runtime/provider (`locationClass: private-remote`) and its models enabled/disabled independently; routing/budget apply.
- [x] Usage/cost tracking attributes requests to the remote runtime/worker; spending limits apply (submission reservations + recorded worker usage).
- [ ] Verified remote execution over a real Tailscale/VPS/GPU deployment (blocked on user-provisioned infrastructure + approval; local disposable-process tests pass).
