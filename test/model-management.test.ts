import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BudgetTracker, checkBudgetOrThrow } from "../src/budget.js";
import { loadConfig } from "../src/config.js";
import { selectRoute } from "../src/routing.js";
import type { RouteModelInput } from "../src/routing.js";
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

interface FakeOpenAI {
  url: string;
  requests: Array<{ path: string; authorization: string | undefined; body: any }>;
  server: ReturnType<typeof createServer>;
  close(): Promise<void>;
}

async function startFakeOpenAI(options: {
  models: string[];
  delayMs?: number;
  failFirst?: boolean;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  reply?: string;
}): Promise<FakeOpenAI> {
  let chatCalls = 0;
  const requests: FakeOpenAI["requests"] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", async () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ path, authorization: request.headers.authorization, body });
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: options.models.map((id) => ({ id })) }));
        return;
      }
      chatCalls += 1;
      if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
      if (options.failFirst && chatCalls === 1) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "temporary failure" } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: options.models[0] ?? "fake-model",
          choices: [{ message: { content: options.reply ?? "ok" } }],
          ...(options.usage ? { usage: options.usage } : {}),
        }),
      );
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    server,
    close: () => close(server),
  };
}

// ---------------------------------------------------------------------------
// Budget tracker & pure routing unit tests
// ---------------------------------------------------------------------------

test("budget: concurrent reservations prevent overspending and unknown pricing is not free", () => {
  const tracker = new BudgetTracker();
  const usage = { totalCostUsd: 0, unknownCostRequests: 0 };
  const settings = { spendingLimitUsd: 1.5, perTaskSpendingLimitUsd: null };
  checkBudgetOrThrow({
    tracker,
    usage,
    settings,
    reservedUsd: 1.0,
    requestKey: "r1",
    modelLabel: "p/m",
  });
  assert.throws(
    () =>
      checkBudgetOrThrow({
        tracker,
        usage,
        settings,
        reservedUsd: 1.0,
        requestKey: "r2",
        modelLabel: "p/m",
      }),
    /would exceed the spending limit/,
  );
  assert.equal(tracker.pendingTotal(), 1.0);
  tracker.release("r1");
  assert.equal(tracker.pendingTotal(), 0);
  checkBudgetOrThrow({
    tracker,
    usage,
    settings,
    reservedUsd: 1.0,
    requestKey: "r2",
    modelLabel: "p/m",
  });
  tracker.release("r2");

  // Unknown pricing (null reservation) is blocked while a limit is active.
  assert.throws(
    () =>
      checkBudgetOrThrow({
        tracker,
        usage,
        settings,
        reservedUsd: null,
        requestKey: "r3",
        modelLabel: "p/unknown",
      }),
    /Unknown pricing/,
  );
  // Unknown pricing is allowed when no limit is active.
  const noLimit = checkBudgetOrThrow({
    tracker,
    usage,
    settings: { spendingLimitUsd: null, perTaskSpendingLimitUsd: null },
    reservedUsd: null,
    requestKey: "r4",
    modelLabel: "p/unknown",
  });
  assert.equal(noLimit.reservedUsd, 0);
  tracker.release("r4");

  // Prior unknown-cost requests block enforcement while a limit is active.
  assert.throws(
    () =>
      checkBudgetOrThrow({
        tracker,
        usage: { totalCostUsd: 0, unknownCostRequests: 2 },
        settings,
        reservedUsd: 0.1,
        requestKey: "r5",
        modelLabel: "p/m",
      }),
    /unknown cost\/pricing/,
  );

  // Per-task limit is independent per task id.
  const taskSettings = { spendingLimitUsd: null, perTaskSpendingLimitUsd: 0.05 };
  checkBudgetOrThrow({
    tracker,
    usage,
    settings: taskSettings,
    reservedUsd: 0.04,
    taskId: "task-a",
    requestKey: "ta1",
    modelLabel: "p/m",
  });
  assert.throws(
    () =>
      checkBudgetOrThrow({
        tracker,
        usage,
        settings: taskSettings,
        reservedUsd: 0.04,
        taskId: "task-a",
        requestKey: "ta2",
        modelLabel: "p/m",
      }),
    /per-task spending limit/,
  );
  checkBudgetOrThrow({
    tracker,
    usage,
    settings: taskSettings,
    reservedUsd: 0.04,
    taskId: "task-b",
    requestKey: "tb1",
    modelLabel: "p/m",
  });
  tracker.release("ta1");
  tracker.release("tb1");
});

