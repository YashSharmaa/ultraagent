/**
 * An errand resolved and escalated, on their taps (er-r56, plan rounds 5 and 6). Every step here
 * is a person's action, read with no model, and every send waits for their own [Send it] to exactly
 * the words and the address it showed, then the 20 s every send in their name has (BD3), then the
 * last fence of their terms (`asThirdPartyMessage`, AE45). Nothing here sends on its own.
 *
 * [Done, close it]: the errand ends done with one line saying what they said (`resolutionLine`), its
 * watch and every live errand watch of theirs in the same thread end on their word in one step
 * (`closeErrandWatches`: unsent lines dropped, logs purged, their question gone), the errand rows
 * are marked done, and a whole answer is filed on the trip it was about, which a party's own domain
 * proves (an airline's site), so the trip's day repeats it. Where other parties were copied, one
 * [Tell them it's sorted] drafts a close-out in code's words, which only [Send it] sends.
 *
 * [Escalate], on provable silence (esc, EX1 to EX7; the design review's, after four cold checks): offered
 * only on a line of its own once `escalationProof` holds, and checked again on the tap, which is
 * input, never proof: the proof on the row read fresh, the mailbox's last look (`nothingNewPlaces`),
 * and the proof once more under the row's lock. A mail step's address is read by code from the
 * organisation's own page, configured beside its ladder, and must be on its own domain
 * (`addressOnOwnPage`): no model chooses an address, a value or a word. Every [Escalate] drafts
 * afresh, and its card shows the mail exactly as it will arrive, any label in, with no opening
 * introduction: an escalation's mail is their own complaint in their own words and closes with
 * their own line that an AI assistant helped write it (the founder, 2026-11-27; ESW12). Their terms
 * are checked on it before it is shown. A portal step gives the prefilled text and the portal's
 * own link, for their state where it has its own (ESW8), which they fill in and submit themselves
 * (er-fix, EX2), and [I've lodged it], their word that they did, which keeps the step as done that
 * day so the next step's window runs from then (ESW6). A step given only on their choice, a
 * tribunal's or a commission's, is never offered: once the step before it is done, [Take it
 * further] shows its link and plain words, and nothing is drafted for it (ESW7), so it is counted
 * as their choice, never as a draft (ESW19). Every day an escalation's words or lines name is in
 * their own zone, or their market's country's first where theirs is not known (ESW20).
 *
 * A [Send it] is bound to the mail it was shown under (EX5): its key names that mail's digest, and a
 * tap on any other, or one naming none, sends nothing and says so. As the 20 s end, the row, the
 * proof, the mailbox and the framing are each read again, and the stored bytes go or nothing does.
 *
 * Escalation's switch (EI1, EX7): `features.errandEscalation`, deny by default, on for the founders
 * at `internal` by FD1, and turned on anywhere else only by a reviewed deploy. Off, an old
 * [Escalate] or [Send it] drafts, reads and sends nothing, and says plainly that escalating is not
 * available yet.
 *
 * The close-out shows exactly what would go (er-ship, EI2): [Tell them it's sorted] puts the words
 * through the third-party framing first (an introduction for a first-time recipient, any output
 * label), keeps that text and its time on the closed watch, and shows it whole. Its [Send it] names
 * that time, and sends that text and nothing else: where framing the words again, as the send
 * goes, gives other text (a recipient told meanwhile, a label changed), nothing goes and they are
 * told to look again.
 *
 * Where nothing goes, they hear why in one line (EX8): the watch is over, something has come in on
 * it (anything but a receipt, from anyone), their mail could not be checked, the draft is out of
 * date, or there is nothing to escalate now.
 */
import { createHash } from "node:crypto";
import { outcomeUnknown } from "@core/ports/acting";
import type { ChannelEvent, ButtonRows } from "@core/ports/channel";
import { productionComposition } from "@compose/production";
import { featureOnIn } from "@core/control-plane/decide";
import { escalationBook } from "@config/trips";
import { errandResolution } from "@config/settings";
import {
  addressOnOwnPage,
  rungPage,
  rungWho,
} from "@core/commerce/after-sale/escalation";
import { handleText } from "@core/errands/model";
import {
  claimedParty,
  domainOfAddress,
  errandReadParked,
  errandStanding,
  namedParties,
  placeErrandReply,
  placingParties,
  registrableDomain,
} from "@core/monitors/errand";
import type { ErrandWatchTarget } from "@core/monitors/errand";
import {
  errandButton,
  escalationSendButton,
  escalationStepButton,
} from "@core/monitors/keys";
import type { MonitorKey } from "@core/monitors/keys";
import type { ErrandEscalationDraft, MonitorCopy } from "@core/monitors/model";
import {
  closeOutDraft,
  errandClaims,
  escalationDay,
  escalationLadder,
  escalationPlace,
  escalationProof,
  escalationWords,
  isReceipt,
  lodgeablePlace,
  reconcileClaims,
  restingClaim,
  resolutionLine,
  sameEscalation,
} from "@core/monitors/resolution";
import { dayZoneOf } from "@core/turn/disclosure";
import { db } from "@db";
import { errandOfSource, markErrandEnded } from "@db/services/errands";
import {
  claimErrandCloseOut,
  claimErrandEscalation,
  closeErrandWatches,
  lodgeErrandEscalation,
  monitorById,
  setErrandEscalationDraft,
  settleErrandEscalation,
  showErrandCloseOut,
} from "@db/services/monitors";
import type { Monitor } from "@db/services/monitors";
import { fileTripAnswer, tripsOfUser } from "@db/services/trips";
import { readUserProfile } from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { sendOnRecord } from "../audit/sends";
import {
  lapsedProviderOf,
  onConnectedAccount,
} from "../google-workspace/client";
import { KeptOutError, keptOutOfDraft } from "../messaging/keep-out";
import { asThirdPartyMessage } from "../messaging/third-party";
import { logFailure, newTraceId, traceMetric } from "../messaging/trace";
import { withUndoIn } from "../messaging/undo";
import { airlineSiteOf } from "../trips/pinned";
import {
  countriesOfMarket,
  errandLineHashOf,
  isErrandWatch,
  readErrandMail,
  watchSentMail,
} from "./errand";
import { accountOwnerOf, readWatchedPage } from "./read";

