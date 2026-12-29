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
 * Clarify-before-run regression checks (deterministic local FIXTURE OpenCode
 * via HTTP — not live evidence). A narrowly-ambiguous root task gets a
 * proposed contract that blocks execution until the user approves/edits it;
 * clear tasks proceed exactly as before. UI checks are source assertions
 * (no browser in this environment).
 */
const appJs = readFileSync("public/app.js", "utf8");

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

async function startFakeOpenCode() {
  const createBodies: any[] = [];
  const sessions = new Map<string, any>();
  let counter = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = request.method ?? "GET";
      const body = Buffer.concat(chunks).toString("utf8");
      const parsed = body ? JSON.parse(body) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) return void response.writeHead(204).end();
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };
      if (method === "GET" && path === "/api/info") return send(200, { version: "fake" });
      if (method === "GET" && path === "/api/agent") {
        return send(200, { data: [{ id: "build", name: "Build", mode: "primary", hidden: false }] });
      }
      if (method === "GET" && path === "/api/model") {
        return send(200, {
          data: [
            { id: "free-model", modelID: "free-model", providerID: "opencode", name: "Free", type: "chat", enabled: true, cost: [{ input: 0, output: 0 }] },
          ],
        });
      }
      if (method === "GET" && path === "/api/model/default") {
        return send(200, { data: { id: "free-model", providerID: "opencode", name: "Free" } });
      }
      if (method === "GET" && path === "/api/provider") return send(200, { data: [{ id: "opencode", name: "OpenCode" }] });
      if (method === "GET" && path === "/api/session/active") return send(200, { data: {} });
      if (method === "POST" && path === "/api/session") {
        createBodies.push(parsed);
        counter += 1;
        const id = `ses_clar_${counter}`;
        sessions.set(id, { id, title: parsed.title ?? "", agent: parsed.agent, model: parsed.model, outcome: undefined, cost: 0, tokens: { input: 0, output: 0 }, messages: [] });
        return send(200, { data: sessions.get(id) });
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const s = sessions.get(promptMatch[1]!);
        if (s) {
          s.messages.push(
            { id: "m1", type: "user", text: String(parsed.text ?? ""), time: { created: Date.now() } },
            {
              id: "m2", type: "assistant", agent: "build", model: s.model, cost: 0,
              tokens: { input: 10, output: 5, cache: { read: 0, write: 0 } },
              content: [{ type: "text", text: "done" }],
            },
            { id: "m3", type: "idle", outcome: "succeeded", time: { created: Date.now() } },
          );
          s.outcome = "succeeded";
          s.tokens = { input: 10, output: 5 };
        }
        return send(200, { data: { id: "m1" } });
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) return send(200, { data: sessions.get(msgMatch[1]!)?.messages ?? [] });
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) return send(200, { data: [] });
      const sessMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessMatch) {
        const s = sessions.get(sessMatch[1]!);
        if (!s) return send(404, { message: "not found" });
        return send(200, { data: s });
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) return send(200, { data: [] });
      return send(404, { message: `unhandled ${method} ${path}` });
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, createBodies, server, close: () => close(server) };
}

async function waitForTask(base: string, taskId: string, statuses: string[], timeoutMs = 15000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const got = await req(`${base}/api/tasks/${taskId}`, "GET");
    last = got.data;
    if (last?.status && statuses.includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`task ${taskId} did not reach ${statuses.join("|")}; last=${JSON.stringify(last)}`);
}