function routeModel(overrides: Partial<RouteModelInput> & { id: string; price?: any }): RouteModelInput {
  return {
    model: {
      id: overrides.id,
      providerId: overrides.id,
      modelId: overrides.id,
      label: overrides.id,
      enabled: true,
      capabilities: {},
      verifiedCapabilities: {},
      lastVerifiedAt: null,
      settings: {},
      tags: overrides.model?.tags ?? [],
      contextLimit: overrides.model?.contextLimit ?? null,
      outputLimit: overrides.model?.outputLimit ?? null,
      supportsTools: overrides.model?.supportsTools ?? null,
      supportsStructuredOutput: overrides.model?.supportsStructuredOutput ?? null,
      supportsImageInput: overrides.model?.supportsImageInput ?? null,
      inputPricePer1M: null,
      outputPricePer1M: null,
      pricingCurrency: "USD",
      pricingSource: "unknown",
      runtimeId: "runtime-local",
      createdAt: "",
      updatedAt: "",
      ...(overrides.model ?? {}),
    },
    provider: {
      id: overrides.id,
      label: overrides.id,
      kind: "openai-compatible",
      baseUrl: "http://127.0.0.1:1/v1",
      model: overrides.id,
      requiresApiKey: false,
      enabled: true,
      category: overrides.provider?.category ?? "local",
      description: "",
      apiKeyEnv: null,
      runtimeId: "runtime-local",
      locationClass: null,
      isBuiltin: false,
      updatedAt: "",
      available: overrides.provider?.available ?? true,
      ...(overrides.provider ?? {}),
    },
    runtime: {
      id: "runtime-local",
      name: "Local",
      kind: "local",
      address: "",
      enabled: true,
      notes: "",
      createdAt: "",
      updatedAt: "",
    },
    status: overrides.status ?? {
      id: overrides.id,
      status: "authenticated",
      connected: true,
      authenticated: true,
      modelAvailable: true,
      inferenceReady: false,
      message: "ok",
      checkedAt: "",
    },
    observations: overrides.observations ?? {
      requests: 0,
      successes: 0,
      failures: 0,
      avgLatencyMs: null,
      avgThroughputTps: null,
      estimatedCostUsd: null,
      reportedCostUsd: null,
      totalCostUsd: null,
      unknownCostRequests: 0,
    },
    price: overrides.price ?? null,
  };
}

const baseBudget = {
  spendingLimitUsd: null,
  perTaskSpendingLimitUsd: null,
  recordedCostUsd: 0,
  pendingCostUsd: 0,
  remainingUsd: null,
  unknownCostRequests: 0,
};

