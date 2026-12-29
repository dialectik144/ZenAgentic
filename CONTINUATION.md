# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** `364e8d0` (`Harden local security boundaries and complete OpenCode location retries`)
- **Previous commit:** `c694e78` (`Add authoritative capability matrix and reconcile orchestration requirements`)
- **Earlier commits:** `5655ba4`, `d6e9008`, `4a23861`, `e49998b`, `a075162`, `5136b67`, `b736de1`, `3accf57`, `bf4e031`, `704be02`, `306eb6e`, `d17701c`, `9db8e8b`
- **Remote:** `origin` = `https://github.com/dialectik144/ZenAgentic.git` (configured; **nothing pushed**)
- **Remote state:** empty (`git ls-remote origin` returns no refs); GitHub API: `full_name: dialectik144/ZenAgentic`, `private: false`, `default_branch: main`, `size: 0`
- **Working tree:** clean after this commit
- **Running process:** older ZenAgentic build still running on `http://127.0.0.1:3000` (PID 22209; left untouched per "do not restart ZenAgentic"). Latest build is in `dist/` and activates on next `npm start`.

## Actual validation results

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3
- `npm run typecheck` → exit 0
- `npm test` → **40 tests, 40 pass, 0 fail**
  - Previous 36 tests preserved and passing
  - New `test/security.test.ts` (4 tests): loopback Host validation, Origin/Sec-Fetch-Site rejection, security headers, non-loopback bind guard; optional bearer-token auth (401/200, Bearer + custom header, token non-exposure, static UI allowed); symlink workspace and static-file escape blocking; coding-session list reconciliation against OpenCode.
  - `test/foundation.test.ts` updated to verify both model and agent snapshot retries.
- `npm run build` → exit 0
- `node --check public/app.js` → OK
- Live disposable validation (separate temp ports/directories, cleaned afterwards; main `data/zenagentic.db` and port 3000 untouched):
  - JSON export/restore into fresh temp DB (merge + replace, rollback on invalid data, secret exclusion): passed.
  - Harness real execution (see below): passed with actual OpenCode v2.7.0 service and free model.
- OpenCode service state: v2.7.0 at `http://127.0.0.1:49374`, existing user session preserved (active session count stayed 1); unauthenticated `/api/info` returns 401.

## Real OpenCode integration evidence (not simulated)

Ran against the installed authenticated OpenCode v2.7.0 service using the current ZenAgentic build on a disposable server (`127.0.0.1:3221`, `DATA_DIR=/tmp/opencode/za-final-data`, `WORKSPACE_ROOTS=/tmp/opencode/za-final-root`, `ZENAGENTIC_AUTH_TOKEN=harness-token-123`), with free model `opencode/deepseek-v4.1-flash-free` and agent `build` in disposable Git repo `/tmp/opencode/za-final-root/demo`.

- **Auth & boundaries:** `/api/health` without token → 401 `Authentication required`; with `Authorization: Bearer ...` → 200; static `/` → 200; symlink workspace escape and outside-`WORKSPACE_ROOTS` session creation → 403; `/api/coding/status` did not contain the token/password.
- **Real coding task (session `ses_d3e6abd91ffeKfyfD2we1sL81I`):**
  - Prompt: read `src/sum.js` and `test/sum.test.js`, find bug in `sum()`, fix, run `npm test`.
  - Tool activity: `read` on both files; `edit` permission `["src/sum.js"]` with proposed patch shown; file before approval still buggy (`return a * b;`); approved once → 200; `shell` permission `["npm test"]` → approved once → 200.
  - Test output: `✔ sum adds two numbers`, `tests 1`, `pass 1`, `fail 0`.
  - Assistant text: explained `sum(a,b)` multiplied (`a * b`) instead of adding; changed to `return a + b;`; `npm test` passes.
  - Actual file after: `return a + b;`; session diff: `src/sum.js` (+1 −1, modified); stored and live status `completed`, outcome `succeeded`, cost 0.
- **Permission denial (session `ses_d3e6a8e32ffevi1LQf6n7l2tNu`):**
  - `decision: "always"` → HTTP 400 `Field "decision" must be "once" or "reject"`.
  - Rejected `shell ["ls -la","git status","git log --oneline -5"]` and `edit ["README.md"]`; `README.md` unchanged (`README unchanged: true`), diff entries 0, edit tool state `error`.
- **Cancellation (session `ses_d3e6a595cffePgwXbipGTxHOfP`):**
  - Approved `shell ["sleep 25"]`, then `POST .../interrupt` → `200 {"interrupted":true,"rejectedPermissions":0}`; session became `interrupted`, outcome `interrupted`.
