import type { BudgetSnapshot } from "./budget.js";
import type { ResolvedPrice } from "./pricing.js";
import { effectiveLocationClass } from "./store.js";
import type {
  LocationClass,
  ModelObservations,
  ModelRecord,
  ProviderConfigRecord,
  RoutingRule,
  RoutingStrategy,
  RuntimeRecord,
} from "./store.js";
import type { ProviderStatus } from "./types.js";

export interface RouteRequirements {
  needsTools?: boolean;
  needsStructuredOutput?: boolean;
  needsImageInput?: boolean;
  minContextTokens?: number;
  localOnly?: boolean;
  privacyRestricted?: boolean;
  /** Explicitly allow authorised private-remote (e.g. Tailscale/LAN GPU) endpoints. Never allows public-cloud for privacy tasks. */
  allowPrivateRemote?: boolean;
}

export interface RoutingEvidenceSummary {
  measuredOutcomes: number;
  verifiedPass: number;
  checkFailed?: number;
  passRate: number | null;
  mixedOutcomes?: boolean;
}

export const EVIDENCE_MIN_MEASURED_RUNS = 3;

export interface RouteModelInput {
  model: ModelRecord;
  provider: ProviderConfigRecord & { available: boolean };
  runtime: RuntimeRecord | null;
  status: ProviderStatus | null;
  observations: ModelObservations;
  price: ResolvedPrice | null;
  /** Recorded outcome evidence for this model/task type (measured only). */
  evidence?: RoutingEvidenceSummary | null;
}

export interface RouteCandidateResult {
  id: string;
  label: string;
  providerId: string;
  modelId: string;
  category: "local" | "cloud";
  locationClass: LocationClass;
  runtimeId: string | null;
  runtimeKind: string | null;
  enabled: boolean;
  eligible: boolean;
  excludedReasons: string[];
  selectionNote: string | null;
  price: {
    inputPricePer1M: number;
    outputPricePer1M: number;
    currency: string;
    source: string;
  } | null;
  /** Estimated USD for 1,000 input + 500 output tokens (deterministic comparison score). */
  costScoreUsd: number | null;
  observedLatencyMs: number | null;
  observedThroughputTps: number | null;
  observations: ModelObservations;
  evidence: RoutingEvidenceSummary | null;
  providerStatus: string | null;
  supportsTools: boolean | null;
  supportsStructuredOutput: boolean | null;
  supportsImageInput: boolean | null;
  contextLimit: number | null;
  outputLimit: number | null;
  tags: string[];
}

export interface RouteSelectionInput {
  taskType: string;
  strategy: RoutingStrategy;
  requirements: RouteRequirements;
  models: RouteModelInput[];
  rule: RoutingRule | null;
  manualModelRegistryId?: string | null;
  budget: BudgetSnapshot;
  /** Opt-in: prefer models with enough measured outcomes (see EVIDENCE_MIN_MEASURED_RUNS). Default false keeps legacy ranking. */
  useEvidence?: boolean;
}

export interface RouteSelectionResult {
  taskType: string;
  strategy: RoutingStrategy;
  requirements: RouteRequirements;
  selected: RouteCandidateResult | null;
  selectionReason: string | null;
  fallback: {
    modelRegistryId: string;
    label: string;
    eligible: boolean;
    reason: string;
  } | null;
  candidates: RouteCandidateResult[];
  escalation: {
    recommended: true;
    modelRegistryId: string;
    label: string;
    reason: string;
    requiresApproval: true;
  } | null;
  budget: BudgetSnapshot;
}

/** Estimated USD for 1,000 input + 500 output tokens, or null if price unknown. */
export function costScoreUsd(price: ResolvedPrice | null): number | null {
  if (!price) return null;
  return (1000 * price.inputPer1M + 500 * price.outputPer1M) / 1_000_000;
}

