import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateOutput, runBenchmark } from "../src/benchmark.js";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function req(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; data: any; text: string }> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, text };
}

interface FakeBenchmarkServer {
  url: string;
  requests: any[];
  get maxActive(): number;
  server: ReturnType<typeof createServer>;
  close(): Promise<void>;
}

async function startFakeBenchmarkServer(options: {
  models?: string[];
  rejectStreamOptions?: boolean;
  delayMs?: number;
} = {}): Promise<FakeBenchmarkServer> {
  const models = options.models ?? ["test-model"];
  const requests: any[] = [];
  let active = 0;
  let maxActive = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ path, body, authorization: request.headers.authorization });
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const prompt = String(body?.messages?.[0]?.content ?? "");
        const output = prompt.includes("17 * 23")
          ? "391"
          : prompt.includes("bloops")
            ? "yes"
            : prompt.includes("add(a, b)")
              ? "function add(a, b) { return a + b; }"
              : prompt.includes("WRONG")
                ? "0"
                : "ok";
        const respond = () => {
          active -= 1;
          if (response.writableEnded || response.destroyed) return;
          if (body?.stream === true && options.rejectStreamOptions) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: { message: "stream_options not supported" } }));
            return;
          }
          if (body?.stream === true) {
            response.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-cache",
            });
            const send = (payload: unknown) =>
              response.write(`data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`);
            setTimeout(() => {
              for (const part of output.split(" ")) {
                send({ choices: [{ delta: { content: part + " " } }] });
              }
              send({
                choices: [],
                usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
              });
              send("[DONE]");
              response.end();
            }, 8);
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              model: body?.model ?? models[0],
              choices: [{ message: { content: output } }],
              usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
            }),
          );
        };
        if (prompt.includes("SLOW")) setTimeout(respond, 200);
        else if (options.delayMs) setTimeout(respond, options.delayMs);
        else respond();
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "not found" } }));
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    get maxActive() {
      return maxActive;
    },
    server,
    close: () => close(server),
  };
}

test("benchmark: measures latency, TTFT, tokens/sec, memory and output quality deterministically", async () => {
  const fake = await startFakeBenchmarkServer();
  try {
    const report = await runBenchmark({
      baseUrl: fake.url,
      apiKey: "local-test-key",
      model: "test-model",
      runtime: "test-openai-compatible",
      quantization: "Q4_K_M",
      modelVersion: "test-v1",
      tasks: [
        { id: "math", prompt: "What is 17 * 23? Reply with only the number.", expect: { equals: "391" } },
        { id: "logic", prompt: "If all bloops are razzies and all razzies are lazzies, are all bloops lazzies? Reply with only yes or no.", expect: { equals: "yes" } },
        { id: "code", prompt: "Write a JavaScript function named add(a, b) that returns a + b.", expect: { regex: "function\\s+add\\s*\\(", contains: ["+"] } },
        { id: "wrong", prompt: "WRONG answer please", expect: { equals: "391" } },
      ],
      maxTokens: 32,
      temperature: 0,
      timeoutMs: 5000,
      concurrency: 2,
      pid: process.pid,
    });
    assert.equal(report.app, "ZenAgentic");
    assert.equal(report.kind, "local-inference-benchmark");
    assert.equal(report.loopback, true);
    assert.equal(report.runtime.label, "test-openai-compatible");
    assert.equal(report.model.id, "test-model");
    assert.equal(report.model.quantization, "Q4_K_M");
    assert.equal(report.model.version, "test-v1");
    assert.equal(report.settings.maxTokens, 32);
    assert.equal(report.settings.temperature, 0);
    assert.equal(report.settings.concurrency, 2);
    assert.equal(report.settings.taskCount, 4);
    assert.ok(report.hardware.cpuModel.length > 0);
    assert.ok(report.hardware.cpuCount >= 1);
    assert.ok(report.hardware.totalMemoryMb > 0);
    assert.equal(report.loadMs !== null, true);
    assert.equal(report.warmupError, null);
    assert.equal(report.tasks.length, 4);
    assert.equal(report.summary.passed, 3);
    assert.equal(report.summary.failed, 1);
    assert.equal(report.summary.errors, 0);
    assert.equal(report.tasks.find((t) => t.id === "wrong")!.pass, false);
    for (const t of report.tasks) {
      assert.equal(t.error, null);
      assert.ok(t.latencyMs !== null && t.latencyMs >= 0);
      assert.ok(t.ttftMs !== null && t.ttftMs >= 0);
      assert.ok(t.latencyMs! >= t.ttftMs!);
      assert.equal(t.outputTokens, 3);
      assert.ok(t.tokensPerSecond !== null && t.tokensPerSecond > 0);
      assert.equal(t.streaming, true);
    }
    assert.ok(report.summary.avgLatencyMs !== null);
    assert.ok(report.summary.avgTtftMs !== null);
    assert.ok(report.summary.avgTokensPerSecond !== null);
    assert.equal(report.summary.totalOutputTokens, 12);
    assert.equal(report.summary.energyAvailable, false);
    assert.ok(report.summary.clientCpuMs >= 0);
    if (process.platform === "linux") {
      assert.ok(report.summary.peakMemoryMb !== null);
      assert.ok(report.summary.serverCpuMs !== null);
    } else {
      assert.equal(report.summary.peakMemoryMb, null);
    }
    assert.ok(report.unavailable.includes("energy (not available)"));
    assert.ok(fake.maxActive <= 2);
    // Warm-up request + 4 task requests
    assert.equal(fake.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 5);
    // API key was sent to the local server but is not present in the report
    assert.equal(fake.requests[0].authorization, "Bearer local-test-key");
    assert.equal(JSON.stringify(report).includes("local-test-key"), false);
  } finally {
    await fake.close();
  }
});

