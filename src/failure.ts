import { ProviderError } from "./types.js";

/**
 * Structured failure classification for execution boundaries. Application
 * logic (not model judgement) decides the recovery category from the
 * observable error: HTTP status when present, otherwise explicit message
 * patterns. Unknown stays `unknown` — missing evidence is never promoted
 * to a specific cause, and only `transient_provider` is retryable.
 */
export type FailureClass =
  | "transient_provider"
  | "permission"
  | "capability"
  | "invalid_input"
  | "missing_evidence"
  | "budget"
  | "dependency"
  | "interrupted"
  | "stall"
  | "timeout"
  | "unknown";

const TRANSIENT_MESSAGE =
  /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|socket|network|temporar|timed out|timeout|rate.?limit|too many requests|service unavailable|bad gateway|gateway timeout/i;
const PERMISSION_MESSAGE = /permission|forbidden|unauthorized|not authorised|not authorized|access denied|403\b/;
const CAPABILITY_MESSAGE =
  /not available|not listed|does not support|doesn't support|unsupported|capabilit|model.*unavailable|no compatible|incompatible/i;
const BUDGET_MESSAGE = /spending limit|budget|insufficient (funds|credit)|402\b/;
const DEPENDENCY_MESSAGE = /dependenc|blocked by parent|blocked by dependency/i;
const INTERRUPTED_MESSAGE = /^(task )?cancelled|interrupted by user|user cancelled/i;
const MISSING_EVIDENCE_MESSAGE =
  /no workspace|no valid agent|not configured|missing|no applicable|no linked coding session|not run yet|checks (have )?not run/i;
const INVALID_INPUT_MESSAGE =
  /invalid|unknown (agent|project|task|playbook|integration|session|model|provider|tool)|must be|is required|expected|validation|400\b/i;

export function classifyFailure(err: unknown): FailureClass {
  const status = err instanceof ProviderError ? err.status : null;
  const message = err instanceof Error ? err.message : String(err ?? "");
  if (status === 402 || BUDGET_MESSAGE.test(message)) return "budget";
  if (/stalled: no observable progress/i.test(message)) return "stall";
  if (/task timed out|timed out after/i.test(message)) return "timeout";
  if (INTERRUPTED_MESSAGE.test(message)) return "interrupted";
  if (status === 429 || (status !== null && status >= 500) || TRANSIENT_MESSAGE.test(message)) {
    return "transient_provider";
  }
  if (status === 401 || status === 403 || PERMISSION_MESSAGE.test(message)) return "permission";
  if (DEPENDENCY_MESSAGE.test(message)) return "dependency";
  if (CAPABILITY_MESSAGE.test(message)) return "capability";
  if (MISSING_EVIDENCE_MESSAGE.test(message)) return "missing_evidence";
  if (status === 400 || INVALID_INPUT_MESSAGE.test(message)) return "invalid_input";
  return "unknown";
}

/** Only transient provider failures may be retried automatically (bounded by caller). */
export function isRetryableFailure(err: unknown): boolean {
  return classifyFailure(err) === "transient_provider";
}

/**
 * No-progress window for the execution poll loop: a quarter of the
 * session timeout, clamped to [3s, 120s]. Legitimate waiting
 * (`waiting_approval`) never counts against the window.
 */
export function stallWindowMs(timeoutMs: number): number {
  return Math.min(120_000, Math.max(3_000, Math.floor(timeoutMs / 4)));
}