type ChoiceEvent = Extract<ChannelEvent, { readonly type: "choice.in" }>;

/** What a tap on an errand's line hands over, as `passMonitorTap` reads it. */
export interface ErrandTap {
  readonly monitor: Monitor;
  /** The button's key as tapped: an escalation's [Send it] names the draft it was shown under. */
  readonly key?: MonitorKey | undefined;
  readonly subject: string;
  readonly zone: string;
  /** Their own zone, where it is known: business days are counted in it (ESW9). */
  readonly knownZone?: string | undefined;
  readonly copy: MonitorCopy;
  readonly now: number;
  readonly channel: ChoiceEvent["conversation"]["channel"];
  readonly conversationId: string;
  readonly conversation: ChoiceEvent["conversation"];
  readonly market: string;
  readonly say: (text: string, buttons?: ButtonRows) => Promise<void>;
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => values[key] ?? ""
  );
}

function scopeOf(monitor: Monitor) {
  return { workspaceId: monitor.workspaceId, userId: monitor.createdByUserId };
}

function errandOf(monitor: Monitor): ErrandWatchTarget | undefined {
  return isErrandWatch(monitor.target) ? monitor.target : undefined;
}

function ctlOf(market: string, subject: string, ms: number) {
  return () => ({
    market,
    signal: AbortSignal.timeout(ms),
    correlationHash: subject,
  });
}

/**
 * Words as they would reach these people (AE45): their terms checked (a kept-out detail throws
 * `KeptOutError`), the introduction for a recipient told nothing before, and any output label.
 */
async function framedFor(input: {
  readonly monitor: Monitor;
  readonly to: readonly string[];
  readonly subject: string;
  readonly words: string;
  /** False for an escalation's mail, which opens with no introduction (ESW12). */
  readonly introduce?: boolean | undefined;
}) {
  const { monitor } = input;
  const owner = accountOwnerOf(monitor.createdByUserId);
  const profile = await readUserProfile(
    accessScopeForUser(`better-auth:${owner}`)
  ).catch(() => undefined);
  return asThirdPartyMessage({
    market: monitor.market,
    userId: owner,
    recipients: input.to,
    body: input.words,
    userName: profile?.firstName,
    subject: input.subject,
    introduce: input.introduce,
  });
}

/** Framing the words again gave other text than the close-out showed (EI2): nothing went. */
class CloseOutChanged extends Error {
  constructor() {
    super("close-out changed");
  }
}

/** One mail in their name, from their own mailbox, on the ledger first: as a chaser goes. */
async function sendMail(input: {
  readonly monitor: Monitor;
  readonly target: ErrandWatchTarget;
  readonly to: readonly string[];
  readonly subject: string;
  readonly words: string;
  readonly key: string;
  readonly reasonCode: string;
  readonly tap: ErrandTap;
  /**
   * The text they were shown, the framing included (er-ship, EI2): where framing the words now
   * gives anything else, `CloseOutChanged` is thrown and nothing goes.
   */
  readonly shown?: string | undefined;
}) {
  const { monitor, target, tap } = input;
  const owner = accountOwnerOf(monitor.createdByUserId);
  // Their terms, the last fence: a kept-out detail stops it here (AE45).
  const framed = await framedFor(input);
  if (input.shown !== undefined && framed.body !== input.shown) {
    throw new CloseOutChanged();
  }
  const sent = await sendOnRecord({
    where: {
      subject: tap.subject,
      market: monitor.market,
      channel: tap.channel,
      target: { kind: "monitor", id: monitor.id },
      traceId: newTraceId(),
      reasonCode: input.reasonCode,
    },
    key: input.key,
    send: () =>
      onConnectedAccount({
        userId: owner,
        provider: target.mailbox ?? "google",
        stack: productionComposition.stackFor(monitor.market),
        ability: "mail.send",
        ctl: ctlOf(monitor.market, tap.subject, 20_000),
        execute: (gated, access, callCtl) =>
          gated.mail.send(
            {
              access,
              mail: {
                to: [...input.to],
                cc: [],
                bcc: [],
                subject: input.subject,
                body: framed.body,
                threadId: target.threadId,
                inReplyTo: target.errand.ours[0],
                idempotencyId: input.key.replaceAll(":", "-"),
              },
            },
            callCtl
          ),
      }),
  });
  await framed.delivered();
  return sent;
}

function where(tap: ErrandTap) {
  return {
    conversationId: tap.conversationId,
    conversation: tap.conversation,
    market: tap.market,
    subjectHash: tap.subject,
  };
}

/** The subject a mail in the errand's thread goes under, so it lands in the thread. */
function threadSubject(target: ErrandWatchTarget) {
  const subject = target.errand.subject?.trim();
  const base = subject === undefined || subject === "" ? "My email" : subject;
  return (/^re:/iu.test(base) ? base : `Re: ${base}`).slice(0, 200);
}

// The close ---------------------------------------------------------------------------------------

/**
 * The open trip an errand was about, on positive proof: a trip of theirs still to fly whose airline's
 * own site has a party's registrable domain. None otherwise, and nothing is filed.
 */
async function tripOfErrand(
  target: ErrandWatchTarget,
  userId: string,
  now: number
) {
  const domains = new Set(
    target.errand.parties.flatMap(({ address }) => {
      const domain = registrableDomain(domainOfAddress(address));
      return domain === undefined ? [] : [domain];
    })
  );
  const open = await tripsOfUser(db, { userId, open: true });
  return open
    .filter(({ endsAt }) => endsAt.getTime() > now)
    .toSorted((one, other) => one.startsAt.getTime() - other.startsAt.getTime())
    .find(({ legs }) =>
      legs.some((leg) => {
        const site = airlineSiteOf(leg.carrier);
        const host =
          site === undefined ? undefined : new URL(site.url).hostname;
        const domain = registrableDomain(host);
        return domain !== undefined && domains.has(domain);
      })
    );
}