test("routing: capability, privacy, cost, latency, manual, fallback and escalation are deterministic", () => {
  const localCheap = routeModel({
    id: "local-cheap",
    price: { inputPer1M: 0.1, outputPer1M: 0.2, currency: "USD", source: "registry" },
    model: { supportsTools: false } as any,
    observations: {
      requests: 1,
      successes: 1,
      failures: 0,
      avgLatencyMs: 800,
      avgThroughputTps: 20,
      estimatedCostUsd: 0.001,
      reportedCostUsd: null,
      totalCostUsd: 0.001,
      unknownCostRequests: 0,
    },
  });
  const localFast = routeModel({
    id: "local-fast",
    price: { inputPer1M: 2, outputPer1M: 4, currency: "USD", source: "registry" },
    model: { supportsTools: true } as any,
    observations: {
      requests: 1,
      successes: 1,
      failures: 0,
      avgLatencyMs: 120,
      avgThroughputTps: 80,
      estimatedCostUsd: 0.01,
      reportedCostUsd: null,
      totalCostUsd: 0.01,
      unknownCostRequests: 0,
    },
  });
  const cloudCheap = routeModel({
    id: "cloud-cheap",
    provider: { category: "cloud" } as any,
    runtime: undefined as any,
    price: { inputPer1M: 0.05, outputPer1M: 0.1, currency: "USD", source: "registry" },
    model: { supportsTools: true } as any,
  });
  // cloudCheap has a cloud provider but its runtime is local in the helper; provider.category wins.
  const all = [localCheap, localFast, cloudCheap];

  // Low-cost picks the cheapest eligible model (cloud-cheap), but local_only excludes it.
  const cost = selectRoute({
    taskType: "coding",
    strategy: "low_cost",
    requirements: {},
    models: all,
    rule: null,
    budget: baseBudget,
  });
  assert.equal(cost.selected?.id, "cloud-cheap");
  assert.match(cost.selectionReason ?? "", /low_cost/);
  const costNote = cost.candidates.find((c) => c.id === "local-fast")?.selectionNote ?? "";
  assert.match(costNote, /higher|not selected|unknown/i);

  const localOnly = selectRoute({
    taskType: "coding",
    strategy: "local_only",
    requirements: { localOnly: true },
    models: all,
    rule: null,
    budget: baseBudget,
  });
  assert.equal(localOnly.selected?.id, "local-cheap");
  const cloudCand = localOnly.candidates.find((c) => c.id === "cloud-cheap")!;
  assert.equal(cloudCand.eligible, false);
  assert.ok(cloudCand.excludedReasons.some((r) => /local-only/i.test(r)));

  const privacy = selectRoute({
    taskType: "coding",
    strategy: "privacy_restricted",
    requirements: { privacyRestricted: true },
    models: all,
    rule: null,
    budget: baseBudget,
  });
  assert.equal(privacy.selected?.id, "local-cheap");
  assert.ok(
    privacy.candidates
      .find((c) => c.id === "cloud-cheap")!
      .excludedReasons.some((r) => /privacy-restricted/i.test(r)),
  );

  // Capability gate: needsTools excludes local-cheap.
  const tools = selectRoute({
    taskType: "coding",
    strategy: "low_cost",
    requirements: { needsTools: true, localOnly: true },
    models: all,
    rule: null,
    budget: baseBudget,
  });
  assert.equal(tools.selected?.id, "local-fast");
  assert.ok(
    tools.candidates
      .find((c) => c.id === "local-cheap")!
      .excludedReasons.some((r) => /tool calling/i.test(r)),
  );

  // Context limit unknown is not assumed sufficient.
  const context = selectRoute({
    taskType: "coding",
    strategy: "low_cost",
    requirements: { minContextTokens: 32_000 },
    models: all,
    rule: null,
    budget: baseBudget,
  });
  assert.equal(context.selected, null);
  assert.ok(
    context.candidates.every((c) =>
      c.excludedReasons.some((r) => /context limit (is unknown|.*below)/i.test(r)),
    ),
  );

  // Low-latency picks measured fastest among local candidates.
  const fast = selectRoute({
    taskType: "coding",
    strategy: "low_latency",
    requirements: { localOnly: true },
    models: all,
    rule: null,
    budget: baseBudget,
  });
  assert.equal(fast.selected?.id, "local-fast");

  // Budget gate + escalation recommendation when everything is too expensive.
  const budgetBlocked = selectRoute({
    taskType: "coding",
    strategy: "low_cost",
    requirements: { localOnly: true },
    models: all,
    rule: null,
    budget: { ...baseBudget, spendingLimitUsd: 0, remainingUsd: 0 },
  });
  assert.equal(budgetBlocked.selected, null);
  assert.equal(budgetBlocked.escalation?.recommended, true);
  assert.equal(budgetBlocked.escalation?.requiresApproval, true);
  assert.equal(budgetBlocked.escalation?.modelRegistryId, "local-cheap");
  assert.ok(
    budgetBlocked.candidates.every((c) =>
      c.excludedReasons.some((r) => /spending limit/i.test(r)),
    ),
  );

  // Manual selection + configured fallback when manual model is disabled.
  const disabledManual = {
    ...localCheap,
    model: { ...localCheap.model, enabled: false },
  };
  const fallback = selectRoute({
    taskType: "coding",
    strategy: "manual",
    requirements: {},
    models: [disabledManual, localFast],
    rule: {
      id: "rule",
      taskType: "coding",
      agentId: null,
      modelRegistryId: "local-cheap",
      strategy: "manual",
      requirements: {},
      fallbackModelIds: ["local-fast"],
      enabled: true,
      notes: "",
      createdAt: "",
      updatedAt: "",
    },
    budget: baseBudget,
  });
  assert.equal(fallback.selected?.id, "local-fast");
  assert.match(fallback.selectionReason ?? "", /fallback/i);
  assert.match(fallback.selectionReason ?? "", /disabled/i);
});

// ---------------------------------------------------------------------------
// API integration tests
// ---------------------------------------------------------------------------

