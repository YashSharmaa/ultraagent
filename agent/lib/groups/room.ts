/**
 * Saying things about a group outside a turn (decisions GR8 to GR14): a line or a card in the room,
 * changed in place where it is one living message; a private word to the owner inside the group
 * where the channel can show one to them alone (GR10), and their own chat where it cannot; and a
 * line to the owner's own chat through the proactive gate, so their quiet hours and caps hold. The
 * room hears nothing that carries the owner's data while someone new waits on their yes (GR14).
 */
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import type { ButtonRows, ConversationRef, Outcome } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import type { GroupCopy } from "@core/groups/copy";
import { fillGroupCopy } from "@core/groups/cards";
import { clockWords } from "@core/orchestration/recovery";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { directConversationOf } from "@db/services/groups";
import type { GroupRow } from "@db/services/groups";
import { findIdentityForConversation } from "@db/services/messaging";
import { sendOwed } from "../messaging/delivery";
import { reachPerson } from "../messaging/proactive";
import { logFailure } from "../messaging/trace";

/** The group as the channel names it. */
export function roomOf(
  group: Pick<GroupRow, "channel" | "providerConversationId">
): ConversationRef {
  return {
    channel: channelIdSchema.parse(group.channel),
    conversationId: group.providerConversationId,
  };
}

/** The plane as it is now, and the group words in it. */
export async function groupWords() {
  const { plane } = await productionComposition.source.effective();
  return { plane, copy: plane.copy.groups };
}

export function ctlFor(
  group: Pick<GroupRow, "market" | "ownerSubjectHash">
): Ctl {
  return {
    market: group.market,
    signal: AbortSignal.timeout(20_000),
    correlationHash: group.ownerSubjectHash,
  };
}

/** The group's name as the owner reads it, or the copy's word for one with none. */
export function nameOf(copy: GroupCopy, group: Pick<GroupRow, "title">) {
  const title = group.title?.replaceAll(/\s+/gu, " ").trim().slice(0, 60);
  return title === undefined || title === "" ? copy.unnamedGroup : title;
}

/** The owner's first name as the room knows them, or the copy's word for someone. */
export function ownerOf(copy: GroupCopy, group: Pick<GroupRow, "ownerName">) {
  const name = group.ownerName?.trim();
  return name === undefined || name === "" ? copy.someone : name;
}

/** When something happens, on the owner's own clock: "6:00 pm", or "Sat 10:00 am". */
export async function onOwnersClock(
  group: Pick<GroupRow, "channel" | "ownerUserId">,
  at: number
) {
  const now = Date.now();
  const identity = await findIdentityForConversation(
    db,
    group.channel,
    group.ownerUserId
  ).catch(() => undefined);
  const zone = identity ? personZone(identity, now).zone : undefined;
  return clockWords(at, zone, now);
}

/** A line or a card in the room. Its provider id comes back where it landed. */
export async function sayInRoom(
  group: GroupRow,
  input: {
    readonly key: string;
    readonly text: string;
    readonly buttons?: ButtonRows | undefined;
  }
): Promise<Outcome> {
  const [outcome] = await productionComposition
    .stackFor(group.market)
    .channel.say(
      roomOf(group),
      [{ text: input.text }],
      { idempotencyKey: input.key, buttons: input.buttons },
      ctlFor(group)
    );
  return outcome ?? { mode: "skipped", reason: "nothing to say" };
}

/** A card in the room changed in place. A refused edit goes as a new card, said by its new id. */
export async function changeInRoom(
  group: GroupRow,
  input: {
    readonly messageId: string;
    readonly key: string;
    readonly text: string;
    readonly buttons: ButtonRows;
  }
): Promise<Outcome> {
  const channel = productionComposition.stackFor(group.market).channel;
  const outcome = await channel.edit(
    { conversation: roomOf(group), messageId: input.messageId },
    input.text,
    ctlFor(group),
    { buttons: input.buttons }
  );
  if (outcome.mode !== "skipped") return outcome;
  return sayInRoom(group, {
    key: input.key,
    text: input.text,
    buttons: input.buttons,
  });
}

