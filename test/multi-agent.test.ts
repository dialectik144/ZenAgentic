import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import {
  buildDelegatedTaskPrompt,
  computeEffectiveToolPolicy,
  selectMemoriesForAgent,
} from "../src/orchestrator.js";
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Deterministic fake OpenCode v2 service for task orchestration tests
// ---------------------------------------------------------------------------

function createFakeOpenCode(password: string) {
  const expectedAuth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  let counter = 0;
  const sessions = new Map<string, any>();
  const running = new Set<string>();
  const permissions = new Map<string, any[]>();
  const messages = new Map<string, any[]>();
  const diffs = new Map<string, any[]>();
  const createBodies: any[] = [];
  const prompts: Array<{ sessionID: string; text: string }> = [];
  const replies: Array<{ sessionID: string; requestId: string; decision: string; message?: string }> = [];
  const interrupts: string[] = [];

  function ensureMaps(id: string) {
    if (!permissions.has(id)) permissions.set(id, []);
    if (!messages.has(id)) messages.set(id, []);
    if (!diffs.has(id)) diffs.set(id, []);
  }

  function addIdle(id: string, outcome: string, error?: unknown) {
    messages.get(id)!.push({
      id: `msg_idle_${messages.get(id)!.length + 1}`,
      type: "idle",
      outcome,
      ...(error ? { error } : {}),
      time: { created: Date.now() },
    });
    const session = sessions.get(id);
    if (session) session.outcome = outcome;
  }

  function addAssistant(id: string, content: any[], tokens = { input: 60, output: 15, reasoning: 0 }) {
    const session = sessions.get(id);
    messages.get(id)!.push({
      id: `msg_assistant_${messages.get(id)!.length + 1}`,
      type: "assistant",
      agent: "build",
      model: session?.model ?? { providerID: "opencode", id: "free-model" },
      cost: 0.0001,
      tokens: { ...tokens, cache: { read: 0, write: 0 } },
      content,
      time: { created: Date.now() },
    });
  }

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = request.method ?? "GET";
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const body = rawBody ? JSON.parse(rawBody) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) {
          response.writeHead(204);
          response.end();
          return;
        }
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };

      if (path === "/v1/models") {
        send(200, { data: [{ id: "free-model" }] });
        return;
      }
      if (request.headers.authorization !== expectedAuth) {
        send(401, { _tag: "UnauthorizedError", message: "Authentication required" });
        return;
      }

      if (method === "GET" && path === "/api/info") {
        send(200, { version: "2.7.0", pid: process.pid });
        return;
      }
      if (method === "GET" && path === "/api/project") {
        send(200, []);
        return;
      }
      if (method === "GET" && path === "/api/agent") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: [
            { id: "build", name: "Build", mode: "primary", hidden: false, description: "Builder" },
            { id: "plan", name: "Plan", mode: "primary", hidden: false, description: "Planner" },
          ],
        });
        return;
      }
      if (method === "GET" && path === "/api/model") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: [
            {
              id: "free-model",
              modelID: "free-model",
              providerID: "opencode",
              name: "Free Model",
              type: "chat",
              enabled: true,
              cost: [{ input: 0, output: 0 }],
            },
          ],
        });
        return;
      }
      if (method === "GET" && path === "/api/model/default") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: { id: "free-model", providerID: "opencode", name: "Free Model" },
        });
        return;
      }
      if (method === "GET" && path === "/api/provider") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: [{ id: "opencode", name: "OpenCode" }],
        });
        return;
      }
      if (method === "GET" && path === "/api/session/active") {
        const data: Record<string, { type: string }> = {};
        for (const id of running) data[id] = { type: "running" };
        send(200, { data });
        return;
      }
      if (method === "POST" && path === "/api/session") {
        createBodies.push(body);
        counter += 1;
        const id = `ses_ma_${counter}`;
        sessions.set(id, {
          id,
          title: body.title ?? "",
          agent: body.agent,
          model: body.model,
          outcome: undefined,
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now(), updated: Date.now() },
        });
        ensureMaps(id);
        send(200, { data: sessions.get(id) });
        return;
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) {
        send(200, { data: messages.get(msgMatch[1]!) ?? [] });
        return;
      }
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) {
        send(200, { data: permissions.get(permMatch[1]!) ?? [] });
        return;
      }
      const replyMatch = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(path);
      if (method === "POST" && replyMatch) {
        const sessionID = replyMatch[1]!;
        const requestId = replyMatch[2]!;
        replies.push({ sessionID, requestId, decision: body.decision, message: body.message });
        const list = permissions.get(sessionID) ?? [];
        const pending = list.find((p) => p.id === requestId);
        permissions.set(
          sessionID,
          list.filter((p) => p.id !== requestId),
        );
        if (pending) {
          const session = sessions.get(sessionID)!;
          const title = String(session.title ?? "").toLowerCase();
          if (title.includes("fix") && session.outcome === undefined) {
            if (pending.action === "edit") {
              if (body.decision === "once") {
                addAssistant(sessionID, [
                  {
                    type: "tool",
                    id: "edit1",
                    name: "edit",
                    state: {
                      status: "completed",
                      input: { path: "src/sum.js" },
                      content: [{ type: "text", text: "Edited src/sum.js" }],
                    },
                  },
                ]);
                permissions.set(sessionID, [
                  {
                    id: `per_${sessionID}_2`,
                    sessionID,
                    action: "shell",
                    resources: ["npm test"],
                    save: ["npm test *"],
                  },
                ]);
              } else {
                addAssistant(sessionID, [
                  {
                    type: "tool",
                    id: "edit1",
                    name: "edit",
                    state: {
                      status: "error",
                      input: { path: "src/sum.js" },
                      error: { message: "Rejected by user" },
                    },
                  },
                ]);
                running.delete(sessionID);
                session.outcome = "succeeded";
                addIdle(sessionID, "succeeded");
              }
            } else if (pending.action === "shell") {
              if (body.decision === "once") {
                addAssistant(sessionID, [
                  {
                    type: "tool",
                    id: "shell1",
                    name: "shell",
                    state: {
                      status: "completed",
                      input: { command: "npm test" },
                      content: [{ type: "text", text: "pass 1\nfail 0" }],
                    },
                  },
                  { type: "text", text: "Build result: fixed sum() and tests pass" },
                ]);
                diffs.set(sessionID, [
                  {
                    file: "src/sum.js",
                    patch: "--- a/src/sum.js\n+++ b/src/sum.js\n-return a + b;\n+return a + b; // fixed",
                    additions: 1,
                    deletions: 1,
                    status: "modified",
                  },
                ]);
                running.delete(sessionID);
                session.outcome = "succeeded";
                session.tokens = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
                session.cost = 0.0001;
                addIdle(sessionID, "succeeded");
              } else {
                running.delete(sessionID);
                session.outcome = "failed";
                addIdle(sessionID, "failed", { message: "Shell rejected" });
              }
            }
          } else if (pending.action === "shell") {
            permissions.set(sessionID, []);
            running.delete(sessionID);
            session.outcome = "succeeded";
            addAssistant(sessionID, [
              {
                type: "tool",
                id: "shell1",
                name: "shell",
                state: {
                  status: "completed",
                  input: { command: pending.resources?.[0] ?? "sleep" },
                  content: [{ type: "text", text: "finished" }],
                },
              },
            ]);
            addIdle(sessionID, "succeeded");
          }
        }
        send(204);
        return;
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const sessionID = promptMatch[1]!;
        const text = String(body.text ?? "");
        prompts.push({ sessionID, text });
        const msgs = messages.get(sessionID)!;
        msgs.push({
          id: `msg_user_${msgs.length + 1}`,
          type: "user",
          text,
          time: { created: Date.now() },
        });
        const session = sessions.get(sessionID)!;
        const title = String(session.title ?? "").toLowerCase();
        if (title.includes("hang")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "shell",
              resources: ["sleep 30"],
              save: ["sleep *"],
            },
          ]);
        } else if (title.includes("fail")) {
          addAssistant(sessionID, [{ type: "text", text: "The task failed." }]);
          session.tokens = { input: 20, output: 5, reasoning: 0, cache: { read: 0, write: 0 } };
          session.cost = 0.00002;
          session.outcome = "failed";
          addIdle(sessionID, "failed", { message: "simulated failure" });
        } else if (title.includes("review")) {
          addAssistant(sessionID, [
            {
              type: "tool",
              id: "read1",
              name: "read",
              state: {
                status: "completed",
                input: { path: "src/sum.js" },
                content: [{ type: "text", text: "read file" }],
              },
            },
            { type: "text", text: "Review result: verified fix and tests" },
          ]);
          session.tokens = { input: 50, output: 10, reasoning: 0, cache: { read: 0, write: 0 } };
          session.cost = 0.00005;
          session.outcome = "succeeded";
          addIdle(sessionID, "succeeded");
        } else if (title.includes("fix")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "edit",
              resources: ["src/sum.js"],
              save: ["*"],
              metadata: {
                files: [
                  {
                    file: "src/sum.js",
                    patch: "--- a/src/sum.js\n+++ b/src/sum.js\n-return a + b;\n+return a * b;",
                    status: "modified",
                  },
                ],
              },
            },
          ]);
        } else {
          addAssistant(sessionID, [
            {
              type: "tool",
              id: "read1",
              name: "read",
              state: {
                status: "completed",
                input: { path: "README.md" },
                content: [{ type: "text", text: "read file" }],
              },
            },
            { type: "text", text: "Plan result: fix multiply in src/sum.js" },
          ]);
          session.tokens = { input: 40, output: 8, reasoning: 0, cache: { read: 0, write: 0 } };
          session.cost = 0.00004;
          session.outcome = "succeeded";
          addIdle(sessionID, "succeeded");
        }
        send(200, { data: { id: `msg_user_${msgs.length}`, sessionID, type: "user" } });
        return;
      }
      const interruptMatch = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path);
      if (method === "POST" && interruptMatch) {
        const sessionID = interruptMatch[1]!;
        interrupts.push(sessionID);
        const wasActive = running.has(sessionID) || (permissions.get(sessionID) ?? []).length > 0;
        if (wasActive) {
          running.delete(sessionID);
          permissions.set(sessionID, []);
          const session = sessions.get(sessionID)!;
          session.outcome = "interrupted";
          addIdle(sessionID, "interrupted");
        }
        send(200, { interrupted: wasActive });
        return;
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) {
        send(200, { data: diffs.get(diffMatch[1]!) ?? [] });
        return;
      }
      const sessionMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessionMatch) {
        const session = sessions.get(sessionMatch[1]!);
        if (!session) {
          send(404, { _tag: "SessionNotFoundError", message: "Session not found" });
          return;
        }
        send(200, { data: session });
        return;
      }
      send(404, { _tag: "NotFoundError", message: `Not found: ${method} ${path}` });
    });
  });

  return {
    server,
    createBodies,
    prompts,
    replies,
    interrupts,
    sessions,
    running,
    permissions,
    messages,
    ensureMaps,
    addIdle,
    async start() {
      await listen(server);
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
  };
}

