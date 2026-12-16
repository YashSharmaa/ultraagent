/**
 * Forgetting reaches every copy (wave 9, 9A; decision CR12, GAP-77): before a person's rows go, every
 * line about them in someone else's chat goes too (an escalation, an "about" line, a scam alert, an
 * approval asked), from the transcript and, within the channel's window, from the chat itself. The
 * rows about them go with them by their cascading keys; this is for the words in other people's
 * chats, which belong to those chats' rows.
 *
 * People messaging (PX10; plan 3.7; review A11, A19, D3, D14) adds what a person sent others: each
 * receiver's copy of a relayed line, its things (`made_files` rows in the receiver's store, and
 * their bytes), the held lines still waiting, and the relay rows that found them. "Forget what I
 * sent dhruv" takes them back for everyone, unsending what the channel still can and saying how many
 * it could not; "forget what yash sent me" takes only the receiver's own copies; erasure and
 * "forget everything since" take everything they sent.
 */
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { takeCircleLinesAbout } from "@db/services/circles";
import { madeFilesThatMightSay } from "@db/services/forgetting";
import { blocksOf } from "@db/services/people";
import {
  dropHeldRelays,
  relaysCarrying,
  relaysFrom,
  relaysTo,
  takeReceivedCopiesFrom,
  takeRelayCopies,
} from "@db/services/relays";
import type { RelayRow, TakenRelayCopy } from "@db/services/relays";
import { logFailure } from "../messaging/trace";
import { chatOf } from "./reach";

/** A bot can take its own messages back for about two days; a little less, to be sure. */
const unsendWithinMs = 47 * 60 * 60_000;

/** What a take-back came to on the screens: unsent, and still there by channel. */
interface Unsent {
  readonly unsent: number;
  readonly kept: number;
  /** The channel of the most still there, for "went by iMessage". */
  readonly keptOn?: string | undefined;
}

/**
 * Our copies taken off their screens where the channel lets us, inside its window. What is too old,
 * or on a channel that can't unsend, is counted as still there.
 */
