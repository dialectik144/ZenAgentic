# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** `893e1fe` (`Add universal model management, deterministic routing and concurrent budgets`)
- **Previous commits:** `b995686` (portability/schema/security validation notes), `c7acd55` (schema versioning, platform/security adapters, migration docs), `01e7131`, `364e8d0`, `c694e78`, `5655ba4`, `d6e9008`, `4a23861`, `e49998b`, `a075162`, `5136b67`, `b736de1`, `3accf57`, `bf4e031`, `704be02`, `306eb6e`, `d17701c`, `9db8e8b`
- **Remote:** `origin` = `https://github.com/dialectik144/ZenAgentic.git` (configured; **nothing pushed**; remote empty)
- **Working tree:** clean after this commit
- **Running process:** older ZenAgentic build still running on `http://127.0.0.1:3000` (PID 22209; left untouched per "do not restart ZenAgentic"). Latest build is in `dist/` and activates on next `npm start`.

## Actual validation results (this environment)

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3
- `npm run typecheck` → exit 0
- `npm test` → **48 tests, 48 pass, 0 fail**
  - Existing 43 tests still pass
  - New `test/model-management.test.ts` (5 tests): budget reservations/unknown pricing; deterministic route selection; unified model/provider management API; concurrent budget/per-task/unknown pricing API; routing preview API
- `npm run build` → exit 0
- `node --check public/app.js` → OK; 140 `getElementById` ids all present in static/generated markup
- Secret scan of all tracked + pending files: 0 real secret-pattern hits (placeholders/test fixtures only)
- Main server on `http://127.0.0.1:3000` remains healthy and untouched during validation.

## Real OpenCode integration evidence (not simulated)

Ran after the model-management code was in place using a disposable ZenAgentic server on port `3230` (temp `DATA_DIR`, `WORKSPACE_ROOTS=/tmp/opencode/za-mm-root`), disposable git repo `/tmp/opencode/za-mm-root/demo`, real OpenCode service `v2.7.0` on `http://127.0.0.1:49374`, free model `opencode/deepseek-v4.1-flash-free`, agent `build`:

- Created session `ses_d3e441111ffe2IYegga3v6y33m`; permission `edit ["src/calc.js"]` requested with proposed patch; file before approval was still buggy (`return a + b;`); approved once; permission `shell ["npm test"]`; approved once.
- Final result: stored/live status `completed`, outcome `succeeded`, cost 0, tokens `{input:3590, output:285, reasoning:19}`, tools `read:completed, read:completed, edit:completed, shell:completed`, diff `src/calc.js`.
- File after: `return a * b;`; tests passed (`pass 1`, `fail 0`).
- Usage recorded: 1 request, 3875 tokens, `estimatedCostUsd: null`, `reportedCostUsd: 0`, `totalCostUsd: 0`, `unknownCostRequests: 0`.
- Temp OpenCode session deleted after verification via documented API; OpenCode active session count remained 1 (user session preserved).

Previous harness evidence (still valid): rejection, cancellation, restart/restore, credential non-exposure, session resume with `RESUMED`.

## Implemented in `893e1fe`

### Providers, runtimes and models
- Added built-in **Ollama** provider (`ollama`, local, `http://127.0.0.1:11434/v1`, `qwen2.5:7b`); built-in provider count is now 5.
- Custom provider registry CRUD: `GET/POST /api/registry/providers`, `PATCH/DELETE /api/registry/providers/:id`; built-in providers can only be enabled/disabled (settings stay in `.env`); custom providers persist and use `apiKeyEnv` resolved at runtime from env (value never stored/returned). Creating a provider auto-creates a default model profile.
- Model registry profiles expanded: `capabilities` (declared), `verifiedCapabilities` + `lastVerifiedAt`, `contextLimit`, `outputLimit`, `supportsTools`, `supportsStructuredOutput`, `pricingCurrency`, `pricingSource`, runtime link; unknown values remain `null`/empty. Chat success marks `verifiedCapabilities.chat = true`.
- `GET /api/models` enrichments: provider info, runtime info, resolved price, observations from real usage/error records (requests, failures, avg latency, avg throughput, estimated/reported/total cost, unknown-cost count).
- `POST /api/models/:id/check` runs only the free connection check (no inference).
- Agent definitions store `modelRegistryId` (validated) and resolve effective model from the registry; Agents UI supports selecting a registered model.

### Intelligent routing (`src/routing.ts`)
- Deterministic, no extra AI call. Strategies: `manual`, `low_cost`, `low_latency`, `local_only`, `privacy_restricted`.
- Hard gates before optimisation: model enabled, provider enabled/available/authenticated, local-only/privacy restriction, `needsTools`, `needsStructuredOutput`, `minContextTokens` (unknown context limit fails), budget/unknown pricing.
- Per-candidate output: `eligible`, `excludedReasons`, `selectionNote`, cost score, latency, tools/structured/context status, observations.
- Configurable `fallbackModelIds` and explicit `escalation` recommendation with `requiresApproval: true` when no model is eligible.
- API `GET/POST /api/routing/select`; `/api/routing/resolve` retained. `/api/chat` accepts `routeTaskType` (+ optional `routeRequirements`) and returns a `routing` explanation; `modelRegistryId` provides manual selection. Routing rule fields extended (`strategy`, `requirements`, `fallbackModelIds`); most recently updated enabled rule wins per task type.
- Settings UI adds routing rule form and route preview form with full explanations.

