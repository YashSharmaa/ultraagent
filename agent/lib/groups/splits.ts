/**
 * A bill split in a group for its owner (decision GR11): one card, drawn from its row after every
 * change. Every figure is code's (`core/groups/split.ts`). Where the owner paid and the money last
 * mile is on (N5, behind `moneyLastMile`, at `internal` for the founders and testers, EON3), each
 * share gets a button to pay the owner: in India our `/pay/<token>` page, which opens their UPI app
 * with the amount filled in (decision FN6); in Australia copy buttons for the owner's PayID and the
 * amount. The owner's details come from their own chat, sealed, and never from the room. A member's
 * "I've paid" is a claim, shown as one; only the owner says a share is paid. Someone new in the room
 * takes the owner's details off every card there until the owner says otherwise (GR14).
 */
import { productionComposition } from "@compose/production";
import { and, eq, gt } from "drizzle-orm";
import { ownEntry } from "@core/control-plane/decide";
import {
  moneyIn,
  splitCard,
  splitIsSettled,
  splitManageView,
  splitNudgeLine,
} from "@core/groups/cards";
import type { SplitCardState, SplitPay } from "@core/groups/cards";
import { contextExpiresAt, groupContextHours } from "@core/groups/policy";
import type { SplitResult } from "@core/groups/split";
import { db } from "@db";
import {
  claimNudge,
  claimShare,
  confirmShare,
  createGroupSplit,
  directConversationOf,
  forgetPayDetails,
  groupById,
  groupsOfOwner,
  marksOfSplit,
  noteSplitCard,
  openErrandsOfGroup,
  readPayDetail,
  setSplitState,
  splitsWithAgingLinks,
} from "@db/services/groups";
import type { GroupRow, GroupSplitRow } from "@db/services/groups";
import { payLinks } from "@db/schema/finishing";
import { mintPayLink } from "@db/services/pay-links";
import { publicOrigin } from "@shared/environment/origin";
import { auditLater, logFailure } from "../messaging/trace";
import {
  changeInRoom,
  fill,
  groupWords,
  nameOf,
  ownerOf,
  privateWord,
  sayInRoom,
  tellOwner,
} from "./room";

/** A card's pay links are made again before 7D's day runs out (FN6). */
const linksFreshMs = 20 * 60 * 60 * 1000;

/** The money last mile, as N5 holds it: on only where its flag is, at `internal` or a dev market. */
async function moneyLastMileOn(market: string) {
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  return (
    entry?.features.moneyLastMile === true &&
    (entry.status === "internal" || entry.devOnly)
  );
}

/** How the others could pay the owner, by the bill's currency. */
function payKindFor(currency: string): GroupSplitRow["payKind"] {
  switch (currency.toUpperCase()) {
    case "INR":
      return "upi";
    case "AUD":
      return "payid";
    default:
      return "none";
  }
}

async function cardStateOf(
  group: GroupRow,
  split: GroupSplitRow
): Promise<SplitCardState> {
  const { copy } = await groupWords();
  const marks = await marksOfSplit(db, split.id, new Date());
  return {
    id: split.id,
    label: split.label,
    currency: split.currency,
    totalMinor: split.totalMinor,
    payer: split.payer ?? undefined,
    shares: split.shares.map((share, index) => {
      const mark = marks.find((entry) => entry.share === index);
      return {
        name: share.name,
        amountMinor: share.amountMinor,
        claimedBy: mark?.claimedBy,
        confirmed: mark?.confirmed,
        nudged: mark?.nudged,
      };
    }),
    hadCharges: split.hadCharges,
    state: split.state,
    owner: ownerOf(copy, group),
  };
}

/** The pay button behind each share that still owes, as our own page's address (FN6). */
async function upiLinks(
  group: GroupRow,
  split: GroupSplitRow,
  card: SplitCardState,
  address: string
) {
  const origin = publicOrigin();
  const direct = await directConversationOf(
    db,
    group.ownerUserId,
    group.channel
  );
  const links = new Map<number, string>();
  if (origin === undefined || !direct) return links;
  const { copy } = await groupWords();
  for (const [index, share] of card.shares.entries()) {
    if (
      index === card.payer ||
      share.confirmed === true ||
      share.amountMinor <= 0
    ) {
      continue;
    }
    /* oxlint-disable-next-line eslint/no-await-in-loop -- A handful of rows, one at a time. */
    const { token } = await mintPayLink(db, {
      conversationId: direct.id,
      userId: group.ownerUserId,
      market: group.market,
      payeeAddress: address,
      payeeName: ownerOf(copy, group),
      amountMinor: share.amountMinor,
      currency: "INR",
      note: split.label.slice(0, 50),
      // The owner's own words in their own chat (GR11).
      source: "their_words",
      now: Date.now(),
    });
    links.set(index, `${origin}/pay/${token}`);
  }
  return links;
}

