# ZenAgentic — Master Product, UX and Systems Audit

**Audit date:** 2026-12-29  
**Repository state:** branch `master`, commit `48d126a` (`Verify model selection end to end across Chat, agents and task review`), clean working tree, synced with `origin/master`.  
**Audit scope:** Codebase inspection (`public/`, `src/`, `test/`, docs), automated test execution on Node `v22.23.5` (Ubuntu 24.04), and live browser inspection of a disposable instance (`http://127.0.0.1:3456`, fresh SQLite DB, no `.env` secrets, no OpenCode daemon running) at **desktop (`1440×900`)** and **mobile (`390×844`)** viewports.  
**Constraints respected:** No application code modified; no paid models called; no credentials changed; no consequential actions approved; no arbitrary overall scores used.

**Confidence labels used throughout:**
- **VERIFIED** — directly observed in current source code, automated test execution, or live browser rendering/DOM measurements.
- **INFERRED** — deduced from code structure, API contracts, or architectural docs without live end-to-end execution of the external service.
- **UNTESTED** — could not be executed or visually verified in this environment (listed explicitly in Section 10).

---

## 1. Baseline Verification (Earlier Observations vs Current State)

| Earlier observation | Current status | Evidence |
| --- | --- | --- |
| Real OpenCode coding workflow & saved sessions | **VERIFIED** (in code & tests) / **UNTESTED** (live OpenCode absent in this VM) | `src/opencode.ts`, `src/server.ts:6003-6140`, `test/coding.test.ts` and `test/review.test.ts` pass (85/85). `CONTINUATION.md` documents live runs on Android/Termux with OpenCode v2.7.0; no OpenCode process exists in this audit VM, so live OpenCode UI states (active transcript, approval cards, diffs) were not visually rendered here. |
| Dense mobile forms | **VERIFIED (still true, though horizontal overflow is fixed)** | `public/styles.css:1728-1744` stacks `.form-grid`, `.two-col`, and `.provider-list` to 1 column at `≤820px` and wraps tables in `.table-wrap`. Live `390×844` inspection confirmed **zero horizontal page overflow** across all tested views. However, vertical density remains extreme: Settings (Advanced open) = `19,470px` (~23 screens, 65 fields), Models = `7,431px`, Dashboard = `6,112px`, Agents = `4,887px` (17 fields in one flat form). |
| Configured yet disconnected local model | **VERIFIED** | Built-in `Local Qwen` (`http://127.0.0.1:8080/v1`) and `Ollama (local)` (`http://127.0.0.1:11434/v1`) are seeded and enabled by default, and honestly report `Disconnected` (`ECONNREFUSED`) when no local server is running. |
| Confusing claims about agent execution | **VERIFIED (partially improved, residual confusion remains)** | The old false notice claiming "Agent execution is not yet implemented" was removed (`public/app.js:2260-2262`), and non-OpenCode runtimes / stored-only verification policies / descriptive permission labels are now labelled. However, Dashboard (`public/app.js:952`) still incorrectly tells users that "live OpenCode connection is shown in the Model source card", and two parallel concepts of "Agent" (OpenCode's `build`/`plan` in Coding Agent vs ZenAgentic's persistent profiles in Agents/Projects) remain confusing. |

---

## 2. Current Product Assessment & Verified Strengths to Preserve

ZenAgentic has a **remarkably disciplined engineering core** for a zero-runtime-dependency, local-first application. Its backend already enforces invariants that many commercial AI tools neglect, while its frontend currently reads as an **engineering registry workbench** rather than an approachable operator console.

### Verified strengths to preserve
1. **Truthful state separation in backend contracts (`VERIFIED`):** Providers and models distinguish `configured` (`hasApiKey`/local endpoint), `enabled`, `connected` (network reachable), `authenticated`, `modelAvailable` (listed by endpoint), and `inferenceReady` (verified by a real reply). Connection checks (`POST /api/providers/:id/test`, `POST /api/models/:id/check`, `GET /api/providers/:id/discovered-models`) never spend tokens (`src/providers.ts`, `test/providers.test.ts`, `test/model-selection.test.ts`).
2. **Honest zero-fabrication posture (`VERIFIED`):** Unknown prices, latencies, throughputs, context limits, and tool-calling capabilities stay explicitly `null` / `"unknown"`. Empty states are honest rather than populated with synthetic demo metrics.
3. **Strong safety, privacy and permission boundaries (`VERIFIED`):**
   - Loopback-only default bind, Host/Origin/Sec-Fetch-Site guards, optional bearer auth, symlink-safe workspace containment (`src/security.ts`, `test/security.test.ts`).
   - One-time-only approvals in Coding Agent (`"always"` refused), destructive-command risk flagging, and untrusted-data framing in delegated prompts and code review (`src/orchestrator.ts`, `src/review.ts`).
   - Secrets are never stored in SQLite, returned to the browser, or written to JSON exports; only environment variable names (`apiKeyEnv`, `authEnv`) are persisted.
   - Concurrent budget reservations (`src/budget.ts`), unknown-cost blocking when limits are active, and `localOnly`/`privacyRestricted` gates prevent silent cloud leakage (`test/model-management.test.ts`, `test/audit-fixes.test.ts`).
4. **Solid coding-session & deterministic task-review workflow (`VERIFIED` in code/tests):** Deterministic workspace checks (`npm run test/typecheck/lint`, `shell: false`, bounded timeout) run before any optional independent model review, with diff-snapshot staleness detection and strict evidence validation (`src/review.ts`, `test/review.test.ts`).
5. **Cross-platform, zero-dependency, tested foundation (`VERIFIED`):** 85/85 automated tests pass on Node `v22.23.5` (Ubuntu 24.04) via `scripts/run-tests.mjs`; no runtime npm dependencies; SQLite WAL backup + transactional merge restore; zero horizontal page overflow at `390×844` mobile width.

---

## 3. Prioritised Findings

Findings are separated into **Part A: Verified Defects** (concrete functional, wiring, styling, or factual bugs) and **Part B: Design & UX Opinions** (information architecture, visual hierarchy, progressive disclosure, and plain-language recommendations).

### Part A — Verified Defects (Bugs, Broken Wiring & Visual Defects)

#### A1. Settings `<details class="advanced">` collapses on every interaction, hiding results
- **Page / Journey:** Settings → Advanced registries & routing (Provider/Model/Tool/Policy/Route toggles, form submits, and **Preview route**).
- **Evidence:** `public/app.js:3141-3144` renders `<details class="advanced">` without tracking open state; `public/app.js:4210` (`routingPreviewForm`) calls `renderSettings()`, and all toggle/form handlers in `bindRegistryEvents()` call `reloadCurrentView()` → `renderSettings()`. **Verified live in desktop browser:** clicking `Preview route` immediately collapsed `<details>` (`open` changed from `""` to `null`) and jumped scroll position, hiding the rendered routing preview until manually re-opened.
- **User impact:** High friction and confusion — users click "Preview route" or toggle a setting and the entire section vanishes, making it look like the action failed.
- **Confidence:** `VERIFIED`
- **Severity:** High
- **Recommendation:** Persist the `<details>` open state in `state` (or update only the `#routingPreviewResult` / registry container DOM without collapsing `<details>`). Longer-term, remove duplicated registries from Settings entirely (see Section 7).

#### A2. Relationship Map "Open Tools" navigates to the wrong view, and drops Workers / Remote Tasks / Verification Policies
- **Page / Journey:** Dashboard / Integrations → Relationship map.
- **Evidence:**
  1. `public/app.js:5733` maps `GRAPH_CATEGORY_VIEWS.tool = "models"`. **Verified live in desktop browser:** clicking the `browser` tool node and clicking `Open Tools` navigated to **Models**, which has no Tools section (Tools live inside Settings → Advanced).
  2. `src/server.ts:2171-2219` returns `nodes.workers`, `nodes.remoteTasks`, and `verification_policy` links from `GET /api/relationships`, but `public/app.js:5706-5765` (`GRAPH_CATEGORY_ORDER`, `graphNodesFromState`) only processes 9 categories and silently drops `workers`, `remoteTasks`, and `verification_policy` nodes (contradicting `CONTINUATION.md:119`).
- **User impact:** Dead-end navigation when inspecting tools, and an incomplete system map that omits distributed workers, remote tasks, and verification links.
- **Confidence:** `VERIFIED`
- **Severity:** High
- **Recommendation:** Fix `GRAPH_CATEGORY_VIEWS.tool` to navigate to the surface that actually manages tools/plugins, and either render `workers`/`remoteTasks`/`verification_policy` nodes in the graph or keep the graph focused on user-relevant connections and update docs accordingly.

