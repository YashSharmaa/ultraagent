/**
 * People messaging's links (PX2, PX8, PX9, PX13; review A6 to A9, A14, A15, A17): the names people
 * are found by, a request to connect by name and its one-tap card, block, mute and Not now, named
 * lists, and "who am I connected to". A link is a circle link with the `messages` scope both ways,
 * live only on both yeses: circles stay the one link between two people.
 *
 * Whoever asks hears the same words whatever is behind a name (D1, A9): nobody, a block, a minor, a
 * market where it is off, a cool-off, or a person who will get the card. The answer comes before
 * any card, the card goes from the sweep, and the ledger row has one shape. Caps protect other
 * people, so they hold at every status, `internal` included (D9).
 */
import { productionComposition } from "@compose/production";
import { foundersOnly } from "@core/control-plane/everything";
import { isFounder } from "@agent/lib/founders";
import { people as settings } from "@config/settings";
import { ageModeNow } from "@core/compliance/blocks";
import type { ButtonRows } from "@core/ports/channel";
import { fillCircle } from "@core/circles/copy";
import { circleKey, shortId } from "@core/circles/keys";
import type { CircleTap } from "@core/circles/keys";
import { calledSchema, careScopes, messagesScope } from "@core/circles/model";
import {
  normalizeAtName,
  safeListName,
  safeName,
  shownAtName,
  suggestAtNames,
} from "@core/circles/names";
import { peopleCopyIn } from "@core/circles/people-copy";
import type { PeopleCopy } from "@core/circles/people-copy";
import { greetingName } from "@core/turn/greeting";
import { fillName } from "@core/turn/entry";
import { promptSeeds } from "@config/prompts/seeds";
import { db } from "@db";
import {
  deleteLink,
  endScope,
  joinCircle,
  linksOf,
  noteCircleLine,
  scopesOfLink,
} from "@db/services/circles";
import {
  answerRequest,
  atNameOf,
  atNamesOfUsers,
  blockedEitherWay,
  blocksOf,
  claimAtName,
  claimLapsedRequests,
  coolingOff,
  createList,
  createRequest,
  dropHeldPairLines,
  endList,
  freeAtNames,
  inviteMember,
  joinList,
  linkByShort,
  listByShort,
  listMembers,
  listMembersIn,
  listNamed,
  listsOf,
  listsOwnedCount,
  liveAtNameByKey,
  markRequestCard,
  memberCount,
  muteList,
  noteNameTry,
  purgeRequests,
  removeBlock,
  removeFromListsBetween,
  removeMember,
  renameList,
  requestBetween,
  requestByShort,
  requestCounts,
  requestsOwingCards,
  requestsWaitingFor,
  retireNamelessRequest,
  setBlock,
  sweepAtNames,
  teamAndGroupNamesOf,
  voidRequestsBetween,
} from "@db/services/people";
import type { CircleRequestRow } from "@db/services/people";
import { callNameOf } from "@db/services/portal";
import {
  personalLinkOwner,
  spendPersonalLink,
} from "@db/services/personal-links";
import { placesCopy } from "@config/copy";
import { featureOn, marketNow } from "../commerce/buyer";
import { auditLater, logFailure, traceMetric } from "../messaging/trace";
import { turnPrompts } from "../registry/turn";
import type { Tapper } from "./invites";
import { chatOf, homeChatOf, languageOf, reachMember, sayIn } from "./reach";
import type { Chat } from "./reach";

const dayMs = 24 * 60 * 60_000;

/** What a link to connect's reply goes under, which its request keeps as its card's (WD19). */
const linkCardPrefix = "people-link:";

/** The key the reply to opening a link to connect goes under, by the message that opened it. */
export function connectLinkReplyKey(eventId: string) {
  return `${linkCardPrefix}${eventId}`;
}

/**
 * What a people tool tells the model once its fixed words went to their chat (PX15): that this was
 * the turn's one message and to add nothing, in the registry's words for this turn, or the seed's
 * where the turn's view cannot be read. It replaced "Add nothing, or one short line at most", which
 * the real model took as leave to add "Sent." or "Tried again." under the tool's own line.
 */
export async function peopleSaidNote(
  turn: { readonly turnKey: string; readonly market: string } | undefined
) {
  const seed = promptSeeds.find((each) => each.id === "note/people.said");
  if (seed === undefined) throw new Error("No seed for note/people.said.");
  if (turn === undefined) return seed.body;
  try {
    return (await turnPrompts(turn)).text("note/people.said").text;
  } catch (cause) {
    logFailure("people note", cause);
    return seed.body;
  }
}

/** The copy as the config has it, and a fill that also names the product. */
export async function peopleCopy(): Promise<{
  readonly copy: PeopleCopy;
  readonly fill: (
    text: string,
    values?: Readonly<Record<string, string>>
  ) => string;
  /** Words nobody's name may hold beside the reserved list: the product's own name. */
  readonly reserved: readonly string[];
}> {
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.people;
  return {
    copy,
    fill: (text, values = {}) => fillName(plane, fillCircle(text, values)),
    reserved: [plane.product.name],
  };
}

/**
 * The people lines in one reader's language (DPT5): the cards, the answers to their buttons and the
 * notices, as the frame already is. A language that can't be read is English.
 */
async function readerCopy(userId: string, conversationId?: string) {
  const { copy } = await peopleCopy();
  // Read from what they last wrote in their own chat, where the line goes.
  const chat =
    conversationId ??
    (await homeChatOf(userId).catch(() => undefined))?.conversationId;
  const language = await languageOf(userId, chat).catch(() => "en" as const);
  return peopleCopyIn(copy, language);
}

/**
 * Whether people messaging is on for these markets: the sender's, and the receiver's when there is
 * one. A pair whose markets differ also needs `peopleCrossMarket` in both (PX11). Read on every
 * request and every send, so a market turned off stops at once.
 */
export function peopleOn(senderMarket: string, receiverMarket?: string) {
  if (!featureOn(senderMarket, "peopleMessaging")) return false;
  if (receiverMarket === undefined) return true;
  if (!featureOn(receiverMarket, "peopleMessaging")) return false;
  return (
    receiverMarket === senderMarket ||
    (featureOn(senderMarket, "peopleCrossMarket") &&
      featureOn(receiverMarket, "peopleCrossMarket"))
  );
}

/**
 * Whether a person may be reached through this at all, by their own chat: not a minor; and an adult
 * on file where their market's age mode asks, or anywhere above `internal` (D13). Unknown is no.
 */
function oldEnough(chat: Chat | undefined, now: number) {
  if (!chat) return false;
  const age = chat.row.ageStatus;
  if (age === "minor") return false;
  if (age === "adult") return true;
  const market = marketNow(chat.market);
  if (!market) return false;
  // An unknown age is read as a founder's own at `internal` only, never a closed-beta tester's (CBT2).
  return (
    foundersOnly(market.status, () => isFounder(chat.subjectHash)) &&
    ageModeNow(market, now) === "full"
  );
}

/**
 * Whether anything of `fromUserId`'s may reach `toUserId` now: no block either way, and no Not-now
 * cool-off of `toUserId`'s against them (A7, A8). Checked for every card, every list line and every
 * held line as it goes. A read that fails is a no.
 */
export async function reachable(input: {
  readonly fromUserId: string;
  readonly toUserId: string;
  readonly now: number;
}) {
  try {
    if (await blockedEitherWay(db, input.fromUserId, input.toUserId)) {
      return false;
    }
    return !(await coolingOff(db, {
      fromUserId: input.fromUserId,
      toUserId: input.toUserId,
      now: input.now,
      notNowMs: settings.requests.notNowDays * dayMs,
      silentAfter: settings.requests.notNowsBeforeSilent,
    }));
  } catch (cause) {
    logFailure("people request", cause);
    return false;
  }
}

/** A name as compared, for labels and lists: case and spacing aside, never its letters. */
function labelKey(text: string) {
  return text.normalize("NFKC").trim().replaceAll(/\s+/gu, " ").toLowerCase();
}

/** A name as typed, as a name would be compared: "@Dhruv" and "dhruv" both "dhruv". */
function nameKeyOf(text: string) {
  return text.trim().replace(/^@/u, "").normalize("NFKC").toLowerCase();
}

/** Whether a link carries both ways of `messages`, live. */
async function messagesBothWays(linkId: string) {
  const scopes = await scopesOfLink(db, linkId);
  const live = scopes.filter(
    (scope) =>
      scope.scope === messagesScope &&
      scope.subjectYesAt !== null &&
      scope.viewerYesAt !== null
  );
  return live.length >= 2;
}

/**
 * A people card or notice that waited (a request or group card held out of quiet hours), read again
 * as it goes (PXY7): both chats still there, the switch on for both markets now, and no block or
 * cool-off between them since. False drops it, and nobody is told.
 */
