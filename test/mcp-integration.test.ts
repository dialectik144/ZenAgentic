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
 * Real MCP-over-stdio integration checks against a disposable fixture MCP
 * server (a small Node script speaking JSON-RPC over stdio). No paid calls
 * and no credential exposure: the fixture secret is passed to the child by
 * env var *name* only and never appears in API responses.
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

const FIXTURE_SERVER = `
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
        { name: "echo", description: "Echo text back", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
        { name: "add", description: "Add two numbers", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } } },
        { name: "hasSecret", description: "Reports whether FIXTURE_SECRET reached the environment", inputSchema: { type: "object", properties: {} } },
      ]});
    } else if (msg.method === "tools/call") {
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      if (name === "echo") {
        if (args.boom) reply({ isError: true, content: [{ type: "text", text: "boom failure" }] });
        else reply({ content: [{ type: "text", text: "echo:" + String(args.text ?? "") }] });
      } else if (name === "add") {
        reply({ content: [{ type: "text", text: String(Number(args.a ?? 0) + Number(args.b ?? 0)) }] });
      } else if (name === "hasSecret") {
        reply({ content: [{ type: "text", text: process.env.FIXTURE_SECRET ? "yes" : "no" }] });
      } else {
        fail(-32602, "unknown tool: " + String(name));
      }
    } else {
      fail(-32601, "method not found: " + String(msg.method));
    }
  }
});
`;

const HANG_SERVER = `
process.stdin.resume();
setTimeout(() => {}, 60000);
`;