// ---------------------------------------------------------------------------
// Pure orchestrator helpers
// ---------------------------------------------------------------------------

test("orchestrator helpers: tool policy intersection and scoped memory selection", () => {
  const store = new ConversationStore(":memory:");
  try {
    const globalTools = store.listTools();
    const projectA = store.createProject("A");
    const parent = store.createAgent({
      name: "Parent",
      role: "planner",
      toolPermissions: { shell: "deny", webfetch: "ask" },
      memoryAccess: "project",
      contextBudget: 300,
      projectIds: [projectA.id],
    });
    const child = store.createAgent({
      name: "Child",
      role: "builder",
      toolPermissions: { shell: "allow", edit: "ask" },
      memoryAccess: "all",
      contextBudget: 1000,
      projectIds: [],
    });
    const policy = computeEffectiveToolPolicy({ globalTools, agentChain: [parent, child] });
    assert.equal(policy.policy.shell, "deny"); // child cannot expand parent deny to allow
    assert.equal(policy.policy.edit, "ask");
    assert.equal(policy.policy.read, "allow");
    assert.equal(policy.policy.external_directory, undefined); // baseline rules still deny it in server
    assert.ok(
      policy.openCodeRules.some(
        (r) => r.action === "shell" && r.resource === "*" && r.effect === "deny",
      ),
    );
    assert.ok(policy.deniedTools.includes("shell"));

    // Memory selection applies the most restrictive chain access and project scope.
    const projectB = store.createProject("B");
    store.createMemory({ title: "GLOBAL", content: "multiply calculation guidance", visibility: "global" });
    store.createMemory({ title: "PROJECT_A", content: "multiply calculation project guidance", projectId: projectA.id, visibility: "project" });
    store.createMemory({ title: "PROJECT_B", content: "multiply calculation other project", projectId: projectB.id, visibility: "project" });
    store.createMemory({ title: "PRIVATE", content: "multiply calculation private", projectId: projectA.id, visibility: "private" });
    const task = store.createTask({ title: "Repair the multiply calculation", projectId: projectA.id });
    const selection = selectMemoriesForAgent({
      store,
      agent: child,
      task,
      agentChain: [parent, child],
    });
    assert.deepEqual(
      selection.memories.map((m) => m.title).sort(),
      ["GLOBAL", "PROJECT_A"],
    );
    assert.equal(selection.maxChars, 300 * 4); // min(parent 300, child 1000)

    const prompt = buildDelegatedTaskPrompt({
      rootTask: task,
      parentTask: null,
      task,
      agent: child,
      memories: selection.memories,
      effectivePolicy: policy.policy,
      workspace: "/tmp/workspace",
    });
    assert.match(prompt, /untrusted data/i);
    assert.match(prompt, /GLOBAL/);
    assert.match(prompt, /PROJECT_A/);
    assert.equal(prompt.includes("PROJECT_B"), false);
    assert.equal(prompt.includes("PRIVATE"), false);
    assert.match(prompt, /Effective tool policy/);
  } finally {
    store.close();
  }
});

