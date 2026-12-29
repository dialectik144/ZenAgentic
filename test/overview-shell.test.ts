import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Mission Control shell + Overview regression checks (source-level; no
 * browser is available in this environment, so these guard the markup,
 * routing logic and readiness wiring but do NOT prove rendered layout).
 */
const html = readFileSync("public/index.html", "utf8");
const app = readFileSync("public/app.js", "utf8");
const css = readFileSync("public/styles.css", "utf8");

function navViewsInOrder(): string[] {
  return [...html.matchAll(/data-view="([^"]+)"/g)].map((m) => m[1]!);
}

test("shell: navigation is grouped Workspace then System with every destination reachable exactly once", () => {
  const views = navViewsInOrder();
  assert.deepEqual(views, [
    "dashboard",
    "chat",
    "coding",
    "projects",
    "memory",
    "models",
    "agents",
    "integrations",
    "devices",
    "calendar",
    "inbox",
    "settings",
  ]);
  const workspaceAt = html.indexOf(">Workspace<");
  const systemAt = html.indexOf(">System<");
  assert.ok(workspaceAt > 0 && systemAt > workspaceAt, "Workspace group must precede System group");
  const memoryAt = html.indexOf('data-view="memory"');
  const modelsAt = html.indexOf('data-view="models"');
  assert.ok(memoryAt > workspaceAt && memoryAt < systemAt, "Memory belongs to Workspace");
  assert.ok(modelsAt > systemAt, "Models belongs to System");
  assert.match(html, /data-view="dashboard"[^>]*>\s*<svg[^>]*>[\s\S]*?Overview\s*<\/button>/);
  assert.match(html, /data-view="coding" aria-label="Coding Agent"/);
  assert.match(css, /\.nav-group-label \{/);
  // View keys/titles stay stable for deep links even though labels changed.
  assert.match(app, /dashboard: \{ title: "Overview"/);
  assert.match(app, /coding: \{ title: "Coding Agent"/);
});

test("shell: hash deep links and browser back/forward drive navigation without double-loading", () => {
  assert.match(app, /function viewFromHash\(\)/);
  assert.match(app, /window\.location\.hash/);
  assert.match(app, /window\.history\.pushState\(null, "", target\)/);
  assert.match(app, /window\.addEventListener\("popstate", onHashNavigation\)/);
  assert.match(app, /window\.addEventListener\("hashchange", onHashNavigation\)/);
  assert.match(app, /if \(view !== state\.view\) void navigate\(view, \{ push: false \}\)/);
  assert.match(app, /void navigate\(viewFromHash\(\) \|\| "dashboard", \{ push: false \}\)/);
  assert.match(app, /if \(options\.push !== false\) pushViewHash\(view\)/);
});

test("overview: readiness separates Chat provider from OpenCode runtime using real state", () => {
  assert.match(app, /state\.providerStatuses\[providerStatusKey\(chatProvider\.id, chatRegistryModel\?\.\id\)\]/);
  assert.match(app, /state\.providerStatuses\[chatProvider\.id\]/);
  assert.match(app, /your messages will go to/);
  assert.match(app, /Coding runtime \(OpenCode\)/);
  assert.match(app, /opencodeIntegration\.executionStatus === "available"/);
  // M1: "available" (supported+enabled) alone must not read as Ready; a passed
  // live check (lastState) is required, unchecked shows "Enabled — not checked".
  assert.match(app, /opencodeIntegration\.lastState === "available"/);
  assert.match(app, /codingUnchecked/);
  assert.match(app, /Enabled — not checked/);
  assert.match(app, /opencodeIntegration\.executionMessage/);
  assert.match(app, /Chat providers above are separate/);
});

test("overview: running/waiting reflects active tasks, coding sessions and pending approvals", () => {
  assert.match(app, /Running and waiting for you/);
  assert.match(app, /waitingSessions = codingSessions\.filter\(\(s\) => s\.status === "waiting_approval"\)/);
  assert.match(app, /pendingApprovals > 0/);
  assert.match(app, /Review waiting approvals/);
  assert.match(app, /Nothing is running right now/);
  assert.match(app, /unknownSessions\.length > 0/);
});

test("overview: diagnostics stay available inside collapsed details and no cost is shown without recorded requests", () => {
  assert.match(app, /<details class="advanced overview-details" \$\{state\.overviewDetailsOpen \? "open" : ""\}>/);
  assert.match(app, /state\.overviewDetailsOpen = overviewDetails\.open/);
  assert.match(app, /Details, diagnostics and history/);
  assert.match(app, /id="providerCard"/);
  assert.match(app, /id="providerPanel"/);
  assert.match(app, /relationshipGraphCardHtml\(\)/);
  assert.match(app, /if \(usage\.requests > 0\) \{\s*glanceTiles\.push/);
  assert.match(css, /\.overview-ready-grid \{/);
  assert.match(css, /\.readiness-line \{[^}]*overflow-wrap: anywhere/);
});
