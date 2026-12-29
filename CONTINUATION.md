# ZenAgentic — Continuation Notes

Last updated: 2026-12-29

## Verified current state

- **Branch:** `master`
- **Latest code commit:** `460df23` (`Add Windows readiness docs, local-only guards and inference benchmark framework`)
- **Previous commits:** `24485ee` (unified Mission Control notes), `51462d2` (unified Mission Control views, dashboard, relationship graph), `992325e`, `ec98d6f` (integration registry, agent profiles, controlled multi-agent orchestration), `070988a` (last pushed commit)
- **Remote:** `origin` = `https://github.com/dialectik144/ZenAgentic.git`; local is **ahead of `origin/master` by 5 commits**; **nothing new pushed** (approval required).
- **Working tree:** clean after the final continuation commit.
- **Running process:** older ZenAgentic build still running on `http://127.0.0.1:3000` (left untouched). Latest build is in `dist/` and activates on next `npm start`.

## Actual validation results (this environment)

- Environment: Android Termux (Ubuntu 26.04 proot), aarch64, Node v26.15.1, npm 11.21.3.
- `npm run typecheck` → exit 0
- `npm test` → **58 tests, 58 pass, 0 fail**
  - Previous 53 tests preserved and passing
  - New `test/benchmark.test.ts` (5 tests): deterministic benchmark measurements; non-streaming fallback/TTFT unavailable; timeout bound; loopback guard and scoring; local-only/privacy chat blocking + task flag inheritance.
  - `test/multi-agent.test.ts` extended: local-only delegated task is blocked before any OpenCode session is created.
- `npm run build` → exit 0
- `npm run benchmark -- --help` → exit 0, usage printed.
- `node --check public/app.js` → OK; 178 referenced DOM ids present.
- Secret scan: 46 files scanned; only documented placeholder `sk-your-key-here` in CONTINUATION.md; no real secrets.
- Temp-server/CLI smoke checks (disposable data, cleaned up):
  - `/api/health` healthy on temp server; main server `http://127.0.0.1:3000/api/health` remained healthy.
  - Benchmark CLI against a deterministic fake OpenAI-compatible fixture produced a valid report with all 4 fixed tasks passing, loadMs=94, avgLatencyMs=8, avgTTFT=8, avgTok/s=285.71, peakMemoryMb=null (no `--pid`), clientCpuMs=194.98, energyAvailable=false, unavailable list explicit. **These are fixture timings, not model benchmarks.**

## Windows compatibility status

- **Prepared but not physically validated.**
- Code uses Node.js built-ins only; `node:path` everywhere; platform detection and OpenCode state-dir discovery isolated in `src/platform.ts` (including `%LOCALAPPDATA%\opencode\state`, `%LOCALAPPDATA%\opencode`, `%APPDATA%\opencode`, `%USERPROFILE%\.local\state\opencode`); SQLite single-file persistence via `node:sqlite`; `VACUUM INTO` backups; `npm test` uses `node --test dist/test` (no shell glob).
- CI workflow `.github/workflows/ci.yml` runs typecheck, tests and build on Ubuntu + Windows with Node 22/24/26. It has **not executed** because the new commits are not pushed. Physical Windows 11 execution is **unverified** and must not be claimed until tested.

## Migration readiness

- `docs/SETUP.md` contains the reproducible Android/Termux → Windows 11 procedure: Git bundle/clone with history, Node >=22.13.0, `npm ci`, JSON export/restore and offline SQLite backup/restore, credential reconfiguration via `.env`, OpenCode integration discovery, startup and health validation.
- `docs/LOCAL_INFERENCE.md` adds the Windows hardware plan, local inference endpoints, local-only safety and benchmark usage.
- Model/provider/runtime/tool/verification configuration (non-secret) is included in JSON export/restore; credentials remain outside source control (`.env`, service files, tokens are gitignored and never exported).

## Local inference integration status

- **Ollama:** built-in provider `ollama` (`http://127.0.0.1:11434/v1`, default `qwen2.5:7b`, no API key by default).
- **llama.cpp-compatible / generic OpenAI-compatible local endpoints:** `local-qwen` (`http://127.0.0.1:8080/v1`) or custom provider.
- **Future remote GPU:** custom OpenAI-compatible provider + `self-hosted-gpu`/`lan` runtime, optional `apiKeyEnv`; no infrastructure provisioned.
- **Local-only enforcement (tested):**
  - `POST /api/chat` supports `localOnly` / `privacyRestricted`; cloud providers are rejected with HTTP 400 before any outbound request.
  - Routing `local_only` / `privacy_restricted` strategies exclude remote providers and remote fallbacks.
  - Tasks support `localOnly` / `privacyRestricted` (inherited by children); `executeTaskNode` blocks remote/cloud OpenCode models before creating a session.
