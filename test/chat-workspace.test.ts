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
 * Chat workspace pass: source-level layout/wiring checks (no browser in
 * this environment) plus a deterministic-fixture API check that the
 * top-level localOnly/privacyRestricted flags the UI now sends are
 * honoured before any inference call.
 */
const app = readFileSync("public/app.js", "utf8");
const css = readFileSync("public/styles.css", "utf8");

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function req(url: string, method: string, body?: unknown) {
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

/** Minimal fake OpenAI-compatible upstream (models + chat), records bodies. */
async function startFakeUpstream(models: string[]) {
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
        response.end(JSON.stringify({ data: models.map((id) => ({ id })) }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model: models[0],
            choices: [{ message: { content: "fixture reply" } }],
            usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
          }),
        );
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/v1`, requests, server, close: () => close(server) };
}

test("chat workspace: compact status bar first, diagnostics and options collapsed, conversation central", () => {
  const statusBarAt = app.indexOf('id="chatModelSummary"');
  const messagesAt = app.indexOf('id="messages"');
  const optionsAt = app.indexOf('id="chatOptions"');
  const composerAt = app.indexOf('id="composer"');
  assert.ok(statusBarAt > 0 && statusBarAt < messagesAt, "status bar must precede messages");
  assert.ok(messagesAt < optionsAt && optionsAt < composerAt, "options sit between messages and composer");
  assert.match(app, /id="chatDestination"/);
  assert.match(app, /id="chatNextStep"/);
  assert.match(app, /id="chatDetails" \$\{state\.chat\.detailsOpen \? "open" : ""\}/);
  assert.match(app, /id="chatOptions" \$\{state\.chat\.optionsOpen \? "open" : ""\}/);
  assert.match(app, /state\.chat\.detailsOpen = detailsEl\.open/);
  assert.match(app, /state\.chat\.optionsOpen = optionsEl\.open/);
  assert.match(app, /Connection details/);
  assert.match(app, /Message options/);
  // Destination is derived from the provider location class, never guessed.
  assert.ok(app.includes('return "Stays local"'));
  assert.ok(app.includes('return "Private remote provider"'));
  assert.ok(app.includes('return "Cloud provider"'));
  assert.match(css, /\.chat-statusbar \{/);
  assert.match(css, /\.chat-next-step \{[^}]*overflow-wrap: anywhere/);
});

test("chat workspace: privacy/local-only toggles are sent only when on, and memory selection stays explicit", () => {
  assert.match(app, /id="chatLocalOnly"/);
  assert.match(app, /id="chatPrivacyRestricted"/);
  assert.match(app, /\.\.\.\(state\.chat\.localOnly \? \{ localOnly: true \} : \{\}\)/);
  assert.match(app, /\.\.\.\(state\.chat\.privacyRestricted \? \{ privacyRestricted: true \} : \{\}\)/);
  assert.match(app, /state\.chat\.localOnly = localOnlyEl\.checked/);
  assert.match(app, /state\.chat\.privacyRestricted = privacyEl\.checked/);
  // Existing explicit memory + registry-model wiring is preserved.
  assert.match(app, /memoryIds: selectedMemoryIds/);
  assert.match(app, /id="chatMemoryProject"/);
  assert.match(app, /id="chatRegistryModel"/);
});

test("chat workspace (fixture API): top-level privacy flags block remote before inference and allow local", async () => {
  const localFake = await startFakeUpstream(["test-model"]);
  const cloudFake = await startFakeUpstream(["deepseek-chat"]);
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-chatws-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: localFake.url,
    LOCAL_MODEL: "test-model",
    DEEPSEEK_BASE_URL: cloudFake.url,
    DEEPSEEK_MODEL: "deepseek-chat",
    DEEPSEEK_API_KEY: "fake-cloud-key",
  });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  const cloudChatCount = () => cloudFake.requests.filter((r) => r.path.endsWith("/chat/completions")).length;
  try {
    // Providers expose truthful location classes for the destination pill.
    const providers = await req(`${base}/api/providers`, "GET");
    const byId = new Map<string, any>((providers.data.providers || []).map((p: any) => [p.id, p]));
    assert.equal(byId.get("local-qwen")?.locationClass, "local");
    assert.equal(byId.get("deepseek")?.locationClass, "public-cloud");

    // Top-level flags (what the Chat toggles send) block the cloud provider
    // before any inference request reaches it.
    const blockedLocal = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      localOnly: true,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(blockedLocal.status, 400);
    assert.match(blockedLocal.data.error, /local-only.*cannot use remote\/cloud provider "deepseek"/);
    const blockedPrivacy = await req(`${base}/api/chat`, "POST", {
      provider: "deepseek",
      privacyRestricted: true,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(blockedPrivacy.status, 400);
    assert.match(blockedPrivacy.data.error, /privacy-restricted.*cannot use remote\/cloud provider "deepseek"/);
    assert.equal(cloudChatCount(), 0);

    // The same flags allow the local provider and the exact configured
    // model receives the message.
    const ok = await req(`${base}/api/chat`, "POST", {
      provider: "local-qwen",
      localOnly: true,
      privacyRestricted: true,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.data.provider, "local-qwen");
    assert.equal(ok.data.model, "test-model");
    const localChats = localFake.requests.filter((r) => r.path.endsWith("/chat/completions"));
    assert.equal(localChats.length, 1);
    assert.equal(localChats[0].body.model, "test-model");
    assert.equal(cloudChatCount(), 0);
  } finally {
    await close(appServer);
    store.close();
    await localFake.close();
    await cloudFake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
