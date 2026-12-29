# ZenAgentic — Windows Readiness and Local Inference

This document covers the Windows 11 target, local inference integration, hardware-aware planning and the benchmark framework.

## Target hardware and current environment

**Target laptop (not available for testing yet):** Dell Latitude 5421, Windows 11, Intel Core i5-11500H, 16 GB upgradeable RAM, 256 GB SSD, integrated graphics.

**Current development environment:** Motorola Edge 60 Fusion (12 GB RAM), Android Termux + Ubuntu proot, Node v26.15.1, existing authenticated OpenCode v2.7.0. The Android environment remains the validated environment; physical Windows execution and benchmarking are pending.

## Windows compatibility status

- **Supported runtime:** Node.js >= 22.13.0 (built-in `node:sqlite`, `node:http`, `fetch`, `node:test`). No runtime npm dependencies; dev dependencies are `typescript` and `@types/node` only.
- **Portable code:** `node:path` everywhere, OS-specific detection and OpenCode state-directory candidates isolated in `src/platform.ts` (`%LOCALAPPDATA%\opencode\state`, `%LOCALAPPDATA%\opencode`, `%APPDATA%\opencode`, `%USERPROFILE%\.local\state\opencode`), SQLite single-file storage, `VACUUM INTO` backups, HTTP security in `src/security.ts`, no child-process execution in application code.
- **Cross-platform test script:** `npm test` runs `npm run build && node scripts/run-tests.mjs`, which enumerates compiled tests explicitly (no directory discovery, no shell glob) for Node 22/24/26 on Windows and Ubuntu.
- **CI:** `.github/workflows/ci.yml` is configured for Ubuntu and Windows with Node 22, 24 and 26 (only run so far: 52520150723 on `070988a`, failed 5/6 jobs — see SETUP.md).
- **Not yet verified:** physical Windows 11 runtime behavior. CI has not passed yet; newer fixes are unpushed (push requires approval). Do not claim Windows compatibility until CI and/or physical Windows testing passes. See [SETUP.md](SETUP.md) for the migration procedure.

## Local inference integration (implemented)

ZenAgentic reuses the same modular provider adapter (`src/providers.ts`) and model/routing registry for local inference:

| Endpoint type | How to configure | Notes |
| --- | --- | --- |
| **Ollama** | Built-in provider `ollama`; `OLLAMA_BASE_URL` default `http://127.0.0.1:11434/v1`, `OLLAMA_MODEL` default `qwen2.5:7b` | OpenAI-compatible endpoint, no API key by default |
| **llama.cpp-compatible server** | Built-in `local-qwen` or custom OpenAI-compatible provider; default `LOCAL_BASE_URL=http://127.0.0.1:8080/v1` | OpenAI-compatible `/chat/completions`; check uses `/models` |
| **Any OpenAI-compatible local endpoint** (LM Studio, vLLM, etc.) | Custom provider in Models view or `LOCAL_*` env | Base URL + model id, optional API key env name |
| **Future remote GPU / self-hosted endpoint** | Custom provider (`openai-compatible`) + runtime kind `self-hosted-gpu` or `lan`; credentials via `apiKeyEnv` | No infrastructure is provisioned by ZenAgentic |

**Readiness and safety**
- Provider checks use `GET {baseUrl}/models` (or `/v1/models` for Anthropic) and never send an inference prompt or incur token charges. States are reported separately: `connected`, `authenticated`, `inference-ready`, `disconnected`, `error`, `unconfigured`.
- Model profiles can declare `supportsTools`, `supportsStructuredOutput` and `contextLimit`; unknown stays `null` and is never assumed true.
- **Local-only / privacy-restricted execution is explicit and enforced:**
  - `/api/chat` accepts `localOnly: true` and/or `privacyRestricted: true`; a cloud provider is rejected with HTTP 400 before any request is sent (`Blocked: local-only task cannot use remote/cloud provider ...`).
  - Routing strategies `local_only` and `privacy_restricted` exclude cloud providers; configured fallback models are still evaluated against the same privacy gates, so no silent remote fallback occurs.
  - Tasks accept `localOnly` / `privacyRestricted`; children inherit them (cannot clear them). Before creating an OpenCode session, ZenAgentic resolves the selected model's provider category; a remote/unknown provider is blocked with an explicit error and no session is created.
- **Unavailable local endpoint detection:** connection check reports `Disconnected` (network/connection refused/timeout), `Error` (HTTP error or model missing), or `Not configured`. The benchmark refuses to contact a non-loopback endpoint unless `--allow-remote` is passed.

## Hardware-aware inference planning (CPU-only, 16 GB RAM, 256 GB SSD)

These are engineering constraints and planning notes, **not measured benchmarks**. No local model has been downloaded or benchmarked in this repository yet; every real measurement must come from the benchmark framework below.

