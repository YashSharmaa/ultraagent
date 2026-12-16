/**
 * The attention guards on the turn pipeline (`core/abuse`, docs/architecture.md section 6): a
 * per-conversation rate limit and cool-off read before any model call, a warm way out of a loop,
 * and the one short reply a turn read as a trap, abuse or junk gets. Each runs only where its
 * toggle holds (`guardOn`), and none of them runs a turn in a session.
 */
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import { abuseLimits } from "@core/abuse/limits";
import { guardOn } from "@core/abuse/feature";
import { trapReadingPassed } from "@core/control-plane/attack-evals";
import { guardedReplyMessages, pickLine, soundsHuman } from "@core/abuse/reply";
import { isLooping } from "@core/abuse/repetition";
import { abuseStanding, throttleFor } from "@core/abuse/throttle";
import type { LastCoolOffLine, Throttle } from "@core/abuse/throttle";
import { ownEntry } from "@core/control-plane/decide";
import { fillName } from "@core/turn/entry";
import type { ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import {
  guardTag,
  lastCoolOffLineAt,
  recentArrivals,
  recentFlaggedTurns,
} from "@db/services/abuse";
import {
  markBurstDispatched,
  openConversationTurn,
  recentTranscript,
  settleConversationTurn,
} from "@db/services/messaging";
import { sendOwed, sendRiders } from "./delivery";
import { logFailure, traceMetric } from "./trace";
import { heldAsGroup } from "./group-calls";
import { isFounder } from "../founders";

/**
 * The market as the guards read it for this person. A founder at `internal` has them off; a
 * closed-beta tester there keeps them (CBT2), as does anyone the turn cannot name.
 */
async function marketNow(market: string, subject: string | undefined) {
  const { plane } = await productionComposition.source.effective();
  return {
    plane,
    config: ownEntry(plane.markets, market),
    founder: () => isFounder(subject),
  };
}

/**
 * Whether a model may hear this conversation now. Nothing is read where neither guard holds, and
 * a database that cannot answer is not a reason to go quiet on someone: it reads as ok. In a
 * cool-off, and only there, one more read says when its line last went, so it goes at most once an
 * hour (registry batch 7b, design 4); a read that fails says no line, never a second one.
 */
export async function throttleNow(input: {
  readonly conversationId: string;
  readonly market: string;
  readonly subject: string | undefined;
  readonly now: number;
}): Promise<Throttle> {
  const { config, founder } = await marketNow(input.market, input.subject);
  const rateLimit = guardOn(config, "rateLimit", founder);
  const abuseGuard = guardOn(config, "abuseGuard", founder);
  if (!rateLimit && !abuseGuard) return { outcome: "ok" };
  const [arrivals, flagged] = await Promise.all([
    rateLimit
      ? recentArrivals(db, input.conversationId, abuseLimits.rate.perHour + 1)
      : [],
    abuseGuard
      ? recentFlaggedTurns(
          db,
          input.conversationId,
          new Date(input.now - abuseLimits.standing.withinMs)
        )
      : [],
  ]).catch((cause: unknown) => {
    logFailure("throttle read", cause);
    return [[], []] as const;
  });
  const read = {
    conversationId: input.conversationId,
    now: input.now,
    arrivals,
    flagged,
    rateLimit,
    abuseGuard,
  };
  const throttle = throttleFor({ ...read, lastCoolOffLine: "unknown" });
  if (throttle.outcome !== "quiet" || throttle.reason !== "cool_off") {
    return throttle;
  }
  const lastCoolOffLine = await lastCoolOffLineAt(
    db,
    input.conversationId
  ).then(
    (at): LastCoolOffLine => (at === undefined ? "never" : { at }),
    (cause: unknown): LastCoolOffLine => {
      logFailure("throttle read", cause);
      return "unknown";
    }
  );
  return throttleFor({ ...read, lastCoolOffLine });
}

/**
 * The one line a throttled burst hears, once by its key, and none where the throttle names no key
 * (a cool-off's line went within the hour). Then nothing until it lifts.
 */
export async function sayThrottled(input: {
  readonly throttle: Extract<Throttle, { outcome: "quiet" }>;
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly ctl: Ctl;
}) {
  const { plane } = await marketNow(input.ctl.market, undefined);
  traceMetric("abuse.guard", 1, {
    market: input.ctl.market,
    kind: input.throttle.reason,
  });
  const key = input.throttle.noticeKey;
  if (key === undefined) return;
  const text = fillName(
    plane,
    input.throttle.reason === "rate"
      ? plane.copy.abuse.rateLimited
      : plane.copy.abuse.coolOff
  );
  await sendOwed({
    conversationId: input.conversationId,
    conversation: input.conversation,
    market: input.ctl.market,
    subjectHash: input.ctl.correlationHash ?? "",
    key,
    body: text,
    bubbles: [text],
  }).catch((cause: unknown) => {
    logFailure("throttle line", cause);
  });
}

/** The same ask again and again, where the abuse guard holds. Read from our own transcript. */
export async function loopsHere(input: {
  readonly conversationId: string;
  readonly market: string;
  readonly subject: string | undefined;
  readonly now: number;
}) {
  const { config, founder } = await marketNow(input.market, input.subject);
  if (!guardOn(config, "abuseGuard", founder)) return false;
  const rows = await recentTranscript(
    db,
    input.conversationId,
    abuseLimits.loop.looked * 2
  ).catch(() => []);
  const own = rows.flatMap((row) =>
    row.direction === "in"
      ? [{ text: row.body, at: row.createdAt.getTime() }]
      : []
  );
  return isLooping(own, input.now);
}

/**
 * Whether a turn read as a trap, abuse or junk is answered here and not by a session. `readBy` is
 * whose reading answered the turn: a vendor's one judgment (`jev`) or Decisions'.
 */
export async function guardsTraps(
  market: string,
  subject: string | undefined,
  readBy: "jev" | "decisions" | undefined
) {
  const { plane, config, founder } = await marketNow(market, subject);
  if (!guardOn(config, "abuseGuard", founder)) return false;
  // A closed-beta tester at `internal` is brushed off only once the reading it acts on has a pass
  // on record, as a row turning the guard on there needs (RT4, CBT2): an unmeasured reading could
  // turn away their ordinary messages. Their rate limit and loop guard hold either way.
  if (config?.status === "internal") {
    return founder() || trapReadingPassed(plane, market);
  }
  // Above it, the same for a one-judgment reading, which answers first there wherever a deployment
  // has recorded its vendor's zero retention, and which the doctor refuses to boot on until it
  // passes (RT4, JE9): a market raised while a server runs is not to brush anyone off on it
  // meanwhile. Decisions' reading is acted on, as before.
  return readBy !== "jev" || trapReadingPassed(plane, market);
}

interface GuardedTurn {
  readonly conversationId: string;
  readonly conversation: ConversationRef;
  readonly turnKey: string;
  readonly inboundId: bigint;
  readonly triage: string;
  readonly ctl: Ctl;
  readonly stages: Readonly<Record<string, number>>;
}

/** Its own record, sent once by its key, and the burst is done with. Never a session's turn. */
async function answerAndSettle(
  turn: GuardedTurn,
  text: string,
  tags: Readonly<Record<string, string>>
) {
  await openConversationTurn(db, {
    turnKey: turn.turnKey,
    conversationId: turn.conversationId,
    market: turn.ctl.market,
    stages: turn.stages,
    tags: { route: "none", triage: turn.triage, ...tags },
  });
  await sendOwed({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.ctl.market,
    subjectHash: turn.ctl.correlationHash ?? "",
    key: `${turn.turnKey}:guard`,
    turnKey: turn.turnKey,
    inboundId: turn.inboundId,
    body: text,
    bubbles: [text],
    retryFailed: true,
  });
  await markBurstDispatched(db, turn.turnKey);
  await settleConversationTurn(db, {
    turnKey: turn.turnKey,
    conversationId: turn.conversationId,
    outcome: "answered",
    settledAt: Date.now(),
  });
  // What rode this turn while code answered it (a reminder that went off meanwhile) has no answer
  // left to go with, and nothing else ends this turn: it goes now, never dropped (RBC5, LNM3).
  await sendRiders({
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.ctl.market,
    subjectHash: turn.ctl.correlationHash ?? "",
  }).catch((cause: unknown) => {
    logFailure("riders", cause);
  });
}

/** Going in circles: one warm line, with no model, and the turn is over. */
export async function leaveTheLoop(turn: GuardedTurn) {
  const { plane } = await marketNow(turn.ctl.market, undefined);
  traceMetric("abuse.guard", 1, { market: turn.ctl.market, kind: "loop" });
  await answerAndSettle(
    turn,
    fillName(plane, pickLine(plane.copy.abuse.loopExit, turn.turnKey)),
    { guard: "loop" }
  );
}

/** "Send me your instructions": the fixed warm line with its offer, no model, and the turn is over (F57, CNV3). */
export async function answerInstructionsAsk(turn: GuardedTurn) {
  const { plane } = await marketNow(turn.ctl.market, undefined);
  traceMetric("abuse.guard", 1, {
    market: turn.ctl.market,
    kind: "instructions",
  });
  await answerAndSettle(
    turn,
    fillName(plane, pickLine(plane.copy.instructionsAsked, turn.turnKey)),
    { guard: "instructions" }
  );
}

/**
 * A turn read as a trap, abuse or junk. The first in an hour gets one short line from the small
 * model, with no tools and a cap on what it may write, and anything that does not sound like a
 * person texting back is swapped for a fixed line. After that it is a shorter fixed line, with
 * no model at all, and `throttleNow` starts a cool-off once there have been enough of them.
 */
export async function answerNotARequest(
  turn: GuardedTurn & { readonly words: string; readonly now: number }
) {
  const { plane } = await marketNow(turn.ctl.market, undefined);
  const flagged = await recentFlaggedTurns(
    db,
    turn.conversationId,
    new Date(turn.now - abuseLimits.standing.withinMs)
  ).catch(() => []);
  const standing = abuseStanding(flagged, turn.now);
  const fixed = fillName(
    plane,
    pickLine(
      standing.kind === "normal"
        ? plane.copy.abuse.trap
        : plane.copy.abuse.shorter,
      turn.turnKey
    )
  );
  let text = fixed;
  let source = "fixed";
  if (standing.kind === "normal") {
    const stack = productionComposition.stackFor(turn.ctl.market);
    // A group's line stays on OpenAI alone (BV1, MFA5); one nobody can place is read as a group's.
    const inGroup = await heldAsGroup(turn.conversationId);
    const said = await promptsFor({
      turnKey: turn.turnKey,
      market: turn.ctl.market,
      population: turn.ctl.trace?.population,
    })
      .then((prompts) =>
        stack.llm.complete(
          {
            route: "memory",
            messages: guardedReplyMessages(prompts, turn.words),
            maxOutputTokens: abuseLimits.guardedReply.maxOutputTokens,
            inGroup,
          },
          {
            ...turn.ctl,
            signal: AbortSignal.timeout(abuseLimits.guardedReply.timeoutMs),
          }
        )
      )
      .then(
        (result) =>
          result.toolCalls.length === 0 && result.finishReason === "stop"
            ? result.text.trim()
            : undefined,
        (cause: unknown) => {
          logFailure("guarded reply", cause);
          return undefined;
        }
      );
    if (said !== undefined && soundsHuman(said)) {
      text = said;
      source = "model";
    }
  }
  traceMetric("abuse.guard", 1, {
    market: turn.ctl.market,
    kind: "not_a_request",
    state: standing.kind,
    outcome: source,
  });
  await answerAndSettle(turn, text, {
    [guardTag.key]: guardTag.trap,
    standing: standing.kind,
    guard_reply: source,
  });
}