#### A3. Raw JSON objects exposed in primary Dashboard, Devices, Models, and Settings UI
- **Page / Journey:** Dashboard (first visit), Devices, Models, Settings.
- **Evidence:**
  - Dashboard `Remote workers` stat card (`public/app.js:856`): renders `Remote tasks: {"queued":0,"leased":0,"running":0,"completed":0,"failed":0,"cancelled":0,"timed_out":0,"uncertain":0} — Devices`. **Verified live on desktop & mobile:** wraps across multiple lines and stretches the entire 7-tile top stat row on desktop.
  - Devices worker table (`public/app.js:2833`): renders raw `JSON.stringify(w.resources || {})` (`{}`).
  - Models & Settings cards (`public/app.js:3392-3393, 3444, 3598, 5499-5500`): render raw `declared: {}`, `verified: {}`, `config: {}`, `requirements: {}`.
- **User impact:** Immediately signals "unfinished debug console" to nontechnical users, adds visual noise, and distorts card heights on the Dashboard.
- **Confidence:** `VERIFIED`
- **Severity:** High
- **Recommendation:** Format counts as plain summaries (e.g., `"0 active · 0 uncertain"` or `"None yet"`), and omit empty capability/config/requirement objects or render them as readable chips only when populated.

#### A4. Devices view inputs lack dark-theme CSS and status pills lack color classes
- **Page / Journey:** Devices & Remote Execution.
- **Evidence:**
  - `public/app.js:2886, 2888, 2905` render `<input id="dwName">`, `<input id="dwNetworkAddress">`, and `<input id="rtIdem">` **without `type="text"`**, so `public/styles.css:678` (`input[type="text"]`) does not match them. **Verified live in desktop and mobile browsers:** those inputs render with bright light-grey browser-default borders, and inline `<label>Name<input ...></label>` breaks label alignment compared to `.field` wrappers used on every other page.
  - `public/app.js:2804-2808, 2827-2828` apply `.pill.ok`, `.pill.bad`, and `.pill.warn`, none of which exist in `public/styles.css`.
- **User impact:** Broken visual polish in Devices; active, revoked, failed, and uncertain states lose color differentiation.
- **Confidence:** `VERIFIED`
- **Severity:** Medium
- **Recommendation:** Wrap Devices form controls in standard `.field` containers, add explicit `type="text"` attributes, and replace `.pill.ok/.bad/.warn` with existing `.chip` / `.status` classes (or define semantic `.pill` modifiers).

#### A5. Backend features implemented and tested but completely unwired in the UI
- **Page / Journey:** Chat, Projects, Task Recovery, Routing.
- **Evidence:**
  1. **Task-tree retry (`POST /api/tasks/:id/retry`, `src/server.ts:4813`):** Never called in `public/app.js`. Clicking `Retry` on a `FAILED` task in Projects (`public/app.js:57, 2127-2144`) only sends `PATCH /api/tasks/:id` `{ status: "ACTIVE" }` — flipping the DB status without resetting descendants or re-running the tree.
  2. **Routing rules in Chat (`routeTaskType` / `routeRequirements`, `src/server.ts:5668-5720`):** Chat UI (`public/app.js:1513-1521`) never sends `routeTaskType`, `localOnly`, or `privacyRestricted`. No UI surface anywhere in the app actually executes a task or chat via `routing_rules`.
  3. **Privacy / local-only task flags (`localOnly`, `privacyRestricted`, `src/server.ts:2008-2012`):** Projects `New task` and `Delegate a child task` forms have no checkboxes for `localOnly` or `privacyRestricted`, even though backend enforcement is tested and active.
- **User impact:** Users configure routing rules in Settings expecting them to govern Chat/Tasks, and click "Retry" on failed tasks expecting a real retry — neither happens. Privacy-restricted task protection cannot be enabled from the UI.
- **Confidence:** `VERIFIED`
- **Severity:** High
- **Recommendation:** Wire `Retry` on failed tasks to `POST /api/tasks/:id/retry` (clearly separated from manual status overrides); add an optional privacy/local-only toggle in Chat and Projects; either wire routing rules into Chat/Task creation or clearly mark routing rules as "Preview / API-only" until wired.

#### A6. Factual copy defects & console 404
- **Page / Journey:** Dashboard, Coding Agent, global shell.
- **Evidence:**
  1. **Misleading Dashboard hint (`public/app.js:952`):** Under `Agents & execution status`, reads `"Available" means configured; live OpenCode connection is shown in the Model source card.` — **False.** The Model source card only shows ZenAgentic's Chat providers (`Local Qwen`, `Ollama`, `Claude`, `DeepSeek`, `OpenAI`), not OpenCode.
  2. **Duplicated Coding Agent error sentence (`public/app.js:4391` + `src/server.ts:5930`):** Renders `"OpenCode service not found. OpenCode service not found. Start OpenCode..."` (verified live in browser).
  3. **Missing favicon (`VERIFIED` live in browser):** Every page load logs `404 (Not Found)` for `/favicon.ico`.
- **User impact:** Erodes trust in status explanations; minor polish/noise in browser console.
- **Confidence:** `VERIFIED`
- **Severity:** Low–Medium
- **Recommendation:** Point the Dashboard Agents hint to `Integrations` / `Coding Agent` (or show an explicit OpenCode status pill on Dashboard); deduplicate the OpenCode banner prefix; add an inline SVG `<link rel="icon">` in `public/index.html`.

#### A7. Desktop form grid alignment & text clipping defects
- **Page / Journey:** Agents, Projects, Coding Agent, Integrations, Devices, Chat (mobile).
- **Evidence (verified live in browser):**
  - **Agents (`1440×900`):** The 5-column `.form-grid` mixes 1-line labels, 2-line labels, and 3–5-line helper texts with `align-items: end` (`public/styles.css:722`), causing ragged vertical alignment and clipping select values (`Default (runtime-openco`, `Local Qwen (qwen2.5-7b`, `None (use provider + ov`).
  - **Coding Agent (`1440×900`):** `WORKSPACE PATH` wraps its `Load` button onto a second line, pushing adjacent selects down and clipping the path input.
  - **Projects & Integrations (`1440×900`):** Multi-line labels (`DEPENDS ON TASK IDS (COMMA SEPARATED, OPTIONAL)`, `LINKED PROVIDERID (OPTIONAL)`) misalign form rows and clip placeholders.
  - **Dashboard (`1440×900`):** `Cost (reported / estimated)` renders `"No usage yet"` in `1.5rem` `.stat-value` font, wrapping across 3 lines (`No` / `usage` / `yet`); `Integration health` and `Verification outcomes` cards stretch vertically with large empty voids to match `Model readiness`.
  - **Chat (`390×844`):** `Registry model` (`196px`) and `Conversation` (`234px`) selects clip their option text.
- **User impact:** Makes forms harder to scan and hides what model or workspace is actually selected.
- **Confidence:** `VERIFIED`
- **Severity:** Medium
- **Recommendation:** Use `align-items: start` on `.form-grid`, cap form grids to 2–3 columns max (`minmax(240px, 1fr)`), move long helper text into concise tooltips/sub-panels or collapsed advanced sections, use `align-items: start` on `.two-col` card grids where card heights vary greatly, and use compact `"—"` or `"$0.00"` with muted subtext instead of wrapping 3-word phrases in `.stat-value`.

---

### Part B — Design & UX Opinions (Architecture, Clarity, Progressive Disclosure, Accessibility)

#### B1. Information Architecture sprawl: 12 top-level views with heavy duplication
- **Page / Journey:** Global navigation (`public/index.html:20-70`), Models, Integrations, Settings, Dashboard.
- **Evidence (`VERIFIED`):** 12 flat sidebar items (`Dashboard`, `Chat`, `Coding Agent`, `Projects`, `Agents`, `Models`, `Memory`, `Devices`, `Integrations`, `Inbox`, `Calendar`, `Settings`) with no grouping. Providers appear in **4 places** (Dashboard Model source, Models, Settings read-only summary, Settings Advanced). Models, Runtimes, and Integrations each appear in **2 full CRUD forms** (dedicated views AND Settings → Advanced). The Relationship Map appears in **3 places** (Dashboard SVG, Integrations SVG, Settings Advanced raw link list).
- **User impact:** High cognitive load; users do not know the "single source of truth" for configuring a provider, model, or integration.
- **Confidence:** `VERIFIED` (duplication) / Design opinion (reorganization)
- **Severity:** High
- **Recommendation:** Consolidate to **6–7 primary navigation items** grouped into Everyday Work vs System & Configuration, with one authoritative home per entity (detailed in Section 7).

