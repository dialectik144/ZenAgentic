# ZenAgentic — Final Integration Audit & Remediation Report

**Audit date:** 2026-12-29  
**Branch & HEAD:** `master` at `4dece410762613d0ee177aac9891e133b278f547` (`Add repository audit findings`), synced with `origin/master` (fast-forwarded cleanly from clean `b755567` at audit start; **0 commits ahead/behind**, local bounded fixes left unstaged and uncommitted per instructions).  
**Historical audit preserved:** `audit/REPOSITORY_AUDIT_2026-12-30.md` (dated to `dd41522`) is preserved untouched as historical evidence.  
**Latest CI state for current HEAD (`4dece41`):**
- GitHub Actions run **`52604657349`** on `4dece41`: **FAILED (5/6 jobs passed)**. `ubuntu-latest` (Node 22, 24, 26) and `windows-latest` (Node 24, 26) passed; `windows-latest` × Node 22 failed 1/146 tests (`dist/test/model-management.test.js:417`, `TypeError: fetch failed` after 20.68 s — transient loopback/socket timeout flake).
- Previous run **`52602764274`** on `dd41522`: **FAILED (5/6 jobs passed)** — `windows-latest` × Node 24 failed 1/146 on `test/store.test.ts:39` (`ConversationStore` ordering on equal millisecond timestamps; **fixed locally in this pass**).
- Last all-green CI run was **`52599372480`** on **`d4fa5cf`** (6/6 pass) — it does **not** verify `3af2505`..`4dece41` or the new local unstaged fixes in this pass.

**Environment:** Ubuntu 24.04 Linux, Node `v22.23.5`, headless Chromium (`1440×900` desktop & `390×844` mobile) against a disposable instance (`http://127.0.0.1:3458`, fresh SQLite DB, no `.env` secrets, no OpenCode daemon running, cleaned up afterward). No paid calls, no credential edits, no running services restarted, nothing staged/committed/pushed.

---

## 1. End-to-End Workflow Integration Matrix (Displayed vs Enforced vs Verified)