/**
 * A line to the owner's own chat, through the proactive gate: a report on something they set up
 * there, their quiet hours and the day's cap holding where they did not name its time. What it
 * comes to: `sent`, `held` for the sweep to try again, or `none` when it cannot go at all.
 */
export async function tellOwner(
  group: GroupRow,
  input: {
    readonly key: string;
    readonly text: string;
    readonly buttons?: ButtonRows | undefined;
    /** They named its time, as a poll's close: it is not held by quiet hours or the cap. */
    readonly askedForThisTime: boolean;
  }
): Promise<"sent" | "held" | "none"> {
  const direct = await directConversationOf(
    db,
    group.ownerUserId,
    group.channel
  ).catch(() => undefined);
  if (!direct) return "none";
  try {
    const reached = await reachPerson({
      kind: "report",
      conversationId: direct.id,
      key: input.key,
      text: input.text,
      askedForThisTime: input.askedForThisTime,
      buttons: input.buttons,
      whole: true,
    });
    if ("outcome" in reached) {
      return reached.outcome === "sent" ? "sent" : "held";
    }
    return reached.action === "hold" ? "held" : "none";
  } catch (cause) {
    logFailure("group word to owner", cause);
    return "held";
  }
}

/**
 * A line to the owner's own chat that answers something they just did there (took the agent out,
 * left the room): it goes now, as an answer does, and not through the proactive gate.
 */
export async function answerOwner(
  group: GroupRow,
  input: {
    readonly key: string;
    readonly text: string;
    readonly buttons?: ButtonRows | undefined;
  }
): Promise<"sent" | "held" | "none"> {
  const direct = await directConversationOf(
    db,
    group.ownerUserId,
    group.channel
  ).catch(() => undefined);
  if (!direct) return "none";
  const sent = await sendOwed({
    conversationId: direct.id,
    conversation: {
      channel: channelIdSchema.parse(group.channel),
      conversationId: direct.providerConversationId,
      deliveryHint: direct.deliveryHint ?? undefined,
    },
    market: group.market,
    subjectHash: group.ownerSubjectHash,
    key: input.key,
    body: input.text,
    bubbles: [input.text],
    buttons: input.buttons,
  }).catch((cause: unknown) => {
    logFailure("group answer to owner", cause);
    return "refused" as const;
  });
  return sent === "landed" ? "sent" : sent === "deferred" ? "held" : "none";
}

/**
 * A word for the owner alone about the group (GR10): inside the group, seen by them only, when
 * they have just tapped there and the channel can answer that tap privately; in their own chat
 * otherwise. Never in the room for everyone. Where it went, or `none`.
 */
export async function privateWord(
  group: GroupRow,
  input: {
    readonly key: string;
    /** Their key on the channel and the tap it answers, when they just tapped in the room. */
    readonly tap?:
      | { readonly senderId: string; readonly tapId?: string | undefined }
      | undefined;
    readonly inGroup: { readonly text: string; readonly buttons: ButtonRows };
    readonly inChat: { readonly text: string; readonly buttons: ButtonRows };
  }
): Promise<"group" | "chat" | "none"> {
  const stack = productionComposition.stackFor(group.market);
  if (input.tap) {
    const capabilities = await stack.channel
      .capabilities(roomOf(group), ctlFor(group))
      .catch(() => undefined);
    if (capabilities?.group.privateLine === "native") {
      const shown = await (
        stack.channel.sayPrivately?.(
          roomOf(group),
          input.tap,
          input.inGroup.text,
          {
            idempotencyKey: `${input.key}:private`,
            buttons: input.inGroup.buttons,
          },
          ctlFor(group)
        ) ??
        Promise.resolve<Outcome>({
          mode: "skipped",
          reason: "no private lines",
        })
      ).catch((cause: unknown): Outcome => {
        logFailure("private word", cause);
        return { mode: "skipped", reason: "it failed" };
      });
      if (shown.mode === "native" || shown.mode === "degraded") return "group";
    }
  }
  // It answers their tap, so it is theirs now, whatever the hour.
  const told = await tellOwner(group, {
    key: `${input.key}:chat`,
    text: input.inChat.text,
    buttons: input.inChat.buttons,
    askedForThisTime: true,
  });
  return told === "sent" ? "chat" : "none";
}

export { fillGroupCopy as fill };
