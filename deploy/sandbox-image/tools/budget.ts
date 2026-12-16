/**
 * The image's size budget (SR19, decision HX53). The image is the hidden cold
 * start of every new runner, so it holds the data stack and nothing optional:
 * models and an office suite are bundles. A build over budget fails, and the
 * budget only moves in a reviewed change to image.json.
 */
import type { ImageSpec } from "./spec.ts";

const mib = 1024 * 1024;

export interface BudgetResult {
  readonly passed: boolean;
  readonly lines: readonly string[];
}

export function checkBudget(
  budget: ImageSpec["budget"],
  measured: {
    readonly uncompressedBytes: number;
    readonly compressedBytes: number;
  }
): BudgetResult {
  const rows = [
    ["uncompressed", measured.uncompressedBytes, budget.uncompressedMiB],
    ["compressed (gzip -6)", measured.compressedBytes, budget.compressedMiB],
  ] as const;
  const lines = rows.map(([label, bytes, limit]) => {
    const used = bytes / mib;
    const verdict = used <= limit ? "within" : "OVER";
    return `${label}: ${used.toFixed(0)} MiB of ${String(limit)} MiB, ${verdict} (${((used / limit) * 100).toFixed(0)}%)`;
  });
  return {
    passed: rows.every(([, bytes, limit]) => bytes / mib <= limit),
    lines,
  };
}
