# ZenAgentic

Lightweight, local-first AI agent workshop. Runs on Node.js with a browser UI and supports multiple model backends through a modular, configurable provider layer:

- **Local Qwen** (any OpenAI-compatible server: llama.cpp, Ollama, LM Studio, vLLM) — ideal for local abliterated Qwen models
- **DeepSeek** (OpenAI-compatible cloud API) — can point at a cloud-hosted abliterated DeepSeek endpoint via `DEEPSEEK_BASE_URL`
- **OpenAI** (optional)
- **Claude / Anthropic** (optional, Messages API)

This is the v0.1 foundation: one chat page, one server, configurable providers, live connection checks, inference testing and persistent conversation history. No multi-agent system yet.

## Requirements

- Node.js **22.5+** (tested on Node 26.15.1, Android Termux aarch64). Node 22.5+ is required for the built-in `node:sqlite` module used for conversation storage.
- npm
- No Docker, no paid services required, no database server, no external dependencies

Runtime dependencies: **none**. Only dev dependencies are `typescript` and `@types/node`.

## Quick start (Termux on Android)

```sh
pkg update
pkg install nodejs-lts git        # if not already installed
cd ~/projects/ZenAgentic
npm install --no-audit --no-fund
cp .env.example .env              # optional; defaults work without it
npm run build
npm start
```

Then open `http://127.0.0.1:3000` in the phone browser.

If you want to reach it from another device on the same Wi-Fi, set `HOST=0.0.0.0` in `.env` (the server has no authentication, so only do this on a trusted network).

To keep the server running while Termux is in the background:

```sh
termux-wake-lock
npm start
# stop with Ctrl+C, then: termux-wake-unlock
```

## Connecting a real model

ZenAgentic never assumes a model is available just because you selected a provider. Connection states are reported separately:

1. **Network reachable** — the model server address answers over the network.
2. **Credentials accepted (authenticated)** — the server accepts your API key / needs none for local servers.
3. **Model available** — the configured model name is listed by the server's `/models` endpoint.
4. **Inference ready** — a tiny real prompt ("Reply with the single word: OK") returned an actual reply.

The UI shows a badge (**Connected** / **Authenticated** / **Inference ready** / **Disconnected** / **Error** / **Not configured**), a checklist for each step, and two buttons:

- **Test Connection** — checks steps 1–3. Makes no chat completion and spends no tokens.
- **Test Prompt** — checks step 4. Sends a minimal prompt (max 8 output tokens) and displays the model's reply.

### Simplest inexpensive cloud connection: DeepSeek

DeepSeek is the cheapest of the supported cloud providers and uses the same OpenAI-compatible adapter as local Qwen.

Credential requirement: a DeepSeek API key from the DeepSeek developer platform. The key is a secret; put it in `.env` and never commit `.env` (it is gitignored):

```dotenv
DEEPSEEK_API_KEY=sk-your-key-here
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-chat
```

Then restart `npm start`, select **DeepSeek**, click **Test Connection**, then **Test Prompt**. You can also point `DEEPSEEK_BASE_URL` at any cloud-hosted abliterated DeepSeek endpoint that exposes the OpenAI-compatible API.

Note: OpenCode's own credentials/config are not reused as DeepSeek/OpenAI/Anthropic API keys.

### Local Qwen (no API key, no cost)

```sh
llama-server -m qwen2.5-7b-instruct-abliterated.gguf --host 127.0.0.1 --port 8080
```

```dotenv
LOCAL_BASE_URL=http://127.0.0.1:8080/v1
LOCAL_MODEL=qwen2.5-7b-instruct
```

If the model server runs on another machine (e.g. your Windows 11 laptop), point `LOCAL_BASE_URL` at its LAN address, e.g. `http://192.168.1.20:8080/v1`.

### Aggregator-style servers

Ollama:

```sh
ollama serve
ollama pull qwen2.5:7b
```

```dotenv
LOCAL_BASE_URL=http://127.0.0.1:11434/v1
LOCAL_MODEL=qwen2.5:7b
```

## Persistent conversation history

Conversations are stored locally in SQLite using Node's built-in `node:sqlite` module (no external package, works on Termux, Windows, macOS and Linux):

- Database file: `data/zenagentic.db` (configurable with `DATA_DIR`; `data/` is gitignored).
- Tables: `conversations` and `messages`.
- The browser automatically loads the most recent conversation on startup, lets you switch conversations, start a new chat, and delete a conversation.
- Only successful turns (user message + assistant reply) are saved; a failed request does not leave partial history.
- API keys are never stored in the database.

## Configuration