test("API: unified model management, custom providers, manual selection, retries and observations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-models-"));
  const localFake = await startFakeOpenAI({
    models: ["fake-qwen"],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    reply: "hello from local",
  });
  const customFake = await startFakeOpenAI({
    models: ["gpu-model"],
    usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    reply: "hello from gpu",
  });
  const retryFake = await startFakeOpenAI({
    models: ["retry-model"],
    failFirst: true,
    usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    reply: "recovered",
  });

  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: dir,
    LOCAL_BASE_URL: localFake.url,
    LOCAL_MODEL: "fake-qwen",
    GPU_API_KEY: "secret-gpu-key",
    MODEL_PRICING: '{"fake-qwen":{"inputPer1M":1,"outputPer1M":2}}',
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  try {
    // Built-in providers now include Ollama; 5 providers / 5 seeded models
    const reg = await req(`${base}/api/registry`, "GET");
    assert.equal(reg.data.providers.length, 5);
    assert.equal(reg.data.models.length, 5);
    const ollama = (await req(`${base}/api/providers`, "GET")).data.providers.find(
      (p: any) => p.id === "ollama",
    );
    assert.equal(ollama.category, "local");
    assert.equal(ollama.baseUrl, "http://127.0.0.1:11434/v1");
    assert.equal(ollama.requiresApiKey, false);
    assert.equal(ollama.enabled, true);

    // Seeded models keep unknown limits/capabilities/prices and verified caps empty
    const localModel = reg.data.models.find((m: any) => m.id === "local-qwen:fake-qwen");
    assert.equal(localModel.supportsTools, null);
    assert.equal(localModel.supportsStructuredOutput, null);
    assert.equal(localModel.contextLimit, null);
    assert.equal(localModel.outputLimit, null);
    assert.deepEqual(localModel.capabilities, {});
    assert.deepEqual(localModel.verifiedCapabilities, {});
    assert.equal(localModel.pricingSource, "config");
    assert.equal(localModel.observations.requests, 0);
    assert.equal(localModel.observations.avgLatencyMs, null);

    // -- Custom provider (self-hosted/rented GPU style) with env-based key --
    const createProvider = await req(`${base}/api/registry/providers`, "POST", {
      id: "rented-gpu",
      label: "Rented GPU",
      kind: "openai-compatible",
      category: "cloud",
      baseUrl: customFake.url,
      model: "gpu-model",
      requiresApiKey: true,
      apiKeyEnv: "GPU_API_KEY",
      description: "Remote GPU endpoint",
      runtimeId: "runtime-cloud",
    });
    assert.equal(createProvider.status, 201);
    assert.equal(createProvider.data.provider.id, "rented-gpu");
    assert.equal(createProvider.data.provider.isBuiltin, false);
    assert.equal(createProvider.data.model.modelId, "gpu-model");
    assert.equal(createProvider.text.includes("secret-gpu-key"), false);

    const providersList = await req(`${base}/api/providers`, "GET");
    const rented = providersList.data.providers.find((p: any) => p.id === "rented-gpu");
    assert.equal(rented.hasApiKey, true);
    assert.equal(rented.available, true);
    assert.equal(providersList.text.includes("secret-gpu-key"), false);
    // Duplicate id → 409
    assert.equal(
      (
        await req(`${base}/api/registry/providers`, "POST", {
          id: "rented-gpu",
          label: "Rented GPU",
          kind: "openai-compatible",
          baseUrl: customFake.url,
          model: "gpu-model",
        })
      ).status,
      409,
    );
    // Built-in provider cannot be deleted; only enabled can be changed
    assert.equal(
      (await req(`${base}/api/registry/providers/deepseek`, "DELETE")).status,
      400,
    );
    assert.equal(
      (
        await req(`${base}/api/registry/providers/deepseek`, "PATCH", {
          label: "Hacked",
        })
      ).status,
      400,
    );

    // -- Model profile update: limits, capabilities, price, enabled --
    const gpuModel = createProvider.data.model;
    const patchModel = await req(
      `${base}/api/registry/models/${encodeURIComponent(gpuModel.id)}`,
      "PATCH",
      {
        contextLimit: 128000,
        outputLimit: 4096,
        supportsTools: true,
        supportsStructuredOutput: false,
        capabilities: { vision: true },
        inputPricePer1M: 0,
        outputPricePer1M: 0,
        pricingSource: "manual",
        tags: ["cloud", "self-hosted-gpu"],
      },
    );
    assert.equal(patchModel.status, 200);
    assert.equal(patchModel.data.contextLimit, 128000);
    assert.equal(patchModel.data.supportsTools, true);
    assert.equal(patchModel.data.supportsStructuredOutput, false);
    assert.equal(patchModel.data.pricingSource, "manual");

    // -- Manual selection via modelRegistryId uses custom provider + env key --
    const customChat = await req(`${base}/api/chat`, "POST", {
      modelRegistryId: gpuModel.id,
      messages: [{ role: "user", content: "hello gpu" }],
    });
    assert.equal(customChat.status, 200);
    assert.equal(customChat.data.reply, "hello from gpu");
    const gpuRequest = customFake.requests.find((r) => r.path.endsWith("/chat/completions"));
    assert.equal(gpuRequest?.authorization, "Bearer secret-gpu-key");
    assert.equal(gpuRequest?.body.model, "gpu-model");
    // Verified capability recorded after real reply
    const gpuAfter = (await req(`${base}/api/models/${encodeURIComponent(gpuModel.id)}`, "GET")).data;
    assert.equal(gpuAfter.verifiedCapabilities.chat, true);
    assert.ok(gpuAfter.lastVerifiedAt);
    assert.equal(gpuAfter.observations.requests, 1);
    assert.equal(gpuAfter.observations.avgLatencyMs >= 0, true);
    assert.equal(gpuAfter.observations.totalCostUsd, 0);
    // Free-price model is known cost 0, not unknown
    assert.equal(gpuAfter.observations.unknownCostRequests, 0);

    // -- Disabled model blocks new requests but keeps configuration --
    assert.equal(
      (
        await req(`${base}/api/registry/models/${encodeURIComponent(gpuModel.id)}`, "PATCH", {
          enabled: false,
        })
      ).data.enabled,
      false,
    );
    const blockedModel = await req(`${base}/api/chat`, "POST", {
      modelRegistryId: gpuModel.id,
      messages: [{ role: "user", content: "blocked" }],
    });
    assert.equal(blockedModel.status, 400);
    assert.match(blockedModel.data.error, /disabled in the model registry/);
    assert.equal(store.getModel(gpuModel.id)?.contextLimit, 128000);
    await req(`${base}/api/registry/models/${encodeURIComponent(gpuModel.id)}`, "PATCH", {
      enabled: true,
    });

    // -- Disabled provider blocks new requests but keeps configuration --
    await req(`${base}/api/registry/providers/rented-gpu`, "PATCH", { enabled: false });
    const blockedProvider = await req(`${base}/api/chat`, "POST", {
      modelRegistryId: gpuModel.id,
      messages: [{ role: "user", content: "blocked" }],
    });
    assert.equal(blockedProvider.status, 400);
    assert.match(blockedProvider.data.error, /disabled in the provider registry/);
    await req(`${base}/api/registry/providers/rented-gpu`, "PATCH", { enabled: true });

    // -- Model profile check does not run inference --
    const check = await req(`${base}/api/models/${encodeURIComponent(gpuModel.id)}/check`, "POST");
    assert.equal(check.status, 200);
    assert.equal(check.data.status.authenticated, true);
    assert.equal(check.data.status.inferenceReady, false);
    assert.equal(check.data.model.id, gpuModel.id);
    assert.equal(
      customFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length,
      1,
      "connection check must not send an inference request",
    );

    // -- Automatic routing for a chat request via routeTaskType (no extra AI call) --
    const routeForChat = await req(`${base}/api/registry/routing-rules`, "POST", {
      taskType: "routed-chat",
      modelRegistryId: gpuModel.id,
      strategy: "manual",
    });
    assert.equal(routeForChat.status, 201);
    const routedChat = await req(`${base}/api/chat`, "POST", {
      routeTaskType: "routed-chat",
      messages: [{ role: "user", content: "route this chat" }],
    });
    assert.equal(routedChat.status, 200);
    assert.equal(routedChat.data.reply, "hello from gpu");
    assert.equal(routedChat.data.routing.selectedModelId, gpuModel.id);
    assert.equal(routedChat.data.routing.strategy, "manual");
    // No eligible model: privacy-restricted excludes the cloud GPU provider and the
    // local model's context limit is unknown for a 2M-token requirement -> 400.
    const impossibleRoute = await req(`${base}/api/registry/routing-rules`, "POST", {
      taskType: "private-chat",
      modelRegistryId: gpuModel.id,
      strategy: "privacy_restricted",
      requirements: { privacyRestricted: true, minContextTokens: 2_000_000 },
    });
    assert.equal(impossibleRoute.status, 201);
    const noRoute = await req(`${base}/api/chat`, "POST", {
      routeTaskType: "private-chat",
      messages: [{ role: "user", content: "private" }],
    });
    assert.equal(noRoute.status, 400);
    assert.match(noRoute.data.error, /No eligible model for route "private-chat"/);

    // -- Bounded retry: first upstream 500 then 200 --
    const retryProvider = await req(`${base}/api/registry/providers`, "POST", {
      id: "retry-provider",
      label: "Retry Provider",
      kind: "openai-compatible",
      category: "local",
      baseUrl: retryFake.url,
      model: "retry-model",
    });
    assert.equal(retryProvider.status, 201);
    const retryModel = retryProvider.data.model;
    const retryChat = await req(`${base}/api/chat`, "POST", {
      modelRegistryId: retryModel.id,
      messages: [{ role: "user", content: "retry please" }],
    });
    assert.equal(retryChat.status, 200);
    assert.equal(retryChat.data.reply, "recovered");
    assert.equal(
      retryFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length,
      2,
    );
    const retryEvents = store.listUsageEvents().filter((e) => e.model === "retry-model");
    assert.equal(retryEvents[0]!.retries, 1);
    assert.equal(retryEvents[0]!.requestId !== null, true);
    assert.equal(retryEvents[0]!.latencyMs !== null, true);
    assert.equal(retryEvents[0]!.throughputTps !== null, true);

    // -- Per-agent model assignment from registry --
    const agent = await req(`${base}/api/agents`, "POST", {
      name: "GPU Builder",
      role: "builder",
      modelRegistryId: gpuModel.id,
    });
    assert.equal(agent.status, 201);
    assert.equal(agent.data.modelRegistryId, gpuModel.id);
    assert.equal(agent.data.providerId, "rented-gpu");
    assert.equal(agent.data.effectiveModel, "gpu-model");
    assert.equal(agent.data.providerLabel, "Rented GPU");
    assert.equal(agent.data.registryModel.modelId, "gpu-model");
    const patchedAgent = await req(`${base}/api/agents/${agent.data.id}`, "PATCH", {
      modelRegistryId: null,
    });
    assert.equal(patchedAgent.status, 200);
    assert.equal(patchedAgent.data.modelRegistryId, null);
    // Unknown model profile rejected
    assert.equal(
      (
        await req(`${base}/api/agents`, "POST", {
          name: "Bad Agent",
          role: "builder",
          modelRegistryId: "missing-model",
        })
      ).status,
      400,
    );

    // -- Persistence of custom provider + model across store reopen --
    const reopenPath = join(dir, "reopen.db");
    const persisted = new ConversationStore(reopenPath);
    try {
      persisted.syncProviderConfigs(config.providers);
      persisted.seedModelsFromConfig(config.providers, config.pricing);
      persisted.createProviderConfig({
        id: "persisted-provider",
        label: "Persisted",
        kind: "openai-compatible",
        category: "local",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "persisted-model",
      });
      persisted.createModel({
        providerId: "persisted-provider",
        modelId: "persisted-model",
        label: "Persisted Model",
        contextLimit: 8192,
        supportsTools: true,
        enabled: false,
      });
    } finally {
      persisted.close();
    }
    const reopened = new ConversationStore(reopenPath);
    try {
      assert.equal(reopened.getProviderConfig("persisted-provider")?.label, "Persisted");
      const pm = reopened.findModel("persisted-provider", "persisted-model");
      assert.equal(pm?.contextLimit, 8192);
      assert.equal(pm?.supportsTools, true);
      assert.equal(pm?.enabled, false);
      assert.equal(pm?.supportsStructuredOutput, null);
      assert.equal(pm?.inputPricePer1M, null);
    } finally {
      reopened.close();
    }

    // -- Export contains new model fields, registries, no secrets --
    const exportRes = await fetch(`${base}/api/export`);
    const exportText = await exportRes.text();
    assert.equal(exportText.includes("secret-gpu-key"), false);
    assert.equal(exportText.includes("GPU_API_KEY"), true);
    const exported = JSON.parse(exportText);
    assert.equal(exported.data.models.length, 7);
    assert.equal(
      exported.data.models.find((m: any) => m.id === gpuModel.id).supportsTools,
      true,
    );
  } finally {
    await close(app);
    store.close();
    await localFake.close();
    await customFake.close();
    await retryFake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("API: budget enforcement across concurrent requests, per-task limits and unknown pricing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-budget-"));
  const slowFake = await startFakeOpenAI({
    // Includes unpriced-model: registry-selected chats now preflight that the
    // provider actually lists the selected model (see model-selection tests).
    models: ["fake-qwen", "unpriced-model"],
    delayMs: 180,
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    reply: "slow ok",
  });
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: dir,
    LOCAL_BASE_URL: slowFake.url,
    LOCAL_MODEL: "fake-qwen",
    // Reserve for 10 eval tokens at $1000/1M output = $0.01
    MODEL_PRICING: '{"fake-qwen":{"inputPer1M":0,"outputPer1M":1000}}',
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  try {
    const localModelId = "local-qwen:fake-qwen";
    // Set explicit output limit 10 tokens so reservation is deterministic ($0.01)
    const patched = await req(
      `${base}/api/registry/models/${encodeURIComponent(localModelId)}`,
      "PATCH",
      { outputLimit: 10, contextLimit: 32000, supportsTools: true },
    );
    assert.equal(patched.status, 200);
    assert.equal(patched.data.outputLimit, 10);

    // Aggregate limit 0.015: two concurrent $0.01 reservations cannot both pass
    await req(`${base}/api/registry/orchestration`, "PATCH", {
      spendingLimitUsd: 0.015,
    });
    const results = await Promise.all([
      req(`${base}/api/chat`, "POST", {
        provider: "local-qwen",
        messages: [{ role: "user", content: "concurrent 1" }],
      }),
      req(`${base}/api/chat`, "POST", {
        provider: "local-qwen",
        messages: [{ role: "user", content: "concurrent 2" }],
      }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 402]);
    const blocked = results.find((r) => r.status === 402)!;
    assert.match(blocked.data.error, /spending limit/i);
    assert.equal(slowFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 1);

    // After completion, recorded cost is 5 output tokens * $1000/1M = $0.005
    const usage1 = await req(`${base}/api/usage`, "GET");
    assert.equal(usage1.data.requests, 1);
    assert.ok(Math.abs(usage1.data.totalCostUsd - 0.005) < 1e-9);

    // Clearing aggregate limit, test per-task limit ($0.012):
    // first call reserves $0.01 and succeeds (actual $0.005); second call for same task needs
    // $0.005 + $0.01 = $0.015 > $0.012 → 402; a different task is allowed.
    const limits = await req(`${base}/api/registry/orchestration`, "PATCH", {
      spendingLimitUsd: null,
      perTaskSpendingLimitUsd: 0.012,
    });
    assert.equal(limits.data.perTaskSpendingLimitUsd, 0.012);
    const taskFirst = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      taskId: "task-a",
      messages: [{ role: "user", content: "task a 1" }],
    });
    assert.equal(taskFirst.status, 200);
    const taskSecond = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      taskId: "task-a",
      messages: [{ role: "user", content: "task a 2" }],
    });
    assert.equal(taskSecond.status, 402);
    assert.match(taskSecond.data.error, /per-task spending limit/i);
    const otherTask = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      taskId: "task-b",
      messages: [{ role: "user", content: "task b 1" }],
    });
    assert.equal(otherTask.status, 200);

    // Reset per-task limit; test unknown pricing while a limit is active
    await req(`${base}/api/registry/orchestration`, "PATCH", {
      perTaskSpendingLimitUsd: null,
      spendingLimitUsd: 1,
    });
    const unpricedProvider = await req(`${base}/api/registry/providers`, "POST", {
      id: "unpriced",
      label: "Unpriced",
      kind: "openai-compatible",
      category: "local",
      baseUrl: slowFake.url,
      model: "unpriced-model",
    });
    assert.equal(unpricedProvider.status, 201);
    const unpricedModelId = unpricedProvider.data.model.id;
    const unpricedChat = await req(`${base}/api/chat`, "POST", {
      modelRegistryId: unpricedModelId,
      messages: [{ role: "user", content: "unknown price" }],
    });
    assert.equal(unpricedChat.status, 402);
    assert.match(unpricedChat.data.error, /Unknown pricing/);
    // With no limit, unpriced model is allowed and recorded as unknown cost
    await req(`${base}/api/registry/orchestration`, "PATCH", { spendingLimitUsd: null });
    const unpricedAllowed = await req(`${base}/api/chat`, "POST", {
      modelRegistryId: unpricedModelId,
      messages: [{ role: "user", content: "unknown price allowed" }],
    });
    assert.equal(unpricedAllowed.status, 200);
    const usageUnknown = await req(`${base}/api/usage`, "GET");
    assert.equal(usageUnknown.data.unknownCostRequests, 1);
    // Once unknown-cost requests exist, re-enabling a limit blocks with explanation
    await req(`${base}/api/registry/orchestration`, "PATCH", { spendingLimitUsd: 1 });
    const afterUnknown = await req(`${base}/api/chat`, "POST", {
      modelRegistryId: localModelId,
      messages: [{ role: "user", content: "after unknown" }],
    });
    assert.equal(afterUnknown.status, 402);
    assert.match(afterUnknown.data.error, /unknown cost\/pricing/i);
  } finally {
    await close(app);
    store.close();
    await slowFake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("API: routing preview selects, excludes and recommends with explicit reasons", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-routing-"));
  const cheapFake = await startFakeOpenAI({ models: ["cheap-model"] });
  const fastFake = await startFakeOpenAI({ models: ["fast-model"] });
  const cloudFake = await startFakeOpenAI({ models: ["deepseek-chat"] });
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: dir,
    LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
    DEEPSEEK_BASE_URL: cloudFake.url.replace(/\/v1$/, ""),
    DEEPSEEK_API_KEY: "fake-cloud-key",
    DEEPSEEK_MODEL: "deepseek-chat",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;

  try {
    const pCheap = await req(`${base}/api/registry/providers`, "POST", {
      id: "cheap-local",
      label: "Cheap Local",
      kind: "openai-compatible",
      category: "local",
      baseUrl: cheapFake.url,
      model: "cheap-model",
      runtimeId: "runtime-local",
    });
    const pFast = await req(`${base}/api/registry/providers`, "POST", {
      id: "fast-local",
      label: "Fast Local",
      kind: "openai-compatible",
      category: "local",
      baseUrl: fastFake.url,
      model: "fast-model",
      runtimeId: "runtime-local",
    });
    assert.equal(pCheap.status, 201);
    assert.equal(pFast.status, 201);
    const cheapModel = await req(
      `${base}/api/registry/models/${encodeURIComponent(pCheap.data.model.id)}`,
      "PATCH",
      {
        supportsTools: true,
        contextLimit: 32000,
        inputPricePer1M: 0.1,
        outputPricePer1M: 0.2,
        pricingSource: "manual",
      },
    );
    const fastModel = await req(
      `${base}/api/registry/models/${encodeURIComponent(pFast.data.model.id)}`,
      "PATCH",
      {
        supportsTools: true,
        contextLimit: 128000,
        inputPricePer1M: 5,
        outputPricePer1M: 10,
        pricingSource: "manual",
      },
    );
    assert.equal(cheapModel.status, 200);
    assert.equal(fastModel.status, 200);

    // Record latency: fast model 100ms, cheap model 900ms
    store.recordUsage({
      provider: "fast-local",
      model: "fast-model",
      source: "chat",
      promptTokens: 10,
      completionTokens: 5,
      latencyMs: 100,
      estimatedCostUsd: 0.001,
    });
    store.recordUsage({
      provider: "cheap-local",
      model: "cheap-model",
      source: "chat",
      promptTokens: 10,
      completionTokens: 5,
      latencyMs: 900,
      estimatedCostUsd: 0.0001,
    });

    // Low cost picks cheap-local among eligible models (local-qwen/ollama are disconnected,
    // deepseek is cloud and is excluded with localOnly).
    const lowCost = await req(`${base}/api/routing/select`, "POST", {
      taskType: "coding",
      strategy: "low_cost",
      localOnly: true,
      needsTools: true,
    });
    assert.equal(lowCost.status, 200);
    assert.equal(lowCost.data.selected?.id, pCheap.data.model.id);
    assert.equal(lowCost.data.strategy, "low_cost");
    const deepseekCand = lowCost.data.candidates.find((c: any) => c.id === "deepseek:deepseek-chat");
    assert.equal(deepseekCand.eligible, false);
    assert.ok(deepseekCand.excludedReasons.some((r: string) => /local-only/i.test(r)));
    const localQwenCand = lowCost.data.candidates.find(
      (c: any) => c.id === "local-qwen:qwen2.5-7b-instruct",
    );
    assert.equal(localQwenCand.eligible, false);
    assert.ok(
      localQwenCand.excludedReasons.some((r: string) => /disconnected|not checked|not configured|Error/i.test(r)),
    );

    // Low latency picks fast-local despite higher price
    const lowLatency = await req(`${base}/api/routing/select`, "POST", {
      taskType: "coding",
      strategy: "low_latency",
      localOnly: true,
    });
    assert.equal(lowLatency.status, 200);
    assert.equal(lowLatency.data.selected?.id, pFast.data.model.id);

    // Privacy restricted excludes cloud even without localOnly
    const privacy = await req(`${base}/api/routing/select`, "POST", {
      taskType: "coding",
      strategy: "privacy_restricted",
      privacyRestricted: true,
    });
    assert.equal(privacy.status, 200);
    assert.notEqual(privacy.data.selected?.id, "deepseek:deepseek-chat");
    assert.ok(
      privacy.data.candidates
        .find((c: any) => c.id === "deepseek:deepseek-chat")
        .excludedReasons.some((r: string) => /privacy-restricted/i.test(r)),
    );

    // Manual override to the expensive model works if eligible
    const manual = await req(`${base}/api/routing/select`, "POST", {
      taskType: "coding",
      strategy: "manual",
      modelRegistryId: pFast.data.model.id,
    });
    assert.equal(manual.data.selected?.id, pFast.data.model.id);

    // Create a routing rule and preview it via rule defaults
    const createdRule = await req(`${base}/api/registry/routing-rules`, "POST", {
      taskType: "research",
      agentId: null,
      modelRegistryId: pCheap.data.model.id,
      strategy: "manual",
      requirements: { localOnly: true, needsTools: true, minContextTokens: 16000 },
      fallbackModelIds: [pFast.data.model.id],
    });
    assert.equal(createdRule.status, 201);
    assert.equal(createdRule.data.strategy, "manual");
    assert.deepEqual(createdRule.data.requirements, {
      localOnly: true,
      needsTools: true,
      minContextTokens: 16000,
    });
    assert.deepEqual(createdRule.data.fallbackModelIds, [pFast.data.model.id]);
    const rulePreview = await req(`${base}/api/routing/select`, "POST", {
      taskType: "research",
    });
    assert.equal(rulePreview.status, 200);
    assert.equal(rulePreview.data.selected?.id, pCheap.data.model.id);
    assert.equal(rulePreview.data.rule.id, createdRule.data.id);

    // Budget-blocked route gives an escalation recommendation requiring approval
    await req(`${base}/api/registry/orchestration`, "PATCH", { spendingLimitUsd: 0 });
    const blocked = await req(`${base}/api/routing/select`, "POST", {
      taskType: "research",
    });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.data.selected, null);
    assert.equal(blocked.data.escalation?.recommended, true);
    assert.equal(blocked.data.escalation?.requiresApproval, true);
    await req(`${base}/api/registry/orchestration`, "PATCH", { spendingLimitUsd: null });

    // Invalid strategy rejected
    assert.equal(
      (
        await req(`${base}/api/routing/select`, "POST", {
          taskType: "research",
          strategy: "magic",
        })
      ).status,
      400,
    );
    // Unknown fallback model rejected
    assert.equal(
      (
        await req(`${base}/api/registry/routing-rules`, "POST", {
          taskType: "bad-route",
          fallbackModelIds: ["does-not-exist"],
        })
      ).status,
      400,
    );
  } finally {
    await close(app);
    store.close();
    await cheapFake.close();
    await fastFake.close();
    await cloudFake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
