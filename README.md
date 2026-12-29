# ZenAgentic

Lightweight, local-first AI **Mission Control** workspace. Runs on Node.js with a polished dark browser dashboard and supports multiple model backends through a modular, configurable provider layer:

- **Local Qwen** (any OpenAI-compatible server: llama.cpp, Ollama, LM Studio, vLLM) — for local abliterated Qwen models
- **DeepSeek** (OpenAI-compatible cloud API) — can point at a cloud-hosted abliterated DeepSeek endpoint via `DEEPSEEK_BASE_URL`
- **OpenAI** (optional)
- **Claude / Anthropic** (optional, Messages API)

Current phase: Mission Control UI + persistent workspace. Multi-agent orchestration, agent execution and memory graphs are intentionally not implemented yet.

## Requirements

- Node.js **22.5+** (tested on Node 26.15.1, Android Termux aarch64). Required for the built-in `node:sqlite` module.
- npm
- No Docker, no paid services required, no database server, no external runtime dependencies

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

To expose it to another device on the same Wi-Fi, set `HOST=0.0.0.0` in `.env` (there is no authentication yet — trusted networks only).

Keep it running while Termux is backgrounded:

```sh
termux-wake-lock
npm start
# Ctrl+C to stop, then: termux-wake-unlock
```

### Windows 11

Copy the project folder (excluding `node_modules/`, `dist/` and `data/`), install Node.js LTS (22.5+), then in PowerShell:

```powershell
npm install
npm run build
npm start
```

All scripts are cross-platform; `.env` loading is built in.

## Mission Control interface

Responsive dark dashboard (near-black with purple/blue accents, glass-like cards, compact sidebar). Mobile uses a slide-out sidebar with a menu button; desktop uses a fixed sidebar. Navigation:

1. **Dashboard** — provider switch, live provider status, real workspace statistics, recent conversations/tasks/projects/errors, usage by model.
2. **Chat** — the chat UI with provider selection, connection diagnostics, Test Connection / Test Prompt, and saved conversations.
3. **Projects** — create/rename/delete projects with descriptions, create tasks, assign tasks to projects/agents, move tasks through the lifecycle, view task history.
4. **Agents** — configure the four roles (Planner, Builder, Researcher, Reviewer): create, view, edit, delete; shows the provider and model each agent would use. **Agent execution is not implemented yet.**
5. **Memory** — saved notes and project-specific knowledge, searchable by text/tag, with tags, source metadata, project link, edit and delete.
6. **Inbox** — real application notifications: approval requests (task moved to REVIEW), task completion/failure, model errors, and system notices (e.g. backup downloaded); mark read / mark all read / delete.
7. **Settings** — read-only provider summary (never secrets), storage/export/backup, usage and estimated cost, recent errors, app info.

There is intentionally no "Prompt Studio".

## Dashboard and model source switch

The Dashboard shows only real data from the local database — no invented statistics or fake activity.

- **Local / Cloud switch** changes the selected provider category and lists providers in that category with their live status:
  - **Local** — `local-qwen` (your machine/LAN, no API key).
  - **Cloud** — `deepseek`, `openai`, `claude` (require API keys in `.env`).
- Selecting a provider never implies it is available. Each provider's live status is checked via the server.
- **Test Connection** checks network reachability, credentials and whether the configured model is listed. It does not spend tokens.
- **Test Prompt** sends a tiny real prompt (`"Reply with the single word: OK"`, max 8 tokens) and verifies an actual reply.
- States are reported separately: **Connected**, **Authenticated**, **Inference ready**, **Disconnected**, **Error**, **Not configured**, plus a checklist:
  - Network reachable
  - Credentials accepted
  - Model available (configured model found in `/models`)
  - Inference verified

## Persistent storage

Built on Node's built-in `node:sqlite` (`DatabaseSync`) — no native build step, no npm dependency, single file, cross-platform (Termux, Windows 11, Linux, macOS).

