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
import { emptyReviewState, type CodingReviewState, type DeterministicCheckResult } from "../src/review.js";

/**
 * Verification & execution integrity (deterministic FIXTURES: fake OpenCode
 * diff + fake reviewer provider; no paid/live inference):
 *  - a PATCH must not downgrade the contract (checks/agent/success
 *    condition) and complete in the same request;
 *  - completion re-establishes evidence freshness at final acceptance
 *    (live diff vs recorded snapshot) instead of trusting a stale pass;
 *  - task reviewer verdicts are bound to the contract they reviewed;
 *  - a delayed reviewer response cannot overwrite newer evidence;
 *  - create-as-COMPLETED cannot bypass an assigned reviewer policy.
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

const OLD_DIFF = [
  { file: "src/math.js", status: "modified", additions: 1, deletions: 1, patch: "--- a/src/math.js\n+++ b/src/math.js\n@@ -1 +1 @@\n-a\n+b" },
];
const NEW_DIFF = [
  { file: "src/other.js", status: "modified", additions: 2, deletions: 0, patch: "--- a/src/other.js\n+++ b/src/other.js\n@@ -0 +1,2 @@\n+x\n+y" },
];

async function startFakeOpenCode() {
  let diff: unknown = OLD_DIFF;
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const send = (payload: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (path === "/api/info") return send({ version: "fake" });
    if (/^\/api\/session\/[^/]+\/diff$/.test(path)) return send({ data: diff });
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

async function startFakeReviewer() {
  const replies: string[] = [];
  let holdGate: Promise<void> | null = null;
  let releaseHold: (() => void) | null = null;
  let enteredResolve: (() => void) | null = null;
  const entered = new Promise<void>((resolve) => {
    enteredResolve = resolve;
  });
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      void (async () => {
        const path = new URL(request.url ?? "/", "http://localhost").pathname;
        if (path.endsWith("/models")) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ data: [{ id: "reviewer-model" }] }));
          return;
        }
        if (path.endsWith("/chat/completions")) {
          enteredResolve?.();
          if (holdGate) await holdGate;
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const reply = replies.length > 0 ? replies.shift()! : "{}";
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              model: body.model,
              choices: [{ message: { content: reply } }],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            }),
          );
          return;
        }
        response.writeHead(404).end("{}");
      })();
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/v1`,
    replies,
    entered,
    hold: () => {
      holdGate = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
    },
    release: () => {
      releaseHold?.();
      holdGate = null;
    },
    server,
    close: () => close(server),
  };
}

function checkResult(status: "passed" | "failed"): DeterministicCheckResult {
  return {
    script: "test",
    command: "npm run test",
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

test("verification integrity (fixture API): no same-request downgrade, freshness+contract binding at completion, concurrent review discarded, create gate", async () => {
  const fakeOpenCode = await startFakeOpenCode();
  const reviewer = await startFakeReviewer();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-verification-integrity-"));
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fakeOpenCode.url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const provider = await req(base, "POST", "/api/registry/providers", {
      id: "integrity-fixture",
      label: "Integrity Fixture",
      kind: "openai-compatible",
      category: "local",
      baseUrl: reviewer.url,
      model: "reviewer-model",
    });
    assert.equal(provider.status, 201, provider.text);
    const policy = await req(base, "POST", "/api/registry/verification-policies", {
      name: "Integrity reviewer",
      modelRegistryId: provider.data.model.id,
      enabled: true,
      allowRemoteReview: false,
    });
    assert.equal(policy.status, 201, policy.text);
    const plainAgent = await req(base, "POST", "/api/agents", {
      name: "Plain Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
    });
    assert.equal(plainAgent.status, 201, plainAgent.text);
    const reviewedAgent = await req(base, "POST", "/api/agents", {
      name: "Reviewed Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
      verificationPolicyId: policy.data.id,
    });
    assert.equal(reviewedAgent.status, 201, reviewedAgent.text);

    let sessionCounter = 0;
    function seedTask(opts: {
      agentId: string;
      checkStatus: "passed" | "failed";
      snapshotDiff?: unknown;
      successCondition?: string;
    }) {
      sessionCounter += 1;
      const sessionId = `ses-integrity-${sessionCounter}`;
      const task = store.createTask({
        title: "Fix the multiply bug",
        description: "multiply returns the wrong answer",
        successCondition: opts.successCondition ?? "npm test passes and multiply returns 4",
        successChecks: ["test"],
        agentId: opts.agentId,
        workspace: dir,
        status: "REVIEW",
      });
      store.createCodingSession({
        id: sessionId,
        title: `Task: ${task.title}`,
        directory: dir,
        agent: "build",
        providerId: "opencode",
        modelId: "free-model",
        status: "completed",
        latestPrompt: "fixture",
        timeoutMs: 1000,
      });
      const review: CodingReviewState = {
        ...emptyReviewState(),
        checks: [checkResult(opts.checkStatus)],
        checksStatus: opts.checkStatus,
        checksRanAt: new Date().toISOString(),
        changedFiles: (opts.snapshotDiff ?? OLD_DIFF) as never,
        diffCheckedAt: new Date().toISOString(),
      };
      store.updateCodingSession(sessionId, { review, recordedInputTokens: 10, recordedOutputTokens: 5, recordedCostUsd: 0 });
      store.updateTask(task.id, { executionSessionId: sessionId, result: "attempted fix" });
      return { taskId: task.id, sessionId };
    }
    const taskHistory = (taskId: string) => (store.getTask(taskId) as any).history as Array<{ type: string; message: string }>;
    const blockedEvents = (taskId: string) => taskHistory(taskId).filter((e) => e.type === "completion_blocked").length;

    // A1: removing the failing check and completing in ONE request is blocked;
    // the stored contract is untouched. The legitimate two-step path works.
    fakeOpenCode.setDiff(OLD_DIFF);
    const a1 = seedTask({ agentId: plainAgent.data.id, checkStatus: "failed" });
    const downgrade = await req(base, "PATCH", `/api/tasks/${a1.taskId}`, { successChecks: [], status: "COMPLETED" });
    assert.equal(downgrade.status, 400, downgrade.text);
    assert.match(downgrade.data.error, /contract changed|same request/i);
    assert.equal(store.getTask(a1.taskId)!.status, "REVIEW");
    assert.deepEqual([...store.getTask(a1.taskId)!.successChecks], ["test"]);
    assert.ok(blockedEvents(a1.taskId) >= 1);
    const step1 = await req(base, "PATCH", `/api/tasks/${a1.taskId}`, { successChecks: [] });
    assert.equal(step1.status, 200, step1.text);
    assert.equal(store.getTask(a1.taskId)!.status, "REVIEW");
    assert.ok(taskHistory(a1.taskId).some((e) => e.type === "user_corrected"));
    const step2 = await req(base, "PATCH", `/api/tasks/${a1.taskId}`, { status: "COMPLETED" });
    assert.equal(step2.status, 200, step2.text);

    // A2: swapping in a reviewer-gated agent and completing in ONE request is blocked.
    const a2 = seedTask({ agentId: plainAgent.data.id, checkStatus: "passed" });
    const swap = await req(base, "PATCH", `/api/tasks/${a2.taskId}`, {
      agentId: reviewedAgent.data.id,
      status: "COMPLETED",
    });
    assert.equal(swap.status, 400, swap.text);
    assert.equal(store.getTask(a2.taskId)!.status, "REVIEW");
    assert.equal(store.getTask(a2.taskId)!.agentId, plainAgent.data.id);

    // B: freshness at final acceptance — live diff moved after checks passed.
    const b1 = seedTask({ agentId: plainAgent.data.id, checkStatus: "passed" });
    fakeOpenCode.setDiff(OLD_DIFF);
    const freshOk = await req(base, "PATCH", `/api/tasks/${b1.taskId}`, { status: "COMPLETED" });
    assert.equal(freshOk.status, 200, freshOk.text);
    const b2 = seedTask({ agentId: plainAgent.data.id, checkStatus: "passed" });
    fakeOpenCode.setDiff(NEW_DIFF);
    const stale = await req(base, "PATCH", `/api/tasks/${b2.taskId}`, { status: "COMPLETED" });
    assert.equal(stale.status, 400, stale.text);
    assert.match(stale.data.error, /stale|differ|re-run/i);
    assert.equal(store.getTask(b2.taskId)!.status, "REVIEW");
    assert.ok(blockedEvents(b2.taskId) >= 1);
    fakeOpenCode.setDiff(OLD_DIFF);

    // B2: reviewer verdict is bound to the contract reviewed. Passing review,
    // then a contract edit, then completion: blocked until re-review.
    const b3 = seedTask({ agentId: reviewedAgent.data.id, checkStatus: "passed" });
    reviewer.replies.push(JSON.stringify({ summary: "Contract met, no issues.", issues: [] }));
    const reviewRes = await req(base, "POST", `/api/tasks/${b3.taskId}/model-review`, {});
    assert.equal(reviewRes.status, 200, reviewRes.text);
    const mr = store.getCodingSession(b3.sessionId)!.review!.modelReview!;
    assert.equal(mr.status, "complete");
    assert.equal(typeof (mr as any).taskContractFingerprint, "string");
    const drift = await req(base, "PATCH", `/api/tasks/${b3.taskId}`, { successCondition: "something entirely different now" });
    assert.equal(drift.status, 200, drift.text);
    const driftComplete = await req(base, "PATCH", `/api/tasks/${b3.taskId}`, { status: "COMPLETED" });
    assert.equal(driftComplete.status, 400, driftComplete.text);
    assert.match(driftComplete.data.error, /contract changed since|re-request.*reviewer|bound/i);
    assert.equal(store.getTask(b3.taskId)!.status, "REVIEW");

    // C: delayed reviewer must not overwrite newer evidence.
    const c1 = seedTask({ agentId: reviewedAgent.data.id, checkStatus: "passed" });
    reviewer.hold();
    reviewer.replies.push(JSON.stringify({ summary: "Looks good.", issues: [] }));
    const pendingReview = req(base, "POST", `/api/tasks/${c1.taskId}/model-review`, {});
    await reviewer.entered;
    const newerChecksAt = new Date(Date.now() + 60_000).toISOString();
    store.updateCodingSession(c1.sessionId, {
      review: {
        ...emptyReviewState(),
        checks: [checkResult("passed")],
        checksStatus: "passed",
        checksRanAt: newerChecksAt,
        changedFiles: NEW_DIFF as never,
        diffCheckedAt: newerChecksAt,
        modelReview: null,
      },
    });
    reviewer.release();
    const lateReview = await pendingReview;
    assert.equal(lateReview.status, 409, lateReview.text);
    const storedAfter = store.getCodingSession(c1.sessionId)!;
    assert.equal(storedAfter.review!.checksRanAt, newerChecksAt);
    assert.equal(storedAfter.review!.modelReview, null);

    // D: create-as-COMPLETED cannot bypass an assigned enabled reviewer.
    const created = await req(base, "POST", "/api/tasks", {
      title: "Complete on arrival task",
      description: "has details",
      successCondition: "done immediately",
      agentId: reviewedAgent.data.id,
      workspace: dir,
      status: "COMPLETED",
    });
    assert.equal(created.status, 400, created.text);
    assert.match(created.data.error, /reviewer|verification/i);

    assert.ok(appJs.length > 0);
  } finally {
    await close(app);
    await close(fakeOpenCode.server);
    await close(reviewer.server);
    rmSync(dir, { recursive: true, force: true });
    if (saved.url === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = saved.url;
    if (saved.password === undefined) delete process.env.OPENCODE_PASSWORD;
    else process.env.OPENCODE_PASSWORD = saved.password;
    if (saved.file === undefined) delete process.env.OPENCODE_SERVICE_FILE;
    else process.env.OPENCODE_SERVICE_FILE = saved.file;
  }
});

test("verification freshness (fixture API): completion is blocked when OpenCode cannot re-establish the diff", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-verification-freshness-"));
  const savedUrl = process.env.OPENCODE_SERVER_URL;
  process.env.OPENCODE_SERVER_URL = "http://127.0.0.1:1";
  process.env.OPENCODE_PASSWORD = "fixture-password";
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const agent = store.createAgent({ name: "Builder", role: "builder" });
    const task = store.createTask({
      title: "Fix the multiply bug",
      description: "multiply returns the wrong answer",
      successCondition: "npm test passes",
      successChecks: ["test"],
      agentId: agent.id,
      workspace: dir,
      status: "REVIEW",
    });
    store.createCodingSession({
      id: "ses-freshness-1",
      title: "Task: Fix the multiply bug",
      directory: dir,
      agent: "build",
      providerId: "opencode",
      modelId: "free-model",
      status: "completed",
      latestPrompt: "fixture",
      timeoutMs: 1000,
    });
    store.updateCodingSession("ses-freshness-1", {
      review: {
        ...emptyReviewState(),
        checks: [checkResult("passed")],
        checksStatus: "passed",
        checksRanAt: new Date().toISOString(),
        changedFiles: OLD_DIFF as never,
        diffCheckedAt: new Date().toISOString(),
      },
    });
    store.updateTask(task.id, { executionSessionId: "ses-freshness-1", result: "attempted fix" });
    const res = await req(base, "PATCH", `/api/tasks/${task.id}`, { status: "COMPLETED" });
    assert.equal(res.status, 400, res.text);
    assert.match(res.data.error, /stale|unavailable|re-run|differ/i);
    assert.equal(store.getTask(task.id)!.status, "REVIEW");
  } finally {
    await close(app);
    rmSync(dir, { recursive: true, force: true });
    if (savedUrl === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = savedUrl;
  }
});
