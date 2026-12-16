/**
 * What disconnecting an account deletes here, store by store, and the receipt that names each one
 * (MC-06, W-45, GAP-29; decision RR12). Disconnecting takes the grant back at the vendor where an
 * app can, and every copy, index or cache of what came from it goes with it: what was filed from
 * it, the cards and watches built on it, the work that read it with what that work found, a code
 * project it was brought into, and the AI framework's copy of each conversation that read it.
 *
 * What stays is named too, for what it is: what they said yes to keeping (a memory line holding
 * something a read showed is kept only on their yes, by `memoryGate` in
 * `agent/lib/messaging/taint.ts`), the pages and files made on their ask, our replies in their
 * chat, and a record with no words in it.
 * A legal hold keeps the copies as they are; access still ends. Pure: the receipt's words are copy
 * (`core/rights/copy.ts`), and a model writes none of it.
 */
import type { RightsCopy } from "./copy";

/** Every store a disconnect reaches, in the order the receipt says them. */
export const disconnectStores = [
  /** The grant itself: its keys, its consent dates, an unfinished connect link, a held grant. */
  "grant",
  /** Our own copies of the drafts we saved in their mailbox (`work_drafts`). */
  "drafts",
  /** How they write, learnt from their sent mail (`work_style_notes`). */
  "style_note",
  /** The work desk's cards of their inbox or their deals (`work_cards`). */
  "inbox_cards",
  /** Trips, bills and deliveries filed from their own inbox (`filed_items`, WT8). */
  "filed_mail",
  /** Watches that read it: a reply, a calendar event, something filed from it (`monitors`). */
  "watches",
  /** A deal flow run over their mailbox, with the decks it read (`deal_flow_runs`). */
  "deal_flow",
  /** A portfolio chase over their mailbox, with its rows (`portfolio_chases`). */
  "portfolio_chases",
  /** A trip offered from their mail that they never took up (`trips`, TR2). */
  "offered_trips",
  /** Orders followed from their mail, with their looks (`followed_orders`, C3, PU-8). */
  "followed_orders",
  /** What they added to a team from that store: its files stop being listed (`team_items`, TMK9). */
  "team_items",
  /** Background work that held one of its tools, with what it read and found (`background_tasks`). */
  "work",
  /** A routine's runs that read it, with what each kept (`scheduled_agent_runs`, F49). */
  "routine_runs",
  /** A code project its data was brought into, with its files and machines (HX167). */
  "code_projects",
  /** What the AI framework held of each conversation of theirs, which ends and starts afresh. */
  "sessions",
] as const;
export type DisconnectStore = (typeof disconnectStores)[number];

const storeSet: ReadonlySet<string> = new Set(disconnectStores);

export function isDisconnectStore(value: string): value is DisconnectStore {
  return storeSet.has(value);
}

/** What happened at the vendor (`VendorStep` in `core/app/model.ts`, the app's own words). */
export type DisconnectVendorStep =
  | "revoked"
  | "not_at_vendor"
  | "failed"
  | "none";

export interface DisconnectReceipt {
  /** The provider as a person reads it: "Google". */
  readonly provider: string;
  /** An account was connected, so there was a grant to take back. */
  readonly connected: boolean;
  readonly deleted: readonly {
    readonly store: DisconnectStore;
    readonly count: number;
  }[];
  readonly vendor: DisconnectVendorStep;
  /** A legal hold kept the copies; only access went. */
  readonly held: boolean;
  /**
   * The hold could not be read, so the copies were kept as a hold would keep them, and that is
   * said as unfinished, never as a hold (finding 120). The sweep deletes them once it can read.
   */
  readonly holdUnread?: boolean | undefined;
  /** A store this could not finish, so a partial deletion cannot read as a whole one. */
  readonly incomplete: readonly DisconnectStore[];
  /**
   * Another account at this provider stays connected, so only this one's access went and what was
   * kept from the provider stays until the last one goes (SAF43): never said as deleted (SAF55).
   */
  readonly keptForOthers?: boolean | undefined;
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{{${key}}}`, value),
    template
  );
}

/** Things in a row as a person says them: "a", "a and b", "a, b and c". */
function inARow(items: readonly string[], and: string) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1) ?? ""}`;
}

const storeWords = {
  grant: "disconnectGrant",
  drafts: "disconnectDrafts",
  style_note: "disconnectStyleNote",
  inbox_cards: "disconnectCards",
  filed_mail: "disconnectFiled",
  watches: "disconnectWatches",
  deal_flow: "disconnectDealFlow",
  portfolio_chases: "disconnectChases",
  offered_trips: "disconnectTrips",
  followed_orders: "disconnectOrders",
  team_items: "disconnectTeamItems",
  work: "disconnectWork",
  routine_runs: "disconnectRoutineRuns",
  code_projects: "disconnectProjects",
  sessions: "disconnectSessions",
} as const satisfies Readonly<Record<DisconnectStore, keyof RightsCopy>>;

