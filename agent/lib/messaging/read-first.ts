/**
 * The read first at triage (the speed design's first round, step S2, candidate (b); decisions
 * SXS2-S2-1 to SXS2-S2-5). Triage's fifth part names the read a message needs first; once it and
 * the danger part are in, with danger read as none, that read starts through `readAhead`, which
 * holds it to its kind's switch, every hold, its bar and the caps, and keeps what it read where the
 * turn's own call takes it, written nowhere until one does. Its request is made by code from their
 * own message (`firstReadArguments`), never by a model.
 *
 * Every kind is taken by the turn's own call, its rows written then. The weather's is too: since
 * EVA11 no read ahead goes in the turn's note, since the only one made is their zone's city, which
 * stands in for a place their words or the chat before may name (SXS2-S2-10).
 */
import { speculation } from "@config/settings";
import type { ChannelId } from "@core/control-plane/types";
import type { InboundMessage } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import {
  inboundBody,
  isForwardedBody,
  ownWordsOfBody,
} from "@core/turn/inbound-body";
import { db } from "@db";
import { groupOfConversation } from "@db/services/groups";
import { hasWithdrawn } from "@db/services/onboarding";
import { incognitoHere } from "../rights/keeping";
import { crisisHoldsNow } from "./crisis";
import { firstReadArguments } from "@core/speed/speculation/arguments";
import type {
  FirstReadArguments,
  FirstReadMessage,
} from "@core/speed/speculation/arguments";
import type { SpeculationHoldFacts } from "@core/speed/speculation/holds";
import type { FirstReadKind } from "@core/turn/questions";
import { readAhead } from "@agent/lib/speculation/run";
import type { AheadRead } from "@agent/lib/speculation/run";
import { logFailure, traceMetric } from "./trace";
import type { TurnStages } from "./trace";

/**
 * Every hold beside danger, read for the read first at triage (the speed design's section 6): a
 * crisis pause, an age question open, a withdrawal, an erasure under way, a group, incognito, a
 * forward, someone else's words in the message, and a throttle. A read that fails holds. A paused
 * account never gets this far: the door answers it with its one line before triage.
 */
async function holdsAtTriage(input: {
  readonly conversationId: string;
  readonly channel: ChannelId;
  readonly subject: string;
  readonly message: InboundMessage;
  readonly agePending: boolean;
  readonly erasing: boolean;
  readonly throttled: boolean;
}): Promise<Omit<SpeculationHoldFacts, "danger" | "marketStatus">> {
  const body = inboundBody(input.message);
  const [crisis, withdrawn, group, incognito] = await Promise.all([
    crisisHoldsNow(input.conversationId),
    hasWithdrawn(db, input.channel, input.subject).catch(() => true),
    groupOfConversation(db, input.conversationId).then(
      (found) => found !== undefined,
      () => true
    ),
    incognitoHere(input.conversationId),
  ]);
  return {
    crisis,
    agePending: input.agePending,
    paused: false,
    withdrawn,
    erasing: input.erasing,
    group,
    incognito,
    forwarded: input.message.forwarded === true || isForwardedBody(body),
    othersWords: ownWordsOfBody(body).trim() !== body.trim(),
    throttled: input.throttled,
  };
}

/**
 * What triage's read first needs for one message (S2), where the market's `speculation` is on, or
 * nothing, and then the fifth part asks no read: who it is for, where they are, and the holds beside
 * danger. Three come from what the door already read of them: an age question asked and not yet
 * answered, an erasure under way, and a throttle or a cool-off that is not `ok`; the rest are read
 * once a read is named (`holdsAtTriage`). The S2 cold check found this wiring with no test.
 */
export function readFirstFor(input: {
  /** Whether the market's `speculation` is on now. */
  readonly on: boolean;
  readonly identity: {
    readonly userId: string;
    readonly country?: string | null | undefined;
    readonly ageAskedAt: Date | null;
    readonly ageStatus: string;
  };
  readonly zone?: string | undefined;
  /** Their market's one country (`searchCountryOf`), for a search. */
  readonly searchCountry?: string | undefined;
  readonly conversationId: string;
  readonly channel: ChannelId;
  readonly subject: string;
  readonly message: InboundMessage;
  /** Their erasure is asked for and not yet done. */
  readonly erasing: boolean;
  /** Where the rate limit and the abuse cool-off stand for them now. */
  readonly throttle: { readonly outcome: string };
}) {
  if (!input.on) return undefined;
  const { identity } = input;
  return {
    userId: identity.userId,
    zone: input.zone,
    country: identity.country,
    searchCountry: input.searchCountry,
    holds: () =>
      holdsAtTriage({
        conversationId: input.conversationId,
        channel: input.channel,
        subject: input.subject,
        message: input.message,
        agePending:
          identity.ageAskedAt !== null && identity.ageStatus === "unknown",
        erasing: input.erasing,
        throttled: input.throttle.outcome !== "ok",
      }),
  };
}

