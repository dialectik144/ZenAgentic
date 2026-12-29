# AgentFoundry

Lightweight, local-first AI agent workshop. Runs on Node.js with a browser UI and supports multiple model backends through a single configurable provider layer:

- **Local Qwen** (any OpenAI-compatible server: llama.cpp, Ollama, LM Studio, vLLM)
- **DeepSeek** (OpenAI-compatible cloud API)
- **OpenAI** (optional)
- **Claude / Anthropic** (optional, Messages API)

This is the v0.1 foundation: one chat page, one server, configurable providers. No multi-agent system yet.

## Requirements

- Node.js 20+ (tested on Node 26.15.1, Android Termux aarch64)
- npm
- No Docker, no paid services, no database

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

## Configuration

Copy `.env.example` to `.env` and edit. Environment variables override `.env`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address |
| `PORT` | `3000` | Listen port |
| `DEFAULT_PROVIDER` | `local-qwen` | Provider selected by default |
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

Cloud providers without an API key appear disabled in the UI. API keys never reach the browser.

### Example: local abliterated Qwen with llama.cpp

On a machine that runs the model:

```sh
llama-server -m qwen2.5-7b-instruct-abliterated.gguf --host 127.0.0.1 --port 8080
```

Then in `.env`:

```dotenv
LOCAL_BASE_URL=http://127.0.0.1:8080/v1
LOCAL_MODEL=qwen2.5-7b-instruct
```

If the model server runs on another machine (e.g. your Windows 11 laptop), point `LOCAL_BASE_URL` at its LAN address, e.g. `http://192.168.1.20:8080/v1`.

### Example: Ollama

```sh
ollama serve
ollama pull qwen2.5:7b
```

```dotenv
LOCAL_BASE_URL=http://127.0.0.1:11434/v1
LOCAL_MODEL=qwen2.5:7b
```

## Development

```sh
npm run build      # compile TypeScript to dist/
npm run typecheck  # type-check only
npm test           # build + run node:test suite (10 tests)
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
| `GET` | `/api/providers` | Available providers (no secrets) + default |
| `POST` | `/api/chat` | `{ provider?, messages: [{role, content}] }` → `{ provider, model, reply }` |

Static files are served from `public/`.

## Project structure

```
AgentFoundry/
├── public/            # Browser UI (plain HTML/CSS/ES module, no build step)
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── src/
│   ├── types.ts      # Shared types + ProviderError
│   ├── config.ts     # .env loader + provider config
│   ├── providers.ts  # OpenAI-compatible + Anthropic clients
│   └── server.ts     # HTTP server, static files, JSON API
├── test/
│   ├── config.test.ts
│   ├── providers.test.ts
│   └── server.test.ts
├── .env.example
├── tsconfig.json
├── package.json
├── README.md
└── CONTINUATION.md
```

## Transferring to Windows 11

Copy the project folder (excluding `node_modules/` and `dist/`), install Node.js LTS, then run `npm install`, `npm run build`, `npm start` in PowerShell. All scripts are cross-platform; `.env` loading is built in (no shell-specific `export` needed). Set `LOCAL_BASE_URL` to your local model server (e.g. LM Studio, Ollama, llama.cpp).

## Limitations (v0.1)

- No streaming responses yet (single JSON reply per request).
- No authentication; bind to `127.0.0.1` outside trusted networks.
- Conversation history lives in browser memory only (cleared on refresh).
- No multi-agent orchestration, tools, or persistence yet.

See [CONTINUATION.md](CONTINUATION.md) for the current state and next steps.
