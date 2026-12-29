import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * Task/coding-session recovery tests across real SQLite app restarts with a
 * deterministic fake OpenCode service. They verify status reconciliation,
 * inspection (including missing OpenCode records), real resumption and
 * cancelled-session persistence; no paid inference is used.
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

interface FakeSession {
  id: string;
  title: string;
  agent: string;
  model: { providerID: string; id: string };
  outcome?: string;
  cost: number;
  tokens: { input: number; output: number };
  messages: any[];
  permissions: any[];
  diffs: any[];
  active: boolean;
}

async function startFakeOpenCode() {
  const sessions = new Map<string, FakeSession>();
  const prompts: Array<{ id: string; text: string }> = [];
  const interrupts: string[] = [];
  const addSession = (id: string, opts: Partial<FakeSession> = {}): FakeSession => {
    const s: FakeSession = {
      id,
      title: `Title ${id}`,
      agent: "build",
      model: { providerID: "opencode", id: "free-model" },
      outcome: opts.outcome,
      cost: 0,
      tokens: { input: 1, output: 1 },
      messages: opts.messages ?? [],
      permissions: opts.permissions ?? [],
      diffs: opts.diffs ?? [],
      active: opts.active ?? false,
      ...opts,
    };
    sessions.set(id, s);
    return s;
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = request.method ?? "GET";
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : {};
      const send = (status: number, payload?: unknown) => {
        if (status === 204) return void response.writeHead(204).end();
        response.writeHead(status, { "content-type": "application/json" });
        response.end(payload === undefined ? "" : JSON.stringify(payload));
      };
      if (method === "GET" && path === "/api/info") return send(200, { version: "fake-recovery" });
      if (method === "GET" && path === "/api/session/active") {
        const data: Record<string, { type: string }> = {};
        for (const s of sessions.values()) {
          if (s.active) data[s.id] = { type: "running" };
        }
        return send(200, { data });
      }
      const replyMatch = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(path);
      if (method === "POST" && replyMatch) {
        const s = sessions.get(replyMatch[1]!);
        if (s) {
          s.permissions = s.permissions.filter((p) => p.id !== replyMatch[2]);
          s.messages.push({
            id: `msg_${s.messages.length + 1}`,
            type: "assistant",
            agent: "build",
            model: s.model,
            content: [
              {
                type: "tool",
                id: "tool1",
                name: "edit",
                state: { status: "error", input: {}, error: { message: body.message || "Rejected" } },
              },
              { type: "text", text: "Tool rejected." },
            ],
            time: { created: Date.now() },
          });
          s.messages.push({
            id: `msg_${s.messages.length + 1}`,
            type: "idle",
            outcome: "succeeded",
            time: { created: Date.now() },
          });
          s.outcome = "succeeded";
          s.active = false;
        }
        return send(204);
      }
      const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(path);
      if (method === "POST" && promptMatch) {
        const s = sessions.get(promptMatch[1]!);
        if (!s) return send(404, { message: "Session not found" });
        prompts.push({ id: s.id, text: String(body.text ?? "") });
        s.messages.push(
          { id: `msg_${s.messages.length + 1}`, type: "user", text: String(body.text ?? ""), time: { created: Date.now() } },
          {
            id: `msg_${s.messages.length + 2}`,
            type: "assistant",
            agent: "build",
            model: s.model,
            content: [{ type: "text", text: `Resumed reply: ${String(body.text ?? "")}` }],
            time: { created: Date.now() },
          },
          { id: `msg_${s.messages.length + 3}`, type: "idle", outcome: "succeeded", time: { created: Date.now() } },
        );
        s.outcome = "succeeded";
        s.active = false;
        return send(200, { data: { id: "msg_user" } });
      }
      const interruptMatch = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path);
      if (method === "POST" && interruptMatch) {
        const s = sessions.get(interruptMatch[1]!);
        if (!s) return send(404, { message: "Session not found" });
        interrupts.push(s.id);
        const wasActive = s.active || s.permissions.length > 0;
        if (wasActive) {
          s.active = false;
          s.permissions = [];
          s.outcome = "interrupted";
          s.messages.push({ id: `msg_${s.messages.length + 1}`, type: "idle", outcome: "interrupted", time: { created: Date.now() } });
        }
        return send(200, { interrupted: wasActive });
      }
      const msgMatch = /^\/api\/session\/([^/]+)\/message$/.exec(path);
      if (method === "GET" && msgMatch) {
        const s = sessions.get(msgMatch[1]!);
        return s ? send(200, { data: s.messages }) : send(404, { message: "Session not found" });
      }
      const permMatch = /^\/api\/session\/([^/]+)\/permission$/.exec(path);
      if (method === "GET" && permMatch) {
        const s = sessions.get(permMatch[1]!);
        return s ? send(200, { data: s.permissions }) : send(404, { message: "Session not found" });
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(path);
      if (method === "GET" && diffMatch) {
        const s = sessions.get(diffMatch[1]!);
        return s ? send(200, { data: s.diffs }) : send(404, { message: "Session not found" });
      }
      const sessMatch = /^\/api\/session\/([^/]+)$/.exec(path);
      if (method === "GET" && sessMatch) {
        const s = sessions.get(sessMatch[1]!);
        if (!s) return send(404, { _tag: "SessionNotFoundError", message: "Session not found" });
        return send(200, { data: { id: s.id, title: s.title, agent: s.agent, model: s.model, outcome: s.outcome, cost: s.cost, tokens: s.tokens } });
      }
      return send(404, { message: `unhandled ${method} ${path}` });
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    sessions,
    addSession,
    prompts,
    interrupts,
    close: () => close(server),
  };
}