#### B2. Severe vertical sprawl and missing progressive disclosure on forms
- **Page / Journey:** Agents (17 fields), Projects (19 fields across 3 forms), Models (26 fields), Devices (17 fields), Settings Advanced (65 fields).
- **Evidence (`VERIFIED` live at `390×844`):** Settings = `19,470px`, Models = `7,431px`, Dashboard = `6,112px`, Agents = `4,887px`. Every "Add / Create" form is permanently expanded inline above or below lists, exposing rare technical fields (`contextBudget`, `maxDelegationDepth`, `idempotencyKey`, `authEnv`, `supportsStructuredOutput`, raw `projectIds` UUIDs, raw `dependsOn` UUIDs) alongside basic fields.
- **User impact:** Overwhelms nontechnical users on first visit and forces excessive scrolling on phones.
- **Confidence:** `VERIFIED` (measurements) / Design opinion (redesign pattern)
- **Severity:** High
- **Recommendation:** Move creation/editing forms into slide-over drawers or collapsible cards triggered by a primary `+ New ...` button; split every form into **Basics (3–5 fields)** + collapsed **Advanced options**; replace raw UUID text inputs (`Allowed project ids`, `Depends on task ids`, `Workspace directory` in Projects) with real dropdowns/multi-select checkboxes populated from existing projects, tasks, and workspaces.

#### B3. Chat UI buries the conversation beneath ~440px of diagnostics
- **Page / Journey:** Chat (`public/app.js:1295-1349`).
- **Evidence (`VERIFIED` live at `1440×900` & `390×844`):** The Connection card (metadata grid, 4-line checklist, status banner, and 3-line `.env` hint) + Model/Registry bar + Conversation bar consume ~`440px` vertically before the message list, leaving only ~`260px` for messages on desktop and pushing the composer to `y: 744px` on mobile. `Disconnected` is displayed 3 times simultaneously (topbar, sidebar footer, Chat toolbar).
- **User impact:** Chat feels like a diagnostic form rather than a place to talk to an AI.
- **Confidence:** `VERIFIED` (measurements) / Design opinion
- **Severity:** High
- **Recommendation:** Collapse the Connection diagnostics into a compact 1-line status bar (`Local Qwen · qwen2.5-7b-instruct · Disconnected [Test] [Details ▾]`), expanding the full 4-point checklist only when clicked or when a connection fails; move `.env` setup instructions into a contextual help popover/link to Models.

#### B4. Technical jargon & internal IDs leak into everyday labels
- **Page / Journey:** All views.
- **Evidence (`VERIFIED`):** Users see `runtime-opencode (default)`, `providerId`, `opencode-http`, `cloud-api`, `ECONNREFUSED`, `idempotencyKey`, `on_code_change`, `edit=ask, shell=ask`, `maxParallelSessions`, and `MODEL_PRICING` JSON snippets.
- **User impact:** Violates the product goal of plain labels and clear next steps for nontechnical users.
- **Confidence:** `VERIFIED`
- **Severity:** Medium
- **Recommendation:** Translate system concepts into plain operator language (e.g., `"Connection refused — start your local model server or switch to a connected provider"`, `"File edits: Ask before applying"`, `"Provider"` instead of `Linked providerId`), while keeping exact technical IDs available in expandable details.

#### B5. Mobile status visibility & accessibility gaps
- **Page / Journey:** Global shell (`390×844`), keyboard/screen-reader navigation.
- **Evidence (`VERIFIED`):**
  - At `≤480px`, `public/styles.css:1764-1766` sets `.topbar-actions { display: none; }`, hiding the provider status pill completely on phones unless the user opens the sidebar drawer.
  - Several views use `window.confirm()` / `window.prompt()` (`public/app.js:210, 1623, 1998, 2103, 2935`), which are jarring on mobile webviews and cannot be styled or focused predictably.
  - Status badges and icons rely heavily on color/small dots (`8px`), and the mobile drawer does not trap keyboard focus or move focus into the sidebar when opened.
- **User impact:** Phone users lose at-a-glance system status; keyboard and mobile-webview ergonomics are uneven.
- **Confidence:** `VERIFIED`
- **Severity:** Medium
- **Recommendation:** Keep a compact status dot + short label (or tappable status pill) visible in the mobile topbar; add focus management when opening/closing the mobile drawer; eventually replace `window.confirm`/`prompt` with lightweight accessible modals using `#modalRoot` (which already exists in `public/index.html:98` but is currently unused!).

---

## 4. Main Journey Walkthroughs & Friction

### Journey 1: First visit — understand the product and what is ready
- **What happens (`VERIFIED` live):** User lands on **Dashboard**. Hero shows `Mission Control` + 3 buttons (`New task`, `Configure agent`, `Manage models`). Below it: `Model source` (`Local Qwen` disconnected, `Ollama` disconnected), **11 stat tiles** (nearly all `0`, with raw JSON in `Remote workers` and 3-line wrapped `"No usage yet"` in `Cost`), followed by **11 more cards** including a 24-node SVG relationship map.
- **Where it succeeds:** Honestly reports disconnected local models and missing cloud keys rather than faking readiness.
- **Friction:**
  1. No plain-language "Getting started / What's ready" summary at the top answering: *Can I chat right now? Can I run a coding task right now? What is my fastest next step?*
  2. OpenCode readiness (the primary working coding engine) is **not** surfaced prominently at the top of Dashboard — it is buried halfway down in `Integration health` as `"unchecked"` until manually tested in Integrations or opened in Coding Agent.
  3. 11 stat tiles + 11 cards = `6,112px` on mobile, overwhelming a first-time user with empty counters.

### Journey 2: Find / configure a model and use it in Chat
- **What happens (`VERIFIED` in code & live UI):**
  1. User goes to **Models** (or Settings → Advanced) to see providers, click `Check connection` or `Discover models`, and `Add to registry` (or add a custom provider/model manually).
  2. Built-in providers (`Local Qwen`, `Ollama`, `Claude`, `DeepSeek`, `OpenAI`) cannot be edited in the UI (`.env` only + server restart).
  3. User navigates to **Chat**, selects `Model provider` and optionally `Registry model`.
  4. Backend (`src/server.ts:5746-5780`) truthfully validates that the provider and model are enabled, runs a free preflight check for registry models, and sends the exact selected model (verified by `test/model-selection.test.ts`).
- **Friction:**
  1. **Confusing two-dropdown model selection in Chat:** `Model provider` and `Registry model` sit side by side; `Registry model` lists *all* enabled models across *all* providers, and picking one silently switches `Model provider` (`public/app.js:1588-1595`), whereas changing `Model provider` resets `Registry model` to `"Provider default model"`. Users would expect a single unified model picker grouped by provider with live readiness badges.
  2. **No path from Models → "Use in Chat":** Discovering or adding a model in Models offers no one-click `"Open in Chat"` action.
  3. **No in-app guidance for cloud API keys:** Users are told to edit `.env` and restart `npm start` without a clear status checklist showing which step is done.
  4. **Chat cannot use routing rules or local-only/privacy toggles from the UI** despite backend support.

### Journey 3: Select an agent and run a coding task through OpenCode
- **What happens (`VERIFIED` in code/tests; live OpenCode `UNTESTED` in this VM):**
  - There are **two completely separate paths** to run coding tasks, which creates major mental-model friction:
    1. **Direct path (`Coding Agent` view):** Uses OpenCode's own live models (`/api/coding/options`) and OpenCode's own agents (`build` / `plan`). **Does NOT use ZenAgentic's `Agents` profiles or `Models` registry.** Disabling a model in ZenAgentic's `Models` view does not disable it here.
    2. **Managed path (`Projects` → create task → assign ZenAgentic Agent Profile → `Run tree`):** Uses ZenAgentic's `Agents` profile (purpose, instructions, model override/registry pin, tool permission intersection, memory scope, budgets, per-agent `maxConcurrency`), creates an OpenCode session using OpenCode's `build` agent, and links to Coding Agent via `Open session`.
- **Friction:**
  1. A user who configures a custom agent in **Agents** and then clicks **Coding Agent** will **not** see their agent in the `Agent` dropdown — they will only see OpenCode's `build` and `plan`.
  2. In **Projects**, creating a runnable task requires manually typing a filesystem path in `Workspace directory` (instead of picking from detected workspaces) and understanding the difference between `Start` (manual status flip to `ACTIVE`) and `Run tree` (actual OpenCode execution!).
  3. When OpenCode is unavailable (`VERIFIED` live), Coding Agent disables all controls cleanly, but shows the duplicated `"OpenCode service not found. OpenCode service not found."` notice.

