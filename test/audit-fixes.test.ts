import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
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

/** Minimal fake OpenAI-compatible upstream (models + chat). */
async function startFakeUpstream(models: string[]) {
  const requests: any[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ path, body });
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model: models[0],
            choices: [{ message: { content: "391" } }],
            usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
          }),
        );
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, requests, server, close: () => close(server) };
}

test("audit: test runner enumerates compiled test files explicitly (Node 22/24/26, Windows/Ubuntu)", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as any;
  // The old `node --test dist/test` directory form fails on Node 22/24
  // ("Cannot find module '.../dist/test'"); the runner script must be used.
  assert.equal(pkg.scripts.test, "npm run build && node scripts/run-tests.mjs");
  const runner = readFileSync("scripts/run-tests.mjs", "utf8");
  assert.match(runner, /\.test\.js/);
  assert.match(runner, /--test/);
  assert.match(runner, /No compiled test files/);
  // Every TypeScript test source has a compiled counterpart the runner will pass.
  const sources = readdirSync("test").filter((f) => f.endsWith(".test.ts")).sort();
  const compiled = readdirSync("dist/test").filter((f) => f.endsWith(".test.js")).sort();
  assert.deepEqual(
    compiled,
    sources.map((f) => f.replace(/\.ts$/, ".js")),
  );
  assert.ok(compiled.length >= 10);
});

