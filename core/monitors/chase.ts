/**
 * Chasers (GAP-56, decisions WT5 and WT6): "chase Ana if she doesn't reply about the PO by
 * Thursday 5pm", "chase Neha if she doesn't reply in 3 days". A reply watch with a deadline. It
 * stays silent if they reply, and closes, so the board and the next brief can say why. With no
 * reply by its time it fires once, with a ready draft and [Send] [Edit] [Later], and a time that
 * falls in their night waits for 09:00. Which of the week's sent mail got no reply is worked out
 * here too, in code: a newsletter's address and an "FYI, no need to reply" are left out. Pure.
 */
import type { LlmMessage } from "../ports/llm";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { asUntrustedData } from "../safety/untrusted";
import { fromMatches, shownWords } from "./check";
import type { MailSeen, MonitorJudgement } from "./check";
import type { MonitorState, MonitorTarget } from "./model";

type ReplyTarget = Extract<MonitorTarget, { kind: "reply" }>;

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
/**
 * A chaser that would land in this part of their night waits for the morning. It is sent as asked
 * for, so the market's quiet hours do not hold it (`core/proactive/decide.ts`): this night must
 * start no later than any market's do. 21:00 is the earliest, the US's and Canada's (TCPA,
 * `config/control-plane.ts`); elsewhere a chaser waits from 21:00, the safe side (cold audit 297).
 */
const nightFromHour = 21;
const nightUntilHour = 8;
/** And goes at this hour of it. */
const morningHour = 9;

function partsIn(zone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
  };
}

/** How far ahead of UTC a zone's clock is at that moment, in ms. */
function offsetAt(zone: string, at: number) {
  const local = partsIn(zone, at);
  const asUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute
  );
  return asUtc - Math.floor(at / minuteMs) * minuteMs;
}

/**
 * The moment a wall-clock time is where they are: "2026-11-12T17:00" in Asia/Kolkata. Twice over,
 * so a time on the day a clock changes lands on the side it is on.
 */
export function localInstant(local: string, zone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/u.exec(local);
  if (!match) return undefined;
  const [, year, month, day, hour, minute] = match.map(Number);
  const wall = Date.UTC(
    year ?? 1970,
    (month ?? 1) - 1,
    day ?? 1,
    hour ?? 0,
    minute ?? 0
  );
  const first = wall - offsetAt(zone, wall);
  return wall - offsetAt(zone, first);
}

/** The date it is where they are, YYYY-MM-DD. */
function dayIn(zone: string, at: number) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
}

/** A moment moved out of their night: between 21:00 and 08:00 it becomes the next 09:00. */
export function offNight(at: number, zone: string) {
  const { hour } = partsIn(zone, at);
  if (hour >= nightUntilHour && hour < nightFromHour) return at;
  const day =
    hour >= nightFromHour ? dayIn(zone, at + 12 * hourMs) : dayIn(zone, at);
  return (
    localInstant(`${day}T${String(morningHour).padStart(2, "0")}:00`, zone) ??
    at
  );
}

/**
 * When a chaser fires: at the time they named ("by Thursday 5pm", as a wall-clock time where they
 * are, or a moment with its own offset), or after the quiet period they gave ("in 3 days"), and
 * never in their night. Undefined when neither is given, or the time has already gone by.
 */
export function chaseAt(input: {
  /** "YYYY-MM-DDTHH:MM", with or without an offset. */
  readonly by?: string | undefined;
  readonly afterDays?: number | undefined;
  readonly afterHours?: number | undefined;
  readonly zone: string;
  readonly now: number;
}) {
  let at: number | undefined;
  if (input.by !== undefined) {
    at = /(?:Z|[+-]\d{2}:?\d{2})$/u.test(input.by)
      ? Date.parse(input.by)
      : localInstant(input.by, input.zone);
  } else if (input.afterDays !== undefined || input.afterHours !== undefined) {
    at =
      input.now +
      (input.afterDays ?? 0) * dayMs +
      (input.afterHours ?? 0) * hourMs;
  }
  if (at === undefined || Number.isNaN(at) || at <= input.now) return undefined;
  return offNight(at, input.zone);
}

