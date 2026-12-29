import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * User-selected read-only MCP tools for tasks (fixture MCP stdio server +
 * fixture OpenCode HTTP server — no live services). Verifies: unavailable
 * by default, preview shows the selection without calling, read-only calls
 * reach the delegated prompt, non-read-only tools are never called, and
 * successes/failures land in task history without arguments or credentials.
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

const FIXTURE_SERVER = `
import { appendFileSync } from "node:fs";
const logPath = process.argv[2];
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === undefined) continue;
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
    const fail = (code, message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code, message } }) + "\\n");
    if (msg.method === "initialize") {
      reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fixture-mcp", version: "1.0.0" } });
    } else if (msg.method === "tools/list") {
      reply({ tools: [
        { name: "echo", description: "Echo text back", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
        { name: "boom", description: "Always fails", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
        { name: "writeFile", description: "Write a file (write-capable)", inputSchema: { type: "object" } },
      ]});
    } else if (msg.method === "tools/call") {
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      if (logPath) appendFileSync(logPath, String(name) + "\\n");
      if (name === "echo") reply({ content: [{ type: "text", text: "echo:" + String(args.text ?? "") }] });
      else if (name === "boom") reply({ isError: true, content: [{ type: "text", text: "boom failure" }] });
      else if (name === "writeFile") reply({ content: [{ type: "text", text: "wrote:" + String(args.path ?? "") }] });
      else fail(-32602, "unknown tool: " + String(name));
    } else {
      fail(-32601, "method not found: " + String(msg.method));
    }
  }
});
`;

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
      if (method === "GET" && path === "/api/model") return send(200, { data: [{ id: "free-model", modelID: "free-model", providerID: "opencode", name: "Free", type: "chat", enabled: true, cost: [{ input: 0, output: 0 }] }] });
      if (method === "GET" && path === "/api/model/default") return send(200, { data: { id: "free-model", providerID: "opencode", name: "Free" } });
      if (method === "GET" && path === "/api/provider") return send(200, { data: [{ id: "opencode", name: "OpenCode" }] });
      if (method === "GET" && path === "/api/session/active") return send(200, { data: {} });
      if (method === "POST" && path === "/api/session") {
        createBodies.push(parsed);
        counter += 1;
        const id = `ses_mcp_${counter}`;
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
    const got = await req(base, "GET", `/api/tasks/${taskId}`);
    last = got.data;
    if (last?.status && statuses.includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`task ${taskId} did not reach ${statuses.join("|")}; last=${JSON.stringify(last)}`);
}

