import { isAuditCode } from "@core/audit/events";

const dayMs = 24 * 60 * 60 * 1000;
const hourMs = 60 * 60 * 1000;

/** The first value of a query parameter, trimmed, or nothing. */
export function queryText(raw: string | string[] | undefined) {
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/** A filter that is not a code cannot match a code, so it is dropped rather than searched for. */
export function queryCode(raw: string | string[] | undefined) {
  const value = queryText(raw);
  return value !== undefined && isAuditCode(value) ? value : undefined;
}

/** `24h` or `30d`, in the choices a page offers. Anything else is its first choice. */
export function sinceFrom(
  raw: string | string[] | undefined,
  choices: readonly string[],
  now: number
) {
  const picked = queryText(raw);
  const choice =
    choices.find((option) => option === picked) ?? choices[0] ?? "1d";
  const amount = Number.parseInt(choice, 10);
  return {
    choice,
    since: new Date(now - amount * (choice.endsWith("h") ? hourMs : dayMs)),
  };
}