test("clarify-before-run (fixture API): ambiguous root task is gated until the user approves the contract; clear tasks proceed", async () => {
  const fake = await startFakeOpenCode();
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-clarify-"));
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fake.url;
  process.env.OPENCODE_PASSWORD = "fixture-password";
  delete process.env.OPENCODE_SERVICE_FILE;
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const agent = await req(`${base}/api/agents`, "POST", {
      name: "Clarify Builder",
      role: "builder",
      purpose: "Fixture builder for clarification tests",
      providerId: "opencode",
      model: "free-model",
      runtimeId: "runtime-opencode",
    });
    assert.equal(agent.status, 201, agent.text);
    const agentId = agent.data.id as string;

    // Ambiguous: two-word goal, no description, no success condition/checks.
    const ambiguous = await req(`${base}/api/tasks`, "POST", {
      title: "Fix it",
      agentId,
      workspace: dir,
    });
    assert.equal(ambiguous.status, 201, ambiguous.text);
    assert.equal(ambiguous.data.clarificationStatus, "proposed");
    assert.match(ambiguous.data.clarificationQuestion, /What does done look like/);
    const ambiguousId = ambiguous.data.id as string;

    // Gate: execution blocked, and no OpenCode session is created.
    const blocked = await req(`${base}/api/tasks/${ambiguousId}/execute`, "POST", {});
    assert.equal(blocked.status, 400, blocked.text);
    assert.equal(blocked.data.needsClarification, true);
    assert.match(blocked.data.error, /Clarification needed before execution/);
    assert.equal(fake.createBodies.length, 0, "no session may start while clarification is pending");

    // History distinguishes proposed vs requested; approval is a separate event.
    const midDetail = await req(`${base}/api/tasks/${ambiguousId}`, "GET");
    assert.ok(midDetail.data.history.some((h: any) => h.type === "clarification_proposed"));
    assert.ok(midDetail.data.history.some((h: any) => h.type === "clarification_requested"));
    assert.ok(!midDetail.data.history.some((h: any) => h.type === "clarification_approved"));

    // Delegate children inherit context and are not separately flagged.
    const child = await req(`${base}/api/tasks/${ambiguousId}/delegate`, "POST", {
      title: "Child step",
      agentId,
    });
    assert.equal(child.status, 201, child.text);
    assert.equal(child.data.clarificationStatus, "not_needed");

    // User correction + approval becomes the final contract.
    const approved = await req(`${base}/api/tasks/${ambiguousId}`, "PATCH", {
      clarificationAnswer: "Done when the failing tests pass",
      successCondition: "the test suite passes",
    });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.data.clarificationStatus, "approved");
    assert.equal(approved.data.successCondition, "the test suite passes");
    assert.equal(approved.data.clarificationAnswer, "Done when the failing tests pass");

    const detail = await req(`${base}/api/tasks/${ambiguousId}`, "GET");
    const approvedEvent = detail.data.history.find((h: any) => h.type === "clarification_approved");
    assert.ok(approvedEvent, "approved contract is a distinct history event");
    assert.match(approvedEvent.message, /User-approved contract/);
    assert.match(approvedEvent.message, /the test suite passes/);

    //Now execution starts (202) and the fixture session completes the root.
    const started = await req(`${base}/api/tasks/${ambiguousId}/execute`, "POST", {});
    assert.equal(started.status, 202, started.text);
    const done = await waitForTask(base, ambiguousId, ["COMPLETED", "REVIEW"]);
    assert.ok(fake.createBodies.length >= 1, "session started only after approval");
    assert.ok(done.history.some((h: any) => h.type === "clarification_proposed"));
    assert.ok(done.history.some((h: any) => h.type === "clarification_approved"));

    // Clear tasks proceed without any questionnaire: stated condition, or a
    // specific multi-word goal with a substantive description.
    const clear1 = await req(`${base}/api/tasks`, "POST", {
      title: "Fix it",
      description: "The multiply() helper returns 5 instead of 4 for the fixture inputs",
      agentId,
      workspace: dir,
    });
    assert.equal(clear1.data.clarificationStatus, "not_needed");
    const clear2 = await req(`${base}/api/tasks`, "POST", {
      title: "Fix the multiply bug",
      agentId,
      workspace: dir,
    });
    assert.equal(clear2.data.clarificationStatus, "not_needed");
    const clear3 = await req(`${base}/api/tasks`, "POST", {
      title: "Fix it",
      successCondition: "multiply returns 4",
      agentId,
      workspace: dir,
    });
    assert.equal(clear3.data.clarificationStatus, "not_needed");
    // Any stated description, even short, keeps the task out of the gate
    // (preserves pre-existing tasks like title + "Details" fixtures).
    const clear4 = await req(`${base}/api/tasks`, "POST", {
      title: "Task one",
      description: "Details",
      agentId,
      workspace: dir,
    });
    assert.equal(clear4.data.clarificationStatus, "not_needed");
  } finally {
    await close(app).catch(() => {});
    store.close();
    await fake.close();
    if (saved.url === undefined) delete process.env.OPENCODE_SERVER_URL;
    else process.env.OPENCODE_SERVER_URL = saved.url;
    if (saved.password === undefined) delete process.env.OPENCODE_PASSWORD;
    else process.env.OPENCODE_PASSWORD = saved.password;
    if (saved.file !== undefined) process.env.OPENCODE_SERVICE_FILE = saved.file;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clarify-before-run UI: proposed contract card, question, and approve control are wired (source checks)", () => {
  assert.match(appJs, /Clarify before run/);
  assert.match(appJs, /clarificationQuestion/);
  assert.match(appJs, /data-clarification-approve/);
  assert.match(appJs, /clarificationAnswer/);
  assert.match(appJs, /Clarify the proposed contract in History before running/);
});
