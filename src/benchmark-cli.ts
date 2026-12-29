import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadEvalTasks, runBenchmark } from "./benchmark.js";

const USAGE = `ZenAgentic local inference benchmark

Usage:
  npm run benchmark -- --base-url <url> --model <model-id> [options]

Required:
  --base-url <url>          OpenAI-compatible base URL (e.g. http://127.0.0.1:11434/v1 or http://127.0.0.1:8080/v1)
  --model <id>              Model identifier sent to the endpoint

Options:
  --runtime <label>         Runtime label recorded in the report (default: openai-compatible)
  --quantization <label>    Model quantisation recorded in the report (e.g. Q4_K_M)
  --model-version <label>   Model version recorded in the report
  --tasks-file <path>       JSON evaluation tasks (default: benchmarks/eval-tasks.json)
  --max-tokens <n>          Max output tokens per task (default: 128)
  --temperature <n>         Temperature (default: 0)
  --timeout-ms <n>          Per-request timeout (default: 120000)
  --concurrency <n>         Parallel evaluation tasks 1-4 (default: 1)
  --allow-remote            Permit a non-loopback endpoint (off by default; local-only safety)
  --pid <n>                  Optional local inference server PID for peak memory / CPU sampling (Linux /proc; unavailable on Windows)
  --api-key-env <name>      Env var holding an API key, if the local endpoint needs one (never printed or saved)
  --out <path>              Output JSON report path (default: benchmarks/results/zenagentic-benchmark-<timestamp>.json)

This process never downloads models and never installs inference engines. Start your local server first.`;

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    if (["help", "allow-remote"].includes(key)) {
      args[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args[key] = "true";
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function numArg(args: Record<string, string | boolean>, key: string): number | undefined {
  const raw = args[key];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`--${key} must be a number`);
  return value;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const baseUrl = typeof args["base-url"] === "string" ? args["base-url"] : "";
  const model = typeof args.model === "string" ? args.model : "";
  if (!baseUrl || !model) {
    console.error("Missing required --base-url or --model\n");
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const tasksFile = resolve(
    typeof args["tasks-file"] === "string" ? args["tasks-file"] : "benchmarks/eval-tasks.json",
  );
  const tasks = loadEvalTasks(tasksFile);
  const apiKeyEnv = typeof args["api-key-env"] === "string" ? args["api-key-env"] : null;
  const apiKey = apiKeyEnv ? process.env[apiKeyEnv] : undefined;
  if (apiKeyEnv && !apiKey) {
    throw new Error(
      `--api-key-env ${apiKeyEnv} was specified but that environment variable is empty or not set.`,
    );
  }

  const report = await runBenchmark({
    baseUrl,
    apiKey,
    model,
    runtime: typeof args.runtime === "string" ? args.runtime : undefined,
    quantization: typeof args.quantization === "string" ? args.quantization : null,
    modelVersion: typeof args["model-version"] === "string" ? args["model-version"] : null,
    tasks,
    maxTokens: numArg(args, "max-tokens"),
    temperature: numArg(args, "temperature"),
    timeoutMs: numArg(args, "timeout-ms"),
    concurrency: numArg(args, "concurrency"),
    allowRemote: args["allow-remote"] === true,
    pid: numArg(args, "pid") ?? null,
  });

  const outPath =
    typeof args.out === "string"
      ? resolve(args.out)
      : join(
          process.cwd(),
          "benchmarks",
          "results",
          `zenagentic-benchmark-${report.measuredAt.replace(/[:.]/g, "-")}.json`,
        );
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log(`ZenAgentic benchmark — ${report.runtime.label} / ${report.model.id}`);
  console.log(
    `Hardware: ${report.hardware.cpuModel} (${report.hardware.cpuCount} CPU), ${report.hardware.totalMemoryMb} MB RAM, ${report.hardware.description}, Node ${report.hardware.node}`,
  );
  console.log(
    `Endpoint: ${report.baseUrl} (loopback=${report.loopback}) · quantisation=${report.model.quantization ?? "unknown"} · concurrency=${report.settings.concurrency}`,
  );
  console.log(`Model load/warm-up: ${report.loadMs === null ? "unavailable" : report.loadMs + " ms"}`);
  for (const t of report.tasks) {
    console.log(
      `  [${t.pass === true ? "PASS" : t.pass === false ? "FAIL" : t.error ? "ERROR" : "N/A"}] ${t.id}: latency=${t.latencyMs ?? "n/a"} ms · ttft=${t.ttftMs === null ? "n/a" : t.ttftMs + " ms"} · outTokens=${t.outputTokens === null ? "unknown" : t.outputTokens} · tok/s=${t.tokensPerSecond === null ? "unknown" : t.tokensPerSecond.toFixed(2)}${t.error ? ` · error=${t.error}` : ""}`,
    );
  }
  console.log(
    `Summary: passed=${report.summary.passed} failed=${report.summary.failed} errors=${report.summary.errors} avgLatency=${report.summary.avgLatencyMs === null ? "n/a" : report.summary.avgLatencyMs.toFixed(1) + " ms"} avgTTFT=${report.summary.avgTtftMs === null ? "n/a" : report.summary.avgTtftMs.toFixed(1) + " ms"} avgTok/s=${report.summary.avgTokensPerSecond === null ? "n/a" : report.summary.avgTokensPerSecond.toFixed(2)} peakMemory=${report.summary.peakMemoryMb === null ? "unavailable" : report.summary.peakMemoryMb + " MB"}`,
  );
  console.log(`Unavailable measurements: ${report.unavailable.join("; ")}`);
  console.log(`Report written to: ${outPath}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
