# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** `c7acd55` (`Add schema versioning, platform and security adapters, and migration docs`)
- **Previous commits:** `01e7131` (harness completion/security notes), `364e8d0` (local security boundaries + OpenCode retries), `c694e78` (capability matrix), `5655ba4`, `d6e9008`, `4a23861`, `e49998b`, `a075162`, `5136b67`, `b736de1`, `3accf57`, `bf4e031`, `704be02`, `306eb6e`, `d17701c`, `9db8e8b`
- **Remote:** `origin` = `https://github.com/dialectik144/ZenAgentic.git` (configured; **nothing pushed**; remote empty as of last check)
- **Working tree:** clean after this commit
- **Running process:** older ZenAgentic build still running on `http://127.0.0.1:3000` (PID 22209; left untouched per "do not restart ZenAgentic"). Latest build is in `dist/` and activates on next `npm start`.

## Actual validation results (this environment)

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3
- `npm run typecheck` → exit 0
- `npm test` → **43 tests, 43 pass, 0 fail**
  - Existing 40 tests preserved and passing
  - New `test/foundation.test.ts` coverage: `schema_version` guard/migration, incompatible export schema 400, WAL-consistent backup, package/CI/platform checks
  - New `test/security.test.ts` coverage: pure request guard, platform state dirs, unauthorised coding/registry/restore mutations all 401 with no state change
- `npm run build` → exit 0
- `node --check public/app.js` → OK
- Secret scan: 32 tracked files, 0 secret-pattern hits; only sensitive-looking tracked path is `.env.example` (placeholders only); `.env`, `data/`, `service*.json` are gitignored.
- Live disposable validation (ports 3222/3223, temp `DATA_DIR`, cleaned afterwards; main server/data untouched):
  - `/api/health` → `{"ok":true,"name":"ZenAgentic","version":"0.1.0"}`
  - `/api/coding/status` → `available:true`, OpenCode v2.7.0 discovered
  - `/api/coding/options` for the repo → `models=81`, `agents=build,plan`
  - cross-origin POST and `Host: evil.example` → 403
  - export includes `schemaVersion: 2`; DB `meta.schema_version = 2`
  - project persisted across server restart
  - with `ZENAGENTIC_AUTH_TOKEN`: no token `/api/health` → 401, bearer → 200, static UI → 200, no-token project create → 401
  - restore into fresh `DATA_DIR` → 200 with project restored and no token in response; incompatible `schemaVersion: 999` restore → 400

## Changes in `c7acd55`

1. **Schema versioning and migration guard (`src/store.ts`)**
   - `SCHEMA_VERSION = 2`, stored in `meta.schema_version`, exported as `schemaVersion` in JSON exports.
   - Opening a database with a newer unsupported schema throws instead of modifying it.
   - Older/legacy databases are migrated idempotently and tagged with the current version.
   - `POST /api/restore` / `importData` reject newer unsupported export schema versions with HTTP 400; legacy exports without `schemaVersion` remain importable.
   - WAL-consistent `VACUUM INTO` backups tested by opening the backup while the source connection remains open.
2. **Platform adapter (`src/platform.ts`)**
   - Isolates Termux/proot/Windows/Linux/macOS detection and cross-platform OpenCode state directory discovery. `src/opencode.ts` re-exports the same functions for compatibility.
3. **Security adapter (`src/security.ts`)**
   - Isolates loopback Host allowlist, Origin/Sec-Fetch-Site checks, optional constant-time bearer-token authentication and security headers; covered by direct adapter tests and HTTP integration tests.
4. **CI**
   - `.github/workflows/ci.yml` now runs Ubuntu + Windows on Node 22, 24 and 26 (`npm ci`, typecheck, test, build). Not executed until an approved push.
5. **Documentation**
   - Expanded `docs/SETUP.md` with a full reproducible Android/Termux → Windows 11 migration procedure (source/Git history, supported dependencies, JSON/SQLite export-restore, credential reconfiguration, OpenCode integration, startup/validation) and explicit note that Windows runtime compatibility is not yet validated.
   - Updated `ARCHITECTURE.md`, `README.md`, `ROADMAP.md`, and the capability matrix (tests 43; schema versioning and adapters tested).

## Real versus simulated capabilities

- **Real live integration evidence** (preserved from harness verification, commit `364e8d0`):
  - OpenCode v2.7.0 service `http://127.0.0.1:49374` (existing authenticated service, loopback only, user session preserved).
  - Free model `opencode/deepseek-v4.1-flash-free`, agent `build`, disposable git repo.
  - Real coding task: read `src/sum.js`/`test/sum.test.js`, permission approval for `edit ["src/sum.js"]` (file unchanged before approval), edit applied, permission approval for `shell ["npm test"]`, tests passed (`pass 1`, `fail 0`), final answer, diff `src/sum.js` (+1 −1), status `completed`.
  - Rejection: `always` → 400; rejected edit left README unchanged, diff empty.
  - Cancellation: interrupt returned `{interrupted:true}`, status `interrupted`.
  - Recovery: after ZenAgentic restart, session list/detail/diff restored and follow-up prompt produced `RESUMED`.
  - Credential checks: OpenCode password and `ZENAGENTIC_AUTH_TOKEN` absent from logs, SQLite DB/WAL, export and browser assets.
- **Automated tests** use fake OpenAI-compatible/OpenCode upstreams (`Tested` with fixtures); these are explicitly marked **Simulated** in `ARCHITECTURE.md` §1b and are not claimed as live model execution.
- **Not yet available/verified:** live cloud Chat inference (no API key/local model), Windows 11 live runtime (CI configured but not run), headless browser visual UI tests.

## Remaining blockers / limitations

- Windows 11 live execution and GitHub Actions run are pending; do not claim Windows runtime compatibility until CI runs on an approved push and/or tested on Windows.
- Main server on port 3000 is an older process until next `npm start` (per instruction left untouched).
- Full task↔coding-session runtime reconciliation/interrupted-task recovery UI remains planned (list reconciliation is tested).
- Concurrent in-flight budget reservations and unknown-pricing policy remain planned.
- Verification execution (`POST /api/verify`), plugin/MCP runtime, multi-agent execution, context budgets and calendar integrations remain planned per `ROADMAP.md`.
- ZenAgentic authentication is a single optional bearer token (`ZENAGENTIC_AUTH_TOKEN`); no multi-user accounts/roles.

## Readiness for universal model management

Security, persistence/recovery and portability foundations are ready for the local-first single-user model-management milestone: schema versioning and WAL-safe backups are tested, restore is transactional and schema-guarded, Host/Origin/auth boundaries and symlink isolation are tested, and platform-specific discovery is isolated in `src/platform.ts`. Remaining before claiming Windows support: approved-push CI run and live Windows validation.

## Exact next task

1. Await explicit approval to push (`git push -u origin master`; remote default is `main`) and verify GitHub Actions on Ubuntu/Windows.
2. Complete milestone 3 (model management, provider integration, concurrent budget reservations/unknown-pricing policy), then implement milestone 4 optional verification (`POST /api/verify`) using `verification_policies` and `selectMemoryContext`.
