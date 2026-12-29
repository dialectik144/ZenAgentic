import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";
import { emptyReviewState, type DeterministicCheckResult } from "../src/review.js";
import { selectRoute, type RouteModelInput } from "../src/routing.js";

/**
 * Evidence-based routing fixtures. Every recommendation below is verified
 * against hand-computed aggregates from the seeded stored records
 * (task outcomes, deterministic check results, usage latency/cost).
 * No capability is inferred from a model name.
 */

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

type Outcome = "pass" | "fail" | "unverified" | "sessionFailed";

interface SeedCtx {
  store: ConversationStore;
  projectA: string;
  projectB: string;
  builder: string;
  planner: string;
  seq: number;
  modelA: { providerId: string; modelId: string };
  modelB: { providerId: string; modelId: string };
  modelC: { providerId: string; modelId: string };
}

function seedRun(
  ctx: SeedCtx,
  opts: { projectId: string; agentId: string; providerId: string; modelId: string; outcome: Outcome; reportedCostUsd?: number | null },
) {
  ctx.seq += 1;
  const seq = ctx.seq;
  const task = ctx.store.createTask({
    title: `evidence run ${seq}`,
    projectId: opts.projectId,
    agentId: opts.agentId,
    successChecks: ["test"],
  });
  const session = ctx.store.createCodingSession({
    id: `ses-ev-${seq}`,
    title: `Task: evidence run ${seq}`,
    directory: "/tmp",
    agent: "build",
    providerId: opts.providerId,
    modelId: opts.modelId,
    status: opts.outcome === "sessionFailed" ? "failed" : "completed",
  });
  ctx.store.updateTask(task.id, { executionSessionId: session.id, status: "ACTIVE" });
  const review =
    opts.outcome === "pass"
      ? { checks: [checkResult("passed")], checksStatus: "passed" as const, checksRanAt: new Date().toISOString() }
      : opts.outcome === "fail"
        ? { checks: [checkResult("failed")], checksStatus: "failed" as const, checksRanAt: new Date().toISOString() }
        : opts.outcome === "unverified"
          ? { checks: [], checksStatus: "none" as const, checksRanAt: null }
          : { checks: [], checksStatus: "not_run" as const, checksRanAt: null };
  ctx.store.updateCodingSession(session.id, { review: { ...emptyReviewState(), ...review } });
  if (opts.outcome !== "sessionFailed") {
    const reported = opts.reportedCostUsd ?? null;
    ctx.store.recordUsage({
      taskId: session.id,
      provider: opts.providerId,
      model: opts.modelId,
      source: "opencode-coding-agent",
      reportedCostUsd: reported,
      costSource: reported !== null ? "reported" : "unavailable",
      latencyMs: null,
    });
  }
  return task;
}

function seedWorld(store: ConversationStore, config: ReturnType<typeof loadConfig>): SeedCtx {
  store.syncProviderConfigs(config.providers);
  store.seedModelsFromConfig(config.providers, config.pricing);
  store.createProviderConfig({
    id: "cheap-cloud",
    label: "Cheap Cloud",
    kind: "openai-compatible",
    category: "cloud",
    baseUrl: "https://example.invalid/v1",
    model: "cheap-1",
    apiKeyEnv: "DEEPSEEK_API_KEY",
  });
  store.createModel({
    providerId: "cheap-cloud",
    modelId: "cheap-1",
    label: "Cheap One",
    inputPricePer1M: 0.01,
    outputPricePer1M: 0.02,
    enabled: true,
  });
  store.createModel({
    providerId: "local-qwen",
    modelId: "unmeasured-1",
    label: "Unmeasured One",
    enabled: true,
  });
  const projectA = store.createProject("Project A");
  const projectB = store.createProject("Project B");
  const builder = store.createAgent({ name: "Builder", role: "builder", memoryAccess: "none" });
  const planner = store.createAgent({ name: "Planner", role: "planner", memoryAccess: "none" });
  return {
    store,
    projectA: projectA.id,
    projectB: projectB.id,
    builder: builder.id,
    planner: planner.id,
    seq: 0,
    modelA: { providerId: "local-qwen", modelId: config.providers[0]!.model },
    modelB: { providerId: "cheap-cloud", modelId: "cheap-1" },
    modelC: { providerId: "local-qwen", modelId: "unmeasured-1" },
  };
}

