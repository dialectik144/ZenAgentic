import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";
import { BudgetTracker, checkBudgetOrThrow } from "../src/budget.js";
import { classifyFailure, isRetryableFailure, stallWindowMs } from "../src/failure.js";
import { ProviderError } from "../src/types.js";
import { emptyReviewState, type CodingReviewState, type DeterministicCheckResult } from "../src/review.js";

/**
 * Phase 2 resource governance (deterministic FIXTURES only): tree-aggregated
 * budget enforcement (a parent allowance is shared, never multiplied across
 * siblings), reviewer-spend attribution to the project task, structured
 * failure classification, and the no-progress stall interrupt.
 */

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

async function startFakeOpenCode(opts: { stall?: boolean } = {}) {
  const createBodies: any[] = [];
  const sessions = new Map<string, any>();
  let counter = 0;
  let interruptCount = 0;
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
      if (method === "GET" && path === "/api/session/active") {
        const first = [...sessions.keys()][0];
        return send(200, { data: opts.stall && first ? { [first]: {} } : {} });
      }
      if (method === "POST" && path === "/api/session") {
        createBodies.push(parsed);
        counter += 1;
        const id = `ses_gov_${counter}`;
        sessions.set(id, { id, title: parsed.title ?? "", agent: parsed.agent, model: parsed.model, outcome: undefined, cost: 0, tokens: { input: 0, output: 0 }, messages: [] });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const s = sessions.get(promptMatch[1]!);
        if (s && !opts.stall) {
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
      const interruptMatch = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path);
      if (method === "POST" && interruptMatch) {
        interruptCount += 1;
        return send(200, { data: { interrupted: true } });
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) return send(200, { data: sessions.get(msgMatch[1]!)?.messages ?? [] });
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) return send(200, { data: [] });
      const sessMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessMatch) {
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
  return {
    url: `http://127.0.0.1:${port}`,
    createBodies,
    interrupts: () => interruptCount,
    server,
    close: () => close(server),
  };
}