/**
 * What a close comes to, from one row as it stands: the claims reconciled, the resolution line, the
 * claim it rests on, and the close-out for the parties that did not give it. Pure over the row, so
 * the close reads it from the row its lock holds, never the tap's copy (er-esc, EG5).
 */
function closingOf(row: Monitor, zone: string, copy: MonitorCopy) {
  const target = errandOf(row);
  if (target === undefined) return undefined;
  const reconciled = reconcileClaims(
    errandClaims(target, row.state, escalationBook),
    target.errand.question,
    escalationBook
  );
  const resting = restingClaim(reconciled);
  return {
    target,
    resolution: resolutionLine({
      reconciled,
      question: target.errand.question,
      zone,
      copy,
    }),
    resting,
    closeOut:
      resting === undefined
        ? undefined
        : closeOutDraft({ target, claim: resting, zone, copy }),
  };
}

/**
 * [Done, close it]: their word that the errand is resolved (I1). The resolution line, the watches
 * ended in one step, the errand rows done, the answer on the trip, and the close-out offered where
 * others were copied. Everything it says and files is worked out from the row as the close's own
 * lock read it (er-esc, EG5): a reply that landed after the tap's line is in it, and a tap's stale
 * copy says nothing.
 */
export async function closeErrandTap(tap: ErrandTap) {
  const { monitor, copy, now } = tap;
  // Whether it is still live is the lock's to say, never the tap's copy.
  if (errandOf(monitor) === undefined) {
    await tap.say(copy.errandCloseGone);
    return;
  }
  const closed = await closeErrandWatches(db, {
    scope: scopeOf(monitor),
    id: monitor.id,
    now,
    closeOutOf: (locked) => closingOf(locked, tap.zone, copy)?.closeOut,
  });
  const closing =
    closed === undefined ? undefined : closingOf(closed.locked, tap.zone, copy);
  if (closed === undefined || closing === undefined) {
    await tap.say(copy.errandCloseGone);
    return;
  }
  const { target, resolution, resting, closeOut } = closing;
  traceMetric("errand.closed", 1, { market: monitor.market });
  let handle: number | undefined;
  for (const watch of [closed.closed, ...closed.siblings]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- The watch and its few siblings.
    const errand = await errandOfSource(db, {
      kind: "watch",
      sourceId: watch.id,
    }).catch(() => undefined);
    if (errand === undefined) continue;
    if (watch.id === monitor.id) handle = errand.handle;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await markErrandEnded(db, {
      errandId: errand.id,
      outcome: "done",
      resolution: watch.id === monitor.id ? resolution : undefined,
      now,
    }).catch((cause: unknown) => {
      logFailure("errand close row", cause);
    });
  }
  // Only a whole answer is filed on the trip (er-fix): a part answer or a refusal is no answer the
  // trip's day should repeat.
  if (resolution !== undefined && resting?.full === true) {
    const owner = accountOwnerOf(monitor.createdByUserId);
    await tripOfErrand(target, owner, now)
      .then((trip) =>
        trip === undefined
          ? false
          : fileTripAnswer(db, { id: trip.id, said: resolution, at: now })
      )
      .then((filed) => {
        if (filed) {
          traceMetric("errand.trip_filed", 1, { market: monitor.market });
        }
        return filed;
      })
      .catch((cause: unknown) => {
        logFailure("errand trip answer", cause);
      });
  }
  await tap.say(
    fill(copy.errandClosed, {
      handle: handle === undefined ? "it" : handleText(handle),
      resolution: resolution ?? "",
    }).replaceAll(/\s{2,}/gu, " "),
    closeOut === undefined
      ? undefined
      : [[errandButton(monitor.id, "sorted", copy)]]
  );
}

/**
 * [Tell them it's sorted]: the close-out the close drafted, shown exactly as it would go (er-ship,
 * EI2), nothing sent. Its words go through the same third-party framing a send does before they are
 * shown, the shown text is kept with its time, and its [Send it] names that time.
 */
export async function sortedTap(tap: ErrandTap) {
  const { monitor, copy } = tap;
  const closeOut =
    monitor.target.kind === "reply" ? monitor.target.closeOut : undefined;
  if (
    monitor.status !== "done" ||
    closeOut === undefined ||
    closeOut.sentAt !== undefined
  ) {
    await tap.say(copy.errandCloseGone);
    return;
  }
  const owner = accountOwnerOf(monitor.createdByUserId);
  // Their terms on what would go before they see it, as an escalation's draft is (round 3).
  if (
    await keptOutOfDraft({
      userId: owner,
      market: monitor.market,
      text: closeOut.words,
      subject: closeOut.subject,
    })
  ) {
    await tap.say(copy.errandCloseOutKeptOut);
    return;
  }
  const framed = await framedFor({
    monitor,
    to: closeOut.to,
    subject: closeOut.subject,
    words: closeOut.words,
  }).catch((cause: unknown) => {
    if (cause instanceof KeptOutError) return undefined;
    throw cause;
  });
  if (framed === undefined) {
    await tap.say(copy.errandCloseOutKeptOut);
    return;
  }
  const kept = await showErrandCloseOut(db, {
    scope: scopeOf(monitor),
    id: monitor.id,
    now: tap.now,
    claimMs: errandResolution.sendClaimMs,
    body: framed.body,
  });
  const shown =
    kept?.target.kind === "reply" ? kept.target.closeOut?.shown : undefined;
  if (shown === undefined) {
    await tap.say(copy.errandCloseGone);
    return;
  }
  await tap.say(
    fill(copy.errandCloseOutAsk, {
      to: closeOut.to.join(", "),
      words: shown.body,
    }),
    [[errandButton(monitor.id, "send_close_out", copy, shown.at)]]
  );
}

/**
 * [Send it] under the close-out: exactly the text it was shown under, to those desks, once. A key
 * naming another showing, or none, sends nothing and says it is out of date, before any claim; so
 * does a text that framing again would change, as it is about to go (er-ship, EI2).
 */
