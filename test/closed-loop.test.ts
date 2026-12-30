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
import { emptyReviewState, findAlteredTestFiles, type DeterministicCheckResult } from "../src/review.js";

/**
 * Closed-loop task workflow regression checks.
 * API checks use a real app + store with a seeded coding-session review
 * state (deterministic fixture, labelled as such — no OpenCode call).
 * UI checks are source assertions (no browser in this environment).
 */
const appJs = readFileSync("public/app.js", "utf8");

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

function checkResult(script: "test" | "typecheck" | "lint", status: "passed" | "failed"): DeterministicCheckResult {
  return {
    script,
    command: `npm run ${script}`,
    status,
    exitCode: status === "passed" ? 0 : 1,
    signal: null,
    timedOut: false,
    durationMs: 5,
    output: status === "passed" ? "PASS" : "FAIL",
    outputTruncated: false,
    ranAt: new Date().toISOString(),
  };
}

test("closed-loop (fixture API): stated checks gate verified completion; blocked attempts are audit-logged", async () => {
  const fakeOpenCode = await startFakeOpenCode([]);
  const restoreOpenCodeEnv = useFakeOpenCode(fakeOpenCode.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-closedloop-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    // Creation captures goal + success condition + allowlisted checks.
    const created = await req(base, "POST", "/api/tasks", {
      title: "Fix the math bug",
      description: "answer() returns 5 instead of 4",
      successCondition: "npm test passes",
      successChecks: ["test"],
      workspace: dir,
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.successCondition, "npm test passes");
    assert.deepEqual(created.data.successChecks, ["test"]);
    assert.equal(created.data.verification, "unverified");
    const taskId = created.data.id as string;

    // Arbitrary commands are not accepted as success checks.
    const badCheck = await req(base, "POST", "/api/tasks", {
      title: "Bad check",
      successChecks: ["deploy"],
    });
    assert.equal(badCheck.status, 400);
    assert.match(badCheck.data.error, /Unknown success check/);

    // Cannot be created already-completed while checks are unverified.
    const preCompleted = await req(base, "POST", "/api/tasks", {
      title: "Pre-completed",
      successChecks: ["test"],
      status: "COMPLETED",
    });
    assert.equal(preCompleted.status, 400);
    assert.match(preCompleted.data.error, /unverified/);

    // Link a coding session whose recorded checks failed, move to REVIEW,
    // and try to complete: the gate must block and stay unverified.
    const session = store.createCodingSession({
      id: "closed-loop-session-1",
      title: "Task: Fix the math bug",
      directory: dir,
      agent: "build",
      providerId: "opencode",
      modelId: "deepseek-v4.1-flash-free",
      status: "completed",
    });
    store.updateTask(taskId, { executionSessionId: session.id, status: "ACTIVE" });
    store.updateCodingSession(session.id, {
      review: {
        ...emptyReviewState(),
        checks: [checkResult("test", "failed")],
        checksStatus: "failed",
        checksRanAt: new Date().toISOString(),
        diffCheckedAt: new Date().toISOString(),
      },
    });
    const toReview = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "REVIEW" });
    assert.equal(toReview.status, 200, toReview.text);
    assert.equal(toReview.data.verification, "failed");

    const blocked = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "COMPLETED" });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /unverified/);
    assert.match(blocked.data.error, /did not pass/);

    const afterBlock = await req(base, "GET", `/api/tasks/${taskId}`);
    assert.equal(afterBlock.data.status, "REVIEW");
    assert.equal(afterBlock.data.verification, "failed");
    assert.equal(afterBlock.data.execution?.modelId, "deepseek-v4.1-flash-free");
    assert.ok(
      afterBlock.data.history.some((h: any) => h.type === "completion_blocked"),
      "blocked completion attempt must be audit-logged",
    );

    // After the recorded checks pass, completion is verified and recorded.
    store.updateCodingSession(session.id, {
      review: {
        ...emptyReviewState(),
        checks: [checkResult("test", "passed")],
        checksStatus: "passed",
        checksRanAt: new Date().toISOString(),
        diffCheckedAt: new Date().toISOString(),
      },
    });
    const completed = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "COMPLETED" });
    assert.equal(completed.status, 200, completed.text);
    assert.equal(completed.data.status, "COMPLETED");
    assert.equal(completed.data.verification, "verified");

    const list = await req(base, "GET", "/api/tasks");
    const listed = list.data.tasks.find((t: any) => t.id === taskId);
    assert.equal(listed.verification, "verified");
    assert.equal(listed.execution?.status, "completed");
  } finally {
    await close(appServer);
    await fakeOpenCode.close();
    restoreOpenCodeEnv();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("closed-loop (fixture API): a session that altered test files cannot satisfy the verified-completion gate", async () => {
  const fakeOpenCode = await startFakeOpenCode([]);
  const restoreOpenCodeEnv = useFakeOpenCode(fakeOpenCode.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-closedloop-testgate-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const created = await req(base, "POST", "/api/tasks", {
      title: "Fix the math bug",
      description: "answer() returns 5 instead of 4",
      successCondition: "npm test passes",
      successChecks: ["test"],
      workspace: dir,
    });
    assert.equal(created.status, 201, created.text);
    const taskId = created.data.id as string;
    const session = store.createCodingSession({
      id: "closed-loop-session-testgate",
      title: "Task: Fix the math bug",
      directory: dir,
      agent: "build",
      providerId: "opencode",
      modelId: "deepseek-v4.1-flash-free",
      status: "completed",
    });
    store.updateTask(taskId, { executionSessionId: session.id, status: "ACTIVE" });
    const reviewWith = (changedFiles: unknown[]) => ({
      ...emptyReviewState(),
      checks: [checkResult("test", "passed")],
      checksStatus: "passed" as const,
      checksRanAt: new Date().toISOString(),
      diffCheckedAt: new Date().toISOString(),
      changedFiles: changedFiles as never,
    });

    // Checks pass, but the session itself weakened the test file they ran:
    // the recorded pass must not count as verified.
    store.updateCodingSession(session.id, {
      review: reviewWith([
        { file: "src/math.js", status: "modified", additions: 1, deletions: 1, patch: "" },
        { file: "test.js", status: "modified", additions: 1, deletions: 1, patch: "" },
      ]),
    });
    const toReview = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "REVIEW" });
    assert.equal(toReview.status, 200, toReview.text);
    const weakened = await req(base, "GET", `/api/tasks/${taskId}`);
    assert.equal(weakened.data.verification, "unverified");
    assert.deepEqual(weakened.data.verificationDetail.alteredTestFiles, ["test.js"]);

    const blocked = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "COMPLETED" });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /altered test file/);
    const afterBlock = await req(base, "GET", `/api/tasks/${taskId}`);
    assert.equal(afterBlock.data.status, "REVIEW");
    assert.ok(afterBlock.data.history.some((h: any) => h.type === "completion_blocked"));

    // A session that only changed source files still verifies normally.
    fakeOpenCode.setDiff([{ file: "src/math.js", status: "modified", additions: 1, deletions: 1, patch: "" }]);
    store.updateCodingSession(session.id, {
      review: reviewWith([
        { file: "src/math.js", status: "modified", additions: 1, deletions: 1, patch: "" },
      ]),
    });
    const completed = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "COMPLETED" });
    assert.equal(completed.status, 200, completed.text);
    assert.equal(completed.data.verification, "verified");
  } finally {
    await close(appServer);
    await fakeOpenCode.close();
    restoreOpenCodeEnv();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("closed-loop: altered-test detection matches test paths only", () => {
  const diff = (file: string) => ({ file, status: "modified", additions: 1, deletions: 1, patch: "" });
  assert.deepEqual(
    findAlteredTestFiles([
      diff("src/math.js"),
      diff("test.js"),
      diff("tests/unit/math.test.ts"),
      diff("src/__tests__/api.spec.mjs"),
      diff("src\\widget.test.tsx"),
      diff("src/test-utils.js"),
      diff("src/contest.js"),
    ]),
    ["test.js", "tests/unit/math.test.ts", "src/__tests__/api.spec.mjs", "src\\widget.test.tsx"],
  );
});

test("closed-loop (fixture API): cancel stops work and retry resets it to pending", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-closedloop-cancel-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const created = await req(base, "POST", "/api/tasks", {
      title: "Cancellable task",
      successCondition: "never runs to completion in this fixture",
    });
    assert.equal(created.status, 201, created.text);
    const taskId = created.data.id as string;

    const cancelled = await req(base, "POST", `/api/tasks/${taskId}/cancel`, {
      reason: "Cancelled by test user",
    });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.data.cancelled, 1);
    const afterCancel = await req(base, "GET", `/api/tasks/${taskId}`);
    assert.equal(afterCancel.data.status, "FAILED");
    assert.equal(afterCancel.data.cancelled, true);

    const retried = await req(base, "POST", `/api/tasks/${taskId}/retry`);
    assert.equal(retried.status, 200, retried.text);
    assert.equal(retried.data.reset, 1);
    assert.equal(retried.data.task.status, "PENDING");
    assert.equal(retried.data.task.cancelled, false);
    const detail = await req(base, "GET", `/api/tasks/${taskId}`);
    assert.ok(detail.data.history.some((h: any) => h.type === "retry_reset"));
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("closed-loop: stated success fields persist across a real app restart on the same DB file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-closedloop-restart-"));
  const dbPath = join(dir, "zenagentic.db");
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  let store = new ConversationStore(dbPath);
  let appServer = createApp(config, { store });
  let port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  let taskId = "";
  try {
    const created = await req(base, "POST", "/api/tasks", {
      title: "Restart-surviving task",
      successCondition: "typecheck passes",
      successChecks: ["typecheck", "test"],
      workspace: dir,
    });
    assert.equal(created.status, 201, created.text);
    // Allowlist order is normalised regardless of submission order.
    assert.deepEqual(created.data.successChecks, ["test", "typecheck"]);
    taskId = created.data.id as string;
  } finally {
    await close(appServer);
    store.close();
  }

  store = new ConversationStore(dbPath);
  appServer = createApp(config, { store });
  port = await listen(appServer);
  try {
    const after = await req(`http://127.0.0.1:${port}`, "GET", `/api/tasks/${taskId}`);
    assert.equal(after.status, 200, after.text);
    assert.equal(after.data.successCondition, "typecheck passes");
    assert.deepEqual(after.data.successChecks, ["test", "typecheck"]);
    assert.equal(after.data.verification, "unverified");
    assert.equal(store.schemaVersion, 6);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("closed-loop: execution success parks in REVIEW when success checks are stated (source guard)", () => {
  const serverSrc = readFileSync("src/server.ts", "utf8");
  assert.match(serverSrc, /Stated success checks gate verified completion/);
  assert.match(serverSrc, /current\.successChecks\.length > 0/);
  assert.match(serverSrc, /Task ready for review \(unverified\)/);
});

test("closed-loop UI (source checks): real Retry wiring, plain-language state, gated approve", () => {
  // Manual transitions no longer contain a fake Retry.
  assert.equal(appJs.includes('label: "Retry"'), false);
  // Retry goes through the real endpoint, then executes, as one explicit user action.
  assert.match(appJs, /data-retry-task=/);
  assert.match(appJs, /\/retry`, \{ method: "POST" \}/);
  assert.match(appJs, /\/execute`, \{ method: "POST" \}/);
  // Plain-language display states + next action.
  for (const label of [
    "Waiting for approval",
    "Unknown — needs attention",
    "Review — unverified",
    "Review — checks passed",
    "Completed — verified",
  ]) {
    assert.ok(appJs.includes(label), `missing display state ${label}`);
  }
  assert.match(appJs, /taskDisplayState\(t\)/);
  assert.match(appJs, /<strong>Next:<\/strong>/);
  // Approve & complete is disabled while stated checks are unverified.
  assert.match(appJs, /completionGated/);
  assert.match(appJs, /Approve &amp; complete/);
  assert.match(appJs, /alteredTestFiles/);
  // Creation captures success condition + allowlisted checks + privacy flags.
  assert.match(appJs, /id="taskSuccessCondition"/);
  assert.match(appJs, /class="task-success-check" value="test"/);
  assert.match(appJs, /id="taskLocalOnly"/);
  assert.match(appJs, /id="taskPrivacyRestricted"/);
});
