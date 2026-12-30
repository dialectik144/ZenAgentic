import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";
import { selectMemoriesForAgent } from "../src/orchestrator.js";
import { emptyReviewState, type DeterministicCheckResult } from "../src/review.js";

/**
 * Trustworthy shared-memory fixtures: relevance-gated retrieval, project
 * isolation, proposed (never silently active) outcome memories, stale /
 * conflicting flags, credential rejection, and destination clarity.
 */

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

// Fake OpenCode for completion-freshness: recorded check snapshots in these
// fixtures pair with this diff, mirroring evidence recorded from a real
// OpenCode session at checks time.
async function startFakeOpenCode(initialDiff: unknown) {
  let diff = initialDiff;
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/api/info" || /^\/api\/session\/[^/]+\/diff$/.test(path)) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(path === "/api/info" ? { version: "fake" } : { data: diff }));
      return;
    }
    response.writeHead(404).end("{}");
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    setDiff: (d: unknown) => {
      diff = d;
    },
    server,
    close: () => close(server),
  };
}

function useFakeOpenCode(url: string) {
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = url;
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

async function startFakeUpstream(model: string) {
  const requests: any[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const raw = Buffer.concat(chunks).toString("utf8");
      requests.push({ path, body: raw ? JSON.parse(raw) : null });
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: model }] }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          model,
          choices: [{ message: { content: "fixture reply" } }],
          usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
        }));
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, requests, server, close: () => close(server) };
}

function passCheck(): DeterministicCheckResult {
  return {
    script: "test",
    command: "npm run test",
    status: "passed",
    exitCode: 0,
    signal: null,
    timedOut: false,
    durationMs: 5,
    output: "PASS",
    outputTruncated: false,
    ranAt: new Date().toISOString(),
  };
}

