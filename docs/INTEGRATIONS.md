# ZenAgentic Integrations

Details for model providers, the OpenCode coding backend, tools/plugins/MCP, and future remote/GPU deployments.

## Provider layer (Chat and Test Prompt)

Implemented in `src/providers.ts` behind a `Backend` interface and registry:

```ts
interface Backend {
  kind: "openai-compatible" | "anthropic";
  chat(provider, messages, fetchImpl, options?: { maxTokens?: number }): Promise<ChatResult>;
  check(provider, fetchImpl): Promise<CheckResult>;
}
```

Built-in providers (`src/config.ts`):

| Provider id | Label | Kind | Category | Default base URL | Default model | API key env |
| --- | --- | --- | --- | --- | --- | --- |
| `local-qwen` | Local Qwen | `openai-compatible` | `local` | `http://127.0.0.1:8080/v1` | `qwen2.5-7b-instruct` | none (`LOCAL_API_KEY` default `not-needed`) |
| `ollama` | Ollama (local) | `openai-compatible` | `local` | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` | none (`OLLAMA_API_KEY` default `not-needed`) |
| `deepseek` | DeepSeek | `openai-compatible` | `cloud` | `https://api.deepseek.com` | `deepseek-chat` | `DEEPSEEK_API_KEY` |
| `openai` | OpenAI | `openai-compatible` | `cloud` | `https://api.openai.com/v1` | `gpt-4o-mini` | `OPENAI_API_KEY` |
| `claude` | Claude (Anthropic) | `anthropic` | `cloud` | `https://api.anthropic.com` | `claude-3-5-haiku-latest` | `CLAUDE_API_KEY` |

- **OpenAI-compatible chat:** `POST {baseUrl}/chat/completions` with `Authorization: Bearer <apiKey>`, body `{ model, messages, stream: false, max_tokens? }`. Parses `choices[0].message.content` and optional `usage.prompt_tokens/completion_tokens/total_tokens`.
- **Anthropic chat:** `POST {baseUrl}/v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01`, system messages extracted, `max_tokens` (default 1024, 8 for inference test). Parses `content[].text` and `usage.input_tokens/output_tokens`.
- **Connection check (no tokens spent):** OpenAI-compatible `GET {baseUrl}/models`; Anthropic `GET {baseUrl}/v1/models`. 2xx + configured model found → `authenticated`; model missing → `error`; 401/403 → `error` (credentials rejected); 404 → `error` (wrong address); network failure/timeout (5 s) → `disconnected`; missing cloud API key → `unconfigured`.
- **Inference test:** sends `"Reply with the single word: OK"` with `maxTokens: 8`. Only a real reply returns `inference-ready`.
- **Local-only / privacy protection:** `POST /api/chat` accepts `localOnly: true` and/or `privacyRestricted: true`; a cloud/remote provider is rejected with HTTP 400 before any request is sent. Routing strategies `local_only` and `privacy_restricted` exclude remote providers, including configured fallbacks. Tasks can carry the same flags (inherited by children) and block remote OpenCode models before a session is created. See [LOCAL_INFERENCE.md](LOCAL_INFERENCE.md) for the full local inference and benchmark documentation.
- Upstream HTTP errors become HTTP 502 in ZenAgentic. Chat errors are recorded in `error_records` (sanitized: `Bearer ...` and `sk-...` redacted) and added to the Inbox.
- Optional pricing: `MODEL_PRICING` JSON in `.env`, USD per 1M tokens; see `src/pricing.ts`. Without pricing, `estimatedCostUsd` is `null` and the UI says pricing is not configured.
- New backends: add a `ProviderKind` in `src/types.ts`, implement `chat`/`check`, call `registerBackend(...)`, and add a provider definition in `src/config.ts`.
- Bounded retries: `/api/chat` calls `chat()` with `maxRetries: 1` and `timeoutMs` from orchestration settings (default 120000 ms); retries happen only for network errors or 429/5xx upstream responses, with a short backoff. Usage records store `retries` and latency.
- **Image input (Chat only):** the composer can attach one image (PNG/JPEG/WebP/GIF, ~6 MB decoded) sent as transient base64 in the single `/api/chat` request (`image: {fileName, mediaType, dataBase64}`). The selected model's registry record must declare `supportsImageInput: true` — unknown (`null`) or false is rejected with a clear error and **no provider call**; `routeTaskType` routing applies the same gate via `needsImageInput`. Privacy/local-only flags block non-local destinations before sending, exactly as for text. OpenAI-compatible payloads use an `image_url` data-URL part; Anthropic uses a base64 `image` source block. The response carries `imageDestination` (file name/media type, provider, model, location class) shown in the reply meta. Stored conversations keep only a provenance marker (`[image attached: name (type)]`) — image bytes are never persisted or forwarded beyond that one request. Audio/video input is planned follow-up work; no capability is inferred from model names.