export async function sendCloseOutTap(tap: ErrandTap) {
  const { monitor, copy } = tap;
  const target = errandOf(monitor);
  const current =
    monitor.target.kind === "reply" ? monitor.target.closeOut : undefined;
  if (target === undefined || current === undefined) {
    await tap.say(copy.errandCloseGone);
    return;
  }
  const shownAt =
    tap.key?.action.kind === "send_close_out" ? tap.key.action.at : undefined;
  if (shownAt === undefined || shownAt !== current.shown?.at) {
    await tap.say(
      current.sentAt === undefined
        ? copy.errandCloseOutOutOfDate
        : copy.errandCloseGone
    );
    return;
  }
  const claimed = await claimErrandCloseOut(db, {
    scope: scopeOf(monitor),
    id: monitor.id,
    now: tap.now,
    claimMs: errandResolution.sendClaimMs,
    shownAt,
  });
  const closeOut =
    claimed?.target.kind === "reply" ? claimed.target.closeOut : undefined;
  const shown = closeOut?.shown;
  if (closeOut === undefined || shown?.at !== shownAt) {
    await tap.say(copy.errandCloseGone);
    return;
  }
  const settle = (sent: boolean) =>
    claimErrandCloseOut(db, {
      scope: scopeOf(monitor),
      id: monitor.id,
      now: Date.now(),
      claimMs: errandResolution.sendClaimMs,
      shownAt,
      settle: { claimedAt: tap.now, sent },
    });
  const sending = await withUndoIn({
    where: where(tap),
    kind: "mail",
    send: async () => {
      // Read once more as it is about to go: the text shown, and this tap's claim, still stand.
      const row = await monitorById(db, monitor.id);
      const still =
        row?.target.kind === "reply" ? row.target.closeOut : undefined;
      if (
        still?.shown?.at !== shownAt ||
        still.shown.body !== shown.body ||
        still.sendClaim?.at !== tap.now
      ) {
        throw new CloseOutChanged();
      }
      return sendMail({
        monitor,
        target,
        to: closeOut.to,
        subject: closeOut.subject,
        words: closeOut.words,
        key: `closeout:${monitor.id}`,
        reasonCode: "errand_close_out",
        tap,
        shown: shown.body,
      });
    },
  }).then(
    (outcome) => ({ outcome }),
    (cause: unknown) => ({ cause })
  );
  if ("cause" in sending || !sending.outcome.sent) {
    await settle(false).catch(() => undefined);
    if ("cause" in sending) {
      if (sending.cause instanceof CloseOutChanged) {
        await tap.say(copy.errandCloseOutOutOfDate);
      } else if (sending.cause instanceof KeptOutError) {
        await tap.say(copy.errandCloseOutKeptOut);
      } else {
        logFailure("close-out send", sending.cause);
        // Its hold let go above, as a failure's: a lost answer (ONP10) may have sent it, so it is
        // said so, and only their own [Send it] sends again.
        await tap.say(
          outcomeUnknown(sending.cause)
            ? fill(copy.errandCloseOutUnknown, { to: closeOut.to.join(", ") })
            : copy.errandCloseGone
        );
      }
    }
    return;
  }
  await settle(true).catch((cause: unknown) => {
    logFailure("close-out settle", cause);
  });
  await tap.say(fill(copy.errandCloseOutSent, { to: closeOut.to.join(", ") }));
}

// Escalation on provable silence (esc, EX1 to EX7) ---------------------------------------------

/**
 * Whether escalation is on where this watch runs (er-ship, EI1; esc, EX7): `features.errandEscalation`,
 * deny by default, on for the founders at `internal` (FD1) and turned on anywhere else only by a
 * reviewed deploy. Read on every tap from the plane as it stands, and off where the plane cannot be
 * read (fail closed).
 */
async function escalationOn(market: string) {
  return productionComposition.source.effective().then(
    ({ plane }) => featureOnIn(plane, market, "errandEscalation"),
    (cause: unknown) => {
      logFailure("escalation switch", cause);
      return false;
    }
  );
}

/** Why nothing was drafted or sent (esc, EX8): one closed code each, as they hear it and it is counted. */
type EscalationHeld =
  | "stopped"
  | "come_in"
  | "unchecked"
  | "out_of_date"
  | "not_earned"
  | "kept_out"
  | "no_address";

function heldSaid(why: EscalationHeld | "off", copy: MonitorCopy) {
  const said: Readonly<Record<EscalationHeld | "off", string>> = {
    stopped: copy.errandEscalationStopped,
    come_in: copy.errandEscalationComeIn,
    unchecked: copy.errandEscalationUnchecked,
    out_of_date: copy.errandEscalationOutOfDate,
    not_earned: copy.errandEscalationGone,
    // The close-out's own words, which say exactly this: nothing drafted, nothing sent.
    kept_out: copy.errandCloseOutKeptOut,
    no_address: copy.errandEscalationGone,
    off: copy.errandEscalationOff,
  };
  return said[why];
}

/** They hear why, and it is counted by its code (EX8). */
async function sayHeld(tap: ErrandTap, why: EscalationHeld) {
  traceMetric("errand.escalation_held", 1, {
    market: tap.monitor.market,
    why,
  });
  await tap.say(heldSaid(why, tap.copy));
}

/**
 * Why no step is earned on a row as it stands (esc, EX1), said in one line: the watch is over, or
 * something other than a receipt is in its log (whoever it is from and whatever it says), or its
 * reads are failing, or else the step is just not earned (its window has not passed, no sourced
 * window or ladder, the ladder used up). The proof decides; this only names what they hear.
 */
function notEarnedWhy(row: Monitor | undefined): EscalationHeld {
  const target = row === undefined ? undefined : errandOf(row);
  if (row === undefined || target === undefined || row.status !== "active") {
    return "stopped";
  }
  const readings = Object.values(row.state.reply?.errand?.readings ?? {});
  if (readings.some((reading) => !isReceipt(reading))) return "come_in";
  if (errandReadParked(row.state)) return "unchecked";
  return "not_earned";
}

