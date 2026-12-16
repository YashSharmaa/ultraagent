/**
 * An errand watch's look (core-build, AE120 to AE141; I1 to I6). One look reads the new mail since
 * the watch's counter, places each message on positive proof, reads its kind and an answer's gist,
 * and writes what it read in one step onto the row as it stands (`mergeErrandWatchLook`): readings
 * set if absent, the counter and `since` forward, ids seen by union, a read's failure as a fact.
 * Then it tells, from the row as committed, every reading still owed a line, one line per reply,
 * each under a key that names the person and the mail and no watch (I2), reserved only while the
 * watch is active (I5), and marks each line known to have gone (`toldAt`). Its chaser goes the
 * same way, once per chase time. A look never writes the watch's status, its parties or its chase,
 * so nothing it reads or fails to read ends the watch (I1) and no tap or send of theirs is undone
 * by it (I3); a chain only sees it (I6). Only its time limit ends it here: at the limit the watch
 * looks once more, tells what it owes, says the end line, and then ends in a step that re-reads the
 * row (AE108, AE131). A read that fails skips only the reading: lines already owed still go.
 *
 * Round 4 (er-r4, EC1 to EC4): only what the notify gate lets through is a line; the quiet rest
 * changes the errand's case card in place where the chat keeps one, or rides the next line, the
 * chaser's or the end line as one rider where it does not. The card goes up only beside a line that
 * went, and is drawn from the row alone.
 *
 * Escalation (esc, EX6): where this look's own read went through and `escalationProof` holds on the
 * row as committed, the next step is offered once, on a line of its own, keyed by the step and its
 * window. No reply's line and no chaser carries [Escalate].
 */
import { productionComposition } from "@compose/production";
import { escalationBook } from "@config/trips";
import { errandMail } from "@config/settings";
import { channelIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type { MailBatch } from "@core/monitors/batch";
import { daysRun, nextCheckAt } from "@core/monitors/cadence";
import type { MonitorHit } from "@core/monitors/check";
import {
  chaserDraftOf,
  errandChaseDue,
  errandLineHit,
  errandReadParked,
  errandStanding,
  readingOf,
} from "@core/monitors/errand";
import type {
  ErrandLook,
  ErrandReading,
  ErrandStanding,
  ErrandWatchTarget,
  ToldReading,
} from "@core/monitors/errand";
import {
  errandCardShows,
  errandRider,
  riderNamed,
} from "@core/monitors/case-card";
import {
  alertButtons,
  chaseButtons,
  errandButton,
  withButton,
} from "@core/monitors/keys";
import {
  errandClaims,
  escalationOfferText,
  escalationProof,
  plainAnswerNames,
  plainAnswerText,
  provisionalLine,
  receiptsCanEscalate,
  reconcileClaims,
  restingClaim,
  stanceDefinite,
  stanceHolds,
} from "@core/monitors/resolution";
import type { MonitorCopy } from "@core/monitors/model";
import { alertText, chaseText, expiredText } from "@core/monitors/words";
import { heldByMeeting } from "@core/proactive/decide";
import { dayZoneOf } from "@core/turn/disclosure";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  endErrandAtLimit,
  errandChaseKeyOf,
  errandEscalateKeyOf,
  finishMonitorCheck,
  mergeErrandWatchLook,
  monitorById,
} from "@db/services/monitors";
import type { Monitor } from "@db/services/monitors";
import { readConversationForProactive } from "@db/services/proactive";
import { standingNewsWaits } from "../automations/cadence";
import { chainSeesErrandWatch } from "../errands/chain-events";
import { lapsedProviderOf } from "../google-workspace/client";
import {
  countConsumerRead,
  coveredBy,
  pushedMailboxOf,
} from "../mail-push/batch";
import { mayWorkFor, reachPerson } from "../messaging/proactive";
import type { ReachOutcome } from "../messaging/proactive";
import { subjectHash } from "../messaging/subject";
import { logFailure, traceMetric } from "../messaging/trace";
import { inMeetingNow } from "../proactive/busy";
import { draftChaser } from "./chase";
import {
  errandCardPlace,
  refreshErrandCard,
  refreshErrandCardSoon,
} from "./errand-card";
import type { ErrandCardPlace } from "./errand-card";
import {
  claimOf,
  countriesOfMarket,
  errandLineHashOf,
  gistOf,
  kindErrandReplies,
  readErrandMail,
} from "./errand";
import { accountOwnerOf } from "./read";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const readLimitMs = 15_000;
/** Someone nothing may go to right now is looked at again this much later, and not read. */
const notNowMs = 6 * hourMs;
/** A channel that would not carry a line is tried again after this. */
const refusedRetryMs = hourMs;
/** A held line goes this long after the meeting that held it ends. */
const afterMeetingMs = 2 * minuteMs;
/**
 * Mail this young that placed on nobody is not final (AE135): a follow-up of theirs may still be
 * adding the Message-ID or the party that places it, so the look leaves it unseen and its counter
 * where it was, and the next look reads it again. A push look hands such a watch its batch again
 * once the mail is this old (round 7, R7-9), so that next look reads nothing from the mailbox.
 */
const { youngMs } = errandMail;

/** The kinds whose line carries what the reply says: an answer, part of one, an ask, a refusal. */
const gistKinds: ReadonlySet<string> = new Set([
  "answer",
  "partial",
  "needs_you",
  "declined",
]);

