/**
 * Help the agent thinks of itself, and the one nudge, as a sweep. For each person with a working
 * Google connection in a market where help is on, it first asks `mayOfferHelp` whether anything
 * could go to them now, so nothing of theirs is read without their yes, at night, mid-conversation
 * or past the day's cap. Only then does it read their calendar and recent mail through the
 * market's gated ports, find candidates in code (`core/proactive/help.ts`), put each to one quick
 * question, and send at most one through `reachPerson`, which decides again with everything fresh.
 * Runs from `agent/schedules/proactive-help.ts`, and on a host with no schedule runner from the
 * routes `/internal/proactive/help` and `/internal/proactive/nudge`, which run the same work
 * between them. Decisions PH1 to PH9.
 *
 * Where their mailbox is pushed (round 7, R7-4), every push look runs the bill finder over its one
 * batch in memory, and help's own mail search runs only when a look found a bill or a deadline
 * there, could not hand help the batch, a bill help found is due to be asked about again, or one
 * due past help's horizon when it landed comes inside it (round 7's cold check): the
 * quarter-hourly search that was most of their mailbox's calls a day is gone. The calendar is
 * read as before.
 */
import { helpKey, worthItQuestion } from "@core/proactive/worth-it";
import { turnPrompts } from "@agent/lib/registry/turn";
import { productionComposition } from "@compose/production";
import type { ControlPlane } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type { CalendarEvent } from "@core/ports/calendar";
import type { MailMessageSummary } from "@core/ports/mail";
import {
  billComesDueAt,
  billLookBack,
  candidatesToAsk,
  clashHorizonMs,
  DeclinedHelp,
  declinedForMs,
  findBills,
  findClashes,
  findPrep,
  helpCopySchema,
  helpQuestions,
  helpText,
  prepWithheldBeforeAsking,
  readsHelpWorthIt,
  worthItState,
} from "@core/proactive/help";
import type { HelpCandidate, HelpCopy } from "@core/proactive/help";
import { nudgeStageDue, secondNudgeUntilMs } from "@core/proactive/nudge";
import { asUntrustedData } from "@core/safety/untrusted";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import {
  helpSaidTo,
  latestDirectConversationOf,
  listNudgeCandidates,
  listWithMoments,
  takeConnectedForHelp,
} from "@db/services/proactive-help";
import { settleHelpOwed } from "@db/services/mail-push";
import { googleProvider, onGoogleAccount } from "../google-workspace/client";
import {
  countConsumerRead,
  coveredBy,
  pushedMailboxOf,
} from "../mail-push/batch";
import { mayOfferHelp, reachPerson } from "../messaging/proactive";
import { logFailure } from "../messaging/trace";
import { fileFromInbox } from "../monitors/inbox";
import { inMeetingNow } from "./busy";
import { followUpOne } from "./follow-ups";
import type { FollowUpOutcome } from "./follow-ups";
import { planPrecall, precallReadsThroughHold } from "./precall";
import { prepBriefFor } from "./prep";
import { helpIsOn, nudgeIsOn } from "./switch";

/** People looked at in one sweep. The rest come round on the next, the ones looked at longest ago first. */
const perSweep = 100;
/** The quick question races this, and a late answer says nothing. */
const askLimitMs = 3000;
const readLimitMs = 10_000;
/** What was said is looked back on this far, so the same thing is never said twice. */
const rememberMs = 14 * 24 * 60 * 60 * 1000;
/** The question's recent no's, so the same candidate is not asked again every sweep (KC3). */
const declined = new DeclinedHelp();

const mailQuery = `${billLookBack} -category:promotions (bill OR invoice OR statement OR due OR overdue OR payment OR deadline OR renewal)`;

type HelpOutcome =
  | "sent"
  | "held"
  | "dropped"
  | "not_worth_it"
  | "nothing_found"
  | "unread";