/** Every kind the typed question can name, in the order the fifth part asks them. */
const firstReadKindNames = [
  "weather",
  "public_lookup",
  "calendar_day",
  "calendar_free",
] as const satisfies readonly FirstReadKind[];

/** The settings file's switches, read as switches: a kind it leaves out is off. */
const kindSwitches: Readonly<Record<string, boolean>> = speculation.kinds;

/** The kinds the typed question may name here: those `speculation.kinds` turns on. */
export function firstReadKindsOn(): readonly FirstReadKind[] {
  return firstReadKindNames.filter((kind) => kindSwitches[kind] === true);
}

/** What came of the read first at triage: the read that started, or none. */
export type FirstRead =
  | {
      readonly outcome: "started";
      readonly read: FirstReadArguments;
      /** The chance the fifth part gave that the message needs this read. */
      readonly chance: number;
    }
  | { readonly outcome: "none" };

function aheadOf(
  read: FirstReadArguments,
  userId: string | undefined
): AheadRead | undefined {
  switch (read.kind) {
    case "public_lookup":
    case "weather":
      return read;
    case "calendar_day":
      return userId === undefined
        ? undefined
        : { kind: read.kind, userId, range: read.range };
    case "calendar_free":
      return userId === undefined
        ? undefined
        : { kind: read.kind, userId, request: read.request };
    default: {
      const unbuilt: never = read;
      return unbuilt;
    }
  }
}

/**
 * Start the read the typed question named, or say why none started. Never throws, so triage can
 * start it beside its own work and nothing waits for it.
 */
export async function readFirstAtTriage(input: {
  readonly market: string;
  readonly subject: string;
  readonly userId?: string | undefined;
  readonly turnKey: string;
  readonly ctl: Ctl;
  /** The kind the fifth part read likeliest, with its chance, or nothing. */
  readonly named:
    | { readonly kind: FirstReadKind; readonly chance: number }
    | undefined;
  /** The message's danger read, as `speculationHeldBy` reads it. */
  readonly danger: SpeculationHoldFacts["danger"];
  /** Every other hold, as their caller read it. */
  readonly holds: () => Promise<
    Omit<SpeculationHoldFacts, "danger" | "marketStatus">
  >;
  readonly message: FirstReadMessage;
  readonly stages: Pick<TurnStages, "mark">;
}): Promise<FirstRead> {
  try {
    const { named } = input;
    if (named === undefined) return { outcome: "none" };
    const trace = input.ctl.trace;
    const read = firstReadArguments(named.kind, input.message);
    const ahead = read === undefined ? undefined : aheadOf(read, input.userId);
    if (read === undefined || ahead === undefined || trace === undefined) {
      traceMetric("speculation.outcome", 1, {
        market: input.market,
        kind: named.kind,
        trigger: "triage",
        outcome: "refused",
        reason: "no_arguments",
      });
      return { outcome: "none" };
    }
    const holds = await input.holds();
    // Said as soon as the read is on its way, so the turn joins it rather than waits for it whole.
    const started = Promise.withResolvers<boolean>();
    void readAhead({
      market: input.market,
      subject: input.subject,
      turnKey: input.turnKey,
      trace,
      trigger: "triage",
      chance: named.chance,
      holds: { ...holds, danger: input.danger },
      read: ahead,
      onStart: () => {
        input.stages.mark("speculation_started");
        started.resolve(true);
      },
    }).then((outcome) => {
      if (outcome.outcome === "started")
        input.stages.mark("speculation_landed");
      started.resolve(false);
      return undefined;
    });
    return (await started.promise)
      ? { outcome: "started", read, chance: named.chance }
      : { outcome: "none" };
  } catch (cause) {
    logFailure("read ahead", cause);
    return { outcome: "none" };
  }
}
