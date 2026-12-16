/**
 * The agent in a group chat (decisions GR1 to GR6). It works there for the person who added it,
 * answers only them and only when they mention it or reply to it, and says once, plainly, that it
 * is an AI and who it works for. Everyone else is a third party: what they write is kept no longer
 * than their market allows, so the person can ask about it, and is never answered, never a request
 * and never memory about them. A turn there runs with a group's tools, because the whole room
 * reads the reply. Removed, or asked to leave, it deletes everything it held from that group.
 * Where a market has `groupChats` off, a group gets the one note it always got, and nothing else.
 *
 * The room taps, the owner talks (GR7, N17): a tap on our own poll or button is a vote or a claim,
 * never a request and never a model call, and only the owner acts through one. What the owner
 * carries there (polls, splits, reminders) pauses when they leave the room or the agent is taken
 * out, and carries on when they are back (GR13); someone new in the room holds back what carries
 * the owner's own data until the owner says yes in their own chat (GR14).
 */
import type { ChannelDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import {
  contextExpiresAt,
  groupContextHours,
  groupContextKept,
  groupContextLines,
  groupTurnText,
  readGroupMessage,
} from "@core/groups/policy";
import type { ChannelEvent, InboundMessage } from "@core/ports/channel";
import { onlyTheOwnerTaps, readGroupKey, roomKey } from "@core/groups/keys";
import type { GroupTap } from "@core/groups/keys";
import { onboardingText, transportAuthenticatesSender } from "@core/turn/entry";
import { asSenderLabel } from "@core/safety/untrusted";
import { db } from "@db";
import {
  claimGroup,
  claimGroupIntro,
  confirmRoom,
  dropGroup,
  dropGroupLines,
  expireGroupConversations,
  findGroup,
  forgetGroup,
  forgetRoomKeepingErrands,
  groupById,
  groupOfOwnerByShort,
  keepGroupLine,
  markOwnerTold,
  markRoomChanged,
  noteGroupNames,
  openErrandsOfGroup,
  ownersStillOwed,
  pauseGroup,
  pollOfGroupByShort,
  pollOfOwnerByShort,
  purgeExpiredGroupErrands,
  purgeExpiredGroupLines,
  readGroupLines,
  releaseGroupIntro,
  resumeGroup,
  splitOfGroupByShort,
  splitOfOwnerByShort,
} from "@db/services/groups";
import type { GroupRow } from "@db/services/groups";
import { claimDoorEvent } from "@db/services/onboarding";
import {
  endPoll,
  followWordsOf,
  notePollUpdate,
  sweepPolls,
} from "../groups/polls";
import { sweepGroupReminders } from "../groups/reminders";
import {
  answerOwner,
  fill,
  groupWords,
  nameOf,
  onOwnersClock,
  privateWord,
  roomOf,
  tellOwner,
} from "../groups/room";
import {
  cancelSplit,
  claimOnSplit,
  confirmOnSplit,
  groupOfSplit,
  manageSplit,
  nudgeOnSplit,
  redrawSplitsIn,
  sweepSplits,
} from "../groups/splits";
import { provenOwnerOf } from "./board";
import { sendOwed } from "./delivery";
import { findChannelIdentity } from "@db/services/messaging";
import { findOnboarding, hasWithdrawn } from "@db/services/onboarding";
import { sayAtTheDoor } from "./delivery";
import { acceptInboundMessage } from "./inbound";
import type { TurnSender } from "./inbound";
import { holdTripsForNewcomers } from "../trips/group";
import { subjectHash } from "./subject";
import { auditLater, logFailure } from "./trace";

type GroupEvent<TType extends string> = Extract<
  ChannelEvent,
  { readonly type: TType }
>;

const doorCtl = () => ({
  market: "door",
  signal: AbortSignal.timeout(20_000),
});

/** Whether groups are on for this market now, with every row and kill applied. */
async function groupsOnIn(market: string) {
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  return entry?.features.groupChats === true ? { plane, entry } : undefined;
}

/**
 * Who the agent may work for in a group: someone already through every step of their direct
 * chat, who has not stopped it, in a market that has groups on. Anyone else is nobody here.
 */
async function eligibleOwner(
  door: ChannelDoor,
  channel: GroupEvent<"group.joined">["conversation"]["channel"],
  senderId: string
) {
  const subject = subjectHash(channel, senderId);
  const [identity, withdrawn, onboarding] = await Promise.all([
    findChannelIdentity(db, channel, senderId),
    hasWithdrawn(db, channel, subject),
    door.entry.consentFirst
      ? findOnboarding(db, channel, subject)
      : Promise.resolve(undefined),
  ]);
  if (!identity || withdrawn || identity.ageStatus === "minor")
    return undefined;
  if (
    door.entry.consentFirst &&
    (onboarding?.consentedAt == null || onboarding.revokedAt !== null)
  ) {
    return undefined;
  }
  const on = await groupsOnIn(identity.market);
  return on ? { identity, subject, ...on } : undefined;
}

/** The room is told once what this is and who it works for. Undelivered, it is still owed. */
async function introduce(input: {
  readonly door: ChannelDoor;
  readonly conversation: GroupEvent<"group.joined">["conversation"];
  readonly groupId: string;
  readonly ownerName: string | undefined;
  readonly hours: number;
  readonly plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"];
}) {
  const claimedAt = await claimGroupIntro(db, input.groupId);
  if (claimedAt === undefined) return;
  const owner =
    asSenderLabel(input.ownerName ?? "", 40) || "the person who added me";
  const text = onboardingText(input.plane, "groupIntro")
    .replaceAll("{{owner}}", owner)
    .replaceAll("{{hours}}", String(input.hours));
  try {
    const outcomes = await sayAtTheDoor({
      door: input.door,
      conversation: input.conversation,
      text,
      key: `group-intro:${input.groupId}:${String(claimedAt.getTime())}`,
      ctl: doorCtl(),
      // It says what this is itself.
      withNotice: false,
    });
    if (outcomes.some((outcome) => outcome.mode === "blocked")) {
      await releaseGroupIntro(db, input.groupId);
    }
  } catch (cause) {
    logFailure("group intro", cause);
    await releaseGroupIntro(db, input.groupId);
  }
}

/** Say why, once, then go. Nothing of the group was kept, so there is nothing to delete. */
async function leaveUnheld(
  door: ChannelDoor,
  conversation: GroupEvent<"group.joined">["conversation"],
  key: string
) {
  const { plane } = await productionComposition.source.effective();
  await sayAtTheDoor({
    door,
    conversation,
    text: onboardingText(plane, "groupNotSetUp"),
    key,
    ctl: doorCtl(),
    withNotice: false,
  }).catch((cause: unknown) => {
    logFailure("group not set up", cause);
  });
  await door.leaveGroup?.(conversation, doorCtl()).catch((cause: unknown) => {
    logFailure("group leave", cause);
  });
}

/**
 * Added to a group. For someone it can work for, the group becomes theirs and the room hears
 * the intro. For anyone else it says so once and leaves, where groups are on for nobody it
 * falls back to the one note.
 */
export async function acceptGroupJoined(input: {
  readonly door: ChannelDoor;
  readonly event: GroupEvent<"group.joined">;
  readonly noteOnce: () => Promise<(() => Promise<void>) | undefined>;
}): Promise<(() => Promise<void>) | undefined> {
  const { door, event } = input;
  const { conversation } = event;
  const channel = conversation.channel;
  const owner =
    event.addedBy !== undefined &&
    (event.transport === undefined ||
      transportAuthenticatesSender(event.transport))
      ? await eligibleOwner(door, channel, event.addedBy)
      : undefined;
  if (!owner) {
    // Somebody who could have us here may have added us, but nothing says who: the old note.
    if (event.addedBy === undefined) return input.noteOnce();
    // The adder is someone we know of, in a market with groups on, but cannot work for now:
    // or someone we do not know at all. Either way it is not ours to stay in.
    const known = await findChannelIdentity(db, channel, event.addedBy);
    if (!known || !(await groupsOnIn(known.market))) return input.noteOnce();
    return () =>
      leaveUnheld(door, conversation, `group-unheld:${event.eventId}`);
  }
  const before = await findGroup(db, channel, conversation.conversationId);
  // Taken out of the group for someone else, and now added by this person: the old owner's paused
  // errands there go, and they are told, since the group is no longer theirs (GR13).
  if (
    before &&
    before.ownerUserId !== owner.identity.userId &&
    before.pauseReason === "removed"
  ) {
    await dropForOther(before).catch((cause: unknown) => {
      logFailure("group dropped for another", cause);
    });
  }
  const group = await claimGroup(db, {
    channel,
    providerConversationId: conversation.conversationId,
    ownerUserId: owner.identity.userId,
    ownerSubjectHash: owner.subject,
    market: owner.identity.market,
    title: titleOf(event.title),
    ownerName: event.addedByName
      ? asSenderLabel(event.addedByName, 40) || undefined
      : undefined,
  });
  // Someone else's already: the agent works for whoever added it first.
  if (!group) return undefined;
  // Back in a group it was taken out of, for the same person: what was paused carries on (GR13).
  const resumed =
    before?.ownerUserId === owner.identity.userId &&
    before.pausedAt !== null &&
    (await resumeGroup(db, group.id));
  auditLater({
    type: "group.joined",
    actor: { kind: "user" },
    subject: owner.subject,
    market: owner.identity.market,
    channel,
    reasonCode: "added",
  });
  const hours = groupContextHours(owner.entry);
  return async () => {
    await introduce({
      door,
      conversation,
      groupId: group.id,
      ownerName: event.addedByName,
      hours,
      plane: owner.plane,
    });
    if (resumed) await tellResumed(group);
  };
}

/** A group's name as the channel shows it, as a label. */
function titleOf(title: string | undefined) {
  if (title === undefined) return undefined;
  return asSenderLabel(title, 80) || undefined;
}

/** "the poll "Saturday dinner?" and the reminder for Sat 10:00 am", from what is open there. */
async function listOpen(group: GroupRow) {
  const { copy } = await groupWords();
  const open = await openErrandsOfGroup(db, group.id);
  const items = [
    ...open.polls.map((poll) => fill(copy.listPoll, { question: poll.topic })),
    ...(await Promise.all(
      open.reminders.map(async (reminder) =>
        fill(copy.listReminder, {
          when: await onOwnersClock(group, reminder.dueAt.getTime()),
        })
      )
    )),
    ...open.splits.map((split) => fill(copy.listSplit, { label: split.label })),
  ];
  return {
    count: items.length,
    list: items.join(copy.listAnd),
  };
}

/** The owner hears, once, that what they had in the group carries on: their own doing, so now. */
async function tellResumed(group: GroupRow) {
  const { copy } = await groupWords();
  const open = await listOpen(group);
  if (open.count === 0) return;
  await answerOwner(group, {
    key: `group-resumed:${group.id}:${String(Date.now())}`,
    text: fill(copy.resumed, { group: nameOf(copy, group), list: open.list }),
  });
}

/** The old owner's paused errands in a group that is someone else's now, dropped and said. */
async function dropForOther(group: GroupRow) {
  const { copy } = await groupWords();
  const open = await listOpen(group);
  await dropGroup(db, group.id);
  if (open.count === 0) return;
  await tellOwner(group, {
    key: `group-dropped-other:${group.id}`,
    text: fill(copy.droppedForOther, {
      group: nameOf(copy, group),
      list: open.list,
    }),
    askedForThisTime: false,
  });
}

/**
 * The owner is told once that what they had in the group is paused, with what they can do: [Drop
 * it] when the agent was taken out, [Carry on there] and [Leave it too] when they left (GR13).
 */
async function tellPaused(
  group: GroupRow,
  options: { readonly theirDoing?: boolean | undefined } = {}
) {
  const { copy } = await groupWords();
  const open = await listOpen(group);
  if (open.count === 0) {
    await markOwnerTold(db, group.id, "pause");
    return;
  }
  const removed = group.pauseReason === "removed";
  // Their own doing is answered at once; anyone else's goes as a report, at a good moment.
  const told = await (
    options.theirDoing === true ? answerOwner : tellOwnerAsked
  )(group, {
    key: `group-paused:${group.id}:${String(group.pausedAt?.getTime() ?? 0)}`,
    text: fill(removed ? copy.pausedRemoved : copy.pausedOwnerLeft, {
      group: nameOf(copy, group),
      list: open.list,
    }),
    buttons: removed
      ? [
          [
            {
              kind: "callback",
              label: copy.dropButton,
              value: roomKey({ kind: "drop", group: group.id }),
            },
          ],
        ]
      : [
          [
            {
              kind: "callback",
              label: copy.carryButton,
              value: roomKey({ kind: "carry", group: group.id }),
            },
            {
              kind: "callback",
              label: copy.leaveButton,
              value: roomKey({ kind: "leave", group: group.id }),
            },
          ],
        ],
  });
  if (told !== "held") await markOwnerTold(db, group.id, "pause");
}

/** A report to the owner that waits for a good moment: their quiet hours, the cap, a talk going on. */
function tellOwnerAsked(
  group: GroupRow,
  input: Omit<Parameters<typeof tellOwner>[1], "askedForThisTime">
) {
  return tellOwner(group, { ...input, askedForThisTime: false });
}

/**
 * The owner is asked once, in their own chat, whether their details go back on the cards in a room
 * someone new joined (GR14). Until they say, the cards carry none.
 */
async function askAboutRoom(group: GroupRow) {
  const { copy } = await groupWords();
  const told = await tellOwner(group, {
    key: `group-room:${group.id}:${String(group.roomChangedAt?.getTime() ?? 0)}`,
    text: fill(copy.roomJoined, {
      group: nameOf(copy, group),
      kind: group.market === "au" ? copy.payIdKind : copy.upiKind,
    }),
    buttons: [
      [
        {
          kind: "callback",
          label: copy.roomShowButton,
          value: roomKey({ kind: "show", group: group.id }),
        },
        {
          kind: "callback",
          label: copy.roomHideButton,
          value: roomKey({ kind: "hide", group: group.id }),
        },
      ],
    ],
    askedForThisTime: false,
  });
  if (told !== "held") await markOwnerTold(db, group.id, "room");
}

/**
 * Out of the group, by their hand or ours: everything held from it goes. What the owner still has
 * open there (a poll, a reminder, a split) is theirs, so it is kept, paused, and they are told in
 * their own chat (GR13): added back, it carries on.
 */
export async function acceptGroupLeft(event: GroupEvent<"group.left">) {
  const { channel, conversationId } = event.conversation;
  const held = await findGroup(db, channel, conversationId);
  // Taken out already, and its owner told: a redelivery changes nothing.
  if (held?.pauseReason === "removed") return undefined;
  if (held) {
    const open = await openErrandsOfGroup(db, held.id);
    if (
      open.polls.length + open.reminders.length + open.splits.length > 0 &&
      (await groupsOnIn(held.market))
    ) {
      await forgetRoomKeepingErrands(db, held);
      auditLater({
        type: "group.paused",
        actor: { kind: "system" },
        subject: held.ownerSubjectHash,
        market: held.market,
        channel,
        reasonCode: "removed",
      });
      const paused = await findGroup(db, channel, conversationId);
      const theirDoing =
        event.by !== undefined &&
        subjectHash(channel, event.by) === held.ownerSubjectHash;
      return paused ? () => tellPaused(paused, { theirDoing }) : undefined;
    }
  }
  const forgotten = await forgetGroup(db, channel, conversationId);
  if (forgotten.group || forgotten.conversations > 0) {
    auditLater({
      type: "group.forgotten",
      actor: { kind: "system" },
      channel,
      reasonCode: "removed",
    });
  }
  return undefined;
}

/** The person asked it to go: it says so, leaves, and deletes what it held. */
async function leaveWhenAsked(
  door: ChannelDoor,
  event: GroupEvent<"group.message">,
  groupId: string
) {
  const { plane } = await productionComposition.source.effective();
  await sayAtTheDoor({
    door,
    conversation: event.conversation,
    text: onboardingText(plane, "groupLeaving"),
    key: `group-leaving:${groupId}`,
    ctl: doorCtl(),
    withNotice: false,
  }).catch((cause: unknown) => {
    logFailure("group leaving", cause);
  });
  await door
    .leaveGroup?.(event.conversation, doorCtl())
    .catch((cause: unknown) => {
      logFailure("group leave", cause);
    });
  await forgetGroup(
    db,
    event.conversation.channel,
    event.conversation.conversationId
  );
  auditLater({
    type: "group.forgotten",
    actor: { kind: "user" },
    channel: event.conversation.channel,
    reasonCode: "asked_to_leave",
  });
}

/**
 * A message in a group. Nobody but the person who added it is answered, and only when they talk
 * to it: a stranger's words, however they are put, are kept as the room's context or not at all.
 */
export async function acceptGroupMessage(input: {
  readonly door: ChannelDoor;
  readonly event: GroupEvent<"group.message">;
  readonly sender: (conversationId: string) => TurnSender;
  readonly receivedAt: number;
  readonly noteOnce: () => Promise<(() => Promise<void>) | undefined>;
}): Promise<(() => Promise<void>) | undefined> {
  const { door, event, sender, receivedAt } = input;
  // A transport that proves nothing could otherwise make us write to strangers.
  if (!transportAuthenticatesSender(event.transport)) return undefined;
  const { channel, conversationId } = event.conversation;
  const group = await findGroup(db, channel, conversationId);
  if (!group) return input.noteOnce();
  const on = await groupsOnIn(group.market);
  // Turned off since: it holds and answers nothing there until it is on again.
  if (!on) return undefined;
  const fromOwner =
    subjectHash(channel, event.senderId) === group.ownerSubjectHash;
  // Its name as the room shows it now, and the owner's own first name there.
  const title = titleOf(event.title);
  const ownerName =
    fromOwner && event.senderName
      ? asSenderLabel(event.senderName, 40) || undefined
      : undefined;
  if (
    (title !== undefined && title !== group.title) ||
    (ownerName !== undefined && ownerName !== group.ownerName)
  ) {
    await noteGroupNames(db, group.id, { title, ownerName }).catch(
      (cause: unknown) => {
        logFailure("group names", cause);
      }
    );
  }
  const read = readGroupMessage({
    fromOwner,
    addressed: event.addressed,
    text: event.text,
    mentionText: event.mentionText,
  });
  const hours = groupContextHours(on.entry);
  switch (read.action) {
    case "ignore":
      return undefined;
    case "keep":
      await keepGroupLine(db, {
        groupId: group.id,
        providerMessageId: event.message.messageId,
        senderLabel: event.senderName
          ? asSenderLabel(event.senderName, 40)
          : undefined,
        body: event.text ?? "",
        expiresAt: new Date(contextExpiresAt(Date.now(), hours)),
        keep: groupContextKept,
      });
      return undefined;
    case "leave":
      return () => leaveWhenAsked(door, event, group.id);
    default:
  }
  const room = await readGroupLines(db, group.id, groupContextLines);
  // What they replied to: the agent's own words come along as a reply, anyone else's as theirs.
  const quoted = event.quoted;
  const heard =
    quoted?.author === "other"
      ? [
          ...room,
          { name: quoted.name, text: quoted.text, providerMessageId: "" },
        ]
      : room;
  const message: InboundMessage = {
    type: "message.in",
    conversation: event.conversation,
    eventId: event.eventId,
    occurredAt: event.occurredAt,
    message: event.message,
    senderId: event.senderId,
    transport: event.transport,
    text: groupTurnText({ room: heard, words: read.words }),
    // Only the person's own files, sent to the agent, reach a turn the whole room reads: a bill they
    // posted to split (GR11). Anyone else's never do.
    attachments: (event.attachments ?? []).filter(
      ({ kind }) => kind === "image" || kind === "document"
    ),
    repliesTo: quoted?.author === "agent" ? quoted.text : undefined,
  };
  const work = await acceptInboundMessage({
    door,
    message,
    sender,
    receivedAt,
    inGroup: true,
  });
  // The turn has them now, in a conversation that lasts no longer than they would have.
  await dropGroupLines(
    db,
    group.id,
    room.map(({ providerMessageId }) => providerMessageId)
  ).catch((cause: unknown) => {
    logFailure("group context drop", cause);
  });
  return work;
}

/**
 * The room's words past their time, and group conversations older than their market allows.
 * Run by the messaging sweep. A failure leaves them for the next run, a minute on.
 */
/** One step of the sweep, on its own: a failure is logged, and the next step still runs. */
async function step<T>(what: string, run: () => Promise<T>) {
  return run().catch((cause: unknown) => {
    logFailure(what, cause);
    return undefined;
  });
}

export async function sweepGroups() {
  const { plane } = await productionComposition.source.effective();
  const now = Date.now();
  const lines = await purgeExpiredGroupLines(db);
  const conversations = await expireGroupConversations(db, (market) =>
    groupContextHours(ownEntry(plane.markets, market))
  );
  // What owners carry in groups (GR8 to GR14): each step on its own, so one failing leaves the rest.
  const polls = await step("group polls", () => sweepPolls(now));
  const reminders = await step("group reminders", () =>
    sweepGroupReminders(now)
  );
  const cards = await step("group split links", () => sweepSplits(now));
  await step("group owners owed", async () => {
    /* oxlint-disable eslint/no-await-in-loop -- A few groups, one at a time. */
    for (const group of await ownersStillOwed(db)) {
      if (group.pausedAt !== null && group.pauseToldAt === null) {
        await tellPaused(group);
      } else if (group.roomChangedAt !== null && group.roomAskedAt === null) {
        await askAboutRoom(group);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });
  const expired = await step("group errands expiry", () =>
    purgeExpiredGroupErrands(db, new Date(now))
  );
  return { lines, conversations, polls, reminders, cards, expired };
}

// The room taps, the owner talks (GR7 to GR14) --------------------------------------------------

/**
 * People came into the group or left it (GR13, GR14). The owner leaving pauses what they carry
 * there; their coming back carries it on. Anyone else arriving takes the owner's pay details off
 * every card there until the owner says yes in their own chat.
 */
export async function acceptGroupMembers(event: GroupEvent<"group.members">) {
  const { channel, conversationId } = event.conversation;
  const group = await findGroup(db, channel, conversationId);
  if (!group || !(await groupsOnIn(group.market))) return undefined;
  const isOwner = (id: string) =>
    subjectHash(channel, id) === group.ownerSubjectHash;
  const ownerLeft = event.left.some(isOwner);
  const ownerBack = event.joined.some(isOwner);
  const newcomers = event.joined.filter((id) => !isOwner(id));
  if (ownerLeft) {
    if (await pauseGroup(db, group.id, "owner_left")) {
      auditLater({
        type: "group.paused",
        actor: { kind: "system" },
        subject: group.ownerSubjectHash,
        market: group.market,
        channel,
        reasonCode: "owner_left",
      });
      const paused = await findGroup(db, channel, conversationId);
      // They left it themselves, so this answers them.
      if (paused) return () => tellPaused(paused, { theirDoing: true });
    }
    return undefined;
  }
  if (ownerBack && group.pauseReason === "owner_left") {
    if (await resumeGroup(db, group.id)) return () => tellResumed(group);
  }
  if (newcomers.length === 0) return undefined;
  await markRoomChanged(db, group.id);
  const changed = await findGroup(db, channel, conversationId);
  if (!changed) return undefined;
  return async () => {
    // A trip pinned there holds its flights back too, and asks on its own (9C, TR9).
    await holdTripsForNewcomers(changed);
    const drawn = await redrawSplitsIn(changed);
    // Nothing there carried their details: nothing waits, and there is nothing to ask.
    if (drawn.carriedPayDetails === 0) {
      await confirmRoom(db, changed.id);
      return;
    }
    await askAboutRoom(changed);
  };
}

/** One of our polls as it stands now: counts only, and its close finishes it (GR8). */
export async function acceptPollUpdate(event: GroupEvent<"poll.update">) {
  await notePollUpdate(event).catch((cause: unknown) => {
    logFailure("group poll update", cause);
  });
  return undefined;
}

/**
 * A tap in the group on a button of ours (GR7). Anyone's claim on a split share is kept as one;
 * everything else is the owner's alone, and anyone else's tap on it does nothing and says nothing.
 * None of it is ever a request or a model call.
 */
export async function acceptGroupTap(event: GroupEvent<"group.tap">) {
  if (!transportAuthenticatesSender(event.transport)) return undefined;
  const { channel, conversationId } = event.conversation;
  const tap = readGroupKey(event.optionId);
  if (!tap) return undefined;
  const group = await findGroup(db, channel, conversationId);
  if (group?.pausedAt !== null) return undefined;
  if (!(await groupsOnIn(group.market))) return undefined;
  const fromOwner =
    subjectHash(channel, event.senderId) === group.ownerSubjectHash;
  if (onlyTheOwnerTaps(tap) && !fromOwner) return undefined;
  if (!(await claimDoorEvent(db, channel, event.eventId))) return undefined;
  return () =>
    actOnRoomTap(group, tap, {
      senderId: event.senderId,
      senderName: event.senderName,
      tapId: event.tapId,
    }).catch((cause: unknown) => {
      logFailure("group tap", cause);
    });
}

async function actOnRoomTap(
  group: GroupRow,
  tap: GroupTap,
  from: {
    readonly senderId: string;
    readonly senderName?: string | undefined;
    readonly tapId?: string | undefined;
  }
) {
  if (tap.on === "poll") {
    if (tap.kind !== "end") return;
    const poll = await pollOfGroupByShort(db, group.id, tap.poll);
    if (poll) await endPoll(group, poll);
    return;
  }
  if (tap.on !== "split") return;
  const split = await splitOfGroupByShort(db, group.id, tap.split);
  if (!split) return;
  switch (tap.kind) {
    case "claim":
      await claimOnSplit({
        group,
        split,
        share: tap.share,
        by: from.senderName
          ? asSenderLabel(from.senderName, 40) || undefined
          : undefined,
      });
      return;
    case "manage":
      await manageSplit({ group, split, tap: from });
      return;
    case "confirm":
      await confirmOnSplit(group, split, tap.share);
      return;
    case "nudge": {
      const nudged = await nudgeOnSplit(group, split, tap.share);
      if (nudged === "already") {
        const { copy } = await groupWords();
        const text = fill(copy.splitNudgedOnce, {
          name: split.shares[tap.share]?.name ?? copy.someone,
        });
        await privateWord(group, {
          key: `group-split-nudged:${split.id}:${String(tap.share)}`,
          tap: from,
          inGroup: { text, buttons: [] },
          inChat: { text, buttons: [] },
        });
      }
      return;
    }
    case "cancel":
      await cancelSplit(group, split);
      return;
    default:
  }
}

/**
 * A tap in the owner's own chat on a button about one of their groups (GR8, GR10, GR13, GR14): the
 * room's yes or no, carrying on or dropping what was paused, leaving, a poll's next step, or a
 * split's share from the view of who has paid. Read by its key with no model, and only for the
 * group's owner. [Go ahead] under a poll's winner comes back as their own words for a turn.
 */
export async function passGroupTap(input: {
  readonly door: ChannelDoor;
  readonly event: Extract<ChannelEvent, { readonly type: "choice.in" }>;
}): Promise<
  | { readonly outcome: "not_ours" | "handled" }
  | { readonly outcome: "words"; readonly text: string }
> {
  const tap = readGroupKey(input.event.optionId);
  if (!tap) return { outcome: "not_ours" };
  const owner = await provenOwnerOf(input.door, input.event);
  if (!owner) return { outcome: "not_ours" };
  const channel = input.event.conversation.channel;
  if (!(await claimDoorEvent(db, channel, input.event.eventId))) {
    return { outcome: "handled" };
  }
  const { copy } = await groupWords();
  const say = async (text: string) => {
    await sendOwed({
      conversationId: owner.conversationId,
      conversation: input.event.conversation,
      market: owner.market,
      subjectHash: owner.subjectHash,
      key: `group-tap:${input.event.eventId}`,
      body: text,
      bubbles: [text],
    });
  };
  if (tap.on === "poll") {
    const poll = await pollOfOwnerByShort(db, owner.userId, tap.poll);
    const group = poll ? await groupById(db, poll.groupId) : undefined;
    if (!poll || !group) {
      await say(copy.pollGone);
      return { outcome: "handled" };
    }
    if (tap.kind === "skip") {
      await say(copy.pollSkipped);
      return { outcome: "handled" };
    }
    if (tap.kind === "follow") {
      const words = await followWordsOf(group, poll);
      if (words === undefined) {
        await say(copy.pollGone);
        return { outcome: "handled" };
      }
      return { outcome: "words", text: words };
    }
    await endPoll(group, poll);
    return { outcome: "handled" };
  }
  if (tap.on === "split") {
    const split = await splitOfOwnerByShort(db, owner.userId, tap.split);
    const group = split ? await groupOfSplit(split) : undefined;
    if (!split || !group || split.state !== "open") {
      await say(copy.splitGone);
      return { outcome: "handled" };
    }
    if (tap.kind === "confirm") await confirmOnSplit(group, split, tap.share);
    if (tap.kind === "nudge") {
      const nudged = await nudgeOnSplit(group, split, tap.share);
      if (nudged === "already") {
        await say(
          fill(copy.splitNudgedOnce, {
            name: split.shares[tap.share]?.name ?? copy.someone,
          })
        );
      }
    }
    if (tap.kind === "manage") await manageSplit({ group, split });
    if (tap.kind === "cancel") await cancelSplit(group, split);
    return { outcome: "handled" };
  }
  const group = await groupOfOwnerByShort(db, owner.userId, tap.group);
  if (!group) {
    await say(copy.splitGone);
    return { outcome: "handled" };
  }
  const name = nameOf(copy, group);
  switch (tap.kind) {
    case "show":
      await confirmRoom(db, group.id);
      await redrawSplitsIn({ ...group, roomChangedAt: null });
      await say(fill(copy.roomShown, { group: name }));
      break;
    case "hide":
      await say(fill(copy.roomHidden, { group: name }));
      break;
    case "carry":
      await resumeGroup(db, group.id);
      await say(fill(copy.carried, { group: name }));
      break;
    case "leave":
      await input.door
        .leaveGroup?.(roomOf(group), {
          market: "door",
          signal: AbortSignal.timeout(20_000),
        })
        .catch((cause: unknown) => {
          logFailure("group leave", cause);
        });
      await forgetGroup(db, group.channel, group.providerConversationId);
      auditLater({
        type: "group.forgotten",
        actor: { kind: "user" },
        channel: group.channel,
        reasonCode: "asked_to_leave",
      });
      await say(fill(copy.leftToo, { group: name }));
      break;
    case "drop":
      await dropGroup(db, group.id);
      await say(fill(copy.dropped, { group: name }));
      break;
    default:
  }
  return { outcome: "handled" };
}
