import { RemoteWorker } from "./worker.js";
import type { RemoteWorkerConfig } from "./worker.js";

/**
 * Standalone remote worker process: `npm run worker`.
 *
 * Configuration (environment, on the worker machine only):
 * - ZENAGENTIC_URL        Mission Control base URL (default http://127.0.0.1:3000)
 * - ZENAGENTIC_WORKER_ID  Worker id issued by Mission Control (required)
 * - ZENAGENTIC_WORKER_TOKEN  Per-worker token issued once at registration (required)
 * - WORKER_WORKSPACE_ROOTS   Separated by ; or , — directories for workspace tasks
 * - WORKER_INFERENCE_BASE_URL / WORKER_INFERENCE_MODEL / WORKER_INFERENCE_API_KEY
 *   Optional OpenAI-compatible inference endpoint attached to this worker.
 *
 * The worker must be approved (active) in Mission Control before it can lease
 * tasks. It never runs arbitrary shell commands.
 */

function splitList(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
}

async function main(): Promise<void> {
  const workerId = process.env.ZENAGENTIC_WORKER_ID ?? "";
  const token = process.env.ZENAGENTIC_WORKER_TOKEN ?? "";
  if (!workerId || !token) {
    console.error(
      "ZENAGENTIC_WORKER_ID and ZENAGENTIC_WORKER_TOKEN are required. Create the worker in Mission Control (Devices view) first; the token is shown once.",
    );
    process.exit(2);
  }
  const config: RemoteWorkerConfig = {
    baseUrl: process.env.ZENAGENTIC_URL ?? "http://127.0.0.1:3000",
    workerId,
    token,
    workspaceRoots: splitList(process.env.WORKER_WORKSPACE_ROOTS),
    ...(process.env.WORKER_INFERENCE_BASE_URL
      ? {
          inference: {
            baseUrl: process.env.WORKER_INFERENCE_BASE_URL,
            apiKey: process.env.WORKER_INFERENCE_API_KEY || undefined,
            model: process.env.WORKER_INFERENCE_MODEL || undefined,
          },
        }
      : {}),
  };
  const worker = new RemoteWorker(config);
  const controller = new AbortController();
  const stop = () => {
    console.error("[worker] stopping");
    controller.abort();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.error(
    `[worker] ${workerId} connected to ${config.baseUrl} capabilities=${worker.capabilities.join(",")}`,
  );
  await worker.runLoop(controller.signal);
}

main().catch((err) => {
  console.error(`[worker] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