| Workflow Requirement | Displayed / Configured | Available & Enforced in Backend | Actually Verified | Honest Gap / Boundary |
| --- | --- | --- | --- | --- |
| **1. Pre-execution task contract** (goal, success condition, constraints, checks, permissions, privacy, cost limit) | Projects `New task` shows goal, details, `successCondition`, allowlisted `successChecks`, `localOnly`/`privacyRestricted`, playbook, project, agent (inline proposed `Coding model` & plain `Tools` scope), collapsed `Advanced` (workspace, budget, context). | Schema v6 persists contract; server validates fixed `test`/`typecheck`/`lint` allowlist, privacy gates, narrow-only tool/budget/context inheritance (`src/server.ts`, `src/orchestrator.ts`). | **VERIFIED** (fixture API `test/closed-loop.test.ts`, `test/task-flow.test.ts`; live UI rendering verified at `1440×900` & `390×844`). | `constraints` is not a dedicated field (lives in details/handoff); `workspace` is free-text instead of a workspace picker; no pre-run USD cost estimate shown before clicking `Run tree`. |
| **2. Material clarification gate** (ask only when unresolved choice changes result; pause execution) | Only Playbook suggestion shows an `ambiguous` hint in the New task form (`src/playbooks.ts:176`), without blocking execution. | **Not implemented** as a general task-clarification subsystem or execution-pause gate (`rg -i "clarif"` returns zero hits in `src/` and `public/app.js`). | **VERIFIED ABSENT** (source inspection). | Intentional boundary / unbuilt feature — earlier prompt ideas about a general clarification gate are **not** present in `4dece41`. |
| **3. Context receipt** (accurate description of context & tools task will receive) | Pre-run: Projects form shows agent's configured `Coding model` and plain `Tools` scope. Post-run: task `History` logs `context_selected` (memory titles, relevance/budget skips, playbook + toolbox count, denied tools, actual model). | `selectMemoriesForAgent` + `loadPlaybookContext` + `computeEffectiveToolPolicy` build the exact prompt/ruleset at execution time (`src/orchestrator.ts`, `src/playbooks.ts`). | **VERIFIED** (fixtures `test/memory-trust.test.ts`, `test/playbooks.test.ts`, `test/agent-profile-execution.test.ts`). | **No pre-execution context receipt** endpoint or UI preview exists; exact memory notes and toolbox files are only visible *after* execution starts in task `History`. |
| **4. Honest cost estimates & enforced budget limits** | Usage/Cost shown on Overview (when >0), Models, Coding session, Settings; unknown costs explicitly labelled `"unknown"` / `"—"`. Spending limits live inside `Settings → Advanced`. | `BudgetTracker` (`src/budget.ts`) reserves estimated spend in-flight and blocks overspend (`402`), blocking unknown pricing whenever a spending limit is active. | **VERIFIED** (fixtures `test/model-management.test.ts`, `test/distributed.test.ts`). Live cloud spend **UNTESTED**. | Coding-session latency is not recorded (`latency_ms: null`); Chat cost is estimated only when `MODEL_PRICING` or model pricing is configured; spending limits remain buried in `Settings → Advanced`. |
| **5. MCP tools** (unavailable by default; allowlisted at call time; consequential approvals) | Integrations & Settings → Advanced show MCP `executionStatus`, permission select (`none`/`allow`/`ask`/`deny`), and manual `Call tool` inputs. | `src/mcp.ts` (`shell: false`, bounded timeout, minimal `PATH` + `authEnv` only) enforces `enabled`, `installed`, `configured`, `permissions.effect === "allow"`, and discovered `tools/list` membership (`POST /api/integrations/:id/call`). | **VERIFIED** (fixture MCP server `test/mcp-integration.test.ts`). Live Windows `.cmd`/`.bat` launch **UNTESTED**. | **Two boundaries:** (a) Owner-initiated manual calls only — **not wired into Chat, Coding Agent, or Projects agent loops**; (b) `permissions.effect === "allow"` is server-wide (no per-tool allowlist or per-call approval gate for consequential MCP tools). |
| **6. Verification truthfulness** (actual results; failed/skipped/missing/inconclusive never appears as success) | Coding Agent `Task review` shows changed-files snapshot, deterministic check exit codes/output, stale-snapshot warning, and optional evidence-backed model review. Projects cards show `Review — unverified` / `checks failed` / `Completed — verified`. | `src/review.ts` runs fixed `npm run test/typecheck/lint` (`shell: false`), `findAlteredTestFiles` blocks verification if test files changed; `PATCH → COMPLETED` returns `400` + `completion_blocked` audit event unless all stated checks passed. | **VERIFIED** (disposable real `npm run test` in `test/review.test.ts` + fixtures `test/closed-loop.test.ts`). | Tasks *without* stated `successChecks` still auto-complete as `not_stated` (not `verified`); `agent.verificationPolicyId`, automatic triggers (`on_code_change`/`always`), and `POST /api/verify` remain unimplemented. |
| **7. Playbook proposals** (remain proposals until user approves) | Projects expanded task detail shows pending proposal rule, evidence, unified diff, and `Approve` / `Reject` / `Revise` controls. | `GET /api/tasks/:id/playbook-proposal` stores `pending` rows in `playbook_proposals`; file untouched until `POST .../approve` (verifies pre-save hash → `409` if stale, writes atomically, re-reads to verify). | **VERIFIED** (fixtures `test/playbook-proposals.test.ts`, `test/playbooks.test.ts`). Live UI with populated `PLAYBOOK_DIR` **UNTESTED**. | **Symlink escape defect in `src/playbooks.ts` `resolveInside()` fixed in this pass** (canonical `realpathSync` + regression tests). `PLAYBOOK_DIR` still requires server restart; proposals are excluded from JSON export/import. |

---

## 2. Workload-Aware Model & Subagent Selection Audit

### What Exists Today (`VERIFIED` in `src/routing.ts`, `src/store.ts`, `src/orchestrator.ts`)
- **Registries:** Providers (`provider_configs`), Models (`models`: declared `capabilities`, `verifiedCapabilities.chat`, nullable `contextLimit`/`outputLimit`/`supportsTools`/`supportsStructuredOutput`/`supportsImageInput`, optional USD pricing, `runtimeId`, `locationClass`), Agents (`agents`: role, purpose, instructions, model override/registry pin, tool/memory/budget/concurrency caps), and Routing Rules (`routing_rules`: seeded `planning`, `coding`, `research`, `review` with `manual`, `low_cost`, `low_latency`, `local_only`, `privacy_restricted` strategies).
- **Evidence aggregation (`GET /api/routing/evidence`, `GET /api/routing/recommendations`):** Aggregates real deterministic check pass rates from executed coding tasks (by provider + model + role/taskType) alongside reported OpenCode cost and global chat/review latency, keeping missing/estimated data strictly separate. Recommendations are advisory (`requiresReview: true`, `appliesAutomatically: false`, requiring `≥3` measured outcomes).
- **Delegation (`POST /api/tasks/:id/delegate`, `POST /api/tasks/:id/execute`):** Explicit, user-created parent→child task trees (`maxDelegationDepth` default `2`), sequential within a tree, bounded by `maxParallelSessions` (default `1`) and per-agent `maxConcurrency`.

