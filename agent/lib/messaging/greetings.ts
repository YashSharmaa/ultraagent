/**
 * Who hears a greeting from the sets and who hears today's plain line (the persona round, R2 and
 * R5; decisions PSB1 to PSB8). A line from the sets goes only where every one of these is known to
 * hold, and anything unknown gives the plain line, as the fail-closed rule asks:
 *
 * - the market has `characterVoice` on, the persona is on (not New York's no-persona mode while
 *   age is unverified), and no child regime is on it above `internal` (PSA2's list, shared here);
 * - no warmth hold: a week after grave news or a referral, the plain line (EQ19);
 * - simple mode is off, as for the character itself (CR6);
 * - their dial is not `plain`: "less jokes" keeps the plain line until they say otherwise or it is
 *   forgotten (R5).
 *
 * The words are in `core/turn/greetings.ts` and `copy.greetings`; this reads the person.
 */
import { greetingSettings } from "@config/settings";
import { ageModeNow } from "@core/compliance/blocks";
import { ownEntry } from "@core/control-plane/decide";
import { foundersOnly } from "@core/control-plane/everything";
import { isFounderAccount } from "@agent/lib/founders";
import type { ControlPlane } from "@core/control-plane/types";
import { dialOf } from "@core/memory/learned";
import { fillName } from "@core/turn/entry";
import {
  dayPartOf,
  greetingOfKey,
  greetingSuffix,
  recentGreetingsIn,
  pickGreeting,
} from "@core/turn/greetings";
import type { DayPart, GreetingPart } from "@core/turn/greetings";
import { db } from "@db";
import { careSettingsOf } from "@db/services/circles";
import { memoryDayOf, memoryOfPerson } from "@db/services/memory-page";
import { recentTranscript } from "@db/services/messaging";
import { keysSentUnder } from "@db/services/proactive";
import { latestDirectConversationOf } from "@db/services/proactive-help";
import { warmthHeldFor } from "@db/services/warmth-hold";
import { accessScopeForUser } from "@shared/identity/access-scope";

/**
 * Child and companion regimes (persona plan section 5, map section 8): above `internal`, where only
 * the founders are served, a market under any of these never gets the character, whatever its
 * switch says (decision PSA2). One list for the role text and the greetings.
 */
export const childRegimes: ReadonlySet<string> = new Set([
  "us-guard-act",
  "us-ct-sb5",
  "us-me-ld1727",
  "us-ri-s2195",
  "us-co-hb1263",
  "uk-osa",
  "ae-child-digital-safety",
  "au-childrens-online-privacy-code",
  "cn-genai-measures",
]);

/**
 * Whether a market may hear the character at all, and whether only a founder may there: a child
 * regime holds for everyone else, a closed-beta tester at `internal` included (CBT2).
 */
function characterMarket(
  market: ControlPlane["markets"][string] | undefined,
  now: number
): "yes" | "no" | "founders" {
  if (market === undefined) return "no";
  if (ownEntry(market.features, "characterVoice") !== true) return "no";
  if (ageModeNow(market, now) !== "full") return "no";
  if (!market.regimes.some((regime) => childRegimes.has(regime))) return "yes";
  return foundersOnly(market.status, true) ? "founders" : "no";
}

/** A read that takes too long counts as the answer that holds back: the plain line. */
function inTime<T>(read: Promise<T>, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(otherwise);
    }, greetingSettings.readLimitMs);
  });
  return Promise.race([read.catch(() => otherwise), late]).finally(() => {
    clearTimeout(timer);
  });
}

/** Whether their dial is set plain, from what is remembered about them. A failed read is plain. */
async function plainDialFor(userId: string, now: number) {
  const scope = accessScopeForUser(`better-auth:${userId}`);
  const today = await memoryDayOf(db, scope, now);
  const entries = await memoryOfPerson(db, scope, today);
  return dialOf(entries.map(({ text }) => text)) === "plain";
}

/**
 * `plainDialFor` within the greetings' read limit, for the role text (PSB6, PSV2): a read that is
 * late or fails is plain, so a slow memory read never holds a turn up and never adds the character.
 */
export function plainDialInTime(userId: string, now: number) {
  return inTime(plainDialFor(userId, now), true);
}

/** Whether this person hears a line from the sets now. Every read that fails says no. */
async function characterGreetingFor(input: {
  readonly plane: ControlPlane;
  readonly market: string;
  readonly userId: string;
  readonly now: number;
}) {
  const here = characterMarket(
    ownEntry(input.plane.markets, input.market),
    input.now
  );
  if (here === "no") return false;
  if (
    here === "founders" &&
    !(await inTime(isFounderAccount(input.userId), false))
  ) {
    return false;
  }
  const [hold, simple, plain] = await Promise.all([
    inTime(
      warmthHeldFor(db, { userId: input.userId, now: input.now }).then(
        ({ held }) => held
      ),
      true
    ),
    inTime(
      careSettingsOf(db, input.userId).then((row) => row?.simpleMode === true),
      true
    ),
    inTime(plainDialFor(input.userId, input.now), true),
  ]);
  return !hold && !simple && !plain;
}