function helpCopyOf(plane: ControlPlane): HelpCopy {
  return helpCopySchema.parse(
    Object.fromEntries(
      Object.entries(plane.copy.help).map(([key, text]) => [
        key,
        fillName(plane, text),
      ])
    )
  );
}

function backgroundCtl(market: string, subject: string, limitMs: number): Ctl {
  return {
    market,
    signal: AbortSignal.timeout(limitMs),
    correlationHash: subject,
    consumer: "help",
  };
}

/**
 * Whether help's bill finder reads their mail itself this sweep (round 7, R7-4). On a pushed
 * mailbox every look hands the bill finder its batch, and help reads its own mail only when one
 * held a bill or a deadline, or help could not take one, or a bill it found earlier is due to be
 * asked about again, or the day comes that one due past its horizon comes inside it; elsewhere,
 * and wherever the mailbox's cover cannot be trusted, every sweep reads it, as before.
 */
async function billMailOf(input: {
  readonly userId: string;
  readonly market: string;
  readonly now: number;
}) {
  const { plane } = await productionComposition.source.effective();
  const pushed = await pushedMailboxOf(input.userId, plane);
  if (pushed === undefined) return { read: true, pushed } as const;
  const owed =
    pushed.helpOwedAt !== undefined && pushed.helpOwedAt <= input.now;
  const fresh = coveredBy(pushed, pushed.historyId, input.now);
  return { read: owed || !fresh, pushed } as const;
}

async function readTheirs(input: {
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly now: number;
  /** Only the calendar, for the nudge before a call while help itself is held (PCN3). */
  readonly calendarOnly?: boolean | undefined;
}) {
  const stack = productionComposition.stackFor(input.market);
  const ctl = () => backgroundCtl(input.market, input.subject, readLimitMs);
  const [calendarOn, mailAvailable] = await Promise.all([
    stack.available("calendar", ctl()),
    stack.available("mail", ctl()),
  ]);
  const bills =
    mailAvailable && input.calendarOnly !== true
      ? await billMailOf(input)
      : undefined;
  const mailOn = bills?.read === true;
  if (bills !== undefined) {
    countConsumerRead(
      "help",
      bills.read ? "own_read" : "covered",
      input.market
    );
  }
  const events: Promise<readonly CalendarEvent[]> = calendarOn
    ? onGoogleAccount({
        userId: input.userId,
        stack,
        ability: "calendar.read",
        ctl,
        execute: (gated, access, callCtl) =>
          gated.calendar.listEvents(
            {
              access,
              calendarId: "primary",
              timeMin: new Date(input.now).toISOString(),
              timeMax: new Date(input.now + clashHorizonMs).toISOString(),
              maxResults: 50,
            },
            callCtl
          ),
      })
    : Promise.resolve([]);
  const mail: Promise<readonly MailMessageSummary[]> =
    mailOn && input.calendarOnly !== true
      ? onGoogleAccount({
          userId: input.userId,
          stack,
          ability: "mail.read",
          ctl,
          execute: (gated, access, callCtl) =>
            gated.mail.search(
              { access, text: mailQuery, maxResults: 20 },
              callCtl
            ),
        })
      : Promise.resolve([]);
  // One that cannot be read leaves the other, and a connection that has lapsed reads as nothing.
  const [read, found] = await Promise.allSettled([events, mail]);
  return {
    events: read.status === "fulfilled" ? read.value : [],
    mail: found.status === "fulfilled" ? found.value : [],
    failed: read.status === "rejected" && found.status === "rejected",
    // A pushed mailbox help read itself, so what it found settles what help is owed (R7-4).
    billsRead:
      mailOn && found.status === "fulfilled" && bills.pushed !== undefined
        ? bills.pushed.key
        : undefined,
  };
}

/**
 * What help is owed after it read a pushed mailbox itself (R7-4): nothing, where it found no bill
 * left unsaid and none due past its horizon; or another read once a declined or held bill may be
 * asked about again, a declined one's hold from now, or once a bill due past the horizon comes
 * inside it (round 7's cold check), whichever comes first. A mark a look made after this read
 * began stands, so a bill that landed meanwhile is read next time.
 */