function evaluateHardRequirements(
  model: ModelRecord,
  provider: ProviderConfigRecord,
  requirements: RouteRequirements,
  strategy: RoutingStrategy,
  locationClass: LocationClass,
): string[] {
  const reasons: string[] = [];
  const localRequired =
    Boolean(requirements.localOnly) ||
    Boolean(requirements.privacyRestricted) ||
    strategy === "local_only" ||
    strategy === "privacy_restricted";
  if (localRequired && locationClass !== "local") {
    reasons.push(
      requirements.privacyRestricted || strategy === "privacy_restricted"
        ? "Blocked: privacy-restricted task cannot use a remote/cloud provider"
        : "Blocked: local-only task cannot use a remote/cloud provider",
    );
  }
  if (
    locationClass === "private-remote" &&
    requirements.allowPrivateRemote === false &&
    !localRequired
  ) {
    reasons.push("Blocked: private-remote endpoints are not authorised for this task (allowPrivateRemote=false)");
  }
  if (requirements.needsTools && model.supportsTools !== true) {
    reasons.push("Requires tool calling; not declared/verified for this model");
  }
  if (requirements.needsStructuredOutput && model.supportsStructuredOutput !== true) {
    reasons.push("Requires structured output; not declared/verified for this model");
  }
  if (requirements.needsImageInput && model.supportsImageInput !== true) {
    reasons.push("Requires image input; model does not declare supportsImageInput (unknown is not support)");
  }
  if (
    requirements.minContextTokens !== undefined &&
    requirements.minContextTokens > 0
  ) {
    if (model.contextLimit === null) {
      reasons.push(
        `Requires context >= ${requirements.minContextTokens} tokens; context limit is unknown`,
      );
    } else if (model.contextLimit < requirements.minContextTokens) {
      reasons.push(
        `Context limit ${model.contextLimit} is below required ${requirements.minContextTokens}`,
      );
    }
  }
  return reasons;
}

function evaluateAvailability(
  provider: ProviderConfigRecord & { available: boolean },
  model: ModelRecord,
  status: ProviderStatus | null,
): string[] {
  const reasons: string[] = [];
  if (!provider.enabled) reasons.push("Provider is disabled");
  if (!provider.available) {
    reasons.push("Provider is not configured (missing API key/credentials)");
  }
  if (provider.enabled && provider.available) {
    if (!status) {
      reasons.push("Provider connection has not been checked");
    } else if (!status.connected || !status.authenticated) {
      reasons.push(
        `Provider is ${status.status}${status.message ? `: ${status.message}` : ""}`,
      );
    } else if (status.modelAvailable === false) {
      reasons.push(`Configured model "${model.modelId}" was not found on the provider`);
    }
  }
  return reasons;
}

function evaluateBudget(
  price: ResolvedPrice | null,
  budget: BudgetSnapshot,
): string[] {
  const reasons: string[] = [];
  const aggregateActive = budget.spendingLimitUsd !== null;
  const taskActive = budget.perTaskSpendingLimitUsd !== null;
  if (!aggregateActive && !taskActive) return reasons;
  if (budget.unknownCostRequests > 0) {
    reasons.push("Spending limit is active but previous requests have unknown cost");
  }
  if (!price) {
    reasons.push("Pricing is unknown; cannot enforce spending limit");
    return reasons;
  }
  const score = costScoreUsd(price) ?? 0;
  if (budget.remainingUsd !== null && budget.remainingUsd <= 0 && score > 0) {
    reasons.push("Spending limit is reached");
  } else if (budget.remainingUsd !== null && score > budget.remainingUsd) {
    reasons.push(
      `Estimated cost $${score.toFixed(6)} exceeds remaining budget $${budget.remainingUsd.toFixed(6)}`,
    );
  }
  return reasons;
}

/**
 * Deterministic, lightweight routing. Evaluates every model profile, applies
 * hard gates first (enabled state, provider availability/live status,
 * privacy/local-only, declared capabilities, budget), and only then optimises
 * for cost or latency among the eligible models. Never makes an AI call.
 */