/**
 * The proof on a row as it stands, with the switch's and the row's own checks (EX1), counted in
 * their own zone where it is known (ESW9).
 */
function proofOn(row: Monitor | undefined, now: number, zone?: string) {
  const target = row === undefined ? undefined : errandOf(row);
  if (row === undefined || target === undefined) return undefined;
  return escalationProof(
    { status: row.status, target, state: row.state, market: row.market },
    now,
    escalationBook,
    zone
  );
}

/** A row's organisation and its own ladder (ESW5), as the proof reads them. */
function ladderOn(row: Monitor | undefined, zone?: string) {
  const target = row === undefined ? undefined : errandOf(row);
  if (row === undefined || target === undefined) return undefined;
  return escalationLadder(
    { status: row.status, target, market: row.market },
    escalationBook,
    zone
  );
}

/** Where a row stands on its organisation's own ladder (ESW6), as the proof reads its place. */
function placeOn(row: Monitor | undefined, zone?: string) {
  const target = row === undefined ? undefined : errandOf(row);
  if (row === undefined || target === undefined) return undefined;
  return escalationPlace(
    { status: row.status, target, market: row.market },
    escalationBook,
    zone
  );
}

/**
 * The zone an escalation's days are shown in (ESW20): their own where known, else the first zone
 * their errand's market's country spans, the rule its windows are counted by; Australia's numbers
 * suggest none, so most Australians' is not known. None only for a market the book holds no zones
 * for, which `escalationDay` then says is UTC's.
 */
function shownZoneOf(tap: ErrandTap) {
  return dayZoneOf(tap.knownZone, countriesOfMarket(tap.monitor.market));
}

type MailCheck = "clear" | "come_in" | "unchecked";

/**
 * The last moment's look at their mailbox (esc, EX4; the design review's `nothingNewPlaces`): one model-free
 * read of what came in since the watch's counter, which writes nothing. It is clear only where the
 * read came back whole and no new mail in it places on this errand, by the thread, our Message-IDs
 * or a party's own domain (`placeErrandReply`), or claims a party's name (`claimedParty`), whatever
 * its age. A read that fails, or could not read everything, is `unchecked`, and nothing goes.
 * Mail the look never places (an unknown domain, a new thread, no reference) is invisible to code:
 * the draft card says so, and the person's yes is the only proof there.
 */
async function nothingNewPlaces(
  row: Monitor,
  target: ErrandWatchTarget,
  subject: string
): Promise<MailCheck> {
  if ((target.mailbox ?? "google") !== "google") return "unchecked";
  const read = await readErrandMail({
    stack: productionComposition.stackFor(row.market),
    userId: accountOwnerOf(row.createdByUserId),
    state: row.state,
    since: row.state.reply?.since ?? row.createdAt.getTime(),
    ctl: ctlOf(row.market, subject, errandResolution.lastReadMs),
    max: errandResolution.lastReadMost,
  }).catch((cause: unknown) => {
    if (lapsedProviderOf(cause) === undefined) {
      logFailure("escalation mail check", cause);
    }
    return undefined;
  });
  if (read === undefined || !read.complete) return "unchecked";
  const standing = errandStanding(target, row.state);
  const parties = placingParties(standing);
  const named = namedParties(target, row.state);
  const known = row.state.reply?.errand?.readings ?? {};
  const placed = read.mail.some(
    (message) =>
      known[errandLineHashOf(row, message.id)] === undefined &&
      (placeErrandReply({ target, parties, message }) !== undefined ||
        claimedParty({ parties: named, message }) !== undefined)
  );
  return placed ? "come_in" : "clear";
}

/**
 * The digest a draft's [Send it] names (esc, EX5): 16 hex of the hash over the step, its window and
 * everything the mail carries, so the same mail always has the same digest and any change, a byte
 * of the body included, has another.
 */
function digestOf(
  draft: Omit<ErrandEscalationDraft, "digest" | "claimAt">
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        draft.rung,
        draft.anchor,
        draft.to,
        draft.subject,
        draft.body,
        draft.threadId ?? null,
        draft.inReplyTo ?? null,
      ])
    )
    .digest("hex")
    .slice(0, 16);
}

/**
 * [Escalate]: the next step drafted afresh from the row as it stands, never a stored draft shown
 * again (esc, EX5), and shown whole: the address read from the organisation's own page, the subject
 * and the mail exactly as it will arrive, the introduction and any label in. Nothing is sent. Every
 * check is the proof's (EX1) on a fresh read of the row, then the mailbox's last look (EX4), then
 * the proof once more under the row's lock as the draft is kept. A portal step stores nothing
 * (EX2): its link and the text to paste, which they submit themselves.
 */