Copy `.env.example` to `.env` and edit. Environment variables override `.env`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address |
| `PORT` | `3000` | Listen port |
| `DEFAULT_PROVIDER` | `local-qwen` | Provider selected by default |
| `DATA_DIR` | `./data` | Directory for the SQLite conversation database |
| `LOCAL_BASE_URL` | `http://127.0.0.1:8080/v1` | OpenAI-compatible local server |
| `LOCAL_MODEL` | `qwen2.5-7b-instruct` | Local model name |
| `LOCAL_API_KEY` | `not-needed` | Local API key (most local servers ignore it) |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek base URL |
| `DEEPSEEK_MODEL` | `deepseek-chat` | DeepSeek model |
| `DEEPSEEK_API_KEY` | *(empty)* | Required to enable DeepSeek |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI base URL |
| `OPENAI_MODEL` | `gpt-4o-mini` | OpenAI model |
| `OPENAI_API_KEY` | *(empty)* | Required to enable OpenAI |
| `CLAUDE_BASE_URL` | `https://api.anthropic.com` | Anthropic base URL |
| `CLAUDE_MODEL` | `claude-3-5-haiku-latest` | Claude model |
| `CLAUDE_API_KEY` | *(empty)* | Required to enable Claude |

Cloud providers without an API key show as **Not configured** in the UI. API keys never reach the browser.

## Development

```sh
npm run build      # compile TypeScript to dist/
npm run typecheck  # type-check only
npm test           # build + run node:test suite (21 tests)
npm run dev        # build + start
```

Watch mode (optional, two terminals):

```sh
npx tsc -p tsconfig.json --watch
node --watch dist/src/server.js
```

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok, name, version }` |
| `GET` | `/api/providers` | Provider list (no secrets) + default |
| `GET` | `/api/providers/:id/status` | Live connection check (same as `POST .../test`) |
| `POST` | `/api/providers/:id/test` | Checks reachability, credentials and model availability → `{ id, status, connected, authenticated, modelAvailable, inferenceReady, message, checkedAt }` |
| `POST` | `/api/providers/:id/infer` | Sends a minimal prompt and verifies a real reply → same shape plus `reply`; status `inference-ready` on success |
| `GET` | `/api/conversations` | List saved conversations (most recent first) |
| `POST` | `/api/conversations` | Create a conversation (`{ title? }`) |
| `GET` | `/api/conversations/:id` | Load one conversation with its messages |
| `DELETE` | `/api/conversations/:id` | Delete a conversation |
| `POST` | `/api/chat` | `{ provider?, messages, conversationId? }` → `{ provider, model, reply, conversationId? }`. With `conversationId`, the successful turn is saved. |

Static files are served from `public/`.

## Project structure

```
ZenAgentic/
├── public/            # Browser UI (plain HTML/CSS/ES module, no build step)
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── src/
│   ├── types.ts      # Shared types, ProviderError, ProviderStatus
│   ├── config.ts     # .env loader + provider definitions
│   ├── providers.ts  # Backend registry + OpenAI-compatible/Anthropic clients
│   ├── store.ts      # SQLite conversation persistence (node:sqlite)
│   └── server.ts     # HTTP server, static files, JSON API
├── test/
│   ├── config.test.ts
│   ├── providers.test.ts
│   ├── server.test.ts
│   └── store.test.ts
├── .env.example
├── tsconfig.json
├── package.json
├── README.md
└── CONTINUATION.md
```

## Adding a future model backend

Provider definitions live in `src/config.ts` (`buildProviderConfigs`). Protocol logic lives in `src/providers.ts` behind a `Backend` interface (`chat` + `check`) registered with `registerBackend({ kind, chat, check })`. To add a new API shape, add a kind to `ProviderKind` in `src/types.ts`, implement the two methods, and register it. No server or UI changes are required as long as the provider is added to `buildProviderConfigs` and `publicProviders` includes it.

## Transferring to Windows 11

Copy the project folder (excluding `node_modules/`, `dist/` and `data/`), install Node.js LTS (22.5+), then run `npm install`, `npm run build`, `npm start` in PowerShell. All scripts are cross-platform; `.env` loading is built in (no shell-specific `export` needed). Set `LOCAL_BASE_URL` to your local model server (e.g. LM Studio, Ollama, llama.cpp).

## Limitations (v0.1)

- No streaming responses yet (single JSON reply per request).
- No authentication; bind to `127.0.0.1` outside trusted networks.
- Connection settings are edited in `.env`, not in the browser UI.
- No multi-agent orchestration or tools yet.

See [CONTINUATION.md](CONTINUATION.md) for the current state and next steps.
