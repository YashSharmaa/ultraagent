/**
 * Polls in a group for its owner (decisions GR8 and GR12): put as the channel's own vote, anonymous
 * unless the owner asks, closed by the channel at its time and by the sweep as a backstop, and
 * read in code. A poll started in the room ends with its result in the room, and a next step the
 * owner named (book the winner) offered to them alone, in their own chat; a poll asked from their
 * chat ends with its result there. Votes are counts, never who voted for what (GR7).
 */
import { productionComposition } from "@compose/production";
import {
  fillGroupCopy as fill,
  pollButtons,
  pollResultLine,
  pollTally,
} from "@core/groups/cards";
import { pollKey } from "@core/groups/keys";
import {
  cleanPoll,
  countsFor,
  pollLimits,
  pollResult,
} from "@core/groups/poll";
import { contextExpiresAt, groupContextHours } from "@core/groups/policy";
import { ownEntry } from "@core/control-plane/decide";
import type { ChannelEvent } from "@core/ports/channel";
import { db } from "@db";
import {
  closeGroupPoll,
  createGroupPoll,
  dropGroupPoll,
  duePolls,
  groupById,
  markPollReported,
  notePollCounts,
  notePollSent,
  pollByProviderId,
  unreportedPolls,
} from "@db/services/groups";
import type { GroupPollRow, GroupRow } from "@db/services/groups";
import { auditLater, logFailure } from "../messaging/trace";
import {
  ctlFor,
  groupWords,
  nameOf,
  onOwnersClock,
  ownerOf,
  roomOf,
  sayInRoom,
  tellOwner,
} from "./room";

type PollUpdate = Extract<ChannelEvent, { readonly type: "poll.update" }>;

async function expiryAfterClose(market: string, closesAt: number) {
  const { plane } = await productionComposition.source.effective();
  return new Date(
    contextExpiresAt(
      closesAt,
      groupContextHours(ownEntry(plane.markets, market))
    )
  );
}

export type PutPoll =
  | { readonly ok: true; readonly pollId: string; readonly closesAt: number }
  | {
      readonly ok: false;
      readonly reason:
        | "no_question"
        | "too_few"
        | "too_many"
        | "repeats"
        | "no_polls"
        | "not_sent"
        | "paused";
    };

/** A poll put to the group for its owner: kept, then sent, or nothing kept at all. */
export async function putPoll(input: {
  readonly group: GroupRow;
  readonly kind: GroupPollRow["kind"];
  readonly question: string;
  readonly options: readonly string[];
  readonly closesAt?: number | undefined;
  readonly anonymous: boolean;
  readonly multiple: boolean;
  /** What the owner wants done with the winner, in their own chat (a room poll only). */
  readonly next?: string | undefined;
}): Promise<PutPoll> {
  const { group } = input;
  if (group.pausedAt !== null) return { ok: false, reason: "paused" };
  const now = Date.now();
  const clean = cleanPoll({
    question: input.question,
    options: input.options,
    closesAt: input.closesAt,
    now,
  });
  if (!clean.ok) return clean;
  const { copy } = await groupWords();
  const stack = productionComposition.stackFor(group.market);
  const capabilities = await stack.channel
    .capabilities(roomOf(group), ctlFor(group))
    .catch(() => undefined);
  if (capabilities?.group.polls !== "native") {
    return { ok: false, reason: "no_polls" };
  }
  const owner = ownerOf(copy, group);
  const question =
    input.kind === "asked"
      ? fill(copy.pollAskedFor, { owner, question: clean.question }).slice(
          0,
          pollLimits.questionChars
        )
      : clean.question;
  const when = await onOwnersClock(group, clean.closesAt);
  const description = fill(
    input.kind === "asked"
      ? copy.pollAboutAsked
      : input.anonymous
        ? copy.pollAbout
        : copy.pollAboutNamed,
    { owner, when }
  );
  const row = await createGroupPoll(db, {
    groupId: group.id,
    ownerUserId: group.ownerUserId,
    kind: input.kind,
    question,
    topic: clean.question,
    options: [...clean.options],
    anonymous: input.anonymous,
    multiple: input.multiple,
    next:
      input.kind === "room" &&
      input.next !== undefined &&
      input.next.trim() !== ""
        ? input.next.replaceAll(/\s+/gu, " ").trim().slice(0, 200)
        : null,
    closesAt: new Date(clean.closesAt),
    expiresAt: await expiryAfterClose(group.market, clean.closesAt),
  });
  const sent = await (
    stack.channel.askPoll?.(
      roomOf(group),
      {
        question,
        options: clean.options,
        anonymous: input.anonymous,
        multiple: input.multiple,
        closesAt: clean.closesAt,
        // Anonymous and hidden until it closes, so nobody votes the way the room is going (D1).
        hideResults: input.anonymous,
        description,
        buttons: input.kind === "room" ? pollButtons(copy, row.id) : undefined,
        idempotencyKey: `group-poll:${row.id}`,
      },
      ctlFor(group)
    ) ?? Promise.resolve(undefined)
  ).catch((cause: unknown) => {
    logFailure("group poll", cause);
    return undefined;
  });
  const landed =
    sent !== undefined &&
    (sent.outcome.mode === "native" || sent.outcome.mode === "degraded") &&
    sent.outcome.id !== undefined &&
    sent.pollId !== undefined;
  if (!landed) {
    await dropGroupPoll(db, row.id);
    return { ok: false, reason: "not_sent" };
  }
  await notePollSent(db, row.id, {
    providerMessageId: sent.outcome.id ?? "",
    providerPollId: sent.pollId ?? "",
  });
  auditLater({
    type: "group.poll_put",
    actor: { kind: "agent" },
    subject: group.ownerSubjectHash,
    market: group.market,
    channel: group.channel,
    reasonCode: input.kind,
    itemCount: clean.options.length,
  });
  return { ok: true, pollId: row.id, closesAt: clean.closesAt };
}