export async function peopleNoticeStillOwed(line: {
  readonly userId: string;
  readonly aboutUserId: string | null;
}) {
  const to = await homeChatOf(line.userId).catch(() => undefined);
  if (!to) return false;
  if (line.aboutUserId === null) return peopleOn(to.market);
  const about = await homeChatOf(line.aboutUserId).catch(() => undefined);
  if (!about || !peopleOn(about.market, to.market)) return false;
  return reachable({
    fromUserId: line.aboutUserId,
    toUserId: line.userId,
    now: Date.now(),
  });
}

/** Whether people messaging is on now for someone and the person in this chat, both markets read. */
async function bothOn(otherUserId: string, here: Chat) {
  const other = await homeChatOf(otherUserId).catch(() => undefined);
  return other !== undefined && peopleOn(other.market, here.market);
}

/** What one person calls another: their link's label, else the other's own call name, else "Someone". */
async function labelFor(readerUserId: string, otherUserId: string) {
  const link = (await linksOf(db, readerUserId)).find(
    (each) => each.otherUserId === otherUserId
  );
  if (link) return link.called;
  return (await ownName(otherUserId)) ?? "Someone";
}

/** Their own first name, as their home chat's profile has it and a card may show it. */
async function ownName(userId: string) {
  const chat = await homeChatOf(userId).catch(() => undefined);
  if (!chat) return undefined;
  const called = await callNameOf(
    db,
    chat.conversation.channel,
    chat.row.externalId
  ).catch(() => undefined);
  // Read by the handle's rules, and never the product's name (PXY1).
  const { reserved } = await peopleCopy();
  return safeName(greetingName(called), reserved);
}

/** How a reader would name someone in a command: "tell dhruv". */
function sayOf(label: string) {
  return label.replace(/^@/u, "").toLowerCase();
}

// Resolving a name ------------------------------------------------------------------------------

export type Target =
  | {
      readonly kind: "person";
      readonly otherUserId: string;
      readonly called: string;
      readonly linkId: string;
    }
  | {
      readonly kind: "list";
      readonly listId: string;
      readonly name: string;
      readonly owner: boolean;
    }
  /** More than one thing goes by these words: one question with these choices. */
  | { readonly kind: "ask"; readonly choices: readonly string[] }
  /** A request of theirs by these words is unanswered (A9): "hasn't accepted yet". */
  | { readonly kind: "waiting"; readonly shown: string }
  | { readonly kind: "none"; readonly maybe: readonly string[] };

/**
 * Who or what their words mean, among their own: a connection's name exactly, then a list's name
 * exactly, then a label (FC9: only one exact match acts). A list, a team or a channel group, or a
 * person, by the same words is one question. A request still waiting under these words is said so,
 * whether anyone holds the name or not. Nothing outside their own links is ever looked up here.
 */
export async function resolveTarget(
  userId: string,
  words: string,
  market?: string
): Promise<Target> {
  const target = await resolved(userId, words);
  if (market !== undefined) {
    traceMetric("circle.person_resolved", 1, {
      market,
      kind:
        target.kind === "person" || target.kind === "list" ? "exact" : "none",
      outcome:
        target.kind === "person" || target.kind === "list"
          ? "one"
          : target.kind === "ask"
            ? "several"
            : "none",
    });
  }
  return target;
}

async function resolved(userId: string, words: string): Promise<Target> {
  const key = nameKeyOf(words);
  const label = labelKey(words.replace(/^@/u, ""));
  const links = await linksOf(db, userId);
  const names = await atNamesOfUsers(
    db,
    links.map((link) => link.otherUserId)
  );
  const byName = links.filter((link) => names.get(link.otherUserId) === key);
  const [onlyByName] = byName;
  if (byName.length === 1 && onlyByName) {
    return {
      kind: "person",
      otherUserId: onlyByName.otherUserId,
      called: onlyByName.called,
      linkId: onlyByName.link.id,
    };
  }
  const exact = links.filter((link) => labelKey(link.called) === label);
  const list = words.trim().startsWith("@")
    ? undefined
    : await listNamed(db, userId, label);
  const others = list
    ? (await teamAndGroupNamesOf(db, userId)).filter(
        (name) => labelKey(name.name) === label
      )
    : [];
  if (list && (others.length > 0 || exact.length > 0)) {
    return {
      kind: "ask",
      choices: [
        list.list.name,
        ...exact.map((link) => link.called),
        ...others.map((name) => `${name.name} (${name.kind})`),
      ],
    };
  }
  if (list) {
    return {
      kind: "list",
      listId: list.list.id,
      name: list.list.name,
      owner: list.role === "owner",
    };
  }
  const [onlyExact] = exact;
  if (exact.length === 1 && onlyExact) {
    return {
      kind: "person",
      otherUserId: onlyExact.otherUserId,
      called: onlyExact.called,
      linkId: onlyExact.link.id,
    };
  }
  if (exact.length > 1) {
    return { kind: "ask", choices: exact.map((link) => link.called) };
  }
  const holder = await liveAtNameByKey(db, key);
  const waiting = await requestBetween(db, {
    fromUserId: userId,
    nameKey: key,
    toUserId: holder?.userId ?? undefined,
  });
  // A request their link made names nobody to them before an Accept (WD20).
  if (waiting && !madeByLink(waiting)) {
    return { kind: "waiting", shown: waiting.shown };
  }
  const maybe = links
    .filter(
      (link) =>
        labelKey(link.called).startsWith(label) ||
        label.includes(labelKey(link.called))
    )
    .map((link) => link.called);
  return { kind: "none", maybe };
}

// Names -----------------------------------------------------------------------------------------

const nameRules = () => ({
  minChars: settings.names.minChars,
  maxChars: settings.names.maxChars,
});

/**
 * Their name, or a best guess made theirs the first time one is needed (1.1: no question, and they
 * are told how to change it). The guess comes from what they're called; if that is taken, the next
 * free short form.
 */
export async function ensureAtName(
  userId: string,
  now = Date.now()
): Promise<{ readonly name: string; readonly auto: boolean } | undefined> {
  const held = await atNameOf(db, userId);
  if (held) return { name: held.name, auto: false };
  const chat = await homeChatOf(userId).catch(() => undefined);
  const called = chat
    ? await callNameOf(db, chat.conversation.channel, chat.row.externalId)
    : undefined;
  const { reserved } = await peopleCopy();
  const guesses = suggestAtNames(called, nameRules()).flatMap((guess) => {
    const checked = normalizeAtName(guess, nameRules(), reserved);
    return checked.ok ? [checked] : [];
  });
  const free = await freeAtNames(db, guesses);
  /* oxlint-disable eslint/no-await-in-loop -- The first free guess, rarely a second. */
  for (const guess of free.slice(0, 3)) {
    const claimed = await claimAtName(db, {
      userId,
      name: guess.name,
      nameKey: guess.key,
      skeleton: guess.skeleton,
      now,
      changeEveryMs: settings.names.changeEveryDays * dayMs,
      holdMs: settings.names.holdDays * dayMs,
    });
    if (claimed.outcome === "set" || claimed.outcome === "same") {
      auditLater({
        type: "circle.name_set",
        actor: { kind: "system" },
        subject: chat?.subjectHash,
        market: chat?.market,
        reasonCode: "auto",
      });
      traceMetric("people.name", 1, { outcome: "auto" });
      return { name: claimed.row.name, auto: true };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return undefined;
}

export interface Said {
  readonly text: string;
  readonly buttons?: ButtonRows | undefined;
}

/** A name try's answer, counted by its outcome (closed labels, never the name). */
function done(outcome: string, text: string, buttons?: ButtonRows) {
  traceMetric("people.name", 1, { outcome });
  return { outcome, text, buttons };
}

/** A day as their clock says it: "12 Dec". */
function dayShown(at: number, timezone: string | undefined) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: timezone,
    }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
    }).format(at);
  }
}

/**
 * A name they asked for, in so many words or by a tap. At most `triesPerDay` tries a day, so "taken"
 * can't be used to scan names (A6). A refused name never says which word refused it.
 */
