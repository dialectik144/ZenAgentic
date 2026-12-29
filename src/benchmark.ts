import { cpus, freemem, totalmem } from "node:os";
import { readFileSync } from "node:fs";
import { detectEnvironment } from "./platform.js";
import { isLoopbackHostname } from "./security.js";
import { APP_VERSION } from "./version.js";

export interface BenchmarkExpectation {
  equals?: string;
  contains?: string[];
  regex?: string;
  regexFlags?: string;
  numericEquals?: number;
}

export interface BenchmarkEvalTask {
  id: string;
  prompt: string;
  expect?: BenchmarkExpectation;
  maxTokens?: number;
}

export interface BenchmarkOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  runtime?: string;
  quantization?: string | null;
  modelVersion?: string | null;
  tasks: BenchmarkEvalTask[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  concurrency?: number;
  allowRemote?: boolean;
  pid?: number | null;
  fetchImpl?: typeof fetch;
}

export interface BenchmarkTaskResult {
  id: string;
  prompt: string;
  expected: BenchmarkExpectation | null;
  output: string | null;
  pass: boolean | null;
  error: string | null;
  latencyMs: number | null;
  ttftMs: number | null;
  outputTokens: number | null;
  promptTokens: number | null;
  tokensPerSecond: number | null;
  streaming: boolean;
}

export interface BenchmarkReport {
  schemaVersion: 1;
  app: "ZenAgentic";
  version: string;
  kind: "local-inference-benchmark";
  measuredAt: string;
  baseUrl: string;
  loopback: boolean;
  hardware: {
    platform: NodeJS.Platform;
    arch: string;
    environment: string;
    description: string;
    node: string;
    cpuModel: string;
    cpuCount: number;
    totalMemoryMb: number;
    freeMemoryMb: number;
  };
  runtime: {
    label: string;
    baseUrl: string;
  };
  model: {
    id: string;
    quantization: string | null;
    version: string | null;
  };
  settings: {
    maxTokens: number;
    temperature: number;
    timeoutMs: number;
    concurrency: number;
    taskCount: number;
  };
  loadMs: number | null;
  warmupError: string | null;
  tasks: BenchmarkTaskResult[];
  summary: {
    tasks: number;
    passed: number;
    failed: number;
    errors: number;
    avgLatencyMs: number | null;
    avgTtftMs: number | null;
    avgTokensPerSecond: number | null;
    totalOutputTokens: number | null;
    peakMemoryMb: number | null;
    benchmarkClientRssMb: number;
    clientCpuMs: number;
    serverCpuMs: number | null;
    energyAvailable: false;
  };
  unavailable: string[];
}

interface CompletionResult {
  output: string;
  ttftMs: number | null;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  };
  streaming: boolean;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_TOKENS = 128;

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function compactError(err: unknown): string {
  if (err instanceof Error) return err.message.slice(0, 500);
  return String(err).slice(0, 500);
}

