import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * Integration switch tests with a deterministic fake OpenCode service.
 * They verify the only currently executable integration (OpenCode) really
 * gates tool/coding paths and that enabled/disabled state survives restart.
 */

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

async function startFakeOpenCode(workspace: string) {
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    const send = (status: number, payload?: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(payload === undefined ? "" : JSON.stringify(payload));
    };
    if (path === "/api/info") return send(200, { version: "fake-integration" });
    if (path === "/api/project") return send(200, [{ canonical: workspace, vcs: "git" }]);
    if (path === "/api/model") {
      return send(200, {
        data: [
          {
            id: "free-model",
            modelID: "free-model",
            providerID: "opencode",
            name: "Free",
            type: "chat",
            enabled: true,
            cost: [{ input: 0, output: 0 }],
          },
        ],
      });
    }
    if (path === "/api/agent") {
      return send(200, { data: [{ id: "build", name: "Build", mode: "primary", hidden: false }] });
    }
    if (path === "/api/model/default") {
      return send(200, { data: { id: "free-model", providerID: "opencode", name: "Free" } });
    }
    if (path === "/api/provider") return send(200, { data: [{ id: "opencode", name: "OpenCode" }] });
    if (path === "/api/session/active") return send(200, { data: {} });
    return send(404, { message: `unhandled ${path}` });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    get requests() {
      return requests;
    },
    server,
    close: () => close(server),
  };
}

