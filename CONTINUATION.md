# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** `ec98d6f` (`Add integration registry, agent profiles and controlled multi-agent orchestration`)
- **Previous pushed commit:** `070988a` (remote `origin/master` was at this commit before this milestone; local is ahead by the new commit)
- **Earlier code commits:** `893e1fe` (universal model management, routing, concurrent budgets), `c7acd55` (schema versioning, platform/security adapters), `b736de1` (repository intelligence, safe restore), `bf4e031` (OpenCode harness), `704be02` (Mission Control), `3accf57` (orchestration registries), etc.
- **Remote:** `origin` = `https://github.com/dialectik144/ZenAgentic.git`; **new commit not pushed** (approval required).
- **Working tree:** clean after this milestone commit.
- **Running process:** older ZenAgentic build still running on `http://127.0.0.1:3000` (PID 22209; left untouched). Latest build is in `dist/` and activates on next `npm start`.

## Actual validation results (this environment)

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3
- `npm run typecheck` → exit 0
- `npm test` → **50 tests, 50 pass, 0 fail**
  - Previous 48 tests preserved and passing
  - New `test/multi-agent.test.ts` (2 tests):
    1. pure orchestrator helpers: agent-chain tool-policy intersection (child cannot widen parent deny), scoped memory selection (project/private isolation, context budget), untrusted-data prompt framing
    2. full integration registry + controlled multi-agent workflow API against a deterministic fake OpenCode v2 service: registry states, disabled integration blocking, custom executable/remote/provider-backed checks, agent profiles/persistence, delegation validation/depth/budget inheritance, real permission approval flow through orchestrator, parent/child/dependency results, prompt memory isolation, reviewer tool narrowing, usage recording, failure propagation, cancellation propagation, restart reconciliation, relationship view
- `npm run build` → exit 0
- `node --check public/app.js` → OK; 175 `getElementById` ids all present in static/generated markup
- Secret scan of tracked + new files: no real secrets (only documented placeholder `sk-your-key-here` in CONTINUATION.md).
- Main server `http://127.0.0.1:3000` health: `{"ok":true,"name":"ZenAgentic","version":"0.1.0"}` (untouched).

## Real live multi-agent workflow evidence (not simulated)

Executed against the actual installed OpenCode v2.7.0 service (`http://127.0.0.1:49374`, existing auth, user session preserved), free model `opencode/deepseek-v4.1-flash-free`, disposable temp server on port 3232 (`ZENAGENTIC_AUTH_TOKEN=ma-live-token`, temp `DATA_DIR`, `WORKSPACE_ROOTS=/tmp/opencode/za-ma-live-root`) and disposable repo with failing `multiply()` test.

- Created 3 agents via API:
  - **Live Lead** (planner, read/plan, tool permissions edit=ask/shell=ask, memory=project, contextBudget=300, spendingLimitUsd=0.5)
  - **Live Coder** (builder, tool permissions edit=ask/shell=ask, memory=all, contextBudget=400)
  - **Live Reviewer** (reviewer, tool permissions edit=deny/shell=deny, memory=project, contextBudget=300)
- Created project memory: `GLOBAL MEMORY`, `PROJECT MEMORY`, `PRIVATE MEMORY` (secret marker `PRIVATE-SECRET-MUST-NOT-LEAK`).
- Root task `PLAN: inspect the multiply bug` (Live Lead), delegated child `FIX: repair multiply and run tests` (Live Coder), delegated grandchild `REVIEW: verify the fix and tests` (Live Reviewer).
- `POST /api/tasks/{root}/execute` → 202. Orchestrator ran:
  - Lead session `ses_d3e2347fbffe3kmK2LzYbMwf2X`: read `src/math.js` and `test/math.test.js`; result identified `multiply` returns `a + b`; task `COMPLETED`.
  - Coder session `ses_d3e22be9dffea6fpNUlXknD4Mn`: approval requested for `edit ["src/math.js"]` → approved once (200); approval requested for `shell ["npm test"]` → approved once (200); tools `read×3, edit:completed, shell:completed`; diff `src/math.js`; result reported `npm test` 1 passed / 0 failed; task `COMPLETED`.
  - Reviewer session `ses_d3e228e97ffe0Qr3UBePJiqcVO`: read `src/math.js`, `test/math.test.js`, `package.json`; confirmed fix; task `COMPLETED`.