function extractUsage(data: any): CompletionResult["usage"] {
  const u = data?.usage ?? data?.choices?.[0]?.usage ?? null;
  if (!u || typeof u !== "object") {
    return { promptTokens: null, completionTokens: null, totalTokens: null };
  }
  const prompt =
    typeof u.prompt_tokens === "number"
      ? u.prompt_tokens
      : typeof u.input_tokens === "number"
        ? u.input_tokens
        : null;
  const completion =
    typeof u.completion_tokens === "number"
      ? u.completion_tokens
      : typeof u.output_tokens === "number"
        ? u.output_tokens
        : null;
  const total =
    typeof u.total_tokens === "number"
      ? u.total_tokens
      : prompt !== null || completion !== null
        ? (prompt ?? 0) + (completion ?? 0)
        : null;
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

async function readErrorText(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return `${res.status} ${res.statusText}`;
  try {
    const data = JSON.parse(text);
    const msg = data?.error?.message ?? data?.error ?? data?.message;
    if (typeof msg === "string") return `${res.status}: ${msg.slice(0, 300)}`;
  } catch {
    /* raw text */
  }
  return `${res.status}: ${text.slice(0, 300)}`;
}

async function callCompletion(
  options: BenchmarkOptions,
  params: {
    prompt: string;
    maxTokens: number;
    temperature: number;
    forceNonStreaming?: boolean;
  },
): Promise<CompletionResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${trimSlash(options.baseUrl)}/chat/completions`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const makeBody = (stream: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: options.model,
      messages: [{ role: "user", content: params.prompt }],
      max_tokens: params.maxTokens,
      temperature: params.temperature,
      stream,
    };
    if (stream) body.stream_options = { include_usage: true };
    return body;
  };

  const started = Date.now();
  let res = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(makeBody(!params.forceNonStreaming)),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let streaming = !params.forceNonStreaming;

  // Some local servers reject stream_options or streaming; fall back once to
  // non-streaming so the benchmark still records latency/tokens (TTFT unavailable).
  if (res.status === 400 && streaming) {
    await res.text().catch(() => "");
    streaming = false;
    res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(makeBody(false)),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  if (!res.ok) {
    throw new Error(await readErrorText(res));
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!streaming || !res.body || !contentType.includes("text/event-stream")) {
    const data = await res.json();
    const output = String(data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? "");
    return {
      output,
      ttftMs: null,
      usage: extractUsage(data),
      streaming: false,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  let firstTokenAt: number | null = null;
  let usage = { promptTokens: null, completionTokens: null, totalTokens: null } as CompletionResult["usage"];

  const processLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, "");
    if (!line || line.startsWith(":")) return;
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let parsed: any;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    if (parsed.usage) {
      const u = extractUsage(parsed);
      if (u.promptTokens !== null || u.completionTokens !== null || u.totalTokens !== null) {
        usage = u;
      }
    }
    const delta =
      parsed?.choices?.[0]?.delta?.content ??
      parsed?.choices?.[0]?.text ??
      parsed?.message?.content ??
      "";
    if (typeof delta === "string" && delta.length > 0) {
      if (firstTokenAt === null) firstTokenAt = Date.now();
      output += delta;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      processLine(line);
    }
  }
  if (buffer.length > 0) processLine(buffer);

  return {
    output,
    ttftMs: firstTokenAt === null ? null : Math.max(0, firstTokenAt - started),
    usage,
    streaming: true,
  };
}

export function evaluateOutput(
  task: BenchmarkEvalTask,
  output: string,
): boolean | null {
  const expect = task.expect;
  if (!expect) return null;
  const trimmed = output.trim();
  let pass = true;
  if (expect.equals !== undefined) pass = pass && trimmed === expect.equals.trim();
  if (expect.contains !== undefined) {
    pass = pass && expect.contains.every((part) => output.includes(part));
  }
  if (expect.regex !== undefined) {
    try {
      const re = new RegExp(expect.regex, expect.regexFlags ?? "i");
      pass = pass && re.test(output);
    } catch {
      pass = false;
    }
  }
  if (expect.numericEquals !== undefined) {
    const match = output.match(/-?\d+(?:\.\d+)?/);
    pass = pass && Boolean(match) && Number(match![0]) === expect.numericEquals;
  }
  return pass;
}

function readProcessMemoryMb(pid: number): number | null {
  if (process.platform !== "linux") return null;
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /VmHWM:\s+(\d+)\s+kB/.exec(status);
    if (match) return Number(match[1]) / 1024;
    const rss = /VmRSS:\s+(\d+)\s+kB/.exec(status);
    return rss ? Number(rss[1]) / 1024 : null;
  } catch {
    return null;
  }
}

function readProcessCpuMs(pid: number): number | null {
  if (process.platform !== "linux") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close < 0) return null;
    const fields = stat.slice(close + 2).trim().split(/\s+/);
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
    // Linux USER_HZ is typically 100 → 10 ms per tick.
    return (utime + stime) * 10;
  } catch {
    return null;
  }
}

function average(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const baseUrl = trimSlash(options.baseUrl);
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid baseUrl: ${options.baseUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("baseUrl must use http or https");
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (!loopback && !options.allowRemote) {
    throw new Error(
      `Refusing to benchmark non-loopback endpoint "${parsed.host}" without allowRemote=true (local-only safety).`,
    );
  }
  if (!Array.isArray(options.tasks) || options.tasks.length === 0) {
    throw new Error("At least one evaluation task is required");
  }
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const temperature = options.temperature ?? 0;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const concurrency = Math.max(1, Math.min(4, Math.floor(options.concurrency ?? 1)));
  const fetchImpl = options.fetchImpl ?? fetch;

  const env = detectEnvironment();
  const cpuList = cpus();
  const hardware = {
    platform: process.platform,
    arch: process.arch,
    environment: env.environment,
    description: env.description,
    node: process.version,
    cpuModel: cpuList[0]?.model?.trim() || "unknown",
    cpuCount: cpuList.length,
    totalMemoryMb: Math.round(totalmem() / 1024 / 1024),
    freeMemoryMb: Math.round(freemem() / 1024 / 1024),
  };

  const cpuStart = process.cpuUsage();
  const serverCpuStart = options.pid ? readProcessCpuMs(options.pid) : null;

  // Warm-up request measures cold-start/model-load + first token for 1 token.
  let loadMs: number | null = null;
  let warmupError: string | null = null;
  const warmStart = Date.now();
  try {
    await callCompletion({ ...options, fetchImpl }, {
      prompt: "Reply with OK.",
      maxTokens: 1,
      temperature: 0,
      forceNonStreaming: true,
    });
    loadMs = Math.max(0, Date.now() - warmStart);
  } catch (err) {
    warmupError = compactError(err);
  }

  const results: BenchmarkTaskResult[] = new Array(options.tasks.length);
  let nextIndex = 0;
  const runOne = async (task: BenchmarkEvalTask): Promise<BenchmarkTaskResult> => {
    const started = Date.now();
    try {
      const res = await callCompletion({ ...options, fetchImpl }, {
        prompt: task.prompt,
        maxTokens: task.maxTokens ?? maxTokens,
        temperature,
      });
      const latencyMs = Math.max(0, Date.now() - started);
      const completionTokens = res.usage.completionTokens;
      const tokensPerSecond =
        completionTokens !== null && latencyMs > 0
          ? completionTokens / (latencyMs / 1000)
          : null;
      return {
        id: task.id,
        prompt: task.prompt,
        expected: task.expect ?? null,
        output: res.output,
        pass: evaluateOutput(task, res.output),
        error: null,
        latencyMs,
        ttftMs: res.ttftMs,
        outputTokens: completionTokens,
        promptTokens: res.usage.promptTokens,
        tokensPerSecond,
        streaming: res.streaming,
      };
    } catch (err) {
      return {
        id: task.id,
        prompt: task.prompt,
        expected: task.expect ?? null,
        output: null,
        pass: null,
        error: compactError(err),
        latencyMs: Math.max(0, Date.now() - started),
        ttftMs: null,
        outputTokens: null,
        promptTokens: null,
        tokensPerSecond: null,
        streaming: false,
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, options.tasks.length) }, async () => {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= options.tasks.length) return;
        results[index] = await runOne(options.tasks[index]!);
      }
    }),
  );
  const cpuDelta = process.cpuUsage(cpuStart);
  const clientCpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
  const serverCpuEnd = options.pid ? readProcessCpuMs(options.pid) : null;
  const serverCpuMs =
    options.pid && serverCpuStart !== null && serverCpuEnd !== null
      ? Math.max(0, serverCpuEnd - serverCpuStart)
      : null;
  const peakMemoryMb = options.pid ? readProcessMemoryMb(options.pid) : null;
  const clientRssMb = Math.round((process.memoryUsage().rss / 1024 / 1024) * 100) / 100;

  const passed = results.filter((r) => r.pass === true).length;
  const failed = results.filter((r) => r.pass === false).length;
  const errors = results.filter((r) => r.error !== null).length;
  const totalOutput = results
    .map((r) => r.outputTokens)
    .filter((v): v is number => v !== null);
  const unavailable: string[] = [];
  if (loadMs === null) unavailable.push("loadMs (warm-up request failed)");
  if (results.some((r) => r.ttftMs === null)) unavailable.push("ttftMs for non-streaming responses or streaming failures");
  if (peakMemoryMb === null) unavailable.push("peakMemoryMb (no --pid or unsupported platform)");
  if (serverCpuMs === null) unavailable.push("serverCpuMs (no --pid or unsupported platform)");
  unavailable.push("energy (not available)");

  const report: BenchmarkReport = {
    schemaVersion: 1,
    app: "ZenAgentic",
    version: APP_VERSION,
    kind: "local-inference-benchmark",
    measuredAt: new Date().toISOString(),
    baseUrl,
    loopback,
    hardware,
    runtime: {
      label: options.runtime ?? "openai-compatible",
      baseUrl,
    },
    model: {
      id: options.model,
      quantization: options.quantization ?? null,
      version: options.modelVersion ?? null,
    },
    settings: {
      maxTokens,
      temperature,
      timeoutMs,
      concurrency,
      taskCount: options.tasks.length,
    },
    loadMs,
    warmupError,
    tasks: results,
    summary: {
      tasks: results.length,
      passed,
      failed,
      errors,
      avgLatencyMs: average(results.map((r) => (r.error ? null : r.latencyMs))),
      avgTtftMs: average(results.map((r) => r.ttftMs)),
      avgTokensPerSecond: average(results.map((r) => r.tokensPerSecond)),
      totalOutputTokens: totalOutput.length > 0 ? totalOutput.reduce((a, b) => a + b, 0) : null,
      peakMemoryMb: peakMemoryMb === null ? null : Math.round(peakMemoryMb * 100) / 100,
      benchmarkClientRssMb: clientRssMb,
      clientCpuMs: Math.round(clientCpuMs * 100) / 100,
      serverCpuMs: serverCpuMs === null ? null : Math.round(serverCpuMs * 100) / 100,
      energyAvailable: false,
    },
    unavailable,
  };
  return report;
}

export function loadEvalTasks(filePath: string): BenchmarkEvalTask[] {
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  if (!Array.isArray(raw)) throw new Error("Evaluation tasks file must contain a JSON array");
  const tasks: BenchmarkEvalTask[] = [];
  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`Evaluation task #${index} must be an object`);
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj.id !== "string" || obj.id.length === 0) {
      throw new Error(`Evaluation task #${index} is missing "id"`);
    }
    if (typeof obj.prompt !== "string" || obj.prompt.length === 0) {
      throw new Error(`Evaluation task "${obj.id}" is missing "prompt"`);
    }
    const expect =
      typeof obj.expect === "object" && obj.expect !== null && !Array.isArray(obj.expect)
        ? (obj.expect as BenchmarkExpectation)
        : undefined;
    tasks.push({
      id: obj.id,
      prompt: obj.prompt,
      expect,
      maxTokens: typeof obj.maxTokens === "number" ? obj.maxTokens : undefined,
    });
  }
  return tasks;
}
