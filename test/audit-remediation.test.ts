import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";
import { boundChatHistory } from "../src/orchestrator.js";
import { clearPlaybookDiscoveryCache, discoverPlaybooks, removeProposalFromContent } from "../src/playbooks.js";
import { emptyReviewState, type DeterministicCheckResult } from "../src/review.js";
import type { ChatMessage } from "../src/types.js";

/**
 * Audit-remediation regressions (deterministic fixtures/pure units):
 * reviewer≠producer model separation, contract old-values in correction
 * events, verified-success metrics, chat-bound system preservation,
 * section-scoped rollback removal, mtime-signature playbook cache, and
 * the stall guard's running-tool exemption.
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

function checkResult(status: "passed" | "failed"): DeterministicCheckResult {
  return {
    script: "test",
    command: "npm run test",
    status,
    exitCode: status === "passed" ? 0 : 1,
    signal: null,
    timedOut: false,
    durationMs: 5,
    output: status === "passed" ? "PASS" : "FAIL",
    outputTruncated: false,
    ranAt: new Date().toISOString(),
  };
}

test("rollback removal is Proof-section scoped (pure)", () => {
  const content = [
    "# Pb",
    "",
    "- shared line",
    "",
    "## Proof",
    "- shared line",
    "- other",
    "",
    "## Changelog",
    "- change entry",
    "",
  ].join("\n");
  const removed = removeProposalFromContent(content, { line: "- shared line", changelogEntry: "- change entry" });
  assert.ok(removed);
  assert.equal(removed.removedLine, true);
  assert.equal(removed.removedChangelog, true);
  // Only the Proof-section occurrence is gone; the intro line remains.
  assert.equal(removed.content.split("- shared line").length - 1, 1);
  assert.ok(!removed.content.includes("- change entry"));
});

test("chat bounding preserves the most recent omitted system guidance (pure)", () => {
  const filler = (n: number) => ({ role: n % 2 === 0 ? "user" : "assistant", content: `filler-${n}-` + "x".repeat(400) }) as ChatMessage;
  const messages: ChatMessage[] = [
    { role: "system", content: "first system" },
    { role: "user", content: "ORIGINAL OBJECTIVE" },
    ...Array.from({ length: 10 }, (_, i) => filler(i)),
    { role: "system", content: "MID CONSTRAINT: always use metric units" },
    ...Array.from({ length: 10 }, (_, i) => filler(i + 10)),
    { role: "user", content: "LATEST QUESTION" },
  ];
  const bounded = boundChatHistory(messages, 3000);
  assert.ok(bounded.omittedCount > 0);
  const joined = bounded.messages.map((m) => m.content).join("\n");
  assert.match(joined, /first system/);
  assert.match(joined, /ORIGINAL OBJECTIVE/);
  assert.match(joined, /MID CONSTRAINT: always use metric units/);
  assert.match(joined, /LATEST QUESTION/);
});

test("playbook discovery cache: stat signature hits, mtime bump invalidates (pure)", () => {
  clearPlaybookDiscoveryCache();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-pb-cache-"));
  try {
    const file = join(dir, "a.md");
    const v1 = "# Alpha\n\n## Purpose\none\n\n## When to use\nuse it\n";
    const v2 = "# Bravo\n\n## Purpose\none\n\n## When to use\nuse it\n";
    assert.equal(v1.length, v2.length);
    const t1 = new Date("2026-01-01T00:00:00Z");
    writeFileSync(file, v1);
    utimesSync(file, t1, t1);
    assert.equal(discoverPlaybooks(dir)[0]!.title, "Alpha");
    // Same size + same mtime: cached metadata is served (bounded staleness).
    writeFileSync(file, v2);
    utimesSync(file, t1, t1);
    assert.equal(discoverPlaybooks(dir)[0]!.title, "Alpha");
    // Mtime bump invalidates.
    const t2 = new Date("2026-01-02T00:00:00Z");
    utimesSync(file, t2, t2);
    assert.equal(discoverPlaybooks(dir)[0]!.title, "Bravo");
  } finally {
    clearPlaybookDiscoveryCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verified-success metrics (store): rate over all runs, cost per verified success", () => {
  const store = new ConversationStore(":memory:");
  try {
    const agent = store.createAgent({ name: "Builder", role: "builder" });
    const seed = (seq: number, outcome: "passed" | "failed", cost: number) => {
      const task = store.createTask({
        title: `metrics run ${seq}`,
        agentId: agent.id,
        successChecks: ["test"],
      });
      const session = store.createCodingSession({
        id: `ses-metrics-${seq}`,
        title: `Task: metrics run ${seq}`,
        directory: "/tmp",
        agent: "build",
        providerId: "opencode",
        modelId: "metrics-model",
        status: "completed",
      });
      store.updateTask(task.id, { executionSessionId: session.id, status: "ACTIVE" });
      store.updateCodingSession(session.id, {
        review: {
          ...emptyReviewState(),
          checks: [checkResult(outcome)],
          checksStatus: outcome,
          checksRanAt: new Date().toISOString(),
        },
      });
      store.recordUsage({
        taskId: session.id,
        provider: "opencode",
        model: "metrics-model",
        source: "opencode-coding-agent",
        reportedCostUsd: cost,
        costSource: "reported",
        latencyMs: 100,
      });
    };
    seed(1, "passed", 0.1);
    seed(2, "failed", 0.2);
    const summary = store.getRoutingOutcomeEvidence().find((s) => s.modelId === "metrics-model");
    assert.ok(summary, JSON.stringify(store.getRoutingOutcomeEvidence()));
    assert.equal(summary.runs, 2);
    assert.equal(summary.verifiedSuccessRate, 0.5);
    assert.ok(Math.abs((summary.avgCostPerVerifiedSuccessUsd ?? -1) - 0.3) < 1e-9);
  } finally {
    store.close();
  }
});

async function startFakeReviewer() {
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
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model: "reviewer-model",
            choices: [{ message: { content: JSON.stringify({ summary: "ok", issues: [] }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, server, close: () => close(server) };
}

async function startFakeOpenCodeForReview() {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const send = (payload: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (path === "/api/info") return send({ version: "fake" });
    if (/^\/api\/session\/[^/]+\/diff$/.test(path)) return send({ data: [] });
    response.writeHead(404).end("{}");
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, server, close: () => close(server) };
}

test("audit remediation (fixture API): same-model reviewer refused; correction events preserve old contract values", async () => {
  const fakeOc = await startFakeOpenCodeForReview();
  const reviewer = await startFakeReviewer();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-audit-remediation-"));
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fakeOc.url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const provider = await req(base, "POST", "/api/registry/providers", {
      id: "remediation-fixture",
      label: "Remediation Fixture",
      kind: "openai-compatible",
      category: "local",
      baseUrl: reviewer.url,
      model: "reviewer-model",
    });
    assert.equal(provider.status, 201, provider.text);
    const policy = await req(base, "POST", "/api/registry/verification-policies", {
      name: "Remediation reviewer",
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

    function seedTask(sessionProvider: string, sessionModel: string, sessionId: string) {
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
        id: sessionId,
        title: "Task: Fix the multiply bug",
        directory: dir,
        agent: "build",
        providerId: sessionProvider,
        modelId: sessionModel,
        status: "completed",
        latestPrompt: "fixture",
        timeoutMs: 1000,
      });
      store.updateCodingSession(sessionId, {
        review: {
          ...emptyReviewState(),
          checks: [checkResult("passed")],
          checksStatus: "passed",
          checksRanAt: new Date().toISOString(),
          changedFiles: [],
          diffCheckedAt: new Date().toISOString(),
        },
      });
      store.updateTask(task.id, { executionSessionId: sessionId, result: "attempted fix" });
      return task.id;
    }

    // Same provider+model as the reviewer: refused before any reviewer call.
    const sameModelTask = seedTask("remediation-fixture", "reviewer-model", "ses-remed-same");
    const refused = await req(base, "POST", `/api/tasks/${sameModelTask}/model-review`, {});
    assert.equal(refused.status, 400, refused.text);
    assert.match(refused.data.error, /same model that produced/);

    // Correction event preserves old -> new contract values.
    const contractTask = seedTask("opencode", "free-model", "ses-remed-contract");
    const patched = await req(base, "PATCH", `/api/tasks/${contractTask}`, {
      successChecks: [],
      successCondition: "multiply returns the correct product",
    });
    assert.equal(patched.status, 200, patched.text);
    const history = (store.getTask(contractTask) as any).history as Array<{ type: string; message: string }>;
    const correction = history.find((h) => h.type === "user_corrected");
    assert.ok(correction, JSON.stringify(history));
    assert.match(correction.message, /successChecks \[test\] -> \[none\]/);
    assert.match(correction.message, /successCondition "npm test passes" -> "multiply returns the correct product"/);
  } finally {
    await close(app);
    await fakeOc.close();
    await reviewer.close();
    rmSync(dir, { recursive: true, force: true });
    if (saved.url === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = saved.url;
    if (saved.password === undefined) delete process.env.OPENCODE_PASSWORD;
    else process.env.OPENCODE_PASSWORD = saved.password;
    if (saved.file === undefined) delete process.env.OPENCODE_SERVICE_FILE;
    else process.env.OPENCODE_SERVICE_FILE = saved.file;
  }
});

async function startFakeOpenCodeToolRunning() {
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
      if (method === "GET" && path === "/api/session/active") {
        const first = [...sessions.entries()][0];
        const active = first && Date.now() - first[1].promptAt < 4500 ? { [first[0]]: {} } : {};
        return send(200, { data: active });
      }
      if (method === "POST" && path === "/api/session") {
        counter += 1;
        const id = `ses_tool_${counter}`;
        sessions.set(id, { id, title: parsed.title ?? "", agent: parsed.agent, model: parsed.model, promptAt: Date.now(), messages: [] });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) return send(200, { data: { id: "m1" } });
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) {
        const s = sessions.get(msgMatch[1]!);
        if (!s) return send(200, { data: [] });
        const elapsed = Date.now() - s.promptAt;
        if (elapsed < 4500) {
          // One long-running tool: no message/token change, but a tool is running.
          return send(200, {
            data: [
              { id: "m1", type: "user", text: "fix it", time: { created: s.promptAt } },
              {
                id: "m2",
                type: "assistant",
                agent: "build",
                model: s.model,
                cost: 0,
                tokens: { input: 10, output: 0 },
                content: [{ type: "tool", id: "t1", name: "shell", state: { status: "running" } }],
                time: { created: s.promptAt },
              },
            ],
          });
        }
        return send(200, {
          data: [
            { id: "m1", type: "user", text: "fix it", time: { created: s.promptAt } },
            {
              id: "m2",
              type: "assistant",
              agent: "build",
              model: s.model,
              cost: 0,
              tokens: { input: 10, output: 5 },
              content: [{ type: "text", text: "done" }],
              time: { created: s.promptAt + 4600 },
            },
            { id: "m3", type: "idle", outcome: "succeeded", time: { created: s.promptAt + 4700 } },
          ],
        });
      }
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) return send(200, { data: [] });
      const sessMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessMatch) {
        const s = sessions.get(sessMatch[1]!);
        if (!s) return send(404, { message: "not found" });
        const done = Date.now() - s.promptAt >= 4500;
        return send(200, {
          data: {
            ...s,
            outcome: done ? "succeeded" : undefined,
            tokens: done ? { input: 10, output: 5 } : { input: 10, output: 0 },
            cost: 0,
          },
        });
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) return send(200, { data: [] });
      return send(404, { message: `unhandled ${method} ${path}` });
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, server, close: () => close(server) };
}

test("stall guard (fixture API): a running tool is progress — completion after a long tool call is not stalled", async () => {
  const fake = await startFakeOpenCodeToolRunning();
  const restoreEnv = (() => {
    const saved = {
      url: process.env.OPENCODE_SERVER_URL,
      password: process.env.OPENCODE_PASSWORD,
      file: process.env.OPENCODE_SERVICE_FILE,
    };
    process.env.OPENCODE_SERVER_URL = fake.url;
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
  })();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-stall-tool-"));
  mkdirSync(join(dir, "ws"), { recursive: true });
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  store.updateOrchestrationSettings({ defaultTimeoutMs: 12_000 });
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const agent = await req(base, "POST", "/api/agents", {
      name: "Tool Builder",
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
      workspace: join(dir, "ws"),
    });
    assert.equal(created.status, 201, created.text);
    const started = await req(base, "POST", `/api/tasks/${created.data.id}/execute`, {});
    assert.equal(started.status, 202, started.text);
    const deadline = Date.now() + 25000;
    let final: any = null;
    while (Date.now() < deadline) {
      const got = await req(base, "GET", `/api/tasks/${created.data.id}`);
      final = got.data;
      if (["COMPLETED", "FAILED", "REVIEW"].includes(final?.status ?? "")) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(final?.status, "COMPLETED", `long running tool must not stall-fail: ${JSON.stringify(final?.error ?? final?.status)}`);
    assert.ok(!(final?.error ?? "").includes("stalled"));
  } finally {
    await close(app);
    restoreEnv();
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