async function unsendCopies(
  taken: readonly TakenRelayCopy[],
  now: number
): Promise<Unsent> {
  const byConversation = new Map<string, TakenRelayCopy[]>();
  for (const row of taken) {
    byConversation.set(row.conversationId, [
      ...(byConversation.get(row.conversationId) ?? []),
      row,
    ]);
  }
  let unsent = 0;
  let kept = 0;
  const keptBy = new Map<string, number>();
  /* oxlint-disable eslint/no-await-in-loop -- One call a chat, a handful of chats. */
  for (const [conversationId, rows] of byConversation) {
    const messages = rows.filter((row) => row.providerMessageIds.length > 0);
    if (messages.length === 0) continue;
    const chat = await chatOf(conversationId).catch(() => undefined);
    const fresh = messages.filter(
      (row) => now - row.createdAt.getTime() <= unsendWithinMs
    );
    const ids = fresh.flatMap((row) => row.providerMessageIds);
    const done =
      chat === undefined || ids.length === 0
        ? undefined
        : await productionComposition
            .stackFor(chat.market)
            .channel.unsendMany?.(chat.conversation, ids, {
              market: chat.market,
              signal: AbortSignal.timeout(15_000),
              correlationHash: chat.subjectHash,
            })
            .catch(() => undefined);
    // By message, as the person counts them, and never more than the channel said went: a kept
    // id counts a whole message as still there.
    const gone = done === undefined ? 0 : Math.max(0, fresh.length - done.kept);
    unsent += gone;
    const left = messages.length - gone;
    kept += left;
    if (left > 0 && chat) {
      const channel = chat.conversation.channel;
      keptBy.set(channel, (keptBy.get(channel) ?? 0) + left);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const keptOn = [...keptBy.entries()].toSorted(
    (left, right) => right[1] - left[1]
  )[0]?.[0];
  return { unsent, kept, keptOn };
}

/** Each copy's bytes out of the receiver's market store. A failure is logged; the row is gone. */
async function deleteBlobs(
  files: readonly { readonly market: string; readonly blobKey: string }[]
) {
  await Promise.all(
    files.map((file) =>
      // A forget or an erasure already admitted: its deletes are never refused for the market's
      // status, as the memory forget's and the erasure's are not (PXI20).
      productionComposition
        .stackFor(file.market, { asDeployment: true })
        .blob.delete(file.blobKey, {
          market: file.market,
          signal: AbortSignal.timeout(15_000),
        })
        .catch((cause: unknown) => {
          logFailure("people forget", cause);
        })
    )
  );
}

/** Relays' copies gone, unsent where they still can be, bytes and all. */
async function takeBack(rows: readonly RelayRow[], now: number) {
  const taken = await takeRelayCopies(db, rows);
  await deleteBlobs(taken.files);
  const screens = await unsendCopies(taken.messages, now);
  // A caution that followed a line is ours: unsent with it where it can be, never counted (PXS3).
  if (taken.cautions.length > 0) await unsendCopies(taken.cautions, now);
  return { messages: taken.messages.length, ...screens };
}

export async function forgetCircleCopiesOf(userId: string, now = Date.now()) {
  try {
    // What they sent through people messaging, first, while its relay rows still find each copy.
    // A failure here never stops the lines below from going, and it is said, so a deletion is
    // tried again before the rows that find those copies go (finding 205).
    let failed = false;
    const relayed = await (async () => {
      const relays = await relaysFrom(db, { senderUserId: userId });
      const done = await takeBack(relays, now);
      await deleteBlobs(await takeReceivedCopiesFrom(db, userId));
      return done;
    })().catch((cause: unknown) => {
      logFailure("people forget", cause);
      failed = true;
      return { messages: 0, unsent: 0, kept: 0 };
    });
    const taken = await takeCircleLinesAbout(db, userId);
    const byConversation = new Map<string, string[]>();
    for (const row of taken) {
      if (now - row.createdAt.getTime() > unsendWithinMs) continue;
      const ids = [
        ...(row.providerMessageId === null ? [] : [row.providerMessageId]),
        ...(row.laterProviderMessageIds ?? []),
      ];
      byConversation.set(row.conversationId, [
        ...(byConversation.get(row.conversationId) ?? []),
        ...ids,
      ]);
    }
    let unsent = relayed.unsent;
    /* oxlint-disable eslint/no-await-in-loop -- One call a chat, a handful of chats. */
    for (const [conversationId, ids] of byConversation) {
      if (ids.length === 0) continue;
      const chat = await chatOf(conversationId);
      if (!chat) continue;
      const done = await productionComposition
        .stackFor(chat.market)
        .channel.unsendMany?.(chat.conversation, ids, {
          market: chat.market,
          signal: AbortSignal.timeout(15_000),
          correlationHash: chat.subjectHash,
        })
        .catch(() => undefined);
      unsent += done?.unsent ?? 0;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return { taken: taken.length + relayed.messages, unsent, failed };
  } catch (cause) {
    logFailure("circle copies", cause);
    return { taken: 0, unsent: 0, failed: true };
  }
}

/** Whether `receiverUserId` blocked `senderUserId`: then their copy is theirs to keep (D14). */
async function blockedBy(receiverUserId: string, senderUserId: string) {
  const blocks = await blocksOf(db, receiverUserId);
  return blocks.some(
    (row) => row.otherUserId === senderUserId && row.kind === "block"
  );
}

/**
 * "Forget what I sent dhruv" (PX10, D3): every copy of what they sent this person since a time,
 * gone for everyone, unsent where the channel still can, and every held line to them dropped
 * (A11). After the receiver blocked them, the receiver's copy stays theirs (D14): only what is still
 * held goes. What it came to, by count: lines and things taken, and how many may still be seen.
 */
export async function forgetSentTo(input: {
  readonly senderUserId: string;
  readonly receiverUserId: string;
  readonly since?: Date | undefined;
  readonly now?: number | undefined;
}) {
  const now = input.now ?? Date.now();
  const held = await dropHeldRelays(db, {
    senderUserId: input.senderUserId,
    receiverUserId: input.receiverUserId,
  });
  if (await blockedBy(input.receiverUserId, input.senderUserId)) {
    return { taken: 0, kept: 0, keptOn: undefined, held };
  }
  const rows = await relaysFrom(db, {
    senderUserId: input.senderUserId,
    receiverUserId: input.receiverUserId,
    since: input.since,
  });
  const done = await takeBack(rows, now);
  return {
    taken: done.messages,
    kept: done.kept,
    keptOn: done.keptOn,
    held,
  };
}

/**
 * "Forget what yash sent me": the receiver's own copies of what one person sent them, or anyone
 * when no one is named, gone from here, and with `since` only what came from then on (SAF3, G4 of
 * the outside review: it took every copy whatever the time). Their screen is theirs: nothing of it
 * is unsent. Says how many went.
 */
export async function forgetReceivedFrom(input: {
  readonly receiverUserId: string;
  readonly senderUserId?: string | undefined;
  readonly since?: Date | undefined;
}) {
  const { since } = input;
  const rows = (
    await relaysTo(db, {
      receiverUserId: input.receiverUserId,
      senderUserId: input.senderUserId,
    })
  ).filter(
    (row) => since === undefined || row.createdAt.getTime() >= since.getTime()
  );
  const taken = await takeRelayCopies(db, rows);
  await deleteBlobs(taken.files);
  return { taken: taken.messages.length };
}

/**
 * Everything they sent anyone since a time (`forgetStores`' `people_sent`, "forget everything since
 * yesterday"), taken back for everyone as "forget what I sent" does, receiver by receiver so a
 * block still keeps that receiver's copy theirs (D14).
 */
export async function forgetAllSentBy(senderUserId: string, since?: Date) {
  const rows = await relaysFrom(db, { senderUserId, since });
  const receivers = [...new Set(rows.map((row) => row.receiverUserId))];
  let taken = 0;
  let kept = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One receiver at a time, a handful. */
  for (const receiverUserId of receivers) {
    const done = await forgetSentTo({ senderUserId, receiverUserId, since });
    taken += done.taken;
    kept += done.kept;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { taken, kept };
}

/**
 * Who still holds a copy of a made file of theirs that a forget is taking (A19): "forget the Goa
 * sheet" ends their own file, and the copy they sent stays with each receiver until they say
 * "forget what I sent dhruv". The receivers, by id.
 */
export async function receiversHoldingCopies(
  senderUserId: string,
  terms: readonly string[]
) {
  const rows = await madeFilesThatMightSay(db, {
    userId: senderUserId,
    terms,
    now: new Date(),
  });
  const carried = await relaysCarrying(db, {
    senderUserId,
    madeFileIds: rows.map((row) => row.id),
  });
  return [
    ...new Set(
      carried
        .filter((row) => row.madeFileIds.length > 0)
        .map((row) => row.receiverUserId)
    ),
  ];
}
