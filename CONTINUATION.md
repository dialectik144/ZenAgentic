# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** the API-integration-recovery commit (legacy-DB startup fix + frontend route inventory test) on top of `854d3a9` (audit fixes) and `1590e6d` (distributed execution); **nothing new pushed** (approval required).
- **GitHub state (verified 2026-12-29 via `git fetch` + `gh api`):** `origin/master` = `070988a` (`Update continuation notes for model management and routing milestone`); local `master` is **ahead by 9 commits**. The one CI run on the pushed commit is **52520150723** — see Windows status below.
- **Working tree:** clean after the recovery commit.
- **Running process:** **current build**, restarted 2026-12-29 for model discovery (ZenAgentic only; OpenCode untouched) on `http://127.0.0.1:3000`. Pre-restart DB backup copies are session-local under `/tmp/opencode/zen-pre-*/`; the live DB migrated in place.

## Model selection → real execution (2026-12-29)

- **Chat:** selecting a registry model (directly or via routing) now preflights the provider with the free model-list check: disconnected provider or model-not-listed → clear HTTP 400 naming the selection, **no substitute model is used** and no inference is attempted. Disabled model/provider rejections unchanged. Providers that list nothing (`modelAvailable: null`) are not rejected on listing grounds. Configured routing fallbacks remain explicit policy (recorded in `routing.selectionReason`).
- **Coding Agent:** already offered only live-listed OpenCode models and revalidates server-side on session create (400 if unavailable) — unchanged, re-verified live (81 models for this workspace, agents build/plan).
- **Agent/task execution:** explicit model override is a strict pin (must be offered by OpenCode here, else the task fails and no session is created). A registry assignment pins execution when its provider is actually offered by OpenCode (disabled or unlisted → clear failure, no substitute); when its provider is a ZenAgentic-only provider, the assignment is saved configuration for chat/routing and OpenCode execution uses the documented free/default fallback — now **recorded in the task's `context_selected` history** (`model selection: …`) rather than silent. Agents UI Execution row distinguishes registry-pinned / override-pinned / unpinned / non-OpenCode-runtime, matching this behaviour.
- **Tests:** `test/model-selection.test.ts` (deterministic **fixtures**, labelled as such): selected registry model actually sent to provider; disabled, not-listed, and disconnected selections rejected with zero inference attempts; persistence across DB reopen; agent registry pin available→executes with exactly that model, unavailable→fails with no session created, disabled→fails, unpinned→recorded default fallback. One existing budget fixture corrected to list its model. No live inference was run or paid for; live evidence is the disconnected Local Qwen rejection above plus the live OpenCode options listing. No tool-support claims added (capabilities remain declared-vs-verified as before).
- ZenAgentic restarted once for the backend change (no active ops; DB backed up under `/tmp/opencode/zen-pre-selection/`; completed coding session preserved).

## Dynamic model discovery (2026-12-29)

