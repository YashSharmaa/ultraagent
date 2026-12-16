/**
 * The tools that tell a person something from our own records, by themselves. What a model writes
 * in the same response as one of these is exactly what that answer stands instead of, so the
 * route model takes it out before the framework ever sees it. See `agent/tools/rights.ts`.
 */
export const recordToolNames = [
  "what_do_you_know",
  "what_did_you_do",
  "export_my_data",
  "delete_everything",
  "change_consent",
] as const;

/** It says its own first line for the same reason: a coordinator's words stop at calling it. */
const speaksForItself = "start_task";

const named: ReadonlySet<string> = new Set([
  ...recordToolNames,
  speaksForItself,
]);

export function answersFromTheRecord(tool: string) {
  return named.has(tool);
}
