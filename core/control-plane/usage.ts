/**
 * The shape of `config/usage.ts`: which family each model-facing tool belongs to, and whether a
 * finished call to it is a value event, a job done (decision OV9). A family
 * is a closed code, so a count by family can never carry a tool's arguments or anyone's words.
 */
import { z } from "zod";

/** In a fixed order, so a turn's family mask reads the same everywhere (TOOL-TURN-COUNTS, IN16). */
export const usageFamilies = [
  // Voice notes, photos and files in, counted at the door rather than as tools.
  "read",
  "lookup",
  "make",
  "tasks",
  "mail",
  "calendar",
  "people",
  "work",
  "remind",
  "buy",
  "groups",
  "browser",
  // The coding workspace: a machine, its tools and what it hands back.
  "code",
  "memory",
  "trust",
  "setup",
] as const;
const usageFamilySchema = z.enum(usageFamilies);

const usageToolSchema = z.strictObject({
  family: usageFamilySchema,
  /** A finished call is a job done for them, which is what activation and WAD count. */
  value: z.boolean(),
});
export type UsageTool = z.infer<typeof usageToolSchema>;

/** Every tool by name. A name ending in `*` covers every tool with that prefix, as in the tools table. */
export const usageTableSchema = z.record(
  z.string().regex(/^[a-z0-9][a-zA-Z0-9_-]*\*?$/u),
  usageToolSchema
);
export type UsageTable = z.infer<typeof usageTableSchema>;

/** Parse and freeze the table. Throws at import on anything invalid. */
export function defineUsage(
  input: z.input<typeof usageTableSchema>
): UsageTable {
  return Object.freeze(usageTableSchema.parse(input));
}

/** A tool's row: its own, or the longest prefix that covers it. Undefined is a tool nobody classed. */
export function usageToolOf(
  table: UsageTable,
  tool: string
): UsageTool | undefined {
  if (Object.hasOwn(table, tool)) return table[tool];
  const prefixes = Object.keys(table)
    .filter((name) => name.endsWith("*") && tool.startsWith(name.slice(0, -1)))
    .toSorted((a, b) => b.length - a.length);
  const [longest] = prefixes;
  return longest === undefined ? undefined : table[longest];
}