async function settleBills(input: {
  readonly key: { readonly userId: string; readonly provider: string };
  readonly readAt: number;
  readonly billsLeft: boolean;
  readonly comesDueAt: number | undefined;
}) {
  const next = [
    input.billsLeft ? input.readAt + declinedForMs : undefined,
    input.comesDueAt,
  ].reduce<number | undefined>(
    (soonest, at) =>
      at === undefined || (soonest !== undefined && soonest <= at)
        ? soonest
        : at,
    undefined
  );
  await settleHelpOwed(input.key, {
    readAt: new Date(input.readAt),
    next: next === undefined ? null : new Date(next),
  }).catch((cause: unknown) => {
    logFailure("help sweep", cause);
  });
}

async function worthIt(input: {
  readonly candidate: HelpCandidate;
  readonly market: string;
  readonly subject: string;
  readonly now: number;
  readonly zone: string;
  readonly copy: HelpCopy;
}): Promise<"yes" | "no" | "unread"> {
  // A meeting whose title reads as health, or has none, is withheld before any call (KC1).
  if (prepWithheldBeforeAsking(input.candidate)) return "no";
  // A registry this process cannot read is a question that failed: nothing goes (fail closed).
  const prompts = await turnPrompts({ market: input.market }).catch(
    (cause: unknown) => {
      logFailure("help question", cause);
      return undefined;
    }
  );
  if (prompts === undefined) return "unread";
  const questions = helpQuestions(
    worthItQuestion(prompts),
    prompts,
    input.candidate
  );
  const result = await productionComposition
    .stackFor(input.market)
    .llm.decide(
      {
        route: "triage",
        // Mail and events are other people's words, so policy keeps them off a vendor with no
        // limit on what it keeps above status `internal`, and Decisions answers there.
        family: "message",
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: asUntrustedData(
                  JSON.stringify(
                    worthItState(
                      input.candidate,
                      input.now,
                      input.zone,
                      input.copy
                    )
                  )
                ),
              },
            ],
          },
        ],
        questions,
        oneJudgment: questions,
        promptCacheKey: helpKey(prompts),
      },
      backgroundCtl(input.market, input.subject, askLimitMs)
    )
    .catch((cause: unknown) => {
      logFailure("help question", cause);
      return undefined;
    });
  if (!result) return "unread";
  return readsHelpWorthIt(input.candidate, result.answers) ? "yes" : "no";
}

/**
 * What a candidate says. A meeting to get ready for is the prep brief itself, for one with someone
 * from outside (GAP-65, WT12); with no one from outside it says nothing. Everything else is its line.
 */
async function helpWords(input: {
  readonly candidate: HelpCandidate;
  readonly events: readonly CalendarEvent[];
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly zone: string;
  readonly now: number;
  readonly copy: HelpCopy;
  readonly firstEver: boolean;
}) {
  const { candidate } = input;
  if (candidate.kind !== "prep" || candidate.eventId === undefined) {
    return helpText(candidate, input.copy, input.firstEver);
  }
  const event = input.events.find((each) => each.id === candidate.eventId);
  if (!event) return undefined;
  const brief = await prepBriefFor({
    userId: input.userId,
    market: input.market,
    subject: input.subject,
    event,
    zone: input.zone,
    now: input.now,
    copy: input.copy,
  }).catch((cause: unknown) => {
    logFailure("prep brief", cause);
    return undefined;
  });
  if (!brief?.outside) return undefined;
  return input.firstEver
    ? `${brief.text}\n${input.copy.howToStop}`
    : brief.text;
}

/**
 * One person's logistics: whether anything may go, what there is, whether it is worth it, and one
 * send. With it, whether a clash or a bill was found that has not gone, which keeps the day's last
 * help place from a moment's line (section 3.5).
 */
