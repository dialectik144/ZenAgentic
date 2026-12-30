# ZenAgentic — Product UX, Navigation, and Model-Agnostic Workspace Audit

**Audit date:** 2026-12-29  
**Repository state at start:** branch `master`, commit `eedb879` (`Reconcile final integration audit against f4e40ab (docs only)`), synced with `origin/master`, clean working tree.  
**Historical audits preserved:** `audit/REPOSITORY_AUDIT_2026-12-30.md` and `audit/FINAL_INTEGRATION_AUDIT.md` remain untouched.  
**Constraints respected:** No `.env` edits, no real credentials requested/printed/logged, no paid inference calls, no push/deploy, no phone-hosted service or OpenCode sessions touched.

---

## 1. Screenshot & Current-Source Reconciliation

| Observation from user's mobile screenshots | Status in `eedb879` source | Verification |
| --- | --- | --- |
| Agents page exposes a long 17-field technical form before the user understands what an agent is for | **Still present (`VERIFIED`)** | `public/app.js:3363-3449` renders all 17 fields inline in one flat `#agentForm` (`Name`, `Role`, `Purpose`, `Execution runtime`, `Model provider`, `Registered model`, `Model override`, `Memory access`, `Context budget`, `Spending limit`, `Max concurrency`, `Verification policy`, `Description`, `Instructions`, `Tool permissions`, `Allowed project ids`, `Permission labels`). |
| "Planner" appears as a role dropdown with no explanation of what a Planner does or how it participates in a task | **Still present (`VERIFIED`)** | `public/app.js:3330-3332, 3373` renders `<select id="agentRole">` with bare options `Planner`, `Builder`, `Researcher`, `Reviewer` and zero explanation of how each role behaves in Projects tasks. |
| Top of Agents page says OpenCode is the default and only runtime executing task trees today | **Still present (`VERIFIED`)** | `public/app.js:3359-3361` opens the page with an OpenCode-centric warning banner explaining OpenCode's `build` agent and runtime limitations before explaining what a ZenAgentic agent profile is for. |
| Models, providers, runtimes, integrations, tools, agents, projects, memory, and devices spread across multiple surfaces with duplicated setup | **Still present (`VERIFIED`)** | Providers appear in 4 places (Overview details, Models, Settings read-only summary, Settings Advanced); Models, Runtimes, and Integrations each appear in **2 full CRUD forms** (dedicated views AND Settings → Advanced). |
| API-key setup is not working for the user | **5 concrete code/UX defects verified (`VERIFIED`)**; user's private `.env`/key/upstream response remains **UNVERIFIED** | Full end-to-end trace in Section 5 below. |
| Exact phone viewport, scroll position, and user's private `.env` contents in the screenshots | **UNVERIFIED** | Screenshots from another chat are not accessible here; reconciliation is against `eedb879` source + live Chromium checks on a disposable instance. |

---

## 2. Reference Product Research (Checked 2026-12-29)

Patterns extracted from current public AI workspaces and model workbenches (no branding, wording, or layouts copied):