async function startFakeReviewer() {
  const replies: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "reviewer-model" }] }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const reply = replies.length > 0 ? replies.shift()! : "{}";
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model: body.model,
            choices: [{ message: { content: reply } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, replies, server, close: () => close(server) };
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

test("failure classification (pure): typed classes, retry only for transient provider failures, stall window clamped", () => {
  assert.equal(classifyFailure(new ProviderError("spending limit exceeded", 402)), "budget");
  assert.equal(classifyFailure(new ProviderError("429: slow down", 429)), "transient_provider");
  assert.equal(classifyFailure(new ProviderError("503: unavailable", 503)), "transient_provider");
  assert.equal(classifyFailure(new TypeError("fetch failed")), "transient_provider");
  assert.equal(classifyFailure(new ProviderError("forbidden", 403)), "permission");
  assert.equal(classifyFailure(new Error("Model not available for this workspace")), "capability");
  assert.equal(classifyFailure(new Error("Unknown agent: x")), "invalid_input");
  assert.equal(classifyFailure(new Error("No workspace directory configured for this task")), "missing_evidence");
  assert.equal(classifyFailure(new Error("Parent task abc failed: dependency")), "dependency");
  assert.equal(classifyFailure(new Error("Task cancelled")), "interrupted");
  assert.equal(classifyFailure(new Error("Task stalled: no observable progress for 3000 ms")), "stall");
  assert.equal(classifyFailure(new Error("Task timed out after 120000 ms")), "timeout");
  assert.equal(classifyFailure(new TypeError("Cannot read properties of undefined (reading 'x')")), "unknown");
  assert.equal(isRetryableFailure(new ProviderError("500: boom", 500)), true);
  assert.equal(isRetryableFailure(new TypeError("fetch failed")), true);
  assert.equal(isRetryableFailure(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isRetryableFailure(new ProviderError("bad request", 400)), false);
  assert.equal(stallWindowMs(120_000), 30_000);
  assert.equal(stallWindowMs(4_000), 3_000);
  assert.equal(stallWindowMs(10 * 60_000), 120_000);
});

test("tree budget (pure): sibling reservations and recorded usage aggregate against the shared parent allowance", () => {
  const tracker = new BudgetTracker();
  const settings = { spendingLimitUsd: null, perTaskSpendingLimitUsd: 0.5 };
  const usage = { totalCostUsd: 0, unknownCostRequests: 0 };
  // Child 1 reserves $0.40 against the tree (parent cap $0.50).
  checkBudgetOrThrow({
    tracker,
    usage,
    taskUsage: { totalCostUsd: 0, unknownCostRequests: 0 },
    taskIds: ["parent", "child-1", "child-2"],
    settings,
    reservedUsd: 0.4,
    taskId: "child-1",
    requestKey: "seed-child-1",
    modelLabel: "fixture",
  });
  assert.equal(tracker.pendingForTasks(["parent", "child-1", "child-2"]), 0.4);
  // Child 2's $0.20 estimate fits the cap alone but not the tree (0.40 + 0.20 > 0.50).
  assert.throws(
    () =>
      checkBudgetOrThrow({
        tracker,
        usage,
        taskUsage: { totalCostUsd: 0, unknownCostRequests: 0 },
        taskIds: ["parent", "child-1", "child-2"],
        settings,
        reservedUsd: 0.2,
        taskId: "child-2",
        requestKey: "child-2-req",
        modelLabel: "fixture",
      }),
    /per-task spending limit/,
  );
  // Recorded tree usage counts too: child-1 already spent $0.45 recorded.
  tracker.release("seed-child-1");
  assert.throws(
    () =>
      checkBudgetOrThrow({
        tracker,
        usage,
        taskUsage: { totalCostUsd: 0.45, unknownCostRequests: 0 },
        taskIds: ["parent", "child-1", "child-2"],
        settings,
        reservedUsd: 0.1,
        taskId: "child-2",
        requestKey: "child-2-req-2",
        modelLabel: "fixture",
      }),
    /per-task spending limit/,
  );
});

test("tree budget (fixture API): recorded sibling spend blocks execution under the shared parent cap with zero sessions created", async () => {
  const fake = await startFakeOpenCode();
  const restoreEnv = withOpenCodeEnv(fake.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-tree-budget-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    MODEL_PRICING: '{"free-model":{"inputPer1M":10,"outputPer1M":20}}',
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const agent = await req(base, "POST", "/api/agents", {
      name: "Tree Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
    });
    assert.equal(agent.status, 201, agent.text);
    const parent = store.createTask({
      title: "Parent tree task",
      description: "root of the tree",
      successCondition: "children done",
      budgetLimitUsd: 0.5,
      agentId: agent.data.id,
      workspace: dir,
      status: "COMPLETED",
    });
    const child1 = store.createTask({
      title: "First child task",
      description: "spent part of the tree budget",
      successCondition: "done",
      parentTaskId: parent.id,
      agentId: agent.data.id,
      workspace: dir,
      budgetLimitUsd: 0.5,
      status: "COMPLETED",
    });
    const child2 = store.createTask({
      title: "Second child task",
      description: "must not exceed the shared tree budget",
      successCondition: "done",
      parentTaskId: parent.id,
      agentId: agent.data.id,
      workspace: dir,
      budgetLimitUsd: 0.5,
    });
    // Read child2's receipt estimate, then seed child1 recorded spend at
    // cap - estimate/2: child2 fits alone (estimate <= cap) but not the tree.
    const receiptRes = await req(base, "GET", `/api/tasks/${child2.id}`);
    const estimate = receiptRes.data.contextReceipt?.estimate?.usd;
    assert.ok(typeof estimate === "number" && estimate > 0, `positive estimate expected: ${JSON.stringify(receiptRes.data.contextReceipt?.estimate)}`);
    assert.ok(estimate <= 0.5, `estimate fits the cap alone: ${estimate}`);
    store.recordUsage({
      taskId: child1.id,
      provider: "opencode",
      model: "free-model",
      source: "coding",
      reportedCostUsd: 0.5 - estimate / 2,
      costSource: "reported",
      totalTokens: 100,
    });
    const sessionsBefore = fake.createBodies.length;
    const started = await req(base, "POST", `/api/tasks/${child2.id}/execute`, {});
    assert.equal(started.status, 202, started.text);
    const final = await waitForTask(base, child2.id, ["FAILED", "COMPLETED", "REVIEW"]);
    assert.equal(final.status, "FAILED", JSON.stringify(final));
    assert.match(`${final.error ?? ""} ${final.history.map((h: any) => h.message).join(" ")}`, /spending limit/i);
    assert.match(final.history.map((h: any) => h.message).join(" "), /failure class: budget/);
    assert.equal(fake.createBodies.length, sessionsBefore, "tree-budget block must happen before any session is created");
  } finally {
    await close(app);
    restoreEnv();
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function passedCheck(): DeterministicCheckResult {
  return {
    script: "test",
    command: "npm run test",
    status: "passed",
    exitCode: 0,
    signal: null,
    timedOut: false,
    durationMs: 5,
    output: "PASS",
    outputTruncated: false,
    ranAt: new Date().toISOString(),
  };
}

test("reviewer attribution (fixture API): task review spend is recorded under the project task, not the coding session", async () => {
  // Fake OpenCode diff handler is in startFakeOpenCode; here the diff is empty.
  const fake = await startFakeOpenCode();
  const reviewer = await startFakeReviewer();
  const restoreEnv = withOpenCodeEnv(fake.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-review-attribution-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const provider = await req(base, "POST", "/api/registry/providers", {
      id: "attribution-fixture",
      label: "Attribution Fixture",
      kind: "openai-compatible",
      category: "local",
      baseUrl: reviewer.url,
      model: "reviewer-model",
    });
    assert.equal(provider.status, 201, provider.text);
    const policy = await req(base, "POST", "/api/registry/verification-policies", {
      name: "Attribution reviewer",
      modelRegistryId: provider.data.model.id,
      enabled: true,
      allowRemoteReview: false,
    });
    assert.equal(policy.status, 201, policy.text);
    const agent = await req(base, "POST", "/api/agents", {
      name: "Reviewed Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
      verificationPolicyId: policy.data.id,
    });
    assert.equal(agent.status, 201, agent.text);
    const task = store.createTask({
      title: "Fix the multiply bug",
      description: "multiply returns the wrong answer",
      successCondition: "npm test passes",
      successChecks: ["test"],
      agentId: agent.data.id,
      workspace: dir,
      status: "REVIEW",
    });
    store.createCodingSession({
      id: "ses-attribution-1",
      title: "Task: Fix the multiply bug",
      directory: dir,
      agent: "build",
      providerId: "opencode",
      modelId: "free-model",
      status: "completed",
      latestPrompt: "fixture",
      timeoutMs: 1000,
    });
    const review: CodingReviewState = {
      ...emptyReviewState(),
      checks: [passedCheck()],
      checksStatus: "passed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [],
      diffCheckedAt: new Date().toISOString(),
    };
    store.updateCodingSession("ses-attribution-1", { review, recordedInputTokens: 10, recordedOutputTokens: 5, recordedCostUsd: 0 });
    store.updateTask(task.id, { executionSessionId: "ses-attribution-1" });
    reviewer.replies.push(JSON.stringify({ summary: "Contract met.", issues: [] }));
    const res = await req(base, "POST", `/api/tasks/${task.id}/model-review`, {});
    assert.equal(res.status, 200, res.text);
    const forTask = store.usageForTask(task.id);
    const forSession = store.usageForTask("ses-attribution-1");
    assert.ok(forTask.requests >= 1, `review usage should attribute to the project task: ${JSON.stringify(forTask)}`);
    assert.equal(forSession.requests, 0, `review usage must not attribute to the session id: ${JSON.stringify(forSession)}`);
  } finally {
    await close(app);
    restoreEnv();
    store.close();
    await fake.close();
    await reviewer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stall guard (fixture API): a running session with no observable progress is interrupted as stalled, well before timeout", async () => {
  const fake = await startFakeOpenCode({ stall: true });
  const restoreEnv = withOpenCodeEnv(fake.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-stall-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  store.updateOrchestrationSettings({ defaultTimeoutMs: 12_000 });
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const created = await req(base, "POST", "/api/tasks", {
      title: "Fix the multiply bug in the calculator",
      description: "multiply returns the wrong answer",
      successCondition: "npm test passes",
      agentId: (await req(base, "POST", "/api/agents", {
        name: "Stall Builder",
        role: "builder",
        providerId: "opencode",
        model: "free-model",
        runtimeId: "runtime-opencode",
      })).data.id,
      workspace: dir,
    });
    assert.equal(created.status, 201, created.text);
    const startedAt = Date.now();
    const started = await req(base, "POST", `/api/tasks/${created.data.id}/execute`, {});
    assert.equal(started.status, 202, started.text);
    const final = await waitForTask(base, created.data.id, ["FAILED"], 25000);
    const elapsed = Date.now() - startedAt;
    assert.match(final.error ?? "", /stalled: no observable progress/i);
    assert.ok(final.history.some((h: any) => h.type === "execution_failed" && /failure class: stall/.test(h.message)), JSON.stringify(final.history));
    assert.ok(fake.interrupts() >= 1, "stall must interrupt the session");
    assert.ok(elapsed < 11_000, `stall should trigger well before the 12s timeout (elapsed ${elapsed}ms)`);
  } finally {
    await close(app);
    restoreEnv();
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
