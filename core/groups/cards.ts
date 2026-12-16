/**
 * The words and buttons of what the agent posts about a group's poll or split (decisions GR8,
 * GR10, GR11, GR14), from rows and copy alone: no model writes a figure, a name or a button here.
 * A split card is one living message: it is drawn again from its row after every claim, and a
 * newcomer in the room takes the owner's pay details off it until the owner says otherwise. Pure.
 */
import { dollars, rupees } from "../commerce/last-mile";
import type { Button, ButtonRows } from "../ports/channel";
import { currencyDigits } from "../turn/disclosure";
import type { GroupCopy } from "./copy";
import { pollKey, splitKey } from "./keys";
import type { PollResult } from "./poll";

/** What goes to the room or the owner: the words, and the buttons under them. */
export interface GroupCard {
  readonly text: string;
  readonly buttons: ButtonRows;
}

/** Money as a person reads it, in the bill's own currency. */
export function moneyIn(currency: string, minor: number) {
  switch (currency.toUpperCase()) {
    case "INR":
      return rupees(minor);
    case "AUD":
    case "USD":
    case "CAD":
    case "NZD":
    case "SGD":
      return dollars(minor);
    default: {
      // In its own smallest units: whole won and yen, three places for dinars (ISO 4217).
      const digits = currencyDigits(currency);
      return `${currency.toUpperCase()} ${(minor / 10 ** digits).toFixed(digits)}`;
    }
  }
}

function fill(text: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (out, [key, value]) => out.replaceAll(`{{${key}}}`, value),
    text
  );
}

interface SplitShareState {
  readonly name: string;
  readonly amountMinor: number;
  /** Someone tapped "I've paid" on it: their first name, as a label. */
  readonly claimedBy?: string | undefined;
  /** The owner said it is paid. */
  readonly confirmed?: boolean | undefined;
  /** It was reminded once, at the owner's word. */
  readonly nudged?: boolean | undefined;
}

export interface SplitCardState {
  readonly id: string;
  readonly label: string;
  readonly currency: string;
  readonly totalMinor: number;
  /** Who paid, by place in `shares`. */
  readonly payer?: number | undefined;
  readonly shares: readonly SplitShareState[];
  readonly hadCharges: boolean;
  readonly state: "open" | "settled" | "cancelled";
  /** The owner's first name, as a label. */
  readonly owner: string;
}

/**
 * How everyone pays the one who paid, where that is the owner. `upi`: a button each to our
 * `/pay/<token>` page (FN6), behind N5's flag. `payid`: copy buttons for the owner's PayID. `held`:
 * someone new joined, so the owner's details are off until they say (GR14). `none`: no buttons.
 */
export type SplitPay =
  | {
      readonly kind: "upi";
      /** Our page for each share, by its place. */
      readonly links: ReadonlyMap<number, string>;
    }
  | {
      readonly kind: "payid";
      readonly payId: string;
      readonly reference: string;
    }
  | { readonly kind: "held" }
  | { readonly kind: "none" };

/** Whether a share still owes the one who paid. */
function owes(card: SplitCardState, index: number) {
  const share = card.shares[index];
  return (
    share !== undefined &&
    index !== card.payer &&
    card.payer !== undefined &&
    share.confirmed !== true &&
    share.amountMinor > 0
  );
}

/** Every share paid but the payer's own, or a split nobody is owed on. */
export function splitIsSettled(card: SplitCardState) {
  if (card.payer === undefined) {
    return card.shares.every((share) => share.confirmed === true);
  }
  return card.shares.every((_, index) => !owes(card, index));
}

