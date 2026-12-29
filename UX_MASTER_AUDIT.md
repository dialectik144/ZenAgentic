# ZenAgentic — Master Product, UX, Architecture and Integration Audit

**Audit date:** 2026-12-29 (reconciled master edition)  
**Target audited:** `origin/master` commit `6ecfb1e` (`Add playbook library, evidence routing, MCP, image input and trustworthy memory`) — inspected via a temporary read-only clone under `/tmp/zenagentic-audit-head` (removed after audit) so the local workspace Git state was not modified.  
**Local workspace Git state (untouched):** branch `master` at `4e07d8c` (`Add master product, UX and systems audit (UX_MASTER_AUDIT.md)`), 6 commits behind `origin/master` (`b2f664b`, `a5b0cc3`, `0220691`, `84e2b4a`, `62bbfdf`, `6ecfb1e`). Working tree had no application/code/config edits; only this file (`UX_MASTER_AUDIT.md`) was updated.  
**Verification environment:** Ubuntu 24.04 Linux, Node `v22.23.5`, headless Chromium browser inspection at **desktop (`1440×900`)** and **phone (`390×844`)** viewports against a disposable `6ecfb1e` instance (`http://127.0.0.1:3457`, fresh SQLite DB, no `.env` secrets, no OpenCode daemon running, cleaned up afterward).  
**Automated checks run:**
- `origin/master` (`6ecfb1e`): `npm run typecheck` exit 0; `npm test` **146/146 pass** (0 fail, 0 skipped).
- Local checkout (`4e07d8c`): `npm run typecheck` exit 0; `npm test` **92/92 pass** (0 fail, 0 skipped).

**Constraints respected:** No application code, tests, config, `CONTINUATION.md`, capability matrix, or Git state modified; no paid model calls; no credentials altered; no consequential actions approved; private developer tooling/playbooks not inspected or treated as product features; no arbitrary overall scores.

**Confidence labels:**
- **VERIFIED** — directly observed in `6ecfb1e` source code, automated test runs, or live browser rendering/DOM measurements.
- **INFERRED** — deduced from code structure, API contracts, or documentation without live external execution.
- **UNTESTED** — could not be executed or visually verified in this environment (explicitly listed in Section 10).

---

## 1. Concise Product Assessment & Verified Strengths to Preserve

Between the prior audit baseline (`48d126a`) and current `origin/master` (`6ecfb1e`), ZenAgentic made **substantial, disciplined progress** on everyday clarity, safety, and workflow closure:
- The **Overview** screen (`#dashboard`) now opens cleanly (`528px` desktop, `926px` mobile) with readiness cards and contextual actions instead of dumping 11 stat tiles and 11 diagnostic cards up front.
- **Chat** (`#chat`) moved diagnostics into a collapsed `<details>` bar, added explicit destination badges (`Stays local` / `Cloud provider`), privacy toggles (`Local only`, `Privacy restricted`), explicit opt-in Memory attachment, and capability-gated image input.
- **Projects** (`#projects`) closed the task loop with a success contract (`successCondition`, allowlisted `successChecks`), a verified-completion gate (blocking completion when stated checks fail or test files were altered), a real `Retry (reset + run)` wired to `POST /api/tasks/:id/retry`, local Markdown playbook selection/proposals, and pre-run model/tool scope hints.
- **Trustworthy memory**, **MCP stdio** (`src/mcp.ts`), and **evidence-based routing** (`GET /api/routing/evidence`, `recommendations`) landed with thorough deterministic fixture tests (**146/146 pass**).

