import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * Coding-session latency (deterministic FIXTURE OpenCode): terminal usage
 * records wall-clock latency from prompt start (runStartedAt) to observed
 * completion, feeding routing evidence; sessions without a recorded start
 * stay honestly missing. Also pins the advisory routing hint wiring in the
 * Projects form (never auto-applied).
 */
const appJs = readFileSync("public/app.js", "utf8");

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function req(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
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

async function startFakeOpenCode() {
  const sessions = new Map<string, any>();
  let counter = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = request.method ?? "GET";
      const body = Buffer.concat(chunks).toString("utf8");
      const parsed = body ? JSON.parse(body) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) return void response.writeHead(204).end();
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };
      if (method === "GET" && path === "/api/info") return send(200, { version: "fake" });
      if (method === "GET" && path === "/api/agent") return send(200, { data: [{ id: "build", name: "Build", mode: "primary", hidden: false }] });
      if (method === "GET" && path === "/api/model") {
        return send(200, { data: [{ id: "free-model", modelID: "free-model", providerID: "opencode", name: "Free", type: "chat", enabled: true, cost: [{ input: 0, output: 0 }] }] });
      }
      if (method === "GET" && path === "/api/model/default") return send(200, { data: { id: "free-model", providerID: "opencode", name: "Free" } });
      if (method === "GET" && path === "/api/provider") return send(200, { data: [{ id: "opencode", name: "OpenCode" }] });
      if (method === "GET" && path === "/api/session/active") return send(200, { data: {} });
      if (method === "POST" && path === "/api/session") {
        counter += 1;
        const id = `ses_latency_${counter}`;
        sessions.set(id, { id, title: parsed.title ?? "", agent: parsed.agent, model: parsed.model, outcome: undefined, cost: 0, tokens: { input: 0, output: 0 }, messages: [] });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const s = sessions.get(promptMatch[1]!);
        if (s) {
          s.messages.push(
            { id: "m1", type: "user", text: String(parsed.text ?? ""), time: { created: Date.now() } },
            { id: "m2", type: "assistant", agent: "build", model: s.model, cost: 0, tokens: { input: 10, output: 5, cache: { read: 0, write: 0 } }, content: [{ type: "text", text: "done" }] },
            { id: "m3", type: "idle", outcome: "succeeded", time: { created: Date.now() } },
          );
          s.outcome = "succeeded";
          s.tokens = { input: 10, output: 5 };
        }
        return send(200, { data: { id: "m1" } });
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) {
        if (msgMatch[1] === "ses-latency-legacy") {
          return send(200, { data: [{ id: "lm1", type: "idle", outcome: "succeeded", time: { created: Date.now() } }] });
        }
        return send(200, { data: sessions.get(msgMatch[1]!)?.messages ?? [] });
      }
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) return send(200, { data: [] });
      const sessMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessMatch) {
        if (sessMatch[1] === "ses-latency-legacy") {
          return send(200, { data: { id: "ses-latency-legacy", outcome: "succeeded", tokens: { input: 10, output: 5 }, cost: 0 } });
        }
        const s = sessions.get(sessMatch[1]!);
        if (!s) return send(404, { message: "not found" });
        return send(200, { data: s });
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) return send(200, { data: [] });
      return send(404, { message: `unhandled ${method} ${path}` });
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, server, close: () => close(server) };
}

async function waitForTask(base: string, taskId: string, statuses: string[], timeoutMs = 20000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const got = await req(base, "GET", `/api/tasks/${taskId}`);
    last = got.data;
    if (last?.status && statuses.includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`task ${taskId} did not reach ${statuses.join("|")}; last=${JSON.stringify(last)}`);
}

