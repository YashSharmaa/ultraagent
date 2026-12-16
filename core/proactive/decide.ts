/**
 * Whether we may start a conversation with someone, right now, pure. Everything we send that
 * is not an answer goes through `decideInitiate`: a reminder they asked for, the result of a
 * job they set up, and help the agent thinks of on its own. Each is held to who agreed to what,
 * their quiet hours and a cap per day, and nothing promotes. These are research readings for
 * counsel. See docs/architecture.md section 13.
 */
import type { CalendarEvent } from "../ports/calendar";
import { zonesFor } from "../turn/disclosure";

export type ProactiveKind =
  /** Something they asked to be told, at a time, in their own words. */
  | "reminder"
  /** What a job they set up came to. */
  | "report"
  /** What they just asked us to go and find out. An answer that took a while, and not a message of ours. */
  | "result"
  /**
   * The agent's own idea: a clash, a bill or a meeting to get ready for. Only with their yes to
   * it in particular, never through quiet hours, and at most `helpDailyCap` a day.
   */
  | "help"
  /** The one follow-up a day after they joined, if they never asked for anything. Never twice. */
  | "nudge"
  /**
   * A nudge about ten minutes before a call (B7, PCN1): help's yes, never through quiet hours,
   * inside the market's day cap and at most its own cap a day, apart from help's two (PCN6).
   */
  | "precall"
  /**
   * A person's own words to someone who accepted them (people messaging, PX5): not our idea, so
   * never held by the day's cap or a channel's budget, sent quietly through quiet hours (D2), and
   * held only by a crisis or while their turn is open, for at most `PersonFacts.busyHoldMs`. A
   * request or a group card (`holdQuiet`) still waits for the morning.
   */
  | "person"
  /**
   * What a second look found, about a job they already had answered (SLK10): our idea, so a stop of
   * being messaged first drops it, quiet hours always hold it, and the day's cap holds it unless it
   * corrects something they act on soon (`soon`), which still counts toward the day.
   */
  | "second_look"
  /** Off everywhere, until written opt-in exists. Nothing in the product sends it. */
  | "promotional";

export type InitiateDecision =
  /**
   * `quiet`: it goes without a sound, where the channel can (a person's line in quiet hours).
   * `ride`: the channel's service window is shut, so it is held to go with their next message, or
   * as an approved template where one is configured, never dropped (decision RBC6).
   */
  | {
      readonly action: "send";
      readonly quiet?: boolean | undefined;
      readonly ride?: "window" | undefined;
    }
  /** Not now. Ask again at this time, and it still has every chance of being refused then. */
  | {
      readonly action: "hold";
      readonly until: number;
      readonly reason: HoldReason;
    }
  /** Not at all, and nobody is told, because the person said so or nothing permits it. */
  | { readonly action: "drop"; readonly reason: DropReason };

type HoldReason =
  | "quiet_hours"
  | "daily_cap"
  | "crisis"
  | "busy"
  | "channel_budget";
type DropReason =
  | "withdrawn"
  | "proactive_off"
  | "no_consent"
  | "promotional_off"
  | "minor"
  | "channel_refuses";

/** Hours as a person's clock reads them, where the end can be the next morning. */
export interface QuietHours {
  /** "HH:MM". */
  readonly start: string;
  readonly end: string;
}