### Budgets and usage (`src/budget.ts`, `src/store.ts`, `src/providers.ts`)
- `usage_events` adds `requestId`, `taskId`, `reportedCostUsd`, `costSource` (`estimated`/`reported`/`unavailable`), `latencyMs`, `throughputTps`, `retries`; `error_records` adds `model`.
- `BudgetTracker` + `checkBudgetOrThrow` reserve pre-flight estimates before Chat/Test Prompt/coding calls; concurrent requests see pending reservations; aggregate `spendingLimitUsd` and per-task `perTaskSpendingLimitUsd` enforced; reservations released in `finally`; actual usage recorded after completion.
- While a limit is active: unknown model pricing and prior unknown-cost requests return HTTP 402 with explicit reason (never treated as free). Paid escalation is never automatic.
- Bounded retries: `chat()` facade supports up to 3 retries, server uses 1 retry for network errors/429/5xx, with short backoff; `retries` recorded in usage.
- Usage summary adds `reportedCostUsd`, `totalCostUsd`, `unknownCostRequests`, per-model avg latency/throughput; Dashboard/Settings/model cards show real measurements and unknown/pricing distinctions.

### Mission Control UI
- Settings: provider registry list with enable/disable + connection check + custom provider form; model registry list with full profile details (limits, tools, structured, declared/verified capabilities, pricing, observed metrics, check) + enable/disable + add/delete; tools/plugins/MCP registry toggles + add form; runtimes list + add form; routing rules list + add form; routing preview; execution/budget limits including per-task limit.
- Memory: visibility selection and badge (private/project/global).
- Agents: registered-model assignment select; card shows registry model.
- Chat provider dropdown marks disabled providers; Dashboard shows disabled marker; all provider lists refresh from server on view load.

## Guarantee status / known limitations
- **Implemented & tested:** registries, enable/disable enforcement, deterministic routing, concurrent/per-task budget reservations, unknown-pricing blocking, usage latency/throughput/cost distinction, memory visibility/context filtering, export/restore, coding agent permissions/lifecycle.
- **Simulated/fixture-only:** fake OpenAI-compatible and OpenCode servers in tests; clearly labelled in `ARCHITECTURE.md` §1b, never presented as live.
- **Real but unverified in this environment:** Windows 11 live run, GitHub Actions CI run (awaiting approved push), visual browser responsiveness (no headless browser).
- **Blocked/pending:** real Chat inference with cloud API key or local model server (none configured); automatic verification execution (`POST /api/verify`) is intentionally not implemented; multi-agent/task dispatch from routing rules is planned.
- **Not implemented yet:** context budgets/ranked selective retrieval for memory, memory selection audit UI, plugin/MCP runtime, full runtime reconciliation/recovery UI, calendar integrations, visual memory graph, automatic verification execution.

## Requirements reconciliation (authoritative matrix in `ARCHITECTURE.md` §1b)
- **Memory & context subsystem:** storage, provenance (`source`), project isolation, visibility, remote-target filtering implemented/tested; context budgets, ranked retrieval, selection audit UI planned milestone 5.
- **Persistent task lifecycle/runtime reconciliation/interrupted-task recovery:** persistent task lifecycle/history implemented; coding-session live status derives from OpenCode and session-list reconciliation tested; full task↔session recovery UI planned milestone 6.
- **Concurrent budgets:** pending reservations, aggregate/per-task limits, reported vs estimated cost, unknown-pricing block implemented/tested.
- **Untrusted content boundary:** permissions enforced server-side/OpenCode; one-time approvals only; HTML output escaped; prompt-injection wrappers for future verification/plugin loops planned.
- **Model management before verification / memory engineering before multi-agent:** recorded as hard gates in `ROADMAP.md`.

## Git / GitHub readiness
- Branch `master`; remote `origin` points to `https://github.com/dialectik144/ZenAgentic.git`; remote verified empty via `git ls-remote origin`.
- Nothing pushed; push requires explicit approval.
- CI workflow `.github/workflows/ci.yml` runs typecheck, tests and build on Ubuntu + Windows with Node 22/24/26 (not yet run until pushed).
- `data/`, `dist/`, `node_modules/`, `.env*` (except `.env.example`), `*.db*`, `service*.json` are gitignored; no secrets in tracked files or history (history scan found only placeholder `sk-your-key-here`).

## Exact next task
Await explicit approval to push (`git push -u origin master`; note remote default branch is `main`). After CI observation, proceed to milestone 4: implement optional writer–checker verification (`POST /api/verify`) using `verification_policies`, `models` and `selectMemoryContext`, keeping remote reviewer consent and private-memory filtering enforced. Do not start multi-agent orchestration until memory/context engineering is complete.