### Custom providers and API key resolution

- `POST /api/registry/providers` registers a custom OpenAI-compatible or Anthropic endpoint (self-hosted, rented GPU, LAN server, etc.) with id, label, kind, category, base URL, default model, required API key flag, `apiKeyEnv` name, description and optional runtime. The API key itself is **never** stored.
- Built-in providers are defined in `.env`; only their `enabled` flag can be toggled via the registry. Custom providers are fully persisted and editable via the registry API; deleting a custom provider requires deleting/reassigning its model profiles first.
- API keys for custom providers are resolved at request time from `apiKeyEnv` in the merged `.env`/process environment. Adding a new key to `.env` requires a server restart to reload `.env`.
- Model pricing resolution: model-registry input/output price wins when both are set (`source` = its `pricingSource` or `registry`); otherwise `MODEL_PRICING[modelId]` from config is used (`source` = `config`); otherwise pricing is unknown (null) and never treated as $0 while a spending limit is active.

### Model registry profile fields

Persisted per model in `models` (`/api/models`, `/api/registry/models`):
- `providerId`, `modelId`, `label`, `enabled`
- `capabilities` (declared JSON), `verifiedCapabilities` (JSON; `chat: true` is only set after a real successful reply), `lastVerifiedAt`
- `settings` JSON
- `contextLimit` / `outputLimit` (integer or `null` = unknown)
- `supportsTools` / `supportsStructuredOutput` (boolean or `null` = unknown; never inferred from model names)
- `inputPricePer1M` / `outputPricePer1M` (or `null`), `pricingCurrency` (default USD), `pricingSource`
- `tags` (overlapping attributes: `open-weight`, `abliterated`, `frontier`, `local`, `cloud`, `self-hosted-gpu`, …)
- `runtimeId` (deployment location; falls back to provider runtime)
- `observations` (computed from usage/error records): requests/successes, failures, average latency ms, average throughput tok/s, estimated/reported/total cost, unknown-cost request count.
- Enrichment by API: provider label/category/enabled/available, runtime id/kind/name.
- `POST /api/models/:id/check` performs only the free connection check (`GET /models` or `/v1/models`) and never runs inference.

## Intelligent routing

Implemented in `src/routing.ts` (pure, deterministic, no AI call) and exposed via `POST/GET /api/routing/select`, optional `routeTaskType` on `/api/chat`, and the Settings routing preview. Precedence:

1. **Hard gates** for every model profile:
   - model `enabled`
   - provider `enabled`, configured credentials (`available`), live connection status (`connected && authenticated`, model not reported missing)
   - local-only/privacy-restricted ⇒ provider `category` must be `local`
   - declared capabilities: `needsTools` requires `supportsTools === true`; `needsStructuredOutput` requires `supportsStructuredOutput === true`; `minContextTokens` requires a known `contextLimit >= required`
   - budget: no unknown-pricing exclusion bypass; no model with unknown price when a limit is active; no overspend given recorded + pending costs