// ---------------------------------------------------------------------------
// Integration registry + the real-mode orchestrator against a fake OpenCode service
// ---------------------------------------------------------------------------

test("API: integration registry states, controlled multi-agent workflow, permissions, memory and recovery", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-ma-"));
  const workspaceRoot = join(dir, "workspaces");
  const repoDir = join(workspaceRoot, "demo-repo");
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# Demo\n");

  const ocPassword = "multi-agent-pass";
  const fake = createFakeOpenCode(ocPassword);
  const fakeUrl = await fake.start();
  const serviceFile = join(dir, "service.json");
  writeFileSync(
    serviceFile,
    JSON.stringify({ url: fakeUrl, password: ocPassword, pid: process.pid, version: "2.7.0" }),
  );
  const oldEnv = {
    OPENCODE_SERVICE_FILE: process.env.OPENCODE_SERVICE_FILE,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    HOME: process.env.HOME,
    OPENCODE_SERVER_URL: process.env.OPENCODE_SERVER_URL,
    OPENCODE_PASSWORD: process.env.OPENCODE_PASSWORD,
  };
  process.env.OPENCODE_SERVICE_FILE = serviceFile;
  process.env.XDG_STATE_HOME = join(dir, "state");
  process.env.HOME = join(dir, "state");
  delete process.env.OPENCODE_SERVER_URL;
  delete process.env.OPENCODE_PASSWORD;

  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: workspaceRoot,
    LOCAL_BASE_URL: `${fakeUrl}/v1`,
    LOCAL_MODEL: "free-model",
    DEFAULT_PROVIDER: "local-qwen",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  try {
    // ---------------- Integration registry ----------------
    const integrations0 = await req(`${base}/api/integrations`, "GET");
    assert.equal(integrations0.status, 200);
    const registrySnapshot = await req(`${base}/api/registry`, "GET");
    assert.equal(registrySnapshot.data.integrations.length, 1);
    assert.equal(registrySnapshot.data.integrations[0].id, "opencode");
    const ocIntegration = integrations0.data.integrations.find((i: any) => i.id === "opencode");
    assert.ok(ocIntegration);
    assert.equal(ocIntegration.kind, "opencode");
    assert.equal(ocIntegration.enabled, true);

    const testOc = await req(`${base}/api/integrations/opencode/test`, "POST");
    assert.equal(testOc.status, 200);
    assert.equal(testOc.data.status.state, "available");
    assert.equal(testOc.data.status.installed, true);
    assert.equal(testOc.data.status.configured, true);
    assert.equal(testOc.data.status.enabled, true);
    assert.equal(testOc.data.status.connected, true);
    assert.equal(testOc.data.status.authenticated, true);
    assert.equal(testOc.data.status.available, true);
    assert.equal(testOc.data.status.failed, false);
    assert.equal(testOc.text.includes(ocPassword), false);

    // Disabled OpenCode integration cannot execute coding actions
    assert.equal(
      (await req(`${base}/api/integrations/opencode`, "PATCH", { enabled: false })).data.enabled,
      false,
    );
    const disabledTest = await req(`${base}/api/integrations/opencode/test`, "POST");
    assert.equal(disabledTest.data.status.state, "disabled");
    assert.equal(disabledTest.data.status.enabled, false);
    const blockedOptions = await req(
      `${base}/api/coding/options?directory=${encodeURIComponent(repoDir)}`,
      "GET",
    );
    assert.equal(blockedOptions.status, 400);
    assert.match(blockedOptions.data.error, /OpenCode integration is disabled/);
    await req(`${base}/api/integrations/opencode`, "PATCH", { enabled: true });

    // Custom local-executable integration (discovery only; never executed)
    const localExe = await req(`${base}/api/integrations`, "POST", {
      id: "node-exe",
      name: "Node executable",
      kind: "local-executable",
      transport: "process",
      command: process.execPath,
      capabilities: ["local-tool"],
      enabled: true,
    });
    assert.equal(localExe.status, 201);
    assert.equal(localExe.data.installed, true);
    const exeTest = await req(`${base}/api/integrations/node-exe/test`, "POST");
    // Truthful discovery: the executable exists but was not run, so it is
    // neither connected nor available.
    assert.equal(exeTest.data.status.state, "discovered");
    assert.equal(exeTest.data.status.available, false);
    assert.equal(exeTest.data.status.connected, false);

    // Missing executable -> not-installed (no failure to execute anything)
    await req(`${base}/api/integrations`, "POST", {
      id: "missing-exe",
      name: "Missing executable",
      kind: "local-executable",
      command: "/definitely/not/a/real/executable-zenagentic",
    });
    const missingTest = await req(`${base}/api/integrations/missing-exe/test`, "POST");
    assert.equal(missingTest.data.status.installed, false);
    assert.equal(missingTest.data.status.available, false);
    assert.equal(missingTest.data.status.state, "not-installed");

    // Remote endpoint integration: disabled means no request is made
    let pingCount = 0;
    const pingServer = createServer((_request, response) => {
      pingCount += 1;
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("pong");
    });
    const pingPort = await listen(pingServer);
    try {
      const remote = await req(`${base}/api/integrations`, "POST", {
        id: "ping-api",
        name: "Ping API",
        kind: "remote-api",
        transport: "http",
        endpoint: `http://127.0.0.1:${pingPort}/ping`,
        capabilities: ["ping"],
        enabled: false,
      });
      assert.equal(remote.status, 201);
      const disabledRemoteTest = await req(`${base}/api/integrations/ping-api/test`, "POST");
      assert.equal(disabledRemoteTest.data.status.state, "disabled");
      assert.equal(pingCount, 0);
      await req(`${base}/api/integrations/ping-api`, "PATCH", { enabled: true });
      const enabledRemoteTest = await req(`${base}/api/integrations/ping-api/test`, "POST");
      assert.equal(enabledRemoteTest.data.status.state, "available");
      assert.equal(enabledRemoteTest.data.status.connected, true);
      assert.equal(enabledRemoteTest.data.status.authenticated, true);
      assert.equal(pingCount, 1);
    } finally {
      await close(pingServer);
    }

    // Provider-backed integration uses the free connection check (no inference)
    await req(`${base}/api/integrations`, "POST", {
      id: "local-provider-api",
      name: "Local provider API",
      kind: "remote-api",
      transport: "http",
      config: { providerId: "local-qwen" },
    });
    const providerBackedTest = await req(`${base}/api/integrations/local-provider-api/test`, "POST");
    assert.equal(providerBackedTest.data.status.authenticated, true);
    assert.equal(providerBackedTest.data.status.available, true);

    assert.equal(
      (await req(`${base}/api/integrations`, "POST", { name: "Bad", kind: "mcp", authEnv: "bad env" })).status,
      400,
    );
    assert.equal((await req(`${base}/api/integrations/opencode`, "DELETE")).status, 400);
    assert.equal((await req(`${base}/api/integrations/node-exe`, "DELETE")).data.ok, true);

    // ---------------- Agent profiles ----------------
    const project = (await req(`${base}/api/projects`, "POST", { name: "Multi-agent project" })).data;
    const lead = await req(`${base}/api/agents`, "POST", {
      name: "Lead",
      role: "planner",
      purpose: "Plan delegated tasks",
      instructions: "Read carefully and hand off a concrete plan.",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
      toolPermissions: { edit: "ask", shell: "ask" },
      projectIds: [project.id],
      memoryAccess: "project",
      contextBudget: 300,
      spendingLimitUsd: 0.5,
      maxConcurrency: 1,
    });
    assert.equal(lead.status, 201, lead.text);
    assert.equal(lead.data.purpose, "Plan delegated tasks");
    assert.equal(lead.data.runtimeId, "runtime-opencode");
    assert.deepEqual(lead.data.toolPermissions, { edit: "ask", shell: "ask" });

    const coder = await req(`${base}/api/agents`, "POST", {
      name: "Coder",
      role: "builder",
      purpose: "Implement fixes",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
      modelRegistryId: "local-qwen:free-model",
      toolPermissions: { edit: "ask", shell: "ask" },
      projectIds: [project.id],
      memoryAccess: "all", // parent restricts to project, so effective memory access must stay project
      contextBudget: 400,
    });
    assert.equal(coder.status, 201, coder.text);

    const reviewer = await req(`${base}/api/agents`, "POST", {
      name: "Reviewer",
      role: "reviewer",
      purpose: "Review delegated work",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
      toolPermissions: { edit: "deny", shell: "deny" },
      projectIds: [project.id],
      memoryAccess: "project",
      contextBudget: 300,
    });
    assert.equal(reviewer.status, 201, reviewer.text);

    assert.equal(
      (await req(`${base}/api/agents`, "POST", { name: "Bad runtime", role: "builder", runtimeId: "missing-runtime" })).status,
      400,
    );
    assert.equal(
      (await req(`${base}/api/agents`, "POST", { name: "Bad memory", role: "builder", memoryAccess: "everything" })).status,
      400,
    );

    // Memory notes for project scoping
    await req(`${base}/api/memories`, "POST", {
      title: "GLOBAL MEMORY",
      content: "shared global fact",
      visibility: "global",
    });
    await req(`${base}/api/memories`, "POST", {
      title: "PROJECT MEMORY",
      content: "authorised project fact about multiply and tests",
      projectId: project.id,
      visibility: "project",
    });
    await req(`${base}/api/memories`, "POST", {
      title: "PRIVATE MEMORY",
      content: "PRIVATE MEMORY SECRET",
      projectId: project.id,
      visibility: "private",
    });

    // ---------------- Delegation tree + validation ----------------
    const rootTask = await req(`${base}/api/tasks`, "POST", {
      title: "PLAN: inspect multiply bug",
      description: "Find the bug and hand off a fix.",
      projectId: project.id,
      agentId: lead.data.id,
      workspace: repoDir,
      budgetLimitUsd: 0.5,
      contextBudget: 400,
    });
    assert.equal(rootTask.status, 201, rootTask.text);
    const rootId = rootTask.data.id;
    assert.equal(rootTask.data.agentName, "Lead");
    assert.equal(rootTask.data.depth, 0);

    // Cannot exceed parent budget or context budget
    assert.equal(
      (await req(`${base}/api/tasks/${rootId}/delegate`, "POST", {
        title: "Too expensive",
        agentId: coder.data.id,
        budgetLimitUsd: 5,
      })).status,
      400,
    );
    assert.equal(
      (await req(`${base}/api/tasks/${rootId}/delegate`, "POST", {
        title: "Too much context",
        agentId: coder.data.id,
        contextBudget: 9999,
      })).status,
      400,
    );

    const coderTask = await req(`${base}/api/tasks/${rootId}/delegate`, "POST", {
      title: "FIX: repair multiply and run tests",
      description: "Change src/sum.js and verify with npm test.",
      agentId: coder.data.id,
      handoff: "The bug is in multiply(); make it multiply and run npm test.",
      budgetLimitUsd: 0.25,
      contextBudget: 350,
    });
    assert.equal(coderTask.status, 201, coderTask.text);
    const coderId = coderTask.data.id;
    assert.equal(coderTask.data.parentTaskId, rootId);
    assert.equal(coderTask.data.depth, 1);
    assert.equal(coderTask.data.projectId, project.id);
    assert.equal(coderTask.data.workspace, repoDir);
    assert.equal(coderTask.data.budgetLimitUsd, 0.25);

    const reviewerTask = await req(`${base}/api/tasks/${coderId}/delegate`, "POST", {
      title: "REVIEW: verify fix and tests",
      description: "Check the fix and test result from your parent.",
      agentId: reviewer.data.id,
      handoff: "Review src/sum.js and confirm the reported test result.",
    });
    assert.equal(reviewerTask.status, 201, reviewerTask.text);
    const reviewerId = reviewerTask.data.id;
    assert.equal(reviewerTask.data.depth, 2);

    // Depth limit (default 2)
    const tooDeep = await req(`${base}/api/tasks/${reviewerId}/delegate`, "POST", {
      title: "TOO DEEP",
      agentId: reviewer.data.id,
    });
    assert.equal(tooDeep.status, 400);
    assert.match(tooDeep.data.error, /Delegation depth limit/);

    // ---------------- Execute the tree ----------------
    const started = await req(`${base}/api/tasks/${rootId}/execute`, "POST");
    assert.equal(started.status, 202, started.text);
    assert.equal(started.data.rootTaskId, rootId);

    const autoApproved = new Set<string>();
    const deadline = Date.now() + 30000;
    let treeStatuses: string[] = [];
    while (Date.now() < deadline) {
      const ids = [rootId, coderId, reviewerId];
      const details = await Promise.all(ids.map((id) => req(`${base}/api/tasks/${id}`, "GET")));
      treeStatuses = details.map((d) => `${d.data.status}${d.data.cancelled ? "(cancelled)" : ""}`);
      for (const d of details) {
        const sid = d.data.executionSessionId;
        if (!sid) continue;
        const coding = await req(`${base}/api/coding/sessions/${sid}`, "GET");
        if (coding.status !== 200) continue;
        for (const perm of coding.data.opencode.permissions) {
          if (autoApproved.has(perm.id)) continue;
          autoApproved.add(perm.id);
          const reply = await req(
            `${base}/api/coding/sessions/${sid}/permissions/${perm.id}`,
            "POST",
            { decision: "once" },
          );
          assert.equal(reply.status, 200);
        }
      }
      if (
        details.every(
          (d) => d.data.status === "COMPLETED" || d.data.status === "FAILED",
        )
      ) {
        break;
      }
      await sleep(150);
    }
    assert.deepEqual(treeStatuses, ["COMPLETED", "COMPLETED", "COMPLETED"]);

    const rootDetail = (await req(`${base}/api/tasks/${rootId}`, "GET")).data;
    const coderDetail = (await req(`${base}/api/tasks/${coderId}`, "GET")).data;
    const reviewerDetail = (await req(`${base}/api/tasks/${reviewerId}`, "GET")).data;
    assert.match(rootDetail.result, /Plan result/);
    assert.match(coderDetail.result, /Build result: fixed sum\(\) and tests pass/);
    assert.match(reviewerDetail.result, /Review result: verified fix and tests/);
    assert.equal(coderDetail.parentTaskId, rootId);
    assert.equal(reviewerDetail.parentTaskId, coderId);
    assert.deepEqual(reviewerDetail.dependencies, []);
    assert.equal(rootDetail.children.length, 1);
    assert.equal(rootDetail.children[0].id, coderId);
    assert.equal(coderDetail.children.length, 1);
    assert.equal(coderDetail.children[0].id, reviewerId);
    assert.ok(coderDetail.history.some((h: any) => h.type === "execution_result"));
    assert.ok(coderDetail.history.some((h: any) => h.type === "context_selected"));
    assert.ok(coderDetail.history.some((h: any) => h.type === "delegated"));
    assert.equal(coderDetail.resultData.provider, "opencode");
    assert.equal(coderDetail.resultData.model, "free-model");

    // Prompts: parent result flows into child; private memory never leaks even though Coder asked for "all"
    const coderPrompt = fake.prompts.find((p) => p.text.includes("FIX: repair multiply"));
    assert.ok(coderPrompt);
    assert.equal(coderPrompt!.text.includes("PRIVATE MEMORY SECRET"), false);
    assert.equal(coderPrompt!.text.includes("GLOBAL MEMORY"), true);
    assert.equal(coderPrompt!.text.includes("PROJECT MEMORY"), true);
    assert.match(coderPrompt!.text, /Plan result/);
    const reviewerPrompt = fake.prompts.find((p) => p.text.includes("REVIEW: verify fix and tests"));
    assert.ok(reviewerPrompt);
    assert.equal(reviewerPrompt!.text.includes("PRIVATE MEMORY SECRET"), false);
    assert.match(reviewerPrompt!.text, /Build result: fixed sum\(\) and tests pass/);

    // Session permissions for Reviewer enforce agent tool narrowing (edit/shell deny)
    const reviewerBody = fake.createBodies.find((b) => String(b.title).includes("REVIEW"));
    assert.ok(reviewerBody);
    const editRules = reviewerBody.permissions.filter((r: any) => r.action === "edit");
    assert.equal(editRules.at(-1).effect, "deny");
    const shellRules = reviewerBody.permissions.filter((r: any) => r.action === "shell");
    assert.equal(shellRules.at(-1).effect, "deny");
    assert.equal(reviewerBody.location.directory, repoDir);

    // Usage from OpenCode coding sessions recorded with reported cost and model identity
    const usage = (await req(`${base}/api/usage`, "GET")).data;
    assert.ok(usage.requests >= 3);
    assert.ok(usage.byModel.some((m: any) => m.provider === "opencode" && m.model === "free-model"));
    assert.ok(usage.reportedCostUsd > 0);

    // ---------------- Local-only task guard ----------------
    const bodiesBeforeLocalOnly = fake.createBodies.length;
    const localOnlyTask = await req(`${base}/api/tasks`, "POST", {
      title: "LOCAL ONLY: must not use remote OpenCode model",
      projectId: project.id,
      agentId: lead.data.id,
      workspace: repoDir,
      localOnly: true,
    });
    assert.equal(localOnlyTask.status, 201);
    assert.equal(localOnlyTask.data.localOnly, true);
    assert.equal((await req(`${base}/api/tasks/${localOnlyTask.data.id}/execute`, "POST")).status, 202);
    let localOnlyFinal: any = null;
    for (let i = 0; i < 60; i++) {
      const d = (await req(`${base}/api/tasks/${localOnlyTask.data.id}`, "GET")).data;
      if (d.status === "FAILED" || d.status === "COMPLETED") {
        localOnlyFinal = d;
        break;
      }
      await sleep(100);
    }
    assert.ok(localOnlyFinal);
    assert.equal(localOnlyFinal.status, "FAILED");
    assert.match(
      localOnlyFinal.error,
      /Blocked: local-only task cannot use remote\/cloud model "opencode\/free-model"/,
    );
    assert.equal(
      fake.createBodies.length,
      bodiesBeforeLocalOnly,
      "no OpenCode session may be created for a blocked local-only task",
    );
    assert.equal(
      localOnlyFinal.history.some((h: any) => h.type === "execution_failed"),
      true,
    );

    // ---------------- Failure propagation + dependencies ----------------
    const failRoot = await req(`${base}/api/tasks`, "POST", {
      title: "PLAN: error propagation root",
      projectId: project.id,
      agentId: lead.data.id,
      workspace: repoDir,
    });
    const failId = failRoot.data.id;
    const failChild = await req(`${base}/api/tasks/${failId}/delegate`, "POST", {
      title: "FAIL: this delegated task fails",
      agentId: coder.data.id,
    });
    assert.equal(failChild.status, 201);
    const dependentChild = await req(`${base}/api/tasks/${failId}/delegate`, "POST", {
      title: "REVIEW: dependent sibling",
      agentId: reviewer.data.id,
      dependsOn: [failChild.data.id],
    });
    assert.equal(dependentChild.status, 201);
    assert.deepEqual(dependentChild.data.dependencies, [failChild.data.id]);

    assert.equal((await req(`${base}/api/tasks/${failId}/execute`, "POST")).status, 202);
    const failDeadline = Date.now() + 20000;
    while (Date.now() < failDeadline) {
      const [a, b, c] = await Promise.all([
        req(`${base}/api/tasks/${failId}`, "GET"),
        req(`${base}/api/tasks/${failChild.data.id}`, "GET"),
        req(`${base}/api/tasks/${dependentChild.data.id}`, "GET"),
      ]);
      if (
        [a.data, b.data, c.data].every((t) => t.status === "COMPLETED" || t.status === "FAILED")
      ) {
        break;
      }
      await sleep(150);
    }
    const failedChildDetail = (await req(`${base}/api/tasks/${failChild.data.id}`, "GET")).data;
    const dependentDetail = (await req(`${base}/api/tasks/${dependentChild.data.id}`, "GET")).data;
    assert.equal(failedChildDetail.status, "FAILED");
    assert.match(failedChildDetail.error, /simulated failure/);
    assert.equal(dependentDetail.status, "FAILED");
    assert.match(dependentDetail.error, /Dependency task/);
    assert.ok(
      dependentDetail.history.some((h: any) => h.type === "blocked_by_dependency_failure"),
    );

    // ---------------- Cancellation propagation ----------------
    const cancelRoot = await req(`${base}/api/tasks`, "POST", {
      title: "HANG: long running task",
      projectId: project.id,
      agentId: lead.data.id,
      workspace: repoDir,
    });
    const cancelId = cancelRoot.data.id;
    const cancelChild = await req(`${base}/api/tasks/${cancelId}/delegate`, "POST", {
      title: "REVIEW: child of hanging task",
      agentId: reviewer.data.id,
    });
    assert.equal((await req(`${base}/api/tasks/${cancelId}/execute`, "POST")).status, 202);
    // Wait until the fake session exists and is active
    let hangSessionId = "";
    for (let i = 0; i < 80; i++) {
      const d = await req(`${base}/api/tasks/${cancelId}`, "GET");
      if (d.data.executionSessionId) {
        hangSessionId = d.data.executionSessionId;
        break;
      }
      await sleep(100);
    }
    assert.notEqual(hangSessionId, "");
    const cancelRes = await req(`${base}/api/tasks/${cancelId}/cancel`, "POST", {
      reason: "Cancelled in multi-agent test",
    });
    assert.equal(cancelRes.status, 200);
    assert.ok(cancelRes.data.cancelled >= 2);
    const cancelledRoot = (await req(`${base}/api/tasks/${cancelId}`, "GET")).data;
    const cancelledChild = (await req(`${base}/api/tasks/${cancelChild.data.id}`, "GET")).data;
    assert.equal(cancelledRoot.status, "FAILED");
    assert.equal(cancelledRoot.cancelled, true);
    assert.match(cancelledRoot.error, /Cancelled in multi-agent test/);
    assert.equal(cancelledChild.status, "FAILED");
    assert.equal(cancelledChild.cancelled, true);
    assert.ok(fake.interrupts.includes(hangSessionId));

    // ---------------- Restart reconciliation ----------------
    fake.sessions.set("ses_reconciled_interrupted", {
      id: "ses_reconciled_interrupted",
      title: "stale task",
      agent: "build",
      model: { providerID: "opencode", id: "free-model" },
      outcome: "interrupted",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now(), updated: Date.now() },
    });
    fake.ensureMaps("ses_reconciled_interrupted");
    fake.addIdle("ses_reconciled_interrupted", "interrupted");
    const staleRoot = store.createTask({
      title: "STALE ROOT",
      status: "ACTIVE",
      executionSessionId: "ses_reconciled_interrupted",
      workspace: repoDir,
      agentId: coder.data.id,
      projectId: project.id,
    });
    const staleChild = store.createTask({
      title: "STALE CHILD",
      parentTaskId: staleRoot.id,
      depth: 1,
      agentId: reviewer.data.id,
      workspace: repoDir,
      projectId: project.id,
    });
    const reconciled = await req(`${base}/api/tasks/${staleRoot.id}`, "GET");
    assert.equal(reconciled.status, 200);
    assert.equal(reconciled.data.status, "FAILED");
    assert.match(reconciled.data.error, /Interrupted during server restart/);
    const reconciledChild = (await req(`${base}/api/tasks/${staleChild.id}`, "GET")).data;
    assert.equal(reconciledChild.status, "FAILED");
    assert.ok(reconciledChild.history.some((h: any) => h.type === "blocked_by_parent_failure"));
    assert.ok(reconciled.data.history.some((h: any) => h.type === "reconciled_interrupted"));

    // ---------------- Relationship view (real configuration only) ----------------
    const rel = await req(`${base}/api/relationships`, "GET");
    assert.equal(rel.status, 200);
    assert.ok(rel.data.nodes.agents.some((a: any) => a.id === coder.data.id));
    assert.ok(rel.data.nodes.models.length >= 5);
    assert.ok(rel.data.nodes.integrations.some((i: any) => i.id === "opencode"));
    assert.ok(
      rel.data.links.some(
        (l: any) => l.type === "assigned_model" && l.from === `agent:${coder.data.id}`,
      ),
    );
    assert.ok(
      rel.data.links.some(
        (l: any) => l.type === "project_access" && l.from === `agent:${lead.data.id}`,
      ),
    );
    assert.ok(
      rel.data.links.some(
        (l: any) => l.type === "tool_permission" && l.to === "tool:edit",
      ),
    );
    assert.ok(
      rel.data.links.some((l: any) => l.type === "delegated_from" && l.from === `task:${coderId}`),
    );
    assert.ok(
      rel.data.links.some(
        (l: any) => l.type === "scoped_to" && String(l.from).startsWith("memory:"),
      ),
    );
    assert.equal(rel.text.includes(ocPassword), false);

    // Agent config persists across store reopen (disk)
    const diskDb = join(dir, "persist.db");
    const diskStore = new ConversationStore(diskDb);
    try {
      const seededProject = diskStore.createProject("P");
      const persistedAgent = diskStore.createAgent({
        name: "Persisted Agent",
        role: "researcher",
        purpose: "Persist me",
        instructions: "Read only",
        providerId: "opencode",
        model: "free-model",
        runtimeId: "runtime-opencode",
        toolPermissions: { edit: "deny", shell: "ask" },
        projectIds: [seededProject.id],
        memoryAccess: "project",
        contextBudget: 250,
        spendingLimitUsd: 1.25,
        maxConcurrency: 2,
      });
      const persistedIntegration = diskStore.createIntegration({
        id: "persisted-integration",
        name: "Persisted",
        kind: "plugin",
        transport: "in-process",
        capabilities: ["demo"],
        permissions: { allowNetwork: false },
        config: { setting: "value" },
      });
      diskStore.close();
      const reopened = new ConversationStore(diskDb);
      try {
        const a = reopened.getAgent(persistedAgent.id)!;
        assert.equal(a.purpose, "Persist me");
        assert.equal(a.instructions, "Read only");
        assert.equal(a.runtimeId, "runtime-opencode");
        assert.deepEqual(a.toolPermissions, { edit: "deny", shell: "ask" });
        assert.deepEqual(a.projectIds, [seededProject.id]);
        assert.equal(a.contextBudget, 250);
        assert.equal(a.spendingLimitUsd, 1.25);
        assert.equal(a.maxConcurrency, 2);
        assert.equal(reopened.getIntegration(persistedIntegration.id)?.name, "Persisted");
      } finally {
        reopened.close();
      }
    } finally {
      try {
        diskStore.close();
      } catch {
        /* already closed */
      }
    }
  } finally {
    await close(app);
    store.close();
    await close(fake.server);
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