/** [Later]'s two taps: tomorrow at 09:00 where they are, or three days on, out of the night. */
export function laterAt(input: {
  readonly choice: "tomorrow" | "three_days";
  readonly zone: string;
  readonly now: number;
}) {
  if (input.choice === "three_days") {
    return offNight(input.now + 3 * dayMs, input.zone);
  }
  const tomorrow = dayIn(input.zone, input.now + dayMs);
  return (
    localInstant(
      `${tomorrow}T${String(morningHour).padStart(2, "0")}:00`,
      input.zone
    ) ?? input.now + dayMs
  );
}

/** What a chaser that fired says: who has not replied, about what, since when, and to where. */
export interface ChaseHit {
  readonly kind: "chase";
  readonly from: string;
  readonly about?: string | undefined;
  readonly to?: string | undefined;
  readonly sentAt?: number | undefined;
}

/** Mail seen this far back of `since` still counts, for a clock that is a little out. */
const mailSlackMs = 2 * minuteMs;

/**
 * Whether a chaser's time has come and it has neither fired nor closed: the one check whose answer
 * rests on no reply having come, so a pushed mailbox's poll reads fresh for it (round 7, R7-3)
 * rather than trusting that the last look saw everything.
 */
export function chaseDueNow(
  target: ReplyTarget,
  state: MonitorState,
  now: number
) {
  const chase = state.reply?.chase;
  return (
    target.chase !== undefined &&
    now >= target.chase.at &&
    chase?.firedAt === undefined &&
    chase?.closedBy === undefined
  );
}

/**
 * One check of a chaser. Their reply closes it with no word to anyone, and it says so in its own
 * record. With none by its time it fires; before then it is quiet.
 */
export function judgeChase(input: {
  readonly target: ReplyTarget & {
    readonly chase: NonNullable<ReplyTarget["chase"]>;
  };
  readonly state: MonitorState;
  readonly mail: readonly MailSeen[];
  readonly now: number;
}): MonitorJudgement {
  const { target, mail } = input;
  const since = input.state.reply?.since ?? input.now;
  const seen = input.state.reply?.seen ?? [];
  // A chaser is always from someone (`monitorTargetSchema`); with nobody named, nothing is theirs.
  const chased = target.from;
  const fresh = mail.filter((message) => {
    if (seen.includes(message.id)) return false;
    if (chased === undefined || !fromMatches(message.from, chased)) {
      return false;
    }
    if (target.threadId !== undefined && message.threadId !== target.threadId) {
      return false;
    }
    const at =
      message.date === undefined ? Number.NaN : Date.parse(message.date);
    return Number.isNaN(at) || at >= since - mailSlackMs;
  });
  const reply = {
    since,
    seen: [...fresh.map((message) => message.id), ...seen].slice(0, 50),
    chase: input.state.reply?.chase,
  };
  // It closes with no word to anyone only on a reply it can place: in its own thread, or from the
  // address their mail went to. A name alone does not: the chaser fires as planned, and they see it
  // and can skip it (ON-RECOGNITION, decision FC8).
  const placed = fresh.some(
    (message) =>
      target.threadId !== undefined ||
      (target.chase.to !== undefined &&
        addressIn(message.from) === target.chase.to.toLowerCase())
  );
  if (placed) {
    return {
      outcome: "ended",
      state: {
        ...input.state,
        reply: {
          ...reply,
          chase: { ...reply.chase, closedBy: "replied", closedAt: input.now },
        },
      },
      replyMatch: {
        kind: target.threadId === undefined ? "address" : "thread",
        outcome: "closed",
      },
    };
  }
  const state: MonitorState = { ...input.state, reply };
  // A reply on their words alone, counted as the chaser it kept going (B2X5).
  const replyMatch =
    fresh.length > 0
      ? ({ kind: "words", outcome: "kept" } as const)
      : undefined;
  // It fires once: after that it is theirs to settle, until [Later] sets it again (WT6).
  if (input.now < target.chase.at || reply.chase?.firedAt !== undefined) {
    return { outcome: "quiet", state, replyMatch };
  }
  return {
    outcome: "hit",
    state,
    replyMatch,
    hit: {
      kind: "chase",
      from: shownWords(chased, 60) ?? chased ?? "",
      about: shownWords(target.chase.about, 80),
      to: target.chase.to,
      sentAt: target.chase.sentAt,
    },
  };
}

