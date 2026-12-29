import type { TokenUsage } from "./types.js";

export interface ModelPrice {
  /** USD per 1 million input (prompt) tokens. */
  inputPer1M: number;
  /** USD per 1 million output (completion) tokens. */
  outputPer1M: number;
}

export type PricingTable = Record<string, ModelPrice>;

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
  if (!usage) return null;
  const price = pricing[model];
  if (!price) return null;
  const prompt = usage.promptTokens;
  const completion = usage.completionTokens;
  if (prompt === undefined && completion === undefined) return null;
  const cost =
    ((prompt ?? 0) / 1_000_000) * price.inputPer1M +
    ((completion ?? 0) / 1_000_000) * price.outputPer1M;
  return cost;
}
