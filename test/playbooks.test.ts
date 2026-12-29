import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";
import {
  discoverPlaybooks,
  formatPlaybookContext,
  loadPlaybookContext,
  suggestPlaybook,
} from "../src/playbooks.js";
import { buildDelegatedTaskPrompt } from "../src/orchestrator.js";

/**
 * Private local playbook library checks. All fixtures are disposable temp
 * directories (playbook folder outside the workspace, outside any repo).
 * Suggestion is deterministic — no model call is involved.
 */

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

const BUILD_LOOP = [
  "# ZenAgentic Build Loop",
  "",
  "## Purpose",
  "Turn a ZenAgentic idea into scoped working changes while preserving what works.",
  "",
  "## When to use",
  "Use when asked to build, fix or improve ZenAgentic.",
  "",
  "## Toolbox",
  "- `TOOLBOX.md` — referenced toolbox file",
  "- `src/server.ts` — referenced toolbox file",
  "- `../outside-secret.txt` — traversal attempt must be skipped",
  "- `https://example.com/remote.md` — external reference must be skipped",
  "",
  "BUILD-LOOP-MARKER",
  "",
].join("\n");

const RESEARCH = [
  "# Research Notes Playbook",
  "",
  "## Purpose",
  "Gather sources and summarise evidence for audits and comparisons.",
  "",
  "## When to use",
  "Use when asked to research, compare sources or audit options.",
  "",
  "RESEARCH-ONLY-MARKER",
  "",
].join("\n");

const BUGFIX = [
  "# Bugfix Playbook",
  "",
  "## Purpose",
  "Repair defects and restore correct behaviour after a failure.",
  "",
  "## When to use",
  "Use when asked to fix a bug or repair a defect.",
  "",
].join("\n");

function makeFixtures() {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-playbooks-"));
  const playbookDir = join(dir, "my-playbooks");
  const workspace = join(dir, "workspace");
  mkdirSync(playbookDir, { recursive: true });
  mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(join(playbookDir, "build-loop.md"), BUILD_LOOP);
  writeFileSync(join(playbookDir, "research.md"), RESEARCH);
  writeFileSync(join(playbookDir, "bugfix.md"), BUGFIX);
  writeFileSync(join(workspace, "TOOLBOX.md"), "TOOLBOX-MARKER");
  writeFileSync(join(workspace, "src", "server.ts"), "SERVER-FIXTURE-MARKER");
  writeFileSync(join(workspace, "OTHER.md"), "UNREFERENCED-MARKER");
  writeFileSync(join(dir, "outside-secret.txt"), "OUTSIDE-SECRET-MARKER");
  return { dir, playbookDir, workspace };
}