export function selectRoute(input: RouteSelectionInput): RouteSelectionResult {
  const { models, rule, strategy, requirements, budget, taskType } = input;
  const candidates: RouteCandidateResult[] = [];
  const modelInputsById = new Map<string, RouteModelInput>();

  for (const item of models) {
    modelInputsById.set(item.model.id, item);
    const excludedReasons: string[] = [];
    if (!item.model.enabled) excludedReasons.push("Model is disabled");
    const locationClass = effectiveLocationClass(item.provider, item.runtime);
    excludedReasons.push(...evaluateHardRequirements(item.model, item.provider, requirements, strategy, locationClass));
    excludedReasons.push(...evaluateAvailability(item.provider, item.model, item.status));
    excludedReasons.push(...evaluateBudget(item.price, budget));
    const score = costScoreUsd(item.price);
    candidates.push({
      id: item.model.id,
      label: item.model.label,
      providerId: item.model.providerId,
      modelId: item.model.modelId,
      category: item.provider.category,
      locationClass,
      runtimeId: item.model.runtimeId ?? item.provider.runtimeId ?? null,
      runtimeKind: item.runtime?.kind ?? null,
      enabled: item.model.enabled,
      eligible: excludedReasons.length === 0,
      excludedReasons,
      selectionNote: null,
      price: item.price
        ? {
            inputPricePer1M: item.price.inputPer1M,
            outputPricePer1M: item.price.outputPer1M,
            currency: item.price.currency,
            source: item.price.source,
          }
        : null,
      costScoreUsd: score,
      observedLatencyMs: item.observations.avgLatencyMs,
      observedThroughputTps: item.observations.avgThroughputTps,
      observations: item.observations,
      evidence: item.evidence ?? null,
      providerStatus: item.status ? item.status.status : null,
      supportsTools: item.model.supportsTools,
      supportsStructuredOutput: item.model.supportsStructuredOutput,
      supportsImageInput: item.model.supportsImageInput ?? null,
      contextLimit: item.model.contextLimit,
      outputLimit: item.model.outputLimit,
      tags: item.model.tags,
    });
  }

  const eligible = candidates.filter((c) => c.eligible);
  const byId = new Map(candidates.map((c) => [c.id, c]));

  const sortLowCost = (list: RouteCandidateResult[]): RouteCandidateResult[] =>
    [...list].sort((a, b) => {
      const ca = a.costScoreUsd ?? Number.POSITIVE_INFINITY;
      const cb = b.costScoreUsd ?? Number.POSITIVE_INFINITY;
      if (ca !== cb) return ca - cb;
      const la = a.observedLatencyMs ?? Number.POSITIVE_INFINITY;
      const lb = b.observedLatencyMs ?? Number.POSITIVE_INFINITY;
      if (la !== lb) return la - lb;
      return `${a.providerId}/${a.modelId}`.localeCompare(`${b.providerId}/${b.modelId}`);
    });

  const sortLowLatency = (list: RouteCandidateResult[]): RouteCandidateResult[] =>
    [...list].sort((a, b) => {
      const la = a.observedLatencyMs ?? Number.POSITIVE_INFINITY;
      const lb = b.observedLatencyMs ?? Number.POSITIVE_INFINITY;
      if (la !== lb) return la - lb;
      const ca = a.costScoreUsd ?? Number.POSITIVE_INFINITY;
      const cb = b.costScoreUsd ?? Number.POSITIVE_INFINITY;
      if (ca !== cb) return ca - cb;
      return `${a.providerId}/${a.modelId}`.localeCompare(`${b.providerId}/${b.modelId}`);
    });

  const fallbackList = rule?.fallbackModelIds ?? [];
  let selected: RouteCandidateResult | null = null;
  let selectionReason: string | null = null;

  const pickFallback = (excludeId?: string): { candidate: RouteCandidateResult | null; reasons: string[] } => {
    const tried: string[] = [];
    for (const id of fallbackList) {
      if (id === excludeId) continue;
      const c = byId.get(id);
      if (!c) {
        tried.push(`${id} (not found)`);
        continue;
      }
      if (c.eligible) return { candidate: c, reasons: tried };
      tried.push(`${c.label} (${c.excludedReasons.join("; ")})`);
    }
    return { candidate: null, reasons: tried };
  };

  if (strategy === "manual") {
    const manualId =
      input.manualModelRegistryId ?? rule?.modelRegistryId ?? null;
    const manualCandidate = manualId ? byId.get(manualId) : null;
    if (manualCandidate && manualCandidate.eligible) {
      selected = manualCandidate;
      selectionReason = `Manually selected model "${manualCandidate.label}".`;
    } else if (manualCandidate) {
      selectionReason = `Manual model "${manualCandidate.label}" is not eligible: ${manualCandidate.excludedReasons.join("; ")}`;
      const fb = pickFallback(manualId ?? undefined);
      if (fb.candidate) {
        selected = fb.candidate;
        selectionReason += ` Using configured fallback "${fb.candidate.label}".`;
      }
    } else if (manualId) {
      selectionReason = `Manual model "${manualId}" was not found in the model registry.`;
      const fb = pickFallback(manualId);
      if (fb.candidate) {
        selected = fb.candidate;
        selectionReason += ` Using configured fallback "${fb.candidate.label}".`;
      }
    } else {
      selectionReason = "Manual routing rule has no model assigned (select a model or assign one to the agent).";
      const fb = pickFallback();
      if (fb.candidate) {
        selected = fb.candidate;
        selectionReason += ` Using configured fallback "${fb.candidate.label}".`;
      }
    }
  } else {
    const strategySorted =
      strategy === "low_latency"
        ? sortLowLatency(eligible)
        : sortLowCost(eligible); // low_cost, local_only, privacy_restricted
    let sorted = strategySorted;
    let evidenceNote = "";
    if (input.useEvidence) {
      const evidenced = eligible.filter(
        (c) => c.evidence && c.evidence.measuredOutcomes >= EVIDENCE_MIN_MEASURED_RUNS,
      );
      if (evidenced.length > 0) {
        const byEvidence = [...evidenced].sort((a, b) => {
          const pa = a.evidence!.passRate ?? -1;
          const pb = b.evidence!.passRate ?? -1;
          if (pa !== pb) return pb - pa;
          if (a.evidence!.verifiedPass !== b.evidence!.verifiedPass) {
            return b.evidence!.verifiedPass - a.evidence!.verifiedPass;
          }
          return strategySorted.indexOf(a) - strategySorted.indexOf(b);
        });
        const rest = strategySorted.filter((c) => !evidenced.includes(c));
        sorted = [...byEvidence, ...rest];
        const top = byEvidence[0]!;
        evidenceNote = ` Recorded evidence preferred: "${top.label}" has ${top.evidence!.measuredOutcomes} measured outcome(s), pass rate ${top.evidence!.passRate === null ? "unknown" : `${Math.round(top.evidence!.passRate * 100)}%`}.`;
      }
    }
    selected = sorted[0] ?? null;
    if (selected) {
      selectionReason = `Selected "${selected.label}" by ${strategy} strategy among ${eligible.length} eligible model(s).${evidenceNote}`;
    } else {
      selectionReason = `No eligible model for task type "${taskType}" under the current permissions, privacy, capability, availability and budget constraints.`;
    }
  }

  // Explain why eligible models were not selected.
  for (const c of candidates) {
    if (!c.eligible) continue;
    if (selected && c.id === selected.id) {
      c.selectionNote = "Selected";
      continue;
    }
    if (!selected) {
      c.selectionNote = "Eligible, but no model was selected by the current rule.";
      continue;
    }
    if (strategy === "low_cost" || strategy === "local_only" || strategy === "privacy_restricted") {
      const selCost = selected.costScoreUsd;
      if (c.costScoreUsd === null) {
        c.selectionNote = "Eligible, but pricing is unknown so it cannot be ranked as cheapest.";
      } else if (selCost !== null && c.costScoreUsd > selCost) {
        c.selectionNote = `Eligible, but estimated cost $${c.costScoreUsd.toFixed(6)} is higher than selected $${selCost.toFixed(6)}.`;
      } else {
        c.selectionNote = "Eligible, but not selected by deterministic tie-break.";
      }
    } else if (strategy === "low_latency") {
      if (c.observedLatencyMs === null) {
        c.selectionNote = "Eligible, but no measured latency is available.";
      } else if (
        selected.observedLatencyMs !== null &&
        c.observedLatencyMs > selected.observedLatencyMs
      ) {
        c.selectionNote = `Eligible, but measured latency ${c.observedLatencyMs.toFixed(0)} ms is higher than selected ${selected.observedLatencyMs.toFixed(0)} ms.`;
      } else {
        c.selectionNote = "Eligible, but not selected by deterministic tie-break.";
      }
    } else {
      c.selectionNote = `Eligible, but manual selection is targeting "${selected.label}".`;
    }
  }

  // Configurable fallback report.
  let fallback: RouteSelectionResult["fallback"] = null;
  if (fallbackList.length > 0) {
    for (const id of fallbackList) {
      const c = byId.get(id);
      if (!c) {
        fallback = {
          modelRegistryId: id,
          label: id,
          eligible: false,
          reason: "Not found in the model registry",
        };
        continue;
      }
      if (selected && c.id === selected.id) continue;
      fallback = {
        modelRegistryId: id,
        label: c.label,
        eligible: c.eligible,
        reason: c.eligible ? "Eligible fallback" : c.excludedReasons.join("; "),
      };
      break;
    }
  }

  // Explicit escalation recommendation when nothing is eligible.
  let escalation: RouteSelectionResult["escalation"] = null;
  if (!selected) {
    const hardOk = candidates
      .map((c) => ({ c, item: modelInputsById.get(c.id)! }))
      .filter(({ item }) => {
        const hard = evaluateHardRequirements(
          item.model,
          item.provider,
          requirements,
          strategy,
          effectiveLocationClass(item.provider, item.runtime),
        );
        return hard.length === 0;
      })
      .map((x) => x.c);
    const ranked = sortLowCost(hardOk);
    if (ranked[0]) {
      const best = ranked[0];
      const blockers = best.excludedReasons.length
        ? best.excludedReasons.join("; ")
        : "Outside the current budget or policy.";
      escalation = {
        recommended: true,
        modelRegistryId: best.id,
        label: best.label,
        reason: `No eligible model was found. "${best.label}" meets the hard capability/privacy requirements but is currently blocked: ${blockers} Enable it, fix availability, or explicitly approve budget escalation.`,
        requiresApproval: true,
      };
    }
  }

  return {
    taskType,
    strategy,
    requirements,
    selected,
    selectionReason,
    fallback,
    candidates,
    escalation,
    budget,
  };
}
