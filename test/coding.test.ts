import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import {
  assessPermission,
  CODING_PERMISSIONS,
  detectEnvironment,
  discoverOpenCodeService,
} from "../src/opencode.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function jsonRequest(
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

// ---------------------------------------------------------------------------
// Fake OpenCode v2 service (implements the documented endpoints we use)
// ---------------------------------------------------------------------------

function createFakeOpenCode(password: string, projectDir = "/tmp/zenagentic-fake-project") {
  const expectedAuth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  let counter = 0;
  const sessions = new Map<string, any>();
  const running = new Set<string>();
  const permissions = new Map<string, any[]>();
  const messages = new Map<string, any[]>();
  const diffs = new Map<string, any[]>();
  const createBodies: any[] = [];
  const promptBodies: Array<{ sessionID: string; text: string }> = [];
  const replies: Array<{ sessionID: string; requestId: string; decision: string; message?: string }> = [];
  const interrupts: string[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ _tag: "UnauthorizedError", message: "Authentication required" }));
        return;
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = req.method ?? "GET";
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const body = rawBody ? JSON.parse(rawBody) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(status, { "content-type": "application/json" });
        res.end(payload === undefined ? "" : JSON.stringify(payload));
      };

      if (method === "GET" && path === "/api/info") {
        send(200, { version: "2.7.0", pid: process.pid, urls: ["http://127.0.0.1"], capabilities: {} });
        return;
      }
      if (method === "GET" && path === "/api/project") {
        send(200, [{ id: "proj1", canonical: projectDir, vcs: "git" }]);
        return;
      }
      if (method === "GET" && path === "/api/agent") {
        send(200, {
          location: { directory: url.searchParams.get("location[directory]") },
          data: [
            { id: "build", name: "Build", mode: "primary", hidden: false, description: "Builder" },
            { id: "plan", name: "Plan", mode: "primary", hidden: false, description: "Planner" },
            { id: "title", name: "Title", mode: "primary", hidden: true, description: "Hidden" },
            { id: "explore", name: "Explore", mode: "subagent", hidden: false, description: "Sub" },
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
            {
              id: "paid-model",
              modelID: "paid-model",
              providerID: "opencode-go",
              name: "Paid Model",
              type: "chat",
              enabled: true,
              cost: [{ input: 1, output: 2 }],
            },
            {
              id: "disabled-model",
              modelID: "disabled-model",
              providerID: "opencode",
              name: "Disabled",
              type: "chat",
              enabled: false,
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
          data: [
            { id: "opencode", name: "OpenCode" },
            { id: "opencode-go", name: "OpenCode Go" },
          ],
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
        const id = `ses_fake_${counter}`;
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
        permissions.set(id, []);
        messages.set(id, []);
        diffs.set(id, []);
        send(200, { data: sessions.get(id) });
        return;
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) {
        send(200, { data: messages.get(msgMatch[1]!) ?? [], cursor: { previous: null, next: null } });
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
          const msgs = messages.get(sessionID)!;
          const session = sessions.get(sessionID)!;
          if (session.outcome === "interrupted") {
            send(204);
            return;
          }
          if (body.decision === "once") {
            const isShell = pending.action === "shell";
            msgs.push({
              id: `msg_assistant_${msgs.length + 1}`,
              type: "assistant",
              agent: "build",
              model: { providerID: "opencode", id: "free-model" },
              cost: 0.001,
              tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
              content: [
                {
                  type: "tool",
                  id: "tool1",
                  name: pending.action,
                  state: {
                    status: "completed",
                    input: isShell
                      ? pending.resources[0]
                        ? { command: pending.resources[0] }
                        : {}
                      : { path: pending.resources[0] ?? "file" },
                    content: [
                      {
                        type: "text",
                        text: isShell
                          ? "ℹ tests 1\nℹ pass 1\nℹ fail 0"
                          : "Edited file successfully",
                      },
                    ],
                  },
                },
                { type: "text", text: "Done. Tests pass." },
              ],
              time: { created: Date.now() },
            });
            msgs.push({
              id: `msg_idle_${msgs.length + 1}`,
              type: "idle",
              outcome: "succeeded",
              time: { created: Date.now() },
            });
            const session = sessions.get(sessionID)!;
            session.outcome = "succeeded";
            session.cost = 0.001;
            session.tokens = { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } };
            diffs.set(sessionID, [
              {
                file: "src/math.js",
                patch: "--- a/src/math.js\n+++ b/src/math.js\n-return a + b;\n+return a * b;",
                additions: 1,
                deletions: 1,
                status: "modified",
              },
            ]);
            running.delete(sessionID);
          } else {
            msgs.push({
              id: `msg_assistant_${msgs.length + 1}`,
              type: "assistant",
              agent: "build",
              model: { providerID: "opencode", id: "free-model" },
              cost: 0,
              tokens: { input: 50, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
              content: [
                {
                  type: "tool",
                  id: "tool1",
                  name: pending.action,
                  state: {
                    status: "error",
                    input: { path: pending.resources[0] ?? "file" },
                    error: { message: "Rejected by user" },
                  },
                },
                { type: "text", text: "The edit was rejected, so nothing changed." },
              ],
              time: { created: Date.now() },
            });
            msgs.push({
              id: `msg_idle_${msgs.length + 1}`,
              type: "idle",
              outcome: "succeeded",
              time: { created: Date.now() },
            });
            const session = sessions.get(sessionID)!;
            session.outcome = "succeeded";
            running.delete(sessionID);
          }
        }
        send(204);
        return;
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const sessionID = promptMatch[1]!;
        const text = String(body.text ?? "");
        promptBodies.push({ sessionID, text });
        const msgs = messages.get(sessionID)!;
        msgs.push({
          id: `msg_user_${msgs.length + 1}`,
          type: "user",
          text,
          time: { created: Date.now() },
        });
        const session = sessions.get(sessionID)!;
        if (text.includes("outside-shell")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "shell",
              resources: ["cat /tmp/zenagentic-outside.txt"],
              save: ["*"],
            },
          ]);
        } else if (text.includes("outside-edit")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "edit",
              resources: ["../outside.txt"],
              save: ["*"],
            },
          ]);
        } else if (text.includes("outside-dir")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "external_directory",
              resources: ["/etc/*"],
              save: ["*"],
            },
          ]);
        } else if (text.includes("inside-shell")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "shell",
              resources: ["npm test"],
              save: ["*"],
            },
          ]);
        } else if (text.includes("cancel-me")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "shell",
              resources: ["sleep 25"],
              save: ["sleep *"],
            },
          ]);
        } else if (text.includes("reject-me")) {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "edit",
              resources: ["README.md"],
              save: ["*"],
            },
          ]);
        } else if (session.outcome === "succeeded") {
          // Follow-up on a finished session completes immediately.
          msgs.push({
            id: `msg_assistant_${msgs.length + 1}`,
            type: "assistant",
            agent: "build",
            model: { providerID: "opencode", id: "free-model" },
            cost: 0.001,
            tokens: { input: 150, output: 30, reasoning: 0, cache: { read: 0, write: 0 } },
            content: [{ type: "text", text: "Follow-up reply" }],
            time: { created: Date.now() },
          });
          msgs.push({
            id: `msg_idle_${msgs.length + 1}`,
            type: "idle",
            outcome: "succeeded",
            time: { created: Date.now() },
          });
          session.tokens = { input: 150, output: 30, reasoning: 0, cache: { read: 0, write: 0 } };
          session.cost = 0.002;
        } else {
          running.add(sessionID);
          permissions.set(sessionID, [
            {
              id: `per_${sessionID}_1`,
              sessionID,
              action: "edit",
              resources: ["src/math.js"],
              save: ["*"],
              metadata: {
                files: [
                  {
                    file: "src/math.js",
                    patch: "--- a/src/math.js\n+++ b/src/math.js\n-  return a + b;\n+  return a * b;",
                    additions: 1,
                    deletions: 1,
                    status: "modified",
                  },
                ],
              },
            },
          ]);
        }
        send(200, { data: { id: `msg_user_${msgs.length}`, sessionID, type: "user" } });
        return;
      }
      const interruptMatch = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path);
      if (method === "POST" && interruptMatch) {
        const sessionID = interruptMatch[1]!;
        interrupts.push(sessionID);
        const wasRunning = running.has(sessionID) || (permissions.get(sessionID) ?? []).length > 0;
        if (wasRunning) {
          running.delete(sessionID);
          const msgs = messages.get(sessionID)!;
          msgs.push({
            id: `msg_idle_${msgs.length + 1}`,
            type: "idle",
            outcome: "interrupted",
            time: { created: Date.now() },
          });
          const session = sessions.get(sessionID)!;
          session.outcome = "interrupted";
        }
        send(200, { interrupted: wasRunning });
        return;
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) {
        send(200, { data: diffs.get(diffMatch[1]!) ?? [] });
        return;
      }
      const gitMatch = /^\/api\/vcs\/(status|diff)$/.exec(path);
      if (method === "GET" && gitMatch) {
        const data = [
          {
            file: "src/math.js",
            patch: "--- a/src/math.js\n+++ b/src/math.js",
            additions: 1,
            deletions: 1,
            status: "modified",
          },
        ];
        send(200, { location: { directory: url.searchParams.get("location[directory]") }, data });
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
    promptBodies,
    replies,
    interrupts,
    get port() {
      return (server.address() as AddressInfo).port;
    },
    async start() {
      await listen(server);
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
  };
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

test("assessPermission flags sensitive paths and destructive commands", () => {
  assert.equal(assessPermission({ action: "read", resources: [".env"] }).risk, "high");
  assert.equal(assessPermission({ action: "edit", resources: ["src/app.ts"] }).risk, "normal");
  assert.equal(assessPermission({ action: "shell", resources: ["npm test"] }).risk, "normal");
  assert.equal(assessPermission({ action: "shell", resources: ["rm -rf /"] }).risk, "high");
  assert.equal(assessPermission({ action: "shell", resources: ["git push origin main"] }).risk, "high");
  assert.equal(assessPermission({ action: "external_directory", resources: ["/etc/*"] }).risk, "high");
  assert.equal(assessPermission({ action: "generate_image", resources: ["x"] }).risk, "high");
  assert.equal(assessPermission({ action: "read", resources: ["/home/u/.ssh/id_rsa"] }).risk, "high");
  const ws = "/tmp/zenagentic-ws";
  assert.equal(assessPermission({ action: "edit", resources: ["src/app.ts"] }, ws).blocked, false);
  assert.equal(assessPermission({ action: "shell", resources: ["npm test"] }, ws).blocked, false);
  assert.equal(
    assessPermission({ action: "shell", resources: ["printf CHANGED > inside.txt"] }, ws).blocked,
    false,
  );
  const outsideShell = assessPermission(
    { action: "shell", resources: ["cat /tmp/zenagentic-outside.txt"] },
    ws,
  );
  assert.equal(outsideShell.blocked, true);
  assert.equal(outsideShell.risk, "high");
  assert.match(outsideShell.reason, /outside the selected workspace/);
  assert.equal(
    assessPermission({ action: "shell", resources: ["cat ../outside.txt"] }, ws).blocked,
    true,
  );
  assert.equal(
    assessPermission({ action: "read", resources: ["../outside.txt"] }, ws).blocked,
    true,
  );
  assert.equal(
    assessPermission({ action: "edit", resources: ["/etc/passwd"] }, ws).blocked,
    true,
  );
  assert.equal(
    assessPermission({ action: "external_directory", resources: ["/etc/*"] }, ws).blocked,
    true,
  );
  // A symlink inside the workspace that resolves outside is also blocked.
  const linkDir = mkdtempSync(join(tmpdir(), "zenagentic-perm-link-"));
  try {
    const linkWs = join(linkDir, "ws");
    mkdirSync(linkWs);
    writeFileSync(join(linkDir, "outside.txt"), "outside");
    try {
      symlinkSync(join(linkDir, "outside.txt"), join(linkWs, "escape.txt"));
      assert.equal(
        assessPermission({ action: "shell", resources: ["cat escape.txt"] }, linkWs).blocked,
        true,
      );
      assert.equal(
        assessPermission({ action: "read", resources: ["escape.txt"] }, linkWs).blocked,
        true,
      );
    } catch {
      /* symlinks unavailable on this platform */
    }
  } finally {
    rmSync(linkDir, { recursive: true, force: true });
  }
});

test("CODING_PERMISSIONS restricts to workspace and asks for edits/shell", () => {
  const find = (action: string) => CODING_PERMISSIONS.find((r) => r.action === action);
  assert.deepEqual(find("external_directory"), {
    action: "external_directory",
    resource: "*",
    effect: "deny",
  });
  assert.deepEqual(find("edit"), { action: "edit", resource: "*", effect: "ask" });
  assert.deepEqual(find("shell"), { action: "shell", resource: "*", effect: "ask" });
  assert.deepEqual(find("subagent"), { action: "subagent", resource: "*", effect: "deny" });
  assert.deepEqual(find("generate_image"), {
    action: "generate_image",
    resource: "*",
    effect: "deny",
  });
  assert.ok(CODING_PERMISSIONS.some((r) => r.action === "read" && r.effect === "allow"));
});

test("detectEnvironment reports current platform and environment", () => {
  const env = detectEnvironment();
  assert.ok(["windows", "termux", "termux-proot", "linux", "macos"].includes(env.environment));
  assert.equal(env.node, process.version);
  assert.equal(typeof env.termux, "boolean");
  assert.equal(typeof env.proot, "boolean");
});

test("discoverOpenCodeService reads registration file and rejects non-loopback URLs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-discovery-"));
  const fake = createFakeOpenCode("discovery-pass", dir);
  const oldServiceFile = process.env.OPENCODE_SERVICE_FILE;
  const oldServerUrl = process.env.OPENCODE_SERVER_URL;
  try {
    const baseUrl = await fake.start();
    const serviceFile = join(dir, "service.json");
    writeFileSync(serviceFile, JSON.stringify({ url: baseUrl, password: "discovery-pass" }));
    const stateDir = join(dir, "opencode");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "service.json"), JSON.stringify({ url: baseUrl, password: "discovery-pass" }));
    assert.equal(
      (await discoverOpenCodeService({ HOME: dir, XDG_STATE_HOME: dir }))?.url,
      baseUrl,
    );
    assert.equal((await discoverOpenCodeService({ OPENCODE_SERVICE_FILE: serviceFile }))?.url, baseUrl);

    const remoteFile = join(dir, "remote.json");
    writeFileSync(remoteFile, JSON.stringify({ url: "http://192.168.1.10:4096", password: "x" }));
    const emptyHome = join(dir, "empty-home");
    mkdirSync(emptyHome, { recursive: true });
    assert.equal(
      await discoverOpenCodeService({
        OPENCODE_SERVICE_FILE: remoteFile,
        HOME: emptyHome,
        XDG_STATE_HOME: emptyHome,
      }),
      null,
    );

    delete process.env.OPENCODE_SERVICE_FILE;
    delete process.env.OPENCODE_SERVER_URL;
    process.env.OPENCODE_SERVER_URL = baseUrl;
    process.env.OPENCODE_PASSWORD = "discovery-pass";
    assert.equal((await discoverOpenCodeService(process.env))?.url, baseUrl);
  } finally {
    if (oldServiceFile === undefined) delete process.env.OPENCODE_SERVICE_FILE;
    else process.env.OPENCODE_SERVICE_FILE = oldServiceFile;
    if (oldServerUrl === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = oldServerUrl;
    delete process.env.OPENCODE_PASSWORD;
    await close(fake.server);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("store: coding sessions persist across reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-coding-store-"));
  const dbPath = join(dir, "data.db");
  try {
    const store = new ConversationStore(dbPath);
    const created = store.createCodingSession({
      id: "ses_persist",
      title: "Fix bug",
      directory: "/tmp/project",
      agent: "build",
      providerId: "opencode",
      modelId: "free-model",
      status: "running",
      latestPrompt: "fix it",
    });
    assert.equal(created.status, "running");
    const updated = store.updateCodingSession("ses_persist", {
      status: "completed",
      recordedInputTokens: 10,
      recordedOutputTokens: 5,
    });
    assert.equal(updated?.status, "completed");
    assert.equal(updated?.recordedInputTokens, 10);
    store.close();

    const reopened = new ConversationStore(dbPath);
    try {
      const list = reopened.listCodingSessions();
      assert.equal(list.length, 1);
      assert.equal(list[0]!.id, "ses_persist");
      assert.equal(list[0]!.status, "completed");
      const exported = reopened.exportData();
      assert.equal((exported.codingSessions as unknown[]).length, 1);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Integration test against a fake OpenCode v2 service
// ---------------------------------------------------------------------------

test("API: coding agent workflow with OpenCode service", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-coding-"));
  const workspaceRoot = join(dir, "workspace");
  const workspace = join(workspaceRoot, "demo-repo");
  const stateDir = join(dir, "state");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(workspace, "README.md"), "# Demo\n");
  const password = "fake-password-123";
  const fake = createFakeOpenCode(password, workspace);
  const oldEnv = {
    OPENCODE_SERVICE_FILE: process.env.OPENCODE_SERVICE_FILE,
    OPENCODE_SERVER_URL: process.env.OPENCODE_SERVER_URL,
    OPENCODE_PASSWORD: process.env.OPENCODE_PASSWORD,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    HOME: process.env.HOME,
  };
  process.env.XDG_STATE_HOME = stateDir;
  process.env.HOME = stateDir;
  delete process.env.OPENCODE_SERVER_URL;
  delete process.env.OPENCODE_PASSWORD;
  const baseUrl = await fake.start();
  const serviceFile = join(dir, "service.json");
  writeFileSync(
    serviceFile,
    JSON.stringify({ url: baseUrl, password, pid: process.pid, version: "2.7.0" }),
  );
  process.env.OPENCODE_SERVICE_FILE = serviceFile;

  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: workspaceRoot,
    DEFAULT_PROVIDER: "local-qwen",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  try {
    // Status + secrets
    const statusRes = await jsonRequest(`${base}/api/coding/status`, "GET");
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.available, true);
    assert.equal(statusRes.data.version, "2.7.0");
    assert.equal(statusRes.text.includes(password), false);

    const workspaces = await jsonRequest(`${base}/api/coding/workspaces`, "GET");
    assert.equal(workspaces.status, 200);
    assert.equal(workspaces.data.opencodeAvailable, true);
    assert.ok(workspaces.data.workspaces.some((w: any) => w.directory === workspace));

    // Options: models/agents filtered, free flag, default model
    const options = await jsonRequest(
      `${base}/api/coding/options?directory=${encodeURIComponent(workspace)}`,
      "GET",
    );
    assert.equal(options.status, 200);
    assert.deepEqual(
      options.data.models.map((m: any) => `${m.providerID}/${m.id}`),
      ["opencode/free-model", "opencode-go/paid-model"],
    );
    assert.equal(options.data.models[0].free, true);
    assert.equal(options.data.models[1].free, false);
    assert.equal(options.data.models[0].providerName, "OpenCode");
    assert.deepEqual(options.data.agents.map((a: any) => a.id), ["build", "plan"]);
    assert.equal(options.data.defaultModel.id, "free-model");
    assert.equal(options.text.includes(password), false);

    // Workspace restriction: an existing directory outside WORKSPACE_ROOTS
    // (the temp parent dir — "/tmp" is not an existing path on Windows).
    assert.equal(
      (await jsonRequest(`${base}/api/coding/options?directory=${encodeURIComponent(dir)}`, "GET"))
        .status,
      403,
    );
    assert.equal(
      (
        await jsonRequest(
          `${base}/api/coding/options?directory=${encodeURIComponent(join(dir, "nope"))}`,
          "GET",
        )
      ).status,
      400,
    );

    // Create a real coding session
    const createRes = await jsonRequest(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "Read src/math.js and fix the bug, then run npm test.",
    });
    assert.equal(createRes.status, 201);
    const sessionId = createRes.data.id;
    assert.match(sessionId, /^ses_fake_/);
    assert.equal(createRes.data.session.status, "running");
    assert.equal(createRes.data.session.directory, workspace);
    assert.equal(createRes.data.session.providerId, "opencode");
    assert.equal(createRes.data.session.modelId, "free-model");

    // Request to OpenCode included permissions, workspace, model, agent, metadata
    assert.equal(fake.createBodies.length, 1);
    const ocCreate = fake.createBodies[0];
    assert.equal(ocCreate.location.directory, workspace);
    assert.equal(ocCreate.agent, "build");
    assert.deepEqual(ocCreate.model, { providerID: "opencode", id: "free-model" });
    assert.deepEqual(ocCreate.permissions, CODING_PERMISSIONS);
    assert.deepEqual(ocCreate.metadata, { zenagentic: true });
    assert.equal(fake.promptBodies.length, 1);
    assert.equal(fake.promptBodies[0]!.sessionID, sessionId);

    // Detail before approval: waiting for approval, proposed patch visible
    const waiting = await jsonRequest(`${base}/api/coding/sessions/${sessionId}`, "GET");
    assert.equal(waiting.status, 200);
    assert.equal(waiting.data.opencode.status, "waiting_approval");
    assert.equal(waiting.data.opencode.active, true);
    assert.equal(waiting.data.opencode.permissions.length, 1);
    const perm = waiting.data.opencode.permissions[0];
    assert.equal(perm.action, "edit");
    assert.deepEqual(perm.resources, ["src/math.js"]);
    assert.equal(perm.risk, "normal");
    assert.equal(perm.metadata.files[0].file, "src/math.js");
    assert.match(perm.metadata.files[0].patch, /return a \* b/);
    assert.equal(waiting.data.opencode.inferenceReady, undefined);
    assert.equal(waiting.data.opencode.diff.length, 0);
    assert.equal(waiting.data.session.status, "waiting_approval");
    assert.equal(waiting.text.includes(password), false);

    // Invalid decision rejected
    assert.equal(
      (
        await jsonRequest(`${base}/api/coding/sessions/${sessionId}/permissions/${perm.id}`, "POST", {
          decision: "always",
        })
      ).status,
      400,
    );

    // Approve once
    const approve = await jsonRequest(
      `${base}/api/coding/sessions/${sessionId}/permissions/${perm.id}`,
      "POST",
      { decision: "once" },
    );
    assert.equal(approve.status, 200);
    assert.deepEqual(approve.data, { ok: true, decision: "once", requestId: perm.id });
    assert.deepEqual(fake.replies[0], {
      sessionID: sessionId,
      requestId: perm.id,
      decision: "once",
      message: undefined,
    });

    // Detail after approval: completed, tool output + assistant text + diff
    const done = await jsonRequest(`${base}/api/coding/sessions/${sessionId}`, "GET");
    assert.equal(done.data.opencode.status, "completed");
    assert.equal(done.data.opencode.active, false);
    assert.equal(done.data.session.status, "completed");
    assert.equal(done.data.opencode.messages[1].tools[0].name, "edit");
    assert.equal(done.data.opencode.messages[1].tools[0].status, "completed");
    assert.match(done.data.opencode.messages[1].tools[0].output, /Edited file successfully/);
    assert.equal(done.data.opencode.messages[1].text, "Done. Tests pass.");
    assert.equal(done.data.opencode.diff.length, 1);
    assert.equal(done.data.opencode.diff[0].file, "src/math.js");
    assert.equal(done.data.opencode.cost, 0.001);

    // Usage + inbox integration
    const usage = await jsonRequest(`${base}/api/usage`, "GET");
    assert.equal(usage.data.requests, 1);
    assert.equal(usage.data.totalTokens, 120);
    assert.equal(usage.data.byModel[0].source, undefined);
    assert.equal(usage.data.byModel[0].model, "free-model");
    const inbox = await jsonRequest(`${base}/api/inbox`, "GET");
    assert.ok(inbox.data.notifications.some((n: any) => n.type === "approval"));
    assert.ok(
      inbox.data.notifications.some(
        (n: any) => n.type === "task_completed" && /Coding agent finished/.test(n.title),
      ),
    );

    // Git status/diff proxy
    const gitStatus = await jsonRequest(`${base}/api/coding/sessions/${sessionId}/git/status`, "GET");
    assert.equal(gitStatus.status, 200);
    assert.equal(gitStatus.data.status[0].file, "src/math.js");
    const gitDiff = await jsonRequest(`${base}/api/coding/sessions/${sessionId}/git/diff`, "GET");
    assert.equal(gitDiff.status, 200);
    assert.equal(gitDiff.data.diff.length, 1);
    assert.equal(
      (await jsonRequest(`${base}/api/coding/sessions/${sessionId}/git/diff?mode=bad`, "GET")).status,
      400,
    );

    // Resume the session with a follow-up prompt
    const resume = await jsonRequest(`${base}/api/coding/sessions/${sessionId}/prompt`, "POST", {
      text: "Follow-up question",
    });
    assert.equal(resume.status, 200);
    assert.equal(resume.data.ok, true);
    assert.equal(fake.promptBodies.length, 2);
    const resumed = await jsonRequest(`${base}/api/coding/sessions/${sessionId}`, "GET");
    assert.equal(resumed.data.opencode.status, "completed");
    const lastAssistant = resumed.data.opencode.messages.findLast(
      (m: any) => m.role === "assistant" && m.text,
    );
    assert.equal(lastAssistant.text, "Follow-up reply");
    const usage2 = await jsonRequest(`${base}/api/usage`, "GET");
    assert.equal(usage2.data.requests, 2);
    assert.equal(usage2.data.totalTokens, 180);
    assert.ok(Math.abs(usage2.data.totalCostUsd - 0.002) < 1e-9);

    // Rejection path: tool error, no diff, no change
    const rejectCreate = await jsonRequest(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "reject-me",
    });
    assert.equal(rejectCreate.status, 201);
    const rejectId = rejectCreate.data.id;
    const rejectWaiting = await jsonRequest(`${base}/api/coding/sessions/${rejectId}`, "GET");
    const rejectPerm = rejectWaiting.data.opencode.permissions[0];
    assert.equal(rejectPerm.action, "edit");
    const rejectRes = await jsonRequest(
      `${base}/api/coding/sessions/${rejectId}/permissions/${rejectPerm.id}`,
      "POST",
      { decision: "reject", message: "no thanks" },
    );
    assert.equal(rejectRes.status, 200);
    assert.equal(fake.replies.at(-1)!.decision, "reject");
    assert.equal(fake.replies.at(-1)!.message, "no thanks");
    const rejected = await jsonRequest(`${base}/api/coding/sessions/${rejectId}`, "GET");
    assert.equal(rejected.data.opencode.messages[1].tools[0].status, "error");
    assert.match(rejected.data.opencode.messages[1].tools[0].error, /Rejected by user/);
    assert.equal(rejected.data.opencode.diff.length, 0);

    // Cancellation path: interrupt + reject pending permission
    const cancelCreate = await jsonRequest(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "cancel-me",
    });
    assert.equal(cancelCreate.status, 201);
    const cancelId = cancelCreate.data.id;
    const cancelWaiting = await jsonRequest(`${base}/api/coding/sessions/${cancelId}`, "GET");
    assert.equal(cancelWaiting.data.opencode.status, "waiting_approval");
    const cancelRes = await jsonRequest(
      `${base}/api/coding/sessions/${cancelId}/interrupt`,
      "POST",
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.interrupted, true);
    assert.equal(cancelRes.data.rejectedPermissions, 1);
    assert.equal(fake.replies.at(-1)!.decision, "reject");
    const cancelled = await jsonRequest(`${base}/api/coding/sessions/${cancelId}`, "GET");
    assert.equal(cancelled.data.opencode.status, "interrupted");
    assert.equal(cancelled.data.session.status, "interrupted");

    // Saved sessions list
    const list = await jsonRequest(`${base}/api/coding/sessions`, "GET");
    assert.equal(list.data.sessions.length, 3);
    assert.equal(list.text.includes(password), false);

    // Export does not leak the OpenCode password
    const exportRes = await fetch(`${base}/api/export`);
    const exportText = await exportRes.text();
    assert.equal(exportText.includes(password), false);
    assert.equal(JSON.parse(exportText).data.codingSessions.length, 3);

    // Unknown session 404
    assert.equal((await jsonRequest(`${base}/api/coding/sessions/nope`, "GET")).status, 404);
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

