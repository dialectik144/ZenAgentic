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
 * Observable work stages on task detail (deterministic FIXTURES only):
 * generation = what the agent produced, verification = recorded checks /
 * independent reviewer outcome (never the generator's own claim),
 * improvement = proposed/saved knowledge that stays a proposal until the
 * user approves. Derived on read from existing records; no new storage.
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

const FAKE_DIFF = [
  {
    file: "src/math.js",
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: "--- a/src/math.js\n+++ b/src/math.js\n@@ -1 +1 @@\n-a\n+b",
  },
];

test("work stages (fixture API): not-run is unverified, passed checks verify, proposals stay proposals", async () => {
  // Minimal fake provider upstream so registry creation succeeds deterministically.
  const fakeProvider = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "reviewer-model" }] }));
  });
  const providerPort = await listen(fakeProvider);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-work-stages-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const provider = await req(base, "POST", "/api/registry/providers", {
      id: "stages-fixture",
      label: "Stages Fixture",
      kind: "openai-compatible",
      category: "local",
      baseUrl: `http://127.0.0.1:${providerPort}/v1`,
      model: "reviewer-model",
    });
    assert.equal(provider.status, 201, provider.text);
    const policy = await req(base, "POST", "/api/registry/verification-policies", {
      name: "Stages reviewer",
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

    function seedSessionWithChecks(sessionId: string, checks: DeterministicCheckResult[] | null, modelReview: unknown = null) {
      store.createCodingSession({
        id: sessionId,
        title: "Task: Fix the multiply bug",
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
        checks,
        checksStatus: checks === null ? "not_run" : checks[0]!.status === "passed" ? "passed" : "failed",
        checksRanAt: checks === null ? null : new Date().toISOString(),
        changedFiles: FAKE_DIFF as never,
        diffCheckedAt: checks === null ? null : new Date().toISOString(),
        modelReview: modelReview as never,
      };
      store.updateCodingSession(sessionId, { review, recordedInputTokens: 10, recordedOutputTokens: 5, recordedCostUsd: 0 });
    }

    // 1) Pending task, nothing ran, no stated checks, no reviewer policy:
    // generation and verification are honestly unavailable, nothing saved.
    const pending = store.createTask({
      title: "Explore the widget area",
      description: "look around",
      agentId: plainAgent.data.id,
      workspace: dir,
      status: "PENDING",
    });
    const pendingDetail = await req(base, "GET", `/api/tasks/${pending.id}`);
    assert.equal(pendingDetail.status, 200, pendingDetail.text);
    assert.equal(pendingDetail.data.workStages.generation.state, "not_run");
    assert.equal(pendingDetail.data.workStages.verification.state, "unavailable");
    assert.equal(pendingDetail.data.workStages.verification.checks.state, "not_stated");
    assert.equal(pendingDetail.data.workStages.verification.reviewer.state, "unavailable");
    assert.equal(pendingDetail.data.workStages.improvement.state, "none");
    assert.match(pendingDetail.data.workStages.improvement.summary, /Nothing saved as a lasting change/);
    assert.match(pendingDetail.data.workStages.improvement.note, /cannot silently rewrite/);

    // 2) REVIEW task: session completed, deterministic checks passed,
    // proposed memory + pending playbook proposal exist.
    const verifiedTask = store.createTask({
      title: "Fix the multiply bug",
      description: "multiply returns the wrong answer",
      successCondition: "npm test passes",
      successChecks: ["test"],
      agentId: plainAgent.data.id,
      workspace: dir,
      status: "REVIEW",
    });
    seedSessionWithChecks("ses-stages-pass", [checkResult("passed")]);
    store.updateTask(verifiedTask.id, { executionSessionId: "ses-stages-pass", result: "fixed multiply" });
    store.createMemory({
      title: "Outcome: Fix the multiply bug",
      content: "fixed multiply",
      source: `task:${verifiedTask.id}`,
      status: "proposed",
      visibility: "project",
    });
    store.createPlaybookProposal({
      taskId: verifiedTask.id,
      playbookId: "build-widget.md",
      playbookTitle: "Build Widget",
      rule: "check-guidance",
      status: "pending",
      evidence: ["stated check test failed"],
      rationale: "fixture rationale",
      proposedLine: "- Run `npm run test` before handoff.",
      diff: "fixture diff",
      changelogEntry: "- fixture",
      playbookHash: "abc",
      savedHash: null,
    });
    const verifiedDetail = await req(base, "GET", `/api/tasks/${verifiedTask.id}`);
    assert.equal(verifiedDetail.status, 200, verifiedDetail.text);
    const stages = verifiedDetail.data.workStages;
    assert.equal(stages.generation.state, "completed");
    assert.match(stages.generation.summary, /proposed changes to 1 file\(s\): src\/math\.js/);
    assert.equal(stages.verification.state, "passed");
    assert.equal(stages.verification.checks.state, "passed");
    assert.deepEqual(stages.verification.checks.results, [
      { script: "test", status: "passed", exitCode: 0 },
    ]);
    // No assigned policy: reviewer unavailable/optional, but deterministic pass still verifies.
    assert.equal(stages.verification.reviewer.state, "unavailable");
    assert.equal(stages.improvement.state, "proposed");
    assert.equal(stages.improvement.memory.state, "proposed");
    assert.match(stages.improvement.memory.summary, /inactive proposal until you approve/);
    assert.match(stages.improvement.memory.summary, new RegExp(`source task:${verifiedTask.id}`));
    assert.equal(stages.improvement.playbook.state, "proposed");
    assert.match(stages.improvement.playbook.summary, /playbook file is unchanged until you approve/);

    // 3) Checks failed + assigned reviewer reported issues: verification
    // failed (never presented as a verified improvement).
    const failedTask = store.createTask({
      title: "Fix the divide bug",
      description: "divide returns the wrong answer",
      successCondition: "npm test passes",
      successChecks: ["test"],
      agentId: reviewedAgent.data.id,
      workspace: dir,
      status: "REVIEW",
    });
    seedSessionWithChecks("ses-stages-fail", [checkResult("failed")], {
      status: "complete",
      policyId: policy.data.id,
      policyName: "Stages reviewer",
      modelRegistryId: provider.data.model.id,
      providerId: "stages-fixture",
      modelId: "reviewer-model",
      requestedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      summary: "nope",
      issues: [{ severity: "high", description: "wrong fix", evidence: "src/math.js line 1" }],
      rawReport: "{}",
      error: "",
    });
    store.updateTask(failedTask.id, { executionSessionId: "ses-stages-fail", result: "attempted divide fix" });
    const failedDetail = await req(base, "GET", `/api/tasks/${failedTask.id}`);
    assert.equal(failedDetail.status, 200, failedDetail.text);
    assert.equal(failedDetail.data.workStages.verification.state, "failed");
    assert.equal(failedDetail.data.workStages.verification.checks.state, "failed");
    assert.equal(failedDetail.data.workStages.verification.reviewer.state, "failed");
    assert.match(failedDetail.data.workStages.verification.summary, /Deterministic checks failed/);
    assert.equal(failedDetail.data.workStages.improvement.state, "none");

    // UI wiring (source checks): stages render in task detail; chat replies
    // are labelled not independently verified.
    assert.match(appJs, /Generation:</);
    assert.match(appJs, /Verification —/);
    assert.match(appJs, /Improvement:</);
    assert.match(appJs, /verification: not run \(not independently verified\)/);
  } finally {
    await close(app);
    await close(fakeProvider);
    rmSync(dir, { recursive: true, force: true });
  }
});
