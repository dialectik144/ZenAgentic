# AgentFoundry — Continuation Notes

Last updated: 2026-12-29

## Current state (v0.1 foundation complete)

The project is a working single-page chat app backed by a zero-dependency Node HTTP server.

Implemented:
- Minimal portable structure (`package.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `src/`, `public/`, `test/`).
- TypeScript stack: Node 20+ (`node:http`, global `fetch`, `AbortSignal.timeout`, `node:test`). Dev deps only: `typescript`, `@types/node`.
- Built-in `.env` parser (no dotenv dependency); real environment variables override `.env`.
- Provider layer (`src/providers.ts`):
  - `openai-compatible`: POST `{baseUrl}/chat/completions` with Bearer auth (local Qwen, DeepSeek, OpenAI).
  - `anthropic`: POST `{baseUrl}/v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01`, system message extraction, max_tokens 1024.
  - 120 s request timeout; upstream errors surfaced as `ProviderError` (HTTP 502) with status + message.
- Server (`src/server.ts`):
  - `GET /api/health`
  - `GET /api/providers` (never exposes API keys)
  - `POST /api/chat` with validation (400 on bad JSON / empty messages / unknown provider / unconfigured provider)
  - Static file serving from `public/` with path-traversal guard, 1 MB request body limit.
- Browser UI (`public/`): provider dropdown (unconfigured providers disabled), chat history, Enter-to-send, error bubble, clear button, dark/light via `prefers-color-scheme`. No frontend build step.
- Tests (`npm test`): 10 passing tests covering `.env` parsing, provider availability, config validation, both provider request/response shapes, upstream errors, end-to-end server flow with a fake upstream, validation errors, static serving and traversal protection.

Verified in this environment (Android Termux, aarch64, Node v26.15.1, npm 11.21.3):
- `npm install --no-audit --no-fund` → 4 packages, ~8 s.
- `npm test` → 10/10 pass.
- Manual smoke run on port 3210: health/providers/static OK; chat with no local model correctly returns `{"error":"Provider request failed: fetch failed"}`.

Not yet done (intentionally out of scope for v0.1):
- Streaming (SSE) responses.
- Persistence (conversations, settings UI).
- Agent tools / multi-agent orchestration.
- Authentication.
- Config UI for providers (currently `.env` only).

## Key decisions

- **No runtime dependencies** to keep Termux installs small and Windows transfer trivial.
- **Single `POST /api/chat` JSON endpoint** first; streaming can be added without changing config/provider abstractions.
- Frontend kept as plain ES module JS so there is no bundler to install or maintain.
- Providers identified by stable ids: `local-qwen`, `deepseek`, `openai`, `claude`.
- `ProviderError` carries HTTP status so the server maps config errors (400) vs upstream failures (502).

## Repo / environment facts

- Working dir: `/data/data/com.termux/files/home/projects/ZenAgentic`
- Git branch: `master` (no commits made yet as of this writing — initial commit pending)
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
npm test          # verifies current state (build + 10 tests)
npm start        # serves UI on http://127.0.0.1:3000
```

Read `src/providers.ts` and `src/server.ts` first; they are the core of the backend. The UI entry point is `public/app.js`.