// The week's sent mail with no reply (W-17) -----------------------------------------------

/** One message of a thread, as a chaser reads it: who, when, and the start of what it said. */
export interface ThreadMessage {
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly date: string | undefined;
  readonly subject: string | undefined;
  readonly messageId?: string | undefined;
  readonly snippet: string;
}

/** An address that no person reads: a list, a robot, a newsletter's. */
const automatedAddress =
  /(?:^|[<\s"])(?:no-?reply|do-?not-?reply|donotreply|newsletters?|news|updates?|notifications?|mailer(?:-daemon)?|bounces?|digest|marketing|list(?:serv)?|alerts?)(?:[+.-][^@\s]*)?@/iu;
/** Words that say an answer is not wanted. */
const noAnswerWanted =
  /\b(?:fyi|no need to (?:reply|respond)|no reply (?:needed|necessary|required)|no response (?:needed|necessary|required)|for your information|just (?:sharing|letting you know)|nothing (?:to do|needed) (?:here|on your end))\b/iu;

/** Whether mail from this address is a person's, not a list's or a robot's, for "replies owed". */
export function fromAPerson(from: string | undefined) {
  return from?.includes("@") === true && !automatedAddress.test(from);
}

/** Whether a mail they sent is one that waits for an answer, read from its address and words. */
export function wantsAnAnswer(message: ThreadMessage) {
  if (automatedAddress.test(message.to ?? "")) {
    return { wants: false, why: "list" as const };
  }
  if (noAnswerWanted.test(`${message.subject ?? ""}\n${message.snippet}`)) {
    return { wants: false, why: "fyi" as const };
  }
  return { wants: true } as const;
}

/** A thread of theirs that has had no answer for long enough to chase. */
interface Unanswered {
  readonly threadId: string;
  readonly to: string;
  readonly toName: string;
  readonly subject: string | undefined;
  readonly sentAt: number;
  readonly messageId?: string | undefined;
}

/** The address in a header such as `"Neha Rao" <neha@northwind.example>`. */
export function addressIn(header: string | undefined) {
  const angled = /<([^<>\s]+@[^<>\s]+)>/u.exec(header ?? "")?.[1];
  const bare = /[^\s<>",;]+@[^\s<>",;]+/u.exec(header ?? "")?.[0];
  return (angled ?? bare)?.toLowerCase();
}

/** The name in such a header, or the address's own first part, made to read as a name. */
export function nameIn(header: string | undefined) {
  const named = /^\s*"?([^"<]+?)"?\s*</u.exec(header ?? "")?.[1]?.trim();
  if (named) return shownWords(named, 60) ?? named;
  const local = (addressIn(header) ?? "").split("@")[0] ?? "";
  return local
    .replaceAll(/[._-]+/gu, " ")
    .trim()
    .replaceAll(/\b\p{Ll}/gu, (letter) => letter.toUpperCase());
}

/**
 * Their sent threads that are still waiting: the last message is theirs, it went at least `quietMs`
 * ago and inside the window, and it waits for an answer. Kept and left out are both counted, by
 * why, so the card can say what it left out (W-17). At most `most`, oldest first.
 */