export async function setAtName(input: {
  readonly chat: Chat;
  readonly raw: string;
  readonly now: number;
}): Promise<Said & { readonly outcome: string }> {
  const { chat, now } = input;
  const { copy, fill, reserved } = await peopleCopy();
  const channel = chat.conversation.channel;
  const tries = await noteNameTry(db, { userId: chat.userId, now });
  if (tries > settings.names.triesPerDay) {
    return done("refused", copy.nameTooMany);
  }
  const checked = normalizeAtName(input.raw, nameRules(), reserved);
  if (!checked.ok) return done("refused", copy.nameRefused);
  const claimed = await claimAtName(db, {
    userId: chat.userId,
    name: checked.name,
    nameKey: checked.key,
    skeleton: checked.skeleton,
    now,
    changeEveryMs: settings.names.changeEveryDays * dayMs,
    holdMs: settings.names.holdDays * dayMs,
  });
  const handle = shownAtName(checked.name, channel);
  switch (claimed.outcome) {
    case "same":
      return done("set", fill(copy.nameSame, { handle }));
    case "set":
      auditLater({
        type: "circle.name_set",
        actor: { kind: "user" },
        subject: chat.subjectHash,
        market: chat.market,
        channel,
        reasonCode: claimed.back ? "back" : "set",
      });
      return done("set", fill(copy.nameSet, { handle }));
    case "too_soon":
      return done(
        "too_soon",
        fill(copy.nameTooSoon, { date: dayShown(claimed.until, chat.timezone) })
      );
    case "too_close":
      return done("too_close", copy.nameTooClose);
    default: {
      const called = await callNameOf(db, channel, chat.row.externalId).catch(
        () => undefined
      );
      const rest = (called ?? "").trim().split(/\s+/u).slice(1).join(" ");
      const guesses = suggestAtNames(`${checked.key} ${rest}`, nameRules())
        .slice(1)
        .flatMap((guess) => {
          const each = normalizeAtName(guess, nameRules(), reserved);
          return each.ok ? [each] : [];
        });
      const [free] = await freeAtNames(db, guesses.slice(0, 40));
      if (!free) {
        return done("taken", fill(copy.nameTakenNoGuess, { handle }));
      }
      const offered = shownAtName(free.name, channel);
      return done("taken", fill(copy.nameTaken, { handle, free: offered }), [
        [
          {
            kind: "callback",
            label: fill(copy.buttons.take, { handle: offered }),
            value: circleKey({ kind: "name_take", name: free.name }),
          },
        ],
      ]);
    }
  }
}

// Requests --------------------------------------------------------------------------------------

/** The words a request answers with, whatever is behind the name (D1). */
async function requestSentWords(input: {
  readonly copy: PeopleCopy;
  readonly fill: (
    text: string,
    values?: Readonly<Record<string, string>>
  ) => string;
  readonly who: string;
  readonly userId: string;
  readonly channel: string;
  readonly now: number;
}) {
  const sent = input.fill(input.copy.requestSent, { who: input.who });
  const mine = await ensureAtName(input.userId, input.now);
  return mine?.auto === true
    ? `${sent} ${input.fill(input.copy.nameAuto, {
        handle: shownAtName(mine.name, input.channel),
      })}`
    : sent;
}

export type RequestOutcome =
  | "sent"
  | "already"
  | "not_found"
  | "capped"
  | "self"
  | "not_here";

/**
 * Whether one more request may go from them today, and while too many are open: a hard cap at every
 * status (D9). A list's card to someone not yet connected counts too (A7).
 */
async function underRequestCaps(userId: string, now: number) {
  const counts = await requestCounts(db, userId, now);
  return (
    counts.today < settings.requests.perDay &&
    counts.open < settings.requests.open
  );
}

/**
 * Whether a card may go to them for this request: someone holds the name, neither has blocked the
 * other, they are not in a cool-off with the sender, the feature is on in both markets (and across
 * them), both are old enough, and the receiver has room. Every check runs every time, so the
 * answer takes as long whoever is behind the name; the sender never learns which failed.
 */
async function cardOwed(input: {
  readonly fromChat: Chat;
  readonly toUserId: string | undefined;
  readonly now: number;
}) {
  const to =
    input.toUserId === undefined
      ? undefined
      : await homeChatOf(input.toUserId).catch(() => undefined);
  const checks = await Promise.all([
    input.toUserId === undefined
      ? Promise.resolve(false)
      : reachable({
          fromUserId: input.fromChat.userId,
          toUserId: input.toUserId,
          now: input.now,
        }),
    input.toUserId === undefined
      ? Promise.resolve(0)
      : linksOf(db, input.toUserId).then((links) => links.length),
  ]);
  const [mayReach, theirLinks] = checks;
  return (
    to !== undefined &&
    mayReach &&
    theirLinks < settings.connections &&
    peopleOn(input.fromChat.market, to.market) &&
    oldEnough(input.fromChat, input.now) &&
    oldEnough(to, input.now)
  );
}

/**
 * A request to connect, by name ("@dhruv") or by the label of someone already in their circle
 * ("Dhruv"), made from their own chat. The sender hears "I've asked" for any name, held or not; a
 * card goes later, from the sweep, only where one is owed. A name already waiting is not asked
 * twice and not counted twice.
 */
export async function requestPerson(input: {
  readonly chat: Chat;
  readonly words: string;
  readonly listId?: string | undefined;
  readonly listName?: string | undefined;
  readonly now: number;
}): Promise<Said & { readonly outcome: RequestOutcome }> {
  const { chat, now } = input;
  const { copy, fill } = await peopleCopy();
  const channel = chat.conversation.channel;
  const typed = input.words.trim();
  const byName = typed.startsWith("@");
  const key = nameKeyOf(typed);
  const mine = await atNameOf(db, chat.userId);
  if (byName && mine?.nameKey === key) {
    return { outcome: "self", text: copy.requestSelf };
  }
  // By label: only someone already in their circle (1.2); nobody is searched for by name.
  const links = await linksOf(db, chat.userId);
  const names = await atNamesOfUsers(
    db,
    links.map((link) => link.otherUserId)
  );
  const known = links.filter((link) =>
    byName
      ? names.get(link.otherUserId) === key
      : labelKey(link.called) === labelKey(typed) ||
        names.get(link.otherUserId) === key
  );
  const [link] = known;
  if (!byName && known.length !== 1) {
    // Without an "@", only someone in their circle: the same answer for every other word.
    const own = await ensureAtName(chat.userId, now);
    return {
      outcome: "not_found",
      text: fill(
        own?.auto === true ? copy.requestNotFoundNew : copy.requestNotFound,
        {
          who: typed,
          handle: own === undefined ? "" : shownAtName(own.name, channel),
        }
      ),
    };
  }
  if (
    link &&
    input.listId === undefined &&
    (await messagesBothWays(link.link.id))
  ) {
    return {
      outcome: "already",
      text: fill(copy.requestAlready, { who: link.called }),
    };
  }
  const holder = link
    ? { userId: link.otherUserId }
    : await liveAtNameByKey(db, key);
  const toUserId = holder?.userId ?? undefined;
  const shown = link ? link.called : shownAtName(key, channel);
  const waiting = await requestBetween(db, {
    fromUserId: chat.userId,
    toUserId,
    nameKey: link ? undefined : key,
    listId: input.listId,
  });
  // Asked afresh for a name that someone holds now, a row kept from when nobody held it is set
  // aside and a real request goes to the holder (PX17): it was never theirs to see, and matching it
  // made nothing new, so the holder never heard. Still held by nobody, nothing changes (D1). The
  // caps are read for every nameless row, held or not, and past one the row stands as it was and
  // the words are the same: "capped" only where the name is held now would say it is (PX17).
  const nameless = waiting?.toUserId === null;
  const roomForMore =
    !nameless ||
    ((await underRequestCaps(chat.userId, now)) &&
      (await linksOf(db, chat.userId)).length < settings.connections);
  const stale = nameless && toUserId !== undefined && roomForMore;
  if (stale) {
    await retireNamelessRequest(db, {
      id: waiting.id,
      fromUserId: chat.userId,
      now,
    });
  }
  const standing = stale
    ? await requestBetween(db, {
        fromUserId: chat.userId,
        toUserId,
        listId: input.listId,
      })
    : waiting;
  if (standing) {
    return {
      outcome: "sent",
      text: await requestSentWords({
        copy,
        fill,
        who: shown,
        userId: chat.userId,
        channel,
        now,
      }),
    };
  }
  if (
    !(await underRequestCaps(chat.userId, now)) ||
    (await linksOf(db, chat.userId)).length >= settings.connections
  ) {
    traceMetric("people.request", 1, { outcome: "capped" });
    return { outcome: "capped", text: copy.requestCapped };
  }
  const owed = await cardOwed({ fromChat: chat, toUserId, now });
  const row = await createRequest(db, {
    fromUserId: chat.userId,
    toUserId,
    nameKey: link ? undefined : key,
    shown,
    listId: input.listId,
    cardKey: owed ? undefined : "-",
    now,
    lapseMs: settings.requests.lapseDays * dayMs,
  });
  // Asking them ends any cool-off of theirs against the other person (A8).
  if (toUserId !== undefined) {
    await removeBlock(db, {
      userId: chat.userId,
      otherUserId: toUserId,
      kind: "not_now",
    });
  }
  auditLater({
    type: "circle.request_sent",
    actor: { kind: "user" },
    subject: chat.subjectHash,
    market: chat.market,
    channel,
    target: { kind: "circle_request", id: row.id },
    reasonCode: "sent",
  });
  traceMetric("people.request", 1, { outcome: owed ? "sent" : "uniform" });
  return {
    outcome: "sent",
    text: await requestSentWords({
      copy,
      fill,
      who: shown,
      userId: chat.userId,
      channel,
      now,
    }),
  };
}