test("routing evidence (fixture API): aggregates separate measured, estimated and missing data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-routing-evidence-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const ctx = seedWorld(store, config);
  const A = ctx.modelA;
  const B = ctx.modelB;

  // Model A, coding, project A: 3 pass, 1 check-fail, 1 unverified, 1 session failure.
  for (let i = 0; i < 3; i++) seedRun(ctx, { projectId: ctx.projectA, agentId: ctx.builder, ...A, outcome: "pass", reportedCostUsd: 0.01 });
  seedRun(ctx, { projectId: ctx.projectA, agentId: ctx.builder, ...A, outcome: "fail", reportedCostUsd: null });
  seedRun(ctx, { projectId: ctx.projectA, agentId: ctx.builder, ...A, outcome: "unverified", reportedCostUsd: 0.005 });
  seedRun(ctx, { projectId: ctx.projectA, agentId: ctx.builder, ...A, outcome: "sessionFailed" });
  // Model B, coding, project A: 2 passes (below the measured threshold), cheaper.
  for (let i = 0; i < 2; i++) seedRun(ctx, { projectId: ctx.projectA, agentId: ctx.builder, ...B, outcome: "pass", reportedCostUsd: 0.001 });
  // Model B, coding, project B: 3 passes (project-scoped evidence).
  for (let i = 0; i < 3; i++) seedRun(ctx, { projectId: ctx.projectB, agentId: ctx.builder, ...B, outcome: "pass", reportedCostUsd: 0.001 });
  // Model A, planning, project A: separate task type.
  for (let i = 0; i < 3; i++) seedRun(ctx, { projectId: ctx.projectA, agentId: ctx.planner, ...A, outcome: "pass", reportedCostUsd: 0.02 });

  // Chat usage: measured latency + estimated cost (kept separate from reported).
  store.recordUsage({ provider: A.providerId, model: A.modelId, source: "chat", latencyMs: 100, estimatedCostUsd: 0.001, costSource: "estimated" });
  store.recordUsage({ provider: A.providerId, model: A.modelId, source: "chat", latencyMs: 300, estimatedCostUsd: 0.001, costSource: "estimated" });
  store.recordUsage({ provider: B.providerId, model: B.modelId, source: "chat", latencyMs: null, costSource: "unavailable" });

  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const rulesBefore = JSON.stringify(store.listRoutingRules());

    const evidence = await req(base, "GET", `/api/routing/evidence?taskType=coding&projectId=${ctx.projectA}`);
    assert.equal(evidence.status, 200, evidence.text);
    const aEntry = evidence.data.models.find((m: any) => m.providerId === A.providerId && m.modelId === A.modelId);
    assert.ok(aEntry, "model A entry");
    assert.equal(aEntry.runs, 6);
    assert.equal(aEntry.verifiedPass, 3);
    assert.equal(aEntry.checkFailed, 1);
    assert.equal(aEntry.unverified, 1);
    assert.equal(aEntry.executionFailed, 1);
    assert.equal(aEntry.measuredOutcomes, 4);
    assert.equal(aEntry.passRate, 0.75);
    assert.equal(aEntry.mixedOutcomes, true); // conflicting measurements stay visible
    assert.equal(aEntry.reportedCostUsd, 0.035);
    assert.equal(aEntry.unknownCostRequests, 2); // failed run + session failure have no reported cost
    assert.equal(aEntry.latencyMeasuredRuns, 0); // coding-session latency is not recorded: missing, not invented
    assert.equal(aEntry.latencyMissingRuns, 6);
    assert.equal(aEntry.avgLatencyMs, null);

    const bEntry = evidence.data.models.find((m: any) => m.providerId === B.providerId);
    assert.equal(bEntry.measuredOutcomes, 2);
    assert.equal(bEntry.passRate, 1);
    assert.equal(evidence.data.models.some((m: any) => m.modelId === "unmeasured-1"), false);

    const usageA = evidence.data.usageByModel.find((u: any) => u.provider === A.providerId && u.model === A.modelId);
    // Global usage: 5 project-A coding + 3 planning coding + 2 chat events.
    assert.equal(usageA.requests, 10);
    assert.equal(usageA.latencyMeasuredRequests, 2); // the two chat events carry latency
    assert.equal(usageA.latencyMissingRequests, 8); // coding-session usage has none recorded
    assert.equal(usageA.avgLatencyMs, 200);
    assert.equal(usageA.estimatedCostUsd, 0.002); // chat estimates…
    assert.ok(Math.abs(usageA.reportedCostUsd - 0.095) < 1e-9, `reported=${usageA.reportedCostUsd}`); // … stay separate from reported coding cost (0.035 A-coding + 0.06 planning)
    const usageB = evidence.data.usageByModel.find((u: any) => u.provider === B.providerId);
    assert.equal(usageB.requests, 6); // 5 coding + 1 chat, globally
    assert.equal(usageB.latencyMeasuredRequests, 0);
    assert.equal(usageB.latencyMissingRequests, 6);
    assert.ok(evidence.data.unavailable.some((s: string) => /latency/i.test(s)));

    // Advisory recommendation for coding in project A: only A clears the
    // measured threshold, despite B's perfect-but-thin record and lower price.
    const recA = await req(base, "GET", `/api/routing/recommendations?taskType=coding&projectId=${ctx.projectA}`);
    assert.equal(recA.data.state, "recommendation");
    assert.equal(recA.data.appliesAutomatically, false);
    assert.equal(recA.data.requiresReview, true);
    assert.equal(recA.data.recommended.providerId, A.providerId);
    assert.equal(recA.data.recommended.measuredOutcomes, 4);
    assert.equal(recA.data.recommended.passRate, 0.75);
    assert.equal(recA.data.recommended.mixedOutcomes, true);
    const candB = recA.data.candidates.find((c: any) => c.providerId === B.providerId);
    assert.equal(candB.evidenceState, "insufficient");
    const candC = recA.data.candidates.find((c: any) => c.modelId === "unmeasured-1");
    assert.equal(candC.evidenceState, "missing");
    assert.equal(candC.measuredOutcomes, 0);

    // Project B scope flips the recommendation to B (its 3 measured passes live there).
    const recB = await req(base, "GET", `/api/routing/recommendations?taskType=coding&projectId=${ctx.projectB}`);
    assert.equal(recB.data.recommended.providerId, B.providerId);
    assert.equal(recB.data.recommended.measuredOutcomes, 3);

    // Planning evidence is separate from coding.
    const planRec = await req(base, "GET", `/api/routing/recommendations?taskType=planning&projectId=${ctx.projectA}`);
    assert.equal(planRec.data.recommended.providerId, A.providerId);
    assert.equal(planRec.data.recommended.measuredOutcomes, 3);

    // Unknown task type: no evidence, no recommendation fabricated.
    const none = await req(base, "GET", "/api/routing/recommendations?taskType=astrology");
    assert.equal(none.data.state, "insufficient-evidence");
    assert.equal(none.data.recommended, null);

    // Reviewing recommendations changed no defaults.
    assert.equal(JSON.stringify(store.listRoutingRules()), rulesBefore);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function routeModel(overrides: {
  id: string;
  price?: { inputPer1M: number; outputPer1M: number };
  evidence?: { measuredOutcomes: number; passRate: number | null; verifiedPass: number } | null;
}): RouteModelInput {
  return {
    model: {
      id: overrides.id,
      providerId: overrides.id.startsWith("cloud") ? "cloud-p" : "local-p",
      modelId: overrides.id,
      label: overrides.id,
      enabled: true,
      supportsTools: null,
      supportsStructuredOutput: null,
      contextLimit: null,
      outputLimit: null,
      tags: [],
      runtimeId: null,
    } as never,
    provider: {
      id: overrides.id.startsWith("cloud") ? "cloud-p" : "local-p",
      label: "P",
      kind: "openai-compatible",
      baseUrl: "",
      model: overrides.id,
      requiresApiKey: false,
      enabled: true,
      category: overrides.id.startsWith("cloud") ? "cloud" : "local",
      description: "",
      apiKeyEnv: null,
      runtimeId: null,
      locationClass: null,
      isBuiltin: false,
      updatedAt: "",
      available: true,
    } as never,
    runtime: null,
    status: {
      id: "p",
      status: "authenticated",
      connected: true,
      authenticated: true,
      modelAvailable: true,
      inferenceReady: false,
      message: "ok",
      checkedAt: "",
    } as never,
    observations: {
      requests: 0, successes: 0, failures: 0, avgLatencyMs: null, avgThroughputTps: null,
      estimatedCostUsd: null, reportedCostUsd: null, totalCostUsd: null, unknownCostRequests: 0,
    },
    price: overrides.price ? { ...overrides.price, currency: "USD", source: "registry" } : null,
    evidence: overrides.evidence ?? null,
  } as RouteModelInput;
}

const baseBudget = {
  spendingLimitUsd: null,
  perTaskSpendingLimitUsd: null,
  recordedCostUsd: 0,
  pendingCostUsd: 0,
  remainingUsd: null,
  unknownCostRequests: 0,
};

test("routing: evidence is opt-in — measured record beats cheaper unmeasured models only when supplied", () => {
  const evidenced = routeModel({
    id: "evidenced-expensive",
    price: { inputPer1M: 5, outputPer1M: 10 },
    evidence: { measuredOutcomes: 4, passRate: 0.75, verifiedPass: 3 },
  });
  const thinCheap = routeModel({
    id: "cloud-thin-cheap",
    price: { inputPer1M: 0.05, outputPer1M: 0.1 },
    evidence: { measuredOutcomes: 2, passRate: 1, verifiedPass: 2 },
  });
  const unmeasured = routeModel({ id: "cloud-unmeasured", price: { inputPer1M: 0.01, outputPer1M: 0.02 } });
  const models = [evidenced, thinCheap, unmeasured];

  const without = selectRoute({ taskType: "coding", strategy: "low_cost", requirements: {}, models, rule: null, budget: baseBudget });
  assert.equal(without.selected?.id, "cloud-unmeasured"); // unchanged legacy behaviour

  const withEvidence = selectRoute({
    taskType: "coding",
    strategy: "low_cost",
    requirements: {},
    models,
    rule: null,
    budget: baseBudget,
    useEvidence: true,
  });
  assert.equal(withEvidence.selected?.id, "evidenced-expensive");
  assert.match(withEvidence.selectionReason ?? "", /evidence/i);
  const thin = withEvidence.candidates.find((c) => c.id === "cloud-thin-cheap");
  assert.equal(thin?.evidence?.measuredOutcomes, 2);
});