export interface InitiateInput {
  readonly kind: ProactiveKind;
  /** Epoch ms. */
  readonly now: number;
  /** They named this time themselves, so quiet hours do not hold it back. */
  readonly askedForThisTime: boolean;
  /** A worker said this will not wait. It goes through quiet hours, and nothing else. */
  readonly urgent?: boolean | undefined;
  readonly quietHours: QuietHours;
  readonly timezone?: string | undefined;
  /** ISO 3166 alpha-2. */
  readonly country?: string | undefined;
  /** They stopped, on this channel or another with the same number. Nothing goes. */
  readonly withdrawn: boolean;
  /** They said not to message them first. They still get answers. */
  readonly proactiveStopped: boolean;
  /** They agreed to the agent coming to them with things of its own. */
  readonly helpConsented: boolean;
  /** They said no to that, in so many words, which a nudge also listens to. */
  readonly helpDeclined?: boolean | undefined;
  /**
   * For help only: what of it went today, in all and of this one's kind. Left out, help is held,
   * because a cap nobody counted is not a cap.
   */
  readonly helpToday?:
    | { readonly all: number; readonly sameKind: number }
    | undefined;
  /**
   * For a nudge before a call only: how many went today and its own cap (PCN6). Left out, it is
   * held, because a cap nobody counted is not a cap.
   */
  readonly precallToday?:
    | { readonly sent: number; readonly cap: number }
    | undefined;
  /** Written opt-in on record. Nothing records one yet. */
  readonly promotionalOptIn: boolean;
  readonly promotional: "off" | "written_opt_in";
  readonly ageStatus?: "unknown" | "adult" | "minor" | undefined;
  /** Sent today by this path to this person, across every channel they have. */
  readonly sentToday: number;
  readonly dailyCap: number;
  /** Epoch ms. A crisis pause on this conversation runs until then. */
  readonly crisisUntil?: number | undefined;
  /** Epoch ms of the last thing they wrote. */
  readonly lastInboundAt?: number | undefined;
  /** A turn is running for them right now. */
  readonly turnOpen?: boolean | undefined;
  /** Epoch ms when they asked for this, for a reminder: one asked for minutes ago is not held. */
  readonly requestedAt?: number | undefined;
  /** What the channel says about reaching them, when it could be asked. */
  readonly channel?:
    | {
        readonly canSendFreeform: boolean;
        /**
         * Free-form is shut only by the channel's service window, which their next message opens
         * again (WhatsApp's 24 hours; RBC6), so what would go is held for then and not dropped.
         */
        readonly windowShut?: boolean | undefined;
        readonly consecutiveOutboundLeft?: number | undefined;
        readonly lineHealth?: string | undefined;
      }
    | undefined;
  /**
   * For help of kind `moment`, a line after something that mattered (EQ5, EQ7, EQ9): who said yes,
   * and which clocks hold it. Help's own rules hold it besides.
   */
  readonly moment?: MomentFacts | undefined;
  /**
   * Something that may break quiet hours but is polite enough to wait for a pause in a chat: an
   * operator's page or digest (FCV4). While a turn is open or they wrote under `gapMs` ago it holds
   * as busy, until `latestAt` (epoch ms), after which it goes whatever the chat is doing.
   */
  readonly holdWhileTalking?: HoldWhileTalking | undefined;
  /** For a person's own line only (`person`, PX5): how it may be held. */
  readonly person?: PersonFacts | undefined;
  /**
   * For a second look only (SLK9): it corrects something they act on within the setting's hours, as
   * code read from a date. Only that lets it past the day's cap and a meeting; never quiet hours.
   */
  readonly soon?: boolean | undefined;
}

/** What holds a person's own line beyond the rules every kind keeps (PX5, plan 3.3). */
interface PersonFacts {
  /** A request or a group card: it waits out quiet hours, where a message goes quietly. */
  readonly holdQuiet: boolean;
  /** Epoch ms of its first try, so an open turn holds it for at most `busyHoldMs` in all. */
  readonly firstTriedAt: number;
  /** `people.busyHoldMs`: the longest an open turn of theirs holds it. */
  readonly busyHoldMs: number;
}

/** How long a line that may wait for a pause in the chat waits, and until when at most (FCV4). */
interface HoldWhileTalking {
  readonly gapMs: number;
  /** Epoch ms. From then on it is not held as interrupting. */
  readonly latestAt: number;
}

/** What a follow-up after a moment is held to beyond help's rules (`core/proactive/moments.ts`). */
interface MomentFacts {
  /** They asked to be checked on after it: their ask is the consent, and no yes is needed (EQ7). */
  readonly asked: boolean;
  /** `checkins` stands as a yes (`checkinsAllowed`). A yes to `proactive_help` never counts. */
  readonly checkinsAllowed: boolean;
  /**
   * The zones whose quiet hours hold it, in place of theirs: every zone of their country for an
   * assumed zone, and the event's own beside theirs (S14). Empty leaves theirs.
   */
  readonly quietIn: readonly string[];
  /** The founders' evening trial lets it through quiet hours until then (EQ9). Epoch ms. */
  readonly eveningUntil?: number | undefined;
}

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
/** A person writing to us is not someone to interrupt with something that can wait. */
const interruptGapMs = 5 * minuteMs;
/**
 * A reminder they asked for this recently is due while they may still be writing: it goes on
 * time and is not held as interrupting them ("remind me in 2 minutes", RC1).
 */
const askedJustNowMs = 60 * minuteMs;
/** What a channel's budget holds back is tried again this much later. */
const channelRetryMs = 60 * minuteMs;

/**
 * The most help the agent starts on its own with one person in a day, and of any one kind,
 * whatever a market's own cap. A second clash the same day waits for tomorrow. Decision PH2.
 */
export const helpDailyCap = 2;
export const helpKindDailyCap = 1;

