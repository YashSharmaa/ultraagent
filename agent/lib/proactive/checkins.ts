/**
 * Check-ins in the agent (decisions EQ7 and EQ80 to EQ89; the EQ round's plan, section 3.6). A
 * follow-up nobody asked for goes only on a `checkins` yes, and this is where that yes is read
 * across every way of reaching someone, and where their word on it is taken: the narrow stop and
 * "check in again", what a stop of everything also takes back, a cold reply to a follow-up, and
 * their answer to the speak-up question. Each goes on the consent record as a scope, an action, a
 * source and a template, and nowhere else. What anyone said is never kept, not even as a digest.
 *
 * A check-in they asked for ("check in on me after") needs none of this: their ask is its consent,
 * on a reminder's footing, and only a stop of everything stops it.
 */
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import type { InboundMessage } from "@core/ports/channel";
import {
  isCheckinsResume,
  isCheckinsStop,
  stopNamesCheckins,
} from "@core/proactive/words";
import { checkinsAllowed, consentStanding } from "@core/rights/consent";
import type { ConsentSource } from "@core/rights/consent";
import type { RightsCopy } from "@core/rights/copy";
import { fillName } from "@core/turn/entry";
import { speakUpScopes } from "@core/turn/intro";
import type { IntroCopy, IntroReading } from "@core/turn/intro";
import { db } from "@db";
import {
  consentEntriesOf,
  followUpSentSince,
  sentWordsOf,
} from "@db/services/checkins";
import { countEqDay } from "@db/services/eq-counts";
import type { MessagingDatabase } from "@db/services/messaging";
import {
  identitiesOfPerson,
  readConversationForProactive,
} from "@db/services/proactive";
import { consentWordingDigest } from "@db/services/waitlist";
import { sendOwed } from "../messaging/delivery";
import { subjectHash } from "../messaging/subject";
import { logFailure, traceMetric } from "../messaging/trace";
import { noteConsent } from "../rights/desk";

/** How long after a follow-up a 👎 on it, or a cold reply to it, takes check-ins back (3.6). */
export const objectionWindowMs = 24 * 60 * 60 * 1000;

/**
 * The template on a yes in their own words, which a list or the tool read as naming check-ins.
 * Their words are not kept, so this says how the yes was read and nothing of what was said.
 */
const ownWordsTemplate = "checkins.own-words";

/**
 * The template on each founder's yes at `internal`: their request of 2026-11-11, which decision
 * EQ7 quotes ("we need to add more EQ"; "that emotional quotient is extremely necessary").
 */
const foundersRequestTemplate = "decision.EQ7";

function rightsLine(plane: ControlPlane, line: keyof RightsCopy) {
  return fillName(plane, plane.copy.rights[line]);
}

/** Every way of reaching this person, each with its hash, and their word across all of them. */
async function personStanding<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  person: {
    readonly userId: string;
    readonly phoneE164?: string | null | undefined;
  }
) {
  const identities = await identitiesOfPerson(database, {
    userId: person.userId,
    phoneE164: person.phoneE164,
  });
  const hashed = identities.map((identity) => ({
    channel: identity.channel,
    subject: subjectHash(identity.channel, identity.externalId),
  }));
  const entries = await consentEntriesOf(
    database,
    hashed.map(({ subject }) => subject)
  );
  return { hashed, entries, standing: consentStanding(entries) };
}

/**
 * At `internal`, a founder listed in INTERNAL_SUBJECTS with nothing yet on the record about
 * check-ins has their request of 2026-11-11 recorded as their yes, once (EQ7), on the hash the
 * list names. Never anyone else, and never over a word of theirs: a withdrawal, however old, is a
 * record, so nothing here runs again, and nothing is recorded while a stop of everything stands.
 * Two sweeps at once can each write it, which says the same
 * yes twice. When it was recorded, or undefined when it does not apply.
 */
async function recordFoundersRequest(input: {
  readonly hashed: readonly {
    readonly channel: string;
    readonly subject: string;
  }[];
  readonly market: string;
}) {
  const { plane } = await productionComposition.source.effective();
  if (ownEntry(plane.markets, input.market)?.status !== "internal") {
    return undefined;
  }
  const listed = productionComposition.internalSubjects().hashes;
  const founder = input.hashed.find(({ subject }) => listed.has(subject));
  if (!founder) return undefined;
  const at = new Date();
  await noteConsent({
    subject: founder.subject,
    channel: founder.channel,
    market: input.market,
    scope: "checkins",
    action: "given",
    source: "natural_language",
    template: foundersRequestTemplate,
  });
  return at;
}