**Core remaining gap:** While individual subsystems are well-tested and honest, **several key features stop one step short of real end-to-end integration** (MCP stdio is manual-call-only rather than agent-dispatched; evidence routing is preview/advisory-only in the UI; direct Coding Agent still bypasses ZenAgentic's agent profiles, model enable/disable flags, and memory), **Settings → Advanced** still duplicates 4 full registries (`22,025px` on mobile), and **first-ever live browser inspection of `6ecfb1e`** caught one **major truthfulness defect on Overview** (`CODING RUNTIME (OPENCODE)` displays **`Ready`** when OpenCode is not running) plus mobile layout regressions in the Chat composer and topbar pill.

### Verified Strengths to Preserve
1. **Honest, zero-fabrication posture (`VERIFIED`):** Unknown prices, latencies, throughputs, context limits, tool/image capabilities, and unverified outcomes remain explicitly `unknown` / `unverified` — never guessed from model names or filled with synthetic numbers (`src/providers.ts`, `src/routing.ts`, `public/app.js`).
2. **Strong safety & least-privilege boundaries (`VERIFIED`):** Loopback-only default bind, Host/Origin/Sec-Fetch-Site guards, symlink-escape rejection on workspaces and approvals (`f15ae2d`), one-time-only coding approvals (`"always"` refused), credential-pattern refusal on memory writes (`test/memory-trust.test.ts`), untrusted-data framing in delegated prompts/memory/review, and concurrent in-flight budget reservations (`src/budget.ts`).
3. **Closed-loop task verification (`VERIFIED` in code & fixtures):** Allowlisted deterministic checks (`npm run test/typecheck/lint`, `shell: false`), altered-test-file detection (`findAlteredTestFiles`), explicit-only evidence-validated model review, and `REVIEW` parking prevent unverified work from appearing complete (`test/closed-loop.test.ts`, `test/review.test.ts`).
4. **Zero-runtime-dependency, cross-platform core (`VERIFIED` on Linux Node 22):** Built-in `node:http`, `node:sqlite`, `fetch`, `node:test`; schema v6 migrations; WAL backup + transactional JSON export/restore; `0` page-level horizontal scroll across all tested views at `390×844`.
5. **Grouped navigation with hash history (`VERIFIED` live):** `Workspace` / `System` sidebar grouping and `#view` hash routing with working browser Back/Forward (`a5b0cc3`).

---

## 2. Reconciliation of Prior Audit Findings & Recent Handoff Claims

### 2A. Prior Audit Findings (`48d126a` → `6ecfb1e`)

| Prior ID / Area | Status at `6ecfb1e` | Current Evidence (Verified Live / Code / Tests) |
| --- | --- | --- |
| **A1** Settings `<details>` collapses on re-render / Preview route | **Fixed (`VERIFIED` live)** | Live desktop test: clicking `Preview route` kept `Advanced registries & routing` open (`open` persisted) and rendered results in place. (`test/ux-audit-phase1.test.ts`) |
| **A2** Relationship map mis-navigates Tools & drops workers/remote tasks/policies | **Fixed (`VERIFIED` live)** | Live desktop test: clicking `browser` tool node → `Open Tools` navigated to `#settings` with Advanced expanded (`details[open]=1`). Focus dropdown includes `Workers`, `Remote tasks`, `Verification policies`. |
| **A3** Raw JSON in primary Dashboard, Devices, Models, Settings UI | **Fixed (`VERIFIED` live)** | Live desktop test: Overview expanded `Remote workers` shows `"No remote tasks yet"`, Models/Settings no longer show `declared: {}` / `verified: {}`. (Truncated JSON remains only in detail/error cells.) |
| **A4** Devices inputs unstyled & status pills uncolored | **Fixed (`VERIFIED` live)** | Live desktop test: `dwName`, `dwNetworkAddress`, `rtIdem` match dark theme with `.field` wrappers; `.pill.ok/.bad/.warn` defined in `styles.css`. |
| **A5** Retry unwired; privacy/routing missing from Chat & Projects | **Partially fixed (`VERIFIED` live)** | **Fixed:** Projects `Retry (reset + run)` wired to `POST /api/tasks/:id/retry` + `/execute`; `Local only` / `Privacy restricted` checkboxes wired in both Chat (`Message options`) and Projects (`New task`). **Still open:** `routing_rules` / evidence routing remain unused in Chat, Coding, and Projects UI execution. |
| **A6** Misleading Dashboard Agents hint; duplicated OpenCode banner; favicon 404 | **Fixed (`VERIFIED` live)** — *but replaced by a new Overview OpenCode defect (see M1)* | Live desktop test: 0 console errors on load (inline SVG favicon); Coding banner deduplicated; Overview Agents card shows `configured (idle)` with accurate hint. However, the new Overview `CODING RUNTIME (OPENCODE)` card falsely shows `Ready` when OpenCode is not running (**M1**). |
| **A7** Desktop form alignment, clipping & Cost stat wrapping | **Partially fixed (`VERIFIED` live)** | **Fixed:** Overview `Cost` renders `"—"` single-line; Models 4-col forms align cleanly; Agents 4-col grid reduces clipping. **Still present:** Coding `WORKSPACE PATH` wraps `Load` below input (`113px` vs `57px` neighbors); Agents & Devices 2-line labels shift inputs down `~17px`. |
| **B1** IA sprawl & duplicated registries | **Partially fixed (`VERIFIED` live)** | Sidebar grouped into `Workspace` / `System`, Overview rebuilt with collapsed diagnostics. **Still present:** 12 views remain; Settings → Advanced still duplicates Providers, Models, Runtimes, and Integrations (`22,025px` on mobile). |
| **B2** Vertical sprawl & permanently expanded forms | **Partially fixed (`VERIFIED` live)** | Overview collapsed (`926px` mobile) and Projects `Advanced options` collapsed. **Still present:** Agents (`4,887px`), Models (`7,498px`), Projects (`3,017px`), and Settings expanded (`22,025px`) remain permanently expanded inline forms. |
| **B3** Chat diagnostics bury conversation | **Fixed (`VERIFIED` live)** | Live desktop test: `Connection details` collapsed by default (`41.6px`), compact status bar + destination pill at top. **New mobile regression:** `Attach image` button squeezes the mobile composer textarea to `~125px` (**M2**). |
| **B4** Technical jargon & internal IDs | **Partially fixed (`VERIFIED` live)** | Plain-language next steps added to Overview, Chat, and Projects task cards. Technical labels (`ECONNREFUSED`, `Linked providerId`, `Depends on task ids`, `opencode-http`, raw UUID fields) remain across system forms. |
| **B5** Mobile topbar status & accessibility | **Partially fixed (`VERIFIED` live)** | Provider pill is now visible at `390px`, **but hard-clips without ellipsis (`"Local Qwen · Disc"`)** (**M5**). 12 `window.confirm()`/`window.prompt()` calls remain while `#modalRoot` is unused; no drawer focus trap. |

### 2B. Recent Handoff Claims Re-Checked at `6ecfb1e`

| Claimed Feature | Verdict | Evidence & Real Integration Boundary |
| --- | --- | --- |
| **Local typecheck & test suite** | **VERIFIED** | `npm run typecheck` exit 0; `npm test` **146/146 pass** on Linux Node `v22.23.5` (all fixture/local tests; no live cloud/OpenCode/Windows run). |
| **Playbook library & proposals (`src/playbooks.ts`)** | **VERIFIED (fixtures & UI)** | Discovery (metadata only), deterministic keyword suggestion, workspace toolbox loading, and diff-based human-approved proposals are implemented and tested (`test/playbooks.test.ts`, `test/playbook-proposals.test.ts`). **Limits:** `PLAYBOOK_DIR` requires restart to change; proposals excluded from export/import; `resolvePlaybookPath` does not call `realpathSync` on symlinks; live UI with populated playbooks was not exercised (no `PLAYBOOK_DIR` set). |
| **Evidence-based model routing (`src/routing.ts`)** | **VERIFIED (API/preview only)** | `GET /api/routing/evidence` and `GET /api/routing/recommendations` aggregate real check outcomes and reported costs honestly (`test/routing-evidence.test.ts`). **Gap:** Opt-in checkbox exists only in `Settings → Advanced → Preview route` — no real UI workflow executes via evidence routing (**M4**). |
| **Real MCP stdio (`src/mcp.ts`)** | **VERIFIED (manual tool call only)** | Shell-free stdio spawn (`initialize`, `tools/list`, `tools/call`, bounded timeout, minimal env) works against fixture MCP server (`test/mcp-integration.test.ts`). **Gap:** Owner-initiated manual calls only (`POST /api/integrations/:id/call`); **not wired into Chat, Coding Agent, or Projects agent execution**; MCP-over-HTTP is unsupported (**M3**). |
| **Capability-aware image input** | **VERIFIED (fixtures & UI control)** | Chat composer attaches 1 image (`≤6 MB`, allowlisted MIME), gated by `supportsImageInput: true`, never stored as bytes, OpenAI + Anthropic payload shapes fixture-tested (`test/image-input.test.ts`). **Gap:** Live vision inference `UNTESTED`; mobile composer button causes severe textarea squeeze (**M2**). |
| **Trustworthy shared project memory** | **VERIFIED (fixtures & UI)** | Deterministic keyword relevance ranking in `selectMemoriesForAgent`, explicit Chat opt-in with destination labels, credential-pattern rejection, stale (`>90d`) & conflict flags, and human-approved task proposals (`test/memory-trust.test.ts`). **Gap:** Direct Coding Agent still receives no memory; keyword overlap (not semantic) ranking. |
| **Unified task flow (`Projects`)** | **VERIFIED (live UI & fixtures)** | Goal + success condition + checks + Playbook + collapsed Advanced options + inline proposed coding model & tool scope verified live in browser (`test/task-flow.test.ts`). **Gap:** Approvals still require switching to Coding Agent; `Workspace directory` in Advanced is still free-text instead of a workspace picker. |
| **Windows portability** | **INFERRED / UNTESTED on Windows** | `mcpSpawnPlan` (`.cmd`/`.bat` via `cmd.exe`), `src/platform.ts`, `scripts/run-tests.mjs`, and `docs/WINDOWS.md` are in place and unit-tested on Linux. **Correction (2026-12-29):** Windows CI *has* now run — GitHub Actions run `52594287961` on `6ecfb1e` (`windows-latest` × Node 22/24/26): typecheck passed, **145/146 tests passed**, 1 failed (`frontend-routes` source checks) because its LF-only regexes met the CRLF checkout of `public/styles.css`; `npm run build` was skipped, Ubuntu jobs all passed. A test-only CRLF-normalization fix and its post-push CI result are recorded in `CONTINUATION.md`. **Physical Windows 11 execution remains UNTESTED** — a CI runner is not a user PC. |

---

## 3. Prioritised Findings (Grouped by Severity)

Findings are explicitly tagged as **[DEFECT]** (verified bug, broken link, or false state) or **[DESIGN OPINION]** (IA, hierarchy, progressive disclosure, or polish recommendation).

### Blocker
*None found in core safety or startup paths on Linux.* (Loopback security, secret handling, one-time approvals, workspace symlink blocking, and 146/146 tests all pass.)

---

### Major

#### M1. [DEFECT] Overview `CODING RUNTIME (OPENCODE)` card falsely reports `Ready` when OpenCode is not running
- **Page / Journey:** Overview (`#dashboard`) → Journey 1 (First visit) & Journey 3 (Start a coding task).
- **What was observed:** On a clean machine with **no OpenCode process running**, the Overview `CODING RUNTIME (OPENCODE)` card displays a green **`Ready`** chip, text `"Ready for coding tasks. OpenCode runtime is enabled; run Test to refresh readiness."`, and a primary **`Start a coding task`** button. Clicking `Start a coding task` opens `#coding`, which immediately shows `"OpenCode service not found..."` with all 7 controls disabled.
- **Evidence:** Verified live at `http://127.0.0.1:3457/` (desktop `1440×900` and mobile `390×844`) where `opencode` is absent. Root cause in `public/app.js` / `src/server.ts`: Overview derives readiness from the integration registry's `executionStatus === "available"` (which means the OpenCode *adapter is supported and enabled*, even when `lastState` is `"unchecked"` and no live `/api/info` probe succeeded), rather than live reachability from `/api/coding/status`.
- **User impact:** Directly breaks first-visit trust and ZenAgentic's core state-truthfulness rule (`enabled ≠ connected/ready`): users click a green `Ready` CTA and immediately hit a dead-end error screen.
- **Confidence:** `VERIFIED`
- **Severity:** `major`
- **Recommendation:** Distinguish **`Enabled (not checked)`** / **`Not reachable`** from **`Ready (connected)`** on Overview by either checking live OpenCode reachability in `/api/dashboard` (fast loopback probe with short timeout) or showing `"Enabled — connection not checked"` with a `Check connection` / `Open Coding` action whenever `lastState !== "available"`.

#### M2. [DEFECT] Mobile Chat composer squeezed to ~125px wide by inline `Attach image` button
- **Page / Journey:** Chat (`#chat`) at phone width (`390×844`) → Journey 2 (Chat & Image input).
- **What was observed:** In the `.composer` flex row on a `390px` phone screen, the full-text `Attach image` button, the message `textarea`, and the `Send` button all sit on one horizontal row. This squeezes the `textarea` to `~125px` wide, forcing its placeholder onto 4+ wrapped lines with an internal vertical scrollbar.
- **Evidence:** Verified live at `390×844` on `http://127.0.0.1:3457/#chat`. (`public/app.js` composer markup + `public/styles.css` `.composer` flex layout).
- **User impact:** Makes typing a normal message on a phone cramped and frustrating on the primary workspace screen.
- **Confidence:** `VERIFIED`
- **Severity:** `major`
- **Recommendation:** On mobile (`≤640px`, or everywhere), place `Attach image` as a compact icon button (`aria-label="Attach image"`) or move attachment + `Send` into a clean bottom action bar beneath a full-width `textarea`.

#### M3. [DEFECT / INTEGRATION GAP] Direct Coding Agent and MCP stdio are disconnected from ZenAgentic's agent, model, memory, and execution loops
- **Page / Journey:** Coding (`#coding`), Integrations (`#integrations`), Agents (`#agents`), Models (`#models`) → Journeys 3, 5, 6.
- **What was observed:**
  1. **Coding Agent (`POST /api/coding/sessions`)** reads OpenCode's live model list and OpenCode's own `build`/`plan` agents only. It ignores ZenAgentic's `models.enabled` switches, cannot select a ZenAgentic Agent Profile, and injects zero project Memory.
  2. **MCP stdio (`src/mcp.ts`)** works only via manual owner-initiated calls (`POST /api/integrations/:id/call` in Integrations/Settings). Neither Chat, Coding Agent, nor Projects task execution can invoke discovered MCP tools, and `tools`-table `mcp` entries are not synced from MCP discovery.
- **Evidence:** `src/server.ts` (`/api/coding/sessions` POST), `src/mcp.ts`, `CONTINUATION.md:67`, `test/mcp-integration.test.ts`.
- **User impact:** Users who configure a custom agent in Agents, disable a model in Models, save notes in Memory, or connect an MCP server in Integrations see no effect in Coding Agent or everyday agent workflows.
- **Confidence:** `VERIFIED`
- **Severity:** `major`
- **Recommendation:** Clearly badge MCP stdio as `"Manual tool test/call (agent tool-loop planned)"` until wired into an execution loop; in Coding Agent, either surface a plain one-line note explaining that OpenCode's own live models/agents are used directly (while ZenAgentic profiles & memory run via Projects) or allow selecting a ZenAgentic Agent Profile + respecting `models.enabled` on session creation.

#### M4. [DEFECT / INTEGRATION GAP] Routing rules & evidence-based routing are preview/API-only — unused by any everyday UI workflow
- **Page / Journey:** Settings → Task routing rules & Preview route; Chat; Projects → Journeys 2, 3, 7.
- **What was observed:** ZenAgentic has 4 seeded routing rules (`planning`, `coding`, `research`, `review`), a full deterministic routing engine (`src/routing.ts`), and new evidence-based recommendations (`GET /api/routing/evidence`, `recommendations`, opt-in `useEvidence`). However, **zero UI workflows** (Chat, Coding, or Projects) actually execute using `routing_rules` or evidence routing (`POST /api/chat` supports `routeTaskType`, but Chat UI deliberately omits it when a model picker is shown; Projects ignores routing rules completely).
- **Evidence:** `public/app.js` (`routeTaskType` appears only in Settings rule creation/preview), `CONTINUATION.md:73, 136`, `src/server.ts:5685-5720`.
- **User impact:** Users spend time configuring routing rules and inspecting evidence recommendations without realising they have zero effect on any button they click in Chat, Coding, or Projects.
- **Confidence:** `VERIFIED`
- **Severity:** `major`
- **Recommendation:** Label Task routing rules explicitly as `"Preview & API policy (automatic UI dispatch planned)"`, or add a clean opt-in `"Auto-select by task type"` mode in Chat and Projects so configured rules and evidence recommendations actually govern work.

#### M5. [DESIGN OPINION] Settings → Advanced duplicates 4 full registries, creating a 22,025px mobile sprawl and no single source of truth
- **Page / Journey:** Settings (`#settings`), Models (`#models`), Integrations (`#integrations`).
- **What was observed:** Expanding `Advanced registries & routing` in Settings renders full duplicate lists and creation forms for `Provider registry`, `Model registry`, `Runtimes`, and `Unified integration registry` (already on Models and Integrations), plus `Execution and budget limits`, `Tools`, `Verification policies`, `Routing rules`, and `Relationship view`. Total Settings height on mobile (`390×844`): **`22,025px`** (~26 screens; desktop `10,813px`).
- **Evidence:** Verified live at `390×844` and `1440×900` on `http://127.0.0.1:3457/#settings`.
- **User impact:** Severe cognitive load and confusion over where to edit providers, models, or integrations; buries essential everyday controls like **Spending limits** and **Verification policies** inside an enormous monolithic `<details>` block.
- **Confidence:** `VERIFIED` (measurements) / Design opinion (reorganization)
- **Severity:** `major`
- **Recommendation:** Remove the 4 duplicated registries from Settings and replace them with concise cross-links to **Models** and **Integrations**. Promote **Execution & budget limits** directly beside **Usage & estimated cost** at the top level of Settings, and move **Tools, plugins & MCP** onto **Integrations** so every concept has exactly one home.

---

### Moderate

#### O1. [DEFECT] Mobile topbar provider pill hard-clips text without ellipsis at `≤480px`
- **Page / Journey:** Global shell at phone width (`390×844`).
- **What was observed:** The `#globalProviderBadge` pill is visible at `390px` (`x=230.4, w=132.6px`), which improves on the earlier hidden state, but its text is cut off mid-word without an ellipsis (`"Local Qwen · Disc"`).
- **Evidence:** Verified live at `390×844` on `http://127.0.0.1:3457/`. `.pill` uses `display: inline-flex`, so `text-overflow: ellipsis` on `.pill` does not truncate its text node unless wrapped in an `overflow: hidden; text-overflow: ellipsis` child `<span>`.
- **User impact:** Looks broken/unfinished on every phone screen.
- **Confidence:** `VERIFIED`
- **Severity:** `moderate`
- **Recommendation:** Wrap the pill label text in `<span class="pill-text">` with `overflow: hidden; text-overflow: ellipsis; min-width: 0;` and keep the status dot fixed (`flex-shrink: 0`).

#### O2. [DEFECT] Desktop form alignment regressions on Coding, Agents, and Devices
- **Page / Journey:** Coding (`#coding`), Agents (`#agents`), Devices (`#devices`) at desktop (`1440×900`).
- **What was observed:**
  - **Coding:** `WORKSPACE PATH (EXISTING DIRECTORY)` wraps to 2 lines and pushes the `Load` button underneath the input, making that grid cell `113.1px` tall vs `56.6px` for its three neighbors (`Known project directory`, `Model`, `Agent`).
  - **Agents & Devices:** 2-line uppercase labels (`MODEL PROVIDER / OPENCODE PROVIDER`, `CONTEXT BUDGET (TOKENS, OPTIONAL)`, `NETWORK ADDRESS (MAGICDNS/IP, INFORMATIONAL)`) shift their inputs down by `~17px` relative to single-line neighbors.
- **Evidence:** Verified live at `1440×900` on `http://127.0.0.1:3457/#coding`, `#agents`, `#devices`.
- **User impact:** Uneven, ragged form rows make scanning and editing harder on desktop.
- **Confidence:** `VERIFIED`
- **Severity:** `moderate`
- **Recommendation:** Shorten verbose uppercase labels to 1 line (moving parenthetical notes into subtle helper hints), place `Load` inline inside a `display: flex; flex-wrap: nowrap` input group on Coding, and cap dense forms to 2–3 columns (`minmax(280px, 1fr)`).

#### O3. [DESIGN OPINION] Permanently expanded creation forms & raw ID text inputs inflate mobile scrolling and add friction
- **Page / Journey:** Agents (`4,887px` mobile), Models (`7,498px` mobile), Projects (`3,017px` mobile), Devices (`2,287px` mobile).
- **What was observed:** Every "New / Add" form (10–17 fields) is permanently expanded inline, and several fields still require typing raw paths or IDs (`Workspace directory` in Projects Advanced, `Depends on task ids`, `Allowed project ids`, `Linked providerId`) instead of picking from existing workspaces, tasks, projects, or providers.
- **Evidence:** Verified live at `390×844` and `1440×900` on `http://127.0.0.1:3457/`.
- **User impact:** Forces long scrolling on phones to reach existing items and requires manual copy-pasting of internal UUIDs.
- **Confidence:** `VERIFIED` (observations) / Design opinion
- **Severity:** `moderate`
- **Recommendation:** Collapse creation forms behind a primary `+ New ...` toggle/drawer (using the existing unused `#modalRoot`), and populate workspace, project, task-dependency, and provider fields from real dropdowns/checkboxes.

#### O4. [DEFECT / WORKFLOW FRICTION] Projects approvals require context-switching to Coding; `agent.verificationPolicyId` & auto-triggers remain unused
- **Page / Journey:** Projects (`#projects`) → Coding (`#coding`) → Settings → Journey 4.
- **What was observed:** When a delegated task tree in Projects pauses for a file-edit or shell approval, the user must leave Projects (`Open session` → `#coding`) to approve/reject, then return to Projects to follow the tree. Separately, `agent.verificationPolicyId` is still stored-only (manual Coding review always uses the *first enabled* global verification policy), and `trigger` (`on_code_change`/`always`) never triggers automatically.
- **Evidence:** `src/server.ts`, `public/app.js`, `CONTINUATION.md:38, 90`.
- **User impact:** Multi-step context switching during supervised runs; minor confusion over why per-agent verification policies exist in the Agents form.
- **Confidence:** `VERIFIED`
- **Severity:** `moderate`
- **Recommendation:** Keep the honest stored-only labels (or hide `Verification policy` inside an Advanced section of Agents until `POST /api/verify` exists), and consider surfacing pending approval cards inline on active Projects task details (or via a shared Inbox/Approval drawer).

#### O5. [DEFECT / ACCESSIBILITY] Browser-native `window.confirm()`/`window.prompt()`, unstyled `<input type="file">`, and missing drawer focus management
- **Page / Journey:** Global shell, Chat, Projects, Agents, Memory, Devices, Integrations, Settings.
- **What was observed:** `public/app.js` calls `window.confirm()` / `window.prompt()` in **12 places** (auth token, delete chat/project/task/agent/memory/integration/model, retry task, cancel task, revoke worker, requeue uncertain task, JSON restore), while `<div id="modalRoot"></div>` in `public/index.html:101` is completely unused. Settings `Storage, export & backup` renders an unstyled light-mode browser `Choose File` button. Opening the mobile sidebar drawer does not move or trap keyboard focus.
- **Evidence:** `rg` on `public/app.js` + live desktop/mobile browser inspection at `http://127.0.0.1:3457/`.
- **User impact:** Jarring native popups in mobile webviews/PWAs, visual mismatch in Settings, and uneven keyboard navigation on mobile.
- **Confidence:** `VERIFIED`
- **Severity:** `moderate`
- **Recommendation:** Replace `window.confirm`/`prompt` with a single small reusable accessible modal helper mounted in `#modalRoot`, style the Restore file picker button, and move focus into the mobile drawer when opened (returning focus to `#menuBtn` on close/Escape).

---

### Minor

#### N1. [DEFECT] Devices empty-state text clipped in `604px` table wrapper on mobile; 3 stat cards wrap unevenly
- **Page / Journey:** Devices (`#devices`) at `390×844`.
- **What was observed:** Because `.table` has `min-width: 560px`, the empty-state sentence inside `Remote workers` (`604px` wide) is clipped past the right edge of the `313.8px` mobile container unless scrolled horizontally. The 3 stat cards render 2-up on row 1 and 1 orphan card on row 2.
- **Evidence:** Verified live at `390×844` on `http://127.0.0.1:3457/#devices`.
- **User impact:** Minor readability inconvenience on phones when no workers are registered.
- **Confidence:** `VERIFIED`
- **Severity:** `minor`
- **Recommendation:** Render the empty state as a normal `.empty-state` block outside `<table>` when `workers.length === 0` or `tasks.length === 0`.

#### N2. [DEFECT / HARDENING] `src/playbooks.ts` path checks do not resolve symlinks via `realpathSync`; `PLAYBOOK_DIR` requires restart
- **Page / Journey:** Projects → Playbook library (`src/playbooks.ts:110-127`).
- **What was observed:** `resolveInside()` uses `path.resolve()` without `fs.realpathSync()`. While task workspaces are separately protected by `resolveWorkspaceDirectory`'s symlink scan, a symlink inside `PLAYBOOK_DIR` pointing outside would not be caught by `resolvePlaybookPath()`. Also, changing `PLAYBOOK_DIR` requires restarting the server, and `playbook_proposals` are not included in JSON export/import.
- **Evidence:** `src/playbooks.ts:110-127`, `CONTINUATION.md:83, 101`.
- **User impact:** Low immediate impact (local owner-configured folder), but inconsistent with ZenAgentic's strict `realpathSync` symlink hardening elsewhere.
- **Confidence:** `VERIFIED`
- **Severity:** `minor`
- **Recommendation:** Apply `realpathSync` canonicalisation in `resolveInside()` (consistent with `src/security.ts` / workspace checks) and document proposal non-export clearly in Settings backup notes.

#### N3. [DESIGN OPINION] Calendar is a sparse standalone top-level view; `PLAYBOOK_DIR` & `.env` setup have no guided checklist
- **Page / Journey:** Calendar (`#calendar`), Models, Settings.
- **What was observed:** Calendar (`224px` tall on desktop when empty) shows only persisted task timestamps because external calendar integrations are planned. Built-in providers and `PLAYBOOK_DIR` still require editing `.env` and restarting without a compact in-app setup checklist.
- **Evidence:** Verified live at `1440×900` on `http://127.0.0.1:3457/#calendar`.
- **User impact:** Adds an extra top-level navigation item with minimal standalone utility until external calendar integrations exist.
- **Confidence:** `VERIFIED` (observation) / Design opinion
- **Severity:** `minor`
- **Recommendation:** Fold Calendar into Projects as a `Timeline` tab (or keep under System as secondary until real calendar adapters exist).

---

## 4. Main Journey Walkthroughs & Current Friction (`6ecfb1e`)

1. **First visit (Overview → understand what is ready and next step):**
   - *Progress:* Dramatically cleaner than before (`528px` desktop / `926px` mobile collapsed). Chat readiness, contextual actions, and non-zero at-a-glance facts are clear and honest.
   - *Friction:* **`CODING RUNTIME (OPENCODE)` falsely claims `Ready` when OpenCode is not running (M1)**, immediately leading first-time users into a disabled Coding screen. Mobile topbar badge hard-clips (`"Local Qwen · Disc"`, **O1**).
2. **Choose a model and use it in Chat:**
   - *Progress:* Compact status bar, collapsed `Connection details`, destination pill (`Stays local` / `Cloud provider`), upfront local-only conflict warning (verified live!), exact registry-model preflight, and capability-gated image attachment all work cleanly.
   - *Friction:* Two separate dropdowns (`Model provider` + `Registry model` across all providers) still feel awkward compared to one grouped picker; no one-click `"Use in Chat"` button from Models; **mobile composer `textarea` is squeezed to `~125px` by `Attach image` (M2)**; no UI access to `routeTaskType` (**M4**).
3. **Select an agent and run a coding task through OpenCode:**
   - *Progress:* Projects unified task flow (`Goal` → `Success condition` → `Success checks` → `Playbook` → `Project/Agent` → collapsed `Advanced options`) with live inline `Coding model` and `Tools` scope lines (verified live!) is a huge improvement.
   - *Friction:* Two mental models of "Agent" remain — direct **Coding** (`#coding`) only offers OpenCode's `build`/`plan` and ignores ZenAgentic's Agents, Models enable/disable, and Memory (**M3**). Projects `Workspace directory` is still a free-text path inside Advanced rather than a workspace picker.
4. **Follow progress, approvals, file changes, tests, cancellation, recovery, and resumption:**
   - *Progress:* Coding session restart recovery (`unknown`/`interrupted`/`completed`), missing-session inspection, blocked outside-workspace approvals, deterministic checks, altered-test-file detection, and Projects `Retry (reset + run)` are all solid and well-tested.
   - *Friction:* Approvals for Projects task trees still require switching to Coding (`Open session`) (**O4**); dedicated task-tree recovery actions (beyond `Retry (reset + run)` and manual status transitions) remain planned; reviewer setup still lives inside Settings → Advanced.
5. **Configure/enable a provider, plugin, integration, or connector and see real effect:**
   - *Progress:* Disabled OpenCode now truly blocks all coding routes with zero OpenCode calls; non-OpenCode integrations show honest `execution unavailable` chips; MCP stdio (`src/mcp.ts`) executes real `initialize`/`tools/list`/`tools/call` with explicit `allow` permission gating.
   - *Friction:* **Two separate registries** (`Tools, plugins & MCP` in Settings vs `Integrations` page) still split related concepts; MCP stdio is manual-call-only and not wired into Chat/Coding/Projects agents (**M3**); Settings → Advanced duplicates 4 full registries (**M5**).
6. **Use project-scoped memory or knowledge in a task and understand source/scope:**
   - *Progress:* Huge leap — Chat now has explicit opt-in Memory selection with destination disclosure; Projects tasks rank relevant memories deterministically, log titles/skips/destination in `context_selected`, refuse credential-like text, flag stale/conflicting notes, and propose new memories for human approval after verified completion.
   - *Friction:* Direct **Coding Agent** still injects zero memory (**M3**); no pre-run preview of which memories a Projects task will select before clicking `Run tree`.
7. **Understand cost, model identity, permissions, data destination, and outcome:**
   - *Progress:* Chat destination pill + upfront privacy conflict warning + retry visibility in reply meta + Projects plain-language state (`Completed — verified` vs `Review — unverified`) + recorded tokens/cost/changed files on task details are genuinely trustworthy.
   - *Friction:* **Spending limits** are still buried inside `Settings → Advanced registries & routing` instead of beside `Usage & estimated cost` (**M5**); coding-session latency is not recorded (honestly marked missing in routing evidence); no UI edit button for existing model pricing.

---

## 5. System Connection Map (`6ecfb1e`)

| Source / Configuration | Target Operation | Status | Evidence & Notes |
| --- | --- | --- | --- |
| **Provider `enabled` & creds** (`provider_configs`) | Chat (`/api/chat`) & Model Review | **VERIFIED LINK** | Enforced server-side (`400`); free preflight before inference (`test/model-selection.test.ts`). |
| **Model `enabled`, `modelRegistryId`, `supportsImageInput`** (`models`) | Chat (`/api/chat`, `Test`, `Test Prompt`, image upload) | **VERIFIED LINK** | Exact model preflighted/sent; image rejected `400` unless `supportsImageInput === true` (`test/image-input.test.ts`). |
| **Model `enabled`** (`models`) | Direct Coding Agent (`/api/coding/sessions`) | **BROKEN / SEPARATE** | Coding Agent validates only against OpenCode's live list, ignoring ZenAgentic `models.enabled`. |
| **Routing Rules & Evidence** (`routing_rules`, `/api/routing/evidence`) | Chat / Coding / Projects UI | **MISSING UI LINK** | Works in API & Settings `Preview route` (opt-in `useEvidence`); zero everyday UI workflows dispatch through it. |
| **Agent Profile** (`agents`: purpose, instructions, model, toolPermissions, memoryAccess, budgets, `maxConcurrency`) | Projects Task Tree (`/api/tasks/:id/execute`) | **VERIFIED LINK** | Reaches OpenCode (`test/agent-profile-execution.test.ts`); non-OpenCode runtimes rejected cleanly. |
| **Agent Profile** (`agents`) | Direct Coding Agent & Chat | **MISSING LINK** | Neither `#coding` nor `#chat` can select or apply a ZenAgentic Agent Profile. |
| **Agent `verificationPolicyId`** | Manual Review / Auto Verify | **STORED ONLY** | Manual review uses the *first enabled* global policy; `POST /api/verify` and auto triggers are planned. |
| **Built-in Tools** (`tools` kind `builtin`) | Coding Agent & Projects Execution | **VERIFIED LINK** | Appended to OpenCode session ruleset via narrow-only intersection (`src/orchestrator.ts`). |
| **OpenCode Integration `enabled`** (`integrations` id `opencode`) | Coding Agent & Projects Execution | **VERIFIED LINK** | Disabling blocks all coding routes with zero OpenCode HTTP calls (`test/integrations.test.ts`). **UI bug:** Overview shows `Ready` when enabled even if OpenCode is offline (**M1**). |
| **MCP stdio Integration** (`integrations` kind `mcp`, `src/mcp.ts`) | Owner manual call (`POST /api/integrations/:id/call`) | **VERIFIED LINK** | Real JSON-RPC `initialize` / `tools/list` / `tools/call` gated by `permissions.effect === "allow"` (`test/mcp-integration.test.ts`). |
| **MCP / Plugins** (`integrations` / `tools`) | Chat / Coding / Projects agent loops | **MISSING LINK (PLANNED)** | Not wired into any agent tool-calling loop; MCP-over-HTTP unsupported; `tools` table not synced from MCP discovery. |
| **Memory** (`memories`: approved notes) | Chat (explicit opt-in) & Projects (ranked relevance) | **VERIFIED LINK** | Server-enforced project/private scoping, credential refusal, untrusted framing, destination shown (`test/memory-workflow.test.ts`, `test/memory-trust.test.ts`). |
| **Memory** (`memories`) | Direct Coding Agent (`/api/coding/sessions`) | **MISSING LINK** | Direct Coding Agent injects no memory. |
| **Playbooks & Proposals** (`PLAYBOOK_DIR`, `src/playbooks.ts`) | Projects Task Tree (`/api/tasks/:id/execute`) | **VERIFIED LINK (FIXTURES)** | Metadata discovery, keyword suggestion, workspace toolbox loading, diff-based human-approved proposals (`test/playbooks.test.ts`, `test/playbook-proposals.test.ts`). Untested with live OpenCode. |
| **Task Contract, Checks & Retry** (`successChecks`, `POST /retry`) | Projects Task Lifecycle | **VERIFIED LINK** | Parks in `REVIEW`, blocks `COMPLETED` on failed/unverified/altered-test checks; `Retry (reset + run)` wired (`test/closed-loop.test.ts`). |
| **Workers & Remote Tasks** (`workers`, `remote_tasks`) | Devices UI & Relationship Map | **VERIFIED LINK (LOCAL)** | Loopback worker + lease/uncertain reconciliation tested locally (`test/distributed.test.ts`); real Tailscale/VPS/GPU **UNTESTED**. |

---

## 6. Recommended Information Architecture & Visual Principles

Keep the existing dark operator aesthetic and grouped sidebar (`Workspace` / `System`), and apply the **smallest set of structural simplifications** that remove duplication and clutter:

1. **One authoritative home per entity (eliminate Settings duplication):**
   - **Models:** sole home for Providers, Discovery, Model Profiles, and Runtimes.
   - **Integrations & Tools:** sole home for OpenCode, Built-in Tool Permissions (moved out of Settings), and MCP/Plugin integrations (clearly distinguishing *Active runtime*, *Manual MCP tool call*, and *Config/health-check only*).
   - **Settings:** top-level **Usage & Spending Limits** (move `Execution and budget limits` out of Advanced), **Verification & Review Policies**, **Backup / Export / Restore**, and a small collapsed **Advanced (Routing rules & preview, Recent errors, About)**.
   - **Projects:** absorb **Calendar** as a `Timeline` tab when ready, keeping the sidebar focused.
2. **Progressive disclosure on forms:** Keep the pattern already proven on Overview and Projects `Advanced options` — collapse creation forms behind `+ New ...` buttons/drawers (`#modalRoot`), keep 3–5 everyday fields visible, and tuck rare technical knobs under `Advanced`.
3. **Calm, truthful status hierarchy:** Never show green `Ready` unless a live check confirmed reachability. Use single-line labels in `.form-grid`, truncate mobile topbar pills cleanly with ellipsis, and give the mobile Chat composer a full-width textarea.
4. **Extensibility without hardcoding:** Built-in providers still rely on `.env` for URLs/default models, while custom providers/models/MCP servers/playbooks are already extensible via UI/API/env. Keep new capabilities (like `supportsImageInput`) declared-only and additive rather than hardcoded by model name.

---

## 7. Scope Classification: Default vs Advanced vs Later Phase

| Tier | Belongs Here | Rationale |
| --- | --- | --- |
| **Default experience** | Overview (truthful readiness for Chat + live OpenCode + waiting approvals), Chat (unified model picker, destination pill, collapsed diagnostics, mobile-friendly composer + image attach, opt-in Memory & privacy), Coding (OpenCode sessions, approvals, diffs, deterministic checks, manual model review), Projects (unified task contract, Playbook picker, real Retry, verified completion), Memory (search, notes, proposals), Models (Providers, Discovery, toggle/check), Agents (Basics editor), Settings (Usage + Spending Limits + Backup/Restore), Inbox. | Everyday workflows that work end-to-end today and serve nontechnical operators cleanly. |
| **Advanced configuration** | Custom providers & self-hosted GPU runtimes, Manual model pricing/limits, Agent advanced constraints (tool permission overrides, context/spend caps, concurrency), Built-in tool permission matrix, MCP stdio manual tool calls, Verification policy creation, Routing rules + evidence preview, Devices & Remote Workers, System Relationship Map, Task Timeline (Calendar). | Real, tested capabilities for power users — should be 1 click away without dominating default forms. |
| **Later phase (honestly planned)** | Agent-dispatched MCP & plugin tool loops, MCP-over-HTTP, Automatic verification triggers & `POST /api/verify`, Automatic UI routing-rule dispatch, Direct Coding Agent integration with ZenAgentic profiles/memory, Dedicated task-tree interrupted-recovery UI, External calendar integrations, Semantic memory ranking, Physical Windows 11 & Tailscale/VPS/GPU validation. | Tracked in `ARCHITECTURE.md` §1b and `ROADMAP.md`; keep clearly labelled planned until built and verified. |

---

## 8. Phased Improvement Plan (Ordered by User Value & Dependency)

### Phase 1 — Immediate Truthfulness & Mobile Polish (Small, high-value, zero backend risk)
1. **Fix Overview `CODING RUNTIME (OPENCODE)` false `Ready` badge (M1):** probe live OpenCode reachability or label unchecked OpenCode as `"Enabled — not checked"` / `"Offline"` instead of `"Ready"`.
2. **Fix mobile Chat composer squeeze (M2):** move `Attach image` to a compact icon button or action bar beneath a full-width `textarea` on `≤640px`.
3. **Fix mobile topbar pill clipping (O1):** wrap pill text in a truncating `<span>` with `text-overflow: ellipsis`.
4. **Fix desktop form row alignment (O2) & Devices mobile empty state (N1):** single-line labels, inline `Load` input group on Coding, render empty state outside `<table>` on Devices.

### Phase 2 — De-Duplicate Settings & Smooth Everyday Flows (High UX value, UI-only)
1. **Eliminate Settings registry duplication (M5):** remove duplicated Provider/Model/Runtime/Integration forms from Settings → Advanced; move **Execution & budget limits** beside **Usage & estimated cost**; move **Tools** onto **Integrations**.
2. **Replace raw ID inputs & native popups (O3, O5):** use workspace/project/task dropdowns in Projects & Agents; collapse heavy creation forms behind `+ New ...` triggers; add a reusable accessible modal helper in `#modalRoot` to replace the 12 `window.confirm`/`prompt` calls and add mobile drawer focus management.
3. **Clarify non-dispatched features (M4):** label Routing rules as `"Preview & API policy"` (or add opt-in `"Auto-select"` in Chat/Projects) and harden `resolveInside()` in `src/playbooks.ts` with `realpathSync` (N2).

### Phase 3 — End-to-End Integration Closing (Depends on Phase 2 clarity)
1. **Connect MCP stdio into an agent tool loop (M3)** with untrusted-output framing and per-call approval for non-read tools.
2. **Bridge Coding Agent with ZenAgentic registries (M3):** allow optional Agent Profile selection and respect `models.enabled` (or unify the direct Coding and Projects task launch paths).
3. **Surface pending coding approvals inline** on active Projects tasks or in a shared Approvals drawer (O4).

### Phase 4 — Validation Blocked on External Environments (Cannot be done in this Linux sandbox)
1. **Live OpenCode UI visual verification:** render active sessions, approval cards, diffs, deterministic checks, and model-review reports in a real browser with an active OpenCode daemon.
2. **Live provider inference verification:** verify real local inference (Ollama/llama.cpp) and vision/image input with an actual multimodal model, plus real local benchmark numbers.
3. **Windows 11 & CI validation:** observe GitHub Actions Ubuntu+Windows × Node 22/24/26 CI after push, and execute the `docs/WINDOWS.md` physical Windows 11 smoke checklist (including `.cmd`/`.bat` MCP stdio launchers).
4. **Private remote worker deployment:** test `npm run worker` over a real Tailscale/LAN host including disconnect → `uncertain` → explicit requeue.

---

## 9. Pages, States, Integrations & Workflows Not Inspected or Verified (`UNTESTED`)

1. **Live OpenCode Coding Agent & Task-Tree UI states (`UNTESTED`):** No OpenCode daemon exists in this VM. Active transcripts, tool-call cards, high-risk/blocked approval cards, file diffs, deterministic check output, model-review reports, and live task-tree execution were verified only via source code and automated fixture tests (`test/coding.test.ts`, `test/review.test.ts`, `test/closed-loop.test.ts`).
2. **Live Chat, Image Input & Model Review inference (`UNTESTED`):** No local inference server (`127.0.0.1:8080`/`11434`) or cloud API keys were present (and paid calls were intentionally avoided). Real upstream replies, vision inference, token/cost recording, and `inference-ready` transitions remain fixture-verified only.
3. **Live Playbook library & Playbook proposal UI (`UNTESTED` visually):** `PLAYBOOK_DIR` was unset on the disposable server, so the matched/ambiguous playbook suggestion banners and task-detail proposal diff (`Approve` / `Reject` / `Revise`) UI were verified via `src/playbooks.ts`, `public/app.js`, and `test/playbooks.test.ts` / `test/playbook-proposals.test.ts`, not visually rendered.
4. **Populated MCP stdio server, Memory proposals, Remote Workers & Calendar timelines (`UNTESTED` visually):** The disposable audit DB was clean/empty; populated MCP tool-call controls, memory proposal approve/reject cards, stale/conflict badges, active worker/remote-task rows, and multi-day Calendar views were verified in code and fixture tests (`test/mcp-integration.test.ts`, `test/memory-trust.test.ts`, `test/distributed.test.ts`), not visually rendered with live rows.
5. **Windows 11 execution, real touch devices & screen readers (`UNTESTED`):** All tests and browser checks ran on Ubuntu 24.04 Linux (`Node v22.23.5`) with headless Chromium. Physical Windows 11 execution, Android/Termux touch ergonomics, and real screen-reader traversal remain unverified. (Windows *CI runners* are separate evidence — see §2B Windows portability row: run `52594287961` executed on `windows-latest` and failed only the CRLF-sensitive test described there.)
6. **Local workspace vs `origin/master` sync:** Local workspace `/home/antigravity/dialectik144/ZenAgentic` remains at `4e07d8c` (untouched per audit rules); `origin/master` (`6ecfb1e`) was inspected via a temporary read-only clone.