/** The part of their day, in their own zone, or none where no zone is known. */
function dayPartIn(zone: string | null | undefined, now: number) {
  if (!zone) return undefined;
  try {
    const hour = Number(
      new Intl.DateTimeFormat("en-GB", {
        hour: "numeric",
        hourCycle: "h23",
        timeZone: zone,
      }).format(now)
    );
    return Number.isInteger(hour)
      ? dayPartOf(hour, greetingSettings.dayStarts)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The welcome back's own record key, which carries the line's number (PSB3). */
const welcomeBackKeyPrefix = "onboarding:back:";

/**
 * The welcome back after a stop and a start: a line from the set, never the one they heard last,
 * where they may hear one; today's plain line otherwise. Its record key carries the number, so
 * the next one is read from the ledger with no words kept.
 */
export async function welcomeBackWords(input: {
  readonly plane: ControlPlane;
  readonly userId: string;
  readonly market: string;
  readonly zone: string | null | undefined;
  readonly eventId: string;
  /** Their first name, cleaned, where their channel or they gave one. */
  readonly person?: string | undefined;
  /** What they sent, which says what language the line goes out in. */
  readonly words: string;
  readonly now: number;
}): Promise<{
  readonly text: string;
  readonly key: string;
  /** A line from the set, which does not say "AI agent" itself as today's line does. */
  readonly fromSet: boolean;
}> {
  const plain = {
    text: fillName(input.plane, input.plane.copy.onboarding.welcomeBack),
    key: `${welcomeBackKeyPrefix}${input.eventId}${greetingSuffix(undefined)}`,
    fromSet: false,
  };
  const set = input.plane.copy.greetings.welcomeBack;
  if (set.length === 0 || !(await characterGreetingFor(input))) return plain;
  // The last few heard, newest first, so none comes back within a few visits (PSV6).
  const keys = await inTime(
    keysSentUnder(db, {
      userIds: [input.userId],
      prefix: welcomeBackKeyPrefix,
      since: new Date(
        input.now - greetingSettings.lastLookBackDays * 24 * 60 * 60 * 1000
      ),
      most: greetingSettings.leaveOutRecent,
    }),
    []
  );
  const picked = pickGreeting({
    set,
    key: input.eventId,
    recent: keys.flatMap((key) => {
      const index = greetingOfKey(key);
      return index === undefined ? [] : [index];
    }),
    dayPart: dayPartIn(input.zone, input.now),
    person: input.person,
    words: input.words,
  });
  if (picked === undefined) return plain;
  return {
    text: fillName(input.plane, picked.text),
    key: `${welcomeBackKeyPrefix}${input.eventId}${greetingSuffix(picked.index)}`,
    fromSet: true,
  };
}

/**
 * A question from a set said once on the way in (the first welcome's, the thanks for a year): a
 * line where they may hear one, spread by the event, and `plainLine` otherwise. Nobody has heard
 * one before, so there is no last to leave out.
 */
export async function firstGreetingWords(input: {
  readonly plane: ControlPlane;
  readonly part: Extract<GreetingPart, "welcomeAsk" | "ageThanks">;
  readonly plainLine: string;
  readonly userId: string;
  readonly market: string;
  readonly zone: string | null | undefined;
  readonly eventId: string;
  readonly words: string;
  readonly now: number;
}) {
  const plain = fillName(input.plane, input.plainLine);
  const set = input.plane.copy.greetings[input.part];
  if (set.length === 0 || !(await characterGreetingFor(input))) return plain;
  const picked = pickGreeting({
    set,
    key: input.eventId,
    dayPart: dayPartIn(input.zone, input.now),
    words: input.words,
  });
  return picked === undefined ? plain : fillName(input.plane, picked.text);
}

/**
 * The later bare hello's question from its set, said word for word after the model's hello, never
 * the one in our recent replies; undefined where the plain question goes. It rides inside a reply
 * with no key of its own, so the last one is found in what we said.
 */
export async function helloAskWords(input: {
  readonly plane: ControlPlane;
  readonly userId: string;
  readonly market: string;
  readonly zone: string | undefined;
  readonly words: string;
  readonly now: number;
  readonly dayPart?: DayPart | undefined;
}) {
  const set = input.plane.copy.greetings.helloAsk;
  if (set.length === 0 || !(await characterGreetingFor(input))) {
    return undefined;
  }
  const said = await inTime(
    latestDirectConversationOf(db, input.userId).then(async (id) =>
      id === undefined
        ? []
        : (
            await recentTranscript(
              db,
              id,
              greetingSettings.helloLookBackMessages
            )
          )
            .filter(({ direction }) => direction === "out")
            .map(({ body }) => body)
            .toReversed()
    ),
    undefined
  );
  // What we said could not be read, so which one went last is unknown: the plain question.
  if (said === undefined) return undefined;
  const picked = pickGreeting({
    set,
    key: `${input.userId}:${String(input.now)}`,
    recent: recentGreetingsIn(
      set,
      said,
      input.plane.product.name,
      greetingSettings.leaveOutRecent
    ),
    dayPart: input.dayPart ?? dayPartIn(input.zone, input.now),
    words: input.words,
  });
  return picked === undefined ? undefined : fillName(input.plane, picked.text);
}