function withOpenCodeEnv(url: string) {
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  return () => {
    if (saved.url === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = saved.url;
    if (saved.password === undefined) delete process.env.OPENCODE_PASSWORD;
    else process.env.OPENCODE_PASSWORD = saved.password;
    if (saved.file === undefined) delete process.env.OPENCODE_SERVICE_FILE;
    else process.env.OPENCODE_SERVICE_FILE = saved.file;
  };
}

test("coding latency (fixture API): executed task records latency that routing evidence aggregates; unknown-start sessions stay missing", async () => {
  const fake = await startFakeOpenCode();
  const restoreEnv = withOpenCodeEnv(fake.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-coding-latency-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const agent = await req(base, "POST", "/api/agents", {
      name: "Latency Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
    });
    assert.equal(agent.status, 201, agent.text);
    const created = await req(base, "POST", "/api/tasks", {
      title: "Fix the multiply bug in the calculator",
      description: "multiply returns the wrong answer",
      successCondition: "multiply returns 4",
      agentId: agent.data.id,
      workspace: dir,
    });
    assert.equal(created.status, 201, created.text);
    const started = await req(base, "POST", `/api/tasks/${created.data.id}/execute`, {});
    assert.equal(started.status, 202, started.text);
    const final = await waitForTask(base, created.data.id, ["COMPLETED", "FAILED", "REVIEW"]);
    assert.equal(final.status, "COMPLETED", JSON.stringify(final.error ?? final.status));
    assert.equal(final.executionSessionId.startsWith("ses_latency_"), true);

    const evidence = await req(base, "GET", "/api/routing/evidence?taskType=coding");
    assert.equal(evidence.status, 200, evidence.text);
    const summary = evidence.data.models.find((m: any) => m.providerId === "opencode" && m.modelId === "free-model");
    assert.ok(summary, `coding evidence row expected: ${JSON.stringify(evidence.data.models)}`);
    assert.ok(summary.latencyMeasuredRuns >= 1, `latency should be measured for the executed session: ${JSON.stringify(summary)}`);
    assert.ok(typeof summary.avgLatencyMs === "number" && summary.avgLatencyMs >= 0);
    assert.equal(summary.latencyMissingRuns, summary.runs - summary.latencyMeasuredRuns);
    assert.ok(
      evidence.data.unavailable.every((u: string) => !/latency is not recorded/i.test(u)),
      "evidence must no longer claim coding latency is unrecorded",
    );

    // Legacy session with no recorded prompt start: terminal sync records
    // usage but latency stays honestly missing (never invented).
    const legacy = store.createCodingSession({
      id: "ses-latency-legacy",
      title: "Legacy session",
      directory: dir,
      agent: "build",
      providerId: "opencode",
      modelId: "legacy-model",
      status: "running",
      latestPrompt: "fixture",
      timeoutMs: 120000,
    });
    store.updateCodingSession(legacy.id, { runStartedAt: null });
    assert.equal(store.getCodingSession(legacy.id)!.runStartedAt, null);
    assert.equal(store.usageForTask(legacy.id).requests, 0);
    const detail = await req(base, "GET", `/api/coding/sessions/${legacy.id}`);
    assert.equal(detail.status, 200, detail.text);
    // Terminal sync records the usage delta, but with no recorded prompt
    // start the latency must stay missing — never invented.
    assert.equal(store.usageForTask(legacy.id).requests, 1);
    const evidence2 = await req(base, "GET", "/api/routing/evidence?taskType=coding");
    const legacyUsage = evidence2.data.usageByModel.find((u: any) => u.provider === "opencode" && u.model === "legacy-model");
    assert.ok(legacyUsage, `legacy model usage row expected: ${JSON.stringify(evidence2.data.usageByModel)}`);
    assert.equal(legacyUsage.avgLatencyMs, null);
  } finally {
    await close(app);
    restoreEnv();
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("coding latency UI (source checks): advisory routing hint wired in Projects form, never auto-applied", () => {
  assert.match(appJs, /id="taskRoutingHint"/);
  assert.match(appJs, /Recorded evidence \(/);
  assert.match(appJs, /Advisory only — not applied unless you assign/);
  assert.match(appJs, /\/api\/routing\/recommendations\?/);
});