### Journey 4: Follow progress, approvals, file changes, tests, cancellation & session recovery
- **What happens (`VERIFIED` in code/tests; live session UI `UNTESTED` in this VM):**
  - **Progress & approvals:** Coding Agent polls every 1.5s while active (`public/app.js:5258-5288`), renders tool cards, transcript messages, and high-risk/normal approval cards with `Approve once` / `Reject` (never `"Allow always"`).
  - **File changes & tests:** `Task review` card combines changed-files diff, `Run deterministic checks` (`npm run test/typecheck/lint`), stale-snapshot detection, and explicit `Request independent model review` with a free `Check reviewer connection` preflight.
  - **Cancellation:** `Cancel run` interrupts the OpenCode session and rejects pending approvals. In Projects, `Cancel` cancels a task and propagates cancellation to descendants.
  - **Session recovery:** Coding sessions survive ZenAgentic restart and can be resumed via follow-up prompt (`test/coding.test.ts`, `test/security.test.ts`). However, for **interrupted Project tasks**, backend reconciliation marks stale `ACTIVE` tasks as `FAILED`, and **there is no dedicated recovery UI** (and `POST /api/tasks/:id/retry` is not wired to any button).
- **Friction:**
  1. **Cross-view context switching for approvals:** Running a task tree from **Projects** requires switching to **Coding Agent** (`Open session`) to approve file edits or shell commands, then switching back to Projects to inspect the tree.
  2. **Broken "Retry" expectation in Projects:** Clicking `Retry` on a failed task only flips status to `ACTIVE` (`PATCH /api/tasks/:id`) instead of calling `POST /api/tasks/:id/retry`.
  3. **Reviewer setup disconnect:** When no reviewer is configured, Coding Agent says `"enable a verification policy with a reviewer model in Settings"` — which is actually buried inside `Settings → Advanced registries & routing` (collapsed by default), with no deep-link button.

### Journey 5: Enable / disable an existing plugin or integration and see the real effect
- **What happens (`VERIFIED` in code & live UI):**
  - **Two separate registries exist** for overlapping concepts: `Tools, plugins & MCP registry` (`/api/registry/tools`, only in Settings → Advanced) and `Unified integration registry` (`/api/integrations`, in Integrations AND duplicated in Settings → Advanced).
  - **What actually has a real effect when toggled:**
    1. **OpenCode (`integrations` id `opencode`):** Disabling it genuinely blocks Coding Agent and task-tree execution (`400 OpenCode integration is disabled`, verified in `test/multi-agent.test.ts`).
    2. **Built-in tools (`tools` kind `builtin`: `read`, `glob`, `grep`, `edit`, `shell`, `webfetch`, `websearch`, etc.):** Disabling a built-in tool genuinely appends a `deny` rule to new OpenCode coding sessions (`buildEffectiveCodingPermissions()`, `computeEffectiveToolPolicy()`).
  - **What has ZERO execution effect when toggled:**
    1. Any `plugin` or `mcp` entry in `tools` (`/api/registry/tools`).
    2. Any non-OpenCode entry (`mcp`, `plugin`, `local-executable`, `service`, `remote-api`, `custom`) in `integrations` (`/api/integrations`) — toggling only changes whether the passive `Test` button runs an HTTP/PATH probe.
- **Friction:**
  1. Users cannot tell at a glance why there is both a **Tools, plugins & MCP** list (buried in Settings) and an **Integrations** page, nor which toggles actually affect running agents vs which are stored-only metadata.
  2. No visual indicator separates "Active runtime control (enforced)" from "Registry & health check only (execution planned)".

### Journey 6: Use project memory or knowledge in a task
- **What happens (`VERIFIED` in code):**
  - Users create notes in **Memory** with `title`, `content`, `tags`, `source`, `project`, and `visibility` (`private` / `project` / `global`).
  - **Where memory flows:** ONLY into **Projects → Run tree** (`executeTaskNode` → `selectMemoriesForAgent()` in `src/orchestrator.ts:70-122`), which filters by agent `memoryAccess`, `projectIds`, and approximate char budget (`contextBudget * 4`), and injects selected notes as untrusted data into the delegated prompt.
  - **Where memory does NOT flow:** **Chat** ignores Memory completely. **Coding Agent** ignores Memory completely.
- **Friction:**
  1. A user who saves project notes in **Memory** and opens **Chat** or **Coding Agent** gets **zero** effect — and the UI never tells them that Memory only applies to Projects task-tree execution.
  2. Even in Projects, there is **no relevance ranking** (notes are taken in DB order until the char budget fills) and **no pre-run preview or post-run audit UI** showing which notes were included vs skipped for budget/privacy (only a terse `context_selected` string inside the collapsed `History` list).

### Journey 7: Understand provider status, data destination and costs
- **What happens (`VERIFIED` in code & live UI):**
  - **Provider status:** Clearly distinguishes `Not configured`, `Disconnected`, `Connected`, `Authenticated`, `Inference ready`, and `Error`. However, status is scattered across topbar pill, sidebar footer, Dashboard `Model source`, Dashboard `Model readiness`, Chat Connection card, Models view, and Settings.
  - **Data destination:** Backend tracks `locationClass` (`local` / `private-remote` / `public-cloud`) and `visibility` (`private` / `project` / `global`), and enforces `localOnly` / `privacyRestricted` / `allowRemoteReview` / `allowRemoteData`. However, **Chat** and **Coding Agent** do not prominently show a plain-language data destination indicator (e.g., `"Stays on this device"` vs `"Sent to cloud API: api.anthropic.com"`) next to the send/start button!
  - **Costs:** Honest recorded usage (tokens, reported vs estimated USD, unknown-cost request count) appears in Dashboard, Models, Coding Agent session header, and Settings. Budget limits (`spendingLimitUsd`, `perTaskSpendingLimitUsd`) are enforced server-side (`402`), but live only inside `Settings → Advanced registries & routing` (collapsed), not on the Usage & Cost card.
- **Friction:**
  1. Users configuring a spending limit have to know to expand `Settings → Advanced registries & routing → Execution and budget limits`, even though `Usage & estimated cost` is already top-level in Settings.
  2. Pricing configuration still requires editing `MODEL_PRICING` JSON in `.env` (or entering $/1M per model in the 11-field Add Model form, with no UI edit button for existing models!).

---

## 5. System Connection Map (What Actually Flows vs Broken / Missing Links)

