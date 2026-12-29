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
import { selectRoute, type RouteModelInput } from "../src/routing.js";

/**
 * Capability-aware image input fixtures. Fake OpenAI-compatible and
 * Anthropic upstreams record request bodies; no real provider is called.
 * Image support must be declared on the model record — never inferred.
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

const PNG_B64 = Buffer.from("fake-png-bytes").toString("base64");

async function startFakeOpenAI(model: string, opts: { chatStatus?: number } = {}) {
  const requests: any[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ path, body });
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: model }] }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        if (opts.chatStatus) {
          response.writeHead(opts.chatStatus, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: "upstream exploded" } }));
          return;
        }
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

async function startFakeAnthropic(model: string) {
  const requests: any[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ path, body });
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: model }] }));
        return;
      }
      if (path.endsWith("/v1/messages")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          model,
          content: [{ type: "text", text: "fixture anthropic reply" }],
          usage: { input_tokens: 3, output_tokens: 1 },
        }));
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, requests, server, close: () => close(server) };
}

function setImageSupport(store: ConversationStore, providerId: string, modelId: string, value: boolean | null) {
  const model = store.findModel(providerId, modelId);
  assert.ok(model, `model record ${providerId}/${modelId}`);
  if (value !== null) store.updateModel(model.id, { supportsImageInput: value });
  return model;
}

test("image input (supported, OpenAI-compatible): image reaches only the declared-support model; provenance stored, bytes not stored", async () => {
  const fake = await startFakeOpenAI("vision-model");
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-image-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: fake.url,
    LOCAL_MODEL: "vision-model",
  });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    setImageSupport(store, "local-qwen", "vision-model", true);
    const convo = await req(base, "POST", "/api/conversations", { title: "Image chat" });
    assert.equal(convo.status, 201, convo.text);
    const res = await req(base, "POST", "/api/chat", {
      provider: "local-qwen",
      conversationId: convo.data.id,
      messages: [{ role: "user", content: "What is in this image?" }],
      image: { fileName: "cat.png", mediaType: "image/png", dataBase64: PNG_B64 },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.reply, "fixture reply");
    assert.deepEqual(res.data.imageDestination, {
      fileName: "cat.png",
      mediaType: "image/png",
      providerId: "local-qwen",
      modelId: "vision-model",
      locationClass: "local",
    });
    const chats = fake.requests.filter((r) => r.path.endsWith("/chat/completions"));
    assert.equal(chats.length, 1);
    const content = chats[0].body.messages.at(-1).content;
    assert.ok(Array.isArray(content));
    assert.deepEqual(content[0], { type: "text", text: "What is in this image?" });
    assert.equal(content[1].type, "image_url");
    assert.equal(content[1].image_url.url, `data:image/png;base64,${PNG_B64}`);

    const saved = await req(base, "GET", `/api/conversations/${convo.data.id}`);
    const savedText = JSON.stringify(saved.data);
    assert.ok(savedText.includes("[image attached: cat.png (image/png)]"), "provenance visible in stored conversation");
    assert.equal(savedText.includes(PNG_B64), false, "image bytes must not be stored");
  } finally {
    await close(appServer);
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image input (supported, Anthropic): base64 source block is sent to the declared-support model", async () => {
  const fake = await startFakeAnthropic("claude-fixture");
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-image-anthropic-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    CLAUDE_BASE_URL: fake.url,
    CLAUDE_MODEL: "claude-fixture",
    CLAUDE_API_KEY: "fixture-key",
  });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    setImageSupport(store, "claude", "claude-fixture", true);
    const res = await req(base, "POST", "/api/chat", {
      provider: "claude",
      messages: [{ role: "user", content: "Describe it" }],
      image: { fileName: "chart.webp", mediaType: "image/webp", dataBase64: PNG_B64 },
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.imageDestination.providerId, "claude");
    assert.equal(res.data.imageDestination.locationClass, "public-cloud");
    const calls = fake.requests.filter((r) => r.path.endsWith("/v1/messages"));
    assert.equal(calls.length, 1);
    const content = calls[0].body.messages[0].content;
    assert.ok(Array.isArray(content));
    assert.deepEqual(content[0], {
      type: "image",
      source: { type: "base64", media_type: "image/webp", data: PNG_B64 },
    });
  } finally {
    await close(appServer);
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image input (gating): unknown/declared-false support, bad media type and privacy blocks send nothing", async () => {
  const fake = await startFakeOpenAI("vision-model");
  const cloudFake = await startFakeOpenAI("deepseek-chat");
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-image-gate-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: fake.url,
    LOCAL_MODEL: "vision-model",
    DEEPSEEK_BASE_URL: cloudFake.url,
    DEEPSEEK_MODEL: "deepseek-chat",
    DEEPSEEK_API_KEY: "fixture-cloud-key",
  });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  const chatCount = () => fake.requests.filter((r) => r.path.endsWith("/chat/completions")).length;
  const cloudCount = () => cloudFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length;
  const image = { fileName: "cat.png", mediaType: "image/png", dataBase64: PNG_B64 };
  try {
    // Unknown (null) support: never inferred from the model name.
    const unknown = await req(base, "POST", "/api/chat", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hi" }],
      image,
    });
    assert.equal(unknown.status, 400);
    assert.match(unknown.data.error, /does not declare supportsImageInput/);
    assert.equal(chatCount(), 0);

    // Explicitly declared false.
    setImageSupport(store, "local-qwen", "vision-model", false);
    const declaredNo = await req(base, "POST", "/api/chat", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hi" }],
      image,
    });
    assert.equal(declaredNo.status, 400);
    assert.equal(chatCount(), 0);

    // Unsupported media type rejected before any provider call.
    setImageSupport(store, "local-qwen", "vision-model", true);
    const badType = await req(base, "POST", "/api/chat", {
      provider: "local-qwen",
      messages: [{ role: "user", content: "hi" }],
      image: { fileName: "cat.tiff", mediaType: "image/tiff", dataBase64: PNG_B64 },
    });
    assert.equal(badType.status, 400);
    assert.match(badType.data.error, /Unsupported image media type/);
    assert.equal(chatCount(), 0);

    // Privacy-restricted image is blocked before the cloud provider sees it,
    // even when that model declares image support.
    setImageSupport(store, "deepseek", "deepseek-chat", true);
    const blocked = await req(base, "POST", "/api/chat", {
      provider: "deepseek",
      privacyRestricted: true,
      messages: [{ role: "user", content: "hi" }],
      image,
    });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /privacy-restricted.*cannot use remote\/cloud provider/);
    assert.equal(cloudCount(), 0);
  } finally {
    await close(appServer);
    store.close();
    await fake.close();
    await cloudFake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image input (disconnected and failed): errors are reported, never presented as understood", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-image-fail-"));
  try {
    // Disconnected: nothing listening at the configured local base URL.
    const deadConfig = loadConfig({
      DATA_DIR: join(dir, "data-dead"),
      LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
      LOCAL_MODEL: "vision-model",
    });
    const deadStore = new ConversationStore(":memory:");
    const deadApp = createApp(deadConfig, { store: deadStore });
    const deadPort = await listen(deadApp);
    try {
      setImageSupport(deadStore, "local-qwen", "vision-model", true);
      const res = await req(`http://127.0.0.1:${deadPort}`, "POST", "/api/chat", {
        provider: "local-qwen",
        messages: [{ role: "user", content: "hi" }],
        image: { fileName: "cat.png", mediaType: "image/png", dataBase64: PNG_B64 },
      });
      assert.ok(res.status >= 400, `status ${res.status}`);
      assert.equal(res.data.reply, undefined);
      assert.match(res.data.error, /Provider request failed|Could not reach|disconnected/i);
    } finally {
      await close(deadApp);
      deadStore.close();
    }

    // Failed upstream: 500s are retried once by the chat facade, then reported.
    const fake = await startFakeOpenAI("vision-model", { chatStatus: 500 });
    const config = loadConfig({
      DATA_DIR: join(dir, "data-fail"),
      LOCAL_BASE_URL: fake.url,
      LOCAL_MODEL: "vision-model",
    });
    const store = new ConversationStore(":memory:");
    const appServer = createApp(config, { store });
    const port = await listen(appServer);
    try {
      setImageSupport(store, "local-qwen", "vision-model", true);
      const res = await req(`http://127.0.0.1:${port}`, "POST", "/api/chat", {
        provider: "local-qwen",
        messages: [{ role: "user", content: "hi" }],
        image: { fileName: "cat.png", mediaType: "image/png", dataBase64: PNG_B64 },
      });
      assert.equal(res.status, 502);
      assert.match(res.data.error, /upstream exploded/);
      assert.equal(res.data.reply, undefined);
      assert.equal(fake.requests.filter((r) => r.path.endsWith("/chat/completions")).length, 2); // initial + 1 bounded retry
    } finally {
      await close(appServer);
      store.close();
      await fake.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function routeModel(id: string, supportsImageInput: boolean | null): RouteModelInput {
  return {
    model: {
      id, providerId: "p", modelId: id, label: id, enabled: true,
      supportsTools: null, supportsStructuredOutput: null, supportsImageInput,
      contextLimit: null, outputLimit: null, tags: [], runtimeId: null,
    } as never,
    provider: {
      id: "p", label: "P", kind: "openai-compatible", baseUrl: "", model: id,
      requiresApiKey: false, enabled: true, category: "local", description: "",
      apiKeyEnv: null, runtimeId: null, locationClass: null, isBuiltin: false,
      updatedAt: "", available: true,
    } as never,
    runtime: null,
    status: {
      id: "p", status: "authenticated", connected: true, authenticated: true,
      modelAvailable: true, inferenceReady: false, message: "ok", checkedAt: "",
    } as never,
    observations: {
      requests: 0, successes: 0, failures: 0, avgLatencyMs: null, avgThroughputTps: null,
      estimatedCostUsd: null, reportedCostUsd: null, totalCostUsd: null, unknownCostRequests: 0,
    },
    price: { inputPer1M: 1, outputPer1M: 1, currency: "USD", source: "registry" },
  } as RouteModelInput;
}

test("image input routing: needsImageInput excludes unknown/unsupported models", () => {
  const budget = {
    spendingLimitUsd: null, perTaskSpendingLimitUsd: null,
    recordedCostUsd: 0, pendingCostUsd: 0, remainingUsd: null, unknownCostRequests: 0,
  };
  const result = selectRoute({
    taskType: "coding",
    strategy: "low_cost",
    requirements: { needsImageInput: true },
    models: [routeModel("a-unknown", null), routeModel("b-declared-no", false), routeModel("c-declared-yes", true)],
    rule: null,
    budget,
  });
  assert.equal(result.selected?.id, "c-declared-yes");
  const excluded = result.candidates.find((c) => c.id === "a-unknown");
  assert.equal(excluded?.eligible, false);
  assert.match(excluded?.excludedReasons.join("; ") ?? "", /image input/i);
});

test("image input UI (source checks): attach control, chip and destination meta are wired", () => {
  const appJs = readFileSync("public/app.js", "utf8");
  assert.match(appJs, /id="chatImageInput"/);
  assert.match(appJs, /accept="image\/png,image\/jpeg,image\/webp,image\/gif"/);
  assert.match(appJs, /dataBase64/);
  assert.match(appJs, /imageDestination/);
  assert.match(appJs, /modelSupportsImage/);
});
