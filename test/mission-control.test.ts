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

test("API: dashboard overview aggregates real operational state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-dash-"));
  const store = new ConversationStore(":memory:");
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: dir,
    LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
    LOCAL_MODEL: "fake-qwen",
  });
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const project = (await req(`${base}/api/projects`, "POST", { name: "Dashboard project" })).data;
    const agent = store.getAgent("agent-builder")!;
    const activeTask = store.createTask({
      title: "Active dashboard task",
      projectId: project.id,
      agentId: agent.id,
      status: "ACTIVE",
    });
    store.updateTask(activeTask.id, { status: "PENDING" });
    store.createTask({
      title: "Pending dashboard task",
      projectId: project.id,
      agentId: agent.id,
      status: "PENDING",
    });
    const failedTask = store.createTask({
      title: "Failed dashboard task",
      projectId: project.id,
      agentId: agent.id,
      status: "FAILED",
      error: "synthetic failure for dashboard",
    });
    store.createInbox("approval", "Approval needed: edit", "src/app.js");
    store.createInbox("error", "Model request failed", "simulated error");

    const dash = await req(`${base}/api/dashboard`, "GET");
    assert.equal(dash.status, 200);
    assert.equal(dash.data.app, "ZenAgentic");
    assert.equal(dash.data.counts.projects, 1);
    assert.equal(dash.data.counts.tasks, 3);
    assert.equal(dash.data.counts.tasksByStatus.PENDING, 2);
    assert.equal(dash.data.counts.tasksByStatus.FAILED, 1);
    assert.ok(Array.isArray(dash.data.recentTasks));
    assert.ok(Array.isArray(dash.data.activeTasks));
    assert.ok(Array.isArray(dash.data.failedTasks));
    assert.equal(dash.data.failedTasks.some((t: any) => t.id === failedTask.id), true);
    assert.equal(dash.data.agents.length >= 4, true);
    assert.ok(dash.data.agents.some((a: any) => a.id === agent.id && a.runtime !== undefined));
    assert.equal(dash.data.models.length, 5);
    assert.equal(dash.data.integrations.length, 1);
    assert.equal(dash.data.integrations[0].id, "opencode");
    assert.equal(dash.data.verificationPolicies.length, 1);
    assert.equal(dash.data.pendingApprovals, 1);
    assert.ok(dash.data.recentInbox.length >= 2);
    assert.equal(dash.data.activeCodingSessions, 0);
    assert.ok(dash.data.usage);
    assert.equal(dash.text.includes("secret"), false);
    assert.equal((await req(`${base}/api/health`, "GET")).data.ok, true);
  } finally {
    await close(app);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("API: retrying a failed task tree resets failed descendants safely", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-retry-"));
  const store = new ConversationStore(":memory:");
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    WORKSPACE_ROOTS: dir,
    LOCAL_BASE_URL: "http://127.0.0.1:1/v1",
    LOCAL_MODEL: "fake-qwen",
  });
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const root = await req(`${base}/api/tasks`, "POST", {
      title: "Failed root",
      agentId: "agent-builder",
      status: "PENDING",
    });
    const child = await req(`${base}/api/tasks/${root.data.id}/delegate`, "POST", {
      title: "Failed child",
      agentId: "agent-reviewer",
    });
    store.updateTask(root.data.id, { status: "FAILED", error: "root failed" });
    store.updateTask(child.data.id, { status: "FAILED", error: "child blocked", cancelled: true });
    const retry = await req(`${base}/api/tasks/${root.data.id}/retry`, "POST");
    assert.equal(retry.status, 200);
    assert.equal(retry.data.ok, true);
    assert.equal(retry.data.reset, 2);
    const rootAfter = (await req(`${base}/api/tasks/${root.data.id}`, "GET")).data;
    const childAfter = (await req(`${base}/api/tasks/${child.data.id}`, "GET")).data;
    assert.equal(rootAfter.status, "PENDING");
    assert.equal(rootAfter.error, "");
    assert.equal(rootAfter.cancelled, false);
    assert.equal(childAfter.status, "PENDING");
    assert.equal(childAfter.error, "");
    assert.equal(childAfter.cancelled, false);
    assert.ok(rootAfter.history.some((h: any) => h.type === "retry_reset"));
    assert.ok(childAfter.history.some((h: any) => h.type === "retry_reset"));

    // Completed tasks cannot be retried; active tasks return 409
    const completed = store.createTask({
      title: "Completed",
      status: "PENDING",
      agentId: "agent-builder",
    });
    store.updateTask(completed.id, { status: "ACTIVE" });
    store.updateTask(completed.id, { status: "REVIEW" });
    store.updateTask(completed.id, { status: "COMPLETED" });
    assert.equal((await req(`${base}/api/tasks/${completed.id}/retry`, "POST")).status, 400);

    const active = store.createTask({
      title: "Active",
      status: "ACTIVE",
      agentId: "agent-builder",
    });
    assert.equal((await req(`${base}/api/tasks/${active.id}/retry`, "POST")).status, 409);
  } finally {
    await close(app);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UI: unified Mission Control navigation, views, graph and accessibility assets", () => {
  const html = readFileSync("public/index.html", "utf8");
  const appJs = readFileSync("public/app.js", "utf8");
  const css = readFileSync("public/styles.css", "utf8");

  for (const view of [
    "dashboard",
    "chat",
    "coding",
    "projects",
    "agents",
    "models",
    "memory",
    "integrations",
    "inbox",
    "calendar",
    "settings",
  ]) {
    assert.match(html, new RegExp(`data-view="${view}"`), `nav must include ${view}`);
  }
  for (const label of [
    "Dashboard",
    "Chat",
    "Projects",
    "Agents",
    "Models",
    "Memory",
    "Integrations",
    "Inbox",
    "Calendar",
    "Settings",
  ]) {
    assert.ok(html.includes(label), `nav must label ${label}`);
  }
  assert.equal(/prompt studio/i.test(html), false);

  for (const marker of [
    "function renderModelsView()",
    "function renderIntegrationsView()",
    "function renderCalendarView()",
    "function renderRelationshipGraph()",
    "function relationshipGraphCardHtml()",
    "function integrationRegistryCardHtml(",
    "Unified integration registry",
    "Model registry",
    "Provider registry (endpoints)",
    "Task activity calendar",
    "Relationship map (real stored configuration)",
    "Pending approvals &amp; failures",
    "Verification outcomes",
    "Integration health",
    "Model readiness",
    "Agents &amp; execution status",
    "Active &amp; recent tasks",
    "graphFilter",
    "data-graph-node",
    "data-graph-open",
  ]) {
    assert.ok(appJs.includes(marker), `app.js should include ${marker}`);
  }

  // Every getElementById reference must exist in static HTML or generated template.
  const ids = [...new Set([...appJs.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]))];
  const missing = ids.filter((id) => !html.includes(`id="${id}"`) && !appJs.includes(`id="${id}"`));
  assert.deepEqual(missing, []);

  // Responsive/mobile + reduced-motion + graph styles
  assert.match(css, /@media \(max-width: 820px\)/);
  assert.match(css, /@media \(max-width: 480px\)/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /\.relationship-svg/);
  assert.match(css, /\.graph-node/);
  assert.match(css, /\.nav \{[\s\S]*overflow-y: auto/);
  assert.match(html, /aria-label="ZenAgentic navigation"/);
  assert.match(html, /id="menuBtn"/);
  assert.match(html, /aria-label="Open navigation"/);

  // Graph and models/integrations/calendar use persisted relationships and real data.
  assert.match(appJs, /api\/relationships/);
  assert.match(appJs, /api\/registry/);
  assert.match(appJs, /api\/tasks/);
  assert.match(appJs, /api\/integrations/);
});