| Source / Setting | Target Operation | Actually flows? | Evidence & Gap |
| --- | --- | --- | --- |
| **Provider `enabled` & credentials** (`provider_configs`) | Chat (`/api/chat`) | **YES (`VERIFIED`)** | Blocked with 400 if disabled/unconfigured (`src/server.ts:5746`). |
| **Model `enabled` & selection** (`models`) | Chat (`/api/chat`, `Test`, `Test Prompt`) | **YES (`VERIFIED`)** | Exact `modelRegistryId` preflighted and sent; disabled/unlisted rejected (`test/model-selection.test.ts`). |
| **Model `enabled`** (`models`) | Coding Agent (`/api/coding/sessions`) | **NO — BROKEN LINK (`VERIFIED`)** | Coding Agent reads OpenCode's live list only (`src/server.ts:6012-6024`), ignoring ZenAgentic's `models.enabled` flag. |
| **Agent Profile** (`agents`: purpose, instructions, model override/registry, toolPermissions, memoryAccess, budgets, `maxConcurrency`) | Projects Task Tree (`/api/tasks/:id/execute`) | **YES (`VERIFIED`)** | All verified in `test/agent-profile-execution.test.ts` (for OpenCode runtime only; non-OpenCode runtimes rejected cleanly). |
| **Agent Profile** (`agents`) | Coding Agent (`/api/coding/sessions`) | **NO — MISSING LINK (`VERIFIED`)** | Coding Agent only accepts OpenCode's `build`/`plan` agents (`src/server.ts:6022`), not ZenAgentic agent profiles. |
| **Agent Profile** (`agents`) | Chat (`/api/chat`) | **NO — MISSING LINK (`VERIFIED`)** | Chat has no agent selector and never applies agent instructions/model/memory. |
| **Agent `verificationPolicyId`** | Manual Coding Review / Auto Verification | **NO — STORED ONLY (`VERIFIED`)** | Manual review picks the *first enabled* verification policy globally, ignoring `agent.verificationPolicyId`; auto verification is planned (`ARCHITECTURE.md` §1b). |
| **Agent `permissions` labels** | Execution | **NO — DESCRIPTIVE ONLY (`VERIFIED`)** | Labelled descriptive-only in UI; real enforcement is `toolPermissions` (`public/app.js:2342`). |
| **Built-in Tools `enabled` / `effect`** (`tools` kind `builtin`) | Coding Agent & Projects Execution | **YES (`VERIFIED`)** | Appended to OpenCode session ruleset via `buildEffectiveCodingPermissions()` and `computeEffectiveToolPolicy()`. |
| **Plugins & MCP** (`tools` kind `plugin`/`mcp`, non-OpenCode `integrations`) | Chat / Coding Agent / Projects | **NO — PLANNED (`VERIFIED`)** | Config + passive health-check only; no runtime execution loop yet. |
| **OpenCode Integration `enabled`** (`integrations` id `opencode`) | Coding Agent & Projects Execution | **YES (`VERIFIED`)** | Disabling blocks new coding sessions and task runs (`400`, `test/multi-agent.test.ts`). |
| **Memory** (`memories`) | Projects Task Tree (`/api/tasks/:id/execute`) | **PARTIAL (`VERIFIED`)** | Filtered by project/visibility/char-budget via `selectMemoriesForAgent()` (`src/orchestrator.ts:70`), but **no relevance ranking** and **no audit UI**. |
| **Memory** (`memories`) | Chat & Coding Agent | **NO — MISSING LINK (`VERIFIED`)** | Neither `/api/chat` nor `/api/coding/sessions` reads or injects memories. |
| **Routing Rules** (`routing_rules`) | Chat UI / Coding Agent / Projects | **NO — UNWIRED IN UI (`VERIFIED`)** | Backend supports `/api/routing/select` and `/api/chat` `routeTaskType`, but **zero UI workflows** invoke routing for real execution (preview only). |
| **Verification Policies** (`verification_policies`) | Coding Agent Manual Review | **PARTIAL (`VERIFIED`)** | First enabled policy with a reviewer model/agent is used on explicit click (`POST /api/coding/sessions/:id/model-review`). `trigger` (`on_code_change`/`always`) is unused. |
| **Orchestration Limits** (`maxParallelSessions`, `defaultTimeoutMs`, `spendingLimitUsd`, `perTaskSpendingLimitUsd`, `maxDelegationDepth`) | Chat, Coding Agent, Projects, Remote Tasks | **YES (`VERIFIED`)** | Enforced server-side with 429 / 402 / interrupt (`src/budget.ts`, `src/server.ts`). |
| **Task Privacy Flags** (`localOnly`, `privacyRestricted`) | Chat & Projects Task Execution | **PARTIAL (`VERIFIED`)** | Enforced on backend (`src/server.ts:2405, 5740`), but **not exposed in Chat or Projects UI forms**. |
| **Task Retry** (`POST /api/tasks/:id/retry`) | Projects UI | **NO — BROKEN LINK (`VERIFIED`)** | Backend exists & tested, but Projects UI `Retry` button only sends `PATCH` `{ status: "ACTIVE" }`. |
| **Workers & Remote Tasks** (`workers`, `remote_tasks`) | Relationship Map SVG | **NO — BROKEN LINK (`VERIFIED`)** | Returned by `GET /api/relationships`, silently dropped by `graphNodesFromState()` in `public/app.js:5740`. |

### Truthful State Vocabulary Check
ZenAgentic's backend already distinguishes the 8 required states, but the UI mixes them inconsistently:
- **Configured:** Credentials present or local endpoint set (`hasApiKey` / `available`).
- **Enabled:** Registry toggle on (`enabled: true`).
- **Connected:** Network reachable (`connected: true`).
- **Authenticated:** Credentials accepted by endpoint (`authenticated: true`).
- **Available:** Model listed by endpoint (`modelAvailable: true`) or OpenCode service reachable.
- **Inference-ready:** Confirmed by a real reply (`inferenceReady: true` / `verifiedCapabilities.chat`).
- **Running:** Active OpenCode session or leased/running remote task (distinct from stored `ACTIVE` task status).
- **Verified:** Deterministic checks passed and/or evidence-backed independent model review completed.

**Key UI gap:** Dashboard `Model readiness` (`public/app.js:1005-1010`) collapses provider connection status into the model's primary chip while burying `verified chat: yes/no` in small text; and Dashboard `Agents` labels configured agents `"available (idle)"` even when OpenCode is disconnected.

---

## 6. Recommended Information Architecture & Visual Principles

To move ZenAgentic from an engineering registry workbench to an **approachable dark AI operator console** without sacrificing its truthfulness or zero-dependency lightness:

### Recommended Information Architecture (6–7 Top-Level Surfaces)
Group the sidebar into **Workspace** (everyday actions) and **System** (configuration & health), eliminating duplicated CRUD across views:

| Section | Surface | Purpose (Single Source of Truth) | Absorbs / Replaces |
| --- | --- | --- | --- |
| **Workspace** | **Overview** (Home) | "What is ready right now" status strip (Chat model, OpenCode coding engine, Active runs/approvals, Spend/Budget), 3 everyday quick actions (`Start Chat`, `Run Coding Task`, `New Project Task`), active work & pending approvals, recent activity. | Replaces sprawling 11-stat / 11-card Dashboard; moves Relationship Map to a dedicated tab or expandable "System map" drawer. |
| **Workspace** | **Chat** | Clean conversation-first workspace: compact 1-line model & data-destination bar (`Local` / `Cloud`), optional `Project memory` & `Local-only` toggle, collapsible diagnostics drawer, full-height message stream + composer. | Streamlines current Chat; exposes existing backend privacy/routing controls cleanly. |
| **Workspace** | **Coding** | Unified workspace for OpenCode sessions, live progress, one-time approvals, diffs, deterministic checks, and explicit model review — with optional selection of a ZenAgentic Agent Profile (once wired) or OpenCode agent. | Keeps strong Coding Agent foundation; fixes banner duplication and form alignment. |
| **Workspace** | **Projects & Tasks** | Projects, task trees, delegation, execution, recovery (`Retry tree`), and a **Timeline** tab (instead of a separate near-empty Calendar nav item). | Absorbs **Calendar** as a Projects Timeline tab; adds workspace picker & task dependency selector. |
| **Workspace** | **Memory** | Searchable knowledge base with plain visibility badges (`This device only`, `Project`, `Shared`), clear indicator of where memory is used, and context-selection preview. | Keeps Memory clean; prepares for ranked retrieval & audit. |
| **System** | **Models & Agents** (or **Models** + **Agents**) | **Models tab:** Single home for Providers, Discovery, Model Profiles, and Runtimes (removed from Settings). **Agents tab:** Simplified agent cards + drawer editor (Basics vs Advanced). | Eliminates 100% of Provider/Model/Runtime duplication in Settings. |
| **System** | **Connections & Settings** (or **Integrations** + **Settings**) | **Integrations & Tools tab:** Unified home for OpenCode, Built-in Tool Permissions, and Plugins/MCP (clearly labelling *Enforced today* vs *Config & health check only*). **Devices tab** (optional/advanced): Remote workers & tasks. **Limits, Review & Backup tab:** Spending limits, Usage/Cost, Verification policies, Routing rules, Export/Backup/Restore. **Inbox** stays a topbar/sidebar notification drawer or dedicated Alerts view. | Removes the 65-field Settings Advanced monolith; puts Budgets right next to Usage & Cost. |

### Visual & Interaction Principles
1. **Everyday actions first, diagnostics on demand:** Keep Chat, Coding, and Projects focused on the user's task. Put connection checklists, raw endpoints, and advanced budgets behind clean 1-click drawers/popovers that open automatically only when something fails.
2. **One authoritative home per setting:** Never render the same CRUD form in two different views. Use cross-links (`"Configure reviewer in Settings → Review"`) instead of duplicating forms.
3. **Calm, scannable dark operator cards:**
   - Replace dense inline metadata dumps (`enabled: yes configured: no connected: no...`) with **at most 2–3 clear status chips** per card (e.g., `Disconnected` + `Local · Free`) and an expandable `Details` toggle for technical fields.
   - Never render `JSON.stringify(...)` in user-facing UI.
   - Align card grids with `align-items: start` so short cards do not stretch into empty voids.
   - Cap form grids to 2–3 columns (`align-items: start`) and move multi-field Create/Edit forms into drawers or modals (`#modalRoot`) so lists stay immediately visible on mobile and desktop.
4. **Plain language with truthful state badges:** Keep ZenAgentic's strict distinction between *configured*, *connected*, *inference-ready*, and *running*, using plain labels + clear next steps (e.g., `"Local server offline — start Ollama or switch to another model"`).
5. **Visualisations with purpose:** Keep the dependency-free SVG Relationship Map, fix its node coverage and navigation targets, and place it behind a focused **"System map"** view/tab where users intentionally inspect how Agents, Models, Projects, Memory, Tools, and Workers connect — rather than forcing every first-time user to scroll past a truncated 24-node graph on Dashboard.

---

## 7. Scope Classification: Default vs Optional vs Future