test("integrations: OpenCode switch persists across restart and actually gates coding/tool requests; other kinds show execution unavailable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-integrations-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const fake = await startFakeOpenCode(workspace);
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fake.url;
  process.env.OPENCODE_PASSWORD = "";
  delete process.env.OPENCODE_SERVICE_FILE;
  const dbPath = join(dir, "data", "zenagentic.db");
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  let store = new ConversationStore(dbPath);
  let app = createApp(config, { store });
  let base = `http://127.0.0.1:${await listen(app)}`;
  try {
    // Seeded OpenCode integration is executable and can be tested safely.
    const initial = await req(`${base}/api/integrations`, "GET");
    assert.equal(initial.status, 200, initial.text);
    const opencode = initial.data.integrations.find((i: any) => i.id === "opencode");
    assert.equal(opencode.enabled, true);
    assert.equal(opencode.executionSupported, true);
    assert.equal(opencode.executionAvailable, true);
    assert.equal(opencode.executionStatus, "available");

    const okTest = await req(`${base}/api/integrations/opencode/test`, "POST");
    assert.equal(okTest.status, 200, okTest.text);
    assert.equal(okTest.data.status.state, "available");
    assert.equal(okTest.data.status.executionAvailable, true);
    assert.equal(okTest.data.integration.lastState, "available");
    assert.ok(fake.requests > 0);

    // Disable: persisted state becomes disabled, execution unavailable, and
    // no OpenCode call is made by status/workspaces/options/session/model paths.
    const disabled = await req(`${base}/api/integrations/opencode`, "PATCH", {
      enabled: false,
    });
    assert.equal(disabled.status, 200, disabled.text);
    assert.equal(disabled.data.enabled, false);
    assert.equal(disabled.data.lastState, "disabled");
    assert.equal(disabled.data.executionAvailable, false);
    assert.equal(disabled.data.executionStatus, "disabled");
    assert.match(disabled.data.executionMessage, /blocked/i);

    const before = fake.requests;
    const status = await req(`${base}/api/coding/status`, "GET");
    assert.equal(status.status, 200);
    assert.equal(status.data.available, false);
    assert.equal(status.data.disabled, true);
    assert.match(status.data.message, /OpenCode integration is disabled/);

    const workspaces = await req(`${base}/api/coding/workspaces`, "GET");
    assert.equal(workspaces.status, 200);
    assert.equal(workspaces.data.opencodeAvailable, false);
    assert.equal(workspaces.data.integrationDisabled, true);

    const options = await req(
      `${base}/api/coding/options?directory=${encodeURIComponent(workspace)}`,
      "GET",
    );
    assert.equal(options.status, 400);
    assert.match(options.data.error, /OpenCode integration is disabled/);

    const opencodeModels = await req(
      `${base}/api/opencode/models?directory=${encodeURIComponent(workspace)}`,
      "GET",
    );
    assert.equal(opencodeModels.status, 400);
    assert.match(opencodeModels.data.error, /OpenCode integration is disabled/);

    const newSession = await req(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "should be blocked",
    });
    assert.equal(newSession.status, 400);
    assert.match(newSession.data.error, /OpenCode integration is disabled/);

    const task = await req(`${base}/api/tasks`, "POST", { title: "Blocked task" });
    assert.equal(task.status, 201, task.text);
    const execute = await req(`${base}/api/tasks/${task.data.id}/execute`, "POST", {});
    assert.equal(execute.status, 400);
    assert.match(execute.data.error, /OpenCode integration is disabled/);

    const disabledTest = await req(`${base}/api/integrations/opencode/test`, "POST");
    assert.equal(disabledTest.data.status.state, "disabled");
    assert.equal(disabledTest.data.status.executionAvailable, false);
    assert.equal(fake.requests, before, "disabled OpenCode integration must not contact OpenCode");

    // Non-OpenCode integration: switch works for its discovery/test check,
    // but API/UI label it unavailable for tool execution (no adapter exists).
    const localExe = await req(`${base}/api/integrations`, "POST", {
      id: "node-tool",
      name: "Node tool",
      kind: "local-executable",
      transport: "process",
      command: process.execPath,
      capabilities: ["local-tool"],
      enabled: true,
    });
    assert.equal(localExe.status, 201, localExe.text);
    assert.equal(localExe.data.enabled, true);
    assert.equal(localExe.data.executionSupported, false);
    assert.equal(localExe.data.executionAvailable, false);
    assert.equal(localExe.data.executionStatus, "unavailable");
    assert.match(localExe.data.executionMessage, /no tool\/runtime adapter/i);
    const exeTest = await req(`${base}/api/integrations/node-tool/test`, "POST");
    // Discovery only: found on disk, but not connected/available (no adapter).
    assert.equal(exeTest.data.status.state, "discovered");
    assert.equal(exeTest.data.status.connected, false);
    assert.equal(exeTest.data.status.executionAvailable, false);
    assert.equal(exeTest.data.integration.executionAvailable, false);

    const localDisabled = await req(`${base}/api/integrations/node-tool`, "PATCH", {
      enabled: false,
    });
    assert.equal(localDisabled.data.enabled, false);
    assert.equal(localDisabled.data.lastState, "disabled");
    assert.equal(localDisabled.data.executionAvailable, false);
    const localDisabledTest = await req(`${base}/api/integrations/node-tool/test`, "POST");
    assert.equal(localDisabledTest.data.status.state, "disabled");

    // Restart on the same database: disabled state persists and still gates OpenCode.
    await close(app);
    store.close();
    store = new ConversationStore(dbPath);
    app = createApp(config, { store });
    base = `http://127.0.0.1:${await listen(app)}`;
    const restarted = await req(`${base}/api/integrations`, "GET");
    const ocRestart = restarted.data.integrations.find((i: any) => i.id === "opencode");
    const exeRestart = restarted.data.integrations.find((i: any) => i.id === "node-tool");
    assert.equal(ocRestart.enabled, false);
    assert.equal(ocRestart.lastState, "disabled");
    assert.equal(ocRestart.executionAvailable, false);
    assert.equal(exeRestart.enabled, false);
    assert.equal(exeRestart.lastState, "disabled");
    assert.equal(exeRestart.executionAvailable, false);

    const beforeRestartCheck = fake.requests;
    const statusAfterRestart = await req(`${base}/api/coding/status`, "GET");
    assert.equal(statusAfterRestart.data.disabled, true);
    const optionsAfterRestart = await req(
      `${base}/api/coding/options?directory=${encodeURIComponent(workspace)}`,
      "GET",
    );
    assert.equal(optionsAfterRestart.status, 400);
    assert.match(optionsAfterRestart.data.error, /OpenCode integration is disabled/);
    assert.equal(
      fake.requests,
      beforeRestartCheck,
      "still-disabled integration must not contact OpenCode after restart",
    );

    // Re-enabling clears the stale disabled last state and restores use.
    const reenabled = await req(`${base}/api/integrations/opencode`, "PATCH", {
      enabled: true,
    });
    assert.equal(reenabled.data.enabled, true);
    assert.equal(reenabled.data.lastState, "unchecked");
    assert.equal(reenabled.data.executionAvailable, true);
    const optionsAgain = await req(
      `${base}/api/coding/options?directory=${encodeURIComponent(workspace)}`,
      "GET",
    );
    assert.equal(optionsAgain.status, 200, optionsAgain.text);
    assert.equal(optionsAgain.data.models[0].id, "free-model");
    assert.ok(fake.requests > beforeRestartCheck);
    const testAgain = await req(`${base}/api/integrations/opencode/test`, "POST");
    assert.equal(testAgain.data.status.state, "available");
  } finally {
    await close(app).catch(() => {});
    try {
      store.close();
    } catch {
      /* already closed */
    }
    await fake.close();
    for (const [k, v] of [
      ["OPENCODE_SERVER_URL", saved.url],
      ["OPENCODE_PASSWORD", saved.password],
      ["OPENCODE_SERVICE_FILE", saved.file],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("integrations UI (source checks): unavailable execution is labelled and disabled OpenCode is honest", () => {
  const app = readFileSync("public/app.js", "utf8");
  assert.match(app, /unavailable for tool execution/);
  assert.match(app, /integrationExecutionChipHtml/);
  assert.match(app, /integrationExecutionLineHtml/);
  assert.match(app, /execution unavailable/);
  assert.match(app, /execution disabled/);
  assert.match(app, /OpenCode integration is disabled\./);
  assert.match(app, /no tool\/runtime adapter is implemented/);
});
