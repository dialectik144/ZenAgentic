import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * Task review tests use a disposable project on disk with REAL deterministic
 * `npm run test` child processes, plus deterministic FIXTURES for OpenCode and
 * the reviewer provider. No paid/cloud inference is called.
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

const FAKE_DIFF = [
  {
    file: "src/math.js",
    status: "modified",
    additions: 1,
    deletions: 1,
    patch:
      "--- a/src/math.js\n+++ b/src/math.js\n@@ -1,3 +1,3 @@\n-export const answer = 4;\n+export const answer = 5;",
  },
];

async function startFakeOpenCode(diff: unknown[]) {
  const sessions = new Map<string, any>();
  let counter = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = request.method ?? "GET";
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) return void response.writeHead(204).end();
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };
      if (method === "GET" && path === "/api/info") return send(200, { version: "fake-review" });
      if (method === "GET" && path === "/api/project") return send(200, []);
      if (method === "GET" && path === "/api/agent") {
        return send(200, { data: [{ id: "build", name: "Build", mode: "primary", hidden: false }] });
      }
      if (method === "GET" && path === "/api/model") {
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
      if (method === "GET" && path === "/api/model/default") {
        return send(200, { data: { id: "free-model", providerID: "opencode", name: "Free" } });
      }
      if (method === "GET" && path === "/api/provider") {
        return send(200, { data: [{ id: "opencode", name: "OpenCode" }] });
      }
      if (method === "GET" && path === "/api/session/active") return send(200, { data: {} });
      if (method === "POST" && path === "/api/session") {
        counter += 1;
        const id = `ses_review_${counter}`;
        sessions.set(id, {
          id,
          title: body.title ?? "",
          agent: body.agent,
          model: body.model,
          outcome: "succeeded",
          cost: 0,
          tokens: { input: 1, output: 1 },
        });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) return send(200, { data: { id: "msg_1" } });
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) {
        return send(200, {
          data: [
            { id: "m1", type: "user", text: "fix", time: { created: Date.now() } },
            {
              id: "m2",
              type: "assistant",
              agent: "build",
              model: { providerID: "opencode", id: "free-model" },
              content: [{ type: "text", text: "Changed the answer." }],
              time: { created: Date.now() },
            },
            { id: "m3", type: "idle", outcome: "succeeded", time: { created: Date.now() } },
          ],
        });
      }
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) return send(200, { data: [] });
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) return send(200, { data: diff });
      const sessMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessMatch) {
        const s = sessions.get(sessMatch[1]!);
        return s ? send(200, { data: s }) : send(404, { message: "not found" });
      }
      return send(404, { message: `unhandled ${method} ${path}` });
    });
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
  return {
    url: `http://127.0.0.1:${port}/v1`,
    chatBodies,
    replies,
    server,
    close: () => close(server),
  };
}

