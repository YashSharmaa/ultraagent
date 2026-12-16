/**
 * Cards of next steps for what came in, and voice notes' checklists (wave 8, 8C; decisions AC1 to
 * AC9). One row a card: what it shows and what each of its buttons does, as `core/living/checklist.ts`
 * draws it, so a tap can be answered and the card changed in place. What a forward or a photo said is
 * someone else's words, so it is kept only as long as its buttons: what a card holds is the values
 * code read from it, our own words around them, and the ids of what its buttons started.
 *
 * How each is forgotten (master plan rule 8):
 * - it goes with its conversation, and so with its person;
 * - it goes at `expires_at`, a day after a card was sent and a week after a voice note's list;
 * - "forget X" deletes every card whose words hold X (`forgetInActionCards`);
 * - the export carries each card still kept (`actionCardsForExport`).
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { Checklist } from "@core/living/checklist";
import { conversations } from "./messaging";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

/** What came in: a forward, a photo, a share with no words, or a voice note's list. */
export const actionCardSources = [
  "forward",
  "photo",
  "share",
  "voice",
] as const;

/** `open` while a button can still do something; `settled` once nothing on it can. */
export const actionCardStates = ["open", "settled"] as const;

export const actionCards = pgTable(
  "action_cards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    market: text("market").notNull(),
    channel: text("channel").notNull(),
    subjectHash: text("subject_hash").notNull(),
    /** What a button names it by: eight characters, unique in its conversation. */
    tag: text("tag").notNull(),
    source: text("source", { enum: actionCardSources }).notNull(),
    /** The kind the decision layer read it as, from a closed list (`core/turn/questions.ts`). */
    kind: text("kind").notNull(),
    /** The card as drawn: its heading, its notes and its rows, with what each button does. */
    card: jsonb("card").$type<Checklist>().notNull(),
    state: text("state", { enum: actionCardStates }).notNull().default("open"),
    createdAt: instant("created_at").defaultNow().notNull(),
    updatedAt: instant("updated_at").defaultNow().notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("action_cards_tag_idx").on(table.conversationId, table.tag),
    index("action_cards_open_idx")
      .on(table.updatedAt)
      .where(sql`${table.state} = 'open'`),
    index("action_cards_expires_idx").on(table.expiresAt),
    check(
      "action_cards_source_check",
      sql`${table.source} IN ('forward', 'photo', 'share', 'voice')`
    ),
    check(
      "action_cards_state_check",
      sql`${table.state} IN ('open', 'settled')`
    ),
  ]
);
