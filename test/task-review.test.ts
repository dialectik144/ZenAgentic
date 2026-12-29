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
 * Task-level independent model review (deterministic FIXTURES for the
 * reviewer provider and OpenCode diff — no paid/live inference). The
 * reviewer inspects contract + diff + recorded checks; it cannot edit and
 * cannot override deterministic results. A passing reviewer verdict is
 * required only when the task agent opts in via verificationPolicyId.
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

const FAKE_DIFF = [
  {
    file: "src/math.js",
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: "--- a/src/math.js\n+++ b/src/math.js\n@@ -1,3 +1,3 @@\n-export const answer = 4;\n+export const answer = 5;",
  },
];

async function startFakeOpenCode() {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const send = (payload: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (path === "/api/info") return send({ version: "fake" });
    if (/^\/api\/session\/[^/]+\/diff$/.test(path)) return send({ data: FAKE_DIFF });
    response.writeHead(404).end("{}");
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, server, close: () => close(server) };
}

async function startFakeReviewer() {
  const chatBodies: any[] = [];
  const replies: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "reviewer-model" }] }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        chatBodies.push(body);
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
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, chatBodies, replies, server, close: () => close(server) };
}

function passedCheck(): DeterministicCheckResult {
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

test("task model review (fixture API): pass allows completion; issues/inconclusive keep it unverified; optional without a policy", async () => {
  const fakeOpenCode = await startFakeOpenCode();
  const reviewer = await startFakeReviewer();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-task-review-"));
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
      id: "review-fixture",
      label: "Review Fixture",
      kind: "openai-compatible",
      category: "local",
      baseUrl: reviewer.url,
      model: "reviewer-model",
    });
    assert.equal(provider.status, 201, provider.text);
    const policy = await req(base, "POST", "/api/registry/verification-policies", {
      name: "Task review fixture",
      modelRegistryId: provider.data.model.id,
      enabled: true,
      allowRemoteReview: false,
    });
    assert.equal(policy.status, 201, policy.text);

    const agent = await req(base, "POST", "/api/agents", {
      name: "Reviewed Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
      verificationPolicyId: policy.data.id,
    });
    assert.equal(agent.status, 201, agent.text);
    const plainAgent = await req(base, "POST", "/api/agents", {
      name: "Plain Builder",
      role: "builder",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
    });
    assert.equal(plainAgent.status, 201, plainAgent.text);

    function seedTask(agentId: string, sessionId: string, checksRan: boolean) {
      const task = store.createTask({
        title: "Fix the multiply bug",
        description: "multiply returns the wrong answer",
        successCondition: "npm test passes and multiply returns 4",
        successChecks: ["test"],
        agentId,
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
        checks: checksRan ? [passedCheck()] : null,
        checksStatus: checksRan ? "passed" : "not_run",
        checksRanAt: checksRan ? new Date().toISOString() : null,
        changedFiles: FAKE_DIFF as never,
        diffCheckedAt: checksRan ? new Date().toISOString() : null,
      };
      store.updateCodingSession(sessionId, { review, recordedInputTokens: 10, recordedOutputTokens: 5, recordedCostUsd: 0 });
      store.updateTask(task.id, { executionSessionId: sessionId });
      return task.id;
    }
    const resetReview = (sessionId: string) => {
      const current = store.getCodingSession(sessionId)!;
      store.updateCodingSession(sessionId, {
        review: { ...current.review!, modelReview: null, updatedAt: new Date().toISOString() },
      });
    };

    const taskId = seedTask(agent.data.id, "ses-task-review-1", true);

    // Checks not run yet on a second task: reviewer endpoint refuses (409).
    const uncheckedId = seedTask(agent.data.id, "ses-task-review-2", false);
    const tooEarly = await req(base, "POST", `/api/tasks/${uncheckedId}/model-review`, {});
    assert.equal(tooEarly.status, 409, tooEarly.text);
    assert.match(tooEarly.data.error, /Run deterministic checks/);

    // 1) Pass: reviewer sees the contract; zero issues; completion allowed.
    reviewer.replies.push(JSON.stringify({ summary: "Contract met and no issues found in the diff.", issues: [] }));
    const pass = await req(base, "POST", `/api/tasks/${taskId}/model-review`, {});
    assert.equal(pass.status, 200, pass.text);
    assert.equal(pass.data.ok, true);
    assert.equal(pass.data.review.modelReview.status, "complete");
    assert.equal(pass.data.review.modelReview.policyId, policy.data.id);
    const promptText = JSON.stringify(reviewer.chatBodies[reviewer.chatBodies.length - 1].messages);
    assert.match(promptText, /TASK CONTRACT/);
    assert.match(promptText, /npm test passes and multiply returns 4/);
    assert.match(promptText, /cannot edit files/i);
    const afterPass = await req(base, "GET", `/api/tasks/${taskId}`);
    assert.equal(afterPass.data.execution.modelReview.status, "complete");
    const completed = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "COMPLETED" });
    assert.equal(completed.status, 200, completed.text);

    // 2) Fail (reviewer issues with evidence): completion blocked, task stays REVIEW.
    const failId = seedTask(agent.data.id, "ses-task-review-3", true);
    reviewer.replies.push(
      JSON.stringify({
        summary: "Found a problem against the contract.",
        issues: [{ severity: "high", description: "answer is still wrong", evidence: "src/math.js diff shows answer = 5 while contract expects 4" }],
      }),
    );
    const failReview = await req(base, "POST", `/api/tasks/${failId}/model-review`, {});
    assert.equal(failReview.status, 200, failReview.text);
    assert.equal(failReview.data.review.modelReview.issues.length, 1);
    const blockedFail = await req(base, "PATCH", `/api/tasks/${failId}`, { status: "COMPLETED" });
    assert.equal(blockedFail.status, 400, blockedFail.text);
    assert.match(blockedFail.data.error, /independent review has not passed/);
    const afterFail = await req(base, "GET", `/api/tasks/${failId}`);
    assert.equal(afterFail.data.status, "REVIEW");
    assert.ok(afterFail.data.history.some((h: any) => h.type === "completion_blocked"));

    // 3) Inconclusive (unparseable reviewer reply): stored invalid; still blocked.
    resetReview("ses-task-review-3");
    reviewer.replies.push("not json at all");
    const inconclusive = await req(base, "POST", `/api/tasks/${failId}/model-review`, {});
    assert.equal(inconclusive.status, 200, inconclusive.text);
    assert.equal(inconclusive.data.ok, false);
    assert.equal(inconclusive.data.review.modelReview.status, "invalid");
    const blockedInconclusive = await req(base, "PATCH", `/api/tasks/${failId}`, { status: "COMPLETED" });
    assert.equal(blockedInconclusive.status, 400, blockedInconclusive.text);
    assert.match(blockedInconclusive.data.error, /independent review has not passed/);

    // 4) Optional by default: agent without an assigned policy completes on checks alone.
    const plainId = seedTask(plainAgent.data.id, "ses-task-review-4", true);
    const plainDone = await req(base, "PATCH", `/api/tasks/${plainId}`, { status: "COMPLETED" });
    assert.equal(plainDone.status, 200, plainDone.text);
  } finally {
    await close(app).catch(() => {});
    store.close();
    await fakeOpenCode.close();
    await reviewer.close();
    if (saved.url === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = saved.url;
    if (saved.password === undefined) delete process.env.OPENCODE_PASSWORD;
    else process.env.OPENCODE_PASSWORD = saved.password;
    if (saved.file !== undefined) process.env.OPENCODE_SERVICE_FILE = saved.file;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("task reviewer UI: verdict line and request button are wired (source checks)", () => {
  assert.match(appJs, /data-task-review/);
  assert.match(appJs, /Request reviewer/);
  assert.match(appJs, /Reviewer:/);
  assert.match(appJs, /reviewer inconclusive/);
});
