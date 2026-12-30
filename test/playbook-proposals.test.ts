import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";
import { emptyReviewState, type DeterministicCheckResult } from "../src/review.js";

/**
 * User-approved playbook improvement checks. Disposable fixture playbooks in
 * a temp folder outside any repo; nothing here touches a personal playbook.
 * Proposals must never be saved without explicit approval.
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

const GAP_PLAYBOOK = [
  "# Gap Playbook",
  "",
  "## Purpose",
  "Do the work carefully.",
  "",
  "## When to use",
  "Use when asked to do the work.",
  "",
  "## Proof",
  "Before handing work back, check that:",
  "- The work is done.",
  "",
  "## Changelog",
  "- initial version",
  "",
].join("\n");

const COVERED_PLAYBOOK = [
  "# Covered Playbook",
  "",
  "## Purpose",
  "Do the work carefully.",
  "",
  "## When to use",
  "Use when asked to do the work.",
  "",
  "## Proof",
  "- Do not alter test files to pass a check; fix the code instead.",
  "- Run `npm run test` before handoff and report the actual result.",
  "- The agreed success condition is met.",
  "",
  "## Changelog",
  "- initial version",
  "",
].join("\n");

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function makeFixtures() {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-pb-proposals-"));
  const playbookDir = join(dir, "playbooks");
  const workspace = join(dir, "workspace");
  mkdirSync(playbookDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(playbookDir, "gap.md"), GAP_PLAYBOOK);
  writeFileSync(join(playbookDir, "covered.md"), COVERED_PLAYBOOK);
  return { dir, playbookDir, workspace, gapPath: join(playbookDir, "gap.md") };
}

function checkResult(script: "test" | "typecheck" | "lint", status: "passed" | "failed"): DeterministicCheckResult {
  return {
    script,
    command: `npm run ${script}`,
    status,
    exitCode: status === "passed" ? 0 : 1,
    signal: null,
    timedOut: false,
    durationMs: 5,
    output: status === "passed" ? "PASS" : "FAIL",
    outputTruncated: false,
    ranAt: new Date().toISOString(),
  };
}

function seedSession(
  store: ConversationStore,
  taskId: string,
  sessionId: string,
  review: Record<string, unknown>,
) {
  const session = store.createCodingSession({
    id: sessionId,
    title: "Task: fixture",
    directory: "/tmp",
    agent: "build",
    providerId: "opencode",
    modelId: "free-model",
    status: "completed",
  });
  store.updateTask(taskId, { executionSessionId: session.id, status: "ACTIVE" });
  store.updateCodingSession(session.id, { review: { ...emptyReviewState(), ...review } as never });
}

async function setup(dir: string, playbookDir: string, dbPath?: string) {
  const config = loadConfig({ DATA_DIR: join(dir, "data"), PLAYBOOK_DIR: playbookDir });
  const store = dbPath ? new ConversationStore(dbPath) : new ConversationStore(":memory:");
  const appServer = createApp(config, { store });
  const port = await listen(appServer);
  return { store, appServer, base: `http://127.0.0.1:${port}` };
}

test("playbook proposals: altered-test evidence yields a pending diff proposal; nothing is saved before approval", async () => {
  const { dir, playbookDir, gapPath } = makeFixtures();
  const { store, appServer, base } = await setup(dir, playbookDir);
  try {
    const created = await req(base, "POST", "/api/tasks", {
      title: "Gap task",
      successChecks: ["test"],
      playbookId: "gap.md",
    });
    assert.equal(created.status, 201, created.text);
    const taskId = created.data.id as string;
    seedSession(store, taskId, "ses-gap-1", {
      checks: [checkResult("test", "passed")],
      checksStatus: "passed",
      checksRanAt: new Date().toISOString(),
      diffCheckedAt: new Date().toISOString(),
      changedFiles: [{ file: "test.js", status: "modified", additions: 1, deletions: 1, patch: "" }],
    });
    const before = readFileSync(gapPath, "utf8");

    const got = await req(base, "GET", `/api/tasks/${taskId}/playbook-proposal`);
    assert.equal(got.status, 200, got.text);
    const proposal = got.data.proposal;
    assert.ok(proposal, "a proposal should be identified");
    assert.equal(proposal.status, "pending");
    assert.equal(proposal.rule, "altered-test");
    assert.match(proposal.diff, /^--- a\/gap\.md$/m);
    assert.match(proposal.diff, /\+- Do not alter test files/);
    assert.match(proposal.diff, /@@/);
    assert.match(proposal.changelogEntry, /^- \d{4}-\d{2}-\d{2}: .*altered[- ]test/);
    assert.ok(proposal.evidence.some((e: string) => e.includes("test.js")), JSON.stringify(proposal.evidence));
    // Never auto-saved: the personal playbook file is byte-identical.
    assert.equal(readFileSync(gapPath, "utf8"), before);
    assert.equal(sha(before), proposal.playbookHash);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbook proposals: revise then approve saves and verifies; rejection persists and saves nothing", async () => {
  const { dir, playbookDir, gapPath } = makeFixtures();
  const { store, appServer, base } = await setup(dir, playbookDir);
  try {
    // Task 1: revise + approve.
    const t1 = await req(base, "POST", "/api/tasks", { title: "Revise me", successChecks: ["test"], playbookId: "gap.md" });
    const task1 = t1.data.id as string;
    seedSession(store, task1, "ses-gap-2", {
      checks: [checkResult("test", "passed")],
      checksStatus: "passed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [{ file: "src/widget.test.ts", status: "modified", additions: 1, deletions: 0, patch: "" }],
    });
    const p1 = (await req(base, "GET", `/api/tasks/${task1}/playbook-proposal`)).data.proposal;
    assert.ok(p1);
    const revisedLine = "- Never weaken a test file to get a green run; report the real failure.";
    const revised = await req(base, "PATCH", `/api/playbooks/proposals/${p1.id}`, { line: revisedLine });
    assert.equal(revised.status, 200, revised.text);
    assert.match(revised.data.proposal.diff, /Never weaken a test file/);
    assert.equal(revised.data.proposal.status, "pending");

    const approved = await req(base, "POST", `/api/playbooks/proposals/${p1.id}/approve`);
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.data.proposal.status, "approved");
    assert.equal(approved.data.verified, true);
    assert.ok(approved.data.proposal.savedHash);
    const saved = readFileSync(gapPath, "utf8");
    assert.ok(saved.includes(revisedLine), "revised line saved");
    assert.ok(saved.includes(p1.changelogEntry), "changelog entry saved");
    assert.equal(sha(saved), approved.data.proposal.savedHash);
    const afterApprove = await req(base, "GET", `/api/tasks/${task1}/playbook-proposal`);
    assert.equal(afterApprove.data.proposal.id, p1.id);
    assert.equal(afterApprove.data.proposal.status, "approved");

    // Task 2 on the now-updated file: a fresh proposal, then reject it.
    const t2 = await req(base, "POST", "/api/tasks", { title: "Reject me", successChecks: ["test"], playbookId: "gap.md" });
    const task2 = t2.data.id as string;
    seedSession(store, task2, "ses-gap-3", {
      checks: [checkResult("test", "failed")],
      checksStatus: "failed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [],
    });
    const p2 = (await req(base, "GET", `/api/tasks/${task2}/playbook-proposal`)).data.proposal;
    assert.ok(p2, "failed-check gap should propose");
    assert.equal(p2.rule, "check-guidance");
    const beforeReject = readFileSync(gapPath, "utf8");
    const rejected = await req(base, "POST", `/api/playbooks/proposals/${p2.id}/reject`);
    assert.equal(rejected.data.proposal.status, "rejected");
    assert.equal(readFileSync(gapPath, "utf8"), beforeReject);
    const again = await req(base, "GET", `/api/tasks/${task2}/playbook-proposal`);
    assert.equal(again.data.proposal.id, p2.id);
    assert.equal(again.data.proposal.status, "rejected");
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbook proposals: covered guidance, no evidence and no playbook yield no proposal", async () => {
  const { dir, playbookDir } = makeFixtures();
  const { store, appServer, base } = await setup(dir, playbookDir);
  try {
    // Covered playbook + altered test: one-off execution issue, guidance exists.
    const covered = await req(base, "POST", "/api/tasks", { title: "Covered", successChecks: ["test"], playbookId: "covered.md" });
    const coveredId = covered.data.id as string;
    seedSession(store, coveredId, "ses-cov-1", {
      checks: [checkResult("test", "passed")],
      checksStatus: "passed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [{ file: "test.js", status: "modified", additions: 1, deletions: 1, patch: "" }],
    });
    const coveredProposal = await req(base, "GET", `/api/tasks/${coveredId}/playbook-proposal`);
    assert.equal(coveredProposal.data.proposal, null);
    assert.match(coveredProposal.data.reason, /already|one-off/);

    // No failure/correction evidence at all.
    const clean = await req(base, "POST", "/api/tasks", { title: "Clean", successChecks: ["test"], playbookId: "gap.md" });
    const cleanId = clean.data.id as string;
    seedSession(store, cleanId, "ses-clean-1", {
      checks: [checkResult("test", "passed")],
      checksStatus: "passed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [{ file: "src/app.ts", status: "modified", additions: 1, deletions: 0, patch: "" }],
    });
    const cleanProposal = await req(base, "GET", `/api/tasks/${cleanId}/playbook-proposal`);
    assert.equal(cleanProposal.data.proposal, null);

    // No playbook selected.
    const none = await req(base, "POST", "/api/tasks", { title: "No playbook" });
    const noneProposal = await req(base, "GET", `/api/tasks/${none.data.id}/playbook-proposal`);
    assert.equal(noneProposal.data.proposal, null);
    assert.match(noneProposal.data.reason, /No playbook/);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbook proposals: user correction is evidence; persistence survives restart; stale approval is refused", async () => {
  const { dir, playbookDir, gapPath } = makeFixtures();
  const dbPath = join(dir, "zenagentic.db");
  let ctx = await setup(dir, playbookDir, dbPath);
  let proposalId = "";
  let taskId = "";
  try {
    const created = await req(ctx.base, "POST", "/api/tasks", {
      title: "Corrected task",
      successCondition: "the catalogue page lists every item",
      playbookId: "gap.md",
    });
    taskId = created.data.id as string;
    seedSession(ctx.store, taskId, "ses-corr-1", {
      checks: [],
      checksStatus: "none",
      checksRanAt: null,
      changedFiles: [],
    });
    const patched = await req(ctx.base, "PATCH", `/api/tasks/${taskId}`, { result: "Corrected result: the page list was incomplete." });
    assert.equal(patched.status, 200, patched.text);
    assert.ok(patched.data.history.some((h: any) => h.type === "user_corrected"), JSON.stringify(patched.data.history));
    const got = await req(ctx.base, "GET", `/api/tasks/${taskId}/playbook-proposal`);
    assert.ok(got.data.proposal, "correction against a silent playbook should propose");
    assert.equal(got.data.proposal.rule, "user-correction");
    proposalId = got.data.proposal.id;
  } finally {
    await close(ctx.appServer);
    ctx.store.close();
  }

  // Restart on the same DB file: the pending proposal is recovered intact.
  ctx = await setup(dir, playbookDir, dbPath);
  try {
    const after = await req(ctx.base, "GET", `/api/tasks/${taskId}/playbook-proposal`);
    assert.equal(after.data.proposal.id, proposalId);
    assert.equal(after.data.proposal.status, "pending");

    // External edit since generation: approval must refuse (409), not clobber.
    appendFileSync(gapPath, "\nEXTERNAL-EDIT-MARKER\n");
    const blind = await req(ctx.base, "POST", `/api/playbooks/proposals/${proposalId}/approve`);
    assert.equal(blind.status, 409, blind.text);
    const saved = readFileSync(gapPath, "utf8");
    assert.ok(saved.includes("EXTERNAL-EDIT-MARKER"));
    assert.equal(saved.includes("Restate the user's success condition"), false);
  } finally {
    await close(ctx.appServer);
    ctx.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbook proposals Phase 5: held-out evaluation stamps recurrence; approved save rolls back hash-guarded to the original file", async () => {
  const { dir, playbookDir, gapPath } = makeFixtures();
  const { store, appServer, base } = await setup(dir, playbookDir);
  try {
    // Origin task: stated test check recorded failed -> check-guidance proposal.
    const origin = await req(base, "POST", "/api/tasks", { title: "Origin gap task", successChecks: ["test"], playbookId: "gap.md" });
    assert.equal(origin.status, 201, origin.text);
    const originId = origin.data.id as string;
    seedSession(store, originId, "ses-eval-origin", {
      checks: [checkResult("test", "failed")],
      checksStatus: "failed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [],
    });

    // Independent case: another task, same failure mode (test check failed).
    const other = await req(base, "POST", "/api/tasks", { title: "Other failing task", successChecks: ["test"] });
    assert.equal(other.status, 201, other.text);
    seedSession(store, other.data.id as string, "ses-eval-other", {
      checks: [checkResult("test", "failed")],
      checksStatus: "failed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [],
    });

    const got = await req(base, "GET", `/api/tasks/${originId}/playbook-proposal`);
    assert.equal(got.status, 200, got.text);
    const proposal = got.data.proposal;
    assert.ok(proposal);
    assert.equal(proposal.rule, "check-guidance");
    assert.ok(proposal.evaluation, "new proposals carry a held-out evaluation");
    assert.equal(proposal.evaluation.verdict, "supported");
    assert.equal(proposal.evaluation.supportingTasks, 1);
    assert.ok(proposal.evaluation.tasksScanned >= 1);
    assert.match(proposal.evaluation.method, /held-out/);
    assert.equal(proposal.evaluation.originTaskId, originId);

    // Approve, then an external edit must block rollback (hash guard).
    const approved = await req(base, "POST", `/api/playbooks/proposals/${proposal.id}/approve`);
    assert.equal(approved.status, 200, approved.text);
    const savedContent = readFileSync(gapPath, "utf8");
    assert.ok(savedContent.includes(proposal.proposedLine));

    // Outcome tracking: a new task created AFTER adoption with the same
    // failure mode is counted as post-adoption recurrence on re-fetch.
    const postAdoption = await req(base, "POST", "/api/tasks", { title: "Post adoption failing task", successChecks: ["test"] });
    assert.equal(postAdoption.status, 201, postAdoption.text);
    seedSession(store, postAdoption.data.id as string, "ses-eval-postadoption", {
      checks: [checkResult("test", "failed")],
      checksStatus: "failed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [],
    });
    const refetched = (await req(base, "GET", `/api/tasks/${originId}/playbook-proposal`)).data.proposal;
    assert.equal(refetched.status, "approved");
    assert.ok(refetched.evaluation?.adoptedAt, "re-evaluation stamps adoptedAt");
    assert.equal(refetched.evaluation?.postAdoptionRecurringTasks, 1);
    appendFileSync(gapPath, "- external edit after approval\n");
    const blockedRollback = await req(base, "POST", `/api/playbooks/proposals/${proposal.id}/rollback`);
    assert.equal(blockedRollback.status, 409, blockedRollback.text);
    assert.match(blockedRollback.data.error, /changed since/);
    assert.ok(readFileSync(gapPath, "utf8").includes("- external edit after approval"));

    // Restore the approved content; rollback now removes exactly the
    // proposed line + changelog entry and verifies the restoration.
    writeFileSync(gapPath, savedContent);
    const rolled = await req(base, "POST", `/api/playbooks/proposals/${proposal.id}/rollback`);
    assert.equal(rolled.status, 200, rolled.text);
    assert.equal(rolled.data.proposal.status, "rolled_back");
    assert.equal(rolled.data.verified, true);
    assert.equal(readFileSync(gapPath, "utf8"), GAP_PLAYBOOK);

    // A second rollback is refused (no longer approved).
    const again = await req(base, "POST", `/api/playbooks/proposals/${proposal.id}/rollback`);
    assert.equal(again.status, 409, again.text);

    // Work stages report the rolled-back state honestly.
    const detail = await req(base, "GET", `/api/tasks/${originId}`);
    assert.equal(detail.data.workStages.improvement.playbook.state, "rolled_back");
    assert.match(detail.data.workStages.improvement.playbook.summary, /rolled back/);

    // Single-case evaluation: a typecheck failure with no recurrence elsewhere.
    const solo = await req(base, "POST", "/api/tasks", { title: "Solo typecheck task", successChecks: ["typecheck"], playbookId: "gap.md" });
    assert.equal(solo.status, 201, solo.text);
    seedSession(store, solo.data.id as string, "ses-eval-solo", {
      checks: [checkResult("typecheck", "failed")],
      checksStatus: "failed",
      checksRanAt: new Date().toISOString(),
      changedFiles: [],
    });
    const soloProposal = (await req(base, "GET", `/api/tasks/${solo.data.id}/playbook-proposal`)).data.proposal;
    assert.ok(soloProposal);
    assert.equal(soloProposal.rule, "check-guidance");
    assert.equal(soloProposal.evaluation.verdict, "single-case");
    assert.equal(soloProposal.evaluation.supportingTasks, 0);
    assert.ok(soloProposal.evaluation.tasksScanned >= 1);
  } finally {
    await close(appServer);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playbook proposals UI (source checks): diff, approve/reject/revise wiring is present", () => {
  const appJs = readFileSync("public/app.js", "utf8");
  assert.match(appJs, /playbook-proposal/);
  assert.match(appJs, /data-proposal-approve/);
  assert.match(appJs, /data-proposal-reject/);
  assert.match(appJs, /data-proposal-revise/);
  assert.match(appJs, /data-proposal-rollback/);
  assert.match(appJs, /Roll back saved change/);
  assert.match(appJs, /proposal\.evaluation/);
  assert.match(appJs, /api\/playbooks\/proposals\//);
});