### Can ZenAgentic Recommend a Workload-Aware Model + Subagent Configuration Today?
- **Model selection:** **Partially (advisory/API only).** `src/routing.ts` can rank eligible models by declared capabilities, privacy, budget, cost, latency, and opt-in recorded check evidence (`useEvidence: true`). **Limitation:** Zero everyday UI workflows (Chat, Coding Agent, Projects) dispatch via `routing_rules` or surface recommendations at task-creation time; coding-session latency is never recorded (`latency_ms: null`); and tool/structured/image capabilities are declared-only (never probed).
- **Subagent / delegation selection:** **No — manual only.** There is no coordinator or heuristic that recommends whether a task needs 1 model vs planner/worker/reviewer delegation, nor any recorded coordination-overhead metric (extra handoff tokens, multi-session latency, approval round-trips).

### Honest Assessment: Single Model vs Planner/Worker/Reviewer Delegation
- **One model / single session is enough when:** the task is bounded to a single repo/module, has clear acceptance criteria or deterministic checks (`test`/`typecheck`/`lint`), fits comfortably inside one context window, and requires the same permission envelope throughout. Adding a separate planner or reviewer session here multiplies token spend, wall-clock latency, and human approval interruptions without improving reliability.
- **Planner → Worker → Reviewer delegation justifies its overhead only when:** (1) permission separation matters (read-only Planner/Reviewer vs edit/shell-enabled Worker), (2) a large multi-step change benefits from freezing a human-reviewed plan before edits begin, or (3) high-risk changes warrant an independent reviewer model with different failure modes after deterministic checks pass.

### Smallest Evidence-First Next Step (No Fabricated Rankings or Hardcoded Splits)
1. **Record coding-session duration (`latency_ms`)** on `usage_events` when OpenCode sessions complete (reusing existing `usage_events.latency_ms` column — currently `null` for coding sessions).
2. **Surface existing `GET /api/routing/recommendations?taskType=...&projectId=...`** as a subtle, opt-in advisory hint next to the agent/model selector in Projects/Chat **only when `≥3` measured outcomes exist**, always keeping the user's explicit choice and budget authoritative.
3. **Do not add automatic subagent spawning** until single-session vs delegated outcomes (pass rate, total tokens, total cost, wall-clock time) are recorded and comparable across real workloads.

---

## 3. Prioritised Findings

Classifications: **Verified defect**, **Unverified concern**, or **Design suggestion**.

### P1 — High Priority

1. **[FIXED IN THIS PASS] Playbook & toolbox symlink containment bypass**
   - **Classification:** Verified defect (boundary defect, originally `REPOSITORY_AUDIT_2026-12-30.md` P1)
   - **Evidence:** `src/playbooks.ts:110-114` `resolveInside()` previously checked only lexical `path.resolve()` while `statSync()`/`readFileSync()` followed symlinks.
   - **User impact:** A symlink inside `PLAYBOOK_DIR` or a workspace toolbox reference could read a file outside the configured directory into task context.
   - **Confidence:** `VERIFIED`
   - **Remediation applied:** `resolveInside()` now canonicalises both root and target via `realpathSync()` and enforces canonical prefix containment; regression test added in `test/playbooks.test.ts` covering both playbook and toolbox symlink escapes (pass).

2. **[FIXED IN THIS PASS] Non-deterministic conversation ordering on equal-millisecond timestamps (Windows CI P1)**
   - **Classification:** Verified defect (confirmed in `src/store.ts:1358`; failed `windows-latest × Node 24` in CI run `52602764274` on `dd41522`)
   - **Evidence:** `listConversations()` ordered by `updated_at DESC, created_at DESC` with no `rowid DESC` tie-breaker.
   - **User impact:** Rapidly created conversations could appear out of order and flake CI on Windows.
   - **Confidence:** `VERIFIED`
   - **Remediation applied:** Added `c.rowid DESC` tie-breaker in `src/store.ts:1358` and deterministic tied-timestamp regression test in `test/store.test.ts` (pass).

