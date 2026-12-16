/**
 * Bills split in a group for its owner (decision GR11), and the owner's own pay details. A split
 * holds the names the owner gave and each share in minor units, worked out in code, with its card
 * as one living message. A member's "I've paid" is a claim, kept with the first name they show for
 * the group's context hours only (GR7); the owner's own "paid" is theirs and stays with the split,
 * which goes a week after it was made, with the group, or with the owner.
 *
 * `pay_details` is the owner's UPI ID or PayID, given in their own chat and never read from a room,
 * sealed under the installation's key (AES-256-GCM, bound to the owner and the kind), with a masked
 * form to show them. It goes with them, and with "forget my UPI ID".
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { groupChats } from "./groups";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const splitStates = ["open", "settled", "cancelled"] as const;
export const splitPayKinds = ["upi", "payid", "none"] as const;
export const payDetailKinds = ["upi", "payid"] as const;

/** One person's part of a split, as code worked it out. */
export interface StoredShare {
  readonly name: string;
  readonly amountMinor: number;
  readonly lines: readonly number[];
}

export const groupSplits = pgTable(
  "group_splits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groupChats.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** A few words for it, the owner's: "Saturday dinner". */
    label: text("label").notNull(),
    currency: text("currency").notNull(),
    totalMinor: integer("total_minor").notNull(),
    /** Who paid, by place in `shares`. */
    payer: integer("payer"),
    shares: jsonb("shares").$type<readonly StoredShare[]>().notNull(),
    hadCharges: boolean("had_charges").default(false).notNull(),
    /** How the others pay the owner, as it was when the card went: N5's flag decides. */
    payKind: text("pay_kind", { enum: splitPayKinds })
      .default("none")
      .notNull(),
    cardMessageId: text("card_message_id"),
    state: text("state", { enum: splitStates }).default("open").notNull(),
    /** When the card's pay links were made, so they are made again before they lapse. */
    linksAt: instant("links_at"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    index("group_splits_group_idx").on(table.groupId),
    index("group_splits_expiry_idx").on(table.expiresAt),
    check("group_splits_total_check", sql`${table.totalMinor} > 0`),
  ]
);

/** What happened to one share: a member's claim, the owner's word that it is paid, one reminder. */
export const groupSplitMarks = pgTable(
  "group_split_marks",
  {
    splitId: uuid("split_id")
      .notNull()
      .references(() => groupSplits.id, { onDelete: "cascade" }),
    share: integer("share").notNull(),
    /** The first name of whoever tapped "I've paid", a label, until `claimExpiresAt`. */
    claimedBy: text("claimed_by"),
    claimedAt: instant("claimed_at"),
    claimExpiresAt: instant("claim_expires_at"),
    confirmedAt: instant("confirmed_at"),
    nudgedAt: instant("nudged_at"),
  },
  (table) => [
    primaryKey({ columns: [table.splitId, table.share] }),
    index("group_split_marks_claims_idx").on(table.claimExpiresAt),
  ]
);

export const payDetails = pgTable(
  "pay_details",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: payDetailKinds }).notNull(),
    sealed: text("sealed").notNull(),
    /** Masked, to show them: "as***@okhdfc". */
    shown: text("shown").notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.kind] })]
);