async function logisticsOne(input: {
  readonly userId: string;
  readonly market: string;
  readonly conversationId: string;
}): Promise<{ readonly outcome: HelpOutcome; readonly pending: boolean }> {
  const seen: LogisticsSeen = { found: false, bills: [] };
  try {
    const outcome = await logisticsOutcome(input, seen);
    return { outcome, pending: seen.found && outcome !== "sent" };
  } finally {
    // What help read itself settles what it is owed (R7-4), whatever came after the read: a bill
    // left unsaid is read again once it may be asked about again.
    if (seen.billsRead !== undefined) {
      await settleBills({
        key: seen.billsRead.key,
        readAt: seen.billsRead.at,
        billsLeft: seen.bills.some((key) => key !== seen.sent),
        comesDueAt: seen.billsRead.comesDueAt,
      });
    }
  }
}

/**
 * What a sweep found: whether a clash or a bill not yet said, whatever came of asking about it; the
 * bills among them and the one candidate it said, by key; and where help read a pushed mailbox
 * itself, which one and when (R7-4), and when a bill it read that is due past its horizon comes
 * inside it (round 7's cold check).
 */
interface LogisticsSeen {
  found: boolean;
  bills: readonly string[];
  sent?: string | undefined;
  billsRead?:
    | {
        readonly key: { readonly userId: string; readonly provider: string };
        readonly at: number;
        readonly comesDueAt: number | undefined;
      }
    | undefined;
}