- **Session recovery after ZenAgentic restart:**
  - Stopped/restarted temp ZenAgentic on the same `DATA_DIR`/port; sessions list returned all 3 (`interrupted`, `completed`, `completed`); fixed session detail retained 6 messages and diff `src/sum.js`.
  - Follow-up prompt `"Reply with the single word: RESUMED."` → HTTP 200; session completed with last assistant text `RESUMED` (9 messages).
- **Credential/artifact checks:** auth token and OpenCode password were absent from temp server logs, temp SQLite DB/WAL, `public/app.js`, `/api/export`, and session detail responses.
- **Cleanup:** the 3 verification OpenCode sessions were deleted through the OpenAPI endpoint after confirming `metadata.zenagentic === true`; OpenCode active-session count remained 1. Temporary directories were removed.
- **Fixture-based tests** (`test/coding.test.ts`, `test/orchestration.test.ts`, parts of `test/foundation.test.ts`) use fake OpenAI-compatible/OpenCode servers; these are marked **Simulated** in the capability matrix and are not presented as live integration.

## Security and reliability changes in `364e8d0`

- Added optional `ZENAGENTIC_AUTH_TOKEN` bearer-token authentication for `/api/*` with constant-time comparison; accepts `Authorization: Bearer <token>` or `X-ZenAgentic-Token`. UI (`authFetch`) prompts on 401 and stores token in sessionStorage only; static UI remains loadable. Default remains no token on loopback only.
- Added `ALLOW_NON_LOOPBACK` guard: `createApp()` refuses non-loopback `HOST` unless `ALLOW_NON_LOOPBACK=true`.
- Added Host allowlist (loopback only by default; DNS-rebinding protection), Origin + `Sec-Fetch-Site: cross-site` rejection for state-changing requests, and security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).
- Canonicalised workspace directories with `realpathSync` and checked canonical paths against canonical `WORKSPACE_ROOTS`, blocking symlink escapes. Static file serving also verifies real paths stay inside `public/` and handles malformed URL encoding with 400.
- Cancellation now always rejects leftover pending OpenCode permissions (not only when `interrupted` is true).
- `GET /api/coding/sessions` reconciles stale non-terminal stored statuses against OpenCode (`completed`/`failed`/`interrupted`/`idle`; 404 → `interrupted`; active sessions stay `running`).
- Fixed OpenCode per-location snapshot initialisation: both model and agent lists are retried (10 × 300 ms) because a brand-new project directory can return empty lists on the first request (`Agent not available` / `Model not available` otherwise). Covered by an automated test.

## Documentation and architecture requirements

- `ARCHITECTURE.md` §1b is the single authoritative capability matrix (Implemented / Tested / Simulated / Unverified / Planned / Blocked).
- Recorded and reconciled:
  - Persistent task lifecycle, interruption recovery, runtime reconciliation (`ARCHITECTURE.md` §4a; ROADMAP milestone 6).
  - Scoped memory, provenance, selective retrieval, context budgets, scoped permissions, user inspection/editing/audit (`ARCHITECTURE.md` §6; ROADMAP milestone 5).
  - Concurrent budget enforcement, pending requests, estimated spending, reported usage, unknown pricing (`ARCHITECTURE.md` §7; ROADMAP milestones 3 & 6).
  - Untrusted external content, plugin responses and model outputs cannot override permissions (`ARCHITECTURE.md` §7a, §9; ROADMAP permanent requirement 5).
  - Model management before independent verification; memory/context engineering before controlled multi-agent execution; authentication/security foundations before expanding orchestration (ROADMAP gates).
- No unrelated future milestone was implemented.

## Remaining limitations / blockers

- Real Chat provider inference still requires user-supplied cloud API key or a local model server; Coding Agent uses existing OpenCode-authenticated models.
- Main server on port 3000 is running an older build until next `npm start` (not restarted per instruction).
- GitHub Actions workflow (`.github/workflows/ci.yml`) has not executed; push requires explicit approval. Remote default branch is `main`, local branch is `master`.
- Full task↔coding-session runtime reconciliation and interrupted-task recovery UI are not implemented (list-level reconciliation is).
- Concurrent in-flight budget reservations, unknown-pricing policy, verification execution (`POST /api/verify`), plugin/MCP runtime, multi-agent execution, and context budgets remain planned per `ROADMAP.md`.
- Windows 11 live testing and visual browser automation are not available in this environment.

## Exact next task

1. Obtain explicit approval to push: `git push -u origin master` (or confirm preferred branch name `main`), then observe the Ubuntu/Windows CI run.
2. Complete milestone 3's remaining model-management and concurrent-budget requirements, then implement milestone 4 `POST /api/verify` optional writer–checker verification using `verification_policies` and `selectMemoryContext`.
