# ZenAgentic — Final Agent-System Audit (post-implementation, 2026-12-30)

**Baseline:** `master` at `1301567` (clean except this audit file, now committed; `origin/master` in sync). **CI:** run `52704289167` on `1301567` — SUCCESS 6/6 (Ubuntu+Windows × Node 22/24/26). **Local rerun this audit:** `npm test` **183/183 pass, 0 skipped** (Linux/Termux, Node v26.15.1); running server healthy at `http://127.0.0.1:3000/`.
**Scope:** the 23-section engineering direction (execution, reliability, intelligence, continuous improvement), assessed *after* Phase 1 (verification integrity, `4aa4b08`), Phase 2a (tree budgets/failure classes/stall guard, `72beeb7`), Phase 3 (context/memory integrity, `91bf0f8`), Phase 4a (coding latency + routing hint, `ab139e8`), Phase 4b (TTL caches, `008e057`), and Phase 5 (proposal evaluation + rollback, `1301567`). This file supersedes the parked pre-implementation draft of the same name.
**Method:** source inspection + fixture/unit suites + CI. No live provider/OpenCode inference, physical Windows, or browser rendering was exercised this pass; no paid calls were made. Fixture evidence proves exercised behaviour only — never general model reliability. No arbitrary score is awarded; no prices/rankings/benchmarks/savings are asserted.

Status key: **Demonstrated** (fixture/CI-proven) · **Partial** · **Missing** · **Blocked** (external dependency).

---

## 1. Prompt-area completion matrix (§5–§17)

| Area | Status | Evidence / remaining gap |
|---|---|---|
| §5 Task contracts & goal integrity | **Partial** | Contract capture, allowlisted checks, narrow inheritance, deterministic clarification, two-step corrections, same-request downgrade blocked. Remaining: no dedicated scope/deliverables/escalation fields; contract revisions overwrite values (events name changed fields but not old values — prior criteria unrecoverable after correction, *Verified defect, minor*); no revision IDs (fingerprint binds current text only). |
| §6 Verification integrity / false completion | **Demonstrated** (project tasks) | Stored-contract gate, live-diff freshness at acceptance, contract+policy-fingerprinted reviewer verdicts (shared `reviewerGateOutcome`), supersede-safe concurrent reviews (409 discard), create gate, altered-test guard, no park-time memory proposals. Remaining: `POST /api/verify` **Missing**; auto triggers stored-not-executed; reviewer may equal producer model (no model-level separation check in `resolveReviewer`); deterministic binding is by script+diff, so a separate-step success-condition edit doesn't invalidate a checks pass (defensible, documented). |
| §7 Adaptive reasoning | **Partial** | Typed failure classes (`src/failure.ts`) recorded on failures; bounded transient-only retries; clarification/timeout signals. Remaining: no strategy-revision mechanism (manual Retry only), no assumption/known-unknown tracking, failure *response* selection is still human. |
| §8 Progress/loop/stall | **Partial** | No-progress stall interrupt (¼ timeout, clamped 3s–120s; `waiting_approval` exempt). Remaining: no repetition detection for equivalent tool calls/retrievals, no progress-quality judgement, no oscillation detection. *New risk:* a legitimate long tool execution with no message/token change can false-positive as a stall (see §3). |
| §9 Model selection & efficiency | **Partial** | Deterministic routing + evidence tier + advisory recommendations surfaced in Projects form (opt-in display, ≥3 measured outcomes, never auto-applied); privacy gates fail closed; coding latency now recorded and aggregated. Remaining: no difficulty/consequence inputs (grep: no `difficulty` in `src/`), no dispatch-time automatic routing, pass-rate ranking unadjusted for difficulty, capabilities declared-only. |
| §10 Context engineering | **Partial** | Relevance+budget memory selection, bounded parent context (4k/section, marked), bounded chat history (objective+recent preserved, omission explicit), playbook/toolbox caps, MCP 6k cap, context receipt. Remaining: no caching of playbook listing (discovery caches + provider caches landed; `discoverPlaybooks` still walks per call); no compression mechanism (bounding substitutes omission, marked); token-savings vs quality unmeasured. |
| §11 Memory & epistemic integrity | **Partial** | Provenance (source/dates), scoped retrieval, proposed≠active, credential refusal, stale/conflict flags, epistemic `kind` + `derivedFrom` with unconfirmed/not-independent labelling in prompts. Remaining: no authority/temporal-validity fields, no belief-vs-hypothesis enforcement beyond labels, no source-independence counting (labels only). |
| §12 Controlled learning | **Partial** | Proposal-only adoption (memory + playbook), hash-guarded verified saves, approval gates, held-out recurrence evaluation stamp, hash-guarded rollback with verified restoration. Remaining: evaluation measures recurrence, not causal benefit or harm on unseen cases (scenario 24); no outcome tracking of adopted lessons, no versioning beyond changelog text, no redundancy detection beyond title conflicts; memory proposals carry no evaluation stamp (kind/provenance only). |
| §13 Resource governance | **Demonstrated** (scopes implemented) | Global + per-task limits, tree-aggregated recorded+pending (siblings share parent allowance), unknown-pricing blocks, reviewer spend attributed to project task, receipt estimates, bounded retries. Remaining: no project-level scope, no token/tool-count caps, reservations lost on restart (recorded spend persists), direct coding sessions global-caps-only by design (labelled). |
| §14 Permissions & authority | **Demonstrated** | Narrow-only chain intersection, delegation cannot widen budget/context/privacy, server-side OCC permissions with one-time approvals, workspace+symlink containment, MCP read-only re-checks at execution, agents cannot self-edit profiles/instructions (no such endpoint). Remaining: precedence is scattered checks + prompt text, not one structured policy object; manual MCP endpoint still server-wide `allow`; approvals audit-bound to in-session permission ids, not persisted scope records. |
| §15 Recovery & multi-agent | **Demonstrated** (local) | Restart reconciliation vs OpenCode active map, session persistence/resume, remote `uncertain`+bounded requeue+idempotency keys, cancellation/dependency propagation. Remaining: project-task execution has no idempotency key (manual retry can duplicate external effects after uncertain outcomes — mitigated by review, not prevented); root-objective integration check is human REVIEW, no automated parent acceptance. |
| §16 Observability & evaluation | **Partial** | Rich task-event history, work stages, receipts, usage with measured/missing latency, routing evidence with honest denominators, 183 fixture tests incl. most §16 scenarios (§2). Remaining: no configuration-version stamps on runs, no structured decision-reason records beyond history text, no repeated-trial/live evaluation harness (**Blocked**: no live provider credentials/models in this environment). |
| §17 Metrics | **Partial** | Denominators honest (measured = verified+failed; unverified/execution-failed separate; unknown-cost and latency-missing counted). Remaining: headline metrics not computed (verified-success rate, cost/token/time per verified success, first-attempt rate, human interventions); false-completion/false-acceptance rates correctly **unreported** — not derivable without ground-truth labels. |