test("API: coding workspace boundary blocks outside-path approvals; reject really prevents execution", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-boundary-"));
  const workspaceRoot = join(dir, "workspace-root");
  const workspace = join(workspaceRoot, "project");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "inside.txt"), "INSIDE\n");
  writeFileSync(join(workspaceRoot, "outside.txt"), "OUTSIDE\n");
  const password = "boundary-test-password";
  const fake = createFakeOpenCode(password, workspace);
  const oldEnv = {
    OPENCODE_SERVICE_FILE: process.env.OPENCODE_SERVICE_FILE,
    OPENCODE_SERVER_URL: process.env.OPENCODE_SERVER_URL,
    OPENCODE_PASSWORD: process.env.OPENCODE_PASSWORD,
  };
  process.env.OPENCODE_SERVER_URL = await fake.start();
  process.env.OPENCODE_PASSWORD = password;
  delete process.env.OPENCODE_SERVICE_FILE;
  const config = loadConfig({ DATA_DIR: join(dir, "data"), WORKSPACE_ROOTS: workspaceRoot });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  const start = async (prompt: string) => {
    const created = await jsonRequest(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt,
    });
    assert.equal(created.status, 201, created.text);
    const detail = await jsonRequest(`${base}/api/coding/sessions/${created.data.id}`, "GET");
    assert.equal(detail.status, 200, detail.text);
    return { id: created.data.id as string, perm: detail.data.opencode.permissions[0] };
  };
  try {
    // Inside-workspace shell command is still approvable once.
    const inside = await start("inside-shell");
    assert.equal(inside.perm.action, "shell");
    assert.equal(inside.perm.blocked, false);
    assert.equal(inside.perm.risk, "normal");
    const insideApprove = await jsonRequest(
      `${base}/api/coding/sessions/${inside.id}/permissions/${inside.perm.id}`,
      "POST",
      { decision: "once" },
    );
    assert.equal(insideApprove.status, 200, insideApprove.text);
    assert.equal(fake.replies.at(-1)!.decision, "once");

    // Shell command referencing an outside absolute path: marked blocked/high
    // risk in the UI/API, approval refused server-side, rejection blocks it.
    const outsideShell = await start("outside-shell");
    assert.equal(outsideShell.perm.blocked, true);
    assert.equal(outsideShell.perm.risk, "high");
    assert.match(outsideShell.perm.riskReason, /outside the selected workspace/);
    const repliesBefore = fake.replies.length;
    const blockedApprove = await jsonRequest(
      `${base}/api/coding/sessions/${outsideShell.id}/permissions/${outsideShell.perm.id}`,
      "POST",
      { decision: "once" },
    );
    assert.equal(blockedApprove.status, 403, blockedApprove.text);
    assert.match(blockedApprove.data.error, /Approval blocked:.*outside the selected workspace/);
    assert.equal(fake.replies.length, repliesBefore, "blocked approval must not reach OpenCode");
    const stillPending = await jsonRequest(
      `${base}/api/coding/sessions/${outsideShell.id}`,
      "GET",
    );
    assert.equal(stillPending.data.opencode.permissions.length, 1);
    const rejectShell = await jsonRequest(
      `${base}/api/coding/sessions/${outsideShell.id}/permissions/${outsideShell.perm.id}`,
      "POST",
      { decision: "reject", message: "outside workspace" },
    );
    assert.equal(rejectShell.status, 200, rejectShell.text);
    assert.equal(fake.replies.at(-1)!.decision, "reject");
    const rejectedShell = await jsonRequest(
      `${base}/api/coding/sessions/${outsideShell.id}`,
      "GET",
    );
    assert.equal(rejectedShell.data.opencode.status, "completed");
    assert.equal(rejectedShell.data.opencode.messages[1].tools[0].status, "error");
    assert.match(rejectedShell.data.opencode.messages[1].tools[0].error, /Rejected by user/);

    // Edit with a parent-traversal path is blocked from approval; reject works.
    const outsideEdit = await start("outside-edit");
    assert.equal(outsideEdit.perm.action, "edit");
    assert.equal(outsideEdit.perm.blocked, true);
    assert.equal(outsideEdit.perm.risk, "high");
    const editApprove = await jsonRequest(
      `${base}/api/coding/sessions/${outsideEdit.id}/permissions/${outsideEdit.perm.id}`,
      "POST",
      { decision: "once" },
    );
    assert.equal(editApprove.status, 403, editApprove.text);
    const editReject = await jsonRequest(
      `${base}/api/coding/sessions/${outsideEdit.id}/permissions/${outsideEdit.perm.id}`,
      "POST",
      { decision: "reject" },
    );
    assert.equal(editReject.status, 200, editReject.text);
    const rejectedEdit = await jsonRequest(
      `${base}/api/coding/sessions/${outsideEdit.id}`,
      "GET",
    );
    assert.equal(rejectedEdit.data.opencode.diff.length, 0);
    assert.equal(
      readFileSync(join(workspaceRoot, "outside.txt"), "utf8"),
      "OUTSIDE\n",
    );

    // External-directory request is always blocked from approval.
    const outsideDir = await start("outside-dir");
    assert.equal(outsideDir.perm.action, "external_directory");
    assert.equal(outsideDir.perm.blocked, true);
    const dirApprove = await jsonRequest(
      `${base}/api/coding/sessions/${outsideDir.id}/permissions/${outsideDir.perm.id}`,
      "POST",
      { decision: "once" },
    );
    assert.equal(dirApprove.status, 403, dirApprove.text);
    const dirReject = await jsonRequest(
      `${base}/api/coding/sessions/${outsideDir.id}/permissions/${outsideDir.perm.id}`,
      "POST",
      { decision: "reject" },
    );
    assert.equal(dirReject.status, 200, dirReject.text);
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

test("API: coding agent reports unavailable when no OpenCode service is found", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-no-oc-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const oldEnv = {
    OPENCODE_SERVICE_FILE: process.env.OPENCODE_SERVICE_FILE,
    OPENCODE_SERVER_URL: process.env.OPENCODE_SERVER_URL,
    OPENCODE_PASSWORD: process.env.OPENCODE_PASSWORD,
    OPENCODE_SERVER_PASSWORD: process.env.OPENCODE_SERVER_PASSWORD,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    HOME: process.env.HOME,
  };
  process.env.XDG_STATE_HOME = join(dir, "empty-state");
  process.env.HOME = join(dir, "empty-home");
  delete process.env.OPENCODE_SERVICE_FILE;
  delete process.env.OPENCODE_SERVER_URL;
  delete process.env.OPENCODE_PASSWORD;
  delete process.env.OPENCODE_SERVER_PASSWORD;

  const config = loadConfig({ DATA_DIR: join(dir, "data"), WORKSPACE_ROOTS: workspace });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const status = await jsonRequest(`${base}/api/coding/status`, "GET");
    assert.equal(status.status, 200);
    assert.equal(status.data.available, false);
    assert.match(status.data.message, /OpenCode service not found/);

    const options = await jsonRequest(
      `${base}/api/coding/options?directory=${encodeURIComponent(workspace)}`,
      "GET",
    );
    assert.equal(options.status, 503);
    assert.match(options.data.error, /OpenCode service not found/);

    const create = await jsonRequest(`${base}/api/coding/sessions`, "POST", {
      directory: workspace,
      providerID: "opencode",
      modelId: "free-model",
      prompt: "hi",
    });
    assert.equal(create.status, 503);

    const workspaces = await jsonRequest(`${base}/api/coding/workspaces`, "GET");
    assert.equal(workspaces.status, 200);
    assert.equal(workspaces.data.opencodeAvailable, false);
    assert.equal(workspaces.data.defaultDirectory, workspace);
  } finally {
    await close(app);
    store.close();
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