test("MCP integration: real handshake discovers tools; calls enforce enabled/permission/capability state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-mcp-"));
  const fixturePath = join(dir, "fixture-mcp.mjs");
  const hangPath = join(dir, "fixture-hang.mjs");
  writeFileSync(fixturePath, FIXTURE_SERVER);
  writeFileSync(hangPath, HANG_SERVER);
  mkdirSync(join(dir, "work"), { recursive: true });
  const secret = "fixture-secret-value-12345";
  process.env.FIXTURE_SECRET = secret;

  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const created = await req(base, "POST", "/api/integrations", {
      id: "fixture-mcp",
      name: "Fixture MCP",
      kind: "mcp",
      transport: "stdio",
      command: `${process.execPath} ${fixturePath}`,
      authType: "env",
      authEnv: "FIXTURE_SECRET",
      permissions: { effect: "allow" },
      installed: true,
      configured: true,
      enabled: true,
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.executionSupported, true);
    // Unchecked: truthful "run Test" availability, not fabricated readiness.
    assert.equal(created.data.executionAvailable, false);

    const tested = await req(base, "POST", "/api/integrations/fixture-mcp/test");
    assert.equal(tested.status, 200, tested.text);
    assert.equal(tested.data.status.state, "available");
    assert.equal(tested.data.status.connected, true);
    assert.equal(tested.data.status.available, true);
    assert.deepEqual([...tested.data.integration.capabilities].sort(), ["add", "echo", "hasSecret"]);
    assert.equal(tested.data.integration.executionAvailable, true);
    assert.equal(tested.text.includes(secret), false);

    const echo = await req(base, "POST", "/api/integrations/fixture-mcp/call", { tool: "echo", arguments: { text: "hello" } });
    assert.equal(echo.status, 200, echo.text);
    assert.match(echo.data.result.content[0].text, /echo:hello/);
    const add = await req(base, "POST", "/api/integrations/fixture-mcp/call", { tool: "add", arguments: { a: 2, b: 3 } });
    assert.equal(add.data.result.content[0].text, "5");
    const secretCall = await req(base, "POST", "/api/integrations/fixture-mcp/call", { tool: "hasSecret", arguments: {} });
    assert.equal(secretCall.data.result.content[0].text, "yes");
    assert.equal(secretCall.text.includes(secret), false);

    // Unknown tool: rejected against the discovered capability list.
    const unknown = await req(base, "POST", "/api/integrations/fixture-mcp/call", { tool: "nope", arguments: {} });
    assert.equal(unknown.status, 400);
    assert.match(unknown.data.error, /unknown tool|not in/i);

    // Tool-level error surfaces as an error, not a fabricated success.
    const boom = await req(base, "POST", "/api/integrations/fixture-mcp/call", { tool: "echo", arguments: { boom: true } });
    assert.equal(boom.status, 502);
    assert.match(boom.data.error, /boom failure/);

    // Permission gate: effect other than explicit allow denies execution.
    await req(base, "PATCH", "/api/integrations/fixture-mcp", { permissions: { effect: "ask" } });
    const denied = await req(base, "POST", "/api/integrations/fixture-mcp/call", { tool: "echo", arguments: { text: "x" } });
    assert.equal(denied.status, 403);
    assert.match(denied.data.error, /permission/i);

    // Disabled gate.
    await req(base, "PATCH", "/api/integrations/fixture-mcp", { permissions: { effect: "allow" }, enabled: false });
    const disabled = await req(base, "POST", "/api/integrations/fixture-mcp/call", { tool: "echo", arguments: { text: "x" } });
    assert.equal(disabled.status, 409);
    assert.match(disabled.data.error, /disabled/i);
    await req(base, "PATCH", "/api/integrations/fixture-mcp", { enabled: true });

    // Non-MCP kinds have no call adapter.
    const local = await req(base, "POST", "/api/integrations", {
      id: "plain-exe",
      name: "Plain Exe",
      kind: "local-executable",
      transport: "process",
      command: process.execPath,
      permissions: { effect: "allow" },
      installed: true,
      configured: true,
      enabled: true,
    });
    assert.equal(local.data.executionSupported, false);
    const wrongKind = await req(base, "POST", "/api/integrations/plain-exe/call", { tool: "echo", arguments: {} });
    assert.equal(wrongKind.status, 400);
    assert.match(wrongKind.data.error, /MCP|unsupported/i);
  } finally {
    await close(appServer);
    store.close();
    delete process.env.FIXTURE_SECRET;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP integration: missing executable, hang timeout and local-executable discovery stay truthful", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-mcp-fail-"));
  const hangPath = join(dir, "fixture-hang.mjs");
  writeFileSync(hangPath, HANG_SERVER);
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    await req(base, "POST", "/api/integrations", {
      id: "missing-mcp",
      name: "Missing MCP",
      kind: "mcp",
      transport: "stdio",
      command: "/definitely/not/a/real-mcp-server-zenagentic",
      installed: true,
      configured: true,
      enabled: true,
    });
    const missing = await req(base, "POST", "/api/integrations/missing-mcp/test");
    assert.equal(missing.data.status.state, "not-installed");
    assert.equal(missing.data.status.connected, false);
    assert.equal(missing.data.status.available, false);
    assert.equal(missing.data.integration.executionAvailable, false);

    await req(base, "POST", "/api/integrations", {
      id: "hang-mcp",
      name: "Hang MCP",
      kind: "mcp",
      transport: "stdio",
      command: `${process.execPath} ${hangPath}`,
      config: { timeoutMs: 300 },
      installed: true,
      configured: true,
      enabled: true,
    });
    const started = Date.now();
    const hung = await req(base, "POST", "/api/integrations/hang-mcp/test");
    const elapsed = Date.now() - started;
    assert.equal(hung.data.status.state, "failed");
    assert.equal(hung.data.status.connected, false);
    assert.match(hung.data.status.message, /timed out/i);
    assert.ok(elapsed < 4000, `hang test took ${elapsed}ms`);

    // Local executables are discovered, not claimed connected/available.
    await req(base, "POST", "/api/integrations", {
      id: "plain-exe-2",
      name: "Plain Exe 2",
      kind: "local-executable",
      transport: "process",
      command: process.execPath,
      installed: true,
      configured: true,
      enabled: true,
    });
    const local = await req(base, "POST", "/api/integrations/plain-exe-2/test");
    assert.equal(local.data.status.state, "discovered");
    assert.equal(local.data.status.connected, false);
    assert.equal(local.data.status.available, false);
    assert.equal(local.data.integration.executionAvailable, false);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP spawn plan: Windows .cmd launchers go through cmd.exe, everything else spawns directly", async () => {
  const { mcpSpawnPlan, parseMcpCommand } = await import("../src/mcp.js");
  assert.deepEqual(parseMcpCommand(`"C:\\Program Files\\node\\npx.cmd" -y my-server`), {
    exe: "C:\\Program Files\\node\\npx.cmd",
    args: ["-y", "my-server"],
  });
  const win = mcpSpawnPlan("win32", "C:\\tools\\npx.cmd", ["-y", "my-server"], "C:\\Windows\\System32\\cmd.exe");
  assert.equal(win.command, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(win.args, ["/d", "/s", "/c", '"C:\\tools\\npx.cmd" "-y" "my-server"']);
  // Plain executables and non-Windows platforms spawn directly (no shell).
  assert.deepEqual(mcpSpawnPlan("win32", "C:\\tools\\server.exe", ["--port", "1"]), {
    command: "C:\\tools\\server.exe",
    args: ["--port", "1"],
  });
  assert.deepEqual(mcpSpawnPlan("linux", "/usr/bin/npx.cmd", ["-y"]), {
    command: "/usr/bin/npx.cmd",
    args: ["-y"],
  });
});

test("MCP integration UI (source checks): call controls and stdio execution copy are wired", () => {
  const appJs = readFileSync("public/app.js", "utf8");
  assert.match(appJs, /data-call-integration/);
  assert.match(appJs, /\/call`/);
  assert.match(appJs, /MCP stdio/);
});