/** What the card carries for paying, from the flag, the room and the owner's own details. */
async function payOf(
  group: GroupRow,
  split: GroupSplitRow,
  card: SplitCardState
): Promise<{ readonly pay: SplitPay; readonly minted: boolean }> {
  if (split.payKind === "none" || card.payer === undefined) {
    return { pay: { kind: "none" }, minted: false };
  }
  if (!(await moneyLastMileOn(group.market))) {
    return { pay: { kind: "none" }, minted: false };
  }
  const detail = await readPayDetail(
    db,
    group.ownerUserId,
    split.payKind
  ).catch(() => undefined);
  if (!detail) return { pay: { kind: "none" }, minted: false };
  // Someone new is in the room: the owner's details stay off until they say (GR14).
  if (group.roomChangedAt !== null)
    return { pay: { kind: "held" }, minted: false };
  if (split.payKind === "payid") {
    return {
      pay: {
        kind: "payid",
        payId: detail.value,
        reference: split.label.slice(0, 60),
      },
      minted: false,
    };
  }
  return {
    pay: {
      kind: "upi",
      links: await upiLinks(group, split, card, detail.value),
    },
    minted: true,
  };
}

/** Whether the one who paid is the owner, by the first name the room knows them by. */
function ownerPaid(
  group: GroupRow,
  split: Extract<SplitResult, { readonly ok: true }>
) {
  const payer =
    split.payer === undefined ? undefined : split.shares[split.payer]?.name;
  const owner = group.ownerName?.trim().toLowerCase();
  return (
    payer !== undefined &&
    owner !== undefined &&
    owner !== "" &&
    payer.trim().toLowerCase() === owner
  );
}

export type PostSplit =
  | {
      readonly ok: true;
      readonly splitId: string;
      /** The owner is asked for their details in their own chat, which then go on the card. */
      readonly askedFor?: "upi" | "payid" | undefined;
      readonly pay: SplitPay["kind"];
    }
  | { readonly ok: false; readonly reason: "paused" | "not_sent" };

/** The split, kept and posted as its card, with the owner asked for their details if it needs them. */
export async function postSplit(input: {
  readonly group: GroupRow;
  readonly label: string;
  readonly currency: string;
  readonly split: Extract<SplitResult, { readonly ok: true }>;
}): Promise<PostSplit> {
  const { group, split } = input;
  if (group.pausedAt !== null) return { ok: false, reason: "paused" };
  const row = await createGroupSplit(db, {
    groupId: group.id,
    ownerUserId: group.ownerUserId,
    label:
      input.label.replaceAll(/\s+/gu, " ").trim().slice(0, 80) || "the bill",
    currency: input.currency.toUpperCase(),
    totalMinor: split.totalMinor,
    payer: split.payer ?? null,
    shares: split.shares.map(({ name, amountMinor, lines }) => ({
      name,
      amountMinor,
      lines: [...lines],
    })),
    hadCharges: split.chargesMinor > 0,
    // Pay buttons pay the owner, so only where the owner is the one who paid: someone else's
    // account is never theirs to give, and a payer nobody can tell is the owner gets none.
    payKind: ownerPaid(group, split) ? payKindFor(input.currency) : "none",
  });
  const { copy } = await groupWords();
  const card = await cardStateOf(group, row);
  const { pay, minted } = await payOf(group, row, card);
  const drawn = splitCard(copy, card, pay);
  const outcome = await sayInRoom(group, {
    key: `group-split:${row.id}`,
    text: drawn.text,
    buttons: drawn.buttons,
  }).catch((cause: unknown) => {
    logFailure("group split", cause);
    return undefined;
  });
  if (
    outcome === undefined ||
    !(outcome.mode === "native" || outcome.mode === "degraded")
  ) {
    await setSplitState(db, row.id, "cancelled");
    return { ok: false, reason: "not_sent" };
  }
  await noteSplitCard(db, row.id, {
    messageId: "id" in outcome ? outcome.id : undefined,
    linksAt: minted ? new Date() : undefined,
  });
  auditLater({
    type: "group.split_posted",
    actor: { kind: "agent" },
    subject: group.ownerSubjectHash,
    market: group.market,
    channel: group.channel,
    reasonCode: pay.kind,
    itemCount: split.shares.length,
  });
  // The owner paid and would get pay buttons with their details: they are asked, in their chat.
  const askedFor =
    pay.kind === "none" &&
    row.payKind !== "none" &&
    (await moneyLastMileOn(group.market)) &&
    !(await readPayDetail(db, group.ownerUserId, row.payKind).catch(
      () => undefined
    ))
      ? row.payKind
      : undefined;
  if (askedFor !== undefined) {
    await tellOwner(group, {
      key: `group-split-details:${row.id}`,
      text: fill(
        askedFor === "upi" ? copy.splitNeedsUpi : copy.splitNeedsPayId,
        {
          label: row.label,
        }
      ),
      askedForThisTime: true,
    });
  }
  return { ok: true, splitId: row.id, askedFor, pay: pay.kind };
}

