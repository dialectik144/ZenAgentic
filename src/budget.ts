import { ProviderError } from "./types.js";

/** In-memory reservation of estimated spending for in-flight requests. */
export class BudgetTracker {
  private readonly pending = new Map<string, { amountUsd: number; taskId: string | null }>();

  pendingTotal(): number {
    let total = 0;
    for (const item of this.pending.values()) total += item.amountUsd;
    return total;
  }

  pendingForTask(taskId: string): number {
    let total = 0;
    for (const item of this.pending.values()) {
      if (item.taskId === taskId) total += item.amountUsd;
    }
    return total;
  }

  pendingCount(): number {
    return this.pending.size;
  }

  reserve(key: string, amountUsd: number, taskId: string | null = null): void {
    this.pending.set(key, { amountUsd: Math.max(0, amountUsd), taskId });
  }

  release(key: string): void {
    this.pending.delete(key);
  }

  snapshot(
    usage: { totalCostUsd: number | null; unknownCostRequests: number },
    settings: { spendingLimitUsd: number | null; perTaskSpendingLimitUsd: number | null },
  ): BudgetSnapshot {
    const recordedCostUsd = usage.totalCostUsd ?? 0;
    const pendingCostUsd = this.pendingTotal();
    return {
      spendingLimitUsd: settings.spendingLimitUsd,
      perTaskSpendingLimitUsd: settings.perTaskSpendingLimitUsd,
      recordedCostUsd,
      pendingCostUsd,
      remainingUsd:
        settings.spendingLimitUsd === null
          ? null
          : Math.max(0, settings.spendingLimitUsd - recordedCostUsd - pendingCostUsd),
      unknownCostRequests: usage.unknownCostRequests,
    };
  }
}

export interface BudgetSnapshot {
  spendingLimitUsd: number | null;
  perTaskSpendingLimitUsd: number | null;
  recordedCostUsd: number;
  pendingCostUsd: number;
  remainingUsd: number | null;
  unknownCostRequests: number;
}

export interface BudgetCheckInput {
  tracker: BudgetTracker;
  usage: { totalCostUsd: number | null; unknownCostRequests: number };
  taskUsage?: { totalCostUsd: number | null; unknownCostRequests: number } | null;
  settings: { spendingLimitUsd: number | null; perTaskSpendingLimitUsd: number | null };
  /** Pre-flight estimate in USD, or null when pricing is unknown. */
  reservedUsd: number | null;
  taskId?: string | null;
  requestKey: string;
  modelLabel: string;
}

/**
 * Enforce aggregate and per-task spending limits, accounting for already
 * recorded usage, in-flight reservations and the new request's reservation.
 * Unknown pricing is never treated as free while a limit is active.
 */
export function checkBudgetOrThrow(input: BudgetCheckInput): {
  reservedUsd: number;
  reservationKey: string;
} {
  const { tracker, usage, settings } = input;
  const aggregateActive = settings.spendingLimitUsd !== null;
  const taskActive = settings.perTaskSpendingLimitUsd !== null && Boolean(input.taskId);
  const anyLimit = aggregateActive || taskActive;
  const reservedUsd = input.reservedUsd ?? 0;

  if (anyLimit) {
    if (usage.unknownCostRequests > 0) {
      throw new ProviderError(
        `Spending limit cannot be enforced: ${usage.unknownCostRequests} previous request(s) have unknown cost/pricing. Configure pricing for those models or clear the spending limit.`,
        402,
      );
    }
    if (input.taskUsage && input.taskUsage.unknownCostRequests > 0) {
      throw new ProviderError(
        `Per-task spending limit cannot be enforced: previous request(s) for this task have unknown cost/pricing.`,
        402,
      );
    }
    if (input.reservedUsd === null) {
      throw new ProviderError(
        `Unknown pricing for model "${input.modelLabel}"; cannot enforce a spending limit. Add pricing to the model registry or MODEL_PRICING, or clear the spending limit.`,
        402,
      );
    }
  }

  if (aggregateActive) {
    const recorded = usage.totalCostUsd ?? 0;
    const pending = tracker.pendingTotal();
    const limit = settings.spendingLimitUsd as number;
    if (recorded + pending + reservedUsd > limit + 1e-12) {
      throw new ProviderError(
        `Request would exceed the spending limit ($${limit.toFixed(4)}): recorded $${recorded.toFixed(4)} + pending $${pending.toFixed(4)} + estimated $${reservedUsd.toFixed(4)}.`,
        402,
      );
    }
  }

  if (taskActive && input.taskId) {
    const recordedTask = input.taskUsage?.totalCostUsd ?? 0;
    const pendingTask = tracker.pendingForTask(input.taskId);
    const limitTask = settings.perTaskSpendingLimitUsd as number;
    if (recordedTask + pendingTask + reservedUsd > limitTask + 1e-12) {
      throw new ProviderError(
        `Request would exceed the per-task spending limit ($${limitTask.toFixed(4)}) for task ${input.taskId}: recorded $${recordedTask.toFixed(4)} + pending $${pendingTask.toFixed(4)} + estimated $${reservedUsd.toFixed(4)}.`,
        402,
      );
    }
  }

  tracker.reserve(input.requestKey, reservedUsd, input.taskId ?? null);
  return { reservedUsd, reservationKey: input.requestKey };
}
