# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest commit:** `a075162` (`Record Mission Control completeness and orchestration invariants` — documentation requirements update)
- **Foundation implementation commit:** `b736de1` (`Consolidate repository intelligence and add safe workspace restore`)
- **Previous commits:** `5136b67` (continuation notes), `3accf57` (universal orchestration registries), `bf4e031` (OpenCode coding agent harness), `704be02` (Mission Control UI + persistent workspace), `306eb6e` (inference checks + conversation history), `d17701c` (rebrand + connection status), `9db8e8b` (initial v0.1 foundation)
- **Remote:** none configured; nothing pushed
- **Working tree:** clean after this milestone commit
- **Running process:** an older server build is still running on `http://127.0.0.1:3000` (left untouched per "do not restart ZenAgentic"). The latest build is in `dist/` and takes effect on next `npm start`.

## Actual validation results (this environment)

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3
- Documentation authority update `a075162`: recorded complete Mission Control product vision, memory/context subsystem requirements, task lifecycle/runtime reconciliation/interrupted-task recovery, cross-request budget semantics, untrusted-content boundaries, and model-management/single-agent gates in `ARCHITECTURE.md` and `ROADMAP.md`; no source code changed, tests re-run after edits.
- `npm run typecheck` → exit 0, no errors
- `npm test` → **35 tests, 35 pass, 0 fail**
  - Existing 33 tests preserved and passing
  - New `test/foundation.test.ts` (2 tests): JSON export/restore merge + replace + rollback + secret exclusion; package metadata, cross-platform test script, CI matrix, Windows OpenCode discovery paths, `.gitignore` hardening
- `node --check public/app.js` → OK; 104 `getElementById` ids all present in static/generated markup
- Live disposable-data validation (separate ports 3214/3215/3216, temp `DATA_DIR`, removed afterwards; main `data/zenagentic.db` untouched):
  - Created project, task (PENDING → ACTIVE), project memory and chat conversation via API against a fake OpenAI-compatible upstream
  - `GET /api/export` produced 17,905 bytes and did not contain the configured secret (`live-secret-key`)
  - Stopped and restarted the server on the same temp `DATA_DIR`: project, task with 2 history events, and conversation messages survived
  - `POST /api/restore` into a fresh temp DB restored 1 conversation / 2 messages / 1 project / 1 task / 2 task events / 1 memory / 4 provider configs / 1 usage event; response contained no secret
  - Invalid restore payload (bad task status) returned HTTP 400 and was rolled back
- Live OpenCode Coding Agent verification (previous milestone, still relevant): OpenCode v2.7.0 service on `http://127.0.0.1:49374`, free model `opencode/deepseek-v4.1-flash-free`, session `ses_d3eab581cffe7r1j0wrvEpMY99` read files, found bug, edit approved, `npm test` approved and passed, outcome succeeded, session persisted across restart. Rejection and cancellation verified live too.

## Foundation audit findings and fixes (this milestone)

### Fixed
1. **Node.js engine requirement was wrong/inconsistent:** `package.json` said `>=22.5.0`, `package-lock.json` still said `>=20`. `node:sqlite` is only unflagged from Node **22.13.0** (and 23.4.0). Both updated to `>=22.13.0`.
2. **Windows test-script portability:** `npm test` used shell glob `dist/test/*.test.js`, which is not expanded by Windows `cmd.exe`. Changed to `npm run build && node --test dist/test` (works on POSIX, PowerShell, Windows CI).
3. **`.gitignore` hardening:** added `.env.*` (with `!.env.example`), `*.db`, `*.db-shm`, `*.db-wal`, `*.sqlite`, `*.sqlite3`, `service.json`, `service-*.json`. Verified `.env.example` remains tracked.
4. **No restore capability:** implemented transactional JSON restore (`POST /api/restore` + Settings UI file picker) covering conversations/messages, projects, tasks + history, agents, memory notes, non-secret provider configs, registries, usage, errors and coding sessions. Merge mode preserves existing data; replace mode requires `confirm: "REPLACE"`. Never replaces the active DB file.
5. **Deterministic default agent IDs:** seeded agents now use `agent-planner`, `agent-builder`, `agent-researcher`, `agent-reviewer` so exports/restores across fresh databases don't duplicate default roles (existing DBs keep their old IDs).
6. **Missing cross-platform CI:** added `.github/workflows/ci.yml` with Ubuntu + Windows matrix and Node 22 + 26 running `npm ci`, typecheck, test and build (not yet executed because nothing is pushed).
7. **Documentation sprawl/duplication:** consolidated into `AGENTS.md`, `README.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `CONTINUATION.md`, `docs/SETUP.md`, `docs/INTEGRATIONS.md`.

### Audited and OK
- No runtime npm dependencies; dev deps only `typescript` + `@types/node`.
- No tracked `.env`, SQLite DBs, logs, keys, credentials, `node_modules/` or `dist/`.
- No real secrets found in current files or history; only placeholders and test fixtures (`sk-test`, `super-secret*`, `fake-password-123`, `discovery-pass`, `bad-key`).
- Application logic contains no hardcoded OpenCode executable paths and no fixed OpenCode port; discovery uses env + registration files and validates loopback only.
- Only hardcoded platform check is the intentional Termux detection (`/data/data/com.termux`, `TERMUX_VERSION`/`PREFIX`) and Windows path probes in `src/opencode.ts`; default local model URL `http://127.0.0.1:8080/v1` is configurable.
- Persistence across restart, backup (`VACUUM INTO`) and export without secrets verified.

### Not fixed / limitations (explicit)
- No real cloud model credentials and no local model server: live Chat inference is still pending user credentials.
- Coding Agent requires a running OpenCode v2 service; tested only with OpenCode v2.7.0 on Linux/Termux path.
- Automatic verification execution, automatic task routing/dispatch, plugin/MCP runtime execution, multi-agent delegation, streaming responses are **planned, not implemented** (see `ROADMAP.md`).
- Browser UI does not yet provide CRUD for runtimes/routing rules or provider editing (registry APIs exist).
- No headless browser installed, so responsive layout is verified by static DOM/CSS checks, not visual automation.
- `.github/workflows/ci.yml` is added but unrun until the repo is pushed (push needs approval).
- Main server on port 3000 has not been restarted since the new build; `/api/restore` and new UI controls become active after next `npm start`.

## Services / environment
- ZenAgentic: Node server `src/server.ts`, default `http://127.0.0.1:3000`, SQLite `data/zenagentic.db` (gitignored).
- OpenCode: `opencode v2.7.0`, existing background service, loopback only; registration `/root/.local/state/opencode/service.json` (not modified, password never copied).
- Fake upstream only used in tests / disposable validation.

## Next actionable milestone
1. **Connect one real model** (DeepSeek key in `.env` or local Qwen server), then implement milestone 4 from `ROADMAP.md`: **optional writer–checker verification execution** (`POST /api/verify`) using `verification_policies`, `models` and `selectMemoryContext`, with tests for enabled/disabled, remote consent, privacy filtering, timeout and failure.
2. Before that, restart ZenAgentic once (`npm start`) to load the latest build and confirm `POST /api/restore` from the Settings UI.