| Tier | Capabilities | Rationale |
| --- | --- | --- |
| **Default (Core everyday experience)** | Overview ("What's ready" + active work/approvals), Chat (with unified model picker, data-destination badge, collapsible diagnostics), Coding Agent (OpenCode sessions, approvals, diffs, deterministic checks, manual model review), Projects & Tasks (with real Retry & workspace picker), Memory (notes + project scoping), Models (Providers, Discovery, Model toggle/check), Agents (simplified profile editor), Usage & Spending Limits, Backup/Export/Restore, Inbox alerts. | Covers 100% of verified, working daily workflows without overwhelming new users. |
| **Optional (Progressive disclosure / Advanced toggle)** | Custom providers & self-hosted GPU runtimes, Manual model pricing/capability overrides, Agent advanced controls (tool permission matrix, context/spend budgets, concurrency, delegation trees), Verification policy configuration, Routing rules & route preview, Devices & Remote Workers (`npm run worker`), System Relationship Map, Task Timeline (Calendar). | Real, tested capabilities that power users need occasionally — should be 1 click away, never cluttering first-visit or mobile forms. |
| **Future (Honest "Planned" — do not present as operational)** | MCP / Plugin / local-executable runtime tool execution loop, Automatic verification triggers (`on_code_change` / `always`) and `POST /api/verify`, External calendar integrations, Ranked/semantic memory retrieval + context selection audit UI, Automatic routing-rule dispatch for project tasks, Interrupted-task recovery workflow UI, Real Tailscale/VPS/GPU remote deployment & Windows 11 live verification. | Explicitly tracked in `ARCHITECTURE.md` §1b and `ROADMAP.md`; keep clearly marked as planned until built and tested. |

---

## 8. Phased Improvement Plan (Ordered by User Value & Dependency)

### Phase 1 — Quick Wins: Fix Verified Defects & Trust Bugs (Low risk, immediate value)
1. **Fix Settings `<details class="advanced">` state loss** on re-render/Preview route (`public/app.js`).
2. **Fix Relationship Map navigation & missing nodes:** point `tool` to the real Tools view; include `workers` and `remoteTasks` (or align API/UI cleanly).
3. **Eliminate all raw JSON in UI:** format Dashboard `Remote workers` counts, Devices `resources`, and Models/Settings empty objects (`{}`) into human-readable text.
4. **Fix Devices styling & status pills:** add `type="text"`, `.field` wrappers, and semantic status colors.
5. **Fix copy & shell polish:** deduplicate `"OpenCode service not found."`, fix Dashboard's misleading Agents/Model-source hint, add an inline SVG favicon (eliminating the 404), keep a compact provider/status indicator visible on phones (`≤480px`), and fix `"No usage yet"` wrapping in `.stat-value`.

### Phase 2 — Wire Missing End-to-End Links (High user value, leverages existing tested backend)
1. **Wire Projects `Retry` button to `POST /api/tasks/:id/retry`** and separate manual status overrides from actual execution actions (`Run tree`, `Retry tree`, `Cancel`).
2. **Unify Projects task creation ergonomics:** replace free-text `Workspace directory` with `/api/coding/workspaces` dropdown, replace raw `Allowed project ids` / `Depends on task ids` UUID textboxes with multi-select lists, and expose `localOnly` / `privacyRestricted` checkboxes.
3. **Upgrade Chat into a real operator surface:** collapse the Connection diagnostics into a 1-line bar (auto-expand on error), unify Provider + Registry Model into one grouped picker with live status + data-destination indicator (`Local` vs `Cloud`), and expose optional `Local-only` / `Route by task type` controls already supported by `/api/chat`.
4. **Bridge Memory & Agents clarity:** explicitly show in Memory and Chat where memory is applied today; add optional scoped-memory attachment to Chat (backend + UI) and allow Coding Agent to honour ZenAgentic model enable/disable or clearly separate "OpenCode live models" from "Chat/Review registry models".

### Phase 3 — Information Architecture Consolidation & Mobile Ergonomics
1. **Remove duplicated registries from Settings:** keep Providers/Models/Runtimes solely in **Models**, Integrations/Tools solely in **Integrations & Tools**, and move **Execution & budget limits** right beside **Usage & estimated cost** in Settings.
2. **Progressive disclosure on forms:** convert permanently expanded creation forms (Agents 17 fields, Models 26 fields, Projects 19 fields, Devices 17 fields) into `+ New` drawers/modals using `#modalRoot`, splitting **Basics** from **Advanced**.
3. **Redesign Overview (Dashboard):** lead with a compact **"System Readiness"** bar (Chat provider, OpenCode coding engine, Active runs / Pending approvals, Budget status) + primary everyday actions, trim redundant empty cards, and move the SVG Relationship Map to a dedicated tab/drawer.
4. **Fold Calendar into Projects** as a `Timeline` tab (until real external calendar integrations exist).

### Phase 4 — Roadmap Feature Delivery (Matches `ROADMAP.md` dependencies)
1. **Memory & Context Engineering (Milestone 5):** relevance ranking, per-request context budgets, and a visible "Context selected" audit panel on tasks and chats.
2. **Interrupted-Task Recovery UI (Milestone 6):** explicit recovery actions (`Resume`, `Retry tree`, `Mark failed`, `Return to pending`) with linked Coding Session status.
3. **Verification Execution & Plugin/MCP Runtime (Milestones 4–5):** wire `agent.verificationPolicyId` and `POST /api/verify` (with untrusted-evidence boundaries), then add MCP/plugin execution loops and clearly upgrade their UI badges from *Config only* to *Active*.
4. **Windows 11 & Distributed Validation (Milestones 7–8):** run CI after approved push, verify Windows 11 locally, and validate a real private-network worker deployment.

---

## 9. What Could Not Be Inspected or Verified

1. **Live OpenCode Coding Agent UI states (`UNTESTED`):** No OpenCode service is installed or running in this audit VM. Live session transcripts, tool-execution cards, high-risk approval modals, file diffs, deterministic check output cards, and model-review result cards were inspected in `public/app.js`, `public/styles.css`, and automated tests (`test/coding.test.ts`, `test/review.test.ts`), not rendered live in a browser.
2. **Live Chat & Model Review inference (`UNTESTED`):** No local inference server (`127.0.0.1:8080` or `11434`) and no cloud API keys were present (and paid calls were intentionally avoided). Live assistant replies, token/latency updates, and `inference-ready` transitions were verified via automated fixture tests (`test/server.test.ts`, `test/model-selection.test.ts`), not live upstreams.
3. **Populated multi-agent task trees, active remote workers, and non-empty Inbox/Calendar/Devices tables (`UNTESTED` visually):** The disposable audit DB was intentionally clean/empty; populated row layouts for remote workers, remote task event expansions, and multi-day calendar timelines were verified from template code and backend tests (`test/distributed.test.ts`, `test/multi-agent.test.ts`), not visually rendered with populated rows.
4. **Windows 11 runtime, Android/Termux touch ergonomics, and real screen-reader traversal (`UNTESTED`):** All checks ran on Linux Ubuntu 24.04 (`Node v22.23.5`) with headless Chromium at `1440×900` and `390×844`. Physical Windows 11 execution, real touch targets on Android, and assistive-technology screen-reader announcements remain unverified.
5. **Earlier chat screenshots (`UNAVAILABLE`):** Per audit instructions, screenshots from earlier chats were not accessible; all visual claims in this report come exclusively from current repository files and live browser inspection of commit `48d126a`.

---

## 10. Reconciliation Against Current Master (added 2026-12-29)

Reconciliation base: local `master` fast-forwarded to `origin/master` `4e07d8c` (this audit), on top of `7231aeb`, `22b7296` (explicit scoped memory), `331f784` (session recovery), `f15ae2d` (workspace permissions), `847d46a` (truthful integration switches) — all **after** the audited `48d126a`. Each finding below was rechecked against current source/tests; the audit above is otherwise unedited historical evidence.

