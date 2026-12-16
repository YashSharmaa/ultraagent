/**
 * Which arms of the decision layer a question's answer counts from, by the question's registry id
 * (decision ARM1), and any line an arm reads in place of its seed's. The one table is
 * `armsCounted` in `config/settings.ts`; every caller asks `countedReading`. Pure, and kept in the
 * control plane so the settings file may name its type.
 */
export type ArmsCounted = Readonly<
  Record<
    string,
    {
      /** The adapters, as `DecideResult.answeredBy` names them, whose answer counts. */
      readonly arms: readonly string[];
      /** By adapter, a line read in place of the seed's line of that name. */
      readonly lines?: Readonly<
        Record<string, Readonly<Record<string, number>>>
      >;
    }
  >
>;

/**
 * Whether an answer to a question counts, and at which lines (decision ARM1). Undefined is no
 * answer: an arm the table does not list for the question, or an answer that names no arm, so the
 * caller does exactly what it does when the reading is missing. Counted, `line` is the arm's own
 * line where the table gives one, else the seed's. A question the table does not name counts
 * from every arm, at its seed's lines.
 */
export function countedReading(
  table: ArmsCounted,
  prompts: { line(id: string, name: string): number },
  artifact: string,
  answeredBy: string | undefined
): { readonly line: (name: string) => number } | undefined {
  const row = Object.hasOwn(table, artifact) ? table[artifact] : undefined;
  const seed = (name: string) => prompts.line(artifact, name);
  if (row === undefined) return { line: seed };
  if (answeredBy === undefined || !row.arms.includes(answeredBy)) {
    return undefined;
  }
  const own = row.lines?.[answeredBy];
  return { line: (name) => own?.[name] ?? seed(name) };
}