async function logisticsOutcome(
  input: {
    readonly userId: string;
    readonly market: string;
    readonly conversationId: string;
  },
  seen: LogisticsSeen
): Promise<HelpOutcome> {
  const { plane } = await productionComposition.source.effective();
  if (!helpIsOn(plane, input.market)) return "dropped";
  const { conversationId } = input;
  const may = await mayOfferHelp(conversationId);
  if (!may) return "dropped";
  if (may.decision.action === "drop") return "dropped";
  // Their trips, bills and deliveries from their own inbox, filed silently and followed (WT8).
  // Quiet hours hold what is said, never this: what follows a filing is said in daytime.
  const chat = await readConversationForProactive(db, conversationId);
  if (chat) {
    await fileFromInbox({
      userId: input.userId,
      market: input.market,
      conversation: { conversationId, channel: chat.channel },
      subject: may.subject,
      plane,
      now: Date.now(),
    }).catch((cause: unknown) => {
      logFailure("inbox filing", cause);
    });
  }
  const person = {
    userId: input.userId,
    market: input.market,
    conversationId,
    zone: may.zone,
    subject: may.subject,
  };
  if (may.decision.action === "hold") {
    // Help waits, but a call in the next while still gets its nudge planned, on a calendar-only
    // read: not through a night's quiet hours, only when they end inside the plan's reach (PCN3).
    const heldNow = Date.now();
    if (precallReadsThroughHold(may.decision, heldNow, plane, input.market)) {
      const held = await readTheirs({
        ...person,
        now: heldNow,
        calendarOnly: true,
      });
      await planPrecall({
        person,
        events: held.events,
        plane,
        now: heldNow,
      }).catch((cause: unknown) => {
        logFailure("precall plan", cause);
      });
    }
    return "held";
  }
  const now = Date.now();
  const copy = helpCopyOf(plane);
  const theirs = await readTheirs({
    userId: input.userId,
    market: input.market,
    subject: may.subject,
    now,
  });
  // The nudge before each call is planned from the same read, and costs the calendar nothing more.
  // A read that failed plans nothing, so a call cancelled since the last one is never nudged
  // (FDY5): the dispatcher never reads the calendar, and an outage costs a nudge, never a wrong one.
  await planPrecall({ person, events: theirs.events, plane, now }).catch(
    (cause: unknown) => {
      logFailure("precall plan", cause);
    }
  );
  if (theirs.failed) return "unread";
  const said = await helpSaidTo(db, {
    userId: input.userId,
    since: new Date(now - rememberMs),
  });
  const found = [
    ...findClashes({ events: theirs.events, now, zone: may.zone, copy }),
    ...findBills({ mail: theirs.mail, now, zone: may.zone, copy }),
    ...findPrep({ events: theirs.events, now, copy }),
  ].filter(({ key }) => !said.has(key));
  seen.found = found.some(({ kind }) => kind === "clash" || kind === "bill");
  seen.bills = found.flatMap(({ kind, key }) => (kind === "bill" ? [key] : []));
  if (theirs.billsRead !== undefined) {
    seen.billsRead = {
      key: theirs.billsRead,
      at: now,
      comesDueAt: billComesDueAt({ mail: theirs.mail, now, zone: may.zone }),
    };
  }
  const candidates = candidatesToAsk(found, {
    saidToday: may.saidToday,
    saidEver: said,
    declined: declined.heldFor(input.userId, now),
  });
  if (candidates.length === 0) {
    // A kind said already today holds what else of it there is until tomorrow, asking nothing.
    return found.length > 0 ? "held" : "nothing_found";
  }
  for (const candidate of candidates) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One question at a time, and the first yes is the only send.
    const worth = await worthIt({
      candidate,
      market: input.market,
      subject: may.subject,
      now,
      zone: may.zone,
      copy,
    });
    if (worth === "no") declined.remember(input.userId, candidate.key, now);
    if (worth !== "yes") continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- At most one goes in a sweep.
    const text = await helpWords({
      candidate,
      events: theirs.events,
      userId: input.userId,
      market: input.market,
      subject: may.subject,
      zone: may.zone,
      now,
      copy,
      firstEver: said.size === 0,
    });
    if (text === undefined) continue;
    // In a meeting with someone, it waits for the next sweep after it ends (WT13).
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const busy = await inMeetingNow({
      userId: input.userId,
      market: input.market,
      subject: may.subject,
      now,
    });
    if (busy !== undefined) return "held";
    // oxlint-disable-next-line eslint/no-await-in-loop -- At most one goes in a sweep.
    const reached = await reachPerson({
      kind: "help",
      helpKind: candidate.kind,
      conversationId,
      key: `help:${candidate.key}`,
      text,
      askedForThisTime: false,
      // A prep brief is one screen, as one message (WT12).
      whole: candidate.kind === "prep",
    });
    if ("outcome" in reached) {
      if (reached.outcome === "sent") seen.sent = candidate.key;
      return reached.outcome === "sent" ? "sent" : "held";
    }
    return reached.action === "hold" ? "held" : "dropped";
  }
  return "not_worth_it";
}

/**
 * One person: logistics first, then one line after a moment (EQ40), and at most one of either.
 * Help and its follow-ups go to the chat that is theirs alone, never a room (GR4, EQ5).
 */
async function helpOne(input: {
  readonly userId: string;
  readonly market: string;
  /** A working Google connection, so their calendar and mail can be read. */
  readonly connected: boolean;
}): Promise<{
  readonly help: HelpOutcome;
  readonly followUp: FollowUpOutcome;
}> {
  const conversationId = await latestDirectConversationOf(db, input.userId);
  if (!conversationId) return { help: "dropped", followUp: "none" };
  const logistics = input.connected
    ? await logisticsOne({ ...input, conversationId }).catch(
        (cause: unknown) => {
          logFailure("help sweep", cause);
          return { outcome: "unread" as const, pending: false };
        }
      )
    : { outcome: "nothing_found" as const, pending: false };
  // A line read as unread above says nothing about a moment told in chat: it is looked at anyway.
  if (logistics.outcome === "sent") {
    return { help: "sent", followUp: "none" };
  }
  const { plane } = await productionComposition.source.effective();
  const followUp = await followUpOne({
    userId: input.userId,
    market: input.market,
    conversationId,
    plane,
    copy: helpCopyOf(plane),
    connected: input.connected,
    logisticsPending: logistics.pending,
  }).catch((cause: unknown) => {
    logFailure("follow-up sweep", cause);
    return "none" as const;
  });
  return { help: logistics.outcome, followUp };
}