- **Readiness/missing endpoints:** provider checks (`GET /models` or `/v1/models`, no inference charge), model checks, `disconnected`/`error`/`unconfigured` states, benchmark loopback guard.
- **Existing real OpenCode evidence preserved:** OpenCode v2.7.0 on `127.0.0.1:49374`, free model; single-session harness and 3-agent Lead→Coder→Reviewer workflow verified live; user active session preserved.
- **No large model was downloaded and no inference engine was installed.**

## Hardware limitations (Dell Latitude 5421, Windows 11, i5-11500H, 16 GB RAM, 256 GB SSD, integrated graphics)

- CPU-only generation is much slower than GPU; throughput, latency and thermal throttling must be measured, not assumed. No numbers are presented as measured.
- Weight-size arithmetic: 7B Q4 ≈ 4–5 GB, 14B Q4 ≈ 8–10 GB, 3–4B Q4 ≈ 2–3 GB, 1.5B ≈ 1 GB, plus KV cache and Windows/browser overhead. 7B–8B Q4_K_M is the practical single-model class for 16 GB; 14B is tight; 30B+ Q4 is not suitable.
- Use one inference at a time (`maxParallelSessions: 1`, benchmark `--concurrency 1`); concurrent inference contends for memory bandwidth/RAM.
- Long context increases RAM and slows prompt processing. Storage: each quantised model is several GB on a 256 GB SSD. Battery life and sustained CPU load/heat are significant.
- Lightweight candidate classes for future authorised testing: 7B–14B code-instruct coders (Q4_K_M), 3B–8B general instruct (Q4_K_M), 1.5B–4B specialised task models (Q4_K_M). None downloaded.

## Benchmark framework (implemented)

- Files: `src/benchmark.ts`, `src/benchmark-cli.ts`, `benchmarks/eval-tasks.json`; run with `npm run benchmark -- --base-url <url> --model <id> [options]`.
- Measures: warm-up/load time (`loadMs`), streaming time-to-first-token (`ttftMs`), per-task latency/completion time, tokens/sec from reported completion tokens, prompt/output tokens, output-quality score on fixed tasks, peak target memory (`/proc/<pid>` `VmHWM` when `--pid` is given on Linux/Termux), benchmark client RSS/CPU, server CPU where `/proc` is available, and energy (`energyAvailable: false`, always unavailable/not estimated).
- Records hardware/OS/Node version, CPU model/count, RAM, runtime label, base URL, model id/version/quantisation, max tokens, temperature, timeout, concurrency and task count.
- Report JSON defaults to `benchmarks/results/zenagentic-benchmark-<timestamp>.json` (gitignored) or `--out <path>`; each item can be `null` with an `unavailable` reason list.
- **Current benchmark results:** no real local model benchmark has been run because no local model server/model is available. Fixture test output is test-only. Physical Windows benchmarking is pending.

## Remaining blockers / limitations

- No Windows 11 hardware or CI run yet; Windows runtime compatibility remains unverified.
- No local inference server/model configured in this workspace; real local benchmark numbers unavailable.
- Verification execution (`POST /api/verify`) remains unimplemented (policies/consent only).
- MCP/plugin/local-executable runtime execution remains unimplemented (registry/discovery/test only).
- External calendar integrations remain unimplemented (Calendar shows real task activity dates).
- Full interrupted-task recovery UI and routing-rule-driven automatic dispatch remain planned.
- Live cloud Chat inference blocked on user API key; Coding Agent live path uses authenticated OpenCode free model.
- Visual browser testing unavailable (no headless browser).

## Exact next implementation task

On physical Windows 11 (Dell Latitude 5421), run the migration steps in `docs/SETUP.md`, `npm run typecheck`, `npm test`, `npm run build`, start the server and verify `/api/health` + UI/OpenCode discovery; then start an already-installed local Ollama/llama.cpp model and run `npm run benchmark -- --base-url ... --model ... --pid ...` to obtain real measurements. In parallel, implement milestone 4 (`POST /api/verify`, optional writer–checker verification) using `verification_policies`, model registry and `selectMemoryContext`. Push local commits only after explicit approval.