/**
 * Whether a follow-up nobody asked for may go to this person now (EQ5, EQ7), from their word across
 * every way of reaching them, and since when their yes stands. A stop of everything said before
 * that yes does not outrank it ("check in again" after "stop check-ins"), so whoever decides the
 * send counts the stop against `since`, as it does a reminder's `requestedAt`. A record that cannot
 * be read is a no: nobody misses a line they never expected.
 */
export async function checkinsFor(input: {
  readonly userId: string;
  readonly phoneE164?: string | null | undefined;
  readonly market: string;
}): Promise<{
  readonly allowed: boolean;
  readonly since?: number | undefined;
}> {
  try {
    const { hashed, entries, standing } = await personStanding(db, input);
    let read = standing;
    // Never over a word of theirs: a stop of everything recorded before this round wrote no
    // `checkins` withdrawal beside it, and a yes recorded now would read as newer than it.
    if (
      standing.checkins.state === "none" &&
      standing.proactive.state !== "withdrawn" &&
      standing.ai_processing.state !== "withdrawn"
    ) {
      const granted = await recordFoundersRequest({
        hashed,
        market: input.market,
      });
      if (granted) {
        read = consentStanding([
          ...entries,
          { scope: "checkins", action: "given", at: granted },
        ]);
      }
    }
    const yes = read.checkins;
    return checkinsAllowed(read) && yes.state === "given"
      ? { allowed: true, since: yes.since.getTime() }
      : { allowed: false };
  } catch (cause) {
    logFailure("check-ins read", cause);
    return { allowed: false };
  }
}

/**
 * "no check-ins" and "check in again" (EQ7), before anything that stops everything, with no model:
 * the narrow stop takes only phrases that stopped nothing before, so it never stops less than a
 * phrase did. A way back is taken only from someone whose check-ins were stopped, because "check in
 * again" is also an airline's; from anyone else it goes on to a turn, whose tool asks for words
 * that name them. Whole messages, never forwarded ones. Undefined when this is neither.
 */
export async function passCheckinsWords(input: {
  readonly message: InboundMessage;
  readonly subject: string;
  readonly userId: string;
  readonly phoneE164?: string | null | undefined;
  readonly market: string;
  readonly conversationId: string;
}) {
  const { message, subject, market, conversationId } = input;
  if (message.forwarded === true || message.attachments.length > 0) {
    return undefined;
  }
  const stopping = isCheckinsStop(message.text);
  if (!stopping && !isCheckinsResume(message.text)) return undefined;
  const channel = message.conversation.channel;
  let line: keyof RightsCopy = "withdrewCheckins";
  if (stopping) {
    await noteConsent({
      subject,
      channel,
      market,
      scope: "checkins",
      action: "withdrawn",
      source: "natural_language",
    });
    traceMetric("eq.checkins", 1, { market, outcome: "stop" });
  } else {
    const { standing } = await personStanding(db, input);
    if (standing.checkins.state !== "withdrawn") return undefined;
    await noteConsent({
      subject,
      channel,
      market,
      scope: "checkins",
      action: "given",
      source: "natural_language",
      template: ownWordsTemplate,
    });
    traceMetric("eq.checkins", 1, { market, outcome: "resume" });
    line =
      standing.proactive.state === "withdrawn"
        ? "checkinsAgainRestOff"
        : "checkinsAgain";
  }
  const { plane } = await productionComposition.source.effective();
  const text = rightsLine(plane, line);
  return async () => {
    await sendOwed({
      conversationId,
      conversation: message.conversation,
      market,
      subjectHash: subject,
      key: `checkins-word:${message.eventId}`,
      body: text,
      bubbles: [text],
    });
  };
}

/**
 * Their word on check-ins through the consent tool, said another way than a list reads: a yes only
 * in their own words that name check-ins, which the tool holds before this, and a no in any words,
 * which is the narrow stop said another way.
 */
export async function noteCheckinsWord(input: {
  readonly subject: string;
  readonly channel: string;
  readonly market: string;
  readonly action: "given" | "withdrawn";
  readonly source: ConsentSource;
}) {
  await noteConsent({
    subject: input.subject,
    channel: input.channel,
    market: input.market,
    scope: "checkins",
    action: input.action,
    source: input.source,
    template: input.action === "given" ? ownWordsTemplate : undefined,
  });
  if (input.action === "withdrawn") {
    traceMetric("eq.checkins", 1, { market: input.market, outcome: "stop" });
  }
}

/**
 * A stop of everything takes check-ins with it (EQ7), so "resume reminders" gives back the rest and
 * not them. Call it beside the `proactive` withdrawal, whichever way the stop came: the words a
 * list read, the typed question that read a longer sentence, or the consent tool. Where the words
 * named check-ins ("stop check-ins"), the reply to use in place of the usual stop line, which
 * offers the narrower choice (founder review 6.2); otherwise undefined.
 */
