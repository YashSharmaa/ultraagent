/**
 * A read done ahead (the speed design's first round, step S1; decisions SXS2-S1-1 to SXS2-S1-4),
 * started through the market's gated port with `work: "speculation"`: the port keeps what it read,
 * marked, for a call of theirs to take, and writes it nowhere until one does. Only where the
 * market's `speculation` and the kind's own switch are on, past every hold and inside every cap.
 * It sends, books, pays and writes nothing, asks nothing and offers no link: a read the person
 * could not make now, such as a calendar they have not connected or one whose sign-in is due for
 * renewal, is refused and never asked about. The gate holds every call made with its control to
 * its kind's one read (SXS2-S1-6). Steps S2 (the read first at triage) and S3 (an offer of ours)
 * start one; nothing does before them.
 */
import { productionComposition } from "@compose/production";
import { speculation } from "@config/settings";
import { featureOnIn, ownEntry } from "@core/control-plane/decide";
import type { MarketId } from "@core/control-plane/types";
import type { CalendarPort } from "@core/ports/calendar";
import {
  ApprovalRequiredError,
  EmptyChainError,
  PortDeniedError,
  PortError,
} from "@core/ports/common";
import type { CallTrace, Ctl } from "@core/ports/common";
import type { SearchQuery } from "@core/ports/search";
import type { WeatherQuery } from "@core/ports/weather";
import { speculationCappedBy } from "@core/speed/speculation/caps";
import type { SpeculationRefusal } from "@core/speed/speculation/counts";
import { speculationHeldBy } from "@core/speed/speculation/holds";
import type { SpeculationHoldFacts } from "@core/speed/speculation/holds";
import {
  readAheadRefused,
  readAheadRenewal,
  readAheadWork,
  speculationKinds,
} from "@core/speed/speculation/kinds";
import type {
  SpeculationKind,
  SpeculationTrigger,
} from "@core/speed/speculation/kinds";
import { spendWindowStart } from "@core/telemetry/spend";
import {
  connectionWordsOf,
  onGoogleAccount,
} from "@agent/lib/google-workspace/client";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";

/**
 * What each kind reads, as its own tool would ask it, less the token: a search on the person's own
 * words, a day of their calendar, or their free and busy times. Indexed by every kind, so a kind
 * added to the list does not compile until it has its read here.
 */
interface ReadOfKind {
  readonly public_lookup: { readonly query: SearchQuery };
  readonly calendar_day: {
    readonly userId: string;
    readonly range: Omit<Parameters<CalendarPort["listEvents"]>[0], "access">;
  };
  readonly calendar_free: {
    readonly userId: string;
    readonly request: Omit<Parameters<CalendarPort["freeBusy"]>[0], "access">;
  };
  readonly weather: { readonly query: WeatherQuery };
}

/** One read done ahead, of one kind, as its own tool would ask it. */
export type AheadRead = {
  readonly [K in SpeculationKind]: { readonly kind: K } & ReadOfKind[K];
}[SpeculationKind];

type AheadOutcome =
  | { readonly outcome: "started" | "failed" }
  | { readonly outcome: "refused"; readonly reason: SpeculationRefusal };

/** A person's reads ahead today, and a turn's, in this process. */
interface DayCount {
  readonly day: number;
  reads: number;
  paid: number;
}
interface TurnCount {
  reads: number;
  pages: number;
}

/** The most people and turns a process keeps counts for before it starts again. */
const countsKept = 5000;
const today = new Map<string, DayCount>();
const turns = new Map<string, TurnCount>();
const atOnce = new Map<string, number>();
let processAtOnce = 0;

function dayCountOf(subject: string, now: number) {
  const day = spendWindowStart(now, "day");
  const held = today.get(subject);
  if (held?.day === day) return held;
  if (today.size >= countsKept) today.clear();
  const fresh = { day, reads: 0, paid: 0 };
  today.set(subject, fresh);
  return fresh;
}

function turnCountOf(turnKey: string) {
  const held = turns.get(turnKey);
  if (held) return held;
  if (turns.size >= countsKept) turns.clear();
  const fresh = { reads: 0, pages: 0 };
  turns.set(turnKey, fresh);
  return fresh;
}

/** Why a read that started came to nothing it could keep: a refusal, or a failure. */
function refusalOf(cause: unknown): SpeculationRefusal | undefined {
  if (connectionWordsOf(cause) !== undefined) return "not_connected";
  if (cause instanceof PortError && cause.code === readAheadRenewal) {
    return "renewal";
  }
  if (
    cause instanceof ApprovalRequiredError ||
    cause instanceof PortDeniedError ||
    cause instanceof EmptyChainError ||
    (cause instanceof PortError && cause.code === readAheadRefused)
  ) {
    return "port";
  }
  return undefined;
}

