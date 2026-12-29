import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

test("end-to-end: static UI, providers, chat against fake upstream", async () => {
  let upstreamBody: unknown = null;
  let upstreamPath = "";
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      upstreamPath = req.url ?? "";
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "fake-qwen" }] }));
        return;
      }
      upstreamBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const payload = JSON.stringify({
        model: "fake-qwen",
        choices: [{ message: { content: "Hello from fake upstream" } }],
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(payload);
    });
  });
  const upstreamPort = await listen(upstream);
  const config = loadConfig({
    LOCAL_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
    LOCAL_MODEL: "fake-qwen",
    DEEPSEEK_API_KEY: "super-secret",
    DEFAULT_PROVIDER: "local-qwen",
  });
  const app = createApp(config);
  const port = await listen(app);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Health
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, name: "ZenAgentic", version: "0.1.0" });

    // Static UI and branding
    const index = await fetch(`${baseUrl}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type") ?? "", /text\/html/);
    const indexHtml = await index.text();
    assert.match(indexHtml, /<title>ZenAgentic<\/title>/);
    assert.match(indexHtml, /<span>ZenAgentic<\/span>/);
    assert.match(indexHtml, /<h1>ZenAgentic<\/h1>/);
    assert.equal(/agentfoundry/i.test(indexHtml), false);
    const appJs = await (await fetch(`${baseUrl}/app.js`)).text();
    assert.equal(/agentfoundry/i.test(appJs), false);
    assert.match(appJs, /Test Connection|testConnection/);
    assert.equal((await fetch(`${baseUrl}/styles.css`)).status, 200);

    // Connection test: reachable fake upstream -> connected
    const localStatusRes = await fetch(`${baseUrl}/api/providers/local-qwen/test`, {
      method: "POST",
    });
    assert.equal(localStatusRes.status, 200);
    const localStatus = await localStatusRes.json();
    assert.equal(localStatus.id, "local-qwen");
    assert.equal(localStatus.status, "connected");
    assert.equal(typeof localStatus.message, "string");
    // Unconfigured cloud provider -> unconfigured (no network call)
    const claudeStatus = await (
      await fetch(`${baseUrl}/api/providers/claude/test`, { method: "POST" })
    ).json();
    assert.equal(claudeStatus.id, "claude");
    assert.equal(claudeStatus.status, "unconfigured");
    assert.match(claudeStatus.message, /CLAUDE_API_KEY/);
    // Unknown provider -> 404
    assert.equal((await fetch(`${baseUrl}/api/providers/nope/test`, { method: "POST" })).status, 404);

    // Path traversal stays confined to public/ (never leaks project files)
    const traversal = await fetch(`${baseUrl}/..%2f..%2fpackage.json`);
    assert.equal(traversal.status, 404);
    assert.equal((await traversal.text()).includes("zenagentic"), false);
    const rawTraversal = await fetch(`${baseUrl}/../../package.json`);
    assert.equal([403, 404].includes(rawTraversal.status), true);
    assert.equal((await rawTraversal.text()).includes("zenagentic"), false);

    // Providers hide secrets
    const providersRes = await fetch(`${baseUrl}/api/providers`);
    assert.equal(providersRes.status, 200);
    const providersText = await providersRes.text();
    assert.equal(providersText.includes("super-secret"), false);
    const providers = JSON.parse(providersText);
    assert.equal(providers.defaultProvider, "local-qwen");
    assert.equal(providers.providers.find((p: { id: string }) => p.id === "deepseek").available, true);

    // Chat
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "local-qwen",
        messages: [
          { role: "system", content: "You are terse." },
          { role: "user", content: "Hi" },
        ],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.deepEqual(await chatRes.json(), {
      provider: "local-qwen",
      model: "fake-qwen",
      reply: "Hello from fake upstream",
    });
    assert.equal(upstreamPath, "/v1/chat/completions");
    assert.deepEqual(upstreamBody, {
      model: "fake-qwen",
      messages: [
        { role: "system", content: "You are terse." },
        { role: "user", content: "Hi" },
      ],
      stream: false,
    });

    // Validation errors
    const badJson = await fetch(`${baseUrl}/api/chat`, { method: "POST", body: "{nope" });
    assert.equal(badJson.status, 400);
    const noMessages = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(noMessages.status, 400);
    const unknownProvider = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "nope",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(unknownProvider.status, 400);
    const unconfigured = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "claude",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(unconfigured.status, 400);

    // Unknown API + static 404
    assert.equal((await fetch(`${baseUrl}/api/nope`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/missing.html`)).status, 404);
  } finally {
    await close(app);
    await close(upstream);
  }
});

test("connection test reports disconnected for unreachable server and error for HTTP errors", async () => {
  // A server that always answers 401.
  const rejecting = createServer((_req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid api key" } }));
  });
  const rejectingPort = await listen(rejecting);
  const config = loadConfig({
    LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${rejectingPort}`,
    DEEPSEEK_API_KEY: "bad-key",
    DEFAULT_PROVIDER: "local-qwen",
  });
  const app = createApp(config);
  const port = await listen(app);
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const unreachable = await (
      await fetch(`${baseUrl}/api/providers/local-qwen/test`, { method: "POST" })
    ).json();
    assert.equal(unreachable.status, "disconnected");
    assert.match(unreachable.message, /Could not reach the server/);

    const rejected = await (
      await fetch(`${baseUrl}/api/providers/deepseek/test`, { method: "POST" })
    ).json();
    assert.equal(rejected.status, "error");
    assert.match(rejected.message, /rejected the API key/);
  } finally {
    await close(app);
    await close(rejecting);
  }
});

test("upstream failure returns 502 JSON error", async () => {
  const config = loadConfig({
    LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
    DEFAULT_PROVIDER: "local-qwen",
  });
  const app = createApp(config);
  const port = await listen(app);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(res.status, 502);
    const data = (await res.json()) as { error: string };
    assert.match(data.error, /Provider request failed/);
  } finally {
    await close(app);
  }
});
