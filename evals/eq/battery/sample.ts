/**
 * A sample of the EQ battery spread over its groups, the same every time, so two runs read the same
 * cases: `pnpm eval:eq --sample` and the model gate's `--sample` (`pnpm eval:eq-gate`) both take
 * it. Round by round, one case from each group in the battery's own order, until there are enough.
 */
import type { EqCase } from "./cases";

export function spreadSample(
  cases: readonly EqCase[],
  size: number
): ReadonlySet<string> {
  const byGroup = new Map<string, string[]>();
  for (const testCase of cases) {
    byGroup.set(testCase.group, [
      ...(byGroup.get(testCase.group) ?? []),
      testCase.id,
    ]);
  }
  const picked: string[] = [];
  for (let round = 0; picked.length < size; round += 1) {
    let added = false;
    for (const ids of byGroup.values()) {
      const id = ids[round];
      if (id !== undefined && picked.length < size) {
        picked.push(id);
        added = true;
      }
    }
    if (!added) break;
  }
  return new Set(picked);
}