async function readIt(read: AheadRead, market: MarketId, ctl: () => Ctl) {
  const stack = productionComposition.stackFor(market);
  switch (read.kind) {
    case "public_lookup":
      await stack.search.search(read.query, ctl());
      return;
    case "weather":
      await stack.weather.forecast(read.query, ctl());
      return;
    case "calendar_day":
      await onGoogleAccount({
        userId: read.userId,
        stack,
        ability: "calendar.read",
        ctl,
        execute: (gated, access, watched) =>
          gated.calendar.listEvents({ access, ...read.range }, watched),
      });
      return;
    case "calendar_free":
      await onGoogleAccount({
        userId: read.userId,
        stack,
        ability: "calendar.read",
        ctl,
        execute: (gated, access, watched) =>
          gated.calendar.freeBusy({ access, ...read.request }, watched),
      });
      return;
    default: {
      // Every kind has its read above: one added to the list does not compile until it does.
      const unread: never = read;
      throw new Error(`No read ahead is built for ${JSON.stringify(unread)}.`);
    }
  }
}

/**
 * Start one read ahead, or say why not. Never throws, so a caller may start it beside its own work
 * and need not wait for it.
 */
export async function readAhead(input: {
  readonly market: MarketId;
  /** The person's subject hash, as every call of theirs is keyed. */
  readonly subject: string;
  /** The turn it is for, whose caps it counts against. */
  readonly turnKey: string;
  /** The trace of the message it is for. Its calls go as `speculation` under it. */
  readonly trace: CallTrace;
  readonly trigger: SpeculationTrigger;
  /** The chance the typed question gave that the message needs this read (`triage` only). */
  readonly chance?: number | undefined;
  readonly holds: Omit<SpeculationHoldFacts, "marketStatus">;
  readonly read: AheadRead;
  /**
   * Told the moment the read starts, past every check, before it has landed: so a turn can know
   * it is on its way and join it, rather than wait for it to finish (step S2).
   */
  readonly onStart?: (() => void) | undefined;
}): Promise<AheadOutcome> {
  const { market, subject, trigger, read } = input;
  const kind = read.kind;
  const labels = { market, kind, trigger };
  const refused = (reason: SpeculationRefusal): AheadOutcome => {
    traceMetric("speculation.outcome", 1, {
      ...labels,
      outcome: "refused",
      reason,
    });
    return { outcome: "refused", reason };
  };
  const effective = await productionComposition.source
    .effective()
    .catch((cause: unknown) => {
      logFailure("read ahead", cause);
      return undefined;
    });
  if (effective === undefined) return refused("unreadable");
  const { plane } = effective;
  if (!featureOnIn(plane, market, "speculation")) return refused("off");
  // The settings file is edited by hand: a kind it turns off, or leaves out, reads nothing ahead.
  if (ownEntry(speculation.kinds, kind) !== true) return refused("kind_off");
  const hold = speculationHeldBy({
    ...input.holds,
    marketStatus: Object.hasOwn(plane.markets, market)
      ? plane.markets[market]?.status
      : undefined,
  });
  if (hold !== undefined) return refused(hold);
  const { paid } = speculationKinds[kind];
  if (trigger === "triage") {
    const bar = paid ? speculation.bars.paid : speculation.bars.free;
    if (input.chance === undefined || !(input.chance >= bar)) {
      return refused("below_bar");
    }
  }
  const spend = await productionComposition.meter
    .spendState(market, subject)
    .catch((cause: unknown) => {
      logFailure("read ahead", cause);
      return "degrade" as const;
    });
  const now = Date.now();
  const day = dayCountOf(subject, now);
  const turn = turnCountOf(input.turnKey);
  const nextPage = trigger === "next_page";
  const cap = speculationCappedBy({
    load: {
      readsToday: day.reads,
      paidToday: day.paid,
      microsToday: productionComposition.meter.aheadMicros(market, subject),
      personAtOnce: atOnce.get(subject) ?? 0,
      processAtOnce,
      turnReads: turn.reads,
      turnPages: turn.pages,
    },
    limits: speculation,
    paid,
    nextPage,
    spend,
  });
  if (cap !== undefined) return refused(cap);
  day.reads += 1;
  if (paid) day.paid += 1;
  if (nextPage) turn.pages += 1;
  else turn.reads += 1;
  atOnce.set(subject, (atOnce.get(subject) ?? 0) + 1);
  processAtOnce += 1;
  traceMetric("speculation.started", 1, labels);
  input.onStart?.();
  const signal = AbortSignal.timeout(speculation.readTimeoutMs);
  const ctl = (): Ctl => ({
    market,
    signal,
    deadlineAt: now + speculation.readTimeoutMs,
    correlationHash: subject,
    trace: { ...input.trace, work: readAheadWork, ahead: { kind, trigger } },
  });
  try {
    await readIt(read, market, ctl);
    return { outcome: "started" };
  } catch (cause) {
    const reason = refusalOf(cause);
    if (reason !== undefined) return refused(reason);
    logFailure("read ahead", cause);
    traceMetric("speculation.outcome", 1, { ...labels, outcome: "failed" });
    return { outcome: "failed" };
  } finally {
    const left = (atOnce.get(subject) ?? 1) - 1;
    if (left > 0) atOnce.set(subject, left);
    else atOnce.delete(subject);
    processAtOnce = Math.max(0, processAtOnce - 1);
  }
}