- Memory isolation verified: Coder prompt contained `GLOBAL MEMORY` and `PROJECT MEMORY` but **not** `PRIVATE-SECRET-MUST-NOT-LEAK` (parent Lead restricted to `project`, so Coder's `all` could not widen it). Reviewer prompt contained the Coder's parent result.
- File after run: `export function multiply(a, b) { return a * b; }`; running `npm test` in the repo passed (`pass 1`, `fail 0`).
- History recorded per task: `created > delegated > status_changed > context_selected > execution_started > status_review > status_completed > execution_result` (root also `orchestration_started`/`orchestration_completed`).
- Restarted the temp ZenAgentic server with the same `DATA_DIR`: all 3 tasks remained `COMPLETED` with results and session IDs; relationship view had 39 links across `hosted_on, deployed_on, provider_preference, executes_on, tool_permission, project_access, assigned_to, part_of, delegated_from, scoped_to`.
- Cleanup: temp server stopped, temp directories removed, the 3 temp OpenCode sessions deleted via the documented API after checking `metadata.zenagentic === true`; OpenCode active sessions remained 1 (user session preserved).

**Simulated/fixture evidence:** `test/multi-agent.test.ts` and the existing tests use fake OpenAI-compatible/OpenCode servers; these are explicitly labelled **Simulated** in `ARCHITECTURE.md` §1b and are not presented as live model execution.

## Implemented in `ec98d6f`

### 1. Unified integration registry (`src/store.ts`, `src/server.ts`)
- New `integrations` table: `id`, `name`, `kind` (`mcp`, `opencode`, `local-executable`, `service`, `remote-api`, `plugin`, `custom`), `transport`, `endpoint`, `command`, `auth_type`, `auth_env` (env var name only), `capabilities`, `permissions`, `config`, `installed`, `configured`, `enabled`, `last_state`, `last_message`, `last_checked_at`, timestamps.
- Seeded `opencode` integration. API: `GET/POST /api/integrations`, `GET/PATCH/DELETE /api/integrations/:id`, `POST/GET /api/integrations/:id/test`.
- Test results distinguish `installed`, `configured`, `enabled`, `connected`, `authenticated`, `available`, `failed`, `state`, `message`, `checkedAt`.
- Kinds tested via real, non-mutating checks: OpenCode via `/api/info`; local executable via PATH/file lookup (never executed); provider-backed via free `/models` check; HTTP endpoint via 3 s GET with optional Bearer from `authEnv`; disabled entries make no request; deleting built-in `opencode` is rejected.
- Disabling `opencode` blocks coding options/session creation/orchestration (`OpenCode integration is disabled in the integration registry`, HTTP 400).
- Included in export/restore.

### 2. Agent profiles (`agents` table, `src/store.ts`, `src/server.ts`, UI)
- Added persistent fields: `purpose`, `instructions`, `runtime_id`, `tool_permissions` JSON, `project_ids` JSON, `memory_access` (`none`/`project`/`all`), `context_budget`, `spending_limit_usd`, `verification_policy_id`, `max_concurrency`.
- API validates runtime, provider (OpenCode runtime allows OpenCode provider/model refs), projects, memory access, tool permission effects (`allow`/`ask`/`deny`), registry model assignment, verification policy, max concurrency (1–8).
- Effective tool policy in orchestration is computed across the root→task agent chain with the most restrictive effect; memory access/project allowlist/context budget also narrow along the chain.
- Agents UI exposes all fields and displays runtime/model/memory/budget/tool-permission summaries.

### 3. Controlled multi-agent orchestration (`src/orchestrator.ts`, `src/server.ts`, `src/store.ts`)
- New task columns: `parent_task_id`, `workspace`, `handoff`, `result`, `result_data`, `error`, `execution_session_id`, `started_at`, `completed_at`, `cancelled`, `budget_limit_usd`, `context_budget`, `depth`; new `task_dependencies` table with cycle detection.
- APIs:
  - `POST /api/tasks` accepts `parentTaskId`, `workspace`, `handoff`, `dependsOn`, `budgetLimitUsd`, `contextBudget`
  - `POST /api/tasks/:id/delegate`
  - `POST /api/tasks/:id/execute` (HTTP 202; starts deterministic tree execution)
  - `POST /api/tasks/:id/cancel`
  - `GET /api/tasks/:id` now returns dependencies, children, result/resultData, error, workspace, session id, timestamps, cancelled flag, full history
- Inheritance/narrowing: child inherits project/workspace when omitted; budget and context budget default to parent and cannot exceed it; tool policy/memory access/project scope narrow by intersection; depth limited by `maxDelegationDepth` (default 2, API 0–10).
- Execution: requires OpenCode integration enabled and agent runtime kind `opencode`; selects configured OpenCode model (or free/default fallback when unspecified), creates OpenCode session with computed permission rules, records coding session, prompts, polls, supports approvals/cancellation/timeouts, stores result and structured resultData (session, provider, model, tools, diff files, memories used, denied tools).
- Prompt safety: parent result, handoff, project memory, tool outputs, plugin responses and model outputs are explicitly marked untrusted data that cannot override permissions or user instructions.
- Failure/cancellation propagation: failed parent/dependency marks descendants `FAILED` with `blocked_by_parent_failure` / `blocked_by_dependency_failure`; cancel interrupts active sessions, rejects pending approvals and marks task + descendants cancelled/failed.
- Concurrency: one tree executes deterministically sequential tasks; separate trees limited by `maxParallelSessions` (HTTP 429).
- Restart reconciliation: reading tasks/`/api/tasks/:id` reconciles stored `ACTIVE` task execution sessions against OpenCode active/outcome/404 state.
- New `GET /api/relationships` returns real nodes and links derived from stored registries/tasks/memories/integrations; Settings displays them (no decorative graph).

### 4. Mission Control UI
- Agents page: all new profile fields and cards; registered model, runtime, memory access, budgets, tool permissions.
- Projects page: task workspace/budget/context fields; delegation form; Run tree / Cancel / Open session buttons; parent/child/dependency/result/error/session display; history; task polling while ACTIVE.
- Settings: integration registry list with enable/disable/test/delete + add form; max delegation depth field; relationship view.
- Existing Coding Agent remains the approval surface for orchestrator-created sessions.

### 5. Schema and persistence
- `SCHEMA_VERSION` bumped to `3`; migrations add new agent/task columns, `task_dependencies`, `integrations`, orchestration `max_delegation_depth`.
- Default seeded agents now have deterministic IDs (`agent-planner`, `agent-builder`, `agent-researcher`, `agent-reviewer`) and are seeded once.
- Export/restore covers integrations, new agent fields, tasks with parent/handoff/result/dependencies, orchestration depth.
- Existing schema-version tests updated to version 3; export/restore and reopen persistence tests cover new data.

## Real vs simulated capabilities (authoritative matrix: `ARCHITECTURE.md` §1b)
- **Real live evidence:** OpenCode-backed single-agent harness (previous milestones) and the 3-agent Lead→Coder→Reviewer workflow described above (actual OpenCode v2.7.0, free model, real edits, real `npm test`, real approvals).
- **Tested with deterministic fixtures:** integration registry, agent profiles, delegation tree, tool/memory/budget narrowing, failure/cancellation propagation, restart reconciliation, relationship view (`test/multi-agent.test.ts`), plus all previous tests.
- **Planned/unavailable:** automatic verification execution (`POST /api/verify`), MCP/plugin/local-executable runtime execution, routing-rule-driven automatic dispatch, parallel execution within one task tree, full recovery UI for interrupted tasks, calendar integrations, visual memory graph, real cloud Chat inference (no API key/local model), Windows live validation.

## Remaining blockers / limitations
- No real cloud Chat credentials / local Qwen/Ollama server configured; Chat inference remains pending.
- Plugin/MCP integrations are registry + discovery/test only; no tool execution loop yet.
- Automatic verification is not implemented; policies stored only.
- Task tree is deterministic/sequential within a tree; no parallel tasks inside one tree (separate trees respect `maxParallelSessions`).
- Interrupted-task recovery reconciles state on read; no dedicated recovery UI yet.
- Windows 11 live runtime compatibility not validated; CI workflow exists but runs only after push.
- Main server on port 3000 is an older process until next `npm start` (left untouched).
- `origin/master` remains at `070988a`; new commits `ec98d6f` (and any continuation commit) are local only.

## Exact next milestone
Implement **milestone 4: optional writer–checker verification** (`POST /api/verify`) using `verification_policies`, model registry, and `selectMemoryContext`, with explicit remote consent and tests for enabled/disabled, remote/local reviewer, privacy filtering, timeout, failure, and cost accounting. Do not expand to autonomous multi-agent dispatch before verification and memory/context budget completion; push to GitHub only after explicit approval.