test("memory trust: relevance-gated, project-isolated retrieval with denied access", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-memory-trust-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const projectA = store.createProject("Project A");
    const projectB = store.createProject("Project B");
    store.createMemory({
      title: "Multiply bug", content: "multiply returns the wrong sum in the calculator module",
      source: "task-outcome", projectId: projectA.id, visibility: "project", tags: ["calculator"],
    });
    store.createMemory({
      title: "Office plants", content: "water the plants every monday morning",
      source: "manual", projectId: projectA.id, visibility: "project",
    });
    store.createMemory({
      title: "Global note", content: "general guidance for all projects",
      source: "manual", visibility: "global",
    });
    store.createMemory({
      title: "Multiply other project", content: "multiply guidance for the other project",
      source: "manual", projectId: projectB.id, visibility: "project",
    });

    const agentA = store.createAgent({ name: "Builder A", role: "builder", projectIds: [projectA.id], memoryAccess: "project" });
    const relevantTask = store.createTask({ title: "Fix the multiply bug in the calculator", projectId: projectA.id });
    const relevant = selectMemoriesForAgent({ store, agent: agentA, task: relevantTask });
    const titles = relevant.memories.map((m) => m.title);
    assert.ok(titles.includes("Multiply bug"), titles.join(", "));
    assert.ok(titles.includes("Global note"), "global memory stays available");
    assert.equal(titles.includes("Office plants"), false, "irrelevant project note excluded");
    assert.equal(titles.includes("Multiply other project"), false, "other-project note excluded despite relevance");

    const unrelatedTask = store.createTask({ title: "Paint the fence", projectId: projectA.id });
    const unrelated = selectMemoriesForAgent({ store, agent: agentA, task: unrelatedTask });
    assert.deepEqual(unrelated.memories.map((m) => m.title), ["Global note"]);

    // Denied: agent with no memory access gets nothing.
    const noAccess = store.createAgent({ name: "Blind", role: "builder", projectIds: [projectA.id], memoryAccess: "none" });
    assert.deepEqual(selectMemoriesForAgent({ store, agent: noAccess, task: relevantTask }).memories, []);

    // Denied: agent authorised only for project B gets no project A memory.
    const agentB = store.createAgent({ name: "Builder B", role: "builder", projectIds: [projectB.id], memoryAccess: "project" });
    const denied = selectMemoriesForAgent({ store, agent: agentB, task: relevantTask });
    assert.equal(denied.memories.some((m) => m.title === "Multiply bug"), false);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory trust: proposals are not active until approved; rejection discards; credentials are refused", async () => {
  const fake = await startFakeUpstream("test-model");
  const fakeOpenCode = await startFakeOpenCode([]);
  const restoreOpenCodeEnv = useFakeOpenCode(fakeOpenCode.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-memory-proposals-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: fake.url,
    LOCAL_MODEL: "test-model",
  });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const projectA = store.createProject("Project A");
    const agent = store.createAgent({ name: "Builder", role: "builder", projectIds: [projectA.id], memoryAccess: "project" });
    const task = store.createTask({ title: "Fix the multiply bug", projectId: projectA.id, agentId: agent.id, successChecks: ["test"] });
    const session = store.createCodingSession({
      id: "ses-mem-1", title: "Task: Fix the multiply bug", directory: "/tmp", agent: "build",
      providerId: "local-qwen", modelId: "test-model", status: "completed",
    });
    store.updateTask(task.id, { executionSessionId: session.id, status: "ACTIVE" });
    store.updateCodingSession(session.id, {
      review: { ...emptyReviewState(), checks: [passCheck()], checksStatus: "passed", checksRanAt: new Date().toISOString() },
    });
    await req(base, "PATCH", `/api/tasks/${task.id}`, { status: "REVIEW" });

    // Verified completion auto-proposes (does not silently save) a memory.
    const completed = await req(base, "PATCH", `/api/tasks/${task.id}`, {
      status: "COMPLETED",
      result: "Fixed the multiply bug in the calculator; multiply now returns correct sums and npm test passes.",
    });
    assert.equal(completed.status, 200, completed.text);
    assert.equal(completed.data.verification, "verified");

    const list = await req(base, "GET", `/api/memories?projectId=${projectA.id}`);
    const proposed = list.data.memories.find((m: any) => m.source === `task:${task.id}`);
    assert.ok(proposed, "outcome proposal created");
    assert.equal(proposed.status, "proposed");
    assert.equal(proposed.visibility, "project");

    // Proposed memory is invisible to agent retrieval and Chat selection.
    const task2 = store.createTask({ title: "Fix the multiply bug again", projectId: projectA.id });
    const selection = selectMemoriesForAgent({ store, agent, task: task2 });
    assert.equal(selection.memories.some((m) => m.id === proposed.id), false);
    const chatRejected = await req(base, "POST", "/api/chat", {
      provider: "local-qwen",
      memoryProjectId: projectA.id,
      memoryIds: [proposed.id],
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(chatRejected.status, 400);
    assert.match(chatRejected.data.error, /proposal/);

    // Manual re-proposal is idempotent (same task source dedupes).
    const again = await req(base, "POST", "/api/memories/propose", { taskId: task.id });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.data.id, proposed.id);

    // Approve: now active and retrievable; Chat reports its destination.
    const approved = await req(base, "POST", `/api/memories/${proposed.id}/approve`);
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.data.status, "active");
    const afterApprove = selectMemoriesForAgent({ store, agent, task: task2 });
    assert.ok(afterApprove.memories.some((m) => m.id === proposed.id));
    const chatOk = await req(base, "POST", "/api/chat", {
      provider: "local-qwen",
      memoryProjectId: projectA.id,
      memoryIds: [proposed.id],
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(chatOk.status, 200, chatOk.text);
    assert.equal(chatOk.data.memoryUsed[0].locationClass, "local");

    // Reject path: a second proposal is discarded, never retrievable.
    const task3 = store.createTask({ title: "Fix the multiply bug thrice", projectId: projectA.id, result: "multiply fixed again" });
    const p3 = await req(base, "POST", "/api/memories/propose", { taskId: task3.id });
    assert.equal(p3.status, 201, p3.text);
    const rejected = await req(base, "POST", `/api/memories/${p3.data.id}/reject`);
    assert.equal(rejected.status, 200);
    assert.equal((await req(base, "GET", `/api/memories/${p3.data.id}`)).status, 404);

    // Credential-looking content is refused on create and edit.
    const credCreate = await req(base, "POST", "/api/memories", {
      title: "Bad note",
      content: "api_key = example-not-a-real-key-0000",
      visibility: "global",
    });
    assert.equal(credCreate.status, 400);
    assert.match(credCreate.data.error, /credential/i);
    const credEdit = await req(base, "PATCH", `/api/memories/${proposed.id}`, {
      content: "password: example-not-real-0000",
    });
    assert.equal(credEdit.status, 400);
    assert.match(credEdit.data.error, /credential/i);

    // Sensitive outcome: completion succeeds but no proposal is created.
    const task4 = store.createTask({ title: "Sensitive task", projectId: projectA.id, successCondition: "done" });
    const sens = await req(base, "POST", "/api/memories/propose", { taskId: task4.id });
    assert.equal(sens.status, 400); // no result yet — nothing to propose
    await req(base, "PATCH", `/api/tasks/${task4.id}`, { result: "done, token=example-not-real-0000" });
    const sens2 = await req(base, "POST", "/api/memories/propose", { taskId: task4.id });
    assert.equal(sens2.status, 409);
    assert.match(sens2.data.error, /credential/i);
  } finally {
    await close(appServer);
    await fakeOpenCode.close();
    restoreOpenCodeEnv();
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory trust: stale and conflicting notes are flagged; edits and deletion work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-memory-flags-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const projectA = store.createProject("Project A");
    const old = store.createMemory({
      title: "Old deploy note", content: "deploy window is Friday",
      projectId: projectA.id, visibility: "project", source: "manual",
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    } as never);
    const conflictB = store.createMemory({
      title: "Deploy checklist", content: "deploy on Friday after checks",
      projectId: projectA.id, visibility: "project", source: "task:xyz",
    });
    const conflictC = store.createMemory({
      title: "Deploy checklist v2", content: "never deploy on Friday; use Monday instead",
      projectId: projectA.id, visibility: "project", source: "task:abc",
    });

    const list = await req(base, "GET", "/api/memories");
    assert.equal(list.status, 200, list.text);
    const byId = new Map<string, any>((list.data.memories as any[]).map((m) => [m.id, m]));
    // Source, dates and scope all visible on every item.
    for (const m of list.data.memories) {
      assert.ok("source" in m && "createdAt" in m && "updatedAt" in m && "visibility" in m && "projectName" in m);
    }
    assert.equal(byId.get(old.id).stale, true);
    assert.equal(byId.get(conflictB.id).stale, false);
    assert.equal(byId.get(conflictB.id).conflictingWith.includes(conflictC.id), true);
    assert.equal(byId.get(conflictC.id).conflictingWith.includes(conflictB.id), true);
    assert.equal(byId.get(old.id).conflictingWith.length, 0);

    // Edit then delete.
    const edited = await req(base, "PATCH", `/api/memories/${conflictB.id}`, { content: "deploy on Monday after checks" });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.data.content, "deploy on Monday after checks");
    const deleted = await req(base, "DELETE", `/api/memories/${conflictB.id}`);
    assert.equal(deleted.status, 200);
    assert.equal((await req(base, "GET", `/api/memories/${conflictB.id}`)).status, 404);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory trust UI (source checks): provenance fields, flags and proposal controls are wired", () => {
  const appJs = readFileSync("public/app.js", "utf8");
  assert.match(appJs, /data-approve-memory/);
  assert.match(appJs, /data-reject-memory/);
  assert.match(appJs, /stale/);
  assert.match(appJs, /conflicting/);
  assert.match(appJs, /\/approve`/);
});