3. **Latest CI run (`52604657349` on `4dece41`) failed on `windows-latest × Node 22` (`model-management.test.ts:417`)**
   - **Classification:** Verified defect / Unverified concern (transient Windows socket/timing flake; not reproduced on Linux)
   - **Evidence:** `gh run view 52604657349 --log-failed`: `not ok 76 - API: unified model management...`, `duration_ms: 20683.5572`, `TypeError: fetch failed` (5/6 other jobs passed, including Windows Node 24 and 26).
   - **User impact:** CI on `master` is red for `4dece41`.
   - **Confidence:** `VERIFIED` (failure observed) / `INFERRED` (transient Windows loopback timeout)
   - **Recommendation:** Re-run CI after pushing the local fixes and inspect `test/model-management.test.ts:417` if the Windows Node 22 `fetch failed` recurs.

### P2 — Medium Priority

4. **[FIXED IN THIS PASS] Mobile Chat composer squeezed textarea to ~125px & mobile topbar pill hard-clipped**
   - **Classification:** Verified defect (`REPOSITORY_AUDIT_2026-12-30.md` P2 & `UX_MASTER_AUDIT.md` M2/O1)
   - **Evidence:** Live `390×844` inspection before fix showed `#input` squeezed to `~125px` beside `Attach image` + `Send`, and `#globalProviderBadge` hard-clipped to `"Local Qwen · Disc"`.
   - **User impact:** Cramped phone typing on the primary Chat workspace and broken pill truncation on every phone screen.
   - **Confidence:** `VERIFIED`
   - **Remediation applied:** Updated `@media (max-width: 820px)` in `public/styles.css` so `.composer` wraps with full-width `#input` (`order: -1; flex: 1 1 100%`) above a compact `Attach image` + `#chatImageChip` + `Send` row, and wrapped `#globalProviderBadge` text in `<span class="pill-text">` (`public/app.js:412`) with `text-overflow: ellipsis`. **Verified live in Chromium at `390×844` and `1440×900`:** mobile `#input` is now `333px` wide, pill truncates cleanly to `"Local Qwen · ..."`, desktop composer stays a single row (`945.6px` textarea), zero horizontal overflow.

5. **MCP tools are manual-call-only and use server-wide `allow` rather than per-tool allowlist/approval**
   - **Classification:** Verified defect (relative to end-to-end integration goal) / Architectural boundary
   - **Evidence:** `src/server.ts` (`POST /api/integrations/:id/call`), `src/mcp.ts`, `CONTINUATION.md:82`.
   - **User impact:** Enabling/testing an MCP server has zero effect on Chat, Coding Agent, or Projects agents; granting `allow` on an MCP integration permits every discovered tool on that server without per-tool or consequential-action approval.
   - **Confidence:** `VERIFIED`
   - **Recommendation:** Before wiring MCP into any agent loop, add per-tool `allow`/`ask`/`deny` overrides (reusing `toolPermissions` semantics) and untrusted-output framing. (Consequential permission-model design — do not change silently.)

6. **Routing rules, evidence recommendations, and direct Coding Agent remain disconnected**
   - **Classification:** Design suggestion / Verified integration boundary
   - **Evidence:** `public/app.js` never sends `routeTaskType` from Chat/Projects; `POST /api/coding/sessions` reads OpenCode's live list only and ignores ZenAgentic `models.enabled`, Agent Profiles, and Memory.
   - **User impact:** Configured routing rules and evidence recommendations do not affect everyday UI runs; Coding Agent behaves separately from Projects/Agents/Models.
   - **Confidence:** `VERIFIED`
   - **Recommendation:** Record `latency_ms` on coding usage events first, then expose opt-in advisory recommendations in Projects/Chat; keep Coding Agent's direct-OpenCode scope clearly labelled until unified.

7. **Settings → Advanced duplicates 4 full registries (`22,025px` mobile) and buries Spending Limits**
   - **Classification:** Design suggestion
   - **Evidence:** Live browser measurement at `390×844` (`UX_MASTER_AUDIT.md` M5): Settings Advanced duplicates Providers, Models, Runtimes, and Integrations.
   - **User impact:** High cognitive load; spending limits are hidden inside Advanced instead of beside Usage & Cost.
   - **Confidence:** `VERIFIED`
   - **Recommendation:** Remove the 4 duplicated registries from Settings (link to Models/Integrations instead) and promote `Execution and budget limits` beside `Usage & estimated cost`.

### P3 — Low Priority / Fixed Historical Findings

8. **Clarification gate & pre-execution context receipt are not implemented**
   - **Classification:** Intentional product boundary / Design suggestion
   - **Evidence:** Verified absent in `src/` and `public/app.js`; only playbook ambiguity hints and post-execution `context_selected` task history exist.
   - **Confidence:** `VERIFIED`
   - **Recommendation:** Add a read-only pre-execution context preview (`GET /api/tasks/:id/context-preview` reusing `selectMemoriesForAgent` + `loadPlaybookContext` + `computeEffectiveToolPolicy`) before adding any new clarification workflow.

