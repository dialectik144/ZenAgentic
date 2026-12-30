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
import {
  boundChatHistory,
  boundContextSection,
  buildDelegatedTaskPrompt,
  MAX_PARENT_CONTEXT_CHARS,
  memoryProvenanceLabel,
} from "../src/orchestrator.js";
import type { ChatMessage } from "../src/types.js";

/**
 * Phase 3 context & memory integrity (deterministic fixtures/pure units):
 * bounded parent-context insertions with visible truncation, epistemic
 * memory kinds + derivation provenance (hypotheses labelled unconfirmed,
 * summaries not independent corroboration), and bounded chat history that
 * preserves objective + recent turns with an explicit omission marker.
 */
const appJs = readFileSync("public/app.js", "utf8");

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function req(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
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

test("bounded context sections (pure): truncation is marked with original length and provenance", () => {
  const long = "x".repeat(MAX_PARENT_CONTEXT_CHARS + 500);
  const bounded = boundContextSection(long, "Parent result");
  assert.ok(bounded.length < long.length);
  assert.match(bounded, /Parent result truncated: showing first 4000 of 4500 chars/);
  assert.match(bounded, /full text remains in task history/);
  assert.equal(boundContextSection("short", "Parent result"), "short");

  const task: any = {
    id: "t1",
    title: "Child task",
    description: "",
    successCondition: "",
    successChecks: [],
    handoff: "h".repeat(9000),
    workspace: "/tmp/ws",
  };
  const parent: any = {
    ...task,
    id: "t0",
    title: "Parent task",
    handoff: "p".repeat(9000),
    result: "r".repeat(9000),
  };
  const agent: any = { id: "a1", name: "Builder", role: "builder", purpose: "", instructions: "" };
  const prompt = buildDelegatedTaskPrompt({
    rootTask: parent,
    parentTask: parent,
    task,
    agent,
    memories: [
      {
        id: "m-hyp",
        title: "Maybe the cache is the issue",
        content: "unverified hunch",
        tags: [],
        source: "exploration",
        projectId: null,
        projectName: null,
        visibility: "global",
        status: "active",
        kind: "hypothesis",
        derivedFrom: "",
        createdAt: "",
        updatedAt: "",
      } as any,
      {
        id: "m-sum",
        title: "Summary of pricing notes",
        content: "condensed findings",
        tags: [],
        source: "agent summary",
        projectId: null,
        projectName: null,
        visibility: "global",
        status: "active",
        kind: "summary",
        derivedFrom: "Pricing notes (2026-01-01)",
        createdAt: "",
        updatedAt: "",
      } as any,
    ],
    effectivePolicy: {},
    workspace: "/tmp/ws",
  });
  assert.match(prompt, /Parent result truncated: showing first 4000 of 9000 chars/);
  assert.match(prompt, /Parent handoff truncated: showing first 4000 of 9000 chars/);
  assert.match(prompt, /Task handoff truncated: showing first 4000 of 9000 chars/);
  assert.ok(!prompt.includes("r".repeat(5000)), "unbounded parent result must not reach the prompt");
  assert.match(prompt, /kind: hypothesis \(unconfirmed\)/);
  assert.match(prompt, /derived from Pricing notes \(2026-01-01\) — not independent corroboration/);
  assert.equal(memoryProvenanceLabel({ kind: null, derivedFrom: "" }), "");
});

test("bounded chat history (pure): objective and recent turns preserved, omission explicit, under-budget untouched", () => {
  const filler = (n: number) => ({ role: n % 2 === 0 ? "user" : "assistant", content: `filler-${n}-` + "x".repeat(500) }) as ChatMessage;
  const messages: ChatMessage[] = [
    { role: "system", content: "system guidance" },
    { role: "user", content: "ORIGINAL OBJECTIVE: keep the constraint" },
    ...Array.from({ length: 40 }, (_, i) => filler(i)),
    { role: "user", content: "LATEST QUESTION" },
  ];
  const bounded = boundChatHistory(messages, 4000);
  assert.ok(bounded.omittedCount > 0);
  assert.ok(bounded.omittedChars > 0);
  const joined = bounded.messages.map((m) => m.content).join("\n");
  assert.match(joined, /system guidance/);
  assert.match(joined, /ORIGINAL OBJECTIVE: keep the constraint/);
  assert.match(joined, /LATEST QUESTION/);
  assert.match(joined, /earlier chat message\(s\), \d+ chars, omitted to bound context/);
  const total = bounded.messages.reduce((n, m) => n + m.content.length, 0);
  assert.ok(total <= 4000 + 600, `bounded total should be near budget, got ${total}`);
  const untouched = boundChatHistory(messages.slice(0, 3), 4000);
  assert.equal(untouched.omittedCount, 0);
  assert.deepEqual(untouched.messages, messages.slice(0, 3));
});

async function startFakeUpstream(model: string) {
  const requests: any[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      const raw = Buffer.concat(chunks).toString("utf8");
      requests.push({ path, body: raw ? JSON.parse(raw) : null });
      if (path.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: model }] }));
        return;
      }
      if (path.endsWith("/chat/completions")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model,
            choices: [{ message: { role: "assistant", content: "ok" } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, requests, server, close: () => close(server) };
}

test("memory epistemic fields (fixture API + store): kind/derivedFrom validate, persist, export/import, proposals stamp task_outcome", async () => {
  const fake = await startFakeUpstream("test-model");
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-memory-kind-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: fake.url,
    LOCAL_MODEL: "test-model",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const created = await req(base, "POST", "/api/memories", {
      title: "Pricing summary",
      content: "condensed pricing findings",
      source: "agent summary",
      visibility: "global",
      kind: "summary",
      derivedFrom: "Pricing notes (2026-01-01)",
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.data.kind, "summary");
    assert.equal(created.data.derivedFrom, "Pricing notes (2026-01-01)");

    const bad = await req(base, "POST", "/api/memories", {
      title: "Bad kind",
      content: "nope",
      kind: "revealed_truth",
    });
    assert.equal(bad.status, 400, bad.text);
    assert.match(bad.data.error, /"kind" must be one of/);

    const unspecified = await req(base, "POST", "/api/memories", {
      title: "Plain note",
      content: "no kind stated",
      visibility: "global",
    });
    assert.equal(unspecified.status, 201, unspecified.text);
    assert.equal(unspecified.data.kind, null);
    assert.equal(unspecified.data.derivedFrom, "");

    const patched = await req(base, "PATCH", `/api/memories/${created.data.id}`, { kind: "hypothesis" });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.data.kind, "hypothesis");
    const cleared = await req(base, "PATCH", `/api/memories/${created.data.id}`, { kind: null });
    assert.equal(cleared.data.kind, null);

    // Task-outcome proposals are stamped kind=task_outcome.
    const task = store.createTask({
      title: "Fix the multiply bug",
      successCondition: "npm test passes",
      result: "Fixed multiply; npm test passes.",
    });
    const proposed = await req(base, "POST", "/api/memories/propose", { taskId: task.id });
    assert.equal(proposed.status, 201, proposed.text);
    assert.equal(proposed.data.kind, "task_outcome");
    assert.equal(proposed.data.status, "proposed");

    // Export/import round-trip preserves kind + derivedFrom; legacy shapes (no kind) import as null.
    const exported = store.exportData() as any;
    const summaryRow = exported.memories.find((m: any) => m.id === created.data.id);
    assert.equal(summaryRow.kind, null); // cleared above
    const outcomeRow = exported.memories.find((m: any) => m.id === proposed.data.id);
    assert.equal(outcomeRow.kind, "task_outcome");
    const store2 = new ConversationStore(":memory:");
    try {
      const counts = store2.importData({
        ...exported,
        memories: [...exported.memories, { id: "legacy-1", title: "Legacy", content: "old note", tags: [], source: "", projectId: null, visibility: "global", status: "active", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
      });
      assert.ok(counts.counts.memories >= 3);
      assert.equal(store2.getMemory(proposed.data.id)!.kind, "task_outcome");
      const legacy = store2.getMemory("legacy-1")!;
      assert.equal(legacy.kind, null);
      assert.equal(legacy.derivedFrom, "");
      assert.equal(store2.getMemory(created.data.id)!.kind, null);
    } finally {
      store2.close();
    }

    // UI wiring (source checks).
    assert.match(appJs, /id="memoryKind"/);
    assert.match(appJs, /id="memoryDerivedFrom"/);
    assert.match(appJs, /title="Epistemic kind"/);
  } finally {
    await close(app);
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chat history bounding (fixture API): oversized history is bounded upstream with an explicit omission marker and response field", async () => {
  const fake = await startFakeUpstream("test-model");
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-chat-bound-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    LOCAL_BASE_URL: fake.url,
    LOCAL_MODEL: "test-model",
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const messages: Array<{ role: string; content: string }> = [
      { role: "system", content: "system guidance" },
      { role: "user", content: "ORIGINAL OBJECTIVE: keep this constraint" },
    ];
    for (let i = 0; i < 300; i += 1) {
      messages.push({ role: i % 2 === 0 ? "user" : "assistant", content: `turn-${i}-` + "x".repeat(2000) });
    }
    messages.push({ role: "user", content: "LATEST QUESTION" });
    const res = await req(base, "POST", "/api/chat", { provider: "local-qwen", messages });
    assert.equal(res.status, 200, res.text);
    assert.ok(res.data.historyOmitted?.count > 0, `expected historyOmitted, got ${JSON.stringify(res.data.historyOmitted)}`);
    const upstream = fake.requests.filter((r) => r.path.endsWith("/chat/completions")).at(-1);
    assert.ok(upstream, "fake upstream should have received a chat request");
    const sentContents: string[] = (upstream.body.messages as Array<{ content: string }>).map((m) => m.content);
    const joined = sentContents.join("\n");
    assert.match(joined, /ORIGINAL OBJECTIVE: keep this constraint/);
    assert.match(joined, /LATEST QUESTION/);
    assert.match(joined, /earlier chat message\(s\), \d+ chars, omitted to bound context/);
    assert.ok(!sentContents.some((c) => c.startsWith("turn-50-")), "middle history should be omitted upstream");
  } finally {
    await close(app);
    store.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
