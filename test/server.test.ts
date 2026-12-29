import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("end-to-end: static UI, providers, status, chat, inference test, history", async () => {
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
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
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
    assert.match(indexHtml, /<strong>ZenAgentic<\/strong>/);
    assert.match(indexHtml, /Mission Control/);
    for (const view of [
      "dashboard",
      "chat",
      "coding",
      "projects",
      "agents",
      "memory",
      "inbox",
      "settings",
    ]) {
      assert.match(indexHtml, new RegExp(`data-view="${view}"`));
    }
    assert.match(indexHtml, /Coding Agent/);
    assert.equal(/prompt studio/i.test(indexHtml), false);
    assert.equal(/agentfoundry/i.test(indexHtml), false);
    const appJs = await (await fetch(`${baseUrl}/app.js`)).text();
    assert.equal(/agentfoundry/i.test(appJs), false);
    assert.match(appJs, /Test Connection/);
    assert.match(appJs, /Test Prompt/);
    assert.match(appJs, /ZenAgentic/);
    assert.match(appJs, /Coding Agent/);
    assert.match(appJs, /Test Prompt/);
    assert.match(appJs, /Approve once/);
    assert.match(appJs, /Reject/);
    // Universal model management / routing / mission-control UI controls
    for (const text of [
      "Provider registry (endpoints)",
      "Model registry",
      "Task routing rules",
      "Preview route",
      "perTaskSpendingLimitUsd",
      "supportsStructuredOutput",
      "Restore JSON (merge)",
      "Cost unknown",
      "Anthropic",
    ]) {
      assert.ok(appJs.includes(text), `app.js should include ${text}`);
    }
    const stylesCss = await (await fetch(`${baseUrl}/styles.css`)).text();
    assert.match(stylesCss, /@media \(max-width: 820px\)/);
    assert.match(stylesCss, /--bg: #07080d/);

    // Connection test: reachable fake upstream + matching model -> authenticated, not inference-ready
    const localStatusRes = await fetch(`${baseUrl}/api/providers/local-qwen/test`, {
      method: "POST",
    });
    assert.equal(localStatusRes.status, 200);
    const localStatus = await localStatusRes.json();
    assert.equal(localStatus.id, "local-qwen");
    assert.equal(localStatus.status, "authenticated");
    assert.equal(localStatus.connected, true);
    assert.equal(localStatus.authenticated, true);
    assert.equal(localStatus.modelAvailable, true);
    assert.equal(localStatus.inferenceReady, false);
    assert.equal(localStatus.reply, undefined);
    assert.equal(typeof localStatus.message, "string");

    // Unconfigured cloud provider -> unconfigured (no network call)
    const claudeStatus = await (
      await fetch(`${baseUrl}/api/providers/claude/test`, { method: "POST" })
    ).json();
    assert.equal(claudeStatus.id, "claude");
    assert.equal(claudeStatus.status, "unconfigured");
    assert.equal(claudeStatus.inferenceReady, false);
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
    assert.equal(
      providers.providers.find((p: { id: string }) => p.id === "deepseek").available,
      true,
    );

    // Chat (no conversationId: unchanged stateless behavior)
    const chatRes = await postJson(`${baseUrl}/api/chat`, {
      provider: "local-qwen",
      messages: [
        { role: "system", content: "You are terse." },
        { role: "user", content: "Hi" },
      ],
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

    // Inference test: sends a minimal prompt and verifies a reply
    const inferRes = await fetch(`${baseUrl}/api/providers/local-qwen/infer`, { method: "POST" });
    assert.equal(inferRes.status, 200);
    const inferStatus = await inferRes.json();
    assert.equal(inferStatus.status, "inference-ready");
    assert.equal(inferStatus.connected, true);
    assert.equal(inferStatus.authenticated, true);
    assert.equal(inferStatus.modelAvailable, true);
    assert.equal(inferStatus.inferenceReady, true);
    assert.equal(inferStatus.reply, "Hello from fake upstream");
    assert.deepEqual(upstreamBody, {
      model: "fake-qwen",
      messages: [{ role: "user", content: "Reply with the single word: OK" }],
      stream: false,
      max_tokens: 8,
    });
    assert.equal(
      (await fetch(`${baseUrl}/api/providers/local-qwen/infer`)).status,
      405,
      "GET /infer is not allowed",
    );

    // Persistent conversation history
    const createRes = await postJson(`${baseUrl}/api/conversations`, { title: "Saved chat" });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.title, "Saved chat");
    assert.deepEqual(created.messages, []);

    const createdEmptyRes = await postJson(`${baseUrl}/api/conversations`, {});
    assert.equal(createdEmptyRes.status, 201);
    assert.equal((await createdEmptyRes.json()).title, "New conversation");

    const listRes = await fetch(`${baseUrl}/api/conversations`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.conversations.length, 2);
    assert.ok(listData.conversations.some((c: { id: string }) => c.id === created.id));

    const savedChatRes = await postJson(`${baseUrl}/api/chat`, {
      provider: "local-qwen",
      conversationId: created.id,
      messages: [{ role: "user", content: "Remember this" }],
    });
    assert.equal(savedChatRes.status, 200);
    const savedChat = await savedChatRes.json();
    assert.equal(savedChat.reply, "Hello from fake upstream");
    assert.equal(savedChat.conversationId, created.id);

    const loadedRes = await fetch(`${baseUrl}/api/conversations/${created.id}`);
    assert.equal(loadedRes.status, 200);
    const loaded = await loadedRes.json();
    assert.equal(loaded.messages.length, 2);
    assert.deepEqual(
      loaded.messages.map((m: { role: string; content: string }) => [m.role, m.content]),
      [
        ["user", "Remember this"],
        ["assistant", "Hello from fake upstream"],
      ],
    );

    // A failed turn must not be persisted.
    const failedTurn = await postJson(`${baseUrl}/api/chat`, {
      provider: "claude",
      conversationId: created.id,
      messages: [
        { role: "user", content: "Remember this" },
        { role: "assistant", content: "Hello from fake upstream" },
        { role: "user", content: "This should fail" },
      ],
    });
    assert.equal(failedTurn.status, 400);
    const afterFailure = await (await fetch(`${baseUrl}/api/conversations/${created.id}`)).json();
    assert.equal(afterFailure.messages.length, 2);

    // Conversation validation
    assert.equal(
      (
        await postJson(`${baseUrl}/api/chat`, {
          provider: "local-qwen",
          conversationId: created.id,
          messages: [{ role: "assistant", content: "no user turn" }],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await postJson(`${baseUrl}/api/chat`, {
          provider: "local-qwen",
          conversationId: "does-not-exist",
          messages: [{ role: "user", content: "hi" }],
        })
      ).status,
      404,
    );
    assert.equal((await fetch(`${baseUrl}/api/conversations/does-not-exist`)).status, 404);

    const deleteRes = await fetch(`${baseUrl}/api/conversations/${created.id}`, {
      method: "DELETE",
    });
    assert.equal(deleteRes.status, 200);
    assert.deepEqual(await deleteRes.json(), { ok: true });
    assert.equal((await fetch(`${baseUrl}/api/conversations/${created.id}`)).status, 404);

    // Validation errors on chat
    const badJson = await fetch(`${baseUrl}/api/chat`, { method: "POST", body: "{nope" });
    assert.equal(badJson.status, 400);
    const noMessages = await postJson(`${baseUrl}/api/chat`, { messages: [] });
    assert.equal(noMessages.status, 400);
    const unknownProvider = await postJson(`${baseUrl}/api/chat`, {
      provider: "nope",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(unknownProvider.status, 400);
    const unconfigured = await postJson(`${baseUrl}/api/chat`, {
      provider: "claude",
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(unconfigured.status, 400);

    // Unknown API + static 404
    assert.equal((await fetch(`${baseUrl}/api/nope`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/missing.html`)).status, 404);
  } finally {
    await close(app);
    await close(upstream);
    store.close();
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
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const unreachable = await (
      await fetch(`${baseUrl}/api/providers/local-qwen/test`, { method: "POST" })
    ).json();
    assert.equal(unreachable.status, "disconnected");
    assert.equal(unreachable.connected, false);
    assert.match(unreachable.message, /Could not reach the server/);

    const rejected = await (
      await fetch(`${baseUrl}/api/providers/deepseek/test`, { method: "POST" })
    ).json();
    assert.equal(rejected.status, "error");
    assert.equal(rejected.connected, true);
    assert.equal(rejected.authenticated, false);
    assert.match(rejected.message, /rejected the API key/);
  } finally {
    await close(app);
    await close(rejecting);
    store.close();
  }
});

test("connection test reports error when configured model is not listed", async () => {
  const upstream = createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "some-other-model" }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const upstreamPort = await listen(upstream);
  const config = loadConfig({
    LOCAL_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
    LOCAL_MODEL: "wanted-model",
    DEFAULT_PROVIDER: "local-qwen",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  try {
    const status = await (
      await fetch(`http://127.0.0.1:${port}/api/providers/local-qwen/test`, { method: "POST" })
    ).json();
    assert.equal(status.status, "error");
    assert.equal(status.connected, true);
    assert.equal(status.authenticated, true);
    assert.equal(status.modelAvailable, false);
    assert.equal(status.inferenceReady, false);
    assert.match(status.message, /was not found/);
    assert.deepEqual(status.availableModels, ["some-other-model"]);
  } finally {
    await close(app);
    await close(upstream);
    store.close();
  }
});

test("upstream failure returns 502 JSON error", async () => {
  const config = loadConfig({
    LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
    DEFAULT_PROVIDER: "local-qwen",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  try {
    const res = await postJson(`http://127.0.0.1:${port}/api/chat`, {
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(res.status, 502);
    const data = (await res.json()) as { error: string };
    assert.match(data.error, /Provider request failed/);
  } finally {
    await close(app);
    store.close();
  }
});