| Product | Sources Checked (2026-12-29) | Concrete Pattern Worth Adapting for ZenAgentic |
| --- | --- | --- |
| **Open WebUI** | [Connect Local and Cloud Models](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/), [OpenAI-Compatible Setup](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible/) | **Single Connections home + inline Verify:** All local and cloud providers live in one place (`Models`), with a one-click connection check and explicit manual model-ID fallback for endpoints that do not expose `/models`. |
| **LibreChat** | [Set Up AI Providers](https://www.librechat.ai/docs/configuration/pre_configured_ai), [Agents API & MCP Scope](https://www.librechat.ai/docs/features/agents_api) | **Clear env-secret separation + scoped agent tools:** Keep `.env` secret references cleanly separated from UI config while making per-agent tool/MCP boundaries explicit and legible. |
| **Dify** | [Model Providers (Self-Host)](https://docs.dify.ai/en/self-host/use-dify/workspace/model-providers), [Build a Dify Agent](https://docs.dify.ai/en/cloud/use-dify/build/new-agent/build) | **Workspace-shared providers + Intent-first Agent creation:** Configure model providers once at workspace level; create an agent with **Name + Role + Description** first, then shape specialist controls separately. |
| **OpenHands** | [Configure a Model](https://docs.openhands.dev/openhands/usage/agent-canvas/model-configuration), [Manage LLM Profiles](https://docs.openhands.dev/openhands/usage/agent-canvas/llm-profiles) | **Basic vs Advanced split:** Present the simple path (`Basic`: provider/model/purpose) up front and tuck low-level overrides, limits, and runtime knobs behind an `Advanced` disclosure. |

---

## 3. Navigation & Configuration Ownership Audit

### Current Duplication Found (`VERIFIED` in `public/index.html` & `public/app.js`)
- **Providers:** Rendered in Overview details (`providerPanelHtml`), **Models** (`modelManagementHtml`), **Settings** top-level (`Model providers (read-only summary)`), AND **Settings → Advanced** (`registrySectionHtml`).
- **Models & Runtimes:** Full CRUD lists + forms duplicated identically in **Models** AND **Settings → Advanced**.
- **Integrations:** Full CRUD list + form + MCP call controls duplicated identically in **Integrations** AND **Settings → Advanced**.
- **Spending & Execution Limits:** Buried inside collapsed **Settings → Advanced** instead of sitting beside **Usage & estimated cost** at the top of Settings.
- **Agents:** Mixes everyday profile intent (Name, Role, Purpose, Instructions, Model) with low-level execution adapter details (OpenCode runtime, model override, context budget, concurrency, raw project UUIDs, descriptive permission labels) in one ungrouped 17-field form.

### Simpler Information Architecture (Single Owner per Setting, Reusing Existing Routes)

| Group | View (Route) | Single Authoritative Ownership |
| --- | --- | --- |
| **Workspace** | **Overview** (`#dashboard`) | Readiness summary (Chat model, Coding adapter, Running/Waiting work) + contextual next actions. |
| **Workspace** | **Chat** (`#chat`) | Direct conversation with any configured local or cloud model, explicit opt-in Memory, privacy flags, image input. |
| **Workspace** | **Coding** (`#coding`) | Coding sessions via the OpenCode adapter (live workspace sessions, one-time approvals, diffs, deterministic checks, manual review). |
| **Workspace** | **Projects** (`#projects`) | Projects, task contracts, clarification gate, pre-run context & cost receipt, task-tree execution, verification, playbook proposals. |
| **Workspace** | **Memory** (`#memory`) | Shared project/global/private notes, provenance, staleness/conflict flags, and human-approved memory proposals. |
| **System** | **Models** (`#models`) | **Sole home** for Providers, API-key env guidance, Model Discovery, Model Profiles, and Execution Runtimes (removed from Settings). |
| **System** | **Agents** (`#agents`) | **Sole home** for reusable Agent Profiles: intent-first Basics + collapsed Specialist, Access & Runtime settings. |
| **System** | **Integrations** (`#integrations`) | **Sole home** for external connectors (OpenCode adapter, MCP stdio servers, plugins/services) and Relationship Map (removed from Settings). |
| **System** | **Devices** (`#devices`) | Remote workers and remote-task placement/reconciliation. |
| **System** | **Calendar** (`#calendar`) | Persisted task activity timeline (external calendars labelled planned). |
| **System** | **Inbox** (`#inbox`) | Approvals, failures, task events, and system notices. |
| **System** | **Settings** (`#settings`) | **Top-level:** Usage & Cost, **Execution & Budget Limits** (promoted out of Advanced), Storage/Backup/Restore, Recent Errors, About. **Advanced (collapsed):** Tools policy, Verification policies, Task routing rules & evidence preview, Relationship view, and quick links to Models/Integrations. |

---

## 4. Model-Agnostic Agent Setup Redesign

To stop Agents from feeling like an OpenCode internals form while remaining 100% truthful about what actually executes today:
1. **Separate reusable Profile from Execution:** Explain plainly that an Agent Profile is a reusable setup (role, instructions, model preference, memory/tool limits) you can assign to tasks in **Projects** — not a background autonomous daemon.
2. **Explain each Role in plain words:** Dynamically display what the selected role does when assigned to a project task (`Planner`, `Builder`, `Researcher`, `Reviewer`) without claiming a Planner autonomously executes plans or spawns other agents.
3. **Progressive disclosure in `#agentForm`:**
   - **Basics (always visible — 5 fields):** Name, Role (+ inline role description), Purpose, Instructions, Preferred model (Registered model or Provider default).
   - **Specialist, access & runtime settings (collapsed `<details class="advanced">`):** Memory access, Allowed projects, Tool permissions, Context/Spend budgets & Max concurrency, Verification policy (honestly noting it gates task completion when enabled), Model ID override, Execution runtime (OpenCode adapter details live here rather than dominating the top of the page), and Descriptive permission labels.
4. **Clear Executability on Agent Cards:** Show a plain chip (`Executable in Projects` when using the OpenCode runtime vs `Profile only — runtime unavailable` for configuration-only runtimes) so users immediately know what can run.

---

## 5. End-to-End API-Key Setup Diagnosis

**Traced path:** UI (`public/app.js` `providerForm` / Chat / Models / Settings) → `POST /api/registry/providers` (`src/server.ts:4400-4436`) → `loadConfig()` / `parseDotEnv()` (`src/config.ts:49-190`) → `resolveProviders()` (`src/server.ts:993-1015`) → `testProviderConnection()` / `chat()` (`src/providers.ts:202-398`).

### Five Concrete Verified Defects Found in the Code Path

| ID | Location | Verified Cause | Impact on User |
| --- | --- | --- | --- |
| **K1** | `src/config.ts:157`, `src/server.ts:998` | `{ ...loadDotEnv(), ...env }` allows an empty `""` variable in `process.env` to overwrite a real key in `.env`; and `resolveProviders()` used `config.env[name] ?? process.env[name]` where `??` does **not** fall back on `""` (such as an empty `OPENAI_API_KEY=` template line in `.env`). | A valid API key in `.env` or shell can silently resolve to `""`, leaving the provider permanently `Not configured`. |
| **K2** | `src/config.ts:85, 148-151` | Built-in Claude provider checked **only** `CLAUDE_API_KEY`, ignoring the standard `ANTHROPIC_API_KEY` environment variable. | Users setting `ANTHROPIC_API_KEY` see `Missing (CLAUDE_API_KEY)` and cannot connect Claude. |
| **K3** | `src/config.ts:49-67` (`parseDotEnv`) | `parseDotEnv()` did not strip a leading `export ` prefix (`export OPENAI_API_KEY=sk-...`), storing it under the literal key `"export OPENAI_API_KEY"`. | Users who copy `export KEY=...` shell snippets into `.env` silently fail to configure the provider. |
| **K4** | `public/app.js:4521-4522, 6750-6751` | In **Add provider**, `Requires API key` defaulted to `No (0)` even when `Category` defaulted to `Cloud / remote`. Typing an env var name without flipping the dropdown saved `requiresApiKey: false` (sending `"not-needed"` → HTTP 401). Pasting a raw key (`sk-...`) into `API key env var` failed with a cryptic regex error because the UI never warned that only an env-var *name* belongs there. | Custom cloud providers fail auth (`401`) or reject setup with a confusing error. |
| **K5** | `src/providers.ts:277, 378` | `chatWithAnthropic` and `checkAnthropic` blindly appended `/v1/messages` and `/v1/models` to `baseUrl`. Setting `CLAUDE_BASE_URL=https://api.anthropic.com/v1` produced `.../v1/v1/models` → HTTP 404. | Valid Anthropic base URLs with `/v1` fail with HTTP 404. |

### What Remains Unverified Without User Credentials / Device Access (`UNTESTED`)
- Whether the user's actual `.env` file on their phone/PC is in the server's working directory (`process.cwd()`), has valid syntax, or was edited *after* ZenAgentic started (`.env` is loaded at startup, so a server restart is still required after editing `.env` — the UI now states this clearly).
- Whether the user's upstream cloud provider actually accepts their private key and has active billing/quota (cannot be verified without making a live/paid upstream call, which is prohibited here).
- **Evidence that would settle it on the user's device:** After restarting ZenAgentic with the fixed code, check `GET /api/providers` (confirms `hasApiKey: true` without exposing the key) and click `Test Connection` (free `/models` or `/v1/models` check, distinguishing `unconfigured` vs `401/403 rejected` vs `404 bad URL` vs `authenticated`).