- **Provider discovery:** `GET /api/providers/:id/discovered-models` runs the existing free connection check (`GET /models` / Anthropic `/v1/models`, incl. Ollama's OpenAI-compatible listing) and returns each listed model with **distinct states**: `discovered` (endpoint listed it), `configured` (registry profile exists), `inferenceTested` (registry profile has verified `chat` from a real reply) — plus status/latency/location class. Provider checks now return the full model list (message text stays capped). Nothing is inferred from model names; no inference is run or paid for.
- **OpenCode discovery:** `GET /api/opencode/models?directory=…` reuses the existing OpenCode client/harness (workspace validated like coding sessions) and returns live chat models with free/cost flags. Live-verified 2026-12-29 against the real local OpenCode service: **81 models** for this repository directory. Models view has an OpenCode discovery card (directory picker defaulting from Coding workspaces); selection still happens in Coding Agent.
- **Models UI:** per-provider “Discover models” (refresh re-runs it), a search filter over discovered lists, state chips per model, and “Add to registry” for discovered-but-unconfigured models (reuses `POST /api/registry/models`). Manual model entry form unchanged for providers without discovery. Static files are disk-served, so the UI updated without restart; the backend endpoints needed one ZenAgentic-only restart (no active ops; DB backed up to `/tmp/opencode/zen-pre-discovery/`; completed coding session preserved).
- **Tests:** `test/model-discovery.test.ts` uses **deterministic local fixtures only** (fake OpenAI-compatible + fake OpenCode servers) — connected/disconnected/malformed/500 providers, state transitions, selection persistence across store reopen, manual-entry independence, OpenCode directory validation, UI wiring source checks. Fixture results are labelled as such and are not live-inference evidence; the only live evidence is the OpenCode listing above and Local Qwen's honest `disconnected` + empty list (`127.0.0.1:8080` still not running; nothing installed/downloaded).
- **Limits:** providers that don't implement a model-list endpoint report an honest empty list with the check message; Anthropic/OpenAI-compatible/Ollama listing shapes are handled by the existing check parsers; discovered list is uncapped in the API (UI filters via search).

## Mobile-first UI pass (2026-12-29)

- **Not visually verified:** no screenshots were available to the agent in this session and no browser/screenshot tooling exists in the environment (none installed, per instructions). All checks below are source-level assertions plus live HTTP serving checks — **no viewport rendering is claimed**.
- **CSS (`public/styles.css`):** added the missing `.table-wrap` rule (horizontal scroll) and `.table` styling — Devices tables previously had no CSS and overflowed the page; at ≤820px forms (`.form-grid`), provider cards (`.provider-list`), and `.two-col` grids now stack to one column, primary form actions go full-width, fields get `min-width: 0` so grid items cannot clip/overflow, and long mono/URLs wrap.
- **Model states:** Models view provider rows now show enabled / configured / connected / inference-ready as separate labelled values (from the same real status data; “not checked/not tested” when unknown), and model rows show an inference-ready chip from verified capabilities. Chat's detailed checklist is unchanged.
- **Agents wording reconciled with the backend:** removed the false “Agent execution is not yet implemented / No agent can run commands…” notice and the Settings “About” equivalent. Control­led OpenCode task-tree execution is implemented (Projects); the Agents view now says exactly that, notes approvals, marks non-OpenCode runtimes as configuration-only in both the form hint and the per-agent Execution row (matching `executeTaskNode`, which rejects non-OpenCode runtimes).
- **Advanced settings:** Settings' registry/routing section is folded into a collapsed `<details class="advanced">` (still fully functional when opened); several long explanatory hints (Models notice, provider/model registry hints, storage paragraph) were shortened without changing meaning.
- **Verified:** typecheck, 73/73 tests (incl. new static checks in `test/frontend-routes.test.ts` for the table-wrap rule, ≤820px stacking, full-width primary actions, honest Agents text, separate model states, collapsed advanced section), build, `node --check public/app.js`, and live HTTP serving of the new CSS/JS from the running server (static files are disk-read; no backend change or restart needed).
- **Not verified:** rendered layout/readability/tap targets at any actual viewport; visual regression of any kind. The supplied design-reference screenshots were not available to the agent.

## API integration recovery (2026-12-29)

- **Symptom:** Android UI showed "Unknown API endpoint" on Agents, Calendar, Integrations, Settings, Devices; Coding Agent/Projects/Models/Memory/Inbox loaded.
- **Root cause (confirmed):** stale running process. Static files are read from disk per request (fresh `public/app.js`), but API routes come from the long-running process's in-memory build, which predated `/api/models`, `/api/integrations`, `/api/relationships`, `/api/workers`, `/api/remote-tasks`. Each failing page `Promise.all`s one of those (Calendar → integrations; Agents → models; Settings/Integrations → relationships; Devices → workers), so the whole view failed while older-route pages worked. No missing routes in the current build: a full inventory of **78 frontend method+path pairs** (`test/frontend-routes.test.ts`) reaches real handlers (handler-specific 4xx for dummy IDs expected; zero catch-all "Unknown API endpoint").
- **Fix:** (1) rebuilt and restarted only ZenAgentic after confirming no active operation (sole coding session `completed`, no ACTIVE tasks) and backing up the DB; OpenCode process/sessions/permissions untouched and preserved (completed session still listed, status `completed`). (2) Restart exposed a real bug: startup crashed on the legacy live DB (`no such column: parent_task_id`) because `idx_tasks_parent` was created in the initial schema block before `ensureColumn` migrations. Fixed by creating that index after migrations (+ defensive `agents.description/provider_id/model` column guards). Regression test with a legacy-shaped DB in `test/audit-fixes.test.ts`.
- **Verified live after restart:** `/api/health`, `/api/agents`, `/api/models`, `/api/integrations`, `/api/relationships`, `/api/workers`, `/api/remote-tasks`, `/api/registry`, `/api/usage`, `/api/errors`, `/api/tasks`, `/api/projects`, `/api/dashboard` all HTTP 200; UI serves the Devices view.
- **Agent CRUD/persistence:** verified on a disposable instance (create → read → patch → process restart → renamed value persisted → delete → handler 404). Existing multi-agent tests also cover persistence.
- **Local Qwen:** `http://127.0.0.1:8080/v1/models` connection refused — **configured, disconnected** (provider status reports exactly that; Ollama likewise disconnected, cloud providers unconfigured). Nothing installed or downloaded.

## Actual validation results (this environment)

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3.
- `npm run typecheck` → exit 0
- `npm test` → **80 tests, 80 pass, 0 fail** (locally, Node 26; includes route-inventory/mobile source checks, legacy-DB regression, model discovery, and new `test/model-selection.test.ts`)
  - Previous 65 tests preserved and passing (schema-version assertions updated 3→4; routing fixture gained `locationClass: null`; no behavioural regressions).
  - New `test/audit-fixes.test.ts` (5 tests): compiled-test discovery via `scripts/run-tests.mjs`; non-loopback bind requires `ZENAGENTIC_AUTH_TOKEN`; `/api/chat` validates and applies `routeRequirements` (privacy/local-only blocked before provider calls, routing honours them); unexpected errors return generic 500 without leaking internals; CI/continuation docs match GitHub run 52520150723.
  - Test discovery changed: `node --test dist/test` (worked only on Node 26) replaced by `scripts/run-tests.mjs`, which enumerates `dist/test/**/*.test.js` explicitly — the Node 22/24 failure mode seen in CI. Locally verified on Node 26 only; Node 22/24 and Windows CI re-runs remain unverified until pushed.
  - New `test/distributed.test.ts` (7 tests): enrolment registration pending→approved, wrong-token/revoked rejection, hashed-token secrecy in list/export, echo execution, idempotent deduplication, capability scoping + pool leasing, worker-local inference, workspace confinement incl. secret refusal, privacy/data-class/budget gating (402), cancellation propagation, worker timeout, lease-expiry → `uncertain` with explicit bounded requeue (no silent rerun), `maxAttempts` bound, private-remote routing classes + readiness latency, dashboard device state, and a spawned standalone `worker-cli` process completing a task end-to-end over loopback.
- `npm run build` → exit 0; `node --check public/app.js` → OK.
- `node dist/src/worker-cli.js` without env → exit 2 with setup guidance (no crash).
- Disposable-port smoke (temp `DATA_DIR`, cleaned up): `/api/health` healthy, `/api/workers` returned empty registry with zeroed counts; the live `127.0.0.1:3000` server remained healthy and untouched.
- No real secrets in the diff (test-only fixture strings in `test/distributed.test.ts` only).

## Distributed execution (implemented this milestone — milestone 8)

- **Workers:** registry with admin-create (active) or enrolment-token self-registration (`ZENAGENTIC_WORKER_ENROLMENT_TOKEN`, created `pending` until approved); random 32-byte tokens shown once, stored only as SHA-256 hashes, never exported; revocation immediate. Heartbeats report resources/last-seen/measured latency; capabilities are admin-only (workers cannot expand their own permissions). Worker-auth routes are exempt from the single-user Mission Control token but keep Host/origin guards; every lease re-checks capability, assignment, data class and concurrency.
- **Reference worker:** `src/worker.ts` + `npm run worker` (`src/worker-cli.ts`). Fixed task kinds only (`echo`, `workspace-list`, `workspace-read` confined to worker-configured roots with secret/symlink refusal, `inference` via the worker's own OpenAI-compatible endpoint). No arbitrary remote shell. Bounded exponential backoff (1s→30s).
- **Remote tasks:** persistent IDs + idempotency keys, leased execution with persisted events/progress, cancellation propagation, worker-enforced timeouts, shared-budget reservation at submission (402 semantics incl. unknown-cost blocking), untrusted result/evidence recording (`remote-worker` usage source). Disconnect semantics: never-started leases safely requeue; started tasks become `uncertain` and are **never silently rerun** — explicit operator requeue (bounded by `maxAttempts`, audited) or mark-failed. Evidence survives worker loss and JSON export (workers excluded from exports by design; re-register after restore). Schema v4.
- **Remote inference:** provider/model **location classes** (`local` / `private-remote` / `public-cloud`, explicit override or derived from runtime/category). `localOnly`/`privacyRestricted` routing and chat admit only `local` (private-remote excluded, fallbacks included); `allowPrivateRemote` opts into private-remote; `GET /api/providers/:id/readiness` reports location class, connection/model state and measured latency without spending tokens. Remote is never assumed cheaper/faster — ranking uses measured observations.
- **Privacy:** local-only/privacy-restricted project tasks cannot link to remote tasks; `containsPrivateData` requires explicit `allowRemoteData` and a worker authorised for `private-project`.
- **Mission Control:** new **Devices** view (worker table with status/online/capabilities/network/heartbeat latency/resources, create + approve + revoke, remote-task placement with payload/idempotency/budget/private-data controls, cancel/events/requeue/mark-failed), dashboard device summary tile, relationship-graph worker/remote-task nodes. UI rendering remains **Unverified** (no headless browser); backing APIs are tested.
- **Docs:** new `docs/DISTRIBUTED.md` (architecture boundaries, Tailscale private-networking profile — no Funnel, no firewall changes, membership ≠ permission — worker protocol, Hostinger VPS orchestration-only profile with sizing/env/backup/upgrade/rollback, verification status). ARCHITECTURE §1b/§3.8, ROADMAP milestone 8, INTEGRATIONS, README updated equivalently.
- **Evidence honesty:** all distributed verification is **local** (disposable worker processes over loopback HTTP, shortened 1.2s real leases for expiry). No Tailscale/VPS/GPU deployment has been tested; that remains **Blocked** on user-provisioned infrastructure + explicit approval. Simulated vs real is distinguished in `docs/DISTRIBUTED.md` §8.

## Windows compatibility status

- **Prepared but not physically validated.** Node built-ins only; `node:path` throughout; `src/platform.ts` isolates platform differences. Physical Windows 11 execution remains **unverified**.
- **Actual CI evidence (GitHub run 52520150723 on pushed `070988a`, workflow `.github/workflows/ci.yml`, Ubuntu+Windows × Node 22/24/26): FAILED 5 of 6 jobs.** Only `ubuntu-latest` + Node 26 passed.
  - Node 22/24 (Ubuntu and Windows): `node --test dist/test` failed discovery — `Cannot find module '.../dist/test'`. Fixed locally by `scripts/run-tests.mjs` (explicit file enumeration); unverified in CI until pushed.
  - Windows + Node 26 (discovery worked): 3 tests failed at `070988a` — coding workflow expected 403 got 400; schema/WAL test `EPERM` on temp-dir cleanup; security/platform test expected `/xdg/opencode` in Windows state dirs. **These three are not yet fixed** (outside the audit-fix scope) and must be addressed before claiming Windows-green CI.
- Newer local commits (including test-discovery and security fixes) are unpushed, so no newer CI run exists yet.

## Migration readiness (unchanged)

- `docs/SETUP.md` Android/Termux → Windows 11 procedure and `docs/LOCAL_INFERENCE.md` remain current; distributed additions are additive (schema v4 migrates in place; older exports still import).

## Remaining blockers / limitations

- No physical Windows 11 run and no green CI run; Windows-26 test failures from run 52520150723 (coding 400≠403, schema EPERM cleanup, platform XDG dirs) remain unfixed. No real Tailscale/VPS/GPU deployment tested (blocked on approval + infrastructure). No local inference server/model in this workspace; real benchmark numbers unavailable.
- Verification execution (`POST /api/verify`) remains unimplemented (policies/consent only).
- MCP/plugin/local-executable runtime execution remains unimplemented (registry/discovery/test only).
- External calendar integrations remain unimplemented.
- Full interrupted-task recovery UI for local OpenCode tasks and routing-rule-driven automatic dispatch remain planned.
- Live cloud Chat inference blocked on user API key; Coding Agent live path uses authenticated OpenCode free model.
- Visual browser testing unavailable (no headless browser); Devices view rendering unverified.
- SQLite backups contain worker token *hashes* (treat backup files as sensitive; JSON exports exclude workers entirely).

## Exact next implementation task

With explicit approval: push the local commits and observe the new CI run (expect Node 22/24 discovery fixed; Windows-26's three platform test failures above still to fix). Then provision a throwaway private deployment (Tailscale tailnet or LAN) with one worker host (+ optional GPU inference endpoint), register it via the Devices view/enrolment flow, run `npm run worker`, and verify a remote task end-to-end including disconnect→`uncertain`→requeue over the real private network. In parallel (no infrastructure needed): milestone 4 (`POST /api/verify` writer–checker execution) using `verification_policies` and privacy-filtered memory context.
