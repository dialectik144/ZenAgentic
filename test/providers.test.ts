import test from "node:test";
import assert from "node:assert/strict";
import {
  chatWithAnthropic,
  chatWithOpenAICompatible,
  checkAnthropic,
  checkOpenAICompatible,
  testProviderConnection,
  testProviderInference,
} from "../src/providers.js";
import type { ProviderConfig } from "../src/types.js";

const base: ProviderConfig = {
  id: "test",
  label: "Test",
  description: "Test provider",
  kind: "openai-compatible",
  category: "local",
  baseUrl: "http://example.invalid/v1/",
  model: "test-model",
  apiKey: "key-123",
  requiresApiKey: false,
  available: true,
};

test("openai-compatible request shape and response parsing", async () => {
  let seenUrl = "";
  let seenBody: unknown = null;
  let seenAuth = "";
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    seenUrl = String(input);
    seenBody = JSON.parse(String(init?.body));
    seenAuth = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(
      JSON.stringify({ model: "served-model", choices: [{ message: { content: "hi there" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const result = await chatWithOpenAICompatible(
    base,
    [{ role: "user", content: "hello" }],
    fetchImpl,
  );
  assert.equal(seenUrl, "http://example.invalid/v1/chat/completions");
  assert.equal(seenAuth, "Bearer key-123");
  assert.deepEqual(seenBody, {
    model: "test-model",
    messages: [{ role: "user", content: "hello" }],
    stream: false,
  });
  assert.deepEqual(result, { provider: "test", model: "served-model", reply: "hi there" });
});

test("anthropic request shape, system extraction and response parsing", async () => {
  let seenUrl = "";
  let seenBody: Record<string, unknown> = {};
  let seenKey = "";
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    seenUrl = String(input);
    seenBody = JSON.parse(String(init?.body));
    seenKey = new Headers(init?.headers).get("x-api-key") ?? "";
    return new Response(
      JSON.stringify({
        model: "claude-test",
        content: [
          { type: "text", text: "part1 " },
          { type: "text", text: "part2" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const result = await chatWithAnthropic(
    { ...base, kind: "anthropic", baseUrl: "http://example.invalid", model: "claude-x" },
    [
      { role: "system", content: "be brief" },
      { role: "user", content: "hello" },
    ],
    fetchImpl,
  );
  assert.equal(seenUrl, "http://example.invalid/v1/messages");
  assert.equal(seenKey, "key-123");
  assert.equal(seenBody.model, "claude-x");
  assert.equal(seenBody.system, "be brief");
  assert.deepEqual(seenBody.messages, [{ role: "user", content: "hello" }]);
  assert.deepEqual(result, { provider: "test", model: "claude-test", reply: "part1 part2" });
});

test("anthropic endpoints strip trailing /v1 from baseUrl to avoid /v1/v1", async () => {
  const seenUrls: string[] = [];
  const fetchImpl = async (input: string | URL) => {
    seenUrls.push(String(input));
    if (String(input).endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "claude-x" }] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ model: "claude-x", content: [{ type: "text", text: "ok" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const provider: ProviderConfig = {
    ...base,
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1/",
    model: "claude-x",
  };
  const check = await checkAnthropic(provider, fetchImpl);
  assert.equal(check.status, "authenticated");
  await chatWithAnthropic(provider, [{ role: "user", content: "hi" }], fetchImpl);
  assert.deepEqual(seenUrls, [
    "https://api.anthropic.com/v1/models",
    "https://api.anthropic.com/v1/messages",
  ]);
});

test("upstream errors are surfaced with status and message", async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ error: { message: "bad key" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    () => chatWithOpenAICompatible(base, [{ role: "user", content: "x" }], fetchImpl),
    (err: Error) => err.name === "ProviderError" && /401: bad key/.test(err.message),
  );
});

test("missing content is reported as ProviderError", async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ choices: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    () => chatWithOpenAICompatible(base, [{ role: "user", content: "x" }], fetchImpl),
    /no message content/,
  );
});

test("openai-compatible connection check: authenticated / model missing / error / disconnected", async () => {
  let seenUrl = "";
  const ok = await checkOpenAICompatible(base, async (input) => {
    seenUrl = String(input);
    return new Response(JSON.stringify({ data: [{ id: "test-model" }] }), { status: 200 });
  });
  assert.equal(seenUrl, "http://example.invalid/v1/models");
  assert.equal(ok.status, "authenticated");
  assert.equal(ok.connected, true);
  assert.equal(ok.authenticated, true);
  assert.equal(ok.modelAvailable, true);

  const noModelList = await checkOpenAICompatible(base, async () => new Response("{}", { status: 200 }));
  assert.equal(noModelList.status, "authenticated");
  assert.equal(noModelList.modelAvailable, null);

  const missingModel = await checkOpenAICompatible(
    base,
    async () =>
      new Response(JSON.stringify({ data: [{ id: "other-model" }] }), { status: 200 }),
  );
  assert.equal(missingModel.status, "error");
  assert.equal(missingModel.connected, true);
  assert.equal(missingModel.authenticated, true);
  assert.equal(missingModel.modelAvailable, false);
  assert.match(missingModel.message, /was not found/);
  assert.deepEqual(missingModel.availableModels, ["other-model"]);

  const unauthorized = await checkOpenAICompatible(
    base,
    async () => new Response("{}", { status: 401, statusText: "Unauthorized" }),
  );
  assert.equal(unauthorized.status, "error");
  assert.equal(unauthorized.connected, true);
  assert.equal(unauthorized.authenticated, false);
  assert.match(unauthorized.message, /rejected the API key/);

  const notFound = await checkOpenAICompatible(base, async () => new Response("{}", { status: 404 }));
  assert.equal(notFound.status, "error");
  assert.match(notFound.message, /does not look like a chat API/);

  const refused = await checkOpenAICompatible(base, async () => {
    const err = new TypeError("fetch failed") as TypeError & { cause?: { code?: string } };
    err.cause = { code: "ECONNREFUSED" };
    throw err;
  });
  assert.equal(refused.status, "disconnected");
  assert.match(refused.message, /ECONNREFUSED/);

  const timeout = await checkOpenAICompatible(base, async () => {
    const err = new Error("The operation was aborted due to timeout");
    err.name = "TimeoutError";
    throw err;
  });
  assert.equal(timeout.status, "disconnected");
  assert.match(timeout.message, /Timed out/);
});

test("anthropic connection check checks /v1/models and model availability", async () => {
  let seenUrl = "";
  let seenKey = "";
  const result = await checkAnthropic(
    { ...base, kind: "anthropic", baseUrl: "http://example.invalid" },
    async (input, init) => {
      seenUrl = String(input);
      seenKey = new Headers(init?.headers).get("x-api-key") ?? "";
      return new Response(JSON.stringify({ data: [{ id: "test-model" }] }), { status: 200 });
    },
  );
  assert.equal(seenUrl, "http://example.invalid/v1/models");
  assert.equal(seenKey, "key-123");
  assert.equal(result.status, "authenticated");
  assert.equal(result.modelAvailable, true);
});

test("testProviderConnection reports unconfigured when API key is missing", async () => {
  const result = await testProviderConnection({
    ...base,
    id: "deepseek",
    requiresApiKey: true,
    apiKeyEnv: "DEEPSEEK_API_KEY",
    apiKey: "",
    available: false,
  });
  assert.equal(result.status, "unconfigured");
  assert.equal(result.connected, false);
  assert.equal(result.authenticated, false);
  assert.equal(result.inferenceReady, false);
  assert.match(result.message, /DEEPSEEK_API_KEY/);
  assert.equal(typeof result.checkedAt, "string");
});

test("testProviderConnection returns authenticated without claiming inference readiness", async () => {
  const result = await testProviderConnection(base, async () =>
    new Response(JSON.stringify({ data: [{ id: "test-model" }] }), { status: 200 }),
  );
  assert.equal(result.status, "authenticated");
  assert.equal(result.connected, true);
  assert.equal(result.authenticated, true);
  assert.equal(result.modelAvailable, true);
  assert.equal(result.inferenceReady, false);
  assert.equal(result.reply, undefined);
});

test("testProviderInference sends a minimal prompt and verifies a real reply", async () => {
  let seenBody: Record<string, unknown> = {};
  const result = await testProviderInference(base, async (_input, init) => {
    seenBody = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({ model: "test-model", choices: [{ message: { content: "OK" } }] }),
      { status: 200 },
    );
  });
  assert.equal(result.status, "inference-ready");
  assert.equal(result.connected, true);
  assert.equal(result.authenticated, true);
  assert.equal(result.modelAvailable, true);
  assert.equal(result.inferenceReady, true);
  assert.equal(result.reply, "OK");
  assert.equal(seenBody.max_tokens, 8);
  assert.deepEqual(seenBody.messages, [{ role: "user", content: "Reply with the single word: OK" }]);
});

test("testProviderInference reports failure with accurate fallback state", async () => {
  const failingInference = await testProviderInference(base, async (_input, init) => {
    if (init?.method === "GET") {
      return new Response(JSON.stringify({ data: [{ id: "test-model" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { message: "model crashed" } }), { status: 500 });
  });
  assert.equal(failingInference.status, "error");
  assert.equal(failingInference.connected, true);
  assert.equal(failingInference.authenticated, true);
  assert.equal(failingInference.inferenceReady, false);
  assert.match(failingInference.message, /Inference test failed/);

  const unreachable = await testProviderInference(base, async () => {
    const err = new TypeError("fetch failed") as TypeError & { cause?: { code?: string } };
    err.cause = { code: "ECONNREFUSED" };
    throw err;
  });
  assert.equal(unreachable.status, "disconnected");
  assert.equal(unreachable.connected, false);
  assert.equal(unreachable.inferenceReady, false);
});
