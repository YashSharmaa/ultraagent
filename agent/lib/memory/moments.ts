/**
 * Memory that cares, on the agent's side (the EQ round's plan, section 4): moments read back for a
 * turn, raised once and then done, forgotten when they are named, and read by the follow-ups after
 * them. Everything is a tagged line in their own memory document (decision EQ4), so what forgets,
 * erases, exports or shows their memory reaches these with nothing more to wire. How one is kept in
 * the first place is `occasions.ts`, apart from this so that whatever reads moments stays light.
 *
 * Moments ride on `features.momentFollowUps`, off where a market opens and on for the founders at
 * `internal` (FD1). Reading back stops on a crisis, persona-off or group turn and during a warmth
 * hold (EQ19). Marking one done, or forgetting one, holds whatever the switch says, because either
 * only ever means less goes to someone.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { foundersOnly } from "@core/control-plane/everything";
import { isFounder } from "@agent/lib/founders";
import type { ControlPlane } from "@core/control-plane/types";
import { momentNamedBy } from "@core/memory/edits";
import {
  addDays,
  calledOffCandidates,
  endedByOf,
  isUsMarket,
  justPassedOf,
  momentsIn,
  prefersNoEmoji,
} from "@core/memory/moments";
import type { MomentRecall } from "@core/memory/recall";
import { dayOnClock, memoryEntries, memoryToday } from "@core/rights/memory";
import type { MemoryEntry } from "@core/rights/memory";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { memoryOfWorkspace, zoneOfUser } from "@db/services/memory-documents";
import {
  dropMoments,
  markMomentsDone,
  momentPerson,
  momentsOfWorkspace,
} from "@db/services/moments";
import type { KeptMoment } from "@db/services/moments";
import { warmthHeldFor } from "@db/services/warmth-hold";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { eqPoint } from "@agent/lib/eq/counts";
import { turnAttributes } from "@agent/lib/messaging/attributes";

type SessionAuth = SessionContext["session"]["auth"];

/** Whether moments are kept and read back in this market: `features.momentFollowUps`. */
export function momentsOnIn(plane: ControlPlane, market: string) {
  return ownEntry(plane.markets, market)?.features.momentFollowUps === true;
}

async function momentsOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  return { on: momentsOnIn(plane, market), plane };
}

/** The same, read now, for the look back deciding whether to ask about one. */
export async function momentsOnFor(market: string) {
  return (await momentsOn(market)).on;
}

/** Whose document a person's moments are in. */
export function workspaceOfUser(userId: string) {
  return accessScopeForUser(`better-auth:${userId}`).workspaceId;
}

/** The person a turn is for, as the memory scope knows them. */
export function userIdOf(auth: SessionAuth) {
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  return principal?.startsWith("better-auth:")
    ? principal.slice("better-auth:".length)
    : undefined;
}

/**
 * The UTC day, for a window with a day's slack either side that only picks the moments to look at:
 * which of them has ended is read on their own clock afterwards (`endedByOf`, recall).
 */
function utcToday(now: number) {
  return dayOnClock(now, "UTC");
}

// Read ------------------------------------------------------------------------------------------

/** Every moment someone has, up to its last day, with the document it is in. */
export async function momentsOf(
  userId: string
): Promise<readonly KeptMoment[]> {
  // A moment is theirs up to its last day on their own clock (MEM-LOCAL-DAY).
  const now = Date.now();
  const today = memoryToday(now, await zoneOfUser(db, userId, now));
  const moments = await momentsOfWorkspace(db, workspaceOfUser(userId));
  return moments.filter(
    (moment) => moment.until === undefined || moment.until >= today
  );
}

/**
 * The moment that has just happened for someone, the latest to end in the last 36 hours, that a
 * turn may name: never one done, and never one that kept no words. For the later hello (A).
 */
export async function momentJustPassedFor(input: {
  readonly userId: string;
  readonly now: number;
  readonly zone: string | undefined;
}): Promise<KeptMoment | undefined> {
  return justPassedOf(await momentsOf(input.userId), input.now, input.zone);
}

/** Whether they asked for no emoji anywhere in what we hold, so a heart never goes to them (EQ13). */
export async function prefersNoEmojiFor(userId: string) {
  const documents = await memoryOfWorkspace(db, workspaceOfUser(userId));
  return prefersNoEmoji(documents.flatMap((content) => memoryEntries(content)));
}

// Done ------------------------------------------------------------------------------------------

async function marketOfUser(userId: string) {
  return (await momentPerson(db, { userId }).catch(() => undefined))?.market;
}

function countDone(marked: readonly KeptMoment[], market: string | undefined) {
  if (market === undefined) return;
  marked.forEach(() => {
    eqPoint({ name: "eq.moment", outcome: "done", market });
  });
}

/**
 * One moment marked done, so nothing more goes for it: a follow-up went for it (C), or a turn
 * raised it. Its document where the caller knows it, since a number is only one within a document.
 * Whether one was marked.
 */
export async function markMomentDone(input: {
  readonly userId: string;
  readonly index: number;
  readonly documentKey?: string | undefined;
  readonly market?: string | undefined;
}) {
  const marked = await markMomentsDone(db, {
    workspaceId: workspaceOfUser(input.userId),
    pick: (moment) =>
      moment.index === input.index &&
      (input.documentKey === undefined ||
        moment.documentKey === input.documentKey),
  });
  countDone(marked, input.market ?? (await marketOfUser(input.userId)));
  return marked.length > 0;
}

