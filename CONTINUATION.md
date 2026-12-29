# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Current state (v0.1 foundation + connection diagnostics + persistent history)

The project is a working single-page chat app backed by a zero-dependency Node HTTP server.

### Completed and verified
- Minimal portable structure (`package.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `src/`, `public/`, `test/`).
- Project identity is **ZenAgentic** everywhere: package name, browser title, header, welcome screen, health endpoint, console log, README and this file.
- TypeScript stack: Node 22.5+ (`node:http`, global `fetch`, `AbortSignal.timeout`, `node:test`, `node:sqlite`). Dev deps only: `typescript`, `@types/node`. Engines field is `>=22.5.0` because of `node:sqlite`.
- Built-in `.env` parser (no dotenv dependency); real environment variables override `.env`.
- Modular provider/backend layer (`src/providers.ts`):
  - `Backend` interface with `chat()` and `check()`; registry via `registerBackend()` / `getBackend()`, keyed by `ProviderKind`.
  - `openai-compatible`: POST `{baseUrl}/chat/completions` with Bearer auth (local Qwen, DeepSeek, OpenAI). Connection check: GET `{baseUrl}/models`.
  - `anthropic`: POST `{baseUrl}/v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01`, system message extraction, max_tokens. Connection check: GET `{baseUrl}/v1/models`.
  - Chat timeout 120 s; connection check timeout 5 s.
  - `chat()` accepts `ChatOptions { maxTokens? }`; inference test uses `maxTokens: 8`.
  - Upstream chat errors surfaced as `ProviderError` (HTTP 502) with status + message.
  - `testProviderConnection()` checks reachability + credentials + model availability against the server's model list (no tokens spent). Returns `ProviderStatus`:
    - `status`: `connected | authenticated | inference-ready | disconnected | error | unconfigured`
    - booleans: `connected`, `authenticated`, `inferenceReady`; `modelAvailable: true | false | null`
    - plus `message`, `checkedAt`, optional `reply`, optional `availableModels`
    - Model availability: configured `provider.model` must appear in `/models` list (case-insensitive; tolerates `openai/` and `models/` prefixes). If the server lists no models, `modelAvailable` is `null` and status is `authenticated` (cannot confirm without inference).
  - `testProviderInference()` sends the minimal prompt `"Reply with the single word: OK"` with `max_tokens: 8`; success → status `inference-ready`, `inferenceReady: true`, `reply`; failure → runs the lighter check and reports `disconnected`/`error` accurately.
- Server (`src/server.ts`):
  - `GET /api/health` → `{ ok: true, name: "ZenAgentic", version: "0.1.0" }`
  - `GET /api/providers` → provider list (never exposes API keys) with id, label, description, kind, model, baseUrl, available, requiresApiKey, apiKeyEnv, hasApiKey.
  - `POST /api/providers/:id/test` and `GET /api/providers/:id/status` → connection check.
  - `POST /api/providers/:id/infer` → minimal inference test (GET returns 405).
  - `GET /api/conversations`, `POST /api/conversations`, `GET /api/conversations/:id`, `DELETE /api/conversations/:id` → persistent history.
  - `POST /api/chat` → optional `conversationId`; successful turns saved atomically, failed turns never saved. Response includes `conversationId` when saving.
  - Static file serving from `public/` with path-traversal guard, 1 MB request body limit.
- Persistent storage (`src/store.ts`): `ConversationStore` on `node:sqlite` (`DatabaseSync`), file `data/zenagentic.db` by default (`DATA_DIR` env var; `data/` is gitignored). Tables `conversations` and `messages`, WAL mode, foreign keys, `appendTurn()` transaction. Cross-platform Termux/Windows/Linux/macOS with zero extra dependencies.
- Browser UI (`public/`), no build step:
  - Title, header and welcome screen say **ZenAgentic**.
  - Provider dropdown lists every provider with its model name; it does not imply a model is available.
  - Status badge: Connected / Authenticated / Inference ready / Disconnected / Error / Not configured / Checking…
  - Checklist clearly separates: Network reachable, Credentials accepted, Model available, Inference verified.
  - Connection panel explains settings in plain language (model server address, model name, API key) and has **Test Connection** and **Test Prompt** buttons.
  - Status is checked automatically on page load and whenever the provider selection changes.
  - Conversation selector, New chat, Delete; most recent conversation loads automatically on startup.
  - Chat history, Enter-to-send, error bubble, dark/light via `prefers-color-scheme`.
- Tests (`npm test`): 21 passing tests covering `.env` parsing, provider availability, config validation, provider request/response shapes, upstream errors, connection checks (authenticated / model missing / error / disconnected / unconfigured, OpenAI-compatible + Anthropic), inference tests (success + failure + unreachable), end-to-end server flow (branding, status endpoints, inference endpoint, persistent conversations, failed turn not saved, validation, traversal protection), and SQLite store (in-memory, disk reopen, rollback).

### Credentials inspection (this milestone)
- Inspected environment and home directories for DeepSeek / OpenAI / Anthropic / Claude / Qwen credentials: **none found**.
  - No `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `CLAUDE_API_KEY` in environment.
  - No `.env` in the project or home directories.
  - Only OpenCode's own runtime service config (`~/.config/opencode/service.json`) exists; per instructions it is **not** reused as a DeepSeek/OpenAI/Anthropic API credential.
- Unauthenticated reachability of DeepSeek was verified: `https://api.deepseek.com/models` returns HTTP 401 without a key, so the network path is fine and an API key is the only missing credential.
- **Real model inference is therefore pending a user-supplied credential** (or a local model server running on port 8080). Code paths are implemented and tested against a local fake OpenAI-compatible upstream, but no real model reply has been obtained yet.

### Verified in this environment (Android Termux, aarch64, Node v26.15.1, npm 11.21.3)
- `npm run typecheck` → clean.
- `npm test` → 21/21 pass.
- Live server smoke checks: UI serves ZenAgentic branding, `/api/providers/local-qwen/test` returns `authenticated` against a fake upstream and `disconnected` when no local server is running; `/api/providers/:id/infer` returns `inference-ready` with a reply against a fake upstream; conversation create/list/load/delete verified with persisted SQLite file.

### Not yet done (intentionally out of scope)
- Connecting a real model (blocked on DeepSeek API key or a running local model server).
- Streaming (SSE) responses.
- Editing connection settings from the browser (currently `.env` only).
- Agent tools / multi-agent orchestration.
- Authentication.

## Key decisions

- **No runtime dependencies** to keep Termux installs small and Windows transfer trivial.
- **Backend registry** in `src/providers.ts` keeps model protocols modular; new providers only need a `ProviderKind`, a `Backend`, and an entry in `buildProviderConfigs()`.
- **node:sqlite** (built into Node 22.5+) for persistence: no native build step, no npm dependency, single-file database that transfers cleanly between Termux and Windows.
- **Connection vs authentication vs inference** are represented separately in `ProviderStatus` and shown separately in the UI; `Test Connection` never spends tokens, `Test Prompt` proves inference.
- Frontend kept as plain ES module JS so there is no bundler to install or maintain.
- Providers identified by stable ids: `local-qwen`, `deepseek`, `openai`, `claude`.
- `ProviderError` carries HTTP status so the server maps config errors (400) vs upstream failures (502).
- `publicProviders()` strips API keys; `hasApiKey` is a boolean only.
- Conversation turns are saved only after the model answers, inside a single SQLite transaction; failed requests leave no partial history.

## Repo / environment facts

- Working dir: `/data/data/com.termux/files/home/projects/ZenAgentic`
- Git branch: `master`
- Commit history:
  1. `Initial AgentFoundry v0.1 foundation` (baseline before rebrand)
  2. `Rebrand to ZenAgentic and add provider connection status`
  3. (this milestone) inference testing + persistent conversation history
- Git user: Matthew Wellings (email placeholder `YOUR_GITHUB_EMAIL`)
- Platform: Termux on Android, Linux kernel 6.17.0-PRoot-Distro aarch64
- Node v26.15.1, npm 11.21.3, bun also installed, git available
- Live dev server: `http://127.0.0.1:3000` (run with `npm start`)

## Next steps (suggested order)

1. **Connect the first real model**: put `DEEPSEEK_API_KEY=...` in `.env` (DeepSeek, cheapest supported cloud option), restart, then click Test Connection and Test Prompt. Alternatively run a local OpenAI-compatible server on `http://127.0.0.1:8080/v1`.
2. Streaming responses (SSE from `/api/chat`; update `public/app.js` to append chunks).
3. Settings UI for base URL / model / API key (store server-side, never return keys).
4. Agent layer: tool definitions, tool-call loop, per-provider tool-call adapters.
5. Multi-agent orchestration on top of the agent layer.
6. Configurable per-provider temperature / max tokens.
7. Windows 11 smoke test (PowerShell: `npm install`, `npm run build`, `npm start`).

## How to resume

```sh
cd ~/projects/ZenAgentic
npm run typecheck  # type check
npm test           # verifies current state (build + 21 tests)
npm start          # serves UI on http://127.0.0.1:3000
```

Read `src/providers.ts`, `src/store.ts` and `src/server.ts` first; they are the core of the backend. The UI entry point is `public/app.js`.