function minutesOf(clock: string) {
  const [hours = "0", minutes = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(minutes);
}

function clockIn(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const value = (type: "hour" | "minute") =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value("hour") * 60 + value("minute");
}

function quietIn(zone: string, at: number, hours: QuietHours) {
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  const clock = clockIn(zone, at);
  return start <= end
    ? clock >= start && clock < end
    : clock >= start || clock < end;
}

/**
 * The zones to keep quiet in. With a country and no zone it is every zone that country spans,
 * because waking someone is not allowed and being late costs little. With neither, nothing can
 * be quiet everywhere at once, so UTC stands in, and that is a stated limit.
 */
function zonesToKeep(input: Pick<InitiateInput, "timezone" | "country">) {
  const zones = zonesFor(input.timezone, input.country);
  return input.timezone || input.country ? zones : ["UTC"];
}

function isQuietNow(
  input: Pick<
    InitiateInput,
    "timezone" | "country" | "quietHours" | "now" | "moment"
  >
) {
  const zones =
    input.moment && input.moment.quietIn.length > 0
      ? input.moment.quietIn
      : zonesToKeep(input);
  return zones.some((zone) => quietIn(zone, input.now, input.quietHours));
}

/** When quiet hours next let something through. Five-minute steps, inside a day. */
export function quietHoursEnd(
  input: Pick<InitiateInput, "timezone" | "country" | "quietHours" | "now"> &
    Partial<Pick<InitiateInput, "moment">>
) {
  const zones =
    input.moment && input.moment.quietIn.length > 0
      ? input.moment.quietIn
      : zonesToKeep(input);
  const step = 5 * minuteMs;
  const from = input.now - (input.now % step) + step;
  for (let at = from; at <= input.now + dayMs; at += step) {
    if (!zones.some((zone) => quietIn(zone, at, input.quietHours))) return at;
  }
  // Every hour of a day is quiet somewhere in a country this wide. Tomorrow is the same, so
  // there is no good answer, and a person who asked hears it a day late and not never.
  return input.now + dayMs;
}

/** Where today started for them, on their clock, or 24 hours ago with no clock to read. */
export function dayStartOf(
  input: Pick<InitiateInput, "timezone" | "country" | "now">
) {
  const [zone] = zonesFor(input.timezone, input.country);
  if (!input.timezone && !input.country) return input.now - dayMs;
  return input.now - clockIn(zone ?? "UTC", input.now) * minuteMs;
}

/**
 * When their quiet hours end on the day `now` falls on, on their clock: that day's start as the
 * daytime hold reads it (BHC5). Where that instant is still quiet (a clock change that day), the
 * moment they next end.
 */
export function dayBeginsAt(
  input: Pick<InitiateInput, "timezone" | "quietHours" | "now">
) {
  // `dayStartOf` keeps the seconds of `now`: the day starts on the minute.
  const start = dayStartOf(input);
  const at =
    start - (start % minuteMs) + minutesOf(input.quietHours.end) * minuteMs;
  return isQuietNow({ ...input, now: at })
    ? quietHoursEnd({ ...input, now: at })
    : at;
}

function nextMorning(input: InitiateInput) {
  const tomorrow = dayStartOf(input) + dayMs;
  return isQuietNow({ ...input, now: tomorrow })
    ? quietHoursEnd({ ...input, now: tomorrow })
    : tomorrow;
}

function consentDrop(input: InitiateInput): DropReason | undefined {
  if (input.ageStatus === "minor") return "minor";
  if (input.withdrawn) return "withdrawn";
  if (input.kind === "promotional") {
    // A written opt-in is the only way in, and only where a market allows one at all.
    return input.promotional === "written_opt_in" && input.promotionalOptIn
      ? undefined
      : "promotional_off";
  }
  if (input.proactiveStopped && input.kind !== "result") return "proactive_off";
  if (input.kind === "nudge" && input.helpDeclined === true) {
    return "no_consent";
  }
  if (input.kind === "help" && input.moment) {
    // Its own yes, never help's (EQ7). One they asked for has its consent in the asking.
    return input.moment.asked || input.moment.checkinsAllowed
      ? undefined
      : "no_consent";
  }
  // A nudge before a call is help the agent thought of, so it goes on help's yes and no other.
  return (input.kind === "help" || input.kind === "precall") &&
    !input.helpConsented
    ? "no_consent"
    : undefined;
}

/** What the agent thought of itself never wakes anyone, however near the thing it is about. */
function mayBreakQuiet(input: InitiateInput) {
  if (
    input.kind === "help" ||
    input.kind === "nudge" ||
    input.kind === "precall" ||
    input.kind === "second_look"
  ) {
    return false;
  }
  return input.askedForThisTime || input.urgent === true;
}

/**
 * The founders' evening trial (EQ9): a moment's line, at `internal` only and once a founder said
 * yes, until 23:30 for one that ended within three hours. It amends PH3 for them alone, and only
 * for quiet hours: the cap, a pause and their talking still hold it.
 */
function inEveningTrial(input: InitiateInput) {
  const until = input.moment?.eveningUntil;
  return until !== undefined && input.now < until;
}

/**
 * Whether a stop of being messaged first outranks what was agreed (D11): a stop made at or after the
 * moment they asked or accepted does, an earlier one does not. With no such moment, any stop does.
 */
export function stopOutranks(
  stoppedAt: number | undefined,
  agreedAt: number | undefined
) {
  return stoppedAt !== undefined && stoppedAt >= (agreedAt ?? 0);
}

/**
 * Whether the day's cap of things we start holds this one back. Not a reminder or a report at a
 * time they named themselves: they asked for that moment, and the founders' rule is that the cap
 * never holds back what someone asked for (N12, the audit's D6). It still counts toward the day,
 * so the agent's own ideas give way to it. A result was never held by the cap.
 */
export function heldByDailyCap(
  input: Pick<InitiateInput, "kind" | "askedForThisTime" | "soon">
) {
  // A person's own line is not ours, so it neither counts toward nor waits on our cap (PX5).
  if (input.kind === "result" || input.kind === "person") return false;
  // A correction they act on soon goes past the cap, and still counts toward the day (SLK9).
  if (input.kind === "second_look") return input.soon !== true;
  return !(
    (input.kind === "reminder" || input.kind === "report") &&
    input.askedForThisTime
  );
}

function helpOverCap(input: InitiateInput) {
  if (input.kind === "precall") {
    const today = input.precallToday;
    return today === undefined || today.sent >= today.cap;
  }
  if (input.kind !== "help") return false;
  const today = input.helpToday;
  return (
    today === undefined ||
    today.all >= helpDailyCap ||
    today.sameKind >= helpKindDailyCap
  );
}

/**
 * The one decision, in the order that matters. What a person said beats everything, and a
 * crisis pause beats anything they asked for earlier. Quiet hours let through only what they
 * named a time for, or what will not wait. The cap holds until the morning and loses nothing, and
 * never holds what they named a time for (`heldByDailyCap`).
 */
export function decideInitiate(input: InitiateInput): InitiateDecision {
  const dropped = consentDrop(input);
  if (dropped) return { action: "drop", reason: dropped };
  const decided =
    input.kind === "person" ? decidePerson(input) : decideOurs(input);
  // Everything else said it may go, and only the window stops it: held for their next message.
  return decided.action === "send" && windowShut(input)
    ? { ...decided, ride: "window" }
    : decided;
}

/** The channel refuses free-form only until their next message opens its window again (RBC6). */
function windowShut(input: InitiateInput) {
  return (
    input.channel?.canSendFreeform === false &&
    input.channel.windowShut === true
  );
}

/** Refused by the channel for good: not a window their next message opens. */
function channelRefuses(input: InitiateInput) {
  return (
    input.channel !== undefined &&
    !input.channel.canSendFreeform &&
    !windowShut(input)
  );
}

/** Our own line, or one they asked for: everything `decideInitiate` weighs past consent. */
function decideOurs(input: InitiateInput): InitiateDecision {
  if (channelRefuses(input)) {
    return { action: "drop", reason: "channel_refuses" };
  }
  if (input.crisisUntil !== undefined && input.crisisUntil > input.now) {
    return { action: "hold", until: input.crisisUntil, reason: "crisis" };
  }
  if (!mayBreakQuiet(input) && !inEveningTrial(input) && isQuietNow(input)) {
    return {
      action: "hold",
      until: quietHoursEnd(input),
      reason: "quiet_hours",
    };
  }
  if (
    (heldByDailyCap(input) && input.sentToday >= input.dailyCap) ||
    helpOverCap(input)
  ) {
    return { action: "hold", until: nextMorning(input), reason: "daily_cap" };
  }
  return shouldInterrupt(input);
}

/**
 * A person's own line, past what drops it (a minor, a withdrawal, and a stop of being messaged first
 * made after they accepted, which the caller reads against `requestedAt`; D11). A channel that
 * refuses drops it, a crisis holds it, and quiet hours send a message quietly but hold a request or
 * a card until they end (D2). The day's cap and a channel's budget never hold it. An open turn holds
 * it, and only until `busyHoldMs` after its first try, so a reply in progress is not cut into.
 */
function decidePerson(input: InitiateInput): InitiateDecision {
  if (channelRefuses(input)) {
    return { action: "drop", reason: "channel_refuses" };
  }
  if (input.crisisUntil !== undefined && input.crisisUntil > input.now) {
    return { action: "hold", until: input.crisisUntil, reason: "crisis" };
  }
  const quiet = isQuietNow(input);
  if (quiet && input.person?.holdQuiet === true) {
    return {
      action: "hold",
      until: quietHoursEnd(input),
      reason: "quiet_hours",
    };
  }
  const facts = input.person;
  if (input.turnOpen === true && facts !== undefined) {
    const latest = facts.firstTriedAt + facts.busyHoldMs;
    if (input.now < latest) {
      return { action: "hold", until: latest, reason: "busy" };
    }
  }
  return quiet ? { action: "send", quiet: true } : { action: "send" };
}

/**
 * Whether this is worth breaking in for. Something they named a time for is, and so is what
 * will not wait. Everything else waits until they are not in the middle of something, and what
 * the agent thought of on its own gives way to a channel's budget as a status line does.
 */
function shouldInterrupt(input: InitiateInput): InitiateDecision {
  const politely = input.holdWhileTalking;
  if (politely && input.now < politely.latestAt) {
    const lastAt = input.lastInboundAt ?? Number.NEGATIVE_INFINITY;
    const recent = input.now - lastAt < politely.gapMs;
    if (input.turnOpen === true || recent) {
      // Tried again once the pause would be long enough, and never later than its latest time.
      const pauseAt =
        input.turnOpen === true
          ? input.now + politely.gapMs
          : lastAt + politely.gapMs;
      return {
        action: "hold",
        until: Math.min(pauseAt, politely.latestAt),
        reason: "busy",
      };
    }
  }
  if (mayBreakQuiet(input)) {
    return { action: "send" };
  }
  const askedJustNow =
    input.kind === "reminder" &&
    input.requestedAt !== undefined &&
    input.now - input.requestedAt <= askedJustNowMs;
  const talking =
    !askedJustNow &&
    (input.turnOpen === true ||
      (input.lastInboundAt !== undefined &&
        input.now - input.lastInboundAt < interruptGapMs));
  if (talking) {
    return {
      action: "hold",
      until: input.now + interruptGapMs,
      reason: "busy",
    };
  }
  const channel = input.channel;
  const overBudget =
    channel?.consecutiveOutboundLeft === 0 ||
    channel?.lineHealth === "flagged" ||
    channel?.lineHealth === "critical";
  return (input.kind === "help" ||
    input.kind === "nudge" ||
    input.kind === "precall" ||
    input.kind === "second_look") &&
    overBudget
    ? {
        action: "hold",
        until: input.now + channelRetryMs,
        reason: "channel_budget",
      }
    : { action: "send" };
}

/** A meeting holds what can wait for at most this long, however long it says it runs. */
const meetingHoldMs = 3 * 60 * minuteMs;

/**
 * When the meeting they are in now ends, if they are in one (decision WT13): a timed event of
 * theirs with someone else in it, running now, not one they declined (EQ41) and not cancelled. A watch's alert, a chaser
 * and the agent's own help wait for its end; what they named a time for, what will not wait and an
 * answer to them do not. Undefined when they are free, or the calendar could not say.
 */
export function inMeetingUntil(
  events: readonly CalendarEvent[],
  now: number
): number | undefined {
  let until: number | undefined;
  for (const event of events) {
    if (event.status === "cancelled") continue;
    // One they said no to is not one they are in (EQ41).
    if (event.selfResponse === "declined") continue;
    // A date with no time is an all-day event, which is not a meeting they are sitting in.
    if (!event.start.includes("T") || !event.end.includes("T")) continue;
    const start = Date.parse(event.start);
    const end = Date.parse(event.end);
    if (!(start <= now && now < end)) continue;
    const others = event.attendees.filter((who) => who !== event.organizer);
    if (others.length === 0) continue;
    until = Math.max(until ?? 0, Math.min(end, now + meetingHoldMs));
  }
  return until;
}

/**
 * Whether being in a meeting holds this one back: only what can wait. A reminder or a report at a
 * time they named, something marked urgent, and an answer to what they asked go regardless.
 */
export function heldByMeeting(
  input: Pick<InitiateInput, "kind" | "askedForThisTime" | "urgent" | "soon">
) {
  if (
    input.kind === "result" ||
    input.kind === "person" ||
    input.urgent === true
  )
    return false;
  // A second look waits out a meeting unless it corrects something they act on soon (SLK9).
  if (input.kind === "second_look") return input.soon !== true;
  return !input.askedForThisTime;
}