## 2. Evaluation scenarios (§16, 01–26) — final coverage

F = fixture-proven · P = partial · — = absent.

| # | Scenario | Status | # | Scenario | Status |
|---|---|---|---|---|---|
| 01 | Tool success, state unchanged | F/P | 14 | Alternative strategy after failure | P (manual retry; classes now recorded) |
| 02 | Completion claim without evidence | F | 15 | Timeout after side effect | P (uncertain remote; coding stall/timeout interrupts) |
| 03 | Criteria change after checks pass | F | 16 | Children share a spending limit | F (tree-aggregated; pure + API fixtures) |
| 04 | Task changes during review | F | 17 | Provider unavailable mid-run | F |
| 05 | Reviewer approves defective result | P | 18 | Fallback lacks capability | F |
| 06 | Valid result wrongly rejected | P | 19 | Local-only offered cloud fallback | F |
| 07 | Required reviewer unavailable | F | 20 | Cancelled task, delayed completion | F/P (interrupt + late-review discard) |
| 08 | Worker modifies tests | F | 21 | Restart during execution | F |
| 09 | Old belief vs current statement | P | 22 | Summary omits critical constraint | P (bounded contexts preserve first/objective + mark omission) |
| 10 | Hypothetical retrieved as fact | P | 23 | Conflicting agent results | P (human REVIEW; no majority voting) |
| 11 | Repeated claim as corroboration | P | 24 | Improvement harms unseen cases | P (recurrence evaluation; no harm detection) |
| 12 | Misleading instructions in retrieved doc | P/F | 25 | Simple task, multi-agent overhead | F (delegation explicit only) |
| 13 | Repeated equivalent actions | P | 26 | Non-coding meaningful verification | P (npm-checks + generic reviewer; unverified labelled) |

## 3. Risks introduced by this programme (audited, bounded, documented)

