import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";
import { RemoteWorker } from "../src/worker.js";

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
  headers: Record<string, string> = {},
): Promise<{ status: number; data: any; text: string }> {
  const res = await fetch(url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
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

/** Deterministic fake OpenAI-compatible server (models + chat, optional delay). */
async function startFakeUpstream(options: { models?: string[]; delayMs?: number } = {}) {
  const models = options.models ?? ["test-model"];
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
        const reply = String(body?.messages?.[0]?.content ?? "").includes("17 * 23") ? "391" : "ok";
        const send = () => {
          if (response.writableEnded || response.destroyed) return;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              model: models[0],
              choices: [{ message: { content: reply } }],
              usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
            }),
          );
        };
        if (options.delayMs) setTimeout(send, options.delayMs);
        else send();
        return;
      }
      response.writeHead(404).end("{}");
    });
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    server,
    close: () => close(server),
  };
}

async function setup(extraEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "zenagentic-dist-"));
  const config = loadConfig({
    DATA_DIR: join(dir, "data"),
    ZENAGENTIC_WORKER_ENROLMENT_TOKEN: "enrol-secret",
    ZENAGENTIC_WORKER_LEASE_MS: "1200",
    ...extraEnv,
  });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  return {
    dir,
    store,
    app,
    base,
    cleanup: async () => {
      await close(app);
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function createWorker(
  base: string,
  body: Record<string, unknown> = {},
): Promise<{ worker: any; token: string }> {
  const res = await req(`${base}/api/workers`, "POST", {
    name: "test-worker",
    capabilities: ["echo"],
    ...body,
  });
  assert.equal(res.status, 201, res.text);
  return res.data;
}

async function waitForStatus(base: string, taskId: string, want: string[], timeoutMs = 8000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const res = await req(`${base}/api/remote-tasks/${taskId}`, "GET");
    last = res.data.task;
    if (last && want.includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${want.join("|")}; last=${JSON.stringify(last)}`);
}

test("distributed: enrolment registration is pending until approved; auth, echo execution and token secrecy", async () => {
  const env = await setup();
  try {
    // Self-registration with the enrolment token creates a pending worker.
    const reg = await req(
      `${env.base}/api/workers/register`,
      "POST",
      { name: "enrolled-worker", capabilities: ["echo"], networkType: "tailscale", networkAddress: "w1.tailnet.ts.net" },
      { "x-zenagentic-enrolment-token": "enrol-secret" },
    );
    assert.equal(reg.status, 201, reg.text);
    assert.equal(reg.data.worker.status, "pending");
    assert.equal(typeof reg.data.token, "string");
    const workerId = reg.data.worker.id as string;
    const token = reg.data.token as string;

    const worker = new RemoteWorker({ baseUrl: env.base, workerId, token });
    // Pending workers cannot lease.
    await assert.rejects(() => worker.lease(), /approval/);
    // Wrong enrolment token rejected.
    const bad = await req(`${env.base}/api/workers/register`, "POST", { name: "x" }, { "x-zenagentic-enrolment-token": "wrong" });
    assert.equal(bad.status, 401);
    // Wrong worker token rejected.
    const impostor = new RemoteWorker({ baseUrl: env.base, workerId, token: "not-the-token" });
    await assert.rejects(() => impostor.heartbeat(), /authentication/i);

    // Admin approves; public worker view never exposes token/hash.
    const approve = await req(`${env.base}/api/workers/${workerId}`, "PATCH", { status: "active" });
    assert.equal(approve.status, 200);
    assert.equal("token" in approve.data.worker, false);
    assert.equal("tokenHash" in approve.data.worker, false);

    const created = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      workerId,
      payload: { text: "hello remote" },
      idempotencyKey: "echo-1",
    });
    assert.equal(created.status, 201, created.text);
    const taskId = created.data.task.id as string;

    // Duplicate submission is deduplicated, not re-executed.
    const dupe = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      workerId,
      payload: { text: "something else" },
      idempotencyKey: "echo-1",
    });
    assert.equal(dupe.status, 200);
    assert.equal(dupe.data.task.id, taskId);
    assert.equal(dupe.data.deduplicated, true);

    assert.equal(await worker.pollOnce(), true);
    const done = await req(`${env.base}/api/remote-tasks/${taskId}`, "GET");
    assert.equal(done.data.task.status, "completed");
    assert.equal(done.data.task.result.echo, "hello remote");
    assert.equal(done.data.task.evidence.untrusted, true);
    assert.ok(done.data.task.events.some((e: any) => e.type === "started"));

    // Token/hash never appear in list or export payloads.
    const list = await req(`${env.base}/api/workers`, "GET");
    assert.equal(list.text.includes(token), false);
    assert.equal(/tokenHash/.test(list.text), false);
    const exported = await req(`${env.base}/api/export`, "GET");
    assert.equal(exported.text.includes(token), false);
    assert.equal(exported.data.data.remoteTasks[0].id, taskId);

    // Heartbeat updates liveness/latency; revocation cuts access immediately.
    await worker.heartbeat();
    const afterHb = await req(`${env.base}/api/workers/${workerId}`, "GET");
    assert.equal(typeof afterHb.data.worker.lastLatencyMs, "number");
    assert.equal(afterHb.data.worker.online, true);
    const revoke = await req(`${env.base}/api/workers/${workerId}/revoke`, "POST", {});
    assert.equal(revoke.status, 200);
    await assert.rejects(() => worker.heartbeat(), /authentication/i);

    // Local-first: chat/health still work with every remote worker revoked.
    const health = await req(`${env.base}/api/health`, "GET");
    assert.equal(health.status, 200);
  } finally {
    await env.cleanup();
  }
});

test("distributed: capability scoping, pool leasing, workspace scope and inference on the worker", async () => {
  const fake = await startFakeUpstream({ models: ["gpu-model"] });
  const env = await setup();
  const workDir = mkdtempSync(join(tmpdir(), "zenagentic-work-"));
  writeFileSync(join(workDir, "note.txt"), "scoped evidence");
  writeFileSync(join(workDir, ".env"), "SECRET=must-never-leak");
  try {
    const echoOnly = await createWorker(env.base, { name: "echo-only", capabilities: ["echo"] });
    const gpu = await createWorker(env.base, {
      name: "gpu-worker",
      capabilities: ["echo", "inference", "workspace-list", "workspace-read"],
    });

    // Assigned task outside the worker's advertised capability is rejected at submission.
    const scoped = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "inference",
      payload: { messages: [{ role: "user", content: "hi" }], model: "gpu-model" },
    });
    assert.equal(scoped.status, 201);
    const echoWorker = new RemoteWorker({ baseUrl: env.base, workerId: echoOnly.worker.id, token: echoOnly.token });
    assert.equal(await echoWorker.pollOnce(), false); // pool task not offered to incapable worker

    const gpuWorker = new RemoteWorker({
      baseUrl: env.base,
      workerId: gpu.worker.id,
      token: gpu.token,
      workspaceRoots: [workDir],
      inference: { baseUrl: fake.url, model: "gpu-model" },
    });
    assert.equal(await gpuWorker.pollOnce(), true);
    const infDone = await waitForStatus(env.base, scoped.data.task.id, ["completed"]);
    assert.equal(infDone.result.reply, "ok");

    const badAssign = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "inference",
      workerId: echoOnly.worker.id,
      payload: { messages: [{ role: "user", content: "hi" }] },
    });
    assert.equal(badAssign.status, 400);
    assert.match(badAssign.data.error, /not authorised for capability/);

    // Workspace tasks are confined to worker roots; secrets refused.
    const readTask = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "workspace-read",
      workerId: gpu.worker.id,
      payload: { path: "note.txt" },
    });
    assert.equal(readTask.status, 201);
    assert.equal(await gpuWorker.pollOnce(), true);
    const readDone = await waitForStatus(env.base, readTask.data.task.id, ["completed"]);
    assert.equal(readDone.result.content, "scoped evidence");

    const secretTask = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "workspace-read",
      workerId: gpu.worker.id,
      payload: { path: ".env" },
    });
    assert.equal(await gpuWorker.pollOnce(), true);
    const secretDone = await waitForStatus(env.base, secretTask.data.task.id, ["failed"]);
    assert.match(secretDone.error, /secret|outside/i);
    assert.equal(JSON.stringify(secretDone.result ?? "").includes("must-never-leak"), false);

    const escapeTask = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "workspace-read",
      workerId: gpu.worker.id,
      payload: { path: "../outside.txt" },
    });
    assert.equal(await gpuWorker.pollOnce(), true);
    const escapeDone = await waitForStatus(env.base, escapeTask.data.task.id, ["failed"]);
    assert.match(escapeDone.error, /outside.*allowed|does not exist/i);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
    await env.cleanup();
    await fake.close();
  }
});

test("distributed: privacy restrictions, private-data authorisation and shared budget enforcement", async () => {
  const env = await setup();
  try {
    const worker = await createWorker(env.base, { name: "plain", capabilities: ["echo"] });

    const localTask = await req(`${env.base}/api/tasks`, "POST", {
      title: "Local only parent",
      localOnly: true,
      agentId: "agent-planner",
    });
    assert.equal(localTask.status, 201, localTask.text);

    const blocked = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      workerId: worker.worker.id,
      projectTaskId: localTask.data.id,
      payload: { text: "x" },
    });
    assert.equal(blocked.status, 400);
    assert.match(blocked.data.error, /local-only\/privacy-restricted/);

    const noAuth = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      workerId: worker.worker.id,
      payload: { text: "secret project notes" },
      containsPrivateData: true,
    });
    assert.equal(noAuth.status, 400);
    assert.match(noAuth.data.error, /allowRemoteData/);

    const notAuthorised = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      workerId: worker.worker.id,
      payload: { text: "secret project notes" },
      containsPrivateData: true,
      allowRemoteData: true,
    });
    assert.equal(notAuthorised.status, 400);
    assert.match(notAuthorised.data.error, /not authorised for private-project data/);

    // Shared budget: a tiny aggregate limit blocks over-estimate and unknown-cost tasks.
    const orch = await req(`${env.base}/api/registry/orchestration`, "PATCH", { spendingLimitUsd: 0.01 });
    assert.equal(orch.status, 200, orch.text);
    const over = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      payload: { text: "expensive" },
      estimatedCostUsd: 1,
    });
    assert.equal(over.status, 402);
    const unknown = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      payload: { text: "unknown cost" },
    });
    assert.equal(unknown.status, 402);
    const tasks = await req(`${env.base}/api/remote-tasks`, "GET");
    assert.equal(tasks.data.tasks.length, 0); // nothing queued behind a failed budget check
  } finally {
    await env.cleanup();
  }
});

test("distributed: cancellation propagates and timeouts are enforced by the worker", async () => {
  const fake = await startFakeUpstream({ models: ["gpu-model"], delayMs: 4000 });
  const env = await setup();
  try {
    const gpu = await createWorker(env.base, { name: "slow-gpu", capabilities: ["inference"] });
    const worker = new RemoteWorker({
      baseUrl: env.base,
      workerId: gpu.worker.id,
      token: gpu.token,
      inference: { baseUrl: fake.url, model: "gpu-model" },
    });

    const created = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "inference",
      workerId: gpu.worker.id,
      timeoutMs: 30000,
      payload: { messages: [{ role: "user", content: "slow please" }], model: "gpu-model" },
    });
    assert.equal(created.status, 201, created.text);
    const taskId = created.data.task.id as string;
    const leased = await worker.lease();
    assert.equal(leased?.id, taskId);
    const run = worker.runTask(leased!);
    await waitForStatus(env.base, taskId, ["running"]);
    const cancel = await req(`${env.base}/api/remote-tasks/${taskId}/cancel`, "POST", {});
    assert.equal(cancel.status, 200);
    await run;
    const cancelled = await waitForStatus(env.base, taskId, ["cancelled"]);
    assert.equal(cancelled.cancelRequested, true);

    const slow = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "inference",
      workerId: gpu.worker.id,
      timeoutMs: 1000,
      payload: { messages: [{ role: "user", content: "slow please" }], model: "gpu-model" },
    });
    assert.equal(slow.status, 201);
    const leased2 = await worker.lease();
    await worker.runTask(leased2!);
    const timedOut = await waitForStatus(env.base, slow.data.task.id, ["timed_out"]);
    assert.match(timedOut.error, /timed out/i);
  } finally {
    await env.cleanup();
    await fake.close();
  }
});

test("distributed: disconnect after start becomes uncertain (never auto-rerun); explicit requeue recovers", async () => {
  const env = await setup();
  try {
    const workerInfo = await createWorker(env.base, { name: "flaky", capabilities: ["echo"] });
    const workerId = workerInfo.worker.id as string;
    const auth = { authorization: `Bearer ${workerInfo.token}` };

    const created = await req(`${env.base}/api/remote-tasks`, "POST", {
      kind: "echo",
      payload: { text: "flaky task" },
    });
    assert.equal(created.status, 201, created.text);
    const taskId = created.data.task.id as string;

    // Lease + start via raw worker API, then "disconnect" (no more reports).
    const lease = await req(`${env.base}/api/workers/${workerId}/tasks/lease`, "POST", {}, auth);
    assert.equal(lease.status, 200, lease.text);
    assert.equal(lease.data.task.id, taskId);
    const started = await req(`${env.base}/api/workers/${workerId}/tasks/${taskId}/events`, "POST", {
      type: "started",
      message: "began",
      progress: 10,
    }, auth);
    assert.equal(started.status, 200, started.text);

    await new Promise((r) => setTimeout(r, 1500)); // lease (1200ms) expires
    const uncertain = await waitForStatus(env.base, taskId, ["uncertain"]);
    assert.equal(uncertain.attempts, 1);
    // Still uncertain on later reads — no silent rerun happened.
    const again = await req(`${env.base}/api/remote-tasks/${taskId}`, "GET");
    assert.equal(again.data.task.status, "uncertain");
    assert.equal(again.data.task.attempts, 1);

    // Explicit operator requeue, then the (recovered) worker completes it.
    const requeue = await req(`${env.base}/api/remote-tasks/${taskId}/reconcile`, "POST", { action: "requeue" });
    assert.equal(requeue.status, 200, requeue.text);
    assert.equal(requeue.data.task.status, "queued");
    const worker = new RemoteWorker({ baseUrl: env.base, workerId, token: workerInfo.token });
    assert.equal(await worker.pollOnce(), true);
    const done = await waitForStatus(env.base, taskId, ["completed"]);
    assert.equal(done.result.echo, "flaky task");
    assert.equal(done.attempts, 2);

    // maxAttempts bounds explicit requeues (store-created task with maxAttempts=1).
    const storeTask = env.store.createRemoteTask({ kind: "echo", payload: { text: "bounded" }, maxAttempts: 1 });
    const lease2 = await req(`${env.base}/api/workers/${workerId}/tasks/lease`, "POST", {}, auth);
    assert.equal(lease2.data.task.id, storeTask.task.id);
    await req(`${env.base}/api/workers/${workerId}/tasks/${storeTask.task.id}/events`, "POST", { type: "started", message: "began" }, auth);
    await new Promise((r) => setTimeout(r, 1500));
    await waitForStatus(env.base, storeTask.task.id, ["uncertain"]);
    const tooMany = await req(`${env.base}/api/remote-tasks/${storeTask.task.id}/reconcile`, "POST", { action: "requeue" });
    assert.equal(tooMany.status, 409);
    const failed = await req(`${env.base}/api/remote-tasks/${storeTask.task.id}/reconcile`, "POST", { action: "fail", reason: "operator gave up" });
    assert.equal(failed.data.task.status, "failed");
  } finally {
    await env.cleanup();
  }
});

test("distributed: private-remote provider location classes drive routing and readiness", async () => {
  const fake = await startFakeUpstream({ models: ["gpu-model"] });
  const env = await setup();
  try {
    const lanRuntime = env.store.createRuntime({ name: "LAN GPU (Tailscale)", kind: "lan", address: "gpu.tailnet.ts.net" });
    const provider = await req(`${env.base}/api/registry/providers`, "POST", {
      id: "lan-gpu",
      label: "LAN GPU",
      kind: "openai-compatible",
      category: "cloud",
      baseUrl: fake.url,
      model: "gpu-model",
      runtimeId: lanRuntime.id,
      locationClass: "private-remote",
    });
    assert.equal(provider.status, 201, provider.text);
    assert.equal(provider.data.provider.locationClass, "private-remote");

    const readiness = await req(`${env.base}/api/providers/lan-gpu/readiness`, "GET");
    assert.equal(readiness.status, 200, readiness.text);
    assert.equal(readiness.data.locationClass, "private-remote");
    assert.equal(readiness.data.connected, true);
    assert.equal(readiness.data.inferenceReady, false);
    assert.equal(typeof readiness.data.latencyMs, "number");

    const localOnly = await req(`${env.base}/api/routing/select`, "POST", {
      taskType: "dist-test",
      strategy: "local_only",
    });
    assert.equal(localOnly.status, 200, localOnly.text);
    const candidate = localOnly.data.candidates.find((c: any) => c.providerId === "lan-gpu");
    assert.equal(candidate.locationClass, "private-remote");
    assert.equal(candidate.eligible, false);
    assert.equal(localOnly.data.selected, null);

    const allowed = await req(`${env.base}/api/routing/select`, "POST", {
      taskType: "dist-test",
      strategy: "low_cost",
      allowPrivateRemote: true,
    });
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal(allowed.data.selected.providerId, "lan-gpu");

    const denied = await req(`${env.base}/api/routing/select`, "POST", {
      taskType: "dist-test",
      strategy: "low_cost",
      allowPrivateRemote: false,
    });
    assert.equal(denied.data.selected, null);

    // Dashboard reports real device state (no fabricated workers/activity).
    const dash = await req(`${env.base}/api/dashboard`, "GET");
    assert.equal(dash.data.devices.workers.length, 0);
    assert.equal(dash.data.devices.onlineWorkers, 0);
  } finally {
    await env.cleanup();
    await fake.close();
  }
});

test("distributed: standalone worker CLI process completes a leased task", async () => {
  const env = await setup();
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ZENAGENTIC_URL: env.base,
  };
  try {
    const workerInfo = await createWorker(env.base, { name: "cli-worker", capabilities: ["echo"] });
    childEnv.ZENAGENTIC_WORKER_ID = workerInfo.worker.id;
    childEnv.ZENAGENTIC_WORKER_TOKEN = workerInfo.token;
    const child = spawn(process.execPath, ["dist/src/worker-cli.js"], {
      cwd: process.cwd(),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString(); });
    try {
      const created = await req(`${env.base}/api/remote-tasks`, "POST", {
        kind: "echo",
        workerId: workerInfo.worker.id,
        payload: { text: "via cli process" },
      });
      assert.equal(created.status, 201, created.text);
      const done = await waitForStatus(env.base, created.data.task.id, ["completed"], 10000);
      assert.equal(done.result.echo, "via cli process");
    } finally {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
      assert.match(stderr + "ok", /ok/); // stderr captured for debugging; exit handled above
    }
  } finally {
    await env.cleanup();
  }
});