/** The kinds whose reply is a claim on their question (er-r56): an answer, part of one, a refusal. */
const claimKinds: ReadonlySet<string> = new Set([
  "answer",
  "partial",
  "declined",
]);

/** The kinds a line goes for as an acknowledgement: never an answer they wait on. */
const ackKinds: ReadonlySet<string> = new Set(["acknowledged", "away"]);

export type ErrandLookOutcome =
  | "quiet"
  | "alerted"
  | "held"
  | "ended"
  | "unreadable"
  | "deferred"
  | "stopped";

interface ErrandClaim {
  readonly monitor: Monitor;
  readonly token: string;
  readonly target: ErrandWatchTarget;
}

interface ErrandContext {
  readonly now: number;
  readonly copy: MonitorCopy;
  readonly via?: "push" | "poll" | undefined;
  /** The plane the sweep read, for whether their mailbox is pushed (round 7, R7-3). */
  readonly plane?: ControlPlane | undefined;
  /** The push look's one read of their mailbox, which the look takes its mail from (R7-2). */
  readonly mail?: MailBatch | undefined;
  /**
   * Whether escalation is on where the watch runs (`features.errandEscalation`; er-ship, EI1; esc,
   * EX7). Off, no line offers the ladder.
   */
  readonly escalation: boolean;
}

interface Person {
  readonly subject: string;
  readonly zone: string;
  /** Their own zone, where it is known (ESW9): an escalation's business days are counted in it. */
  readonly knownZone: string | undefined;
}

/** Who they are and where, for the ledger's subject and the zone a line's times are in. */
async function personOf(monitor: Monitor, now: number) {
  const row = await readConversationForProactive(db, monitor.conversationId);
  const channel = channelIdSchema.safeParse(row?.channel);
  if (!row || !channel.success) return undefined;
  const knownZone = personZone(row, now).zone;
  return {
    subject: subjectHash(channel.data, row.externalId),
    zone: knownZone ?? "UTC",
    knownZone,
  };
}

/** The look's end: its lease let go, and its next look unless one set meanwhile is sooner. */
async function finish(
  claim: ErrandClaim,
  now: number,
  next: number,
  deferred?: boolean
) {
  const landed = await finishMonitorCheck(db, {
    id: claim.monitor.id,
    token: claim.token,
    read: claim.monitor,
    now,
    nextCheckAt: next,
    deferred,
  });
  if (!landed) {
    traceMetric("monitor.fenced", 1, {
      market: claim.monitor.market,
      kind: claim.monitor.kind,
    });
  }
}

/**
 * Whether an escalation could rest on what this watch reads (esc, EX11): escalation is on where it
 * runs and its organisation's ladder has a step with a sourced window. Only then is an automatic
 * acknowledgement read whole, and only then may no look of it go without a read (SXR2).
 */
function escalationRests(claim: ErrandClaim, context: ErrandContext) {
  return (
    context.escalation &&
    receiptsCanEscalate(claim.target, escalationBook, claim.monitor.market)
  );
}

/**
 * Whether this look may read nothing (round 7, R7-3): their mailbox is pushed and has handed the
 * watch everything up to its counter, and nothing the look decides rests on a reply not having
 * come: no chase due, the watch not at its limit, and no escalation that could rest on what it
 * reads (an offer rests on no reply having come, esc EX1; SXR2), each of which reads fresh.
 */
async function covered(claim: ErrandClaim, context: ErrandContext) {
  const { monitor, target } = claim;
  const { now } = context;
  if (context.plane === undefined) return false;
  if ((target.mailbox ?? "google") !== "google") return false;
  if (now >= monitor.expiresAt.getTime()) return false;
  if (escalationRests(claim, context)) return false;
  const standing = errandStanding(target, monitor.state);
  if (errandChaseDue(target, monitor.state, standing, now)) return false;
  const pushed = await pushedMailboxOf(
    accountOwnerOf(monitor.createdByUserId),
    context.plane
  );
  return coveredBy(pushed, monitor.state.reply?.errand?.historyId, now);
}

/**
 * Read and place what is new (steps 2 and 3): the look's log, never yet written. A read refused
 * for a lapsed sign-in, or failing any other way, is a fact on the log and nothing more (AE96).
 * Where an escalation could rest on the watch's receipts (`escalationRests`; esc, EX11), an
 * automatic acknowledgement is read whole as it is kinded, so its reading says whether it is a
 * receipt.
 */