export async function escalateTap(tap: ErrandTap) {
  const { monitor, copy, now } = tap;
  // Off (EI1, EX7): no step is checked, no page read, nothing drafted or shown.
  if (!(await escalationOn(monitor.market))) {
    await tap.say(copy.errandEscalationOff);
    return;
  }
  // The tap is input, never proof: the row as it stands now, never the copy its line carried.
  const row = await monitorById(db, monitor.id).catch(() => undefined);
  const target = row === undefined ? undefined : errandOf(row);
  const proof = proofOn(row, now, tap.knownZone);
  if (row === undefined || target === undefined || proof === undefined) {
    await sayHeld(tap, notEarnedWhy(row));
    return;
  }
  const look = await nothingNewPlaces(row, target, tap.subject);
  if (look !== "clear") {
    await sayHeld(tap, look);
    return;
  }
  const { organisation, rung } = proof;
  const who = rungWho(rung, organisation, proof.region);
  const words = escalationWords({
    target,
    state: row.state,
    proof,
    zone: shownZoneOf(tap),
    copy,
  });
  const owner = accountOwnerOf(row.createdByUserId);
  // Their terms on the words before they see them (round 3): words that hold a kept-out detail are
  // never shown.
  if (
    await keptOutOfDraft({
      userId: owner,
      market: row.market,
      text: words,
      subject: rung.kind === "mail" ? threadSubject(target) : undefined,
    })
  ) {
    await sayHeld(tap, "kept_out");
    return;
  }
  if (rung.kind === "portal") {
    // Drafted is not filed: nothing is stored until their own [I've lodged it] says they filed it
    // (ESW6), so a later tap offers it again until then (EX2). Their state's own page where it has
    // one (ESW8).
    const url = rungPage(rung, proof.region).url ?? rung.url;
    traceMetric("errand.escalation_drafted", 1, {
      market: row.market,
      rung: rung.id,
    });
    await tap.say(fill(copy.errandEscalationPortal, { who, url, words }), [
      [
        { kind: "url", label: who.slice(0, 64), value: url },
        escalationStepButton(row.id, copy, "lodged", proof.index),
      ],
    ]);
    return;
  }
  const page = await readWatchedPage(
    productionComposition.stackFor(row.market),
    organisation.contactsPage,
    ctlOf(row.market, tap.subject, errandResolution.pageReadMs)()
  ).catch((cause: unknown) => {
    logFailure("escalation page", cause);
    return undefined;
  });
  const to =
    page === undefined
      ? undefined
      : addressOnOwnPage({ text: page.text, organisation, near: rung.near });
  if (to === undefined) {
    traceMetric("errand.escalation_held", 1, {
      market: row.market,
      why: "no_address",
    });
    await tap.say(
      fill(copy.errandEscalationNoAddress, {
        who,
        organisation: organisation.name,
      })
    );
    return;
  }
  // Trimmed as the draft keeps it, so the digest is over the very subject that goes.
  const subject = threadSubject(target).trim();
  // The mail exactly as it will arrive (EX5): through the framing every mail to someone else gets,
  // their terms the last fence, so what is shown, kept and hashed is what goes.
  const framed = await framedFor({
    monitor: row,
    to: [to],
    subject,
    words,
    introduce: false,
  })
    .then((each) => each.body)
    .catch((cause: unknown) => {
      if (cause instanceof KeptOutError) return undefined;
      throw cause;
    });
  if (framed === undefined) {
    await sayHeld(tap, "kept_out");
    return;
  }
  const drafted = {
    rung: rung.id,
    anchor: proof.anchor,
    to,
    subject,
    words,
    body: framed,
    threadId: target.threadId,
    inReplyTo: target.errand.ours[0],
  };
  const digest = digestOf(drafted);
  const kept = await setErrandEscalationDraft(db, {
    scope: scopeOf(row),
    id: row.id,
    now,
    draft: { ...drafted, digest },
    holds: (locked) =>
      sameEscalation(proofOn(locked, now, tap.knownZone), drafted),
  });
  if (kept === undefined) {
    await sayHeld(
      tap,
      notEarnedWhy(await monitorById(db, row.id).catch(() => undefined))
    );
    return;
  }
  traceMetric("errand.escalation_drafted", 1, {
    market: row.market,
    rung: rung.id,
  });
  await tap.say(
    fill(copy.errandEscalationAsk, {
      who,
      to,
      site: new URL(organisation.contactsPage).hostname.replace(/^www\./u, ""),
      subject,
      body: framed,
      organisation: organisation.name,
    }),
    [[escalationSendButton(row.id, copy, digest)]]
  );
}

/** Nothing went, and why: the switch, the row or the mailbox said no as it was about to go. */
class EscalationHeldBack extends Error {
  constructor(readonly why: EscalationHeld | "off") {
    super(why);
  }
}

/**
 * Why a [Send it] cannot go, on a row as it stands (EX5): the watch is over, its draft is not the
 * one this button names (a newer draft, a draft sent, or none), or the step is no longer earned for
 * the draft's step and window, said by what changed.
 */
function sendHeldWhy(
  row: Monitor | undefined,
  digest: string,
  now: number,
  zone: string | undefined
): EscalationHeld {
  const target = row === undefined ? undefined : errandOf(row);
  if (row === undefined || target === undefined || row.status !== "active") {
    return "stopped";
  }
  // Already gone: there is nothing more to escalate on it now.
  if (target.escalation?.sent.some((each) => each.digest === digest)) {
    return "not_earned";
  }
  const draft = target.escalation?.draft;
  if (draft?.digest !== digest) return "out_of_date";
  const why = notEarnedWhy(row);
  if (why !== "not_earned") return why;
  // Earned, but for another step or window than the draft's: a send or a mail of theirs since.
  return proofOn(row, now, zone) === undefined ? "not_earned" : "out_of_date";
}

/**
 * [Send it] under an escalation's draft (esc, EX5): their yes to exactly the mail its card showed,
 * named by its digest, to that address, in the errand's thread, once. It is claimed only where the
 * draft standing has that digest and the proof on the locked row gives the draft's step and window.
 * As the 20 s end, the row is read again, the proof and the draft checked once more, the mailbox
 * looked at once more (EX4), and the words framed again: where the framing would give one byte
 * other than the body shown, nothing goes. What goes is the stored mail, nothing worked out at the
 * send. Once it went the step joins `sent`, retried once as a chaser's settle is (EX2), and the new
 * desk joins the watch as a party asked, so its reply is placed and read like any other.
 */