/** The card drawn again from its rows and changed in place; settled once nobody owes. */
export async function redrawSplit(group: GroupRow, split: GroupSplitRow) {
  if (split.cardMessageId === null) return;
  const { copy } = await groupWords();
  const card = await cardStateOf(group, split);
  if (split.state === "open" && splitIsSettled(card)) {
    await setSplitState(db, split.id, "settled");
  }
  const { pay, minted } = await payOf(group, split, card);
  const drawn = splitCard(
    copy,
    split.state === "open" && splitIsSettled(card)
      ? { ...card, state: "settled" }
      : card,
    pay
  );
  const outcome = await changeInRoom(group, {
    messageId: split.cardMessageId,
    key: `group-split:${split.id}:${String(Date.now())}`,
    text: drawn.text,
    buttons: drawn.buttons,
  }).catch((cause: unknown) => {
    logFailure("group split card", cause);
    return undefined;
  });
  const movedTo =
    outcome && (outcome.mode === "native" || outcome.mode === "degraded")
      ? outcome.id
      : undefined;
  await noteSplitCard(db, split.id, {
    messageId:
      movedTo !== undefined && movedTo !== split.cardMessageId
        ? movedTo
        : undefined,
    linksAt: minted ? new Date() : undefined,
  });
}

/** Every open split in a group drawn again: after the room changed, or the owner said yes. */
export async function redrawSplitsIn(group: GroupRow) {
  const { splits } = await openErrandsOfGroup(db, group.id);
  const flagOn = await moneyLastMileOn(group.market);
  let carried = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A group's few splits, one at a time. */
  for (const split of splits) {
    // Whether its card can carry the owner's details at all: the flag, their payer, their details.
    if (
      flagOn &&
      split.payKind !== "none" &&
      split.payer !== null &&
      (await readPayDetail(db, group.ownerUserId, split.payKind).catch(
        () => undefined
      )) !== undefined
    ) {
      carried += 1;
    }
    await redrawSplit(group, split).catch((cause: unknown) => {
      logFailure("group split redraw", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { splits: splits.length, carriedPayDetails: carried };
}

/** The owner gave their details in their own chat: their open splits get them now. */
export async function redrawOwnersSplits(ownerUserId: string) {
  /* oxlint-disable eslint/no-await-in-loop -- Their few groups, one at a time. */
  for (const group of await groupsOfOwner(db, ownerUserId)) {
    if (group.pausedAt !== null) continue;
    await redrawSplitsIn(group).catch((cause: unknown) => {
      logFailure("group splits redraw", cause);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * "Forget my UPI ID" or PayID (D3, SAF44): the sealed detail goes, and so does every place it was
 * still shown. The owner's open split cards are drawn again with no pay line (as `set_pay_details`
 * draws them with one), and every pay link of theirs still open that paid their own UPI ID goes,
 * so `/pay/<token>` from a card already in a group stops showing it. A link that paid anyone else
 * (a store's or a person's they asked to pay) is theirs to use and stays. Where the UPI ID could
 * not be read before it went, the links cannot be told apart and none is deleted: that is said,
 * never "forgotten" alone. How many details went, and whether every link of theirs went too.
 */
export async function forgetOwnersPayDetails(
  ownerUserId: string,
  kind: "upi" | "payid" | undefined,
  now = Date.now()
) {
  const upi =
    kind === "payid"
      ? { value: undefined }
      : await readPayDetail(db, ownerUserId, "upi").then(
          (detail) => ({ value: detail?.value }),
          (cause: unknown) => {
            logFailure("group split links", cause);
            return undefined;
          }
        );
  const gone = await forgetPayDetails(db, ownerUserId, kind);
  const linksGone =
    upi === undefined
      ? false
      : upi.value === undefined
        ? true
        : await db
            .delete(payLinks)
            .where(
              and(
                eq(payLinks.userId, ownerUserId),
                eq(payLinks.source, "their_words"),
                eq(payLinks.payeeAddress, upi.value),
                gt(payLinks.expiresAt, new Date(now))
              )
            )
            .then(
              () => true,
              (cause: unknown) => {
                logFailure("group split links", cause);
                return false;
              }
            );
  await redrawOwnersSplits(ownerUserId).catch((cause: unknown) => {
    logFailure("group splits after details", cause);
  });
  return { gone, linksGone };
}

/**
 * A member's "I've paid" on a share (GR7): kept as their claim, with the first name they show,
 * for the group's context hours. It moves no money and needs the owner's word to be paid.
 */
export async function claimOnSplit(input: {
  readonly group: GroupRow;
  readonly split: GroupSplitRow;
  readonly share: number;
  readonly by: string | undefined;
}) {
  const { group, split, share } = input;
  if (
    split.state !== "open" ||
    share === split.payer ||
    split.shares[share] === undefined
  ) {
    return false;
  }
  const { plane, copy } = await groupWords();
  const hours = groupContextHours(ownEntry(plane.markets, group.market));
  const claimed = await claimShare(db, {
    splitId: split.id,
    share,
    by: input.by ?? copy.someone,
    expiresAt: new Date(contextExpiresAt(Date.now(), hours)),
  });
  if (claimed) await redrawSplit(group, split);
  return claimed;
}

/** The owner's own view of who has paid, as a word to them alone (GR10). */
export async function manageSplit(input: {
  readonly group: GroupRow;
  readonly split: GroupSplitRow;
  readonly tap?:
    | { readonly senderId: string; readonly tapId?: string | undefined }
    | undefined;
}) {
  const { group, split } = input;
  const { copy } = await groupWords();
  const card = await cardStateOf(group, split);
  const groupName = nameOf(copy, group);
  return privateWord(group, {
    key: `group-split-manage:${split.id}:${String(Date.now())}`,
    tap: input.tap,
    inGroup: splitManageView(copy, card, { inChat: false, group: groupName }),
    inChat: splitManageView(copy, card, { inChat: true, group: groupName }),
  });
}

/** The owner says a share is paid. */
export async function confirmOnSplit(
  group: GroupRow,
  split: GroupSplitRow,
  share: number
) {
  if (split.state !== "open" || split.shares[share] === undefined) return false;
  await confirmShare(db, split.id, share);
  await redrawSplit(group, split);
  return true;
}

/**
 * One reminder to a share, in the group, at the owner's word, and never a second (D2): the share's
 * name, the owner's and the amount, with its pay button where the card has one.
 */
export async function nudgeOnSplit(
  group: GroupRow,
  split: GroupSplitRow,
  share: number
) {
  if (split.state !== "open" || share === split.payer) return "closed" as const;
  const { copy } = await groupWords();
  const card = await cardStateOf(group, split);
  const line = splitNudgeLine(copy, card, share);
  if (line === undefined) return "closed" as const;
  if (!(await claimNudge(db, split.id, share))) return "already" as const;
  const { pay } = await payOf(group, split, card);
  const link = pay.kind === "upi" ? pay.links.get(share) : undefined;
  const owing = card.shares[share];
  await sayInRoom(group, {
    key: `group-split-nudge:${split.id}:${String(share)}`,
    text: line,
    buttons:
      link === undefined || owing === undefined
        ? undefined
        : [
            [
              {
                kind: "url",
                label: fill(copy.splitPayButton, {
                  name: owing.name,
                  amount: moneyIn(card.currency, owing.amountMinor),
                }),
                value: link,
              },
            ],
          ],
  });
  return "sent" as const;
}

/** The owner cancels it: the card says so, and its buttons go. */
export async function cancelSplit(group: GroupRow, split: GroupSplitRow) {
  if (!(await setSplitState(db, split.id, "cancelled"))) return false;
  await redrawSplit(group, { ...split, state: "cancelled" });
  return true;
}

/** Every few minutes: an open card's pay links made again before they lapse (FN6's day). */
export async function sweepSplits(now: number) {
  let redrawn = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A few cards, one at a time. */
  for (const { split, group } of await splitsWithAgingLinks(
    db,
    new Date(now - linksFreshMs)
  )) {
    await redrawSplit(group, split).catch((cause: unknown) => {
      logFailure("group split links", cause);
    });
    redrawn += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return redrawn;
}

/** The group a split is in, for a tap that names only the split. */
export async function groupOfSplit(split: GroupSplitRow) {
  return groupById(db, split.groupId);
}
