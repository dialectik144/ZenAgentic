import type { TokenUsage } from "./types.js";

export interface ModelPrice {
  /** USD per 1 million input (prompt) tokens. */
  inputPer1M: number;
  /** USD per 1 million output (completion) tokens. */
  outputPer1M: number;
}

export type PricingTable = Record<string, ModelPrice>;

export interface ResolvedPrice extends ModelPrice {
  currency: string;
  source: string;
}

/**
 * Resolve the price for a model: an explicit model-registry profile price wins,
 * otherwise MODEL_PRICING from config. Returns null when pricing is unknown.
 */
export function resolveModelPrice(
  modelRecord: {
    inputPricePer1M: number | null;
    outputPricePer1M: number | null;
    pricingCurrency?: string;
    pricingSource?: string;
  } | null,
  modelId: string,
  pricing: PricingTable,
): ResolvedPrice | null {
  if (
    modelRecord &&
    modelRecord.inputPricePer1M !== null &&
    modelRecord.outputPricePer1M !== null
  ) {
    return {
      inputPer1M: modelRecord.inputPricePer1M,
      outputPer1M: modelRecord.outputPricePer1M,
      currency: modelRecord.pricingCurrency || "USD",
      source:
        modelRecord.pricingSource && modelRecord.pricingSource !== "unknown"
          ? modelRecord.pricingSource
          : "registry",
    };
  }
  const configPrice = pricing[modelId];
  if (configPrice) {
    return {
      inputPer1M: configPrice.inputPer1M,
      outputPer1M: configPrice.outputPer1M,
      currency: "USD",
      source: "config",
    };
  }
  return null;
}

/**
 * Parse the optional MODEL_PRICING environment variable. Expected JSON:
 *   {"deepseek-chat":{"inputPer1M":0.27,"outputPer1M":1.10}}
 * Returns an empty table when the variable is absent or empty.
 */
export function parsePricing(raw: string | undefined): PricingTable {
  if (!raw || raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid MODEL_PRICING: must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      'Invalid MODEL_PRICING: expected {"model":{"inputPer1M":number,"outputPer1M":number}}',
    );
  }
  const table: PricingTable = {};
  for (const [model, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) {
      throw new Error(`Invalid MODEL_PRICING entry for "${model}"`);
    }
    const entry = value as Record<string, unknown>;
    const input = entry.inputPer1M;
    const output = entry.outputPer1M;
    if (
      typeof input !== "number" ||
      typeof output !== "number" ||
      !Number.isFinite(input) ||
      !Number.isFinite(output) ||
      input < 0 ||
      output < 0
    ) {
      throw new Error(
        `Invalid MODEL_PRICING entry for "${model}": inputPer1M and outputPer1M must be non-negative numbers`,
      );
    }
    table[model] = { inputPer1M: input, outputPer1M: output };
  }
  return table;
}

/**
 * Estimate USD cost from token usage. Returns null when no pricing data exists
 * for the model or token counts are missing.
 */
export function estimateCostUsd(
  model: string,
  usage: TokenUsage | undefined,
  pricing: PricingTable,
): number | null {
  const price = pricing[model];
  if (!price) return null;
  return estimateCostFromPrice(usage, price);
}

export function estimateCostFromPrice(
  usage: TokenUsage | undefined,
  price: ModelPrice | null,
): number | null {
  if (!usage || !price) return null;
  const prompt = usage.promptTokens;
  const completion = usage.completionTokens;
  if (prompt === undefined && completion === undefined) return null;
  return (
    ((prompt ?? 0) / 1_000_000) * price.inputPer1M +
    ((completion ?? 0) / 1_000_000) * price.outputPer1M
  );
}

/**
 * Conservative pre-flight reservation: estimate prompt tokens from characters
 * (chars / 4) and assume the maximum output tokens will be used.
 * Returns null when pricing is unknown.
 */
export function estimateReservationUsd(
  price: ModelPrice | null,
  promptChars: number,
  maxOutputTokens: number,
): number | null {
  if (!price) return null;
  const estimatedPromptTokens = Math.ceil(Math.max(0, promptChars) / 4);
  const outputTokens = Math.max(0, maxOutputTokens);
  return (
    (estimatedPromptTokens / 1_000_000) * price.inputPer1M +
    (outputTokens / 1_000_000) * price.outputPer1M
  );
}