| Finding | Status | Current evidence | User impact |
| --- | --- | --- | --- |
| Memory wiring (Journey 6 / §5) | **Partly fixed** | Chat now has an explicit, opt-in Memory context panel; `POST /api/chat` validates `memoryIds`/`memoryProjectId` scoping server-side and returns `memoryUsed` (`22b7296`, `test/memory-workflow.test.ts`). Task-tree selection now lists note titles. Direct Coding Agent sessions still inject no memory; no relevance ranking or pre-run preview. | Chat users can now deliberately attach notes; Coding Agent users still get no effect and Memory page/task history only partly explains where notes apply. |
| Session recovery (Journey 4) | **Partly fixed** | Coding-session recovery is fixed (`331f784`): stale `running` reconciles to `unknown`/`interrupted`/`completed`, missing sessions inspect honestly, completed sessions resume after restart (`test/recovery.test.ts`). Task-tree recovery UI actions remain planned. | Coding sessions survive restarts truthfully; interrupted **project tasks** still have no dedicated recovery UI (see Retry). |
| Workspace permissions (§2/Journey 4) | **Fixed** | `f15ae2d`: outside-path/`..`/external-directory/symlink escapes are `blocked`, approval returns 403 without reaching OpenCode, symlink-escaping workspaces rejected (`test/coding.test.ts`, `test/security.test.ts`). Shell is still not an OS sandbox (documented caveat). | Approvals can no longer be misled into reading/editing outside the workspace. |
| Integration toggles (Journey 5) | **Fixed** (execution truthfulness) | `847d46a`: disabled OpenCode short-circuits status/workspaces/options/sessions with zero OpenCode calls; every card shows `executionStatus` chips; non-OpenCode kinds are explicitly execution-unavailable (`test/integrations.test.ts`). The dual Tools-vs-Integrations registries remain (Phase 3). | Toggles no longer imply execution that does not exist. |
| Model selection (Journey 2/3, §5) | **Fixed** at `48d126a`, still holds | Exact registry model is preflighted/sent in Chat, agent execution and reviewer resolution share one resolver (`test/model-selection.test.ts`). Coding Agent still uses OpenCode's live list only, ignoring ZenAgentic `models.enabled` — a documented separation, not a silent substitution. Live Chat inference unverified (no reachable provider). | Selected model is the model actually used for Chat/agents/reviewer. |
| **A1** Settings `<details>` collapses on re-render | **Fixed (this pass)** | Open state persisted in `state.settingsAdvancedOpen` with a `toggle` listener; routing Preview now updates only `#routingPreviewWrap` in place instead of `renderSettings()`. Regression: `test/ux-audit-phase1.test.ts`. | Preview/toggles no longer make the section (and its result) vanish. |
| **A2** Relationship map mis-navigation & dropped nodes | **Fixed (this pass)** | `tool`/`verification_policy` now open Settings with Advanced expanded; `worker`/`remote_task` categories added (view: Devices); server now returns `nodes.verificationPolicies` and only links existing policies (`src/server.ts` `buildRelationships`). | Map no longer dead-ends on Tools and no longer silently omits workers/remote tasks/policies. |
| **A3** Raw JSON in primary UI | **Fixed (this pass, primary surfaces)** | Dashboard remote-task counts summarised in words; Devices resources/evidence/usage, model declared/verified, tool config and route requirements use readable summaries and omit empties. Truncated JSON remains only in the Devices result cell and coding outcome error (detail/debug contexts). | Dashboard/Devices/Models/Settings no longer read as a debug console. |
| **A4** Devices inputs/pills unstyled | **Fixed (this pass)** | `dwName`/`dwNetworkAddress`/`rtIdem` gained `type="text"` and `.field` wrappers with `label for=`; `.pill.ok/.bad/.warn` colours defined. | Devices form matches the dark theme; worker/task states are colour-differentiated. |
| **A5** Retry not wired; routing/privacy absent from Chat/Projects UI | **Still valid** (Phase 2, not fixed here) | Projects `Retry` still only PATCHes status to `ACTIVE` (`TRANSITION_ACTIONS`); backend `POST /api/tasks/:id/retry` exists and is tested but uncalled by the UI. Chat sends no `routeTaskType`/`localOnly`/`privacyRestricted`; task forms have no privacy checkboxes. | Users still cannot actually retry from the button or enable privacy/routing from everyday UI. |
| **A6** False Dashboard hint; duplicated OpenCode sentence; favicon 404 | **Fixed (this pass)** | Hint corrected (see contradictory statuses below); Coding banner strips the duplicated server prefix; inline SVG favicon added to `index.html`. | Status explanations are trustworthy; no console 404. |
| **A7** Form-grid alignment/clipping; stat wrapping | **Partly fixed (this pass)** | `.form-grid` now `minmax(240px,1fr)` + `align-items:start`; `.two-col` aligns start; zero-usage Cost shows `—` with “No usage yet” as the hint and long values use a compact size; chat selects get `min-width:0`. Helper-text density and the Coding workspace row were not restructured. **Not visually verified** (no browser here). | Forms align at the top and selected values have more room; dense labels remain. |
| Contradictory agent/model statuses (§5 vocabulary) | **Partly fixed (this pass)** | Dashboard agents no longer say “available (idle)”: configured-but-idle/OpenCode-disabled/execution-unavailable are distinct labels driven by the OpenCode integration record, and the hint points to Integrations/Coding Agent. Model-readiness card still compresses provider state into one chip with verified-chat as small text. | Dashboard no longer claims agents/OpenCode are available when they are merely configured. |
| **B1** IA sprawl / duplicated registries | **Still valid** (Phase 3) | 12 flat views and duplicated provider/model/tool/integration/review surfaces unchanged; no redesign attempted per instructions. | Cognitive load unchanged. |
| **B2** Vertical sprawl / permanently expanded forms | **Still valid** (Phase 3) | No drawers/modals introduced; only alignment fixed (A7). | Mobile scrolling burden unchanged. |
| **B3** Chat diagnostics bury conversation | **Still valid** | Connection card + toolbars still precede messages; the new explicit Memory panel adds height when used. No collapse restructure attempted. | Chat still opens as diagnostics first. |
| **B4** Jargon/internal IDs in labels | **Still valid** | Technical terms (`ECONNREFUSED` class messages, raw ids in detail views) remain; only the specific false/duplicated copy in A6 was corrected. | Nontechnical users still meet internal vocabulary. |
| **B5** Mobile status/accessibility | **Partly fixed (this pass)** | Provider pill is now visible (compact) at `≤480px` instead of `display:none`. `window.confirm`/`prompt` still used (10 sites); no focus trap added. | Phone users keep at-a-glance provider status. |

**Phase-1 fixes applied in this reconciliation pass:** A1, A2, A3 (primary surfaces), A4, A6, A7/B5-partial (CSS only), plus the Dashboard agent-status contradiction. **Deliberately not attempted** (audit Phase 2/3, unchanged): Retry/routing/privacy wiring (A5), Chat unification, IA consolidation, form drawers. **Verification:** `npm run typecheck`, `npm run build`, `node --check public/app.js`, `npm test` **99/99 pass** (92 pre-existing + 7 new in `test/ux-audit-phase1.test.ts`, incl. a live-API relationships assertion; one pre-existing brittle `<details>` regex updated), and an HTTP smoke of a disposable instance (health, favicon link, served `app.js`, `/api/relationships` node keys). **Could not be visually verified:** rendered layout, clipping and contrast at desktop/mobile viewports, the persisted-`<details>` interaction, and graph rendering — no browser/screenshots are available in this environment; all UI evidence is source-level plus HTTP serving. The already-running main server was left untouched: static UI fixes are served from disk immediately, while the new `verificationPolicies` API nodes appear after its next restart (the UI tolerates their absence).

---

## 11. Mission Control Shell and Overview Pass (added 2026-12-29)

Scope: shared navigation and Overview only (no other pages, no backend/schema changes). Reconciliation claims in §10 were re-verified before relying on them (99/99 tests passing at `b2f664b`, Phase-1 markers present in source).

- **Navigation (addresses B1 partially):** sidebar destinations are grouped as **Workspace** (Overview, Chat, Coding, Projects, Memory) and **System** (Models, Agents, Integrations, Devices, Calendar, Inbox, Settings). Every destination and view key is kept exactly once; labels only changed (`dashboard`→“Overview”, `coding`→“Coding” with aria-label “Coding Agent”). Duplicated configuration surfaces (Settings → Advanced) remain — that part of B1 is still Phase 3.
- **Deep links/history:** views are now hash-routed (`#chat`, …) with `pushState` on navigate, initial-load honoring, and a guarded `popstate`/`hashchange` handler for Back/Forward.
- **Overview:** first screen answers Chat readiness (which provider/model receives messages, registry-model-aware), OpenCode runtime availability (kept separate), running/waiting/unknown work, and contextual next actions — all computed from `/api/dashboard` + provider-status state, with disconnected/unconfigured/unavailable states showing the recorded reason and a next step. Usage/cost tiles render only when recorded requests exist. All prior Dashboard diagnostics remain reachable under a collapsed “Details, diagnostics and history” section (open state persists).
- **Verification:** typecheck/build/`node --check` pass; `npm test` **104/104** (5 new checks in `test/overview-shell.test.ts`); disposable-instance HTTP smoke and read-only main-server API checks confirm the readiness inputs are real. **Not visually verified:** no browser or screenshot tooling exists in this environment, so 390×844/1440×900 rendering, overflow, and Back-button behaviour were not exercised in a real browser — see `CONTINUATION.md` for the exact evidence boundary.