/** The card for one request, in the receiver's language, with its three answers. */
async function requestCard(row: CircleRequestRow, to: Chat) {
  const { copy, fill } = await peopleCopy();
  const language = await languageOf(to.userId, to.conversationId);
  const read = peopleCopyIn(copy, language);
  const from = await labelFor(to.userId, row.fromUserId);
  const theirName = await atNameOf(db, row.fromUserId);
  const handle =
    theirName === undefined
      ? ""
      : shownAtName(theirName.name, to.conversation.channel);
  const list =
    row.listId === null
      ? undefined
      : await listByShort(db, shortId(row.listId));
  const linked = (await linksOf(db, to.userId)).some(
    (link) => link.otherUserId === row.fromUserId
  );
  const text = list
    ? fill(read.requestCardList, { from, handle, list: list.name })
    : linked
      ? fill(read.requestCardScope, { from })
      : fill(read.requestCard, { from, handle });
  const buttons: ButtonRows = [
    [
      {
        kind: "callback",
        label: read.buttons.accept,
        value: circleKey({ kind: "req_yes", id: row.id }),
      },
      {
        kind: "callback",
        label: read.buttons.notNow,
        value: circleKey({ kind: "req_no", id: row.id }),
      },
      {
        kind: "callback",
        label: read.buttons.block,
        value: circleKey({ kind: "req_block", id: row.id }),
      },
    ],
  ];
  return { text, buttons };
}

/**
 * The cards the sweep owes: each checked again as it goes (a block, a cool-off, a market turned off,
 * an age read since), claimed once, then sent through the receiver's own gate, which holds it out of
 * their quiet hours. A request no card is owed for stays open and lapses like any other.
 */