export async function stopCheckinsWithAll(input: {
  readonly subject: string;
  readonly channel: string;
  readonly market: string;
  readonly source: ConsentSource;
  /** Their words, where a list read them, so a stop that named check-ins gets its own reply. */
  readonly text?: string | undefined;
}) {
  await noteConsent({
    subject: input.subject,
    channel: input.channel,
    market: input.market,
    scope: "checkins",
    action: "withdrawn",
    source: input.source,
  });
  if (input.text === undefined || !stopNamesCheckins(input.text)) {
    return undefined;
  }
  const { plane } = await productionComposition.source.effective();
  return rightsLine(plane, "stoppedNamingCheckins");
}

/**
 * A cold reply to a follow-up is a stop (review-safety S16; EQ7): a 👎 on it, or a reply the typed
 * question `objects_to_follow_up` reads at 0.5 or more, within a day of it, takes check-ins back.
 * Nothing happens when no follow-up went in this conversation in the last day, or when check-ins
 * were already taken back since it went, so a 👎 and a reply say it once. Otherwise it is on the
 * record, counted as a day count (`eq.checkins` / `objection`, EQ17), and the fixed line comes
 * back: a reply's turn ends with it; a reaction has no turn, so it goes here, once per follow-up.
 */
export async function objectionStop<
  TQuery extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(
  database: MessagingDatabase<TQuery, TSchema>,
  input: {
    readonly userId: string;
    readonly conversationId: string;
    readonly via: "reaction" | "reply";
    readonly now?: number | undefined;
  }
): Promise<
  | { readonly stopped: false }
  | { readonly stopped: true; readonly line: string }
> {
  const now = input.now ?? Date.now();
  const followUpAt = await followUpSentSince(database, {
    conversationId: input.conversationId,
    since: now - objectionWindowMs,
  });
  if (followUpAt === undefined) return { stopped: false };
  const row = await readConversationForProactive(
    database,
    input.conversationId
  );
  if (!row || row.userId !== input.userId) return { stopped: false };
  const { standing } = await personStanding(database, row);
  const checkins = standing.checkins;
  if (
    checkins.state === "withdrawn" &&
    checkins.since.getTime() >= followUpAt
  ) {
    return { stopped: false };
  }
  const subject = subjectHash(row.channel, row.externalId);
  await noteConsent({
    subject,
    channel: row.channel,
    market: row.market,
    scope: "checkins",
    action: "withdrawn",
    source: input.via === "reaction" ? "reaction" : "natural_language",
  });
  void countEqDay(database, {
    name: "eq.checkins",
    code: "objection",
    market: row.market,
    at: now,
  }).catch((cause: unknown) => {
    logFailure("check-ins objection count", cause);
  });
  const { plane } = await productionComposition.source.effective();
  const line = rightsLine(plane, "objectedCheckins");
  const channel = channelIdSchema.safeParse(row.channel);
  if (input.via === "reaction" && channel.success) {
    await sendOwed({
      conversationId: input.conversationId,
      conversation: {
        channel: channel.data,
        conversationId: row.providerConversationId,
        deliveryHint: row.deliveryHint ?? undefined,
      },
      market: row.market,
      subjectHash: subject,
      key: `checkins-objection:${String(followUpAt)}`,
      body: line,
      bubbles: [line],
    });
  }
  return { stopped: true, line };
}

/**
 * Their answer to the speak-up question, on the consent record (EQ7, gate 4): speaking up, and
 * check-ins where the words they answered named them, each against a digest of those words. The
 * words are read back from what we sent under `askedKey`, so the yes is to what reached them: a
 * yes to the question from before this round is a yes to speaking up alone.
 */
export async function noteSpeakUpAnswer(input: {
  readonly subject: string;
  readonly channel: string;
  readonly market: string;
  readonly conversationId: string;
  /** The key the question went under, which its answer was read against. */
  readonly askedKey: string;
  readonly reading: Extract<IntroReading, { readonly kind: "help" }>;
  readonly copy: IntroCopy;
  readonly source: ConsentSource;
}) {
  const asked = await sentWordsOf(db, {
    conversationId: input.conversationId,
    key: input.askedKey,
  }).catch((cause: unknown) => {
    logFailure("speak-up words", cause);
    return undefined;
  });
  const scopes = speakUpScopes(input.reading, asked, input.copy);
  const template =
    asked === undefined
      ? undefined
      : `intro.help:${consentWordingDigest(asked)}`;
  const said = {
    subject: input.subject,
    channel: input.channel,
    market: input.market,
    source: input.source,
    template,
  };
  await noteConsent({ ...said, scope: "proactive_help", action: scopes.help });
  if (scopes.checkins !== undefined) {
    await noteConsent({ ...said, scope: "checkins", action: scopes.checkins });
  }
  return scopes;
}
