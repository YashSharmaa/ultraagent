/**
 * What we made at a vendor that keeps it, by the vendor's own id, until the clearing job has
 * deleted it there (round 3d, decisions DVC1 to DVC3; `core/ports/vendor-items.ts`). This is the
 * only list the job works from, so nothing of the account's own history is ever listed.
 *
 * A row holds the vendor, the kind, the vendor's id, which of its environments holds the item and
 * when: never a word, a sound, a person, a subject or a conversation. A cleared row stays a week
 * for the report, then goes.
 */
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const at = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const vendorItems = pgTable(
  "vendor_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The adapter family that made it, such as `elevenlabs`. */
    vendor: text("vendor").notNull(),
    /** `speech`, `transcript`, `sound`, `music` or `isolation` (`vendorItemKinds`). */
    kind: text("kind").notNull(),
    /** The vendor's id for it; null where it gave none, which no job can delete. */
    ref: text("ref"),
    /** Which of the vendor's environments holds it, by the adapter's name for it. */
    place: text("place").notNull(),
    madeAt: at("made_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextTryAt: at("next_try_at").notNull(),
    /** `deleted`, `absent`, `failed`, `unsupported` or `by_hand` (SNA5): the last try's outcome. */
    lastOutcome: text("last_outcome"),
    clearedAt: at("cleared_at"),
  },
  (table) => [
    uniqueIndex("vendor_items_vendor_kind_ref").on(
      table.vendor,
      table.kind,
      table.ref
    ),
    index("vendor_items_due").on(table.clearedAt, table.nextTryAt),
  ]
);
