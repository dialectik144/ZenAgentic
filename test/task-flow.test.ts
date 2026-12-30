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
import { emptyReviewState, type DeterministicCheckResult } from "../src/review.js";

/**
 * Unified task-flow surface checks (fixture API + UI source wiring):
 * goal/success condition capture, proposed model data, changed-files and
 * cost/provider evidence on the task, and plain-language controls.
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

test("task flow (fixture API): goal, success condition, proposed model data, changed files and actual cost", async () => {
  const fakeOpenCode = await startFakeOpenCode([
    { file: "src/calculator.js", status: "modified", additions: 2, deletions: 1, patch: "" },
    { file: "src/index.js", status: "modified", additions: 1, deletions: 0, patch: "" },
  ]);
  const restoreOpenCodeEnv = useFakeOpenCode(fakeOpenCode.url);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-task-flow-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const builtin = store.findModel("local-qwen", config.providers[0]!.model);
    assert.ok(builtin, "seeded builtin model record");
    const agent = store.createAgent({
      name: "Flow Builder",
      role: "builder",
      memoryAccess: "none",
      modelRegistryId: builtin.id,
      toolPermissions: { shell: "deny" },
    });

    // The proposed model the creation form shows comes from agent enrichment.
    const agents = await req(base, "GET", "/api/agents");
    const enriched = agents.data.agents.find((a: any) => a.id === agent.id);
    assert.equal(enriched.effectiveProviderId, "local-qwen");
    assert.equal(enriched.effectiveModel, builtin.modelId);
    assert.equal(enriched.modelSource, "registry");
    assert.equal(enriched.toolPermissions.shell, "deny");

    const created = await req(base, "POST", "/api/tasks", {
      title: "Fix the calculator multiply bug",
      description: "multiply returns wrong sums",
      successCondition: "npm test passes and multiply returns correct sums",
      successChecks: ["test"],
      agentId: agent.id,
      workspace: dir,
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.successCondition, "npm test passes and multiply returns correct sums");
    const taskId = created.data.id as string;

    const session = store.createCodingSession({
      id: "ses-flow-1",
      title: "Task: Fix the calculator multiply bug",
      directory: dir,
      agent: "build",
      providerId: "opencode",
      modelId: "free-model",
      status: "completed",
    });
    store.updateTask(taskId, { executionSessionId: session.id, status: "ACTIVE" });
    store.updateCodingSession(session.id, {
      recordedCostUsd: 0.02,
      recordedInputTokens: 100,
      recordedOutputTokens: 40,
      review: {
        ...emptyReviewState(),
        checks: [passCheck()],
        checksStatus: "passed",
        checksRanAt: new Date().toISOString(),
        changedFiles: [
          { file: "src/calculator.js", status: "modified", additions: 2, deletions: 1, patch: "" },
          { file: "src/index.js", status: "modified", additions: 1, deletions: 0, patch: "" },
        ],
      },
    });
    const toReview = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "REVIEW" });
    assert.equal(toReview.status, 200, toReview.text);

    const detail = await req(base, "GET", `/api/tasks/${taskId}`);
    assert.equal(detail.data.execution.providerId, "opencode");
    assert.equal(detail.data.execution.modelId, "free-model");
    assert.equal(detail.data.execution.recordedCostUsd, 0.02);
    assert.deepEqual(detail.data.execution.changedFiles, ["src/calculator.js", "src/index.js"]);
    assert.equal(detail.data.verificationDetail.checks[0].status, "passed");

    const completed = await req(base, "PATCH", `/api/tasks/${taskId}`, { status: "COMPLETED" });
    assert.equal(completed.status, 200, completed.text);
    assert.equal(completed.data.verification, "verified");
    assert.equal(completed.data.execution.recordedCostUsd, 0.02);
  } finally {
    await close(appServer);
    await fakeOpenCode.close();
    restoreOpenCodeEnv();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("task flow UI (source checks): proposed model/tool lines, advanced collapsed, plain controls and evidence", () => {
  const appJs = readFileSync("public/app.js", "utf8");
  // Proposed model + tool scope are shown before creation.
  assert.match(appJs, /id="taskAgentModelLine"/);
  assert.match(appJs, /id="taskToolScopeLine"/);
  assert.match(appJs, /Coding model:/);
  // Advanced choices stay available but collapsed.
  assert.match(appJs, /<details>\s*<summary>Advanced options/);
  // Start / follow / pause-or-cancel / resume controls stay plain.
  assert.match(appJs, /label: "Back to pending"/);
  assert.match(appJs, /data-execute-task=/);
  assert.match(appJs, /data-cancel-task=/);
  assert.match(appJs, /Retry \(reset \+ run\)/);
  assert.match(appJs, /Back to pending only changes the task state/);
  // Review evidence: changed files and recorded cost/provider on the task.
  assert.match(appJs, /Changed files:/);
  assert.match(appJs, /Recorded cost:/);
  assert.match(appJs, /Approve &amp; complete/);
});
