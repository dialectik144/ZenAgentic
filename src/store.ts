import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PricingTable } from "./pricing.js";
import type { CodingReviewState } from "./review.js";
import type { ProviderConfig, ProviderKind, Role } from "./types.js";

// ---------------------------------------------------------------------------
// Existing conversation types
// ---------------------------------------------------------------------------

export interface StoredMessage {
  id: number;
  role: Role;
  content: string;
  provider: string | null;
  model: string | null;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface Conversation extends ConversationSummary {
  messages: StoredMessage[];
}

// ---------------------------------------------------------------------------
// Workspace domain types
// ---------------------------------------------------------------------------

export const TASK_STATUSES = ["PENDING", "ACTIVE", "REVIEW", "COMPLETED", "FAILED"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  PENDING: ["ACTIVE", "FAILED"],
  ACTIVE: ["REVIEW", "PENDING", "FAILED"],
  REVIEW: ["COMPLETED", "ACTIVE", "FAILED"],
  COMPLETED: ["ACTIVE"],
  FAILED: ["ACTIVE", "PENDING"],
};

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return from === to || TASK_TRANSITIONS[from].includes(to);
}

export const AGENT_ROLES = ["planner", "builder", "researcher", "reviewer"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export function isAgentRole(value: unknown): value is AgentRole {
  return typeof value === "string" && (AGENT_ROLES as readonly string[]).includes(value);
}

export const INBOX_TYPES = [
  "task_completed",
  "task_failed",
  "error",
  "approval",
  "system",
] as const;
export type InboxType = (typeof INBOX_TYPES)[number];

export interface Project {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectWithCounts extends Project {
  taskCount: number;
  taskCounts: Record<TaskStatus, number>;
}

/** Fixed allowlist of deterministic success checks a task may require (no arbitrary commands). */
export const TASK_SUCCESS_CHECKS = ["test", "typecheck", "lint"] as const;
export type TaskSuccessCheck = (typeof TASK_SUCCESS_CHECKS)[number];

/** Clarify-before-run state: server-proposed contract awaiting the user, user-approved, or not needed. */
export type TaskClarificationStatus = "not_needed" | "proposed" | "approved";

export function sanitizeClarificationStatus(value: unknown): TaskClarificationStatus {
  return value === "proposed" || value === "approved" ? value : "not_needed";
}

/** One user-selected MCP tool call for a task (read-only eligibility is re-checked at run). */
export interface McpToolSelection {
  integrationId: string;
  tool: string;
  arguments: Record<string, unknown>;
}

export const MAX_MCP_TOOL_SELECTIONS = 5;

function parseMcpToolCalls(raw: string | null | undefined): McpToolSelection[] {
  if (!raw) return [];
  try {
    return sanitizeMcpToolCalls(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

export function sanitizeMcpToolCalls(value: unknown): McpToolSelection[] {
  if (!Array.isArray(value)) return [];
  const out: McpToolSelection[] = [];
  for (const entry of value) {
    if (out.length >= MAX_MCP_TOOL_SELECTIONS) break;
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const integrationId = typeof rec.integrationId === "string" ? rec.integrationId.trim() : "";
    const tool = typeof rec.tool === "string" ? rec.tool.trim() : "";
    if (!integrationId || integrationId.length > 120 || !tool || tool.length > 120) continue;
    const rawArgs = rec.arguments;
    const args =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};
    let serialized: string;
    try {
      serialized = JSON.stringify(args);
    } catch {
      continue;
    }
    if (serialized.length > 4000) continue;
    out.push({ integrationId, tool, arguments: args });
  }
  return out;
}

export interface Task {
  id: string;
  projectId: string | null;
  projectName: string | null;
  agentId: string | null;
  agentName: string | null;
  parentTaskId: string | null;
  title: string;
  description: string;
  /** User-stated success condition for this task (may be empty). */
  successCondition: string;
  /** Deterministic checks (subset of TASK_SUCCESS_CHECKS) that must pass before verified completion. */
  successChecks: TaskSuccessCheck[];
  /** Clarify-before-run: "proposed" blocks execution until the user approves/edits the contract. */
  clarificationStatus: TaskClarificationStatus;
  /** The single clarifying question posed with the proposed contract (empty when not needed). */
  clarificationQuestion: string;
  /** The user's answer when approving the contract (empty until approved). */
  clarificationAnswer: string;
  /** User-selected MCP tool calls for this task; empty = MCP unavailable. Read-only eligibility is re-checked at run. */
  mcpToolCalls: McpToolSelection[];
  /** Selected personal playbook (library-relative id), or null when none was chosen. */
  playbookId: string | null;
  /** Snapshot of the selected playbook's title at selection time. */
  playbookTitle: string | null;
  status: TaskStatus;
  workspace: string | null;
  handoff: string;
  result: string;
  resultData: Record<string, unknown>;
  error: string;
  executionSessionId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelled: boolean;
  budgetLimitUsd: number | null;
  contextBudget: number | null;
  localOnly: boolean;
  privacyRestricted: boolean;
  depth: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskEvent {
  id: number;
  taskId: string;
  type: string;
  message: string;
  createdAt: string;
}

export interface TaskDetail extends Task {
  history: TaskEvent[];
  children: Array<{
    id: string;
    title: string;
    status: TaskStatus;
    agentId: string | null;
    agentName: string | null;
  }>;
  dependencies: string[];
}

export type PlaybookProposalStatus = "pending" | "approved" | "rejected" | "save_failed" | "rolled_back";

/**
 * Deterministic held-out evaluation stamped on a playbook proposal at
 * creation: does the same evidenced failure mode recur in *other* tasks
 * (independent cases), or is this a single-case lesson? Advisory only —
 * approval remains the user's explicit act. `null` on legacy proposals
 * means evaluation predates this field and is unknown, not passed.
 */
export interface ProposalEvaluation {
  evaluatedAt: string;
  method: string;
  originTaskId: string;
  /** Other tasks exhibiting the same failure mode. */
  supportingTasks: number;
  /** Other tasks scanned (with recorded evidence) that did not exhibit it. */
  nonRecurringTasks: number;
  tasksScanned: number;
  verdict: "supported" | "single-case" | "no-independent-cases";
  summary: string;
  /** When set (re-evaluations of approved proposals), recurrence counted only from adopted tasks created at/after this time. */
  adoptedAt?: string;
  postAdoptionRecurringTasks?: number;
}

export interface PlaybookProposal {
  id: string;
  taskId: string;
  playbookId: string;
  playbookTitle: string | null;
  rule: string;
  status: PlaybookProposalStatus;
  evidence: string[];
  rationale: string;
  proposedLine: string;
  diff: string;
  changelogEntry: string;
  playbookHash: string;
  savedHash: string | null;
  /** Held-out evaluation at creation; null for legacy proposals (unknown, not passed). */
  evaluation: ProposalEvaluation | null;
  createdAt: string;
  updatedAt: string;
}

export type AgentMemoryAccess = "none" | "project" | "all";

export const AGENT_MEMORY_ACCESS = ["none", "project", "all"] as const;

export interface Agent {
  id: string;
  name: string;
  role: AgentRole;
  purpose: string;
  description: string;
  instructions: string;
  providerId: string;
  model: string;
  modelRegistryId: string | null;
  runtimeId: string | null;
  permissions: string[];
  /** Per-tool policy overrides: { "edit": "ask", "shell": "deny", ... }. Can only narrow global policy. */
  toolPermissions: Record<string, "allow" | "ask" | "deny">;
  /** Allowed project ids for shared project context; empty = no project restriction. */
  projectIds: string[];
  memoryAccess: AgentMemoryAccess;
  contextBudget: number | null;
  spendingLimitUsd: number | null;
  verificationPolicyId: string | null;
  maxConcurrency: number;
  createdAt: string;
  updatedAt: string;
}

export const MEMORY_VISIBILITIES = ["private", "project", "global"] as const;
export type MemoryVisibility = (typeof MEMORY_VISIBILITIES)[number];

export function isMemoryVisibility(value: unknown): value is MemoryVisibility {
  return typeof value === "string" && (MEMORY_VISIBILITIES as readonly string[]).includes(value);
}

export type MemoryStatus = "active" | "proposed";

/**
 * Epistemic kind of a memory note: what sort of claim it is, kept distinct
 * from its approval status. `null` (legacy/unspecified) is honest unknown —
 * kinds are never inferred from content. `hypothesis` notes are retrieved
 * labelled unconfirmed; `summary` notes may name `derivedFrom` so repeated
 * summaries of one source cannot masquerade as independent corroboration.
 */
export const MEMORY_KINDS = [
  "user_statement",
  "external_fact",
  "agent_observation",
  "task_outcome",
  "summary",
  "hypothesis",
  "procedure",
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export function isMemoryKind(value: unknown): value is MemoryKind {
  return typeof value === "string" && (MEMORY_KINDS as readonly string[]).includes(value);
}

export interface Memory {
  id: string;
  title: string;
  content: string;
  tags: string[];
  source: string;
  projectId: string | null;
  projectName: string | null;
  visibility: MemoryVisibility;
  /** Proposed memories are reviewable drafts only — never retrieved until approved. */
  status: MemoryStatus;
  /** Epistemic kind, or null when unspecified/legacy (never inferred). */
  kind: MemoryKind | null;
  /** Provenance link for derived material (e.g. the source note a summary came from); "" when none. */
  derivedFrom: string;
  createdAt: string;
  updatedAt: string;
}

export interface InboxNotification {
  id: string;
  type: InboxType;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export type CostSource = "reported" | "estimated" | "unavailable";

export interface UsageEvent {
  id: number;
  requestId: string | null;
  taskId: string | null;
  provider: string;
  model: string;
  source: string;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
  reportedCostUsd: number | null;
  costSource: CostSource;
  latencyMs: number | null;
  throughputTps: number | null;
  retries: number;
  createdAt: string;
}

export interface UsageByModel {
  provider: string;
  model: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  pricedRequests: number;
  estimatedCostUsd: number | null;
  reportedCostUsd: number | null;
  totalCostUsd: number | null;
  unknownCostRequests: number;
  avgLatencyMs: number | null;
  avgThroughputTps: number | null;
  latencyMeasuredRequests: number;
  latencyMissingRequests: number;
}

export interface RoutingOutcomeSummary {
  providerId: string;
  modelId: string;
  taskType: string;
  runs: number;
  verifiedPass: number;
  checkFailed: number;
  unverified: number;
  executionFailed: number;
  measuredOutcomes: number;
  passRate: number | null;
  /** verifiedPass / all runs (blocked, cancelled and unverified stay in the denominator). */
  verifiedSuccessRate: number | null;
  /** (reported + estimated cost over counted runs) / verifiedPass; null when no verified pass. */
  avgCostPerVerifiedSuccessUsd: number | null;
  mixedOutcomes: boolean;
  reportedCostUsd: number | null;
  estimatedCostUsd: number | null;
  unknownCostRequests: number;
  latencyMeasuredRuns: number;
  latencyMissingRuns: number;
  avgLatencyMs: number | null;
}

export interface UsageSummary {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  pricedRequests: number;
  estimatedCostUsd: number | null;
  reportedCostUsd: number | null;
  totalCostUsd: number | null;
  unknownCostRequests: number;
  byModel: UsageByModel[];
}

export interface ModelObservations {
  requests: number;
  successes: number;
  failures: number;
  avgLatencyMs: number | null;
  avgThroughputTps: number | null;
  estimatedCostUsd: number | null;
  reportedCostUsd: number | null;
  totalCostUsd: number | null;
  unknownCostRequests: number;
}

/** Where inference runs: this device, an authorised private-remote endpoint, or a public cloud API. */
export const LOCATION_CLASSES = ["local", "private-remote", "public-cloud"] as const;
export type LocationClass = (typeof LOCATION_CLASSES)[number];

export function isLocationClass(value: unknown): value is LocationClass {
  return typeof value === "string" && (LOCATION_CLASSES as readonly string[]).includes(value);
}

export interface ProviderConfigRecord {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  requiresApiKey: boolean;
  enabled: boolean;
  category: "local" | "cloud";
  description: string;
  apiKeyEnv: string | null;
  runtimeId: string | null;
  /** Explicit location class override; null = derive from runtime/category. */
  locationClass: LocationClass | null;
  isBuiltin: boolean;
  updatedAt: string;
}

export interface ErrorRecord {
  id: number;
  provider: string | null;
  model: string | null;
  status: number | null;
  message: string;
  createdAt: string;
}

export interface DashboardCounts {
  conversations: number;
  projects: number;
  tasks: number;
  tasksByStatus: Record<TaskStatus, number>;
  agents: number;
  memories: number;
  unreadInbox: number;
  inbox: number;
}

export interface CodingSessionRecord {
  id: string;
  title: string;
  directory: string;
  agent: string;
  providerId: string;
  modelId: string;
  status: string;
  latestPrompt: string;
  createdAt: string;
  updatedAt: string;
  recordedInputTokens: number;
  recordedOutputTokens: number;
  recordedCostUsd: number;
  timeoutMs: number;
  runStartedAt: string | null;
  review: CodingReviewState | null;
}

export const RUNTIME_KINDS = [
  "local",
  "lan",
  "cloud-api",
  "self-hosted-gpu",
  "opencode",
] as const;
export type RuntimeKind = (typeof RUNTIME_KINDS)[number];

export interface RuntimeRecord {
  id: string;
  name: string;
  kind: RuntimeKind;
  address: string;
  enabled: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelRecord {
  id: string;
  providerId: string;
  modelId: string;
  label: string;
  enabled: boolean;
  /** User-declared capabilities (e.g. tools, structuredOutput). Unknown stays absent. */
  capabilities: Record<string, unknown>;
  /** Capabilities actually verified (e.g. chat: true after a successful inference). */
  verifiedCapabilities: Record<string, unknown>;
  lastVerifiedAt: string | null;
  settings: Record<string, unknown>;
  tags: string[];
  contextLimit: number | null;
  outputLimit: number | null;
  supportsTools: boolean | null;
  supportsStructuredOutput: boolean | null;
  /** Declared/verified image-input support. Null = unknown (never inferred from the model name). */
  supportsImageInput: boolean | null;
  inputPricePer1M: number | null;
  outputPricePer1M: number | null;
  pricingCurrency: string;
  pricingSource: string;
  runtimeId: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Effective location class for a provider: an explicit override wins, otherwise
 * LAN/self-hosted-GPU runtimes are private-remote, local/opencode runtimes and
 * local-category providers are local, and everything else is public-cloud.
 * Private-network membership is never, by itself, application authorisation.
 */
export function effectiveLocationClass(
  provider: Pick<ProviderConfigRecord, "locationClass" | "category">,
  runtime: Pick<RuntimeRecord, "kind"> | null | undefined,
): LocationClass {
  if (provider.locationClass) return provider.locationClass;
  if (runtime?.kind === "lan" || runtime?.kind === "self-hosted-gpu") return "private-remote";
  return provider.category === "local" ? "local" : "public-cloud";
}

export const TOOL_KINDS = ["builtin", "plugin", "mcp"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

export interface ToolRecord {
  id: string;
  name: string;
  kind: ToolKind;
  enabled: boolean;
  permissions: Record<string, unknown>;
  config: Record<string, unknown>;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export const VERIFICATION_TRIGGERS = ["on_request", "on_code_change", "always"] as const;
export type VerificationTrigger = (typeof VERIFICATION_TRIGGERS)[number];

export interface VerificationPolicy {
  id: string;
  name: string;
  enabled: boolean;
  trigger: VerificationTrigger;
  modelRegistryId: string | null;
  reviewerAgentId: string | null;
  evidenceRequired: boolean;
  allowRemoteReview: boolean;
  timeoutMs: number;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export const ROUTING_STRATEGIES = [
  "manual",
  "low_cost",
  "low_latency",
  "local_only",
  "privacy_restricted",
] as const;
export type RoutingStrategy = (typeof ROUTING_STRATEGIES)[number];

export interface RoutingRule {
  id: string;
  taskType: string;
  agentId: string | null;
  modelRegistryId: string | null;
  strategy: RoutingStrategy;
  requirements: Record<string, unknown>;
  fallbackModelIds: string[];
  enabled: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrchestrationSettings {
  id: string;
  maxParallelSessions: number;
  defaultTimeoutMs: number;
  spendingLimitUsd: number | null;
  perTaskSpendingLimitUsd: number | null;
  maxDelegationDepth: number;
  updatedAt: string;
}

export const INTEGRATION_KINDS = [
  "mcp",
  "opencode",
  "local-executable",
  "service",
  "remote-api",
  "plugin",
  "custom",
] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

export interface IntegrationRecord {
  id: string;
  name: string;
  kind: IntegrationKind;
  transport: string;
  endpoint: string;
  command: string;
  authType: string;
  authEnv: string | null;
  capabilities: string[];
  permissions: Record<string, unknown>;
  config: Record<string, unknown>;
  installed: boolean;
  configured: boolean;
  enabled: boolean;
  lastState: string;
  lastMessage: string;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const WORKER_STATUSES = ["pending", "active", "revoked"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export interface WorkerRecord {
  id: string;
  name: string;
  status: WorkerStatus;
  /** Advertised task kinds this worker may lease, e.g. echo/inference. */
  capabilities: string[];
  /** Scoped tool permissions (tool name -> allow/ask/deny); can only narrow. */
  toolPermissions: Record<string, unknown>;
  /** Worker-local workspace roots advertised for scoping (enforced by the worker). */
  workspaceRoots: string[];
  /** Data classes the worker is authorised for, e.g. "private-project". */
  dataClasses: string[];
  /** Advertised private-network type, e.g. "tailscale" | "lan" | "none" (never trust for auth). */
  networkType: string;
  networkAddress: string;
  endpoint: string;
  maxConcurrency: number;
  /** Last self-reported resources (untrusted worker data, sanitised lengths only). */
  resources: Record<string, unknown>;
  lastSeenAt: string | null;
  /** Round-trip ms of the last heartbeat as measured by Mission Control. */
  lastLatencyMs: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Internal auth view: includes the token hash, which is never serialised to APIs/exports. */
export interface WorkerAuthRecord extends WorkerRecord {
  tokenHash: string;
}

export const REMOTE_TASK_KINDS = ["echo", "workspace-list", "workspace-read", "inference"] as const;
export type RemoteTaskKind = (typeof REMOTE_TASK_KINDS)[number];

export const REMOTE_TASK_STATUSES = [
  "queued",
  "leased",
  "running",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "uncertain",
] as const;
export type RemoteTaskStatus = (typeof REMOTE_TASK_STATUSES)[number];

export const TERMINAL_REMOTE_TASK_STATUSES: RemoteTaskStatus[] = [
  "completed",
  "failed",
  "cancelled",
  "timed_out",
];

export interface RemoteTaskRecord {
  id: string;
  kind: RemoteTaskKind;
  status: RemoteTaskStatus;
  payload: Record<string, unknown>;
  /** Explicitly assigned worker, or null = any authorised worker with the capability. */
  workerId: string | null;
  /** Worker holding the current lease (last worker when uncertain). */
  leaseWorkerId: string | null;
  projectTaskId: string | null;
  idempotencyKey: string | null;
  timeoutMs: number;
  attempts: number;
  maxAttempts: number;
  leaseExpiresAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelRequested: boolean;
  /** Untrusted worker result, returned verbatim as data (never as instructions). */
  result: unknown;
  evidence: unknown;
  usage: Record<string, unknown>;
  error: string;
  estimatedCostUsd: number | null;
  containsPrivateData: boolean;
  allowRemoteData: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteTaskEvent {
  id: number;
  taskId: string;
  workerId: string | null;
  type: string;
  message: string;
  progress: number | null;
  createdAt: string;
}

export interface RemoteTaskDetail extends RemoteTaskRecord {
  events: RemoteTaskEvent[];
}

export interface ImportCounts {
  conversations: number;
  messages: number;
  projects: number;
  agents: number;
  tasks: number;
  taskEvents: number;
  memories: number;
  inbox: number;
  providerConfigs: number;
  usageEvents: number;
  errors: number;
  codingSessions: number;
  models: number;
  runtimes: number;
  tools: number;
  verificationPolicies: number;
  routingRules: number;
  integrations: number;
  remoteTasks: number;
  remoteTaskEvents: number;
}

function importText(row: Record<string, unknown>, key: string, table: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid export data: ${table} entry is missing "${key}"`);
  }
  return value;
}

function importOptText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function importTextOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function importOptNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function importNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function importBoolInt(value: unknown, fallback = true): number {
  const bool = typeof value === "boolean" ? value : fallback;
  return bool ? 1 : 0;
}

function importJson(value: unknown, fallback: unknown): string {
  return JSON.stringify(value ?? fallback);
}

/** Current SQLite schema version stored in meta.schema_version. */
export const SCHEMA_VERSION = 6;

const DEFAULT_TITLE = "New conversation";
const MAX_TITLE_LENGTH = 80;

function normalizeTitle(title: string | undefined | null): string {
  const trimmed = (title ?? "").trim();
  return trimmed.length > 0 ? trimmed.slice(0, MAX_TITLE_LENGTH) : DEFAULT_TITLE;
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

function sanitizeSuccessChecks(values: unknown): TaskSuccessCheck[] {
  if (!Array.isArray(values)) return [];
  const wanted = new Set(values.filter((v): v is string => typeof v === "string"));
  return TASK_SUCCESS_CHECKS.filter((c) => wanted.has(c));
}

function emptyTaskCounts(): Record<TaskStatus, number> {
  return { PENDING: 0, ACTIVE: 0, REVIEW: 0, COMPLETED: 0, FAILED: 0 };
}

function parseToolPermissions(
  raw: string | null | undefined,
): Record<string, "allow" | "ask" | "deny"> {
  const obj = parseJsonObject(raw);
  const out: Record<string, "allow" | "ask" | "deny"> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === "allow" || value === "ask" || value === "deny") out[key] = value;
  }
  return out;
}

function parseReviewState(raw: string | null | undefined): CodingReviewState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as CodingReviewState;
    }
  } catch {
    /* ignore malformed JSON */
  }
  return null;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore malformed JSON */
  }
  return {};
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * Lightweight persistent workspace storage backed by Node's built-in
 * node:sqlite (no external dependency; works on Termux, Windows, macOS, Linux).
 */
export class ConversationStore {
  private readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    // Schema version guard: never open a database written by a newer,
    // unsupported ZenAgentic schema (which could corrupt data on write).
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    );
    const existingVersionRow = this.db
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    if (existingVersionRow) {
      const existingVersion = Number.parseInt(existingVersionRow.value, 10);
      if (!Number.isInteger(existingVersion) || existingVersion < 1) {
        this.db.close();
        throw new Error(
          `Invalid ZenAgentic schema version in database: "${existingVersionRow.value}"`,
        );
      }
      if (existingVersion > SCHEMA_VERSION) {
        // Close first: a leaked handle blocks file deletion/replacement on
        // Windows (EPERM) and would keep the refused database locked.
        this.db.close();
        throw new Error(
          `Unsupported ZenAgentic database schema version ${existingVersion}; this build supports up to ${SCHEMA_VERSION}. Upgrade ZenAgentic before opening this database.`,
        );
      }
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
        content TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conversation
        ON messages (conversation_id, id);
      CREATE INDEX IF NOT EXISTS idx_conversations_updated
        ON conversations (updated_at DESC);

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('planner', 'builder', 'researcher', 'reviewer')),
        purpose TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        provider_id TEXT NOT NULL DEFAULT 'local-qwen',
        model TEXT NOT NULL DEFAULT '',
        model_registry_id TEXT,
        runtime_id TEXT,
        permissions TEXT NOT NULL DEFAULT '[]',
        tool_permissions TEXT NOT NULL DEFAULT '{}',
        project_ids TEXT NOT NULL DEFAULT '[]',
        memory_access TEXT NOT NULL DEFAULT 'project',
        context_budget INTEGER,
        spending_limit_usd REAL,
        verification_policy_id TEXT,
        max_concurrency INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        agent_id TEXT,
        parent_task_id TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        success_condition TEXT NOT NULL DEFAULT '',
        success_checks TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REVIEW', 'COMPLETED', 'FAILED')),
        workspace TEXT,
        handoff TEXT NOT NULL DEFAULT '',
        result TEXT NOT NULL DEFAULT '',
        result_data TEXT NOT NULL DEFAULT '{}',
        error TEXT NOT NULL DEFAULT '',
        execution_session_id TEXT,
        started_at TEXT,
        completed_at TEXT,
        cancelled INTEGER NOT NULL DEFAULT 0,
        budget_limit_usd REAL,
        context_budget INTEGER,
        local_only INTEGER NOT NULL DEFAULT 0,
        privacy_restricted INTEGER NOT NULL DEFAULT 0,
        depth INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks (project_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks (updated_at DESC);

      CREATE TABLE IF NOT EXISTS task_dependencies (
        task_id TEXT NOT NULL,
        depends_on_task_id TEXT NOT NULL,
        PRIMARY KEY (task_id, depends_on_task_id),
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY (depends_on_task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events (task_id, id);

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT '',
        project_id TEXT,
        visibility TEXT NOT NULL DEFAULT 'private',
        status TEXT NOT NULL DEFAULT 'active',
        kind TEXT,
        derived_from TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories (updated_at DESC);

      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_inbox_created ON inbox (created_at DESC);

      CREATE TABLE IF NOT EXISTS provider_configs (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        kind TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model TEXT NOT NULL,
        requires_api_key INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'cloud',
        description TEXT NOT NULL DEFAULT '',
        api_key_env TEXT,
        runtime_id TEXT,
        is_builtin INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS runtimes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('local', 'lan', 'cloud-api', 'self-hosted-gpu', 'opencode')),
        address TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        label TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        capabilities TEXT NOT NULL DEFAULT '{}',
        verified_capabilities TEXT NOT NULL DEFAULT '{}',
        last_verified_at TEXT,
        settings TEXT NOT NULL DEFAULT '{}',
        tags TEXT NOT NULL DEFAULT '[]',
        context_limit INTEGER,
        output_limit INTEGER,
        supports_tools INTEGER,
        supports_structured_output INTEGER,
        supports_image_input INTEGER,
        input_price_per_1m REAL,
        output_price_per_1m REAL,
        pricing_currency TEXT NOT NULL DEFAULT 'USD',
        pricing_source TEXT NOT NULL DEFAULT 'unknown',
        runtime_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_models_provider ON models (provider_id);

      CREATE TABLE IF NOT EXISTS tools (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('builtin', 'plugin', 'mcp')),
        enabled INTEGER NOT NULL DEFAULT 1,
        permissions TEXT NOT NULL DEFAULT '{}',
        config TEXT NOT NULL DEFAULT '{}',
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS verification_policies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        trigger TEXT NOT NULL DEFAULT 'on_request' CHECK (trigger IN ('on_request', 'on_code_change', 'always')),
        model_registry_id TEXT,
        reviewer_agent_id TEXT,
        evidence_required INTEGER NOT NULL DEFAULT 1,
        allow_remote_review INTEGER NOT NULL DEFAULT 0,
        timeout_ms INTEGER NOT NULL DEFAULT 120000,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routing_rules (
        id TEXT PRIMARY KEY,
        task_type TEXT NOT NULL,
        agent_id TEXT,
        model_registry_id TEXT,
        strategy TEXT NOT NULL DEFAULT 'manual',
        requirements TEXT NOT NULL DEFAULT '{}',
        fallback_model_ids TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orchestration_settings (
        id TEXT PRIMARY KEY,
        max_parallel_sessions INTEGER NOT NULL DEFAULT 1,
        default_timeout_ms INTEGER NOT NULL DEFAULT 120000,
        spending_limit_usd REAL,
        per_task_spending_limit_usd REAL,
        max_delegation_depth INTEGER NOT NULL DEFAULT 2,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS integrations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('mcp', 'opencode', 'local-executable', 'service', 'remote-api', 'plugin', 'custom')),
        transport TEXT NOT NULL DEFAULT 'none',
        endpoint TEXT NOT NULL DEFAULT '',
        command TEXT NOT NULL DEFAULT '',
        auth_type TEXT NOT NULL DEFAULT 'none',
        auth_env TEXT,
        capabilities TEXT NOT NULL DEFAULT '[]',
        permissions TEXT NOT NULL DEFAULT '{}',
        config TEXT NOT NULL DEFAULT '{}',
        installed INTEGER NOT NULL DEFAULT 1,
        configured INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_state TEXT NOT NULL DEFAULT 'unchecked',
        last_message TEXT NOT NULL DEFAULT '',
        last_checked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'revoked')),
        token_hash TEXT NOT NULL,
        capabilities TEXT NOT NULL DEFAULT '[]',
        tool_permissions TEXT NOT NULL DEFAULT '{}',
        workspace_roots TEXT NOT NULL DEFAULT '[]',
        data_classes TEXT NOT NULL DEFAULT '[]',
        network_type TEXT NOT NULL DEFAULT 'none',
        network_address TEXT NOT NULL DEFAULT '',
        endpoint TEXT NOT NULL DEFAULT '',
        max_concurrency INTEGER NOT NULL DEFAULT 1,
        resources TEXT NOT NULL DEFAULT '{}',
        last_seen_at TEXT,
        last_latency_ms INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS remote_tasks (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        payload TEXT NOT NULL DEFAULT '{}',
        worker_id TEXT,
        lease_worker_id TEXT,
        project_task_id TEXT,
        idempotency_key TEXT UNIQUE,
        timeout_ms INTEGER NOT NULL DEFAULT 120000,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        lease_expires_at TEXT,
        started_at TEXT,
        completed_at TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        result TEXT,
        evidence TEXT,
        usage TEXT NOT NULL DEFAULT '{}',
        error TEXT NOT NULL DEFAULT '',
        estimated_cost_usd REAL,
        contains_private_data INTEGER NOT NULL DEFAULT 0,
        allow_remote_data INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_remote_tasks_status ON remote_tasks (status, created_at);
      CREATE INDEX IF NOT EXISTS idx_remote_tasks_worker ON remote_tasks (lease_worker_id, status);

      CREATE TABLE IF NOT EXISTS remote_task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        worker_id TEXT,
        type TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        progress INTEGER,
        created_at TEXT NOT NULL,
        FOREIGN KEY (task_id) REFERENCES remote_tasks(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_remote_task_events_task ON remote_task_events (task_id, id);

      CREATE TABLE IF NOT EXISTS usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT,
        task_id TEXT,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'chat',
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        total_tokens INTEGER,
        estimated_cost_usd REAL,
        reported_cost_usd REAL,
        cost_source TEXT NOT NULL DEFAULT 'unavailable',
        latency_ms INTEGER,
        throughput_tps REAL,
        retries INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_events (created_at DESC);

      CREATE TABLE IF NOT EXISTS error_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT,
        model TEXT,
        status INTEGER,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_errors_created ON error_records (created_at DESC);

      CREATE TABLE IF NOT EXISTS coding_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        directory TEXT NOT NULL,
        agent TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        latest_prompt TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        recorded_input_tokens INTEGER NOT NULL DEFAULT 0,
        recorded_output_tokens INTEGER NOT NULL DEFAULT 0,
        recorded_cost_usd REAL NOT NULL DEFAULT 0,
        timeout_ms INTEGER NOT NULL DEFAULT 120000,
        run_started_at TEXT,
        review_json TEXT NOT NULL DEFAULT 'null'
      );
      CREATE INDEX IF NOT EXISTS idx_coding_sessions_updated ON coding_sessions (updated_at DESC);

      CREATE TABLE IF NOT EXISTS playbook_proposals (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        playbook_id TEXT NOT NULL,
        playbook_title TEXT,
        rule TEXT NOT NULL,
        status TEXT NOT NULL,
        evidence_json TEXT NOT NULL DEFAULT '[]',
        rationale TEXT NOT NULL DEFAULT '',
        proposed_line TEXT NOT NULL,
        diff TEXT NOT NULL DEFAULT '',
        changelog_entry TEXT NOT NULL DEFAULT '',
        playbook_hash TEXT NOT NULL,
        saved_hash TEXT,
        evaluation_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pb_proposals_task ON playbook_proposals (task_id, created_at);

      CREATE TABLE IF NOT EXISTS coding_permission_notices (
        request_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Lightweight migrations for databases created by earlier versions.
    this.ensureColumn("provider_configs", "category", "TEXT NOT NULL DEFAULT 'cloud'");
    this.ensureColumn("provider_configs", "description", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("provider_configs", "api_key_env", "TEXT");
    this.ensureColumn("provider_configs", "runtime_id", "TEXT");
    this.ensureColumn("provider_configs", "is_builtin", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("provider_configs", "location_class", "TEXT");
    this.ensureColumn("agents", "description", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("agents", "provider_id", "TEXT NOT NULL DEFAULT 'local-qwen'");
    this.ensureColumn("agents", "model", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("agents", "model_registry_id", "TEXT");
    this.ensureColumn("agents", "purpose", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("agents", "instructions", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("agents", "runtime_id", "TEXT");
    this.ensureColumn("agents", "tool_permissions", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("agents", "project_ids", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("agents", "memory_access", "TEXT NOT NULL DEFAULT 'project'");
    this.ensureColumn("agents", "context_budget", "INTEGER");
    this.ensureColumn("agents", "spending_limit_usd", "REAL");
    this.ensureColumn("agents", "verification_policy_id", "TEXT");
    this.ensureColumn("agents", "max_concurrency", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("tasks", "parent_task_id", "TEXT");
    this.ensureColumn("tasks", "workspace", "TEXT");
    this.ensureColumn("tasks", "handoff", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("tasks", "success_condition", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("tasks", "success_checks", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("tasks", "clarification_status", "TEXT NOT NULL DEFAULT 'not_needed'");
    this.ensureColumn("tasks", "clarification_question", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("tasks", "clarification_answer", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("tasks", "mcp_tool_calls", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("tasks", "playbook_id", "TEXT");
    this.ensureColumn("tasks", "playbook_title", "TEXT");
    this.ensureColumn("tasks", "result", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("tasks", "result_data", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("tasks", "error", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("tasks", "execution_session_id", "TEXT");
    this.ensureColumn("tasks", "started_at", "TEXT");
    this.ensureColumn("tasks", "completed_at", "TEXT");
    this.ensureColumn("tasks", "cancelled", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("tasks", "budget_limit_usd", "REAL");
    this.ensureColumn("tasks", "context_budget", "INTEGER");
    this.ensureColumn("tasks", "depth", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("tasks", "local_only", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("tasks", "privacy_restricted", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("orchestration_settings", "max_delegation_depth", "INTEGER NOT NULL DEFAULT 2");
    this.ensureColumn("playbook_proposals", "evaluation_json", "TEXT");
    this.ensureColumn("models", "verified_capabilities", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("models", "last_verified_at", "TEXT");
    this.ensureColumn("models", "context_limit", "INTEGER");
    this.ensureColumn("models", "output_limit", "INTEGER");
    this.ensureColumn("models", "supports_tools", "INTEGER");
    this.ensureColumn("models", "supports_structured_output", "INTEGER");
    this.ensureColumn("models", "supports_image_input", "INTEGER");
    this.ensureColumn("models", "pricing_currency", "TEXT NOT NULL DEFAULT 'USD'");
    this.ensureColumn("models", "pricing_source", "TEXT NOT NULL DEFAULT 'unknown'");
    this.ensureColumn("routing_rules", "strategy", "TEXT NOT NULL DEFAULT 'manual'");
    this.ensureColumn("routing_rules", "requirements", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("routing_rules", "fallback_model_ids", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("orchestration_settings", "per_task_spending_limit_usd", "REAL");
    this.ensureColumn("usage_events", "request_id", "TEXT");
    this.ensureColumn("usage_events", "task_id", "TEXT");
    this.ensureColumn("usage_events", "reported_cost_usd", "REAL");
    this.ensureColumn("usage_events", "cost_source", "TEXT NOT NULL DEFAULT 'unavailable'");
    this.ensureColumn("usage_events", "latency_ms", "INTEGER");
    this.ensureColumn("usage_events", "throughput_tps", "REAL");
    this.ensureColumn("usage_events", "retries", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("error_records", "model", "TEXT");
    this.ensureColumn("memories", "visibility", "TEXT NOT NULL DEFAULT 'private'");
    this.ensureColumn("memories", "status", "TEXT NOT NULL DEFAULT 'active'");
    this.ensureColumn("memories", "kind", "TEXT");
    this.ensureColumn("memories", "derived_from", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("coding_sessions", "timeout_ms", "INTEGER NOT NULL DEFAULT 120000");
    this.ensureColumn("coding_sessions", "run_started_at", "TEXT");
    this.ensureColumn("coding_sessions", "review_json", "TEXT NOT NULL DEFAULT 'null'");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_usage_task ON usage_events (task_id);");
    // Created after ensureColumn migrations: older databases may lack
    // tasks.parent_task_id until the migration above runs (creating this
    // index in the initial schema block crashed startup on legacy DBs).
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks (parent_task_id);");
    const migrated = this.db
      .prepare("SELECT value FROM meta WHERE key = 'memory_visibility_migrated'")
      .get();
    if (!migrated) {
      this.db.exec(
        "UPDATE memories SET visibility = 'project' WHERE project_id IS NOT NULL AND visibility = 'private';",
      );
      this.db
        .prepare("INSERT INTO meta (key, value) VALUES ('memory_visibility_migrated', '1')")
        .run();
    }
    // Earlier seeds declared {tools:true} for every built-in model without
    // testing it. Reset only the untouched default seed to unknown.
    const capabilitiesMigrated = this.db
      .prepare("SELECT value FROM meta WHERE key = 'model_capabilities_unknown_v1'")
      .get();
    if (!capabilitiesMigrated) {
      this.db.exec(
        `UPDATE models SET capabilities = '{}'
         WHERE capabilities = '{"tools":true}' AND settings = '{}' AND verified_capabilities = '{}'
           AND id IN ('local-qwen:qwen2.5-7b-instruct', 'deepseek:deepseek-chat', 'openai:gpt-4o-mini', 'claude:claude-3-5-haiku-latest')`,
      );
      this.db
        .prepare("INSERT INTO meta (key, value) VALUES ('model_capabilities_unknown_v1', '1')")
        .run();
    }
    this.seedRegistries();
    this.seedDefaultAgents();
    this.seedRoutingRules();
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(String(SCHEMA_VERSION));
  }

  get schemaVersion(): number {
    return SCHEMA_VERSION;
  }

  private ensureColumn(table: string, column: string, ddl: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }

  close(): void {
    this.db.close();
  }

  // -------------------------------------------------------------------------
  // Conversations (existing functionality)
  // -------------------------------------------------------------------------

  createConversation(title?: string | null): Conversation {
    const id = randomUUID();
    const now = new Date().toISOString();
    const finalTitle = normalizeTitle(title);
    this.db
      .prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(id, finalTitle, now, now);
    return {
      id,
      title: finalTitle,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      messages: [],
    };
  }

  listConversations(): ConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c
         ORDER BY c.updated_at DESC, c.created_at DESC, c.rowid DESC`,
      )
      .all() as Array<{
      id: string;
      title: string;
      created_at: string;
      updated_at: string;
      message_count: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      messageCount: Number(r.message_count),
    }));
  }

  getConversation(id: string): Conversation | null {
    const row = this.db
      .prepare("SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?")
      .get(id) as
      | { id: string; title: string; created_at: string; updated_at: string }
      | undefined;
    if (!row) return null;
    const messages = this.db
      .prepare(
        `SELECT id, role, content, provider, model, created_at
         FROM messages WHERE conversation_id = ? ORDER BY id ASC`,
      )
      .all(id) as Array<{
      id: number;
      role: Role;
      content: string;
      provider: string | null;
      model: string | null;
      created_at: string;
    }>;
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: messages.length,
      messages: messages.map((m) => ({
        id: Number(m.id),
        role: m.role,
        content: m.content,
        provider: m.provider,
        model: m.model,
        createdAt: m.created_at,
      })),
    };
  }

  deleteConversation(id: string): boolean {
    const result = this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  /**
   * Atomically append one user message and one assistant reply. Only called
   * after the model has answered, so failed turns are never persisted.
   */
  appendTurn(
    conversationId: string,
    userContent: string,
    assistantContent: string,
    provider: string,
    model: string,
  ): { userMessageId: number; assistantMessageId: number } {
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.db
        .prepare("SELECT title FROM conversations WHERE id = ?")
        .get(conversationId) as { title: string } | undefined;
      if (!existing) {
        throw new Error(`Unknown conversation: ${conversationId}`);
      }
      const countRow = this.db
        .prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?")
        .get(conversationId) as { n: number };
      const insert = this.db.prepare(
        `INSERT INTO messages (conversation_id, role, content, provider, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const userResult = insert.run(conversationId, "user", userContent, null, null, now);
      const assistantResult = insert.run(
        conversationId,
        "assistant",
        assistantContent,
        provider,
        model,
        now,
      );
      if (Number(countRow.n) === 0 && existing.title === DEFAULT_TITLE) {
        this.db
          .prepare("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?")
          .run(normalizeTitle(userContent), now, conversationId);
      } else {
        this.db
          .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
          .run(now, conversationId);
      }
      this.db.exec("COMMIT;");
      return {
        userMessageId: Number(userResult.lastInsertRowid),
        assistantMessageId: Number(assistantResult.lastInsertRowid),
      };
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Projects
  // -------------------------------------------------------------------------

  listProjects(): ProjectWithCounts[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
                (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count
         FROM projects p
         ORDER BY p.updated_at DESC, p.created_at DESC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      description: string;
      created_at: string;
      updated_at: string;
      task_count: number;
    }>;
    const taskRows = this.db
      .prepare("SELECT project_id, status, COUNT(*) AS n FROM tasks WHERE project_id IS NOT NULL GROUP BY project_id, status")
      .all() as Array<{ project_id: string; status: TaskStatus; n: number }>;
    const countsByProject = new Map<string, Record<TaskStatus, number>>();
    for (const row of taskRows) {
      const counts = countsByProject.get(row.project_id) ?? emptyTaskCounts();
      counts[row.status] = Number(row.n);
      countsByProject.set(row.project_id, counts);
    }
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      taskCount: Number(r.task_count),
      taskCounts: countsByProject.get(r.id) ?? emptyTaskCounts(),
    }));
  }

  getProject(id: string): ProjectWithCounts | null {
    return this.listProjects().find((p) => p.id === id) ?? null;
  }

  createProject(name: string, description = ""): Project {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO projects (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, name, description, now, now);
    return { id, name, description, createdAt: now, updatedAt: now };
  }

  updateProject(
    id: string,
    changes: { name?: string; description?: string },
  ): Project | null {
    const existing = this.db
      .prepare("SELECT id, name, description, created_at, updated_at FROM projects WHERE id = ?")
      .get(id) as
      | { id: string; name: string; description: string; created_at: string; updated_at: string }
      | undefined;
    if (!existing) return null;
    const name = changes.name ?? existing.name;
    const description = changes.description ?? existing.description;
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?")
      .run(name, description, now, id);
    return {
      id,
      name,
      description,
      createdAt: existing.created_at,
      updatedAt: now,
    };
  }

  deleteProject(id: string): boolean {
    const result = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Tasks
  // -------------------------------------------------------------------------

  private mapTask(row: {
    id: string;
    project_id: string | null;
    project_name: string | null;
    agent_id: string | null;
    agent_name: string | null;
    parent_task_id: string | null;
    title: string;
    description: string;
    success_condition: string;
    success_checks: string;
    clarification_status: string | null;
    clarification_question: string | null;
    clarification_answer: string | null;
    mcp_tool_calls: string | null;
    playbook_id: string | null;
    playbook_title: string | null;
    status: TaskStatus;
    workspace: string | null;
    handoff: string;
    result: string;
    result_data: string;
    error: string;
    execution_session_id: string | null;
    started_at: string | null;
    completed_at: string | null;
    cancelled: number;
    budget_limit_usd: number | null;
    context_budget: number | null;
    local_only: number;
    privacy_restricted: number;
    depth: number;
    created_at: string;
    updated_at: string;
  }): Task {
    return {
      id: row.id,
      projectId: row.project_id,
      projectName: row.project_name,
      agentId: row.agent_id,
      agentName: row.agent_name,
      parentTaskId: row.parent_task_id,
      title: row.title,
      description: row.description,
      successCondition: row.success_condition ?? "",
      successChecks: sanitizeSuccessChecks(parseStringArray(row.success_checks)),
      clarificationStatus: sanitizeClarificationStatus(row.clarification_status),
      clarificationQuestion: row.clarification_question ?? "",
      clarificationAnswer: row.clarification_answer ?? "",
      mcpToolCalls: parseMcpToolCalls(row.mcp_tool_calls),
      playbookId: row.playbook_id ?? null,
      playbookTitle: row.playbook_title ?? null,
      status: row.status,
      workspace: row.workspace,
      handoff: row.handoff,
      result: row.result,
      resultData: parseJsonObject(row.result_data),
      error: row.error,
      executionSessionId: row.execution_session_id,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      cancelled: Number(row.cancelled) === 1,
      budgetLimitUsd: row.budget_limit_usd === null ? null : Number(row.budget_limit_usd),
      contextBudget: row.context_budget === null ? null : Number(row.context_budget),
      localOnly: Number(row.local_only ?? 0) === 1,
      privacyRestricted: Number(row.privacy_restricted ?? 0) === 1,
      depth: Number(row.depth ?? 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static TASK_SELECT = `
    SELECT t.id, t.project_id, p.name AS project_name, t.agent_id, a.name AS agent_name,
           t.parent_task_id, t.title, t.description, t.success_condition, t.success_checks,
           t.clarification_status, t.clarification_question, t.clarification_answer, t.mcp_tool_calls,
           t.playbook_id, t.playbook_title,
           t.status, t.workspace, t.handoff,
           t.result, t.result_data, t.error, t.execution_session_id, t.started_at,
           t.completed_at, t.cancelled, t.budget_limit_usd, t.context_budget,
           t.local_only, t.privacy_restricted, t.depth, t.created_at, t.updated_at
    FROM tasks t
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN agents a ON a.id = t.agent_id
  `;

  listTasks(
    filters: { projectId?: string; status?: TaskStatus; parentTaskId?: string | null } = {},
  ): Task[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters.projectId !== undefined) {
      clauses.push("t.project_id = ?");
      params.push(filters.projectId);
    }
    if (filters.status !== undefined) {
      clauses.push("t.status = ?");
      params.push(filters.status);
    }
    if (filters.parentTaskId !== undefined) {
      if (filters.parentTaskId === null) {
        clauses.push("t.parent_task_id IS NULL");
      } else {
        clauses.push("t.parent_task_id = ?");
        params.push(filters.parentTaskId);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `${ConversationStore.TASK_SELECT} ${where} ORDER BY t.updated_at DESC, t.created_at DESC, t.id ASC`,
      )
      .all(...params) as Array<Parameters<ConversationStore["mapTask"]>[0]>;
    return rows.map((row) => this.mapTask(row));
  }

  getTaskDependencies(taskId: string): string[] {
    const rows = this.db
      .prepare("SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ? ORDER BY depends_on_task_id ASC")
      .all(taskId) as Array<{ depends_on_task_id: string }>;
    return rows.map((r) => r.depends_on_task_id);
  }

  setTaskDependencies(taskId: string, dependsOn: string[]): void {
    if (!this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId)) {
      throw new Error(`Unknown task: ${taskId}`);
    }
    const cleaned = [...new Set(dependsOn.map((v) => v.trim()).filter(Boolean))];
    if (cleaned.includes(taskId)) {
      throw new Error("A task cannot depend on itself");
    }
    for (const depId of cleaned) {
      if (!this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(depId)) {
        throw new Error(`Unknown dependency task: ${depId}`);
      }
    }
    // Prevent direct/indirect dependency cycles involving taskId.
    const tasks = this.listTasks();
    const parentOf = new Map(tasks.map((t) => [t.id, t.parentTaskId]));
    for (const depId of cleaned) {
      let cursor: string | null | undefined = depId;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        if (cursor === taskId) {
          throw new Error(`Dependency cycle detected: ${taskId} cannot depend on ${depId}`);
        }
        cursor = parentOf.get(cursor) ?? null;
      }
    }
    this.db.prepare("DELETE FROM task_dependencies WHERE task_id = ?").run(taskId);
    const stmt = this.db.prepare(
      "INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id) VALUES (?, ?)",
    );
    for (const depId of cleaned) stmt.run(taskId, depId);
  }

  getTask(id: string): TaskDetail | null {
    const row = this.db
      .prepare(`${ConversationStore.TASK_SELECT} WHERE t.id = ?`)
      .get(id) as Parameters<ConversationStore["mapTask"]>[0] | undefined;
    if (!row) return null;
    const events = this.db
      .prepare(
        "SELECT id, task_id, type, message, created_at FROM task_events WHERE task_id = ? ORDER BY id ASC",
      )
      .all(id) as Array<{
      id: number;
      task_id: string;
      type: string;
      message: string;
      created_at: string;
    }>;
    const children = this.db
      .prepare(
        `SELECT t.id, t.title, t.status, t.agent_id, a.name AS agent_name
         FROM tasks t LEFT JOIN agents a ON a.id = t.agent_id
         WHERE t.parent_task_id = ? ORDER BY t.created_at ASC, t.id ASC`,
      )
      .all(id) as Array<{
      id: string;
      title: string;
      status: TaskStatus;
      agent_id: string | null;
      agent_name: string | null;
    }>;
    return {
      ...this.mapTask(row),
      history: events.map((e) => ({
        id: Number(e.id),
        taskId: e.task_id,
        type: e.type,
        message: e.message,
        createdAt: e.created_at,
      })),
      children: children.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        agentId: c.agent_id,
        agentName: c.agent_name,
      })),
      dependencies: this.getTaskDependencies(id),
    };
  }

  private mapPlaybookProposal(row: {
    id: string;
    task_id: string;
    playbook_id: string;
    playbook_title: string | null;
    rule: string;
    status: string;
    evidence_json: string;
    rationale: string;
    proposed_line: string;
    diff: string;
    changelog_entry: string;
    playbook_hash: string;
    saved_hash: string | null;
    evaluation_json: string | null;
    created_at: string;
    updated_at: string;
  }): PlaybookProposal {
    let evidence: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row.evidence_json);
      if (Array.isArray(parsed)) evidence = parsed.filter((v): v is string => typeof v === "string");
    } catch {
      evidence = [];
    }
    let evaluation: ProposalEvaluation | null = null;
    if (row.evaluation_json) {
      try {
        const parsed = JSON.parse(row.evaluation_json) as Partial<ProposalEvaluation>;
        if (
          parsed &&
          typeof parsed === "object" &&
          typeof parsed.supportingTasks === "number" &&
          typeof parsed.tasksScanned === "number" &&
          typeof parsed.verdict === "string"
        ) {
          evaluation = parsed as ProposalEvaluation;
        }
      } catch {
        evaluation = null;
      }
    }
    return {
      id: row.id,
      taskId: row.task_id,
      playbookId: row.playbook_id,
      playbookTitle: row.playbook_title,
      rule: row.rule,
      status: (["pending", "approved", "rejected", "save_failed", "rolled_back"].includes(row.status)
        ? row.status
        : "pending") as PlaybookProposalStatus,
      evidence,
      rationale: row.rationale,
      proposedLine: row.proposed_line,
      diff: row.diff,
      changelogEntry: row.changelog_entry,
      playbookHash: row.playbook_hash,
      savedHash: row.saved_hash,
      evaluation,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static PLAYBOOK_PROPOSAL_SELECT = `
    SELECT id, task_id, playbook_id, playbook_title, rule, status, evidence_json,
           rationale, proposed_line, diff, changelog_entry, playbook_hash,
           saved_hash, evaluation_json, created_at, updated_at
    FROM playbook_proposals
  `;

  createPlaybookProposal(
    input: Omit<PlaybookProposal, "id" | "createdAt" | "updatedAt" | "evaluation"> & {
      evaluation?: ProposalEvaluation | null;
    },
  ): PlaybookProposal {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO playbook_proposals
           (id, task_id, playbook_id, playbook_title, rule, status, evidence_json,
            rationale, proposed_line, diff, changelog_entry, playbook_hash,
            saved_hash, evaluation_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.taskId,
        input.playbookId,
        input.playbookTitle,
        input.rule,
        input.status,
        JSON.stringify(input.evidence),
        input.rationale,
        input.proposedLine,
        input.diff,
        input.changelogEntry,
        input.playbookHash,
        input.savedHash,
        input.evaluation ? JSON.stringify(input.evaluation) : null,
        now,
        now,
      );
    return this.getPlaybookProposal(id)!;
  }

  getPlaybookProposal(id: string): PlaybookProposal | null {
    const row = this.db
      .prepare(`${ConversationStore.PLAYBOOK_PROPOSAL_SELECT} WHERE id = ?`)
      .get(id) as Parameters<ConversationStore["mapPlaybookProposal"]>[0] | undefined;
    return row ? this.mapPlaybookProposal(row) : null;
  }

  getLatestPlaybookProposalForTask(taskId: string): PlaybookProposal | null {
    const row = this.db
      .prepare(`${ConversationStore.PLAYBOOK_PROPOSAL_SELECT} WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(taskId) as Parameters<ConversationStore["mapPlaybookProposal"]>[0] | undefined;
    return row ? this.mapPlaybookProposal(row) : null;
  }

  updatePlaybookProposal(
    id: string,
    changes: {
      status?: PlaybookProposalStatus;
      proposedLine?: string;
      diff?: string;
      changelogEntry?: string;
      savedHash?: string | null;
      evaluation?: ProposalEvaluation | null;
    },
  ): PlaybookProposal | null {
    const existing = this.getPlaybookProposal(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE playbook_proposals SET status = ?, proposed_line = ?, diff = ?,
           changelog_entry = ?, saved_hash = ?, evaluation_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        changes.status ?? existing.status,
        changes.proposedLine ?? existing.proposedLine,
        changes.diff ?? existing.diff,
        changes.changelogEntry ?? existing.changelogEntry,
        changes.savedHash !== undefined ? changes.savedHash : existing.savedHash,
        changes.evaluation !== undefined
          ? changes.evaluation
            ? JSON.stringify(changes.evaluation)
            : null
          : existing.evaluation
            ? JSON.stringify(existing.evaluation)
            : null,
        now,
        id,
      );
    return this.getPlaybookProposal(id);
  }

  createTask(input: {
    title: string;
    description?: string;
    successCondition?: string;
    successChecks?: TaskSuccessCheck[];
    clarificationStatus?: TaskClarificationStatus;
    clarificationQuestion?: string;
    clarificationAnswer?: string;
    mcpToolCalls?: McpToolSelection[];
    playbookId?: string | null;
    playbookTitle?: string | null;
    projectId?: string | null;
    agentId?: string | null;
    parentTaskId?: string | null;
    status?: TaskStatus;
    workspace?: string | null;
    handoff?: string;
    result?: string;
    resultData?: Record<string, unknown>;
    error?: string;
    executionSessionId?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
    cancelled?: boolean;
    budgetLimitUsd?: number | null;
    contextBudget?: number | null;
    localOnly?: boolean;
    privacyRestricted?: boolean;
    depth?: number;
    dependsOn?: string[];
  }): TaskDetail {
    const id = randomUUID();
    const now = new Date().toISOString();
    const status = input.status ?? "PENDING";
    const projectId = input.projectId ?? null;
    const agentId = input.agentId ?? null;
    const parentTaskId = input.parentTaskId ?? null;
    if (projectId && !this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId)) {
      throw new Error(`Unknown project: ${projectId}`);
    }
    if (agentId && !this.db.prepare("SELECT 1 FROM agents WHERE id = ?").get(agentId)) {
      throw new Error(`Unknown agent: ${agentId}`);
    }
    if (parentTaskId && !this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(parentTaskId)) {
      throw new Error(`Unknown parent task: ${parentTaskId}`);
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(
          `INSERT INTO tasks
             (id, project_id, agent_id, parent_task_id, title, description, success_condition,
              success_checks, clarification_status, clarification_question, clarification_answer,
              mcp_tool_calls,
              playbook_id, playbook_title, status,
              workspace, handoff, result, result_data, error, execution_session_id,
              started_at, completed_at, cancelled, budget_limit_usd, context_budget,
              local_only, privacy_restricted, depth, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          projectId,
          agentId,
          parentTaskId,
          input.title,
          input.description ?? "",
          input.successCondition ?? "",
          JSON.stringify(sanitizeSuccessChecks(input.successChecks)),
          sanitizeClarificationStatus(input.clarificationStatus),
          input.clarificationQuestion ?? "",
          input.clarificationAnswer ?? "",
          JSON.stringify(sanitizeMcpToolCalls(input.mcpToolCalls)),
          input.playbookId ?? null,
          input.playbookTitle ?? null,
          status,
          input.workspace ?? null,
          input.handoff ?? "",
          input.result ?? "",
          JSON.stringify(input.resultData ?? {}),
          input.error ?? "",
          input.executionSessionId ?? null,
          input.startedAt ?? null,
          input.completedAt ?? null,
          input.cancelled ? 1 : 0,
          input.budgetLimitUsd ?? null,
          input.contextBudget ?? null,
          input.localOnly ? 1 : 0,
          input.privacyRestricted ? 1 : 0,
          input.depth ?? 0,
          now,
          now,
        );
      this.db
        .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
        .run(id, "created", `Task created with status ${status}`, now);
      if (parentTaskId) {
        this.db
          .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
          .run(id, "delegated", `Delegated as child of task ${parentTaskId}`, now);
      }
      if (input.dependsOn && input.dependsOn.length > 0) {
        this.setTaskDependencies(id, input.dependsOn);
        this.db
          .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
          .run(id, "dependencies_set", `Depends on: ${input.dependsOn.join(", ")}`, now);
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    return this.getTask(id)!;
  }

  updateTask(
    id: string,
    changes: {
      title?: string;
      description?: string;
      successCondition?: string;
      successChecks?: TaskSuccessCheck[];
      clarificationStatus?: TaskClarificationStatus;
      clarificationQuestion?: string;
      clarificationAnswer?: string;
      mcpToolCalls?: McpToolSelection[];
      playbookId?: string | null;
      playbookTitle?: string | null;
      projectId?: string | null;
      agentId?: string | null;
      status?: TaskStatus;
      workspace?: string | null;
      handoff?: string;
      result?: string;
      resultData?: Record<string, unknown>;
      error?: string;
      executionSessionId?: string | null;
      startedAt?: string | null;
      completedAt?: string | null;
      cancelled?: boolean;
      budgetLimitUsd?: number | null;
      contextBudget?: number | null;
      localOnly?: boolean;
      privacyRestricted?: boolean;
    },
  ): TaskDetail | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    if (changes.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(changes.projectId)) {
        throw new Error(`Unknown project: ${changes.projectId}`);
      }
    }
    if (changes.agentId) {
      if (!this.db.prepare("SELECT 1 FROM agents WHERE id = ?").get(changes.agentId)) {
        throw new Error(`Unknown agent: ${changes.agentId}`);
      }
    }
    const title = changes.title ?? existing.title;
    const description = changes.description ?? existing.description;
    const successCondition = changes.successCondition ?? existing.successCondition;
    const successChecks =
      changes.successChecks !== undefined ? sanitizeSuccessChecks(changes.successChecks) : existing.successChecks;
    const projectId = changes.projectId !== undefined ? changes.projectId : existing.projectId;
    const agentId = changes.agentId !== undefined ? changes.agentId : existing.agentId;
    const status = changes.status ?? existing.status;
    if (!canTransitionTask(existing.status, status)) {
      throw new Error(`Invalid task transition: ${existing.status} -> ${status}`);
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(
          `UPDATE tasks SET project_id = ?, agent_id = ?, title = ?, description = ?,
             success_condition = ?, success_checks = ?, clarification_status = ?, clarification_question = ?,
             clarification_answer = ?, mcp_tool_calls = ?, playbook_id = ?, playbook_title = ?, status = ?,
             workspace = ?, handoff = ?, result = ?, result_data = ?, error = ?,
             execution_session_id = ?, started_at = ?, completed_at = ?, cancelled = ?,
             budget_limit_usd = ?, context_budget = ?, local_only = ?, privacy_restricted = ?,
             updated_at = ?
           WHERE id = ?`,
        )
        .run(
          projectId,
          agentId,
          title,
          description,
          successCondition,
          JSON.stringify(successChecks),
          changes.clarificationStatus !== undefined
            ? sanitizeClarificationStatus(changes.clarificationStatus)
            : existing.clarificationStatus,
          changes.clarificationQuestion ?? existing.clarificationQuestion,
          changes.clarificationAnswer ?? existing.clarificationAnswer,
          JSON.stringify(
            changes.mcpToolCalls !== undefined
              ? sanitizeMcpToolCalls(changes.mcpToolCalls)
              : existing.mcpToolCalls,
          ),
          changes.playbookId !== undefined ? changes.playbookId : existing.playbookId,
          changes.playbookTitle !== undefined ? changes.playbookTitle : existing.playbookTitle,
          status,
          changes.workspace !== undefined ? changes.workspace : existing.workspace,
          changes.handoff ?? existing.handoff,
          changes.result ?? existing.result,
          JSON.stringify(changes.resultData ?? existing.resultData),
          changes.error ?? existing.error,
          changes.executionSessionId !== undefined
            ? changes.executionSessionId
            : existing.executionSessionId,
          changes.startedAt !== undefined ? changes.startedAt : existing.startedAt,
          changes.completedAt !== undefined ? changes.completedAt : existing.completedAt,
          changes.cancelled !== undefined ? (changes.cancelled ? 1 : 0) : existing.cancelled ? 1 : 0,
          changes.budgetLimitUsd !== undefined ? changes.budgetLimitUsd : existing.budgetLimitUsd,
          changes.contextBudget !== undefined ? changes.contextBudget : existing.contextBudget,
          changes.localOnly !== undefined ? (changes.localOnly ? 1 : 0) : existing.localOnly ? 1 : 0,
          changes.privacyRestricted !== undefined
            ? changes.privacyRestricted
              ? 1
              : 0
            : existing.privacyRestricted
              ? 1
              : 0,
          now,
          id,
        );
      if (status !== existing.status) {
        const eventType =
          status === "REVIEW"
            ? "status_review"
            : status === "COMPLETED"
              ? "status_completed"
              : status === "FAILED"
                ? "status_failed"
                : "status_changed";
        this.db
          .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
          .run(id, eventType, `Status changed: ${existing.status} -> ${status}`, now);
      } else if (
        title !== existing.title ||
        description !== existing.description ||
        projectId !== existing.projectId ||
        agentId !== existing.agentId ||
        (changes.result !== undefined && changes.result !== existing.result) ||
        (changes.error !== undefined && changes.error !== existing.error)
      ) {
        this.db
          .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
          .run(id, "updated", "Task details updated", now);
      }
      if (projectId) {
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, projectId);
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    return this.getTask(id);
  }

  getTaskAncestors(taskId: string): Task[] {
    const all = this.listTasks();
    const byId = new Map(all.map((t) => [t.id, t]));
    const chain: Task[] = [];
    let current = byId.get(taskId);
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.parentTaskId) {
        const parent = byId.get(current.parentTaskId);
        if (!parent) break;
        chain.unshift(parent);
        current = parent;
      } else {
        break;
      }
    }
    return chain;
  }

  getTaskDescendants(rootId: string): Task[] {
    const all = this.listTasks();
    const result: Task[] = [];
    const queue = [rootId];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const t of all) {
        if (t.parentTaskId === current && !seen.has(t.id)) {
          result.push(t);
          queue.push(t.id);
        }
      }
    }
    return result;
  }

  deleteTask(id: string): boolean {
    const result = this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  addTaskEvent(taskId: string, type: string, message: string): void {
    if (!this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId)) {
      throw new Error(`Unknown task: ${taskId}`);
    }
    this.db
      .prepare("INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)")
      .run(taskId, type, message, new Date().toISOString());
  }

  // -------------------------------------------------------------------------
  // Agents
  // -------------------------------------------------------------------------

  private seedRegistries(): void {
    const now = new Date().toISOString();
    const runtimeStmt = this.db.prepare(
      `INSERT OR IGNORE INTO runtimes (id, name, kind, address, enabled, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    const defaultRuntimes: Array<[string, string, RuntimeKind, string, string]> = [
      [
        "runtime-local",
        "Local model server",
        "local",
        "http://127.0.0.1:8080/v1",
        "OpenAI-compatible server on this device (llama.cpp, Ollama, LM Studio, vLLM).",
      ],
      [
        "runtime-opencode",
        "OpenCode engine",
        "opencode",
        "",
        "Discovered at runtime from the OpenCode service registration (loopback only).",
      ],
      [
        "runtime-cloud",
        "Cloud inference APIs",
        "cloud-api",
        "",
        "Hosted provider APIs (DeepSeek, OpenAI, Anthropic Claude) configured in .env.",
      ],
    ];
    for (const [id, name, kind, address, notes] of defaultRuntimes) {
      runtimeStmt.run(id, name, kind, address, notes, now, now);
    }

    const toolStmt = this.db.prepare(
      `INSERT OR IGNORE INTO tools (id, name, kind, enabled, permissions, config, description, created_at, updated_at)
       VALUES (?, ?, 'builtin', ?, ?, '{}', ?, ?, ?)`,
    );
    const defaultTools: Array<[string, boolean, "allow" | "ask" | "deny", string]> = [
      ["read", true, "allow", "Read project files inside the selected workspace."],
      ["glob", true, "allow", "Find files by glob pattern."],
      ["grep", true, "allow", "Search text in project files."],
      ["edit", true, "ask", "Edit or write files in the selected workspace (approval required)."],
      ["shell", true, "ask", "Run shell commands and tests (approval required)."],
      ["webfetch", true, "ask", "Fetch a URL (approval required)."],
      ["websearch", true, "ask", "Search the web (approval required)."],
      ["subagent", false, "deny", "Delegate to a subagent (disabled by default)."],
      ["browser", false, "deny", "Browser automation (disabled by default)."],
      ["skill", false, "deny", "Load a skill (disabled by default)."],
      ["question", false, "deny", "Ask the user a blocking question (disabled by default)."],
      ["execute", false, "deny", "Code Mode execution (disabled by default)."],
      [
        "generate_image",
        false,
        "deny",
        "Image generation through a provider (disabled by default; may cost money).",
      ],
    ];
    for (const [name, enabled, effect, description] of defaultTools) {
      const permissions = JSON.stringify({
        effect,
        approval: effect === "allow" ? "never" : effect === "ask" ? "required" : "blocked",
      });
      toolStmt.run(name, name, enabled ? 1 : 0, permissions, description, now, now);
    }

    this.db
      .prepare(
        `INSERT OR IGNORE INTO orchestration_settings
           (id, max_parallel_sessions, default_timeout_ms, spending_limit_usd, per_task_spending_limit_usd, max_delegation_depth, updated_at)
         VALUES ('default', 1, 120000, NULL, NULL, 2, ?)`,
      )
      .run(now);

    this.db
      .prepare(
        `INSERT OR IGNORE INTO integrations
           (id, name, kind, transport, endpoint, command, auth_type, auth_env, capabilities,
            permissions, config, installed, configured, enabled, created_at, updated_at)
         VALUES ('opencode', 'OpenCode engine', 'opencode', 'opencode-http', '', '', 'opencode-service', NULL,
                 '["coding","tools","agent-execution"]', '{}', '{}', 1, 1, 1, ?, ?)`,
      )
      .run(now, now);

    this.db
      .prepare(
        `INSERT OR IGNORE INTO verification_policies
           (id, name, enabled, trigger, model_registry_id, reviewer_agent_id, evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at)
         VALUES ('verify-default', 'Independent verification (optional)', 0, 'on_request', NULL, NULL, 1, 0, 120000, ?, ?, ?)`,
      )
      .run(
        "When enabled, a separate model can check factual, logical or coding errors using evidence and test results. Off by default and does not require a frontier model.",
        now,
        now,
      );
  }

  private seedDefaultAgents(): void {
    const seeded = this.db.prepare("SELECT value FROM meta WHERE key = 'agents_seeded'").get();
    if (seeded) return;
    const existing = this.db.prepare("SELECT COUNT(*) AS n FROM agents").get() as { n: number };
    if (Number(existing.n) === 0) {
      const defaults: Array<{
        id: string;
        name: string;
        role: AgentRole;
        description: string;
        permissions: string[];
      }> = [
        {
          id: "agent-planner",
          name: "Planner",
          role: "planner",
          description: "Breaks objectives into concrete, ordered tasks.",
          permissions: ["read", "plan"],
        },
        {
          id: "agent-builder",
          name: "Builder",
          role: "builder",
          description: "Implements approved changes in the workspace.",
          permissions: ["read", "edit"],
        },
        {
          id: "agent-researcher",
          name: "Researcher",
          role: "researcher",
          description: "Investigates files, code and documentation.",
          permissions: ["read", "search"],
        },
        {
          id: "agent-reviewer",
          name: "Reviewer",
          role: "reviewer",
          description: "Checks completed work and identifies problems.",
          permissions: ["read", "review"],
        },
      ];
      for (const def of defaults) {
        this.createAgent({
          id: def.id,
          name: def.name,
          role: def.role,
          description: def.description,
          permissions: def.permissions,
        });
      }
    }
    this.db.prepare("INSERT INTO meta (key, value) VALUES ('agents_seeded', '1')").run();
  }

  private seedRoutingRules(): void {
    const routingCount = this.db.prepare("SELECT COUNT(*) AS n FROM routing_rules").get() as {
      n: number;
    };
    if (Number(routingCount.n) > 0) return;
    const roleToTask: Array<[AgentRole, string]> = [
      ["planner", "planning"],
      ["builder", "coding"],
      ["researcher", "research"],
      ["reviewer", "review"],
    ];
    const now = new Date().toISOString();
    for (const [role, taskType] of roleToTask) {
      const agent = this.listAgents().find((a) => a.role === role);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO routing_rules (id, task_type, agent_id, model_registry_id, enabled, notes, created_at, updated_at)
           VALUES (?, ?, ?, NULL, 1, ?, ?, ?)`,
        )
        .run(
          `route-${taskType}`,
          taskType,
          agent?.id ?? null,
          `Default ${taskType} route (uses the agent's configured provider and model).`,
          now,
          now,
        );
    }
  }

  private mapAgent(row: {
    id: string;
    name: string;
    role: AgentRole;
    purpose: string;
    description: string;
    instructions: string;
    provider_id: string;
    model: string;
    model_registry_id: string | null;
    runtime_id: string | null;
    permissions: string;
    tool_permissions: string;
    project_ids: string;
    memory_access: AgentMemoryAccess;
    context_budget: number | null;
    spending_limit_usd: number | null;
    verification_policy_id: string | null;
    max_concurrency: number;
    created_at: string;
    updated_at: string;
  }): Agent {
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      purpose: row.purpose,
      description: row.description,
      instructions: row.instructions,
      providerId: row.provider_id,
      model: row.model,
      modelRegistryId: row.model_registry_id,
      runtimeId: row.runtime_id,
      permissions: parseStringArray(row.permissions),
      toolPermissions: parseToolPermissions(row.tool_permissions),
      projectIds: parseStringArray(row.project_ids),
      memoryAccess: AGENT_MEMORY_ACCESS.includes(row.memory_access) ? row.memory_access : "project",
      contextBudget: row.context_budget === null ? null : Number(row.context_budget),
      spendingLimitUsd:
        row.spending_limit_usd === null ? null : Number(row.spending_limit_usd),
      verificationPolicyId: row.verification_policy_id,
      maxConcurrency: Number(row.max_concurrency) || 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static AGENT_SELECT = `
    SELECT id, name, role, purpose, description, instructions, provider_id, model,
           model_registry_id, runtime_id, permissions, tool_permissions, project_ids,
           memory_access, context_budget, spending_limit_usd, verification_policy_id,
           max_concurrency, created_at, updated_at
    FROM agents
  `;

  listAgents(): Agent[] {
    const rows = this.db
      .prepare(`${ConversationStore.AGENT_SELECT} ORDER BY created_at ASC`)
      .all() as Array<Parameters<ConversationStore["mapAgent"]>[0]>;
    return rows.map((row) => this.mapAgent(row));
  }

  getAgent(id: string): Agent | null {
    const row = this.db
      .prepare(`${ConversationStore.AGENT_SELECT} WHERE id = ?`)
      .get(id) as Parameters<ConversationStore["mapAgent"]>[0] | undefined;
    return row ? this.mapAgent(row) : null;
  }

  createAgent(input: {
    id?: string;
    name: string;
    role: AgentRole;
    purpose?: string;
    description?: string;
    instructions?: string;
    providerId?: string;
    model?: string;
    modelRegistryId?: string | null;
    runtimeId?: string | null;
    permissions?: string[];
    toolPermissions?: Record<string, "allow" | "ask" | "deny">;
    projectIds?: string[];
    memoryAccess?: AgentMemoryAccess;
    contextBudget?: number | null;
    spendingLimitUsd?: number | null;
    verificationPolicyId?: string | null;
    maxConcurrency?: number;
  }): Agent {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO agents
           (id, name, role, purpose, description, instructions, provider_id, model,
            model_registry_id, runtime_id, permissions, tool_permissions, project_ids,
            memory_access, context_budget, spending_limit_usd, verification_policy_id,
            max_concurrency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.role,
        input.purpose ?? "",
        input.description ?? "",
        input.instructions ?? "",
        input.providerId ?? "local-qwen",
        input.model ?? "",
        input.modelRegistryId ?? null,
        input.runtimeId ?? null,
        JSON.stringify(input.permissions ?? []),
        JSON.stringify(input.toolPermissions ?? {}),
        JSON.stringify(input.projectIds ?? []),
        input.memoryAccess ?? "project",
        input.contextBudget ?? null,
        input.spendingLimitUsd ?? null,
        input.verificationPolicyId ?? null,
        input.maxConcurrency ?? 1,
        now,
        now,
      );
    return this.getAgent(id)!;
  }

  updateAgent(
    id: string,
    changes: {
      name?: string;
      role?: AgentRole;
      purpose?: string;
      description?: string;
      instructions?: string;
      providerId?: string;
      model?: string;
      modelRegistryId?: string | null;
      runtimeId?: string | null;
      permissions?: string[];
      toolPermissions?: Record<string, "allow" | "ask" | "deny">;
      projectIds?: string[];
      memoryAccess?: AgentMemoryAccess;
      contextBudget?: number | null;
      spendingLimitUsd?: number | null;
      verificationPolicyId?: string | null;
      maxConcurrency?: number;
    },
  ): Agent | null {
    const existing = this.getAgent(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agents SET name = ?, role = ?, purpose = ?, description = ?, instructions = ?,
           provider_id = ?, model = ?, model_registry_id = ?, runtime_id = ?, permissions = ?,
           tool_permissions = ?, project_ids = ?, memory_access = ?, context_budget = ?,
           spending_limit_usd = ?, verification_policy_id = ?, max_concurrency = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.role ?? existing.role,
        changes.purpose ?? existing.purpose,
        changes.description ?? existing.description,
        changes.instructions ?? existing.instructions,
        changes.providerId ?? existing.providerId,
        changes.model ?? existing.model,
        changes.modelRegistryId !== undefined ? changes.modelRegistryId : existing.modelRegistryId,
        changes.runtimeId !== undefined ? changes.runtimeId : existing.runtimeId,
        JSON.stringify(changes.permissions ?? existing.permissions),
        JSON.stringify(changes.toolPermissions ?? existing.toolPermissions),
        JSON.stringify(changes.projectIds ?? existing.projectIds),
        changes.memoryAccess ?? existing.memoryAccess,
        changes.contextBudget !== undefined ? changes.contextBudget : existing.contextBudget,
        changes.spendingLimitUsd !== undefined
          ? changes.spendingLimitUsd
          : existing.spendingLimitUsd,
        changes.verificationPolicyId !== undefined
          ? changes.verificationPolicyId
          : existing.verificationPolicyId,
        changes.maxConcurrency ?? existing.maxConcurrency,
        now,
        id,
      );
    return this.getAgent(id);
  }

  deleteAgent(id: string): boolean {
    const result = this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Memory
  // -------------------------------------------------------------------------

  private mapMemory(row: {
    id: string;
    title: string;
    content: string;
    tags: string;
    source: string;
    project_id: string | null;
    project_name: string | null;
    visibility: MemoryVisibility;
    status: string | null;
    kind: string | null;
    derived_from: string | null;
    created_at: string;
    updated_at: string;
  }): Memory {
    return {
      id: row.id,
      title: row.title,
      content: row.content,
      tags: parseStringArray(row.tags),
      source: row.source,
      projectId: row.project_id,
      projectName: row.project_name,
      visibility: row.visibility,
      status: row.status === "proposed" ? "proposed" : "active",
      kind: isMemoryKind(row.kind) ? row.kind : null,
      derivedFrom: row.derived_from ?? "",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static MEMORY_SELECT = `
    SELECT m.id, m.title, m.content, m.tags, m.source, m.project_id, p.name AS project_name,
           m.visibility, m.status, m.kind, m.derived_from, m.created_at, m.updated_at
    FROM memories m
    LEFT JOIN projects p ON p.id = m.project_id
  `;

  listMemories(filters: { q?: string; tag?: string; projectId?: string } = {}): Memory[] {
    const rows = this.db
      .prepare(`${ConversationStore.MEMORY_SELECT} ORDER BY m.updated_at DESC, m.created_at DESC`)
      .all() as Array<Parameters<ConversationStore["mapMemory"]>[0]>;
    let memories = rows.map((row) => this.mapMemory(row));
    if (filters.projectId !== undefined) {
      memories = memories.filter((m) => m.projectId === filters.projectId);
    }
    if (filters.tag) {
      const tag = filters.tag.toLowerCase();
      memories = memories.filter((m) => m.tags.some((t) => t.toLowerCase() === tag));
    }
    if (filters.q) {
      const q = filters.q.toLowerCase();
      memories = memories.filter((m) =>
        [m.title, m.content, m.source, m.projectName ?? "", ...m.tags]
          .join("\n")
          .toLowerCase()
          .includes(q),
      );
    }
    return memories;
  }

  getMemory(id: string): Memory | null {
    const row = this.db
      .prepare(`${ConversationStore.MEMORY_SELECT} WHERE m.id = ?`)
      .get(id) as Parameters<ConversationStore["mapMemory"]>[0] | undefined;
    return row ? this.mapMemory(row) : null;
  }

  createMemory(input: {
    title: string;
    content: string;
    tags?: string[];
    source?: string;
    projectId?: string | null;
    visibility?: MemoryVisibility;
    status?: MemoryStatus;
    kind?: MemoryKind | null;
    derivedFrom?: string;
    createdAt?: string;
    updatedAt?: string;
  }): Memory {
    if (input.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(input.projectId)) {
        throw new Error(`Unknown project: ${input.projectId}`);
      }
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const visibility: MemoryVisibility =
      input.visibility ?? (input.projectId ? "project" : "private");
    this.db
      .prepare(
        `INSERT INTO memories (id, title, content, tags, source, project_id, visibility, status, kind, derived_from, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.title,
        input.content,
        JSON.stringify(input.tags ?? []),
        input.source ?? "",
        input.projectId ?? null,
        visibility,
        input.status ?? "active",
        input.kind ?? null,
        input.derivedFrom ?? "",
        input.createdAt ?? now,
        input.updatedAt ?? input.createdAt ?? now,
      );
    return this.getMemory(id)!;
  }

  updateMemory(
    id: string,
    changes: {
      title?: string;
      content?: string;
      tags?: string[];
      source?: string;
      projectId?: string | null;
      visibility?: MemoryVisibility;
      status?: MemoryStatus;
      kind?: MemoryKind | null;
      derivedFrom?: string;
    },
  ): Memory | null {
    const existing = this.getMemory(id);
    if (!existing) return null;
    if (changes.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(changes.projectId)) {
        throw new Error(`Unknown project: ${changes.projectId}`);
      }
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE memories SET title = ?, content = ?, tags = ?, source = ?, project_id = ?, visibility = ?, status = ?, kind = ?, derived_from = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.title ?? existing.title,
        changes.content ?? existing.content,
        JSON.stringify(changes.tags ?? existing.tags),
        changes.source ?? existing.source,
        changes.projectId !== undefined ? changes.projectId : existing.projectId,
        changes.visibility ?? existing.visibility,
        changes.status ?? existing.status,
        changes.kind !== undefined ? changes.kind : existing.kind,
        changes.derivedFrom ?? existing.derivedFrom,
        now,
        id,
      );
    return this.getMemory(id);
  }

  deleteMemory(id: string): boolean {
    const result = this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  /**
   * Select memories that may be shared with a model for a task.
   * - global: always included
   * - project: only when the memory belongs to the requested project
   * - private: only for local targets, and only when it matches the project (or has none)
   * Remote providers/reviewers never receive private memories.
   */
  selectMemoryContext(input: {
    projectId?: string | null;
    target: "local" | "remote";
  }): Memory[] {
    const projectId = input.projectId ?? null;
    return this.listMemories().filter((m) => {
      if (m.status !== "active") return false;
      if (m.visibility === "global") return true;
      if (m.visibility === "project") {
        return projectId !== null && m.projectId === projectId;
      }
      // private
      if (input.target === "remote") return false;
      return m.projectId === null || m.projectId === projectId;
    });
  }

  // -------------------------------------------------------------------------
  // Inbox
  // -------------------------------------------------------------------------

  private mapInbox(row: {
    id: string;
    type: InboxType;
    title: string;
    message: string;
    read: number;
    created_at: string;
  }): InboxNotification {
    return {
      id: row.id,
      type: row.type,
      title: row.title,
      message: row.message,
      read: Number(row.read) === 1,
      createdAt: row.created_at,
    };
  }

  listInbox(): InboxNotification[] {
    const rows = this.db
      .prepare("SELECT id, type, title, message, read, created_at FROM inbox ORDER BY created_at DESC, id DESC")
      .all() as Array<Parameters<ConversationStore["mapInbox"]>[0]>;
    return rows.map((row) => this.mapInbox(row));
  }

  unreadInboxCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE read = 0").get() as { n: number };
    return Number(row.n);
  }

  createInbox(type: InboxType, title: string, message = ""): InboxNotification {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO inbox (id, type, title, message, read, created_at) VALUES (?, ?, ?, ?, 0, ?)")
      .run(id, type, title, message, now);
    return { id, type, title, message, read: false, createdAt: now };
  }

  markInboxRead(id: string): InboxNotification | null {
    const res = this.db.prepare("UPDATE inbox SET read = 1 WHERE id = ?").run(id);
    if (Number(res.changes) === 0) return null;
    return this.listInbox().find((n) => n.id === id) ?? null;
  }

  markAllInboxRead(): number {
    const res = this.db.prepare("UPDATE inbox SET read = 1 WHERE read = 0").run();
    return Number(res.changes);
  }

  deleteInbox(id: string): boolean {
    const res = this.db.prepare("DELETE FROM inbox WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Provider configs (non-secret mirror)
  // -------------------------------------------------------------------------

  syncProviderConfigs(providers: ProviderConfig[]): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO provider_configs (id, label, kind, base_url, model, requires_api_key, enabled, updated_at, category, description, api_key_env, runtime_id, is_builtin)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(id) DO UPDATE SET
         label = excluded.label,
         kind = excluded.kind,
         base_url = excluded.base_url,
         model = excluded.model,
         requires_api_key = excluded.requires_api_key,
         category = excluded.category,
         description = excluded.description,
         api_key_env = excluded.api_key_env,
         runtime_id = excluded.runtime_id,
         is_builtin = 1,
         updated_at = excluded.updated_at`,
    );
    for (const p of providers) {
      stmt.run(
        p.id,
        p.label,
        p.kind,
        p.baseUrl,
        p.model,
        p.requiresApiKey ? 1 : 0,
        now,
        p.category,
        p.description,
        p.apiKeyEnv ?? null,
        p.category === "local" ? "runtime-local" : "runtime-cloud",
      );
    }
  }

  listProviderConfigs(): ProviderConfigRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, label, kind, base_url, model, requires_api_key, enabled, category, description, api_key_env, runtime_id, location_class, is_builtin, updated_at
         FROM provider_configs ORDER BY id`,
      )
      .all() as Array<{
      id: string;
      label: string;
      kind: ProviderKind;
      base_url: string;
      model: string;
      requires_api_key: number;
      enabled: number;
      category: "local" | "cloud";
      description: string;
      api_key_env: string | null;
      runtime_id: string | null;
      location_class: string | null;
      is_builtin: number;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      kind: r.kind,
      baseUrl: r.base_url,
      model: r.model,
      requiresApiKey: Number(r.requires_api_key) === 1,
      enabled: Number(r.enabled) === 1,
      category: r.category,
      description: r.description,
      apiKeyEnv: r.api_key_env,
      runtimeId: r.runtime_id,
      locationClass: isLocationClass(r.location_class) ? r.location_class : null,
      isBuiltin: Number(r.is_builtin) === 1,
      updatedAt: r.updated_at,
    }));
  }

  getProviderConfig(id: string): ProviderConfigRecord | null {
    return this.listProviderConfigs().find((p) => p.id === id) ?? null;
  }

  createProviderConfig(input: {
    id: string;
    label: string;
    kind: ProviderKind;
    category: "local" | "cloud";
    baseUrl: string;
    model: string;
    requiresApiKey?: boolean;
    apiKeyEnv?: string | null;
    description?: string;
    runtimeId?: string | null;
    locationClass?: LocationClass | null;
    enabled?: boolean;
  }): ProviderConfigRecord {
    if (this.getProviderConfig(input.id)) {
      throw new Error(`Provider already exists: ${input.id}`);
    }
    if (input.runtimeId && !this.getRuntime(input.runtimeId)) {
      throw new Error(`Unknown runtime: ${input.runtimeId}`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO provider_configs (id, label, kind, base_url, model, requires_api_key, enabled, updated_at, category, description, api_key_env, runtime_id, location_class, is_builtin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        input.id,
        input.label,
        input.kind,
        input.baseUrl,
        input.model,
        input.requiresApiKey ? 1 : 0,
        input.enabled === false ? 0 : 1,
        now,
        input.category,
        input.description ?? "",
        input.apiKeyEnv ?? null,
        input.runtimeId ?? null,
        input.locationClass ?? null,
      );
    return this.getProviderConfig(input.id)!;
  }

  updateProviderConfig(
    id: string,
    changes: {
      enabled?: boolean;
      label?: string;
      kind?: ProviderKind;
      category?: "local" | "cloud";
      baseUrl?: string;
      model?: string;
      requiresApiKey?: boolean;
      apiKeyEnv?: string | null;
      description?: string;
      runtimeId?: string | null;
      locationClass?: LocationClass | null;
    },
  ): ProviderConfigRecord | null {
    const existing = this.getProviderConfig(id);
    if (!existing) return null;
    if (changes.runtimeId && !this.getRuntime(changes.runtimeId)) {
      throw new Error(`Unknown runtime: ${changes.runtimeId}`);
    }
    this.db
      .prepare(
        `UPDATE provider_configs
         SET label = ?, kind = ?, base_url = ?, model = ?, requires_api_key = ?, enabled = ?,
             category = ?, description = ?, api_key_env = ?, runtime_id = ?, location_class = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.label ?? existing.label,
        changes.kind ?? existing.kind,
        changes.baseUrl ?? existing.baseUrl,
        changes.model ?? existing.model,
        changes.requiresApiKey !== undefined
          ? changes.requiresApiKey
            ? 1
            : 0
          : existing.requiresApiKey
            ? 1
            : 0,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        changes.category ?? existing.category,
        changes.description ?? existing.description,
        changes.apiKeyEnv !== undefined ? changes.apiKeyEnv : existing.apiKeyEnv,
        changes.runtimeId !== undefined ? changes.runtimeId : existing.runtimeId,
        changes.locationClass !== undefined ? changes.locationClass : existing.locationClass,
        new Date().toISOString(),
        id,
      );
    return this.getProviderConfig(id);
  }

  deleteProviderConfig(id: string): boolean {
    const result = this.db.prepare("DELETE FROM provider_configs WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Usage + errors
  // -------------------------------------------------------------------------

  recordUsage(input: {
    requestId?: string | null;
    taskId?: string | null;
    provider: string;
    model: string;
    source: string;
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
    estimatedCostUsd?: number | null;
    reportedCostUsd?: number | null;
    costSource?: CostSource;
    latencyMs?: number | null;
    throughputTps?: number | null;
    retries?: number;
    createdAt?: string;
  }): UsageEvent {
    const now = input.createdAt ?? new Date().toISOString();
    const prompt = input.promptTokens ?? null;
    const completion = input.completionTokens ?? null;
    const total =
      input.totalTokens ??
      (prompt !== null || completion !== null ? (prompt ?? 0) + (completion ?? 0) : null);
    const estimated = input.estimatedCostUsd ?? null;
    const reported = input.reportedCostUsd ?? null;
    const costSource: CostSource =
      input.costSource ??
      (reported !== null ? "reported" : estimated !== null ? "estimated" : "unavailable");
    const latency = input.latencyMs ?? null;
    const throughput = input.throughputTps ?? null;
    const retries = input.retries ?? 0;
    const res = this.db
      .prepare(
        `INSERT INTO usage_events
           (request_id, task_id, provider, model, source, prompt_tokens, completion_tokens,
            total_tokens, estimated_cost_usd, reported_cost_usd, cost_source, latency_ms,
            throughput_tps, retries, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.requestId ?? null,
        input.taskId ?? null,
        input.provider,
        input.model,
        input.source,
        prompt,
        completion,
        total,
        estimated,
        reported,
        costSource,
        latency,
        throughput,
        retries,
        now,
      );
    return {
      id: Number(res.lastInsertRowid),
      requestId: input.requestId ?? null,
      taskId: input.taskId ?? null,
      provider: input.provider,
      model: input.model,
      source: input.source,
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: total,
      estimatedCostUsd: estimated,
      reportedCostUsd: reported,
      costSource,
      latencyMs: latency,
      throughputTps: throughput,
      retries,
      createdAt: now,
    };
  }

  listUsageEvents(limit = 100): UsageEvent[] {
    const rows = this.db
      .prepare(
        `SELECT id, request_id, task_id, provider, model, source, prompt_tokens, completion_tokens,
                total_tokens, estimated_cost_usd, reported_cost_usd, cost_source, latency_ms,
                throughput_tps, retries, created_at
         FROM usage_events ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number;
      request_id: string | null;
      task_id: string | null;
      provider: string;
      model: string;
      source: string;
      prompt_tokens: number | null;
      completion_tokens: number | null;
      total_tokens: number | null;
      estimated_cost_usd: number | null;
      reported_cost_usd: number | null;
      cost_source: CostSource;
      latency_ms: number | null;
      throughput_tps: number | null;
      retries: number;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      requestId: r.request_id,
      taskId: r.task_id,
      provider: r.provider,
      model: r.model,
      source: r.source,
      promptTokens: r.prompt_tokens === null ? null : Number(r.prompt_tokens),
      completionTokens: r.completion_tokens === null ? null : Number(r.completion_tokens),
      totalTokens: r.total_tokens === null ? null : Number(r.total_tokens),
      estimatedCostUsd: r.estimated_cost_usd === null ? null : Number(r.estimated_cost_usd),
      reportedCostUsd: r.reported_cost_usd === null ? null : Number(r.reported_cost_usd),
      costSource: r.cost_source,
      latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
      throughputTps: r.throughput_tps === null ? null : Number(r.throughput_tps),
      retries: Number(r.retries),
      createdAt: r.created_at,
    }));
  }

  usageSummary(): UsageSummary {
    const events = this.listUsageEvents(1_000_000);
    const summary: UsageSummary = {
      requests: events.length,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      pricedRequests: 0,
      estimatedCostUsd: null,
      reportedCostUsd: null,
      totalCostUsd: null,
      unknownCostRequests: 0,
      byModel: [],
    };
    const byModel = new Map<
      string,
      UsageByModel & { _latencySum: number; _latencyCount: number; _tpsSum: number; _tpsCount: number }
    >();
    let estSum = 0;
    let estCount = 0;
    let repSum = 0;
    let repCount = 0;
    let totalSum = 0;
    let totalCount = 0;
    for (const e of events) {
      summary.promptTokens += e.promptTokens ?? 0;
      summary.completionTokens += e.completionTokens ?? 0;
      summary.totalTokens += e.totalTokens ?? 0;
      const effective = e.reportedCostUsd ?? e.estimatedCostUsd;
      if (e.estimatedCostUsd !== null) {
        estSum += e.estimatedCostUsd;
        estCount += 1;
      }
      if (e.reportedCostUsd !== null) {
        repSum += e.reportedCostUsd;
        repCount += 1;
      }
      if (effective !== null) {
        totalSum += effective;
        totalCount += 1;
        summary.pricedRequests += 1;
      } else {
        summary.unknownCostRequests += 1;
      }
      const key = `${e.provider}\u0000${e.model}`;
      const entry =
        byModel.get(key) ??
        {
          provider: e.provider,
          model: e.model,
          requests: 0,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          pricedRequests: 0,
          estimatedCostUsd: null,
          reportedCostUsd: null,
          totalCostUsd: null,
          unknownCostRequests: 0,
          avgLatencyMs: null,
          avgThroughputTps: null,
          latencyMeasuredRequests: 0,
          latencyMissingRequests: 0,
          _latencySum: 0,
          _latencyCount: 0,
          _tpsSum: 0,
          _tpsCount: 0,
        };
      entry.requests += 1;
      entry.promptTokens += e.promptTokens ?? 0;
      entry.completionTokens += e.completionTokens ?? 0;
      entry.totalTokens += e.totalTokens ?? 0;
      if (e.estimatedCostUsd !== null) {
        entry.estimatedCostUsd = (entry.estimatedCostUsd ?? 0) + e.estimatedCostUsd;
      }
      if (e.reportedCostUsd !== null) {
        entry.reportedCostUsd = (entry.reportedCostUsd ?? 0) + e.reportedCostUsd;
      }
      if (effective !== null) {
        entry.pricedRequests += 1;
        entry.totalCostUsd = (entry.totalCostUsd ?? 0) + effective;
      } else {
        entry.unknownCostRequests += 1;
      }
      if (e.latencyMs !== null) {
        entry._latencySum += e.latencyMs;
        entry._latencyCount += 1;
      }
      if (e.throughputTps !== null) {
        entry._tpsSum += e.throughputTps;
        entry._tpsCount += 1;
      }
      byModel.set(key, entry);
    }
    summary.byModel = [...byModel.values()].map((entry) => {
      const { _latencySum, _latencyCount, _tpsSum, _tpsCount, ...rest } = entry;
      return {
        ...rest,
        avgLatencyMs: _latencyCount > 0 ? _latencySum / _latencyCount : null,
        avgThroughputTps: _tpsCount > 0 ? _tpsSum / _tpsCount : null,
        latencyMeasuredRequests: _latencyCount,
        latencyMissingRequests: Math.max(0, rest.requests - _latencyCount),
      };
    });
    summary.estimatedCostUsd = estCount > 0 ? estSum : null;
    summary.reportedCostUsd = repCount > 0 ? repSum : null;
    summary.totalCostUsd = totalCount > 0 ? totalSum : null;
    return summary;
  }

  usageForTask(taskId: string): {
    requests: number;
    totalCostUsd: number | null;
    unknownCostRequests: number;
  } {
    const events = this.listUsageEvents(1_000_000).filter((e) => e.taskId === taskId);
    let cost = 0;
    let known = 0;
    let unknown = 0;
    for (const e of events) {
      const effective = e.reportedCostUsd ?? e.estimatedCostUsd;
      if (effective === null) unknown += 1;
      else {
        cost += effective;
        known += 1;
      }
    }
    return { requests: events.length, totalCostUsd: known > 0 ? cost : null, unknownCostRequests: unknown };
  }

  recordError(
    provider: string | null,
    status: number | null,
    message: string,
    model: string | null = null,
  ): ErrorRecord {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        "INSERT INTO error_records (provider, model, status, message, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(provider, model, status, message, now);
    return { id: Number(res.lastInsertRowid), provider, model, status, message, createdAt: now };
  }

  listErrors(limit = 50): ErrorRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, provider, model, status, message, created_at FROM error_records ORDER BY id DESC LIMIT ?",
      )
      .all(limit) as Array<{
      id: number;
      provider: string | null;
      model: string | null;
      status: number | null;
      message: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      provider: r.provider,
      model: r.model,
      status: r.status === null ? null : Number(r.status),
      message: r.message,
      createdAt: r.created_at,
    }));
  }

  errorCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM error_records").get() as { n: number };
    return Number(row.n);
  }

  // -------------------------------------------------------------------------
  // Dashboard counts + export / backup
  // -------------------------------------------------------------------------

  dashboardCounts(): DashboardCounts {
    const count = (sql: string): number => {
      const row = this.db.prepare(sql).get() as { n: number };
      return Number(row.n);
    };
    const tasksByStatus = emptyTaskCounts();
    const statusRows = this.db
      .prepare("SELECT status, COUNT(*) AS n FROM tasks GROUP BY status")
      .all() as Array<{ status: TaskStatus; n: number }>;
    for (const row of statusRows) tasksByStatus[row.status] = Number(row.n);
    return {
      conversations: count("SELECT COUNT(*) AS n FROM conversations"),
      projects: count("SELECT COUNT(*) AS n FROM projects"),
      tasks: count("SELECT COUNT(*) AS n FROM tasks"),
      tasksByStatus,
      agents: count("SELECT COUNT(*) AS n FROM agents"),
      memories: count("SELECT COUNT(*) AS n FROM memories"),
      unreadInbox: count("SELECT COUNT(*) AS n FROM inbox WHERE read = 0"),
      inbox: count("SELECT COUNT(*) AS n FROM inbox"),
    };
  }

  // -------------------------------------------------------------------------
  // Coding agent sessions (OpenCode-backed)
  // -------------------------------------------------------------------------

  private mapCodingSession(row: {
    id: string;
    title: string;
    directory: string;
    agent: string;
    provider_id: string;
    model_id: string;
    status: string;
    latest_prompt: string;
    created_at: string;
    updated_at: string;
    recorded_input_tokens: number;
    recorded_output_tokens: number;
    recorded_cost_usd: number;
    timeout_ms: number;
    run_started_at: string | null;
    review_json: string | null;
  }): CodingSessionRecord {
    return {
      id: row.id,
      title: row.title,
      directory: row.directory,
      agent: row.agent,
      providerId: row.provider_id,
      modelId: row.model_id,
      status: row.status,
      latestPrompt: row.latest_prompt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      recordedInputTokens: Number(row.recorded_input_tokens),
      recordedOutputTokens: Number(row.recorded_output_tokens),
      recordedCostUsd: Number(row.recorded_cost_usd),
      timeoutMs: Number(row.timeout_ms),
      runStartedAt: row.run_started_at,
      review: parseReviewState(row.review_json),
    };
  }

  createCodingSession(input: {
    id: string;
    title: string;
    directory: string;
    agent: string;
    providerId: string;
    modelId: string;
    status?: string;
    latestPrompt?: string;
    timeoutMs?: number;
  }): CodingSessionRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO coding_sessions (id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at, timeout_ms, run_started_at, review_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.title,
        input.directory,
        input.agent,
        input.providerId,
        input.modelId,
        input.status ?? "idle",
        input.latestPrompt ?? "",
        now,
        now,
        input.timeoutMs ?? 120000,
        now,
        "null",
      );
    return this.getCodingSession(input.id)!;
  }

  getCodingSession(id: string): CodingSessionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at,
                recorded_input_tokens, recorded_output_tokens, recorded_cost_usd, timeout_ms, run_started_at, review_json
         FROM coding_sessions WHERE id = ?`,
      )
      .get(id) as Parameters<ConversationStore["mapCodingSession"]>[0] | undefined;
    return row ? this.mapCodingSession(row) : null;
  }

  listCodingSessions(): CodingSessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, title, directory, agent, provider_id, model_id, status, latest_prompt, created_at, updated_at,
                recorded_input_tokens, recorded_output_tokens, recorded_cost_usd, timeout_ms, run_started_at, review_json
         FROM coding_sessions ORDER BY updated_at DESC, created_at DESC`,
      )
      .all() as Array<Parameters<ConversationStore["mapCodingSession"]>[0]>;
    return rows.map((row) => this.mapCodingSession(row));
  }

  updateCodingSession(
    id: string,
    changes: {
      title?: string;
      status?: string;
      latestPrompt?: string;
      agent?: string;
      providerId?: string;
      modelId?: string;
      recordedInputTokens?: number;
      recordedOutputTokens?: number;
      recordedCostUsd?: number;
      timeoutMs?: number;
      runStartedAt?: string | null;
      review?: CodingReviewState | null;
    },
  ): CodingSessionRecord | null {
    const existing = this.getCodingSession(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE coding_sessions
         SET title = ?, status = ?, latest_prompt = ?, agent = ?, provider_id = ?, model_id = ?,
             recorded_input_tokens = ?, recorded_output_tokens = ?, recorded_cost_usd = ?,
             timeout_ms = ?, run_started_at = ?, review_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.title ?? existing.title,
        changes.status ?? existing.status,
        changes.latestPrompt ?? existing.latestPrompt,
        changes.agent ?? existing.agent,
        changes.providerId ?? existing.providerId,
        changes.modelId ?? existing.modelId,
        changes.recordedInputTokens ?? existing.recordedInputTokens,
        changes.recordedOutputTokens ?? existing.recordedOutputTokens,
        changes.recordedCostUsd ?? existing.recordedCostUsd,
        changes.timeoutMs ?? existing.timeoutMs,
        changes.runStartedAt !== undefined ? changes.runStartedAt : existing.runStartedAt,
        changes.review !== undefined ? JSON.stringify(changes.review) : JSON.stringify(existing.review),
        now,
        id,
      );
    return this.getCodingSession(id);
  }

  hasPermissionNotice(requestId: string): boolean {
    return Boolean(
      this.db.prepare("SELECT 1 FROM coding_permission_notices WHERE request_id = ?").get(requestId),
    );
  }

  markPermissionNotice(requestId: string, sessionId: string): boolean {
    if (this.hasPermissionNotice(requestId)) return false;
    this.db
      .prepare(
        "INSERT INTO coding_permission_notices (request_id, session_id, created_at) VALUES (?, ?, ?)",
      )
      .run(requestId, sessionId, new Date().toISOString());
    return true;
  }

  // -------------------------------------------------------------------------
  // Model registry
  // -------------------------------------------------------------------------

  seedModelsFromConfig(providers: ProviderConfig[], pricing: PricingTable): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO models
         (id, provider_id, model_id, label, enabled, capabilities, verified_capabilities,
          last_verified_at, settings, tags, context_limit, output_limit, supports_tools,
          supports_structured_output, supports_image_input, input_price_per_1m, output_price_per_1m,
          pricing_currency, pricing_source, runtime_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, '{}', '{}', NULL, '{}', ?, NULL, NULL, NULL, NULL, NULL, ?, ?, 'USD', ?, ?, ?, ?)`,
    );
    for (const p of providers) {
      const id = `${p.id}:${p.model}`;
      const price = pricing[p.model];
      const tags =
        p.category === "local"
          ? ["local", "open-weight"]
          : p.id === "deepseek"
            ? ["cloud", "open-weight"]
            : ["cloud", "frontier"];
      stmt.run(
        id,
        p.id,
        p.model,
        `${p.label} (${p.model})`,
        JSON.stringify(tags),
        price?.inputPer1M ?? null,
        price?.outputPer1M ?? null,
        price ? "config" : "unknown",
        p.category === "local" ? "runtime-local" : "runtime-cloud",
        now,
        now,
      );
    }
  }

  private mapModel(row: {
    id: string;
    provider_id: string;
    model_id: string;
    label: string;
    enabled: number;
    capabilities: string;
    verified_capabilities: string;
    last_verified_at: string | null;
    settings: string;
    tags: string;
    context_limit: number | null;
    output_limit: number | null;
    supports_tools: number | null;
    supports_structured_output: number | null;
    supports_image_input: number | null;
    input_price_per_1m: number | null;
    output_price_per_1m: number | null;
    pricing_currency: string;
    pricing_source: string;
    runtime_id: string | null;
    created_at: string;
    updated_at: string;
  }): ModelRecord {
    return {
      id: row.id,
      providerId: row.provider_id,
      modelId: row.model_id,
      label: row.label,
      enabled: Number(row.enabled) === 1,
      capabilities: parseJsonObject(row.capabilities),
      verifiedCapabilities: parseJsonObject(row.verified_capabilities),
      lastVerifiedAt: row.last_verified_at,
      settings: parseJsonObject(row.settings),
      tags: parseStringArray(row.tags),
      contextLimit: row.context_limit === null ? null : Number(row.context_limit),
      outputLimit: row.output_limit === null ? null : Number(row.output_limit),
      supportsTools: row.supports_tools === null ? null : Number(row.supports_tools) === 1,
      supportsStructuredOutput:
        row.supports_structured_output === null
          ? null
          : Number(row.supports_structured_output) === 1,
      supportsImageInput:
        row.supports_image_input === null || row.supports_image_input === undefined
          ? null
          : Number(row.supports_image_input) === 1,
      inputPricePer1M:
        row.input_price_per_1m === null ? null : Number(row.input_price_per_1m),
      outputPricePer1M:
        row.output_price_per_1m === null ? null : Number(row.output_price_per_1m),
      pricingCurrency: row.pricing_currency || "USD",
      pricingSource: row.pricing_source || "unknown",
      runtimeId: row.runtime_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static MODEL_SELECT = `
    SELECT id, provider_id, model_id, label, enabled, capabilities, verified_capabilities,
           last_verified_at, settings, tags, context_limit, output_limit, supports_tools,
           supports_structured_output, supports_image_input, input_price_per_1m, output_price_per_1m,
           pricing_currency, pricing_source, runtime_id, created_at, updated_at
    FROM models
  `;

  listModels(): ModelRecord[] {
    const rows = this.db
      .prepare(`${ConversationStore.MODEL_SELECT} ORDER BY provider_id ASC, label ASC`)
      .all() as Array<Parameters<ConversationStore["mapModel"]>[0]>;
    return rows.map((row) => this.mapModel(row));
  }

  getModel(id: string): ModelRecord | null {
    const row = this.db
      .prepare(`${ConversationStore.MODEL_SELECT} WHERE id = ?`)
      .get(id) as Parameters<ConversationStore["mapModel"]>[0] | undefined;
    return row ? this.mapModel(row) : null;
  }

  /** Find a model profile by provider + model identifier (first match). */
  findModel(providerId: string, modelId: string): ModelRecord | null {
    return (
      this.listModels().find((m) => m.providerId === providerId && m.modelId === modelId) ?? null
    );
  }

  createModel(input: {
    providerId: string;
    modelId: string;
    label?: string;
    enabled?: boolean;
    capabilities?: Record<string, unknown>;
    verifiedCapabilities?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    tags?: string[];
    contextLimit?: number | null;
    outputLimit?: number | null;
    supportsTools?: boolean | null;
    supportsStructuredOutput?: boolean | null;
    supportsImageInput?: boolean | null;
    inputPricePer1M?: number | null;
    outputPricePer1M?: number | null;
    pricingCurrency?: string;
    pricingSource?: string;
    runtimeId?: string | null;
  }): ModelRecord {
    if (!this.db.prepare("SELECT 1 FROM provider_configs WHERE id = ?").get(input.providerId)) {
      throw new Error(`Unknown provider: ${input.providerId}`);
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO models
           (id, provider_id, model_id, label, enabled, capabilities, verified_capabilities,
            last_verified_at, settings, tags, context_limit, output_limit, supports_tools,
            supports_structured_output, supports_image_input, input_price_per_1m, output_price_per_1m,
            pricing_currency, pricing_source, runtime_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.providerId,
        input.modelId,
        input.label?.trim() || `${input.providerId} / ${input.modelId}`,
        input.enabled === false ? 0 : 1,
        JSON.stringify(input.capabilities ?? {}),
        JSON.stringify(input.verifiedCapabilities ?? {}),
        JSON.stringify(input.settings ?? {}),
        JSON.stringify(input.tags ?? []),
        input.contextLimit ?? null,
        input.outputLimit ?? null,
        input.supportsTools === null || input.supportsTools === undefined ? null : input.supportsTools ? 1 : 0,
        input.supportsStructuredOutput === null || input.supportsStructuredOutput === undefined
          ? null
          : input.supportsStructuredOutput
            ? 1
            : 0,
        input.supportsImageInput === null || input.supportsImageInput === undefined
          ? null
          : input.supportsImageInput
            ? 1
            : 0,
        input.inputPricePer1M ?? null,
        input.outputPricePer1M ?? null,
        input.pricingCurrency || "USD",
        input.pricingSource || "unknown",
        input.runtimeId ?? null,
        now,
        now,
      );
    return this.getModel(id)!;
  }

  updateModel(
    id: string,
    changes: {
      providerId?: string;
      modelId?: string;
      label?: string;
      enabled?: boolean;
      capabilities?: Record<string, unknown>;
      verifiedCapabilities?: Record<string, unknown>;
      settings?: Record<string, unknown>;
      tags?: string[];
      contextLimit?: number | null;
      outputLimit?: number | null;
      supportsTools?: boolean | null;
      supportsStructuredOutput?: boolean | null;
      supportsImageInput?: boolean | null;
      inputPricePer1M?: number | null;
      outputPricePer1M?: number | null;
      pricingCurrency?: string;
      pricingSource?: string;
      runtimeId?: string | null;
    },
  ): ModelRecord | null {
    const existing = this.getModel(id);
    if (!existing) return null;
    if (changes.providerId) {
      if (!this.db.prepare("SELECT 1 FROM provider_configs WHERE id = ?").get(changes.providerId)) {
        throw new Error(`Unknown provider: ${changes.providerId}`);
      }
    }
    const now = new Date().toISOString();
    const boolCol = (value: boolean | null | undefined, current: boolean | null): number | null =>
      value === undefined ? (current === null ? null : current ? 1 : 0) : value === null ? null : value ? 1 : 0;
    this.db
      .prepare(
        `UPDATE models SET provider_id = ?, model_id = ?, label = ?, enabled = ?, capabilities = ?,
           verified_capabilities = ?, settings = ?, tags = ?, context_limit = ?, output_limit = ?,
           supports_tools = ?, supports_structured_output = ?, supports_image_input = ?, input_price_per_1m = ?,
           output_price_per_1m = ?, pricing_currency = ?, pricing_source = ?, runtime_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.providerId ?? existing.providerId,
        changes.modelId ?? existing.modelId,
        changes.label ?? existing.label,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        JSON.stringify(changes.capabilities ?? existing.capabilities),
        JSON.stringify(changes.verifiedCapabilities ?? existing.verifiedCapabilities),
        JSON.stringify(changes.settings ?? existing.settings),
        JSON.stringify(changes.tags ?? existing.tags),
        changes.contextLimit !== undefined ? changes.contextLimit : existing.contextLimit,
        changes.outputLimit !== undefined ? changes.outputLimit : existing.outputLimit,
        boolCol(changes.supportsTools, existing.supportsTools),
        boolCol(changes.supportsStructuredOutput, existing.supportsStructuredOutput),
        boolCol(changes.supportsImageInput, existing.supportsImageInput),
        changes.inputPricePer1M !== undefined ? changes.inputPricePer1M : existing.inputPricePer1M,
        changes.outputPricePer1M !== undefined ? changes.outputPricePer1M : existing.outputPricePer1M,
        changes.pricingCurrency ?? existing.pricingCurrency,
        changes.pricingSource ?? existing.pricingSource,
        changes.runtimeId !== undefined ? changes.runtimeId : existing.runtimeId,
        now,
        id,
      );
    return this.getModel(id);
  }

  /** Mark a capability as verified (e.g. chat after a successful model reply). */
  markModelVerified(providerId: string, modelId: string, capability = "chat"): void {
    const rows = this.db
      .prepare(
        "SELECT id, verified_capabilities FROM models WHERE provider_id = ? AND model_id = ?",
      )
      .all(providerId, modelId) as Array<{ id: string; verified_capabilities: string }>;
    const now = new Date().toISOString();
    for (const row of rows) {
      const caps = parseJsonObject(row.verified_capabilities);
      caps[capability] = true;
      this.db
        .prepare(
          "UPDATE models SET verified_capabilities = ?, last_verified_at = ?, updated_at = ? WHERE id = ?",
        )
        .run(JSON.stringify(caps), now, now, row.id);
    }
  }

  getModelObservations(providerId: string, modelId: string): ModelObservations {
    const usage = this.db
      .prepare(
        `SELECT COUNT(*) AS requests,
                AVG(latency_ms) AS avg_latency,
                AVG(throughput_tps) AS avg_tps,
                SUM(estimated_cost_usd) AS est_cost,
                SUM(reported_cost_usd) AS rep_cost,
                SUM(COALESCE(reported_cost_usd, estimated_cost_usd)) AS total_cost,
                SUM(CASE WHEN reported_cost_usd IS NULL AND estimated_cost_usd IS NULL THEN 1 ELSE 0 END) AS unknown_cost
         FROM usage_events WHERE provider = ? AND model = ?`,
      )
      .get(providerId, modelId) as {
      requests: number;
      avg_latency: number | null;
      avg_tps: number | null;
      est_cost: number | null;
      rep_cost: number | null;
      total_cost: number | null;
      unknown_cost: number | null;
    };
    const errors = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM error_records WHERE provider = ? AND (model = ? OR model IS NULL)",
      )
      .get(providerId, modelId) as { n: number };
    return {
      requests: Number(usage.requests ?? 0),
      successes: Number(usage.requests ?? 0),
      failures: Number(errors.n ?? 0),
      avgLatencyMs: usage.avg_latency === null ? null : Number(usage.avg_latency),
      avgThroughputTps: usage.avg_tps === null ? null : Number(usage.avg_tps),
      estimatedCostUsd: usage.est_cost === null ? null : Number(usage.est_cost),
      reportedCostUsd: usage.rep_cost === null ? null : Number(usage.rep_cost),
      totalCostUsd: usage.total_cost === null ? null : Number(usage.total_cost),
      unknownCostRequests: Number(usage.unknown_cost ?? 0),
    };
  }

  /**
   * Measured-evidence aggregation over recorded coding-task outcomes,
   * deterministic check results, and linked usage cost/latency. Task type is
   * derived from the executing agent's role (planner→planning, builder→
   * coding, researcher→research, reviewer→review). Bounded to the most
   * recent 2000 executed tasks / 5000 coding usage events; no task content
   * is read beyond check statuses and numeric usage fields.
   */
  getRoutingOutcomeEvidence(projectId?: string | null): RoutingOutcomeSummary[] {
    const roleToTaskType: Record<string, string> = {
      planner: "planning",
      builder: "coding",
      researcher: "research",
      reviewer: "review",
    };
    type Row = {
      session_id: string;
      provider_id: string;
      model_id: string;
      session_status: string;
      review_json: string;
      success_checks: string;
      role: string;
    };
    const rows = this.db
      .prepare(
        `SELECT s.id AS session_id, s.provider_id, s.model_id, s.status AS session_status,
                s.review_json, t.success_checks, a.role
         FROM tasks t
         JOIN agents a ON a.id = t.agent_id
         JOIN coding_sessions s ON s.id = t.execution_session_id
         WHERE t.execution_session_id IS NOT NULL ${projectId ? "AND t.project_id = ?" : ""}
         ORDER BY t.created_at DESC
         LIMIT 2000`,
      )
      .all(...(projectId ? [projectId] : [])) as Row[];

    const usageBySession = new Map<string, { reported: number | null; estimated: number | null; latencyMs: number | null }>();
    const usageRows = this.db
      .prepare(
        `SELECT task_id, reported_cost_usd, estimated_cost_usd, latency_ms
         FROM usage_events WHERE source = 'opencode-coding-agent' ORDER BY id DESC LIMIT 5000`,
      )
      .all() as Array<{ task_id: string | null; reported_cost_usd: number | null; estimated_cost_usd: number | null; latency_ms: number | null }>;
    for (const u of usageRows) {
      if (!u.task_id || usageBySession.has(u.task_id)) continue;
      usageBySession.set(u.task_id, {
        reported: u.reported_cost_usd === null ? null : Number(u.reported_cost_usd),
        estimated: u.estimated_cost_usd === null ? null : Number(u.estimated_cost_usd),
        latencyMs: u.latency_ms === null ? null : Number(u.latency_ms),
      });
    }

    interface Acc {
      providerId: string;
      modelId: string;
      taskType: string;
      runs: number;
      verifiedPass: number;
      checkFailed: number;
      unverified: number;
      executionFailed: number;
      reportedCostUsd: number | null;
      estimatedCostUsd: number | null;
      costKnownRuns: number;
      latencyMeasuredRuns: number;
      latencySum: number;
    }
    const groups = new Map<string, Acc>();
    for (const row of rows) {
      const taskType = roleToTaskType[row.role] ?? row.role;
      const key = `${row.provider_id}\u0000${row.model_id}\u0000${taskType}`;
      const acc =
        groups.get(key) ??
        {
          providerId: row.provider_id,
          modelId: row.model_id,
          taskType,
          runs: 0,
          verifiedPass: 0,
          checkFailed: 0,
          unverified: 0,
          executionFailed: 0,
          reportedCostUsd: null,
          estimatedCostUsd: null,
          costKnownRuns: 0,
          latencyMeasuredRuns: 0,
          latencySum: 0,
        };
      groups.set(key, acc);
      acc.runs += 1;

      let stated: string[] = [];
      try {
        const parsed: unknown = JSON.parse(row.success_checks);
        if (Array.isArray(parsed)) stated = parsed.filter((v): v is string => typeof v === "string");
      } catch {
        stated = [];
      }
      let recorded = new Map<string, string>();
      try {
        const review: unknown = JSON.parse(row.review_json);
        if (review && typeof review === "object") {
          const checks = (review as { checks?: unknown }).checks;
          if (Array.isArray(checks)) {
            for (const c of checks) {
              if (c && typeof c === "object") {
                const rec = c as { script?: unknown; status?: unknown };
                if (typeof rec.script === "string" && typeof rec.status === "string") {
                  recorded.set(rec.script, rec.status);
                }
              }
            }
          }
        }
      } catch {
        recorded = new Map();
      }
      if (row.session_status === "failed" || row.session_status === "interrupted") {
        acc.executionFailed += 1;
      } else if (stated.length === 0) {
        acc.unverified += 1;
      } else if (stated.every((s) => recorded.get(s) === "passed")) {
        acc.verifiedPass += 1;
      } else if (stated.some((s) => recorded.get(s) === "failed" || recorded.get(s) === "error")) {
        acc.checkFailed += 1;
      } else {
        acc.unverified += 1;
      }

      const usage = usageBySession.get(row.session_id);
      if (usage && (usage.reported !== null || usage.estimated !== null)) {
        acc.costKnownRuns += 1;
        if (usage.reported !== null) acc.reportedCostUsd = (acc.reportedCostUsd ?? 0) + usage.reported;
        if (usage.estimated !== null) acc.estimatedCostUsd = (acc.estimatedCostUsd ?? 0) + usage.estimated;
      }
      if (usage && usage.latencyMs !== null) {
        acc.latencyMeasuredRuns += 1;
        acc.latencySum += usage.latencyMs;
      }
    }

    return [...groups.values()]
      .map((acc) => {
        const measuredOutcomes = acc.verifiedPass + acc.checkFailed;
        return {
          providerId: acc.providerId,
          modelId: acc.modelId,
          taskType: acc.taskType,
          runs: acc.runs,
          verifiedPass: acc.verifiedPass,
          checkFailed: acc.checkFailed,
          unverified: acc.unverified,
          executionFailed: acc.executionFailed,
          measuredOutcomes,
          passRate: measuredOutcomes > 0 ? acc.verifiedPass / measuredOutcomes : null,
          verifiedSuccessRate: acc.runs > 0 ? acc.verifiedPass / acc.runs : null,
          avgCostPerVerifiedSuccessUsd:
            acc.verifiedPass > 0
              ? ((acc.reportedCostUsd ?? 0) + (acc.estimatedCostUsd ?? 0)) / acc.verifiedPass
              : null,
          mixedOutcomes: acc.verifiedPass > 0 && acc.checkFailed > 0,
          reportedCostUsd: acc.reportedCostUsd,
          estimatedCostUsd: acc.estimatedCostUsd,
          unknownCostRequests: Math.max(0, acc.runs - acc.costKnownRuns),
          latencyMeasuredRuns: acc.latencyMeasuredRuns,
          latencyMissingRuns: Math.max(0, acc.runs - acc.latencyMeasuredRuns),
          avgLatencyMs: acc.latencyMeasuredRuns > 0 ? acc.latencySum / acc.latencyMeasuredRuns : null,
        };
      })
      .sort(
        (a, b) =>
          a.taskType.localeCompare(b.taskType) ||
          a.providerId.localeCompare(b.providerId) ||
          a.modelId.localeCompare(b.modelId),
      );
  }

  deleteModel(id: string): boolean {
    const result = this.db.prepare("DELETE FROM models WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Runtime registry
  // -------------------------------------------------------------------------

  private mapRuntime(row: {
    id: string;
    name: string;
    kind: RuntimeKind;
    address: string;
    enabled: number;
    notes: string;
    created_at: string;
    updated_at: string;
  }): RuntimeRecord {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      address: row.address,
      enabled: Number(row.enabled) === 1,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listRuntimes(): RuntimeRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, kind, address, enabled, notes, created_at, updated_at FROM runtimes ORDER BY created_at ASC, id ASC",
      )
      .all() as Array<Parameters<ConversationStore["mapRuntime"]>[0]>;
    return rows.map((row) => this.mapRuntime(row));
  }

  getRuntime(id: string): RuntimeRecord | null {
    const row = this.db
      .prepare(
        "SELECT id, name, kind, address, enabled, notes, created_at, updated_at FROM runtimes WHERE id = ?",
      )
      .get(id) as Parameters<ConversationStore["mapRuntime"]>[0] | undefined;
    return row ? this.mapRuntime(row) : null;
  }

  createRuntime(input: {
    name: string;
    kind: RuntimeKind;
    address?: string;
    enabled?: boolean;
    notes?: string;
  }): RuntimeRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO runtimes (id, name, kind, address, enabled, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.kind,
        input.address ?? "",
        input.enabled === false ? 0 : 1,
        input.notes ?? "",
        now,
        now,
      );
    return this.getRuntime(id)!;
  }

  updateRuntime(
    id: string,
    changes: {
      name?: string;
      kind?: RuntimeKind;
      address?: string;
      enabled?: boolean;
      notes?: string;
    },
  ): RuntimeRecord | null {
    const existing = this.getRuntime(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE runtimes SET name = ?, kind = ?, address = ?, enabled = ?, notes = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.kind ?? existing.kind,
        changes.address ?? existing.address,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        changes.notes ?? existing.notes,
        now,
        id,
      );
    return this.getRuntime(id);
  }

  deleteRuntime(id: string): boolean {
    const result = this.db.prepare("DELETE FROM runtimes WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Tools / plugins / MCP registry
  // -------------------------------------------------------------------------

  private mapTool(row: {
    id: string;
    name: string;
    kind: ToolKind;
    enabled: number;
    permissions: string;
    config: string;
    description: string;
    created_at: string;
    updated_at: string;
  }): ToolRecord {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      enabled: Number(row.enabled) === 1,
      permissions: parseJsonObject(row.permissions),
      config: parseJsonObject(row.config),
      description: row.description,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listTools(): ToolRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, kind, enabled, permissions, config, description, created_at, updated_at FROM tools ORDER BY created_at ASC, name ASC",
      )
      .all() as Array<Parameters<ConversationStore["mapTool"]>[0]>;
    return rows.map((row) => this.mapTool(row));
  }

  getTool(id: string): ToolRecord | null {
    const row = this.db
      .prepare(
        "SELECT id, name, kind, enabled, permissions, config, description, created_at, updated_at FROM tools WHERE id = ?",
      )
      .get(id) as Parameters<ConversationStore["mapTool"]>[0] | undefined;
    return row ? this.mapTool(row) : null;
  }

  createTool(input: {
    name: string;
    kind: ToolKind;
    enabled?: boolean;
    permissions?: Record<string, unknown>;
    config?: Record<string, unknown>;
    description?: string;
  }): ToolRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO tools (id, name, kind, enabled, permissions, config, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.kind,
        input.enabled === false ? 0 : 1,
        JSON.stringify(input.permissions ?? {}),
        JSON.stringify(input.config ?? {}),
        input.description ?? "",
        now,
        now,
      );
    return this.getTool(id)!;
  }

  updateTool(
    id: string,
    changes: {
      name?: string;
      kind?: ToolKind;
      enabled?: boolean;
      permissions?: Record<string, unknown>;
      config?: Record<string, unknown>;
      description?: string;
    },
  ): ToolRecord | null {
    const existing = this.getTool(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE tools SET name = ?, kind = ?, enabled = ?, permissions = ?, config = ?, description = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.kind ?? existing.kind,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        JSON.stringify(changes.permissions ?? existing.permissions),
        JSON.stringify(changes.config ?? existing.config),
        changes.description ?? existing.description,
        now,
        id,
      );
    return this.getTool(id);
  }

  deleteTool(id: string): boolean {
    const result = this.db.prepare("DELETE FROM tools WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Unified integration registry (MCP, OpenCode, local executables, services, remote APIs, plugins)
  // -------------------------------------------------------------------------

  private mapIntegration(row: {
    id: string;
    name: string;
    kind: IntegrationKind;
    transport: string;
    endpoint: string;
    command: string;
    auth_type: string;
    auth_env: string | null;
    capabilities: string;
    permissions: string;
    config: string;
    installed: number;
    configured: number;
    enabled: number;
    last_state: string;
    last_message: string;
    last_checked_at: string | null;
    created_at: string;
    updated_at: string;
  }): IntegrationRecord {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      transport: row.transport,
      endpoint: row.endpoint,
      command: row.command,
      authType: row.auth_type,
      authEnv: row.auth_env,
      capabilities: parseStringArray(row.capabilities),
      permissions: parseJsonObject(row.permissions),
      config: parseJsonObject(row.config),
      installed: Number(row.installed) === 1,
      configured: Number(row.configured) === 1,
      enabled: Number(row.enabled) === 1,
      lastState: row.last_state,
      lastMessage: row.last_message,
      lastCheckedAt: row.last_checked_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static INTEGRATION_SELECT = `
    SELECT id, name, kind, transport, endpoint, command, auth_type, auth_env, capabilities,
           permissions, config, installed, configured, enabled, last_state, last_message,
           last_checked_at, created_at, updated_at
    FROM integrations
  `;

  listIntegrations(): IntegrationRecord[] {
    const rows = this.db
      .prepare(`${ConversationStore.INTEGRATION_SELECT} ORDER BY created_at ASC, id ASC`)
      .all() as Array<Parameters<ConversationStore["mapIntegration"]>[0]>;
    return rows.map((row) => this.mapIntegration(row));
  }

  getIntegration(id: string): IntegrationRecord | null {
    const row = this.db
      .prepare(`${ConversationStore.INTEGRATION_SELECT} WHERE id = ?`)
      .get(id) as Parameters<ConversationStore["mapIntegration"]>[0] | undefined;
    return row ? this.mapIntegration(row) : null;
  }

  createIntegration(input: {
    id?: string;
    name: string;
    kind: IntegrationKind;
    transport?: string;
    endpoint?: string;
    command?: string;
    authType?: string;
    authEnv?: string | null;
    capabilities?: string[];
    permissions?: Record<string, unknown>;
    config?: Record<string, unknown>;
    installed?: boolean;
    configured?: boolean;
    enabled?: boolean;
  }): IntegrationRecord {
    const id = input.id ?? randomUUID();
    if (this.getIntegration(id)) throw new Error(`Integration already exists: ${id}`);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO integrations
           (id, name, kind, transport, endpoint, command, auth_type, auth_env, capabilities,
            permissions, config, installed, configured, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.kind,
        input.transport ?? "none",
        input.endpoint ?? "",
        input.command ?? "",
        input.authType ?? "none",
        input.authEnv ?? null,
        JSON.stringify(input.capabilities ?? []),
        JSON.stringify(input.permissions ?? {}),
        JSON.stringify(input.config ?? {}),
        input.installed === false ? 0 : 1,
        input.configured === false ? 0 : 1,
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    return this.getIntegration(id)!;
  }

  updateIntegration(
    id: string,
    changes: {
      name?: string;
      kind?: IntegrationKind;
      transport?: string;
      endpoint?: string;
      command?: string;
      authType?: string;
      authEnv?: string | null;
      capabilities?: string[];
      permissions?: Record<string, unknown>;
      config?: Record<string, unknown>;
      installed?: boolean;
      configured?: boolean;
      enabled?: boolean;
      lastState?: string;
      lastMessage?: string;
      lastCheckedAt?: string | null;
    },
  ): IntegrationRecord | null {
    const existing = this.getIntegration(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE integrations SET name = ?, kind = ?, transport = ?, endpoint = ?, command = ?,
           auth_type = ?, auth_env = ?, capabilities = ?, permissions = ?, config = ?,
           installed = ?, configured = ?, enabled = ?, last_state = ?, last_message = ?,
           last_checked_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.kind ?? existing.kind,
        changes.transport ?? existing.transport,
        changes.endpoint ?? existing.endpoint,
        changes.command ?? existing.command,
        changes.authType ?? existing.authType,
        changes.authEnv !== undefined ? changes.authEnv : existing.authEnv,
        JSON.stringify(changes.capabilities ?? existing.capabilities),
        JSON.stringify(changes.permissions ?? existing.permissions),
        JSON.stringify(changes.config ?? existing.config),
        changes.installed !== undefined ? (changes.installed ? 1 : 0) : existing.installed ? 1 : 0,
        changes.configured !== undefined ? (changes.configured ? 1 : 0) : existing.configured ? 1 : 0,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        changes.lastState ?? existing.lastState,
        changes.lastMessage ?? existing.lastMessage,
        changes.lastCheckedAt !== undefined ? changes.lastCheckedAt : existing.lastCheckedAt,
        now,
        id,
      );
    return this.getIntegration(id);
  }

  deleteIntegration(id: string): boolean {
    const result = this.db.prepare("DELETE FROM integrations WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Verification policies
  // -------------------------------------------------------------------------

  private mapVerificationPolicy(row: {
    id: string;
    name: string;
    enabled: number;
    trigger: VerificationTrigger;
    model_registry_id: string | null;
    reviewer_agent_id: string | null;
    evidence_required: number;
    allow_remote_review: number;
    timeout_ms: number;
    notes: string;
    created_at: string;
    updated_at: string;
  }): VerificationPolicy {
    return {
      id: row.id,
      name: row.name,
      enabled: Number(row.enabled) === 1,
      trigger: row.trigger,
      modelRegistryId: row.model_registry_id,
      reviewerAgentId: row.reviewer_agent_id,
      evidenceRequired: Number(row.evidence_required) === 1,
      allowRemoteReview: Number(row.allow_remote_review) === 1,
      timeoutMs: Number(row.timeout_ms),
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static VERIFICATION_SELECT = `
    SELECT id, name, enabled, trigger, model_registry_id, reviewer_agent_id,
           evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at
    FROM verification_policies
  `;

  listVerificationPolicies(): VerificationPolicy[] {
    const rows = this.db
      .prepare(`${ConversationStore.VERIFICATION_SELECT} ORDER BY created_at ASC, id ASC`)
      .all() as Array<Parameters<ConversationStore["mapVerificationPolicy"]>[0]>;
    return rows.map((row) => this.mapVerificationPolicy(row));
  }

  getVerificationPolicy(id: string): VerificationPolicy | null {
    const row = this.db
      .prepare(`${ConversationStore.VERIFICATION_SELECT} WHERE id = ?`)
      .get(id) as Parameters<ConversationStore["mapVerificationPolicy"]>[0] | undefined;
    return row ? this.mapVerificationPolicy(row) : null;
  }

  createVerificationPolicy(input: {
    name: string;
    enabled?: boolean;
    trigger?: VerificationTrigger;
    modelRegistryId?: string | null;
    reviewerAgentId?: string | null;
    evidenceRequired?: boolean;
    allowRemoteReview?: boolean;
    timeoutMs?: number;
    notes?: string;
  }): VerificationPolicy {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO verification_policies
           (id, name, enabled, trigger, model_registry_id, reviewer_agent_id, evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.enabled ? 1 : 0,
        input.trigger ?? "on_request",
        input.modelRegistryId ?? null,
        input.reviewerAgentId ?? null,
        input.evidenceRequired === false ? 0 : 1,
        input.allowRemoteReview ? 1 : 0,
        input.timeoutMs ?? 120000,
        input.notes ?? "",
        now,
        now,
      );
    return this.getVerificationPolicy(id)!;
  }

  updateVerificationPolicy(
    id: string,
    changes: {
      name?: string;
      enabled?: boolean;
      trigger?: VerificationTrigger;
      modelRegistryId?: string | null;
      reviewerAgentId?: string | null;
      evidenceRequired?: boolean;
      allowRemoteReview?: boolean;
      timeoutMs?: number;
      notes?: string;
    },
  ): VerificationPolicy | null {
    const existing = this.getVerificationPolicy(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE verification_policies
         SET name = ?, enabled = ?, trigger = ?, model_registry_id = ?, reviewer_agent_id = ?,
             evidence_required = ?, allow_remote_review = ?, timeout_ms = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.enabled !== undefined ? (changes.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        changes.trigger ?? existing.trigger,
        changes.modelRegistryId !== undefined ? changes.modelRegistryId : existing.modelRegistryId,
        changes.reviewerAgentId !== undefined ? changes.reviewerAgentId : existing.reviewerAgentId,
        changes.evidenceRequired !== undefined
          ? changes.evidenceRequired
            ? 1
            : 0
          : existing.evidenceRequired
            ? 1
            : 0,
        changes.allowRemoteReview !== undefined
          ? changes.allowRemoteReview
            ? 1
            : 0
          : existing.allowRemoteReview
            ? 1
            : 0,
        changes.timeoutMs ?? existing.timeoutMs,
        changes.notes ?? existing.notes,
        now,
        id,
      );
    return this.getVerificationPolicy(id);
  }

  deleteVerificationPolicy(id: string): boolean {
    const result = this.db.prepare("DELETE FROM verification_policies WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Routing rules
  // -------------------------------------------------------------------------

  private mapRoutingRule(row: {
    id: string;
    task_type: string;
    agent_id: string | null;
    model_registry_id: string | null;
    strategy: RoutingStrategy;
    requirements: string;
    fallback_model_ids: string;
    enabled: number;
    notes: string;
    created_at: string;
    updated_at: string;
  }): RoutingRule {
    return {
      id: row.id,
      taskType: row.task_type,
      agentId: row.agent_id,
      modelRegistryId: row.model_registry_id,
      strategy: row.strategy || "manual",
      requirements: parseJsonObject(row.requirements),
      fallbackModelIds: parseStringArray(row.fallback_model_ids),
      enabled: Number(row.enabled) === 1,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private static ROUTING_SELECT = `
    SELECT id, task_type, agent_id, model_registry_id, strategy, requirements, fallback_model_ids,
           enabled, notes, created_at, updated_at
    FROM routing_rules
  `;

  listRoutingRules(): RoutingRule[] {
    const rows = this.db
      .prepare(`${ConversationStore.ROUTING_SELECT} ORDER BY created_at ASC, id ASC`)
      .all() as Array<Parameters<ConversationStore["mapRoutingRule"]>[0]>;
    return rows.map((row) => this.mapRoutingRule(row));
  }

  getRoutingRule(id: string): RoutingRule | null {
    const row = this.db
      .prepare(`${ConversationStore.ROUTING_SELECT} WHERE id = ?`)
      .get(id) as Parameters<ConversationStore["mapRoutingRule"]>[0] | undefined;
    return row ? this.mapRoutingRule(row) : null;
  }

  createRoutingRule(input: {
    taskType: string;
    agentId?: string | null;
    modelRegistryId?: string | null;
    strategy?: RoutingStrategy;
    requirements?: Record<string, unknown>;
    fallbackModelIds?: string[];
    enabled?: boolean;
    notes?: string;
  }): RoutingRule {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO routing_rules
           (id, task_type, agent_id, model_registry_id, strategy, requirements, fallback_model_ids, enabled, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.taskType,
        input.agentId ?? null,
        input.modelRegistryId ?? null,
        input.strategy ?? "manual",
        JSON.stringify(input.requirements ?? {}),
        JSON.stringify(input.fallbackModelIds ?? []),
        input.enabled === false ? 0 : 1,
        input.notes ?? "",
        now,
        now,
      );
    return this.getRoutingRule(id)!;
  }

  updateRoutingRule(
    id: string,
    changes: {
      taskType?: string;
      agentId?: string | null;
      modelRegistryId?: string | null;
      strategy?: RoutingStrategy;
      requirements?: Record<string, unknown>;
      fallbackModelIds?: string[];
      enabled?: boolean;
      notes?: string;
    },
  ): RoutingRule | null {
    const existing = this.getRoutingRule(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE routing_rules
         SET task_type = ?, agent_id = ?, model_registry_id = ?, strategy = ?, requirements = ?,
             fallback_model_ids = ?, enabled = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        changes.taskType ?? existing.taskType,
        changes.agentId !== undefined ? changes.agentId : existing.agentId,
        changes.modelRegistryId !== undefined
          ? changes.modelRegistryId
          : existing.modelRegistryId,
        changes.strategy ?? existing.strategy,
        JSON.stringify(changes.requirements ?? existing.requirements),
        JSON.stringify(changes.fallbackModelIds ?? existing.fallbackModelIds),
        changes.enabled !== undefined
          ? changes.enabled
            ? 1
            : 0
          : existing.enabled
            ? 1
            : 0,
        changes.notes ?? existing.notes,
        now,
        id,
      );
    return this.getRoutingRule(id);
  }

  deleteRoutingRule(id: string): boolean {
    const result = this.db.prepare("DELETE FROM routing_rules WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------------------
  // Orchestration settings
  // -------------------------------------------------------------------------

  getOrchestrationSettings(): OrchestrationSettings {
    const row = this.db
      .prepare(
        "SELECT id, max_parallel_sessions, default_timeout_ms, spending_limit_usd, per_task_spending_limit_usd, max_delegation_depth, updated_at FROM orchestration_settings WHERE id = 'default'",
      )
      .get() as
      | {
          id: string;
          max_parallel_sessions: number;
          default_timeout_ms: number;
          spending_limit_usd: number | null;
          per_task_spending_limit_usd: number | null;
          max_delegation_depth: number;
          updated_at: string;
        }
      | undefined;
    if (!row) {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO orchestration_settings (id, max_parallel_sessions, default_timeout_ms, spending_limit_usd, per_task_spending_limit_usd, max_delegation_depth, updated_at)
           VALUES ('default', 1, 120000, NULL, NULL, 2, ?)`,
        )
        .run(now);
      return {
        id: "default",
        maxParallelSessions: 1,
        defaultTimeoutMs: 120000,
        spendingLimitUsd: null,
        perTaskSpendingLimitUsd: null,
        maxDelegationDepth: 2,
        updatedAt: now,
      };
    }
    return {
      id: row.id,
      maxParallelSessions: Number(row.max_parallel_sessions),
      defaultTimeoutMs: Number(row.default_timeout_ms),
      spendingLimitUsd:
        row.spending_limit_usd === null ? null : Number(row.spending_limit_usd),
      perTaskSpendingLimitUsd:
        row.per_task_spending_limit_usd === null
          ? null
          : Number(row.per_task_spending_limit_usd),
      maxDelegationDepth: Number(row.max_delegation_depth ?? 2),
      updatedAt: row.updated_at,
    };
  }

  updateOrchestrationSettings(changes: {
    maxParallelSessions?: number;
    defaultTimeoutMs?: number;
    spendingLimitUsd?: number | null;
    perTaskSpendingLimitUsd?: number | null;
    maxDelegationDepth?: number;
  }): OrchestrationSettings {
    const existing = this.getOrchestrationSettings();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE orchestration_settings
         SET max_parallel_sessions = ?, default_timeout_ms = ?, spending_limit_usd = ?,
             per_task_spending_limit_usd = ?, max_delegation_depth = ?, updated_at = ?
         WHERE id = 'default'`,
      )
      .run(
        changes.maxParallelSessions ?? existing.maxParallelSessions,
        changes.defaultTimeoutMs ?? existing.defaultTimeoutMs,
        changes.spendingLimitUsd !== undefined
          ? changes.spendingLimitUsd
          : existing.spendingLimitUsd,
        changes.perTaskSpendingLimitUsd !== undefined
          ? changes.perTaskSpendingLimitUsd
          : existing.perTaskSpendingLimitUsd,
        changes.maxDelegationDepth ?? existing.maxDelegationDepth,
        now,
      );
    return this.getOrchestrationSettings();
  }

  /**
   * Safely import a ZenAgentic JSON export (the `data` object produced by
   * exportData). Never touches the database file itself; runs in one
   * transaction. "merge" keeps existing rows and inserts missing ones;
   * "replace" clears workspace data first (callers must require confirmation).
   */
  importData(
    data: Record<string, unknown>,
    options: { mode?: "merge" | "replace" } = {},
  ): { mode: "merge" | "replace"; counts: ImportCounts } {
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new Error("Invalid export data: expected a JSON object");
    }
    if (data.schemaVersion !== undefined) {
      const version = data.schemaVersion;
      if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
        throw new Error('Invalid export data: "schemaVersion" must be a positive integer');
      }
      if (version > SCHEMA_VERSION) {
        throw new Error(
          `Unsupported export schema version ${version}; this build supports up to ${SCHEMA_VERSION}.`,
        );
      }
    }
    const knownKeys = [
      "conversations",
      "projects",
      "tasks",
      "agents",
      "memories",
      "inbox",
      "providerConfigs",
      "usageEvents",
      "errors",
      "codingSessions",
      "models",
      "runtimes",
      "tools",
      "verificationPolicies",
      "routingRules",
      "orchestrationSettings",
      "integrations",
      "remoteTasks",
    ];
    if (!knownKeys.some((key) => key in data)) {
      throw new Error("Invalid export data: no recognized ZenAgentic collections found");
    }
    const mode: "merge" | "replace" = options.mode === "replace" ? "replace" : "merge";
    const collection = (key: string): Array<Record<string, unknown>> | null => {
      const value = data[key];
      if (value === undefined || value === null) return null;
      if (!Array.isArray(value)) {
        throw new Error(`Invalid export data: "${key}" must be an array`);
      }
      return value.map((entry) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
          throw new Error(`Invalid export data: "${key}" entries must be objects`);
        }
        return entry as Record<string, unknown>;
      });
    };

    const counts: ImportCounts = {
      conversations: 0,
      messages: 0,
      projects: 0,
      agents: 0,
      tasks: 0,
      taskEvents: 0,
      memories: 0,
      inbox: 0,
      providerConfigs: 0,
      usageEvents: 0,
      errors: 0,
      codingSessions: 0,
      models: 0,
      runtimes: 0,
      tools: 0,
      verificationPolicies: 0,
      routingRules: 0,
      integrations: 0,
      remoteTasks: 0,
      remoteTaskEvents: 0,
    };

    const conversations = collection("conversations");
    const projects = collection("projects");
    const agents = collection("agents");
    const tasks = collection("tasks");
    const memories = collection("memories");
    const inbox = collection("inbox");
    const providerConfigs = collection("providerConfigs");
    const usageEvents = collection("usageEvents");
    const errors = collection("errors");
    const codingSessions = collection("codingSessions");
    const models = collection("models");
    const runtimes = collection("runtimes");
    const tools = collection("tools");
    const verificationPolicies = collection("verificationPolicies");
    const routingRules = collection("routingRules");
    const integrations = collection("integrations");
    const remoteTasks = collection("remoteTasks");

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (mode === "replace") {
        this.db.exec(`
          DELETE FROM messages;
          DELETE FROM conversations;
          DELETE FROM task_events;
          DELETE FROM tasks;
          DELETE FROM projects;
          DELETE FROM memories;
          DELETE FROM inbox;
          DELETE FROM coding_permission_notices;
          DELETE FROM coding_sessions;
          DELETE FROM usage_events;
          DELETE FROM error_records;
          DELETE FROM agents;
        `);
        if (models !== null) this.db.exec("DELETE FROM models;");
        if (runtimes !== null) this.db.exec("DELETE FROM runtimes;");
        if (tools !== null) this.db.exec("DELETE FROM tools;");
        if (verificationPolicies !== null) this.db.exec("DELETE FROM verification_policies;");
        if (routingRules !== null) this.db.exec("DELETE FROM routing_rules;");
        if (providerConfigs !== null) this.db.exec("DELETE FROM provider_configs;");
        if (integrations !== null) this.db.exec("DELETE FROM integrations;");
        if (remoteTasks !== null) this.db.exec("DELETE FROM remote_task_events; DELETE FROM remote_tasks;");
      }

      // Runtimes
      if (runtimes) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO runtimes (id, name, kind, address, enabled, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of runtimes) {
          const id = importText(row, "id", "runtimes");
          const name = importText(row, "name", "runtimes");
          const kind = importText(row, "kind", "runtimes");
          if (!RUNTIME_KINDS.includes(kind as RuntimeKind)) {
            throw new Error(`Invalid export data: unknown runtime kind "${kind}"`);
          }
          const now = new Date().toISOString();
          counts.runtimes += Number(
            stmt.run(
              id,
              name,
              kind,
              importTextOr(row.address, ""),
              importBoolInt(row.enabled, true),
              importTextOr(row.notes, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Provider configs (non-secret only; always upserted so enabled flags restore)
      if (providerConfigs) {
        const stmt = this.db.prepare(
          `INSERT INTO provider_configs
             (id, label, kind, base_url, model, requires_api_key, enabled, updated_at, category, description, api_key_env, runtime_id, location_class)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             label = excluded.label, kind = excluded.kind, base_url = excluded.base_url,
             model = excluded.model, requires_api_key = excluded.requires_api_key,
             enabled = excluded.enabled, updated_at = excluded.updated_at,
             category = excluded.category, description = excluded.description,
             api_key_env = excluded.api_key_env, runtime_id = excluded.runtime_id,
             location_class = excluded.location_class`,
        );
        for (const row of providerConfigs) {
          const id = importText(row, "id", "providerConfigs");
          const label = importText(row, "label", "providerConfigs");
          const kind = importText(row, "kind", "providerConfigs");
          if (kind !== "openai-compatible" && kind !== "anthropic") {
            throw new Error(`Invalid export data: unknown provider kind "${kind}"`);
          }
          const category = row.category === "local" ? "local" : "cloud";
          counts.providerConfigs += Number(
            stmt.run(
              id,
              label,
              kind,
              importText(row, "baseUrl", "providerConfigs"),
              importText(row, "model", "providerConfigs"),
              importBoolInt(row.requiresApiKey, false),
              importBoolInt(row.enabled, true),
              importTextOr(row.updatedAt, new Date().toISOString()),
              category,
              importTextOr(row.description, ""),
              importOptText(row.apiKeyEnv),
              importOptText(row.runtimeId),
              isLocationClass(row.locationClass) ? row.locationClass : null,
            ).changes,
          );
        }
      }

      // Models
      if (models) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO models
             (id, provider_id, model_id, label, enabled, capabilities, verified_capabilities,
              last_verified_at, settings, tags, context_limit, output_limit, supports_tools,
              supports_structured_output, supports_image_input, input_price_per_1m, output_price_per_1m,
              pricing_currency, pricing_source, runtime_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of models) {
          const now = new Date().toISOString();
          const optBoolSql = (value: unknown): number | null =>
            value === true ? 1 : value === false ? 0 : null;
          counts.models += Number(
            stmt.run(
              importText(row, "id", "models"),
              importText(row, "providerId", "models"),
              importText(row, "modelId", "models"),
              importText(row, "label", "models"),
              importBoolInt(row.enabled, true),
              importJson(row.capabilities, {}),
              importJson(row.verifiedCapabilities, {}),
              importOptText(row.lastVerifiedAt),
              importJson(row.settings, {}),
              importJson(Array.isArray(row.tags) ? row.tags : [], []),
              importOptNumber(row.contextLimit),
              importOptNumber(row.outputLimit),
              optBoolSql(row.supportsTools),
              optBoolSql(row.supportsStructuredOutput),
              optBoolSql(row.supportsImageInput),
              importOptNumber(row.inputPricePer1M),
              importOptNumber(row.outputPricePer1M),
              importTextOr(row.pricingCurrency, "USD"),
              importTextOr(row.pricingSource, "unknown"),
              importOptText(row.runtimeId),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Agents
      if (agents) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO agents
             (id, name, role, purpose, description, instructions, provider_id, model,
              model_registry_id, runtime_id, permissions, tool_permissions, project_ids,
              memory_access, context_budget, spending_limit_usd, verification_policy_id,
              max_concurrency, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of agents) {
          const id = importText(row, "id", "agents");
          const name = importText(row, "name", "agents");
          if (!isAgentRole(row.role)) {
            throw new Error(`Invalid export data: unknown agent role "${String(row.role)}"`);
          }
          const now = new Date().toISOString();
          counts.agents += Number(
            stmt.run(
              id,
              name,
              row.role,
              importTextOr(row.purpose, ""),
              importTextOr(row.description, ""),
              importTextOr(row.instructions, ""),
              importTextOr(row.providerId, "local-qwen"),
              importTextOr(row.model, ""),
              importOptText(row.modelRegistryId),
              importOptText(row.runtimeId),
              importJson(Array.isArray(row.permissions) ? row.permissions : [], []),
              importJson(
                typeof row.toolPermissions === "object" && row.toolPermissions !== null
                  ? row.toolPermissions
                  : {},
                {},
              ),
              importJson(Array.isArray(row.projectIds) ? row.projectIds : [], []),
              importTextOr(row.memoryAccess, "project"),
              importOptNumber(row.contextBudget),
              importOptNumber(row.spendingLimitUsd),
              importOptText(row.verificationPolicyId),
              importNumber(row.maxConcurrency, 1),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Conversations + messages
      if (conversations) {
        const convStmt = this.db.prepare(
          `INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at)
           VALUES (?, ?, ?, ?)`,
        );
        const msgStmt = this.db.prepare(
          `INSERT INTO messages (conversation_id, role, content, provider, model, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const conv of conversations) {
          const id = importText(conv, "id", "conversations");
          const now = new Date().toISOString();
          const changes = Number(
            convStmt.run(
              id,
              importTextOr(conv.title, "New conversation"),
              importTextOr(conv.createdAt, now),
              importTextOr(conv.updatedAt, now),
            ).changes,
          );
          counts.conversations += changes;
          if (changes === 0) continue; // merge: keep existing conversation and its messages
          const msgs = Array.isArray(conv.messages) ? conv.messages : [];
          for (const rawMsg of msgs) {
            const msg = rawMsg as Record<string, unknown>;
            if (msg.role !== "user" && msg.role !== "assistant" && msg.role !== "system") {
              throw new Error("Invalid export data: unknown message role");
            }
            counts.messages += Number(
              msgStmt.run(
                id,
                msg.role,
                importText(msg, "content", "messages"),
                importOptText(msg.provider),
                importOptText(msg.model),
                importTextOr(msg.createdAt, now),
              ).changes,
            );
          }
        }
      }

      // Projects
      if (projects) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO projects (id, name, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const row of projects) {
          const now = new Date().toISOString();
          counts.projects += Number(
            stmt.run(
              importText(row, "id", "projects"),
              importText(row, "name", "projects"),
              importTextOr(row.description, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Tasks + history
      if (tasks) {
        const taskStmt = this.db.prepare(
          `INSERT OR IGNORE INTO tasks
             (id, project_id, agent_id, parent_task_id, title, description, success_condition,
              success_checks, clarification_status, clarification_question, clarification_answer,
              mcp_tool_calls,
              playbook_id, playbook_title, status, workspace,
              handoff, result, result_data, error, execution_session_id, started_at,
              completed_at, cancelled, budget_limit_usd, context_budget, local_only,
              privacy_restricted, depth, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const eventStmt = this.db.prepare(
          `INSERT INTO task_events (task_id, type, message, created_at) VALUES (?, ?, ?, ?)`,
        );
        const depStmt = this.db.prepare(
          `INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id) VALUES (?, ?)`,
        );
        for (const row of tasks) {
          const id = importText(row, "id", "tasks");
          if (!isTaskStatus(row.status)) {
            throw new Error(`Invalid export data: unknown task status "${String(row.status)}"`);
          }
          const now = new Date().toISOString();
          const changes = Number(
            taskStmt.run(
              id,
              importOptText(row.projectId),
              importOptText(row.agentId),
              importOptText(row.parentTaskId),
              importText(row, "title", "tasks"),
              importTextOr(row.description, ""),
              importTextOr(row.successCondition, ""),
              JSON.stringify(sanitizeSuccessChecks(Array.isArray(row.successChecks) ? row.successChecks : [])),
              sanitizeClarificationStatus(row.clarificationStatus),
              importTextOr(row.clarificationQuestion, ""),
              importTextOr(row.clarificationAnswer, ""),
              JSON.stringify(sanitizeMcpToolCalls(row.mcpToolCalls)),
              importOptText(row.playbookId),
              importOptText(row.playbookTitle),
              row.status,
              importOptText(row.workspace),
              importTextOr(row.handoff, ""),
              importTextOr(row.result, ""),
              importJson(row.resultData, {}),
              importTextOr(row.error, ""),
              importOptText(row.executionSessionId),
              importOptText(row.startedAt),
              importOptText(row.completedAt),
              importBoolInt(row.cancelled, false),
              importOptNumber(row.budgetLimitUsd),
              importOptNumber(row.contextBudget),
              importBoolInt(row.localOnly, false),
              importBoolInt(row.privacyRestricted, false),
              importNumber(row.depth, 0),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
          counts.tasks += changes;
          if (changes === 0) continue;
          const history = Array.isArray(row.history) ? row.history : [];
          for (const rawEvent of history) {
            const ev = rawEvent as Record<string, unknown>;
            counts.taskEvents += Number(
              eventStmt.run(
                id,
                importTextOr(ev.type, "event"),
                importTextOr(ev.message, ""),
                importTextOr(ev.createdAt, now),
              ).changes,
            );
          }
          const deps = Array.isArray(row.dependencies) ? row.dependencies : [];
          for (const dep of deps) {
            if (typeof dep === "string" && dep.length > 0) depStmt.run(id, dep);
          }
        }
      }

      // Memories
      if (memories) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO memories
             (id, title, content, tags, source, project_id, visibility, status, kind, derived_from, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of memories) {
          const now = new Date().toISOString();
          const visibility = isMemoryVisibility(row.visibility) ? row.visibility : "private";
          const kind = isMemoryKind(row.kind) ? row.kind : null;
          counts.memories += Number(
            stmt.run(
              importText(row, "id", "memories"),
              importText(row, "title", "memories"),
              importText(row, "content", "memories"),
              importJson(Array.isArray(row.tags) ? row.tags : [], []),
              importTextOr(row.source, ""),
              importOptText(row.projectId),
              visibility,
              row.status === "proposed" || row.status === "active" ? row.status : "active",
              kind,
              importTextOr(row.derivedFrom, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Inbox
      if (inbox) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO inbox (id, type, title, message, read, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const row of inbox) {
          const type = importText(row, "type", "inbox");
          if (!(INBOX_TYPES as readonly string[]).includes(type)) {
            throw new Error(`Invalid export data: unknown inbox type "${type}"`);
          }
          counts.inbox += Number(
            stmt.run(
              importText(row, "id", "inbox"),
              type,
              importText(row, "title", "inbox"),
              importTextOr(row.message, ""),
              importBoolInt(row.read, false),
              importTextOr(row.createdAt, new Date().toISOString()),
            ).changes,
          );
        }
      }

      // Coding sessions
      if (codingSessions) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO coding_sessions
             (id, title, directory, agent, provider_id, model_id, status, latest_prompt,
              created_at, updated_at, recorded_input_tokens, recorded_output_tokens,
              recorded_cost_usd, timeout_ms, run_started_at, review_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of codingSessions) {
          const now = new Date().toISOString();
          counts.codingSessions += Number(
            stmt.run(
              importText(row, "id", "codingSessions"),
              importText(row, "title", "codingSessions"),
              importText(row, "directory", "codingSessions"),
              importTextOr(row.agent, "build"),
              importTextOr(row.providerId, "opencode"),
              importTextOr(row.modelId, ""),
              importTextOr(row.status, "idle"),
              importTextOr(row.latestPrompt, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
              importNumber(row.recordedInputTokens, 0),
              importNumber(row.recordedOutputTokens, 0),
              importNumber(row.recordedCostUsd, 0),
              importNumber(row.timeoutMs, 120000),
              importOptText(row.runStartedAt),
              importJson(row.review, null),
            ).changes,
          );
        }
      }

      // Usage events
      if (usageEvents) {
        const stmt = this.db.prepare(
          `INSERT INTO usage_events
             (request_id, task_id, provider, model, source, prompt_tokens, completion_tokens,
              total_tokens, estimated_cost_usd, reported_cost_usd, cost_source, latency_ms,
              throughput_tps, retries, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of usageEvents) {
          counts.usageEvents += Number(
            stmt.run(
              importOptText(row.requestId),
              importOptText(row.taskId),
              importText(row, "provider", "usageEvents"),
              importText(row, "model", "usageEvents"),
              importTextOr(row.source, "chat"),
              importOptNumber(row.promptTokens),
              importOptNumber(row.completionTokens),
              importOptNumber(row.totalTokens),
              importOptNumber(row.estimatedCostUsd),
              importOptNumber(row.reportedCostUsd),
              importTextOr(row.costSource, "unavailable"),
              importOptNumber(row.latencyMs),
              importOptNumber(row.throughputTps),
              importNumber(row.retries, 0),
              importTextOr(row.createdAt, new Date().toISOString()),
            ).changes,
          );
        }
      }

      // Error records
      if (errors) {
        const stmt = this.db.prepare(
          `INSERT INTO error_records (provider, model, status, message, created_at) VALUES (?, ?, ?, ?, ?)`,
        );
        for (const row of errors) {
          counts.errors += Number(
            stmt.run(
              importOptText(row.provider),
              importOptText(row.model),
              typeof row.status === "number" ? row.status : null,
              importText(row, "message", "errors"),
              importTextOr(row.createdAt, new Date().toISOString()),
            ).changes,
          );
        }
      }

      // Tools / plugins / MCP
      if (tools) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO tools
             (id, name, kind, enabled, permissions, config, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of tools) {
          const kind = importText(row, "kind", "tools");
          if (!TOOL_KINDS.includes(kind as ToolKind)) {
            throw new Error(`Invalid export data: unknown tool kind "${kind}"`);
          }
          const now = new Date().toISOString();
          counts.tools += Number(
            stmt.run(
              importText(row, "id", "tools"),
              importText(row, "name", "tools"),
              kind,
              importBoolInt(row.enabled, true),
              importJson(row.permissions, {}),
              importJson(row.config, {}),
              importTextOr(row.description, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Integrations
      if (integrations) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO integrations
             (id, name, kind, transport, endpoint, command, auth_type, auth_env, capabilities,
              permissions, config, installed, configured, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of integrations) {
          const kind = importText(row, "kind", "integrations");
          if (!INTEGRATION_KINDS.includes(kind as IntegrationKind)) {
            throw new Error(`Invalid export data: unknown integration kind "${kind}"`);
          }
          const now = new Date().toISOString();
          counts.integrations += Number(
            stmt.run(
              importText(row, "id", "integrations"),
              importText(row, "name", "integrations"),
              kind,
              importTextOr(row.transport, "none"),
              importTextOr(row.endpoint, ""),
              importTextOr(row.command, ""),
              importTextOr(row.authType, "none"),
              importOptText(row.authEnv),
              importJson(Array.isArray(row.capabilities) ? row.capabilities : [], []),
              importJson(row.permissions, {}),
              importJson(row.config, {}),
              importBoolInt(row.installed, true),
              importBoolInt(row.configured, true),
              importBoolInt(row.enabled, true),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Verification policies
      if (verificationPolicies) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO verification_policies
             (id, name, enabled, trigger, model_registry_id, reviewer_agent_id,
              evidence_required, allow_remote_review, timeout_ms, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of verificationPolicies) {
          const trigger = importTextOr(row.trigger, "on_request");
          if (!VERIFICATION_TRIGGERS.includes(trigger as VerificationTrigger)) {
            throw new Error(`Invalid export data: unknown verification trigger "${trigger}"`);
          }
          const now = new Date().toISOString();
          counts.verificationPolicies += Number(
            stmt.run(
              importText(row, "id", "verificationPolicies"),
              importText(row, "name", "verificationPolicies"),
              importBoolInt(row.enabled, false),
              trigger,
              importOptText(row.modelRegistryId),
              importOptText(row.reviewerAgentId),
              importBoolInt(row.evidenceRequired, true),
              importBoolInt(row.allowRemoteReview, false),
              importNumber(row.timeoutMs, 120000),
              importTextOr(row.notes, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Routing rules
      if (routingRules) {
        const stmt = this.db.prepare(
          `INSERT OR IGNORE INTO routing_rules
             (id, task_type, agent_id, model_registry_id, strategy, requirements, fallback_model_ids, enabled, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const row of routingRules) {
          const now = new Date().toISOString();
          counts.routingRules += Number(
            stmt.run(
              importText(row, "id", "routingRules"),
              importText(row, "taskType", "routingRules"),
              importOptText(row.agentId),
              importOptText(row.modelRegistryId),
              importTextOr(row.strategy, "manual"),
              importJson(row.requirements, {}),
              importJson(Array.isArray(row.fallbackModelIds) ? row.fallbackModelIds : [], []),
              importBoolInt(row.enabled, true),
              importTextOr(row.notes, ""),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
        }
      }

      // Orchestration settings
      if (
        typeof data.orchestrationSettings === "object" &&
        data.orchestrationSettings !== null &&
        !Array.isArray(data.orchestrationSettings)
      ) {
        const os = data.orchestrationSettings as Record<string, unknown>;
        const maxParallel = importNumber(os.maxParallelSessions, 1);
        const defaultTimeout = importNumber(os.defaultTimeoutMs, 120000);
        this.db
          .prepare(
            `UPDATE orchestration_settings
             SET max_parallel_sessions = ?, default_timeout_ms = ?, spending_limit_usd = ?,
                 per_task_spending_limit_usd = ?, max_delegation_depth = ?, updated_at = ?
             WHERE id = 'default'`,
          )
          .run(
            maxParallel,
            defaultTimeout,
            importOptNumber(os.spendingLimitUsd),
            importOptNumber(os.perTaskSpendingLimitUsd),
            importNumber(os.maxDelegationDepth, 2),
            new Date().toISOString(),
          );
      }

      // Remote tasks (evidence/history only; workers/token hashes are never imported)
      if (remoteTasks) {
        const taskStmt = this.db.prepare(
          `INSERT OR IGNORE INTO remote_tasks (id, kind, status, payload, worker_id, lease_worker_id,
             project_task_id, idempotency_key, timeout_ms, attempts, max_attempts, lease_expires_at,
             started_at, completed_at, cancel_requested, result, evidence, usage, error, estimated_cost_usd,
             contains_private_data, allow_remote_data, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const eventStmt = this.db.prepare(
          "INSERT INTO remote_task_events (task_id, worker_id, type, message, progress, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        );
        for (const row of remoteTasks) {
          const now = new Date().toISOString();
          const id = importText(row, "id", "remoteTasks");
          const kind = importText(row, "kind", "remoteTasks");
          if (!(REMOTE_TASK_KINDS as readonly string[]).includes(kind)) {
            throw new Error(`Invalid export data: unknown remote task kind "${kind}"`);
          }
          const status = importTextOr(row.status, "queued");
          counts.remoteTasks += Number(
            taskStmt.run(
              id,
              kind,
              (REMOTE_TASK_STATUSES as readonly string[]).includes(status) ? status : "failed",
              importJson(row.payload, {}),
              importOptText(row.workerId),
              importOptText(row.leaseWorkerId),
              importOptText(row.projectTaskId),
              importOptText(row.idempotencyKey),
              importNumber(row.timeoutMs, 120000),
              importNumber(row.attempts, 0),
              importNumber(row.maxAttempts, 3),
              importOptText(row.leaseExpiresAt),
              importOptText(row.startedAt),
              importOptText(row.completedAt),
              importBoolInt(row.cancelRequested, false),
              row.result === undefined || row.result === null ? null : JSON.stringify(row.result),
              row.evidence === undefined || row.evidence === null ? null : JSON.stringify(row.evidence),
              importJson(row.usage, {}),
              importTextOr(row.error, ""),
              importOptNumber(row.estimatedCostUsd),
              importBoolInt(row.containsPrivateData, false),
              importBoolInt(row.allowRemoteData, false),
              importTextOr(row.createdAt, now),
              importTextOr(row.updatedAt, now),
            ).changes,
          );
          if (Array.isArray(row.events)) {
            for (const ev of row.events as Array<Record<string, unknown>>) {
              eventStmt.run(
                id,
                importOptText(ev.workerId),
                importTextOr(ev.type, "imported"),
                importTextOr(ev.message, ""),
                importOptNumber(ev.progress),
                importTextOr(ev.createdAt, now),
              );
              counts.remoteTaskEvents += 1;
            }
          }
        }
      }

      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    return { mode, counts };
  }

  // -------------------------------------------------------------------------
  // Distributed execution: workers + remote tasks
  // -------------------------------------------------------------------------

  private mapWorker(row: Record<string, unknown>, withHash: boolean): WorkerAuthRecord | WorkerRecord {
    const base: WorkerRecord = {
      id: String(row.id),
      name: String(row.name),
      status: row.status as WorkerStatus,
      capabilities: parseStringArray(row.capabilities as string | null),
      toolPermissions: parseJsonObject(row.tool_permissions as string | null),
      workspaceRoots: parseStringArray(row.workspace_roots as string | null),
      dataClasses: parseStringArray(row.data_classes as string | null),
      networkType: String(row.network_type ?? "none"),
      networkAddress: String(row.network_address ?? ""),
      endpoint: String(row.endpoint ?? ""),
      maxConcurrency: Number(row.max_concurrency ?? 1),
      resources: parseJsonObject(row.resources as string | null),
      lastSeenAt: (row.last_seen_at as string | null) ?? null,
      lastLatencyMs: row.last_latency_ms === null || row.last_latency_ms === undefined ? null : Number(row.last_latency_ms),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
    return withHash ? { ...base, tokenHash: String(row.token_hash) } : base;
  }

  private static WORKER_SELECT = `SELECT id, name, status, token_hash, capabilities, tool_permissions,
    workspace_roots, data_classes, network_type, network_address, endpoint, max_concurrency,
    resources, last_seen_at, last_latency_ms, created_at, updated_at FROM workers`;

  createWorker(input: {
    id?: string;
    name: string;
    tokenHash: string;
    status?: WorkerStatus;
    capabilities?: string[];
    toolPermissions?: Record<string, unknown>;
    workspaceRoots?: string[];
    dataClasses?: string[];
    networkType?: string;
    networkAddress?: string;
    endpoint?: string;
    maxConcurrency?: number;
  }): WorkerAuthRecord {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO workers (id, name, status, token_hash, capabilities, tool_permissions, workspace_roots,
           data_classes, network_type, network_address, endpoint, max_concurrency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.status ?? "pending",
        input.tokenHash,
        JSON.stringify(input.capabilities ?? []),
        JSON.stringify(input.toolPermissions ?? {}),
        JSON.stringify(input.workspaceRoots ?? []),
        JSON.stringify(input.dataClasses ?? []),
        input.networkType ?? "none",
        input.networkAddress ?? "",
        input.endpoint ?? "",
        Math.max(1, Math.min(32, Math.floor(input.maxConcurrency ?? 1))),
        now,
        now,
      );
    return this.getWorkerAuth(id)!;
  }

  listWorkers(): WorkerRecord[] {
    const rows = this.db.prepare(`${ConversationStore.WORKER_SELECT} ORDER BY created_at ASC, id ASC`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWorker(r, false) as WorkerRecord);
  }

  getWorker(id: string): WorkerRecord | null {
    const row = this.db.prepare(`${ConversationStore.WORKER_SELECT} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? (this.mapWorker(row, false) as WorkerRecord) : null;
  }

  getWorkerAuth(id: string): WorkerAuthRecord | null {
    const row = this.db.prepare(`${ConversationStore.WORKER_SELECT} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? (this.mapWorker(row, true) as WorkerAuthRecord) : null;
  }

  getWorkerByTokenHash(tokenHash: string): WorkerAuthRecord | null {
    const row = this.db.prepare(`${ConversationStore.WORKER_SELECT} WHERE token_hash = ?`).get(tokenHash) as Record<string, unknown> | undefined;
    return row ? (this.mapWorker(row, true) as WorkerAuthRecord) : null;
  }

  updateWorker(
    id: string,
    changes: {
      name?: string;
      status?: WorkerStatus;
      capabilities?: string[];
      toolPermissions?: Record<string, unknown>;
      workspaceRoots?: string[];
      dataClasses?: string[];
      networkType?: string;
      networkAddress?: string;
      endpoint?: string;
      maxConcurrency?: number;
      resources?: Record<string, unknown>;
      lastSeenAt?: string | null;
      lastLatencyMs?: number | null;
    },
  ): WorkerRecord | null {
    const existing = this.getWorkerAuth(id);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE workers SET name = ?, status = ?, capabilities = ?, tool_permissions = ?, workspace_roots = ?,
           data_classes = ?, network_type = ?, network_address = ?, endpoint = ?, max_concurrency = ?,
           resources = ?, last_seen_at = ?, last_latency_ms = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.status ?? existing.status,
        JSON.stringify(changes.capabilities ?? existing.capabilities),
        JSON.stringify(changes.toolPermissions ?? existing.toolPermissions),
        JSON.stringify(changes.workspaceRoots ?? existing.workspaceRoots),
        JSON.stringify(changes.dataClasses ?? existing.dataClasses),
        changes.networkType ?? existing.networkType,
        changes.networkAddress ?? existing.networkAddress,
        changes.endpoint ?? existing.endpoint,
        Math.max(1, Math.min(32, Math.floor(changes.maxConcurrency ?? existing.maxConcurrency))),
        JSON.stringify(changes.resources ?? existing.resources),
        changes.lastSeenAt !== undefined ? changes.lastSeenAt : existing.lastSeenAt,
        changes.lastLatencyMs !== undefined ? changes.lastLatencyMs : existing.lastLatencyMs,
        new Date().toISOString(),
        id,
      );
    return this.getWorker(id);
  }

  private mapRemoteTask(row: Record<string, unknown>): RemoteTaskRecord {
    const parse = (raw: unknown): unknown => {
      if (raw === null || raw === undefined) return null;
      try {
        return JSON.parse(String(raw)) as unknown;
      } catch {
        return null;
      }
    };
    return {
      id: String(row.id),
      kind: row.kind as RemoteTaskKind,
      status: row.status as RemoteTaskStatus,
      payload: parseJsonObject(row.payload as string | null),
      workerId: (row.worker_id as string | null) ?? null,
      leaseWorkerId: (row.lease_worker_id as string | null) ?? null,
      projectTaskId: (row.project_task_id as string | null) ?? null,
      idempotencyKey: (row.idempotency_key as string | null) ?? null,
      timeoutMs: Number(row.timeout_ms ?? 120000),
      attempts: Number(row.attempts ?? 0),
      maxAttempts: Number(row.max_attempts ?? 3),
      leaseExpiresAt: (row.lease_expires_at as string | null) ?? null,
      startedAt: (row.started_at as string | null) ?? null,
      completedAt: (row.completed_at as string | null) ?? null,
      cancelRequested: Number(row.cancel_requested ?? 0) === 1,
      result: parse(row.result),
      evidence: parse(row.evidence),
      usage: parseJsonObject(row.usage as string | null),
      error: String(row.error ?? ""),
      estimatedCostUsd: row.estimated_cost_usd === null || row.estimated_cost_usd === undefined ? null : Number(row.estimated_cost_usd),
      containsPrivateData: Number(row.contains_private_data ?? 0) === 1,
      allowRemoteData: Number(row.allow_remote_data ?? 0) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private static REMOTE_TASK_SELECT = `SELECT id, kind, status, payload, worker_id, lease_worker_id,
    project_task_id, idempotency_key, timeout_ms, attempts, max_attempts, lease_expires_at,
    started_at, completed_at, cancel_requested, result, evidence, usage, error, estimated_cost_usd,
    contains_private_data, allow_remote_data, created_at, updated_at FROM remote_tasks`;

  private insertRemoteTaskEvent(taskId: string, workerId: string | null, type: string, message: string, progress: number | null, now: string): void {
    this.db
      .prepare("INSERT INTO remote_task_events (task_id, worker_id, type, message, progress, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(taskId, workerId, type.slice(0, 80), message.slice(0, 2000), progress, now);
  }

  createRemoteTask(input: {
    id?: string;
    kind: RemoteTaskKind;
    payload?: Record<string, unknown>;
    workerId?: string | null;
    projectTaskId?: string | null;
    idempotencyKey?: string | null;
    timeoutMs?: number;
    maxAttempts?: number;
    estimatedCostUsd?: number | null;
    containsPrivateData?: boolean;
    allowRemoteData?: boolean;
  }): { task: RemoteTaskRecord; created: boolean } {
    if (input.idempotencyKey) {
      const existing = this.db
        .prepare(`${ConversationStore.REMOTE_TASK_SELECT} WHERE idempotency_key = ?`)
        .get(input.idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) return { task: this.mapRemoteTask(existing), created: false };
    }
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO remote_tasks (id, kind, status, payload, worker_id, project_task_id, idempotency_key,
           timeout_ms, max_attempts, estimated_cost_usd, contains_private_data, allow_remote_data, created_at, updated_at)
         VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        JSON.stringify(input.payload ?? {}),
        input.workerId ?? null,
        input.projectTaskId ?? null,
        input.idempotencyKey ?? null,
        Math.max(1000, Math.floor(input.timeoutMs ?? 120000)),
        Math.max(1, Math.min(10, Math.floor(input.maxAttempts ?? 3))),
        input.estimatedCostUsd ?? null,
        input.containsPrivateData ? 1 : 0,
        input.allowRemoteData ? 1 : 0,
        now,
        now,
      );
    this.insertRemoteTaskEvent(id, null, "created", `Remote task created (kind ${input.kind})`, null, now);
    return { task: this.mapRemoteTask(this.db.prepare(`${ConversationStore.REMOTE_TASK_SELECT} WHERE id = ?`).get(id) as Record<string, unknown>), created: true };
  }

  getRemoteTask(id: string): RemoteTaskDetail | null {
    const row = this.db.prepare(`${ConversationStore.REMOTE_TASK_SELECT} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const events = this.db
      .prepare("SELECT id, task_id, worker_id, type, message, progress, created_at FROM remote_task_events WHERE task_id = ? ORDER BY id ASC")
      .all(id) as Array<Record<string, unknown>>;
    return {
      ...this.mapRemoteTask(row),
      events: events.map((e) => ({
        id: Number(e.id),
        taskId: String(e.task_id),
        workerId: (e.worker_id as string | null) ?? null,
        type: String(e.type),
        message: String(e.message),
        progress: e.progress === null || e.progress === undefined ? null : Number(e.progress),
        createdAt: String(e.created_at),
      })),
    };
  }

  listRemoteTasks(filters: { status?: RemoteTaskStatus; workerId?: string } = {}): RemoteTaskRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }
    if (filters.workerId) {
      clauses.push("(worker_id = ? OR lease_worker_id = ?)");
      params.push(filters.workerId, filters.workerId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`${ConversationStore.REMOTE_TASK_SELECT} ${where} ORDER BY created_at DESC, id ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRemoteTask(r));
  }

  remoteTaskCounts(): Record<RemoteTaskStatus, number> {
    const counts: Record<string, number> = {
      queued: 0, leased: 0, running: 0, completed: 0, failed: 0, cancelled: 0, timed_out: 0, uncertain: 0,
    };
    const rows = this.db.prepare("SELECT status, COUNT(*) AS n FROM remote_tasks GROUP BY status").all() as Array<{ status: string; n: number }>;
    for (const r of rows) counts[r.status] = Number(r.n);
    return counts as Record<RemoteTaskStatus, number>;
  }

  /**
   * Lease at most one eligible queued task to an active worker. Eligibility:
   * capability advertised by the worker, explicit worker assignment honoured,
   * private data only to workers authorised for the "private-project" class.
   */
  leaseRemoteTask(worker: WorkerAuthRecord, leaseMs: number): RemoteTaskRecord | null {
    const active = this.db
      .prepare("SELECT COUNT(*) AS n FROM remote_tasks WHERE lease_worker_id = ? AND status IN ('leased', 'running')")
      .get(worker.id) as { n: number };
    if (Number(active.n) >= worker.maxConcurrency) return null;
    const rows = this.db
      .prepare(`${ConversationStore.REMOTE_TASK_SELECT} WHERE status = 'queued' ORDER BY created_at ASC, id ASC`)
      .all() as Array<Record<string, unknown>>;
    for (const row of rows) {
      const task = this.mapRemoteTask(row);
      if (task.workerId && task.workerId !== worker.id) continue;
      if (!worker.capabilities.includes(task.kind)) continue;
      if (task.containsPrivateData && !(task.allowRemoteData && worker.dataClasses.includes("private-project"))) continue;
      const now = new Date();
      const expires = new Date(now.getTime() + leaseMs).toISOString();
      this.db
        .prepare(
          `UPDATE remote_tasks SET status = 'leased', lease_worker_id = ?, lease_expires_at = ?,
             attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'`,
        )
        .run(worker.id, expires, now.toISOString(), task.id);
      this.insertRemoteTaskEvent(task.id, worker.id, "leased", `Leased to worker ${worker.id} (attempt ${task.attempts + 1})`, null, now.toISOString());
      return this.mapRemoteTask(this.db.prepare(`${ConversationStore.REMOTE_TASK_SELECT} WHERE id = ?`).get(task.id) as Record<string, unknown>);
    }
    return null;
  }

  addRemoteTaskEvent(taskId: string, workerId: string, type: string, message: string, progress: number | null, leaseMs: number): RemoteTaskDetail | null {
    const current = this.getRemoteTask(taskId);
    if (!current) return null;
    if (current.leaseWorkerId !== workerId || (current.status !== "leased" && current.status !== "running")) {
      throw new Error("Task is not leased to this worker");
    }
    const now = new Date();
    const expires = new Date(now.getTime() + leaseMs).toISOString();
    const clamped = progress === null ? null : Math.max(0, Math.min(100, Math.floor(progress)));
    this.db
      .prepare(
        `UPDATE remote_tasks SET status = 'running', started_at = COALESCE(started_at, ?),
           lease_expires_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(now.toISOString(), expires, now.toISOString(), taskId);
    this.insertRemoteTaskEvent(taskId, workerId, type, message, clamped, now.toISOString());
    return this.getRemoteTask(taskId);
  }

  completeRemoteTask(
    taskId: string,
    workerId: string,
    fields: {
      status: "completed" | "failed" | "cancelled" | "timed_out";
      result?: unknown;
      evidence?: unknown;
      usage?: Record<string, unknown>;
      error?: string;
    },
  ): RemoteTaskDetail | null {
    const current = this.getRemoteTask(taskId);
    if (!current) return null;
    if (current.leaseWorkerId !== workerId || (current.status !== "leased" && current.status !== "running")) {
      throw new Error("Task is not leased to this worker");
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE remote_tasks SET status = ?, result = ?, evidence = ?, usage = ?, error = ?,
           lease_expires_at = NULL, completed_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        fields.status,
        fields.result === undefined ? null : JSON.stringify(fields.result),
        fields.evidence === undefined ? null : JSON.stringify(fields.evidence),
        JSON.stringify(fields.usage ?? {}),
        (fields.error ?? "").slice(0, 2000),
        now,
        now,
        taskId,
      );
    this.insertRemoteTaskEvent(taskId, workerId, fields.status, fields.error ? fields.error.slice(0, 500) : `Worker reported ${fields.status}`, null, now);
    return this.getRemoteTask(taskId);
  }

  cancelRemoteTask(taskId: string): RemoteTaskDetail | null {
    const current = this.getRemoteTask(taskId);
    if (!current) return null;
    if (TERMINAL_REMOTE_TASK_STATUSES.includes(current.status)) return current;
    const now = new Date().toISOString();
    if (current.status === "queued") {
      this.db.prepare("UPDATE remote_tasks SET status = 'cancelled', cancel_requested = 1, completed_at = ?, updated_at = ? WHERE id = ?").run(now, now, taskId);
      this.insertRemoteTaskEvent(taskId, null, "cancelled", "Cancelled before lease", null, now);
    } else {
      // leased/running/uncertain: request cancellation; the worker must acknowledge
      // (or its lease expires into uncertain — never silently completed).
      this.db.prepare("UPDATE remote_tasks SET cancel_requested = 1, updated_at = ? WHERE id = ?").run(now, taskId);
      this.insertRemoteTaskEvent(taskId, null, "cancel_requested", "Cancellation requested by Mission Control", null, now);
      if (current.status === "uncertain") {
        this.db.prepare("UPDATE remote_tasks SET status = 'cancelled', completed_at = ? WHERE id = ?").run(now, taskId);
        this.insertRemoteTaskEvent(taskId, null, "cancelled", "Uncertain task cancelled by operator (execution outcome remains unknown)", null, now);
      }
    }
    return this.getRemoteTask(taskId);
  }

  /**
   * Reconcile expired leases. A leased task that never sent a start event is
   * safe to requeue (the reference worker reports "started" before executing);
   * a started task becomes "uncertain" and is NEVER silently rerun.
   */
  reconcileRemoteLeases(): number {
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(`${ConversationStore.REMOTE_TASK_SELECT} WHERE status IN ('leased', 'running') AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`)
      .all(now) as Array<Record<string, unknown>>;
    let changed = 0;
    for (const row of rows) {
      const task = this.mapRemoteTask(row);
      if (!task.startedAt) {
        this.db.prepare("UPDATE remote_tasks SET status = 'queued', lease_worker_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ?").run(now, task.id);
        this.insertRemoteTaskEvent(task.id, task.leaseWorkerId, "lease_expired_requeued", "Lease expired before execution started; safe to requeue", null, now);
      } else {
        this.db.prepare("UPDATE remote_tasks SET status = 'uncertain', lease_expires_at = NULL, updated_at = ? WHERE id = ?").run(now, task.id);
        this.insertRemoteTaskEvent(task.id, task.leaseWorkerId, "lease_expired_uncertain", "Worker lease expired after execution started; outcome uncertain — explicit operator reconciliation required, no automatic rerun", null, now);
        this.createInbox("system", `Remote task outcome uncertain: ${task.id}`, `Worker ${task.leaseWorkerId ?? "unknown"} stopped reporting after starting ${task.kind} task ${task.id}. Reconcile explicitly (requeue or mark failed).`);
      }
      changed += 1;
    }
    return changed;
  }

  requeueRemoteTask(taskId: string): RemoteTaskDetail | null {
    const current = this.getRemoteTask(taskId);
    if (!current) return null;
    if (current.status !== "uncertain") throw new Error(`Only uncertain tasks can be requeued (current status: ${current.status})`);
    if (current.attempts >= current.maxAttempts) throw new Error(`Task ${taskId} has reached maxAttempts (${current.maxAttempts}); mark it failed instead`);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE remote_tasks SET status = 'queued', lease_worker_id = NULL, lease_expires_at = NULL,
           started_at = NULL, cancel_requested = 0, updated_at = ? WHERE id = ?`,
      )
      .run(now, taskId);
    this.insertRemoteTaskEvent(taskId, null, "explicit_requeue", `Operator explicitly requeued uncertain task after attempt ${current.attempts}; previous attempt outcome remains unknown`, null, now);
    return this.getRemoteTask(taskId);
  }

  failRemoteTask(taskId: string, reason: string): RemoteTaskDetail | null {
    const current = this.getRemoteTask(taskId);
    if (!current) return null;
    if (TERMINAL_REMOTE_TASK_STATUSES.includes(current.status)) return current;
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE remote_tasks SET status = 'failed', error = ?, lease_expires_at = NULL, completed_at = ?, updated_at = ? WHERE id = ?")
      .run(reason.slice(0, 2000), now, now, taskId);
    this.insertRemoteTaskEvent(taskId, null, "failed", reason.slice(0, 500), null, now);
    return this.getRemoteTask(taskId);
  }

  exportData(): Record<string, unknown> {
    return {
      schemaVersion: SCHEMA_VERSION,
      conversations: this.listConversations().map((c) => this.getConversation(c.id)),
      projects: this.listProjects(),
      agents: this.listAgents(),
      tasks: this.listTasks().map((t) => this.getTask(t.id)),
      memories: this.listMemories(),
      inbox: this.listInbox(),
      providerConfigs: this.listProviderConfigs(),
      usageEvents: this.listUsageEvents(1_000_000),
      errors: this.listErrors(1_000_000),
      codingSessions: this.listCodingSessions(),
      runtimes: this.listRuntimes(),
      models: this.listModels(),
      tools: this.listTools(),
      verificationPolicies: this.listVerificationPolicies(),
      routingRules: this.listRoutingRules(),
      orchestrationSettings: this.getOrchestrationSettings(),
      integrations: this.listIntegrations(),
      // Remote-task evidence/history is exported; worker registrations and token
      // hashes are credentials and are never exported (workers re-register).
      remoteTasks: this.listRemoteTasks().map((t) => this.getRemoteTask(t.id)),
    };
  }

  /** Write a consistent SQLite snapshot to destPath using VACUUM INTO. */
  backupTo(destPath: string): void {
    mkdirSync(dirname(resolve(destPath)), { recursive: true });
    rmSync(destPath, { force: true });
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }
}