/** Each store that held something, in the receipt's order, as "3 cards of your inbox". */
export function deletedStores(
  copy: RightsCopy,
  receipt: Pick<DisconnectReceipt, "deleted" | "provider">
) {
  const counted = new Map<DisconnectStore, number>();
  for (const { store, count } of receipt.deleted) {
    counted.set(store, (counted.get(store) ?? 0) + count);
  }
  // The grant itself is the first line's, which says what ended at the vendor.
  return disconnectStores.flatMap((store) => {
    const count = counted.get(store) ?? 0;
    return count > 0 && store !== "grant"
      ? [
          fill(copy[storeWords[store]], {
            count: String(count),
            provider: receipt.provider,
          }),
        ]
      : [];
  });
}

/**
 * What they read in chat, at most four short lines: what ended at the vendor (`vendorLine`, the
 * connect words the founders reviewed, chosen by what the vendor said), what was deleted here by
 * store and count, what stays and how to have it go, and what is out of reach. Everything here
 * comes from the receipt, which comes from what the deletion returned.
 */
export function disconnectReceiptLines(input: {
  readonly copy: RightsCopy;
  readonly receipt: DisconnectReceipt;
  readonly vendorLine: string;
}): readonly string[] {
  const { copy, receipt, vendorLine } = input;
  const values = { provider: receipt.provider };
  const stores = deletedStores(copy, receipt);
  const deleted = receipt.held
    ? fill(copy.disconnectHeld, values)
    : receipt.holdUnread === true
      ? fill(copy.disconnectHoldUnread, values)
      : stores.length === 0
        ? fill(copy.disconnectNothingElse, values)
        : fill(copy.disconnectDeleted, {
            ...values,
            deleted: inARow(stores, copy.shortAnd),
          });
  const incomplete =
    receipt.incomplete.length === 0
      ? ""
      : fill(copy.disconnectIncomplete, {
          ...values,
          what: incompleteWhat(copy, receipt.provider, receipt.incomplete),
        });
  return [
    vendorLine,
    [deleted, incomplete].filter(Boolean).join(" "),
    fill(copy.disconnectKept, values),
    fill(copy.disconnectOutside, values),
  ].filter(Boolean);
}

/** What could not be finished, as `disconnectIncomplete`'s `{{what}}` says it. */
export function incompleteWhat(
  copy: RightsCopy,
  provider: string,
  stores: readonly DisconnectStore[]
) {
  return inARow(
    stores.map((store) =>
      fill(copy[storeWords[store]], { provider, count: "" }).trim()
    ),
    copy.shortAnd
  );
}

/**
 * Which note the web account shows after a disconnect, from its receipt (finding 27): "it is
 * deleted" only when access ended as asked, no hold kept anything and every store was finished.
 */
export function webDoneOf(
  receipt: Pick<
    DisconnectReceipt,
    "vendor" | "held" | "incomplete" | "holdUnread" | "keptForOthers"
  >
):
  | "disconnected"
  | "revoke_failed"
  | "held"
  | "incomplete"
  | "kept_for_others" {
  if (receipt.vendor === "failed") return "revoke_failed";
  if (receipt.held) return "held";
  if (receipt.incomplete.length > 0 || receipt.holdUnread === true) {
    return "incomplete";
  }
  // One of several accounts at the provider: its access went, and what was kept stays (SAF55).
  if (receipt.keptForOthers === true) return "kept_for_others";
  return "disconnected";
}

/** How a store left unfinished is kept among the row's counts: `incomplete:<store>` (finding 27). */
const incompletePrefix = "incomplete:";

/**
 * The counts as the Mini App's deletion row keeps them: store codes and numbers, never words, and
 * each store left unfinished as `incomplete:<store>` (finding 27).
 */
export function receiptCounts(
  receipt: Pick<DisconnectReceipt, "deleted" | "incomplete">
) {
  const counts: Record<string, number> = {};
  for (const { store, count } of receipt.deleted) {
    counts[store] = (counts[store] ?? 0) + count;
  }
  for (const store of receipt.incomplete) {
    counts[`${incompletePrefix}${store}`] = 1;
  }
  return counts;
}

/**
 * The stores a deletion row says were left unfinished, so the app's timeline never shows "deleted
 * here" for a partial deletion (finding 27).
 */
export function incompleteOfCounts(
  counts: Readonly<Record<string, number>> | null | undefined
): readonly DisconnectStore[] {
  const keys = Object.keys(counts ?? {});
  return disconnectStores.filter((store) =>
    keys.includes(`${incompletePrefix}${store}`)
  );
}
