# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** `4a23861` (`Improve OpenCode model snapshot retry and reconcile roadmap requirements`); documentation-only continuation commits follow it on `master`
- **Previous commits:** `e49998b` (documentation requirements in continuation), `a075162` (Mission Control completeness + orchestration invariants), `5136b67` (foundation notes), `b736de1` (repository intelligence + safe restore), `3accf57` (orchestration registries), `bf4e031` (OpenCode coding agent harness), `704be02` (Mission Control UI + persistent workspace), `306eb6e` (inference checks + conversation history), `d17701c` (rebrand + connection status), `9db8e8b` (initial v0.1 foundation)
- **Remote:** `origin` = `https://github.com/dialectik144/ZenAgentic.git` (configured this milestone; **nothing pushed**)
- **Remote state:** verified empty (`git ls-remote origin` no refs); GitHub API `full_name: dialectik144/ZenAgentic`, `private: false`, `default_branch: main`, `size: 0`, `pushed_at: 2026-12-29T09:15:07Z`
- **Working tree:** clean after this milestone commit
- **Running process:** older ZenAgentic build still running on `http://127.0.0.1:3000` (left untouched per "do not restart ZenAgentic"); latest build is in `dist/` and activates on next `npm start`

## Actual validation results

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3
- `npm run typecheck` → exit 0, no errors
- `npm test` → **36 tests, 36 pass, 0 fail**
  - Previous 35 tests still pass
  - New test in `test/foundation.test.ts`: coding options retries while a brand-new OpenCode location returns an empty model snapshot
- `node --check public/app.js` → OK; 104 `getElementById` ids all present in static/generated markup
- Live disposable server verification for restore/persistence (earlier foundation check) remains valid: export/restore into fresh temp DB, restart persistence, invalid restore 400 rollback, no secrets in export.

## Harness completion verification (real execution, not simulated)

Ran on a disposable ZenAgentic server on port `3220` with `DATA_DIR=/tmp/opencode/za-harness-verify` and `WORKSPACE_ROOTS=/tmp/opencode/za-harness-root`, against the actual installed OpenCode service (`v2.7.0`, PID 23189, `http://127.0.0.1:49374`, registration `/root/.local/state/opencode/service.json`), using free model `opencode/deepseek-v4.1-flash-free` and agent `build` in disposable git repo `/tmp/opencode/za-harness-root/calc-demo`.

**A. Real coding task — session `ses_d3e778288ffekZVzftIKWvRLJE`**
- Prompt: read `src/calc.js` + `test/calc.test.js`, find bug in `multiply()`, fix and run `npm test`.
- Read tool activity: read both files and `package.json`.
- Permission `edit ["src/calc.js"]` (risk normal, save `["*"]`) with proposed patch `-  return a + b;` → `+  return a * b;`.
- File content before approval remained buggy: `"export function multiply(a, b) {\n  return a + b;\n}\n"`.
- Approved once → HTTP 200.
- Permission `shell ["npm test"]` → approved once → HTTP 200.
- Test output captured from shell tool: `✔ multiply returns the product ... ℹ pass 1 ℹ fail 0`.
- Assistant final reply: `multiply` returned `a + b`; fixed to `return a * b;`; tests pass.
- Outcome `succeeded`, cost `0`, tokens `{input:3444, output:319, reasoning:27}`.
- File after: `"export function multiply(a, b) {\n  return a * b;\n}\n"`.
- Session diff: `src/calc.js` modified (+1 −1); `GET /api/coding/sessions/:id/git/status` and `/git/diff` both report 1 changed file.
- Inbox received `approval` (edit), `approval` (shell), `task_completed`; usage recorded.

**B. Permission rejection — session `ses_d3e775271ffeP0lOvaXBzq74YW`**
- Decision `"always"` returned HTTP 400 `Field "decision" must be "once" or "reject"`.
- Decision `"reject"` returned HTTP 200 with message `Rejected in harness verification`.
- `README.md` before and after identical (`unchanged: true`); edit tool state `error` with `Rejected in harness verification`; session diff `[]`.

**C. Cancellation — session `ses_d3e772bf1ffei6wAT13ss2STgT`**
- Approved `shell ["sleep 25"]` once; then `POST /api/coding/sessions/:id/interrupt` → `200 {"interrupted":true,"rejectedPermissions":0}`.
- Status became `interrupted`, outcome `interrupted`; shell tool output: `Command interrupted by the user`.
- No diff.

**D. Session recovery after ZenAgentic restart**
- Stopped and restarted the temp ZenAgentic server with the same `DATA_DIR`; `GET /api/coding/sessions` returned all three sessions (`interrupted`, `completed`, `completed`).
- Fix session detail after restart still showed stored `completed`, live `completed`, outcome `succeeded`, 6 messages, tools `read:completed, read:completed, edit:completed, shell:completed`, diff `["src/calc.js"]`.
- Sent follow-up prompt `"Reply with the single word: RESUMED."` → HTTP 200; session completed with last assistant text `RESUMED` (9 messages); usage requests 4, totalTokens 7835, estimatedCostUsd 0.

