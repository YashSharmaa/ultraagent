/**
 * "Forget X". What they named goes from what is remembered, from ongoing work, from the profile,
 * from our transcript and from everything made for them, and this session goes too, because it
 * holds the words as well: the next message starts a new one that is told the lines still kept,
 * without them. What leaned on it is named back for a model to ask about, because only they can
 * say what happens to a rule that sent things to someone they no longer want held. See
 * docs/architecture.md section 14.
 *
 * Four ways to ask, none needing a sign-off (B4): one thing ("forget Meera"), everything about it
 * ("forget everything about the Goa trip", whose messages and lines go whole), a stretch of time
 * ("forget everything since yesterday") and this conversation (what was just talked about). Each
 * ends with a receipt of counts from what code did, never from what a model thinks it did.
 */
import type { MemoryDocumentBackend } from "eve/memory/file";
import type { SessionContext } from "eve/context";
import type { ScheduleToFn } from "eve/schedules";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { agentMailMessages } from "@config/settings";
import {
  forgetInDocument,
  forgettableTerms,
  identifiersToForget,
  mentionsTerms,
  withIdentifiers,
  withoutTerms,
} from "@core/memory/edits";
import type {
  Forgotten,
  IdentifierKind,
  OwnIdentifiers,
} from "@core/memory/edits";
import { pageWithoutTerms } from "@core/pages/forget";
import { storedPageSchema } from "@core/pages/model";
import type { StoredPage } from "@core/pages/model";
import type { Ctl } from "@core/ports/common";
import { documentFormatSchema } from "@core/ports/document";
import { memoryEntries } from "@core/rights/memory";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import {
  directChatOf,
  forgetFiledSince,
  forgetInFiledItems,
  forgetInMailMessages,
  mailMessagesBeforeForget,
} from "@db/services/agent-mail";
import { forgetInCircleRows } from "@db/services/circles";
import {
  forgetAllSentBy,
  receiversHoldingCopies,
} from "@agent/lib/circles/forget";
import { peopleCopy } from "@agent/lib/circles/people";
import { labelOf } from "@agent/lib/circles/relay";
import {
  deleteRunTrees,
  runTreesOf,
  runTreesStillOpen,
} from "@db/services/erasure";
import type { MadeFileRow } from "@db/services/files";
import {
  copiesOfMadeFiles,
  endMadeFileCopies,
  settleOpenSends,
} from "@db/services/files";
import { readConversationForProactive } from "@db/services/proactive";
import { channelIdSchema } from "@core/control-plane/types";
import { onConnectedAccount } from "@agent/lib/google-workspace/client";
import { subjectHash } from "@agent/lib/messaging/subject";
import {
  closeHeldSends,
  closeMadeFileLinks,
  forgetInMadeFileRow,
  forgetInRoutineState,
  forgetMessagesSince,
  forgetWords,
  madeFilesMadeSince,
  madeFilesThatMightSay,
  memoryHighSince,
  ownIdentifiersOf,
} from "@db/services/forgetting";
import {
  bodiesOfTurn,
  recordTurnProgress,
  sessionLiveAt,
} from "@db/services/messaging";
import { retireSessionOf } from "@db/services/channel-links";
import { clearWarmthHold } from "@db/services/warmth-hold";
import { forgetSessionWordsSince } from "@db/services/session-words";
import { conversationsOfUser } from "@db/services/disconnect";
import { groupOfConversation } from "@db/services/groups";
import { forgetInMonitors } from "@db/services/monitors";
import { forgetInAutomations } from "@db/services/automations";
import { forgetInRecipes } from "@db/services/code-recipes";
import {
  forgetActionCardsSince,
  forgetInActionCards,
} from "@db/services/action-cards";
import { forgetOffersOf } from "@db/services/offers";
import { accountHeld, legalHoldCovers } from "@db/services/retention";
import {
  forgetLedgersTheyNamed,
  ledgersTheyNamed,
} from "@agent/lib/bookings/forget";
import { forgetInWorkDesk } from "@db/services/work";
import { forgetTeamItemsOf } from "@db/services/teams";
import { forgetInFollowedOrders } from "@db/services/after-sale";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { editMemoryDocument } from "@agent/lib/memory-backend";
import { forgetVectors, vectorKeysOf } from "@agent/lib/memory/search";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { noteForgottenWords } from "@agent/lib/messaging/forgotten-words";
import { logFailure, recordTag, traceMetric } from "@agent/lib/messaging/trace";
import { endSessionAt } from "@agent/lib/messaging/session-enders";
import {
  editedNote,
  stillInChatNote,
  takeBackIds,
  takeBackOurMessagesAbout,
  takeBackOurMessagesSince,
  takeBackWindowMs,
  takenBackNote,
} from "@agent/lib/messaging/unsend";
import type { TakeBackTarget } from "@agent/lib/messaging/unsend";
import { boardSoon } from "@agent/lib/messaging/board";
import { isMemoryCopy, refreshMemoryCopies } from "@agent/lib/memory/snapshot";
import { forgetMomentsAbout } from "@agent/lib/memory/moments";
import { dropPageCard } from "@agent/lib/pages/card";
import {
  forgetErrandsInAStretch,
  forgetInErrands,
} from "@agent/lib/errands/forget";
import {
  forgetTheirFiles,
  forgetWorkspacesAbout,
} from "@agent/lib/compute/snapshot";
import type {
  StopJobs,
  TheirFilesForgotten,
} from "@agent/lib/compute/snapshot";
import { forgetInInvestorDesk } from "@db/services/investors";
import { forgetInMoneyDesk } from "@db/services/money";
import { forgetInGroupRows } from "@db/services/groups";
import { forgetTripsAbout } from "@agent/lib/trips/forget";
import { callDigestsSaying, callItemsOutOfStore } from "@agent/lib/teams/calls";
import { cancelTasks } from "@agent/lib/orchestration/start";
import { stopSecondLooksFor } from "@agent/lib/orchestration/second-look";
import { dropHeldReadsOf } from "@agent/lib/speculation/drop";
import { openRootsMentioning } from "@db/services/tasks";
import { readOrHold } from "@core/safety/read-or-hold";

type SessionAuth = SessionContext["session"]["auth"];
type Stack = ReturnType<typeof productionComposition.stackFor>;
type MadeRow = Awaited<ReturnType<typeof madeFilesThatMightSay>>[number];

/**
 * Every store a forget reaches, by the name its count carries (`forget.rows`, decision IN12). The
 * rights coverage test holds each table to one of these, or to how else a forget reaches it.
 */
export const forgetStores = [
  "memory",
  "moments",
  "messages",
  "memory_page",
  "made_files",
  "workspaces",
  "recipes",
  "errands",
  "groups",
  "investor_desk",
  "money_desk",
  "action_cards",
  "trips",
  "monitors",
  "automations",
  "filed_items",
  "care_reminders",
  "circle_asks",
  "work_desk",
  // Field round 2: what they added to a team (B9, TMK9) and the orders they follow (C3, PU-8).
  "team_items",
  "followed_orders",
  // Round 3a: "forget my bookings" takes the booking and appointment ledgers whole (C2-4, CRT4).
  "bookings",
  // Round 3b: memory search's vectors of the lines that went (MS item 6, WMS3).
  "search_copies",
  // People messaging: what they sent other people here, taken back for everyone (PX10).
  "people_sent",
  // The registry's ledger at the model's door: the keyed digest of each paragraph the door handed
  // their sessions in a stretch (the fix round's cold check on batch 7b, PRG266).
  "session_ledger",
  // The mail they wrote to their agent: what its row keeps for an answer by email (SXR9).
  "mail_messages",
] as const;
type ForgetStore = (typeof forgetStores)[number];

/**
 * How they asked (B4). `it` is one thing and its words; `everything_about` takes every message and
 * line that says it whole; `since` and `this_conversation` take a stretch of time, from `from`, in
 * every chat of theirs or in this one, and only what says one of `about`'s words when they gave any.
 */
export type ForgetScope =
  | { readonly kind: "it" | "everything_about" }
  | {
      readonly kind: "since" | "this_conversation";
      readonly from: Date;
      /** Where it began, on their clock, said back in the receipt. */
      readonly fromOnTheirClock: string;
    };

/**
 * What a forget did, by count and kind, from what code did and never from what a model thinks: the
 * receipt they hear, worded by the model in their language from these numbers alone (B4).
 */
interface ForgetReceipt {
  readonly scope: ForgetScope["kind"];
  /** Where a stretch began, on their clock. */
  readonly since?: string | undefined;
  /**
   * Lines of what is remembered that went, and for a stretch what their own address filed for
   * them then (FGT4) and their cards of next steps and voice notes' lists made then (FGT7): the facts
   * of a forwarded order, trip or bill, and the steps kept from what came in, are kept for them too.
   */
  readonly memories: number;
  /** Messages in our transcript that went, or lost its words. */
  readonly messages: number;
  /** Pages, files and pictures made for them that stopped opening or were drawn again without it. */
  readonly files: number;
  /** Rows in their desks, trips, watches, automations and the rest. */
  readonly elsewhere: number;
  /**
   * The code workspaces about it (HX67), by count (F47): projects that went whole, the machines
   * that ended with them, and the files of theirs that went from those projects.
   */
  readonly code?:
    | {
        readonly projects: number;
        readonly machines: number;
        readonly files: number;
      }
    | undefined;
  /** Work that was running about it and stopped, so it makes nothing more (F47). */
  readonly stoppedJobs?: number | undefined;
  /**
   * A stretch's work whose words were written in it, jobs, chains and errands, every word of which
   * went (the convergence cold check on registry 7b, item 4).
   */
  readonly work?: number | undefined;
  /** Files they sent, kept for code work, that went (SF6): each file once (SF10). */
  readonly theirFiles?: number | undefined;
  /** Where those files went from (SF10): this chat alone, or across their chats. */
  readonly theirFilesFrom?: TheirFilesPlace | undefined;
  /**
   * Jobs still running that the record says were using a file of theirs that went, stopped before
   * their copies went (SF20); a job the record does not link is never counted or stopped.
   */
  readonly stoppedForFiles?: number | undefined;
  /** Messages of ours taken back from their screen, each on the channel's own word (FGT10). */
  readonly takenBackFromChat: number;
  readonly stillInChat: number;
  /** Answers of ours edited in place, with it taken out of them (FGT9). */
  readonly editedInChat?: number | undefined;
  /** Files our app made in their store, moved to its bin, and those still there (FGT8). */
  readonly binnedInStore?: number | undefined;
  readonly keptInStore?: number | undefined;
  /** What else of the person they forgot went too, by kind: an email, a number, a handle. */
  readonly alsoForgot: readonly IdentifierKind[];
  /** What could not be reached whole, by a code, so a partial forget never reads as a whole one. */
  readonly incomplete: readonly ForgetIncomplete[];
  /** Counsel's hold kept the record of what was said, so they are told so (finding 44). */
  readonly held: boolean;
  /** Their call digests and tracker rows the team's store would not take out (F2Y7b, RTP2). */
  readonly teamKept?: number | undefined;
  /** Their call digests that could not be read to see whether they say it (R3Y4). */
  readonly teamUnread?: number | undefined;
}

/**
 * A store a forget could not finish, by a code (findings 45, 46 and 39): memory a stretch could
 * not tell apart, team items with no chat, chat history, moments, made files, recipes, watches,
 * automations, routines' kept state, a code project whose machine, files or copies could not
 * all go, their memory page's copies, a desk's rows, the search copies of what went, what stays
 * with someone they sent a file to (finding 45), under counsel's hold, a stretch's replies
 * still held to go, which could not all be closed (SXR14), and the offers of ours it reaches, a
 * stretch's or one that holds a line that went, which could not be read (SXS2-5, SXSY2-10).
 */