test("audit: non-loopback bind requires ZENAGENTIC_AUTH_TOKEN", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-bind-"));
  try {
    const baseEnv = { DATA_DIR: join(dir, "data") };
    // Non-loopback + ALLOW_NON_LOOPBACK=true but no token: refused.
    assert.throws(
      () =>
        createApp(loadConfig({ ...baseEnv, HOST: "0.0.0.0", ALLOW_NON_LOOPBACK: "true", ZENAGENTIC_AUTH_TOKEN: "" }), {
          store: new ConversationStore(":memory:"),
        }),
      /ZENAGENTIC_AUTH_TOKEN.*required whenever ALLOW_NON_LOOPBACK=true/,
    );
    // Non-loopback with token: allowed.
    const withToken = createApp(
      loadConfig({ ...baseEnv, HOST: "0.0.0.0", ALLOW_NON_LOOPBACK: "true", ZENAGENTIC_AUTH_TOKEN: "test-token-123" }),
      { store: new ConversationStore(":memory:") },
    );
    await close(withToken);
    // Loopback + ALLOW_NON_LOOPBACK=true + no token: allowed (binds loopback only).
    const loopback = createApp(
      loadConfig({ ...baseEnv, HOST: "127.0.0.1", ALLOW_NON_LOOPBACK: "true", ZENAGENTIC_AUTH_TOKEN: "" }),
      { store: new ConversationStore(":memory:") },
    );
    await close(loopback);
    // Non-loopback without ALLOW_NON_LOOPBACK: still refused (pre-existing guard).
    assert.throws(
      () =>
        createApp(loadConfig({ ...baseEnv, HOST: "0.0.0.0", ALLOW_NON_LOOPBACK: "false", ZENAGENTIC_AUTH_TOKEN: "x" }), {
          store: new ConversationStore(":memory:"),
        }),
      /without ALLOW_NON_LOOPBACK=true/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit: chat validates routeRequirements and applies privacy/local-only requirements", async () => {
  const localFake = await startFakeUpstream(["test-model"]);
  const cloudFake = await startFakeUpstream(["deepseek-chat"]);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-rr-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: localFake.url,
    LOCAL_MODEL: "test-model",
    DEEPSEEK_BASE_URL: cloudFake.url,
    DEEPSEEK_MODEL: "deepseek-chat",
    DEEPSEEK_API_KEY: "fake-cloud-key",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  const cloudChatCount = () =>
    cloudFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length;
  try {
    // routeRequirements.privacyRestricted blocks a cloud provider even without
    // the top-level privacyRestricted flag.
    const privacy = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      routeRequirements: { privacyRestricted: true },
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(privacy.status, 400);
    assert.match(privacy.data.error, /privacy-restricted.*cannot use remote\/cloud provider "deepseek"/);
    assert.equal(cloudChatCount(), 0);

    const localOnly = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      routeRequirements: { localOnly: true },
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(localOnly.status, 400);
    assert.match(localOnly.data.error, /local-only.*cannot use remote\/cloud provider "deepseek"/);
    assert.equal(cloudChatCount(), 0);

    // Invalid routeRequirements are rejected (400) before any provider call.
    const badType = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      routeRequirements: { privacyRestricted: "yes" },
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(badType.status, 400);
    assert.match(badType.data.error, /requirements\.privacyRestricted.*boolean/);

    const badShape = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      routeRequirements: ["privacyRestricted"],
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(badShape.status, 400);
    assert.match(badShape.data.error, /routeRequirements.*JSON object/);

    const badContext = await req(`${base}/api/chat`, "POST", {
      routeTaskType: "coding",
      routeRequirements: { minContextTokens: -5 },
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(badContext.status, 400);
    assert.match(badContext.data.error, /minContextTokens/);
    assert.equal(cloudChatCount(), 0);

    // Valid requirements are applied during routing: local-only routes locally.
    const routed = await req(`${base}/api/chat`, "POST", {
      routeTaskType: "coding",
      routeRequirements: { localOnly: true },
      messages: [{ role: "user", content: "What is 17 * 23?" }],
    });
    assert.equal(routed.status, 200, routed.text);
    assert.equal(routed.data.routing.selectedModelId, "local-qwen:test-model");
    assert.equal(routed.data.routing.requirements.localOnly, true);
    assert.equal(cloudChatCount(), 0);
  } finally {
    await close(app);
    store.close();
    await localFake.close();
    await cloudFake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit: unexpected internal errors return a generic 500 without leaking details", async () => {
  class ExplodingStore extends ConversationStore {
    override listProjects(): never {
      throw new Error("SENSITIVE-DETAIL database at /secret/path token=abc123");
    }
  }
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-500-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ExplodingStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const res = await req(`${base}/api/projects`, "GET");
    assert.equal(res.status, 500);
    assert.deepEqual(res.data, { error: "Internal server error" });
    assert.equal(res.text.includes("SENSITIVE-DETAIL"), false);
    assert.equal(res.text.includes("/secret/path"), false);
    assert.equal(res.text.includes("abc123"), false);

    // Expected client errors still carry their specific message (not genericised).
    const bad = await req(`${base}/api/projects/not-an-id/extra/deep`, "GET");
    assert.equal(bad.status, 404);
  } finally {
    await close(app);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit: legacy pre-migration database opens and migrates instead of crashing at startup", () => {
  // Regression: the live Android DB predates parent_task_id; creating
  // idx_tasks_parent in the initial schema block crashed startup with
  // "no such column: parent_task_id" before ensureColumn could migrate.
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-legacy-"));
  const dbPath = join(dir, "legacy.db");
  try {
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', provider_id TEXT NOT NULL DEFAULT 'local-qwen', model TEXT NOT NULL DEFAULT '', permissions TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, project_id TEXT, agent_id TEXT, title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO tasks (id, title, status, created_at, updated_at)
      VALUES ('legacy-task-1', 'Legacy task', 'PENDING', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    raw.close();

    const store = new ConversationStore(dbPath);
    try {
      assert.equal(store.schemaVersion, 6);
      const task = store.getTask("legacy-task-1");
      assert.ok(task);
      assert.equal(task!.title, "Legacy task");
      assert.equal(task!.parentTaskId, null);
      assert.ok(store.listProjects() !== null);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit: CI/documentation state matches the current GitHub repository (070988a)", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /os: \[ubuntu-latest, windows-latest\]/);
  assert.match(ci, /node: \[22, 24, 26\]/);
  const continuation = readFileSync("CONTINUATION.md", "utf8");
  // GitHub master is 070988a; its CI run 52520150723 failed on 5 of 6 jobs
  // (Node 22/24 discovery everywhere; Windows 26 in three tests). Docs must
  // record that run rather than claiming CI has simply "not run".
  assert.match(continuation, /52520150723/);
  assert.match(continuation, /070988a/);
  const architecture = readFileSync("ARCHITECTURE.md", "utf8");
  assert.match(architecture, /52520150723/);
});