**E. Security boundaries / credential protection / isolation**
- `GET/POST` outside `WORKSPACE_ROOTS` (`/tmp/opencode/za-demo-repo`) → HTTP 403 `Workspace directory is outside WORKSPACE_ROOTS`; inside workspace options 200 (81 models, agents `build,plan`).
- OpenCode unauthenticated `/api/info` → HTTP 401; OpenCode active session count stayed 1 (user's active session preserved).
- OpenCode password was **not** found in: temp server logs, temp SQLite DB and WAL, `public/app.js`, `public/index.html`, `README.md`, `/api/coding/status`, `/api/export`, `/api/coding/sessions`.
- Server-side permission enforcement verified: no edit before approval, rejection blocked edit, `always` rejected, plus automated tests for external_directory deny and tool registry overlay.
- Cleanup: the 4 temp OpenCode sessions created for this verification were deleted via the documented API after checking `metadata.zenagentic === true`; OpenCode active sessions still 1.

**Harness fix found during verification:** for a brand-new project directory, OpenCode can return an empty model snapshot on the first request(s). `getCodingOptions()` now retries up to 6 × 300 ms (previously one 500 ms attempt); covered by the new automated test.

## Git and secret audit

- Tracked files: 31 (includes `.env.example` only; no `.env`, SQLite DBs, logs, keys, `service.json`, `node_modules/`, `dist/`).
- Secret-pattern scan of tracked files: no hits.
- History scan across all commits: only placeholder `sk-your-key-here` in old README commits `306eb6e` and `704be02`; no real credentials or private data.
- `.gitignore` covers `node_modules/`, `dist/`, `.env`, `.env.*` (except `.env.example`), `*.log`, `.DS_Store`, `data/`, `*.db`, `*.db-shm`, `*.db-wal`, `*.sqlite`, `*.sqlite3`, `service.json`, `service-*.json`.
- Local ignored data: `data/`, `dist/`, `node_modules/`; no `.env` exists in the repository.

## GitHub push readiness

- Remote `origin` is configured and points to `dialectik144/ZenAgentic`.
- Remote repo is empty, so pushing preserves all local history.
- Local branch is `master`; remote GitHub default branch is `main`. On approval, either push with `git push -u origin master` (repo would have `master`; default branch setting may stay `main`) or rename/push to `main` after explicit approval. **Nothing was pushed.**
- CI workflow `.github/workflows/ci.yml` has not run yet (requires approved push).

## Requirement reconciliation (recorded in ARCHITECTURE.md §1b and ROADMAP.md)

The single authoritative capability matrix is **ARCHITECTURE.md §1b** (statuses: Implemented, Tested, Simulated, Unverified, Planned, Blocked). ROADMAP.md links to it and no longer duplicates status lists.

| Requirement | Verified now | Missing | Target |
| --- | --- | --- | --- |
| Persistent task lifecycle, interruption recovery, runtime reconciliation | persistent `PENDING→ACTIVE→REVIEW→COMPLETED\|FAILED` states + event history; coding session live status derived from OpenCode; timeout/concurrency/cancel | startup reconciliation of stored state vs backend, task↔coding-session linkage, UI recovery actions for interrupted/orphaned runs | Milestone 6 |
| Memory provenance, selective retrieval, context budgets, scoped permissions, user inspection | notes with project + `visibility`; `GET /api/memories/context` filters by project and local/remote; tags/source; UI search/edit/delete; export/restore | explicit provenance display, relevance-ranked selective retrieval, per-request item/token budgets with visible truncation, per-agent/tool memory permissions, selection audit UI | Milestone 5 (hard prerequisite for milestone 6) |
| Concurrent budget enforcement | recorded-spend check (HTTP 402) before Chat/Test Prompt/coding calls; optional `MODEL_PRICING`; usage/cost recorded from provider/OpenCode | in-flight pending-spend reservations across concurrent requests, reconciliation on completion, explicit unknown-pricing policy while a limit is active | Milestones 3 & 6 |
| Untrusted external content, plugin responses, model outputs | one-time approvals (no `always`), server/OpenCode permission enforcement, 400 on `always`, HTML escaping, secret redaction | explicit untrusted-evidence wrappers in verification/plugin/tool prompts; automated prompt-injection tests | Milestones 4, 5, 6 |
| Authentication and security foundations | loopback-only default binding (`127.0.0.1`), runtime-only credentials, loopback-only OpenCode discovery, request body limit | server authentication/authorization model, origin/CSRF protection, security tests — required before expanding model orchestration | Milestone 3 (gate before 4/6) |

No unrelated future milestones were implemented during this assignment.

## Next actionable task

1. Await explicit approval to push to `origin`; after push, verify GitHub Actions runs (Ubuntu + Windows, Node 22 + 26).
2. Complete milestone 3's remaining model-management and budget requirements (browser provider settings, cross-request pending budget reservations, unknown-pricing policy), then implement milestone 4 `POST /api/verify` optional writer–checker verification using `verification_policies` and `selectMemoryContext`.