type ForgetIncomplete =
  | "memory"
  | "memory_copies"
  | "desks"
  | "search_copies"
  | "sent_copies"
  | "team_items"
  | "messages"
  | "moments"
  | "made_files"
  | "recipes"
  | "monitors"
  | "automations"
  | "routine_state"
  | "code_projects"
  | "session_ledger"
  | "work"
  | "their_files"
  | "mail_messages"
  | "held_sends"
  | "offers";

/** What they are told when a store could not be reached, so a partial forget never reads whole. */
function incompleteNote(incomplete: readonly ForgetIncomplete[]) {
  const reached = incomplete.filter(
    (code) => code !== "memory" && code !== "team_items" && code !== "messages"
  );
  return `${
    incomplete.includes("messages")
      ? " Say too that the chat history from then could not be removed just now, and they can ask again."
      : ""
  }${
    reached.length > 0
      ? " Say too that some of it could not be reached just now, and they can say forget again."
      : ""
  }`;
}

/** Under counsel's hold, the fixed line that says what stays, to say word for word (finding 44). */
function heldNote(held: boolean) {
  return held
    ? ` Say too, word for word: "${controlPlane.copy.rights.forgetOnHold}"`
    : "";
}

/**
 * Whether counsel's hold keeps what a forget would take: one on everything, one on the chat
 * this turn came in on, or one on any other chat or number of the same person (finding 62).
 */
async function heldForForget(
  turn: TurnAttributes | undefined,
  userId: string | undefined
) {
  if (turn !== undefined && (await legalHoldCovers(db, turn.subjectHash))) {
    return true;
  }
  return userId === undefined ? false : accountHeld(db, userId);
}

/** Only their own words can name a rule, which is the one thing here that is theirs to drop. */
async function namedARule(turn: TurnAttributes | undefined) {
  if (!turn) return false;
  const bodies = await bodiesOfTurn(db, turn.turnKey);
  return /\brules?\b/iu.test(bodies.map(ownWordsOfBody).join("\n"));
}

function userIdOf(auth: SessionAuth) {
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  return principal?.replace(/^better-auth:/u, "");
}

/** "her email and number", for the reply, from the kinds and never the values. */
function kindsSaid(kinds: readonly IdentifierKind[]) {
  const words = {
    email: "email",
    number: "number",
    handle: "handle",
    payee: "UPI id",
  } as const satisfies Readonly<Record<IdentifierKind, string>>;
  const said = [...new Set(kinds)].map((kind) => words[kind]);
  return said.length <= 1
    ? (said[0] ?? "")
    : `${said.slice(0, -1).join(", ")} and ${said.at(-1) ?? ""}`;
}

/** The code workspace's part of the receipt, said from its counts alone (F47). */
function whatToSayOfCode(
  code: ForgetReceipt["code"],
  of: "about it" | "from then" = "about it"
) {
  if (code === undefined) return "";
  const { projects, machines, files } = code;
  if (projects + machines + files === 0) return "";
  return ` Say too, in the same message, from these counts alone and only those above nought, what went from their code work ${of}: ${String(projects)} project(s) deleted whole, ${String(files)} file(s) in them, ${String(machines)} machine(s) stopped.`;
}

function whatToSay(input: {
  readonly leaning: boolean;
  readonly work: boolean;
  readonly reminders: boolean;
  readonly made: boolean;
  readonly alsoForgot: readonly IdentifierKind[];
}) {
  const asks = [
    ...(input.leaning ? ["each entry in leaning"] : []),
    ...(input.work ? ["the ongoing work named"] : []),
    ...(input.reminders ? ["each reminder named"] : []),
  ];
  const first = `Tell them it is gone in a few words, in their language, and never repeat what it was: say that.${
    input.alsoForgot.length > 0
      ? ` Say too, in the same words, that the ${kindsSaid(input.alsoForgot)} you had with it went too, without saying it.`
      : ""
  }${
    input.made
      ? " In the same message say that each page or file in ended no longer opens, and that it is gone from each in redrawn, by what each is called there."
      : ""
  }`;
  return asks.length === 0
    ? first
    : `${first} Then ask one short question about ${asks.join(", ")}, because those leaned on it: keep it without that, change it or drop it. Leave them as they are until they say.`;
}

/** A stretch's receipt, said from its numbers alone. */
function whatToSayOfAStretch(receipt: ForgetReceipt, leaning: boolean) {
  const missed = `${
    receipt.incomplete.includes("memory")
      ? " Say too that some of what you remembered from then could not be told apart from what came before, so if something is still there they can say forget and what it is."
      : ""
  }${
    receipt.incomplete.includes("team_items")
      ? " Say too that what they added to a team in that time stays, because it cannot be told which chat it came from; they can forget it by name, or leave the team."
      : ""
  }`;
  const team =
    receipt.elsewhere > 0
      ? ` Say too how many things they had added to a team went (elsewhere).${teamKeptNote(receipt.teamKept ?? 0)}`
      : "";
  const unread = teamUnreadNote(receipt.teamUnread ?? 0);
  const work =
    (receipt.work ?? 0) > 0
      ? ` Say too, from these counts alone, how many pieces of work from then lost every word of theirs (work), and how many of those were still going and stopped (stoppedJobs), only those above nought.`
      : "";
  const ask = leaning
    ? " Then ask one short question about each entry in leaning, which came in then and is a rule of theirs or leans on what went: keep it, change it or drop it. Leave them as they are until they say."
    : "";
  return `Tell them in one short line, in their language, that it is forgotten, from receipt and nothing else: how many messages, things you remembered and pages or files went, counting only those above nought, and from when on their clock (since). Never repeat what any of it said.${team}${unread}${work}${missed}${ask}`;
}

/** Where the files they sent that went came from (SF10): this chat alone, or more than this one. */
type TheirFilesPlace = "this_chat" | "their_chats";

/** This chat where every file went from the chat that asked, else their chats (SF10). */
function placeOfTheirFiles(
  from: readonly string[],
  conversationId: string | undefined
): TheirFilesPlace {
  return from.every((each) => each === conversationId)
    ? "this_chat"
    : "their_chats";
}

/**
 * The files they sent that went with a forget (SF6), said from the count alone, with where they
 * went from (SF10). A topic says why: what is inside a file cannot be searched for it, so every
 * file they sent went.
 */
function theirFilesNote(files: number, place: TheirFilesPlace, topic: boolean) {
  if (files === 0) return "";
  return ` Say too, in the same message, from this count alone, that ${String(files)} file(s) they sent ${place === "this_chat" ? "here" : "across their chats"}, kept for code work, went too${
    topic
      ? ", since what is inside a file cannot be searched for it, and they can send one again if they need it"
      : ""
  }.`;
}

/**
 * Work the record says was using a file that went, stopped before its copies went (SF20), said from
 * the count alone, so the one reply closes it honestly. Only for jobs that were: one the record
 * does not link never stopped. Why, as it was (FGT15): a stretch's files are files they asked to
 * forget (SF23); a topic's are every file they sent for code, taken since what is inside one cannot
 * be searched, so the job was using one of the files that went, or under a hold, which keeps them,
 * one of the files they sent.
 */
function stoppedForFilesNote(
  jobs: number,
  of: "stretch" | "topic",
  held: boolean
) {
  if (jobs === 0) return "";
  const why =
    of === "stretch"
      ? "a file they asked you to forget"
      : held
        ? "one of the files they sent"
        : "one of the files that went";
  return ` Say too, in the same message, that ${String(jobs)} job(s) you had running stopped because it was using ${why}.`;
}

/** Their conversations, every one a forget's messages reach, or undefined when they cannot be read. */
async function theirConversationIds(userId: string | undefined) {
  if (userId === undefined) return undefined;
  return conversationsOfUser(db, userId).then(
    (chats) => chats.map(({ id }) => id),
    (cause: unknown) => {
      logFailure("forget conversations", cause);
      return undefined;
    }
  );
}

/** Call digests of theirs that could not be read to see whether they say it, said plainly (R3Y4). */
function teamUnreadNote(unread: number) {
  return unread > 0
    ? ` Say too, in the same message, that ${String(unread)} call digest(s) of theirs in the team's Drive could not be read to check whether they are about it, so if one is they can say forget again later or delete it in Drive.`
    : "";
}

/**
 * The names the audio tool gives a sound effect and music it made (`core/media/made-sound.ts`), the
 * two kinds the audio vendor keeps until we clear them by hand (the sound round, SNA5), and the
 * names of a made video and a narration that hold some of them (`core/media/made-video.ts`, SNY4).
 */
const madeSoundNames: ReadonlySet<string> = new Set([
  "sound-effect.mp3",
  "music.mp3",
  "video-with-sound.mp4",
  "narration-with-music.mp3",
]);

/**
 * Said when what went included a sound effect or music made for them: the vendor still holds it
 * until we clear it by hand, and it holds only a checked description (SNA5). Empty otherwise.
 */
export function keptAtVendorNote(endedNames: readonly string[]) {
  return endedNames.some((name) => madeSoundNames.has(name))
    ? " Say too, in the same message, that a sound effect or music made for them stays with our audio vendor until we clear it by hand, and holds only the description of the sound, checked before it went."
    : "";
}

/** A call digest or tracker row of theirs the team's store kept, said plainly (RTP2). */
function teamKeptNote(kept: number) {
  return kept > 0
    ? ` Say too, in the same message, that ${String(kept)} call digest or tracker row file(s) of theirs in the team's Drive could not be taken out from here: the team no longer lists them, and they can delete them in Drive.`
    : "";
}

/**
 * What they put in their teams that this forget reaches (TMK9; F2Y7b, RTP1): their items and the
 * kits they set, by word, by time, or both, and then the call digests and tracker rows among them
 * out of the team's store, on their own connection. Never both left out: that would be all of it.
 */
async function forgetInTeams(input: {
  readonly userId: string;
  readonly market: string | undefined;
  readonly terms: readonly string[];
  readonly from?: Date | undefined;
  /** This chat alone, where they have others (WCF8): only items added from it. */
  readonly conversationId?: string | undefined;
}) {
  const { userId, market, terms, from, conversationId } = input;
  if (terms.length === 0 && from === undefined) return undefined;
  // A call digest's item says only its day, so its Doc is read for the words (R3Y4).
  const digests =
    terms.length === 0 || market === undefined
      ? { saying: [], unread: [] }
      : await callDigestsSaying({
          userId,
          market,
          from,
          says: (text) => mentionsTerms(text, terms),
        });
  const gone = await forgetTeamItemsOf(db, {
    userId,
    from,
    mentions:
      terms.length === 0 ? undefined : (text) => mentionsTerms(text, terms),
    digestsSaying: digests.saying,
    conversationId,
  }).catch((cause: unknown) => {
    logFailure("forget team items", cause);
    return undefined;
  });
  if (gone === undefined) return undefined;
  const items = gone.callItems.map((item) => ({ ...item, userId }));
  const store =
    items.length === 0
      ? { kept: [] }
      : market === undefined
        ? { kept: items.map(({ ref }) => ref) }
        : await callItemsOutOfStore({ userId, market, items });
  return {
    rows: gone.items + gone.kits,
    stayed: gone.stayed,
    kept: store.kept.length,
    unread: digests.unread.length,
  };
}

const nothingHeld: Forgotten = { document: "", removed: [], leaning: [] };

/**
 * The word they asked to forget is also an everyday word, and it went from the lines in everyday as
 * well, wherever it stood: forgetting too much is the safe side. Where it was only the everyday word
 * there, they can have it back, by their say and never by ours (the memory review's C8).
 */