test("mcp tasks (fixture API): selected read-only tools run server-side into the prompt; write tools never called; default off", async () => {
  const fake = await startFakeOpenCode();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-mcp-tasks-"));
  const fixturePath = join(dir, "fixture-mcp.mjs");
  const logPath = join(dir, "calls.log");
  writeFileSync(fixturePath, FIXTURE_SERVER);
  mkdirSync(join(dir, "work"), { recursive: true });
  const readLog = () => (existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean) : []);
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fake.url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  const callLog = () => readLog();
  try {
    const integration = await req(base, "POST", "/api/integrations", {
      id: "fixture-mcp",
      name: "Fixture MCP",
      kind: "mcp",
      transport: "stdio",
      command: `${process.execPath} ${fixturePath} ${logPath}`,
      permissions: { effect: "allow" },
      installed: true,
      configured: true,
      enabled: true,
    });
    assert.equal(integration.status, 201, integration.text);
    const tested = await req(base, "POST", "/api/integrations/fixture-mcp/test");
    assert.deepEqual([...tested.data.integration.capabilities].sort(), ["boom", "echo", "writeFile"]);

    const agent = await req(base, "POST", "/api/agents", {
      name: "MCP Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
    });
    assert.equal(agent.status, 201, agent.text);
    const agentId = agent.data.id as string;
    const workspace = join(dir, "work");

    // Creation validation: unknown tool/integration rejected before any run.
    const badTool = await req(base, "POST", "/api/tasks", {
      title: "Bad tool task title",
      agentId,
      workspace,
      mcpToolCalls: [{ integrationId: "fixture-mcp", tool: "nope", arguments: {} }],
    });
    assert.equal(badTool.status, 400, badTool.text);
    assert.match(badTool.data.error, /Unknown MCP tool/);
    const badServer = await req(base, "POST", "/api/tasks", {
      title: "Bad server task title",
      agentId,
      workspace,
      mcpToolCalls: [{ integrationId: "no-such-server", tool: "echo", arguments: {} }],
    });
    assert.equal(badServer.status, 400, badServer.text);

    // 1) Read-only selection: receipt previews it without calling; execution fetches it into the prompt.
    const t1 = await req(base, "POST", "/api/tasks", {
      title: "Echo marker task for fixture",
      agentId,
      workspace,
      mcpToolCalls: [{ integrationId: "fixture-mcp", tool: "echo", arguments: { text: "hello-marker" } }],
    });
    assert.equal(t1.status, 201, t1.text);
    const t1Id = t1.data.id as string;
    const before = (await req(base, "GET", `/api/tasks/${t1Id}`)).data;
    assert.equal(before.contextReceipt.mcp.calls.length, 1);
    assert.equal(before.contextReceipt.mcp.calls[0].tool, "echo");
    assert.equal(before.contextReceipt.mcp.calls[0].server, "Fixture MCP");
    assert.match(before.contextReceipt.mcp.state, /not executed in preview/);
    assert.deepEqual(callLog(), [], "preview must not call the MCP server");
    const exec1 = await req(base, "POST", `/api/tasks/${t1Id}/execute`, {});
    assert.equal(exec1.status, 202, exec1.text);
    await waitForTask(base, t1Id, ["COMPLETED", "REVIEW"]);
    assert.ok(fake.prompts.some((p) => p.text.includes("echo:hello-marker")), "MCP result reached the delegated prompt");
    assert.deepEqual(callLog(), ["echo"]);
    const done1 = await req(base, "GET", `/api/tasks/${t1Id}`);
    assert.ok(done1.data.history.some((h: any) => h.type === "mcp_tool_called"));
    assert.ok(!JSON.stringify(done1.data.history).includes("hello-marker"), "history records counts, not arguments/results");

    // 2) Write-capable tool (no readOnlyHint): never called; skipped event; task still completes.
    const t2 = await req(base, "POST", "/api/tasks", {
      title: "Write tool task for fixture",
      agentId,
      workspace,
      mcpToolCalls: [{ integrationId: "fixture-mcp", tool: "writeFile", arguments: { path: "x.txt" } }],
    });
    const t2Id = t2.data.id as string;
    const exec2 = await req(base, "POST", `/api/tasks/${t2Id}/execute`, {});
    assert.equal(exec2.status, 202, exec2.text);
    await waitForTask(base, t2Id, ["COMPLETED", "REVIEW"]);
    assert.deepEqual(callLog(), ["echo"], "write-capable tool must not be called");
    assert.ok(fake.prompts.some((p) => /writeFile/.test(p.text) && /not declared read-only|skipped/.test(p.text)));
    const done2 = await req(base, "GET", `/api/tasks/${t2Id}`);
    assert.ok(done2.data.history.some((h: any) => h.type === "mcp_tool_skipped"));

    // 3) Failing read-only tool: recorded failure, task still completes.
    const t3 = await req(base, "POST", "/api/tasks", {
      title: "Boom tool task for fixture",
      agentId,
      workspace,
      mcpToolCalls: [{ integrationId: "fixture-mcp", tool: "boom", arguments: {} }],
    });
    const t3Id = t3.data.id as string;
    await req(base, "POST", `/api/tasks/${t3Id}/execute`, {});
    await waitForTask(base, t3Id, ["COMPLETED", "REVIEW"]);
    const done3 = await req(base, "GET", `/api/tasks/${t3Id}`);
    assert.ok(done3.data.history.some((h: any) => h.type === "mcp_tool_failed"));

    // 4) Default off: no selection, no calls, receipt empty.
    const t4 = await req(base, "POST", "/api/tasks", {
      title: "Plain task without mcp selection",
      agentId,
      workspace,
    });
    const t4Id = t4.data.id as string;
    const before4 = (await req(base, "GET", `/api/tasks/${t4Id}`)).data;
    assert.deepEqual(before4.contextReceipt.mcp.calls, []);
    const logBefore = callLog().length;
    await req(base, "POST", `/api/tasks/${t4Id}/execute`, {});
    await waitForTask(base, t4Id, ["COMPLETED", "REVIEW"]);
    assert.equal(callLog().length, logBefore, "no MCP calls without selection");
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

test("mcp task UI: selection controls and receipt lines are wired (source checks)", () => {
  assert.match(appJs, /taskMcpIntegration/);
  assert.match(appJs, /Add selected MCP tool/);
  assert.match(appJs, /data-mcp-remove/);
  assert.match(appJs, /MCP tools:/);
  assert.match(appJs, /read-only are called, server-side, at run/);
});
