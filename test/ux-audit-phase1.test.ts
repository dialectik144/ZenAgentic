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
 * Phase-1 regression checks for the UX master audit reconciliation.
 * Source-level assertions only (no headless browser in this environment):
 * they guard the fixed markup/CSS/logic from regressing but do NOT prove
 * rendered layout at any viewport.
 */
const app = readFileSync("public/app.js", "utf8");
const css = readFileSync("public/styles.css", "utf8");
const indexHtml = readFileSync("public/index.html", "utf8");

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

test("ux-audit phase1: Settings advanced section keeps its open state and preview updates in place", () => {
  assert.match(app, /settingsAdvancedOpen: false/);
  assert.match(app, /<details class="advanced" \$\{state\.settingsAdvancedOpen \? "open" : ""\}>/);
  assert.match(app, /advancedDetails\.addEventListener\("toggle"/);
  assert.match(app, /state\.settingsAdvancedOpen = advancedDetails\.open/);
  // Preview route must update only the result wrapper, not re-render Settings.
  assert.match(app, /id="routingPreviewWrap"/);
  assert.match(app, /previewWrap\.innerHTML = routingPreviewHtml\(state\.routingPreview\)/);
});

test("ux-audit phase1: relationship map navigates Tools to Settings and includes workers, remote tasks and verification policies", () => {
  assert.match(app, /tool: "settings"/);
  assert.match(app, /worker: "devices"/);
  assert.match(app, /remote_task: "devices"/);
  assert.match(app, /verification_policy: "settings"/);
  assert.match(app, /add\("worker", nodes\.workers/);
  assert.match(app, /add\("remote_task", nodes\.remoteTasks/);
  assert.match(app, /add\("verification_policy", nodes\.verificationPolicies/);
  assert.match(app, /category === "tool" \|\| category === "verification_policy"/);
  assert.match(css, /\.graph-node\.graph-worker rect/);
  assert.match(css, /\.graph-node\.graph-remote_task rect/);
  assert.match(css, /\.graph-node\.graph-verification_policy rect/);
});

test("ux-audit phase1: relationships API returns verification policy nodes and only links existing policies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-uxphase1-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const policy = store.createVerificationPolicy({ name: "Phase1 policy", enabled: true });
  store.createAgent({
    name: "Phase1 Agent",
    role: "builder",
    verificationPolicyId: policy.id,
  });
  store.createAgent({
    name: "Dangling Policy Agent",
    role: "builder",
    verificationPolicyId: "missing-policy-id",
  });
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const res = await fetch(`${base}/api/relationships`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      nodes: {
        workers?: Array<{ id: string }>;
        remoteTasks?: Array<{ id: string }>;
        verificationPolicies?: Array<{ id: string; name: string }>;
      };
      links: Array<{ from: string; to: string; type: string }>;
    };
    assert.ok(Array.isArray(data.nodes.workers));
    assert.ok(Array.isArray(data.nodes.remoteTasks));
    assert.ok(Array.isArray(data.nodes.verificationPolicies));
    assert.ok(data.nodes.verificationPolicies!.some((p) => p.id === policy.id && p.name === "Phase1 policy"));
    assert.ok(
      data.links.some((l) => l.type === "verified_by" && l.to === `verification_policy:${policy.id}`),
      "expected verified_by link to the existing policy",
    );
    assert.equal(
      data.links.some((l) => l.to === "verification_policy:missing-policy-id"),
      false,
      "dangling verification policy link must not be emitted",
    );
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ux-audit phase1: primary UI surfaces no longer render raw JSON objects", () => {
  assert.equal(app.includes("JSON.stringify(dash.devices?.remoteTaskCounts"), false);
  assert.equal(app.includes("declared: ${esc(JSON.stringify(m.capabilities"), false);
  assert.equal(app.includes("verified: ${esc(JSON.stringify(m.verifiedCapabilities"), false);
  assert.equal(app.includes("config: ${esc(JSON.stringify(t.config))}"), false);
  assert.equal(app.includes("requirements: ${esc(JSON.stringify(r.requirements"), false);
  assert.equal(app.includes("JSON.stringify(w.resources"), false);
  assert.match(app, /remoteTaskCountsSummary\(dash\.devices\?\.remoteTaskCounts\)/);
  assert.match(app, /formatObjectSummary\(w\.resources, "Not reported"\)/);
  assert.match(app, /capabilitySpanHtml\("declared", m\.capabilities\)/);
  assert.match(app, /formatObjectSummary\(t\.config, "none"\)/);
  assert.match(app, /formatObjectSummary\(r\.requirements, "none"\)/);
});

test("ux-audit phase1: Devices inputs are typed/field-wrapped and status pills have semantic colors", () => {
  assert.match(app, /<div class="field"><label for="dwName">Name<\/label><input id="dwName" type="text"/);
  assert.match(app, /<label for="dwNetworkAddress">Network address/);
  assert.match(app, /<input id="dwNetworkAddress" type="text"/);
  assert.match(app, /<label for="rtIdem">Idempotency key<\/label><input id="rtIdem" type="text"/);
  assert.match(css, /\.pill\.ok \{[^}]*color: var\(--ok\)/);
  assert.match(css, /\.pill\.bad \{[^}]*color: var\(--danger\)/);
  assert.match(css, /\.pill\.warn \{[^}]*color: var\(--warn\)/);
});

test("ux-audit phase1: copy and shell polish (no duplicated OpenCode sentence, honest Agents hint, favicon, mobile status, compact cost)", () => {
  assert.match(app, /rawNotFoundMessage\.startsWith\("OpenCode service not found\."\)/);
  assert.match(app, /notFoundTrail/);
  assert.equal(app.includes("live OpenCode connection is shown in the Model source card"), false);
  assert.equal(app.includes("available (idle)"), false);
  assert.match(app, /configured \(idle\)/);
  assert.match(app, /does not mean OpenCode is reachable/);
  assert.match(indexHtml, /<link rel="icon" href="data:image\/svg\+xml,/);
  const media480Start = css.indexOf("@media (max-width: 480px)");
  assert.ok(media480Start > 0);
  const media480 = css.slice(media480Start);
  assert.match(media480, /\.topbar-actions \{\s*display: flex;/);
  assert.equal(/\.topbar-actions \{[^}]*display: none/.test(media480), false);
  assert.match(app, /usage\.requests === 0 \? "—" : formatCost\(usage\)/);
  assert.match(css, /\.stat-value\.compact \{[^}]*font-size: 1\.05rem/);
});

test("ux-audit phase1: form grids align to the top with wider columns (no ragged end alignment)", () => {
  assert.match(css, /\.form-grid \{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(240px, 1fr\)\);[^}]*align-items: start;/);
  assert.match(css, /\.two-col \{[^}]*align-items: start;/);
  assert.match(css, /\.chat-toolbar select \{[^}]*min-width: 0;/);
});