const everydayOffer =
  " The word they asked to forget is also an everyday word, and it went from each line in everyday too. Where it was only that everyday word in one of those lines, and not what they asked to forget, say in the same message that you can put it back there, naming the line by its other words and never saying the word. Put nothing back until they say; when they do, put the word back with profile__correct_memory.";

const kindWord: Readonly<Record<MadeFileRow["kind"], string>> = {
  page: "page",
  document: "file",
  image: "picture",
};

/** The page as it is stored, read back through its schema. Undefined where it does not read back. */
function storedPageOf(bytes: Uint8Array) {
  try {
    const parsed = storedPageSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What forgetting leaves of one thing made for them: undefined where it never says it, the page
 * drawn again without it, or "end" where it is about it (its title or name says it) or says it
 * where it cannot be drawn again. A file's words are read back by the port that made it. Throws
 * where it cannot be read to check, which the caller holds as unread: the file is kept and the
 * receipt says it was not checked, never ended on a read that failed (SAF5).
 */
async function leftOf(
  row: MadeRow,
  stack: Stack,
  ctl: Ctl,
  terms: readonly string[]
): Promise<StoredPage | "end" | undefined> {
  if (mentionsTerms(`${row.title}\n${row.name}`, terms)) return "end";
  // A picture's words are its title and name.
  if (row.kind === "image") return undefined;
  const bytes = await stack.blob.get(row.blobKey, ctl);
  if (bytes === undefined) return undefined;
  if (row.kind === "page") {
    const page = row.format === "page" ? storedPageOf(bytes) : undefined;
    // One that is not a page of ours is not drawn again: it is read as text, and ends whole.
    if (page === undefined) {
      return mentionsTerms(new TextDecoder().decode(bytes), terms)
        ? "end"
        : undefined;
    }
    const left = pageWithoutTerms(page, terms);
    if (left === undefined) return "end";
    return JSON.stringify(left) === JSON.stringify(page) ? undefined : left;
  }
  const format = documentFormatSchema.safeParse(row.format);
  const text = format.success
    ? (await stack.document.readBack({ format: format.data, bytes }, ctl)).text
    : new TextDecoder().decode(bytes);
  return mentionsTerms(text, terms) ? "end" : undefined;
}

/** The page drawn again under its own key, and its kept card gone. Whether both held. */
async function redrawPage(
  row: MadeRow,
  stack: Stack,
  ctl: Ctl,
  page: StoredPage
) {
  try {
    await stack.blob.put(
      row.blobKey,
      new TextEncoder().encode(JSON.stringify(page)),
      { mediaType: row.mediaType },
      ctl
    );
  } catch (cause) {
    logFailure("forgotten page redrawn", cause);
    return false;
  }
  return dropPageCard({ stack, ctl, blobKey: row.blobKey });
}

/** Bytes that go now: deleted, or written over with nothing where the store will not delete them. */
async function wipe(stack: Stack, ctl: Ctl, key: string) {
  try {
    await stack.blob.delete(key, ctl);
    return;
  } catch (cause) {
    logFailure("forgotten file deleted", cause);
  }
  try {
    await stack.blob.put(key, new Uint8Array(), {}, ctl);
  } catch (cause) {
    logFailure("forgotten file wiped", cause);
  }
}

function stackOf(row: MadeRow) {
  const stack = productionComposition.stackFor(row.market, {
    asDeployment: true,
  });
  const ctl: Ctl = {
    market: row.market,
    signal: AbortSignal.timeout(15_000),
  };
  return { stack, ctl };
}

/**
 * One made thing that stops opening now: under a legal hold only its links stop; otherwise the row
 * keeps none of the words and its bytes go from the store, a page's card with it. Its name now.
 */
async function endMadeFile(input: {
  readonly row: MadeRow;
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly terms: readonly string[];
  readonly held: boolean;
  readonly now: Date;
}) {
  const { row, stack, ctl, terms, now } = input;
  if (input.held) {
    await closeMadeFileLinks(db, row.id, now);
    return withoutTerms(row.title, terms);
  }
  const title = await forgetInMadeFileRow(db, { row, terms, endAt: now });
  await wipe(stack, ctl, row.blobKey);
  if (row.kind === "page") {
    await dropPageCard({ stack, ctl, blobKey: row.blobKey });
  }
  return title;
}

/** A made thing a forget ended or drew again, by what it is called now (FGT8). */
interface MadeTouched {
  readonly row: MadeRow;
  readonly title: string;
  readonly how: "ended" | "redrawn";
}

/**
 * What became of the copies of what a forget touched (FGT8), so its one reply says only what
 * happened: each file our app made in their store, binned or still there with its link, in fixed
 * words; the chat's messages that carried each, taken back by their ids; and each thing a copy of
 * which is still in a chat, or that went out before its copies were noted, named as that.
 */
interface CopiesReached {
  /** Said word for word, one for each file of their store's: binned, or still there and why. */
  readonly storeLines: readonly string[];
  readonly binned: number;
  readonly keptInStore: number;
  /** What a message of ours still in a chat shows: past 48 hours, or not taken back. */
  readonly stillShown: readonly string[];
  /**
   * What may have a copy out whose id is not known (FGT13): nothing of where it went is noted (it
   * was made before copies were, or went by a way that notes none), or a send of it never settled.
   */
  readonly sentBefore: readonly string[];
  /** Messages of ours that carried them, each taken back on the channel's own word (FGT10). */
  readonly takenBack: number;
  /** The rows whose every copy we know of is gone, so "no longer opens" is true of them. */
  readonly gone: ReadonlySet<string>;
  /** Their copies could not be read: nothing is said to be gone that might not be. */
  readonly unread: boolean;
}

const noCopies: CopiesReached = {
  storeLines: [],
  binned: 0,
  keptInStore: 0,
  stillShown: [],
  sentBefore: [],
  takenBack: 0,
  gone: new Set(),
  unread: false,
};

/** One of their store's files, of a made thing that ended, binned or still there, in fixed words. */
function storeLine(
  outcome: "binned" | "kept" | "held",
  title: string,
  copy: { readonly provider: string | null; readonly url: string | null }
) {
  const words = controlPlane.copy.rights;
  const line =
    outcome === "binned"
      ? words.forgetStoreBinned
      : outcome === "held"
        ? words.forgetStoreHeld
        : words.forgetStoreKept;
  return line
    .replaceAll("{{title}}", title)
    .replaceAll(
      "{{store}}",
      copy.provider === "microsoft"
        ? words.forgetStoreMicrosoft
        : words.forgetStoreGoogle
    )
    .replaceAll("{{link}}", copy.url ?? "");
}

/**
 * Their store's file of a made thing, moved to the store's bin through their own connection, where
 * they can restore it for 30 days (FGT8): `drive.file` reaches only what our app made, so it can
 * never be a file of theirs. Whether it went; anything in the way keeps it, and says so.
 */
async function binStoreCopy(
  row: MadeRow,
  copy: { readonly provider: string | null; readonly ref: string },
  userId: string
) {
  const provider =
    copy.provider === "google" || copy.provider === "microsoft"
      ? copy.provider
      : undefined;
  if (provider === undefined) return false;
  const { stack } = stackOf(row);
  try {
    return await onConnectedAccount({
      userId,
      provider,
      stack,
      ability: "files.write",
      ctl: () => ({ market: row.market, signal: AbortSignal.timeout(20_000) }),
      execute: async (gated, access, call) =>
        gated.files.trash === undefined
          ? false
          : (await gated.files.trash({ access, fileId: copy.ref }, call))
              .trashed,
    });
  } catch (cause) {
    logFailure("forget store copy", cause);
    return false;
  }
}

/** Where the messages of a chat of theirs are taken back: this turn's, or a stored chat's. */
async function targetOfChat(
  conversationId: string,
  turn: TurnAttributes | undefined
): Promise<TakeBackTarget | undefined> {
  if (turn?.conversationId === conversationId) {
    return {
      conversation: turn.conversation,
      market: turn.market,
      correlationHash: turn.subjectHash,
    };
  }
  const row = await readConversationForProactive(db, conversationId).catch(
    (cause: unknown) => {
      logFailure("forget copies", cause);
      return undefined;
    }
  );
  const channel = channelIdSchema.safeParse(row?.channel);
  if (row === undefined || !channel.success) return undefined;
  return {
    conversation: {
      channel: channel.data,
      conversationId: row.providerConversationId,
      deliveryHint: row.deliveryHint ?? undefined,
    },
    market: row.market,
    correlationHash: subjectHash(channel.data, row.externalId),
  };
}

/** A page's kept card, which goes with its page: its copies are the page's, and it is never named. */
function isPageCard(row: MadeRow) {
  return row.kind === "image" && row.name === "page-card.png";
}

/**
 * Before a forget takes a row of the transcript (FGT13): every send of their made things still
 * open whose owed message has since gone is settled by the ids it went as, while the transcript
 * still holds them, so a forget that deletes that message's row still follows its copy. Nothing is
 * dropped or taken back here. A failure leaves them open, and nothing is said to be gone that might
 * not be.
 */
async function settleSendsOf(userId: string | undefined) {
  if (userId === undefined) return;
  await settleOpenSends(db, { userId }, { dropHeld: false }).catch(
    (cause: unknown) => {
      logFailure("forget copies", cause);
    }
  );
}

/**
 * Every copy of what a forget ended or drew again, reached by the id its holder gave it (FGT8):
 * their store's file of each that ended goes to the store's bin, and each chat message that carried
 * one, the pictures of a page drawn again included, since they show the words it had, is taken back
 * within 48 hours whatever its words. A send of one still held to go later is dropped first, so it
 * never goes, and one that went since it was noted is followed by its key (FGT13). A legal hold
 * keeps every copy where it is, as it keeps the record. One already taken back by the chat's own
 * step is not counted twice. A thing is gone only on a whole record: something of where it went is
 * noted, every send of it settled, and every copy ended; one with no note at all, or a send of it
 * still open, may have a copy out, and is said as that (fail closed). A page's kept card goes with
 * its page, unnamed.
 */
async function reachCopies(input: {
  readonly userId: string;
  readonly turn: TurnAttributes | undefined;
  readonly held: boolean;
  readonly touched: readonly MadeTouched[];
  /** Ids the chat's own step took back, never counted twice. */
  readonly alreadyTaken: readonly string[];
}): Promise<CopiesReached> {
  const touched = input.touched.filter(({ row }) => !isPageCard(row));
  if (touched.length === 0) return noCopies;
  const ids = touched.map(({ row }) => row.id);
  await settleOpenSends(
    db,
    { madeFileIds: ids },
    // A legal hold keeps the chat as it is, a message still to go included.
    { dropHeld: !input.held }
  ).catch((cause: unknown) => {
    logFailure("forget copies", cause);
  });
  const copies = await copiesOfMadeFiles(db, ids).catch((cause: unknown) => {
    logFailure("forget copies", cause);
    return undefined;
  });
  if (copies === undefined) {
    // Nothing is said to be gone that might not be (fail closed).
    return {
      ...noCopies,
      sentBefore: touched.map(({ title }) => title),
      unread: true,
    };
  }
  const already = new Set(input.alreadyTaken);
  const now = Date.now();
  const storeLines: string[] = [];
  let binned = 0;
  let keptInStore = 0;
  const ended: string[] = [];
  const stillShown = new Set<string>();
  const sentBefore = new Set<string>();
  const left = new Set<string>();
  const toTake = new Map<
    string,
    {
      readonly ref: string;
      readonly copyId: string;
      readonly row: MadeTouched;
    }[]
  >();
  /* oxlint-disable eslint/no-await-in-loop -- One store at a time, and there are few. */
  for (const thing of touched) {
    const { row, title, how } = thing;
    const mine = copies.filter(({ madeFileId }) => madeFileId === row.id);
    // Nothing of where it went is noted (made before copies were, or sent by a way that notes
    // none), or a send of it never settled: a copy may be out whose id is not known, so it is never
    // "gone". What is known of it is still reached.
    if (
      mine.length === 0 ||
      mine.some(({ kind, settledAt }) => kind === "send" && settledAt === null)
    ) {
      sentBefore.add(title);
      left.add(row.id);
    }
    for (const copy of mine) {
      if (copy.kind === "send" || copy.endedAt !== null) continue;
      if (copy.kind === "store") {
        if (how !== "ended") continue;
        left.add(row.id);
        if (input.held) {
          keptInStore += 1;
          storeLines.push(storeLine("held", title, copy));
          continue;
        }
        if (await binStoreCopy(row, copy, input.userId)) {
          binned += 1;
          ended.push(copy.id);
          storeLines.push(storeLine("binned", title, copy));
        } else {
          keptInStore += 1;
          storeLines.push(storeLine("kept", title, copy));
        }
        continue;
      }
      if (already.has(copy.ref)) {
        ended.push(copy.id);
        continue;
      }
      // A legal hold keeps the chat as it keeps the record, which its own line says.
      if (input.held) {
        left.add(row.id);
        continue;
      }
      if (now - copy.createdAt.getTime() > takeBackWindowMs) {
        stillShown.add(title);
        left.add(row.id);
        continue;
      }
      const chat = toTake.get(copy.conversationId) ?? [];
      chat.push({ ref: copy.ref, copyId: copy.id, row: thing });
      toTake.set(copy.conversationId, chat);
    }
  }
  let takenBack = 0;
  for (const [conversationId, items] of toTake) {
    const target = await targetOfChat(conversationId, input.turn);
    const taken =
      target === undefined
        ? undefined
        : await takeBackIds(
            target,
            items.map(({ ref }) => ref)
          ).catch((cause: unknown) => {
            logFailure("forget copies", cause);
            return undefined;
          });
    const took = new Set(taken?.taken ?? []);
    takenBack += taken?.unsent ?? 0;
    for (const item of items) {
      if (took.has(item.ref)) {
        ended.push(item.copyId);
        continue;
      }
      stillShown.add(item.row.title);
      left.add(item.row.row.id);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await endMadeFileCopies(db, ended, new Date()).catch((cause: unknown) => {
    logFailure("forget copies", cause);
  });
  return {
    storeLines,
    binned,
    keptInStore,
    stillShown: [...stillShown],
    sentBefore: [...sentBefore],
    takenBack,
    gone: new Set(
      touched.filter(({ row }) => !left.has(row.id)).map(({ row }) => row.id)
    ),
    unread: false,
  };
}

/**
 * What the reply says of each made thing (FGT8), from what became of it and of its copies: one on
 * a whole record, every copy of which is gone, "no longer opens" (FGT13); one with a file in their
 * store is said by its fixed line instead; one a copy of which is still in a chat, or that may have
 * one out whose id is not known, is said as that. A page's card goes with its page, unnamed.
 */
function madeLines(touched: readonly MadeTouched[], copies: CopiesReached) {
  const ended: string[] = [];
  const redrawn: string[] = [];
  for (const { row, title, how } of touched) {
    if (isPageCard(row)) continue;
    const named = `${kindWord[row.kind]}: ${title}`;
    if (how === "redrawn") redrawn.push(named);
    else if (copies.gone.has(row.id)) ended.push(named);
  }
  return { ended, redrawn };
}

/** How many made things a forget touched, a page's card going unnamed with its page. */
function namedCount(touched: readonly MadeTouched[]) {
  return touched.filter(({ row }) => !isPageCard(row)).length;
}

/**
 * The notes for what of the copies stays, said from what happened alone (FGT8). Of one whose copies
 * could not all be followed (FGT13), only what is true whether or not anything of it went, and
 * whatever of it was taken back: that anything of it that went may still be out.
 */
function copiesNote(copies: CopiesReached) {
  return `${
    copies.storeLines.length > 0
      ? ` Say too, in the same message, word for word: ${copies.storeLines.map((line) => `"${line}"`).join(" ")}`
      : ""
  }${
    copies.stillShown.length > 0
      ? ` Say too, in the same message, that what you sent of each in stillShown is still in a chat of theirs, since the app only lets you take back the last 48 hours or would not take it back just now, so they can delete it themselves; never say it no longer opens.`
      : ""
  }${
    copies.sentBefore.length > 0
      ? ` Say too, in the same message, that anything of each in sentBefore that already went to them may still be in a chat of theirs or in their Drive, since not every copy of it could be followed, so they can delete it there if they see it; never say it no longer opens.`
      : ""
  }`;
}

/**
 * Everything made for them that says it, made before they asked (decision PR12; the founders'
 * rule that forgetting takes effect at once everywhere, copies included). A page that says it in
 * passing is drawn again without it, under its own link and its own time, and its kept card goes,
 * so the next is drawn from what it says now. A page, file or picture about it (its title or name
 * says it), one that says it and cannot be drawn again, and one that cannot be read to check stop
 * opening there and then: the row keeps none of its words and the bytes go from the store. A
 * legal hold keeps each as it was, and only its links stop. Copies of their memory page are drawn
 * again from the record instead (`refreshMemoryCopies`). Each is named back by what it is called
 * now, a page's card going with its page unnamed.
 */
async function forgetInMadeFiles(input: {
  readonly userId: string;
  readonly terms: readonly string[];
  readonly held: boolean;
  /**
   * Only what was made from this moment on: the second look, once the work about it has stopped,
   * at anything a job made while the first look ran (F47).
   */
  readonly since?: Date | undefined;
}) {
  const { terms, held } = input;
  const now = new Date();
  /** What ended or was drawn again, so its copies are reached and it is said truly (FGT8). */
  const touched: MadeTouched[] = [];
  /** The file names of what ended, so the receipt can say what a vendor still keeps (SNA5). */
  const endedNames: string[] = [];
  /** How many could not be read to check: each kept, and the receipt says so (SAF5). */
  let unread = 0;
  if (terms.length === 0) return { touched, endedNames, unread };
  const rows =
    input.since === undefined
      ? await madeFilesThatMightSay(db, {
          userId: input.userId,
          terms,
          now,
        })
      : await madeFilesMadeSince(db, {
          userId: input.userId,
          from: input.since,
          now,
        });
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time, and there are few. */
  for (const row of rows) {
    if (row.kind === "page" && isMemoryCopy(row.name)) continue;
    const { stack, ctl } = stackOf(row);
    try {
      const read = await readOrHold(() => leftOf(row, stack, ctl, terms));
      if (read.state === "unread") {
        logFailure("forgotten file checked", read.cause);
        unread += 1;
        continue;
      }
      if (read.state === "absent") continue;
      const left = read.value;
      if (
        !held &&
        left !== "end" &&
        (await redrawPage(row, stack, ctl, left))
      ) {
        await forgetInMadeFileRow(db, { row, terms });
        touched.push({ row, title: row.title, how: "redrawn" });
        continue;
      }
      const title = await endMadeFile({ row, stack, ctl, terms, held, now });
      touched.push({ row, title, how: "ended" });
      endedNames.push(row.name);
    } catch (cause) {
      logFailure("forgotten file", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { touched, endedNames, unread };
}

/**
 * Everything made for them in a stretch of time (B4), or only what of it says one of the terms:
 * each stops opening, as one about it does. Their memory page's copies are drawn again instead.
 * With terms, one that cannot be read to check is kept and counted as unread (SAF5).
 */
async function forgetMadeInAStretch(input: {
  readonly userId: string;
  readonly from: Date;
  readonly conversationId: string | undefined;
  readonly terms: readonly string[];
  readonly held: boolean;
}) {
  const now = new Date();
  const touched: MadeTouched[] = [];
  const endedNames: string[] = [];
  let unread = 0;
  const rows = await madeFilesMadeSince(db, {
    userId: input.userId,
    from: input.from,
    now,
    conversationId: input.conversationId,
  });
  /* oxlint-disable eslint/no-await-in-loop -- One file at a time, and there are few. */
  for (const row of rows) {
    if (row.kind === "page" && isMemoryCopy(row.name)) continue;
    const { stack, ctl } = stackOf(row);
    try {
      if (input.terms.length > 0) {
        const read = await readOrHold(() =>
          leftOf(row, stack, ctl, input.terms)
        );
        if (read.state === "unread") {
          logFailure("forgotten file checked", read.cause);
          unread += 1;
          continue;
        }
        if (read.state === "absent") continue;
      }
      const title = await endMadeFile({
        row,
        stack,
        ctl,
        terms: input.terms,
        held: input.held,
        now,
      });
      touched.push({ row, title, how: "ended" });
      endedNames.push(row.name);
    } catch (cause) {
      logFailure("forgotten file", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { touched, endedNames, unread };
}

/** Counts by store, said once a forget is done, as points with no words (`forget.rows`). */
/**
 * The search copies of the lines a forget took (MS item 6, WMS3): the vectors of every wording the
 * document no longer holds go now, whatever model made them, and a copy still there afterwards is
 * a failure on the record. The document's own write sweeps them too; this one is counted.
 */
async function searchCopiesGone(
  key: string,
  memory: { readonly document: string; readonly removed: readonly unknown[] },
  masked: number,
  before: readonly string[] | undefined,
  failed: Set<ForgetIncomplete>
) {
  if (memory.removed.length === 0 && masked === 0) return 0;
  const swept = await forgetVectors(key, memory.document, before);
  // A search copy left, or a sweep that failed, is named on the receipt (finding 45).
  if (swept === undefined) failed.add("search_copies");
  if (swept && swept.left > 0) {
    logFailure("forget memory vectors", new Error("search copies left"));
    failed.add("search_copies");
  }
  return swept?.removed ?? 0;
}

class Reached {
  readonly byStore = new Map<ForgetStore, number>();
  readonly substringOnly = new Map<ForgetStore, number>();

  add(store: ForgetStore, rows: number | undefined) {
    if (rows === undefined || rows <= 0) return;
    this.byStore.set(store, (this.byStore.get(store) ?? 0) + rows);
  }

  shadow(store: ForgetStore, rows: number) {
    if (rows <= 0) return;
    this.substringOnly.set(store, (this.substringOnly.get(store) ?? 0) + rows);
  }

  rows(stores: readonly ForgetStore[]) {
    return stores.reduce(
      (sum, store) => sum + (this.byStore.get(store) ?? 0),
      0
    );
  }

  /**
   * One point a store reached, with how it was matched: by word, or by a stretch of time
   * (`window`), which matches no word. The rows a desk kept because they held the letters and not
   * the word are the old rule's shadow (`substring`), which is how its real over-reach is measured.
   */
  emit(market: string | undefined, rule: "word" | "window") {
    if (market === undefined) return;
    for (const [kind, rows] of this.byStore) {
      traceMetric("forget.rows", rows, { kind, market, result: rule });
    }
    for (const [kind, rows] of this.substringOnly) {
      traceMetric("forget.rows", rows, { kind, market, result: "substring" });
    }
  }
}

/** A small count as its bucket (`countBuckets` in `core/telemetry/counters.ts`). */
function countBucket(count: number) {
  if (count <= 0) return "0";
  if (count === 1) return "1";
  return count <= 5 ? "2_5" : "gt_5";
}

/**
 * The stores counted as "elsewhere" on a receipt: what is not memory, messages or files. A mail
 * they wrote to their agent is one of their messages, whose line is counted as one where it went or
 * lost a word, so what its row kept for an answer is never counted again (SXR9).
 */
const elsewhereStores = forgetStores.filter(
  (store) =>
    store !== "memory" &&
    store !== "moments" &&
    store !== "messages" &&
    store !== "made_files" &&
    store !== "memory_page" &&
    store !== "mail_messages"
);

async function ownOf(userId: string | undefined, workspaceId: string) {
  if (userId === undefined) {
    return { emails: [], phones: [], handles: [] } satisfies OwnIdentifiers;
  }
  return ownIdentifiersOf(db, { userId, workspaceId }).catch(
    (cause: unknown): OwnIdentifiers => {
      logFailure("own identifiers", cause);
      return { emails: [], phones: [], handles: [] };
    }
  );
}

/**
 * Their other chats of their own (a linked channel, never a group, where others' words are), each
 * with a session still live: one whose newest turn did not end it.
 */
async function otherLiveChats(userId: string, conversationId: string) {
  const chats = await ownChatsOf(userId);
  const live = await Promise.all(
    chats
      .filter(({ id }) => id !== conversationId)
      .map(async (chat) => ((await sessionLiveAt(db, chat.id)) ? [chat] : []))
  );
  return live.flat();
}

/** Their own chats, on every channel, and never a group's. */
async function ownChatsOf(userId: string) {
  const chats = await conversationsOfUser(db, userId);
  const own = await Promise.all(
    chats.map(async (chat) =>
      (await groupOfConversation(db, chat.id)) === undefined ? [chat] : []
    )
  );
  return own.flat();
}

/**
 * The session that heard it goes as soon as its turn is over: the next message starts a new one.
 * So does every other live session of theirs, which holds what it heard there word for word
 * (MemLeak: kept correlated text recovers 18.3%). Counted first, on this turn as a bucket
 * (`forget_sessions`), then each is retired, so its next message starts a new session told only
 * the lines still kept, and ended now where a tool's `to` can reach its channel, which also stops
 * what it was running, as this one's end does (MEM-FORGET-EDGES, the memory review's I8).
 */
async function retireTheSession(
  turn: TurnAttributes | undefined,
  terms: readonly string[],
  elsewhere: {
    readonly userId: string | undefined;
    readonly to: ScheduleToFn | undefined;
    /** Whose words: a line of code's a turn in flight began before this goes without them (OH12). */
    readonly workspaceId: string;
  }
) {
  if (!turn) return;
  noteForgottenWords(turn.turnKey, terms, elsewhere.workspaceId);
  // The next message starts a new session. See `lastTurnEndedTheSession`.
  await recordTurnProgress(db, turn.turnKey, {
    tags: { session_retired: "forgot" },
  });
  if (elsewhere.userId === undefined) return;
  const others = await otherLiveChats(
    elsewhere.userId,
    turn.conversationId
  ).catch((cause: unknown) => {
    logFailure("forget other sessions", cause);
    return [];
  });
  recordTag(turn.turnKey, "forget_sessions", countBucket(others.length));
  const { to } = elsewhere;
  await Promise.all(
    others.map(async (chat) => {
      await retireSessionOf(db, { conversationId: chat.id, reason: "forgot" });
      if (to) await endSessionAt(to, chat.channel, chat.id);
    })
  ).catch((cause: unknown) => {
    logFailure("forget other sessions", cause);
  });
}

/** Which scripts the words to forget were given in, as a code: whether a spelling hint is heeded. */
function scriptsOf(terms: readonly string[]) {
  const nonLatin = terms.filter((term) =>
    /[^\p{Script=Latin}\P{L}]/u.test(term)
  ).length;
  if (nonLatin === 0) return "latin";
  return nonLatin === terms.length ? "non_latin" : "both";
}

/**
 * Work still running about it stops at once, as `forgetInErrands` stops it, but first: the jobs
 * whose words say it end as `erased`. How many stopped. Never throws.
 */
async function stopWorkAbout(input: {
  readonly userId: string;
  readonly terms: readonly string[];
  readonly to?: ScheduleToFn | undefined;
}) {
  try {
    const roots = await openRootsMentioning(db, {
      userId: input.userId,
      terms: input.terms,
    });
    if (roots.length === 0) return 0;
    const stopped = await cancelTasks(input.to, roots, "erased");
    return new Set(stopped.map(({ rootId }) => rootId)).size;
  } catch (cause) {
    logFailure("forget stops work", cause);
    return 0;
  }
}

export async function forgetWhatTheyAsked(input: {
  readonly key: string;
  readonly auth: SessionAuth;
  readonly backend: MemoryDocumentBackend;
  readonly workspaceId: string;
  readonly about: readonly string[];
  readonly indexes: readonly number[];
  readonly leaning: readonly number[];
  readonly signal: AbortSignal;
  /** How they asked. Left out, it is one thing and its words, as "forget X" always was. */
  readonly scope?: ForgetScope | undefined;
  /** A tool's way to reach another channel, to end their sessions there now (MEM-FORGET-EDGES). */
  readonly to?: ScheduleToFn | undefined;
}) {
  const scope = input.scope ?? { kind: "it" };
  // What this process kept of their reads goes first, every kind of it: a search or a day of their
  // calendar can say what they asked to forget (SXS2-S1-1).
  const asking = userIdOf(input.auth);
  if (asking !== undefined) {
    await dropHeldReadsOf({
      userId: asking,
      known: [turnAttributes(input.auth)?.subjectHash],
      why: "forget",
    });
  }
  if (scope.kind === "since" || scope.kind === "this_conversation") {
    return forgetAStretch({ ...input, scope });
  }
  const startedAt = new Date();
  const turn = turnAttributes(input.auth);
  const userId = userIdOf(input.auth);
  // Where each made thing's sends went, read while the transcript still holds it (FGT13).
  await settleSendsOf(userId);
  const ruleNamed = await namedARule(turn);
  // Read now: the forget takes the words out of this request's own message too (C2-4).
  const ledgersAsked = await ledgersTheyNamed(turn, input.about);
  const own = await ownOf(userId, input.workspaceId);
  const modelTerms = forgettableTerms(input.about);
  const whole = scope.kind === "everything_about";
  const reached = new Reached();
  const vectorsBefore = await vectorKeysOf(input.key);
  const memory = (await editMemoryDocument(
    input.backend,
    input.key,
    input.signal,
    (content) => {
      const options = {
        indexes: input.indexes,
        leaning: input.leaning,
        namedARule: ruleNamed,
        whole,
      };
      const first = forgetInDocument(content, {
        ...options,
        terms: modelTerms,
      });
      // Her email and number, read from the lines that went, go with her (ON-FORGET-STORES).
      const found = identifiersToForget(first.removed, own);
      if (found.length === 0) {
        return { ...first, terms: modelTerms, identifiers: found };
      }
      const terms = withIdentifiers(
        modelTerms,
        found.map(({ value }) => value)
      );
      return {
        ...forgetInDocument(content, { ...options, terms }),
        terms,
        identifiers: found,
      };
    }
  )) ?? { ...nothingHeld, terms: modelTerms, identifiers: [] };
  const { terms } = memory;
  const failed = new Set<ForgetIncomplete>();
  reached.add("memory", memory.removed.length + (memory.masked ?? 0));
  reached.add(
    "search_copies",
    await searchCopiesGone(
      input.key,
      memory,
      memory.masked ?? 0,
      vectorsBefore,
      failed
    )
  );
  // Something coming up that they named goes whole, wherever it is kept, so no line follows it.
  reached.add(
    "moments",
    await forgetMomentsAbout({
      workspaceId: input.workspaceId,
      terms,
      removed: memory.removed.filter((entry) => entry.moment !== undefined)
        .length,
      market: turn?.market,
    }).catch((cause: unknown) => {
      logFailure("forget moments", cause);
      failed.add("moments");
      return 0;
    })
  );
  const held = await heldForForget(turn, userId);
  // What we sent them about it comes off their screen too, read before the words go (BD10).
  const chat =
    turn === undefined
      ? undefined
      : await takeBackOurMessagesAbout({ turn, terms, held, whole });
  // The mail they wrote to their agent, read before the words go, since its row goes with its line.
  const mail = await mailTheyWrote(userId);
  const words =
    userId === undefined
      ? undefined
      : await forgetWords(db, {
          userId,
          workspaceId: input.workspaceId,
          terms,
          keepTranscript: held,
          whole:
            whole && turn !== undefined
              ? { askingTurnKey: turn.turnKey }
              : undefined,
        });
  reached.add("messages", words?.messages);
  // Under counsel's hold a held send that says it is closed, never sent, and kept as the record
  // is: counted on `forget.rows` with the messages, and on no receipt line (SXR14).
  reached.add("messages", words?.heldClosed);
  // And what its row keeps for an answer by email: nothing that names it goes in one (SXR9).
  reached.add(
    "mail_messages",
    await forgetMailTheyWrote({ userId, before: mail, terms, held, failed })
  );
  // Work still running about it stops before anything made is looked at, so no job about it can
  // make a page after the look below; a job's file written after this stop is refused at its row
  // (`createMadeFile`), and one that landed while the look ran is caught by the second look (F47).
  const stoppedEarly =
    userId === undefined
      ? 0
      : await stopWorkAbout({ userId, terms, to: input.to });
  // Their memory page's copies go along at once, so nothing forgotten is left in one (PR10).
  if (userId !== undefined) {
    await refreshMemoryCopies(userId).catch((cause: unknown) => {
      logFailure("memory copies", cause);
      failed.add("memory_copies");
    });
  }
  // A file of theirs they sent someone stays with that person: read before their own copy goes,
  // so the answer can say so and how to take it back (A19).
  const keptCopies =
    userId === undefined
      ? ""
      : await keptCopiesNote(userId, terms).catch((cause: unknown) => {
          logFailure("people forget", cause);
          failed.add("sent_copies");
          return "";
        });
  // And so does everything else made for them that says it (PR12).
  const made =
    userId === undefined
      ? undefined
      : await forgetInMadeFiles({ userId, terms, held }).catch(
          (cause: unknown) => {
            logFailure("made files", cause);
            failed.add("made_files");
            return undefined;
          }
        );
  reached.add("made_files", namedCount(made?.touched ?? []));
  if ((made?.unread ?? 0) > 0) failed.add("made_files");
  // And a code workspace about it, whole, since a sealed copy cannot be searched for it: its
  // machines end, and its copies, kept originals and key go (HX67). Read before the jobs' own words
  // lose it below, or nothing would match. It never throws.
  const workspaces =
    userId !== undefined && turn !== undefined
      ? await forgetWorkspacesAbout({
          userId,
          terms,
          held,
          market: turn.market,
          stopJobs: stopJobsUsingFiles(input.to),
        })
      : undefined;
  reached.add("workspaces", workspaces?.projects);
  // The originals kept where a job was about it went as theirs, counted as files they sent, never
  // as a project's copies (SF10).
  for (const code of workspaces?.incomplete ?? []) {
    failed.add(code === "their_files" ? "their_files" : "code_projects");
  }
  // And every file they sent that was kept for code, in every chat its messages reach, since what
  // is inside a file cannot be searched for it; a project a job used after one came goes too (SF6).
  const theirFiles = await forgetTheirFilesOf({
    userId,
    turn,
    held,
    terms,
    to: input.to,
  });
  theirFiles.incomplete.forEach((code) => failed.add(code));
  reached.add("workspaces", theirFiles.files + theirFiles.code.projects);
  const theirFilesGone = (workspaces?.theirFiles ?? 0) + theirFiles.files;
  const theirFilesFrom = placeOfTheirFiles(
    [...(workspaces?.theirFilesFrom ?? []), ...theirFiles.from],
    turn?.conversationId
  );
  reached.add("workspaces", workspaces?.theirFiles);
  const stoppedForFiles =
    (workspaces?.stoppedForFiles ?? 0) + theirFiles.stoppedJobs;
  // And the recipes about it: each ends at once and goes, its runs with it (HX81).
  if (userId !== undefined) {
    const recipes = await forgetInRecipes(db, {
      userId,
      terms,
      held,
      now: Date.now(),
    }).catch((cause: unknown) => {
      logFailure("forget recipes", cause);
      failed.add("recipes");
      return undefined;
    });
    reached.add("recipes", recipes?.ended);
  }
  // And the work about it: a job still running stops, and errands, kept picks and offers lose it.
  const errands =
    userId === undefined
      ? undefined
      : await forgetInErrands({ userId, terms, held });
  reached.add("errands", errands?.scrubbed);
  // And an offer of ours that holds a line that went, word for word, as a reminder offered before
  // a day holds its note (SXS2-5): where the line went by its number, their words may not say it.
  reached.add(
    "errands",
    await forgetTheirOffers({
      userId,
      remembered: wordingsOf(memory.removed),
      held,
      failed,
    })
  );
  // Nothing of it stays where they look: a board that stands is drawn again from the rows that just
  // lost it, or comes down when the work it held has stopped (QM5).
  if (turn) boardSoon(turn.conversationId);
  const team =
    userId !== undefined && !held
      ? await forgetInRowsOfTheirs({
          userId,
          terms,
          reached,
          market: turn?.market,
        })
      : undefined;
  if (team?.desks === true) failed.add("desks");
  // And the watches about it: each stops at once, a chaser's draft with it, and goes (XA8).
  const watches =
    userId === undefined
      ? undefined
      : await forgetInMonitors(db, {
          scope: accessScopeForUser(`better-auth:${userId}`),
          terms,
          held,
          now: Date.now(),
        }).catch((cause: unknown) => {
          logFailure("forget watches", cause);
          failed.add("monitors");
          return undefined;
        });
  reached.add("monitors", watches?.stopped);
  // And their automations about it: each stops at once and goes, its runs with it (AT13).
  const automationsAbout =
    userId === undefined
      ? undefined
      : await forgetInAutomations(db, {
          userId,
          terms,
          held,
          now: Date.now(),
        }).catch((cause: unknown) => {
          logFailure("forget automations", cause);
          failed.add("automations");
          return undefined;
        });
  reached.add("automations", automationsAbout?.stopped);
  // And what their routines carry from run to run about it: a kept state and each run's outcome
  // go, so the next run cannot act on it (the forgetting sweep). Counted with the automations.
  if (!held) {
    const routineState = await forgetInRoutineState(db, {
      workspaceId: input.workspaceId,
      terms,
    }).catch((cause: unknown) => {
      logFailure("forget routine state", cause);
      failed.add("routine_state");
      return undefined;
    });
    reached.add(
      "automations",
      (routineState?.states ?? 0) + (routineState?.outcomes ?? 0)
    );
  }
  // The second look: anything a job about it made while the first ran (F47).
  const madeSince =
    userId === undefined
      ? undefined
      : await forgetInMadeFiles({
          userId,
          terms,
          held,
          since: startedAt,
        }).catch((cause: unknown) => {
          logFailure("made files since", cause);
          failed.add("made_files");
          return undefined;
        });
  reached.add("made_files", namedCount(madeSince?.touched ?? []));
  if ((madeSince?.unread ?? 0) > 0) failed.add("made_files");
  // Every copy of what they touched, by its holder's own id (FGT8): their store's file binned,
  // the messages that carried each taken back, what stays said as staying.
  const touched = [...(made?.touched ?? []), ...(madeSince?.touched ?? [])];
  const copies =
    userId === undefined
      ? noCopies
      : await reachCopies({
          userId,
          turn,
          held,
          touched,
          alreadyTaken: chat?.taken ?? [],
        });
  // "Forget my bookings": only their own words in this request take a ledger whole (C2-4).
  const ledgers = await forgetLedgersTheyNamed({
    named: ledgersAsked,
    userId,
    workspaceId: input.workspaceId,
    held,
  });
  reached.add(
    "bookings",
    (ledgers?.bookings ?? 0) + (ledgers?.appointments ?? 0)
  );
  await retireTheSession(turn, terms, {
    userId,
    to: input.to,
    workspaceId: input.workspaceId,
  });
  reached.emit(turn?.market, "word");
  const everyday = memory.everyday ?? [];
  if (turn) {
    traceMetric("forget.identifiers_added", 1, {
      class: countBucket(memory.identifiers.length),
      market: turn.market,
    });
    // Codes on the turn, never the words: the scripts the words came in, which shows whether the
    // spelling hint is heeded, and how many lines lost an everyday word (MEM-FORGET-EDGES).
    recordTag(turn.turnKey, "forget_scripts", scriptsOf(modelTerms));
    recordTag(turn.turnKey, "forget_everyday", countBucket(everyday.length));
  }
  const leaning = memory.leaning.map(
    (entry) => `${String(entry.index)}: ${entry.text}`
  );
  const work = words?.work ?? [];
  const reminders = words?.reminders.map(({ says }) => says) ?? [];
  const { ended, redrawn } = madeLines(touched, copies);
  const endedNames = [
    ...(made?.endedNames ?? []),
    ...(madeSince?.endedNames ?? []),
  ];
  const stoppedJobs = stoppedEarly + (errands?.stoppedJobs ?? 0);
  // An automation is a standing watch of theirs too, so it is counted with them.
  const stoppedWatches =
    (watches?.stopped ?? 0) + (automationsAbout?.stopped ?? 0);
  const alsoForgot = [...new Set(memory.identifiers.map(({ kind }) => kind))];
  const receipt: ForgetReceipt = {
    scope: scope.kind,
    memories: memory.removed.length,
    messages: words?.messages ?? 0,
    files: namedCount(touched),
    elsewhere: reached.rows(elsewhereStores),
    code: {
      projects: (workspaces?.projects ?? 0) + theirFiles.code.projects,
      machines: (workspaces?.machines ?? 0) + theirFiles.code.machines,
      files: (workspaces?.files ?? 0) + theirFiles.code.files,
    },
    stoppedJobs,
    theirFiles: theirFilesGone,
    theirFilesFrom,
    stoppedForFiles,
    takenBackFromChat: (chat?.unsent ?? 0) + copies.takenBack,
    stillInChat: chat?.kept ?? 0,
    editedInChat: chat?.edited ?? 0,
    binnedInStore: copies.binned,
    keptInStore: copies.keptInStore,
    alsoForgot,
    incomplete: [
      ...failed,
      ...(copies.unread ? (["made_files"] as const) : []),
    ],
    held,
    teamKept: team?.teamKept ?? 0,
    teamUnread: team?.teamUnread ?? 0,
  };
  return {
    forgotten: memory.removed.length,
    leaning,
    everyday:
      everyday.length > 0
        ? everyday.map((entry) => `${String(entry.index)}: ${entry.text}`)
        : undefined,
    work,
    reminders,
    ended,
    redrawn,
    stillShown: copies.stillShown,
    sentBefore: copies.sentBefore,
    stoppedJobs,
    stoppedWatches,
    takenBackFromChat: (chat?.unsent ?? 0) + copies.takenBack,
    stillInChat: chat?.kept ?? 0,
    receipt,
    next: `${whatToSay({
      leaning: leaning.length > 0,
      work: work.length > 0,
      reminders: reminders.length > 0,
      made: ended.length + redrawn.length > 0,
      alsoForgot,
    })}${copiesNote(copies)}${incompleteNote(receipt.incomplete)}${heldNote(held)}${whatToSayOfCode(receipt.code)}${theirFilesNote(theirFilesGone, theirFilesFrom, true)}${stoppedForFilesNote(stoppedForFiles, "topic", held)}${everyday.length > 0 ? everydayOffer : ""}${stoppedJobs > 0 ? " Say too, in the same message, that the work you had running about it has stopped." : ""}${stoppedWatches > 0 ? " Say too, in the same message, that what you were watching about it has stopped." : ""}${(reached.byStore.get("care_reminders") ?? 0) > 0 ? " Say too, in the same message, that the reminder you sent them about it has stopped." : ""}${teamKeptNote(team?.teamKept ?? 0)}${teamUnreadNote(team?.teamUnread ?? 0)}${editedNote(chat?.edited ?? 0)}${takenBackNote((chat?.unsent ?? 0) + copies.takenBack)}${stillInChatNote(chat?.kept ?? 0)}${(reached.byStore.get("bookings") ?? 0) > 0 ? " Say too, in the same message, that their bookings and appointments are gone from here with their reminders, and that one already made with a place still stands there until they cancel it." : ""}${keptAtVendorNote(endedNames)}${keptCopies}`,
  };
}

/**
 * The fixed line for each person still holding a copy of a file of theirs this forget takes (A19),
 * as a note to say it word for word. Empty when they sent none.
 */
async function keptCopiesNote(userId: string, terms: readonly string[]) {
  const receivers = await receiversHoldingCopies(userId, terms);
  if (receivers.length === 0) return "";
  const { copy, fill } = await peopleCopy();
  const lines = await Promise.all(
    receivers.map(async (receiverUserId) => {
      const who = await labelOf(userId, receiverUserId);
      return fill(copy.forgotKeptCopy, {
        who,
        say: who.replace(/^@/u, "").toLowerCase(),
      });
    })
  );
  return ` Say too, in the same message, word for word: ${lines.map((line) => `"${line}"`).join(" ")}`;
}

/**
 * The rows of theirs a forget reaches by word, all held back by a legal hold: what they carry in
 * groups, the investor and money desks (whole words only, the old rule's matches counted in
 * shadow), action cards, trips, and since ON-FORGET-STORES what was filed from their mail, their
 * care reminders and circle asks, and the work desk's drafts and cards.
 */
async function forgetInRowsOfTheirs(input: {
  readonly userId: string;
  readonly terms: readonly string[];
  readonly reached: Reached;
  readonly market: string | undefined;
}) {
  const { userId, terms, reached } = input;
  // Each pass never stops the others: a failure is logged, counts nothing, and is named on the
  // receipt as a desk not reached, so the forget never reads whole (finding 45).
  let desks = false;
  // A poll, a split or a reminder in a group goes whole (GR16).
  reached.add(
    "groups",
    await forgetInGroupRows(db, {
      userId,
      mentions: (text) => mentionsTerms(text, terms),
    }).catch((cause: unknown) => {
      logFailure("forget groups", cause);
      desks = true;
      return undefined;
    })
  );
  // The investor desk's decks, chases, portfolio and thesis that name it (8G, IV9).
  const investors = await forgetInInvestorDesk(userId, terms).catch(
    (cause: unknown) => {
      logFailure("forget investor desk", cause);
      desks = true;
      return undefined;
    }
  );
  reached.add("investor_desk", investors?.deleted);
  reached.shadow("investor_desk", investors?.substringOnly ?? 0);
  // The money desk's rows and invoices that name it (9B, MO12).
  const money = await forgetInMoneyDesk(userId, terms).catch(
    (cause: unknown) => {
      logFailure("forget money desk", cause);
      desks = true;
      return undefined;
    }
  );
  reached.add("money_desk", money?.deleted);
  reached.shadow("money_desk", money?.substringOnly ?? 0);
  // The cards and voice lists that show it, which hold someone else's words about it (AC9).
  reached.add(
    "action_cards",
    await forgetInActionCards(db, { userId, terms }).catch((cause: unknown) => {
      logFailure("forget cards", cause);
      desks = true;
      return undefined;
    })
  );
  // A trip that names it, with its receipts and its pinned itinerary (9C, TR10).
  reached.add(
    "trips",
    await forgetTripsAbout({ userId, terms }).catch((cause: unknown) => {
      logFailure("forget trips", cause);
      desks = true;
      return undefined;
    })
  );
  // What was filed from their mail that names it (ON-FORGET-STORES).
  reached.add(
    "filed_items",
    await forgetInFiledItems(db, { userId, terms }).catch((cause: unknown) => {
      logFailure("forget filed", cause);
      desks = true;
      return undefined;
    })
  );
  // Their care reminders and the asks they made in a circle (ON-FORGET-STORES).
  const circles = await forgetInCircleRows(db, { userId, terms }).catch(
    (cause: unknown) => {
      logFailure("forget circles", cause);
      desks = true;
      return undefined;
    }
  );
  reached.add("care_reminders", circles?.careReminders);
  reached.add("circle_asks", circles?.circleAsks);
  // The work desk's drafts and cards (ON-FORGET-STORES).
  const work = await forgetInWorkDesk(userId, terms).catch((cause: unknown) => {
    logFailure("forget work desk", cause);
    desks = true;
    return undefined;
  });
  reached.add("work_desk", (work?.drafts ?? 0) + (work?.cards ?? 0));
  // What they added to a team that names it, such as a call digest titled with an account, or a
  // kit whose template, voice or forbidden words say it (TMK9, RTP1).
  const team = await forgetInTeams({ userId, terms, market: input.market });
  reached.add("team_items", team?.rows);
  // An order they follow whose store, items or facts say it (C3, PU-8).
  reached.add(
    "followed_orders",
    (
      await forgetInFollowedOrders(db, { userId, terms }).catch(
        (cause: unknown) => {
          logFailure("forget followed orders", cause);
          desks = true;
          return undefined;
        }
      )
    )?.removed
  );
  return {
    teamKept: team?.kept ?? 0,
    teamUnread: team?.unread ?? 0,
    desks,
  };
}

/** Every wording the lines of what was remembered that went had, each line's earlier ones too. */
function wordingsOf(removed: Forgotten["removed"]) {
  return removed.flatMap((entry) => [
    entry.text,
    ...entry.earlier.map(({ text }) => text),
  ]);
}

/**
 * The offers of ours a forget reaches (`forgetOffersOf`; SXS2-5, SXSY2-10). Never throws: where
 * they cannot be read, the receipt names them as not reached, so the forget never reads whole
 * (finding 45).
 */
async function forgetTheirOffers(input: {
  readonly userId: string | undefined;
  readonly stretch?: Parameters<typeof forgetOffersOf>[1]["stretch"];
  readonly remembered: readonly string[];
  readonly held: boolean;
  readonly failed: Set<ForgetIncomplete>;
}) {
  if (input.userId === undefined) return 0;
  return forgetOffersOf(db, {
    userId: input.userId,
    stretch: input.stretch,
    remembered: input.remembered,
    held: input.held,
    now: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("forget offers", cause);
    input.failed.add("offers");
    return 0;
  });
}

/**
 * A stretch of time (B4): "forget everything since yesterday", in every chat of theirs, or "forget
 * this conversation", in this one. Every message from then on goes, ours taken back from their
 * screen where the channel lets us, every line remembered from then goes (a rule of theirs is asked
 * about, as always), every page and file made since stops opening, and every offer of ours made
 * since goes, whose words may copy theirs. With words given, only what says one of them. Things
 * they set up then (a reminder, a watch, an automation) stay: those are theirs to stop by name, as
 * "forget X" reaches them. The session that heard it goes.
 */
async function forgetAStretch(input: {
  readonly key: string;
  readonly auth: SessionAuth;
  readonly backend: MemoryDocumentBackend;
  readonly workspaceId: string;
  readonly about: readonly string[];
  readonly signal: AbortSignal;
  readonly scope: Extract<ForgetScope, { readonly from: Date }>;
  readonly to?: ScheduleToFn | undefined;
}) {
  const { scope } = input;
  const turn = turnAttributes(input.auth);
  const userId = userIdOf(input.auth);
  // Where each made thing's sends went, read before the stretch's messages go (FGT13).
  await settleSendsOf(userId);
  const ruleNamed = await namedARule(turn);
  const terms = forgettableTerms(input.about);
  const conversationId =
    scope.kind === "this_conversation" ? turn?.conversationId : undefined;
  const reached = new Reached();
  const mark =
    userId === undefined
      ? { high: undefined, complete: true }
      : await memoryHighSince(db, {
          userId,
          from: scope.from,
          conversationId,
        }).catch((cause: unknown) => {
          logFailure("memory mark", cause);
          return { high: undefined, complete: false };
        });
  const vectorsBefore = await vectorKeysOf(input.key);
  const memory =
    mark.high === undefined
      ? nothingHeld
      : ((await editMemoryDocument(
          input.backend,
          input.key,
          input.signal,
          (content) => {
            const high = mark.high ?? Number.POSITIVE_INFINITY;
            const since = memoryEntries(content)
              .filter(
                (entry) =>
                  entry.index > high &&
                  (terms.length === 0 ||
                    [entry.text, ...entry.earlier.map(({ text }) => text)].some(
                      (text) => mentionsTerms(text, terms)
                    ))
              )
              .map(({ index }) => index);
            return forgetInDocument(content, {
              indexes: since,
              terms: [],
              namedARule: ruleNamed,
            });
          }
        )) ?? nothingHeld);
  reached.add("memory", memory.removed.length);
  const failed = new Set<ForgetIncomplete>();
  reached.add(
    "search_copies",
    await searchCopiesGone(input.key, memory, 0, vectorsBefore, failed)
  );
  const momentsGone = memory.removed.filter(
    (entry) => entry.moment !== undefined
  ).length;
  reached.add(
    "moments",
    await forgetMomentsAbout({
      workspaceId: input.workspaceId,
      terms: [],
      removed: momentsGone,
      market: turn?.market,
    }).catch((cause: unknown) => {
      // Not counted as gone: the receipt names it (finding 45).
      logFailure("forget moments", cause);
      failed.add("moments");
      return 0;
    })
  );
  const held = await heldForForget(turn, userId);
  // A second look of theirs ends with the stretch, unsaid, whatever it was about (SLK12).
  if (userId !== undefined) {
    await stopSecondLooksFor(
      conversationId === undefined
        ? { userIds: [userId], by: "forget" }
        : { conversationIds: [conversationId], by: "forget" },
      input.to
    );
  }
  // A grave-news reading is deleted with the conversation it came from, as /trust says: its
  // hold on unasked warmth goes with it (finding 270). Read while the stretch's messages are still
  // there, since a hold from before 0071 is matched to its chat by them (B2V20).
  if (userId !== undefined && !held) {
    await clearWarmthHold(db, {
      userId,
      from: scope.from,
      conversationId,
    }).catch((cause: unknown) => {
      logFailure("forget warmth hold", cause);
    });
  }
  // Ours comes off their screen first, read while the transcript still holds the ids (BD10).
  const chat =
    turn === undefined
      ? undefined
      : await takeBackOurMessagesSince({
          turn,
          from: scope.from,
          terms,
          held,
        });
  // What their own address filed and sent for them in the stretch (FGT4), read before the
  // stretch's messages go, since the line that told them of a filing is one of them. Said with
  // the things remembered: a filed mail is facts kept for them. Kept under a hold, as the
  // messages are. With words given, only what says one of them, as everywhere in a stretch.
  // A chat that cannot be told apart from the one filings are told in counts as it (fail closed).
  const toldHere =
    userId === undefined || conversationId === undefined
      ? undefined
      : await directChatOf(db, userId).then(
          (direct) => direct?.conversationId === conversationId,
          () => true
        );
  const filed =
    userId === undefined || held
      ? undefined
      : await forgetFiledSince(db, {
          userId,
          from: scope.from,
          conversationId,
          toldHere,
          terms,
        }).catch((cause: unknown) => {
          logFailure("forget filed", cause);
          failed.add("desks");
          return undefined;
        });
  reached.add("filed_items", filed?.filed);
  // Their cards of next steps and voice notes' lists made in the stretch (FGT7), said with the
  // things remembered too: each is what was kept for them of something that came in then.
  const cards =
    userId === undefined || held
      ? undefined
      : await forgetActionCardsSince(db, {
          userId,
          from: scope.from,
          conversationId,
          terms,
        }).catch((cause: unknown) => {
          logFailure("forget cards", cause);
          failed.add("desks");
          return undefined;
        });
  reached.add("action_cards", cards);
  // The mail they wrote to their agent, read before the stretch's messages go, since its row goes
  // with its line (SXR9); one kept since this with no line yet may have its line on the way, after
  // the ask (SXR15).
  const noLineYetSince = new Date(
    Date.now() - agentMailMessages.lineComesWithinMs
  );
  const mail = await mailTheyWrote(userId, conversationId);
  const messages =
    userId === undefined || held
      ? 0
      : await forgetMessagesSince(db, {
          userId,
          from: scope.from,
          conversationId,
          terms,
          askingTurnKey: turn?.turnKey,
        }).catch((cause: unknown) => {
          logFailure("forget messages", cause);
          failed.add("messages");
          return 0;
        });
  reached.add("messages", messages);
  // The ledger's keyed digest of each paragraph the door handed their sessions in the stretch, or
  // the gate found on a call then, goes with it, in this conversation or every chat of theirs (the
  // fix round's cold check on batch 7b, PRG266): a digest names no word, so a stretch is how one is
  // found. A ledger that cannot be reached is said, and they can ask again.
  if (userId !== undefined) {
    reached.add(
      "session_ledger",
      await forgetSessionWordsSince(db, {
        userId,
        from: scope.from,
        conversationId,
      }).catch((cause: unknown) => {
        logFailure("forget session ledger", cause);
        failed.add("session_ledger");
        return 0;
      })
    );
  }
  // Their work worded in the stretch, jobs, chains and errands made in it or written again in it,
  // in this conversation or every chat of theirs: its words go whole and what is still going stops
  // (the convergence cold check on registry 7b, item 4). Under counsel's hold the words stay and the
  // work still stops.
  const work =
    userId === undefined
      ? undefined
      : await forgetErrandsInAStretch({
          userId,
          from: scope.from,
          conversationId,
          terms,
          held,
          to: input.to,
        }).catch((cause: unknown) => {
          logFailure("forget work", cause);
          failed.add("work");
          return undefined;
        });
  reached.add("errands", work?.work);
  // And what went whole with them, a result set or an offer made then, counted on no receipt line.
  reached.add("errands", work?.wentWhole);
  // Under counsel's hold the stretch's messages stay, and what of it is still held to go is
  // closed, never sent (SXR14): counted on `forget.rows` alone, as a topic's are.
  reached.add(
    "messages",
    userId === undefined || !held
      ? 0
      : await closeHeldSends(db, {
          userId,
          terms,
          from: scope.from,
          conversationId,
          askingTurnKey: turn?.turnKey,
        }).catch((cause: unknown) => {
          logFailure("forget held sends", cause);
          failed.add("held_sends");
          return 0;
        })
  );
  // And what each of the stretch's rows kept for an answer by email, with words given only what
  // names one (SXR9). Counted with no receipt line: its line is counted where it went.
  reached.add(
    "mail_messages",
    await forgetMailTheyWrote({
      userId,
      before: mail,
      terms,
      from: scope.from,
      noLineYetSince,
      held,
      failed,
    })
  );
  // And the offers of ours made in the stretch, with words given only those that say one, and any
  // that holds a line that went (SXS2-5, SXSY2-10): one still standing hands its words, a copy of
  // a note or their options, to each next turn for 12 hours. Under counsel's hold each still open
  // is withdrawn and kept. Counted with no receipt line: what said each is counted where it went.
  reached.add(
    "errands",
    await forgetTheirOffers({
      userId,
      stretch: { from: scope.from, conversationId, terms },
      remembered: wordingsOf(memory.removed),
      held,
      failed,
    })
  );
  if (userId !== undefined) {
    await refreshMemoryCopies(userId).catch((cause: unknown) => {
      logFailure("memory copies", cause);
      failed.add("memory_copies");
    });
  }
  const madeInIt =
    userId === undefined
      ? undefined
      : await forgetMadeInAStretch({
          userId,
          from: scope.from,
          conversationId,
          terms,
          held,
        }).catch((cause: unknown) => {
          logFailure("made files", cause);
          failed.add("made_files");
          return undefined;
        });
  const madeTouched = madeInIt?.touched ?? [];
  reached.add("made_files", namedCount(madeTouched));
  if ((madeInIt?.unread ?? 0) > 0) failed.add("made_files");
  // Every copy of what was made then, by its holder's own id (FGT8), as a topic's forget does.
  const copies =
    userId === undefined
      ? noCopies
      : await reachCopies({
          userId,
          turn,
          held,
          touched: madeTouched,
          alreadyTaken: chat?.taken ?? [],
        });
  const { ended } = madeLines(madeTouched, copies);
  // The files they sent in the stretch, kept for code, and the code workspace's copies made from
  // its messages (SF6): in this chat, or in every chat of theirs.
  const theirFiles = await forgetTheirFilesOf({
    userId,
    turn,
    held,
    since: scope.from,
    onlyConversationId: conversationId,
    to: input.to,
  });
  theirFiles.incomplete.forEach((code) => failed.add(code));
  reached.add("workspaces", theirFiles.files + theirFiles.code.projects);
  // What they sent other people in the stretch, in every chat of theirs: taken back for everyone,
  // as "forget what I sent" does (PX10). Not for this conversation alone, which a relay is not of.
  if (userId !== undefined && !held && scope.kind === "since") {
    const sent = await forgetAllSentBy(userId, scope.from).catch(
      (cause: unknown) => {
        logFailure("people forget", cause);
        failed.add("sent_copies");
        return undefined;
      }
    );
    reached.add("people_sent", sent?.taken);
  }
  // What they put in a team in the stretch, their items and the kits they set or changed then
  // (F2Y7b, RTP1). Where this is their one chat, this conversation's own reaches it all. With other
  // chats, an item says which chat it was added from (WCF8), so exactly this chat's go; an item
  // from before that and a kit say none, so they stay, and the receipt says so.
  // Chats that cannot be read count as others (SAF7, G6): a failed read narrows the forget to this
  // chat's items, never widens it to every chat's.
  const otherChats =
    userId !== undefined &&
    conversationId !== undefined &&
    (await readOrHold(() => ownChatsOf(userId)).then(
      (read) => read.state !== "present" || read.value.length > 1
    ));
  const team =
    userId === undefined || held
      ? undefined
      : await forgetInTeams({
          userId,
          terms,
          from: scope.from,
          market: turn?.market,
          conversationId: otherChats ? conversationId : undefined,
        });
  const teamAmbiguous = (team?.stayed ?? 0) > 0;
  reached.add("team_items", team?.rows);
  // A stretch in every chat of theirs reaches their other sessions too; this conversation's own
  // reaches only this one.
  await retireTheSession(turn, terms, {
    userId: scope.kind === "since" ? userId : undefined,
    to: input.to,
    workspaceId: input.workspaceId,
  });
  reached.emit(turn?.market, "window");
  const leaning = memory.leaning.map(
    (entry) => `${String(entry.index)}: ${entry.text}`
  );
  const receipt: ForgetReceipt = {
    scope: scope.kind,
    since: scope.fromOnTheirClock,
    memories: memory.removed.length + (filed?.filed ?? 0) + (cards ?? 0),
    messages,
    files: namedCount(madeTouched),
    elsewhere: team?.rows ?? 0,
    code: theirFiles.code,
    theirFiles: theirFiles.files,
    theirFilesFrom: placeOfTheirFiles(theirFiles.from, turn?.conversationId),
    stoppedForFiles: theirFiles.stoppedJobs,
    takenBackFromChat: (chat?.unsent ?? 0) + copies.takenBack,
    stillInChat: chat?.kept ?? 0,
    binnedInStore: copies.binned,
    keptInStore: copies.keptInStore,
    alsoForgot: [],
    incomplete: [
      ...(mark.complete ? [] : (["memory"] as const)),
      ...(teamAmbiguous ? (["team_items"] as const) : []),
      ...failed,
      ...(copies.unread ? (["made_files"] as const) : []),
    ],
    held,
    teamKept: team?.kept ?? 0,
    teamUnread: team?.unread ?? 0,
    work: work?.work ?? 0,
    stoppedJobs: work?.stoppedJobs ?? 0,
  };
  return {
    forgotten: memory.removed.length,
    leaning,
    work: [],
    reminders: [],
    ended,
    redrawn: [],
    stillShown: copies.stillShown,
    sentBefore: copies.sentBefore,
    stoppedJobs: work?.stoppedJobs ?? 0,
    stoppedWatches: 0,
    takenBackFromChat: (chat?.unsent ?? 0) + copies.takenBack,
    stillInChat: chat?.kept ?? 0,
    receipt,
    // What came off their screen is said, never taken in silence (FGT9).
    next: `${whatToSayOfAStretch(receipt, leaning.length > 0)}${copiesNote(copies)}${theirFilesNote(theirFiles.files, receipt.theirFilesFrom ?? "this_chat", false)}${whatToSayOfCode(receipt.code, "from then")}${stoppedForFilesNote(theirFiles.stoppedJobs, "stretch", held)}${incompleteNote(receipt.incomplete)}${heldNote(held)}${takenBackNote((chat?.unsent ?? 0) + copies.takenBack)}${stillInChatNote(chat?.kept ?? 0)}${keptAtVendorNote(madeInIt?.endedNames ?? [])}`,
  };
}

/**
 * A forget's reach into the files they sent (SF6): a stretch's from its start, in this chat or in
 * every chat of theirs, and a topic's every one, in every chat its messages reach. Where their
 * chats cannot be read, a stretch of this chat still takes this chat's, and the rest is named as
 * not reached.
 */
async function forgetTheirFilesOf(input: {
  readonly userId: string | undefined;
  readonly turn: TurnAttributes | undefined;
  readonly held: boolean;
  readonly since?: Date | undefined;
  /** A topic's words: a file proved not to say one stays (RPL5). */
  readonly terms?: readonly string[] | undefined;
  readonly onlyConversationId?: string | undefined;
  readonly to?: ScheduleToFn | undefined;
}): Promise<
  Omit<TheirFilesForgotten, "incomplete"> & {
    readonly incomplete: readonly ForgetIncomplete[];
  }
> {
  if (input.turn === undefined) {
    return {
      files: 0,
      from: [],
      code: { projects: 0, machines: 0, files: 0 },
      stoppedJobs: 0,
      incomplete: [],
    };
  }
  // The record reaches a job in any chat of theirs (SF20), so only every chat's forget reads them.
  const chats =
    input.onlyConversationId === undefined
      ? await theirConversationIds(input.userId)
      : [input.onlyConversationId];
  const here = chats ?? [];
  const forgotten = await forgetTheirFiles({
    // Every chat of theirs, a group's included: only their own files are kept there (SF22).
    conversationIds: here,
    since: input.since,
    terms: input.terms,
    held: input.held,
    market: input.turn.market,
    // A job the record links to what goes stops first, as work about a forgotten thing does (SF20).
    stopJobs: stopJobsUsingFiles(input.to),
  });
  return {
    ...forgotten,
    incomplete: [
      ...forgotten.incomplete,
      ...(chats === undefined ? (["their_files"] as const) : []),
    ],
  };
}

/**
 * The mail they wrote to their agent, read before the transcript's own forget runs, since a row
 * goes with its line (SXR9). Undefined where it could not be read: the forget then names it unreached.
 */
async function mailTheyWrote(
  userId: string | undefined,
  conversationId?: string
) {
  if (userId === undefined) return [];
  return mailMessagesBeforeForget(db, { userId, conversationId }).catch(
    (cause: unknown) => {
      logFailure("forget mail messages", cause);
      return undefined;
    }
  );
}

/**
 * A forget's reach into the mail they wrote to their agent, after the transcript's own (SXR9). The
 * rows reached are counted on `forget.rows` alone: each is one of their messages, whose line the
 * receipt counts where it went or lost a word, so no receipt line says it twice. What could not be
 * reached is named, so the forget never reads whole.
 */
async function forgetMailTheyWrote(input: {
  readonly userId: string | undefined;
  readonly before: Awaited<ReturnType<typeof mailTheyWrote>>;
  readonly terms: readonly string[];
  readonly from?: Date | undefined;
  readonly noLineYetSince?: Date | undefined;
  readonly held: boolean;
  readonly failed: Set<ForgetIncomplete>;
}) {
  const { userId, before } = input;
  if (userId === undefined) return 0;
  if (before === undefined) {
    input.failed.add("mail_messages");
    return 0;
  }
  return forgetInMailMessages(db, {
    userId,
    before,
    terms: input.terms,
    from: input.from,
    noLineYetSince: input.noLineYetSince,
    held: input.held,
  }).catch((cause: unknown) => {
    logFailure("forget mail messages", cause);
    input.failed.add("mail_messages");
    return 0;
  });
}

/** How a forget stops the jobs the record links to a file it takes (SF20): as `erased`. */
function stopJobsUsingFiles(to: ScheduleToFn | undefined): StopJobs {
  return async (rootIds) => {
    const stopped = await cancelTasks(to, rootIds, "erased");
    return new Set(stopped.map(({ rootId }) => rootId)).size;
  };
}

const quietWaitMs = 8000;
const quietPollMs = 250;

function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * The session that heard it, gone as soon as its turn is over, with its rows, and the rows of every
 * other chat's session of theirs the forget ended (`retireTheSession`): each that has stopped goes
 * now, and one still stopping goes at the next forget or deletion.
 */
export async function endSessionThatHeardIt(input: {
  readonly turn: TurnAttributes;
  readonly workspaceId: string;
  /** Whose: their other chats' sessions' rows go too (MEM-FORGET-EDGES). */
  readonly userId?: string | undefined;
  readonly end: () => Promise<void>;
}) {
  const { turn, workspaceId, end } = input;
  await end().catch((cause: unknown) => {
    logFailure("forget session end", cause);
  });
  const theirs =
    input.userId === undefined
      ? []
      : await ownChatsOf(input.userId).catch(
          (): readonly { readonly id: string; readonly channel: string }[] => []
        );
  const conversations = [
    { id: turn.conversationId, channel: turn.channel },
    ...theirs.filter(({ id }) => id !== turn.conversationId),
  ];
  const trees = await runTreesOf(db, { workspaceId, conversations });
  const deadline = Date.now() + quietWaitMs;
  /* oxlint-disable eslint/no-await-in-loop -- Watching something stop, so this has to look again. */
  while (Date.now() < deadline) {
    if ((await runTreesStillOpen(db, trees)) === 0) break;
    await sleep(quietPollMs);
  }
  const finished: string[] = [];
  for (const tree of trees) {
    if ((await runTreesStillOpen(db, [tree])) === 0) finished.push(tree);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await deleteRunTrees(db, finished);
}
