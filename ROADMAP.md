# ZenAgentic Roadmap

Ordered milestones, dependencies and measurable acceptance criteria. Status is updated at each milestone; planned work is never presented as operational.

## 1. Foundation, portability and repository intelligence — IN PROGRESS (this milestone)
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
- [x] `npm test` exits 0 with no skipped tests (35 tests).
- [x] `npm run build` exits 0.
- [x] `package.json` `engines.node` matches the actual `node:sqlite` requirement (`>=22.13.0`), and `package-lock.json` agrees.
- [x] `npm test` uses a shell-glob-free command that works in Windows cmd/PowerShell and POSIX shells.
- [x] GitHub Actions workflow runs typecheck, tests and build on Ubuntu and Windows with Node 22 and 26 (added; remote execution not yet observed because nothing has been pushed).
- [x] JSON export excludes API keys and OpenCode passwords; restore works into a fresh/disposable database and never replaces the database file while running.
- [x] Restore is transactional: invalid export data returns HTTP 400 and leaves existing rows untouched.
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

**Implemented foundations**
- Separate persistent registries: providers/endpoints, models (enabled flag, capabilities, settings, tags, pricing, runtime), runtimes/deployment locations, routing rules, orchestration settings.
- Model/provider disable flags enforced on Chat and Test Prompt.
- Usage events with model identifiers, token counts, optional `MODEL_PRICING` USD estimation, spending limit enforcement (HTTP 402).
- `GET /api/routing/resolve?taskType=...` resolves agent/model/provider/runtime and explains unusable routes.
- Settings UI: provider summary, model list/toggle/add, orchestration limits.

**Remaining acceptance criteria**
- [ ] All provider endpoints editable from browser (non-secret fields) without `.env` edits; API keys referenced by env var only.
- [ ] Per-agent model selection uses model registry IDs and is enforced when agents execute.
- [ ] Task routing is applied automatically when tasks/agents are dispatched.
- [ ] Cost-aware selection chooses among enabled models using recorded usage, pricing, and latency.
- [ ] OpenAI-compatible, Anthropic and any additional adapter share contract tests for chat, usage and connection checks.
- [ ] Real cloud provider connection verified with user-supplied credentials (not yet available in this environment).

## 4. Optional writer–checker verification — PLANNED (policy foundation exists)
**Depends on:** milestone 3.

**Implemented foundations**
- `verification_policies` table with enabled flag, trigger (`on_request`/`on_code_change`/`always`), optional reviewer model/agent, evidence requirement, `allowRemoteReview` explicit consent, timeout.
- Remote reviewer model requires explicit `allowRemoteReview: true`.
- UI list/toggle/add policy; default policy disabled and requires no frontier model.

**Remaining acceptance criteria**
- [ ] `POST /api/verify` (or equivalent) runs a separate reviewer model against statement/code/evidence/test results.
- [ ] Reviewer model must differ from the producing model; no frontier model is required by default.
- [ ] Verification is skipped unless a matching enabled policy requests it.
- [ ] Private/project memory is filtered by `selectMemoryContext` before any remote reviewer prompt.
- [ ] Verification result is persisted and shown with evidence and cost.
- [ ] Automated tests cover enabled/disabled, local vs remote consent, privacy filtering, timeout and failure.

## 5. Scoped memory, plugin management and unified Mission Control — PARTIAL
**Depends on:** milestones 3–4.

**Implemented foundations**
- Memory notes with tags, source, project link and `visibility` (`private`/`project`/`global`); `GET /api/memories/context` filters by project and local/remote target.
- Tools/plugins/MCP registry with per-entry enabled/permissions/config; built-in toggles affect new coding sessions.
- Mission Control UI with Dashboard, Chat, Coding Agent, Projects, Agents, Memory, Inbox, Settings; real inbox events; export/backup/restore.

**Remaining acceptance criteria**
- [ ] Plugin/MCP runtime execution wired to agent tool loop with per-plugin permissions and config.
- [ ] Memory injection into agent prompts uses `selectMemoryContext` and records which memories were shared.
- [ ] Visual relationship view only for real stored relationships (models ↔ agents ↔ tools ↔ projects ↔ memory).
- [ ] Calendar/integration entries only from real configured integrations.
- [ ] Full browser CRUD for runtimes, routing rules and verification policies; providers editing.
- [ ] No Prompt Studio or prompting-template subsystem.

## 6. Controlled multi-agent execution — PLANNED
**Depends on:** milestones 3–5.

**Implemented foundations**
- `maxParallelSessions` (default 1) enforced for coding sessions (HTTP 429).
- Per-session timeout enforced via interrupt (default 120000 ms from `defaultTimeoutMs`).
- Cancellation via OpenCode `session.interrupt`; isolated workspace per session; `WORKSPACE_ROOTS` allowlist.
- Four default agent roles (Planner, Builder, Researcher, Reviewer) with definitions/permissions and default routing rules.

**Remaining acceptance criteria**
- [ ] Task dispatch assigns work to enabled agents according to routing rules.
- [ ] Parallel execution respects `maxParallelSessions`, per-session timeout, cancellation and isolated workspaces, with no cross-session file leaks.
- [ ] Agent execution is permission-gated and audited; no browser-run arbitrary terminal without approval.
- [ ] Automatic verification runs only when its policy is enabled.
- [ ] Usage, cost and errors are recorded per agent/session; spending limit blocks new runs.
- [ ] Automated integration tests demonstrate a multi-agent workflow end-to-end.

## 7. Windows migration and measured local inference — PLANNED
**Depends on:** milestones 1–6.

**Implemented foundations**
- Cross-platform Node path usage, SQLite single-file storage, Windows OpenCode service path probing, GitHub Actions Windows matrix.

**Remaining acceptance criteria**
- [ ] `npm ci && npm run typecheck && npm test && npm run build` pass on Windows 11 (Dell Latitude 5421, Node >=22.13).
- [ ] `npm start` serves UI on `http://127.0.0.1:3000` on Windows; OpenCode discovery works or `OPENCODE_SERVICE_FILE` is documented.
- [ ] Backup/export/restore verified across Termux → Windows using disposable data.
- [ ] Measured local inference (quantised model via Ollama/llama.cpp/LM Studio) records memory usage and latency; no large model downloads in this repository.
- [ ] Documentation reflects any Windows-specific setup.

## 8. Optional private remote orchestration and GPU inference — PLANNED
**Depends on:** milestones 3–7.

**Implemented foundations**
- Runtime registry includes `self-hosted-gpu` and `lan` kinds; model registry can reference runtimes; provider configs can point to any OpenAI-compatible base URL.

**Remaining acceptance criteria**
- [ ] Hostinger VPS + Tailscale access only when explicitly provisioned by the user (no infrastructure or spending in this repository).
- [ ] Remote runtime uses private access (Tailscale) and is never exposed publicly; credentials remain in env/runtime files, never in SQLite or Git.
- [ ] Rentable GPU endpoint can be registered as a runtime/provider and its models enabled/disabled independently.
- [ ] Usage/cost tracking attributes requests to the remote runtime; spending limits apply.