/**
 * After a turn: every moment that had ended before it started is done, whether or not the reply
 * raised it, so it comes up once at most and no follow-up goes after (section 4.3). It runs on a
 * crisis turn too, because marking one done only ever means less goes to them.
 */
export async function markMomentsEndedBy(input: {
  readonly userId: string;
  readonly channel: string;
  /** When the turn started: their newest message. */
  readonly at: number;
}) {
  const workspaceId = workspaceOfUser(input.userId);
  const today = utcToday(input.at);
  const open = (await momentsOfWorkspace(db, workspaceId)).filter(
    (moment) => !moment.done && moment.day <= addDays(today, 1)
  );
  if (open.length === 0) return;
  const person = await momentPerson(db, input);
  const zone = person ? personZone(person.place, input.at).zone : undefined;
  const ended = new Set(
    endedByOf(open, input.at, zone).map(
      (moment) => `${moment.documentKey}:${String(moment.index)}`
    )
  );
  if (ended.size === 0) return;
  const marked = await markMomentsDone(db, {
    workspaceId,
    pick: (moment) =>
      ended.has(`${moment.documentKey}:${String(moment.index)}`),
  });
  countDone(marked, person?.market);
}

/**
 * The moments a look back lists for its "called off?" read (F13): open and still to come on their
 * own clock, from every document of theirs, the soonest first.
 */
export async function momentsToCallOff(
  userId: string,
  now: number,
  /** Their newest message: the moments it names are listed first (R3CY7). */
  newest?: string
): Promise<readonly KeptMoment[]> {
  const today = memoryToday(now, await zoneOfUser(db, userId, now));
  return calledOffCandidates(
    await momentsOfWorkspace(db, workspaceOfUser(userId)),
    today,
    newest
  );
}

/**
 * A moment their own message called off, marked done in the document it is in, so no line before
 * it, no recall and no follow-up after it goes (F13). Done rather than dropped: a wrong read costs
 * a check-in, never a line of theirs, and the memory page still shows it. Whether it was marked.
 */
export async function markMomentCalledOff(input: {
  readonly userId: string;
  readonly moment: KeptMoment;
  readonly market: string;
}) {
  const { moment } = input;
  const marked = await markMomentsDone(db, {
    workspaceId: workspaceOfUser(input.userId),
    pick: (each) =>
      each.documentKey === moment.documentKey &&
      each.index === moment.index &&
      each.day === moment.day,
  });
  countDone(marked, input.market);
  return marked.length > 0;
}

/**
 * "forget X" for moments, across every document of theirs, the one still waiting for a turn too,
 * so none they named is left for a line to follow. Counted, with no words: `removed` is how many
 * the forget already took from their own document.
 */
export async function forgetMomentsAbout(input: {
  readonly workspaceId: string;
  readonly terms: readonly string[];
  readonly removed: number;
  readonly market: string | undefined;
}) {
  const dropped =
    input.terms.length === 0
      ? 0
      : await dropMoments(db, {
          workspaceId: input.workspaceId,
          pick: (moment) => momentNamedBy(moment, input.terms),
        });
  const { market } = input;
  if (market !== undefined) {
    for (let left = input.removed + dropped; left > 0; left -= 1) {
      eqPoint({ name: "eq.moment", outcome: "forgotten", market });
    }
  }
  // How many went, for the count of what a forget reached (ON-FORGET-STORES).
  return input.removed + dropped;
}

// Recall ----------------------------------------------------------------------------------------

/**
 * What a turn's recall needs to read moments back: their clock, and whether a question is allowed
 * or only a wish (gate 7). Undefined leaves moments out, which is what happens with none near, on a
 * crisis, persona-off or group turn, where moments are off, and during a warmth hold (EQ19). A
 * hold nobody could read is a hold.
 */
export async function momentRecallFor(
  auth: SessionAuth,
  entries: readonly MemoryEntry[],
  now: number
): Promise<MomentRecall | undefined> {
  const turn = turnAttributes(auth);
  const userId = userIdOf(auth);
  if (!turn || !userId || turn.crisis || turn.personaOff || turn.inGroup) {
    return undefined;
  }
  const today = utcToday(now);
  const near = momentsIn(entries).some(
    (moment) =>
      !moment.done &&
      moment.day >= addDays(today, -3) &&
      moment.day <= addDays(today, 2)
  );
  if (!near) return undefined;
  const { on, plane } = await momentsOn(turn.market);
  if (!on) return undefined;
  const [person, hold] = await Promise.all([
    momentPerson(db, { userId, channel: turn.channel }),
    warmthHeldFor(db, { userId, now }),
  ]);
  if (hold.held) return undefined;
  const status = ownEntry(plane.markets, turn.market)?.status;
  return {
    now,
    zone: person ? personZone(person.place, now).zone : undefined,
    // Wish-only care holds for a closed-beta tester at `internal`, and not for a founder (CBT2).
    wishOnly:
      isUsMarket(turn.market) &&
      !foundersOnly(status, () => isFounder(turn.subjectHash)),
  };
}