async function sendRequestCards(now: number) {
  const owing = await requestsOwingCards(db);
  /* oxlint-disable eslint/no-await-in-loop -- A few a minute at most, each its own send. */
  for (const row of owing) {
    try {
      const fromChat = await homeChatOf(row.fromUserId);
      const to =
        row.toUserId === null ? undefined : await homeChatOf(row.toUserId);
      const key = `pq:${row.id}`;
      if (
        !fromChat ||
        !to ||
        !(await cardOwed({ fromChat, toUserId: to.userId, now }))
      ) {
        await markRequestCard(db, row.id, "-");
        continue;
      }
      if (!(await markRequestCard(db, row.id, key))) continue;
      const card = await requestCard(row, to);
      await reachMember({
        userId: to.userId,
        key,
        text: card.text,
        buttons: card.buttons,
        about: row.fromUserId,
        now,
      });
    } catch (cause) {
      logFailure("people request", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * Each request past its time, told once to whoever asked, in the same words for every answer: no
 * answer, Not now and Block read alike (D1). A request a link to connect made is told nothing: its
 * owner never asked that person, and their name was never theirs to hear (WD20).
 */
async function tellLapsed(now: number) {
  const { fill } = await peopleCopy();
  const lapsed = await claimLapsedRequests(db, now);
  /* oxlint-disable eslint/no-await-in-loop -- A few a minute at most, each its own send. */
  for (const row of lapsed) {
    if (madeByLink(row)) {
      traceMetric("people.request", 1, { outcome: "lapsed" });
      continue;
    }
    const read = await readerCopy(row.fromUserId);
    await reachMember({
      userId: row.fromUserId,
      key: `pz:${row.id}`,
      text: fill(read.requestLapsed, { who: row.shown }),
      now,
    }).catch((cause: unknown) => {
      logFailure("people request", cause);
    });
    traceMetric("people.request", 1, { outcome: "lapsed" });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * The minute sweep's share: owed cards, lapsed requests told and then gone, the names of people
 * erased started into their hold, and names past their hold freed for anyone.
 */
export async function sweepPeople(now = Date.now()) {
  try {
    await sendRequestCards(now);
    await tellLapsed(now);
    await purgeRequests(db, now);
    await sweepAtNames(db, now, settings.names.holdDays * dayMs);
  } catch (cause) {
    logFailure("people request", cause);
  }
}

// Answering a card ------------------------------------------------------------------------------

type ChoiceTap<TKind extends CircleTap["kind"]> = Extract<
  CircleTap,
  { readonly kind: TKind }
>;

/**
 * The receiver's answer to a request card, only from the receiver: anyone else's tap moves nothing
 * (it is matched to the row, never read from the key), and a repeated tap finds it answered.
 */
export async function tapRequest(input: {
  readonly tap: ChoiceTap<"req_yes" | "req_no" | "req_block">;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, tapper, now } = input;
  const row = await requestByShort(db, tap.id);
  if (!row || row.toUserId !== tapper.userId) return;
  const here = await chatOf(tapper.conversationId);
  if (!here || here.userId !== tapper.userId) return;
  // A yes only where people messaging is on for both of them now (PXY6): a card that reached them
  // before their market, or the asker's, turned it off links nobody. Not now and Block still act.
  if (tap.kind === "req_yes" && !(await bothOn(row.fromUserId, here))) return;
  const { fill } = await peopleCopy();
  const state =
    tap.kind === "req_yes"
      ? "accepted"
      : tap.kind === "req_no"
        ? "not_now"
        : "blocked";
  const answered = await answerRequest(db, {
    id: row.id,
    toUserId: tapper.userId,
    state,
    now,
  });
  if (!answered) return;
  const from = await labelFor(tapper.userId, row.fromUserId);
  auditLater({
    type: "circle.request_answered",
    actor: { kind: "user" },
    subject: tapper.subjectHash,
    market: tapper.market,
    target: { kind: "circle_request", id: row.id },
    reasonCode: state,
  });
  traceMetric("people.request", 1, { outcome: state });
  if (state === "not_now") {
    await setBlock(db, {
      userId: tapper.userId,
      otherUserId: row.fromUserId,
      kind: "not_now",
      now,
    });
    await sayIn(
      here,
      `people-not-now:${row.id}`,
      fill((await readerCopy(here.userId, here.conversationId)).requestNotNow, {
        from,
      })
    );
    return;
  }
  if (state === "blocked") {
    const blocked = await blockPerson({
      chat: here,
      otherUserId: row.fromUserId,
      who: from,
      now,
    });
    await sayIn(here, `people-block:${row.id}`, blocked.text, {
      buttons: blocked.buttons,
    });
    return;
  }
  if (
    !(await reachable({
      fromUserId: row.fromUserId,
      toUserId: tapper.userId,
      now,
    }))
  ) {
    return;
  }
  await connect({ row, accepter: here, now });
}

/**
 * Both yeses made into one link: the existing pair's, or a new one, with `messages` live both ways.
 * The one who asked by name sees the accepter by that name until they rename them (A17); the
 * accepter sees the asker's own first name. A list's combined card also joins the list.
 */
async function connect(input: {
  readonly row: CircleRequestRow;
  readonly accepter: Chat;
  readonly now: number;
}) {
  const { row, accepter, now } = input;
  const { fill } = await peopleCopy();
  const askerName =
    (await ownName(row.fromUserId)) ??
    (await atNameOf(db, row.fromUserId))?.name ??
    "Someone";
  const existing = (await linksOf(db, accepter.userId)).find(
    (link) => link.otherUserId === row.fromUserId
  );
  const link = await joinCircle(db, {
    inviterUserId: row.fromUserId,
    joinerUserId: accepter.userId,
    // A request a link made kept no name: the accepter's own first name, read now (WD20).
    inviterCallsJoiner: madeByLink(row)
      ? ((await ownName(accepter.userId)) ?? "Someone")
      : row.shown,
    joinerCallsInviter: askerName,
    relation: existing?.link.relation ?? "friend",
    grants: [
      {
        scope: messagesScope,
        subjectUserId: row.fromUserId,
        viewerUserId: accepter.userId,
      },
      {
        scope: messagesScope,
        subjectUserId: accepter.userId,
        viewerUserId: row.fromUserId,
      },
    ],
    inviterYesAt: row.createdAt.getTime(),
    joinerYesAt: now,
    now,
  });
  await voidRequestsBetween(db, row.fromUserId, accepter.userId, now);
  await removeBlock(db, {
    userId: accepter.userId,
    otherUserId: row.fromUserId,
    kind: "not_now",
  });
  auditLater({
    type: "circle.scope_granted",
    actor: { kind: "user" },
    subject: accepter.subjectHash,
    market: accepter.market,
    target: { kind: "circle_link", id: link.id },
    reasonCode: messagesScope,
  });
  const theirLabel =
    existing?.calledBy ??
    (link.aUserId === row.fromUserId ? link.aCallsB : link.bCallsA);
  const myLabel =
    existing?.called ??
    (link.aUserId === accepter.userId ? link.aCallsB : link.bCallsA);
  let joined: string | undefined;
  if (row.listId !== null) {
    const list = await listByShort(db, shortId(row.listId));
    if (
      list &&
      (await inviteMember(db, {
        listId: list.id,
        memberUserId: accepter.userId,
        cap: settings.lists.members,
        now,
      }))
    ) {
      if (
        await joinList(db, {
          listId: list.id,
          memberUserId: accepter.userId,
          now,
        })
      ) {
        joined = list.name;
        await announceJoin({
          listId: list.id,
          joinerUserId: accepter.userId,
          now,
        });
      }
    }
  }
  const mine = await readerCopy(accepter.userId, accepter.conversationId);
  await sayIn(
    accepter,
    `people-accept:${row.id}`,
    [
      fill(mine.requestAccepted, { from: myLabel, say: sayOf(myLabel) }),
      joined === undefined
        ? undefined
        : fill(mine.listJoinedSelf, { list: joined }),
    ]
      .filter((each) => each !== undefined)
      .join("\n")
  );
  await reachMember({
    userId: row.fromUserId,
    key: `pa:${row.id}`,
    text: fill((await readerCopy(row.fromUserId)).requestAcceptedSender, {
      who: theirLabel,
      say: sayOf(theirLabel),
    }),
    about: accepter.userId,
    now,
  });
}

// Block, mute, remove ---------------------------------------------------------------------------

/**
 * A block, silent to the one blocked (3.6): the link goes with every scope on it, open requests
 * either way are voided, each is out of the other's lists, and held lines either way are dropped
 * (A11). It outlives the link as its own row. On a link that also looks after them (care
 * reminders, escalation, scam alerts), it asks once first, with [Just mute] beside it (A14).
 */
async function blockPerson(input: {
  readonly chat: Chat;
  readonly otherUserId: string;
  readonly who: string;
  readonly confirmed?: boolean | undefined;
  readonly now: number;
}): Promise<Said & { readonly outcome: "blocked" | "asked" }> {
  const { chat, otherUserId, now } = input;
  const { copy, fill } = await peopleCopy();
  const link = (await linksOf(db, chat.userId)).find(
    (each) => each.otherUserId === otherUserId
  );
  if (link && input.confirmed !== true) {
    const scopes = await scopesOfLink(db, link.link.id);
    const cares = scopes.some((scope) =>
      careScopes.some((care) => care === scope.scope)
    );
    if (cares) {
      return {
        outcome: "asked",
        text: fill(copy.blockAsk, { who: input.who }),
        buttons: [
          [
            {
              kind: "callback",
              label: copy.buttons.blockAnyway,
              value: circleKey({ kind: "block_yes", id: link.link.id }),
            },
            {
              kind: "callback",
              label: copy.buttons.justMute,
              value: circleKey({ kind: "block_mute", id: link.link.id }),
            },
          ],
        ],
      };
    }
  }
  await setBlock(db, { userId: chat.userId, otherUserId, kind: "block", now });
  await voidRequestsBetween(db, chat.userId, otherUserId, now);
  await removeFromListsBetween(db, chat.userId, otherUserId);
  await dropHeldPairLines(db, chat.userId, otherUserId);
  if (link) await deleteLink(db, { id: link.link.id, byUserId: chat.userId });
  auditLater({
    type: "circle.blocked",
    actor: { kind: "user" },
    subject: chat.subjectHash,
    market: chat.market,
    reasonCode: "block",
  });
  traceMetric("people.request", 1, { outcome: "blocked" });
  return {
    outcome: "blocked",
    text: fill(copy.blocked, { who: input.who, say: sayOf(input.who) }),
  };
}

/** "Block anyway?" answered: the block, or a mute in its place. Only one of the pair can. */
export async function tapBlockChoice(input: {
  readonly tap: ChoiceTap<"block_yes" | "block_mute">;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, tapper, now } = input;
  const link = await linkByShort(db, tap.id);
  if (
    !link ||
    (link.aUserId !== tapper.userId && link.bUserId !== tapper.userId)
  ) {
    return;
  }
  const here = await chatOf(tapper.conversationId);
  if (!here || here.userId !== tapper.userId) return;
  const mine = link.aUserId === tapper.userId;
  const otherUserId = mine ? link.bUserId : link.aUserId;
  const who = mine ? link.aCallsB : link.bCallsA;
  const said =
    tap.kind === "block_yes"
      ? await blockPerson({
          chat: here,
          otherUserId,
          who,
          confirmed: true,
          now,
        })
      : await mutePerson({ chat: here, otherUserId, who, muted: true, now });
  await sayIn(
    here,
    `people-block-choice:${shortId(link.id)}:${tap.kind}`,
    said.text
  );
}

/** A mute changes delivery only (3.3): their lines come in quietly, or wait where an app can't. */
async function mutePerson(input: {
  readonly chat: Chat;
  readonly otherUserId: string;
  readonly who: string;
  readonly muted: boolean;
  readonly now: number;
}): Promise<Said> {
  const { copy, fill } = await peopleCopy();
  if (input.muted) {
    await setBlock(db, {
      userId: input.chat.userId,
      otherUserId: input.otherUserId,
      kind: "mute",
      now: input.now,
    });
  } else {
    await removeBlock(db, {
      userId: input.chat.userId,
      otherUserId: input.otherUserId,
      kind: "mute",
    });
  }
  const silent = input.chat.conversation.channel === "telegram";
  return {
    text: fill(
      input.muted ? (silent ? copy.muted : copy.mutedNoSilent) : copy.unmuted,
      { who: input.who }
    ),
  };
}

/**
 * Whom their words mean among the people they blocked: their name, or their own first name. For
 * "unblock dhruv", once the link is gone.
 */
async function blockedNamed(userId: string, words: string) {
  const blocks = (await blocksOf(db, userId)).filter(
    (row) => row.kind === "block"
  );
  const names = await atNamesOfUsers(
    db,
    blocks.map((row) => row.otherUserId)
  );
  const key = nameKeyOf(words);
  const matches = await Promise.all(
    blocks.map(async (row) => {
      const own = await ownName(row.otherUserId);
      return names.get(row.otherUserId) === key ||
        (own !== undefined && labelKey(own) === labelKey(words))
        ? row.otherUserId
        : undefined;
    })
  );
  const found = matches.filter((each) => each !== undefined);
  return found.length === 1 ? found[0] : undefined;
}

export type ChangeAction = "block" | "unblock" | "mute" | "unmute" | "remove";

/** Block, unblock, mute, unmute or remove someone, or mute a list, from their own chat. */
export async function changePerson(input: {
  readonly chat: Chat;
  readonly words: string;
  readonly action: ChangeAction;
  readonly now: number;
}): Promise<Said & { readonly done: boolean; readonly note?: string }> {
  const { chat, action, now } = input;
  const { copy, fill } = await peopleCopy();
  if (action === "unblock") {
    const other = await blockedNamed(chat.userId, input.words);
    if (other === undefined) {
      return { done: false, text: "", note: "nobody" };
    }
    await removeBlock(db, {
      userId: chat.userId,
      otherUserId: other,
      kind: "block",
    });
    return {
      done: true,
      text: fill(copy.unblocked, { who: input.words.replace(/^@/u, "") }),
    };
  }
  const target = await resolveTarget(chat.userId, input.words, chat.market);
  if (target.kind === "list" && (action === "mute" || action === "unmute")) {
    await muteList(db, {
      listId: target.listId,
      memberUserId: chat.userId,
      muted: action === "mute",
      now,
    });
    const silent = chat.conversation.channel === "telegram";
    return {
      done: true,
      text: fill(
        action === "unmute"
          ? copy.unmuted
          : silent
            ? copy.muted
            : copy.mutedNoSilent,
        { who: target.name }
      ),
    };
  }
  let person =
    target.kind === "person"
      ? { otherUserId: target.otherUserId, who: target.called }
      : undefined;
  if (!person && action === "block") {
    // Someone who asked them but isn't linked can be blocked by their name.
    const holder = await liveAtNameByKey(db, nameKeyOf(input.words));
    if (holder?.userId) {
      person = { otherUserId: holder.userId, who: input.words.trim() };
    }
  }
  if (!person) {
    return {
      done: false,
      text: "",
      note:
        target.kind === "ask" ? `ask:${target.choices.join("|")}` : "nobody",
    };
  }
  switch (action) {
    case "block": {
      const said = await blockPerson({ chat, ...person, now });
      return { done: said.outcome === "blocked", ...said };
    }
    case "mute":
    case "unmute":
      return {
        done: true,
        ...(await mutePerson({
          chat,
          ...person,
          muted: action === "mute",
          now,
        })),
      };
    default: {
      const link = (await linksOf(db, chat.userId)).find(
        (each) => each.otherUserId === person.otherUserId
      );
      if (!link) return { done: false, text: "", note: "nobody" };
      const scopes = await scopesOfLink(db, link.link.id);
      /* oxlint-disable eslint/no-await-in-loop -- Two scopes at most. */
      for (const scope of scopes.filter(
        (each) => each.scope === messagesScope
      )) {
        await endScope(db, { id: scope.id, byUserId: chat.userId });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      if (scopes.every((each) => each.scope === messagesScope)) {
        await deleteLink(db, { id: link.link.id, byUserId: chat.userId });
      }
      await dropHeldPairLines(db, chat.userId, person.otherUserId);
      await removeFromListsBetween(db, chat.userId, person.otherUserId);
      return { done: true, text: fill(copy.removed, { who: person.who }) };
    }
  }
}

// Lists -----------------------------------------------------------------------------------------

/** What a list line calls the person who joined, to one reader: their label, else their own name. */
async function joinerShownTo(readerUserId: string, joinerUserId: string) {
  const label = await labelFor(readerUserId, joinerUserId);
  const name = await atNameOf(db, joinerUserId);
  const reader = await homeChatOf(readerUserId).catch(() => undefined);
  if (name === undefined || reader === undefined) return label;
  const shown = shownAtName(name.name, reader.conversation.channel);
  return nameKeyOf(label) === name.nameKey ? shown : `${label} (${shown})`;
}

/**
 * Everyone already in a list, and its owner, told once when someone joins (A7), so nobody is ever
 * reached by someone they never saw join. Members get [Leave] with it; the owner, their own list.
 */
async function announceJoin(input: {
  readonly listId: string;
  readonly joinerUserId: string;
  readonly now: number;
}) {
  const list = await listByShort(db, shortId(input.listId));
  if (!list) return;
  const { fill } = await peopleCopy();
  const readers = [
    list.ownerUserId,
    ...(await listMembersIn(db, list.id)).map((member) => member.memberUserId),
  ].filter((userId) => userId !== input.joinerUserId);
  traceMetric("people.list", 1, { action: "joined" });
  /* oxlint-disable eslint/no-await-in-loop -- At most a list's members, each their own send. */
  for (const reader of readers) {
    const who = await joinerShownTo(reader, input.joinerUserId);
    const read = await readerCopy(reader);
    await reachMember({
      userId: reader,
      key: `pj:${list.id}:${shortId(input.joinerUserId)}:${shortId(reader)}`,
      text: fill(read.listJoinedOwner, { who, list: list.name }),
      buttons:
        reader === list.ownerUserId
          ? undefined
          : [
              [
                {
                  kind: "callback",
                  label: read.buttons.leave,
                  value: circleKey({ kind: "list_leave", id: list.id }),
                },
              ],
            ],
      about: input.joinerUserId,
      now: input.now,
    }).catch((cause: unknown) => {
      logFailure("people list", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

type ListAddOutcome = "asked" | "full" | "capped" | "not_found";

/**
 * One person asked into a list they own. Someone connected gets a [Join] card in their own chat; a
 * name not yet connected gets one combined card that links and joins on one tap, and counts as a
 * request (A7). Nobody in a block or a cool-off with the owner gets a card; the owner hears the same.
 */
async function addToList(input: {
  readonly chat: Chat;
  readonly list: { readonly id: string; readonly name: string };
  readonly words: string;
  readonly now: number;
}): Promise<{ readonly outcome: ListAddOutcome; readonly shown: string }> {
  const { chat, list, now } = input;
  if ((await memberCount(db, list.id)) >= settings.lists.members) {
    return { outcome: "full", shown: input.words };
  }
  const target = await resolveTarget(chat.userId, input.words);
  if (target.kind === "person" && (await messagesBothWays(target.linkId))) {
    const member = await homeChatOf(target.otherUserId).catch(() => undefined);
    const mayCard =
      member !== undefined &&
      peopleOn(chat.market, member.market) &&
      (await reachable({
        fromUserId: chat.userId,
        toUserId: target.otherUserId,
        now,
      }));
    if (!mayCard) return { outcome: "asked", shown: target.called };
    if (
      !(await inviteMember(db, {
        listId: list.id,
        memberUserId: target.otherUserId,
        cap: settings.lists.members,
        now,
      }))
    ) {
      const full = (await memberCount(db, list.id)) >= settings.lists.members;
      return { outcome: full ? "full" : "asked", shown: target.called };
    }
    const { copy, fill } = await peopleCopy();
    const language = await languageOf(member.userId, member.conversationId);
    const read = peopleCopyIn(copy, language);
    const from = await labelFor(member.userId, chat.userId);
    const ownerName = await atNameOf(db, chat.userId);
    await reachMember({
      userId: member.userId,
      key: `pl:${list.id}:${shortId(member.userId)}`,
      text: fill(read.listCard, {
        from,
        handle:
          ownerName === undefined
            ? ""
            : shownAtName(ownerName.name, member.conversation.channel),
        list: list.name,
      }),
      buttons: [
        [
          {
            kind: "callback",
            label: read.buttons.join,
            value: circleKey({ kind: "list_yes", id: list.id }),
          },
          {
            kind: "callback",
            label: read.buttons.notNow,
            value: circleKey({ kind: "list_no", id: list.id }),
          },
          {
            kind: "callback",
            label: read.buttons.block,
            value: circleKey({ kind: "list_block", id: list.id }),
          },
        ],
      ],
      about: chat.userId,
      now,
    });
    return { outcome: "asked", shown: target.called };
  }
  const asked = await requestPerson({
    chat,
    words: input.words,
    listId: list.id,
    listName: list.name,
    now,
  });
  return {
    outcome:
      asked.outcome === "capped"
        ? "capped"
        : asked.outcome === "not_found"
          ? "not_found"
          : "asked",
    shown:
      target.kind === "person"
        ? target.called
        : input.words.trim().startsWith("@")
          ? shownAtName(nameKeyOf(input.words), chat.conversation.channel)
          : input.words.trim(),
  };
}

/** "and", for a short list of names. */
function namesSaid(names: readonly string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

export type GroupAction =
  | "make"
  | "add"
  | "remove"
  | "rename"
  | "end"
  | "leave";

/** A list made, changed or left, from their own chat (1.5). */
export async function changeGroup(input: {
  readonly chat: Chat;
  readonly action: GroupAction;
  readonly group: string;
  readonly members?: readonly string[] | undefined;
  readonly newName?: string | undefined;
  readonly now: number;
}): Promise<Said & { readonly done: boolean; readonly note?: string }> {
  const { chat, now } = input;
  const { copy, fill, reserved } = await peopleCopy();
  const name = calledSchema.safeParse(input.group);
  if (!name.success) return { done: false, text: "", note: "bad_name" };
  const key = labelKey(name.data);
  if (input.action === "make") {
    // The name goes on every member's card, so it is read by the handle's rules first (DPT1).
    if (safeListName(name.data, reserved) === undefined) {
      return { done: false, text: copy.listNameRefused };
    }
    if ((await listsOwnedCount(db, chat.userId)) >= settings.lists.perOwner) {
      return {
        done: false,
        text: fill(copy.listTooMany, { max: String(settings.lists.perOwner) }),
      };
    }
    const list = await createList(db, {
      ownerUserId: chat.userId,
      name: name.data,
      nameKey: key,
      now,
    });
    if (!list) {
      return {
        done: false,
        text: fill(copy.listNameTaken, { list: name.data }),
      };
    }
    traceMetric("people.list", 1, { action: "made" });
    auditLater({
      type: "circle.list_changed",
      actor: { kind: "user" },
      subject: chat.subjectHash,
      market: chat.market,
      target: { kind: "circle_list", id: list.id },
      reasonCode: "made",
    });
    const added = await addAll({
      chat,
      list,
      members: input.members ?? [],
      now,
    });
    return {
      done: true,
      text: [
        added.asked.length === 0
          ? fill(copy.listMadeEmpty, { list: list.name })
          : fill(copy.listMade, {
              list: list.name,
              who: namesSaid(added.asked),
            }),
        ...added.notes,
      ].join("\n"),
    };
  }
  const found = await listNamed(db, chat.userId, key);
  if (!found) {
    return { done: false, text: fill(copy.listNotFound, { list: name.data }) };
  }
  const { list } = found;
  if (input.action === "leave") {
    if (found.role === "owner") {
      return {
        done: false,
        text: fill(copy.listNotOwner, { list: list.name }),
      };
    }
    return {
      done: true,
      text: await leaveList({ chat, listId: list.id, now }),
    };
  }
  if (found.role !== "owner") {
    return { done: false, text: fill(copy.listNotOwner, { list: list.name }) };
  }
  auditLater({
    type: "circle.list_changed",
    actor: { kind: "user" },
    subject: chat.subjectHash,
    market: chat.market,
    target: { kind: "circle_list", id: list.id },
    reasonCode: input.action,
  });
  switch (input.action) {
    case "add": {
      const added = await addAll({
        chat,
        list,
        members: input.members ?? [],
        now,
      });
      return {
        done: added.asked.length > 0,
        text: [
          added.asked.length === 0
            ? undefined
            : fill(copy.listAdded, {
                list: list.name,
                who: namesSaid(added.asked),
              }),
          ...added.notes,
        ]
          .filter((each) => each !== undefined)
          .join("\n"),
      };
    }
    case "remove": {
      const removed = await removeFromList({
        chat,
        list,
        members: input.members ?? [],
        now,
      });
      return { done: removed.length > 0, text: removed.join("\n") };
    }
    case "rename": {
      const renamed = calledSchema.safeParse(input.newName ?? "");
      if (!renamed.success) return { done: false, text: "", note: "bad_name" };
      if (safeListName(renamed.data, reserved) === undefined) {
        return { done: false, text: copy.listNameRefused };
      }
      const row = await renameList(db, {
        id: list.id,
        ownerUserId: chat.userId,
        name: renamed.data,
        nameKey: labelKey(renamed.data),
      });
      if (!row) {
        return {
          done: false,
          text: fill(copy.listNameTaken, { list: renamed.data }),
        };
      }
      traceMetric("people.list", 1, { action: "renamed" });
      return {
        done: true,
        text: fill(copy.listRenamed, { old: list.name, list: row.name }),
      };
    }
    default: {
      const ended = await endList(db, list.id, chat.userId);
      if (!ended) return { done: false, text: "", note: "nobody" };
      traceMetric("people.list", 1, { action: "ended" });
      const owner = await labelOfOwner(chat.userId);
      /* oxlint-disable eslint/no-await-in-loop -- Each member their own line. */
      for (const member of ended.members) {
        await reachMember({
          userId: member.memberUserId,
          key: `pe:${list.id}:${shortId(member.memberUserId)}`,
          text: fill((await readerCopy(member.memberUserId)).listEndedMember, {
            from: (await labelFor(member.memberUserId, chat.userId)) || owner,
            list: list.name,
          }),
          about: chat.userId,
          now,
        }).catch((cause: unknown) => {
          logFailure("people list", cause);
        });
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return { done: true, text: fill(copy.listEnded, { list: list.name }) };
    }
  }
}

async function labelOfOwner(userId: string) {
  return (await ownName(userId)) ?? "Someone";
}

/** Each of the members asked, in order, until the list is full; what the owner is told. */
async function addAll(input: {
  readonly chat: Chat;
  readonly list: { readonly id: string; readonly name: string };
  readonly members: readonly string[];
  readonly now: number;
}) {
  const { copy, fill } = await peopleCopy();
  const asked: string[] = [];
  const notes = new Set<string>();
  /* oxlint-disable eslint/no-await-in-loop -- In order, so the cap counts each one. */
  for (const words of input.members) {
    const added = await addToList({ ...input, words });
    if (added.outcome === "asked") asked.push(added.shown);
    if (added.outcome === "full") {
      notes.add(
        fill(copy.listFull, {
          list: input.list.name,
          max: String(settings.lists.members),
        })
      );
      break;
    }
    if (added.outcome === "capped") notes.add(copy.requestCapped);
    if (added.outcome === "not_found") {
      const own = await ensureAtName(input.chat.userId, input.now);
      notes.add(
        fill(copy.requestNotFound, {
          who: words,
          handle:
            own === undefined
              ? ""
              : shownAtName(own.name, input.chat.conversation.channel),
        })
      );
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { asked, notes: [...notes] };
}

/** The owner takes people out: each told once in their own chat. */
async function removeFromList(input: {
  readonly chat: Chat;
  readonly list: { readonly id: string; readonly name: string };
  readonly members: readonly string[];
  readonly now: number;
}) {
  const { copy, fill } = await peopleCopy();
  const said: string[] = [];
  const members = await listMembers(db, input.list.id);
  /* oxlint-disable eslint/no-await-in-loop -- A few names, each their own row. */
  for (const words of input.members) {
    const target = await resolveTarget(input.chat.userId, words);
    if (target.kind !== "person") continue;
    if (!members.some((member) => member.memberUserId === target.otherUserId)) {
      continue;
    }
    const gone = await removeMember(db, input.list.id, target.otherUserId);
    if (!gone) continue;
    traceMetric("people.list", 1, { action: "removed" });
    said.push(
      fill(copy.listRemovedOwner, { who: target.called, list: input.list.name })
    );
    if (gone.state === "in") {
      await reachMember({
        userId: target.otherUserId,
        key: `pr:${input.list.id}:${shortId(target.otherUserId)}:${String(input.now)}`,
        text: fill((await readerCopy(target.otherUserId)).listRemovedMember, {
          list: input.list.name,
        }),
        now: input.now,
      }).catch((cause: unknown) => {
        logFailure("people list", cause);
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return said;
}

/** A member leaves: their row goes, the owner is told, and nobody else (1.5). */
async function leaveList(input: {
  readonly chat: Chat;
  readonly listId: string;
  readonly now: number;
}) {
  const { copy, fill } = await peopleCopy();
  const list = await listByShort(db, shortId(input.listId));
  if (!list) return "";
  const gone = await removeMember(db, list.id, input.chat.userId);
  if (gone?.state === "in") {
    traceMetric("people.list", 1, { action: "left" });
    await reachMember({
      userId: list.ownerUserId,
      key: `pv:${list.id}:${shortId(input.chat.userId)}:${String(input.now)}`,
      text: fill((await readerCopy(list.ownerUserId)).listLeftOwner, {
        who: await labelFor(list.ownerUserId, input.chat.userId),
        list: list.name,
      }),
      about: input.chat.userId,
      now: input.now,
    }).catch((cause: unknown) => {
      logFailure("people list", cause);
    });
  }
  return fill(copy.listLeft, { list: list.name });
}

/**
 * A member's own answer to a list card, or their [Leave]: only the member the row is about can
 * move it, and a repeated tap finds it already moved.
 */
export async function tapList(input: {
  readonly tap: ChoiceTap<"list_yes" | "list_no" | "list_block" | "list_leave">;
  readonly tapper: Tapper;
  readonly now: number;
}) {
  const { tap, tapper, now } = input;
  const list = await listByShort(db, tap.id);
  if (!list) return;
  const here = await chatOf(tapper.conversationId);
  if (!here || here.userId !== tapper.userId) return;
  const member = (await listMembers(db, list.id)).find(
    (row) => row.memberUserId === tapper.userId
  );
  if (!member) return;
  const { fill } = await peopleCopy();
  switch (tap.kind) {
    case "list_yes": {
      if (member.state !== "invited") return;
      // As a request's yes (PXY6): nobody joins where it is off for them or the owner now.
      if (!(await bothOn(list.ownerUserId, here))) return;
      if (
        !(await reachable({
          fromUserId: list.ownerUserId,
          toUserId: tapper.userId,
          now,
        }))
      ) {
        return;
      }
      if (
        !(await joinList(db, {
          listId: list.id,
          memberUserId: tapper.userId,
          now,
        }))
      ) {
        return;
      }
      await sayIn(
        here,
        `people-joined:${list.id}`,
        fill(
          (await readerCopy(here.userId, here.conversationId)).listJoinedSelf,
          { list: list.name }
        )
      );
      await announceJoin({ listId: list.id, joinerUserId: tapper.userId, now });
      return;
    }
    case "list_no":
      if (member.state !== "invited") return;
      await removeMember(db, list.id, tapper.userId);
      await sayIn(
        here,
        `people-declined:${list.id}`,
        fill(
          (await readerCopy(here.userId, here.conversationId)).listDeclined,
          { list: list.name }
        )
      );
      return;
    case "list_leave":
      if (member.state !== "in") return;
      await sayIn(
        here,
        `people-left:${list.id}:${String(now)}`,
        await leaveList({ chat: here, listId: list.id, now })
      );
      return;
    default: {
      await removeMember(db, list.id, tapper.userId);
      const blocked = await blockPerson({
        chat: here,
        otherUserId: list.ownerUserId,
        who: await labelFor(tapper.userId, list.ownerUserId),
        now,
      });
      await sayIn(here, `people-list-block:${list.id}`, blocked.text, {
        buttons: blocked.buttons,
      });
    }
  }
}

// Who am I connected to --------------------------------------------------------------------------

/**
 * "who am I connected to", answered from their own rows with no model: their name, each connection
 * with theirs, their groups with how many are in each, what they muted and blocked.
 */
export async function peopleView(userId: string, channel = "telegram") {
  const { copy, fill } = await peopleCopy();
  const mine = await atNameOf(db, userId);
  const links = await linksOf(db, userId);
  const connected = (
    await Promise.all(
      links.map(async (link) =>
        (await messagesBothWays(link.link.id)) ? link : undefined
      )
    )
  ).filter((link) => link !== undefined);
  const names = await atNamesOfUsers(
    db,
    connected.map((link) => link.otherUserId)
  );
  const lists = await listsOf(db, userId);
  const blocks = await blocksOf(db, userId);
  const muted = [
    ...(await Promise.all(
      blocks
        .filter((row) => row.kind === "mute")
        .map(async (row) => labelFor(userId, row.otherUserId))
    )),
    ...lists.filter((each) => each.muted).map((each) => each.list.name),
  ];
  const blocked = await Promise.all(
    blocks
      .filter((row) => row.kind === "block")
      .map(async (row) => {
        const name = (await atNameOf(db, row.otherUserId))?.name;
        return name === undefined
          ? ((await ownName(row.otherUserId)) ?? "Someone")
          : shownAtName(name, channel);
      })
  );
  const you =
    mine === undefined
      ? undefined
      : fill(copy.whoYou, { handle: shownAtName(mine.name, channel) });
  const empty =
    connected.length === 0 && lists.length === 0 && muted.length === 0;
  if (empty) {
    return {
      empty: true,
      text: [you, copy.whoEmpty]
        .filter((each) => each !== undefined)
        .join("\n"),
    };
  }
  const lines = [
    you ?? copy.whoNoName,
    connected.length === 0
      ? undefined
      : fill(copy.whoConnected, {
          names: connected
            .map((link) => {
              const name = names.get(link.otherUserId);
              if (name === undefined) return link.called;
              const shown = shownAtName(name, channel);
              return nameKeyOf(link.called) === name
                ? shown
                : `${link.called} (${shown})`;
            })
            .join(", "),
        }),
    lists.length === 0
      ? undefined
      : fill(copy.whoGroups, {
          names: lists
            .map((each) => `${each.list.name} (${String(each.members + 1)})`)
            .join(", "),
        }),
    muted.length === 0
      ? undefined
      : fill(copy.whoMuted, { names: muted.join(", ") }),
    blocked.length === 0
      ? undefined
      : fill(copy.whoBlocked, { names: blocked.join(", ") }),
  ];
  return {
    empty: false,
    text: lines.filter((each) => each !== undefined).join("\n"),
  };
}

// The web's People page and the link to connect (WD5) --------------------------------------------

/**
 * The requests their People page lists: those whose card reached them, still open and in time,
 * each by the name they would read on the card. Nothing the chat would not show them (D1).
 */
export async function requestsFor(userId: string, now: number) {
  const rows = await requestsWaitingFor(db, userId, now);
  return Promise.all(
    rows.map(async (row) => ({
      id: shortId(row.id),
      from: await labelFor(userId, row.fromUserId),
    }))
  );
}

/**
 * Accept or Not now from the web: the card's own taps, made as them in their own home chat, so the
 * link, the lines in both chats and the ledger row are the chat's exactly (`tapRequest`). What the
 * row says afterwards is the answer; a request that is not theirs, not open, or gone is "gone".
 */
export async function answerFromWeb(input: {
  readonly userId: string;
  readonly id: string;
  readonly answer: "yes" | "no";
  readonly now: number;
}): Promise<"accepted" | "not_now" | "gone"> {
  const row = await requestByShort(db, input.id);
  if (row?.toUserId !== input.userId || row.state !== "open") return "gone";
  const here = await homeChatOf(input.userId);
  if (!here || here.userId !== input.userId) return "gone";
  await tapRequest({
    tap: {
      kind: input.answer === "yes" ? "req_yes" : "req_no",
      id: shortId(row.id),
    },
    tapper: {
      userId: here.userId,
      conversationId: here.conversationId,
      market: here.market,
      subjectHash: here.subjectHash,
    },
    now: input.now,
  });
  const after = await requestByShort(db, input.id);
  if (after?.id !== row.id) return "gone";
  return after.state === "accepted"
    ? "accepted"
    : after.state === "not_now"
      ? "not_now"
      : "gone";
}

/** What opening a link to connect says back: the card itself where one is owed, else one line. */
interface LinkAnswer {
  readonly text: string;
  readonly buttons?: ButtonRows | undefined;
  /** Whose card it is, so their forgetting finds this copy in the opener's chat. */
  readonly about?: string | undefined;
}

/**
 * Someone opened a link to connect in their own chat (WD5): it is spent at once, and the one reply
 * to their message is the owner's request card where one is owed (WD19, the one-reply rule), as a
 * circle invite's code answers with its card. They are the one asking now, so any Not now of
 * theirs against the owner ends (A8); a Not now of the owner's against them stands, and like every
 * other check a card makes (a block either way, a cool-off, the switch in both markets, age, room,
 * the owner's caps) it means no card and no request at all, so the owner is never told anything of
 * someone they never asked (WD20). Whoever opens it hears one of two answers whatever is behind it,
 * apart from a link that is spent or their own (D1). `key` is the reply's own, which the request
 * keeps as its card's, so a request a link made is known by it.
 */
export async function openConnectLink(input: {
  readonly chat: Chat;
  readonly code: string;
  readonly key: string;
  readonly now: number;
}): Promise<string> {
  const answer = await linkAnswer(input);
  const sent = await sayIn(input.chat, input.key, answer.text, {
    buttons: answer.buttons,
  });
  if (answer.about !== undefined && sent !== "refused") {
    await noteCircleLine(db, {
      subjectUserId: answer.about,
      conversationId: input.chat.conversationId,
      messageKey: input.key,
      now: input.now,
    }).catch((cause: unknown) => {
      logFailure("circle line", cause);
    });
  }
  return answer.text;
}

async function linkAnswer(input: {
  readonly chat: Chat;
  readonly code: string;
  readonly key: string;
  readonly now: number;
}): Promise<LinkAnswer> {
  const { chat, code, now } = input;
  const words = placesCopy.people;
  const { plane } = await productionComposition.source.effective();
  const said = (text: string) => ({ text: fillName(plane, text) });
  const at = new Date(now);
  const owner = await personalLinkOwner(db, { kind: "connect", code, now: at });
  if (owner === chat.userId) return said(words.chatOwn);
  const spent = await spendPersonalLink(db, { kind: "connect", code, now: at });
  if (spent === undefined) return said(words.chatSpent);
  // The one who opened it is the one asking now: a Not now of theirs against the owner ends (A8).
  await removeBlock(db, {
    userId: chat.userId,
    otherUserId: spent,
    kind: "not_now",
  });
  const none = said(words.chatNoCard);
  const ownerChat = await homeChatOf(spent).catch(() => undefined);
  // The owner's caps, as a request by name holds the asker's: the day's and open requests, and the
  // most connections one person may have (`requestPerson`).
  if (
    !ownerChat ||
    !(await underRequestCaps(spent, now)) ||
    (await linksOf(db, spent)).length >= settings.connections
  ) {
    traceMetric("people.request", 1, { outcome: "uniform" });
    return none;
  }
  const [owed, ownerSaidNotNow] = await Promise.all([
    cardOwed({ fromChat: ownerChat, toUserId: chat.userId, now }),
    // The owner's own Not now against them: their link reaching this person asks nothing of it.
    coolingOff(db, {
      fromUserId: chat.userId,
      toUserId: spent,
      now,
      notNowMs: settings.requests.notNowDays * dayMs,
      silentAfter: settings.requests.notNowsBeforeSilent,
    }).catch((cause: unknown) => {
      logFailure("people request", cause);
      return true;
    }),
  ]);
  if (!owed || ownerSaidNotNow) {
    traceMetric("people.request", 1, { outcome: "uniform" });
    return none;
  }
  const waiting = await requestBetween(db, {
    fromUserId: spent,
    toUserId: chat.userId,
  });
  // One already open from the owner to them, by name: its card is this answer, never a second.
  if (waiting?.cardKey === null) {
    await markRequestCard(db, waiting.id, `pq:${waiting.id}`);
  }
  const row =
    waiting ??
    (await createRequest(db, {
      fromUserId: spent,
      toUserId: chat.userId,
      nameKey: undefined,
      // The owner typed no name, and is given none of theirs before their Accept (WD20): not on
      // the row, its export or anything said to the owner. `connect` reads it then.
      shown: "",
      cardKey: input.key,
      now,
      lapseMs: settings.requests.lapseDays * dayMs,
    }));
  if (!waiting) {
    auditLater({
      type: "circle.request_sent",
      actor: { kind: "user" },
      subject: ownerChat.subjectHash,
      market: ownerChat.market,
      channel: ownerChat.conversation.channel,
      target: { kind: "circle_request", id: row.id },
      reasonCode: "link",
    });
  }
  traceMetric("people.request", 1, { outcome: "link" });
  const card = await requestCard(row, chat);
  return { text: card.text, buttons: card.buttons, about: spent };
}

/** A request a link to connect made: its card was the reply to opening it (WD19). */
function madeByLink(row: CircleRequestRow) {
  return row.cardKey?.startsWith(linkCardPrefix) === true;
}