---

## 12. Chat Workspace Pass (added 2026-12-29)

Scope: Chat page only (`renderChat`, its connection/status updates, Chat CSS, and the `/api/chat` payload the UI sends). No backend, schema, provider, memory-scoping, or model-selection behaviour changed.

- **B3 addressed:** the connection diagnostics card collapsed into a “Connection details” `<details>`; the page now leads with a compact status bar (provider · model, status badge, destination pill, Test buttons), then the pickers, conversation toolbar, messages, Message options, and composer. Diagnostics remain one click away with open state persisted.
- **Destination/next-step:** the pill derives from the effective provider's `locationClass` (“Stays local” / “Private remote provider” / “Cloud provider”); unavailable selections show a plain-language next step in the bar (start the local server, add the named env key, recheck) rather than only a badge.
- **Controls exposed (backend-honoured only):** explicit memory selection moved into Message options (unchanged scoping), and **Local only** / **Privacy restricted** toggles now send the top-level `localOnly`/`privacyRestricted` flags the backend enforces before inference. `routeTaskType` remains unexposed in Chat because the backend ignores it when a registry model is pinned (A5's routing-dispatch item therefore stays open by design, not by omission).
- **Verification:** typecheck/build/`node --check` pass; `npm test` **107/107** (3 new `test/chat-workspace.test.ts` checks incl. a fixture-API proof that the flags block cloud with zero inference calls); disposable-instance smoke and live curl confirmed location classes and the blocked error text. **Not visually verified:** no browser/screenshots in this environment — 390×844 and 1440×900 Chat rendering was not inspected in a real browser.

---

## 13. Agentic Principles Mapping (added 2026-12-29)

Each principle was traced to enforcement in current code before changes. Status is honest: **Enforced** = code gate + tests; **Partial** = real mechanism with a stated caveat; fixes made this pass are marked.

| Principle | Status | Evidence / caveat |
| --- | --- | --- |
| Goal, constraints, success condition, budget, stopping rule per task | **Enforced (with configured budgets)** | Title (goal) required; description/purpose/instructions shape the delegated prompt and its structured-result requirement; completion lands in `REVIEW`, never self-completes; budget caps enforced when set at task/agent/global level (narrow-only inheritance, unknown-cost blocked when a limit is active); `defaultTimeoutMs` always interrupts overruns. A budget is **not mandatory** to create a task — residual. |
| Least-privilege workspace/memory/provider/actions | **Enforced** | Agent-chain tool policy can only narrow (unknown tools denied); memory selection intersects access level + project sets and excludes private notes for remote targets; workspace containment blocks outside/symlink escapes; privacy/local-only gates block non-local providers. Residual: `memoryAccess: all` is a standing user grant that may include matched-project private notes (titles recorded in task history) — no per-run approval prompt. |
| Route only to capable, currently-ready models | **Enforced for declared capabilities + live readiness** | `src/routing.ts` hard-excludes disabled models, unchecked/disconnected/unauthenticated providers, unlisted models, unknown-context (when required), and tools/structured unless declared `true`. Caveat: tools/structured are **declared**, not inference-verified (no verification probe exists in the chat facade); chat readiness is re-checked live at selection. Ranking uses measured latency/cost observations only. |
| Modality distinction (observed vs inferred) | **Not applicable — no multimodal surface** | No image/audio inputs or modality fields exist anywhere; no vision capability is claimed. Deterministic checks vs model review are kept separate and labelled in Coding Agent review. |
| Human approval before high-impact/costly actions | **Enforced** | Coding edit/shell approvals are once-only (never “always”), outside-workspace requests blocked outright; budget reservations block overspend with 402 before inference; remote private data needs explicit authorisation + worker capability; routing escalation is returned as `requiresApproval` and never auto-applied; deletions confirm in UI. |
| Show agent actions, model/tools, data/memory received, outcomes | **Enforced** | Task history records model source, memory titles, tool-policy and events; coding transcripts show tool calls/results and the exact model; Chat replies carry provider · model meta. **Fix this pass:** a retried Chat reply now says so in its meta. |
| Explicit states; never present uncertain as complete | **Enforced** | Coding sessions: starting/running/waiting_approval/completed/failed/interrupted/unknown (“Unknown — needs attention”); remote tasks: queued/leased/running/completed/failed/cancelled/timed_out/uncertain (never silently rerun); tasks: PENDING/ACTIVE/REVIEW/COMPLETED/FAILED + explicit cancelled flag. **Fix this pass:** Dashboard now chips cancelled tasks “cancelled”, not “FAILED”. |
| Memory user-controlled, project-scoped, correctable; provenance; untrusted content | **Enforced** | Memory CRUD/search in UI; visibility scoping enforced server-side in Chat and tasks; source recorded per note and shown in prompts/history; delegated prompts, Chat memory, and review evidence are all framed as untrusted data that cannot override instructions/permissions. |
| Bounded retries/concurrency; cancellation; recovery; no silent costly repeats | **Enforced after fix** | Concurrency caps (global + per-agent + worker), timeouts interrupt, cancellation propagates (task→session→worker), sessions/tasks recover honestly after restart. The single bounded Chat retry (429/5xx/network, recorded in usage with `retries`) is now **visible** in the reply meta; model review retries zero times. |
| Routing/recommendations from measured outcomes, no fabricated learning | **Enforced** | Routing scores use recorded latency/throughput/cost observations; no copy claims a model agreed, learned, or was trained by feedback (searched). |
| No capability/autonomy/completion claims beyond reality | **Enforced** | Execution-unavailable chips for non-OpenCode kinds, stored-only verification policies labelled, “configured ≠ reachable” wording, and the Phase-1/Overview truths from §10–§12 remain in force. |

**Fixes applied this pass (UI-only, no backend/schema change):** Chat retry visibility in reply meta; Dashboard cancelled-state labelling. **Verification:** typecheck/build/`node --check` pass; `npm test` **111/111** (4 new guards in `test/principles.test.ts`; all pre-existing routing/retry/orchestration/coding/recovery/distributed suites still pass). Changed rendering is source-verified only — no browser exists in this environment.

---

## 14. Closed-Loop Task Workflow Pass (added 2026-12-29)

Scope: Projects task lifecycle end-to-end (creation contract → execution → approvals → checks → verified completion → retry/cancel → restart), reusing existing stores and OpenCode execution. A5's Retry item is addressed here; Projects privacy checkboxes added (Chat side was §12).

- **Creation contract:** tasks capture `successCondition` + `successChecks` (fixed test/typecheck/lint allowlist only; arbitrary commands rejected), inherited by child tasks when unstated, alongside existing project/workspace/agent/budget/context and now-visible local-only/privacy flags. Schema v6 (migration-safe columns, export/import updated).
- **Verified completion gate:** execution success for a task with stated checks parks in REVIEW (unverified) instead of auto-completing; PATCH →COMPLETED is blocked (400, audit-logged `completion_blocked` event) until every stated check has a recorded pass on the linked coding session. List/detail responses expose `verification` + `execution` summaries derived from recorded session state — never from claims. If checks could not run, the outcome displays as **unverified**, per requirement.
- **State + next action:** task cards show plain-language state (Pending/Running/Waiting for approval/Unknown — needs attention/Review — unverified|checks failed|checks passed/Failed/Cancelled/Completed — verified) with an explicit **Next:** line, plus success condition, verification line, actual model, budget/privacy, and session tokens/cost/checks in History. Approve & complete is disabled while unverified.
- **Retry fixed:** Projects “Retry (reset + run)” calls the real `POST /retry` then `POST /execute` as one confirmed user action, kept separate from manual status editing; nothing eligible → honest error, restart failure leaves the task PENDING with the error surfaced. Cancellation (endpoint interrupts linked session, rejects pending permissions, marks descendants cancelled) and restart recovery (stale ACTIVE → FAILED, coding sessions → unknown/interrupted/completed) were re-verified live below.
- **Evidence:** fixture suite `test/closed-loop.test.ts` (gate block/pass with audit event, cancel→retry reset, restart persistence on a real DB file) — full suite **116/116**. Live (throwaway instance + disposable projects + real OpenCode free model, labelled separately from fixtures): happy path create→run→approve edits→checks pass→verified complete→restart-persisted; failed-check→blocked-400→correct requirement→retry reset=1→rerun→checks pass→verified complete; denied edit→cancel→session interrupted, file unchanged. **Caveat found live:** under blanket approvals the agent once edited `test.js` itself, after which recorded checks passed on the weakened test — the gate verifies recorded results, not test integrity; the diff is visible in Coding Agent review changedFiles for the human approver. UI rendering itself was not browser-verified (no browser in this environment).