async function readNew(
  claim: ErrandClaim,
  person: Person,
  context: ErrandContext
): Promise<ErrandLook> {
  const { monitor, target } = claim;
  const { now } = context;
  const via = context.via ?? "poll";
  const stack = productionComposition.stackFor(monitor.market);
  const userId = accountOwnerOf(monitor.createdByUserId);
  const ctl = (): Ctl => ({
    market: monitor.market,
    signal: AbortSignal.timeout(readLimitMs),
    correlationHash: person.subject,
    consumer: "errand",
  });
  const since = monitor.state.reply?.since ?? monitor.createdAt.getTime();
  let read: Awaited<ReturnType<typeof readErrandMail>>;
  try {
    read = await readErrandMail({
      stack,
      userId,
      state: monitor.state,
      since,
      ctl,
      batch: context.mail,
      covered: context.mail === undefined && (await covered(claim, context)),
    });
    countConsumerRead("errand", read.via, monitor.market);
  } catch (cause) {
    const lapsed = lapsedProviderOf(cause) !== undefined;
    if (!lapsed) logFailure("monitor read", cause);
    traceMetric("monitor.parked_connection", 1, {
      market: monitor.market,
      kind: monitor.kind,
      outcome: lapsed ? "parked" : "read_failed",
    });
    return {
      failed: { at: now, reason: lapsed ? "connection" : "read" },
      now,
    };
  }
  const known = monitor.state.reply?.errand?.readings ?? {};
  const fresh = read.mail.filter(
    ({ id }) => known[errandLineHashOf(monitor, id)] === undefined
  );
  const replies = await kindErrandReplies({
    stack,
    market: monitor.market,
    userId,
    target,
    state: monitor.state,
    mail: fresh,
    zone: person.zone,
    subject: person.subject,
    now,
    // Read whole only where an escalation could rest on what it reads (esc, EX11).
    wholeReceipts: escalationRests(claim, context),
  });
  const readings: Record<string, ErrandReading> = {};
  /* oxlint-disable eslint/no-await-in-loop -- A handful of replies a look, each its own read. */
  for (const reply of replies) {
    traceMetric("monitor.reply_kind", 1, {
      market: monitor.market,
      kind: reply.kind,
      via,
    });
    // A mail claiming a party's name is never read for its words (EC3).
    const gist =
      gistKinds.has(reply.kind) && reply.proof !== "claimed"
        ? await gistOf({
            stack,
            market: monitor.market,
            userId,
            subject: person.subject,
            message: { id: reply.message.id, threadId: reply.message.threadId },
          })
        : undefined;
    // What it says to their question (er-r56): an answer's, a part answer's or a refusal's claim.
    const question = target.errand.question;
    const stance =
      reply.proof === "claimed" ||
      question === undefined ||
      !claimKinds.has(reply.kind)
        ? undefined
        : reply.kind === "declined"
          ? "unclear"
          : gist === undefined
            ? undefined
            : await claimOf({
                stack,
                market: monitor.market,
                subject: person.subject,
                question,
                gist,
              });
    readings[errandLineHashOf(monitor, reply.message.id)] = {
      ...readingOf({
        reply,
        ours: target.errand.ours,
        gist,
        now,
      }),
      claim: stance,
    };
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const placed = new Set(replies.map(({ message }) => message.id));
  const young = read.mail.filter(
    ({ id, receivedAt }) =>
      !placed.has(id) && receivedAt !== undefined && receivedAt > now - youngMs
  );
  const left = new Set(young.map(({ id }) => id));
  return {
    readings,
    seen: read.mail.map(({ id }) => id).filter((id) => !left.has(id)),
    historyId: young.length > 0 ? undefined : read.historyId,
    readThrough: young.length > 0 ? undefined : read.readThrough,
    okAt: now,
    now,
  };
}

/** When the next line may go, where something holds them all: a meeting they are in (WT13). */
async function meetingUntil(claim: ErrandClaim, person: Person, now: number) {
  const { monitor } = claim;
  if (
    !heldByMeeting({
      kind: "report",
      askedForThisTime: false,
      urgent: monitor.atNight,
    })
  ) {
    return undefined;
  }
  const until = await inMeetingNow({
    userId: accountOwnerOf(monitor.createdByUserId),
    market: monitor.market,
    subject: person.subject,
    now,
  });
  return until !== undefined && until > now
    ? until + afterMeetingMs
    : undefined;
}

/** How a reach came out for a watch's line: gone, still owed until a time, or the watch is over. */
type LineFate =
  | { readonly fate: "told" }
  | { readonly fate: "owed"; readonly until: number }
  | { readonly fate: "stopped" };

function fateOf(reached: ReachOutcome, now: number, cadence: number): LineFate {
  if ("outcome" in reached) {
    switch (reached.outcome) {
      case "sent":
        return { fate: "told" };
      // Only a person's relayed line is told it may have reached them (LAH1); were a watch's ever
      // so, it may have, so it is never sent again.
      case "unclear":
        return { fate: "told" };
      case "stopped":
        return { fate: "stopped" };
      case "refused":
        return { fate: "owed", until: now + refusedRetryMs };
      case "deferred":
      case "in_hand":
        return { fate: "owed", until: cadence };
    }
  }
  if (reached.action === "hold") return { fate: "owed", until: reached.until };
  return { fate: "owed", until: now + notNowMs };
}

/**
 * One owed reading's line (step 5): rendered from the reading and the person's sends alone, so a
 * retry says the same words and costs no model. Where the words read as a promotion and are not
 * sent, it is said again without the gist, then without the subject (AE140), so a line is never
 * owed for good for its words.
 */
async function tellOne(input: {
  readonly claim: ErrandClaim;
  readonly context: ErrandContext;
  readonly person: Person;
  readonly owed: ToldReading;
  readonly standing: ErrandStanding;
  readonly cadence: number;
  /** What the notify gate kept quiet, riding this line as one more (EC2), where no card shows it. */
  readonly rider?: string | undefined;
  /** The row as committed, for what the errand's claims and its escalation come to (er-r56). */
  readonly row: Monitor;
}): Promise<LineFate & { readonly hit?: MonitorHit; readonly text?: string }> {
  const { claim, context, person, owed, standing } = input;
  const { monitor } = claim;
  const target = targetOf(claim, input.row);
  const { now, copy } = context;
  const answer = !ackKinds.has(owed.reading.kind);
  // The plain answer, where this reply makes one (er-r56). A reply's line never offers escalation:
  // a reply of any kind is no silence (esc, EX1), and the offer is a line of its own (EX6).
  const plain = plainAnswerOf({
    owed,
    target,
    state: input.row.state,
    zone: person.zone,
    copy,
  });
  const buttonsOf = (planned: boolean) => {
    const rows = alertButtons({
      monitorId: monitor.id,
      offerKey: undefined,
      keeps: true,
      copy,
    });
    return planned
      ? withButton(rows, errandButton(monitor.id, "close", copy))
      : rows;
  };
  const variants: readonly ErrandReading[] = [
    owed.reading,
    { ...owed.reading, gist: undefined },
    { ...owed.reading, gist: undefined, subject: undefined },
  ];
  let fate: LineFate = { fate: "owed", until: input.cadence };
  for (const [index, reading] of variants.entries()) {
    const lineHit = errandLineHit({ ...owed, reading }, standing);
    const hit =
      input.rider === undefined || lineHit.errand === undefined
        ? lineHit
        : { ...lineHit, errand: { ...lineHit.errand, rider: input.rider } };
    // The plain answer is said whole, or the reply's own line without its gist where it was not.
    const planned = index === 0 && plain !== undefined;
    const text = planned
      ? [plain.text, input.rider]
          .filter((part) => part !== undefined)
          .join("\n\n")
      : alertText({
          hit,
          target,
          copy,
          zone: person.zone,
          now,
          offer: "none",
          ends: false,
        });
    // oxlint-disable-next-line eslint/no-await-in-loop -- At most three tries, one after another.
    const reached = await reachPerson({
      kind: "report",
      conversationId: monitor.conversationId,
      key: `errand:${owed.key}`,
      text,
      // A reply is no time they named: quiet hours hold it, unless they said to be told even at
      // night (N12, NL14).
      askedForThisTime: false,
      urgent: monitor.atNight,
      requestedAt: target.errand.sentAt,
      // What they asked to find out: the cap never holds it, quiet hours do (critic medium 7).
      answerTheyAwait: answer ? true : undefined,
      buttons: buttonsOf(planned),
      whole: true,
      watch: { id: monitor.id },
    });
    const promotional =
      "action" in reached &&
      reached.action === "drop" &&
      reached.reason === "promotional_off";
    fate = fateOf(reached, now, input.cadence);
    if (fate.fate === "told") {
      if (planned && plain.matched !== undefined) {
        traceMetric("errand.provisional_matched", plain.matched ? 1 : 0, {
          market: monitor.market,
        });
      }
      return { ...fate, hit, text };
    }
    if (!promotional) return fate;
  }
  return fate;
}

/**
 * The plain answer a told reply makes (er-r56, plan round 5): only for a sure answer, part answer
 * or refusal whose claim on their question is definite, said from every party's claim reconciled,
 * never compared with the provisional reading (er-final, EK1), three sentences at most, with whether
 * the reading matched kept as a measure alone. Undefined otherwise: the reply's own line.
 *
 * Each reply is told by its own reading (er-esc, EG3): the plain answer, and so a stance, is said
 * only on the party's newest claim-bearing reading, and from the claims that stood when that reply
 * arrived, so an older reply of theirs told in the same look (a yes, then a no) is its own line with
 * its own gist and no stance, and two parties' replies in one look are never one line said twice.
 *
 * A reply is told by the plain answer only where the plain answer names its own claim, gist and all
 * (er-words, EH1): a third party's that an agreement between the first two would leave unnamed, or
 * one with no gist, is told by its own line instead.
 */
function plainAnswerOf(input: {
  readonly owed: ToldReading;
  readonly target: ErrandWatchTarget;
  readonly state: Monitor["state"];
  readonly zone: string;
  readonly copy: MonitorCopy;
}) {
  const { reading, party, key } = input.owed;
  if (
    !claimKinds.has(reading.kind) ||
    !reading.sure ||
    reading.automatic ||
    party === undefined ||
    !stanceDefinite(reading.claim)
  ) {
    return undefined;
  }
  const claims = errandClaims(input.target, input.state, escalationBook);
  const newest = claims.find(
    ({ address }) => address.toLowerCase() === party
  )?.key;
  if (newest !== key) return undefined;
  const reconciled = reconcileClaims(
    claims.filter(({ at }) => at <= reading.at),
    input.target.errand.question,
    escalationBook
  );
  const provisional = input.state.reply?.errand?.provisional;
  const { question } = input.target.errand;
  if (!plainAnswerNames(reconciled).includes(key)) return undefined;
  // The answer never speaks of the provisional reading (er-final, EK1): whether they saw it cannot
  // be proven. Its match is still counted below, as a measure of the reading, never said.
  const text = plainAnswerText({
    reconciled,
    question,
    zone: input.zone,
    copy: input.copy,
  });
  if (text === undefined) return undefined;
  const resting = restingClaim(reconciled);
  // Measured, never said: matched or not only where the resting stance holds (er-fix), so a gist is
  // never compared.
  const matched =
    provisional?.stance === undefined ||
    !stanceDefinite(provisional.stance) ||
    resting === undefined ||
    !stanceHolds(resting, question)
      ? undefined
      : provisional.stance === resting.stance;
  return { text, matched };
}

/**
 * Every reading still owed a line, told in arrival order (step 5), and each one known to have gone
 * marked (`toldAt`) in one step after. An acknowledgement waits out the spacing after an earlier
 * look's line (BD2); an answer never does. A meeting they are in holds them all (WT13). A stop that
 * lands meanwhile ends the run: its line is refused at its reservation.
 */
async function tellOwed(input: {
  readonly claim: ErrandClaim;
  readonly context: ErrandContext;
  readonly person: Person;
  readonly committed: Monitor;
  readonly cadence: number;
  /** Whether a case card shows what the notify gate keeps quiet; where none does, lines carry it. */
  readonly carded: boolean;
}) {
  const { claim, context, person, cadence } = input;
  const { monitor } = claim;
  const { now } = context;
  const standing = errandStanding(
    targetOf(claim, input.committed),
    input.committed.state
  );
  const told: Record<string, number> = {};
  const shown: Record<string, number> = {};
  // Where no card shows them, the quiet readings ride the first line that goes, once (EC2). Where a
  // card lives, those it cannot show (past its notes, er-fix, I2) ride it all the same.
  const onCard = input.carded
    ? errandCardShows(targetOf(claim, input.committed), input.committed.state)
    : undefined;
  let riding =
    onCard === undefined
      ? standing.unshown
      : standing.unshown.filter(({ key }) => !onCard.has(key));
  const lines: { readonly hit: MonitorHit; readonly text: string }[] = [];
  let heldUntil: number | undefined;
  let stopped = false;
  const held = input.committed.state.reply?.errand?.provisional;
  let provisional = held?.toldAt === undefined ? held : undefined;
  let provisionalShownAt: number | undefined;
  if (standing.owed.length === 0) {
    return { told, lines, heldUntil, stopped, riding };
  }
  const meeting = await meetingUntil(claim, person, now);
  if (meeting !== undefined) {
    return { told, lines, heldUntil: meeting, stopped, riding };
  }
  // The spacing after an earlier look's line (BD2), read once: this look's own lines go together.
  const spacing =
    monitor.afterHit === "keep" && monitor.hits > 0
      ? await standingNewsWaits({
          conversationId: monitor.conversationId,
          errandLastAt: monitor.lastHitAt?.getTime(),
          monitorId: monitor.id,
          now,
        })
      : undefined;
  try {
    /* oxlint-disable eslint/no-await-in-loop -- One line after another, in arrival order. */
    for (const owed of standing.owed) {
      if (
        ackKinds.has(owed.reading.kind) &&
        spacing !== undefined &&
        spacing > now
      ) {
        heldUntil = Math.min(heldUntil ?? spacing, spacing);
        continue;
      }
      // The provisional reading rides the first To acknowledgement no line or reply has shown it
      // on (er-r56), as the one rider that line carries; the quiet ones wait for the next.
      const carriesProvisional =
        provisional !== undefined &&
        owed.from === "to" &&
        ackKinds.has(owed.reading.kind);
      const line = await tellOne({
        claim,
        context,
        person,
        owed,
        standing,
        cadence,
        rider:
          carriesProvisional && provisional !== undefined
            ? provisionalLine(provisional, owed.reading.who, context.copy)
            : errandRider(riding, standing, context.copy),
        row: input.committed,
      });
      if (line.fate === "stopped") {
        stopped = true;
        break;
      }
      if (line.fate === "owed") {
        heldUntil = Math.min(heldUntil ?? line.until, line.until);
        continue;
      }
      told[owed.key] = Date.now();
      if (carriesProvisional) {
        provisionalShownAt = Date.now();
        provisional = undefined;
      } else {
        // Only those the rider named are shown (EI3): its "{{count}} more" stay owed, and ride the
        // next line.
        const named = riderNamed(riding);
        for (const quiet of named) shown[quiet.key] = Date.now();
        riding = riding.slice(named.length);
      }
      if (line.hit !== undefined && line.text !== undefined) {
        lines.push({ hit: line.hit, text: line.text });
      }
      traceMetric("errand.notify", 1, {
        market: monitor.market,
        kind: owed.reading.kind,
      });
      traceMetric(
        "monitor.reply_latency_ms",
        Math.max(0, now - owed.reading.at),
        { market: monitor.market, via: context.via ?? "poll" }
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    if (Object.keys(told).length > 0) {
      await mergeErrandWatchLook(db, {
        id: monitor.id,
        look: { told, shown, provisionalShownAt, now },
        now,
      }).catch((cause: unknown) => {
        // The next look finds each row sent, and marks it then.
        logFailure("errand told mark", cause);
      });
    }
  }
  return { told, lines, heldUntil, stopped, riding };
}

/**
 * A row's errand target as it stands now, a follow-up of theirs included; the claim's where the row
 * no longer reads as one.
 */
function targetOf(claim: ErrandClaim, row: Monitor): ErrandWatchTarget {
  return row.target.kind === "reply" && row.target.errand !== undefined
    ? { ...row.target, errand: row.target.errand }
    : claim.target;
}

/**
 * The chaser, when it is due (AE126, AE136): its draft written once per chase time and kept on the
 * log with the address and the mail it answers (AE144), then its line under a key of that time,
 * said from the draft as committed (another look may have written that time's first, AE145), its
 * [Send] bound to that time, and marked once it went. A line held is tried again, words and all,
 * with no model.
 */
async function chaseIfDue(input: {
  readonly claim: ErrandClaim;
  readonly context: ErrandContext;
  readonly person: Person;
  readonly row: Monitor;
  readonly cadence: number;
  /** The quiet readings no card or earlier line has shown, to ride this line (EC2). */
  readonly riding: readonly ToldReading[];
}) {
  const { claim, context, person, cadence } = input;
  const { monitor } = claim;
  const { now, copy } = context;
  const target = targetOf(claim, input.row);
  const standing = errandStanding(target, input.row.state);
  const chase = target.chase;
  const at = standing.chaseAt;
  if (
    chase === undefined ||
    at === undefined ||
    !errandChaseDue(target, input.row.state, standing, now)
  ) {
    return undefined;
  }
  const hit = {
    kind: "chase" as const,
    // An errand watch is always from someone (`monitorTargetSchema`).
    from: chase.to ?? target.from ?? "",
    about: chase.about,
    to: chase.to,
    sentAt: chase.sentAt,
  };
  const key = String(at);
  const held = input.row.state.reply?.chase?.drafts?.[key];
  const party = standing.parties.find(
    ({ address }) => address.toLowerCase() === chase.to?.toLowerCase()
  );
  let shown = held === undefined ? undefined : chaserDraftOf(held);
  if (shown === undefined) {
    const words = await draftChaser({
      monitor: input.row,
      target,
      hit,
      subject: person.subject,
      now,
      zone: person.zone,
      party,
    });
    if (words !== undefined) {
      const committed = await mergeErrandWatchLook(db, {
        id: monitor.id,
        look: {
          drafts: {
            [key]: {
              words,
              to: chase.to,
              subject: chase.subject,
              inReplyTo: chase.inReplyTo,
              sentAt: chase.sentAt,
            },
          },
          now,
        },
        now,
      });
      // Over meanwhile: their stop, cancel or forget stands, and no line goes.
      if (committed === undefined) return { fate: "stopped" as const };
      // Set if absent: a draft another look wrote for this time first is the one shown (AE145).
      const kept = committed.state.reply?.chase?.drafts?.[key];
      shown = kept === undefined ? undefined : chaserDraftOf(kept);
    }
  }
  // The line names whom its draft goes to, which [Send] then sends to (AE144).
  const shownHit = { ...hit, to: shown?.to ?? hit.to };
  const ready = shown !== undefined && shownHit.to !== undefined;
  const rider = errandRider(input.riding, standing, copy);
  const buttons = ready
    ? chaseButtons(monitor.id, copy, at)
    : alertButtons({
        monitorId: monitor.id,
        offerKey: undefined,
        keeps: true,
        copy,
      });
  const said = chaseText({
    hit: shownHit,
    draft: shown?.words,
    copy,
    zone: person.zone,
    now,
  });
  const reached = await reachPerson({
    kind: "report",
    conversationId: monitor.conversationId,
    key: errandChaseKeyOf(monitor.id, at),
    text: rider === undefined ? said : `${said}\n\n${rider}`,
    // Its time is the one they gave, so the day's cap never holds it (NL13).
    askedForThisTime: true,
    urgent: monitor.atNight,
    requestedAt: target.errand.sentAt,
    dueAt: at,
    buttons,
    whole: true,
    watch: { id: monitor.id },
  });
  const fate = fateOf(reached, now, cadence);
  if (fate.fate === "told") {
    traceMetric("errand.notify", 1, { market: monitor.market, kind: "chase" });
    await mergeErrandWatchLook(db, {
      id: monitor.id,
      look: {
        chaseToldFor: at,
        // Only those its rider named (EI3): the "{{count}} more" stay owed.
        shown: Object.fromEntries(
          riderNamed(input.riding).map((quiet) => [quiet.key, now])
        ),
        now,
      },
      now,
    });
  }
  return fate;
}

/**
 * The next escalation step, offered on a line of its own (esc, EX6; supersedes ES8's "never a
 * message of its own", since the refusal's line that carried it is gone): only from a look whose own
 * read went through, only where `escalationProof` holds on the row as committed, and once per step
 * and window, under a key of both, so a retry or a later look says it once. A line held is tried at
 * the next look, while the proof still holds.
 */
async function offerEscalation(input: {
  readonly claim: ErrandClaim;
  readonly context: ErrandContext;
  readonly person: Person;
  readonly row: Monitor;
  readonly look: ErrandLook;
  readonly cadence: number;
}): Promise<LineFate | undefined> {
  const { claim, context, person, row } = input;
  const { now, copy } = context;
  if (
    !context.escalation ||
    input.look.failed !== undefined ||
    input.look.okAt === undefined
  ) {
    return undefined;
  }
  const target = targetOf(claim, row);
  const proof = escalationProof(
    { status: row.status, target, state: row.state, market: row.market },
    now,
    escalationBook,
    person.knownZone
  );
  if (proof === undefined) return undefined;
  // Said once for this step and window: a later look neither says nor counts it again.
  const offered = row.state.reply?.errand?.escalationOffered;
  if (offered?.rung === proof.rung.id && offered.anchor === proof.anchor) {
    return undefined;
  }
  const reached = await reachPerson({
    kind: "report",
    conversationId: row.conversationId,
    key: errandEscalateKeyOf(row.id, proof.rung.id, proof.anchor),
    text: escalationOfferText({
      proof,
      state: row.state,
      // Their own day, or their country's where theirs is not known, never UTC's unsaid (ESW20).
      zone: dayZoneOf(person.knownZone, countriesOfMarket(row.market)),
      copy,
    }),
    // No time they named: quiet hours hold it, unless they said to be told even at night.
    askedForThisTime: false,
    urgent: row.atNight,
    requestedAt: target.errand.sentAt,
    buttons: withButton(
      alertButtons({
        monitorId: row.id,
        offerKey: undefined,
        keeps: true,
        copy,
      }),
      errandButton(row.id, "escalate", copy)
    ),
    whole: true,
    watch: { id: row.id },
  });
  const fate = fateOf(reached, now, input.cadence);
  if (fate.fate === "told") {
    traceMetric("errand.escalation_offered", 1, {
      market: row.market,
      rung: proof.rung.id,
    });
    // Marked once it went: a mark that fails only means the next look finds its key sent.
    await mergeErrandWatchLook(db, {
      id: row.id,
      look: {
        escalationOffered: { rung: proof.rung.id, anchor: proof.anchor },
        now,
      },
      now,
    }).catch((cause: unknown) => {
      logFailure("escalation offer", cause);
    });
  }
  return fate;
}

/** When the watch looks next (step 7): its cadence, its chase, a hold's end, never past its limit. */
function nextLookOf(input: {
  readonly claim: ErrandClaim;
  readonly row: Monitor;
  readonly now: number;
  readonly heldUntil: number | undefined;
}) {
  const { claim, row, now } = input;
  const target = targetOf(claim, row);
  const expiresAt = row.expiresAt.getTime();
  const read = row.state.reply?.errand?.read;
  const parked = errandReadParked(row.state);
  // A lapsed sign-in looks again at its limit, or the moment a reconnect brings it forward (AE60);
  // other failures back off on its cadence (AE96).
  const cadence =
    parked && read?.reason === "connection"
      ? expiresAt
      : nextCheckAt({
          id: row.id,
          now,
          everyMinutes: row.everyMinutes,
          failures: parked ? 2 : 0,
          expiresAt,
        });
  const standing = errandStanding(target, row.state);
  const chaseAt = standing.chaseAt;
  const chaseNext =
    chaseAt !== undefined &&
    chaseAt > now &&
    !standing.chaseAnswered &&
    (target.chase?.sentFor ?? 0) < chaseAt
      ? chaseAt
      : undefined;
  const candidates = [cadence, chaseNext, input.heldUntil, expiresAt].filter(
    (each): each is number => each !== undefined
  );
  return Math.max(now + minuteMs, Math.min(...candidates));
}

/**
 * At its time limit (AE108, AE131): once it owes no line, or a day past its limit whatever it owes,
 * the end line every watch says, gated by the watch as its lines are, and then the end step, which
 * re-reads the row under its lock. A crash between the two finds the line already said, and ends.
 */
async function endAtLimit(input: {
  readonly claim: ErrandClaim;
  readonly context: ErrandContext;
  readonly row: Monitor;
  /** Where its case card is, if one lives there, to settle it once the watch has ended (EC1). */
  readonly place: ErrandCardPlace | undefined;
}): Promise<"ended" | { readonly until: number } | undefined> {
  const { claim, context, row } = input;
  const { now, copy } = context;
  const expiresAt = row.expiresAt.getTime();
  if (now < expiresAt) return undefined;
  const late = now >= expiresAt + errandMail.expiryGraceMs;
  const target = targetOf(claim, row);
  const standing = errandStanding(target, row.state);
  if (!late && standing.owed.length > 0) {
    return undefined;
  }
  const said = expiredText({
    label: row.label,
    days: daysRun({ createdAt: row.createdAt.getTime(), now }),
    copy,
  });
  // Anything quiet no card or line showed yet rides the end line: a card that never went up (no
  // reply ever notified) shows nothing, and a card that did has marked what it showed (EC2).
  const rider = errandRider(standing.unshown, standing, copy);
  const reached = await reachPerson({
    kind: "report",
    conversationId: row.conversationId,
    key: `monitor:${row.id}:expired`,
    text: rider === undefined ? said : `${said} ${rider}`,
    askedForThisTime: false,
    urgent: row.atNight,
    requestedAt: target.errand.sentAt,
    watch: { id: row.id },
  });
  const fate = fateOf(reached, now, now + hourMs);
  if (fate.fate === "owed" && !late) return { until: fate.until };
  const ended = await endErrandAtLimit(db, {
    id: row.id,
    now,
    graceMs: errandMail.expiryGraceMs,
  });
  if (ended === undefined) return undefined;
  // Its card settles where it stands, saying the watch is over (EC1).
  if (input.place !== undefined) {
    await refreshErrandCard({
      monitorId: row.id,
      place: input.place,
      copy,
      withNews: false,
      ended: true,
      now,
    });
  }
  return "ended";
}

/**
 * One errand watch, claimed: steps 1 to 7 of the look. What it came to, as the sweep counts it.
 */
export async function lookAtErrandWatch(
  claim: ErrandClaim,
  context: ErrandContext
): Promise<ErrandLookOutcome> {
  const { monitor } = claim;
  const { now } = context;
  // Nothing may go to them now: not read, and looked at again when something could (and ended a
  // day past its limit, as a line owed to someone who said stop never goes).
  const standing = await mayWorkFor({
    conversationId: monitor.conversationId,
    requestedAt: claim.target.errand.sentAt,
  });
  if (standing.action !== "send") {
    const expiresAt = monitor.expiresAt.getTime();
    if (now >= expiresAt + errandMail.expiryGraceMs) {
      await endErrandAtLimit(db, {
        id: monitor.id,
        now,
        graceMs: errandMail.expiryGraceMs,
      });
    }
    await finish(
      claim,
      now,
      Math.min(
        standing.action === "hold" ? standing.until : now + notNowMs,
        Math.max(expiresAt, now + minuteMs)
      ),
      true
    );
    return "deferred";
  }
  const person = await personOf(monitor, now);
  if (!person) {
    await finish(claim, now, now + notNowMs, true);
    return "deferred";
  }
  const look = await readNew(claim, person, context);
  const committed = await mergeErrandWatchLook(db, {
    id: monitor.id,
    look,
    now,
  });
  if (!committed) {
    // They stopped, cancelled or forgot it while it was being looked at: theirs stands whole.
    await finish(claim, now, now + hourMs, true);
    return "stopped";
  }
  const cadence = nextCheckAt({
    id: monitor.id,
    now,
    everyMinutes: monitor.everyMinutes,
    expiresAt: Math.max(committed.expiresAt.getTime(), now + minuteMs),
  });
  const settled = errandStanding(targetOf(claim, committed), committed.state);
  const quietKeys = new Set(settled.quiet.map(({ key }) => key));
  for (const [key, reading] of Object.entries(look.readings ?? {})) {
    // A proven repeat, or a reply the notify gate keeps to the card: no message of its own (EC2).
    if (settled.silent.has(key) || quietKeys.has(key)) {
      traceMetric("errand.silent", 1, {
        market: monitor.market,
        kind: reading.kind,
      });
    }
  }
  const place = await errandCardPlace(committed, now).catch(
    (cause: unknown) => {
      logFailure("errand card place", cause);
      return undefined;
    }
  );
  const told = await tellOwed({
    claim,
    context,
    person,
    committed,
    cadence,
    carded: place !== undefined,
  });
  let heldUntil = told.heldUntil;
  const chased = told.stopped
    ? undefined
    : await chaseIfDue({
        claim,
        context,
        person,
        row: committed,
        cadence,
        riding: told.riding,
      }).catch((cause: unknown) => {
        logFailure("errand chaser", cause);
        return { fate: "owed" as const, until: now + refusedRetryMs };
      });
  if (chased?.fate === "owed") {
    heldUntil = Math.min(heldUntil ?? chased.until, chased.until);
  }
  // The next escalation step, where this look's own read proved it earned (esc, EX6).
  const offered =
    told.stopped || chased?.fate === "stopped"
      ? undefined
      : await offerEscalation({
          claim,
          context,
          person,
          row: committed,
          look,
          cadence,
        }).catch((cause: unknown) => {
          logFailure("escalation offer", cause);
          return { fate: "owed" as const, until: now + refusedRetryMs };
        });
  if (offered?.fate === "owed") {
    heldUntil = Math.min(heldUntil ?? offered.until, offered.until);
  }
  // The case card, where one lives, changed to what the watch is now (EC1): sent the first time
  // and gone again at the bottom only beside a line that notified in this look.
  const withNews =
    Object.keys(told.told).length > 0 ||
    chased?.fate === "told" ||
    offered?.fate === "told";
  if (
    place !== undefined &&
    !told.stopped &&
    (withNews ||
      Object.keys(look.readings ?? {}).length > 0 ||
      settled.unshown.length > 0)
  ) {
    const card = await refreshErrandCard({
      monitorId: monitor.id,
      place,
      copy: context.copy,
      withNews,
      now,
    });
    if (withNews && (card === "waiting" || card === "busy")) {
      refreshErrandCardSoon({
        monitorId: monitor.id,
        place,
        copy: context.copy,
        withNews,
      });
    }
  }
  // The row as it stands now, with every mark this look made, for the chain and the next look.
  const row = (await monitorById(db, monitor.id)) ?? committed;
  const answerLine = told.lines.findLast(
    ({ hit }) =>
      hit.kind === "reply" &&
      hit.errand !== undefined &&
      !ackKinds.has(hit.errand.how)
  );
  if (answerLine !== undefined) {
    await chainSeesErrandWatch({
      monitor: row,
      hit: answerLine.hit,
      text: answerLine.text,
      now,
    }).catch((cause: unknown) => {
      logFailure("chain hit", cause);
    });
  }
  if (!told.stopped) {
    const end = await endAtLimit({ claim, context, row, place });
    if (end === "ended") {
      await finish(claim, now, now, true);
      return "ended";
    }
    if (end !== undefined) {
      heldUntil = Math.min(heldUntil ?? end.until, end.until);
    }
  }
  await finish(claim, now, nextLookOf({ claim, row, now, heldUntil }));
  if (
    Object.keys(told.told).length > 0 ||
    chased?.fate === "told" ||
    offered?.fate === "told"
  ) {
    return "alerted";
  }
  if (look.failed !== undefined) return "unreadable";
  return heldUntil === undefined ? "quiet" : "held";
}
