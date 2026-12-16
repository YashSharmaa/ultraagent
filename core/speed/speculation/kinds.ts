/**
 * What may be read ahead, and what may start a read ahead (the speed design's first round; decisions SXS2-S1-1 to
 * SXS2-S1-4). A closed list of kinds, each a tools-table row that only reads and the one gated
 * port method it runs. A read done ahead goes through the same gated port as the person's own
 * call would, outside the model's tool loop, so no approval runs and none is asked; what it read
 * is kept for a call of theirs to take, and written nowhere until one does. Mail is no kind: it is
 * not read ahead before it is asked about, until Google's verification (F2).
 *
 * The gate holds a read ahead to its kind's method (decision SXS2-S1-6): every entry of
 * `compose/gate.ts` that takes a call's control refuses one first, before anything is decided,
 * written or reached, unless the gated port names, as its terms' `readAheadMethod`, the very method
 * the call's kind reads. So a send, a write, any other read, a model call and a sign-in's renewal
 * each refuse it, on every port.
 */
import type { CallTrace } from "../../ports/common";
import type { PortId } from "../../control-plane/types";
import type { WorkCode } from "../../telemetry/work";

/** Every kind, in a fixed order. A kind's row below is required by its type. */
export const speculationKindNames = [
  "public_lookup",
  "calendar_day",
  "calendar_free",
  "weather",
] as const;
export type SpeculationKind = (typeof speculationKindNames)[number];

interface SpeculationKindRow {
  /** The tools-table row whose read this is (`config/tools.ts`): a read, always. */
  readonly tool: string;
  /** The gated port and the one method of it the read runs. */
  readonly port: PortId;
  readonly method: string;
  /** Whether a vendor bills us for it, as a search does. */
  readonly paid: boolean;
}

export const speculationKinds = {
  // A search on their own words, where the plain-search precedent passes them.
  public_lookup: {
    tool: "web_search",
    port: "search",
    method: "search",
    paid: true,
  },
  // A day of their own calendar, which carries words other people wrote.
  calendar_day: {
    tool: "calendar-list-events",
    port: "calendar",
    method: "listEvents",
    paid: false,
  },
  // Their own free and busy times, with no one's words in them.
  calendar_free: {
    tool: "calendar-check-availability",
    port: "calendar",
    method: "freeBusy",
    paid: false,
  },
  // A place's forecast from our weather source (step S2): a place's name and their country, and
  // nothing else of theirs, as the weather tool and the lookup ask it. Billed by plan, not by call.
  weather: {
    tool: "weather",
    port: "weather",
    method: "forecast",
    paid: false,
  },
} as const satisfies Readonly<Record<SpeculationKind, SpeculationKindRow>>;

/**
 * A gated port's method that some kind reads ahead: what a gated port may name as its terms'
 * `readAheadMethod`, and the gate then checks against the call's own kind (SXS2-S1-6).
 */
export type ReadAheadMethod =
  (typeof speculationKinds)[SpeculationKind]["method"];

/**
 * What may start a read ahead: the read first at triage and the next page of a search (step S2),
 * and an offer of ours, before the yes (step S3).
 */
export const speculationTriggers = ["triage", "next_page", "offer"] as const;
export type SpeculationTrigger = (typeof speculationTriggers)[number];

/** The work a read done ahead's calls are written as, on the cost ledger and on their spans. */
export const readAheadWork = "speculation" satisfies WorkCode;

/**
 * What a read done ahead is refused with where it may not read: the market's `speculation` off,
 * nobody to keep it for, a call that names no kind of that method's own, or, at the gate, any call
 * but its kind's own read (SXS2-S1-6). Refused before anything is decided or an adapter is reached,
 * so it is never counted as a vendor's error and leaves no row.
 */
export const readAheadRefused = "speculation.refused";

/**
 * What the grant's own reader refuses a read done ahead with where their sign-in is due for
 * renewal: a read ahead renews no sign-in and writes nothing (SXS2-S1-6), so that read is left to a
 * call of theirs, which renews it as before.
 */
export const readAheadRenewal = "speculation.renewal";

/**
 * Whether a call is a read done ahead, from its trace, and what may come of it at one port's
 * method: `own` for a person's own call; the kind and trigger for a read ahead of that method's
 * own kind; `refused` for a call written as a read ahead that names no kind, a kind of another
 * method, or a trigger off the list (fail closed).
 */
export function readAheadAt(
  trace: CallTrace | undefined,
  port: PortId,
  method: string
):
  | { readonly is: "own" }
  | { readonly is: "refused" }
  | {
      readonly is: "ahead";
      readonly kind: SpeculationKind;
      readonly trigger: SpeculationTrigger;
    } {
  if (trace?.work !== readAheadWork) return { is: "own" };
  const kind = speculationKindNames.find((name) => name === trace.ahead?.kind);
  const trigger = speculationTriggers.find(
    (name) => name === trace.ahead?.trigger
  );
  if (kind === undefined || trigger === undefined) return { is: "refused" };
  const row = speculationKinds[kind];
  return row.port === port && row.method === method
    ? { is: "ahead", kind, trigger }
    : { is: "refused" };
}