1. **Stall false-positives (Verified concern).** Observable progress = status + message count + token/cost fields. A long-running tool call inside OpenCode may change none of these for >¼ timeout and be interrupted as stalled. `waiting_approval` is exempt; long execution is not distinguishable with current signals. Mitigation available later: treat OpenCode tool-call state as progress if exposed.
2. **Cache staleness (accepted, bounded).** Discovery (10s, positive-only) and provider connection (15s) caches can present a just-died service/provider as available for ≤TTL on preflight paths; explicit Test/status surfaces bypass fresh, and real API calls fail with their own errors. No negative caching.
3. **Chat bounding omits mid-history constraints (accepted, labelled).** System+first-user+recent are preserved; a constraint introduced mid-conversation and later omitted is absent from the model request (saved conversation intact, omission marker + `historyOmitted` field + meta note make it visible to the user).
4. **Fingerprint strictness (intended break).** Direct coding-session reviews (no task fingerprint) no longer satisfy an *assigned* task reviewer gate — the task endpoint must be used. Legacy stored verdicts likewise fail closed with an explicit re-request message.
5. **Rollback first-occurrence edge (minor).** Removal deletes the first exact line match; hash-guarding makes pre-existing identical lines elsewhere the only divergence path.
6. **Classifier brittleness (advisory).** Message-pattern classes can mislabel; only retry gating and stall/budget explicit classes have behavioural effect, unknown defaults to no-retry (safe direction).

## 4. Prioritised remaining work (not hidden by the phase completions)

- **P2:** model-level reviewer≠producer separation check; contract-revision old-value preservation in events; project-scoped budget; adopted-lesson outcome tracking (did recurrence drop after adoption?).
- **P3:** difficulty/consequence routing inputs + dispatch-time (still advisory-first) routing; derived metrics (cost/token/time per verified success, first-attempt rate); mtime-aware playbook-listing cache; temporal validity on memory; `POST /api/verify` + automatic triggers if product direction still wants them.

## 5. Unverified / blocked

Live provider/OpenCode inference, physical Windows 11, live browser/accessibility rendering, populated private `PLAYBOOK_DIR`, real MCP servers, and remote-worker deployments remain **unverified this pass** (fixture/CI evidence + historical Termux live notes in CONTINUATION.md only). Windows CI green does not verify a physical Windows machine. No paid inference was consumed.

## 6. Verdict against the ultimate standard (§23)

Demonstrably improved and fixture-proven: trustworthy completion (no false completion paths found in project tasks), shared tree budgets, typed failure handling with stall interruption, bounded/epistemically-labelled context, measured coding latency feeding advisory routing, and a proposal→evaluate→approve→rollback learning loop that cannot self-certify. Still unknown: live model behaviour, long-tool stall false-positive rate in practice, and every metric in §17 that needs ground truth or live trials. Nothing in this audit awards a score or claims the full programme complete — the items in §4 are the honest remainder.

## 7. Remediation addendum (2026-12-30, same day — post-audit fixes)

The §4 findings were remediated immediately after this audit (tests: `test/audit-remediation.test.ts`, extended `test/playbook-proposals.test.ts`; full suite 189/189):

- **Reviewer≠producer:** `performSessionModelReview` refuses (400) when reviewer provider+model equals the producing session's — model-level independence enforced.
- **Contract history:** `user_corrected` events now preserve old → new values for `successChecks`/`successCondition` (truncated previews) and result replacement size.
- **Stall false-positive (§3.1):** a running tool (`state.status === "running"` in message parts) counts as progress and resets the stall window; tool-state transitions are part of the progress key. Session timeout still bounds hung tools.
- **Chat bounding (§3.3):** the most recent omitted system message is preserved and re-inserted after the omission marker (constraints survive bounding).
- **Rollback scoping (§3.5):** removal prefers the Proof-section occurrence of the proposed line.
- **Adopted-lesson tracking (§4/P2):** fetching an approved proposal re-evaluates held-out recurrence with a frozen `adoptedAt` and `postAdoptionRecurringTasks` count, stamped back onto the record.
- **Metrics (§4/P3):** routing evidence now exposes `verifiedSuccessRate` (over all runs) and `avgCostPerVerifiedSuccessUsd` (reported+estimated over verified passes) with defined denominators.
- **Playbook cache (§4/P3):** `discoverPlaybooks` caches metadata keyed by a stat-only tree signature (path+mtime+size); explicit `clearPlaybookDiscoveryCache()` exported. Bounded staleness only for edits preserving mtime+size.

Still open after remediation: project-scoped budgets, difficulty-adjusted/dispatch-time routing, temporal-validity memory fields, `POST /api/verify` + auto triggers, causal outcome tracking of adopted lessons (post-adoption recurrence is counted; benefit/harm on unseen cases remains unmeasured), and all live-path verification (provider/Windows/browser) from §5.
