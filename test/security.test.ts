import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { openCodeStateDirs } from "../src/platform.js";
import {
  checkRequestSecurity,
  isLoopbackHostname,
  parseHostHeader,
} from "../src/security.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function rawRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test("security: loopback Host validation, origin checks, security headers and bind guard", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-security-"));
  const store = new ConversationStore(":memory:");
  const config = loadConfig({ DATA_DIR: dir, WORKSPACE_ROOTS: dir });
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Security headers
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("x-content-type-options"), "nosniff");
    assert.equal(health.headers.get("x-frame-options"), "DENY");
    assert.equal(health.headers.get("referrer-policy"), "no-referrer");

    // Cross-origin browser POST is rejected and has no side effect
    const crossOrigin = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ name: "Should not exist" }),
    });
    assert.equal(crossOrigin.status, 403);
    assert.match((await crossOrigin.json()).error, /Cross-origin/);
    assert.equal((await (await fetch(`${base}/api/projects`)).json()).projects.length, 0);

    // Cross-site fetch metadata is rejected
    const crossSite = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      },
      body: JSON.stringify({ name: "Should not exist either" }),
    });
    assert.equal(crossSite.status, 403);
    assert.equal((await (await fetch(`${base}/api/projects`)).json()).projects.length, 0);

    // Same-origin browser POST works
    const sameOrigin = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: base,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ name: "Same origin project" }),
    });
    assert.equal(sameOrigin.status, 201);

    // Non-loopback Host header (DNS rebinding / rebinding proxy) is rejected
    const evilHost = await rawRequest(port, "/api/health", {
      headers: { host: "evil.example" },
    });
    assert.equal(evilHost.status, 403);
    assert.match(evilHost.body, /Host not allowed/);
    const localhostHost = await rawRequest(port, "/api/health", {
      headers: { host: `localhost:${port}` },
    });
    assert.equal(localhostHost.status, 200);

    // Non-loopback bind requires explicit ALLOW_NON_LOOPBACK=true
    assert.throws(
      () => createApp(loadConfig({ HOST: "0.0.0.0", DATA_DIR: dir }), { store }),
      /Refusing to bind to non-loopback HOST/,
    );
    // Non-loopback bind additionally requires ZENAGENTIC_AUTH_TOKEN.
    assert.throws(
      () => createApp(loadConfig({ HOST: "0.0.0.0", ALLOW_NON_LOOPBACK: "true", DATA_DIR: dir }), { store }),
      /ZENAGENTIC_AUTH_TOKEN/,
    );
    const allowedApp = createApp(
      loadConfig({
        HOST: "0.0.0.0",
        ALLOW_NON_LOOPBACK: "true",
        ZENAGENTIC_AUTH_TOKEN: "bind-test-token",
        DATA_DIR: dir,
      }),
      { store },
    );
    assert.ok(allowedApp);
  } finally {
    await close(app);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("security: optional bearer token protects /api/* but not static UI", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-auth-"));
  const token = "test-auth-token-123";
  const store = new ConversationStore(":memory:");
  const config = loadConfig({
    DATA_DIR: dir,
    WORKSPACE_ROOTS: dir,
    ZENAGENTIC_AUTH_TOKEN: token,
  });
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Static UI still loads so the browser can ask for the token
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/app.js`)).status, 200);

    const unauth = await fetch(`${base}/api/health`);
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("www-authenticate"), "Bearer");
    assert.match((await unauth.json()).error, /Authentication required/);

    const wrong = await fetch(`${base}/api/health`, {
      headers: { authorization: "Bearer wrong-token" },
    });
    assert.equal(wrong.status, 401);

    const bearer = await fetch(`${base}/api/health`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(bearer.status, 200);

    const customHeader = await fetch(`${base}/api/health`, {
      headers: { "x-zenagentic-token": token },
    });
    assert.equal(customHeader.status, 200);

    const blockedCreate = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "No auth" }),
    });
    assert.equal(blockedCreate.status, 401);
    assert.equal((await (await fetch(`${base}/api/projects`, { headers: { authorization: `Bearer ${token}` } })).json()).projects.length, 0);

    const created = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "Authorised project" }),
    });
    assert.equal(created.status, 201);

    // The token itself must never be exposed in API output
    for (const path of ["/api/health", "/api/projects", "/api/registry", "/api/export"]) {
      const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
      const text = await res.text();
      assert.equal(text.includes(token), false, `${path} leaked auth token`);
    }

    // Frontend has the token prompt/header code
    const appJs = await (await fetch(`${base}/app.js`)).text();
    assert.match(appJs, /authFetch/);
    assert.match(appJs, /zenagentic\.authToken/);
  } finally {
    await close(app);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("security: symlink escapes blocked for workspaces and static files", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-symlink-"));
  const root = join(dir, "root");
  const outside = join(dir, "outside");
  const inside = join(root, "inside");
  const publicDir = join(dir, "public");
  mkdirSync(inside, { recursive: true });
  mkdirSync(outside, { recursive: true });
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET");
  writeFileSync(join(publicDir, "index.html"), "<h1>ok</h1>");
  let symlinkWorks = true;
  try {
    symlinkSync(outside, join(root, "escape"));
    symlinkSync(inside, join(root, "inside-link"));
    symlinkSync(join(outside, "secret.txt"), join(publicDir, "leak.txt"));
  } catch {
    symlinkWorks = false;
  }
  if (!symlinkWorks) {
    rmSync(dir, { recursive: true, force: true });
    t.skip("symlinks are not permitted on this platform");
    return;
  }

  const oldEnv = {
    OPENCODE_SERVICE_FILE: process.env.OPENCODE_SERVICE_FILE,
    OPENCODE_SERVER_URL: process.env.OPENCODE_SERVER_URL,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    HOME: process.env.HOME,
  };
  const emptyHome = join(dir, "empty-home");
  mkdirSync(emptyHome, { recursive: true });
  process.env.XDG_STATE_HOME = emptyHome;
  process.env.HOME = emptyHome;
  delete process.env.OPENCODE_SERVICE_FILE;
  delete process.env.OPENCODE_SERVER_URL;

  const store = new ConversationStore(":memory:");
  const config = loadConfig({ DATA_DIR: join(dir, "data"), WORKSPACE_ROOTS: root });
  const app = createApp(config, { store, publicDir });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Static symlink escape is blocked, normal static file works
    const leak = await fetch(`${base}/leak.txt`);
    assert.equal(leak.status, 403);
    assert.equal((await leak.text()).includes("TOP SECRET"), false);
    assert.equal((await fetch(`${base}/`)).status, 200);

    // Workspace symlink pointing outside WORKSPACE_ROOTS is rejected after realpath
    const escape = await fetch(
      `${base}/api/coding/options?directory=${encodeURIComponent(join(root, "escape"))}`,
    );
    assert.equal(escape.status, 403);
    assert.match((await escape.json()).error, /WORKSPACE_ROOTS/);

    // Direct outside path is rejected, missing path is 400
    assert.equal(
      (await fetch(`${base}/api/coding/options?directory=${encodeURIComponent(outside)}`)).status,
      403,
    );
    assert.equal(
      (
        await fetch(
          `${base}/api/coding/options?directory=${encodeURIComponent(join(root, "missing"))}`,
        )
      ).status,
      400,
    );

    // Symlink pointing inside the allowed root passes workspace validation
    // and fails only because no OpenCode service is available in this test.
    const insideLink = await fetch(
      `${base}/api/coding/options?directory=${encodeURIComponent(join(root, "inside-link"))}`,
    );
    assert.equal(insideLink.status, 503);
    assert.equal((await insideLink.text()).includes("TOP SECRET"), false);

    // A workspace containing a symlink that points outside is rejected
    // before any coding/OpenCode action can use it.
    const project = join(root, "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "inside.txt"), "ok");
    symlinkSync(join(outside, "secret.txt"), join(project, "leak.txt"));
    symlinkSync(join(project, "inside.txt"), join(project, "alias.txt"));
    const escapingWorkspace = await fetch(
      `${base}/api/coding/options?directory=${encodeURIComponent(project)}`,
    );
    assert.equal(escapingWorkspace.status, 403);
    assert.match(
      (await escapingWorkspace.json()).error,
      /symlink that points outside the selected workspace/,
    );
    const createInEscaping = await fetch(`${base}/api/coding/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        directory: project,
        providerID: "opencode",
        modelId: "free-model",
        agent: "build",
        prompt: "x",
      }),
    });
    assert.equal(createInEscaping.status, 403);
    assert.match((await createInEscaping.json()).error, /symlink that points outside/);

    // Static traversal with encoded dots stays blocked
    const traversal = await fetch(`${base}/..%2foutside%2fsecret.txt`);
    assert.equal([403, 404].includes(traversal.status), true);
    assert.equal((await traversal.text()).includes("TOP SECRET"), false);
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

