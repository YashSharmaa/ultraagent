/**
 * Where a person's made files go (field round 2, B5; decisions DFO1 to DFO4): their own store
 * (Google Drive, or OneDrive and SharePoint on their Microsoft grant), a folder there they shared
 * by its link, or their phone. One row a person, and none until they choose or an offer is made:
 * with none, a connected store with the write ability is the default and the phone the fallback.
 *
 * Nothing they wrote is kept here: no folder name, no link, only the store's own id for the folder.
 * The row goes with the person (`user` cascade), and a destination at a store they disconnected is
 * read as none, since its grant is gone.
 */
import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { teams } from "./teams";

const instant = (name: string) =>
  timestamp(name, { mode: "date", precision: 3, withTimezone: true });

export const fileDestinations = pgTable(
  "file_destinations",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    /** `auto` until they choose: a connected store, else the phone. */
    store: text("store", {
      enum: ["auto", "phone", "google-drive", "microsoft"],
    })
      .notNull()
      .default("auto"),
    /** The store's own id for a folder they shared: Drive's id, or Graph's `{driveId}/{itemId}`. */
    folderId: text("folder_id"),
    /**
     * A Drive folder they pasted that `drive.file` could not reach yet, waiting on their tap in
     * Google's Picker (DFO3): its id, and the hash of the state the Picker link carries.
     */
    pickerFolderId: text("picker_folder_id"),
    pickerStateHash: text("picker_state_hash").unique(),
    pickerUntil: instant("picker_until"),
    /**
     * When the folder waiting on the Picker is a team's, not theirs (round 3b, WCF7): the team an
     * admin is setting it for. Its answer then sets the team's folder and leaves theirs alone.
     */
    pickerTeamId: uuid("picker_team_id").references(() => teams.id, {
      onDelete: "set null",
    }),
    /** When the one offer to keep files in their store went (DFO4). Never sent twice. */
    offeredAt: instant("offered_at"),
    /**
     * When the store or folder was last chosen (or the row made): a hold's release resets a store
     * chosen by the deletion's request by it, since the row has no creation time (S2). A Picker
     * wait, its spend and the offer leave it (B2V21). A row written before B2V21 may carry the
     * time of one of those, later than its choice, and a release then leaves that choice.
     */
    updatedAt: instant("updated_at").notNull().defaultNow(),
  },
  (table) => [
    check(
      "file_destinations_store_check",
      sql`${table.store} in ('auto', 'phone', 'google-drive', 'microsoft')`
    ),
  ]
);
