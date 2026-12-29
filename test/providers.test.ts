import test from "node:test";
import assert from "node:assert/strict";
import {
  chatWithAnthropic,
  chatWithOpenAICompatible,
  checkAnthropic,
  checkOpenAICompatible,
  testProviderConnection,
} from "../src/providers.js";
import type { ProviderConfig } from "../src/types.js";

const base: ProviderConfig = {
  id: "test",
  label: "Test",
  description: "Test provider",
  kind: "openai-compatible",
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

test("openai-compatible connection check: connected / error / disconnected", async () => {
  let seenUrl = "";
  const ok = await checkOpenAICompatible(base, async (input) => {
    seenUrl = String(input);
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  });
  assert.equal(seenUrl, "http://example.invalid/v1/models");
  assert.equal(ok.status, "connected");

  const unauthorized = await checkOpenAICompatible(
    base,
    async () => new Response("{}", { status: 401, statusText: "Unauthorized" }),
  );
  assert.equal(unauthorized.status, "error");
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

test("anthropic connection check checks /v1/models", async () => {
  let seenUrl = "";
  let seenKey = "";
  const result = await checkAnthropic(
    { ...base, kind: "anthropic", baseUrl: "http://example.invalid" },
    async (input, init) => {
      seenUrl = String(input);
      seenKey = new Headers(init?.headers).get("x-api-key") ?? "";
      return new Response("{}", { status: 200 });
    },
  );
  assert.equal(seenUrl, "http://example.invalid/v1/models");
  assert.equal(seenKey, "key-123");
  assert.equal(result.status, "connected");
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
  assert.match(result.message, /DEEPSEEK_API_KEY/);
  assert.equal(typeof result.checkedAt, "string");
});
