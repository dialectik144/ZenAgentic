import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  clearOpenCodeDiscoveryCache,
  discoverOpenCodeService,
} from "../src/opencode.js";
import {
  clearProviderConnectionCache,
  testProviderConnection,
  PROVIDER_CONNECTION_CACHE_TTL_MS,
} from "../src/providers.js";
import type { ProviderConfig } from "../src/types.js";

/**
 * Phase 4b caching (deterministic fixtures): provider connection checks and
 * OpenCode service discovery are TTL-cached so execution preflights do not
 * repeat loopback/model-list round-trips, while explicit test/status
 * surfaces bypass via { fresh: true }. Keys cover the full config/env
 * identity, so changes miss instead of serving stale truth.
 */

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

const baseProvider: ProviderConfig = {
  id: "cache-fixture",
  label: "Cache Fixture",
  description: "fixture",
  kind: "openai-compatible",
  category: "local",
  baseUrl: "http://127.0.0.1:9/v1",
  model: "test-model",
  apiKey: "key-1",
  requiresApiKey: false,
  available: true,
};

test("provider connection cache: repeat preflights reuse one listing, fresh bypasses, identity changes miss", async () => {
  clearProviderConnectionCache();
  let calls = 0;
  const fakeFetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ data: [{ id: "test-model" }] }), { status: 200 });
  };
  const first = await testProviderConnection(baseProvider, fakeFetch);
  assert.equal(first.status, "authenticated");
  assert.equal(calls, 1);
  const second = await testProviderConnection(baseProvider, fakeFetch);
  assert.equal(calls, 1, "second preflight within TTL must not re-list models");
  assert.equal(second.checkedAt, first.checkedAt);
  const fresh = await testProviderConnection(baseProvider, fakeFetch, { fresh: true });
  assert.equal(calls, 2, "explicit fresh checks must bypass the cache");
  assert.ok(fresh.checkedAt >= first.checkedAt);
  const changedKey = await testProviderConnection({ ...baseProvider, apiKey: "key-2" }, fakeFetch);
  assert.equal(changedKey.status, "authenticated");
  assert.equal(calls, 3, "a changed API key is a different identity and must miss");
  clearProviderConnectionCache();
  await testProviderConnection(baseProvider, fakeFetch);
  assert.equal(calls, 4, "clearing the cache forces a live re-check");
  assert.ok(PROVIDER_CONNECTION_CACHE_TTL_MS > 0);
  clearProviderConnectionCache();
});

async function startFakeOpenCodeInfo() {
  let infoHits = 0;
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/api/info") {
      infoHits += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version: "fake", pid: 4242 }));
      return;
    }
    response.writeHead(404).end("{}");
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, hits: () => infoHits, server };
}

test("opencode discovery cache: repeat discovery reuses the probe, fresh bypasses, different env misses", async () => {
  clearOpenCodeDiscoveryCache();
  const a = await startFakeOpenCodeInfo();
  const b = await startFakeOpenCodeInfo();
  try {
    const envA: NodeJS.ProcessEnv = { OPENCODE_SERVER_URL: a.url, OPENCODE_PASSWORD: "pw-a" };
    const envB: NodeJS.ProcessEnv = { OPENCODE_SERVER_URL: b.url, OPENCODE_PASSWORD: "pw-b" };
    const first = await discoverOpenCodeService(envA);
    assert.equal(first?.url, a.url);
    assert.equal(a.hits(), 1);
    const second = await discoverOpenCodeService(envA);
    assert.equal(second?.url, a.url);
    assert.equal(a.hits(), 1, "second discovery within TTL must not re-probe");
    const fresh = await discoverOpenCodeService(envA, { fresh: true });
    assert.equal(fresh?.url, a.url);
    assert.equal(a.hits(), 2, "fresh discovery must re-probe live");
    const other = await discoverOpenCodeService(envB);
    assert.equal(other?.url, b.url);
    assert.equal(b.hits(), 1, "a different env identity must miss the cache");
    clearOpenCodeDiscoveryCache();
    await discoverOpenCodeService(envA);
    assert.equal(a.hits(), 3, "clearing the cache forces a live re-probe");
  } finally {
    clearOpenCodeDiscoveryCache();
    await new Promise<void>((resolve) => a.server.close(() => resolve()));
    await new Promise<void>((resolve) => b.server.close(() => resolve()));
  }
});