/** The split card: its words, then a row a share with its pay and claim buttons, then the owner's. */
export function splitCard(
  copy: GroupCopy,
  card: SplitCardState,
  pay: SplitPay
): GroupCard {
  const money = (minor: number) => moneyIn(card.currency, minor);
  const payerName =
    card.payer === undefined ? "" : (card.shares[card.payer]?.name ?? "");
  const lines = card.shares.map((share, index) => {
    const amount = money(share.amountMinor);
    const line =
      card.payer === undefined
        ? fill(copy.splitShare, { name: share.name, amount })
        : index === card.payer
          ? fill(copy.splitPayerShare, { name: share.name, amount })
          : fill(copy.splitOwes, {
              name: share.name,
              payer: payerName,
              amount,
            });
    if (share.confirmed === true && index !== card.payer) {
      return fill(copy.splitConfirmed, { line });
    }
    if (share.claimedBy !== undefined && index !== card.payer) {
      return fill(copy.splitClaimed, { line, who: share.claimedBy });
    }
    return line;
  });
  const heading = fill(copy.splitHeading, {
    label: card.label,
    total: money(card.totalMinor),
    count: String(card.shares.length),
  });
  if (card.state === "cancelled") {
    return {
      text: [
        fill(copy.splitCancelled, { label: card.label, owner: card.owner }),
      ].join("\n"),
      buttons: [],
    };
  }
  const settled = card.state === "settled" || splitIsSettled(card);
  const payNote =
    settled || card.payer === undefined
      ? undefined
      : pay.kind === "upi"
        ? fill(copy.splitPayUpi, { payer: payerName })
        : pay.kind === "payid"
          ? fill(copy.splitPayPayId, { payer: payerName })
          : pay.kind === "held"
            ? fill(copy.splitHeld, { payer: payerName })
            : fill(copy.splitPayOwn, { payer: payerName });
  const text = [
    heading,
    ...lines,
    ...(card.hadCharges ? [copy.splitCharges] : []),
    ...(payNote ? [payNote] : []),
    ...(settled ? [copy.splitSettled] : []),
  ].join("\n");
  if (settled) return { text, buttons: [] };
  const rows: Button[][] = [];
  if (pay.kind === "payid") {
    rows.push([
      { kind: "copy", label: copy.splitCopyPayId, value: pay.payId },
      { kind: "copy", label: copy.splitCopyReference, value: pay.reference },
    ]);
  }
  for (const [index, share] of card.shares.entries()) {
    if (!owes(card, index)) continue;
    const amount = money(share.amountMinor);
    const row: Button[] = [];
    const link = pay.kind === "upi" ? pay.links.get(index) : undefined;
    if (link !== undefined) {
      row.push({
        kind: "url",
        label: fill(copy.splitPayButton, { name: share.name, amount }),
        value: link,
      });
    }
    if (pay.kind === "payid") {
      row.push({
        kind: "copy",
        label: fill(copy.splitCopyAmount, { name: share.name, amount }),
        value: (
          share.amountMinor /
          10 ** currencyDigits(card.currency)
        ).toFixed(currencyDigits(card.currency)),
      });
    }
    if (share.claimedBy === undefined) {
      row.push({
        kind: "callback",
        label: fill(copy.splitClaimButton, { name: share.name }),
        value: splitKey({ kind: "claim", split: card.id, share: index }),
      });
    }
    if (row.length > 0) rows.push(row);
  }
  rows.push([
    {
      kind: "callback",
      label: copy.splitManageButton,
      value: splitKey({ kind: "manage", split: card.id }),
    },
    {
      kind: "callback",
      label: copy.splitCancelButton,
      value: splitKey({ kind: "cancel", split: card.id }),
    },
  ]);
  return { text, buttons: rows };
}

/**
 * The owner's own view of who has paid, as a private word in the group or a line in their chat
 * (GR10): each share's state, with [<name> paid] and, once a share, [Remind <name>].
 */
export function splitManageView(
  copy: GroupCopy,
  card: SplitCardState,
  where: { readonly inChat: boolean; readonly group: string }
): GroupCard {
  const money = (minor: number) => moneyIn(card.currency, minor);
  const heading = where.inChat
    ? fill(copy.splitManageInChat, { label: card.label, group: where.group })
    : fill(copy.splitManage, { label: card.label });
  const lines = card.shares.flatMap((share, index) => {
    if (index === card.payer) return [];
    const values = {
      name: share.name,
      amount: money(share.amountMinor),
      who: share.claimedBy ?? "",
    };
    if (share.confirmed === true) return [fill(copy.splitStatePaid, values)];
    if (share.claimedBy !== undefined) {
      return [fill(copy.splitStateClaimed, values)];
    }
    return [fill(copy.splitStateOpen, values)];
  });
  const rows = card.shares.flatMap((share, index) => {
    if (!owes(card, index) && !(card.payer === undefined && !share.confirmed)) {
      return [];
    }
    const row: Button[] = [
      {
        kind: "callback",
        label: fill(copy.splitConfirmButton, { name: share.name }),
        value: splitKey({ kind: "confirm", split: card.id, share: index }),
      },
    ];
    if (share.nudged !== true && card.payer !== undefined) {
      row.push({
        kind: "callback",
        label: fill(copy.splitNudgeButton, { name: share.name }),
        value: splitKey({ kind: "nudge", split: card.id, share: index }),
      });
    }
    return [row];
  });
  return { text: [heading, ...lines].join("\n"), buttons: rows };
}

/** The one reminder to a share, posted in the group at the owner's word. */
export function splitNudgeLine(
  copy: GroupCopy,
  card: SplitCardState,
  share: number
) {
  const owing = card.shares[share];
  if (owing === undefined) return undefined;
  return fill(copy.splitNudge, {
    name: owing.name,
    owner: card.owner,
    label: card.label,
    amount: moneyIn(card.currency, owing.amountMinor),
  });
}

/** How a poll came out, as the room reads it. */
export function pollResultLine(
  copy: GroupCopy,
  poll: { readonly question: string; readonly options: readonly string[] },
  result: PollResult
) {
  switch (result.kind) {
    case "winner":
      return fill(copy.pollWinner, {
        question: poll.question,
        winner: poll.options[result.option] ?? "",
        votes: String(result.votes),
        voters: String(result.voters),
      });
    case "tie":
      return fill(copy.pollTie, {
        question: poll.question,
        options: result.options
          .map((option) => poll.options[option] ?? "")
          .join(copy.listAnd),
        votes: String(result.votes),
      });
    default:
      return fill(copy.pollNobody, { question: poll.question });
  }
}

/** Each answer and its count, for the owner's own chat: "Biryani 3, Thali 2, Chinese 0". */
export function pollTally(
  options: readonly string[],
  counts: readonly number[]
) {
  return options
    .map((option, index) => `${option} ${String(counts[index] ?? 0)}`)
    .join(", ");
}

/** The owner's [End it now] under a poll they started (GR8). */
export function pollButtons(copy: GroupCopy, pollId: string): ButtonRows {
  return [
    [
      {
        kind: "callback",
        label: copy.pollEndButton,
        value: pollKey({ kind: "end", poll: pollId }),
      },
    ],
  ];
}

export { fill as fillGroupCopy };
