import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * Pre-run context receipt checks (deterministic local FIXTURE OpenCode —
 * not live evidence). The receipt previewed on the task detail must match
 * what execution actually receives: same memory selection, same toolbox
 * files, same denied tools. Model/destination remain labelled
 * configured-not-live-checked. UI checks are source assertions.
 */
const appJs = readFileSync("public/app.js", "utf8");

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function req(url: string, method: string, body?: unknown): Promise<{ status: number; data: any; text: string }> {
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

async function startFakeOpenCode() {
  const createBodies: any[] = [];
  const prompts: Array<{ sessionID: string; text: string }> = [];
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
        createBodies.push(parsed);
        counter += 1;
        const id = `ses_receipt_${counter}`;
        sessions.set(id, { id, title: parsed.title ?? "", agent: parsed.agent, model: parsed.model, outcome: undefined, cost: 0, tokens: { input: 0, output: 0 }, messages: [] });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const s = sessions.get(promptMatch[1]!);
        prompts.push({ sessionID: promptMatch[1]!, text: String(parsed.text ?? "") });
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
  return { url: `http://127.0.0.1:${port}`, createBodies, prompts, server, close: () => close(server) };
}

async function waitForTask(base: string, taskId: string, statuses: string[], timeoutMs = 15000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const got = await req(`${base}/api/tasks/${taskId}`, "GET");
    last = got.data;
    if (last?.status && statuses.includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`task ${taskId} did not reach ${statuses.join("|")}; last=${JSON.stringify(last)}`);
}

test("context receipt (fixture API): preview matches what execution actually receives", async () => {
  const fake = await startFakeOpenCode();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-receipt-"));
  const workspace = join(dir, "workspace");
  const playbookDir = join(dir, "playbooks");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(playbookDir, { recursive: true });
  writeFileSync(join(workspace, "TOOLBOX.md"), "TOOLBOX-MARKER-42 multiply fixture notes\n");
  writeFileSync(
    join(playbookDir, "build-widget.md"),
    [
      "# Build Widget",
      "",
      "## Purpose",
      "Build widgets consistently.",
      "",
      "## When to use",
      "Use when asked to build or fix a widget.",
      "",
      "## Toolbox",
      "- `TOOLBOX.md` — fixture toolbox file",
      "",
    ].join("\n"),
  );
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fake.url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const config = loadConfig({ DATA_DIR: join(dir, "data"), PLAYBOOK_DIR: playbookDir, MODEL_PRICING: "" });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const projectA = store.createProject("Receipt A");
    const projectB = store.createProject("Receipt B");
    store.createMemory({ title: "Multiply bug note", content: "multiply returns the wrong answer", source: "manual", projectId: projectA.id, visibility: "project", tags: ["calculator"] });
    store.createMemory({ title: "Office plants", content: "water the plants every monday", source: "manual", projectId: projectA.id, visibility: "project" });
    store.createMemory({ title: "Global note", content: "general guidance for all projects", source: "manual", visibility: "global" });
    store.createMemory({ title: "Multiply other project", content: "multiply guidance for the other project", source: "manual", projectId: projectB.id, visibility: "project" });

    const agent = await req(`${base}/api/agents`, "POST", {
      name: "Receipt Builder",
      role: "builder",
      purpose: "Fixture builder for receipt tests",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
      toolPermissions: { shell: "deny" },
      memoryAccess: "project",
      projectIds: [projectA.id],
      spendingLimitUsd: 0.9,
    });
    assert.equal(agent.status, 201, agent.text);

    const created = await req(`${base}/api/tasks`, "POST", {
      title: "Fix the multiply bug in the calculator",
      description: "multiply() returns the wrong answer for the fixture inputs",
      projectId: projectA.id,
      agentId: agent.data.id,
      workspace,
      playbookId: "build-widget.md",
      budgetLimitUsd: 0.5,
    });
    assert.equal(created.status, 201, created.text);
    const taskId = created.data.id as string;
    // Receipt is a detail-only enrichment, not dumped on every list row.
    assert.equal(created.data.contextReceipt, undefined);

    const detail = await req(`${base}/api/tasks/${taskId}`, "GET");
    const r = detail.data.contextReceipt;
    assert.ok(r, "detail carries contextReceipt");
    // Model: configured only — never claimed live-checked before run.
    assert.equal(r.model.providerId, "opencode");
    assert.equal(r.model.modelId, "free-model");
    assert.equal(r.model.mode, "override");
    assert.match(r.model.state, /configured — live availability/);
    // Agent/runtime.
    assert.equal(r.agent.name, "Receipt Builder");
    assert.match(r.agent.runtime, /opencode/i);
    // Playbook: selected title + resolved toolbox file names only (no contents).
    assert.equal(r.playbook.selected, "Build Widget");
    assert.deepEqual(r.playbook.toolboxFiles, ["TOOLBOX.md"]);
    // Memory: same selection rules execution uses; reasons present, no content.
    const titles = r.memory.memories.map((m: any) => m.title);
    assert.ok(titles.includes("Multiply bug note"), `relevant project note previewed: ${titles}`);
    assert.ok(titles.includes("Global note"), "global note previewed");
    assert.ok(!titles.includes("Office plants"), "irrelevant project note excluded");
    assert.ok(!titles.includes("Multiply other project"), "other-project note excluded");
    assert.ok(r.memory.irrelevantSkipped >= 1);
    for (const m of r.memory.memories) {
      assert.deepEqual(Object.keys(m).sort(), ["reason", "title", "visibility"]);
      assert.ok(m.reason.length > 0);
    }
    // Workspace + tools + privacy + cost.
    assert.equal(r.workspace.resolved, workspace);
    assert.ok(r.tools.deniedTools.includes("shell"), `shell denied in preview: ${r.tools.deniedTools}`);
    assert.equal(r.privacy.effectiveMemoryAccess, "project");
    assert.equal(r.cost.effectiveCeilingUsd, 0.5);
    assert.ok(r.cost.caps.some((c: any) => c.source === "agent" && c.usd === 0.9));
    assert.ok(r.cost.caps.some((c: any) => c.source === "task" && c.usd === 0.5));
    // No usable pricing configured in this scenario: estimate stays unknown.
    assert.equal(r.estimate.usd, null);
    assert.match(r.estimate.state, /unknown/);
    assert.equal(r.estimate.exceedsCeiling, false);

    // Execute: what actually reaches OpenCode must match the receipt preview.
    const started = await req(`${base}/api/tasks/${taskId}/execute`, "POST", {});
    assert.equal(started.status, 202, started.text);
    await waitForTask(base, taskId, ["COMPLETED", "REVIEW"]);
    assert.equal(fake.createBodies.length, 1);
    const rules = fake.createBodies[0].permissions as Array<{ action: string; effect: string }>;
    assert.ok(rules.some((x) => x.action === "shell" && x.effect === "deny"), "denied shell rule reached the session");
    assert.equal(fake.prompts.length, 1);
    const prompt = fake.prompts[0]!.text;
    assert.match(prompt, /TOOLBOX-MARKER-42/, "toolbox file content reached the delegated prompt");
    assert.match(prompt, /Multiply bug note/, "previewed memory reached the prompt");
    assert.match(prompt, /Global note/, "previewed global memory reached the prompt");
    assert.doesNotMatch(prompt, /Multiply other project/, "excluded memory did not reach the prompt");
    const done = await req(`${base}/api/tasks/${taskId}`, "GET");
    const selected = done.data.history.find((h: any) => h.type === "context_selected");
    assert.ok(selected, "context_selected recorded at execution");
    assert.match(selected.message, /Multiply bug note/);
    assert.match(selected.message, /free-model/);
  } finally {
    await close(app).catch(() => {});
    store.close();
    await fake.close();
    if (saved.url === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = saved.url;
    if (saved.password === undefined) delete process.env.OPENCODE_PASSWORD;
    else process.env.OPENCODE_PASSWORD = saved.password;
    if (saved.file !== undefined) process.env.OPENCODE_SERVICE_FILE = saved.file;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cost flow (fixture API): known pricing estimates before run; over-ceiling estimate blocks execution; actuals labelled reported", async () => {
  async function scenario(pricing: string) {
    const fake = await startFakeOpenCode();
    const dir = mkdtempSync(join(tmpdir(), "zenagentic-cost-"));
    const saved = {
      url: process.env.OPENCODE_SERVER_URL,
      password: process.env.OPENCODE_PASSWORD,
      file: process.env.OPENCODE_SERVICE_FILE,
    };
    process.env.OPENCODE_SERVER_URL = fake.url;
    process.env.OPENCODE_PASSWORD = "fixture-password";
    delete process.env.OPENCODE_SERVICE_FILE;
    const config = loadConfig({ DATA_DIR: join(dir, "data"), MODEL_PRICING: pricing });
    const store = new ConversationStore(":memory:");
    const app = createApp(config, { store });
    const port = await listen(app);
    const base = `http://127.0.0.1:${port}`;
    try {
      const agent = await req(`${base}/api/agents`, "POST", {
        name: "Cost Builder",
        role: "builder",
        providerId: "opencode",
        model: "free-model",
        runtimeId: "runtime-opencode",
      });
      assert.equal(agent.status, 201, agent.text);
      const created = await req(`${base}/api/tasks`, "POST", {
        title: "Fix the multiply bug in the calculator",
        description: "multiply() returns the wrong answer for the fixture inputs",
        agentId: agent.data.id,
        workspace: dir,
        budgetLimitUsd: 0.5,
      });
      assert.equal(created.status, 201, created.text);
      const taskId = created.data.id as string;
      const detail = await req(`${base}/api/tasks/${taskId}`, "GET");
      const started = await req(`${base}/api/tasks/${taskId}/execute`, "POST", {});
      let final: any = null;
      if (started.status === 202) {
        final = await waitForTask(base, taskId, ["COMPLETED", "REVIEW", "FAILED"]);
      }
      return { fake, detail: final ?? (await req(`${base}/api/tasks/${taskId}`, "GET")).data, started, cleanup: async () => { await close(app).catch(() => {}); store.close(); await fake.close(); rmSync(dir, { recursive: true, force: true }); } };
    } catch (err) {
      await close(app).catch(() => {});
      store.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
      throw err;
    } finally {
      if (saved.url === undefined) delete process.env.OPENCODE_SERVER_URL;
      else process.env.OPENCODE_SERVER_URL = saved.url;
      if (saved.password === undefined) delete process.env.OPENCODE_PASSWORD;
      else process.env.OPENCODE_PASSWORD = saved.password;
      if (saved.file !== undefined) process.env.OPENCODE_SERVICE_FILE = saved.file;
    }
  }

  // Low known pricing: estimate present and under the ceiling; run completes
  // and actuals are labelled reported (fixture session cost $0, tokens > 0).
  const low = await scenario('{"free-model":{"inputPer1M":10,"outputPer1M":20}}');
  try {
    const r = low.detail.contextReceipt;
    assert.ok(r.estimate.usd > 0, `known pricing yields a positive estimate: ${JSON.stringify(r.estimate)}`);
    assert.ok(r.estimate.usd < 0.5, `low-price estimate under ceiling: ${r.estimate.usd}`);
    assert.equal(r.estimate.exceedsCeiling, false);
    assert.match(r.estimate.basis, /config pricing/);
    assert.equal(low.started.status, 202, low.started.text);
    assert.equal(low.detail.execution.recordedCostState, "reported");
    assert.equal(low.detail.execution.recordedCostUsd, 0);
    assert.ok(low.fake.createBodies.length >= 1);
  } finally {
    await low.cleanup();
  }

  // High known pricing: estimate exceeds the task ceiling; the existing
  // reservation boundary blocks execution before any session is created.
  const high = await scenario('{"free-model":{"inputPer1M":100000,"outputPer1M":100000}}');
  try {
    const r = high.detail.contextReceipt;
    assert.ok(r.estimate.usd > 0.5, `high-price estimate exceeds ceiling: ${r.estimate.usd}`);
    assert.equal(r.estimate.exceedsCeiling, true);
    assert.equal(high.detail.status, "FAILED");
    assert.equal(high.fake.createBodies.length, 0, "over-ceiling execution must not create a session");
    const haystack = `${high.detail.error ?? ""} ${high.detail.history.map((h: any) => h.message).join(" ")}`;
    assert.match(haystack, /spending limit/i);
  } finally {
    await high.cleanup();
  }
});

test("context receipt UI: compact expandable block wired, configured-vs-checked wording present (source checks)", () => {
  assert.match(appJs, /Pre-run context receipt/);
  assert.match(appJs, /contextReceipt/);
  assert.match(appJs, /live availability and exact model checked at run|checked at run/);
  assert.match(appJs, /class="context-receipt"/);
  assert.match(appJs, /Receipt details/);
  assert.match(appJs, /Estimated cost:/);
  assert.match(appJs, /estimate exceeds the configured ceiling/);
  assert.match(appJs, /reported by OpenCode/);
  assert.match(appJs, /unknown \(none recorded\)/);
});