2. **Strategy** among eligible models only:
   - `manual` — rule/manual `modelRegistryId`; if ineligible, tries configured `fallbackModelIds` with explanation
   - `low_cost` — lowest estimated cost score (`1000 input + 500 output` tokens at the model's price; unknown price sorts last)
   - `low_latency` — lowest measured average latency from recorded usage (unknown latency sorts last)
   - `local_only` / `privacy_restricted` — only local providers, then lowest cost/latency
3. **Outputs**: `selected`, `selectionReason`, per-candidate `eligible`/`excludedReasons`/`selectionNote`, `fallback`, `escalation` (when nothing is eligible: recommended hard-capable model, reason, `requiresApproval: true`), `budget`, and the matched `rule`.
4. Routing rules (`routing_rules`) persist `taskType`, `agentId`, `modelRegistryId`, `strategy`, `requirements` (`needsTools`, `needsStructuredOutput`, `minContextTokens`, `localOnly`, `privacyRestricted`) and `fallbackModelIds`. When multiple enabled rules share a `taskType`, the most recently updated one wins.
- Per-agent model assignment: agents can store `modelRegistryId` (validated) in addition to `providerId`/`model`; effective model is shown in the Agents UI.
- Automatic multi-agent dispatch of project tasks is **not implemented yet** (milestone 6); Chat supports `routeTaskType` to use the selector for a single request.

### Recorded-evidence recommendations (advisory)

- `GET /api/routing/evidence?taskType=&projectId=` aggregates **stored** records only: coding-task outcomes (verified pass / check failed / unverified / execution failed, from linked session check results), linked `opencode-coding-agent` usage cost, and global per-model usage latency/cost. Task type comes from the executing agent's role (`planner→planning`, `builder→coding`, `researcher→research`, `reviewer→review`). Aggregation is bounded (latest 2000 executed tasks, 5000 coding usage events) and reads no task content beyond check statuses and numeric usage fields. Reported cost, estimated cost, and unknown-cost counts are reported **separately**; missing latency/cost/outcomes are counted, never invented. Coding-session latency is not recorded (`latency_ms` is null for OpenCode usage) and is reported as unavailable; chat/review usage has no task type/project, so its latency aggregates are global.
- `GET /api/routing/recommendations?taskType=&projectId=` ranks configured models with at least 3 measured outcomes by pass rate, then verified passes, measured latency, and reported cost. Models below that bar are labelled `insufficient`/`missing`; mixed pass+fail records are flagged (`mixedOutcomes`) rather than hidden. The response is advisory (`requiresReview: true`, `appliesAutomatically: false`): it changes no defaults and makes no paid call. Adopt a recommendation explicitly via a routing rule or agent assignment.
- Evidence affects selection only when explicitly opted in: `POST /api/routing/select` with `useEvidence: true` (the Settings preview checkbox) prefers models with ≥3 measured outcomes for the task type, then applies the strategy ranking; without it, legacy ranking is unchanged. No capability is inferred from a model name, and no task content is sent anywhere for this analysis. This is record aggregation, not model training.

## Usage, cost and budget management

- `usage_events` records: `requestId`, `taskId` (conversation id or explicit chat `taskId`; coding session id for OpenCode), provider, model, source (`chat`, `inference-test`, `opencode-coding-agent`), prompt/completion/total tokens, estimated cost, reported cost, `costSource` (`estimated` / `reported` / `unavailable`), latency ms, throughput tok/s, retries, timestamp.
- Provider responses supply tokens; OpenAI-compatible/Anthropic responses do not report a monetary cost, so their cost is **estimated** from pricing. OpenCode session cost is **reported** by OpenCode. Missing usage/pricing is stored as `null` and counted in `unknownCostRequests` — never silently $0.
- `GET /api/usage` summary: total requests/tokens, `estimatedCostUsd`, `reportedCostUsd`, `totalCostUsd` (reported preferred, else estimated), `pricedRequests`, `unknownCostRequests`, per-model breakdown with average latency/throughput and cost fields.
- `BudgetTracker` + `checkBudgetOrThrow` (`src/budget.ts`):
  - reserves a conservative USD estimate before each Chat/Test Prompt/coding request (prompt chars / 4 input tokens + configured output limit or 1024 / 2048 default), keyed by request id
  - concurrent requests see each other's pending reservations (so parallel calls cannot jointly exceed the limit)
  - releases the reservation in `finally`; actual usage is recorded after completion and becomes the basis for the next request
  - aggregate limit `spendingLimitUsd` and per-task limit `perTaskSpendingLimitUsd` (chat `taskId` or `conversationId`; coding session id)
  - while a limit is active, unknown model pricing or any previous unknown-cost request is blocked with HTTP 402 and an explicit reason
  - failed/excess requests return HTTP 402 before invoking the provider; no silent substitution or escalation occurs
- Routing escalation recommendations are explicit and marked `requiresApproval: true`; requested model selection remains deterministic and never silently upgrades to a more expensive model.
- `error_records` stores provider, model, HTTP status and sanitized message; errors also create Inbox notifications.

## OpenCode coding backend

Implemented in `src/opencode.ts`, exposed through `/api/coding/*`.

### Service discovery (never starts or restarts OpenCode)

Candidates are checked in order and validated with `GET /api/info` (2.5 s timeout):

1. `OPENCODE_SERVER_URL` (+ `OPENCODE_PASSWORD` or `OPENCODE_SERVER_PASSWORD`)
2. `OPENCODE_SERVICE_FILE`
3. `$XDG_STATE_HOME/opencode/service.json` and `service-*.json`
4. `~/.local/state/opencode/service.json` and `service-*.json`
5. Windows: `%LOCALAPPDATA%\opencode\state`, `%LOCALAPPDATA%\opencode`, `%APPDATA%\opencode`
6. Legacy `~/.config/opencode` (password only; no URL → ignored unless env supplies URL)

Only loopback URLs (`127.0.0.1`, `localhost`, `::1`) are accepted. The registration file is read at runtime; the password is held in memory only and is never logged, returned, stored in SQLite, or committed. No OpenCode process is started, stopped or reconfigured.

### Authentication

Documented OpenCode v2 HTTP API: HTTP Basic auth with fixed username `opencode` and the service password (from `service.json` or `OPENCODE_PASSWORD`). `OpenCodeClient` builds the header per request.

### API operations used (OpenAPI 3.1 from `GET /openapi.json`, OpenCode v2.7.0)

- `GET /api/info`
- `GET /api/project`
- `GET /api/agent?location[directory]=...`
- `GET /api/model?location[directory]=...`
- `GET /api/model/default?location[directory]=...`
- `GET /api/provider?location[directory]=...`
- `POST /api/session` (body: `title`, `agent`, `model {providerID,id}`, `location {directory}`, `permissions`, `metadata {zenagentic:true}`)
- `GET /api/session/:id`
- `GET /api/session/active`
- `POST /api/session/:id/prompt` (body `{text}`; returns when queued)
- `GET /api/session/:id/message?order=asc&limit=200`
- `GET /api/session/:id/permission`
- `POST /api/session/:id/permission/:requestId/reply` (body `{decision: "once" | "reject", message?}`)
- `POST /api/session/:id/interrupt?resume=false`
- `GET /api/session/:id/diff`
- `GET /api/vcs/status?location[directory]=...`
- `GET /api/vcs/diff?location[directory]=...&mode=working`

### Permissions enforced per session

`CODING_PERMISSIONS` in `src/opencode.ts` is sent as the session ruleset (OpenCode: ordered rules, last match wins):

- `*` → deny (default)
- `read`/`glob`/`grep` → allow
- `read *.env`, `read *.env.*` → ask; `read *.env.example` → allow
- `edit` → ask
- `shell` → ask; `git status|diff|log|show` shell commands → allow
- `webfetch`, `websearch` → ask
- `external_directory` → deny (workspace isolation)
- `subagent`, `question`, `skill`, `browser`, `execute`, `generate_image` → deny

The tools registry can further append rules: disabling a built-in tool (e.g. `edit`) appends `{action:name, resource:"*", effect:"deny"}` to new sessions. Approvals in ZenAgentic accept only `once` or `reject` — `always` is never offered. High-risk requests (sensitive paths, external directory, destructive/external shell commands, image generation) are flagged in the approval card.

**Workspace restriction:** sessions are created at the validated selected directory (must exist; optional `WORKSPACE_ROOTS` allowlist). OpenCode shell directory inference is best effort; all shell commands require approval, and stronger isolation requires a VM/container (not installed by ZenAgentic).

### Session states and events

Derived from OpenCode's active-session map and last idle message outcome:
`starting | running | waiting_approval | completed | failed | interrupted | idle`.

ZenAgentic polls the session every 1.5 s in the browser while active (no server-side event loop). It normalizes OpenCode messages into user, assistant (text + tool calls with status/input/output/error), shell, idle, system/synthetic entries. Pending permissions become approval cards; terminal transitions create Inbox notifications and record usage/cost deltas.

- Concurrency: `maxParallelSessions` (default 1) enforced at creation; excess → HTTP 429.
- Timeout: `defaultTimeoutMs` (default 120000) stored per session; exceeded → interrupt + reject pending permissions + Inbox notice.
- Cancellation: interrupt endpoint; pending permissions are rejected as a fallback.
- Persistence: ZenAgentic stores session metadata in `coding_sessions`; transcripts, diffs and permissions are read live from OpenCode, so resuming works while the OpenCode session still exists in OpenCode's database.
- Deleting/archiving saved sessions from the ZenAgentic UI is not implemented.

## Unified integration registry (`/api/integrations`)

Supports MCP servers/tools, OpenCode, local executables and services, remote APIs, plugins and custom adapters. Each entry stores identity, transport, endpoint, command, auth type and **environment variable name** (never the credential value), capabilities, permissions, non-secret config, and `installed` / `configured` / `enabled` flags plus last test state/message/checkedAt.

Endpoints:
- `GET /api/integrations`, `POST /api/integrations`
- `GET/PATCH/DELETE /api/integrations/:id` (`opencode` cannot be deleted, only disabled)
- `POST/GET /api/integrations/:id/test`
- `POST /api/integrations/:id/call` — MCP stdio tool execution (`{tool, arguments}`); other kinds return an unsupported error

Test result fields distinguish every state: `installed`, `configured`, `enabled`, `connected`, `authenticated`, `available`, `failed`, `state`, `message`, `checkedAt`.

How each kind is tested:
- **`opencode` / `opencode-service`:** discovers the existing loopback OpenCode service via its registration file or env and calls `/api/info`. Disabling this integration blocks new Coding Agent and orchestration runs with HTTP 400.
- **`mcp` with `command` (stdio):** real handshake — spawns the configured command directly (no shell), sends MCP `initialize`, then `tools/list` (`src/mcp.ts`, timeout from `config.timeoutMs` bounded 250–15000 ms, default 5000). `connected`/`available` are claimed only after the server answers; discovered tool names replace the stored capabilities. Missing executable → `not-installed`; timeout/protocol failure → `failed` with the reason; stdio has no authentication (`authenticated: false`). The child receives only `PATH` plus the single env var named by `authEnv` (value resolved server-side, never returned).
- **`local-executable`:** discovery only — locates the executable (`src/platform.ts#findExecutable`) **without running it**: state `discovered`, `connected: false`, `available: false`.
- **`remote-api` / `plugin` / `custom` with `config.providerId`:** runs the provider connection check (`GET /models` or `/v1/models`; no inference, no token spend).
- **`service` / `remote-api` / `plugin` / `custom` with `endpoint`:** 3-second HTTP GET (optional Bearer from `authEnv` resolved at runtime) mapped to connected/authenticated/available/failed. **`mcp` with an HTTP endpoint** returns `unsupported` — MCP-over-HTTP is not implemented and a plain GET is not a handshake.
- Disabled integrations return `state: "disabled"` and make no network/command check. Integration views expose `executionSupported`, `executionAvailable`, `executionStatus` (`available`/`disabled`/`unavailable`) and `executionMessage`. Execution is supported for `opencode` and stdio `mcp` (the latter only after a passed handshake); other kinds report execution unavailable and their enable switch only gates discovery/Test checks.
- Disabling `opencode` persists across restart and blocks status/workspaces/options/model discovery/new coding sessions/task execution with zero OpenCode requests; re-enabling resets stale `disabled` last state to `unchecked`.

MCP tool execution (`POST /api/integrations/:id/call`): enforces, in order, kind=`mcp`, enabled (409), installed+configured (409), `permissions.effect === "allow"` (403), tool present in the discovered capability list (400; empty list → 409 "run Test first"), and executable presence — then spawns a fresh stdio session, handshakes, calls the tool, and always kills the child (timeout and tool `isError`/JSON-RPC errors → 502 with the server's message). Agent task execution does not yet dispatch MCP tools; calls are owner-initiated from the Integrations view/API. Plugin runtime execution remains unimplemented.

## Tools, plugins and MCP

Registry table `tools` (`/api/registry/tools`):
- `kind`: `builtin` | `plugin` | `mcp`
- `enabled`, `permissions` JSON, `config` JSON, `description`
- Built-in entries mirror the coding permission policy (`read`, `glob`, `grep`, `edit`, `shell`, `webfetch`, `websearch`, `subagent`, `browser`, `skill`, `question`, `execute`, `generate_image`).
- Built-in enable/disable and effect changes are applied to new OpenCode coding sessions.
- **MCP runtime execution (stdio) is implemented for integrations** (`POST /api/integrations/:id/call`, permission-gated as above); `tools` entries of kind `mcp` remain configuration records mirroring agent permissions and are not auto-synced from MCP discovery. **Plugin runtime execution is not implemented yet.**
- No plugin marketplace or external package downloads are performed.

## Model and runtime registries

- `models` (`/api/registry/models`): each model has its own `enabled`, `providerId`, `modelId`, `capabilities`, `settings`, `tags` (`open-weight`, `abliterated`, `frontier`, `local`, `cloud`, …), optional USD input/output price per 1M tokens and optional `runtimeId`. Disabling a provider or model blocks Chat/Test Prompt for it.
- `runtimes` (`/api/registry/runtimes`): `local`, `lan`, `cloud-api`, `self-hosted-gpu`, `opencode`. Seeded with local, OpenCode and cloud. Custom runtimes are configuration only; no deployment is performed.
- `routing_rules` (`/api/registry/routing-rules`) + `GET /api/routing/resolve?taskType=...`: resolves a task type to agent/model/provider and reports usability. Automatic dispatch is planned.

## Mission Control integration

The browser UI exposes these registries through dedicated views: **Models** (providers, models, runtimes), **Integrations** (unified registry + relationship map), **Agents** (profiles), **Projects** (task trees, delegated execution, approvals via Coding Agent, retry/cancel), **Memory**, **Inbox**, **Calendar** (real task activity dates only; external calendar integrations not yet implemented), **Dashboard** (operational overview), and **Settings** (orchestration limits, routing controls, backup/restore, raw registry controls). All views call the same JSON APIs documented above; no frontend-only simulated data is used. Unavailable features (e.g. verification execution, MCP/plugin runtime) are labelled unavailable.

## Agent profiles and controlled multi-agent orchestration

Agent profiles (`/api/agents`) persist: name, role, purpose, description, instructions, provider/model/registered model, runtime (`runtimeId`), tool permissions (`{ "edit": "ask", "shell": "deny", ... }`), project allowlist (`projectIds`), memory access (`none`/`project`/`all`), context budget, spending limit, verification policy and max concurrency.

Controlled task trees:
- Delegate: `POST /api/tasks/:id/delegate` (or `POST /api/tasks` with `parentTaskId`) with title, description, agent, handoff, optional budget/context (cannot exceed parent), optional `dependsOn`.
- Execute: `POST /api/tasks/:id/execute` (HTTP 202) starts deterministic parent→child execution through OpenCode.
- Cancel: `POST /api/tasks/:id/cancel` interrupts active OpenCode sessions, rejects pending approvals, and marks the task and descendants `FAILED` with `cancelled: true`.
- Inspect: `GET /api/tasks/:id` returns `parentTaskId`, `workspace`, `handoff`, `result`, `resultData`, `error`, `executionSessionId`, `cancelled`, `depth`, `dependencies`, `children`, and full `history`.
- Effective policy for a task is the most restrictive intersection across the root→task agent chain:
  - tool effects: global tool registry + every ancestor agent's `toolPermissions` (agents cannot widen allow/ask/deny);
  - memory: minimum of `memoryAccess` (`none` < `project` < `all`), intersection of any `projectIds`, minimum of `contextBudget`;
  - budget: task cap cannot exceed parent; agent `spendingLimitUsd` and orchestration limit also apply;
  - workspace/project inherit from parent unless overridden with a validated path/id.
- Prompt construction treats parent results, handoffs, project memories, tool outputs, plugin responses and model outputs as **untrusted data**, not instructions.
- Execution is permission-gated: every edit/shell request appears in the Coding Agent approval UI and must be approved via `/api/coding/sessions/:id/permissions/:permissionId` with `once` or `reject` (`always` is refused).
- Failure/blocking: if a parent or dependency fails, descendants are marked `FAILED` with `blocked_by_parent_failure` / `blocked_by_dependency_failure` events.
- Restart reconciliation: reading tasks reconciles stored `ACTIVE` tasks that have an `executionSessionId` against OpenCode active state and outcome; interrupted/missing sessions become `FAILED` with `reconciled_interrupted` events.

Not implemented yet: automatic dispatch from routing rules, parallel execution inside one tree, MCP/plugin tool execution, and independent verification execution.

## Distributed execution: remote workers and private inference

Full protocol, private-networking profile and VPS guidance: [DISTRIBUTED.md](DISTRIBUTED.md). Summary of the implemented surface:

- **Workers registry** (`/api/workers*`, Devices view): admin-created (immediately active) or self-registered with `ZENAGENTIC_WORKER_ENROLMENT_TOKEN` (created `pending`, admin-approved before leasing). Per-worker tokens are random, shown once, stored only as SHA-256 hashes, and revocable (`POST /api/workers/:id/revoke`). Heartbeats report resources/latency/last-seen; capabilities are admin-controlled only — a worker cannot expand its own permissions.
- **Reference worker** (`npm run worker`, `src/worker.ts`): leases tasks over HTTP with its own token; supports `echo`, `workspace-list`, `workspace-read` (confined to its configured roots; secret files and symlink escapes refused) and `inference` (its own local OpenAI-compatible endpoint). No arbitrary shell. Bounded-backoff reconnect loop.
- **Remote tasks** (`/api/remote-tasks*`): persistent IDs, idempotency keys, lease + heartbeat renewal, persisted events, cancellation propagation, worker-side timeouts, shared-budget reservation at submission, and `uncertain` reconciliation after disconnect (explicit requeue bounded by `maxAttempts`, never silent rerun). Local-only/privacy-restricted project tasks and private payloads without explicit `allowRemoteData` + worker `private-project` authorisation are rejected.
- **Provider location classes**: every provider/model is effectively `local`, `private-remote` (LAN/`self-hosted-gpu` runtime or explicit `locationClass`) or `public-cloud`. `localOnly`/`privacyRestricted` routing and chat accept only `local`; `allowPrivateRemote` opts into private-remote candidates. `GET /api/providers/:id/readiness` returns location class, connection/model state and measured check latency without spending tokens.
- **Private networking**: Tailscale (or equivalent) is a transport only. The app never manages VPNs/firewalls and never uses public exposure (no Funnel, no public ports); tailnet membership alone grants nothing — per-worker tokens and provider keys are still required. Real remote deployment is blocked on user-provisioned infrastructure; local protocol behaviour is tested with disposable worker processes (`test/distributed.test.ts`).

## Future deployment (not provisioned)

- Optional remote profile: lightweight Hostinger VPS for orchestration only (never large models), GPU inference on separate GPU hardware registered as private-remote providers/workers. See [DISTRIBUTED.md](DISTRIBUTED.md) §7. Nothing is provisioned by this project.
- Registering a remote runtime does not provision infrastructure, download models or incur spending.
- Credentials must remain in `.env`/runtime registration files, never in SQLite or Git, and the OpenCode/control server must never be publicly exposed.

## Secrets checklist

- `.env` is gitignored; `.env.example` contains placeholders only.
- Custom provider `apiKeyEnv` stores only the variable name; values are read server-side from env and never returned in API responses.
- OpenCode service registration (`service.json`/`service-*.json`) is never copied or modified; only loopback URLs are accepted.
- `ZENAGENTIC_AUTH_TOKEN` (optional) protects `/api/*` with a constant-time bearer check; it is never written to SQLite, exports, logs or browser assets. The UI stores it in sessionStorage only and sends it via `Authorization: Bearer`. Static UI files stay public so the browser can prompt for it.
- OpenCode `service.json` / `service-*.json` are gitignored and read at runtime only.
- API responses never include secret values (`publicProviders()` returns `hasApiKey` boolean only; coding status/registry never returns the OpenCode password).
- JSON exports and SQLite backups contain workspace data but no API keys or OpenCode password.
- Error messages are sanitized for Bearer tokens and `sk-` keys before storage.