/**
 * Everyone connected, and everyone with a moment open in their memory, a sweep's worth at a time
 * and each once. What each came to, counted, and no content.
 */
export async function offerHelp() {
  const [connected, withMoments] = await Promise.all([
    takeConnectedForHelp(db, {
      provider: googleProvider,
      limit: perSweep,
      now: Date.now(),
    }),
    listWithMoments(db, { limit: perSweep }).catch((cause: unknown) => {
      logFailure("follow-up population", cause);
      return [];
    }),
  ]);
  const people = new Map<
    string,
    { readonly userId: string; readonly market: string; connected: boolean }
  >();
  for (const person of connected) {
    people.set(person.userId, { ...person, connected: true });
  }
  for (const person of withMoments) {
    if (!people.has(person.userId)) {
      people.set(person.userId, { ...person, connected: false });
    }
  }
  const tally: Record<HelpOutcome, number> = {
    sent: 0,
    held: 0,
    dropped: 0,
    not_worth_it: 0,
    nothing_found: 0,
    unread: 0,
  };
  const followUps: Record<FollowUpOutcome, number> = {
    sent: 0,
    held: 0,
    withheld: 0,
    waiting: 0,
    none: 0,
  };
  for (const person of people.values()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One person at a time keeps a sweep's calls to vendors in a line.
    const outcome = await helpOne(person).catch((cause: unknown) => {
      logFailure("help sweep", cause);
      return { help: "unread" as const, followUp: "none" as const };
    });
    tally[outcome.help] += 1;
    followUps[outcome.followUp] += 1;
  }
  return { ...tally, followUps };
}

/**
 * At about four hours and again a day after they joined, one line with one thing to try, to
 * someone no model has run a turn for (ID10, F16). Each key is per person and stage, so each goes
 * once and never again, whatever came of it; the day's only until 48 hours after they joined.
 */
export async function nudgeNewcomers() {
  const now = Date.now();
  const { plane } = await productionComposition.source.effective();
  const candidates = await listNudgeCandidates(db, {
    joinedAfter: new Date(now - secondNudgeUntilMs),
    // The sweep's now: someone who got the same day's nudge is listed only a day after joining.
    joinedBefore: new Date(now),
    limit: perSweep,
  });
  const copy = helpCopyOf(plane);
  let sent = 0;
  for (const candidate of candidates) {
    const stage = candidate.joinedAt
      ? nudgeStageDue({ joinedAt: candidate.joinedAt.getTime(), now, turns: 0 })
      : undefined;
    if (!stage) continue;
    // The same day's went: only the day's may follow it, never the same one again.
    if (stage === "first" && candidate.hadFirst) continue;
    // Their own chat, never a room (GR4, A2B5).
    // oxlint-disable-next-line eslint/no-await-in-loop -- A sweep's handful, in a line.
    const conversationId = await latestDirectConversationOf(
      db,
      candidate.userId
    );
    if (!conversationId) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const market = (await readConversationForProactive(db, conversationId))
      ?.market;
    if (!market || !nudgeIsOn(plane, market)) continue;
    // The same day's at about four hours and the day's at 24, each keyed once (V-24, ID10).
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    const reached = await reachPerson({
      kind: "nudge",
      conversationId,
      key:
        stage === "first"
          ? `nudge:${candidate.userId}:first`
          : `nudge:${candidate.userId}`,
      text: stage === "first" ? copy.nudgeFirst : copy.nudge,
      askedForThisTime: false,
    }).catch((cause: unknown) => {
      logFailure("nudge", cause);
      return undefined;
    });
    if (reached && "outcome" in reached && reached.outcome === "sent") {
      sent += 1;
    }
  }
  return { looked: candidates.length, sent };
}