async function withEnv<T>(
  fakeUrl: string,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = {
    url: process.env.OPENCODE_SERVER_URL,
    password: process.env.OPENCODE_PASSWORD,
    file: process.env.OPENCODE_SERVICE_FILE,
  };
  process.env.OPENCODE_SERVER_URL = fakeUrl;
  process.env.OPENCODE_PASSWORD = "";
  delete process.env.OPENCODE_SERVICE_FILE;
  try {
    return await fn();
  } finally {
    for (const [k, v] of [
      ["OPENCODE_SERVER_URL", saved.url],
      ["OPENCODE_PASSWORD", saved.password],
      ["OPENCODE_SERVICE_FILE", saved.file],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("recovery: running/completed/failed/cancelled sessions survive restart, missing sessions stay inspectable, completed session resumes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-recovery-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const fake = await startFakeOpenCode();
  fake.addSession("ses_active", { active: true, outcome: "succeeded", messages: [{ id: "u", type: "user", text: "work" }] });
  fake.addSession("ses_waiting", {
    active: true,
    permissions: [{ id: "perm1", sessionID: "ses_waiting", action: "edit", resources: ["src/a.js"] }],
  });
  fake.addSession("ses_done", {
    outcome: "succeeded",
    messages: [
      { id: "m1", type: "user", text: "old" },
      { id: "m2", type: "assistant", content: [{ type: "text", text: "Done before restart" }] },
      { id: "m3", type: "idle", outcome: "succeeded" },
    ],
  });
  fake.addSession("ses_failed", {
    outcome: "failed",
    messages: [{ id: "m1", type: "idle", outcome: "failed", error: { message: "boom" } }],
  });
  fake.addSession("ses_cancelled", {
    outcome: "interrupted",
    messages: [{ id: "m1", type: "idle", outcome: "interrupted" }],
  });
  fake.addSession("ses_task_cancel", { active: true });
  fake.addSession("ses_stale_done", { outcome: "succeeded" });

  const dbPath = join(dir, "data", "zenagentic.db");
  const config = loadConfig({ DATA_DIR: join(dir, "data"), WORKSPACE_ROOTS: workspace });
  await withEnv(fake.url, async () => {
    // Seed DB as if a previous process had persisted these session states.
    const seed = new ConversationStore(dbPath);
    const add = (id: string, status: string) =>
      seed.createCodingSession({
        id,
        title: `Session ${id}`,
        directory: workspace,
        agent: "build",
        providerId: "opencode",
        modelId: "free-model",
        status,
        latestPrompt: "work",
      });
    add("ses_active", "running");
    add("ses_waiting", "waiting_approval");
    add("ses_done", "completed");
    add("ses_failed", "failed");
    add("ses_cancelled", "interrupted");
    add("ses_missing", "running");
    add("ses_stale_done", "running");
    add("ses_task_cancel", "running");
    seed.createTask({
      title: "Cancelled task",
      status: "ACTIVE",
      executionSessionId: "ses_task_cancel",
      workspace,
    });
    seed.close();

    let store = new ConversationStore(dbPath);
    let app = createApp(config, { store });
    let base = `http://127.0.0.1:${await listen(app)}`;
    try {
      // List after restart reconciles stale stored states against OpenCode.
      const list = await req(`${base}/api/coding/sessions`, "GET");
      assert.equal(list.status, 200, list.text);
      const byId = Object.fromEntries(list.data.sessions.map((s: any) => [s.id, s.status]));
      assert.equal(byId.ses_active, "running");
      assert.equal(byId.ses_waiting, "waiting_approval");
      assert.equal(byId.ses_done, "completed");
      assert.equal(byId.ses_failed, "failed");
      assert.equal(byId.ses_cancelled, "interrupted");
      assert.equal(byId.ses_missing, "interrupted");
      assert.equal(byId.ses_stale_done, "completed");
      assert.equal(store.getCodingSession("ses_stale_done")?.status, "completed");
      assert.equal(store.getCodingSession("ses_missing")?.status, "interrupted");

      // Completed, failed, cancelled, active and waiting sessions inspect accurately.
      const done = await req(`${base}/api/coding/sessions/ses_done`, "GET");
      assert.equal(done.status, 200, done.text);
      assert.equal(done.data.opencode.status, "completed");
      assert.equal(done.data.session.status, "completed");
      assert.ok(done.data.opencode.messages.some((m: any) => m.text === "Done before restart"));

      const failed = await req(`${base}/api/coding/sessions/ses_failed`, "GET");
      assert.equal(failed.status, 200, failed.text);
      assert.equal(failed.data.opencode.status, "failed");
      assert.equal(failed.data.session.status, "failed");

      const cancelled = await req(`${base}/api/coding/sessions/ses_cancelled`, "GET");
      assert.equal(cancelled.status, 200, cancelled.text);
      assert.equal(cancelled.data.opencode.status, "interrupted");
      assert.equal(cancelled.data.session.status, "interrupted");

      const active = await req(`${base}/api/coding/sessions/ses_active`, "GET");
      assert.equal(active.data.opencode.status, "running");
      assert.equal(active.data.opencode.active, true);

      const waiting = await req(`${base}/api/coding/sessions/ses_waiting`, "GET");
      assert.equal(waiting.data.opencode.status, "waiting_approval");
      assert.equal(waiting.data.opencode.permissions.length, 1);

      // Missing OpenCode session is inspectable from stored metadata and
      // honestly marked interrupted/unavailable (not silently resumable).
      const missing = await req(`${base}/api/coding/sessions/ses_missing`, "GET");
      assert.equal(missing.status, 200, missing.text);
      assert.equal(missing.data.opencode.unavailable, true);
      assert.equal(missing.data.opencode.status, "interrupted");
      assert.equal(missing.data.session.status, "interrupted");
      assert.match(missing.data.opencode.unavailableReason, /cannot be resumed/);
      const missingPrompt = await req(`${base}/api/coding/sessions/ses_missing/prompt`, "POST", {
        text: "resume",
      });
      assert.equal(missingPrompt.status, 404);
      assert.match(missingPrompt.data.error, /no longer exists.*cannot be resumed/);
      assert.equal(store.getCodingSession("ses_missing")?.status, "interrupted");
      assert.equal(fake.prompts.some((p) => p.id === "ses_missing"), false);

      // Completed session actually resumes through the existing OpenCode session.
      const resume = await req(`${base}/api/coding/sessions/ses_done/prompt`, "POST", {
        text: "Resume after restart",
      });
      assert.equal(resume.status, 200, resume.text);
      assert.equal(fake.prompts.some((p) => p.id === "ses_done" && p.text === "Resume after restart"), true);
      const resumed = await req(`${base}/api/coding/sessions/ses_done`, "GET");
      assert.equal(resumed.data.opencode.status, "completed");
      assert.ok(
        resumed.data.opencode.messages.some(
          (m: any) => m.text === "Resumed reply: Resume after restart",
        ),
        "resumed transcript must show the real new reply",
      );
      const resumedList = await req(`${base}/api/coding/sessions`, "GET");
      assert.equal(
        resumedList.data.sessions.find((s: any) => s.id === "ses_done").status,
        "completed",
      );

      // Interrupting a running session persists "interrupted" immediately and
      // task cancel updates its linked coding session before any restart.
      const interrupted = await req(`${base}/api/coding/sessions/ses_active/interrupt`, "POST");
      assert.equal(interrupted.status, 200, interrupted.text);
      assert.equal(interrupted.data.interrupted, true);
      assert.equal(store.getCodingSession("ses_active")?.status, "interrupted");
      const tasks = await req(`${base}/api/tasks`, "GET");
      const task = tasks.data.tasks.find((t: any) => t.executionSessionId === "ses_task_cancel");
      assert.ok(task);
      const cancelTask = await req(`${base}/api/tasks/${task.id}/cancel`, "POST", {
        reason: "cancelled recovery test",
      });
      assert.equal(cancelTask.status, 200, cancelTask.text);
      assert.ok(fake.interrupts.includes("ses_task_cancel"));
      assert.equal(store.getCodingSession("ses_task_cancel")?.status, "interrupted");
      const cancelledTask = await req(`${base}/api/tasks/${task.id}`, "GET");
      assert.equal(cancelledTask.data.status, "FAILED");
      assert.equal(cancelledTask.data.cancelled, true);

      // Restart the app again: all terminal/cancelled states survive.
      await close(app);
      store.close();
      store = new ConversationStore(dbPath);
      app = createApp(config, { store });
      base = `http://127.0.0.1:${await listen(app)}`;
      const list2 = await req(`${base}/api/coding/sessions`, "GET");
      const byId2 = Object.fromEntries(list2.data.sessions.map((s: any) => [s.id, s.status]));
      assert.equal(byId2.ses_done, "completed");
      assert.equal(byId2.ses_failed, "failed");
      assert.equal(byId2.ses_cancelled, "interrupted");
      assert.equal(byId2.ses_active, "interrupted");
      assert.equal(byId2.ses_task_cancel, "interrupted");
      assert.equal(byId2.ses_waiting, "waiting_approval");
      const doneAgain = await req(`${base}/api/coding/sessions/ses_done`, "GET");
      assert.ok(
        doneAgain.data.opencode.messages.some(
          (m: any) => m.text === "Resumed reply: Resume after restart",
        ),
      );
      const cancelledAgain = await req(`${base}/api/coding/sessions/ses_cancelled`, "GET");
      assert.equal(cancelledAgain.data.opencode.status, "interrupted");
      assert.equal(cancelledAgain.data.session.status, "interrupted");
    } finally {
      await close(app).catch(() => {});
      try {
        store.close();
      } catch {
        /* already closed */
      }
    }
  });
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

test("recovery: OpenCode unavailable/disabled shows unknown (not live) and reconciles when it returns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-recovery-unknown-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const fake = await startFakeOpenCode();
  fake.addSession("ses_unknown_active", { active: true });
  fake.addSession("ses_unknown_done", { outcome: "succeeded" });
  const dbPath = join(dir, "data", "zenagentic.db");
  const config = loadConfig({ DATA_DIR: join(dir, "data"), WORKSPACE_ROOTS: workspace });
  await withEnv(fake.url, async () => {
    const seed = new ConversationStore(dbPath);
    for (const id of ["ses_unknown_active", "ses_unknown_done"]) {
      seed.createCodingSession({
        id,
        title: id,
        directory: workspace,
        agent: "build",
        providerId: "opencode",
        modelId: "free-model",
        status: "running",
        latestPrompt: "work",
      });
    }
    seed.updateIntegration("opencode", { enabled: false });
    seed.close();

    const store = new ConversationStore(dbPath);
    const app = createApp(config, { store });
    const base = `http://127.0.0.1:${await listen(app)}`;
    try {
      // Integration disabled: stale running flags become unknown, never live.
      const listDisabled = await req(`${base}/api/coding/sessions`, "GET");
      assert.equal(listDisabled.status, 200, listDisabled.text);
      assert.ok(listDisabled.data.sessions.every((s: any) => s.status === "unknown"));
      assert.equal(store.getCodingSession("ses_unknown_active")?.status, "unknown");
      assert.equal(store.getCodingSession("ses_unknown_done")?.status, "unknown");

      // Re-enable: dashboard/list reconciliation resolves active -> running,
      // finished -> completed; no stale "running" remains for the finished one.
      const enabled = await req(`${base}/api/integrations/opencode`, "PATCH", { enabled: true });
      assert.equal(enabled.status, 200, enabled.text);
      const dash = await req(`${base}/api/dashboard`, "GET");
      assert.equal(dash.status, 200, dash.text);
      const dashById = Object.fromEntries(
        dash.data.codingSessions.map((s: any) => [s.id, s.status]),
      );
      assert.equal(dashById.ses_unknown_active, "running");
      assert.equal(dashById.ses_unknown_done, "completed");
      const listEnabled = await req(`${base}/api/coding/sessions`, "GET");
      const byId = Object.fromEntries(
        listEnabled.data.sessions.map((s: any) => [s.id, s.status]),
      );
      assert.equal(byId.ses_unknown_active, "running");
      assert.equal(byId.ses_unknown_done, "completed");
    } finally {
      await close(app).catch(() => {});
      store.close();
    }
  });
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});