test("security: coding session list reconciles stale stored status against OpenCode", async () => {
  const password = "reconcile-pass";
  const expectedAuth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  const fake = createServer((req, res) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "Authentication required" }));
      return;
    }
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (path === "/api/info") return send(200, { version: "2.7.0", pid: process.pid });
    if (path === "/api/session/active") {
      return send(200, { data: { ses_active: { type: "running" } } });
    }
    if (path === "/api/session/ses_stale_done") {
      return send(200, {
        data: { id: "ses_stale_done", outcome: "succeeded", tokens: { input: 0, output: 0 }, cost: 0 },
      });
    }
    return send(404, { _tag: "SessionNotFoundError", message: "Session not found" });
  });
  const fakePort = await listen(fake);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-reconcile-"));
  const serviceFile = join(dir, "service.json");
  writeFileSync(serviceFile, JSON.stringify({ url: `http://127.0.0.1:${fakePort}`, password }));
  const oldServiceFile = process.env.OPENCODE_SERVICE_FILE;
  process.env.OPENCODE_SERVICE_FILE = serviceFile;
  const store = new ConversationStore(":memory:");
  const add = (id: string) =>
    store.createCodingSession({
      id,
      title: `Title ${id}`,
      directory: dir,
      agent: "build",
      providerId: "opencode",
      modelId: "free-model",
      status: "running",
      latestPrompt: "do something",
    });
  add("ses_stale_done");
  add("ses_stale_missing");
  add("ses_active");
  const config = loadConfig({ DATA_DIR: join(dir, "data"), WORKSPACE_ROOTS: dir });
  const app = createApp(config, { store });
  const port = await listen(app);
  try {
    const list = await fetch(`http://127.0.0.1:${port}/api/coding/sessions`).then((r) => r.json());
    const byId = Object.fromEntries(list.sessions.map((s: any) => [s.id, s.status]));
    assert.equal(byId.ses_stale_done, "completed");
    assert.equal(byId.ses_stale_missing, "interrupted");
    assert.equal(byId.ses_active, "running");
    // Reconciled statuses are persisted in SQLite
    assert.equal(store.getCodingSession("ses_stale_done")?.status, "completed");
    assert.equal(store.getCodingSession("ses_stale_missing")?.status, "interrupted");
  } finally {
    await close(app);
    store.close();
    await close(fake);
    if (oldServiceFile === undefined) delete process.env.OPENCODE_SERVICE_FILE;
    else process.env.OPENCODE_SERVICE_FILE = oldServiceFile;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("security: unauthorised requests cannot start agent actions or mutate state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-unauth-"));
  const token = "auth-guard-token-456";
  const store = new ConversationStore(":memory:");
  const config = loadConfig({
    DATA_DIR: dir,
    WORKSPACE_ROOTS: dir,
    ZENAGENTIC_AUTH_TOKEN: token,
  });
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown, auth?: string) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      },
      body: JSON.stringify(body),
    });
  try {
    // Coding session creation requires authentication
    const createSession = await post("/api/coding/sessions", {
      directory: dir,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "do something",
    });
    assert.equal(createSession.status, 401);
    assert.equal(store.listCodingSessions().length, 0);
    assert.equal(
      (await post("/api/coding/sessions", { directory: dir, prompt: "x" }, "wrong-token")).status,
      401,
    );

    // Registry mutations require authentication
    const addTool = await post("/api/registry/tools", {
      name: "evil_plugin",
      kind: "plugin",
      permissions: { effect: "allow" },
    });
    assert.equal(addTool.status, 401);
    assert.equal(store.listTools().length, 13);
    assert.equal(store.getTool("evil_plugin"), null);

    const addModel = await post("/api/registry/models", {
      providerId: "local-qwen",
      modelId: "evil-model",
    });
    assert.equal(addModel.status, 401);
    assert.equal(store.listModels().some((m) => m.modelId === "evil-model"), false);

    const addProject = await post("/api/projects", { name: "evil project" });
    assert.equal(addProject.status, 401);
    assert.equal(store.listProjects().length, 0);

    const restore = await post("/api/restore", {
      export: {
        app: "ZenAgentic",
        data: { projects: [{ id: "evil", name: "Evil", description: "", createdAt: "x", updatedAt: "y" }] },
      },
    });
    assert.equal(restore.status, 401);
    assert.equal(store.listProjects().length, 0);

    // PATCH/DELETE are also protected
    for (const [method, path, body] of [
      ["PATCH", "/api/registry/orchestration", { maxParallelSessions: 9 }],
      ["PATCH", "/api/registry/models/local-qwen:qwen2.5-7b-instruct", { enabled: false }],
      ["DELETE", "/api/registry/tools/read", undefined],
      ["DELETE", "/api/coding/sessions/nope", undefined],
    ] as Array<[string, string, unknown]>) {
      const res = await fetch(base + path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      assert.equal(res.status, 401, `${method} ${path} must require auth`);
    }
    assert.equal(store.getOrchestrationSettings().maxParallelSessions, 1);
    assert.equal(store.getModel("local-qwen:qwen2.5-7b-instruct")?.enabled, true);
    assert.ok(store.getTool("read"));

    // Export requires authentication too
    assert.equal((await fetch(`${base}/api/export`)).status, 401);

    // With the token, the same mutation succeeds
    const authorisedProject = await post("/api/projects", { name: "Authorised" }, token);
    assert.equal(authorisedProject.status, 201);
    assert.equal(store.listProjects().length, 1);
  } finally {
    await close(app);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("security/platform adapters: pure request guard and cross-platform state dirs", () => {
  assert.equal(isLoopbackHostname("127.0.0.1"), true);
  assert.equal(isLoopbackHostname("localhost"), true);
  assert.equal(isLoopbackHostname("::1"), true);
  assert.equal(isLoopbackHostname("192.168.1.5"), false);
  assert.equal(parseHostHeader("localhost:3000"), "localhost");
  assert.equal(parseHostHeader("bad host"), "");

  const base = {
    method: "POST",
    url: "/api/projects",
    headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
  };
  assert.deepEqual(checkRequestSecurity(base, { authToken: "", allowNonLoopback: false }), {
    ok: true,
  });
  assert.equal(
    checkRequestSecurity(
      { ...base, headers: { host: "127.0.0.1:3000", origin: "http://evil.example" } },
      { authToken: "", allowNonLoopback: false },
    ).ok,
    false,
  );
  const deniedHost = checkRequestSecurity(
    { ...base, headers: { host: "evil.example" } },
    { authToken: "", allowNonLoopback: false },
  );
  assert.equal(deniedHost.ok, false);
  if (!deniedHost.ok) assert.equal(deniedHost.status, 403);
  assert.equal(
    checkRequestSecurity(
      { ...base, headers: { host: "192.168.1.5:3000" } },
      { authToken: "", allowNonLoopback: true },
    ).ok,
    true,
  );
  const authReq = {
    method: "GET",
    url: "/api/health",
    headers: { host: "127.0.0.1:3000", authorization: "Bearer secret-token" },
  };
  assert.equal(
    checkRequestSecurity(authReq, { authToken: "secret-token", allowNonLoopback: false }).ok,
    true,
  );
  const wrongToken = checkRequestSecurity(authReq, {
    authToken: "other-token",
    allowNonLoopback: false,
  });
  assert.equal(wrongToken.ok, false);
  if (!wrongToken.ok) assert.equal(wrongToken.status, 401);
  // Static assets stay accessible without auth so the UI can prompt.
  assert.equal(
    checkRequestSecurity(
      { method: "GET", url: "/index.html", headers: { host: "127.0.0.1:3000" } },
      { authToken: "secret-token", allowNonLoopback: false },
    ).ok,
    true,
  );

  const dirs = openCodeStateDirs({
    HOME: "/home/user",
    XDG_STATE_HOME: "/xdg",
    LOCALAPPDATA: "/local",
    APPDATA: "/roam",
  });
  // Expectations built with path.join so they hold on Windows separators too.
  assert.ok(dirs.includes(join("/xdg", "opencode")));
  assert.ok(dirs.includes(join("/home/user", ".local", "state", "opencode")));
  assert.ok(dirs.includes(join("/local", "opencode", "state")));
  assert.ok(dirs.includes(join("/local", "opencode")));
  assert.ok(dirs.includes(join("/roam", "opencode")));
  assert.ok(dirs.includes(join("/home/user", ".config", "opencode")));
});