test("task review (disposable project): deterministic failing check, diff snapshot, explicit model review and honest states", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-review-"));
  const project = join(dir, "project");
  const fake = await startFakeOpenCode(FAKE_DIFF);
  const reviewer = await startFakeReviewer();
  const savedEnv = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fake.url;
  process.env.OPENCODE_PASSWORD = "";
  delete process.env.OPENCODE_SERVICE_FILE;
  let store: ConversationStore | null = null;
  let app: ReturnType<typeof createApp> | null = null;
  try {
    // Create disposable project with a FAILING test script.
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ name: "disposable-review-project", private: true, scripts: { test: "node test.js" } }),
    );
    writeFileSync(join(project, "src", "math.js"), "export const answer = 5;\n");
    writeFileSync(
      join(project, "test.js"),
      'console.log("FAIL: actual 5 expected 4");\nprocess.exit(1);\n',
    );

    const config = loadConfig({ DATA_DIR: join(dir, "data") });
    store = new ConversationStore(":memory:");
    app = createApp(config, { store, fetchImpl: fetch });
    const port = await listen(app);
    const base = `http://127.0.0.1:${port}`;

    const create = await req(`${base}/api/coding/sessions`, "POST", {
      directory: project,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "Fix the math bug",
    });
    assert.equal(create.status, 201, create.text);
    const sessionId = create.data.id;

    // Finished session detail shows no reviewer configured plainly, and does
    // NOT call any model automatically.
    const detailBefore = await req(`${base}/api/coding/sessions/${sessionId}`, "GET");
    assert.equal(detailBefore.status, 200, detailBefore.text);
    assert.equal(detailBefore.data.opencode.status, "completed");
    assert.equal(detailBefore.data.review, null);
    assert.equal(detailBefore.data.reviewer.configured, false);
    assert.match(detailBefore.data.reviewer.message, /No reviewer configured/);
    assert.equal(reviewer.chatBodies.length, 0);

    // Requesting a model review before deterministic checks is rejected.
    const early = await req(`${base}/api/coding/sessions/${sessionId}/model-review`, "POST");
    assert.equal(early.status, 409);
    assert.match(early.data.error, /Run deterministic checks before requesting/);

    // Run real deterministic checks against the disposable failing project.
    const checks = await req(`${base}/api/coding/sessions/${sessionId}/checks`, "POST");
    assert.equal(checks.status, 200, checks.text);
    const review = checks.data.review;
    assert.equal(review.checksStatus, "failed");
    assert.equal(review.checks.length, 1);
    assert.equal(review.checks[0].script, "test");
    assert.equal(review.checks[0].status, "failed");
    assert.equal(review.checks[0].exitCode, 1);
    assert.match(review.checks[0].command, /npm run test/);
    assert.match(review.checks[0].output, /FAIL: actual 5 expected 4/);
    assert.deepEqual(review.changedFiles, FAKE_DIFF);
    assert.equal(review.modelReview, null);
    assert.equal(checks.data.reviewer.configured, false);
    assert.match(checks.data.reviewer.message, /No reviewer configured/);
    // Deterministic checks alone never trigger a model call.
    assert.equal(reviewer.chatBodies.length, 0);

    // The detail endpoint persists and returns the exact same diff/check state.
    const detailAfterChecks = await req(`${base}/api/coding/sessions/${sessionId}`, "GET");
    assert.deepEqual(detailAfterChecks.data.review.checks, review.checks);
    assert.deepEqual(detailAfterChecks.data.review.changedFiles, FAKE_DIFF);
    assert.equal(detailAfterChecks.data.session.review.checksStatus, "failed");

    // A model review cannot run without a configured reviewer (no inference).
    const noReviewerReview = await req(`${base}/api/coding/sessions/${sessionId}/model-review`, "POST");
    assert.equal(noReviewerReview.status, 400);
    assert.match(noReviewerReview.data.error, /No reviewer configured/);
    assert.equal(reviewer.chatBodies.length, 0);

    // Configure a local fake reviewer model + enabled verification policy.
    const provider = await req(`${base}/api/registry/providers`, "POST", {
      id: "review-fixture",
      label: "Review Fixture",
      kind: "openai-compatible",
      category: "local",
      baseUrl: reviewer.url,
      model: "reviewer-model",
    });
    assert.equal(provider.status, 201, provider.text);
    const reviewerModelRegistryId = provider.data.model.id;
    const policy = await req(`${base}/api/registry/verification-policies`, "POST", {
      name: "Manual review fixture",
      modelRegistryId: reviewerModelRegistryId,
      enabled: true,
      allowRemoteReview: false,
    });
    assert.equal(policy.status, 201, policy.text);
    const detailWithReviewer = await req(`${base}/api/coding/sessions/${sessionId}`, "GET");
    assert.equal(detailWithReviewer.data.reviewer.configured, true);
    assert.equal(detailWithReviewer.data.reviewer.policyId, policy.data.id);
    assert.equal(detailWithReviewer.data.reviewer.modelId, "reviewer-model");
    assert.equal(detailWithReviewer.data.reviewer.modelRegistryId, reviewerModelRegistryId);
    assert.equal(detailWithReviewer.data.reviewer.modelEnabled, true);
    assert.equal(detailWithReviewer.data.reviewer.verifiedChat, false);
    assert.equal(reviewer.chatBodies.length, 0);

    // 1) Reviewer wrongly claims tests passed despite failed deterministic checks.
    reviewer.replies.push(
      JSON.stringify({ summary: "All tests passed, no issues.", issues: [] }),
    );
    const contradiction = await req(`${base}/api/coding/sessions/${sessionId}/model-review`, "POST");
    assert.equal(contradiction.status, 200, contradiction.text);
    assert.equal(contradiction.data.ok, false);
    assert.equal(contradiction.data.review.modelReview.status, "invalid");
    assert.match(contradiction.data.review.modelReview.error, /claimed tests passed/i);
    assert.equal(contradiction.data.review.checksStatus, "failed");
    assert.equal(reviewer.chatBodies.length, 1);
    const firstPrompt = JSON.stringify(reviewer.chatBodies[0].messages);
    assert.match(firstPrompt, /FAIL: actual 5 expected 4/);
    assert.match(firstPrompt, /src\/math\.js/);
    assert.match(firstPrompt, /authoritative/i);
    assert.match(firstPrompt, /cannot edit files/i);

    // 2) Issue without evidence is rejected, not displayed as a valid finding.
    reviewer.replies.push(
      JSON.stringify({
        summary: "Bug found",
        issues: [{ severity: "high", description: "Wrong answer" }],
      }),
    );
    const noEvidence = await req(`${base}/api/coding/sessions/${sessionId}/model-review`, "POST");
    assert.equal(noEvidence.status, 200, noEvidence.text);
    assert.equal(noEvidence.data.ok, false);
    assert.equal(noEvidence.data.review.modelReview.status, "invalid");
    assert.match(noEvidence.data.review.modelReview.error, /missing evidence/i);
    assert.deepEqual(noEvidence.data.review.modelReview.issues, []);

    // 3) Valid review with a specific issue and evidence.
    reviewer.replies.push(
      JSON.stringify({
        summary: "Found one problem in the changed file; the deterministic test still fails.",
        issues: [
          {
            severity: "high",
            description: "math answer was changed to 5 while the test expects 4",
            evidence: "src/math.js diff (+answer = 5) and test output: FAIL: actual 5 expected 4",
          },
        ],
      }),
    );
    const valid = await req(`${base}/api/coding/sessions/${sessionId}/model-review`, "POST");
    assert.equal(valid.status, 200, valid.text);
    assert.equal(valid.data.ok, true);
    const mr = valid.data.review.modelReview;
    assert.equal(mr.status, "complete");
    assert.equal(mr.providerId, "review-fixture");
    assert.equal(mr.modelId, "reviewer-model");
    assert.equal(mr.issues.length, 1);
    assert.match(mr.issues[0].description, /math answer/);
    assert.match(mr.issues[0].evidence, /src\/math\.js/);
    assert.equal(valid.data.review.checksStatus, "failed");
    assert.deepEqual(valid.data.review.checks, review.checks);
    assert.deepEqual(valid.data.review.changedFiles, FAKE_DIFF);
    assert.equal(reviewer.chatBodies.length, 3);
    for (const body of reviewer.chatBodies) {
      assert.equal(body.model, "reviewer-model");
    }

    // Reviewer did not edit project files or test results.
    assert.equal(
      readFileSync(join(project, "src", "math.js"), "utf8"),
      "export const answer = 5;\n",
    );
    assert.match(readFileSync(join(project, "test.js"), "utf8"), /process\.exit\(1\)/);

    // Usage recorded under review source.
    const reviewUsage = store
      .listUsageEvents(100)
      .filter((u) => u.source === "review");
    assert.equal(reviewUsage.length, 3);

    // Reviewer agent policy: resolution matches agent execution precedence
    // (explicit override wins), and the actual request uses that model.
    const unusedModel = await req(`${base}/api/registry/models`, "POST", {
      providerId: "review-fixture",
      modelId: "unused-review-model",
      label: "unused",
    });
    assert.equal(unusedModel.status, 201, unusedModel.text);
    const reviewerAgent = await req(`${base}/api/agents`, "POST", {
      name: "Reviewer Agent Fixture",
      role: "reviewer",
      providerId: "review-fixture",
      modelRegistryId: unusedModel.data.id,
      model: "reviewer-model",
    });
    assert.equal(reviewerAgent.status, 201, reviewerAgent.text);
    assert.equal(reviewerAgent.data.modelSource, "override");
    assert.equal(reviewerAgent.data.effectiveModel, "reviewer-model");
    await req(`${base}/api/registry/verification-policies/${policy.data.id}`, "PATCH", {
      enabled: false,
    });
    const agentPolicy = await req(`${base}/api/registry/verification-policies`, "POST", {
      name: "Agent reviewer fixture",
      reviewerAgentId: reviewerAgent.data.id,
      enabled: true,
      allowRemoteReview: false,
    });
    assert.equal(agentPolicy.status, 201, agentPolicy.text);
    const detailWithAgentReviewer = await req(
      `${base}/api/coding/sessions/${sessionId}`,
      "GET",
    );
    assert.equal(detailWithAgentReviewer.data.reviewer.configured, true);
    assert.equal(detailWithAgentReviewer.data.reviewer.policyId, agentPolicy.data.id);
    assert.equal(detailWithAgentReviewer.data.reviewer.providerId, "review-fixture");
    assert.equal(detailWithAgentReviewer.data.reviewer.modelId, "reviewer-model");
    assert.equal(
      detailWithAgentReviewer.data.reviewer.modelRegistryId,
      reviewerModelRegistryId,
    );
    reviewer.replies.push(JSON.stringify({ summary: "No issues found.", issues: [] }));
    const agentReview = await req(
      `${base}/api/coding/sessions/${sessionId}/model-review`,
      "POST",
    );
    assert.equal(agentReview.status, 200, agentReview.text);
    assert.equal(agentReview.data.ok, true);
    assert.equal(reviewer.chatBodies.length, 4);
    assert.equal(reviewer.chatBodies[3].model, "reviewer-model");
    assert.equal(agentReview.data.review.modelReview.modelRegistryId, reviewerModelRegistryId);
    assert.equal(agentReview.data.review.modelReview.modelId, "reviewer-model");

    // Free readiness preflight rejects an unlisted reviewer model before any
    // inference call (no tokens spent, no fake chat request made).
    const unlistedModel = await req(`${base}/api/registry/models`, "POST", {
      providerId: "review-fixture",
      modelId: "unlisted-review-model",
      label: "unlisted",
    });
    assert.equal(unlistedModel.status, 201, unlistedModel.text);
    await req(`${base}/api/registry/verification-policies/${agentPolicy.data.id}`, "PATCH", {
      enabled: false,
    });
    const unlistedPolicy = await req(`${base}/api/registry/verification-policies`, "POST", {
      name: "Unlisted reviewer fixture",
      modelRegistryId: unlistedModel.data.id,
      enabled: true,
      allowRemoteReview: false,
    });
    assert.equal(unlistedPolicy.status, 201, unlistedPolicy.text);
    const unlistedAttempt = await req(
      `${base}/api/coding/sessions/${sessionId}/model-review`,
      "POST",
    );
    assert.equal(unlistedAttempt.status, 400);
    assert.match(unlistedAttempt.data.error, /not listed by its provider.*no review call/i);
    assert.equal(reviewer.chatBodies.length, 4);

    // Review state persists in the SQLite review_json column across reopen.
    const fileDb = join(dir, "persist.db");
    const fileStore = new ConversationStore(fileDb);
    fileStore.createCodingSession({
      id: "ses_persist",
      title: "persist",
      directory: project,
      agent: "build",
      providerId: "opencode",
      modelId: "free-model",
      status: "completed",
    });
    fileStore.updateCodingSession("ses_persist", {
      review: valid.data.review as any,
    });
    fileStore.close();
    const reopened = new ConversationStore(fileDb);
    const persisted = reopened.getCodingSession("ses_persist");
    assert.deepEqual(persisted?.review, valid.data.review);
    assert.equal(persisted?.review?.checksStatus, "failed");
    assert.equal(persisted?.review?.modelReview?.status, "complete");
    reopened.close();

    // Fix the disposable test and run checks again: actual passing state is
    // shown and any previous model review is cleared for the new snapshot.
    writeFileSync(join(project, "test.js"), 'console.log("PASS: answer matches");\nprocess.exit(0);\n');
    const recheck = await req(`${base}/api/coding/sessions/${sessionId}/checks`, "POST");
    assert.equal(recheck.status, 200, recheck.text);
    assert.equal(recheck.data.review.checksStatus, "passed");
    assert.equal(recheck.data.review.modelReview, null);
    assert.equal(recheck.data.review.checks[0].status, "passed");
    assert.equal(recheck.data.review.checks[0].exitCode, 0);
    assert.match(recheck.data.review.checks[0].output, /PASS: answer matches/);

    // A fresh session on the fixed project reports the same actual passing state.
    const create2 = await req(`${base}/api/coding/sessions`, "POST", {
      directory: project,
      providerID: "opencode",
      modelId: "free-model",
      agent: "build",
      prompt: "Already fixed",
    });
    assert.equal(create2.status, 201, create2.text);
    const checksPass = await req(
      `${base}/api/coding/sessions/${create2.data.id}/checks`,
      "POST",
    );
    assert.equal(checksPass.status, 200, checksPass.text);
    assert.equal(checksPass.data.review.checksStatus, "passed");
    assert.equal(checksPass.data.review.checks[0].status, "passed");
    assert.equal(checksPass.data.review.checks[0].exitCode, 0);
    assert.match(checksPass.data.review.checks[0].output, /PASS: answer matches/);
    assert.equal(checksPass.data.review.modelReview, null);
  } finally {
    if (app) await close(app).catch(() => {});
    store?.close();
    await fake.close();
    await reviewer.close();
    for (const [k, v] of [
      ["OPENCODE_SERVER_URL", savedEnv.url],
      ["OPENCODE_PASSWORD", savedEnv.password],
      ["OPENCODE_SERVICE_FILE", savedEnv.file],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("task review UI (source checks, not rendered): shows diff, checks and review state; no auto reviewer call", () => {
  const app = readFileSync("public/app.js", "utf8");
  assert.match(app, /Task review: changed files, test results &amp; review state/);
  assert.match(app, /Run deterministic checks/);
  assert.match(app, /No reviewer configured\./);
  assert.match(app, /Request independent model review/);
  assert.match(app, /Explicit request only — never runs automatically/);
  assert.match(app, /Review response rejected\./);
  assert.match(app, /\/api\/coding\/sessions\/\$\{encodeURIComponent\(sessionId\)\}\/checks/);
  assert.match(app, /\/api\/coding\/sessions\/\$\{encodeURIComponent\(sessionId\)\}\/model-review/);
  assert.match(app, /Check reviewer connection/);
  assert.match(app, /\/api\/models\/\$\{encodeURIComponent\(modelRegistryId\)\}\/check/);
});