export async function sendEscalationTap(tap: ErrandTap) {
  const { monitor, copy } = tap;
  // Off (EI1, EX7): a draft made while it was on, or a stale button, sends nothing.
  if (!(await escalationOn(monitor.market))) {
    await tap.say(copy.errandEscalationOff);
    return;
  }
  const digest =
    tap.key?.action.kind === "send_escalation"
      ? tap.key.action.digest
      : undefined;
  if (digest === undefined) {
    await sayHeld(tap, "out_of_date");
    return;
  }
  const holds = (locked: Monitor) => {
    const draft = errandOf(locked)?.escalation?.draft;
    return (
      draft !== undefined &&
      sameEscalation(proofOn(locked, tap.now, tap.knownZone), draft)
    );
  };
  const claimed = await claimErrandEscalation(db, {
    scope: scopeOf(monitor),
    id: monitor.id,
    digest,
    now: tap.now,
    claimMs: errandResolution.sendClaimMs,
    holds,
  });
  const draft =
    claimed === undefined ? undefined : errandOf(claimed)?.escalation?.draft;
  if (claimed === undefined || draft === undefined) {
    // Refused at the claim: said by the row as it stands. A second tap while the first is in hand
    // hears there is nothing more to escalate, as before (er-r56).
    const row = await monitorById(db, monitor.id).catch(() => undefined);
    const held =
      row === undefined ? undefined : errandOf(row)?.escalation?.draft;
    const inHand =
      held?.digest === digest &&
      held.claimAt !== undefined &&
      tap.now - held.claimAt < errandResolution.sendClaimMs;
    await sayHeld(
      tap,
      inHand ? "not_earned" : sendHeldWhy(row, digest, tap.now, tap.knownZone)
    );
    return;
  }
  const settle = (sent?: { readonly rung: string; readonly at: number }) =>
    settleErrandEscalation(db, {
      id: monitor.id,
      digest,
      claimedAt: tap.now,
      sent,
      now: Date.now(),
    });
  let delivered: (() => Promise<void>) | undefined;
  const sending = await withUndoIn({
    where: where(tap),
    kind: "mail",
    send: async () => {
      // As it is about to go: the switch, the row, the draft and this tap's hold, the proof for the
      // draft's step and window, the mailbox, and the framing, each once more (EX4, EX5).
      if (!(await escalationOn(monitor.market))) {
        throw new EscalationHeldBack("off");
      }
      const row = await monitorById(db, monitor.id);
      const target = row === undefined ? undefined : errandOf(row);
      const still = target?.escalation?.draft;
      if (
        row === undefined ||
        target === undefined ||
        still?.digest !== digest ||
        still.claimAt !== tap.now ||
        !holds(row)
      ) {
        throw new EscalationHeldBack(
          sendHeldWhy(row, digest, tap.now, tap.knownZone)
        );
      }
      const look = await nothingNewPlaces(row, target, tap.subject);
      if (look !== "clear") throw new EscalationHeldBack(look);
      const framed = await framedFor({
        monitor: row,
        to: [still.to],
        subject: still.subject,
        words: still.words,
        introduce: false,
      });
      if (framed.body !== still.body) {
        throw new EscalationHeldBack("out_of_date");
      }
      delivered = framed.delivered;
      return sendStored({ monitor: row, draft: still, tap });
    },
  }).then(
    (outcome) => ({ outcome }),
    (cause: unknown) => ({ cause })
  );
  if ("cause" in sending || !sending.outcome.sent) {
    await settle().catch(() => undefined);
    if ("cause" in sending) {
      if (sending.cause instanceof EscalationHeldBack) {
        if (sending.cause.why === "off") {
          await tap.say(copy.errandEscalationOff);
        } else {
          await sayHeld(tap, sending.cause.why);
        }
      } else if (sending.cause instanceof KeptOutError) {
        await sayHeld(tap, "kept_out");
      } else {
        logFailure("escalation send", sending.cause);
        // Its hold let go above, as a failure's: a lost answer (ONP10) may have sent it, so it is
        // said so, and only their own [Send it] sends again.
        await tap.say(
          outcomeUnknown(sending.cause)
            ? fill(copy.errandEscalationUnknown, { to: draft.to })
            : copy.errandEscalationGone
        );
      }
    }
    return;
  }
  const went = { rung: draft.rung, at: Date.now() };
  // Once more if the first write fails, as a chaser's settle is: the step's place on the ladder
  // and the next window come from it (EX2).
  await settle(went)
    .catch(() => settle(went))
    .catch((cause: unknown) => {
      logFailure("escalation settle", cause);
    });
  await delivered?.();
  traceMetric("errand.escalation_sent", 1, {
    market: monitor.market,
    rung: draft.rung,
  });
  const target = errandOf(claimed);
  if (target !== undefined) {
    await joinWatch(tap, target, sending.outcome.result, draft.to);
  }
  await tap.say(fill(copy.errandEscalationSent, { to: draft.to }));
}

/**
 * Where the step after a row's place is given only on their choice (ESW7), its [Take it further]
 * line and button; else nothing. A step of that kind comes only right after a portal step
 * (`tests/docs/escalation-sources.test.ts`), so only a lodging is ever followed by one.
 */
function furtherOf(row: Monitor, tap: ErrandTap) {
  const next = placeOn(row, tap.knownZone);
  if (next?.rung.kind !== "portal" || next.rung.choice !== true) {
    return undefined;
  }
  return {
    line: tap.copy.errandEscalationFurther,
    button: escalationStepButton(row.id, tap.copy, "further", next.index),
  };
}

/** The 16 hex a lodging is kept under in `sent` (ESW6): its step, its place and when. */
function lodgedDigest(rung: string, step: number, at: number) {
  return createHash("sha256")
    .update(JSON.stringify(["lodged", rung, step, at]))
    .digest("hex")
    .slice(0, 16);
}

/**
 * [I've lodged it] under a portal step's card (ESW6): their word that they filed the step at the
 * place its button names, read with no model, nothing sent. Under the row's lock, only where that
 * place is still where the errand stands and its step is a portal step not given on choice alone
 * (`lodgeablePlace`, read again on the locked row, ESW21), the step joins `sent` with this moment,
 * once: the next step's window runs from it (EX2's place, now reachable past a portal), and the
 * proof still asks provable silence of that step (EX1). A tap on a step already lodged says when it
 * was noted, on their own day (ESW20); any other says there is nothing to note now. Where the next
 * step is given only on their choice, its [Take it further] comes with the line.
 */