- Default database: `data/zenagentic.db` (gitignored). Change the folder with `DATA_DIR` in `.env`.
- Stored:
  - Conversation sessions and messages (with provider/model per assistant message)
  - Project metadata (name, description, timestamps)
  - Agent definitions and permissions (4 default roles seeded on first run)
  - Tasks, status, project/agent assignment and task history events
  - Memory notes (title, content, tags, source, optional project)
  - Inbox notifications (task completed/failed, approval, error, system)
  - Provider configurations **excluding secrets** (id, label, kind, baseUrl, model, requiresApiKey, enabled)
  - Usage events (provider, model, source, prompt/completion/total tokens, optional estimated USD cost)
  - Error records (provider, HTTP status, sanitized message)
- Backup/export in Settings:
  - **Export JSON** → `GET /api/export` (human-readable snapshot, no secrets)
  - **Download SQLite backup** → `GET /api/backup` (consistent `VACUUM INTO` snapshot)
- Restore/import is not implemented yet; backups are plain files you can keep or replace `data/zenagentic.db` with while the server is stopped.

## Projects, tasks and agents

Task lifecycle (enforced by the server):

```
PENDING → ACTIVE → REVIEW → COMPLETED
                     ↘ COMPLETED
   ↘ FAILED (any non-completed state can be retried)
```

Allowed transitions: `PENDING→ACTIVE|FAILED`, `ACTIVE→REVIEW|PENDING|FAILED`, `REVIEW→COMPLETED|ACTIVE|FAILED`, `COMPLETED→ACTIVE`, `FAILED→ACTIVE|PENDING`. Every status change is recorded in the task's history. Automatic delegation is not implemented.

Agents are stored definitions and permissions for future orchestration:

- Planner: breaks objectives into tasks
- Builder: implements approved changes
- Researcher: investigates files and documentation
- Reviewer: checks work and identifies problems

Each agent stores a provider and optional model override; the UI displays the effective model (provider default or override). **No agent can execute commands or modify files yet.**

## Configuration

Copy `.env.example` to `.env` and edit. Environment variables override `.env`. API keys are never sent to the browser.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Listen address |
| `PORT` | `3000` | Listen port |
| `DEFAULT_PROVIDER` | `local-qwen` | Provider selected by default |
| `DATA_DIR` | `./data` | Folder for the SQLite database |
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
| `MODEL_PRICING` | *(empty)* | Optional JSON USD per 1M tokens for estimated cost, e.g. `{"deepseek-chat":{"inputPer1M":0.27,"outputPer1M":1.10}}` (example only; check current prices) |

## Connecting a real model

No real model is connected in the current workspace yet: no DeepSeek/OpenAI/Anthropic credentials exist in this environment and no local model server is running. OpenCode's own runtime credentials are deliberately not reused.

- **Cheapest cloud option:** DeepSeek. Create an API key with DeepSeek and put it in `.env`:
  ```dotenv
  DEEPSEEK_API_KEY=sk-your-key-here
  DEEPSEEK_BASE_URL=https://api.deepseek.com
  DEEPSEEK_MODEL=deepseek-chat
  ```
  Restart `npm start`, select **DeepSeek**, click **Test Connection**, then **Test Prompt**.
- **Free local option:** start an OpenAI-compatible server, e.g.:
  ```sh
  llama-server -m qwen2.5-7b-instruct-abliterated.gguf --host 127.0.0.1 --port 8080
  ```
  ```dotenv
  LOCAL_BASE_URL=http://127.0.0.1:8080/v1
  LOCAL_MODEL=qwen2.5-7b-instruct
  ```
  Ollama works too: `LOCAL_BASE_URL=http://127.0.0.1:11434/v1`, `LOCAL_MODEL=qwen2.5:7b`.

## Development