test("benchmark: falls back to non-streaming and marks TTFT unavailable", async () => {
  const fake = await startFakeBenchmarkServer({ rejectStreamOptions: true });
  try {
    const report = await runBenchmark({
      baseUrl: fake.url,
      model: "test-model",
      tasks: [{ id: "math", prompt: "What is 17 * 23?", expect: { equals: "391" } }],
      timeoutMs: 5000,
    });
    assert.equal(report.summary.passed, 1);
    assert.equal(report.summary.errors, 0);
    assert.equal(report.tasks[0]!.streaming, false);
    assert.equal(report.tasks[0]!.ttftMs, null);
    assert.ok(report.tasks[0]!.tokensPerSecond !== null);
    assert.ok(report.unavailable.some((u) => u.startsWith("ttftMs")));
  } finally {
    await fake.close();
  }
});

test("benchmark: timeout is bounded and recorded as a task error", async () => {
  const fake = await startFakeBenchmarkServer();
  try {
    const report = await runBenchmark({
      baseUrl: fake.url,
      model: "test-model",
      tasks: [{ id: "slow", prompt: "SLOW task", expect: { equals: "ok" } }],
      timeoutMs: 40,
    });
    assert.equal(report.summary.errors, 1);
    assert.equal(report.tasks[0]!.pass, null);
    assert.match(report.tasks[0]!.error ?? "", /abort|timeout|Timeout/i);
  } finally {
    await fake.close();
  }
});

test("benchmark: refuses non-loopback endpoint unless explicitly allowed and validates output scoring", async () => {
  await assert.rejects(
    () =>
      runBenchmark({
        baseUrl: "http://192.168.1.5:8000/v1",
        model: "remote-model",
        tasks: [{ id: "t", prompt: "hi" }],
      }),
    /Refusing to benchmark non-loopback endpoint/,
  );
  await assert.rejects(
    () =>
      runBenchmark({
        baseUrl: "ftp://127.0.0.1/v1",
        model: "m",
        tasks: [{ id: "t", prompt: "hi" }],
      }),
    /http or https/,
  );
  assert.equal(evaluateOutput({ id: "a", prompt: "p", expect: { equals: "391" } }, " 391\n"), true);
  assert.equal(evaluateOutput({ id: "a", prompt: "p", expect: { equals: "391" } }, "392"), false);
  assert.equal(evaluateOutput({ id: "b", prompt: "p", expect: { contains: ["+", "return"] } }, "return a + b;"), true);
  assert.equal(evaluateOutput({ id: "c", prompt: "p", expect: { regex: "function\\s+add" } }, "function add(a,b){}"), true);
  assert.equal(evaluateOutput({ id: "d", prompt: "p", expect: { numericEquals: 42 } }, "answer: 42"), true);
  assert.equal(evaluateOutput({ id: "e", prompt: "p" }, "anything"), null);
});

test("API: local-only and privacy-restricted chat cannot silently use cloud inference", async () => {
  const localFake = await startFakeBenchmarkServer({ models: ["test-model"] });
  const cloudFake = await startFakeBenchmarkServer({ models: ["deepseek-chat"] });
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-localonly-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: dir,
    LOCAL_BASE_URL: localFake.url,
    LOCAL_MODEL: "test-model",
    DEEPSEEK_BASE_URL: cloudFake.url,
    DEEPSEEK_MODEL: "deepseek-chat",
    DEEPSEEK_API_KEY: "fake-cloud-key",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const localCloudBlocked = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      localOnly: true,
      messages: [{ role: "user", content: "What is 17 * 23?" }],
    });
    assert.equal(localCloudBlocked.status, 400);
    assert.match(localCloudBlocked.data.error, /Blocked: local-only task cannot use remote\/cloud provider "deepseek"/);
    assert.equal(cloudFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 0);

    const privacyCloudBlocked = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      privacyRestricted: true,
      messages: [{ role: "user", content: "What is 17 * 23?" }],
    });
    assert.equal(privacyCloudBlocked.status, 400);
    assert.match(privacyCloudBlocked.data.error, /Blocked: privacy-restricted task cannot use remote\/cloud provider "deepseek"/);
    assert.equal(cloudFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 0);

    const localOk = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      localOnly: true,
      messages: [{ role: "user", content: "What is 17 * 23?" }],
    });
    assert.equal(localOk.status, 200);
    assert.equal(localOk.data.reply, "391");
    assert.equal(localFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 1);

    // Routing with privacy restriction skips the cloud model and picks local.
    const routed = await req(`${base}/api/chat`, "POST", {
      routeTaskType: "coding",
      localOnly: true,
      messages: [{ role: "user", content: "What is 17 * 23?" }],
    });
    assert.equal(routed.status, 200);
    assert.equal(routed.data.reply, "391");
    assert.equal(routed.data.routing.selectedModelId, "local-qwen:test-model");
    assert.equal(cloudFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 0);

    // Task local-only flag inherits to delegated children.
    const parent = await req(`${base}/api/tasks`, "POST", {
      title: "Local-only parent",
      localOnly: true,
      workspace: dir,
      agentId: "agent-planner",
    });
    assert.equal(parent.status, 201);
    assert.equal(parent.data.localOnly, true);
    const child = await req(`${base}/api/tasks/${parent.data.id}/delegate`, "POST", {
      title: "Child inherits local-only",
      agentId: "agent-builder",
    });
    assert.equal(child.status, 201);
    assert.equal(child.data.localOnly, true);
    assert.equal(child.data.parentTaskId, parent.data.id);
  } finally {
    await close(app);
    store.close();
    await localFake.close();
    await cloudFake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
