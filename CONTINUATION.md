# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Current state (v0.1 foundation + rebrand + connection status)

The project is a working single-page chat app backed by a zero-dependency Node HTTP server.

Implemented:
- Minimal portable structure (`package.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `src/`, `public/`, `test/`).
- Project identity is **ZenAgentic** everywhere: package name, browser title, header, welcome screen, health endpoint, console log, README and this file.
- TypeScript stack: Node 20+ (`node:http`, global `fetch`, `AbortSignal.timeout`, `node:test`). Dev deps only: `typescript`, `@types/node`.
- Built-in `.env` parser (no dotenv dependency); real environment variables override `.env`.
- Modular provider/backend layer (`src/providers.ts`):
  - `Backend` interface with `chat()` and `check()`; registry via `registerBackend()` / `getBackend()`, keyed by `ProviderKind`.
  - `openai-compatible`: POST `{baseUrl}/chat/completions` with Bearer auth (used by local Qwen, DeepSeek, OpenAI). Connection check: GET `{baseUrl}/models`.
  - `anthropic`: POST `{baseUrl}/v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01`, system message extraction, max_tokens 1024. Connection check: GET `{baseUrl}/v1/models`.
  - Chat timeout 120 s; connection check timeout 5 s.
  - Upstream chat errors surfaced as `ProviderError` (HTTP 502) with status + message.
  - `testProviderConnection()` returns `ProviderStatus { id, status, message, checkedAt }` with status `connected | disconnected | error | unconfigured`:
    - `unconfigured`: cloud provider has no API key (never makes a network call).
    - `disconnected`: fetch failed (connection refused, DNS failure, timeout, network error).
    - `error`: server answered with non-2xx (401/403 → rejected API key, 404 → wrong address, other) or unexpected failure.
    - `connected`: HTTP 2xx from the provider's models endpoint.
- Server (`src/server.ts`):
  - `GET /api/health` → `{ ok: true, name: "ZenAgentic", version: "0.1.0" }`
  - `GET /api/providers` → provider list (never exposes API keys) with id, label, description, kind, model, baseUrl, available, requiresApiKey, apiKeyEnv, hasApiKey.
  - `POST /api/providers/:id/test` and `GET /api/providers/:id/status` → connection status JSON (404 for unknown provider).
  - `POST /api/chat` with validation (400 on bad JSON / empty messages / unknown provider / unconfigured provider)
  - Static file serving from `public/` with path-traversal guard, 1 MB request body limit.
- Browser UI (`public/`), no build step:
  - Title, header and welcome screen say **ZenAgentic**.
  - Provider dropdown lists every provider with its model name; it does not imply a model is available.
  - Status badge shows Connected / Disconnected / Error / Not configured / Checking…
  - Connection panel shows plain-language settings: provider description, model server address, model name, API key state, and a **Test Connection** button.
  - Status is checked automatically on page load and whenever the provider selection changes; selecting Local Qwen shows Disconnected unless a local server is actually reachable.
  - Chat history, Enter-to-send, error bubble, Clear button, dark/light via `prefers-color-scheme`.
- Tests (`npm test`): 14 passing tests covering `.env` parsing, provider availability, config validation, provider request/response shapes, upstream errors, connection checks (connected/error/disconnected/unconfigured, OpenAI-compatible + Anthropic), end-to-end server flow with a fake upstream (including branding assertions and status endpoints), static serving and traversal protection.

Verified in this environment (Android Termux, aarch64, Node v26.15.1, npm 11.21.3):
- `npm run typecheck` → clean.
- `npm test` → 14/14 pass.
- Browser UI served at `http://127.0.0.1:3000` (restarted after rebuild).
- No leftover `AgentFoundry` branding outside negative test assertions.

Not yet done (intentionally out of scope for this milestone):
- Streaming (SSE) responses.
- Persistence (conversations, settings UI).
- Editing connection settings from the browser (currently `.env` only).
- Agent tools / multi-agent orchestration.
- Authentication.

## Key decisions

- **No runtime dependencies** to keep Termux installs small and Windows transfer trivial.
- **Backend registry** in `src/providers.ts` keeps model protocols modular; new providers only need a `ProviderKind`, a `Backend`, and an entry in `buildProviderConfigs()`.
- Frontend kept as plain ES module JS so there is no bundler to install or maintain.
- Providers identified by stable ids: `local-qwen`, `deepseek`, `openai`, `claude`.
- `ProviderError` carries HTTP status so the server maps config errors (400) vs upstream failures (502).
- Connection status is never inferred from selecting a provider; it always comes from a live check against the backend.
- Connection checks use the provider's models endpoint rather than a chat completion, so they are cheap and do not consume tokens.
- `publicProviders()` strips API keys; `hasApiKey` is a boolean only.

## Repo / environment facts

- Working dir: `/data/data/com.termux/files/home/projects/ZenAgentic`
- Git branch: `master`
- Commit history:
  1. `Initial AgentFoundry v0.1 foundation` (baseline before rebrand)
  2. `Rebrand to ZenAgentic and add provider connection status` (this milestone)
- Git user: Matthew Wellings (email placeholder `YOUR_GITHUB_EMAIL`)
- Platform: Termux on Android, Linux kernel 6.17.0-PRoot-Distro aarch64
- Node v26.15.1, npm 11.21.3, bun also installed, git available

## Next steps (suggested order)

1. Streaming responses (SSE from `/api/chat`; update `public/app.js` to append chunks).
2. Conversation persistence (JSON files under `data/` or SQLite later) + system prompt setting.
3. Settings UI for base URL / model / API key (store server-side, never return keys).
4. Agent layer: tool definitions, tool-call loop, per-provider tool-call adapters.
5. Multi-agent orchestration on top of the agent layer.
6. Configurable per-provider temperature / max tokens.
7. Windows 11 smoke test (PowerShell: `npm install`, `npm run build`, `npm start`).

## How to resume

```sh
cd ~/projects/ZenAgentic
npm run typecheck  # type check
npm test           # verifies current state (build + 14 tests)
npm start          # serves UI on http://127.0.0.1:3000
```

Read `src/providers.ts` and `src/server.ts` first; they are the core of the backend. The UI entry point is `public/app.js`.
