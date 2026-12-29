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

/**
 * Dynamic model discovery tests. All upstreams here are deterministic
 * local FIXTURES (fake OpenAI-compatible / fake OpenCode servers) — these
 * tests do not prove live inference against a real provider. Live OpenCode
 * discovery is covered by the coding harness tests and manual verification.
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

async function startFakeProvider(mode: "list" | "malformed" | "error500" = "list") {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path.endsWith("/models")) {
      if (mode === "malformed") {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("this is not json{{{");
        return;
      }
      if (mode === "error500") {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "upstream exploded" } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: "model-one" }, { id: "model-two" }] }));
      return;
    }
    response.writeHead(404).end("{}");
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, server, close: () => close(server) };
}

async function startApp(dir: string, dbPath: string) {
  const config = loadConfig({ DATA_DIR: dir });
  const store = new ConversationStore(dbPath);
  const app = createApp(config, { store });
  const port = await listen(app);
  return { app, store, base: `http://127.0.0.1:${port}` };
}

test("discovery (fixture): connected provider lists models; configured/inference-tested are distinct; selection persists", async () => {
  const fake = await startFakeProvider("list");
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-discovery-"));
  const dbPath = join(dir, "data", "zenagentic.db");
  let ctx = await startApp(dir, dbPath);
  try {
    const created = await req(`${ctx.base}/api/registry/providers`, "POST", {
      id: "disc-prov",
      label: "Discovery Provider",
      kind: "openai-compatible",
      category: "local",
      baseUrl: fake.url,
      model: "model-one",
    });
    assert.equal(created.status, 201, created.text);

    const disc = await req(`${ctx.base}/api/providers/disc-prov/discovered-models`, "GET");
    assert.equal(disc.status, 200, disc.text);
    assert.equal(disc.data.connected, true);
    assert.equal(disc.data.locationClass, "local");
    assert.equal(typeof disc.data.latencyMs, "number");
    assert.deepEqual(
      disc.data.models.map((m: any) => m.id),
      ["model-one", "model-two"],
    );
    // Provider creation seeded a profile for its default model only.
    const byId = Object.fromEntries(disc.data.models.map((m: any) => [m.id, m]));
    assert.equal(byId["model-one"].configured, true);
    assert.equal(byId["model-one"].inferenceTested, false);
    assert.equal(byId["model-two"].configured, false);

    // Inference-tested is a separate, evidence-based state.
    ctx.store.markModelVerified("disc-prov", "model-one", "chat");
    const disc2 = await req(`${ctx.base}/api/providers/disc-prov/discovered-models`, "GET");
    assert.equal(disc2.data.models.find((m: any) => m.id === "model-one").inferenceTested, true);

    // Selection: adding a discovered model to the registry persists.
    const added = await req(`${ctx.base}/api/registry/models`, "POST", {
      providerId: "disc-prov",
      modelId: "model-two",
      label: "model-two",
    });
    assert.equal(added.status, 201, added.text);
    await close(ctx.app);
    ctx.store.close();

    ctx = await startApp(dir, dbPath);
    const disc3 = await req(`${ctx.base}/api/providers/disc-prov/discovered-models`, "GET");
    const after = Object.fromEntries(disc3.data.models.map((m: any) => [m.id, m]));
    assert.equal(after["model-two"].configured, true);
    assert.equal(after["model-one"].inferenceTested, true);

    // Manual entry still works for models the endpoint does not list.
    const manual = await req(`${ctx.base}/api/registry/models`, "POST", {
      providerId: "disc-prov",
      modelId: "manual-only",
      label: "manual-only",
    });
    assert.equal(manual.status, 201, manual.text);
    const disc4 = await req(`${ctx.base}/api/providers/disc-prov/discovered-models`, "GET");
    assert.equal(disc4.data.models.some((m: any) => m.id === "manual-only"), false);
  } finally {
    await close(ctx.app).catch(() => {});
    ctx.store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("discovery (fixture): disconnected and malformed providers report honest empty states", async () => {
  const malformed = await startFakeProvider("malformed");
  const broken = await startFakeProvider("error500");
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-discovery-bad-"));
  const ctx = await startApp(dir, join(dir, "data", "zenagentic.db"));
  try {
    for (const [id, baseUrl] of [
      ["disc-down", "http://127.0.0.1:1/v1"],
      ["disc-malformed", malformed.url],
      ["disc-500", broken.url],
    ] as const) {
      const created = await req(`${ctx.base}/api/registry/providers`, "POST", {
        id,
        label: id,
        kind: "openai-compatible",
        category: "local",
        baseUrl,
        model: "model-one",
      });
      assert.equal(created.status, 201, created.text);
      const disc = await req(`${ctx.base}/api/providers/${id}/discovered-models`, "GET");
      assert.equal(disc.status, 200, disc.text);
      assert.deepEqual(disc.data.models, []);
      assert.equal(typeof disc.data.message, "string");
      assert.ok(disc.data.message.length > 0);
      if (id === "disc-down") {
        assert.equal(disc.data.connected, false);
        assert.equal(disc.data.status, "disconnected");
      }
      if (id === "disc-malformed") {
        // Endpoint answered but listed nothing usable — say so, don't invent models.
        assert.match(disc.data.message, /did not list its models/);
      }
      if (id === "disc-500") {
        assert.equal(disc.data.status, "error");
      }
    }
    const unknown = await req(`${ctx.base}/api/providers/nope/discovered-models`, "GET");
    assert.equal(unknown.status, 404);
  } finally {
    await close(ctx.app);
    ctx.store.close();
    await malformed.close();
    await broken.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("discovery (fixture): OpenCode model listing for a workspace; directory validation", async () => {
  const fake = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const send = (obj: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(obj));
    };
    if (path === "/api/info") return send({ version: "fake-opencode" });
    if (path === "/api/model") {
      return send({
        data: [
          { providerID: "opencode", id: "free-1", modelID: "free-1", name: "Free One", type: "chat", enabled: true, cost: [{ input: 0, output: 0 }] },
          { providerID: "openai", id: "gpt-x", modelID: "gpt-x", name: "GPT X", type: "chat", enabled: true, cost: [{ input: 1, output: 2 }] },
          { providerID: "opencode", id: "embed-1", name: "Embed", type: "embedding", enabled: true, cost: [] },
          { providerID: "opencode", id: "disabled-1", name: "Off", type: "chat", enabled: false, cost: [] },
        ],
      });
    }
    response.writeHead(404).end("{}");
  });
  const fakePort = await listen(fake);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-oc-discovery-"));
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = `http://127.0.0.1:${fakePort}`;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const ctx = await startApp(dir, join(dir, "data", "zenagentic.db"));
  try {
    const ok = await req(`${ctx.base}/api/opencode/models?directory=${encodeURIComponent(dir)}`, "GET");
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.data.count, 2);
    assert.deepEqual(
      ok.data.models.map((m: any) => m.id),
      ["free-1", "gpt-x"],
    );
    assert.equal(ok.data.models[0].free, true);
    assert.equal(ok.data.models[1].free, false);

    const missing = await req(`${ctx.base}/api/opencode/models`, "GET");
    assert.equal(missing.status, 400);
    const badDir = await req(`${ctx.base}/api/opencode/models?directory=${encodeURIComponent(join(dir, "nope"))}`, "GET");
    assert.equal(badDir.status, 400);
  } finally {
    await close(ctx.app);
    ctx.store.close();
    await close(fake);
    for (const [k, v] of [
      ["OPENCODE_SERVER_URL", saved.url],
      ["OPENCODE_PASSWORD", saved.password],
      ["OPENCODE_SERVICE_FILE", saved.file],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("discovery UI: Models view wires discover/search/select and OpenCode discovery", () => {
  const app = readFileSync("public/app.js", "utf8");
  assert.match(app, /data-discover-provider/);
  assert.match(app, /discovered-models/);
  assert.match(app, /id="discoveredSearch"/);
  assert.match(app, /data-add-discovered/);
  assert.match(app, /inference-tested:/);
  assert.match(app, /configured: \$\{/);
  assert.match(app, /id="ocDiscoverBtn"/);
  assert.match(app, /\/api\/opencode\/models/);
  // Manual model entry remains available alongside discovery.
  assert.match(app, /id="modelForm"/);
  assert.match(app, /\/api\/registry\/models/);
});