- **Model weights vs RAM:** a rough weight-size rule is `parameters × bits / 8`. At 4-bit (Q4_K_M) 7B ≈ 4–5 GB, 14B ≈ 8–10 GB, 3–4B ≈ 2–3 GB, 1.5B ≈ 1 GB. KV cache, runtime overhead and Windows/browser overhead add on top.
- **16 GB practical implications:** Windows 11 + browser can use several GB, so 7B–8B Q4_K_M at modest context is the realistic single-model sweet spot; 14B Q4_K_M is tight and best with short contexts and few background apps. 30B+ Q4 models exceed comfortable 16 GB CPU-only limits.
- **Context window:** longer context increases memory and slows prompt processing on CPU. Keep context modest on the laptop until benchmarked.
- **CPU throughput and thermals:** CPU-only generation is substantially slower than a GPU, heats the laptop and may throttle during sustained tasks. Treat any token-rate number as unknown until measured with the benchmark; do not rely on vendor or blog numbers for this machine.
- **Concurrency:** use one inference at a time (`maxParallelSessions: 1`, benchmark `--concurrency 1`) on integrated graphics/CPU. Parallel LLM requests will contend for memory bandwidth and RAM.
- **Storage:** quantised 7B–14B models are several GB each on a 256 GB SSD; install/keep only models you are testing after explicit approval.
- **Battery/power:** sustained CPU inference reduces battery life and raises fan/heat. Prefer short bounded tasks and the benchmark's timeout limits.
- **Integrated graphics:** Intel Iris Xe may help only if the chosen inference engine supports it; assume CPU-only unless the runtime is configured and measured.
- **Lightweight candidate classes for future testing (no downloads performed):**
  - Coding: 7B–14B code-instruct models, Q4_K_M, moderate context.
  - General reasoning/planning: 3B–8B instruct models, Q4_K_M.
  - Specialised tasks (summarisation, extraction, classification, lightweight agent routing): 1.5B–4B instruct models, Q4_K_M.
  - These are candidate classes only; capability must be verified per task with the fixed benchmark tasks and real project work.

## Benchmark framework (implemented)

Location: `src/benchmark.ts`, CLI `src/benchmark-cli.ts`, fixed evaluation tasks `benchmarks/eval-tasks.json`. Run with:

```sh
npm run benchmark -- --help
```

Examples (only against an already-running local endpoint):

```sh
# Ollama
npm run benchmark -- --base-url http://127.0.0.1:11434/v1 --model qwen2.5-coder:7b \
  --runtime ollama --quantization Q4_K_M --concurrency 1

# llama.cpp-compatible server
npm run benchmark -- --base-url http://127.0.0.1:8080/v1 --model local-model \
  --runtime llama.cpp --quantization Q4_K_M --concurrency 1

# Optional process metrics on Linux/Termux (unavailable on Windows, reported as null):
npm run benchmark -- --base-url http://127.0.0.1:8080/v1 --model local-model --pid 12345
```

What is measured:
- **Load time / warm-up (`loadMs`):** duration of the first minimal non-streaming request (`Reply with OK.`, 1 output token), which includes model loading when the server is cold.
- **Time to first token (`ttftMs`):** measured from streaming SSE responses; `null` when the endpoint does not stream.
- **Latency and task completion time:** wall-clock per fixed evaluation task (`latencyMs`).
- **Tokens per second (`tokensPerSecond`):** reported completion tokens ÷ total request latency; `null` if the endpoint does not report usage.
- **Peak memory (`peakMemoryMb`):** `/proc/<pid>/status` `VmHWM` for an explicitly supplied `--pid` on Linux/Termux; `null` on Windows or when no `--pid` is supplied. Client RSS is always recorded separately as `benchmarkClientRssMb`.
- **CPU:** `clientCpuMs` (process CPU) and `serverCpuMs` (from `/proc/<pid>` when available); `energyAvailable: false` — energy is not measured and is never estimated.
- **Output quality:** fixed tasks in `benchmarks/eval-tasks.json` scored by exact match, contains, regex and/or numeric comparison. Each task records `pass: true/false` or `null` when unscored/error.

Recorded metadata: ZenAgentic version, platform/arch/environment, Node version, CPU model/count, total/free RAM, runtime label, base URL, model id/version/quantisation, max tokens, temperature, timeout, concurrency and task count.

Report details:
- JSON report written to `benchmarks/results/zenagentic-benchmark-<timestamp>.json` by default (`benchmarks/results/` is gitignored), or `--out <path>`.
- Each task includes `prompt`, `expected`, `output`, `pass`, `error`, `latencyMs`, `ttftMs`, `promptTokens`, `outputTokens`, `tokensPerSecond`, `streaming`.
- `summary` contains counts, averages, total output tokens, peak memory, client RSS/CPU, server CPU and `energyAvailable: false`.
- `unavailable` lists every measurement that was not available instead of substituting zero.
- The loopback guard rejects non-loopback endpoints unless `--allow-remote` is explicitly passed; no API key is printed or included in the report. The benchmark never downloads models or installs inference engines.

### Current benchmark status
- Automated tests verify the framework against a deterministic fake OpenAI-compatible streaming/non-streaming server (latency, TTFT, tokens/sec, quality scoring, timeout, loopback guard, concurrency cap).
- **No real local model benchmark has been run** in this environment because no local inference server/model is configured. The numbers from fixture tests are test assertions, not model performance measurements. Physical Windows benchmark results remain pending.

## Windows migration checklist
See [SETUP.md](SETUP.md#migration-androidtermux--windows-11-or-reverse) for the complete reproducible procedure (Git bundle/clone, Node >= 22.13, `npm ci`, JSON/SQLite backup and restore, credential reconfiguration, OpenCode integration, startup and health checks).