/** How one of our polls stands now, as the channel says: counts only, and a close finishes it. */
export async function notePollUpdate(event: PollUpdate) {
  const poll = await pollByProviderId(db, event.pollId);
  if (poll?.state !== "open") return;
  const counts = countsFor(poll.options.length, event.counts);
  if (!event.closed) {
    await notePollCounts(db, poll.id, { counts, voters: event.voters });
    return;
  }
  const group = await groupById(db, poll.groupId);
  if (!group) return;
  await finishPoll(group, poll, { counts, voters: event.voters });
}

/** The owner ended it early, or its time came: the channel's own close, then its result. */
export async function endPoll(group: GroupRow, poll: GroupPollRow) {
  if (poll.state !== "open") return false;
  const tally =
    poll.providerMessageId === null
      ? undefined
      : await (
          productionComposition.stackFor(group.market).channel.stopPoll?.(
            {
              conversation: roomOf(group),
              messageId: poll.providerMessageId,
            },
            ctlFor(group)
          ) ?? Promise.resolve(undefined)
        ).catch((cause: unknown) => {
          logFailure("group poll stop", cause);
          return undefined;
        });
  return finishPoll(
    group,
    poll,
    tally === undefined
      ? undefined
      : {
          counts: countsFor(poll.options.length, tally.counts),
          voters: tally.voters,
        }
  );
}

/**
 * Closed by exactly one caller, which says the result in the room for a poll started there. What
 * goes to the owner's own chat is tried until it reaches them (`reportToOwner`).
 */
async function finishPoll(
  group: GroupRow,
  poll: GroupPollRow,
  tally:
    | { readonly counts: readonly number[]; readonly voters: number }
    | undefined
) {
  const closed = await closeGroupPoll(db, poll.id, {
    counts: tally?.counts,
    voters: tally?.voters,
    expiresAt: await expiryAfterClose(group.market, Date.now()),
  });
  if (!closed) return false;
  if (closed.kind === "room") {
    const { copy } = await groupWords();
    const line = pollResultLine(
      copy,
      { question: closed.topic, options: closed.options },
      pollResult(closed.counts, closed.voters)
    );
    await sayInRoom(group, {
      key: `group-poll-result:${closed.id}`,
      text: line,
    }).catch((cause: unknown) => {
      logFailure("group poll result", cause);
    });
  }
  await reportToOwner(group, closed);
  return true;
}

/**
 * The owner's own part of a closed poll: a poll asked from their chat gets its result there, and a
 * room poll's winner with a next step gets that step offered to them alone, with [Go ahead] and
 * [Not now]. Tried again by the sweep until it reaches them; nothing to say marks it done.
 */
async function reportToOwner(group: GroupRow, poll: GroupPollRow) {
  if (poll.reportedAt !== null) return;
  const { copy } = await groupWords();
  const result = pollResult(poll.counts, poll.voters);
  const groupName = nameOf(copy, group);
  let told: "sent" | "held" | "none";
  if (poll.kind === "asked") {
    const text =
      result.kind === "none"
        ? fill(copy.pollReportNobody, {
            group: groupName,
            question: poll.topic,
          })
        : fill(copy.pollReport, {
            group: groupName,
            question: poll.topic,
            tally: pollTally(poll.options, poll.counts),
            voters: String(poll.voters),
          });
    told = await tellOwner(group, {
      key: `group-poll-report:${poll.id}`,
      text,
      askedForThisTime: true,
    });
  } else if (poll.next !== null && result.kind === "winner") {
    told = await tellOwner(group, {
      key: `group-poll-follow:${poll.id}`,
      text: fill(copy.pollFollowAsk, {
        group: groupName,
        winner: poll.options[result.option] ?? "",
        votes: String(result.votes),
        voters: String(result.voters),
        next: poll.next,
      }),
      buttons: [
        [
          {
            kind: "callback",
            label: copy.pollFollowButton,
            value: pollKey({ kind: "follow", poll: poll.id }),
          },
          {
            kind: "callback",
            label: copy.pollSkipButton,
            value: pollKey({ kind: "skip", poll: poll.id }),
          },
        ],
      ],
      askedForThisTime: true,
    });
  } else {
    told = "sent";
  }
  if (told !== "held") await markPollReported(db, poll.id);
}

/** What a tap on [Go ahead] says for them: their next step, with the room's pick, in fixed words. */
export async function followWordsOf(group: GroupRow, poll: GroupPollRow) {
  const { copy } = await groupWords();
  const result = pollResult(poll.counts, poll.voters);
  if (
    poll.state !== "closed" ||
    poll.next === null ||
    result.kind !== "winner"
  ) {
    return undefined;
  }
  return fill(copy.pollFollowWords, {
    next: poll.next,
    winner: poll.options[result.option] ?? "",
    group: nameOf(copy, group),
  });
}

/** Every minute: polls past their time are closed, and owed results go on trying. */
export async function sweepPolls(now: number) {
  let closed = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One poll at a time, each its own small step. */
  for (const { poll, group } of await duePolls(db, new Date(now))) {
    if (await endPoll(group, poll).catch(() => false)) closed += 1;
  }
  for (const { poll, group } of await unreportedPolls(db)) {
    await reportToOwner(group, poll).catch((cause: unknown) => {
      logFailure("group poll report", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return closed;
}
