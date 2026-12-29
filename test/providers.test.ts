import test from "node:test";
import assert from "node:assert/strict";
import { chatWithAnthropic, chatWithOpenAICompatible } from "../src/providers.js";
import type { ProviderConfig } from "../src/types.js";

const base: ProviderConfig = {
  id: "test",
  label: "Test",
  kind: "openai-compatible",
  baseUrl: "http://example.invalid/v1/",
  model: "test-model",
  apiKey: "key-123",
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