9. **Older findings confirmed FIXED (not reopened)**
   - **Overview OpenCode false `Ready` (`UX_MASTER_AUDIT.md` M1):** Fixed in `3af2505`; **verified live in Chromium (`1440×900`)** on `http://127.0.0.1:3458` — now displays `Enabled — not checked` with `"Run Test in Integrations to check the live OpenCode service before starting a coding task."`
   - **Windows CRLF `frontend-routes` failure:** Fixed in `d4fa5cf` (confirmed passing on Windows Node 22/24/26 in CI runs `52599372480`, `52602764274`, `52604657349`).
   - **Phase-1 UX defects (Settings `<details>` collapse, Relationship Map `Open Tools` + missing nodes, raw JSON on primary surfaces, Devices input/pill styling, favicon 404):** All confirmed fixed in `b2f664b`.

---

## 4. Changes Made in This Pass (Unstaged, Uncommitted)

1. `src/store.ts`: Added `c.rowid DESC` tie-breaker to `listConversations()` (`ORDER BY c.updated_at DESC, c.created_at DESC, c.rowid DESC`).
2. `test/store.test.ts`: Added regression test `"listConversations orders deterministically when updated_at and created_at tie"`.
3. `src/playbooks.ts`: Hardened `resolveInside()` with `realpathSync()` canonical containment on both base and target paths so symlinks cannot escape `PLAYBOOK_DIR` or `workspaceDir`.
4. `test/playbooks.test.ts`: Added regression test `"playbooks: symlinks escaping playbookDir or workspaceDir are rejected"` (gracefully skips only if host denies `symlinkSync`).
5. `public/styles.css` & `public/app.js`: Wrapped mobile `.composer` (`≤820px`) so `#input` gets full width on row 1 above `Attach image` + `#chatImageChip` + `Send`, and wrapped `#globalProviderBadge` label in `<span class="pill-text">` with `text-overflow: ellipsis`.
6. `CONTINUATION.md`: Reconciled the stale `Verified current state` header against live `4dece41` / CI run `52604657349` and recorded this audit + bounded fixes.

---

## 5. Exact Check Commands & Actual Results

1. `npm run typecheck` → exit `0`
2. `node --check public/app.js` → exit `0`
3. `npm run build` → exit `0`
4. `node --test dist/test/store.test.js dist/test/playbooks.test.js dist/test/playbook-proposals.test.js dist/test/chat-workspace.test.js dist/test/frontend-routes.test.js dist/test/ux-audit-phase1.test.js` → **27/27 pass, 0 fail, 0 skipped** (includes both new regression tests).
5. Live headless Chromium verification on disposable `http://127.0.0.1:3458` (`1440×900` & `390×844`):
   - Overview `CODING RUNTIME (OPENCODE)`: `Enabled — not checked` — **PASS**.
   - Mobile topbar pill (`390×844`): `.pill-text` `99.41px` truncating cleanly as `"Local Qwen · ..."`, no overlap/overflow — **PASS**.
   - Mobile Chat composer (`390×844`): `#input` `333px` full width on row 1, `Attach image` (`109.39px`) + `Send` (`61.44px`) on row 2, zero horizontal page overflow — **PASS**.
   - Desktop Chat composer (`1440×900`): clean single row (`#input` `945.58px`), no regression — **PASS**.

---

## 6. Unresolved or Unverified Areas (`UNTESTED`)

1. **GitHub Actions CI on the new local fixes:** Local changes are unstaged/uncommitted per instructions, so no CI run has verified them yet; `4dece41` itself is currently red on `windows-latest × Node 22` (`model-management.test.ts:417`).
2. **Physical Windows 11 execution & live `.cmd`/`.bat` MCP stdio launch:** Only Ubuntu 24.04 Linux (`Node v22.23.5`) was executed locally.
3. **Live OpenCode Coding Agent, live Chat/Image/Model-Review inference, and populated Playbook/MCP/Worker UI:** No OpenCode daemon, local inference server, cloud API keys, `PLAYBOOK_DIR`, or remote workers exist in this audit VM; all execution paths for those remain verified by fixtures and prior Termux live notes only.
4. **Consequential design gaps intentionally left unedited:** General clarification gate, pre-execution context receipt, per-tool MCP allowlist/approval + agent tool loop, automatic UI routing dispatch, `POST /api/verify`, and Settings registry de-duplication.