test("playbooks: discovery exposes title, purpose and trigger only (no content)", () => {
  const { dir, playbookDir } = makeFixtures();
  try {
    const found = discoverPlaybooks(playbookDir);
    assert.deepEqual(found.map((p) => p.id), ["bugfix.md", "research.md", "build-loop.md"]);
    const build = found.find((p) => p.id === "build-loop.md")!;
    assert.equal(build.title, "ZenAgentic Build Loop");
    assert.match(build.purpose, /scoped working changes/);
    assert.match(build.trigger, /build, fix or improve/);
    assert.equal("content" in build, false);
    assert.deepEqual(discoverPlaybooks(join(dir, "missing-dir")), []);
    assert.deepEqual(discoverPlaybooks(""), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbooks: deterministic suggestion — matched, ambiguous and no-match", () => {
  const { dir, playbookDir } = makeFixtures();
  try {
    const all = discoverPlaybooks(playbookDir);
    const matched = suggestPlaybook(all, "Build loop improvement for ZenAgentic: build changes and fix the build loop");
    assert.equal(matched.state, "matched");
    assert.equal(matched.playbookId, "build-loop.md");

    const ambiguous = suggestPlaybook(all, "Research Bugfix");
    assert.equal(ambiguous.state, "ambiguous");
    assert.equal(ambiguous.playbookId, null);
    assert.equal(ambiguous.candidates.length, 2);

    const none = suggestPlaybook(all, "Write a poem about autumn leaves");
    assert.equal(none.state, "none");
    assert.equal(none.playbookId, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbooks: context loading loads only the selected playbook and its referenced toolbox files", () => {
  const { dir, playbookDir, workspace } = makeFixtures();
  try {
    const loaded = loadPlaybookContext({ playbookDir, playbookId: "build-loop.md", workspaceDir: workspace });
    assert.equal(loaded.playbook.title, "ZenAgentic Build Loop");
    assert.match(loaded.content, /BUILD-LOOP-MARKER/);
    assert.deepEqual(loaded.toolboxFiles.map((f) => f.path), ["TOOLBOX.md", "src/server.ts"]);
    assert.match(loaded.toolboxFiles[0]!.content, /TOOLBOX-MARKER/);
    assert.match(loaded.toolboxFiles[1]!.content, /SERVER-FIXTURE-MARKER/);
    assert.ok(loaded.skippedToolboxRefs.includes("../outside-secret.txt"));
    const formatted = formatPlaybookContext(loaded);
    assert.match(formatted, /Selected playbook/);
    assert.equal(formatted.includes("RESEARCH-ONLY-MARKER"), false);
    assert.equal(formatted.includes("UNREFERENCED-MARKER"), false);
    assert.equal(formatted.includes("OUTSIDE-SECRET-MARKER"), false);
    assert.equal(loaded.toolboxFiles.some((f) => f.path.includes("example.com")), false);
    assert.ok(loaded.skippedToolboxRefs.some((r) => r.includes("example.com")));
    assert.throws(
      () => loadPlaybookContext({ playbookDir, playbookId: "../outside-secret.txt", workspaceDir: workspace }),
      /Unknown playbook/,
    );

    // The delegated prompt includes the playbook context only when provided.
    const store = new ConversationStore(":memory:");
    try {
      const agent = store.createAgent({ name: "Builder", role: "builder", memoryAccess: "none" });
      const task = store.createTask({ title: "Build loop improvement", playbookId: "build-loop.md", playbookTitle: "ZenAgentic Build Loop" });
      const base = {
        rootTask: task,
        parentTask: null,
        task,
        agent,
        memories: [],
        effectivePolicy: {},
        workspace,
      };
      const withPlaybook = buildDelegatedTaskPrompt({ ...base, playbookContext: formatted });
      assert.match(withPlaybook, /BUILD-LOOP-MARKER/);
      assert.match(withPlaybook, /TOOLBOX-MARKER/);
      const without = buildDelegatedTaskPrompt(base);
      assert.equal(without.includes("BUILD-LOOP-MARKER"), false);
      assert.equal(without.includes("TOOLBOX-MARKER"), false);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbooks (fixture API): list, suggest, selection, inheritance, validation", async () => {
  const { dir, playbookDir, workspace } = makeFixtures();
  const config = loadConfig({ DATA_DIR: join(dir, "data"), PLAYBOOK_DIR: playbookDir });
  const store = new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const list = await req(base, "GET", "/api/playbooks");
    assert.equal(list.status, 200, list.text);
    assert.equal(list.data.configured, true);
    assert.equal(list.data.playbooks.length, 3);
    const listed = list.data.playbooks.find((p: any) => p.id === "build-loop.md");
    assert.equal(listed.title, "ZenAgentic Build Loop");
    assert.equal("content" in listed, false);

    const suggest = await req(base, "GET", "/api/playbooks/suggest?title=Research%20Bugfix");
    assert.equal(suggest.data.suggestion.state, "ambiguous");
    assert.equal(suggest.data.suggestion.playbookId, null);

    // No explicit choice: nothing is silently selected, but the clear
    // suggestion is reported back on the creation response.
    const unselected = await req(base, "POST", "/api/tasks", {
      title: "Build loop improvement for ZenAgentic",
      description: "Build ZenAgentic changes and fix the build loop",
      workspace,
    });
    assert.equal(unselected.status, 201, unselected.text);
    assert.equal(unselected.data.playbookId, null);
    assert.equal(unselected.data.playbookSuggestion.state, "matched");
    assert.equal(unselected.data.playbookSuggestion.playbookId, "build-loop.md");

    // Explicit selection persists on the task.
    const selected = await req(base, "POST", "/api/tasks", {
      title: "Build loop improvement for ZenAgentic",
      description: "Build ZenAgentic changes and fix the build loop",
      workspace,
      playbookId: "build-loop.md",
    });
    assert.equal(selected.status, 201, selected.text);
    assert.equal(selected.data.playbookId, "build-loop.md");
    assert.equal(selected.data.playbookTitle, "ZenAgentic Build Loop");
    const parentId = selected.data.id as string;
    const fetched = await req(base, "GET", `/api/tasks/${parentId}`);
    assert.equal(fetched.data.playbookId, "build-loop.md");

    // Delegated child inherits the parent's playbook when unstated.
    const child = await req(base, "POST", `/api/tasks/${parentId}/delegate`, { title: "Child step" });
    assert.equal(child.status, 201, child.text);
    assert.equal(child.data.playbookId, "build-loop.md");

    // Unknown and traversal ids are rejected.
    for (const bad of ["../outside-secret.txt", "nope.md", "/etc/passwd"]) {
      const res = await req(base, "POST", "/api/tasks", { title: "Bad playbook", playbookId: bad });
      assert.equal(res.status, 400, `${bad}: ${res.text}`);
      assert.match(res.data.error, /playbook/i);
    }
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbooks: selection persists across a real store close/reopen; unconfigured library rejects selection", async () => {
  const { dir, playbookDir } = makeFixtures();
  const dbPath = join(dir, "zenagentic.db");
  let store = new ConversationStore(dbPath);
  const task = store.createTask({
    title: "Persisted playbook task",
    playbookId: "research.md",
    playbookTitle: "Research Notes Playbook",
  });
  store.close();

  store = new ConversationStore(dbPath);
  const reopened = store.getTask(task.id);
  assert.equal(reopened?.playbookId, "research.md");
  assert.equal(reopened?.playbookTitle, "Research Notes Playbook");
  store.close();

  const config = loadConfig({ DATA_DIR: join(dir, "data2"), PLAYBOOK_DIR: "" });
  const appServer = createApp(config, { store: new ConversationStore(":memory:") });
  const port = await listen(appServer);
  const base = `http://127.0.0.1:${port}`;
  try {
    const list = await req(base, "GET", "/api/playbooks");
    assert.equal(list.data.configured, false);
    assert.deepEqual(list.data.playbooks, []);
    const rejected = await req(base, "POST", "/api/tasks", { title: "Needs a playbook", playbookId: "build-loop.md" });
    assert.equal(rejected.status, 400);
    assert.match(rejected.data.error, /not configured/);
  } finally {
    await close(appServer);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbooks: symlinks escaping playbookDir or workspaceDir are rejected", (t) => {
  const { dir, playbookDir, workspace } = makeFixtures();
  try {
    const outsidePlaybook = join(dir, "outside-playbook.md");
    const outsideSecret = join(dir, "outside-toolbox.txt");
    writeFileSync(outsidePlaybook, "# Outside Playbook\nOUTSIDE-PLAYBOOK-SECRET\n", "utf8");
    writeFileSync(outsideSecret, "OUTSIDE-TOOLBOX-SECRET\n", "utf8");
    const playbookLink = join(playbookDir, "escape.md");
    const toolboxLink = join(workspace, "escape-toolbox.txt");
    try {
      symlinkSync(outsidePlaybook, playbookLink);
      symlinkSync(outsideSecret, toolboxLink);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip("symlink creation not permitted in this environment");
        return;
      }
      throw err;
    }

    // Playbook symlink pointing outside PLAYBOOK_DIR must be refused.
    assert.throws(
      () => loadPlaybookContext({ playbookDir, playbookId: "escape.md", workspaceDir: workspace }),
      /Unknown playbook/,
    );

    // Toolbox symlink pointing outside workspaceDir must be skipped and never read.
    writeFileSync(
      join(playbookDir, "symlink-toolbox.md"),
      "# Symlink Toolbox\n\n## Toolbox\n- `escape-toolbox.txt`\n- `TOOLBOX.md`\n",
      "utf8",
    );
    const loaded = loadPlaybookContext({
      playbookDir,
      playbookId: "symlink-toolbox.md",
      workspaceDir: workspace,
    });
    assert.deepEqual(loaded.toolboxFiles.map((f) => f.path), ["TOOLBOX.md"]);
    assert.ok(loaded.skippedToolboxRefs.includes("escape-toolbox.txt"));
    const formatted = formatPlaybookContext(loaded);
    assert.equal(formatted.includes("OUTSIDE-TOOLBOX-SECRET"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