export async function lodgedTap(tap: ErrandTap) {
  const { monitor, copy, now } = tap;
  if (!(await escalationOn(monitor.market))) {
    await tap.say(copy.errandEscalationOff);
    return;
  }
  const step =
    tap.key?.action.kind === "lodged" ? tap.key.action.step : undefined;
  const row = await monitorById(db, monitor.id).catch(() => undefined);
  const target = row === undefined ? undefined : errandOf(row);
  if (row === undefined || target === undefined || step === undefined) {
    await sayHeld(tap, notEarnedWhy(row));
    return;
  }
  const watch = { status: row.status, target, market: row.market };
  const place = lodgeablePlace(watch, escalationBook, step, tap.knownZone);
  if (place === undefined) {
    // Already noted: the step at that place is done, so the errand has moved past it.
    const own = ladderOn(row, tap.knownZone);
    const done = target.escalation?.sent[step];
    const noted = own?.ladder.rungs[step];
    if (own !== undefined && done !== undefined && noted?.id === done.rung) {
      await tap.say(
        fill(copy.errandEscalationLodged, {
          who: rungWho(noted, own.organisation, own.region),
          date: escalationDay(done.at, shownZoneOf(tap), "short"),
        })
      );
      return;
    }
    await sayHeld(tap, notEarnedWhy(row));
    return;
  }
  const { rung } = place;
  const kept = await lodgeErrandEscalation(db, {
    scope: scopeOf(row),
    id: row.id,
    now,
    lodged: {
      rung: rung.id,
      at: now,
      digest: lodgedDigest(rung.id, step, now),
    },
    // The same place check on the row as this write locked it: a second tap, under a digest of
    // its own, finds the errand past this step and keeps nothing.
    holds: (locked) => {
      const still = errandOf(locked);
      return (
        still !== undefined &&
        lodgeablePlace(
          { status: locked.status, target: still, market: locked.market },
          escalationBook,
          step,
          tap.knownZone
        )?.rung.id === rung.id
      );
    },
  });
  if (kept === undefined) {
    await sayHeld(
      tap,
      notEarnedWhy(await monitorById(db, row.id).catch(() => undefined))
    );
    return;
  }
  traceMetric("errand.escalation_lodged", 1, {
    market: row.market,
    rung: rung.id,
  });
  const further = furtherOf(kept, tap);
  const line = fill(copy.errandEscalationLodged, {
    who: rungWho(rung, place.organisation, place.region),
    date: escalationDay(now, shownZoneOf(tap), "short"),
  });
  await tap.say(
    further === undefined ? line : `${line} ${further.line}`,
    further === undefined ? undefined : [[further.button]]
  );
}

/**
 * [Take it further] (ESW7): the step at the place its button names, where the errand stands there
 * and the step is one given only on their choice (a tribunal's or a commission's). Its official
 * link, their state's where it has one, and plain words, the draft's section 9's rule for these
 * steps until counsel says otherwise: nothing drafted, nothing stored, nothing sent.
 */
export async function furtherTap(tap: ErrandTap) {
  const { monitor, copy } = tap;
  if (!(await escalationOn(monitor.market))) {
    await tap.say(copy.errandEscalationOff);
    return;
  }
  const step =
    tap.key?.action.kind === "further" ? tap.key.action.step : undefined;
  const row = await monitorById(db, monitor.id).catch(() => undefined);
  const place = placeOn(row, tap.knownZone);
  if (
    row === undefined ||
    place === undefined ||
    place.index !== step ||
    place.rung.kind !== "portal" ||
    place.rung.choice !== true
  ) {
    await sayHeld(tap, notEarnedWhy(row));
    return;
  }
  const who = rungWho(place.rung, place.organisation, place.region);
  const url = rungPage(place.rung, place.region).url ?? place.rung.url;
  // Their choice of the step, its link shown: nothing was drafted, so it is counted as chosen (ESW19).
  traceMetric("errand.escalation_further", 1, {
    market: row.market,
    rung: place.rung.id,
  });
  await tap.say(fill(copy.errandEscalationChoice, { who, url }), [
    [{ kind: "url", label: who.slice(0, 64), value: url }],
  ]);
}

/**
 * The stored mail, sent as it was shown (esc, EX5): its address, subject, body, thread and the mail
 * it answers, from their own mailbox, on the ledger first, under a key and a mail id of its digest,
 * so a retry of the same mail is the same send. Nothing here frames, words or chooses anything.
 */
async function sendStored(input: {
  readonly monitor: Monitor;
  readonly draft: ErrandEscalationDraft;
  readonly tap: ErrandTap;
}) {
  const { monitor, draft, tap } = input;
  const target = errandOf(monitor);
  return sendOnRecord({
    where: {
      subject: tap.subject,
      market: monitor.market,
      channel: tap.channel,
      target: { kind: "monitor", id: monitor.id },
      traceId: newTraceId(),
      reasonCode: "errand_escalation",
    },
    key: `escalation:${monitor.id}:${draft.digest}`,
    send: () =>
      onConnectedAccount({
        userId: accountOwnerOf(monitor.createdByUserId),
        provider: target?.mailbox ?? "google",
        stack: productionComposition.stackFor(monitor.market),
        ability: "mail.send",
        ctl: ctlOf(monitor.market, tap.subject, 20_000),
        execute: (gated, access, callCtl) =>
          gated.mail.send(
            {
              access,
              mail: {
                to: [draft.to],
                cc: [],
                bcc: [],
                subject: draft.subject,
                body: draft.body,
                threadId: draft.threadId,
                inReplyTo: draft.inReplyTo,
                idempotencyId: `escalation-${monitor.id.slice(0, 8)}-${draft.digest}`,
              },
            },
            callCtl
          ),
      }),
  });
}

/** The escalation's mail joins the watch as a send that asked the new desk (AE123). */
async function joinWatch(
  tap: ErrandTap,
  target: ErrandWatchTarget,
  mail: { readonly id: string; readonly threadId?: string | undefined },
  to: string
) {
  const { monitor } = tap;
  await watchSentMail({
    stack: productionComposition.stackFor(monitor.market),
    scope: scopeOf(monitor),
    owner: {
      userId: accountOwnerOf(monitor.createdByUserId),
      conversationId: monitor.conversationId,
      conversationChannel: monitor.conversationChannel,
      channel: tap.channel,
      market: monitor.market,
      subjectHash: tap.subject,
    },
    sent: { id: mail.id, threadId: mail.threadId ?? target.threadId },
    mail: { to: [to], cc: [], subject: target.errand.subject ?? "" },
    now: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("escalation watch", cause);
  });
}