export function unansweredOf(input: {
  readonly threads: readonly {
    readonly id: string;
    readonly messages: readonly ThreadMessage[];
  }[];
  /** Their own addresses, lower case. */
  readonly mine: ReadonlySet<string>;
  readonly since: number;
  readonly quietMs: number;
  readonly now: number;
  readonly most: number;
}) {
  const kept: Unanswered[] = [];
  const left = { list: 0, fyi: 0, answered: 0 };
  for (const thread of input.threads) {
    const last = thread.messages.at(-1);
    if (!last) continue;
    const fromMe = input.mine.has(addressIn(last.from) ?? "");
    if (!fromMe) {
      left.answered += 1;
      continue;
    }
    const sentAt = Date.parse(last.date ?? "");
    if (Number.isNaN(sentAt) || sentAt < input.since) continue;
    if (input.now - sentAt < input.quietMs) continue;
    const answer = wantsAnAnswer(last);
    if (!answer.wants) {
      left[answer.why] += 1;
      continue;
    }
    const to = addressIn(last.to);
    if (!to || input.mine.has(to)) continue;
    kept.push({
      threadId: thread.id,
      to,
      toName: nameIn(last.to),
      subject: shownWords(last.subject, 120),
      sentAt,
      messageId: last.messageId,
    });
  }
  return {
    kept: kept
      .toSorted((one, other) => one.sentAt - other.sentAt)
      .slice(0, input.most),
    more: Math.max(0, kept.length - input.most),
    left,
  };
}

// The draft (WT6) ------------------------------------------------------------------------

/** How much of their own last mail the drafter reads: enough for its greeting, length and sign-off. */
const theirMailChars = 3000;
const draftMostChars = 1200;

/**
 * The request for a chaser's draft: a fixed instruction, their own last mail in the thread as data,
 * so the draft has their greeting, sign-off and length, and their style note where they have one
 * (7G's, read with their yes). Nothing anyone else wrote is in it, since nobody else has replied.
 */
export function chaserMessages(
  prompts: RegistryView,
  input: {
    readonly toName: string;
    readonly about?: string | undefined;
    readonly subject?: string | undefined;
    readonly theirLast?: string | undefined;
    /** Epoch ms their mail went, said as days since. */
    readonly sentDaysAgo?: number | undefined;
    readonly voice?: string | undefined;
    /**
     * Facts code holds about their side (ae-r1, AE6): their reference for the case, in a checked
     * letters-and-digits shape, and the day they promised an answer by, as a date in words.
     */
    readonly reference?: string | undefined;
    readonly promised?: string | undefined;
  }
): readonly LlmMessage[] {
  const facts = [
    `Who it goes to: ${shownWords(input.toName, 60) ?? "them"}`,
    input.about
      ? `What it is about: ${shownWords(input.about, 80) ?? ""}`
      : undefined,
    input.subject
      ? `Thread: ${shownWords(input.subject, 120) ?? ""}`
      : undefined,
    input.sentDaysAgo === undefined
      ? undefined
      : `Their last mail went ${String(input.sentDaysAgo)} day${input.sentDaysAgo === 1 ? "" : "s"} ago.`,
    input.reference !== undefined &&
    /^[A-Z0-9][A-Z0-9-]{2,23}$/u.test(input.reference)
      ? `Their reference for it: ${input.reference}`
      : undefined,
    input.promised
      ? `They promised an answer by: ${shownWords(input.promised, 60) ?? ""}`
      : undefined,
    input.voice
      ? `How they write, in their own style note:\n${asUntrustedData(input.voice).slice(0, 800)}`
      : undefined,
  ].filter((line) => line !== undefined);
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/chaser"),
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            ...facts,
            input.theirLast
              ? `<their_last_mail>\n${asUntrustedData(input.theirLast).slice(0, theirMailChars)}\n</their_last_mail>`
              : "Their last mail could not be read: keep it to two short lines.",
          ].join("\n\n"),
        },
      ],
    },
  ];
}

/**
 * A draft as it may be shown and sent: one body of text, with any subject line, a code fence or a
 * placeholder taken out, and short. Nothing when what came back is not a mail.
 */
export function cleanDraft(text: string) {
  const body = text
    .replaceAll(/^```[a-z]*\s*|```\s*$/giu, "")
    .replace(/^\s*subject:.*$/imu, "")
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
  if (body.length < 10 || body.length > draftMostChars) return undefined;
  // A placeholder is a draft nobody can send as it is.
  if (/\[(?:name|your name|date|link|company)\]|\{\{|\}\}/iu.test(body)) {
    return undefined;
  }
  return body;
}