```sh
npm run build      # compile TypeScript to dist/
npm run typecheck  # type-check only
npm test           # build + run node:test suite (24 tests)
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
| `GET` | `/api/health` | `{ ok, name: "ZenAgentic", version }` |
| `GET` | `/api/providers` | Provider list without secrets + default |
| `POST`/`GET` | `/api/providers/status` | Live connection check for all providers |
| `GET` | `/api/providers/:id/status` | Live connection check (same as `POST .../test`) |
| `POST` | `/api/providers/:id/test` | Reachability + credentials + model availability (no tokens) |
| `POST` | `/api/providers/:id/infer` | Minimal real prompt → `inference-ready` on success |
| `GET` | `/api/dashboard` | Aggregated counts, recent items, usage, errors, providers |
| `GET`/`POST` | `/api/projects` | List / create projects |
| `GET`/`PATCH`/`DELETE` | `/api/projects/:id` | View / rename / delete a project (deleting cascades its tasks) |
| `GET`/`POST` | `/api/tasks` | List (`?projectId=&status=`) / create tasks |
| `GET`/`PATCH`/`DELETE` | `/api/tasks/:id` | View with history / update (incl. status transitions) / delete |
| `GET`/`POST` | `/api/agents` | List / create agent definitions |
| `GET`/`PATCH`/`DELETE` | `/api/agents/:id` | View / edit / delete an agent |
| `GET`/`POST` | `/api/memories` | Search (`?q=&tag=&projectId=`) / create memory notes |
| `GET`/`PATCH`/`DELETE` | `/api/memories/:id` | View / edit / delete a memory note |
| `GET` | `/api/inbox` | Notifications + unread count |
| `PATCH`/`DELETE` | `/api/inbox/:id` | Mark read (`{read:true}`) / delete |
| `POST` | `/api/inbox/read-all` | Mark all notifications read |
| `GET` | `/api/usage` | Token usage, per-model breakdown, estimated cost if pricing configured |
| `GET` | `/api/errors` | Error records + count |
| `GET` | `/api/export` | Download JSON export (no secrets) |
| `GET` | `/api/backup` | Download SQLite database snapshot |
| `GET`/`POST` | `/api/conversations` | List / create conversations |
| `GET`/`DELETE` | `/api/conversations/:id` | Load / delete a conversation |
| `POST` | `/api/chat` | `{ provider?, messages, conversationId? }` → `{ provider, model, reply, usage?, conversationId? }` |

Static files are served from `public/`.

## Project structure

```
ZenAgentic/
├── public/            # Mission Control UI (plain HTML/CSS/ES module, no build step)
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── src/
│   ├── types.ts      # Shared types, ProviderError, ProviderStatus
│   ├── config.ts     # .env loader + provider definitions
│   ├── pricing.ts    # Optional MODEL_PRICING parser + cost estimator
│   ├── providers.ts  # Backend registry + OpenAI-compatible/Anthropic clients
│   ├── store.ts      # SQLite workspace persistence (node:sqlite)
│   └── server.ts     # HTTP server, static files, JSON API
├── test/
│   ├── config.test.ts
│   ├── providers.test.ts
│   ├── server.test.ts
│   ├── store.test.ts
│   └── workspace.test.ts
├── .env.example
├── tsconfig.json
├── package.json
├── README.md
└── CONTINUATION.md
```

## Adding a future model backend

Provider definitions live in `src/config.ts` (`buildProviderConfigs`). Protocol logic lives in `src/providers.ts` behind a `Backend` interface (`chat` + `check`) registered with `registerBackend({ kind, chat, check })`. To add a new API shape, add a kind to `ProviderKind` in `src/types.ts`, implement the two methods, and register it. The server and UI work from provider configs, so no UI changes are needed.

## Known limitations / not yet implemented

- **No real model connected yet** (needs a DeepSeek API key or a local model server).
- **Agent execution is not implemented** — agents are stored definitions only; no autonomous execution, no terminal command execution from the browser, no automatic delegation.
- No multi-agent orchestration yet.
- No streaming responses (single JSON reply per request).
- No authentication on the local server; bind to `127.0.0.1` outside trusted networks.
- Provider settings are edited in `.env`; no browser settings editor yet.
- No memory graph visualization.
- No restore/import UI for backups (files can be replaced manually while stopped).
- The responsive layout is implemented with CSS breakpoints but has not been visually tested in a real mobile/desktop browser in this environment (no headless browser installed).

See [CONTINUATION.md](CONTINUATION.md) for the current state and next steps.
