import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.js";
import { candidateServiceFiles } from "../src/opencode.js";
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

test("API: export and restore workspace data safely (merge and replace)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-foundation-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const config = loadConfig({
    DATA_DIR: dir,
    LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
    LOCAL_MODEL: "fake-qwen",
    DEEPSEEK_API_KEY: "super-secret-restore-key",
    MODEL_PRICING: '{"fake-qwen":{"inputPer1M":1,"outputPer1M":2}}',
    WORKSPACE_ROOTS: workspace,
  });

  try {
    // --- Source app ---
    const sourceStore = new ConversationStore(join(dir, "source.db"));
    sourceStore.syncProviderConfigs(config.providers);
    sourceStore.seedModelsFromConfig(config.providers, config.pricing);
    const srcProject = sourceStore.createProject("Restored Project", "Restored description");
    const srcAgent = sourceStore.createAgent({
      name: "Restore Agent",
      role: "builder",
      description: "Imported custom agent",
      providerId: "deepseek",
      model: "deepseek-chat",
      permissions: ["read", "edit"],
    });
    const srcTask = sourceStore.createTask({
      title: "Restored task",
      description: "Task details",
      projectId: srcProject.id,
      agentId: srcAgent.id,
    });
    sourceStore.updateTask(srcTask.id, { status: "ACTIVE" });
    sourceStore.updateTask(srcTask.id, { status: "REVIEW" });
    sourceStore.createMemory({
      title: "Restored memory",
      content: "Keep this note",
      tags: ["restore", "project"],
      source: "foundation test",
      projectId: srcProject.id,
      visibility: "project",
    });
    const srcConv = sourceStore.createConversation("Restored chat");
    sourceStore.appendTurn(srcConv.id, "Hello", "Hi there", "local-qwen", "fake-qwen");
    sourceStore.updateProviderConfig("deepseek", { enabled: false });

    const sourceApp = createApp(config, { store: sourceStore });
    const sourcePort = await listen(sourceApp);
    let exportText = "";
    try {
      const exportRes = await fetch(`http://127.0.0.1:${sourcePort}/api/export`);
      assert.equal(exportRes.status, 200);
      exportText = await exportRes.text();
      assert.equal(exportText.includes("super-secret-restore-key"), false);
    } finally {
      await close(sourceApp);
      sourceStore.close();
    }
    const exported = JSON.parse(exportText);
    assert.equal(exported.app, "ZenAgentic");
    assert.equal(exported.data.projects.length, 1);
    assert.equal(exported.data.tasks.length, 1);
    assert.equal(exported.data.memories.length, 1);
    assert.equal(exported.data.conversations.length, 1);

    // --- Target app with its own existing data ---
    const targetStore = new ConversationStore(join(dir, "target.db"));
    const keepProject = targetStore.createProject("Keep me", "Existing record");
    const targetApp = createApp(config, { store: targetStore });
    const targetPort = await listen(targetApp);
    const base = `http://127.0.0.1:${targetPort}`;
    try {
      // UI exposes restore control
      const appJs = await (await fetch(`${base}/app.js`)).text();
      assert.match(appJs, /Restore JSON \(merge\)/);
      assert.match(appJs, /restoreFile/);

      // Validation
      assert.equal((await req(`${base}/api/restore`, "POST", {})).status, 400);
      assert.equal(
        (
          await req(`${base}/api/restore`, "POST", {
            export: { app: "NotZenAgentic", data: {} },
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await req(`${base}/api/restore`, "POST", {
            export: exported,
            mode: "replace",
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await req(`${base}/api/restore`, "POST", {
            export: { app: "ZenAgentic", data: { nothing: [] } },
          })
        ).status,
        400,
      );

      // Invalid payload rolls back (task with invalid status)
      const badRestore = await req(`${base}/api/restore`, "POST", {
        export: {
          app: "ZenAgentic",
          data: {
            projects: [{ id: "p_bad", name: "Bad", description: "", createdAt: "x", updatedAt: "y" }],
            tasks: [{ id: "t_bad", title: "Bad task", status: "BOGUS" }],
          },
        },
        mode: "merge",
      });
      assert.equal(badRestore.status, 400);
      const afterBad = await req(`${base}/api/projects`, "GET");
      assert.deepEqual(
        afterBad.data.projects.map((p: any) => p.name),
        ["Keep me"],
      );

      // Merge restore keeps existing data and adds imported data
      const merge = await req(`${base}/api/restore`, "POST", {
        export: exported,
        mode: "merge",
      });
      assert.equal(merge.status, 200);
      assert.equal(merge.data.ok, true);
      assert.equal(merge.data.mode, "merge");
      assert.equal(merge.data.counts.projects, 1);
      assert.equal(merge.data.counts.tasks, 1);
      assert.equal(merge.data.counts.taskEvents, 3);
      assert.equal(merge.data.counts.memories, 1);
      assert.equal(merge.data.counts.conversations, 1);
      assert.equal(merge.data.counts.messages, 2);
      assert.equal(merge.data.counts.agents, 1); // custom agent; default roles matched by id
      assert.equal(merge.text.includes("super-secret-restore-key"), false);

      const projectsAfterMerge = (await req(`${base}/api/projects`, "GET")).data.projects;
      assert.deepEqual(
        projectsAfterMerge.map((p: any) => p.name).sort(),
        ["Keep me", "Restored Project"],
      );
      const restoredTask = (await req(`${base}/api/tasks/${srcTask.id}`, "GET")).data;
      assert.equal(restoredTask.status, "REVIEW");
      assert.equal(restoredTask.projectName, "Restored Project");
      assert.equal(restoredTask.agentName, "Restore Agent");
      assert.equal(restoredTask.history.length, 3);
      const restoredMemory = (await req(
        `${base}/api/memories/context?projectId=${srcProject.id}&target=remote`,
        "GET",
      )).data.memories;
      assert.equal(restoredMemory.length, 1);
      assert.equal(restoredMemory[0].title, "Restored memory");
      const restoredConv = await req(`${base}/api/conversations/${srcConv.id}`, "GET");
      assert.equal(restoredConv.status, 200);
      assert.deepEqual(
        restoredConv.data.messages.map((m: any) => [m.role, m.content]),
        [
          ["user", "Hello"],
          ["assistant", "Hi there"],
        ],
      );
      const restoredProvider = (await req(`${base}/api/providers`, "GET")).data.providers.find(
        (p: any) => p.id === "deepseek",
      );
      assert.equal(restoredProvider.enabled, false);
      const inbox = (await req(`${base}/api/inbox`, "GET")).data.notifications;
      assert.ok(inbox.some((n: any) => n.type === "system" && n.title === "Workspace restored"));

      // Replace restore requires confirmation and replaces workspace data
      const replace = await req(`${base}/api/restore`, "POST", {
        export: exported,
        mode: "replace",
        confirm: "REPLACE",
      });
      assert.equal(replace.status, 200);
      assert.equal(replace.data.mode, "replace");
      const projectsAfterReplace = (await req(`${base}/api/projects`, "GET")).data.projects;
      assert.deepEqual(
        projectsAfterReplace.map((p: any) => p.name),
        ["Restored Project"],
      );
      assert.equal((await req(`${base}/api/projects/${keepProject.id}`, "GET")).status, 404);

      // Export after restore still contains no secrets
      const exportAgain = await (await fetch(`${base}/api/export`)).text();
      assert.equal(exportAgain.includes("super-secret-restore-key"), false);
    } finally {
      await close(targetApp);
      targetStore.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("foundation: package metadata, cross-platform test script and OpenCode discovery paths", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.engines.node, ">=22.13.0");
  assert.equal(pkg.scripts.test, "npm run build && node scripts/run-tests.mjs");
  assert.equal(pkg.dependencies, undefined);
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.equal(lock.packages[""].engines.node, ">=22.13.0");

  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /ubuntu-latest/);
  assert.match(ci, /windows-latest/);
  assert.match(ci, /node: \[22, 24, 26\]/);

  // Process launching is limited to the deterministic task-review runner
  // (src/review.ts) and the MCP stdio client (src/mcp.ts). Both must use
  // spawn without a shell; review.ts additionally uses a fixed script
  // allowlist. All other src modules must not spawn processes.
  for (const file of readdirSync("src").filter((f) => f.endsWith(".ts"))) {
    if (file === "review.ts" || file === "mcp.ts") continue;
    assert.equal(
      readFileSync(join("src", file), "utf8").includes("child_process"),
      false,
      `${file} should not spawn processes`,
    );
  }
  const reviewSrc = readFileSync(join("src", "review.ts"), "utf8");
  assert.match(reviewSrc, /shell: false/);
  assert.equal(reviewSrc.includes("shell: true"), false);
  const mcpSrc = readFileSync(join("src", "mcp.ts"), "utf8");
  assert.match(mcpSrc, /shell: false/);
  assert.equal(mcpSrc.includes("shell: true"), false);
  assert.match(reviewSrc, /DETERMINISTIC_SCRIPTS = \["test", "typecheck", "lint"\]/);

  const dir = mkdtempSync(join(tmpdir(), "zenagentic-paths-"));
  try {
    const localAppData = join(dir, "LocalAppData");
    const appData = join(dir, "AppData");
    const home = join(dir, "home");
    mkdirSync(join(localAppData, "opencode", "state"), { recursive: true });
    mkdirSync(join(appData, "opencode"), { recursive: true });
    mkdirSync(home, { recursive: true });
    const winService = join(localAppData, "opencode", "state", "service.json");
    const winChannel = join(appData, "opencode", "service-canary.json");
    writeFileSync(winService, JSON.stringify({ url: "http://127.0.0.1:4096" }));
    writeFileSync(winChannel, JSON.stringify({ url: "http://127.0.0.1:4097" }));
    const files = candidateServiceFiles({
      HOME: home,
      LOCALAPPDATA: localAppData,
      APPDATA: appData,
    });
    assert.ok(files.includes(winService));
    assert.ok(files.includes(winChannel));
    // .env.example must never be ignored by hardened .gitignore
    const ignore = readFileSync(".gitignore", "utf8");
    assert.match(ignore, /!\.env\.example/);
    assert.match(ignore, /data\//);
    assert.match(ignore, /service\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("API: coding options retries briefly while a new OpenCode location loads models", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-retry-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  let modelCalls = 0;
  let agentCalls = 0;
  const fake = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const send = (payload: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (url.pathname === "/api/info") return send({ version: "2.7.0", pid: process.pid });
    if (url.pathname === "/api/model") {
      modelCalls += 1;
      return send({
        location: { directory: workspace },
        data:
          modelCalls === 1
            ? []
            : [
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
    }
    if (url.pathname === "/api/agent") {
      agentCalls += 1;
      return send({
        location: { directory: workspace },
        data:
          agentCalls === 1
            ? []
            : [{ id: "build", name: "Build", mode: "primary", hidden: false, description: "" }],
      });
    }
    if (url.pathname === "/api/model/default") {
      return send({ location: { directory: workspace }, data: null });
    }
    if (url.pathname === "/api/provider") {
      return send({ location: { directory: workspace }, data: [{ id: "opencode", name: "OpenCode" }] });
    }
    response.writeHead(404);
    response.end("{}");
  });
  const fakePort = await listen(fake);
  const serviceFile = join(dir, "service.json");
  writeFileSync(serviceFile, JSON.stringify({ url: `http://127.0.0.1:${fakePort}`, password: "retry-pass" }));
  const oldFile = process.env.OPENCODE_SERVICE_FILE;
  process.env.OPENCODE_SERVICE_FILE = serviceFile;
  const config = loadConfig({ DATA_DIR: join(dir, "data"), WORKSPACE_ROOTS: workspace });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  try {
    const started = Date.now();
    const res = await req(
      `http://127.0.0.1:${port}/api/coding/options?directory=${encodeURIComponent(workspace)}`,
      "GET",
    );
    assert.equal(res.status, 200);
    assert.equal(res.data.models.length, 1);
    assert.equal(res.data.models[0].id, "free-model");
    assert.equal(res.data.agents[0].id, "build");
    assert.equal(modelCalls >= 2, true);
    assert.equal(agentCalls >= 2, true);
    assert.equal(Date.now() - started >= 250, true);
    assert.equal(res.text.includes("retry-pass"), false);
  } finally {
    await close(app);
    store.close();
    await close(fake);
    if (oldFile === undefined) delete process.env.OPENCODE_SERVICE_FILE;
    else process.env.OPENCODE_SERVICE_FILE = oldFile;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("store: schema version guard, migration, incompatible export and WAL-consistent backup", () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-schema-"));
  const dbPath = join(dir, "workspace.db");
  const backupPath = join(dir, "backup.db");
  try {
    const store = new ConversationStore(dbPath);
    assert.equal(store.schemaVersion, 6);
    assert.equal(store.exportData().schemaVersion, 6);

    const project = store.createProject("WAL Project", "desc");
    const task = store.createTask({ title: "WAL Task", projectId: project.id });
    store.updateTask(task.id, { status: "ACTIVE" });
    store.createMemory({ title: "WAL Memory", content: "hello", projectId: project.id });
    store.recordUsage({
      provider: "local-qwen",
      model: "fake-qwen",
      source: "chat",
      promptTokens: 3,
      completionTokens: 2,
      estimatedCostUsd: 0.0001,
    });
    store.recordError("local-qwen", 502, "test error");

    // Backup while the connection is open and WAL has uncheckpointed frames.
    store.backupTo(backupPath);
    const backup = new ConversationStore(backupPath);
    try {
      assert.equal(backup.listProjects()[0]!.name, "WAL Project");
      assert.equal(backup.getTask(task.id)?.status, "ACTIVE");
      assert.equal(backup.listMemories()[0]!.title, "WAL Memory");
      assert.equal(backup.usageSummary().requests, 1);
      assert.equal(backup.errorCount(), 1);
      assert.equal(backup.schemaVersion, 6);
    } finally {
      backup.close();
    }
    store.close();

    // Simulate an older database without a schema_version marker: migration restores it.
    const raw = new DatabaseSync(dbPath);
    raw.prepare("DELETE FROM meta WHERE key = 'schema_version'").run();
    raw.close();
    const migrated = new ConversationStore(dbPath);
    try {
      assert.equal(migrated.listProjects()[0]!.name, "WAL Project");
      assert.equal(migrated.schemaVersion, 6);
    } finally {
      migrated.close();
    }
    const rawCheck = new DatabaseSync(dbPath);
    const versionRow = rawCheck
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get() as { value: string };
    rawCheck.close();
    assert.equal(versionRow.value, "6");

    // A future schema version must be refused instead of being opened/mutated.
    const rawFuture = new DatabaseSync(dbPath);
    rawFuture.prepare("UPDATE meta SET value = '999' WHERE key = 'schema_version'").run();
    rawFuture.close();
    assert.throws(
      () => new ConversationStore(dbPath),
      /Unsupported ZenAgentic database schema version 999; this build supports up to 6/,
    );

    // Incompatible export schema versions are rejected; legacy exports without one still import.
    const memory = new ConversationStore(":memory:");
    try {
      assert.throws(
        () => memory.importData({ schemaVersion: 999, projects: [] }),
        /Unsupported export schema version 999; this build supports up to 6/,
      );
      assert.throws(
        () => memory.importData({ schemaVersion: "two", projects: [] }),
        /schemaVersion.*positive integer/,
      );
      const legacy = memory.importData({
        projects: [
          {
            id: "legacy-project",
            name: "Legacy Project",
            description: "no schemaVersion field",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
      assert.equal(legacy.counts.projects, 1);
      assert.equal(memory.getProject("legacy-project")?.name, "Legacy Project");
      const v1 = memory.importData({
        schemaVersion: 1,
        projects: [
          {
            id: "v1-project",
            name: "V1 Project",
            description: "",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
      assert.equal(v1.counts.projects, 1);
    } finally {
      memory.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
